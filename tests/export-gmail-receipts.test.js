const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { buildCsv, exportReceipts } = require('../scripts/export-gmail-receipts.cjs');

const prepared = [
  { company: '가상, "회사"', email: 'one@example.org', key: 'private-key', url: 'private-token' },
  { company: ' ＝수식', email: 'two@example.org' }
];
const first = { index: 0, id: 'abc123', at: '2026-12-11T17:05:00.000Z' };
const logs = (...items) => items.map(x => JSON.stringify(x)).join('\r\n');

test('reports matched receipts in original order using earliest UTC receipt in Korean time', () => {
  const csv = buildCsv(prepared, '\uFEFF' + logs(
    { ...first, at: '2026-12-11T17:08:00+00:00' }, first, first
  ) + '\r\n');
  const lines = csv.split('\r\n');
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.equal(lines[1], '"가상, ""회사""","one@example.org","성공","2026-12-12 02:05:00","abc123","2"');
  assert.equal(lines[2], '"\' ＝수식","two@example.org","미확인","","","3"');
  assert.doesNotMatch(csv, /private-key|private-token/);
  assert.match(buildCsv(prepared, ''), /"one@example.org","미확인","","","2"/);
});

test('rejects conflicting receipts, out-of-range indexes, invalid UTC and malformed JSONL', () => {
  for (const conflict of [{ ...first, index: 1 }, { ...first, id: 'different-id' }]) {
    assert.throws(() => buildCsv(prepared, logs(first, conflict)), /2번째 줄.*충돌/);
  }
  for (const invalid of [{ index: -1 }, { index: 2 }, { index: '0' }, { id: '' },
    { at: '2026-02-30T10:00:00Z' }, { at: '2026-12-11T17:05:00' }]) {
    assert.throws(() => buildCsv(prepared, logs({ ...first, ...invalid })), /1번째 줄/);
  }
  assert.throws(() => buildCsv(prepared, 'private-token-should-not-appear'), /^Error: 영수증 1번째 줄의 JSON을 확인해 주세요\.$/);
});

test('matches recipient outcomes by both receipt fields and gives failure priority in any order', () => {
  const second = { ...first, index: 1, id: 'second-id' };
  const delayed = { index: 0, id: first.id, action: 'delayed', code: '4.2.0' };
  const failed = { ...delayed, action: 'failed', code: '5.1.1' };
  const otherDelay = { ...delayed, index: 1, id: second.id };
  for (const results of [[delayed, failed, otherDelay], [failed, delayed, otherDelay]]) {
    const [header, a, b] = buildCsv(prepared, logs(first, second), results).split('\r\n');
    assert.ok(header.endsWith('"수신 측 결과","상태 코드"'));
    assert.ok(a.includes(',"성공",') && a.endsWith(',"반송","5.1.1"'));
    assert.ok(b.endsWith(',"지연","4.2.0"'));
  }
  const wrong = [{ ...failed, index: 1 }, { ...failed, id: second.id }, { ...failed, index: '0' },
    { ...failed, action: 'delivered' }, { ...failed, index: 8 }];
  const lines = buildCsv(prepared, logs(first, second), wrong).split('\r\n');
  assert.ok(lines[1].endsWith(',"수신 미확인",""'));
  assert.ok(lines[2].endsWith(',"수신 미확인",""'));
  assert.ok(buildCsv(prepared, logs(first), [otherDelay]).split('\r\n')[2].endsWith(',"수신 미확인",""'));
});

test('the optional fourth file preserves old output and inputs on invalid or conflicting paths', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fictional-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, '준비.json'), sent = path.join(dir, '영수증.jsonl');
  const report = path.join(dir, '결과.csv'), results = path.join(dir, '반송.json');
  fs.writeFileSync(source, JSON.stringify(prepared));
  fs.writeFileSync(sent, logs(first));
  const events = [{ index: 0, id: first.id, action: 'failed', code: '5.1.1', diagnostic: 'private detail' }];
  fs.writeFileSync(results, '\uFEFF' + JSON.stringify(events));
  exportReceipts([source, sent, report, results]);
  const before = fs.readFileSync(report, 'utf8');
  assert.match(before, /"반송","5\.1\.1"/);
  assert.doesNotMatch(before, /private detail/);
  assert.throws(() => exportReceipts([source, sent, results, results]), /출력 경로/);
  for (const bad of ['{}', '{private']) {
    fs.writeFileSync(results, bad);
    assert.throws(() => exportReceipts([source, sent, report, results]), /반송 결과/);
    assert.equal(fs.readFileSync(report, 'utf8'), before);
  }
  exportReceipts([source, sent, report]);
  assert.doesNotMatch(fs.readFileSync(report, 'utf8'), /수신 측 결과|상태 코드/);
});

test('writes a UTF-8 BOM report and preserves existing report and inputs upon invalid receipts', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fictional-receipts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, '준비.json');
  const input = path.join(dir, '영수증.jsonl');
  const output = path.join(dir, '결과.csv');
  fs.writeFileSync(source, '\uFEFF' + JSON.stringify(prepared));
  fs.writeFileSync(input, logs(first));
  exportReceipts([source, input, output]);
  assert.throws(() => exportReceipts([source, input, source]), /출력 경로/);
  const before = fs.readFileSync(output);
  assert.equal(before.subarray(0, 3).toString('hex'), 'efbbbf');
  fs.writeFileSync(input, logs(first, { ...first, index: 1 }));
  assert.throws(() => exportReceipts([source, input, output]), /충돌/);
  assert.deepEqual(fs.readFileSync(output), before);
});
