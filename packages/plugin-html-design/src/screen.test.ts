// HTML 디자인 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(트리의 screen.test.ts 와 같은 방식).
// 개념 읽기와 조작은 코어의 실제 Reads 와 Engine 이 답한다. 선택 보내기, 다시 잰 값 보내기, 저장은 아직 코어에 없으므로
// html-design.md 8절에 적은 계약대로 가짜 호스트가 받는다. 안쪽 srcdoc 문서의 스크립트(agentMain)는 브라우저에서만 돌므로
// 여기서는 그 스크립트가 보낼 메시지를 시험이 대신 보낸다. 실제 브라우저 확인은 check/ 의 스크립트로 한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { pluginSnapshot } from '../../core/src/index.ts';
import { htmlDesign } from './load.ts';

const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
const SCRIPT = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

class FakeNode {}
class FakeEl extends FakeNode {
  children: unknown[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  handlers = new Map<string, (e: unknown) => unknown>();
  hidden = false;
  focused = 0;
  textContent = '';
  value = '';
  className = '';
  srcdoc = '';
  contentWindow: { postMessage: (m: any) => void } | undefined;
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  constructor(public tag: string) { super(); }
  append(...c: unknown[]) { this.children.push(...c); }
  replaceChildren(...c: unknown[]) { this.children = c; }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  addEventListener(type: string, fn: (e: unknown) => unknown) { this.handlers.set(type, fn); }
  focus() { this.focused += 1; }
}

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const text = (n: unknown): string => (typeof n === 'string' ? n : n instanceof FakeEl ? n.children.map(text).join('') : '');
function findAll(n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) findAll(c, pred, out);
  return out;
}

interface Opts { caps?: Record<string, unknown>; start?: boolean }

async function setup(opts: Opts = {}) {
  const w = await world('sqlite::memory:', [htmlDesign]);
  if (opts.start !== false) ok(await w.apply(w.human, w.first, [{ op: 'page.write', input: { sample: 'photo-first', reason: '사진이 먼저 눈에 들어와서' } }]));
  const calls: Array<{ method: string; params: any }> = [];
  const posted: Array<Record<string, unknown>> = [];
  const toAgent: Array<Record<string, any>> = [];
  const tokens = new Map<string, string>();
  let listener: ((e: unknown) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const parent: Record<string, unknown> = {};
  const frameWindow = { postMessage: (m: Record<string, any>) => { toAgent.push(clone(m)); } };
  let frame: FakeEl | null = null;
  let selSeq = 0;
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => {
      const read = await w.reads.readConcept(w.human, null, null, { forScreen: true });
      const token = `t${tokens.size + 1}`;
      tokens.set(token, read.base);
      return { ok: true, ...read, renderToken: token };
    },
    capabilities: async () => ({ edit: true, selection: true, conceptSelection: true, conceptPick: true, output: ['html'], ...(opts.caps ?? {}) }),
    applyOperation: async (req) => w.engine.apply(w.human, { requestId: `ui-${Math.random()}`, ...req }),
    shareSelection: async () => ({ ok: true, selection: `sel${(selSeq += 1)}` }),
    setPick: async () => ({ ok: true }),
    reportMeasurement: async () => ({ ok: true }),
    saveOutput: async (p) => {
      const snap = await w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.human.participant)));
      const out = runner.call(htmlDesign, 'renderOutput' as 'describe', [snap, { format: p.format, revision: p.base }] as never) as any;
      return { ok: true, artifact: 'a1', fileName: out.fileName, content: out.content };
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
  const byId = (id: string) => {
    if (!els.has(id)) els.set(id, new FakeEl('div'));
    return els.get(id)!;
  };
  // index.html 의 고정 글(data-t 를 단 요소)은 HTML 그대로의 속성과 글로 만든다. id 가 있으면 getElementById 와 같은 요소다
  const statics = [...html.matchAll(/<(\w+)((?:\s[^>]*)?\sdata-t="[^"]*"[^>]*)>([^<]*)/g)].map((m) => {
    const id = /\sid="([^"]*)"/.exec(m[2])?.[1];
    const e = id ? byId(id) : new FakeEl(m[1]);
    for (const a of m[2].matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)) e.attrs.set(a[1], a[2] ?? '');
    e.textContent = m[3];
    return e;
  });
  const documentElement = { lang: /<html lang="(\w+)">/.exec(html)![1], style: { setProperty() {} } };
  const env = vm.createContext({
    parent,
    Node: FakeNode,
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    document: {
      documentElement,
      getElementById: byId,
      querySelectorAll: (sel: string) => (sel === '[data-t]' ? statics : []),
      createElement: (tag: string) => {
        const e = new FakeEl(tag);
        if (tag === 'iframe') { e.contentWindow = frameWindow; frame = e; }
        return e;
      },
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
  const side = () => els.get('side')!;
  const bar = () => els.get('bar')!;
  const talk = () => els.get('talkBar')!;
  const nonce = () => /"nonce":"([^"]+)"/.exec(frame!.srcdoc)?.[1] ?? '';
  /** 안쪽 문서의 스크립트가 보내는 메시지를 흉내 낸다. */
  const agent = async (msg: Record<string, unknown>) => {
    listener!({ source: frameWindow, data: { aicAgent: 1, nonce: nonce(), ...msg } });
    await settle();
  };
  /** 안쪽 문서가 측정 요청에 답한다. measure 는 키마다 상자다. */
  const answerMeasure = async (boxes: Record<string, unknown>, viewport = { width: 390, height: 760, innerWidth: 390, innerHeight: 760, clientWidth: 375 }) => {
    const req = toAgent.filter((m) => m.type === 'measure').at(-1);
    assert.ok(req, '측정 요청이 없다');
    const measured: Record<string, unknown> = {};
    const missing: string[] = [];
    for (const k of req.keys) (boxes[k] ? (measured[k] = boxes[k]) : missing.push(k));
    await agent({ type: 'measured', req: req.req, m: { measured, missing, texts: {}, viewport, open: [] } });
  };
  const press = async (root: FakeEl, label: string) => {
    // 아이콘 버튼은 글자 없이 aria-label 로 이름을 둔다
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
  await settle();
  const idOf = (key: string) => (run('concept').body.elements as Array<{ id: string; key: string }>).find((e) => e.key === key)!.id;
  /** 호스트가 보내는 알림(show, show-clear 같은)을 흉내 낸다. */
  const host = async (msg: Record<string, unknown>) => {
    listener!({ source: parent, data: { aic: 1, ...msg } });
    await settle();
  };
  return { answers, w, calls, posted, toAgent, tokens, run, get, settle, side, bar, talk, frame: () => frame!, nonce, agent, answerMeasure, press, type, idOf, statics, documentElement, host };
}

const VP = { width: 390, height: 760, innerWidth: 390, innerHeight: 760, clientWidth: 375, scrollY: 0 };

test('작업본은 sandbox(allow-scripts) 로 출처를 나눈 srcdoc iframe 에 그리고, 안쪽 문서가 다 그린 뒤에만 그린 기준을 알린다', async () => {
  const t = await setup();
  const f = t.frame();
  assert.equal(f.tag, 'iframe');
  // AI 가 쓴 스크립트가 이 화면과 호스트 호출에 닿지 못하게 출처를 나눈다(allow-same-origin 없음)
  assert.equal(f.attrs.get('sandbox'), 'allow-scripts');
  assert.equal(f.attrs.get('width'), '390');
  assert.match(f.srcdoc, /^<!doctype html>/);
  assert.match(f.srcdoc, /data-aic-key="title">Garden on the Water</);
  assert.match(f.srcdoc, /src="data:image\/svg\+xml/);
  assert.match(f.srcdoc, /"mode":"select","width":390,"height":760/);
  // 안쪽 스크립트 안의 닫는 태그는 깨지지 않게 바꿨다
  assert.equal(f.srcdoc.split('</script>').length, 2);
  assert.deepEqual(t.posted.filter((m) => m.event === 'rendered'), [], '안쪽 문서가 준비되기 전에는 알리지 않는다');
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const rendered = t.posted.filter((m) => m.event === 'rendered');
  assert.equal(rendered.length, 1);
  assert.equal(t.tokens.get(rendered[0].token as string), await t.w.latest());
  assert.deepEqual(t.toAgent.find((m) => m.type === 'mode'), { aicHost: 1, nonce: t.nonce(), type: 'mode', mode: 'select' });
  // 다른 문서(옛 nonce)가 보낸 메시지는 듣지 않는다
  const before = t.posted.length;
  t.run(`window`);
  await t.agent({ type: 'ready', nonce: 'old' });
  assert.equal(t.posted.length, before);
});

test('요소를 누르면 id 로 바꾼 선택을 만들고, 감싼 구역을 다시 고르며, 선택과 말을 호스트에 보낸다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const [cta, hero] = [t.idOf('cta'), t.idOf('hero')];
  await t.agent({ type: 'pick', path: ['cta', 'hero'], m: { measured: { cta: { x: 16, y: 600, width: 130, height: 48, lines: 1 }, hero: { x: 0, y: 0, width: 375, height: 760 } }, missing: [], texts: { cta: 'See more' }, viewport: VP, open: [] } });
  const s = text(t.side());
  assert.match(s, /Picked elementElementa "See more" \(cta\)TextSee more/);
  assert.match(s, /Pick a wrapping section/);
  assert.match(s, /Nothing has changed yet, so the values are the same as when picked/);
  const marks = t.toAgent.filter((m) => m.type === 'marks').at(-1)!;
  assert.deepEqual(marks.marks.keys, ['cta']);
  t.type(t.talk(), 'Message to the AI about what you picked', '이 문구만 바꿔');
  await t.press(t.talk(), 'Send to AI');
  const share = t.calls.find((c) => c.method === 'shareSelection')!;
  assert.equal(share.params.role, 'change');
  assert.equal(share.params.said, '이 문구만 바꿔');
  // record 는 요소가 든 덩어리다
  assert.deepEqual(share.params.records, [t.get("concept.body.elements.find((e) => e.key === 'cta').block")]);
  const p = share.params.payload;
  assert.equal(p.format, 'aic.html-design/selection-1');
  assert.equal(p.kind, 'element');
  assert.equal(p.element, cta);
  assert.deepEqual(p.path, [cta, hero]);
  assert.equal(p.rev, await t.w.latest());
  assert.deepEqual(p.viewport, VP);
  assert.deepEqual(p.texts, { [cta]: 'See more' });
  assert.deepEqual(Object.keys(p.measured).sort(), [cta, hero].sort());
  assert.equal(p.labels[cta], 'a "See more"');
  assert.match(text(t.talk()), /Sent to the AI \(selection sel1\)\. a "See more", message "이 문구만 바꿔"/);
  // 보낸 선택 내용을 논리의 선택 설명이 그대로 읽는다(코어가 read_selection 에서 할 일)
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const described = runner.call(htmlDesign, 'describeSelection' as 'describe', [snap, { selection: p }] as never) as any;
  assert.match(described.text, /Other elements with the same text: \[about-cta\] a "See more"/);
  // 감싼 구역을 고르면 그 구역을 다시 잰다
  await t.press(t.side(), t.get("concept.body.elements.find((e) => e.key === 'hero').label"));
  await t.answerMeasure({ hero: { x: 0, y: 0, width: 375, height: 760 } });
  assert.equal(t.get('selection.payload.element'), hero);
  assert.ok(t.toAgent.some((m) => m.type === 'show' && m.key === 'hero'));
});

test('문구를 바꾸면 다시 그린 뒤 같은 대상을 다시 재고, 당시 값과 나란히 보이며 호스트에 보낸다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const cta = t.idOf('cta');
  const firstRev = await t.w.latest();
  await t.agent({ type: 'pick', path: ['cta', 'hero'], m: { measured: { cta: { x: 16, y: 600, width: 130, height: 48, lines: 1 } }, missing: [], texts: { cta: 'See more' }, viewport: VP, open: [] } });
  await t.press(t.talk(), 'Send to AI');
  t.type(t.side(), 'New text', '작품 보러 가기');
  const oldNonce = t.nonce();
  await t.press(t.side(), 'Change text');
  const sent = t.calls.find((c) => c.method === 'applyOperation')!;
  assert.deepEqual(sent.params.steps, [{ op: 'text.set', input: { element: cta, text: '작품 보러 가기' } }]);
  // 문서가 바뀌어 새로 그린다. 안쪽 문서가 준비되면 그린 기준을 알리고 다시 잰다
  assert.notEqual(t.nonce(), oldNonce);
  assert.match(t.frame().srcdoc, /data-aic-key="cta">작품 보러 가기</);
  assert.match(t.frame().srcdoc, /data-aic-key="about-cta">See more</);
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const newRev = await t.w.latest();
  assert.notEqual(newRev, firstRev);
  await t.answerMeasure({ cta: { x: 16, y: 600, width: 168, height: 48, lines: 1 } });
  const report = t.calls.find((c) => c.method === 'reportMeasurement')!;
  assert.equal(report.params.selection, 'sel1');
  assert.equal(report.params.payload.rev, newRev);
  assert.deepEqual(report.params.payload.measured, { [cta]: { x: 16, y: 600, width: 168, height: 48, lines: 1 } });
  assert.equal(report.params.payload.renderer, 'aic.html-design 0.10.2, srcdoc iframe');
  const s = text(t.side());
  assert.match(s, new RegExp(`When picked ${firstRev}`));
  assert.match(s, new RegExp(`Redrawn ${newRev}`));
  assert.match(s, /16, 600 \/ 130×48, 1 line16, 600 \/ 168×48, 1 line/);
  // 요소 id 는 그대로다
  assert.equal(t.get('selection.payload.element'), cta);
});

test('영역을 끌면 걸친 요소와 인접한 두 요소의 간격을 id 로 받고, 다시 그린 뒤 같은 두 요소의 간격을 잰다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const [title, caption] = [t.idOf('title'), t.idOf('caption')];
  await t.agent({
    type: 'area', rect: { x: 20, y: 470, width: 300, height: 20 }, candidates: [], gap: { a: 'caption', b: 'title', direction: 'vertical', px: 28 },
    m: { measured: { caption: { x: 0, y: 420, width: 375, height: 36 }, title: { x: 16, y: 484, width: 343, height: 76, lines: 2 } }, missing: [], texts: {}, viewport: VP, open: [] },
  });
  const p = t.get('selection.payload');
  assert.equal(p.kind, 'area');
  assert.deepEqual(p.gap, { a: caption, b: title, direction: 'vertical', px: 28 });
  assert.match(text(t.side()), /Gapvertical 28px between figcaption "Garden on the Water, 2026, oil on canvas" and h1 "Garden on the Water"/);
  const marks = t.toAgent.filter((m) => m.type === 'marks').at(-1)!;
  assert.deepEqual(marks.marks.gap, { a: 'caption', b: 'title', direction: 'vertical', px: 28 });
  // 영역 선택에는 고치기 칸이 없다. 요소를 골라 고친다
  assert.doesNotMatch(text(t.side()), /Edit:/);
  // AI 가 모바일에서만 간격을 줄였다고 하자
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'style.set', input: { element: caption, property: 'padding-bottom', value: '0', media: 'mobile' } }]));
  await t.run('refresh()');
  await t.settle();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  await t.answerMeasure({ caption: { x: 0, y: 420, width: 375, height: 28 }, title: { x: 16, y: 456, width: 343, height: 76, lines: 2 } });
  const r = t.get('selection.redrawn');
  assert.equal(r.gap.px, 8);
  assert.match(text(t.side()), /Gap28px8px/);
});

test('참고 샘플은 보기만 한다. 고른 것이 없고 스타일 수정은 고른 요소에만 간다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  await t.press(t.bar(), 'Reference: Title first');
  assert.match(t.frame().srcdoc, /grid-template-columns:5fr 7fr/);
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  await t.agent({ type: 'pick', path: ['title', 'hero'], m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  assert.match(text(t.side()), /This sample is only a reference\. Tell the AI what you like about it\./);
  assert.equal(t.calls.filter((c) => c.method === 'setPick').length, 0, '참고 샘플에서 고른 것은 알리지 않는다');
  await t.press(t.side(), 'Back to the working copy');
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  await t.agent({ type: 'pick', path: ['title', 'hero'], m: { measured: {}, missing: [], texts: { title: 'Garden on the Water' }, viewport: VP, open: [] } });
  t.type(t.side(), 'Value', '36px');
  t.run(`form.property = 'font-size'; form.media = 'mobile';`);
  await t.press(t.side(), 'Change style');
  const sent = t.calls.filter((c) => c.method === 'applyOperation').at(-1)!;
  assert.deepEqual(sent.params.steps, [{ op: 'style.set', input: { element: 'title', property: 'font-size', value: '36px', media: 'mobile', state: 'none' } }]);
  assert.match(t.frame().srcdoc, /@media \(max-width:600px\)\{\n:is\(\[data-aic-key="title"\],#aic-none#aic-none\)\{font-size:36px\}/);
});

test('작업본이 없으면 샘플을 하나씩 펼치고, 고른 샘플을 복사해 시작한다. 샘플은 참고용이라고 알린다', async () => {
  const t = await setup({ start: false });
  // 보는 화면은 메뉴 하나다. 메뉴 이름이 지금 보는 샘플이다
  assert.match(text(t.bar()), /Sample: Photo firstPhoto firstTitle first/);
  assert.match(text(t.side()), /Sample: Photo first/);
  assert.match(text(t.side()), /The samples are only references\. You can also ask the AI to write a page from scratch\./);
  await t.press(t.bar(), 'Title first');
  assert.match(text(t.side()), /Sample: Title first/);
  t.type(t.side(), 'Reason for the choice', '제목이 또렷해서');
  await t.press(t.side(), 'Start a working copy from this sample');
  const sent = t.calls.find((c) => c.method === 'applyOperation')!;
  assert.deepEqual(sent.params.steps, [{ op: 'page.write', input: { sample: 'title-first', reason: '제목이 또렷해서' } }]);
  assert.match(text(t.bar()), /Working copyWorking copyReference: Photo firstReference: Title first/);
  assert.match(text(t.side()), /Reason for the choice제목이 또렷해서/);
});

test('저장은 호스트의 saveOutput 으로 보내고, 호스트가 기능을 밝히지 않으면 선택 보내기와 저장을 끈다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  await t.press(t.bar(), 'Save as HTML file');
  const save = t.calls.find((c) => c.method === 'saveOutput')!;
  assert.deepEqual(save.params, { base: await t.w.latest(), format: 'html' });
  const off = await setup({ caps: { conceptSelection: false, output: [] } });
  await off.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const saveBtn = findAll(off.bar(), (e) => e.tag === 'button' && e.attrs.get('aria-label') === 'Save as HTML file')[0];
  assert.ok(saveBtn.attrs.has('disabled'));
  await off.agent({ type: 'pick', path: ['title'], m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const shareBtn = findAll(off.talk(), (e) => e.tag === 'button' && text(e) === 'Send to AI')[0];
  assert.ok(shareBtn.attrs.has('disabled'));
  assert.match(text(off.talk()), /This host cannot send what you picked to the AI yet/);
});

test('보내는 칸: 고르기 전에는 할 일을 차례로 적고 버튼을 끄며, 화면에서 고르면 초점을 옮기고 보내지 않았다고 말하고, Enter 로 보낸다', async () => {
  const before = await setup({ start: false });
  assert.equal(before.talk().hidden, true, '작업본을 시작하기 전에는 보내는 칸이 없다');
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  assert.equal(t.talk().hidden, false);
  // 고르기 전에는 줄 하나다. 할 일은 말 칸의 안내 글이 말하고, 차례와 AI 가 읽는 방식은 [?] 도움말에 접어 둔다
  assert.equal(findAll(t.talk(), (e) => e.tag === 'p' && e.className === 'state').length, 0);
  const said0 = findAll(t.talk(), (e) => e.attrs.get('aria-label') === 'Message to the AI about what you picked')[0];
  assert.match(said0.attrs.get('placeholder')!, /First click or drag on the screen above to pick what to change/);
  const help = findAll(t.talk(), (e) => e.tag === 'details')[0];
  assert.equal(help.attrs.has('open'), false, '도움말은 접혀 있다');
  assert.equal(findAll(help, (e) => e.tag === 'summary')[0].attrs.get('aria-label'), 'Help for the send bar');
  assert.match(text(help), /Click what you want to change on the screen above\. Drag across several elements to pick an area\./);
  assert.match(text(help), /The AI can read what you picked, but picking does not wake the AI/);
  const off = findAll(t.talk(), (e) => e.tag === 'button' && text(e) === 'Send to AI')[0];
  assert.ok(off.attrs.has('disabled'), '고르기 전에는 보내지 못한다');
  // 화면에서 누르면 보내는 칸으로 초점이 간다
  await t.agent({ type: 'pick', path: ['cta', 'hero'], m: { measured: { cta: { x: 16, y: 600, width: 130, height: 48, lines: 1 } }, missing: [], texts: { cta: 'See more' }, viewport: VP, open: [] } });
  const input = findAll(t.talk(), (e) => e.attrs.get('aria-label') === 'Message to the AI about what you picked')[0];
  assert.equal(input.focused, 1);
  assert.match(text(t.talk()), /Picked: a "See more"\. Not sent to the AI yet\./);
  // 목록에서 고를 때는 초점을 옮기지 않는다
  await t.press(t.side(), t.get("concept.body.elements.find((e) => e.key === 'hero').label"));
  await t.answerMeasure({ hero: { x: 0, y: 0, width: 375, height: 760 } });
  const again = findAll(t.talk(), (e) => e.attrs.get('aria-label') === 'Message to the AI about what you picked')[0];
  assert.equal(again.focused, 0);
  // 영역은 걸친 요소의 이름으로 적는다
  await t.agent({ type: 'area', rect: { x: 0, y: 380, width: 375, height: 200 }, candidates: ['caption', 'title', 'cta'], gap: null, m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  assert.match(text(t.talk()), /Picked: area \(figcaption "Garden on the Water, 2026, oil on canvas", h1 "Garden on the Water", a "See more"\)\./);
  t.type(t.talk(), 'Message to the AI about what you picked', '여기 간격을 좁혀');
  const box = findAll(t.talk(), (e) => e.attrs.get('aria-label') === 'Message to the AI about what you picked')[0];
  void box.handlers.get('keydown')!({ key: 'Enter', isComposing: false, preventDefault() {} });
  await t.settle();
  const share = t.calls.filter((c) => c.method === 'shareSelection');
  assert.equal(share.length, 1);
  assert.equal(share[0].params.said, '여기 간격을 좁혀');
  assert.equal(share[0].params.payload.kind, 'area');
  assert.match(text(t.talk()), /Sent to the AI \(selection sel1\)\. area \(figcaption "Garden on the Water, 2026, oil on canvas", h1 "Garden on the Water", a "See more"\), message "여기 간격을 좁혀"/);
  // 한글을 조합하는 중의 Enter 로는 보내지 않는다
  void box.handlers.get('keydown')!({ key: 'Enter', isComposing: true, preventDefault() {} });
  await t.settle();
  assert.equal(t.calls.filter((c) => c.method === 'shareSelection').length, 1);
});

test('고른 것 알리기: 고를 때마다 setPick 에 보내는 것과 같은 기준, 내용, record 를 role 과 말 없이 보내고, 보낸 뒤에는 지우지 않으며, 호스트가 밝히지 않으면 부르지 않는다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  assert.match(text(t.talk()), /The AI can read what you picked, but picking does not wake the AI/);
  const [cta, hero] = [t.idOf('cta'), t.idOf('hero')];
  await t.agent({ type: 'pick', path: ['cta', 'hero'], m: { measured: { cta: { x: 16, y: 600, width: 130, height: 48, lines: 1 } }, missing: [], texts: { cta: 'See more' }, viewport: VP, open: [] } });
  const picks = () => t.calls.filter((c) => c.method === 'setPick');
  assert.equal(picks().length, 1);
  const pick = picks()[0].params;
  assert.deepEqual(Object.keys(pick).sort(), ['base', 'payload', 'records']);
  assert.equal(pick.base, await t.w.latest());
  assert.deepEqual(pick.records, [t.get("concept.body.elements.find((e) => e.key === 'cta').block")]);
  assert.equal(pick.payload.element, cta);
  assert.deepEqual(pick.payload.path, [cta, hero]);
  assert.match(text(t.talk()), /Not sent to the AI yet\./);
  // 보내기는 같은 내용이고, 보낸 뒤에는 코어가 지우므로 null 을 보내지 않는다
  await t.press(t.talk(), 'Send to AI');
  const share = t.calls.find((c) => c.method === 'shareSelection')!.params;
  assert.deepEqual({ base: share.base, payload: share.payload, records: share.records }, pick);
  assert.equal(picks().length, 1);
  // 다른 것을 고르면 다시 알린다
  await t.agent({ type: 'area', rect: { x: 0, y: 380, width: 375, height: 200 }, candidates: ['caption', 'title'], gap: null, m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  assert.equal(picks().length, 2);
  assert.equal(picks()[1].params.payload.kind, 'area');
  assert.deepEqual(picks()[1].params.records, [t.get("concept.body.elements.find((e) => e.key === 'caption').block")]);
  // 고른 것이 사라지면(작업본이 바뀌면) null 을 보낸다
  const real = t.answers.readConcept;
  t.answers.readConcept = async (p: unknown) => {
    const r = (await real(p)) as any;
    const swap = (body: any) => (body ? { ...body, page: { ...body.page, id: 'other-page' } } : body);
    return { ...r, body: swap(r.body), withOthers: swap(r.withOthers) };
  };
  await t.run('refresh()');
  await t.settle();
  assert.equal(picks().at(-1)!.params, null);
  // conceptPick 을 밝히지 않는 호스트(옛 호스트)에는 부르지 않는다
  const old = await setup({ caps: { conceptPick: false } });
  await old.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  await old.agent({ type: 'pick', path: ['cta'], m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  assert.equal(old.calls.filter((c) => c.method === 'setPick').length, 0);
  assert.match(text(old.talk()), /Picking alone does not tell the AI/);
  assert.doesNotMatch(text(old.talk()), /The AI can read what you picked/);
});

test('간단한 화면: 편집 칸은 닫힌 채 시작해 버튼으로 열고, 닫힌 사이 다시 잰 값이 오면 버튼에 점을 찍으며, 간격의 변화는 보내는 칸에 보인다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const sideBtn = () => findAll(t.bar(), (e) => e.tag === 'button' && e.attrs.get('aria-label') === 'Edit panel')[0];
  assert.equal(t.side().hidden, true, '작업본 화면에서는 편집 칸이 닫힌 채 시작한다');
  assert.equal(sideBtn().attrs.get('aria-pressed'), 'false');
  // 아이콘 버튼에는 이름이 있다
  for (const name of ['Mobile 390', 'Desktop 1280', 'Save as HTML file', 'Edit panel']) {
    const b = findAll(t.bar(), (e) => e.tag === 'button' && e.attrs.get('aria-label') === name)[0];
    assert.ok(b, `${name} 버튼`);
    assert.ok((b.attrs.get('title') ?? '').startsWith(name), `${name} 의 title`);
  }
  // 영역을 고르면 고른 것과 보내지 않았다는 것이 칸을 열지 않아도 보인다
  const [title, caption] = [t.idOf('title'), t.idOf('caption')];
  await t.agent({
    type: 'area', rect: { x: 20, y: 470, width: 300, height: 20 }, candidates: [], gap: { a: 'caption', b: 'title', direction: 'vertical', px: 28 },
    m: { measured: { caption: { x: 0, y: 420, width: 375, height: 36 }, title: { x: 16, y: 484, width: 343, height: 76, lines: 2 } }, missing: [], texts: {}, viewport: VP, open: [] },
  });
  assert.match(text(t.talk()), /Picked: area between figcaption "Garden on the Water, 2026, oil on canvas" and h1 "Garden on the Water"\. Not sent to the AI yet\./);
  assert.doesNotMatch(text(t.talk()), /Edit directly/, '영역에는 직접 고칠 칸이 없다');
  // AI 가 간격을 줄인 뒤 다시 재면, 닫힌 칸 대신 보내는 칸이 변화를 말하고 버튼에 점이 찍힌다
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'style.set', input: { element: caption, property: 'padding-bottom', value: '0', media: 'mobile' } }]));
  await t.run('refresh()');
  await t.settle();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  await t.answerMeasure({ caption: { x: 0, y: 420, width: 375, height: 28 }, title: { x: 16, y: 456, width: 343, height: 76, lines: 2 } });
  assert.match(text(t.talk()), /The gap was 28px and is now 8px\./);
  assert.equal(findAll(sideBtn(), (e) => e.className === 'dot').length, 1);
  assert.match(sideBtn().attrs.get('title')!, /New measurements are in/);
  await t.press(t.bar(), 'Edit panel');
  assert.equal(t.side().hidden, false);
  assert.equal(sideBtn().attrs.get('aria-pressed'), 'true');
  assert.equal(findAll(sideBtn(), (e) => e.className === 'dot').length, 0, '열면 점을 지운다');
  // 잰 값 표와 요소 목록은 접혀 있고, 접은 이름에 바뀐 요소의 수가 보인다
  const folds = findAll(t.side(), (e) => e.tag === 'details');
  assert.ok(folds.every((d) => !d.attrs.has('open')));
  assert.match(text(t.side()), /Elements \(\d+, changed 1\)/);
  assert.match(text(t.side()), /Measurements: when picked and redrawn/);
  // 다시 닫으면 점이 다시 찍히지 않는다(이미 봤다)
  await t.press(t.bar(), 'Edit panel');
  assert.equal(t.side().hidden, true);
  assert.equal(findAll(sideBtn(), (e) => e.className === 'dot').length, 0);
  // 요소를 고르면 칸이 닫혀 있을 때 [직접 고치기] 로 연다
  await t.agent({ type: 'pick', path: ['title', 'hero'], m: { measured: {}, missing: [], texts: { title: 'Garden on the Water' }, viewport: VP, open: [] } });
  await t.press(t.talk(), 'Edit directly');
  assert.equal(t.side().hidden, false);
  assert.ok(text(t.side()).includes(`Edit: h1 "Garden on the Water" (${title})`));
  // 참고 샘플 화면에서는 그 칸이 할 일(돌아가기)이라 늘 보이고 편집 칸 버튼이 없다
  await t.press(t.bar(), 'Edit panel');
  await t.press(t.bar(), 'Reference: Title first');
  assert.equal(t.side().hidden, false);
  assert.equal(sideBtn(), undefined);
  assert.match(text(t.bar()), /^Reference: Title first/);
});

test('computeGap: 감싼 구역은 후보에서 빼고, 영역 가운데 줄 위아래의 가장 가까운 두 요소 사이 간격을 낸다', async () => {
  const t = await setup({ start: false });
  const items = [
    { key: 'hero', x: 0, y: 0, width: 390, height: 760 },
    { key: 'photo', x: 0, y: 60, width: 390, height: 360 },
    { key: 'caption', x: 0, y: 420, width: 390, height: 36 },
    { key: 'title', x: 16, y: 484, width: 343, height: 76 },
    { key: 'cta', x: 16, y: 640, width: 130, height: 48 },
  ];
  const run = (rect: object) => t.get(`computeGap(${JSON.stringify(rect)}, ${JSON.stringify(items)})`);
  assert.deepEqual(run({ x: 20, y: 460, width: 300, height: 20 }), { candidates: [], gap: { a: 'caption', b: 'title', direction: 'vertical', px: 28 } });
  const across = run({ x: 20, y: 440, width: 300, height: 60 });
  assert.deepEqual(across.candidates, ['caption', 'title']);
  assert.deepEqual(across.gap, { a: 'caption', b: 'title', direction: 'vertical', px: 28 });
  // 가로 간격
  const side = [{ key: 'a', x: 0, y: 0, width: 100, height: 50 }, { key: 'b', x: 140, y: 0, width: 100, height: 50 }];
  assert.deepEqual(t.get(`computeGap(${JSON.stringify({ x: 105, y: 5, width: 20, height: 40 })}, ${JSON.stringify(side)})`).gap, { a: 'a', b: 'b', direction: 'horizontal', px: 40 });
});

// sol 리뷰 F1(2026-11-15): 보내기나 재기를 기다리는 사이 사람이 다른 것을 고르면, 늦게 온 응답이 새 선택에 붙어 다른 선택 id 로
// 측정값이 나갔다. 아래 두 시험은 sol 의 두 반례(records/reviews/review_html_design_checks.mts)를 반대 기대값으로 고정한다.
const pickOf = (t: Awaited<ReturnType<typeof setup>>, key: string) =>
  t.run(`onPick(${JSON.stringify([key])}, ${JSON.stringify({ measured: { [key]: { x: 1, y: 2, width: 30, height: 20 } }, missing: [], texts: {}, viewport: VP, open: [] })})`);

test('F1a: 옛 선택을 보낸 응답이 늦게 와도 새 선택에 붙지 않고, 새 요소의 측정을 옛 선택 id 로 보내지 않는다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const [title, cta] = [t.idOf('title'), t.idOf('cta')];
  pickOf(t, 'title');
  let release!: (v: unknown) => void;
  t.answers.shareSelection = () => new Promise((r) => { release = r; });
  t.type(t.talk(), 'Message to the AI about what you picked', '제목이 커');
  const pending = t.run('shareSelection()') as Promise<void>;
  // 호스트 응답을 붙잡아 둔 동안에는 settle 이 그 응답을 기다리므로 한 번만 넘긴다
  await new Promise((r) => setImmediate(r));
  pickOf(t, 'cta');
  t.type(t.talk(), 'Message to the AI about what you picked', '버튼은 그대로');
  release({ ok: true, selection: 'sel-old-title' });
  await pending;
  await t.settle();
  assert.equal(t.get('selection.payload.element'), cta);
  assert.equal(t.get('selection.shared'), null, '옛 응답이 지금 선택에 붙지 않는다');
  assert.equal(t.get('talk.said'), '버튼은 그대로', '기다리는 사이 새로 쓴 말을 지우지 않는다');
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'style.set', input: { element: cta, property: 'padding-top', value: '18px' } }]));
  await t.run('refresh()');
  await t.settle();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  await t.answerMeasure({ cta: { x: 20, y: 300, width: 140, height: 50 } });
  assert.deepEqual(t.calls.filter((c) => c.method === 'reportMeasurement'), [], '보내지 않은 선택의 측정은 호스트에 보내지 않는다');
  assert.deepEqual(Object.keys(t.get('selection.redrawn.measured')), [cta]);
  assert.notEqual(title, cta);
});

test('F1b: 옛 선택의 측정 응답이 늦게 와도 새 선택 id 로 보내지 않고 새 선택의 다시 잰 값이 되지 않는다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const [title, cta] = [t.idOf('title'), t.idOf('cta')];
  pickOf(t, 'title');
  await t.press(t.talk(), 'Send to AI');
  assert.equal(t.get('selection.shared.id'), 'sel1');
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'style.set', input: { element: title, property: 'font-size', value: '36px' } }]));
  await t.run('refresh()');
  await t.settle();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const req = t.toAgent.filter((m) => m.type === 'measure').at(-1)!;
  assert.deepEqual(req.keys, ['title']);
  pickOf(t, 'cta');
  await t.press(t.talk(), 'Send to AI');
  assert.equal(t.get('selection.shared.id'), 'sel2');
  // 제목을 잰 옛 응답이 이제 온다
  await t.agent({ type: 'measured', req: req.req, m: { measured: { title: { x: 20, y: 400, width: 300, height: 80 } }, missing: [], texts: {}, viewport: VP, open: [] } });
  assert.deepEqual(t.calls.filter((c) => c.method === 'reportMeasurement'), [], '제목의 측정을 버튼의 sel2 로 보내지 않는다');
  assert.equal(t.get('selection.redrawn'), null);
  assert.equal(t.get('selection.payload.element'), cta);
});

test('F1: 같은 선택이면 측정 뒤에 보내도 그 선택 id 로 다시 잰 값을 보낸다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const title = t.idOf('title');
  pickOf(t, 'title');
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'style.set', input: { element: title, property: 'font-size', value: '36px' } }]));
  await t.run('refresh()');
  await t.settle();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  await t.answerMeasure({ title: { x: 20, y: 400, width: 300, height: 80 } });
  assert.deepEqual(t.calls.filter((c) => c.method === 'reportMeasurement'), []);
  await t.press(t.talk(), 'Send to AI');
  const report = t.calls.filter((c) => c.method === 'reportMeasurement');
  assert.equal(report.length, 1);
  assert.equal(report[0].params.selection, 'sel1');
  assert.deepEqual(Object.keys(report[0].params.payload.measured), [title]);
});

// 화면의 언어(plugin-guide.md 4.4절, rawdev 2026-11-25). 호스트가 capabilities 의 language 로 "ko" 를 주면 화면 글이 한국어다.
// 샘플의 글, 요소 이름처럼 작업 내용인 것과 논리가 낸 문장은 그대로다. 사전이 빠짐없는지는 lang.test.ts 가 본다.
test('언어: language 가 ko 면 capabilities 를 받은 뒤 그리고, 고정 글과 화면 글이 한국어이며 lang 이 ko 다', async () => {
  const t = await setup({ caps: { language: 'ko' } });
  // 언어를 먼저 정하고 그린다
  assert.equal(t.calls[0].method, 'capabilities');
  assert.ok(t.calls.findIndex((c) => c.method === 'readConcept') > 0);
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  assert.equal(t.documentElement.lang, 'ko');
  assert.equal(t.talk().attrs.get('aria-label'), '고른 것을 AI 에게 보내기');
  assert.equal(t.statics.find((e) => e.tag === 'title')!.textContent, 'HTML 디자인');
  assert.equal(t.frame().attrs.get('title'), '디자인 화면');
  // 위쪽 줄: 보는 화면 메뉴, 모드, 아이콘 버튼의 이름
  assert.match(text(t.bar()), /^작업본/);
  assert.ok(findAll(t.bar(), (e) => e.tag === 'button' && text(e) === '고르기').length === 1);
  for (const name of ['모바일 390', '데스크톱 1280', 'HTML 파일로 저장', '편집 칸']) {
    const b = findAll(t.bar(), (e) => e.tag === 'button' && e.attrs.get('aria-label') === name)[0];
    assert.ok(b, `${name} 버튼`);
    assert.ok((b.attrs.get('title') ?? '').startsWith(name), `${name} 의 title`);
  }
  // 보내는 칸
  const said = findAll(t.talk(), (e) => e.attrs.get('aria-label') === '고른 곳에 대해 AI 에게 할 말')[0];
  assert.match(said.attrs.get('placeholder')!, /^먼저 위 화면에서 고칠 곳을/);
  assert.match(text(t.talk()), /고른 것은 AI 가 읽을 수 있지만 AI 를 깨우지는 않습니다/);
  await t.agent({ type: 'pick', path: ['cta', 'hero'], m: { measured: { cta: { x: 16, y: 600, width: 130, height: 48, lines: 1 } }, missing: [], texts: { cta: 'See more' }, viewport: VP, open: [] } });
  assert.match(text(t.talk()), /고른 것: a "See more"\. 아직 AI 에게 보내지 않았습니다\./);
  await t.press(t.talk(), 'AI 에게 보내기');
  assert.match(text(t.talk()), /AI 에게 보냈습니다\(선택 sel1\)\. a "See more", 말 없음\./);
  // 편집 칸
  await t.press(t.bar(), '편집 칸');
  const s = text(t.side());
  assert.match(s, /작업본: Garden on the Water/);
  assert.match(s, /고른 요소요소a "See more"/);
  assert.match(s, /고치기: a "See more"/);
  assert.match(s, /16, 600 \/ 130×48, 1줄/);
  // 조작은 언어와 상관없이 같다
  t.type(t.side(), '새 문구', '작품 보러 가기');
  await t.press(t.side(), '문구 바꾸기');
  assert.deepEqual(t.calls.find((c) => c.method === 'applyOperation')!.params.steps, [{ op: 'text.set', input: { element: t.idOf('cta'), text: '작품 보러 가기' } }]);
});

test('언어: language 가 en 이거나, 모르는 값이거나, 없으면(옛 호스트) 영어이고 lang 은 en 그대로다', async () => {
  for (const language of ['en', 'fr', undefined]) {
    const t = await setup({ caps: language === undefined ? {} : { language } });
    assert.equal(t.documentElement.lang, 'en', String(language));
    assert.equal(t.talk().attrs.get('aria-label'), 'Send what you picked to the AI');
    assert.equal(t.statics.find((e) => e.tag === 'title')!.textContent, 'HTML Design');
    assert.ok(findAll(t.bar(), (e) => e.tag === 'button' && text(e) === 'Pick').length === 1);
  }
});

test('AI 가 쓴 스크립트, 인라인 처리기, 바깥 링크를 거르지 않고 그리며, 언어를 문서에 적는다', async () => {
  const t = await setup({ start: false });
  ok(await t.w.apply(t.w.human, t.w.first, [{ op: 'page.write', input: { html: '<p onclick="x()">Hi</p><a href="https://example.com/a">out</a><script>window.n = 1 < 2;</script>', css: 'p{color:red}', lang: 'en' } }]));
  await t.run('refresh()');
  await t.settle();
  const doc = t.frame().srcdoc;
  assert.match(doc, /^<!doctype html><html lang="en">/);
  assert.match(doc, /<p onclick="x\(\)" data-aic-key="e1">Hi<\/p>/);
  assert.match(doc, /<a href="https:\/\/example\.com\/a" data-aic-key="e2">out<\/a>/);
  assert.match(doc, /<script>window\.n = 1 < 2;<\/script>/);
  assert.equal(t.frame().attrs.get('sandbox'), 'allow-scripts');
});

// ---- 여러 요소 고르기(0.6.0, html-design.md 15절, rawdev 2026-11-26) ----
// 안쪽 문서는 Shift, Ctrl, Cmd 를 누른 채 고르면 add: true 를 붙이고, 지금 고른 요소(marks.picked)도 함께 잰다. 아래는 그 메시지를 흉내 낸다
const box = (x: number, y: number, width = 100, height = 20) => ({ x, y, width, height });
const m = (measured: Record<string, unknown>, texts: Record<string, string> = {}, viewport: Record<string, number> = VP) => ({ measured, missing: [], texts, viewport, open: [] });
const lastMarks = (t: Awaited<ReturnType<typeof setup>>) => t.toAgent.filter((x) => x.type === 'marks').at(-1)!.marks;
const outlineButton = (t: Awaited<ReturnType<typeof setup>>, id: string) => {
  const hit = findAll(t.side(), (e) => e.tag === 'button' && e.attrs.has('style') && findAll(e, (c) => c.className === 'id' && text(c) === id).length > 0);
  assert.equal(hit.length, 1, `요소 목록의 ${id} 버튼`);
  return hit[0];
};

test('여러 요소: Shift 로 누르면 더하고 고른 차례로 둔다. 잰 값은 이번 것이 앞서고 감싼 구역의 값은 두지 않으며, 보내면 논리가 함께 고른 요소로 읽는다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: m({}) });
  const [title, cta, hero, logo] = [t.idOf('title'), t.idOf('cta'), t.idOf('hero'), t.idOf('logo')];
  // 고르기 전의 안내에 더하며 고르는 방법이 한 문장 있다(편집 칸과 보내는 칸의 도움말)
  const hint = 'To pick several elements together, hold Shift or Ctrl (Cmd on a Mac) while you click or drag; clicking a picked element that way takes it out.';
  assert.ok(text(t.side()).includes(`With a keyboard, pick from the elements list below. ${hint}`));
  assert.ok(text(findAll(t.talk(), (e) => e.tag === 'details')[0]).includes(hint));
  await t.agent({ type: 'pick', path: ['title', 'hero'], m: m({ title: box(16, 484), hero: box(0, 0, 375, 760) }, { title: 'Garden on the Water' }) });
  assert.deepEqual(lastMarks(t).picked, ['title'], '안쪽 문서에 지금 고른 요소를 알린다');
  await t.agent({ type: 'pick', add: true, path: ['cta', 'hero'], m: m({ cta: box(16, 600), hero: box(0, 0, 375, 760), title: box(16, 470) }, { cta: 'See more', title: 'Garden on the Water' }, { ...VP, scrollY: 14 }) });
  const p = t.get('selection.payload');
  assert.equal(p.format, 'aic.html-design/selection-1');
  assert.equal(p.kind, 'elements');
  assert.deepEqual(p.elements, [title, cta]);
  assert.deepEqual(p.paths, { [title]: [title, hero], [cta]: [cta, hero] });
  assert.equal(p.element, undefined);
  assert.equal(p.path, undefined);
  assert.deepEqual(p.measured, { [title]: box(16, 470), [cta]: box(16, 600) }, '이번에 잰 값이 앞서고, 감싼 구역의 값은 두지 않는다');
  assert.deepEqual(p.texts, { [title]: 'Garden on the Water', [cta]: 'See more' });
  assert.deepEqual(p.labels, { [title]: 'h1 "Garden on the Water"', [cta]: 'a "See more"' });
  assert.equal(p.viewport.scrollY, 14, '화면 폭과 스크롤은 이번에 고른 것을 따른다');
  assert.equal(p.rev, await t.w.latest());
  assert.deepEqual(lastMarks(t).keys, ['title', 'cta'], '고른 요소 모두에 상자를 그린다');
  assert.deepEqual(lastMarks(t).picked, ['title', 'cta']);
  // 보내는 칸, 편집 칸
  assert.match(text(t.talk()), /Picked: 2 elements \(h1 "Garden on the Water", a "See more"\)\. Not sent to the AI yet\./);
  assert.match(text(t.talk()), /Edit directly/, '마지막에 고른 요소를 직접 고칠 수 있다');
  const s = text(t.side());
  assert.match(s, /Picked elements \(2\)h1 "Garden on the Water"a "See more"Edits below change only the last one picked\. Click one to pick only that element\./);
  assert.ok(s.includes(`Edit: a "See more" (${cta})`), '직접 고치기는 마지막에 고른 요소');
  assert.match(s, /h1 "Garden on the Water"16, 470 \/ 100×20-a "See more"16, 600 \/ 100×20-/, '잰 값 표는 고른 요소마다 한 줄');
  const current = findAll(t.side(), (e) => e.tag === 'button' && e.attrs.has('style') && e.attrs.get('aria-current') === 'true').map((e) => findAll(e, (c) => c.className === 'id').map(text).join());
  assert.deepEqual(current, [title, cta], '요소 목록에는 고른 요소 모두에 표시한다');
  // 셋째 요소를 다른 덩어리에서 더하면 record 는 두 덩어리다
  await t.agent({ type: 'pick', add: true, path: ['logo', 'header'], m: m({ logo: box(16, 10), header: box(0, 0, 375, 60), title: box(16, 470), cta: box(16, 600) }) });
  assert.deepEqual(t.get('selection.payload.elements'), [title, cta, logo]);
  await t.press(t.talk(), 'Send to AI');
  const share = t.calls.find((c) => c.method === 'shareSelection')!;
  assert.equal(share.params.payload.kind, 'elements');
  assert.deepEqual(share.params.records, [t.get("concept.body.elements.find((e) => e.key === 'title').block"), t.get("concept.body.elements.find((e) => e.key === 'logo').block")]);
  assert.deepEqual(t.calls.filter((c) => c.method === 'setPick').at(-1)!.params.records, share.params.records);
  assert.match(text(t.talk()), /Sent to the AI \(selection sel1\)\. 3 elements \(h1 "Garden on the Water", a "See more", a "Ripple Gallery"\), no message\./);
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const described = runner.call(htmlDesign, 'describeSelection' as 'describe', [snap, { selection: share.params.payload }] as never) as any;
  assert.deepEqual(described.targets, [title, cta, logo]);
  assert.match(described.text, /Picked elements \(3, in the order picked\):\n {2}\[title\] h1 "Garden on the Water", text at that time "Garden on the Water"\. x 16, y 470, 100×20\. In block pb2\n {2}\[cta\] a "See more", text at that time "See more"\. x 16, y 600, 100×20\. In block pb2\n {2}\[logo\] a "Ripple Gallery"\. x 16, y 10, 100×20\. In block pb1\nThe person picked these together\./);
  // 다시 그린 뒤 고른 요소 모두를 다시 잰다
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'style.set', input: { element: cta, property: 'padding-top', value: '18px' } }]));
  await t.run('refresh()');
  await t.settle();
  await t.agent({ type: 'ready', m: m({}) });
  assert.deepEqual(t.toAgent.filter((x) => x.type === 'measure').at(-1)!.keys, ['title', 'cta', 'logo']);
  await t.answerMeasure({ title: box(16, 470), cta: box(16, 600, 100, 40), logo: box(16, 10) });
  const report = t.calls.find((c) => c.method === 'reportMeasurement')!;
  assert.equal(report.params.selection, 'sel1');
  assert.deepEqual(Object.keys(report.params.payload.measured), [title, cta, logo]);
});

test('여러 요소: 고른 요소를 다시 Shift 로 누르면 빼고, 하나가 남으면 element, 모두 빼면 고른 것을 지운다. 고른 것이 없으면 보통으로 누른 것과 같다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: m({}) });
  const [title, cta, hero, caption] = [t.idOf('title'), t.idOf('cta'), t.idOf('hero'), t.idOf('caption')];
  await t.agent({ type: 'pick', path: ['title', 'hero'], m: m({ title: box(16, 484), hero: box(0, 0) }) });
  await t.agent({ type: 'pick', add: true, path: ['cta', 'hero'], m: m({ cta: box(16, 600), hero: box(0, 0), title: box(16, 484) }, { cta: 'See more' }) });
  await t.press(t.talk(), 'Send to AI');
  assert.equal(t.get('selection.shared.id'), 'sel1');
  // 제목을 다시 더하며 누르면 뺀다. 남은 하나는 element 이고 그 감싼 구역이 path 다
  await t.agent({ type: 'pick', add: true, path: ['title', 'hero'], m: m({ title: box(16, 484), hero: box(0, 0, 375, 760), cta: box(16, 600) }) });
  const one = t.get('selection.payload');
  assert.equal(one.kind, 'element');
  assert.equal(one.element, cta);
  assert.deepEqual(one.path, [cta, hero]);
  assert.equal(one.elements, undefined);
  assert.equal(one.paths, undefined);
  assert.deepEqual(Object.keys(one.measured).sort(), [cta, hero].sort());
  assert.deepEqual(one.labels, { [cta]: 'a "See more"', [hero]: t.get("concept.body.elements.find((e) => e.key === 'hero').label") });
  assert.equal(t.get('selection.shared'), null, '바뀐 선택은 아직 보내지 않은 것이다');
  assert.deepEqual(lastMarks(t).keys, ['cta']);
  assert.match(text(t.side()), /Picked elementElementa "See more" \(cta\)/);
  // 마지막 하나도 빼면 고른 것이 없다. 호스트에도 알린다
  await t.agent({ type: 'pick', add: true, path: ['cta', 'hero'], m: m({ cta: box(16, 600), hero: box(0, 0) }) });
  assert.equal(t.get('selection'), null);
  assert.equal(t.calls.filter((c) => c.method === 'setPick').at(-1)!.params, null);
  assert.equal(lastMarks(t), null);
  assert.match(text(t.side()), /Nothing is picked yet\./);
  // 고른 것이 없을 때 더하며 누르면 보통으로 누른 것과 같다
  await t.agent({ type: 'pick', add: true, path: ['caption', 'hero'], m: m({ caption: box(0, 420), hero: box(0, 0) }) });
  assert.equal(t.get('selection.payload.kind'), 'element');
  assert.equal(t.get('selection.payload.element'), caption);
  assert.notEqual(title, cta);
});

test('여러 요소: 영역을 고른 뒤 Shift 로 누르면 걸친 요소의 목록(없으면 간격의 두 요소)으로 바꿔 더하거나 빼고, 간격 값은 버린다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: m({}) });
  const [title, cta, caption, hero] = [t.idOf('title'), t.idOf('cta'), t.idOf('caption'), t.idOf('hero')];
  const gap = { a: 'caption', b: 'title', direction: 'vertical', px: 28 };
  await t.agent({ type: 'area', rect: { x: 0, y: 410, width: 375, height: 100 }, candidates: ['caption', 'title'], gap, m: m({ caption: box(0, 420), title: box(16, 484) }) });
  assert.equal(t.get('selection.payload.kind'), 'area');
  await t.agent({ type: 'pick', add: true, path: ['cta', 'hero'], m: m({ cta: box(16, 600), hero: box(0, 0), caption: box(0, 420), title: box(16, 484) }) });
  const p = t.get('selection.payload');
  assert.equal(p.kind, 'elements');
  assert.deepEqual(p.elements, [caption, title, cta]);
  for (const k of ['area', 'candidates', 'gap', 'element', 'path']) assert.equal(p[k], undefined, k);
  // 걸친 요소의 감싼 구역은 화면이 받은 요소 목록에서 찾는다
  assert.deepEqual(p.paths[caption], [caption, t.idOf('e3'), hero, t.idOf('e2')]);
  assert.deepEqual(p.paths[cta], [cta, hero]);
  assert.deepEqual(Object.keys(p.measured), [caption, title, cta]);
  // 걸친 요소가 없는 영역이면 간격의 두 요소다. 그 하나를 누르면 빼서 하나가 남는다
  await t.agent({ type: 'area', rect: { x: 20, y: 470, width: 300, height: 20 }, candidates: [], gap, m: m({ caption: box(0, 420), title: box(16, 484) }) });
  await t.agent({ type: 'pick', add: true, path: ['title', 'hero'], m: m({ title: box(16, 484), hero: box(0, 0), caption: box(0, 420) }) });
  const left = t.get('selection.payload');
  assert.equal(left.kind, 'element');
  assert.equal(left.element, caption);
  assert.deepEqual(left.path, [caption, t.idOf('e3'), hero, t.idOf('e2')]);
  assert.equal(left.gap, undefined);
});

test('여러 요소: Shift 로 끌면 걸친 요소(없으면 간격의 두 요소)를 더하고 빼지는 않는다. 더할 것이 없으면 선택을 그대로 두고 표시만 되돌린다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: m({}) });
  const [title, cta, caption, subtitle] = [t.idOf('title'), t.idOf('cta'), t.idOf('caption'), t.idOf('subtitle')];
  // 고른 것이 없을 때 더하며 끌면 보통의 영역이다
  await t.agent({ type: 'area', add: true, rect: { x: 0, y: 410, width: 375, height: 100 }, candidates: ['caption'], gap: null, m: m({ caption: box(0, 420) }) });
  assert.equal(t.get('selection.payload.kind'), 'area');
  await t.agent({ type: 'pick', path: ['title', 'hero'], m: m({ title: box(16, 484), hero: box(0, 0) }) });
  await t.agent({ type: 'area', add: true, rect: { x: 0, y: 470, width: 375, height: 200 }, candidates: ['title', 'subtitle', 'cta'], gap: null, m: m({ title: box(16, 484), subtitle: box(16, 560), cta: box(16, 600) }) });
  const p = t.get('selection.payload');
  assert.equal(p.kind, 'elements');
  assert.deepEqual(p.elements, [title, subtitle, cta], '이미 고른 제목은 빼지 않는다');
  assert.equal(p.area, undefined);
  const gen = t.get('selectionGen');
  const marksBefore = t.toAgent.filter((x) => x.type === 'marks').length;
  // 아무것도 걸치지 않은 곳을 더하며 끌면 그대로다. 끄는 동안 바뀐 표시는 되돌린다
  await t.agent({ type: 'area', add: true, rect: { x: 300, y: 5, width: 20, height: 20 }, candidates: [], gap: null, m: m({ title: box(16, 484), subtitle: box(16, 560), cta: box(16, 600) }) });
  assert.equal(t.get('selectionGen'), gen);
  assert.equal(t.toAgent.filter((x) => x.type === 'marks').length, marksBefore + 1);
  assert.deepEqual(lastMarks(t).keys, ['title', 'subtitle', 'cta']);
  // 걸친 요소가 없고 간격만 있으면 간격의 두 요소를 더한다(이미 있는 제목은 그대로)
  await t.agent({ type: 'area', add: true, rect: { x: 20, y: 470, width: 300, height: 10 }, candidates: [], gap: { a: 'caption', b: 'title', direction: 'vertical', px: 28 }, m: m({ caption: box(0, 420), title: box(16, 484) }) });
  assert.deepEqual(t.get('selection.payload.elements'), [title, subtitle, cta, caption]);
  assert.equal(t.get('selection.payload.gap'), undefined);
});

test('여러 요소: 처음 고른 뒤 작업본이 바뀌었으면(그린 기준이 다르면) 더하며 눌러도 새로 고른다. 함께 잰 앞 요소의 값은 두지 않는다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: m({}) });
  const [title, cta, hero] = [t.idOf('title'), t.idOf('cta'), t.idOf('hero')];
  await t.agent({ type: 'pick', path: ['title', 'hero'], m: m({ title: box(16, 484), hero: box(0, 0) }) });
  const firstRev = t.get('selection.payload.rev');
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'style.set', input: { element: title, property: 'font-size', value: '36px' } }]));
  await t.run('refresh()');
  await t.settle();
  await t.agent({ type: 'ready', m: m({}) });
  await t.answerMeasure({ title: box(16, 484, 343, 90) });
  assert.notEqual(t.get('drawn.base'), firstRev);
  await t.agent({ type: 'pick', add: true, path: ['cta', 'hero'], m: m({ cta: box(16, 620), hero: box(0, 0), title: box(16, 484, 343, 90) }) });
  const p = t.get('selection.payload');
  assert.equal(p.kind, 'element');
  assert.equal(p.element, cta);
  assert.equal(p.rev, await t.w.latest());
  assert.deepEqual(Object.keys(p.measured).sort(), [cta, hero].sort(), '앞 선택의 제목 값은 두지 않는다');
  assert.equal(p.labels[title], undefined);
});

test('여러 요소: 요소 목록과 고른 요소의 칩도 Shift, Ctrl, Cmd 로 더하거나 빼고, 스크롤과 직접 고치기, 파일 넣기는 마지막에 고른 요소에 한다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: m({}) });
  const [title, cta, hero, caption] = [t.idOf('title'), t.idOf('cta'), t.idOf('hero'), t.idOf('caption')];
  await t.agent({ type: 'pick', path: ['title', 'hero'], m: m({ title: box(16, 484), hero: box(0, 0) }) });
  const picks = t.calls.filter((c) => c.method === 'setPick').length;
  void outlineButton(t, cta).handlers.get('click')!({ shiftKey: true });
  await t.settle();
  // 더할 때는 고른 요소도 함께 잰다
  const req = t.toAgent.filter((x) => x.type === 'measure').at(-1)!;
  assert.deepEqual(req.keys, ['cta', 'e4', 'hero', 'e2', 'title']);
  await t.answerMeasure({ cta: box(16, 600), e4: box(16, 470, 343, 200), hero: box(0, 0), e2: box(0, 0), title: box(16, 484) });
  const p = t.get('selection.payload');
  assert.equal(p.kind, 'elements');
  assert.deepEqual(p.elements, [title, cta]);
  assert.deepEqual(p.paths[cta], [cta, t.idOf('e4'), hero, t.idOf('e2')]);
  assert.equal(t.calls.filter((c) => c.method === 'setPick').length, picks + 1);
  assert.equal(t.toAgent.filter((x) => x.type === 'show').at(-1)!.key, 'cta', '마지막에 고른 요소로 스크롤한다');
  const input = findAll(t.talk(), (e) => e.attrs.get('aria-label') === 'Message to the AI about what you picked')[0];
  assert.equal(input.focused, 0, '목록에서 고를 때는 보내는 칸으로 초점을 옮기지 않는다');
  // Ctrl 로 캡션을 더하고, Cmd(metaKey)로 제목을 뺀다
  void outlineButton(t, caption).handlers.get('click')!({ ctrlKey: true });
  await t.settle();
  await t.answerMeasure({ caption: box(0, 420), title: box(16, 484), cta: box(16, 600) });
  void outlineButton(t, title).handlers.get('click')!({ metaKey: true });
  await t.settle();
  await t.answerMeasure({ title: box(16, 484), cta: box(16, 600), caption: box(0, 420) });
  assert.deepEqual(t.get('selection.payload.elements'), [cta, caption]);
  assert.equal(t.toAgent.filter((x) => x.type === 'show').at(-1)!.key, 'caption');
  // 직접 고치기는 마지막에 고른 캡션이다
  t.type(t.side(), 'Value', '4px');
  await t.press(t.side(), 'Change style');
  assert.deepEqual(t.calls.filter((c) => c.method === 'applyOperation').at(-1)!.params.steps[0].input.element, caption);
  await t.agent({ type: 'ready', m: m({}) });
  // 고른 요소의 칩을 그냥 누르면 그 요소만 고른다
  await t.agent({ type: 'pick', path: ['title', 'hero'], m: m({ title: box(16, 484), hero: box(0, 0) }) });
  await t.agent({ type: 'pick', add: true, path: ['cta', 'hero'], m: m({ cta: box(16, 600), hero: box(0, 0), title: box(16, 484) }) });
  const chip = findAll(t.side(), (e) => e.tag === 'button' && e.className === 'chip' && text(e) === 'h1 "Garden on the Water"')[0];
  assert.equal(chip.attrs.get('aria-current'), 'false');
  void chip.handlers.get('click')!({});
  await t.settle();
  await t.answerMeasure({ title: box(16, 484) });
  assert.equal(t.get('selection.payload.kind'), 'element');
  assert.equal(t.get('selection.payload.element'), title);
  // 파일 넣기도 마지막에 고른 요소에 놓는다
  await t.agent({ type: 'pick', add: true, path: ['cta', 'hero'], m: m({ cta: box(16, 600), hero: box(0, 0), title: box(16, 484) }) });
  t.answers.pickFile = async () => ({ ok: true, file: { id: 'file-9', kind: 'image', fileName: 'a.png', width: 40, height: 30 } });
  await t.run('addFile()');
  await t.settle();
  const add = t.calls.filter((c) => c.method === 'applyOperation').at(-1)!.params.steps[0];
  assert.equal(add.op, 'file.add');
  assert.equal(add.input.element, cta);
});

test('AI 가 보인 곳(show): ready 에 supports 를 밝히고, 덩어리의 맨 바깥 요소를 AI 색으로 따로 칠하며 첫 요소로 한 번 옮긴다. 사람의 고른 것은 그대로다', async () => {
  const t = await setup();
  assert.deepEqual(t.posted[0], { aic: 1, event: 'ready', rendered: true, supports: ['show'] });
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  // 사람은 cta 를 골라 둔다
  await t.agent({ type: 'pick', path: ['cta', 'hero'], m: { measured: { cta: { x: 16, y: 600, width: 130, height: 48 } }, missing: [], texts: {}, viewport: VP, open: [] } });
  const blocks = t.get('concept.body.blocks') as Array<{ id: string }>;
  assert.ok(blocks.length >= 2, '샘플은 덩어리 여럿으로 시작한다');
  const b = blocks[1].id;
  const tops = t.get(`concept.body.elements.filter((e) => e.block === ${JSON.stringify(b)} && !e.parent).map((e) => e.key)`) as string[];
  assert.ok(tops.length > 0);
  const sent = t.toAgent.length;
  await t.host({ event: 'show', id: 'h1', targets: [b, 'zz'], zoom: true });
  const after = t.toAgent.slice(sent);
  const marks = after.filter((m) => m.type === 'marks').at(-1)!;
  assert.deepEqual(marks.marks.ai, tops, '덩어리의 맨 바깥 요소를 칠한다');
  assert.deepEqual(marks.marks.keys, ['cta'], '사람의 고른 것은 그대로다');
  assert.deepEqual(after.filter((m) => m.type === 'show').map((m) => m.key), [tops[0]], '첫 요소로 옮긴다. 확대는 하지 않는다');
  assert.equal(t.get('aiShow.placed'), true);
  assert.equal(t.calls.filter((c) => c.method === 'applyOperation').length, 0, '조작을 보내지 않는다');
  // 오른쪽 칸의 덩어리 목록에도 따로 표시한다
  t.run('sideOpen = true; render()');
  const rows = findAll(t.side(), (e) => e.tag === 'li' && e.attrs.get('data-ai-show') === b);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].className, 'ai-show');
  // 같은 id 는 무시하고, 다시 그려도 다시 옮기지 않는다
  const n = t.toAgent.length;
  await t.host({ event: 'show', id: 'h1', targets: [blocks[0].id] });
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  assert.deepEqual(t.toAgent.slice(n).filter((m) => m.type === 'show'), []);
  assert.deepEqual(t.toAgent.slice(n).filter((m) => m.type === 'marks').at(-1)!.marks.ai, tops, '다시 올린 안쪽 문서에도 칠한다');
});

test('AI 가 보인 곳(show): 보인 요소 안을 누르면 그대로, 다른 곳을 누르면 지우고 호스트에 알린다. 호스트의 show-clear 는 그 id 일 때만 지운다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const blocks = t.get('concept.body.blocks') as Array<{ id: string }>;
  const b = blocks[0].id;
  const tops = t.get(`concept.body.elements.filter((e) => e.block === ${JSON.stringify(b)} && !e.parent).map((e) => e.key)`) as string[];
  const other = t.get(`concept.body.elements.find((e) => e.block !== ${JSON.stringify(b)}).key`) as string;
  const clears = () => t.posted.filter((m) => m.event === 'show-clear');
  await t.host({ event: 'show', id: 'h2', targets: [b] });
  // 안쪽 문서가 알린 누른 곳. 보인 요소 안이면 그대로다
  await t.agent({ type: 'touch', path: ['inner-not-known', tops[0]] });
  assert.equal(t.get('aiShow.id'), 'h2');
  assert.deepEqual(clears(), []);
  await t.agent({ type: 'touch', path: [other] });
  assert.equal(t.get('aiShow'), null);
  assert.deepEqual(clears(), [{ aic: 1, event: 'show-clear', id: 'h2' }], '지운 id 를 호스트에 알려 띠도 닫게 한다');
  assert.equal(t.toAgent.filter((m) => m.type === 'marks').at(-1)!.marks, null, '칠한 것을 지운다');
  // 호스트가 보낸 show-clear 는 그 id 일 때만 지우고 되돌려 보내지 않는다
  await t.host({ event: 'show', id: 'h3', targets: [b] });
  await t.host({ event: 'show-clear', id: 'h2' });
  assert.equal(t.get('aiShow.id'), 'h3');
  await t.host({ event: 'show-clear', id: 'h3' });
  assert.equal(t.get('aiShow'), null);
  assert.equal(clears().length, 1);
});

test('AI 가 보인 곳(show): 참고 샘플을 보고 있으면 작업본으로 옮겨 칠하고, 아직 모르는 덩어리는 다시 읽은 뒤에 칠한다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const sample = t.get('concept.body.catalog[1].id') as string;
  t.run(`switchView(${JSON.stringify(sample)})`);
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  const b = (t.get('concept.body.blocks') as Array<{ id: string }>)[0].id;
  await t.host({ event: 'show', id: 'h4', targets: [b] });
  assert.equal(t.get('view'), 'work');
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  assert.ok((t.toAgent.filter((m) => m.type === 'marks').at(-1)!.marks.ai as string[]).length > 0);
  assert.equal(t.get('aiShow.placed'), true);
  // AI 가 방금 더한 덩어리
  const made = ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'block.write', as: '$새', input: { html: '<section><h2>새 덩어리</h2></section>' } }])).ids.$새 as string;
  const n = t.toAgent.length;
  await t.host({ event: 'show', id: 'h5', targets: [made] });
  assert.equal(t.get('aiShow.placed'), false, '아직 모르는 덩어리다');
  await t.host({ event: 'change', rev: null });
  await t.agent({ type: 'ready', m: { measured: {}, missing: [], texts: {}, viewport: VP, open: [] } });
  assert.equal(t.get('aiShow.placed'), true);
  const key = t.get(`concept.body.elements.find((e) => e.block === ${JSON.stringify(made)} && !e.parent).key`) as string;
  assert.deepEqual(t.toAgent.slice(n).filter((m) => m.type === 'show').map((m) => m.key), [key]);
});
