// 위쪽 줄의 눈에 띄는 안내(rawdev 2026-12-04). AI 에게 선택을 보낸 뒤의 안내가 흐린 13px 글이라 지나치기 쉬웠고, aic watch 꺼짐 표시도 작은
// 아이콘 색뿐이라 알아보기 어려웠다. 실제 host.js 의 setStatus 와 METHODS.shareSelection 을 vm 으로 돌려 notice 가 붙고 다음 글에서 떨어지는지,
// 선택을 보낸 뒤의 안내가 notice 로 나오는지 본다. 색과 크기는 index.html 의 규칙을 보고, 실제 브라우저에서 보이는 모양은
// tests/browser/watch-state.check.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { koreanHost } from './host-lang.ts';

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const HTML = fs.readFileSync(new URL('../../packages/host-ui/src/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

type Node = string | { tagName: string; className: string; textContent: string };

/** 상태 줄(#status)의 가짜. 글, 자식, class 만 흉내 낸다. */
function fakeStatus() {
  const classes = new Set<string>();
  const el = {
    children: [] as Node[],
    title: '',
    get textContent(): string {
      return el.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
    },
    set textContent(v: string) {
      el.children = v === '' ? [] : [v];
    },
    replaceChildren: (...nodes: Node[]) => {
      el.children = nodes;
    },
    append: (...nodes: Node[]) => {
      el.children.push(...nodes);
    },
    classList: {
      toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
      contains: (name: string) => classes.has(name),
    },
  };
  return { el, classes };
}

function statusLine() {
  const status = fakeStatus();
  const env = vm.createContext({
    statusEl: status.el,
    document: { createElement: (tag: string) => ({ tagName: tag.toUpperCase(), className: '', textContent: '' }) },
    button: (label: string, _run: () => void, className: string) => ({ tagName: 'BUTTON', className, textContent: label }),
  });
  vm.runInContext(slice('function setStatus(', '\nfunction showMessage('), env);
  const setStatus = vm.runInContext('setStatus', env) as (text: string, bad?: boolean, wrap?: boolean, action?: unknown, notice?: boolean) => void;
  const on = () => [...status.classes].sort();
  return { setStatus, el: status.el, on };
}

test('setStatus 의 notice: 글을 감싼 칸에 안내 모양을 두고 줄이지 않으며, notice 를 주지 않은 다음 글에서 떨어진다', () => {
  const s = statusLine();
  s.setStatus('선택 sel-1 을 AI 에게 보냈습니다', false, false, null, true);
  assert.deepEqual(s.on(), ['has-notice', 'wrap'], 'notice 는 줄이지 않는다. 외부 연결 알림의 .notice 와 겹치지 않는 이름이다');
  assert.equal(s.el.textContent, '선택 sel-1 을 AI 에게 보냈습니다');
  assert.equal(s.el.title, '선택 sel-1 을 AI 에게 보냈습니다');
  assert.deepEqual(s.el.children, [{ tagName: 'SPAN', className: 'status-notice', textContent: '선택 sel-1 을 AI 에게 보냈습니다' }], '바탕은 글을 감싼 칸에만 깐다');

  s.setStatus('저장했습니다');
  assert.deepEqual(s.on(), [], '다음 글은 원래 모양이다');
  assert.deepEqual(s.el.children, ['저장했습니다']);

  s.setStatus('안내', false, false, null, true);
  s.setStatus('잘못됐습니다', true);
  assert.deepEqual(s.on(), ['bad'], '잘못을 알리는 글도 notice 를 지운다');
  s.setStatus('다 보이는 글', false, true);
  assert.deepEqual(s.on(), ['wrap']);

  // 버튼을 함께 주면 안내 칸 뒤에 둔다
  s.setStatus('폴더에 저장했습니다', false, false, { label: '폴더 열기', run: () => undefined }, true);
  assert.deepEqual(s.el.children, [{ tagName: 'SPAN', className: 'status-notice', textContent: '폴더에 저장했습니다' }, ' ', { tagName: 'BUTTON', className: 'btn status-action', textContent: '폴더 열기' }]);
});

test('화면에서 선택을 AI 에게 보내면(shareSelection) 그 안내는 notice 로 보인다', async () => {
  const calls: unknown[][] = [];
  const env = vm.createContext({
    ...koreanHost(),
    renderedRevs: new Set(['r1']),
    shownInstance: 'p1',
    documentId: 'doc-1',
    screenPickAt: { doc: 'doc-1', instance: 'p1' },
    api: async () => ({ ok: true, selection: 'sel-7' }),
    setStatus: (...args: unknown[]) => calls.push(args),
  });
  vm.runInContext(slice('const METHODS = {', '\nfunction validMessage(d)'), env);
  const share = vm.runInContext('(p) => METHODS.shareSelection(p)', env) as (p: unknown) => Promise<unknown>;
  await share({ base: 'r1', role: 'reference', said: '여기', payload: {}, records: [] });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['선택 sel-7 을 AI 에게 보냈습니다. 반응이 없으면 대화창에서 "화면에서 보낸 것 읽어 줘" 라고 말하세요', false, true, null, true]);
});

/** index.html 의 style 에서 그 선택자의 규칙 본문. */
function rule(selector: string): string {
  const at = HTML.indexOf(`\n  ${selector} {`);
  assert.ok(at >= 0, `index.html 에서 ${selector} 규칙을 찾지 못했다`);
  return HTML.slice(HTML.indexOf('{', at) + 1, HTML.indexOf('}', at));
}

test('index.html: 안내는 본문 색의 굵은 글을 옅은 강조색 바탕에, aic watch 꺼짐은 경고색 테두리와 옅은 경고색 바탕, 굵은 선, 조금 큰 아이콘으로 보인다', () => {
  const notice = rule('#status.has-notice');
  assert.match(notice, /color: var\(--text\)/);
  assert.match(notice, /font-weight: 600/);
  const box = rule('#status .status-notice');
  assert.match(box, /background: color-mix\(in srgb, var\(--accent\) \d+%, transparent\)/, '밝은 화면과 어두운 화면에서 모두 맞게 투명과 섞는다');
  assert.match(box, /padding: /);
  assert.match(box, /border-radius: /);
  assert.match(box, /display: inline-block; max-width: 100%/, '바탕 칸은 상태 줄보다 넓어지지 않고, 길면 칸 안에서 줄을 바꾼다');

  const off = rule('#watchState[data-watch="off"]');
  assert.match(off, /color: var\(--warn\)/);
  assert.match(off, /border-color: var\(--warn\)/);
  assert.match(off, /background: color-mix\(in srgb, var\(--warn\) \d+%, transparent\)/);
  const icon = rule('#watchState[data-watch="off"] svg');
  assert.match(icon, /stroke-width: 2/);
  const size = /width: (\d+)px; height: (\d+)px/.exec(icon);
  assert.ok(size && Number(size[1]) > 16 && Number(size[1]) <= 20 && size[1] === size[2], '16px 보다 조금 크고 28px 버튼 안에 든다');
  assert.equal(rule('#watchState[data-watch="on"]').trim(), 'color: var(--accent);', '켜짐은 그대로다');
  for (const body of [notice, box, off, icon]) assert.doesNotMatch(body, /animation/, '계속 움직이는 효과는 두지 않는다');
});

/** host.js 의 aic watch 표시 계산(watchCanWake, watchStuckNote, watchStateNow, WATCH_TEXT)을 한국어로 돌린다. */
function watchStateCode(lang: Record<string, unknown> = koreanHost()) {
  const env = vm.createContext({ ...lang });
  vm.runInContext(
    [
      slice('const RECENT_CALL_MS', '\n\nfunction waitingProposal()'),
      slice('/** 여러 AI 의 것 가운데 가장 나중의 것. */', '\n\nfunction openWaitBox()'),
      slice('/** 코어가 켠 Codex watcher 의 상태 가운데', '\nfunction renderWatchState()'),
      'this.out = { watchCanWake, watchStuckNote, watchStateNow, WATCH_TEXT };',
    ].join('\n'),
    env,
  );
  return (env as unknown as { out: { watchCanWake: (a: unknown) => boolean; watchStuckNote: (ai: unknown[]) => string; watchStateNow: (ai: unknown[], now?: number) => string; WATCH_TEXT: (title: string) => Record<string, string> } }).out;
}

const THREAD = '00000000-0000-4000-8000-0000000000e1';
const row = (over: Record<string, unknown> = {}) => ({ participant: 'ai', name: 'AI', watching: true, watchEndedAt: null, lastCall: null, doing: null, watchingOther: null, ...over });
const wakes = (plain: number, codex: Array<{ status: string | null; note?: string | null }>, chats: { codex: number; other: number }) => ({
  plain,
  codex: codex.map((c) => ({ thread: THREAD, status: c.status, note: c.note ?? null })),
  chats,
});

test('aic watch 표시의 stuck: 연결은 열렸지만 대화창을 깨우지 못하면(Codex 대화의 끝나면서 깨우는 aic watch, 실패한 Codex watcher) 켜짐이 아니다(rawdev 2026-12-08)', () => {
  const { watchStateNow, watchStuckNote, WATCH_TEXT } = watchStateCode();
  // wakes 가 없으면(원격 화면, 옛 코어) 지금처럼 켜짐이다
  assert.equal(watchStateNow([row()]), 'on');
  // 1. 대화가 Codex 뿐인데 열린 것은 끝나면서 깨우는 aic watch 다
  assert.equal(watchStateNow([row({ wakes: wakes(1, [], { codex: 1, other: 0 }) })]), 'stuck');
  // 같은 AI 에게 Codex 가 아닌 대화도 있거나(Claude Code), 대화를 모르면 그 aic watch 가 깨울 수 있다
  assert.equal(watchStateNow([row({ wakes: wakes(1, [], { codex: 1, other: 1 }) })]), 'on');
  assert.equal(watchStateNow([row({ wakes: wakes(1, [], { codex: 0, other: 0 }) })]), 'on');
  // 2. 코어가 켠 Codex watcher 가 실패, 확인되지 않음, 멈춤이면 깨우지 못한다. 연결 확인 중, 준비, 기다림, 상태를 모름은 지금처럼 켜짐이다
  for (const status of ['failed', 'uncertain', 'stopped']) assert.equal(watchStateNow([row({ wakes: wakes(0, [{ status }], { codex: 1, other: 0 }) })]), 'stuck', status);
  for (const status of ['connecting', 'ready', 'waiting', null]) assert.equal(watchStateNow([row({ wakes: wakes(0, [{ status }], { codex: 1, other: 0 }) })]), 'on', String(status));
  // 깨우는 연결이 하나라도 있으면 켜짐이다(실패한 watcher 와 Claude Code 의 aic watch, AI 가 둘일 때 한쪽)
  assert.equal(watchStateNow([row({ wakes: wakes(1, [{ status: 'failed' }], { codex: 1, other: 1 }) })]), 'on');
  assert.equal(watchStateNow([row({ wakes: wakes(1, [], { codex: 1, other: 0 }) }), row({ participant: 'ai2', wakes: wakes(1, [], { codex: 0, other: 1 }) })]), 'on');
  // aic bridge 가 스스로 깨우는 대화가 이 작업을 지켜보면 켜짐이다. 다른 연결이 깨우지 못해도 같고, 글은 켜지 않은 aic watch 를 말하지 않는다
  assert.equal(watchStateNow([row({ wakes: { ...wakes(0, [], { codex: 0, other: 1 }), inbox: 1 } })]), 'on');
  assert.equal(watchStateNow([row({ wakes: { ...wakes(1, [{ status: 'failed' }], { codex: 1, other: 0 }), inbox: 1 } })]), 'on');
  assert.equal(watchStateNow([row({ wakes: { ...wakes(0, [{ status: 'failed' }], { codex: 1, other: 0 }), inbox: 0 } })]), 'stuck');
  for (const text of [WATCH_TEXT('').on, WATCH_TEXT('다른').other]) assert.doesNotMatch(text, /aic watch/);
  // 연결이 없으면 stuck 이 아니라 지금의 상태(다른 작업, 잠시 꺼짐, 꺼짐)다. 실패한 watcher 의 연결이 닫힌 것도 같다
  assert.equal(watchStateNow([row({ watching: false, wakes: wakes(0, [], { codex: 1, other: 0 }) })]), 'off');
  assert.equal(watchStateNow([row({ watching: false, watchingOther: { id: 'doc-2', title: '다른' }, wakes: wakes(0, [], { codex: 1, other: 0 }) })]), 'other');
  assert.equal(watchStateNow([row({ watching: false, lastCall: { tool: 'read_selection', at: new Date().toISOString() }, wakes: wakes(0, [], { codex: 1, other: 0 }) })]), 'busy');

  // 글: Codex watcher 의 글은 실패한 것만 붙인다
  const failed = [row({ wakes: wakes(0, [{ status: 'failed', note: 'Codex connection was not verified. Next: run aic watch --check-codex' }], { codex: 1, other: 0 }) })];
  assert.equal(watchStuckNote(failed), 'Codex connection was not verified. Next: run aic watch --check-codex');
  assert.equal(watchStuckNote([row({ wakes: wakes(1, [{ status: 'ready', note: 'Connected' }], { codex: 1, other: 0 }) })]), '');
  assert.equal(watchStuckNote([row({ watching: false, wakes: wakes(0, [{ status: 'failed', note: 'x' }], { codex: 1, other: 0 }) })]), '', '닫힌 연결의 글은 쓰지 않는다');
  assert.equal(WATCH_TEXT('').stuck, 'aic watch 가 켜져 있지만 이 대화창을 깨우지 못합니다. 화면에서 보낸 것은 대화창에서 AI 에게 직접 말해 주세요');
});

test('aic watch 표시의 stuck: 영어 화면의 글과, 아이콘 모양은 그대로 둔 채 경고색으로 보이는 규칙', async () => {
  const { hostLang } = await import('./host-lang.ts');
  const en = hostLang('en');
  const { WATCH_TEXT } = watchStateCode({ t: en.t, tIn: en.tIn, fillText: en.fillText, dateLocale: en.dateLocale, LANGUAGE_NAMES: en.LANGUAGE_NAMES, lang: 'en' });
  assert.equal(WATCH_TEXT('').stuck, 'aic watch is on, but it cannot wake this chat. Tell the AI in the chat about what you send from the screen');
  assert.deepEqual(en.warnings, []);
  const stuck = rule('#watchState[data-watch="stuck"]');
  assert.match(stuck, /color: var\(--warn\)/);
  assert.match(stuck, /border-color: var\(--warn\)/);
  assert.match(stuck, /background: color-mix\(in srgb, var\(--warn\) \d+%, transparent\)/);
  assert.doesNotMatch(stuck, /animation/);
  // 아이콘은 켜짐과 같은 눈이다
  assert.match(slice('function renderWatchState()', '\n}\n'), /state === 'on' \|\| state === 'other' \|\| state === 'stuck' \? 'eye' : 'eyeOff'/);
});

/** renderWatchState 를 가짜 눈 표시로 돌린다. 위쪽 소식 줄에 넘긴 경고(noteWatchOff)를 모은다. */
function watchRender(lang: Record<string, unknown> = koreanHost()) {
  const notes: Array<string | null> = [];
  const el = {
    hidden: true,
    dataset: {} as Record<string, string>,
    title: '',
    attrs: {} as Record<string, string>,
    setAttribute(k: string, v: string) {
      el.attrs[k] = v;
    },
    replaceChildren: () => undefined,
  };
  const env = vm.createContext({ ...lang, watchStateEl: el, homeEl: { hidden: true }, documentId: 'doc-1', activityState: null, lineIcon: () => null, noteWatchOff: (text: string | null) => notes.push(text) });
  vm.runInContext(
    [
      slice('const RECENT_CALL_MS', '\n\nfunction waitingProposal()'),
      slice('/** 여러 AI 의 것 가운데 가장 나중의 것. */', '\n\nfunction openWaitBox()'),
      slice('/** 코어가 켠 Codex watcher 의 상태 가운데', '\n// 누르면 상태 줄에'),
      'this.render = renderWatchState;',
    ].join('\n'),
    env,
  );
  const ctx = env as unknown as { render: () => void; activityState: unknown; homeEl: { hidden: boolean } };
  const show = (ai: unknown[] | null) => {
    ctx.activityState = ai ? { doc: 'doc-1', ai } : null;
    ctx.render();
    return notes.at(-1);
  };
  return { show, el, notes, ctx };
}

test('알림 꺼짐은 위쪽 소식 줄에도 눈 표시의 title 과 같은 글로 알린다. 꺼짐이 아닌 상태와 숨은 눈 표시에서는 내린다(rawdev 2026-12-17)', async () => {
  const w = watchRender();
  const { WATCH_TEXT } = watchStateCode();
  assert.equal(w.show([row({ watching: false })]), WATCH_TEXT('').off);
  assert.equal(w.el.dataset.watch, 'off');
  assert.equal(w.notes.at(-1), w.el.title, '눈 표시의 title 과 같은 글이다');
  // 켜짐, 다른 작업, 잠시 꺼짐, 깨우지 못함은 경고가 아니다
  assert.equal(w.show([row()]), null);
  assert.equal(w.show([row({ watching: false, watchingOther: { id: 'doc-2', title: '다른' } })]), null);
  assert.equal(w.show([row({ watching: false, lastCall: { tool: 'read_selection', at: new Date().toISOString() } })]), null);
  assert.equal(w.show([row({ wakes: wakes(1, [], { codex: 1, other: 0 }) })]), null);
  // 눈 표시가 숨으면(AI 가 없거나 처음 화면) 내린다
  assert.equal(w.show([row({ watching: false })]), WATCH_TEXT('').off);
  assert.equal(w.show(null), null);
  assert.equal(w.el.hidden, true);
  w.show([row({ watching: false })]);
  w.ctx.homeEl.hidden = false;
  assert.equal(w.show([row({ watching: false })]), null, '처음 화면에서는 내린다');
  // 영어 화면은 영어 글이다
  const { hostLang } = await import('./host-lang.ts');
  const en = hostLang('en');
  const e = watchRender({ t: en.t, tIn: en.tIn, fillText: en.fillText, dateLocale: en.dateLocale, LANGUAGE_NAMES: en.LANGUAGE_NAMES, lang: 'en' });
  const off = e.show([row({ watching: false })]);
  assert.match(String(off), /^Notices to the AI are off/);
  assert.equal(off, e.el.title);
  assert.deepEqual(en.warnings, []);
  // 경고의 색은 index.html 의 경고색이다
  assert.match(rule('#updateLine .update-watch-off'), /color: var\(--warn\)/);
});
