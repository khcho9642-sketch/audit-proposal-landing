# 조경호 회계사 서비스 사이트

HTML/CSS/JS로 구성된 회계감사 및 내부회계 서비스 사이트입니다.

## 구성

- `index.html`: 회계감사 랜딩페이지와 기존 신청 폼
- `audit-fees/`, `first-audit/`: 외부감사 비용·준비 안내
- `services/`: 서비스 소개
- `internal-control/`: 내부회계 구축·운영 지원 페이지와 전용 상담 폼
- `api/internal-control-inquiry.js`: 저장 확인 응답을 검증하는 Vercel 함수
- `functions/api/proposal-request.js`: 이메일 링크 신청을 처리하는 Cloudflare Pages Function
- `integrations/internal-control-inquiry.gs`: 별도 Google Apps Script 수신기
- `service-pages.css`: 서비스 페이지 공통 스타일
- `images/`: 페이지에서 사용하는 WebP 이미지

## 배포

현재 운영 도메인 `audit-proposal.intellic.co.kr`의 CNAME은 `audit-proposal-landing.pages.dev`이며 Cloudflare Pages에서 제공됩니다. Pages 프로젝트의 계정·배포 방식은 확인이 필요합니다. `api/internal-control-inquiry.js`와 `vercel.json`은 Vercel용 코드·설정이므로 현재 운영 Pages 사이트에서 그 함수가 실행된다고 가정하지 마세요.

내부회계 문의를 실제로 받으려면 [수신 연결 안내](docs/internal-control-inquiry-setup.md)에 따라 전용 수신기와 서버 환경 변수를 설정해야 합니다. 연결 전에는 신청 버튼이 비활성화되고, 작성 내용 복사만 사용할 수 있습니다. 기존 회계감사 신청 경로는 유지합니다.

정적 호스팅만으로는 서버 함수를 실행할 수 없습니다. Pages Functions의 미리보기 배포와 확인 후 운영 반영하세요.

## 이메일 제안서 신청 알림

한길 HTML 메일의 첫 버튼을 수신자별 서명 링크로 바꾸는 기능은 `functions/api/proposal-request.js`에 분리되어 있습니다. GET은 신청 확인 화면만 표시하고, 확인 POST만 서버에 설정된 관리자 주소로 알림을 요청합니다. 계약 관련 문구가 없는 메일 시안은 `email/hangil-proposal.html`과 `.txt`에 있습니다. 설정과 테스트 절차는 [이메일 버튼 설정 안내](docs/proposal-email-button-setup.md)를 참고하세요. 기존 감사 신청 폼은 변경하지 않습니다.

## 검증

```sh
node --test tests/internal-control-inquiry*.test.js
node --test tests/proposal-request.pages.test.js
node --test tests/hangil-email-template.test.js
```

테스트는 외부 호출을 모의 처리하며 실제 문의를 전송하지 않습니다.
