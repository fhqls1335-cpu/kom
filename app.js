/* AI 비서실 웹 대시보드
 *
 * 사람(나) · 메타 뮤즈 · 피클 AI 세 주체가 같은 대화방에서 말한다.
 * - 로그인: Google ID 토큰 → 릴레이가 24시간 세션 토큰 발급. 토큰은 sessionStorage 에만 저장.
 * - 비서실 지시: 대상 선택 → 1회 질문 → 25초 폴링 → 화면에 띄우면 즉시 ack
 * - 에이전트 채팅방: 28초마다 피드 동기화, 1회 질문 / 자동 회의(4·6·8턴) 토글
 * - 401 이 오면 즉시 로그아웃 화면으로 돌아간다.
 */
(function () {
  "use strict";

  var CONFIG = window.AI_OFFICE_CONFIG || {};
  var TOKEN_KEY = "aiOffice.session";
  var MODE_KEY = "aiOffice.mode";
  var TURNS_KEY = "aiOffice.turns";
  var SENT_KEY = "aiOffice.sent";
  var TARGET_KEY = "aiOffice.target";
  var HIDDEN_KEY = "aiOffice.hiddenUpTo";
  var UNDO_KEY = "aiOffice.undoStack";

  var OFFICE_POLL_MS = 25000;
  var ROOM_POLL_MS = 28000;
  var SENT_LIMIT = 20;

  var els = {};
  var state = {
    token: sessionStorage.getItem(TOKEN_KEY) || "",
    email: "",
    target: sessionStorage.getItem(TARGET_KEY) || "muse",
    mode: sessionStorage.getItem(MODE_KEY) || "single",
    turns: Number(sessionStorage.getItem(TURNS_KEY) || 4),
    sent: readSent(),
    feed: [],
    hiddenUpTo: sessionStorage.getItem(HIDDEN_KEY) || null,
    undoStack: readUndo(),
    officeTimer: null,
    roomTimer: null,
    lastSync: null,
    officeBusy: false,
    roomBusy: false,
    autoBooted: false
  };

  /* ────────────────────────── 유틸 ────────────────────────── */

  function $(id) {
    return document.getElementById(id);
  }

  function readSent() {
    try {
      var raw = sessionStorage.getItem(SENT_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.slice(0, SENT_LIMIT) : [];
    } catch (err) {
      return [];
    }
  }

  function readUndo() {
    try {
      var raw = sessionStorage.getItem(UNDO_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      return [];
    }
  }

  function saveUndo() {
    try {
      sessionStorage.setItem(UNDO_KEY, JSON.stringify(state.undoStack));
    } catch (err) {
      /* 저장 실패는 무시 (화면 상태만 영향을 받음) */
    }
  }

  function saveSent() {
    try {
      sessionStorage.setItem(SENT_KEY, JSON.stringify(state.sent.slice(0, SENT_LIMIT)));
    } catch (err) {
      /* 저장 공간이 가득 차도 화면은 계속 동작 */
    }
  }

  function formatTime(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function answererName(source) {
    return source === "pickle" ? "피클 AI" : "메타 뮤즈";
  }

  // 말풍선 색 종류: 피클 = 민트, 뮤즈(web·agent-room) = 연보라, 나 = 노랑
  function bubbleKind(source) {
    return source === "pickle" ? "pickle" : "agent-room";
  }

  function stripHeader(text) {
    return String(text || "").replace(/^\[자동 회의 \d+\/\d+\][^\n]*\n+/, "");
  }

  function meetingInstruction(message) {
    var text = String(message || "");
    var marker = "[대표님 지시]";
    var at = text.indexOf(marker);
    if (at === -1) return stripHeader(text).trim();
    var body = text.slice(at + marker.length).trim();
    var cut = body.indexOf("\n\n먼저 의견을");
    if (cut > 0) body = body.slice(0, cut);
    return body.trim();
  }

  function setError(node, message) {
    if (!node) return;
    if (!message) {
      node.hidden = true;
      node.textContent = "";
      return;
    }
    node.hidden = false;
    node.textContent = message;
  }

  function clearChildren(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  /* ────────────────────────── API ────────────────────────── */

  function baseUrl() {
    return String(CONFIG.RELAY_BASE_URL || "").trim().replace(/\/+$/, "");
  }

  function configReady() {
    var base = baseUrl();
    var clientId = String(CONFIG.GOOGLE_CLIENT_ID || "");
    return Boolean(base) && base.indexOf("YOUR-") === -1 && clientId.indexOf("YOUR_CLIENT_ID") === -1;
  }

  function handleUnauthorized() {
    sessionStorage.removeItem(TOKEN_KEY);
    state.token = "";
    state.email = "";
    stopPolling();
    showLogin("세션이 만료되었습니다. 다시 로그인해 주세요.");
  }

  async function api(path, options) {
    var opts = options || {};
    var base = baseUrl();
    if (!base || base.indexOf("YOUR-") !== -1) {
      throw new Error("config.js 의 RELAY_BASE_URL 을 먼저 채워 주세요.");
    }
    var url = base + path;
    if (opts.query) {
      var params = new URLSearchParams();
      Object.keys(opts.query).forEach(function (key) {
        var value = opts.query[key];
        if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
      });
      var qs = params.toString();
      if (qs) url += "?" + qs;
    }
    var headers = { "Content-Type": "application/json" };
    if (opts.auth !== false && state.token) headers.Authorization = "Bearer " + state.token;

    var response;
    try {
      response = await fetch(url, {
        method: opts.method || "GET",
        headers: headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        cache: "no-store"
      });
    } catch (err) {
      throw new Error("릴레이 서버에 연결하지 못했습니다. 주소와 네트워크를 확인해 주세요.");
    }

    var data = null;
    try {
      data = await response.json();
    } catch (err) {
      data = null;
    }

    if (response.status === 401 && opts.auth !== false) {
      handleUnauthorized();
      throw new Error("세션이 만료되었습니다. 다시 로그인해 주세요.");
    }
    if (response.status === 429) {
      var wait = response.headers.get("Retry-After") || "잠시";
      throw new Error("요청이 너무 많습니다. " + wait + "초쯤 뒤에 다시 시도해 주세요.");
    }
    if (!response.ok) {
      var detail = data && data.detail ? data.detail : response.status;
      if (typeof detail !== "string") detail = JSON.stringify(detail);
      throw new Error("요청이 처리되지 않았습니다 (" + detail + ").");
    }
    return data || {};
  }

  /* ────────────────────────── 로그인 ────────────────────────── */

  function showLogin(message) {
    if (els.appScreen) els.appScreen.hidden = true;
    if (els.loginScreen) els.loginScreen.hidden = false;
    setError(els.loginError, message || "");
  }

  function showApp() {
    if (els.loginScreen) els.loginScreen.hidden = true;
    if (els.appScreen) els.appScreen.hidden = false;
    if (els.userEmail) els.userEmail.textContent = state.email;
  }

  async function onGoogleCredential(response) {
    setError(els.loginError, "");
    if (!response || !response.credential) {
      setError(els.loginError, "Google 인증 정보를 받지 못했습니다. 다시 시도해 주세요.");
      return;
    }
    try {
      var data = await api("/api/auth/google", {
        method: "POST",
        auth: false,
        body: { credential: response.credential }
      });
      state.token = data.token;
      state.email = data.email || "";
      sessionStorage.setItem(TOKEN_KEY, data.token);
      showApp();
      startPolling();
      syncFeed();
      pollOffice();
    } catch (err) {
      setError(els.loginError, err.message || "로그인에 실패했습니다.");
    }
  }

  function initGoogle() {
    if (!els.gsiButton) return;
    if (String(CONFIG.GOOGLE_CLIENT_ID || "").indexOf("YOUR_CLIENT_ID") !== -1) {
      setError(els.loginNote, "config.js 의 GOOGLE_CLIENT_ID 를 채워 주세요.");
      return;
    }
    if (baseUrl().indexOf("YOUR-") !== -1) {
      setError(els.loginNote, "config.js 의 RELAY_BASE_URL 을 채워 주세요.");
      return;
    }
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      if (window.google && window.google.accounts && window.google.accounts.id) {
        clearInterval(timer);
        window.google.accounts.id.initialize({
          client_id: CONFIG.GOOGLE_CLIENT_ID,
          callback: onGoogleCredential,
          auto_select: false,
          cancel_on_tap_outside: true
        });
        window.google.accounts.id.renderButton(els.gsiButton, {
          type: "standard",
          theme: "filled_black",
          size: "large",
          shape: "pill",
          text: "signin_with",
          locale: "ko"
        });
      } else if (tries > 40) {
        clearInterval(timer);
        setError(els.loginNote, "Google 로그인 스크립트를 불러오지 못했습니다. 새로고침해 주세요.");
      }
    }, 250);
  }

  function logout() {
    try {
      if (state.token && window.google && window.google.accounts && window.google.accounts.id) {
        window.google.accounts.id.disableAutoSelect();
      }
    } catch (err) {
      /* 무시 */
    }
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(HIDDEN_KEY);
    sessionStorage.removeItem(UNDO_KEY);
    state.token = "";
    state.email = "";
    state.hiddenUpTo = null;
    state.undoStack = [];
    stopPolling();
    setError(els.officeError, "");
    setError(els.roomError, "");
    showLogin("");
  }

  /* ────────────────────────── 탭 ────────────────────────── */

  function activateTab(name) {
    var isOffice = name === "office";
    if (els.tabOffice) els.tabOffice.hidden = !isOffice;
    if (els.tabRoom) els.tabRoom.hidden = isOffice;
    if (els.tabButtonOffice) {
      els.tabButtonOffice.classList.toggle("is-active", isOffice);
      els.tabButtonOffice.setAttribute("aria-selected", isOffice ? "true" : "false");
    }
    if (els.tabButtonRoom) {
      els.tabButtonRoom.classList.toggle("is-active", !isOffice);
      els.tabButtonRoom.setAttribute("aria-selected", isOffice ? "false" : "true");
    }
    if (!isOffice) {
      syncFeed();
      scrollThreadToBottom();
    }
  }

  /* ────────────────────────── 탭 1: 비서실 지시 ────────────────────────── */

  function setTarget(target) {
    state.target = target === "pickle" ? "pickle" : "muse";
    sessionStorage.setItem(TARGET_KEY, state.target);
    if (els.targetPicker) {
      Array.prototype.forEach.call(els.targetPicker.querySelectorAll("[data-target]"), function (button) {
        var active = button.getAttribute("data-target") === state.target;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-checked", active ? "true" : "false");
      });
    }
    if (els.officeInput) {
      els.officeInput.placeholder =
        state.target === "pickle"
          ? "피클 AI에게 한 번 물어볼 내용을 적어 주세요."
          : "메타 뮤즈에게 한 번 물어볼 내용을 적어 주세요.";
    }
  }

  function renderOfficeList() {
    if (!els.officeList) return;
    clearChildren(els.officeList);
    if (els.officeCount) els.officeCount.textContent = String(state.sent.length);
    if (!state.sent.length) {
      var empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "아직 보낸 지시가 없습니다.";
      els.officeList.appendChild(empty);
      return;
    }
    state.sent.forEach(function (row) {
      var card = document.createElement("article");
      card.className = "office-card";

      var head = document.createElement("div");
      head.className = "office-card-head";
      var who = document.createElement("span");
      who.className = "office-target";
      who.textContent = row.target === "pickle" ? "피클 AI" : "메타 뮤즈";
      var when = document.createElement("span");
      when.className = "office-time";
      when.textContent = formatTime(row.created_at);
      head.appendChild(who);
      head.appendChild(when);

      var message = document.createElement("p");
      message.className = "office-message";
      message.textContent = row.message;

      var status = document.createElement("p");
      status.className = "office-status";
      if (row.reply) {
        status.classList.add("is-done");
        status.textContent = row.acked ? "답변 도착 · 확인함" : "답변 도착";
      } else {
        status.textContent = "대기 중 · 상대가 확인하면 답이 옵니다";
      }

      card.appendChild(head);
      card.appendChild(message);
      card.appendChild(status);

      if (row.reply) {
        var reply = document.createElement("div");
        reply.className = "office-reply";
        var replyBody = document.createElement("p");
        replyBody.textContent = row.reply;
        reply.appendChild(replyBody);
        card.appendChild(reply);
      }
      els.officeList.appendChild(card);
    });
  }

  async function sendOffice() {
    if (state.officeBusy) return;
    var message = (els.officeInput && els.officeInput.value || "").trim();
    if (!message) {
      setError(els.officeError, "지시 내용을 적어 주세요.");
      return;
    }
    setError(els.officeError, "");
    state.officeBusy = true;
    if (els.officeSend) els.officeSend.disabled = true;
    try {
      var data = await api("/api/muse-chat/send", {
        method: "POST",
        body: { message: message, target: state.target, meeting_turns: 1 }
      });
      state.sent.unshift({
        id: data.item.id,
        message: message,
        target: state.target,
        created_at: data.item.created_at,
        reply: null,
        acked: false
      });
      state.sent = state.sent.slice(0, SENT_LIMIT);
      saveSent();
      renderOfficeList();
      els.officeInput.value = "";
    } catch (err) {
      setError(els.officeError, err.message);
    } finally {
      state.officeBusy = false;
      if (els.officeSend) els.officeSend.disabled = false;
    }
  }

  async function pollOffice() {
    if (!state.token) return;
    var waiting = state.sent.filter(function (row) {
      return !row.reply;
    });
    if (!waiting.length) return;
    try {
      var data = await api("/api/muse-chat/replies", {
        query: { ids: waiting.map(function (row) { return row.id; }).join(",") }
      });
      var fresh = [];
      (data.items || []).forEach(function (item) {
        var row = null;
        for (var i = 0; i < state.sent.length; i += 1) {
          if (state.sent[i].id === item.id) row = state.sent[i];
        }
        if (row && !row.reply) {
          row.reply = item.reply;
          row.replied_at = item.replied_at;
          fresh.push(item.id);
        }
      });
      if (fresh.length) {
        saveSent();
        renderOfficeList();
        // 화면에 띄운 뒤 즉시 확인(ack) 처리
        try {
          await api("/api/muse-chat/ack", { method: "POST", body: { ids: fresh } });
          state.sent.forEach(function (row) {
            if (fresh.indexOf(row.id) !== -1) row.acked = true;
          });
          saveSent();
          renderOfficeList();
        } catch (err) {
          /* ack 실패는 다음 폴링에서 다시 시도 */
        }
      }
    } catch (err) {
      if (err && err.message && err.message.indexOf("세션이 만료") !== -1) return;
      setError(els.officeError, err.message);
    }
  }

  /* ────────────────────────── 탭 2: 채팅방 ────────────────────────── */

  function meetingBadge(item) {
    if (!item || !item.meeting_id) return null;
    var badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = "회의 " + item.turn_index + "/" + item.max_turns;
    return badge;
  }

  function topicLine(topic, maxTurns) {
    var line = document.createElement("p");
    line.className = "topic-line";
    line.textContent = "🤝 자동 회의 " + maxTurns + "턴 · 주제: " + (topic || "회의");
    return line;
  }

  function relayMarker(item) {
    var line = document.createElement("div");
    line.className = "relay-marker";
    if (item.status === "done") {
      line.classList.add("is-done");
      line.textContent = "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + answererName(item.source) + " 답변 완료";
    } else {
      line.textContent = "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + answererName(item.source) + "에게 전달 중";
    }
    return line;
  }

  function bubble(options) {
    var side = options.side === "right" ? "right" : "left";
    var kind = options.kind;
    var row = document.createElement("div");
    row.className = "msg " + side + (options.waiting ? " is-waiting" : "");

    var avatar = document.createElement("div");
    avatar.className = "avatar " + kind;
    avatar.textContent = kind === "me" ? "나" : kind === "pickle" ? "피" : "뮤";
    avatar.setAttribute("aria-hidden", "true");

    var column = document.createElement("div");
    column.className = "msg-column";

    var head = document.createElement("div");
    head.className = "msg-head";
    var name = document.createElement("span");
    name.className = "msg-name";
    name.textContent = options.author;
    head.appendChild(name);
    var badge = options.badge;
    if (badge) head.appendChild(badge);
    if (options.time) {
      var time = document.createElement("span");
      time.className = "msg-time";
      time.textContent = formatTime(options.time);
      head.appendChild(time);
    }

    var body = document.createElement("div");
    body.className = "bubble " + kind + (options.waiting ? " waiting" : "");
    var text = document.createElement("p");
    text.className = "bubble-text";
    text.textContent = options.text;
    body.appendChild(text);

    column.appendChild(head);
    column.appendChild(body);
    if (side === "right") {
      row.appendChild(column);
      row.appendChild(avatar);
    } else {
      row.appendChild(avatar);
      row.appendChild(column);
    }
    return row;
  }

  function renderThread() {
    if (!els.thread) return;
    var nearBottom = isNearBottom();
    clearChildren(els.thread);
    if (!state.feed.length) {
      var empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "아직 대화가 없습니다. 아래에서 회의를 시작해 보세요.";
      els.thread.appendChild(empty);
      return;
    }

    var groups = threadGroups();
    var hidden = groups.filter(groupHidden);
    var shown = groups.filter(function (group) { return !groupHidden(group); });

    if (hidden.length) els.thread.appendChild(tidyNote(hidden));
    shown.forEach(function (group) {
      group.items.forEach(function (item) { renderItem(item); });
    });
    if (nearBottom) scrollThreadToBottom();
  }

  // 회의는 한 덩어리로 다룬다 (턴 1 지시 + 이후 중계·답변을 함께 숨기거나 함께 보여 준다)
  function threadGroups() {
    var groups = [];
    var map = {};
    state.feed.forEach(function (item) {
      var key = item.meeting_id || item.id;
      if (!map[key]) {
        map[key] = { key: key, items: [] };
        groups.push(map[key]);
      }
      map[key].items.push(item);
    });
    return groups;
  }

  function groupHidden(group) {
    if (!state.hiddenUpTo) return false;
    return group.items.every(function (item) {
      return item.status === "done" && item.replied_at && item.replied_at <= state.hiddenUpTo;
    });
  }

  function tidyNote(hiddenGroups) {
    var count = 0;
    hiddenGroups.forEach(function (group) { count += group.items.length; });
    var note = document.createElement("p");
    note.className = "tidy-note";
    note.textContent = "이전 대화 " + count + "건은 화면에서만 정리했습니다 · 되돌리기로 복구";
    return note;
  }

  function renderItem(item) {
    var isMeeting = Boolean(item.meeting_id);
    if (isMeeting && item.turn_index >= 2) {
      els.thread.appendChild(relayMarker(item));
      if (item.reply) {
        els.thread.appendChild(bubble({
          side: "left",
          author: answererName(item.source),
          kind: bubbleKind(item.source),
          text: item.reply,
          badge: meetingBadge(item),
          time: item.replied_at
        }));
      }
      return;
    }
    if (isMeeting) els.thread.appendChild(topicLine(item.topic, item.max_turns));
    els.thread.appendChild(bubble({
      side: "right",
      author: "나",
      kind: "me",
      text: isMeeting ? meetingInstruction(item.message) : item.message,
      badge: isMeeting ? meetingBadge(item) : null,
      time: item.created_at
    }));
    if (item.reply) {
      els.thread.appendChild(bubble({
        side: "left",
        author: answererName(item.source),
        kind: bubbleKind(item.source),
        text: item.reply,
        badge: meetingBadge(item),
        time: item.replied_at
      }));
    } else {
      els.thread.appendChild(bubble({
        side: "left",
        author: answererName(item.source),
        kind: bubbleKind(item.source),
        text: "답변을 기다리는 중…",
        badge: meetingBadge(item),
        waiting: true
      }));
    }
  }

  function tidyThread() {
    var groups = threadGroups();
    var visible = groups.filter(function (group) { return !groupHidden(group); });
    if (!visible.length) {
      setError(els.roomError, "정리할 대화가 없습니다.");
      return;
    }
    state.undoStack.push(state.hiddenUpTo);
    if (state.undoStack.length > 5) state.undoStack.shift();
    state.hiddenUpTo = new Date().toISOString();
    sessionStorage.setItem(HIDDEN_KEY, state.hiddenUpTo);
    saveUndo();
    setError(els.roomError, "");
    renderThread();
    updateUndoButton();
  }

  function undoThread() {
    if (!state.undoStack.length) return;
    state.hiddenUpTo = state.undoStack.pop();
    if (state.hiddenUpTo) sessionStorage.setItem(HIDDEN_KEY, state.hiddenUpTo);
    else sessionStorage.removeItem(HIDDEN_KEY);
    saveUndo();
    renderThread();
    updateUndoButton();
    scrollThreadToBottom();
  }

  function updateUndoButton() {
    if (els.roomUndo) els.roomUndo.disabled = state.undoStack.length === 0;
  }

  function isNearBottom() {
    if (!els.thread) return true;
    return els.thread.scrollHeight - els.thread.scrollTop - els.thread.clientHeight < 120;
  }

  function scrollThreadToBottom() {
    if (!els.thread) return;
    els.thread.scrollTop = els.thread.scrollHeight;
  }

  function updateRoomStatus() {
    if (!els.roomStatus) return;
    var pending = state.feed.filter(function (item) {
      return item.status === "pending";
    });
    if (pending.length) {
      var next = pending[0];
      var text = "다음 답변을 기다려요 · " + answererName(next.source);
      if (next.meeting_id) text += " (회의 " + next.turn_index + "/" + next.max_turns + ")";
      els.roomStatus.textContent = text;
      els.roomStatus.classList.add("is-waiting");
    } else {
      els.roomStatus.classList.remove("is-waiting");
      els.roomStatus.textContent = state.lastSync
        ? "동기화 완료 · " + formatTime(state.lastSync.toISOString())
        : "연결됨";
    }
  }

  async function syncFeed() {
    if (!state.token) return;
    try {
      var data = await api("/api/agent-chat/feed", { query: { limit: 100 } });
      state.feed = data.items || [];
      state.lastSync = new Date();
      renderThread();
      updateRoomStatus();
      setError(els.roomError, "");
    } catch (err) {
      if (err && err.message && err.message.indexOf("세션이 만료") !== -1) return;
      setError(els.roomError, err.message);
    }
  }

  async function sendRoom() {
    if (state.roomBusy) return;
    var message = (els.roomInput && els.roomInput.value || "").trim();
    if (!message) {
      setError(els.roomError, "보낼 내용을 적어 주세요.");
      return;
    }
    setError(els.roomError, "");
    state.roomBusy = true;
    if (els.roomSend) els.roomSend.disabled = true;
    var body = state.mode === "meeting"
      ? { message: message, meeting_turns: state.turns }
      : { message: message, meeting_turns: 1, target: "muse" };
    try {
      await api("/api/muse-chat/send", { method: "POST", body: body });
      els.roomInput.value = "";
      els.roomInput.style.height = "";
      await syncFeed();
    } catch (err) {
      setError(els.roomError, err.message);
    } finally {
      state.roomBusy = false;
      if (els.roomSend) els.roomSend.disabled = false;
    }
  }

  /* ────────────────────────── 입력 방식 토글 ────────────────────────── */

  function updateComposerHint() {
    if (!els.composerHint) return;
    if (state.mode === "meeting") {
      els.composerHint.textContent =
        "회의 " + state.turns + "턴 — 뮤즈와 피클이 번갈아 " + state.turns + "번 답합니다. 첫 줄이 주제가 됩니다.";
      if (els.roomInput) els.roomInput.placeholder = state.turns + "턴 회의로 돌릴 주제를 적어 주세요 (첫 줄이 주제)";
      if (els.roomSendLabel) els.roomSendLabel.textContent = state.turns + "턴 회의 시작";
    } else {
      els.composerHint.textContent = "1회 질문 — 메타 뮤즈에게 한 번 묻고 한 번 답합니다.";
      if (els.roomInput) els.roomInput.placeholder = "메타 뮤즈에게 한 번 물어볼 내용을 적어 주세요";
      if (els.roomSendLabel) els.roomSendLabel.textContent = "질문 보내기";
    }
  }

  function setMode(mode) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    sessionStorage.setItem(MODE_KEY, state.mode);
    if (els.modeButtons) {
      Array.prototype.forEach.call(els.modeButtons, function (button) {
        button.classList.toggle("is-active", button.getAttribute("data-mode") === state.mode);
      });
    }
    if (els.turnPills) els.turnPills.hidden = state.mode !== "meeting";
    updateComposerHint();
  }

  function setTurns(turns) {
    var value = Number(turns);
    state.turns = [4, 6, 8].indexOf(value) !== -1 ? value : 4;
    sessionStorage.setItem(TURNS_KEY, String(state.turns));
    if (els.turnPills) {
      Array.prototype.forEach.call(els.turnPills.querySelectorAll("[data-turns]"), function (button) {
        button.classList.toggle("is-active", Number(button.getAttribute("data-turns")) === state.turns);
      });
    }
    updateComposerHint();
  }

  /* ────────────────────────── 폴링 ────────────────────────── */

  function startPolling() {
    stopPolling();
    state.officeTimer = setInterval(pollOffice, OFFICE_POLL_MS);
    state.roomTimer = setInterval(syncFeed, ROOM_POLL_MS);
  }

  function stopPolling() {
    if (state.officeTimer) clearInterval(state.officeTimer);
    if (state.roomTimer) clearInterval(state.roomTimer);
    state.officeTimer = null;
    state.roomTimer = null;
  }

  /* ────────────────────────── 초기화 ────────────────────────── */

  function cacheElements() {
    els.loginScreen = $("login-screen");
    els.loginNote = $("login-note");
    els.loginError = $("login-error");
    els.gsiButton = $("gsi-button");
    els.appScreen = $("app-screen");
    els.userEmail = $("user-email");
    els.logoutButton = $("logout-button");
    els.tabOffice = $("tab-office");
    els.tabRoom = $("tab-room");
    els.tabButtonOffice = $("tab-button-office");
    els.tabButtonRoom = $("tab-button-room");
    els.targetPicker = $("target-picker");
    els.officeInput = $("office-input");
    els.officeSend = $("office-send");
    els.officeHint = $("office-hint");
    els.officeError = $("office-error");
    els.officeList = $("office-list");
    els.officeCount = $("office-count");
    els.thread = $("thread");
    els.roomStatus = $("room-status");
    els.roomTidy = $("room-tidy");
    els.roomUndo = $("room-undo");
    els.roomInput = $("room-input");
    els.roomSend = $("room-send");
    els.roomSendLabel = $("room-send-label");
    els.roomError = $("room-error");
    els.composerHint = $("composer-hint");
    els.turnPills = $("turn-pills");
    els.modeButtons = document.querySelectorAll("[data-mode]");
  }

  function bindEvents() {
    if (els.logoutButton) els.logoutButton.addEventListener("click", logout);
    if (els.tabButtonOffice) els.tabButtonOffice.addEventListener("click", function () { activateTab("office"); });
    if (els.tabButtonRoom) els.tabButtonRoom.addEventListener("click", function () { activateTab("room"); });
    if (els.targetPicker) {
      els.targetPicker.addEventListener("click", function (event) {
        var button = event.target.closest("[data-target]");
        if (button) setTarget(button.getAttribute("data-target"));
      });
    }
    if (els.officeSend) els.officeSend.addEventListener("click", sendOffice);
    if (els.officeInput) {
      els.officeInput.addEventListener("keydown", function (event) {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") sendOffice();
      });
    }
    if (els.roomSend) els.roomSend.addEventListener("click", sendRoom);
    if (els.roomTidy) els.roomTidy.addEventListener("click", tidyThread);
    if (els.roomUndo) els.roomUndo.addEventListener("click", undoThread);
    if (els.roomInput) {
      els.roomInput.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          sendRoom();
        }
      });
      els.roomInput.addEventListener("input", function () {
        els.roomInput.style.height = "auto";
        els.roomInput.style.height = Math.min(els.roomInput.scrollHeight, 160) + "px";
      });
    }
    if (els.modeButtons) {
      Array.prototype.forEach.call(els.modeButtons, function (button) {
        button.addEventListener("click", function () {
          setMode(button.getAttribute("data-mode"));
        });
      });
    }
    if (els.turnPills) {
      els.turnPills.addEventListener("click", function (event) {
        var button = event.target.closest("[data-turns]");
        if (button) setTurns(button.getAttribute("data-turns"));
      });
    }
  }

  async function boot() {
    if (state.autoBooted) return;
    state.autoBooted = true;
    cacheElements();
    bindEvents();
    setTarget(state.target);
    setMode(state.mode);
    setTurns(state.turns);
    updateUndoButton();
    renderOfficeList();
    initGoogle();

    if (!configReady()) {
      setError(els.loginNote, "config.js 의 RELAY_BASE_URL 과 GOOGLE_CLIENT_ID 를 채운 뒤 새로고침해 주세요.");
    }

    if (!state.token) {
      showLogin("");
      return;
    }
    try {
      var me = await api("/api/auth/me");
      state.email = me.email || "";
      showApp();
      renderOfficeList();
      startPolling();
      await Promise.all([syncFeed(), pollOffice()]);
    } catch (err) {
      if (!state.token) return; // 401 → 이미 로그인 화면으로 전환됨
      showLogin(err.message);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
