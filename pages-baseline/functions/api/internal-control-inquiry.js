// Cloudflare Pages equivalent of the existing Vercel inquiry receiver.
const MAX_BODY_BYTES = 20 * 1024;
const UPSTREAM_TIMEOUT_MS = 25000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FIELDS = ['companyName', 'contactName', 'email', 'phone', 'employeeRange', 'industry', 'controlStatus', 'desiredSchedule', 'message', 'consent', 'requestId'];
const EMPLOYEE_RANGES = ['', '1-9', '10-29', '30-99', '100-299', '300+'];

function reply(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      // Pages _headers rules do not apply to Function responses.
      'X-Robots-Tag': 'noindex',
      ...extraHeaders
    }
  });
}

function failure(status, code, message, headers) {
  return reply(status, { success: false, code, message }, headers);
}

function configuration(env) {
  const url = env.INTERNAL_CONTROL_INQUIRY_URL || '';
  const token = env.INTERNAL_CONTROL_INQUIRY_TOKEN || '';
  if (typeof url !== 'string' || typeof token !== 'string') return null;
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) return null;
  if (token.length < 32 || token.length > 512 || /\s/.test(token)) return null;
  return { url, token };
}

function sameOrigin(request) {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin') return false;
  const originHeader = request.headers.get('origin');
  if (!originHeader) return fetchSite === 'same-origin';
  try {
    const origin = new URL(originHeader);
    const destination = new URL(request.url);
    return origin.origin === originHeader && origin.origin === destination.origin &&
      (origin.protocol === 'http:' || origin.protocol === 'https:');
  } catch (_) {
    return false;
  }
}

function invalidBody(status, code) {
  const error = new Error(code);
  error.status = status;
  error.code = code;
  return error;
}

async function readBody(request) {
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) {
    throw invalidBody(413, 'BODY_TOO_LARGE');
  }
  if (!request.body) throw invalidBody(400, 'INVALID_JSON');
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw invalidBody(413, 'BODY_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch (_) { throw invalidBody(400, 'INVALID_JSON'); }
}

function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (Object.keys(input).some(key => !FIELDS.includes(key))) return null;
  const limits = { companyName: 100, contactName: 100, email: 254, phone: 30, employeeRange: 10, industry: 200, controlStatus: 10, desiredSchedule: 100, message: 3000, requestId: 36 };
  const data = {};
  for (const [key, maximum] of Object.entries(limits)) {
    const optional = key === 'email' || key === 'phone' || key === 'employeeRange' || key === 'industry' || key === 'desiredSchedule' || key === 'message';
    const value = input[key] === undefined && optional ? '' : input[key];
    if (typeof value !== 'string' || value.length > maximum || /\u0000/.test(value)) return null;
    data[key] = value.trim();
    if (!optional && !data[key]) return null;
  }
  if (!data.email && !data.phone) return null;
  if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) return null;
  if (data.phone && (!/^[+()\d .-]{7,30}$/.test(data.phone) || data.phone.replace(/\D/g, '').length < 7)) return null;
  if (!EMPLOYEE_RANGES.includes(data.employeeRange)) return null;
  if (!['new', 'review', 'operate', 'unsure'].includes(data.controlStatus)) return null;
  if (input.consent !== true || !UUID.test(data.requestId)) return null;
  data.consent = true;
  return data;
}

export async function onRequest({ request, env }) {
  const config = configuration(env);
  if (request.method === 'GET') return reply(200, { available: Boolean(config) });
  if (request.method !== 'POST') {
    return failure(405, 'METHOD_NOT_ALLOWED', '지원하지 않는 요청입니다.', { Allow: 'GET, POST' });
  }
  if (!sameOrigin(request)) return failure(403, 'ORIGIN_REJECTED', '이 페이지에서 다시 문의해 주세요.');
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
    return failure(415, 'INVALID_CONTENT_TYPE', '요청 형식을 확인해 주세요.');
  }
  let payload;
  try { payload = validate(await readBody(request)); } catch (error) {
    return failure(error.status || 400, error.code || 'INVALID_JSON', '입력 내용과 요청 크기를 확인해 주세요.');
  }
  if (!payload) return failure(400, 'INVALID_INPUT', '필수 입력 내용과 개인정보 수집 동의를 확인해 주세요.');
  if (!config) return failure(503, 'NOT_CONFIGURED', '온라인 접수를 준비 중입니다. 안내된 연락처로 문의해 주세요.');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    // Google ContentService redirects its JSON output to googleusercontent.com.
    const response = await fetch(config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ token: config.token, payload }),
      redirect: 'follow',
      signal: controller.signal
    });
    if (!response.ok) throw new Error('UPSTREAM_HTTP_ERROR');
    const receipt = await response.json();
    if (!receipt || receipt.success !== true || receipt.requestId !== payload.requestId) {
      throw new Error('UNVERIFIED_RECEIPT');
    }
    return reply(200, { success: true, requestId: payload.requestId });
  } catch (_) {
    const status = controller.signal.aborted ? 504 : 502;
    return failure(status, 'RECEIPT_UNCONFIRMED', '접수 여부를 확인하지 못했습니다. 입력 내용을 유지한 채 다시 시도하거나 안내된 연락처로 문의해 주세요.');
  } finally {
    clearTimeout(timeout);
  }
}
