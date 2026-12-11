const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { prepareBatch } = require('../scripts/prepare-gmail-batch.cjs');

const cli = path.join(__dirname, '..', 'scripts', 'prepare-gmail-batch.cjs');
const example = { company: '테스트 회사', email: 'staff@example.org' };
const branded = 'https://audit-proposal.intellic.co.kr/email-request';

test('personalizes the existing subject and both bodies and issues a distinct signed link per company', () => {
  const [first, second] = prepareBatch([
    { company: '  A&B   <연구> $&  ', email: ' Staff+Mail@EXAMPLE.ORG ' }, example
  ]);
  assert.equal(first.company, 'A&B <연구> $&');
  assert.equal(first.email, 'staff+mail@example.org');
  assert.equal(first.subject, '[A&B <연구> $&] 2027 사업연도 외부감사 제안 | 한길회계법인');
  assert.match(first.body, /안녕하세요, A&B <연구> \$& 재무·회계 담당자님/);
  assert.match(first.htmlBody, /안녕하세요, A&amp;B &lt;연구&gt; \$&amp; 재무·회계 담당자님/);
  assert.doesNotMatch(first.htmlBody, /<\?=/);
  assert.match(first.htmlBody, /href="https:\/\/audit-proposal\.intellic\.co\.kr\/"/);
  assert.equal(first.state, '초대 준비');
  assert.match(first.key, /^[a-f0-9]{64}$/);
  const signature = createHmac('sha256', first.key).update(JSON.stringify([first.company, first.email])).digest('base64url');
  assert.equal(first.url, branded + '?action=emailRequest&t=' + signature);
  assert.ok(first.body.startsWith('무료 감사 제안서 이메일로 받기\n' + first.url));
  assert.ok(first.htmlBody.includes('href="' + first.url.replace('&', '&amp;') + '"'));
  assert.notEqual(first.key, second.key);
  assert.notEqual(first.url, second.url);
});

test('reuses signed issued links and renders the branded button for legacy invitations', () => {
  const [first] = prepareBatch([example]);
  assert.deepEqual(prepareBatch([first]), [first]);
  const legacy = first.url.replace(branded, 'https://script.google.com/macros/s/example_deployment/exec');
  const [again] = prepareBatch([{ ...first, url: legacy }]);
  assert.deepEqual(again, { ...first, url: legacy });
  for (const changed of [
    { company: '다른 회사' }, { email: 'other@example.org' }, { url: first.url + 'x' },
    { url: first.url.replace(branded, 'https://example.org/email-request') },
    { key: '' }, { url: '' }, { key: first.key + '\n' }
  ]) {
    assert.throws(() => prepareBatch([{ ...first, ...changed }]), /1번째 항목/);
  }
});

test('rejects duplicate companies, header control characters and invalid recipient addresses', () => {
  assert.throws(() => prepareBatch([
    { ...example, company: 'Ａ 법인' }, { company: 'a법인', email: 'other@example.org' }
  ]), /2번째 항목.*중복/);
  for (const invalid of [
    { company: '제목\nBcc' }, { company: '제목\u2028Bcc' }, { email: '\tstaff@example.org' },
    { email: 'no-address' }, { email: 'sales..team@example.org' },
    { email: 'sales@a..org' }, { email: 'sales@-example.org' }, { key: false }, { url: 0 }
  ]) {
    assert.throws(() => prepareBatch([{ ...example, ...invalid }]), /1번째 항목/);
  }
});

test('CLI accepts UTF-8 JSON and returns no private or partial output on validation failure', () => {
  const run = input => spawnSync(process.execPath, [cli], { input, encoding: 'utf8' });
  const success = run('\uFEFF' + JSON.stringify([example]));
  assert.equal(success.status, 0);
  assert.equal(success.stderr, '');
  assert.equal(JSON.parse(success.stdout)[0].company, example.company);
  const invalid = run(JSON.stringify([example, { company: '비공개', email: 'private-address' }]));
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /2번째 항목/);
  assert.doesNotMatch(invalid.stderr, /비공개|private-address|staff@example\.org/);
  const malformed = run('private-address');
  assert.equal(malformed.status, 1);
  assert.equal(malformed.stdout, '');
  assert.doesNotMatch(malformed.stderr, /private-address/);
});
