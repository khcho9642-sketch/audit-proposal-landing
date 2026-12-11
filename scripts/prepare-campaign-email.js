// Prepare a local email draft from one copied invitation row or a company and URL.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function prepareEmail() {
  const input = fs.readFileSync(0, 'utf8').replace(/[\r\n]+$/, '');
  const args = process.argv.slice(2);
  const fields = input.split('\t');
  let company, url;
  if (args.length === 0 && (fields.length === 3 || fields.length === 4)) {
    // Sheets can omit the hidden key column when copying A:D.
    company = fields[0].replace(/^"((?:[^"]|"")*)"$/, (_, value) => value.replace(/""/g, '"'));
    url = fields.at(-1);
  } else if (args.length === 2 && args[0] === '--company' && fields.length === 1) {
    company = args[1];
    url = input;
  } else {
    throw new Error('시트의 한 행에서 A:D를 복사하거나, D열 링크와 --company "회사명"을 함께 사용해 주세요.');
  }
  if (/[\r\n]/.test(input) || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(company)) {
    throw new Error('회사명과 신청 링크는 각각 한 줄이어야 합니다.');
  }
  company = company.trim();
  if (!company || company.length > 200) throw new Error('시트에 등록한 회사명을 확인해 주세요.');
  url = url.trim();
  const invitation = url.match(/^(https:\/\/[^?#]+)\?action=emailRequest&t=[A-Za-z0-9_-]{43}$/);
  const publicEndpoint = 'https://audit-proposal.intellic.co.kr/email-request';
  const legacyEndpoint = /^https:\/\/script\.google\.com\/(?:a\/macros\/[a-z0-9.-]+\/s|macros\/s)\/[A-Za-z0-9_-]+\/exec$/;
  if (!invitation || (invitation[1] !== publicEndpoint && !legacyEndpoint.test(invitation[1]))) {
    throw new Error('시트의 D열에서 기업별 신청 링크 한 개를 복사해 주세요.');
  }

  const templatePath = path.join(__dirname, '..', 'apps-script', 'CampaignEmail.html');
  const template = fs.readFileSync(templatePath, 'utf8');
  if (template.split('<?= requestUrl ?>').length !== 2 || !template.includes('<?= companyName ?>')) {
    throw new Error('메일 템플릿의 회사명과 신청 링크 위치를 확인해 주세요.');
  }
  const publicUrl = publicEndpoint + url.slice(invitation[1].length);
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const values = { companyName: company, requestUrl: publicUrl };
  const html = template.replace(/<\?= (companyName|requestUrl) \?>/g,
    (_, field) => values[field].replace(/[&<>"']/g, character => entities[character]));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-proposal-mail-'));
  const filename = path.join(directory, 'proposal.html');
  const subject = '[' + company + '] 2027 사업연도 외부감사 제안 | 한길회계법인';
  fs.writeFileSync(filename, html, { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(path.join(directory, 'subject.txt'), subject, { encoding: 'utf8', mode: 0o600 });
  process.stdout.write(filename + '\n');
}

try {
  prepareEmail();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
