const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');

const worker = import('../workers/email-request/worker.mjs');
const base = 'https://audit-proposal.intellic.co.kr/email-request';
const token = 'a'.repeat(43), challenge = 'b'.repeat(64);
const query = '?action=emailRequest&t=' + token;
const form = { action: 'emailRequest', t: token, challenge, intent: 'confirm' };
const browserNavigation = {
  'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-User': '?1'
};

function linkClick(url = base + query, headers = {}) {
  return new Request(url, { headers: { ...browserNavigation, ...headers } });
}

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

test('a top-level email click gets a read-only challenge and uses a hidden form to apply without a second button', async () => {
  const request = linkClick(base + query + '&email=private%40example.test&intent=confirm', {
    Cookie: 'account=private', Authorization: 'Bearer local-test'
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
  const formTag = html.match(/<form\b[^>]+>/i)?.[0] || '';
  assert.match(formTag, /\baction="\/email-request"/i);
  assert.match(formTag, /\bmethod="post"/i);
  assert.match(formTag, /\bhidden\b/i);
  assert.deepEqual(hiddenFields(html), form);
  assert.match(html, /<noscript>[\s\S]+?<\/noscript>/i);
  const nonce = html.match(/<script\b[^>]*\bnonce="([^"]+)"/i)?.[1];
  assert.ok(nonce, 'the auto-submit script must be allowed by its own response CSP');
  assert.ok(response.headers.get('Content-Security-Policy').includes("'nonce-" + nonce + "'"));
  assert.doesNotMatch(html, /<button\b|mailto:|script\.google|private@example\.test|onload=/i);
});

function hiddenFields(html) {
  const values = {};
  for (const tag of html.match(/<input\b[^>]*>/gi) || []) {
    assert.match(tag, /\btype="hidden"/i);
    values[tag.match(/\bname="([^"]+)"/i)[1]] = tag.match(/\bvalue="([^"]*)"/i)[1];
  }
  return values;
}

// Evaluate the exact script returned to the browser; a native form submission is the
// only stubbed browser effect. Animation frames let visibility change before paint.
function renderDocument(html, { visibility = 'visible', prerender = false, framed = false } = {}) {
  const document = new EventTarget();
  const window = new EventTarget();
  const frames = [];
  const submits = [];
  const application = { submit() { submits.push(hiddenFields(html)); } };
  document.getElementById = id => id === 'application' ? application : null;
  document.visibilityState = visibility;
  document.prerendering = prerender;
  window.top = framed ? {} : window;
  window.self = window;
  window.document = document;
  window.requestAnimationFrame = callback => frames.push(callback);
  const script = html.match(/<script\b[^>]*>([\s\S]*?)<\/script>/i);
  assert.ok(script, 'expected an auto-submit script');
  vm.runInNewContext(script[1], {
    document, window, self: window, top: window.top,
    requestAnimationFrame: window.requestAnimationFrame,
    addEventListener: window.addEventListener.bind(window)
  });
  function paint() {
    for (const callback of frames.splice(0)) callback();
  }
  return { document, window, submits, paint };
}

test('one visible click submits exactly once even if browser lifecycle events repeat', async () => {
  const { html } = await exercise(linkClick(), { state: 'confirm', challenge });
  const ui = renderDocument(html);
  ui.window.dispatchEvent(new Event('pageshow'));
  ui.document.dispatchEvent(new Event('visibilitychange'));
  ui.paint();
  ui.paint();
  ui.window.dispatchEvent(new Event('pageshow'));
  ui.paint();
  assert.deepEqual(ui.submits, [form]);

  const sent = await exercise(submission(ui.submits[0], { headers: {
    Origin: new URL(base).origin, 'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document'
  } }), { state: 'success' });
  assert.equal(sent.calls.length, 1);
  assert.equal(sent.calls[0].method, 'POST');
  assert.match(sent.html, /신청이 접수되었습니다/);
  const duplicate = await exercise(linkClick(), { state: 'already' });
  assert.match(duplicate.html, /이미 접수된 신청입니다/);
  assert.doesNotMatch(duplicate.html, /<script\b|<form\b/);
});

test('a hidden document or prerender waits for activation; an embedded document never submits', async () => {
  const { html } = await exercise(linkClick(), { state: 'confirm', challenge });
  const background = renderDocument(html, { visibility: 'hidden' });
  background.paint();
  assert.equal(background.submits.length, 0);
  background.document.visibilityState = 'visible';
  background.document.dispatchEvent(new Event('visibilitychange'));
  background.paint();
  background.paint();
  assert.equal(background.submits.length, 1);

  const preview = renderDocument(html, { prerender: true });
  preview.paint();
  assert.equal(preview.submits.length, 0);
  preview.document.prerendering = false;
  preview.document.dispatchEvent(new Event('prerenderingchange'));
  preview.paint();
  preview.paint();
  assert.equal(preview.submits.length, 1);

  const embed = renderDocument(html, { framed: true });
  embed.window.dispatchEvent(new Event('pageshow'));
  embed.paint();
  assert.equal(embed.submits.length, 0);
});

test('plain link checks, API fetches, iframes and explicit previews never receive a submission challenge', async () => {
  const probes = [
    {}, { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' },
    { ...browserNavigation, 'Sec-Fetch-User': '?0' },
    { ...browserNavigation, 'Sec-Fetch-Mode': 'cors' },
    { ...browserNavigation, 'Sec-Fetch-Dest': 'iframe' },
    { ...browserNavigation, 'Sec-Purpose': 'prefetch;prerender' },
    { ...browserNavigation, Purpose: 'prefetch' },
    { ...browserNavigation, 'X-Purpose': 'preview' },
    { ...browserNavigation, 'X-Moz': 'prefetch' }
  ];
  for (const headers of probes) {
    const { calls, html } = await exercise(new Request(base + query, { headers }), { state: 'confirm', challenge });
    assert.deepEqual(calls, [], JSON.stringify(headers));
    assert.doesNotMatch(html, /<form\b|<script\b|신청이 접수되었습니다/);
    assert.ok(!html.includes(challenge));
  }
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
    [linkClick(), { state: 'success' }],
    [linkClick(), { state: 'confirm', challenge: '<unexpected>' }],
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
