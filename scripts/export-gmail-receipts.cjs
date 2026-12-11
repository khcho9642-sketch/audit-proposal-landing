// node scripts/export-gmail-receipts.cjs <prepared.json> <receipts.jsonl> <report.csv> [delivery-results.json]
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const deliveryLabels = { failed: '반송', delayed: '지연' };

const koreanTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

function utcMillis(at) {
  if (typeof at !== 'string') return NaN;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?(?:Z|\+00:00)$/.exec(at);
  if (!match) return NaN;
  const iso = match[1] + '.' + (match[2] || '').padEnd(3, '0') + 'Z';
  const millis = Date.parse(iso);
  return Number.isFinite(millis) && new Date(millis).toISOString() === iso ? millis : NaN;
}

function parseReceipts(contents, count) {
  const byIndex = new Map();
  const byId = new Map();
  const lines = contents.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const [n, line] of lines.entries()) {
    if (!line.trim()) continue;
    let receipt;
    try { receipt = JSON.parse(line); }
    catch { throw new Error(`영수증 ${n + 1}번째 줄의 JSON을 확인해 주세요.`); }
    const { index, id, at } = receipt || {};
    const millis = utcMillis(at);
    if (!Number.isInteger(index) || index < 0 || index >= count ||
        typeof id !== 'string' || !id || /[\s\u0000-\u001f\u007f-\u009f]/u.test(id) || !Number.isFinite(millis)) {
      throw new Error(`영수증 ${n + 1}번째 줄의 인덱스, 메시지 ID 또는 UTC 일시를 확인해 주세요.`);
    }
    const previous = byIndex.get(index);
    if ((previous && previous.id !== id) || (byId.has(id) && byId.get(id) !== index)) {
      throw new Error(`영수증 ${n + 1}번째 줄의 인덱스와 메시지 ID가 앞선 기록과 충돌합니다.`);
    }
    byId.set(id, index);
    if (!previous || millis < previous.millis) byIndex.set(index, { id, millis });
  }
  return byIndex;
}

function csvCell(value) {
  let text = String(value);
  const leading = text.normalize('NFKC');
  if (/^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/u.test(leading)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function matchDeliveryResults(entries, confirmed) {
  if (!Array.isArray(entries)) throw new Error('반송 결과는 JSON 배열이어야 합니다.');
  const matched = new Map();
  for (const entry of entries) {
    if (!entry || !confirmed.has(entry.index) || confirmed.get(entry.index).id !== entry.id) continue;
    const { index, action, code } = entry;
    if (action !== 'failed' && action !== 'delayed') continue;
    const previous = matched.get(index);
    if (previous?.action === 'failed' && action === 'delayed') continue;
    if (previous?.action === action && previous.code) continue;
    const statusCode = typeof code === 'string' && /^(?:[245]\.\d{1,3}\.\d{1,3}|[245]\d\d)$/.test(code) ? code : '';
    matched.set(index, { action, code: statusCode });
  }
  return matched;
}

function buildCsv(prepared, receipts, deliveryResults) {
  if (!Array.isArray(prepared)) throw new Error('준비 목록은 JSON 배열이어야 합니다.');
  const confirmed = parseReceipts(receipts, prepared.length);
  const rows = [['회사명', '수신 이메일', 'Gmail 발송상태', '발송일시(한국시간)', 'Gmail 메시지 ID', '원본 엑셀 행 번호']];
  const outcomes = deliveryResults === undefined ? null : matchDeliveryResults(deliveryResults, confirmed);
  if (outcomes) rows[0].push('수신 측 결과', '상태 코드');
  prepared.forEach((item, index) => {
    if (!item || typeof item.company !== 'string' || !item.company.trim() ||
        typeof item.email !== 'string' || !item.email.trim()) {
      throw new Error(`준비 목록 ${index + 1}번째 항목의 회사명과 수신 이메일을 확인해 주세요.`);
    }
    const sent = confirmed.get(index);
    const row = [item.company, item.email, sent ? '성공' : '미확인',
      sent ? koreanTime.format(sent.millis) : '', sent ? sent.id : '', index + 2];
    if (outcomes) {
      const outcome = outcomes.get(index);
      row.push(outcome ? deliveryLabels[outcome.action] : '수신 미확인', outcome?.code || '');
    }
    rows.push(row);
  });
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function exportReceipts(args) {
  if (args.length !== 3 && args.length !== 4) throw new Error('사용법: node scripts/export-gmail-receipts.cjs 준비.json 영수증.jsonl 출력.csv [반송결과.json]');
  const [preparedPath, receiptPath, outputPath, deliveryPath] = args;
  const input = fs.readFileSync(preparedPath, 'utf8').replace(/^\uFEFF/, '');
  let prepared;
  try { prepared = JSON.parse(input); }
  catch { throw new Error('준비 목록의 JSON 형식을 확인해 주세요.'); }
  let deliveryResults;
  if (deliveryPath !== undefined) {
    const contents = fs.readFileSync(deliveryPath, 'utf8').replace(/^\uFEFF/, '');
    try { deliveryResults = JSON.parse(contents); }
    catch { throw new Error('반송 결과의 JSON 형식을 확인해 주세요.'); }
  }
  const csv = buildCsv(prepared, fs.readFileSync(receiptPath, 'utf8'), deliveryResults);
  if (fs.existsSync(outputPath)) {
    const output = fs.statSync(outputPath, { bigint: true });
    for (const source of [preparedPath, receiptPath, deliveryPath].filter(Boolean)) {
      const inputStat = fs.statSync(source, { bigint: true });
      if (output.ino === inputStat.ino && output.dev === inputStat.dev) {
        throw new Error('출력 경로는 입력 파일과 다른 위치를 지정해 주세요.');
      }
    }
  }
  const temp = path.join(path.dirname(outputPath), '.gmail-receipts-' + randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temp, csv, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, outputPath);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

if (require.main === module) {
  try { exportReceipts(process.argv.slice(2)); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { buildCsv, exportReceipts };
