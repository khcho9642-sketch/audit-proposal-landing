const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const script = path.join(__dirname, '..', 'scripts', 'prepare-campaign-email.js');
const homepage = 'https://audit-proposal.intellic.co.kr';
const query = '?action=emailRequest&t=' + 'A'.repeat(43);

test('mail preparation personalizes the subject and HTML from a row or a company and URL', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-campaign-email-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const company = '서울 "A" & <파트너스> $&';
  const quoted = '"' + company.replace(/"/g, '""') + '"';
  const email = 'private-contact@example.test';
  const key = 'test-private-invitation-key';
  const current = homepage + '/email-request' + query;
  const previous = 'https://script.google.com/macros/s/test-deployment/exec' + query;
  for (const [args, input] of [
    [[], [quoted, email, key, current].join('\t')],
    [[], [quoted, email, previous].join('\t')],
    [['--company', company], current]
  ]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      input: input + '\r\n', encoding: 'utf8', env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp }
    });
    assert.equal(result.status, 0, result.stderr);
    const filename = result.stdout.trim();
    const html = fs.readFileSync(filename, 'utf8');
    const subject = fs.readFileSync(path.join(path.dirname(filename), 'subject.txt'), 'utf8');
    assert.equal(subject, '[' + company + '] 2027 사업연도 외부감사 제안 | 한길회계법인');
    assert.ok(html.includes('서울 &quot;A&quot; &amp; &lt;파트너스&gt; $&amp;'));
    for (const secret of [email, key]) assert.ok(!(html + subject + result.stdout + result.stderr).includes(secret));
    const links = Array.from(html.matchAll(/<a href="([^"]+)"/g), m => m[1].replace(/&amp;/g, '&'));
    assert.deepEqual(links, [homepage + '/email-request' + query, homepage + '/']);
    assert.match(html, /버튼을 한 번 누르면 신청이 접수됩니다/);
    assert.doesNotMatch(html, /mailto:|<\?=/);
  }
});

test('mail preparation rejects a different origin or an incomplete token', () => {
  for (const url of ['https://example.com/email-request' + query, homepage + '/email-request' + query.slice(0, -1)]) {
    const result = spawnSync(process.execPath, [script, '--company', '예시기업'], { input: url, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
});

test('mail preparation rejects a missing company, multiple rows and header breaks', () => {
  const url = homepage + '/email-request' + query;
  for (const [args, input] of [
    [[], url],
    [[], '예시기업\ta@example.test\t' + url + '\n다른기업\tb@example.test\t' + url],
    [['--company', '예시기업\r\nBcc: other@example.test'], url],
    [['--company', '  '], url]
  ]) {
    const result = spawnSync(process.execPath, [script, ...args], { input, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
});
