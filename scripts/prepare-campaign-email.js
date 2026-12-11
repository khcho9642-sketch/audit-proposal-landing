// Read one invitation URL from standard input and prepare a local HTML mail body.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function prepareEmail() {
  const url = fs.readFileSync(0, 'utf8').trim();
  const invitation = url.match(/^(https:\/\/[^?#]+)\?action=emailRequest&t=[A-Za-z0-9_-]{43}$/);
  const publicEndpoint = 'https://audit-proposal.intellic.co.kr/email-request';
  const legacyEndpoint = /^https:\/\/script\.google\.com\/(?:a\/macros\/[a-z0-9.-]+\/s|macros\/s)\/[A-Za-z0-9_-]+\/exec$/;
  if (!invitation || (invitation[1] !== publicEndpoint && !legacyEndpoint.test(invitation[1]))) {
    throw new Error('시트의 D열에서 기업별 신청 링크 한 개를 복사해 주세요.');
  }

  const templatePath = path.join(__dirname, '..', 'apps-script', 'CampaignEmail.html');
  const template = fs.readFileSync(templatePath, 'utf8');
  const placeholder = '<?= requestUrl ?>';
  if (template.split(placeholder).length !== 2) {
    throw new Error('메일 템플릿의 신청 링크 위치를 확인해 주세요.');
  }
  const publicUrl = publicEndpoint + url.slice(invitation[1].length);
  const html = template.replace(placeholder, publicUrl.replace(/&/g, '&amp;'));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-proposal-mail-'));
  const filename = path.join(directory, 'proposal.html');
  fs.writeFileSync(filename, html, { encoding: 'utf8', mode: 0o600 });
  process.stdout.write(filename + '\n');
}

try {
  prepareEmail();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
