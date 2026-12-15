// 다른 작업을 기다리는 표시(rawdev 2026-12-15). 플러그인 호출은 코어의 주 스레드에서 돌아 그동안 코어가 다른 요청에 답하지 못한다. 화면은 코어에
// 보낸 요청(api)의 답이 늦으면 아래쪽 줄(#busyNote)로 알린다. host.js 의 그 칸을 가짜 시계와 가짜 요소로 돌려, 늦은 요청에만 보이고 빠른 답에는
// 보이지 않으며 답이 오면 내리는지, 여러 요청이 겹쳐도 맞는지, 코어의 plugin-call 알림으로 "작업 중입니다" 와 나뉘는지 본다. api 가 표를 붙이고
// 오래 걸리는 것이 본래인 요청을 빼는지, 메모 칸의 저장이 한 번만 가는지도 본다. 코어가 알림을 보내는 쪽은 tests/e2e/plugin-call-events.test.ts 다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { englishDictionary, hostLang } from './host-lang.ts';

const DIR = new URL('../../packages/host-ui/src/', import.meta.url);
const HOST = fs.readFileSync(new URL('host.js', DIR), 'utf8');
const HTML = fs.readFileSync(new URL('index.html', DIR), 'utf8');

function slice(from: string, to: string) {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a > 0 && b > a, `host.js 에서 ${from} 을 찾는다`);
  return HOST.slice(a, b);
}

const BUSY = slice('// ---- 다른 작업을 기다리는 표시(rawdev 2026-12-15) ----', '// ---- 다른 작업을 기다리는 표시 끝 ----');
const WAITING = '다른 작업이 끝나기를 기다리는 중입니다';
const WORKING = '작업 중입니다';

/** 손으로 돌리는 시계. setTimeout 은 advance 로 그 시각이 되어야 돈다. */
function fakeClock() {
  let now = 1_000_000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    Date: { now: () => now },
    setTimeout: (fn: () => void, ms: number) => {
      seq += 1;
      timers.set(seq, { at: now + Math.max(0, ms), fn });
      return seq;
    },
    clearTimeout: (id: number | null) => {
      if (id !== null) timers.delete(id);
    },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, x]) => x.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = until;
    },
    pending: () => timers.size,
  };
}

function load(language: 'ko' | 'en' = 'ko') {
  const clock = fakeClock();
  const note = { hidden: true, dataset: {} as Record<string, string> };
  const label = { textContent: '', writes: 0 };
  const textEl = {
    get textContent() {
      return label.textContent;
    },
    set textContent(v: string) {
      label.textContent = v;
      label.writes += 1;
    },
  };
  const waitEl = { hidden: true };
  let ids = 0;
  const env = vm.createContext({
    ...hostLang(language),
    lang: language,
    Date: clock.Date,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    waitEl,
    newRequestId: () => `req-${String(++ids).padStart(4, '0')}`,
    document: { getElementById: (id: string) => (id === 'busyNote' ? note : id === 'busyText' ? textEl : null) },
  });
  vm.runInContext(`${BUSY}\nthis.out = { busyStart, busyEnd, onPluginCall, renderBusyNote };`, env);
  const out = (env as unknown as { out: { busyStart: () => string; busyEnd: (t: string) => void; onPluginCall: (raw: string) => void; renderBusyNote: () => void } }).out;
  /** 보이는 글. 숨어 있으면 null 이다. */
  const shown = () => (note.hidden ? null : label.textContent);
  const event = (body: unknown) => out.onPluginCall(typeof body === 'string' ? body : JSON.stringify(body));
  return { ...out, clock, note, label, waitEl, shown, event };
}

test('늦은 요청: 0.8초가 지나야 보이고 그 전에는 보이지 않는다. 답이 오면 바로 내리고 시계도 남기지 않는다', () => {
  const m = load();
  const tag = m.busyStart();
  assert.equal(m.shown(), null);
  m.clock.advance(799);
  assert.equal(m.shown(), null, '0.8초 전에는 보이지 않는다');
  m.clock.advance(1);
  assert.equal(m.shown(), WAITING);
  assert.equal(m.note.dataset.busy, 'other');
  // 10초가 넘게 걸려도 계속 보인다(플러그인 호출의 시간 제한과 상관없다)
  m.clock.advance(12_000);
  assert.equal(m.shown(), WAITING);
  m.busyEnd(tag);
  assert.equal(m.shown(), null, '답이 오면 내린다');
  assert.equal(m.clock.pending(), 0, '다시 볼 시계가 남지 않는다');
});

test('빠른 답: 0.8초 안에 답이 오면 한 번도 보이지 않는다. 빠른 요청이 잇달아도 그렇다', () => {
  const m = load();
  let everShown = false;
  for (let i = 0; i < 20; i += 1) {
    const tag = m.busyStart();
    m.clock.advance(300);
    everShown ||= m.shown() !== null;
    m.busyEnd(tag);
    m.clock.advance(200);
    everShown ||= m.shown() !== null;
  }
  m.clock.advance(5_000);
  assert.equal(everShown || m.shown() !== null, false);
  assert.equal(m.label.writes, 0, '글도 쓰지 않는다');
});

test('겹친 요청: 늦은 요청이 하나라도 남아 있으면 보이고, 모두 답을 받아야 내린다. 늦은 요청이 답을 받으면 아직 이른 요청 때문에 보이지 않는다', () => {
  const m = load();
  const a = m.busyStart();
  m.clock.advance(500);
  const b = m.busyStart();
  m.clock.advance(300);
  assert.equal(m.shown(), WAITING, 'a 는 0.8초가 지났다');
  m.busyEnd(a);
  assert.equal(m.shown(), null, 'b 는 아직 0.3초다');
  m.clock.advance(499);
  assert.equal(m.shown(), null);
  m.clock.advance(1);
  assert.equal(m.shown(), WAITING, 'b 도 0.8초가 지났다');
  const c = m.busyStart();
  m.busyEnd(b);
  assert.equal(m.shown(), null, 'c 는 방금 보냈다');
  m.clock.advance(800);
  assert.equal(m.shown(), WAITING);
  m.busyEnd(c);
  assert.equal(m.shown(), null);
  // 같은 표를 두 번 끝내도 괜찮다
  m.busyEnd(c);
  assert.equal(m.shown(), null);
});

test('이 화면의 호출: 코어가 그 요청의 plugin-call start 를 알리면 "작업 중입니다" 이고, end 뒤 0.3초가 지나면 다른 작업을 기다리는 글로 돌아간다', () => {
  const m = load();
  const tag = m.busyStart();
  m.event({ phase: 'start', request: tag, plugin: 'check.slow' });
  assert.equal(m.shown(), null, '0.8초 전에는 이 화면의 호출이어도 보이지 않는다');
  m.clock.advance(800);
  assert.equal(m.shown(), WORKING);
  assert.equal(m.note.dataset.busy, 'own');
  m.clock.advance(5_000);
  assert.equal(m.shown(), WORKING, '호출이 도는 동안은 그대로다');
  m.event({ phase: 'end', request: tag });
  m.clock.advance(299);
  assert.equal(m.shown(), WORKING, '끝 알림 뒤 잠깐은 그대로 둔다');
  m.clock.advance(1);
  assert.equal(m.shown(), WAITING, '그 뒤에도 답이 없으면 다른 작업을 기다린다');
  m.event({ phase: 'start', request: tag, plugin: 'check.slow' });
  assert.equal(m.shown(), WORKING, '같은 요청이 다시 부르면 다시 작업 중이다');
  m.busyEnd(tag);
  assert.equal(m.shown(), null);
  // 답을 받은 뒤에 온 알림은 버린다
  m.event({ phase: 'start', request: tag, plugin: 'check.slow' });
  m.clock.advance(2_000);
  assert.equal(m.shown(), null);
});

test('이 화면의 호출과 다른 요청이 겹치면 "작업 중입니다" 가 앞선다. 저장 기다림 창이 떠 있으면 작업 중은 그 창이 알리므로 줄을 내린다', () => {
  const m = load();
  const own = m.busyStart();
  m.event({ phase: 'start', request: own, plugin: 'check.slow' });
  const other = m.busyStart();
  m.clock.advance(900);
  assert.equal(m.shown(), WORKING);
  m.waitEl.hidden = false;
  m.renderBusyNote();
  assert.equal(m.shown(), null, '기다림 창이 알린다');
  m.busyEnd(own);
  assert.equal(m.shown(), WAITING, '다른 작업을 기다리는 것은 기다림 창이 떠 있어도 보인다');
  m.busyEnd(other);
  assert.equal(m.shown(), null);
});

test('알림 거르기: 모르는 표, 깨진 JSON, 모르는 phase, 시작 없는 end 는 무시한다', () => {
  const m = load();
  const tag = m.busyStart();
  m.clock.advance(1_000);
  assert.equal(m.shown(), WAITING);
  m.event({ phase: 'start', request: 'someone-else-0001' });
  m.event('{broken');
  m.event('null');
  m.event({ phase: 'begin', request: tag });
  m.event({ phase: 'end', request: tag });
  m.event({ phase: 'start', request: 42 });
  assert.equal(m.shown(), WAITING);
  m.busyEnd(tag);
});

test('글은 고른 언어로 나온다. 영어 사전에 두 글이 있다', () => {
  const dict = englishDictionary();
  assert.equal(dict[WAITING], 'Waiting for another job to finish');
  assert.equal(dict[WORKING], 'Working');
  const m = load('en');
  const tag = m.busyStart();
  m.clock.advance(800);
  assert.equal(m.shown(), 'Waiting for another job to finish');
  m.event({ phase: 'start', request: tag });
  assert.equal(m.shown(), 'Working');
  m.busyEnd(tag);
});

test('api: 표를 머리글 x-aic-request 로 붙이고, 답이 오든 실패하든 표를 끝낸다. waitNote: false 는 표를 붙이지 않고 fetch 에 넘기지 않는다', async () => {
  const calls: Array<{ path: string; init: RequestInit & { waitNote?: unknown } }> = [];
  const events: string[] = [];
  let answer: () => Response = () => new Response('{"ok":true}', { status: 200 });
  const env = vm.createContext({
    ...hostLang('ko'),
    lang: 'ko',
    key: 'human-key',
    STORAGE_REFUSALS: () => ({}),
    TRANSFER_REFUSALS: () => ({}),
    busyStart: () => {
      events.push('start');
      return 'req-0001';
    },
    busyEnd: (tag: string) => events.push(`end ${tag}`),
    fetch: async (path: string, init: RequestInit & { waitNote?: unknown }) => {
      calls.push({ path, init });
      return answer();
    },
  });
  vm.runInContext(`${slice('async function api(path, init = {}) {', '\nfunction post(msg)')}\n${slice('function refusalText(res) {', '\n/** 저장소의 알림(StorageView')}\nthis.api = api;`, env);
  const api = (env as unknown as { api: (p: string, i?: Record<string, unknown>) => Promise<unknown> }).api;
  await api('/api/documents', { method: 'POST', body: '{}' });
  assert.deepEqual(events, ['start', 'end req-0001']);
  assert.equal((calls[0].init.headers as Record<string, string>)['x-aic-request'], 'req-0001');
  assert.equal((calls[0].init.headers as Record<string, string>).authorization, 'Bearer human-key');
  assert.equal('waitNote' in calls[0].init, false);
  answer = () => new Response('{}', { status: 500 });
  await assert.rejects(api('/api/documents'));
  assert.deepEqual(events.slice(2), ['start', 'end req-0001'], '실패해도 끝낸다');
  answer = () => new Response('{"ok":true}', { status: 200 });
  await api('/api/updates', { waitNote: false });
  assert.equal(events.length, 4, 'waitNote: false 는 표를 만들지 않는다');
  assert.equal('x-aic-request' in (calls[2].init.headers as Record<string, string>), false);
  assert.equal('waitNote' in calls[2].init, false);
});

test('본래 오래 걸리는 요청과 뒤에서 되풀이하는 읽기는 표시에서 뺀다', () => {
  // 사람이나 바깥(폴더 고르기 창, 승인 서버, 중개기 프로그램, 등록 사이트, 데이터베이스)을 기다리는 요청이다
  const lines = HOST.split('\n');
  // 연결 끊기(action: 'disconnect')는 빨리 끝나므로 그대로 둔다
  const callsTo = (fragment: string) => lines.filter((l) => l.includes('api(') && l.includes(fragment) && !l.includes("action: 'disconnect'"));
  for (const fragment of ['/folder/pick`', '/external`', '/relay`', '/relay?', "'/api/updates'", '/api/plugins/publisher?', '/api/plugins/search?', "'/api/storages/test'", "'/api/storages/databases'", '/api/storages/${encodeURIComponent(s.name)}/remove`']) {
    const found = callsTo(fragment);
    assert.ok(found.length > 0, `${fragment} 을 부르는 줄이 있다`);
    for (const l of found) assert.match(l, /waitNote: false/, `${fragment}: ${l.trim()}`);
  }
  // 데이터베이스에 붙는 저장소 더하기, 로그인 바꾸기, 저장소 줄의 일
  assert.match(slice('function pgFormView(form, rerender, onAdded) {', '\n}\n'), /'\/api\/storages', \{ method: 'POST', body: JSON\.stringify\(\{ kind: 'postgres'[^\n]*waitNote: false \}/);
  assert.match(slice('function loginFormView(form, rerender,', '\n}\n'), /\/login` : '\/api\/storages', \{ method: 'POST', body: JSON\.stringify\(body\), waitNote: false \}/);
  assert.match(slice('async function storageAction(s, action, extra = {}) {', '\n}\n'), /api\(path, \{ method: 'POST', [^\n]*waitNote: false \}\)/);
  // 3초마다 되풀이하는 작업 목록 읽기만 뺀다. 사람이 일으킨 다시 읽기는 그대로 표시한다
  assert.match(slice('async function refreshDocuments(background = false) {', '\n}\n'), /api\('\/api\/documents', background \? \{ waitNote: false \} : \{\}\)/);
  assert.match(slice('async function start() {', '\n}\n'), /for \(;;\) \{\n {4}try \{\n {6}await refreshDocuments\(true\);/);
});

test('글을 넣는 요소가 index.html 에 있고, 화면을 막지 않는 작은 줄이다', () => {
  assert.match(HTML, /<div id="busyNote" role="status" aria-live="polite" hidden><span class="spin" aria-hidden="true"><\/span><span id="busyText"><\/span><\/div>/);
  const rule = /#busyNote \{([^}]*)\}/.exec(HTML)?.[1] ?? '';
  assert.match(rule, /position: fixed;/);
  assert.match(rule, /pointer-events: none;/);
  assert.match(HTML, /#busyNote\[hidden\] \{ display: none; \}/);
  assert.match(HTML, /prefers-reduced-motion: reduce\) \{ #busyNote \.spin \{ animation: none; \} \}/);
});

test('메모 칸: 저장의 답을 기다리는 동안 [저장] 을 다시 누르거나 Ctrl+Enter 를 눌러도 한 번만 보낸다. 답이 온 뒤에는 다시 보낼 수 있다', async () => {
  type Node = { tag: string; props: Record<string, any>; children: unknown[]; value?: string; listeners: Record<string, (ev: unknown) => void>; addEventListener(k: string, f: (ev: unknown) => void): void; focus(): void };
  const node = (tag: string, props: Record<string, any> | null, ...children: unknown[]): Node => ({
    tag,
    props: props ?? {},
    children,
    value: props?.value,
    listeners: {},
    addEventListener(k, f) {
      this.listeners[k] = f;
    },
    focus() {},
  });
  const sent: string[] = [];
  const answers: Array<() => void> = [];
  const env = vm.createContext({
    ...hostLang('ko'),
    lang: 'ko',
    h: node,
    button: (label: string, onClick: () => unknown, cls = 'btn') => node('button', { class: cls, onClick }, label),
    setTimeout: () => 0,
    document: { activeElement: null },
    memoSearchEl: {},
  });
  vm.runInContext(`${slice('function editor(draft, onInput, onSave, onCancel, label) {', '\nfunction renderSide()')}\nthis.editor = editor;`, env);
  const editor = (env as unknown as { editor: (...a: unknown[]) => Node }).editor;
  const onSave = (text: string) => {
    sent.push(text);
    return new Promise<void>((resolve) => answers.push(resolve));
  };
  const root = editor('메모', () => undefined, onSave, () => undefined, '메모');
  const ta = root.children[0] as Node;
  const save = ((root.children[1] as Node).children[0] as Node).props.onClick as () => Promise<void>;
  const ctrlEnter = () => ta.listeners.keydown({ key: 'Enter', ctrlKey: true, isComposing: false, preventDefault() {} });
  const first = save();
  ctrlEnter();
  save();
  ctrlEnter();
  assert.deepEqual(sent, ['메모'], '답을 기다리는 동안은 한 번만 보낸다');
  answers[0]();
  await first;
  ta.value = '메모 둘';
  ctrlEnter();
  assert.deepEqual(sent, ['메모', '메모 둘'], '답이 온 뒤에는 다시 보낸다');
  answers[1]();
});
