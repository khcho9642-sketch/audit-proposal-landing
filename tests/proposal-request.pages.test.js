'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const nodeCrypto = require('node:crypto');

const modules = Promise.all([import('../lib/proposal-token.mjs'), import('../functions/api/proposal-request.js')]);
const secret = nodeCrypto.randomBytes(32).toString('base64url');
const recipient = 'applicant@example.test';
const admin = 'notify@example.test';
const site = 'https://audit-proposal.intellic.co.kr';
const env = {
  PROPOSAL_TOKEN_SECRET: secret,
  UPSTASH_REDIS_REST_URL: 'https://test.upstash.io/',
  UPSTASH_REDIS_REST_TOKEN: 'redis-test-token',
  RESEND_API_KEY: 're_test_key',
  PROPOSAL_FROM_EMAIL: 'sender@example.test',
  PROPOSAL_ADMIN_EMAIL: admin,
};

async function request(method, token, options = {}) {
  const [, { onRequest }] = await modules;
  const url = new URL('/api/proposal-request', site);
  if (token !== undefined) url.searchParams.set('token', token);
  const post = method === 'POST';
  const headers = post ? { origin: options.origin || site, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' } : {};
  const webRequest = new Request(url, { method, headers: { ...headers, ...options.headers }, ...(post ? { body: `token=${encodeURIComponent(token)}` } : {}) });
  return onRequest({ request: webRequest, env: options.env || env });
}

function result(value, status = 200) {
  return new Response(JSON.stringify({ result: value }), { status, headers: { 'content-type': 'application/json' } });
}

test('opaque signed token expires and reissued links share one campaign key', async () => {
  const [{ issueToken, verifyToken, dedupeId }] = await modules;
  const now = Date.now();
  const a = await issueToken(recipient, { secret, campaign: 'hangil-test', now, hours: 1 });
  const b = await issueToken(recipient, { secret, campaign: 'hangil-test', now, hours: 1 });
  assert.equal(a.includes(recipient), false);
  const payload = await verifyToken(a, { secret, now });
  assert.equal(payload.recipient, recipient);
  assert.equal(await dedupeId(payload, secret), await dedupeId(await verifyToken(b, { secret, now }), secret));
  assert.equal(await verifyToken(`${a.slice(0, 10)}${a[10] === 'A' ? 'B' : 'A'}${a.slice(11)}`, { secret, now }), null);
  assert.equal(await verifyToken(a, { secret, now: now + 3600_000 }), null);
});

test('GET and HEAD never send; same-campaign POST sends once and logs no address', async () => {
  const [{ issueToken }] = await modules;
  const savedFetch = global.fetch;
  const savedInfo = console.info;
  const redis = new Map();
  const sent = [];
  const logs = [];
  let calls = 0;
  try {
    console.info = (line) => logs.push(line);
    global.fetch = async (url, options) => {
      calls++;
      if (url === env.UPSTASH_REDIS_REST_URL) {
        const [cmd, key, value] = JSON.parse(options.body);
        if (cmd === 'SET') {
          if (options.body.includes('"NX"') && redis.has(key)) return result(null);
          redis.set(key, value);
          return result('OK');
        }
        if (cmd === 'GET') return result(redis.get(key) || null);
        throw new Error('unexpected Redis command');
      }
      if (url === 'https://api.resend.com/emails') {
        sent.push(JSON.parse(options.body));
        return result('accepted');
      }
      throw new Error('unexpected network target');
    };
    const token = await issueToken(recipient, { secret, campaign: 'hangil-test' });
    const page = await request('GET', token);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /신청 확인하고 알림 보내기/);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal((await request('HEAD', token)).status, 405);
    assert.equal((await request('GET', 'bad-token')).status, 400);
    assert.equal((await request('POST', token, { origin: 'https://evil.example' })).status, 403);
    assert.equal(calls, 0);
    assert.equal((await request('POST', token)).status, 200);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].to, [admin]);
    assert.match(sent[0].text, /applicant@example\.test/);
    assert.equal((await request('POST', await issueToken(recipient, { secret, campaign: 'hangil-test' }))).status, 200);
    assert.equal(sent.length, 1);
    assert.equal(logs.join('\n').includes(recipient), false);
    assert.equal(logs.join('\n').includes(token), false);
    assert.equal(logs.filter((line) => JSON.parse(line).phase === 'request').length, 6);
    assert.equal(logs.filter((line) => JSON.parse(line).phase === 'response').length, 6);
  } finally {
    global.fetch = savedFetch;
    console.info = savedInfo;
  }
});

test('uncertain provider response retains reservation; definite rejection can retry', async () => {
  const [{ issueToken }] = await modules;
  const savedFetch = global.fetch;
  const savedInfo = console.info;
  const redis = new Map();
  const counts = { uncertain: 0, rejected: 0 };
  try {
    console.info = () => {};
    global.fetch = async (url, options) => {
      if (url === 'https://api.resend.com/emails') {
        const campaign = JSON.parse(options.body).text;
        if (campaign.includes('uncertain-test')) { counts.uncertain++; throw new Error('timeout'); }
        counts.rejected++;
        return counts.rejected === 1 ? result('unauthorized', 401) : result('accepted');
      }
      const [cmd, key, value] = JSON.parse(options.body);
      if (cmd === 'SET') {
        if (options.body.includes('"NX"') && redis.has(key)) return result(null);
        redis.set(key, value);
        return result('OK');
      }
      if (cmd === 'DEL') { redis.delete(key); return result(1); }
      if (cmd === 'GET') return result(redis.get(key) || null);
      throw new Error('unexpected Redis command');
    };
    const uncertain = await issueToken(recipient, { secret, campaign: 'uncertain-test' });
    assert.equal((await request('POST', uncertain)).status, 502);
    assert.equal((await request('POST', uncertain)).status, 202);
    assert.equal(counts.uncertain, 1);
    const rejected = await issueToken(recipient, { secret, campaign: 'rejected-test' });
    assert.equal((await request('POST', rejected)).status, 502);
    assert.equal((await request('POST', rejected)).status, 200);
    assert.equal(counts.rejected, 2);
  } finally {
    global.fetch = savedFetch;
    console.info = savedInfo;
  }
});

test('timeout and rate-limit provider responses do not release the reservation', async () => {
  const [{ issueToken }] = await modules;
  const savedFetch = global.fetch;
  const savedInfo = console.info;
  const redis = new Map();
  let sends = 0;
  try {
    console.info = () => {};
    global.fetch = async (url, options) => {
      if (url === 'https://api.resend.com/emails') {
        sends++;
        const campaign = JSON.parse(options.body).text;
        return result('not confirmed', campaign.includes('timeout-response') ? 408 : 429);
      }
      const [cmd, key, value] = JSON.parse(options.body);
      if (cmd === 'SET') {
        if (options.body.includes('"NX"') && redis.has(key)) return result(null);
        redis.set(key, value);
        return result('OK');
      }
      if (cmd === 'GET') return result(redis.get(key) || null);
      if (cmd === 'DEL') {
        redis.delete(key);
        return result(1);
      }
      throw new Error('unexpected Redis command');
    };
    for (const campaign of ['timeout-response', 'rate-limit-response']) {
      const token = await issueToken(recipient, { secret, campaign });
      assert.equal((await request('POST', token)).status, 502);
      assert.equal((await request('POST', token)).status, 202);
    }
    assert.equal(sends, 2);
  } finally {
    global.fetch = savedFetch;
    console.info = savedInfo;
  }
});

test('accepted mail with failed Redis status write cannot be sent again', async () => {
  const [{ issueToken }] = await modules;
  const savedFetch = global.fetch;
  const savedInfo = console.info;
  const redis = new Map();
  let sent = 0;
  try {
    console.info = () => {};
    global.fetch = async (url, options) => {
      if (url === 'https://api.resend.com/emails') { sent++; return result('accepted'); }
      const [cmd, key, value] = JSON.parse(options.body);
      if (cmd === 'SET' && value === 'sent') throw new Error('store unavailable');
      if (cmd === 'SET') {
        if (options.body.includes('"NX"') && redis.has(key)) return result(null);
        redis.set(key, value);
        return result('OK');
      }
      return result(redis.get(key));
    };
    const token = await issueToken(recipient, { secret, campaign: 'storage-test' });
    assert.equal((await request('POST', token)).status, 202);
    assert.equal((await request('POST', token)).status, 202);
    assert.equal(sent, 1);
  } finally {
    global.fetch = savedFetch;
    console.info = savedInfo;
  }
});

test('missing mail secret fails closed before any external request', async () => {
  const [{ issueToken }] = await modules;
  const savedFetch = global.fetch;
  const savedInfo = console.info;
  try {
    console.info = () => {};
    global.fetch = () => { throw new Error('must not call external provider'); };
    const token = await issueToken(recipient, { secret, campaign: 'config-test' });
    assert.equal((await request('POST', token, { env: { ...env, RESEND_API_KEY: '' } })).status, 503);
  } finally {
    global.fetch = savedFetch;
    console.info = savedInfo;
  }
});

