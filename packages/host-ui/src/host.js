// 호스트 연결의 브라우저 쪽(011 2.2절). 플러그인 화면과는 postMessage 로만 이야기하고, 받은 메시지는 모두 검사한다.
const KEY_NAME = 'aic-key';
const DOC_NAME = 'aic-document';

// ---- 화면의 언어 ----
// 화면의 언어(rawdev 2026-11-25). 한국어가 원문이고, 영어는 lang-en.js 가 둔 사전(AIC_LANG_EN, 한국어 원문 -> 영어)에서 찾는다. 언어는
// 처음 그리기 전에 코어의 GET /api/settings 로 정한다(loadLanguage). 바꾸면 저장한 뒤 화면을 다시 연다. 플러그인 화면은 capabilities 의
// language 로 같은 값을 받고, 따를지는 플러그인이 정한다. 시험은 이 칸(끝 표시까지)을 vm 에 넣어 t() 를 쓴다.
let lang = 'ko';
// 사람이 쥔 커서를 AI 가 쓰려 할 때 바로 넘기는가(cursor.md 6절 8번). 언어와 함께 GET /api/settings 로 읽는다
let cursorToAi = true;
const LANG_EN = typeof globalThis.AIC_LANG_EN === 'object' && globalThis.AIC_LANG_EN !== null ? globalThis.AIC_LANG_EN : {};
const langMissing = new Set(); // 사전에 없어 한국어로 보인 글. 한 번만 알린다
// 고르는 칸에는 언어마다 그 언어로 쓴 이름을 보인다
const LANGUAGE_NAMES = { ko: '한국어', en: 'English' };

/**
 * 사람이 읽는 화면 글. text 는 한국어 원문이고 vars 의 값이 {이름} 자리에 들어간다. 한국어 화면은 원문 그대로이고, 영어 화면은 사전의 글을
 * 쓰되 없으면 원문을 쓰고 콘솔에 한 번 알린다.
 */
function t(text, vars) {
  let out = text;
  if (lang === 'en') {
    if (Object.prototype.hasOwnProperty.call(LANG_EN, text)) out = LANG_EN[text];
    else if (!langMissing.has(text)) {
      langMissing.add(text);
      console.warn(`AIC: no English text for "${text}"`);
    }
  }
  return fillText(out, vars);
}

/** {이름} 자리에 vars 의 값을 넣는다. vars 에 없는 이름은 그대로 둔다. */
function fillText(text, vars) {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name) => (Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole));
}

/** 같은 한국어가 두 뜻일 때. 영어 사전에서 "문맥|원문" 을 먼저 찾는다(예: 화면의 [지우기] 와 메모의 [지우기]). */
function tIn(context, text, vars) {
  const key = `${context}|${text}`;
  return lang === 'en' && Object.prototype.hasOwnProperty.call(LANG_EN, key) ? fillText(LANG_EN[key], vars) : t(text, vars);
}

/** 날짜와 수를 적는 지역 설정. */
const dateLocale = () => (lang === 'en' ? 'en-US' : 'ko-KR');

// ---- 화면의 언어 끝 ----

// index.html 의 고정 글 가운데 영어로 바꾸는 속성
const LANG_ATTRS = ['title', 'aria-label', 'placeholder', 'alt'];

/** 영어 화면에서 root 아래의 글 노드와 속성 가운데 사전에 있는 것을 바꾼다. 앞뒤 공백은 그대로 둔다. */
function translateStatic(root) {
  const has = (s) => s !== '' && Object.prototype.hasOwnProperty.call(LANG_EN, s);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement?.closest('style, script')) continue;
    const text = n.nodeValue.trim();
    if (has(text)) n.nodeValue = n.nodeValue.replace(text, () => LANG_EN[text]);
  }
  for (const el of root.querySelectorAll('*')) {
    for (const a of LANG_ATTRS) {
      const v = el.getAttribute(a)?.trim();
      if (v && has(v)) el.setAttribute(a, LANG_EN[v]);
    }
  }
}

/**
 * 화면의 언어를 코어에서 읽어 정한다. 키가 없으면 이 브라우저의 언어이고, 읽지 못하면(설정이 없는 옛 코어) 한국어다. 영어면 index.html 의
 * 고정 글을 바꾸고, 그동안 숨겨 둔 화면(index.html 의 lang-wait)을 보인다.
 */
async function loadLanguage() {
  try {
    if (!key) lang = String(navigator.language ?? '').toLowerCase().startsWith('ko') ? 'ko' : 'en';
    else {
      const r = await api('/api/settings');
      if (r?.language === 'en' || r?.language === 'ko') lang = r.language;
      cursorToAi = r?.cursorToAi === true;
    }
  } catch {
    // 한국어로 둔다
  }
  document.documentElement.lang = lang;
  if (lang !== 'ko') translateStatic(document);
  document.documentElement.classList.remove('lang-wait');
}

/** 언어를 바꾼다. 코어에 저장한 뒤 화면을 다시 연다(다른 창은 settings 알림을 받고 다시 연다). */
async function chooseLanguage(code) {
  if (code === lang) return;
  try {
    const r = await api('/api/settings/language', { method: 'POST', body: JSON.stringify({ language: code }) });
    if (r?.ok === false) throw new Error(refusalText(r));
    location.reload();
  } catch (err) {
    setStatus(err.message, true);
  }
}

/** 다른 창에서 설정을 바꿨다(settings 알림). 언어가 지금 화면과 다르면 다시 열고, 커서 설정은 다시 열지 않고 고쳐 그린다. */
async function refreshSettings() {
  try {
    const r = await api('/api/settings');
    if ((r?.language === 'en' || r?.language === 'ko') && r.language !== lang) location.reload();
    if (typeof r?.cursorToAi === 'boolean' && r.cursorToAi !== cursorToAi) {
      cursorToAi = r.cursorToAi;
      renderCursorNote();
      renderSettings();
      renderTurns();
    }
  } catch {
    // 다음 알림에서 다시 본다
  }
}

const statusEl = document.getElementById('status');
const watchStateEl = document.getElementById('watchState');
const message = document.getElementById('message');
// 처음 화면(032 35.2절). 작업을 열지 않았을 때 주 화면에 보이고, 연 뒤에는 위쪽 줄의 작업 이름(workOpen)이나 + 버튼으로 여는 창에 같은 것을 그린다
const homeEl = document.getElementById('home');
const homeDialog = document.getElementById('homeDialog');
const homeBody = document.getElementById('homeBody');
const workOpenEl = document.getElementById('workOpen');
const workTitleEl = document.getElementById('workTitle');
const workStorageEl = document.getElementById('workStorage');
let frame = document.getElementById('view'); // 플러그인 화면을 올릴 때마다 새 iframe 으로 바꾼다(loadFrame)
const side = document.getElementById('side');
const intentEl = document.getElementById('intent');
const briefSectionEl = document.getElementById('briefSection');
const briefBoxEl = document.getElementById('briefBox');
const briefHeadEl = document.getElementById('briefHead');
const briefEl = document.getElementById('brief');
const memosEl = document.getElementById('memos');
const memoFindEl = document.getElementById('memoFind');
const memoSearchEl = document.getElementById('memoSearch');
const memoCountEl = document.getElementById('memoCount');
const memoPagerEl = document.getElementById('memoPager');
const dialog = document.getElementById('dialog');
const editingEl = document.getElementById('editing');
const switchWrap = document.getElementById('switchMenuWrap');
const instanceToggle = document.getElementById('instanceToggle');
const switchMenu = document.getElementById('switchMenu');
// 지운 화면의 접힌 칸(032 41.5절). 칸은 그대로 두고 제목과 줄만 바꾼다. 다시 그려도 사람이 펼친 것이 접히지 않는다
const removedScreens = document.getElementById('removedScreens');
const removedHead = document.getElementById('removedHead');
const removedList = document.getElementById('removedList');
// 보관 작업으로 옮긴 화면의 접힌 칸, 고르기 띠, 목록 머리의 [새 그룹] 과 [고르기](032 43절)
const movedScreens = document.getElementById('movedScreens');
const movedHead = document.getElementById('movedHead');
const movedList = document.getElementById('movedList');
const pickBar = document.getElementById('pickBar');
const pickToggle = document.getElementById('pickToggle');
const groupAddBtn = document.getElementById('groupAdd');
// 화면 목록 머리의 [화면 추가] 아이콘과 그 아래에 열리는 플러그인 목록(rawdev 2026-12-19)
const screenAddWrap = document.getElementById('screenAddWrap');
const screenAddBtn = document.getElementById('screenAdd');
const screenAddMenu = document.getElementById('screenAddMenu');
const band = document.getElementById('band');
const waitBox = document.getElementById('waitBox');
// 이 사람이 커서를 쥐고 있다는 한 줄. 팁 줄 바로 아래다(rawdev 2026-12-07)
const cursorNoteEl = document.getElementById('cursorNote');
// 위쪽 줄의 붙어 있는 참여자 표시와 [고치기] [완료] 버튼(032 47절)
const presenceEl = document.getElementById('presenceMarks');
const cursorBtn = document.getElementById('cursorBtn');
const linkView = document.getElementById('linkView');
// 등록 사이트의 알림으로 막은 플러그인(036 18절)의 화면 자리에 보이는 경고
const blockedViewEl = document.getElementById('blockedView');
const waitEl = document.getElementById('wait');

// 사람의 조작을 저장하고 그 결과를 다시 그릴 때까지 기다림 창을 띄운다. 0.5초 안에 끝나면 띄우지 않는다(보통의 저장이 깜빡이지 않게).
// 저장이 끝나면 그 revision 이상을 그렸다는 알림(rendered)이나, 알림을 보내지 않는 화면이면 다시 읽기가 끝날 때 닫는다.
let waitShowTimer = null;
let waitEndTimer = null;
let waitRev = null;
function startWait(text = t('저장하는 중입니다')) {
  clearTimeout(waitEndTimer);
  waitEndTimer = null;
  waitRev = null;
  const label = document.getElementById('waitText');
  if (label) label.textContent = text;
  if (!waitShowTimer && waitEl.hidden) waitShowTimer = setTimeout(() => { waitShowTimer = null; waitEl.hidden = false; renderBusyNote(); }, 500);
}
function endWait() {
  clearTimeout(waitShowTimer);
  clearTimeout(waitEndTimer);
  waitShowTimer = null;
  waitEndTimer = null;
  waitRev = null;
  waitEl.hidden = true;
  // 기다림 창이 알리던 "작업 중" 을 아래쪽 줄이 이어 받는다
  renderBusyNote();
}
/** 저장은 끝났고 화면이 그 revision 을 그리기를 기다린다. 알림이 오지 않아도 8초 뒤에는 닫는다. */
function endWaitAfterDraw(rev) {
  waitRev = rev;
  clearTimeout(waitEndTimer);
  waitEndTimer = setTimeout(endWait, 8000);
}
function drewUpTo(base) {
  if (waitRev && base && seqOf(base) >= seqOf(waitRev)) endWait();
}

// ---- 다른 작업을 기다리는 표시(rawdev 2026-12-15) ----
// 플러그인 호출은 코어의 주 스레드에서 돈다. 한 호출이 도는 동안 코어는 다른 요청에 답하지 못하고, 이 화면의 요청도 그 호출이 끝나기를 기다린다.
// 코어에 보낸 요청(api)의 답이 BUSY_NOTE_MS 안에 오지 않으면 화면 아래쪽 가운데의 작은 줄(#busyNote)로 알리고, 답이 오면 내린다. 빨리 오는 답에는
// 보이지 않는다. 늦은 까닭이 이 화면의 요청이 부른 플러그인 호출이면 코어가 알린다(작업에 매이지 않는 알림 연결의 plugin-call). 그 호출이 도는
// 동안은 "작업 중입니다" 이고, 그 밖에는 "다른 작업이 끝나기를 기다리는 중입니다" 다. 줄은 누름을 막지 않는다. 저장 기다림 창(#wait)이 떠 있으면
// "작업 중" 은 그 창이 이미 알리므로 줄을 보이지 않는다. 시험은 이 칸(끝 표시까지)을 vm 에 넣어 돌린다(tests/e2e/host-busy-note.test.ts)
const BUSY_NOTE_MS = 800;
// 코어가 호출이 끝났다고 알린 뒤에도 이만큼은 "작업 중" 으로 둔다. 끝 알림이 답보다 조금 먼저 와도 글이 잠깐 바뀌지 않게 한다
const BUSY_OWN_GRACE_MS = 300;
const busyNoteEl = document.getElementById('busyNote');
const busyTextEl = document.getElementById('busyText');
const busyPending = new Map(); // 답을 기다리는 요청. 요청 표 -> 보낸 때(ms)
const busyOwn = new Map(); // 이 화면의 요청이 부른 플러그인 호출. 요청 표 -> 도는 중이면 null, 끝났으면 끝 알림을 받은 때(ms)
let busyTimer = null;

/** 요청을 보내기 전에 부른다. 그 요청의 표를 돌려준다. */
function busyStart() {
  const tag = newRequestId();
  busyPending.set(tag, Date.now());
  renderBusyNote();
  return tag;
}

/** 요청의 답이 왔다. 실패해도 부른다. */
function busyEnd(tag) {
  busyPending.delete(tag);
  busyOwn.delete(tag);
  renderBusyNote();
}

/** 코어의 plugin-call 알림. 몸은 한 줄의 JSON 이다. 이 화면이 답을 기다리는 요청의 것만 받는다. */
function onPluginCall(raw) {
  let e;
  try {
    e = JSON.parse(raw);
  } catch {
    return;
  }
  if (!e || typeof e.request !== 'string' || !busyPending.has(e.request)) return;
  if (e.phase === 'start') busyOwn.set(e.request, null);
  else if (e.phase === 'end' && busyOwn.has(e.request)) busyOwn.set(e.request, Date.now());
  else return;
  renderBusyNote();
}

/**
 * now 에 보일 것. state 는 늦은 요청이 없으면 null, 늦은 요청 가운데 이 화면의 요청이 부른 호출이 도는 것이 있으면 'own', 아니면 'other' 다.
 * next 는 다시 볼 때까지의 ms 이고, 시간이 지나도 바뀔 것이 없으면 null 이다.
 */
function busyNow(now) {
  let state = null;
  let next = null;
  const soon = (ms) => {
    next = next === null ? ms : Math.min(next, ms);
  };
  for (const [tag, at] of busyPending) {
    const ended = busyOwn.get(tag);
    const own = busyOwn.has(tag) && (ended === null || now - ended < BUSY_OWN_GRACE_MS);
    if (own && ended !== null) soon(ended + BUSY_OWN_GRACE_MS - now);
    const left = at + BUSY_NOTE_MS - now;
    if (left > 0) soon(left);
    else if (own) state = 'own';
    else state ??= 'other';
  }
  return { state, next };
}

function renderBusyNote() {
  clearTimeout(busyTimer);
  busyTimer = null;
  const { state, next } = busyNow(Date.now());
  if (next !== null) busyTimer = setTimeout(renderBusyNote, next);
  const shown = state === 'other' || (state === 'own' && waitEl.hidden);
  busyNoteEl.hidden = !shown;
  if (!shown) return;
  busyNoteEl.dataset.busy = state;
  const text = state === 'own' ? t('작업 중입니다') : t('다른 작업이 끝나기를 기다리는 중입니다');
  // 같은 글을 다시 쓰지 않는다. 읽어 주는 프로그램이 거듭 읽지 않게 한다
  if (busyTextEl.textContent !== text) busyTextEl.textContent = text;
}
// ---- 다른 작업을 기다리는 표시 끝 ----

function storageGet(name) {
  try {
    return sessionStorage.getItem(name);
  } catch {
    return null;
  }
}

function storageSet(name, value) {
  try {
    sessionStorage.setItem(name, value);
  } catch {
    // 저장하지 못해도 이번 화면은 돈다
  }
}

function readKey() {
  const m = /^#key=([0-9a-f]+)$/.exec(location.hash);
  if (m) {
    storageSet(KEY_NAME, m[1]);
    history.replaceState(null, '', location.pathname);
    return m[1];
  }
  return storageGet(KEY_NAME);
}

const key = readKey();
let documentId = null;
let latestRev = null;
let frameReady = false;
let stream = null;
// 메모함 칸(029 7.1절). 플러그인 화면이 그리는 readConcept 와 같은 기준의 응답만 쓴다.
let conceptOk = false;
let memoState = null;
let memoSeq = 0;
// 고치는 칸은 연 때의 기준 revision 을 지닌다. 그사이 읽은 상대 변경을 사람이 검토한 것처럼 보내지 않는다(011 11.2절).
let memoEdit = null; // { id, draft, base } 새 메모는 id 가 null 이다
const memoOpen = new Set(); // 펼쳐 둔 메모의 id(한 번에 하나). 나머지는 앞 세 줄만 보인다
const MEMO_PAGE_SIZE = 20; // 한 쪽에 보이는 메모 수
let memoQuery = ''; // 메모 검색 단어(공백으로 나눈 단어가 모두 든 메모만 보인다)
let memoPage = 0; // 지금 쪽(0부터)
let intentEdit = null; // { text, base }
let briefEdit = null; // { text, base } 작업 개요(draft_work_reading_note.md 8절)
let lastOwn = null;
// 편집 인스턴스와 옮기기(032 10.1절). 주 화면은 늘 편집 인스턴스의 화면이고, 플러그인 화면의 읽기와 조작은 그 인스턴스로 간다.
let shownInstance = null;
// 주 화면의 iframe 에 올린 화면(플러그인 id, 작업 id, 인스턴스 id). 화면의 보기 상태(readViewState, saveViewState)를 둘 열쇠다. 주소를 바꿀 때 함께
// 정하므로, 작업이나 인스턴스를 옮기는 사이에 앞 화면이 늦게 부른 것이 새 화면의 것에 쓰이지 않는다
let frameScreen = null; // { plugin, doc, instance }
let instancesState = null; // { instances, editing, proposal, lastSwitch, latest }
/** 그 화면을 사람에게 적는 이름과, 지금 열 수 있는 화면인가. 이름이 같은 화면이 있을 수 있어 id 를 붙인다. 목록에 없으면 id 만이다. */
function screenPlace(id) {
  const i = instancesState?.instances.find((x) => x.id === id);
  return { name: i ? `${i.title}(${id})` : id, active: !instancesState || i?.active === true };
}
// 마지막으로 읽은 화면들의 플러그인. 바뀌면 작업 폴더를 꼭 써야 하는 화면이 더해졌는지 코어에 묻는다(askRequiredFolder)
let instanceKinds = null; // { doc, kinds }
let instancesSeq = 0;
// 읽는 중에 또 부르면 끝난 뒤 한 번만 더 읽는다. 옮김 하나에 알림이 둘(revision, switch) 오고 보낸 쪽도 읽으므로 세 번 읽던 것을 줄인다
let instancesBusy = null;
let instancesAgain = false;
let switchBusy = false;
// 사람이 목적지를 골라 옮기는 요청이 가 있는 동안 받은 revision 알림. 옮겨지면 주 화면을 통째로 바꾸므로 앞 화면이 개념을 다시 읽지 않게 한다
let heldChange = null; // { rev } 또는 null
let holdingChange = false;
// 옮긴 응답을 받자마자 시작한 화면 읽기. 인스턴스 읽기가 같은 일을 또 하지 않게 한다
let screenLoading = null;
// 주 화면의 플러그인이 capabilities() 로 받은 편집 가능 여부. 커서가 AI 에게 있으면 false 로 준다(032 33절 7번). 플러그인은 화면을 올릴 때
// 한 번만 묻기 때문에, 커서를 쥔 쪽이 바뀌면 화면을 다시 올려 새 값을 받게 한다. 아직 묻지 않았으면 null 이다
let frameEdit = null;
// 이 화면을 올린 뒤 사람이 플러그인 화면 안에 들어간 적이 있는가(noteFrameUse). 있으면 쓰다가 저장하지 않은 글이 있을 수 있으므로, 사람이 누르지
// 않았는데 커서가 다른 쪽으로 가도 다시 올리지 않는다(cursor.md 14절 3번)
let frameUsed = false;
let conceptConflicts = 0;
let statusNote = null; // "AI 확인 없이 옮김" 처럼 옮긴 뒤 상태 줄 앞에 붙이는 말
// 기다림 상자(032 22절 4번). 띠가 AI 의 확인을 기다릴 때만 보인다. AI 의 활동은 /activity 로 읽고, 받은 작업 id 를 함께 둔다.
let activityState = null; // { doc, ai }
let activitySeq = 0;
let waitBoxTimer = null;
// 그린 기준(032 10.3절). 받은 개념 읽기의 기준과 화면이 다 그린 기준은 다르다. 화면이 ready 에 rendered: true 를 밝히면
// 옮기기의 base 로 화면이 그렸다고 알린 기준만 쓴다. 호스트는 읽기 응답마다 표(renderToken)를 붙이고, 화면은 다 그린 뒤
// 그 표를 돌려보낸다. 표는 화면 세대에 묶여 있어, 세대가 바뀌면(작업, 화면, 인스턴스, ready) 지난 표는 모두 버린다.
let frameRenders = false;
let drawnRev = null;
let screenGen = 0;
let tokenSeq = 0;
let renderTokens = new Map(); // 표 -> 그 읽기의 기준 revision. 지금 세대의 것만 있다
// 지금 세대에서 화면이 그렸다고 알린 기준 revision 들(032 30절). 개념 화면 선택과 다시 잰 값, 출력 저장의 기준은 이 가운데 하나여야 한다
let renderedRevs = new Set();
// 주 화면의 종류(032 10.2절). 편집 인스턴스가 외부 연결이면 iframe 을 숨기고 호스트가 기본 화면을 그린다('link'). 숨긴 플러그인
// 화면은 그대로 두되 알림을 보내지 않고 부름을 받지 않는다. 기본 화면은 호스트가 다 그린 때를 알므로 그린 기준을 스스로 정한다.
let screenKind = 'plugin';
let pluginRenders = false; // 플러그인 화면이 ready 에서 밝힌 것. 기본 화면에서 플러그인 화면으로 돌아올 때 다시 쓴다
// 등록 사이트의 알림으로 막은 플러그인(036 18절)이면 그 화면 읽기({ instance, package, title, blocked }). 화면을 내리고 그 자리에 경고를 보인다
let blockedShown = null;

/** 세대를 바꾼다. 앞 세대의 읽기 응답과 알림은 그린 기준이 되지 못한다. 앞 화면에서 고르기만 한 것도 지운다. */
// 화면의 진행 중인 relayCall(relay.md 5절 2번). 화면이 바뀌면 끊어 코어가 호출을 취소하게 하고, 답이 앞 화면에 가지 않게 한다
const relayCallsLive = new Set(); // AbortController
// 사람이 확인 창에서 [취소] 한 (작업, 화면, name). 같은 화면이 다시 부를 때 창을 거듭 띄우지 않는다. 화면을 다시 열면(showScreen) 다시 묻는다.
// 플러그인 화면이 ready 를 다시 보내는 것으로는 지우지 않는다. 화면이 스스로 확인 창을 거듭 띄우지 못하게 하기 위해서다
const relayDeclined = new Set();
// 설계를 바꿔 보거나 다른 작업을 열면 이전 화면에서 열었던 대화 연결 창만 닫는다.
let routineDialog = null;

/** opened 는 주 화면을 새로 연 것(showScreen)이다. 그때는 앞서 [취소] 한 중개기도 다시 묻는다. */
function newScreenGeneration(opened = false) {
  routineDialog?.close();
  routineDialog = null;
  screenGen += 1;
  renderTokens = new Map();
  renderedRevs = new Set();
  drawnRev = null;
  dropScreenPick();
  showRecordLinks([]);
  for (const c of relayCallsLive) c.abort();
  relayCallsLive.clear();
  if (opened) relayDeclined.clear();
}

// 화면에서 고르기만 하고 보내지 않은 것(032 30절 11번). 코어는 메모리에만 두고 AI 를 깨우지 않는다. 호스트는 알린 곳을 기억했다가
// 화면이 바뀌거나(작업, 인스턴스, 새로 올린 화면) 창을 닫으면 지운다. 지우기는 되는 만큼만 한다(코어도 편집 인스턴스가 아닌 화면의
// 것은 AI 에게 보이지 않고, 코어를 다시 켜면 없어진다).
let screenPickAt = null; // { doc, instance } 플러그인 화면에서 고른 것을 알린 곳
let textPickAt = null; // 결과물 탭에서 고른 글을 알린 작업 id

function postPick(doc, body, keepalive = false) {
  return api(`/api/documents/${encodeURIComponent(doc)}/picks`, { method: 'POST', body: JSON.stringify(body), keepalive });
}

function dropScreenPick(keepalive = false) {
  const at = screenPickAt;
  if (!at) return;
  screenPickAt = null;
  postPick(at.doc, { kind: 'concept', ...(at.instance ? { instance: at.instance } : {}), pick: null }, keepalive).catch(() => undefined);
}

function dropTextPick(keepalive = false) {
  const doc = textPickAt;
  if (!doc) return;
  textPickAt = null;
  postPick(doc, { kind: 'artifact', pick: null }, keepalive).catch(() => undefined);
}

/** 결과물 탭에서 끌어 고른 글(pendingSelection)을 코어에 알리거나 지운다. 고른 범위가 바뀔 때마다 부른다. */
function syncTextPick() {
  const p = pendingSelection;
  if (!p || !documentId) return dropTextPick();
  textPickAt = documentId;
  postPick(documentId, { kind: 'artifact', pick: { artifact: p.artifact, start: p.start, end: p.end, text: p.text } }).catch(() => undefined);
}
// 목록과 띠는 내용이 바뀔 때만 다시 그린다. 누르는 사이에 버튼을 갈아 끼우면 그 누름이 사라지기 때문이다.
let menuKey = null;
let bandKey = null;

/**
 * wrap 이면 줄이지 않고 다 보인다. 사람이 꼭 읽어야 하는 안내에 쓴다. action({ label, run, attrs? })을 주면 글 뒤에 버튼 하나를 둔다(작업 폴더에
 * 저장한 뒤의 [폴더 열기]). 다음 글이 오면 사라진다. notice 면 흐린 글이 아니라 본문 색의 굵은 글을 옅은 강조색 바탕에 보이고 줄이지 않는다
 * (AI 에게 선택을 보낸 뒤의 안내, rawdev 2026-12-04). 바탕은 글을 감싼 칸에만 깔아 위쪽 줄 전체가 띠처럼 칠해지지 않게 한다. notice 를 주지
 * 않은 다음 글이 오면 떨어진다.
 */
function setStatus(text, bad = false, wrap = false, action = null, notice = false) {
  if (notice) {
    const span = document.createElement('span');
    span.className = 'status-notice';
    span.textContent = text;
    statusEl.replaceChildren(span);
  } else statusEl.textContent = text;
  statusEl.title = text;
  if (action) statusEl.append(' ', button(action.label, action.run, 'btn status-action', action.attrs ?? {}));
  statusEl.classList.toggle('bad', bad);
  statusEl.classList.toggle('wrap', wrap || notice);
  // 외부 연결 알림의 .notice(테두리와 여백)와 겹치지 않는 이름이다
  statusEl.classList.toggle('has-notice', notice);
}

function showMessage(text) {
  message.textContent = text;
  message.hidden = false;
  homeEl.hidden = true;
  frame.hidden = true;
  linkView.hidden = true;
  blockedViewEl.hidden = true;
  side.hidden = true;
  syncSideButtons();
}

/**
 * 코어에 보내는 요청. 답이 늦으면 다른 작업을 기다리는 표시가 보인다(busyStart). 사람이나 바깥을 기다려 본래 오래 걸리는 요청과 뒤에서 되풀이하는
 * 읽기는 init.waitNote 를 false 로 주어 표시에서 뺀다.
 */
async function api(path, init = {}) {
  const { waitNote = true, ...rest } = init;
  // 요청의 표. 코어는 이 요청이 부른 플러그인 호출을 이 표로 알린다(plugin-call)
  const tag = waitNote ? busyStart() : null;
  try {
    const res = await fetch(path, { ...rest, headers: { authorization: `Bearer ${key}`, ...(tag ? { 'x-aic-request': tag } : {}), ...(rest.body ? { 'content-type': 'application/json' } : {}) } });
    if (res.status === 401) throw new Error(t('접속 구분자가 맞지 않습니다. 터미널에서 aic open 을 실행해 화면을 다시 여세요.'));
    // 원격 참여자에게 막은 일(draft_participant_cursor.md 2.3절)은 403 의 reason 으로 온다. 고른 언어의 까닭을 보인다
    if (res.status === 403) {
      const refused = await res.json().catch(() => null);
      if (refused?.reason === 'local_only') throw new Error(refusalText(refused));
    }
    if (!res.ok) throw new Error(t('코어가 {status} 로 답했습니다', { status: res.status }));
    return await res.json();
  } finally {
    if (tag) busyEnd(tag);
  }
}

function post(msg) {
  // 외부 연결 기본 화면이 주 화면인 동안 숨긴 플러그인 화면에는 알림(change, focus)을 보내지 않는다. 받은 부름의 답은 보낸다.
  if (!frameReady || (screenKind === 'link' && msg.id === undefined)) return;
  frame.contentWindow.postMessage({ aic: 1, ...msg }, '*');
}

/**
 * 플러그인 화면을 올린다. 같은 iframe 의 주소를 바꾸지 않고 새 iframe 으로 바꾼다. 앞 화면이 올라오는 동안 주소를 바꾸면 브라우저가 새 주소를 가끔 버려 앞
 * 화면이 남고, 앞 화면이 늦게 보낸 ready 와 부름도 새 화면의 것과 가려낼 수 없다. shownFor 는 이 화면이 보이는 작업과 인스턴스다.
 */
function loadFrame(src, shownFor) {
  frameReady = false;
  frameEdit = null;
  frameUsed = false;
  const next = frame.cloneNode(false);
  if (shownFor) next.setAttribute('data-for', shownFor);
  else next.removeAttribute('data-for');
  next.setAttribute('src', src);
  frame.replaceWith(next);
  frame = next;
}

function isSteps(steps) {
  return Array.isArray(steps) && steps.every((s) => s && typeof s === 'object' && typeof s.op === 'string');
}

/** 조작에 건넬 결과물 칸 { id, keys? }. 모르는 칸이 있으면 받지 않는다. 키 이름을 잘못 적으면 모든 구간이 건네지기 때문이다. */
function isArtifactField(a) {
  if (typeof a !== 'object' || a === null || Array.isArray(a)) return false;
  if (Object.keys(a).some((k) => k !== 'id' && k !== 'keys')) return false;
  return typeof a.id === 'string' && (a.keys === undefined || (Array.isArray(a.keys) && a.keys.every((k) => typeof k === 'string')));
}

function newRequestId() {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// ---- 작업의 파일(rawdev 2026-11-25 "2번으로 하자", "뺄때 삭제를 물어봐") ----
// 플러그인 화면이 pickFile(고르는 창)이나 addFile(화면이 가진 바이트)로 더하고 readFile 로 읽는다. 호스트는 작업의 파일 목록과 읽은 모양을
// 기억했다가 파일이 바뀌었다는 알림(file)이나 작업이 바뀌면 버린다. 쓰이지 않게 된 큰 파일은 위쪽 띠(fileBand)에서 원본을 지울지 남길지 묻는다.

/** 사람이 읽는 크기. */
function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** pickFile 의 accept(종류나 media type 목록)를 고르는 창의 거름으로. other 가 있거나 비었으면 거르지 않는다. */
function acceptOf(accept) {
  if (!Array.isArray(accept) || !accept.length || accept.includes('other')) return '';
  const out = [];
  for (const a of accept) {
    if (a === 'image') out.push('image/*', '.svg');
    else if (a === 'text') out.push('text/*', '.txt', '.md', '.csv', '.tsv', '.json', '.xml', '.yaml', '.yml', '.log');
    else if (typeof a === 'string' && /^[a-z0-9.+-]+\/[a-z0-9.+*-]+$/i.test(a)) out.push(a);
  }
  return out.join(',');
}

/** 파일 고르는 창을 연다. 고른 파일이나 취소면 null 이다. 창이 닫혔는데 아무 알림이 없는 브라우저도 다시 이 창으로 돌아오면 취소로 본다. */
function chooseFile(accept, capture = null) {
  return new Promise((resolve) => {
    // capture 는 휴대폰에서 사진첩 대신 카메라를 바로 연다(environment 뒤 카메라, user 앞 카메라). 컴퓨터 브라우저는 무시하고 고르는 창을 연다(rawdev 2026-12-21)
    const input = h('input', { type: 'file', hidden: true, 'data-pick-file': '', ...(accept ? { accept } : {}), ...(capture ? { capture } : {}) });
    document.body.append(input);
    let done = false;
    const finish = (file) => {
      if (done) return;
      done = true;
      window.removeEventListener('focus', onFocus);
      input.remove();
      resolve(file);
    };
    const onFocus = () => setTimeout(() => finish(input.files?.[0] ?? null), 1500);
    input.addEventListener('change', () => finish(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => finish(null));
    window.addEventListener('focus', onFocus);
    input.click();
  });
}

let fileListOf = null; // { doc, files } 작업의 파일 목록
const fileReads = new Map(); // readFile 이 읽은 모양. 열쇠는 작업, 파일, 원본인지. 64개까지 둔다

/** 작업의 파일 목록. 버리기 전까지 다시 읽지 않는다. */
async function workFiles(doc) {
  if (fileListOf?.doc === doc) return fileListOf.files;
  const out = await api(`/api/documents/${encodeURIComponent(doc)}/files`);
  if (out?.ok === false) throw new Error(refusalText(out));
  fileListOf = { doc, files: out.files ?? [] };
  return fileListOf.files;
}

/** 파일 목록이 바뀌었다(더함, 지움). 기억한 목록만 버린다. 읽은 모양은 원본이 바뀐 파일만 refreshFileBand 가 버린다. */
function forgetFiles() {
  fileListOf = null;
}

/** 그 파일의 읽은 모양을 버린다. 원본을 지웠거나 되살렸을 때다. */
function dropFileReads(doc, id) {
  for (const k of [...fileReads.keys()]) if (k.startsWith(`${doc}\u0000${id}\u0000`)) fileReads.delete(k);
}

function rememberFileRead(cacheKey, shown) {
  fileReads.set(cacheKey, shown);
  while (fileReads.size > 64) fileReads.delete(fileReads.keys().next().value);
}

/** 글 파일 원본의 글. encoding 은 코어가 알아낸 것(utf-8, utf-16le 같은 것)이고 브라우저가 모르는 이름이면 UTF-8 로 읽는다. */
function originalText(buffer, encoding) {
  let decoder;
  try {
    decoder = new TextDecoder(encoding || 'utf-8');
  } catch {
    decoder = new TextDecoder();
  }
  return decoder.decode(buffer);
}

function fileFetch(doc, id, query) {
  return fetch(`/api/documents/${encodeURIComponent(doc)}/files/${encodeURIComponent(id)}${query}`, { headers: { authorization: `Bearer ${key}` } });
}

/** 지금 화면에서 파일을 더할 때의 한도(capabilities().files). 코어가 이 화면에 주지 않으면(옛 코어, 없는 인스턴스) 더하지 않는다. */
async function addableFileLimits(doc) {
  const limits = (await api(`/api/capabilities?${new URLSearchParams({ document: doc, ...(shownInstance ? { instance: shownInstance } : {}) })}`)).files;
  if (!limits) throw new Error(t('이 화면에서는 파일을 더할 수 없습니다'));
  return limits;
}

/**
 * 바이트 하나를 작업의 파일로 올린다(pickFile 과 addFile 이 함께 쓴다). 한 파일의 한도를 넘으면 올리지 않고, 큰 파일이면 올리기 전에 사람에게
 * 한 번 묻는다(취소면 { ok: false, cancelled: true }). 답의 file 은 플러그인 화면이 받는 모양이고 바이트는 없다. 이름은 보이기만 하는 이름이다.
 * instance 는 파일을 더한 화면이다. 작업 폴더를 쓰는 코어는 큰 파일을 그 화면의 폴더(aic-screens/<플러그인 id>/<인스턴스 id>)에 쓴다(work-folder.md
 * 12절 33번).
 */
async function uploadWorkFile(doc, blob, name, limits, instance) {
  if (blob.size > limits.maxBytes) return { ok: false, error: 'RESOURCE_LIMIT', summary: t('{fileName} 은 {size} 로 파일 하나의 한도({max})를 넘습니다', { fileName: name, size: sizeText(blob.size), max: sizeText(limits.maxBytes) }) };
  // 작업 폴더를 쓰는 코어는 큰 파일을 그 화면의 폴더에 쓰므로 따로 묻지 않는다(work-folder.md 15절 2번, 12절 33번). 작은 파일은 AIC(DB)에 둔다
  const inFolder = folderState?.doc === doc && folderState.view.uses === true;
  if (blob.size > limits.largeBytes && !inFolder) {
    const yes = await confirmDialog(
      t('{fileName} 은 {size} 인 큰 파일입니다. 원본은 이 컴퓨터에 작업과 따로 두고 변경 기록에는 넣지 않습니다. 작업을 내보낼 때 원본을 넣기로 고를 때만 내보낸 파일이 커집니다.', { fileName: name, size: sizeText(blob.size) }),
      [],
      { ok: t('올리기'), danger: false },
    );
    if (!yes) return { ok: false, cancelled: true };
  }
  startWait(t('파일을 올리는 중입니다'));
  try {
    const q = new URLSearchParams({ name, ...(instance ? { instance } : {}) });
    const res = await fetch(`/api/documents/${encodeURIComponent(doc)}/files?${q}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/octet-stream' },
      body: blob,
    });
    const out = await res.json().catch(() => null);
    if (!out) return { ok: false, error: 'PLUGIN_FAILURE', summary: t('코어가 {status} 로 답했습니다', { status: res.status }) };
    if (out.ok === false || !out.file) {
      const summary = (out.reason ? refusalText(out) : null) ?? out.summary ?? out.error ?? t('코어가 {status} 로 답했습니다', { status: res.status });
      if (out.reason) setStatus(summary, true);
      return { ok: false, error: out.error ?? 'PLUGIN_FAILURE', ...(out.reason ? { reason: out.reason } : {}), summary };
    }
    forgetFiles(doc);
    setStatus(t('파일 {id} 를 더했습니다: {fileName}', { id: out.file.id, fileName: out.file.fileName }));
    const f = out.file;
    return {
      ok: true,
      file: { id: f.id, kind: f.kind, mediaType: f.mediaType, bytes: f.bytes, fileName: f.fileName, large: f.large, ...(f.width ? { width: f.width, height: f.height } : {}), reduced: f.reduced, location: f.location ?? 'db', ...(f.path ? { path: f.path } : {}) },
    };
  } finally {
    endWait();
  }
}

/** 받은 바이트를 data: 주소로. 형식은 코어가 보낸 content-type 이다. */
function dataUrlOf(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** 코어가 그리는 그 파일의 카드(SVG)를 data: 주소로. 읽지 못하면 없다. */
async function fileCard(doc, id) {
  const res = await fileFetch(doc, id, '/card').catch(() => null);
  return res?.ok ? dataUrlOf(new Blob([await res.text()], { type: 'image/svg+xml' })) : undefined;
}

/**
 * 작업의 파일 하나를 원본 그대로 사람에게 준다(downloadFile, rawdev 2026-12-01 "모든 파일에 대해"). 플러그인 화면은 sandbox 라 스스로 내려받지
 * 못하고 바이트를 만지지 않는다. 그 화면(instance)의 지금 record 가 가리키는 파일인지, 원본이 있는지는 코어가 보고 거절은 JSON 으로 온다. 거절은
 * 던지지 않고 { ok: false, error, summary } 로 답한다. 출력 기록에는 남기지 않는다.
 * 작업 폴더를 쓰는 코어면 브라우저로 내려받지 않고 작업 폴더 안의 그 화면의 폴더(aic-screens/<플러그인 id>/<인스턴스 id>)에 쓴다(work-folder.md 12절
 * 31번, 33번, rawdev 2026-12-03 "그냥 지정된 폴더에 넣어줘"). 이미 작업 폴더에 있는 파일은 다시 쓰지 않는다. 폴더가 없으면 먼저 정하게 하고, 창을
 * 닫으면 { ok: false, cancelled: true } 다. 답의
 * savedTo 는 'folder' 나 'download' 이고, path 는 폴더 안의 상대 경로다(전체 경로는 상태 줄에만 보인다). 폴더를 쓰지 않는 코어는 지금처럼 이 창에서
 * 내려받는다. 이름은 코어가 정리한 것(x-aic-file-name)을 쓴다.
 */
async function downloadWorkFile(doc, instance, params) {
  if (!doc) throw new Error(t('작업이 열려 있지 않습니다'));
  const id = params?.file;
  if (typeof id !== 'string' || !/^file-[1-9][0-9]*$/.test(id)) throw new Error(t('file 은 작업의 파일 id(file-3 같은 것)여야 합니다'));
  if (params.fileName !== undefined && typeof params.fileName !== 'string') throw new Error(t('fileName 은 내려받을 파일의 이름(글)이어야 합니다'));
  let target;
  try {
    target = await saveTarget(doc);
  } catch (e) {
    setStatus(e.message, true);
    return { ok: false, error: 'PLUGIN_FAILURE', summary: e.message };
  }
  if (target === 'cancelled' || target === 'refused') return notSaved(target);
  if (target === 'folder') return saveWorkFileToFolder(doc, instance, id, params.fileName);
  const q = String(new URLSearchParams({ ...(instance ? { instance } : {}), ...(params.fileName ? { name: params.fileName } : {}) }));
  startWait(t('파일을 내려받는 중입니다'));
  try {
    const res = await fetch(`/api/documents/${encodeURIComponent(doc)}/files/${encodeURIComponent(id)}/download${q ? `?${q}` : ''}`, { headers: { authorization: `Bearer ${key}` } });
    if (!res.ok || (res.headers.get('content-type') ?? '').includes('json')) {
      const out = await res.json().catch(() => null);
      const summary = coreFailText(out, res);
      setStatus(t('내려받지 못했습니다: {message}', { message: summary }), true);
      return { ok: false, error: out?.error ?? 'PLUGIN_FAILURE', summary };
    }
    const fileName = decodeURIComponent(res.headers.get('x-aic-file-name') ?? '') || id;
    const blob = await res.blob();
    saveBlob(blob, fileName);
    setStatus(t('{fileName} 을 내려받았습니다.', { fileName }));
    return { ok: true, fileName, bytes: blob.size, mediaType: res.headers.get('x-aic-media-type') || 'application/octet-stream', savedTo: 'download' };
  } finally {
    endWait();
  }
}

/** downloadWorkFile 의 작업 폴더 쪽(POST .../folder/save { file }). 코어는 폴더가 없으면 만들지 않고 거절한다. */
async function saveWorkFileToFolder(doc, instance, id, fileName) {
  startWait(t('작업 폴더에 저장하는 중입니다'));
  try {
    const out = await api(`/api/documents/${encodeURIComponent(doc)}/folder/save`, {
      method: 'POST',
      body: JSON.stringify({ file: id, ...(instance ? { instance } : {}), ...(fileName ? { name: fileName } : {}) }),
    }).catch((e) => ({ ok: false, summary: e.message }));
    if (out?.ok === false) {
      const summary = refusalText(out) ?? out.summary ?? '';
      setStatus(t('작업 폴더에 저장하지 못했습니다: {message}', { message: summary }), true);
      return { ok: false, error: out.error ?? 'PLUGIN_FAILURE', ...(out.reason ? { reason: out.reason } : {}), summary };
    }
    folderSavedStatus(doc, out.fileName, out, false, instance);
    return { ok: true, fileName: out.fileName, bytes: out.bytes, mediaType: out.mediaType || 'application/octet-stream', path: out.path, savedTo: 'folder' };
  } finally {
    endWait();
  }
}

const fileBand = document.getElementById('fileBand');
let fileAsk = []; // 지울지 물을 큰 파일들
let fileSeq = 0;
let fileBusy = false;

/** 쓰이지 않게 된 큰 파일을 다시 읽어 띠를 그린다. 작업이 없으면 띠를 숨긴다. */
async function refreshFileBand() {
  const mine = ++fileSeq;
  const doc = documentId;
  // 작업 폴더의 띠와 연결된 파일의 띠도 같은 때에 다시 읽는다(파일 알림, 작업 열기)
  refreshFolderBand();
  refreshSyncBand();
  if (!doc) {
    fileAsk = [];
    renderFileBand();
    return;
  }
  const before = fileListOf?.doc === doc ? fileListOf.files : null;
  forgetFiles();
  const files = await workFiles(doc).catch(() => null);
  if (!files || mine !== fileSeq || doc !== documentId) return;
  // 원본이 지워졌거나 되살아난 파일은 화면에 보일 모양이 달라진다
  for (const f of files) {
    const old = before?.find((b) => b.id === f.id);
    if (!old || old.original !== f.original) dropFileReads(doc, f.id);
  }
  fileAsk = files.filter((f) => f.ask);
  renderFileBand();
}

function renderFileBand() {
  if (!fileAsk.length) {
    fileBand.hidden = true;
    fileBand.replaceChildren();
    return;
  }
  const f = fileAsk[0];
  const more = fileAsk.length - 1;
  fileBand.hidden = false;
  fileBand.replaceChildren(
    h('span', { class: 'text', 'data-file-band': f.id }, t('큰 파일 {fileName}({size})을 이제 작업에서 쓰지 않습니다. 원본을 완전히 지울까요, 남길까요?', { fileName: f.fileName, size: sizeText(f.bytes) }) + (more > 0 ? t(' 이런 파일이 {count}개 더 있습니다.', { count: more }) : '')),
    button(t('지우기'), () => removeFileOriginal(f), 'btn', { 'data-file-band-remove': f.id }),
    button(t('남기기'), () => keepFile(f), 'btn', { 'data-file-band-keep': f.id }),
  );
}

/** 띠의 [지우기]. 되돌릴 수 없다고 한 번 더 묻고 지운다. 그 사이 다시 쓰였으면 코어가 거절한다. */
async function removeFileOriginal(f) {
  if (fileBusy || !documentId) return;
  const doc = documentId;
  const yes = await confirmDialog(
    t('{fileName}({size})의 원본을 완전히 지웁니다. 지운 원본은 되돌리기로도 되살릴 수 없습니다.', { fileName: f.fileName, size: sizeText(f.bytes) }) + (f.reduced === 'image' ? t(' 줄인 그림은 남습니다.') : ''),
    [],
    { ok: t('완전히 지우기') },
  );
  if (!yes) return;
  fileBusy = true;
  try {
    const out = await api(`/api/documents/${encodeURIComponent(doc)}/files/${encodeURIComponent(f.id)}/remove`, { method: 'POST', body: '{}' });
    if (out?.ok === false) setStatus(refusalText(out), true);
    else setStatus(t('{fileName} 의 원본을 지웠습니다', { fileName: f.fileName }));
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    fileBusy = false;
  }
  await refreshFileBand();
}

/** 띠의 [남기기]. 다시 쓰였다가 빠질 때까지 묻지 않는다. */
async function keepFile(f) {
  if (fileBusy || !documentId) return;
  fileBusy = true;
  try {
    const out = await api(`/api/documents/${encodeURIComponent(documentId)}/files/${encodeURIComponent(f.id)}/keep`, { method: 'POST', body: '{}' });
    if (out?.ok === false) setStatus(refusalText(out), true);
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    fileBusy = false;
  }
  await refreshFileBand();
}

// ---- 작업 폴더(work-folder.md 5절, 6절, 15절, rawdev 2026-12-03) ----
// 작업의 파일과 결과물은 AIC(DB)에 있고, 10MB 를 넘는 파일과 결과물, 사람이 [폴더에 저장] 으로 쓴 결과물의 사본만 이 컴퓨터의 작업 폴더에 있다(15절).
// AIC 의 기록이 기준이다. 코어가 기록된 파일을 읽거나 쓸 때 폴더의 파일이 기록과 어긋났으면(바뀜, 없음) 위쪽 띠(folderBand)가 어느 파일이 어떻게
// 어긋났는지 알리고 사람이 고른다. 사본은 [DB 에서 다시 쓰기] 나 [그대로 두기] 다(15절 5번). 폴더의 파일이 있는데 이 컴퓨터에 폴더가 정해지지 않았으면
// 정하라고 알린다. 폴더의 파일이 없는 작업에는 띠가 없다(2절 11번). 폴더는 작업 목록 줄의 [작업 폴더] 와 결과물 탭의 작업 폴더 줄에서도 정한다.
const folderBand = document.getElementById('folderBand');
// 위쪽 줄의 작업 폴더 버튼(12절 29번, rawdev 2026-12-03 "폴더 메뉴를 진행중인 작업에도 정할 수 잇게해")
const workFolderBtn = document.getElementById('workFolderOpen');
let folderState = null; // { doc, view } GET .../folder 의 답
let folderSeq = 0;
let folderBusy = false;

/**
 * 위쪽 줄의 작업 폴더 버튼. 작업을 열었고 코어가 작업 폴더를 쓸 때(/api/home 의 features.workFolder)만 보인다. title 과 aria-label 에
 * 지금 경로를 넣는다. 상태는 위쪽 띠와 같은 folderState 다. homeData 는 아래에서 선언하므로 작업이 없을 때는 읽지 않는다.
 */
function renderWorkFolderButton() {
  if (!documentId) {
    workFolderBtn.hidden = true;
    return;
  }
  workFolderBtn.hidden = !homeData?.features?.workFolder;
  const v = folderState?.doc === documentId ? folderState.view : null;
  const label = !v ? t('작업 폴더') : v.folder ? t('작업 폴더: {folder}', { folder: v.folder }) : t('작업 폴더: 아직 없음');
  workFolderBtn.setAttribute('title', label);
  workFolderBtn.setAttribute('aria-label', label);
  workFolderBtn.setAttribute('data-work-folder-path', v?.folder ?? '');
}
workFolderBtn.addEventListener('click', () => (documentId ? chooseWorkFolder(documentId) : undefined));

/** 작업 폴더의 상태를 다시 읽어 띠를 그린다. 코어는 알고 있는 어긋남을 다시 견주어, 같은 내용을 되돌려 두었으면 지운다. */
async function refreshFolderBand() {
  const mine = ++folderSeq;
  const doc = documentId;
  // 폴더 기능이 없는 코어와 원격 화면(코어가 features.workFolder 를 끈다, draft_participant_cursor.md 2.3절)은 읽지 않는다. 작업이 없으면 homeData 를 읽지 않는다
  if (!doc || homeData?.features?.workFolder === false) {
    folderState = null;
    renderFolderBand();
    renderWorkFolderButton();
    return;
  }
  const out = await api(`/api/documents/${encodeURIComponent(doc)}/folder`).catch(() => null);
  if (mine !== folderSeq || doc !== documentId) return;
  // 어긋남이 바뀌었으면 화면이 읽은 모양도 버린다(같은 내용을 되돌렸거나 받아들였을 수 있다)
  const before = folderState?.doc === doc ? folderState.view : null;
  folderState = out?.ok ? { doc, view: out } : null;
  for (const m of before?.mismatches ?? []) if (m.kind === 'file' && !folderState?.view.mismatches?.some((x) => x.kind === 'file' && x.id === m.id)) dropFileReads(doc, m.id);
  renderFolderBand();
  // 결과물 탭 위쪽의 작업 폴더 줄과 위쪽 줄의 버튼도 같은 상태로 그린다
  renderOutputs();
  renderWorkFolderButton();
}

/** 어긋난 파일 하나의 글. */
function folderMismatchText(m) {
  // 결과물의 사본(work-folder.md 15절 5번). 원본은 AIC 에 있다
  if (m.kind === 'copy') {
    return m.state === 'missing'
      ? t('작업 폴더에 저장한 사본 {path} 가 없습니다({id}).', { path: m.path, id: m.id })
      : t('작업 폴더에 저장한 사본 {path} 가 바뀌었습니다({id}).', { path: m.path, id: m.id });
  }
  return m.state === 'missing'
    ? t('작업 폴더에 {path} 가 없습니다({id}).', { path: m.path, id: m.id })
    : t('작업 폴더의 {path} 가 AIC 의 기록과 다르게 바뀌었습니다({id}).', { path: m.path, id: m.id });
}

function renderFolderBand() {
  const v = folderState?.view;
  if (!v || !v.uses || (!v.needsFolder && !v.folderMissing && !v.mismatches?.length)) {
    folderBand.hidden = true;
    folderBand.replaceChildren();
    return;
  }
  folderBand.hidden = false;
  if (v.needsFolder || v.folderMissing) {
    folderBand.replaceChildren(
      h(
        'span',
        { class: 'text', 'data-folder-band': v.folderMissing ? 'missing-folder' : 'unset' },
        v.folderMissing
          ? t('작업 폴더 {folder} 가 이 컴퓨터에 없습니다. 폴더를 되돌려 두거나 다시 정하세요. 기록과 메모는 그대로 쓰고, 폴더의 원본이 필요한 일만 멈춥니다.', { folder: v.folder })
          : t('이 작업에는 작업 폴더의 파일이 있지만 이 컴퓨터에는 작업 폴더가 정해지지 않았습니다. 기록과 메모는 그대로 쓰고, 폴더의 원본이 필요한 일만 멈춥니다.'),
      ),
      button(t('폴더 정하기'), () => chooseWorkFolder(folderState.doc), 'btn', { 'data-folder-set': '' }),
    );
    return;
  }
  const m = v.mismatches[0];
  const more = v.mismatches.length - 1;
  const notes = [folderMismatchText(m)];
  if (m.commit) notes.push(t('이 파일을 기록할 때의 git 커밋은 {commit} 입니다.', { commit: m.commit.slice(0, 12) }));
  notes.push(
    m.kind === 'copy'
      ? t('원본은 AIC 에 있으므로 DB 에서 다시 쓰거나 그대로 둘 수 있습니다.')
      : m.canAccept || m.canRestore || m.canRemake
        ? t('같은 내용의 파일을 폴더에 되돌려 두어도 띠가 사라집니다.')
        : t('AIC 는 원래 내용을 되살릴 수 없습니다. 같은 내용의 파일을 폴더에 되돌려 두면 띠가 사라집니다.'),
  );
  if (more > 0) notes.push(t('어긋난 파일이 {count}개 더 있습니다.', { count: more }));
  const buttons = [
    m.canAccept ? button(t('AIC 에 반영'), () => resolveFolder(m, 'accept'), 'btn', { 'data-folder-accept': m.id }) : null,
    m.canRestore ? button(t('AIC 의 내용으로 되돌리기'), () => resolveFolder(m, 'restore'), 'btn', { 'data-folder-restore': m.id }) : null,
    m.canRemake ? button(t('다시 만들기'), () => resolveFolder(m, 'remake'), 'btn', { 'data-folder-remake': m.id }) : null,
    m.canRewrite ? button(t('DB 에서 다시 쓰기'), () => resolveFolder(m, 'rewrite'), 'btn', { 'data-folder-rewrite': m.id }) : null,
    m.canLeave ? button(t('그대로 두기'), () => resolveFolder(m, 'leave'), 'btn', { 'data-folder-leave': m.id }) : null,
    button(t('다시 보기'), () => refreshFolderBand(), 'btn', { 'data-folder-recheck': '' }),
  ].filter(Boolean);
  folderBand.replaceChildren(h('span', { class: 'text', 'data-folder-band': `${m.kind}:${m.id}`, 'data-folder-state': m.state }, notes.join(' ')), ...buttons);
}

// 사람이 탐색기에서 파일을 되돌려 두고 이 창으로 돌아오면 띠를 다시 본다. 코어는 폴더를 지켜보지 않기 때문이다(2절 10번). 작업 폴더에 저장한 사본이
// 있으면 띠가 없어도 다시 본다. 코어는 사본을 띠의 상태를 읽을 때 견준다(15절 5번)
window.addEventListener('focus', () => {
  if (!folderBand.hidden || outputList.some((o) => o.copy)) refreshFolderBand();
});

/** 띠의 버튼(work-folder.md 5절 3번, 4번). 폴더의 파일을 바꾸는 것은 한 번 더 묻는다. 사람의 키로만 되는 일이다. */
async function resolveFolder(m, action) {
  if (folderBusy || !folderState) return;
  const doc = folderState.doc;
  const ask = {
    accept: [t('폴더의 지금 {path} 를 이 파일의 새 버전으로 AIC 에 적습니다. 이 파일을 쓰는 화면은 새 내용에 맞게 고쳐야 할 수 있습니다.', { path: m.path }), t('반영하기'), false],
    restore: [t('{path} 를 AIC 에 남아 있는 원본으로 되돌립니다. 폴더에서 바뀐 내용은 사라집니다.', { path: m.path }), t('원본으로 되돌리기'), true],
    remake: [t('{path} 를 AIC 의 기록으로 다시 만들어 폴더의 파일을 바꿉니다. 폴더에서 고친 내용은 사라집니다.', { path: m.path }), t('다시 만들기'), true],
    rewrite: [t('{path} 를 AIC 에 있는 원본으로 다시 씁니다. 폴더에서 고친 내용은 사라집니다.', { path: m.path }), t('다시 쓰기'), true],
    leave: [t('{path} 는 그대로 두고 AIC 는 이 사본을 더 지켜보지 않습니다. 원본은 AIC 에 남습니다.', { path: m.path }), t('그대로 두기'), false],
  }[action];
  const yes = await confirmDialog(ask[0], [], { ok: ask[1], danger: ask[2] });
  if (!yes) return;
  folderBusy = true;
  try {
    const out = await api(`/api/documents/${encodeURIComponent(doc)}/folder/resolve`, { method: 'POST', body: JSON.stringify({ kind: m.kind, id: m.id, action }) });
    if (out?.ok === false) setStatus(refusalText(out), true);
    else {
      const done = {
        accept: t('{path} 의 지금 내용을 AIC 에 반영했습니다', { path: m.path }),
        restore: t('{path} 를 AIC 의 원본으로 되돌렸습니다', { path: m.path }),
        remake: t('{path} 를 다시 만들었습니다', { path: m.path }),
        rewrite: t('{path} 를 AIC 의 원본으로 다시 썼습니다', { path: m.path }),
        leave: t('{path} 를 그대로 두었습니다. 이 사본은 더 지켜보지 않습니다', { path: m.path }),
      };
      setStatus(done[action]);
    }
    if (m.kind === 'file') {
      dropFileReads(doc, m.id);
      forgetFiles();
    }
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    folderBusy = false;
  }
  await refreshFolderBand();
  // 사본의 경로는 저장한 파일 목록에도 보인다
  if (m.kind === 'copy') await refreshOutputs();
}

// ---- 화면과 연결된 파일 맞추기(draft_file_sync.md 6절, rawdev 2026-12-18) ----
// 주 화면이 작업 폴더의 파일과 연결되어 있으면 위쪽 줄에 [맞추기] 아이콘(syncRun)을 두고, 할 일이 있을 때만 노란 띠(syncBand)를 보인다(rawdev 2026-12-22
// "노란색이 안사라져"). 할 일은 파일이 바뀌었거나, 없거나, 읽지 못하거나, 둘 다 바뀐 것이다. 코어는 파일을 지켜보지 않으므로 작업을 열 때, 창으로 돌아올
// 때, revision 이 올 때 다시 읽는다. 가져오기와 쓰기는 사람이 [맞추기] 를 누를 때만 한다. 둘 다 바뀌었으면 어느 쪽을 남길지 사람이 고른다. 연결과 끊기는
// 작업 폴더 창에서 한다. 모두 사람의 키로만 되는 일이고 그 revision 은 사람의 것이다.
const syncBand = document.getElementById('syncBand');
const syncRunBtn = document.getElementById('syncRun');
syncRunBtn.addEventListener('click', () => {
  const l = shownSyncLink();
  if (l) runSync(documentId, { instance: l.instance });
});
let syncState = null; // { doc, view } GET .../sync 의 답
let syncConflict = null; // { doc, instance, path } 둘 다 바뀌어 [맞추기] 가 거절된 연결. 다음 맞추기나 연결이 바뀌면 지운다
// { doc, instance, file, text, bad } [맞추기] 와 [다시 보기] 의 결과(rawdev 2026-12-22). 상태 줄에만 알리면 누른 것이 듣지 않은 것처럼 보여 띠에도 보인다.
// 할 일이 없으면 결과만 옅은 띠로 SYNC_NOTE_MS 동안 보였다가 사라진다. 실패한 까닭은 사람이 닫을 때까지 둔다. 다른 화면으로 가거나 파일 쪽 상태가
// 바뀌면 보이지 않는다
const SYNC_NOTE_MS = 6000;
let syncNote = null;
let syncSeq = 0;
let syncBusy = false;

/** 연결과 파일 쪽 상태를 다시 읽어 띠를 그린다. 폴더 기능이 없는 코어와 원격 화면은 읽지 않는다. */
async function refreshSyncBand() {
  const mine = ++syncSeq;
  const doc = documentId;
  if (!doc || homeData?.features?.workFolder === false) {
    syncState = null;
    renderSyncBand();
    return;
  }
  // 뒤에서 되풀이하는 읽기라 다른 작업을 기다리는 표시에서 뺀다
  const out = await api(`/api/documents/${encodeURIComponent(doc)}/sync`, { waitNote: false }).catch(() => null);
  if (mine !== syncSeq || doc !== documentId) return;
  syncState = out?.ok ? { doc, view: out } : null;
  renderSyncBand();
}

/** 주 화면의 연결. 없으면 null 이다. */
function shownSyncLink() {
  if (!syncState || syncState.doc !== documentId || !shownInstance) return null;
  return syncState.view.links?.find((l) => l.instance === shownInstance) ?? null;
}

function renderSyncBand() {
  const l = shownSyncLink();
  syncRunBtn.hidden = !l;
  if (!l) {
    syncBand.hidden = true;
    syncBand.replaceChildren();
    return;
  }
  syncRunBtn.title = t('작업 폴더의 {path} 와 맞추기', { path: l.path });
  const conflict = syncConflict?.doc === documentId && syncConflict.instance === l.instance ? syncConflict : null;
  const text = conflict
    ? t('{path} 와 이 화면이 지난 맞추기 뒤에 둘 다 바뀌었습니다. 어느 쪽을 남길지 고르세요.', { path: l.path })
    : {
        changed: t('연결된 파일 {path} 가 AIC 밖에서 바뀌었습니다. [맞추기] 를 누르면 이 화면으로 가져옵니다.', { path: l.path }),
        missing: t('연결된 파일 {path} 가 작업 폴더에 없습니다. 이 화면의 내용으로 다시 만들 수 있습니다.', { path: l.path }),
        unknown: t('연결된 파일 {path} 를 읽지 못했습니다. 작업 폴더를 확인하세요.', { path: l.path }),
      }[l.file];
  if (syncNote && (syncNote.doc !== documentId || syncNote.instance !== l.instance || (syncNote.file ?? l.file) !== l.file)) syncNote = null;
  // 막 맞춘 결과는 그 뒤 처음 읽은 파일 쪽 상태에 묶는다
  if (syncNote && !syncNote.busy) syncNote.file = l.file;
  const note = syncNote ? h('span', { class: syncNote.bad ? 'sync-note bad' : 'sync-note', role: 'status', 'data-sync-note': '' }, syncNote.text) : null;
  syncBand.hidden = !text && !note;
  syncBand.classList.toggle('quiet', !text);
  if (!text) {
    // 할 일이 없다. 결과가 있으면 그것만 보인다
    const close = syncNote?.bad ? [button(t('닫기'), () => ((syncNote = null), renderSyncBand()), 'btn', { 'data-sync-close': '' })] : [];
    syncBand.replaceChildren(...(note ? [note, ...close] : []));
    return;
  }
  const buttons = conflict
    ? [
        button(t('파일 것 남기기'), () => chooseSyncSide(l, 'file'), 'btn', { 'data-sync-prefer': 'file' }),
        button(t('화면 것 남기기'), () => chooseSyncSide(l, 'screen'), 'btn', { 'data-sync-prefer': 'screen' }),
      ]
    : l.file === 'missing'
      ? [button(t('화면으로 다시 만들기'), () => chooseSyncSide(l, 'screen'), 'btn', { 'data-sync-prefer': 'screen' })]
      : [button(t('맞추기'), () => runSync(documentId, { instance: l.instance }), 'btn', { 'data-sync-run': l.instance })];
  syncBand.replaceChildren(h('span', { class: 'text', 'data-sync-band': l.instance, 'data-sync-file': conflict ? 'conflict' : l.file }, text), ...(note ? [note] : []), ...buttons, button(t('다시 보기'), () => recheckSync(l), 'btn', { 'data-sync-recheck': '' }));
}

/** 띠에 보일 결과를 둔다. 그리지는 않는다. 실패가 아니면 SYNC_NOTE_MS 뒤에 지운다. */
function noteSync(doc, instance, text, bad = false) {
  const mine = { doc, instance, file: null, text, bad };
  syncNote = mine;
  if (bad) return;
  setTimeout(() => {
    if (syncNote !== mine) return;
    syncNote = null;
    renderSyncBand();
  }, SYNC_NOTE_MS);
}

/** [다시 보기]. 파일 쪽 상태를 다시 읽고, 읽은 결과를 띠에 알린다. */
async function recheckSync(l) {
  const doc = documentId;
  await refreshSyncBand();
  const now = shownSyncLink();
  if (doc !== documentId || now?.instance !== l.instance) return;
  noteSync(doc, l.instance, now.file === 'same' ? t('파일이 그대로입니다. 하실 일이 없습니다') : t('다시 확인했습니다'));
  renderSyncBand();
}

// 사람이 탐색기나 편집기에서 파일을 고치고 이 창으로 돌아오면 다시 본다. 코어는 파일을 지켜보지 않는다(draft_file_sync.md 6절 1번)
window.addEventListener('focus', () => {
  if (syncState?.view?.uses) refreshSyncBand();
});

/** 맞추기의 결과 글. */
function syncDoneText(sync) {
  const path = sync?.path ?? '';
  return (
    {
      imported: t('{path} 를 이 화면으로 가져왔습니다', { path }),
      wrote: t('이 화면을 {path} 에 썼습니다', { path }),
      linked: t('이 화면을 {path} 와 연결했습니다. 둘의 내용이 같습니다', { path }),
      unlinked: t('{path} 와의 연결을 끊었습니다. 파일과 화면은 그대로입니다', { path }),
    }[sync?.action] ?? t('{path} 와 이 화면이 이미 같습니다', { path })
  );
}

/**
 * 맞추기를 코어에 보낸다(POST .../sync). 답을 돌려준다. 둘 다 바뀌어 거절되면 그 연결을 고르기 상태로 두고, 결과와 거절은 상태 줄과 띠에 알린다.
 * 읽지 못하면 null 이다.
 */
async function runSync(doc, body) {
  if (syncBusy || !doc) return null;
  syncBusy = true;
  if (body.instance) {
    syncNote = { doc, instance: body.instance, file: null, text: t('맞추는 중입니다'), bad: false, busy: true };
    renderSyncBand();
    syncNote = null;
  }
  let out = null;
  try {
    out = await api(`/api/documents/${encodeURIComponent(doc)}/sync`, { method: 'POST', body: JSON.stringify(body) });
    if (out?.ok === false) {
      syncConflict = out.reason === 'sync_conflict' && body.instance ? { doc, instance: body.instance, path: out.details?.path ?? body.path ?? '' } : null;
      setStatus(out.reason === 'sync_conflict' ? t('{path} 와 이 화면이 둘 다 바뀌었습니다. 어느 쪽을 남길지 고르세요', { path: out.details?.path ?? body.path ?? '' }) : refusalText(out), true);
      // 둘 다 바뀐 것은 띠의 글과 버튼이 알린다
      if (!syncConflict) noteSync(doc, body.instance, refusalText(out), true);
    } else {
      syncConflict = null;
      setStatus(syncDoneText(out?.sync));
      noteSync(doc, body.instance, syncDoneText(out?.sync));
    }
  } catch (err) {
    setStatus(err.message, true);
    noteSync(doc, body.instance, err.message, true);
  } finally {
    syncBusy = false;
  }
  if (doc === documentId) await refreshSyncBand();
  return out;
}

/** 둘 다 바뀌었거나 파일이 없을 때 사람이 남길 쪽을 고른다. 버리는 쪽을 한 번 더 알린다. */
async function chooseSyncSide(l, prefer) {
  const doc = documentId;
  const ask =
    prefer === 'file'
      ? [t('{path} 의 내용으로 이 화면을 바꿉니다. 화면에서 바꾼 내용은 작업 기록에 남아 되돌릴 수 있습니다.', { path: l.path }), t('파일 것 남기기'), false]
      : l.file === 'missing'
        ? [t('이 화면의 내용으로 작업 폴더에 {path} 를 다시 만듭니다.', { path: l.path }), t('다시 만들기'), false]
        : [t('이 화면의 내용으로 {path} 를 덮어씁니다. 파일에서 고친 내용은 사라집니다.', { path: l.path }), t('화면 것 남기기'), true];
  const yes = await confirmDialog(ask[0], [], { ok: ask[1], danger: ask[2] });
  if (!yes || doc !== documentId) return;
  await runSync(doc, { instance: l.instance, prefer });
}

/**
 * 작업 폴더 창의 연결 칸(draft_file_sync.md 6절 3번). 주 화면이 파일과 맞출 수 있으면 연결된 파일과 [연결 끊기], 연결이 없으면 경로 칸과 [연결하기] 를
 * 보인다. 처음 연결에 두 쪽 모두 내용이 있고 다르면 남길 쪽을 고르게 한다. 창이 열려 있는 동안 칸만 다시 그린다.
 */
async function syncLinkSection(doc) {
  const out = await api(`/api/documents/${encodeURIComponent(doc)}/sync`, { waitNote: false }).catch(() => null);
  const instance = shownInstance;
  const screen = out?.ok ? out.screens?.find((s) => s.instance === instance) : null;
  if (!screen) return null;
  const box = h('div', { class: 'sync-link', 'data-sync-link': instance });
  let links = out.links ?? [];
  const draw = (note = null, conflictPath = null) => {
    const link = links.find((l) => l.instance === instance);
    const title = screen.title ? `${screen.title} (${instance})` : instance;
    if (link) {
      box.replaceChildren(
        h('p', { class: 'meta' }, t('이 화면({screen})은 작업 폴더의 {path} 와 연결되어 있습니다. 끊어도 파일과 화면은 그대로입니다.', { screen: title, path: link.path }), ' ', button(t('연결 끊기'), () => act({ instance, unlink: true }), 'btn', { 'data-sync-unlink': instance })),
      );
      return;
    }
    const field = h('input', { type: 'text', class: 'folder-input', 'data-sync-path': '', value: conflictPath ?? '', placeholder: `notes${screen.extensions[0]}`, 'aria-label': t('연결할 파일의 경로'), spellcheck: 'false' });
    // 처음 연결에 두 쪽 모두 내용이 있고 다르다(draft_file_sync.md 4.2절). 사람이 남길 쪽을 고른다
    const choose = conflictPath
      ? [
          button(t('파일 것 남기기'), () => act({ instance, path: conflictPath, prefer: 'file' }), 'btn', { 'data-sync-prefer': 'file' }),
          button(t('화면 것 남기기'), () => act({ instance, path: conflictPath, prefer: 'screen' }), 'btn', { 'data-sync-prefer': 'screen' }),
        ]
      : [];
    box.replaceChildren(
      h('p', { class: 'meta' }, t('이 화면({screen})을 작업 폴더의 파일과 연결할 수 있습니다. 작업 폴더 안의 경로를 입력하세요({extensions}). 다른 편집기에서 고친 파일을 [맞추기] 로 가져옵니다.', { screen: title, extensions: screen.extensions.join(', ') })),
      h('div', { class: 'folder-row' }, field, button(t('연결하기'), () => (field.value.trim() ? act({ instance, path: field.value.trim() }) : field.focus?.()), 'btn', { 'data-sync-link-run': '' })),
      note ? h('p', { class: 'meta', 'data-sync-link-note': '' }, note) : null,
      ...(choose.length ? [h('div', { class: 'folder-row' }, ...choose)] : []),
    );
  };
  const act = async (body) => {
    const done = await runSync(doc, body);
    if (done?.ok) links = syncState?.doc === doc ? (syncState.view.links ?? []) : links;
    const conflict = done?.ok === false && done.reason === 'sync_conflict' && body.path ? body.path : null;
    draw(done?.ok === false ? (conflict ? t('{path} 와 이 화면에 모두 내용이 있고 서로 다릅니다. 어느 쪽을 남길지 고르세요.', { path: body.path }) : refusalText(done)) : null, conflict);
  };
  draw();
  return box;
}

/**
 * 작업 폴더를 정하는 창(work-folder.md 6절 2번). 경로를 입력하거나, 코어가 이 컴퓨터의 폴더 고르는 창을 띄울 수 있으면(features.pickFolder)
 * [찾아보기] 로 고른다(12절 30번). 고른 경로는 입력 칸에 들어가고 [정하기] 를 눌러야 정해진다. 파일은 옮기지 않고, 코어가 기록된 파일을 견준 수를
 * 알린다. 작업 목록 줄의 [작업 폴더], 띠의 [폴더 정하기], 결과물 탭의 작업 폴더 줄의 [폴더 정하기] 와 [폴더 바꾸기] 가 부른다(15절 9번). 사람의
 * 저장(downloadFile, saveOutput, [폴더에 저장])이 폴더가 없어 부르면 forSave 이고 먼저 폴더를 정해야 한다는 줄을 보인다(12절 31번). 작업 폴더를 꼭
 * 써야 하는 화면(askRequiredFolder)이 부르면 required 이고, 이 화면에는 작업 폴더가 있어야 한다는 줄을 보이며 [취소] 대신 [기본 폴더로 정하기] 다.
 * 그때는 코어가 경로를 거절해도 까닭을 알리고 창을 다시 연다(12절 32번). 칸을 비운 채 [정하기] 를 누르면 흐린 글자로 보인 기본 폴더로 정한다
 * (rawdev 2026-12-21). 답은 정했으면 'set', 창을 닫았으면 'cancelled', 코어가 경로나 기본 폴더를 거절했으면 'refused' 다(상태 줄이 까닭을
 * 알린다). required 의 'refused' 는 폴더의 상태를 읽지 못했을 때뿐이다.
 */
async function chooseWorkFolder(doc, opts = {}) {
  const cur = await api(`/api/documents/${encodeURIComponent(doc)}/folder`).catch(() => null);
  if (!cur || cur.ok === false) {
    setStatus(cur ? refusalText(cur) : t('작업 폴더를 읽지 못했습니다'), true);
    return 'refused';
  }
  if (!cur.uses) {
    setStatus(t('이 코어는 작업 폴더를 쓰지 않습니다'), true);
    return 'refused';
  }
  const input = h('input', { type: 'text', class: 'folder-input', 'data-folder-input': '', value: opts.typed ?? cur.folder ?? '', placeholder: cur.defaultFolder ?? '', 'aria-label': t('작업 폴더 경로'), spellcheck: 'false' });
  // 이 컴퓨터의 폴더 고르는 창. 코어가 창을 띄울 수 있을 때만이다(AIC_NO_BROWSER 로 켠 코어, 창을 띄울 도구가 없는 Linux 에는 없다)
  const pickable = homeData?.features?.pickFolder === true;
  const browse = pickable ? button(t('찾아보기'), () => pickWorkFolder(doc, input, browse), 'btn', { 'data-folder-pick': '' }) : null;
  const extra = h(
    'div',
    { class: 'folder-form' },
    opts.forSave ? h('p', { class: 'meta', 'data-folder-for-save': '' }, t('저장하려면 먼저 이 작업의 작업 폴더를 정해야 합니다. 정하면 그 폴더 안의 aic-screens 에 화면마다 나누어 저장합니다.')) : null,
    // 작업 폴더를 꼭 써야 하는 화면(work-folder.md 12절 32번). 코어가 AI 를 위해 기본 폴더로 정해 두었으면 그렇다고 알린다
    opts.required
      ? h(
          'p',
          { class: 'meta', 'data-folder-required': cur.folder ? 'default' : '' },
          cur.folder
            ? t('이 화면은 작업 폴더가 있어야 합니다. AI 가 쓸 수 있게 기본 폴더로 정해 두었습니다. 다른 폴더를 쓰려면 지금 정하세요.')
            : t('이 화면은 작업 폴더가 있어야 합니다. 폴더를 정하지 않으면 기본 폴더를 씁니다.'),
        )
      : null,
    h(
      'p',
      { class: 'meta' },
      cur.folder
        ? t('지금 폴더: {folder}', { folder: cur.folder })
        : opts.required
          ? t('아직 정하지 않았습니다. [기본 폴더로 정하기] 를 누르면 {folder} 를 만들어 정합니다.', { folder: cur.defaultFolder ?? '' })
          : t('아직 정하지 않았습니다. 처음 파일을 쓸 때 {folder} 를 만듭니다.', { folder: cur.defaultFolder ?? '' }),
      // 정한 폴더를 파일 관리자로 연다. 폴더를 여는 방법이 있는 코어만이다(AIC_NO_BROWSER 로 켠 코어에는 없다)
      cur.folder && homeData?.features?.openFolder ? [' ', button(t('폴더 열기'), () => openWorkFolder(doc), 'btn', { 'data-folder-open': '' })] : null,
    ),
    // 보관 작업은 제 폴더가 없고 원래 작업의 폴더를 쓴다(work-folder.md 12절)
    cur.archiveOf ? h('p', { class: 'meta', 'data-folder-archive': cur.archiveOf }, t('보관 작업은 원래 작업({work})의 작업 폴더를 씁니다. 여기서 정하면 원래 작업의 작업 폴더가 정해집니다.', { work: workTitleOf(cur.archiveOf) })) : null,
    h('div', { class: 'folder-row' }, input, browse),
    h(
      'p',
      { class: 'meta' },
      pickable
        ? t('이 컴퓨터의 폴더 경로를 입력하거나 [찾아보기] 로 고릅니다. 파일은 옮기지 않습니다. AIC 는 그 폴더의 aic-files, aic-outputs, aic-screens 폴더에만 씁니다.')
        : t('이 컴퓨터의 폴더 경로를 입력합니다. 파일은 옮기지 않습니다. AIC 는 그 폴더의 aic-files, aic-outputs, aic-screens 폴더에만 씁니다.'),
    ),
    // 주 화면과 작업 폴더의 파일 연결(draft_file_sync.md 6절 3번). 폴더가 정해졌고 주 화면이 파일과 맞출 수 있을 때만 보인다
    cur.folder && doc === documentId ? await syncLinkSection(doc) : null,
  );
  const yes = await confirmDialog(t('작업 폴더'), [], { ok: t('정하기'), danger: false, extra, focus: input, wide: true, ...(opts.required ? { cancel: t('기본 폴더로 정하기') } : {}) });
  if (!yes) return 'cancelled';
  // 칸이 비었으면 흐린 글자로 보인 기본 폴더로 정한다(rawdev 2026-12-21). 아직 폴더가 없으면 창을 닫았을 때처럼 기본 폴더를 만들고,
  // 사람이 고른 다른 폴더를 쓰고 있었으면 기본 폴더의 경로로 바꾼다
  const wanted = input.value.trim() || (cur.folder && !cur.unchosen ? (cur.defaultFolder ?? '') : '');
  if (!wanted) {
    if (cur.defaultFolder) {
      const out = await api(`/api/documents/${encodeURIComponent(doc)}/folder/default`, { method: 'POST', body: '{}' }).catch((e) => ({ ok: false, summary: e.message }));
      if (out?.ok === false) {
        setStatus(t('기본 작업 폴더를 정하지 못했습니다: {message}', { message: refusalText(out) ?? '' }), true);
        return opts.required ? chooseWorkFolder(doc, { ...opts, typed: '' }) : 'refused';
      }
      setStatus(t('작업 폴더를 기본 폴더 {folder} 로 정했습니다.', { folder: out.folder }), false, true);
      if (doc === documentId) await refreshFolderBand();
      return 'set';
    }
    setStatus(t('작업 폴더의 경로를 입력하세요'), true);
    // 작업 폴더를 꼭 써야 하는 화면은 정하거나 닫을 때까지 다시 묻는다
    return opts.required ? chooseWorkFolder(doc, { ...opts, typed: '' }) : 'refused';
  }
  const out = await api(`/api/documents/${encodeURIComponent(doc)}/folder`, { method: 'POST', body: JSON.stringify({ path: wanted }) }).catch((e) => ({ ok: false, summary: e.message }));
  if (out?.ok === false) {
    setStatus(refusalText(out), true);
    return opts.required ? chooseWorkFolder(doc, { ...opts, typed: wanted }) : 'refused';
  }
  setStatus(t('작업 폴더를 {folder} 로 정했습니다. 기록된 파일 가운데 맞는 것 {matched}개, 없는 것 {missing}개, 바뀐 것 {changed}개입니다. 파일은 옮기지 않았습니다.', { folder: out.folder, matched: out.matched, missing: out.missing, changed: out.changed }), false, true);
  if (doc === documentId) {
    forgetFiles();
    for (const k of [...fileReads.keys()]) if (k.startsWith(`${doc}\u0000`)) fileReads.delete(k);
    await refreshFolderBand();
  }
  return 'set';
}

/**
 * 작업 폴더 창의 [찾아보기](work-folder.md 6절 2번, 12절 30번). 코어가 이 컴퓨터의 폴더 고르는 창을 띄우고, 사람이 고른 경로를 입력 칸에 넣는다.
 * 폴더는 [정하기] 를 눌러야 정해진다. 창이 열려 있는 동안 버튼은 기다린다고 보이고 눌리지 않는다. 취소하면 아무것도 바꾸지 않고, 거절(이미 열린 창,
 * 창을 띄우지 못함)은 상태 줄에 알린다. 사람의 키로만 되는 일이다.
 */
async function pickWorkFolder(doc, input, btn) {
  if (btn.disabled) return;
  btn.disabled = true;
  btn.textContent = t('고르는 중');
  btn.setAttribute('aria-busy', 'true');
  let r;
  try {
    // 사람이 폴더를 고를 때까지 답이 오지 않으므로 다른 작업을 기다리는 표시에서 뺀다
    r = await api(`/api/documents/${encodeURIComponent(doc)}/folder/pick`, { method: 'POST', body: '{}', waitNote: false });
  } catch (e) {
    r = { ok: false, summary: e.message };
  } finally {
    btn.disabled = false;
    btn.textContent = t('찾아보기');
    btn.removeAttribute('aria-busy');
  }
  if (r?.ok === false) {
    setStatus(t('폴더 고르는 창을 쓰지 못했습니다: {message}', { message: refusalText(r) ?? '' }), true);
    return;
  }
  if (typeof r?.path === 'string' && r.path) {
    input.value = r.path;
    input.focus?.();
  }
}

// 작업 폴더를 꼭 써야 하는 화면의 작업 폴더 창(work-folder.md 12절 32번). 같은 작업에 창을 둘 열지 않는다
let folderAsking = null; // { doc, done }
// 창을 닫아 기본 폴더로 정한 알림. 작업을 연 뒤의 알림(noteAfterOpen)이 덮지 않게 그 알림 뒤에 붙인다
let folderOpenNote = null; // { doc, text }

/**
 * 작업 폴더를 꼭 써야 하는 화면(manifest 의 workFolder: "required")이 있는 작업이면 플러그인 화면을 올리기 전에 작업 폴더를 정하게 한다(work-folder.md
 * 12절 32번, rawdev 2026-12-03 "필요한 플러그인만", "기본 폴더로 정하기"). 작업을 만들거나 열 때와 화면을 옮길 때(showScreen), 그런 화면을 더했을 때
 * (readInstances) 부른다. 이 컴퓨터에 폴더가 없거나 코어가 AI 를 위해 기본 폴더로 정해 두었으면(unchosen) 작업 폴더 창(chooseWorkFolder 의 required)을
 * 연다. 사람이 경로를 정하면 그 폴더이고, 창을 닫으면 코어가 기본 폴더(<data 폴더>/works/<작업 id>)로 정하고 상태 줄이 그 경로를 알린다. 그런 화면이
 * 없는 작업과 폴더를 정한 작업은 아무것도 묻지 않는다. 같은 작업에 이미 창이 열려 있으면 그 창을 기다린다.
 */
function askRequiredFolder(doc) {
  if (folderAsking?.doc === doc) return folderAsking.done;
  const done = (async () => {
    if (homeData && homeData.features?.workFolder !== true) return;
    const v = await api(`/api/documents/${encodeURIComponent(doc)}/folder`).catch(() => null);
    if (!v?.ok || !v.uses || !v.required?.length || (v.folder && !v.unchosen)) return;
    const chosen = await chooseWorkFolder(doc, { required: true });
    // 폴더의 상태를 읽지 못했으면 기본 폴더도 정하지 않는다. 상태 줄이 까닭을 알렸다
    if (chosen !== 'cancelled') return;
    const out = await api(`/api/documents/${encodeURIComponent(doc)}/folder/default`, { method: 'POST', body: '{}' }).catch((e) => ({ ok: false, summary: e.message }));
    if (out?.ok === false) {
      setStatus(t('기본 작업 폴더를 정하지 못했습니다: {message}', { message: refusalText(out) ?? '' }), true);
      return;
    }
    const text = t('작업 폴더를 고르지 않아 기본 폴더 {folder} 로 정했습니다. 위쪽 줄의 폴더 버튼에서 바꿀 수 있습니다', { folder: out.folder });
    folderOpenNote = { doc, text };
    if (doc === documentId) {
      statusNote = text;
      statusNoteOnce = text;
      setStatus(text, false, true);
      await refreshFolderBand();
    }
  })().finally(() => {
    if (folderAsking?.done === done) folderAsking = null;
  });
  folderAsking = { doc, done };
  return done;
}

/**
 * 사람의 저장이 쓸 곳(work-folder.md 12절 31번, rawdev 2026-12-03 "그냥 지정된 폴더에 넣어줘. 없다면 aic에 이야기해서 폴더 선택하게 해줘"). 코어가
 * 작업 폴더를 쓰지 않으면 'download' 다(브라우저로 내려받는다). 이 컴퓨터에 폴더가 있으면 'folder' 다. 폴더가 정해지지 않았거나 이 컴퓨터에 없으면
 * 기본 폴더를 만들지 않고 작업 폴더 창(forSave)을 열어 먼저 정하게 한다. 그때는 그 창의 답('folder', 'cancelled', 'refused')이다.
 */
async function saveTarget(doc) {
  if (homeData && homeData.features?.workFolder !== true) return 'download';
  let v;
  try {
    v = await api(`/api/documents/${encodeURIComponent(doc)}/folder`);
  } catch (e) {
    v = { ok: false, summary: e.message };
  }
  if (v?.ok === false) throw new Error(refusalText(v) ?? t('작업 폴더를 읽지 못했습니다'));
  if (!v?.uses) return 'download';
  if (v.folder && !v.folderMissing) return 'folder';
  const chosen = await chooseWorkFolder(doc, { forSave: true });
  return chosen === 'set' ? 'folder' : chosen;
}

/** 폴더를 정하지 않아 저장하지 않았을 때 플러그인에 주는 답. 거절('refused')이면 상태 줄은 작업 폴더 창이 알린 까닭을 그대로 둔다. */
function notSaved(target) {
  if (target === 'cancelled') {
    setStatus(t('작업 폴더를 정하지 않아 저장하지 않았습니다'));
    // 옛 플러그인은 cancelled 를 모르고 summary 를 오류로 보인다. 무슨 일인지 알 수 있게 같은 글을 싣는다
    return { ok: false, cancelled: true, summary: t('작업 폴더를 정하지 않아 저장하지 않았습니다') };
  }
  return { ok: false, error: 'INVALID_STATE', reason: 'folder_not_set', summary: t('작업 폴더를 정하지 못해 저장하지 않았습니다') };
}

/**
 * 작업 폴더에 저장한 뒤의 상태 줄. 이 컴퓨터의 전체 경로를 보이고, 폴더를 여는 방법이 있는 코어면 [폴더 열기] 로 그 파일이 든 폴더(aic-outputs 나
 * aic-files)를 연다. 화면의 폴더(aic-screens)에 든 파일이면 그 화면(instance)의 폴더를 연다(work-folder.md 12절 33번). 그 폴더의 경로는 코어가
 * 인스턴스로 짓는다. already 는 이미 폴더에 있던 파일이다. fresh 면 방금 저장한 결과물이라 이미 있었다고 하지 않는다(10MB 를 넘어 폴더에만 쓴 결과물).
 */
function folderSavedStatus(doc, fileName, out, fresh = false, instance = null) {
  const where = out.full_path ?? out.path;
  const text =
    out.already && !fresh
      ? t('{fileName} 은 이미 작업 폴더에 있습니다: {path}', { fileName, path: where })
      : out.renamed
        ? t('같은 이름의 다른 파일이 있어 {fileName} 을 다른 이름으로 작업 폴더에 저장했습니다: {path}', { fileName, path: where })
        : t('{fileName} 을 작업 폴더에 저장했습니다: {path}', { fileName, path: where });
  const sub = /^(aic-files|aic-outputs)\//.exec(out.path ?? '')?.[1];
  const screen = !sub && instance && /^aic-screens\//.test(out.path ?? '') ? instance : null;
  setStatus(
    text,
    false,
    true,
    homeData?.features?.openFolder ? { label: t('폴더 열기'), run: () => openWorkFolder(doc, sub, screen), attrs: { 'data-status-folder-open': sub ?? (screen ? `screen:${screen}` : '') } } : null,
  );
}

/**
 * 작업 폴더를 이 컴퓨터의 파일 관리자로 연다(work-folder.md 12절 27번). sub 가 aic-files 나 aic-outputs 면 그 폴더가 있을 때 그것을 연다. instance 를
 * 주면 그 화면의 폴더(aic-screens/<플러그인 id>/<인스턴스 id>)가 있을 때 그것을 연다(12절 33번). 코어는 폴더를 만들지 않으므로, 아직 정하지 않았거나
 * 정한 폴더가 없으면 그렇다고 알린다. 사람의 키로만 된다.
 */
async function openWorkFolder(doc, sub, instance) {
  let r;
  try {
    r = await api(`/api/documents/${encodeURIComponent(doc)}/folder/open`, { method: 'POST', body: JSON.stringify(sub ? { sub } : instance ? { instance } : {}) });
  } catch (e) {
    r = { ok: false, summary: e.message };
  }
  if (r?.ok) {
    setStatus(t('폴더를 열었습니다: {folder}', { folder: r.folder }));
    return;
  }
  const why = {
    folder_not_set: () => t('아직 작업 폴더가 없어 열지 않았습니다. 처음 파일을 쓸 때 기본 폴더를 만듭니다'),
    folder_missing: () => t('작업 폴더 {folder} 가 이 컴퓨터에 없어 열지 못했습니다. 폴더를 되돌려 두거나 다시 정합니다', { folder: r.details?.folder ?? '' }),
    folder_unavailable: () => t('이 코어는 작업 폴더를 쓰지 않습니다'),
  }[r?.reason];
  // 그 밖의 거절(파일 관리자를 켜지 못함, 코어의 다른 거절)은 연 곳이나 코어의 글을 붙인다
  setStatus(why ? why() : t('폴더를 열지 못했습니다{v1}', { v1: r?.summary ? `: ${refusalText(r)}` : r?.folder ? `: ${r.folder}` : '' }), true);
}

// ---- 플러그인 화면에서 외부 연결 시작(032 44절, rawdev 2026-12-01) ----
// 플러그인 화면이 connectExternal, externalState, chooseExternalOption, disconnectExternal 로 부른다. 연결의 주소는 코어가 그 화면 인스턴스의
// manifest 에서 정하고 화면은 주소를 넘기지 못한다. 연결을 만드는 확인 창, 로그아웃 확인 창, 사람이 고르는 설정의 목록 창은 이 호스트 화면이
// 그리므로 플러그인 화면이 그리거나 누를 수 없다. 연결 주소와 승인 주소는 호스트에서 멈추고 화면에는 상태만 간다. 한 번에 한 부름만 한다.
// 로그인은 저장소마다다(032 46절). 확인 창은 그 로그인이 어느 저장소의 것인지 한 줄로 보인다.
let externalBusy = false;

/** "이 로그인은 저장소 <이름> 에만 쓰입니다"(032 46.6절 3번). 확인 창과 외부 연결 기본 화면이 함께 쓴다. */
const loginStorageLine = (storage) => t('이 로그인은 저장소 {storage} 에만 쓰입니다', { storage: storageLabelOf(storage) });

/**
 * 로그아웃 확인 창(032 46.5절). 호스트 화면의 창이라 플러그인 화면이 누를 수 없다. title 은 연결의 이름이다. 사람이 [로그아웃] 을 누르면 true 다.
 */
function logoutDialog(title, storage) {
  return confirmDialog(t('저장소 {storage} 에서 {title} 로그아웃', { storage: storageLabelOf(storage), title }), [loginStorageLine(storage), t('연결과 고른 설정은 그대로 둡니다. 다시 쓰려면 로그인합니다')], { ok: t('로그아웃') });
}

/** 코어에 로그아웃을 보낸다. 답은 { ok: true, connection, storage, revoked } 이거나 거절이다. */
function postDisconnect(doc, body) {
  return api(`/api/documents/${encodeURIComponent(doc)}/external`, { method: 'POST', body: JSON.stringify({ action: 'disconnect', ...body }) });
}

/** 부름의 name(manifest 의 requires.external[].name). 모양이 틀리면 던진다. */
function externalName(params) {
  const name = params?.name;
  if (typeof name !== 'string' || name === '') throw new Error(t('name 은 manifest 의 requires.external 에 있는 이름이어야 합니다'));
  return name;
}

/** 거절을 화면에 주는 모양 { ok: false, error, reason, summary }. summary 는 화면의 언어다. */
function externalRefusal(out) {
  return { ok: false, error: out?.error ?? 'PLUGIN_FAILURE', ...(out?.reason ? { reason: out.reason } : {}), summary: refusalText(out) ?? '' };
}

/** 다른 연결 부름이 아직 끝나지 않았다. */
const externalBusyRefusal = () => ({ ok: false, error: 'INVALID_STATE', reason: 'external_busy', summary: t('다른 연결 요청을 처리하는 중입니다. 끝난 뒤 다시 누르세요') });
/** 사람이 호스트의 창에서 [취소] 를 눌렀다. */
const externalCancelled = () => ({ ok: false, error: 'INVALID_STATE', reason: 'cancelled', summary: t('사람이 취소했습니다') });

/** 코어에서 그 연결의 상태와 호스트의 확인 창에 보일 것을 읽는다. 사람 키의 응답이라 연결 주소가 있다. 화면에는 넘기지 않는다. */
function readExternal(doc, instance, name) {
  return api(`/api/documents/${encodeURIComponent(doc)}/external?${new URLSearchParams({ instance, name })}`);
}

/** externalState(032 44.3절 2번). 바깥을 부르지 않는다. 화면에는 상태만 준다. */
async function externalStateFor(doc, instance, params) {
  if (!doc || !instance) throw new Error(t('작업이 열려 있지 않습니다'));
  const out = await readExternal(doc, instance, externalName(params));
  return out.ok === false ? externalRefusal(out) : { ok: true, ...out.state };
}

/** 사람의 클릭 안에서 빈 창을 연다. 승인 주소가 오면 sendWindow 로 보낸다. 팝업 막기에 걸리면 null 이다. */
function openBlankWindow() {
  try {
    return window.open('about:blank', '_blank');
  } catch {
    return null;
  }
}

/** 미리 연 빈 창을 승인 주소로 보낸다. 승인 서버의 화면이 이 창을 되짚지 못하게 opener 를 먼저 끊는다. */
function sendWindow(w, url) {
  w.opener = null;
  w.location.replace(url);
}

/** 확인 창이 없었을 때(연결이 이미 있음) 승인 창을 여는 작은 창. [열기] 의 클릭 안에서 새 창을 열어 팝업 막기에 걸리지 않는다. */
async function loginDialog(c, url, storage) {
  let host = '';
  try {
    host = new URL(url).host;
  } catch {}
  await confirmDialog(t('{title} 로그인', { title: c.title ?? c.name }), [t('로그인 화면의 호스트: {host}', { host }), ...(storage ? [loginStorageLine(storage)] : [])], {
    ok: t('열기'),
    cancel: t('닫기'),
    danger: false,
    onOk: () => window.open(url, '_blank', 'noopener,noreferrer'),
  });
}

/**
 * connectExternal(032 44.3절 1번). 이 컴퓨터에 그 연결이 없으면 호스트의 확인 창을 띄우고 [연결] 일 때만 코어에 쓰라고 한다(confirmed). 확인 창의
 * [연결] 클릭 안에서 빈 창을 먼저 열고, 승인 주소가 오면 그 창을 보낸다. 확인 창이 없었으면 "로그인 [열기]" 작은 창의 클릭으로 연다. 답은
 * { ok: true, state } 이고 승인 주소는 싣지 않는다.
 */
async function connectExternalFor(doc, instance, params) {
  if (!doc || !instance) throw new Error(t('작업이 열려 있지 않습니다'));
  const name = externalName(params);
  if (externalBusy) return externalBusyRefusal();
  externalBusy = true;
  let popup = null;
  try {
    const first = await readExternal(doc, instance, name);
    if (first.ok === false) return externalRefusal(first);
    const c = first.connect;
    let confirmed = false;
    if (!first.state.defined) {
      const yes = await confirmDialog(
        t('플러그인 {plugin} 이 외부 연결을 만들려고 합니다. 연결하면 이 주소로 작업의 결과물을 보낼 수 있게 됩니다.', { plugin: c.plugin.title }),
        [
          t('플러그인: {title} ({id}), 만든 곳: {maker}', { title: c.plugin.title, id: c.plugin.id, maker: makerLabel(c.plugin.maker) }),
          t('연결 이름: {connection}', { connection: c.connection }),
          t('주소의 호스트: {host}', { host: c.host }),
          t('전체 주소: {url}', { url: c.url }),
          ...(first.state.storage ? [loginStorageLine(first.state.storage)] : []),
        ],
        {
          ok: t('연결'),
          danger: false,
          onOk: () => {
            popup = openBlankWindow();
          },
        },
      );
      if (!yes) return externalCancelled();
      confirmed = true;
    }
    const body = JSON.stringify({ requestId: newRequestId(), base: latestRev ?? currentBase(), instance, name, ...(confirmed ? { confirmed: true } : {}) });
    // 연결 만들기는 바깥의 승인 서버와 주고받으므로 다른 작업을 기다리는 표시에서 뺀다
    const out = await api(`/api/documents/${encodeURIComponent(doc)}/external`, { method: 'POST', body, waitNote: false });
    if (out.ok === false) {
      setStatus(refusalText(out), true);
      return externalRefusal(out);
    }
    const url = out.approval?.url;
    if (url && isApprovalLink(url)) {
      if (popup && !popup.closed) {
        sendWindow(popup, url);
        popup = null;
        setStatus(t('{title} 로그인 창을 열었습니다. 로그인이 끝나면 화면에 알립니다', { title: c.title ?? c.name }));
      } else await loginDialog(c, url, out.state?.storage);
    } else setStatus(t('외부 연결 {connection} 을 씁니다', { connection: c.connection }));
    return { ok: true, state: out.state };
  } finally {
    // 쓰지 않은 빈 창은 닫는다(거절, 승인이 필요 없음)
    popup?.close();
    externalBusy = false;
  }
}

/**
 * chooseExternalOption(032 44.3절 3번). 사람이 고르는 칸의 값과 이름(x-aic-labels)을 호스트의 목록 창에 보이고, 사람이 고르면 외부 연결 화면과
 * 같은 link-option 으로 바꾼다. "고르지 않음" 도 고를 수 있다. 화면 코드는 값을 고르지 못하고 고른 결과 { ok: true, chosen, chosenLabel } 만 받는다.
 */
async function chooseExternalFor(doc, instance, params) {
  if (!doc || !instance) throw new Error(t('작업이 열려 있지 않습니다'));
  const name = externalName(params);
  const field = params.field;
  if (typeof field !== 'string' || field === '') throw new Error(t('field 는 사람이 고르는 칸의 이름이어야 합니다'));
  if (externalBusy) return externalBusyRefusal();
  externalBusy = true;
  try {
    const first = await readExternal(doc, instance, name);
    if (first.ok === false) return externalRefusal(first);
    const link = first.state.instance;
    if (!link) return { ok: false, error: 'INVALID_STATE', reason: 'not_connected', summary: t('아직 연결하지 않았습니다. 먼저 연결합니다') };
    // 이름과 칸 설명은 사람 키의 화면 읽기에만 있다. 외부 연결 기본 화면과 같은 읽기다
    const screen = await api(`/api/documents/${encodeURIComponent(doc)}/link/${encodeURIComponent(link)}`);
    if (screen.ok === false) return externalRefusal(screen);
    const o = (screen.link.personOptions ?? []).find((x) => x.field === field && x.declared === 'choice');
    if (!o) return externalRefusal({ error: 'INVALID_INPUT', reason: 'person_option_unknown' });
    const label = (v) => (o.labels?.[v] ? `${o.labels[v]} (${v})` : v);
    const select = h('select', { 'aria-label': t('{field} 고르기', { field }), 'data-external-choice': field },
      h('option', { value: '', ...(o.chosen === null ? { selected: true } : {}) }, t('고르지 않음')),
      ...o.values.map((v) => h('option', { value: v, ...(o.chosen === v ? { selected: true } : {}) }, label(v))),
      ...(o.stale ? [h('option', { value: o.chosen, selected: true, disabled: true }, t('{chosen} (도구의 목록에 없음)', { chosen: o.chosen }))] : []));
    const yes = await confirmDialog(t('{title} 의 {field} 를 고릅니다', { title: first.connect.title ?? first.connect.name, field }), o.note ? [o.note] : [], { ok: t('고르기'), danger: false, extra: select, focus: select });
    if (!yes) return externalCancelled();
    const value = select.value === '' ? null : select.value;
    const chosenLabel = value !== null ? (o.labels?.[value] ?? null) : null;
    if (value === o.chosen) return { ok: true, chosen: value, chosenLabel };
    const res = await api(`/api/documents/${encodeURIComponent(doc)}/link-option`, { method: 'POST', body: JSON.stringify({ requestId: newRequestId(), base: latestRev ?? currentBase(), instance: link, field, value }) });
    if (res.ok === false) {
      setStatus(refusalText(res), true);
      return externalRefusal(res);
    }
    setStatus(t('연결 설정을 바꿨습니다: {field} 를 {value} 로', { field, value: value ?? t('고르지 않음') }));
    return { ok: true, chosen: value, chosenLabel };
  } finally {
    externalBusy = false;
  }
}

/**
 * disconnectExternal(032 46.5절). 이 작업의 저장소에서 그 연결의 로그인을 지운다. 호스트의 로그아웃 확인 창을 띄우고 사람이 [로그아웃] 을 누를 때만
 * 코어에 보낸다. 플러그인 화면은 창을 그리거나 누를 수 없다. 답은 { ok: true, connection, storage, revoked } 이고 토큰과 주소는 없다.
 */
async function disconnectExternalFor(doc, instance, params) {
  if (!doc || !instance) throw new Error(t('작업이 열려 있지 않습니다'));
  const name = externalName(params);
  if (externalBusy) return externalBusyRefusal();
  externalBusy = true;
  try {
    const first = await readExternal(doc, instance, name);
    if (first.ok === false) return externalRefusal(first);
    const c = first.connect;
    const yes = await logoutDialog(c.title ?? c.name, first.state.storage);
    if (!yes) return externalCancelled();
    const out = await postDisconnect(doc, { instance, name });
    if (out.ok === false) {
      setStatus(refusalText(out), true);
      return externalRefusal(out);
    }
    setStatus(t('저장소 {storage} 에서 {title} 로그아웃했습니다', { storage: storageLabelOf(out.storage), title: c.title ?? c.name }));
    return { ok: true, connection: out.connection, storage: out.storage, revoked: out.revoked === true };
  } finally {
    externalBusy = false;
  }
}

/** 외부 연결 기본 화면의 [로그아웃](032 46.5절 3번). 같은 확인 창을 쓰고, 그 외부 연결 인스턴스의 연결 로그인을 지운다. */
async function logoutFromLink(instance, connection, storage) {
  const doc = documentId;
  if (!doc) return;
  if (externalBusy) {
    setStatus(externalBusyRefusal().summary, true);
    return;
  }
  externalBusy = true;
  try {
    if (!(await logoutDialog(connection, storage))) return;
    const out = await postDisconnect(doc, { instance });
    if (out.ok === false) {
      setStatus(refusalText(out), true);
      return;
    }
    setStatus(t('저장소 {storage} 에서 {title} 로그아웃했습니다', { storage: storageLabelOf(out.storage), title: connection }));
  } finally {
    externalBusy = false;
  }
  if (doc === documentId) refreshLinkViews();
}

// ---- 중개기(relay.md) ----
// 플러그인 화면이 relayCall({ name, action, input }) 로 부른다. 연결은 코어가 그 화면 인스턴스의 manifest(requires.external[].relay)에서 정하고
// 화면은 연결 이름이나 명령을 넘기지 못한다. 처음 부를 때, [끊기] 뒤, 중개기가 바뀐 뒤에는 이 호스트 화면이 iframe 밖에 확인 창을 그리고, 사람이
// [연결] 을 눌러야 코어가 허락을 남긴다. 확인 창의 것(실행 명령, 가는 곳, 도구 목록)은 호스트에서 멈추고 화면에는 받은 데이터만 간다. 주고받는
// 동안 화면 위쪽에 표시(띠)를 그리고 [끊기] 와 [기록] 을 둔다. 보기 화면에서는 부르지 않는다. 띠와 기록 버튼의 요소는 파일 끝(start 앞)에서 찾는다.
let relayBarRun = null; // 진행 중인 띠 읽기 { doc, again, ctl, done }. GET /relays 는 한 번에 하나만 보낸다(refreshRelayBar)
let relayAsking = null; // 지금 띄운 확인 창 { key, promise }. 같은 화면의 겹친 부름은 같은 창의 답을 기다린다
// 사람이 띠의 [닫기] 로 접은 (저장소, 플러그인, 연결) 조합(rawdev 2026-12-09 "이 창이 안사라져. 닫기 버튼도 있으면 좋겠다"). 이 창의 메모리에만 두고
// 코어에는 남기지 않는다. 화면을 다시 읽으면 다시 띠로 보인다. 줄은 그 줄을 쓰는 화면의 플러그인이 모두 접힌 조합일 때만 접히므로, 같은 연결을
// 새 조합(다른 저장소의 작업, 다른 플러그인의 화면)이 쓰기 시작하면 다시 띠로 보인다
const relayFolded = new Set();
// 마지막으로 그린 띠. 위쪽 줄의 표시를 누르면 코어에 다시 묻지 않고 이것으로 다시 그린다
let relayShown = { items: [], logCount: 0 };

/** 부름의 name(manifest 의 requires.external[].name, kind relay). 모양이 틀리면 던진다. */
function relayName(params) {
  const name = params?.name;
  if (typeof name !== 'string' || name === '') throw new Error(t('name 은 manifest 의 requires.external 에 있는 중개기 항목의 이름이어야 합니다'));
  return name;
}

const relayKey = (doc, instance, name) => `${doc}\u0000${instance}\u0000${name}`;

/** 거절을 화면에 주는 모양. summary 는 화면의 언어다. message 는 중개기가 쓴 글이고 retryAfter 는 다시 불러도 되는 때(초)다. */
function relayRefusal(out) {
  return {
    ok: false,
    error: out?.error ?? 'PLUGIN_FAILURE',
    ...(out?.reason ? { reason: out.reason } : {}),
    summary: refusalText(out) ?? '',
    ...(typeof out?.message === 'string' ? { message: out.message } : {}),
    ...(typeof out?.retryAfter === 'number' ? { retryAfter: out.retryAfter } : {}),
  };
}

/** 사람이 확인 창에서 [취소] 했다. 같은 화면이 다시 불러도 창을 다시 띄우지 않는다. 화면을 다시 열면 묻는다. */
const relayCancelled = () => ({ ok: false, error: 'CANCELLED', reason: 'relay_cancelled', summary: t('사람이 중개기를 허락하지 않았습니다. 화면을 다시 열면 다시 묻습니다') });
/** 부르는 사이 화면이 바뀌었다. 답은 앞 화면에 가지 않는다. */
const relayScreenGone = () => ({ ok: false, error: 'CANCELLED', reason: 'relay_cancelled', summary: t('화면이 바뀌어 중개기 호출을 그만두었습니다') });

/** 코어에 호출 하나를 보낸다. 화면이 바뀌면(newScreenGeneration) 요청을 끊고, 코어는 그 호출을 취소한다. 끊겼으면 null 이다. */
async function postRelayCall(doc, instance, name, action, input) {
  const ctl = new AbortController();
  relayCallsLive.add(ctl);
  try {
    const body = JSON.stringify({ action: 'call', instance, name, call: action, ...(input !== undefined ? { input } : {}) });
    // 이 컴퓨터의 다른 프로그램이 답할 때까지 기다리므로 다른 작업을 기다리는 표시에서 뺀다
    return await api(`/api/documents/${encodeURIComponent(doc)}/relay`, { method: 'POST', body, signal: ctl.signal, waitNote: false });
  } catch (err) {
    if (ctl.signal.aborted) return null;
    throw err;
  } finally {
    relayCallsLive.delete(ctl);
  }
}

/**
 * relayCall(relay.md 5절 2번). 허락이 없거나 중개기가 바뀌었으면 호스트의 확인 창을 띄우고, 사람이 [연결] 을 누르면 한 번 더 부른다. 답은
 * { ok: true, data } 이거나 거절이고, 부른 화면에만 간다. 부르는 사이 화면이 바뀌면 답 대신 거절을 준다.
 */
async function relayCallFor(doc, instance, params) {
  if (!doc || !instance) throw new Error(t('작업이 열려 있지 않습니다'));
  const name = relayName(params);
  if (typeof params.action !== 'string' || params.action === '') throw new Error(t('action 은 중개기의 action 이름(일반 MCP 서버면 도구 이름)이어야 합니다'));
  const key = relayKey(doc, instance, name);
  if (relayDeclined.has(key)) return relayCancelled();
  const gen = screenGen;
  const gone = () => gen !== screenGen || doc !== documentId || instance !== shownInstance;
  let out = await postRelayCall(doc, instance, name, params.action, params.input);
  if (out === null || gone()) return relayScreenGone();
  if (out.ok === false && (out.reason === 'approval_required' || out.reason === 'approval_changed')) {
    const answer = await askRelayApproval(doc, instance, name, out.reason === 'approval_changed');
    if (gone()) return relayScreenGone();
    if (answer === false) {
      relayDeclined.add(key);
      return relayCancelled();
    }
    if (answer !== true) return relayRefusal(answer);
    out = await postRelayCall(doc, instance, name, params.action, params.input);
    if (out === null || gone()) return relayScreenGone();
  }
  if (out.ok === false) return relayRefusal(out);
  return { ok: true, data: out.data };
}

/**
 * 확인 창(relay.md 3절 2번, 4.1절 5번). 코어에서 창에 보일 것을 읽고(프로세스를 띄워 describe 나 tools/list 를 읽는다), 사람이 [연결] 을 누르면 그
 * 창에 보인 모습의 해시와 고른 도구로 허락을 남긴다. 답은 true(허락함), false(취소함), 또는 코어의 거절이다. 한 번에 창 하나만 띄운다.
 */
function askRelayApproval(doc, instance, name, changed) {
  const key = relayKey(doc, instance, name);
  if (relayAsking?.key === key) return relayAsking.promise;
  if (relayAsking) return Promise.resolve({ ok: false, error: 'INVALID_STATE', reason: 'relay_busy' });
  const promise = (async () => {
    // 코어가 중개기 프로세스를 띄워 읽으므로 다른 작업을 기다리는 표시에서 뺀다
    const view = await api(`/api/documents/${encodeURIComponent(doc)}/relay?${new URLSearchParams({ instance, name })}`, { waitNote: false });
    if (view.ok === false) return view;
    // 그 사이 다른 부름이 허락을 받았다
    if (view.approval === 'approved') return true;
    const tools = view.server.kind === 'mcp' ? await relayToolsDialog(view, changed) : (await relayDialog(view, changed)) ? [] : null;
    if (tools === null) return false;
    const body = JSON.stringify({ action: 'approve', instance, name, digest: view.digest, ...(view.server.kind === 'mcp' ? { tools } : {}) });
    // 허락을 남길 때도 중개기를 다시 읽으므로(프로세스가 없으면 띄운다) 다른 작업을 기다리는 표시에서 뺀다
    const res = await api(`/api/documents/${encodeURIComponent(doc)}/relay`, { method: 'POST', body, waitNote: false });
    if (res.ok === false) {
      setStatus(refusalText(res), true);
      return res;
    }
    setStatus(t('플러그인 {plugin} 이 중개기 {relay} 를 쓰도록 허락했습니다', { plugin: view.plugin.title, relay: view.server.kind === 'relay' ? view.server.name : view.connection }));
    return true;
  })().finally(() => {
    relayAsking = null;
  });
  relayAsking = { key, promise };
  return promise;
}

/** 확인 창의 공통 줄. 플러그인과 만든 곳, 실행 명령과 폴더, 허락이 쓰이는 저장소. */
function relayPluginLine(v) {
  return t('플러그인: {title} ({id} {version}), 만든 곳: {maker}', { title: v.plugin.title, id: v.plugin.id, version: v.plugin.version, maker: makerLabel(v.plugin.maker) });
}

function relayCommandLines(v) {
  return [t('실행 명령: {command}', { command: v.command }), ...(v.cwd ? [t('실행 폴더: {cwd}', { cwd: v.cwd })] : [])];
}

/** 중개기 action 의 방향(relay.md 4절 1번). 같은 한국어가 버튼 이름으로도 쓰여 문맥 열쇠로 옮긴다. */
const relayDirection = (d) => (d === 'send' ? tIn('relay', '보내기') : tIn('relay', '읽기'));

/** 가는 곳 목록을 한 줄로. 이름과 있으면 호스트다. */
const relayDestinations = (list) => list.map((d) => (d.host ? `${d.name} (${d.host})` : d.name)).join(', ');

/** AIC 용 중개기의 확인 창(relay.md 3절 2번). 중개기가 밝힌 이름, 만든 사람, 가는 곳, 부를 일을 보인다. 사람이 [연결] 을 누르면 true 다. */
function relayDialog(v, changed) {
  const s = v.server;
  const lines = [
    ...(changed ? [t('앞서 허락한 뒤 중개기가 바뀌었습니다(가는 곳, 할 수 있는 일, 실행 명령 가운데 하나). 다시 확인합니다')] : []),
    relayPluginLine(v),
    t('중개기: {name} {version}, 만든 사람: {maker} (중개기가 스스로 밝힌 것입니다)', { name: s.name, version: s.version, maker: s.maker }),
    t('데이터가 가는 곳: {destinations}', { destinations: relayDestinations(s.destinations) }),
    ...relayCommandLines(v),
    t('연결 이름: {connection}. 이 허락은 저장소 {storage} 에만 쓰입니다', { connection: v.connection, storage: storageLabelOf(v.storage) }),
    t('허락하면 이 플러그인 화면은 묻지 않고, 클릭 없이, AI 를 거치지 않고 이 중개기를 부를 수 있습니다. 주고받는 동안 화면 위쪽에 표시가 나오고 [끊기] 로 멈춥니다'),
    t('AIC 는 중개기를 검사하지 않습니다. 중개기는 이 컴퓨터에 설치한 프로그램과 같은 권한으로 돌고, 밝힌 곳 밖으로 데이터를 보낼 수도 있습니다'),
  ];
  const extra = h(
    'div',
    { 'data-relay-dialog': 'relay' },
    h('p', {}, t('이 플러그인이 부를 수 있는 일')),
    h('ul', { class: 'relay-actions' }, ...s.actions.map((a) => h('li', {}, t('{title} ({name}, {direction})', { title: a.title, name: a.name, direction: relayDirection(a.direction) })))),
    s.missing.length ? h('p', { class: 'warn-text' }, t('manifest 에 있으나 중개기에 없어 부르지 못하는 일: {names}', { names: s.missing.join(', ') })) : null,
  );
  return confirmDialog(t('플러그인 {plugin} 이 중개기 {relay} 를 통해 바깥과 데이터를 주고받으려고 합니다.', { plugin: v.plugin.title, relay: s.name }), lines, { ok: t('연결'), danger: false, wide: true, extra });
}

/** 도구 하나에 서버가 단 표시. 서버가 스스로 단 것이다. */
function relayHints(a) {
  const out = [];
  if (a.readOnlyHint === true) out.push(t('읽기 전용 표시'));
  if (a.readOnlyHint === false) out.push(t('읽기 전용 아님 표시'));
  if (a.destructiveHint === true) out.push(t('지우거나 덮어씀 표시'));
  if (a.destructiveHint === false) out.push(t('지우지 않음 표시'));
  if (a.openWorldHint === true) out.push(t('바깥과 통신 표시'));
  if (a.openWorldHint === false) out.push(t('바깥과 통신하지 않음 표시'));
  return out.length ? out : [t('표시 없음')];
}

/**
 * 일반 MCP 서버의 확인 창(relay.md 4.1절 5번). 맨 위에 AIC 용 중개기가 아니라는 경고를 적고, 도구마다 이름, 설명, 서버가 단 표시를 보인다.
 * 처음에는 아무것도 골라 두지 않고, 쓰기나 지우기 표시가 있거나 읽기 전용 표시가 없는 도구는 눈에 띄게 경고한다. 고른 도구마다 "묻지 않고, 클릭
 * 없이, AI 를 거치지 않고 부를 수 있다" 를 보이고, [연결] 은 하나 이상 고른 뒤에만 누를 수 있다. 답은 고른 도구 이름이고 [취소] 면 null 이다.
 */
async function relayToolsDialog(v, changed) {
  const s = v.server;
  const boxes = [];
  const items = s.tools.map((tool) => {
    const a = tool.annotations ?? {};
    const risky = a.destructiveHint === true || a.readOnlyHint !== true;
    const box = h('input', { type: 'checkbox', value: tool.name, 'data-relay-tool': tool.name });
    const note = h('p', { class: 'picked-note warn-text', hidden: true }, t('이 플러그인 화면은 이 도구를 묻지 않고, 클릭 없이, AI 를 거치지 않고 부를 수 있습니다'));
    box.addEventListener('change', () => {
      note.hidden = !box.checked;
    });
    boxes.push(box);
    const risk = a.destructiveHint === true ? t('주의: 서버가 쓰기나 지우기를 하는 도구라고 표시했습니다') : t('주의: 서버가 읽기 전용이라고 표시하지 않은 도구입니다. 쓰거나 지울 수 있습니다');
    return h(
      'div',
      { class: `relay-tool${risky ? ' risky' : ''}`, 'data-relay-risky': risky ? '1' : '0' },
      h('label', {}, box, tool.name),
      tool.description ? h('p', { class: 'desc' }, tool.description) : null,
      h('div', { class: 'hints' }, ...relayHints(a).map((x) => h('span', { class: 'flag' }, x))),
      risky ? h('p', { class: 'risk warn-text' }, risk) : null,
      note,
    );
  });
  const extra = h(
    'div',
    { class: 'relay-tools', 'data-relay-dialog': 'mcp' },
    ...items,
    s.tools.length ? null : h('p', { class: 'warn-text' }, t('manifest 에 밝힌 도구가 이 서버에 하나도 없습니다')),
    s.missing.length ? h('p', { class: 'warn-text' }, t('manifest 에 있으나 서버에 없는 도구: {names}', { names: s.missing.join(', ') })) : null,
  );
  const lines = [
    ...(changed ? [t('앞서 허락한 뒤 서버의 도구 목록이나 실행 명령이 바뀌었습니다. 다시 고릅니다')] : []),
    t('플러그인 {title} ({id} {version}), 만든 곳: {maker} 이 MCP 서버 {connection} 의 도구를 쓰려고 합니다', { title: v.plugin.title, id: v.plugin.id, version: v.plugin.version, maker: makerLabel(v.plugin.maker), connection: v.connection }),
    ...relayCommandLines(v),
    t('데이터가 가는 곳: 서버가 밝히지 않았습니다'),
    t('이 허락은 저장소 {storage} 에만 쓰입니다', { storage: storageLabelOf(v.storage) }),
    t('이 플러그인이 쓸 도구를 하나씩 고르세요. 하나 이상 골라야 [연결] 을 누를 수 있습니다'),
    t('도구의 표시(읽기 전용, 쓰기나 지우기, 바깥과 통신)는 서버가 스스로 단 것이라 믿을 근거가 아닙니다'),
  ];
  const yes = await confirmDialog(t('주의: 이 서버는 AIC 용 중개기가 아닙니다. 데이터가 어디로 가는지 밝히지 않았고 AIC 는 이 서버를 검사하지 않습니다.'), lines, {
    ok: t('연결'),
    danger: false,
    wide: true,
    warn: true,
    extra,
    canOk: () => boxes.some((b) => b.checked),
  });
  return yes ? boxes.filter((b) => b.checked).map((b) => b.value) : null;
}

/**
 * 화면 표시(relay.md 6절)를 다시 읽는다. 코어는 호출마다 알림을 두 번 보내므로 화면이 중개기를 잇달아 부르면 이 부름도 잇달아 온다. 진행 중인 요청은
 * 하나만 두고, 그 사이의 부름은 몇 번이든 끝난 뒤 한 번만 다시 읽는다(rawdev 2026-12-22). 알림마다 요청을 보내면 밀린 요청이 쌓여 브라우저가 이
 * 페이지의 모든 요청을 거절한다. 돌려주는 약속은 부른 뒤에 보낸 요청의 답을 그린 다음 끝난다. 작업이 바뀌었거나 restart 면(알림 연결을 다시 이음)
 * 앞의 요청을 기다리지 않고 끊은 뒤 새로 읽는다.
 */
function refreshRelayBar(restart = false) {
  const doc = documentId;
  if (relayBarRun && relayBarRun.doc === doc && !restart) {
    relayBarRun.again = true;
    return relayBarRun.done;
  }
  dropRelayBarRun();
  if (!doc) {
    renderRelayBar([], 0);
    return Promise.resolve();
  }
  const run = { doc, again: false, ctl: new AbortController(), done: null };
  relayBarRun = run;
  run.done = readRelayBar(run);
  return run.done;
}

/** 진행 중인 띠 읽기를 버린다. 요청을 끊고, 이미 온 답도 그리지 않는다. */
function dropRelayBarRun() {
  relayBarRun?.ctl.abort();
  relayBarRun = null;
}

/** 띠 읽기 하나. 읽는 사이 다시 읽으라는 부름이 있었으면 한 번 더 읽는다. 읽지 못하면 빈 표시로 그리고, 다음 부름은 새로 읽는다. */
async function readRelayBar(run) {
  try {
    do {
      run.again = false;
      const out = await api(`/api/documents/${encodeURIComponent(run.doc)}/relays`, { signal: run.ctl.signal }).catch(() => null);
      // 버린 읽기다. 이것을 기다리던 쪽은 대신한 읽기를 기다린다
      if (relayBarRun !== run) return await relayBarRun?.done;
      if (run.doc !== documentId) return;
      if (!out || out.ok === false) renderRelayBar([], 0);
      else renderRelayBar(out.relays, out.logCount);
    } while (run.again);
  } finally {
    if (relayBarRun === run) relayBarRun = null;
  }
}

/** 띠의 한 줄의 글. 어느 화면이 어느 중개기를 통해 어디와 주고받는지와 끊는 방법이다. 접은 표시의 설명에도 그대로 쓴다. */
function relayBarText(r) {
  const screen = r.screens.map((s) => s.title).join(', ');
  return r.kind === 'relay'
    ? t('[{screen}] 화면이 [{relay}] 를 통해 [{destinations}] 와 데이터를 주고받고 있습니다. 의도하지 않았다면 [끊기] 를 누르세요.', { screen, relay: r.title, destinations: relayDestinations(r.destinations ?? []) })
    : t('[{screen}] 화면이 AIC 용이 아닌 MCP 서버 [{connection}] 를 쓰고 있으며, 가는 곳은 서버가 밝히지 않았습니다. 실행 명령: {command}. 의도하지 않았다면 [끊기] 를 누르세요.', { screen, connection: r.connection, command: r.command ?? '' });
}

/** 지금 작업의 저장소 이름. 작업 목록을 아직 읽지 않았으면 빈 글이다. 접은 조합의 열쇠에만 쓴다. */
function relayStorage() {
  const d = workDocs.find((x) => x.id === documentId);
  return d ? (d.storage ?? defaultStorageName()) : '';
}

/** 띠의 줄 하나가 닿는 (저장소, 플러그인, 연결) 조합의 열쇠들. 허락도 이 조합마다다(relay.md 13절 5번). */
function relayFoldKeys(r) {
  const storage = relayStorage();
  const plugins = [...new Set(r.screens.map((s) => s.plugin))];
  return (plugins.length ? plugins : ['']).map((plugin) => `${storage}\u0000${plugin}\u0000${r.connection}`);
}

const relayIsFolded = (r) => relayFoldKeys(r).every((k) => relayFolded.has(k));

/**
 * 띠를 그린다. 그 작업의 화면이 지금 프로세스에서 부른 중개기마다 한 줄이고, 어느 화면이 어느 중개기를 통해 어디와 주고받는지와 끊는 방법을
 * 적는다. 호출 중에는 더 눈에 띈다. 일반 MCP 서버면 AIC 용이 아니고 가는 곳을 모른다고 적는다(4.1절 5번). 기록 버튼은 기록이 있으면 위쪽 줄에도 보인다.
 * 사람이 [닫기] 로 접은 줄은 띠에 그리지 않고 위쪽 줄의 표시로 그린다(renderRelayMarks).
 */
function renderRelayBar(items, logCount) {
  relayShown = { items, logCount };
  relayLogBtn.hidden = !(logCount > 0 || items.length > 0);
  const open = items.filter((r) => !relayIsFolded(r));
  renderRelayMarks(items.filter((r) => relayIsFolded(r)));
  if (!open.length) {
    relayBarEl.hidden = true;
    relayBarEl.replaceChildren();
    return;
  }
  relayBarEl.hidden = false;
  relayBarEl.replaceChildren(
    ...open.map((r) => {
      const busy = r.calling > 0;
      return h(
        'div',
        { class: `relay-line${busy ? ' busy' : ''}`, 'data-relay': r.connection, 'data-relay-busy': busy ? '1' : '0' },
        h('span', { class: 'mark' }, busy ? t('주고받는 중') : t('중개기 연결됨')),
        h('span', { class: 'text' }, relayBarText(r)),
        button(t('기록'), () => openRelayLog(), 'btn', { 'data-relay-log': r.connection }),
        button(t('끊기'), () => disconnectRelay(r), 'btn', { 'data-relay-disconnect': r.connection }),
        button(t('닫기'), () => foldRelay(r), 'btn', { 'data-relay-close': r.connection, title: t('이 띠를 위쪽 줄의 작은 표시로 접습니다. 표시를 누르면 다시 엽니다') }),
      );
    }),
  );
}

/**
 * 접은 줄의 표시(rawdev 2026-12-09). 위쪽 줄의 외부 연결 표시 왼쪽에 연결마다 "이름 ●" 하나를 외부 연결 표시와 같은 모양으로 둔다. 이름은 중개기의
 * 이름(일반 MCP 서버면 연결의 title)이고 없으면 연결 이름이다. 등은 띠가 더 눈에 띄는 때(호출 중)에 녹색이고 그 밖에는 검은색이다. 설명(title 속성)은
 * 띠의 글 그대로이고, 누르면 띠를 다시 연다. 호스트 화면의 것이라 플러그인 화면은 닫거나 흉내 내지 못한다. 마우스를 올린 설명이 사라지지 않게 있는
 * 버튼은 그대로 두고 속성만 바꾼다.
 */
function renderRelayMarks(folded) {
  relayMarksEl.hidden = folded.length === 0;
  const keep = new Set(folded.map((r) => r.connection));
  for (const el of [...relayMarksEl.children]) if (!keep.has(el.dataset.relayMark)) el.remove();
  for (const r of folded) {
    let el = relayMarkOf(r.connection);
    if (!el) {
      el = h('button', { type: 'button', class: 'link-light', 'data-relay-mark': r.connection, on: { click: () => unfoldRelay(r.connection) } }, h('span', { class: 'name' }), h('span', { class: 'lamp', 'aria-hidden': 'true' }));
      relayMarksEl.append(el);
    }
    const name = r.title || r.connection;
    const busy = r.calling > 0;
    el.dataset.talking = busy ? 'true' : 'false';
    el.title = `${relayBarText(r)}\n${t('누르면 띠를 다시 엽니다')}`;
    el.setAttribute('aria-label', busy ? t('{name}: 중개기로 주고받는 중', { name }) : t('{name}: 중개기 연결됨', { name }));
    el.firstChild.textContent = name;
  }
}

const relayMarkOf = (connection) => [...relayMarksEl.children].find((c) => c.dataset.relayMark === connection);

/** 띠의 [닫기]. 그 줄의 조합을 접어 위쪽 줄의 표시로 옮기고, 키보드로도 바로 다시 열 수 있게 초점을 표시로 옮긴다. */
function foldRelay(r) {
  for (const k of relayFoldKeys(r)) relayFolded.add(k);
  renderRelayBar(relayShown.items, relayShown.logCount);
  relayMarkOf(r.connection)?.focus();
}

/** 위쪽 줄의 표시를 눌렀다. 그 연결의 줄을 다시 띠로 열고 초점을 그 줄의 [닫기] 로 옮긴다. */
function unfoldRelay(connection) {
  const r = relayShown.items.find((x) => x.connection === connection);
  if (!r) return;
  for (const k of relayFoldKeys(r)) relayFolded.delete(k);
  renderRelayBar(relayShown.items, relayShown.logCount);
  const line = [...relayBarEl.children].find((c) => c.dataset.relay === connection);
  [...(line?.children ?? [])].find((c) => c.dataset.relayClose === connection)?.focus();
}

/** [끊기](relay.md 6절 4번). 진행 중인 호출을 취소하고 프로세스를 끝낸다. 이 플러그인이 다시 쓰려면 사람이 확인 창에서 다시 허락한다. */
async function disconnectRelay(r) {
  const doc = documentId;
  if (!doc) return;
  const out = await api(`/api/documents/${encodeURIComponent(doc)}/relay`, { method: 'POST', body: JSON.stringify({ action: 'disconnect', connection: r.connection }) }).catch((err) => ({ ok: false, summary: err.message }));
  if (out.ok === false) setStatus(refusalText(out), true);
  else setStatus(t('{relay} 를 끊었습니다. 이 플러그인이 다시 쓰려면 확인 창에서 다시 허락해야 합니다', { relay: r.title }));
  if (doc === documentId) refreshRelayBar();
}

/** 호출 기록의 결과 칸. */
function relayResultText(l) {
  const base = l.result === 'ok' ? t('성공') : l.result === 'cancelled' ? t('취소됨') : l.result === 'timeout' ? t('시간 초과') : t('오류 {error}', { error: l.error ?? '' });
  return l.sent === false ? t('{result} (보내지 않음)', { result: base }) : base;
}

/** 이 작업의 중개기 호출 기록(relay.md 7절). 크기와 sha256 만 있고 주고받은 내용은 없다. AI 에게는 보이지 않는다. */
async function openRelayLog() {
  const doc = documentId;
  if (!doc) return;
  const out = await api(`/api/documents/${encodeURIComponent(doc)}/relay-log`).catch((err) => ({ ok: false, summary: err.message }));
  if (out.ok === false) {
    setStatus(refusalText(out), true);
    return;
  }
  const short = (hash) => (hash ? h('span', { class: 'hash', title: hash }, hash.slice(0, 12)) : '');
  const lines = [...out.lines].reverse();
  const table = lines.length
    ? h(
        'table',
        { class: 'relay-log', 'data-relay-log-table': '' },
        h('thead', {}, h('tr', {}, ...[t('때'), t('화면'), tIn('relay', '플러그인'), t('연결 이름'), t('일'), t('방향'), t('가는 곳'), t('보낸 크기'), t('받은 크기'), t('요청 sha256'), t('응답 sha256'), t('결과')].map((x) => h('th', {}, x)))),
        h(
          'tbody',
          {},
          ...lines.map((l) =>
            h(
              'tr',
              {},
              h('td', {}, new Date(l.at).toLocaleString(dateLocale())),
              h('td', {}, l.instance),
              h('td', {}, `${l.plugin} ${l.pluginVersion}`),
              h('td', {}, l.connection),
              h('td', {}, l.action),
              h('td', {}, l.direction ? relayDirection(l.direction) : t('모름')),
              h('td', {}, l.destinations ? l.destinations.join(', ') : t('서버가 밝히지 않음')),
              h('td', {}, sizeText(l.sentBytes)),
              h('td', {}, sizeText(l.receivedBytes)),
              h('td', {}, short(l.requestSha256)),
              h('td', {}, short(l.responseSha256)),
              h('td', {}, relayResultText(l)),
            ),
          ),
        ),
      )
    : h('p', {}, t('아직 기록이 없습니다'));
  await confirmDialog(t('이 작업의 중개기 호출 기록'), [t('호출마다 한 줄입니다. 주고받은 내용은 남기지 않고 크기와 sha256 만 남깁니다. AI 에게는 보이지 않습니다')], { ok: t('닫기'), danger: false, wide: true, noCancel: true, extra: table });
}

// ---- 화면의 보기 상태(view state) ----
// 플러그인 화면은 allow-same-origin 이 없는 sandbox 라 localStorage 를 쓰지 못한다. 노드의 스티커 접기나 투명 배경처럼 작업 데이터가 아닌 보기의
// 고르기를 호스트가 이 브라우저의 localStorage 에 대신 둔다(readViewState, saveViewState, rawdev 2026-12-09). 열쇠는 호스트가 부른 화면의 플러그인
// id, 작업 id, 인스턴스 id 로 정하고 화면에게서 받지 않으므로, 화면은 자기 것만 읽고 쓴다. 코어에 보내지 않고 작업 데이터와 기록에도 넣지 않는다.
// 작업을 바꾸지 않으므로 커서와 상관없고 읽기만 하는 보기에서도 된다. 값은 JSON 글로 VIEW_STATE_MAX_BYTES 바이트까지다. 열쇠는 VIEW_STATE_KEEP
// 개까지 두고, 넘으면 가장 오래전에 쓴 것부터 버린다. 쓴 차례는 VIEW_STATE_ORDER 에 열쇠 목록으로 둔다(오래된 것이 앞)
const VIEW_STATE_PREFIX = 'aic.viewState/';
const VIEW_STATE_ORDER = 'aic.viewStateOrder';
const VIEW_STATE_MAX_BYTES = 16 * 1024;
const VIEW_STATE_KEEP = 200;
// 이름을 바꾼 플러그인의 옛 id(코어의 store.ts RENAMED_PLUGINS 와 같다). 바꾸기 앞에 쓰던 글이 옛 열쇠에 남아 있다
const VIEW_STATE_OLD_IDS = { 'aic.discussion': 'aic.chat-summary' };

/** 한 화면의 열쇠. screen 은 { plugin, doc, instance } 다. */
function viewStateKey(screen) {
  return VIEW_STATE_PREFIX + [screen.plugin, screen.doc, screen.instance].map((x) => encodeURIComponent(String(x))).join('/');
}

/** 이름을 바꾸기 앞의 열쇠. 바꾼 적이 없으면 null 이다. */
function oldViewStateKey(screen) {
  const old = Object.hasOwn(VIEW_STATE_OLD_IDS, screen.plugin) ? VIEW_STATE_OLD_IDS[screen.plugin] : null;
  return old && viewStateKey({ ...screen, plugin: old });
}

/** 주 화면의 iframe 이 올린 화면. 새 화면이 ready 를 보내기 전에는 앞 화면이 늦게 부른 것일 수 있어 null 이다. */
function mainViewScreen() {
  return frameReady && frameScreen ? frameScreen : null;
}

function routineScreen() {
  const current = mainViewScreen();
  return !!(localScreen() && current?.plugin === 'aic.agent' && documentId && current.instance === shownInstance);
}

/** 보기 칸의 iframe 이 올린 화면(보는 인스턴스). 보기가 닫혔으면 던진다. */
function viewPaneScreen() {
  const v = viewInstance?.kind === 'link' ? null : viewInstance;
  if (!v?.package || !v.doc) throw new Error(t('보기가 닫혔습니다'));
  return { plugin: v.package, doc: v.doc, instance: v.id };
}

const viewStateNotReady = () => ({ ok: false, error: 'INVALID_STATE', summary: t('화면을 여는 중이라 보기 상태를 읽거나 쓰지 않습니다') });

/** 보기 상태의 열쇠를 쓴 차례(오래된 것이 앞). 차례에 없는 열쇠(다른 창이 같은 때 쓴 것)는 가장 오래된 것으로 본다. 읽지 못하면 빈 목록이다. */
function viewStateOrder() {
  let order = [];
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_STATE_ORDER) ?? '[]');
    if (Array.isArray(v)) order = v.filter((x) => typeof x === 'string' && x.startsWith(VIEW_STATE_PREFIX));
  } catch {
    // 차례를 잃으면 있는 열쇠를 모두 오래된 것으로 본다
  }
  const present = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (typeof k === 'string' && k.startsWith(VIEW_STATE_PREFIX)) present.push(k);
    }
  } catch {
    return [];
  }
  const have = new Set(present);
  const listed = new Set(order);
  return [...present.filter((k) => !listed.has(k)), ...[...listed].filter((k) => have.has(k))];
}

/** 그 화면의 보기 상태. 둔 것이 없거나 이 브라우저가 읽게 하지 않으면 value 가 null 이다. */
function readViewStateOf(screen) {
  try {
    const old = oldViewStateKey(screen);
    const text = localStorage.getItem(viewStateKey(screen)) ?? (old && localStorage.getItem(old));
    return { ok: true, value: text === null ? null : JSON.parse(text) };
  } catch {
    return { ok: true, value: null };
  }
}

/**
 * 그 화면의 보기 상태를 쓴다. params 는 { value } 이고 value 가 null 이나 undefined 면 지운다. 모양이 틀렸거나 너무 크면 던진다. 이 브라우저가
 * 저장하지 않으면(꺼 두었거나 가득 참) 던지지 않고 saved: false 로 답하며, 그 화면의 옛 값도 지운다. 가득 차면 가장 오래전에 쓴 다른 화면의 것부터
 * 버리고 다시 쓴다.
 */
function saveViewStateOf(screen, params) {
  if (typeof params !== 'object' || params === null || Array.isArray(params) || !Object.prototype.hasOwnProperty.call(params, 'value')) {
    throw new Error(t('saveViewState 는 { value } 를 받습니다. value 가 null 이면 지웁니다'));
  }
  let text = null;
  if (params.value !== null && params.value !== undefined) {
    try {
      text = JSON.stringify(params.value);
    } catch {
      text = undefined;
    }
    if (typeof text !== 'string') throw new Error(t('value 는 JSON 으로 적을 수 있는 값이어야 합니다'));
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > VIEW_STATE_MAX_BYTES) throw new Error(t('보기 상태가 너무 큽니다(JSON 으로 {bytes}바이트). {max}바이트까지 저장합니다', { bytes, max: VIEW_STATE_MAX_BYTES }));
  }
  const key = viewStateKey(screen);
  const old = oldViewStateKey(screen);
  const order = viewStateOrder().filter((k) => k !== key && k !== old);
  let saved = true;
  try {
    // 새 값이나 지운 것이 옛 열쇠의 글에 가려지지 않게 한다
    if (old) localStorage.removeItem(old);
    if (text !== null) {
      order.push(key);
      while (order.length > VIEW_STATE_KEEP) localStorage.removeItem(order.shift());
      for (;;) {
        try {
          localStorage.setItem(key, text);
          break;
        } catch (err) {
          // 가득 찼으면 가장 오래전에 쓴 다른 화면의 것을 버리고 다시 쓴다. 버릴 것이 없으면 저장하지 못한 것이다
          if (order.length <= 1) throw err;
          localStorage.removeItem(order.shift());
        }
      }
    } else localStorage.removeItem(key);
  } catch {
    saved = false;
    if (order.at(-1) === key) order.pop();
    try {
      // 새 값을 두지 못했으면 옛 값으로 돌아가지 않게 지운다
      localStorage.removeItem(key);
    } catch {
      // 읽지도 못하는 저장소다
    }
  }
  try {
    if (order.length) localStorage.setItem(VIEW_STATE_ORDER, JSON.stringify(order));
    else localStorage.removeItem(VIEW_STATE_ORDER);
  } catch {
    // 차례를 쓰지 못하면 다음에 쓸 때 있는 열쇠를 다시 모은다
  }
  return { ok: true, saved };
}

/** 플러그인 화면의 링크 읽기(readLinks). record 는 글자일 때만 넘긴다. 코어의 답을 그대로 준다. */
async function readScreenLinks(doc, instance, params) {
  const q = new URLSearchParams({ instance });
  if (typeof params?.record === 'string' && params.record !== '') q.set('record', params.record);
  const out = await api(`/api/documents/${encodeURIComponent(doc)}/screen-links?${q}`);
  if (out.ok === false) throw new Error(refusalText(out));
  return out;
}

const METHODS = {
  async readConcept(params) {
    const doc = documentId;
    const inst = shownInstance;
    const gen = screenGen;
    const q = new URLSearchParams();
    if (typeof params?.target === 'string') q.set('scope', params.target);
    if (Array.isArray(params?.targets) && params.targets.every((x) => typeof x === 'string')) q.set('targets', params.targets.join(','));
    if (shownInstance) q.set('instance', shownInstance);
    const query = q.toString() ? `?${q}` : '';
    let out;
    try {
      out = await api(`/api/documents/${encodeURIComponent(documentId)}/concept${query}`);
    } catch (err) {
      conceptOk = false;
      endWait();
      refreshMemos();
      throw err;
    }
    if (out.ok === false) {
      // 플러그인을 불러오지 못해도 메모함은 열린다(029 4.1절)
      conceptOk = false;
      endWait();
      refreshMemos();
      throw new Error(refusalText(out));
    }
    // 읽는 사이 외부 연결 기본 화면으로 옮겼으면 그 화면의 기준과 메모함을 이 응답으로 바꾸지 않는다
    if (screenKind === 'link') return out;
    conceptOk = true;
    latestRev = out.base;
    // 옛 세대, 옛 인스턴스, 다른 작업의 늦은 응답에는 표를 붙이지 않는다. 그 응답을 그려도 그린 기준이 되지 못한다
    if (gen === screenGen && doc === documentId && inst === shownInstance) {
      const token = `${gen}.${(tokenSeq += 1)}`;
      renderTokens.set(token, out.base);
      out = { ...out, renderToken: token };
    }
    // 그린 기준을 알리지 않는 화면은 다시 읽기가 끝나면 기다림 창을 닫는다
    if (!frameRenders) drewUpTo(out.base);
    setStatus(statusNote ? t('{statusNote}. 기준 {base}', { statusNote, base: out.base }) : t('기준 {base}', { base: out.base }));
    // 띠의 [옮기기] 는 부딪힘이 다 풀려야 다시 누를 수 있다
    const conflicts = Array.isArray(out.conflicts) ? out.conflicts.length : 0;
    if (conflicts !== conceptConflicts) {
      conceptConflicts = conflicts;
      renderBand();
    }
    refreshMemos();
    return out;
  },
  /** 플러그인 화면이 스티커의 메모를 묻는다. ids 를 주지 않으면 메모함 전체다. */
  async readMemos(params) {
    const ids = Array.isArray(params?.ids) ? params.ids.filter((x) => typeof x === 'string') : null;
    const q = ids ? `?ids=${ids.map(encodeURIComponent).join(',')}` : '';
    return localMemos(await api(`/api/documents/${encodeURIComponent(documentId)}/memos${q}`));
  },
  async readChanges(params) {
    const since = typeof params?.since === 'string' ? `?since=${encodeURIComponent(params.since)}` : '';
    return localChanges(await api(`/api/documents/${encodeURIComponent(documentId)}/changes${since}`));
  },
  /**
   * 플러그인 화면이 지금 작업의 결과물을 읽는다(033 4.2절). 인자가 없으면 목록이고, { artifact } 를 주면 그 결과물을
   * 조작에 건네는 것과 같은 변환으로 나눈 구간(대응 순서)과 빠진 장면이다. 다른 작업의 결과물 id 는 코어가
   * TARGET_NOT_FOUND 로 돌려준다. 읽기만 한다.
   */
  async readArtifacts(params) {
    const doc = encodeURIComponent(documentId);
    if (params?.artifact === undefined) {
      const list = await api(`/api/documents/${doc}/artifacts`);
      return list.ok === false ? list : { ok: true, artifacts: list.artifacts };
    }
    if (typeof params.artifact !== 'string' || params.artifact === '') throw new Error(t('artifact 는 결과물 id 여야 합니다'));
    const out = await api(`/api/documents/${doc}/artifacts/${encodeURIComponent(params.artifact)}`);
    if (out.ok === false) return out;
    const { id, generation, instance, basis, unconfirmed, createdBy, createdAt, sections, missing } = out;
    return { ok: true, id, generation, instance, basis, unconfirmed, createdBy, createdAt, sections, missing };
  },
  // 사람이 화면에서 하는 일도 AI 와 같은 경로로 저장된다. 응답을 잃으면 같은 요청 id 로 한 번 더 보낸다.
  async applyOperation(req) {
    if (typeof req?.base !== 'string' || !isSteps(req.steps)) throw new Error(t('조작의 모양이 맞지 않습니다'));
    // 결과물을 건네는 칸은 모양만 보고 그대로 넘긴다. 빈 keys 나 반복된 키, 그 작업의 결과물인지는 코어가 AI 의 요청과 같게 본다(033 4.2절).
    if (req.artifact !== undefined && !isArtifactField(req.artifact)) throw new Error(t('결과물 칸(artifact)의 모양이 맞지 않습니다. { id, keys } 로 보냅니다'));
    // 화면이 그리는 인스턴스로 보낸다. 그 사이 옮겼으면 코어가 기준을 보고 거절한다(032 3.3절).
    const body = JSON.stringify({
      requestId: newRequestId(),
      base: req.base,
      ...(shownInstance ? { instance: shownInstance } : {}),
      steps: req.steps,
      ...(Array.isArray(req.resolves) ? { resolves: req.resolves } : {}),
      ...(req.take === 'mine' || req.take === 'theirs' ? { take: req.take } : {}),
      ...(req.artifact !== undefined ? { artifact: req.artifact } : {}),
      // 중개기에서 받은 데이터로 만든 조작이라는 화면의 표시(relay.md 8.2절). 값은 manifest 의 중개기 항목 name 이고 코어가 본다
      ...(typeof req.relay === 'string' && req.relay !== '' ? { relay: req.relay } : {}),
    });
    const path = `/api/documents/${encodeURIComponent(documentId)}/operations`;
    startWait();
    let out;
    try {
      try {
        out = await api(path, { method: 'POST', body });
      } catch (err) {
        if (!(err instanceof TypeError)) throw err;
        out = await api(path, { method: 'POST', body });
      }
    } catch (err) {
      endWait();
      throw err;
    }
    // 바뀐 것이 없거나 거절이면 다시 그릴 것을 기다리지 않는다
    if (out?.ok && typeof out.revision === 'string') endWaitAfterDraw(out.revision);
    else endWait();
    // 플러그인 화면은 summary 를 그대로 보인다. 사람이 무엇을 할지 알 수 있게 화면의 언어로 바꾼다(rawdev 2026-12-13)
    // 커서 때문에 저장되지 않은 것도 같다. AI 가 커서를 가져가도 쓰던 글이 화면에 남아 사람이 저장을 누를 수 있다(2026-12-23)
    return out?.ok === false && ['linked_from', 'cursor_with_ai', 'cursor_with_other_person', 'cursor_request_declined'].includes(out.reason) ? { ...out, summary: refusalText(out) } : out;
  },
  /**
   * 플러그인 화면 안에서 누른 Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y(032 42.5절 2번). 호스트의 버튼과 같이 지금 화면의 사람의 마지막 변경을 되돌리거나
   * 다시 한다. 답은 코어의 응답이고, 거절이면 그 까닭을 상태 줄에도 보인다. 보내는 중이면 null 이다.
   */
  undo() {
    return runUndo('undo');
  },
  redo() {
    return runUndo('redo');
  },
  /**
   * 화면이 쓸 수 있는 것. 개념 화면 선택(conceptSelection)과 출력 형식(output)은 코어가 그 작업과 인스턴스로 정한다(032 30절).
   * 선택은 그린 기준을 알리는 화면에서만 받는다. 선택의 기준이 그 화면이 그린 것인지 호스트가 보기 때문이다.
   */
  async capabilities() {
    if (!documentId) return api('/api/capabilities');
    const q = new URLSearchParams({ document: documentId, ...(shownInstance ? { instance: shownInstance } : {}) });
    const { files, ...caps } = await api(`/api/capabilities?${q}`);
    // 커서가 AI 나 다른 사람에게 있는 동안 주 화면은 보조 보기처럼 읽기만 한다. 고치는 도구가 숨고, 고르기와 선택 보내기도 하지 않는다
    frameEdit = !othersHoldCursor();
    return {
      ...caps,
      ...(frameEdit ? {} : { edit: false }),
      conceptSelection: Boolean(caps.conceptSelection) && frameRenders && frameEdit,
      conceptPick: Boolean(caps.conceptPick) && frameRenders && frameEdit,
      // 작업의 파일. readFile 은 커서가 AI 에게 있어도 된다(그림이 사라지지 않게). 더하기(pickFile, addFile)는 edit 가 false 가 아닐 때만이다. 옛 코어에는
      // 없다. addFile 은 이 호스트가 그 부름을 안다는 표시다. 플러그인이 옛 호스트(답하지 않는다)와 가려 쓴다. 보기 화면은 더하지 않으므로 싣지 않는다.
      // download 는 downloadFile 을 안다는 표시다. 내려받기는 작업을 바꾸지 않으므로 readFile 처럼 늘 싣는다
      ...(files ? { files: { maxBytes: files.maxBytes, largeBytes: files.largeBytes, addFile: true, download: true, capture: true } } : {}),
      // 플러그인 화면에서 외부 연결 시작(032 44절). 연결과 설정 고르기, 로그아웃(032 46.5절)은 커서와 상관없는 사람의 일이라 AI 가 커서를 쥐어도 싣는다
      external: { connect: true, disconnect: true },
      // 중개기(relay.md 5절 2번). 주 화면만 부른다. 이 호스트가 relayCall 을 안다는 표시이기도 하다
      relay: true,
      // 보기 상태(readViewState, saveViewState). 작업을 바꾸지 않으므로 커서와 상관없이 싣는다. 이 호스트가 두 부름을 안다는 표시다
      viewState: true,
      // 링크(readLinks, rawdev 2026-12-11). 읽기만 하므로 커서와 상관없이 싣는다. 이 호스트가 그 부름을 안다는 표시다. 옛 호스트는 답하지 않는다
      links: true,
      // 여러 AI 의 토론을 준비하는 AIC 의 창(openDiscussion, turn-taking.md 6절). 이 컴퓨터의 사람이 고칠 수 있는 화면에서만 연다
      discussion: localScreen() && frameEdit && caps.edit !== false,
      routineRoles: routineScreen() && frameEdit && caps.edit !== false,
      routineRuns: routineScreen() && caps.edit !== false,
    };
  },
  /**
   * 여러 AI 의 토론을 준비하는 AIC 의 창을 연다(turn-taking.md 6절). { topic } 은 창에 채워 둘 주제이고 사람이 고친다. 창을 열었다는 것만 바로 답한다.
   * 대화의 목록과 고른 것, 시작했는지는 플러그인에 알리지 않고, 시작은 사람이 그 창에서만 한다.
   */
  openDiscussion(params) {
    return openDiscussionFor(params);
  },
  // 실제 대화 목록, 연결 문구, 폴더, 허락은 플러그인에 전하지 않는다.
  routineRoleStates(params) {
    return routineRoleStates(params);
  },
  openRoutineRole(params) {
    return openRoutineDialog(params);
  },
  routineRunState(params) {
    if (!routineScreen() || typeof params?.record !== 'string') return { ok: false };
    const q = new URLSearchParams();
    if (typeof params.since === 'string') q.set('since', params.since);
    if (typeof params.past === 'string') q.set('past', params.past);
    if (typeof params.step === 'string' && Number.isSafeInteger(params.lap)) {
      q.set('step', params.step);
      q.set('lap', params.lap);
    }
    return api(routineRunPath(params.record) + '&' + q, { waitNote: false });
  },
  openRoutineRun(params) {
    return openRoutineRun(params);
  },
  /**
   * 플러그인 화면이 자기 record 안에 보이는 링크(rawdev 2026-12-11). { record } 를 주지 않으면 이 화면의 record 에서 나가는 링크 모두(대상 수만),
   * 주면 그 record 의 링크와 대상의 글이다. 링크는 AI 가 만들고 화면은 읽기만 한다.
   */
  readLinks(params) {
    // 아직 인스턴스를 모르면 링크가 없는 것으로 답한다. 인스턴스를 알게 되면 화면이 change 를 받아 다시 읽는다
    if (!shownInstance) return { ok: true, base: latestRev, instance: null, record: null, links: [], total: 0 };
    return readScreenLinks(documentId, shownInstance, params);
  },
  /** 중개기 호출(relay.md 5절 2번). { name, action, input } 이다. 확인 창은 호스트가 띄우고, 답은 이 화면에만 간다. */
  relayCall(params) {
    return relayCallFor(documentId, shownInstance, params);
  },
  /** 외부 연결의 지금 상태(032 44.3절 2번). { name } 이다. 바깥을 부르지 않고, 승인 주소와 연결 주소는 싣지 않는다. */
  externalState(params) {
    return externalStateFor(documentId, shownInstance, params);
  },
  /** 외부 연결 시작(032 44.3절 1번). { name } 이다. 확인 창과 로그인 창은 호스트가 연다. */
  connectExternal(params) {
    return connectExternalFor(documentId, shownInstance, params);
  },
  /** 사람이 고르는 설정을 호스트의 목록 창에서 고른다(032 44.3절 3번). { name, field } 이다. */
  chooseExternalOption(params) {
    return chooseExternalFor(documentId, shownInstance, params);
  },
  /** 이 작업의 저장소에서 그 연결의 로그아웃(032 46.5절). { name } 이다. 호스트의 확인 창에서 사람이 누를 때만 지운다. */
  disconnectExternal(params) {
    return disconnectExternalFor(documentId, shownInstance, params);
  },
  /**
   * 작업의 파일을 하나 더한다(rawdev 2026-11-25 "2번으로 하자"). 파일 고르는 창은 호스트가 열고 올리기도 호스트가 한다. 플러그인 화면은 바이트를
   * 만지지 않고 파일 id 와 사실만 받는다. accept 는 고르는 창의 거름(종류 image, text, other 나 media type)일 뿐이고 코어는 사람이 고른 것을 무엇이든
   * 받는다. 큰 파일이면 올리기 전에 사람에게 한 번 묻는다.
   */
  async pickFile(params) {
    const doc = documentId;
    if (!doc) throw new Error(t('작업이 열려 있지 않습니다'));
    if (othersHoldCursor()) throw new Error(heldElsewhereText());
    // 고르는 동안 화면이 바뀌어도 처음의 화면의 파일로 더한다
    const inst = shownInstance;
    const limits = await addableFileLimits(doc);
    const capture = params?.capture === 'environment' || params?.capture === 'user' ? params.capture : null;
    const file = await chooseFile(acceptOf(params?.accept), capture);
    if (!file) return { ok: false, cancelled: true };
    return uploadWorkFile(doc, file, file.name, limits, inst);
  },
  /**
   * 플러그인 화면이 이미 가진 바이트(끌어다 놓기나 붙여 넣기로 받은 File, 그 화면이 만든 Blob)를 작업의 파일로 더한다(rawdev 2026-11-29, aic.png
   * 가 그림을 base64 record 대신 작업의 파일로 받기로 함). pickFile 은 고르는 창만 열어서 이런 바이트를 올릴 수 없었다. data 는 Blob(File 포함),
   * ArrayBuffer, ArrayBuffer view(Uint8Array 등)만 받는다. 틀에서 온 메시지는 이 창의 것으로 복사되어 오므로 instanceof 로 가린다. name 은
   * params.name, 없으면 File 의 이름, 없으면 file 이다. 검사와 답은 pickFile 과 같다(고르는 창만 열지 않는다).
   */
  async addFile(params) {
    const doc = documentId;
    if (!doc) throw new Error(t('작업이 열려 있지 않습니다'));
    if (othersHoldCursor()) throw new Error(heldElsewhereText());
    const data = params?.data;
    let blob;
    if (data instanceof Blob) blob = data;
    else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) blob = new Blob([data]);
    else throw new Error(t('data 는 Blob, File, ArrayBuffer, Uint8Array 같은 바이트여야 합니다'));
    const name = typeof params.name === 'string' && params.name ? params.name : data instanceof File && data.name ? data.name : 'file';
    const inst = shownInstance;
    const limits = await addableFileLimits(doc);
    return uploadWorkFile(doc, blob, name, limits, inst);
  },
  /**
   * 작업의 파일 하나를 화면에 보일 모양으로 읽는다(rawdev 2026-11-25). 그림은 줄인 그림(없으면 크지 않은 원본)의 data: 주소, 글은 줄인 글(text)과
   * 카드, 그 밖의 파일은 카드다. 보일 그림이 없는 그림도 카드다. width, height 는 늘 원본의 크기라 화면은 원본 크기로 놓고 줄인 그림을 늘린다.
   * original 이면 크지 않은 파일(largeBytes 이하)의 원본 data: 주소다. 큰 파일의 원본은 화면에 싣지 않는다. 작업 폴더의 파일(location folder)은
   * 크기와 상관없이 원본을 Blob(blob)으로 준다(work-folder.md 9절 1번). 화면은 URL.createObjectURL 로 <video>, <audio> 에 건다(media-src blob:).
   * 옛 화면이 쓰던 dataUrl 도 크지 않은 파일에는 함께 준다. 폴더의 파일이 기록과 어긋났으면 거절하고 위쪽 띠가 알린다.
   * DB 의 크지 않은 글 파일(kind text)의 원본에는 dataUrl 과 함께 원본의 글(text)도 준다. 화면이 base64 를 풀지 않고 바로 쓴다
   * (draft_3d_shape_files.md 6.1절 3번, 10절 7번. 플러그인이 만든 JSON 파일이 이것으로 읽힌다).
   */
  async readFile(params) {
    const doc = documentId;
    const id = params?.file;
    if (typeof id !== 'string' || !/^file-[1-9][0-9]*$/.test(id)) throw new Error(t('file 은 작업의 파일 id(file-3 같은 것)여야 합니다'));
    const original = params.original === true;
    let facts = (await workFiles(doc)).find((f) => f.id === id);
    // 기억한 목록에 없으면 한 번만 다시 읽는다. 플러그인이 plan 으로 만든 파일은 file 알림 바로 뒤에 화면이 읽으므로, 알림보다 먼저 시작한
    // 목록 읽기가 옛 목록을 남겼을 수 있다
    if (!facts) {
      forgetFiles();
      facts = (await workFiles(doc)).find((f) => f.id === id);
    }
    if (!facts) return { ok: false, error: 'TARGET_NOT_FOUND', summary: t('파일 {file} 이 이 작업에 없습니다', { file: id }) };
    const base = {
      ok: true,
      kind: facts.kind,
      mediaType: facts.mediaType,
      bytes: facts.bytes,
      fileName: facts.fileName,
      large: facts.large,
      originalRemoved: !facts.original,
      ...(facts.width ? { width: facts.width, height: facts.height } : {}),
      reduced: facts.reduced,
      location: facts.location ?? 'db',
      ...(facts.path ? { path: facts.path } : {}),
    };
    const cacheKey = `${doc}\u0000${id}\u0000${original ? 'original' : 'shown'}`;
    const cached = fileReads.get(cacheKey);
    if (cached) return { ...base, ...cached };
    let shown;
    if (original && facts.location === 'folder') {
      // 작업 폴더의 원본. 코어가 폴더와 견준 뒤 흘려 준다. 어긋났으면 JSON 으로 거절하고 위쪽 띠를 다시 읽는다
      const res = await fileFetch(doc, id, '');
      if (!res.ok || (res.headers.get('content-type') ?? '').includes('json')) {
        const out = await res.json().catch(() => null);
        refreshFolderBand();
        return { ok: false, error: out?.error ?? 'TARGET_NOT_FOUND', ...(out?.reason ? { reason: out.reason } : {}), summary: out ? refusalText(out) : t('{fileName} 의 원본이 없습니다', { fileName: facts.fileName }) };
      }
      const blob = await res.blob();
      // 크지 않은 파일(large 가 아님)에는 옛 화면이 쓰던 dataUrl 도 준다
      shown = { blob, ...(facts.large ? {} : { dataUrl: await dataUrlOf(blob) }) };
      // 큰 Blob 은 기억하지 않는다. 다시 읽으면 코어가 폴더에서 다시 흘려 준다
      if (facts.large) return { ...base, ...shown };
    } else if (original) {
      if (facts.large) return { ok: false, error: 'RESOURCE_LIMIT', summary: t('{fileName} 은 큰 파일({size})이라 화면에서 원본을 읽지 않습니다. 줄인 모양을 씁니다', { fileName: facts.fileName, size: sizeText(facts.bytes) }) };
      const res = await fileFetch(doc, id, '');
      if (!res.ok || !facts.original) return { ok: false, error: 'TARGET_NOT_FOUND', summary: t('{fileName} 의 원본이 없습니다', { fileName: facts.fileName }) };
      const blob = await res.blob();
      shown = { dataUrl: await dataUrlOf(blob), ...(facts.kind === 'text' ? { text: originalText(await blob.arrayBuffer(), facts.encoding) } : {}) };
    } else {
      const res = facts.kind === 'other' ? null : await fileFetch(doc, id, '?reduced=1');
      const card = facts.kind === 'image' && res?.ok ? null : await fileCard(doc, id);
      if (facts.kind === 'image') shown = res?.ok ? { dataUrl: await dataUrlOf(await res.blob()) } : { card };
      else if (facts.kind === 'text') shown = { ...(res?.ok ? { text: await res.text() } : {}), card };
      else shown = { card };
    }
    rememberFileRead(cacheKey, shown);
    return { ...base, ...shown };
  },
  /**
   * 작업의 파일 하나를 원본 그대로 사람에게 내려받게 한다(rawdev 2026-12-01 "모든 파일에 대해"). { file, fileName? } 이다. 읽기처럼 커서가 AI 에게
   * 있어도 된다. 이 화면의 record 가 가리키는 파일인지는 코어가 이 화면의 인스턴스로 본다.
   */
  downloadFile(params) {
    return downloadWorkFile(documentId, shownInstance, params);
  },
  /**
   * 화면에서 지금 고른 것을 알린다(032 30절 11번). 모양은 shareSelection 의 { base, payload, records } 이고 null 이면 지운다. 코어는
   * 메모리에만 두고 선택 id 를 만들지 않으며 AI 를 깨우지 않는다. AI 는 read_selection 에서 "화면에서 지금 고른 것(보내지 않음)" 으로
   * 읽는다. 화면이 바뀌거나 창을 닫으면 호스트가 지운다.
   */
  async setPick(params) {
    const doc = documentId;
    const inst = shownInstance;
    if (!doc) throw new Error(t('작업이 열려 있지 않습니다'));
    const where = { kind: 'concept', ...(inst ? { instance: inst } : {}) };
    if (params === null || params === undefined) {
      screenPickAt = null;
      showRecordLinks([]);
      return postPick(doc, { ...where, pick: null });
    }
    if (typeof params.base !== 'string' || !renderedRevs.has(params.base)) throw new Error(t('고른 것의 기준이 이 화면이 그렸다고 알린 revision 이 아닙니다. 다시 그린 뒤 고릅니다'));
    if (!Array.isArray(params.records)) throw new Error(t('records 는 record id 목록이어야 합니다'));
    // 답을 기다리는 사이 화면이 바뀌어도 지울 수 있게 보내기 전에 적어 둔다
    screenPickAt = { doc, instance: inst };
    showRecordLinks(params.records);
    return postPick(doc, { ...where, pick: { base: params.base, payload: params.payload, records: params.records } });
  },
  /** 화면에서 가리킨 곳과 사람의 말을 AI 와 나눈다(032 30절 1번). base 는 이 화면이 그렸다고 알린 기준이어야 한다. */
  async shareSelection(params) {
    if (typeof params?.base !== 'string' || !renderedRevs.has(params.base)) throw new Error(t('선택의 기준이 이 화면이 그렸다고 알린 revision 이 아닙니다. 다시 그린 뒤 가리킵니다'));
    if (!Array.isArray(params.records)) throw new Error(t('records 는 record id 목록이어야 합니다'));
    const body = JSON.stringify({
      ...(shownInstance ? { instance: shownInstance } : {}),
      base: params.base,
      role: params.role,
      ...(typeof params.said === 'string' ? { said: params.said } : {}),
      payload: params.payload,
      records: params.records,
    });
    const doc = documentId;
    const { receiver, ...out } = await api(`/api/documents/${encodeURIComponent(doc)}/concept-selections`, { method: 'POST', body });
    // 보낸 선택이 이 화면에서 고르기만 한 것을 대신한다. 코어가 지웠다
    if (out.ok) {
      screenPickAt = null;
      // 이 컴퓨터의 사람이면 누가 받는지가 답에 온다(chat-receiver.md 5절). 대화의 이름이 든 것이라 플러그인 화면에는 넘기지 않는다
      const said = receiver ? takeSent(doc, receiver) : null;
      // 누가 받는지 모르면(원격 화면, 옛 코어) 전부터 쓰던 글이다. AI 는 bridge 나 aic watch 가 깨워야 깨어난다. 깨우지 못하면 아무 반응이 없으므로 무엇을 할지 알린다(rawdev 2026-11-29). 흐린 글로는
      // 지나치기 쉬워 눈에 띄는 안내로 보인다(rawdev 2026-12-04)
      setStatus(said?.text ?? t('선택 {selection} 을 AI 에게 보냈습니다. 반응이 없으면 대화창에서 "화면에서 보낸 것 읽어 줘" 라고 말하세요', { selection: out.selection }), false, true, said?.action ?? null, true);
    }
    return out;
  },
  /** 수정된 revision 을 그린 뒤 다시 잰 값(032 30절 2번). payload.rev 는 이 화면이 그렸다고 알린 revision 이어야 한다. */
  async reportMeasurement(params) {
    if (typeof params?.selection !== 'string') throw new Error(t('selection 은 선택 id 여야 합니다'));
    if (typeof params.payload?.rev !== 'string' || !renderedRevs.has(params.payload.rev)) throw new Error(t('다시 잰 값의 rev 가 이 화면이 그렸다고 알린 revision 이 아닙니다'));
    return api(`/api/documents/${encodeURIComponent(documentId)}/concept-selections/${encodeURIComponent(params.selection)}/measurement`, { method: 'POST', body: JSON.stringify({ payload: params.payload }) });
  },
  /**
   * 플러그인 출력을 파일로 보관하고 사람에게 준다(032 30절 3번). 플러그인 화면은 sandbox 라 스스로 내려받지 못한다. 결과물 탭의 파일 목록에도
   * 남는다. view 를 주면 그 보기로 저장한다(capabilities 의 outputView). 작업 폴더를 쓰는 코어면 브라우저로 내려받지 않고 작업 폴더 안의 이 화면의
   * 폴더(aic-screens/<플러그인 id>/<인스턴스 id>)에 쓴다(work-folder.md 12절 31번, 33번). 폴더가 없으면 저장하기 전에 먼저 정하게 하고, 창을 닫으면
   * 아무것도 저장하지 않고 { ok: false, cancelled: true } 다. 답의 savedTo 는 'folder' 나 'download' 이고, path 는 폴더 안의 상대 경로다. 폴더를 쓰지
   * 않는 코어는 지금처럼 이 창에서 내려받는다.
   */
  async saveOutput(params) {
    if (typeof params?.base !== 'string' || !renderedRevs.has(params.base)) throw new Error(t('저장의 기준이 이 화면이 그렸다고 알린 revision 이 아닙니다. 다시 그린 뒤 저장합니다'));
    // 폴더를 고르는 동안 화면이 바뀌어도 처음의 작업과 화면에 저장한다
    const doc = documentId;
    const inst = shownInstance;
    // png 의 크기는 scale(배율 1, 2, 4, 8)이나 size(가장 긴 변의 픽셀 수) 하나다. 값은 코어가 본다(032 30절 10번)
    const body = JSON.stringify({
      ...(inst ? { instance: inst } : {}),
      base: params.base,
      format: params.format,
      ...(params.scale !== undefined ? { scale: params.scale } : {}),
      ...(params.size !== undefined ? { size: params.size } : {}),
      // 보기 조건(032 39절). 모양과 칸 이름은 코어가 read_image 와 같이 본다
      ...(params.view !== undefined ? { view: params.view } : {}),
    });
    let target;
    try {
      target = await saveTarget(doc);
    } catch (e) {
      setStatus(e.message, true);
      return { ok: false, error: 'PLUGIN_FAILURE', summary: e.message };
    }
    if (target === 'cancelled' || target === 'refused') return notSaved(target);
    const out = await api(`/api/documents/${encodeURIComponent(doc)}/outputs`, { method: 'POST', body });
    if (!out?.ok) return out;
    refreshOutputs();
    const answer = { ok: true, output: out.output, artifact: out.artifact, fileName: out.fileName, ...(out.width ? { width: out.width, height: out.height } : {}) };
    if (target === 'folder') {
      const saved = await copyOutputToFolder(doc, out.output);
      if (saved?.ok === false) {
        setStatus(t('{fileName} 은 저장했으나 작업 폴더에 쓰지 못했습니다({message}). 결과물 탭에서 다시 폴더에 저장합니다', { fileName: out.fileName, message: refusalText(saved) ?? saved.summary ?? '' }), true);
        return answer;
      }
      folderSavedStatus(doc, saved.fileName, saved, true, inst);
      refreshOutputs();
      return { ...answer, fileName: saved.fileName, path: saved.path, savedTo: 'folder' };
    }
    try {
      const reduced = await downloadOutput(out.output, out.fileName);
      setStatus(t('{fileName} 을 저장하고 내려받았습니다', { fileName: out.fileName }) + reducedNote(reduced));
    } catch (err) {
      setStatus(t('{fileName} 은 저장했으나 내려받지 못했습니다({message}). 결과물 탭에서 다시 받습니다', { fileName: out.fileName, message: err.message }), true);
    }
    return { ...answer, savedTo: 'download' };
  },
  /** 이 화면의 보기 상태를 읽는다(위의 화면의 보기 상태). 답은 { ok: true, value } 이고 둔 것이 없으면 value 가 null 이다. */
  readViewState() {
    const screen = mainViewScreen();
    return screen ? readViewStateOf(screen) : viewStateNotReady();
  },
  /**
   * 이 화면의 보기 상태(접은 것처럼 작업 데이터가 아닌 고르기)를 이 브라우저에 둔다. { value } 이고 value 가 null 이면 지운다. 답은
   * { ok: true, saved } 다. 코어에 보내지 않으므로 커서가 AI 에게 있어도 된다.
   */
  saveViewState(params) {
    const screen = mainViewScreen();
    return screen ? saveViewStateOf(screen, params) : viewStateNotReady();
  },
};

function validMessage(d) {
  if (typeof d !== 'object' || d === null || d.aic !== 1) return false;
  if (d.event === 'ready') return true;
  if (d.event === 'rendered') return typeof d.token === 'string';
  if (d.event === 'show-clear') return typeof d.id === 'string';
  return typeof d.id === 'number' && typeof d.method === 'string' && Object.prototype.hasOwnProperty.call(METHODS, d.method);
}

window.addEventListener('message', async (e) => {
  if (e.source !== frame.contentWindow || !validMessage(e.data)) return;
  if (e.data.event === 'ready') {
    frameReady = true;
    // 새로 올린 화면이다. 그린 기준 알림을 보내는지는 화면이 밝힌다(032 10.3절).
    pluginRenders = e.data.rendered === true;
    // AI 가 보인 곳을 받는 화면인지도 화면이 밝힌다(draft_ai_show_on_screen.md 5절 3번)
    mainShowOk = readySupportsShow(e.data);
    // 기본 화면이 주 화면인 동안에는 숨긴 플러그인 화면이 세대와 그린 기준을 바꾸지 않는다
    if (screenKind === 'link') return;
    frameRenders = pluginRenders;
    newScreenGeneration();
    if (documentId) post({ event: 'change', rev: latestRev });
    // 다시 올린 화면은 칠한 것을 잃었다. 띠가 남아 있으면 다시 넘긴다
    resendShow('main');
    return;
  }
  // 화면이 AI 가 보인 것을 스스로 지웠다(사람이 화면의 다른 곳을 누름). 그 것이면 띠도 닫는다
  if (e.data.event === 'show-clear') {
    closeAiShow(e.data.id, 'main');
    return;
  }
  if (e.data.event === 'rendered') {
    // 지금 세대에서 내준 표만 받는다. 그린 기준은 뒤로 가지 않는다
    const base = renderTokens.get(e.data.token);
    if (frameRenders && base && (!drawnRev || seqOf(base) > seqOf(drawnRev))) drawnRev = base;
    if (frameRenders && base) renderedRevs.add(base);
    if (frameRenders) drewUpTo(base);
    return;
  }
  const { id, method, params } = e.data;
  // 숨긴 플러그인 화면은 지금 주 화면이 아니다. 부름에는 거절로 답해 그 화면이 기다리지 않게 한다
  if (screenKind === 'link') {
    post({ id, error: t('이 화면은 지금 주 화면이 아닙니다') });
    return;
  }
  // 답을 기다리는 사이에 다른 화면을 올렸으면 답하지 않는다. 화면마다 부름의 번호가 1부터라 새 화면이 남의 답을 받는다
  const asked = frame;
  let reply;
  try {
    reply = { id, result: await METHODS[method](params) };
  } catch (err) {
    setStatus(err.message, true);
    reply = { id, error: err.message };
  }
  if (frame === asked) post(reply);
});

// EventSource 는 머리글을 붙이지 못한다. 접속 구분자가 주소에 남지 않도록 웹소켓의 첫 글이나 fetch 의 머리글로 보낸다.

// 웹소켓을 전하지 않고 답도 하지 않는 중간 서버가 있으면 이만큼 기다린 뒤 fetch 로 연다. 플러그인 호출이 코어를 막는 시간(요청 하나에 20초 가까이)보다 길어야
// 한다. 짧으면 막힌 동안 여러 탭이 fetch 로 옮겨 가 연결 여섯 개를 다시 다 쓴다
const SOCKET_WAIT_MS = 35000;
let socketsWork = false; // 이 화면에서 웹소켓으로 답을 받은 적이 있다. 그 뒤로 열리지 않는 것은 코어가 꺼진 것이라 fetch 로 옮기지 않고 다시 잇는다

/**
 * 알림 연결을 연다. 웹소켓으로 열고, 열리지 않으면 fetch 로 연다. 브라우저는 한 주소에 HTTP 연결을 여섯 개까지만 여는데 화면 하나가 알림 연결 둘을 계속 쥐어,
 * fetch 로만 이으면 AIC 탭 넷째부터 어떤 요청도 답을 받지 못한다. 웹소켓은 그 한도에 들지 않는다(코어의 socket-events.ts). screen 은 화면 파일의
 * 지문이고, read 는 다음 글을 주며 연결이 끝나면 null 을 주고 끊기면 fetch 의 것처럼 오류를 낸다.
 */
async function openEvents(path, signal) {
  const opened = await openEventSocket(path, signal);
  if (opened) return opened;
  if (socketsWork) throw new Error('the event socket did not open');
  const res = await fetch(path, { headers: { authorization: `Bearer ${key}` }, signal });
  if (!res.ok) throw new Error(String(res.status));
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  return {
    screen: res.headers.get('x-aic-screen'),
    read: async () => {
      const { done, value } = await reader.read();
      return done ? null : dec.decode(value, { stream: true });
    },
  };
}

/** 웹소켓으로 연 알림 연결. 열리지 않으면 null, 코어가 거절하면 fetch 처럼 오류다. */
function openEventSocket(path, signal) {
  return new Promise((resolve, reject) => {
    let ws;
    try {
      ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/events/socket`);
    } catch {
      return resolve(null);
    }
    const texts = [];
    let next = null; // 다음 글을 기다리는 read 의 [resolve, reject]
    let cut = null; // 코어가 닫지 않았는데 끊겼을 때의 오류
    let first = true;
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      clearTimeout(waiting);
      signal.removeEventListener('abort', stop);
      resolve(null);
      if (cut) next?.[1](cut);
      else next?.[0](null);
    };
    const waiting = setTimeout(() => {
      end();
      ws.close();
    }, SOCKET_WAIT_MS);
    const stop = () => {
      reject(new DOMException('aborted', 'AbortError'));
      ws.close();
      end();
    };
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop);
    ws.onopen = () => ws.send(JSON.stringify({ key, path }));
    ws.onclose = (e) => {
      if (!e.wasClean) cut = new Error('the event socket was cut');
      end();
    };
    ws.onmessage = (e) => {
      if (over) return;
      if (first) {
        first = false;
        clearTimeout(waiting);
        const { status, screen } = JSON.parse(e.data);
        if (status !== 200) return reject(new Error(String(status)));
        socketsWork = true;
        const read = (give, fail) => {
          if (texts.length) give(texts.shift());
          else if (cut) fail(cut);
          else if (over) give(null);
          else next = [give, fail];
        };
        return resolve({ screen: screen ?? null, read: () => new Promise(read) });
      }
      if (!next) return texts.push(e.data);
      const [give] = next;
      next = null;
      give(e.data);
    };
  });
}

async function listen(doc) {
  stream?.abort();
  const ctl = new AbortController();
  stream = ctl;
  let delay = 500;
  while (!ctl.signal.aborted) {
    try {
      const events = await openEvents(`/api/documents/${encodeURIComponent(doc)}/events`, ctl.signal);
      delay = 500;
      // 끊긴 뒤에는 놓친 알림이 있을 수 있으니 전체를 다시 읽는다. revision 이 늘지 않은 결과물과 선택, 옮기기 제안, 외부 연결의 상태도 다시 읽는다.
      post({ event: 'change', rev: latestRev });
      postView({ event: 'change', rev: latestRev });
      post({ event: 'external' });
      postView({ event: 'external' });
      refreshArtifacts();
      refreshOutputs();
      refreshInstances();
      refreshLinkViews();
      refreshActivity();
      refreshFileBand();
      refreshUndo();
      // 끊기기 전에 보낸 요청은 답이 오지 않을 수 있어 기다리지 않는다
      refreshRelayBar(true);
      refreshTurns(true);
      refreshQuestions(true);
      refreshReceiver(true);
      // 끊긴 사이에 AI 가 보인 곳이 있으면 띠로 보인다(2분 안의 것)
      refreshShowings();
      // 끊긴 사이 놓친 호출의 끝이 있을 수 있으니 외부 연결 표시는 비우고 다시 읽는다
      refreshLinkLights(true);
      let buf = '';
      for (;;) {
        const more = await events.read();
        if (more === null) break;
        buf += more;
        let cut;
        while ((cut = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, cut);
          const kind = /^event: (\S+)/m.exec(block)?.[1];
          const m = /^data: (\S+)/m.exec(block);
          buf = buf.slice(cut + 2);
          // 종류를 단 알림은 revision 이 아니다(030 7.3절, 032 10.3절)
          if (kind === 'artifact') refreshArtifacts(true);
          else if (kind === 'selection') loadArtifact();
          else if (kind === 'switch') refreshInstances();
          // 커서를 쥔 쪽이나 쥔 쪽에게 온 요청이 바뀌었다(032 33절, 47절). 띠와 기다림 상자가 인스턴스 읽기의 cursor 칸으로 그린다.
          // 붙어 있는 참여자가 바뀌어도(presence) 같은 읽기의 presence 칸으로 위쪽 줄의 표시를 다시 그린다
          else if (kind === 'cursor' || kind === 'presence') refreshInstances();
          // 플러그인 출력 파일이 더해졌다(032 30절)
          else if (kind === 'output') refreshOutputs();
          // 외부 연결 기록이 더해졌다(실행 기록, 관찰, 보고, 처리). revision 이 아니므로 기본 화면과 보기, 결과물 탭의 표현만 다시 읽는다.
          // 승인, 설명 읽기, 사람이 고르는 설정의 변화도 이것이라 플러그인 화면에 external 을 알린다. 화면은 externalState 를 다시 읽는다(032 44.4절)
          else if (kind === 'link') {
            refreshLinkViews();
            post({ event: 'external' });
            postView({ event: 'external' });
            // 외부 연결 인스턴스가 더해졌을 수 있다. 위쪽 줄의 표시가 누르면 열 화면을 다시 읽는다
            refreshLinkLights();
          }
          // 외부 연결이 바깥과 주고받는 호출이 시작하거나 끝났다(external-links.md 11절 6번). 몸은 한 줄의 JSON 이다
          else if (kind === 'link-activity') onLinkActivity(/^data: (.*)$/m.exec(block)?.[1] ?? '');
          // AI 의 활동이 바뀌었다(032 22절 2번). 기다림 상자가 열려 있을 때만 다시 읽는다
          else if (kind === 'activity') {
            refreshActivity();
            refreshLiveTurns();
          }
          // 작업의 파일이 더해지거나 지워졌거나, 쓰이지 않게 된 큰 파일이 있다. 목록을 다시 읽고 띠에서 지울지 묻는다
          else if (kind === 'file') refreshFileBand();
          // 이 작업의 화면이 쓰는 중개기의 프로세스, 호출, 허락이 바뀌었다(relay.md 6절). 화면 위쪽의 표시를 다시 그린다
          else if (kind === 'relay') refreshRelayBar();
          // 여러 AI 대화가 번갈아 쓰는 토론의 요청, 차례, 끝, 깨울 수 있는지가 바뀌었다(turn-taking.md 6절)
          else if (kind === 'turn') refreshTurns();
          else if (kind === 'routine-run') {
            if (routineScreen()) post({ event: 'routine-run' });
          }
          // 사람이 보낸 것을 받을 대화나 그 대화들의 상태가 바뀌었다(chat-receiver.md 5절)
          else if (kind === 'receiver') refreshReceiver();
          // AI 가 show_on_screen 으로 이 작업의 곳을 보였다(draft_ai_show_on_screen.md). 몸은 한 줄의 JSON 이고 말에 빈칸이 있다
          else if (kind === 'show') {
            try {
              receiveShow(JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? 'null'), true);
            } catch {
              // 모양이 틀린 알림은 버린다
            }
          }
          // 모르는 종류의 알림도 revision 으로 읽지 않는다
          else if (!kind && m) {
            // 작업을 연 뒤 한 번만 보이는 알림("가져왔습니다" 같은 것)은 다음 변경에서 지운다
            if (statusNoteOnce && statusNote === statusNoteOnce) statusNote = null;
            statusNoteOnce = null;
            if (holdingChange) heldChange = { rev: m[1] };
            else post({ event: 'change', rev: m[1] });
            postView({ event: 'change', rev: m[1] });
            // 인스턴스 더하기와 옮김도 revision 이다. 옮겼으면 주 화면을 바꾼다
            refreshInstances();
            // 사람의 변경과 되돌리기도 revision 이다. 버튼과 다음 단계의 요약을 다시 읽는다(032 42.5절)
            refreshUndo();
            if (!conceptOk) refreshMemos();
            // 질문과 답도 revision 이다(questions.md 7절)
            refreshQuestions();
            // 결과물 글은 그대로이고 "그 뒤 바뀐 것" 만 새 개념에 맞춘다. 탭이 닫혀 있으면 열 때 읽는다.
            if (artifactId && sideTab === 'artifact') loadArtifact();
            // 기본 화면도 새 revision 에서 다시 읽는다. 지워진 장면 표시와 그린 기준이 그 revision 에 맞는다
            if (screenKind === 'link') loadLinkScreen();
            if (viewInstance?.kind === 'link') loadViewLink();
            // 연결을 만들거나 끊은 것도 revision 이다. 파일과 맞출 수 있는 화면이 있는 작업만 다시 읽는다(draft_file_sync.md 6절 3번)
            if (syncState?.view?.screens?.length) refreshSyncBand();
          }
        }
      }
    } catch (err) {
      if (ctl.signal.aborted) return;
      setStatus(t('연결이 끊겼습니다. 다시 잇는 중'), true);
    }
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 2, 5000);
  }
}

// 창을 닫거나 다른 주소로 가면 고르기만 한 것을 지운다(032 30절 11번). keepalive 로 보내 창이 닫혀도 요청이 간다
window.addEventListener('pagehide', () => {
  dropScreenPick(true);
  dropTextPick(true);
  // 알림 연결을 놓는다. 브라우저는 떠난 화면을 뒤로 가기에 쓰려고 남겨 두는데, 한 주소에 여는 연결은 여섯 개까지라 남은 화면들이 연결을 쥐고 있으면 다시 연
  // 화면의 요청이 답을 받지 못한다
  stream?.abort();
  globalStream?.abort();
});

// 뒤로 가기로 돌아온 화면은 떠날 때 놓은 알림을 다시 잇는다. 그사이 바뀐 것은 이은 뒤에 읽는다
window.addEventListener('pageshow', (e) => {
  if (!e.persisted || !globalStream) return;
  listenGlobal();
  if (documentId && stream) listen(documentId);
});

/** 작업을 연다. 이름이 open 이면 전역의 window.open 을 덮어 새 창을 열 수 없으므로 openDocument 로 둔다(032 44.3절 1번의 승인 창). */
async function openDocument(doc) {
  documentId = doc;
  storageSet(DOC_NAME, doc);
  message.hidden = true;
  homeEl.hidden = true;
  updateWorkButton();
  // 위쪽 줄의 [참여자](cursor.md 13절 10번). 이 작업의 목록을 읽은 뒤에 보인다
  workPeopleBtn.hidden = true;
  refreshWorkPeople();
  renderWatchState();
  renderCursorNote();
  // 앞 작업에서 AI 가 보인 곳의 띠는 내린다. 새 작업의 것은 알림 연결이 열리면 읽는다
  forgetAiShow();
  frame.hidden = false;
  // 앞 작업의 막은 화면 경고는 내린다. 이 작업의 화면 읽기가 다시 정한다
  if (blockedShown) leaveBlockedScreen();
  side.hidden = false;
  syncSideButtons();
  memoState = null;
  memoEdit = null;
  memoOpen.clear();
  memoQuery = '';
  memoPage = 0;
  memoSearchEl.value = '';
  intentEdit = null;
  briefEdit = null;
  briefBoxEl.open = false;
  lastOwn = null;
  conceptOk = false;
  refreshMemos();
  artifactList = [];
  artifactId = null;
  artifactView = null;
  renderedBody = null;
  pendingSelection = null;
  syncTextPick();
  refreshArtifacts();
  outputList = [];
  refreshOutputs();
  shownInstance = null;
  undoState = null;
  renderUndo();
  newScreenGeneration();
  // 중개기 표시는 그 작업의 것이다. 새 작업의 알림 연결이 열리면 다시 읽는다
  dropRelayBarRun();
  renderRelayBar([], 0);
  forgetTurns();
  forgetQuestions();
  forgetReceiver();
  // 외부 연결 표시의 그 작업 몫(밝힌 연결, 열 화면, 주고받는 호출)도 비운다. 이 창이 연 뒤 주고받은 연결은 남는다. 새 작업의 알림 연결이 열리면 다시 읽는다
  linkLightsSeq += 1;
  for (const item of linkLightItems.values()) {
    item.declared = false;
    item.instance = null;
    item.running.clear();
  }
  renderLinkLights();
  instancesState = null;
  conceptConflicts = 0;
  statusNote = null;
  folderOpenNote = null;
  menuKey = null;
  bandKey = null;
  // 고르기와 [그룹] 메뉴는 그 작업의 것이다(032 43.2절)
  pickMode = false;
  picked.clear();
  groupMenuFor = null;
  pickToggle.setAttribute('aria-pressed', 'false');
  // 앞 작업의 기본 화면을 새 작업의 화면 읽기가 끝날 때까지 남겨 두지 않는다. 남기면 앞 작업의 처리 버튼이 새 작업 이름으로 눌린다
  if (screenKind === 'link') {
    linkState = null;
    linkKeys.delete('main');
    linkView.replaceChildren(h('p', { class: 'empty' }, t('불러오는 중')));
  }
  // 보기와 그림은 그 작업의 것이다. 작업을 바꾸면 닫고 버린다
  closeView();
  forgetImages();
  if (extEdit) dropImage(extEdit);
  extEdit = null;
  artifactLinks = [];
  artifactLinkIds = '';
  renderInstances();
  setStatus(t('불러오는 중'));
  await showScreen();
  refreshInstances();
  listen(doc);
}

/**
 * 편집 인스턴스의 화면을 띄운다. 같은 플러그인의 다른 인스턴스면 화면을 그대로 두고 다시 읽게 한다. 작업 폴더를 꼭 써야 하는 화면이 있는 작업이면
 * 화면을 올리기 전에 작업 폴더를 정하게 한다(askRequiredFolder, work-folder.md 12절 32번).
 */
async function showScreen() {
  const doc = documentId;
  await askRequiredFolder(doc).catch(() => undefined);
  if (doc !== documentId) return;
  const screen = await api(`/api/documents/${encodeURIComponent(doc)}/screen`);
  if (doc !== documentId || screen.ok === false) return;
  shownInstance = screen.instance;
  // 질문의 수와 목록, 토론의 띠는 보이는 화면의 것이다(questions.md 7절)
  renderQuestions();
  // 연결된 파일의 띠는 주 화면의 것이다. 새로 더한 화면일 수 있어 다시 읽는다
  refreshSyncBand();
  // 외부 연결 표시의 설명은 누르면 열 화면이 이미 주 화면인지에 따라 다르다
  renderLinkLights();
  // AI 가 보인 곳의 띠에 [보기] 를 붙일지는 그것이 주 화면의 것인지에 따라 다르다
  renderAiShowBand();
  // 화면을 바꾸거나 인스턴스를 옮기면 그때까지 받은 기준과 그린 기준은 이 화면의 것이 아니다
  newScreenGeneration(true);
  // 되돌리기 버튼은 아래에서 화면의 종류를 정한 뒤 이 화면의 것으로 다시 읽는다. 외부 연결 화면에서는 숨긴다(032 42.5절)
  // 등록 사이트의 알림으로 막은 플러그인(036 18절)은 화면을 올리지 않고 그 자리에 경고를 보인다
  if (screen.blocked) {
    showBlockedScreen(screen);
    refreshUndo();
    return;
  }
  if (blockedShown) leaveBlockedScreen();
  // 외부 연결 인스턴스는 iframe 대신 호스트가 기본 화면을 그린다(032 10.2절). 플러그인 화면은 숨긴 채 둔다.
  if (screen.kind === 'link') {
    showLinkScreen();
    refreshUndo();
    return;
  }
  if (screenKind === 'link') leaveLinkScreen();
  // 외부 연결 화면에서 돌아왔으면 위에서 그린 띠의 [보기] 가 맞지 않는다
  renderAiShowBand();
  refreshUndo();
  frame.setAttribute('title', screen.title);
  // 같은 플러그인의 화면이어도 작업이나 인스턴스가 바뀌면 다시 올린다. 화면은 펼친 것, 고른 것, 처음 본 것 같은 자기 상태를 지니는데,
  // 다시 올리지 않으면 그 상태가 다른 작업으로 넘어간다(record id 가 작업마다 같은 번호부터라 겹친다, 2026-11-24)
  const shownFor = `${doc} ${screen.instance}`;
  if (frame.getAttribute('src') !== screen.ui || frame.getAttribute('data-for') !== shownFor) {
    frameScreen = { plugin: screen.package, doc, instance: screen.instance };
    loadFrame(screen.ui, shownFor);
    // 일부 내장 브라우저는 sandbox iframe 을 막는다. 빈 화면으로 두지 않고 알린다. 그사이 다른 화면을 올렸으면 그 화면의 것이 알린다
    const mine = frame;
    setTimeout(() => {
      if (frame === mine && !frameReady) setStatus(t('화면을 올리지 못했습니다. 이 브라우저가 sandbox iframe 을 막는지 확인하세요.'), true);
    }, 5000);
  } else {
    post({ event: 'change', rev: null });
    // 외부 연결 화면에서 돌아온 같은 화면이면 그동안 넘기지 않은 AI 가 보인 곳을 넘긴다. 이미 받은 id 면 화면이 무시한다
    resendShow('main');
  }
}

// 위쪽 줄의 "지금: 이름(id)", [옮기기 ▾] 와 열린 제안의 띠(032 10.1절).
const KIND = () => ({ concept: t('개념'), link: t('외부 연결') });

// 왼쪽 화면 목록의 줄마다 보이는 플러그인의 이름과 아이콘(rawdev 2026-11-29 "플러그인이 많아지니 헷갈려"). 처음 화면이 읽는 플러그인 목록(homeData)에서 찾는다.
// 작업을 바로 열면 그 목록이 아직 없으므로, 목록에 없는 package 를 처음 만나면 한 번 읽는다. 못 읽거나 그래도 없으면 package 이름을 보이고 아이콘은 첫 글자다
const kindsAsked = new Set();

/** 인스턴스의 플러그인. 외부 연결은 플러그인이 아니라 연결 종류를 보인다. */
function instancePlugin(i) {
  if (i.kind === 'link') return { package: i.package, title: KIND().link, icon: null };
  const p = homeKind(i.package);
  return { package: i.package, title: p?.title ?? i.package, icon: p?.icon ?? null };
}

/** 목록에 없는 package 가 있으면 플러그인 목록을 한 번 더 읽는다. 읽어서 바뀌면 loadHome 이 화면 목록을 다시 그린다. */
function askKinds(instances) {
  const missing = instances.filter((i) => i.kind !== 'link' && !homeKind(i.package) && !kindsAsked.has(i.package));
  if (!missing.length) return;
  for (const i of missing) kindsAsked.add(i.package);
  loadHome().catch(() => undefined);
}

/** 줄의 아래 글. 플러그인 이름(외부 연결은 연결 종류와 연결 이름)이고, 지금 고치는 인스턴스면 쉼표 뒤에 그것을 붙인다. */
function instanceKindText(i, p, editing) {
  const kind = i.kind === 'link' && i.connection ? `${p.title}(${i.connection})` : p.title;
  return editing ? `${kind}, ${t('지금 고치는 중')}` : kind;
}

/** 인스턴스와 열린 제안을 다시 읽는다. 읽는 중에 또 부르면 끝난 뒤 한 번만 더 읽고, 부른 쪽은 그 마지막 읽기까지 기다린다. */
function refreshInstances() {
  if (instancesBusy) {
    instancesAgain = true;
    return instancesBusy;
  }
  instancesBusy = (async () => {
    do {
      instancesAgain = false;
      await readInstances();
    } while (instancesAgain);
  })().finally(() => {
    instancesBusy = null;
  });
  return instancesBusy;
}

/** 편집 인스턴스가 바뀌었을 때 보기 탭을 맞춘다. 보던 인스턴스가 주 화면이 되면 보기는 닫고, 다른 인스턴스의 보기는 그대로 두고 다시 읽는다. */
function editingChanged(editingId, lastSwitch) {
  // AI 가 바로 옮긴 것(ai_direct)은 동의를 묻는 띠가 없었으므로 옮긴 것과 이유를 상태 줄에 적는다(032 33절 11번)
  const here = lastSwitch?.to === editingId ? lastSwitch.mode : null;
  statusNote = here === 'without_ai' ? t('AI 확인 없이 옮김') : here === 'ai_direct' ? t('AI 가 이 화면으로 옮김{v1}', { v1: lastSwitch.reason ? `(${lastSwitch.reason})` : '' }) : null;
  if (viewInstance?.id === editingId) closeView();
  else refreshView();
}

/** 인스턴스와 열린 제안을 한 번 읽는다. 옮겨졌으면 주 화면을 목적지 인스턴스의 화면으로 바꾼다. */
async function readInstances() {
  if (!documentId) return;
  const mine = ++instancesSeq;
  const doc = documentId;
  let out;
  try {
    out = await api(`/api/documents/${encodeURIComponent(doc)}/instances`);
  } catch (err) {
    if (mine === instancesSeq) setStatus(err.message, true);
    return;
  }
  if (mine !== instancesSeq || doc !== documentId || out.ok === false) return;
  instancesState = out;
  renderInstances();
  // 질문과 토론의 띠에 적는 화면 이름이 바뀌었을 수 있다
  renderQuestions();
  // 띠의 [보기] 설명에 쓰는 화면 이름이 바뀌었을 수 있다
  if (aiShowing) renderAiShowBand();
  // 작업 폴더를 꼭 써야 하는 화면을 더했으면 폴더를 정하게 한다(work-folder.md 12절 32번). 화면들의 플러그인이 바뀔 때만 코어에 묻는다. 작업을 연
  // 뒤 처음 읽을 때는 묻지 않는다. 화면을 올리기 전에 showScreen 이 물었다
  const kinds = [...new Set(out.instances.map((i) => i.package))].sort().join(',');
  if (instanceKinds?.doc === doc && instanceKinds.kinds !== kinds) askRequiredFolder(doc).catch(() => undefined);
  instanceKinds = { doc, kinds };
  // 화면을 더하거나 지우면 manifest 로 밝힌 연결과 누르면 열 외부 연결 화면이 바뀔 수 있다. 위쪽 줄의 외부 연결 표시를 다시 읽는다
  const lightKey = `${doc}\n${out.instances.map((i) => `${i.id}:${i.package}:${i.active ? 1 : 0}`).join(',')}`;
  if (lightKey !== linkLightsKey) {
    linkLightsKey = lightKey;
    refreshLinkLights();
  }
  // 외부 연결 인스턴스가 더해지면 결과물 탭의 표현도 다시 읽는다
  const linkIds = out.instances.filter((i) => i.kind === 'link').map((i) => i.id).join(',');
  if (linkIds !== artifactLinkIds) {
    artifactLinkIds = linkIds;
    loadArtifactLinks();
  }
  // 커서를 쥔 쪽이 바뀌어 플러그인이 받은 편집 가능 여부와 달라졌으면 주 화면을 다시 올린다(032 33절 7번)
  // 사람이 쓰던 화면은 고칠 수 있는 채로 둔다. 커서가 돌아오면 그대로 이어 쓰고, 그동안의 쓰기는 코어가 거절한다
  if (frameEdit !== null && frameEdit === othersHoldCursor() && screenKind !== 'link' && frame.getAttribute('src') && !keepsWriting()) {
    newScreenGeneration();
    loadFrame(frame.getAttribute('src'), frame.getAttribute('data-for'));
  }
  // 옮긴 응답이 이미 화면 읽기를 시작했으면 그것을 기다린다
  if (screenLoading) await screenLoading;
  if (doc !== documentId) return;
  if (shownInstance && out.editing.id !== shownInstance) {
    editingChanged(out.editing.id, out.lastSwitch);
    await showScreen();
  }
}

// AI 가 편집 인스턴스가 아닌 화면을 고친 표시(rawdev 2026-12-11). 인스턴스 읽기의 aiEdited 가 화면마다 AI 가 마지막으로 고친 revision 을 준다.
// 사람의 화면은 옮겨 가지 않고 목록의 그 줄에 작은 표시만 단다. 사람이 그 화면을 주 화면이나 보기 탭으로 보면 그 revision 을 본 것으로 적고 표시를
// 내린다. 본 것은 이 탭의 sessionStorage 에 작업마다 둔다. 코어를 다시 켜면 aiEdited 가 비므로 표시도 없다
const AI_SEEN_NAME = 'aic-ai-edit-seen';

function aiSeen(doc) {
  try {
    const v = JSON.parse(storageGet(`${AI_SEEN_NAME}:${doc}`) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/** 지금 사람이 보는 화면(주 화면과 보기 탭)의 AI 가 고친 revision 을 본 것으로 적는다. */
function markAiSeen(s) {
  const doc = documentId;
  if (!doc || !s?.aiEdited) return;
  const seen = aiSeen(doc);
  let changed = false;
  for (const id of [shownInstance, viewInstance?.doc === doc ? viewInstance.id : null]) {
    const rev = id ? s.aiEdited[id] : null;
    if (rev && seen[id] !== rev) {
      seen[id] = rev;
      changed = true;
    }
  }
  if (changed) storageSet(`${AI_SEEN_NAME}:${doc}`, JSON.stringify(seen));
}

/** 표시를 달 화면들. 지금 고치는 화면과 사람이 이미 본 revision 의 화면은 빼고, 활성 화면만이다. */
function aiEditedMarks(s) {
  markAiSeen(s);
  const out = new Set();
  if (!s.aiEdited) return out;
  const seen = aiSeen(documentId);
  for (const i of s.instances) {
    const rev = s.aiEdited[i.id];
    if (rev && i.active && i.id !== s.editing.id && seen[i.id] !== rev) out.add(i.id);
  }
  return out;
}

function renderInstances() {
  const s = instancesState;
  if (!s) {
    editingEl.hidden = true;
    switchWrap.hidden = true;
    instanceToggle.hidden = true;
    removedScreens.hidden = true;
    movedScreens.hidden = true;
    pickBar.hidden = true;
    renderBand();
    return;
  }
  editingEl.hidden = false;
  // 화면이 하나여도 보인다. 이름을 바꾸고 무엇을 쓰고 있는지 보는 곳이기도 하다(032 27절)
  switchWrap.hidden = false;
  instanceToggle.hidden = false;
  askKinds(s.instances);
  const plugins = s.instances.map(instancePlugin);
  const groups = s.groups ?? [];
  // 고른 화면 가운데 목록에 없는 것(지웠거나 옮긴 것)은 뺀다
  for (const id of [...picked]) if (!s.instances.some((i) => i.id === id && i.active)) picked.delete(id);
  const edited = aiEditedMarks(s);
  instanceToggle.classList.toggle('ai-edited', edited.size > 0);
  // 플러그인 목록을 늦게 읽으면 이름과 아이콘이 바뀌므로 키에 넣는다. 그룹, 접은 그룹, 고르기, 열린 [그룹] 메뉴, AI 가 고친 표시도 넣는다
  const key = JSON.stringify([s.instances, s.editing, plugins, groups, [...foldedGroups()], pickMode, [...picked], groupMenuFor, [...edited]]);
  if (key !== menuKey) {
    menuKey = key;
    editingEl.replaceChildren(t('지금: '), h('b', {}, `${s.editing.title}(${s.editing.id})`));
    // 지운 화면(active false)은 목록에 두지 않고 아래의 지운 화면 칸에 둔다(032 41.5절). 남은 화면이 하나면 [지우기] 를 두지 않는다
    const removable = s.instances.filter((i) => i.active).length > 1;
    const active = s.instances.flatMap((i, n) => (i.active ? [{ i, n }] : []));
    const rowOf = ({ i, n }) => screenRow(s, i, plugins[n], removable, groups, edited.has(i.id));
    if (!groups.length) switchMenu.replaceChildren(...active.map(rowOf));
    else {
      // 화면 그룹(032 43.2절). 그룹마다 머리와 줄이고, 그룹 밖의 화면은 끝의 "그룹 밖" 아래에 둔다. 접은 그룹도 지금 고치는 화면의 줄은 보인다.
      // 그룹은 폴더처럼 5단계까지 겹친다(instances-and-switching.md 8절 6번, rawdev 2026-12-17). 머리 다음에 안쪽 그룹, 그다음에 그 그룹의 화면이다.
      // 단계마다 조금씩 들여 쓴다. 접은 그룹 아래에서는 지금 고치는 화면으로 가는 그룹과 그 줄만 보인다
      const folded = foldedGroups();
      const tree = groupTree(groups);
      const chain = tree.chain(active.find(({ i }) => i.id === s.editing.id)?.i.group ?? null);
      const parts = [];
      const walk = (parent, depth, closed) => {
        for (const g of tree.children(parent)) {
          if (closed && !chain.has(g.id)) continue;
          const shut = closed || folded.has(g.id);
          const inside = new Set([g.id, ...tree.descendants(g.id)]);
          parts.push(groupHead(s, g, active.filter(({ i }) => inside.has(i.group)).map(({ i }) => i), folded.has(g.id), removable, depth, inside));
          walk(g.id, depth + 1, shut);
          const members = active.filter(({ i }) => i.group === g.id);
          const shown = shut ? members.filter(({ i }) => i.id === s.editing.id) : members;
          parts.push(h('div', { class: 'group-body', role: 'none', 'data-group-body': g.id, 'data-depth': String(depth), ...dropTarget(g.id) }, ...shown.map(rowOf)));
        }
      };
      walk(null, 1, false);
      const outside = active.filter(({ i }) => !i.group || !groups.some((g) => g.id === i.group));
      parts.push(h('div', { class: 'group-head outside', role: 'none', 'data-group-outside': '', ...dropTarget(null) }, t('그룹 밖')));
      parts.push(...outside.map(rowOf));
      switchMenu.replaceChildren(...parts);
    }
    renderRemovedScreens(s.instances, plugins);
    renderMovedScreens(s.instances, plugins);
    renderPickBar(s, groups);
  }
  renderBand();
}

/**
 * 목록의 줄 하나. 이름(누르면 옮기기 제안), [보기], [이름], [그룹], [지우기] 다(032 27절, 41.5절, 43.2절). 고르기 중에는 앞에 고르는 상자가 있다.
 * 줄을 끌어 그룹 머리나 그룹 안에 놓으면 그 그룹에 넣는다.
 */
function screenRow(s, i, plugin, removable, groups, aiEdited = false) {
  const editing = i.id === s.editing.id;
  return h('div', { class: `menu-row${editing ? ' current' : ''}`, role: 'none', draggable: 'true', 'data-row': i.id, on: { dragstart: (e) => dragScreen(e, i.id) } },
    pickMode
      ? h('input', { type: 'checkbox', 'data-pick': i.id, 'aria-label': t('{title}({id}) 고르기', { title: i.title, id: i.id }), ...(picked.has(i.id) ? { checked: true } : {}), on: { change: (e) => togglePick(i.id, e.currentTarget.checked) } })
      : null,
    h('button', { type: 'button', role: 'menuitem', 'data-instance': i.id, title: editing ? t('지금 고치는 화면') : t('이 화면으로 옮기기를 제안'), disabled: editing, on: { click: () => sendSwitch({ to: i.id }) } },
      kindIcon(plugin),
      h('span', { class: 'text' },
        h('span', { class: 'name' }, `${i.title}(${i.id})`,
          // AI 가 이 화면을 고쳤고 사람이 아직 보지 않았다(rawdev 2026-12-11). [보기] 로 열면 내려간다
          aiEdited ? h('span', { class: 'ai-edited-mark', 'data-ai-edited': i.id, title: t('AI 가 이 화면을 고쳤습니다. [보기] 로 열면 표시가 사라집니다') }, t('AI 가 고침')) : null),
        h('span', { class: 'kind', 'data-plugin': i.package }, instanceKindText(i, plugin, editing)))),
    // 지금 주 화면이 아닌 인스턴스 옆에는 [보기] 를 둔다. 오른쪽 칸의 보기 탭에서 읽기만 한다(032 21절). 주 화면은 바뀌지 않는다
    editing ? null : h('button', { type: 'button', role: 'menuitem', class: 'view-btn', 'data-view': i.id, 'aria-label': t('{title}({id}) 읽기만 하며 보기', { title: i.title, id: i.id }), on: { click: () => openView(i.id) } }, t('보기')),
    h('button', { type: 'button', role: 'menuitem', class: 'view-btn', 'data-rename': i.id, 'aria-label': t('{title}({id}) 이름 바꾸기', { title: i.title, id: i.id }), on: { click: (e) => startRename(e.currentTarget.closest('.menu-row'), i) } }, t('이름')),
    iconButton('folder', t('{title}({id}) 의 그룹', { title: i.title, id: i.id }), () => toggleGroupMenu(i.id), { class: 'icon-btn', role: 'menuitem', 'data-group-menu-open': i.id, 'aria-expanded': String(groupMenuFor === i.id) }),
    // 지금 고치는 화면은 지우지 않는다. 먼저 다른 화면으로 옮긴다(032 41.2절)
    removable && !editing ? iconButton('trash', t('{title}({id}) 화면 지우기', { title: i.title, id: i.id }), () => removeScreen(i), { class: 'icon-btn danger', role: 'menuitem', 'data-remove-screen': i.id }) : null,
    // 열리지 않거나 같은 버전인데 코드가 바뀐 인스턴스는 한 줄로 알린다(036 9절, 14.4절)
    i.notice ? h('div', { class: 'ip-note', 'data-instance-notice': i.id }, i.notice) : null,
    groupMenuFor === i.id ? groupMenu([i.id], i.group ?? null, groups) : null,
  );
}

/**
 * 지운 화면 칸(032 41.5절). 지운 화면이 없으면 칸이 없다. [되살리기] 는 묻지 않는다. 되돌릴 수 있는 일이기 때문이다. 옮긴 화면은 따로 둔다.
 * 줄마다 [목록에서 빼기] 가, 칸 머리에 [모두 빼기] 가 있다. 뺀 화면(unlisted)은 어디에도 보이지 않는다(instances-and-switching.md 9절, rawdev 2026-12-19).
 */
function renderRemovedScreens(instances, plugins) {
  const listed = instances.filter((i) => !i.active && !i.movedTo && !i.unlisted);
  const rows = instances.flatMap((i, n) =>
    i.active || i.movedTo || i.unlisted
      ? []
      : [h('div', { class: 'menu-row removed-row', 'data-removed': i.id },
          kindIcon(plugins[n]),
          h('span', { class: 'text' },
            h('span', { class: 'name' }, `${i.title}(${i.id})`),
            h('span', { class: 'kind', 'data-plugin': i.package }, instanceKindText(i, plugins[n], false))),
          // 지운 화면도 오른쪽 칸에서 읽기만 하며 본다(032 41.3절 4번)
          h('button', { type: 'button', class: 'view-btn', 'data-removed-view': i.id, 'aria-label': t('{title}({id}) 읽기만 하며 보기', { title: i.title, id: i.id }), on: { click: () => openView(i.id) } }, t('보기')),
          h('button', { type: 'button', class: 'view-btn', 'data-restore-screen': i.id, 'aria-label': t('{title}({id}) 되살리기', { title: i.title, id: i.id }), on: { click: () => sendInstanceActive(i, true) } }, t('되살리기')),
          iconButton('eyeOff', t('{title}({id}) 목록에서 빼기. 내용과 작업 기록은 남지만 되살리기는 할 수 없게 됩니다', { title: i.title, id: i.id }), () => unlistScreens([i]), { class: 'icon-btn', 'data-unlist-screen': i.id }))],
  );
  removedScreens.hidden = rows.length === 0;
  // 머리의 [모두 빼기] 를 눌러도 칸이 접히거나 펴지지 않게 한다(summary 안의 버튼)
  const all = h('button', { type: 'button', class: 'view-btn', 'data-unlist-all': '', title: t('지운 화면을 모두 목록에서 뺍니다. 내용과 작업 기록은 남지만 되살리기는 할 수 없게 됩니다'), on: { click: (e) => { e.preventDefault(); e.stopPropagation(); unlistScreens(listed); } } }, t('모두 빼기'));
  removedHead.replaceChildren(h('span', { class: 'removed-count' }, t('지운 화면 ({count})', { count: rows.length })), all);
  removedList.replaceChildren(...rows);
}

/**
 * 지운 화면을 목록에서 빼기(instances-and-switching.md 9절, rawdev 2026-12-19). 묻고 보낸다. 빼면 되살릴 수 없으므로 하나여도 묻는다. 하나라도 걸리면
 * 코어는 아무것도 빼지 않고 걸린 화면과 까닭을 모두 돌려주며, 그 까닭은 상태 줄에 보인다.
 */
async function unlistScreens(list) {
  if (screenActiveBusy || !documentId || !list.length) return;
  const doc = documentId;
  const yes = await confirmDialog(t('목록에서만 빠집니다. 화면의 내용과 작업 기록은 남지만, 되살리기는 할 수 없게 됩니다'), list.map((i) => `${i.title}(${i.id})`), { ok: t('목록에서 빼기') });
  if (!yes || doc !== documentId) return;
  const base = latestRev ?? currentBase();
  if (!base) return setStatus(t('화면을 다 그린 뒤 다시 누르세요'), true);
  screenActiveBusy = true;
  let res = null;
  try {
    res = await api(`/api/documents/${encodeURIComponent(doc)}/instance-unlist`, { method: 'POST', body: JSON.stringify({ requestId: newRequestId(), base, instances: list.map((i) => i.id) }) });
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    screenActiveBusy = false;
  }
  if (doc !== documentId) return;
  if (res?.ok) setStatus(t('지운 화면 {count}개를 목록에서 뺐습니다', { count: list.length }));
  else if (res) {
    const refused = res.reason === 'instances_refused' ? (res.details?.refused ?? []) : [];
    const title = (id) => instancesState?.instances?.find((i) => i.id === id)?.title ?? id;
    const why = (reason) => (reason === 'unlisted' ? t('이미 목록에서 뺀 화면입니다') : reason === 'moved' ? t('보관 작업으로 옮긴 화면입니다') : refusalText({ reason }));
    setStatus(refused.length ? t('목록에서 빼지 않았습니다. {list}', { list: refused.map((r) => `${title(r.instance)}(${r.instance}): ${why(r.reason)}`).join('. ') }) : refusalText(res), true, true);
  }
  menuKey = null;
  await refreshInstances();
}

/**
 * 보관 작업으로 옮긴 화면 칸(032 43.1절). 옮긴 화면이 없으면 칸이 없다. 줄마다 보관 작업과 그 작업에서의 id 가 있고 [열기] 는 보관 작업을 연다.
 * 이 작업에서는 그 화면을 읽거나 고치지 않는다. 보관 작업을 영구 삭제했으면(movedTo.purged, trash/trash.ts) [열기] 대신 "영구 삭제됨" 을 보인다.
 */
function renderMovedScreens(instances, plugins) {
  const rows = instances.flatMap((i, n) =>
    !i.movedTo
      ? []
      : [h('div', { class: 'menu-row removed-row', 'data-moved': i.id },
          kindIcon(plugins[n]),
          h('span', { class: 'text' },
            h('span', { class: 'name' }, `${i.title}(${i.id})`),
            h('span', { class: 'kind' }, t('보관 작업 {document} 의 {instance}', { document: workTitleOf(i.movedTo.document), instance: i.movedTo.instance }))),
          i.movedTo.purged
            ? h('span', { class: 'kind', 'data-moved-purged': i.movedTo.document }, t('영구 삭제됨'))
            : h('button', { type: 'button', class: 'view-btn', 'data-moved-open': i.movedTo.document, 'aria-label': t('보관 작업 {document} 열기', { document: workTitleOf(i.movedTo.document) }), on: { click: () => openWork(i.movedTo.document) } }, t('열기')))],
  );
  movedScreens.hidden = rows.length === 0;
  movedHead.textContent = t('보관 작업으로 옮긴 화면 ({count})', { count: rows.length });
  movedList.replaceChildren(...rows);
}

/** 작업의 이름. 처음 화면의 작업 목록에 없으면 id 다. */
function workTitleOf(id) {
  return homeData?.documents?.find((d) => d.id === id)?.title ?? workDocs.find((d) => d.id === id)?.title ?? id;
}

// ---- 화면 그룹, 고르기, 여러 화면 지우기, 보관 작업으로 옮기기(032 43절) ----
// 접은 그룹은 이 브라우저에만 둔다(localStorage 의 aic.instancePanel.folded.<작업 id>, 그룹 id 목록). 고르기와 [그룹] 메뉴는 화면의 상태다
let pickMode = false;
const picked = new Set();
let groupMenuFor = null;
let groupsBusy = false;
const FOLDED_KEY = (doc) => `aic.instancePanel.folded.${doc}`;

/** 이 작업에서 접은 그룹. 저장소를 읽지 못하면 하나도 접지 않은 것으로 본다. */
function foldedGroups() {
  if (!documentId) return new Set();
  try {
    const v = JSON.parse(localStorage.getItem(FOLDED_KEY(documentId)) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function toggleFold(id) {
  const folded = foldedGroups();
  if (folded.has(id)) folded.delete(id);
  else folded.add(id);
  try {
    localStorage.setItem(FOLDED_KEY(documentId), JSON.stringify([...folded]));
  } catch {
    // 이 브라우저가 저장하지 못하면 다시 그릴 때까지만 접는다
  }
  renderInstances();
}

/**
 * 그룹 머리(032 43.2절 4번). 누르면 접고 편다. 이름, 화면 수, [이름], [지우기], [옮기기], [풀기] 가 있다. AI 가 제안한 그룹은 점선으로 그리고 그렇다고
 * 적고 [확정] 을 둔다. 줄을 머리에 놓으면 그 그룹에 넣는다. 그룹은 폴더처럼 겹치므로(instances-and-switching.md 8절 6번) [+] 로 안에 그룹을 만들고,
 * 폴더 아이콘의 메뉴로 다른 그룹 안이나 맨 위로 옮긴다. 머리를 끌어 다른 그룹 머리의 위쪽에 놓으면 그 앞으로, 나머지에 놓으면 그 안으로 간다.
 * 화면 수와 [지우기], [옮기기] 는 안쪽 그룹의 화면까지다. members 는 안쪽까지의 활성 화면이고 inside 는 그 그룹과 안쪽 그룹의 id 다.
 */
function groupHead(s, g, members, folded, removable, depth = 1, inside = new Set([g.id])) {
  const all = s.instances.filter((i) => inside.has(i.group) && !i.movedTo);
  const removing = members.filter((i) => i.id !== s.editing.id);
  const head = h('div', { class: `group-head${g.suggested ? ' suggested' : ''}`, role: 'none', draggable: 'true', 'data-group': g.id, 'data-depth': String(depth), on: { dragstart: (e) => dragGroup(e, g.id), ...dropTarget(g.id, true).on } },
    h('button', { type: 'button', class: 'group-toggle', 'data-group-toggle': g.id, 'aria-expanded': String(!folded), on: { click: () => toggleFold(g.id) } },
      h('span', { 'aria-hidden': 'true' }, folded ? '▸' : '▾'),
      h('span', { class: 'group-name' }, g.name),
      h('span', { class: 'group-count' }, `(${members.length})`)),
    g.suggested ? button(t('확정'), () => sendGroups({ action: 'confirm', group: g.id }, t('그룹 \'{name}\' 을 확정했습니다', { name: g.name })), 'view-btn', { 'data-group-confirm': g.id }) : null,
    button(t('이름'), () => startGroupRename(head, g), 'view-btn', { 'data-group-rename': g.id, 'aria-label': t('그룹 {name} 이름 바꾸기', { name: g.name }) }),
    // 5단계 그룹 안에는 더 만들지 않는다(rawdev 2026-12-17)
    depth < GROUP_DEPTH_MAX ? iconButton('plus', t('그룹 {name} 안에 새 그룹', { name: g.name }), () => newGroup([], g.id), { 'data-group-sub': g.id }) : null,
    iconButton('folder', t('그룹 {name} 을 다른 그룹으로 옮기기', { name: g.name }), () => toggleGroupMenu(`group:${g.id}`), { 'data-group-place-open': g.id, 'aria-expanded': String(groupMenuFor === `group:${g.id}`) }),
    removable && removing.length ? iconButton('trash', t('그룹 {name} 의 화면 지우기', { name: g.name }), () => removeScreens(members, s), { class: 'icon-btn danger', 'data-group-remove': g.id }) : null,
    all.length ? iconButton('archive', t('그룹 {name} 의 화면을 보관 작업으로 옮기기', { name: g.name }), () => moveScreens(all, s), { 'data-group-move': g.id }) : null,
    button(t('풀기'), () => sendGroups({ action: 'remove', group: g.id }, g.parent ? t('그룹 \'{name}\' 을 풀었습니다. 그 화면과 안쪽 그룹은 한 단계 위로 갔습니다', { name: g.name }) : t('그룹 \'{name}\' 을 풀었습니다. 그 화면은 그룹 밖으로 갔습니다', { name: g.name })), 'view-btn', { 'data-group-ungroup': g.id }),
    g.suggested ? h('span', { class: 'group-note' }, t('AI 가 제안한 그룹')) : null,
    groupMenuFor === `group:${g.id}` ? groupPlaceMenu(g) : null,
  );
  return head;
}

/** 그룹이 들 수 있는 가장 깊은 단계(rawdev 2026-12-17 "5단계까지로"). 코어의 GROUP_DEPTH_MAX 와 같다. 코어가 다시 본다(group_too_deep). */
const GROUP_DEPTH_MAX = 5;

/**
 * 화면 그룹의 나무(instances-and-switching.md 8절 6번). 코어가 준 그룹 목록(나무 차례, parent, path)으로 만든다. 옛 코어의 그룹(parent 없음)은 모두 맨
 * 위다. 부모가 목록에 없으면 맨 위로 본다.
 */
function groupTree(groups) {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const parent = (id) => {
    const p = byId.get(id)?.parent ?? null;
    return p && p !== id && byId.has(p) ? p : null;
  };
  const kids = new Map();
  for (const g of groups) kids.set(parent(g.id), [...(kids.get(parent(g.id)) ?? []), g]);
  const children = (id) => kids.get(id) ?? [];
  const descendants = (id, seen = new Set([id])) =>
    children(id).flatMap((c) => {
      if (seen.has(c.id)) return [];
      seen.add(c.id);
      return [c.id, ...descendants(c.id, seen)];
    });
  /** 그 그룹과 그 위의 그룹들. 지금 고치는 화면으로 가는 길이다 */
  const chain = (id) => {
    const out = new Set();
    for (let p = id; p && byId.has(p) && !out.has(p); p = parent(p)) out.add(p);
    return out;
  };
  const depth = (id) => chain(id).size;
  const height = (id) => 1 + Math.max(0, ...children(id).map((c) => height(c.id)));
  const path = (id) => byId.get(id)?.path ?? byId.get(id)?.name ?? id;
  return { get: (id) => byId.get(id), parent, children, descendants, chain, depth, height, path };
}

/** 화면을 넣을 그룹을 고르는 메뉴. 그룹마다(경로로), 그룹 밖으로, 새 그룹이다. ids 는 넣을 화면이고 current 는 그 화면이 지금 든 그룹이다. */
function groupMenu(ids, current, groups) {
  const tree = groupTree(groups);
  return h('div', { class: 'group-menu', role: 'menu', 'data-group-menu': ids.join(',') },
    ...groups.map((g) => button(tree.path(g.id), () => moveToGroup(ids, g.id), 'view-btn', { role: 'menuitem', 'data-group-choice': g.id, disabled: current === g.id })),
    current ? button(t('그룹 밖으로'), () => moveToGroup(ids, null), 'view-btn', { role: 'menuitem', 'data-group-choice': '' }) : null,
    button(t('새 그룹'), () => newGroup(ids), 'view-btn', { role: 'menuitem', 'data-group-new': '' }),
  );
}

/**
 * 그룹 g 를 옮길 곳을 고르는 메뉴(rawdev 2026-12-17). 맨 위와 다른 그룹(경로로)이다. 자기와 안쪽 그룹, 지금 든 그룹, 옮기면 5단계를 넘는 그룹은
 * 메뉴에 두지 않는다. 같은 이름은 코어가 본다(group_name_taken).
 */
function groupPlaceMenu(g) {
  const groups = instancesState?.groups ?? [];
  const tree = groupTree(groups);
  const blocked = new Set([g.id, ...tree.descendants(g.id)]);
  const here = tree.parent(g.id);
  const fits = (to) => tree.depth(to) + tree.height(g.id) <= GROUP_DEPTH_MAX;
  const places = groups.filter((x) => !blocked.has(x.id) && x.id !== here && fits(x.id));
  return h('div', { class: 'group-menu', role: 'menu', 'data-group-place': g.id },
    here ? button(t('맨 위로'), () => moveGroup(g.id, null), 'view-btn', { role: 'menuitem', 'data-group-place-choice': '' }) : null,
    ...places.map((x) => button(tree.path(x.id), () => moveGroup(g.id, x.id), 'view-btn', { role: 'menuitem', 'data-group-place-choice': x.id })),
    !here && !places.length ? h('span', { class: 'group-note' }, t('옮길 수 있는 그룹이 없습니다')) : null,
  );
}

/** 그룹 id 를 parent 안으로 옮긴다(null 이면 맨 위로). before 를 주면 그 그룹의 앞이다. */
function moveGroup(id, parent, before = null) {
  const tree = groupTree(instancesState?.groups ?? []);
  const name = tree.get(id)?.name ?? id;
  groupMenuFor = null;
  const done = before && tree.parent(id) === parent ? t('그룹의 차례를 바꿨습니다') : parent ? t('그룹 \'{name}\' 을 \'{path}\' 안으로 옮겼습니다', { name, path: tree.path(parent) }) : t('그룹 \'{name}\' 을 맨 위로 옮겼습니다', { name });
  return sendGroups({ action: 'move', group: id, parent, ...(before ? { before } : {}) }, done);
}

function toggleGroupMenu(id) {
  groupMenuFor = groupMenuFor === id ? null : id;
  renderInstances();
}

/** 끌어 놓기. 줄은 화면 id 를, 그룹 머리는 그룹 id 를 싣는다. */
const DRAG_SCREEN = 'application/x-aic-screen';
const DRAG_GROUP = 'application/x-aic-group';
function dragScreen(e, id) {
  e.dataTransfer.setData(DRAG_SCREEN, id);
  e.dataTransfer.effectAllowed = 'move';
}
function dragGroup(e, id) {
  // 머리 안의 버튼을 끌기 시작한 것도 머리를 끄는 것이다. 줄을 끈 것과 겹치지 않게 그룹 id 만 싣는다
  e.dataTransfer.setData(DRAG_GROUP, id);
  e.dataTransfer.effectAllowed = 'move';
  e.stopPropagation();
}

/**
 * 놓을 곳. group 이 null 이면 그룹 밖(맨 위)이다. 줄을 놓으면 그 그룹에 넣는다. 그룹 머리를 끌어 놓으면 그룹을 옮긴다(폴더 나무, rawdev 2026-12-17).
 * 다른 그룹 머리(head)의 위쪽 3분의 1 에 놓으면 그 그룹의 앞(같은 부모 안)으로, 나머지에 놓거나 그룹의 줄 칸에 놓으면 그 그룹 안으로, "그룹 밖" 에
 * 놓으면 맨 위로 간다. 자기 안쪽으로 놓은 것은 코어가 group_cycle 로 거절하고 그 글이 상태 줄에 보인다.
 */
function dropTarget(group, head = false) {
  const accepts = (e) => e.dataTransfer.types.includes(DRAG_SCREEN) || e.dataTransfer.types.includes(DRAG_GROUP);
  const before = (e) => {
    if (!head || !e.dataTransfer.types.includes(DRAG_GROUP)) return false;
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientY < r.top + r.height / 3;
  };
  const clear = (el) => el.classList.remove('drop', 'drop-before');
  return {
    on: {
      dragover: (e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.stopPropagation();
        const above = before(e);
        e.currentTarget.classList.toggle('drop-before', above);
        e.currentTarget.classList.toggle('drop', !above);
      },
      dragleave: (e) => clear(e.currentTarget),
      drop: (e) => {
        clear(e.currentTarget);
        const screen = e.dataTransfer.getData(DRAG_SCREEN);
        const moving = e.dataTransfer.getData(DRAG_GROUP);
        if (!screen && !moving) return;
        e.preventDefault();
        e.stopPropagation();
        if (screen) {
          const inst = instancesState?.instances.find((i) => i.id === screen);
          if (inst && (inst.group ?? null) !== group) moveToGroup([screen], group);
          return;
        }
        if (moving === group) return;
        const tree = groupTree(instancesState?.groups ?? []);
        if (group && before(e)) {
          // 이미 바로 앞에 있으면 바꿀 것이 없다
          const siblings = tree.children(tree.parent(group)).map((g) => g.id);
          if (siblings[siblings.indexOf(group) - 1] !== moving) moveGroup(moving, tree.parent(group), group);
        } else if (tree.parent(moving) !== group) moveGroup(moving, group);
      },
    },
  };
}

/** 화면 ids 를 그룹에 넣는다(group 이 null 이면 그룹 밖으로). */
function moveToGroup(ids, group) {
  const name = group ? groupTree(instancesState?.groups ?? []).path(group) : null;
  groupMenuFor = null;
  return sendGroups({ action: 'move', instances: ids, group }, group ? t('그룹 \'{name}\' 에 넣었습니다', { name }) : t('그룹 밖으로 뺐습니다'));
}

/**
 * 이름을 묻는 창. 이름을 적고 [확인] 을 누르면 { name, parent } 이고, [취소] 면 null 이다. places 를 주면 이름 아래에 넣을 곳(맨 위와 그룹의 경로)을
 * 고르는 칸을 두고 parent 가 처음 고른 곳이다(폴더 나무, rawdev 2026-12-17). 그룹이 없으면 그 칸이 없다.
 */
async function askName(text, value, ok, places = [], parent = null) {
  const input = h('input', { type: 'text', value, maxlength: String(INSTANCE_TITLE_MAX), 'data-dialog-name': '', 'aria-label': t('그룹 이름') });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      document.getElementById('dialogOk').click();
    }
  });
  const select = places.length
    ? h('select', { 'data-dialog-parent': '', 'aria-label': t('넣을 곳') },
        h('option', { value: '', ...(parent ? {} : { selected: true }) }, t('맨 위')),
        ...places.map((p) => h('option', { value: p.id, ...(p.id === parent ? { selected: true } : {}) }, p.path)))
    : null;
  const extra = select ? h('div', { class: 'dialog-fields' }, input, h('label', null, t('넣을 곳'), select)) : input;
  const yes = await confirmDialog(text, [], { ok, danger: false, extra, focus: input });
  return yes ? { name: input.value.trim(), parent: select?.value || null } : null;
}

/**
 * 새 그룹을 만든다. ids 를 주면 그 화면을 함께 넣는다(같은 revision 이다). parent 를 주면 그 그룹 안이 처음 고른 곳이다. 창에서 넣을 곳을 바꿀 수
 * 있고, 5단계 그룹은 넣을 곳에 없다(rawdev 2026-12-17). 이름의 / 는 경로의 나눔표라 받지 않는다.
 */
async function newGroup(ids = [], parent = null) {
  groupMenuFor = null;
  const groups = instancesState?.groups ?? [];
  const tree = groupTree(groups);
  const places = groups.filter((g) => tree.depth(g.id) < GROUP_DEPTH_MAX).map((g) => ({ id: g.id, path: tree.path(g.id) }));
  const got = await askName(parent ? t('\'{path}\' 안에 만들 새 그룹의 이름을 적으세요', { path: tree.path(parent) }) : t('새 그룹의 이름을 적으세요'), '', t('만들기'), places, parent);
  if (got === null) return renderInstances();
  const { name } = got;
  if (!name) return setStatus(t('이름을 적으세요'), true);
  if (name.includes('/')) return setStatus(t('그룹 이름에는 / 를 쓰지 않습니다. / 는 그룹의 경로를 나눕니다'), true);
  const inside = got.parent ? { parent: got.parent } : {};
  await sendGroups({ action: 'add', name, ...inside, ...(ids.length ? { instances: ids } : {}) }, t('그룹 \'{name}\' 을 만들었습니다', { name: got.parent ? `${tree.path(got.parent)}/${name}` : name }));
  if (ids.length) clearPicks();
}

/** 그룹 머리를 이름 칸으로 바꾼다. Enter 나 [저장] 으로 보내고, Esc 나 [취소] 는 되돌린다. */
function startGroupRename(head, g) {
  const input = h('input', { type: 'text', value: g.name, maxlength: String(INSTANCE_TITLE_MAX), 'data-group-name-input': g.id, 'aria-label': t('그룹 {name} 의 새 이름', { name: g.name }) });
  const cancel = () => {
    menuKey = null;
    renderInstances();
  };
  const save = () => {
    const name = input.value.trim();
    if (!name) return setStatus(t('이름을 적으세요'), true);
    if (name === g.name) return cancel();
    if (name.includes('/')) return setStatus(t('그룹 이름에는 / 를 쓰지 않습니다. / 는 그룹의 경로를 나눕니다'), true);
    sendGroups({ action: 'rename', group: g.id, name }, t('그룹 이름을 바꿨습니다: \'{from}\' 에서 \'{name}\' 로', { from: g.name, name }));
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  });
  head.replaceChildren(input, button(t('저장'), save, 'view-btn', { 'data-group-rename-save': g.id }), button(t('취소'), cancel, 'view-btn', { 'data-group-rename-cancel': g.id }));
  head.removeAttribute('draggable');
  input.focus();
  input.select();
}

/** 그룹 바꾸기를 보낸다(POST groups). 되면 done 을 상태 줄에 보이고, 거절은 그 까닭을 보인다. */
async function sendGroups(body, done) {
  if (groupsBusy || !documentId) return null;
  const doc = documentId;
  const base = latestRev ?? currentBase();
  if (!base) {
    setStatus(t('화면을 다 그린 뒤 다시 누르세요'), true);
    return null;
  }
  groupsBusy = true;
  let res = null;
  try {
    res = await api(`/api/documents/${encodeURIComponent(doc)}/groups`, { method: 'POST', body: JSON.stringify({ requestId: newRequestId(), base, ...body }) });
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    groupsBusy = false;
  }
  if (doc !== documentId) return res;
  if (res && !res.ok) setStatus(groupRefusal(res), true, true);
  else if (res) setStatus(done);
  menuKey = null;
  await refreshInstances();
  return res;
}

/** 그룹 바꾸기의 거절 글. 코어의 글은 영어이고 화면은 reason 으로 고른다(refusalText 의 group_name_taken, group_unknown, moved). */
function groupRefusal(res) {
  return refusalText(res);
}

// 고르기(032 43.2절 5번). 목록 머리의 [고르기] 를 누르면 줄마다 고르는 상자가 생기고 아래 띠에 [지우기], [옮기기], [그룹으로] 가 나온다
function setPickMode(on) {
  pickMode = on;
  if (!on) picked.clear();
  groupMenuFor = null;
  pickToggle.setAttribute('aria-pressed', String(on));
  renderInstances();
}
pickToggle.addEventListener('click', () => setPickMode(!pickMode));
groupAddBtn.addEventListener('click', () => newGroup());

// ---- 화면 추가(rawdev 2026-12-19). 목록 아래의 [+ 화면 추가] 가 이 컴퓨터에 설치한 플러그인의 목록을 열고, 고르면 그 플러그인의 빈 화면을
// 더한다(POST instance-add). 이름은 플러그인 이름이고, 지금 고치는 화면이 그룹에 있으면 같은 그룹에 넣은 뒤 새 화면으로 옮긴다. 외부 연결 화면은
// 목록에 없다. AI 나 다른 사람이 커서를 쥔 동안, 앞의 요청을 보내는 중, 작업이 열리지 않았을 때는 누르지 못한다 ----
let screenAddBusy = false;
let screenAddOpen = false;

/** [화면 추가] 를 누르지 못하는 까닭. 누를 수 있으면 null 이다. 코어도 커서를 쥔 쪽이 있으면 거절한다. */
function screenAddBlock() {
  if (!documentId || !instancesState) return t('작업이 열려 있지 않습니다');
  if (aiHoldsCursor()) return t('AI 가 작업하는 동안에는 화면을 더하지 않습니다');
  if (othersHoldCursor()) return t('{name} 님이 고치는 동안에는 화면을 더하지 않습니다', { name: cursorPersonName(instancesState.cursor) });
  if (screenAddBusy || switchBusy || groupsBusy || renameBusy) return t('앞의 요청이 끝나기를 기다립니다');
  return null;
}

/** 버튼의 상태를 맞춘다. 누르지 못하게 되면 열린 목록을 닫는다. 목록과 띠를 그릴 때마다 부른다. */
function renderScreenAdd() {
  const block = screenAddBlock();
  screenAddBtn.disabled = block !== null;
  screenAddBtn.title = block ?? t('설치한 플러그인의 빈 화면을 이 작업에 더합니다');
  if (block && screenAddOpen) closeScreenAdd(false);
}

function closeScreenAdd(focus = true) {
  if (!screenAddOpen) return;
  screenAddOpen = false;
  screenAddMenu.hidden = true;
  screenAddMenu.replaceChildren();
  screenAddBtn.setAttribute('aria-expanded', 'false');
  if (focus) screenAddBtn.focus();
}

/** 목록의 줄 하나. 아이콘, 플러그인 이름, 소개의 첫 문장이다. */
function screenAddRow(p) {
  return h('button', { type: 'button', role: 'menuitem', 'data-screen-add': p.package, on: { click: () => addScreen(p) } },
    kindIcon(p),
    h('span', { class: 'text' }, h('span', { class: 'name' }, p.title), p.about ? h('span', { class: 'about' }, aboutLine(p.about)) : null));
}

/** [화면 추가] 를 누르면 고를 수 있는 플러그인을 코어에서 읽어 목록을 연다. 열려 있으면 닫는다. */
async function toggleScreenAdd() {
  if (screenAddOpen) return closeScreenAdd();
  if (screenAddBlock()) return;
  const doc = documentId;
  let res;
  try {
    res = await api(`/api/documents/${encodeURIComponent(doc)}/instance-add`);
  } catch (err) {
    setStatus(err.message, true);
    return;
  }
  if (doc !== documentId || screenAddBlock()) return;
  if (!res?.ok) return setStatus(refusalText(res), true);
  const list = Array.isArray(res.plugins) ? res.plugins : [];
  screenAddMenu.replaceChildren(...(list.length ? list.map(screenAddRow) : [h('p', { class: 'note' }, t('더할 수 있는 플러그인이 없습니다'))]));
  screenAddOpen = true;
  screenAddMenu.hidden = false;
  screenAddBtn.setAttribute('aria-expanded', 'true');
  screenAddMenu.querySelector('button')?.focus();
}

/** 고른 플러그인의 빈 화면을 더한다. 지금 고치는 화면의 그룹에 넣고, 되면 새 화면으로 옮긴다. 거절은 그 까닭을 보인다. */
async function addScreen(p) {
  closeScreenAdd(false);
  if (screenAddBlock() || !documentId) return;
  const doc = documentId;
  const base = latestRev ?? currentBase();
  if (!base) return setStatus(t('화면을 다 그린 뒤 다시 누르세요'), true);
  const s = instancesState;
  const group = s.instances.find((i) => i.id === s.editing.id)?.group ?? null;
  const inGroup = group && (s.groups ?? []).some((g) => g.id === group) ? { group } : {};
  const title = [...String(p.title ?? p.package).trim()].slice(0, INSTANCE_TITLE_MAX).join('') || p.package;
  screenAddBusy = true;
  renderScreenAdd();
  let res = null;
  try {
    res = await api(`/api/documents/${encodeURIComponent(doc)}/instance-add`, { method: 'POST', body: JSON.stringify({ requestId: newRequestId(), base, package: p.package, title, ...inGroup }) });
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    screenAddBusy = false;
  }
  if (doc !== documentId) return;
  if (res && !res.ok) setStatus(refusalText(res), true);
  await refreshInstances();
  renderScreenAdd();
  if (!res?.ok) return;
  setStatus(t('화면을 더했습니다: {id} \'{title}\'', { id: res.instance, title }));
  // 새 화면으로 옮긴다. 옮기기가 거절되면 sendSwitch 가 그 까닭을 보이고 새 화면은 목록에 남는다
  await sendSwitch({ to: res.instance });
}

screenAddBtn.addEventListener('click', () => toggleScreenAdd());
screenAddMenu.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeScreenAdd();
  }
});
// 목록 밖을 누르면 닫는다
document.addEventListener('pointerdown', (e) => {
  if (screenAddOpen && !screenAddWrap.contains(e.target) && !screenAddBtn.contains(e.target)) closeScreenAdd(false);
});

function togglePick(id, on) {
  if (on) picked.add(id);
  else picked.delete(id);
  renderInstances();
}

function clearPicks() {
  if (pickMode) setPickMode(false);
}

/** 고르기 띠. 고른 화면 수와 [지우기], [옮기기], [그룹으로], [취소] 다. [그룹으로] 는 그룹을 고르는 메뉴를 띠 아래에 연다. */
function renderPickBar(s, groups) {
  pickBar.hidden = !pickMode;
  if (!pickMode) return pickBar.replaceChildren();
  const chosen = s.instances.filter((i) => picked.has(i.id));
  const none = chosen.length === 0;
  const parts = [
    h('span', { class: 'pick-count', 'data-pick-count': String(chosen.length) }, t('{count}개 고름', { count: chosen.length })),
    button(tIn('screen', '지우기'), () => removeScreens(chosen, s), 'view-btn', { 'data-pick-remove': '', disabled: none }),
    button(t('옮기기'), () => moveScreens(chosen, s), 'view-btn', { 'data-pick-move': '', disabled: none }),
    button(t('그룹으로'), () => toggleGroupMenu('pick'), 'view-btn', { 'data-pick-group': '', disabled: none, 'aria-expanded': String(groupMenuFor === 'pick') }),
    button(t('취소'), () => setPickMode(false), 'view-btn', { 'data-pick-cancel': '' }),
  ];
  if (groupMenuFor === 'pick' && !none) parts.push(groupMenu(chosen.map((i) => i.id), null, groups));
  pickBar.replaceChildren(...parts);
}

/** 여러 화면 지우기의 화면 하나가 걸린 까닭(032 43.2절 6번). 지우기 하나의 까닭과 같은 글이다. */
function refusedText(r, s) {
  const title = s.instances.find((i) => i.id === r.instance)?.title ?? r.instance;
  const why =
    r.reason === 'referenced_by'
      ? t('남는 화면의 {list} 가 이 화면을 가리킵니다', { list: (r.referencedBy ?? []).map((x) => x.record).join(', ') })
      : r.reason === 'link_instance'
        ? t('외부 연결 화면은 보관 작업으로 옮기지 않습니다. 지우세요')
        : r.reason === 'plugin_missing'
          ? t('이 화면의 플러그인이 이 컴퓨터에 없거나 데이터 버전이 달라 옮기지 못합니다')
          : screenRefusal({ reason: r.reason, openGenerations: r.openGenerations, details: { links: r.links } }, false);
  return `${title}(${r.instance}): ${why}`;
}

/**
 * 여러 화면 지우기(032 43.2절 6번). 묻고 보낸다. 하나라도 걸리면 코어는 아무것도 지우지 않고 걸린 화면과 까닭을 모두 돌려준다. 지금 고치는 화면이
 * 들어 있으면 그 화면만 빼고 할지 묻고, AI 가 끝내지 않은 생성이 있으면 함께 닫을지 묻는다(41.9절). 나머지 까닭은 상태 줄에 보인다.
 */
async function removeScreens(list, s) {
  if (screenActiveBusy || !documentId || !list.length) return;
  const doc = documentId;
  const yes = await confirmDialog(t('화면 {count}개를 지웁니다. 화면의 내용은 지워지지 않고 아래 \'지운 화면\' 에 남아 언제든 되살릴 수 있습니다', { count: list.length }), list.map((i) => `${i.title}(${i.id})`), { ok: tIn('screen', '지우기') });
  if (!yes || doc !== documentId) return;
  let ids = list.map((i) => i.id);
  let close = false;
  for (let round = 0; round < 3 && ids.length; round += 1) {
    const res = await sendRemoveMany(ids, close);
    if (!res || doc !== documentId) return;
    if (res.ok) {
      setStatus(t('화면 {count}개를 지웠습니다. 아래 \'지운 화면\' 에서 되살릴 수 있습니다', { count: ids.length }));
      clearPicks();
      return;
    }
    const refused = res.reason === 'instances_refused' ? (res.details?.refused ?? []) : [];
    if (!refused.length) return setStatus(screenRefusal(res, false), true, true);
    const editing = refused.find((r) => r.reason === 'editing_instance');
    const others = refused.filter((r) => r.reason !== 'editing_instance' && r.reason !== 'generation_open');
    if (others.length) return setStatus(t('지우지 않았습니다. {list}', { list: refused.map((r) => refusedText(r, s)).join('. ') }), true, true);
    if (editing) {
      const title = s.instances.find((i) => i.id === editing.instance)?.title ?? editing.instance;
      const skip = await confirmDialog(t('지금 고치는 화면 \'{title}\' 은 지울 수 없습니다. 그 화면만 빼고 지울까요?', { title }), [], { ok: t('빼고 지우기') });
      if (!skip || doc !== documentId) return;
      ids = ids.filter((id) => id !== editing.instance);
      continue;
    }
    const count = refused.reduce((n, r) => n + (r.openGenerations?.length ?? 0), 0);
    const again = await confirmDialog(t('AI 가 이 화면들에서 시작하고 끝내지 않은 결과물 만들기가 {count}개 있습니다. 지우면 함께 닫히고, AI 는 그것을 끝낼 수 없습니다. 지울까요?', { count }), [], { ok: tIn('screen', '지우기') });
    if (!again || doc !== documentId) return;
    close = true;
  }
}

/** 여러 화면 지우기를 보낸다(POST instance-active 의 instances). */
async function sendRemoveMany(ids, closeGenerations) {
  const base = latestRev ?? currentBase();
  if (!base) {
    setStatus(t('화면을 다 그린 뒤 다시 누르세요'), true);
    return null;
  }
  screenActiveBusy = true;
  try {
    return await api(`/api/documents/${encodeURIComponent(documentId)}/instance-active`, { method: 'POST', body: JSON.stringify({ requestId: newRequestId(), base, instances: ids, active: false, ...(closeGenerations ? { closeGenerations: true } : {}) }) });
  } catch (err) {
    setStatus(err.message, true);
    return null;
  } finally {
    screenActiveBusy = false;
    menuKey = null;
    refreshInstances();
  }
}

/**
 * 보관 작업으로 옮기기(032 43.3절, 43.4절). 확인 창 하나로 묻는다. 처음 옮길 때는 보관 작업을 새로 만들고, 저장소가 여럿이면 어느 저장소에 만들지
 * 고른다(기본은 이 작업의 저장소). 지금 고치는 화면이 들어 있으면 빼고 할지 묻는다. 보관 작업에 넣은 뒤 이 작업에서 빼지 못하면 [다시] 를 묻고,
 * 같은 요청(같은 moveId)으로 다시 보낸다. 코어는 이미 넣은 것을 알고 건너뛴다.
 */
async function moveScreens(list, s) {
  if (screenActiveBusy || !documentId || !list.length) return;
  const doc = documentId;
  let info = null;
  try {
    info = await api(`/api/documents/${encodeURIComponent(doc)}/archive`);
  } catch (err) {
    return setStatus(err.message, true);
  }
  if (doc !== documentId || info?.ok === false) return info && setStatus(refusalText(info), true);
  const docTitle = workTitleOf(doc);
  const names = list.map((i) => `${i.title}(${i.id})`);
  let select = null;
  if (!info.archive && (info.storages ?? []).length > 1) {
    select = h('select', { 'data-archive-storage': '', 'aria-label': t('보관 작업을 만들 저장소') },
      ...info.storages.map((st) => h('option', { value: st.name, ...(st.name === info.storage ? { selected: true } : {}) }, storageLabelOf(st.name))));
  }
  const text = info.archive
    ? t('화면 {count}개를 보관 작업 \'{archive}\' 으로 옮깁니다. 이 작업에서는 빠지고, 보관 작업에서 읽고 고칠 수 있습니다', { count: list.length, archive: info.archive.title })
    : t('화면 {count}개를 보관 작업으로 옮깁니다. 보관 작업 \'{archive}\' 을 새로 만듭니다. 이 작업에서는 빠지고, 보관 작업에서 읽고 고칠 수 있습니다', { count: list.length, archive: t('{title} (archive)', { title: docTitle }) });
  const extra = select ? h('label', null, t('보관 작업을 만들 저장소'), select) : null;
  const yes = await confirmDialog(text, names, { ok: t('옮기기'), danger: false, ...(extra ? { extra } : {}) });
  if (!yes || doc !== documentId) return;
  let ids = list.map((i) => i.id);
  const storage = select ? select.value : undefined;
  for (let round = 0; round < 3 && ids.length; round += 1) {
    const base = latestRev ?? currentBase();
    if (!base) return setStatus(t('화면을 다 그린 뒤 다시 누르세요'), true);
    const body = { requestId: newRequestId(), base, instances: ids, moveId: `mv-${newRequestId()}`, ...(storage && storage !== info.storage ? { storage } : {}) };
    const res = await sendMove(body);
    if (!res || doc !== documentId) return;
    if (res.ok) {
      setStatus(t('화면 {count}개를 보관 작업 \'{archive}\' 으로 옮겼습니다', { count: ids.length, archive: info.archive?.title ?? t('{title} (archive)', { title: docTitle }) }));
      clearPicks();
      loadHome().catch(() => undefined);
      return;
    }
    const refused = res.reason === 'instances_refused' ? (res.details?.refused ?? []) : [];
    const editing = refused.find((r) => r.reason === 'editing_instance');
    if (editing && refused.length === 1) {
      const title = s.instances.find((i) => i.id === editing.instance)?.title ?? editing.instance;
      const skip = await confirmDialog(t('지금 고치는 화면 \'{title}\' 은 옮길 수 없습니다. 그 화면만 빼고 옮길까요?', { title }), [], { ok: t('빼고 옮기기'), danger: false });
      if (!skip || doc !== documentId) return;
      ids = ids.filter((id) => id !== editing.instance);
      continue;
    }
    return setStatus(refused.length ? t('옮기지 않았습니다. {list}', { list: refused.map((r) => refusedText(r, s)).join('. ') }) : moveRefusal(res), true, true);
  }
}

/** 옮기기를 보낸다. 보관 작업에 넣은 뒤 이 작업에서 빼지 못했으면(저장소가 바빴거나 연결이 끊겼다) [다시] 를 묻고 같은 요청을 다시 보낸다. */
async function sendMove(body) {
  const doc = documentId;
  for (;;) {
    screenActiveBusy = true;
    let res = null;
    let failed = null;
    try {
      res = await api(`/api/documents/${encodeURIComponent(doc)}/archive`, { method: 'POST', body: JSON.stringify(body) });
    } catch (err) {
      failed = err.message;
    } finally {
      screenActiveBusy = false;
      menuKey = null;
      refreshInstances();
    }
    const retry = failed !== null || (res && !res.ok && (res.error === 'STORE_BUSY' || res.error === 'STALE_BASE' || res.reason === 'base_unknown'));
    if (!retry || doc !== documentId) return res;
    const again = await confirmDialog(t('옮기기를 끝내지 못했습니다({message}). 보관 작업에 넣은 사본은 그대로 있습니다. 다시 할까요?', { message: failed ?? moveRefusal(res) }), [], { ok: t('다시'), danger: false });
    if (!again || doc !== documentId) return null;
    // 기준이 늦었으면 새 기준으로 보낸다. moveId 는 그대로라 코어는 보관 작업에 이미 넣은 것을 건너뛴다
    if (res?.error === 'STALE_BASE' || res?.reason === 'base_unknown') body = { ...body, requestId: newRequestId(), base: latestRev ?? currentBase() };
  }
}

/** 옮기기의 거절 글. */
function moveRefusal(res) {
  if (res?.reason === 'changed_during_move') return t('옮기는 동안 화면이 바뀌어 이 작업에서 빼지 않았습니다. 보관 작업에는 바뀌기 전의 사본이 남았습니다. 다시 옮기세요');
  if (res?.reason === 'archive_work') return t('보관 작업의 화면은 다른 보관 작업으로 옮기지 않습니다');
  if (res?.reason === 'moved') return t('이미 보관 작업으로 옮긴 화면입니다');
  return refusalText(res);
}

// 화면 지우기와 되살리기(032 41절). 지우기는 확인 창을 띄운 뒤 보내고, 되살리기는 바로 보낸다. 거절은 그 까닭을 상태 줄에 보인다.
let screenActiveBusy = false;

/** 화면을 지우지 않는 까닭(032 41.2절). 코어의 글과 같고, 영어 화면은 reason 으로 같은 뜻의 글을 고른다. */
function screenRefusal(res, active) {
  const known = {
    editing_instance: t('지금 고치는 화면은 지울 수 없습니다. 먼저 다른 화면으로 옮긴 뒤 지우세요'),
    last_instance: t('작업에 화면이 하나는 있어야 합니다'),
    pending_changes: t('AI 나 사람이 이 화면에서 아직 합치지 않은 변경이 있습니다'),
    open_conflicts: t('풀리지 않은 부딪힘이 있습니다'),
    switch_pending: t('이 화면을 옮기는 제안이 진행 중입니다'),
    generation_open: t('AI 가 이 화면에서 시작하고 끝내지 않은 결과물 만들기가 {count}개 있습니다', { count: res.openGenerations?.length ?? 0 }),
    transmission_running: t('이 연결로 보낸 요청이 아직 끝나지 않았습니다'),
  }[res.reason];
  if (known) return known;
  if (active && res.error === 'INCOMPATIBLE_VERSION') return t('이 화면의 플러그인이 이 컴퓨터에 없거나 데이터 버전이 달라 되살릴 수 없습니다');
  return refusalText(res);
}

/** 다른 화면에서 시작한 링크가 있어 지우지 않은 까닭(rawdev 2026-12-13). 링크를 지우는 버튼은 화면에 없으므로 AI 에게 말하라고 적는다. */
function linkedFromText(links) {
  const all = Array.isArray(links) ? links : [];
  const title = (id) => instancesState?.instances?.find((i) => i.id === id)?.title ?? id;
  const list = all.slice(0, 3).map((l) => `${l.link}${l.label ? ` "${l.label}"` : ''} (${title(l.screen)})`).join(', ');
  return t('다른 화면에서 이것을 가리키는 링크가 {count}개 있어 지우지 않았습니다: {list}. 지우려면 먼저 AI 에게 그 링크를 지워 달라고 하세요', { count: all.length, list: all.length > 3 ? `${list}, ...` : list });
}

/**
 * 코어의 거절 글. 코어의 글은 영어다(rawdev 2026-11-30, 999 4.2절). 사람의 화면에 보이는 거절 가운데 reason 이 있는 것은 화면의 언어로
 * 같은 뜻의 글을 고르고, 모르는 reason 이면 코어의 글을 그대로 보인다.
 */
function refusalText(res) {
  const d = res?.details && typeof res.details === 'object' ? res.details : {};
  const known = {
    // 커서를 쥔 AI 대화의 이름이 있으면 그 이름으로 적는다(032 33절 12번). 사람의 쓰기는 그 대화에 요청을 남긴다(032 47절 6-1번)
    cursor_with_ai: () =>
      cursorLabel(res.cursor)
        ? t('{label} 작업 중입니다. AI 에게 커서를 요청했고, AI 가 끝내면 커서가 비어 고칠 수 있습니다. 기다리지 않으려면 [강제로 가져오기] 를 누르고, 작업을 중지하려면 그 AI 대화창에서 AI 를 중지시킵니다. 메모는 지금도 쓸 수 있습니다', { label: cursorLabel(res.cursor) })
        : t('AI 작업 중입니다. AI 에게 커서를 요청했고, AI 가 끝내면 커서가 비어 고칠 수 있습니다. 기다리지 않으려면 [강제로 가져오기] 를 누르고, 작업을 중지하려면 AI 대화창에서 AI 를 중지시킵니다. 메모는 지금도 쓸 수 있습니다'),
    // 다른 사람이 쥐었다(032 47절 6번). 요청을 보냈고 그 사람이 허락하면 커서가 온다
    cursor_with_other_person: () => t('{name} 님이 고치는 중입니다. {name} 님에게 커서를 요청했고, 허락하면 커서가 옵니다. 메모는 지금도 쓸 수 있습니다', { name: cursorPersonName(res.cursor) }),
    cursor_request_declined: () => t('{name} 님이 커서 요청을 거절했습니다. 다시 고치면 새 요청을 보냅니다', { name: cursorPersonName(res.cursor) }),
    receiver_gone: () => t('그 대화가 이미 닫혔습니다. 다른 대화를 고르세요'),
    cursor_request_unknown: () => t('그 요청이 이미 없습니다. 화면을 다시 읽습니다'),
    linked_from: () => linkedFromText(d.links),
    instance_inactive: () => t('지운 화면입니다. 되살린 뒤에 고칠 수 있습니다'),
    // 지운 화면을 목록에서 빼기(instances-and-switching.md 9절, rawdev 2026-12-19)
    unlisted: () => t('목록에서 뺀 화면이라 되살릴 수 없습니다. 작업 기록은 읽을 수 있습니다'),
    instance_active: () => t('지우지 않은 화면은 목록에서 빼지 않습니다. 먼저 지웁니다'),
    // 원격 참여자에게 막은 일(draft_participant_cursor.md 2.3절). 화면은 그 버튼을 숨기지만 주소를 직접 부르면 코어가 거절한다
    local_only: () => t('코어를 켠 컴퓨터의 사람과 AI 만 할 수 있습니다. 그 컴퓨터의 경로, 폴더, 저장소, 설치한 코드에 닿는 일이기 때문입니다'),
    // 작업마다 들어올 수 있는 원격 참여자(cursor.md 13절 10번). 코어를 켠 컴퓨터의 사람이 그 작업 위의 [참여자] 에서 켠다
    not_on_work_list: () => t('이 작업에 들어올 수 없습니다. 코어를 켠 컴퓨터의 사람이 작업마다 참여자를 켭니다'),
    // 화면 그룹과 보관 작업(032 43절)
    moved: () => t('보관 작업으로 옮긴 화면입니다. 보관 작업에서 엽니다'),
    group_name_taken: () => t('같은 이름의 그룹이 이미 있습니다'),
    group_unknown: () => t('그 그룹이 이 작업에 없습니다. 화면을 다시 읽습니다'),
    // 폴더 나무(instances-and-switching.md 8절 6번, rawdev 2026-12-17)
    group_too_deep: () => t('그룹은 {max}단계까지만 겹칠 수 있습니다. 안쪽 그룹까지 더하면 그보다 깊어지므로 하지 않았습니다', { max: d.max ?? GROUP_DEPTH_MAX }),
    group_cycle: () => t('그룹을 자기 안이나 자기 안쪽 그룹 안으로 옮길 수 없습니다'),
    duplicate_title: () => t('이 저장소에 같은 이름의 작업이 이미 있습니다'),
    // 작업의 휴지통(trash/trash.ts, rawdev 2026-12-11)
    in_trash: () => t('휴지통에 있는 작업입니다. 작업 목록 아래의 휴지통에서 되살린 뒤에 엽니다'),
    already_in_trash: () => t('이미 휴지통에 있는 작업입니다. 화면을 다시 읽습니다'),
    not_in_trash: () => t('휴지통에 없는 작업입니다. 화면을 다시 읽습니다'),
    purged: () => t('영구 삭제된 작업입니다. 열거나 되살릴 수 없습니다. 화면을 다시 읽습니다'),
    work_open: () => t('지금 이 작업을 연 화면이 있어 하지 않았습니다({names}). 그 화면에서 다른 작업을 열거나 화면을 닫은 뒤 다시 합니다', { names: (Array.isArray(d.names) ? d.names : []).join(', ') }),
    ai_cursor: () => t('AI 가 이 작업을 고치는 중이라(커서를 쥐고 있음) 하지 않았습니다. AI 가 끝낸 뒤나 커서를 가져온 뒤 다시 합니다'),
    archive_live: () => t('휴지통 밖에 이 작업의 보관 작업이 있어 영구 삭제하지 않았습니다. 보관 작업도 휴지통으로 옮기거나 이 작업을 되살립니다'),
    archive_in_trash: () => t('이 작업의 보관 작업이 휴지통에 있어 화면을 옮기지 않았습니다. 휴지통에서 보관 작업을 되살리거나 영구 삭제한 뒤 다시 옮깁니다'),
    advisory_not_pending: () => t('답할 알림이 없습니다. 화면을 다시 읽습니다'),
    advisory_changed: () => t('알림이 바뀌었습니다. 화면을 다시 읽고 답하세요'),
    // 질문함(questions.md 3절). 화면이 보낼 수 있는 것만 적는다
    question_unknown: () => t('그 질문이 이미 지워졌습니다'),
    question_input: () => t('글이 비었거나 너무 깁니다. 답은 4000자, 질문은 2000자까지 적을 수 있습니다'),
    question_no_assumption: () => t('가정이 없는 질문입니다. 답을 적어 주세요'),
    question_from_person: () => t('사람이 AI 에게 한 질문입니다. 덧붙일 것은 새 질문으로 남기세요'),
    question_screen_unknown: () => t('그 화면이 없어졌습니다. 다시 보내면 지금 화면의 질문으로 남습니다'),
    question_route: () => t('플러그인 화면에서는 질문에 답할 수 없습니다. 위쪽 줄의 [질문] 에서 답하세요'),
    // 메모함의 외부 결과 메모(memo/memo.ts). 화면이 먼저 보는 것과 같은 글이다
    external_link_invalid: () => t('링크는 http 나 https 주소만 받습니다'),
    image_type_unsupported: () => t('그림은 png, jpeg, webp, gif 만 붙일 수 있습니다. SVG 와 HTML 은 받지 않습니다'),
    image_too_large: () => t('그림은 2MB 까지 붙일 수 있습니다'),
    image_data_invalid: () => t('그림의 내용을 읽지 못했습니다'),
    image_content_mismatch: () => t('그림의 내용이 밝힌 형식과 다릅니다. 그림 파일을 다시 고르세요'),
    external_not_editable: () => t('외부 결과는 메모를 만들 때만 넣습니다. 바꾸려면 새 메모를 만들고 이 메모를 지웁니다'),
    // 작업 개요의 길이 한도(memo/memo.ts 의 BRIEF_MAX)
    brief_too_long: () => t('작업 개요는 {max}자까지 쓸 수 있습니다. 지금 글은 {length}자입니다', { max: d.max ?? '', length: d.length ?? '' }),
    // 외부 연결 화면의 사람이 고르는 설정(link/links.ts 의 chooseOption)
    person_option_unknown: () => t('그 값은 저장한 도구 설명에서 고를 수 있는 값이 아닙니다. 화면을 다시 읽고 고르세요'),
    // 작업 폴더(files/folder.ts, work-folder.md)
    folder_file_changed: () => t('작업 폴더의 {path} 가 AIC 의 기록과 다르게 바뀌어 하지 않았습니다. 위쪽 띠에서 어떻게 할지 고릅니다', { path: d.path ?? '' }),
    folder_file_missing: () => t('작업 폴더에 {path} 가 없어 하지 않았습니다. 위쪽 띠에서 어떻게 할지 고릅니다', { path: d.path ?? '' }),
    folder_not_set: () => t('이 컴퓨터에 작업 폴더가 정해지지 않아 폴더의 원본을 읽지 않았습니다. 위쪽 띠에서 폴더를 정합니다'),
    folder_missing: () => t('작업 폴더가 이 컴퓨터에 없습니다. 폴더를 되돌려 두거나 다시 정합니다'),
    folder_file_busy: () => t('작업 폴더의 파일이 계속 바뀌고 있습니다. 다른 프로그램이 다 쓴 뒤에 다시 합니다'),
    folder_path_unsafe: () => t('작업 폴더 밖을 가리키는 경로라 쓰지 않았습니다'),
    folder_too_broad: () => t('드라이브 맨 위나 사용자 폴더처럼 너무 넓은 폴더는 작업 폴더로 쓰지 않습니다. 이 작업만의 폴더를 고릅니다'),
    folder_has_data: () => t('AIC 의 데이터 폴더를 품은 폴더는 작업 폴더로 쓰지 않습니다. AIC DB 가 작업 폴더에 들어가지 않게 하려는 것입니다'),
    folder_in_data: () => t('AIC 의 데이터 폴더 안의 폴더는 작업 폴더로 쓰지 않습니다'),
    folder_nested: () => t('다른 작업의 폴더와 같거나, 그 안이거나, 그것을 품은 폴더라 쓰지 않습니다. 한 폴더에는 한 작업만 둡니다'),
    folder_other_work: () => t('이 폴더의 .aic-work.json 에 다른 작업의 폴더라고 적혀 있어 쓰지 않습니다. 잘못 적힌 것이면 그 파일을 지우고 다시 정합니다'),
    folder_not_directory: () => t('폴더가 아니라 파일입니다'),
    folder_unavailable: () => t('이 코어는 작업 폴더를 쓰지 않습니다'),
    picker_busy: () => t('폴더 고르는 창이 이미 열려 있습니다. 그 창에서 고르거나 닫은 뒤 다시 누릅니다'),
    copy_superseded: () => t('뒤에 같은 이름으로 다른 것을 저장해 이 사본은 다시 쓰지 않았습니다. 저장한 파일 목록에서 다시 폴더에 저장합니다'),
    not_folder_copy: () => t('이 결과물은 이 컴퓨터의 작업 폴더에 저장한 사본이 없습니다'),
    secret_file: () => t('키나 비밀번호가 들 수 있는 파일이라 받지 않았습니다(.env, 키 파일, .git 이나 .ssh 같은 폴더 안의 파일). 비밀이 없는 파일이면 이름을 바꿔 다시 넣습니다'),
    // 화면의 downloadFile(files/files.ts 의 download)
    file_not_used: () => t('이 화면이 쓰지 않는 파일 {file} 은 내려받지 않습니다. 화면은 자기 record 가 가리키는 파일만 내려받습니다', { file: d.file }),
    original_removed: () => (d.deleted ? t('{fileName} 의 원본을 지워서 내려받을 수 없습니다', { fileName: d.fileName }) : t('{fileName} 의 원본이 이 컴퓨터에 없어 내려받을 수 없습니다', { fileName: d.fileName })),
    // 플러그인 화면에서 외부 연결 시작(link/external.ts, 032 44절)
    no_connect: () => t('이 플러그인의 manifest 에 그 이름으로 만들 연결이 없습니다'),
    connection_name_taken: () => t('이 컴퓨터에 같은 이름의 연결 {connection} 이 다른 주소로 있습니다. 사람이 쓴 연결 정의 파일(connections.json)은 덮지 않습니다. 그 연결의 이름을 바꾸거나 지운 뒤 다시 연결합니다', { connection: d.connection }),
    connections_file_invalid: () => t('연결 정의 파일(connections.json)을 읽거나 쓰지 못해 아무것도 쓰지 않았습니다. 파일을 고친 뒤 다시 연결합니다'),
    confirm_required: () => t('연결을 만들기 전에 확인 창에서 [연결] 을 눌러야 합니다'),
    messages_unreadable: () => t('플러그인의 메시지 표 파일 {file} 을 읽지 못해 연결을 만들지 않았습니다', { file: d.file }),
    not_sent: () => t('외부 도구에 연결하지 못했습니다. 까닭은 외부 연결 화면에 있습니다'),
    no_response: () => t('외부 도구가 시간 안에 답하지 않았습니다. 까닭은 외부 연결 화면에 있습니다'),
    invalid_response: () => t('외부 도구의 응답이 약속한 모양이 아닙니다'),
    unsupported_protocol: () => t('외부 도구가 AIC 가 아는 프로토콜 버전을 모릅니다'),
    // 중개기(link/relay.ts, relay.md)
    no_relay: () => t('이 플러그인의 manifest 에 그 이름의 중개기 항목이 없습니다'),
    action_not_declared: () => t('{action} 은 이 플러그인의 manifest 에 밝힌 중개기 action 이 아닙니다', { action: d.action }),
    action_unknown: () => t('중개기에 {action} 이 없습니다', { action: d.action }),
    tool_not_picked: () => t('사람이 이 플러그인에 도구 {action} 을 고르지 않았습니다', { action: d.action }),
    input_invalid: () => t('입력이 {action} 의 입력 모양에 맞지 않습니다: {problem}', { action: d.action, problem: d.problem ?? '' }),
    input_schema_invalid: () => t('중개기가 밝힌 {action} 의 입력 모양을 읽지 못했습니다', { action: d.action }),
    approval_required: () => t('사람이 아직 이 중개기를 허락하지 않았습니다'),
    approval_changed: () => t('허락한 뒤 중개기가 바뀌었습니다. 다시 확인해야 합니다'),
    screen_closed: () => t('이 작업의 화면이 열려 있지 않아 중개기를 부르지 않았습니다'),
    relay_undefined: () => t('이 컴퓨터에 중개기 연결 {connection} 이 없습니다. 중개기를 설치하고 connections.json 에 "relay": true 인 표준 입출력 연결로 적어야 합니다', { connection: d.connection }),
    not_relay: () => t('연결 {connection} 은 중개기로 표시되지 않았습니다. 사람이 connections.json 에 "relay": true 를 적어야 플러그인 화면이 부를 수 있습니다', { connection: d.connection }),
    relay_unreachable: () => t('중개기 {connection} 를 실행하지 못했습니다', { connection: d.connection ?? '' }),
    relay_invalid: () => t('중개기가 약속한 모양으로 답하지 않았습니다'),
    relay_rate_limited: () => t('중개기를 지난 1시간에 한도({limit}번)만큼 불렀습니다. {retryAfter}초 뒤에 다시 부릅니다', { limit: d.limit, retryAfter: res.retryAfter }),
    response_too_large: () => t('응답이 크기 한도(4MB)를 넘어 읽지 않았습니다'),
    relay_timeout: () => t('중개기가 시간 안에 답하지 않아 호출을 취소했습니다'),
    relay_cancelled: () => t('중개기 호출을 취소했습니다'),
    // 코어가 중개기의 오류 출력을 남긴 파일과 종료 코드를 details 에 싣는다(relay.md 13절 15번, rawdev 2026-12-09)
    relay_closed: () => [
      t('중개기 프로세스가 답하기 전에 끝났습니다'),
      Number.isInteger(d.exitCode) ? t('종료 코드는 {code} 입니다', { code: d.exitCode }) : null,
      typeof d.log === 'string' && d.log ? t('오류 출력은 AIC 데이터 폴더의 {log} 에 있습니다', { log: d.log }) : null,
    ].filter(Boolean).join('. '),
    relay_protocol_error: () => t('중개기가 MCP 프로토콜 오류로 답했습니다'),
    relay_error: () => t('중개기가 {error} 로 답했습니다', { error: res.error }),
    tools_required: () => t('도구를 하나 이상 골라야 합니다'),
    tool_unknown: () => t('manifest 와 서버 양쪽에 있는 도구만 고를 수 있습니다'),
    // 여러 AI 대화의 토론에서 사람이 누른 것(turns/turns.ts)
    turn_waiting: () => t('이 작업에는 이미 기다리거나 진행 중인 토론이 있습니다'),
    turn_talk_unknown: () => t('고른 앞 토론의 기록이 이 작업에 없어 시작하지 않았습니다. 창을 닫았다가 다시 열고 고르세요'),
    turn_talk_empty: () => t('처음 말씀이 없어 시작하지 않았습니다'),
    turn_talk_not_saved: () => t('AIC 가 앞 토론의 기록을 아직 저장하지 못해 새 토론을 시작하지 않았습니다. 잠시 뒤에 다시 누르세요. 계속 그러면 이 작업의 저장소에 접속되는지 확인하세요'),
    // 도는 토론에서는 [다시 넣기] 의 거절이다
    turn_chat_busy: () => (turnsNow?.state === 'running' ? t('그 AI 의 대화가 다른 작업의 토론에 참가하고 있어 다시 넣지 않았습니다. 그 토론이 끝난 뒤에 다시 누르세요') : t('고른 대화 가운데 다른 토론에 참가하는 대화가 있습니다. 다른 대화를 고르세요')),
    turn_chat_taken: () => t('그 대화는 이 토론에서 이미 다른 역할을 맡았습니다'),
    turn_chat_gone: () => t('고른 대화 가운데 닫힌 대화가 있습니다. 목록을 보고 다시 고르세요'),
    turn_name_person: () => t('이 작업에 있는 사람의 이름은 역할 이름으로 쓸 수 없습니다'),
    turn_not_saved: () => t('AIC 가 토론을 파일에 적지 못해 아무것도 바꾸지 않았습니다. 디스크의 남은 공간을 확인하세요'),
    turn_not_ready: () => t('아직 준비되지 않은 AI 가 있어 시작하지 않았습니다'),
    turn_changed: () => t('그사이 토론이 바뀌어 하지 않았습니다. 바뀐 것을 보고 다시 누르세요'),
    turn_started: () => t('이미 시작한 토론입니다'),
    turn_not_started: () => t('아직 시작하지 않은 토론입니다'),
    turn_ended: () => t('이미 끝난 토론입니다'),
    turn_last_member: () => (turnsNow?.state === 'running' ? t('마지막 하나는 뺄 수 없습니다. 토론을 끝내려면 [멈추기] 를 누르세요') : t('마지막 하나는 뺄 수 없습니다. 하지 않으려면 [안 하기] 를 누르세요')),
    turn_member_out: () => t('그 AI 는 이미 토론에서 빠졌습니다'),
    turn_not_waiting: () => t('지금은 그 AI 의 답을 기다리고 있지 않아 건너뛰지 않았습니다'),
    turn_only_discussion: () => t('공동 작업에서는 차례를 건너뛰거나 빠진 AI 를 다시 넣을 수 없습니다'),
    turn_not_out: () => t('그 AI 는 이미 토론에 들어 있습니다'),
    turn_no_rounds: () => t('그 AI 는 답할 횟수를 모두 써서 다시 넣지 않았습니다'),
    turn_rounds_changed: () => t('그사이 횟수가 바뀌어 더하지 않았습니다. 지금 횟수를 보고 다시 누르세요'),
    // 함께 작업(joint-work.md)
    turn_make_unseen: () => t('이 화면이 옛 버전이라 어떤 작업을 하는지 보여 주지 못합니다. 화면을 새로 고친 뒤 다시 시작하세요'),
    turn_folder: () => (turnsNow?.background ? t('선택한 폴더를 사용할 수 없습니다. 이 컴퓨터의 프로젝트 폴더를 확인하거나 읽기 허락을 끄세요.') : t('작업할 폴더를 쓸 수 없습니다. 요청한 AI 에게 폴더를 다시 정해 달라고 하세요')),
    background_folder_changed: () => t('폴더가 달라졌습니다. 실제 경로를 다시 확인하세요.'),
    background_permissions: () => t('역할에 허락할 수 없는 항목이 있습니다. 프로그램과 권한을 다시 확인하세요.'),
    // 백그라운드 참가자(turns/background.ts)
    turn_background_make: () => t('백그라운드 AI 는 의견만 낼 수 있어 공동 작업을 맡지 못합니다. 열려 있는 대화를 고르세요'),
    turn_background_missing: () => t('지금 그 AI 를 백그라운드에서 실행할 수 없습니다. 이 컴퓨터에 설치하고 로그인했는지 확인하세요'),
    turn_background_model: () => t('고른 모델이나 강도를 지금 쓸 수 없습니다. 모델과 강도를 다시 고르세요'),
    turn_not_failed: () => t('이미 다시 하고 있거나 차례가 끝났습니다'),
    turn_job_role: () => t('그사이 역할이 바뀌어 시작하지 않았습니다. 창을 닫았다가 다시 여세요'),
    // 저장한 토론 팀(turns/teams.ts)
    team_unreadable: () => t('저장한 팀의 파일(teams.json)을 읽을 수 없어 아무것도 바꾸지 않았습니다'),
    team_not_saved: () => t('AIC 가 팀을 파일에 적지 못해 아무것도 바꾸지 않았습니다. 디스크의 남은 공간을 확인하세요'),
    team_full: () => t('팀은 30개까지 저장합니다. 토론을 시작하는 창에서 쓰지 않는 팀을 불러오고 [팀으로 저장] 을 누르면 [팀 지우기] 가 있습니다. 여기에 적은 것은 돌아가도 남아 있습니다'),
    team_gone: () => t('이 이름의 팀이 이미 없습니다. 창을 닫았다가 다시 여세요'),
    team_job_empty: () => t('맡은 일이 빈 역할이 있어 저장하지 않았습니다. 맡은 일을 적으세요'),
    team_role_app: () => t('앱의 이름만으로는 무슨 역할인지 알 수 없습니다. 하는 일을 알 수 있는 이름으로 바꾸세요'),
    team_role_same: () => t('역할 이름은 서로 달라야 합니다.'),
    team_invalid: () => t('팀을 저장하지 못했습니다. 이름에 따옴표나 화면에 보이지 않는 글자가 있는지, 글이 너무 길지 않은지 보세요'),
    relay_busy: () => t('다른 중개기 확인 창이 열려 있습니다. 답한 뒤 다시 부릅니다'),
    ...STORAGE_REFUSALS(d),
    ...TRANSFER_REFUSALS(d),
  }[res?.reason];
  return known ? known() : (res?.summary ?? res?.error);
}

/**
 * 저장소 화면의 거절(store/storages.ts, store/folders.ts 의 reason). 코어의 글은 영어이고 화면은 reason 과 details 의 값으로 고른 언어의 글을
 * 만든다(999 4.2절, rawdev 2026-11-30). details 의 message 는 드라이버나 디스크가 준 글이라 그대로 붙인다.
 */
const STORAGE_REFUSALS = (d) => ({
  name_required: () => t('저장소 이름을 적어 주세요'),
  name_too_long: () => t('저장소 이름은 {max}자까지입니다', { max: d.max }),
  name_bad_characters: () => t('저장소 이름에는 줄바꿈 같은 글자를 넣을 수 없습니다'),
  name_taken: () => t('저장소 이름 "{name}" 은 이미 있습니다. 다른 이름을 적어 주세요', { name: d.name }),
  folder_required: () => t('폴더를 골라 주세요'),
  folder_missing: () => t('폴더 {folder} 이 없습니다. 있는 폴더를 골라 주세요', { folder: d.folder }),
  default_folder: () => t('이 폴더는 기본 저장소입니다. 목록에서 "{local}" 을 고르세요', { local: t('로컬') }),
  folder_taken: () => t('이 폴더는 이미 저장소 "{name}" 입니다', { name: storageLabelOf(d.name) }),
  // AppData 아래 폴더(rawdev 2026-12-08). Store 에서 설치한 앱이 사본을 따로 만들어 저장소가 둘로 나뉘므로 [그래도 쓰기] 는 없다
  appdata_folder: () => t('폴더 {folder} 은 AppData 아래에 있어 쓸 수 없습니다. Microsoft Store 에서 설치한 앱(Claude 데스크톱 같은 것)이 이 폴더의 사본을 따로 만들 수 있기 때문입니다. AppData 밖의 폴더를 고르세요', { folder: d.folder }),
  folder_open_failed: () => t('폴더 {folder} 에 저장소를 열지 못했습니다: {message}', { folder: d.folder, message: d.message }),
  dsn_taken: () => t('이 접속 주소의 데이터베이스는 이미 목록에 있습니다'),
  dsn_required: () => t('접속 주소를 넣어 주세요'),
  dsn_format: () => t('접속 주소는 postgresql:// 이나 postgres:// 로 시작합니다'),
  connect_failed: () => t('접속하지 못했습니다({place}): {message}', { place: d.place, message: d.message }),
  add_failed: () => t('저장소를 더하지 못했습니다: {message}', { message: d.message }),
  not_listed: () => t('저장소 {name} 이 목록에 없습니다', { name: storageLabelOf(d.name) }),
  folder_gone: () => t('폴더가 없습니다. 지워졌거나 옮겨졌습니다'),
  dsn_not_saved: () => t('접속 주소가 비밀 파일에 없습니다. 다시 넣어 주세요'),
  dsn_change_failed: () => t('접속 주소를 바꾸지 못했습니다: {message}', { message: d.message }),
  // MySQL 과 SQL Server 의 로그인(032 45.2절)
  login_failed: () => t('로그인하지 못했습니다({place}). 사용자와 비밀번호를 확인하세요: {message}', { place: d.place, message: d.message }),
  server_too_old: () => t('이 서버는 AIC 가 쓰기에 버전이 낮습니다({place}): {message}', { place: d.place, message: d.message }),
  kind_unknown: () => t('MySQL 이나 SQL Server 를 고르세요'),
  host_required: () => t('서버 주소를 적어 주세요'),
  host_bad: () => t('서버 주소 칸에는 서버 주소만 적습니다. 포트는 포트 칸에 적으세요'),
  port_bad: () => t('포트는 1부터 65535 까지의 수입니다'),
  user_required: () => t('사용자를 적어 주세요'),
  database_required: () => t('데이터베이스를 고르거나 적어 주세요'),
  database_bad: () => t('데이터베이스 이름이 너무 길거나 줄바꿈 같은 글자가 있습니다'),
  database_taken: () => t('이 데이터베이스는 이미 목록에 있습니다'),
  login_not_saved: () => t('로그인 정보가 비밀 파일에 없습니다. 다시 로그인해 주세요'),
  login_change_failed: () => t('로그인을 바꾸지 못했습니다: {message}', { message: d.message }),
  reopen_failed: () => t('다시 열지 못했습니다: {message}', { message: storageErrorText({ error: d.message, errorReason: d.why }) }),
  default_not_removable: () => t('기본 저장소는 목록에서 빼지 않습니다'),
  has_documents: () => t('저장소 "{name}" 에 작업이 {documents}개 있습니다', { name: storageLabelOf(d.name), documents: d.documents }),
  storage_closed: () => t('저장소 {name} 을 열지 못했습니다. 전체 설정에서 다시 연 뒤 해 보세요', { name: storageLabelOf(d.name) }),
  folder_unreadable: () => t('폴더 {folder} 을 열지 못했습니다. 경로를 확인하세요', { folder: d.folder }),
  folder_slow: () => t('폴더 {folder} 이 {seconds}초 안에 답하지 않았습니다. 잠든 디스크나 끊긴 네트워크 드라이브일 수 있으니 잠시 뒤 다시 여세요', { folder: d.folder, seconds: d.seconds }),
});

/** 내보내기와 가져오기의 거절(store/transfer.ts 의 reason, 받는 파일의 한도). zip 의 검사 글은 여럿이라 화면에는 까닭 둘로만 보인다. */
const TRANSFER_REFUSALS = (d) => ({
  zip_damaged: () => t('zip 파일을 읽지 못했습니다. 잘렸거나 손상된 파일이거나, AIC 의 작업 내보내기로 만든 zip 이 아닙니다'),
  zip_too_large: () => t('zip 파일이 크기나 개수의 한도를 넘습니다'),
  zip_not_work: () => t('zip 안의 {name} 이 AIC 작업 파일이 아닙니다', { name: d.name }),
  not_aic_file: () => t('AIC 저장소 파일이 아닙니다. [전체 내보내기] 나 aic export 로 만든 파일을 고르세요'),
  schema_newer: () => t('파일의 스키마 버전({version})이 이 저장소({want})보다 높습니다. 더 새 aic 로 내보낸 파일입니다. 이 컴퓨터의 aic 를 올린 뒤 가져오세요', { version: d.version, want: d.want }),
  schema_upgrade_failed: () => t('파일의 스키마 버전({version})을 이 저장소({want})에 맞게 올리지 못했습니다', { version: d.version, want: d.want }),
  no_works: () => t('파일에 작업이 없습니다'),
  participant_kind_differs: () => t('참여자 {participant} 가 이 저장소와 파일에서 종류가 다릅니다. 같은 id 의 다른 참여자라 가져오지 않습니다', { participant: d.participant }),
  import_check_failed: () => t('넣은 뒤 다시 읽은 것이 파일과 달라 넣은 것을 모두 버렸습니다'),
  export_check_failed: () => t('내보낸 뒤 다시 읽은 것이 저장소와 달라 파일을 만들지 않았습니다'),
  upload_too_large: () => t('파일이 한도({limitMb}MB)를 넘습니다', { limitMb: d.limitMb }),
  // 다른 컴퓨터에서 이어 하기 묶음(draft_work_handoff.md)
  handoff_bundle: () => t('다른 컴퓨터에서 이어 하기 묶음입니다. 작업 목록 위의 가져오기 버튼으로 넣으면 작업 폴더의 파일도 함께 풉니다'),
  handoff_damaged: () => t('묶음이 손상되었거나 꾸며진 것이라 받지 않았습니다: {why}', { why: d.why ?? '' }),
  handoff_newer: () => t('더 새 aic 로 만든 묶음입니다(형식 {version}). 이 컴퓨터의 aic 를 올린 뒤 가져오세요', { version: d.version }),
  not_handoff: () => t('다른 컴퓨터에서 이어 하기 묶음이 아닙니다'),
  handoff_password_needed: () => t('이 작업의 데이터베이스가 이 컴퓨터에 등록되어 있지 않습니다. 비밀번호를 넣으세요'),
  handoff_work_missing: () => t('작업 "{title}" 이 그 데이터베이스에 없어 가져오지 않았습니다', { title: d.title ?? '' }),
  handoff_work_trashed: () => t('작업 "{title}" 이 그 데이터베이스의 휴지통에 있습니다. 먼저 되살린 뒤 다시 가져오세요', { title: d.title ?? '' }),
  handoff_work_purged: () => t('작업 "{title}" 은 영구 삭제되어 이어 할 수 없습니다', { title: d.title ?? '' }),
  handoff_trashed: () => t('휴지통에 있는 작업이라 내보내지 않았습니다'),
  handoff_archive: () => t('보관 작업은 원래 작업 {original} 의 작업 폴더를 씁니다. 원래 작업을 내보내세요', { original: d.original ?? '' }),
  handoff_storage_unknown: () => t('저장소 {name} 의 접속 정보를 이 컴퓨터에서 찾지 못해 묶음을 만들지 않았습니다', { name: storageLabelOf(d.name) }),
  handoff_no_catalog: () => t('이 코어는 저장소를 더하지 않아 데이터베이스 서버의 작업을 이어 하지 못합니다'),
  handoff_no_folders: () => t('이 코어는 작업 폴더를 쓰지 않아 이 묶음을 다루지 못합니다'),
  handoff_upload_gone: () => t('올린 묶음이 없습니다. 파일을 다시 고르세요'),
  handoff_path_conflict: () => t('폴더의 {path} 가 묶음과 모양이 달라(파일과 폴더) 풀지 않았습니다', { path: d.path ?? '' }),
  no_space: () => t('디스크의 빈 공간이 모자랍니다. 필요한 크기 {needed}, 남은 크기 {free}', { needed: sizeText(d.needed ?? 0), free: sizeText(d.free ?? 0) }),
});

/** fetch 로 받은 거절(JSON 이면 out)의 글. 까닭을 알면 화면의 언어이고, 글이 없으면 응답 코드를 적는다. */
function coreFailText(out, res) {
  return (out ? refusalText(out) : undefined) ?? t('코어가 {status} 로 답했습니다', { status: res.status });
}

/** 저장소의 알림(StorageView 의 noteItems). 종류를 알면 화면의 언어이고, 옛 코어나 모르는 종류면 코어의 글(notes)이다. */
function storageNoteTexts(s) {
  const texts = s?.notes ?? [];
  if (!Array.isArray(s?.noteItems)) return texts;
  return s.noteItems.map((n, i) => {
    if (n?.kind === 'plugin_unavailable') return t('플러그인 {plugin} {version} 을 받지 못해 그 화면을 쓸 수 없습니다', { plugin: n.plugin, version: n.version });
    // 저장소에 적힌 곳이 이 컴퓨터의 등록 사이트가 아니라 받지 않은 플러그인(plugin-source-updates 4절). 사람이 곳을 확인하고 명령을 실행한다
    if (n?.kind === 'plugin_elsewhere') return t('플러그인 {plugin} {version} 은 이 컴퓨터가 쓰는 등록 사이트가 아닌 곳({address})에서 받는 것이라 저절로 받지 않았습니다. 그 곳을 확인한 뒤 이 명령으로 설치하세요: {command}', { plugin: n.plugin, version: n.version, address: n.address, command: n.command });
    if (n?.kind === 'plugin_from_file') return t('플러그인 {plugin} {version} 버전이 이 컴퓨터에 없습니다. 파일({address})로 설치했던 것이라 AIC 가 저절로 받을 수 없습니다. 그 화면을 쓰려면 그 묶음 파일을 구해 aic plugin install <파일> 로 설치하세요', { plugin: n.plugin, version: n.version, address: n.address });
    if (n?.kind === 'plugin_sha256_differs') return t('이 컴퓨터의 플러그인 {plugin} {version} 은 저장소에 적힌 묶음과 sha256 이 다릅니다. 만든 사람이 같은 버전을 다시 만들었거나 묶음이 바뀌었습니다. 쓰기 전에 확인하세요', { plugin: n.plugin, version: n.version });
    if (n?.kind === 'restarting') return t('받은 플러그인을 쓰려고 코어를 다시 켭니다');
    if (n?.kind === 'restart_needed') return t('받은 플러그인은 코어를 다시 켠 뒤에 쓸 수 있습니다');
    return texts[i] ?? '';
  });
}

/** 열지 못한 저장소의 까닭(StorageView 의 errorReason, error). 까닭을 알면 화면의 언어로, 모르면 코어가 준 글 그대로다. */
function storageErrorText(s) {
  if (s?.errorReason === 'folder_gone') return t('폴더가 없습니다. 지워졌거나 옮겨졌습니다');
  if (s?.errorReason === 'dsn_not_saved') return t('접속 주소가 비밀 파일에 없습니다. 전체 설정의 저장소 화면에서 다시 넣으세요');
  if (s?.errorReason === 'login_not_saved') return t('로그인 정보가 비밀 파일에 없습니다. 전체 설정의 저장소 화면에서 다시 로그인하세요');
  return s?.error ?? t('까닭 모름');
}

/**
 * 목록의 [지우기]. 화면의 내용은 지우지 않고 지운 화면 칸에 남는다고 묻고 보낸다. AI 가 이 화면에서 시작하고 끝내지 않은 생성이 있어
 * 거절되면(generation_open) 함께 닫힌다고 알려 다시 묻고, 확인하면 closeGenerations 로 다시 보낸다(032 41.9절 5번).
 */
async function removeScreen(inst) {
  if (screenActiveBusy || !documentId) return;
  const doc = documentId;
  const yes = await confirmDialog(t('화면 \'{title}\' 을 지웁니다. 화면의 내용은 지워지지 않고 아래 \'지운 화면\' 에 남아 언제든 되살릴 수 있습니다', { title: inst.title }), [], { ok: tIn('screen', '지우기') });
  if (!yes || doc !== documentId) return;
  const res = await sendInstanceActive(inst, false);
  if (res?.reason !== 'generation_open' || doc !== documentId) return;
  const count = res.openGenerations?.length ?? 0;
  const again = await confirmDialog(t('AI 가 이 화면에서 시작하고 끝내지 않은 결과물 만들기가 {count}개 있습니다. 지우면 함께 닫히고, AI 는 그것을 끝낼 수 없습니다. 화면 \'{title}\' 을 지울까요?', { count, title: inst.title }), [], { ok: tIn('screen', '지우기') });
  if (!again || doc !== documentId) return;
  await sendInstanceActive(inst, false, true);
}

/**
 * 지우기(active false)나 되살리기(true)를 보내고 코어의 답을 돌려준다. closeGenerations 없이 보낸 지우기가 generation_open 으로 거절되면 상태 줄에
 * 적지 않는다. 부른 쪽(removeScreen)이 다시 묻기 때문이다.
 */
async function sendInstanceActive(inst, active, closeGenerations = false) {
  if (screenActiveBusy || !documentId) return null;
  const doc = documentId;
  const base = latestRev ?? currentBase();
  if (!base) {
    setStatus(t('화면을 다 그린 뒤 다시 누르세요'), true);
    return null;
  }
  screenActiveBusy = true;
  let res = null;
  try {
    res = await api(`/api/documents/${encodeURIComponent(doc)}/instance-active`, { method: 'POST', body: JSON.stringify({ requestId: newRequestId(), base, instance: inst.id, active, ...(closeGenerations ? { closeGenerations: true } : {}) }) });
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    screenActiveBusy = false;
  }
  if (doc !== documentId) return res;
  const asking = res && !res.ok && res.reason === 'generation_open' && !active && !closeGenerations;
  if (res && !res.ok && !asking) setStatus(screenRefusal(res, active), true, true);
  else if (res?.ok) setStatus(active ? t('화면 {title}({id}) 을 되살렸습니다', { title: inst.title, id: inst.id }) : t('화면 {title}({id}) 을 지웠습니다. 아래 \'지운 화면\' 에서 되살릴 수 있습니다', { title: inst.title, id: inst.id }));
  menuKey = null;
  await refreshInstances();
  return res;
}

// 인스턴스 이름 바꾸기(032 24절). 옮기기 메뉴의 줄을 입력칸으로 바꾸고, Enter 나 [저장] 으로 보낸다. Esc 나 [취소] 는 되돌린다.
const INSTANCE_TITLE_MAX = 80;
let renameBusy = false;

function startRename(row, inst) {
  if (!row) return;
  const input = h('input', { type: 'text', value: inst.title, maxlength: String(INSTANCE_TITLE_MAX), 'data-rename-input': inst.id, 'aria-label': t('{id} 의 새 이름', { id: inst.id }) });
  const cancel = () => { menuKey = null; renderInstances(); };
  const save = () => sendRename(inst, input.value);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); save(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
  });
  row.replaceChildren(
    input,
    h('button', { type: 'button', class: 'view-btn', 'data-rename-save': inst.id, on: { click: save } }, t('저장')),
    h('button', { type: 'button', class: 'view-btn', 'data-rename-cancel': inst.id, on: { click: cancel } }, t('취소')),
  );
  input.focus();
  input.select();
}

async function sendRename(inst, value) {
  const title = value.trim();
  if (renameBusy || !documentId) return;
  if (title === '') return setStatus(t('이름을 적으세요'), true);
  if (title === inst.title) { menuKey = null; renderInstances(); return; }
  const base = latestRev ?? currentBase();
  if (!base) return setStatus(t('화면을 다 그린 뒤 다시 누르세요'), true);
  renameBusy = true;
  let res = null;
  try {
    res = await api(`/api/documents/${encodeURIComponent(documentId)}/instance-title`, { method: 'POST', body: JSON.stringify({ requestId: newRequestId(), base, instance: inst.id, title }) });
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    renameBusy = false;
  }
  if (res && !res.ok) setStatus(res.message ?? refusalText(res), true);
  else if (res) {
    // 코어의 요약은 AI 에게 가는 영어 글이라 화면은 보낸 값으로 글을 만든다(999 4.2절)
    setStatus(t('화면 이름을 바꿨습니다: {id} \'{from}\' 에서 \'{title}\' 로', { id: inst.id, from: inst.title, title }));
  }
  menuKey = null;
  await refreshInstances();
}

function renderBand() {
  renderCursorTop();
  // [화면 추가] 는 커서를 쥔 쪽에 따라 누르지 못한다. 띠를 다시 그릴 때마다 맞춘다
  renderScreenAdd();
  const p = instancesState?.proposal;
  const aiCursor = aiHoldsCursor();
  const cursor = instancesState?.cursor ?? null;
  // 사람이 쥔 커서도 띠에 보인다(032 47절). 다른 사람이 쥐었거나, 이 사람이 쥐고 요청을 받았을 때다
  const personBand = !aiCursor && (othersHoldCursor() || (iHoldCursor() && (cursor?.requests?.length ?? 0) > 0));
  // 쓰던 글이 있을 수 있는 화면을 그대로 두었으면 글이 남아 있다고 알린다
  const kept = keepsWriting();
  const key = JSON.stringify([p ?? null, conceptConflicts, aiCursor || personBand ? cursor : null, personBand ? iHoldCursor() : null, kept]);
  if (key === bandKey) return;
  bandKey = key;
  if (!p) {
    if (aiCursor) {
      // 커서가 AI 에게 있다(032 33절). 사람은 개념을 고치거나 화면을 옮기지 못하고, 기다리거나 강제로 가져온다. 맨 앞에 "AI 작업 중" 을
      // 눈에 띄게 보이고, AIC 는 AI 를 멈추지 못하므로 멈추려면 AI 대화창에서 중지시키라고 알린다(rawdev 2026-11-25). 사람이 고치려 해서
      // 그 대화에 요청을 남겼으면 AI 가 다음 응답에서 본다고 알린다(032 47절 6-1번)
      band.hidden = false;
      band.replaceChildren(
        h('span', { class: 'ai-working', 'data-cursor': 'working' }, aiWorkingText(cursor)),
        h(
          'span',
          { class: 'text' },
          cursor.requested
            ? t('커서를 요청했습니다. AI 가 다음 응답에서 요청을 보고, 끝내면 커서가 비어 고칠 수 있습니다. 작업을 중지하려면 AI 대화창에서 AI 를 중지시키세요.')
            : kept
              ? t('AI 가 고치고 있습니다. 쓰던 글은 이 화면에 남아 있습니다.')
              : t('끝나면 다시 고칠 수 있습니다. 작업을 중지하려면 AI 대화창에서 AI 를 중지시키세요. 메모는 지금도 쓸 수 있습니다.'),
        ),
        ...(kept && cursor.requested ? [h('span', { class: 'text' }, t('쓰던 글은 이 화면에 남아 있습니다.'))] : []),
        button(t('강제로 가져오기'), takeCursor, 'btn', { 'data-cursor': 'take', title: t('AI 를 기다리지 않고 지금 고칩니다. AI 는 하던 일을 멈추고 다시 읽습니다') }),
      );
      openWaitBox();
      return;
    }
    if (personBand) {
      band.hidden = false;
      band.replaceChildren(...personBandParts(cursor), ...(kept ? [h('span', { class: 'text' }, t('쓰던 글은 이 화면에 남아 있습니다.'))] : []));
      closeWaitBox();
      return;
    }
    band.hidden = true;
    band.replaceChildren();
    closeWaitBox();
    return;
  }
  const to = `'${p.toTitle}(${p.to})'`;
  const act = (action) => () => sendSwitch({ proposal: p.id, action });
  let text;
  let buttons;
  if (p.status === 'waiting_human' && p.proposedByKind === 'ai') {
    text = t('AI 가 {to} 로 옮기자고 합니다.{v2}', { to, v2: p.reason ? t(' 이유: {reason}', { reason: p.reason }) : '' });
    buttons = [button(t('옮기기'), act('agree'), 'btn primary'), button(t('그대로 두기'), act('decline'))];
  } else if (p.status === 'waiting_human') {
    // 사람이 시작한 제안에 AI 가 동의했지만, 그 사이 AI 가 바꾼 것을 사람이 아직 확인하지 않았다
    text = t('AI 가 {to} 로 옮기는 데 동의했습니다. 그 사이의 AI 변경을 확인한 뒤 누르세요.', { to });
    buttons = [button(t('옮기기'), act('agree'), 'btn primary'), button(t('취소'), act('cancel'))];
  } else if (p.status === 'waiting_ai') {
    text = t('{to} 로 옮기려고 AI 의 확인을 기다립니다.{v2}', { to, v2: p.aiAnswer && !p.aiAnswer.accept ? t(' AI 의 반대: {v1}', { v1: p.aiAnswer.reason ?? t('이유 없음') }) : '' });
    buttons = [button(t('그만 기다리기'), act('stop_waiting')), button(t('취소'), act('cancel'))];
  } else {
    text = t('부딪힘을 풀어야 옮길 수 있습니다.');
    buttons = [button(t('옮기기'), act('agree'), 'btn primary', conceptConflicts > 0 ? { disabled: true } : {}), button(t('취소'), act('cancel'))];
  }
  band.hidden = false;
  band.replaceChildren(h('span', { class: 'text' }, text), ...buttons);
  // 제안이 AI 의 확인을 기다리게 되거나 그 답이 바뀌면 AI 의 활동을 다시 읽는다. 커서가 AI 에게 있을 때도 상자를 보인다
  if (p.status === 'waiting_ai' || aiCursor) openWaitBox();
  else closeWaitBox();
}

/** 커서가 AI 에게 있는가(032 33절). */
function aiHoldsCursor() {
  return instancesState?.cursor?.holder === 'ai';
}

/**
 * 커서를 쥔 AI 대화의 보이는 이름(032 33절 12번, 예: "claude-code (conversation 1)"). 모든 AI 가 참여자 하나라서 코어가 MCP 연결마다 이름을
 * 붙인다. 옛 코어와 MCP 가 아닌 AI 요청에는 없어 null 이다.
 */
function cursorLabel(cursor) {
  return typeof cursor?.label === 'string' && cursor.label !== '' ? cursor.label : null;
}

/** 띠의 맨 앞 글. 이름이 있으면 "<이름> 작업 중", 없으면 "AI 작업 중" 이다. */
function aiWorkingText(cursor) {
  const label = cursorLabel(cursor);
  return label ? t('{label} 작업 중', { label }) : t('AI 작업 중');
}

/** 커서를 쥔 사람의 보이는 이름(032 47절). 코어가 주지 않으면 참여자 id 이고, 그것도 없으면 "다른 사람" 이다. */
function cursorPersonName(cursor) {
  if (typeof cursor?.name === 'string' && cursor.name !== '') return cursor.name;
  return typeof cursor?.participant === 'string' && cursor.participant !== '' ? cursor.participant : t('다른 사람');
}

/**
 * 커서를 끈 코어(와 옛 코어)의 모양인가. 그때 커서는 늘 사람에게 있는 것으로 보이고(holder human, participant null) 커서 버튼과 사람의 띠를
 * 보이지 않는다.
 */
function cursorOff() {
  const c = instancesState?.cursor;
  return !c || (c.holder === 'human' && c.participant === null);
}

/** 이 화면의 사람이 커서를 쥐었는가. 쥔 사람에게만 오는 요청 칸이나, 붙어 있는 참여자의 자기 줄로 안다. */
function iHoldCursor() {
  const c = instancesState?.cursor;
  if (!c || c.holder !== 'human' || c.participant === null) return false;
  if (Array.isArray(c.requests)) return true;
  const rows = Array.isArray(instancesState?.presence) ? instancesState.presence : [];
  return rows.some((r) => r.self && r.kind === 'human' && r.holding);
}

/** 커서가 AI 나 다른 사람에게 있는가(032 47절). 그동안 주 화면은 읽기만 한다. */
function othersHoldCursor() {
  const c = instancesState?.cursor;
  if (!c) return false;
  return c.holder === 'ai' || (c.holder === 'human' && c.participant !== null && !iHoldCursor());
}

/** 파일을 더하지 않는 까닭. 쥔 쪽이 AI 인지 사람인지로 고른다. */
function heldElsewhereText() {
  return aiHoldsCursor() ? t('AI 가 작업하는 동안에는 파일을 더하지 않습니다') : t('{name} 님이 고치는 동안에는 파일을 더하지 않습니다', { name: cursorPersonName(instancesState?.cursor) });
}

let cursorBusy = false;

/**
 * 사람이 플러그인 화면 안에 들어간 것을 적는다. 그 안의 일은 sandbox 라 호스트가 보지 못하지만, 초점이 그리로 가면 이 창은 blur 를 받고
 * activeElement 가 그 iframe 이다. 창 밖에서 바로 iframe 을 눌러 blur 가 없던 때를 위해 호스트의 다른 곳을 누를 때와 물을 때도 본다.
 */
function noteFrameUse() {
  if (document.activeElement === frame) frameUsed = true;
}
window.addEventListener('blur', noteFrameUse);
document.addEventListener('pointerdown', noteFrameUse, true);

/** 다른 쪽이 커서를 쥐었지만, 사람이 쓰던 화면이라 고칠 수 있는 채로 둔 것인가. */
function keepsWriting() {
  noteFrameUse();
  return frameEdit === true && frameUsed && othersHoldCursor();
}

// ---- 고치는 기미 ----
// 도는 AI 토론에서는 사람이 2분 동안 고치지 않은 커서를 AIC 가 거둔다(cursor.md 6절 9번). 저장하지 않고 쓰는 중인 사람의 커서까지 거두지 않도록,
// 플러그인 화면에서 글자를 치거나 누르는 동안 코어에 알린다. 화면 안의 일은 sandbox 라 보지 못하지만, 그 안에서 누른 것은 브라우저가 이 창의
// userActivation 에도 남긴다(몇 초 뒤 꺼진다). 무엇을 쳤는지는 알지 못한다. userActivation 이 없는 브라우저면 저장한 쓰기만 고친 것으로 본다.
const EDITING_LOOK_MS = 2000;
const EDITING_SEND_MS = 5000;
let editingAt = 0; // 마지막으로 알린 때
let editingWanted = false; // 알린 뒤에 또 고쳤다
function lookEditing() {
  if (!documentId || turnsNow?.state !== 'running' || !iHoldCursor()) {
    editingAt = 0;
    editingWanted = false;
    return;
  }
  if (document.activeElement === frame && navigator.userActivation?.isActive) editingWanted = true;
  if (!editingWanted || Date.now() - editingAt < EDITING_SEND_MS) return;
  editingAt = Date.now();
  editingWanted = false;
  // 알리지 못하면 다음에 고칠 때 다시 알린다
  api(`/api/documents/${encodeURIComponent(documentId)}/cursor`, { method: 'POST', body: JSON.stringify({ action: 'editing' }), waitNote: false }).catch(() => undefined);
}
setInterval(lookEditing, EDITING_LOOK_MS);
// ---- 고치는 기미 끝 ----

/**
 * [강제로 가져오기](032 47절 6-1번). AI 가 쥔 커서만 가져온다. 확인 창을 먼저 띄운다. 누가 가져왔는지는 코어가 기록하고 AI 에게 가는 글에
 * 적는다. 저장하지 않는 상태라 기준을 보내지 않는다.
 */
async function takeCursor() {
  if (cursorBusy || !documentId) return;
  const yes = await confirmDialog(t('AI 에게서 커서를 강제로 가져옵니다'), [t('AI 는 하던 일을 멈추고, 바뀐 것을 다시 읽은 뒤에야 다시 씁니다'), t('누가 가져왔는지 코어의 기록과 AI 에게 가는 글에 남습니다')], {
    ok: t('강제로 가져오기'),
  });
  if (!yes || cursorBusy || !documentId) return;
  cursorBusy = true;
  try {
    const res = await api(`/api/documents/${encodeURIComponent(documentId)}/cursor`, { method: 'POST', body: JSON.stringify({ action: 'take' }) });
    if (res && res.ok === false) setStatus(refusalText(res), true);
    else setStatus(t('커서를 가져왔습니다. AI 는 하던 일을 멈추고 다시 읽습니다'));
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    cursorBusy = false;
  }
  await refreshInstances();
}

/** 커서 버튼이 한 일을 알리는 글. edit 는 쥔 때만 쓰고, 쥔 쪽이 있어 요청이 된 때는 코어의 거절로 알린다. */
const CURSOR_ACTION_TEXT = () => ({
  edit: t('커서를 쥐었습니다. 다 고치면 [완료] 를 누릅니다'),
  done: t('커서를 돌려주었습니다'),
  allow: t('커서를 넘겼습니다'),
  decline: t('요청을 거절했습니다'),
  cancel: t('요청을 거두었습니다'),
});

/**
 * 화면의 커서 버튼(032 47절). edit 는 [고치기](비었으면 쥐고, 쥔 쪽이 있으면 요청을 보낸다), done 은 [완료], allow 와 decline 은 쥔 사람의
 * [허락] [지금은 안 됨], cancel 은 기다리는 사람의 [요청 취소] 다. 쥔 쪽이 있어 요청이 된 것은 거절의 모양으로 오지만 잘못이 아니므로
 * 상태 줄에 보통 글로 보인다.
 */
async function sendCursorAction(action, request) {
  if (cursorBusy || !documentId) return;
  cursorBusy = true;
  renderCursorTop();
  // 사람이 [완료] 나 [허락] 으로 넘긴 것이면 다 쓴 것으로 보고 화면을 다시 올린다. 응답보다 알림이 먼저 올 수 있어 보내기 전에 적는다
  const used = frameUsed;
  const gives = action === 'done' || action === 'allow';
  if (gives) frameUsed = false;
  let gave = false;
  try {
    const res = await api(`/api/documents/${encodeURIComponent(documentId)}/cursor`, { method: 'POST', body: JSON.stringify({ action, ...(request ? { request } : {}) }) });
    gave = Boolean(res && res.ok !== false);
    if (res && res.ok === false) setStatus(refusalText(res), !['cursor_with_ai', 'cursor_with_other_person'].includes(res.reason));
    else if (res && res.changed !== false) setStatus(CURSOR_ACTION_TEXT()[action]);
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    cursorBusy = false;
  }
  if (gives && !gave) frameUsed ||= used;
  await refreshInstances();
}

cursorBtn.addEventListener('click', () => sendCursorAction(iHoldCursor() ? 'done' : 'edit'));

/**
 * 사람이 쥔 커서의 띠(032 47절). 이 사람이 쥐고 요청을 받았으면 요청마다 [허락] [지금은 안 됨] 이고(온 차례), 다른 사람이 쥐었으면 "<이름> 님이
 * 고치는 중" 과, 요청을 보냈으면 [요청 취소] 다.
 */
function personBandParts(cursor) {
  if (iHoldCursor()) {
    return (cursor.requests ?? []).flatMap((q) => [
      h('span', { class: 'text', 'data-cursor-request': q.id }, t('{name} 님이 커서를 요청합니다', { name: q.kind === 'ai' && q.label ? q.label : q.name })),
      button(t('허락'), () => sendCursorAction('allow', q.id), 'btn primary', { 'data-cursor': 'allow' }),
      button(t('지금은 안 됨'), () => sendCursorAction('decline', q.id), 'btn', { 'data-cursor': 'decline' }),
    ]);
  }
  const name = cursorPersonName(cursor);
  const head = h('span', { class: 'person-editing', 'data-cursor': 'person' }, t('{name} 님이 고치는 중', { name }));
  if (cursor.requested) return [head, h('span', { class: 'text' }, t('{name} 님의 허락을 기다립니다', { name })), button(t('요청 취소'), () => sendCursorAction('cancel'), 'btn', { 'data-cursor': 'cancel' })];
  return [head, h('span', { class: 'text' }, t('고치려면 [고치기] 를 눌러 {name} 님에게 커서를 요청합니다. 메모는 지금도 쓸 수 있습니다.', { name }))];
}

/**
 * 이 사람이 커서를 쥐고 있다는 한 줄(rawdev 2026-12-07 "현재 팁보여주는 화면 바로 밑에 현재 편집권를 쥐고 있고 자동으로 ai에게 넘어가지 않는다고
 * 말해주는게 좋을 것 같아"). 옮기기를 고르면 커서를 쥐고, 사람의 커서는 시간이 지나도 돌아가지 않는다(cursor.md 6절 2번). 위쪽 줄의 [완료] 만으로는
 * 알아채기 어려워 08:50 부터 09:20 까지 쥔 줄 모르고 있었다. 팁 줄 바로 아래(#cursorNote)에 두고, 닫기 버튼 없이 커서를 돌려주거나 넘기거나
 * 빼앗기면 사라진다. 요청 띠와 함께 보일 수 있다. 처음 화면에서는 보이지 않는다. 커서를 바로 넘기는 설정(cursorToAi)이 켜져 있으면 그렇다고 적고, 끄는 곳도 알린다.
 * AI 토론이 도는 동안에는 2분 동안 고치지 않은 커서를 AIC 가 거두므로 그렇게 적고, 거두었으면 그 까닭을 10분 동안 보인다(cursor.md 6절 9번).
 */
function renderCursorNote() {
  const mine = iHoldCursor();
  const discussing = turnsNow?.state === 'running';
  const returned = !mine && discussing && Date.now() - Date.parse(instancesState?.cursor?.returned ?? '') < CURSOR_RETURNED_MS;
  const show = Boolean(documentId) && homeEl.hidden && !cursorOff() && (mine || returned);
  if (!show) {
    cursorNoteEl.hidden = true;
    return;
  }
  const text = returned
    ? turnJoint(turnsNow) ? t('2분 동안 고치지 않아 AI 공동 작업이 이어지도록 AIC 가 커서를 넘겼습니다. 쓰던 글은 화면에 그대로 있습니다. 더 고치려면 [{edit}] 를 누르세요.', { edit: t('고치기') }) : t('2분 동안 고치지 않아 AI 토론이 이어지도록 AIC 가 커서를 넘겼습니다. 쓰던 글은 화면에 그대로 있습니다. 더 고치려면 [{edit}] 를 누르세요.', { edit: t('고치기') })
    : cursorToAi
    ? t('지금 이 작업의 커서를 쥐고 있습니다. AI 가 고치려고 하면 커서가 바로 AI 로 넘어갑니다. 다 고쳤으면 [{done}] 를 누르세요.', { done: t('완료') }) + (localScreen() ? ` ${t('바로 넘어가지 않게 하려면 설정의 "커서" 에서 끄세요.')}` : '')
    : discussing
    ? turnJoint(turnsNow) ? t('지금 이 작업의 커서를 쥐고 있습니다. 고치는 동안 AI 공동 작업은 기다립니다. 2분 동안 고치지 않으면 기다리는 AI 에게 커서가 저절로 넘어갑니다. 다 고쳤으면 [{done}] 를 누르세요.', { done: t('완료') }) : t('지금 이 작업의 커서를 쥐고 있습니다. 고치는 동안 AI 토론은 기다립니다. 2분 동안 고치지 않으면 기다리는 AI 에게 커서가 저절로 넘어갑니다. 다 고쳤으면 [{done}] 를 누르세요.', { done: t('완료') })
    : t('지금 이 작업의 커서를 쥐고 있습니다. 쥐고 있는 동안 AI 는 고칠 수 없고, 커서는 저절로 AI 에게 넘어가지 않습니다. 다 고쳤으면 [{done}] 를 누르세요.', { done: t('완료') });
  if (cursorNoteEl.textContent !== text) cursorNoteEl.textContent = text;
  cursorNoteEl.hidden = false;
}

// ---- AI 가 보인 곳(draft_ai_show_on_screen.md 5절과 11절, rawdev 2026-12-07) ----
// AI 가 show_on_screen 으로 이 작업의 record 를 보이면 코어가 사람 화면의 알림 연결로 event: show 를 보낸다. 팁 줄 바로 아래(#aiShowBand)에
// "<AI 이름>: <말>" 한 줄을 보이고, 그 화면이 주 화면이면 플러그인 화면에 { event: "show", id, targets, zoom } 를 넘긴다. 같은 작업의 다른 화면이면
// [보기] 를 붙인다. [보기] 는 오른쪽 칸의 보기 탭으로 열고, 화면을 옮기지 않으며 커서를 쥐지 않는다(11절 1번). 플러그인 화면에는 ready 에
// supports: ["show"] 를 밝힌 것에만 넘긴다. 옛 화면은 모르는 메시지를 받지 않고 띠만 보인다(5절 3번). 띠는 사람이 닫거나(×), 화면이 사람이 다른
// 곳을 눌러 지웠다고 알리거나(show-clear), 다음 것이 오면 사라진다. 시간으로는 지우지 않는다(11절 2번). 닫을 때와 다음 것으로 바뀔 때 넘긴 화면에
// show-clear 를 보낸다. 작업을 열 때와 알림 연결을 다시 이을 때 GET .../show 로 2분 안의 것 가운데 가장 나중의 것을 보인다(4절 3번).
const aiShowBandEl = document.getElementById('aiShowBand');
/** 지금 띠에 보이는 것. 코어의 알림 { id, participant, name, instance, records, said, zoom, at } 이다. 없으면 null 이다. */
let aiShowing = null;
/** 사람이 닫았거나 화면이 지운 것의 id. 다시 이을 때 GET .../show 가 같은 것을 돌려줘도 다시 보이지 않는다. */
const aiShowGone = new Set();
/** 주 화면과 보기 탭의 화면이 ready 에 supports: ["show"] 를 밝혔는지. 화면을 다시 올리면 ready 가 다시 정한다. */
let mainShowOk = false;
let viewShowOk = false;
let aiShowReadSeq = 0;

/** ready 메시지가 AI 가 보인 곳을 받는다고 밝혔는지. */
const readySupportsShow = (d) => Array.isArray(d?.supports) && d.supports.includes('show');

/** 코어가 보낸 알림의 모양을 확인한다. 띠의 글은 글자로만 넣으므로 글자인지만 본다. */
function validShowing(s) {
  return !!s && typeof s === 'object' && typeof s.id === 'string' && s.id !== '' && typeof s.instance === 'string' && typeof s.name === 'string'
    && typeof s.said === 'string' && Array.isArray(s.records) && s.records.every((r) => typeof r === 'string');
}

/** 보인 것이 지금 주 화면의 것인지. 외부 연결의 기본 화면이 주 화면이면 플러그인 화면은 숨어 있다. */
const showOnMain = (s) => s.instance === shownInstance && screenKind !== 'link';

/** 그 화면을 띄운 곳(주 화면, 보기 탭)에 msg 를 넘긴다. supports 를 밝히지 않은 화면에는 넘기지 않는다. except 는 알려 온 쪽이다. */
function passToShowScreens(s, msg, except = null) {
  if (except !== 'main' && showOnMain(s) && mainShowOk) post(msg);
  if (except !== 'view' && viewInstance?.id === s.instance && viewShowOk) postView(msg);
}

const aiShowMessage = (s) => ({ event: 'show', id: s.id, targets: s.records, zoom: s.zoom === true });

/**
 * 코어의 알림이나 GET .../show 의 것을 받는다. 이미 보이거나 지운 것은 다시 보이지 않는다. 앞의 것이 있으면 그 화면에서 지운다.
 * open 이면(코어가 방금 보낸 알림) 사람이 보는 화면이 아닌 곳을 보였을 때 그 화면을 보기 탭으로 바로 열고 거기서 강조한다(rawdev 2026-12-11).
 * 편집 인스턴스는 바뀌지 않는다. 다시 이을 때 읽는 지난 것은 열지 않고 띠의 [보기] 만 둔다.
 */
function receiveShow(s, open = false) {
  if (!validShowing(s) || aiShowGone.has(s.id) || aiShowing?.id === s.id) return;
  if (aiShowing) passToShowScreens(aiShowing, { event: 'show-clear', id: aiShowing.id });
  aiShowing = s;
  renderAiShowBand();
  passToShowScreens(s, aiShowMessage(s));
  if (open && !showOnMain(s) && viewInstance?.id !== s.instance) openView(s.instance);
}

/**
 * 띠를 닫는다. from 이 'person' 이면 사람이 × 를 누른 것이고 넘긴 화면들에 show-clear 를 보낸다. 'main' 이나 'view' 면 그 화면이 스스로 지운
 * 것이고(사람이 화면의 다른 곳을 누름), 다른 쪽 화면에만 보낸다. 지금 보이는 것과 id 가 다르면 아무것도 하지 않는다.
 */
function closeAiShow(id, from = 'person') {
  const s = aiShowing;
  if (!s || s.id !== id) return;
  aiShowGone.add(s.id);
  aiShowing = null;
  passToShowScreens(s, { event: 'show-clear', id: s.id }, from === 'person' ? null : from);
  renderAiShowBand();
}

/** 화면이 다시 올라와 ready 를 보냈을 때 지금 띠의 것을 다시 넘긴다. 화면은 다시 올리면 칠한 것을 잃는다. */
function resendShow(where) {
  const s = aiShowing;
  if (!s) return;
  if (where === 'main' && showOnMain(s) && mainShowOk) post(aiShowMessage(s));
  if (where === 'view' && viewInstance?.id === s.instance && viewShowOk) postView(aiShowMessage(s));
}

function renderAiShowBand() {
  const s = aiShowing;
  if (!s || !documentId || !homeEl.hidden) {
    aiShowBandEl.hidden = true;
    aiShowBandEl.replaceChildren();
    return;
  }
  const title = instancesState?.instances?.find((i) => i.id === s.instance)?.title ?? s.instance;
  const parts = [h('span', { class: 'text' }, h('span', { class: 'who' }, s.name), `: ${s.said}`)];
  // replaceChildren 은 null 도 "null" 이라는 글로 넣으므로 [보기] 는 있을 때만 더한다
  if (!showOnMain(s)) {
    parts.push(
      button(t('보기'), () => openView(s.instance), 'btn', {
        'data-ai-show': 'view',
        title: t('{title} 화면을 오른쪽 칸의 보기 탭으로 엽니다. 화면을 옮기지 않고 커서도 쥐지 않습니다', { title }),
        'aria-label': t('{title} 화면 보기', { title }),
      }),
    );
  }
  parts.push(button('×', () => closeAiShow(s.id), 'icon-btn', { 'data-ai-show': 'close', title: t('AI 가 보인 곳 닫기'), 'aria-label': t('AI 가 보인 곳 닫기') }));
  aiShowBandEl.replaceChildren(...parts);
  aiShowBandEl.hidden = false;
}

/**
 * 작업을 열 때와 알림 연결을 다시 이을 때. 2분 안의 것 가운데 가장 나중의 것을 보인다. 그것을 사람이 이미 닫았으면 그 앞의 것을 꺼내지 않는다.
 * 읽는 사이 알림으로 더 나중의 것이 왔으면 그대로 둔다. 읽지 못하면(옛 코어) 띠는 그대로다.
 */
async function refreshShowings() {
  const doc = documentId;
  if (!doc) return;
  const mine = ++aiShowReadSeq;
  let out = null;
  try {
    out = await api(`/api/documents/${encodeURIComponent(doc)}/show`);
  } catch {
    return;
  }
  if (mine !== aiShowReadSeq || doc !== documentId || !Array.isArray(out?.showings)) return;
  const newest = out.showings.find(validShowing);
  if (!newest || aiShowGone.has(newest.id)) return;
  if (aiShowing && typeof aiShowing.at === 'string' && typeof newest.at === 'string' && newest.at < aiShowing.at) return;
  receiveShow(newest);
}

/** 작업을 바꾸면 앞 작업의 띠는 내린다. 화면에는 알리지 않는다. 화면도 새 작업으로 다시 올라온다. */
function forgetAiShow() {
  aiShowReadSeq += 1;
  aiShowing = null;
  renderAiShowBand();
}
// ---- AI 가 보인 곳 끝 ----

// ---- 링크 칸(rawdev 2026-12-11) ----
// 사람이 화면에서 record 를 고르면(setPick) 오른쪽 칸 위에 그 record 에서 나가는 링크와 그 record 를 가리키는 링크를 보인다. 링크는 AI 가
// core.link.add 로 만든다. 사람 버튼은 간단히 둔다는 원칙에 따라 만들고 지우는 버튼은 없다. 대상을 누르면 AI 가 보인 곳(show_on_screen)과 같은
// 길로 그 화면에서 대상을 가리킨다. 주 화면이 아니면 보기 탭으로 열고, 가리키기를 밝히지 않은 화면은 열기만 한다. 한 번에 RECORD_LINKS_MAX 개의
// 고른 record 까지 읽는다.
const linkSectionEl = document.getElementById('linkSection');
const recordLinksEl = document.getElementById('recordLinks');
const RECORD_LINKS_MAX = 5;
/** 링크 칸이 보이는 고른 record 와 그 작업. 고른 것이 없으면 records 가 비어 있다. */
let linkPicked = { doc: null, records: [] };
let linkReadSeq = 0;

/** 고른 record 가 바뀌었다. 비우면 칸을 숨긴다. */
function showRecordLinks(records) {
  linkPicked = { doc: documentId, records: (records ?? []).filter((r) => typeof r === 'string').slice(0, RECORD_LINKS_MAX) };
  refreshRecordLinks();
}

/** 고른 record 의 링크를 다시 읽어 그린다. 늦게 온 응답은 버린다. 링크가 하나도 없으면 칸을 숨긴다. */
async function refreshRecordLinks() {
  const mine = ++linkReadSeq;
  const { doc, records } = linkPicked;
  if (!doc || doc !== documentId || records.length === 0) {
    linkSectionEl.hidden = true;
    recordLinksEl.replaceChildren();
    return;
  }
  const got = [];
  for (const record of records) {
    let out;
    try {
      out = await api(`/api/documents/${encodeURIComponent(doc)}/record-links?record=${encodeURIComponent(record)}`);
    } catch {
      // 옛 코어나 읽지 못한 때는 칸을 그리지 않는다
      return;
    }
    if (mine !== linkReadSeq) return;
    if (out?.ok && (out.outgoing.length || out.incoming.length)) got.push(out);
  }
  if (mine !== linkReadSeq) return;
  linkSectionEl.hidden = got.length === 0;
  recordLinksEl.replaceChildren(...got.flatMap(recordLinkGroup));
}

/** 고른 record 하나의 나가는 링크와 들어오는 링크. */
function recordLinkGroup(out) {
  const parts = [];
  if (out.outgoing.length) {
    parts.push(h('p', { class: 'meta' }, t('{record} 에서 나가는 링크', { record: out.record })));
    for (const l of out.outgoing) parts.push(linkItem(l, l.targets));
  }
  if (out.incoming.length) {
    parts.push(h('p', { class: 'meta' }, t('{record} 를 가리키는 링크', { record: out.record })));
    for (const l of out.incoming) parts.push(linkItem(l, [l.from]));
  }
  return parts;
}

/** 링크 한 줄. 이름(없으면 링크 id)과 누를 수 있는 끝 record 들이다. 지워진 record 는 줄을 그어 보이고 누르지 않는다. */
function linkItem(link, ends) {
  return h(
    'div',
    { class: 'link-item', 'data-link': link.id },
    h('div', { class: 'link-name' }, link.label ?? t('이름 없는 링크'), h('span', { class: 'memo-id' }, link.id)),
    h(
      'div',
      { class: 'link-ends' },
      ends.map((e) =>
        e.deleted
          ? h('span', { class: 'gone', title: t('지워진 {type}', { type: e.type ?? 'record' }) }, e.label)
          : button(e.label, () => goToLinkEnd(link, e), 'btn link-end', { 'data-record': e.id, title: t('{screen} 화면에서 {record} 를 가리킵니다', { screen: e.screen, record: e.id }) }),
      ),
    ),
  );
}

/** 링크의 끝 record 로 간다. AI 가 보인 곳과 같은 띠와 메시지를 쓴다. 주 화면의 것이 아니면 보기 탭으로 연다. */
function goToLinkEnd(link, e) {
  const s = {
    id: `link-${link.id}-${e.id}-${Date.now()}`,
    participant: '',
    name: tIn('show', '링크'),
    instance: e.instance,
    records: [e.id],
    said: link.label ? `${link.label} (${e.label})` : e.label,
    zoom: false,
    at: new Date().toISOString(),
  };
  receiveShow(s);
  if (!showOnMain(s)) openView(e.instance);
}
// ---- 링크 칸 끝 ----

/** 붙어 있는 참여자 표시 하나의 설명. 이름과 종류, 커서를 쥔 지 얼마나 됐는지, AI 가 적은 하는 일이다. 자기 줄은 "나" 다. */
function presenceTitle(r) {
  const who = r.self ? t('나') : r.kind === 'ai' && r.label ? `${r.name}, ${r.label}` : r.name;
  const lines = [`${who} (${r.kind === 'ai' ? 'AI' : t('사람')})`];
  const since = instancesState?.cursor?.since;
  if (r.holding) lines.push(since ? t('커서를 쥐고 있습니다. {span} 전부터', { span: spanText(Date.now() - Date.parse(since)) }) : t('커서를 쥐고 있습니다'));
  if (r.doing) lines.push(t('하는 일: {text}, {span} 전', { text: r.doing.text, span: spanText(Date.now() - Date.parse(r.doing.at)) }));
  return lines.join('\n');
}

/**
 * 위쪽 줄의 붙어 있는 참여자 표시와 커서 버튼(032 47절). 표시는 이름의 첫 글자를 담은 동그라미이고(AI 는 대화 이름의 첫 글자), 쥔 쪽은 테두리가
 * 굵고 쥔 AI 는 깜빡인다. 이 화면의 사람 말고 아무도 없으면 숨긴다. 버튼은 사람이 혼자여도 보인다. 커서를 끈 코어에서는 둘 다 숨는다.
 */
function renderCursorTop() {
  renderCursorNote();
  const cursor = instancesState?.cursor ?? null;
  if (!documentId || !cursor || cursorOff()) {
    cursorBtn.hidden = true;
    presenceEl.hidden = true;
    presenceEl.replaceChildren();
    return;
  }
  const mine = iHoldCursor();
  cursorBtn.hidden = false;
  cursorBtn.dataset.cursor = mine ? 'done' : 'edit';
  cursorBtn.textContent = mine ? t('완료') : t('고치기');
  cursorBtn.title = mine ? t('커서를 돌려줍니다. 기다리는 쪽이 고칠 수 있습니다') : cursor.holder === null ? t('커서를 쥐고 고칩니다') : t('커서를 쥔 쪽에게 요청을 보냅니다');
  cursorBtn.disabled = cursorBusy;
  const rows = Array.isArray(instancesState.presence) ? instancesState.presence : [];
  const shown = rows.some((r) => !(r.self && r.kind === 'human'));
  presenceEl.hidden = !shown;
  presenceEl.replaceChildren(
    ...(shown
      ? rows.map((r) => {
          const letter = ([...String((r.kind === 'ai' && r.label) || r.name || r.participant || '?').trim()][0] ?? '?').toUpperCase();
          const title = presenceTitle(r);
          return h(
            'span',
            {
              class: 'presence-mark',
              role: 'img',
              'data-presence': r.participant,
              'data-kind': r.kind,
              'data-holding': String(r.holding === true),
              ...(r.self ? { 'data-self': 'true' } : {}),
              title,
              'aria-label': title,
              // 쥔 지 얼마나 됐는지는 볼 때마다 다시 적는다
              on: { pointerenter: (e) => { e.currentTarget.title = presenceTitle(r); } },
            },
            letter,
          );
        })
      : []),
  );
}

// ---- 코어가 쓰는 변경 요약과 상태 글(999 4.2절, rawdev 2026-11-30) ----
// 코어가 쓰는 revision 의 요약과 응답의 summary 는 AI 에게 가는 영어 글이다. 사람의 화면은 코어가 함께 주는 종류와 값(readChanges 의 about,
// 옮기기의 outcome)으로 고른 언어의 글을 만든다. 값이 없거나 모르는 종류면 코어의 글을 그대로 보인다. 저장된 옛 한국어 요약도 그대로 보인다.

// 요약 문장 가운데에 들어가는 말이라 영어는 소문자로 시작한다(위쪽 줄의 "AI 확인 없이 옮김" 은 따로 쓰인다)
const SWITCH_MODE_TEXT = () => ({ direct: t('사람이 옮김'), ai_direct: t('AI 가 옮김'), without_ai: tIn('revision', 'AI 확인 없이 옮김') });

/** 질문함의 변경(questions.md 5절)과 토론의 기록(turn-taking.md). 코어가 about 을 주지 않으므로 바뀐 record 로 만든다. 질문과 답의 글은 넣지 않는다. 질문함의 것이 아니면 빈 글이다. */
function questionChangeText(c) {
  const list = Array.isArray(c?.changes) ? c.changes : [];
  if (!list.every((x) => x.owner === null && ['question', 'answer', 'talk'].includes(x.type))) return '';
  return list.flatMap((x) => {
    if (x.type === 'talk') return x.after ? [t('AI 토론이 끝나 기록 {id} 를 남김', { id: x.record })] : [];
    if (x.type === 'question') {
      if (x.action === 'remove') return [t('질문 {id} 지움', { id: x.record })];
      return [x.after?.to === 'ai' ? t('AI 에게 질문 {id} 남김', { id: x.record }) : t('사람에게 질문 {id} 남김', { id: x.record })];
    }
    const a = x.after;
    if (!a) return [];
    if (a.how === 'assumed') return [t('질문 {id} 를 가정대로 하기로 함', { id: a.question })];
    if (a.how === 'chat') return [t('질문 {id} 의 대화창 답을 AI 가 적음', { id: a.question })];
    return [a.how === 'ai' ? t('질문 {id} 에 AI 가 답함', { id: a.question }) : t('질문 {id} 에 화면에서 답함', { id: a.question })];
  }).join('. ');
}

/** 변경 하나의 요약. c 는 readChanges 의 newChanges 나 myEarlierPending 의 한 줄이다. */
function revisionText(c) {
  const a = c?.about;
  if (!a || typeof a !== 'object') return questionChangeText(c) || (c?.summary ?? '');
  const none = () => t('고르지 않음');
  switch (a.kind) {
    case 'renameInstance':
      return a.from === null ? t('화면 이름 바꿈: {instance} 를 \'{title}\' 로', { instance: a.instance, title: a.title }) : t('화면 이름 바꿈: {instance} \'{from}\' 에서 \'{title}\' 로', { instance: a.instance, from: a.from, title: a.title });
    case 'addInstance': {
      const added = a.connection
        ? t('화면 더함: {instance} {title}(외부 연결 {connection})', { instance: a.instance, title: a.title ?? a.connection, connection: a.connection })
        : t('화면 더함: {instance} {title}({package})', { instance: a.instance, title: a.title ?? a.package, package: a.package });
      // 그룹에 넣었으면 그 그룹을, AI 가 새 그룹을 제안했으면 그것을 붙인다(032 43.2절 3번)
      if (!a.group) return added;
      // 안쪽 그룹이면 그때의 경로다(폴더 나무, instances-and-switching.md 8절 6번)
      const name = a.groupPath ?? a.groupName ?? a.group;
      return added + (a.suggestedGroup ? t('. AI 가 새 그룹 \'{name}\' 을 제안함', { name }) : t(', 그룹 \'{name}\'', { name }));
    }
    case 'removeInstances': {
      const list = (a.instances ?? []).map((x) => `${x.instance} '${x.title ?? x.instance}'`).join(', ');
      const closed = a.closedGenerations > 0 ? t('. 끝나지 않은 결과물 만들기 {count}개를 닫음', { count: a.closedGenerations }) : '';
      return t('화면 {count}개 지움: {list}', { count: (a.instances ?? []).length, list }) + closed;
    }
    case 'unlistInstances':
      return t('지운 화면 {count}개를 목록에서 뺌: {list}', { count: (a.instances ?? []).length, list: (a.instances ?? []).map((x) => `${x.instance} '${x.title ?? x.instance}'`).join(', ') });
    case 'addGroup':
      return (a.instances ?? []).length
        ? t('그룹 만듦: {group} \'{name}\'. 넣은 화면: {list}', { group: a.group, name: a.path ?? a.name, list: a.instances.join(', ') })
        : t('그룹 만듦: {group} \'{name}\'', { group: a.group, name: a.path ?? a.name });
    case 'moveGroup':
      // path 는 옮긴 뒤 그 그룹의 경로다. within 이면 같은 곳에서 차례만 바꾼 것이다
      if (a.within) return t('그룹 차례 바꿈: {group} \'{name}\'', { group: a.group, name: a.path ?? a.name });
      return a.parent ? t('그룹 옮김: {group} \'{name}\', 새 경로 \'{path}\'', { group: a.group, name: a.name, path: a.path ?? `${a.parent}/${a.name}` }) : t('그룹 옮김: {group} \'{name}\' 을 맨 위로', { group: a.group, name: a.name });
    case 'renameGroup':
      return t('그룹 이름 바꿈: {group} \'{from}\' 에서 \'{name}\' 로', { group: a.group, from: a.from, name: a.name });
    case 'removeGroup':
      return t('그룹 풂: {group} \'{name}\'', { group: a.group, name: a.name });
    case 'moveToGroup':
      return a.group ? t('그룹 \'{name}\' 에 넣음: {list}', { name: a.path ?? a.name ?? a.group, list: (a.instances ?? []).join(', ') }) : t('그룹 밖으로 뺌: {list}', { list: (a.instances ?? []).join(', ') });
    case 'confirmGroup':
      return t('그룹 확정: {group} \'{name}\'', { group: a.group, name: a.name });
    case 'orderGroups':
      return t('그룹 차례 바꿈: {list}', { list: (a.groups ?? []).join(', ') });
    case 'archiveOut':
      return t('보관 작업 {to} 으로 화면 {count}개를 옮김: {list}', { to: a.to, count: (a.instances ?? []).length, list: (a.instances ?? []).map((x) => `${x.instance} '${x.title ?? x.instance}'`).join(', ') });
    case 'archiveIn':
      return t('작업 {from} 에서 화면 {count}개를 옮겨 옴: {list}', { from: a.from, count: (a.instances ?? []).length, list: (a.instances ?? []).map((x) => `${x.instance} '${x.title ?? x.instance}'`).join(', ') });
    case 'removeInstance':
      return a.closedGenerations > 0
        ? t('화면 지움: {instance} \'{title}\'. 끝나지 않은 결과물 만들기 {count}개를 닫음', { instance: a.instance, title: a.title ?? a.instance, count: a.closedGenerations })
        : t('화면 지움: {instance} \'{title}\'', { instance: a.instance, title: a.title ?? a.instance });
    case 'restoreInstance':
      return t('화면 되살림: {instance} \'{title}\'', { instance: a.instance, title: a.title ?? a.instance });
    case 'upgrade':
      return a.instance ? t('{package} 를 {from} 에서 {to} 로 올림({instance})', { package: a.package, from: a.from, to: a.to, instance: a.instance }) : t('{package} 를 {from} 에서 {to} 로 올림', { package: a.package, from: a.from, to: a.to });
    case 'chooseOption':
      return t('연결 설정 바꿈: {instance} 의 {field} 를 {from} 에서 {to} 로(사람이 고름)', { instance: a.instance, field: a.field, from: a.from ?? none(), to: a.to ?? none() });
    case 'switch': {
      const how = SWITCH_MODE_TEXT()[a.mode] ?? (a.proposer === 'human' ? t('사람 제안, AI 동의') : t('사람 동의'));
      const pending = Array.isArray(a.pendingHuman) ? a.pendingHuman : [];
      const reason = a.reason ? t('. 이유: {reason}', { reason: a.reason }) : '';
      const left = a.mode === 'without_ai' || pending.length ? t('. AI 가 아직 보지 않은 사람의 변경: {list}', { list: pending.length ? pending.join(', ') : t('없음') }) : '';
      return t('옮김: {from} 에서 {to} 로({how}, {revision}){reason}{left}', { from: a.from, to: a.to, how, revision: c.revision, reason, left });
    }
    case 'undo':
      return t('사람이 되돌림: {summary}', { summary: a.targetSummary });
    case 'withdraw':
      return t('사람이 되돌림(공통에 들기 전이라 {target} 을 거둠): {summary}', { target: a.target, summary: a.targetSummary });
    case 'redo':
      return t('사람이 다시 함: {summary}', { summary: a.targetSummary });
    case 'reinstate':
      return t('사람이 다시 함(거둔 {target} 을 되돌려 넣음): {summary}', { target: a.target, summary: a.targetSummary });
    default:
      return c.summary ?? '';
  }
}

/** 플러그인 화면에 주는 변경 목록(readChanges)의 요약을 화면의 언어로 바꾼다. 화면이 글을 만들지 못하는 줄과 다른 칸은 그대로다. */
function localChanges(out) {
  if (!out || out.ok === false) return out;
  const map = (list) => (Array.isArray(list) ? list.map((c) => ({ ...c, summary: revisionText(c) })) : list);
  return { ...out, newChanges: map(out.newChanges), myEarlierPending: map(out.myEarlierPending) };
}

/** 옮기지 않은 옮기기 요청의 상태 글(코어의 outcome). outcome 이 없으면(옛 코어) 코어의 글이다. */
function switchOutcomeText(res) {
  const o = res?.outcome;
  const id = res?.proposal?.id ?? '';
  const replaced = o?.replaced ? t('앞의 제안 {replaced} 을 닫았습니다. ', { replaced: o.replaced }) : '';
  const unseen = (o?.unseen ?? []).join(', ');
  const body = {
    held: () => t('요청은 처리했고 옮기기는 보류했습니다. 부딪힘 {conflicts} 을 푼 뒤 다시 [옮기기] 를 누르세요', { conflicts: (o.conflicts ?? []).join(', ') }),
    waiting_ai: () => (unseen ? t('AI 가 아직 보지 않은 사람의 변경({unseen})이 있어 옮기지 않았습니다. AI 가 다시 읽고 답하거나 [그만 기다리기] 를 누르면 옮깁니다', { unseen }) : t('옮기기 제안 {id} 은 AI 의 확인을 기다립니다', { id })),
    waiting_human: () => (unseen ? t('아직 보지 못한 AI 변경({unseen})이 있어 옮기지 않았습니다. 화면에서 확인한 뒤 다시 [옮기기] 를 누르세요', { unseen }) : t('옮기기 제안 {id} 은 사람이 화면에서 동의해야 옮깁니다', { id })),
    cancelled: () => t('편집 화면이나 마지막 옮김이 바뀌어 옮기기 제안 {id} 을 취소했습니다', { id }),
    closed: () => (o.status === 'declined' ? t('옮기기 제안 {id} 을 그대로 두기로 닫았습니다', { id }) : t('옮기기 제안 {id} 을 취소했습니다', { id })),
    open: () => t('옮기기 제안 {id}: 사람이 화면에서 동의해야 옮깁니다', { id }),
  }[o?.kind];
  return body ? replaced + body() : (res?.summary ?? '');
}

// ---- 사람의 되돌리기와 다시 하기(032 42.5절) ----
// 위쪽 줄의 두 버튼과 Ctrl+Z(macOS 는 Cmd+Z), Ctrl+Shift+Z, Ctrl+Y. 한 단계는 사람이 지금 화면에서 보낸 조작 하나다. 상태(할 수 있는지와
// 다음 단계의 요약)는 코어의 GET undo-state 로 읽고, revision 알림과 화면이 바뀔 때 다시 읽는다. 플러그인 화면(iframe) 안에서 누른 키는 호스트가
// 받지 못하므로 플러그인이 call('undo'), call('redo') 로 보낸다(METHODS). 거절되면 그 까닭을 상태 줄에 보인다.
const undoBtn = document.getElementById('undoBtn');
const redoBtn = document.getElementById('redoBtn');
const undoSep = document.getElementById('undoSep');
let undoState = null; // { doc, instance, canUndo, canRedo, undo, redo }
let undoSeq = 0;
let undoBusy = false;

/** 그 화면의 되돌리기 상태를 다시 읽는다. 늦게 온 응답이 새 응답을 덮지 않는다. 작업이 없거나 외부 연결 화면이면 버튼을 숨긴다. */
async function refreshUndo() {
  const doc = documentId;
  const inst = shownInstance;
  const mine = ++undoSeq;
  if (!doc || !inst || screenKind === 'link') {
    undoState = null;
    renderUndo();
    return;
  }
  let out;
  try {
    out = await api(`/api/documents/${encodeURIComponent(doc)}/undo-state?instance=${encodeURIComponent(inst)}`);
  } catch {
    // 다음 알림에서 다시 읽는다
    return;
  }
  if (mine !== undoSeq || doc !== documentId || inst !== shownInstance) return;
  undoState = out?.ok ? { doc, instance: inst, canUndo: out.canUndo, canRedo: out.canRedo, undo: out.undo, redo: out.redo } : null;
  renderUndo();
}

/** 버튼을 그린다. 할 것이 없거나 보내는 중이면 흐리게 하고, 마우스를 올리면 다음 단계의 요약을 보인다. */
function renderUndo() {
  const shown = Boolean(documentId && shownInstance && screenKind !== 'link');
  undoBtn.hidden = !shown;
  redoBtn.hidden = !shown;
  undoSep.hidden = !shown;
  const s = undoState?.doc === documentId && undoState?.instance === shownInstance ? undoState : null;
  undoBtn.disabled = undoBusy || !s?.canUndo;
  redoBtn.disabled = undoBusy || !s?.canRedo;
  undoBtn.title = s?.undo ? t('되돌리기 (Ctrl+Z): {summary}', { summary: s.undo.summary }) : t('되돌릴 것이 없습니다');
  redoBtn.title = s?.redo ? t('다시 하기 (Ctrl+Shift+Z): {summary}', { summary: s.redo.summary }) : t('다시 할 것이 없습니다');
}

/** 되돌리거나 다시 하지 않은 까닭(032 42절). 코어의 글과 같고, 영어 화면은 reason 으로 같은 뜻의 글을 고른다. */
function undoRefusal(res, action) {
  const known = {
    changed_after: action === 'undo' ? t('그 뒤에 AI 나 다른 사람이 이 부분을 고쳐 되돌리지 않았습니다') : t('그 뒤에 AI 나 다른 사람이 이 부분을 고쳐 다시 하지 않았습니다'),
    nothing_to_undo: t('되돌릴 것이 없습니다'),
    nothing_to_redo: t('다시 할 것이 없습니다'),
    invalid_after_undo: t('되돌린 뒤의 내용이 이 화면의 검사를 지나지 않아 되돌리지 않았습니다'),
    invalid_after_redo: t('다시 한 뒤의 내용이 이 화면의 검사를 지나지 않아 다시 하지 않았습니다'),
    open_conflicts: t('이 변경이 풀리지 않은 부딪힘에 걸려 있어 되돌리지 않았습니다. 먼저 부딪힘을 푸세요'),
    instance_inactive: t('지운 화면은 되돌리거나 다시 할 수 없습니다'),
    cursor_with_ai: cursorLabel(res.cursor)
      ? t('{label} 작업 중이라 되돌리거나 다시 할 수 없습니다. 끝나기를 기다리거나 [강제로 가져오기] 를 누르세요', { label: cursorLabel(res.cursor) })
      : t('AI 작업 중이라 되돌리거나 다시 할 수 없습니다. 끝나기를 기다리거나 [강제로 가져오기] 를 누르세요'),
    cursor_with_other_person: t('{name} 님이 고치는 중이라 되돌리거나 다시 할 수 없습니다. {name} 님에게 커서를 요청했습니다', { name: cursorPersonName(res.cursor) }),
    cursor_request_declined: t('{name} 님이 커서 요청을 거절했습니다. 다시 누르면 새 요청을 보냅니다', { name: cursorPersonName(res.cursor) }),
  }[res.reason];
  // 다른 화면의 링크에 걸린 것은 조작의 거절과 같은 글이다
  return known ?? (res.reason === 'linked_from' ? refusalText(res) : null) ?? res.summary ?? res.error;
}

/**
 * 되돌리기(undo)나 다시 하기(redo)를 보내고 코어의 답을 돌려준다. 기준은 화면이 그린 기준이고, 내가 방금 한 일의 응답이 더 뒤이면 그것이다.
 * 바뀐 화면은 다른 변경과 같은 알림으로 다시 그린다(032 42.5절 3번).
 */
async function runUndo(action) {
  if (undoBusy || !documentId || !shownInstance) return null;
  const doc = documentId;
  const inst = shownInstance;
  let base = currentBase();
  if (lastOwn && (!base || seqOf(lastOwn) > seqOf(base))) base = lastOwn;
  if (!base) {
    setStatus(t('화면을 다 그린 뒤 다시 누르세요'), true);
    return null;
  }
  undoBusy = true;
  renderUndo();
  startWait(action === 'undo' ? t('되돌리는 중입니다') : t('다시 하는 중입니다'));
  let res = null;
  try {
    res = await api(`/api/documents/${encodeURIComponent(doc)}/${action}`, { method: 'POST', body: JSON.stringify({ requestId: newRequestId(), base, instance: inst }) });
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    undoBusy = false;
  }
  if (res?.ok && typeof res.revision === 'string') endWaitAfterDraw(res.revision);
  else endWait();
  if (doc !== documentId) return res;
  if (res?.ok) {
    lastOwn = res.revision;
    setStatus(action === 'undo' ? t('되돌렸습니다: {summary}', { summary: res.step.summary }) : t('다시 했습니다: {summary}', { summary: res.step.summary }));
    if (inst === shownInstance) undoState = { doc, instance: inst, canUndo: res.canUndo, canRedo: res.canRedo, undo: res.undo, redo: res.redo };
  } else if (res) setStatus(undoRefusal(res, action), true, true);
  renderUndo();
  return res;
}

/** 글을 넣는 칸(input, textarea, select, contenteditable)이면 브라우저의 글 되돌리기를 그대로 쓴다. */
function typingIn(el) {
  return Boolean(el && el.nodeType === 1 && (el.isContentEditable || el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')));
}

/** 창 바깥(배경)을 누르면 닫는다. 누르기와 떼기가 모두 배경일 때만 닫는다.
 *  창 안에서 누르고 끌어(글 고르기 같은 것) 배경에서 떼면 브라우저가 click 을 배경에 보내므로, 누른 곳을 기억해 둔다. */
function closeOnBackdrop(dialog, close) {
  let downOnBackdrop = false;
  dialog.addEventListener('pointerdown', (ev) => {
    downOnBackdrop = ev.target === dialog;
  });
  dialog.addEventListener('click', (ev) => {
    const ok = downOnBackdrop && ev.target === dialog;
    downOnBackdrop = false;
    if (ok) close();
  });
}

undoBtn.addEventListener('click', () => runUndo('undo'));
redoBtn.addEventListener('click', () => runUndo('redo'));
document.addEventListener('keydown', (ev) => {
  if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.isComposing) return;
  const k = ev.key.toLowerCase();
  const redo = (k === 'z' && ev.shiftKey) || (k === 'y' && !ev.shiftKey);
  if (k !== 'z' && !redo) return;
  // 글 입력 칸과 열린 창(확인 창, 설정 같은 것)에서는 받지 않는다
  if (typingIn(ev.target) || typingIn(document.activeElement) || document.querySelector('[aria-modal="true"]:not([hidden])')) return;
  if (!documentId || !shownInstance || screenKind === 'link') return;
  ev.preventDefault();
  runUndo(redo ? 'redo' : 'undo');
});

// 기다림 상자의 줄(032 22절 4번). 도구는 사람의 말로 적고, 모르는 도구는 이름 그대로 적는다.
const TOOL_WORDS = () => ({
  read_changes: t('변경을 읽는 중'),
  read_concept: t('개념을 읽는 중'),
  answer_switch: t('답하는 중'),
  apply_operation: t('개념을 고치는 중'),
  begin_generation: t('글을 만드는 중'),
  finish_generation: t('글을 만드는 중'),
});
/** AI 의 마지막 요청은 제안 뒤의 것이거나 이만큼 안의 것만 보인다. */
const RECENT_CALL_MS = 2 * 60 * 1000;

function waitingProposal() {
  const p = instancesState?.proposal;
  return p && p.status === 'waiting_ai' ? p : null;
}

/** 기다림 상자가 보일 때인가. AI 의 확인을 기다리는 제안이 있거나 커서가 AI 에게 있다. */
function waitingForAi() {
  return !!waitingProposal() || aiHoldsCursor();
}

function spanText(ms) {
  const all = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(all / 60);
  return m > 0 ? t('{m}분 {v2}초', { m, v2: all % 60 }) : t('{all}초', { all });
}

/** 여러 AI 의 것 가운데 가장 나중의 것. */
function newest(list) {
  return list.filter(Boolean).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] ?? null;
}

function openWaitBox() {
  if (!waitBoxTimer) waitBoxTimer = setInterval(renderWaitBox, 1000);
  renderWaitBox();
  refreshActivity();
  syncTipWait();
}

/** 상자와 타이머를 버린다. 기다리던 활동 읽기의 응답도 버린다. */
function closeWaitBox() {
  clearInterval(waitBoxTimer);
  waitBoxTimer = null;
  waitBox.hidden = true;
  waitBox.replaceChildren();
  syncTipWait();
}

/**
 * AI 의 활동을 읽어 위쪽 줄의 받는 대화 버튼(원격 화면에서는 눈)과, 열려 있으면 기다림 상자를 다시 그린다. 작업을 바꿨거나 더 나중의 읽기가 있으면
 * 늦게 온 응답은 버린다.
 */
async function refreshActivity() {
  if (!documentId) return;
  const mine = ++activitySeq;
  const doc = documentId;
  let out;
  try {
    out = await api(`/api/documents/${encodeURIComponent(doc)}/activity`);
  } catch {
    return;
  }
  if (mine !== activitySeq || doc !== documentId || out.ok === false || !Array.isArray(out.ai)) return;
  activityState = { doc, ai: out.ai };
  renderReceiver();
  if (waitBoxTimer) renderWaitBox();
}

// ---- 알림 표시(rawdev 2026-11-29 "aic watch가 켜져 있는지 사용자가 명확히 인지할 필요가 있어"). AI 는 aic bridge 나 aic watch 가 이 작업을
// 지켜보고 있어야 화면에서 보낸 것으로 깨어난다. 코어는 AI 키의 알림 연결이 열려 있는 동안을 지켜보는 것으로 본다(032 22절 2번).
// Claude Code 의 aic watch 는 AI 를 깨우면 끝나고 AI 가 일을 마친 뒤 다시 켜므로, 그 사이는 꺼짐과 따로 보인다.
// 이 AI 의 aic watch 가 돌고 있지만 다른 작업을 지켜보면 그 작업의 이름과 함께 따로 보인다(rawdev 2026-12-07). 꺼짐은 이 AI 의 aic watch 가
// 어느 작업에서도 돌지 않을 때다.
// 연결은 열려 있지만 대화창을 깨우지 못하면 따로 보인다(stuck, rawdev 2026-12-08). Codex 에서 AI 가 끝나면서 깨우는 aic watch 를 돌렸는데 화면은
// 켜짐이라 사람이 알 수 없었다. 코어가 실은 wakes(연결의 종류, Codex watcher 의 상태, 그 AI 의 대화가 Codex 인지)로 가른다.
// Claude Code 대화는 aic bridge 가 스스로 깨우기도 한다(wakes.inbox, turn-taking.md 5절). 그 지켜보기는 AI 가 일하는 동안에도 켜져 있다. 그래서 글은 aic watch
// 가 아니라 알림이 켜졌는지를 말하고, aic watch 는 켜야 할 때만 말한다.
// 이 컴퓨터의 화면에서는 받는 대화 버튼이 이것까지 말하므로 눈을 두지 않는다(rawdev 2026-12-24 "합치기"). 눈은 받는 대화를 읽을 수 없는 원격 화면과 옛
// 코어에만 남는다. 위쪽 소식 줄에 흐르던 꺼짐 경고도 그때 없앴다. 작업을 그냥 보고 있을 때는 AI 대화가 없는 것이 보통이다.

/** 이 컴퓨터의 AI 의 참여자 id(코어의 AI_ID). 다른 것은 다른 컴퓨터의 AI 이고 받는 대화의 목록에 없다. */
const LOCAL_AI = 'ai-1';
/** 이 작업에서 읽은 AI 의 활동. 아직 읽지 못했으면 null 이다. */
const activityNow = () => (activityState && activityState.doc === documentId ? activityState.ai : null);

/** 코어가 켠 Codex watcher 의 상태 가운데 그 대화를 깨운다고 볼 수 없는 것. 시작 칸의 WATCH_PROBLEMS 와 같다. */
const WATCH_STUCK = ['failed', 'uncertain', 'stopped'];

/**
 * 이 작업에 열린 그 AI 의 지켜보기가 대화창을 깨울 수 있는가. 코어가 wakes 를 싣지 않았으면(원격 화면) 지금처럼 깨운다고 본다.
 * 1. 코어가 켠 Codex watcher 가운데 문제가 없는 것(연결 확인 중과 상태를 모르는 것도)이 있으면 깨운다.
 * 2. 끝나면서 깨우는 aic watch 는 Codex 를 깨우지 못한다. 그 AI 의 열린 대화가 모두 Codex 면 깨울 대화창이 없다.
 * 3. aic bridge 가 스스로 깨우는 Claude Code 대화(inbox)가 있으면 깨운다. 옛 코어는 이 칸을 싣지 않는다.
 */
function watchCanWake(a) {
  const w = a.wakes;
  if (!w || w.inbox > 0 || (w.plain === 0 && w.codex.length === 0)) return true;
  if (w.codex.some((c) => !WATCH_STUCK.includes(c.status))) return true;
  return w.plain > 0 && !(w.chats.codex > 0 && w.chats.other === 0);
}

/** 깨우지 못하는 Codex watcher 가 남긴 글. stuck 의 글 뒤에 붙인다. 없으면 빈 글이다. */
function watchStuckNote(ai) {
  for (const a of ai) for (const c of (a.watching && a.wakes?.codex) || []) if (WATCH_STUCK.includes(c.status) && c.note) return c.note;
  return '';
}

function watchStateNow(ai, now = Date.now()) {
  const watching = ai.filter((a) => a.watching);
  if (watching.some(watchCanWake)) return 'on';
  if (watching.length > 0) return 'stuck';
  if (ai.some((a) => a.watchingOther)) return 'other';
  const recent = newest([...ai.map((a) => (a.watchEndedAt ? { at: a.watchEndedAt } : null)), ...ai.map((a) => a.lastCall)]);
  if (recent && now - Date.parse(recent.at) < RECENT_CALL_MS) return 'busy';
  return 'off';
}

const WATCH_TEXT = (title) => ({
  on: t('AI 에게 알림 켜짐: 화면에서 보낸 선택과 옮기기 제안이 AI 에게 바로 갑니다'),
  other: t(
    'AI 가 다른 작업({title})의 알림을 받는 중입니다. 이 작업에서 보낸 것은 AI 가 바로 알지 못합니다. AI 에게 이 작업에서 일해 달라고 하세요',
    { title },
  ),
  busy: t('AI 가 일하는 중이라 알림이 잠시 꺼져 있습니다. 일을 마친 뒤에도 꺼져 있으면 AI 에게 aic watch 를 켜 달라고 하세요'),
  off: t('AI 에게 알림 꺼짐: 화면에서 보낸 것을 AI 가 바로 알지 못합니다. AI 에게 이 작업을 열어 달라고 하고, 그래도 꺼져 있으면 aic watch 를 켜 달라고 하세요'),
  stuck: t('aic watch 가 켜져 있지만 이 대화창을 깨우지 못합니다. 화면에서 보낸 것은 대화창에서 AI 에게 직접 말해 주세요'),
});

/** 이 작업의 받는 대화를 코어가 주지 않았는가(옛 코어, 원격). readReceiver 가 정한다. */
let receiverRefused = false;

function renderWatchState() {
  const ai = activityNow();
  if (!ai || !homeEl.hidden || (localScreen() && !receiverRefused)) {
    watchStateEl.hidden = true;
    return;
  }
  const state = watchStateNow(ai);
  const other = ai.find((a) => a.watchingOther)?.watchingOther;
  // Codex watcher 가 깨우지 못하는 까닭은 코어의 글(영어)이다. 그대로 뒤에 붙인다
  const note = state === 'stuck' ? watchStuckNote(ai) : '';
  const text = WATCH_TEXT(other ? other.title : '')[state] + (note ? ` (${note})` : '');
  watchStateEl.hidden = false;
  watchStateEl.dataset.watch = state;
  watchStateEl.title = text;
  watchStateEl.setAttribute('aria-label', text);
  watchStateEl.replaceChildren(lineIcon(state === 'on' || state === 'other' || state === 'stuck' ? 'eye' : 'eyeOff'));
}

// 누르면 상태 줄에 줄이지 않고 다 보인다. 잠시 꺼짐은 시간이 지나면 꺼짐으로 바뀌므로 가끔 다시 그린다
watchStateEl.addEventListener('click', () => setStatus(watchStateEl.title, false, true));
setInterval(() => renderReceiver(), 15_000);

// ---- 외부 연결의 표시(external-links.md 11절 6번, rawdev 2026-12-05 "플러그인 이름 + 녹색등, 검은색 등 정도면 될것 같아 tooltip으로 자세히
// 보여주고"). 위쪽 줄의 받는 대화 버튼 옆에 연결마다 "이름 ●" 하나를 둔다. 이름은 그 연결을 manifest 에 밝힌 플러그인의 이름이고, 없으면 연결의
// title, 그것도 없으면 연결 이름이다. 지금 작업의 화면이 manifest 로 밝힌 연결과 이 창이 연 뒤 주고받은 연결만 보인다. 등은 주고받는 동안과
// 마지막 호출이 끝난 뒤 linkLightHoldMs 동안 녹색이고, 그 밖에는 검은색이다. 실패해도 색은 같고 설명(title 속성)에 적는다. 누르면 이 작업에 그
// 연결의 외부 연결 화면이 있으면 그것을 보기로 연다. 끊기 버튼은 두지 않는다. 글은 속성 값과 글 노드로만 넣고 주소, 명령, 경로, 키는 코어가 싣지 않는다.
const linkLightsEl = document.getElementById('linkLights');
/** 마지막 호출이 끝난 뒤 녹색을 유지하는 시간(rawdev 2026-12-05). 화면 시험은 줄인다(tests/browser/link-lights.check.mjs). */
let linkLightHoldMs = 10_000;
/**
 * 연결마다의 표시. 창이 열려 있는 동안 둔다. declared, instance 는 지금 작업의 것이고 작업을 바꾸면 다시 읽는다. seen 은 이 창이 연 뒤 주고받은
 * 적이 있는지, running 은 시작을 받고 끝을 받지 못한 호출, endedAt 은 이 창이 마지막 끝을 받은 때, last 는 마지막으로 받은 호출이다.
 */
const linkLightItems = new Map();
/** 이 창이 끝을 받은 호출. 늦게 온 읽기가 끝난 호출을 다시 주고받는 중으로 되살리지 않게 한다. 오래된 것부터 버린다. */
const linkLightEnded = new Set();
let linkLightsSeq = 0;
let linkLightTimer = null;
/** 마지막으로 표시를 다시 읽게 한 작업의 화면 목록. 같으면 화면 목록을 읽을 때마다 다시 읽지 않는다. */
let linkLightsKey = '';

function linkLightItem(connection) {
  let item = linkLightItems.get(connection);
  if (!item) {
    item = { connection, title: null, plugin: null, declared: false, seen: false, instance: null, running: new Set(), endedAt: null, last: null };
    linkLightItems.set(connection, item);
  }
  return item;
}

/** 호출의 시작이나 끝(SSE 의 link-activity). 몸은 코어가 쓴 한 줄의 JSON 이다. 처음 보는 연결이면 이 작업의 외부 연결 화면이 있는지 읽는다. */
function onLinkActivity(raw) {
  let e;
  try {
    e = JSON.parse(raw);
  } catch {
    return;
  }
  if (!e || typeof e.connection !== 'string' || typeof e.call !== 'string' || (e.phase !== 'start' && e.phase !== 'end')) return;
  const fresh = !linkLightItems.has(e.connection) || !linkLightItems.get(e.connection).seen;
  const item = linkLightItem(e.connection);
  item.seen = true;
  // 지금 작업의 화면이 밝힌 연결이면 이름은 그 작업의 읽기(refreshLinkLights)를 따른다
  if (!item.declared) {
    item.title = typeof e.title === 'string' ? e.title : item.title;
    item.plugin = typeof e.plugin === 'string' ? e.plugin : item.plugin;
  }
  if (e.phase === 'start') {
    if (!linkLightEnded.has(e.call)) item.running.add(e.call);
  } else {
    item.running.delete(e.call);
    linkLightEnded.add(e.call);
    if (linkLightEnded.size > 500) linkLightEnded.delete(linkLightEnded.values().next().value);
    item.endedAt = Date.now();
  }
  item.last = { action: e.action, by: e.by, ok: e.phase === 'end' ? e.ok === true : null, at: e.at };
  renderLinkLights();
  if (fresh) refreshLinkLights();
}

/**
 * 지금 작업의 표시를 다시 읽는다(GET .../link-lights). reset 이면 그 작업의 것을 먼저 비운다. 작업을 바꾸거나 알림 연결을 다시 이은 때다(그 사이
 * 놓친 끝이 있을 수 있다). 늦게 온 응답은 버린다.
 */
async function refreshLinkLights(reset = false) {
  const mine = ++linkLightsSeq;
  const doc = documentId;
  if (reset) {
    for (const item of linkLightItems.values()) {
      item.declared = false;
      item.instance = null;
      item.running.clear();
    }
    renderLinkLights();
  }
  if (!doc) return;
  let out;
  try {
    out = await api(`/api/documents/${encodeURIComponent(doc)}/link-lights`);
  } catch {
    return;
  }
  if (mine !== linkLightsSeq || doc !== documentId || !out || out.ok === false || !Array.isArray(out.lights)) return;
  const instances = out.instances && typeof out.instances === 'object' ? out.instances : {};
  for (const item of linkLightItems.values()) {
    item.declared = false;
    item.instance = typeof instances[item.connection] === 'string' ? instances[item.connection] : null;
  }
  for (const l of out.lights) {
    if (!l || typeof l.connection !== 'string') continue;
    const item = linkLightItem(l.connection);
    item.declared = l.declared === true;
    item.title = typeof l.title === 'string' ? l.title : null;
    item.plugin = typeof l.plugin === 'string' ? l.plugin : null;
    item.instance = typeof l.instance === 'string' ? l.instance : item.instance;
    for (const e of Array.isArray(l.running) ? l.running : []) {
      if (typeof e?.call !== 'string' || linkLightEnded.has(e.call)) continue;
      item.running.add(e.call);
      item.seen = true;
      if (!item.last) item.last = { action: e.action, by: e.by, ok: null, at: e.at };
    }
    // 이 창을 열기 조금 전에 끝난 호출도 끝난 뒤 녹색을 유지하는 시간 안이면 녹색으로 보인다
    if (l.last && !item.last) {
      item.last = { action: l.last.action, by: l.last.by, ok: l.last.ok === true, at: l.last.at };
      const ended = Date.parse(l.last.at);
      if (item.endedAt === null && Number.isFinite(ended)) item.endedAt = ended;
    }
  }
  renderLinkLights();
}

/** 그 연결의 표시에 보일 이름. 플러그인의 이름, 연결의 title, 연결 이름의 차례다. */
function linkLightName(item) {
  return item.plugin || item.title || item.connection;
}

/** 지금 녹색인가. 주고받는 중이거나 마지막 끝을 받은 뒤 linkLightHoldMs 가 지나지 않았다. */
function linkLightTalking(item, now = Date.now()) {
  return item.running.size > 0 || (item.endedAt !== null && now - item.endedAt < linkLightHoldMs);
}

const LINK_ACTION_TEXT = () => ({ describe: t('설명 읽기'), send: t('보내기'), update: t('갱신'), observe: t('관찰'), login: t('로그인'), logout: t('로그아웃') });

/** 설명(title 속성). 연결 이름과 title, 마지막으로 주고받은 때와 하는 일, 시작한 쪽, 결과다. 주소, 명령, 경로, 키, 제조사의 글은 없다. */
function linkLightTip(item) {
  const lines = [linkLightName(item)];
  lines.push(item.title && item.title !== item.connection ? t('연결: {connection} ({title})', { connection: item.connection, title: item.title }) : t('연결: {connection}', { connection: item.connection }));
  if (item.running.size > 0) lines.push(t('지금 바깥 도구와 주고받는 중입니다'));
  const last = item.last;
  if (last) {
    lines.push(t('마지막으로 주고받은 때: {when}', { when: whenText(last.at) }));
    lines.push(t('하는 일: {action}', { action: LINK_ACTION_TEXT()[last.action] ?? '' }));
    lines.push(t('시작한 쪽: {by}', { by: last.by === 'ai' ? 'AI' : last.by === 'person' ? t('사람') : '-' }));
    lines.push(t('결과: {result}', { result: last.ok === null ? t('진행 중') : last.ok ? t('성공') : t('실패') }));
  } else lines.push(t('이 창을 연 뒤 주고받은 적이 없습니다'));
  // 그 외부 연결 화면이 이미 주 화면이면 누를 일이 없어 적지 않는다
  if (item.instance && item.instance !== shownInstance) lines.push(t('누르면 이 연결의 외부 연결 화면(실행 기록)을 엽니다'));
  return lines.join('\n');
}

/**
 * 위쪽 줄의 표시를 그린다. 마우스를 올린 설명이 사라지지 않게 있는 버튼은 그대로 두고 속성만 바꾼다. 처음 화면에서는 받는 대화 버튼처럼 숨긴다.
 * 녹색을 유지하는 시간이 끝나는 때에 다시 그린다.
 */
function renderLinkLights() {
  clearTimeout(linkLightTimer);
  linkLightTimer = null;
  const now = Date.now();
  const shown = documentId && homeEl.hidden ? [...linkLightItems.values()].filter((i) => i.declared || i.seen) : [];
  linkLightsEl.hidden = shown.length === 0;
  const keep = new Set(shown.map((i) => i.connection));
  for (const el of [...linkLightsEl.children]) if (!keep.has(el.dataset.linkLight)) el.remove();
  let next = Infinity;
  for (const item of shown) {
    let el = [...linkLightsEl.children].find((c) => c.dataset.linkLight === item.connection);
    if (!el) {
      el = h('button', { type: 'button', class: 'link-light', 'data-link-light': item.connection, on: { click: () => openLinkLight(item.connection) } }, h('span', { class: 'name' }), h('span', { class: 'lamp', 'aria-hidden': 'true' }));
      linkLightsEl.append(el);
    }
    const talking = linkLightTalking(item, now);
    const name = linkLightName(item);
    el.dataset.talking = talking ? 'true' : 'false';
    el.title = linkLightTip(item);
    el.setAttribute('aria-label', talking ? t('{name}: 바깥 도구와 주고받는 중', { name }) : t('{name}: 쉬는 중', { name }));
    el.firstChild.textContent = name;
    if (item.running.size === 0 && item.endedAt !== null && now - item.endedAt < linkLightHoldMs) next = Math.min(next, item.endedAt + linkLightHoldMs);
  }
  if (next !== Infinity) linkLightTimer = setTimeout(renderLinkLights, Math.max(0, next - Date.now()) + 20);
}

/** 누른 표시. 이 작업에 그 연결의 외부 연결 화면이 있으면 보기로 연다. 이미 주 화면이면 그대로 둔다. 없으면 아무 일도 하지 않는다. */
function openLinkLight(connection) {
  const item = linkLightItems.get(connection);
  if (!documentId || !item?.instance || item.instance === shownInstance) return;
  openView(item.instance);
}

/**
 * AI 가 답하러 올지를 사람의 말로 고른다(032 22절 4번). 연결이 열려 있는지만 보면 aic watch 가 AI 를 깨우고 끝난 뒤와,
 * 지켜보지 않아도 도구를 부르며 일하는 AI 를 "말을 걸어야 답한다" 로 잘못 적는다.
 */
function waitState(ai, since, now, call, callAt) {
  // 지켜보는 연결이 있어도 고른 대화가 아니거나 깨울 수 없는 대화면 답하지 않는다
  if (ai.some((a) => a.watching) && !receiverLost()) return t('AI 가 지켜보고 있습니다. 곧 답합니다');
  const ended = newest(ai.map((a) => (a.watchEndedAt ? { at: a.watchEndedAt } : null)));
  const endedAt = ended ? Date.parse(ended.at) : NaN;
  if (endedAt >= since && now - endedAt < RECENT_CALL_MS) return t('AI 를 깨웠습니다. 답을 준비하는 중입니다');
  if (call && now - callAt < RECENT_CALL_MS) {
    return callAt >= since ? t('AI 가 이 제안을 보았습니다. 답을 준비하는 중입니다') : t('AI 가 다른 일을 하는 중입니다. 다음 요청 때 이 제안을 봅니다');
  }
  return t('AI 가 쉬고 있습니다. 대화창에서 AI 에게 말을 걸어야 답합니다. 기다리지 않으려면 [그만 기다리기] 를 누릅니다');
}

function renderWaitBox() {
  const p = waitingProposal();
  if (!p && !aiHoldsCursor()) {
    closeWaitBox();
    return;
  }
  const now = Date.now();
  // 제안이 없으면 커서가 AI 에게 간 때부터다
  const since = Date.parse(p ? p.createdAt : (instancesState.cursor.since ?? new Date(now).toISOString()));
  const rows = [h('div', { 'data-wait': 'elapsed' }, `${p ? t('기다린 시간') : t('AI 가 작업한 시간')}: ${spanText(now - since)}`)];
  const ai = activityNow();
  if (ai) {
    const call = newest(ai.map((a) => a.lastCall));
    const callAt = call ? Date.parse(call.at) : NaN;
    if (p) rows.push(h('div', { 'data-wait': 'watching' }, waitState(ai, since, now, call, callAt)));
    // AI 가 돌려주는 것을 잊었을 수 있다. 한동안 요청이 없으면 가져오라고 알린다
    else if (now - (call && callAt > since ? callAt : since) >= RECENT_CALL_MS) rows.push(h('div', { 'data-wait': 'idle' }, t('AI 의 요청이 2분 넘게 없습니다. 끝난 것 같으면 [강제로 가져오기] 를 누릅니다')));
    if (call && (callAt >= since || now - callAt < RECENT_CALL_MS)) {
      rows.push(h('div', { 'data-wait': 'call' }, t('AI 의 마지막 요청: {v1}, {v2} 전', { v1: TOOL_WORDS()[call.tool] ?? call.tool, v2: spanText(now - callAt) })));
    }
    const doing = newest(ai.map((a) => a.doing));
    if (doing && Date.parse(doing.at) >= since) rows.push(h('div', { 'data-wait': 'doing' }, `AI: ${doing.text}`));
  }
  waitBox.hidden = false;
  waitBox.replaceChildren(...rows);
}

// ---- 팁 줄(rawdev 2026-11-26 "사용자가 대기 상태에 있다면 ai 혹은 aic가 aic 화면에 tip을 출력하게 하는거야"). 사람은 화면에서 플러그인을
// 작업에 더하지 못하고 AI 에게 말해야 하는데, AI 에게 무엇을 시킬 수 있는지 모른다. 그래서 기다림 상자 바로 아래의 한 줄(#tipLine)에 팁을
// 보인다. 화면을 열자마자 대표 팁을 보이고 사람이 [닫기] 를 누를 때까지 둔다. 사람이 AI 를 기다리는 동안(기다림 상자가 열리는 때와 같다)
// 다시 보이고, 기다림이 끝나면 그 기다림 때문에 연 줄을 닫는다. AI 가 MCP 도구의 tip 칸에 적은 팁(GET /api/tips, event: tips)이 먼저 오고
// 그다음 AIC 에 든 팁이며, 누구의 팁인지 표시한다. 글은 글자로만 넣고 링크로 만들지 않는다. 플러그인 화면 위에 겹쳐 띄우지 않는다. 닫기는
// 이 창에서 그 열림만 닫고 저장하지 않는다.
const tipLineEl = document.getElementById('tipLine');
const tipTextEl = document.getElementById('tipText');
const tipFromEl = document.getElementById('tipFrom');
/** 다음 팁으로 바꾸는 간격. 줄 위에 마우스가 있거나 포커스가 있으면 바꾸지 않는다. 글만 바꾸고 움직이는 효과는 없다. */
const TIP_TURN_MS = 12000;
/** 화면을 열자마자 보이는 대표 팁의 수. AIC 에 든 팁의 앞에서부터다. */
const TIP_FIRST = 3;
/** AIC 에 든 팁. 앞의 TIP_FIRST 개가 대표 팁이다. 코드와 문서로 확인한 것만 적고, 버튼 이름은 화면에 보이는 이름과 같게 쓴다. */
const BUILTIN_TIPS = () => [
  t('AI 에게 지금 작업에 더 쓸 만한 플러그인을 물어보세요.'),
  t('다른 플러그인을 이 작업에 더하려면 AI 에게 "마인드맵을 더해 줘" 처럼 말하세요.'),
  t('화면에서 무엇을 고르면 AI 에게 말할 칸이 나타납니다. 고른 것에 대해 바로 AI 에게 말할 수 있습니다.'),
  t('Claude Code 와 Codex 가 아닌 대화창에서는 화면에서 보낸 것이 AI 에게 저절로 전달되지 않습니다. 보낸 뒤 대화창에서 AI 에게 "화면에서 보낸 것 읽어 줘" 라고 말하세요.'),
  t('이 컴퓨터에 맞는 플러그인이 없으면 AI 에게 등록 사이트에서 찾아 달라고 하세요.'),
  // 커서를 바로 넘기는 설정은 처음부터 켜져 있다. 끌 수 있다고 알린다(rawdev 2026-12-25). 원격 화면에는 그 설정이 없다
  ...(cursorToAi && localScreen() ? [t('내가 고치는 중에도 AI 가 고치려고 하면 커서가 바로 AI 로 넘어갑니다. 원하지 않으면 설정의 "커서" 에서 끌 수 있습니다.')] : []),
  t('AI 가 작업하는 동안에도 메모는 쓸 수 있습니다.'),
  t('AI 가 작업하는 동안 기다리지 않고 지금 고치려면 위쪽 띠의 [강제로 가져오기] 를 누르세요.'),
  t('Tree 화면에서 노드 옆의 [메모 N개] 를 누르면 그 노드의 메모를 접거나 펼칩니다. 위쪽의 메모 아이콘 [메모 모두 접기] 는 모든 노드의 메모를 한 번에 접습니다.'),
  t('Mind Map, Tree, Task Tree 화면에서 녹화를 켜고 펴거나 보는 곳을 옮긴 뒤 AI 에게 부드럽게 이어 달라고 하세요. [움직이는 SVG 저장] 으로 슬라이드에 넣을 움직이는 그림을 만들 수 있습니다.'),
];
let aiTips = []; // GET /api/tips 의 팁 [{ text, at }]. 최근 것이 앞이다
let aiTipSeen = ''; // 줄에 보인 AI 의 팁 가운데 가장 나중의 at. 이보다 나중의 팁이 오면 바로 보인다
let tipOpen = null; // 줄을 연 까닭. 'start'(화면을 열 때), 'wait'(AI 를 기다릴 때). 닫혀 있으면 null 이다
let tipWaiting = false; // 지난번에 본 기다림
let tipShown = null; // 지금 보이는 팁 { text, from }
let tipTimer = null;
let tipsSeq = 0;
let tipStartPending = false; // 화면을 열 때의 줄을 AI 의 팁을 처음 읽은 뒤에 열려고 기다리는 중

/** 지금 차례의 팁. AI 의 팁(최근 것 먼저) 다음에 AIC 의 팁이다. 화면을 열 때 연 줄은 AIC 의 팁 가운데 대표 팁만 쓴다. */
function tipList() {
  const builtin = BUILTIN_TIPS();
  return [...aiTips.map((x) => ({ text: x.text, from: 'ai', at: x.at })), ...(tipOpen === 'start' ? builtin.slice(0, TIP_FIRST) : builtin).map((text) => ({ text, from: 'aic' }))];
}

function showTip(tip) {
  tipShown = tip;
  if (tip.from === 'ai' && tip.at > aiTipSeen) aiTipSeen = tip.at;
  tipTextEl.textContent = tip.text;
  tipTextEl.title = tip.text;
  tipFromEl.textContent = tip.from === 'ai' ? 'AI' : 'AIC';
  tipFromEl.dataset.tipFrom = tip.from;
  tipFromEl.title = tip.from === 'ai' ? t('AI 가 보낸 팁') : t('AIC 에 들어 있는 팁');
  tipLineEl.hidden = false;
  scheduleTip();
}

/** [다음]. 지금 보이는 팁의 다음 것이다. 지금 것이 목록에 없으면 맨 앞이다. */
function nextTip() {
  const list = tipList();
  if (list.length === 0) return;
  const at = tipShown ? list.findIndex((x) => x.from === tipShown.from && x.text === tipShown.text) : -1;
  showTip(list[(at + 1) % list.length]);
}

function scheduleTip() {
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => {
    tipTimer = null;
    if (!tipOpen) return;
    // 사람이 읽거나 누르려는 중이면 바꾸지 않는다
    if (tipLineEl.matches(':hover') || tipLineEl.contains(document.activeElement)) scheduleTip();
    else nextTip();
  }, TIP_TURN_MS);
}

/** 줄을 연다. 보지 않은 AI 의 팁이 있으면 그것부터, 아니면 지난번에 보인 팁의 다음 것부터 보인다. */
function openTipLine(reason) {
  if (tipOpen) return;
  tipOpen = reason;
  const newest = aiTips[0];
  if (newest && newest.at > aiTipSeen) showTip({ text: newest.text, from: 'ai', at: newest.at });
  else nextTip();
}

function closeTipLine() {
  tipOpen = null;
  clearTimeout(tipTimer);
  tipTimer = null;
  tipLineEl.hidden = true;
}

/** 기다림이 새로 시작되면 줄을 열고(앞에서 닫았어도), 끝나면 그 기다림 때문에 연 줄을 닫는다. 기다림 상자를 열고 닫을 때 부른다. */
function syncTipWait() {
  const now = !!documentId && waitingForAi();
  if (now === tipWaiting) return;
  tipWaiting = now;
  if (now) openTipLine('wait');
  else if (tipOpen === 'wait') closeTipLine();
}

/**
 * AI 의 팁을 읽는다. announce 면(event: tips) 새로 온 팁을 줄이 열려 있거나 기다리는 중일 때 바로 보인다. 늦게 온 응답은 버린다. 읽지
 * 못하면 AIC 의 팁만 보인다.
 */
async function refreshTips(announce) {
  const mine = ++tipsSeq;
  let r = null;
  try {
    r = await api('/api/tips');
  } catch {
    // AIC 의 팁만 보인다
  }
  if (mine !== tipsSeq) return;
  if (r?.ok !== false && Array.isArray(r?.tips)) aiTips = r.tips.filter((x) => typeof x?.text === 'string' && x.text !== '' && typeof x?.at === 'string');
  // 화면을 열 때의 줄은 처음 읽기가 끝난 뒤에 연다. AI 의 팁이 있으면 그것이 먼저다
  if (tipStartPending) {
    tipStartPending = false;
    openTipLine('start');
    return;
  }
  const newest = aiTips[0];
  if (!announce || !newest || newest.at <= aiTipSeen) return;
  if (!tipOpen && tipWaiting) tipOpen = 'wait';
  if (tipOpen) showTip({ text: newest.text, from: 'ai', at: newest.at });
}

tipLineEl.querySelector('[data-tip="next"]').addEventListener('click', nextTip);
tipLineEl.querySelector('[data-tip="close"]').addEventListener('click', closeTipLine);

// ---- 새 버전 알림(035 14절, rawdev 2026-12-01 "알람만 해"). 설치 패키지 aicommunicator 나 등록 사이트에서 받은 플러그인에 새 버전이 있으면
// 위쪽에 작은 한 줄을 보인다. 누르면 터미널에서 실행할 명령과 [복사] 가 열린다. 화면은 알리기만 하고 아무것도 설치하지 않는다. [닫기] 는 그때
// 보인 버전들을 이 브라우저의 localStorage 에 남겨 같은 버전으로는 다시 보이지 않게 한다. 더 새 버전이 나오면 다시 보인다. 코어는 켠 뒤 한 번
// 확인하고 GET /api/updates(사람 키만)로 마지막 결과를 준다. 알림 연결을 다시 이을 때(코어를 다시 켰을 때)도 다시 읽는다.
// 같은 줄에 등록 사이트의 소식(코어가 하루 한 번 GET /api/home 에서 고른 것, rawdev 2026-12-15)도 보인다. 새 플러그인은 "등록 사이트의 새 플러그인:
// 이름, 이름" 으로 적고(수가 아니라 이름, rawdev 2026-12-16), 펼치면 이름마다 사이트의 그 플러그인 쪽 링크가 새 창으로 열린다.
// 이름은 다른 사람이 쓴 글이라 글로만 넣는다(h 가 글 노드로 넣는다).
// 사이트의 글(새소식과 공지, 같은 GET /api/home 에서 코어가 고른 것, rawdev 2026-12-16, aic-registry 의 news-plan 4절)도 같은 줄에 보인다. 글이 하나면
// 그 제목을, 여럿이면 공지를 앞에 두고 제목들을 " | " 로 이어 보이고, 펼치면 제목마다 사이트의 그 글 쪽 링크와 글 목록 링크가 새 창으로 열린다. 공지에는
// "공지" 를 붙인다.
// 소식은 이 화면의 위쪽에서 늘 흐른다(rawdev 2026-12-16 "main 화면 상단에 marquee로 보여야해"). 아직 보지 않은 것만 보이던 때는 처음 읽은 것을 모두 본
// 것으로 두어 줄이 거의 보이지 않았다. 이제는 최근 것을 늘 보인다: 고정된 공지는 고정된 동안, 사이트의 글과 새 플러그인은 올린 지 14일 안이다. [닫기] 는
// 그때 보인 것만 이 브라우저의 localStorage 에 남겨 숨기고, 새 글이나 새 플러그인이 생기면 다시 흐른다. 줄의 오른쪽 끝에는 흐르지 않는 작은 링크 셋
// (플러그인 더 찾기, 커뮤니티, 모든 소식)이 있어, 보일 소식이 없어도 사이트 소식을 주는 코어면 줄이 링크만으로 남는다. 원격 화면도 소식은 같고, 새 버전과
// 설치 명령은 코어가 원격 화면에 싣지 않는다.
const updateLineEl = document.getElementById('updateLine');
const UPDATES_CLOSED = 'aic-updates-closed'; // 닫은 버전들(JSON 배열, "이름@버전")
// 닫은 사이트 소식의 플러그인 id 와 닫은 사이트 글의 번호(JSON 배열). 예전 열쇠(aic-site-news-seen, aic-site-posts-seen)는 처음 읽은 것을 사람이 닫지
// 않았어도 모두 넣어 두었으므로 쓰지 않는다. 쓰면 이미 소식을 읽은 브라우저에서 지금의 소식이 다시 숨는다
const SITE_NEWS_CLOSED = 'aic-site-news-closed';
const SITE_POSTS_CLOSED = 'aic-site-posts-closed';
const CLOSED_KEEP = 200; // 닫은 것을 남기는 수. 넘으면 오래된 것부터 버린다
const SITE_RECENT_MS = 14 * 24 * 60 * 60 * 1000; // 소식이 줄에 보이는 기간(올린 지 14일)
const SITE_CLOCK_SLACK_MS = 24 * 60 * 60 * 1000; // 올린 때가 이 컴퓨터의 시계보다 이만큼 앞서도 최근 것으로 본다(시계가 어긋난 컴퓨터)
const UPDATE_MARQUEE_SPEED = 40; // 흐르는 글의 빠르기(초당 px). 너무 빠르지 않게 한다(rawdev 2026-12-16)
let updateState = null; // GET /api/updates 의 { package, plugins, site }. 읽지 못했거나 확인을 껐으면 null
let updateOpen = false; // 명령을 펼쳤는가
let updateSeq = 0;
let updateShown = { keys: [], news: [], posts: [] }; // 마지막으로 그린 줄에 보인 버전 열쇠, 플러그인 id, 글 번호. [닫기] 가 이것만 남긴다
const updateClosedHere = new Set(); // localStorage 에 쓰지 못해도 이 화면에서는 닫는다
const siteNewsClosedHere = new Set(); // 사이트 소식과 글도 같다
const sitePostsClosedHere = new Set();

/** 알린 버전마다 하나의 열쇠. [닫기] 는 이것들을 남긴다. */
function updateKeys(u) {
  return [...(u.package ? [`aicommunicator@${u.package.latest}`] : []), ...u.plugins.map((p) => `${p.id}@${p.latest}`)];
}

/** 링크로 열어도 되는 주소인가. 코어가 만든 주소지만 화면도 http(s) 만 받는다(sitePageLink 와 같다). */
const webAddress = (v) => typeof v === 'string' && /^https?:\/\//i.test(v);

/** 때의 글을 밀리초로. 읽지 못하면 NaN 이다. */
const timeOf = (v) => (typeof v === 'string' ? Date.parse(v) : NaN);

/**
 * 응답의 사이트 소식과 글. 모양이 틀린 항목은 버린다. 없거나 틀리면 null 이다. 글(posts)을 주지 않는 코어면 posts 가 null 이다. 글 목록 쪽 주소가
 * http(s) 가 아니면 newsPage 가 null 이다. at 은 올린 때(밀리초)이고, 읽지 못하면 NaN 이라 최근 것으로 보지 않는다.
 */
function siteNewsFrom(r) {
  const s = r?.site;
  if (!s || typeof s !== 'object' || !Array.isArray(s.items) || !webAddress(s.home)) return null;
  const items = s.items
    .filter((x) => x && typeof x.id === 'string' && typeof x.title === 'string' && webAddress(x.url))
    .map((x) => ({ id: x.id, title: x.title, url: x.url, at: timeOf(x.publishedAt) }));
  const posts = Array.isArray(s.posts)
    ? s.posts
        .filter((x) => x && Number.isSafeInteger(x.id) && x.id > 0 && (x.kind === 'news' || x.kind === 'notice') && typeof x.title === 'string' && webAddress(x.url))
        .map((x) => ({ id: x.id, kind: x.kind, title: x.title, url: x.url, pinned: x.pinned === true, at: timeOf(x.publishedAt) }))
    : null;
  return { home: s.home, items, posts, newsPage: webAddress(s.newsPage) ? s.newsPage : null };
}

/** 최근 것인가. 올린 때가 지금에서 14일 안이다. 시계가 어긋난 컴퓨터를 생각해 하루까지는 앞날의 때도 받는다. */
function recentTime(at, now) {
  return Number.isFinite(at) && at - now < SITE_CLOCK_SLACK_MS && now - at < SITE_RECENT_MS;
}

/** localStorage 에 남긴 닫은 것(JSON 배열 가운데 ok 를 지나는 것)과 이 화면에서 닫은 것. 읽지 못하면 이 화면에서 닫은 것만이다. */
function closedSet(key, here, ok) {
  let saved = [];
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(v)) saved = v.filter((x) => ok(x));
  } catch {
    // 읽지 못하면 이 화면에서 닫은 것만 본다
  }
  return new Set([...saved, ...here]);
}

/** 닫은 것을 남긴다. 오래된 것부터 버려 CLOSED_KEEP 개까지 둔다. 저장하지 못하면 이 화면에서만 닫는다. */
function rememberClosed(key, here, ok, ids) {
  for (const id of ids) here.add(id);
  try {
    localStorage.setItem(key, JSON.stringify([...closedSet(key, here, ok)].slice(-CLOSED_KEEP)));
  } catch {
    // 저장하지 못하면 이 화면에서만 닫는다
  }
}

const isText = (x) => typeof x === 'string';
const isPostId = (x) => Number.isSafeInteger(x);

function closedUpdateKeys() {
  return closedSet(UPDATES_CLOSED, updateClosedHere, isText);
}

/**
 * 지금 줄에 보일 사이트의 것: 올린 지 14일 안의 새 플러그인과 글, 그리고 고정된 공지(올린 때와 상관없이 고정된 동안) 가운데 이 브라우저에서 닫지
 * 않은 것이다. 글은 코어가 준 차례(고정된 공지가 앞)다.
 */
function shownSite(u, now = Date.now()) {
  const s = u?.site;
  if (!s) return { news: [], posts: [] };
  const closedNews = closedSet(SITE_NEWS_CLOSED, siteNewsClosedHere, isText);
  const closedPosts = closedSet(SITE_POSTS_CLOSED, sitePostsClosedHere, isPostId);
  return {
    news: s.items.filter((x) => recentTime(x.at, now) && !closedNews.has(x.id)),
    posts: (s.posts ?? []).filter((x) => (x.pinned || recentTime(x.at, now)) && !closedPosts.has(x.id)),
  };
}

/**
 * 마지막 확인 결과를 읽는다. 늦게 온 응답은 버린다. 읽지 못하면 알림을 보이지 않는다. 원격 화면도 읽는다. 코어가 원격 화면에는 사이트의 소식과 글만
 * 싣는다(새 버전과 설치 명령은 이 컴퓨터의 사람의 일이다).
 */
async function refreshUpdates() {
  const mine = ++updateSeq;
  let r = null;
  try {
    // 코어가 등록 사이트에 묻는 동안 기다릴 수 있고 사람이 누른 일이 아니므로 다른 작업을 기다리는 표시에서 뺀다
    r = await api('/api/updates', { waitNote: false });
  } catch {
    // 옛 코어이거나 읽지 못했다
  }
  if (mine !== updateSeq) return;
  updateState = r && r.ok !== false && !r.off ? { package: r.package ?? null, plugins: Array.isArray(r.plugins) ? r.plugins : [], site: siteNewsFrom(r) } : null;
  renderUpdates();
}

/** [닫기]. 마지막으로 그린 줄에 보인 버전들과 사이트 소식과 글만 남긴다. 그 뒤에 생긴 새 글과 새 플러그인은 다시 보인다. */
function closeUpdates() {
  const shown = updateShown;
  if (shown.keys.length) rememberClosed(UPDATES_CLOSED, updateClosedHere, isText, shown.keys);
  if (shown.news.length) rememberClosed(SITE_NEWS_CLOSED, siteNewsClosedHere, isText, shown.news);
  if (shown.posts.length) rememberClosed(SITE_POSTS_CLOSED, sitePostsClosedHere, isPostId, shown.posts);
  updateOpen = false;
  renderUpdates();
}

/** 새 창으로 여는 링크. 글은 글 노드로만 넣는다. */
function newWindowLink(href, text, extra = {}) {
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer', ...extra }, text);
}

/** 명령 한 줄과 [복사]. 명령은 고칠 수 없는 칸에 보인다. */
function updateCommand(text, label) {
  const field = h('input', { type: 'text', class: 'guide-cmd', readonly: true, value: text, 'aria-label': label, 'data-update-command': text });
  return [field, copyRow(text, field, label)];
}

/**
 * 줄의 오른쪽 끝에 늘 있는 작은 링크 셋(rawdev 2026-12-16): 사이트의 처음 화면(플러그인 더 찾기), 커뮤니티, 사이트의 글 목록(모든 소식). 흐르는 칸
 * 밖에 있어 움직이지 않고 새 창으로 연다. 사이트 소식을 주지 않는 코어면 없다. 사이트 주소는 코어가 만든 http(s) 주소이고(siteNewsFrom 이 검사한다),
 * 어느 링크에도 사람이나 컴퓨터를 가리는 값을 붙이지 않는다. 커뮤니티 주소(COMMUNITY_URL)는 플러그인 창 아래의 링크(pluginLinksView) 곁에 있다.
 */
function updateLinksView(site) {
  if (!site) return null;
  return h(
    'span',
    { class: 'update-links', 'data-update': 'links' },
    newWindowLink(site.home, t('플러그인 더 찾기'), { 'data-update-link': 'plugins' }),
    newWindowLink(COMMUNITY_URL, t('커뮤니티'), { 'data-update-link': 'community' }),
    site.newsPage ? newWindowLink(site.newsPage, t('모든 소식'), { 'data-update-link': 'news' }) : null,
  );
}

function renderUpdates() {
  const u = updateState;
  const keys = u ? updateKeys(u) : [];
  const closed = closedUpdateKeys();
  // 새 버전은 닫지 않은 것이 하나라도 있으면 모두 보인다. 사이트 소식과 글은 최근 것 가운데 닫지 않은 것을 보인다
  const showUpdates = keys.length > 0 && !keys.every((k) => closed.has(k));
  const { news, posts } = shownSite(u);
  updateShown = { keys: showUpdates ? keys : [], news: news.map((x) => x.id), posts: posts.map((x) => x.id) };
  const links = updateLinksView(u?.site);
  const any = showUpdates || news.length > 0 || posts.length > 0;
  // 보일 소식이 없어도 사이트 소식을 주는 코어면 링크만 남긴다. 사이트 소식이 없는 코어(확인을 껐거나 아직 읽지 못함)면 예전처럼 숨긴다
  if (!any && !links) {
    updateOpen = false;
    updateLineEl.hidden = true;
    updateLineEl.replaceChildren();
    return;
  }
  if (!any) {
    updateOpen = false;
    updateLineEl.replaceChildren(h('div', { class: 'update-head' }, links));
    updateLineEl.hidden = false;
    return;
  }
  const names = [...(u.package ? [`aicommunicator ${u.package.latest}`] : []), ...(u.plugins.length ? [t('플러그인 {count}개', { count: u.plugins.length })] : [])];
  // 수가 아니라 내용을 적는다(rawdev 2026-12-16). 글이 하나면 그 제목을, 여럿이면 공지를 앞에 두고 제목마다 공지 표시를 붙여 " | " 로 잇는다.
  // 제목은 다른 곳에서 온 글이라 글 노드로만 들어간다
  const postTitles = [...posts.filter((x) => x.kind === 'notice'), ...posts.filter((x) => x.kind !== 'notice')].map((x) =>
    x.kind === 'notice' ? t('[공지] {title}', { title: x.title }) : x.title,
  );
  const postLine = !posts.length
    ? null
    : posts.length === 1
      ? posts[0].kind === 'notice'
        ? t('등록 사이트 공지: {title}', { title: posts[0].title })
        : t('등록 사이트 소식: {title}', { title: posts[0].title })
      : t('등록 사이트 소식: {title}', { title: postTitles.join(' | ') });
  const said = [
    ...(showUpdates ? [t('새 버전이 있습니다: {names}', { names: names.join(', ') })] : []),
    // 새 플러그인도 이름을 적는다
    ...(news.length ? [t('등록 사이트의 새 플러그인: {names}', { names: news.map((x) => x.title).join(', ') })] : []),
    ...(postLine ? [postLine] : []),
  ];
  const toggle = () => {
    updateOpen = !updateOpen;
    renderUpdates();
    // 다시 그려도 누른 버튼에 포커스를 둔다(키보드로 여닫을 때)
    updateLineEl.querySelector('[data-update="toggle"]')?.focus();
  };
  // 한 가지만 있으면 그것을 보는 말을, 여럿이면 "자세히 보기" 를 둔다
  const kinds = [showUpdates, news.length > 0, posts.length > 0].filter(Boolean).length;
  const toggleTitle = kinds > 1 ? t('자세히 보기') : showUpdates ? t('설치 명령 보기') : news.length ? t('새 플러그인 보기') : t('소식 보기');
  // 보일 것이 있으면 줄의 글이 늘 흐른다(rawdev 2026-12-16). 움직임을 줄이는 설정이어도 흐른다(rawdev 의 결정). 글은 한 번만 넣어 화면 낭독기가 한 번
  // 읽는다. 링크 셋은 흐르는 칸 밖, 줄의 오른쪽 끝에 있다
  const head = h(
    'div',
    { class: 'update-head' },
    h(
      'button',
      { type: 'button', class: 'update-toggle update-marquee', 'aria-expanded': String(updateOpen), title: toggleTitle, 'data-update': 'toggle', on: { click: toggle } },
      h('span', { class: 'update-marquee-track', 'data-update': 'marquee' }, said.join('. ')),
    ),
    button(t('닫기'), closeUpdates, 'btn', { title: news.length || posts.length ? t('이 알림을 다시 보이지 않습니다') : t('이 버전들의 알림을 다시 보이지 않습니다'), 'data-update': 'close' }),
    links,
  );
  const body = !updateOpen
    ? null
    : h(
        'div',
        { class: 'update-body', 'data-update': 'body' },
        showUpdates && u.package
          ? [
              // 끄는 명령이 먼저다. Windows 에서는 켜진 AIC 가 올린 파일을 지우거나 덮어쓸 수 없어 켠 채 설치하면 실패할 수 있다(035 14절 22번)
              h('p', null, t('aicommunicator {latest} 이 나왔습니다. 지금 쓰는 버전은 {current} 입니다. 켜진 AIC 가 설치할 파일을 쥐고 있으면 설치가 실패하므로, 터미널에서 아래 차례대로 AIC 를 끄고 설치한 뒤 다시 켭니다.', { latest: u.package.latest, current: u.package.current })),
              updateCommand('aic stop', t('끄는 명령')),
              updateCommand('npm i -g aicommunicator', t('설치 명령')),
              updateCommand('aic start', t('켜는 명령')),
            ]
          : null,
        showUpdates && u.plugins.length
          ? [
              h('p', null, t('등록 사이트에 새 버전이 있는 플러그인입니다. 터미널에서 아래 명령으로 바꿉니다. 켜진 코어를 다시 켤지는 그 명령이 묻습니다.')),
              h(
                'ul',
                null,
                u.plugins.map((p) => {
                  const line = t('{title} ({id}): {current} 에서 {latest} 로', { title: p.title ?? p.id, id: p.id, current: p.current, latest: p.latest });
                  // 이 컴퓨터의 등록 사이트에서 받은 것은 사이트의 그 플러그인 쪽으로 간다(코어가 page 를 준다). 다른 곳에서 받은 것은 글만 둔다
                  return h('li', { 'data-update-plugin': p.id }, webAddress(p.page) ? newWindowLink(p.page, line, { 'data-update-page': p.id }) : line);
                }),
              ),
              updateCommand('aic plugin update', t('플러그인 바꾸는 명령')),
            ]
          : null,
        news.length
          ? [
              h('p', null, t('등록 사이트에 14일 안에 올라온 플러그인입니다. 이름을 누르면 사이트의 그 플러그인 쪽이 새 창으로 열립니다.')),
              h('ul', { 'data-update': 'news' }, news.map((x) => h('li', { 'data-site-news': x.id }, newWindowLink(x.url, x.title, { 'data-site-news-link': x.id }), ` (${x.id})`))),
              h('p', null, newWindowLink(u.site.home, t('플러그인 더 찾기'), { 'data-site-home': '' })),
            ]
          : null,
        posts.length
          ? [
              h('p', null, t('등록 사이트에 올라온 새소식과 공지입니다. 제목을 누르면 사이트의 그 글이 새 창으로 열립니다.')),
              h(
                'ul',
                { 'data-update': 'posts' },
                posts.map((x) =>
                  h(
                    'li',
                    { 'data-site-post': String(x.id), 'data-site-post-kind': x.kind },
                    x.kind === 'notice' ? [h('span', { class: 'update-notice-mark' }, t('공지')), ' '] : null,
                    newWindowLink(x.url, x.title, { 'data-site-post-link': String(x.id) }),
                  ),
                ),
              ),
              u.site.newsPage ? h('p', null, newWindowLink(u.site.newsPage, t('모든 소식'), { 'data-site-news-page': '' })) : null,
            ]
          : null,
        h('p', { class: 'meta' }, showUpdates ? t('AIC 는 알리기만 하고 아무것도 설치하지 않습니다.') : t('AIC 는 하루 한 번 등록 사이트의 처음 화면 목록을 읽습니다. 아무 값도 보내지 않고, AIC_NO_UPDATE_CHECK=1 로 끕니다.')),
      );
  updateLineEl.replaceChildren(head, ...(body ? [body] : []));
  updateLineEl.hidden = false;
  paceMarquee();
}

/**
 * 흐르는 글의 빠르기를 초당 UPDATE_MARQUEE_SPEED(40px)쯤으로 맞추고(rawdev 2026-12-16 "속도 너무 빠르지 않게"), 처음에는 글이 줄의 왼쪽 끝에서
 * 시작하게 한다. 너비를 재지 못하면 CSS 의 기본값(느린 쪽)을 쓴다. 창의 너비가 바뀌면 줄 너비가 바뀌므로 다시 맞춘다.
 */
function paceMarquee() {
  const track = updateLineEl.querySelector('[data-update="marquee"]');
  const box = track?.parentElement;
  if (!track || !box || !(track.offsetWidth > 0) || !(box.clientWidth > 0)) return;
  // 글 앞의 빈칸이 줄 너비만큼이라, 줄 너비만큼 지난 때에서 시작하면 글이 왼쪽 끝에 있다
  track.style.setProperty('--update-marquee-duration', `${(track.offsetWidth / UPDATE_MARQUEE_SPEED).toFixed(2)}s`);
  track.style.setProperty('--update-marquee-delay', `${(-box.clientWidth / UPDATE_MARQUEE_SPEED).toFixed(2)}s`);
}
window.addEventListener('resize', paceMarquee);

// ---- 사용 통계 보내기(rawdev 2026-12-03, registry.md 6절) ----
// 위쪽 줄의 아이콘 버튼 하나다. 처음에 꺼져 있다. 누르면 창이 열린다. 꺼져 있으면 다음에 보낼 보고의 JSON 그대로와 [보내기], [취소] 를 보이고,
// 사람이 [보내기] 를 눌러야 켜진다. 켜져 있으면 마지막으로 보낸 보고(때와 JSON), 다음 보고, [끄기] 를 보인다. 숫자를 모아 두는 파일의 경로도
// 보인다. 읽기와 켜고 끄기는 사람 키만 받는 GET, POST /api/usage-stats 다. AI 는 켜지 못한다. 읽지 못하면(옛 코어) 버튼을 숨긴다.
const statsBtn = document.getElementById('statsOpen');
const statsDialog = document.getElementById('statsDialog');
const statsBody = document.getElementById('statsBody');
let statsState = null; // GET /api/usage-stats 의 답
let statsBusy = false;
let statsError = '';
let statsSeq = 0;

const STATS_FORCED_OFF = () => t('환경 변수 AIC_NO_STATS 로 꺼 두어 켤 수 없습니다. 모으지도 보내지도 않습니다.');

async function refreshStats() {
  if (!localScreen()) return;
  const mine = ++statsSeq;
  let r = null;
  try {
    r = await api('/api/usage-stats');
  } catch {
    // 옛 코어이거나 읽지 못했다
  }
  if (mine !== statsSeq) return;
  statsState = r && r.ok !== false && typeof r.on === 'boolean' ? r : null;
  renderStatsButton();
  renderStatsPrompt();
  if (!statsDialog.hidden) renderStats();
}

// 처음 화면의 사용 통계 안내(rawdev 2026-12-03 "aic page를 처음 실행할때 통계 보내기 꺼진채로 page 띄워줘"). 위쪽 줄 아래의 얇은 띠이고 작업을
// 가리지 않는다. 코어가 ask 를 줄 때만 보인다. 꺼져 있고, [다시 보지 않기] 를 누르지 않았고, 이 코어가 켜진 동안 닫지 않았을 때다. [켜기] 는 위쪽
// 줄의 버튼과 같은 창(보낼 JSON 을 보이고 [보내기], [취소])을 연다. 띠의 어느 버튼도 사용 통계를 켜지 않는다. [나중에] 와 [켜기] 는 이 코어가 켜진
// 동안만 닫고, [다시 보지 않기] 는 코어가 usage-stats.json 에 적는다
const statsPromptEl = document.getElementById('statsPrompt');
let statsPromptClosed = false; // 이 화면에서 닫았다. 코어에 알리지 못해도 다시 보이지 않는다

function renderStatsPrompt() {
  if (!statsState?.ask || statsState.on || statsPromptClosed) {
    statsPromptEl.hidden = true;
    statsPromptEl.replaceChildren();
    return;
  }
  statsPromptEl.replaceChildren(
    h('span', { class: 'stats-switch', role: 'img', 'aria-label': t('사용 통계 보내기: 꺼짐') }, h('span', { class: 'track', 'aria-hidden': 'true' }), t('꺼짐')),
    h('span', { class: 'text' }, t('사용 통계 보내기가 꺼져 있습니다. 켜 주시면 어떤 플러그인이 실제로 쓰이는지 알 수 있어 AIC 와 플러그인을 유지하고 고치는 데 도움이 됩니다. 보내는 것은 플러그인 id 와 버전, 화면을 연 횟수, aicommunicator 버전, 운영체제, AI 앱 이름뿐이고 작업의 내용은 보내지 않습니다. [켜기] 를 누르면 보낼 JSON 을 먼저 보여 드립니다.')),
    button(t('켜기'), () => answerStatsPrompt('later', true), 'btn primary', { 'data-stats-prompt': 'on' }),
    button(t('나중에'), () => answerStatsPrompt('later'), 'btn', { 'data-stats-prompt': 'later' }),
    button(t('다시 보지 않기'), () => answerStatsPrompt('never'), 'btn', { 'data-stats-prompt': 'never' }),
  );
  statsPromptEl.hidden = false;
}

/** 띠를 닫고 코어에 알린다. open 이면 위쪽 줄의 버튼과 같은 창을 연다(켜는 것은 그 창의 [보내기] 다). */
async function answerStatsPrompt(answer, open = false) {
  statsPromptClosed = true;
  renderStatsPrompt();
  if (open) openStats();
  try {
    const r = await api('/api/usage-stats', { method: 'POST', body: JSON.stringify({ prompt: answer }) });
    if (r.ok === false) throw new Error(refusalText(r));
  } catch (e) {
    setStatus(e.message, true);
  }
}

/** 버튼의 이름에 켜졌는지를 넣는다. 켜져 있으면 강조색이다(index.html 의 data-stats). */
function renderStatsButton() {
  const s = statsState;
  statsBtn.hidden = !s;
  if (!s) return;
  const label = s.forcedOff ? t('사용 통계 보내기: AIC_NO_STATS 로 꺼짐') : s.on ? t('사용 통계 보내기: 켜짐') : t('사용 통계 보내기: 꺼짐');
  statsBtn.setAttribute('title', label);
  statsBtn.setAttribute('aria-label', label);
  statsBtn.setAttribute('data-stats', s.forcedOff ? 'forced' : s.on ? 'on' : 'off');
}

/** 보고를 사이트에 보내는 JSON 그대로 보인다. 글 노드로만 그린다. */
const statsJson = (report, kind) => h('pre', { class: 'stats-json', 'data-stats-json': kind }, JSON.stringify(report, null, 2));

function renderStats() {
  const s = statsState;
  const parts = [];
  if (statsError) parts.push(h('p', { class: 'pl-notice', role: 'alert' }, statsError));
  const close = button(t('닫기'), closeStats, 'btn', { disabled: statsBusy, 'data-stats-action': 'close' });
  if (!s) {
    statsBody.replaceChildren(...parts, h('p', { class: 'empty' }, t('불러오는 중')), h('div', { class: 'actions' }, close));
    return;
  }
  const fileLine = h('p', { class: 'meta', 'data-stats-file': '' }, t('보내기 전의 숫자와 마지막으로 보낸 보고는 이 컴퓨터의 파일에 있습니다: {file}', { file: s.file }));
  if (s.forcedOff) {
    parts.push(h('p', null, STATS_FORCED_OFF()), fileLine, h('div', { class: 'actions' }, close));
  } else if (!s.on) {
    parts.push(
      h('p', null, t('켜면 UTC(세계 표준시) 날짜가 끝난 날의 보고를 하루에 한 번 {url} 로 보냅니다. 아래는 다음에 보낼 보고의 JSON 그대로입니다. 플러그인 화면을 열면 plugins 에, 연결한 AI 앱은 ai 에 더해집니다.', { url: s.url })),
      statsJson(s.next, 'next'),
      h('p', { class: 'meta' }, t('작업의 내용, 문서와 파일의 이름, 경로, 작업 id, 컴퓨터 id, 설치 id, 계정은 보내지 않습니다. 이 컴퓨터에서만 쓰는 플러그인은 적지 않습니다.')),
      fileLine,
      h(
        'div',
        { class: 'actions' },
        button(t('보내기'), () => setStats(true), 'btn primary', { disabled: statsBusy, 'data-stats-action': 'on' }),
        button(t('취소'), closeStats, 'btn', { disabled: statsBusy, 'data-stats-action': 'cancel' }),
      ),
    );
  } else {
    parts.push(
      h('h3', null, t('마지막으로 보낸 보고')),
      s.lastSent
        ? [h('p', { class: 'meta' }, t('보낸 때: {at}', { at: whenText(s.lastSent.at) })), statsJson(s.lastSent.report, 'last')]
        : h('p', { class: 'empty', 'data-stats-json': 'last' }, t('아직 보낸 보고가 없습니다.')),
      h('h3', null, t('다음에 보낼 보고')),
      h('p', { class: 'meta' }, t('{after} 뒤에 AIC 가 켜져 있으면 보냅니다.', { after: whenText(s.sendAfter) })),
      statsJson(s.next, 'next'),
      fileLine,
      h('div', { class: 'actions' }, button(t('끄기'), () => setStats(false), 'btn danger', { disabled: statsBusy, 'data-stats-action': 'off' }), close),
    );
  }
  statsBody.replaceChildren(...parts);
}

/** [보내기] 와 [끄기]. 사람 키로 POST 한다. 답으로 받은 상태를 그대로 그린다. */
async function setStats(on) {
  if (statsBusy) return;
  statsBusy = true;
  statsError = '';
  renderStats();
  try {
    const r = await api('/api/usage-stats', { method: 'POST', body: JSON.stringify({ on }) });
    if (r.ok === false) throw new Error(r.reason === 'stats_forced_off' ? STATS_FORCED_OFF() : refusalText(r));
    statsSeq += 1;
    statsState = r;
    setStatus(on ? t('사용 통계를 켰습니다') : t('사용 통계를 껐습니다'));
  } catch (e) {
    statsError = e.message;
  }
  statsBusy = false;
  renderStatsButton();
  renderStatsPrompt();
  renderStats();
}

function openStats() {
  statsDialog.hidden = false;
  statsError = '';
  renderStats();
  // 다음 보고는 열 때마다 새로 읽는다
  refreshStats();
}

function closeStats() {
  if (statsBusy) return;
  statsDialog.hidden = true;
}

statsBtn.addEventListener('click', openStats);
closeOnBackdrop(statsDialog, closeStats);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !statsDialog.hidden) closeStats();
});
// ---- 사용 통계 보내기 끝 ----

// ---- 휴대폰에서 접속하기(install-and-cli.md 12절 8번, host-screen.md 2.1절, phone-link.md) ----
// 위쪽 줄의 휴대폰 버튼 하나가 작은 창을 연다. 휴대폰 앱과 휴대폰 브라우저의 두 칸이 있고 한 번에 하나만 그린다. QR 코드 둘이 함께 보이면 다른 것을
// 비추기 쉽다. 휴대폰 앱은 이 칸의 끝에 있고, 여기부터는 휴대폰 브라우저다. 맨 위에 경고와 내부망 연결을 켜고 끄는 스위치가 있다(rawdev 2026-12-25). 브라우저는 이 컴퓨터의 내부망
// 주소를 모르므로 사람 키만 받는 GET /api/network 로 읽고, 켜고 끄는 것은 같은 주소의 POST 다. 켜져 있고 받는 192.168 주소가 있으면 그 주소의 화면
// 주소(이 화면이 가진 사람의 접속 구분자를 붙인 것)를 QR 코드와 글로 보이고, 주소가 여럿이면 고른다. 주소나 포트 때문에 받지 못하면 까닭을 보인다. QR
// 코드는 이 브라우저 안에서 만들고(qr.js) 창이 열리고 켜져 있는 동안만 보이며 아무 데도 적지 않는다. 다른 창이나 aic lan 이 켜고 끄거나 주소가 바뀌면
// network 알림을 받고 다시 읽는다. 원격 화면에서는 버튼을 숨긴다(applyLocalScreen).
const phoneBtn = document.getElementById('phoneOpen');
const phoneDialog = document.getElementById('phoneDialog');
const phoneBody = document.getElementById('phoneBody');
const phoneApp = document.getElementById('phoneApp');
let phonePart = 'app'; // 보이는 칸: app 또는 browser
let phoneState = null; // GET /api/network 의 답 { lan, port, addresses, problems }
let phoneError = '';
let phoneAddress = null; // 고른 192.168 주소
let phoneSeq = 0;
let phoneBusy = null; // 켜거나 끄는 중이면 누른 값

const PHONE_WARNING = () => t('이 접속은 암호화되지 않습니다. 이 망에서 QR 코드나 접속 구분자를 본 사람은 작업을 읽고 고칠 수 있습니다. 믿을 수 있는 망에서만 켜세요.');

/** 켰는데 그 주소에서 받지 못하는 까닭. 코어는 코드만 준다(lan.ts). */
const phoneProblem = (p, port) =>
  p.code === 'EADDRINUSE'
    ? t('{address} 의 {port} 번 포트를 다른 프로그램이 쓰고 있어서 접속을 받지 못합니다. AIC 가 몇 초마다 다시 시도합니다.', { address: p.address, port })
    : t('{address} 의 {port} 번 포트를 열지 못해서 접속을 받지 못합니다({code}). AIC 가 몇 초마다 다시 시도합니다.', { address: p.address, port, code: p.code });

/** 내부망 연결을 켜고 끄는 스위치. 경고 바로 아래에 두어 켜기 전에 경고를 읽게 한다. */
function phoneSwitch(s) {
  const on = phoneBusy ?? s.lan;
  return [
    h(
      'label',
      { class: 'st-label' },
      h('input', { type: 'checkbox', role: 'switch', 'data-phone-switch': '', 'aria-describedby': 'phoneSwitchHelp', ...(on ? { checked: true } : {}), on: { change: (ev) => switchPhone(ev.target.checked) } }),
      t('휴대폰 접속 허용'),
    ),
    h('p', { class: 'meta', id: 'phoneSwitchHelp' }, t('켜면 같은 와이파이의 휴대폰과 다른 컴퓨터가 접속할 수 있고, 끄면 바로 끊깁니다. AIC 를 끄고 다시 시작하면 꺼집니다.')),
  ];
}

/** 휴대폰이 열 화면 주소. 코어가 터미널에 적는 주소(screenUrl)와 같은 모양이다. */
const phoneUrl = (address, port) => `http://${address}:${port}/#key=${key}`;

/** text 의 QR 코드 그림. 바깥에 밝은 테두리 4모듈을 두고, 어두운 화면에서도 흰 바탕에 검은 모듈로 그린다. */
function qrSvg(text, label) {
  const qr = globalThis.AIC_QR.encode(text, 'M');
  const n = qr.size + 8;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n} ${n}`);
  svg.setAttribute('class', 'phone-qr');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('data-phone-qr', '');
  const bg = document.createElementNS(SVG_NS, 'rect');
  bg.setAttribute('width', String(n));
  bg.setAttribute('height', String(n));
  bg.setAttribute('fill', '#fff');
  const dark = document.createElementNS(SVG_NS, 'path');
  dark.setAttribute('d', globalThis.AIC_QR.svgPath(qr, 4));
  dark.setAttribute('fill', '#000');
  svg.append(bg, dark);
  return svg;
}

/** 복사할 한 줄(명령이나 주소)과 그 [복사] 버튼. */
function phoneLine(text, label, kind) {
  const field = h('input', { type: 'text', class: 'guide-cmd', readonly: true, value: text, 'aria-label': label, 'data-phone-text': kind });
  return [field, copyRow(text, field, label)];
}

function renderPhone() {
  const s = phoneState;
  // 다시 그려도 스위치의 초점이 남게 한다
  const focused = Boolean(document.activeElement?.hasAttribute?.('data-phone-switch'));
  const parts = [];
  if (phoneError) parts.push(h('p', { class: 'pl-notice', role: 'alert' }, phoneError));
  const warning = h('p', { class: 'meta phone-warn', 'data-phone-warning': '' }, PHONE_WARNING());
  if (!s) {
    if (!phoneError) parts.push(h('p', { class: 'empty' }, t('불러오는 중')));
    phoneBody.replaceChildren(...parts);
    return;
  }
  parts.push(warning, ...phoneSwitch(s));
  const problems = (s.problems ?? []).map((p) => h('p', { class: 'pl-notice', 'data-phone-problem': p.address }, phoneProblem(p, s.port)));
  if (phoneBusy !== null) {
    parts.push(h('p', { 'data-phone-state': 'busy' }, phoneBusy ? t('켜는 중') : t('끄는 중')));
  } else if (!s.lan) {
    parts.push(h('p', { 'data-phone-state': 'local' }, t('지금은 이 컴퓨터에서만 접속할 수 있습니다.')));
  } else if (s.addresses.length === 0) {
    if (problems.length) parts.push(h('div', { 'data-phone-state': 'not-open' }, ...problems));
    else parts.push(h('p', { 'data-phone-state': 'no-address' }, t('이 컴퓨터에서 192.168 주소를 찾지 못했습니다. 이 컴퓨터가 192.168 주소를 쓰는 망에 들어가면 다른 컴퓨터가 접속할 수 있습니다.')));
  } else {
    if (!s.addresses.includes(phoneAddress)) phoneAddress = s.addresses[0];
    const url = phoneUrl(phoneAddress, s.port);
    const picker =
      s.addresses.length > 1
        ? h(
            'select',
            { 'aria-label': t('이 컴퓨터의 주소 고르기'), 'data-phone-address': '', on: { change: (ev) => { phoneAddress = ev.target.value; renderPhone(); } } },
            ...s.addresses.map((a) => h('option', { value: a, selected: a === phoneAddress }, a)),
          )
        : null;
    parts.push(
      h('p', { 'data-phone-state': 'lan' }, t('휴대폰을 이 컴퓨터와 같은 와이파이에 연결하고 카메라로 이 코드를 비추세요.')),
      qrSvg(url, t('화면 주소의 QR 코드')),
      picker ? h('div', { class: 'guide-row' }, picker) : null,
      ...phoneLine(url, t('화면 주소'), 'url'),
      ...problems,
    );
  }
  // replaceChildren 은 null 을 "null" 글로 넣으므로 빈 칸(주소가 하나면 고르는 칸)을 뺀다
  phoneBody.replaceChildren(...parts.filter(Boolean));
  if (focused) phoneBody.querySelector('[data-phone-switch]')?.focus();
}

const phoneAnswer = (r) => (r && typeof r.lan === 'boolean' && Array.isArray(r.addresses) ? r : null);

const phoneShows = (part) => !phoneDialog.hidden && phonePart === part;

/** 창의 이 칸이 보이면 다시 읽는다. 칸을 열 때, 켜거나 끄거나 주소가 바뀌었다는 network 알림이 왔을 때, 끊긴 알림 연결을 다시 이었을 때 부른다. */
async function refreshPhone() {
  if (!phoneShows('browser')) return;
  const mine = ++phoneSeq;
  let r = null;
  let error = '';
  try {
    r = await api('/api/network');
    if (r.ok === false) throw new Error(refusalText(r));
  } catch (e) {
    error = e.message;
    r = null;
  }
  if (mine !== phoneSeq || !phoneShows('browser')) return;
  phoneState = phoneAnswer(r);
  phoneError = error || (phoneState ? '' : t('코어가 이 기능을 알지 못합니다. AIC 를 새 버전으로 다시 켜세요.'));
  renderPhone();
}

/** 내부망 연결을 켜거나 끈다. 답이 새 상태라 창을 다시 열지 않아도 QR 코드가 나오거나 사라진다. 실패하면 까닭을 보이고 지금 상태를 다시 읽는다. */
async function switchPhone(on) {
  // 앞의 답을 기다리는 동안 누른 것은 받지 않고 스위치를 되돌린다. disabled 로 두면 초점을 잃는다
  if (phoneBusy !== null) return renderPhone();
  phoneBusy = on;
  phoneError = '';
  renderPhone();
  let r = null;
  let error = '';
  try {
    r = await api('/api/network', { method: 'POST', body: JSON.stringify({ on }) });
    if (r.ok === false) throw new Error(refusalText(r));
  } catch (e) {
    error = e.message;
  }
  phoneBusy = null;
  if (!phoneShows('browser')) return;
  if (error) {
    await refreshPhone();
    if (!phoneShows('browser')) return;
    phoneError = error;
  } else {
    // 이 답보다 먼저 보낸 읽기의 답은 버린다
    phoneSeq += 1;
    phoneState = phoneAnswer(r);
  }
  renderPhone();
}

// 휴대폰 앱의 칸. 코어가 따로 여는 포트로 앱이 연결한다. GET /api/phone 이 QR 코드의 글을 주고, 바뀌면 phone 알림이 온다. QR 코드는 아직 아무 휴대폰도 쓰지
// 않았을 때만 바로 보이고, 그 뒤에는 [QR 코드 보이기] 를 누른 동안만 보인다.
let appState = null; // GET /api/phone 의 답 { on, addresses, problems, port, code, used, chat }
let appError = '';
let appSeq = 0;
let appBusy = null; // 답을 기다리는 POST 의 몸: { on } 또는 { renew: true }
let appShown = false; // 이미 쓴 QR 코드를 보이는가
let appAsking = false; // 새 QR 코드를 만들지 다시 묻는 중인가

/** 마지막으로 쓴 때를 가장 큰 단위 하나로 적는다. */
function usedText(at) {
  const minutes = Math.floor(Math.max(0, Date.now() - at) / 60_000);
  if (minutes < 1) return t('방금');
  const [n, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 48 * 60 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day'];
  return new Intl.RelativeTimeFormat(lang).format(-n, unit);
}

/** 요청을 받는 Claude Code 나 Codex 대화. 닿지 않는 대화도 다시 등록하면 되므로 쓸 말을 함께 보인다. */
function appChat(s) {
  if (s.chat === 'ready') return [h('p', { 'data-phone-chat': 'ready' }, t('Claude Code 나 Codex 대화가 휴대폰의 요청을 받고 있습니다. 그 대화창을 열어 두세요.'))];
  return [
    h('p', { 'data-phone-chat': s.chat }, s.chat === 'away' ? t('휴대폰의 요청을 받던 대화와 연결이 끊겼습니다. 대화창을 닫았으면 다른 Claude Code 나 Codex 대화에 이렇게 쓰세요.') : t('휴대폰의 요청을 받는 대화가 없습니다. Claude Code 나 Codex 대화에 이렇게 쓰세요.')),
    ...phoneLine(t('AIC 휴대폰 앱에서 보내는 요청을 이 대화에서 받아 줘'), t('대화에 쓸 말'), 'chat'),
  ];
}

function appCode(s) {
  if (s.used !== null && !appShown) return [button(t('QR 코드 보이기'), () => { appShown = true; renderPhoneApp(); }, 'btn', { 'data-phone-action': 'show' })];
  return [
    h('p', {}, t('휴대폰의 AIC 앱으로 이 코드를 비추세요. 한 번만 하면 됩니다. 다른 사람에게는 보이지 마세요.')),
    qrSvg(s.code, t('휴대폰 앱의 QR 코드')),
  ];
}

/** 새 QR 코드. 한 번 누르면 무엇이 달라지는지 말하고, 다시 눌러야 만든다. */
function appRenew() {
  const ask = (on) => () => { appAsking = on; renderPhoneApp(); };
  if (!appAsking) return [button(t('새 QR 코드'), ask(true), 'btn', { 'data-phone-action': 'renew' })];
  return [
    h('p', { class: 'pl-notice', role: 'alert' }, t('지금 연결한 휴대폰은 바로 끊기고 답을 받지 못한 요청은 취소됩니다. 그 휴대폰으로도 새 코드를 다시 비춰야 합니다.')),
    button(t('새 QR 코드 만들기'), () => changePhoneApp({ renew: true }), 'btn primary', { 'data-phone-action': 'renew-yes' }),
    button(t('취소'), ask(false), 'btn', { 'data-phone-action': 'renew-no' }),
  ];
}

function renderPhoneApp() {
  const s = appState;
  // 다시 그려도 스위치의 초점이 남게 한다
  const focused = Boolean(document.activeElement?.hasAttribute?.('data-phone-app-switch'));
  const parts = [];
  if (appError) parts.push(h('p', { class: 'pl-notice', role: 'alert' }, appError));
  if (!s) {
    if (!appError) parts.push(h('p', { class: 'empty' }, t('불러오는 중')));
    phoneApp.replaceChildren(...parts);
    return;
  }
  const on = appBusy?.on ?? s.on;
  const state = (name, ...text) => h('p', { 'data-phone-app-state': name }, ...text);
  parts.push(
    h(
      'label',
      { class: 'st-label' },
      h('input', { type: 'checkbox', role: 'switch', 'data-phone-app-switch': '', 'aria-describedby': 'phoneAppHelp', ...(on ? { checked: true } : {}), on: { change: (ev) => changePhoneApp({ on: ev.target.checked }) } }),
      t('휴대폰 앱 연결'),
    ),
    h('p', { class: 'meta', id: 'phoneAppHelp' }, t('켜면 같은 와이파이의 휴대폰 앱에서 AI 에게 물을 수 있습니다. AIC 를 다시 시작해도 켜져 있습니다.')),
  );
  if (appBusy) parts.push(state('busy', appBusy.renew ? t('새 QR 코드를 만드는 중') : appBusy.on ? t('켜는 중') : t('끄는 중')));
  else if (s.on) {
    if (s.code) parts.push(state('on', s.used === null ? t('아직 연결한 휴대폰이 없습니다.') : t('휴대폰이 마지막으로 쓴 때: {when}', { when: usedText(s.used) })), ...appCode(s));
    else if (s.problems.length === 0) parts.push(state('no-address', t('이 컴퓨터가 집의 와이파이나 유선 망에 연결되어 있지 않습니다. 연결하면 휴대폰 앱도 다시 됩니다.')));
    else parts.push(state('not-open', t('아래의 문제로 휴대폰 앱이 연결하지 못합니다. 계속 그러면 새 QR 코드를 만드세요. 다른 포트를 씁니다.')));
    parts.push(...s.problems.map((p) => h('p', { class: 'pl-notice', 'data-phone-problem': p.address }, phoneProblem(p, s.port))), h('div', { class: 'phone-renew' }, ...appRenew()), ...appChat(s));
  }
  phoneApp.replaceChildren(...parts);
  if (focused) phoneApp.querySelector('[data-phone-app-switch]')?.focus();
}

const appAnswer = (r) => (r && typeof r.on === 'boolean' && Array.isArray(r.addresses) ? r : null);

/** 창의 이 칸이 보이면 다시 읽는다. 칸을 열 때, phone 알림이 왔을 때, 끊긴 알림 연결을 다시 이었을 때 부른다. */
async function refreshPhoneApp() {
  if (!phoneShows('app')) return;
  const mine = ++appSeq;
  let r = null;
  let error = '';
  try {
    r = await api('/api/phone');
    if (r.ok === false) throw new Error(refusalText(r));
  } catch (e) {
    error = e.message;
    r = null;
  }
  if (mine !== appSeq || !phoneShows('app')) return;
  appState = appAnswer(r);
  appError = error || (appState ? '' : t('코어가 이 기능을 알지 못합니다. AIC 를 새 버전으로 다시 켜세요.'));
  renderPhoneApp();
}

/** 휴대폰 앱의 연결을 켜거나 끄거나 새 QR 코드를 만든다. 실패하면 까닭을 보이고 지금 상태를 다시 읽는다. */
async function changePhoneApp(body) {
  // 앞의 답을 기다리는 동안 누른 것은 받지 않는다(switchPhone)
  if (appBusy) return renderPhoneApp();
  appBusy = body;
  appError = '';
  appShown = false;
  appAsking = false;
  renderPhoneApp();
  let r = null;
  let error = '';
  try {
    r = await api('/api/phone', { method: 'POST', body: JSON.stringify(body) });
    if (r.ok === false) throw new Error(refusalText(r));
  } catch (e) {
    error = e.message;
  }
  appBusy = null;
  if (!phoneShows('app')) return;
  if (error) {
    await refreshPhoneApp();
    if (!phoneShows('app')) return;
    appError = error;
  } else {
    appSeq += 1;
    appState = appAnswer(r);
  }
  renderPhoneApp();
}

/** 두 칸에서 QR 코드와 주소와 읽은 것을 지운다. */
function clearPhone() {
  phoneSeq += 1;
  phoneState = null;
  phoneError = '';
  phoneBody.replaceChildren();
  appSeq += 1;
  appState = null;
  appError = '';
  appShown = false;
  appAsking = false;
  phoneApp.replaceChildren();
}

/** 두 칸 가운데 하나를 연다. 다른 칸은 비운다. */
function showPhonePart(part) {
  clearPhone();
  phonePart = part;
  document.getElementById('phoneTabApp').setAttribute('aria-selected', String(part === 'app'));
  document.getElementById('phoneTabBrowser').setAttribute('aria-selected', String(part === 'browser'));
  phoneApp.hidden = part !== 'app';
  phoneBody.hidden = part !== 'browser';
  // 주소는 열 때마다 새로 읽는다(망을 바꿨을 수 있다)
  if (part === 'app') {
    renderPhoneApp();
    refreshPhoneApp();
  } else {
    renderPhone();
    refreshPhone();
  }
}

function openPhone() {
  phoneDialog.hidden = false;
  showPhonePart('app');
}

/** 닫으면 QR 코드와 주소를 화면에서 지운다. */
function closePhone() {
  phoneDialog.hidden = true;
  clearPhone();
}

phoneBtn.addEventListener('click', openPhone);
document.getElementById('phoneClose').addEventListener('click', closePhone);
document.getElementById('phoneTabApp').addEventListener('click', () => showPhonePart('app'));
document.getElementById('phoneTabBrowser').addEventListener('click', () => showPhonePart('browser'));
closeOnBackdrop(phoneDialog, closePhone);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !phoneDialog.hidden) closePhone();
});
// ---- 휴대폰에서 접속하기 끝 ----

/**
 * 제안과 띠의 답. base 는 화면이 마지막으로 다시 읽고 그린 revision 이다(032 3.4절). 그 뒤의 AI 변경이 있으면 코어가
 * stale_view 로 돌려주고, 화면은 다시 읽어 그린 뒤 띠를 다시 보인다. 응답을 잃으면 같은 요청 id 로 한 번 더 보낸다.
 */
async function sendSwitch(body) {
  if (switchBusy || !documentId) return;
  switchBusy = true;
  statusNote = null;
  // 사람이 본 것을 확인하는 답(제안, 옮기기, 그만 기다리기)은 화면이 그린 기준을 보낸다. 그린 것이 아직 없으면 보내지 않는다.
  const confirms = !body.action || body.action === 'agree' || body.action === 'stop_waiting';
  const base = frameRenders ? (drawnRev ?? (confirms ? null : latestRev ?? currentBase())) : latestRev ?? currentBase();
  if (!base) {
    switchBusy = false;
    setStatus(t('화면을 다 그린 뒤 다시 누르세요'), true);
    return;
  }
  const payload = JSON.stringify({ requestId: newRequestId(), base, ...body });
  const doc = documentId;
  const path = `/api/documents/${encodeURIComponent(documentId)}/switch`;
  let res = null;
  // 옮겨질 수 있는 요청(목적지 고르기, 옮기기, 그만 기다리기)이 가 있는 동안의 revision 알림은 잡아 둔다
  holdingChange = confirms;
  heldChange = null;
  // 옮기기는 AI 의 변경을 공통에 넣는 일까지 해서 먼 저장소에서는 몇 초가 걸린다. 눌린 것을 알 수 있게 기다림 표시를 띄운다(032 34절 9번)
  if (confirms) startWait(t('화면을 옮기는 중입니다. 저장소가 멀리 있거나 합칠 AI 변경이 많으면 몇 초 걸릴 수 있습니다'));
  try {
    try {
      res = await api(path, { method: 'POST', body: payload });
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
      res = await api(path, { method: 'POST', body: payload });
    }
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    switchBusy = false;
    holdingChange = false;
  }
  const held = heldChange;
  heldChange = null;
  if (res?.ok && res.switched && doc === documentId && res.editing && shownInstance && res.editing.id !== shownInstance) {
    // 옮겨졌다. 응답의 편집 인스턴스로 화면 읽기를 바로 시작하고 인스턴스 읽기와 함께 돌린다. 잡아 둔 알림은 버린다(새 화면이 처음부터 읽는다)
    editingChanged(res.editing.id, res.switch);
    // 새 화면이 옮김의 revision 까지 그리면 기다림 표시를 닫는다
    if (confirms) endWaitAfterDraw(res.revision);
    screenLoading = showScreen().finally(() => {
      screenLoading = null;
    });
  } else {
    if (confirms) endWait();
    if (held) post({ event: 'change', rev: held.rev });
  }
  if (res && !res.ok) {
    if (res.reason === 'stale_view') {
      setStatus(t('새 AI 변경이 있습니다. 확인한 뒤 다시 누르세요'), true);
      post({ event: 'change', rev: latestRev });
      // 기본 화면은 호스트가 다시 읽어 그린다
      if (screenKind === 'link') loadLinkScreen();
    } else setStatus(refusalText(res), true);
  } else if (res && !res.switched) {
    // AI 의 답을 기다리는데 받을 대화가 없으면 그 자리에서 알린다
    const lost = res.outcome?.kind === 'waiting_ai' && doc === documentId ? lostMessage('switch') : null;
    if (lost) setStatus(`${switchOutcomeText(res)}. ${lost.text}`, false, true, lost.action, true);
    else setStatus(switchOutcomeText(res));
  }
  await refreshInstances();
}

// 왼쪽 화면 목록을 숨기고 보이기(032 27절). 이 브라우저에만 기억한다. 어느 화면을 쓰고 있고 무엇으로 옮길 수 있는지는 한눈에 보여야
// 하므로 보인 채 시작한다. 칸 머리의 버튼이나 위쪽 줄의 버튼으로 숨기고, 숨기면 칸이 모두 사라진다(rawdev 2026-11-24)
const PANEL_KEY = 'aic.instancePanel.collapsed';
// 좁은 창(휴대폰, 세로 태블릿, rawdev 2026-12-21). index.html 의 @media (max-width: 800px) 와 같은 너비다. 좁으면 왼쪽 화면 목록과 오른쪽 칸이
// 플러그인 화면 위에 겹쳐 열리므로 접은 채 시작하고, 하나를 열면 다른 하나를 접는다. 좁은 창에서 열고 닫은 것은 기억하지 않는다(넓은 창의
// 설정이다). 넓어지면 기억한 대로 되돌린다
const NARROW = typeof matchMedia === 'function' ? matchMedia('(max-width: 800px)') : null;
const narrowScreen = () => Boolean(NARROW?.matches);
function setPanelCollapsed(collapsed) {
  switchWrap.classList.toggle('collapsed', collapsed);
  instanceToggle.title = collapsed ? t('이 작업의 화면 목록 보이기') : t('이 작업의 화면 목록 숨기기');
  instanceToggle.setAttribute('aria-expanded', String(!collapsed));
}
/** 기억한 화면 목록의 상태. 좁은 창이면 접는다. */
function storedPanelCollapsed() {
  if (narrowScreen()) return true;
  try {
    return localStorage.getItem(PANEL_KEY) === '1';
  } catch {
    return false;
  }
}
setPanelCollapsed(storedPanelCollapsed());
function togglePanel() {
  const collapsed = !switchWrap.classList.contains('collapsed');
  setPanelCollapsed(collapsed);
  if (narrowScreen()) {
    // 두 칸이 같은 자리에 겹치므로 오른쪽 칸을 접는다
    if (!collapsed && !sideClosed()) setSideClosed(true);
    return;
  }
  try {
    localStorage.setItem(PANEL_KEY, collapsed ? '1' : '0');
  } catch {
    // 기억하지 못해도 지금 화면에서는 숨긴다
  }
}
instanceToggle.addEventListener('click', togglePanel);
document.getElementById('instanceHide').addEventListener('click', togglePanel);

// 왼쪽 화면 목록의 너비(rawdev 2026-11-30 "마우스 클릭으로 조절할 수 있게"). 오른쪽 끝의 손잡이를 끌거나, 손잡이에 초점을 두고 왼쪽과
// 오른쪽 화살표로 바꾸고, 두 번 누르면 처음 너비로 돌아간다. 이 브라우저에만 기억한다. 창이 좁아지면 보이는 너비만 줄이고 고른 너비는
// 그대로 둔다. 좁은 창(목록이 위에 놓이는 배치)에서는 손잡이를 숨긴다(index.html)
const PANEL_WIDTH_KEY = 'aic.instancePanel.width';
const PANEL_WIDTH = { start: 240, min: 160, max: 480, step: 16 };
const switchGrip = document.getElementById('switchMenuGrip');
let panelWidth = PANEL_WIDTH.start;
/** 지금 창에서 고를 수 있는 가장 큰 너비. 창 너비의 절반을 넘지 않는다. */
function panelWidthMax() {
  return Math.max(PANEL_WIDTH.min, Math.min(PANEL_WIDTH.max, Math.floor(window.innerWidth / 2)));
}
/** 고른 너비(panelWidth)를 지금 창의 한도 안에서 칸에 입힌다. */
function applyPanelWidth() {
  const w = Math.min(panelWidthMax(), Math.max(PANEL_WIDTH.min, panelWidth));
  switchWrap.style.setProperty('--switch-w', `${w}px`);
  switchGrip.setAttribute('aria-valuenow', String(w));
  switchGrip.setAttribute('aria-valuemax', String(panelWidthMax()));
  return w;
}
/** 너비를 고른다. remember 면 이 브라우저에 기억한다. */
function setPanelWidth(px, remember) {
  panelWidth = Math.round(Math.min(panelWidthMax(), Math.max(PANEL_WIDTH.min, px)));
  applyPanelWidth();
  if (!remember) return;
  try {
    localStorage.setItem(PANEL_WIDTH_KEY, String(panelWidth));
  } catch {
    // 기억하지 못해도 지금 화면에서는 이 너비다
  }
}
try {
  const saved = Number(localStorage.getItem(PANEL_WIDTH_KEY));
  if (Number.isFinite(saved) && saved > 0) panelWidth = Math.min(PANEL_WIDTH.max, Math.max(PANEL_WIDTH.min, Math.round(saved)));
} catch {
  // 읽지 못하면 처음 너비다
}
applyPanelWidth();
window.addEventListener('resize', applyPanelWidth);
let panelDrag = null; // { pointer, x, width }
switchGrip.addEventListener('pointerdown', (ev) => {
  if (ev.button !== 0) return;
  ev.preventDefault();
  panelDrag = { pointer: ev.pointerId, x: ev.clientX, width: switchWrap.getBoundingClientRect().width };
  switchGrip.setPointerCapture(ev.pointerId);
  switchGrip.classList.add('dragging');
  document.body.classList.add('panel-resizing');
  switchGrip.focus();
});
switchGrip.addEventListener('pointermove', (ev) => {
  if (!panelDrag || ev.pointerId !== panelDrag.pointer) return;
  setPanelWidth(panelDrag.width + ev.clientX - panelDrag.x, false);
});
function endPanelDrag() {
  if (!panelDrag) return;
  panelDrag = null;
  switchGrip.classList.remove('dragging');
  document.body.classList.remove('panel-resizing');
  setPanelWidth(panelWidth, true);
}
switchGrip.addEventListener('pointerup', endPanelDrag);
switchGrip.addEventListener('pointercancel', endPanelDrag);
switchGrip.addEventListener('lostpointercapture', endPanelDrag);
switchGrip.addEventListener('dblclick', () => setPanelWidth(PANEL_WIDTH.start, true));
switchGrip.addEventListener('keydown', (ev) => {
  if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
  ev.preventDefault();
  // 창 때문에 줄어 보이는 너비에서 움직인다
  const now = Number(switchGrip.getAttribute('aria-valuenow'));
  setPanelWidth(now + (ev.key === 'ArrowRight' ? PANEL_WIDTH.step : -PANEL_WIDTH.step), true);
});

// 작업 목록(032 35.2절). 처음 화면이나 작업 열기 창이 보이면 /api/home 을 읽어 그린다. 둘 다 숨어 있으면 위쪽 줄의 작업 이름만 맞추면
// 되므로 가벼운 /api/documents 만 읽는다(먼 PostgreSQL 저장소에서 3초마다 무거운 읽기를 하지 않는다). 화면을 연 뒤 처음 읽은 목록에
// 작업이 있으면 이 창에서 마지막에 연 작업이나 가장 늦게 만든 작업을 연다. 그 뒤에는 저절로 열지 않는다. 처음 화면을 보고 있는 사람의
// 화면을 다른 곳에서 만든 작업으로 바꾸지 않기 위해서다(새 작업, 가져온 작업 하나, AI 의 선택창은 그 작업을 연다).
let workDocs = []; // { id, title, storage, createdAt }
let listedOnce = false;
let homeEmptyNoted = false;
/** background 는 3초마다 되풀이하는 읽기다. 사람이 누른 일이 아니므로 다른 작업을 기다리는 표시에서 뺀다. */
async function refreshDocuments(background = false) {
  const homeShown = !documentId || !homeEl.hidden || !homeDialog.hidden;
  const docs = homeShown ? (await loadHome()).documents : await api('/api/documents', background ? { waitNote: false } : {});
  workDocs = docs;
  const first = !listedOnce;
  listedOnce = true;
  updateWorkButton();
  if (!documentId && docs.length > 0 && first) {
    const saved = storageGet(DOC_NAME);
    const last = docs.reduce((a, b) => ((b.createdAt ?? '') >= (a.createdAt ?? '') ? b : a));
    await openDocument(docs.some((d) => d.id === saved) ? saved : last.id);
    return;
  }
  if (!documentId || docs.length === 0) {
    // 상태 줄은 한 번만 바꾼다. 3초마다 바꾸면 가져오기나 내보내기의 알림을 덮는다
    if (docs.length === 0 && !homeEmptyNoted) setStatus(t('작업 없음'));
    else if (docs.length > 0 && homeEmptyNoted) setStatus('');
    homeEmptyNoted = docs.length === 0;
    showHome();
  }
}

async function start() {
  // 언어를 먼저 정한다. 그 전에는 index.html 이 화면을 숨겨 둔다
  await loadLanguage();
  if (!key) {
    setStatus(t('접속 구분자 없음'), true);
    showMessage(t('접속 구분자가 없습니다. 터미널에서 aic open 을 실행하면 접속 구분자가 붙은 주소로 화면이 열립니다. AI 에게 AIC 를 시작해 달라고 말해도 됩니다.'));
    return;
  }
  // 시작할 작업과 저장소 목록은 작업에 매이지 않으므로 따로 듣는다(032 2.4절 5번)
  listenGlobal();
  // 화면을 열자마자 대표 팁을 보인다. AI 의 팁을 읽은 뒤에 열어 AI 의 팁이 있으면 그것이 먼저다
  tipStartPending = true;
  refreshTips(false);
  for (;;) {
    try {
      await refreshDocuments(true);
    } catch (err) {
      setStatus(err.message, true);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

// 작업 의도와 메모함 칸(029 7.1절). 플러그인 없이 코어에서 읽고 쓴다.
function h(tag, props, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (k === 'class') n.className = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
    else if (k === 'value') n.value = v;
    else if (v !== false && v !== null && v !== undefined) n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    n.append(c instanceof Node ? c : String(c));
  }
  return n;
}

const button = (label, onClick, cls = 'btn', extra = {}) => h('button', { type: 'button', class: cls, on: { click: onClick }, ...extra }, label);

/** 늦게 온 응답이 새 응답을 덮지 않는다. 플러그인 화면이 그리는 기준과 다르면 그 화면이 다시 읽은 뒤에 쓴다. */
async function refreshMemos() {
  if (!documentId) return;
  // 메모함을 다시 읽을 때 고른 record 의 링크 칸도 다시 읽는다. AI 가 링크를 더하거나 대상을 지웠을 수 있다
  if (linkPicked.records.length) refreshRecordLinks();
  const mine = ++memoSeq;
  const doc = documentId;
  let out;
  try {
    // brief=1 은 작업 개요도 달라는 것이다. 메모함 탭만 쓴다(플러그인 화면의 readMemos 에는 없다)
    out = await api(`/api/documents/${encodeURIComponent(doc)}/memos?brief=1`);
  } catch (err) {
    if (mine === memoSeq) setStatus(err.message, true);
    return;
  }
  if (mine !== memoSeq || doc !== documentId || out.ok === false) return;
  if (conceptOk && latestRev && out.base !== latestRev) return;
  memoState = out;
  // 고치는 중에는 다시 그리지 않는다. 고친 글을 잃지 않게 하고, 끝나면 다시 그린다.
  if (memoEdit === null && intentEdit === null && briefEdit === null && extEdit === null) renderSide();
}

const seqOf = (rev) => Number(String(rev ?? 'h0').slice(1));

/**
 * 메모함에서 보내는 조작. 사람이 화면에서 하는 일이라 AI 와 같은 경로로 저장된다.
 * 고치는 칸에서 보내면 칸을 연 때의 기준을 쓴다. 그 뒤 내가 한 조작의 응답까지는 본 것이다.
 */
function currentBase() {
  let base = memoState?.base ?? latestRev;
  if (latestRev && seqOf(latestRev) > seqOf(base)) base = latestRev;
  return base;
}

async function sendCore(steps, editBase) {
  let base = editBase ?? currentBase();
  if (lastOwn && seqOf(lastOwn) > seqOf(base)) base = lastOwn;
  try {
    const res = await METHODS.applyOperation({ base, steps });
    if (res.ok) {
      lastOwn = res.revision;
      setStatus(t('기준 {revision}', { revision: res.revision }));
    }
    return res;
  } catch (err) {
    setStatus(err.message, true);
    return null;
  }
}

/** 코어 메모의 글 조각을 고치는 칸의 글로 옮긴다. 보통 글의 대괄호와 역슬래시는 감싼다(029 2.1절). */
function toEditableMemo(memo) {
  const deleted = new Map((memo.targets ?? []).filter((x) => x.deleted).map((x) => [x.id, x.type ?? t('대상')]));
  const esc = (x) => x.replace(/[\\[\]]/g, (c) => `\\${c}`);
  return (memo.text ?? []).map((s) => {
    if (typeof s === 'string') return esc(s);
    const gone = deleted.get(s.ref);
    return `[${esc(s.text)}](${s.ref}${gone ? t(', 지워진 {gone}', { gone }) : ''})`;
  }).join('');
}

function memoTextView(memo) {
  const deleted = new Map((memo.targets ?? []).filter((x) => x.deleted).map((x) => [x.id, x.type ?? t('대상')]));
  return (memo.text ?? []).map((s) => {
    if (typeof s === 'string') return s;
    const gone = deleted.get(s.ref);
    // 메모 속 표시는 이번에는 누를 수 없다. 살아 있는 대상과 지워진 대상은 글자 모양으로 가른다(029 7.1절).
    return gone ? h('span', { class: 'gone', title: t('지워진 대상') }, t('{text}(지워진 {gone})', { text: s.text, gone })) : h('span', { class: 'ref', title: s.ref }, s.text);
  });
}

/** 메모의 보이는 글(코어의 display 와 같은 것)을 화면의 언어로 만든다. 지워진 대상은 memoTextView 와 같은 모양이다. */
function memoDisplay(memo) {
  const deleted = new Map((memo.targets ?? []).filter((x) => x.deleted).map((x) => [x.id, x.type ?? t('대상')]));
  return (memo.text ?? []).map((s) => {
    if (typeof s === 'string') return s;
    const gone = deleted.get(s.ref);
    return gone ? t('{text}(지워진 {gone})', { text: s.text, gone }) : s.text;
  }).join('');
}

/**
 * 플러그인 화면에 주는 메모의 display 를 화면의 언어로 바꾼다. 코어의 display 는 영어로 지워진 대상을 적기 때문이다(999 4.2절, rawdev
 * 2026-11-30). 다른 칸은 그대로다.
 */
function localMemos(out) {
  if (!out || !Array.isArray(out.memos)) return out;
  return { ...out, memos: out.memos.map((m) => (m && !m.deleted && Array.isArray(m.text) ? { ...m, display: memoDisplay(m) } : m)) };
}

function editor(draft, onInput, onSave, onCancel, label) {
  const ta = h('textarea', { 'aria-label': label, value: draft, on: { input: () => onInput(ta.value) } });
  // 보낸 저장의 답을 기다리는 동안 다시 누르거나 Ctrl+Enter 를 눌러도 한 번만 보낸다(rawdev 2026-12-15). 코어가 다른 작업을 하는 동안에는 답이
  // 늦고, 기다림 창은 0.5초 뒤에야 누름을 막으며 글자판은 막지 못한다. 두 번 보내면 코어가 뒤의 것을 같은 기준이라 거절해(base_behind_own_end)
  // 메모는 하나지만 상태 줄에 거절이 보이고, 새 메모 칸은 이미 닫혀 failedEdit 가 오류를 냈다(2026-12-15 실제 화면에서 확인)
  let saving = false;
  const save = async () => {
    if (saving) return;
    saving = true;
    try {
      await onSave(ta.value);
    } finally {
      saving = false;
    }
  };
  ta.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return;
    if (ev.key === 'Escape') { ev.preventDefault(); onCancel(); }
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); save(); }
  });
  // 검색칸에 쓰는 중에는 가져가지 않는다.
  setTimeout(() => { if (document.activeElement !== memoSearchEl) ta.focus(); }, 0);
  return h('div', {}, ta,
    h('div', { class: 'actions' }, button(t('저장'), save, 'btn primary'), button(t('취소'), onCancel)),
    h('p', { class: 'hint' }, t('대상은 [철수](n1) 처럼 가리킵니다. Ctrl+Enter 로 저장, Esc 로 취소.')));
}

function renderSide() {
  if (!memoState) {
    intentEl.replaceChildren(h('p', { class: 'empty' }, t('불러오는 중')));
    briefSectionEl.hidden = true;
    memosEl.replaceChildren();
    return;
  }
  const intent = memoState.intent;
  if (intentEdit !== null) {
    const e = intentEdit;
    intentEl.replaceChildren(editor(e.text, (v) => { e.text = v; }, async (text) => {
      const res = await sendCore([{ op: 'core.intent.set', input: { text } }], e.base);
      if (res?.ok) { intentEdit = null; refreshMemos(); } else if (res) failedEdit(e, res);
    }, () => { intentEdit = null; renderSide(); }, t('작업 의도')));
  } else if (intent) {
    intentEl.replaceChildren(
      h('div', { class: 'intent-text' }, intent.text),
      h('div', { class: 'meta' }, t('마지막 편집: {lastEditor}', { lastEditor: intent.lastEditor })),
      h('div', { class: 'actions' }, button(t('고치기'), () => { intentEdit = { text: intent.text, base: currentBase() }; renderSide(); })),
    );
  } else {
    intentEl.replaceChildren(button(t('작업 의도 적기'), () => { intentEdit = { text: '', base: currentBase() }; renderSide(); }));
  }
  renderBrief();
  renderMemos();
}

/**
 * 작업 개요(draft_work_reading_note.md 8절). AI 가 다음 대화의 AI 에게 남긴 글이라 처음에는 접어 둔다. 그래도 보이는 것은 AI 가 무엇을 적었는지 사람이
 * 알고 고칠 수 있어야 하기 때문이다. 제목 줄에 마지막으로 쓴 참여자, revision, 그 뒤의 변경 수를 보인다. 작업 개요가 없으면 칸을 숨긴다.
 */
function renderBrief() {
  const brief = memoState?.brief ?? null;
  if (briefEdit !== null) {
    const e = briefEdit;
    briefSectionEl.hidden = false;
    briefBoxEl.open = true;
    briefHeadEl.replaceChildren(t('작업 개요'));
    briefEl.replaceChildren(editor(e.text, (v) => { e.text = v; }, async (text) => {
      const res = await sendCore([{ op: 'core.brief.set', input: { text } }], e.base);
      if (res?.ok) { briefEdit = null; refreshMemos(); } else if (res) failedEdit(e, res);
    }, () => { briefEdit = null; renderSide(); }, t('작업 개요')));
    return;
  }
  briefSectionEl.hidden = !brief;
  if (!brief) {
    briefHeadEl.replaceChildren();
    briefEl.replaceChildren();
    return;
  }
  briefHeadEl.replaceChildren(
    t('작업 개요'),
    ' ',
    h('span', { class: 'meta' }, t('마지막 편집: {lastEditor}, {revision}, 그 뒤 변경 {changesSince}개', { lastEditor: brief.lastEditor, revision: brief.revision, changesSince: brief.changesSince })),
  );
  briefEl.replaceChildren(
    h('div', { class: 'intent-text' }, brief.text),
    h('div', { class: 'actions' }, button(t('고치기'), () => { briefEdit = { text: brief.text, base: currentBase() }; renderSide(); })),
  );
}

/** 메모의 보이는 글. 대상 표시는 보이는 글자만 쓴다. 검색이 이 글에서 찾는다. */
function memoPlainText(m) {
  const parts = (m.text ?? []).map((s) => (typeof s === 'string' ? s : s.text));
  if (m.external) parts.push(m.external.tool ?? '', m.external.note ?? '', m.external.link ?? '');
  return parts.join('');
}

/**
 * 공백으로 나눈 단어가 모두 들어 있는 메모만 남긴다(대소문자를 가리지 않는다). 단어가 없으면 모두 남는다.
 * 단어가 메모 번호(memo12)와 똑같으면 그 메모에 맞는다. AI 가 대화에서 번호로 가리킨 메모를 찾기 위해서다.
 * 번호는 앞부분만으로 맞추지 않는다. memo1 로 memo12 가 나오면 찾으려던 메모가 묻힌다.
 */
function filterMemos(memos, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return memos;
  return memos.filter((m) => {
    const text = memoPlainText(m).toLowerCase();
    const id = String(m.id).toLowerCase();
    return words.every((w) => w === id || text.includes(w));
  });
}

/** 메모 오른쪽 위의 번호. AI 는 메모를 이 번호로 가리킨다. */
const memoIdLabel = (m) => h('span', { class: 'memo-id', title: t('AI 와 대화할 때 이 번호로 메모를 가리킬 수 있습니다. 검색칸에 번호를 넣으면 이 메모를 찾습니다') }, m.id);

/** 메모함 목록, 검색 결과 수, 쪽 나누기를 그린다. 검색칸과 쪽 단추를 누를 때는 이 함수만 다시 부른다. */
function renderMemos() {
  if (!memoState) return;
  const alive = memoState.memos.filter((m) => !m.deleted);
  const matched = filterMemos(alive, memoQuery);
  // 고치는 메모는 검색어에 맞지 않아도 목록에 남긴다. 고치던 글이 검색 때문에 사라지면 안 된다(032 28절).
  const kept = memoEdit?.id && !matched.some((m) => m.id === memoEdit.id) ? alive.find((m) => m.id === memoEdit.id) : undefined;
  const found = kept ? alive.filter((m) => m === kept || matched.includes(m)) : matched;
  const pages = Math.max(1, Math.ceil(found.length / MEMO_PAGE_SIZE));
  // 고치는 메모는 쪽에서도 빠지지 않게 그 쪽으로 간다.
  const editing = memoEdit?.id ? found.findIndex((m) => m.id === memoEdit.id) : -1;
  if (editing >= 0) memoPage = Math.floor(editing / MEMO_PAGE_SIZE);
  memoPage = Math.min(Math.max(0, memoPage), pages - 1);
  const shown = found.slice(memoPage * MEMO_PAGE_SIZE, (memoPage + 1) * MEMO_PAGE_SIZE);
  memoCountEl.textContent =
    memoQuery.trim() === '' ? t('메모 {length}개', { length: alive.length }) : t('검색 결과 {length}개 (전체 {length2}개){v3}', { length: matched.length, length2: alive.length, v3: kept ? t(', 고치는 메모는 검색과 상관없이 보입니다') : '' });
  renderMemoPager(pages);

  const items = shown.map((m) => {
    if (memoEdit?.id === m.id) {
      const e = memoEdit;
      // 고치기는 글만 바꾼다. 외부 결과는 코어가 그대로 둔다(032 21절)
      return h('div', { class: 'memo-item', 'data-memo': m.id }, memoIdLabel(m), m.external ? externalView(m.external) : null, editor(e.draft, (v) => { e.draft = v; }, async (text) => {
        const res = await sendCore([{ op: 'core.memo.update', input: { memo: m.id, text } }], e.base);
        if (res?.ok) { memoEdit = null; refreshMemos(); } else if (res) failedEdit(e, res);
      }, () => { memoEdit = null; renderSide(); }, t('메모 고치기')));
    }
    // 메모 목록은 앞 세 줄만 보이게 접어 두고, 누르면 전체를 펼친다. 펼친 것은 다시 그려도 기억한다.
    const open = memoOpen.has(m.id);
    // 한 번 더 누르면 접힌다. 버튼이나 링크를 누른 때와, 글을 끌어 고른 때는 그대로 둔다.
    const toggle = (ev) => {
      if (ev.target.closest('button, a, textarea')) return;
      if (open && String(window.getSelection?.() ?? '') !== '') return;
      // 하나를 펴면 펴 둔 다른 메모는 접힌다.
      if (open) memoOpen.delete(m.id);
      else { memoOpen.clear(); memoOpen.add(m.id); }
      renderSide();
    };
    return h('div', {
      class: `memo-item${m.external ? ' external' : ''}${open ? ' open' : ' closed'}`,
      'data-memo': m.id,
      tabindex: '0', role: 'button', 'aria-expanded': String(open), 'aria-label': open ? t('메모 접기') : t('메모 펼치기'),
      on: { click: toggle, keydown: (ev) => { if (ev.target === ev.currentTarget && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); toggle(ev); } } },
    },
      memoIdLabel(m),
      m.external ? externalView(m.external) : null,
      h('div', { class: 'memo-text' }, memoTextView(m)),
      h('div', { class: 'meta' }, t('스티커 {v1}개, 마지막 편집: {v2}', { v1: m.stickers ?? 0, v2: m.lastEditor ?? t('알 수 없음') })),
      h('div', { class: 'actions' },
        button(t('접기'), () => { memoOpen.delete(m.id); renderSide(); }),
        button(t('고치기'), () => { memoOpen.clear(); memoOpen.add(m.id); memoEdit = { id: m.id, draft: toEditableMemo(m), base: currentBase() }; renderSide(); }),
        button(t('지우기'), () => removeMemo(m), 'btn danger')),
    );
  });
  const adding = memoEdit && memoEdit.id === null
    ? h('div', { class: 'memo-item' }, editor(memoEdit.draft, (v) => { memoEdit.draft = v; }, async (text) => {
        if (!text.trim()) { memoEdit = null; renderSide(); return; }
        const res = await sendCore([{ op: 'core.memo.add', input: { text } }], memoEdit.base);
        if (res?.ok) { memoEdit = null; refreshMemos(); } else if (res) failedEdit(memoEdit, res);
      }, () => { memoEdit = null; renderSide(); }, t('새 메모')))
    : null;
  const addingExternal = extEdit ? externalForm(extEdit) : null;
  memosEl.replaceChildren(...[addingExternal, adding, ...items].filter(Boolean));
  if (!adding && !addingExternal && items.length === 0) {
    memosEl.append(h('p', { class: 'empty' }, memoQuery.trim() !== '' ? t('검색 결과가 없습니다. 다른 단어로 찾아 보세요.') : t('메모가 없습니다. 정하지 않은 생각이나 나중에 볼 것을 적어 둡니다.')));
  }
}

/** 쪽 나누기. 쪽이 하나뿐이면 숨긴다. */
function renderMemoPager(pages) {
  memoPagerEl.hidden = pages <= 1;
  if (pages <= 1) { memoPagerEl.replaceChildren(); return; }
  const go = (page) => { memoPage = page; renderMemos(); memoFindEl.scrollIntoView({ block: 'nearest' }); };
  memoPagerEl.replaceChildren(
    button(t('처음'), () => go(0), 'btn', { disabled: memoPage === 0, 'aria-label': t('첫 쪽') }),
    button(t('이전'), () => go(memoPage - 1), 'btn', { disabled: memoPage === 0, 'aria-label': t('이전 쪽') }),
    h('span', { class: 'page-now', 'aria-live': 'polite' }, t('{v1} / {pages} 쪽', { v1: memoPage + 1, pages })),
    button(t('다음'), () => go(memoPage + 1), 'btn', { disabled: memoPage >= pages - 1, 'aria-label': t('다음 쪽') }),
    button(t('끝'), () => go(pages - 1), 'btn', { disabled: memoPage >= pages - 1, 'aria-label': t('마지막 쪽') }),
  );
}

memoSearchEl.addEventListener('input', () => {
  memoQuery = memoSearchEl.value;
  memoPage = 0;
  renderMemos();
});
memoSearchEl.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && memoSearchEl.value !== '') { ev.preventDefault(); memoSearchEl.value = ''; memoQuery = ''; memoPage = 0; renderMemos(); }
});

document.getElementById('newMemo').addEventListener('click', () => {
  memoEdit = { id: null, draft: '', base: currentBase() };
  renderSide();
});

/** 거절되면 글을 남겨 두고, 다시 보낼 때는 지금 화면을 기준으로 한다(스토리 화면과 같은 규칙). */
function failedEdit(e, res) {
  setStatus(refusalText(res), true);
  e.base = currentBase();
}

/** 스티커가 있으면 코어가 거절하며 목록을 준다. 그 목록으로 경고하고, 확인하면 같은 목록을 confirm 으로 보낸다(029 3.3절). */
async function removeMemo(m) {
  const first = await sendCore([{ op: 'core.memo.remove', input: { memo: m.id } }]);
  if (!first) return;
  if (first.ok) { refreshMemos(); return; }
  if (first.reason !== 'memo_has_stickers') { setStatus(refusalText(first), true); return; }
  const stickers = first.details?.stickers ?? [];
  const ok = await confirmDialog(
    t('이 메모를 화면에 붙인 스티커가 {length}개 있습니다. 메모를 지우면 이 스티커들은 보이지 않게 됩니다. 메모를 되살리면 다시 보입니다.', { length: stickers.length }),
    stickers.map((s) => `${s.id}${s.target ? t(', {target} 에 붙음', { target: s.target }) : t(', 작업 영역')}`),
  );
  if (!ok) return;
  const second = await sendCore([{ op: 'core.memo.remove', input: { memo: m.id, confirm: stickers.map((s) => s.id) } }]);
  if (second && !second.ok) setStatus(refusalText(second), true);
  refreshMemos();
}

/**
 * 묻는 창. 사람이 [지우기](ok)를 누르면 true, [취소]를 누르면 false 다. opts 로 두 버튼의 이름과 지우는 일인지(danger, 빼면 true)를 바꾼다.
 * opts.extra 는 목록 아래에 넣을 칸(이름 칸, 저장소 고르기)이고 opts.focus 를 주면 처음 초점이 거기에 간다. 부른 쪽이 닫힌 뒤 그 값을 읽는다.
 * opts.onOk 는 [ok] 클릭 안에서 바로 부른다. 새 창 열기처럼 사람의 클릭 안에서만 되는 일에 쓴다(032 44.3절 1번).
 * 이 창은 호스트 화면의 것이라 플러그인 화면이 누를 수 없다.
 */
function confirmDialog(text, lines, opts = {}) {
  const textEl = document.getElementById('dialogText');
  textEl.textContent = text;
  // warn 이면 맨 위 글을 경고로 보인다(중개기의 확인 창, relay.md 4.1절 5번)
  textEl.classList.toggle('warn-text', opts.warn === true);
  document.getElementById('dialogList').replaceChildren(...lines.map((l) => h('li', {}, l)));
  const extra = document.getElementById('dialogExtra');
  extra.replaceChildren(...(opts.extra ? [opts.extra] : []));
  dialog.classList.toggle('wide', opts.wide === true);
  dialog.hidden = false;
  const okBtn = document.getElementById('dialogOk');
  const cancelBtn = document.getElementById('dialogCancel');
  okBtn.textContent = opts.ok ?? t('지우기');
  cancelBtn.textContent = opts.cancel ?? t('취소');
  cancelBtn.hidden = opts.noCancel === true;
  okBtn.classList.toggle('danger', opts.danger !== false);
  // canOk 가 있으면 그것이 참일 때만 [확인] 을 누를 수 있다. 덧붙인 칸(extra)이 바뀔 때마다 다시 본다
  const syncOk = () => {
    okBtn.disabled = opts.canOk ? !opts.canOk() : false;
  };
  syncOk();
  extra.addEventListener('change', syncOk);
  (opts.focus ?? okBtn).focus();
  return new Promise((resolve) => {
    const done = (v) => {
      dialog.hidden = true;
      extra.removeEventListener('change', syncOk);
      extra.replaceChildren();
      okBtn.disabled = false;
      cancelBtn.hidden = false;
      okBtn.removeEventListener('click', yes);
      cancelBtn.removeEventListener('click', no);
      resolve(v);
    };
    const yes = () => {
      opts.onOk?.();
      done(true);
    };
    const no = () => done(false);
    okBtn.addEventListener('click', yes);
    cancelBtn.addEventListener('click', no);
  });
}

// 결과물 탭(030 7절). 장면을 누르거나 고르면 플러그인 화면에 focus 를 보내 그 장면 줄을 강조한다.
const tabMemo = document.getElementById('tabMemo');
const tabQuestion = document.getElementById('tabQuestion');
const tabArtifact = document.getElementById('tabArtifact');
const memoPane = document.getElementById('memoPane');
const questionPane = document.getElementById('questionPane');
const artifactPane = document.getElementById('artifactPane');
const artifactBadge = document.getElementById('artifactBadge');
const artifactHead = document.getElementById('artifactHead');
const artifactBody = document.getElementById('artifactBody');
const selectionBox = document.getElementById('selectionBox');
const currentSelectionEl = document.getElementById('currentSelection');
const tabView = document.getElementById('tabView');
const viewPane = document.getElementById('viewPane');
const viewHead = document.getElementById('viewHead');
const viewBody = document.getElementById('viewBody');

let sideTab = 'memo';
let artifactList = [];
let artifactId = null;
let artifactView = null;
let artifactSeq = 0;
let renderedBody = null; // 본문을 그린 결과물 id. 결과물 글은 바뀌지 않으므로 같은 결과물이면 본문과 고른 범위를 그대로 둔다
let pendingSelection = null; // { artifact, start, end, text } 고르기를 시작할 때의 결과물과 범위를 지닌다

function showTab(tab) {
  sideTab = tab;
  tabMemo.setAttribute('aria-selected', String(tab === 'memo'));
  tabQuestion.setAttribute('aria-selected', String(tab === 'question'));
  tabArtifact.setAttribute('aria-selected', String(tab === 'artifact'));
  tabView.setAttribute('aria-selected', String(tab === 'view'));
  memoPane.hidden = tab !== 'memo';
  questionPane.hidden = tab !== 'question';
  artifactPane.hidden = tab !== 'artifact';
  viewPane.hidden = tab !== 'view';
  // 보기 탭도 결과물 탭처럼 칸을 넓힌다(032 21절). 넓힌 탭과 메모함 탭의 너비는 따로 고른다(applySideWidth)
  side.classList.toggle('wide', tab === 'artifact' || tab === 'view');
  applySideWidth();
  if (tab === 'artifact') {
    artifactBadge.hidden = true;
    renderOutputs();
    renderArtifact();
    // 탭이 닫힌 사이 개념이 바뀌었을 수 있다. 그 뒤 바뀐 것을 다시 읽는다.
    if (artifactId) loadArtifact();
    loadArtifactLinks();
  }
  if (tab === 'question') growQuestions();
  syncSideButtons();
}
tabMemo.addEventListener('click', () => showTab('memo'));
tabQuestion.addEventListener('click', () => showTab('question'));
tabArtifact.addEventListener('click', () => showTab('artifact'));
tabView.addEventListener('click', () => showTab('view'));

// 오른쪽 칸(작업 의도, 메모함, 질문, 결과물, 보기)을 숨기고 보이기(rawdev 2026-11-24). 플러그인 화면을 넓게 쓰도록 숨긴 채 시작하고, 위쪽 줄의
// 버튼들로 연다. 버튼은 그 탭으로 열고, 보이는 탭의 버튼을 한 번 더 누르면 숨긴다. 여닫은 것은 기억하지 않아 화면을 새로 열면 늘 숨긴 채다
// (rawdev 2026-12-25). 숨긴 사이 새 결과물이 오면 결과물 버튼에 점을 찍는다.
const sideMemoBtn = document.getElementById('sideMemo');
const sideQuestionBtn = document.getElementById('sideQuestion');
const sideArtifactBtn = document.getElementById('sideArtifact');
const sideBadge = document.getElementById('sideBadge');
const sideGrip = document.getElementById('sideGrip');
function sideClosed() {
  return side.classList.contains('closed');
}
function syncSideButtons() {
  const open = !sideClosed();
  sideMemoBtn.hidden = side.hidden;
  sideQuestionBtn.hidden = side.hidden;
  sideArtifactBtn.hidden = side.hidden;
  // 너비 손잡이는 칸이 보일 때만 있다(손잡이가 칸 앞에 놓여 CSS 의 형제 선택자로는 숨기지 못한다)
  sideGrip.hidden = side.hidden || !open;
  sideMemoBtn.setAttribute('aria-pressed', String(open && sideTab === 'memo'));
  sideQuestionBtn.setAttribute('aria-pressed', String(open && sideTab === 'question'));
  sideArtifactBtn.setAttribute('aria-pressed', String(open && sideTab === 'artifact'));
  sideBadge.hidden = open || artifactBadge.hidden;
}
let wideSideClosed = true; // 넓은 창에서 여닫은 상태. 좁아졌다가 넓어지면 이대로 되돌린다
function setSideClosed(closed) {
  side.classList.toggle('closed', closed);
  // 좁은 창에서는 왼쪽 화면 목록과 겹치지 않게 접는다(narrowScreen)
  if (narrowScreen()) {
    if (!closed && !switchWrap.classList.contains('collapsed')) setPanelCollapsed(true);
  } else wideSideClosed = closed;
  syncSideButtons();
}
function toggleSide(tab) {
  if (!sideClosed() && sideTab === tab) {
    setSideClosed(true);
    return;
  }
  side.classList.remove('closed');
  showTab(tab);
  setSideClosed(false);
}
side.classList.add('closed');
// 창이 좁아지면 두 칸을 접고, 넓어지면 넓은 창에서의 상태로 되돌린다(narrowScreen)
NARROW?.addEventListener('change', () => {
  setPanelCollapsed(storedPanelCollapsed());
  side.classList.toggle('closed', narrowScreen() || wideSideClosed);
  syncSideButtons();
});
sideMemoBtn.addEventListener('click', () => toggleSide('memo'));
sideQuestionBtn.addEventListener('click', () => toggleSide('question'));
sideArtifactBtn.addEventListener('click', () => toggleSide('artifact'));

// 오른쪽 칸의 너비(rawdev 2026-12-02 "오른쪽 메모나 보기창은 조절이 안돼. 되게 해줘"). 왼쪽 화면 목록의 손잡이와 같다. 칸의 왼쪽 끝
// 손잡이를 끌거나, 손잡이에 초점을 두고 왼쪽과 오른쪽 화살표로 바꾸고, 두 번 누르면 처음 너비로 돌아간다. 메모함 탭의 너비와, 칸을 넓히는
// 결과물과 보기 탭의 너비를 따로 기억한다(넓히는 까닭은 showTab). 이 브라우저에만 기억한다. 창이 좁아지면 보이는 너비만 줄이고 고른
// 너비는 그대로 둔다. 좁은 창(칸이 아래에 놓이는 배치)에서는 손잡이를 숨긴다(index.html)
const SIDE_WIDTH_KEY = { memo: 'aic.sidePanel.width', wide: 'aic.sidePanel.wideWidth' };
const SIDE_WIDTH = { memo: 300, wideMin: 360, wideShare: 0.4, min: 240, maxShare: 0.6, mainMin: 320, step: 16 };
/** 탭마다 고른 너비. null 이면 처음 너비를 쓴다. */
const sideWidths = { memo: null, wide: null };
/** 지금 탭이 쓰는 너비의 종류. 결과물과 보기 탭은 넓힌 너비다. */
function sideWidthKind() {
  return sideTab === 'memo' || sideTab === 'question' ? 'memo' : 'wide';
}
/** 처음 너비. 넓힌 탭은 쓸 때마다 창 너비로 정한다(max(360px, 40vw)). */
function sideWidthStart(kind) {
  return kind === 'memo' ? SIDE_WIDTH.memo : Math.max(SIDE_WIDTH.wideMin, Math.round(window.innerWidth * SIDE_WIDTH.wideShare));
}
/**
 * 지금 창에서 고를 수 있는 가장 큰 너비. 창 너비의 60% 를 넘지 않고, 지금 보이는 왼쪽 화면 목록 옆에 주 화면이 320px 은 남게 한다(두 칸을
 * 다 넓혀도 주 화면이 없어지지 않도록). 두 손잡이는 경계선 위에 얹혀 폭을 차지하지 않는다(index.html). 240px 보다 작게는 하지 않는다.
 */
function sideWidthMax() {
  const room = window.innerWidth - switchWrap.getBoundingClientRect().width - SIDE_WIDTH.mainMin;
  return Math.max(SIDE_WIDTH.min, Math.floor(Math.min(window.innerWidth * SIDE_WIDTH.maxShare, room)));
}
/** 그 종류의 고른 너비(없으면 처음 너비)를 지금 창의 한도 안으로 줄인 것. */
function sideWidthShown(kind) {
  return Math.min(sideWidthMax(), Math.max(SIDE_WIDTH.min, sideWidths[kind] ?? sideWidthStart(kind)));
}
/** 두 너비를 지금 창의 한도 안에서 칸에 입힌다. 손잡이는 지금 탭의 너비를 알린다. */
function applySideWidth() {
  side.style.setProperty('--side-w', `${sideWidthShown('memo')}px`);
  side.style.setProperty('--side-wide-w', `${sideWidthShown('wide')}px`);
  sideGrip.setAttribute('aria-valuenow', String(sideWidthShown(sideWidthKind())));
  sideGrip.setAttribute('aria-valuemax', String(sideWidthMax()));
}
/** 지금 탭의 너비를 고른다. null 이면 처음 너비로 돌린다. remember 면 이 브라우저에 기억한다(처음 너비면 기억을 지운다). */
function setSideWidth(px, remember) {
  const kind = sideWidthKind();
  sideWidths[kind] = px === null ? null : Math.round(Math.min(sideWidthMax(), Math.max(SIDE_WIDTH.min, px)));
  applySideWidth();
  if (!remember) return;
  try {
    if (sideWidths[kind] === null) localStorage.removeItem(SIDE_WIDTH_KEY[kind]);
    else localStorage.setItem(SIDE_WIDTH_KEY[kind], String(sideWidths[kind]));
  } catch {
    // 기억하지 못해도 지금 화면에서는 이 너비다
  }
}
for (const kind of ['memo', 'wide']) {
  try {
    const saved = Number(localStorage.getItem(SIDE_WIDTH_KEY[kind]));
    if (Number.isFinite(saved) && saved > 0) sideWidths[kind] = Math.max(SIDE_WIDTH.min, Math.round(saved));
  } catch {
    // 읽지 못하면 처음 너비다
  }
}
applySideWidth();
window.addEventListener('resize', applySideWidth);
// 왼쪽 화면 목록의 너비가 바뀌면(끌기, 숨기기, 보이기) 오른쪽 칸의 한도도 바뀐다
new ResizeObserver(() => applySideWidth()).observe(switchWrap);
let sideDrag = null; // { pointer, x, width }
sideGrip.addEventListener('pointerdown', (ev) => {
  if (ev.button !== 0) return;
  ev.preventDefault();
  sideDrag = { pointer: ev.pointerId, x: ev.clientX, width: side.getBoundingClientRect().width };
  sideGrip.setPointerCapture(ev.pointerId);
  sideGrip.classList.add('dragging');
  document.body.classList.add('panel-resizing');
  sideGrip.focus();
});
sideGrip.addEventListener('pointermove', (ev) => {
  if (!sideDrag || ev.pointerId !== sideDrag.pointer) return;
  // 손잡이가 칸의 왼쪽에 있으므로 왼쪽으로 끌면 넓어진다
  setSideWidth(sideDrag.width - (ev.clientX - sideDrag.x), false);
});
function endSideDrag() {
  if (!sideDrag) return;
  sideDrag = null;
  sideGrip.classList.remove('dragging');
  document.body.classList.remove('panel-resizing');
  setSideWidth(sideWidths[sideWidthKind()], true);
}
sideGrip.addEventListener('pointerup', endSideDrag);
sideGrip.addEventListener('pointercancel', endSideDrag);
sideGrip.addEventListener('lostpointercapture', endSideDrag);
sideGrip.addEventListener('dblclick', () => setSideWidth(null, true));
sideGrip.addEventListener('keydown', (ev) => {
  if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
  ev.preventDefault();
  // 창 때문에 줄어 보이는 너비에서 움직인다. 손잡이를 왼쪽으로 옮기는 왼쪽 화살표가 칸을 넓힌다
  const now = Number(sideGrip.getAttribute('aria-valuenow'));
  setSideWidth(now + (ev.key === 'ArrowLeft' ? SIDE_WIDTH.step : -SIDE_WIDTH.step), true);
});

// 플러그인 출력 파일(032 30절). 결과물 탭 위쪽에 목록을 둔다. 작업 폴더를 쓰는 코어는 [폴더에 저장] 으로, 쓰지 않는 코어는 [내려받기] 로 다시 받는다.
const outputListEl = document.getElementById('outputList');
let outputList = [];
let outputSeq = 0;

async function refreshOutputs() {
  if (!documentId) return;
  const mine = ++outputSeq;
  const doc = documentId;
  const out = await api(`/api/documents/${encodeURIComponent(doc)}/outputs`).catch(() => null);
  if (!out || mine !== outputSeq || doc !== documentId || out.ok === false) return;
  outputList = out.outputs;
  renderOutputs();
  // 처음 저장한 결과 파일이 기본 폴더를 만들었을 수 있다. 작업 폴더 줄이 아직 없다고 보이면 폴더의 상태를 다시 읽는다
  if (folderState?.doc === doc && folderState.view.uses && !folderState.view.folder && outputList.some((o) => o.path)) refreshFolderBand();
}

/**
 * 결과물 탭 위쪽의 작업 폴더 한 줄(work-folder.md 12절 28번, 15절 9번). 작업 폴더를 쓰는 코어면 저장소 종류와 상관없이 모든 작업에 보인다. 정한 폴더가
 * 있으면 그 경로와 [폴더 바꾸기], [폴더 열기](여는 방법이 있는 코어만)이고, 아직 없으면 처음 파일을 쓸 때 만들 기본 폴더와 [폴더 정하기] 다. 두 버튼은
 * 작업 목록 줄의 [작업 폴더] 와 같은 경로 입력 창(chooseWorkFolder)을 연다. 상태는 위쪽 띠와 같은 GET .../folder 의 답(folderState)이다.
 */
function outputFolderLine() {
  const v = folderState?.doc === documentId ? folderState.view : null;
  if (!v?.uses) return null;
  const doc = folderState.doc;
  if (!v.folder) {
    return h(
      'div',
      { class: 'output-folder', 'data-output-folder': '' },
      h('span', { class: 'path' }, t('작업 폴더: 아직 없습니다. 처음 파일을 쓸 때 {folder} 를 만듭니다.', { folder: v.defaultFolder ?? '' })),
      button(t('폴더 정하기'), () => chooseWorkFolder(doc), 'btn', { 'data-output-folder-set': '' }),
    );
  }
  return h(
    'div',
    { class: 'output-folder', 'data-output-folder': v.folder },
    h('span', { class: 'path' }, t('작업 폴더: {folder}', { folder: v.folder })),
    button(t('폴더 바꾸기'), () => chooseWorkFolder(doc), 'btn', { 'data-output-folder-set': v.folder }),
    homeData?.features?.openFolder ? button(t('폴더 열기'), () => openWorkFolder(doc, 'aic-outputs'), 'btn', { 'data-folder-open': 'aic-outputs' }) : null,
  );
}

/**
 * 결과물 하나를 작업 폴더 안의 그 결과물을 낸 화면의 폴더(aic-screens/<플러그인 id>/<인스턴스 id>)에 사본으로 쓴다(POST .../folder/save { output,
 * requireFolder }, work-folder.md 12절 33번). 코어는 이 컴퓨터에 폴더가 없으면 기본 폴더를 만들지 않고 거절한다. 거절은 던지지 않고 { ok: false } 로
 * 답한다.
 */
async function copyOutputToFolder(doc, output) {
  try {
    return await api(`/api/documents/${encodeURIComponent(doc)}/folder/save`, { method: 'POST', body: JSON.stringify({ output, requireFolder: true }) });
  } catch (e) {
    return { ok: false, summary: e.message };
  }
}

/**
 * 저장한 파일 하나를 작업 폴더 안의 그 결과물을 낸 화면의 폴더에 사본으로 쓴다(결과물 탭의 [폴더에 저장], work-folder.md 2절 13번, 15절 4번, 12절 33번).
 * 원본은 AIC 에 남는다. 사람의 키로만 되는 일이다(POST .../folder/save). 폴더가 아직 없으면 기본 폴더를 만들지 않고 작업 폴더 창을 열어 먼저 정하게
 * 한다(12절 31번). 같은 이름의 다른 파일이 있으면 코어가 " (2)" 를 붙인다.
 */
async function saveOutputToFolder(o) {
  const doc = documentId;
  if (!doc) return;
  let target;
  try {
    target = await saveTarget(doc);
  } catch (e) {
    setStatus(e.message, true);
    return;
  }
  if (target === 'cancelled' || target === 'refused') {
    notSaved(target);
    return;
  }
  // 작업 폴더를 쓰지 않는 코어에는 이 버튼이 없다
  if (target !== 'folder') return;
  const out = await copyOutputToFolder(doc, o.id);
  if (out?.ok === false) {
    setStatus(t('작업 폴더에 저장하지 못했습니다: {message}', { message: refusalText(out) ?? out.summary ?? '' }), true);
    return;
  }
  folderSavedStatus(doc, o.fileName, out, false, o.instance ?? null);
  await refreshOutputs();
  if (doc === documentId) await refreshFolderBand();
}

function renderOutputs() {
  const folderLine = outputFolderLine();
  // 작업 폴더를 쓰는 코어면 결과물은 작업 폴더에 저장하고 브라우저로 내려받는 버튼은 두지 않는다(15절 4번, 12절 31번, rawdev 2026-12-03 "결과 저장에서
  // 내려받는 형식도 필요없어"). 폴더에만 둔 결과물(path)은 이미 폴더에 있다. 폴더의 상태를 아직 읽지 않았으면 /api/home 의 features.workFolder 를 본다
  const folderOn = folderState?.doc === documentId ? Boolean(folderState.view.uses) : homeData?.features?.workFolder === true;
  outputListEl.hidden = outputList.length === 0 && !folderLine;
  if (outputListEl.hidden) {
    outputListEl.replaceChildren();
    return;
  }
  const kb = (o) => Math.max(1, Math.round(o.bytes / 1024));
  // replaceChildren 은 null 을 "null" 글로 넣으므로 빈 칸은 뺀다
  outputListEl.replaceChildren(
    ...[folderLine, outputList.length ? h('h3', {}, t('저장한 파일 {length}개', { length: outputList.length })) : null].filter(Boolean),
    ...outputList.map((o) =>
      h('div', { class: 'output-row', 'data-output': o.id, 'data-output-path': o.path ?? null, 'data-output-copy': o.copy ?? null },
        h('span', { class: 'name' }, o.fileName),
        // 작업 폴더에만 둔 결과 파일은 폴더 안의 경로(aic-screens/aic.mindmap/p1/map.svg)를, 작업 폴더에 저장한 사본은 그 경로를 함께 보인다. 화면의
        // 폴더에 든 것은 경로로 어느 화면의 폴더인지 보인다(work-folder.md 12절 33번)
        h(
          'span',
          { class: 'meta' },
          o.path
            ? t('{id}, {path}, 기준 {base}, {v3}KB', { id: o.id, path: o.path, base: o.base, v3: kb(o) })
            : o.copy
              ? t('{id}, 기준 {base}, {v3}KB, 폴더의 사본 {path}', { id: o.id, base: o.base, v3: kb(o), path: o.copy })
              : t('{id}, 기준 {base}, {v3}KB', { id: o.id, base: o.base, v3: kb(o) }),
        ),
        folderOn
          ? o.path
            ? null
            : button(t('폴더에 저장'), () => saveOutputToFolder(o), 'btn', { 'data-output-to-folder': o.id })
          : button(t('내려받기'), () =>
              downloadOutput(o.id, o.fileName).then(
                (reduced) => reduced && setStatus(t('{fileName} 을 내려받았습니다.', { fileName: o.fileName }) + reducedNote(reduced)),
                (err) => setStatus(t('내려받지 못했습니다: {message}', { message: err.message }), true),
              ),
            ),
      )),
  );
}

/**
 * 키를 머리글로 보내 받은 바이트를 이 창에서 파일로 내려받는다. 받은 파일은 그대로이고 열지 않는다. 작업 파일을 합친 출력이면 원본을 지워
 * 줄인 그림을 넣은 파일 수(x-aic-reduced)를 돌려준다. 거절(합친 크기의 한도 같은 것)은 그 글로 던진다.
 */
async function downloadOutput(id, fileName) {
  const res = await fetch(`/api/documents/${encodeURIComponent(documentId)}/outputs/${encodeURIComponent(id)}/file`, { headers: { authorization: `Bearer ${key}` } });
  if (!res.ok) {
    const out = await res.json().catch(() => null);
    throw new Error(coreFailText(out, res));
  }
  saveBlob(await res.blob(), fileName);
  return Number(res.headers.get('x-aic-reduced') ?? '0') || 0;
}

/** 줄인 그림을 넣었다는 한 줄. 없으면 빈 글이다. */
function reducedNote(reduced) {
  return reduced ? t(' 원본을 지운 그림 {count}개는 줄인 그림으로 넣었습니다.', { count: reduced }) : '';
}

/** 받은 바이트를 이 창에서 파일로 내려받는다. */
function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  try {
    const a = h('a', { href: url, download: fileName });
    document.body.append(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}

/** 결과물 목록과 지금 결과물을 다시 읽는다. 새 결과물이 들어오면 그것을 연다. */
async function refreshArtifacts(fresh = false) {
  if (!documentId) return;
  const mine = ++artifactSeq;
  const doc = documentId;
  let list;
  try {
    list = await api(`/api/documents/${encodeURIComponent(doc)}/artifacts`);
  } catch (err) {
    setStatus(err.message, true);
    return;
  }
  if (mine !== artifactSeq || doc !== documentId || list.ok === false) return;
  const before = artifactList[0]?.id;
  artifactList = list.artifacts;
  const newest = artifactList[0]?.id ?? null;
  if (fresh && newest && newest !== before) {
    artifactId = newest;
    // 오른쪽 칸을 숨긴 사이에 온 것도 새것으로 알린다
    if (sideTab !== 'artifact' || sideClosed()) artifactBadge.hidden = false;
    syncSideButtons();
  }
  if (!artifactId || !artifactList.some((a) => a.id === artifactId)) artifactId = newest;
  await loadArtifact();
}

async function loadArtifact() {
  if (!artifactId) {
    artifactView = null;
    renderArtifact();
    return;
  }
  const mine = ++artifactSeq;
  const out = await api(`/api/documents/${encodeURIComponent(documentId)}/artifacts/${encodeURIComponent(artifactId)}`).catch((err) => {
    setStatus(err.message, true);
    return null;
  });
  if (!out || mine !== artifactSeq || out.ok === false) return;
  artifactView = out;
  renderArtifact();
}

function changesText(c, problem) {
  if (!c) return problem ? t('그 뒤 바뀐 것: 플러그인 오류({code})로 알 수 없음', { code: problem.code }) : null;
  const parts = c.scenes.filter((s) => s.state !== 'same').map((s) => `${s.label} ${s.state === 'deleted' ? t('지워짐') : t('바뀜')}`);
  if (c.materialChanged) parts.push(t('재료(인물, 사실, 의도, 메모) 바뀜'));
  return parts.length ? t('그 뒤 바뀐 것: {v1}', { v1: parts.join(', ') }) : t('그 뒤 바뀐 것: 없음');
}

function renderArtifact() {
  if (sideTab !== 'artifact') return;
  if (!artifactView) {
    artifactHead.replaceChildren(h('p', { class: 'empty' }, t('AI 에게 결과물을 만들어 달라고 하면 여기에 나타납니다.')));
    artifactBody.replaceChildren();
    renderedBody = null;
    selectionBox.hidden = true;
    currentSelectionEl.replaceChildren();
    return;
  }
  const a = artifactView;
  const picker =
    artifactList.length > 1
      ? h('select', { 'aria-label': t('결과물 고르기'), on: { change: (ev) => { artifactId = ev.target.value; pendingSelection = null; syncTextPick(); loadArtifact(); } } },
          artifactList.map((x) => h('option', { value: x.id, ...(x.id === a.id ? { selected: true } : {}) }, `${x.id}, ${x.scenes.map((s) => s.label).join(', ')}`)))
      : null;
  const changed = changesText(a.changes, a.pluginError);
  artifactHead.replaceChildren(
    ...(picker ? [picker] : []),
    h('div', { class: 'art-meta' },
      t('{id}, {createdBy} 이 만듦, 기준 공통 {common} / 만든 참여자 끝 {participant}', { id: a.id, createdBy: a.createdBy, common: a.basis.common, participant: a.basis.participant }),
      a.unconfirmed ? h('div', { class: 'warn' }, t('사람이 아직 확정하지 않은 변경을 포함해 만들었습니다')) : null,
      changed ? h('div', {}, changed) : null),
    // 플러그인이 없는 도구에 붙여 넣을 수 있게 재료 글과 본문을 한 번에 복사한다(032 8절)
    h('div', { class: 'actions' }, button(t('글 복사'), copyArtifactText)),
    h('div', { id: 'artifactLinkNote' }),
    h('p', { class: 'hint', id: 'artifactHint' }, t('본문을 끌어 고르면 그 부분에 말을 남길 수 있습니다. 장면을 누르면 스토리 화면의 그 줄이 강조됩니다.')),
  );
  renderCurrentSelection();
  if (renderedBody !== a.id) {
    renderedBody = a.id;
    artifactBody.replaceChildren(
      ...a.mapping.map((m) =>
        h('div', { class: 'scene-block', 'data-key': m.key },
          // 장면 이름 옆의 표현과 보고 수는 본문을 다시 그리지 않고 고쳐 쓴다. 고른 범위를 지키기 위해서다
          h('h3', {}, m.label, h('span', { class: 'scene-links meta', 'data-key': m.key })),
          h('div', { class: 'scene-text', 'data-start': String(m.start), 'data-key': m.key, on: { click: () => { if (!hasSelection()) focusScenes([m.key]); } } }, a.text.slice(m.start, m.end)))),
      ...a.missing.map((m) => h('p', { class: 'missing' }, t('{label}: 이 장면은 본문에 없음', { label: m.label }))),
    );
    renderSelectionBox();
  }
  renderArtifactLinks();
}

function focusScenes(keys) {
  post({ event: 'focus', targets: keys });
}

function hasSelection() {
  const sel = window.getSelection();
  return sel && !sel.isCollapsed && artifactBody.contains(sel.anchorNode);
}

/**
 * 화면의 한 경계 (node, offset) 를 결과물 글의 위치로 옮긴다(030 7.1절). 장면 이름과 안내는 글이 아니라 넣지 않는다.
 * 경계가 장면 글 덩이마다 앞, 안, 뒤 어디에 놓이는지 DOM 순서로 견준다. 덩이 안이면 덩이 첫머리부터 경계까지의
 * 글 길이(UTF-16)를 더하고, 덩이 밖이면 시작은 그 뒤 첫 글의 처음으로, 끝은 그 앞 마지막 글의 끝으로 자른다.
 * 글자 노드의 경계와 요소의 자식 경계(Range.selectNodeContents 가 만드는 것)를 같은 방법으로 다룬다.
 */
function pointToOffset(node, offset, isEnd) {
  let before = null; // 경계 앞에 있는 마지막 글의 끝
  for (const el of artifactBody.querySelectorAll('.scene-text')) {
    const start = Number(el.dataset.start);
    const whole = document.createRange();
    whole.selectNodeContents(el);
    const where = whole.comparePoint(node, offset); // -1 앞, 0 안, 1 뒤
    if (where === 0) {
      const part = document.createRange();
      part.setStart(el, 0);
      part.setEnd(node, offset);
      return start + part.toString().length;
    }
    if (where < 0) return isEnd ? before : start;
    before = start + el.textContent.length;
  }
  return isEnd ? before : null;
}

document.addEventListener('mouseup', () => {
  if (sideTab !== 'artifact' || !artifactView) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (!artifactBody.contains(range.startContainer) || !artifactBody.contains(range.endContainer)) return;
  const start = pointToOffset(range.startContainer, range.startOffset, false);
  const end = pointToOffset(range.endContainer, range.endOffset, true);
  if (start === null || end === null || !(start < end)) return;
  const text = artifactView.text.slice(start, end);
  if (text.trim() === '') return;
  pendingSelection = { artifact: artifactView.id, start, end, text, words: '' };
  const keys = artifactView.mapping.filter((m) => m.start < end && start < m.end).map((m) => m.key);
  if (keys.length) focusScenes(keys);
  renderSelectionBox();
  // 남기기 전에도 AI 가 read_selection 으로 읽는다(032 30절 11번). AI 를 깨우지는 않는다
  syncTextPick();
});

function renderSelectionBox() {
  const p = pendingSelection;
  if (!p || p.artifact !== artifactView?.id) {
    selectionBox.hidden = true;
    return;
  }
  selectionBox.hidden = false;
  const input = h('input', { type: 'text', placeholder: t('여기에 대해 한 줄(안 써도 됩니다)'), 'aria-label': t('선택에 남길 말'), value: p.words, on: { input: (ev) => { p.words = ev.target.value; } } });
  selectionBox.replaceChildren(
    h('div', { class: 'quote' }, t('고른 글: "{v1}"', { v1: p.text.length > 80 ? `${p.text.slice(0, 80)}...` : p.text })),
    input,
    h('div', { class: 'actions' },
      button(t('선택으로 남기기'), () => saveSelection(p), 'btn primary'),
      button(t('취소'), () => { pendingSelection = null; renderSelectionBox(); syncTextPick(); })),
    h('p', { class: 'hint' }, t('남긴 뒤 대화창에서 AI 를 부르면 이 선택을 읽습니다.')),
  );
}

async function saveSelection(p) {
  const out = await api(`/api/documents/${encodeURIComponent(documentId)}/selections`, {
    method: 'POST',
    body: JSON.stringify({ artifact: p.artifact, start: p.start, end: p.end, text: p.text, ...(p.words.trim() ? { words: p.words.trim() } : {}) }),
  }).catch((err) => ({ ok: false, summary: err.message }));
  if (!out.ok) {
    setStatus(refusalText(out), true);
    return;
  }
  pendingSelection = null;
  // 남긴 선택이 고르기만 한 글을 대신한다. 코어가 이미 지웠으므로 다시 보내지 않는다
  textPickAt = null;
  renderSelectionBox();
  window.getSelection()?.removeAllRanges();
  const lost = lostMessage('selection');
  if (lost) setStatus(lost.text, false, true, lost.action, true);
  else setStatus(t('선택 {selection} 을 남겼습니다', { selection: out.selection }));
  await loadArtifact();
}

function renderCurrentSelection() {
  const s = artifactView?.current;
  if (!s) {
    currentSelectionEl.replaceChildren();
    return;
  }
  currentSelectionEl.replaceChildren(
    h('div', { class: 'box' },
      h('div', { class: 'meta' }, t('지금 선택 {id}{v2}', { id: s.id, v2: s.artifact !== artifactView.id ? t(' (결과물 {artifact})', { artifact: s.artifact }) : '' })),
      h('div', { class: 'quote' }, `"${s.text.length > 80 ? `${s.text.slice(0, 80)}...` : s.text}"`),
      s.words ? h('div', { class: 'quote' }, t('말: {words}', { words: s.words })) : null,
      h('div', { class: 'actions' }, button(t('선택 지우기'), clearSelection))),
  );
}

async function clearSelection() {
  await api(`/api/documents/${encodeURIComponent(documentId)}/selections/current`, { method: 'DELETE' }).catch((err) => setStatus(err.message, true));
  await loadArtifact();
}

/** [글 복사](032 8절). 플러그인이 없는 도구에 붙여 넣는다. MCP read_artifact 가 내는 것과 같은 "재료 글" 과 "본문" 모양이다. */
async function copyArtifactText() {
  const a = artifactView;
  if (!a) return;
  const text = t('재료 글\n{v1}\n\n본문\n{text}', { v1: a.material ?? '', text: a.text });
  try {
    await navigator.clipboard.writeText(text);
    setStatus(t('결과물 {id} 의 재료 글과 본문을 복사했습니다', { id: a.id }));
  } catch (err) {
    setStatus(t('복사하지 못했습니다({v1}). 브라우저가 클립보드 쓰기를 막았는지 확인하세요', { v1: err?.message ?? err }), true);
  }
}

// 결과물 탭의 표현과 보고(032 10.2절). 장면 옆에 그 결과물을 보낸 표현과 처리하지 않은 보고 수를 작게 보인다. 다른 결과물을
// 기준으로 한 보고는 지금 글에 붙이지 않고 따로 적는다. 외부 연결 기본 화면과 같은 읽기(GET .../link/:instance)를 쓴다.
let artifactLinks = []; // 외부 연결 인스턴스마다의 기본 화면 읽기
let artifactLinksSeq = 0;
let artifactLinkIds = '';

async function loadArtifactLinks() {
  if (!documentId || sideTab !== 'artifact') return;
  const mine = ++artifactLinksSeq;
  const doc = documentId;
  const out = [];
  for (const i of (instancesState?.instances ?? []).filter((x) => x.kind === 'link')) {
    const r = await api(`/api/documents/${encodeURIComponent(doc)}/link/${encodeURIComponent(i.id)}`).catch(() => null);
    if (r && r.ok !== false) out.push(r);
  }
  if (mine !== artifactLinksSeq || doc !== documentId) return;
  artifactLinks = out;
  renderArtifactLinks();
}

function renderArtifactLinks() {
  const a = artifactView;
  const note = document.getElementById('artifactLinkNote');
  if (sideTab !== 'artifact' || !a || !note) return;
  const order = new Map(artifactList.map((x, i) => [x.id, i])); // 0 이 가장 새것이다
  const scenes = new Map(); // 키 -> { reps, reports }
  const slot = (k) => {
    if (!scenes.has(k)) scenes.set(k, { reps: new Set(), reports: 0 });
    return scenes.get(k);
  };
  const others = { old: [], new: [], unknown: [] };
  let unplaced = 0;
  for (const L of artifactLinks) {
    const artifactOf = new Map(L.transmissions.map((x) => [x.id, x.artifact]));
    for (const b of L.representations) {
      const name = b.representation.label ?? b.representation.id;
      for (const tr of L.transmissions) {
        if (tr.representation?.id !== b.representation.id || tr.artifact !== a.id) continue;
        const keys = tr.keys ? tr.keys.map((k) => k.key) : tr.kind === 'update' ? (tr.apply ?? []) : a.mapping.map((m) => m.key);
        for (const k of keys) slot(k).reps.add(name);
      }
      // 키 없이 조각만 알린 보고는 확정 대응(후보 제외)으로 장면을 찾는다. 코어의 read_reports 와 같다(Sol E 리뷰 F1).
      // 나눔과 합침에서 한 보고가 같은 장면에 두 번 더해지지 않게 보고마다 키를 한 번만 쓴다.
      const sceneOfPiece = new Map();
      for (const m of b.mapping) {
        if (m.kind === 'candidate') continue;
        for (const pc of m.pieces) sceneOfPiece.set(pc, [...(sceneOfPiece.get(pc) ?? []), ...m.keys.map((k) => k.key)]);
      }
      for (const p of b.reports) {
        const basis = p.basis ? (artifactOf.get(p.basis) ?? null) : null;
        if (basis === a.id) {
          const keys = new Set([...p.keys.map((k) => k.key), ...(p.pieces ?? []).flatMap((pc) => sceneOfPiece.get(pc) ?? [])]);
          for (const k of keys) slot(k).reports += 1;
          if (keys.size === 0) unplaced += 1;
        } else if (!basis) others.unknown.push(name);
        else others[(order.get(basis) ?? -1) > (order.get(a.id) ?? -1) ? 'old' : 'new'].push(name);
      }
    }
  }
  for (const el of artifactBody.querySelectorAll('.scene-links')) {
    const s = scenes.get(el.dataset.key);
    const parts = [];
    if (s?.reps.size) parts.push(t('표현 {v1}', { v1: [...s.reps].join(', ') }));
    if (s?.reports) parts.push(t('처리하지 않은 보고 {reports}', { reports: s.reports }));
    el.textContent = parts.length ? parts.join(', ') : '';
  }
  const count = (names) => t('{length}개(표현 {v2})', { length: names.length, v2: [...new Set(names)].join(', ') });
  const lines = [];
  if (unplaced) lines.push(t('이 결과물에 대한 보고 가운데 장면을 모르는 것 {unplaced}개', { unplaced }));
  if (others.old.length) lines.push(t('옛 결과물에 대한 보고 {old}. 지금 글에 붙이지 않았습니다', { old: count(others.old) }));
  if (others.new.length) lines.push(t('새 결과물에 대한 보고 {new}. 이 글에 붙이지 않았습니다', { new: count(others.new) }));
  if (others.unknown.length) lines.push(t('기준을 모르는 보고 {unknown}. 글에 붙이지 않았습니다', { unknown: count(others.unknown) }));
  note.replaceChildren(...lines.map((l) => h('div', {}, l)));
}

// 외부 연결 기본 화면(032 10.2절). 편집 인스턴스가 외부 연결이면 iframe 을 숨기고 호스트가 그린다. 보내기와 갱신 버튼은 없다.
// 보고마다 [반영함] [나중에] [반영 안 함] 을 두고 이유를 꼭 적게 한다. 처리는 AI 의 settle_reports 와 같은 곳에 남는다(032 21절).
const STATUS_TEXT = () => ({ requested: t('보냄'), accepted: t('받음'), running: t('진행 중'), done: t('끝남'), partial: t('일부만 됨'), failed: t('실패'), conflict: t('바깥 변경과 부딪힘'), unknown: t('결과 모름') });
const SEND_KIND = () => ({ send: t('보내기'), update: t('갱신') });
const REPORT_KIND = () => ({ edited: t('고침'), removed: t('지움'), created: t('새로 만듦'), split: t('나눔'), combined: t('합침'), moved: t('옮김'), comment: t('의견') });
const MAPPING_KIND = () => ({ whole: t('하나'), split: t('나눔'), combined: t('합침'), candidate: t('후보') });
const REPORT_SOURCE = () => ({ human: t('사람'), tool: t('도구'), generator: t('생성기'), unknown: t('모름') });
const OUTCOME = () => ({ applied: t('반영함'), deferred: t('나중에'), ignored: t('반영 안 함') });
const COST_TEXT = () => ({ free: t('무료'), paid: t('유료'), unknown: t('모름') });
const PAYMENT_TEXT = () => ({ payment_method_required: t('결제 수단이 필요함'), credits_exhausted: t('크레딧을 다 씀'), plan_unsupported: t('지금 요금제로는 쓸 수 없음'), unknown: t('까닭을 밝히지 않음') });

let linkState = null; // 주 화면의 기본 화면 읽기
let linkSeq = 0;
const linkKeys = new Map(); // 그린 곳(main, view) -> 그린 내용. 같으면 다시 그리지 않는다
// 표현 id 와 보고 id 는 작업 안에서만 고유하다. 다른 작업의 rr1 에 이유가 옮겨 가지 않게 작업 id 를 함께 쓴다(Sol E 리뷰 F2).
const linkOpen = new Set(); // 펼친 표현. "main:작업:rp1" 처럼 그린 곳과 작업을 앞에 붙인다
const settleDrafts = new Map(); // "작업\u0000보고 id" -> 적는 중인 이유
const draftKey = (doc, report) => `${doc}\u0000${report}`;
let settleBusy = false;

function when(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso ?? '') : d.toLocaleString(dateLocale(), { hour12: false });
}

const sceneName = (k) => `${k.label ?? k.key}${k.deleted ? t('(지워진 장면)') : ''}`;

/** http(s) 주소만 링크로 연다. 바깥 도구가 준 주소가 javascript: 같은 것이면 글로만 보인다. */
function isWebLink(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 주소의 호스트. 주소가 아니면 null 이다. */
function hostOf(url) {
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

/** 버튼 옆에 갈 곳의 호스트를 글로 적는다. 바깥 도구가 준 주소라 누르기 전에 어디로 가는지 사람이 본다. */
function hostNote(url) {
  const host = hostOf(url);
  return host ? h('span', { class: 'meta', 'data-host': '' }, `(${host})`) : null;
}

function webLink(url, label) {
  return isWebLink(url) ? [h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, label ?? url), hostNote(url)] : h('span', {}, url);
}

/**
 * 결제 안내(032 31.2절 1번). 주소는 AI 에게 가지 않고 이 화면에만 온다. https 일 때만 [결제 화면 열기] 를 새 창(noopener noreferrer)으로
 * 열고, 아니면 버튼을 두지 않는다.
 */
function paymentView(p) {
  let https = false;
  try {
    https = !!p.url && new URL(p.url).protocol === 'https:';
  } catch {
    https = false;
  }
  return h('div', { class: 'payment', 'data-payment': p.reason },
    h('span', { class: 'warn-text' }, t('결제가 필요합니다({v1}). 결제는 사람이 도구의 화면에서 합니다. AI 는 결제하지 않습니다.', { v1: PAYMENT_TEXT()[p.reason] ?? p.reason })),
    https ? h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', class: 'btn', 'data-payment-link': '' }, t('결제 화면 열기')) : null,
    https ? hostNote(p.url) : null);
}

/**
 * 제조사가 보낸 글과 연결의 글(032 31.2절 3번). 기록에 남은 원문이고 AI 에게는 보이지 않는다. 등록한 메시지(31.3절)는 AI 에게 간 글이다.
 */
function vendorWords(x) {
  return [
    x.vendorMessage
      ? h('div', { class: 'vendor-text', 'data-vendor-message': '' }, x.vendorMessage.text !== undefined ? t('등록한 메시지(AI 에게 감): {text}', { text: x.vendorMessage.text }) : t('등록하지 않은 메시지 id{v1}. AI 에게는 그 사실만 갑니다', { v1: x.vendorMessage.id ? `(${x.vendorMessage.id})` : '' }))
      : null,
    x.vendorText !== undefined ? h('div', { class: 'vendor-text', 'data-vendor-text': '' }, t('제조사가 보낸 글(AI 에게는 보이지 않음): '), h('span', { class: 'quote' }, x.vendorText)) : null,
    x.connectionText !== undefined ? h('div', { class: 'vendor-text', 'data-connection-text': '' }, t('연결의 글(AI 에게는 보이지 않음): '), h('span', { class: 'quote' }, x.connectionText)) : null,
    x.payment ? paymentView(x.payment) : null,
  ];
}

/** 연결의 메시지 표(032 31.3절). 통과하지 못하면 그 까닭을 보인다. */
function messageTableView(m) {
  if (!m || m.state === 'unknown') return null;
  if (m.state === 'ok') return h('div', { class: 'meta', 'data-messages': 'ok' }, t('메시지 표: 버전 {version}, 메시지 {count}개. 등록한 메시지만 AI 에게 갑니다', { version: m.version, count: m.count }));
  if (m.state === 'none') return h('div', { class: 'meta', 'data-messages': 'none' }, t('메시지 표: 없음. 제조사가 보낸 글은 AI 에게 가지 않고 오류 코드와 상태만 갑니다'));
  return h('div', { 'data-messages': 'invalid' },
    h('div', { class: 'warn-text' }, t('메시지 표가 검사를 통과하지 못해 쓰지 않습니다. 제조사가 보낸 글은 AI 에게 가지 않습니다')),
    h('ul', { class: 'plain' }, (m.problems ?? []).map((p) => h('li', {}, p))));
}

/** 승인 주소로 여는 것. https 와 시험용 loopback(127.0.0.1, localhost)의 http 만 받는다(032 31.6절). */
function isApprovalLink(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'));
  } catch {
    return false;
  }
}

/**
 * 연결 승인(032 31.6절). 승인 주소는 사람의 화면 읽기에만 오고 AI 에게 가지 않는다. [열기] 는 새 창(noopener noreferrer)으로 승인 서버의
 * 화면을 연다. 승인이 끝나면 코어가 알려 이 칸이 사라진다.
 */
function approvalView(a) {
  const open = a.url && isApprovalLink(a.url);
  return h('div', { class: 'notice approval', 'data-approval': a.connection },
    h('span', { class: 'warn-text' }, t('연결 승인 필요: {connection}', { connection: a.connection })),
    open ? h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer', class: 'btn', 'data-approval-link': '' }, t('열기')) : null,
    open ? hostNote(a.url) : null,
    h('span', { class: 'vendor-text' }, t('승인은 사람이 도구의 화면에서 합니다. AI 는 승인하지 않습니다. {since}부터 기다립니다.', { since: when(a.since) })));
}

/**
 * 외부 연결의 로그인 줄(032 46.6절). 이 로그인은 이 작업의 저장소에만 쓰인다는 한 줄과, 로그인되어 있으면 [로그아웃] 이다. [로그아웃] 은 주 화면에만
 * 있고 호스트의 확인 창을 거친다(032 46.5절 3번). 토큰과 주소는 오지 않는다.
 */
function loginLineView(login, L, scope) {
  return h('div', { class: 'meta', 'data-login': login.signedIn ? 'signed-in' : 'signed-out' },
    h('span', {}, loginStorageLine(login.storage)),
    login.signedIn && scope === 'main' ? button(t('로그아웃'), () => logoutFromLink(L.instance, L.connection, login.storage), 'btn', { 'data-logout': L.connection }) : null);
}

const NOTICE_CALL = () => ({ describe: t('설명 읽기'), observe: t('관찰'), send: t('보내기'), update: t('갱신') });
/** 안내의 호출 이름에 붙는 목적격 조사. 한국어 화면에만 붙인다. */
const NOTICE_OBJECT = { describe: '를', observe: '을', send: '를', update: '을' };

/** 실행 기록이 없는 호출(설명 읽기, 관찰)의 마지막 안내(032 31.4절). 유료 호출의 한도에 닿아 AIC 가 막은 보내기와 갱신도 보입니다(31.10절). 코어를 다시 켜면 사라집니다. */
function noticeView(n) {
  const what = NOTICE_CALL()[n.call] ?? n.call;
  const object = lang === 'ko' ? `${what}${NOTICE_OBJECT[n.call] ?? '를'}` : what;
  if (n.paidLimit) {
    return h('div', { class: 'notice', 'data-notice': n.call, 'data-paid-limit': '' },
      h('span', { class: 'warn-text' }, t('{what} 요청을 AIC 가 보내지 않았습니다. 비용이 유료나 모름인 호출이 지난 1시간에 {lastHour}번이라 한도 {limit}번에 닿았습니다. {at}', { what, lastHour: n.paidLimit.lastHour, limit: n.paidLimit.limit, at: when(n.at) })),
      h('div', { class: 'vendor-text' }, t('한도는 연결 정의(connections.json)의 paidCallsPerHour 로 바꿉니다. 0 이면 유료나 모름인 호출을 모두 막습니다.')));
  }
  const head = n.code
    ? t('{object} 제조사가 거절했습니다({code}{v3}). {at}', { object, code: n.code, v3: n.retryAfter !== undefined ? t(', {retryAfter}초 뒤에 다시', { retryAfter: n.retryAfter }) : '', at: when(n.at) })
    : n.tooLarge
      ? t('{what}의 응답이 크기 한도를 넘어 읽기를 멈췄습니다. {at}', { what, at: when(n.at) })
      : t('{what}에서 연결하지 못했습니다. {at}', { what, at: when(n.at) });
  return h('div', { class: 'notice', 'data-notice': n.call }, h('div', {}, head), ...vendorWords(n));
}

/**
 * 비용 줄(032 31.2절 2번, 31.10절). 저장한 설명이 지금 연결과 다른 연결에서 읽은 것이면 옛 비용을 보이지 않고 "확인 전" 으로 적습니다.
 */
function costsView(L, d) {
  if (L.costsUnchecked) return h('div', { class: 'meta', 'data-costs': 'unchecked' }, t('비용: 확인 전. 지금 연결과 다른 연결에서 읽은 설명이라, AI 가 보내기 전에 설명을 다시 읽습니다'));
  if (!L.costs) return null;
  return h('div', { class: 'meta', 'data-costs': '' }, t('비용: 보내기 {v1}, 갱신 {v2}{v3}', { v1: COST_TEXT()[L.costs.send] ?? L.costs.send, v2: COST_TEXT()[L.costs.update] ?? L.costs.update, v3: d ? t('(설명 {id})', { id: d.id }) : '' }));
}

/** AIC 가 유료나 모름으로 인식한 호출의 횟수와 한도(032 31.10절). 청구가 아니라는 말을 함께 적습니다. */
function paidCallsView(p) {
  if (!p) return null;
  return h('div', { class: 'meta', 'data-paid-calls': '' },
    t('AIC 가 유료나 모름으로 인식한 호출: 지난 1시간 {lastHour}번(한도 {limit}번), 전체 {total}번. 도구가 밝힌 조건으로 AIC 가 계산한 횟수이며 실제 청구가 아닙니다', { lastHour: p.lastHour, limit: p.limit, total: p.total }));
}

/**
 * 사람이 고르는 연결 설정(032 32절). 도구가 사람만 고르게 한 칸마다 목록 상자를 보이고, 첫 항목은 "고르지 않음" 입니다. 선택 키의 이름은
 * 도구가 준 글이라 글자로만 보입니다. 고른 값이 도구의 목록에 없으면 다시 골라야 보낸다고 알립니다. 보기 탭(edit 가 거짓)에서는 바꾸지
 * 않습니다. 고르면 onPick(instance, field, value) 을 부르고, "고르지 않음" 의 value 는 null 입니다.
 */
function personOptionsView(L, edit, onPick) {
  const list = L.personOptions ?? [];
  // 코어의 까닭 글은 영어라 까닭과 값(personIssues)으로 화면의 언어의 글을 만든다(999 4.2절). 옛 코어는 글만 준다
  const problems = Array.isArray(L.personIssues) ? L.personIssues.map(personIssueText) : (L.personProblems ?? []);
  if (!list.length && !problems.length) return null;
  const row = (o) => {
    if (o.declared === 'unsupported') return h('div', { class: 'meta', 'data-person-option': o.field }, t('{field}: 도구가 지원하지 않는 모양으로 밝혀 고를 수 없고 보내지 않습니다', { field: o.field }));
    const name = (v) => (o.labels?.[v] ? `${o.labels[v]} (${v})` : v);
    const options = [
      h('option', { value: '', ...(o.chosen === null ? { selected: true } : {}) }, t('고르지 않음')),
      ...o.values.map((v) => h('option', { value: v, ...(o.chosen === v ? { selected: true } : {}) }, name(v))),
      ...(o.stale ? [h('option', { value: o.chosen, selected: true, disabled: true }, t('{chosen} (도구의 목록에 없음)', { chosen: o.chosen }))] : []),
    ];
    return h('div', { class: 'person-option', 'data-person-option': o.field },
      h('label', {}, `${o.field} `,
        h('select', { 'aria-label': t('{field} 고르기', { field: o.field }), 'data-person-select': o.field, ...(edit ? {} : { disabled: true }), on: { change: (ev) => onPick(L.instance, o.field, ev.target.value === '' ? null : ev.target.value) } }, options)),
      o.note ? h('div', { class: 'meta' }, o.note) : null,
      o.stale ? h('div', { class: 'warn-text', 'data-person-stale': '' }, t('고른 값이 도구의 목록에 없습니다. 다시 골라야 AI 가 보낼 수 있습니다.')) : null);
  };
  return h('div', { class: 'person-options', 'data-person-options': '' },
    h('div', { class: 'meta' }, t('사람이 고르는 설정: 사람만 바꿉니다. AI 는 읽기만 하고, 보낼 때 AIC 가 고른 값을 넣습니다. 고르지 않은 칸은 보내지 않습니다.')),
    ...list.map(row),
    problems.length ? h('div', { class: 'warn-text', 'data-person-problems': '' }, t('도구가 지원하지 않는 모양의 설정을 밝혔습니다: {v1}', { v1: problems.join(' / ') })) : null);
}

/** 사람이 고르는 칸의 까닭 하나(link/person.ts 의 PersonIssue). 칸 이름과 표시 이름(x-aic-chosenBy)은 그대로 적는다. */
function personIssueText(issue) {
  const WHY = {
    name: () => t('칸 이름이 영어 글자로 시작하는 64자까지의 이름이 아닙니다'),
    type: () => t('type 이 "string" 이 아닙니다'),
    no_enum: () => t('선택 키의 enum 이 없습니다'),
    enum_shape: () => t('enum 값이 모두 선택 키 모양의 글이 아닙니다'),
    enum_repeat: () => t('enum 에 같은 값이 있습니다'),
    required: () => t('required 에 있습니다. 사람이 고르는 칸은 고르지 않은 상태가 늘 있을 수 있어 required 에 넣지 않습니다'),
  };
  // 칸 이름 모양이 아닌 이름은 코어가 옮기지 않고 영어로 된 자리 글을 준다
  const field = (f) => (/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(String(f)) ? f : t('(칸 이름 모양이 아닌 칸)'));
  if (issue?.kind === 'bad_mark_value') return t('칸 {field} 의 x-aic-chosenBy 는 "person" 만 뜻이 있습니다. 다른 값은 무시합니다', { field: field(issue.field) });
  if (issue?.kind === 'bad_field') {
    const why = (issue.why ?? []).map((w) => WHY[w]?.() ?? w).join('. ');
    return t('칸 {field}: {why}. 화면에서 고르지 않고 보내지 않습니다. AI 도 넣지 못합니다', { field: field(issue.field), why });
  }
  if (issue?.kind === 'elsewhere') {
    return issue.places?.length
      ? t('x-aic-chosenBy 는 맨 위 properties 의 칸에만 붙입니다. 다음 곳의 표시는 무시합니다: {places}', { places: issue.places.join(', ') })
      : t('x-aic-chosenBy 는 맨 위 properties 의 칸에만 붙입니다. 그 밖의 표시 {count}곳은 무시합니다', { count: issue.count });
  }
  return String(issue?.kind ?? '');
}

function showLinkScreen() {
  screenKind = 'link';
  // 호스트가 그린 화면은 다 그린 때를 호스트가 안다. 그린 읽기의 revision 을 그린 기준으로 쓴다(032 21절)
  frameRenders = true;
  conceptOk = false;
  frame.hidden = true;
  linkView.hidden = false;
  linkState = null;
  linkKeys.delete('main');
  linkView.replaceChildren(h('p', { class: 'empty' }, t('외부 연결을 불러오는 중')));
  loadLinkScreen();
}

function leaveLinkScreen() {
  screenKind = 'plugin';
  frameRenders = pluginRenders;
  linkView.hidden = true;
  linkView.replaceChildren();
  linkState = null;
  linkKeys.delete('main');
  frame.hidden = false;
}

async function loadLinkScreen() {
  if (!documentId || screenKind !== 'link' || !shownInstance) return;
  const mine = ++linkSeq;
  const doc = documentId;
  const inst = shownInstance;
  const gen = screenGen;
  let out;
  try {
    out = await api(`/api/documents/${encodeURIComponent(doc)}/link/${encodeURIComponent(inst)}`);
  } catch (err) {
    if (mine === linkSeq) setStatus(err.message, true);
    return;
  }
  // 옛 작업, 옛 인스턴스, 지난 세대의 늦은 응답은 그리지 않고 그린 기준도 되지 못한다
  if (mine !== linkSeq || doc !== documentId || inst !== shownInstance || gen !== screenGen || screenKind !== 'link') return;
  if (out.ok === false) {
    setStatus(refusalText(out), true);
    return;
  }
  linkState = out;
  latestRev = out.revision;
  drawLink(linkView, out, 'main');
  if (!drawnRev || seqOf(out.revision) > seqOf(drawnRev)) drawnRev = out.revision;
  // 외부 연결의 기본 화면은 호스트가 그린다. 옮기기의 기다림 표시가 여기서 닫힌다
  drewUpTo(out.revision);
  setStatus(statusNote ? t('{statusNote}. 기준 {revision}', { statusNote, revision: out.revision }) : t('기준 {revision}', { revision: out.revision }));
  refreshMemos();
}

function refreshLinkViews() {
  if (screenKind === 'link') loadLinkScreen();
  if (viewInstance?.kind === 'link') loadViewLink();
  if (sideTab === 'artifact') loadArtifactLinks();
}

/** 그린 곳(main 은 주 화면, view 는 보기 탭)에 기본 화면을 그린다. 적는 중인 이유 칸은 글과 커서를 지킨다. */
function drawLink(container, data, scope) {
  const { revision, editing, switch_proposal, text, isEditing, ...link } = data.link;
  const opened = [...linkOpen].filter((x) => x.startsWith(`${scope}:${documentId}:`)).sort();
  const key = JSON.stringify([link, data.representations, data.transmissions, data.names, data.notice ?? null, data.approval ?? null, data.login ?? null, opened]);
  if (linkKeys.get(scope) === key) return;
  linkKeys.set(scope, key);
  const active = document.activeElement;
  const keep = active && container.contains(active) && active.dataset?.reason ? { id: active.dataset.reason, start: active.selectionStart, end: active.selectionEnd } : null;
  container.replaceChildren(linkScreen(data, scope));
  if (keep) {
    const el = container.querySelector(`[data-reason="${CSS.escape(keep.id)}"]`);
    if (el) {
      el.focus();
      el.setSelectionRange(keep.start, keep.end);
    }
  }
}

function redrawLink(scope) {
  if (scope === 'main' && linkState) drawLink(linkView, linkState, 'main');
  if (scope === 'view' && viewLinkState) drawLink(viewBody, viewLinkState, 'view');
}

function linkScreen(data, scope) {
  const L = data.link;
  const d = L.description;
  const byRep = new Map();
  const loose = [];
  for (const tr of data.transmissions) {
    const id = tr.representation?.id;
    if (id) byRep.set(id, [...(byRep.get(id) ?? []), tr]);
    else loose.push(tr);
  }
  const reps = data.representations;
  return h('div', { class: 'link-screen', 'data-instance': L.instance },
    h('div', { class: 'link-head' },
      h('h2', {}, `${L.title}(${L.instance})`),
      h('div', { class: 'meta' }, t('외부 연결, 연결 {connection}{v2}', { connection: L.connection, v2: L.connectionDefined ? '' : t('. 이 컴퓨터의 연결 정의에 없어 기록을 읽기만 합니다') })),
      d
        ? h('div', { class: 'meta', 'data-tool': '' }, t('도구 {name} {version}, 프로토콜 {protocol}, 지원: {supportText}', { name: d.tool.name, version: d.tool.version, protocol: d.protocol, supportText: d.supportText }))
        : h('div', { class: 'meta' }, L.incompatible ?? t('아직 도구의 설명을 받지 않았습니다. AI 가 처음 보낼 때 함께 읽습니다')),
      costsView(L, d),
      paidCallsView(L.paidCalls),
      personOptionsView(L, scope === 'main', sendPersonOption),
      messageTableView(L.messages),
      data.login ? loginLineView(data.login, L, scope) : null,
      data.approval ? approvalView(data.approval) : null,
      data.notice ? noticeView(data.notice) : null,
      h('p', { class: 'hint' }, scope === 'main'
        ? t('바깥 도구로 보낸 표현과 그 보고를 봅니다. 보내기와 갱신은 AI 가 합니다. 보고마다 처리와 이유를 남기면 다음 AI 가 읽습니다.')
        : t('읽기만 하는 보기입니다. 보고의 처리는 이 외부 연결로 옮긴 화면에서 합니다.'))),
    h('h3', {}, reps.length ? t('표현 {length}개', { length: reps.length }) : t('표현')),
    ...(reps.length ? reps.map((b) => repView(b, byRep.get(b.representation.id) ?? [], data.names, scope)) : [h('p', { class: 'empty' }, t('아직 보낸 표현이 없습니다. AI 가 결과물을 보내면 여기에 나옵니다.'))]),
    loose.length
      ? h('section', {}, h('h3', {}, t('표현이 없는 실행 기록')), h('p', { class: 'hint' }, t('첫 보내기의 결과를 모르면 표현이 아직 없습니다. AI 가 관찰로 확인합니다.')), ...loose.map(transmissionLine))
      : null,
  );
}

function repView(b, trs, names, scope) {
  const r = b.representation;
  const id = `${scope}:${documentId}:${r.id}`;
  const open = linkOpen.has(id);
  const lt = b.lastTransmission;
  const ob = b.lastObservation;
  const state = lt ? `${SEND_KIND()[lt.kind] ?? lt.kind} ${STATUS_TEXT()[lt.status] ?? lt.status}${lt.reason ? `(${lt.reason})` : ''}` : t('실행 기록 없음');
  const checked = ob ? t('마지막 확인 {observedAt}, 버전 {v2}', { observedAt: when(ob.observedAt), v2: ob.version ?? t('없음') }) : t('확인한 적 없음, 알려진 버전 {v1}', { v1: b.expectedVersion ?? t('없음') });
  return h('div', { class: 'rep', 'data-rep': r.id },
    h('div', { class: 'rep-head' },
      h('span', { class: 'name' }, r.label ?? r.id),
      h('span', { class: 'meta' }, t('{id}, 외부 id {externalId}', { id: r.id, externalId: r.externalId })),
      h('span', { 'data-state': '' }, state),
      h('span', { class: 'meta' }, checked),
      h('span', { class: 'flags' },
        lt?.unconfirmed ? h('span', { class: 'flag warn' }, t('확정 안 된 변경 포함')) : null,
        lt?.unguarded ? h('span', { class: 'flag warn' }, t('확인 없는 갱신')) : null,
        b.open.length ? h('span', { class: 'flag warn' }, t('진행 중이거나 결과 모름 {length}', { length: b.open.length })) : null,
        b.reports.length ? h('span', { class: 'flag' }, t('처리하지 않은 보고 {length}', { length: b.reports.length })) : null),
      r.link ? webLink(r.link, t('열기')) : null,
      button(open ? t('접기') : t('펼치기'), () => {
        if (linkOpen.has(id)) linkOpen.delete(id);
        else linkOpen.add(id);
        redrawLink(scope);
      }, 'btn', { 'aria-expanded': String(open), 'data-toggle': r.id })),
    h('div', { class: 'meta' }, b.keys.length ? t('장면: {v1}', { v1: b.keys.map(sceneName).join(', ') }) : t('장면 없음')),
    open ? repBody(b, trs, names, scope) : null,
  );
}

function repBody(b, trs, names, scope) {
  const settle = scope === 'main';
  const mapping = b.mapping.length
    ? h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, t('장면')), h('th', {}, t('조각')), h('th', {}, t('종류')))),
        h('tbody', {}, b.mapping.map((m) => h('tr', {}, h('td', {}, m.keys.map(sceneName).join(', ') || t('없음')), h('td', {}, m.pieces.join(', ')), h('td', {}, MAPPING_KIND()[m.kind] ?? m.kind)))))
    : h('p', { class: 'empty' }, t('대응표가 아직 없습니다'));
  return h('div', { class: 'rep-body' },
    h('h4', {}, t('대응표')),
    mapping,
    b.unmappedPieces.length ? h('div', { class: 'meta' }, t('대응이 없는 조각: {v1}', { v1: b.unmappedPieces.join(', ') })) : null,
    h('h4', {}, t('처리하지 않은 보고 {length}개', { length: b.reports.length })),
    ...(b.reports.length ? b.reports.map((p) => reportView(p, settle)) : [h('p', { class: 'empty' }, t('없습니다'))]),
    h('h4', {}, t('처리한 보고 {count}개', { count: b.settled.count })),
    b.settled.reports.length
      ? h('ul', { class: 'plain' }, b.settled.reports.map((p) =>
          h('li', { 'data-settled': p.id }, t('{id} {v2}: {summary}. {v4}, 이유: {reason} ({v6}, {at})', { id: p.id, v2: REPORT_KIND()[p.kind] ?? p.kind, summary: p.summary, v4: OUTCOME()[p.settlement.outcome] ?? p.settlement.outcome, reason: p.settlement.reason, v6: names[p.settlement.participant] ?? p.settlement.participant, at: when(p.settlement.at) }))))
      : h('p', { class: 'empty' }, t('없습니다')),
    h('h4', {}, t('실행 기록')),
    ...(trs.length ? trs.map(transmissionLine) : [h('p', { class: 'empty' }, t('없습니다'))]),
  );
}

function reportView(p, settle) {
  const draft = draftKey(documentId, p.id);
  const marks = [
    p.basisState === 'old' ? t('옛 전송본 기준') : p.basisState === 'unknown' ? t('기준 모름') : t('기준 {basis}', { basis: p.basis }),
    p.conflicting ? t('같은 id 로 다른 내용 {conflicting}번(도구의 규칙 위반)', { conflicting: p.conflicting }) : null,
    p.revisions.length ? t('원인으로 이어진 revision {v1}', { v1: p.revisions.join(', ') }) : null,
    p.settlement ? t('지금 처리: {v1}({reason})', { v1: OUTCOME()[p.settlement.outcome] ?? p.settlement.outcome, reason: p.settlement.reason }) : null,
  ].filter(Boolean);
  const content = p.content?.text !== undefined ? h('div', { class: 'quote' }, p.content.text) : p.content?.link ? webLink(p.content.link) : null;
  return h('div', { class: 'report', 'data-report': p.id },
    h('div', {}, h('b', {}, REPORT_KIND()[p.kind] ?? p.kind), p.keys.length ? ` [${p.keys.map(sceneName).join(', ')}]` : '', `: ${p.summary}`),
    h('div', { class: 'meta' }, t('{id}, 출처 {v2}{v3}, {v4}', { id: p.id, v2: REPORT_SOURCE()[p.source] ?? p.source, v3: p.by ? `(${p.by})` : '', v4: marks.join(', ') })),
    content,
    settle
      ? h('input', { type: 'text', 'data-reason': p.id, 'aria-label': t('{id} 처리 이유', { id: p.id }), placeholder: t('처리 이유(꼭 적습니다)'), value: settleDrafts.get(draft) ?? '', on: { input: (ev) => settleDrafts.set(draft, ev.target.value) } })
      : null,
    settle
      ? h('div', { class: 'actions' }, ...['applied', 'deferred', 'ignored'].map((o) => button(OUTCOME()[o], () => settleReport(p.id, o), o === 'applied' ? 'btn primary' : 'btn', { 'data-outcome': o })))
      : null,
  );
}

/**
 * 실행 기록 한 줄. 재료 글은 기본으로 보내지 않으므로 넣은 것만 적는다(032 31.2절 6번). 유료로 밝힌 실행은 "유료 작업" 이다(31.2절 2번).
 * 사건마다 제조사가 보낸 글과 결제 안내를 이 화면에만 보인다(31.2절 1번, 3번).
 */
function transmissionLine(tr) {
  const marks = [tr.cost === 'paid' ? t('유료 작업') : null, tr.unconfirmed ? t('확정 안 된 변경 포함') : null, tr.kind === 'update' && tr.conditional === false ? t('확인 없는 갱신') : null, tr.includeMaterial ? t('재료 넣음') : null].filter(Boolean);
  const keyWords = (tr.keys ?? []).filter((k) => k.message !== undefined || k.vendorMessage);
  return h('div', { class: 'tr', 'data-transmission': tr.id },
    h('div', {}, t('{id} {v2}, 결과물 {artifact}: {v4}{v5}{v6}', { id: tr.id, v2: SEND_KIND()[tr.kind] ?? tr.kind, artifact: tr.artifact, v4: STATUS_TEXT()[tr.status] ?? tr.status, v5: tr.reason ? `(${tr.reason})` : '', v6: marks.length ? `. ${marks.join(', ')}` : '' })),
    h('ol', { class: 'events' }, tr.events.map((e) => h('li', {}, `${STATUS_TEXT()[e.status] ?? e.status}${e.reason ? `(${e.reason})` : ''}, ${when(e.at)}`, ...vendorWords(e)))),
    keyWords.length
      ? h('ul', { class: 'plain', 'data-key-words': '' }, keyWords.map((k) => h('li', {}, t('장면 {key} {result}', { key: k.key, result: k.result }), ...vendorWords({ vendorMessage: k.vendorMessage, vendorText: k.message }))))
      : null,
  );
}

/**
 * 사람의 보고 처리(032 21절). 이유가 비면 보내지 않는다. 코어도 거절한다. AI 의 settle_reports 와 같은 Links.settleReports 와
 * 같은 표(report_settlements)로 간다. 응답을 잃으면 같은 요청 id 로 한 번 더 보낸다.
 */
async function settleReport(report, outcome) {
  // 처리는 버튼을 누른 때의 작업에 남기고, 지울 초안도 그 작업의 것이다
  const doc = documentId;
  const draft = draftKey(doc, report);
  const reason = (settleDrafts.get(draft) ?? '').trim();
  if (!reason) {
    setStatus(t('처리 이유를 적어야 보냅니다'), true);
    linkView.querySelector(`[data-reason="${CSS.escape(report)}"]`)?.focus();
    return;
  }
  if (settleBusy || !doc) return;
  settleBusy = true;
  const payload = JSON.stringify({ requestId: newRequestId(), reports: [report], outcome, reason });
  const path = `/api/documents/${encodeURIComponent(doc)}/reports/settle`;
  let res = null;
  try {
    try {
      res = await api(path, { method: 'POST', body: payload });
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
      res = await api(path, { method: 'POST', body: payload });
    }
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    settleBusy = false;
  }
  if (res && !res.ok) setStatus(refusalText(res), true);
  else if (res) {
    settleDrafts.delete(draft);
    setStatus(t('보고 {report} 의 처리를 남겼습니다: {v2}', { report, v2: OUTCOME()[outcome] }));
  }
  if (doc === documentId) await loadLinkScreen();
}

/**
 * 사람이 고르는 연결 설정을 보낸다(032 32절). 코어가 그 인스턴스 record 의 chosen 을 바꾸는 revision 을 남기고, 그 알림으로 기본 화면을
 * 다시 읽는다. 거절되면 목록 상자가 고른 값을 그대로 보이지 않게 기본 화면을 다시 그린다.
 */
let personBusy = false;
async function sendPersonOption(instance, field, value) {
  const doc = documentId;
  const base = latestRev ?? currentBase();
  // 보내지 않은 고름은 목록 상자에 남기지 않는다. 다음 읽기에서 다시 그린다
  if (personBusy || !doc || !base) linkKeys.delete('main');
  if (personBusy || !doc) return;
  if (!base) {
    setStatus(t('화면을 다 그린 뒤 다시 고르세요'), true);
    return loadLinkScreen();
  }
  personBusy = true;
  let res = null;
  try {
    res = await api(`/api/documents/${encodeURIComponent(doc)}/link-option`, { method: 'POST', body: JSON.stringify({ requestId: newRequestId(), base, instance, field, value }) });
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    personBusy = false;
  }
  if (res && !res.ok) setStatus(refusalText(res), true);
  // 코어의 요약은 AI 에게 가는 영어 글이라 화면은 보낸 값으로 글을 만든다(999 4.2절)
  else if (res) setStatus(t('연결 설정을 바꿨습니다: {field} 를 {value} 로', { field, value: value ?? t('고르지 않음') }));
  if (!res || !res.ok) linkKeys.delete('main');
  if (doc === documentId) await loadLinkScreen();
}

// 보기 탭(032 21절). 옮기기 목록의 [보기] 로 다른 인스턴스를 오른쪽 칸에서 읽기만 한다. 개념 인스턴스는 그 플러그인 화면을 두 번째
// sandbox iframe 으로 띄우고 capabilities() 에 edit: false 를 준다. 외부 연결 인스턴스는 기본 화면을 처리 버튼 없이 보인다.
// 보기의 메시지는 따로 받는다. 보기의 그림은 사람이 주 화면에서 본 것이 아니므로 그린 기준과 표를 주 화면 것과 섞지 않는다.
let viewInstance = null; // { id, kind, title }
let viewFrameEl = null;
let viewFrameReady = false;
let viewSeq = 0;
// 보기 열기 요청의 차례. 닫기, 새 보기 선택, 작업 변경이 기다리는 열기를 무효로 만든다(Sol E 리뷰 F3).
// 보기의 link 다시 읽기(viewSeq)와 따로 둔다. 열린 보기의 다시 읽기가 사람이 고른 새 보기를 지우면 안 되기 때문이다.
let viewOpenSeq = 0;
let viewLinkState = null;
// [보기] 가 숨겨 둔 오른쪽 칸을 열었는지. 그랬으면 보기를 닫을 때 칸을 다시 숨긴다(rawdev 2026-12-07 "플러그인 보기 -> 닫기 -> 메모함/결과물
// 창이 남아 있음"). 보기를 여는 동안 사람이 다른 탭으로 옮겼으면 그 칸을 쓰는 것이라 그대로 둔다
let viewOpenedSide = false;

function postView(msg) {
  if (viewFrameReady && viewFrameEl?.contentWindow) viewFrameEl.contentWindow.postMessage({ aic: 1, ...msg }, '*');
}

async function openView(id) {
  if (!documentId) return;
  const doc = documentId;
  const mine = ++viewOpenSeq;
  let screen;
  try {
    screen = await api(`/api/documents/${encodeURIComponent(doc)}/screen?instance=${encodeURIComponent(id)}`);
  } catch (err) {
    if (mine === viewOpenSeq) setStatus(err.message, true);
    return;
  }
  if (mine !== viewOpenSeq || doc !== documentId) return;
  if (screen.ok === false) {
    setStatus(refusalText(screen), true);
    return;
  }
  // 다른 보기로 바꿀 때는 앞 보기가 칸을 열었는지를 이어 받는다
  const openedSide = sideClosed() || (viewInstance !== null && viewOpenedSide);
  closeView(false);
  viewOpenedSide = openedSide;
  // package 와 doc 은 보기 화면의 보기 상태(viewPaneScreen)의 열쇠다
  viewInstance = { id: screen.instance, kind: screen.kind, title: screen.title, package: screen.package, doc };
  tabView.hidden = false;
  viewHead.replaceChildren(
    h('span', { class: 'text' }, t('보기: {title}({instance}). 플러그인의 내용을 보기만 합니다. 수정하려면 메인 화면에서 작업 플러그인을 옮겨야 합니다.', { title: screen.title, instance: screen.instance })),
    button(t('닫기'), () => closeView(), 'btn', { 'data-close-view': '' }),
  );
  if (screen.kind === 'link') {
    viewBody.replaceChildren(h('p', { class: 'empty' }, t('불러오는 중')));
    loadViewLink();
  } else if (screen.blocked) {
    // 등록 사이트의 알림으로 막은 플러그인(036 18절)의 화면은 보기에서도 올리지 않는다
    viewBody.replaceChildren(blockedScreenView(advisoryState.list.find((a) => a.id === screen.package) ?? screen.blocked, answerAdvisory, Boolean(advisoryState.busy)));
  } else {
    // sandbox 를 주소보다 먼저 단다
    viewFrameEl = h('iframe', { title: t('{title} 보기', { title: screen.title }), sandbox: 'allow-scripts', src: screen.ui });
    viewBody.replaceChildren(viewFrameEl);
  }
  // [보기] 는 오른쪽 칸에 그리므로 숨겨 둔 칸을 연다
  setSideClosed(false);
  showTab('view');
  // 이 화면을 보았으니 화면 목록의 "AI 가 고침" 표시를 내린다
  renderInstances();
}

/** 보기를 닫는다. restoreSide 면(새 보기로 바꾸는 때가 아니면) 보기가 열었던 칸을 다시 숨긴다. */
function closeView(restoreSide = true) {
  const hideSide = restoreSide && viewOpenedSide && sideTab === 'view' && !sideClosed();
  viewOpenedSide = false;
  viewSeq += 1;
  viewOpenSeq += 1;
  viewInstance = null;
  viewFrameEl = null;
  viewFrameReady = false;
  viewShowOk = false;
  viewLinkState = null;
  linkKeys.delete('view');
  viewBody.replaceChildren();
  viewHead.replaceChildren();
  tabView.hidden = true;
  if (sideTab === 'view') showTab('memo');
  if (hideSide) setSideClosed(true);
}

/** 주 화면을 옮긴 뒤에도 남은 보기는 다시 읽는다. */
function refreshView() {
  if (viewInstance?.kind === 'link') loadViewLink();
  else postView({ event: 'change', rev: null });
}

async function loadViewLink() {
  if (!documentId || viewInstance?.kind !== 'link') return;
  const mine = ++viewSeq;
  const doc = documentId;
  const inst = viewInstance.id;
  let out;
  try {
    out = await api(`/api/documents/${encodeURIComponent(doc)}/link/${encodeURIComponent(inst)}`);
  } catch (err) {
    if (mine === viewSeq) setStatus(err.message, true);
    return;
  }
  if (mine !== viewSeq || doc !== documentId || viewInstance?.id !== inst) return;
  if (out.ok === false) {
    viewBody.replaceChildren(h('p', { class: 'empty' }, refusalText(out)));
    return;
  }
  viewLinkState = out;
  drawLink(viewBody, out, 'view');
}

/** 보기 화면의 부름. 읽기는 보는 인스턴스로 가고, 고치기는 거절한다. 그린 기준의 표는 붙이지 않는다. */
const VIEW_METHODS = {
  async readConcept(params) {
    const inst = viewInstance?.kind === 'link' ? null : viewInstance?.id;
    if (!inst) throw new Error(t('보기가 닫혔습니다'));
    const q = new URLSearchParams();
    if (typeof params?.target === 'string') q.set('scope', params.target);
    if (Array.isArray(params?.targets) && params.targets.every((x) => typeof x === 'string')) q.set('targets', params.targets.join(','));
    q.set('instance', inst);
    const out = await api(`/api/documents/${encodeURIComponent(documentId)}/concept?${q}`);
    if (out.ok === false) throw new Error(refusalText(out));
    return out;
  },
  readMemos: (params) => METHODS.readMemos(params),
  readChanges: (params) => METHODS.readChanges(params),
  readArtifacts: (params) => METHODS.readArtifacts(params),
  /** 보기도 링크를 읽는다. 보는 인스턴스의 record 에서 나가는 것이다. */
  readLinks(params) {
    const inst = viewInstance?.kind === 'link' ? null : viewInstance?.id;
    if (!inst) throw new Error(t('보기가 닫혔습니다'));
    return readScreenLinks(documentId, inst, params);
  },
  applyOperation() {
    throw new Error(t('읽기만 하는 보기입니다. 고치려면 이 인스턴스로 옮깁니다'));
  },
  /** 보기도 작업의 파일을 읽는다(그림과 카드). 더하기는 고치는 화면에서만 한다. */
  readFile: (params) => METHODS.readFile(params),
  pickFile() {
    throw new Error(t('읽기만 하는 보기입니다. 파일을 더하려면 이 인스턴스로 옮깁니다'));
  },
  addFile() {
    throw new Error(t('읽기만 하는 보기입니다. 파일을 더하려면 이 인스턴스로 옮깁니다'));
  },
  /** 보기도 내려받는다. 보는 인스턴스의 record 가 가리키는 파일만이다. */
  downloadFile(params) {
    const inst = viewInstance?.kind === 'link' ? null : viewInstance?.id;
    if (!inst) throw new Error(t('보기가 닫혔습니다'));
    return downloadWorkFile(documentId, inst, params);
  },
  /** 보기도 외부 연결의 상태는 읽는다(032 44.3절 2번). 연결과 설정 고르기는 고치는 화면에서만 한다. */
  externalState(params) {
    const inst = viewInstance?.kind === 'link' ? null : viewInstance?.id;
    if (!inst) throw new Error(t('보기가 닫혔습니다'));
    return externalStateFor(documentId, inst, params);
  },
  connectExternal() {
    throw new Error(t('읽기만 하는 보기입니다. 연결하려면 이 인스턴스로 옮깁니다'));
  },
  chooseExternalOption() {
    throw new Error(t('읽기만 하는 보기입니다. 연결하려면 이 인스턴스로 옮깁니다'));
  },
  disconnectExternal() {
    throw new Error(t('읽기만 하는 보기입니다. 로그아웃하려면 이 인스턴스로 옮깁니다'));
  },
  /** 보기는 중개기를 부르지 않는다(relay.md 5절 2번). 주 화면에서 부른다. */
  relayCall() {
    throw new Error(t('읽기만 하는 보기입니다. 중개기를 부르려면 이 인스턴스로 옮깁니다'));
  },
  openDiscussion() {
    throw new Error(t('읽기만 하는 보기입니다. 토론을 시작하려면 이 인스턴스로 옮깁니다'));
  },
  async capabilities() {
    const inst = viewInstance?.kind === 'link' ? null : viewInstance?.id;
    // 파일 한도는 코어가 그 인스턴스에 주는 것이다. 읽지 못하면(옛 코어) 싣지 않는다
    const caps = inst && documentId ? await api(`/api/capabilities?${new URLSearchParams({ document: documentId, instance: inst })}`).catch(() => null) : null;
    // external.connect 와 disconnect 가 false 인 것은 이 보기에서 externalState 만 된다는 표시다(032 44.3절, 46.5절 1번). relay 가 false 면 중개기를 부르지 않는다.
    // 보기 상태는 작업을 바꾸지 않으므로 보기에서도 읽고 쓴다(viewState)
    return { edit: false, selection: false, language: lang, ...(caps?.files ? { files: { maxBytes: caps.files.maxBytes, largeBytes: caps.files.largeBytes, download: true } } : {}), external: { connect: false, disconnect: false }, relay: false, viewState: true, links: true };
  },
  /** 보기도 보기 상태를 읽고 쓴다. 보는 인스턴스의 것이라, 주 화면이 같은 인스턴스를 열면 같은 것을 읽는다. 보기가 닫혔으면 던진다. */
  readViewState() {
    return readViewStateOf(viewPaneScreen());
  },
  saveViewState(params) {
    return saveViewStateOf(viewPaneScreen(), params);
  },
};

window.addEventListener('message', async (e) => {
  if (!viewFrameEl || e.source !== viewFrameEl.contentWindow) return;
  const d = e.data;
  if (typeof d !== 'object' || d === null || d.aic !== 1) return;
  if (d.event === 'ready') {
    viewFrameReady = true;
    viewShowOk = readySupportsShow(d);
    postView({ event: 'change', rev: null });
    // 띠의 [보기] 로 연 화면이면 AI 가 보인 곳을 넘긴다
    resendShow('view');
    return;
  }
  // 보기의 화면이 AI 가 보인 것을 스스로 지웠다
  if (d.event === 'show-clear') {
    if (typeof d.id === 'string') closeAiShow(d.id, 'view');
    return;
  }
  // 보기의 그린 기준 알림은 받지 않는다. 옮기기의 확인은 주 화면이 그린 것까지다
  if (d.event === 'rendered') return;
  if (typeof d.id !== 'number' || typeof d.method !== 'string' || !Object.prototype.hasOwnProperty.call(VIEW_METHODS, d.method)) return;
  const asked = viewFrameEl;
  let reply;
  try {
    reply = { id: d.id, result: await VIEW_METHODS[d.method](d.params) };
  } catch (err) {
    reply = { id: d.id, error: err.message };
  }
  if (viewFrameEl === asked) postView(reply);
});

// 외부 결과 메모(032 8절). 메모함에서 도구 이름, 링크, 메모 글, 그림(붙여 넣기나 파일 고르기)으로 만든다. 2MB 와 형식은 코어가
// 다시 보지만 화면에서도 먼저 알린다. 그림은 키를 머리글로 보내 받아 blob: 주소로 보인다. img 주소에 키를 넣지 않는다.
const MEMO_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MEMO_IMAGE_MAX = 2 * 1024 * 1024;
let extEdit = null; // { tool, link, text, image: { mediaType, data, size, url } | null, base }
const imageUrls = new Map(); // digest -> Promise<blob: 주소 | null>
const imageDialog = document.getElementById('imageDialog');
const imageDialogImg = document.getElementById('imageDialogImg');

/** 내용의 첫 바이트로 본 형식. 코어의 sniffImage 와 같다. */
function sniffImage(b) {
  const at = (i, ...want) => want.every((x, k) => b[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (at(4, 0x37, 0x61) || at(4, 0x39, 0x61))) return 'image/gif';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function imageUrl(digest) {
  if (!imageUrls.has(digest)) {
    const doc = documentId;
    const p = fetch(`/api/documents/${encodeURIComponent(doc)}/blobs/${encodeURIComponent(digest)}`, { headers: { authorization: `Bearer ${key}` } })
      .then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : null))
      .catch(() => null)
      .then((u) => {
        // 받지 못했으면 다음에 그릴 때 다시 받는다
        if (!u && imageUrls.get(digest) === p) imageUrls.delete(digest);
        return u;
      });
    imageUrls.set(digest, p);
  }
  return imageUrls.get(digest);
}

function forgetImages() {
  for (const p of imageUrls.values()) p.then((u) => { if (u) URL.revokeObjectURL(u); });
  imageUrls.clear();
}

function externalView(ext) {
  let thumb = null;
  if (ext.image) {
    const img = h('img', { alt: t('{tool} 의 그림', { tool: ext.tool }) });
    thumb = h('button', { type: 'button', class: 'thumb', 'data-digest': ext.image.digest, 'aria-label': t('그림 크게 보기'), on: { click: () => showImage(img.getAttribute('src')) } }, img);
    imageUrl(ext.image.digest).then((u) => {
      if (u) img.setAttribute('src', u);
      else thumb.replaceChildren(h('span', { class: 'meta' }, t('그림을 불러오지 못했습니다')));
    });
  }
  return h('div', { class: 'ext' },
    h('div', { class: 'ext-head' }, t('외부 결과: {tool}', { tool: ext.tool })),
    h('div', { class: 'meta' }, t('대응, 갱신, 보고 없음')),
    ext.link ? h('div', { class: 'ext-link' }, webLink(ext.link)) : null,
    thumb,
    ext.note ? h('div', { class: 'memo-note' }, ext.note) : null,
  );
}

function showImage(src) {
  if (!src) return;
  imageDialogImg.setAttribute('src', src);
  imageDialog.hidden = false;
  document.getElementById('imageDialogClose').focus();
}

function hideImage() {
  imageDialog.hidden = true;
  imageDialogImg.removeAttribute('src');
}
document.getElementById('imageDialogClose').addEventListener('click', hideImage);
closeOnBackdrop(imageDialog, hideImage);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !imageDialog.hidden) hideImage();
});

document.getElementById('newExternal').addEventListener('click', () => {
  if (extEdit) return;
  extEdit = { tool: '', link: '', text: '', image: null, base: currentBase() };
  showTab('memo');
  renderSide();
});

function externalForm(e) {
  const fileInput = h('input', { type: 'file', accept: MEMO_IMAGE_TYPES.join(','), hidden: true, 'aria-label': t('그림 파일'), 'data-image-file': '' });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) takeImage(e, f);
    fileInput.value = '';
  });
  const preview = e.image
    ? h('div', { 'data-image-preview': '' },
        h('img', { src: e.image.url, alt: t('붙일 그림') }),
        h('div', { class: 'meta' }, `${e.image.mediaType}, ${Math.ceil(e.image.size / 1024)}KB`),
        button(t('그림 빼기'), () => { dropImage(e); renderSide(); }))
    : null;
  const form = h('div', { class: 'memo-item ext-form', 'data-external-form': '' },
    h('div', { class: 'ext-head' }, t('외부 결과 메모')),
    h('p', { class: 'hint' }, t('플러그인이 없는 바깥 도구의 결과를 남깁니다. 대응, 갱신, 보고는 없습니다.')),
    h('label', {}, t('도구 이름'), h('input', { type: 'text', name: 'tool', value: e.tool, on: { input: (ev) => { e.tool = ev.target.value; } } })),
    h('label', {}, t('링크(선택)'), h('input', { type: 'url', name: 'link', placeholder: 'https://', value: e.link, on: { input: (ev) => { e.link = ev.target.value; } } })),
    h('label', {}, t('메모 글(선택)'), h('textarea', { name: 'text', value: e.text, on: { input: (ev) => { e.text = ev.target.value; } } })),
    h('div', { class: 'drop', tabindex: '0', 'aria-label': t('그림을 붙여 넣는 곳') },
      t('그림을 이 칸에 붙여 넣거나 '), button(t('파일 고르기'), () => fileInput.click()), t('. png, jpeg, webp, gif 를 2MB 까지 붙입니다.'), fileInput, preview),
    h('div', { class: 'actions' }, button(t('저장'), () => saveExternal(e), 'btn primary'), button(t('취소'), cancelExternal)),
  );
  // 그림을 붙여 넣으면 그림으로 받는다. 글은 그대로 칸에 붙는다
  form.addEventListener('paste', (ev) => {
    const items = [...(ev.clipboardData?.items ?? [])];
    const file = ev.clipboardData?.files?.[0] ?? items.find((i) => i.kind === 'file')?.getAsFile();
    if (!file) return;
    ev.preventDefault();
    takeImage(e, file);
  });
  return form;
}

/** 크기와 형식을 먼저 본다. 형식은 파일 이름이나 브라우저가 붙인 형식이 아니라 내용의 첫 바이트로 정한다. */
async function takeImage(e, file) {
  if (file.size > MEMO_IMAGE_MAX) {
    setStatus(t('그림은 2MB 까지 붙일 수 있습니다'), true);
    return;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImage(bytes);
  if (!type) {
    setStatus(t('그림은 png, jpeg, webp, gif 만 붙일 수 있습니다. SVG 와 HTML 은 받지 않습니다'), true);
    return;
  }
  if (extEdit !== e) return;
  dropImage(e);
  e.image = { mediaType: type, data: toBase64(bytes), size: bytes.length, url: URL.createObjectURL(new Blob([bytes], { type })) };
  setStatus(t('그림을 붙였습니다({type}, {v2}KB). 저장하면 메모가 됩니다', { type, v2: Math.ceil(bytes.length / 1024) }));
  renderSide();
}

function dropImage(e) {
  if (e.image?.url) URL.revokeObjectURL(e.image.url);
  e.image = null;
}

async function saveExternal(e) {
  const tool = e.tool.trim();
  if (!tool) {
    setStatus(t('도구 이름을 적습니다'), true);
    return;
  }
  const link = e.link.trim();
  if (link && !isWebLink(link)) {
    setStatus(t('링크는 http 나 https 주소만 받습니다'), true);
    return;
  }
  const external = { tool, ...(link ? { link } : {}), ...(e.image ? { image: { mediaType: e.image.mediaType, data: e.image.data } } : {}) };
  const res = await sendCore([{ op: 'core.memo.add', input: { text: e.text, external } }], e.base);
  if (res?.ok) {
    dropImage(e);
    extEdit = null;
    refreshMemos();
  } else if (res) failedEdit(e, res);
}

function cancelExternal() {
  if (extEdit) dropImage(extEdit);
  extEdit = null;
  renderSide();
}

// 플러그인 창(036 8절, 14.4절). 설치된 것과 열리지 않는 작업을 보이고, 등록 사이트에서 찾아 사람이 [설치] 를 누르면 코어가 설치한 뒤
// 다시 켜진다. 다른 컴퓨터의 구성과 다르면 [맞추기] 를 둔다. 사이트에서 온 글은 다른 사람이 쓴 것이라 글자로만 그린다.
const pluginDialog = document.getElementById('pluginDialog');
const pluginBody = document.getElementById('pluginBody');
// manual 은 [설명서] 로 연 플러그인의 설명서와 예제다(037 5.3절). { package, title, data, sample: { id, title, text } | null }
// intro 는 [소개] 로 연 플러그인이다. { package, publisher } 이고 publisher 는 introView 의 설명과 같다.
let pluginState = { overview: null, results: null, query: '', pending: null, manual: null, intro: null, busy: '', error: '' };

// ---- 설명서 Markdown(037 5.3절) ----
// 플러그인이 쓴 설명서를 글자, 제목, 목록, 표, 코드로만 그린다. HTML 로 풀지 않고(모든 글은 글 노드다), 바깥 주소의 그림과 링크는
// 불러오거나 열지 않고 글로 적는다. 다른 사람이 만든 플러그인의 글이기 때문이다.

const MD_INLINE = /`([^`]+)`|\*\*([^*\n]+)\*\*|!\[([^\]]*)\]\([^)]*\)|\[([^\]]+)\]\(([^)]*)\)/g;

/** 한 줄 안의 코드, 굵은 글, 그림, 링크. 그림은 [그림: 설명] 글로, 링크는 "글 (주소)" 글로 적는다. */
function mdInline(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(MD_INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(h('code', null, m[1]));
    else if (m[2] !== undefined) out.push(h('strong', null, m[2]));
    else if (m[0].startsWith('!')) out.push(t('[그림: {v1}]', { v1: m[3] || t('설명 없음') }));
    else out.push(m[5] && !m[5].startsWith('#') ? `${m[4]} (${m[5]})` : m[4]);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const MD_TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const mdCells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

/**
 * 설명서 첫 줄의 큰 제목(# ...)을 뺀다. 설명서 창이 "<플러그인> 설명서" 를 이미 제목으로 보이므로, 시작 틀처럼 첫 줄이 제목인
 * 설명서는 제목이 두 번 나온다(스토리 세션 보고, 2026-11-18). 앞의 빈 줄은 건너뛰고, 첫 글 줄이 큰 제목일 때만 뺀다.
 */
function withoutLeadingTitle(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const first = lines.findIndex((l) => l.trim() !== '');
  if (first < 0 || !/^#\s+\S/.test(lines[first])) return lines.join('\n');
  return lines.slice(first + 1).join('\n');
}

/** 설명서 Markdown 을 노드 목록으로. 모르는 모양은 보통 글이다. */
function markdownView(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  const flush = () => {
    if (para.length) out.push(h('p', null, mdInline(para.join(' '))));
    para = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flush();
      const code = [];
      for (i += 1; i < lines.length && !lines[i].trimStart().startsWith(fence[1]); i += 1) code.push(lines[i]);
      out.push(h('pre', { class: 'md-code' }, h('code', null, code.join('\n'))));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      out.push(h(`h${Math.min(heading[1].length + 2, 6)}`, null, mdInline(heading[2])));
      continue;
    }
    if (line.trimStart().startsWith('|') && MD_TABLE_RULE.test(lines[i + 1] ?? '')) {
      flush();
      const head = mdCells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].trimStart().startsWith('|'); i += 1) rows.push(mdCells(lines[i]));
      i -= 1;
      out.push(
        h(
          'table',
          { class: 'md-table' },
          h('thead', null, h('tr', null, head.map((c) => h('th', null, mdInline(c))))),
          h('tbody', null, rows.map((r) => h('tr', null, head.map((_, k) => h('td', null, mdInline(r[k] ?? '')))))),
        ),
      );
      continue;
    }
    const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = /\d/.test(item[1]);
      const items = [];
      for (; i < lines.length; i += 1) {
        const m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (!m || /\d/.test(m[1]) !== ordered) break;
        items.push(h('li', null, mdInline(m[2])));
      }
      i -= 1;
      out.push(h(ordered ? 'ol' : 'ul', null, items));
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push(h('hr', null));
      continue;
    }
    if (line.trim() === '') {
      flush();
      continue;
    }
    para.push(line.replace(/^\s*>\s?/, '').trim());
  }
  flush();
  return out;
}
// ---- 설명서 Markdown 끝 ----

/** [설명서]: 설명서와 예제 목록을 읽어 창에 보인다. */
async function openManual(p) {
  pluginState.busy = t('설명서를 읽는 중입니다');
  renderPlugins();
  try {
    const data = await api(`/api/plugins/${encodeURIComponent(p.package)}/manual`);
    if (data.ok === false) throw new Error(refusalText(data));
    pluginState.manual = { package: p.package, title: p.title, data, sample: null };
    pluginState.error = '';
  } catch (e) {
    pluginState.error = t('설명서를 읽지 못했습니다: {message}', { message: e.message });
  }
  pluginState.busy = '';
  renderPlugins();
}

/** 예제 하나를 AI 와 같은 차례의 글(사람의 말, AI 가 한 일, 화면 변화)로 읽는다. */
async function openSample(id) {
  const m = pluginState.manual;
  pluginState.busy = t('예제를 읽는 중입니다');
  renderPlugins();
  try {
    const r = await api(`/api/plugins/${encodeURIComponent(m.package)}/manual?sample=${encodeURIComponent(id)}`);
    if (r.ok === false) throw new Error(refusalText(r));
    m.sample = { id, title: r.sample.title, about: r.sample.about, text: r.text };
    pluginState.error = '';
  } catch (e) {
    pluginState.error = t('예제를 읽지 못했습니다: {message}', { message: e.message });
  }
  pluginState.busy = '';
  renderPlugins();
}

function manualView() {
  const { title, data, sample } = pluginState.manual;
  const locked = Boolean(pluginState.busy);
  const back = () => {
    if (sample) pluginState.manual.sample = null;
    else pluginState.manual = null;
    renderPlugins();
  };
  if (sample) {
    return [
      h('h2', null, t('{title} 예제: {title2}', { title, title2: sample.title })),
      h('p', { class: 'pl-meta' }, sample.about),
      h('pre', { class: 'md-sample' }, sample.text),
      h('div', { class: 'actions' }, button(t('돌아가기'), back, 'btn', { disabled: locked })),
    ];
  }
  const parts = [h('h2', null, t('{title} 설명서', { title })), h('p', { class: 'pl-meta' }, t('{package} {version}. 플러그인 제작자가 쓴 글입니다.', { package: data.package, version: data.version }))];
  if (data.manual !== null) parts.push(h('div', { class: 'md' }, markdownView(withoutLeadingTitle(data.manual))));
  else parts.push(h('p', null, data.problem ? t('설명서를 읽지 못했습니다: {problem}', { problem: data.problem }) : t('이 플러그인에는 설명서가 없습니다.')));
  if (data.samples.length) {
    parts.push(h('h2', null, t('예제')));
    for (const s of data.samples) {
      const note = s.problem ? t('읽지 못함: {problem}', { problem: s.problem }) : s.missing?.length ? t('이 예제는 {v1} 도 씁니다(설치되지 않음).', { v1: s.missing.join(', ') }) : '';
      parts.push(
        h(
          'div',
          { class: 'pl-row' },
          h('strong', null, s.title),
          h('div', null, s.about),
          note ? h('div', { class: 'pl-meta' }, note) : null,
          s.problem ? null : button(t('예제 읽기'), () => openSample(s.id), 'btn', { disabled: locked }),
        ),
      );
    }
  }
  parts.push(h('div', { class: 'actions' }, button(t('돌아가기'), back, 'btn', { disabled: locked })));
  return parts;
}

const ORIGIN_TEXT = () => ({ bundled: t('함께 든 것'), installed: t('설치함') });
const firstSentence = (s) => (s ? s.split(/(?<=[.!?。])\s/)[0] : '');
// pkg 를 주면(이 컴퓨터에 있는 플러그인의 소개) AI 쪽 MCP 서버(requires.external[].ai, rawdev 2026-12-08)를 대화창에 등록하는 명령을 글로 덧붙인다.
// 사람이 터미널에서 돌린다. 화면은 명령을 돌리지 않는다
const requiresText = (r, pkg) => {
  const os = !r || r.os === 'any' ? t('운영체제 가리지 않음') : t('운영체제 {v1}', { v1: r.os.join(', ') });
  const tools = r?.external ?? [];
  const ext = tools.length
    ? t(', 바깥 도구 {v1}', {
        v1: tools
          .map((x) => `${x.name}${x.install ? t('(설치)') : ''}${x.account === 'paid' ? t('(유료 회원)') : x.account === 'free' ? t('(회원 가입)') : ''}${x.ai ? t('(AI 의 MCP 서버 {v1})', { v1: x.ai.server }) : ''}`)
          .join(', '),
      })
    : '';
  const ai = pkg && tools.some((x) => x.ai) ? t(', 대화창에 등록하는 명령: {v1}', { v1: `aic plugin mcp ${pkg}` }) : '';
  // 가장 낮은 AIC 버전(requires.aic, rawdev 2026-12-15). 적었을 때만 붙인다
  const aic = typeof r?.aic === 'string' ? t(', AIC {v1} 이상', { v1: r.aic }) : '';
  return os + ext + aic + ai;
};

// ---- 플러그인 소개(만든 곳과 소개 글) ----
// [소개] 로 여는 플러그인 하나의 소개(rawdev 2026-11-25 "플러그인 제작자 정보와 소개 표시 기능도 추가해"). 만든 곳(maker)은 코어가
// 정한다. 이름, 소개, 예, 라이선스, 제작자의 소개와 링크는 다른 사람이 쓴 글이라 글 노드로만 그린다. 주소는 링크로 만들지 않고 글로만
// 보인다(rawdev 2026-11-25 "링크는 클릭가능하게 하지마"). 알림으로 막은 플러그인은 만든 곳과 알림만 보이고 올린 사람의 글은 보이지 않는다.
// 등록 사이트의 그 플러그인 쪽은 누르면 새 탭으로 열리는 링크다(rawdev 2026-12-03). 주소는 코어가 만든 곳으로 정한 page 다(manager.ts 의
// pluginPageUrl). 사이트에서 받아 설치한 것과 공식인 것에만 있고, 만든 곳을 확인할 수 없는 것과 알림으로 막은 것에는 없다.

/** 목록의 meta 줄에 붙이는 짧은 만든 곳. */
function makerLabel(m) {
  if (m?.kind === 'official') return t('공식');
  if (m?.kind === 'account') return t('{account} 올림', { account: m.account });
  return t('확인 안 됨');
}

/** 소개 화면의 만든 곳 한 줄. */
function makerText(m) {
  if (m?.kind === 'official') return t('AIC 공식 플러그인');
  if (m?.kind === 'account') return t('등록 사이트 계정 {account} 이 올림 ({registry})', { account: m.account, registry: m.registry });
  return t('만든 곳을 확인할 수 없음 (id 의 앞부분: {account})', { account: m?.account ?? '' });
}

/** [소개] 의 등록 사이트 링크. 코어가 준 page 가 http(s) 주소일 때만 만든다. 이 화면의 주소가 사이트에 가지 않게 noreferrer 를 단다. */
function sitePageLink(p) {
  const page = typeof p.page === 'string' && /^https?:\/\//i.test(p.page) ? p.page : null;
  if (!page) return null;
  return h('p', { class: 'pl-site' }, h('a', { href: page, target: '_blank', rel: 'noopener noreferrer', 'data-plugin-page': p.package }, t('등록 사이트에서 이 플러그인 보기')));
}

/** 목록에 보이는 소개의 첫 문장. 80자를 넘으면 자른다. 전체는 [소개] 에 있다. */
const ABOUT_LINE_MAX = 80;
function aboutLine(about) {
  const first = firstSentence(String(about ?? '').replace(/\s+/g, ' ').trim());
  const chars = [...first];
  return chars.length > ABOUT_LINE_MAX ? `${chars.slice(0, ABOUT_LINE_MAX).join('').trimEnd()}…` : first;
}

/** 소개 글을 빈 줄로 나눈 문단. 문단 안의 줄바꿈은 그대로 두고 화면이 pre-wrap 으로 보인다. */
const aboutParagraphs = (about) =>
  String(about ?? '')
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * [소개] 화면. p 는 /api/plugins 의 줄, a 는 그 플러그인의 알림(없으면 undefined), intro 는 { publisher } 이다. publisher 가
 * undefined 면 등록 사이트에서 읽는 중이고, null 이면 보일 것이 없다.
 */
function introView(p, a, intro, back, locked) {
  const blocked = Boolean(p.blocked || a?.blocked);
  const kind = p.maker?.kind;
  const parts = [h('h2', { class: 'pl-intro-title' }, kindIcon(p), h('span', null, p.title)), h('p', { class: 'pl-meta' }, `${p.package} ${p.version}`), h('p', null, makerText(p.maker))];
  // 사이트에서 받아 설치한 것과 공식인 것만 사이트의 그 플러그인 쪽으로 가는 링크를 단다. 알림으로 막은 것은 달지 않는다
  const site = !blocked && (kind === 'account' || kind === 'official') ? sitePageLink(p) : null;
  if (site) parts.push(site);
  const pub = intro?.publisher;
  if (kind === 'account' && !blocked) {
    if (pub === undefined) parts.push(h('p', { class: 'pl-meta', role: 'status' }, t('제작자의 소개를 등록 사이트에서 읽는 중입니다')));
    else if (pub) {
      if (pub.bio) parts.push(h('p', { class: 'pl-bio' }, t('제작자의 소개: '), pub.bio));
      // 주소는 글로만 보인다. 누르면 열리는 링크로 만들지 않는다
      if (pub.link) parts.push(h('p', { class: 'pl-bio' }, t('제작자의 링크: '), h('span', { class: 'pl-link' }, pub.link)));
    }
  }
  parts.push(h('p', { class: 'pl-meta' }, p.license ? [t('라이선스: '), p.license] : t('라이선스를 적지 않았습니다')));
  if (blocked) {
    parts.push(
      h('p', { class: 'pl-notice pl-danger' }, a ? advisoryStateText(a) : t('등록 사이트의 알림으로 막은 플러그인입니다.')),
      h('p', null, t('등록 사이트의 알림으로 막은 플러그인이라 올린 사람이 쓴 소개와 예를 보이지 않습니다.')),
    );
  } else {
    if (kind !== 'official') parts.push(h('p', { class: 'pl-meta' }, t('아래 소개와 예는 플러그인을 올린 사람이 쓴 글입니다. AIC 가 확인한 내용이 아닙니다.')));
    const paras = aboutParagraphs(p.about);
    if (paras.length) parts.push(h('div', { class: 'pl-about' }, paras.map((x) => h('p', null, x))));
    else parts.push(h('p', null, t('소개 글이 없습니다.')));
    if (p.examples?.length) {
      parts.push(
        h('h3', null, t('이렇게 말해 보세요')),
        h(
          'ul',
          { class: 'pl-examples' },
          p.examples.map((e) => h('li', null, h('div', null, e.ask), h('div', { class: 'pl-meta' }, e.does))),
        ),
      );
    }
    parts.push(h('p', { class: 'pl-meta' }, t('필요한 것: {v1}', { v1: requiresText(p.requires, p.package) }), p.osNote ? t(', 이 컴퓨터의 운영체제에서는 돌지 않음') : ''));
  }
  parts.push(h('div', { class: 'actions' }, button(t('돌아가기'), back, 'btn', { disabled: locked })));
  return parts;
}
// ---- 플러그인 소개: 그리는 함수 끝 ----

let introSeq = 0;

/**
 * [소개]: 같은 창에 소개를 바로 보이고, 등록 사이트에서 받아 설치한 플러그인이면 올린 계정이 사이트에 쓴 소개를 코어를 거쳐 따로
 * 읽는다. 기다리지 않고 먼저 그린다. 읽지 못하면 계정 줄만 남는다.
 */
async function openIntro(p) {
  const seq = ++introSeq;
  const a = pluginState.overview?.advisories?.find((x) => x.id === p.package);
  const ask = p.maker?.kind === 'account' && !p.blocked && !a?.blocked;
  pluginState.intro = { package: p.package, publisher: ask ? undefined : null };
  renderPlugins();
  if (!ask) return;
  let publisher = null;
  try {
    // 코어가 등록 사이트에 묻는다. 다른 작업을 기다리는 표시에서 뺀다
    const r = await api(`/api/plugins/publisher?id=${encodeURIComponent(p.package)}`, { waitNote: false });
    publisher = r?.ok === false ? null : (r?.publisher ?? null);
  } catch {
    publisher = null;
  }
  if (seq !== introSeq || pluginState.intro?.package !== p.package) return;
  pluginState.intro.publisher = publisher;
  renderPlugins();
}

async function openPlugins() {
  pluginDialog.hidden = false;
  pluginState = { ...pluginState, pending: null, manual: null, intro: null, error: '' };
  await loadPluginOverview();
}

async function loadPluginOverview() {
  try {
    const o = await api('/api/plugins');
    if (o.ok === false || o.error) throw new Error(refusalText(o));
    pluginState.overview = o;
    pluginState.error = '';
  } catch (e) {
    pluginState.error = e.message;
  }
  renderPlugins();
}

function closePlugins() {
  if (pluginState.busy) return;
  pluginDialog.hidden = true;
}

async function searchPlugins(q) {
  pluginState.query = q;
  pluginState.busy = t('찾는 중입니다');
  renderPlugins();
  try {
    // 등록 사이트에서 찾는다. 창에 "찾는 중입니다" 가 보이므로 다른 작업을 기다리는 표시에서 뺀다
    const r = await api(`/api/plugins/search?q=${encodeURIComponent(q)}`, { waitNote: false });
    if (r.ok === false) throw new Error(refusalText(r));
    pluginState.results = r;
    pluginState.error = '';
  } catch (e) {
    pluginState.results = null;
    pluginState.error = t('등록 사이트에서 찾지 못했습니다: {message}', { message: e.message });
  }
  pluginState.busy = '';
  renderPlugins();
}

/** 할 일을 먼저 받아 보이고(아직 설치하지 않음), 사람이 확인하면 한다. */
async function askPlugin(kind, target) {
  pluginState.busy = t('할 일을 정하는 중입니다');
  renderPlugins();
  const path = kind === 'sync' ? '/api/plugins/sync' : '/api/plugins/install';
  const body = kind === 'sync' ? { state: target } : { id: target };
  try {
    const plan = await api(path, { method: 'POST', body: JSON.stringify(body) });
    if (plan.ok === false) throw new Error(refusalText(plan));
    pluginState.pending = { kind, target, plan, path, body };
    pluginState.error = '';
  } catch (e) {
    pluginState.error = e.message;
  }
  pluginState.busy = '';
  renderPlugins();
}

async function confirmPlugin() {
  const p = pluginState.pending;
  pluginState.busy = p.kind === 'sync' ? t('맞추는 중입니다') : t('설치하는 중입니다');
  renderPlugins();
  try {
    const r = await api(p.path, { method: 'POST', body: JSON.stringify({ ...p.body, confirm: true }) });
    if (r.ok === false) throw new Error(refusalText(r));
    pluginState.pending = null;
    if (r.restart) return waitRestart();
    pluginState.busy = '';
    pluginState.error = r.installed?.length ? t('설치했습니다. 코어를 다시 켜야 새 플러그인이 올라옵니다.') : '';
    await loadPluginOverview();
  } catch (e) {
    pluginState.busy = '';
    pluginState.error = e.message;
    renderPlugins();
  }
}

/** 코어가 다시 켜질 때까지 기다린 뒤 화면을 다시 읽어 새 플러그인 목록을 받는다. */
async function waitRestart() {
  pluginState.busy = t('코어를 다시 켜는 중입니다. AI 대화창이 응답하지 않으면 대화창에서 MCP 서버 aic 를 다시 연결합니다.');
  renderPlugins();
  await new Promise((r) => setTimeout(r, 1500));
  for (let i = 0; i < 60; i += 1) {
    try {
      await api('/api/plugins');
      location.reload();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  pluginState.busy = '';
  pluginState.error = t('코어가 다시 켜지지 않았습니다. 코어를 켠 창의 기록을 봅니다.');
  renderPlugins();
}

function planView(plan) {
  if (plan.problems.length) return h('div', null, h('p', null, t('하지 않습니다.')), h('ul', { class: 'pl-plan' }, plan.problems.map((x) => h('li', null, x))));
  const lines = [
    ...plan.items.map((i) => `${i.from ? t('바꿈 {id} {from} → {version}', { id: i.id, from: i.from, version: i.to.version }) : t('설치 {id} {version}', { id: i.id, version: i.to.version })}${i.direct ? '' : t(' (의존)')}`),
    ...plan.warnings.map((w) => t('주의: {w}', { w })),
    ...plan.notes,
  ];
  return h('ul', { class: 'pl-plan' }, lines.map((x) => h('li', null, x)));
}

// ---- 설치 전 확인 안내(registry.md 6절, rawdev 2026-12-02 "플러그인 설치할때 사용자에게 정밀하게 확인하라는 안내는 필요하겠다") ----
// 공식 플러그인(aic.)이 아닌 것을 새로 들일 때 [설치하기] 위에 보인다. 의존으로 들어오는 것도 넣는다. 막지는 않는다. 플러그인 혼자서는 밖으로
// 보내지 못하고, 브라우저 확장 같은 다른 도구를 들이려면 사람의 동의가 또 필요하기 때문이다. 만든 곳(maker)은 코어가 계획의 항목마다 정한다.
// aic 명령도 같은 내용을 영어로 보인다(packages/cli/src/plugins.ts 의 installNoticeLines).

/** 만든 곳 한 줄. aic. 으로 시작해도 사이트에서 받지 않았으면 AIC 가 만들었는지 확인할 수 없다. */
function installMakerText(i) {
  if (i.maker?.kind === 'account') return t('{id}: AIC 가 아니라 등록 사이트 계정 {account} 이 만든 플러그인입니다.', { id: i.id, account: i.maker.account });
  if (i.id.startsWith('aic.')) return t('{id}: 등록 사이트에서 받지 않아 AIC 가 만들었는지 확인할 수 없습니다.', { id: i.id });
  return t('{id}: AIC 가 아니라 확인되지 않은 사람이 만든 플러그인입니다.', { id: i.id });
}

/** 검토 명령 한 줄과 [복사]. 명령은 고칠 수 없는 칸에 보인다. 버전을 붙여 계획이 고른 그 버전을 받게 한다. */
function inspectCommand(i) {
  const text = `aic plugin inspect ${i.id}@${i.to.version}`;
  const label = t('{id} 검토 명령', { id: i.id });
  const field = h('input', { type: 'text', class: 'guide-cmd', readonly: true, value: text, 'aria-label': label, 'data-install-inspect': i.id });
  return [field, copyRow(text, field, label)];
}

/** 계획에 공식이 아닌 플러그인이 새로 들어오면 안내 칸, 아니면 null. 이미 설치된 것을 바꾸는 항목(from)은 넣지 않는다. */
function installNoticeView(plan) {
  const list = plan.items.filter((i) => !i.from && i.maker?.kind !== 'official');
  if (!list.length) return null;
  return h(
    'section',
    { class: 'pl-notice pl-check', 'data-install-notice': '' },
    h('h3', null, t('설치하기 전에 확인해 주세요')),
    list.map((i) => h('p', { 'data-install-maker': i.id }, installMakerText(i))),
    h('p', null, t('플러그인의 코드는 인터넷에 닿지 못하지만, 플러그인이 AI 에게 주는 글은 AI 에게 무엇을 하라고 할 수 있습니다.')),
    h('p', null, t('설치하기 전에 아래 명령을 AI 에게 주어 플러그인을 받아 검토해 달라고 하세요. 무엇을 볼지는 aic plugin guide 의 10절에 있습니다.')),
    list.map(inspectCommand),
    h('p', null, t('플러그인이나 함께 온 글이 브라우저 확장이나 다른 프로그램을 설치하라고 하거나, AI 에게 파일을 보내거나 주소를 열거나 다른 도구를 쓰라고 하면 설치하지 마세요.')),
  );
}
// ---- 설치 전 확인 안내 끝 ----

/** 사람들이 묻고 답하는 곳(GitHub Discussions). */
const COMMUNITY_URL = 'https://github.com/rawdev/aicommunicator/discussions';

/**
 * 플러그인 목록 아래의 작은 링크 둘(rawdev 2026-12-15): 등록 사이트의 처음 화면(플러그인 더 찾기)과 커뮤니티. 새 창으로 연다. 사이트 주소가 http(s) 가
 * 아니면 사이트 링크는 빼고 커뮤니티만 둔다. 주소에는 출처나 사람을 가리는 값을 붙이지 않는다. 같은 링크가 위쪽 알림 줄의 오른쪽 끝에도 있다
 * (updateLinksView).
 */
function pluginLinksView(registry) {
  const link = (href, text, mark) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', [mark]: '' }, text);
  const site = typeof registry === 'string' && /^https?:\/\//i.test(registry) ? `${registry.replace(/\/+$/, '')}/` : null;
  return h('p', { class: 'pl-site pl-links' }, site ? link(site, t('플러그인 더 찾기'), 'data-plugins-more') : null, link(COMMUNITY_URL, t('커뮤니티'), 'data-community'));
}

function renderPlugins() {
  const o = pluginState.overview;
  const locked = Boolean(pluginState.busy);
  const parts = [];
  if (pluginState.busy) parts.push(h('p', { role: 'status' }, pluginState.busy));
  if (pluginState.error) parts.push(h('p', { class: 'pl-notice', role: 'alert' }, pluginState.error));
  if (pluginState.pending) {
    const { plan, kind, target } = pluginState.pending;
    const back = () => {
      pluginState.pending = null;
      renderPlugins();
    };
    // 설치 전 확인 안내는 할 일이 있을 때만 [설치하기] 위에 보인다(registry.md 6절)
    const notice = !plan.problems.length && plan.items.length ? installNoticeView(plan) : null;
    parts.push(
      h('h2', null, kind === 'sync' ? t('상태 {target} 에 맞추기', { target }) : t('{target} 설치', { target })),
      planView(plan),
      ...(notice ? [notice] : []),
      h(
        'div',
        { class: 'actions' },
        !plan.problems.length && plan.items.length ? button(kind === 'sync' ? t('맞추기') : t('설치하기'), confirmPlugin, 'btn', { disabled: locked }) : null,
        button(t('돌아가기'), back, 'btn', { disabled: locked }),
      ),
    );
    pluginBody.replaceChildren(...parts);
    return;
  }
  if (pluginState.manual) {
    pluginBody.replaceChildren(...parts, ...manualView());
    return;
  }
  if (pluginState.intro) {
    const p = o?.plugins.find((x) => x.package === pluginState.intro.package);
    if (p) {
      const back = () => {
        pluginState.intro = null;
        renderPlugins();
      };
      pluginBody.replaceChildren(...parts, ...introView(p, o.advisories?.find((a) => a.id === p.package), pluginState.intro, back, locked));
      return;
    }
    pluginState.intro = null;
  }
  if (o) {
    if (o.unopenable.length) {
      parts.push(h('h2', null, t('열리지 않는 작업')), ...o.unopenable.map((u) => h('div', { class: 'pl-notice' }, t('{documentTitle} 의 {title}: {notice}', { documentTitle: u.documentTitle, title: u.title, notice: u.notice }))));
    }
    // canInstall 이 false 면 원격 화면이다(draft_participant_cursor.md 2.3절). 코어를 켠 컴퓨터의 플러그인을 읽기만 하고 [설치] 와 상태 id 안내는 없다
    const remote = o.canInstall === false;
    parts.push(
      h('h2', null, remote ? t('코어를 켠 컴퓨터의 플러그인') : t('이 컴퓨터의 플러그인')),
      ...o.plugins.map((p) =>
        h(
          'div',
          { class: 'pl-row' },
          h('strong', null, p.title),
          ` ${p.package} ${p.version}`,
          // 만든 곳과 소개 전체는 [소개] 에 있다
          button(t('소개'), () => openIntro(p), 'btn pl-manual', { disabled: locked }),
          // 설명서나 예제가 있으면 [설명서] 로 연다(037 5.3절)
          p.manual || p.samples?.length ? button(t('설명서'), () => openManual(p), 'btn pl-manual', { disabled: locked }) : null,
          h('div', { class: 'pl-meta' }, `${[makerLabel(p.maker), ORIGIN_TEXT()[p.origin]].filter(Boolean).join(', ')}${p.osNote ? `, ${p.osNote}` : ''}${p.samples?.length ? t(', 예제 {length}개', { length: p.samples.length }) : ''}`),
          // 소개의 첫 문장 하나. 알림으로 막은 플러그인은 보이지 않는다(코어도 싣지 않는다)
          !p.blocked && p.about ? h('div', { class: 'pl-meta' }, aboutLine(p.about)) : null,
          // 등록 사이트의 알림(036 18절). 답할 것이 있으면 여기서도 답한다
          advisoryRowView(o.advisories?.find((a) => a.id === p.package), answerAdvisory, locked || Boolean(advisoryState.busy)),
        ),
      ),
      remote
        ? h('p', { class: 'pl-meta', 'data-plugin-remote': '' }, t('플러그인 설치, 업데이트, 지우기는 코어를 켠 컴퓨터에서 합니다.'))
        : h('p', { class: 'pl-meta' }, t('이 구성의 상태 id 는 {v1} 입니다. 셸에서 aic plugin state 로 사이트에 올리면 다른 컴퓨터에서 aic plugin sync {v2} 로 같은 구성을 만듭니다.', { v1: o.stateId ?? t('없음'), v2: o.stateId ?? '' })),
      pluginLinksView(o.registry),
    );
  }
  const input = h('input', { type: 'search', value: pluginState.query, placeholder: t('하려는 일(예: 소설 장면, 일정표)'), 'aria-label': t('등록 사이트에서 찾기') });
  const submit = (ev) => {
    ev.preventDefault();
    searchPlugins(input.value.trim());
  };
  parts.push(
    h('h2', null, t('등록 사이트에서 찾기{v1}', { v1: o ? ` (${o.registry})` : '' })),
    h('form', { class: 'pl-search', on: { submit } }, input, h('button', { type: 'submit', class: 'btn', disabled: locked }, t('찾기'))),
  );
  const r = pluginState.results;
  if (r) {
    if (r.note) parts.push(h('p', { class: 'pl-meta' }, r.note));
    if (!r.plugins.length) parts.push(h('p', null, t('찾은 것이 없습니다.')));
    for (const p of r.plugins) {
      const meta = t('올린 계정 {owner}, {requires}{v3}{v4}', { owner: p.owner, requires: requiresText(p.requires), v3: p.runsHere ? '' : t(', 이 컴퓨터의 운영체제에서는 돌지 않음'), v4: p.deprecated ? t(', 쓰지 말라는 표시: {deprecated}', { deprecated: p.deprecated }) : '' });
      parts.push(
        h(
          'div',
          { class: 'pl-row' },
          h('strong', null, p.title),
          ` ${p.package} ${p.version}`,
          h('div', { class: 'pl-meta' }, meta),
          p.about ? h('div', null, aboutLine(p.about)) : null,
          p.installed ? h('div', { class: 'pl-meta' }, t('이 컴퓨터에 {installed} 이 있습니다', { installed: p.installed })) : null,
          // 이 AIC 가 낮아 맞지 않으면(needsAic, manager.ts) 필요한 버전과 업데이트하는 방법을 보이고, 그 밖의 까닭이면 계약 버전이다
          p.needsAic
            ? h('div', { class: 'pl-meta', 'data-plugin-needs-aic': p.package }, t('AIC {v1} 이상이 필요합니다. 터미널에서 aic stop, npm i -g aicommunicator, aic start 차례로 AIC 를 업데이트한 뒤 설치합니다.', { v1: p.needsAic }))
            : p.compatible
              ? null
              : h('div', { class: 'pl-meta' }, t('이 코어와 계약 버전이 맞지 않습니다')),
          p.compatible && !p.installed && o?.canInstall !== false ? button(t('설치'), () => askPlugin('install', p.package), 'btn', { disabled: locked, 'data-plugin-install': p.package }) : null,
        ),
      );
    }
  }
  pluginBody.replaceChildren(...parts);
}

document.getElementById('pluginsOpen').addEventListener('click', openPlugins);
document.getElementById('pluginClose').addEventListener('click', closePlugins);
closeOnBackdrop(pluginDialog, closePlugins);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !pluginDialog.hidden) closePlugins();
});

// ---- 등록 사이트의 알림(036 18절) ----
// 사이트가 일시 중지하거나 내린 플러그인을 알린다. recall 과 emergency 는 사람에게 지울지 묻고, 답은 사람 키로만 보낸다(AI 에게는 답하는
// 도구가 없다). emergency 는 답할 때까지 코어가 그 플러그인의 화면과 조작을 막으므로 주 화면 자리에 경고를 보인다. 까닭은 사이트 관리자가
// 쓴 글이라 글 노드로만 그린다. [계속 쓰기] 를 미리 고르거나 초점을 주지 않고, emergency 는 [지우기] 를 앞의 강한 버튼으로 둔다.

/** 알림 하나의 상태 한 줄. 플러그인 창의 줄에 쓴다. */
function advisoryStateText(a) {
  const n = a.pending ?? a.advisory;
  if (a.blocked) return t('긴급 제거: 등록 사이트의 관리자가 이 플러그인을 위험하다고 판단해 내렸습니다. 답할 때까지 이 플러그인의 화면과 조작을 막았습니다.');
  if (a.question) return t('등록 사이트가 이 플러그인을 내렸습니다. 지울지 정해 주세요. 답할 때까지 그대로 쓸 수 있습니다.');
  if (a.kept?.level === 'emergency') return t('주의: 등록 사이트의 관리자가 위험하다고 판단해 긴급히 내린 플러그인입니다. 경고를 읽고 계속 쓰기로 답했습니다.');
  if (a.kept) return t('등록 사이트가 내린 플러그인입니다. 계속 쓰기로 답했습니다.');
  if (n?.state === 'suspended') return t('등록 사이트가 이 플러그인을 일시 중지했습니다(관리자가 확인하는 중). 그대로 쓸 수 있습니다.');
  return t('등록 사이트가 이 플러그인을 내렸습니다. 그대로 쓸 수 있습니다.');
}

/** 까닭. 사이트 관리자가 쓴 글을 자르지 않고 글 노드로 보인다. */
function advisoryReasonView(a) {
  const n = a.pending ?? a.advisory;
  return h('p', { class: 'adv-reason', 'data-advisory-reason': a.id }, h('strong', null, t('까닭(사이트 관리자가 쓴 글): ')), n?.reason || t('적지 않았습니다'));
}

/**
 * 사람에게 묻는 경고 한 칸. emergency 는 빨간 경고이고, 사이트의 관리자가 위험하다고 판단했다는 것과 버튼마다 하는 일을 적는다.
 * [지우기] 가 앞의 강한 버튼이다. 어느 버튼도 미리 고르지 않는다. act(kind, a) 가 답을 보낸다.
 */
function advisoryQuestionView(a, act, locked) {
  const emergency = a.pending?.level === 'emergency';
  const name = `${a.title} (${a.id} ${a.version})`;
  return h(
    'section',
    { class: emergency ? 'adv adv-emergency' : 'adv', 'data-advisory': a.id, 'data-level': a.pending?.level ?? '' },
    h('h3', null, emergency ? t('긴급 경고: {name}', { name }) : t('지울지 정해 주세요: {name}', { name })),
    h(
      'p',
      null,
      emergency
        ? t('등록 사이트의 관리자가 이 플러그인을 위험하다고 판단해 긴급히 내렸습니다. 답할 때까지 이 플러그인의 화면과 조작을 막아 두었습니다. 작업 데이터는 그대로 있습니다.')
        : t('등록 사이트가 이 플러그인을 내렸습니다. 답할 때까지 이 플러그인은 그대로 쓸 수 있습니다.'),
    ),
    advisoryReasonView(a),
    h(
      'ul',
      { class: 'adv-what' },
      h('li', null, t('[지우기]: 플러그인 폴더를 plugins/.old 로 옮기고 설치 기록에서 뺍니다. 이 플러그인으로 만든 작업 데이터는 지우지 않습니다. 코어가 다시 켜지며, 같은 이름의 함께 든 버전이 있으면 그 버전을 씁니다.')),
      h(
        'li',
        null,
        emergency ? t('[계속 쓰기]: 위험을 알고도 계속 씁니다. 막은 것을 풀고, 이 플러그인에 경고 표시가 남습니다.') : t('[계속 쓰기]: 계속 씁니다. 이 알림은 다시 묻지 않고 표시만 남깁니다.'),
      ),
    ),
    h(
      'div',
      { class: 'adv-actions' },
      button(t('지우기'), () => act('remove', a), emergency ? 'btn adv-remove' : 'btn danger', { disabled: locked, 'data-advisory-remove': a.id }),
      button(t('계속 쓰기'), () => act('keep', a), 'btn', { disabled: locked, 'data-advisory-keep': a.id }),
    ),
  );
}

/** 막은 플러그인의 화면 자리(주 화면과 보기 탭)에 보이는 경고. 알림을 모르면 막았다는 것만 적는다. */
function blockedScreenView(a, act, locked) {
  if (!a?.pending) {
    return h('section', { class: 'adv adv-emergency', 'data-blocked-screen': a?.id ?? '' }, h('h3', null, t('막은 화면: {v1}', { v1: a?.title ?? '' })), h('p', null, t('등록 사이트의 알림으로 이 플러그인을 막았습니다. 플러그인 창에서 알림을 확인해 주세요.')));
  }
  return h('div', { 'data-blocked-screen': a.id }, h('p', { class: 'adv-lead' }, t('이 화면의 플러그인은 등록 사이트의 알림으로 막혀 있어 보이지 않습니다. 아래 경고를 읽고 답해 주세요.')), advisoryQuestionView(a, act, locked));
}

/** 플러그인 창의 줄에 붙이는 알림. 답할 것이 있으면 경고를 그대로 보이고, 아니면 상태와 까닭이다. 알림이 없으면 null. */
function advisoryRowView(a, act, locked) {
  if (!a) return null;
  if (a.question) return advisoryQuestionView(a, act, locked);
  const serious = a.kept?.level === 'emergency';
  return h('div', { class: serious ? 'pl-notice pl-danger' : 'pl-notice', 'data-advisory-row': a.id }, advisoryStateText(a), advisoryReasonView(a));
}

/** 이 창에서 [나중에 답하기] 로 닫은 물음의 열쇠. 같은 알림이면 다시 띄우지 않고, 새 알림(번호가 다름)은 다시 띄운다. */
const advisoryLaterKey = (a) => `${a.id} ${a.askSerial}`;
// ---- 등록 사이트의 알림: 그리는 함수 끝 ----

const advisoryDialog = document.getElementById('advisoryDialog');
const advisoryBody = document.getElementById('advisoryBody');
const advisoryLaterEl = document.getElementById('advisoryLater');
// list 는 GET /api/plugins/advisories 의 알림이다. later 는 이 창에서 [나중에 답하기] 로 닫은 물음이다(코어에 남기지 않는다)
let advisoryState = { list: [], busy: '', error: '', later: new Set() };
const blockedKey = () => advisoryState.list.filter((a) => a.blocked).map((a) => a.id).join(',');

/** 알림을 다시 읽는다. 답할 것이 있으면 묻고, 막은 것이 바뀌었으면 주 화면을 다시 띄운다. 알림이 없는 옛 코어는 조용히 넘어간다. */
async function refreshAdvisories() {
  let r;
  try {
    r = await api('/api/plugins/advisories');
  } catch {
    return;
  }
  if (r.ok === false || !Array.isArray(r.advisories)) return;
  const before = blockedKey();
  advisoryState.list = r.advisories;
  renderAdvisories();
  if (blockedKey() !== before && documentId) showScreen().catch(() => undefined);
  if (!pluginDialog.hidden && !pluginState.busy && !pluginState.pending && !pluginState.manual) loadPluginOverview();
}

function renderAdvisories() {
  const locked = Boolean(advisoryState.busy);
  const asks = advisoryState.list.filter((a) => a.question && !advisoryState.later.has(advisoryLaterKey(a)));
  renderBlockedScreen();
  const parts = [];
  if (advisoryState.busy) parts.push(h('p', { role: 'status' }, advisoryState.busy));
  if (advisoryState.error) parts.push(h('p', { class: 'warn-text', role: 'alert' }, advisoryState.error));
  parts.push(...asks.map((a) => advisoryQuestionView(a, answerAdvisory, locked)));
  advisoryBody.replaceChildren(...parts);
  advisoryLaterEl.disabled = locked;
  advisoryDialog.hidden = !(asks.length || advisoryState.busy);
}

/** 사람의 답. [지우기] 는 aic plugin remove 와 같은 /api/plugins/remove 이고, [계속 쓰기] 는 화면이 보인 askSerial 을 보낸다. */
async function answerAdvisory(kind, a) {
  if (advisoryState.busy) return;
  advisoryState.busy = kind === 'remove' ? t('{title} 을 지우는 중입니다', { title: a.title }) : t('답을 보내는 중입니다');
  advisoryState.error = '';
  renderAdvisories();
  try {
    if (kind === 'remove') {
      const r = await api('/api/plugins/remove', { method: 'POST', body: JSON.stringify({ id: a.id }) });
      if (r.ok === false) throw new Error(refusalText(r));
      if (r.restart) return waitAdvisoryRestart();
      setStatus(t('{title} 을 지웠습니다. 코어를 다시 켜면 빠집니다.', { title: a.title }));
    } else {
      const r = await api('/api/plugins/advisories/keep', { method: 'POST', body: JSON.stringify({ id: a.id, serial: a.askSerial }) });
      if (r.ok === false) throw new Error(refusalText(r));
    }
  } catch (e) {
    advisoryState.error = e.message;
  }
  advisoryState.busy = '';
  renderAdvisories();
  await refreshAdvisories();
}

/** [지우기] 뒤 코어가 다시 켜질 때까지 기다린 뒤 화면을 다시 읽는다(플러그인 창의 waitRestart 와 같다). */
async function waitAdvisoryRestart() {
  advisoryState.busy = t('지웠습니다. 코어를 다시 켜는 중입니다. AI 대화창이 응답하지 않으면 대화창에서 MCP 서버 aic 를 다시 연결합니다.');
  renderAdvisories();
  await new Promise((r) => setTimeout(r, 1500));
  for (let i = 0; i < 60; i += 1) {
    try {
      await api('/api/plugins');
      location.reload();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  advisoryState.busy = '';
  advisoryState.error = t('코어가 다시 켜지지 않았습니다. 코어를 켠 창의 기록을 봅니다.');
  renderAdvisories();
}

/** 막은 플러그인의 화면 대신 경고를 보인다. 플러그인 화면은 내려(about:blank) 그 코드가 돌지 않게 한다. */
function showBlockedScreen(screen) {
  if (screenKind === 'link') leaveLinkScreen();
  blockedShown = screen;
  loadFrame('about:blank');
  frameScreen = null;
  frame.hidden = true;
  blockedViewEl.hidden = false;
  renderBlockedScreen();
  setStatus(t('{title} 화면을 막았습니다. 경고를 읽고 답해 주세요.', { title: screen.title }), true);
}

function leaveBlockedScreen() {
  blockedShown = null;
  blockedViewEl.hidden = true;
  blockedViewEl.replaceChildren();
  frame.hidden = false;
}

function renderBlockedScreen() {
  if (!blockedShown) return;
  const a = advisoryState.list.find((x) => x.id === blockedShown.package) ?? blockedShown.blocked;
  blockedViewEl.replaceChildren(blockedScreenView(a, answerAdvisory, Boolean(advisoryState.busy)));
}

advisoryLaterEl.addEventListener('click', () => {
  if (advisoryState.busy) return;
  for (const a of advisoryState.list) if (a.question) advisoryState.later.add(advisoryLaterKey(a));
  advisoryState.error = '';
  renderAdvisories();
});

// 작업 시작의 선택창과 전체 설정의 저장소 화면(032 2.4절 5번, 6번, 7번, 11번). 새 작업은 저장소가 하나뿐이어도 언제나 이 선택창에서 시작한다.
// AI 의 create_document 와 화면의 [새 작업] 이 같은 "시작할 작업" 을 열고, 사람이 저장소와 작업물 이름을 고르면 코어가 그 저장소에 그 이름의
// 작업이 있으면 이어서 하고 없으면 만든다. 접속 주소는 보내기만 하고 다시 보이지 않는다.
const startDialog = document.getElementById('startDialog');
const startBody = document.getElementById('startBody');
const settingsDialog = document.getElementById('settingsDialog');
const settingsBody = document.getElementById('settingsBody');
const storageNoteEl = document.getElementById('storageNote');

const KIND_TEXT = () => ({ sqlite: t('이 컴퓨터의 폴더'), postgres: t('인터넷 데이터베이스'), mysql: 'MySQL', mssql: 'SQL Server' });

/**
 * 사람에게 보이는 저장소 이름. 이 컴퓨터의 기본 SQLite 저장소는 "로컬" 이다(rawdev 2026-11-25). 기본 저장소가 PostgreSQL 이면(코어를
 * --db postgres 로 켬) "기본" 이다. 코어의 기본 저장소 이름은 새 코어부터 Default 이고 옛 코어는 "기본" 이라(999 4.2절) 둘 다 화면의 언어로
 * 보인다. API 로 보내는 값과 data-* 에는 s.name 을 그대로 쓴다.
 */
function storageLabel(s) {
  if (!s) return '';
  if (s.isDefault && s.kind === 'sqlite') return t('로컬');
  return s.isDefault && DEFAULT_STORAGE_NAMES.includes(s.name) ? t('기본') : s.name;
}

/** 코어의 기본 저장소 이름. 앞이 새 이름이고 뒤가 옛 이름이다(store/routing.ts 의 DEFAULT_STORAGE, LEGACY_DEFAULT_STORAGE). */
const DEFAULT_STORAGE_NAMES = ['Default', '기본'];

/** 저장소 시험의 결과 글(코어의 result 와 place). 모르면 코어의 글이다. */
function storageTestText(r) {
  if (r?.result === 'connected') return t('접속했습니다({place})', { place: r.place ?? '' });
  if (r?.result === 'folder_exists') return t('폴더가 있습니다');
  return r?.summary ?? '';
}

/** 동기화 프로그램의 이름. 코어는 영어 이름을 주고, 한국어 이름이 따로 있는 것만 바꾼다. */
function syncServiceName(service) {
  return service === 'Google Drive' ? t('구글 드라이브') : service;
}

/** 이름으로 찾은 저장소의 보이는 이름. 목록에 없으면 이름 그대로다. */
function storageLabelOf(name) {
  const s = homeStorages().find((x) => x.name === name) ?? storageList.find((x) => x.name === name);
  return s ? storageLabel(s) : name;
}
const PROVIDERS = [
  { name: 'Neon', url: 'https://neon.com' },
  { name: 'Supabase', url: 'https://supabase.com' },
];
/** AI 에게 물을 때 쓰는 글(032 2.4절 11번). 업체 이름은 사람이 고른 업체로 바뀐다. */
const askPrompt = (provider) =>
  t('AIC 라는 프로그램에서 작업물을 클라우드 PostgreSQL 에 저장하고 싶어. 나는 IT 를 잘 몰라. {provider} 에 회원가입하고 데이터베이스를 만든 뒤, AIC 에 넣을 접속 주소(postgresql:// 로 시작하는 글)를 얻는 방법을 화면에서 누를 곳까지 차례대로 쉽게 알려 줘. 돈이 드는 경우와 무료로 쓸 수 있는 범위, 접속 주소를 안전하게 다루는 방법도 알려 줘.', { provider });

let storageList = []; // /api/storages 의 저장소들
let storageCanAdd = false;
let startState = { start: null, plugins: [] }; // /api/starts/current
let chooser = null; // 선택창의 상태. 열린 시작할 작업이 있을 때만 있다
let settings = null; // 전체 설정의 상태. 열려 있을 때만 있다
let globalStream = null;

function whenText(iso) {
  if (!iso) return t('변경 없음');
  try {
    return new Date(iso).toLocaleString(dateLocale());
  } catch {
    return iso;
  }
}

async function refreshStorages() {
  try {
    const r = await api('/api/storages');
    if (r.ok === false) throw new Error(refusalText(r));
    storageList = r.storages;
    storageCanAdd = r.canAdd;
  } catch (e) {
    storageNoteEl.textContent = t('저장소 목록을 읽지 못했습니다: {message}', { message: e.message });
    storageNoteEl.hidden = false;
    return;
  }
  // 열지 못한 저장소는 작업 목록 위에 알린다(032 2.4절 1번). 그 저장소의 작업은 목록에 없다
  const failed = storageList.filter((s) => !s.open);
  storageNoteEl.textContent = failed.length ? t('열지 못한 저장소: {v1}. 그 저장소의 작업은 목록에 없습니다. 전체 설정에서 다시 열 수 있습니다.', { v1: failed.map((s) => `${storageLabel(s)}(${storageErrorText(s)})`).join(', ') }) : '';
  storageNoteEl.hidden = failed.length === 0;
  // 위쪽 줄의 저장소 표시는 이 목록의 이름과 위치를 쓴다
  updateWorkButton();
  if (chooser) renderChooser();
  if (settings) renderSettings();
}

/** 열린 시작할 작업을 읽는다. 열려 있으면 선택창을 띄우고, 닫혔으면 내린다. */
async function refreshStart() {
  let r;
  try {
    r = await api('/api/starts/current');
  } catch {
    return;
  }
  if (r.ok === false) return;
  startState = { start: r.start, plugins: r.plugins };
  if (!r.start) {
    if (chooser) closeChooser();
    return;
  }
  if (!chooser || chooser.id !== r.start.id) await openChooser(r.start);
}

/**
 * AIC 가 바뀌었는데 이 탭은 앞의 화면이면 맨 위에 한 줄로 알린다. 이 탭을 읽은 때의 해시는 index.html 에 있고, now 는 지금 코어가 주는 화면의 해시다(없으면
 * 더 옛 코어다). 적던 글을 잃을 수 있어 스스로 새로고침하지 않는다.
 */
function checkScreenFiles(now) {
  const loaded = document.querySelector('meta[name="aic-screen"]')?.content;
  const el = document.getElementById('screenNews');
  if (!loaded || !el || el.hidden === (now === loaded)) return;
  el.hidden = now === loaded;
  el.replaceChildren(...(el.hidden ? [] : [h('span', null, t('AIC 가 새로 바뀌었습니다. 새로고침하면 새 화면이 나옵니다')), button(t('새로고침'), () => location.reload(), 'btn', { 'data-screen-news': 'reload' })]));
}

/** 작업에 매이지 않는 알림(시작할 작업, 저장소 목록)을 듣는다. 끊기면 다시 잇고, 이은 뒤에는 두 가지를 다시 읽는다. */
async function listenGlobal() {
  globalStream?.abort();
  const ctl = new AbortController();
  globalStream = ctl;
  let delay = 500;
  while (!ctl.signal.aborted) {
    try {
      const events = await openEvents('/api/events', ctl.signal);
      delay = 500;
      checkScreenFiles(events.screen);
      refreshStart();
      refreshStorages();
      refreshGuide();
      refreshAdvisories();
      refreshTips(false);
      // 끊긴 동안 다른 창에서 바꾼 설정
      refreshSettings();
      // 다시 켜진 코어는 휴대폰 접속이 꺼져 있을 수 있다. 창이 열려 있을 때만 읽는다
      refreshPhone();
      refreshPhoneApp();
      // 새 버전 알림(035 14절). 코어를 다시 켜면 이 연결도 다시 이으므로 그때도 다시 읽는다
      refreshUpdates();
      // 사용 통계 버튼(registry.md 6절). 켜졌는지를 버튼에 보인다
      refreshStats();
      let buf = '';
      for (;;) {
        const more = await events.read();
        if (more === null) break;
        buf += more;
        let cut;
        while ((cut = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, cut);
          const kind = /^event: (\S+)/m.exec(block)?.[1];
          buf = buf.slice(cut + 2);
          if (kind === 'start') refreshStart();
          // 작업에 묶이지 않은 외부 연결 호출(돌아온 승인의 토큰 바꾸기)은 이 연결로 온다(external-links.md 11절 6번)
          else if (kind === 'link-activity') onLinkActivity(/^data: (.*)$/m.exec(block)?.[1] ?? '');
          // 이 사람의 화면이 보낸 요청이 플러그인 호출을 시작하거나 끝냈다. 몸은 한 줄의 JSON 이다(다른 작업을 기다리는 표시)
          else if (kind === 'plugin-call') onPluginCall(/^data: (.*)$/m.exec(block)?.[1] ?? '');
          else if (kind === 'storages') {
            refreshStorages();
            refreshDocuments().catch(() => undefined);
          }
          // 이 코어가 켜진 뒤 AI 가 처음 연결했다(032 25.1절). Codex watcher 의 상태가 바뀐 것도 이것이라 받는 대화 버튼도 다시 읽는다(2026-12-08)
          else if (kind === 'ai') {
            refreshGuide();
            refreshActivity();
            refreshLiveTurns();
          }
          // 등록 사이트의 알림이 바뀌었다(036 18절)
          else if (kind === 'advisories') refreshAdvisories();
          // 다른 창에서 화면의 언어나 커서 설정을 바꿨다
          else if (kind === 'settings') refreshSettings();
          // 다른 창이나 aic lan 이 휴대폰 접속을 켜거나 껐다. 이 컴퓨터의 주소가 바뀌었을 때도 온다
          else if (kind === 'network') refreshPhone();
          // 휴대폰 앱의 연결이 바뀌었거나, 휴대폰이 처음 썼거나, 받는 대화가 바뀌었다
          else if (kind === 'phone') refreshPhoneApp();
          // AI 가 팁을 적었다
          else if (kind === 'tips') refreshTips(true);
        }
      }
    } catch {
      if (ctl.signal.aborted) return;
    }
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 2, 5000);
  }
}

// ---- 번갈아 쓰기 ----
// 여러 AI 대화가 번갈아 쓰는 토론의 확인 창과 띠(turn-taking.md 6절). 코어의 GET /turns 를 그대로 그린다. 플러그인 화면 밖의 것이라 플러그인은
// 답하거나 누를 수 없다. 주제와 이름은 AI 가 쓴 글이라 글자로만 넣는다. 원격 사람에게는 코어가 상태, 회, 까닭, 기다리는 이름만 주므로(limited)
// 띠와 [멈추기] 만 보인다. 플러그인 화면의 부탁으로 사람이 대화를 골라 바로 시작하는 창(turnOpen)도 같은 창에 그린다.
const turnBandEl = document.getElementById('turnBand');
const turnDialog = document.getElementById('turnDialog');
const turnBody = document.getElementById('turnBody');
const talkDialog = document.getElementById('talkDialog');
const TURN_CLOSED_NAME = 'aic-turn-closed'; // 이 브라우저에서 닫은 것. 작업마다 turnMark 하나다
const TURN_QUIET_MS = 5 * 60 * 1000; // 코어가 한 번 더 깨운 뒤에도 조용할 때부터 알린다(turns.ts 의 TURN_REMIND_MS). 그 전에는 생각하는 중일 때가 많다. 코어가 quiet 를 주면 그것을 쓴다
const TURN_RUN_LATE_MS = 15 * 60 * 1000; // 백그라운드 AI 의 실행이 이만큼 이어지면 사람도 건너뛰거나 뺄 수 있게 알린다. 답하는 시간은 띠에 늘 보인다
const CURSOR_RETURNED_MS = 10 * 60 * 1000; // 커서를 거둔 까닭을 보이는 시간
const TURN_ROUNDS_MAX = 10;
const TURN_ROUNDS_LONG = 100; // 사람만 고르는 긴 토론. 고르면 경고를 보인다
const TURN_ROUNDS_DEFAULT = 5;
let turnMoreAt = -Infinity;
const TURN_ROUNDS_MORE = 5; // 도는 동안 띠의 버튼으로 한 번에 더하는 횟수
const TURN_MEMBERS_MAX = 4;
const TURN_NAME_MAX = 20;
const TURN_TOPIC_MAX = 200;
const TURN_WORD_MAX = 2000; // 말 하나의 길이(talks/view.ts 의 TALK_WORD_MAX)
const TURN_JOB_MAX = 400; // 맡은 일 하나의 길이. 아래 둘과 함께 turns/roles.ts 와 같다
const TEAM_RULES_MAX = 600;
const TEAM_NAME_MAX = 40;
const TEAM_NOTE_MAX = 60; // turns/teams.ts 와 같다
const TURN_TALKS_SHOWN = 10; // 이어 갈 수 있는 앞 토론 가운데 보이는 수
const TURN_CHATS_MS = 2000; // 창이 열려 있는 동안 대화의 목록을 다시 읽는 간격
const TURN_START_MS = 1000; // 확인 창이 나타난 뒤 [시작] 을 누를 수 있기까지. 모두 준비된 채로 나타날 수 있어, 창 밑의 것을 누르려던 손이 시작을 누르지 않게 한다
const TURN_SELECT_MS = 10_000; // 선택 칸을 펼친 뒤 고르기를 기다리며 다시 그리지 않는 시간
let turnsNow = null; // GET /turns 의 turns. 원격 사람의 답이면 limited 가 true 이고 control, members, topic, seen 이 없다
let turnRun = null; // 진행 중인 읽기 { doc, again, done }. 한 번에 하나만 보낸다
let turnTimer = null;
let turnBandKey = null;
let turnRunTimer = null;
let turnRunClocks = []; // 띠에 보이는, 백그라운드에서 답하는 AI 의 { el, run }. 흐른 시간의 글만 1초마다 고친다
const turnPress = { on: false, wanted: false, timer: null }; // 창이나 띠의 버튼을 누르는 중. 그동안은 다시 그리지 않는다
let turnUi = turnUiFor(null); // 확인 창에서 고르는 중인 것. 알림으로 다시 그려도 남는다
let turnOpen = null; // 사람이 대화를 골라 시작하는 창에서 고르는 중인 것. 그 창이 열려 있을 때만 있다
let turnChats = turnChatsFor(null); // 토론에 넣을 수 있는, 지금 열려 있는 대화(GET /turn-chats)
const turnKept = new Map(); // 시작하지 않고 닫은 창에 사람이 적은 말. 열쇠는 작업과 화면과 플러그인이 준 주제다
let turnTalks = turnTalksFor(null); // 이 작업의 끝난 토론(GET /turns?talks=1). 이어 갈 토론을 고르고 앞의 말을 보인다
let turnFresh = null; // 확인 창이 막 나타났으면 그때의 시계. [시작] 을 누를 수 있으면 null 이다
let turnTeams = { list: [], readable: null, damaged: 0 }; // 이 컴퓨터에 저장한 토론 팀(GET /api/talk-teams). 창이 열릴 때 읽고, readable 은 읽기 전이면 null 이다
let turnSave = null; // 팀으로 저장하는 칸에서 적는 중인 것. 그 칸이 열려 있을 때만 있고, 시작하는 창보다 먼저 보인다
let turnSelectAt = 0; // 선택 칸을 펼친 때. 고르거나 벗어나면 0 이다

function turnUiFor(id) {
  // stopped 는 이 탭에서 [멈추기] 를 눌렀는가다. typed 는 고치는 중인 맡은 일과 규칙이고 열쇠는 turnParts 의 key 다.
  // drafts 는 팀으로 저장하는 칸에 적고 저장하지 않은 것이다. permissions 는 이 토론에서 사람이 고르는 중인 역할별 권한이다.
  // edit 는 [고치기] 로 편 칸이다. last 는 마지막으로 그린 요청이고, 무엇이 바뀌었는지는(news) 이 탭에서 처음 그렸거나 창을 닫을 때의 요청(base)과 견준다.
  // lost 는 AI 가 같은 칸을 고쳐서 버린, 사람이 고른 것의 이름이다
  return { id, typed: new Map(), drafts: new Map(), edit: new Set(), last: null, base: null, news: [], lost: new Set(), rounds: null, permissions: new Map(), showPermissions: false, open: new Map(), copied: null, error: '', busy: false, stopped: false, composing: false, topic: '', talk: turnTalkUi('') };
}

function turnTalksFor(doc) {
  // list 는 읽기 전이면 null 이다. unrecorded 는 앞서 토론을 했는데 그 기록이 없는 작업이다
  return { doc, list: null, unrecorded: false, failed: false };
}

function turnChatsFor(doc) {
  // closed 는 앞 토론의 대화 가운데 닫힌 것의 몫이다. asked 는 목록을 물을 때 화면이 지닌 요청의 표(seen)이고, seen 은 받은 목록을 물을 때의 것이다
  // runs 는 역할에 넣을 수 있는 백그라운드 AI(protocol 의 BackgroundChoice)다. 옛 코어면 비어 있다
  return { doc, list: null, closed: [], runs: [], failed: false, wanted: false, asked: undefined, seen: undefined };
}

/**
 * 토론의 상태를 다시 읽는다. 읽는 동안의 부름은 끝난 뒤 한 번으로 모은다(refreshRelayBar 와 같다). restart 면 앞의 요청을 기다리지 않고 새로 읽는다.
 */
function refreshTurns(restart = false) {
  if (!documentId) return Promise.resolve();
  if (turnRun && turnRun.doc === documentId && !restart) {
    turnRun.again = true;
    return turnRun.done;
  }
  const run = { doc: documentId, again: false, done: null };
  turnRun = run;
  run.done = readTurns(run);
  return run.done;
}

/** 코어의 답(GET 과 POST 가 같다)에서 화면이 지닐 모양. */
const turnsOf = (out) => (out.turns ? { ...out.turns, limited: out.limited === true } : null);

/** 읽기 하나. 읽지 못하면 앞의 상태를 그대로 둔다. 작업을 바꿨거나 새로 읽기 시작했으면 늦게 온 답은 버린다. */
async function readTurns(run) {
  try {
    do {
      run.again = false;
      const out = await api(`/api/documents/${encodeURIComponent(run.doc)}/turns`, { waitNote: false }).catch(() => null);
      if (turnRun !== run || run.doc !== documentId) return;
      if (out && out.ok !== false) turnsNow = turnsOf(out);
      renderTurns();
    } while (run.again);
  } finally {
    if (turnRun === run) turnRun = null;
  }
}

/** 작업을 바꿨다. 앞 작업의 띠와 창을 내린다. 새 작업의 것은 알림 연결이 열리면 읽는다. */
function forgetTurns() {
  turnRun = null;
  turnsNow = null;
  turnPress.on = false;
  turnSave = null;
  if (turnOpen) hideDiscussion();
  renderTurns();
}

/** 토론에 든 AI 의 활동이나 Codex 를 깨우는 명령이 바뀌었을 수 있다. 기다리거나 도는 토론이 있을 때만 다시 읽는다. */
function refreshLiveTurns() {
  if (turnsNow?.state === 'waiting' || turnsNow?.state === 'running') refreshTurns();
}

/** 닫은 것을 적는 표시. AI 가 기다리는 요청을 고치면 달라져 창이 다시 열린다. */
const turnMark = (v) => `${v.id} ${v.state}${v.state === 'waiting' && v.changes ? ` ${v.changes}` : ''}`;
const turnClosed = (v) => {
  const name = `${TURN_CLOSED_NAME}:${documentId}`;
  const is = turnMark(v);
  try {
    if (localStorage.getItem(name) === is) return true;
  } catch {
    // 이 탭에 적은 것으로 본다
  }
  return storageGet(name) === is;
};
const closeTurn = (v) => {
  const name = `${TURN_CLOSED_NAME}:${documentId}`;
  const is = turnMark(v);
  storageSet(name, is);
  try {
    localStorage.setItem(name, is);
  } catch {
    // 저장하지 못하면 이 탭에서만 숨는다
  }
};
/** 거절된 까닭이 어느 상태의 것인지. 상태가 바뀌면 까닭도 내린다. */
const turnStateKey = (v) => JSON.stringify([v?.id, v?.seen, v?.startable]);

/** 이름 뒤에 대화창의 이름을 붙인다. 진행하는 대화는 이름이 곧 대화창의 이름이다. */
const turnName = (p) => (p.background ? t('{name}(백그라운드 {app})', { name: p.name, app: p.background.app }) : p.app && p.app !== p.name ? t('{name}({app})', { name: p.name, app: p.app }) : p.name);
const turnNames = (list) => list.map(turnName).join(', ');
const turnPresent = (v) => v.members.filter((m) => !m.dropped);

/** 대화창 없이 백그라운드에서 답하는 참가자. 원격 사람에게는 이름과 앱과 상태만 온다. 사람이 뺀 것은 넣지 않는다. */
const turnRuns = (v) => (v.limited ? v.background ?? [] : v.members.filter((m) => m.background && m.dropped !== 'person').map((m) => ({ name: m.name, ...m.background })));
/** 코어는 값을 내는 방법을 engine 마다 주고, 참가자에는 앱의 이름만 준다. plan 은 그 앱이 쓰는 구독이다. */
const TURN_ENGINES = { claude: { app: 'Claude Code', plan: 'Claude' }, codex: { app: 'Codex', plan: 'ChatGPT' } };
const turnEngine = (app) => (app === 'Codex' ? 'codex' : 'claude');

// 호스트는 실제 대화 연결만 처리한다. 설계와 도구 제안은 AI가 쓴다.
function routinePath(record, role) {
  const q = new URLSearchParams({ instance: shownInstance, record, ...(role ? { role } : {}) });
  return `/api/documents/${encodeURIComponent(documentId)}/routine-roles?${q}`;
}
const routineLocal = () => routineScreen() && !othersHoldCursor();
async function routineRoleStates(params) {
  if (!routineLocal() || typeof params?.record !== 'string') return { ok: false };
  const out = await api(routinePath(params.record), { waitNote: false });
  return out?.ok ? { ok: true, states: out.states } : { ok: false };
}

// 플러그인은 실행 확인 창 열기와 진행 상태 읽기만 요청한다. 시작과 허락은 호스트가 코어에서 직접 읽은 내용을 사람이 확인해야 한다.
function routineRunPath(record) {
  const q = new URLSearchParams({ instance: shownInstance, record });
  return '/api/documents/' + encodeURIComponent(documentId) + '/routine-run?' + q;
}

function openRoutineRun(params) {
  if (!routineScreen() || typeof params?.record !== 'string')
    return { ok: false, summary: t('이 컴퓨터에서 설계창을 연 뒤 다시 선택하세요.') };
  if (document.querySelector('[aria-modal="true"]:not([hidden])'))
    return { ok: false, summary: t('열려 있는 창을 먼저 닫으세요') };
  const { record } = params, path = routineRunPath(record), generation = screenGen;
  const box = h('dialog', { 'data-routine-dialog': 'run', 'aria-modal': 'true', 'aria-labelledby': 'routineHeading' });
  const title = h('h2', { id: 'routineHeading', tabindex: '-1' }, t('실행 확인'));
  const body = h('div', { class: 'role-body' });
  const footer = h('div', { class: 'role-actions' });
  const note = h('div', { role: 'alert', class: 'role-error' });
  let state, review, change, ticket = 0, busy = false, confirmHigh = false, checkedFiles = false, startFresh = false;
  let result = { ok: true }, timer, connectRole, opened;
  const drafts = new Map();
  const active = () => box.open && generation === screenGen && routineScreen();
  const detail = (...parts) => h('p', { class: 'role-note' }, ...parts);
  const warn = (...parts) => h('p', { class: 'run-warning' }, ...parts);
  const btn = (key, text, fn, primary = false, disabled = false) =>
    button(text, fn, primary ? 'btn primary' : 'btn', { disabled: busy || disabled, 'data-run-action': key });
  const close = () => box.close();
  const post = (action, data = {}) => api(path, {
    method: 'POST', body: JSON.stringify({ action, ...data }), waitNote: false,
  });
  const finish = () => { result = { ok: true, changed: true }; close(); };
  const cancel = () => {
    if (opened && !result.changed) void post('cancel-open', { run: opened }).catch(() => {});
    clearTimeout(timer);
    if (routineDialog === box) routineDialog = null;
    box.remove();
  };
  const promise = new Promise(resolve => box.addEventListener('close', async () => {
    cancel();
    if (connectRole && generation === screenGen && routineLocal()) {
      const out = await openRoutineDialog({ record, role: connectRole });
      if (out?.changed && generation === screenGen && routineLocal()) {
        resolve(await openRoutineRun({ record }));
        return;
      }
    }
    resolve(result);
  }, { once: true }));
  box.append(h('header', null, title, button(t('닫기'), close, 'btn')), body, note, footer);
  document.body.append(box);
  routineDialog = box;
  box.showModal();
  title.focus();

  const fail = error => {
    if (!active()) return;
    clearTimeout(timer);
    busy = false;
    review = null;
    drafts.clear();
    body.replaceChildren();
    note.textContent = ({
      routine_storage: t('실행 기록을 저장할 수 없습니다. AIC 데이터 폴더를 확인하세요.'),
      routine_busy: t('이미 실행 중입니다. 현재 상태를 다시 확인하세요.'),
      routine_changed: t('설계나 담당 정보가 달라졌습니다. 다시 불러와 확인하세요.'),
      routine_parallel: t('동시에 일하는 역할은 서로 다른 대화창을 선택하세요.'),
      background_permissions: t('역할별 권한과 폴더를 확인하세요.'),
    })[error?.reason] ?? error?.summary ?? error?.message ?? t('담당 정보를 불러올 수 없습니다.');
    footer.replaceChildren(btn('refresh', t('다시 불러오기'), init));
  };
  async function act(action, data) {
    if (!active() || busy) return;
    busy = true;
    clearTimeout(timer);
    for (const el of box.querySelectorAll('button, input, select')) el.disabled = true;
    try {
      const out = await post(action, data);
      if (!active()) return;
      if (!out?.ok) return fail(out);
      if (action === 'open') {
        opened = data.run;
        busy = false;
        box.querySelector('header button').disabled = false;
        await load();
      } else finish();
    } catch (error) { fail(error); }
    finally { if (box.open) box.querySelector('header button').disabled = false; }
  }

  async function init() {
    note.textContent = '';
    body.replaceChildren(detail(t('현재 실행과 담당 정보를 확인하고 있습니다.')));
    footer.replaceChildren();
    try {
      const out = await api(path, { waitNote: false });
      if (!active()) return;
      if (!out?.ok) return fail(out);
      state = out;
      const v = out.view;
      const live = ['running', 'waiting', 'paused', 'limit'].includes(v?.state);
      if (params.action === 'stop' || params.action === 'revoke') {
        if (!live || v.id !== params.run) return fail({ reason: 'routine_changed' });
        const revoke = params.action === 'revoke';
        const role = params.role;
        title.textContent = revoke ? t('이 역할의 허락 취소') : t('실행 멈추기');
        body.replaceChildren(
          h('strong', null, revoke ? t('이 역할의 허락을 취소하고 실행을 일시 중지할까요?') :
            t('이 실행을 끝낼까요?')),
          detail(t('완료한 작업과 저장한 파일은 그대로 남습니다.')),
          warn(t('백그라운드 AI는 종료합니다. 대화창에서 이미 시작한 일은 그 창에서 직접 멈춰 주세요.')),
        );
        if (revoke) {
          const name = out.assignments?.find(r => r.role === role)?.name;
          if (!name) return fail({ reason: 'routine_changed' });
          body.prepend(h('p', { class: 'role-head' }, h('strong', null, name)));
        }
        footer.replaceChildren(btn('cancel', t('취소'), close),
          btn(params.action, revoke ? t('허락 취소') : t('멈추기'), () => act(params.action, { run: v.id, ...(revoke ? { role } : {}) }), true));
        return;
      }
      if (live && v.state === 'limit') return limit(v);
      if (live && v.state !== 'paused') return fail({ reason: 'routine_busy' });
      if (live && params.run !== v.id || !live && params.run) return fail({ reason: 'routine_changed' });
      if (params.action === 'change' && live) {
        const role = params.role ?? out.assignments?.find(r => r.steps.includes(v.where))?.role;
        const original = out.assignments?.find(r => r.role === role);
        if (!original) return fail({ reason: 'routine_changed' });
        change = { role, ai: { engine: original.ai.engine, mode: original.ai.mode === 'background' ? 'existing' : 'background' } };
      }
      await load();
    } catch (error) { fail(error); }
  }
  function limit(v) {
    title.textContent = t('반복 횟수에 도달했습니다.');
    const m = v.marks[v.where];
    const input = h('input', { type: 'number', value: '1', min: 1, max: Number.MAX_SAFE_INTEGER, step: 1, 'data-run-extra': '' });
    const run = v.id, revision = state.revision;
    body.replaceChildren(h('p', null, v.reason), detail(t('지금까지 {n}번 반복했습니다.', { n: m.lap })),
      h('label', { class: 'role-pick' }, t('추가로 허락할 횟수'), input),
      warn(t('반복할 때마다 AI 사용량이 늘어납니다.')));
    const more = btn('extend', t('횟수 추가'), () => {
      if (!input.reportValidity()) return;
      if (!confirmHigh) {
        more.textContent = t('{n}번 더 허락하고 계속', { n: input.value });
        confirmHigh = true;
      } else act('extend', { run, revision, extra: input.valueAsNumber, confirmHigh });
    }, true);
    input.addEventListener('input', () => { confirmHigh = false; more.textContent = t('횟수 추가'); });
    footer.replaceChildren(btn('continue', t('현재 결과로 계속'), () => act('continue', { run, revision })), more);
  }
  const resuming = () => state.view?.state === 'paused';
  const scope = () => resuming() ? { run: state.view.id, ...(change ? { change } : {}) } : {};
  async function load(quiet = false) {
    const id = ++ticket;
    clearTimeout(timer);
    if (!quiet) {
      body.replaceChildren(detail(t('현재 실행과 담당 정보를 확인하고 있습니다.')));
      footer.replaceChildren();
      confirmHigh = false;
    }
    try {
      const out = await post('review', scope());
      if (!active() || id !== ticket || busy) return;
      if (!out?.ok) return fail(out);
      if (!quiet || review?.seen !== out.seen) {
        if (review?.seen !== out.seen) startFresh = false;
        review = out;
        drafts.clear();
        redraw();
      }
      if (out.roles.some(r => r.line)) timer = setTimeout(() => load(true), 2200);
    } catch (error) { if (id === ticket) fail(error); }
  }

  function choices(row) {
    const swap = (a) => { change = { role: row.role, ai: { ...change.ai, ...a } }; load(); };
    const picker = (name, values, pick) => h('select', {
      'aria-label': name, on: { change: ev => pick(ev.target.value) },
    }, values.map(([value, label, selected]) => h('option', { value, selected }, label)));
    const ai = row.ai;
    const fields = [
      detail(t('이번 실행에서 남은 일만 바꿉니다. 원래 설계는 유지합니다.')),
      h('div', { class: 'role-head' },
        picker(t('실행 방식'), modes.map(([v, name]) => [v, name, ai.mode === v]), mode => swap({ mode })),
        picker(t('프로그램'), Object.entries(TURN_ENGINES).map(([v, a]) => [v, a.app, ai.engine === v]), engine => swap({ engine }))),
    ];
    if (ai.mode === 'existing') {
      fields.push(h('label', { class: 'role-pick' }, t('연결할 대화창'), picker(t('연결할 대화창'),
        [['', t('대화창을 선택하세요.'), !row.live], ...(row.choices ?? []).map(c => [c.ref, chatCall(c), change.ref === c.ref])],
        ref => { change.ref = ref; load(); })));
    }
    if (ai.mode === 'new' && !row.live) {
      fields.push(row.line ? [
        detail(t('새 대화창에서 채워진 글을 보내세요. 연결이 확인되면 여기에 대화 이름이 나옵니다.')),
        h('textarea', { readonly: true, rows: 3, value: row.line, 'aria-label': t('연결 문구'), on: { click: ev => ev.target.select() } }),
      ] : btn('open', t('새 대화창 열기'), () => act('open', { role: row.role, engine: ai.engine, run: state.view.id })));
    }
    return fields;
  }

  const modes = [['background', t('백그라운드 AI')], ['existing', t('기존 대화창')], ['new', t('새 대화창')]];
  const payments = { plan: t('구독 사용량'), key: t('API 사용 요금 청구'), unknown: t('요금 방식 확인 필요') };
  const all = steps => steps.flatMap(step => [step, ...all(step.inside ?? []), ...all(step.then ?? []), ...all(step.else ?? [])]);
  // 사용자가 안내를 펼쳐도 연결이나 전송을 시작하지 않는다. 키는 AIC에서 받지 않는다.
  function introduceAiAkiv(expanded) {
    const link = (label, href) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label);
    return h('details', { class: 'run-ak', 'data-run-detail': 'help:aiakiv', open: expanded.has('help:aiakiv') },
      h('summary', null,
        h('span', null, t('AI가 AiAkiv에 중요한 내용을 자동으로 기록해 두면 오래전 작업도 쉽게 이어 갈 수 있습니다.')),
        h('b', { class: 'run-show' }, t('연결 방법 보기')),
        h('b', { class: 'run-hide' }, t('연결 방법 접기'))),
      detail(t('사용하는 AI 앱에서 두 방법 중 하나를 선택하세요. AIC는 이 메모를 AiAkiv로 보내지 않습니다.')),
      h('p', null, h('strong', null, t('프로젝트 키로 연결')), ' ',
        link(t('AiAkiv 콘솔의 프로젝트 키 관리'), 'https://app.aiakiv.com/app/?view=project.keys'),
        t('에서 프로젝트를 선택해 API 키를 발급받으세요. AI 앱의 연결 설정에 키를 등록하고 대화나 작업 지시에는 넣지 마세요.')),
      h('p', null, h('strong', null, t('작업 폴더로 연결')), ' ',
        t('해당 폴더에서 터미널을 열고 '), h('code', null, 'npx aiakiv bind'),
        t('를 실행한 뒤 AI 앱과 프로젝트를 선택하세요.'), ' ',
        link(t('폴더 설정 안내'), 'https://www.aiakiv.com/docs/folder-binding')),
      h('p', { class: 'run-ak-example' }, h('strong', null, t('연결한 AI에게 이렇게 요청하세요')),
        t('“작업을 마칠 때마다 프로젝트를 확인하고 중요한 내용을 자동으로 기록해 줘. 작업과 루틴, 역할, 단계, 대상별로 태그를 붙이고 태그가 모두 맞는 기록만 찾아 줘.”')));
  }
  function runValue(value) {
    if (typeof value === 'boolean') return value ? t('예') : t('아니요');
    if (Array.isArray(value)) return value.length ? value.join(', ') : t('빈 목록');
    return value === '' ? t('빈 문자열') : String(value);
  }
  function localReview(labels, expanded, updateValues) {
    const local = review.local;
    if (!local) return null;
    const kept = Object.entries(local.kept);
    const hasNotes = local.notes.length || kept.length;
    const names = new Map(review.plan.roles.map(r => [r.key, r.name]));
    const entries = h('div', { class: 'run-notes' });
    const populate = () => {
      if (entries.childElementCount) return;
      for (const [key, value] of kept) entries.append(h('div', null,
        h('strong', null, key), h('p', null, runValue(value))));
      for (const n of local.notes) {
        const role = names.get(n.role), task = labels.get(n.step);
        const name = [role, role !== task && task, n.item].filter(Boolean).join(' / ');
        entries.append(h('div', null, h('strong', null, name), ' ',
          h('small', null, new Date(n.at).toLocaleString(dateLocale())), h('p', null, n.text)));
      }
    };
    const opened = expanded.has('local:notes');
    const caption = () => startFresh ? t('이전 내용 없이 시작합니다.')
      : t('작업 메모 {notes}개와 저장한 값 {values}개 보기', { notes: local.notes.length, values: kept.length });
    if (opened) populate();
    return h('section', { class: 'run-local' },
      h('p', null, local.onDisk
        ? t('AIC는 작업 메모를 이 컴퓨터에 파일로 저장합니다. 같은 책상이 같은 대상을 다시 맡을 때만 전달합니다.')
        : t('AIC를 닫을 때까지 같은 책상과 대상의 메모를 유지합니다.')),
      hasNotes ? h('details', { 'data-run-detail': 'local:notes', open: opened,
        on: { toggle: e => { if (e.target.open) populate(); } } },
        h('summary', null, caption()),
        !resuming() && h('label', null,
          h('input', { type: 'checkbox', 'data-run-fresh': '', checked: startFresh, on: { change: ev => {
            startFresh = ev.target.checked;
            ev.target.closest('details').querySelector('summary').textContent = caption();
            updateValues();
          } } }), t('저장한 메모와 값을 초기화하고 새로 시작')),
        entries) : null,
      !resuming() && introduceAiAkiv(expanded));
  }
  function redraw() {
    if (!active() || !review) return;
    const scroll = body.scrollTop, focus = document.activeElement?.dataset.homeField;
    const expanded = new Set([...body.querySelectorAll('details[open]')].map(d => d.dataset.runDetail));
    const { plan, roles } = review;
    title.textContent = resuming() ? t('다시 실행할 내용 확인') : t('실행할 내용 확인');
    const steps = all(plan.steps);
    const labels = new Map(steps.map(s => [s.key, s.title ?? s.name ?? s.why]));
    const order = (list) => list.flatMap(s => {
      const about = s.do === 'if' ? (s.when.ask ?? s.when.map(x => [x.var, x.is, JSON.stringify(x.to)].join(' ')).join(s.join === 'any' ? ' / ' : ', '))
        : s.do === 'loop' ? s.conditions.map(c => c.text).join(', ')
        : s.do === 'for' ? String(s.each ?? s.count)
        : s.do === 'set' ? JSON.stringify(s.to) : '';
      return [
        h('li', { class: 'run-order' }, h('strong', null, labels.get(s.key)),
          s.laps && ' ' + t('최대 {n}회', { n: s.laps }),
          about && detail(about),
          s.inside && h('ol', null, order(s.inside)),
          s.then && [detail(t('예일 때')), h('ol', null, order(s.then))],
          s.else?.length ? [detail(t('아니요일 때')), h('ol', null, order(s.else))] : null),
      ];
    });
    const values = h('div', { class: 'run-values' });
    const updateValues = () => {
      const saved = resuming() ? state.view.values : startFresh ? {} : review.local?.kept ?? {};
      values.replaceChildren(...plan.vars.map(v => {
        const value = Object.hasOwn(saved, v.name) ? saved[v.name] : v.first;
        return detail(v.name, '  ', value === undefined ? '' : runValue(value), v.keep && t(' (완료하면 다음 실행에도 유지)'));
      }));
    };
    updateValues();
    const list = [h('h3', null, plan.title), h('p', null, plan.goal), plan.rules && detail(plan.rules),
      h('details', { 'data-run-detail': 'order', open: expanded.has('order') },
        h('summary', null, t('작업 순서와 조건, 전달할 값')),
        h('ol', null, order(plan.steps)), values), localReview(labels, expanded, updateValues)];
    if (review.conflict) list.push(warn(t('동시에 일하는 역할은 서로 다른 대화창을 선택하세요.')));
    if (roles.some(r => r.ai.mode !== 'background'))
      list.push(detail(t('앞선 대화가 결과에 영향을 줄 수 있고 보낸 자료는 대화에 남을 수 있습니다. 앱의 권한과 요금은 해당 대화창에서 확인하세요.')));
    if (review.files?.length) list.push(detail(t('이번 실행에서 저장한 파일'), '  ', review.files.join(', ')));
    if (review.uncertain) list.push(h('label', { class: 'run-warning' },
      h('input', { type: 'checkbox', checked: checkedFiles, on: { change: ev => { checkedFiles = ev.target.checked; controls(); } } }),
      t('저장 여부가 불확실합니다. 폴더를 확인했고 같은 파일이 없을 때만 다시 저장합니다.')));
    for (const row of roles) {
      const role = plan.roles.find(r => r.key === row.role);
      const jobs = steps.filter(s => (s.when?.role ?? s.role) === role.key);
      const app = TURN_ENGINES[row.ai.engine].app;
      const bg = row.ai.mode === 'background', recordRole = role.part === 'record';
      const replace = change?.role === role.key;
      const section = [
        h('div', { class: 'role-head' }, h('strong', null, role.name), h('span', null, app),
          h('span', { class: 'role-note' }, modes.find(([key]) => key === row.ai.mode)[1]),
          bg && h('span', { class: 'role-note' }, [row.model, row.effort, payments[row.pays ?? 'unknown']].filter(Boolean).join(', '))),
        replace ? choices(row) : null,
        !bg && row.live && detail(t('연결한 대화창'), '  ', chatCall(row.live), '  ', turnChatFacts(row.live)),
        h('p', null, role.about),
        jobs.map(job => {
          const s = job.when ?? job;
          const from = s.uses?.map(k => labels.get(k) ?? k).join(', ');
          return [job.title !== role.name && h('b', null, job.title),
            (s.does && s.does !== role.about || s.ask) && detail(s.does ?? s.ask),
            from && detail(t('받는 내용은 {inputs}입니다.', { inputs: from })),
            s.conditions && detail(t('반복 안의 작업 결과와 지난 판단을 받습니다.'))];
        }),
      ];
      if (row.problem) {
        section.push(warn(bg ? (row.problem === 'model' ? t('이 모델이나 강도를 사용할 수 없습니다. 담당 AI를 다시 확인하세요.') : turnWakeHelp('background_' + row.problem, app))
          : t('먼저 이 역할의 대화창을 연결하세요.')));
        if (!bg && !resuming()) section.push(btn('link-' + role.key, t('대화창 연결'), () => { connectRole = role.key; close(); }));
      }
      if (resuming() && !replace)
        section.push(btn('change-' + role.key, t('담당 변경'), () => {
          change = { role: role.key, ai: { engine: row.ai.engine, mode: bg ? 'existing' : 'background' } };
          load();
        }));
      if (bg || recordRole) {
        const kind = recordRole ? 'record' : 'task';
        const was = drafts.has(role.key);
        if (!was) drafts.set(role.key, { kind, draft: backgroundChoice(kind, role.permissions, row.allow) });
        const { draft } = drafts.get(role.key);
        const granted = [draft.webSearch && t('웹 검색'), draft.webFetch && t('웹페이지 읽기'),
          draft.read && t('폴더 읽기'), draft.save && t('파일 저장')].filter(Boolean);
        const request = role.permissions;
        const requested = [request?.webSearch && t('웹 검색'), request?.webFetch && t('웹페이지 읽기'),
          request?.readFolder && t('폴더 읽기'), request?.save && t('파일 저장')].filter(Boolean);
        const summary = granted.length ? t('허락할 항목은 {items}입니다.', { items: granted.join(', ') })
          : recordRole ? t('저장할 폴더를 확인하고 파일 저장을 허락하세요.')
          : requested.length ? t('{items} 요청을 검토할 수 있습니다. 현재 허락한 항목은 없습니다.', { items: requested.join(', ') }) : t('추가 권한 없음');
        section.push(h('details', { 'data-run-detail': role.key, open: expanded.has(role.key) || !was && (recordRole || granted.length > 0) },
          h('summary', null, summary),
          backgroundPermissionFields({ kind, name: role.name, app, requested: request, draft, busy, redraw, invalidate: controls, warning: false,
            checkFolder: folder => api(routinePath(record, role.key), { method: 'POST', body: JSON.stringify({ action: 'check-folder', folder }), waitNote: false }) })));
      }
      list.push(h('section', { class: 'run-role', 'data-run-role': role.key, 'data-engine': row.ai.engine }, section));
    }
    if (roles.some(row => row.ai.mode === 'background')) list.splice(3, 0, warn(t('권한 문제로 이 역할의 작업이 멈출 수 있습니다.'), ' ',
      t('AIC에서 허락해도 AI 앱이 추가 확인을 요구하거나 접근을 거절할 수 있습니다. 백그라운드에서는 추가 확인에 답할 수 없습니다. 작업 중에 직접 허락하려면 대화창을 선택하세요.')));
    body.replaceChildren(h('div', null, list));
    controls();
    body.scrollTop = scroll;
    if (change && !focus && !scroll) body.querySelector('[data-run-role="' + CSS.escape(change.role) + '"]')?.scrollIntoView({ block: 'start' });
    if (focus) body.querySelector('[data-home-field="' + CSS.escape(focus) + '"]')?.focus({ preventScroll: true });
  }
  function controls() {
    if (!active() || !review) return;
    const permissions = [...drafts].map(([role, { kind, draft }]) => ({ role, allow: backgroundSelection(kind, draft) }));
    const disabled = review.conflict || review.roles.some(r => r.problem) || permissions.some(item => !item.allow) || review.uncertain && !checkedFiles;
    const missing = review.roles.find(r => r.problem)?.role ?? permissions.find(p => !p.allow)?.role;
    const reveal = () => {
      const section = body.querySelector('[data-run-role="' + CSS.escape(missing) + '"]');
      const details = section?.querySelector('details');
      if (details) details.open = true;
      section?.scrollIntoView({ block: 'start' });
      section?.querySelector('select, button, input')?.focus({ preventScroll: true });
    };
    const go = () => {
      if (!active() || busy || disabled) return;
      if (review.high && !confirmHigh) { confirmHigh = true; controls(); return; }
      act(resuming() ? 'retry' : 'start', { ...scope(), seen: review.seen, permissions, confirmHigh, checkFile: checkedFiles,
        ...(!resuming() && startFresh ? { startFresh: true } : {}) });
    };
    footer.replaceChildren(h('span', { class: 'run-cost' }, t('AI 최대 {n}회', { n: review.calls }),
      review.high && warn(t('반복이 많아 사용량이 늘어날 수 있습니다.'))),
      missing ? btn('required', t('{name} 확인', { name: review.plan.roles.find(r => r.key === missing)?.name }), reveal)
        : btn('refresh', t('다시 불러오기'), load.bind(null, false)),
      btn('start', review.high && !confirmHigh ? t('사용량 확인') :
        resuming() ? t('확인하고 다시 시도') : t('확인하고 시작'), go, true, disabled));
  }
  void init();
  return promise;
}

function openRoutineDialog(params) {
  if (!routineLocal()) return { ok: false, summary: t('이 컴퓨터에서 설계창을 연 뒤 다시 선택하세요.') };
  if (document.querySelector('[aria-modal="true"]:not([hidden])')) return { ok: false, summary: t('열려 있는 창을 먼저 닫으세요') };
  if (typeof params?.record !== 'string' || !params.record || typeof params.role !== 'string' || !params.role) return { ok: false };
  const path = routinePath(params.record, params.role);
  const generation = screenGen;
  const box = h('dialog', { 'aria-modal': 'true', 'aria-labelledby': 'routineHeading', 'data-routine-dialog': 'role' });
  const title = h('h2', { id: 'routineHeading', tabindex: '-1' }, t('담당 설정'));
  const body = h('div', { class: 'role-body' });
  const footer = h('div', { class: 'role-actions' });
  const note = h('div', { class: 'role-error', role: 'alert' });
  const u = { busy: false, chat: '' };
  let result = { ok: true, closed: true }, timer, state, message = '', count = 0;
  const fresh = () => box.open && generation === screenGen && routineLocal();
  const detail = (...children) => h('p', { class: 'role-note' }, ...children);
  const action = (name, text, fn, disabled = false) => button(text, fn, name === 'choose' ? 'btn primary' : 'btn', { disabled: u.busy || disabled, 'data-routine-action': name, 'data-home-field': 'role-' + name });
  const finish = (out) => { result = out; box.close(); };
  const close = () => button(t('닫기'), () => box.close(), 'btn', { 'data-routine-action': 'close' });
  box.append(h('header', null, title, close()), body, note, footer);
  document.body.append(box);
  box.showModal();
  routineDialog = box;
  title.focus();
  const answer = new Promise((resolve) => box.addEventListener('close', () => {
    clearTimeout(timer);
    if (routineDialog === box) routineDialog = null;
    box.remove();
    resolve(result);
  }, { once: true }));
  const fail = (e) => {
    if (!box.open) return;
    u.busy = false;
    clearTimeout(timer);
    state = null;
    body.replaceChildren();
    note.textContent = ({
      routine_changed: t('설계나 담당 정보가 달라졌습니다. 다시 불러와 확인하세요.'),
      routine_parallel: t('동시에 일하는 역할은 서로 다른 대화창을 선택하세요.'),
      routine_storage: t('이 컴퓨터에 담당 설정을 저장할 수 없습니다. 데이터 폴더를 확인하세요.'),
    })[e?.reason] ?? (e?.summary || e?.message || t('담당 정보를 불러올 수 없습니다.'));
    footer.replaceChildren(action('refresh', t('다시 불러오기'), () => load(true)));
  };
  const postChoice = (action, fields) => api(path, { method: 'POST', body: JSON.stringify({ action, seen: state.seen, ...fields }), waitNote: false });
  async function send(action, fields = {}) {
    if (!fresh() || u.busy) return;
    u.busy = true;
    clearTimeout(timer);
    redraw();
    try {
      const out = await postChoice(action, fields);
      if (!box.open) return;
      if (!out.ok) return fail(out);
      if (action !== 'open') return finish({ ok: true, changed: true });
      message = out.opened ? t('새 대화창에서 채워진 글을 보내세요. 연결이 확인되면 여기에 대화 이름이 나옵니다.') : t('앱을 열지 못했습니다. 직접 연 새 대화창에 아래 글을 붙여 넣고 보내세요.');
      u.busy = false;
      await load();
    } catch (e) { fail(e); }
  }
  async function load(force = false) {
    if (!fresh()) { box.close(); return; }
    clearTimeout(timer);
    const ticket = ++count;
    if (!state) body.replaceChildren(detail(t('담당 정보를 확인하고 있습니다.')));
    note.textContent = '';
    try {
      const out = await api(path + (force ? '&fresh' : ''), { waitNote: false });
      if (!fresh() || ticket !== count || u.busy) return;
      if (!out.ok) return fail(out);
      const r = out.plan.roles.find((r) => r.key === out.role);
      if (!r || r.ai.mode === 'background') return fail({ reason: 'routine_changed' });
      const changed = out.seen !== state?.seen;
      if (changed) u.chat = out.selected ?? '';
      if (out.line) timer = setTimeout(load, 2000);
      if (state?.line && out.line && !changed) return;
      state = { ...out, r };
      redraw();
    } catch (e) { fail(e); }
  }
  function redraw() {
    if (!box.open || !state) return;
    const focused = document.activeElement?.dataset.homeField;
    const y = body.scrollTop;
    const engine = state.r.ai.engine;
    const app = TURN_ENGINES[engine].app;
    box.dataset.engine = engine;
    const reload = action('refresh', t('다시 불러오기'), () => load(true));
    const { r, plan, chats, line, selected, assigned } = state;
    const existing = r.ai.mode === 'existing';
    const current = chats.find((c) => c.ref === u.chat);
    const connected = current && current.ref === selected;
    title.textContent = t('{name} 대화창 연결', { name: r.name });
    const controls = [];
    const content = [
      h('div', { class: 'role-head' }, h('strong', null, app), existing ? t('기존 대화창') : t('새 대화창')),
      h('p', null, r.about),
    ];
    const jobs = [];
    const names = new Map();
    const walk = (steps) => {
      for (const step of steps) {
        if (step.do === 'task') names.set(step.key, step.title);
        const work = step.do === 'if' ? step.when : step;
        if (work.role === r.key) jobs.push({ title: step.title, work });
        for (const child of [step.inside, step.then, step.else]) if (child) walk(child);
      }
    };
    walk(plan.steps);
    const descriptions = jobs.map(({ title, work }) => {
      const about = work.does ?? work.ask ?? work.conditions.map((c) => c.text).join(', ');
      const inputs = work.uses?.map((key) => names.get(key) ?? key).join(', ');
      const summary = [title !== r.name ? h('strong', null, title) : null, about !== r.about ? h('div', null, about) : null,
        inputs ? detail(t('받는 내용은 {inputs}입니다.', { inputs })) : null];
      return summary.some(Boolean) ? h('li', null, ...summary) : null;
    }).filter(Boolean);
    if (descriptions.length) content.push(h('ul', { class: 'role-jobs' }, descriptions));
    content.push(detail(t('이 대화는 이 컴퓨터에서 현재 설계에만 연결합니다. 연결해도 임무나 자료를 보내지 않습니다.')));
    content.push(detail(t('앞선 대화가 결과에 영향을 줄 수 있고 보낸 자료는 대화에 남을 수 있습니다. 앱의 권한과 요금은 해당 대화창에서 확인하세요.')));
    if (existing) {
      content.push(h('label', { class: 'role-pick' }, t('연결할 대화창'), h('select', { disabled: u.busy || !chats.length, 'data-routine-chat': '', 'data-home-field': 'role-chat',
        on: { change: (e) => {
          u.chat = e.target.value;
          redraw();
        } } },
        h('option', { value: '', selected: !current }, chats.length ? t('열려 있는 대화에서 고르기') : t('고를 수 있는 열린 대화가 없습니다')),
        chats.map((c) => h('option', { value: c.ref, selected: c.ref === u.chat }, [chatCall(c), chatAway(c), c.discussion || c.state === 'busy' ? t('다른 일을 하는 중') : c.state === 'stuck' ? t('깨울 수 없음') : null].filter(Boolean).join(', '))))));
    } else if (line) {
      content.push(h('p', { role: 'status' }, message || t('새 대화창에서 아래 글을 보내세요. 연결을 기다리고 있습니다.')),
        h('textarea', { readonly: true, rows: 4, value: line, 'data-routine-line': '', 'aria-label': t('붙여 넣을 글: {name}', { name: app }), on: { click: (event) => event.target.select() } }),
        detail(t('연결 문구는 15분 동안 한 번만 쓸 수 있습니다. 창을 닫아도 연결을 기다립니다.')));
    } else if (!assigned) {
      content.push(detail(t('새 대화창을 열고 채워진 글을 보내세요. 열리지 않으면 직접 붙여 넣을 글을 보여 드립니다.')));
      controls.push(action('open', t('새 대화창 열기'), () => send('open')));
    }
    if (current) content.push(h('p', { 'data-routine-current': '' }, connected ? t('연결한 대화창') : t('선택한 대화창'), '  ', chatCall(current)), detail(turnChatFacts(current)));
    if (current && (current.state !== 'ready' || current.discussion)) content.push(h('p', {class:'warn-text'}, t('다른 일을 하고 있거나 대화를 깨울 수 없어 이 단계에서 기다릴 수 있습니다.')));
    if (assigned && !selected) content.push(h('p', { class: 'warn-text' }, t('선택한 대화창이 닫혀 있습니다. 같은 대화창을 다시 열어 주세요.')));
    if (assigned || line) controls.unshift(action('clear', line ? t('연결 취소') : t('이 역할의 선택 지우기'), () => send('clear')));
    if (existing) controls.push(action('choose', t('선택 저장'), () => send('choose', { chat: u.chat }), !current));
    body.replaceChildren(...content);
    footer.replaceChildren(reload, ...controls);
    if (focused) box.querySelector(`[data-home-field="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    body.scrollTop = y;
  }
  void load();
  return answer;
}
/** 강도의 이름. 모르는 값은 그대로 보인다. */
const effortName = (effort) => new Map([['low', t('낮음')], ['medium', t('보통')], ['high', t('높음')], ['xhigh', t('아주 높음')], ['max', t('최대')], ['ultra', t('울트라')]]).get(effort) ?? effort;
/** 고른 모델과 강도. 모델의 이름을 코어도 확인 창도 아직 읽지 못했으면 id 를 보인다. */
const turnRunPicks = (run) => [run.model && (run.modelName ?? turnChats.runs.find((r) => r.app === run.app)?.models.find((m) => m.id === run.model)?.name ?? run.model), run.effort && effortName(run.effort)].filter(Boolean);
function turnPermissionHelp(app, allowed, note = '') {
  const again = t('역할의 권한과 폴더를 확인하고 다시 시도하세요.');
  if (allowed === null) return [t('이 역할의 허락이 취소되었습니다.'), again];
  if (note.includes('model or effort')) return [t('{app}에서 선택한 모델이나 강도를 사용할 수 없습니다.', { app }), t('해당 모델을 사용할 수 있는지 확인하세요.')];
  if (note.includes('could not turn off') || note.includes('could not check which tools')) {
    return [t('{app}의 도구를 허락한 범위로 제한할 수 있는지 확인하지 못했습니다.', { app }), t('앱 버전을 확인하거나 대화창을 선택해 새 토론을 시작하세요.')];
  }
  if (note.includes('could not be verified')) return [t('{app}에서 웹 검색과 웹페이지 읽기를 사용할 수 있는지 확인하지 못했습니다.', { app }), t('웹 권한을 끄고 다시 시도하거나 대화창을 선택해 새 토론을 시작하세요.')];
  const features = [note.includes('WebSearch') && t('웹 검색'), note.includes('WebFetch') && t('웹페이지 읽기'),
    /mcp__aic__(list_files|read_file|search_files)/.test(note) && t('지정한 폴더 읽기')].filter(Boolean);
  if (features.length) return [t('{app}에서 {features} 요청을 거절했습니다.', { app, features: features.join(', ') }), t('해당 권한을 확인하고 다시 시도하세요.')];
  return [t('{app}에서 허락한 범위로 작업을 계속할 수 없습니다.', { app }), again];
}
/** 백그라운드 AI 가 차례를 마치지 못한 까닭과, 다시 하기 전에 할 일. */
const turnRunCause = ({ cause, app, allowed, note }) => ({
  permission: turnPermissionHelp(app, allowed, note),
  limit: [t('{app} 사용 한도를 모두 썼습니다.', { app: app === 'Codex' ? app : 'Claude' }), t('한도가 풀린 뒤에 [다시 하기] 를 누르세요.')],
  login: [t('{app} 에 로그인되어 있지 않습니다.', { app }), t('{app} 에 로그인한 뒤에 [다시 하기] 를 누르세요.', { app })],
  account: [t('시작한 뒤에 {app} 의 계정이나 요금을 내는 방법이 바뀌었습니다.', { app: app === 'Codex' ? app : 'Claude' }), t('[다시 하기] 를 누르면 지금 계정으로 이어 갑니다.')],
  missing: [t('이 컴퓨터에서 {app} 를 실행할 수 없습니다.', { app }), t('{app} 를 설치했는지 확인한 뒤에 [다시 하기] 를 누르세요.', { app })],
}[cause] ?? [t('답을 저장하지 못하고 끝났습니다.'), t('[다시 하기] 를 누르면 이 차례를 다시 합니다.')]);
/** [시작] 이나 [다시 하기] 를 누르면 드는 값을 내는, engine 마다의 방법. 시작한 뒤에 로그인이 바뀌었으면 지금의 것이다. */
const turnRunPays = (v) => ({ ...v.background.pays, ...v.background.now });
/** 시작한 뒤에 로그인이 바뀌었고 API 요금이 들면 [다시 하기] 앞에 알린다. */
const turnPaysNow = (v, { app, cause }) => (v.background.now?.[turnEngine(app)] || cause === 'account' ? { key: t('지금 로그인은 답할 때마다 API 요금이 청구됩니다.'), unknown: t('지금 로그인은 API 요금이 청구될 수 있습니다.') }[turnRunPays(v)[turnEngine(app)]] ?? null : null);
/** 백그라운드에서 답하는 중이라는 글과 앱, 모델, 강도, 흐른 시간. 원격 사람에게는 앱만 온다. */
const turnRunText = (run) => t('{name} 역할이 백그라운드에서 답하는 중 ({detail})', { name: run.name, detail: [run.app, ...turnRunPicks(run), run.since ? spanText(Date.now() - run.since) : null].filter(Boolean).join(', ') });

/** 깨울 수 없는 까닭과 할 일. note 는 코어의 까닭(watch_missing, codex_ 나 background_ 로 시작하는 상태)이고, app 은 background_ 일 때 그 참가자의 앱이다. */
function turnWakeHelp(note, app) {
  if (note?.startsWith('background_')) {
    if (note === 'background_signed_out') return app === 'Codex' ? t('Codex 에 로그인되어 있지 않습니다. Codex 앱에서 로그인하거나 터미널에서 codex login 을 실행하세요.') : t('Claude Code 에 로그인되어 있지 않습니다. 터미널에서 claude 를 켜서 로그인하세요.');
    if (note === 'background_unchecked') return t('{app} 의 로그인이나 모델을 확인하지 못했습니다. 잠시 뒤에 다시 하거나 열려 있는 대화를 고르세요.', { app });
    return t('이 컴퓨터에서 {command} 명령을 찾지 못했습니다. {app} 를 설치하거나 열려 있는 대화를 고르세요.', { command: turnEngine(app), app });
  }
  if (note === 'watch_missing') return t('지금 그 대화창을 깨울 방법이 없습니다. 그 대화창에 "이 AIC 작업을 열고, 필요하면 aic watch 를 켜 줘" 라고 말하세요.');
  if (note === 'codex_connecting') return t('Codex 에 알림을 보내는 연결을 확인하는 중입니다. 잠시 기다리세요.');
  return t('Codex 에 알림을 보내는 연결이 없거나 끊겼습니다. 그 대화창에 "AIC 연결을 다시 확인해 줘" 라고 말하세요.');
}

/** 새 요청이면 확인 창을 한 번 스스로 연다. 닫은 요청은 띠의 [열기] 로 연다. 시작했거나 없어졌으면 창을 닫는다. */
function renderTurns() {
  if (turnPress.on) {
    turnPress.wanted = true;
    return;
  }
  turnPress.wanted = false;
  const v = turnsNow;
  if (turnUi.id !== (v?.id ?? null)) {
    turnUi = turnUiFor(v?.id ?? null);
    // 열려 있던 창의 요청이 다른 것으로 바뀌어도 새로 나타난 것이다
    if (!turnDialog.hidden) {
      holdTurnStart();
      if (!turnOpen && v?.state === 'waiting') {
        readTurnTalks();
        readTurnTeams();
      }
    }
  }
  if (turnUi.errorAt && turnUi.errorAt !== turnStateKey(v)) {
    turnUi.error = '';
    turnUi.errorAt = null;
  }
  // 조용한 시간은 흐르기만 해도 바뀐다. 도는 동안만 30초마다 다시 읽는다
  if (v?.state === 'running' && !turnTimer) turnTimer = setInterval(() => refreshTurns(), 30_000);
  else if (v?.state !== 'running' && turnTimer) {
    clearInterval(turnTimer);
    turnTimer = null;
  }
  // 창을 연 사이에 토론이 생겼거나 처음 화면으로 갔다
  const live = v?.state === 'waiting' || v?.state === 'running';
  if (turnOpen && (live || !homeEl.hidden)) {
    if (live && !turnOpen.busy) setStatus(turnOpen.talk.more?.trim() ? t('그사이 이 작업에 다른 토론이 생겨 창을 닫았습니다. 적던 말씀은 같은 주제로 창을 다시 열면 나옵니다') : t('그사이 이 작업에 다른 토론이 생겨 창을 닫았습니다'), true);
    hideDiscussion();
  }
  renderTurnBand();
  // 커서 줄의 글은 토론이 도는지에 따라 다르다
  renderCursorNote();
  renderTalkDialog();
  if (turnSave && homeEl.hidden) return renderTeamSave();
  turnSave = null;
  if (turnOpen) return renderDiscussion();
  const waiting = v?.state === 'waiting' && !v.limited && homeEl.hidden;
  if (!waiting) turnDialog.hidden = true;
  else if (!turnDialog.hidden) renderTurnDialog();
  // 읽는 창 밑에서 열리면 Esc 한 번에 보지 못한 창까지 닫힌다. 그 창을 닫으면 연다
  else if (!turnClosed(v) && talkDialog.hidden) openTurnDialog();
}

/** 함께 작업인가. 원격 사람에게는 코어가 make 대신 joint 표시와 끝난 상태만 준다. */
const turnJoint = (v) => Boolean(v?.make || v?.joint);

/** 끝난 까닭(turn-taking.md 7절). */
function turnEndText(v) {
  if (turnJoint(v) && v.reason !== 'work_gone') return jointEndText(v);
  const result = t('결과는 토론을 진행한 대화창에 나옵니다.');
  // 끝맺는 글 없이 끝나면 사람만 정할 것이 질문함에 없고 AI 의 글에만 남아 있다
  const left = v.round > 0 ? ` ${t('내가 정할 것이 AI 의 글에 남아 있을 수 있습니다.')}` : '';
  if (v.reason === 'agreed') return `${t('모두 합의하고 끝났습니다.')} ${result}`;
  if (v.reason === 'finished') return `${t('결론을 쓰고 끝났습니다. 모두가 합의한 것은 아닙니다.')} ${result}`;
  const runs = turnRuns(v);
  if (v.reason === 'stopped') return (runs.length ? t('멈췄습니다. 더 깨우지 않고 백그라운드 AI 도 껐습니다. 대화창에서 일하는 AI 는 그 대화창에서 멈추세요.') : t('멈췄습니다. 더 깨우지 않습니다. 지금 일하는 AI 는 그 대화창에서 멈추세요.')) + left;
  // 백그라운드 AI 만 참가했으면 볼 대화창은 진행한 것 하나다. 모두 빠졌으면 까닭이 따로 나온다
  if (v.reason === 'no_answer' && runs.length && (v.limited || v.members.every((m) => m.background || m.dropped === 'person'))) {
    return (v.limited || !turnPresent(v).length ? t('오랫동안 답이 없어 끝났습니다.') : t('오랫동안 답이 없어 끝났습니다. 토론을 진행한 대화창이 멈춰 있는지 보세요.')) + left;
  }
  if (v.reason === 'no_answer') return t('오랫동안 답이 없어 끝났습니다. AI 대화창이 멈춰 있는지 보세요.') + left;
  return t('작업을 휴지통으로 옮겼거나 저장소를 뺀 뒤 끝났습니다.');
}

/** 함께 작업이 끝난 까닭(joint-work.md). 고친 것이 남아 있는지와 마지막 변경을 확인했는지를 적는다. */
function jointEndText(v) {
  if (v.reason === 'stopped') return t('멈췄습니다. 더 깨우지 않습니다. 이미 고친 것은 그대로 있습니다. 지금 일하는 AI 는 그 대화창에서 멈추세요.');
  if (v.reason === 'no_answer') return t('오랫동안 답이 없어 끝났습니다. 이미 고친 것은 그대로 있습니다. AI 대화창이 멈춰 있는지 보세요.');
  const { outcome } = v.make ?? v.joint;
  if (outcome === 'checked') return t('작업을 끝냈습니다. 마지막 변경까지 다른 AI 가 확인했습니다.');
  if (outcome === 'unchanged') return t('바뀐 것 없이 끝났습니다.');
  // 확인하지 못한 것은 [처음 말씀 보기] 의 창에 있다. 적은 것이 없거나 창을 열 수 없으면(원격 사람, 말이 없는 작업) 그곳을 가리키지 않는다
  return v.talk?.result?.unchecked ? t('작업을 끝냈지만 확인하지 못한 것이 있습니다. 처음 말씀 보기에서 읽을 수 있습니다.') : t('작업을 끝냈지만 확인하지 못한 것이 있습니다. 결론을 읽어 보세요.');
}

/** 도는 함께 작업에서 누가 무엇을 하는가와, 지금까지 바뀐 횟수. 원격 사람에게는 코어가 make 를 주지 않는다. */
function jointNow(v) {
  const names = turnNames(v.members.filter((m) => v.waiting.includes(m.name)));
  return [
    !v.waiting.length
      ? t('진행하는 대화가 직접 고치거나 다음 차례를 정하는 중입니다.')
      : v.make.task === 'make' ? t('고치는 AI: {names}', { names }) : t('확인하는 AI: {names}', { names }),
    ...(v.make.change > 0 ? [v.make.checked
      ? t('지금까지 {count}번 바뀌었고, 마지막 변경은 확인했습니다.', { count: v.make.change })
      : t('지금까지 {count}번 바뀌었고, 아직 남은 확인이 있습니다.', { count: v.make.change })] : []),
  ];
}

/** 막 시작해 아직 새 글이 없는 동안의 말. 진행하는 대화창만 보고 있으면 조용해서 시작되지 않은 것 같다(rawdev 2026-12-25). */
function turnJustStarted(v) {
  if (v.state !== 'running' || v.round > 1) return null;
  if (turnJoint(v)) return (v.make ? v.make.change === 0 : v.waiting.length > 0) ? t('작업을 시작했습니다. 몇 분 걸릴 수 있으니 그대로 두어도 됩니다.') : null;
  if (v.waiting.length) return t('토론을 시작했습니다. 참가자들이 먼저 답하고, 모두 답하면 진행하는 대화가 이어받습니다. 몇 분 걸릴 수 있으니 그대로 두어도 됩니다.');
  return v.openedBy === 'person' && v.round === 0 ? t('토론을 시작했습니다. 여는 글이 나오면 참가자들이 답합니다. 몇 분 걸릴 수 있으니 그대로 두어도 됩니다.') : null;
}

/**
 * 도는 동안 사람에게 알릴 것. 하나에 한 줄이고 없으면 빈 목록이다. 토론은 사람 없이 이어지므로 AIC 가 스스로 하는 일을 먼저 적고, 사람이 하면 더 빠른 일은
 * 그 뒤에 적는다. 닫힌 참가자는 차례가 없어도 미리 알려, 차례가 오기 전에 옮길 수 있게 한다. ends 는 그대로 두면 토론이 끝나거나 멈춰 있다는 뜻이고, take 는 다른 대화창이 이어받을 수 있는 참가자다(turn-taking.md 6절, 7절).
 * retry 는 [다시 하기] 를 기다리는 백그라운드 참가자고, skip 과 drop 은 사람이 이번 차례를 건너뛰거나 뺄 수 있는 토론의 참가자다. 조용한 것이 멈춘 것인지 오래 일하는 것인지 AIC 는
 * 가리지 못하므로 30분마다 진행하는 대화가 정하고, 멈춘 것이 확실한 대화만 AIC 가 뺀다(turns.ts 의 quietLimits).
 */
function turnAlerts(v) {
  const quietOf = (p) => (p.holds && !p.cursor && p.quietSince ? Date.now() - Date.parse(p.quietSince) : 0);
  const present = turnPresent(v);
  const note = v.quiet?.note ?? TURN_QUIET_MS;
  // 차례가 와도 답할 수 없는 대화. 차례를 받아 일하는 동안 watch 가 꺼진 것은 넣지 않는다
  const failed = (m) => m.background?.state === 'failed';
  const lost = (m) => failed(m) || quietOf(m) >= note || (!m.wakeable && !m.holds);
  // 토론에서 진행 대화에게 묻지 않고 AIC 가 뺄 참가자. 답을 기다리는 차례를 쥔 것만 뺀다(turns.ts 의 tick). 건너뛴 차례와 차례가 없는 참가자는 남는다
  const leaves = (m) => m.holds && (failed(m) || m.closed);
  // 지금은 남지만 차례가 와도 답할 수 없는 참가자까지
  const cannot = (m) => !m.skipped && (failed(m) || m.closed || (m.background && !m.wakeable && !m.holds));
  const asks = (p) => (v.asking?.includes(p.name) ? t('더 기다릴지, 건너뛸지, 뺄지 진행하는 대화가 정하는 중입니다.') : t('30분마다 진행하는 대화가 더 기다릴지 정하니 그대로 두어도 됩니다.'));
  // 마지막 하나는 코어가 빼지 않는다. 진행하는 대화가 차례를 쥔 것은 건너뛸 수 없다
  const moves = (p) => (v.make || p === v.control ? {} : { member: p.name, skip: p.holds, drop: present.length > 1 });
  return [v.control, ...present].flatMap((p) => {
    const quiet = quietOf(p);
    const name = turnName(p);
    // 멈춘 백그라운드 AI 는 커서가 비어도 저절로 이어 가지 않는다. 아래에서 까닭을 알린다
    if (p.cursor && !failed(p)) return [{ text: v.make ? t('{name} 의 글이 커서를 기다립니다. 커서를 쥔 사람이 2분 동안 고치지 않으면 AIC 가 저절로 넘기고 작업을 이어 갑니다. 다 고쳤으면 위쪽의 [완료] 를 누르세요.', { name }) : t('{name} 의 글이 커서를 기다립니다. 커서를 쥔 사람이 2분 동안 고치지 않으면 AIC 가 저절로 넘기고 토론을 이어 갑니다. 다 고쳤으면 위쪽의 [완료] 를 누르세요.', { name }), ends: false }];
    // 진행하는 대화가 답하지 않거나 남는 참가자가 없으면 이어 갈 수 없다
    const ends = p === v.control || present.every((m) => m === p || (v.make ? quietOf(m) >= note : leaves(m)));
    if (p.background) {
      // 다른 참가자가 남아 있으면 그 참가자가 빠지는 때는 다르고, 닫힌 것이 확실하지 않으면 빠지지 않는다
      const then = !ends ? t('그대로 두면 멈춘 지 30분 뒤에 AIC 가 빼고 이어 갑니다.') : present.length > 1 ? t('그대로 두면 토론이 끝날 수 있습니다.') : t('그대로 두면 멈춘 지 30분 뒤에 토론이 끝납니다.');
      if (failed(p)) return [{ text: [t('{name} 역할의 백그라운드 AI({detail})가 멈췄습니다.', { name: p.name, detail: [p.background.app, ...turnRunPicks(p.background)].join(', ') }), ...turnRunCause(p.background), turnPaysNow(v, p.background), p.skipped ? t('이번 차례는 건너뛰었습니다.') : then].filter(Boolean).join(' '), ends: true, retry: p, pays: turnRunPays(v), ...moves(p) }];
      if (!p.wakeable && !p.holds) {
        const alone = present.every((m) => m === p || cannot(m));
        return [{ text: [t('지금 실행할 수 없는 백그라운드 AI: {name}.', { name: p.name }), alone ? t('차례가 와도 30분 동안 실행하지 못하면 토론이 끝날 수 있습니다.') : t('차례가 와도 30분 동안 실행하지 못하면 AIC 가 빼고 이어 갑니다.'), turnWakeHelp(p.note, p.background.app)].join(' '), ends: alone, ...moves(p) }];
      }
      // 사람의 커서면 위에서 알렸다. 여기는 다른 AI 의 커서다
      const waits = p.background.state === 'waiting' ? t('{name} 역할의 백그라운드 AI 가 커서를 기다립니다.', { name: p.name }) : null;
      // 도구를 불러도 답하는 중인 것은 그대로이므로, 조용한 시간이 아니라 실행을 켠 때부터 잰다
      const ran = waits ? quiet : p.holds && p.background.since ? Date.now() - p.background.since : 0;
      if (ran < TURN_RUN_LATE_MS) return waits ? [{ text: waits, ends: false }] : [];
      return [{ text: [waits ?? t('{name} 역할의 백그라운드 AI 가 {minutes}분째 답하는 중입니다. 오래 걸리는 일을 하고 있을 수 있습니다.', { name: p.name, minutes: Math.floor(ran / 60_000) }), v.asking?.includes(p.name) ? asks(p) : t('30분 동안 조용하면 진행하는 대화가 더 기다릴지 정하니 그대로 두어도 됩니다.')].join(' '), ends: false, ...moves(p) }];
    }
    // 닫힌 창에는 답할 것이 없다. 다시 열거나, 참가자면 다른 대화창이 이어받아야 이어진다. 사람만 할 수 있는 일이라 조용한 시간을 기다리지 않고 알린다
    if (p.closed && p.pasteLine) {
      const said = t('{name} 의 대화창이 닫힌 것 같습니다. 그 대화창을 다시 열면 이어서 합니다. 다시 열 수 없으면 아래 글을 다른 대화창에 붙여 넣으세요.', { name });
      // 닫힌 것이 확실하지 않으면(다시 켠 코어에 아직 붙지 않은 대화) 빼지 않고 진행하는 대화에게 묻는다. 화면은 둘을 가리지 못한다
      const then = v.make ? t('그대로 두면 AIC 가 그 AI 를 빼거나 작업을 끝냅니다.')
        : v.asking?.includes(p.name) ? asks(p)
          : ends ? t('30분 넘게 답이 없으면 토론이 끝날 수 있습니다.') : t('30분 넘게 답이 없으면 AIC 가 빼거나, 어떻게 할지 진행하는 대화가 정합니다.');
      return [{ text: p.holds ? `${said} ${then}` : said, ends: p.holds && (Boolean(v.make) || ends), take: p, ...moves(p) }];
    }
    if (p.closed && p.holds) {
      return [{ text: v.make ? t('{name} 의 대화창이 닫힌 것 같습니다. 그 대화를 다시 열면 이어서 합니다. 열지 않으면 AIC 가 그 AI 를 빼거나 작업을 끝냅니다.', { name }) : t('{name} 의 대화창이 닫힌 것 같습니다. 그 대화창을 다시 열면 이어서 합니다. 30분 넘게 답이 없으면 토론이 끝날 수 있습니다.', { name }), ends: true }];
    }
    // 진행하는 대화의 창이 차례가 오기 전에 닫혔다. 코어는 닫힌 것이 확실하면 차례를 준 때부터 30분, 아니면 12시간 뒤에 끝낸다. 화면은 둘을 가리지 못한다
    if (p.closed && p === v.control && !v.make) {
      return [{ text: t('{name} 의 대화창이 닫힌 것 같습니다. 그 대화창을 다시 열면 이어서 합니다. 닫힌 채로 차례를 받으면 30분 뒤에 토론이 끝날 수 있습니다.', { name }), ends: true }];
    }
    // 함께 작업은 오래 기다리고, 권한을 묻고 멈춘 대화는 사람이 답해야 이어진다. 일하는 동안에는 aic watch 가 꺼져 있으므로 깨울 수 없다는 글보다 먼저 본다
    if (v.make && quiet >= note) {
      return [{ text: t('{name} 의 대화가 {minutes}분째 조용합니다. 오래 걸리는 일을 하고 있거나 권한을 묻고 멈췄을 수 있으니 그 대화창을 한번 보세요. 답하면 이어서 합니다.', { name, minutes: Math.floor(quiet / 60_000) }), ends: true }];
    }
    // 차례를 받아 일하는 동안에는 aic watch 가 잠시 꺼져 있을 수 있다. 조용할 때만 알린다
    // 건너뛴 참가자도 하던 일을 하는 중일 수 있다
    if (!p.wakeable && !p.skipped && (!p.holds || quiet >= note)) {
      const last = p === v.control || (Boolean(v.make) && (ends || present.every((m) => m === p || lost(m))));
      const then = p === v.control ? t('차례를 받고 12시간 동안 답이 없으면 토론이 끝납니다. 먼저 끝내려면 [멈추기] 를 누르세요.')
        : v.asking?.includes(p.name) ? asks(p) : t('차례가 와도 답이 없으면 30분마다 진행하는 대화가 어떻게 할지 정합니다.');
      return [{ text: [t('지금 깨울 수 없는 AI: {name}.', { name }), v.make ? null : then, turnWakeHelp(p.note)].filter(Boolean).join(' '), ends: last, ...moves(p) }];
    }
    if (quiet < note) return [];
    const said = { name, minutes: Math.floor(quiet / 60_000) };
    if (p === v.control) return [{ text: t('{name} 의 대화가 {minutes}분째 조용합니다. AIC 는 12시간까지 기다립니다. 권한을 묻고 멈췄을 수 있으니 그 대화창을 한번 보세요. 먼저 끝내려면 [멈추기] 를 누르세요.', said), ends: true }];
    return [{ text: [t('{name} 의 대화가 {minutes}분째 조용합니다. 오래 걸리는 일을 하고 있을 수 있습니다.', said), asks(p), t('권한을 묻고 멈췄다면 그 대화창에서 답하면 이어집니다.')].join(' '), ends: false, ...moves(p) }];
  });
}

/**
 * 도는 중에 빠진 참가자. 까닭(out)마다 한 줄이다. 함께 작업과 옛 기록에는 까닭이 없다. back 은 사람이 다시 넣을 수 있는 참가자의 이름이다. 도는 토론에서 답할 횟수가 남은
 * 것만이고, many 면 한 줄에 여럿이라 버튼에 이름을 적는다.
 */
function turnGone(v) {
  const quiet = v.limited ? [] : v.members.filter((m) => m.dropped === 'quiet');
  const row = (members, text) => ({ text, back: v.state === 'running' && !v.make ? members.filter((m) => m.left > 0).map((m) => m.name) : [], many: members.length > 1 });
  const of = (out, line) => {
    const members = quiet.filter((m) => m.out === out && (out || !m.background));
    return members.length ? [row(members, line(turnNames(members)))] : [];
  };
  const stopped = (m) => (m.background.cause ? turnRunCause(m.background)[0] : null);
  return [
    ...of('lead', (names) => t('진행하는 대화가 뺀 AI: {names}', { names })),
    ...of('person', (names) => t('화면에서 뺀 AI: {names}', { names })),
    ...of('closed', (names) => t('대화창이 닫혀서 빠진 AI: {names}', { names })),
    ...of('silent', (names) => t('12시간 동안 답이 없어 빠진 AI: {names}', { names })),
    ...of(undefined, (names) => (v.make ? t('오래 조용해서 빠진 AI: {names}', { names }) : t('30분 동안 조용해서 빠진 AI: {names}', { names }))),
    ...quiet.filter((m) => m.background && (!m.out || m.out === 'failed')).map((m) => row([m], [m.out ? t('멈춘 뒤 30분이 지나 빠진 백그라운드 AI: {name}.', { name: m.name }) : t('30분 동안 답이 없어 빠진 백그라운드 AI: {name}.', { name: m.name }), stopped(m)].filter(Boolean).join(' '))),
  ];
}

/** 띠. 시작이나 [다시 하기] 를 기다리거나, 그대로 두면 토론이 끝날 때만 노란색이다. 글이 그대로면 다시 그리지 않아 누르던 버튼의 초점을 잃지 않는다. */
function renderTurnBand() {
  if (turnPress.on) {
    turnPress.wanted = true;
    return;
  }
  const v = turnsNow;
  let mark = t('AI 토론');
  let lines = [];
  let attention = false;
  let takes = [];
  let runs = []; // 백그라운드에서 답하는 AI
  let rows = []; // 버튼이 있는 알림. 실패해 멈춘 백그라운드 AI 와, 건너뛰거나 뺄 수 있는 참가자
  let outs = []; // 다시 넣을 수 있는, 빠진 참가자
  let small = []; // 상태 아래의 작은 글. AI 가 횟수를 늘린 것
  let say = null; // AI 에게 말해도 된다는 줄
  const buttons = [];
  // 끝난 띠는 토론의 화면에만 보인다. 여기서 멈춘 사람에게는 닫을 때까지 어느 화면에서나 보여, 멈춘 것과 남은 할 일을 알린다. 도는 띠는 어느 화면에서나 멈출 수 있게 보이고, 다른 화면이면 토론의 화면을 적는다
  const away = Boolean(v?.screen && shownInstance && v.screen !== shownInstance);
  const asked = v ? questionsWaiting(v.screen ?? shownInstance).length : 0;
  if (v && homeEl.hidden && !(v.state === 'ended' && ((away && !turnUi.stopped) || v.reason === 'declined' || turnClosed(v)))) {
    if (turnJoint(v)) mark = t('AI 공동 작업');
    if (v.state === 'waiting' && v.limited) lines = [turnJoint(v) ? t('AI 가 공동 작업을 요청했습니다. AIC 를 켠 컴퓨터의 화면에서 시작합니다.') : t('AI 가 토론을 요청했습니다. AIC 를 켠 컴퓨터의 화면에서 시작합니다.')];
    else if (v.state === 'waiting') {
      const all = turnPresent(v);
      const n = { ready: all.filter((m) => m.joined && m.wakeable).length, count: all.length };
      lines = [v.make ? t('AI 가 공동 작업을 요청했습니다. 준비된 AI {ready}/{count}', n) : t('AI 가 토론을 요청했습니다. 준비된 AI {ready}/{count}', n)];
      attention = true;
      buttons.push(button(t('열기'), openTurnDialog, 'btn primary', { 'data-turn': 'open', 'data-home-field': 'turn-open' }));
    } else {
      // 첫 답 전에 멈추면 0회다. 그때는 횟수를 적지 않는다
      if (v.round > 0) mark = turnJoint(v) ? t('AI 공동 작업 {round}/{rounds}회', { round: v.round, rounds: v.rounds }) : t('AI 토론 {round}/{rounds}회', { round: v.round, rounds: v.rounds });
      const skipped = v.limited || v.state !== 'running' ? [] : turnPresent(v).filter((m) => m.skipped && m.background?.state !== 'failed'); // 멈춘 것은 아래의 알림이 말한다
      const all = turnRuns(v);
      if (v.state === 'running') runs = all.filter((r) => r.state === 'running');
      const returned = v.limited || v.state !== 'running' ? [] : turnPresent(v).filter((m) => m.back);
      const gone = turnGone(v);
      outs = gone.filter((g) => g.back.length);
      const alerts = v.state === 'running' && !v.limited ? turnAlerts(v) : [];
      attention = alerts.some((a) => a.ends);
      takes = alerts.flatMap((a) => (a.take ? [a.take] : []));
      rows = alerts.filter((a) => a.retry || a.skip || a.drop);
      // 백그라운드 AI 는 따로 적는다
      const waits = v.waiting.filter((name) => !all.some((r) => r.name === name));
      const now = v.make ? jointNow(v) : v.waiting.length && !waits.length ? [] : [waits.length
        ? t('답을 기다리는 AI: {names}', { names: v.limited ? waits.join(', ') : turnNames(v.members.filter((m) => waits.includes(m.name))) })
        : v.openedBy === 'person' && v.round === 0
          ? t('진행하는 대화가 여는 글을 쓰는 중입니다.')
          : t('진행하는 대화가 다음 차례를 정하는 중입니다.')];
      // 살펴볼 것이 있으면 그대로 두라고 하지 않는다
      const started = alerts.length ? null : turnJustStarted(v);
      const place = away ? screenPlace(v.screen) : null;
      lines = [...(place ? [turnJoint(v)
        ? place.active ? t('AI 가 작업하는 화면: {screen}', { screen: place.name }) : t('AI 가 작업하는 화면(지운 화면): {screen}', { screen: place.name })
        : place.active ? t('토론하는 화면: {screen}', { screen: place.name }) : t('토론하는 화면(지운 화면): {screen}', { screen: place.name })] : []), ...(v.state === 'running' ? now : [turnEndText(v)]), ...(started ? [started] : []),
        ...(skipped.length ? [t('이번 차례를 건너뛴 AI: {names}. 하던 일을 마치면 답이 다음 회에 들어갑니다.', { names: turnNames(skipped) })] : []),
        ...(returned.length ? [t('토론에 다시 들어온 AI: {names}. 다음 차례부터 답합니다.', { names: turnNames(returned) })] : []), ...gone.filter((g) => !outs.includes(g)).map((g) => g.text),
        // 원격 사람은 다시 할 수 없다. 까닭도 오지 않는다
        ...(v.limited && v.state === 'running' ? all.filter((r) => ['waiting', 'failed'].includes(r.state)).map((r) => (r.state === 'waiting' ? t('{name} 역할의 백그라운드 AI 가 커서를 기다립니다.', { name: r.name }) : t('{name} 역할의 백그라운드 AI 가 멈췄습니다. AIC 를 켠 컴퓨터의 화면에서 다시 할 수 있습니다.', { name: r.name }))) : []),
        ...(!v.limited && v.background?.runs ? [t('지금까지 백그라운드 AI 를 {count}번 실행했습니다.', { count: v.background.runs })] : []),
        ...alerts.filter((a) => !rows.includes(a)).map((a) => a.text)];
      // 이 작업에서 일하는 AI 의 기준이 바뀌지 않게, 화면을 옮기지 않고 보기로 연다
      if (place?.active) buttons.push(button(t('그 화면 보기'), () => openView(v.screen), 'btn', { 'data-turn': 'screen', 'data-home-field': 'turn-screen' }));
      // 토론의 화면에 답하지 않은 질문이 있으면 도는 토론의 띠에서 바로 연다(questions.md 7절)
      if (v.state === 'running' && asked) buttons.push(button(t('질문 {count}개', { count: asked }), () => openQuestions(away), 'btn', { 'data-turn': 'questions', 'data-home-field': 'turn-questions' }));
      if (v.state === 'running' && !v.limited) {
        // 횟수는 사용량의 한도이므로, 시키지 않았는데 늘었으면 사람이 알아차리게 한다
        if (v.added?.by === 'ai') small = [t('진행 AI 가 횟수를 {count}회 늘렸습니다', { count: v.added.rounds })];
        if (!v.control.closed) say = turnSay(v);
        if (v.background && turnPresent(v).some((m) => m.background)) buttons.push(button(t('역할별 권한'), () => {
          turnUi.showPermissions = !turnUi.showPermissions;
          renderTurns();
        }, 'btn', { 'data-turn': 'permissions', 'aria-expanded': String(turnUi.showPermissions), 'data-home-field': 'turn-permissions' }));
        buttons.push(button(t('5회 더 하기'), () => turnMore(v.rounds), 'btn', { title: t('AI 마다 답하는 횟수를 5회 늘립니다'), 'aria-label': `${t('5회 더 하기')}. ${t('AI 마다 답하는 횟수를 5회 늘립니다')}`, 'data-turn': 'more', 'data-home-field': 'turn-more' }));
      }
      buttons.push(v.state === 'running' ? button(t('멈추기'), () => turnAction('stop'), 'btn', { 'data-turn': 'stop', 'data-home-field': 'turn-stop' }) : button(t('닫기'), () => { closeTurn(v); renderTurns(); }, 'btn', { 'data-turn': 'close', 'data-home-field': 'turn-close' }));
    }
  }
  // 토론하는 화면을 보지 않아도 무엇을 위해 시작했는지 본다. 원격 사람에게는 말을 주지 않는다
  if (lines.length && v.talk) buttons.splice(buttons.length - 1, 0, button(t('처음 말씀 보기'), openTalkDialog, 'btn', { 'data-turn': 'talk', 'data-home-field': 'turn-talk' }));
  const key = lines.length || runs.length || rows.length ? JSON.stringify([v.id, v.state, v.seen, turnUi.showPermissions, v.background?.now, mark, lines, attention, asked, buttons.length, takes.map((m) => m.pasteLine), runs.map((r) => [r.name, r.since, ...turnRunPicks(r)]), rows.map((a) => [a.text, a.pays, a.retry?.background.note, a.retry?.background.folderChanged, a.member, a.skip, a.drop]), outs, v.rounds, small, say]) : null;
  if (key === turnBandKey) return;
  turnBandKey = key;
  // 흐른 시간은 다시 그리지 않고 글만 고친다. 1초마다 소리 내어 읽지 않게 상태 칸(role=status) 밖에 둔다
  turnRunClocks = runs.map((run) => ({ run, el: h('div', { 'data-turn-running': run.name }, turnRunText(run)) }));
  const ticking = runs.some((r) => r.since);
  if (ticking && !turnRunTimer) turnRunTimer = setInterval(() => { for (const { el, run } of turnRunClocks) el.textContent = turnRunText(run); }, 1000);
  else if (!ticking && turnRunTimer) {
    clearInterval(turnRunTimer);
    turnRunTimer = null;
  }
  turnBandEl.hidden = key === null;
  turnBandEl.classList.toggle('attention', attention);
  keepFocus(turnBandEl, () => turnBandEl.replaceChildren(
    ...(key === null ? [] : [h('span', { class: 'mark' }, mark), h('div', { class: 'text' }, h('div', { role: 'status' }, lines.map((l) => h('div', null, l)), small.map((l) => h('div', { class: 'note', 'data-turn': 'added' }, l))), turnRunClocks.map((c) => c.el), rows.map(turnAlertRow), turnActivePermissions(v), outs.map(turnOutRow), say ? h('div', { class: 'note', 'data-turn': 'band-say' }, say) : null), ...buttons, ...takes.map(turnTakeRow)]),
  ));
}

/** 처음 보는 사람은 도는 동안 AI 에게 말을 걸어도 되는 줄 모른다(rawdev 2026-12-29). 어느 대화창에 무엇을 말할 수 있는지 예를 든다. */
const turnSay = (v) => {
  const chat = turnLeadName(v);
  return v.make ? t('바라는 것이 있으면 언제든 진행을 맡은 "{chat}" 대화창에 말하세요. 예: "3회 더 해", "이 부분은 빼 줘", "먼저 시험부터 해"', { chat }) : t('바라는 것이 있으면 언제든 진행을 맡은 "{chat}" 대화창에 말하세요. 예: "3회 더 해", "비용도 따져 봐", "이제 정리해"', { chat });
};
/** 답이 금방 와서 두 번째 누르기가 새 버튼에 떨어진다. 줄일 수 없는 수이므로 잇달아 누른 것은 한 번으로 본다. */
const turnMore = (from) => {
  const now = Date.now();
  const again = Math.abs(now - turnMoreAt) < 800;
  turnMoreAt = now;
  if (!again) turnAction('more', { rounds: TURN_ROUNDS_MORE, from });
};
const turnLeadName = (v) => turnName(v.control) || 'AI';

function turnRetry(v, m, pays) {
  const member = m.name;
  const send = () => {
    const approved = turnApproval(v, m);
    if (approved) turnAction('retry', { member, pays, seen: v.seen, permissions: [approved] });
  };
  const again = m.background.state === 'failed';
  return button(again ? tIn('run', '다시 하기') : t('다시 허락하기'), send, 'btn primary', {
    disabled: turnUi.busy || !turnApproval(v, m), 'aria-label': again ? t('다시 하기: {name}', { name: member }) : t('{name} 역할 다시 허락하기', { name: member }),
    'data-turn-retry': member, 'data-home-field': `turn-retry-${member}`,
  });
}

function turnRevoke(v, m) {
  return button(t('허락 취소'), () => turnAction('revoke', { member: m.name, seen: v.seen }), 'btn', {
    disabled: turnUi.busy, 'aria-label': t('{name} 역할 허락 취소', { name: m.name }), 'data-turn-revoke': m.name, 'data-home-field': `turn-revoke-${m.name}`,
  });
}

/** 실패한 역할의 선택 칸은 다시 하기 버튼 옆에 항상 보인다. 다른 역할은 사용자가 펼친 동안 보인다. */
function turnActivePermissions(v) {
  if (!v || v.limited || !v.background || v.state !== 'running' || !turnUi.showPermissions) return null;
  return h('div', { class: 'permission-list', 'data-turn': 'active-permissions' },
    h('div', { class: 'note' }, t('허락을 취소하면 그 역할의 실행이 멈춥니다. 이미 외부로 보낸 내용은 되돌릴 수 없습니다.')),
    turnPresent(v).filter((m) => m.background && m.background.state !== 'failed').map((m) => {
      const b = m.background;
      const a = b.allowed;
      const list = a ? [a.webSearch && t('웹 검색'), a.webFetch && t('웹페이지 읽기'), a.readFolder].filter(Boolean) : [];
      return h('div', { class: 'turn-alert' },
        h('div', null, h('strong', null, [m.name, b.app, ...turnRunPicks(b)].join(', ')), ' ',
          a ? list.join(', ') || t('추가 권한 없음') : t('이 역할의 허락이 취소되었습니다.'),
          !a ? [turnFee(v, b.app), turnPermissionFields(v, m)] : null),
        a ? turnRevoke(v, m) : turnRetry(v, m, turnRunPays(v)));
    }));
}

/** 참가자 하나의 알림과 그 버튼. 실패해 멈춘 백그라운드 AI 면 [다시 하기] 가 먼저다. 프로그램이 낸 오류는 글자로만 넣는다. */
function turnAlertRow({ text, retry: m, pays, member, skip, drop }) {
  return h('div', { class: 'turn-alert', ...(m ? { 'data-turn-failed': m.name } : {}), 'data-turn-alert': member },
    h('div', null,
      h('div', { role: 'status' }, text, m?.background.note && m.background.cause !== 'permission' ? h('div', { class: 'note' }, t('프로그램이 낸 오류: {note}', { note: m.background.note })) : null),
      m ? [turnFee(turnsNow, m.background.app), turnPermissionFields(turnsNow, m)] : null),
    h('span', { class: 'turn-acts' },
      m ? turnRetry(turnsNow, m, pays) : null,
      m?.background.allowed ? turnRevoke(turnsNow, m) : null,
      skip ? button(t('이번 차례 건너뛰기'), () => turnAction('skip', { member }), 'btn', { 'aria-label': t('이번 차례 건너뛰기: {name}', { name: member }), 'data-turn-skip': member, 'data-home-field': `turn-skip-${member}` }) : null,
      drop ? button(t('토론에서 빼기'), () => turnAction('drop', { member }), 'btn', { 'aria-label': t('토론에서 빼기: {name}', { name: member }), 'data-turn-out': member, 'data-home-field': `turn-out-${member}` }) : null));
}

/** 빠진 참가자의 줄과 [다시 넣기]. 돌아온 참가자는 진행하는 대화의 다음 차례부터 답한다. */
function turnOutRow({ text, back, many }) {
  return h('div', { class: 'turn-alert turn-gone' },
    h('div', { role: 'status' }, text),
    h('span', { class: 'turn-acts' }, back.map((member) => {
      const label = t('다시 넣기: {name}', { name: member });
      return button(many ? label : t('다시 넣기'), () => turnAction('back', { member }), 'btn', { 'aria-label': label, 'data-turn-back': member, 'data-home-field': `turn-back-${member}` });
    })));
}

/** 닫힌 대화의 역할을 이어받을 대화창에 붙여 넣을 글. 띠에 보인다. */
function turnTakeRow(m) {
  const label = t('붙여 넣을 글: {name}', { name: m.name });
  const field = h('textarea', { readonly: true, rows: 2, value: m.pasteLine, 'aria-label': label, 'data-turn-take': m.name });
  return h('div', { class: 'turn-paste' }, h('div', { class: 'meta' }, label), field, copyRow(m.pasteLine, field, m.name, { 'data-turn-take-copy': m.name, 'data-home-field': `turn-take-${m.name}` }));
}

/** 확인 창을 연다. 처음 초점은 제목이다. [시작] 에 두면 열리자마자 누른 Enter 가 시작이 된다. */
function openTurnDialog() {
  if (turnsNow?.state !== 'waiting') return;
  turnDialog.hidden = false;
  turnUi.composing = false;
  holdTurnStart();
  readTurnChats();
  readTurnTalks();
  readTurnTeams();
  renderTurnDialog();
  document.getElementById('turnTitle').focus();
}

/** 대화의 목록이 지금 그린 요청의 것인가. 요청이 바뀐 뒤 목록을 다시 읽기 전에는 역할에 앞의 대화가 든 것으로 보인다. 읽지 못하면 앱의 이름만 보인다. */
const turnChatsFresh = () => turnChats.failed || (turnChats.list !== null && turnChats.seen === turnsNow?.seen);
const turnStartable = () => Boolean(turnsNow?.startable) && !turnUi.busy && !turnFresh && turnChatsFresh() && !turnTalkWhy() && (!turnsNow.background || turnApprovals(turnsNow).every(Boolean));
/** 확인 창이 나타났다. 잠시 뒤 다시 그리지 않고 버튼만 켠다. 다시 그리면 펼친 선택 칸이 닫힌다. */
function holdTurnStart() {
  clearTimeout(turnFresh);
  turnFresh = setTimeout(() => {
    turnFresh = null;
    const start = turnBody.querySelector('[data-turn="start"]');
    if (start) start.disabled = !turnStartable();
    const open = turnBody.querySelector('[data-turn="open-start"]');
    if (open) open.disabled = !turnOpen || !turnOpenable(turnOpen);
  }, TURN_START_MS);
}

/** 창만 닫는다. 요청은 띠에 남는다. 팀을 저장하는 칸이면 앞의 것으로 돌아간다. */
function closeTurnDialog() {
  if (turnSave) {
    if (!turnSave.busy) leaveTeamSave();
    return;
  }
  if (turnOpen) {
    // 보낸 시작은 되돌릴 수 없으므로 답이 올 때까지 닫지 않는다
    if (turnOpen.busy) return;
    hideDiscussion();
    frame.focus();
    return;
  }
  // 조합하는 사이에 바뀐 것은 아직 그리지 않았다. 본 것만 닫은 것으로 적는다
  if (turnsNow) closeTurn(turnUi.last ?? turnsNow);
  turnUi.base = turnUi.last;
  turnUi.news = [];
  turnUi.lost.clear();
  turnDialog.hidden = true;
  turnBandEl.focus();
}

/** 대화창에 붙여 넣을 줄을 복사한다. 글을 펴 둔 채로 부른다. 클립보드를 쓰지 못하면 그 글을 골라 둔다. */
/** 붙여 넣을 글을 편 때 그 역할에 있던 대화. 대화의 목록은 조금 늦게 읽으므로 ref 가 없을 수 있다. */
const turnSeat = (m) => ({ by: m.joined ? m.joinedBy ?? 'line' : null, ref: m.joined ? turnPartChat(m.name)?.ref : null });

/** 그 뒤에 붙여 넣은 대화가 들어왔거나 앞의 대화를 대신했는가. 몰랐던 ref 는 알게 된 때 적어 둔다. */
function turnTaken(was, m) {
  const now = turnSeat(m);
  if (now.by && (now.by !== was.by || (was.ref && now.ref && now.ref !== was.ref))) return true;
  if (!now.by || !was.ref) Object.assign(was, now);
  return false;
}

async function copyTurnLine(m) {
  const ok = await copyText(m.pasteLine, turnBody.querySelector(`[data-turn-line="${CSS.escape(m.name)}"]`));
  const text = ok ? t('복사했습니다. 이제 "{name}" 역할을 맡길 대화창에 붙여 넣으세요.', { name: m.name }) : t('복사하지 못했습니다. 글을 골라 두었으니 Ctrl+C 로 복사합니다.');
  turnUi.copied = { name: m.name, text, seat: turnSeat(m) };
  document.getElementById('turnCopied').textContent = text;
}

/**
 * 열린 대화의 목록을 읽고, 창이 열려 있는 동안 되풀이한다. 달라졌을 때만 다시 그린다. 펼친 선택 칸이나 조합 중인 글이 닫히지 않게, 그동안은 미룬다. 읽지
 * 못하면 앞의 목록을 둔다. kept 는 새로 읽는 동안 보일 앞의 목록이다.
 */
async function readTurnChats(kept = null) {
  const run = { ...turnChatsFor(documentId), list: kept, closed: kept ? turnChats.closed : [], runs: kept ? turnChats.runs : [] };
  turnChats = run;
  while (turnChats === run) {
    run.asked = turnsNow?.seen;
    const out = await api(`/api/documents/${encodeURIComponent(run.doc)}/turn-chats`, { waitNote: false }).catch(() => null);
    if (turnChats !== run || turnDialog.hidden || run.doc !== documentId) return;
    const before = JSON.stringify([run.list, run.closed, run.runs, run.failed, run.seen]);
    run.failed = !Array.isArray(out?.chats);
    if (!run.failed) {
      run.list = out.chats;
      run.closed = out.closed ?? [];
      run.runs = out.background ?? [];
      run.seen = run.asked;
    }
    if (run.wanted || JSON.stringify([run.list, run.closed, run.runs, run.failed, run.seen]) !== before) {
      run.wanted = turnTyping();
      if (!run.wanted) renderTurns();
    }
    await new Promise((r) => setTimeout(r, TURN_CHATS_MS));
    if (turnDialog.hidden) return;
  }
}

/** 지금 글을 치는 칸이 있는 곳. */
const turnForm = () => turnSave ?? turnOpen ?? turnUi;
const turnTyping = () => turnForm().composing || Date.now() - turnSelectAt < TURN_SELECT_MS;
/** 미룬 그리기가 있으면 한 번 그린다. */
function drawTurnChats() {
  if (!turnChats.wanted || turnTyping()) return;
  turnChats.wanted = false;
  renderTurns();
}

/** 앞 토론에서의 몫을 적는 글. */
const lastPartText = (p) => (p.leads ? t('앞 토론의 진행') : t('앞 토론의 역할: {name}', { name: p.role ?? '' }));
/** 도는 토론은 시작할 때 앞 토론으로 적힌다. 지금의 몫과 같으면 앞 토론이라고 하지 않는다. */
const sameAsNow = (c) => Boolean(c.discussion) && c.discussion.leads === c.last.leads && c.discussion.role === c.last.role;
/** 대화를 알아보게 하는 것. 부르는 이름이 아닌 앞 토론의 역할과, 앱에서 보이는 대화창의 제목이다. */
const chatMarks = (c) => [c.last && !sameAsNow(c) && (c.last.leads || ![c.name, receiverName(c)].includes(c.last.role)) ? lastPartText(c.last) : null, c.title ? t('대화창 제목: {title}', { title: c.title }) : null].filter(Boolean);

/** 줄에 적는 대화. 부르는 이름이 그 역할의 이름과 같으면 앱과 번호로 적고, 앱에서 보는 대화창의 제목을 붙인다. */
const chatCall = (c, role = null) => `${receiverName(role !== null && c.name && turnSame(c.name, role) ? { ...c, name: null } : c)}${c.title ? `, "${c.title}"` : ''}`;

/** 고르는 목록에 적는 대화의 일과 마지막으로 쓴 때. 이름 뒤에 작게 나와, 제목을 모르는 대화도 가리게 한다. */
function turnChatFacts(c) {
  const at = c.lastAt ? new Date(c.lastAt) : null;
  return [
    ...chatMarks({ ...c, title: null }),
    c.here || !c.work ? null : t('작업: {title}', { title: c.work }),
    at && !Number.isNaN(at.getTime()) ? t('마지막으로 AIC 를 쓴 때: {time}', { time: at.toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' }) }) : null,
  ].filter(Boolean).join(', ');
}

/** 고르는 칸의 대화 하나. held 는 그 대화가 이미 맡은 몫이고, fixed 면 옮길 수 없다. */
function chatOption(c, mine, held, fixed = false) {
  const why = mine ? '' : { busy: t('다른 토론에 참가하는 중'), stuck: t('깨울 수 없음') }[c.state] ?? '';
  return h('option', { value: c.ref, selected: mine, disabled: fixed || why !== '' }, [receiverName(c), mine ? null : held, ...chatMarks(c), c.here ? null : c.work, why].filter(Boolean).join(', '));
}
/** 역할을 맡은 대화 가운데 다른 작업의 것이 있으면 그 줄들 아래에 한 번 적는 글. 지금 이 작업을 쓰는 대화면 적지 않는다. */
const chatElsewhere = (chats) => (chats.some((c) => c && !c.here) ? h('p', { class: 'meta', 'data-turn': 'elsewhere' }, t('다른 작업의 대화는 이 작업의 파일을 읽지 못할 수 있습니다.')) : null);

/** 줄에 적는, 다른 작업의 대화라는 표시. 번호와 제목이 없는 대화도 가리게 작업의 이름을 함께 적는다. */
const chatAway = (c) => (!c || c.here ? null : c.work ? t('다른 작업의 대화: {title}', { title: c.work }) : t('다른 작업의 대화'));

/** 이 토론에서 그 역할을 맡은 대화. role 이 null 이면 진행하는 대화다. 목록이 지금 요청의 것이 아니면 모르는 것으로 한다. */
const turnPartChat = (role) => (turnChats.seen !== turnsNow?.seen ? [] : turnChats.list ?? []).find((c) => c.discussion && c.discussion.leads === (role === null) && c.discussion.role === role);

/** 역할 하나에 열려 있는 대화를 넣는 칸. 이미 다른 몫이 있는 대화는 AIC 가 미리 넣었을 뿐이면 옮길 수 있고, 아니면 맡은 몫과 함께 흐리게 둔다. 넣을 수 없는 대화는 까닭과 함께 흐리게 둔다. 맨 아래에 대화창 없이 답하는 백그라운드 AI 가 있다. */
function turnAssign(m) {
  const list = turnChats.list ?? [];
  const { seen, members } = turnsNow; // 고를 때 그린 요청의 것을 보낸다. 그사이 바뀌었으면 코어가 거절한다
  const mine = m.joined ? turnPartChat(m.name) : undefined; // 목록은 조금 늦게 읽는다. 비운 역할에 앞의 대화가 고른 것으로 보이면 그 대화를 다시 고를 수 없다
  const filled = (c) => members.some((x) => ['before', 'asked'].includes(x.joinedBy) && x.name === c.discussion.role);
  const others = list.filter((c) => c !== mine && (!c.discussion || filled(c)));
  const placed = list.filter((c) => c !== mine && !others.includes(c));
  const runWhy = (r) => (turnsNow.make ? t('공동 작업은 맡을 수 없음') : r.ready ? '' : { signed_out: t('로그인되어 있지 않음'), unchecked: t('로그인이나 모델을 확인하지 못함'), checking: t('확인하는 중') }[r.why] ?? t('이 컴퓨터에서 찾지 못함'));
  const runs = turnChats.runs.map((r) => ({ ...r, value: `background:${r.engine}`, why: runWhy(r), mine: m.background?.app === r.app }));
  const runnable = runs.some((r) => r.mine || !r.why);
  const first = turnChats.list === null ? t('열려 있는 대화를 찾는 중입니다') : runnable ? t('이 역할을 맡을 AI 고르기') : mine || others.length ? t('열려 있는 대화에서 고르기') : t('고를 수 있는 열린 대화가 없습니다');
  const held = (c) => (!c.discussion ? null : c.discussion.leads ? t('진행하는 대화') : t('토론에서 맡은 역할: {name}', { name: c.discussion.role }));
  const option = (c) => chatOption(c, c === mine, held(c), placed.includes(c));
  return h(
    'select',
    {
      class: 'pick',
      // 고를 것이 없어도 백그라운드 AI 를 쓸 수 없는 까닭은 펴서 볼 수 있다
      disabled: turnUi.busy || !(mine || others.length || runs.length),
      'aria-label': t('{name} 역할을 맡을 대화', { name: m.name }),
      'data-turn-assign': m.name,
      'data-home-field': `turn-assign-${m.name}`,
      on: { change: (ev) => {
        const { value } = ev.target;
        const run = runs.find((r) => r.value === value);
        if (value) turnAction('assign', { member: m.name, ...(run ? { background: run.engine } : { chat: value }), seen });
      } },
    },
    h('option', { value: '', selected: !mine && !m.background, disabled: Boolean(mine || m.background) }, first),
    [...(mine ? [mine] : []), ...others, ...placed].map(option),
    runs.map((r) => h('option', { value: r.value, selected: r.mine, disabled: !r.mine && r.why !== '' }, [t('백그라운드 {app}', { app: r.app }), r.why].filter(Boolean).join(', '))),
  );
}

/** 토론과 루틴의 공통 선택 칸. 요청은 이유와 제안 경로만 채운다. 허락은 이 화면에서 선택한 것만 보낸다. */
function backgroundChoice(kind, requested, allowed, suggestion) {
  const folder = allowed?.readFolder ?? allowed?.save?.folder ?? requested?.readFolder?.folder ?? requested?.save?.folder ?? suggestion ?? '';
  return {
    webSearch: !!allowed?.webSearch, webFetch: !!allowed?.webFetch, read: !!allowed?.readFolder, save: kind === 'record' && !!allowed?.save,
    how: allowed?.save?.how ?? requested?.save?.how ?? 'new', folder, actual: allowed?.readFolder ?? allowed?.save?.folder ?? '',
    checking: false, error: '',
  };
}
function backgroundSelection(kind, d) {
  const writing = kind === 'record';
  if (writing && !d.save) return null;
  if ((writing || d.read) && (!d.actual || d.checking || d.actual !== d.folder)) return null;
  return writing ? { webSearch: false, webFetch: false, save: { how: d.how, folder: d.actual } }
    : { webSearch: d.webSearch, webFetch: d.webFetch, ...(d.read ? { readFolder: d.actual } : {}) };
}
function backgroundPermissionFields({ kind, name, app, requested: req, draft: d, busy, redraw, invalidate, checkFolder, warning = true }) {
  const record = kind === 'record';
  const pair = app === 'Codex';
  const field = (k) => `permission-${k}-${name}`;
  const mark = (k) => ({ [`data-permission-${k}`]: name, 'data-home-field': field(k) });
  const reason = (what) => what ? h('div', { class: 'note' }, h('strong', null, t('AI가 요청한 이유')), ' ', what.reason) : null;
  const toggle = (k, label, checked, change) => h('label', null,
    h('input', { type: 'checkbox', ...mark(k), checked, disabled: busy, on: { change: (ev) => { change(ev.target.checked); redraw(); } } }), label);
  const check = async () => {
    if (busy || d.checking) return;
    d.checking = true;
    d.error = '';
    const raw = d.folder;
    redraw();
    const out = await checkFolder(raw).catch(() => null);
    d.checking = false;
    if (raw === d.folder) {
      if (out?.ok && out.folder) d.folder = d.actual = out.folder;
      else d.error = t('폴더를 확인할 수 없습니다. 이 컴퓨터의 프로젝트 폴더 경로를 다시 입력하세요.');
    }
    redraw();
  };
  const useFolder = record ? d.save : d.read;
  const askFolder = record ? req?.save : req?.readFolder;
  return h('fieldset', { class: 'background-permissions', 'data-permissions': name },
    h('legend', null, t('{name} 역할의 권한', { name })),
    warning && h('div', { class: 'permission-warning', 'data-permission-warning': name },
      h('strong', null, t('권한 문제로 이 역할의 작업이 멈출 수 있습니다.')), ' ',
      t('AIC에서 허락해도 AI 앱이 추가 확인을 요구하거나 접근을 거절할 수 있습니다. 백그라운드에서는 추가 확인에 답할 수 없습니다. 작업 중에 직접 허락하려면 대화창을 선택하세요.')),
    h('div', null, kind === 'discussion' ? t('이 작업의 화면과 메모, 토론의 글을 읽고 자기 차례에 답합니다.') : t('이 단계에서 받은 입력으로 결과를 제출합니다.')),
    record ? null : [
      pair ? [
        toggle('web', t('웹 검색과 웹페이지 읽기'), d.webSearch && d.webFetch, (on) => { d.webSearch = d.webFetch = on; }),
        h('div', { class: 'note' }, t('이 버전의 Codex에서는 두 기능을 함께 허락합니다. 검색만 허락하려면 다른 실행 방식을 선택하세요.')),
        reason(req?.webSearch), reason(req?.webFetch),
      ] : [
        toggle('search', t('웹 검색'), d.webSearch, (on) => { d.webSearch = on; }), reason(req?.webSearch),
        toggle('fetch', t('웹페이지 읽기'), d.webFetch, (on) => { d.webFetch = on; }), reason(req?.webFetch),
        d.webSearch && !d.webFetch ? h('div', { class: 'note' }, t('검색 결과는 볼 수 있지만 링크를 직접 열려면 웹페이지 읽기도 허락해야 합니다.')) : null,
      ],
      d.webSearch || d.webFetch ? h('div', { class: 'permission-warning' }, t('검색어나 주소에 작업 내용과 다른 역할이 인용한 파일 내용이 담겨 외부로 나갈 수 있습니다.')) : null,
    ],
    record ? toggle('save', t('마크다운 파일 저장 허락 (필수)'), d.save, (on) => { d.save = on; })
      : toggle('read', t('지정한 폴더 읽기'), d.read, (on) => { d.read = on; }),
    reason(askFolder),
    !useFolder && d.folder ? h('div', { class: 'note' }, t('제안한 폴더는 {folder}입니다.', { folder: d.folder })) : null,
    useFolder ? [
      record ? h('label', null, t('저장 방식'), h('select', { ...mark('how'), disabled: busy, on: { change: (ev) => { d.how = ev.target.value; redraw(); } } },
        h('option', { value: 'new', selected: d.how === 'new' }, t('새 파일')), h('option', { value: 'append', selected: d.how === 'append' }, t('이 루틴이 만든 파일에 이어 쓰기'))))
        : h('div', { class: 'note' }, t('하위 폴더를 포함합니다. 읽은 내용이 다른 역할에게 전달될 수 있습니다.')),
      h('div', { class: 'permission-folder' },
        h('input', { ...mark('folder'), type: 'text', value: d.folder, disabled: busy || d.checking, placeholder: t('폴더의 전체 경로'), 'aria-label': t('{name} 역할의 폴더', { name }), spellcheck: 'false',
          on: { input: (ev) => { d.folder = ev.target.value; d.actual = d.error = ''; invalidate(); }, keydown: (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); check(); } } } }),
        button(t('폴더 확인'), check, 'btn', { ...mark('check'), disabled: busy || d.checking })),
      h('div', { 'data-permission-result': name, role: 'status', class: 'note' }, d.error || (d.actual ? t('확인한 폴더는 {folder}입니다.', { folder: d.actual }) : t('폴더 확인 버튼을 눌러 실제 경로를 확인하세요.'))),
    ] : null);
}

function turnPermissionDraft(v, m) {
  const b = m.background;
  const suggestion = b.app === 'Claude Code' ? v.folder : undefined;
  const key = JSON.stringify([v.state, v.changes, b.app, b.model, b.effort, b.requested, b.allowed, b.folderChanged, suggestion, m.job, turnRunPays(v)[turnEngine(b.app)]]);
  const old = turnUi.permissions.get(b.role);
  if (old?.key === key) return old;
  const draft = { ...backgroundChoice('discussion', b.requested, b.allowed, suggestion), key };
  if (b.folderChanged) {
    draft.actual = '';
    draft.error = t('폴더가 달라졌습니다. 실제 경로를 다시 확인하세요.');
  }
  turnUi.permissions.set(b.role, draft);
  return draft;
}
function turnApproval(v, m) {
  const allow = backgroundSelection('discussion', turnPermissionDraft(v, m));
  return allow && m.background.role ? { role: m.background.role, allow } : null;
}
const turnApprovals = (v) => turnPresent(v).filter((m) => m.background).map((m) => turnApproval(v, m));
function turnPermissionFields(v, m) {
  const ui = turnUi;
  const { name, background: b } = m;
  const redraw = () => {
    if (turnUi !== ui) return;
    turnBandKey = null;
    renderTurns();
  };
  const invalidate = () => {
    const parent = v.state === 'waiting' ? turnBody : turnBandEl;
    const result = parent.querySelector(`[data-permission-result="${CSS.escape(name)}"]`);
    if (result) result.textContent = t('폴더 확인 버튼을 눌러 실제 경로를 확인하세요.');
    const next = parent.querySelector(v.state === 'waiting' ? '[data-turn="start"]' : `[data-turn-retry="${CSS.escape(name)}"]`);
    if (next) next.disabled = true;
  };
  const checkFolder = (folder) => api(`/api/documents/${encodeURIComponent(documentId)}/turns`, { method: 'POST', body: JSON.stringify({ action: 'check-folder', id: v.id, folder }) });
  if (!b.role) return h('div', { class: 'permission-warning' }, t('이 역할의 권한을 확인할 수 없습니다. 코어를 업데이트하고 화면을 새로 고치세요.'));
  return backgroundPermissionFields({ kind: 'discussion', name, app: b.app, requested: b.requested, draft: turnPermissionDraft(v, m), busy: ui.busy, redraw, invalidate, checkFolder });
}

function turnFee(v, app) {
  const engine = turnEngine(app);
  const pay = turnRunPays(v)[engine];
  const text = pay === 'plan' ? t('{plan} 구독 사용량', { plan: TURN_ENGINES[engine].plan }) : pay === 'key' ? t('API 사용료 청구') : t('API 사용료가 청구될 수 있음');
  return h('span', { class: 'turn-fee', 'data-fee': pay }, text);
}

/** 백그라운드 AI 의 모델과 강도를 고르는 칸. 맨 앞은 그 프로그램의 기본값이다. 바꾸면 남길 것까지 모두 다시 보낸다. 고른 뒤에 목록에서 없어진 모델은 그렇다고 적어, 다시 고르게 한다. */
function turnRunPick(m) {
  const { app, model = '', effort = '' } = m.background;
  const { seen } = turnsNow;
  const run = turnChats.runs.find((r) => r.app === app);
  const send = (to) => turnAction('assign', { member: m.name, background: turnEngine(app), ...(to.model ? { model: to.model } : {}), ...(to.effort ? { effort: to.effort } : {}), seen });
  const models = run?.models ?? [];
  const base = models.find((x) => x.isDefault);
  // 기본 모델이 무엇인지 모르면 코어는 어느 모델에든 있는 강도를 받는다
  const effortsOf = (id) => {
    const at = id ? models.find((x) => x.id === id) : base;
    return at ? at.efforts : id ? [] : [...new Set(models.flatMap((x) => x.efforts))];
  };
  // lost 는 고른 것이 목록에 없을 때의 글이다. 모델이 없어졌으면 강도는 쓸 수 있는지 모른다
  const gone = (name, known) => (known ? t('{name}, 지금 쓸 수 없음', { name }) : name);
  // 고르고 답을 기다리는 동안에도 초점이 있는 칸은 끄지 않는다. 끄면 키보드로 이어 고르지 못한다. 그동안 바꾼 것은 되돌린다
  const held = (field) => document.activeElement?.getAttribute?.('data-home-field') === field;
  const pick = (key, label, aria, value, first, list, lost, change, field = `turn-${key}-${m.name}`) => h('label', null, label, h(
    'select',
    { disabled: !run?.ready || (turnUi.busy && !held(field)), 'aria-disabled': turnUi.busy ? 'true' : null, 'aria-label': aria, [`data-turn-${key}`]: m.name, 'data-home-field': field, on: { change: (ev) => { if (turnUi.busy) ev.target.value = value; else change(ev.target.value); } } },
    h('option', { value: '', selected: !value }, first),
    list.map((x) => h('option', { value: x.id, selected: x.id === value }, x.name)),
    value && !list.some((x) => x.id === value) ? h('option', { value, selected: true, disabled: true }, lost) : null,
  ));
  return h('div', { class: 'turn-run' },
    pick('model', t('모델'), t('{name} 역할의 모델', { name: m.name }), model, base ? t('기본값 ({name})', { name: base.name }) : t('기본값'), models, gone(model, run?.ready), (to) => send({ model: to, effort: effortsOf(to).includes(effort) ? effort : '' })),
    pick('effort', t('강도'), t('{name} 역할의 강도', { name: m.name }), effort, t('기본값'), effortsOf(model).map((id) => ({ id, name: effortName(id) })), gone(effortName(effort), run?.ready && (!model || models.some((x) => x.id === model))), (to) => send({ model, effort: to })),
    turnFee(turnsNow, app));
}

/** 팀에 적어 둔 권장. 대화가 없는 줄은 고르는 칸이 저절로 나오므로 짧게라도 닫힌 줄에 보인다. */
const roleNoteShort = (note) => (note ? h('p', { class: 'help', 'data-turn': 'note' }, t('권장: {note}', { note })) : null);
const roleNote = (note) => (note ? h('p', { class: 'help', 'data-turn': 'note' }, `${t('권장: {note}', { note })}. ${t('AIC 는 대화의 모델을 알거나 바꾸지 못합니다. 권장하는 대화인지는 직접 확인하세요.')}`) : null);
/** 요청이 불러온 팀에 저장한 그 역할. 권장과, 이번에 쓰지 않는 맡은 일이 있는지를 여기에서 본다. */
const askedRole = (name) => teamNamed(turnsNow.team)?.roles.find((r) => turnSame(r.name, name));

/** 창의 줄 하나. 이름표와 이미 채워진 내용이고, 자세한 것은 edit([고치기])가 그 줄 안에서 편다. */
const turnPart = (key, label, edit, ...kids) => h('section', { class: 'turn-part', 'data-turn-part': key }, h('h3', null, label), h('div', { class: 'turn-said' }, kids), edit);
/** 줄을 펴고 접는 버튼. 펴면 글을 적는 칸으로 초점을 옮긴다. */
function turnEdit(o, key, what, label = t('고치기')) {
  const open = o.edit.has(key);
  const press = () => {
    o.edit[open ? 'delete' : 'add'](key);
    renderTurns();
    if (!open) turnBody.querySelector(`[data-turn-job="${CSS.escape(key)}"]`)?.focus();
  };
  return button(open ? t('접기') : label, press, 'talk-more-btn turn-edit', { 'aria-expanded': String(open), 'aria-label': `${open ? t('접기') : label}: ${what}`, 'data-turn-edit': key, 'data-home-field': `turn-edit-${key}` });
}
/** 진행이나 역할 하나의 줄. 두 창이 함께 쓴다. 닫혀 있으면 이름, 대화, 상태, 맡은 일과 버튼뿐이다. acts 는 [고치기] 옆에 늘 보인다(rawdev 2026-12-25). 대화가 없거나 깨울 수 없으면 고르는 칸(pick)이 저절로 나온다. top 과 more 는 편 줄에만 있다. */
function partyRow(o, props, { key, name, chat, marks = [], state, text, edit, acts = [], part, saved, last, pick, top, more, helps = [] }) {
  const open = o.edit.has(key);
  const small = marks.filter(Boolean);
  return h(
    'li',
    { class: 'turn-row', 'data-turn-at': key, 'data-state': state, ...props },
    h('span', { class: 'who' }, name ? h('strong', null, name) : null, name && chat ? ' ' : null, chat, small.length ? h('span', { class: 'meta' }, ` ${small.join(', ')}`) : null),
    h('span', { class: 'state' }, text),
    edit ? h('span', { class: 'turn-acts' }, acts, turnEdit(o, key, name || t('진행하는 대화'))) : null,
    open ? top?.() : null,
    part ? (open ? jobPart(part, { last }) : jobText(o, part, saved)) : null,
    pick && (open || state !== 'ready') ? pick() : null,
    helps,
    open ? more?.() : null,
  );
}

/** 요청의 창에서 이름 하나의 줄. 진행하는 대화는 이미 들어와 있으므로 고칠 것이 없다. */
function turnRow(p, removable) {
  const member = p.pasteLine !== undefined;
  const state = member && !p.joined ? 'missing' : p.wakeable ? 'ready' : 'stuck';
  const chat = state === 'missing' ? undefined : turnPartChat(member ? p.name : null);
  // 맥락을 전하기 전의 코어가 받은 요청에는 맡은 일도 전하지 못한다
  const part = member && turnsNow.talk ? turnParts().roles.find((r) => r.name === p.name) : null;
  // 새 대화창에 맡기는 방법이다. 누르면 글이 펴지면서 바로 복사된다
  const shown = turnUi.open.has(p.name);
  const togglePaste = () => {
    if (shown) turnUi.open.delete(p.name);
    else turnUi.open.set(p.name, turnSeat(p));
    renderTurns();
    if (!shown) copyTurnLine(p);
  };
  const paste = () => h(
    'div',
    { class: 'turn-paste' },
    h('p', { class: 'meta' }, t('이 글을 복사해, 이 역할을 맡길 Claude Code 나 Codex 대화창에 붙여 넣으세요.')),
    h('textarea', { readonly: true, rows: 4, value: p.pasteLine, 'aria-label': t('붙여 넣을 글: {name}', { name: p.name }), 'data-turn-line': p.name }),
    button(t('복사'), () => copyTurnLine(p), 'btn', { 'aria-label': t('{label} 복사', { label: p.name }), 'data-turn-copy': p.name, 'data-home-field': `turn-copy-${p.name}` }),
    h('p', { class: 'meta' }, t('다른 대화창에 잘못 넣었으면 맞는 대화창에 다시 붙여 넣으세요.')),
  );
  const help = {
    stuck: () => turnWakeHelp(p.note, p.background?.app),
    missing: () => (p.opening ? t('AI 가 새 대화창을 여는 중입니다. 들어오면 여기에 나옵니다. 오지 않으면 목록에서 고르거나 다른 창에 붙여 넣으세요.') : p.asked ? t('"{words}" 대화를 넣지 못했습니다. 골라 주세요.', { words: p.asked }) : p.pick === 'leads' ? (turnsNow.make ? t('이 역할을 맡았던 대화가 공동 작업을 요청해서 진행을 맡습니다. 이 역할은 다른 대화에 맡기세요.') : t('이 역할을 맡았던 대화가 토론을 요청해서 진행을 맡습니다. 이 역할은 다른 대화에 맡기세요.')) : null),
  }[state]?.();
  return partyRow(turnUi, { 'data-turn-row': p.name, 'data-turn-app': p.background?.app ?? chat?.app ?? p.app ?? '' }, {
    key: member ? `role:${p.name}` : 'lead',
    name: member ? p.name : '',
    chat: p.background ? [t('백그라운드 {app}', { app: p.background.app }), ...turnRunPicks(p.background)].join(', ') : chat ? chatCall(chat, member ? p.name : null) : p.app,
    // 사람이 고르지 않았는데 들어온 대화면 그렇게 적는다(chat-receiver.md 3절)
    marks: [
      member && p.joined ? { asked: t('말씀하신 "{words}"', { words: p.asked ?? '' }), self: t('AI 가 스스로 들어옴'), before: p.pick === 'elsewhere' ? null : t('앞 토론과 같은 대화') }[p.joinedBy] : null,
      member && turnFirst(turnsNow).includes(p.name) ? (turnsNow.make ? t('먼저 만듦') : t('먼저 답함')) : null,
      member && p.joined ? chatAway(chat) : null,
    ],
    state,
    text: { missing: t('아직 없음'), stuck: p.background ? t('실행할 수 없음') : t('깨울 수 없음'), ready: t('준비됨') }[state],
    edit: member,
    acts: member ? [
      p.background ? null : button(t('다른 창에 붙여 넣기'), togglePaste, 'talk-more-btn turn-edit', { 'aria-expanded': String(shown), 'aria-label': `${t('다른 창에 붙여 넣기')}: ${p.name}`, 'data-turn-paste': p.name, 'data-home-field': `turn-line-${p.name}` }),
      removable ? button(t('빼기'), () => turnAction('drop', { member: p.name }), 'talk-more-btn turn-edit', { 'aria-label': t('빼기: {name}', { name: p.name }), disabled: turnUi.busy, 'data-turn-drop': p.name, 'data-home-field': `turn-drop-${p.name}` }) : null,
    ] : [],
    part,
    saved: askedRole(p.name)?.job,
    last: lastParts().find((x) => x.role === p.name)?.job,
    pick: member ? () => turnAssign(p) : null,
    more: () => roleNote(askedRole(p.name)?.note),
    helps: [
      p.background ? turnRunPick(p) : null,
      p.background ? turnPermissionFields(turnsNow, p) : null,
      help ? h('p', { class: 'help' }, help) : null,
      state === 'missing' && !turnUi.edit.has(`role:${p.name}`) ? roleNoteShort(askedRole(p.name)?.note) : null,
      member && shown ? paste() : null,
    ],
  });
}

/** 이 토론에 옮겨 적힌 말 모두. 지우는 것을 이 차례의 번호로 고른다. */
const talkAsked = (talk) => (talk.after === null ? [talk.first, ...talk.words] : talk.words);

/** 첫 차례를 따로 받는 역할. 함께 작업에서는 하나만 정했을 때만 그 역할이 받고, 아니면 진행하는 대화가 받는다. */
const turnFirst = (v) => (v.make && v.first?.length !== 1 ? [] : v.first ?? []);

/** 앞서 본 요청과 견주어 AI 가 바꾼 것의 이름. 사람이 뺀 역할과 사람이 고른 대화는 넣지 않는다. */
function turnNews(was, now) {
  const differ = (of) => JSON.stringify(of(was) ?? null) !== JSON.stringify(of(now) ?? null);
  const since = turnTouched(was, now);
  const old = new Map(was.members.filter((m) => m.dropped !== 'person').map((m) => [m.name, m]));
  return [
    differ((v) => v.topic) ? t('주제') : null,
    differ((v) => v.make && [v.make.folder, v.make.commands]) ? tIn('joint', '작업') : null,
    differ((v) => v.talk && [v.talk.after, talkAsked(v.talk).map((w) => w.text)]) ? t('전할 내용') : null,
    differ((v) => v.talk?.leavesOut.map((x) => [x.what, x.why])) ? t('빼자고 한 것') : null,
    differ((v) => v.rounds) ? t('횟수') : null,
    since('folder') && differ((v) => v.folder) ? t('읽는 폴더') : null,
    differ((v) => v.rules?.text) ? t('규칙') : null,
    differ((v) => v.team) ? t('팀') : null,
    differ(turnFirst) ? (now.make ? t('먼저 만들 역할') : t('먼저 답할 역할')) : null,
    ...now.members.filter((m) => m.dropped !== 'person' && !old.has(m.name)).map((m) => t('{name} 역할을 더함', { name: m.name })),
    ...[...old.keys()].filter((name) => !now.members.some((m) => m.name === name)).map((name) => t('{name} 역할을 뺌', { name })),
    ...now.members.filter((m) => m.dropped !== 'person' && old.has(m.name)).flatMap((m) => [
      // 부른 대화로 바뀌었거나, 그 대화를 다른 역할에 옮겨 비었다
      since(`chat:${m.name}`) && (m.asked || m.background || !m.joined) ? t('{name}의 대화', { name: m.name }) : null,
      m.job?.text !== old.get(m.name).job?.text ? t('{name}의 맡은 일', { name: m.name }) : null,
    ]),
    since('text') ? t('여는 글') : null,
  ].filter(Boolean);
}
/** 앞의 요청을 그린 뒤에 AI 가 그 칸을 고쳤는가. 값이 그대로여도 참이다. */
const turnTouched = (was, now) => (key) => (now.touched?.[key] ?? 0) > (was.changes ?? 0);

/** 목록의 번호로 적어 둔 것(지운 말, [빼지 않기])을 새 목록에서 같은 글의 번호로 옮긴다. 없어진 글의 것은 버린다. */
function carryPicks(set, was, now) {
  const kept = [...set].map((i) => now.indexOf(was[i])).filter((i) => i >= 0);
  set.clear();
  for (const i of kept) set.add(i);
}

/**
 * 그린 요청과 견주어, AI 가 고쳤으면 [시작] 을 잠시 막고 AI 가 고친 칸에 사람이 고른 것만 버린다. 값이 그대로여도 버린다. 사람이 창에서 바꾼 것을 말로 되돌렸을 때다. 버린
 * 것의 이름은 창을 닫을 때까지 맨 위에 남긴다. 말과 뺄 것의 목록은 AI 가 온 목록을 보내므로 같은 글에 고른 것을 지키고, 보낸 목록이 그대로일 때만 되돌리라는 말로 본다.
 */
function takeTurnChange(v) {
  const ui = turnUi;
  const was = ui.last;
  ui.last = v;
  ui.base ??= v;
  if (!was || (v.changes ?? 0) <= (was.changes ?? 0)) return;
  holdTurnStart();
  // 그사이 사람이 뺀 역할은 AI 가 뺀 것이 아니다
  const mine = new Set(was.members.filter((m) => m.dropped === 'person').map((m) => m.name));
  ui.base = { ...ui.base, members: ui.base.members.filter((m) => !mine.has(m.name)) };
  const since = turnTouched(was, v);
  if (since('rounds')) {
    if (ui.rounds !== null && ui.rounds !== v.rounds) ui.lost.add(t('횟수'));
    ui.rounds = null;
  }
  if (since('folder') && [...ui.permissions.values()].some((d) => d.read)) ui.lost.add(t('읽는 폴더'));
  const jobs = new Map(v.members.map((m) => [`role:${m.name}`, m.name]));
  for (const key of [...ui.typed.keys()]) {
    const name = jobs.get(key);
    if (key === 'rules' ? !since('rules') : name !== undefined && !since(`job:${name}`)) continue;
    if (key === 'rules' || name !== undefined) ui.lost.add(key === 'rules' ? t('규칙') : t('{name}의 맡은 일', { name }));
    ui.typed.delete(key);
  }
  if (v.talk && was.talk) {
    if (since('after') && ui.talk.after !== null) {
      ui.lost.add(t('전할 내용'));
      ui.talk.after = null;
    }
    const lists = [
      ['words', ui.talk.removed, t('전할 내용'), (x) => talkAsked(x.talk).map((w) => w.text)],
      ['leaves_out', ui.talk.cover, t('빼자고 한 것'), (x) => x.talk.leavesOut.map((y) => JSON.stringify([y.what, y.why]))],
    ];
    for (const [key, picks, label, of] of lists) {
      const [before, now] = [of(was), of(v)];
      if (!picks.size) continue;
      if (since(key) && JSON.stringify(before) === JSON.stringify(now)) {
        ui.lost.add(label);
        picks.clear();
      } else carryPicks(picks, before, now);
    }
  }
  // 처음의 값으로 되돌린 것도 방금 바꾼 것이라, 바로 앞에 그린 것과도 견준다
  ui.news = [...new Set([...turnNews(ui.base, v), ...turnNews({ ...was, members: was.members.filter((m) => !mine.has(m.name)) }, v), ...ui.lost])];
}

/** 함께 작업의 칸(joint-work.md). 읽기만 한다. 폴더와 명령은 AI 가 적은 글이라 글자로만 넣는다. 이 칸을 그린 창만 [시작] 에 make: true 를 보낸다. */
function turnWorkPart(make) {
  const { folder, git, commands = [] } = make;
  return turnPart('work', tIn('joint', '작업'), null,
    !folder
      ? h('p', { 'data-turn': 'work-screens' }, t('이 작업의 화면만 고칩니다. 파일은 고치지 않습니다.'))
      : [h('p', { 'data-turn': 'work-folder' }, t('이 폴더의 파일을 고칩니다: {folder}', { folder })), h('p', { 'data-turn': 'work-screens' }, t('이 작업의 화면도 고칠 수 있습니다.'))],
    commands.length ? [h('p', null, t('실행할 명령')), h('ul', { class: 'turn-commands', 'data-turn': 'work-commands' }, commands.map((c) => h('li', null, c)))] : null,
    !folder ? null : [
      h('p', { class: git ? 'meta' : null, 'data-turn': 'work-git' }, git
        ? t('git 이 있는 폴더라서 무엇이 바뀌었는지 git 으로 볼 수 있습니다.')
        : t('git 이 없는 폴더입니다. AIC 는 바뀐 파일을 되돌리지 못하니 필요하면 먼저 복사해 두세요.')),
      h('p', { class: 'meta', 'data-turn': 'work-permission' }, t('권한을 묻는 대화창은 내가 답할 때까지 멈춰 기다립니다. 오래 떠나 있을 거면 시작하기 전에 각 대화창의 권한 설정을 확인하세요.')),
    ]);
}

/** 앱별 요금 방식과 실행 횟수를 한 번에 보인다. 폴더와 웹 권한은 각 역할 아래에서 고른다. */
function turnRunPart(v, rounds) {
  if (!v.background) return null;
  const paysText = ([engine, pays]) => {
    const { app, plan } = TURN_ENGINES[engine];
    return { plan: t('{app} 는 내 {plan} 구독의 사용량을 씁니다.', { app, plan }), key: t('{app} 는 답할 때마다 API 요금이 청구됩니다.', { app }) }[pays] ?? t('{app} 는 내 {plan} 구독의 사용량이나 API 요금을 씁니다.', { app, plan });
  };
  const pays = turnRunPays(v);
  return turnPart('background', t('백그라운드'), null,
    h('p', null, t('백그라운드 AI 는 대화창 없이 답합니다.'), ' ', h('span', { 'data-turn': 'background-runs' }, turnRunsText(v, rounds)), ' ', t('강도를 높이면 답이 늦어지고 사용량이 늘 수 있습니다.')),
    Object.entries(pays).map((x) => h('p', { 'data-turn-pays': x[0] }, paysText(x))));
}
/** 실패하면 한 번 더 실행하므로 그것은 따로 알린다. */
const turnRunsText = (v, rounds) => t('최대 {count}번 실행하고, 실패하면 더 실행할 수 있습니다.', { count: rounds * turnPresent(v).filter((m) => m.background).length });

/** 확인 창의 내용. 알림이 올 때마다 다시 그리고, 고른 횟수와 펼친 글과 초점은 그대로 둔다. */
function renderTurnDialog() {
  if (turnUi.composing) {
    turnChats.wanted = true;
    return;
  }
  const v = turnsNow;
  takeTurnChange(v);
  // 역할의 대화가 바뀌었을 수 있다. 다음 때를 기다리지 않고 목록을 다시 읽는다
  if (turnChats.asked !== v.seen) readTurnChats(turnChats.list);
  const team = teamNamed(v.team);
  const away = (team?.roles ?? []).map((r) => r.name).filter((name) => !v.members.some((m) => !m.dropped && turnSame(m.name, name)));
  const all = turnPresent(v);
  const missing = all.filter((m) => !m.joined);
  const stuck = [v.control, ...all].filter((p) => p.joined !== false && !p.wakeable);
  const why = missing.length
    ? t('아직 시작할 수 없습니다. 들어오지 않은 AI: {names}', { names: turnNames(missing) })
    : stuck.length
      ? t('아직 시작할 수 없습니다. 깨울 수 없는 AI: {names}', { names: turnNames(stuck) })
      : turnTalkWhy();
  // 붙여 넣은 대화가 들어왔거나 앞의 대화를 대신했으면 붙여 넣으라는 글과 펴 둔 줄을 내린다. 여러 역할의 것을 펴 두었으면 저마다 본다
  const done = (name, was) => {
    const m = all.find((x) => x.name === name);
    return !m || Boolean(m.background) || turnTaken(was, m);
  };
  for (const [name, was] of turnUi.open) if (done(name, was)) turnUi.open.delete(name);
  if (turnUi.copied && done(turnUi.copied.name, turnUi.copied.seat)) turnUi.copied = null;
  const now = turnUi.rounds ?? v.rounds;
  const [rounds, warn] = turnRoundsPick('rounds', now, (n) => {
    turnUi.rounds = n;
    turnBody.querySelector('[data-turn="start"]').textContent = startText(n);
    const most = turnBody.querySelector('[data-turn="background-runs"]');
    if (most) most.textContent = turnRunsText(v, n);
  });
  const news = turnUi.news.length ? t('방금 AI 가 바꾼 것: {list}', { list: turnUi.news.join(', ') }) : '';
  drawTurnBody(
    h('p', { class: 'meta', 'data-turn': 'filled' }, t('AI 가 말씀대로 채웠습니다. 맞으면 [시작] 을 누르세요.'), ' ', t('고칠 것은 여기서 바꾸거나 진행을 맡은 "{chat}" 대화창에 말하세요. 예: "보안 역할도 넣어 줘"', { chat: turnLeadName(v) })),
    h('p', { class: 'turn-news', role: 'status', 'data-turn': 'news' }, news),
    turnPart('topic', t('주제'), null, h('span', { 'data-turn': 'topic' }, v.topic)),
    v.make ? turnWorkPart(v.make) : null,
    askedTalkPart(),
    turnPart('lead', t('진행'), null, h('ul', { class: 'turn-rows' }, turnRow(v.control, false))),
    turnPart('members', t('참가'), null,
      v.team ? h('p', { class: 'meta', 'data-turn': 'team' }, [t('저장한 팀: {name}', { name: v.team }), away.length ? t('이번에 빠진 역할: {names}', { names: away.join(', ') }) : null].filter(Boolean).join('. ')) : null,
      h('ul', { class: 'turn-rows' }, all.map((m) => turnRow(m, all.length > 1))),
      chatElsewhere(all.filter((m) => m.joined).map((m) => turnPartChat(m.name))),
      h('p', { id: 'turnCopied', class: 'turn-copied', role: 'status' }, turnUi.copied?.text)),
    turnRunPart(v, now),
    v.rules ? rulesPart(turnUi, team?.rules) : team?.rules ? turnPart('rules', t('규칙'), null, unusedText('rules')) : null,
    turnPart('rounds', t('횟수'), null, rounds, team && team.rounds !== v.rounds ? h('p', { class: 'meta', 'data-turn': 'team-rounds' }, t('저장한 팀은 {count}회입니다.', { count: team.rounds })) : null),
    turnFoot(
      v.make
        ? t('시작하면 AI 들이 사람 없이 이 작업을 이어서 합니다. AIC 는 대화창이 다른 파일을 고치거나 다른 명령을 실행하는 것을 막지 못합니다.')
        : TURN_NOTE(),
      // 내려서 읽는 동안 폴더나 명령이 바뀌면 맨 위의 글이 보이지 않는다. [시작] 옆에도 적는다
      [warn, v.make && news ? h('p', { class: 'turn-news', 'data-turn': 'news-foot' }, news) : null],
      turnUi.error,
      why ? h('p', { id: 'turnWhy', class: 'turn-why', 'data-turn': 'why' }, why) : null,
      button(t('안 하기'), () => turnAction('decline'), 'btn', { disabled: turnUi.busy, 'data-turn': 'decline', 'data-home-field': 'turn-decline' }),
      button(t('닫기'), closeTurnDialog, 'btn', { 'data-turn': 'later', 'data-home-field': 'turn-later' }),
      button(startText(now), () => turnAction('start', { seen: v.seen, rounds: turnUi.rounds ?? v.rounds, ...(v.make ? { make: true } : {}), ...(v.background ? { pays: turnRunPays(v), permissions: turnApprovals(v) } : {}), ...turnTalkChoice(), ...turnSetupChoice() }), 'btn primary', { disabled: !turnStartable(), 'aria-describedby': why ? 'turnWhy' : null, 'data-turn': 'start', 'data-home-field': 'turn-start' }),
    ),
  );
}

/** 토론을 시작하기 전에 알리는 글. 함께 작업이면 다른 글이다. */
const TURN_NOTE = () => t('시작하면 AI 들이 사람 없이 이어서 글을 씁니다. AIC 는 대화창이 파일을 고치거나 명령을 실행하는 것을 막지 못합니다.');
/** 창의 아래에 늘 보이는 칸. 목록이 길어도 주의할 것(note), 100회의 경고, 거절된 까닭, 시작할 수 없는 까닭이 버튼과 함께 보인다. */
function turnFoot(note, warn, error, why, ...buttons) {
  return h(
    'div',
    { class: 'turn-foot' },
    h('p', { class: 'turn-note' }, note),
    warn,
    turnCursorOff(),
    h('p', { class: 'warn-text', role: 'alert', 'data-turn': 'error' }, error),
    why,
    h('div', { class: 'actions' }, buttons),
  );
}

/** 커서를 바로 넘기는 설정이 꺼져 있으면 시작하기 전에 켜라고 알린다(rawdev 2026-12-25). 꺼 둔 채로도 시작할 수 있다. 켜면 이 줄이 없어진다. */
function turnCursorOff() {
  if (cursorToAi) return null;
  const on = async () => {
    const o = turnOpen ?? turnUi;
    o.error = await chooseCursorToAi(true);
    renderTurns();
  };
  return h('p', { class: 'talk-lost', 'data-turn': 'cursor-off' }, !turnOpen && turnsNow?.make ? t('"AI 가 요청하면 커서 넘기기" 설정이 꺼져 있습니다. 내가 화면에서 고치는 동안 공동 작업이 멈춰 기다릴 수 있으니, 켜고 시작하세요.') : t('"AI 가 요청하면 커서 넘기기" 설정이 꺼져 있습니다. 내가 화면에서 고치는 동안 토론이 멈춰 기다릴 수 있으니, 켜고 시작하세요.'), ' ', button(t('켜기'), on, 'btn', { 'aria-label': t('AI 가 요청하면 커서 넘기기 켜기'), 'data-turn': 'cursor-on', 'data-home-field': 'turn-cursor-on' }));
}

/** 사람이 누른 것을 보낸다. 답에 바뀐 상태가 들어 있다. 거절되면 까닭을 보이고 지금 상태를 다시 읽는다. */
async function turnAction(action, extra = {}) {
  const v = turnsNow;
  const doc = documentId;
  if (!v || turnUi.busy) return;
  const ui = turnUi;
  ui.busy = true;
  ui.error = '';
  ui.errorAt = null;
  if (!turnDialog.hidden) renderTurnDialog();
  const out = await api(`/api/documents/${encodeURIComponent(doc)}/turns`, { method: 'POST', body: JSON.stringify({ action, id: v.id, ...extra }) }).catch((err) => ({ ok: false, summary: err.message }));
  ui.busy = false;
  if (doc !== documentId) return;
  const failed = out.ok === false;
  if (failed) {
    if (turnDialog.hidden || turnUi !== ui) setStatus(refusalText(out), true);
    else ui.error = refusalText(out);
  } else if (action === 'decline') setStatus(v.make ? t('AI 공동 작업 요청을 거절했습니다') : t('AI 토론 요청을 거절했습니다'));
  if (!failed) {
    // 누르기 전에 보낸 읽기의 답이 이 답을 덮지 않게 한다
    turnRun = null;
    turnsNow = turnsOf(out);
    if (action === 'stop') ui.stopped = true;
    // 보낸 것은 토론에 적혀 돌아온다
    if (action === 'start') ui.typed.clear();
    if (action === 'start' || action === 'stop') ui.permissions.clear();
    if (action === 'retry' || action === 'revoke') ui.permissions.delete(v.members.find((m) => m.name === extra.member)?.background?.role);
    if (action === 'revoke') ui.showPermissions = true;
  }
  const opened = !turnDialog.hidden;
  const inBand = turnBandEl.contains(document.activeElement);
  renderTurns();
  // 누른 버튼이 창이나 띠에서 없어졌으면 초점을 띠에 둔다
  if ((opened && turnDialog.hidden) || (inBand && !turnBandEl.contains(document.activeElement))) turnBandEl.focus();
  if (failed) {
    await refreshTurns(true);
    ui.errorAt = turnStateKey(turnsNow);
  }
}

// ---- 토론에 전하는 말 ----
// 사람의 처음 말씀과 앞 토론의 결론은 AIC 가 다음 토론에 전한다(discussion-context.md). 두 창에서 [시작] 앞에 그것을 보이고 고르게 한다. 말은 AI 가 옮겨 적은
// 글이거나 앞 토론의 글이라 글자로만 넣는다. 사람이 급히 [시작] 을 누르므로 짧은 것만 펴 두고, 긴 말과 앞의 것은 접는다.

/** 창 하나에서 고른 것. after 는 고르기 전이면 null, more 는 시작하는 창에서 사람이 고치기 전이면 null(주제와 같다)이다. removed 와 cover 는 AI 가 요청한 것의 번호, aside 는 "<기록 id> <번호>", folds 는 펼친 것이다. */
function turnTalkUi(more) {
  return { after: null, more, removed: new Set(), cover: new Set(), aside: new Set(), folds: new Set() };
}

/** 끝난 토론의 기록(GET turns?talks=1). 창이 열릴 때 읽고, 읽지 못했으면 창이 열려 있는 동안 다시 읽는다. kept 는 새로 읽는 동안 보일 앞의 목록이다. */
async function readTurnTalks(kept = null) {
  const run = { ...turnTalksFor(documentId), list: kept };
  turnTalks = run;
  while (turnTalks === run) {
    const out = await api(`/api/documents/${encodeURIComponent(run.doc)}/turns?talks=1`, { waitNote: false }).catch(() => null);
    if (turnTalks !== run || run.doc !== documentId) return;
    run.failed = !Array.isArray(out?.talks);
    if (!run.failed) {
      run.list = out.talks;
      run.unrecorded = out.unrecorded === true;
    }
    renderTurns();
    if (!run.failed) return;
    await new Promise((r) => setTimeout(r, TURN_CHATS_MS));
    if (turnDialog.hidden && talkDialog.hidden) return;
  }
}

/** 사람이 쓴 말. 줄은 그대로 두고, 화면에 보이지 않는 글자를 뺀다. 코어(talks.ts)가 받지 않는 글자다. */
const turnWordText = (text) => text.split(/\r\n?|[\n\u2028\u2029]/).map((l) => l.replaceAll('\t', ' ').replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, '')).join('\n').trim();
const talkDay = (row) => new Date(row.endedAt).toLocaleDateString(dateLocale(), { dateStyle: 'medium' });
/** 고르는 칸의 한 줄에 날짜까지 보이게 긴 주제를 줄인다. */
const talkTitle = (row) => (row.topic.length > 36 ? `${row.topic.slice(0, 36)}…` : row.topic);

/** 열린 창에서 지금 고른 것으로 정해지는 것. 코어의 chosenTalk(talks.ts)와 같게 가른다. 요청의 창이면 draft 가 있다. 말을 전하기 전의 토론이면 null 이다. */
function turnTalkNow() {
  const o = turnOpen ?? turnUi;
  const draft = turnOpen ? null : turnsNow?.talk;
  if (!turnOpen && !draft) return null;
  const { talk } = o;
  const list = turnTalks.list ?? [];
  const before = draft ? draft.after : list.find((x) => !x.imported && x.screen === o.instance)?.id;
  const after = talk.after ?? before ?? 'new';
  const row = list.find((x) => x.id === after) ?? null;
  const asked = (draft ? talkAsked(draft) : []).map((w, i) => ({ ...w, i, removed: talk.removed.has(i) }));
  const lead = after === 'new' ? asked.find((w) => !w.removed) ?? null : null;
  // 새로 시작할 때 처음 말씀보다 앞에서 지운 말. 접히면 지운 것을 모른 채 다른 말로 시작하므로 그 자리에 둔다
  const dropped = after === 'new' ? asked.slice(0, lead ? lead.i : asked.length) : [];
  const first = lead ?? (after === 'new' ? null : row?.first ?? draft?.first ?? null);
  const more = turnWordText(talk.more ?? turnTopicText(o.topic));
  return {
    talk, draft, list, after, row, first, more, dropped,
    words: asked.filter((w) => w !== lead && !dropped.includes(w) && (after === 'new' || w.text !== first?.text)),
    from: list.find((x) => x.id === row?.resultOf) ?? null,
  };
}

/** 아직 시작할 수 없는 까닭. 앞 토론이 있는지 보기 전에 시작하면 이어지지 않은 것을 사람이 모른다. */
function turnTalkWhy() {
  const now = turnTalkNow();
  if (!now) return '';
  if (!turnTalks.list) return turnTalks.failed ? t('앞 토론을 읽지 못했습니다. 다시 읽는 중입니다.') : t('앞 토론을 읽는 중입니다.');
  if (now.first || now.more) return '';
  return now.draft ? t('처음 말씀이 없습니다. "더 전할 말" 에 적으세요.') : t('이 토론에 바라는 것을 적으세요.');
}

/** [시작] 에 함께 보내는 것(protocol 의 TalkChoice). */
function turnTalkChoice() {
  const now = turnTalkNow();
  if (!now) return {};
  const { talk, from } = now;
  const coverAside = (from?.result.aside ?? []).flatMap((_, i) => (talk.aside.has(`${from.id} ${i}`) ? [i] : []));
  return { talk: { after: now.after, removed: [...talk.removed], more: now.more, cover: [...talk.cover], coverAside } };
}

/** 접었다 펴는 칸. 펼친 것은 다시 그려도 남는다. */
const talkFold = (folds, key, label, ...kids) =>
  h('details', { class: 'talk-fold', open: folds.has(key), 'data-talk-fold': key, on: { toggle: (ev) => { folds[ev.target.open ? 'add' : 'delete'](key); fitTalkTexts(); } } }, h('summary', { 'data-home-field': `talk-fold-${key}` }, label), kids);

/** 긴 말. 세 줄(이번에 하신 말씀은 두 줄, 줄여 보이는 곳은 cut 이 정한 줄)까지 보이고 [더 보기] 로 모두 본다. 다 들면 버튼이 없다(fitTalkTexts). */
function talkText(folds, key, text, cut = '') {
  const body = h('p', { class: `talk-text ${cut}${folds.has(key) ? ' open' : ''}` }, text);
  const label = () => (folds.has(key) ? t('접기') : t('더 보기'));
  const more = button(label(), () => {
    folds[folds.has(key) ? 'delete' : 'add'](key);
    body.classList.toggle('open', folds.has(key));
    more.textContent = label();
  }, 'talk-more-btn', { 'data-talk-more': key, 'data-home-field': `talk-more-${key}` });
  return [body, more];
}
/** [더 보기] 는 글이 잘렸을 때만 보인다. 접힌 칸 안의 것은 펼 때 다시 본다. */
function fitTalkTexts() {
  for (const el of turnBody.querySelectorAll('.talk-text:not(.open)')) el.nextElementSibling.hidden = el.scrollHeight <= el.clientHeight + 1;
}
window.addEventListener('resize', fitTalkTexts);

/** 눌러 바꾸고 다시 누르면 되돌리는 버튼. */
const talkToggle = (set, key, label, id, what) =>
  button(set.has(key) ? t('되돌리기') : label, () => { set[set.has(key) ? 'delete' : 'add'](key); renderTurns(); }, 'btn', { 'aria-label': `${set.has(key) ? t('되돌리기') : label}: ${what.slice(0, 40)}`, disabled: (turnOpen ?? turnUi).busy, 'data-talk': id, 'data-home-field': `talk-${id}` });

/** 줄이 셋을 넘으면 나머지를 접는다. 새 말이 이기므로 말은 앞의 것을 접는다(old). */
function talkList(folds, key, rows, old, label) {
  if (!rows.length) return [];
  const list = (part) => h('ul', { class: old ? 'talk-rows talk-words' : 'talk-rows' }, part);
  if (rows.length <= 3) return [list(rows)];
  const shown = list(old ? rows.slice(-3) : rows.slice(0, 3));
  const rest = talkFold(folds, key, label(rows.length - 3), list(old ? rows.slice(0, -3) : rows.slice(3)));
  return old ? [rest, shown] : [shown, rest];
}

/** AI 가 하신 말씀 그대로를 갖고 있지 않아 기억나는 대로 적은 말. 안내(turns/text.ts)대로 이렇게 시작한다. */
const TALK_RECALLED = /^From memory:\s*(?=\S)/i;
const talkRecalled = (w) => w.by === 'ai' && TALK_RECALLED.test(w.text);
const talkWord = (w) => (talkRecalled(w) ? w.text.replace(TALK_RECALLED, '') : w.text);
const talkBy = (w) => (w.by === 'import' ? t('가져온 작업의 글') : w.by === 'person' ? t('AIC 에 직접 쓴 말') : talkRecalled(w) ? t('AI 가 기억나는 대로 적은 말이라 하신 말씀과 다를 수 있습니다') : t('AI 가 대화창에서 옮겨 적은 말'));
/** 앞 토론에서 한 말. 이어진 토론들의 처음 말씀 말고 나머지를 말한 차례로 준다. */
const talkEarlier = (list, row) => [...(row?.chain ?? [])].reverse().flatMap((id) => { const x = list.find((r) => r.id === id); return x ? x.words : []; });
/** 함께 작업이 확인하지 못한 채 끝낸 것(joint-work.md). 토론에는 없다. */
const talkUnchecked = (result) => (result?.unchecked ? [h('h3', null, t('확인하지 못한 것')), h('p', { class: 'talk-text open' }, result.unchecked)] : []);
/** 앞에서 하신 말씀과 앞 토론의 결론. 두 창과 [처음 말씀 보기] 가 함께 쓴다. */
function talkBefore(folds, list, row) {
  const words = talkEarlier(list, row);
  const from = list.find((x) => x.id === row?.resultOf);
  return [
    words.length ? talkFold(folds, 'before', t('앞에서 하신 말씀 {count}개', { count: words.length }), h('ul', { class: 'talk-rows' }, words.map((w) => h('li', null, h('div', null, h('p', { class: 'talk-text open' }, talkWord(w)), h('span', { class: 'meta' }, talkBy(w))))))) : null,
    from ? talkFold(folds, 'result', from.made ? t('앞 공동 작업의 결론') : t('앞 토론의 결론'), h('p', { class: 'meta' }, `${talkTitle(from)}, ${talkDay(from)}`), h('p', { class: 'talk-text open' }, from.result.answer), ...talkUnchecked(from.result)) : null,
    row && !from ? h('p', { class: 'meta' }, row.made ? t('앞 공동 작업은 결론 없이 끝났습니다.') : t('앞 토론은 결론 없이 끝났습니다.')) : null,
  ];
}

/** 이어 갈 토론을 적는 글. */
const talkAfterText = (x) => {
  const said = { topic: talkTitle(x), date: talkDay(x) };
  if (x.made) return x.imported ? t('가져온 공동 작업에 이어서: {topic}, {date}', said) : t('앞 공동 작업에 이어서: {topic}, {date}', said);
  return x.imported ? t('가져온 작업의 토론에 이어서: {topic}, {date}', said) : t('앞 토론에 이어서: {topic}, {date}', said);
};
/** 이어지지 않은 앞 토론이 있다는 경고. 이어 가는 토론이라도 알린다. 앞의 토론 하나가 잘못 "새로" 로 열렸으면 그 앞이 모두 빠진다. */
function talkLost(now) {
  const lost = now.list.find((x) => !x.imported && !now.row?.chain.includes(x.id));
  if (!lost) return null;
  const o = turnOpen ?? turnUi;
  const go = () => {
    now.talk.after = lost.id;
    o.error = '';
    renderTurns();
    // 누른 버튼은 없어지거나 다른 토론의 것이 된다
    (turnBody.querySelector('[data-turn="talk-after"]') ?? turnBody.querySelector('[data-turn-edit="talk"]'))?.focus({ preventScroll: true });
  };
  return h('p', { class: 'talk-lost', 'data-turn': 'talk-lost' }, t('앞 토론 "{topic}"({date})의 내용은 이번 AI 들에게 전해지지 않습니다.', { topic: talkTitle(lost), date: talkDay(lost) }), ' ', button(t('이어서 하기'), go, 'btn', { disabled: o.busy, 'data-turn': 'talk-continue', 'data-home-field': 'talk-continue' }));
}

/** 앞 토론에 이어서 할지, 새로 할지 고르는 칸. 앞 토론이 없으면 없다. */
function talkAfterPick(now) {
  const { talk, list, after } = now;
  if (!list.length) return [];
  const shown = list.slice(0, TURN_TALKS_SHOWN);
  for (const id of [after, now.draft?.after]) {
    const x = list.find((r) => r.id === id);
    if (x && !shown.includes(x)) shown.push(x);
  }
  const lost = talkLost(now);
  const isNew = after === 'new';
  const pick = (id) => { talk.after = id; (turnOpen ?? turnUi).error = ''; renderTurns(); };
  return [
    h(
      'select',
      { class: 'talk-after', disabled: (turnOpen ?? turnUi).busy, 'aria-label': !turnOpen && turnsNow?.make ? t('앞의 것에 이어서 할지 고르기') : t('앞 토론에 이어서 할지 고르기'), 'data-turn': 'talk-after', 'data-home-field': 'talk-after', on: { change: (ev) => pick(ev.target.value) } },
      shown.map((x) => h('option', { value: x.id, selected: x.id === after }, talkAfterText(x))),
      h('option', { value: 'new', selected: after === 'new' }, t('처음부터 새로')),
    ),
    isNew && lost ? null : h('p', { class: 'meta', 'data-turn': 'talk-after-note' }, isNew ? t('앞 토론 내용을 전하지 않습니다.') : now.from ? t('AI 들이 처음 말씀과 앞 결론을 받습니다.') : t('AI 들이 처음 말씀을 받습니다.')),
    lost,
  ];
}

/** 사람이 말을 적는 칸. 옮겨 적은 말이 하나도 남지 않은 요청이면 이 글이 있어야 시작할 수 있어, 칠 때마다 까닭까지 다시 그린다. */
const talkField = (now, label) =>
  h('textarea', { rows: 1, maxlength: TURN_WORD_MAX, value: now.talk.more ?? turnTopicText((turnOpen ?? turnUi).topic), disabled: (turnOpen ?? turnUi).busy, 'aria-label': label, 'data-turn': 'talk-more', 'data-home-field': 'talk-more', on: typedOn((v) => { now.talk.more = v; }, Boolean(now.draft) && !now.first) });

/** 앞 토론에서 AI 들이 미뤄 둔 것의 줄. 사람이 확인한 것이 아니라 [빼지 않기] 로 이번에 다루게 할 수 있다. */
const talkAsides = (now, mark) => (now.from?.result.aside ?? []).map((x, i) => talkAsideRow(now.talk, now.talk.aside, `${now.from.id} ${i}`, `aside-${now.from.id}-${i}`, x, mark));
function talkAsideRow(talk, set, key, id, x, mark) {
  const kept = set.has(key);
  return h(
    'li',
    { 'data-talk-row': id, class: kept ? 'kept' : '' },
    h('div', null, talkText(talk.folds, id, x.what + '\n' + t('까닭: {why}', { why: x.why })), h('span', { class: 'meta' }, [mark, kept ? t('이번에 다루게 합니다') : null].filter(Boolean).join(', '))),
    talkToggle(set, key, t('빼지 않기'), id, x.what),
  );
}
const talkRest = (count) => t('나머지 {count}개', { count });
const talkSaved = () => h('p', { class: 'meta', 'data-turn': 'talk-saved' }, t('이 내용은 작업에 함께 저장되어, 이 작업을 받거나 여는 사람도 읽을 수 있습니다.'));

/** 이어 가는 토론, 앞 토론에서 AI 들이 미뤄 둔 것, [빼지 않기] 를 누른 것. 두 창의 닫힌 칸이 함께 쓴다. */
function talkBriefEnds(now) {
  const { talk, draft, from, row } = now;
  const kept = [...(draft?.leavesOut ?? []).filter((_, i) => talk.cover.has(i)), ...(from?.result.aside ?? []).filter((_, i) => talk.aside.has(`${from.id} ${i}`))].map((x) => x.what).join(', ');
  const aside = (from?.result.aside ?? []).filter((_, i) => !talk.aside.has(`${from.id} ${i}`)).map((x) => x.what).join(', ');
  return {
    after: [row ? h('p', { class: 'meta', 'data-turn': 'talk-continues' }, talkAfterText(row)) : null, talkLost(now)],
    aside: aside ? h('div', { class: 'talk-line talk-out', 'data-turn': 'talk-aside' }, talkText(talk.folds, 'brief-aside', t('앞 토론에서 AI 들이 미뤄 둔 것: {list}', { list: aside }), 'two')) : null,
    kept: kept ? h('div', { class: 'talk-line', 'data-turn': 'talk-kept' }, talkText(talk.folds, 'brief-kept', t('꼭 다루게 한 것: {list}', { list: kept }), 'two')) : null,
  };
}

/** AI 가 요청한 토론에서 AI 들에게 전할 것. 닫혀 있으면 사람이 고른 것까지 넣은 짧은 글이고, 처음 말씀이 없으면 적을 수 있게 저절로 편다. */
function askedTalkPart() {
  const now = turnTalkNow();
  if (!now) return null;
  const open = turnUi.edit.has('talk') || !now.first;
  return turnPart('talk', t('전할 내용'), now.first ? turnEdit(turnUi, 'talk', t('전할 내용')) : null,
    turnTalks.unrecorded ? h('p', { class: 'talk-lost', 'data-turn': 'talk-unrecorded' }, t('앞 토론의 기록이 없어 AI 가 앞 말씀을 옮겨 적었습니다. 처음 말씀부터 있는지 보세요.')) : null,
    open ? askedTalkOpen(now) : askedTalkBrief(now),
    talkSaved());
}

/** 닫힌 칸. 처음 말씀과 새 말씀 셋을 한 줄씩 보인다. AI 가 쓴 글이 말없이 잘리지 않게, 줄인 글에는 [더 보기] 가 있고 접은 말은 수를 적는다. */
function askedTalkBrief(now) {
  const { talk, draft, first, more } = now;
  const [, ...said] = [first, ...now.words.filter((w) => !w.removed), ...(more ? [{ text: more, by: 'person', i: 'more' }] : [])];
  const line = (w) => h('li', null, h('div', { class: 'talk-line' }, talkText(talk.folds, `brief-${w.i ?? 'first'}`, talkWord(w), 'one')), talkRecalled(w) || w.by === 'import' ? h('span', { class: 'meta' }, talkBy(w)) : null);
  const out = draft.leavesOut.filter((_, i) => !talk.cover.has(i)).map((x) => x.what).join(', ');
  const { after, aside, kept } = talkBriefEnds(now);
  return [
    after,
    h('ul', { class: 'talk-brief', 'data-turn': 'talk-brief' }, line(first), said.length > 3 ? h('li', null, talkFold(talk.folds, 'brief', t('그 앞의 말씀 {count}개', { count: said.length - 3 }), h('ul', { class: 'talk-brief' }, said.slice(0, -3).map(line)))) : null, said.slice(-3).map(line)),
    talk.removed.size ? h('p', { class: 'meta', 'data-turn': 'talk-removed' }, t('내가 지운 말 {count}개', { count: talk.removed.size })) : null,
    out ? h('div', { class: 'talk-line talk-out', 'data-turn': 'talk-out' }, talkText(talk.folds, 'brief-out', t('AI 가 빼자고 한 것: {list}', { list: out }), 'two')) : null,
    aside,
    kept,
  ];
}

/** 편 칸. 처음 말씀은 AI 가 옮겨 적은 것일 수 있어 지울 수 있다. */
function askedTalkOpen(now) {
  const { talk, draft, first, row, dropped } = now;
  const said = (w) => h(
    'li',
    { 'data-talk-row': `word-${w.i}`, class: w.removed ? 'removed' : '' },
    h('div', null, talkText(talk.folds, `word-${w.i}`, talkWord(w)), w.removed ? h('span', { class: 'meta' }, t('전하지 않습니다')) : talkRecalled(w) ? h('span', { class: 'meta' }, talkBy(w)) : null),
    talkToggle(talk.removed, w.i, t('지우기'), `word-${w.i}`, talkWord(w)),
  );
  return [
    ...talkAfterPick(now),
    h('h4', null, t('처음 말씀')),
    dropped.length ? h('ul', { class: 'talk-rows talk-dropped' }, dropped.map(said)) : null,
    first
      ? h('ul', { class: 'talk-rows', 'data-turn': 'talk-first' }, first.i === undefined ? h('li', null, h('div', null, talkText(talk.folds, 'first', talkWord(first)), h('span', { class: 'meta' }, talkBy(first)))) : said(first))
      : h('p', { class: 'meta', 'data-turn': 'talk-first' }, t('아래 "더 전할 말" 에 적은 글이 처음 말씀이 됩니다.')),
    h('h4', null, t('이번에 하신 말씀')),
    h('p', { class: 'meta' }, now.words.length ? t('AI 가 대화창에서 옮겨 적은 글입니다. 다르게 적혔으면 지우고 아래에 적으세요.') : t('AI 가 더 옮겨 적은 말씀이 없습니다.')),
    ...talkList(talk.folds, 'words', now.words.map(said), true, (count) => t('그 앞의 말씀 {count}개', { count })),
    h('label', { class: 'talk-field' }, t('더 전할 말'), talkField(now, t('더 전할 말'))),
    h('h4', null, t('AI 가 이번에 빼자고 한 것')),
    draft.leavesOut.length ? null : h('p', { class: 'meta', 'data-turn': 'talk-nothing' }, t('AI 가 빼겠다고 적은 것이 없습니다.')),
    ...talkList(talk.folds, 'out', [...draft.leavesOut.map((x, i) => talkAsideRow(talk, talk.cover, i, `out-${i}`, x, '')), ...talkAsides(now, t('앞 토론에서 AI 들이 미뤄 둔 것'))], false, talkRest),
    ...talkBefore(talk.folds, now.list, row),
  ];
}

/** 사람이 대화를 골라 시작하는 창의 같은 칸. 말을 옮겨 적은 AI 가 없으므로 사람이 쓴 것만 있다. 앞 토론이 없으면 바라는 것만 있다. */
function openTalkPart() {
  const now = turnTalkNow();
  const wish = turnPart('wish', t('바라는 것'), null, talkField(now, now.after === 'new' ? t('이 토론에 바라는 것') : t('이번에 하실 말씀')), talkSaved());
  if (!now.list.length && !turnTalks.unrecorded) return [wish];
  const { after, aside, kept } = talkBriefEnds(now);
  return [wish, turnPart('talk', t('앞 토론'), now.list.length ? turnEdit(turnOpen, 'talk', t('앞 토론')) : null,
    turnTalks.unrecorded ? h('p', { class: 'talk-lost', 'data-turn': 'talk-unrecorded' }, t('앞 토론의 기록이 없어 AIC 가 앞 내용을 전하지 못합니다. 이어서 하려면 처음 말씀부터 적으세요.')) : null,
    turnOpen.edit.has('talk') ? openTalkMore(now) : [after, aside, kept, now.after === 'new' && !talkLost(now) && now.list.length ? h('p', { class: 'meta' }, t('처음부터 새로')) : null])];
}
function openTalkMore(now) {
  const { talk, first, row } = now;
  const asides = talkAsides(now, '');
  return [
    ...talkAfterPick(now),
    ...(first ? [h('h4', null, t('처음 말씀')), h('ul', { class: 'talk-rows', 'data-turn': 'talk-first' }, h('li', null, h('div', null, talkText(talk.folds, 'first', talkWord(first)), h('span', { class: 'meta' }, talkBy(first)))))] : []),
    ...(asides.length ? [h('h4', null, t('앞 토론에서 AI 들이 미뤄 둔 것')), ...talkList(talk.folds, 'out', asides, false, talkRest)] : []),
    ...talkBefore(talk.folds, now.list, row),
  ];
}

/** 그린 뒤에 칸의 높이와 [더 보기] 를 맞춘다. 높이를 재는 동안 창이 잠시 짧아지므로 보던 곳을 되돌린다. 초점이 있던 칸이 없어졌으면 그 줄의 [고치기] 나 제목으로 옮긴다. */
function drawTurnBody(...kids) {
  const box = turnBody.parentElement;
  const fields = () => [...turnBody.querySelectorAll('textarea')];
  const top = box.scrollTop;
  const at = turnBody.contains(document.activeElement) ? document.activeElement : null;
  const line = at?.closest?.('[data-turn-at]')?.dataset.turnAt ?? at?.closest?.('[data-turn-part]')?.dataset.turnPart;
  const inField = new Map(fields().filter((el) => el.scrollTop).map((el) => [el.dataset.homeField, el.scrollTop]));
  document.getElementById('turnTitle').textContent = turnSave ? t('팀으로 저장') : !turnOpen && turnsNow?.make ? t('AI 공동 작업 시작하기') : t('AI 토론 시작하기');
  keepFocus(turnBody, () => turnBody.replaceChildren(...kids.flat().filter((x) => x !== null)));
  growTurnFields();
  fitTalkTexts();
  if (at && !turnBody.contains(document.activeElement)) ((line && turnBody.querySelector(`[data-turn-edit="${CSS.escape(line)}"]`)) || document.getElementById('turnTitle')).focus({ preventScroll: true });
  box.scrollTop = top;
  for (const el of fields()) if (inField.has(el.dataset.homeField)) el.scrollTop = inField.get(el.dataset.homeField);
}

// [처음 말씀 보기]. 기다리거나 돌거나 끝난 토론에 전한 것을 읽기만 한다.
let talkSeen = null; // 열려 있는 창의 { id, folds, key }

function openTalkDialog() {
  if (!turnsNow?.talk) return;
  talkSeen = { id: turnsNow.id, folds: new Set(), key: null };
  talkDialog.hidden = false;
  readTurnTeams();
  // 다른 탭에서 끝난 토론이 있을 수 있어 늘 다시 읽는다
  readTurnTalks(turnTalks.doc === documentId ? turnTalks.list : null);
  renderTalkDialog();
  document.getElementById('talkTitle').focus();
}
function closeTalkDialog() {
  talkSeen = null;
  talkDialog.hidden = true;
  turnBandEl.focus();
  // 읽는 동안 AI 가 요청을 고쳤으면 미뤄 둔 시작하는 창을 연다
  renderTurns();
}

function renderTalkDialog() {
  if (!talkSeen) return;
  const v = turnsNow;
  if (!v?.talk || v.id !== talkSeen.id || !homeEl.hidden) {
    talkSeen = null;
    talkDialog.hidden = true;
    return;
  }
  const key = JSON.stringify([v.state, v.talk, v.members, v.rules, turnTeams.readable, turnTalks.list?.length]);
  if (key === talkSeen.key) return;
  talkSeen.key = key;
  const { folds } = talkSeen;
  const { after, first, words, leavesOut, result } = v.talk;
  const list = turnTalks.list ?? [];
  const row = list.find((x) => x.id === after) ?? null;
  const text = (x) => h('p', { class: 'talk-text open' }, x);
  const asides = (title, all) => (all.length ? [h('h3', null, title), h('ul', { class: 'talk-rows' }, all.map((x) => h('li', null, h('div', null, text(x.what), h('span', { class: 'meta' }, t('까닭: {why}', { why: x.why }))))))] : []);
  document.getElementById('talkTitle').textContent = v.make ? t('공동 작업에 전한 말씀') : t('토론에 전한 말씀');
  const body = document.getElementById('talkBody');
  keepFocus(body, () => body.replaceChildren(...[
    v.state === 'waiting' ? h('p', { class: 'meta' }, t('아직 시작하지 않았습니다. AI 가 요청한 내용입니다.')) : null,
    h(
      'div',
      { class: 'talk-pair' },
      h('section', null, h('h3', null, t('처음 말씀')), text(talkWord(first)), h('span', { class: 'meta' }, talkBy(first))),
      v.state === 'ended' ? h('section', null, h('h3', null, v.make ? t('공동 작업의 결론') : t('토론의 결론')), result ? text(result.answer) : h('p', { class: 'meta' }, t('결론을 쓰지 않고 끝났습니다.')), ...talkUnchecked(result)) : null,
    ),
    ...(words.length ? [h('h3', null, t('이번에 하신 말씀')), h('ul', { class: 'talk-rows' }, words.map((w) => h('li', null, h('div', null, text(talkWord(w)), h('span', { class: 'meta' }, talkBy(w))))))] : []),
    ...asides(t('꼭 다루게 한 것'), leavesOut.filter((x) => x.cover)),
    ...asides(v.state === 'waiting' ? t('AI 가 이번에 빼자고 한 것') : t('이번에 뺀 것'), leavesOut.filter((x) => !x.cover)),
    ...asides(t('AI 들이 미뤄 둔 것'), result?.aside ?? []),
    ...talkJobs(v),
    ...talkBefore(folds, list, row),
  ].filter((x) => x !== null)));
}
closeOnBackdrop(talkDialog, closeTalkDialog);
document.getElementById('talkClose').addEventListener('click', closeTalkDialog);
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape' || talkDialog.hidden) return;
  // 닫으면서 연 시작하는 창까지 이 Esc 가 닫지 않게 한다
  ev.stopImmediatePropagation();
  closeTalkDialog();
});

// ---- 맡은 일과 저장한 팀 ----
// 역할마다 맡은 일과 모두가 지킬 규칙을 [시작] 앞에 보이고 고치게 한다(discussion-teams.md). 시작하는 창은 저장한 팀이나 앞 토론의 구성을 불러와 채운다. 맡은 일은 AI 가
// 쓴 글일 수 있어 글자로만 넣는다. 고치는 중인 글은 typed 에 있고, 거기 있으면 칸이 펴져 있다.

async function readTurnTeams() {
  const out = await api('/api/talk-teams', { waitNote: false }).catch(() => null);
  if (out?.teams) keepTeams(out);
}
function keepTeams(out) {
  turnTeams = { list: out.teams, readable: out.readable, damaged: out.damaged };
  renderTurns();
}
/** 이름이 같은 팀. 코어의 sameName(receivers.ts)처럼 대소문자와 빈칸의 수를 가리지 않는다. */
const teamKey = (name) => turnWordText(name).normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
const teamNamed = (name) => turnTeams.list.find((x) => teamKey(x.name) === teamKey(name ?? ''));

/** 창에 보인 역할과 규칙. key 는 typed 의 열쇠, base 는 불러왔거나 AI 가 요청한 글, text 는 지금 보낼 글이다. 끝난 토론이면 그 토론의 것이다. */
function turnParts() {
  const o = turnOpen ?? turnUi;
  const part = (name, key, base, note) => ({ name, key, base: base ?? null, note, text: turnWordText(o.typed.get(key) ?? base?.text ?? '') });
  const parts = (team, rules, roles) => ({ team: team ?? null, rules: part('', 'rules', rules), roles });
  if (!turnOpen) return parts(turnsNow.team, turnsNow.rules, turnsNow.members.filter((m) => m.dropped !== 'person').map((m) => part(m.name, `role:${m.name}`, m.job)));
  if (o.set) return parts(o.set.team, o.set.rules, o.set.roles.map((r) => part(r.name.trim(), `role:${r.key}`, r.job, r.note)));
  return parts(null, null, [...turnRoles(o)].map(([ref, name]) => part(name.trim(), `chat:${ref}`, null)));
}

/** 사람이 고치지 않은 AI 의 글인가. */
const ofAi = ({ base, text }) => base?.by === 'ai' && text === turnWordText(base.text);
/** [시작] 에 함께 보내는 일과 규칙과 읽는 폴더(protocol 의 TurnSetup). 창에 하나도 없었으면 보내지 않는다. 고치지 않은 AI 의 글에는 그렇다고 적는다. */
function turnSetupChoice() {
  const { team, rules, roles } = turnParts();
  if (!team && ![rules, ...roles].some((x) => x.base || x.text)) return {};
  return { setup: { jobs: roles.map(({ name, text, base }) => ({ name, job: text, ...(ofAi({ base, text }) ? { by: 'ai' } : {}) })), rules: rules.text, ...(rules.text && ofAi(rules) ? { rulesBy: 'ai' } : {}), ...(team ? { team } : {}) } };
}

/** 닫힌 줄의 맡은 일이나 규칙. 팀으로 요청했는데 AI 가 다르게 쓴 것이면 그렇다고 적는다. 팀이 없으면 창의 첫 줄이 AI 가 채웠다고 알린다. 저장한 팀에는 있는데(saved) 이번에 없는 것도 말없이 빼지 않는다. */
function jobText(o, { key, base, text }, saved) {
  if (!text) return saved ? unusedText(key) : null;
  const by = turnParts().team && ofAi({ base, text });
  return h('div', { class: 'turn-job', 'data-job': key }, h('div', { class: 'talk-line' }, talkText(o.talk.folds, `job-${key}`, text, 'two')), by ? h('span', { class: 'meta by' }, t('AI 가 이번에 바꿈')) : null);
}
const unusedText = (key) => h('p', { class: 'meta turn-job', 'data-job-unused': key }, key === 'rules' ? t('저장한 팀의 규칙을 이번에는 쓰지 않습니다.') : t('저장한 팀의 맡은 일을 이번에는 쓰지 않습니다.'));
/** 모두가 지킬 규칙의 줄. 있을 때만 그린다. */
function rulesPart(o, saved) {
  const { rules } = turnParts();
  return turnPart('rules', t('규칙'), turnEdit(o, 'rules', t('늘 지킬 규칙')), o.edit.has('rules') ? jobPart(rules, { rules: true }) : jobText(o, rules, saved));
}

/** 맡은 일이나 규칙 하나를 고치는 칸. 고치지 않으면 불러왔거나 AI 가 쓴 글 그대로다. last 는 앞 토론에서 이 역할이 맡은 일이다. */
function jobPart({ key, name, base }, { rules = false, last = null } = {}) {
  const o = turnOpen ?? turnUi;
  const { team } = turnParts();
  const put = (text) => {
    if (text === null) o.typed.delete(key);
    else o.typed.set(key, text);
    o.error = '';
    renderTurns();
    turnBody.querySelector(`[data-turn-job="${CSS.escape(key)}"]`)?.focus();
  };
  const label = rules ? t('늘 지킬 규칙') : t('{name} 역할이 맡은 일', { name });
  const act = (text, to, id) => button(text, () => put(to), 'talk-more-btn turn-edit', { disabled: o.busy, 'aria-label': `${text}: ${label}`, 'data-job-act': `${id} ${key}`, 'data-home-field': `turn-job-${id}-${key}` });
  const was = base?.text ?? '';
  const keep = (v) => o.typed[v === was ? 'delete' : 'set'](key, v);
  return h(
    'div',
    { class: 'turn-job', 'data-job': key },
    h('textarea', { rows: 2, maxlength: rules ? TEAM_RULES_MAX : TURN_JOB_MAX, value: o.typed.get(key) ?? was, disabled: o.busy, placeholder: rules ? '' : t('예: 처음 보는 사람도 이해할 수 있는지 봅니다.'), 'aria-label': label, 'data-turn-job': key, 'data-home-field': `turn-job-${key}`, on: typedOn(keep, false) }),
    rules ? null : h('p', { class: 'help' }, !turnOpen && turnsNow?.make ? t('적지 않으면 진행하는 AI 가 정합니다.') : t('적지 않으면 진행하는 AI 가 정합니다. 토론에서는 읽고 글을 쓰기만 하므로 파일 고치기, 보내기, 중간에 묻기는 맡길 수 없습니다.')),
    team ? h('p', { class: 'help', 'data-turn': 'once' }, !turnOpen && turnsNow?.make ? t('이번 공동 작업에만 쓰입니다. 팀은 그대로입니다.') : t('이번 토론에만 쓰입니다. 팀은 그대로입니다.')) : null,
    base ? act(t('되돌리기'), null, 'undo') : null,
    last && last.text !== (o.typed.get(key) ?? was) ? act(!turnOpen && turnsNow?.make ? t('앞에서 맡은 일 쓰기') : t('앞 토론의 맡은 일 쓰기'), last.text, 'last') : null,
  );
}

/** 앞 토론의 몫. 지금 고를 수 있는 대화면 ref 가 있다. */
const lastParts = () => [...(turnChats.list ?? []).filter((c) => c.last).map((c) => ({ ...c.last, ref: c.state === 'ready' ? c.ref : null })), ...turnChats.closed.map((p) => ({ ...p, ref: null }))];

/** 구성을 불러오는 칸과 [팀으로 저장]. 불러올 것이 없으면 고르는 칸이 없다. 플러그인이 여는 창이라 미리 불러오지 않는다. 두 번 누르기의 두 번째가 [시작] 에 떨어질 수 있다. */
function turnSetPick(o) {
  const now = o.loading ?? o.set?.pick ?? '';
  const roles = (list) => list.map((r) => r.name ?? r.role).join(', ');
  const last = lastParts().filter((p) => !p.leads);
  const items = [
    ...(last.length ? [['last', t('앞 토론과 같게 ({roles})', { roles: roles(last) })]] : []),
    ...turnTeams.list.map((x) => [`team:${x.name}`, t('{team} ({roles})', { team: x.name, roles: roles(x.roles) })]),
  ];
  if (now && !items.some(([v]) => v === now)) items.push([now, now === 'last' ? t('앞 토론과 같게 ({roles})', { roles: roles(o.set.roles) }) : now.slice(5)]);
  const pick = items.length
    ? h(
        'select',
        { disabled: o.busy, 'aria-label': t('구성 불러오기'), 'data-turn': 'setup', 'data-home-field': 'turn-setup', on: { change: (ev) => loadTurnSet(ev.target.value) } },
        h('option', { value: '', selected: now === '' }, t('고르지 않음')),
        items.map(([value, text]) => h('option', { value, selected: value === now }, text)),
      )
    : null;
  const save = turnTeams.readable && !o.loading && turnParts().roles.length ? button(t('팀으로 저장'), () => openTeamSave(false), 'talk-more-btn turn-edit', { disabled: o.busy, 'data-turn': 'team-save', 'data-home-field': 'turn-team-save' }) : null;
  if (!pick && !save && !o.said && turnTeams.readable !== false && !turnTeams.damaged) return null;
  return turnPart('setup', t('구성'), null,
    pick || save ? h('div', { class: 'turn-setup' }, pick, save) : null,
    turnTeams.readable !== false ? null : h('p', { class: 'warn-text', 'data-turn': 'team-unreadable' }, t('저장한 팀을 읽을 수 없습니다. AIC 데이터 폴더의 teams.json 을 고치거나 다른 곳으로 옮기면 다시 쓸 수 있습니다.')),
    turnTeams.damaged ? h('p', { class: 'meta', 'data-turn': 'team-damaged' }, t('읽을 수 없어 목록에 없는 팀이 {count}개 있습니다. 파일(teams.json)에는 그대로 있습니다.', { count: turnTeams.damaged })) : null,
    h('p', { class: 'meta', role: 'status', 'data-turn': 'setup-said' }, o.said),
  );
}

/** 저장한 팀으로 만든 구성. picks 는 역할마다의 대화다. key 는 이름을 바꿔도 그대로인 역할의 열쇠다. */
function teamSet(team, lead, picks) {
  const saved = (text) => ({ text, by: 'person' });
  return { pick: `team:${team.name}`, team: team.name, lead, rules: team.rules ? saved(team.rules) : null, roles: team.roles.map((r, i) => ({ key: r.name, name: r.name, job: saved(r.job), note: r.note, ref: picks[i].ref, elsewhere: picks[i].elsewhere })) };
}
/** 구성을 창에 넣는다. 불러온 것에 고치던 글은 버리고, 목록에서 고른 것과 그때의 횟수는 [고르지 않음] 에 남긴다. */
function putTurnSet(o, set, rounds) {
  o.plainRounds = set ? o.plainRounds ?? o.rounds : null;
  o.rounds = rounds ?? o.plainRounds ?? o.rounds;
  o.set = set;
  for (const key of [...o.typed.keys()]) if (!key.startsWith('chat:')) o.typed.delete(key);
  for (const key of [...o.edit]) if (key !== 'talk' && !key.startsWith('chat:')) o.edit.delete(key);
}

/** 고른 구성으로 대화, 역할, 맡은 일, 규칙, 횟수를 채운다. 고르지 않음이면 앞서 하던 대로 목록에서 고른다. */
async function loadTurnSet(pick) {
  const o = turnOpen;
  o.error = '';
  o.said = '';
  o.loading = pick || null;
  let set = null;
  let rounds = o.plainRounds;
  if (pick === 'last') {
    const parts = lastParts();
    const lead = parts.find((p) => p.leads);
    set = { pick, team: null, lead: lead?.ref ?? null, rules: lead?.rules ?? null, roles: parts.filter((p) => !p.leads).map((p) => ({ key: p.role, name: p.role, job: p.job ?? null, ref: p.ref })) };
    // 도는 동안 늘린 횟수는 그 토론만의 것이고 고를 수 있는 값이 아닐 수 있어, 시작할 때의 횟수를 쓴다
    // 이 작업의 끝난 토론이 거절한 요청이면 앞 토론의 횟수를 알지 못한다
    rounds = turnsNow?.state === 'ended' && turnsNow.reason !== 'declined' ? turnsNow.startRounds ?? turnsNow.rounds : null;
  } else if (pick) {
    renderTurns();
    const name = pick.slice(5);
    const out = await api(`/api/documents/${encodeURIComponent(o.doc)}/turn-chats?team=${encodeURIComponent(name)}`, { waitNote: false }).catch((err) => ({ summary: err.message }));
    if (turnOpen !== o || o.loading !== pick) return;
    if (!out?.fill) {
      o.loading = null;
      o.error = refusalText(out ?? {}) ?? '';
      return renderTurns();
    }
    turnChats.list = out.chats;
    turnChats.closed = out.closed;
    // 창이 열린 뒤에 다른 탭에서 팀을 바꿨을 수 있다. 채울 대화와 함께 온 팀을 쓴다
    const { team, lead, roles } = out.fill;
    turnTeams.list = turnTeams.list.map((x) => (teamKey(x.name) === teamKey(name) ? team : x));
    set = teamSet(team, lead, roles.map(({ ref, elsewhere }) => ({ ref, elsewhere: elsewhere ? ref : null })));
    rounds = team.rounds;
  }
  o.loading = null;
  putTurnSet(o, set, rounds);
  if (set) o.said = t('불러온 것: {list}', { list: [t('역할 {count}개', { count: set.roles.length }), t('답하는 횟수 {rounds}회', { rounds: o.rounds }), set.rules ? tIn('setup', '늘 지킬 규칙') : null].filter(Boolean).join(', ') });
  holdTurnStart();
  renderTurns();
}

const turnChatOf = (ref) => (turnChats.list ?? []).find((c) => c.ref === ref);

/** 불러온 구성의 줄. 진행하는 대화 하나와 역할마다 하나이고, 요청의 창과 같은 모양이다. */
function turnSetRows(o) {
  const { set } = o;
  const parts = turnParts();
  return [
    turnPart('lead', t('진행'), null, h('ul', { class: 'turn-rows' }, turnSetRow(o, null, null))),
    turnPart('members', t('참가'), null, h('ul', { class: 'turn-rows' }, set.roles.map((r, i) => turnSetRow(o, r, parts.roles[i]))), chatElsewhere(set.roles.map((r) => turnChatOf(r.ref)))),
    set.rules ? rulesPart(o) : null,
  ];
}

/** 역할 하나의 줄. role 이 null 이면 진행하는 대화의 줄이다. 다른 줄의 대화를 고르면 그 줄이 빈다. */
function turnSetRow(o, role, part) {
  const { set } = o;
  const ref = role ? role.ref : set.lead;
  const chat = turnChatOf(ref);
  const name = role ? role.name : tIn('setup', '진행하는 대화');
  const held = (c) => (c.ref === set.lead ? t('진행하는 대화') : set.roles.filter((r) => r.ref === c.ref).map((r) => t('토론에서 맡은 역할: {name}', { name: r.name }))[0]);
  const choose = (to) => {
    if (set.lead === to) set.lead = null;
    for (const r of set.roles) if (r.ref === to) r.ref = null;
    if (role) role.ref = to;
    else set.lead = to;
    o.error = '';
    renderTurns();
  };
  const focusOn = (field) => turnBody.querySelector(`[data-home-field="${CSS.escape(field)}"]`)?.focus();
  const drop = () => {
    const at = set.roles.indexOf(role);
    set.roles = set.roles.filter((r) => r !== role);
    o.typed.delete(part.key);
    o.error = '';
    renderTurns();
    // 누른 버튼이 없어지므로 초점을 다음 역할로 옮긴다
    const next = set.roles[Math.min(at, set.roles.length - 1)].key;
    focusOn(`turn-edit-role:${next}`);
  };
  const list = turnChats.list ?? [];
  const why = { busy: t('다른 토론에 참가하고 있어 고를 수 없습니다.'), stuck: turnWakeHelp(chat?.note) }[chat?.state];
  return partyRow(o, { 'data-set-row': role ? role.key : '', 'data-turn-app': chat?.app ?? '' }, {
    key: role ? `role:${role.key}` : 'lead',
    name: role ? name : '',
    chat: chat ? chatCall(chat, role ? name : null) : null,
    marks: [role ? chatAway(chat) : null],
    state: !chat ? 'missing' : why ? 'stuck' : 'ready',
    text: !chat ? t('아직 없음') : { busy: t('다른 토론에 참가하는 중'), stuck: t('깨울 수 없음'), ready: t('준비됨') }[chat.state],
    edit: true,
    part,
    top: () => (role ? h('label', { class: 'talk-field' }, t('역할 이름'), h('input', { type: 'text', autocomplete: 'off', maxlength: TURN_NAME_MAX, value: name, disabled: o.busy, 'data-set-name': role.key, 'data-home-field': `turn-set-name-${role.key}`, on: typedOn((v) => { role.name = v; }, true) })) : null),
    pick: () => h(
      'select',
      { class: 'pick', disabled: o.busy || !list.length, 'aria-label': role ? t('{name} 역할을 맡을 대화', { name }) : t('진행하는 대화'), 'data-set-chat': role?.key ?? '', 'data-home-field': `turn-set-chat-${role?.key ?? ''}`, on: { change: (ev) => { if (ev.target.value) choose(ev.target.value); } } },
      h('option', { value: '', selected: !chat, disabled: Boolean(chat) }, list.length ? t('열려 있는 대화에서 고르기') : t('고를 수 있는 열린 대화가 없습니다')),
      list.map((c) => chatOption(c, c === chat, held(c))),
    ),
    helps: [why ? h('p', { class: 'help' }, why) : null, !chat && role && !o.edit.has(`role:${role.key}`) ? roleNoteShort(role.note) : null],
    more: () => roleNote(role?.note),
    acts: [
      role && set.roles.length > 1 ? button(t('이번에는 빼기'), drop, 'talk-more-btn turn-edit', { disabled: o.busy, 'aria-label': `${t('이번에는 빼기')}: ${name}`, 'data-set-drop': role.key, 'data-home-field': `turn-set-drop-${role.key}` }) : null,
    ],
  });
}

/** 불러온 구성으로 아직 시작할 수 없는 까닭. */
function turnSetWhy(o) {
  const { set } = o;
  const lead = turnChatOf(set.lead);
  if (!lead) return t('진행할 대화를 고르세요.');
  const blank = set.roles.find((r) => !r.name.trim());
  if (blank) return t('역할 이름을 적으세요: {name}', { name: blank.key });
  const empty = set.roles.filter((r) => !turnChatOf(r.ref)).map((r) => r.name).join(', ');
  if (empty) return set.roles.length > 1 ? t('대화를 고르지 않은 역할이 있습니다: {names}. 대화를 고르거나 [이번에는 빼기] 를 누르세요.', { names: empty }) : t('대화를 고르지 않은 역할이 있습니다: {names}. 대화를 고르세요.', { names: empty });
  const lost = [lead, ...set.roles.map((r) => turnChatOf(r.ref))].filter((c) => c.state !== 'ready').map((c) => receiverName(c)).join(', ');
  if (lost) return t('지금 참가할 수 없는 대화가 있습니다. 기다리거나 다른 대화를 고르세요: {names}', { names: lost });
  const names = set.roles.map((r) => r.name.trim());
  if (names.some((n) => turnSame(n, lead.app))) return t('진행하는 대화의 이름은 역할 이름으로 쓸 수 없습니다: {name}. 그 역할의 [고치기] 를 눌러 이름을 바꾸세요.', { name: lead.app });
  return turnNamesWhy(names);
}

/** [처음 말씀 보기] 의 역할과 맡은 일. 토론에 적힌 그대로다. 끝난 뒤에는 이것을 팀으로 저장할 수 있다. */
function talkJobs(v) {
  const all = v.members.filter((m) => m.dropped !== 'person');
  const jobs = all.some((m) => m.job);
  if (!jobs && !v.rules) return [];
  const by = (x) => (x.by === 'ai' ? h('span', { class: 'meta' }, t('AI 가 쓴 것')) : null);
  return [
    h('h3', null, t('역할과 맡은 일')),
    v.team ? h('p', { class: 'meta' }, t('저장한 팀: {name}', { name: v.team })) : null,
    h('ul', { class: 'talk-rows', 'data-turn': 'talk-jobs' }, all.map((m) => h('li', null, h('div', null, h('strong', null, turnName(m)), m.job ? [h('p', { class: 'talk-text open' }, m.job.text), by(m.job)] : h('p', { class: 'meta' }, t('맡은 일이 없었습니다.')))))),
    ...(v.rules ? [h('h4', null, t('늘 지킬 규칙')), h('p', { class: 'talk-text open' }, v.rules.text), by(v.rules)] : []),
    v.state === 'ended' && jobs && turnTeams.readable ? button(t('팀으로 저장'), () => openTeamSave(true), 'btn', { 'data-turn': 'team-save', 'data-home-field': 'talk-team-save' }) : null,
  ];
}

/** 저장하는 칸에 사람이 적는 것. */
const teamWords = (s) => ({ name: s.name, rounds: s.rounds, rules: s.rules, roles: s.roles.map(({ was, name, job, note }) => ({ was, name, job, note })) });
/** 저장하지 않고 돌아갔던 칸에 적은 것을 다시 넣는다. 사람이 그 칸에서 고친 것만 넣고 나머지는 지금 창의 것이다. */
function keepTeamDraft(s, kept) {
  const put = (to, typed, was, keys) => { for (const k of keys) if (typed[k] !== was[k]) to[k] = typed[k]; };
  put(s, kept, kept.from, ['name', 'rounds', 'rules']);
  for (const r of s.roles) {
    const at = kept.from.roles.findIndex((x) => x.was === r.was);
    if (at >= 0) put(r, kept.roles[at], kept.from.roles[at], ['name', 'job', 'note']);
  }
}

/** 팀으로 저장하는 칸을 연다. 시작하는 창의 것은 그대로 두고 그 위에 보인다. ended 면 끝난 토론의 구성이다. */
function openTeamSave(ended) {
  const { team, rules, roles } = turnParts();
  const o = turnOpen ?? turnUi;
  // 저장한 뒤 시작하는 창에 그대로 넣을 대화. was 는 연 때의 역할이고, 무엇이 팀에서 빠지는지 알 때도 쓴다
  const chats = o.set ? o.set.roles.map(({ key, ref, elsewhere }) => ({ was: key, ref, elsewhere })) : turnOpen ? [...turnRoles(o)].map(([ref, name]) => ({ was: name, ref })) : roles.map((r) => ({ was: r.name }));
  const saved = teamNamed(team);
  const note = (name) => saved?.roles.find((r) => turnSame(r.name, name))?.note;
  turnSave = { ended, team, lead: o.set ? o.set.lead : o.lead, drafts: o.drafts, key: o.set?.pick ?? '', name: team ?? '', rounds: ended ? turnsNow.startRounds ?? turnsNow.rounds : turnOpen.rounds, rules: rules.text, roles: roles.map((r, i) => ({ ...chats[i], name: r.name, job: r.text, note: r.note ?? note(r.name) ?? '' })), error: '', busy: false, composing: false };
  turnSave.from = teamWords(turnSave);
  const kept = o.drafts.get(turnSave.key);
  if (kept) keepTeamDraft(turnSave, kept);
  if (ended) {
    talkSeen = null;
    talkDialog.hidden = true;
    turnDialog.hidden = false;
  }
  renderTeamSave();
  turnBody.parentElement.scrollTop = 0;
  document.getElementById('turnTitle').focus();
}

/** 저장하는 칸을 닫고 연 곳으로 돌아간다. 시작하는 창에서 고른 것은 그대로 있다. said 는 한 일이고, 없으면 적던 것을 남긴다. */
function leaveTeamSave(said = '') {
  const { ended, drafts, key } = turnSave;
  if (!said && JSON.stringify(teamWords(turnSave)) !== JSON.stringify(turnSave.from)) drafts.set(key, turnSave);
  else drafts.delete(key);
  turnSave = null;
  if (ended) turnDialog.hidden = true;
  else holdTurnStart();
  if (turnOpen && said) turnOpen.said = said;
  else if (said) setStatus(said);
  renderTurns();
  if (!turnDialog.hidden) document.getElementById('turnTitle').focus();
  else if (ended && !said && turnsNow?.talk) openTalkDialog();
  else turnBandEl.focus();
}

/** 저장하면 어떤 팀이 되는지. 있는 팀을 바꾸면 없어지는 역할을 적는다. */
function teamSaveText(s) {
  if (!teamKey(s.name)) return '';
  const now = teamNamed(s.name);
  if (!now) return t('새 팀으로 저장합니다.');
  // 불러온 그 팀이면 이름만 바꾼 역할은 없어지는 것이 아니다
  const stay = s.roles.flatMap((r) => (now === teamNamed(s.team) ? [r.name, r.was] : [r.name]));
  const gone = now.roles.filter((r) => !stay.some((x) => turnSame(x.trim(), r.name))).map((r) => r.name).join(', ');
  return [t('이 이름의 팀이 있습니다. 저장하면 이 팀을 아래의 내용으로 바꿉니다.'), gone ? t('이 팀에서 없어지는 역할: {names}', { names: gone }) : ''].filter(Boolean).join(' ');
}

function renderTeamSave() {
  const s = turnSave;
  if (s.composing) return;
  const field = (id, label, value, max, keep, long = false, placeholder = '') =>
    h('label', { class: 'talk-field' }, label, h(long ? 'textarea' : 'input', { ...(long ? { rows: 2, 'data-turn-job': id } : { type: 'text', autocomplete: 'off' }), maxlength: max, value, placeholder, disabled: s.busy, 'data-team-field': id, 'data-home-field': `team-${id}`, on: typedOn(keep, id === 'name' || id.startsWith('role-')) }));
  const [rounds, warn] = turnRoundsPick('team-rounds', s.rounds, (n) => { s.rounds = n; });
  drawTurnBody(
    field('name', t('팀 이름'), s.name, TEAM_NAME_MAX, (v) => { s.name = v; }, false, t('예: 홍보 토론 팀')),
    h('p', { class: 'meta', role: 'status', 'data-turn': 'team-name' }, teamSaveText(s)),
    h('p', { class: 'turn-note' }, t('다른 주제에서도 쓸 수 있는 말인지 보세요.')),
    h('ul', { class: 'turn-rows' }, s.roles.map((r, i) => h(
      'li',
      { class: 'turn-row team-role', 'data-team-role': String(i) },
      field(`role-${i}`, t('역할 이름'), r.name, TURN_NAME_MAX, (v) => { r.name = v; }),
      field(`note-${i}`, t('권장하는 앱이나 모델(적지 않아도 됩니다)'), r.note, TEAM_NOTE_MAX, (v) => { r.note = v; }, false, t('예: Claude Fable')),
      field(`job-${i}`, t('맡은 일'), r.job, TURN_JOB_MAX, (v) => { r.job = v; }, true, t('예: 처음 보는 사람도 이해할 수 있는지 봅니다.')),
    ))),
    field('rules', t('늘 지킬 규칙(적지 않아도 됩니다)'), s.rules, TEAM_RULES_MAX, (v) => { s.rules = v; }, true),
    h('label', { class: 'turn-rounds' }, t('AI 마다 답하는 횟수'), rounds),
    h(
      'div',
      { class: 'turn-foot' },
      warn,
      h('p', { class: 'warn-text', role: 'alert', 'data-turn': 'error' }, s.error),
      h(
        'div',
        { class: 'actions' },
        teamNamed(s.team) ? button(t('팀 지우기'), removeTeam, 'btn', { disabled: s.busy, 'data-turn': 'team-remove', 'data-home-field': 'team-remove' }) : null,
        button(t('돌아가기'), () => leaveTeamSave(), 'btn', { disabled: s.busy, 'data-turn': 'team-back', 'data-home-field': 'team-back' }),
        button(t('저장'), saveTeam, 'btn primary', { disabled: s.busy, 'data-turn': 'team-ok', 'data-home-field': 'team-ok' }),
      ),
    ),
  );
}

/** 팀의 파일을 바꾼다. 거절되면 까닭을 칸에 보인다. 저장했으면 시작하는 창도 그 팀으로 채운다. 그러지 않으면 저장한 것과 다른 글로 시작하게 된다. */
async function teamAction(body, said) {
  const s = turnSave;
  s.busy = true;
  s.error = '';
  renderTurns();
  const out = await api('/api/talk-teams', { method: 'POST', body: JSON.stringify(body) }).catch((err) => ({ ok: false, summary: err.message }));
  s.busy = false;
  if (out.ok !== false) keepTeams(out);
  else s.error = refusalText(out);
  if (turnSave !== s) return;
  if (s.error) return renderTurns();
  const team = body.action === 'save' && turnOpen ? teamNamed(s.name) : null;
  if (team) putTurnSet(turnOpen, teamSet(team, s.lead, s.roles), team.rounds);
  leaveTeamSave(said);
}

function saveTeam() {
  const s = turnSave;
  const roles = s.roles.map((r) => ({ name: turnWordText(r.name), job: turnWordText(r.job), note: turnWordText(r.note) }));
  const name = turnWordText(s.name);
  const empty = roles.filter((r) => !r.job).map((r) => r.name).join(', ');
  s.error = !name ? t('팀 이름을 적으세요.') : roles.some((r) => !r.name) ? t('이름이 빈 역할이 있습니다. 역할 이름을 적으세요.') : empty ? t('맡은 일이 빈 역할이 있습니다: {names}. 맡은 일을 적으세요.', { names: empty }) : '';
  if (s.error) return renderTurns();
  return teamAction({ action: 'save', team: { name, rounds: s.rounds, rules: turnWordText(s.rules), roles } }, t('팀을 저장했습니다: {name}', { name }));
}

async function removeTeam() {
  const s = turnSave;
  const { name } = teamNamed(s.team);
  const yes = await confirmDialog(t('이 팀을 지울까요? 되돌릴 수 없습니다: {name}', { name }), []);
  if (turnSave !== s) return;
  if (!yes) {
    turnBody.querySelector('[data-turn="team-remove"]')?.focus();
    return;
  }
  await teamAction({ action: 'remove', name }, t('팀을 지웠습니다: {name}', { name }));
  if (turnOpen?.set?.team === name && !teamNamed(name)) turnOpen.set.team = null;
}

// ---- 사람이 대화를 골라 시작하기 ----

/** 주제로 보낼 글. 한 줄로 모으고, 화면에 보이지 않는 글자를 뺀다. 코어의 topicLine(turns.ts)이 받지 않는 글자다. */
const turnTopicText = (text) => text.replace(/\s+/g, ' ').trim().slice(0, TURN_TOPIC_MAX).replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, '').trim();

/**
 * 플러그인 화면의 openDiscussion. 새 창을 여는 것뿐이고, 고르기와 시작은 이 창에서 사람이 한다. 이미 토론이 있으면 띠로 초점만 옮긴다. 기다리는 토론의 확인
 * 창을 플러그인이 열면, 두 번 누르게 만든 화면에서 두 번째 누르기가 그 창의 [시작] 에 떨어진다.
 */
function openDiscussionFor(params) {
  const refuse = (reason, summary) => ({ ok: false, reason, summary });
  if (!localScreen()) return refuse('local_only', t('토론은 AIC 를 켠 컴퓨터의 화면에서 시작합니다'));
  if (!documentId || !shownInstance || othersHoldCursor()) return refuse('read_only', t('지금은 이 화면을 고칠 수 없어 토론을 시작하지 못합니다. AI 가 고치기를 끝낸 뒤에 다시 누르세요'));
  if (turnsNow?.state === 'waiting' || turnsNow?.state === 'running') {
    turnBandEl.focus();
    return refuse('turn_waiting', t('이 작업에는 이미 기다리거나 진행 중인 토론이 있습니다. 화면 위쪽을 보세요'));
  }
  if (document.querySelector('[aria-modal="true"]:not([hidden])')) return refuse('dialog_open', t('열려 있는 창을 먼저 닫으세요'));
  const topic = typeof params?.topic === 'string' ? turnTopicText(params.topic) : '';
  // picks 는 고른 차례대로 ref -> { chat, name, auto } 이다. name 은 사람이 적은 역할 이름이고 적기 전에는 null 이다. auto 는 그동안 보인 이름이다
  const keep = JSON.stringify([documentId, shownInstance, topic]);
  turnOpen = { doc: documentId, instance: shownInstance, topic, keep, rounds: TURN_ROUNDS_DEFAULT, picks: new Map(), lead: null, order: [], apps: null, news: {}, set: null, loading: null, plainRounds: null, said: '', typed: new Map(), drafts: new Map(), edit: new Set(), more: null, error: '', busy: false, composing: false, talk: turnTalkUi(turnKept.get(keep) ?? null) };
  turnDialog.hidden = false;
  readTurnChats();
  readTurnTalks();
  readTurnApps(turnOpen);
  readTurnTeams();
  renderDiscussion();
  document.getElementById('turnTitle').focus();
  return { ok: true, opened: true };
}

/** 창을 내린다. 사람이 적은 말은 같은 화면에서 같은 주제로 다시 열 때까지 둔다. 다른 주제에는 넣지 않는다. 앞의 말이 새 토론의 목적이 되지 않게 한다. */
function hideDiscussion() {
  if (turnOpen?.talk.more?.trim()) turnKept.set(turnOpen.keep, turnOpen.talk.more);
  else if (turnOpen) turnKept.delete(turnOpen.keep);
  turnOpen = null;
  // 팀을 저장하는 중이면 그 칸은 남긴다
  if (turnSave) return;
  turnDialog.hidden = true;
  turnBody.replaceChildren();
}

const turnSame = (a, b) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
/** 역할 이름으로 쓸 수 있는가. 코어의 memberName(turns.ts)과 같다. */
const turnNameOk = (name) => name.length > 0 && name.length <= TURN_NAME_MAX && !/[\p{C}\u2028\u2029"'`“”‘’]/u.test(name);

/**
 * 참가하는 대화의 역할 이름, ref -> 칸에 보일 그대로의 이름. 사람이 적지 않았으면 대화의 이름이나 앱의 이름이고, 겹치면 번호를 붙인다. 목록의 다른 대화를
 * 부르는 이름도 피한다. 번호는 작업마다 따로라 "Codex 2" 가 둘일 수 있고, 그때는 이 작업의 대화가 그 이름을 쓴다. 한 번 보인 이름은 겹치지 않는 한 그대로 둔다.
 */
function turnRoles(o) {
  const members = [...o.picks].filter(([ref]) => ref !== o.lead);
  const label = (c) => receiverName(c, false);
  const rows = [...(turnChats.list ?? []), ...[...o.picks.values()].map((p) => p.chat)];
  const used = new Map(members.map(([ref, p]) => [ref, (p.name ?? p.auto ?? '').trim()]));
  if (o.picks.has(o.lead)) used.set(o.lead, o.picks.get(o.lead).chat.app);
  const taken = (c, name) => [...used].some(([ref, x]) => ref !== c.ref && turnSame(x, name));
  const calls = (c, name) => rows.some((r) => r.ref !== c.ref && turnSame(label(r), name) && !(turnSame(label(c), name) && (c.here || !r.here)));
  return new Map(members.map(([ref, p]) => {
    if (p.name !== null) return [ref, p.name];
    if (!p.auto || taken(p.chat, p.auto)) {
      const base = p.chat.name && turnNameOk(p.chat.name) ? p.chat.name : p.chat.app;
      // 이름이 없는 대화는 목록에 보이는 번호까지 쓴다
      let name = base === p.chat.name ? base : receiverName({ ...p.chat, name: null });
      for (let n = 2; taken(p.chat, name) || calls(p.chat, name); n += 1) name = `${base.slice(0, TURN_NAME_MAX - 3)} ${n}`;
      p.auto = name;
      used.set(ref, name);
    }
    return [ref, p.auto];
  }));
}

/** 고른 대화의 지금 상태. 목록에서 없어졌으면 닫힌 것이다. */
const turnPickState = (ref) => (turnChats.list ? turnChats.list.find((c) => c.ref === ref)?.state ?? 'gone' : 'ready');

/** 빈칸이 아닌 역할 이름들을 쓸 수 없는 까닭. */
function turnNamesWhy(names) {
  if (!names.every(turnNameOk)) return t('역할 이름은 따옴표 없이 {count}자까지 적으세요.', { count: TURN_NAME_MAX });
  return names.some((n, i) => names.findIndex((x) => turnSame(x, n)) !== i) ? t('역할 이름은 서로 달라야 합니다.') : '';
}

/** 아직 시작할 수 없는 까닭. 시작할 수 있으면 빈 글이다. */
function turnOpenWhy(o) {
  if (!turnTopicText(o.topic)) return t('토론할 주제를 적으세요.');
  const said = turnTalkWhy();
  if (said) return said;
  if (o.loading) return t('구성을 불러오는 중입니다.');
  if (o.set) return turnSetWhy(o);
  if (!o.picks.size) return t('참가할 대화를 고르세요.');
  const inState = (ok) => [...o.picks].filter(([ref]) => ok(turnPickState(ref))).map(([, p]) => receiverName(p.chat)).join(', ');
  const gone = inState((s) => s === 'gone');
  if (gone) return t('닫힌 대화가 있습니다. 체크를 지우세요: {names}', { names: gone });
  const lost = inState((s) => s !== 'ready');
  if (lost) return t('지금 참가할 수 없는 대화가 있습니다. 기다리거나 체크를 지우세요: {names}', { names: lost });
  const roles = [...turnRoles(o)].map(([ref, name]) => [ref, name.trim()]);
  const names = roles.map(([, name]) => name);
  if (!names.length) return t('진행하는 대화 말고 참가할 대화를 하나 더 고르세요.');
  if (names.length > TURN_MEMBERS_MAX) return t('진행하는 대화 말고 {count}개까지 참가할 수 있습니다.', { count: TURN_MEMBERS_MAX });
  const unnamed = roles.find(([, name]) => !name);
  if (unnamed) return t('역할 이름을 적으세요: {name}', { name: receiverName(o.picks.get(unnamed[0]).chat) });
  const bad = turnNamesWhy(names);
  if (bad) return bad;
  const { app } = o.picks.get(o.lead).chat;
  if (names.some((n) => turnSame(n, app))) return t('진행하는 대화의 이름은 역할 이름으로 쓸 수 없습니다: {name}', { name: app });
  return '';
}

const turnOpenable = (o) => !turnOpenWhy(o) && !o.busy && !turnFresh;

/** 대화를 고르거나 푼다. 처음 고른 대화가 진행하고, 진행하던 대화를 풀면 남은 것 가운데 먼저 고른 대화가 진행한다. */
function pickTurnChat(chat, on) {
  const o = turnOpen;
  o.error = '';
  if (on) o.picks.set(chat.ref, { chat, name: null, auto: null });
  else o.picks.delete(chat.ref);
  if (!o.picks.has(o.lead)) o.lead = [...o.picks.keys()][0] ?? null;
  renderTurns();
}

/** 고르는 목록의 대화 하나. 고른 뒤에만 진행과 역할 이름을 정한다. */
function turnChatRow(c, roles) {
  const o = turnOpen;
  const pick = o.picks.get(c.ref);
  const state = turnPickState(c.ref);
  const name = receiverName(c);
  const why = { stuck: turnWakeHelp(c.note), gone: t('이 대화는 닫혔습니다.') }[state];
  const key = `chat:${c.ref}`;
  const part = pick && o.lead !== c.ref ? turnParts().roles.find((r) => r.key === key) : null;
  return h(
    'li',
    { class: 'turn-row turn-chat', 'data-turn-chat': name, 'data-turn-at': key, 'data-state': state, 'data-turn-app': c.app },
    h(
      'label',
      { class: 'who' },
      h('input', { type: 'checkbox', checked: Boolean(pick), disabled: o.busy || (!pick && state !== 'ready'), 'data-turn-pick': c.ref, 'data-home-field': `turn-pick-${c.ref}`, on: { change: (ev) => pickTurnChat(c, ev.target.checked) } }),
      h('span', null, chatCall(c), h('span', { class: 'meta' }, ` ${turnChatFacts(c)}`)),
    ),
    pick
      ? h('label', { class: 'lead' }, h('input', { type: 'radio', name: 'turnLead', checked: o.lead === c.ref, disabled: o.busy, 'data-turn-lead': c.ref, 'data-home-field': `turn-lead-${c.ref}`, on: { change: () => { o.lead = c.ref; o.error = ''; renderTurns(); } } }), t('진행'))
      : null,
    state === 'busy' ? h('span', { class: 'state' }, t('다른 토론에 참가하는 중')) : null,
    part
      ? h(
          'label',
          { class: 'role' },
          t('역할'),
          h('input', {
            type: 'text', autocomplete: 'off', maxlength: TURN_NAME_MAX, value: roles.get(c.ref), disabled: o.busy, 'aria-label': t('{name} 의 역할 이름', { name }), 'data-turn-role': c.ref, 'data-home-field': `turn-role-${c.ref}`,
            on: typedOn((v) => { pick.name = v; }, true),
          }),
        )
      : null,
    part ? [turnEdit(o, key, name, t('맡은 일')), o.edit.has(key) ? jobPart(part) : jobText(o, part)] : null,
    why ? h('p', { class: 'help' }, why) : null,
  );
}

/**
 * 글을 치는 칸의 듣기. 조합 중에는 다시 그리지 않는다. 역할 이름은 다른 칸의 기본 이름을 바꿀 수 있어(all) 모두 다시 그린다. 조합은 다른 칸을 누를 때도
 * 끝난다. 바로 그리면 누르던 칸이 없어져 초점을 잃으므로, 초점이 옮겨 간 뒤에 그린다.
 */
function typedOn(keep, all) {
  const o = turnForm();
  const typed = (ev) => { keep(ev.target.value); o.error = ''; };
  return {
    input: (ev) => { typed(ev); if (all && !o.composing) renderTurns(); else showTurnWhy(); },
    compositionstart: () => { o.composing = true; },
    compositionend: (ev) => { o.composing = false; typed(ev); showTurnWhy(); setTimeout(() => { if (turnForm() === o) renderTurns(); }, 0); },
  };
}

/** 거절된 까닭, 시작할 수 없는 까닭, [시작] 과 글을 치는 칸의 높이만 고친다. */
function showTurnWhy() {
  turnBody.querySelector('[data-turn="error"]').textContent = turnForm().error;
  growTurnFields();
  if (turnSave) return;
  if (!turnOpen) {
    turnBody.querySelector('[data-turn="start"]').disabled = !turnStartable();
    return;
  }
  const why = turnOpenWhy(turnOpen);
  document.getElementById('turnWhy').textContent = why;
  turnBody.querySelector('[data-turn="open-start"]').disabled = !turnOpenable(turnOpen);
}

/** 글이 길면 칸을 늘려 모두 보인다. 플러그인이 채운 글의 끝을 보지 못한 채 시작하지 않게 한다. 말씀의 칸은 늘어나는 끝이 있다(index.html). */
function growTurnFields() {
  for (const name of ['open-topic', 'talk-more', 'folder']) {
    const el = turnBody.querySelector(`[data-turn="${name}"]`);
    if (el) growQuestion(el);
  }
  for (const el of turnBody.querySelectorAll('[data-turn-job]')) growQuestion(el);
}
/** 주제를 고친다. 사람이 말씀의 칸을 고치기 전에는 그 칸도 주제와 같다. */
function typeTurnTopic(v) {
  turnOpen.topic = v;
  if (turnOpen.talk.more === null) turnBody.querySelector('[data-turn="talk-more"]').value = turnTopicText(v);
}

/** 창의 내용. 대화의 줄은 처음 보인 순서를 지키고 새 대화는 끝에 더해, 누르려던 줄이 바뀌지 않게 한다. 고른 대화는 닫혔어도 남긴다. */
function renderDiscussion() {
  const o = turnOpen;
  if (o.composing) {
    turnChats.wanted = true;
    return;
  }
  const now = new Map([...[...o.picks].map(([ref, p]) => [ref, p.chat]), ...(turnChats.list ?? []).map((c) => [c.ref, c])]);
  for (const [ref, p] of o.picks) p.chat = now.get(ref);
  for (const ref of now.keys()) if (!o.order.includes(ref)) o.order.push(ref);
  const roles = turnRoles(o);
  const rows = o.set ? [] : o.order.filter((ref) => now.has(ref)).map((ref) => turnChatRow(now.get(ref), roles));
  const why = turnOpenWhy(o);
  const more = turnNewChats(o, turnChats.list !== null && !now.size);
  const empty = turnChats.failed ? t('열려 있는 대화를 읽지 못했습니다. 다시 읽는 중입니다.') : turnChats.list === null ? t('열려 있는 대화를 찾는 중입니다') : !now.size ? t('AIC 를 쓰는 열린 대화가 없습니다. 아래에서 새 대화를 열거나, Claude Code 나 Codex 대화창에 "AIC 를 시작해 줘" 라고 말하세요.') : '';
  const [rounds, warn] = turnRoundsPick('open-rounds', o.rounds, (n) => { o.rounds = n; turnBody.querySelector('[data-turn="open-start"]').textContent = startText(n); });
  drawTurnBody(
    h('p', { class: 'meta', 'data-turn': 'say' }, t('대화창에서 말로 해도 됩니다. 예: "홍보할 곳을 Codex 와 3회 토론해 줘"')),
    turnPart('topic', t('주제'), null, h('textarea', { rows: 1, maxlength: TURN_TOPIC_MAX, value: o.topic, disabled: o.busy, 'aria-label': t('토론할 주제'), 'data-turn': 'open-topic', 'data-home-field': 'turn-open-topic', on: { ...typedOn(typeTurnTopic, false), keydown: (ev) => { if (ev.key === 'Enter' && !ev.isComposing) ev.preventDefault(); } } })),
    ...openTalkPart(),
    turnSetPick(o),
    ...(o.set ? turnSetRows(o) : []),
    rows.length || empty || more ? turnPart('chats', o.set ? t('새 대화') : t('참가'), null,
      rows.length ? h('ul', { class: 'turn-rows' }, rows) : null,
      empty ? h('p', { class: 'meta', role: 'status', 'data-turn': 'open-empty' }, empty) : null,
      more) : null,
    turnPart('rounds', t('횟수'), null, rounds),
    turnFoot(
      TURN_NOTE(),
      warn,
      o.error,
      h('p', { id: 'turnWhy', class: 'turn-why', 'data-turn': 'open-why' }, why),
      button(t('닫기'), closeTurnDialog, 'btn', { disabled: o.busy, 'data-turn': 'open-close', 'data-home-field': 'turn-open-close' }),
      button(startText(o.rounds), startDiscussion, 'btn primary', { disabled: !turnOpenable(o), 'aria-describedby': 'turnWhy', 'data-turn': 'open-start', 'data-home-field': 'turn-open-start' }),
    ),
  );
}

/** 고른 대화들로 시작한다. 거절되면 고른 것을 그대로 두고 까닭을 보인다. */
async function startDiscussion() {
  const o = turnOpen;
  if (!o || !turnOpenable(o)) return;
  const members = o.set ? o.set.roles.map(({ ref, name }) => ({ ref, name: name.trim() })) : [...turnRoles(o)].map(([ref, name]) => ({ ref, name: name.trim() }));
  o.busy = true;
  o.error = '';
  renderTurns();
  const body = { action: 'open', instance: o.instance, topic: turnTopicText(o.topic), lead: o.set ? o.set.lead : o.lead, members, rounds: o.rounds, ...turnTalkChoice(), ...turnSetupChoice() };
  const out = await api(`/api/documents/${encodeURIComponent(o.doc)}/turns`, { method: 'POST', body: JSON.stringify(body) }).catch((err) => ({ ok: false, summary: err.message }));
  o.busy = false;
  if (o.doc !== documentId) return;
  if (out.ok === false) {
    if (turnOpen !== o) return setStatus(refusalText(out), true);
    o.error = refusalText(out);
    renderTurns();
    refreshTurns(true);
    return;
  }
  // 누르기 전에 보낸 읽기의 답이 이 답을 덮지 않게 한다
  turnRun = null;
  turnsNow = turnsOf(out);
  if (turnOpen === o) hideDiscussion();
  turnKept.delete(o.keep);
  // 창을 연 화면이 적어 둔 주제를 비울 수 있게 한다
  if (shownInstance === o.instance) post({ event: 'discussion-started' });
  renderTurns();
  setStatus(t('AI 토론을 시작했습니다'));
  turnBandEl.focus();
}

const TURN_APPS = { claude: 'Claude', chatgpt: 'ChatGPT' };

/** 이 컴퓨터의 AI 앱(new-chat.md). 찾는 데 시간이 걸려 창을 열 때 한 번만 읽고, 목록은 기다리지 않는다. 앱을 열 수 없는 코어면 아무것도 보이지 않는다. */
async function readTurnApps(o) {
  const out = await api('/api/launch', { waitNote: false }).catch(() => null);
  if (turnOpen !== o || !out?.apps) return;
  o.apps = out.apps;
  renderTurns();
}

/** 연결하지 않은 앱에 적는 글. Claude 앱의 일반 대화는 토론에 참가하지 못해, Claude Desktop 에만 연결했어도 이 글이 나온다. */
const turnUnregistered = (a) =>
  a === 'claude'
    ? t('Claude Code 에 AIC 를 아직 연결하지 않았습니다. 토론에는 Claude Code 대화만 참가할 수 있고, Claude 앱의 일반 대화는 참가할 수 없습니다. 한 번만 연결하면 됩니다.')
    : t('{name} 에 AIC 를 아직 연결하지 않았습니다. 한 번만 연결하면 됩니다.', { name: TURN_APPS[a] });

/** 대화가 모자랄 때 새 대화를 여는 버튼. 등록하지 않은 앱은 먼저 연결하고, 없는 앱은 보이지 않는다. 목록이 비었으면(empty) 펴 두고, 사람이 펴거나 접었으면 그대로 둔다. */
function turnNewChats(o, empty) {
  const apps = Object.keys(TURN_APPS).filter((a) => o.apps?.[a]?.installed);
  if (!apps.length) return null;
  const open = o.more ?? empty;
  return h(
    'details',
    { class: 'talk-fold', open, 'data-turn': 'new-chats' },
    h('summary', { 'data-home-field': 'turn-new-chats', on: { click: () => { o.more = !open; } } }, t('대화가 모자라면')),
    apps.map((a) => {
      const name = TURN_APPS[a];
      const { registered } = o.apps[a];
      const news = o.news[a] ?? {};
      return h(
        'div',
        { class: 'turn-new', 'data-turn-app': a },
        registered
          ? button(t('{name} 새 대화 열기', { name }), () => turnAppAction(o, a, 'open'), 'btn', { disabled: news.busy, 'data-turn-new': a, 'data-home-field': `turn-new-${a}` })
          : button(t('연결하기'), () => turnAppAction(o, a, 'register'), 'btn', { disabled: news.busy, 'aria-label': t('{name} 연결하기', { name }), 'data-turn-register': a, 'data-home-field': `turn-register-${a}` }),
        h('p', { class: news.bad ? 'warn-text' : 'meta', role: 'status' }, news.text ?? (registered ? '' : turnUnregistered(a))),
        news.line ? h('textarea', { readonly: true, rows: 3, value: news.line, 'aria-label': t('붙여 넣을 글: {name}', { name }), 'data-turn-new-line': a }) : null,
      );
    }),
  );
}

/** 앱의 새 대화를 열거나 앱에 AIC 를 연결한다. */
async function turnAppAction(o, a, action) {
  const name = TURN_APPS[a];
  o.more = true; // 열린 대화가 목록에 나와도 아래에 적는 글이 접히지 않게 한다
  o.news[a] = { busy: true, text: action === 'open' ? t('여는 중입니다') : t('연결하는 중입니다') };
  renderTurns();
  const out = await api(`/api/launch/${action}`, { method: 'POST', body: JSON.stringify({ app: a, ...(action === 'open' ? { document: o.doc } : {}) }), waitNote: false }).catch((err) => ({ ok: false, summary: err.message }));
  if (turnOpen !== o) return;
  if (out.apps) o.apps = out.apps;
  if (out.ok === false) o.news[a] = { bad: true, text: refusalText(out) };
  else if (action === 'register') {
    o.news[a] = out.registered
      ? { text: t('연결했습니다. {name} 가 켜져 있으면 완전히 끈 뒤 다시 켜세요. 그래야 {name} 가 AIC 를 알아봅니다.', { name }) }
      : { bad: true, text: t('AIC 를 연결하지 못했습니다. 아래 글을 AI 대화창에 붙여 넣고 도와 달라고 하면 됩니다.'), line: out.output };
  } else if (out.opened) o.news[a] = { text: t('{name} 의 새 대화에 채워진 글을 보내세요. 그러면 그 대화가 위 목록에 나옵니다.', { name }) };
  else o.news[a] = { text: t('{name} 에서 새 대화를 열고 아래 글을 붙여 넣어 보내세요. 그러면 그 대화가 위 목록에 나옵니다.', { name }), line: out.line };
  renderTurns();
}

/** [시작] 의 글. 100회는 버튼에도 적어, 경고를 읽지 않고 눌러도 알게 한다. */
const startText = (rounds) => (rounds === TURN_ROUNDS_LONG ? t('100회로 시작') : t('시작'));

/** 답하는 횟수를 고르는 칸과 100회의 경고. 확인 창, 시작하는 창, 팀을 저장하는 칸이 함께 쓴다. 경고는 고르는 즉시 창 아래에 나오고, 고른 동안 [시작] 위에 그대로 있다. */
function turnRoundsPick(field, now, choose) {
  const warning = (n) => (n === TURN_ROUNDS_LONG ? t('100회는 몇 시간이 걸릴 수 있고 AI 사용량을 많이 씁니다. 모두 합의하면 먼저 끝나고, [멈추기] 로 언제든 멈출 수 있습니다.') : '');
  const warn = h('p', { class: 'warn-text', role: 'alert', 'data-turn': `${field}-warn` }, warning(now));
  const option = (n) => h('option', { value: String(n), selected: n === now }, n === TURN_ROUNDS_LONG ? t('100회 (오래 걸림)') : t('{count}회', { count: n }));
  return [
    h(
      'select',
      { 'aria-label': t('AI 마다 답하는 횟수'), title: t('AI 마다 답하는 횟수'), 'data-turn': field, 'data-home-field': `turn-${field}`, on: { change: (ev) => { const n = Number(ev.target.value); choose(n); warn.textContent = warning(n); } } },
      [...Array.from({ length: TURN_ROUNDS_MAX }, (_, i) => i + 1), TURN_ROUNDS_LONG].map(option),
    ),
    warn,
  ];
}

// 창의 폭이 바뀌면 줄 수가 달라진다. 긴 폴더의 끝이 가려진 채로 시작하지 않게 한다
window.addEventListener('resize', growTurnFields);
for (const type of ['pointerdown', 'keydown']) turnBody.addEventListener(type, (ev) => { if (ev.target.tagName === 'SELECT') turnSelectAt = Date.now(); });
for (const type of ['change', 'focusout']) {
  turnBody.addEventListener(type, () => {
    turnSelectAt = 0;
    setTimeout(drawTurnChats, 0);
  });
}
// 창 밖을 잘못 눌러 적던 팀이나 맡은 일을 잃지 않게 한다. 요청의 창은 닫아도 적은 것이 남는다
closeOnBackdrop(turnDialog, () => { if (!turnSave && !turnOpen?.typed.size && !turnOpen?.drafts.size) closeTurnDialog(); });
/** 누르기가 끝났다. 미룬 그리기가 있으면 한 번 그린다. click 뒤에는 한 박자 쉬고 부른다. 체크와 라디오의 change 는 click 이 끝난 뒤에 온다. */
function turnReleased() {
  turnPress.on = false;
  if (turnPress.wanted) renderTurns();
}
// 누르는 사이에 AI 가 들어와 다시 그리면 누르던 버튼이 없어져 click 이 오지 않는다. [복사] 가 되지 않은 줄 모르고 앞에 복사한 줄을 붙여 넣게 된다.
// 질문 탭과 같은 방식이다. 횟수를 고르는 칸은 손을 뗀 알림이 오지 않을 수 있어 버튼과, 대화를 고르는 줄(label)과, 글을 치는 칸만 본다
const TURN_PRESS = 'button, label:has(> input:is([type="checkbox"], [type="radio"]))';
for (const el of [turnDialog, turnBandEl]) {
  const pressed = (ev, on = TURN_PRESS) => {
    if (!ev.target.closest?.(on)) return;
    clearTimeout(turnPress.timer);
    turnPress.on = true;
  };
  el.addEventListener('pointerdown', (ev) => { if (ev.button === 0) pressed(ev, `${TURN_PRESS}, input, textarea`); });
  el.addEventListener('keydown', (ev) => { if (ev.key === ' ') pressed(ev); });
  el.addEventListener('click', () => { turnPress.on = false; }, true);
  el.addEventListener('click', () => setTimeout(turnReleased, 0));
}
for (const ev of ['pointerup', 'pointercancel', 'keyup', 'blur']) {
  window.addEventListener(ev, () => {
    if (!turnPress.on) return;
    clearTimeout(turnPress.timer);
    turnPress.timer = setTimeout(turnReleased, 400);
  });
}
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !turnDialog.hidden && dialog.hidden) closeTurnDialog();
});
// ---- 번갈아 쓰기 끝 ----

// ---- 받는 대화 ----
// 사람이 화면에서 보낸 것을 어느 AI 대화가 받는지 보이고 고르는 위쪽 줄의 버튼과 목록(chat-receiver.md 6절). 코어의 GET /receiver(ReceiverView)를 그대로
// 그린다. 작업을 연 동안 늘 있고, 받을 대화가 없으면 "없음" 이라고 적는다. 목록에 없는 AI 가 지켜보는지와 AI 가 다른 작업에 있는지는 활동(GET /activity)으로
// 함께 본다(rawdev 2026-12-24 "합치기"). 이 컴퓨터의 사람 화면에만 있고, 읽지 못하는 원격 화면과 옛 코어에서는 숨고 눈이 보인다. 이름과 앱은 AI 가 쓴
// 글이라 글자로만 넣는다.
const receiverBtn = document.getElementById('receiverOpen');
const receiverMenu = document.getElementById('receiverMenu');
// 보낸 뒤 이만큼은 받는 대화가 넘어가는지 본다. 코어는 끊긴 대화를 15초, 코어를 켠 뒤에는 돌아올 대화를 30초 기다렸다가 5초 간격으로 보고 넘긴다
const RECEIVER_FOLLOW_MS = 38_000;
let receiverNow = null; // GET /receiver 의 답. 읽지 못했으면 null 이다
let receiverRun = null; // 진행 중인 읽기 { doc, again, done }
let receiverSent = null; // 마지막으로 보낸 선택의 { doc, view, until }. 받는 대화가 넘어가면 다시 알린다
let receiverSentTimer = null;
let receiverDrawn = null;
const receiverPress = { on: false, wanted: false, timer: null }; // 목록의 줄을 누르는 중. 그동안은 다시 그리지 않는다(turnPress 와 같다)
let receiverUi = { order: [], error: '', busy: false, invite: null }; // 열린 목록에서 지닐 것. order 는 연 때의 줄 순서, invite 는 만든 안내다

/**
 * 대화를 사람에게 적는 이름. AI 가 적은 이름이 있으면 그것이고, 자세히(full) 적을 때는 앱을 붙여 "문서 정리(Claude Code)" 다. 이름이 없으면 앱이고,
 * 같은 앱이 둘 이상이면 코어가 준 번호를 붙여 "Claude Code 2" 다.
 */
function receiverName(c, full = true) {
  if (c.name) return full ? t('{name}({app})', { name: c.name, app: c.app }) : c.name;
  return c.number === null || c.number === undefined ? c.app : `${c.app} ${c.number}`;
}

/** 목록에서 같은 대화인지 가르는 열쇠. 고를 수 없는 대화는 id 가 없어 앱과 번호로 본다. */
const receiverKey = (c) => c.id ?? `? ${c.app} ${c.number ?? ''}`;
const receiverStuck = (c) => !c || c.reach === 'unreachable' || c.reach === 'closed';

/**
 * 지금 받을 대화. 코어가 정한 것이 없으면 번호를 모르는 대화 가운데 연결된 것이 받는다(chat-receiver.md 2절). 없으면 null 이다.
 */
function receivingChat(v) {
  const id = v.chosen ?? v.receiver;
  if (id !== null) return v.chats.find((c) => c.id === id) ?? null;
  return v.chats.find((c) => c.id === null && c.reach === 'ready') ?? null;
}

/** 받는 대화를 다시 읽는다. 읽는 동안의 부름은 끝난 뒤 한 번으로 모은다(refreshTurns 와 같다). */
function refreshReceiver(restart = false) {
  if (!documentId || !localScreen()) return Promise.resolve();
  if (receiverRun && receiverRun.doc === documentId && !restart) {
    receiverRun.again = true;
    return receiverRun.done;
  }
  const run = { doc: documentId, again: false, done: null };
  receiverRun = run;
  run.done = readReceiver(run);
  return run.done;
}

/** 읽기 하나. 읽지 못하면 앞의 것을 그대로 두고 알리지 않는다. 처음부터 거절되면(원격 화면, 옛 코어) 눈을 보인다. 끊긴 것은 거절이 아니다. 작업을 바꿨거나 새로 읽기 시작했으면 늦게 온 답은 버린다. */
async function readReceiver(run) {
  try {
    do {
      run.again = false;
      const out = await api(`/api/documents/${encodeURIComponent(run.doc)}/receiver`, { waitNote: false }).catch((err) => (err instanceof TypeError ? undefined : null));
      if (receiverRun !== run || run.doc !== documentId) return;
      if (Array.isArray(out?.chats)) takeReceiver(out);
      else if (out !== undefined && !receiverNow) {
        receiverRefused = true;
        renderReceiver();
      }
    } while (run.again);
  } finally {
    if (receiverRun === run) receiverRun = null;
  }
}

function takeReceiver(view) {
  receiverNow = view;
  receiverRefused = false;
  renderReceiver();
  followSent();
}

/** 작업을 바꿨다. 새 작업의 것은 알림 연결이 열리면 읽는다. */
function forgetReceiver() {
  receiverRun = null;
  receiverNow = null;
  receiverRefused = false;
  receiverSent = null;
  clearTimeout(receiverSentTimer);
  receiverPress.on = false;
  closeReceiver(false);
  renderReceiver();
}

/**
 * 화면에서 보낸 것을 지금 누가 받는지. kind 는 하나다.
 * - chat: 목록의 대화(chat). chosen_stuck: 고른 대화를 깨울 수 없다.
 * - leader: 토론을 이끄는 대화가 받는데, 이 작업을 아직 쓰지 않아 목록에 없다. 사람이 다른 작업의 대화로 토론을 시작하면 이렇다.
 * - unlisted: 목록에 없는 AI 가 이 작업을 지켜보며 받는다. name 은 다른 컴퓨터의 AI 의 이름이고, 이 컴퓨터의 번호를 모르는 대화면 null 이다.
 * - connecting: 아직 받지 못하지만 다시 연결되는 대화가 있다. unreachable: 이 작업을 연 대화가 있지만 하나도 깨울 수 없다.
 * - working: 다른 컴퓨터의 AI(name)가 이 작업에서 일하느라 알림이 잠시 꺼져 있다.
 * - none: 이 작업을 연 AI 가 없다. work 는 그 AI 가 지금 있는 다른 작업의 이름이고 모르면 null 이다.
 */
function receivingState(v, ai = activityNow() ?? [], now = Date.now()) {
  const chat = receivingChat(v);
  if (v.chosen !== null) return { kind: receiverStuck(chat) ? 'chosen_stuck' : 'chat', chat };
  if (v.why === 'leads_discussion' && v.receiver === null) return { kind: 'leader' };
  // 코어는 켠 뒤 30초 동안 깨울 수 없는 대화도 돌아올 수 있다고 보고 받을 대화로 준다. 그동안 그 대화는 받지 못하고, 이 컴퓨터의 다른 대화도 아직 받지 못한다
  const held = v.receiver !== null && receiverStuck(chat);
  if (chat && !held) return { kind: 'chat', chat };
  const far = (a) => a.participant !== LOCAL_AI;
  // 이 컴퓨터의 aic bridge 만 지켜보는 것은 목록에 있는 대화다. 활동과 목록을 읽은 때가 어긋난 것이라 곧 맞는다. 토론을 이끄는 대화가 닫혔으면 남은 것은
  // 참가자의 bridge 이고, 사람이 보낸 것을 받지 않는다
  const bridgeOnly = (a) => !far(a) && a.wakes?.inbox > 0 && a.wakes.plain === 0 && a.wakes.codex.length === 0;
  const watching = ai.filter((a) => a.watching && !(bridgeOnly(a) && v.passed?.reach === 'closed'));
  const gets = watching.find((a) => watchCanWake(a) && !bridgeOnly(a) && (far(a) || !held));
  if (gets) return { kind: 'unlisted', name: far(gets) ? gets.name : null };
  if (v.chats.some((c) => c.reach === 'connecting' || (held && c.reach === 'ready')) || watching.some(watchCanWake)) return { kind: 'connecting' };
  if (v.chats.length > 0 || watching.length > 0) return { kind: 'unreachable' };
  const busy = ai.find((a) => far(a) && watchStateNow([a], now) === 'busy');
  if (busy) return { kind: 'working', name: busy.name };
  return { kind: 'none', work: ai.find((a) => a.watchingOther)?.watchingOther.title ?? null };
}

/** 지금 보내면 바로 받을 AI 가 없는 상태. 받는 AI 가 있거나 아직 모르면 null 이다. 질문은 목록의 대화에만 가므로 목록에 없는 AI 는 받지 않는 것으로 본다. */
function receiverLost(what = null) {
  if (!receiverNow || !localScreen() || (receiverNow.chats.length === 0 && !activityNow())) return null;
  const s = receivingState(receiverNow);
  return ['chosen_stuck', 'unreachable', 'working', 'none', ...(what === 'question' ? ['unlisted'] : [])].includes(s.kind) ? s : null;
}

/** 목록에 AI 를 부르는 방법을 보일 것인가. 이 컴퓨터의 대화가 이 작업을 하나도 열지 않아 고를 것이 없을 때다. */
const receiverInvites = (v, s) => v.chats.length === 0 && (s.kind === 'none' || s.kind === 'working' || (s.kind === 'unlisted' && s.name !== null));

/** 목록의 대화가 받지 않을 때 그 까닭. 버튼의 title 과 목록의 [자동] 줄이 같은 글을 쓴다. */
function receiverWhy(s) {
  if (s.kind === 'leader') return t('토론을 진행하는 대화가 받습니다. 이 작업을 아직 쓰지 않아 목록에는 없습니다.');
  if (s.kind === 'unlisted') {
    return s.name !== null
      ? t('다른 컴퓨터의 AI({name})가 이 작업을 지켜보고 있어 화면에서 보낸 선택과 옮기기 제안을 받습니다. 질문은 받지 않습니다.', { name: s.name })
      : t('목록에 없는 AI 가 이 작업을 지켜보고 있어 화면에서 보낸 선택과 옮기기 제안을 받습니다. 질문은 받지 않습니다.');
  }
  if (s.kind === 'connecting') return t('대화의 연결을 확인하는 중입니다. 연결되면 화면에서 보낸 것을 받습니다.');
  if (s.kind === 'unreachable') {
    const note = receiverNow?.chats.some((c) => c.note) ? '' : watchStuckNote(activityNow() ?? []);
    return `${t('이 작업을 연 AI 대화가 있지만 AIC 가 깨울 수 없습니다. 화면에서 보낸 것은 저장됩니다.')}${note ? ` (${note})` : ''}`;
  }
  if (s.kind === 'working') return t('다른 컴퓨터의 AI({name})가 이 작업에서 일하는 중이라 알림이 잠시 꺼져 있습니다. 화면에서 보낸 것은 저장됩니다.', { name: s.name });
  return `${t('지금 이 작업을 연 AI 대화가 없습니다.')}${s.work ? ` ${t('AI 는 지금 다른 작업({title})에 있습니다.', { title: s.work })}` : ''}`;
}

/** 버튼에 보일 글 { lead, name, how, title, warn }. lead 는 좁은 창에서 숨는다. */
function receiverLabel(v) {
  const s = receivingState(v);
  const c = s.chat;
  if (v.chosen !== null) {
    const name = c ? receiverName(c) : '';
    if (receiverStuck(c)) {
      const text = t('고른 대화를 깨울 수 없습니다');
      return { lead: '', name: text, how: '', title: `${name ? `${t('받는 대화: {name}', { name })}. ` : ''}${text}. ${t('화면에서 보낸 것은 저장되지만 다른 대화로 넘기지 않습니다. 누르면 받는 대화를 바꿉니다')}`, warn: true };
    }
    const wait = c.reach === 'connecting' ? ` ${t('연결을 확인하는 중입니다.')}` : '';
    return { lead: t('받는 대화:'), name: receiverName(c, false), how: '', title: `${t('받는 대화: {name}', { name })}.${wait} ${t('화면에서 보낸 것을 이 대화만 받습니다. 누르면 바꿉니다')}`, warn: false };
  }
  if (!c) {
    const does = receiverInvites(v, s) ? t('누르면 AI 를 부르는 방법을 봅니다') : t('누르면 대화의 상태를 봅니다');
    const who = { leader: t('진행하는 대화'), unlisted: s.name ?? t('목록에 없는 AI') }[s.kind];
    if (who) return { lead: t('받는 대화:'), name: who, how: '', title: `${t('받는 대화: {name}', { name: who })}. ${receiverWhy(s)} ${does}`, warn: false };
    // 대화의 이름이 아니라 상태다. 이름을 넣는 글에 끼우면 영어가 말이 되지 않아 통째로 옮긴다. 받을 대화가 없는 것은 잘못된 일이 아니라 여느 때의 색이다
    const none = s.kind === 'none';
    const whole = { connecting: t('받는 대화: 연결 확인 중'), unreachable: t('받는 대화: 깨울 수 없음'), working: t('받는 대화: AI 가 일하는 중'), none: t('받는 대화: 없음') }[s.kind];
    // 좁은 창에서는 lead 가 숨는다. "없음" 만으로는 뜻이 통하지 않아 나누지 않는다
    const cut = none ? 0 : whole.indexOf(':') + 1;
    return { lead: whole.slice(0, cut), name: whole.slice(cut).trim(), how: '', title: [`${whole}.`, receiverWhy(s), none ? t('화면에서 보낸 것은 저장됩니다.') : '', does].filter(Boolean).join(' '), warn: s.kind === 'unreachable' };
  }
  return { lead: t('받는 대화:'), name: receiverName(c, false), how: t('(자동)'), title: [`${t('받는 대화: {name}', { name: receiverName(c) })} ${t('(자동)')}.`, receiverPassed(v), t('누르면 바꿉니다')].filter(Boolean).join(' '), warn: false };
}

/** 자동이 먼저 받을 차례였던 대화를 지나친 까닭. 없으면 빈 글이다. */
function receiverPassed(v) {
  if (v.chosen !== null || !v.passed) return '';
  const name = receiverName(v.passed);
  if (v.passed.reach === 'closed') return t('먼저 받을 차례였던 {name} 가 닫혀 있습니다.', { name });
  if (v.passed.reach === 'connecting') return t('먼저 받을 차례였던 {name} 가 아직 연결되지 않았습니다.', { name });
  return t('먼저 받을 차례였던 {name} 를 깨울 수 없습니다.', { name });
}

/**
 * 버튼과 열린 목록을 다시 그린다. 처음 화면이면 숨긴다. 목록이 비었으면 활동까지 읽은 뒤에 보인다. 목록에 없는 AI 가 받는데 "없음" 이라고 하지 않게 한다.
 * 버튼이 없는 화면의 눈도 함께 그린다.
 */
function renderReceiver() {
  const v = receiverNow && homeEl.hidden && localScreen() && (receiverNow.chats.length > 0 || activityNow()) ? receiverNow : null;
  receiverBtn.hidden = v === null;
  renderWatchState();
  if (!v) return closeReceiver(false);
  const label = receiverLabel(v);
  receiverBtn.classList.toggle('warn', label.warn);
  receiverBtn.title = label.title;
  receiverBtn.setAttribute('aria-label', label.title);
  const key = JSON.stringify(label);
  if (receiverBtn.dataset.drawn !== key) {
    receiverBtn.dataset.drawn = key;
    receiverBtn.querySelector('.text').replaceChildren(...(label.lead ? [h('span', { class: 'lead' }, label.lead)] : []), h('span', { class: 'name' }, label.name), ...(label.how ? [h('span', { class: 'how' }, label.how)] : []));
  }
  if (!receiverMenu.hidden) renderReceiverMenu();
}

/** 목록의 줄 하나. 고를 수 없는 줄도 초점은 받아 까닭을 읽을 수 있다. */
function receiverRow({ field, id, checked, name, state = '', reach = null, lines, pickable = true }) {
  return h(
    'button',
    {
      type: 'button',
      role: 'radio',
      class: 'receiver-row',
      'aria-checked': String(checked),
      'aria-disabled': pickable ? null : 'true',
      tabindex: '-1',
      'data-receiver': pickable ? (id ?? '') : null,
      'data-reach': reach,
      'data-home-field': field,
      on: { click: () => { if (pickable) chooseReceiver(id); } },
    },
    h('span', { class: 'mark', 'aria-hidden': 'true' }),
    h('span', { class: 'who', title: name }, name),
    state ? h('span', { class: 'state' }, state) : null,
    lines.filter(Boolean).map((l) => h('span', { class: 'line' }, l)),
  );
}

/** 깨울 수 없는 대화의 할 일. aic watch 는 켜면 깨어나는 Claude Code 대화에만 말한다. Codex 는 watcher 가 남긴 까닭을 붙인다. */
function receiverHelp(c) {
  if (c.reach === 'closed') return t('닫힌 대화창입니다. 다른 대화나 [자동] 을 고르세요.');
  if (c.reach !== 'unreachable') return null;
  if (c.app === 'Claude Code') return t('AIC 가 이 대화를 스스로 깨우지 못합니다. 그 대화창에 "이 AIC 작업을 지켜보게 aic watch 를 켜 줘" 라고 말하세요.');
  if (c.app === 'Codex') return `${turnWakeHelp('codex_missing')}${c.note ? ` (${c.note})` : ''}`;
  return t('AIC 가 깨울 수 없는 앱입니다. 화면에서 보낸 뒤 그 대화창에 "화면에서 보낸 것 읽어 줘" 라고 말하세요.');
}

function receiverChatRow(c, v) {
  const states = { ready: t('바로 받음'), connecting: t('연결 확인 중'), unreachable: t('깨울 수 없음'), closed: t('닫힘') };
  const at = c.lastAt ? new Date(c.lastAt) : null;
  return receiverRow({
    field: `receiver-${receiverKey(c)}`,
    id: c.id,
    checked: c.id !== null && c.id === v.chosen,
    name: receiverName(c),
    state: states[c.reach] ?? '',
    reach: c.reach,
    pickable: c.id !== null,
    lines: [
      at && !Number.isNaN(at.getTime()) ? t('마지막으로 쓴 때: {time}', { time: at.toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' }) }) : null,
      ...chatMarks(c),
      c.discussion ? (c.discussion.leads ? t('토론을 이끄는 대화') : t('토론에서 맡은 역할: {name}', { name: c.discussion.role ?? '' })) : null,
      receiverHelp(c),
      c.id === null ? t('고를 수 없습니다. 그 대화창을 새로 열면 고를 수 있습니다.') : receiverStuck(c) && c.id !== v.chosen ? t('이 대화를 고르면 연결될 때 받습니다.') : null,
    ],
  });
}

/** 맨 위의 [자동] 줄. 지금 자동이면 받을 대화와 그 까닭을 적는다. */
function receiverAutoRow(v, s) {
  const c = v.chosen === null ? s.chat : null;
  const why = { leads_discussion: t('토론을 이끄는 대화라서입니다.'), asked: t('받겠다고 한 대화라서입니다.'), latest: t('이 작업을 가장 최근에 쓴 대화라서입니다.') }[v.why];
  const lines = v.chosen !== null
    ? [t('이 작업을 최근에 쓴 대화처럼, 받을 수 있는 대화를 AIC 가 정합니다.')]
    : c
      ? [`${t('지금은 {name} 가 받습니다.', { name: receiverName(c) })}${why ? ` ${why}` : ''}`, receiverPassed(v)]
      : [receiverWhy(s), receiverPassed(v)];
  return receiverRow({ field: 'receiver-auto', id: null, checked: v.chosen === null, name: t('자동'), lines });
}

/**
 * 이 작업을 연 이 컴퓨터의 대화가 없을 때 목록 아래의 안내. 대화창에 붙여 넣을 한 줄을 복사할 수 있다. 글이 같으면 만든 것을 다시 써서, 목록을 다시 그려도
 * 복사했다는 글이 남는다.
 */
function receiverInvite(s) {
  const line = t('"{title}" AIC 작업을 열어 줘', { title: workTitleOf(documentId) });
  const say = s.kind === 'unlisted'
    ? t('질문도 AI 가 받게 하려면 이 컴퓨터의 Claude Code 나 Codex 의 대화창에 이렇게 말하세요.')
    : t('화면에서 보낸 것은 저장됩니다. AI 가 바로 받게 하려면 Claude Code 나 Codex 의 대화창에 이렇게 말하세요.');
  const key = JSON.stringify([line, say]);
  if (receiverUi.invite?.key === key) return receiverUi.invite.el;
  const field = h('textarea', { class: 'guide-cmd guide-line', readonly: true, rows: '2', 'aria-label': t('AI 에게 할 말'), 'data-receiver-line': '', 'data-home-field': 'receiver-line' }, line);
  const el = h('div', { class: 'invite' }, h('p', null, say), field, copyRow(line, field, t('AI 에게 할 말'), { 'data-home-field': 'receiver-copy' }));
  receiverUi.invite = { key, el };
  return el;
}

/** 열린 목록의 내용. 줄의 순서는 연 때의 것을 지켜, AI 가 일하는 동안 누르려던 줄이 바뀌지 않게 한다. */
function renderReceiverMenu() {
  if (receiverPress.on) {
    receiverPress.wanted = true;
    return;
  }
  receiverPress.wanted = false;
  const v = receiverNow;
  const order = receiverUi.order;
  for (const c of v.chats) if (!order.includes(receiverKey(c))) order.push(receiverKey(c));
  const s = receivingState(v);
  const key = JSON.stringify([v, receiverUi.error, receiverUi.busy, s, receiverWhy(s), workTitleOf(documentId)]);
  if (key === receiverDrawn) return;
  receiverDrawn = key;
  const chats = [...v.chats].sort((a, b) => order.indexOf(receiverKey(a)) - order.indexOf(receiverKey(b)));
  const had = receiverMenu.contains(document.activeElement);
  keepFocus(receiverMenu, () => receiverMenu.replaceChildren(
    h('p', { class: 'note' }, t('선택처럼 화면에서 보낸 것을 받을 AI 대화를 고릅니다.')),
    h('div', { role: 'radiogroup', 'aria-label': t('받는 대화 고르기'), 'aria-busy': receiverUi.busy ? 'true' : null }, receiverAutoRow(v, s), chats.map((c) => receiverChatRow(c, v))),
    receiverInvites(v, s) ? receiverInvite(s) : '',
    receiverUi.error ? h('p', { class: 'warn-text', role: 'alert' }, receiverUi.error) : '',
  ));
  // 초점이 있던 줄의 대화가 없어졌으면 고른 줄로 옮긴다
  if (had && !receiverMenu.contains(document.activeElement)) receiverRows().find((r) => r.getAttribute('aria-checked') === 'true')?.focus();
  markReceiverTab();
}

const receiverRows = () => [...receiverMenu.querySelectorAll('[role="radio"]')];

/** Tab 은 목록에서 줄 하나에만 닿는다. 초점이 있는 줄, 없으면 고른 줄이다. */
function markReceiverTab() {
  const rows = receiverRows();
  const at = rows.find((r) => r === document.activeElement) ?? rows.find((r) => r.getAttribute('aria-checked') === 'true') ?? rows[0];
  for (const r of rows) r.tabIndex = r === at ? 0 : -1;
}

function openReceiver() {
  if (receiverBtn.hidden || !receiverNow) return;
  receiverUi = { order: receiverNow.chats.map(receiverKey), error: '', busy: false, invite: null };
  receiverDrawn = null;
  receiverMenu.hidden = false;
  receiverBtn.setAttribute('aria-expanded', 'true');
  renderReceiverMenu();
  receiverRows().find((r) => r.tabIndex === 0)?.focus();
  // 마지막으로 쓴 때는 알림 없이도 바뀐다
  refreshReceiver();
}

function closeReceiver(focus = true) {
  if (receiverMenu.hidden) return;
  receiverMenu.hidden = true;
  receiverMenu.replaceChildren();
  receiverDrawn = null;
  receiverPress.wanted = false;
  receiverBtn.setAttribute('aria-expanded', 'false');
  if (focus) receiverBtn.focus();
}

/** 고른 대화를 보낸다. null 이면 자동이다. 되면 목록을 닫고, 거절되면 까닭을 목록에 보이고 지금 상태를 다시 읽는다. */
async function chooseReceiver(chat) {
  const doc = documentId;
  const ui = receiverUi;
  if (ui.busy || !receiverNow) return;
  if (chat === receiverNow.chosen) return closeReceiver();
  ui.busy = true;
  ui.error = '';
  renderReceiverMenu();
  const out = await api(`/api/documents/${encodeURIComponent(doc)}/receiver`, { method: 'POST', body: JSON.stringify({ chat }) }).catch((err) => ({ ok: false, summary: err.message }));
  ui.busy = false;
  if (doc !== documentId) return;
  const done = Array.isArray(out.chats);
  // 누르기 전에 보낸 읽기의 답이 이 답을 덮지 않게 한다
  if (done) {
    receiverRun = null;
    if (ui === receiverUi) closeReceiver();
    takeReceiver(out);
  } else if (ui === receiverUi && !receiverMenu.hidden) {
    ui.error = refusalText(out);
    renderReceiverMenu();
  } else setStatus(refusalText(out), true);
  await refreshReceiver(true);
}

/**
 * 화면에서 보냈지만 지금 바로 받을 AI 가 없을 때의 글 { text, action }: 저장했다는 것, 받을 대화가 없다는 것, 할 일. 받는 AI 가 있거나 모르면 null 이다.
 * what 은 보낸 것이다: selection, question, switch(옮기기 제안. 저장했다는 말은 앞의 글이 한다).
 */
function lostMessage(what, s = receiverLost(what)) {
  if (!s) return null;
  // 고를 대화가 없으면 버튼이 여는 목록에는 AI 를 부르는 방법이 있다
  const action = { label: receiverInvites(receiverNow, s) ? t('방법 보기') : t('받는 대화 고르기'), run: openReceiver, attrs: { 'data-receiver-open': '' } };
  if (what === 'selection' && s.kind === 'chosen_stuck') return { text: t('선택은 저장했지만 고른 대화를 깨울 수 없습니다. 받는 대화를 바꾸세요'), action };
  if (what === 'selection' && s.kind === 'unreachable') return { text: t('선택은 저장했지만 지금 바로 받을 대화가 없습니다. 대화창에서 "화면에서 보낸 것 읽어 줘" 라고 말하세요'), action };
  const saved = { selection: t('선택을 저장했습니다.'), question: `${t('질문을 저장했습니다')}.`, switch: '' }[what];
  const say = { selection: t('대화창에서 "화면에서 보낸 것 읽어 줘" 라고 말하세요'), question: t('대화창에서 AI 에게 읽어 달라고 말하세요'), switch: t('대화창에서 AI 에게 옮기기 제안에 답해 달라고 말하세요') }[what];
  const farAsked = t('다른 컴퓨터의 AI 는 질문을 받지 않습니다. 이 컴퓨터의 대화창에서 AI 에게 이 작업을 열어 달라고 하세요');
  const why = {
    chosen_stuck: t('고른 대화를 깨울 수 없습니다. 받는 대화를 바꾸세요'),
    unreachable: `${t('지금 바로 받을 대화가 없습니다.')} ${say}`,
    working: what === 'question' ? farAsked : t('다른 컴퓨터의 AI 가 일하는 중이라 지금 바로 받지 못합니다. 바로 받게 하려면 이 컴퓨터의 대화창에서 AI 에게 이 작업을 열어 달라고 하세요'),
    unlisted: s.name !== null ? farAsked : `${t('목록에 없는 AI 는 질문을 받지 않습니다.')} ${say}`,
    none: t('지금 받을 AI 대화가 없습니다. 대화창에서 AI 에게 이 작업을 열어 달라고 하세요'),
  }[s.kind];
  return { text: `${saved} ${why}`.trim(), action };
}

/** 선택을 보낸 뒤의 글 { text, action }. 누가 받는지 알 수 없으면(활동을 아직 읽지 못함) null 이고, 그때는 전부터 쓰던 글을 보인다. */
function sentMessage(v) {
  if (v.chats.length === 0 && !activityNow()) return null;
  const s = receivingState(v);
  if (s.kind === 'leader') return { text: t('{name} 가 받습니다', { name: t('진행하는 대화') }), action: null };
  if (s.kind === 'unlisted') return { text: t('{name} 가 받습니다', { name: s.name ?? t('목록에 없는 AI') }), action: null };
  if (s.kind === 'connecting') return { text: `${t('선택을 저장했습니다.')} ${t('대화의 연결을 확인하는 중입니다. 연결되면 화면에서 보낸 것을 받습니다.')}`, action: null };
  if (s.kind !== 'chat') return lostMessage('selection', s);
  const c = s.chat;
  const name = receiverName(c);
  if (c.reach === 'connecting') return { text: t('선택을 저장했습니다. {name} 가 연결되면 받습니다', { name }), action: null };
  const passed = receiverPassed(v);
  return { text: passed ? `${t('{name} 가 받습니다.', { name })} ${passed}` : t('{name} 가 받습니다', { name }), action: null };
}

/** 선택을 보낸 답의 receiver 를 들이고 보낸 뒤의 글을 준다. 넘어갈 수 있는 동안 받는 대화를 지켜본다. */
function takeSent(doc, view) {
  if (!Array.isArray(view?.chats)) return null;
  if (doc === documentId) {
    receiverSent = { doc, view, until: Date.now() + RECEIVER_FOLLOW_MS };
    clearTimeout(receiverSentTimer);
    // 알림을 놓쳐도 알 수 있게 끝나기 바로 앞에 한 번 다시 읽는다
    receiverSentTimer = setTimeout(() => refreshReceiver(), RECEIVER_FOLLOW_MS - 1500);
    receiverRun = null;
    receiverNow = view;
    renderReceiver();
    refreshReceiver(true);
  }
  return sentMessage(view);
}

/** 보낸 것이 간 곳. 대화면 그 대화이고 아니면 상태다. 같으면 보낸 뒤의 글도 같다. */
const sentTo = (s) => `${s.kind} ${s.chat ? receiverKey(s.chat) : (s.name ?? '')}`;

/**
 * 보낸 선택이 다른 대화로 넘어갔으면 다시 알린다. 사람이 받는 대화를 바꿨거나, 받을 대화에 닿지 않게 됐거나, 없던 대화가 생겼을 때다. 받을 대화가 그대로
 * 붙어 있는데 다른 대화가 이 작업을 더 나중에 쓴 것이면 이미 보낸 선택은 넘어가지 않으므로 알리지 않는다.
 */
function followSent() {
  const s = receiverSent;
  if (!s || s.doc !== documentId || Date.now() > s.until) return;
  const v = receiverNow;
  const [was, now] = [receivingState(s.view), receivingState(v)];
  if (sentTo(was) === sentTo(now)) return;
  if (s.view.chosen === v.chosen && was.kind === 'chat' && !receiverStuck(v.chats.find((c) => receiverKey(c) === receiverKey(was.chat)))) return;
  s.view = v;
  const said = sentMessage(v);
  if (said) setStatus(said.text, false, true, said.action, true);
}

receiverBtn.addEventListener('click', () => (receiverMenu.hidden ? openReceiver() : closeReceiver()));
// 화살표는 초점만 옮긴다. 고르는 것은 Enter, 빈칸, 누르기다. 지나가는 대화마다 받는 대화가 바뀌지 않게 한다
receiverMenu.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopPropagation();
    closeReceiver();
    return;
  }
  const rows = receiverRows();
  const at = rows.indexOf(document.activeElement);
  const to = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: rows.length - 1 }[ev.key];
  if (at < 0 || to === undefined) return;
  ev.preventDefault();
  rows[(to + rows.length) % rows.length].focus();
});
receiverBtn.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape' || receiverMenu.hidden) return;
  ev.stopPropagation();
  closeReceiver();
});
receiverMenu.addEventListener('focusin', markReceiverTab);
// 목록 밖을 누르거나 Tab 으로 나가면 닫는다. 플러그인 화면(iframe)을 누른 것은 이 창에 오지 않으므로 창이 초점을 잃은 것으로 본다
document.addEventListener('pointerdown', (ev) => {
  if (!receiverMenu.contains(ev.target) && !receiverBtn.contains(ev.target)) closeReceiver(false);
});
receiverMenu.addEventListener('focusout', (ev) => {
  if (ev.relatedTarget && !receiverMenu.contains(ev.relatedTarget) && ev.relatedTarget !== receiverBtn) closeReceiver(false);
});
window.addEventListener('blur', () => {
  if (document.activeElement === frame) closeReceiver(false);
});
/** 누르기가 끝났다. 미룬 그리기가 있으면 한 번 그린다. */
function receiverReleased() {
  receiverPress.on = false;
  if (receiverPress.wanted && !receiverMenu.hidden && receiverNow) renderReceiverMenu();
}
const receiverPressed = (ev) => {
  if (!ev.target.closest?.('button')) return;
  clearTimeout(receiverPress.timer);
  receiverPress.on = true;
};
receiverMenu.addEventListener('pointerdown', (ev) => { if (ev.button === 0) receiverPressed(ev); });
receiverMenu.addEventListener('keydown', (ev) => { if (ev.key === ' ') receiverPressed(ev); });
receiverMenu.addEventListener('click', () => { receiverPress.on = false; }, true);
receiverMenu.addEventListener('click', receiverReleased);
for (const ev of ['pointerup', 'pointercancel', 'keyup', 'blur']) {
  window.addEventListener(ev, () => {
    if (!receiverPress.on) return;
    clearTimeout(receiverPress.timer);
    receiverPress.timer = setTimeout(receiverReleased, 400);
  });
}
// ---- 받는 대화 끝 ----

// ---- 질문 ----
// 작업마다 하나인 질문함(questions.md 7절). 질문은 물은 화면의 것이라 보이는 화면의 것을 펼치고 나머지는 접는다. AI 가 물은 것에 답하고 AI 에게 묻는다. 코어의 GET /questions 를 그대로 그리고, 플러그인 화면의 조작과 달리
// POST /questions 로 보낸다. 커서와 상관없어 플러그인 화면을 잠그지 않는다. 글은 AI 가 쓴 것이라 글자로만 넣는다. 쓰던 글(questionDrafts)은 AI 가 무엇을
// 바꾸어도, 보내지 못해도 남는다.
const questionsEl = document.getElementById('questions');
const questionCountEl = document.getElementById('questionCount');
const askText = document.getElementById('askText');
const askError = document.getElementById('askError');
const askSend = document.getElementById('askSend');
const questionSaidEl = document.getElementById('questionSaid');
const QUESTION_ANSWER_MAX = 4000;
const QUESTION_ASK_MAX = 2000;
const QUESTION_FOLDED_NAME = 'aic-question-folded'; // 이 브라우저에서 접은 답의 id. 작업마다 하나다
const QUESTION_PRESS_MS = 400;
const QUESTION_SAID_MS = 20_000;
let questionSaidTimer = null;
let questionsNow = null; // GET /questions 의 답 { base, questions }
let questionRun = null; // 진행 중인 읽기 { doc, again, done }
let questionDrawn = null;
let questionHold = { composing: false, pressing: false, wanted: false, timer: null };
let questionUi = questionUiFor();
const questionDrafts = new Map(); // "<작업> <질문 id>" 마다 쓰던 글. AI 에게 물을 글은 질문 id 가 없다
const questionDraftOf = new Map(); // 같은 키마다 그 글을 쓰던 질문. 다른 작업에 간 사이나 그 앞에 지워진 질문도 돌아왔을 때 글과 함께 보인다

function questionUiFor() {
  // again 은 [다시 답하기] 를 누른 질문, kept 는 쓰는 사이 AI 가 답을 적은 질문, gone 은 쓰는 사이 지워진 질문,
  // accepted 는 [가정대로] 를 누른 질문이다. 쓰던 글은 [다시 답하기] 에 남는다. placed 는 질문이 보이는 화면의 목록에 있는가다
  return { again: new Set(), kept: new Set(), accepted: new Set(), gone: new Map(), busy: new Set(), errors: new Map(), opened: new Set(), placed: new Map() };
}
const questionDraft = (id = '') => questionDrafts.get(`${documentId} ${id}`) ?? '';
function setQuestionDraft(id, text) {
  if (text) questionDrafts.set(`${documentId} ${id}`, text);
  else questionDrafts.delete(`${documentId} ${id}`);
}
/** 그 화면에서 사람이 답하지 않은 질문. */
const questionsWaiting = (screen) => (questionsNow?.questions ?? []).filter((q) => q.screen === screen && q.to === 'person' && q.answer === null);
/** 다른 화면이나 화면을 적지 않은 질문 가운데 사람이 답하지 않은 것. */
const questionsElsewhere = () => (questionsNow?.questions ?? []).filter((q) => q.screen !== shownInstance && q.to === 'person' && q.answer === null);
const questionAnswer = (q) => q.answers.find((a) => a.id === q.answer) ?? null;

/** 질문을 다시 읽는다. 읽는 동안의 부름은 끝난 뒤 한 번으로 모은다(refreshTurns 와 같다). */
function refreshQuestions(restart = false) {
  if (!documentId) return Promise.resolve();
  if (questionRun && questionRun.doc === documentId && !restart) {
    questionRun.again = true;
    return questionRun.done;
  }
  const run = { doc: documentId, again: false, done: null };
  questionRun = run;
  run.done = readQuestions(run);
  return run.done;
}

/** 읽기 하나. 읽지 못하면 앞의 것을 그대로 둔다. 작업을 바꿨거나 새로 읽기 시작했으면 늦게 온 답은 버린다. */
async function readQuestions(run) {
  try {
    do {
      run.again = false;
      const out = await api(`/api/documents/${encodeURIComponent(run.doc)}/questions`, { waitNote: false }).catch(() => null);
      if (questionRun !== run || run.doc !== documentId) return;
      if (out && out.ok !== false) takeQuestions(out);
      renderQuestions();
    } while (run.again);
  } finally {
    if (questionRun === run) questionRun = null;
  }
}

/** 읽은 것을 들인다. 쓰던 글이 있는 질문에 답이 적혔거나 질문이 지워졌으면 그 칸을 접거나 없애지 않는다. */
function takeQuestions(out) {
  const ui = questionUi;
  for (const [key, q] of questionDraftOf) if (key === `${documentId} ${q.id}` && questionDraft(q.id) && !out.questions.some((x) => x.id === q.id)) ui.gone.set(q.id, q);
  questionsNow = { base: out.base, questions: out.questions };
  for (const q of out.questions) if (q.answer !== null && questionDraft(q.id) && !ui.again.has(q.id) && !ui.busy.has(q.id) && !ui.accepted.has(q.id)) ui.kept.add(q.id);
}

/** 작업을 바꿨다. 새 작업의 것은 알림 연결이 열리면 읽는다. 쓰던 글은 작업마다 남는다. */
function forgetQuestions() {
  questionRun = null;
  questionsNow = null;
  questionUi = questionUiFor();
  askText.value = questionDraft();
  askError.hidden = true;
  askSend.hidden = askText.value.trim() === '';
  sayQuestion('');
  renderQuestions();
}

/** 질문 탭을 연다. 이미 열려 있으면 그대로 둔다. elsewhere 면 다른 화면의 질문을 펴서 보인다. */
function openQuestions(elsewhere = false) {
  if (elsewhere) {
    questionUi.opened.add('elsewhere');
    questionDrawn = null;
    renderQuestions();
  }
  if (sideClosed() || sideTab !== 'question') toggleSide('question');
}

const foldedAnswers = () => {
  try {
    return JSON.parse(localStorage.getItem(`${QUESTION_FOLDED_NAME}:${documentId}`) ?? '[]');
  } catch {
    return [];
  }
};
function foldAnswer(id) {
  try {
    localStorage.setItem(`${QUESTION_FOLDED_NAME}:${documentId}`, JSON.stringify([...foldedAnswers(), id].slice(-200)));
  } catch {
    // 기억하지 못하면 접히지 않는다
  }
  renderQuestions();
}
/** 사람이 보기 전에 접으면 안 되는 답. AI 가 대화창의 답이라 적은 것과, 사람이 물은 것에 AI 가 한 답이다. */
function answerToSee(q) {
  const a = questionAnswer(q);
  return a !== null && !a.imported && !foldedAnswers().includes(a.id) && (a.how === 'chat' || (a.how === 'ai' && q.from.kind === 'human'));
}

/**
 * 칸의 높이를 글에 맞춘다. 숨은 탭에서는 높이를 알 수 없어 탭을 열 때 다시 맞춘다. 높이를 재는 동안 옆 칸의 스크롤 막대가 없어졌다가 높이를 넣으면
 * 다시 생겨 줄이 늘 수 있으므로, 모자라면 한 번 더 맞춘다.
 */
function growQuestion(el) {
  el.style.height = 'auto';
  if (el.scrollHeight) el.style.height = `${el.scrollHeight + 2}px`;
  if (el.scrollHeight > el.clientHeight) el.style.height = `${el.scrollHeight + 2}px`;
}
const growQuestions = () => [askText, ...questionsEl.querySelectorAll('textarea')].forEach(growQuestion);
// 옆 칸의 너비가 바뀌면 줄 수가 달라진다. 높이는 이 일이 스스로 바꾸므로 너비만 본다
let questionWidth = 0;
new ResizeObserver(([{ contentRect: { width } }]) => {
  if (width === questionWidth) return;
  questionWidth = width;
  requestAnimationFrame(growQuestions);
}).observe(questionPane);

/** 위쪽 줄의 버튼과 목록. 한글을 조합하는 동안과 버튼을 누르는 동안에는 목록을 그리지 않고, 끝나면 한 번 그린다. 그대로면 다시 그리지 않는다. */
function renderQuestions() {
  const count = questionsWaiting(shownInstance).length;
  const others = questionsElsewhere().length;
  // 다른 화면에 온 답도 접힌 칸에 있어 여기서 알린다. 사람이 접으면 볼 것이 아니다
  const news = (questionsNow?.questions ?? []).filter((q) => q.screen !== shownInstance && answerToSee(q)).length;
  const label = [count ? t('질문, 답하지 않은 것 {count}개', { count }) : t('질문'), ...(others ? [t('이 작업의 다른 질문 {count}개에 아직 답하지 않았습니다', { count: others })] : []), ...(news ? [t('이 작업의 다른 질문에 온 답 {count}개를 확인하세요', { count: news })] : [])].join('. ');
  sideQuestionBtn.toggleAttribute('data-waiting', count > 0);
  // 이 화면에는 답할 것이 없고 다른 화면에만 답하거나 볼 것이 있으면 점만 찍는다
  sideQuestionBtn.toggleAttribute('data-elsewhere', count === 0 && others + news > 0);
  sideQuestionBtn.setAttribute('aria-label', label);
  sideQuestionBtn.title = label;
  questionCountEl.textContent = count ? String(count) : '';
  questionCountEl.hidden = count === 0;
  renderTurnBand();
  if (questionHold.composing || questionHold.pressing) {
    questionHold.wanted = true;
    return;
  }
  questionHold.wanted = false;
  const ui = questionUi;
  const all = questionsNow?.questions ?? [];
  const drawn = JSON.stringify([documentId, questionsNow === null, all, foldedAnswers(), [...ui.again], [...ui.kept], [...ui.gone.keys()], [...ui.busy], [...ui.errors], shownInstance, [...new Set(all.map((q) => q.screen))].map((id) => questionPlaceText(id))]);
  if (drawn === questionDrawn) return;
  questionDrawn = drawn;
  // 답을 쓰고 있는 질문은 다른 화면으로 옮겨도 있던 곳에 둔다. 그 질문의 화면으로 왔으면 펼친 목록에 둔다. 글과 초점은 keepFocus 가 지킨다
  for (const q of all) if (q.screen === shownInstance || !ui.placed.has(q.id) || !questionDraft(q.id)) ui.placed.set(q.id, q.screen === shownInstance);
  const own = all.filter((q) => ui.placed.get(q.id));
  const elsewhere = all.filter((q) => !own.includes(q));
  const toSee = (q) => ui.kept.has(q.id) || answerToSee(q) || (q.answer === null && (q.to === 'person' || q.from.kind === 'human'));
  const shown = own.filter(toSee);
  const rest = own.filter((q) => !shown.includes(q));
  const done = rest.filter((q) => q.to === 'person' || q.from.kind === 'human');
  const among = rest.filter((q) => !done.includes(q));
  keepFocus(questionsEl, () => {
    questionsEl.replaceChildren(
      ...[...ui.gone.values()].map((q) => questionCard(q, true)),
      ...shown.map((q) => questionCard(q)),
      ...(questionsNow && !shown.length && !ui.gone.size ? [h('p', { class: 'empty' }, t('답할 질문이 없습니다'))] : []),
      ...questionFold('done', t('답한 질문 {count}개', { count: done.length }), done),
      ...questionFold('among', t('AI 끼리 남긴 질문 {count}개', { count: among.length }), among),
      // 볼 것이 위에 온다
      ...questionFold('elsewhere', t('이 작업의 다른 질문 {count}개', { count: elsewhere.length }), [...elsewhere.filter((q) => !toSee(q)), ...elsewhere.filter(toSee)], elsewhere.some((q) => (q.to === 'person' && q.answer === null) || answerToSee(q))),
    );
    growQuestions();
  });
}

/** 접힌 칸. 펴 둔 것은 다시 그려도 펴져 있다. 최근 것이 위다. see 면 안에 답하거나 볼 것이 있다는 점을 찍는다. */
function questionFold(name, label, list, see = false) {
  if (!list.length) return [];
  const { opened } = questionUi;
  const toggle = (ev) => {
    opened[ev.target.open ? 'add' : 'delete'](name);
    if (ev.target.open) growQuestions();
  };
  return [h('details', { open: opened.has(name), on: { toggle } }, h('summary', { 'data-home-field': `question-fold-${name}`, 'data-see': see }, label), [...list].reverse().map((q) => questionCard(q)))];
}

/** 질문을 남긴 화면. 화면을 적기 전의 옛 질문이면 그렇다고 적는다. */
function questionPlaceText(id) {
  if (!id) return t('화면이 적혀 있지 않은 질문');
  const place = screenPlace(id);
  return place.active ? t('화면: {screen}', { screen: place.name }) : t('지운 화면: {screen}', { screen: place.name });
}

/** 쓴 이의 이름. 이 컴퓨터의 화면에서는 이 컴퓨터의 사람을 "나" 로 적는다. */
const questionWriter = (r) => (r.by === 'person' && localScreen() ? t('나') : turnName(r.from));

/** 답 하나. AI 가 적은 대화창의 답은 사람이 쓴 것이 아니라고 적는다. 답이 여럿이면 쓰지 않는 것은 흐리게 둔다. */
function answerView(q, a) {
  const who = questionWriter(a);
  const how = a.how === 'chat' ? t('대화창에서 답함(AI 가 적음)') : a.how === 'assumed' ? t('{name}: 가정대로', { name: who }) : who;
  return h('div', { class: a.id === q.answer ? 'answer' : 'answer unused', 'data-answer': a.id }, h('div', { class: 'who' }, a.imported ? t('{how}, 가져온 작업', { how }) : how), a.text ? h('p', null, a.text) : null);
}

function questionCard(q, gone = false) {
  const ui = questionUi;
  const waiting = !gone && q.answer === null;
  const form = gone || (q.to === 'person' && (waiting || ui.again.has(q.id) || ui.kept.has(q.id)));
  const seen = !gone && !waiting && !form && answerToSee(q);
  return h(
    'div',
    { class: 'question', 'data-question': q.id, 'data-waiting': waiting && q.to === 'person' },
    h('span', { class: 'memo-id' }, q.id),
    h('div', { class: 'who' }, questionWriter(q)),
    q.screen === shownInstance ? null : h('div', { class: 'who', 'data-question-place': q.id }, questionPlaceText(q.screen)),
    h('p', { class: 'ask-text' }, q.text),
    q.assumed ? h('p', { class: 'assumed' }, t('답이 없으면: {text}', { text: q.assumed })) : null,
    gone ? h('p', { class: 'warn-text' }, t('이 질문은 지워졌습니다. 쓰던 글은 남겨 두었습니다.')) : q.answers.map((a) => answerView(q, a)),
    waiting && q.to === 'ai' ? h('p', { class: 'assumed' }, t('AI 의 답이 아직 없습니다')) : null,
    form ? answerForm(q, gone) : null,
    !form && !waiting
      ? h(
          'div',
          { class: 'actions' },
          q.to === 'person' ? button(t('다시 답하기'), () => { ui.again.add(q.id); renderQuestions(); answerField(q.id)?.focus(); }, 'btn', { 'data-question-again': q.id, 'data-home-field': `question-again-${q.id}` }) : null,
          seen ? button(t('접기'), () => foldAnswer(q.answer), 'btn', { 'data-question-fold': q.id, 'data-home-field': `question-fold-${q.id}` }) : null,
        )
      : null,
  );
}

const answerField = (id) => questionsEl.querySelector(`[data-question-text="${CSS.escape(id)}"]`);

/** 답을 쓰는 칸. 고를 것을 누르면 답 칸에 들어가고, 이미 쓴 글이 있으면 지우지 않고 다음 줄에 붙인다. */
function answerForm(q, gone) {
  const ui = questionUi;
  const busy = ui.busy.has(q.id);
  const options = q.options ?? [];
  const send = () => {
    if (field.value.trim() !== '') sendAnswer(q, field.value);
  };
  const answer = gone ? null : button(t('답하기'), send, 'btn primary', { disabled: busy || questionDraft(q.id).trim() === '', 'data-question-send': q.id, 'data-home-field': `question-send-${q.id}` });
  const write = (text) => {
    setQuestionDraft(q.id, text);
    questionDraftOf.set(`${documentId} ${q.id}`, q);
    if (answer) answer.disabled = ui.busy.has(q.id) || text.trim() === '';
    growQuestion(field);
  };
  const field = h('textarea', {
    rows: 1,
    value: questionDraft(q.id),
    placeholder: t('답 쓰기'),
    'aria-label': t('답 쓰기: {id}', { id: q.id }),
    'data-question-text': q.id,
    'data-home-field': `question-text-${q.id}`,
    on: {
      input: () => write(field.value),
      keydown: (ev) => {
        if (gone || ev.isComposing || ev.key !== 'Enter' || !(ev.ctrlKey || ev.metaKey)) return;
        ev.preventDefault();
        send();
      },
    },
  });
  const pick = (option) => {
    const now = field.value;
    field.value = now.trim() === '' || options.includes(now) ? option : `${now}\n${option}`;
    write(field.value);
    field.focus();
  };
  const close = () => {
    setQuestionDraft(q.id, '');
    ui.again.delete(q.id);
    ui.kept.delete(q.id);
    ui.gone.delete(q.id);
    ui.errors.delete(q.id);
    renderQuestions();
  };
  return h(
    'div',
    null,
    options.length && !gone ? h('div', { class: 'options' }, options.map((o, i) => button(o, () => pick(o), 'btn', { 'data-question-option': `${q.id} ${i}`, 'data-home-field': `question-option-${q.id}-${i}` }))) : null,
    field,
    ui.errors.has(q.id) ? h('p', { class: 'warn-text', role: 'alert' }, ui.errors.get(q.id)) : null,
    h(
      'div',
      { class: 'actions' },
      answer,
      q.assumed && !gone ? button(t('가정대로'), () => acceptAssumed(q), 'btn', { disabled: busy, 'data-question-accept': q.id, 'data-home-field': `question-accept-${q.id}` }) : null,
      gone || q.answer !== null ? button(gone ? t('쓰던 글 버리기') : t('취소'), close, 'btn', { 'data-question-close': q.id, 'data-home-field': `question-close-${q.id}` }) : null,
    ),
  );
}

const questionLength = (text, max) => ([...text].length > max ? t('{max}자까지 적을 수 있습니다. 지금은 {count}자입니다', { max, count: [...text].length }) : '');

async function sendAnswer(q, text) {
  const long = questionLength(text, QUESTION_ANSWER_MAX);
  if (long) {
    questionUi.errors.set(q.id, long);
    renderQuestions();
    return;
  }
  await answerQuestion(q, { op: 'core.question.answer', input: { question: q.id, text } }, text);
}
const acceptAssumed = (q) => answerQuestion(q, { op: 'core.question.accept', input: { question: q.id } }, null);

/** 답 하나를 보낸다. 저장되면 보낸 글만 지운다. 보내는 사이 더 쓴 글은 남는다. */
async function answerQuestion(q, step, text) {
  const doc = documentId;
  const ui = questionUi;
  if (ui.busy.has(q.id)) return;
  ui.busy.add(q.id);
  ui.errors.delete(q.id);
  renderQuestions();
  const out = await postQuestion(doc, step);
  ui.busy.delete(q.id);
  if (out.ok !== false && questionDrafts.get(`${doc} ${q.id}`) === text) questionDrafts.delete(`${doc} ${q.id}`);
  if (doc !== documentId || ui !== questionUi) return;
  if (out.ok === false) ui.errors.set(q.id, refusalText(out));
  else {
    ui.again.delete(q.id);
    ui.kept.delete(q.id);
    if (text === null) ui.accepted.add(q.id);
    sayQuestion(text === null ? t('저장했습니다') : questionSaid(out, t('답을 보냈습니다'), t('답을 저장했습니다')));
  }
  await refreshQuestions(true);
  renderQuestions();
  // 보낸 칸이 없어져 초점을 잃었으면 목록에 둔다
  if (document.activeElement === document.body) questionsEl.focus();
}

/**
 * 보낸 뒤의 글을 질문 탭 안에 보인다. 위쪽의 상태 줄은 답도 revision 이라 플러그인 화면이 바로 다시 읽으며 "기준 h5" 로 덮는다. 읽은 뒤에도 "곧
 * 읽습니다" 가 남지 않게 잠시 뒤 지운다.
 */
function sayQuestion(text) {
  clearTimeout(questionSaidTimer);
  questionSaidEl.textContent = text;
  if (text) questionSaidTimer = setTimeout(() => { questionSaidEl.textContent = ''; }, QUESTION_SAID_MS);
}

/** 언제 AI 에게 닿는지는 코어의 답을 따른다. 원격 사람은 AI 의 대화창이 없을 수 있어 AI 에게 말하라고 하지 않는다. */
function questionSaid(out, sent, saved) {
  if (out.delivery === 'will_wake') return `${sent}. ${t('{name} 가 곧 읽습니다', { name: out.reader ?? 'AI' })}`;
  if (out.delivery === 'next_turn') return `${sent}. ${t('다음 차례에 읽습니다')}`;
  return `${saved}. ${localScreen() ? t('대화창에서 AI 에게 읽어 달라고 말하세요') : t('AI 가 이 작업을 다음에 읽을 때 봅니다')}`;
}

/**
 * 질문함의 조작 하나를 보낸다. 읽은 뒤 AI 가 화면을 옮겼으면 거절되므로 다시 읽어 한 번 더 보낸다. 질문과 답은 화면과 상관없다. 응답을 잃으면 저장됐는지
 * 알 수 없으므로 같은 요청을 그대로 한 번 더 보낸다. 기준까지 같아야 코어가 이미 저장한 것을 알아본다.
 */
async function postQuestion(doc, step) {
  const requestId = newRequestId();
  const send = async () => {
    const base = [questionsNow?.base, currentBase()].filter(Boolean).reduce((a, b) => (seqOf(b) > seqOf(a) ? b : a));
    const path = `/api/documents/${encodeURIComponent(doc)}/questions`;
    const init = { method: 'POST', waitNote: false, body: JSON.stringify({ requestId, base, steps: [step] }) };
    try {
      return await api(path, init);
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
      return api(path, init);
    }
  };
  try {
    let out = await send();
    if (out.reason === 'switched_since_base' && doc === documentId) {
      await refreshQuestions(true);
      if (doc === documentId) out = await send();
    }
    return out;
  } catch (err) {
    return { ok: false, summary: err.message };
  }
}

async function askAi() {
  const text = askText.value;
  const doc = documentId;
  const screen = shownInstance;
  const ui = questionUi;
  if (text.trim() === '' || ui.busy.has('')) return;
  const say = (error) => {
    askError.textContent = error;
    askError.hidden = error === '';
  };
  const long = questionLength(text, QUESTION_ASK_MAX);
  say(long);
  if (long) return;
  ui.busy.add('');
  // 버튼이 없어지기 전에 묻는 칸으로 돌아간다. 답이 온 뒤에 옮기면 그사이 사람이 쓰던 칸에서 초점을 빼앗는다
  askText.focus();
  askSend.disabled = true;
  const out = await postQuestion(doc, { op: 'core.question.add', input: { text, ...(screen ? { screen } : {}) } });
  ui.busy.delete('');
  askSend.disabled = false;
  if (out.ok !== false && questionDrafts.get(`${doc} `) === text) questionDrafts.delete(`${doc} `);
  if (doc !== documentId || ui !== questionUi) return;
  if (out.ok === false) {
    say(refusalText(out));
    return;
  }
  if (askText.value === text) {
    askText.value = '';
    askSend.hidden = true;
    growQuestion(askText);
  }
  const lost = out.delivery === 'saved' ? lostMessage('question') : null;
  sayQuestion(lost ? lost.text : questionSaid(out, t('질문을 보냈습니다'), t('질문을 저장했습니다')));
  refreshQuestions(true);
}
askText.addEventListener('input', () => {
  setQuestionDraft('', askText.value);
  askSend.hidden = askText.value.trim() === '';
  growQuestion(askText);
});
askText.addEventListener('keydown', (ev) => {
  if (ev.isComposing || ev.key !== 'Enter' || !(ev.ctrlKey || ev.metaKey)) return;
  ev.preventDefault();
  askAi();
});
askSend.addEventListener('click', askAi);

/** 조합이나 누르기가 끝났다. 미룬 그리기가 있으면 한 번 그린다. */
function questionReleased(what) {
  questionHold[what] = false;
  if (questionHold.wanted) renderQuestions();
}
function questionPressed() {
  clearTimeout(questionHold.timer);
  questionHold.pressing = true;
}
// 누르는 사이에 다시 그리면 누르던 버튼이 없어져 click 이 오지 않는다. 손가락은 뗀 뒤 늦게 click 이 오므로 잠시 더 기다린다. click 이 오면 버튼의 일은
// 바로 그릴 수 있게 먼저 푼다
questionsEl.addEventListener('pointerdown', questionPressed);
questionsEl.addEventListener('keydown', (ev) => {
  if (ev.key === ' ' && ev.target.tagName === 'BUTTON') questionPressed();
});
for (const ev of ['pointerup', 'pointercancel', 'keyup']) {
  window.addEventListener(ev, () => {
    if (questionHold.pressing) questionHold.timer = setTimeout(() => questionReleased('pressing'), QUESTION_PRESS_MS);
  });
}
questionsEl.addEventListener('click', () => { questionHold.pressing = false; }, true);
questionsEl.addEventListener('click', () => questionReleased('pressing'));
questionsEl.addEventListener('compositionstart', () => { questionHold.composing = true; });
questionsEl.addEventListener('compositionend', () => setTimeout(() => questionReleased('composing'), 0));
// ---- 질문 끝 ----

// ---- AI 연결(032 25.1절, 35.2절 7번). AI 대화창에서 AIC 로 일하자고 하면 AI 가 start_work 를 부르고 시작한다. 이 코어가 켜진 뒤 AI 가
// 아직 연결하지 않았으면 위쪽 줄 아래에 이 칸을 스스로 열어 AI 에게 보낼 한 줄을 보이고, AI 가 연결하면(ai 알림) 닫는다. 위쪽 줄의
// 말풍선 버튼으로 언제든 다시 열고, 그 버튼에는 AI 가 연결했는지 점으로 보인다. Codex 알림 전달에 문제가 있으면 점이 경고색이다(rawdev
// 2026-12-09). 플러그인 화면을 가리지 않게 겹쳐 띄우지 않는다. 사람이 닫으면 이 코어가 켜져 있는 동안 이 창에서는 스스로 열지 않는다.
const guidePanel = document.getElementById('guidePanel');
const guideBody = document.getElementById('guideBody');
const guideOpenEl = document.getElementById('guideOpen');
const aiDotEl = document.getElementById('aiDot');
const GUIDE_CLIENT = 'aic-guide-client';
const GUIDE_CLOSED = 'aic-guide-closed';
let guideState = null; // GET /api/start-guide
let guideSeq = 0;
let guideRegisterOpen = false; // 접힌 "대화창 등록" 을 펼쳐 두었는가. 칸을 다시 그려도 그대로 둔다(renderGuide 가 그리기 직전에 읽는다)

const GUIDE_WATCH_SEEN = 'aic-guide-watch-seen'; // 사람이 칸을 닫을 때 목록에 있던 Codex 대화의 열쇠들(JSON 배열)
const WATCH_PROBLEMS = ['failed', 'uncertain', 'stopped'];
let guideByProblem = false; // 칸을 Codex 전달 문제로 스스로 열었는가. 사람이 버튼으로 열었거나 AI 가 아직 연결하지 않아 열었으면 false 다

/**
 * Codex 대화마다 하나의 열쇠. 코어가 다시 켜지면(since) 다른 열쇠가 된다. 상태는 넣지 않는다(rawdev 2026-12-09 "닫기를 눌러도 수시로 나오네").
 * watcher 는 자주 멈추고 start_work 로 다시 켜져 멈춤, 연결 확인 중, 연결됨을 오가는데, 상태가 바뀔 때마다 새 열쇠가 되어 닫은 칸이 다시 열렸다.
 */
function watchKey(since, thread) {
  return `${since}|${thread}`;
}

/**
 * 사람이 Codex 앱에서 그 대화를 찾게 하는 이름. 앱에서 보이는 제목이 먼저이고, 모르면 AIC 가 부르는 이름이다. 앱의 이름뿐이면 알아볼 수 없어 null 이다.
 * 옛 코어는 chat 을 주지 않는다.
 */
function watchChatName(c) {
  if (c?.title) return `"${c.title}"`;
  return c && (c.name || c.number !== null) ? receiverName(c) : null;
}

/** 알림 칸에서 어느 대화창의 알림인지 적는 줄(rawdev 2026-12-26 "대상창을 인지하게 할 수 있어?"). 토론이 아니어도 작업의 이름과 마지막으로 쓴 때가 나온다. */
function watchChatLines(c) {
  if (!c) return [];
  const name = watchChatName(c);
  const at = c.lastAt ? new Date(c.lastAt) : null;
  const facts = [
    c.title && c.name ? t('AIC 에서 부르는 이름: {name}', { name: c.name }) : null,
    c.work ? t('이 대화가 쓰는 작업: {title}', { title: c.work.title }) : null,
    c.discussion ? (c.discussion.leads ? t('토론을 진행하는 대화') : t('토론에서 맡은 역할: {name}', { name: c.discussion.role ?? '' })) : null,
    at && !Number.isNaN(at.getTime()) ? t('마지막으로 AIC 를 쓴 때: {time}', { time: at.toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' }) }) : null,
  ].filter(Boolean);
  return [
    h('p', { class: 'watch-chat', 'data-watch-chat': '' }, name ? t('대화창: {name}', { name }) : t('대화창의 이름을 알 수 없습니다. Codex 에서 AIC 를 쓰던 대화를 찾아 주세요.')),
    facts.length ? h('p', { class: 'help', 'data-watch-facts': '' }, facts.join(', ')) : null,
  ];
}

/** 지금 문제(실패, 불명, 멈춤)가 있는 Codex 대화의 열쇠들. */
function watchProblemKeys(g) {
  return (g?.codexWatches ?? []).filter((w) => WATCH_PROBLEMS.includes(w.status)).map((w) => watchKey(g.since, w.thread));
}

/** 사람이 닫은 대화의 열쇠들. 읽지 못하거나 옛 모양(상태를 붙인 열쇠)이면 맞는 것이 없는 것으로 본다. */
function seenWatchProblems() {
  try {
    const v = JSON.parse(storageGet(GUIDE_WATCH_SEEN) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/**
 * 말풍선 버튼의 이름과 점. AI 가 연결했으면 연결한 때를 title 에 둔다. Codex 전달에 문제가 있으면 점을 경고색으로 보인다. 사람이 칸을 닫아
 * 스스로 열지 않는 동안에도 문제를 알 수 있게 AI 가 연결하지 않았어도 보인다(rawdev 2026-12-09).
 */
function syncAiButton() {
  const at = guideState?.aiConnectedAt ?? null;
  const failed = !!guideState?.codexWatches?.some((w) => WATCH_PROBLEMS.includes(w.status));
  const names = (guideState?.codexWatches ?? []).filter((w) => WATCH_PROBLEMS.includes(w.status)).map((w) => watchChatName(w.chat)).filter(Boolean).join(', ');
  const label = failed ? (names ? t('Codex 알림 전달을 확인해 주세요. 대화창: {names}', { names }) : t('Codex 알림 전달을 확인해 주세요')) : at ? t('AI 연결됨: {at}', { at: whenText(at) }) : t('AI 연결');
  guideOpenEl.title = label;
  guideOpenEl.setAttribute('aria-label', label);
  aiDotEl.hidden = !at && !failed;
  aiDotEl.classList.toggle('warn', failed);
}

async function refreshGuide() {
  if (!localScreen()) return;
  const seq = ++guideSeq;
  let r;
  try {
    r = await api('/api/start-guide');
  } catch {
    return;
  }
  if (seq !== guideSeq || !r || r.ok === false) return;
  const before = guideState;
  guideState = r;
  syncAiButton();
  // Codex 전달 문제는 새로 생겼을 때 한 번만 연다(032 35.7절 3번). 바로 앞에도 문제가 있던 대화나 사람이 칸을 닫을 때 목록에 있던 대화로는
  // 다시 열지 않는다. 닫은 기록은 문제가 풀려도 지우지 않아, 상태가 바뀌거나 풀렸다가 다시 실패해도 이 코어가 켜져 있는 동안은 닫힌 채다.
  // 닫을 때 목록에 없던 대화에 문제가 생기면 한 번 연다(rawdev 2026-12-09)
  const problems = watchProblemKeys(r);
  const seen = seenWatchProblems();
  const shown = watchProblemKeys(before);
  if (problems.some((k) => !shown.includes(k) && !seen.includes(k))) {
    openGuide(true);
    return;
  }
  // 문제로 스스로 연 칸은 문제가 모두 풀리면 닫는다. 사람이 버튼으로 연 칸은 그대로 둔다(rawdev 2026-12-09)
  if (guideByProblem && !guidePanel.hidden && problems.length === 0) closeGuide(false);
  if (!r.aiConnectedAt) {
    // 좁은 창(휴대폰, 세로 태블릿)에서는 플러그인 화면을 밀어내지 않게 스스로 열지 않는다. 위쪽 줄의 AI 연결 버튼으로 연다(rawdev 2026-12-21)
    if (guidePanel.hidden && storageGet(GUIDE_CLOSED) !== r.since && !narrowScreen()) openGuide();
    else if (!guidePanel.hidden) renderGuide();
    return;
  }
  // 열어 둔 사이 AI 가 연결했으면 닫는다. 연결한 뒤 사람이 버튼으로 연 칸은 그대로 둔다
  if (before && !before.aiConnectedAt && !guidePanel.hidden) closeGuide(false);
  else if (!guidePanel.hidden) renderGuide();
}

/** byProblem 이면 Codex 전달 문제로 스스로 연 것이다. 이미 열려 있던 칸은 연 까닭을 바꾸지 않는다. */
function openGuide(byProblem = false) {
  if (guidePanel.hidden) guideByProblem = byProblem;
  guidePanel.hidden = false;
  guideOpenEl.setAttribute('aria-expanded', 'true');
  renderGuide();
}

/**
 * byPerson 이면 사람이 닫은 것이라 이 코어가 켜져 있는 동안 스스로 다시 열지 않는다. 그때 목록에 있던 Codex 대화는 상태와 상관없이 모두
 * 적어, 지금 연결된 대화가 나중에 멈춰도 다시 열지 않는다(rawdev 2026-12-09). 다른 코어(since)의 열쇠는 맞지 않으므로 버린다.
 */
function closeGuide(byPerson) {
  guidePanel.hidden = true;
  guideOpenEl.setAttribute('aria-expanded', 'false');
  guideByProblem = false;
  if (byPerson && guideState) {
    const g = guideState;
    storageSet(GUIDE_CLOSED, g.since);
    const kept = seenWatchProblems().filter((k) => typeof k === 'string' && k.startsWith(`${g.since}|`));
    storageSet(GUIDE_WATCH_SEEN, JSON.stringify([...new Set([...kept, ...(g.codexWatches ?? []).map((w) => watchKey(g.since, w.thread))])]));
  }
}

/** 글을 복사한다. 클립보드를 쓰지 못하면 칸의 글을 골라 두고 예전 방법으로 복사해 본다. */
async function copyText(text, field) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    field.focus();
    field.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    }
  }
}

function copyRow(text, field, label, attrs = {}) {
  const done = h('span', { class: 'guide-done', role: 'status' });
  const copy = async () => {
    done.textContent = (await copyText(text, field)) ? t('복사했습니다.') : t('복사하지 못했습니다. 글을 골라 두었으니 Ctrl+C 로 복사합니다.');
  };
  return h('div', { class: 'guide-row' }, button(t('복사'), copy, 'btn primary', { 'aria-label': t('{label} 복사', { label }), 'data-guide-copy': label, ...attrs }), done);
}

function renderGuide() {
  const g = guideState;
  if (!g) {
    guideBody.replaceChildren(h('p', { class: 'empty' }, t('불러오는 중')));
    refreshGuide();
    return;
  }
  syncAiButton();
  // AI 가 연결했으면 그때만 한 줄로 알린다(032 35.2절 7번)
  if (g.aiConnectedAt) {
    const labels = { connecting: t('Codex 알림 연결 확인 중'), ready: t('Codex 알림 연결 확인됨'), waiting: t('Codex 알림 수신 확인 대기'), failed: t('Codex 알림 연결 실패'), uncertain: t('Codex 알림 전송 여부 확인 필요'), stopped: t('Codex 알림 전달 중지') };
    // 문제가 있는 대화를 앞에 둔다. 칸이 그것 때문에 열린다
    const trouble = (w) => (WATCH_PROBLEMS.includes(w.status) ? 0 : 1);
    const watches = [...(g.codexWatches ?? [])].sort((a, b) => trouble(a) - trouble(b));
    guideBody.replaceChildren(h('p', { 'data-guide-state': 'connected' }, t('AI 가 {aiConnectedAt} 에 연결했습니다.', { aiConnectedAt: whenText(g.aiConnectedAt) })),
      ...watches.map((w) => h('section', { 'data-codex-watch': w.status },
        h('h3', {}, labels[w.status] ?? w.status),
        ...watchChatLines(w.chat),
        w.status === 'waiting' ? h('p', {}, t('공유 서버에 연결됐습니다. 알림을 감시하며 대화창에서 수신이 확인되기를 기다립니다.')) : w.status === 'uncertain' ? h('p', {}, t('Codex 대화창이 아직 알림을 받아 가지 않은 것 같습니다. 그 대화창을 열어 보고, 그래도 움직이지 않으면 AIC 화면에서 보낸 것을 읽어 달라고 말해 주세요.')) : w.status !== 'ready' ? h('p', {}, t('자동 전달이 확인되지 않았습니다. 대화창에서 AI 에게 화면의 선택을 읽어 달라고 말해 주세요. 연결을 복구한 뒤 AI 에게 AIC 연결을 다시 확인해 달라고 말합니다. 이미 전달됐을 수 있는 알림은 대기열을 확인한 뒤에만 다시 보냅니다.')) : null,
        h('details', {}, h('summary', {}, t('연결 정보')), h('p', {}, w.thread), h('p', {}, w.note)))));
    return;
  }
  const chosen = g.clients.find((c) => c.id === storageGet(GUIDE_CLIENT)) ?? g.clients[0];
  // 보낼 글은 어느 대화창이든 같은 한 줄이다(032 35.1절 5번). 좁은 창에서도 다 보이게 줄을 바꿔 보인다. 여러 줄을 주는 옛 코어면 여러 줄 칸에 보인다
  const line = chosen.prompt;
  const prompt = line.includes('\n')
    ? h('textarea', { class: 'guide-text', readonly: true, rows: String(Math.min(12, line.split('\n').length + 2)), 'aria-label': t('AI 에게 보낼 글'), 'data-guide-prompt': '' }, line)
    : h('textarea', { class: 'guide-cmd guide-line', readonly: true, rows: '2', 'aria-label': t('AI 에게 보낼 글'), 'data-guide-prompt': '' }, line);
  const setup = chosen.setup ? h('input', { type: 'text', class: 'guide-cmd', readonly: true, value: chosen.setup, 'aria-label': t('대화창 등록 명령'), 'data-guide-setup': '' }) : null;
  const picker = h(
    'select',
    { 'aria-label': t('대화창 고르기'), 'data-guide-client': '', on: { change: (ev) => { storageSet(GUIDE_CLIENT, ev.target.value); renderGuide(); } } },
    g.clients.map((c) => h('option', { value: c.id, ...(c.id === chosen.id ? { selected: true } : {}) }, c.title)),
  );
  // 대화창 등록은 처음 한 번만 하는 일이라 접어 둔다. 사람이 펼쳐 두었으면 다시 그려도 펼친 채 둔다. toggle 알림은 늦게 오므로 그리기 직전의
  // 칸에서 읽는다
  const shown = guideBody.querySelector('[data-guide-register]');
  if (shown) guideRegisterOpen = shown.open;
  const register = h(
    'details',
    { class: 'guide-reg', 'data-guide-register': '', ...(guideRegisterOpen ? { open: true } : {}) },
    h('summary', null, t('대화창 등록')),
    h('p', null, t('대화창에 AIC 를 등록하지 않았으면 대화창을 고르고 아래 명령을 터미널에서 실행합니다. 등록한 뒤에는 대화창을 다시 켭니다.')),
    h('div', { class: 'guide-row' }, h('label', null, t('대화창 '), picker)),
    setup
      ? [
          setup,
          copyRow(chosen.setup, setup, t('등록 명령')),
          chosen.setup.startsWith('"') ? h('p', { class: 'meta' }, t('PowerShell 에서는 맨 앞에 & 를 붙입니다.')) : null,
        ]
      : h('p', { class: 'meta' }, t('이 코어는 aic 명령으로 켜지 않아 등록 명령을 보이지 않습니다. 데이터 폴더의 mcp.json 에 MCP 서버 주소가 있습니다.')),
  );
  // h 로 감싸야 빈 칸(null)과 목록이 펼쳐진다. replaceChildren 은 그것들을 글로 넣는다
  guideBody.replaceChildren(h(
    'div',
    null,
    h('p', { 'data-guide-state': 'waiting' }, t('AI 대화창에서 AIC 로 일하자고 말하면 AI 가 시작합니다. 시작하지 않으면 아래 글을 보냅니다.')),
    prompt,
    copyRow(line, prompt, t('AI 에게 보낼 글')),
    register,
  ));
}


// ---- 폴더 고르기(032 2.4절 2번). 코어가 이 컴퓨터의 폴더 목록을 준다. 경로를 직접 적을 수도 있다.

function newFolderPick() {
  return { listing: null, typed: '', error: '', busy: false, syncWarn: null };
}

async function loadFolder(pick, p, rerender) {
  pick.busy = true;
  rerender();
  try {
    const r = await api(`/api/folders${p ? `?path=${encodeURIComponent(p)}` : ''}`);
    if (r.ok === false) throw new Error(refusalText(r));
    pick.listing = r;
    pick.typed = r.path;
    pick.error = '';
    pick.syncWarn = null;
  } catch (e) {
    pick.error = e.message;
  }
  pick.busy = false;
  rerender();
}

/** 동기화 폴더 안을 고를 때의 경고(032 2.4절 11번). 막지 않고 [그래도 이 폴더 쓰기] 를 눌러야 고른다. */
function syncWarningView(service) {
  return h(
    'div',
    { class: 'st-warn', 'data-sync-warning': '' },
    h('strong', null, t('이 폴더는 {service} 폴더 안에 있습니다.', { service })),
    h('p', null, t('{service} 같은 동기화 프로그램은 AIC 가 쓰고 있는 저장 파일과 그 옆의 작업 파일을 따로따로 올리고 내립니다. 그래서 파일이 깨지거나, 두 컴퓨터에서 바꾼 것이 서로 덮일 수 있습니다.', { service })),
    h('p', null, t('이 폴더를 쓰려면 한 컴퓨터에서만 쓰고, 그동안 다른 컴퓨터에서는 이 폴더의 작업물을 열지 마세요. 여러 컴퓨터에서 함께 쓰려면 인터넷 데이터베이스를 쓰세요.')),
  );
}

/**
 * 저장소 파일(aic.sqlite)은 없고 다른 SQLite 파일이 있는 폴더의 알림(rawdev 2026-11-18). [전체 내보내기] 로 받은 파일이 든 폴더를 고르면
 * 코어는 그 파일을 열지 않고 빈 aic.sqlite 를 만들어 작업물 목록이 비므로, 고르기 전에 알리고 [전체 가져오기] 로 잇는다.
 */
function exportedFileNoteView(files, onImport) {
  const names = files.map((f) => f.name).join(', ');
  return h(
    'div',
    { class: 'st-warn', 'data-exported-note': '' },
    h('strong', null, t('이 폴더에는 저장소 파일(aic.sqlite)이 없습니다.')),
    h('p', null, t('대신 {names} 이 있습니다. [전체 내보내기] 로 받은 파일이면 폴더로 열지 않고, [전체 가져오기] 에서 그 파일을 골라 작업물을 지금 저장소에 더합니다.', { names })),
    h('p', null, t('이 폴더를 고르면 빈 저장소를 새로 만듭니다.')),
    onImport ? h('div', { class: 'actions' }, button(t('전체 가져오기로 넣기'), onImport, 'btn primary', { 'data-exported-import': '' })) : null,
  );
}

/** 폴더 고르기 칸. onUse(folder, confirmSync) 로 고른 폴더를 저장소로 더한다. onImport 는 [전체 가져오기] 를 연다. */
function folderPickerView(pick, rerender, onUse, onImport) {
  const L = pick.listing;
  const exported = L && !L.hasStore && L.sqliteFiles?.length ? L.sqliteFiles : null;
  const typedInput = h('input', {
    type: 'text',
    class: 'st-input',
    value: pick.typed,
    'aria-label': t('폴더 경로'),
    placeholder: t('폴더 경로를 적거나 아래에서 고르세요'),
    on: {
      input: (ev) => {
        pick.typed = ev.target.value;
      },
      keydown: (ev) => {
        if (ev.key === 'Enter') loadFolder(pick, pick.typed, rerender);
      },
    },
  });
  return h(
    'div',
    { class: 'st-box', 'data-folder-picker': '' },
    h('div', { class: 'st-row' }, typedInput, button(t('열기'), () => loadFolder(pick, pick.typed, rerender), 'btn', { disabled: pick.busy })),
    L ? h('div', { class: 'st-row st-roots' }, ...L.roots.map((r) => button(r.kind === 'home' ? t('홈 폴더') : r.name, () => loadFolder(pick, r.path, rerender))), L.parent ? button(t('위 폴더'), () => loadFolder(pick, L.parent, rerender)) : null) : null,
    pick.error ? h('p', { class: 'warn-text' }, pick.error) : null,
    L
      ? h(
          'div',
          { class: 'st-folders' },
          L.folders.length ? L.folders.map((f) => h('button', { type: 'button', class: 'st-folder', 'data-folder': f.name, on: { click: () => loadFolder(pick, f.path, rerender) } }, f.name)) : h('p', { class: 'empty' }, t('아래 폴더가 없습니다')),
        )
      : h('p', { class: 'empty' }, pick.busy ? t('폴더를 읽는 중입니다') : t('경로를 적고 [열기] 를 누르세요')),
    L && L.hasStore ? h('p', { class: 'meta' }, t('이 폴더에는 이미 작업물 파일이 있습니다. 고르면 그 안의 작업이 목록에 더해집니다.')) : null,
    exported ? exportedFileNoteView(exported, onImport) : null,
    pick.syncWarn ? syncWarningView(syncServiceName(pick.syncWarn)) : null,
    L
      ? h(
          'div',
          { class: 'actions' },
          pick.syncWarn
            ? button(t('그래도 이 폴더 쓰기'), () => onUse(L.path, true), 'btn danger', { 'data-use-anyway': '' })
            : button(exported ? t('빈 저장소로 이 폴더 쓰기') : t('이 폴더 쓰기'), () => onUse(L.path, false), exported ? 'btn' : 'btn primary', { disabled: pick.busy, 'data-use-folder': '' }),
        )
      : null,
  );
}

/** 폴더를 저장소로 더한다. 동기화 폴더 안이면 경고를 보이고 사람이 다시 눌러야 더한다. 더하면 그 저장소 이름을 돌려준다. */
async function addFolderStorage(pick, folder, confirmSync, rerender) {
  pick.busy = true;
  rerender();
  try {
    const r = await api('/api/storages', { method: 'POST', body: JSON.stringify({ kind: 'sqlite', folder, confirmSync }) });
    if (r.ok === false) {
      if (r.reason === 'sync_folder') {
        pick.syncWarn = r.details?.service ?? t('동기화');
        return null;
      }
      throw new Error(refusalText(r));
    }
    await refreshStorages();
    return r.storage.name;
  } catch (e) {
    pick.error = e.message;
    return null;
  } finally {
    pick.busy = false;
    rerender();
  }
}

// ---- PostgreSQL 넣기. 접속 주소는 비밀번호 칸처럼 가리고, 보낸 뒤에는 칸을 비운다.

function newPgForm() {
  return { name: '', dsn: '', error: '', note: '', busy: false, waiting: '' };
}

/**
 * 데이터베이스에 보낸 요청을 기다리는 줄(text 는 하는 일). 빨리 오는 답에 번쩍이지 않도록 CSS 가 조금 늦게 보인다. 이 줄을 보이는 요청은 바깥의
 * 데이터베이스를 기다리므로 api 의 waitNote 를 false 로 주어 다른 작업을 기다리는 표시에서 뺀다.
 */
function dbWaitLine(text) {
  if (!text) return null;
  return h('div', { class: 'st-wait', role: 'status', 'aria-live': 'polite', 'data-db-wait': '' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), text);
}

function pgFormView(form, rerender, onAdded) {
  const send = async (test) => {
    form.busy = true;
    form.waiting = test ? t('접속을 시험하는 중입니다') : t('접속해서 저장소를 더하는 중입니다');
    form.error = '';
    form.note = '';
    rerender();
    try {
      const r = test
        ? await api('/api/storages/test', { method: 'POST', body: JSON.stringify({ dsn: form.dsn }), waitNote: false })
        : await api('/api/storages', { method: 'POST', body: JSON.stringify({ kind: 'postgres', name: form.name, dsn: form.dsn }), waitNote: false });
      if (r.ok === false) throw new Error(refusalText(r));
      if (test) form.note = storageTestText(r);
      else {
        form.dsn = '';
        form.note = t('저장소 "{name}" 을 더했습니다', { name: r.storage.name });
        await refreshStorages();
        onAdded?.(r.storage.name);
      }
    } catch (e) {
      form.error = e.message;
    }
    form.busy = false;
    form.waiting = '';
    rerender();
  };
  return h(
    'div',
    { class: 'st-box', 'data-pg-form': '' },
    h('label', { class: 'st-label' }, t('이름 '), h('input', { type: 'text', class: 'st-input', value: form.name, maxlength: '40', placeholder: t('예: 회사 데이터베이스'), on: { input: (ev) => (form.name = ev.target.value) } })),
    h(
      'label',
      { class: 'st-label' },
      t('접속 주소 '),
      h('input', { type: 'password', class: 'st-input', value: form.dsn, autocomplete: 'off', spellcheck: 'false', placeholder: t('postgresql:// 로 시작하는 글'), 'data-dsn': '', on: { input: (ev) => (form.dsn = ev.target.value) } }),
    ),
    h('p', { class: 'meta' }, t('접속 주소에는 비밀번호가 들어 있습니다. 이 칸에만 넣고 AI 와의 대화창에는 붙여 넣지 마세요. 넣은 뒤에는 다시 보이지 않습니다.')),
    dbWaitLine(form.waiting),
    form.error ? h('p', { class: 'warn-text' }, form.error) : null,
    form.note ? h('p', { class: 'meta' }, form.note) : null,
    h('div', { class: 'actions' }, button(t('접속 시험'), () => send(true), 'btn', { disabled: form.busy }), button(t('더하기'), () => send(false), 'btn primary', { disabled: form.busy })),
  );
}

// ---- MySQL 과 SQL Server 로그인(032 45.2절). 서버 주소, 포트, 사용자, 비밀번호로 로그인하면 그 로그인이 볼 수 있는 데이터베이스 목록이 나오고,
// 하나를 고르고 저장소 이름을 넣어 더한다. 비밀번호는 더하거나 칸을 닫을 때까지만 이 칸에 두고 다시 보이지 않는다.

const LOGIN_KINDS = { mysql: { title: 'MySQL', port: 3306 }, mssql: { title: 'SQL Server', port: 1433 } };

/** 로그인 칸의 상태. from 은 로그인 바꾸기에서 지금 로그인(StorageView 의 login, 비밀번호는 없다)이다. */
function newLoginForm(kind, from = null) {
  return {
    kind,
    host: from?.host ?? '',
    port: from ? String(from.port) : '',
    user: from?.user ?? '',
    password: '',
    encrypt: from?.encrypt ?? true,
    trust: from?.trustCertificate ?? false,
    list: null,
    database: from?.database ?? '',
    name: '',
    error: '',
    note: '',
    busy: false,
    waiting: '',
  };
}

/** 로그인 칸이 보내는 몸. 비밀번호는 이 요청에만 실린다. */
function loginBody(form) {
  return { kind: form.kind, host: form.host, port: form.port, user: form.user, password: form.password, encrypt: form.encrypt, trustCertificate: form.trust };
}

/** 데이터베이스 목록을 읽지 못한 까닭(코어의 reason). 화면은 이름을 직접 적는 칸을 함께 보인다. */
function databaseListNote(reason) {
  if (reason === 'login_rejected') return t('데이터베이스를 정하지 않은 로그인은 거절되었습니다. 비밀번호를 확인하세요. 데이터베이스에만 있는 사용자라면 아래에 데이터베이스 이름을 적으세요.');
  if (reason === 'not_permitted') return t('이 로그인은 데이터베이스 목록을 읽을 수 없습니다. 아래에 데이터베이스 이름을 적으세요.');
  return t('이 로그인이 쓸 수 있는 데이터베이스가 목록에 없습니다. 아래에 데이터베이스 이름을 적으세요.');
}

/**
 * 로그인 칸. storage 가 있으면 그 저장소의 [로그인 바꾸기] 이고(이름 칸이 없고, 비워 둔 비밀번호는 지금 것을 쓴다), 없으면 새 저장소를 더한다.
 * [로그인] 을 누르면 데이터베이스 목록을 읽고, 고른 데이터베이스로 [더하기] 나 [바꾸기] 를 보낸다. onDone(이름) 은 그 뒤에 부른다.
 */
function loginFormView(form, rerender, { storage = null, onDone } = {}) {
  const kind = LOGIN_KINDS[form.kind];
  const field = (label, input) => h('label', { class: 'st-label' }, label, input);
  const text = (key, attrs = {}) =>
    h('input', { type: 'text', class: 'st-input', value: form[key], spellcheck: 'false', autocomplete: 'off', on: { input: (ev) => (form[key] = ev.target.value) }, ...attrs });
  const check = (key, label, attrs = {}) =>
    h('label', { class: 'st-label' }, h('input', { type: 'checkbox', ...(form[key] ? { checked: true } : {}), on: { change: (ev) => { form[key] = ev.target.checked; rerender(); } }, ...attrs }), label);
  const login = async () => {
    form.busy = true;
    form.waiting = t('로그인하는 중입니다');
    form.error = '';
    form.note = '';
    form.list = null;
    rerender();
    try {
      const r = await api('/api/storages/databases', { method: 'POST', body: JSON.stringify({ ...loginBody(form), ...(storage ? { storage } : {}) }), waitNote: false });
      if (r.ok === false) throw new Error(refusalText(r));
      form.list = { databases: Array.isArray(r.databases) ? r.databases : [], listed: r.listed === true, reason: r.reason ?? null };
      if (form.list.listed && !form.list.databases.includes(form.database)) form.database = form.list.databases[0] ?? '';
    } catch (e) {
      form.error = e.message;
    }
    form.busy = false;
    form.waiting = '';
    rerender();
  };
  const send = async () => {
    form.busy = true;
    form.waiting = storage ? t('로그인을 바꾸는 중입니다') : t('접속해서 저장소를 더하는 중입니다');
    form.error = '';
    form.note = '';
    rerender();
    try {
      const body = { ...loginBody(form), database: form.database, ...(storage ? {} : { name: form.name }) };
      const r = await api(storage ? `/api/storages/${encodeURIComponent(storage)}/login` : '/api/storages', { method: 'POST', body: JSON.stringify(body), waitNote: false });
      if (r.ok === false) throw new Error(refusalText(r));
      // 더하거나 바꾼 뒤에는 비밀번호를 칸에서 지운다
      form.password = '';
      form.list = null;
      form.note = storage ? t('로그인을 바꿨습니다') : t('저장소 "{name}" 을 더했습니다', { name: r.storage.name });
      await refreshStorages();
      onDone?.(r.storage.name);
    } catch (e) {
      form.error = e.message;
    }
    form.busy = false;
    form.waiting = '';
    rerender();
  };
  const L = form.list;
  // 목록에서 고르거나(읽었을 때), 이름을 직접 적는다(읽지 못했을 때와 로그인 바꾸기에서 아직 목록을 읽지 않았을 때)
  const databaseField = L?.listed
    ? field(t('데이터베이스 '), h('select', { class: 'st-input', 'data-login-database': '', on: { change: (ev) => (form.database = ev.target.value) } }, ...L.databases.map((d) => h('option', { value: d, ...(d === form.database ? { selected: true } : {}) }, d))))
    : L || storage
      ? h('div', null, L ? h('p', { class: 'meta', 'data-login-unlisted': L.reason ?? '' }, databaseListNote(L.reason)) : null, field(t('데이터베이스 '), text('database', { 'data-login-database': '' })))
      : null;
  return h(
    'div',
    { class: 'st-box', 'data-login-form': form.kind },
    field(t('서버 주소 '), text('host', { placeholder: t('예: db.example.com'), 'data-login-host': '' })),
    field(t('포트 '), text('port', { inputmode: 'numeric', placeholder: String(kind.port), 'data-login-port': '' })),
    field(t('사용자 '), text('user', { 'data-login-user': '' })),
    field(
      t('비밀번호 '),
      h('input', { type: 'password', class: 'st-input', value: form.password, autocomplete: 'off', spellcheck: 'false', ...(storage ? { placeholder: t('비워 두면 지금 비밀번호') } : {}), 'data-login-password': '', on: { input: (ev) => (form.password = ev.target.value) } }),
    ),
    h('div', { class: 'st-row' }, check('encrypt', t('암호화 연결'), { 'data-login-encrypt': '' }), check('trust', t('서버 인증서를 확인하지 않음'), { 'data-login-trust': '' })),
    form.encrypt
      ? null
      : h(
          'p',
          { class: 'warn-text', 'data-login-plain': '' },
          form.kind === 'mysql'
            ? t('암호화하지 않으면 오가는 내용을 중간에서 가로챌 수 있습니다. MySQL 은 이때 서버의 공개 키를 받아 비밀번호를 보내므로, 같은 컴퓨터나 믿을 수 있는 사내 망에서만 끄세요.')
            : t('암호화하지 않으면 오가는 내용을 중간에서 가로챌 수 있습니다. 같은 컴퓨터나 믿을 수 있는 사내 망에서만 끄세요.'),
        ),
    form.trust ? h('p', { class: 'meta' }, t('자체 서명 인증서를 쓰는 사내 서버나 이 컴퓨터의 서버에서만 켭니다.')) : null,
    h('p', { class: 'meta' }, t('비밀번호는 이 칸에만 넣고 AI 와의 대화창에는 붙여 넣지 마세요. 넣은 뒤에는 다시 보이지 않습니다.')),
    h('div', { class: 'actions' }, button(t('로그인'), login, 'btn', { disabled: form.busy, 'data-login-go': '' })),
    databaseField,
    L && !storage ? field(t('이름 '), text('name', { maxlength: '40', placeholder: t('예: 회사 데이터베이스'), 'data-login-name': '' })) : null,
    dbWaitLine(form.waiting),
    form.error ? h('p', { class: 'warn-text', role: 'alert' }, form.error) : null,
    form.note ? h('p', { class: 'meta', role: 'status' }, form.note) : null,
    L || storage ? h('div', { class: 'actions' }, button(storage ? t('바꾸기') : t('더하기'), send, 'btn primary', { disabled: form.busy, 'data-login-add': '' })) : null,
  );
}

/** [+ 데이터베이스] 의 칸 상태. 종류마다 칸이 따로 있고, 칸을 닫으면 새로 만들어 넣은 비밀번호를 버린다. */
function newDatabaseForms() {
  return { kind: 'postgres', pg: newPgForm(), mysql: newLoginForm('mysql'), mssql: newLoginForm('mssql') };
}

/** 데이터베이스 더하기(032 45.2절 1번). 종류(PostgreSQL, MySQL, SQL Server)를 고른다. PostgreSQL 은 접속 주소, 나머지는 로그인이다. */
function databaseAddView(state, rerender, onAdded) {
  const kinds = [['postgres', 'PostgreSQL'], ['mysql', 'MySQL'], ['mssql', 'SQL Server']];
  return h(
    'div',
    { 'data-database-add': '' },
    h(
      'div',
      { class: 'st-row', role: 'group', 'aria-label': t('데이터베이스 종류') },
      ...kinds.map(([k, label]) => button(label, () => { state.kind = k; rerender(); }, k === state.kind ? 'btn primary' : 'btn', { 'aria-pressed': String(k === state.kind), 'data-database-kind': k })),
    ),
    state.kind === 'postgres' ? pgFormView(state.pg, rerender, () => undefined) : loginFormView(state[state.kind], rerender, { onDone: onAdded }),
  );
}

// ---- 저장 장소 알아보기(032 2.4절 11번). IT 를 모르는 사람도 고를 수 있게 쉬운 말로 적는다.

function storageHelpView(state, rerender) {
  const provider = state.provider ?? PROVIDERS[0].name;
  const prompt = askPrompt(provider);
  const promptBox = h('textarea', { class: 'st-prompt', readonly: true, rows: '5', 'aria-label': t('AI 에게 보낼 글'), 'data-prompt': '' }, prompt);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      promptBox.select();
      document.execCommand('copy');
    }
    state.copied = true;
    rerender();
  };
  const link = (p) => h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer' }, `${p.name} (${p.url})`);
  return h(
    'div',
    { class: 'st-help st-box', 'data-storage-help': '' },
    // 전체 설정의 저장소 위에 있던 설명 두 문단을 여기로 옮겼다(rawdev 2026-11-27 "이 화면 너무 글자가 많아")
    h('h3', null, t('저장소')),
    h(
      'ul',
      null,
      h('li', null, storageList.some((s) => s.isDefault && s.kind === 'postgres')
        ? t('작업물은 저장소마다 따로 있습니다. 새 작업은 기본 저장소에 만들고, 저장소가 둘 이상이면 새 작업의 이름 칸 옆에서 고릅니다.')
        : t('작업물은 저장소마다 따로 있습니다. 새 작업은 로컬 저장소에 만들고, 저장소가 둘 이상이면 새 작업의 이름 칸 옆에서 고릅니다.')),
      h('li', null, t('저장소 줄의 내보내기 버튼은 그 저장소의 작업물을 모두 파일 하나(.sqlite)로 받고, 가져오기 버튼은 그렇게 받은 파일의 작업물을 그 저장소에 더합니다. 다른 컴퓨터로 옮기거나 따로 보관할 때 씁니다.')),
    ),
    h('h3', null, t('이 컴퓨터의 폴더')),
    h(
      'ul',
      null,
      h('li', null, t('따로 설치하거나 가입할 것이 없습니다. 작업물은 고른 폴더의 파일 하나(aic.sqlite)에 저장됩니다.')),
      h('li', null, t('그 컴퓨터에서만 열립니다. 컴퓨터가 고장 나면 작업물을 잃을 수 있습니다.')),
      h('li', null, t('자동 백업은 없습니다. 작업 목록 아래의 [사본 저장] 이나 전체 설정의 [전체 내보내기] 로 사본을 직접 저장해 두세요. 작업 하나만 건네려면 작업 목록의 내보내기 버튼을 씁니다.')),
      h('li', null, t('두 컴퓨터에서 동시에 쓰면 한쪽에서 바뀐 것이 합쳐지지 않을 수 있습니다. 동시에 쓰지 마세요. 여러 컴퓨터에서 함께 쓰려면 인터넷 데이터베이스를 쓰세요.')),
      h('li', null, t('구글 드라이브, OneDrive, Dropbox 처럼 파일을 자동으로 올리고 내리는 폴더 안을 고르면 경고합니다. 이런 프로그램이 쓰고 있는 파일을 따로따로 옮겨 파일이 깨질 수 있기 때문입니다. AIC 는 위치가 알려진 동기화 폴더만 알아보므로 알아보지 못하는 경우도 있습니다.')),
      h('li', null, h('strong', null, t('처음 쓰는 분께 권하는 선택입니다.'))),
    ),
    h('h3', null, t('인터넷 데이터베이스(클라우드 DB)')),
    h(
      'ul',
      null,
      h('li', null, t('인터넷의 저장 서비스에 작업물을 둡니다. 클라우드 DB 라고도 부르고, AIC 가 쓰는 종류의 이름은 PostgreSQL 입니다.')),
      h('li', null, t('여러 컴퓨터에서 같은 작업물을 열 수 있고, 컴퓨터가 고장 나도 작업물이 남습니다.')),
      h('li', null, t('대신 업체에 회원가입해야 하고, 쓰는 양에 따라 돈을 내야 할 수 있으며, 인터넷이 끊기면 열리지 않습니다.')),
      h('li', null, t('업체에서 받는 접속 주소(postgresql:// 로 시작하는 글)에는 비밀번호가 들어 있습니다. 남에게 보여 주지 말고, AI 와의 대화창에도 붙여 넣지 마세요. AIC 의 접속 주소 칸에만 넣으세요.')),
    ),
    h('h3', null, t('회사나 내가 이미 쓰는 MySQL, SQL Server 데이터베이스')),
    h(
      'ul',
      null,
      h('li', null, t('회사의 데이터베이스 서버나 이 컴퓨터에 설치한 MySQL, SQL Server 에 작업물을 둡니다. 그 서버에 닿는 여러 컴퓨터에서 같은 작업물을 열 수 있습니다.')),
      h('li', null, t('관리자에게 서버 주소, 포트, 사용자, 비밀번호, 그리고 AIC 가 표를 만들 수 있는 데이터베이스를 받으세요. 데이터베이스 더하기 버튼에서 종류를 고르고 로그인하면 그 데이터베이스를 목록에서 고릅니다.')),
      h('li', null, t('MySQL 은 8.0.19 이상, SQL Server 는 2019 이상이나 Azure SQL Database 를 씁니다. SQL Server 는 사용자와 비밀번호로 하는 로그인만 되고 Azure 계정 로그인은 되지 않습니다.')),
      h('li', null, t('비밀번호는 이 컴퓨터의 비밀 파일에만 두고 화면에 다시 보이지 않습니다. AI 와의 대화창에는 붙여 넣지 마세요.')),
    ),
    h('h3', null, t('업체')),
    h('ul', null, ...PROVIDERS.map((p) => h('li', null, link(p)))),
    h('p', null, t('두 곳 모두 무료로 시작할 수 있는 요금제가 있습니다. 하지만 요금과 무료 범위는 업체가 바꿀 수 있으니 가입할 때 홈페이지에서 확인하세요. 이 밖에도 PostgreSQL 을 주는 업체가 있습니다.')),
    h('h3', null, t('AI 에게 묻기')),
    h(
      'p',
      null,
      t('자세한 것은 AI 에게 물어보세요. 아래 글을 복사해 AI 에게 보내면 됩니다. 업체 '),
      h(
        'select',
        { 'aria-label': t('업체 고르기'), 'data-provider': '', on: { change: (ev) => { state.provider = ev.target.value; state.copied = false; rerender(); } } },
        ...PROVIDERS.map((p) => h('option', { value: p.name, ...(p.name === provider ? { selected: true } : {}) }, p.name)),
      ),
    ),
    promptBox,
    h('div', { class: 'actions' }, button(state.copied ? t('복사했습니다') : t('복사'), copy, 'btn', { 'data-copy-prompt': '' })),
  );
}

// ---- 선택창. AI 의 create_document 가 연 시작할 작업을 사람이 고른다(032 35.2절 6번). 종류, 이름, 저장소(둘 이상일 때만)와 확인, 취소만
// 보인다. 폴더 더하기, PostgreSQL, 저장 장소 알아보기, 전체 가져오기는 전체 설정에 있다. 사람이 + 로 여는 새 작업은 이 창을 쓰지 않는다.

async function openChooser(start) {
  chooser = {
    id: start.id,
    start,
    storage: (storageList.find((s) => s.isDefault) ?? storageList[0])?.name ?? DEFAULT_STORAGE_NAMES[0],
    title: start.title ?? '',
    plugin: start.plugin ?? (startState.plugins.length === 1 ? startState.plugins[0].package : ''),
    docs: [],
    docsFor: null,
    picked: null,
    busy: false,
    error: '',
  };
  startDialog.hidden = false;
  await refreshStorages();
  await loadChooserDocs();
}

function closeChooser() {
  chooser = null;
  startDialog.hidden = true;
}

async function loadChooserDocs() {
  if (!chooser) return;
  const name = chooser.storage;
  const s = storageList.find((x) => x.name === name);
  if (!s || !s.open) {
    chooser.docs = [];
    chooser.docsFor = name;
    renderChooser();
    return;
  }
  try {
    const r = await api(`/api/storages/${encodeURIComponent(name)}/documents`);
    if (r.ok === false) throw new Error(refusalText(r));
    if (chooser && chooser.storage === name) {
      chooser.docs = r.documents;
      chooser.docsFor = name;
    }
  } catch (e) {
    if (chooser) chooser.error = e.message;
  }
  renderChooser();
}

/** 이름 칸의 이름과 같은 작업(앞뒤 공백은 보지 않는다). */
const sameTitle = () => (chooser ? chooser.docs.filter((d) => d.title.trim() === chooser.title.trim()) : []);

async function submitChooser() {
  const c = chooser;
  if (!c || c.busy) return;
  const same = sameTitle();
  if (same.length > 1 && !c.picked) {
    c.error = t('같은 이름의 작업이 여럿입니다. 이어서 할 작업을 하나 고르세요.');
    renderChooser();
    return;
  }
  c.busy = true;
  c.error = '';
  renderChooser();
  try {
    const body = { storage: c.storage, title: c.title, ...(same.length > 1 && c.picked ? { document: c.picked } : {}), ...(c.plugin && !c.start.plugin ? { plugin: c.plugin } : {}) };
    const r = await api(`/api/starts/${encodeURIComponent(c.id)}/choose`, { method: 'POST', body: JSON.stringify(body) });
    if (r.ok === false) {
      if (r.reason === 'duplicate_title') {
        c.docs = c.docs.length ? c.docs : r.details.documents;
        // 시작 선택창의 같은 이름은 그 이름의 작업이 여럿이라 하나를 골라야 한다는 뜻이다
        throw new Error(t('같은 이름의 작업이 여럿입니다. 이어서 할 작업을 하나 고르세요.'));
      }
      throw new Error(refusalText(r));
    }
    closeChooser();
    closeHomeDialog(false);
    await openDocument(r.start.document);
    refreshDocuments().catch(() => undefined);
    noteAfterOpen(r.start.status === 'resumed' ? t('이어서 합니다: {documentTitle}', { documentTitle: r.start.documentTitle }) : t('새로 만들었습니다: {documentTitle}', { documentTitle: r.start.documentTitle }));
  } catch (e) {
    if (chooser) {
      chooser.busy = false;
      chooser.error = e.message;
      renderChooser();
    }
  }
}

async function cancelChooser() {
  const c = chooser;
  if (!c || c.busy) return;
  try {
    await api(`/api/starts/${encodeURIComponent(c.id)}/cancel`, { method: 'POST', body: '{}' });
  } catch {
    // 이미 닫혔으면 그대로 내린다
  }
  closeChooser();
}

/** 같은 이름의 작업이 둘 이상일 때 이어서 할 작업을 고르는 라디오. 하나 이하면 숨긴다. */
function fillChooserDuplicates(box, same) {
  const c = chooser;
  box.replaceChildren(
    h('p', null, t('같은 이름의 작업이 여럿 있습니다. 이어서 할 작업을 고릅니다.')),
    ...same.map((d) =>
      h(
        'label',
        { class: 'st-choice' },
        h('input', { type: 'radio', name: 'start-dup', value: d.id, ...(c.picked === d.id ? { checked: true } : {}), on: { change: () => (c.picked = d.id) } }),
        t(' {title} ({id}), 마지막 변경 {changedAt}', { title: d.title, id: d.id, changedAt: whenText(d.changedAt) }),
      ),
    ),
  );
  box.hidden = same.length < 2;
}

/** 이름이 바뀌면 이어서 하는지의 알림, 같은 이름의 작업 고르기, 종류 줄만 다시 그린다. 칸을 다시 그리면 치던 글자가 끊긴다. */
function syncChooserSame() {
  const same = sameTitle();
  startBody.querySelector('[data-start-resume]')?.toggleAttribute('hidden', same.length !== 1);
  const box = startBody.querySelector('[data-duplicates]');
  if (box) fillChooserDuplicates(box, same);
  startBody.querySelector('[data-plugin-row]')?.toggleAttribute('hidden', same.length > 0);
}

function renderChooser() {
  const c = chooser;
  if (!c) return;
  const same = sameTitle();
  const fromAi = c.start.openedByKind === 'ai';
  // 종류는 처음 화면과 같은 차례(자주 쓰는 것이 앞)와 아이콘으로 보인다. 처음 화면을 아직 읽지 않았으면 시작할 작업의 목록을 쓴다
  const kinds = homeData?.plugins?.length ? homeData.plugins : startState.plugins;
  const kindOfStart = (pkg) => kinds.find((p) => p.package === pkg) ?? startState.plugins.find((p) => p.package === pkg) ?? { package: pkg, title: pkg, icon: null };
  const fixed = c.start.plugin ?? (startState.plugins.length === 1 ? startState.plugins[0].package : null);
  const hideKind = same.length > 0 ? { hidden: true } : {};
  let kindRow = null;
  if (fixed) {
    const p = kindOfStart(fixed);
    kindRow = h('div', { class: 'st-kind', 'data-plugin-row': '', 'data-start-kind': fixed, title: `${p.title} (${fixed})`, ...hideKind }, h('span', { class: 'meta' }, t('종류')), kindIcon(p), h('span', null, p.title));
  } else if (startState.plugins.length > 1) {
    kindRow = h(
      'label',
      { class: 'st-label', 'data-plugin-row': '', ...hideKind },
      t('종류 '),
      h(
        'select',
        { 'aria-label': t('종류 고르기'), 'data-start-plugin': '', on: { change: (ev) => (c.plugin = ev.target.value) } },
        h('option', { value: '' }, t('고르세요')),
        ...kinds.map((p) => h('option', { value: p.package, ...(c.plugin === p.package ? { selected: true } : {}) }, p.title)),
      ),
    );
  }
  const titleInput = h('input', {
    type: 'text',
    class: 'st-input',
    value: c.title,
    maxlength: '200',
    'aria-label': t('작업 이름'),
    'data-start-title': '',
    'data-home-field': 'start-title',
    on: {
      input: (ev) => {
        c.title = ev.target.value;
        c.picked = null;
        syncChooserSame();
      },
      keydown: (ev) => {
        if (ev.key === 'Enter') submitChooser();
      },
    },
  });
  // 저장소는 둘 이상 열려 있을 때만 고른다. 폴더 더하기와 PostgreSQL 은 전체 설정에 있다
  const stores = storageList.filter((s) => s.open);
  const storageRow =
    stores.length > 1
      ? h(
          'label',
          { class: 'st-label' },
          t('저장소 '),
          h(
            'select',
            {
              'aria-label': t('저장소 고르기'),
              'data-start-storage': '',
              on: {
                change: (ev) => {
                  c.storage = ev.target.value;
                  c.picked = null;
                  c.docs = [];
                  loadChooserDocs();
                },
              },
            },
            ...stores.map((s) => h('option', { value: s.name, ...(c.storage === s.name ? { selected: true } : {}) }, storageLabel(s))),
          ),
        )
      : null;
  const duplicates = h('div', { class: 'st-box', 'data-duplicates': '' });
  fillChooserDuplicates(duplicates, same);
  // replaceChildren 은 null 을 글로 넣으므로 h 로 감싸 빈 칸을 뺀다. 저장소 목록을 다시 읽어 다시 그려도 치던 이름 칸의 초점은 그대로 둔다
  keepFocus(startBody, () =>
    startBody.replaceChildren(h('div', null,
      h('p', null, fromAi ? t('AI 가 새 작업을 만들려고 합니다.') : t('새 작업을 만들려고 합니다.')),
      kindRow,
      h('label', { class: 'st-label' }, t('이름 '), titleInput),
      storageRow,
      h('p', { class: 'meta', 'data-start-resume': '', ...(same.length === 1 ? {} : { hidden: true }) }, t('같은 이름의 작업이 있어 이어서 합니다.')),
      duplicates,
      c.error ? h('p', { class: 'warn-text', role: 'alert' }, c.error) : null,
      h(
        'div',
        { class: 'actions' },
        button(t('확인'), submitChooser, 'btn primary', { disabled: c.busy, 'data-start-go': '' }),
        button(t('취소'), cancelChooser, 'btn', { disabled: c.busy, 'data-start-cancel': '' }),
      ),
    )),
  );
}

// ---- 전체 설정의 저장소 화면(032 2.4절 7번, 9번)

async function openSettings() {
  settings = { mode: null, folder: newFolderPick(), db: newDatabaseForms(), help: { provider: PROVIDERS[0].name, copied: false }, row: {}, error: '' };
  settingsDialog.hidden = false;
  people = null;
  // 참여자 칸은 이 컴퓨터의 화면에만 있다. 원격 화면은 묻지 않는다(코어도 local_only 로 거절한다)
  if (localScreen()) refreshParticipants().catch(() => undefined);
  await refreshStorages();
  renderSettings();
}

function closeSettings() {
  settings = null;
  // 낸 키는 창을 닫으면 버린다. 다시 보이지 않는다
  people = null;
  settingsDialog.hidden = true;
}

// ---- 전체 설정의 참여자(032 47절 4번, rawdev 2026-12-06). 이 컴퓨터의 사람이 다른 컴퓨터의 사람과 AI 를 더하고 키를 낸다. 코어가 이 컴퓨터의
// 사람 키로 이 컴퓨터에서 연 화면에만 답하므로, 원격 사람의 화면과 옛 코어에서는 이 칸이 없다. 키는 낼 때 한 번만 보이고 창을 닫으면 버린다.

let people = null; // { list, adding: null | 'human' | 'ai', name, issued: null | { id, name, key }, busy, error }. 전체 설정이 열려 있고 코어가 답할 때만 있다

async function refreshParticipants() {
  let list;
  try {
    const r = await api('/api/participants');
    if (r.ok === false) throw new Error(refusalText(r));
    list = r.participants;
  } catch {
    people = null;
    if (settings) renderSettings();
    return;
  }
  if (!settings) return;
  people = { adding: null, name: '', issued: null, busy: false, error: '', ...(people ?? {}), list };
  renderSettings();
}

/** 참여자 일 하나. 하는 동안 버튼을 막고, 끝나면 목록을 다시 읽는다. 거절은 그 칸에 보인다. */
async function participantAction(run) {
  if (!people || people.busy) return;
  people.busy = true;
  people.error = '';
  renderSettings();
  try {
    await run();
  } catch (e) {
    if (people) people.error = e.message;
  } finally {
    if (people) people.busy = false;
  }
  await refreshParticipants();
  // 원격 참여자를 더하거나 빼면 지금 작업의 [참여자] 버튼도 다시 정한다(cursor.md 13절 10번)
  refreshWorkPeople();
}

/** 코어가 거절한 까닭. 이름은 화면이 먼저 보므로 나머지는 코어의 글이다. */
function participantRefusal(r) {
  return r.summary ?? r.error ?? t('하지 못했습니다');
}

function addParticipant() {
  const name = (people?.name ?? '').trim();
  if (!name || [...name].length > 40) {
    people.error = t('이름을 1자에서 40자까지 적으세요');
    renderSettings();
    return;
  }
  return participantAction(async () => {
    const r = await api('/api/participants', { method: 'POST', body: JSON.stringify({ kind: people.adding, name }) });
    if (r.ok === false) throw new Error(participantRefusal(r));
    people.issued = { id: r.participant.id, name: r.participant.name, key: r.key };
    people.adding = null;
    people.name = '';
  });
}

async function newParticipantKey(p) {
  const yes = await confirmDialog(t('새 접속 구분자: {name}', { name: p.name }), [t('옛 접속 구분자는 곧바로 쓰지 못하고, 옛 접속 구분자로 연 화면과 연결은 닫힙니다'), t('새 접속 구분자는 지금 한 번만 보입니다')], { ok: t('새 접속 구분자'), danger: false });
  if (!yes) return;
  await participantAction(async () => {
    const r = await api(`/api/participants/${encodeURIComponent(p.id)}/key`, { method: 'POST', body: '{}' });
    if (r.ok === false) throw new Error(participantRefusal(r));
    people.issued = { id: p.id, name: p.name, key: r.key };
  });
}

async function removeParticipant(p) {
  const yes = await confirmDialog(t('빼기: {name}', { name: p.name }), [t('접속 구분자를 모두 거두고, 열린 화면과 연결을 닫습니다'), t('그 참여자가 쥔 커서는 화면이 닫히고 15초 뒤에 빈 상태가 됩니다'), t('그 참여자가 남긴 기록은 그대로 둡니다')], { ok: t('빼기') });
  if (!yes) return;
  await participantAction(async () => {
    const r = await api(`/api/participants/${encodeURIComponent(p.id)}/remove`, { method: 'POST', body: '{}' });
    if (r.ok === false) throw new Error(participantRefusal(r));
    if (people.issued?.id === p.id) people.issued = null;
  });
}

/** 전체 설정의 참여자 칸. 참여자마다 이름, 종류, [새 키] [빼기] 이고, 아래에 [사람 더하기] [AI 더하기] 와 방금 낸 키가 있다. */
function participantsView() {
  if (!people) return null;
  const kindText = (k) => (k === 'ai' ? 'AI' : t('사람'));
  const stateText = (p) => (p.local ? t('{kind}, 이 컴퓨터', { kind: kindText(p.kind) }) : p.active ? kindText(p.kind) : t('{kind}, 뺌', { kind: kindText(p.kind) }));
  // 원격 참여자가 들어올 수 있는 작업 수(cursor.md 13절 10번). 작업마다 그 작업 위의 [참여자] 에서 켠다. 옛 코어는 works 를 싣지 않는다
  const worksText = (p) => (!p.local && p.active && typeof p.works === 'number' ? `, ${p.works === 1 ? t('작업 1개') : t('작업 {count}개', { count: p.works })}` : '');
  const rows = people.list.map((p) =>
    h(
      'div',
      { class: 'st-head', 'data-participant': p.id },
      h('strong', null, p.name),
      h('span', { class: 'meta', 'data-participant-works': typeof p.works === 'number' ? String(p.works) : null }, `${p.id}, ${stateText(p)}${worksText(p)}`),
      p.local
        ? null
        : h(
            'span',
            { class: 'st-tools' },
            button(t('새 접속 구분자'), () => newParticipantKey(p), 'btn', { disabled: people.busy, 'data-participant-key': p.id }),
            p.active ? button(t('빼기'), () => removeParticipant(p), 'btn danger', { disabled: people.busy, 'data-participant-remove': p.id }) : null,
          ),
    ),
  );
  const adding = people.adding
    ? h(
        'div',
        { class: 'st-box', 'data-participant-add': people.adding },
        h(
          'label',
          { class: 'st-label' },
          people.adding === 'ai' ? t('AI 의 이름') : t('사람의 이름'),
          h('input', { type: 'text', class: 'st-input', maxlength: '40', value: people.name, autocomplete: 'off', 'data-participant-name': '', on: { input: (ev) => (people.name = ev.target.value) } }),
        ),
        h('div', { class: 'actions' }, button(t('더하기'), () => addParticipant(), 'btn primary', { disabled: people.busy }), button(t('취소'), () => { people.adding = null; people.name = ''; people.error = ''; renderSettings(); }, 'btn')),
      )
    : null;
  const issued = people.issued
    ? h(
        'div',
        { class: 'st-warn', 'data-participant-issued': people.issued.id },
        h('p', null, t('{name} 의 접속 구분자입니다. 지금 한 번만 보입니다. 상대에게 안전하게 건네세요. 상대는 이 접속 구분자로 이 코어의 화면을 열거나 AI 를 붙입니다.', { name: people.issued.name })),
        h('input', { type: 'text', class: 'st-input participant-key', readonly: true, value: people.issued.key, 'aria-label': t('참여자의 접속 구분자'), 'data-participant-secret': '', on: { focus: (ev) => ev.target.select() } }),
        h('div', { class: 'actions' }, button(t('닫기'), () => { people.issued = null; renderSettings(); }, 'btn')),
      )
    : null;
  return h(
    'div',
    { 'data-participants': '' },
    h('h2', null, t('참여자')),
    h('p', { class: 'meta' }, t('다른 컴퓨터의 사람과 AI 를 더하고 접속 구분자를 냅니다. 사람이 고치는 동안 커서를 쥐고, 다른 쪽은 요청을 보냅니다.')),
    ...rows,
    issued,
    adding,
    people.adding
      ? null
      : h(
          'div',
          { class: 'st-row' },
          button([lineIcon('plus'), t('사람')], () => { people.adding = 'human'; people.error = ''; renderSettings(); }, 'btn st-add', { title: t('사람 더하기'), 'aria-label': t('사람 더하기'), disabled: people.busy, 'data-participant-new': 'human' }),
          button([lineIcon('plus'), 'AI'], () => { people.adding = 'ai'; people.error = ''; renderSettings(); }, 'btn st-add', { title: t('AI 더하기'), 'aria-label': t('AI 더하기'), disabled: people.busy, 'data-participant-new': 'ai' }),
        ),
    people.error ? h('div', { class: 'warn-text', role: 'alert' }, people.error) : null,
  );
}

// ---- 작업의 참여자(cursor.md 13절 10번, rawdev 2026-12-17). 원격 참여자는 작업마다 켠 작업에만 들어온다. 작업을 열면 위쪽 줄에 [참여자] 버튼이
// 있고, 누르면 빼지 않은 원격 참여자마다 이 작업에 들어올지를 켜고 끈다. 이 컴퓨터의 사람(human-1)이 이 컴퓨터에서 연 화면에만 있고, 원격 참여자가
// 하나도 없으면 숨는다. 코어가 이 컴퓨터의 사람에게만 답하므로 원격 사람의 화면과 옛 코어에서는 버튼이 없다.
const workPeopleBtn = document.getElementById('workPeopleOpen');
let workPeople = null; // { doc, owner, list: [{ id, kind, name, allowed }] }. GET .../participants 의 답이다. owner 는 목록을 가진 작업(보관 작업이면 원래 작업)
let workPeopleSeq = 0;

/** 지금 작업의 참여자 목록을 다시 읽어 버튼을 보이거나 숨긴다. 작업이 없거나 원격 화면이면 읽지 않는다. */
async function refreshWorkPeople() {
  const mine = ++workPeopleSeq;
  const doc = documentId;
  if (!doc || !localScreen()) {
    workPeople = null;
    workPeopleBtn.hidden = true;
    return;
  }
  const r = await api(`/api/documents/${encodeURIComponent(doc)}/participants`, { waitNote: false }).catch(() => null);
  if (mine !== workPeopleSeq || doc !== documentId) return;
  workPeople = r?.ok ? { doc, owner: r.owner, list: r.participants } : null;
  workPeopleBtn.hidden = !workPeople || workPeople.list.length === 0;
}
workPeopleBtn.addEventListener('click', () => (documentId ? openWorkPeople() : undefined));

/** [참여자] 창. 원격 참여자마다 켜고 끄는 칸이고, 바꾸면 곧바로 코어에 보낸다. 거절되면 칸을 되돌리고 까닭을 보인다. */
async function openWorkPeople() {
  await refreshWorkPeople();
  if (!workPeople || workPeople.list.length === 0) return;
  const doc = workPeople.doc;
  const note = h('p', { class: 'warn-text', role: 'alert', hidden: true });
  const rows = workPeople.list.map((p) => {
    const box = h('input', { type: 'checkbox', 'data-work-participant': p.id, ...(p.allowed ? { checked: true } : {}) });
    box.addEventListener('change', async () => {
      const want = box.checked;
      box.disabled = true;
      note.hidden = true;
      try {
        const r = await api(`/api/documents/${encodeURIComponent(doc)}/participants`, { method: 'POST', body: JSON.stringify({ participant: p.id, allowed: want }) });
        if (r.ok === false) throw new Error(refusalText(r) ?? t('하지 못했습니다'));
        p.allowed = want;
      } catch (e) {
        box.checked = !want;
        note.textContent = e.message;
        note.hidden = false;
      } finally {
        box.disabled = false;
      }
    });
    return h('label', { class: 'work-person' }, box, h('strong', null, p.name), h('span', { class: 'meta' }, `${p.id}, ${p.kind === 'ai' ? 'AI' : t('사람')}`));
  });
  const lines = [t('켠 참여자만 이 작업에 들어옵니다. 끄면 그 참여자가 이 작업에 연 화면과 AI 연결이 곧바로 닫힙니다')];
  if (workPeople.owner !== doc) lines.push(t('보관 작업은 원래 작업의 참여자를 따릅니다'));
  await confirmDialog(t('이 작업의 참여자'), lines, { extra: h('div', { class: 'work-people', 'data-work-people': doc }, ...rows, note), ok: t('닫기'), noCancel: true, danger: false });
}

/** 저장소 줄의 일마다 기다리는 동안 보이는 글. */
const STORAGE_ACTION_WAIT = {
  test: () => t('접속을 시험하는 중입니다'),
  dsn: () => t('접속 주소를 바꾸는 중입니다'),
  reopen: () => t('다시 여는 중입니다'),
  remove: () => t('목록에서 빼는 중입니다'),
};

/** 저장소 하나의 일(접속 시험, 접속 주소 바꾸기, 다시 열기, 목록에서 빼기). 결과 글은 그 줄에 보인다. */
async function storageAction(s, action, extra = {}) {
  const row = (settings.row[s.name] ??= {});
  row.busy = true;
  row.waiting = STORAGE_ACTION_WAIT[action]?.() ?? '';
  row.note = '';
  row.error = '';
  renderSettings();
  try {
    const path = action === 'test' ? '/api/storages/test' : `/api/storages/${encodeURIComponent(s.name)}/${action}`;
    const r = await api(path, { method: 'POST', body: JSON.stringify(action === 'test' ? { name: s.name } : extra), waitNote: false });
    if (r.ok === false) {
      if (r.reason === 'has_documents') {
        row.confirmRemove = r.details.documents;
        return;
      }
      throw new Error(refusalText(r));
    }
    if (action === 'test') row.note = storageTestText(r);
    if (action === 'dsn') {
      row.note = t('접속 주소를 바꿨습니다');
      row.dsn = '';
      row.changing = false;
    }
    if (action === 'reopen') row.note = t('다시 열었습니다');
    if (action === 'remove') delete settings.row[s.name];
    await refreshStorages();
    refreshDocuments().catch(() => undefined);
  } catch (e) {
    row.error = e.message;
  } finally {
    if (settings) {
      const r2 = settings.row[s.name];
      if (r2) {
        r2.busy = false;
        r2.waiting = '';
      }
      renderSettings();
    }
  }
}

// ---- 저장소 전체 내보내기와 가져오기(032 2.3절 6번). 사람 키로만 된다. 파일은 보통의 AIC SQLite DB 하나다.

/** content-disposition 의 파일 이름. */
function downloadName(header) {
  const m = /filename\*=UTF-8''([^;]+)/i.exec(header ?? '');
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

/** 사람이 저장할 곳을 고르는 창. 고를 수 없는 브라우저면 null, 사람이 취소하면 'cancel'. accept 는 고르는 창의 파일 종류다. */
async function pickSaveFile(suggestedName, description = t('AIC 저장소 파일'), accept = { 'application/vnd.sqlite3': ['.sqlite'] }) {
  if (typeof window.showSaveFilePicker !== 'function') return null;
  try {
    return await window.showSaveFilePicker({
      suggestedName,
      types: [{ description, accept }],
    });
  } catch (e) {
    if (e?.name === 'AbortError') return 'cancel';
    // 창을 열 수 없는 곳(다른 창 안에 든 화면 등)이면 브라우저의 내려받기로 저장한다
    return null;
  }
}

/**
 * 저장소 파일에 넣지 않은 큰 파일 원본의 수(x-aic-large-originals)와 작업 폴더의 파일 수(x-aic-folder-left, work-folder.md 10절 3번). 없으면 빈
 * 글이다. 원본은 저장소 폴더의 large-files 에, 폴더의 파일은 작업 폴더에 그대로 있다.
 */
function largeOriginalsNote(res) {
  const count = Number(res.headers.get('x-aic-large-originals') ?? '0') || 0;
  const folder = Number(res.headers.get('x-aic-folder-left') ?? '0') || 0;
  const large = count
    ? t(' 큰 파일의 원본 {count}개({size})는 이 파일에 넣지 않았습니다. 원본은 저장소에 그대로 있고, 작업 하나를 내보낼 때 원본 넣기를 고르면 담깁니다.', {
        count,
        size: sizeText(Number(res.headers.get('x-aic-large-originals-bytes') ?? '0') || 0),
      })
    : '';
  return large + (folder ? t(' 작업 폴더의 파일 {count}개는 이 파일에 들지 않습니다. 파일은 작업 폴더에 그대로 있고, 작업 하나를 내보낼 때 작업 폴더의 파일 넣기를 고르면 담깁니다.', { count: folder }) : '');
}

/**
 * 그 저장소의 작업물을 모두 파일 하나로 받는다. 코어가 파일을 만들고 확인한 뒤 보낸다.
 * 저장할 곳은 누른 직후에 먼저 묻는다(rawdev 2026-11-18). 브라우저는 누른 직후에만 그 창을 열게 하는데, 파일을 만드는 데
 * 몇십 초가 걸리기 때문이다. 그 창이 없는 브라우저(Firefox, Safari)는 브라우저의 내려받기 폴더로 저장한다.
 */
async function exportAll(s, row, rerender) {
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const target = await pickSaveFile(`aic-${s.name}-${day}.sqlite`);
  if (target === 'cancel') return;
  row.busy = true;
  row.exporting = true;
  row.error = '';
  row.note = t('내보낼 파일을 만드는 중입니다. 작업물이 많으면 1분쯤 걸립니다.');
  rerender();
  try {
    const res = await fetch(`/api/storages/${encodeURIComponent(s.name)}/export`, { headers: { authorization: `Bearer ${key}` } });
    // 거절은 JSON 으로 온다
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('sqlite')) {
      const out = await res.json().catch(() => null);
      throw new Error(coreFailText(out, res));
    }
    const name = downloadName(res.headers.get('content-disposition')) ?? `aic-${s.name}.sqlite`;
    const works = res.headers.get('x-aic-works') ?? '?';
    const blob = await res.blob();
    let where;
    if (target) {
      const w = await target.createWritable();
      await w.write(blob);
      await w.close();
      where = t('고른 곳에 {name} 로 저장했습니다', { name: target.name });
    } else {
      saveBlob(blob, name);
      where = t('브라우저의 내려받기 폴더에 {name} 로 저장했습니다', { name });
    }
    row.note = t('내보냈습니다. {where}. 작업물 {works}개가 들어 있습니다. 다른 저장소나 다른 컴퓨터에서 [전체 가져오기] 로 넣을 수 있습니다.', { where, works }) + largeOriginalsNote(res);
  } catch (e) {
    row.note = '';
    row.error = t('내보내지 못했습니다: {message}', { message: e.message });
  } finally {
    row.busy = false;
    row.exporting = false;
    rerender();
  }
}

function newImportState(storage = null) {
  return { storage, file: null, plan: null, result: null, busy: '', error: '', handoff: null };
}

// ---- 다른 컴퓨터에서 이어 하기 묶음(draft_work_handoff.md 6절) ----

/** 고른 파일이 다른 컴퓨터에서 이어 하기 묶음인가. zip 의 머리와 끝만 읽는다(목록 handoff.json 이 중앙 디렉터리의 마지막 항목이다). 큰 파일을 메모리에 올리지 않는다. */
async function isHandoffFile(file) {
  if (!file || file.size < 22) return false;
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (head[0] !== 0x50 || head[1] !== 0x4b || head[2] !== 0x03 || head[3] !== 0x04) return false;
  const tail = new Uint8Array(await file.slice(Math.max(0, file.size - 70_000)).arrayBuffer());
  const name = new TextEncoder().encode('handoff.json');
  for (let i = tail.length - name.length; i >= 0; i -= 1) {
    let same = true;
    for (let j = 0; j < name.length && same; j += 1) same = tail[i + j] === name[j];
    if (same) return true;
  }
  return false;
}

/** 이어 하기 묶음의 요청. 거절이면 까닭의 글로 던진다(까닭은 e.reason 에 둔다). */
async function handoffCall(path, body) {
  const res = await fetch(path, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => null);
  if (!res.ok || !out || out.ok === false) throw Object.assign(new Error(coreFailText(out, res)), { reason: out?.reason });
  return out;
}

/**
 * 묶음을 코어에 올린 뒤 확인 단계를 받는다. 파일은 브라우저가 디스크에서 흘려 보내고, 코어는 data 폴더 안에 흘려 쓴다. 목록이 이 묶음이 아니라고 하면
 * (not_handoff) 보통의 가져오기로 돌아간다.
 */
async function startHandoff(state, rerender) {
  state.handoff = { token: null, plan: null, folder: '', password: '', result: null };
  state.busy = t('묶음을 코어에 올리는 중입니다. 파일이 크면 시간이 걸립니다.');
  state.error = '';
  rerender();
  try {
    const res = await fetch('/api/handoff/upload', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/octet-stream' }, body: state.file });
    const out = await res.json().catch(() => null);
    if (!res.ok || !out || out.ok === false) throw new Error(coreFailText(out, res));
    state.handoff.token = out.token;
    state.busy = t('묶음을 살펴보는 중입니다.');
    rerender();
    const checked = await handoffCall('/api/handoff/check', { token: out.token });
    state.handoff.plan = checked.plan;
    state.handoff.folder = checked.plan.folder.path;
  } catch (e) {
    const token = state.handoff?.token;
    state.handoff = null;
    if (e.reason === 'not_handoff') {
      if (token) handoffCall('/api/handoff/cancel', { token }).catch(() => undefined);
      state.busy = '';
      return runImport(state, true, rerender);
    }
    if (token) handoffCall('/api/handoff/cancel', { token }).catch(() => undefined);
    state.error = t('이 묶음은 가져올 수 없습니다: {message}', { message: e.message });
  } finally {
    state.busy = '';
    rerender();
  }
}

/** 고른 폴더나 넣은 비밀번호로 확인 단계를 다시 받는다. 아무것도 바꾸지 않는다. */
async function recheckHandoff(state, rerender) {
  const ho = state.handoff;
  state.busy = ho.password ? t('비밀번호로 데이터베이스를 열어 보는 중입니다.') : t('묶음을 살펴보는 중입니다.');
  state.error = '';
  rerender();
  try {
    const checked = await handoffCall('/api/handoff/check', { token: ho.token, folder: ho.folder, ...(ho.password ? { password: ho.password } : {}) });
    ho.plan = checked.plan;
  } catch (e) {
    state.error = e.message;
  } finally {
    state.busy = '';
    rerender();
  }
}

/** 가져온다. 성공하면 그 작업을 연다(done). 실패하면 올린 묶음을 두어 다시 할 수 있다. */
async function runHandoff(state, rerender, done) {
  const ho = state.handoff;
  state.busy = t('가져오는 중입니다. 파일이 많으면 시간이 걸립니다.');
  state.error = '';
  rerender();
  try {
    const out = await handoffCall('/api/handoff/import', { token: ho.token, folder: ho.folder, ...(ho.password ? { password: ho.password } : {}) });
    const r = out.result;
    ho.result = r;
    ho.plan = null;
    ho.password = '';
    // 작업을 연다. 처음 화면의 가져오기와 같은 모양으로 넘긴다
    await done?.({ works: [{ id: r.work.id, title: r.work.title }], folder: { files: r.folder.placed, folders: [{ work: r.work.id, path: r.folder.path }] }, handoff: r });
  } catch (e) {
    state.error = t('가져오지 못했습니다: {message}', { message: e.message });
  } finally {
    state.busy = '';
    rerender();
  }
}

/** 확인 단계와 결과의 칸(6절). 저장소, 비밀번호(등록되지 않았을 때), 풀 폴더, 새 파일과 같은 파일과 다른 파일의 수를 보인다. */
function handoffView(state, storageName, rerender) {
  const ho = state.handoff;
  if (ho.result) {
    const r = ho.result;
    return h(
      'div',
      { class: 'st-box', 'data-handoff-result': '', role: 'status' },
      h('p', null, t('가져왔습니다. 작업 "{title}" 이 이 컴퓨터에서 {folder} 를 작업 폴더로 씁니다.', { title: r.work.title, folder: r.folder.path })),
      r.storage.registered ? h('p', null, t('데이터베이스를 저장소 "{name}" 로 등록했습니다. 접속 주소는 이 컴퓨터의 비밀 파일에 둡니다.', { name: r.storage.name })) : null,
      r.storage.newCopy ? h('p', null, t('작업을 저장소 "{name}" 에 새 사본으로 넣었습니다.', { name: storageLabelOf(r.storage.name) })) : null,
      h('p', null, t('파일 {placed}개를 폴더에 두었습니다.', { placed: r.folder.placed }) + (r.folder.replaced ? t(' 원래 파일 {replaced}개는 {to} 로 옮겼습니다.', { replaced: r.folder.replaced, to: r.folder.replacedTo }) : '')),
    );
  }
  const p = ho.plan;
  if (!p) return null;
  const s = p.storage;
  const c = p.folder.counts;
  const cancel = () => {
    if (ho.token) handoffCall('/api/handoff/cancel', { token: ho.token }).catch(() => undefined);
    Object.assign(state, newImportState(storageName));
    rerender();
  };
  return h(
    'div',
    { class: 'st-warn', 'data-handoff-plan': '' },
    h('p', null, t('다른 컴퓨터에서 이어 할 작업 "{title}" 의 묶음입니다({date} 에 내보냄).', { title: p.work.title, date: p.exportedOn })),
    s.newCopy
      ? h('p', null, t('SQLite 저장소의 작업이라 이 컴퓨터의 기본 저장소에 새 사본으로 넣습니다.'))
      : h('p', null, t('데이터베이스: {user}@{host}:{port}/{database}', { user: s.user, host: s.host, port: s.port, database: s.database })),
    !s.newCopy && s.registered ? h('p', null, t('이 컴퓨터에 저장소 "{name}" 로 등록되어 있어 같은 작업을 엽니다.', { name: storageLabelOf(s.registered) })) : null,
    s.needsPassword
      ? h(
          'div',
          null,
          h('p', null, t('이 데이터베이스는 이 컴퓨터에 등록되어 있지 않습니다. 비밀번호를 넣으면 열어 본 뒤에만 등록합니다. 비밀번호는 AI 에게 알리지 않습니다.')),
          h(
            'label',
            { class: 'st-label' },
            t('비밀번호 '),
            h('input', { type: 'password', class: 'st-input', value: ho.password, autocomplete: 'off', spellcheck: 'false', 'data-handoff-password': '', on: { input: (ev) => (ho.password = ev.target.value) } }),
          ),
          s.passwordChecked ? h('p', { class: 'meta', 'data-handoff-password-ok': '' }, t('이 비밀번호로 열어 보았습니다.')) : null,
        )
      : null,
    h(
      'label',
      { class: 'st-label' },
      t('풀 폴더 '),
      h('input', { type: 'text', class: 'st-input', value: ho.folder, spellcheck: 'false', 'data-handoff-folder': '', on: { input: (ev) => (ho.folder = ev.target.value) } }),
    ),
    p.folder.current ? h('p', { class: 'meta' }, t('이 컴퓨터에서 이 작업의 작업 폴더입니다.')) : null,
    p.folder.problem
      ? h('p', { class: 'warn-text', role: 'alert', 'data-handoff-folder-problem': p.folder.problem.reason }, t('이 폴더는 쓸 수 없습니다: {message}', { message: refusalText(p.folder.problem) ?? p.folder.problem.summary }))
      : h(
          'div',
          { 'data-handoff-counts': '' },
          h('p', null, t('새 파일 {new}개, 같은 파일 {same}개, 내용이 다른 파일 {different}개', { new: c.new, same: c.same, different: c.different })),
          c.different ? h('p', null, t('내용이 다른 파일은 묶음의 것으로 바꾸고, 원래 파일은 폴더의 aic-replaced/ 로 옮깁니다.')) : null,
          h('p', { class: 'meta' }, t('이 폴더에만 있는 파일은 그대로 둡니다.')),
        ),
    h(
      'div',
      { class: 'actions' },
      button(t('다시 확인'), () => recheckHandoff(state, rerender), 'btn', { 'data-handoff-recheck': '' }),
      button(t('가져오기'), () => runHandoff(state, rerender, state.handoffDone), 'btn primary', {
        'data-handoff-go': '',
        // 폴더나 비밀번호를 바꾸면 [다시 확인] 뒤에 누른다. 코어는 가져올 때도 같은 검사를 한다
        disabled: Boolean(p.folder.problem),
      }),
      button(t('그만두기'), cancel, 'btn'),
    ),
  );
}

/** 고른 파일을 코어에 올린다. check 면 아무것도 넣지 않고 무엇을 할지만 받는다. */
async function uploadImport(storageName, file, check) {
  const res = await fetch(`/api/storages/${encodeURIComponent(storageName)}/import${check ? '?check=1' : ''}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/octet-stream' },
    body: file,
  });
  const out = await res.json().catch(() => null);
  if (!res.ok || !out || out.ok === false) throw new Error(coreFailText(out, res));
  return out.result;
}

async function runImport(state, check, rerender, done) {
  state.busy = check ? t('파일을 살펴보는 중입니다.') : t('가져오는 중입니다. 작업물이 많으면 시간이 걸립니다.');
  state.error = '';
  rerender();
  try {
    const r = await uploadImport(state.storage, state.file, check);
    if (check) state.plan = r;
    else {
      state.plan = null;
      state.result = r;
      await done?.(r);
    }
  } catch (e) {
    state.error = check ? t('이 파일은 가져올 수 없습니다: {message}', { message: e.message }) : t('가져오지 못했습니다. 이 저장소는 그대로입니다: {message}', { message: e.message });
  } finally {
    state.busy = '';
    rerender();
  }
}

/** 가져올 작업물 한 줄. 이름을 바꾸거나 새 id 를 받는 까닭을 함께 적는다. */
function importWorkItem(w, past) {
  const notes = [];
  if (w.renamed) notes.push(past ? t('같은 이름의 작업물이 있어 "{originalTitle}" 에서 이름을 바꿨습니다', { originalTitle: w.originalTitle }) : t('같은 이름의 작업물이 있어 "{title}" 로 바꿔 넣습니다', { title: w.title }));
  if (w.newId) notes.push(past ? t('id {from} 이 이미 있어 새 id 를 받았습니다', { from: w.from }) : t('id {from} 이 이미 있어 {id} 로 넣습니다', { from: w.from, id: w.id }));
  return h('li', { 'data-import-work': w.id }, past ? `${w.title} (${w.id})` : w.originalTitle, notes.length ? h('span', { class: 'meta' }, `. ${notes.join('. ')}`) : null);
}

/**
 * 가져오기 칸. 파일을 고르면 코어가 먼저 살펴보고 무엇을 할지 보인다. 사람이 [가져오기] 를 눌러야 넣는다. 전체 설정의 저장소 줄(전체
 * 가져오기)과 처음 화면의 작업 목록 위의 가져오기 버튼이 함께 쓴다. 작업 하나짜리 파일과 전체 파일을 모두 받는다(032 35.3절). done 은
 * 가져온 뒤에 부른다.
 */
function importBoxView(state, storageName, rerender, done) {
  if (state.storage !== storageName) Object.assign(state, newImportState(storageName));
  const parts = [
    h('p', null, t('작업 내보내기로 받은 파일(.zip)이나 [전체 내보내기] 로 받은 파일(.sqlite)의 작업물을 모두 이 저장소({storage})에 더합니다. 이 저장소에 있던 작업물은 그대로 둡니다.', { storage: storageLabelOf(storageName) })),
    h('p', { class: 'meta' }, t('이름이 같은 작업물이 있으면 가져온 작업물 이름 뒤에 (imported) 를 붙이고, 작업물 id 가 겹치면 새 id 를 줍니다. 접속 구분자는 가져오지 않습니다. 넣기 전에 무엇을 할지 먼저 보여 드립니다.')),
    h('p', { class: 'meta' }, t('다른 컴퓨터에서 이어 하기로 내보낸 묶음을 고르면 같은 작업을 이어 하도록 작업 폴더의 파일을 고른 폴더에 풉니다.')),
    h(
      'label',
      { class: 'st-label' },
      t('파일 '),
      h('input', {
        type: 'file',
        accept: '.zip,.sqlite,.db',
        'data-import-file': '',
        disabled: Boolean(state.busy),
        on: {
          change: async (ev) => {
            if (state.handoff?.token) handoffCall('/api/handoff/cancel', { token: state.handoff.token }).catch(() => undefined);
            state.file = ev.target.files?.[0] ?? null;
            state.plan = null;
            state.result = null;
            state.handoff = null;
            state.error = '';
            // 다른 컴퓨터에서 이어 하기 묶음은 따로 다룬다(draft_work_handoff.md 6절)
            if (state.file && (await isHandoffFile(state.file).catch(() => false))) startHandoff(state, rerender);
            else if (state.file) runImport(state, true, rerender);
            else rerender();
          },
        },
      }),
    ),
  ];
  if (state.file) parts.push(h('div', { class: 'meta' }, t('고른 파일: {name} ({v2}KB)', { name: state.file.name, v2: Math.max(1, Math.round(state.file.size / 1024)).toLocaleString(dateLocale()) })));
  if (state.busy) parts.push(h('div', { class: 'meta', role: 'status' }, state.busy));
  if (state.error) parts.push(h('div', { class: 'warn-text', role: 'alert' }, state.error));
  if (state.handoff) {
    state.handoffDone = done;
    if (!state.busy) parts.push(handoffView(state, storageName, rerender));
    return h('div', { class: 'st-box', 'data-import-box': storageName }, ...parts);
  }
  const p = state.plan;
  if (p && !state.busy) {
    const added = p.participants.added.map((x) => x.name || x.id);
    const listed = p.plugins.filter((x) => x.action !== 'kept').map((x) => `${x.plugin} ${x.version}`);
    parts.push(
      h(
        'div',
        { class: 'st-warn', 'data-import-plan': '' },
        h('p', null, t('이 파일에는 작업물이 {length}개 있습니다. 모두 이 저장소에 더합니다.', { length: p.works.length })),
        // 파일의 스키마 버전이 낮으면 코어가 사본을 지금 버전으로 올려서 가져온다(032 35.3절 6번). 받은 파일은 그대로다
        p.upgradedFrom ? h('p', { 'data-import-upgraded': '' }, t('옛 버전의 aic 로 내보낸 파일이라 지금 버전으로 올려서 가져옵니다.')) : null,
        h('div', { class: 'st-help' }, h('ul', null, ...p.works.map((w) => importWorkItem(w, false)))),
        added.length ? h('p', null, t('이 저장소에 없는 참여자 {v1} 을 더합니다.', { v1: added.join(', ') })) : null,
        listed.length ? h('p', null, t('이 저장소의 플러그인 목록에 {v1} 을 적습니다. 이 컴퓨터에 없는 플러그인은 코어가 받습니다.', { v1: listed.join(', ') })) : null,
        // 묶음의 작업 폴더 파일(work-folder.md 10절 2번). 새 작업의 기본 폴더에 풀고 그 폴더를 정한다
        p.folder?.files ? h('p', { 'data-import-folder': '' }, t('작업 폴더의 파일 {count}개({size})를 새 작업의 작업 폴더에 풉니다.', { count: p.folder.files, size: sizeText(p.folder.bytes) })) : null,
        p.folder?.skipped ? h('p', { class: 'meta' }, t('묶음의 folder/ 에 작업이 기록하지 않은 항목 {count}개가 있어 풀지 않습니다.', { count: p.folder.skipped })) : null,
        h(
          'div',
          { class: 'actions' },
          button(t('가져오기'), () => runImport(state, false, rerender, done), 'btn primary', { 'data-import-go': '' }),
          button(
            t('그만두기'),
            () => {
              Object.assign(state, newImportState(storageName));
              rerender();
            },
            'btn',
          ),
        ),
      ),
    );
  }
  const r = state.result;
  if (r && !state.busy) {
    parts.push(
      h(
        'div',
        { class: 'st-box', 'data-import-result': '', role: 'status' },
        h('p', null, t('가져왔습니다. 작업물 {length}개를 이 저장소에 더했습니다.', { length: r.works.length })),
        r.upgradedFrom ? h('p', { 'data-import-upgraded': '' }, t('옛 버전의 aic 로 내보낸 파일이라 지금 버전으로 올려서 가져왔습니다.')) : null,
        h('div', { class: 'st-help' }, h('ul', null, ...r.works.map((w) => importWorkItem(w, true)))),
        // 묶음의 작업 폴더 파일을 푼 곳(work-folder.md 10절 2번). 폴더를 정하지 못했으면 작업은 들어왔고 폴더가 정해지지 않은 작업이다
        ...(r.folder?.folders ?? []).map((f) => h('p', { 'data-import-folder': f.work }, t('작업 폴더의 파일 {count}개를 {folder} 에 풀고 새 작업의 작업 폴더로 정했습니다.', { count: r.folder.files, folder: f.path }))),
        r.folder?.error ? h('p', { class: 'warn-text' }, t('작업은 들어왔지만 작업 폴더를 정하지 못했습니다: {message}. 작업 목록의 작업 폴더 버튼으로 정하세요.', { message: r.folder.error })) : null,
      ),
    );
  }
  return h('div', { class: 'st-box', 'data-import-box': storageName }, ...parts);
}

function storageRowView(s) {
  const row = settings.row[s.name] ?? {};
  const rerender = () => renderSettings();
  // 줄 하나에 종류 아이콘, 이름, 작업물 수, 아이콘 버튼을 둔다. 버튼이 하는 일은 마우스를 올리면 보이는 글(title)에 적는다(rawdev 2026-11-27)
  const buttons = [];
  if (s.open) {
    buttons.push(iconButton('export', row.exporting ? t('내보내는 중') : t('전체 내보내기: 이 저장소의 작업물을 모두 파일 하나(.sqlite)로 저장합니다'), () => exportAll(s, (settings.row[s.name] ??= row), rerender), { disabled: row.busy, 'aria-busy': String(Boolean(row.exporting)), 'data-export-storage': s.name }));
    buttons.push(
      iconButton(
        'import',
        t('전체 가져오기: 내보낸 파일의 작업물을 이 저장소에 더합니다'),
        () => {
          row.importing = row.importing ? null : newImportState(s.name);
          settings.row[s.name] = row;
          rerender();
        },
        { disabled: row.busy, 'aria-expanded': String(Boolean(row.importing)), 'data-import-storage': s.name },
      ),
    );
  }
  if (s.kind === 'postgres' && !s.isDefault) {
    buttons.push(iconButton('pulse', t('접속 시험'), () => storageAction(s, 'test'), { disabled: row.busy }));
    buttons.push(iconButton('edit', t('접속 주소 바꾸기'), () => { row.changing = !row.changing; settings.row[s.name] = row; rerender(); }, { disabled: row.busy, 'aria-expanded': String(Boolean(row.changing)) }));
  }
  // MySQL 과 SQL Server 는 [접속 주소 바꾸기] 자리에 [로그인 바꾸기] 가 있다(032 45.2절 6번)
  if ((s.kind === 'mysql' || s.kind === 'mssql') && !s.isDefault) {
    buttons.push(iconButton('pulse', t('접속 시험'), () => storageAction(s, 'test'), { disabled: row.busy, 'data-test-storage': s.name }));
    buttons.push(
      iconButton('edit', t('로그인 바꾸기'), () => { row.login = row.login ? null : newLoginForm(s.kind, s.login); settings.row[s.name] = row; rerender(); }, {
        disabled: row.busy,
        'aria-expanded': String(Boolean(row.login)),
        'data-change-login': s.name,
      }),
    );
  }
  if (!s.open && !s.isDefault) buttons.push(iconButton('reload', t('다시 열기'), () => storageAction(s, 'reopen'), { disabled: row.busy }));
  if (!s.isDefault) buttons.push(iconButton('trash', t('목록에서 빼기: 작업물은 지우지 않고 이 목록에서만 뺍니다'), () => storageAction(s, 'remove'), { class: 'icon-btn danger', disabled: row.busy, 'data-remove-storage': s.name }));
  const kindText = KIND_TEXT()[s.kind] ?? s.kind;
  const lines = [
    h(
      'div',
      { class: 'st-head' },
      h('span', { class: 'st-kind-ic', title: kindText, role: 'img', 'aria-label': kindText }, lineIcon(s.kind === 'sqlite' ? 'folder' : 'database')),
      h('strong', null, storageLabel(s)),
      s.open ? h('span', { class: 'meta' }, t('작업물 {v1}개', { v1: s.documents ?? '?' })) : h('span', { class: 'warn-text' }, t('열지 못함: {v1}', { v1: storageErrorText(s) })),
      h('span', { class: 'st-tools' }, ...buttons),
    ),
    s.folder ? h('div', { class: 'meta st-path' }, s.folder) : null,
    // MySQL 과 SQL Server 는 서버, DB 이름, 사용자를 보인다. 비밀번호는 보이지 않는다(032 45.2절 5번)
    s.login ? h('div', { class: 'meta st-path', 'data-storage-login': s.name }, t('{server} 의 데이터베이스 {database}, 사용자 {user}', { server: `${s.login.host}:${s.login.port}`, database: s.login.database, user: s.login.user })) : null,
    ...storageNoteTexts(s).map((n) => h('div', { class: 'warn-text' }, n)),
    dbWaitLine(row.waiting),
    row.note ? h('div', { role: 'status' }, row.note) : null,
    row.error ? h('div', { class: 'warn-text' }, row.error) : null,
  ];
  if (row.importing && s.open) {
    lines.push(
      importBoxView(row.importing, s.name, rerender, async () => {
        await refreshStorages();
        refreshDocuments().catch(() => undefined);
      }),
    );
  }
  if (row.login) {
    lines.push(
      loginFormView(row.login, rerender, {
        storage: s.name,
        onDone: () => {
          row.login = null;
          row.note = t('로그인을 바꿨습니다');
        },
      }),
    );
  }
  if (row.changing) {
    lines.push(
      h(
        'div',
        { class: 'st-box' },
        h('label', { class: 'st-label' }, t('새 접속 주소 '), h('input', { type: 'password', class: 'st-input', value: row.dsn ?? '', autocomplete: 'off', on: { input: (ev) => (row.dsn = ev.target.value) } })),
        h('div', { class: 'actions' }, button(t('바꾸기'), () => storageAction(s, 'dsn', { dsn: row.dsn ?? '' }), 'btn primary', { disabled: row.busy })),
      ),
    );
  }
  if (row.confirmRemove) {
    lines.push(
      h(
        'div',
        { class: 'st-warn', 'data-confirm-remove': '' },
        h('p', null, t('이 저장소에는 작업물이 {confirmRemove}개 있습니다. 목록에서 빼도 작업물은 지워지지 않고 목록에서만 사라집니다. 같은 폴더나 같은 데이터베이스를 다시 더하면 다시 나옵니다.', { confirmRemove: row.confirmRemove })),
        h(
          'div',
          { class: 'actions' },
          button(t('목록에서 빼기'), () => { row.confirmRemove = null; storageAction(s, 'remove', { confirm: true }); }, 'btn danger'),
          button(t('그만두기'), () => { row.confirmRemove = null; rerender(); }, 'btn'),
        ),
      ),
    );
  }
  return h('div', { class: 'pl-row', 'data-storage-row': s.name }, ...lines);
}

/** 전체 설정의 언어 줄. 언어마다 그 언어로 쓴 이름의 버튼이고 지금 것이 눌려 있다. 다른 것을 누르면 저장하고 화면을 다시 연다. */
function languageView() {
  return h(
    'div',
    { 'data-language-setting': '' },
    h('h2', { id: 'languageTitle' }, t('언어')),
    h(
      'div',
      { class: 'st-row', role: 'group', 'aria-labelledby': 'languageTitle' },
      ...Object.entries(LANGUAGE_NAMES).map(([code, name]) =>
        button(name, () => chooseLanguage(code), code === lang ? 'btn primary' : 'btn', { lang: code, 'aria-pressed': String(code === lang), 'data-language': code }),
      ),
    ),
  );
}

/** 전체 설정의 커서 줄. 이 컴퓨터의 화면에만 있다. 켜면 사람이 [완료] 를 누르지 않아도 AI 가 고치려 할 때 커서가 넘어간다(cursor.md 6절 8번). */
function cursorSettingView() {
  return h(
    'div',
    { 'data-cursor-setting': '' },
    h('h2', null, t('커서')),
    h('label', { class: 'st-label' }, h('input', { type: 'checkbox', ...(cursorToAi ? { checked: true } : {}), 'aria-describedby': 'cursorSettingHelp', on: { change: (ev) => chooseCursorToAi(ev.target.checked) } }), t('AI 가 요청하면 커서 넘기기')),
    h('p', { class: 'meta', id: 'cursorSettingHelp' }, t('켜면 내가 [완료] 를 누르지 않아도, AI 가 고치려고 할 때 커서가 바로 AI 로 넘어갑니다. 처음에는 켜져 있습니다. 끄면 내가 [완료] 나 [허락] 을 누를 때까지 AI 가 기다립니다.')),
  );
}

/** 커서 설정을 바꾼다. 누른 값을 먼저 두어 settings 알림이 와도 다시 그리지 않는다(체크 상자의 초점이 남는다). 저장하지 못하면 되돌리고 그 까닭을 돌려준다. 설정과 토론을 시작하는 창이 함께 쓴다. */
async function chooseCursorToAi(on) {
  const before = cursorToAi;
  cursorToAi = on;
  renderCursorNote();
  renderTurns();
  try {
    const r = await api('/api/settings/cursor', { method: 'POST', body: JSON.stringify({ toAi: on }) });
    if (r?.ok === false) throw new Error(refusalText(r));
    return '';
  } catch (err) {
    cursorToAi = before;
    renderCursorNote();
    renderSettings();
    renderTurns();
    setStatus(err.message, true);
    return err.message;
  }
}

function renderSettings() {
  if (!settings) return;
  // 원격 화면(draft_participant_cursor.md 2.3절)에는 저장소와 참여자 칸이 없다. 코어를 켠 컴퓨터의 저장소를 더하고 바꾸고 빼고 옮기는 일, 참여자를 더하는
  // 일은 그 컴퓨터에서 한다. 화면의 언어는 바꿀 수 있다. 코어의 버전은 원격 화면에도 보인다
  if (!localScreen()) {
    settingsBody.replaceChildren(h('div', null, settingsVersionView(), languageView(), h('p', { class: 'meta', 'data-remote-note': '' }, t('저장소, 참여자, 플러그인 설치는 코어를 켠 컴퓨터에서 다룹니다.'))));
    return;
  }
  const rerender = () => renderSettings();
  const toggle = (mode) => {
    const leaving = settings.mode === 'database';
    settings.mode = settings.mode === mode ? null : mode;
    // 데이터베이스 칸을 닫으면 넣은 비밀번호를 버린다
    if (leaving && settings.mode !== 'database') settings.db = newDatabaseForms();
    renderSettings();
    if (settings.mode === 'folder' && !settings.folder.listing) loadFolder(settings.folder, null, rerender);
  };
  let modeView = null;
  if (settings.mode === 'folder') {
    modeView = folderPickerView(settings.folder, rerender, async (folder, confirmSync) => {
      const name = await addFolderStorage(settings.folder, folder, confirmSync, rerender);
      if (name && settings) {
        settings.mode = null;
        settings.folder = newFolderPick();
        renderSettings();
      }
    }, () => {
      // 기본 저장소 줄의 [전체 가져오기] 칸을 연다
      const d = storageList.find((s) => s.isDefault) ?? storageList[0];
      if (!d) return;
      const row = (settings.row[d.name] ??= {});
      row.importing = newImportState(d.name);
      settings.mode = null;
      renderSettings();
      document.querySelector(`[data-import-box="${CSS.escape(d.name)}"]`)?.scrollIntoView({ block: 'center' });
    });
  } else if (settings.mode === 'database') {
    modeView = databaseAddView(settings.db, rerender, () => {
      if (!settings) return;
      settings.mode = null;
      settings.db = newDatabaseForms();
    });
  }
  else if (settings.mode === 'help') modeView = storageHelpView(settings.help, rerender);
  settingsBody.replaceChildren(h('div', null,
    settingsVersionView(),
    languageView(),
    cursorSettingView(),
    participantsView(),
    // 설명 글은 ? 버튼의 저장 장소 알아보기 칸으로 옮기고, 저장소 줄의 버튼은 아이콘으로 했다(rawdev 2026-11-27 "이 화면 너무 글자가 많아")
    h(
      'div',
      { class: 'st-title' },
      h('h2', null, t('저장소')),
      iconButton('help', t('저장 장소 알아보기'), () => toggle('help'), { 'aria-expanded': String(settings.mode === 'help'), 'data-storage-help-open': '' }),
    ),
    settings.mode === 'help' ? modeView : null,
    ...storageList.map(storageRowView),
    storageCanAdd
      ? h(
          'div',
          { class: 'st-row' },
          button([lineIcon('plus'), t('폴더')], () => toggle('folder'), 'btn st-add', { title: t('폴더 더하기'), 'aria-label': t('폴더 더하기'), 'aria-expanded': String(settings.mode === 'folder'), 'data-add-folder': '' }),
          button([lineIcon('plus'), t('데이터베이스')], () => toggle('database'), 'btn st-add', {
            title: t('데이터베이스 더하기: PostgreSQL, MySQL, SQL Server'),
            'aria-label': t('데이터베이스 더하기: PostgreSQL, MySQL, SQL Server'),
            'aria-expanded': String(settings.mode === 'database'),
            'data-add-database': '',
          }),
        )
      : null,
    storageCanAdd ? null : h('p', { class: 'meta' }, t('이 코어는 저장소를 더하지 않습니다.')),
    settings.mode === 'help' ? null : modeView,
  ));
}

/**
 * 전체 설정의 제목 바로 아래 한 줄(rawdev 2026-12-16 "설정에 버전 보이게 해"): 이 코어의 aicommunicator 버전(/api/home 의 version). 새 버전 알림이 더
 * 새 버전을 알렸으면(이 컴퓨터의 화면만 받는다) 그 버전도 적는다. 소스로 켠 코어는 버전을 모르므로(null) 그렇다고 적는다. version 을 주지 않는 옛
 * 코어면 줄이 없다.
 */
function settingsVersionView() {
  const version = homeData?.version;
  if (version !== null && typeof version !== 'string') return null;
  const latest = updateState?.package?.latest;
  const text = version === null ? t('소스에서 실행 중') : latest ? t('AIC {version}, 새 버전 {latest} 있음', { version, latest }) : `AIC ${version}`;
  return h('p', { class: 'meta st-version', 'data-settings-version': '' }, text);
}

// ---- 처음 화면(032 35.2절, 35.3절). 위에서 아래로 새 작업(종류 아이콘, 종류를 누르면 이름 칸)과 작업 열기(찾기 칸, 가져오기 버튼, 작업
// 목록)다. 작업을 열지 않았을 때는 주 화면(#home)에, 연 뒤에는 위쪽 줄의 작업 이름이나 + 버튼으로 여는 창(#homeDialog)에 같은 함수로
// 그린다. 읽는 곳은 /api/home 이다. 그 주소가 없는 옛 코어(404)에서는 /api/documents 와 /api/starts/current 로 같은 것을 만들고, 종류
// 아이콘과 고친 때는 비워 두며 작업 내보내기 버튼은 숨긴다.

const KIND_SHOWN = 8; // 앞에 보이는 종류 수. 나머지는 "그 외 플러그인" 에 접어 둔다(032 35.2절 3번). 작업이 이보다 많으면 찾기 칸을 보인다
// 대표 아이콘은 플러그인 ui 폴더의 SVG 다(036 16절). 코어가 준 경로가 이 모양일 때만 쓴다
const ICON_PATH = /^ui\/[\w.-]+\.svg$/;
const SVG_NS = 'http://www.w3.org/2000/svg';
// 위쪽 줄의 아이콘과 같은 16x16 선 아이콘의 모양
const ICONS = {
  import: ['M8 2.5v7.5', 'M5 7l3 3 3-3', 'M2.5 10.5v3h11v-3'],
  export: ['M8 10V2.5', 'M5 5.5l3-3 3 3', 'M2.5 10.5v3h11v-3'],
  check: ['M3 8.5l3 3 7-7'],
  close: ['M4 4l8 8', 'M12 4l-8 8'],
  more: ['M3.5 8h.01', 'M8 8h.01', 'M12.5 8h.01'],
  // 전체 설정의 저장소 줄(rawdev 2026-11-27 "이 화면 너무 글자가 많아. icon 쓰면서 조금 더 단순하게 해줘")
  folder: ['M2 4h4l1.5 1.5H14v7H2z'],
  database: ['M3 4c0-1.1 2.2-2 5-2s5 .9 5 2-2.2 2-5 2-5-.9-5-2z', 'M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4', 'M3 8c0 1.1 2.2 2 5 2s5-.9 5-2'],
  pulse: ['M1.5 8h3l2-4 3 8 2-4h3'],
  edit: ['M10.5 2.5l3 3-8 8h-3v-3z'],
  reload: ['M13 8a5 5 0 1 1-1.5-3.5', 'M13 2.5v3h-3'],
  trash: ['M2.5 4.5h11', 'M6.5 4.5V3h3v1.5', 'M4 4.5l.8 9h6.4l.8-9'],
  // 보관 작업으로 옮기기(032 43.4절). 상자
  archive: ['M2 3h12v3H2z', 'M3 6v7.5h10V6', 'M6.5 9h3'],
  help: ['M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z', 'M6.3 6.2a1.8 1.8 0 1 1 2.5 1.7c-.5.2-.8.6-.8 1.1v.4', 'M8 11.5h.01'],
  plus: ['M8 3v10', 'M3 8h10'],
  eye: ['M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z', 'M8 9.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z'],
  eyeOff: ['M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z', 'M2.5 13.5l11-11'],
};
let homeData = null; // /api/home 의 응답. 옛 코어면 화면이 만든 것이고 legacy 가 true 다

/**
 * 이 화면이 코어를 켠 컴퓨터의 참여자의 것인가(draft_participant_cursor.md 2.3절). /api/home 의 local 이다. 원격 화면이면 그 컴퓨터의 경로, 폴더,
 * 저장소, 플러그인 설치에 닿는 버튼과 칸을 숨긴다. 숨기는 것은 보호가 아니고, 같은 요청은 코어가 local_only 로 거절한다. 아직 읽지 않았거나 옛
 * 코어면 이 컴퓨터의 화면으로 본다. 작업 폴더와 폴더 열기는 코어가 features 로 따로 끈다.
 */
function localScreen() {
  return homeData?.local !== false;
}

/**
 * 원격 화면에서 위쪽 줄의 AI 연결(이 컴퓨터에서 AI 를 붙이는 명령)과 사용 통계 버튼, 그 안내 띠를 숨긴다. /api/home 을 읽을 때마다 부른다.
 * 두 버튼의 읽기는 코어가 local_only 로 거절하므로 원격 화면은 묻지 않는다(refreshGuide, refreshStats). 위쪽 알림 줄(refreshUpdates)은 원격 화면도
 * 읽는다. 코어가 원격 화면에는 사이트의 소식과 글만 싣고 새 버전과 설치 명령은 싣지 않는다(rawdev 2026-12-16).
 */
function applyLocalScreen() {
  if (localScreen()) {
    guideOpenEl.hidden = false;
    phoneBtn.hidden = false;
    return;
  }
  guideOpenEl.hidden = true;
  if (!guidePanel.hidden) closeGuide(false);
  // 휴대폰에서 접속하기는 이 컴퓨터의 내부망 주소를 읽으므로 코어가 원격 화면에는 local_only 로 거절한다
  phoneBtn.hidden = true;
  if (!phoneDialog.hidden) closePhone();
  statsState = null;
  renderStatsButton();
  renderStatsPrompt();
}
let homeDataKey = null;
let homeSeq = 0;
let homeOpener = null; // 창을 연 버튼. 닫으면 그 버튼으로 초점을 돌린다
// 처음 화면의 상태. 주 화면과 창 가운데 보이는 곳에 그리므로 하나만 둔다
// storageRemove 는 저장 위치의 [목록에서 빼기] 하나의 상태다({ name, busy, documents, error }, removeHomeStorage)
// trashOpen 은 작업 목록 아래의 휴지통 칸을 펼쳤는지, trashBusy 는 휴지통으로 옮기거나 되살리거나 영구 삭제하는 중인 작업 id 다(trashWork)
const homeState = { kind: null, title: '', storage: null, more: false, query: '', busy: false, error: '', exporting: null, importing: null, copying: null, storageRemove: null, trashOpen: false, trashBusy: null };
let statusNoteOnce = null; // 작업을 연 뒤 한 번만 보이는 상태 줄 알림. 다음 revision 알림에서 지운다(listen)

/**
 * 작업을 연 뒤 상태 줄에 알린다("새로 만들었습니다", "가져왔습니다"). 화면이 개념을 읽으면 상태 줄을 "기준 h3" 으로 바꾸므로, 옮긴 뒤의
 * 알림(statusNote)처럼 그 앞에 붙여 두고 다음 변경이 오면 지운다.
 */
function noteAfterOpen(text) {
  // 작업을 여는 동안 작업 폴더 창을 닫아 기본 폴더로 정했으면 그 경로를 함께 둔다(work-folder.md 12절 32번)
  const folder = folderOpenNote?.doc === documentId ? folderOpenNote.text : null;
  folderOpenNote = null;
  const full = folder ? `${text}. ${folder}` : text;
  statusNote = full;
  statusNoteOnce = full;
  setStatus(full, false, Boolean(folder));
}

function lineIcon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name]) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

/** 아이콘 버튼. title 은 길게, aria-label 은 extra 로 짧게 둘 수 있다. */
const iconButton = (icon, title, onClick, extra = {}) => h('button', { type: 'button', class: 'icon-btn', title, 'aria-label': title, on: { click: onClick }, ...extra }, lineIcon(icon));

/** 종류의 대표 아이콘. 플러그인이 준 SVG 를 img 로만 보이고(글로 넣지 않는다), 없거나 읽지 못하면 이름의 첫 글자를 둥근 칸에 보인다. */
function kindIcon(p) {
  if (!p) return h('span', { class: 'kind-icon blank', 'aria-hidden': 'true' });
  const letter = () => h('span', { class: 'kind-icon letter', 'aria-hidden': 'true' }, ([...String(p.title ?? '').trim()][0] ?? '?').toUpperCase());
  if (typeof p.icon !== 'string' || !ICON_PATH.test(p.icon)) return letter();
  return h('img', { class: 'kind-icon', src: `/plugin/${encodeURIComponent(p.package)}/${p.icon}`, alt: '', on: { error: (ev) => ev.currentTarget.replaceWith(letter()) } });
}

const homeStorages = () => homeData?.storages ?? storageList.map((s) => ({ name: s.name, kind: s.kind, isDefault: s.isDefault, open: s.open, folder: s.folder ?? null }));
const defaultStorageName = () => {
  const all = homeStorages();
  return (all.find((s) => s.isDefault) ?? all[0])?.name ?? DEFAULT_STORAGE_NAMES[0];
};
const openStorageList = () => homeStorages().filter((s) => s.open);
const homeKind = (pkg) => homeData?.plugins.find((p) => p.package === pkg) ?? null;
const workAt = (w) => w.changedAt ?? w.createdAt ?? '';
const workMatches = (w, q) => !q || w.title.toLowerCase().includes(q);
const homeRoot = () => (!homeDialog.hidden ? homeBody : !homeEl.hidden ? homeEl : null);

/** 고른 저장소에서 이름 칸의 이름과 같은 작업(앞뒤 공백은 보지 않는다). */
function sameTitleDocs() {
  const title = homeState.title.trim();
  if (!title) return [];
  const storage = homeState.storage ?? defaultStorageName();
  return (homeData?.documents ?? []).filter((d) => (d.storage ?? defaultStorageName()) === storage && d.title.trim() === title);
}

/** 처음 화면이 읽는 것. 바뀌었으면 보이는 곳에 다시 그린다. */
async function loadHome() {
  const mine = ++homeSeq;
  const res = await fetch('/api/home', { headers: { authorization: `Bearer ${key}` } });
  if (res.status === 401) throw new Error(t('접속 구분자가 맞지 않습니다. 터미널에서 aic open 을 실행해 화면을 다시 여세요.'));
  let data;
  if (res.status === 404) data = await legacyHome();
  else {
    if (!res.ok) throw new Error(t('코어가 {status} 로 답했습니다', { status: res.status }));
    data = await res.json();
    if (data.ok === false) throw new Error(refusalText(data));
  }
  if (mine === homeSeq) {
    const k = JSON.stringify(data);
    if (k !== homeDataKey) {
      homeDataKey = k;
      homeData = data;
      renderHome();
      // 왼쪽 화면 목록의 플러그인 이름과 아이콘도 이 목록에서 온다
      renderInstances();
      // 위쪽 줄의 작업 폴더 버튼은 features.workFolder 를 본다
      renderWorkFolderButton();
      // 위쪽 줄의 저장소 표시도 이 목록의 저장소를 본다
      updateWorkButton();
      applyLocalScreen();
    }
  }
  return data;
}

/** /api/home 이 없는 옛 코어. 작업 목록과 올린 플러그인으로 같은 모양을 만든다. 작업의 종류와 고친 때, 아이콘은 모르고 작업 내보내기는 없다. */
async function legacyHome() {
  const docs = await api('/api/documents');
  const cur = await api('/api/starts/current').catch(() => null);
  const plugins = (cur?.plugins ?? [])
    .map((p) => ({ package: p.package, title: p.title, version: p.version, icon: null, used: 0, lastUsedAt: null }))
    .sort((a, b) => a.title.localeCompare(b.title, 'ko'));
  const storages = storageList.length ? storageList.map((s) => ({ name: s.name, kind: s.kind, isDefault: s.isDefault, open: s.open })) : [{ name: DEFAULT_STORAGE_NAMES[0], kind: 'sqlite', isDefault: true, open: true }];
  const main = (storages.find((s) => s.isDefault) ?? storages[0]).name;
  return {
    ok: true,
    legacy: true,
    documents: docs.map((d) => ({ id: d.id, title: d.title, storage: d.storage ?? main, createdAt: d.createdAt, changedAt: null, plugin: null })),
    plugins,
    storages,
    ai: null,
    features: { workExport: false, stop: false, openFolder: false },
  };
}

/** 다시 그려도 치던 칸과 누르던 버튼의 초점, 고른 글자 범위, 보던 곳을 잃지 않게 한다. 칸은 data-home-field 로 다시 찾는다. */
function keepFocus(container, draw) {
  const a = document.activeElement;
  const field = a && container.contains(a) ? a.getAttribute('data-home-field') : null;
  const range = field && typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd] : null;
  draw();
  if (!field) return;
  const b = container.querySelector(`[data-home-field="${CSS.escape(field)}"]`);
  if (!b) return;
  b.focus({ preventScroll: true });
  if (range) {
    try {
      b.setSelectionRange(range[0], range[1]);
    } catch {
      // 글자 범위를 고를 수 없는 칸이다
    }
  }
}

function renderHome() {
  if (!homeEl.hidden) keepFocus(homeEl, () => homeEl.replaceChildren(homeView()));
  if (!homeDialog.hidden) keepFocus(homeBody, () => homeBody.replaceChildren(homeView()));
}

/** 작업을 열지 않았을 때 주 화면에 처음 화면을 보인다. */
function showHome() {
  message.hidden = true;
  frame.hidden = true;
  linkView.hidden = true;
  blockedViewEl.hidden = true;
  side.hidden = true;
  syncSideButtons();
  if (homeEl.hidden) {
    homeEl.hidden = false;
    renderHome();
  }
  workPeopleBtn.hidden = true;
  renderWatchState();
  renderCursorNote();
  renderAiShowBand();
  renderLinkLights();
  renderTurns();
  renderReceiver();
}

function homeView() {
  if (!homeData) return h('p', { class: 'empty' }, t('불러오는 중'));
  return h('div', { class: 'home' }, newWorkView(), workListView(), storagePlaceView(), homeLanguageLink());
}

/** 처음 화면 아래 구석의 다른 언어 이름. 지금 언어를 읽지 못하는 사람도 찾게 그 언어로 쓴 이름이다. 누르면 그 언어로 바꾼다. */
function homeLanguageLink() {
  const other = lang === 'ko' ? 'en' : 'ko';
  return h('button', { type: 'button', class: 'home-lang', lang: other, 'data-home-language': other, on: { click: () => chooseLanguage(other) } }, LANGUAGE_NAMES[other]);
}

/** 저장소 파일의 경로. SQLite 저장소는 고른 폴더의 aic.sqlite 하나다. */
function storageFilePath(folder) {
  const sep = folder.includes('\\') ? '\\' : '/';
  return `${folder}${folder.endsWith(sep) ? '' : sep}aic.sqlite`;
}

/**
 * 작업물이 어디에 저장되는지(032 35.5절, rawdev 2026-11-25). 자동 백업이 없으므로 사람이 저장 위치를 알고 사본을 직접 저장하게 한다.
 * 열린 저장소마다 한 줄이고, 이 컴퓨터의 파일이면 전체 경로를 보인다.
 */
function storagePlaceView() {
  // 원격 화면에는 보이지 않는다. 코어를 켠 컴퓨터의 파일 경로와 저장소 전체의 사본 저장이다(draft_participant_cursor.md 2.3절)
  if (!localScreen()) return null;
  const open = (homeData?.storages ?? []).filter((s) => s.open);
  if (open.length === 0) return null;
  const local = open.some((s) => s.kind === 'sqlite');
  return h(
    'section',
    { class: 'home-place', 'aria-label': t('저장 위치') },
    h('h2', null, t('저장 위치')),
    ...open.map((s) => {
      const where =
        s.kind === 'sqlite'
          ? s.folder
            ? t('이 컴퓨터의 {folder}', { folder: storageFilePath(s.folder) })
            : t('이 컴퓨터의 파일')
          : s.kind === 'mysql'
            ? t('MySQL 데이터베이스')
            : s.kind === 'mssql'
              ? t('SQL Server 데이터베이스')
              : t('인터넷 데이터베이스');
      const rm = homeState.storageRemove?.name === s.name ? homeState.storageRemove : null;
      return [
        h(
          'div',
          { class: 'home-place-row', 'data-home-place': s.name },
          h('span', { class: 'home-place-text', title: t('저장소 {name}', { name: storageLabel(s) }) }, open.length > 1 ? `${storageLabel(s)}: ${where}` : where),
          s.kind === 'sqlite' && s.folder && homeData.features?.openFolder ? button(t('폴더 열기'), () => openStorageFolder(s.name), 'btn', { title: t('이 폴더를 파일 관리자로 엽니다') }) : null,
          button(homeState.copying === s.name ? t('저장하는 중') : t('사본 저장'), () => saveStorageCopy(s), 'btn', {
            disabled: homeState.copying !== null,
            title: t('이 저장소의 작업물을 모두 파일 하나로 저장합니다(전체 내보내기와 같습니다)'),
          }),
          // 기본 저장소가 아닌 저장소는 여기서도 목록에서 뺀다. 전체 설정의 저장소 줄과 같은 버튼, 같은 요청, 같은 확인이다(rawdev 2026-12-11)
          s.isDefault
            ? null
            : iconButton('trash', t('목록에서 빼기: 작업물은 지우지 않고 이 목록에서만 뺍니다'), () => removeHomeStorage(s), { class: 'icon-btn danger', disabled: Boolean(homeState.storageRemove?.busy), 'data-home-remove-storage': s.name }),
        ),
        rm?.busy ? dbWaitLine(t('목록에서 빼는 중입니다')) : null,
        rm?.error ? h('div', { class: 'warn-text' }, rm.error) : null,
        rm?.documents
          ? h(
              'div',
              { class: 'st-warn', 'data-home-confirm-remove': s.name },
              h('p', null, t('이 저장소에는 작업물이 {confirmRemove}개 있습니다. 목록에서 빼도 작업물은 지워지지 않고 목록에서만 사라집니다. 같은 폴더나 같은 데이터베이스를 다시 더하면 다시 나옵니다.', { confirmRemove: rm.documents })),
              h(
                'div',
                { class: 'actions' },
                button(t('목록에서 빼기'), () => removeHomeStorage(s, true), 'btn danger', { 'data-home-remove-go': s.name }),
                button(t('그만두기'), () => { homeState.storageRemove = null; renderHome(); }, 'btn'),
              ),
            )
          : null,
      ];
    }),
    h(
      'p',
      { class: 'home-place-note' },
      local
        ? t('작업물은 이 파일에만 저장되고 자동 백업은 없습니다. 다른 곳에 두거나 다른 컴퓨터로 옮기려면 사본을 저장합니다.')
        : open.every((s) => s.kind === 'postgres')
          ? t('작업물은 인터넷 데이터베이스에 저장됩니다.')
          : t('작업물은 데이터베이스 서버에 저장됩니다.'),
    ),
    // 저장소 더하기, 전체 내보내기와 가져오기는 전체 설정에 있다. 처음 화면에서 바로 열게 한다(rawdev 2026-12-09)
    h(
      'div',
      { class: 'home-place-actions' },
      button(t('전체 설정'), () => openSettings(), 'btn', { 'data-home-settings': '', title: t('저장소, 내보내기와 가져오기, 외부 연결 같은 설정을 엽니다') }),
    ),
  );
}

/** 저장소 하나를 파일 하나로 저장한다. 전체 설정의 [전체 내보내기] 와 같은 주소를 쓰고 결과는 상태 줄에 보인다. */
async function saveStorageCopy(s) {
  if (homeState.copying) return;
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const target = await pickSaveFile(`aic-${s.name}-${day}.sqlite`);
  if (target === 'cancel') return;
  homeState.copying = s.name;
  renderHome();
  setStatus(t('사본을 만드는 중입니다. 작업물이 많으면 1분쯤 걸립니다.'));
  try {
    const res = await fetch(`/api/storages/${encodeURIComponent(s.name)}/export`, { headers: { authorization: `Bearer ${key}` } });
    // 거절은 JSON 으로 온다
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('sqlite')) {
      const out = await res.json().catch(() => null);
      throw new Error(coreFailText(out, res));
    }
    const name = downloadName(res.headers.get('content-disposition')) ?? `aic-${s.name}.sqlite`;
    const works = res.headers.get('x-aic-works') ?? '?';
    const blob = await res.blob();
    let where;
    if (target) {
      const w = await target.createWritable();
      await w.write(blob);
      await w.close();
      where = t('고른 곳에 {name} 로 저장했습니다', { name: target.name });
    } else {
      saveBlob(blob, name);
      where = t('브라우저의 내려받기 폴더에 {name} 로 저장했습니다', { name });
    }
    setStatus(t('사본을 저장했습니다. {where}. 작업물 {works}개가 들어 있습니다.', { where, works }) + largeOriginalsNote(res));
  } catch (e) {
    setStatus(t('사본을 저장하지 못했습니다: {message}', { message: e.message }), true);
  } finally {
    homeState.copying = null;
    renderHome();
  }
}

/**
 * 저장 위치의 [목록에서 빼기]. 전체 설정의 저장소 줄(storageAction 의 remove)과 같은 요청이다. 작업물이 있으면 코어가 has_documents 로 거절하고
 * 그 수를 주므로 그 줄 아래에 같은 확인을 보이고, [목록에서 빼기] 를 누르면 confirm 으로 다시 보낸다. 빼면 저장소 목록과 처음 화면(/api/home)을
 * 다시 읽어 그 줄과 그 저장소의 작업과 저장소 탭이 사라진다. 저장 위치는 이 컴퓨터의 화면에만 있다(storagePlaceView).
 */
async function removeHomeStorage(s, confirm = false) {
  if (homeState.storageRemove?.busy) return;
  homeState.storageRemove = { name: s.name, busy: true, documents: null, error: '' };
  renderHome();
  let next = null;
  try {
    const r = await api(`/api/storages/${encodeURIComponent(s.name)}/remove`, { method: 'POST', body: JSON.stringify(confirm ? { confirm: true } : {}), waitNote: false });
    if (r.ok === false) {
      if (r.reason === 'has_documents') next = { name: s.name, busy: false, documents: r.details.documents, error: '' };
      else throw new Error(refusalText(r));
    } else {
      await refreshStorages();
      await refreshDocuments().catch(() => undefined);
    }
  } catch (e) {
    next = { name: s.name, busy: false, documents: null, error: e.message };
  } finally {
    homeState.storageRemove = next;
    renderHome();
  }
}

/** 저장소의 폴더를 이 컴퓨터의 파일 관리자로 연다. */
async function openStorageFolder(name) {
  let r;
  try {
    r = await api(`/api/storages/${encodeURIComponent(name)}/open-folder`, { method: 'POST', body: '{}' });
  } catch (e) {
    r = { ok: false, summary: e.message };
  }
  setStatus(r?.ok ? t('폴더를 열었습니다: {folder}', { folder: r.folder }) : t('폴더를 열지 못했습니다{v1}', { v1: r?.summary ? `: ${r.summary}` : '' }), !r?.ok);
}

function newWorkView() {
  const s = homeState;
  const kinds = homeData.plugins;
  const folded = kinds.length > KIND_SHOWN;
  const shown = folded && !s.more ? kinds.slice(0, KIND_SHOWN) : kinds;
  const tile = (p) =>
    h(
      'button',
      { type: 'button', class: 'kind-tile', 'data-kind': p.package, 'data-home-field': `kind:${p.package}`, 'aria-pressed': String(s.kind === p.package), title: `${p.title} (${p.package}${p.version ? ` ${p.version}` : ''})`, on: { click: () => pickKind(p) } },
      kindIcon(p),
      h('span', { class: 'kind-name' }, p.title),
    );
  const more = folded
    ? h(
        'button',
        {
          type: 'button',
          class: 'kind-tile',
          'data-more-kinds': '',
          'data-home-field': 'more',
          'aria-expanded': String(s.more),
          title: s.more ? t('그 외 플러그인 접기') : t('그 외 플러그인 {v1}개 보이기', { v1: kinds.length - KIND_SHOWN }),
          on: {
            click: () => {
              s.more = !s.more;
              renderHome();
            },
          },
        },
        h('span', { class: 'kind-icon letter', 'aria-hidden': 'true' }, lineIcon('more')),
        h('span', { class: 'kind-name' }, s.more ? t('접기') : t('그 외 플러그인')),
      )
    : null;
  const picked = s.kind ? homeKind(s.kind) : null;
  return h(
    'section',
    { class: 'home-new', 'aria-label': t('새 작업') },
    h('div', { class: 'home-head' }, h('h2', null, t('새 작업'))),
    kinds.length
      ? h('div', { class: 'kind-grid', role: 'group', 'aria-label': t('새 작업의 종류') }, ...shown.map(tile), more)
      : h('p', { class: 'empty' }, t('이 코어에 올린 플러그인이 없습니다. 위쪽 줄의 플러그인 버튼에서 설치합니다.')),
    picked ? nameRowView(picked) : null,
  );
}

/** 종류를 누른 뒤의 이름 칸. Enter 나 확인 버튼으로 만들고 Esc 로 접는다. 저장소가 둘 이상 열려 있을 때만 저장소를 고른다. */
function nameRowView(p) {
  const s = homeState;
  const stores = openStorageList();
  const same = sameTitleDocs();
  const input = h('input', {
    type: 'text',
    class: 'home-title',
    value: s.title,
    maxlength: '200',
    'aria-label': t('새 작업의 이름({title})', { title: p.title }),
    'data-home-field': 'title',
    disabled: s.busy,
    on: {
      input: (ev) => {
        s.title = ev.target.value;
        s.error = '';
        syncHomeDup();
      },
      keydown: (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          createWork();
        } else if (ev.key === 'Escape') {
          // 창은 닫지 않고 이름 칸만 접는다
          ev.preventDefault();
          ev.stopPropagation();
          foldKind();
        }
      },
    },
  });
  const storageSelect =
    stores.length > 1
      ? h(
          'select',
          {
            'aria-label': t('저장소'),
            title: t('저장소'),
            'data-home-storage': '',
            disabled: s.busy,
            on: {
              change: (ev) => {
                s.storage = ev.target.value;
                syncHomeDup();
              },
            },
          },
          ...stores.map((x) => h('option', { value: x.name, ...(x.name === s.storage ? { selected: true } : {}) }, storageLabel(x))),
        )
      : null;
  return h(
    'div',
    { class: 'home-name', 'data-home-name': p.package },
    h(
      'div',
      { class: 'home-name-row' },
      input,
      storageSelect,
      iconButton('check', t('만들기(Enter)'), createWork, { 'aria-label': t('만들기'), 'data-home-create': '', disabled: s.busy || same.length > 0 }),
      iconButton('close', t('접기(Esc)'), foldKind, { 'aria-label': t('접기'), 'data-home-fold': '' }),
    ),
    h('div', { class: 'home-dup', 'data-home-dup': '', role: 'status', ...(same.length ? {} : { hidden: true }) }, ...dupView(same)),
    s.error ? h('p', { class: 'warn-text', role: 'alert' }, s.error) : null,
  );
}

/** 같은 이름의 작업이 있으면 새로 만들지 않고 그 작업을 여는 버튼을 보인다(032 35.2절 2번). */
function dupView(same) {
  if (!same.length) return [];
  return [t('같은 이름의 작업이 있습니다.'), ...same.map((d) => button(same.length > 1 ? t('열기({id})', { id: d.id }) : t('열기'), () => openWork(d.id), 'btn', { 'data-home-open-dup': d.id, title: t('작업 id {id}', { id: d.id }) }))];
}

/** 이름이나 저장소가 바뀌면 같은 이름 알림과 만들기 버튼만 다시 그린다. 칸을 다시 그리면 치던 글자가 끊긴다. */
function syncHomeDup() {
  const root = homeRoot();
  if (!root) return;
  const same = sameTitleDocs();
  const box = root.querySelector('[data-home-dup]');
  if (box) {
    box.replaceChildren(...dupView(same));
    box.hidden = same.length === 0;
  }
  const go = root.querySelector('[data-home-create]');
  if (go) go.disabled = homeState.busy || same.length > 0;
}

/** 이름 칸에 채울 기본 이름. "<종류 이름> 월-일" 이고, 그 저장소에 이미 있으면 뒤에 " 2", " 3" 을 붙인다. */
function defaultWorkTitle(p, storage) {
  const now = new Date();
  const base = `${p.title} ${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const taken = new Set((homeData?.documents ?? []).filter((d) => (d.storage ?? defaultStorageName()) === storage).map((d) => d.title.trim()));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

function pickKind(p) {
  const s = homeState;
  const stores = openStorageList();
  if (!stores.some((x) => x.name === s.storage)) s.storage = (stores.find((x) => x.isDefault) ?? stores[0])?.name ?? defaultStorageName();
  s.kind = p.package;
  s.title = defaultWorkTitle(p, s.storage);
  s.error = '';
  renderHome();
  const input = homeRoot()?.querySelector('[data-home-field="title"]');
  if (input) {
    input.focus();
    input.select();
  }
}

function foldKind() {
  const was = homeState.kind;
  homeState.kind = null;
  homeState.error = '';
  renderHome();
  homeRoot()?.querySelector(`[data-kind="${CSS.escape(was ?? '')}"]`)?.focus();
}

/** 새 작업을 만들고 연다. 이미 있는 이름이면 만들지 않는다. 저장소는 고를 수 있을 때만 보내고, 아니면 코어의 기본 저장소다. */
async function createWork() {
  const s = homeState;
  const p = homeKind(s.kind);
  if (!p || s.busy) return;
  const title = s.title.trim();
  if (!title) {
    s.error = t('이름을 적어야 만들 수 있습니다.');
    renderHome();
    return;
  }
  if (sameTitleDocs().length) {
    syncHomeDup();
    return;
  }
  const chosen = openStorageList().length > 1 && s.storage ? s.storage : null;
  s.busy = true;
  s.error = '';
  renderHome();
  try {
    const r = await api('/api/documents', { method: 'POST', body: JSON.stringify({ title, plugin: p.package, ...(chosen ? { storage: chosen } : {}) }) });
    if (r.ok === false) {
      if (r.reason === 'duplicate_title') {
        // 목록을 읽은 뒤 다른 곳에서 같은 이름의 작업을 만들었다. 목록을 다시 읽어 그 작업을 여는 버튼을 보인다
        await loadHome().catch(() => undefined);
        if (!sameTitleDocs().length) s.error = refusalText(r);
        return;
      }
      throw new Error(refusalText(r));
    }
    Object.assign(s, { kind: null, title: '', error: '' });
    workDocs = [...workDocs, { id: r.documentId, title, storage: chosen ?? defaultStorageName() }];
    closeHomeDialog(false);
    await openDocument(r.documentId);
    noteAfterOpen(t('새로 만들었습니다: {title}', { title }));
    refreshDocuments().catch(() => undefined);
  } catch (e) {
    s.error = t('만들지 못했습니다: {message}', { message: e.message });
  } finally {
    s.busy = false;
    renderHome();
  }
}

/** 작업을 마지막으로 고친 때. 오늘이면 시각, 올해면 월과 일, 아니면 연도까지 쓴다. */
function workWhen(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.getFullYear() === now.getFullYear()) return t('{month}월 {day}일', { month: d.getMonth() + 1, day: d.getDate() });
  return t('{year}년 {month}월 {day}일', { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() });
}

function workListView() {
  const s = homeState;
  const { works, archivesOf } = homeWorks();
  const findable = works.length > KIND_SHOWN;
  const q = findable ? s.query.trim().toLowerCase() : '';
  // 작업이 둘 이상의 저장소에 있으면 목록 위에 저장소 탭을 두고 고른 탭의 작업만 보인다. 보관 작업은 원래 작업의 줄을 따라간다
  const names = storageTabNames(works);
  const tab = storageTabNow(names);
  const shown = works.filter((w) => inStorageTab(w, tab));
  return h(
    'section',
    { class: 'home-open', 'aria-label': t('작업 열기') },
    h(
      'div',
      { class: 'home-head' },
      h('h2', null, t('작업 열기')),
      findable
        ? h('input', {
            type: 'search',
            class: 'home-find',
            value: s.query,
            placeholder: t('이름으로 찾기'),
            'aria-label': t('작업 이름으로 찾기'),
            'data-home-field': 'query',
            on: {
              input: (ev) => {
                s.query = ev.target.value;
                filterWorks();
              },
            },
          })
        : null,
      // 가져오기는 코어를 켠 컴퓨터의 저장소에 넣는 일이라 원격 화면에는 없다(draft_participant_cursor.md 2.3절)
      localScreen()
        ? iconButton('import', t('작업 가져오기(받은 파일을 여기에 끌어다 놓아도 됩니다)'), toggleImport, { 'aria-label': t('작업 가져오기'), 'aria-expanded': String(Boolean(s.importing)), 'data-home-import': '', 'data-home-field': 'import' })
        : null,
    ),
    // 기본 저장소로 가져온다. 다른 저장소로 가져오려면 전체 설정의 그 저장소 줄의 [전체 가져오기] 를 쓴다
    s.importing ? importBoxView(s.importing, defaultStorageName(), () => renderHome(), homeImported) : null,
    names.length > 1 ? storageTabsView(names, tab, works, q) : null,
    works.length
      ? h('div', { class: 'work-list', role: 'list' }, ...shown.flatMap((w) => [workRowView(w, q, archivesOf.get(w.id) ?? []), ...archiveRowsView(w, q, archivesOf.get(w.id) ?? [])]))
      : h('p', { class: 'empty', 'data-home-empty': '' }, t('아직 작업이 없습니다. 위에서 종류를 골라 새 작업을 만들거나, AI 에게 만들어 달라고 말합니다.')),
    findable ? h('p', { class: 'empty', 'data-home-nomatch': '', ...(q && !shown.some((w) => workMatches(w, q)) ? {} : { hidden: true }) }, t('찾는 글이 이름에 든 작업이 없습니다.')) : null,
    trashView(tab, q),
  );
}

// ---- 작업 열기 목록의 저장소 탭(rawdev 2026-12-11 "목록이 길어 쓰기 어렵다") ----
// 작업이 둘 이상의 저장소에 있을 때만 목록 위에 [전체] 와 저장소마다 탭을 둔다. 탭에는 그 저장소의 작업 수가 붙고, 찾는 글이 있으면 그 글이
// 이름에 든 작업 수로 바뀌어 다른 탭에 있는 작업도 알 수 있다. 고른 탭은 이 브라우저에 기억해 다음에도 쓴다. 기억한 저장소에 작업이 없으면
// (저장소를 지웠거나 아직 열지 못했다) [전체] 를 보이고, 기억은 사람이 다른 탭을 고를 때까지 그대로 둔다.
const STORAGE_TAB_KEY = 'aic.home.storageTab';
const ALL_STORAGES = ''; // [전체] 탭. 저장소 이름은 비어 있을 수 없으므로(코어의 checkName) 어느 저장소와도 겹치지 않는다
let storageTabChoice = ALL_STORAGES;
try {
  storageTabChoice = localStorage.getItem(STORAGE_TAB_KEY) || ALL_STORAGES;
} catch {
  // 읽지 못하면 [전체] 다
}

/** 작업이 든 저장소의 이름. 저장소가 없는 줄(옛 코어)은 기본 저장소의 것이다. */
const workStorage = (w) => w.storage ?? defaultStorageName();

/**
 * 작업 열기 목록의 윗줄 작업(최근에 고친 것이 앞)과 원래 작업마다의 보관 작업. 보관 작업은 원래 작업 아래에 접혀 나온다(032 43.3절 3번).
 * 원래 작업이 목록에 없으면(그 저장소를 열지 못했다) 보통의 줄로 둔다.
 */
function homeWorks() {
  const all = [...(homeData?.documents ?? [])].sort((a, b) => workAt(b).localeCompare(workAt(a)));
  const ids = new Set(all.map((w) => w.id));
  const archivesOf = new Map();
  for (const w of all) if (w.archiveOf && ids.has(w.archiveOf)) archivesOf.set(w.archiveOf, [...(archivesOf.get(w.archiveOf) ?? []), w]);
  return { works: all.filter((w) => !(w.archiveOf && ids.has(w.archiveOf))), archivesOf };
}

/** 탭에 나오는 저장소. 작업이 있는 저장소만 저장 위치의 차례로 두고, 저장소 목록에 없는 이름은 그 뒤에 둔다. */
function storageTabNames(works) {
  const used = new Set(works.map(workStorage));
  const names = homeStorages()
    .map((s) => s.name)
    .filter((n) => used.has(n));
  for (const n of used) if (!names.includes(n)) names.push(n);
  return names;
}

/** 지금 보이는 탭. 탭이 없거나 기억한 저장소에 작업이 없으면 [전체] 다. */
const storageTabNow = (names) => (names.length > 1 && names.includes(storageTabChoice) ? storageTabChoice : ALL_STORAGES);

/** 윗줄 작업이 그 탭에 드는가. 보관 작업의 줄은 원래 작업과 함께 그려지므로 원래 작업의 저장소를 따른다. */
const inStorageTab = (w, tab) => tab === ALL_STORAGES || workStorage(w) === tab;

/** 탭에 붙는 작업 수. 찾는 글이 있으면 그 글이 이름에 든 작업만이다. */
const storageTabCount = (works, tab, q) => works.filter((w) => inStorageTab(w, tab) && workMatches(w, q)).length;

/** 탭을 고른다. 이 브라우저에 기억하고 목록을 다시 그린다. */
function chooseStorageTab(tab) {
  storageTabChoice = tab;
  try {
    localStorage.setItem(STORAGE_TAB_KEY, tab);
  } catch {
    // 기억하지 못해도 지금 화면에서는 이 탭이다
  }
  renderHome();
}

/** 저장소 탭 줄. 탭은 버튼이라 Tab 키로 가고, 왼쪽과 오른쪽 화살표, Home, End 로 옆 탭을 고른다. */
function storageTabsView(names, tab, works, q) {
  const order = [ALL_STORAGES, ...names];
  const move = (ev, name) => {
    const i = order.indexOf(name);
    const at = { ArrowRight: i + 1, ArrowLeft: i - 1 + order.length, Home: 0, End: order.length - 1 };
    if (!Object.hasOwn(at, ev.key)) return;
    const to = order[at[ev.key] % order.length];
    ev.preventDefault();
    chooseStorageTab(to);
    homeRoot()?.querySelector(`[data-home-storage-tab="${CSS.escape(to)}"]`)?.focus();
  };
  const tabButton = (name) =>
    h(
      'button',
      {
        type: 'button',
        role: 'tab',
        class: 'storage-tab',
        'aria-selected': String(name === tab),
        'data-home-storage-tab': name,
        'data-home-field': `storage-tab:${name}`,
        on: { click: () => chooseStorageTab(name), keydown: (ev) => move(ev, name) },
      },
      h('span', { class: 'storage-tab-name' }, name === ALL_STORAGES ? t('전체') : storageLabelOf(name)),
      ' ',
      h('span', { class: 'storage-tab-count', 'data-home-storage-count': name }, String(storageTabCount(works, name, q))),
    );
  return h('div', { class: 'storage-tabs', role: 'tablist', 'aria-label': t('저장소별 작업') }, ...order.map(tabButton));
}
// ---- 작업 열기 목록의 저장소 탭 끝 ----

// ---- 작업 열기 목록의 휴지통(rawdev 2026-12-11 "작업 지우기는 휴지통으로") ----
// 작업 줄의 휴지통 버튼은 작업을 휴지통으로 옮기고, 휴지통의 작업은 작업 목록 아래의 접힌 칸 "휴지통 (n)" 에 나온다. 그 칸도 저장소 탭과 찾기를
// 따르고, 휴지통에 작업이 없으면 칸이 없다. 옮기기, 되살리기, 영구 삭제는 이 컴퓨터의 사람 화면에만 있다. 코어도 원격 화면과 AI 의 요청은
// 거절하고(local_only, 403), 휴지통의 작업은 /api/home 의 trash 로 이 컴퓨터의 사람에게만 온다. 작업 폴더의 파일은 영구 삭제에서도 지우지 않는다.

/** 휴지통을 쓸 수 있는 화면인가. 이 컴퓨터의 사람 화면이고 코어가 휴지통을 준다. */
const trashUsable = () => localScreen() && Array.isArray(homeData?.trash);

/**
 * 휴지통의 작업(최근에 옮긴 것이 앞). 보관 작업은 원래 작업의 저장소 탭을 따른다(작업 목록과 같다). 원래 작업은 휴지통에 있어도 되고 작업
 * 목록에 있어도 된다. 원래 작업을 모르면(영구 삭제했거나 그 저장소를 열지 못했다) 제 저장소를 따른다.
 */
function trashWorks() {
  const all = [...(homeData?.trash ?? [])].sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? ''));
  const byId = new Map([...(homeData?.documents ?? []), ...all].map((w) => [w.id, w]));
  return all.map((w) => ({ ...w, tabStorage: workStorage((w.archiveOf && byId.get(w.archiveOf)) || w) }));
}

/** 그 탭에 드는 휴지통의 작업. */
const trashInTab = (tab) => trashWorks().filter((w) => tab === ALL_STORAGES || w.tabStorage === tab);

/** 휴지통 칸의 제목. 찾는 글이 있으면 그 글이 이름에 든 작업의 수다(저장소 탭의 수와 같다). */
const trashLabel = (items, q) => t('휴지통 ({count})', { count: items.filter((w) => workMatches(w, q)).length });

/** 작업 목록 아래의 휴지통 칸. 그 탭에 휴지통의 작업이 없으면 그리지 않는다. 처음에는 접혀 있다. */
function trashView(tab, q) {
  if (!trashUsable()) return null;
  const items = trashInTab(tab);
  if (!items.length) return null;
  const open = homeState.trashOpen === true;
  return h(
    'section',
    { class: 'home-trash', 'aria-label': t('휴지통'), 'data-home-trash': '' },
    h(
      'button',
      { type: 'button', class: 'home-trash-toggle', 'aria-expanded': String(open), 'data-home-trash-toggle': '', 'data-home-field': 'trash-toggle', on: { click: toggleTrash } },
      open ? '▾ ' : '▸ ',
      h('span', { 'data-home-trash-label': '' }, trashLabel(items, q)),
    ),
    open ? h('div', { class: 'work-list trash-list', role: 'list' }, ...items.map((w) => trashRowView(w, q))) : null,
  );
}

function toggleTrash() {
  homeState.trashOpen = !homeState.trashOpen;
  renderHome();
}

/** 휴지통의 작업 한 줄. 이름, 옮긴 때, [되살리기], [영구 삭제] 다. 열지 않으므로 이름은 버튼이 아니다. */
function trashRowView(w, q) {
  const busy = homeState.trashBusy === w.id;
  const kind = w.plugin ? (homeKind(w.plugin) ?? { package: w.plugin, title: w.plugin.replace(/^.*\./, ''), icon: null }) : null;
  return h(
    'div',
    { class: 'work-row trash-row', role: 'listitem', 'data-trash-row': w.id, ...(workMatches(w, q) ? {} : { hidden: true }) },
    h(
      'span',
      { class: 'work-open trash-name', title: t('작업 id {id}, 저장소 {storage}', { id: w.id, storage: storageLabelOf(w.storage) }) },
      kindIcon(kind),
      h('span', { class: 'work-name' }, w.title),
      w.archiveOf ? h('span', { class: 'work-imported' }, t('보관 작업')) : null,
      w.deletedAt ? h('span', { class: 'work-when', title: t('휴지통으로 옮긴 때: {at}', { at: whenText(w.deletedAt) }) }, workWhen(w.deletedAt)) : null,
    ),
    h('button', { type: 'button', class: 'btn', 'data-trash-restore': w.id, 'data-home-field': `restore:${w.id}`, disabled: busy, on: { click: () => restoreWork(w) } }, t('되살리기')),
    h('button', { type: 'button', class: 'btn danger', 'data-trash-purge': w.id, 'data-home-field': `purge:${w.id}`, disabled: busy, on: { click: () => purgeWork(w) } }, t('영구 삭제')),
  );
}

/** 확인 창의 줄: 저장소, 화면 수와 메모 수. */
const trashFacts = (v) => [t('저장소: {storage}', { storage: storageLabelOf(v.storage) }), t('화면 {screens}개, 메모 {memos}개', { screens: v.screens, memos: v.memos })];

/**
 * 작업을 휴지통으로 옮긴다. 코어가 준 확인(이름, 저장소, 화면 수, 메모 수, 보관 작업)을 보이고 사람이 고르면 옮긴다. 보관 작업이 있으면 함께
 * 옮길지 고르는 칸을 두고 기본은 함께다. 이 탭에 열린 작업은 이 화면이 코어에 붙어 있어 코어가 거절하므로(work_open) 묻기 전에 알린다.
 */
async function trashWork(w) {
  if (homeState.trashBusy) return;
  if (w.id === documentId) {
    await confirmDialog(t('이 탭에 열려 있는 작업이라 휴지통으로 옮기지 않습니다. 다른 작업을 연 뒤 다시 합니다.'), [w.title], { ok: t('확인'), noCancel: true, danger: false });
    return;
  }
  homeState.trashBusy = w.id;
  renderHome();
  try {
    const r = await api(`/api/documents/${encodeURIComponent(w.id)}/trash`, { method: 'POST', body: '{}' });
    if (r.ok === false) throw new Error(refusalText(r));
    const plan = r.plan;
    // 누가 열어 두었거나 AI 가 커서를 쥐었으면 묻지 않고 까닭을 보인다. 코어도 옮길 때 다시 본다
    if (plan.blocked) throw new Error(refusalText({ reason: plan.blocked.reason, details: plan.blocked }));
    const box = plan.archives.length ? h('input', { type: 'checkbox', checked: true, 'data-trash-with-archives': '' }) : null;
    const together = box ? h('label', { class: 'trash-archives' }, box, ' ', t('보관 작업도 함께 휴지통으로')) : null;
    const lines = [
      ...trashFacts(plan.document),
      ...plan.archives.map((a) => t('보관 작업: {title}(화면 {screens}개, 메모 {memos}개)', { title: a.title, screens: a.screens, memos: a.memos })),
      ...(homeData.features?.workExport ? [t('휴지통으로 옮기기 전에 파일로 남기려면 취소하고 이 줄의 내보내기 버튼을 누릅니다')] : []),
    ];
    const ok = await confirmDialog(t('"{title}" 작업을 휴지통으로 옮깁니다. 휴지통에서 되살릴 수 있습니다.', { title: plan.document.title }), lines, {
      ok: t('휴지통으로 옮기기'),
      ...(together ? { extra: together } : {}),
    });
    if (!ok) return;
    const withArchives = box ? box.checked : true;
    const done = await api(`/api/documents/${encodeURIComponent(w.id)}/trash`, { method: 'POST', body: JSON.stringify({ confirm: true, withArchives }) });
    if (done.ok === false) throw new Error(refusalText(done));
    setStatus(done.trashed.length > 1 ? t('휴지통으로 옮겼습니다: {title}(보관 작업 {count}개와 함께)', { title: w.title, count: done.trashed.length - 1 }) : t('휴지통으로 옮겼습니다: {title}', { title: w.title }));
    await refreshDocuments().catch(() => undefined);
  } catch (e) {
    setStatus(t('휴지통으로 옮기지 못했습니다: {message}', { message: e.message }), true);
    // 다른 화면이나 다른 컴퓨터가 먼저 옮겼거나 영구 삭제했을 수 있다. 목록을 다시 읽는다
    await refreshDocuments().catch(() => undefined);
  } finally {
    homeState.trashBusy = null;
    renderHome();
  }
}

/** 휴지통에서 되살린다. 함께 옮긴 보관 작업도 코어가 되살린다. */
async function restoreWork(w) {
  if (homeState.trashBusy) return;
  homeState.trashBusy = w.id;
  renderHome();
  try {
    const r = await api(`/api/documents/${encodeURIComponent(w.id)}/trash/restore`, { method: 'POST', body: '{}' });
    if (r.ok === false) throw new Error(refusalText(r));
    setStatus(r.restored.length > 1 ? t('되살렸습니다: {title}(보관 작업 {count}개와 함께)', { title: w.title, count: r.restored.length - 1 }) : t('되살렸습니다: {title}', { title: w.title }));
    await refreshDocuments().catch(() => undefined);
  } catch (e) {
    setStatus(t('되살리지 못했습니다: {message}', { message: e.message }), true);
    await refreshDocuments().catch(() => undefined);
  } finally {
    homeState.trashBusy = null;
    renderHome();
  }
}

/** 휴지통의 작업을 영구 삭제한다. 되돌릴 수 없다고 한 번 더 묻는다. 휴지통에 있는 그 작업의 보관 작업도 함께 지운다. */
async function purgeWork(w) {
  if (homeState.trashBusy) return;
  homeState.trashBusy = w.id;
  renderHome();
  try {
    const r = await api(`/api/documents/${encodeURIComponent(w.id)}/trash/purge`, { method: 'POST', body: '{}' });
    if (r.ok === false) throw new Error(refusalText(r));
    const plan = r.plan;
    const lines = [
      ...trashFacts(plan.document),
      ...plan.archives.map((a) => t('함께 지울 보관 작업: {title}', { title: a.title })),
      t('작업 폴더의 파일은 지우지 않습니다'),
    ];
    const ok = await confirmDialog(t('"{title}" 작업을 영구 삭제합니다. 되돌릴 수 없습니다.', { title: plan.document.title }), lines, { ok: t('영구 삭제') });
    if (!ok) return;
    const done = await api(`/api/documents/${encodeURIComponent(w.id)}/trash/purge`, { method: 'POST', body: JSON.stringify({ confirm: true }) });
    if (done.ok === false) throw new Error(refusalText(done));
    setStatus(t('영구 삭제했습니다: {title}', { title: w.title }));
    await refreshDocuments().catch(() => undefined);
  } catch (e) {
    setStatus(t('영구 삭제하지 못했습니다: {message}', { message: e.message }), true);
    await refreshDocuments().catch(() => undefined);
  } finally {
    homeState.trashBusy = null;
    renderHome();
  }
}
// ---- 작업 열기 목록의 휴지통 끝 ----

/** 원래 작업의 보관 작업을 펼치거나 접는다. 처음 화면을 다시 그릴 때까지만 기억한다. */
function toggleArchives(id) {
  homeState.openArchives ??= new Set();
  if (homeState.openArchives.has(id)) homeState.openArchives.delete(id);
  else homeState.openArchives.add(id);
  renderHome();
}

/** 원래 작업 아래의 보관 작업 줄(032 43.3절 3번). 원래 작업의 [보관 작업] 을 눌러 펼쳤을 때만 보인다. */
function archiveRowsView(w, q, archives) {
  if (!archives.length || !homeState.openArchives?.has(w.id)) return [];
  return archives.map((a) => {
    const row = workRowView(a, q, []);
    row.classList.add('archive-row');
    return row;
  });
}

/** 작업 한 줄. 종류 아이콘, 이름, 마지막으로 고친 때, 내보내기 버튼이다. id 와 저장소 이름은 줄에 쓰지 않고 title 에 둔다(032 35.2절 5번). */
function workRowView(w, q, archives = []) {
  const current = w.id === documentId;
  const at = homeData.legacy ? null : workAt(w);
  const exporting = homeState.exporting === w.id;
  const kind = homeData.legacy || !w.plugin ? null : homeKind(w.plugin) ?? { package: w.plugin, title: w.plugin.replace(/^.*\./, ''), icon: null };
  return h(
    'div',
    { class: `work-row${current ? ' current' : ''}`, role: 'listitem', 'data-work-row': w.id, ...(workMatches(w, q) ? {} : { hidden: true }) },
    h(
      'button',
      { type: 'button', class: 'work-open', 'data-work': w.id, 'data-home-field': `work:${w.id}`, title: t('작업 id {id}, 저장소 {storage}', { id: w.id, storage: storageLabelOf(w.storage) }), ...(current ? { 'aria-current': 'true' } : {}), on: { click: () => openWork(w.id) } },
      kindIcon(kind),
      h('span', { class: 'work-name' }, w.title),
      current ? h('span', { class: 'work-now' }, t('열림')) : null,
      w.importedAt ? h('span', { class: 'work-imported', 'data-work-imported': w.id, title: t('파일에서 가져온 작업입니다({at}). 다른 사람이 쓴 내용일 수 있습니다', { at: whenText(w.importedAt) }) }, t('가져온 작업')) : null,
      at ? h('span', { class: 'work-when', title: t('마지막으로 고친 때: {at}', { at: whenText(at) }) }, workWhen(at)) : null,
    ),
    // 보관 작업이 있으면 원래 작업의 줄에 펼치는 버튼을 둔다(032 43.3절 3번)
    archives.length
      ? h('button', { type: 'button', class: 'work-archives-toggle', 'data-work-archives': w.id, 'aria-expanded': String(Boolean(homeState.openArchives?.has(w.id))), title: t('보관 작업 보이기'), on: { click: () => toggleArchives(w.id) } }, homeState.openArchives?.has(w.id) ? '▾ ' : '▸ ', t('보관 작업'))
      : null,
    homeData.features?.workExport
      ? iconButton('export', exporting ? t('내보내는 중') : t('작업 내보내기(다른 컴퓨터나 다른 사람에게 줄 파일)'), () => exportWork(w), { 'aria-label': t('{title} 내보내기', { title: w.title }), 'data-work-export': w.id, 'data-home-field': `export:${w.id}`, disabled: exporting })
      : null,
    // 작업 폴더(work-folder.md 6절 2번, 15절 9번). 저장소 종류와 상관없이 모든 작업에 보인다(2절 17번, 18번)
    homeData.features?.workFolder
      ? iconButton('folder', t('작업 폴더(큰 파일과 폴더에 저장한 결과물을 두는 이 컴퓨터의 폴더)'), () => chooseWorkFolder(w.id), { 'aria-label': t('{title} 의 작업 폴더', { title: w.title }), 'data-work-folder': w.id, 'data-home-field': `folder:${w.id}` })
      : null,
    // 휴지통으로 옮기기(rawdev 2026-12-11). 이 컴퓨터의 사람 화면에만 있다. 휴지통에서 되살릴 수 있다
    trashUsable()
      ? iconButton('trash', t('휴지통으로 옮기기(휴지통에서 되살릴 수 있습니다)'), () => trashWork(w), {
          class: 'icon-btn danger',
          'aria-label': t('{title} 휴지통으로 옮기기', { title: w.title }),
          'data-work-trash': w.id,
          'data-home-field': `trash:${w.id}`,
          disabled: homeState.trashBusy === w.id,
        })
      : null,
  );
}

/**
 * 찾기 칸. 이름에 그 글이 든 줄만 남긴다. 칸을 다시 그리지 않고 줄만 숨긴다. 목록에는 고른 저장소 탭의 줄만 있으므로 찾기는 그 탭 안에서이고,
 * 탭에 붙은 수는 그 글이 든 작업 수로 바꾼다.
 */
function filterWorks() {
  const root = homeRoot();
  if (!root) return;
  const q = homeState.query.trim().toLowerCase();
  let any = false;
  for (const row of root.querySelectorAll('[data-work-row]')) {
    const w = homeData?.documents.find((x) => x.id === row.getAttribute('data-work-row'));
    const ok = Boolean(w) && workMatches(w, q);
    row.hidden = !ok;
    any ||= ok;
  }
  const { works } = homeWorks();
  for (const n of root.querySelectorAll('[data-home-storage-count]')) n.textContent = String(storageTabCount(works, n.getAttribute('data-home-storage-count'), q));
  root.querySelector('[data-home-nomatch]')?.toggleAttribute('hidden', !q || any);
  // 휴지통 칸도 찾는 글을 따른다. 줄을 숨기고 제목의 수를 바꾼다
  for (const row of root.querySelectorAll('[data-trash-row]')) {
    const w = homeData?.trash?.find((x) => x.id === row.getAttribute('data-trash-row'));
    row.hidden = !(w && workMatches(w, q));
  }
  const label = root.querySelector('[data-home-trash-label]');
  if (label) label.textContent = trashLabel(trashInTab(storageTabNow(storageTabNames(works))), q);
}

async function openWork(id) {
  closeHomeDialog(false);
  if (id === documentId) return;
  try {
    await openDocument(id);
  } catch (err) {
    setStatus(err.message, true);
  }
}

/**
 * 작업 하나를 결과물과 함께 파일 하나로 받는다(032 35.3절). 저장할 곳은 누른 직후에 먼저 묻는다(exportAll 과 같은 까닭). 그 창이 없는
 * 브라우저는 내려받기 폴더로 저장한다. 다른 사람에게 건네는 파일이라 무엇이 들었는지와 받는 사람이 넣는 방법을 상태 줄에 알린다.
 * 파일은 zip 묶음이다(rawdev 2026-11-25). 안내 파일(README.txt), 작업 파일(work.sqlite), 결과물을 보통 파일로 꺼낸 outputs/ 가 든다.
 */
async function exportWork(w) {
  if (homeState.exporting) return;
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  // 코어가 붙이는 파일 이름과 같은 모양이다(server.ts 의 fileNamePart)
  const part = w.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || t('작업');
  // 남에게 사본을 건네는 작업 묶음과 같은 사람이 다른 컴퓨터에서 이어 하는 묶음 가운데 고른다(draft_work_handoff.md 3절). 묶음의 저장할 곳은 고른 뒤에 묻는다
  const kind = await chooseExportKind();
  if (kind === null) return;
  if (kind === 'handoff') return exportHandoffWork(w, part, day);
  const target = await pickSaveFile(`aic-${part}-${day}.zip`, t('AIC 작업 파일'), { 'application/zip': ['.zip'] });
  if (target === 'cancel') return;
  // 보관 작업이 있으면 함께 담을지 묻는다(032 43.3절 4번). 담으면 묶음 안에 작업이 둘 들어간다
  const archiveWork = (homeData?.documents ?? []).find((d) => d.archiveOf === w.id);
  const withArchive = archiveWork
    ? await confirmDialog(t('보관 작업도 함께 담을까요?'), [archiveWork.title], { ok: t('함께 담기'), cancel: t('이 작업만'), danger: false })
    : false;
  const files = await api(`/api/documents/${encodeURIComponent(w.id)}/files`).catch(() => null);
  // 작업 폴더의 파일이 있으면 넣을지 묻는다(work-folder.md 10절 1번). 그 작업이 기록한 파일과 폴더에 쓴 결과 파일만이고, 함께 담는 보관 작업의 것도
  // 같은 folder/ 에 든다(보관 작업은 원래 작업의 폴더를 쓴다). 폴더의 다른 파일과 비밀 파일은 코어가 넣지 않는다
  const folderPaths = new Set();
  for (const id of [w.id, ...(withArchive ? [archiveWork.id] : [])]) {
    const [fl, ol] = await Promise.all([
      id === w.id ? files : api(`/api/documents/${encodeURIComponent(id)}/files`).catch(() => null),
      api(`/api/documents/${encodeURIComponent(id)}/outputs`).catch(() => null),
    ]);
    for (const f of fl?.files ?? []) if (f.location === 'folder' && f.path) folderPaths.add(f.path);
    for (const o of ol?.outputs ?? []) if (o.path) folderPaths.add(o.path);
  }
  const withFolder = folderPaths.size
    ? await confirmDialog(
        t('이 작업의 작업 폴더에는 작업이 기록한 파일 {count}개가 있습니다. 내보내는 파일에 넣을까요? 넣으면 받는 사람이 가져올 때 그 사람의 작업 폴더에 같은 경로로 풀립니다. 폴더의 다른 파일과 비밀 파일은 넣지 않습니다.', { count: folderPaths.size }),
        [...folderPaths].sort(),
        { ok: t('폴더 파일 넣기'), cancel: t('폴더 파일 빼기'), danger: false },
      )
    : false;
  // 큰 파일의 원본이 있으면 넣을지 먼저 묻는다(rawdev 2026-11-25). 파일 목록을 모르는 옛 코어면 묻지 않는다. 작업 폴더의 파일은 위에서 묻는다
  const large = (files?.files ?? []).filter((f) => f.large && f.original && (f.location ?? 'db') === 'db');
  let originals = false;
  if (large.length) {
    originals = await confirmDialog(
      t('이 작업에는 큰 파일의 원본 {count}개({size})가 있습니다. 내보내는 파일에 넣을까요? 빼면 받는 사람은 줄인 그림을 보고, 그 사람이 저장하는 파일에도 줄인 그림이 들어갑니다.', {
        count: large.length,
        size: sizeText(large.reduce((n, f) => n + f.bytes, 0)),
      }),
      large.map((f) => `${f.fileName} (${sizeText(f.bytes)})`),
      { ok: t('원본 넣기'), cancel: t('원본 빼기'), danger: false },
    );
  }
  homeState.exporting = w.id;
  renderHome();
  setStatus(t('내보낼 파일을 만드는 중입니다: {title}', { title: w.title }));
  try {
    const res = await fetch(`/api/documents/${encodeURIComponent(w.id)}/export?bundle=1${originals ? '&originals=1' : ''}${withArchive ? '&archive=1' : ''}${withFolder ? '&folder=1' : ''}`, {
      headers: { authorization: `Bearer ${key}` },
    });
    // 거절은 JSON 으로 온다
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('zip')) {
      const out = await res.json().catch(() => null);
      throw new Error(coreFailText(out, res));
    }
    const name = downloadName(res.headers.get('content-disposition')) ?? `aic-${part}-${day}.zip`;
    let title = w.title;
    try {
      title = decodeURIComponent(res.headers.get('x-aic-title') ?? '') || w.title;
    } catch {
      // 이름을 읽지 못하면 목록의 이름을 쓴다
    }
    const missing = Number(res.headers.get('x-aic-missing') ?? '0') || 0;
    const outputs = Number(res.headers.get('x-aic-outputs') ?? '0') || 0;
    const blob = await res.blob();
    if (target) {
      const out = await target.createWritable();
      await out.write(blob);
      await out.close();
    } else saveBlob(blob, name);
    const included = Number(res.headers.get('x-aic-originals') ?? '0') || 0;
    const left = Number(res.headers.get('x-aic-originals-left') ?? '0') || 0;
    // 작업 폴더의 파일(work-folder.md 10절 1번). 담은 수, 폴더에 없거나 바뀌어 담지 못한 수, 담지 않기로 한 수
    const folderIn = Number(res.headers.get('x-aic-folder') ?? '0') || 0;
    const folderSkipped = Number(res.headers.get('x-aic-folder-skipped') ?? '0') || 0;
    const folderLeft = Number(res.headers.get('x-aic-folder-left') ?? '0') || 0;
    const text =
      t('내보냈습니다: {title}. zip 파일 하나에 작업 파일, 안내 파일(README.txt), 결과물 파일 {outputs}개를 담았습니다. 작업 파일에는 지운 내용과 메모를 포함한 변경 기록이 모두 들어 있습니다. 받는 사람은 작업 목록 위의 가져오기 버튼으로 넣습니다.', { title, outputs }) +
      (included ? t(' 큰 파일의 원본 {count}개를 담았습니다.', { count: included }) : '') +
      (left ? t(' 큰 파일의 원본 {count}개는 담지 않았습니다.', { count: left }) : '') +
      (folderIn ? t(' 작업 폴더의 파일 {count}개를 담았습니다.', { count: folderIn }) : '') +
      (folderSkipped ? t(' 작업 폴더의 파일 {count}개는 폴더에 없거나, AIC 밖에서 바뀌었거나, 다른 컴퓨터에서 쓸 수 없는 이름이라 담지 못했습니다.', { count: folderSkipped }) : '') +
      (folderLeft ? t(' 작업 폴더의 파일 {count}개는 담지 않았습니다.', { count: folderLeft }) : '') +
      // 보관 작업을 함께 담았는지(032 43.3절 4번). 다른 저장소의 보관 작업은 한 파일에 담지 않는다
      (res.headers.get('x-aic-archive') === 'included' ? t(' 보관 작업도 함께 담았습니다.') : '') +
      (res.headers.get('x-aic-archive') === 'other_storage' ? t(' 보관 작업은 다른 저장소에 있어 담지 않았습니다. 그 작업은 따로 내보내세요.') : '');
    // 결과물이 가리키는데 저장소에 내용이 없어 담지 못한 것은 수를 알린다. 알림이 잘리지 않게 잘못된 것을 알리는 글로 보인다
    setStatus(missing > 0 ? t('{text} 저장소에 내용이 없어 담지 못한 결과물이 {missing}개 있습니다.', { text, missing }) : text, missing > 0);
  } catch (e) {
    setStatus(t('내보내지 못했습니다: {message}', { message: e.message }), true);
  } finally {
    homeState.exporting = null;
    renderHome();
  }
}

/** 작업 내보내기의 종류를 고르는 창. 'bundle'(남에게 건네는 사본), 'handoff'(다른 컴퓨터에서 이어 하기), 취소면 null 이다. */
async function chooseExportKind() {
  let kind = 'bundle';
  const option = (value, label, note) =>
    h(
      'label',
      { class: 'st-label' },
      h('input', { type: 'radio', name: 'export-kind', value, checked: value === kind, 'data-export-kind': value, on: { change: () => (kind = value) } }),
      ` ${label}`,
      h('div', { class: 'meta' }, note),
    );
  const ok = await confirmDialog(
    t('어떻게 내보낼까요?'),
    [],
    {
      ok: t('계속'),
      danger: false,
      extra: h(
        'div',
        null,
        option('bundle', t('다른 사람에게 사본 건네기'), t('작업 파일, 결과물 파일, 고른 원본과 작업 폴더의 기록된 파일을 담습니다. 받는 사람에게는 새 작업이 됩니다.')),
        option('handoff', t('다른 컴퓨터에서 이어 하기'), t('같은 사람이 다른 컴퓨터에서 같은 작업을 이어 하도록 작업 폴더 전체와 저장소 정보를 담습니다. 비밀 파일과 비밀번호는 넣지 않습니다. 데이터베이스 서버의 작업이면 호스트와 사용자 이름이 묶음에 들어갑니다.')),
      ),
    },
  );
  return ok ? kind : null;
}

/**
 * 다른 컴퓨터에서 이어 하기 묶음으로 저장한다(draft_work_handoff.md 3절, 5절). 묶음은 동영상 때문에 클 수 있어 메모리에 모으지 않고 고른 파일에 흘려 쓴다.
 * 저장할 곳을 고르는 창이 없는 브라우저는 명령을 알린다. 넣은 파일 수와 뺀 수, 묶음에 든 데이터베이스의 호스트와 사용자 이름을 알린다.
 */
async function exportHandoffWork(w, part, day) {
  const target = await pickSaveFile(`aic-${part}-handoff-${day}.zip`, t('다른 컴퓨터에서 이어 하기 묶음'), { 'application/zip': ['.zip'] });
  if (target === 'cancel') return;
  if (!target) {
    setStatus(t('이 브라우저는 저장할 곳을 고르는 창이 없어 큰 묶음을 저장하지 못합니다. 명령으로 만드세요: aic export {id} --handoff --out <파일>', { id: w.id }), true);
    return;
  }
  homeState.exporting = w.id;
  renderHome();
  setStatus(t('다른 컴퓨터에서 이어 할 묶음을 만드는 중입니다: {title}. 작업 폴더가 크면 시간이 걸립니다.', { title: w.title }));
  try {
    const res = await fetch(`/api/documents/${encodeURIComponent(w.id)}/export?handoff=1`, { headers: { authorization: `Bearer ${key}` } });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('zip') || !res.body) {
      const out = await res.json().catch(() => null);
      throw new Error(coreFailText(out, res));
    }
    const count = (name) => Number(res.headers.get(name) ?? '0') || 0;
    let storage = null;
    try {
      storage = JSON.parse(decodeURIComponent(res.headers.get('x-aic-handoff-storage') ?? ''));
    } catch {
      // 옛 코어
    }
    const out = await target.createWritable();
    // pipeTo 는 다 쓰면 파일을 닫는다
    await res.body.pipeTo(out);
    const left = [
      count('x-aic-handoff-secret') ? t('키나 비밀번호가 들 수 있는 파일 {count}개', { count: count('x-aic-handoff-secret') }) : '',
      count('x-aic-handoff-hidden-folders') ? t('점으로 시작하는 폴더(.git 같은 것) {count}개', { count: count('x-aic-handoff-hidden-folders') }) : '',
      count('x-aic-handoff-links') ? t('링크나 정션 {count}개', { count: count('x-aic-handoff-links') }) : '',
      count('x-aic-handoff-names') ? t('다른 컴퓨터에서 쓸 수 없는 이름의 파일 {count}개', { count: count('x-aic-handoff-names') }) : '',
    ].filter(Boolean);
    const text =
      t('다른 컴퓨터에서 이어 할 묶음을 저장했습니다: {title}.', { title: w.title }) +
      (res.headers.get('x-aic-handoff-folder') === '1'
        ? t(' 작업 폴더의 파일 {count}개({size})를 담았습니다.', { count: count('x-aic-handoff-files'), size: sizeText(count('x-aic-handoff-bytes')) })
        : t(' 이 컴퓨터에 작업 폴더가 정해지지 않아 폴더의 파일은 담지 않았습니다.')) +
      (left.length ? t(' 넣지 않은 것: {list}.', { list: left.join(', ') }) : '') +
      (storage && storage.kind !== 'sqlite'
        ? t(' 묶음에 데이터베이스의 호스트와 사용자 이름({user}@{host})이 들어 있고 비밀번호는 없습니다. 이 값을 보면 안 되는 사람에게는 건네지 마세요.', { user: storage.user, host: storage.host })
        : t(' SQLite 저장소의 작업이라 작업의 사본(work.sqlite)도 담았습니다.')) +
      t(' 다른 컴퓨터에서는 작업 목록 위의 가져오기 버튼으로 넣습니다.');
    setStatus(text);
  } catch (e) {
    setStatus(t('내보내지 못했습니다: {message}', { message: e.message }), true);
  } finally {
    homeState.exporting = null;
    renderHome();
  }
}

function toggleImport() {
  if (homeState.importing?.busy) return;
  homeState.importing = homeState.importing ? null : newImportState(defaultStorageName());
  renderHome();
}

/** 받은 파일을 끌어다 놓았다. 가져오기 칸을 그 파일로 열고 무엇을 넣을지 먼저 살펴본다(check=1). */
function dropImport(file) {
  if (!file || homeState.importing?.busy || !localScreen()) return;
  const state = newImportState(defaultStorageName());
  homeState.importing = state;
  // 이름으로는 뜻밖의 파일을 놓은 것만 먼저 알린다. 무엇을 가져올 수 있는지는 코어가 파일의 첫 바이트로 가린다
  if (!/\.(zip|sqlite|db)$/i.test(file.name)) {
    state.error = t('가져올 수 있는 파일은 .zip, .sqlite, .db 입니다. 놓은 파일: {name}', { name: file.name });
    renderHome();
    return;
  }
  state.file = file;
  runImport(state, true, () => renderHome());
}

/** 가져온 뒤. 들어온 작업이 하나면 바로 연다(작업을 파일로 건네받은 사람이 곧 고칠 수 있게, rawdev 2026-11-25). 둘 이상이면 목록에 보이기만 한다. */
async function homeImported(r) {
  refreshStorages();
  const one = r.works.length === 1 ? r.works[0] : null;
  if (one) {
    workDocs = [...workDocs.filter((d) => d.id !== one.id), { id: one.id, title: one.title, storage: r.handoff?.storage?.name ?? homeState.importing?.storage ?? defaultStorageName() }];
    homeState.importing = null;
    closeHomeDialog(false);
    try {
      await openDocument(one.id);
      // 묶음의 작업 폴더 파일을 푼 곳(work-folder.md 10절 2번)
      const placed = r.folder?.folders?.[0];
      noteAfterOpen(
        t('가져왔습니다: {title}', { title: one.title }) +
          (placed ? t(' 작업 폴더의 파일 {count}개를 {folder} 에 풀었습니다.', { count: r.folder.files, folder: placed.path }) : '') +
          // 다른 컴퓨터에서 이어 하기 묶음이 바꾼 파일의 원래 것(draft_work_handoff.md 6절)
          (r.handoff?.folder?.replaced ? t(' 원래 파일 {replaced}개는 {to} 로 옮겼습니다.', { replaced: r.handoff.folder.replaced, to: r.handoff.folder.replacedTo }) : '') +
          (r.handoff?.storage?.registered ? t(' 데이터베이스를 저장소 "{name}" 로 등록했습니다.', { name: r.handoff.storage.name }) : '') +
          (r.folder?.error ? t(' 작업 폴더를 정하지 못했습니다: {message}', { message: r.folder.error }) : ''),
      );
    } catch (e) {
      setStatus(e.message, true);
    }
  }
  await loadHome().catch(() => undefined);
}

/** 위쪽 줄의 지금 작업 버튼. 이름을 보이고 id 와 저장소는 title 에 둔다. 작업을 열지 않았으면 숨긴다(처음 화면이 주 화면에 있다). */
function updateWorkButton() {
  workOpenEl.hidden = !documentId;
  // 브라우저 탭 제목도 지금 작업의 이름을 따른다(rawdev 2026-12-16). 작업을 열지 않았으면 index.html 의 고정 제목이다
  if (!documentId) {
    document.title = t('AIC 개념 화면');
    return;
  }
  const d = workDocs.find((x) => x.id === documentId);
  const title = d?.title ?? documentId;
  workTitleEl.textContent = title;
  document.title = `${title} - AIC`;
  workOpenEl.title = t('작업 id {documentId}{v2}. 누르면 작업 목록을 엽니다', { documentId, v2: d?.storage ? t(', 저장소 {storage}', { storage: storageLabelOf(d.storage) }) : '' });
  workOpenEl.setAttribute('aria-label', t('지금 작업: {title}. 작업 목록 열기', { title }));
  updateWorkStorage(d ? (d.storage ?? defaultStorageName()) : null);
}

/**
 * 작업 이름 뒤의 저장소 표시(rawdev 2026-12-08). 저장소가 하나뿐이어도 늘 보인다. 저장소가 여럿인 줄 모를 때 헷갈리기 때문이다.
 * title 에는 종류와 위치를 둔다. SQLite 는 파일 경로, 서버 DB 는 서버와 DB 이름만이다. 사용자, 비밀번호, 접속 주소는 넣지 않는다.
 */
function updateWorkStorage(name) {
  workStorageEl.hidden = !name;
  if (!name) return;
  const label = storageLabelOf(name);
  workStorageEl.replaceChildren(lineIcon('database'), h('span', { class: 'work-storage-name' }, label));
  workStorageEl.title = workStorageTip(name, label);
  workStorageEl.setAttribute('data-work-storage', name);
}

/** 저장소 표시의 title. 폴더와 로그인은 이 컴퓨터의 사람 화면에만 오므로(server.ts handleStorages) 없으면 종류만 보인다. */
function workStorageTip(name, label) {
  const listed = storageList.find((x) => x.name === name);
  const s = listed ?? homeStorages().find((x) => x.name === name);
  if (!s) return t('저장소 {name}', { name: label });
  const kind = { sqlite: 'SQLite', postgres: 'PostgreSQL', mysql: 'MySQL', mssql: 'SQL Server' }[s.kind] ?? s.kind;
  const folder = s.folder ?? homeStorages().find((x) => x.name === name)?.folder ?? null;
  if (s.kind === 'sqlite' && folder) return t('저장소 {name}: SQLite 파일 {path}', { name: label, path: storageFilePath(folder) });
  if (listed?.login?.host && listed.login.database) return t('저장소 {name}: {kind}, 서버 {host}, 데이터베이스 {database}', { name: label, kind, host: listed.login.host, database: listed.login.database });
  return t('저장소 {name}: {kind}', { name: label, kind });
}

/** focus 가 'new' 면 첫 종류 아이콘에, 아니면 찾기 칸이나 지금 작업의 줄에 초점을 둔다. */
function focusHome(focus) {
  const root = homeRoot();
  if (!root) return;
  const el =
    focus === 'new'
      ? root.querySelector('[data-kind]')
      : root.querySelector('[data-home-field="query"]') ?? root.querySelector('.work-row.current [data-work]') ?? root.querySelector('[data-work]');
  el?.focus();
}

/** 작업을 연 뒤의 처음 화면 창. 위쪽 줄 바로 아래에 겹쳐 연다. */
function openHomeDialog(focus, opener) {
  homeOpener = opener ?? null;
  const top = document.querySelector('header')?.getBoundingClientRect().bottom ?? 36;
  homeDialog.style.paddingTop = `${Math.round(top) + 4}px`;
  homeDialog.hidden = false;
  workOpenEl.setAttribute('aria-expanded', 'true');
  renderHome();
  focusHome(focus);
  loadHome()
    .then(() => {
      if (!homeDialog.hidden && !homeBody.contains(document.activeElement)) focusHome(focus);
    })
    .catch((err) => setStatus(err.message, true));
}

/** restore 면 창을 연 버튼으로 초점을 돌린다. 작업을 열거나 만들며 닫을 때는 돌리지 않는다. */
function closeHomeDialog(restore = true) {
  if (homeDialog.hidden) return;
  homeDialog.hidden = true;
  homeDialog.classList.remove('drop-on');
  workOpenEl.setAttribute('aria-expanded', 'false');
  homeState.kind = null;
  homeState.error = '';
  if (restore) homeOpener?.focus();
  homeOpener = null;
}

const newWorkEl = document.getElementById('newWork');
/** 위쪽 줄의 + 버튼. 작업을 열지 않았으면 주 화면의 처음 화면에 있고, 열었으면 창을 연다. */
function newWorkClick() {
  if (!documentId) {
    showHome();
    focusHome('new');
  } else if (homeDialog.hidden) openHomeDialog('new', newWorkEl);
  else focusHome('new');
}

// 받은 파일(.zip, .sqlite, .db)을 처음 화면이나 작업 열기 창에 끌어다 놓으면 가져오기 칸이 그 파일로 열린다(032 35.3절). 끄는 동안 놓을 곳을
// 테두리로 보인다. 파일이 아닌 것을 끌 때는 아무것도 하지 않는다.
const draggingFiles = (ev) => Array.from(ev.dataTransfer?.types ?? []).includes('Files');
for (const zone of [homeEl, homeDialog]) {
  zone.addEventListener('dragenter', (ev) => {
    if (!draggingFiles(ev)) return;
    ev.preventDefault();
    zone.classList.add('drop-on');
  });
  zone.addEventListener('dragover', (ev) => {
    if (!draggingFiles(ev)) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
    zone.classList.add('drop-on');
  });
  zone.addEventListener('dragleave', (ev) => {
    if (!zone.contains(ev.relatedTarget)) zone.classList.remove('drop-on');
  });
  zone.addEventListener('drop', (ev) => {
    if (!draggingFiles(ev)) return;
    ev.preventDefault();
    zone.classList.remove('drop-on');
    dropImport(ev.dataTransfer.files?.[0]);
  });
}

workOpenEl.addEventListener('click', () => (homeDialog.hidden ? openHomeDialog('open', workOpenEl) : closeHomeDialog()));
document.getElementById('homeClose').addEventListener('click', () => closeHomeDialog());
closeOnBackdrop(homeDialog, () => closeHomeDialog());

guideOpenEl.addEventListener('click', () => {
  if (!guidePanel.hidden) closeGuide(true);
  else {
    openGuide();
    refreshGuide();
  }
});
document.getElementById('guideClose').addEventListener('click', () => closeGuide(true));
newWorkEl.addEventListener('click', newWorkClick);
document.getElementById('settingsOpen').addEventListener('click', openSettings);
document.getElementById('settingsClose').addEventListener('click', closeSettings);
closeOnBackdrop(settingsDialog, closeSettings);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !settingsDialog.hidden) closeSettings();
  else if (ev.key === 'Escape' && !homeDialog.hidden && startDialog.hidden) closeHomeDialog();
});

// 중개기 표시(띠), 접은 띠의 위쪽 줄 표시, 머리줄의 기록 버튼(relay.md 6절, 7절). 그리는 함수는 위의 "중개기" 칸에 있다
const relayBarEl = document.getElementById('relayBar');
const relayMarksEl = document.getElementById('relayMarks');
const relayLogBtn = document.getElementById('relayLogOpen');
relayLogBtn.addEventListener('click', () => openRelayLog());

start();
