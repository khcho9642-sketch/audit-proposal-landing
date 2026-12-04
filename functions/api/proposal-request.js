import { verifyToken, dedupeId, secretBytes } from '../../lib/proposal-token.mjs';

const REDIS_TTL_SECONDS = 90 * 24 * 60 * 60;
const MAX_BODY_BYTES = 4096;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function layout(title, content) {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)} | 조경호 회계사</title>
<style>body{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Noto Sans KR",sans-serif;background:#f4f7fa;color:#182b3b;margin:0;padding:32px 16px}main{max-width:540px;margin:8vh auto;background:#fff;border:1px solid #dce5eb;border-radius:16px;padding:32px;box-shadow:0 12px 32px #1831480c}h1{font-size:1.45rem;line-height:1.4;margin:0 0 16px}p{line-height:1.7;color:#405466}button{background:#113c5b;color:#fff;border:0;border-radius:8px;padding:14px 20px;font:inherit;font-weight:700;cursor:pointer}</style>
</head><body><main>${content}</main></body></html>`;
}

function configuration(env) {
  try {
    secretBytes(env.PROPOSAL_TOKEN_SECRET);
    const redisUrl = new URL(env.UPSTASH_REDIS_REST_URL || '');
    if (redisUrl.protocol !== 'https:' || !redisUrl.hostname.endsWith('.upstash.io') || redisUrl.pathname !== '/' || redisUrl.search || redisUrl.hash) return null;
    if (!env.UPSTASH_REDIS_REST_TOKEN || /\s/.test(env.UPSTASH_REDIS_REST_TOKEN)) return null;
    if (!/^re_[A-Za-z0-9_-]+$/.test(env.RESEND_API_KEY || '')) return null;
    const from = env.PROPOSAL_FROM_EMAIL || '';
    const adminEmail = env.PROPOSAL_ADMIN_EMAIL || '';
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(from)) return null;
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(adminEmail)) return null;
    return { secret: env.PROPOSAL_TOKEN_SECRET, redisUrl: redisUrl.toString(), redisToken: env.UPSTASH_REDIS_REST_TOKEN, resendKey: env.RESEND_API_KEY, from, adminEmail };
  } catch {
    return null;
  }
}

function originAllowed(request) {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin') return false;
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

async function readFormToken(request) {
  const length = Number(request.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const fields = new URLSearchParams(new TextDecoder().decode(bytes));
  if (fields.getAll('token').length !== 1) return null;
  return fields.get('token');
}

async function redisCommand(config, args) {
  const response = await fetch(config.redisUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.redisToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Redis request failed');
  const data = await response.json();
  if (!data || Object.prototype.hasOwnProperty.call(data, 'error')) throw new Error('Redis command failed');
  return data.result;
}

async function sendNotification(config, payload, id) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.resendKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': `proposal-${id}`,
    },
    body: JSON.stringify({
      from: config.from,
      to: [config.adminEmail],
      subject: '무료 감사 제안서 신청 알림',
      text: `무료 감사 제안서 이메일 신청이 접수되었습니다.\n\n원래 메일 수신 주소: ${payload.recipient}\n캠페인: ${payload.campaign}\n`,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    const error = new Error('Email provider did not accept request');
    error.definiteRejection = response.status >= 400 && response.status < 500 && ![408, 409, 425, 429].includes(response.status);
    throw error;
  }
}

export async function onRequest({ request, env }) {
  const requestId = crypto.randomUUID();
  const started = Date.now();
  const method = request.method;
  console.info(JSON.stringify({ event: 'proposal_request', phase: 'request', requestId, method }));
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Request-ID': requestId,
    'Content-Type': 'text/html; charset=utf-8',
  });
  function respond(status, outcome, title, message, extra = '') {
    console.info(JSON.stringify({ event: 'proposal_request', phase: 'response', requestId, method, status, outcome, durationMs: Date.now() - started }));
    return new Response(layout(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${extra}`), { status, headers });
  }

  if (method !== 'GET' && method !== 'POST') {
    headers.set('Allow', 'GET, POST');
    return respond(405, 'method_not_allowed', '요청을 처리할 수 없습니다', '메일의 신청 링크에서 다시 시작해 주세요.');
  }
  const config = configuration(env || {});
  if (!config) return respond(503, 'not_configured', '잠시 후 다시 시도해 주세요', '신청 서비스가 준비 중입니다.');

  let token;
  if (method === 'GET') {
    const values = new URL(request.url).searchParams.getAll('token');
    token = values.length === 1 ? values[0] : null;
  } else {
    if (!originAllowed(request)) return respond(403, 'origin_rejected', '요청을 처리할 수 없습니다', '메일의 신청 링크에서 다시 시작해 주세요.');
    if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) return respond(415, 'content_type_rejected', '요청을 처리할 수 없습니다', '메일의 신청 링크에서 다시 시작해 주세요.');
    try {
      token = await readFormToken(request);
    } catch {
      return respond(400, 'body_rejected', '요청을 처리할 수 없습니다', '메일의 신청 링크에서 다시 시작해 주세요.');
    }
  }
  const payload = await verifyToken(token, { secret: config.secret });
  if (!payload) return respond(400, 'invalid_or_expired_token', '링크를 사용할 수 없습니다', '링크가 만료되었거나 올바르지 않습니다. 새 신청 링크를 요청해 주세요.');

  if (method === 'GET') {
    const form = `<form method="post" action="/api/proposal-request" autocomplete="off"><input type="hidden" name="token" value="${escapeHtml(token)}"><button type="submit">신청 확인하고 알림 보내기</button></form>`;
    return respond(200, 'confirmation_shown', '무료 감사 제안서 이메일 신청', '확인 버튼을 누르면 담당자에게 신청 알림이 전송됩니다. 제안서는 담당자가 확인한 뒤 이메일로 안내합니다.', form);
  }

  const id = await dedupeId(payload, config.secret);
  const key = `proposal-request:${id}`;
  try {
    const reserved = await redisCommand(config, ['SET', key, 'processing', 'EX', REDIS_TTL_SECONDS, 'NX']);
    if (reserved !== 'OK') {
      const state = await redisCommand(config, ['GET', key]);
      if (state === 'sent') return respond(200, 'already_sent', '신청이 접수되었습니다', '담당자에게 신청 알림이 접수되었습니다.');
      return respond(202, 'processing', '신청 상태를 확인 중입니다', '중복 발송을 막기 위해 처리 상태를 확인하고 있습니다. 잠시 후 문의해 주세요.');
    }
  } catch {
    return respond(503, 'dedupe_unavailable', '잠시 후 다시 시도해 주세요', '신청 상태를 확인할 수 없습니다.');
  }

  try {
    await sendNotification(config, payload, id);
  } catch (error) {
    if (error.definiteRejection) {
      try {
        const deleted = await redisCommand(config, ['DEL', key]);
        if (deleted !== 1) throw new Error('Reservation not released');
        return respond(502, 'send_rejected', '잠시 후 다시 시도해 주세요', '알림 서비스가 요청을 받지 못했습니다. 잠시 후 다시 신청해 주세요.');
      } catch {
        return respond(202, 'reset_unconfirmed', '신청 상태를 확인 중입니다', '중복 신청을 막기 위해 처리 상태를 확인하고 있습니다.');
      }
    }
    return respond(502, 'send_unconfirmed', '신청 상태를 확인 중입니다', '알림 발송 여부를 확인할 수 없습니다. 중복 신청은 처리되지 않습니다.');
  }

  try {
    const stored = await redisCommand(config, ['SET', key, 'sent', 'EX', REDIS_TTL_SECONDS]);
    if (stored !== 'OK') throw new Error('Sent state not stored');
  } catch {
    return respond(202, 'sent_state_unconfirmed', '신청 상태를 확인 중입니다', '알림 요청은 접수되었으며 처리 상태를 확인하고 있습니다.');
  }
  return respond(200, 'sent', '신청이 접수되었습니다', '담당자에게 신청 알림이 접수되었습니다.');
}

