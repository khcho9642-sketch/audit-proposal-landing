'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { issueToken, verifyToken, dedupeId } = require('../lib/proposal-token');
const handler = require('../api/proposal-request');

const secret = crypto.randomBytes(32).toString('base64url');
const recipient = 'applicant@example.test';
const adminEmail = 'notify@example.test';

function response() {
  return {
    headers: {},
    statusCode: 200,
    setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
    end(body) { this.body = body; return this; },
  };
}

async function call(method, token, overrides = {}) {
  const req = {
    method,
    url: `/api/proposal-request?token=${encodeURIComponent(token)}`,
    query: method === 'GET' ? { token } : {},
    headers: {
      host: 'audit-proposal.intellic.co.kr',
      origin: 'https://audit-proposal.intellic.co.kr',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: `token=${encodeURIComponent(token)}`,
    ...overrides,
  };
  const res = response();
  await handler(req, res);
  return res;
}

test('recipient token is opaque, signed, expires, and dedupes reissued links for one campaign', () => {
  const now = Date.now();
  const first = issueToken(recipient, { secret, campaign: 'hangil-test-20261204', now, hours: 1 });
  const second = issueToken(recipient, { secret, campaign: 'hangil-test-20261204', now, hours: 1 });
  assert.equal(first.includes(recipient), false);
  const decoded = verifyToken(first, { secret, now });
  assert.equal(decoded.recipient, recipient);
  assert.equal(dedupeId(decoded, secret), dedupeId(verifyToken(second, { secret, now }), secret));
  const tampered = `${first.slice(0, 10)}${first[10] === 'A' ? 'B' : 'A'}${first.slice(11)}`;
  assert.equal(verifyToken(tampered, { secret, now }), null);
  assert.equal(verifyToken(first, { secret, now: now + 3600_000 }), null);
});

test('GET only shows confirmation; POST sends once, logs no personal data, and rejects cross-site requests', async () => {
  const original = {
    env: { ...process.env },
    fetch: global.fetch,
    info: console.info,
  };
  const redis = new Map();
  const providerKeys = new Set();
  const logs = [];
  const sent = [];
  const calls = [];
  try {
    process.env.PROPOSAL_TOKEN_SECRET = secret;
    process.env.UPSTASH_REDIS_REST_URL = 'https://test.upstash.io/';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'redis-test-token';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.PROPOSAL_FROM_EMAIL = 'sender@example.test';
    process.env.PROPOSAL_ADMIN_EMAIL = adminEmail;
    console.info = (line) => logs.push(line);
    global.fetch = async (url, options) => {
      calls.push(url);
      if (url === process.env.UPSTASH_REDIS_REST_URL) {
        const [command, key, value] = JSON.parse(options.body);
        if (command === 'SET') {
          if (options.body.includes('"NX"') && redis.has(key)) return { ok: true, json: async () => ({ result: null }) };
          redis.set(key, value);
          return { ok: true, json: async () => ({ result: 'OK' }) };
        }
        if (command === 'GET') return { ok: true, json: async () => ({ result: redis.get(key) || null }) };
      }
      if (url === 'https://api.resend.com/emails') {
        const key = options.headers['Idempotency-Key'];
        if (!providerKeys.has(key)) {
          providerKeys.add(key);
          sent.push(JSON.parse(options.body));
        }
        return { ok: true };
      }
      throw new Error('unexpected network call');
    };

    const token = issueToken(recipient, { secret, campaign: 'hangil-test-20261204' });
    const page = await call('GET', token);
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /신청 확인하고 알림 보내기/);
    assert.equal(calls.length, 0);
    assert.equal(page.headers['referrer-policy'], 'no-referrer');

    assert.equal((await call('HEAD', token)).statusCode, 405);
    assert.equal((await call('GET', 'invalid-token')).statusCode, 400);
    assert.equal(calls.length, 0);

    const forbidden = await call('POST', token, { headers: { host: 'audit-proposal.intellic.co.kr', origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' } });
    assert.equal(forbidden.statusCode, 403);
    assert.equal(calls.length, 0);

    const first = await call('POST', token);
    assert.equal(first.statusCode, 200);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].to, [adminEmail]);
    assert.equal(sent[0].text.includes(recipient), true);

    const anotherLink = issueToken(recipient, { secret, campaign: 'hangil-test-20261204' });
    const duplicate = await call('POST', anotherLink);
    assert.equal(duplicate.statusCode, 200);
    assert.equal(sent.length, 1);
    assert.equal(logs.join('\n').includes(recipient), false);
    assert.equal(logs.join('\n').includes(token), false);
    assert.equal(logs.filter((line) => JSON.parse(line).phase === 'request').length, 6);
    assert.equal(logs.filter((line) => JSON.parse(line).phase === 'response').length, 6);
  } finally {
    process.env = original.env;
    global.fetch = original.fetch;
    console.info = original.info;
  }
});

test('provider uncertainty retains the duplicate reservation', async () => {
  const original = { env: { ...process.env }, fetch: global.fetch, info: console.info };
  const redis = new Map();
  let sendAttempts = 0;
  try {
    process.env.PROPOSAL_TOKEN_SECRET = secret;
    process.env.UPSTASH_REDIS_REST_URL = 'https://test.upstash.io/';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'redis-test-token';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.PROPOSAL_FROM_EMAIL = 'sender@example.test';
    process.env.PROPOSAL_ADMIN_EMAIL = adminEmail;
    console.info = () => {};
    global.fetch = async (url, options) => {
      if (url === 'https://api.resend.com/emails') { sendAttempts++; throw new Error('timeout after acceptance is possible'); }
      const [command, key, value] = JSON.parse(options.body);
      if (command === 'SET') {
        if (options.body.includes('"NX"') && redis.has(key)) return { ok: true, json: async () => ({ result: null }) };
        redis.set(key, value);
        return { ok: true, json: async () => ({ result: 'OK' }) };
      }
      return { ok: true, json: async () => ({ result: redis.get(key) }) };
    };
    const token = issueToken(recipient, { secret, campaign: 'uncertain-test-20261204' });
    assert.equal((await call('POST', token)).statusCode, 502);
    assert.equal((await call('POST', token)).statusCode, 202);
    assert.equal(sendAttempts, 1);
  } finally {
    process.env = original.env;
    global.fetch = original.fetch;
    console.info = original.info;
  }
});

test('a definite provider rejection releases the reservation for a corrected retry', async () => {
  const original = { env: { ...process.env }, fetch: global.fetch, info: console.info };
  const redis = new Map();
  let attempts = 0;
  try {
    process.env.PROPOSAL_TOKEN_SECRET = secret;
    process.env.UPSTASH_REDIS_REST_URL = 'https://test.upstash.io/';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'redis-test-token';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.PROPOSAL_FROM_EMAIL = 'sender@example.test';
    process.env.PROPOSAL_ADMIN_EMAIL = adminEmail;
    console.info = () => {};
    global.fetch = async (url, options) => {
      if (url === 'https://api.resend.com/emails') {
        attempts++;
        return attempts === 1 ? { ok: false, status: 401 } : { ok: true };
      }
      const [command, key, value] = JSON.parse(options.body);
      if (command === 'SET') {
        if (options.body.includes('"NX"') && redis.has(key)) return { ok: true, json: async () => ({ result: null }) };
        redis.set(key, value);
        return { ok: true, json: async () => ({ result: 'OK' }) };
      }
      if (command === 'DEL') { redis.delete(key); return { ok: true, json: async () => ({ result: 1 }) }; }
      return { ok: true, json: async () => ({ result: redis.get(key) }) };
    };
    const token = issueToken(recipient, { secret, campaign: 'retry-test-20261204' });
    assert.equal((await call('POST', token)).statusCode, 502);
    assert.equal(redis.size, 0);
    assert.equal((await call('POST', token)).statusCode, 200);
    assert.equal(attempts, 2);
  } finally {
    process.env = original.env;
    global.fetch = original.fetch;
    console.info = original.info;
  }
});

test('accepted mail with failed status storage cannot be sent twice', async () => {
  const original = { env: { ...process.env }, fetch: global.fetch, info: console.info };
  const redis = new Map();
  let sendAttempts = 0;
  try {
    process.env.PROPOSAL_TOKEN_SECRET = secret;
    process.env.UPSTASH_REDIS_REST_URL = 'https://test.upstash.io/';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'redis-test-token';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.PROPOSAL_FROM_EMAIL = 'sender@example.test';
    process.env.PROPOSAL_ADMIN_EMAIL = adminEmail;
    console.info = () => {};
    global.fetch = async (url, options) => {
      if (url === 'https://api.resend.com/emails') { sendAttempts++; return { ok: true }; }
      const [command, key, value] = JSON.parse(options.body);
      if (command === 'SET' && value === 'sent') throw new Error('Redis unavailable after provider acceptance');
      if (command === 'SET') {
        if (redis.has(key)) return { ok: true, json: async () => ({ result: null }) };
        redis.set(key, value);
        return { ok: true, json: async () => ({ result: 'OK' }) };
      }
      return { ok: true, json: async () => ({ result: redis.get(key) }) };
    };
    const token = issueToken(recipient, { secret, campaign: 'storage-test-20261204' });
    assert.equal((await call('POST', token)).statusCode, 202);
    assert.equal((await call('POST', token)).statusCode, 202);
    assert.equal(sendAttempts, 1);
  } finally {
    process.env = original.env;
    global.fetch = original.fetch;
    console.info = original.info;
  }
});
