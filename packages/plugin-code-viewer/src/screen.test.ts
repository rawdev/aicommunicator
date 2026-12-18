// Code Viewer 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(순서도의 screen.test.ts 와 같은 방식).
// 개념 읽기는 코어의 실제 Reads 가, 선택 보내기(shareSelection)와 고르기만 한 것(setPick)은 코어의 실제 ConceptScreens 가 답하고,
// AI 의 read_selection 은 Generations 로 읽는다. 실제 브라우저에서만 되는 것(글을 끌어 고르기의 실제 범위, 그린 모양)은 check/core.check.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ok, world } from '../../../tests/conformance/helpers.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { Generations } from '../../core/src/generation/generation.ts';
import { codeViewer } from './load.ts';

const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const SCRIPT = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

/** 아주 작은 DOM. 화면이 쓰는 것만 있다. 클래스는 className 과 같은 것을 본다. */
class FakeEl {
  children: unknown[] = [];
  parentNode: FakeEl | null = null;
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  handlers = new Map<string, (e: unknown) => unknown>();
  hidden = false;
  disabled = false;
  value = '';
  placeholder = '';
  title = '';
  className = '';
  id = '';
  style: Record<string, string> = {};
  private ownText = '';
  constructor(public tag: string) {}
  get childNodes() { return this.children; }
  get textContent(): string { return this.children.length ? this.children.map(text).join('') : this.ownText; }
  set textContent(v: string) { this.children = []; this.ownText = String(v); }
  classList = {
    add: (...c: string[]) => { this.className = [...new Set([...this.classes(), ...c])].join(' '); },
    remove: (...c: string[]) => { this.className = this.classes().filter((x) => !c.includes(x)).join(' '); },
    toggle: (c: string, on?: boolean) => { if (on ?? !this.classes().includes(c)) this.classList.add(c); else this.classList.remove(c); },
    contains: (c: string) => this.classes().includes(c),
  };
  classes() { return this.className.split(/\s+/).filter(Boolean); }
  append(...c: unknown[]) {
    for (const x of c) {
      if (x instanceof FakeEl && x.tag === '#fragment') this.append(...x.children);
      else { if (x instanceof FakeEl) x.parentNode = this; this.children.push(x); }
    }
  }
  replaceChildren(...c: unknown[]) { this.children = []; this.append(...c); }
  remove() {}
  setAttribute(k: string, v: string) { this.attrs.set(k, String(v)); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  addEventListener(type: string, fn: (e: unknown) => unknown) { this.handlers.set(type, fn); }
  focus() { FakeEl.focused.push(this.id || this.tag); }
  blur() {}
  select() {}
  scrollIntoView() { FakeEl.scrolled += 1; }
  /** focus() 와 scrollIntoView() 를 부른 기록. 시험이 비운다 */
  static focused: string[] = [];
  static scrolled = 0;
  contains(n: unknown): boolean { for (let x = n as FakeEl | null; x; x = x.parentNode) if (x === this) return true; return false; }
  /** '#a, #b' 와 'input, textarea, select, [contenteditable]' 만 안다. */
  closest(selector: string): FakeEl | null {
    const parts = selector.split(',').map((s) => s.trim());
    for (let x: FakeEl | null = this; x; x = x.parentNode) {
      if (parts.some((p) => (p.startsWith('#') ? x!.id === p.slice(1) : p === x!.tag))) return x;
    }
    return null;
  }
}
const text = (n: unknown): string => (typeof n === 'string' ? n : n instanceof FakeEl ? n.textContent : '');

/** HTML 의 body 를 읽어 요소의 나무를 만든다(id, data-label, 부모만 본다). */
function parseBody(source: string) {
  const body = source.slice(source.indexOf('<body>'), source.lastIndexOf('<script>'));
  const byId = new Map<string, FakeEl>();
  const labelled: FakeEl[] = [];
  const root = new FakeEl('body');
  const stack: FakeEl[] = [root];
  for (const m of body.matchAll(/<(\/?)([a-zA-Z0-9]+)([^>]*?)(\/?)>/g)) {
    const [, close, tag, attrs, selfClose] = m;
    if (close) { if (stack.length > 1) stack.pop(); continue; }
    const el = new FakeEl(tag.toLowerCase());
    stack.at(-1)!.append(el);
    const id = /\bid="([^"]+)"/.exec(attrs)?.[1];
    if (id) { el.id = id; byId.set(id, el); }
    const label = /\bdata-label="([^"]+)"/.exec(attrs)?.[1];
    if (label) { el.dataset.label = label; labelled.push(el); }
    el.className = /\bclass="([^"]+)"/.exec(attrs)?.[1] ?? '';
    el.hidden = /\shidden(\s|$)/.test(attrs);
    if (!selfClose && !['input', 'meta', 'br', 'img', 'path'].includes(el.tag)) stack.push(el);
  }
  return { byId, labelled, root };
}

const PROC = 'CREATE PROCEDURE dbo.usp_login @user nvarchar(50)\r\nAS\r\nBEGIN\r\n  SELECT 1;\r\nEND';

async function setup(caps: Record<string, unknown> = {}) {
  const w = await world('sqlite::memory:', [codeViewer]);
  ok(await w.apply(w.ai, w.first, [
    { op: 'snippet.add', input: { title: 'login', language: 'sql', source: PROC } },
    { op: 'snippet.add', input: { title: 'main.rs', source: 'fn main() {}' } },
  ]));
  const concepts = new ConceptScreens(w.engine, w.reads);
  const generations = new Generations(w.engine, w.reads);
  const calls: Array<{ method: string; params: any }> = [];
  const posted: Array<Record<string, any>> = [];
  let listener: ((e: unknown) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const parent: Record<string, unknown> = {};
  let tokens = 0;
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => ({ ok: true, ...(await w.reads.readConcept(w.human, null, null, { forScreen: true })), renderToken: `t${(tokens += 1)}` }),
    capabilities: async () => ({ edit: true, conceptSelection: true, conceptPick: true, ...caps }),
    shareSelection: async (p) => concepts.shareSelection(w.human, null, p),
    setPick: async (p) => concepts.setPick(w.human, null, p),
    applyOperation: async (p) => w.engine.apply(w.human, { requestId: `ui-${tokens}`, ...p }),
  };
  parent.postMessage = (msg: Record<string, any>) => {
    if (typeof msg.method !== 'string') { posted.push(msg); return; }
    calls.push({ method: msg.method, params: JSON.parse(JSON.stringify(msg.params ?? null)) });
    last = answers[msg.method](msg.params).then(
      (result) => listener!({ source: parent, data: { aic: 1, id: msg.id, result } }),
      (err: Error) => listener!({ source: parent, data: { aic: 1, id: msg.id, error: err.message } }),
    );
  };
  const { byId, labelled } = parseBody(html);
  const docHandlers = new Map<string, (e: unknown) => unknown>();
  // 글을 끌어 고른 범위. 시험이 정한다. intersectsNode 는 줄 번호로 본다
  // text 는 고른 글(두 번 누른 낱말)이다
  let selection: null | { from: number; to: number; endOffset: number; text?: string } = null;
  // CSS 의 이름 붙은 강조(CSS.highlights). 칠한 범위를 그대로 둔다
  const highlights = new Map<string, { ranges: unknown[] }>();
  const env = vm.createContext({
    parent,
    console,
    TextEncoder,
    CSS: { highlights },
    Highlight: class { ranges: unknown[]; constructor(...r: unknown[]) { this.ranges = r; } },
    Option: class { constructor(public text: string, public value: string) {} },
    document: {
      documentElement: { lang: 'en' },
      body: new FakeEl('body'),
      addEventListener: (type: string, fn: (e: unknown) => unknown) => { docHandlers.set(type, fn); },
      getElementById: (id: string) => byId.get(id) ?? null,
      querySelectorAll: (sel: string) => (sel === '[data-label]' ? labelled : []),
      createElement: (tag: string) => new FakeEl(tag),
      createDocumentFragment: () => new FakeEl('#fragment'),
      execCommand: () => true,
      // 줄 처음부터 그 점까지의 글: 끝이 0 이면 빈 글이다
      createRange: () => {
        const r = { end: -1, setStart() {}, setEnd(_n: unknown, o: number) { r.end = o; }, toString: () => (r.end === 0 ? '' : 'x') };
        return r;
      },
    },
    window: {
      addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listener = fn; },
      getSelection: () => {
        if (!selection) return { isCollapsed: true, rangeCount: 0 };
        const s = selection;
        const rows = vm.runInContext('rows', env) as FakeEl[];
        const range = () => ({
          intersectsNode: (row: FakeEl) => { const i = rows.indexOf(row) + 1; return i >= s.from && i <= s.to; },
          startContainer: rows[s.from - 1].children[0],
          startOffset: 1,
          endContainer: rows[s.to - 1].children[0],
          endOffset: s.endOffset,
          cloneRange: () => ({ ...range(), lines: [s.from, s.to] }),
        });
        return { isCollapsed: false, rangeCount: 1, getRangeAt: range, toString: () => s.text ?? 'x' };
      },
    },
  });
  vm.runInContext(SCRIPT, env);
  const settle = async () => { for (let i = 0; i < 20; i += 1) { await last; await new Promise((r) => setImmediate(r)); } };
  const el = (id: string) => byId.get(id)!;
  const get = (code: string) => JSON.parse(JSON.stringify(vm.runInContext(code, env) ?? null));
  const rows = () => vm.runInContext('rows', env) as FakeEl[];
  const picks = () => calls.filter((c) => c.method === 'setPick').map((c) => c.params);
  const shares = () => calls.filter((c) => c.method === 'shareSelection').map((c) => c.params);
  /** 줄 번호를 누른다(줄의 ::before 는 줄 요소 자체가 받는다). */
  const clickNumber = async (line: number, mods: { shift?: boolean; ctrl?: boolean } = {}) => {
    const row = rows()[line - 1];
    const ev = { button: 0, target: row, shiftKey: !!mods.shift, ctrlKey: !!mods.ctrl, metaKey: false, preventDefault() {} };
    el('code').handlers.get('mousedown')!(ev);
    docHandlers.get('mousedown')!(ev);
    docHandlers.get('mouseup')!(ev);
    await settle();
  };
  /** 코드의 글을 from 줄에서 to 줄까지 끈다. endOffset 이 0 이면 to 줄의 맨 앞에서 끝난 것이다. */
  const drag = async (from: number, to: number, endOffset = 3, ctrl = false) => {
    const start = rows()[from - 1].children[0] as FakeEl;
    docHandlers.get('mousedown')!({ button: 0, target: start, ctrlKey: ctrl });
    selection = { from, to, endOffset };
    docHandlers.get('mouseup')!({ button: 0, target: rows()[to - 1].children[0], ctrlKey: ctrl, detail: 1 });
    await settle();
  };
  /** line 줄의 낱말을 두 번 누른다. 첫 누름은 글을 고르지 않고, 둘째 누름이 text 를 고른다(브라우저처럼). */
  const doubleClick = async (line: number, text: string) => {
    const target = rows()[line - 1].children[0] as FakeEl;
    selection = null;
    docHandlers.get('mousedown')!({ button: 0, target, detail: 1 });
    docHandlers.get('mouseup')!({ button: 0, target, detail: 1 });
    await settle();
    docHandlers.get('mousedown')!({ button: 0, target, detail: 2 });
    selection = { from: line, to: line, endOffset: 3, text };
    docHandlers.get('mouseup')!({ button: 0, target, detail: 2 });
    await settle();
  };
  /** 칠한 범위들의 [첫 줄, 끝 줄]. */
  const marks = () => ((highlights.get('code-viewer-mark')?.ranges ?? []) as Array<{ lines: number[] }>).map((r) => r.lines);
  const press = async (target: FakeEl) => { docHandlers.get('mousedown')!({ button: 0, target }); docHandlers.get('mouseup')!({ button: 0, target }); await settle(); };
  const key = async (k: string, target: unknown = el('body')) => { docHandlers.get('keydown')!({ key: k, target, preventDefault() {} }); await settle(); };
  const readSelection = async () => (await generations.readAnySelection(w.ai, null)).text;
  /** 다른 조각을 고른다(조각 고르기 칸). */
  const open = async (id: string) => { el('snippets').value = id; el('snippets').handlers.get('change')!({}); await settle(); };
  /** 위쪽 칸의 고른 것 칩. [이름 버튼, x 버튼] */
  const chips = () => (el('chips').children as FakeEl[]).map((c) => c.children as FakeEl[]);
  const chipNames = () => chips().map(([go]) => go.textContent);
  listener!({ source: parent, data: { aic: 1, event: 'change' } });
  await settle();
  const change = async () => { listener!({ source: parent, data: { aic: 1, event: 'change' } }); await settle(); };
  return { w, calls, posted, el, get, rows, picks, shares, clickNumber, drag, doubleClick, marks, press, key, settle, change, open, chips, chipNames, readSelection, setSelection: (s: typeof selection) => { selection = s; } };
}

const item = (snippet: string, title: string, language: string, lines?: [number, number], text?: string) => ({ snippet, title, language, ...(lines ? { lines, text } : {}) });
const picksOf = (t: Awaited<ReturnType<typeof setup>>) => t.get('picks.map((p) => p.whole ? [p.snippet, "whole"] : [p.snippet, p.from, p.to])');

test('줄 번호를 누르면 그 줄을, Shift 와 함께 누르면 범위를 고르고, 고른 줄에 색이 들며, 고르기만 한 것은 setPick 으로 알린다(AI 를 깨우지 않는다)', async () => {
  const t = await setup();
  assert.equal(t.rows().length, 5);
  assert.deepEqual(t.picks(), [], '고른 것이 없으면 부르지 않는다');
  assert.equal(t.el('quickTalk').hidden, true);
  await t.clickNumber(2);
  assert.deepEqual(picksOf(t), [['code1', 2, 2]]);
  await t.clickNumber(4, { shift: true });
  assert.deepEqual(picksOf(t), [['code1', 2, 4]]);
  assert.deepEqual([...t.rows()].map((r) => r.classList.contains('picked')), [false, true, true, true, false]);
  const base = await t.w.latest();
  assert.deepEqual(t.picks().at(-1), {
    base,
    payload: { format: 'aic.code-viewer/selection-1', rev: base, open: 'code1', items: [item('code1', 'login', 'sql', [2, 4], 'AS\r\nBEGIN\r\n  SELECT 1;')] },
    records: ['code1'],
  });
  // 위로 Shift 를 눌러도 범위는 작은 줄부터다
  await t.clickNumber(1, { shift: true });
  assert.deepEqual(picksOf(t), [['code1', 1, 2]]);
  const read = await t.readSelection();
  assert.match(read, /Picked on screen now \(not sent\)/);
  assert.match(read, /Selected lines 1 to 2 of \(code1\) login \[sql\], 5 lines:\n1 \| CREATE PROCEDURE dbo\.usp_login @user nvarchar\(50\)\n2 \| AS/);
  assert.deepEqual(t.shares(), [], '고르기만으로는 보내지 않는다');
  const n = t.picks().length;
  t.el('wrap').handlers.get('change')!({});
  await t.settle();
  assert.equal(t.picks().length, n, '고른 것이 바뀌지 않으면 다시 부르지 않는다');
});

test('여러 범위: Ctrl 로 끌거나 누르면 범위를 더하고, 범위 안을 Ctrl 로 누르면 그 범위를 빼며, 맞닿은 범위는 하나로 잇는다', async () => {
  const t = await setup();
  await t.clickNumber(1);
  await t.clickNumber(4, { ctrl: true });
  assert.deepEqual(picksOf(t), [['code1', 1, 1], ['code1', 4, 4]]);
  assert.deepEqual([...t.rows()].map((r) => r.classList.contains('picked')), [true, false, false, true, false]);
  // Ctrl+Shift 는 마지막 범위의 끝만 옮기고 다른 범위는 둔다
  await t.clickNumber(5, { ctrl: true, shift: true });
  assert.deepEqual(picksOf(t), [['code1', 1, 1], ['code1', 4, 5]]);
  // 범위 안을 Ctrl 로 누르면 그 범위가 빠진다
  await t.clickNumber(5, { ctrl: true });
  assert.deepEqual(picksOf(t), [['code1', 1, 1]]);
  // Ctrl 로 끌면 더하고, 맞닿으면 하나가 된다
  await t.drag(2, 3, 3, true);
  assert.deepEqual(picksOf(t), [['code1', 1, 3]]);
  await t.drag(5, 5, 3, true);
  assert.deepEqual(t.chipNames(), ['login 1-3', 'login 5']);
  // Ctrl 없이 끌면 바뀐다
  await t.drag(2, 3);
  assert.deepEqual(picksOf(t), [['code1', 2, 3]]);
});

test('다른 조각으로 옮겨도 고른 것이 남아 한 선택에 여러 조각의 범위가 들고, 칩을 누르면 그 조각으로 옮겨 보이며, x 는 그 범위를 뺀다', async () => {
  const t = await setup();
  await t.clickNumber(2);
  await t.open('code2');
  assert.deepEqual(picksOf(t), [['code1', 2, 2]], '조각을 옮겨도 남는다');
  assert.equal(t.rows()[0].classList.contains('picked'), false, '보이는 조각에는 고른 줄이 없다');
  await t.clickNumber(1, { ctrl: true });
  assert.deepEqual(picksOf(t), [['code1', 2, 2], ['code2', 1, 1]]);
  assert.deepEqual(t.chipNames(), ['login 2', 'main.rs 1']);
  const base = await t.w.latest();
  const pick = t.picks().at(-1);
  assert.deepEqual(pick.payload.items, [item('code1', 'login', 'sql', [2, 2], 'AS'), item('code2', 'main.rs', 'rust', [1, 1], 'fn main() {}')]);
  assert.deepEqual([pick.payload.open, pick.records, pick.base], ['code2', ['code1', 'code2'], base]);
  // 칩의 이름을 누르면 그 조각을 연다
  t.chips()[0][0].handlers.get('click')!({});
  await t.settle();
  assert.equal(t.get('selectedId'), 'code1');
  assert.equal(t.rows()[1].classList.contains('picked'), true);
  // x 로 그 범위만 뺀다
  t.chips()[1][1].handlers.get('click')!({});
  await t.settle();
  assert.deepEqual(picksOf(t), [['code1', 2, 2]]);
  // 보내면 read_selection 이 범위마다 설명한다
  await t.open('code2');
  await t.clickNumber(1, { ctrl: true });
  t.el('quickSaid').value = 'Compare these';
  t.el('quickSaid').handlers.get('keydown')!({ key: 'Enter', isComposing: false, preventDefault() {} });
  await t.settle();
  assert.deepEqual(t.shares().at(-1)!.records, ['code1', 'code2']);
  const read = await t.readSelection();
  assert.match(read, /Selected line 2 of \(code1\) login \[sql\], 5 lines:\n2 \| AS\nSelected line 1 of \(code2\) main\.rs \[rust\], 1 line:\n1 \| fn main\(\) \{\}\n2 ranges are selected/);
});

test('조각 전체 고르기: 조각 이름 옆 버튼이 그 조각을 전체로 더하고(같은 조각의 줄 범위를 대신한다), 다시 누르거나 x 로 뺀다', async () => {
  const t = await setup();
  assert.equal(t.el('whole').hidden, false);
  assert.equal(t.el('whole').attrs.get('aria-label'), 'Select this whole snippet');
  await t.clickNumber(2);
  await t.clickNumber(4, { ctrl: true });
  t.el('whole').handlers.get('click')!({});
  await t.settle();
  assert.deepEqual(picksOf(t), [['code1', 'whole']]);
  assert.equal(t.el('whole').attrs.get('aria-pressed'), 'true');
  assert.deepEqual(t.chipNames(), ['login (whole)']);
  assert.ok([...t.rows()].every((r) => r.classList.contains('picked')));
  // 다른 조각의 줄 범위와 함께 보낸다. 조각 전체는 글을 담지 않는다
  await t.open('code2');
  assert.equal(t.el('whole').attrs.get('aria-pressed'), 'false');
  await t.clickNumber(1, { ctrl: true });
  t.el('quickSaid').value = 'Does main call login?';
  t.el('quickSend').handlers.get('click')!({});
  await t.settle();
  const share = t.shares().at(-1)!;
  assert.deepEqual(share.payload.items, [item('code1', 'login', 'sql'), item('code2', 'main.rs', 'rust', [1, 1], 'fn main() {}')]);
  const read = await t.readSelection();
  assert.match(read, /Selected the whole snippet \(code1\) login \[sql\], 5 lines:\n1 \| CREATE PROCEDURE[^\n]*\n2 \| AS\n3 \| BEGIN\n4 \|   SELECT 1;\n5 \| END\nSelected line 1 of \(code2\)/);
  // 다시 누르면 빠진다. 줄 범위를 고르면 그 조각의 전체를 대신한다
  await t.open('code1');
  t.el('whole').handlers.get('click')!({});
  await t.settle();
  assert.deepEqual(picksOf(t), [['code2', 1, 1]]);
  t.el('whole').handlers.get('click')!({});
  await t.settle();
  await t.clickNumber(3, { ctrl: true });
  assert.deepEqual(picksOf(t), [['code1', 3, 3], ['code2', 1, 1]]);
  t.el('whole').handlers.get('click')!({});
  await t.settle();
  t.chips()[0][1].handlers.get('click')!({});
  await t.settle();
  assert.deepEqual(picksOf(t), [['code2', 1, 1]]);
});

test('글을 끌면 닿은 줄 전체를 고르고, 다음 줄 맨 앞에서 끝나면 그 줄은 빼며, Esc 와 바깥 누르기가 고른 것을 푼다', async () => {
  const t = await setup();
  await t.drag(2, 3);
  assert.deepEqual(picksOf(t), [['code1', 2, 3]]);
  await t.drag(3, 5, 0);
  assert.deepEqual(picksOf(t), [['code1', 3, 4]]);
  await t.key('Escape');
  assert.deepEqual(picksOf(t), []);
  assert.equal(t.picks().at(-1), null, '풀면 null 을 보낸다');
  // 글 칸에서 누른 Esc 는 고른 것을 풀지 않는다
  await t.clickNumber(5);
  await t.key('Escape', t.el('quickSaid'));
  assert.deepEqual(picksOf(t), [['code1', 5, 5]]);
  // 말할 칸을 누르면 남고, 바깥(복사 버튼)을 누르면 풀린다. 남은 글 선택이 다시 고르지 않는다
  t.setSelection(null);
  await t.press(t.el('quickSaid'));
  assert.deepEqual(picksOf(t), [['code1', 5, 5]]);
  t.setSelection({ from: 5, to: 5, endOffset: 2 });
  await t.press(t.el('copy'));
  assert.deepEqual(picksOf(t), []);
  // 코드 안을 끌지 않고 누르면 풀린다
  await t.clickNumber(1);
  t.setSelection(null);
  await t.press(t.rows()[2].children[0] as FakeEl);
  assert.deepEqual(picksOf(t), []);
  // AI 가 그 조각의 글을 바꾸면 그 조각의 줄 범위는 풀린다(다른 글을 가리킬 수 있다)
  await t.clickNumber(2);
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'snippet.edit', input: { snippet: 'code1', edits: [{ find: 'END', replace: 'END;' }] } }]));
  await t.change();
  assert.deepEqual(picksOf(t), []);
  assert.equal(t.picks().at(-1), null);
});

test('고르면 위쪽 칸이 뜨고, Enter 로 고른 줄과 말을 보내며, read_selection 이 그 줄과 말을 설명한다. 고른 것이 없으면 말풍선 칸으로 보던 조각의 이름과 함께 말한다', async () => {
  const t = await setup();
  await t.clickNumber(4);
  assert.equal(t.el('quickTalk').hidden, false);
  assert.deepEqual(t.chipNames(), ['login 4']);
  assert.equal(t.el('quickSaid').placeholder, 'Tell the AI about the selection');
  // 위쪽 칸과 접힌 칸의 글은 하나다
  t.el('quickSaid').value = '  Why SELECT 1?  ';
  t.el('quickSaid').handlers.get('input')!({});
  assert.equal(t.el('said').value, '  Why SELECT 1?  ');
  t.el('quickSaid').handlers.get('keydown')!({ key: 'Enter', isComposing: false, preventDefault() {} });
  await t.settle();
  const base = await t.w.latest();
  assert.deepEqual(t.shares().at(-1), {
    base,
    role: 'change',
    said: 'Why SELECT 1?',
    payload: { format: 'aic.code-viewer/selection-1', rev: base, open: 'code1', items: [item('code1', 'login', 'sql', [4, 4], '  SELECT 1;')] },
    records: ['code1'],
  });
  assert.deepEqual([t.el('said').value, t.el('quickSaid').value], ['', '']);
  assert.match(t.el('sharedNote').textContent, /^Last selection sent: sel\d+ \(login 4\) "Why SELECT 1\?"$/);
  const read = await t.readSelection();
  assert.match(read, /Words the person wrote on the screen \([^)]*\): "Why SELECT 1\?"/);
  assert.match(read, /Selected line 4 of \(code1\) login \[sql\], 5 lines:\n4 \|   SELECT 1;/);
  // 고른 것도 말도 없으면 보내지 않는다
  await t.key('Escape');
  const n = t.shares().length;
  t.el('shareBtn').handlers.get('click')!({});
  await t.settle();
  assert.equal(t.shares().length, n);
  assert.equal(t.el('status').textContent, 'Select lines, or write what you want to say.');
  // 말풍선 칸: 고른 것이 없으면 보던 조각의 이름과 함께 간다
  assert.equal(t.el('talk').hidden, false);
  t.el('talk').handlers.get('click')!({});
  assert.equal(t.el('talkBox').hidden, false);
  assert.match(t.el('talkNote').textContent, /with the name of the code shown/);
  t.el('said').value = 'Explain this procedure';
  t.el('shareBtn').handlers.get('click')!({});
  await t.settle();
  const whole = t.shares().at(-1)!;
  assert.deepEqual([whole.records, whole.payload.open, whole.payload.items, whole.said], [[], 'code1', [], 'Explain this procedure']);
  assert.match(await t.readSelection(), /No lines are selected\. The person had \(code1\) login \[sql\] open, 5 lines/);
});

test('보기만 하는 화면에서는 줄을 골라 색을 볼 수 있지만 말할 칸과 말풍선과 조각 전체 버튼이 없고 setPick 도 부르지 않는다(순서도와 같다)', async () => {
  const t = await setup({ edit: false });
  await t.clickNumber(3);
  assert.deepEqual(picksOf(t), [['code1', 3, 3]]);
  assert.equal(t.rows()[2].classList.contains('picked'), true);
  assert.deepEqual([t.el('quickTalk').hidden, t.el('talk').hidden, t.el('whole').hidden], [true, true, true]);
  assert.deepEqual(t.picks(), []);
  t.el('quickSend').handlers.get('click')!({});
  await t.settle();
  assert.deepEqual(t.shares(), []);
});

test('고른 글이 아주 길면 선택 내용의 크기 한도 안에 들게 앞부분만 담고 cut 을 적는다', async () => {
  const t = await setup();
  const big = Array.from({ length: 3000 }, (_, i) => `SELECT '${'가'.repeat(20)}' AS c${i};`).join('\n');
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'snippet.update', input: { snippet: 'code1', source: big } }]));
  await t.change();
  assert.equal(t.rows().length, 3000);
  await t.clickNumber(1);
  await t.clickNumber(3000, { shift: true });
  // 다른 조각의 범위도 함께 담는다. 남은 자리가 없으면 그 글은 비고 cut 이다
  await t.open('code2');
  await t.clickNumber(1, { ctrl: true });
  const pick = t.picks().at(-1)!;
  const [first, second] = pick.payload.items;
  assert.deepEqual([first.lines, first.cut, second.lines], [[1, 3000], true, [1, 1]]);
  assert.ok(big.startsWith(first.text) && first.text.length < big.length);
  assert.ok(Buffer.byteLength(JSON.stringify(pick.payload)) < 64 * 1024, String(Buffer.byteLength(JSON.stringify(pick.payload))));
  // 코어가 받았고, AI 는 저장한 글에서 앞의 200줄을 읽고 나머지는 줄 범위로 읽게 한다
  const read = await t.readSelection();
  assert.match(read, /Selected lines 1 to 3000 of \(code1\) login \[sql\], 3000 lines:/);
  assert.match(read, /\.\.\. 2800 lines more not shown\. Read them with read_concept scope code1:201-3000\./);
  assert.match(read, /Selected line 1 of \(code2\) main\.rs \[rust\], 1 line: not shown, because the selection is long\. Read them with read_concept scope code2:1-1\./);
});

test('끌거나 두 번 눌러 고른 글은 CSS 강조로 칠해 말할 칸을 누르고 쳐도 남고, 고른 것을 풀거나 다른 조각을 열거나 코드를 다시 그리면 지운다', async () => {
  const t = await setup();
  await t.drag(2, 3);
  assert.deepEqual(t.marks(), [[2, 3]]);
  // Ctrl 로 끌면 더해 칠한다
  await t.drag(5, 5, 3, true);
  assert.deepEqual(t.marks(), [[2, 3], [5, 5]]);
  // 말할 칸을 누르고 쳐도 고른 줄과 칠한 글이 남는다(브라우저의 글 선택은 그 칸으로 옮겨 간다)
  t.setSelection(null);
  await t.press(t.el('quickSaid'));
  t.el('quickSaid').value = 'why';
  t.el('quickSaid').handlers.get('input')!({});
  await t.settle();
  assert.deepEqual(picksOf(t), [['code1', 2, 3], ['code1', 5, 5]]);
  assert.deepEqual(t.marks(), [[2, 3], [5, 5]]);
  // Ctrl 없이 줄 번호를 누르면 고른 것이 바뀌어 칠한 글은 지운다
  await t.clickNumber(1);
  assert.deepEqual(t.marks(), []);
  // 두 번 누른 낱말도 칠하고, Esc 로 풀면 지운다
  await t.doubleClick(4, 'SELECT');
  assert.deepEqual([picksOf(t), t.marks()], [[['code1', 4, 4]], [[4, 4]]]);
  await t.key('Escape');
  assert.deepEqual(t.marks(), []);
  // 다른 조각을 열면 지운다(고른 줄은 남는다)
  await t.drag(2, 2);
  await t.open('code2');
  assert.deepEqual([picksOf(t), t.marks()], [[['code1', 2, 2]], []]);
  // 코드를 다시 그리면 지운다
  await t.open('code1');
  await t.drag(3, 3, 3, true);
  assert.deepEqual(t.marks(), [[3, 3]]);
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'snippet.edit', input: { snippet: 'code1', edits: [{ find: 'END', replace: 'END;' }] } }]));
  await t.change();
  assert.deepEqual(t.marks(), []);
  // 칩의 x 로 범위를 빼도 지운다
  await t.drag(2, 2);
  t.chips()[0][1].handlers.get('click')!({});
  await t.settle();
  assert.deepEqual(t.marks(), []);
});

test('두 번 누른 낱말은 찾기 칸에 들어가 모든 조각에서 찾고, 그 자리가 지금 결과다. 보는 곳, 열린 조각, 포커스는 그대로이고 끌어 고른 글은 넣지 않는다', async () => {
  const t = await setup();
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'snippet.add', input: { title: 'more.sql', source: 'SELECT 2;\nselect 3;' } }]));
  await t.change();
  await t.open('code3');
  FakeEl.focused = [];
  FakeEl.scrolled = 0;
  // 브라우저는 뒤의 빈칸까지 고르기도 한다. 앞뒤 빈칸은 뺀다
  await t.doubleClick(2, 'select ');
  assert.equal(t.el('search').value, 'select');
  assert.equal(t.el('matches').textContent, '3 / 3 in 2 snippets');
  assert.equal(t.get('selectedId'), 'code3');
  assert.deepEqual([FakeEl.focused, FakeEl.scrolled], [[], 0], '포커스를 옮기지 않고 보는 곳을 움직이지 않는다');
  assert.deepEqual([...t.rows()].map((r) => r.className), ['row match', 'row picked match current']);
  assert.deepEqual(picksOf(t), [['code3', 2, 2]], '두 번 누른 줄도 고른다');
  // 끌어 고른 글, 빈칸이 든 글, 여러 줄은 넣지 않는다
  await t.drag(1, 1);
  assert.equal(t.el('search').value, 'select');
  await t.doubleClick(1, 'SELECT 2');
  assert.equal(t.el('search').value, 'select');
  await t.doubleClick(1, 'x'.repeat(101));
  assert.equal(t.el('search').value, 'select');
});

test('찾기 칸은 모든 조각에서 찾고, 다음과 이전이 열린 조각 다음 조각으로 넘어가 그 조각을 열며 끝에서 처음으로 돈다. 고른 것은 남는다', async () => {
  const t = await setup();
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'snippet.add', input: { title: 'more.sql', source: 'SELECT 2;\r\nselect 3;' } }]));
  await t.change();
  await t.clickNumber(2);
  const search = t.el('search');
  const type = async (v: string) => { search.value = v; search.handlers.get('input')!({}); await t.settle(); };
  const enter = async (shift = false) => { search.handlers.get('keydown')!({ key: 'Enter', shiftKey: shift, isComposing: false, preventDefault() {} }); await t.settle(); };
  const current = () => [t.get('selectedId'), t.rows().findIndex((r) => r.classList.contains('current')) + 1];
  // 찾기 줄(찾기 칸, 이전, 다음)을 눌러도 고른 것은 남는다
  await t.press(search);
  await t.press(t.el('next'));
  assert.deepEqual(picksOf(t), [['code1', 2, 2]]);
  FakeEl.focused = [];
  await type('Select');
  assert.equal(t.el('matches').textContent, '1 / 3 in 2 snippets');
  assert.deepEqual(current(), ['code1', 4]);
  t.el('next').handlers.get('click')!({});
  await t.settle();
  assert.deepEqual(current(), ['code3', 1], '다음 조각을 연다');
  assert.equal(t.el('snippets').value, 'code3');
  assert.equal(t.el('matches').textContent, '2 / 3 in 2 snippets');
  await enter();
  assert.deepEqual([current(), t.el('matches').textContent], [['code3', 2], '3 / 3 in 2 snippets']);
  await enter();
  assert.deepEqual([current(), t.el('matches').textContent], [['code1', 4], '1 / 3 in 2 snippets'], '끝에서 처음으로 돈다');
  await enter(true);
  assert.deepEqual(current(), ['code3', 2], 'Shift+Enter 는 거꾸로 돈다');
  assert.deepEqual(FakeEl.focused, [], '찾기 칸에서 포커스가 나가지 않는다');
  assert.deepEqual(picksOf(t), [['code1', 2, 2]], '조각을 옮겨도 고른 것은 남는다');
  // 열린 조각에 없으면 다른 조각의 수를 보이고, 다음은 그 뒤 조각의 처음, 이전은 그 앞 조각의 끝으로 간다
  await t.open('code2');
  assert.equal(t.el('matches').textContent, '3 in other snippets');
  t.el('next').handlers.get('click')!({});
  await t.settle();
  assert.deepEqual(current(), ['code3', 1]);
  await t.open('code2');
  t.el('previous').handlers.get('click')!({});
  await t.settle();
  assert.deepEqual(current(), ['code1', 4]);
  // 한 조각에만 있으면 조각 수를 붙이지 않는다
  await type('procedure');
  assert.equal(t.el('matches').textContent, '1 / 1');
  await type('nothing here');
  assert.equal(t.el('matches').textContent, 'No matches');
  assert.equal(t.el('next').disabled, true);
});
