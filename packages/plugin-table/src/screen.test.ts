// 표와 차트 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(효과음의 screen.test.ts 와 같은 방식).
// 논리가 없어도 돌도록 호스트는 table.md 7절의 JSON 을 손으로 만든 것으로 답하고, 조작(csv.set)은 화면이 보내는 모양을 받아 그 결과를 흉내 낸다.
// 실제 끌기와 스크롤, 작업 폴더에 쓴 파일은 브라우저와 코어에서만 되므로 check/core.check.mjs 가 본다. 여기서는 그린 표와 차트, 고르기와 선택
// 내용의 모양, 정렬과 거르기, CSV 와 차트 저장의 부름, 다시 읽은 뒤의 상태, 보기만 하는 화면, 언어를 본다.
// 마지막 시험은 실제 논리로 화면을 돌린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { tcChartScene, tcCsv, tcSvgText } from './chart.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const html = fs.readFileSync(path.join(pluginDir, 'ui/index.html'), 'utf8');
const SCRIPT = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
const BODY = html.slice(html.indexOf('<body>'), html.indexOf('<script>'));

type Json = any;
type Handler = (e: any) => unknown;

// ---- 가짜 DOM ----

class FakeNode {}
class FakeEl extends FakeNode {
  children: any[] = [];
  parentEl: FakeEl | null = null;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  handlers = new Map<string, Handler[]>();
  hidden = false;
  private ownText = '';
  value = '';
  checked = false;
  className = '';
  clientWidth = 800;
  clientHeight = 400;
  scrollTop = 0;
  lang = 'en';
  classList = {
    add: (c: string) => this.classList.toggle(c, true),
    remove: (c: string) => this.classList.toggle(c, false),
    toggle: (c: string, on?: boolean) => { const set = new Set(this.className.split(/\s+/).filter(Boolean)); const v = on ?? !set.has(c); if (v) set.add(c); else set.delete(c); this.className = [...set].join(' '); return v; },
    contains: (c: string) => this.className.split(/\s+/).includes(c),
  };
  constructor(public tag: string) { super(); }
  get tagName() { return this.tag.toUpperCase(); }
  get parentElement() { return this.parentEl; }
  get textContent(): string { return this.children.length ? this.children.map(text).join('') : this.ownText; }
  set textContent(v: string) { this.children = []; this.ownText = String(v); }
  // 실제 DOM 은 배열을 넣으면 "[object HTMLElement]" 같은 글로 바꿔 보인다. 그런 실수를 시험에서 바로 알게 거절한다
  append(...c: unknown[]) {
    for (const x of c) {
      if (Array.isArray(x) || (typeof x === 'object' && x !== null && !(x instanceof FakeEl))) throw new Error(`요소가 아닌 것을 넣었다: ${String(x)}`);
      if (x instanceof FakeEl) x.parentEl = this;
      this.children.push(x);
    }
  }
  replaceChildren(...c: unknown[]) { this.children = []; this.append(...c); }
  // SVG 요소는 class 를 속성으로 단다. 실제 DOM 처럼 className 과 같은 것으로 본다
  setAttribute(k: string, v: string) { if (k === 'class') this.className = String(v); else this.attrs.set(k, String(v)); }
  getAttribute(k: string) { return k === 'class' ? (this.className || null) : this.attrs.get(k) ?? null; }
  hasAttribute(k: string) { return k === 'class' ? Boolean(this.className) : this.attrs.has(k); }
  removeAttribute(k: string) { this.attrs.delete(k); }
  addEventListener(type: string, fn: Handler) { this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]); }
  fire(type: string, e: any = {}) { let r: unknown; for (const fn of this.handlers.get(type) ?? []) r = fn(e); return r; }
  /** 간단한 선택자만 본다: 태그, .클래스, #id, [속성], [속성="값"] 을 붙여 쓴 것과 쉼표 목록. :not(...) 은 지나간다. */
  matches(sel: string): boolean {
    return sel.split(',').some((one) => {
      const s = one.trim().replace(/:not\([^)]*\)/g, '');
      const tag = /^[a-z]+/i.exec(s)?.[0];
      if (tag && tag.toLowerCase() !== this.tag.toLowerCase()) return false;
      for (const m of s.matchAll(/\.([\w-]+)/g)) if (!this.classList.contains(m[1])) return false;
      for (const m of s.matchAll(/#([\w-]+)/g)) if (this.attrs.get('id') !== m[1]) return false;
      for (const m of s.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) if (!this.attrs.has(m[1]) || (m[2] !== undefined && this.attrs.get(m[1]) !== m[2])) return false;
      return Boolean(tag) || /[.#[]/.test(s);
    });
  }
  closest(sel: string): FakeEl | null { for (let n: FakeEl | null = this; n; n = n.parentEl) if (n.matches(sel)) return n; return null; }
  querySelectorAll(sel: string): FakeEl[] { return findAll(this, (e) => e !== this && e.matches(sel)); }
  querySelector(sel: string): FakeEl | null { return this.querySelectorAll(sel)[0] ?? null; }
  contains(n: unknown) { for (let x = n as FakeEl | null; x; x = x.parentEl) if (x === this) return true; return false; }
  focus() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight, right: this.clientWidth, bottom: this.clientHeight }; }
}

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const text = (n: unknown): string => (typeof n === 'string' ? n : n instanceof FakeEl ? n.textContent : '');
function findAll(n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) findAll(c, pred, out);
  return out;
}

// ---- table.md 7절의 JSON(손으로 만든 것) ----

const COLS = [
  { key: 'month', name: 'Month', type: 'date', unit: null },
  { key: 'region', name: 'Region', type: 'text', unit: null },
  { key: 'sales', name: 'Sales', type: 'number', unit: 'USD' },
];
const chartOf = (id: string, extra: Json) => ({ id, name: '', table: 'tb1', kind: 'bar', x: 'month', y: ['sales'], group: null, size: null, stacked: false, title: null, xLabel: null, yLabel: null, colors: null, order: 'V', ...extra });
function scene(): Json {
  return {
    tables: [
      {
        id: 'tb1', name: 'Monthly sales', note: 'Made up for the test', columns: COLS, digest: 'aaaa0001', source: null, csv: null,
        rows: [['2026-01', 'North', 120], ['2026-01', 'South', 90], ['2026-02', 'North', 150], ['2026-02', 'South', 'n/a'], ['2026-03', 'North', null], ['2026-03', 'South', 130]],
      },
      { id: 'tb2', name: 'Survey', note: '', columns: [{ key: 'answer', name: 'Answer', type: 'text', unit: null }, { key: 'count', name: 'Count', type: 'number', unit: null }], digest: 'bbbb0002', source: null, csv: null, rows: [['Yes', 42], ['No', 17], ['Not sure', 8]] },
    ],
    charts: [
      chartOf('ch1', { name: 'Sales by Month and Region', kind: 'line', group: 'region' }),
      chartOf('ch2', { name: 'Sales by Region', x: 'region' }),
      chartOf('ch3', { name: 'Answers', table: 'tb2', kind: 'pie', x: 'answer', y: ['count'] }),
    ],
  };
}

interface Opts { caps?: Record<string, unknown>; state?: Json; editing?: string; host?: Record<string, (p: any) => Promise<unknown>> }

const FILES = { maxBytes: 1073741824, largeBytes: 10485760, addFile: true, download: true };

async function setup(opts: Opts = {}) {
  let state: Json = opts.state ?? scene();
  let rev = 1;
  let tokenSeq = 0;
  let selSeq = 0;
  let fileSeq = 0;
  const log: Array<{ type: 'call' | 'event'; method?: string; params?: any; raw?: any; event?: string; token?: string }> = [];
  const tokens = new Map<string, string>();
  let listener: ((e: unknown) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const parent: Record<string, unknown> = {};
  /** 받은 조작(화면이 보내는 것은 csv.set 하나)을 손으로 만든 JSON 에 흉내 낸다. */
  function applyFake(steps: any[]) {
    for (const st of steps) {
      if (st.op !== 'csv.set') throw new Error(`가짜 호스트가 모르는 조작 ${st.op}`);
      const t = state.tables.find((x: Json) => x.id === st.input.table);
      t.csv = st.input.file === null ? null : { file: st.input.file, digest: st.input.digest, fileName: `${t.name}.csv` };
    }
    rev += 1;
    return { ok: true, revision: `h${rev}`, ids: {}, created: [], summary: `조작 ${steps.map((s) => s.op).join(', ')}`, notices: [], conflicts: [] };
  }
  const caps = { edit: true, selection: true, conceptSelection: true, conceptPick: true, output: ['svg', 'png'], outputView: true, files: FILES, ...(opts.caps ?? {}) };
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => {
      const token = `t${(tokenSeq += 1)}`;
      tokens.set(token, `h${rev}`);
      return { ok: true, base: `h${rev}`, body: clone(state), withOthers: clone(state), instance: 'p1', editing: { id: opts.editing ?? 'p1', title: 'Table & Chart', kind: 'concept' }, renderToken: token };
    },
    capabilities: async () => caps,
    applyOperation: async (req) => applyFake(req.steps),
    shareSelection: async () => ({ ok: true, selection: `sel${(selSeq += 1)}` }),
    setPick: async () => ({ ok: true }),
    saveOutput: async (p) => ({ ok: true, output: 'o1', artifact: 'a1', fileName: `chart.${p.format}`, savedTo: 'folder', path: `aic-screens/aic.table/p1/chart.${p.format}` }),
    addFile: async (p) => ({ ok: true, file: { id: `file-${(fileSeq += 1)}`, kind: 'text', mediaType: 'text/csv', bytes: p.data.length, fileName: p.name, large: false, reduced: null } }),
    downloadFile: async (p) => ({ ok: true, fileName: p.fileName, bytes: 100, mediaType: 'text/csv', savedTo: 'folder', path: `aic-screens/aic.table/p1/${p.fileName}` }),
    undo: async () => ({ ok: true }),
    redo: async () => ({ ok: true }),
    ...(opts.host ?? {}),
  };
  parent.postMessage = (msg: Record<string, any>) => {
    if (typeof msg.method !== 'string') { log.push({ type: 'event', event: msg.event, token: msg.token }); return; }
    log.push({ type: 'call', method: msg.method, params: clone(msg.params), raw: msg.params });
    const id = msg.id;
    last = answers[msg.method](msg.params).then(
      (result) => listener!({ source: parent, data: { aic: 1, id, result } }),
      (err: Error) => listener!({ source: parent, data: { aic: 1, id, error: err.message } }),
    );
  };
  // 화면 파일의 본문을 요소 나무로 만든다. 정적 요소의 부모가 있어야 closest 로 찾는다
  const els = new Map<string, FakeEl>();
  const root = new FakeEl('body');
  const stack: FakeEl[] = [root];
  for (const m of BODY.slice('<body>'.length).matchAll(/<(\/?)(\w+)([^>]*)>/g)) {
    if (m[1]) { stack.pop(); continue; }
    const n = new FakeEl(m[2]);
    for (const a of m[3].matchAll(/([\w-]+)="([^"]*)"/g)) { if (a[1] === 'class') n.className = a[2]; else n.setAttribute(a[1], a[2]); }
    if (/\bhidden\b(?!=)/.test(m[3])) n.hidden = true;
    stack[stack.length - 1].append(n);
    if (n.getAttribute('id')) els.set(n.getAttribute('id')!, n);
    stack.push(n);
  }
  const getEl = (id: string) => { if (!els.has(id)) els.set(id, new FakeEl('div')); return els.get(id)!; };
  const winHandlers = new Map<string, Handler[]>();
  const documentElement = new FakeEl('html');
  const win: Record<string, any> = { addEventListener: (type: string, fn: Handler) => { if (type === 'message') listener = fn; winHandlers.set(type, [...(winHandlers.get(type) ?? []), fn]); } };
  const env = vm.createContext({
    parent,
    Node: FakeNode,
    TextEncoder,
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    document: {
      documentElement,
      getElementById: getEl,
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
      activeElement: null,
    },
    window: win,
  });
  vm.runInContext(SCRIPT, env);
  const run = (code: string) => vm.runInContext(code, env);
  const get = (code: string) => clone(vm.runInContext(code, env));
  const settle = async () => {
    for (let i = 0; i < 40; i += 1) {
      await last;
      await new Promise((r) => setImmediate(r));
    }
  };
  const el = (id: string) => getEl(id);
  const buttons = (r: FakeEl, label: string) => findAll(r, (e) => e.tag === 'button' && (text(e) === label || e.attrs.get('aria-label') === label));
  const press = async (r: FakeEl, label: string) => {
    const hit = buttons(r, label);
    assert.ok(hit.length > 0, `${label} 버튼을 찾지 못함`);
    assert.ok(!hit[0].attrs.has('disabled'), `${label} 버튼이 꺼져 있다`);
    void hit[0].fire('click', {});
    await settle();
  };
  const byAria = (r: FakeEl, aria: string) => findAll(r, (e) => e.attrs.get('aria-label') === aria)[0];
  const calls = (method?: string) => log.filter((x) => x.type === 'call' && (!method || x.method === method));
  const ops = () => calls('applyOperation').map((c) => c.params);
  const picks = () => calls('setPick').map((c) => c.params);
  const shares = () => calls('shareSelection').map((c) => c.params);
  const fireWin = (type: string, e: Record<string, unknown>) => { for (const h of winHandlers.get(type) ?? []) h(e); };
  const key = (k: Record<string, unknown>) => fireWin('keydown', { preventDefault() {}, target: root, ...k });
  const emit = async (d: Record<string, unknown>) => { listener!({ source: parent, data: { aic: 1, ...d } }); await settle(); };
  /** 표의 행(tr)과 셀(td). row 는 표의 행 번호, c 는 열의 차례다. */
  const tr = (row: number) => findAll(el('tbody'), (e) => e.tag === 'tr' && e.attrs.get('data-row') === String(row))[0];
  const td = (row: number, c: number) => findAll(tr(row), (e) => e.tag === 'td' && e.attrs.get('data-c') === String(c))[0];
  const visibleRows = () => findAll(el('tbody'), (e) => e.tag === 'tr' && e.attrs.has('data-row')).map((e) => Number(e.attrs.get('data-row')));
  const down = async (target: FakeEl, extra: Record<string, unknown> = {}) => {
    el('grid').fire('pointerdown', { target, button: 0, clientX: 10, clientY: 10, ...extra });
    fireWin('pointerup', { target });
    await settle();
  };
  const chartSvg = () => findAll(el('chartBox'), (e) => e.tag === 'svg')[0];
  const marks = () => findAll(chartSvg(), (e) => e.attrs.has('data-row') && !e.classList.contains('tc-legend'));
  const clickChart = async (target: FakeEl, extra: Record<string, unknown> = {}) => { el('chartBox').fire('click', { target, ...extra }); await settle(); };
  await settle();
  return {
    env, run, get, settle, el, press, byAria, calls, ops, picks, shares, key, emit, fireWin, tr, td, visibleRows, down, chartSvg, marks, clickChart, log, tokens, documentElement, root,
    state: () => state,
    setState: (s: Json) => { state = s; rev += 1; },
    rev: () => `h${rev}`,
  };
}

const PAYLOAD = 'aic.table/selection-1';

// ---- 시험 ----

test('간단한 화면: 위쪽 줄은 아이콘 한 줄이고, 첫 표와 그 첫 차트를 열어 그리며, 보내는 칸과 쓰는 법과 거르기 칸은 숨긴 채 시작한다', async () => {
  const t = await setup();
  assert.deepEqual(t.log[0], { type: 'event', event: 'ready', token: undefined }, '화면 스크립트의 끝에서 ready 를 먼저 알린다');
  const bar = t.el('bar');
  const icons = findAll(bar, (e) => e.tag === 'button' && e.className.includes('icon'));
  for (const b of icons) assert.ok(b.attrs.get('aria-label') && b.attrs.get('title'), '아이콘 버튼에는 aria-label 과 title 이 있다');
  assert.deepEqual(icons.map((b) => b.attrs.get('aria-label')), ['Table and chart list', 'Layout', 'Filter rows', 'Save CSV', 'Save chart', 'How to use']);
  assert.equal(t.el('help').hidden, true);
  assert.equal(t.el('talkBar').hidden, true, '보내는 칸은 고른 것이 있을 때만 뜬다');
  assert.equal(t.el('filterBar').hidden, true);
  assert.equal(t.el('main').hidden, false);
  // 목록: 표마다 행 수, 그 아래 차트
  const list = t.el('list');
  assert.equal(text(findAll(list, (e) => e.tag === 'h2')[0]), '2 tables');
  assert.deepEqual(findAll(list, (e) => e.tag === 'button').map((b) => text(b)), ['Monthly sales', 'Sales by Month and Region', 'Sales by Region', 'Survey', 'Answers']);
  assert.deepEqual(findAll(list, (e) => e.className === 'len').map(text), ['6 rows', '3 rows']);
  assert.equal(findAll(list, (e) => e.tag === 'button' && e.attrs.get('data-chart') === 'ch1')[0].attrs.get('title'), 'Sales by Month and Region (ch1), line chart. Click to open this chart');
  assert.deepEqual([t.get('curTable'), t.get('curChart')], ['tb1', 'ch1']);
  // 차트: chart.js 의 요소 나무를 그대로 옮긴 SVG
  const svg = t.chartSvg();
  assert.equal(svg.attrs.get('viewBox'), '0 0 800 480');
  assert.equal(svg.attrs.get('aria-label'), 'Sales by Month and Region (ch1), line chart');
  assert.equal(svg.attrs.has('xmlns'), false, 'xmlns 는 createElementNS 가 맡는다');
  const tb = t.state().tables[0];
  const want = tcChartScene(t.state().charts[0], tb, tb.rows, {});
  assert.equal(t.marks().length, want.info.marks, '화면의 막대와 점의 수가 같은 계산의 그림과 같다');
  assert.deepEqual(t.get('chartInfo.series'), [{ id: 'North', label: 'North' }, { id: 'South', label: 'South' }]);
  // 표: 머리(이름, 행 수, 메모), 열 이름과 단위, 0부터 세는 행 번호
  assert.match(text(t.el('tableHead')), /^Monthly salestb16 rowsNote: Made up for the test$/);
  assert.deepEqual(findAll(t.el('thead'), (e) => e.tag === 'th').map((h) => text(h).trim()), ['#', 'Month', 'Region', 'Sales (USD)']);
  assert.deepEqual(t.visibleRows(), [0, 1, 2, 3, 4, 5]);
  assert.equal(text(findAll(t.tr(0), (e) => e.tag === 'th')[0]), '0');
  // 맞지 않는 값은 표시하고 까닭을 단다. 숫자 열은 오른쪽에 붙인다
  assert.match(t.td(3, 2).className, /\bbad\b/);
  assert.equal(t.td(3, 2).attrs.get('title'), 'Does not match the column type (number)');
  assert.match(t.td(0, 2).className, /\bnum\b/);
  assert.equal(text(t.td(4, 2)), '');
  // 다 그린 뒤 그 revision 의 토큰을 알린다
  const rendered = t.log.filter((m) => m.event === 'rendered').at(-1)!;
  assert.equal(t.tokens.get(rendered.token!), t.rev());
  // 쓰는 법, 목록 접기, 보는 방법
  await t.press(bar, 'How to use');
  assert.match(text(t.el('help')), /^Click a table or chart in the list to open it\.[\s\S]*Row numbers start at 0, as the AI counts them\.[\s\S]*Selecting is enough: when you talk in the chat/);
  await t.press(bar, 'Table and chart list');
  assert.equal(t.el('list').hidden, true);
  assert.equal(t.el('main').attrs.get('data-list'), 'closed');
  await t.press(bar, 'Layout');
  await t.press(bar, 'Chart only');
  assert.deepEqual([t.el('chartBox').hidden, t.el('tableBox').hidden, t.el('work').attrs.get('data-layout')], [false, true, 'chart']);
  await t.press(bar, 'Table only');
  assert.deepEqual([t.el('chartBox').hidden, t.el('tableBox').hidden], [true, false]);
  await t.press(bar, 'Chart and table');
  assert.deepEqual([t.el('chartBox').hidden, t.el('tableBox').hidden], [false, false]);
  assert.equal(t.ops().length, 0, '보기만 바꾸는 것은 조작을 보내지 않는다');
});

test('목록: 표를 누르면 그 표와 첫 차트를 열고 표 전체를, 차트를 누르면 그 차트를 연다. 차트가 없는 표는 그렇다고 적는다', async () => {
  const t = await setup();
  await t.press(t.el('list'), 'Answers');
  assert.deepEqual([t.get('curTable'), t.get('curChart')], ['tb2', 'ch3']);
  assert.deepEqual(t.get('payloadOf(sel)'), { kind: PAYLOAD, table: 'tb2', chart: 'ch3', labels: { tb2: 'Survey', ch3: 'Answers' } });
  assert.match(text(t.el('talkBar')), /^Selected: chart Answers \(ch3\)/);
  // 원 차트의 범례는 조각마다 data-row 를 단다
  assert.equal(findAll(t.chartSvg(), (e) => e.classList.contains('tc-legend')).length, 3);
  await t.press(t.el('list'), 'Monthly sales');
  assert.deepEqual([t.get('curTable'), t.get('curChart')], ['tb1', 'ch1']);
  assert.deepEqual(t.get('payloadOf(sel)'), { kind: PAYLOAD, table: 'tb1', labels: { tb1: 'Monthly sales' } });
  assert.match(text(t.el('talkBar')), /^Selected: table Monthly sales \(tb1\)/);
  const s = t.state();
  s.charts = s.charts.filter((c: Json) => c.table !== 'tb2');
  t.setState(s);
  await t.emit({ event: 'change' });
  await t.press(t.el('list'), 'Survey');
  assert.equal(t.get('curChart'), null);
  assert.equal(text(t.el('chartBox')), 'This table has no chart yet. Ask the AI to draw one.');
  // 표가 하나도 없으면 AI 에게 만들어 달라고 하라는 글을 보인다
  t.setState({ tables: [], charts: [] });
  await t.emit({ event: 'change' });
  assert.equal(t.el('empty').hidden, false);
  assert.equal(text(t.el('empty')), 'No tables yet. Ask the AI to make a table or a chart from your data.');
  assert.deepEqual([t.el('chartBox').hidden, t.el('tableBox').hidden], [true, true]);
  assert.equal(text(t.el('toast')), 'What you selected was deleted, so the selection is cleared');
});

test('셀 고르기: 누르면 하나, Shift 는 범위, Ctrl 은 더하고 빼기. 고른 행의 막대와 점이 차트에 표시되고 setPick 으로 알린다', async () => {
  const t = await setup();
  await t.down(t.td(0, 2));
  assert.deepEqual(t.get('payloadOf(sel)'), { kind: PAYLOAD, table: 'tb1', cells: [{ row: 0, column: 'sales' }], labels: { tb1: 'Monthly sales' } });
  assert.match(t.td(0, 2).className, /\bon\b/);
  assert.equal(t.el('talkBar').hidden, false);
  assert.match(text(t.el('talkBar')), /^Selected: Monthly sales, row 0, Sales: 120/);
  // 차트에서 그 행의 점이 표시된다
  const on = t.marks().filter((m) => m.classList.contains('tc-on')).map((m) => m.attrs.get('data-row'));
  assert.deepEqual(on, ['0']);
  assert.deepEqual(t.picks().at(-1), { base: t.rev(), payload: t.get('payloadOf(sel)'), records: ['tb1'] });
  // Shift: 기준 셀에서 이 셀까지
  await t.down(t.td(2, 1), { shiftKey: true });
  assert.deepEqual(t.get('sel.cells'), [{ row: 0, column: 'region' }, { row: 0, column: 'sales' }, { row: 1, column: 'region' }, { row: 1, column: 'sales' }, { row: 2, column: 'region' }, { row: 2, column: 'sales' }]);
  assert.match(text(t.el('talkBar')), /^Selected: 6 cells of Monthly sales/);
  // Ctrl: 하나를 빼고 하나를 더한다
  await t.down(t.td(1, 1), { ctrlKey: true });
  await t.down(t.td(5, 0), { ctrlKey: true });
  assert.equal(t.get('sel.cells').length, 6);
  assert.ok(t.get('sel.cells').some((c: Json) => c.row === 5 && c.column === 'month'));
  // 끌기: 누른 셀에서 끌어 간 셀까지. 끄는 동안 보내는 칸을 숨기고 코어에 알리지 않는다
  const n = t.picks().length;
  t.el('grid').fire('pointerdown', { target: t.td(1, 0), button: 0, clientX: 10, clientY: 10 });
  t.fireWin('pointermove', { target: t.td(3, 1), clientX: 60, clientY: 80, buttons: 1 });
  assert.equal(t.el('talkBar').hidden, true, '끄는 동안 숨긴다');
  assert.equal(t.picks().length, n, '끄는 동안은 알리지 않는다');
  t.fireWin('pointerup', { target: t.td(3, 1) });
  await t.settle();
  assert.deepEqual(t.get('sel.cells').map((c: Json) => `${c.row}:${c.column}`), ['1:month', '1:region', '2:month', '2:region', '3:month', '3:region']);
  assert.equal(t.el('talkBar').hidden, false);
  assert.equal(t.picks().length, n + 1);
  // Esc 로 푼다
  t.key({ key: 'Escape' });
  await t.settle();
  assert.equal(t.get('sel'), null);
  assert.equal(t.picks().at(-1), null, '고른 것이 없어지면 null 로 지운다');
});

test('행과 열 고르기: 행 번호와 열 이름을 누르고 Shift 와 Ctrl 로 넓힌다. 고른 열의 셀과 머리를 칠한다', async () => {
  const t = await setup();
  const rh = (row: number) => findAll(t.tr(row), (e) => e.tag === 'th')[0];
  await t.down(rh(1));
  assert.deepEqual(t.get('sel.rows'), [1]);
  assert.match(t.tr(1).className, /\bon\b/);
  await t.down(rh(3), { shiftKey: true });
  assert.deepEqual(t.get('sel.rows'), [1, 2, 3]);
  await t.down(rh(2), { ctrlKey: true });
  assert.deepEqual(t.get('sel.rows'), [1, 3]);
  assert.match(text(t.el('talkBar')), /^Selected: 2 rows of Monthly sales/);
  assert.deepEqual(t.get('payloadOf(sel)').rows, [1, 3]);
  const head = (key: string) => findAll(t.el('thead'), (e) => e.tag === 'th' && e.attrs.get('data-key') === key)[0];
  await t.down(head('sales'));
  assert.deepEqual(t.get('payloadOf(sel)'), { kind: PAYLOAD, table: 'tb1', columns: ['sales'], labels: { tb1: 'Monthly sales', sales: 'Sales' } });
  assert.match(head('sales').className, /\bon\b/);
  assert.match(t.td(0, 2).className, /\bcol\b/);
  assert.match(text(t.el('talkBar')), /^Selected: column Sales of Monthly sales/);
  await t.down(head('month'), { shiftKey: true });
  assert.deepEqual(t.get('sel.columns'), ['month', 'region', 'sales']);
  await t.down(head('region'), { ctrlKey: true });
  assert.deepEqual(t.get('sel.columns'), ['month', 'sales']);
  assert.equal(t.ops().length, 0);
});

test('차트 고르기: 막대와 점(계열과 행), 범례와 선(계열), 원의 조각. 차트에서 고른 것의 행이 표에 표시된다', async () => {
  const t = await setup();
  const south = t.marks().find((m) => m.attrs.get('data-row') === '5')!;
  await t.clickChart(south);
  assert.deepEqual(t.get('payloadOf(sel)'), { kind: PAYLOAD, table: 'tb1', chart: 'ch1', marks: [{ series: 'South', row: 5 }], labels: { tb1: 'Monthly sales', ch1: 'Sales by Month and Region' } });
  assert.match(text(t.el('talkBar')), /^Selected: South, 2026-03: 130 in Sales by Month and Region/);
  assert.match(t.tr(5).className, /\bmarked\b/);
  assert.equal(south.classList.contains('tc-on'), true);
  // Ctrl 로 하나 더
  await t.clickChart(t.marks().find((m) => m.attrs.get('data-row') === '0')!, { ctrlKey: true });
  assert.deepEqual(t.get('sel.marks'), [{ series: 'South', row: 5 }, { series: 'North', row: 0 }]);
  assert.match(text(t.el('talkBar')), /^Selected: 2 marks in Sales by Month and Region/);
  // 범례: 계열 하나. 그 계열의 행이 모두 표에 표시된다
  const legend = findAll(t.chartSvg(), (e) => e.classList.contains('tc-legend') && e.attrs.get('data-series') === '0')[0];
  await t.clickChart(findAll(legend, (e) => e.tag === 'text')[0] ?? legend);
  assert.deepEqual(t.get('payloadOf(sel)').series, ['North']);
  assert.deepEqual(t.get('payloadOf(sel)').labels, { tb1: 'Monthly sales', ch1: 'Sales by Month and Region', North: 'North' });
  assert.deepEqual([0, 2, 4].map((r) => /\bmarked\b/.test(t.tr(r).className)), [true, true, false], '그린 점의 행만(빈 값의 행 4 는 그리지 않았다)');
  assert.equal(legend.classList.contains('tc-on'), true);
  assert.match(text(t.el('talkBar')), /^Selected: series North in Sales by Month and Region/);
  // 선을 눌러도 계열이다
  const line = findAll(t.chartSvg(), (e) => e.classList.contains('tc-line') && e.attrs.get('data-series') === '1')[0];
  await t.clickChart(line);
  assert.deepEqual(t.get('sel.series'), ['South']);
  assert.equal(line.classList.contains('tc-on'), true);
  // 표에서 고르면 차트에서 고른 것은 풀린다(한 번에 한 가지)
  await t.down(t.td(2, 0));
  assert.equal(t.get('sel.kind'), 'cells');
  assert.equal(line.classList.contains('tc-on'), false);
  // 원: 조각과 범례 모두 그 행이다
  await t.press(t.el('list'), 'Answers');
  const slice = t.marks().find((m) => m.attrs.get('data-row') === '1')!;
  await t.clickChart(slice);
  assert.deepEqual(t.get('sel.marks'), [{ series: 'count', row: 1 }]);
  assert.match(text(t.el('talkBar')), /^Selected: Count, No: 17 in Answers/);
  const pieLegend = findAll(t.chartSvg(), (e) => e.classList.contains('tc-legend') && e.attrs.get('data-row') === '2')[0];
  await t.clickChart(pieLegend);
  assert.deepEqual(t.get('sel.marks'), [{ series: 'count', row: 2 }]);
  assert.equal(pieLegend.classList.contains('tc-on'), true);
});

test('정렬과 거르기: 보기만 바꾸고 행 번호는 표의 것 그대로이며, 빈 값은 끝에 둔다. 선택 내용에 view 로 함께 간다', async () => {
  const t = await setup();
  const sortBtn = (key: string) => findAll(t.el('thead'), (e) => e.tag === 'button' && e.className === 'sort' && e.attrs.get('data-key') === key)[0];
  t.el('grid').fire('click', { target: sortBtn('sales') });
  await t.settle();
  // 숫자 작은 것부터, 숫자가 아닌 글은 그 뒤, 빈 칸은 끝
  assert.deepEqual(t.visibleRows(), [1, 0, 5, 2, 3, 4]);
  assert.equal(sortBtn('sales').attrs.get('data-dir'), 'asc');
  assert.equal(sortBtn('sales').attrs.get('aria-label'), 'Sort by Sales: high to low');
  assert.match(text(t.el('tableHead')), /sorted by Sales, low to high/);
  t.el('grid').fire('click', { target: sortBtn('sales') });
  await t.settle();
  assert.deepEqual(t.visibleRows(), [2, 5, 0, 1, 3, 4], '큰 것부터. 글과 빈 칸은 그대로 끝이다');
  // 정렬한 보기에서 Shift 로 고르면 보이는 차례의 범위다
  const rh = (row: number) => findAll(t.tr(row), (e) => e.tag === 'th')[0];
  await t.down(rh(5));
  await t.down(rh(1), { shiftKey: true });
  assert.deepEqual(t.get('sel.rows'), [5, 0, 1]);
  assert.deepEqual(t.get('payloadOf(sel)').view, { sort: { column: 'sales', desc: true } });
  t.el('grid').fire('click', { target: sortBtn('sales') });
  await t.settle();
  assert.deepEqual(t.visibleRows(), [0, 1, 2, 3, 4, 5], '세 번째는 표의 차례로 돌아간다');
  // 거르기: 어느 칸이든 그 글이 든 행만(대소문자 무시)
  await t.press(t.el('bar'), 'Filter rows');
  assert.equal(t.el('filterBar').hidden, false);
  t.byAria(t.el('filterBar'), 'Filter rows').fire('input', { target: { value: 'SOUTH' } });
  await t.settle();
  assert.deepEqual(t.visibleRows(), [1, 3, 5]);
  assert.match(text(t.el('tableHead')), /3 shown by the filter/);
  assert.deepEqual(t.get('payloadOf(sel)').view, { filter: 'SOUTH' });
  t.byAria(t.el('filterBar'), 'Filter rows').fire('input', { target: { value: 'nothing like this' } });
  await t.settle();
  assert.equal(text(t.el('tbody')), 'No rows contain "nothing like this"');
  await t.press(t.el('filterBar'), 'Clear the filter');
  assert.deepEqual(t.visibleRows(), [0, 1, 2, 3, 4, 5]);
  assert.equal(t.ops().length, 0, '정렬과 거르기는 조작을 보내지 않는다');
  // 표마다 보기를 따로 지킨다
  t.el('grid').fire('click', { target: sortBtn('region') });
  await t.press(t.el('list'), 'Survey');
  assert.deepEqual(t.visibleRows(), [0, 1, 2]);
  await t.press(t.el('list'), 'Monthly sales');
  assert.equal(sortBtn('region').attrs.get('data-dir'), 'asc');
});

test('보내는 칸: Enter 로 보내되 한글 조합 중의 Enter 는 보내지 않고, 보낸 뒤 보냄을 적으며, 고르기만 한 것은 다시 알리지 않는다', async () => {
  const t = await setup();
  await t.down(t.td(2, 2));
  const input = t.byAria(t.el('talkBar'), 'What to say about this selection');
  input.fire('input', { target: { value: '이 값이 이상해' } });
  input.fire('keydown', { key: 'Enter', isComposing: true, preventDefault() {} });
  await t.settle();
  assert.equal(t.shares().length, 0, '조합 중의 Enter 는 보내지 않는다');
  input.fire('keydown', { key: 'Enter', isComposing: false, keyCode: 13, preventDefault() {} });
  await t.settle();
  assert.deepEqual(t.shares(), [{ base: t.rev(), role: 'change', said: '이 값이 이상해', payload: { kind: PAYLOAD, table: 'tb1', cells: [{ row: 2, column: 'sales' }], labels: { tb1: 'Monthly sales' } }, records: ['tb1'] }]);
  assert.equal(text(t.el('toast')), 'Sent selection sel1 and your words to the AI');
  assert.match(text(t.el('talkBar')), /sent \(sel1\)/);
  assert.equal(t.byAria(t.el('talkBar'), 'What to say about this selection').value, '', '보낸 말은 지운다');
  await t.press(t.el('talkBar'), 'Send to AI');
  assert.equal(text(t.el('toast')), 'Sent selection sel2 to the AI without words');
  await t.press(t.el('talkBar'), 'Clear selection');
  assert.equal(t.el('talkBar').hidden, true);
});

test('선택 내용의 크기: 셀은 한 번에 1,500 개까지 고르고 알리며, 선택 내용이 60,000 자를 넘으면 가장 긴 목록을 줄인다', async () => {
  // 열 key 가 길면(64자까지 된다) 셀 1,500 개의 선택 내용이 60,000 자를 넘는다
  const cols = Array.from({ length: 30 }, (_, k) => ({ key: `c${k}_${'k'.repeat(56)}`, name: `C${k}`, type: 'number', unit: null }));
  const rows = Array.from({ length: 4000 }, (_, i) => cols.map((_, k) => i + k));
  const t = await setup({ state: { tables: [{ id: 'tb1', name: 'Big', note: '', columns: cols, rows, digest: 'cccc0003', source: null, csv: null }], charts: [] } });
  t.run('pickRange({ v: 0, c: 0 }, { v: 999, c: 29 })');
  await t.settle();
  assert.equal(t.get('sel.cells.length'), 1500);
  assert.equal(text(t.el('toast')), 'Selected the first 1,500 cells. Select rows or columns to select more');
  const p = t.get('payloadOf(sel)');
  assert.ok(JSON.stringify(p).length <= 60000, `${JSON.stringify(p).length}`);
  assert.ok(p.cells.length < 1500 && p.cells.length >= 300, `${p.cells.length}`);
  assert.deepEqual(p.cells[0], { row: 0, column: cols[0].key });
  assert.deepEqual(t.picks().at(-1).payload, p, '코어에 알리는 것도 줄인 것이다');
  // 행 4,000 개는 그대로 들어간다
  t.run(`pickRow(0, 0); pickRow(3999, 3999, { range: true })`);
  await t.settle();
  assert.equal(t.get('payloadOf(sel)').rows.length, 4000);
  // 가상 스크롤: 4,000 행 가운데 보이는 곳 근처만 그린다
  assert.ok(t.visibleRows().length < 60, `${t.visibleRows().length}`);
  const pads = findAll(t.el('tbody'), (e) => e.tag === 'tr' && e.className === 'pad');
  assert.equal(pads.length, 1);
  assert.equal(findAll(pads[0], (e) => e.tag === 'td')[0].style.height, `${(4000 - t.visibleRows().length) * 26}px`);
  t.el('grid').scrollTop = 26 * 2000;
  t.el('grid').fire('scroll', {});
  await t.settle();
  assert.ok(t.visibleRows().includes(2000) && !t.visibleRows().includes(0));
});

test('CSV 저장: CSV 가 없으면 tcCsv 로 만든 바이트(BOM, CRLF)를 addFile 로 올리고 csv.set 을 보낸 뒤 그 파일을 downloadFile 로 둔다. 최신 CSV 가 있으면 그것을 둔다', async () => {
  const t = await setup();
  const bar = t.el('bar');
  assert.match(t.byAria(bar, 'Save CSV').attrs.get('title')!, /makes a CSV file of this table \(UTF-8, opens in spreadsheet programs\) and saves it into this screen's folder/);
  await t.press(bar, 'Save CSV');
  const add = t.calls('addFile');
  assert.equal(add.length, 1);
  assert.equal(add[0].raw.name, 'Monthly sales.csv');
  assert.ok(ArrayBuffer.isView(add[0].raw.data), '바이트를 typed array 로 넘긴다');
  const tb = scene().tables[0];
  const want = tcCsv(tb.columns, tb.rows);
  assert.equal(Buffer.from(add[0].raw.data).toString('utf8'), want);
  assert.ok(Buffer.from(add[0].raw.data).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'UTF-8 BOM');
  assert.match(want, /^﻿Month,Region,Sales\r\n2026-01,North,120\r\n/);
  assert.deepEqual(t.ops().at(-1)!.steps, [{ op: 'csv.set', input: { table: 'tb1', file: 'file-1', digest: 'aaaa0001' } }]);
  assert.deepEqual(t.calls('downloadFile').map((c) => c.params), [{ file: 'file-1', fileName: 'Monthly sales.csv' }]);
  assert.equal(text(t.el('toast')), 'Saved Monthly sales.csv to the work folder: aic-screens/aic.table/p1/Monthly sales.csv');
  // 이제 표와 같은 CSV 가 있으니 다시 누르면 올리지 않고 그 파일을 둔다
  assert.match(t.byAria(bar, 'Save CSV').attrs.get('title')!, /saves the CSV file of this table \(Monthly sales\.csv\)/);
  await t.press(bar, 'Save CSV');
  assert.equal(t.calls('addFile').length, 1);
  assert.deepEqual(t.calls('downloadFile').at(-1)!.params, { file: 'file-1', fileName: 'Monthly sales.csv' });
  // 표가 바뀌면(지문이 다르면) 새로 만든다
  const s = t.state();
  s.tables[0].digest = 'aaaa0009';
  t.setState(s);
  await t.emit({ event: 'change' });
  await t.press(bar, 'Save CSV');
  assert.equal(t.calls('addFile').length, 2);
  assert.deepEqual(t.ops().at(-1)!.steps[0].input, { table: 'tb1', file: 'file-2', digest: 'aaaa0009' });
  // 폴더를 정하는 창을 닫으면(cancelled) 아무 말도 하지 않는다
  const quiet = await setup({ host: { downloadFile: async () => ({ ok: false, cancelled: true }) }, state: { ...scene(), tables: [{ ...scene().tables[0], csv: { file: 'file-7', digest: 'aaaa0001', fileName: 'x.csv' } }] } });
  await quiet.press(quiet.el('bar'), 'Save CSV');
  assert.equal(quiet.el('toast').hidden, true);
  assert.equal(quiet.calls('addFile').length, 0);
  // 파일 이름에 쓰지 못하는 글자는 뺀다
  assert.equal(t.get(`csvName({ id: 'tb9', name: 'a/b:c?' })`), 'a b c.csv');
  assert.equal(t.get(`csvName({ id: 'tb9', name: '' })`), 'tb9.csv');
});

test('CSV 저장: 큰 데이터의 표는 전체 파일을 그대로 두고, 그 파일이 없으면 보이는 행을 저장하며, 보기만 하는 화면은 새 CSV 를 만들지 않는다', async () => {
  const big = () => {
    const s = scene();
    s.tables[0].source = { file: 'file-5', rows: 2340112, shown: 'every 1,000th row', fileName: 'all.csv', bytes: 123456789, missing: false };
    return s;
  };
  const t = await setup({ state: big() });
  // 큰 데이터의 줄: 표 위와 차트 아래
  assert.match(text(t.el('tableHead')), /Showing 6 of 2,340,112 rows: every 1,000th row Whole data: all\.csv \(file-5\)/);
  assert.ok(findAll(t.chartSvg(), (e) => e.tag === 'text').some((e) => text(e) === 'Showing 6 of 2,340,112 rows: every 1,000th row'));
  assert.equal(text(findAll(t.el('list'), (e) => e.className === 'len')[0]), '6 of 2,340,112 rows');
  assert.match(t.byAria(t.el('bar'), 'Save CSV').attrs.get('title')!, /saves the whole data file all\.csv/);
  await t.press(t.el('bar'), 'Save CSV');
  assert.deepEqual(t.calls('downloadFile').map((c) => c.params), [{ file: 'file-5', fileName: 'Monthly sales.csv' }]);
  assert.equal(t.calls('addFile').length, 0);
  // 전체 파일이 이 컴퓨터에 없으면 보이는 행을 저장한다
  const gone = big();
  gone.tables[0].source.missing = true;
  const m = await setup({ state: gone });
  assert.match(text(m.el('tableHead')), /The whole data file is not on this computer/);
  await m.press(m.el('bar'), 'Save CSV');
  assert.equal(m.calls('addFile').length, 1);
  assert.deepEqual(m.calls('downloadFile').map((c) => c.params.file), ['file-1']);
  // 보기만 하는 화면: 있는 파일은 두고, 새로 만들지는 않는다
  const ro = await setup({ editing: 'p2' });
  assert.equal(ro.byAria(ro.el('bar'), 'Save CSV').attrs.has('disabled'), true);
  assert.equal(ro.byAria(ro.el('bar'), 'Save CSV').attrs.get('title'), 'This view cannot make a new CSV file. Ask on the main screen, or ask the AI');
  assert.equal(await ro.run('saveCsv()'), null);
  assert.equal(ro.calls('addFile').length, 0);
  const roBig = await setup({ editing: 'p2', state: big() });
  await roBig.press(roBig.el('bar'), 'Save CSV');
  assert.deepEqual(roBig.calls('downloadFile').map((c) => c.params.file), ['file-5']);
  // downloadFile 을 모르는 호스트에서는 버튼이 없다
  const old = await setup({ caps: { files: { maxBytes: 1, largeBytes: 1, addFile: true } } });
  assert.equal(old.byAria(old.el('bar'), 'Save CSV').hidden, true);
});

test('차트 저장: 열어 둔 차트를 saveOutput 의 보기 { chart } 로, 투명 바탕이면 background: none 으로. 보기를 모르는 호스트에서는 끈다', async () => {
  const t = await setup();
  const bar = t.el('bar');
  await t.press(bar, 'Save chart');
  await t.press(bar, 'Save as SVG');
  t.byAria(bar, 'Transparent background').fire('change', { target: { checked: true } });
  await t.press(bar, 'Save as PNG');
  assert.deepEqual(t.calls('saveOutput').map((c) => c.params), [
    { base: t.rev(), format: 'svg', view: { chart: 'ch1' } },
    { base: t.rev(), format: 'png', view: { chart: 'ch1', background: 'none' } },
  ]);
  assert.equal(text(t.el('toast')), 'Saved chart.png to the work folder: aic-screens/aic.table/p1/chart.png');
  const old = await setup({ caps: { outputView: false } });
  assert.equal(findAll(old.el('bar'), (e) => e.tag === 'button' && text(e) === 'Save as SVG')[0].attrs.has('disabled'), true);
  assert.equal(text(findAll(old.el('bar'), (e) => e.className === 'reason')[0]), 'Saving charts is not available on this screen');
  const svgOnly = await setup({ caps: { output: ['svg'] } });
  assert.equal(findAll(svgOnly.el('bar'), (e) => e.tag === 'button' && text(e) === 'Save as PNG')[0].attrs.has('disabled'), true);
  assert.equal(findAll(svgOnly.el('bar'), (e) => e.tag === 'button' && text(e) === 'Save as SVG')[0].attrs.has('disabled'), false);
});

test('다시 읽기: 끄는 동안 온 바뀜은 놓은 뒤 읽고, 지워진 행은 고른 것에서 빠지며, 열어 둔 표와 정렬은 지킨다', async () => {
  const t = await setup();
  await t.press(t.el('list'), 'Sales by Region');
  await t.down(t.td(1, 2));
  await t.down(t.td(5, 2), { ctrlKey: true });
  const reads = () => t.calls('readConcept').length;
  t.el('grid').fire('pointerdown', { target: t.td(0, 0), button: 0, clientX: 1, clientY: 1, ctrlKey: false });
  const n0 = reads();
  const s = t.state();
  s.tables[0].rows = s.tables[0].rows.slice(0, 4);
  t.setState(s);
  await t.emit({ event: 'change' });
  assert.equal(reads(), n0, '끄는 동안에는 읽지 않는다');
  t.fireWin('pointerup', { target: t.td(0, 0) });
  await t.settle();
  assert.equal(reads(), n0 + 1, '놓은 뒤 한 번 읽는다');
  assert.deepEqual(t.get('sel.cells'), [{ row: 0, column: 'month' }]);
  // 고른 셀이 지워지면 빼고 알린다
  await t.down(t.td(1, 2));
  await t.down(t.td(3, 2), { ctrlKey: true });
  const s2 = t.state();
  s2.tables[0].rows = s2.tables[0].rows.slice(0, 2);
  t.setState(s2);
  await t.emit({ event: 'change' });
  assert.deepEqual(t.get('sel.cells'), [{ row: 1, column: 'sales' }]);
  assert.equal(text(t.el('toast')), 'Deleted items were taken out of your selection');
  assert.deepEqual([t.get('curTable'), t.get('curChart')], ['tb1', 'ch2']);
  // 쓰던 글은 다시 그려도 남는다
  t.byAria(t.el('talkBar'), 'What to say about this selection').fire('input', { target: { value: '반쯤 쓴 말' } });
  await t.emit({ event: 'change' });
  assert.equal(t.byAria(t.el('talkBar'), 'What to say about this selection').value, '반쯤 쓴 말');
  // 차트가 지워지면 그 표의 다른 차트를 연다
  const s3 = t.state();
  s3.charts = s3.charts.filter((c: Json) => c.id !== 'ch2');
  t.setState(s3);
  await t.emit({ event: 'change' });
  assert.equal(t.get('curChart'), 'ch1');
});

test('보기만 하는 화면과 되돌리기 키: 고르기, 정렬, 저장은 되고 보내는 칸은 없으며, Ctrl+Z 와 Ctrl+Y 는 고칠 수 있는 화면에서만 호스트에 넘긴다', async () => {
  const ro = await setup({ editing: 'p2' });
  assert.equal(findAll(ro.el('bar'), (e) => e.className === 'cap' && text(e) === 'View only')[0].hidden, false);
  await ro.down(ro.td(0, 2));
  assert.equal(ro.get('sel.cells.length'), 1);
  assert.equal(ro.el('talkBar').hidden, true, '보기만 하는 화면은 보내지 않는다');
  ro.key({ key: 'z', ctrlKey: true });
  await ro.settle();
  assert.equal(ro.calls('undo').length, 0);
  const t = await setup();
  t.key({ key: 'z', ctrlKey: true });
  t.key({ key: 'Z', ctrlKey: true, shiftKey: true });
  t.key({ key: 'y', metaKey: true });
  t.key({ key: 'z', ctrlKey: true, isComposing: true });
  t.key({ key: 'z', ctrlKey: true, target: new FakeEl('input') });
  t.key({ key: 'c', ctrlKey: true });
  await t.settle();
  assert.deepEqual(t.calls().filter((c) => c.method === 'undo' || c.method === 'redo').map((c) => c.method), ['undo', 'redo', 'redo']);
  // 옛 호스트(setPick 을 모름): 알리지 않고, 고른 뒤 보내야 한다고 적는다
  const old = await setup({ caps: { conceptPick: false } });
  await old.down(old.td(0, 0));
  assert.equal(old.picks().length, 0);
  await old.press(old.el('bar'), 'How to use');
  assert.match(text(old.el('help')), /Selecting alone does not tell the AI\. Select, then press \[Send to AI\]\./);
});

test('화면의 언어: 호스트가 language 로 ko 를 주면 처음 그린 글부터 한국어이고, AI 에게 보내는 선택 내용과 차트 그림의 글은 그대로다', async () => {
  const t = await setup({ caps: { language: 'ko' } });
  assert.equal(t.get('lang'), 'ko');
  assert.equal(t.documentElement.lang, 'ko');
  const icons = findAll(t.el('bar'), (e) => e.tag === 'button' && e.className.includes('icon'));
  assert.deepEqual(icons.map((b) => b.attrs.get('aria-label')), ['표와 차트 목록', '보는 방법', '행 거르기', 'CSV 저장', '차트 저장', '쓰는 법']);
  assert.equal(t.el('talkBar').attrs.get('aria-label'), '고른 것을 AI 에게 보내기');
  assert.equal(text(findAll(t.el('list'), (e) => e.tag === 'h2')[0]), '표 2개');
  assert.match(text(t.el('tableHead')), /6행메모: Made up for the test/);
  await t.down(t.td(0, 2));
  assert.match(text(t.el('talkBar')), /^고른 것: Monthly sales, 0행, Sales: 120/);
  assert.deepEqual(t.get('payloadOf(sel)'), { kind: PAYLOAD, table: 'tb1', cells: [{ row: 0, column: 'sales' }], labels: { tb1: 'Monthly sales' } });
  assert.equal(t.chartSvg().attrs.get('aria-label'), 'Sales by Month and Region (ch1), 선 차트');
  assert.deepEqual(t.get('[...langMissing]'), [], '사전에 없는 글이 없다');
  for (const caps of [{}, { language: 'en' }, { language: 'fr' }, { language: 'KO' }]) {
    const e = await setup({ caps });
    assert.equal(e.get('lang'), 'en', JSON.stringify(caps));
    assert.ok(e.byAria(e.el('bar'), 'Table and chart list'));
  }
});

test('화면 파일: 바깥 파일, innerHTML, fetch, 저장소, 알림 창, 내려받기 링크를 쓰지 않고, 부르는 method 는 화면 계약의 것뿐이며, 화면 문구에 줄표와 가운뎃점이 없다', () => {
  assert.doesNotMatch(html, /\.(innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(html, /<script\s+src|<link\s|@import|url\(\s*['"]?(?!data:|#)[a-z]+:/i);
  assert.doesNotMatch(html, /fetch\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|document\.cookie|blob:|createObjectURL|\balert\(|\bconfirm\(|\bprompt\(|window\.open|\bdownload=|eval\(|new Function/);
  assert.doesNotMatch(html, /[—·]/);
  const methods = new Set([...SCRIPT.matchAll(/call\('(\w+)'/g)].map((m) => m[1]));
  assert.deepEqual([...methods].sort(), ['addFile', 'applyOperation', 'capabilities', 'downloadFile', 'readConcept', 'saveOutput', 'setPick', 'shareSelection']);
  // 사람이 보내는 조작은 csv.set 하나다
  assert.deepEqual([...new Set([...SCRIPT.matchAll(/op: '([\w.]+)'/g)].map((m) => m[1]))], ['csv.set']);
  assert.match(SCRIPT, /call\(redo \? 'redo' : 'undo'\)/);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>Table &amp; Chart<\/title>/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
});

// ---- 실제 논리 ----

test('실제 논리: 논리가 준 JSON 으로 그리고 차트가 논리의 그림과 같으며, 화면의 선택 내용을 논리가 읽고, CSV 저장의 addFile 과 csv.set 이 받아진다', async () => {
  const core = await import('../../core/src/index.ts');
  const { WorkFiles } = await import('../../core/src/files/files.ts');
  const { runner, world, ok } = await import('../../../tests/conformance/helpers.ts');
  const { tablePlugin } = await import('./load.ts');
  const w = await world('sqlite::memory:', [tablePlugin]);
  ok(await w.apply(w.ai, w.first, [
    { op: 'table.csv', as: '$t', input: { name: 'Shop sales', csv: 'Shop,Units,Price\n"Kim, & Co",12,3.5\nLee,8,4\nPark,15,2.75\n' } },
    { op: 'chart.add', input: { table: '$t', kind: 'bar', x: 'shop', y: ['units', 'price'], title: 'Units and price' } },
  ]));
  const files = new WorkFiles(w.engine, w.reads);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-table-screen-'));
  const t = await setup({
    host: {
      readConcept: async () => { const read = await w.reads.readConcept(w.human, null, null, { forScreen: true }); return { ok: true, ...read, renderToken: `r-${read.base}` }; },
      applyOperation: async (req) => w.engine.apply(w.human, { requestId: `ui-${Math.random()}`, ...req }),
      // 화면이 넘긴 바이트를 코어의 작업 파일로 올린다(호스트가 하는 일)
      addFile: async (p) => {
        const f = path.join(tmp, `up-${Math.random()}.bin`);
        fs.writeFileSync(f, Buffer.from(p.data));
        const r = await files.add({ documentId: w.documentId, participant: w.human.participant, tool: { name: 'test' } }, f, p.name);
        return { ok: true, file: r.file };
      },
      downloadFile: async (p) => {
        const got = await files.download(w.human, p.file, null, p.fileName);
        return { ok: true, fileName: got.fileName, bytes: got.bytes, mediaType: got.row.mediaType, savedTo: 'download', body: Buffer.from(got.body as Buffer).toString('utf8') };
      },
    },
  });
  try {
    const body = t.get('data');
    assert.equal(body.tables.length, 1, `표가 그려졌다: ${text(t.el('error'))}`);
    const tb = body.tables[0];
    assert.deepEqual(tb.rows, [['Kim, & Co', 12, 3.5], ['Lee', 8, 4], ['Park', 15, 2.75]]);
    // 화면의 차트와 논리가 저장하는 SVG 가 같은 계산이다
    // AI 의 변경은 아직 공통에 들지 않았으므로 AI 가 보는 상태로 그린다(화면은 withOthers 로 같은 것을 그린다)
    const snap = await w.tx(async (x) => core.pluginSnapshot(await w.engine.history.view(x, w.ai.participant)));
    const out = runner.call(tablePlugin, 'renderOutput' as 'describe', [snap, { format: 'svg', view: { chart: body.charts[0].id } }] as never) as Json;
    assert.equal(tcSvgText(tcChartScene(body.charts[0], tb, tb.rows, {}).svg), out.content);
    assert.equal(t.marks().length, out.basis.marks);
    // 화면의 선택 내용을 실제 논리가 읽는다
    await t.clickChart(t.marks().find((m) => m.attrs.get('data-row') === '2')!);
    const d = runner.call(tablePlugin, 'describeSelection' as 'describe', [snap, { selection: t.get('payloadOf(sel)'), redrawn: null }] as never) as Json;
    assert.match(d.text, /- bar of series "Units": x "Park", y 15 \(row 2\)/);
    // CSV 저장: 작업의 파일과 csv.set, 그리고 내려받은 바이트가 표와 같은 CSV 다
    await t.press(t.el('bar'), 'Save CSV');
    const after = t.get('data').tables[0];
    assert.ok(after.csv && /^file-\d+$/.test(after.csv.file), `csv.set 이 받아졌다: ${text(t.el('toast'))}`);
    assert.equal(after.csv.digest, after.digest, 'CSV 가 지금 표와 같다');
    assert.equal(after.csv.fileName, 'Shop sales.csv');
    // 사람의 조작(csv.set)은 AI 가 다음에 합칠 때까지 사람의 상태에 있다
    assert.match((await w.reads.readConcept(w.human, null)).text, /CSV file saved by the person: file-\d+ "Shop sales\.csv", up to date with the table\./);
    const rows = await w.tx((x) => x.workFiles());
    assert.match(rows.find((r: Json) => r.id === after.csv.file)?.mediaType ?? '', /^text\/csv/);
    assert.equal(text(t.el('toast')), 'Downloaded Shop sales.csv');
    const saved = await files.download(w.human, after.csv.file, null, null);
    assert.equal(Buffer.from(saved.body as Buffer).toString('utf8'), '﻿Shop,Units,Price\r\n"Kim, & Co",12,3.5\r\nLee,8,4\r\nPark,15,2.75\r\n');
  } finally {
    await w.storage.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
