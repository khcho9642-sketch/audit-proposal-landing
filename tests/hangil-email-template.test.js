'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('HanGil test email uses one signed application link and keeps the service link', () => {
  const root = path.join(__dirname, '..', 'email');
  const html = fs.readFileSync(path.join(root, 'hangil-proposal.html'), 'utf8');
  const plain = fs.readFileSync(path.join(root, 'hangil-proposal.txt'), 'utf8');
  assert.equal((html.match(/\{\{SIGNED_PROPOSAL_URL\}\}/g) || []).length, 1);
  assert.equal((plain.match(/\{\{SIGNED_PROPOSAL_URL\}\}/g) || []).length, 1);
  assert.doesNotMatch(html + plain, /mailto:|요청 메일을 보내|계약|체결|약정/);
  assert.match(html, /href="https:\/\/audit-proposal\.intellic\.co\.kr\/"/);
  assert.match(html, /신청 확인 화면/);
});
