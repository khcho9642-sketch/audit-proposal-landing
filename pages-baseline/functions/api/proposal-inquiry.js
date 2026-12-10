// Preserve the existing audit proposal receiver and its spreadsheet/email workflow.
const RECEIVER = 'https://script.google.com/macros/s/AKfycbwS6-d55Ioeafk6dYHaxJOg_GEZQsAj_efxBJ49V_e-NU4BusHf4lIRrxAhoirKcP9G/exec';
const MAX_BYTES = 20 * 1024;
const FIELDS = ['companyName', 'contactName', 'email', 'phone', 'purpose', 'closingMonth', 'industry', 'auditFee', 'feeUndecided', 'memo'];
function reply(status, body) {
  return Response.json(body, { status, headers: {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex'
  } });
}
function sameOrigin(request) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  return origin === new URL(request.url).origin && (!site || site === 'same-origin');
}
async function readJson(request) {
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) throw new Error('SIZE');
  if (!request.body) throw new Error('JSON');
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { await reader.cancel(); throw new Error('SIZE'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}
function validate(input) {
  if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).some(k => !FIELDS.includes(k))) return null;
  const limits = { companyName: 100, contactName: 100, email: 254, phone: 30, purpose: 20, closingMonth: 4, industry: 200, auditFee: 9, memo: 3000 };
  const data = {};
  for (const [name, max] of Object.entries(limits)) {
    const value = input[name] ?? '';
    if (typeof value !== 'string' || value.length > max || value.includes('\0')) return null;
    data[name] = value.trim();
  }
  if (!data.companyName || !data.contactName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) return null;
  if (!/^[+()\d .-]{7,30}$/.test(data.phone) || data.phone.replace(/\D/g, '').length < 7) return null;
  if (!['', '첫 외부감사', '감사인 변경', '기타 상담'].includes(data.purpose)) return null;
  if (!['', '미정', ...Array.from({ length: 12 }, (_, i) => `${i + 1}월`)].includes(data.closingMonth)) return null;
  if (input.feeUndecided !== undefined && typeof input.feeUndecided !== 'boolean') return null;
  if (data.auditFee && !/^\d{1,9}$/.test(data.auditFee)) return null;
  if (input.feeUndecided === true) data.auditFee = '';
  const memo = [
    data.purpose && `상담 목적: ${data.purpose}`,
    data.closingMonth && `결산월: ${data.closingMonth}`,
    data.industry && `업종: ${data.industry}`,
    input.feeUndecided === true && '희망 감사보수: 아직 미정',
    data.memo && `추가 내용: ${data.memo}`
  ].filter(Boolean).join('\n');
  // The existing receiver stores optional details in its existing memo column.
  return { companyName: data.companyName, contactName: data.contactName,
    email: data.email, phone: data.phone,
    auditFee: data.auditFee ? `${Number(data.auditFee).toLocaleString('en-US')}만원` : '',
    memo, timestamp: new Date().toISOString() };
}
export async function onRequest({ request }) {
  if (request.method !== 'POST') return reply(405, { success: false, code: 'METHOD_NOT_ALLOWED' });
  if (!sameOrigin(request)) return reply(403, { success: false, code: 'ORIGIN_REJECTED' });
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) return reply(415, { success: false, code: 'INVALID_CONTENT_TYPE' });
  let payload;
  try { payload = validate(await readJson(request)); }
  catch (error) { return reply(error.message === 'SIZE' ? 413 : 400, { success: false, code: 'INVALID_BODY' }); }
  if (!payload) return reply(400, { success: false, code: 'INVALID_INPUT' });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch(RECEIVER, {
      method: 'POST', headers: { 'Content-Type': 'text/plain', Accept: 'application/json' },
      body: JSON.stringify(payload), redirect: 'follow', signal: controller.signal
    });
    if (!response.ok) throw new Error('UPSTREAM');
    const receipt = await response.json();
    if (receipt?.ok !== true) throw new Error('UNCONFIRMED');
    return reply(200, { success: true });
  } catch (_) {
    // An upstream failure can occur after storage; do not auto-retry or claim success.
    return reply(controller.signal.aborted ? 504 : 502, { success: false, code: 'RECEIPT_UNCONFIRMED' });
  } finally { clearTimeout(timeout); }
}
