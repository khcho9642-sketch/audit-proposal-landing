// Prepare personalized drafts locally. Input and output are UTF-8 JSON arrays.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHmac, randomUUID } = require('node:crypto');

function loadCampaign() {
  const root = path.join(__dirname, '..', 'apps-script');
  const template = fs.readFileSync(path.join(root, 'CampaignEmail.html'), 'utf8');
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const context = vm.createContext({
    Utilities: {
      getUuid: randomUUID,
      Charset: { UTF_8: 'utf8' },
      computeHmacSha256Signature: (message, key, charset) =>
        createHmac('sha256', key).update(message, charset).digest(),
      base64EncodeWebSafe: bytes => Buffer.from(bytes).toString('base64url')
    },
    HtmlService: {
      createTemplateFromFile(name) {
        if (name !== 'CampaignEmail') throw new Error('메일 템플릿을 확인해 주세요.');
        return {
          evaluate() {
            const html = template.replace(/<\?= (\w+) \?>/g, (_, field) => {
              if (typeof this[field] !== 'string') throw new Error('템플릿 필드가 누락되었습니다.');
              return this[field].replace(/[&<>"']/g, c => entities[c]);
            });
            return { getContent: () => html };
          }
        };
      }
    }
  });
  for (const filename of ['EmailCampaign.gs', 'CampaignMailer.gs']) {
    vm.runInContext(fs.readFileSync(path.join(root, filename), 'utf8'), context, { filename });
  }
  return { app: context, baseUrl: vm.runInContext('EMAIL_CAMPAIGN_WEB_APP', context) };
}

function prepareBatch(rows) {
  if (!Array.isArray(rows)) throw new Error('회사 목록을 JSON 배열로 입력해 주세요.');
  const { app, baseUrl } = loadCampaign();
  const invitations = new Map();
  app.findEmailInvitation_ = token => invitations.get(token);
  const companies = new Set();
  const controls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
  return rows.map((item, index) => {
    try {
      if (!item || typeof item.company !== 'string' || typeof item.email !== 'string' ||
          controls.test(item.company) || controls.test(item.email)) {
        throw new Error('회사명과 이메일은 각각 한 줄의 문자열이어야 합니다.');
      }
      const company = app.emailCompany_(item.company);
      const email = app.emailRecipient_(item.email);
      const [local, domain] = email.split('@');
      if (local.length > 64 || local.endsWith('.') || local.includes('..') ||
          domain.split('.').some(label => !label || label.length > 63 || label.startsWith('-') || label.endsWith('-'))) {
        throw new Error('수신자 이메일을 확인해 주세요.');
      }
      const companyKey = app.emailCompanyKey_(company);
      if (companies.has(companyKey)) throw new Error('중복 회사명이 있습니다.');
      companies.add(companyKey);

      const priorKey = item.key ?? '';
      const priorUrl = item.url ?? '';
      if (typeof priorKey !== 'string' || typeof priorUrl !== 'string' ||
          ((priorKey || priorUrl) && (priorKey.length !== 64 || /[^a-fA-F0-9]/.test(priorKey) ||
            !priorUrl || controls.test(priorUrl)))) {
        throw new Error('기존 초대 키와 신청 링크를 함께 확인해 주세요.');
      }
      const key = priorKey || app.emailCampaignRandom_();
      const token = app.emailCampaignToken_(company, email, key);
      const url = priorUrl || baseUrl + '?action=emailRequest&t=' + token;
      if (!app.emailCampaignIssuedBase_(url, token)) throw new Error('초대 링크와 기업 정보가 일치하지 않습니다.');
      invitations.set(token, { row: [company, email, key, url] });
      const { subject, body, htmlBody } = app.renderCampaignEmail_(url);
      return { company, email, key, url, state: '초대 준비', subject, body, htmlBody };
    } catch (error) {
      // Identify the input position without echoing names, addresses or bearer links.
      throw new Error((index + 1) + '번째 항목: ' + error.message);
    }
  });
}

if (require.main === module) {
  try {
    const input = fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '');
    let rows;
    try { rows = JSON.parse(input); }
    catch { throw new Error('유효한 UTF-8 JSON 배열이 필요합니다.'); }
    process.stdout.write(JSON.stringify(prepareBatch(rows)) + '\n');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { prepareBatch };
