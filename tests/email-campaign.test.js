const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const manager = 'khcho981@naver.com';
const applicant = 'finance@example.test';
const company = '가상 검증 회사';
const campaignTab = '이메일 제안 신청';

// Only the spreadsheet, mail and cache APIs touch test data. No network is used.
function fakeSheet(name, rows = []) {
  const read = (row, col) => rows[row - 1]?.[col - 1] ?? '';
  function range(row, col, height = 1, width = 1) {
    return {
      getRow: () => row,
      setDataValidation() {}, setNumberFormat() {},
      getValue: () => read(row, col),
      getValues: () => Array.from({ length: height }, (_, i) =>
        Array.from({ length: width }, (_, j) => read(row + i, col + j))),
      setValues(values) {
        assert.equal(values.length, height);
        values.forEach((cells, i) => {
          assert.equal(cells.length, width);
          const target = rows[row + i - 1] ??= [];
          cells.forEach((value, j) => { target[col + j - 1] = value; });
        });
        return this;
      },
      setValue(value) { return this.setValues([[value]]); }
    };
  }
  return {
    rows, getRange: range, getLastRow: () => rows.length, getName: () => name,
    getLastColumn: () => rows[0]?.length || 0, getSheetId: () => 123,
    appendRow(row) { rows.push(Array.from(row)); }, setFrozenRows() {}
  };
}

function start() {
  const sheets = new Map([['시트1', fakeSheet('시트1', [['접수일시']])]]);
  const book = {
    getSheetByName: name => sheets.get(name),
    insertSheet(name) { const sheet = fakeSheet(name); sheet.getParent = () => book; sheets.set(name, sheet); return sheet; },
    getId: () => 'book', getName: () => '회계감사 제안서 신청',
    getUrl: () => 'https://docs.google.com/spreadsheets/d/test'
  };
  const mail = [], cache = new Map(), settings = new Map([['SPREADSHEET_ID', 'book']]);
  const scriptUrl = 'https://script.google.com/macros/s/fake-test-deployment/exec';
  const state = { quota: 25, locked: false };
  const lock = {
    waitLock() { assert.equal(state.locked, false); state.locked = true; },
    releaseLock() { assert.equal(state.locked, true); state.locked = false; }
  };
  const props = { getProperty: key => settings.get(key) ?? null, setProperty: (k, v) => settings.set(k, v) };
  const output = text => ({ getContent: () => text, setTitle() { return this; }, setMimeType() { return this; }, addMetaTag() { return this; } });
  const context = vm.createContext({
    console: { error() {}, warn() {}, log() {} },
    SpreadsheetApp: {
      openById: id => { assert.equal(id, 'book'); return book; }, flush() {},
      newDataValidation: () => ({ requireValueInList() { return this; }, setAllowInvalid() { return this; }, build: () => ({}) })
    },
    PropertiesService: { getScriptProperties: () => props },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.test' }) },
    ScriptApp: { getService: () => ({ getUrl: () => scriptUrl }) },
    LockService: { getScriptLock: () => lock },
    CacheService: { getScriptCache: () => ({
      get: key => cache.get(key) ?? null, put: (k, v) => cache.set(k, v), remove: key => cache.delete(key)
    }) },
    Utilities: {
      Charset: { UTF_8: 'utf8' },
      getUuid: crypto.randomUUID, base64EncodeWebSafe: bytes => Buffer.from(bytes).toString('base64url'),
      computeHmacSha256Signature(value, secret, charset) {
        assert.equal(charset, 'utf8');
        return crypto.createHmac('sha256', secret).update(value, charset).digest();
      },
      formatDate: date => new Date(date).toISOString()
    },
    HtmlService: {
      createHtmlOutput: output,
      createTemplateFromFile(name) {
        assert.equal(name, 'CampaignEmail');
        const source = fs.readFileSync(path.join(__dirname, '..', 'apps-script', name + '.html'), 'utf8');
        return { evaluate() {
          // Emulate HtmlService's escaping printing scriptlets in this template's text and href.
          return output(source.replace(/<\?=\s*(\w+)\s*\?>/g, (_, key) => {
            assert.equal(typeof this[key], 'string', 'template value: ' + key);
            return this[key].replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
          }));
        } };
      }
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: output },
    MailApp: {
      getRemainingDailyQuota: () => state.quota,
      sendEmail(recipient, subject, body) {
        if (state.deliveryError) throw new Error('MailApp delivery status unknown');
        mail.push(typeof recipient === 'object' ? recipient : { to: recipient, subject, body });
      }
    }
  });
  for (const file of ['Code.js', 'EmailCampaign.gs', 'CampaignMailer.gs']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', file), 'utf8'), context, { filename: file });
  }
  context.setupEmailCampaign_();
  const invite = (name = company, email = applicant) => context.getOrCreateEmailInvitation_(name, email);
  function get(url) { return context.doGet({ parameter: Object.fromEntries(new URL(url).searchParams) }).getContent(); }
  function challenge(url) {
    const backendUrl = new URL(url);
    backendUrl.searchParams.set('format', 'json');
    const state = JSON.parse(get(backendUrl));
    assert.equal(state.state, 'confirm');
    assert.match(state.challenge, /^[a-f0-9]{64}$/);
    return state.challenge;
  }
  function post(url, nonce, extra = {}) {
    const form = new URLSearchParams(new URL(url).search);
    form.set('challenge', nonce);
    form.set('intent', 'confirm');
    for (const [key, value] of Object.entries(extra)) form.set(key, value);
    return context.doPost({ parameter: Object.fromEntries(form), postData: {
      type: 'application/x-www-form-urlencoded', contents: form.toString()
    } }).getContent();
  }
  return { invite, get, challenge, post, mail, cache, state, rows: sheets.get(campaignTab).rows,
    websiteRows: sheets.get('시트1').rows, context, settings };
}

test('issuing a link is idempotent, unique per invitation, and does not disclose company details', () => {
  const app = start();
  const first = app.invite();
  assert.equal(first.url.split('?')[0], 'https://audit-proposal.intellic.co.kr/email-request');
  assert.equal(app.invite().url, first.url);
  assert.notEqual(app.invite('두 번째 가상 회사', 'another@example.test').url, first.url);
  assert.doesNotMatch(decodeURIComponent(first.url), /finance@example\.test|가상 검증 회사/);
  assert.equal(app.rows.length, 3);
  assert.equal(app.mail.length, 0);
});

test('the website proxy receives only a challenge or receipt state and duplicate POSTs preserve the receipt', () => {
  const app = start();
  const url = app.invite().url + '&format=json';
  const scan = JSON.parse(app.get(url));
  assert.deepEqual(Object.keys(scan).sort(), ['challenge', 'state']);
  assert.equal(scan.state, 'confirm');
  assert.match(scan.challenge, /^[a-f0-9]{64}$/);
  assert.equal(app.rows[1][4], '');
  assert.equal(app.mail.length, 0);
  assert.deepEqual(JSON.parse(app.post(url, 'f'.repeat(64))), {state: 'expired'});
  assert.deepEqual(JSON.parse(app.post(url, scan.challenge)), {state: 'success'});
  const firstReceipt = app.rows[1][4];
  assert.deepEqual(JSON.parse(app.post(url, scan.challenge)), {state: 'already'});
  assert.deepEqual(JSON.parse(app.get(url)), {state: 'already'});
  assert.equal(app.rows[1][4], firstReceipt);
  assert.equal(app.mail.length, 1);
});

test('malformed campaign requests never enter the original sheet receiver', () => {
  const app = start();
  const url = app.invite().url;
  const t = new URL(url).searchParams.get('t');
  for (const params of [{format: 'json'}, {t}, {action: 'other', format: 'json', t}, {challenge: 'broken'}]) {
    for (const fn of ['doGet', 'doPost']) {
      const result = app.context[fn]({parameter: params, postData: {contents: '{}'}}).getContent();
      if (params.format === 'json') assert.deepEqual(JSON.parse(result), {state: 'invalid'});
      else assert.match(result, /사용할 수 없는 신청 링크/);
    }
  }
  assert.equal(app.rows[1][4], '');
  assert.equal(app.mail.length, 0);
  assert.equal(app.websiteRows.length, 1);
  assert.equal(app.context.isEmailCampaignRequest_({}), false);
  assert.equal(app.context.isEmailCampaignRequest_({token: 'internal', payload: '{}'}), false);
});

test('a Korean invitation prepared outside Apps Script opens using the stored /exec deployment', () => {
  const app = start();
  const secret = '0123456789abcdef'.repeat(4);
  const signature = crypto.createHmac('sha256', secret).update(JSON.stringify([company, applicant]), 'utf8')
    .digest('base64url');
  const url = 'https://script.google.com/macros/s/external-deployment/exec?action=emailRequest&t=' + signature;
  app.rows.push([company, applicant, secret, url, '', '초대 준비', '', '', '']);
  assert.ok(app.challenge(url));
  assert.equal(app.rows[1][4], '');
  assert.equal(app.mail.length, 0);
});

test('issued links survive the change to a new deployment and revoked invitations stop working', () => {
  const app = start();
  const { url } = app.invite();
  const nextBase = 'https://script.google.com/macros/s/another-deployment/exec';
  app.settings.set('EMAIL_CAMPAIGN_WEB_APP_URL', nextBase);
  assert.equal(app.invite().url, url);
  assert.ok(app.get(url).includes('href="' + url.replace('&', '&amp;') + '"'));
  assert.ok(app.invite('두 번째 가상 회사', 'another@example.test').url.startsWith(nextBase + '?'));
  const challenge = app.challenge(url);
  app.rows[1][5] = '초대 취소';
  assert.doesNotMatch(app.get(url), /<form\b/i);
  app.post(url, challenge);
  assert.equal(app.rows[1][4], '');
  assert.equal(app.mail.length, 0);
});

test('repeated security-scanner GET requests cannot record applications or send notifications', () => {
  const app = start();
  const { url } = app.invite();
  const original = structuredClone(app.rows);
  for (let attempt = 0; attempt < 3; attempt++) {
    const html = app.get(url);
    assert.ok(html.includes('href="' + url.replace('&', '&amp;') + '"'));
    assert.doesNotMatch(html, /<button\b|<form\b|onload=|\.submit\s*\(|http-equiv=["']refresh/i);
  }
  assert.deepEqual(app.rows, original);
  assert.equal(app.mail.length, 0);
  assert.equal(app.cache.size, 0);
  assert.equal(app.websiteRows.length, 1);
});

test('confirmation records stored identity and date once, notifies the accountant, and preserves later status', () => {
  const app = start();
  const { url } = app.invite();
  const first = app.challenge(url), next = app.challenge(url);
  const html = app.post(url, first, { companyName: '다른 회사', email: 'wrong@example.test' });
  assert.match(html, /접수|완료/);
  assert.equal(app.rows[1][0], company);
  assert.equal(app.rows[1][1], applicant);
  assert.ok(Number.isFinite(new Date(app.rows[1][4]).getTime()));
  assert.equal(app.rows[1][5], '신청 접수');
  assert.equal(app.rows[1][6], '발송 완료');
  assert.deepEqual(app.mail.map(message => message.to), [manager]);
  assert.ok(app.mail[0].body.includes(applicant));
  assert.ok(app.mail[0].body.includes(company));
  const timestamp = app.rows[1][4];
  app.rows[1][5] = '제안서 발송 완료';
  app.post(url, first);
  app.post(url, next);
  assert.equal(app.rows[1][4], timestamp);
  assert.equal(app.rows[1][5], '제안서 발송 완료');
  assert.equal(app.rows.length, 2);
  assert.equal(app.mail.length, 1);
  assert.equal(app.websiteRows.length, 1);
});

test('missing, mismatched and expired confirmation attempts make no changes', () => {
  const app = start();
  const first = app.invite().url;
  const other = app.invite('두 번째 가상 회사', 'second@example.test').url;
  const before = structuredClone(app.rows);
  const nonce = app.challenge(first);
  app.post(first, '');
  app.post(first, nonce, { intent: '' });
  app.post(other, nonce);
  app.cache.clear();
  app.post(first, nonce);
  assert.deepEqual(app.rows, before);
  assert.equal(app.mail.length, 0);
});

test('quota recovery sends exactly one queued alert without changing the accepted request', () => {
  const app = start();
  const { url } = app.invite();
  app.state.quota = 0;
  assert.match(app.post(url, app.challenge(url)), /신청이 접수되었습니다/);
  const received = app.rows[1][4];
  assert.ok(received);
  assert.equal(app.rows[1][6], '대기');
  assert.equal(app.mail.length, 0);
  app.state.quota = 1;
  app.context.retryPendingEmailAlerts_();
  app.context.retryPendingEmailAlerts_();
  assert.equal(app.rows[1][4], received);
  assert.equal(app.rows[1][6], '발송 완료');
  assert.equal(app.mail.length, 1);
});

test('ambiguous mail result leaves a reviewable request and suppresses automatic resend', () => {
  const app = start();
  const { url } = app.invite();
  app.state.deliveryError = true;
  assert.match(app.post(url, app.challenge(url)), /신청이 접수되었습니다/);
  assert.equal(app.rows[1][6], '확인 필요');
  app.state.deliveryError = false;
  app.context.retryPendingEmailAlerts_();
  assert.equal(app.mail.length, 0);
  assert.equal(app.rows[1][6], '확인 필요');
});

test('renders the company registered to the specific invitation in the subject and both bodies', () => {
  const app = start();
  const first = app.invite();
  const name = '주식회사 A&B <기술> $&';
  const second = app.invite(name, 'other@example.test');
  const message = app.context.renderCampaignEmail_(second.url);
  assert.equal(message.subject, '[' + name + '] 2027 사업연도 외부감사 제안 | 한길회계법인');
  assert.ok(message.body.includes('안녕하세요, ' + name + ' 재무·회계 담당자님.'));
  assert.ok(message.htmlBody.includes('안녕하세요, 주식회사 A&amp;B &lt;기술&gt; $&amp; 재무·회계 담당자님.'));
  assert.ok(!message.htmlBody.includes('<기술>'));
  assert.ok(!message.body.includes(company));
  assert.ok(!message.body.includes(first.url));
  const firstMessage = app.context.renderCampaignEmail_(first.url);
  assert.ok(firstMessage.subject.includes('[' + company + ']'));
  assert.ok(firstMessage.body.includes('안녕하세요, ' + company + ' 재무·회계 담당자님.'));
  assert.throws(() => app.context.renderCampaignEmail_(second.url.replace(/t=[^&]+$/, 't=' + 'A'.repeat(43))));
});

test('test invitation uses the designated address, personalized subject, personal request link and homepage button', () => {
  const app = start();
  app.settings.set('EMAIL_CAMPAIGN_WEB_APP_URL', 'https://script.google.com/macros/s/test/exec');
  app.context.sendCampaignTestEmail_();
  assert.equal(app.mail.length, 1);
  const [msg] = app.mail;
  const [name, email, , issuedUrl] = app.rows[1];
  assert.equal(email, manager);
  const url = 'https://audit-proposal.intellic.co.kr/email-request' + new URL(issuedUrl).search;
  const htmlUrl = url.replace('&', '&amp;');
  assert.equal(msg.to, manager);
  assert.equal(msg.subject, '[' + name + '] 2027 사업연도 외부감사 제안 | 한길회계법인');
  assert.equal(msg.subject, app.context.renderCampaignEmail_(issuedUrl).subject);
  assert.equal(msg.cc, undefined);
  assert.equal(msg.bcc, undefined);
  const cta = '무료 감사 제안서 이메일로 받기';
  const greeting = '안녕하세요, ' + name + ' 재무·회계 담당자님.';
  const homeLink = '회계감사 서비스 자세히 보기';
  for (const [body, link] of [[msg.htmlBody, htmlUrl], [msg.body, url]]) {
    assert.equal(body.split(cta).length - 1, 1, 'one application CTA');
    assert.equal(body.split(link).length - 1, 1, 'one personalized URL');
    const ctaIndex = body.indexOf(cta);
    const guidanceIndex = body.indexOf('한 번 누르면 신청이 접수됩니다');
    const greetingIndex = body.indexOf(greeting);
    const homeIndex = body.indexOf(homeLink);
    assert.ok(ctaIndex < guidanceIndex && guidanceIndex < greetingIndex, 'CTA and instructions precede the greeting');
    assert.ok(greetingIndex < homeIndex, 'homepage link remains below the introduction');
  }
  const bannerIndex = msg.htmlBody.indexOf('2027 사업연도 외부감사 제안');
  assert.ok(bannerIndex >= 0 && bannerIndex < msg.htmlBody.indexOf(cta), 'HTML banner precedes the CTA');
  assert.ok(msg.body.startsWith(cta + '\n' + url), 'plain text opens with the application link');
  assert.ok(msg.htmlBody.includes('href="' + htmlUrl + '"'));
  assert.match(msg.htmlBody, /href="https:\/\/audit-proposal\.intellic\.co\.kr\/"/);
  assert.ok(msg.body.includes(url));
  assert.match(msg.htmlBody, /버튼을 한 번 누르면 신청이 접수됩니다/);
  assert.match(msg.body, /링크를 한 번 누르면 신청이 접수됩니다/);
  assert.doesNotMatch(msg.htmlBody + msg.body, /script\.google\.com/);
  assert.doesNotMatch(msg.htmlBody + msg.body, /mailto:|전\s*삼일회계법인|계약\s*체결/);
});
