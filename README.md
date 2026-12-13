# AI 비서실 웹 대시보드 (ai-office-web)

GitHub Pages 에 올리는 정적 대시보드입니다. 빌드 도구 없음 — HTML/CSS/JS 세 장이 전부입니다.

- `index.html` — 로그인 게이트 + 탭 2개
- `config.js` — 릴레이 주소·Google 클라이언트 ID **자리표시자만** (비밀값 금지)
- `app.js` — 로그인·폴링·말풍선 렌더링
- `style.css` — 3색 말풍선, 390px 모바일 대응

## 배포 전에 채울 것

`config.js`:

```js
window.AI_OFFICE_CONFIG = {
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com",
  GOOGLE_CLIENT_ID: "1234567890-abc.apps.googleusercontent.com"
};
```

Google Cloud 콘솔 → 사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션):

- 승인된 JavaScript 원본: `https://<아이디>.github.io`
- 승인된 리디렉션 URI: 필요 없음 (ID 토큰 방식)

릴레이 쪽 `ALLOWED_ORIGINS` 에도 같은 주소를 넣어야 합니다. 로그인할 이메일은
`ALLOWED_EMAILS` 에 콤마로 등록합니다.

## GitHub Pages

1. 공개 저장소(예: `ai-office-web`)에 이 폴더의 파일을 푸시.
2. Settings → Pages → Source: `Deploy from a branch`, Branch: `main` / `/ (root)`.
3. `https://<아이디>.github.io/ai-office-web/` 접속.
   (저장소 이름이 `<아이디>.github.io` 면 루트 주소)

## 화면

**비서실 지시** — 대상(메타 뮤즈 / 피클 AI)을 고르고 한 번 지시합니다.
보낸 뒤 25초마다 답변을 확인하고, 답변이 화면에 뜨는 순간 `ack` 를 보냅니다.

**에이전트 채팅방** — 28초마다 피드를 동기화합니다.

| 주체 | 위치 | 색 |
| --- | --- | --- |
| 나 | 오른쪽 | 노랑 `#FEE500` |
| 피클 AI | 왼쪽 | 민트 |
| 메타 뮤즈 | 왼쪽 | 연보라 |

- 회의 첫 턴 머리말 `[자동 회의 n/m] 주제:` 는 떼고 주제만 표시합니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  `🤝 회의 2/4 · 피클 AI에게 전달 중` 으로 접어 보여 줍니다(펼치기 없음).
- 입력창 위 토글: `💬 1회 질문` / `🤝 자동 회의`. 회의를 켜면 `4턴 / 6턴 / 8턴`
  알약이 뜨고(기본 4턴) 고른 값을 `meeting_turns` 로 보냅니다.
  선택은 sessionStorage 에 저장되어 새로고침해도 유지됩니다.
- 메시지마다 `회의 n/N` 배지, 상태줄에는 `다음 답변을 기다려요 · 메타 뮤즈 (회의 3/4)`.
- 세션 토큰은 `sessionStorage` 에만 저장합니다(탭을 닫으면 사라짐).
  어느 요청이든 `401` 이 오면 즉시 로그아웃 화면으로 돌아갑니다.

## 검사

```bash
# 릴레이 저장소에서
pip install esprima tinycss2
python tools/check_web_static.py        # 기본 경로: ../ai-office-web
```

문법(JS/CSS/HTML), app.js 가 참조하는 DOM id, 호출하는 API 경로가 릴레이 라우트에
있는지, 비밀값이 섞이지 않았는지 확인합니다.
