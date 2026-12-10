const EMAIL_CAMPAIGN_SHEET = '이메일 제안 신청';
const EMAIL_CAMPAIGN_ADMIN = 'khcho981@naver.com';
const EMAIL_CAMPAIGN_WEB_APP = 'https://audit-proposal.intellic.co.kr/email-request';
const EMAIL_CAMPAIGN_HEADERS = [
  '회사명', '수신자 이메일', '초대 키', '신청 링크', '신청일시',
  '신청상태', '알림상태', '알림발송일시', '담당자 메모'
];
const EMAIL_CAMPAIGN_STATES = ['초대 준비', '신청 접수', '검토 중', '제안서 발송 완료', '종료', '초대 취소'];

// All editor/administration functions are private to google.script.run.
function setupEmailCampaign_() {
  return withEmailCampaignLock_(() => {
    const sheet = emailCampaignSheet_(true);
    const rule = SpreadsheetApp.newDataValidation().requireValueInList(EMAIL_CAMPAIGN_STATES, true)
      .setAllowInvalid(false).build();
    sheet.getRange('F2:F').setDataValidation(rule);
    sheet.getRange('E2:E').setNumberFormat('yyyy-mm-dd hh:mm:ss');
    sheet.getRange('H2:H').setNumberFormat('yyyy-mm-dd hh:mm:ss');
    return sheet.getParent().getUrl() + '#gid=' + sheet.getSheetId();
  });
}

function emailCampaignSheet_(create) {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('기존 신청 스프레드시트의 SPREADSHEET_ID를 설정해 주세요.');
  const workbook = SpreadsheetApp.openById(id);
  let sheet = workbook.getSheetByName(EMAIL_CAMPAIGN_SHEET);
  if (!sheet && create) sheet = workbook.insertSheet(EMAIL_CAMPAIGN_SHEET);
  if (!sheet) throw new Error('관리자가 이메일 신청 시트를 먼저 설정해야 합니다.');
  const header = sheet.getRange(1, 1, 1, EMAIL_CAMPAIGN_HEADERS.length);
  if (create && sheet.getLastRow() === 0) {
    header.setValues([EMAIL_CAMPAIGN_HEADERS]);
    sheet.setFrozenRows(1);
  } else if (header.getValues()[0].some((value, i) => value !== EMAIL_CAMPAIGN_HEADERS[i])) {
    throw new Error('이메일 신청 시트의 열 제목과 순서를 확인해 주세요.');
  }
  return sheet;
}

function withEmailCampaignLock_(callback) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return callback();
  } finally {
    try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); }
  }
}

function emailCampaignBaseUrl_() {
  const configured = PropertiesService.getScriptProperties().getProperty('EMAIL_CAMPAIGN_WEB_APP_URL');
  const url = configured || EMAIL_CAMPAIGN_WEB_APP;
  if (!isEmailCampaignBaseUrl_(url)) {
    throw new Error('EMAIL_CAMPAIGN_WEB_APP_URL에 공식 홈페이지의 /email-request 또는 공개 Google 웹 앱의 /exec 주소를 설정해 주세요.');
  }
  return url;
}

function isEmailCampaignBaseUrl_(url) {
  return url === EMAIL_CAMPAIGN_WEB_APP ||
    /^https:\/\/script\.google\.com\/(?:a\/macros\/[a-z0-9.-]+\/s|macros\/s)\/[A-Za-z0-9_-]+\/exec$/.test(url);
}

function emailCampaignIssuedBase_(url, token) {
  const suffix = '?action=emailRequest&t=' + token;
  if (typeof url !== 'string' || !url.endsWith(suffix)) return '';
  const base = url.slice(0, -suffix.length);
  return isEmailCampaignBaseUrl_(base) ? base : '';
}

function emailCompany_(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 200 || /^[=+@\-]/.test(name) || /[\x00-\x1f]/.test(name)) {
    throw new Error('회사명을 확인해 주세요.');
  }
  return name;
}

function emailRecipient_(value) {
  const email = String(value || '').trim().toLowerCase();
  if (email.length > 254 || !/^[a-z0-9][a-z0-9._%+'-]*@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) {
    throw new Error('수신자 이메일을 확인해 주세요.');
  }
  return email;
}

function emailCompanyKey_(name) {
  return emailCompany_(name).normalize('NFKC').toLowerCase().replace(/\s/g, '');
}

function emailCampaignRandom_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

// Binding both identity fields prevents editing a row from reassigning an old link.
function emailCampaignToken_(company, email, key) {
  const bytes = Utilities.computeHmacSha256Signature(JSON.stringify([company, email]), key, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function issueEmailCampaignRow_(sheet, rowNumber, row) {
  const company = emailCompany_(row[0]);
  const email = emailRecipient_(row[1]);
  const key = row[2] || emailCampaignRandom_();
  const token = emailCampaignToken_(company, email, key);
  let url = row[3];
  if (row[2] || row[3]) {
    if (!row[2] || !emailCampaignIssuedBase_(url, token)) throw new Error(rowNumber + '행의 회사명, 이메일 또는 발급 주소가 변경되었습니다. 기존 초대를 취소하고 새 행을 사용해 주세요.');
  } else {
    if (row.slice(4, 8).some(Boolean)) throw new Error(rowNumber + '행의 기존 신청 상태를 확인해 주세요.');
    url = emailCampaignBaseUrl_() + '?action=emailRequest&t=' + token;
    sheet.getRange(rowNumber, 1, 1, 6).setValues([[company, email, key, url, '', '초대 준비']]);
  }
  return {company: company, email: email, url: url};
}

function emailCampaignRows_(sheet) {
  const count = sheet.getLastRow() - 1;
  return count > 0 ? sheet.getRange(2, 1, count, EMAIL_CAMPAIGN_HEADERS.length).getValues() : [];
}

// Enter company and email in A:B, then run this editor function to fill their links.
function prepareEmailInvitations_() {
  return withEmailCampaignLock_(() => {
    const sheet = emailCampaignSheet_(true);
    const rows = emailCampaignRows_(sheet);
    const activeCompanies = new Set();
    rows.forEach((row, i) => {
      if ((!row[0] && !row[1]) || (!row[4] && row[5] === '초대 취소')) return;
      const companyKey = emailCompanyKey_(row[0]);
      if (activeCompanies.has(companyKey)) throw new Error((i + 2) + '행에 중복 회사명이 있습니다.');
      activeCompanies.add(companyKey);
      emailRecipient_(row[1]);
    });
    rows.forEach((row, i) => {
      if ((row[0] || row[1]) && row[5] !== '초대 취소') issueEmailCampaignRow_(sheet, i + 2, row);
    });
    return activeCompanies.size;
  });
}

function getOrCreateEmailInvitation_(company, email) {
  company = emailCompany_(company);
  email = emailRecipient_(email);
  return withEmailCampaignLock_(() => {
    const sheet = emailCampaignSheet_(true);
    const rows = emailCampaignRows_(sheet);
    const companyKey = emailCompanyKey_(company);
    const matching = rows.map((row, i) => ({row: row, index: i + 2})).filter(item =>
      item.row[0] && (item.row[4] || item.row[5] !== '초대 취소') && emailCompanyKey_(item.row[0]) === companyKey);
    if (matching.length > 1) throw new Error('같은 회사의 활성 행이 두 개 이상 있습니다.');
    if (matching.length === 1) {
      const item = matching[0];
      if (item.row[5] === '초대 취소') throw new Error('이미 접수된 회사입니다. 기존 접수 행을 확인해 주세요.');
      if (emailRecipient_(item.row[1]) !== email) throw new Error('이 회사에 이미 다른 수신자가 등록되어 있습니다.');
      return issueEmailCampaignRow_(sheet, item.index, item.row);
    }
    return issueEmailCampaignRow_(sheet, sheet.getLastRow() + 1, [company, email]);
  });
}

function findEmailInvitation_(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const sheet = emailCampaignSheet_(false);
  const count = sheet.getLastRow() - 1;
  if (count < 1) return null;
  // Compare actual stored URLs, independent of Sheets' hyperlink display/search behavior.
  const links = sheet.getRange(2, 4, count, 1).getValues();
  const offset = links.findIndex(cell => emailCampaignIssuedBase_(cell[0], token));
  if (offset < 0) {
    console.warn('Email invitation lookup: no matching stored URL');
    return null;
  }
  const index = offset + 2;
  const row = sheet.getRange(index, 1, 1, EMAIL_CAMPAIGN_HEADERS.length).getValues()[0];
  const baseUrl = emailCampaignIssuedBase_(row[3], token);
  if (row[5] === '초대 취소' || (!row[4] && row[5] !== '초대 준비') || !row[2] || !baseUrl) {
    console.warn('Email invitation lookup: inactive or incomplete row');
    return null;
  }
  if (token !== emailCampaignToken_(emailCompany_(row[0]), emailRecipient_(row[1]), row[2])) {
    console.warn('Email invitation lookup: identity signature mismatch');
    return null;
  }
  return {sheet: sheet, row: row, index: index, baseUrl: baseUrl};
}

function isEmailCampaignRequest_(params) {
  return params.action === 'emailRequest' || params.format === 'json' ||
    ['t', 'challenge', 'intent'].some(key => Object.prototype.hasOwnProperty.call(params, key));
}

function emailCampaignGet_(e) {
  try {
    if (e.parameter.action !== 'emailRequest') return emailCampaignPage_(e, 'invalid');
    const token = e.parameter.t;
    const invite = findEmailInvitation_(token);
    if (!invite) return emailCampaignPage_(e, 'invalid');
    if (invite.row[4]) return emailCampaignPage_(e, 'already');
    const challenge = emailCampaignRandom_();
    CacheService.getScriptCache().put('email-confirm:' + challenge, token, 900);
    return emailCampaignPage_(e, 'confirm', {token: token, challenge: challenge, url: invite.baseUrl});
  } catch (error) {
    console.error('Email invitation lookup failed: ' + error.name);
    return emailCampaignPage_(e, 'error');
  }
}

function emailCampaignPost_(e) {
  try {
    const input = e.parameter;
    if (input.action !== 'emailRequest' || input.intent !== 'confirm' || !/^[a-f0-9]{64}$/i.test(input.challenge || '') ||
        typeof input.t !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(input.t)) return emailCampaignPage_(e, 'invalid');
    const result = withEmailCampaignLock_(() => {
      const invite = findEmailInvitation_(input.t);
      if (!invite) return 'invalid';
      if (invite.row[4]) return 'already';
      const cache = CacheService.getScriptCache();
      const cacheKey = 'email-confirm:' + input.challenge;
      if (cache.get(cacheKey) !== input.t) return 'expired';
      // A second row can exist after an operator revokes/reissues an invitation.
      // Count the first receipt for the company even if the old row is later edited.
      const companyKey = emailCompanyKey_(invite.row[0]);
      if (emailCampaignRows_(invite.sheet).some(row =>
        row[4] && row[0] && emailCompanyKey_(row[0]) === companyKey)) return 'already';
      invite.sheet.getRange(invite.index, 5, 1, 3).setValues([[new Date(), '신청 접수', '대기']]);
      SpreadsheetApp.flush();
      cache.remove(cacheKey);
      return 'success';
    });
    if (result === 'success') {
      // Recording is authoritative even if a separate notification attempt fails.
      try { deliverEmailCampaignAlert_(input.t); } catch (error) { console.error('Email alert pending: ' + error.name); }
    }
    return emailCampaignPage_(e, result);
  } catch (error) {
    console.error('Email confirmation failed: ' + error.name);
    return emailCampaignPage_(e, 'error');
  }
}

function deliverEmailCampaignAlert_(token) {
  const alert = withEmailCampaignLock_(() => {
    const invite = findEmailInvitation_(token);
    if (!invite || !invite.row[4] || invite.row[6] !== '대기' || MailApp.getRemainingDailyQuota() < 1) return null;
    const sheetUrl = invite.sheet.getParent().getUrl() + '#gid=' + invite.sheet.getSheetId();
    invite.sheet.getRange(invite.index, 7).setValue('발송 중');
    return {company: invite.row[0], email: invite.row[1], time: invite.row[4], sheetUrl: sheetUrl};
  });
  if (!alert) return;
  let status = '발송 완료', sentAt = '';
  try {
    MailApp.sendEmail(EMAIL_CAMPAIGN_ADMIN, '[회계감사 이메일 신청] ' + alert.company, [
      '무료 회계감사 제안서 이메일 신청이 접수되었습니다.',
      '회사명: ' + alert.company,
      '수신자 이메일: ' + alert.email,
      '신청일시: ' + Utilities.formatDate(alert.time, 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss') + ' (한국시간)',
      '', '접수 내용을 확인하고 제안서를 직접 보내 주세요.', alert.sheetUrl
    ].join('\n'));
    sentAt = new Date();
  } catch (error) {
    // A delivery error can be ambiguous. Do not automatically send the same alert again.
    status = '확인 필요';
    console.error('Email alert delivery uncertain: ' + error.name);
  }
  withEmailCampaignLock_(() => {
    const invite = findEmailInvitation_(token);
    if (invite && invite.row[6] === '발송 중') invite.sheet.getRange(invite.index, 7, 1, 2).setValues([[status, sentAt]]);
  });
}

function retryPendingEmailAlerts_() {
  const rows = emailCampaignRows_(emailCampaignSheet_(false));
  rows.filter(row => row[4] && row[5] !== '초대 취소' && row[6] === '대기')
    .forEach(row => deliverEmailCampaignAlert_(emailCampaignToken_(emailCompany_(row[0]), emailRecipient_(row[1]), row[2])));
}

function emailCampaignPage_(e, state, data) {
  if (e.parameter.format === 'json') {
    return json_(state === 'confirm' ? {state: state, challenge: data.challenge} : {state: state});
  }
  const messages = {
    confirm: ['무료 감사 제안서 신청', '아래 버튼을 누르면 초대 메일을 받으신 주소로 제안서를 신청합니다.'],
    success: ['신청이 접수되었습니다', '회계사가 신청 내용을 확인한 뒤 등록된 이메일로 제안서를 보내드립니다.'],
    already: ['이미 접수된 신청입니다', '회계사가 확인 후 등록된 이메일로 제안서를 보내드립니다.'],
    expired: ['확인 시간이 지났습니다', '메일에 있는 신청 링크를 다시 열어 주세요.'],
    invalid: ['사용할 수 없는 신청 링크입니다', '받으신 메일에서 신청 링크를 다시 확인해 주세요.'],
    error: ['잠시 후 다시 시도해 주세요', '메일에서 링크를 다시 열면 신청 상태를 확인할 수 있습니다.']
  };
  const message = messages[state];
  // Dynamic values are limited to approved HTTPS URLs and base64url/hex tokens.
  const form = state === 'confirm' ? '<form action="' + data.url + '" method="post" target="_top" ' +
    'onsubmit="if(navigator.userActivation &amp;&amp; !navigator.userActivation.isActive)event.preventDefault()">' +
    '<input type="hidden" name="action" value="emailRequest">' +
    '<input type="hidden" name="t" value="' + data.token + '">' +
    '<input type="hidden" name="challenge" value="' + data.challenge + '">' +
    '<button type="submit" name="intent" value="confirm">제안서 신청 확인</button></form>' : '';
  return HtmlService.createHtmlOutput('<!doctype html><html lang="ko"><head><meta charset="utf-8">' +
    '<meta name="referrer" content="no-referrer"><style>*{box-sizing:border-box}body{margin:0;background:#f4f7f9;' +
    'color:#172b37;font:16px/1.6 system-ui,sans-serif;padding:48px 16px}main{max-width:520px;margin:auto;' +
    'background:#fff;padding:clamp(24px,7vw,44px);border-top:4px solid #164b56;border-radius:8px}' +
    'h1{font-size:1.5rem;line-height:1.35;margin:0 0 16px}p{margin:0 0 20px}button{background:#164b56;' +
    'color:#fff;font:inherit;font-weight:650;border:0;border-radius:6px;padding:12px 22px;cursor:pointer}' +
    'a{display:inline-block;margin-top:16px;color:#164b56}</style></head><body><main><h1>' +
    message[0] + '</h1><p>' + message[1] + '</p>' + form +
    '<a href="https://audit-proposal.intellic.co.kr/" target="_top" rel="noreferrer">회계감사 홈페이지</a>' +
    '</main></body></html>').setTitle(message[0]).addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
