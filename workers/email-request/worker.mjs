const requestPath = '/email-request';
const receiver = 'https://script.google.com/macros/s/AKfycbxKhpHC87yhoYZFRwv0_IY-OFhxVlOiq1mu_2K-Vusc6GrqDeSDNQkfepgWaIX3Is6M/exec';
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const challengePattern = /^[a-f0-9]{64}$/i;
const maxFormBytes = 2048;
const messages = {
  opening: ['제안서 신청을 접수하고 있습니다', '잠시만 기다려 주세요. 접수가 끝나면 이 화면에 결과가 표시됩니다.'],
  preview: ['무료 감사 제안서 신청', '신청하려면 받으신 메일의 신청 버튼을 기본 브라우저에서 열어 주세요.'],
  success: ['신청이 접수되었습니다', '회계사가 신청 내용을 확인한 뒤 등록된 이메일로 제안서를 보내드립니다.'],
  already: ['이미 접수된 신청입니다', '회계사가 확인 후 등록된 이메일로 제안서를 보내드립니다.'],
  expired: ['확인 시간이 지났습니다', '메일에 있는 신청 링크를 다시 열어 주세요.'],
  invalid: ['사용할 수 없는 신청 링크입니다', '받으신 메일에서 신청 링크를 다시 확인해 주세요.'],
  error: ['잠시 후 다시 시도해 주세요', '메일에서 링크를 다시 열면 신청 상태를 확인할 수 있습니다.']
};

function isActivatedNavigation(request) {
  const h = request.headers;
  const purpose = ['Sec-Purpose', 'Purpose', 'X-Purpose', 'X-Moz', 'X-Ms-Purpose']
    .map(name => h.get(name) || '').join(' ');
  return !/prefetch|preview|prerender/i.test(purpose) &&
    h.get('Sec-Fetch-User') === '?1' &&
    h.get('Sec-Fetch-Mode') === 'navigate' &&
    h.get('Sec-Fetch-Dest') === 'document';
}

const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'private, no-store, max-age=0',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
};

function page(state, status = 200, token, challenge) {
  const [title, text] = messages[state];
  let body = '';
  const responseHeaders = new Headers(headers);
  if (state === 'opening') {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const nonce = btoa(String.fromCharCode(...bytes));
    responseHeaders.set('Content-Security-Policy', headers['Content-Security-Policy'] + "; script-src 'nonce-" + nonce + "'");
    // The invitation and short-lived server challenge are both validated before interpolation.
    body = `
    <form id="application" action="/email-request" method="post" hidden>
      <input type="hidden" name="action" value="emailRequest">
      <input type="hidden" name="t" value="${token}">
      <input type="hidden" name="challenge" value="${challenge}">
      <input type="hidden" name="intent" value="confirm">
    </form>
    <noscript>자동 접수하려면 자바스크립트를 허용한 브라우저에서 메일의 신청 버튼을 열어 주세요.</noscript>
    <script nonce="${nonce}">
      (() => {
        let submitted = false;
        function visibleDocument() {
          return window.top === window.self && document.visibilityState === 'visible' && !document.prerendering;
        }
        function submitWhenVisible() {
          if (submitted || !visibleDocument()) return;
          requestAnimationFrame(() => {
            if (submitted || !visibleDocument()) return;
            submitted = true;
            document.getElementById('application').submit();
          });
        }
        document.addEventListener('visibilitychange', submitWhenVisible);
        document.addEventListener('prerenderingchange', submitWhenVisible);
        window.addEventListener('pageshow', submitWhenVisible);
        submitWhenVisible();
      })();
    </script>`;
  }
  return new Response(`<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>
*{box-sizing:border-box}body{margin:0;background:#f4f7f9;color:#172b37;font:16px/1.6 system-ui,sans-serif;padding:48px 16px}
main{max-width:520px;margin:auto;background:white;padding:clamp(24px,7vw,44px);border-top:4px solid #164b56;border-radius:8px}
h1{font-size:1.5rem;line-height:1.35;margin:0 0 16px}p{margin:0 0 20px}
a{display:inline-block;margin-top:16px;color:#164b56}
</style></head><body><main><h1>${title}</h1><p role="status">${text}</p>${body}
<a href="/" rel="noreferrer">회계감사 홈페이지</a></main></body></html>`, { status, headers: responseHeaders });
}

async function readForm(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') return null;
  if (!request.body || Number(request.headers.get('Content-Length')) > maxFormBytes) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, text = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxFormBytes) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return new URLSearchParams(text + decoder.decode());
}

export async function handleEmailRequest(request, fetchReceiver = fetch) {
  const url = new URL(request.url);
  if (url.pathname !== requestPath) return new Response(null, { status: 404, headers });
  if (request.method === 'HEAD') return new Response(null, { headers });
  const isPost = request.method === 'POST';
  if (request.method !== 'GET' && !isPost) {
    return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET, HEAD, POST' } });
  }
  const origin = request.headers.get('Origin');
  if (isPost && ((origin && origin !== 'null' && origin !== url.origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site')) {
    return page('invalid', 403);
  }
  const params = isPost ? await readForm(request) : url.searchParams;
  const token = params?.get('t');
  if (params?.get('action') !== 'emailRequest' || !token || !tokenPattern.test(token)) return page('invalid', 400);
  if (!isPost && !isActivatedNavigation(request)) return page('preview');
  const forward = new URLSearchParams({ action: 'emailRequest', format: 'json', t: token });
  if (isPost) {
    const challenge = params.get('challenge');
    if (params.get('intent') !== 'confirm' || !challenge || !challengePattern.test(challenge)) return page('invalid', 400);
    forward.set('challenge', challenge);
    forward.set('intent', 'confirm');
  }

  // Google redirects ContentService responses. A fresh request carries no browser cookies or authorization.
  const endpoint = new URL(receiver);
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 25000);
  try {
    const options = { method: request.method, redirect: 'follow', cache: 'no-store', signal: abort.signal };
    if (isPost) {
      options.headers = { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' };
      options.body = forward.toString();
    } else {
      endpoint.search = forward.toString();
    }
    const response = await fetchReceiver(endpoint, options);
    if (!response.ok) return page('error', 502);
    const result = await response.json();
    if (result?.state === 'confirm' && !isPost && typeof result.challenge === 'string' && challengePattern.test(result.challenge)) {
      return page('opening', 200, token, result.challenge);
    }
    if (result?.state === 'already' || (result?.state === 'success' && isPost)) return page(result.state);
    if (result?.state === 'expired' || result?.state === 'invalid') return page(result.state, 400);
    return page('error', 502);
  } catch {
    return page('error', abort.signal.aborted ? 504 : 502);
  } finally {
    clearTimeout(timeout);
  }
}

export default { fetch: request => handleEmailRequest(request) };
