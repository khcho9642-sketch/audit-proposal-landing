const assert = require('node:assert/strict');
const test = require('node:test');

const worker = import('../workers/email-request/worker.mjs');
const base = 'https://audit-proposal.intellic.co.kr/email-request';
const token = 'a'.repeat(43), challenge = 'b'.repeat(64);
const query = '?action=emailRequest&t=' + token;
const form = { action: 'emailRequest', t: token, challenge, intent: 'confirm' };

function submission(values = {}, options = {}) {
  return new Request(base, { method: 'POST', body: new URLSearchParams({ ...form, ...values }), ...options });
}

async function exercise(request, result) {
  const calls = [];
  const { handleEmailRequest } = await worker;
  const response = await handleEmailRequest(request, async (url, options) => {
    calls.push(new Request(url, options));
    return typeof result === 'function' ? result() : Response.json(result);
  });
  return { calls, response, html: await response.text() };
}

test('GET loads a same-site confirmation without forwarding cookies or personally identifying query parameters', async () => {
  const request = new Request(base + query + '&email=private%40example.test&intent=confirm', {
    headers: { Cookie: 'account=private', Authorization: 'Bearer local-test' }
  });
  const { calls, response, html } = await exercise(request, { state: 'confirm', challenge });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  const url = new URL(calls[0].url);
  assert.equal(url.origin, 'https://script.google.com');
  assert.match(url.pathname, /^\/macros\/s\/[\w-]+\/exec$/);
  assert.deepEqual(Object.fromEntries(url.searchParams), { action: 'emailRequest', format: 'json', t: token });
  assert.equal(calls[0].headers.has('Cookie'), false);
  assert.equal(calls[0].headers.has('Authorization'), false);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
  assert.match(html, /<form action="\/email-request" method="post">/);
  assert.ok(html.includes('name="challenge" value="' + challenge + '"'));
  assert.match(html, /<button type="submit" name="intent" value="confirm">/);
  assert.doesNotMatch(html, /<script\b|mailto:|script\.google|private@example\.test|onload=/i);
});

test('POST sends only allowlisted form values; confirmed and duplicate applications have separate pages', async () => {
  for (const [state, title] of [['success','신청이 접수되었습니다'], ['already','이미 접수된 신청입니다']]) {
    const request = submission({ company: 'extra metadata', returnUrl: 'https://example.test' });
    const { calls, response, html } = await exercise(request, { state });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'POST');
    assert.equal(new URL(calls[0].url).search, '');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(await calls[0].text())), { ...form, format: 'json' });
    assert.equal(response.status, 200);
    assert.ok(html.includes('<h1>' + title + '</h1>'));
    assert.doesNotMatch(html, /<form\b/);
    assert.ok(!html.includes(token));
  }
});

test('HEAD, wrong path, unsupported method and incomplete, cross-origin or oversized forms call no receiver', async () => {
  const cases = [
    [new Request(base + query, { method: 'HEAD' }), 200],
    [new Request(base + '/asset' + query), 404],
    [new Request(base + query, { method: 'DELETE' }), 405],
    [new Request(base + '?t=' + token), 400],
    [new Request(base + '?action=emailRequest&t=short'), 400],
    [submission({ intent: '' }), 400],
    [submission({ challenge: 'wrong' }), 400],
    [submission({ padding: 'x'.repeat(2048) }), 400],
    [submission({}, { headers: { Origin: 'https://example.test' } }), 403],
    [submission({}, { headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403],
    [new Request(base, { method: 'POST', body: JSON.stringify(form) }), 400]
  ];
  for (const [request, status] of cases) {
    const { response, calls, html } = await exercise(request, { state: 'success' });
    assert.equal(response.status, status, request.method + ' ' + request.url);
    assert.deepEqual(calls, []);
    if (request.method === 'HEAD') assert.equal(html, '');
  }
});

test('an unreadable, mismatched or failed receipt cannot produce a success page', async () => {
  const failures = [
    [new Request(base + query), { state: 'success' }],
    [new Request(base + query), { state: 'confirm', challenge: '<unexpected>' }],
    [submission(), { state: 'confirm', challenge }],
    [submission(), { state: 'unknown' }],
    [submission(), () => new Response('Google account selection', { status: 200 })],
    [submission(), () => new Response(null, { status: 503 })],
    [submission(), () => { throw new Error('offline'); }]
  ];
  for (const [request, result] of failures) {
    const { response, html } = await exercise(request, result);
    assert.equal(response.status, 502);
    assert.match(html, /잠시 후 다시 시도/);
    assert.doesNotMatch(html, /<form\b|신청이 접수되었습니다|Google account selection/);
  }
  for (const state of ['invalid', 'expired']) {
    const result = await exercise(submission(), { state });
    assert.equal(result.response.status, 400);
    assert.doesNotMatch(result.html, /<form\b|신청이 접수되었습니다/);
  }
});
