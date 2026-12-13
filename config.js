/* AI 비서실 웹 대시보드 설정
 *
 * 여기에는 절대 비밀값을 넣지 않습니다.
 *   - RELAY_BASE_URL  : Render 에 배포한 릴레이 서버 주소 (예: https://ai-office-relay.onrender.com)
 *   - GOOGLE_CLIENT_ID: Google Cloud 콘솔의 '웹 애플리케이션' OAuth 클라이언트 ID (공개 값)
 *
 * 공용 키(RELAY_SHARED_KEY)는 브라우저에 절대 넣지 않습니다. 서버 환경변수로만 존재합니다.
 */
window.AI_OFFICE_CONFIG = {
  RELAY_BASE_URL: "https://YOUR-SERVICE.onrender.com",
  GOOGLE_CLIENT_ID: "YOUR_CLIENT_ID.apps.googleusercontent.com"
};
