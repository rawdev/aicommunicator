// 관리 창(start-app.md). 바탕 화면의 AIC 아이콘이 연다. AIC 가 켜져 있는지 보이고, 작업 화면을 열고, AIC 를 다시 켜고 끈다.
// 글은 모두 t() 를 지나고 영어는 start-lang-en.js 에 있다.
'use strict';
// 작업 화면(host.js)과 같은 이름이라, 이 창에서 연 작업 화면에 접속 구분자가 이어진다
const KEY_NAME = 'aic-key';
const POLL_MS = 1500;
/** 이만큼 지나도 돌아오지 않으면 켜지지 않았다고 한다. 그 뒤에도 계속 본다. */
const SLOW_MS = 30_000;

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
document.querySelector('#logo').src = document.querySelector('link[rel="icon"]').href;

/** 코어가 준 상태(GET /api/launch/state). */
let core = null;
/** AIC 가 켜져 있지 않을 때 보일 것. null 이면 켜져 있다. */
let away = null;

async function api(path, method = 'GET') {
  const res = await fetch(path, { method, headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw Object.assign(new Error(data.summary ?? data.error ?? `HTTP ${res.status}`), { status: res.status });
  return data;
}
const state = () => api('/api/launch/state');
/** 지금 답하는 코어의 프로세스 번호. 답하지 않으면 null 이다. */
const pid = () => api('/api/process').then((r) => r.pid, () => null);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined) el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== false));
  return el;
}

let shown = '';
function render() {
  const view = away
    ? h('div', {}, h('h2', { class: away.waiting ? null : 'off' }, away.title), h('p', {}, away.text))
    : h(
        'div',
        {},
        h('h2', { class: 'on' }, t('AIC 가 켜져 있습니다')),
        core.version && h('p', { class: 'muted' }, t('버전 {version}', { version: core.version })),
        h(
          'div',
          { class: 'buttons' },
          h('button', { type: 'button', class: 'primary', id: 'screen', onclick: () => window.open('/', '_blank') }, t('AIC 화면 열기')),
          core.restart && h('button', { type: 'button', id: 'restart', onclick: () => press(restart, 'restart') }, t('다시 켜기')),
          h('button', { type: 'button', id: 'stop', onclick: () => press(stop, 'stop') }, t('끄기')),
        ),
        h('p', { class: 'muted' }, t('이 창을 닫아도 AIC 는 켜져 있습니다.')),
      );
  // 바뀐 것이 없으면 다시 그리지 않는다. 누르던 버튼과 커서가 풀리지 않는다
  if (view.innerHTML === shown) return;
  shown = view.innerHTML;
  const focused = document.activeElement?.id;
  main.replaceChildren(...view.childNodes);
  if (focused) document.getElementById(focused)?.focus();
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

let pressing = false;
/** 토론이 돌거나 AI 가 고치는 중이면 먼저 묻는다. */
async function press(run, what) {
  // 두 번 누른 것은 한 번만 보낸다
  if (pressing || away) return;
  pressing = true;
  // 누른 때의 상태를 다시 묻는다
  const busy = await state().then((s) => s.busy, () => core.busy);
  if (!busy.discussion && !busy.writing) await run();
  pressing = false;
  if (!busy.discussion && !busy.writing) return;
  const text =
    what === 'stop'
      ? busy.discussion ? t('AI 들이 토론하는 중입니다. 지금 끄면 토론이 멈춥니다. 그래도 끌까요?') : t('AI 가 작업을 고치는 중입니다. 지금 끄면 고치던 것이 저장되지 않을 수 있습니다. 그래도 끌까요?')
      : busy.discussion ? t('AI 들이 토론하는 중입니다. 다시 켜는 동안 토론이 멈춥니다. 그래도 다시 켤까요?') : t('AI 가 작업을 고치는 중입니다. 지금 다시 켜면 고치던 것이 저장되지 않을 수 있습니다. 그래도 다시 켤까요?');
  ask(text, [
    [t('그대로 두기'), () => undefined, 'keep'],
    [what === 'stop' ? t('끄기') : t('다시 켜기'), run, 'go'],
  ]);
}

async function stop() {
  const before = await pid();
  try {
    await api('/api/stop', 'POST');
  } catch (e) {
    return ask(t('AIC 를 끄지 못했습니다. {why}', { why: e.message }), [[t('닫기'), () => undefined, 'close']]);
  }
  void leave({ title: t('AIC 를 껐습니다'), text: t('다시 켜려면 바탕 화면의 AIC 아이콘을 두 번 누르세요. 이 창은 닫아도 됩니다.') }, before);
}

async function restart() {
  const before = await pid();
  try {
    // 앞의 코어의 번호를 모르면 새 코어가 켜졌는지 가릴 수 없다
    if (before === null) throw new Error(t('AIC 가 답하지 않습니다.'));
    await api('/api/restart', 'POST');
  } catch (e) {
    return ask(t('AIC 를 다시 켜지 못했습니다. {why}', { why: e.message }), [[t('닫기'), () => undefined, 'close']]);
  }
  void leave({ title: t('다시 켜는 중입니다'), text: t('AIC 가 다시 켜지면 이 창이 스스로 돌아옵니다.'), waiting: true }, before);
}

/** AIC 가 없는 화면을 보이고, 다른 프로세스의 코어가 답하면 이 창을 새로 읽는다. 새 버전이면 창의 파일도 새것이 된다. */
async function leave(what, before) {
  away = what;
  document.querySelector('#ask').close();
  render();
  const since = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, away.waiting ? 500 : POLL_MS));
    const now = await pid();
    if (now !== null && now !== before) return location.reload();
    if (away.waiting && Date.now() - since >= SLOW_MS) {
      away = { title: t('AIC 가 30초 안에 켜지지 않았습니다'), text: t('바탕 화면의 AIC 아이콘을 두 번 눌러 켜 보세요. 켜지지 않은 까닭은 데이터 폴더의 core.log 끝에 있습니다. AIC 가 켜지면 이 창이 스스로 돌아옵니다.') };
      render();
    }
  }
}

let misses = 0;
async function poll() {
  if (away) return;
  try {
    core = await state();
    misses = 0;
    if (!away) render();
  } catch (e) {
    // 저장소를 읽지 못한 것처럼 코어가 답한 오류(5xx)는 꺼진 것이 아니다
    misses = e.status >= 500 ? 0 : misses + 1;
    // 플러그인을 바꿔 같은 프로세스에서 다시 켜는 때에도 잠깐 답하지 않으므로, 어느 코어든 답하면 돌아온다
    if (misses >= 3 && !away) return leave({ title: t('AIC 가 꺼져 있습니다'), text: t('다시 켜려면 바탕 화면의 AIC 아이콘을 두 번 누르세요. AIC 가 켜지면 이 창이 스스로 돌아옵니다.') }, null);
  }
  setTimeout(poll, POLL_MS);
}

async function begin() {
  if (key) {
    const s = await api('/api/settings').catch(() => null);
    language = s?.language ?? 'ko';
  } else language = navigator.language.toLowerCase().startsWith('ko') ? 'ko' : 'en';
  document.documentElement.lang = language;
  document.documentElement.classList.remove('lang-wait');
  const end = (title, text) => {
    away = { title, text };
    render();
  };
  if (!key) return end(t('이 창은 AIC 아이콘으로 엽니다'), t('AIC 아이콘을 두 번 누르거나 aic app 명령을 실행하세요.'));
  try {
    core = await state();
  } catch (e) {
    return end(t('AIC 에 연결하지 못했습니다'), e.message);
  }
  render();
  setTimeout(poll, POLL_MS);
}
begin();
