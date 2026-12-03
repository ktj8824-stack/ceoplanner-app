/* =========================================
   CEO플래너 — 주소·연결 설정
   Supabase 주소와 publishable 키를 넣으면 실제 서버와 연동되고,
   비워 두면 데모 모드(이 브라우저 안에서만 저장)로 동작합니다.
   ⚠️ service_role / sb_secret_ 키는 절대 여기에 넣지 마세요.

   주소: 개발용 PC(localhost)에서는 같은 폴더 파일을,
         배포 후에는 GitHub Pages 주소를 씁니다. 도메인을 바꾸면 APP / WEB 두 줄만 고치세요.
   ========================================= */
(function () {
  const APP = 'https://ktj8824-stack.github.io/ceoplanner-app/';  // CEO 앱 (ceoplanner-app 저장소)
  const WEB = 'https://ktj8824-stack.github.io/ceoplanner-web/';  // 비서 웹 (ceoplanner-web 저장소)
  const isDev = ['localhost', '127.0.0.1', ''].includes(location.hostname) || location.protocol === 'file:';
  const DEV_SECRETARY = WEB;
  const DEV_DRIVER = './driver.html';         // 기사님 배차표 (대표 앱 저장소에 들어 있음)   // 개발 PC의 비서 웹 파일 (분리본에서는 tools/package_split.cjs 가 맞게 바꿔 씀)
  window.CEOP_CONFIG = Object.freeze({
    SUPABASE_URL: 'https://iaccdqcthhtvvetmbryr.supabase.co',   // 서울 서버 (버디 · 마이플래너와 같이 씀 · 이름은 ceo_ 로 구분)
    SUPABASE_KEY: 'sb_publishable_2aCvpHt1ANEtjLvu2aOQGA_fk6afbvA', // 공개용 키 (sb_publishable_ 만)
    // 토스페이먼츠 결제위젯 클라이언트 키 — 지금은 토스 문서용 공개 테스트 키 (실제 돈 안 나감). 가맹 후 live_gck_... 로 교체
    TOSS_CLIENT_KEY: 'test_gck_docs_Ovk5rk1EwkEbP0W43n07xlzm',
    PAY_URL: APP + 'payment.html',   // 아이폰 앱에서는 사파리로 이 결제 화면을 열어요
    LOGIN_DOMAIN: 'ceoplanner.invalid', // 발급 아이디 kim → kim@ceoplanner.invalid (스스로 가입 · 카카오/구글 없음)
    APP_URL: isDev ? './index.html' : APP,
    SECRETARY_URL: isDev ? DEV_SECRETARY : WEB,
    DRIVER_URL: isDev ? DEV_DRIVER : APP + 'driver.html',   // 배차 문자에 넣는 기사님 화면 주소
    // 로그인한 아이디의 역할(대표 · 비서 · 기사)에 맞는 화면 — 이 묶음 안에 있는 화면이면 로그인하자마자 그리로 넘어가요
    // (아이폰 앱 하나로 대표 · 비서 · 기사님이 다 들어와요. 비서 웹 분리본은 tools/package_split.cjs 가 바꿔 씀)
    PAGES: { ceo: './index.html', secretary: './secretary.html', driver: './driver.html' },
    APP_BUNDLE: true,   // 대표 앱 묶음(아이폰 앱 · ceoplanner-app)이면 true — 비서 화면을 폰용으로 간단하게
  });
})();
