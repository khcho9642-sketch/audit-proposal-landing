const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const script = path.join(__dirname, '..', 'scripts', 'prepare-campaign-email.js');
const homepage = 'https://audit-proposal.intellic.co.kr';
const query = '?action=emailRequest&t=' + 'A'.repeat(43);

test('mail preparation accepts public and previously issued Apps Script links', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-campaign-email-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const endpoint of [homepage + '/email-request', 'https://script.google.com/macros/s/test-deployment/exec']) {
    const url = endpoint + query;
    const result = spawnSync(process.execPath, [script], {
      input: url + '\r\n', encoding: 'utf8', env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp }
    });
    assert.equal(result.status, 0, result.stderr);
    const html = fs.readFileSync(result.stdout.trim(), 'utf8');
    const links = Array.from(html.matchAll(/<a href="([^"]+)"/g), m => m[1].replace(/&amp;/g, '&'));
    assert.deepEqual(links, [homepage + '/email-request' + query, homepage + '/']);
    assert.match(html, /버튼을 한 번 누르면 신청이 접수됩니다/);
    assert.doesNotMatch(html, /mailto:|<\?=/);
  }
});

test('mail preparation rejects a different origin or an incomplete token', () => {
  for (const url of ['https://example.com/email-request' + query, homepage + '/email-request' + query.slice(0, -1)]) {
    const result = spawnSync(process.execPath, [script], { input: url, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
});
