// SVG 그림 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(HTML 디자인과 트리의 screen.test.ts 와 같은 방식).
// 개념 읽기와 조작은 코어의 실제 Reads 와 Engine 이 답한다. 선택 보내기와 저장은 호스트 계약(plugin-guide 4.4절)대로 가짜 호스트가 받는다.
// 그린 SVG 요소의 판정(isPointInFill)과 끌기는 브라우저에서만 되므로 check/screen.check.mjs 가 실제 브라우저로 본다.
// 여기서는 화면이 보내는 조작과 선택 내용의 모양, 옮기기의 계산, 조각 격자의 계산, 다시 읽은 뒤의 상태를 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { pluginSnapshot } from '../../core/src/index.ts';
import { makeGrid, pieceRect } from '../../image-quad/src/index.ts';
import { bigState } from './big.ts';
import type { ScreenData } from './logic.ts';
import { svgPlugin } from './load.ts';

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
  scrollTop = 0;
  clientWidth = 800;
  clientHeight = 600;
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
  querySelectorAll(): FakeEl[] { return []; }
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

interface Opts { caps?: Record<string, unknown>; start?: 'icon' | 'scene' | null; big?: boolean }

async function setup(opts: Opts = {}) {
  const w = await world('sqlite::memory:', [svgPlugin]);
  const start = opts.start === undefined ? 'icon' : opts.start;
  if (start) ok(await w.apply(w.human, w.first, [{ op: 'canvas.start', input: { sample: start, reason: '시험' } }]));
  const calls: Array<{ method: string; params: any }> = [];
  const posted: Array<Record<string, any>> = [];
  const parsed: string[] = [];
  const tokens = new Map<string, string>();
  let listener: ((e: unknown) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const parent: Record<string, unknown> = {};
  let selSeq = 0;
  const big = opts.big ? runner.call(svgPlugin, 'project', [bigState(2000), null, []] as never) as any : null;
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => {
      if (big) return { ok: true, base: 'h1', body: big.json, withOthers: big.json, instance: 'p1', editing: { id: 'p1', title: 'SVG Image', kind: 'concept' }, renderToken: 't-big' };
      const read = await w.reads.readConcept(w.human, null, null, { forScreen: true });
      const token = `t${tokens.size + 1}`;
      tokens.set(token, read.base);
      return { ok: true, ...read, renderToken: token };
    },
    capabilities: async () => ({ edit: true, selection: true, conceptSelection: true, output: ['html'], ...(opts.caps ?? {}) }),
    applyOperation: async (req) => w.engine.apply(w.human, { requestId: `ui-${Math.random()}`, ...req }),
    shareSelection: async () => ({ ok: true, selection: `sel${(selSeq += 1)}` }),
    setPick: async () => ({ ok: true }),
    saveOutput: async (p) => {
      // png 는 코어가 svg 를 그려 만든다. 여기서는 응답의 모양만 흉내 낸다(plugin-guide 4.4절)
      if (p.format === 'png') return { ok: true, output: 'o1', artifact: 'a1', fileName: 'icon-512x512.png', width: 512, height: 512 };
      const snap = await w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.human.participant)));
      const out = runner.call(svgPlugin, 'renderOutput' as 'describe', [snap, { format: p.format, revision: p.base }] as never) as any;
      return { ok: true, artifact: 'a1', fileName: out.fileName };
    },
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
      parsed.push(t);
      const root = new FakeEl('svg');
      Object.defineProperty(root, 'nodeName', { value: 'svg' });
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
    const hit = findAll(root, (e) => e.tag === 'button' && text(e) === label);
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
  const lastShare = () => calls.filter((c) => c.method === 'shareSelection').at(-1)!.params;
  const data = () => get('data') as ScreenData;
  const idOf = (name: string) => data().parts.find((p) => p.name === name)!.id;
  /** 읽기 응답의 그림 데이터를 시험 쪽에서 다시 읽는다(화면과 같은 상태). */
  const screen = async () => (await w.reads.readConcept(w.human, null, null, { forScreen: true })).body as ScreenData;
  /** 호스트가 보내는 알림(change 같은 것)을 흉내 낸다. */
  const emit = async (d: Record<string, unknown>) => {
    listener!({ source: parent, data: { aic: 1, ...d } });
    await settle();
  };
  await settle();
  return { w, calls, posted, parsed, tokens, run, get, settle, el, press, type, byAria, ops, lastShare, data, idOf, screen, answers, emit };
}

test('시작 화면: 그림이 없으면 샘플 둘과 빈 그림을 보이고, 고르면 사람이 고른 것을 이유로 적어 canvas.start 를 보낸다', async () => {
  const t = await setup({ start: null });
  const start = t.el('startView');
  assert.equal(start.hidden, false);
  assert.equal(t.el('main').hidden, true);
  assert.match(text(start), /Rocket icon[\s\S]*64×64, 13 parts[\s\S]*Yard with a cat[\s\S]*512×512, 52 parts[\s\S]*Empty picture/);
  await t.press(findAll(start, (e) => e.className === 'card' && text(e).startsWith('Yard with a cat'))[0], 'Start with this sample');
  assert.deepEqual(t.ops()[0].params.steps, [{ op: 'canvas.start', input: { sample: 'scene', reason: 'The person chose sample scene (Yard with a cat) on the screen' } }]);
  assert.equal(t.el('main').hidden, false);
  assert.equal(t.el('startView').hidden, true);
  assert.equal(t.parsed.length, 1, '받은 SVG 글을 DOMParser 로 읽었다');
  assert.match(t.parsed[0], /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="512" height="512"/);
  const rendered = t.posted.filter((m) => m.event === 'rendered').at(-1)!;
  assert.equal(t.tokens.get(rendered.token), await t.w.latest(), '다 그린 뒤 지금 revision 의 토큰을 알린다');

  const b = await setup({ start: null });
  const blank = findAll(b.el('startView'), (e) => e.className === 'card' && text(e).startsWith('Empty picture'))[0];
  b.type(blank, 'Width', '0');
  await b.press(blank, 'Start with an empty picture');
  assert.equal(b.ops().length, 0, '틀린 크기는 보내지 않는다');
  b.type(blank, 'Width', '24');
  b.type(blank, 'Height', '32');
  await b.press(blank, 'Start with an empty picture');
  assert.deepEqual(b.ops()[0].params.steps, [{ op: 'canvas.start', input: { width: 24, height: 32, reason: 'The person chose an empty picture 24×32 on the screen' } }]);
});

test('부품 목록: 위에 그려진 것이 위에 오는 묶음 트리이고, 누르면 고르며, 묶음은 접고 펼친다', async () => {
  const t = await setup();
  const rows = () => findAll(t.el('side'), (e) => e.attrs.get('role') === 'treeitem').map((r) => text(r));
  assert.deepEqual(rows(), ['반짝임pt11', '반짝임 가로pt13', '반짝임 세로pt12', '가운데 날개pt10', '창문 빛pt9', '창문pt8', '창문 테두리pt7', '몸통pt6', '불꽃pt3', '안쪽 불꽃pt5', '바깥 불꽃pt4', '오른쪽 날개pt2', '왼쪽 날개pt1']);
  const toggle = findAll(t.el('side'), (e) => e.className === 'toggle' && e.attrs.get('aria-label') === 'Collapse 불꽃')[0];
  toggle.handlers.get('click')!({});
  assert.deepEqual(rows().slice(8), ['불꽃pt3', '오른쪽 날개pt2', '왼쪽 날개pt1']);
  // 접힌 묶음 안의 부품을 고르면(그림에서 누른 것처럼) 감싼 묶음을 펼친다
  t.run(`selectPart('pt5', 'pt5')`);
  assert.ok(rows().includes('안쪽 불꽃pt5'));
  const pick = findAll(t.el('side'), (e) => e.attrs.get('data-part') === 'pt8')[0];
  pick.handlers.get('click')!({});
  assert.equal(t.get('selection.part'), 'pt8');
  const win = t.data().parts.find((p) => p.id === 'pt8')!;
  assert.equal(win.piece, 'q', '창문은 가운데 세로선에 걸쳐 루트 조각에만 통째로 든다');
  assert.match(text(t.el('side')), /Selected partPart창문 \(pt8\)KindcircleArea27\.5, 19\.5 \/ 9×9Piecefits whole in qColorfill #81d4fa, stroke none/);
});

test('누르기: 처음에는 맨 바깥 묶음, 같은 곳을 다시 누르면 한 단계 안쪽, 가장 안쪽에서는 그대로다', async () => {
  const t = await setup();
  assert.equal(t.get(`nextPick(['pt5', 'pt3'], null)`), 'pt3');
  assert.equal(t.get(`nextPick(['pt5', 'pt3'], 'pt3')`), 'pt5');
  assert.equal(t.get(`nextPick(['pt5', 'pt3'], 'pt5')`), 'pt5');
  assert.equal(t.get(`nextPick(['pt5', 'pt3'], 'pt8')`), 'pt3', '다른 것을 골라 둔 때는 맨 바깥부터');
  assert.equal(t.get(`nextPick(['pt8'], null)`), 'pt8');
  assert.equal(t.get(`nextPick(['c', 'b', 'a'], 'a')`), 'b');
});

test('선택 보내기: 부품, 영역, 점의 선택 내용(aic.svg/selection-1)과 records', async () => {
  const t = await setup();
  const rev = await t.w.latest();
  t.run(`selectPart('pt5', 'pt5')`);
  t.type(t.el('talkBar'), 'Message about this selection', '이것만 빨갛게');
  await t.press(t.el('talkBar'), 'Send to AI');
  let s = t.lastShare();
  assert.deepEqual(s, {
    base: rev, role: 'change', said: '이것만 빨갛게',
    payload: { format: 'aic.svg/selection-1', rev, kind: 'part', part: 'pt5', groups: ['pt3'], labels: { pt5: '안쪽 불꽃(path)', pt3: '불꽃(group)' } },
    records: ['pt5', 'pt3'],
  });
  assert.match(text(t.el('talkBar')), /Sent to AI \(selection sel1\) 안쪽 불꽃 \(pt5\), message "이것만 빨갛게"/);
  assert.equal(findAll(t.el('side'), (e) => e.attrs.get('aria-label') === 'Message about this selection').length, 0, '보내는 칸은 옆 칸이 아니라 그림 칸 위에 떠 있다');
  assert.equal(t.get('talk.said'), '', '보낸 말은 지운다');
  // 영역: 걸친 도형은 아래에 깔린 것부터다. 논리의 선택 설명이 같은 것을 읽는다
  t.run(`selectArea({ x: 8, y: 8, w: 32, h: 22 })`);
  // 역할 메뉴는 없다(rawdev 2026-11-25). 바꿀 곳인지 참고할 곳인지는 말로 가리고, role 은 늘 change 다
  assert.equal(findAll(t.el('talkBar'), (e) => e.tag === 'select').length, 0, '보내는 칸에 역할 메뉴가 없다');
  await t.press(t.el('talkBar'), 'Send to AI');
  s = t.lastShare();
  assert.equal(s.role, 'change');
  assert.equal(s.payload.kind, 'area');
  assert.deepEqual(s.payload.area, { x: 8, y: 8, w: 32, h: 22 });
  assert.deepEqual(s.payload.parts, ['pt6', 'pt7', 'pt8', 'pt9', 'pt12', 'pt13']);
  assert.deepEqual(s.records, s.payload.parts);
  assert.equal(s.payload.labels.pt12, '반짝임 세로(line)');
  assert.equal(s.payload.groups, undefined);
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const described = runner.call(svgPlugin, 'describeSelection' as 'describe', [snap, { selection: s.payload }] as never) as any;
  assert.match(described.text, /6 shapes now overlapping this area/);
  assert.deepEqual(described.targets, s.payload.parts);
  assert.match(text(t.el('side')), /Selected areaArea8, 8 \/ 32×22Pieceq holds this whole areaShapes over it6, bottom first/);
  t.run(`selectArea({ x: 2, y: 2, w: 12, h: 12 })`);
  assert.match(text(t.el('side')), /Pieceq\.1\.1 holds this whole area/);
  // 점: 그림 밖은 고르지 않는다. 그린 요소의 판정은 브라우저에서만 되므로 여기서는 parts 가 비어 있다
  t.run(`selectPoint(70, 10)`);
  assert.equal(t.get('selection.kind'), 'area', '그림 밖의 점은 고르지 않는다');
  t.run(`selectPoint(32.04, 24.06)`);
  await t.press(t.el('talkBar'), 'Send to AI');
  s = t.lastShare();
  assert.deepEqual(s.payload, { format: 'aic.svg/selection-1', rev, kind: 'point', point: { x: 32, y: 24.1 }, parts: [], labels: {} });
  assert.match(text(t.el('side')), /Selected pointPoint32, 24\.1Pieceq\.2\.3\.3/);
});

test('보내는 칸: 고르기 전에는 숨기고, 고르면 그림 칸 위에 떠서 아직 보내지 않았다고 알리며, 말을 비워도 보낸다', async () => {
  const t = await setup();
  const bar = () => t.el('talkBar');
  const button = () => findAll(bar(), (e) => e.tag === 'button' && text(e) === 'Send to AI')[0];
  // 고르기 전: 칸을 숨긴다. 고르기만 해서는 AI 가 모른다는 것은 [도구 설명] 을 켰을 때 그림 아래에 적는다
  assert.equal(bar().hidden, true);
  assert.equal(button(), undefined);
  assert.equal(t.el('stageNote').hidden, true, '도구 설명은 숨긴 채 시작한다');
  t.byAria(t.el('bar'), 'Tool help').handlers.get('click')!({});
  assert.equal(t.el('stageNote').hidden, false);
  assert.match(text(t.el('stageNote')), /^Select: Click a part to select its outermost group first\. .* Press Esc to clear the selection\. When you select something, a send box appears over the picture\. Selecting alone does not tell AI\. Send it from that box\. With the mark pen you can draw marks over the picture to show AI what you mean\. Marks go with your selection and are not part of the picture\.$/);
  t.run(`setTool('point')`);
  assert.match(text(t.el('stageNote')), /^Point: Click a spot to select that point and the parts that overlap there\./, '도구를 바꾸면 그 도구의 설명으로 바뀐다');
  t.run(`setTool('select')`);
  t.byAria(t.el('bar'), 'Tool help').handlers.get('click')!({});
  assert.equal(t.el('stageNote').hidden, true);
  // 고른 뒤: 무엇을 골랐는지와 아직 보내지 않았다는 것을 그림 칸 위쪽에 띄운다(rawdev 2026-11-25 "가능하면 상단에 둬").
  // 고른 것이 위쪽에 있어 가려지면 아래에 띄운다
  t.run(`selectPart('pt5', 'pt5')`);
  assert.equal(bar().hidden, false);
  assert.equal(bar().attrs.get('data-at'), 'top');
  // 화면에 맞춘 그림은 칸이 뜨는 위쪽을 비워 두므로, 맨 위를 골라도 칸이 가리지 않는다
  const fitted = t.get('view') as { zoom: number; y: number };
  assert.ok(fitted.y >= 110, '그림의 위 끝이 보내는 칸이 뜨는 곳보다 아래에 있다');
  assert.ok(fitted.y + 64 * fitted.zoom <= 600, '그림 전체가 칸 안에 들어온다');
  t.run(`selectArea({ x: 20, y: 0, w: 20, h: 8 })`);
  assert.equal(bar().attrs.get('data-at'), 'top');
  // 확대해서 고른 것이 그림 칸의 위쪽에 놓이면 칸을 아래에 띄운다
  t.run(`zoomAt(2)`);
  t.run(`selectArea({ x: 20, y: 0, w: 20, h: 8 })`);
  assert.equal(bar().attrs.get('data-at'), 'bottom');
  t.run(`fit()`);
  t.run(`selectPart('pt5', 'pt5')`);
  assert.ok(!button().attrs.has('disabled'));
  assert.match(text(bar()), /Selection: 안쪽 불꽃 \(pt5\) Not sent to AI yet\. The message can be empty\./);
  // 풀기 버튼을 누르면 고른 것을 풀고 칸을 다시 숨긴다
  t.byAria(bar(), 'Clear selection').handlers.get('click')!({});
  assert.equal(t.get('selection'), null);
  assert.equal(bar().hidden, true);
  t.run(`selectPart('pt5', 'pt5')`);
  // 말 없이 보낸다
  const before = t.calls.filter((c) => c.method === 'shareSelection').length;
  await t.press(bar(), 'Send to AI');
  assert.equal(t.calls.filter((c) => c.method === 'shareSelection').length, before + 1);
  const s = t.lastShare();
  assert.equal(s.said, '');
  assert.equal(s.payload.part, 'pt5');
  assert.match(text(bar()), /Sent to AI \(selection sel\d+\) 안쪽 불꽃 \(pt5\), no message/);
  // 다른 것을 고르면 다시 보내지 않은 상태다
  t.run(`selectPart('pt8', 'pt8')`);
  assert.match(text(bar()), /Not sent to AI yet/);
  // 말 칸에서 Enter 를 눌러도 보낸다. 한글을 조합하는 중에는 보내지 않는다
  const said = t.byAria(bar(), 'Message about this selection');
  said.handlers.get('input')!({ target: { value: '이건 더 크게' } });
  void t.byAria(bar(), 'Message about this selection').handlers.get('keydown')!({ key: 'Enter', isComposing: true });
  await t.settle();
  assert.equal(t.calls.filter((c) => c.method === 'shareSelection').length, before + 1);
  void t.byAria(bar(), 'Message about this selection').handlers.get('keydown')!({ key: 'Enter', isComposing: false });
  await t.settle();
  assert.equal(t.lastShare().said, '이건 더 크게');
  assert.equal(t.lastShare().payload.part, 'pt8');
});

test('여럿 고르기: Shift 로 더하고 빼며 묶음과 그 안의 부품은 함께 담지 않고, 함께 보내고 옮기고 색을 바꾼다', async () => {
  const t = await setup();
  const rev = await t.w.latest();
  const pick = (id: string, e: Record<string, unknown> = {}) => { findAll(t.el('side'), (x) => x.attrs.get('data-part') === id)[0].handlers.get('click')!(e); };
  const marked = () => findAll(t.el('side'), (e) => e.attrs.get('role') === 'treeitem' && e.attrs.get('aria-selected') === 'true').map((r) => text(r));
  // 고른 것이 없을 때 Shift 로 누르면 그냥 고른다. 그 뒤부터는 더한다(고른 차례대로)
  pick('pt8', { shiftKey: true });
  assert.equal(t.get('selection.kind'), 'part');
  pick('pt6', { shiftKey: true });
  assert.equal(t.get('selection.kind'), 'parts');
  assert.deepEqual(t.get('selection.list'), ['pt8', 'pt6']);
  assert.deepEqual(marked(), ['창문pt8', '몸통pt6'], '부품 목록에 고른 것을 모두 표시한다');
  // Ctrl 과 Command 도 같다. 묶음 안의 부품을 더하면 감싼 묶음을 빼고, 묶음을 더하면 안의 부품을 뺀다
  pick('pt3', { ctrlKey: true });
  assert.deepEqual(t.get('selection.list'), ['pt8', 'pt6', 'pt3']);
  pick('pt5', { metaKey: true });
  assert.deepEqual(t.get('selection.list'), ['pt8', 'pt6', 'pt5']);
  pick('pt3', { shiftKey: true });
  assert.deepEqual(t.get('selection.list'), ['pt8', 'pt6', 'pt3']);
  // 이미 고른 것을 다시 누르면 뺀다
  pick('pt6', { shiftKey: true });
  assert.deepEqual(t.get('selection.list'), ['pt8', 'pt3']);
  assert.match(text(t.el('side')), /2 parts selected togetherKind1 shape, 1 groupArea25, 19\.5 \/ 14×35Pieceq holds all the selected parts/);
  assert.equal(t.el('side').children.some((c) => c instanceof FakeEl && ['name', 'color'].includes(c.attrs.get('data-sec')!) && !c.hidden), false, '이름과 색을 적는 칸은 하나를 골랐을 때만 보인다');
  assert.match(text(t.el('talkBar')), /Selection: 2 parts \(창문 \(pt8\), 불꽃 \(pt3\)\) Not sent to AI yet/);

  // 그림에서 누를 때 더하거나 뺄 부품: 맨 바깥 묶음부터이되, 이미 고른 부품을 담은 묶음은 건너뛴다
  assert.equal(t.get(`addPick(['pt5', 'pt3'], ['pt8'])`), 'pt3', '다른 곳을 골라 둔 때는 맨 바깥 묶음을 더한다');
  assert.equal(t.get(`addPick(['pt4', 'pt3'], ['pt5'])`), 'pt4', '같은 묶음의 부품을 골라 둔 때는 묶음이 아니라 누른 부품을 더한다');
  assert.equal(t.get(`addPick(['pt5', 'pt3'], ['pt8', 'pt3'])`), 'pt3', '이미 고른 묶음 안을 누르면 그 묶음이다(뺀다)');
  assert.equal(t.get(`addPick(['pt5', 'pt3'], ['pt5'])`), 'pt5');

  // 보내기: 선택 내용의 kind 는 parts 이고 records 는 고른 부품이다. 논리가 그 부품 모두를 대상으로 설명한다
  t.type(t.el('talkBar'), 'Message about this selection', '이 둘을 같은 색으로');
  await t.press(t.el('talkBar'), 'Send to AI');
  const s = t.lastShare();
  assert.deepEqual(s, {
    base: rev, role: 'change', said: '이 둘을 같은 색으로',
    payload: { format: 'aic.svg/selection-1', rev, kind: 'parts', parts: ['pt8', 'pt3'], labels: { pt8: '창문(circle)', pt3: '불꽃(group)' } },
    records: ['pt8', 'pt3'],
  });
  assert.match(text(t.el('talkBar')), /Sent to AI \(selection sel1\) 2 parts \(창문 \(pt8\), 불꽃 \(pt3\)\), message "이 둘을 같은 색으로"/);
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const described = runner.call(svgPlugin, 'describeSelection' as 'describe', [snap, { selection: s.payload }] as never) as any;
  assert.deepEqual(described.targets, ['pt8', 'pt3']);
  assert.match(described.text, /2 parts pointed at together/);

  // 함께 옮기기: 고른 부품마다 part.place 를 조작 한 번에 담는다
  t.run(`sendMove(pickedIds(), 2, 3)`);
  await t.settle();
  assert.deepEqual(t.ops().at(-1)!.params.steps, [{ op: 'part.place', input: { part: 'pt8', move: [2, 3] } }, { op: 'part.place', input: { part: 'pt3', move: [2, 3] } }]);
  assert.deepEqual(t.get('selection.list'), ['pt8', 'pt3'], '다시 읽은 뒤에도 고른 것을 지킨다');
  assert.equal(t.get('selection.rev'), await t.w.latest());

  // 색: 위쪽의 색 칸은 고른 도형 모두에 적용한다. 선에는 채움이 없어 채움은 선을 빼고 바꾼다
  pick('pt8');
  pick('pt6', { shiftKey: true });
  pick('pt12', { shiftKey: true });
  const fillIn = () => t.byAria(t.el('bar'), 'Choose fill color');
  const strokeIn = () => t.byAria(t.el('bar'), 'Choose stroke color');
  assert.match(fillIn().attrs.get('title')!, /Changes the fill of 2 selected shapes together/);
  assert.match(strokeIn().attrs.get('title')!, /Changes the stroke color of 3 selected shapes together/);
  await fillIn().handlers.get('change')!({ target: { value: '#ff0000' } });
  await t.settle();
  assert.deepEqual(t.ops().at(-1)!.params.steps, [{ op: 'part.set', input: { part: 'pt8', fill: '#ff0000' } }, { op: 'part.set', input: { part: 'pt6', fill: '#ff0000' } }]);
  await strokeIn().handlers.get('change')!({ target: { value: '#112233' } });
  await t.settle();
  assert.deepEqual(t.ops().at(-1)!.params.steps.map((x: any) => x.input), [{ part: 'pt8', stroke: '#112233' }, { part: 'pt6', stroke: '#112233' }, { part: 'pt12', stroke: '#112233' }]);

  // 옆 칸의 이름을 누르면 그 부품을 뺀다. 하나만 남으면 하나를 고른 것과 같다
  const chip = (label: string) => findAll(t.el('side'), (e) => e.className === 'chip' && e.attrs.get('aria-label') === label)[0];
  chip('Remove 몸통 (pt6)').handlers.get('click')!({});
  assert.deepEqual(t.get('selection.list'), ['pt8', 'pt12']);
  chip('Remove 반짝임 세로 (pt12)').handlers.get('click')!({});
  assert.equal(t.get('selection.kind'), 'part');
  assert.equal(t.get('selection.part'), 'pt8');
  assert.equal(t.get('selection.list'), undefined);

  // 고른 것 가운데 지워진 부품은 다시 읽을 때 뺀다
  pick('pt6', { shiftKey: true });
  pick('pt12', { shiftKey: true });
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'part.remove', input: { part: 'pt6' } }]));
  await t.run('refresh()');
  await t.settle();
  assert.deepEqual(t.get('selection.list'), ['pt8', 'pt12']);
  assert.match(t.el('toast').textContent, /Deleted parts were removed from the selection/);
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'part.remove', input: { part: 'pt12' } }]));
  await t.run('refresh()');
  await t.settle();
  assert.equal(t.get('selection.kind'), 'part');
  assert.equal(t.get('selection.part'), 'pt8');
  // Esc 로 모두 푼다
  pick('pt2', { shiftKey: true });
  t.el('stage').handlers.get('keydown')!({ key: 'Escape', preventDefault() {} });
  assert.equal(t.get('selection'), null);
});

test('고르기만 한 것: 코어가 받으면(conceptPick) 고른 것이 바뀔 때마다 setPick 으로 알리고, 풀면 null 로 지우며, 보낸 선택은 알리지 않는다', async () => {
  // 옛 호스트(conceptPick 없음)에는 부르지 않는다. 답이 오지 않기 때문이다
  const old = await setup();
  old.run(`selectPart('pt5', 'pt5')`);
  await old.settle();
  assert.equal(old.calls.filter((c) => c.method === 'setPick').length, 0);
  assert.match(text(old.el('talkBar')), /Not sent to AI yet/);

  const t = await setup({ caps: { conceptPick: true } });
  const picks = () => t.calls.filter((c) => c.method === 'setPick').map((c) => c.params);
  const rev = await t.w.latest();
  // 고르기 전에는 보내는 칸을 숨기고, 고르기만 해도 AI 가 읽는다는 것은 [도구 설명] 에 적는다
  assert.equal(t.el('talkBar').hidden, true);
  t.byAria(t.el('bar'), 'Tool help').handlers.get('click')!({});
  assert.match(text(t.el('stageNote')), /Even if you only select, AI reads it when you talk in the chat\. To tell a waiting AI right away, send it from that box\. With the mark pen you can draw marks over the picture to show AI what you mean\. Marks go with your selection and are not part of the picture\.$/);
  assert.equal(picks().length, 0, '고른 것이 없을 때는 알릴 것이 없다');
  // 고르면 shareSelection 에 넣는 것에서 role 과 said 를 뺀 모양으로 알린다
  t.run(`selectPart('pt5', 'pt5')`);
  await t.settle();
  assert.deepEqual(picks(), [{ base: rev, payload: { format: 'aic.svg/selection-1', rev, kind: 'part', part: 'pt5', groups: ['pt3'], labels: { pt5: '안쪽 불꽃(path)', pt3: '불꽃(group)' } }, records: ['pt5', 'pt3'] }]);
  assert.match(text(t.el('talkBar')), /Selection: 안쪽 불꽃 \(pt5\) AI reads this when you talk in the chat\. To tell a waiting AI right away, click \[Send to AI\]\. The message can be empty\./);
  // Shift 로 더하면 여럿으로 다시 알린다
  findAll(t.el('side'), (x) => x.attrs.get('data-part') === 'pt8')[0].handlers.get('click')!({ shiftKey: true });
  await t.settle();
  assert.equal(picks().length, 2);
  assert.deepEqual(picks()[1].payload.parts, ['pt5', 'pt8']);
  assert.deepEqual(picks()[1].records, ['pt5', 'pt8']);
  // 다시 읽어 그린 기준만 바뀌면 다시 알리지 않는다(고른 때가 새로 적히지 않게)
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'part.set', input: { part: 'pt6', fill: '#000000' } }]));
  await t.run('refresh()');
  await t.settle();
  assert.equal(picks().length, 2);
  // 다시 읽으며 고른 것이 달라지면(지워진 부품이 빠짐) 지금 그린 기준으로 다시 알린다
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'part.remove', input: { part: 'pt8' } }]));
  await t.run('refresh()');
  await t.settle();
  assert.equal(picks().length, 3);
  assert.equal(picks()[2].payload.part, 'pt5');
  assert.equal(picks()[2].base, await t.w.latest());
  // 영역과 점도 알린다
  t.run(`selectArea({ x: 8, y: 8, w: 32, h: 22 })`);
  await t.settle();
  assert.equal(picks()[3].payload.kind, 'area');
  // 선택을 보내면 코어가 고른 것을 지우므로 따로 null 을 보내지 않고, 보낸 선택은 다시 알리지 않는다
  await t.press(t.el('talkBar'), 'Send to AI');
  assert.equal(picks().length, 4);
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'part.set', input: { part: 'pt6', fill: '#111111' } }]));
  await t.run('refresh()');
  await t.settle();
  assert.equal(picks().length, 4);
  // 보낸 뒤 Esc 로 풀어도 코어에는 이미 없으므로 알리지 않는다. 새로 고르면 알리고, 풀면 null 로 지운다
  t.el('stage').handlers.get('keydown')!({ key: 'Escape', preventDefault() {} });
  await t.settle();
  assert.equal(picks().length, 4);
  t.run(`selectPoint(32, 24)`);
  await t.settle();
  assert.equal(picks()[4].payload.kind, 'point');
  t.el('stage').handlers.get('keydown')!({ key: 'Escape', preventDefault() {} });
  await t.settle();
  assert.equal(picks().length, 6);
  assert.equal(picks()[5], null);
  // 보기만 하는 화면에서는 알리지 않는다
  const ro = await setup({ caps: { conceptPick: true, edit: false } });
  ro.run(`selectPart('pt5', 'pt5')`);
  await ro.settle();
  assert.equal(ro.calls.filter((c) => c.method === 'setPick').length, 0);
});

test('PNG 저장: 코어가 png 를 밝힐 때만 보이고, 고른 크기를 scale 이나 size 로 saveOutput 에 보낸다', async () => {
  const group = (x: { el: (id: string) => FakeEl }) => findAll(x.el('bar'), (e) => e.attrs.get('aria-label') === 'Save as PNG')[0];
  const off = await setup({ caps: { output: ['html', 'svg'] } });
  assert.equal(group(off).hidden, true, 'png 를 밝히지 않는 코어에서는 보이지 않는다');
  const t = await setup({ caps: { output: ['html', 'svg', 'png'] } });
  assert.equal(group(t).hidden, false);
  const size = t.byAria(t.el('bar'), 'PNG size');
  assert.deepEqual(size.children.map((o) => [(o as FakeEl).value, text(o)]), [
    ['scale:1', '64×64 (original size)'], ['scale:2', '128×128 (2×)'], ['scale:4', '256×256 (4×)'], ['scale:8', '512×512 (8×)'],
    ['size:256', 'long side 256'], ['size:512', 'long side 512'], ['size:1024', 'long side 1024'],
  ]);
  assert.equal(size.value, 'size:512', '작은 아이콘은 처음에 긴 변 512 를 고른다');
  await t.press(t.el('bar'), 'Save as PNG');
  const saves = () => t.calls.filter((c) => c.method === 'saveOutput').map((c) => c.params);
  assert.deepEqual(saves().at(-1), { base: await t.w.latest(), format: 'png', size: 512 });
  assert.match(t.el('toast').textContent, /Saved: icon-512x512\.png \(512×512\)/);
  size.handlers.get('change')!({ target: { value: 'scale:4' } });
  await t.press(t.el('bar'), 'Save as PNG');
  assert.deepEqual(saves().at(-1), { base: await t.w.latest(), format: 'png', scale: 4 });
  // 큰 그림: 처음에는 원래 크기를 고르고, 4096 을 넘는 배수는 뺀다
  const big = await setup({ start: 'scene', caps: { output: ['html', 'svg', 'png'] } });
  const bigSize = big.byAria(big.el('bar'), 'PNG size');
  assert.deepEqual(bigSize.children.map((o) => (o as FakeEl).value), ['scale:1', 'scale:2', 'scale:4', 'scale:8', 'size:256', 'size:512', 'size:1024']);
  assert.equal(bigSize.value, 'scale:1');
  assert.deepEqual(big.get(`(() => { const keep = data.canvas; data.canvas = { ...keep, width: 2048, height: 1024 }; const v = pngOptions().map((o) => o.value); data.canvas = keep; return v; })()`), ['scale:1', 'scale:2', 'size:256', 'size:512', 'size:1024']);
});

test('옮기기: 맨 위 부품은 끈 거리를 더하고, 돌리고 키운 묶음 안의 부품은 묶음의 배치를 거꾸로 적용해 그림에서 끈 만큼 옮긴다', async () => {
  const t = await setup();
  const box0 = (await t.screen()).parts.find((p) => p.id === 'pt6')!.box!;
  assert.deepEqual(t.get(`moveFor('pt6', 5, -7.25)`), [5, -7.25]);
  t.run(`sendMove('pt6', 5, -7.25)`);
  await t.settle();
  assert.deepEqual(t.ops().at(-1)!.params.steps, [{ op: 'part.place', input: { part: 'pt6', move: [5, -7.25] } }]);
  const box1 = (await t.screen()).parts.find((p) => p.id === 'pt6')!.box!;
  assert.ok(Math.abs(box1.x - box0.x - 5) < 1e-6 && Math.abs(box1.y - box0.y + 7.25) < 1e-6);
  // 다시 끌면 지금 move 에 더한다(move 는 정하는 값이다)
  t.run(`sendMove('pt6', 1, 1)`);
  await t.settle();
  assert.deepEqual(t.ops().at(-1)!.params.steps[0].input.move, [6, -6.25]);

  // 묶음 안의 부품: 불꽃 묶음을 돌리고 가로세로 다르게 키운 뒤, 안쪽 불꽃을 그림에서 (3, -2) 옮긴다. 묶음 둘을 겹쳐도 같다
  ok(await t.w.apply(t.w.human, await t.w.latest(), [
    { op: 'part.group', as: '$겉', input: { parts: ['pt3'], name: '겉 묶음' } },
    { op: 'part.place', input: { part: '$겉', rotate: -20, scale: 1.3 } },
    { op: 'part.place', input: { part: 'pt3', rotate: 30, scale: [1.5, 0.8] } },
    { op: 'part.place', input: { part: 'pt5', rotate: 10 } },
  ]));
  await t.run('refresh()');
  await t.settle();
  const before = (await t.screen()).parts.find((p) => p.id === 'pt5')!;
  const move = t.get(`moveFor('pt5', 3, -2)`) as [number, number];
  assert.ok(Math.abs(move[0] - before.place.move[0] - 3) > 0.5, '그림에서 끈 거리와 move 값이 다르다');
  t.run(`sendMove('pt5', 3, -2)`);
  await t.settle();
  assert.deepEqual(t.ops().at(-1)!.params.steps, [{ op: 'part.place', input: { part: 'pt5', move } }]);
  const after = (await t.screen()).parts.find((p) => p.id === 'pt5')!;
  assert.ok(Math.abs(after.box!.x - before.box!.x - 3) < 0.005, `x ${after.box!.x - before.box!.x}`);
  assert.ok(Math.abs(after.box!.y - before.box!.y + 2) < 0.005, `y ${after.box!.y - before.box!.y}`);
  assert.ok(Math.abs(after.box!.w - before.box!.w) < 0.002 && Math.abs(after.box!.h - before.box!.h) < 0.002, '모양은 그대로다');
  assert.deepEqual(after.place.pivot, before.place.pivot, '기준점은 그대로다');
});

test('색: 고른 도형의 채움과 선을 바꾸고, 투명도는 지키며, 묶음과 선의 채움은 끄고, 틀린 색은 논리의 거절 문장을 보인다', async () => {
  const t = await setup();
  const fillIn = () => t.byAria(t.el('bar'), 'Choose fill color');
  assert.ok(fillIn().attrs.has('disabled'), '고른 것이 없으면 끈다');
  t.run(`selectPart('pt8', 'pt8')`);
  assert.ok(!fillIn().attrs.has('disabled'));
  assert.equal(fillIn().value, '#81d4fa');
  await fillIn().handlers.get('change')!({ target: { value: '#ff0000' } });
  await t.settle();
  assert.deepEqual(t.ops().at(-1)!.params.steps, [{ op: 'part.set', input: { part: 'pt8', fill: '#ff0000' } }]);
  // 투명도가 있는 색은 고른 색 뒤에 원래 투명도를 붙인다
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'part.set', input: { part: 'pt8', fill: '#11223380' } }]));
  await t.run('refresh()');
  await t.settle();
  await fillIn().handlers.get('change')!({ target: { value: '#00ff00' } });
  await t.settle();
  assert.deepEqual(t.ops().at(-1)!.params.steps, [{ op: 'part.set', input: { part: 'pt8', fill: '#00ff0080' } }]);
  // 옆 칸: 선 색을 적어 바꾸고, none 으로 없앤다
  t.type(t.el('side'), 'Stroke color', '#123456');
  await t.press(t.el('side'), 'Change color');
  assert.deepEqual(t.ops().at(-1)!.params.steps, [{ op: 'part.set', input: { part: 'pt8', stroke: '#123456' } }]);
  t.type(t.el('side'), 'Stroke color', 'none');
  await t.press(t.el('side'), 'Change color');
  assert.deepEqual(t.ops().at(-1)!.params.steps, [{ op: 'part.set', input: { part: 'pt8', stroke: 'none' } }]);
  // 틀린 색은 논리가 거절하고, 그 문장을 그대로 보인다
  t.type(t.el('side'), 'Fill color', 'red');
  await t.press(t.el('side'), 'Change color');
  assert.match(t.el('toast').textContent, /fill must be a color like #rgb, #rrggbb or #rrggbbaa, or no color \("none" or null\)\. Color names \(like red\) are not accepted/);
  assert.equal(t.ops().at(-1)!.params.steps[0].input.fill, 'red', '화면은 거르지 않고 논리에 맡긴다');
  // 묶음에는 색이 없다
  t.run(`selectPart('pt11', 'pt11')`);
  assert.ok(fillIn().attrs.has('disabled'));
  assert.match(fillIn().attrs.get('title')!, /Groups have no color/);
  assert.equal(t.el('side').children.some((c) => c instanceof FakeEl && c.attrs.get('data-sec') === 'color' && !c.hidden), false);
  // 선(line)에는 채움이 없다
  t.run(`selectPart('pt12', 'pt12')`);
  assert.ok(fillIn().attrs.has('disabled'));
  assert.ok(!t.byAria(t.el('bar'), 'Choose stroke color').attrs.has('disabled'));
});

test('이름 붙여 남기기: 부품은 part.set 의 name, 영역과 점은 이름표 node 를 남기고 겹쳐 보기와 node 목록에 보인다', async () => {
  const t = await setup();
  t.run(`selectPart('pt8', 'pt8')`);
  assert.equal(t.byAria(t.el('side'), 'Name to keep').value, '창문', '부품의 지금 이름을 채워 둔다');
  t.type(t.el('side'), 'Name to keep', '  ');
  await t.press(t.el('side'), 'Name and keep');
  assert.equal(t.ops().length, 0, '빈 이름은 보내지 않는다');
  t.type(t.el('side'), 'Name to keep', '둥근 창');
  await t.press(t.el('side'), 'Name and keep');
  assert.deepEqual(t.ops().at(-1)!.params.steps, [{ op: 'part.set', input: { part: 'pt8', name: '둥근 창' } }]);
  t.run(`selectArea({ x: 4, y: 4, w: 16, h: 16 })`);
  assert.equal(t.byAria(t.el('side'), 'Name to keep').value, '');
  t.type(t.el('side'), 'Name to keep', '반짝이는 곳');
  await t.press(t.el('side'), 'Name and keep');
  assert.deepEqual(t.ops().at(-1)!.params.steps, [{ op: 'node.add', input: { name: '반짝이는 곳', use: 'label', region: { x: 4, y: 4, w: 16, h: 16 } } }]);
  t.run(`selectPoint(52, 50)`);
  t.type(t.el('side'), 'Name to keep', '날개 끝');
  await t.press(t.el('side'), 'Name and keep');
  assert.deepEqual(t.ops().at(-1)!.params.steps, [{ op: 'node.add', input: { name: '날개 끝', use: 'label', point: { x: 52, y: 50 } } }]);
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'node.add', input: { name: '불꽃 자리', use: 'goal', piece: 'q.4.3' } }]));
  await t.run('refresh()');
  await t.settle();
  const marks = findAll(t.el('overlay'), (e) => (e.attrs.get('class') ?? '').startsWith('ov-node'));
  assert.deepEqual(marks.map((m) => m.attrs.get('class')), ['ov-node label', 'ov-node label', 'ov-node goal']);
  // 조각 node 는 그 조각의 칸에 그린다
  const goal = marks[2];
  const z = t.get('view.zoom') as number;
  const vx = t.get('view.x') as number;
  const vy = t.get('view.y') as number;
  assert.ok(Math.abs((Number(goal.attrs.get('x')) - vx) / z - 32) < 1e-9 && Math.abs((Number(goal.attrs.get('y')) - vy) / z - 48) < 1e-9, 'q.4.3 은 (32, 48) 에서 시작한다');
  assert.ok(Math.abs(Number(goal.attrs.get('width')) / z - 16) < 1e-9 && Math.abs(Number(goal.attrs.get('height')) / z - 16) < 1e-9);
  assert.match(text(t.el('side')), /Nodes \(3\)Label 반짝이는 곳nd1, area 4, 4 \/ 16×16DeleteLabel 날개 끝nd2, point 52, 50DeleteTarget shape 불꽃 자리nd3, piece q\.4\.3Delete/);
  // node 를 누르면 그곳을 보이고, 지우기는 node.remove 를 보낸다
  await t.press(t.el('side'), 'Target shape 불꽃 자리nd3, piece q.4.3');
  assert.equal(t.get('focusNode'), 'nd3');
  assert.ok((t.get('view.zoom') as number) > z, '조각 칸이 크게 보이게 확대한다');
  const del = findAll(t.el('side'), (e) => e.attrs.get('aria-label') === 'Delete node 불꽃 자리')[0];
  del.handlers.get('click')!({});
  await t.settle();
  assert.deepEqual(t.ops().at(-1)!.params.steps, [{ op: 'node.remove', input: { node: 'nd3' } }]);
});

test('조각 격자: 칸의 위치와 id 가 image-quad 의 pieceRect 와 같고, 칸이 작으면 id 를 적지 않는다', async () => {
  for (const sample of ['icon', 'scene'] as const) {
    const t = await setup({ start: sample });
    const c = t.data().canvas!;
    const grid = makeGrid(c.width, c.height, c.minPieceSide);
    assert.equal(grid.depth, c.depth);
    for (let level = 0; level <= c.depth; level += 1) {
      const cells = t.get(`pieceCells(${level})`) as Array<{ id: string; x: number; y: number; w: number; h: number }>;
      assert.equal(cells.length, 4 ** level);
      for (const cell of cells) assert.deepEqual({ x: cell.x, y: cell.y, w: cell.w, h: cell.h }, pieceRect(grid, cell.id), `${sample} ${cell.id}`);
      for (const cell of cells) assert.deepEqual(t.get(`pieceRectOf(${JSON.stringify(cell.id)})`), pieceRect(grid, cell.id));
    }
    assert.equal(t.get(`pieceRectOf('q.1.1.1.1.1.1.1.1')`), null, '이 그림에 없는 단계');
  }
  const t = await setup({ start: 'scene' });
  const labels = () => findAll(t.el('overlay'), (e) => e.attrs.has('data-piece')).map((e) => e.attrs.get('data-piece'));
  t.run(`grid.on = true; grid.level = 2; view.zoom = 1; view.x = 0; view.y = 0; drawOverlay()`);
  assert.equal(labels().length, 16);
  t.run(`grid.level = 6; drawOverlay()`);
  assert.equal(labels().length, 0, '512 그림의 단계 6 칸은 8 화면 픽셀이라 id 를 적지 않는다');
  t.run(`view.zoom = 8; drawOverlay()`);
  assert.equal(labels().length, 0, '칸이 64 화면 픽셀이면 q.1.1.1.1.1.1 이 들어가지 않는다');
  t.run(`view.zoom = 12; drawOverlay()`);
  const shown = labels();
  // 칸 하나가 96 화면 픽셀이라 800×600 그림 칸에는 가로 9칸, 세로 7칸이 보인다
  assert.equal(shown.length, 9 * 7, '확대하면 보이는 칸에만 적는다');
  assert.equal(shown[0], 'q.1.1.1.1.1.1');
});

test('바뀜(change) 뒤에도 확대, 이동, 고른 것, 격자 단계를 지키고, 고른 부품이 지워지면 고른 것을 푼다', async () => {
  const t = await setup();
  t.run(`zoomAt(2, 100, 100); grid.on = true; grid.level = 2; selectPart('pt5', 'pt5')`);
  const v0 = t.get('({ zoom: view.zoom, x: view.x, y: view.y, auto: view.auto })');
  assert.equal(v0.auto, false);
  const rev0 = t.get('selection.rev');
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'part.set', input: { part: 'pt8', fill: '#000000' } }]));
  await t.run('refresh()');
  await t.settle();
  assert.deepEqual(t.get('({ zoom: view.zoom, x: view.x, y: view.y, auto: view.auto })'), v0);
  assert.deepEqual(t.get('[grid.on, grid.level]'), [true, 2]);
  assert.equal(t.get('selection.part'), 'pt5');
  assert.equal(t.get('selection.hit'), 'pt5');
  assert.notEqual(t.get('selection.rev'), rev0);
  assert.equal(t.get('selection.rev'), await t.w.latest(), '보낼 기준은 지금 그린 revision 이다');
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'part.remove', input: { part: 'pt3' } }]));
  await t.run('refresh()');
  await t.settle();
  assert.equal(t.get('selection'), null, '고른 부품이 묶음째 지워졌다');
  assert.match(t.el('toast').textContent, /The selected part was deleted, so the selection was cleared/);
  // 끄는 중에 온 바뀜은 끝난 뒤 읽는다(plugin-guide 4.7절)
  const reads = () => t.calls.filter((c) => c.method === 'readConcept').length;
  const n0 = reads();
  t.run(`drag = { type: 'pan', start: { cx: 0, cy: 0, p: { x: 0, y: 0 } }, vx: view.x, vy: view.y, moved: false }`);
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'part.set', input: { part: 'pt8', fill: '#ffffff' } }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  assert.equal(reads(), n0, '끄는 동안에는 읽지 않는다');
  t.run(`endDrag({ pointerId: 1 })`);
  await t.settle();
  assert.equal(reads(), n0 + 1, '끝나면 한 번 읽는다');
  assert.equal(t.data().parts.find((p) => p.id === 'pt8')!.fill, '#ffffff');
});

test('간단한 화면: 위쪽 줄은 아이콘이고, 오른쪽 칸은 숨긴 채 시작해 버튼으로 열며, 조각 격자와 저장은 메뉴 안에 있다', async () => {
  const t = await setup({ caps: { output: ['html', 'svg', 'png'] } });
  const bar = t.el('bar');
  const click = (e: FakeEl) => { void e.handlers.get('click')!({}); };
  // 도구 넷은 글자 없는 아이콘 버튼이다. 이름은 aria-label 에, 하는 일은 title 에 있다
  const tools = ['Select', 'Point', 'Move parts', 'Pan'].map((name) => t.byAria(bar, name));
  assert.deepEqual(tools.map((b) => [b.tag, text(b), b.className, findAll(b, (e) => e.tag === 'svg').length]), tools.map(() => ['button', '', 'btn icon', 1]));
  assert.match(tools[0].attrs.get('title')!, /^Select: Click a part to select its outermost group first/);
  assert.match(tools[3].attrs.get('title')!, /^Pan: Drag to move the view\.$/);
  assert.deepEqual(tools.map((b) => b.attrs.get('aria-pressed')), ['true', 'false', 'false', 'false']);
  click(tools[1]);
  assert.equal(t.get('tool'), 'point');
  assert.deepEqual(tools.map((b) => b.attrs.get('aria-pressed')), ['false', 'true', 'false', 'false']);
  assert.equal(text(bar).includes('Tool'), false, '위쪽 줄에 늘 보이는 설명 글이 없다');
  // 한눈에 보여야 하는 것은 숨기지 않는다: 그림의 크기는 오른쪽 칸을 열지 않아도 위쪽 줄에 보인다
  assert.equal(text(t.byAria(bar, 'Picture size')), '64×64');
  assert.equal(t.byAria(bar, 'Picture size').attrs.get('title'), 'Picture size 64×64, 13 parts, 0 nodes');
  // 오른쪽 칸은 숨긴 채 시작하고, 그림을 고른다고 저절로 열리지 않는다
  const side = t.byAria(bar, 'Parts and info');
  assert.equal(t.el('side').hidden, true);
  assert.equal(t.el('main').attrs.get('data-side'), 'closed');
  assert.equal(side.attrs.get('aria-pressed'), 'false');
  t.run(`selectPart('pt8', 'pt8')`);
  assert.equal(t.el('side').hidden, true);
  assert.equal(t.el('talkBar').hidden, false, '무엇을 골랐는지는 보내는 칸이 말한다');
  click(side);
  assert.equal(t.el('side').hidden, false);
  assert.equal(t.el('main').attrs.get('data-side'), 'open');
  assert.equal(side.attrs.get('aria-pressed'), 'true');
  assert.match(text(t.el('side')), /Selected partPart창문 \(pt8\)/);
  click(side);
  assert.equal(t.el('side').hidden, true);
  assert.equal(side.attrs.get('aria-pressed'), 'false');
  // 조각 격자와 node 보기는 [보기] 메뉴에, 저장은 [저장] 메뉴에 있다. 메뉴는 닫힌 채 시작하고 한 번에 하나만 열린다
  const panel = (name: string) => t.byAria(bar, `${name} menu`);
  assert.equal(panel('View').hidden, true);
  assert.equal(panel('Save').hidden, true);
  assert.ok(t.byAria(panel('View'), 'Piece grid level'));
  assert.match(text(panel('View')), /Piece grid.*Show nodes/);
  assert.ok(t.byAria(panel('Save'), 'PNG size'));
  assert.equal(findAll(panel('Save'), (e) => e.tag === 'button').map(text).join(), 'Save as SVG file,Save as PNG');
  click(t.byAria(bar, 'View'));
  assert.deepEqual([panel('View').hidden, panel('Save').hidden, t.byAria(bar, 'View').attrs.get('aria-expanded')], [false, true, 'true']);
  click(t.byAria(bar, 'Save'));
  assert.deepEqual([panel('View').hidden, panel('Save').hidden, t.byAria(bar, 'View').attrs.get('aria-expanded'), t.byAria(bar, 'Save').attrs.get('aria-expanded')], [true, false, 'false', 'true']);
  // 저장을 누르면 메뉴를 닫는다. 같은 버튼을 다시 눌러도 닫는다
  await t.press(bar, 'Save as SVG file');
  assert.equal(panel('Save').hidden, true);
  assert.equal(t.calls.filter((c) => c.method === 'saveOutput').length, 1);
  click(t.byAria(bar, 'View'));
  click(t.byAria(bar, 'View'));
  assert.equal(panel('View').hidden, true);
});

test('저장: 출력 형식에 svg 가 없으면 끄고 이유를 보이며, 있으면 saveOutput 에 format svg 를 보낸다', async () => {
  const off = await setup();
  const save = (t: Awaited<ReturnType<typeof setup>>) => findAll(t.el('bar'), (e) => e.tag === 'button' && text(e) === 'Save as SVG file')[0];
  assert.ok(save(off).attrs.has('disabled'));
  assert.match(text(off.el('bar')), /This core version cannot save SVG files yet/);
  const on = await setup({ caps: { output: ['html', 'svg'] } });
  assert.ok(!save(on).attrs.has('disabled'));
  assert.doesNotMatch(text(on.el('bar')), /cannot save SVG files yet/);
  await on.press(on.el('bar'), 'Save as SVG file');
  const call = on.calls.find((c) => c.method === 'saveOutput')!;
  assert.deepEqual(call.params, { base: await on.w.latest(), format: 'svg' });
  assert.match(on.el('toast').textContent, /Saved: icon\.svg/);
});

test('편집 권한이 없으면 고치는 버튼을 끄고 숨긴다', async () => {
  const t = await setup({ caps: { edit: false, conceptSelection: false } });
  const move = t.byAria(t.el('bar'), 'Move parts');
  assert.ok(move.attrs.has('disabled'));
  assert.equal(move.attrs.get('title'), 'Move parts: Parts cannot be moved on a view-only screen.');
  // 옆 칸을 닫아 두어도 보기만 하는 화면인 것을 위쪽 줄에서 안다
  assert.equal(findAll(t.el('bar'), (e) => e.tag === 'span' && text(e) === 'View only')[0].hidden, false);
  t.run(`setTool('move')`);
  assert.equal(t.get('tool'), 'select');
  t.run(`selectPart('pt8', 'pt8')`);
  const visible = (k: string) => t.el('side').children.some((c) => c instanceof FakeEl && c.attrs.get('data-sec') === k && !c.hidden);
  assert.equal(visible('name'), false);
  assert.equal(visible('color'), false);
  assert.ok(t.byAria(t.el('bar'), 'Choose fill color').attrs.has('disabled'));
  // 보낼 수 없는 화면에서는 보내는 칸을 띄우지 않고, 그림도 그 칸이 뜰 곳을 비우지 않고 칸 전체에 맞춘다
  assert.equal(t.el('talkBar').hidden, true);
  assert.equal(findAll(t.el('talkBar'), (e) => e.tag === 'button').length, 0);
  assert.equal(t.get('view.zoom'), 8.375);
  t.byAria(t.el('bar'), 'Tool help').handlers.get('click')!({});
  assert.match(text(t.el('stageNote')), /On a view-only screen, the selection is not sent to AI\.$/);
  assert.match(text(t.el('side')), /This is a view-only screen/);
  assert.equal(findAll(t.el('side'), (e) => e.tag === 'button' && text(e) === 'Delete').length, 0);
  // 그림이 없을 때 시작 버튼도 없다
  const empty = await setup({ start: null, caps: { edit: false } });
  assert.equal(findAll(empty.el('startView'), (e) => e.tag === 'button').length, 0);
  assert.match(text(empty.el('startView')), /This is a view-only screen, so you cannot start one here/);
});

test('언어: 호스트가 language ko 를 주면 화면 글은 한국어이고, canvas.start 의 reason 과 AI 에게 가는 선택 내용은 영어 그대로다', async () => {
  // 시작 화면: 버튼과 안내는 한국어, 샘플 제목과 소개는 논리가 준 영어 그대로다
  const s = await setup({ start: null, caps: { language: 'ko' } });
  const start = s.el('startView');
  assert.match(text(start), /^그림 시작그림이 아직 없습니다\./);
  assert.match(text(start), /Rocket icon[\s\S]*64×64, 부품 13개, 샘플 id icon, 버전 \d+/);
  assert.match(text(start), /빈 그림빈 그림에서 시작해 AI 에게 그려 달라고 합니다/);
  assert.equal(findAll(start, (e) => e.tag === 'button' && text(e) === 'Start with this sample').length, 0);
  await s.press(findAll(start, (e) => e.className === 'card' && text(e).startsWith('Yard with a cat'))[0], '이 샘플로 시작');
  assert.deepEqual(s.ops()[0].params.steps, [{ op: 'canvas.start', input: { sample: 'scene', reason: 'The person chose sample scene (Yard with a cat) on the screen' } }]);
  const blank = await setup({ start: null, caps: { language: 'ko' } });
  const card = findAll(blank.el('startView'), (e) => e.className === 'card' && text(e).startsWith('빈 그림'))[0];
  blank.type(card, '너비', '0');
  await blank.press(card, '빈 그림으로 시작');
  assert.equal(blank.el('toast').textContent, '너비와 높이는 1 에서 4096 사이의 정수로 적습니다');
  blank.type(card, '너비', '24');
  await blank.press(card, '빈 그림으로 시작');
  assert.equal(blank.ops()[0].params.steps[0].input.reason, 'The person chose an empty picture 24×64 on the screen');

  // 그림이 있는 화면: 위쪽 줄, 고정된 aria-label, 보내는 칸, 옆 칸이 한국어다
  const t = await setup({ caps: { language: 'ko', output: ['html', 'svg', 'png'] } });
  const bar = t.el('bar');
  for (const name of ['고르기', '점', '부품 옮기기', '화면 이동', '화면에 맞춤', '도구 설명', '부품과 정보', '보기', '저장', '채움 색 고르기', '그림 크기']) assert.ok(t.byAria(bar, name), `${name} 이 위쪽 줄에 있다`);
  assert.equal(t.byAria(bar, 'Select'), undefined);
  assert.match(t.byAria(bar, '고르기').attrs.get('title')!, /^고르기: 부품을 누르면 맨 바깥 묶음부터 고르고/);
  assert.equal(t.byAria(bar, '그림 크기').attrs.get('title'), '그림 크기 64×64, 부품 13개, node 0개');
  assert.ok(t.byAria(bar, '보기 메뉴') && t.byAria(bar, '저장 메뉴'));
  assert.deepEqual(t.byAria(bar, 'PNG 크기').children.map((o) => text(o)).slice(0, 2), ['64×64 (원래 크기)', '128×128 (2배)']);
  assert.deepEqual(['stage', 'talkBar', 'side'].map((id) => t.el(id).attrs.get('aria-label')), ['그림', '고른 것을 AI 에게 보내기', '부품과 정보']);
  t.run(`selectPart('pt5', 'pt5')`);
  const talk = t.el('talkBar');
  assert.equal(talk.hidden, false);
  assert.ok(findAll(talk, (e) => e.tag === 'button' && text(e) === 'AI 에게 보내기').length === 1, '보내기 버튼이 한국어다');
  assert.ok(t.byAria(talk, '고른 것 풀기'));
  assert.match(text(talk), /^고른 것: 안쪽 불꽃 \(pt5\) 아직 AI 에게 보내지 않았습니다\. 말은 비워도 됩니다\./);
  t.type(talk, '이 선택에 대해 할 말', '이것만 빨갛게');
  await t.press(talk, 'AI 에게 보내기');
  const shared = t.lastShare();
  assert.deepEqual(shared.payload.labels, { pt5: '안쪽 불꽃(path)', pt3: '불꽃(group)' }, 'AI 에게 가는 낱말은 영어 그대로다');
  assert.equal(t.el('toast').textContent, '선택 sel1 과 말을 AI 에게 보냈습니다');
  assert.match(text(talk), /^AI 에게 보냈습니다\(선택 sel1\) 안쪽 불꽃 \(pt5\), 말 "이것만 빨갛게"\. AI 가 이 선택을 읽고 일합니다\./);
  t.byAria(bar, '부품과 정보').handlers.get('click')!({});
  t.run(`selectPart('pt8', 'pt8')`);
  assert.match(text(t.el('side')), /고른 부품부품창문 \(pt8\)종류원영역27\.5, 19\.5 \/ 9×9조각q 에 통째로 들어갑니다색채움 #81d4fa, 선 없음/);
  assert.match(text(t.el('side')), /부품 목록 \(13개\)/);
  t.run(`selectArea({ x: 8, y: 8, w: 32, h: 22 })`);
  assert.match(text(t.el('side')), /고른 영역영역8, 8 \/ 32×22조각q 이 이 영역을 통째로 담습니다걸친 도형6개, 아래에 깔린 것부터/);
  assert.match(text(talk), /^고른 것: 영역 8, 8 \/ 32×22/);
  // 논리가 준 거절 문장은 영어 그대로 보인다
  t.run(`selectPart('pt8', 'pt8')`);
  t.type(t.el('side'), '채움 색', 'red');
  await t.press(t.el('side'), '색 바꾸기');
  assert.match(t.el('toast').textContent, /Color names \(like red\) are not accepted/);

  // 언어가 없거나 ko 가 아니면 영어다
  for (const caps of [{}, { language: 'en' }, { language: 'fr' }]) {
    const e = await setup({ caps });
    assert.equal(e.el('stage').attrs.get('aria-label'), 'Picture');
    assert.ok(e.byAria(e.el('bar'), 'Select'));
    e.run(`selectPart('pt5', 'pt5')`);
    assert.equal(findAll(e.el('talkBar'), (x) => x.tag === 'button' && text(x) === 'Send to AI').length, 1);
  }
});

test('부품 2,000개: 부품 목록은 보이는 줄만 만든다', async () => {
  const t = await setup({ big: true });
  const rows = findAll(t.el('side'), (e) => e.attrs.get('role') === 'treeitem');
  assert.equal(t.data().parts.length, 2000);
  assert.ok(rows.length > 10 && rows.length < 40, `줄 요소 ${rows.length}개`);
  t.run(`sec.tree.scrollTop = 26 * 1500; renderRows()`);
  const after = findAll(t.el('side'), (e) => e.attrs.get('role') === 'treeitem');
  assert.ok(after.length < 40);
  assert.ok(Number(after[0].attrs.get('style')!.match(/top:(\d+)px/)![1]) >= 26 * 1490);
});

test('그리기 전에 거르기: 그리는 태그 밖의 요소와 on 속성, href, style 을 지운다', async () => {
  const t = await setup();
  const root = new FakeEl('svg');
  const bad = new FakeEl('script');
  const obj = new FakeEl('foreignObject');
  const ok1 = new FakeEl('rect');
  ok1.setAttribute('id', 'pt1');
  ok1.setAttribute('onclick', 'x');
  ok1.setAttribute('xlink:href', 'http://a');
  ok1.setAttribute('style', 'fill:url(http://a)');
  root.setAttribute('onload', 'x');
  root.querySelectorAll = () => [bad, obj, ok1];
  t.run('globalThis').__probe = root;
  t.run('sanitizeSvg(globalThis.__probe)');
  assert.equal(bad.removed, true);
  assert.equal(obj.removed, true);
  assert.equal(ok1.removed, false);
  assert.deepEqual([...ok1.attrs.keys()], ['id']);
  assert.deepEqual([...root.attrs.keys()], []);
});

// ---- mark pen (packages/mark-pen) ----

/** The mark pen's layer in the picture panel, and helpers that press on it at picture positions. */
function penKit(t: Awaited<ReturnType<typeof setup>>) {
  const layer = findAll(t.el('stage'), (e) => e.attrs.get('data-mark-pen') === 'layer')[0];
  assert.ok(layer, 'the pen has its own layer in the picture panel');
  // the fake panel sits at the top left of the page, so a picture point is at zoom times its position
  const ev = (x: number, y: number, more: Record<string, unknown> = {}) => {
    const z = t.get('view.zoom') as number;
    return { clientX: x * z, clientY: y * z, button: 0, pointerId: 1, preventDefault() {}, stopPropagation() {}, ...more };
  };
  const fire = (type: string, e: unknown) => layer.handlers.get(type)!(e);
  const drag = async (pts: Array<[number, number]>) => {
    fire('pointerdown', ev(...pts[0]));
    for (const p of pts.slice(1)) fire('pointermove', ev(...p));
    fire('pointerup', ev(...pts[pts.length - 1]));
    await t.settle();
  };
  const click = async (x: number, y: number) => {
    fire('pointerdown', ev(x, y));
    fire('pointerup', ev(x, y));
    await t.settle();
  };
  const key = async (k: string) => { t.run(`pen.handleKey({ key: ${JSON.stringify(k)}, target: null })`); await t.settle(); };
  const button = () => t.byAria(t.el('bar'), 'Mark pen');
  const marks = () => t.get('pen.marks()') as any[];
  const line = (n: number) => {
    const g = findAll(layer, (e) => e.attrs.get('data-mark') === String(n))[0];
    return findAll(g, (e) => e.attrs.has('data-mark-line'))[0].attrs.get('points')!.split(' ').map((s) => s.split(',').map(Number));
  };
  return { layer, ev, drag, click, key, button, marks, line };
}

test('mark pen: the text between mark-pen:begin and mark-pen:end is packages/mark-pen/src/mark-pen.js word for word', () => {
  const part = (s: string) => s.slice(s.indexOf('// mark-pen:begin'), s.indexOf('// mark-pen:end'));
  const src = fs.readFileSync(new URL('../../mark-pen/src/mark-pen.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(part(src).includes('function createMarkPen'));
  assert.equal(part(html.replace(/\r\n/g, '\n')), part(src));
});

test('mark pen: one pen drag and one line of three points make one mark each, Esc drops only the line being drawn, and no operation is sent', async () => {
  const t = await setup();
  const k = penKit(t);
  const ops = t.ops().length;
  k.button().handlers.get('click')!({});
  assert.deepEqual([t.get('pen.isOn()'), k.button().attrs.get('aria-pressed')], [true, 'true']);
  await k.drag([[10, 10], [14, 12], [18, 16], [24, 24]]);
  assert.equal(t.get('pen.count()'), 1);
  await t.press(t.el('bar'), 'Lines');
  await k.click(8, 40);
  await k.click(30, 40);
  await k.click(30, 52);
  assert.equal(t.get('pen.drawing()'), true);
  await k.key('Escape');
  assert.deepEqual([t.get('pen.drawing()'), t.get('pen.count()'), t.get('pen.isOn()')], [false, 1, true], 'Esc dropped the line being drawn only');
  await k.click(8, 40);
  await k.click(30, 40);
  await k.click(30, 52);
  await k.key('Enter');
  const marks = k.marks();
  assert.deepEqual(marks.map((m) => [m.n, m.kind, m.closed]), [[1, 'pen', false], [2, 'polyline', false]]);
  assert.deepEqual(marks[1].points, [[8, 40], [30, 40], [30, 52]]);
  // while the pen is on, the plugin's selecting and moving stop
  t.run(`selectPart('pt8', 'pt8')`);
  t.el('stage').handlers.get('keydown')!({ key: 'Escape', preventDefault() {} });
  t.el('stage').handlers.get('pointerdown')!({ clientX: 1, clientY: 1, button: 0, pointerId: 1, preventDefault() {} });
  assert.equal(t.get('drag'), null);
  assert.equal(t.get('selection.part'), 'pt8');
  // Esc with nothing being drawn turns the pen off. The marks stay
  await k.key('Escape');
  assert.deepEqual([t.get('pen.isOn()'), t.get('pen.count()')], [false, 2]);
  assert.equal(t.ops().length, ops, 'drawing marks sent no operation, so the work history did not change');
});

test('mark pen: marks go to AI alone or with the selection, with the parts under them, and stay on the screen after sending', async () => {
  const t = await setup({ caps: { conceptPick: true } });
  const k = penKit(t);
  const picks = () => t.calls.filter((c) => c.method === 'setPick').map((c) => c.params);
  k.button().handlers.get('click')!({});
  // a ring around the window (pt8, a circle at 27.5, 19.5, 9 by 9)
  await k.drag([[26, 18], [38, 18], [38, 30], [26, 30], [26.5, 19]]);
  const pick = picks().at(-1)!;
  assert.equal(pick.payload.kind, 'marks');
  assert.equal(pick.payload.rev, await t.w.latest());
  const [m] = pick.payload.marks;
  assert.deepEqual([m.n, m.color, m.colorName, m.kind, m.closed, m.bbox], [1, '#e03131', 'red', 'pen', true, [26, 18, 12, 12]]);
  assert.ok(m.over.parts.includes('pt8'), 'the window is under the mark');
  assert.ok(pick.records.includes('pt8'));
  // the send box shows the marks while the pen is still on, and stays when the pen is off
  const talk = t.el('talkBar');
  assert.equal(talk.hidden, false);
  await k.key('Escape');
  assert.equal(talk.hidden, false);
  assert.match(text(talk), /^1 mark: 1 red The marks go to AI with your message\. They are not part of the picture\./);
  t.type(talk, 'Message about this selection', '이 창을 키워 줘');
  await t.press(talk, 'Send to AI');
  const shared = t.lastShare();
  assert.deepEqual([shared.role, shared.said, shared.payload.kind, shared.payload.marks.length, shared.records.includes('pt8')], ['change', '이 창을 키워 줘', 'marks', 1, true]);
  assert.match(text(talk), /^Sent to AI \(selection sel1\) 1 mark: 1 red, message "이 창을 키워 줘"\./);
  // with a selection: the marks go with it
  t.run(`selectPart('pt8', 'pt8')`);
  await t.settle();
  assert.deepEqual([picks().at(-1)!.payload.kind, picks().at(-1)!.payload.marks.length], ['part', 1]);
  assert.match(text(talk), /^Selection: .*\(pt8\), 1 mark: 1 red /);
  await t.press(talk, 'Send to AI');
  assert.deepEqual([t.lastShare().payload.kind, t.lastShare().payload.marks[0].bbox], ['part', [26, 18, 12, 12]]);
  // marks stay until the person clears them; [×] in the box clears marks when nothing is selected
  assert.equal(t.get('pen.count()'), 1);
  const reported = picks().length;
  t.run('setSelection(null)');
  await t.settle();
  t.byAria(talk, 'Clear marks').handlers.get('click')!({});
  await t.settle();
  assert.deepEqual([t.get('pen.count()'), talk.hidden], [0, true]);
  assert.equal(picks().length, reported, 'the sent marks are not reported again as picked (sending cleared the pick in the core)');
});

test('mark pen: after zooming and moving the view the mark is on the same picture place, and it is not in the saved SVG', async () => {
  const t = await setup({ caps: { output: ['html', 'svg'] } });
  const k = penKit(t);
  k.button().handlers.get('click')!({});
  await k.drag([[4, 4], [20, 4], [20, 16]]);
  const pts = k.marks()[0].points as Array<[number, number]>;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const expected = () => {
    const v = t.get('({ x: view.x, y: view.y, z: view.zoom })');
    return pts.map(([x, y]) => [r1(v.x + x * v.z), r1(v.y + y * v.z)]);
  };
  assert.deepEqual(k.line(1), expected());
  t.run('zoomAt(2.5, 100, 80)');
  t.run('view.x += 37; applyView()');
  assert.deepEqual(k.marks()[0].points, pts, 'the picture positions did not change');
  assert.deepEqual(k.line(1), expected(), 'drawn again at the new view');
  // the picture and the plugin's own overlay hold no marks, and the saved SVG is the same as without marks
  for (const id of ['paper', 'overlay']) assert.equal(findAll(t.el(id), (e) => e.attrs.has('data-mark') || e.attrs.has('data-mark-line')).length, 0, id);
  await k.key('Escape');
  await t.press(t.el('bar'), 'Save as SVG file');
  assert.deepEqual(t.calls.filter((c) => c.method === 'saveOutput').at(-1)!.params, { base: await t.w.latest(), format: 'svg' });
  const snap = await t.w.tx(async (tx) => pluginSnapshot(await t.w.engine.history.view(tx, t.w.human.participant)));
  const out = runner.call(svgPlugin, 'renderOutput' as 'describe', [snap, { format: 'svg' }] as never) as any;
  assert.doesNotMatch(out.content, /#e03131|data-mark/);
  assert.equal(t.ops().length, 0);
});

test('mark pen: only where the screen can send, and its color, width and mode are kept in the host view state', async () => {
  for (const caps of [{ edit: false, conceptSelection: false }, { conceptSelection: false }]) {
    const t = await setup({ caps });
    assert.equal(findAll(t.el('bar'), (e) => e.attrs.get('data-mark-pen') === 'button').length, 1);
    const box = findAll(t.el('bar'), (e) => e.className === 'mp-box')[0];
    assert.equal(box.hidden, true, JSON.stringify(caps));
  }
  const saved: any[] = [];
  const t = await setup({ caps: { viewState: true } });
  t.answers.readViewState = async () => ({ ok: true, value: null });
  t.answers.saveViewState = async (p) => { saved.push(clone(p)); return { ok: true, saved: true }; };
  t.run(`pen.setStorage(mpViewStateStorage(call, 'markPen'))`);
  await t.settle();
  t.byAria(t.el('bar'), 'Mark pen').handlers.get('click')!({});
  await t.press(t.el('bar'), 'Lines');
  assert.deepEqual(saved.at(-1), { value: { markPen: { color: '#e03131', width: 4, mode: 'polyline' } } });
});

test('화면 파일: 바깥 파일과 innerHTML 을 쓰지 않고, 화면 문구에 줄표와 가운뎃점이 없다', () => {
  assert.doesNotMatch(html, /\.(innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(html, /<script\s+src|<link\s|@import|url\(\s*['"]?(?!data:)[a-z]+:/i);
  assert.doesNotMatch(html, /fetch\(|XMLHttpRequest|WebSocket|localStorage|blob:/);
  assert.doesNotMatch(html, /[—·]/);
  assert.doesNotMatch(html, /단추|좌표|자리/);
});
