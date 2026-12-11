// Apps Script names ending in "_" are private to server-side code.
function renderCampaignEmail_(issuedUrl) {
  const match = typeof issuedUrl === 'string' && issuedUrl.match(/\?action=emailRequest&t=([A-Za-z0-9_-]{43})$/);
  if (!match || !emailCampaignIssuedBase_(issuedUrl, match[1])) throw new Error('기업별 신청 링크를 확인해 주세요.');
  const invite = findEmailInvitation_(match[1]);
  if (!invite) throw new Error('시트에서 유효한 기업 초대를 찾을 수 없습니다.');
  const companyName = emailCompany_(invite.row[0]);
  const requestUrl = EMAIL_CAMPAIGN_WEB_APP + match[0];
  const template = HtmlService.createTemplateFromFile('CampaignEmail');
  template.requestUrl = requestUrl;
  template.companyName = companyName;
  return {
    subject: `[${companyName}] 2027 사업연도 외부감사 제안 | 한길회계법인`,
    htmlBody: template.evaluate().getContent(),
    body: `무료 감사 제안서 이메일로 받기
${requestUrl}
링크를 한 번 누르면 신청이 접수됩니다. 담당 회계사가 이 메일 주소로 제안서를 보내드립니다.

안녕하세요, ${companyName} 재무·회계 담당자님. 한길회계법인 조경호 공인회계사입니다.

2027 사업연도 외부감사인 선임을 검토하고 계신 기업에 회계감사 서비스를 제안드립니다.

합리적인 감사보수: 회사 규모와 감사 범위를 고려한 맞춤형 보수 제안
AI 기반 감사 자동화: 재무자료 분석, 계정별 대사 및 반복 업무 효율화
회사 담당자의 업무 부담 감소: 감사 요청자료 및 진행 현황의 체계적인 관리
담당 회계사와 직접 소통: 주요 회계 쟁점 및 감사 준비사항 검토

회계감사 서비스 자세히 보기: https://audit-proposal.intellic.co.kr/

감사는 끝나도, 결산 경쟁력은 남습니다.
조경호 공인회계사 | 한길회계법인
010-8930-9642 / khcho@hangilac.co.kr
서울시 강남구 선릉로 514, 성원타워 13층
수신거부: khcho@hangilac.co.kr로 회신해 주세요.`
  };
}

// Run from the Apps Script editor. The only recipient is the test mailbox.
function sendCampaignTestEmail_() {
  const recipient = 'khcho981@naver.com';
  const invitation = getOrCreateEmailInvitation_('회계감사 신청 테스트', recipient);
  const message = renderCampaignEmail_(invitation.url);
  MailApp.sendEmail({
    to: recipient,
    subject: message.subject,
    name: '한길회계법인 조경호 공인회계사',
    replyTo: 'khcho@hangilac.co.kr',
    body: message.body,
    htmlBody: message.htmlBody
  });
}
