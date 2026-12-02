// 애니메이션 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(SVG 그림의 screen.test.ts 와 같은 방식).
// 개념 읽기와 조작은 코어의 실제 Reads 와 Engine 이 답한다. 선택 보내기와 저장은 호스트 계약(plugin-guide 4.4절)대로 가짜 호스트가 받는다.
// 그린 요소의 판정(isPointInFill)과 실제로 누르고 끄는 것은 브라우저에서만 되므로 check/core.check.mjs 가 실제 브라우저로 본다.
// 여기서는 화면이 보내는 조작과 선택 내용의 모양, 재생 위치의 계산, 그 순간의 그림이 논리의 계산과 같은지, 다시 읽은 뒤의 상태를 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { pluginSnapshot } from '../../core/src/index.ts';
import type { ScreenData } from './logic.ts';
import { animationPlugin } from './load.ts';
import { buildModel, frameAt } from './model.ts';

const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
const SCRIPT = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

class FakeNode {}
class FakeEl extends FakeNode {
  children: unknown[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  handlers = new Map<string, (e: unknown) => unknown>();
  hidden = false;
  private ownText = '';
  // 실제 DOM 처럼 textContent 를 정하면 자식이 사라진다
  get textContent(): string { return this.children.length ? this.children.map(text).join('') : this.ownText; }
  set textContent(v: string) { this.children = []; this.ownText = String(v); }
  value = '';
  checked = false;
  className = '';
  clientWidth = 800;
  clientHeight = 500;
  removed = false;
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  constructor(public tag: string, public localName = tag) { super(); }
  get attributes() { return [...this.attrs.keys()].map((name) => ({ name })); }
  append(...c: unknown[]) { this.children.push(...c); }
  replaceChildren(...c: unknown[]) { this.children = c; }
  setAttribute(k: string, v: string) { this.attrs.set(k, String(v)); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string) { this.attrs.delete(k); }
  addEventListener(type: string, fn: (e: unknown) => unknown) { this.handlers.set(type, fn); }
  querySelector() { return null; }
  querySelectorAll(_sel?: string): FakeEl[] { return []; }
  remove() { this.removed = true; }
  focus() {}
  setPointerCapture() {}
  releasePointerCapture() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const text = (n: unknown): string => (typeof n === 'string' ? n : n instanceof FakeEl ? n.textContent : '');
function findAll(n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) findAll(c, pred, out);
  return out;
}

interface Opts { caps?: Record<string, unknown>; start?: 'bounce' | null }

async function setup(opts: Opts = {}) {
  const w = await world('sqlite::memory:', [animationPlugin]);
  const start = opts.start === undefined ? 'bounce' : opts.start;
  if (start) ok(await w.apply(w.human, w.first, [{ op: 'canvas.start', input: { sample: start, reason: '시험' } }]));
  const calls: Array<{ method: string; params: any }> = [];
  const posted: Array<Record<string, any>> = [];
  const tokens = new Map<string, string>();
  let listener: ((e: unknown) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const parent: Record<string, unknown> = {};
  let selSeq = 0;
  // 넣은 그림의 요소. 화면이 재생 위치에 맞춰 속성을 고쳐 적는 것을 본다
  let drawn = new Map<string, FakeEl>();
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => {
      const read = await w.reads.readConcept(w.human, null, null, { forScreen: true });
      const token = `t${tokens.size + 1}`;
      tokens.set(token, read.base);
      return { ok: true, ...read, renderToken: token };
    },
    capabilities: async () => ({ edit: true, selection: true, conceptSelection: true, conceptPick: true, output: ['html', 'svg', 'png'], ...(opts.caps ?? {}) }),
    applyOperation: async (req) => w.engine.apply(w.human, { requestId: `ui-${Math.random()}`, ...req }),
    shareSelection: async () => ({ ok: true, selection: `sel${(selSeq += 1)}` }),
    setPick: async () => ({ ok: true }),
    saveOutput: async (p) => ({ ok: true, output: 'o1', artifact: 'a1', fileName: p.format === 'png' ? 'bounce-512x384.png' : `bounce.${p.format}`, ...(p.format === 'png' ? { width: 512, height: 384 } : {}) }),
  };
  parent.postMessage = (msg: Record<string, any>) => {
    if (typeof msg.method !== 'string') { posted.push(clone(msg)); return; }
    calls.push({ method: msg.method, params: clone(msg.params) });
    const id = msg.id;
    last = answers[msg.method](msg.params).then(
      (result) => listener!({ source: parent, data: { aic: 1, id, result } }),
      (err: Error) => listener!({ source: parent, data: { aic: 1, id, error: err.message } }),
    );
  };
  const els = new Map<string, FakeEl>();
  class DOMParser {
    parseFromString(t: string) {
      const root = new FakeEl('svg');
      Object.defineProperty(root, 'nodeName', { value: 'svg' });
      const all: FakeEl[] = [];
      for (const m of t.matchAll(/<(\w+) id="([^"]+)"([^>]*?)\/?>/g)) {
        const e = new FakeEl(m[1]);
        e.setAttribute('id', m[2]);
        for (const a of m[3].matchAll(/([\w-]+)="([^"]*)"/g)) e.setAttribute(a[1], a[2]);
        all.push(e);
      }
      drawn = new Map(all.map((e) => [e.getAttribute('id')!, e]));
      root.querySelectorAll = () => all;
      return { documentElement: root, getElementsByTagName: () => [] };
    }
  }
  const env = vm.createContext({
    parent,
    Node: FakeNode,
    DOMParser,
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    document: {
      getElementById: (id: string) => {
        if (!els.has(id)) els.set(id, new FakeEl('div'));
        return els.get(id);
      },
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
      importNode: (n: unknown) => n,
      querySelector: () => null,
    },
    window: { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listener = fn; } },
  });
  vm.runInContext(SCRIPT, env);
  const run = (code: string) => vm.runInContext(code, env);
  const get = (code: string) => clone(vm.runInContext(code, env));
  const settle = async () => {
    for (let i = 0; i < 30; i += 1) {
      await last;
      await new Promise((r) => setImmediate(r));
    }
  };
  const el = (id: string) => els.get(id)!;
  const press = async (root: FakeEl, label: string) => {
    const hit = findAll(root, (e) => e.tag === 'button' && (text(e) === label || e.attrs.get('aria-label') === label));
    assert.ok(hit.length > 0, `${label} 버튼을 찾지 못함`);
    assert.ok(!hit[0].attrs.has('disabled'), `${label} 버튼이 꺼져 있다`);
    void hit[0].handlers.get('click')!({});
    await settle();
  };
  const type = (root: FakeEl, aria: string, value: string) => {
    const hit = findAll(root, (e) => e.attrs.get('aria-label') === aria);
    assert.ok(hit.length > 0, `${aria} 칸을 찾지 못함`);
    hit[0].handlers.get('input')!({ target: { value } });
  };
  const byAria = (root: FakeEl, aria: string) => findAll(root, (e) => e.attrs.get('aria-label') === aria)[0];
  const ops = () => calls.filter((c) => c.method === 'applyOperation');
  const lastOp = () => ops().at(-1)!.params.steps;
  const picks = () => calls.filter((c) => c.method === 'setPick').map((c) => c.params);
  const lastShare = () => calls.filter((c) => c.method === 'shareSelection').at(-1)!.params;
  const data = () => get('data') as ScreenData;
  /** 화면이 그리는 상태(사람의 아직 공통에 들지 않은 변경까지 얹은 것)의 스냅숏. 코어가 선택을 설명할 때 쓰는 상태와 같다. */
  const snap = () => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.human.participant)));
  /** 실제 논리에 선택 내용을 주어 AI 가 읽을 글을 받는다. */
  const describe = async (selection: unknown) => runner.call(animationPlugin, 'describeSelection' as 'describe', [await snap(), { selection, redrawn: null, current: await w.latest() }] as never) as unknown as { text: string; targets: string[]; gone: string[] };
  const emit = async (d: Record<string, unknown>) => {
    listener!({ source: parent, data: { aic: 1, ...d } });
    await settle();
  };
  await settle();
  return { w, calls, posted, tokens, run, get, settle, el, press, type, byAria, ops, lastOp, picks, lastShare, data, snap, describe, emit, drawn: () => drawn };
}

const close = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} 와 ${b} 가 다르다`);

test('시작 화면: 그림이 없으면 샘플과 빈 그림을 보이고, 고르면 사람이 고른 것을 이유로 적어 canvas.start 를 보낸다', async () => {
  const t = await setup({ start: null });
  const start = t.el('startView');
  assert.equal(start.hidden, false);
  assert.equal(t.el('main').hidden, true);
  assert.match(text(start), /튀는 공160×120, 1\.2s, 5 parts, 16 keyframes[\s\S]*Empty picture/);
  await t.press(findAll(start, (e) => e.className === 'card' && text(e).startsWith('튀는 공'))[0], 'Start with this sample');
  assert.deepEqual(t.lastOp(), [{ op: 'canvas.start', input: { sample: 'bounce', reason: 'The person picked sample bounce (튀는 공) on the screen' } }]);
  assert.equal(t.el('main').hidden, false);
  assert.equal(t.el('startView').hidden, true);
  const rendered = t.posted.filter((m) => m.event === 'rendered').at(-1)!;
  assert.equal(t.tokens.get(rendered.token), await t.w.latest(), '다 그린 뒤 지금 revision 의 토큰을 알린다');
  assert.deepEqual(t.posted[0], { aic: 1, event: 'ready', rendered: true });

  const b = await setup({ start: null });
  const blank = findAll(b.el('startView'), (e) => e.className === 'card' && text(e).startsWith('Empty picture'))[0];
  b.type(blank, 'Length (s)', '0');
  await b.press(blank, 'Start with an empty picture');
  assert.equal(b.ops().length, 0, '틀린 길이는 보내지 않는다');
  b.type(blank, 'Width', '48');
  b.type(blank, 'Height', '32');
  b.type(blank, 'Length (s)', '1.5');
  await b.press(blank, 'Start with an empty picture');
  assert.deepEqual(b.lastOp(), [{ op: 'canvas.start', input: { width: 48, height: 32, duration: 1.5, reason: 'The person picked an empty picture 48×32, 1.5s on the screen' } }]);
  assert.equal(b.data().canvas!.duration, 1.5);
});

test('간단한 화면: 위쪽 줄은 아이콘이고 오른쪽 칸은 숨긴 채, 시간 줄은 보인 채 시작한다', async () => {
  const t = await setup();
  const bar = t.el('bar');
  const icons = findAll(bar, (e) => e.tag === 'button' && e.className.includes('icon'));
  assert.ok(icons.length >= 9);
  for (const b of icons) assert.ok(b.attrs.get('aria-label') && b.attrs.get('title'), '아이콘 버튼에는 aria-label 과 title 이 있다');
  assert.deepEqual(icons.map((b) => b.attrs.get('aria-label')), ['Select', 'Point', 'Move parts', 'Pan', 'Zoom out', 'Zoom in', 'Fit to screen', 'Save', 'How to use', 'Show timeline rows', 'Selection and lists']);
  assert.equal(t.el('side').hidden, true, '오른쪽 칸은 숨긴 채 시작한다');
  assert.equal(t.el('stageNote').hidden, true, '쓰는 법은 켰을 때만 보인다');
  assert.equal(t.el('talkBar').hidden, true, '보내는 칸은 고른 것이 있을 때만 뜬다');
  assert.equal(t.el('tlBody').hidden, false, '재생 위치와 키프레임은 한눈에 보여야 해서 시간 줄은 보인 채 시작한다');
  // 한눈에 보여야 하는 것: 그림의 크기와 길이, 재생 위치
  assert.match(text(bar), /160×120, 1\.2s/);
  assert.equal(text(t.byAria(t.el('tbar'), 'Play position and length')), '0.00 / 1.20s');
  assert.match(text(t.el('tbar')), /Loop/);
  await t.press(bar, 'How to use');
  assert.equal(t.el('stageNote').hidden, false);
  assert.match(text(t.el('stageNote')), /Select: Click a part to select it[\s\S]*Timeline: click the ruler to select that moment, or drag to select a time range[\s\S]*Selecting is enough: when you talk in the chat, the AI reads what you selected/);
  await t.press(bar, 'Selection and lists');
  assert.equal(t.el('side').hidden, false);
  assert.match(text(t.el('side')), /Nothing selected\. You are looking at 0s\.[\s\S]*5 parts[\s\S]*공 빛pt5[\s\S]*공pt3◆7[\s\S]*4 marks[\s\S]*가장 높은 곳mk3 0\.6s/);
  await t.press(bar, 'Show timeline rows');
  assert.equal(t.el('tlBody').hidden, true);
});

test('시간 줄: 키프레임이 있는 부품이 위에 그려진 것부터 한 줄씩 나오고, 펼치면 속성마다 한 줄이다', async () => {
  const t = await setup();
  const rows = () => findAll(t.el('tlRows'), (e) => e.attrs.get('role') === 'row').map((r) => `${r.attrs.get('data-part')}${r.attrs.get('data-prop') ? `.${r.attrs.get('data-prop')}` : ''}:${findAll(r, (e) => e.className.startsWith('kdot')).length}`);
  // 공 몸통(색 3), 공(옮김 3과 크기 4 가운데 0초와 1.2초가 겹쳐 시각이 다섯), 그림자(크기와 불투명도가 같은 시각 셋)
  assert.deepEqual(rows(), ['pt3:5', 'pt4:3', 'pt2:3'], '묶음 다음에 안의 부품이 나온다');
  const dot = findAll(t.el('tlRows'), (e) => e.attrs.get('data-keys') === 'kf1 kf4')[0];
  assert.ok(dot, '같은 시각의 키프레임은 부품 줄에서 점 하나로 모인다');
  assert.equal(dot.style.left, '0%');
  assert.match(dot.attrs.get('title')!, /kf1: position \(0, 0\), 0s, slow stop\nkf4: size x 1\.2 y 0\.8, 0s, slow stop/);
  assert.equal(findAll(t.el('tlRows'), (e) => e.attrs.get('data-keys') === 'kf2')[0].style.left, '50%');
  findAll(t.el('tlRows'), (e) => e.attrs.get('aria-label') === 'Expand property rows of 공')[0].handlers.get('click')!({});
  assert.deepEqual(rows(), ['pt3:5', 'pt3.move:3', 'pt3.scale:4', 'pt4:3', 'pt2:3']);
  // 눈금과 이름표
  const ruler = t.el('tlRuler');
  assert.deepEqual(findAll(ruler, (e) => e.className === 'tick').map((e) => text(e)), ['0', '0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0.8', '0.9', '1', '1.1', '1.2']);
  assert.deepEqual(findAll(ruler, (e) => e.className.startsWith('mk')).map((e) => `${text(e)}@${e.style.left}`), ['바닥에 닿음@0%', '올라감@0%', '가장 높은 곳@50%', '내려옴@50%'], '한 순간과 구간은 다른 줄에 놓인다');
  // 시간 줄의 가로 위치를 시각으로: 0.05초에 맞추고, 끝에는 닿으며, Alt 면 천분의 일 초까지다
  const rect = '{ left: 100, width: 600 }';
  assert.equal(t.get(`timeFromX(100 + 600 * 0.26 / 1.2, ${rect}, false)`), 0.25);
  assert.equal(t.get(`timeFromX(100 + 600 * 0.2612 / 1.2, ${rect}, true)`), 0.261);
  assert.equal(t.get(`timeFromX(699, ${rect}, false)`), 1.2);
  assert.equal(t.get(`timeFromX(-50, ${rect}, false)`), 0);
  assert.equal(t.get(`timeFromX(300, { left: 0, width: 0 }, false)`), null);
});

test('재생 위치: 그 순간의 그림은 논리의 계산과 같고, 요소의 속성을 그 값으로 고쳐 적는다', async () => {
  const t = await setup();
  const m = buildModel(await t.snap());
  for (const at of [0, 0.07, 0.3, 0.6, 0.95, 1.2]) {
    t.run(`setNow(${at})`);
    const frame = frameAt(m, at);
    for (const id of ['pt2', 'pt3', 'pt4', 'pt5']) {
      const want = frame.get(id)!;
      const st = t.get(`stateOf('${id}', now)`);
      assert.deepEqual(st, clone(want.st), `${id} 의 ${at}초 상태`);
      const world = t.get(`worldAt('${id}', now)`) as number[];
      world.forEach((v, i) => close(v, want.world[i], 1e-9));
      const box = t.get(`boxAt('${id}', now)`) as { x: number; y: number; w: number; h: number };
      close(box.x, want.box!.x, 0.05);
      close(box.y, want.box!.y, 0.05);
      close(box.w, want.box!.w, 0.1);
      close(box.h, want.box!.h, 0.1);
    }
  }
  t.run('setNow(0.6)');
  const drawn = t.drawn();
  assert.equal(drawn.get('pt3')!.attrs.get('transform'), 'matrix(1 0 0 1 0 -60)', '공 묶음은 0.6초에 60 올라가 있다');
  assert.equal(drawn.get('pt4')!.attrs.get('fill'), '#ff7043');
  assert.equal(drawn.get('pt2')!.attrs.get('opacity'), '0.15');
  assert.equal(drawn.get('pt2')!.attrs.get('transform'), 'matrix(0.55 0 0 0.55 36 45.9)');
  assert.equal(drawn.get('pt5')!.attrs.get('transform'), undefined, '키프레임이 없는 부품의 요소는 건드리지 않는다');
  assert.equal(text(t.byAria(t.el('tbar'), 'Play position and length')), '0.60 / 1.20s');
  assert.equal(t.el('tlBody').style['--p'], '0.5');
  // 재생: 흐른 시간만큼 가고, 끝에 닿으면 처음으로 되풀이한다
  t.run('setNow(1.1); setPlaying(true); advance(0.25)');
  close(t.get('now') as number, 0.15, 1e-9);
  assert.equal(t.get('playing'), true);
  t.run('togglePlay()');
  assert.equal(t.get('playing'), false);
  assert.deepEqual(t.get('sel.time'), { from: 0.15, to: 0.15 }, '멈춘 순간은 고른 순간이 된다');
  // 움직임이 지나는 곳: 공의 기준점 (80, 100) 이 60 올라갔다 내려온다
  const path = t.get(`motionPath('pt3')`) as number[][];
  assert.equal(path.length, 49);
  assert.deepEqual([path[0], path[24], path[48]], [[80, 100], [80, 40], [80, 100]]);
  assert.deepEqual(t.get(`motionPath('pt1')`), [], '움직이지 않는 부품에는 그리지 않는다');
  assert.equal((t.get(`motionPath('pt5')`) as number[][]).length, 49, '감싼 묶음이 움직이면 안의 부품도 움직인다');
});

test('보내는 칸: 고르면 바로 뜨고, 한글 조합 중의 Enter 는 보내지 않으며, 그림을 끄는 동안 숨는다', async () => {
  const t = await setup();
  assert.equal(t.el('talkBar').hidden, true);
  t.run(`pickPart('pt3')`);
  assert.equal(t.el('talkBar').hidden, false, '부품을 고른 바로 그때 보내는 칸이 뜬다');
  t.type(t.el('talkBar'), 'What to say about this selection', '더 높이');
  const box = t.byAria(t.el('talkBar'), 'What to say about this selection');
  const key = (e: Record<string, unknown>) => box.handlers.get('keydown')!({ key: 'Enter', preventDefault() {}, ...e });
  key({ isComposing: true, keyCode: 229 });
  await t.settle();
  assert.equal(t.calls.filter((c) => c.method === 'shareSelection').length, 0, '조합을 끝내는 Enter 는 보내지 않는다');
  key({ isComposing: false, keyCode: 13 });
  await t.settle();
  assert.equal(t.lastShare().said, '더 높이');
  assert.deepEqual(t.lastShare().records, ['pt3']);
  // 그림에서 끄는 동안에는 칸이 그림을 가리지 않게 숨고, 놓으면 다시 뜬다
  t.run(`startDrag({ clientX: 10, clientY: 10, button: 1 }); moveDrag({ clientX: 60, clientY: 10 })`);
  assert.equal(t.el('talkBar').hidden, true);
  t.run(`endDrag({})`);
  assert.equal(t.el('talkBar').hidden, false);
  // 고른 것이 없어지면 사라진다
  t.run('clearSel()');
  assert.equal(t.el('talkBar').hidden, true);
});

test('한 번만 재생하는 그림은 끝에서 멈추고 그 순간을 고른다', async () => {
  const t = await setup();
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'canvas.set', input: { loop: false } }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  t.run('setNow(1.1); setPlaying(true); advance(0.5)');
  assert.equal(t.get('now'), 1.2);
  assert.equal(t.get('playing'), false);
  assert.deepEqual(t.get('sel.time'), { from: 1.2, to: 1.2 });
  assert.match(text(t.el('tbar')), /Once/);
});

test('고르기: 대상, 속성, 순간, 구간, 키프레임, 위치를 겹쳐 고르고, AI 가 같은 것을 읽는다', async () => {
  const t = await setup();
  const rev = await t.w.latest();
  // 부품을 고르고 눈금 줄에서 구간을 고르면 "이 부품의 이 구간" 이 된다
  t.run(`pickPart('pt3')`);
  t.run(`pickTime(0.9, 0.3)`);
  assert.deepEqual(t.get('payloadOf(sel)'), {
    format: 'aic.animation/selection-1', rev, at: 0, playing: false,
    targets: [{ part: 'pt3' }], time: { from: 0.3, to: 0.9 }, seen: ['kf2'],
    labels: { pt3: '공 group', kf2: 'pt3 position 0.6s' },
  });
  assert.equal(text(t.el('talkBar')).startsWith('Selected: 공 (pt3), 0.3s~0.9s'), true);
  assert.equal(t.el('talkBar').hidden, false);
  // 바꿀 곳인지 참고할 곳인지는 말로 정한다. 보내는 칸에 역할 메뉴가 없다(rawdev 2026-11-25)
  assert.equal(findAll(t.el('talkBar'), (e) => e.tag === 'select').length, 0, '보내는 칸에 역할 메뉴가 없다');
  // 속성 줄을 고르면 그 속성만이다. 고른 시간은 그대로다
  t.run(`pickProp('pt3', 'move')`);
  assert.deepEqual(t.get('payloadOf(sel).targets'), [{ part: 'pt3', props: ['move'] }]);
  assert.deepEqual(t.get('payloadOf(sel).seen'), ['kf2']);
  assert.ok(t.get(`expanded.has('pt3')`), '속성을 고르면 그 부품의 속성 줄이 펼쳐진다');
  t.type(t.el('talkBar'), 'What to say about this selection', '더 높이 튀게');
  await t.press(t.el('talkBar'), 'Send to AI');
  const shared = t.lastShare();
  assert.equal(shared.base, rev);
  assert.equal(shared.role, 'change');
  assert.equal(shared.said, '더 높이 튀게');
  assert.deepEqual(shared.records, ['pt3', 'kf2']);
  assert.match(text(t.el('talkBar')), /sent \(sel1\)/);
  // 사람이 고른 것을 AI 가 같은 것으로 읽는다(실제 논리의 describeSelection)
  const read = await t.describe(shared.payload);
  assert.match(read.text, /Selected time: from 0\.3s to 0\.9s/);
  assert.match(read.text, /- \(pt3\) "공" group\. Selected properties: [^\n]*move[^\n]*\n {2}- [^\n]*move[^\n]*: \(0, -41\.\d+\) at 0\.3s, \(0, -41\.\d+\) at 0\.9s\. Keyframes in the range: \(kf2\) 0\.6s \(0, -60\) \[ease-in\]/);
  assert.deepEqual(read.targets, ['pt3', 'kf2']);

  // Shift 로 속성을 더하고, 다른 부품의 속성도 더한다
  t.run(`pickProp('pt3', 'scale', true); pickProp('pt2', 'opacity', true)`);
  assert.deepEqual(t.get('payloadOf(sel).targets'), [{ part: 'pt3', props: ['move', 'scale'] }, { part: 'pt2', props: ['opacity'] }]);
  t.run(`pickProp('pt3', 'move', true); pickProp('pt3', 'scale', true)`);
  assert.deepEqual(t.get('payloadOf(sel).targets'), [{ part: 'pt2', props: ['opacity'] }], '속성을 모두 빼면 그 부품도 빠진다');
  // 시간 줄의 줄 위를 끌면 그 줄들과 그 구간이 함께 골라진다. 부품 줄이 들어 있으면 부품 전체다
  t.run(`pickLane([{ part: 'pt3', prop: 'scale' }, { part: 'pt3', prop: 'move' }, { part: 'pt2', prop: null }, { part: 'pt2', prop: 'scale' }], 0.6, 0)`);
  assert.deepEqual(t.get('payloadOf(sel)'), {
    format: 'aic.animation/selection-1', rev, at: 0, playing: false,
    targets: [{ part: 'pt3', props: ['move', 'scale'] }, { part: 'pt2' }], time: { from: 0, to: 0.6 },
    seen: ['kf1', 'kf2', 'kf4', 'kf5', 'kf8', 'kf9', 'kf11', 'kf12'],
    labels: { pt3: '공 group', pt2: '그림자 ellipse', kf1: 'pt3 position 0s', kf2: 'pt3 position 0.6s', kf4: 'pt3 size 0s', kf5: 'pt3 size 0.15s', kf8: 'pt2 size 0s', kf9: 'pt2 size 0.6s', kf11: 'pt2 opacity 0s', kf12: 'pt2 opacity 0.6s' },
  });
  // 이름표를 누르면 그 이름표의 구간이 골라진다
  t.run(`pickTime(0.6, 1.2, 'mk4')`);
  assert.equal(t.get('payloadOf(sel).mark'), 'mk4');
  assert.match(text(t.el('talkBar')), /"내려옴" 0\.6s~1\.2s/);
  assert.ok(t.get('recordsOf(payloadOf(sel))').includes('mk4'));

  // 키프레임을 고르면 대상과 시간은 풀린다. Shift 로 더하고 뺀다
  t.run(`pickKeys(['kf2']); pickKeys(['kf15'], true)`);
  assert.deepEqual(t.get('payloadOf(sel)'), { format: 'aic.animation/selection-1', rev, at: 0, playing: false, keys: ['kf2', 'kf15'], labels: { kf2: 'pt3 position 0.6s', kf15: 'pt4 fill color 0.6s' } });
  t.run(`pickKeys(['kf2'], true)`);
  assert.deepEqual(t.get('sel.keys'), ['kf15']);
  assert.match(text(t.el('talkBar')), /keyframe kf15 \(공 몸통 fill color 0\.6s\)/);
  const keyRead = await t.describe(t.get('payloadOf(sel)'));
  assert.match(keyRead.text, /- \(kf15\) [^\n]*fill[^\n]* of \(pt4\) "공 몸통" circle, 0\.6s, value #ff7043/);

  // 그림 위의 위치: 고른 시간은 남아 "0.6초에 여기" 가 된다
  t.run(`clearSel(); setNow(0.6, true); pickPoint(80.4567, 26)`);
  assert.deepEqual(t.get('payloadOf(sel)'), { format: 'aic.animation/selection-1', rev, at: 0.6, playing: false, time: { from: 0.6, to: 0.6 }, point: { x: 80.457, y: 26 }, labels: {} });
  const pointRead = await t.describe(t.get('payloadOf(sel)'));
  assert.match(pointRead.text, /The paused moment the person was looking at: 0\.6s\.[\s\S]*Pointed spot: \(80\.457, 26\), in the picture at 0\.6s\.\nPart drawn on top at that spot at that moment: \(pt4\) "공 몸통" circle/);
  t.run(`pickArea(clipArea({ x: -10, y: 70 }, { x: 100, y: 200 }))`);
  assert.deepEqual(t.get('sel.area'), { x: 0, y: 70, w: 100, h: 50 }, '영역은 그림 안으로 자른다');
  assert.equal(t.get('sel.point'), null);
  t.run('clearSel()');
  assert.equal(t.get('sel'), null);
  assert.equal(t.el('talkBar').hidden, true);
});

test('누르기: 처음에는 맨 바깥 묶음, 같은 곳을 다시 누르면 안쪽, Shift 로 더할 때 묶음과 그 안의 부품은 함께 담지 않는다', async () => {
  const t = await setup();
  assert.equal(t.get(`nextPick(['pt4', 'pt3'], null)`), 'pt3');
  assert.equal(t.get(`nextPick(['pt4', 'pt3'], 'pt3')`), 'pt4');
  assert.equal(t.get(`nextPick(['pt4', 'pt3'], 'pt4')`), 'pt4');
  assert.deepEqual(t.get(`chainOf('pt5')`), ['pt5', 'pt3']);
  t.run(`pickPart('pt3'); togglePart('pt2')`);
  assert.deepEqual(t.get('targetIds()'), ['pt3', 'pt2']);
  t.run(`togglePart('pt4')`);
  assert.deepEqual(t.get('targetIds()'), ['pt2', 'pt4'], '안의 부품을 더하면 감싼 묶음은 빠진다');
  t.run(`togglePart('pt2')`);
  assert.deepEqual(t.get('targetIds()'), ['pt4']);
  assert.equal(t.get(`addPick(['pt4', 'pt3'], ['pt2'])`), 'pt3');
  assert.equal(t.get(`addPick(['pt4', 'pt3'], ['pt5'])`), 'pt4');
});

test('고르기만 한 것: 고른 것이 바뀔 때와 멈춘 순간이 바뀔 때 알리고, 다시 읽기만 한 때와 보낸 뒤에는 알리지 않는다', async () => {
  const t = await setup();
  const rev = await t.w.latest();
  assert.deepEqual(t.picks(), [], '고르지 않았으면 알리지 않는다');
  t.run(`pickPart('pt3')`);
  await t.settle();
  assert.deepEqual(t.picks(), [{ base: rev, payload: { format: 'aic.animation/selection-1', rev, at: 0, playing: false, targets: [{ part: 'pt3' }], labels: { pt3: '공 group' } }, records: ['pt3'] }]);
  // AI 가 다른 것을 고쳐 다시 읽기만 한 때는 다시 알리지 않는다
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'part.set', input: { part: 'pt1', name: '땅' } }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  assert.equal(t.picks().length, 1);
  // 재생 위치를 손으로 옮기면 그 순간이 고른 시간이 되고, 놓았을 때 알린다
  t.run('setNow(0.45, true); notePick()');
  await t.settle();
  assert.equal(t.picks().length, 2);
  assert.deepEqual([t.picks()[1].payload.at, t.picks()[1].payload.time, t.picks()[1].payload.targets], [0.45, { from: 0.45, to: 0.45 }, [{ part: 'pt3' }]]);
  // 재생 중에는 재생 위치가 바뀌어도 알리지 않고, 고른 순간도 적지 않는다
  t.run('togglePlay()');
  await t.settle();
  assert.equal(t.picks().length, 3);
  assert.deepEqual([t.picks()[2].payload.playing, t.picks()[2].payload.time], [true, undefined]);
  t.run('advance(0.2); notePick(); advance(0.1); notePick()');
  await t.settle();
  assert.equal(t.picks().length, 3);
  t.run('togglePlay()');
  await t.settle();
  assert.equal(t.picks().length, 4);
  assert.deepEqual([t.picks()[3].payload.playing, t.picks()[3].payload.at, t.picks()[3].payload.time], [false, 0.75, { from: 0.75, to: 0.75 }]);
  // 보내면 코어가 고른 것을 지우고 보낸 선택이 대신한다. 그래서 보낸 것을 풀 때도 알릴 것이 없다
  await t.press(t.el('talkBar'), 'Send to AI');
  t.run('clearSel()');
  await t.settle();
  assert.equal(t.picks().length, 4);
  // 다시 고르면 알리고, 풀면 null 로 지운다
  t.run(`pickKeys(['kf2'])`);
  await t.settle();
  assert.deepEqual(t.picks()[4].records, ['kf2']);
  t.run('clearSel()');
  await t.settle();
  assert.equal(t.picks().length, 6);
  assert.equal(t.picks()[5], null);

  const old = await setup({ caps: { conceptPick: false } });
  old.run(`pickPart('pt3')`);
  await old.settle();
  assert.deepEqual(old.picks(), [], '고르기만 한 것을 받지 않는 옛 호스트에는 알리지 않는다');
});

test('손으로 고치기: 키프레임 찍기, 부품 옮기기, 색, 키프레임 옮기기와 지우기와 고치기, 이름 붙이기, 길이', async () => {
  const t = await setup();
  // 키프레임 찍기: 속성을 고르지 않았으면 이미 움직이는 속성의 지금 값을 적는다
  t.run(`pickPart('pt3'); setNow(0.3)`);
  await t.press(t.el('tbar'), 'Stamp keyframe');
  let steps = t.lastOp();
  assert.equal(steps.length, 1);
  assert.deepEqual([steps[0].op, steps[0].input.part, steps[0].input.at, steps[0].input.scale], ['key.set', 'pt3', 0.3, [1, 1]]);
  close(steps[0].input.move[1], -41.08, 0.05);
  assert.equal(t.data().keys.length, 18);
  // 움직임이 없는 부품은 옮김을 찍고, 속성을 골랐으면 그 속성을 찍는다
  t.run(`pickPart('pt1'); setNow(0.5)`);
  await t.press(t.el('tbar'), 'Stamp keyframe');
  assert.deepEqual(t.lastOp(), [{ op: 'key.set', input: { part: 'pt1', at: 0.5, move: [0, 0] } }]);
  t.run(`pickProp('pt5', 'opacity')`);
  await t.press(t.el('tbar'), 'Stamp keyframe');
  assert.deepEqual(t.lastOp(), [{ op: 'key.set', input: { part: 'pt5', at: 0.5, opacity: 1 } }]);

  // 부품 옮기기: 옮김에 키프레임이 있으면 지금 순간의 키프레임, 없으면 부품의 위치다
  t.run('setNow(0.6)');
  await t.run(`sendMove(['pt3', 'pt4'], 10, -5)`);
  await t.settle();
  assert.deepEqual(t.lastOp(), [{ op: 'key.set', input: { part: 'pt3', at: 0.6, move: [10, -65] } }, { op: 'part.place', input: { part: 'pt4', move: [10, -5] } }]);
  // 감싼 묶음이 눌려 있는 순간(0초, 가로 1.2 세로 0.8)에는 끈 거리를 묶음 안의 거리로 바꾼다
  t.run('setNow(0)');
  assert.deepEqual((t.get(`moveDelta('pt5', 12, 8, 0)`) as number[]).map((v) => Math.round(v * 1000) / 1000), [10, 10]);

  // 색: 그 색에 키프레임이 있으면 지금 순간의 키프레임, 없으면 부품의 색이다
  t.run(`setNow(0.9); pickPart('pt4'); togglePart('pt5')`);
  await t.run(`pickColor('fill', '#00aa00')`);
  await t.settle();
  assert.deepEqual(t.lastOp(), [{ op: 'key.set', input: { part: 'pt4', at: 0.9, fill: '#00aa00' } }, { op: 'part.set', input: { part: 'pt5', fill: '#00aa00' } }]);

  // 키프레임 옮기기: 하나면 시각을 정하고, 여럿이면 함께 옮긴다
  await t.run(`shiftKeys(['kf5'], 0.1)`);
  await t.settle();
  assert.deepEqual(t.lastOp(), [{ op: 'key.update', input: { key: 'kf5', at: 0.25 } }]);
  await t.run(`shiftKeys(['kf5', 'kf6'], -0.05)`);
  await t.settle();
  assert.deepEqual(t.lastOp(), [{ op: 'key.shift', input: { keys: ['kf5', 'kf6'], by: -0.05 } }]);
  // 지우기: 하나씩 고른 키프레임, 또는 대상과 구간 안에 든 키프레임
  t.run(`pickKeys(['kf15'])`);
  assert.match(text(t.el('tbar')), /1 keyframe selected/);
  await t.press(t.el('tbar'), 'Delete selected keyframes');
  assert.deepEqual(t.lastOp(), [{ op: 'key.remove', input: { key: 'kf15' } }]);
  assert.equal(t.get('sel'), null, '고른 키프레임이 지워지면 고른 것이 풀린다');
  t.run(`pickLane([{ part: 'pt2', prop: 'opacity' }], 0.5, 1.2)`);
  await t.press(t.el('tbar'), 'Delete selected keyframes');
  assert.deepEqual(t.lastOp(), [{ op: 'key.remove', input: { keys: ['kf12', 'kf13'] } }]);
  // 고른 시간은 부품을 바꿔 골라도 남는다. 그 부품의 그 구간이 된다
  t.run(`pickPart('pt3')`);
  assert.deepEqual(t.get('actionKeys()'), ['kf2', 'kf3', 'kf6', 'kf7']);
  // 부품만 고르고 시간을 고르지 않았으면 지우지 않는다(부품의 키프레임 전부를 뜻하지 않는다)
  t.run(`clearSel(); pickPart('pt3')`);
  assert.ok(findAll(t.el('tbar'), (e) => e.attrs.get('aria-label') === 'Delete selected keyframes')[0].attrs.has('disabled'));

  // 오른쪽 칸에서 키프레임 하나 고치기
  await t.press(t.el('bar'), 'Selection and lists');
  t.run(`pickKeys(['kf2'])`);
  const side = t.el('side');
  assert.match(text(side), /Edit keyframe kf2/);
  t.type(side, 'Keyframe time', '0.65');
  t.type(side, 'Keyframe value', '0, -70');
  findAll(side, (e) => e.attrs.get('aria-label') === 'How it changes until the next keyframe')[0].handlers.get('change')!({ target: { value: 'hold' } });
  await t.press(side, 'Apply');
  assert.deepEqual(t.lastOp(), [{ op: 'key.update', input: { key: 'kf2', at: 0.65, value: [0, -70], ease: 'hold' } }]);
  t.type(side, 'Keyframe value', 'up');
  const before = t.ops().length;
  await t.press(side, 'Apply');
  assert.equal(t.ops().length, before, '읽을 수 없는 값은 보내지 않는다');

  // 고른 시간에 이름 붙이기, 부품 이름, 길이와 되풀이
  t.run(`pickPart('pt3'); pickTime(0.2, 0.4)`);
  t.type(side, 'Mark name', '떠오름');
  await t.press(side, 'Add mark');
  assert.deepEqual(t.lastOp(), [{ op: 'mark.add', input: { name: '떠오름', from: 0.2, to: 0.4 } }]);
  t.type(side, 'Name of the part', '빨간 공');
  await t.press(side, 'Set name');
  assert.deepEqual(t.lastOp(), [{ op: 'part.set', input: { part: 'pt3', name: '빨간 공' } }]);
  t.type(side, 'Picture length', '2');
  await t.press(side, 'Change length and loop');
  assert.deepEqual(t.lastOp(), [{ op: 'canvas.set', input: { duration: 2 } }]);
  assert.equal(t.data().canvas!.duration, 2);
  await t.press(side, 'Delete mark 떠오름');
  assert.deepEqual(t.lastOp(), [{ op: 'mark.remove', input: { mark: 'mk5' } }]);
});

test('저장: 움직이는 SVG, HTML, 첫 순간의 PNG', async () => {
  const t = await setup();
  const rev = await t.w.latest();
  const bar = t.el('bar');
  await t.press(bar, 'Save as moving SVG');
  await t.press(bar, 'Save as HTML');
  await t.press(bar, 'Save first moment as PNG');
  assert.deepEqual(t.calls.filter((c) => c.method === 'saveOutput').map((c) => c.params), [{ base: rev, format: 'svg' }, { base: rev, format: 'html' }, { base: rev, format: 'png', size: 512 }]);
  assert.equal(text(t.el('toast')), 'Saved: bounce-512x384.png (512×384)');
  const none = await setup({ caps: { output: [] } });
  assert.ok(findAll(none.el('bar'), (e) => e.tag === 'button' && text(e) === 'Save as moving SVG')[0].attrs.has('disabled'));
  assert.match(text(none.el('bar')), /Saving is not available on this screen/);
});

test('보기만 하는 화면: 고치는 것은 꺼지고 재생과 고르기는 된다', async () => {
  const t = await setup({ caps: { edit: false, conceptSelection: false, conceptPick: false } });
  assert.equal(t.get('readOnly()'), true);
  assert.equal(findAll(t.el('bar'), (e) => text(e) === 'View only')[0].hidden, false);
  assert.ok(t.byAria(t.el('bar'), 'Move parts').attrs.has('disabled'));
  t.run(`pickPart('pt3'); setNow(0.3, true)`);
  assert.equal(t.el('talkBar').hidden, true, '보낼 수 없는 화면에서는 보내는 칸이 뜨지 않는다');
  assert.ok(t.byAria(t.el('tbar'), 'Stamp keyframe').attrs.has('disabled'));
  assert.equal(await t.run('stampKeys()'), null);
  assert.equal(await t.run(`sendMove(['pt3'], 5, 5)`), null);
  assert.equal(t.ops().length, 0);
  assert.equal(text(t.el('toast')), 'This screen is view-only, so you cannot make changes');
  await t.settle();
  assert.deepEqual(t.picks(), []);
  t.run('togglePlay(); advance(0.1)');
  assert.equal(t.get('playing'), true, '재생은 된다');
  await t.press(t.el('bar'), 'Selection and lists');
  assert.doesNotMatch(text(t.el('side')), /Add mark|Change length and loop/);
});

test('화면의 언어: 호스트가 language 로 ko 를 주면 처음 그린 글부터 한국어이고, AI 에게 보내는 선택 내용은 영어 그대로다', async () => {
  const t = await setup({ caps: { language: 'ko' } });
  assert.equal(t.get('lang'), 'ko');
  const bar = t.el('bar');
  assert.deepEqual(findAll(bar, (e) => e.tag === 'button' && e.className.includes('icon')).map((b) => b.attrs.get('aria-label')), ['고르기', '가리키기', '부품 옮기기', '화면 이동', '축소', '확대', '화면에 맞춤', '저장', '쓰는 법', '시간 줄의 줄 보기', '고른 것과 목록']);
  assert.match(text(bar), /160×120, 1\.2초/);
  assert.equal(text(t.byAria(t.el('tbar'), '재생 위치와 길이')), '0.00 / 1.20초');
  assert.match(text(t.el('tbar')), /되풀이/);
  assert.equal(t.el('stage').attrs.get('aria-label'), '그림', '본문의 고정 글도 한국어다');
  assert.equal(t.el('playKnob').attrs.get('title'), '재생 위치. 끌어 옮깁니다');
  // 부품을 고르면 보내는 칸이 한국어로 뜬다. 보낸 선택 내용의 labels 는 지금과 같은 영어다
  t.run(`pickPart('pt3'); pickTime(0.9, 0.3)`);
  assert.equal(text(t.el('talkBar')).startsWith('고른 것: 공 (pt3), 0.3초~0.9초'), true, text(t.el('talkBar')));
  t.type(t.el('talkBar'), '이 선택에 대해 할 말', '더 높이');
  await t.press(t.el('talkBar'), 'AI 에게 보내기');
  assert.deepEqual(t.lastShare().payload.labels, { pt3: '공 group', kf2: 'pt3 position 0.6s' });
  assert.deepEqual(t.picks()[0].payload.labels, { pt3: '공 group' }, '고르기만 한 것(setPick)도 영어다');
  assert.equal(text(t.el('toast')), 'AI 에게 고른 것과 할 말을 보냈습니다(sel1)');
  assert.match(text(t.el('talkBar')), /보냄\(sel1\)/);
  // 오른쪽 칸, 쓰는 법, 키프레임 고치기의 변하는 방식도 한국어다
  await t.press(bar, '쓰는 법');
  assert.match(text(t.el('stageNote')), /^고르기: 부품을 누르면 고릅니다[\s\S]*시간 줄: 눈금 줄을 누르면[\s\S]*고르기만 해도 대화창에서 말하면 AI 가 읽습니다/);
  await t.press(bar, '고른 것과 목록');
  t.run(`pickKeys(['kf2'])`);
  const side = t.el('side');
  assert.match(text(side), /키프레임 kf2 고치기[\s\S]*부품 5개[\s\S]*이름표 4개/);
  const ease = t.byAria(side, '다음 키프레임까지 변하는 방식');
  assert.deepEqual(ease.children.map((o) => text(o)), ['일정하게', '천천히 시작', '천천히 멈춤', '천천히 시작하고 천천히 멈춤', '그대로 있다가 한 번에 바뀜']);
  assert.match(text(t.el('talkBar')), /키프레임 kf2 \(공 옮김 0\.6초\)/);
  assert.equal(t.get('payloadOf(sel).labels.kf2'), 'pt3 position 0.6s');
  assert.equal(t.get('langMissing.size'), 0, '사전에 없어 영어로 보인 글이 없다');
  // 논리가 준 글(조작의 summary)은 한국어 화면에서도 그대로다
  await t.run(`send([{ op: 'part.place', input: { part: 'pt3', rotate: 10 } }])`);
  await t.settle();
  assert.match(text(t.el('toast')), /^Placed pt3 \(공, group\)/);

  // 시작 화면도 한국어다. 샘플의 about 과 canvas.start 의 reason 은 그대로다
  const s = await setup({ start: null, caps: { language: 'ko' } });
  assert.match(text(s.el('startView')), /^애니메이션 시작하기[\s\S]*160×120, 1\.2초, 부품 5개, 키프레임 16개[\s\S]*빈 그림/);
  await s.press(findAll(s.el('startView'), (e) => e.className === 'card' && text(e).startsWith('튀는 공'))[0], '이 샘플로 시작');
  assert.deepEqual(s.lastOp(), [{ op: 'canvas.start', input: { sample: 'bounce', reason: 'The person picked sample bounce (튀는 공) on the screen' } }]);
  assert.deepEqual(s.posted[0], { aic: 1, event: 'ready', rendered: true });
});

test('화면의 언어: language 가 없거나 ko 가 아니면 영어다', async () => {
  for (const caps of [{}, { language: 'en' }, { language: 'fr' }, { language: 'KO' }]) {
    const t = await setup({ caps });
    assert.equal(t.get('lang'), 'en', JSON.stringify(caps));
    assert.ok(t.byAria(t.el('bar'), 'Select'), JSON.stringify(caps));
    assert.equal(t.el('stage').attrs.get('aria-label'), 'Picture');
    t.run(`pickPart('pt3')`);
    await t.press(t.el('talkBar'), 'Send to AI');
    assert.equal(text(t.el('toast')), 'Sent selection sel1 to the AI without words');
  }
});

test('다시 읽기: AI 가 고친 것이 그려지고, 고른 것 가운데 지워진 것은 빠진다', async () => {
  const t = await setup();
  t.run(`pickKeys(['kf2', 'kf3']); setNow(0.6)`);
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'key.remove', input: { key: 'kf2' } }, { op: 'key.set', input: { part: 'pt3', at: 0.6, rotate: 90 } }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  assert.deepEqual(t.get('sel.keys'), ['kf3']);
  assert.equal(text(t.el('toast')), 'Deleted items were taken out of your selection');
  assert.equal(t.get('now'), 0.6, '재생 위치는 지킨다');
  // 공은 옮김이 없어지고 0.6초에 90도 돌아 있다(기준점 80, 100)
  assert.equal(t.drawn().get('pt3')!.attrs.get('transform'), 'matrix(0 1 -1 0 180 20)');
  const rendered = t.posted.filter((m) => m.event === 'rendered').at(-1)!;
  assert.equal(t.tokens.get(rendered.token), await t.w.latest());
  // 거절된 조작은 논리의 글을 그대로 보인다
  await t.run(`send([{ op: 'part.place', input: { part: 'pt3', rotate: 10 } }])`);
  await t.settle();
  assert.match(text(t.el('toast')), /pt3 has keyframes for [^,]*rotate[^,]* \(kf17\)/);
});
