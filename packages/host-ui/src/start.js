// 시작 창(start-app.md). 바탕 화면의 AIC 아이콘이 연다. 쓸 AI 앱과 대화를 고르면 코어가 그 앱을 열고, AI 가 start_work 를 부르면 작업 화면으로 간다.
// 화면은 앱의 이름만 보내고 여는 주소는 코어가 만든다. 글은 모두 t() 를 지나고 영어는 start-lang-en.js 에 있다.
'use strict';
// 작업 화면(host.js)과 같은 이름이라, 이 창에서 작업 화면으로 넘어가도 접속 구분자가 이어진다
const KEY_NAME = 'aic-key';
const DOC_NAME = 'aic-document';
const POLL_MS = 1500;
/** 이만큼 연결되지 않으면 확인할 것을 보인다. */
const SLOW_MS = 60_000;
const MOVE_MS = 1200;
const NAMES = { claude: 'Claude', chatgpt: 'ChatGPT' };
const DOWNLOADS = { claude: 'https://claude.com/download', chatgpt: 'https://chatgpt.com/download/' };

let language = 'ko';
function t(text, values = {}) {
  const found = language === 'en' ? (globalThis.AIC_START_EN?.[text] ?? text) : text;
  return found.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all);
}

const hash = /^#key=([^&]+)/.exec(location.hash);
if (hash) {
  sessionStorage.setItem(KEY_NAME, hash[1]);
  // 주소와 방문 기록에 접속 구분자를 남기지 않는다
  history.replaceState(null, '', location.pathname);
}
const key = sessionStorage.getItem(KEY_NAME);

const main = document.querySelector('#main');
const stopButton = document.querySelector('#stop');
document.querySelector('#logo').src = document.querySelector('link[rel="icon"]').href;

/** 코어가 준 것(GET /api/launch, /state)과 사람이 고른 것. */
let core = null;
let choice = null;
let ended = null;
let moving = false;
const newPanel = () => ({ way: 'new', since: null, waitAt: null, opened: null, sending: null, sent: null, registering: false, registered: null, output: null, chats: null, error: null, copied: false });
const panels = { claude: newPanel(), chatgpt: newPanel() };

async function api(path, body) {
  const res = await fetch(`/api/launch${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) throw Object.assign(new Error(data.summary ?? data.message ?? data.error ?? `HTTP ${res.status}`), { reason: data.reason, status: res.status });
  return data;
}

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const order = () => (choice === 'both' ? ['claude', 'chatgpt'] : choice ? [choice] : []);
const usable = (what) => (what === 'both' ? ['claude', 'chatgpt'] : [what]).every((app) => core.apps[app].installed);
/** 이 창을 연 뒤에(둘째 앱은 차례가 온 뒤에) start_work 를 불렀는가. */
function connected(app) {
  const c = core.connected[app];
  return c && panels[app].since !== null && c.at > panels[app].since ? c : null;
}
/** 둘을 고른 창을 새로 열기 전부터 일하고 있는 대화. 사람이 고르면 새로 시작하지 않고 그대로 쓴다. 둘째 앱은 첫 앱과 같은 작업에 있을 때만이다. */
function already(app) {
  const c = core.connected[app];
  const shared = sharedWork(app);
  return choice === 'both' && c?.open && c.work && (shared === undefined || shared?.id === c.work.id) ? c : null;
}
function keep(app) {
  const c = already(app);
  if (c) panels[app].since = c.at - 1;
  follow();
  render();
}
/** 둘째 앱이 들어올 작업. 첫 앱이 아직 작업을 열지 않았으면 null 이다. 앱 하나면 언제나 undefined 다. */
function sharedWork(app) {
  const [first] = order();
  return app === first ? undefined : (connected(first)?.work ?? null);
}
const lineOf = (app) => sharedWork(app)?.line ?? core.line;

function choose(what) {
  if (choice !== what) {
    choice = what;
    for (const app of Object.keys(panels)) panels[app] = newPanel();
    api('/choice', { choice: what }).catch(() => undefined);
  }
  follow();
  render();
}

/** 앱마다 기다리기 시작한 때를 적고, 앱 하나면 연결된 뒤 작업 화면으로 간다. */
function follow() {
  for (const app of order()) if (panels[app].since === null && sharedWork(app) !== null) panels[app].since = core.now;
  // 앱 하나면 이 창이 작업 화면이 된다. 알림을 듣고 있으면 그 앱의 start_work 가 화면을 하나 더 열지 않는다. 둘이면 작업 화면이 따로 열려야 한다
  if (choice && choice !== 'both') listen(choice);
  else listening?.ctl.abort();
  if (choice && choice !== 'both' && !moving) {
    const c = connected(choice);
    if (c) {
      moving = true;
      setTimeout(() => goToWork(c.work), MOVE_MS);
    }
  }
}

let listening = null;
async function listen(app) {
  if (listening?.app === app) return;
  listening?.ctl.abort();
  const ctl = new AbortController();
  const mine = (listening = { app, ctl });
  try {
    const res = await fetch(`/api/events?start=${app}`, { headers: { authorization: `Bearer ${key}` }, signal: ctl.signal });
    const reader = res.body.getReader();
    while (!(await reader.read()).done);
  } catch {
    // 끊기면 다음 확인 때 다시 듣는다
  } finally {
    if (listening === mine) listening = null;
  }
}

function rememberWork(work) {
  if (work) sessionStorage.setItem(DOC_NAME, work.id);
}
function goToWork(work) {
  rememberWork(work);
  location.assign('/');
}
/** 새 창은 이 창의 sessionStorage 를 물려받는다. */
function openWorkWindow(work) {
  rememberWork(work);
  window.open('/', '_blank');
}

async function openChat(app) {
  const p = panels[app];
  p.error = null;
  try {
    const work = sharedWork(app);
    const r = await api('/open', { app, ...(work ? { document: work.id } : {}) });
    p.opened = r.opened;
    p.waitAt = Date.now();
  } catch (e) {
    p.error = e.message;
  }
  render();
}

/** 고른 대화에 시작하는 말을 넣는다. to 는 열려 있는 대화의 { ref } 나 전에 쓰던 대화의 { chat } 이다. */
async function sendTo(app, to) {
  const p = panels[app];
  if (p.sending) return;
  Object.assign(p, { sending: to.ref ?? to.chat, sent: null, opened: null, error: null });
  render();
  const { way } = p;
  const work = sharedWork(app);
  const r = await api('/send', { app, ...to, ...(work ? { document: work.id } : {}) }).catch((e) => ({ failed: e }));
  p.sending = null;
  // 기다리는 사이에 다른 앱이나 다른 방법을 골랐다
  if (panels[app] !== p || p.way !== way) return render();
  if (['launch_chat', 'launch_work'].includes(r.failed?.reason)) {
    // 그사이 닫힌 대화나 없어진 작업이다
    if (to.chat) await loadChats(app);
    else await api('/state').then((s) => Object.assign(core, s), () => undefined);
    p.error ??= t('그 대화나 작업을 찾지 못해 넣지 않았습니다. 목록을 새로 불러왔으니 다시 골라 주세요.');
  } else if (r.failed) p.error = t('AIC 의 답을 받지 못했습니다. 글이 이미 들어갔을 수 있으니 그 대화를 먼저 확인해 주세요.');
  else {
    p.sent = r.sent;
    p.opened = r.opened ?? null;
    if (r.sent !== 'not_sent') p.waitAt = Date.now();
  }
  render();
}

async function register(app) {
  const p = panels[app];
  Object.assign(p, { registering: true, output: null, error: null });
  render();
  try {
    const r = await api('/register', { app });
    core.apps = r.apps;
    p.registered = r.registered;
    if (!r.registered) p.output = r.output;
  } catch (e) {
    p.error = e.message;
  }
  p.registering = false;
  render();
}

async function loadChats(app) {
  const p = panels[app];
  Object.assign(p, { chats: 'loading', error: null });
  render();
  try {
    p.chats = (await api('/codex-chats')).chats;
  } catch {
    // 이 방법을 다시 고르면 또 읽는다
    p.chats = null;
    p.error = t('전에 쓰던 대화를 읽지 못했습니다. {name} 에서 그 대화를 직접 열고 위의 한 줄을 보내세요. 다른 방법을 눌렀다가 이 방법을 다시 고르면 또 찾습니다.', { name: NAMES[app] });
  }
  render();
}

async function copy(app) {
  const p = panels[app];
  try {
    await navigator.clipboard.writeText(lineOf(app));
    p.copied = true;
    setTimeout(() => {
      p.copied = false;
      render();
    }, 2000);
  } catch {
    // 복사하지 못하면 사람이 글을 골라 복사한다. 한 번 누르면 모두 골라진다
  }
  p.waitAt ??= Date.now();
  render();
}

function when(iso) {
  return iso ? new Intl.DateTimeFormat(language, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) : '';
}

function lineBox(app) {
  return h('div', { class: 'line' }, h('code', {}, lineOf(app)), h('button', { type: 'button', id: `copy-${app}`, onclick: () => copy(app) }, panels[app].copied ? t('복사했습니다') : t('복사')));
}

/** 고른 대화에 넣은 결과. */
function sentView(app) {
  const p = panels[app];
  const name = NAMES[app];
  const good = (text) => h('p', { id: `sent-${app}` }, text);
  const bad = (text) => h('p', { id: `sent-${app}`, class: 'warn' }, text);
  if (p.sending) return good(t('그 대화에 시작하는 말을 넣는 중입니다.'));
  if (p.sent === 'sent') return good(t('그 대화에 시작하는 말을 넣었습니다.'));
  if (p.sent === 'started') return good(t('그 대화가 AIC 를 시작했습니다.'));
  if (p.sent === 'already') return good(t('조금 전에 시작하는 말을 넣어 다시 넣지 않았습니다.'));
  if (p.sent === 'queued') return good(t('그 대화에 시작하는 말을 넣었습니다. 대화가 답하지 않으면 {name} 에서 그 대화를 열어 보세요.', { name }));
  if (p.sent === 'waiting') return good(t('아직 넣지 못했습니다. 그 대화가 먼저 온 알림을 받으면 AIC 가 이어서 넣습니다. 급하면 아래 한 줄을 직접 보내세요.'));
  if (p.sent === 'not_sent') return bad(t('{name} 의 그 대화에 닿지 못해 넣지 않았습니다. 아래 한 줄을 그 대화에 직접 보내세요.', { name }));
  if (p.sent === 'unsure') return bad(t('넣었는지 확인하지 못했습니다. 두 번 들어갈 수 있으니 그 대화를 먼저 보고, 글이 없으면 아래 한 줄을 보내세요.'));
  return null;
}

function wayView(app) {
  const p = panels[app];
  const name = NAMES[app];
  const line = (text) => [h('p', {}, text), lineBox(app)];
  if (p.way === 'new') {
    if (core.apps[app].route === null) return line(t('{name} 에서 새 대화를 열고 아래 한 줄을 보내세요.', { name }));
    return [
      h('p', {}, t('{name} 가 새 대화로 열리고 시작하는 말이 채워집니다. 보내기는 직접 누르세요.', { name })),
      h('p', {}, h('button', { type: 'button', class: 'primary', id: `open-${app}`, onclick: () => openChat(app) }, t('{name} 에서 새 대화 열기', { name }))),
      p.opened === false && h('p', { class: 'warn' }, t('앱을 열지 못했습니다. {name} 를 직접 열고 아래 한 줄을 보내세요.', { name })),
      p.opened !== false && h('p', { class: 'muted' }, t('글이 채워지지 않으면 이 한 줄을 복사해 보내세요.')),
      lineBox(app),
    ];
  }
  if (p.way === 'open') {
    const chats = core.chats.filter((c) => c.app === app);
    return [
      chats.length === 0
        ? h('p', { class: 'muted' }, t('지금 열려 있는 대화 가운데 AIC 를 쓴 것이 없습니다. 다른 대화에서도 아래 한 줄을 보내면 됩니다.'))
        : [chats.some((c) => c.ref) && h('p', {}, t('시작할 대화를 누르면 그 대화에 시작하는 말이 들어갑니다.')), h('ul', { class: 'chats' }, chats.map((c) => {
          const row = [h('span', { class: 'name' }, `${c.name ?? (c.number ? `${name} ${c.number}` : name)}, ${t('작업')}: ${c.work}`), h('span', { class: 'when' }, c.ref ? when(c.lastAt) : t('직접 보내기'))];
          return c.ref ? h('li', {}, h('button', { type: 'button', id: `send-${c.ref}`, disabled: p.sending !== null, onclick: () => sendTo(app, { ref: c.ref }) }, row)) : h('li', { class: 'plain' }, row);
        }))],
      sentView(app),
      line(chats.some((c) => c.ref) ? t('다른 대화에서 하려면 아래 한 줄을 직접 보내세요.') : t('쓰려는 대화에 아래 한 줄을 보내세요.')),
    ].flat();
  }
  if (app === 'claude') return line(t('Claude 에서 그 대화를 직접 열고 아래 한 줄을 보내세요.'));
  return [
    p.chats === 'loading' && h('p', { class: 'muted' }, t('전에 쓰던 대화를 찾는 중입니다.')),
    Array.isArray(p.chats) && p.chats.length === 0 && h('p', { class: 'muted' }, t('전에 쓰던 대화를 찾지 못했습니다.')),
    Array.isArray(p.chats) && p.chats.length > 0 && [
      h('p', {}, t('이어서 쓸 대화를 누르면 시작하는 말이 들어가고 {name} 에서 그 대화가 열립니다.', { name })),
      h('ul', { class: 'chats' }, p.chats.map((c) => h('li', {}, h('button', { type: 'button', id: `chat-${c.id}`, disabled: p.sending !== null, onclick: () => sendTo(app, { chat: c.id }) }, h('span', { class: 'name' }, c.title || t('제목 없는 대화')), h('span', { class: 'when' }, when(c.updatedAt)))))),
    ],
    sentView(app),
    p.opened === false && h('p', { class: 'warn' }, t('앱을 열지 못했습니다. {name} 에서 그 대화를 직접 여세요.', { name })),
    line(t('대화에 글이 들어가지 않으면 아래 한 줄을 직접 보내세요.')),
  ].flat(2);
}

function statusView(app) {
  const p = panels[app];
  const name = NAMES[app];
  const c = connected(app);
  if (c) return h('p', { class: 'status good' }, choice === 'both' ? t('{name} 가 연결되었습니다.', { name }) : t('{name} 가 연결되었습니다. 작업 화면으로 갑니다.', { name }));
  if (p.waitAt === null) return null;
  return h(
    'div',
    { class: 'status' },
    h('p', {}, t('{name} 의 연결을 기다리는 중입니다.', { name })),
    Date.now() - p.waitAt >= SLOW_MS && [
      h('p', { class: 'warn' }, t('아직 연결되지 않았습니다. 아래를 확인해 보세요.')),
      h('ul', {}, [t('{name} 에서 시작하는 말을 보냈나요?', { name }), t('{name} 를 완전히 끈 뒤 다시 켰나요? AIC 를 연결하기 전에 켜 둔 앱은 AIC 를 모릅니다.', { name }), t('{name} 가 AIC 도구를 써도 되는지 물으면 허락했나요?', { name })].map((x) => h('li', {}, x))),
      h('p', {}, h('button', { type: 'button', id: `again-${app}`, onclick: () => register(app) }, p.registering ? t('연결하는 중입니다') : t('AIC 다시 연결하기'))),
    ],
  );
}

function panelView(app, n) {
  const p = panels[app];
  const name = NAMES[app];
  const both = choice === 'both';
  const title = h('h2', {}, both ? `${n}. ${name}` : name);
  const trouble = [p.error && h('p', { class: 'warn' }, p.error), p.output && [h('p', { class: 'warn' }, t('AIC 를 연결하지 못했습니다. 아래 글을 AI 대화창에 붙여 넣고 도와 달라고 하면 됩니다.')), h('pre', {}, p.output)]].flat();
  const c = connected(app);
  if (c) return h('section', { 'data-app': app }, title, statusView(app), both && c.work && h('p', {}, `${t('작업')}: ${c.work.title}`), both && h('p', {}, h('button', { type: 'button', id: `work-${app}`, onclick: () => openWorkWindow(connected(app)?.work) }, t('작업 화면 열기'))));
  if (!core.apps[app].registered) {
    return h(
      'section',
      { 'data-app': app },
      title,
      h('p', {}, t('{name} 에 AIC 를 아직 연결하지 않았습니다. 한 번만 연결하면 됩니다.', { name })),
      h('p', {}, h('button', { type: 'button', class: 'primary', id: `register-${app}`, disabled: p.registering, onclick: () => register(app) }, p.registering ? t('연결하는 중입니다') : t('연결하기'))),
      trouble,
    );
  }
  const restart = p.registered && h('p', { class: 'warn' }, t('연결했습니다. {name} 가 켜져 있으면 완전히 끈 뒤 다시 켜세요. 그래야 {name} 가 AIC 를 알아봅니다.', { name }));
  if (sharedWork(app) === null) {
    const first = order()[0];
    const text = connected(first) ? t('작업 화면에서 작업을 고르거나 새로 만들면 여기서 {name} 를 시작할 수 있습니다.', { name }) : t('{first} 가 작업을 연 뒤에 시작합니다. 그래야 둘이 같은 작업에서 만납니다.', { first: NAMES[first] });
    return h('section', { 'data-app': app, class: 'off' }, title, restart, h('p', {}, text));
  }
  const now = already(app);
  const way = (id, text) =>
    h('label', {}, h('input', { type: 'radio', name: `way-${app}`, id: `way-${app}-${id}`, checked: p.way === id, onchange: () => {
      p.way = id;
      Object.assign(p, { opened: null, sent: null, error: null });
      if (id === 'earlier' && app === 'chatgpt' && p.chats === null) loadChats(app);
      else render();
    } }), text);
  return h(
    'section',
    { 'data-app': app },
    title,
    restart,
    now && [h('p', {}, t('{name} 가 이미 작업을 하고 있습니다: {work}', { name, work: now.work.title })), h('p', {}, h('button', { type: 'button', id: `keep-${app}`, onclick: () => keep(app) }, t('그 대화로 계속하기')))],
    h('h3', { id: `ways-${app}` }, t('어느 대화에서 할까요?')),
    h('div', { class: 'ways', role: 'radiogroup', 'aria-labelledby': `ways-${app}` }, way('new', t('새 대화')), way('open', t('지금 열려 있는 대화')), way('earlier', t('전에 쓰던 대화'))),
    h('div', { class: 'how' }, wayView(app)),
    trouble,
    statusView(app),
  );
}

function cardView(what, text) {
  const off = !usable(what);
  return h(
    'div',
    { class: 'card' },
    h('button', { type: 'button', id: `pick-${what}`, 'aria-pressed': String(choice === what), disabled: off, onclick: () => choose(what) }, text),
    off && what !== 'both' && h('span', { class: 'muted' }, `${t('이 컴퓨터에 없습니다.')} `, h('a', { href: DOWNLOADS[what], target: '_blank', rel: 'noopener noreferrer' }, t('받는 곳'))),
    off && what === 'both' && h('span', { class: 'muted' }, t('두 앱이 모두 있어야 합니다.')),
  );
}

let shown = '';
function render() {
  if (ended) {
    stopButton.hidden = true;
    main.replaceChildren(h('h2', {}, ended.title), h('p', {}, ended.text));
    return;
  }
  if (!core) return;
  const last = order().at(-1);
  const view = h(
    'div',
    {},
    h('h2', {}, t('어떤 AI 앱을 쓸까요?')),
    h('div', { class: 'cards' }, cardView('claude', NAMES.claude), cardView('chatgpt', NAMES.chatgpt), cardView('both', t('둘 다'))),
    order().map((app, i) => panelView(app, i + 1)),
    choice === 'both' && connected(last) && h('p', { id: 'discuss' }, t('둘 다 준비되었습니다. 토론하게 하려면 한쪽 대화에서 토론하자고 말한 뒤 작업 화면에서 [시작] 을 누르세요.')),
  );
  // 바뀐 것이 없으면 다시 그리지 않는다. 고른 글과 커서가 풀리지 않는다
  if (view.innerHTML === shown) return;
  shown = view.innerHTML;
  const focused = document.activeElement?.id;
  const scroll = main.querySelector('.chats')?.scrollTop ?? 0;
  main.replaceChildren(...view.childNodes);
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
  const list = main.querySelector('.chats');
  if (list) list.scrollTop = scroll;
}

function end(title, text) {
  ended = { title, text };
  listening?.ctl.abort();
  render();
}

let misses = 0;
async function poll() {
  if (ended || moving) return;
  try {
    Object.assign(core, await api('/state'));
    misses = 0;
    follow();
    render();
  } catch (e) {
    // 저장소를 읽지 못한 것처럼 코어가 답한 오류(5xx)는 꺼진 것이 아니다
    misses = e.status >= 500 ? 0 : misses + 1;
    if (misses >= 3) return end(t('AIC 가 꺼져 있습니다'), t('다시 쓰려면 AIC 아이콘을 두 번 누르세요. 이 창은 닫아도 됩니다.'));
  }
  setTimeout(poll, POLL_MS);
}

async function stop() {
  try {
    const res = await fetch('/api/stop', { method: 'POST', headers: { authorization: `Bearer ${key}` } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    end(t('AIC 를 껐습니다'), t('다시 쓰려면 AIC 아이콘을 두 번 누르세요. 이 창은 닫아도 됩니다.'));
  } catch (e) {
    ask(t('AIC 를 끄지 못했습니다. {why}', { why: e.message }), [[t('닫기'), () => undefined]]);
  }
}

function ask(text, buttons) {
  const dialog = document.querySelector('#ask');
  dialog.replaceChildren(
    h('p', {}, text),
    h('div', { class: 'row' }, buttons.map(([label, run, id]) => h('button', { type: 'button', id, onclick: () => {
      dialog.close();
      run();
    } }, label))),
  );
  if (!dialog.open) dialog.showModal();
}

stopButton.addEventListener('click', async () => {
  // 누른 때의 상태를 다시 묻는다
  const busy = await api('/state').then((s) => s.busy, () => core.busy);
  if (!busy.discussion && !busy.writing) return stop();
  ask(busy.discussion ? t('AI 들이 토론하는 중입니다. 지금 끄면 토론이 멈춥니다. 그래도 끌까요?') : t('AI 가 작업을 고치는 중입니다. 지금 끄면 고치던 것이 저장되지 않을 수 있습니다. 그래도 끌까요?'), [
    [t('그대로 두기'), () => undefined, 'keep'],
    [t('AIC 끄기'), stop, 'stop-now'],
  ]);
});

async function begin() {
  if (key) {
    const s = await fetch('/api/settings', { headers: { authorization: `Bearer ${key}` } }).then((r) => (r.ok ? r.json() : null), () => null);
    language = s?.language ?? 'ko';
  } else language = navigator.language.toLowerCase().startsWith('ko') ? 'ko' : 'en';
  document.documentElement.lang = language;
  document.title = t('AIC 시작');
  document.querySelector('#title').textContent = t('AIC 시작');
  stopButton.textContent = t('AIC 끄기');
  document.documentElement.classList.remove('lang-wait');
  if (!key) return end(t('이 창은 AIC 아이콘으로 엽니다'), t('AIC 아이콘을 두 번 누르거나 aic app 명령을 실행하세요.'));
  main.replaceChildren(h('p', { class: 'muted' }, t('AI 앱을 찾는 중입니다.')));
  try {
    core = await api('');
  } catch (e) {
    return end(t('AIC 에 연결하지 못했습니다'), e.message);
  }
  stopButton.hidden = false;
  if (core.choice && usable(core.choice)) choice = core.choice;
  follow();
  render();
  setTimeout(poll, POLL_MS);
}
begin();
