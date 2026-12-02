// 효과음 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM, 호스트, AudioContext 만 바꿔 끼운다(PNG 그림의 screen.test.ts 와 같은 방식).
// 논리가 없어도 돌도록 호스트는 sfx.md 6절의 JSON 을 손으로 만든 것으로 답하고(digest 와 length 는 src/synth.js 로 구한다), 조작은 화면이
// 보내는 모양을 받아 그 결과를 흉내 낸다. 실제 소리와 끌기, 작업의 파일은 브라우저와 코어에서만 되므로 check/core.check.mjs 가 본다.
// 여기서는 조작과 선택 내용의 모양, 재생한 값과 WAV 의 값이 같은 계산인지, 다시 읽은 뒤의 상태, 보기만 하는 화면, 언어를 본다.
// 논리(src/logic.ts 와 manifest.json)가 있으면 마지막 시험이 실제 논리로 화면을 돌린다. 없으면 건너뛴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { sfxDigest, sfxLength, sfxPeak, sfxQuantize, sfxReadWav, sfxRender, sfxWav } from './synth.js';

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
  clientHeight = 160;
  rect: { left: number; top: number; width: number; height: number } | null = null;
  lang = 'en';
  classList = {
    add: (c: string) => this.classList.toggle(c, true),
    remove: (c: string) => this.classList.toggle(c, false),
    toggle: (c: string, on?: boolean) => { const set = new Set(this.className.split(/\s+/).filter(Boolean)); const v = on ?? !set.has(c); if (v) set.add(c); else set.delete(c); this.className = [...set].join(' '); return v; },
    contains: (c: string) => this.className.split(/\s+/).includes(c),
  };
  constructor(public tag: string, public localName = tag) { super(); }
  get tagName() { return this.tag.toUpperCase(); }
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
  getAttribute(k: string) { return k === 'class' ? this.className : this.attrs.get(k) ?? null; }
  hasAttribute(k: string) { return this.attrs.has(k); }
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
  setPointerCapture() {}
  releasePointerCapture() {}
  getBoundingClientRect() { const r = this.rect ?? { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; return { ...r, right: r.left + r.width, bottom: r.top + r.height }; }
}

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const text = (n: unknown): string => (typeof n === 'string' ? n : n instanceof FakeEl ? n.textContent : '');
function findAll(n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) findAll(c, pred, out);
  return out;
}

// ---- 가짜 AudioContext ----

class FakeAudio {
  static made: FakeAudio[] = [];
  state = 'suspended';
  sampleRate = 48000;
  currentTime = 0;
  destination = {};
  buffers: Array<{ rate: number; data: Float32Array }> = [];
  sources: Array<{ buffer: any; started: number[] | null; stopped: boolean; onended: (() => void) | null }> = [];
  constructor() { FakeAudio.made.push(this); }
  createBuffer(_ch: number, n: number, rate: number) {
    const data = new Float32Array(n);
    this.buffers.push({ rate, data });
    return { length: n, sampleRate: rate, getChannelData: () => data, copyToChannel: (src: Float32Array) => data.set(src) };
  }
  createBufferSource() {
    const s: any = { buffer: null, started: null, stopped: false, onended: null, connect() {}, start(...a: number[]) { s.started = a; }, stop() { s.stopped = true; } };
    this.sources.push(s);
    return s;
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
}

// ---- sfx.md 6절의 JSON(손으로 만든 것) ----

function layer(id: string, extra: Json = {}): Json {
  return { id, name: '', wave: 'square', start: 0, length: 0.3, pitch: [], volume: [], duty: 0.5, harmonics: null, vibrato: null, filter: null, seed: 1, mute: false, ...extra };
}
/** 화면이 그대로 sfxRender 에 넣는 값이다. digest 와 length 는 같은 계산으로 채운다. */
function finish(state: Json): Json {
  for (const s of state.sounds) {
    s.digest = sfxDigest(s, s.layers);
    s.length = sfxLength(s, s.layers);
  }
  return state;
}
function scene(): Json {
  return finish({
    sounds: [
      {
        id: 's1', name: 'Jump', gain: 0.8, echo: null, wav: null,
        layers: [
          layer('l1', { name: 'body', wave: 'square', length: 0.3, pitch: [[0, 300], [0.3, 900]], volume: [[0, 0.8, 'exp'], [0.3, 0]] }),
          layer('l2', { wave: 'noise', start: 0.05, length: 0.1, pitch: [[0, 4000]], volume: [[0, 0.3]], filter: { type: 'lowpass', cutoff: [[0, 3000], [0.05, 500], [0.1, 800]], q: 0.707 } }),
        ],
        marks: [{ id: 'm1', name: 'takeoff', from: 0, to: 0.1 }],
      },
      { id: 's2', name: 'Boom', gain: 2, echo: null, wav: null, layers: [layer('l3', { wave: 'sine', length: 0.2, pitch: [[0, 110]], volume: [[0, 1]] })], marks: [] },
    ],
  });
}

interface Opts { caps?: Record<string, unknown>; state?: Json; editing?: string; host?: Record<string, (p: any) => Promise<unknown>> }

const FILES = { maxBytes: 1073741824, largeBytes: 10485760, addFile: true };

async function setup(opts: Opts = {}) {
  let state: Json = opts.state ?? scene();
  let rev = 1;
  let seq = 100;
  let tokenSeq = 0;
  let selSeq = 0;
  let fileSeq = 0;
  let rejectNext: string | null = null;
  const log: Array<{ type: 'call' | 'event'; method?: string; params?: any; raw?: any; event?: string; token?: string }> = [];
  const tokens = new Map<string, string>();
  let listener: ((e: unknown) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const parent: Record<string, unknown> = {};
  const soundOf = (id: string) => state.sounds.find((s: Json) => s.id === id);
  const layerAt = (id: string) => { for (const s of state.sounds) { const l = s.layers.find((x: Json) => x.id === id); if (l) return { s, l }; } return null; };
  /** 받은 조작을 손으로 만든 JSON 에 흉내 낸다. 점은 논리처럼 시각 차례로 정리한다. */
  function applyFake(steps: any[]) {
    const ids: Record<string, string> = {};
    const created: string[] = [];
    for (const st of steps) {
      const input = st.input;
      const newId = (p: string) => { const id = `${p}${(seq += 1)}`; if (st.as) ids[st.as] = id; created.push(id); return id; };
      const sorted = (pts: Json[]) => pts.map((p, i) => ({ p, i })).sort((a, b) => a.p[0] - b.p[0] || a.i - b.i).map((x) => x.p);
      if (st.op === 'sound.add') {
        const s = { id: newId('s'), name: input.name, gain: input.gain ?? 0.8, echo: input.echo ?? null, wav: null, layers: [], marks: [] };
        const at = input.after ? state.sounds.findIndex((x: Json) => x.id === input.after) + 1 : 0;
        state.sounds.splice(at, 0, s);
      } else if (st.op === 'sound.set') { const s = soundOf(input.sound); for (const k of ['name', 'gain', 'echo']) if (k in input) s[k] = input[k]; }
      else if (st.op === 'sound.copy') { const s = soundOf(input.sound); const c = { ...clone(s), id: newId('s'), name: input.name ?? `${s.name} copy`, wav: null }; state.sounds.push(c); }
      else if (st.op === 'sound.remove') state.sounds = state.sounds.filter((s: Json) => s.id !== input.sound);
      else if (st.op === 'layer.add') { const s = soundOf(input.sound); const { sound: _s, after: _a, ...rest } = input; s.layers.push(layer(newId('l'), rest)); }
      else if (st.op === 'layer.set') { const { l } = layerAt(input.layer)!; for (const [k, v] of Object.entries(input)) if (k !== 'layer') l[k] = v; }
      else if (st.op === 'layer.remove') { const { s } = layerAt(input.layer)!; s.layers = s.layers.filter((x: Json) => x.id !== input.layer); }
      else if (st.op === 'curve.set') { const { l } = layerAt(input.layer)!; if (input.curve === 'cutoff') l.filter.cutoff = sorted(input.points); else l[input.curve] = sorted(input.points); }
      else if (st.op === 'mark.add') soundOf(input.sound).marks.push({ id: newId('m'), name: input.name, from: input.from, ...(input.to !== undefined ? { to: input.to } : {}) });
      else if (st.op === 'mark.remove') for (const s of state.sounds) s.marks = s.marks.filter((m: Json) => m.id !== input.mark);
      else if (st.op === 'wav.set') soundOf(input.sound).wav = { file: input.file, digest: input.digest };
      else throw new Error(`가짜 호스트가 모르는 조작 ${st.op}`);
    }
    finish(state);
    rev += 1;
    return { ok: true, revision: `h${rev}`, ids, created, summary: `조작 ${steps.map((s) => s.op).join(', ')}`, notices: [], conflicts: [] };
  }
  const caps = { edit: true, selection: true, conceptSelection: true, conceptPick: true, output: ['html', 'svg', 'png'], files: FILES, ...(opts.caps ?? {}) };
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => {
      const token = `t${(tokenSeq += 1)}`;
      tokens.set(token, `h${rev}`);
      return { ok: true, base: `h${rev}`, body: clone(state), withOthers: clone(state), instance: 'p1', editing: { id: opts.editing ?? 'p1', title: 'Sound Effects', kind: 'concept' }, renderToken: token };
    },
    capabilities: async () => caps,
    applyOperation: async (req) => {
      if (rejectNext) { const summary = rejectNext; rejectNext = null; return { ok: false, error: 'INVALID_INPUT', summary }; }
      return applyFake(req.steps);
    },
    shareSelection: async () => ({ ok: true, selection: `sel${(selSeq += 1)}` }),
    setPick: async () => ({ ok: true }),
    saveOutput: async (p) => ({ ok: true, output: 'o1', artifact: 'a1', fileName: `sounds.${p.format}` }),
    addFile: async (p) => ({ ok: true, file: { id: `file-${(fileSeq += 1)}`, kind: 'other', mediaType: 'audio/wav', bytes: p.data.length, fileName: p.name, large: false, reduced: null } }),
    downloadFile: async (p) => ({ ok: true, fileName: p.fileName, bytes: 100, mediaType: 'audio/wav' }),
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
  // 화면 파일의 본문을 요소 나무로 만든다. 정적 요소의 부모가 있어야 closest('.lane') 같은 찾기가 된다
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
  const win: Record<string, any> = { addEventListener: (type: string, fn: Handler) => { if (type === 'message') listener = fn; winHandlers.set(type, [...(winHandlers.get(type) ?? []), fn]); }, AudioContext: FakeAudio };
  const env = vm.createContext({
    parent,
    Node: FakeNode,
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
  FakeAudio.made = [];
  vm.runInContext(SCRIPT, env);
  const run = (code: string) => vm.runInContext(code, env);
  const get = (code: string) => clone(vm.runInContext(code, env));
  const fn = (name: string) => (env as any)[name] as (...a: any[]) => any;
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
  const type = (r: FakeEl, aria: string, value: string) => {
    const hit = byAria(r, aria);
    assert.ok(hit, `${aria} 칸을 찾지 못함`);
    hit.fire('input', { target: { value } });
  };
  const calls = (method?: string) => log.filter((x) => x.type === 'call' && (!method || x.method === method));
  const ops = () => calls('applyOperation').map((c) => c.params);
  const lastOp = () => ops().at(-1)!.steps;
  const picks = () => calls('setPick').map((c) => c.params);
  const shares = () => calls('shareSelection').map((c) => c.params);
  const key = (k: Record<string, unknown>) => { const e = { preventDefault() {}, target: root, ...k }; for (const h of winHandlers.get('keydown') ?? []) h(e); };
  const emit = async (d: Record<string, unknown>) => { listener!({ source: parent, data: { aic: 1, ...d } }); await settle(); };
  /** 층 막대(가짜 요소). */
  const barOf = (id: string) => findAll(el('rows'), (e) => e.classList.contains('bar') && e.attrs.get('data-layer') === id)[0];
  const curveOf = (layerId: string, curve: string) => findAll(el('rows'), (e) => e.tag === 'svg' && e.attrs.get('data-layer') === layerId && e.attrs.get('data-curve') === curve)[0];
  const pointer = (target: FakeEl, x: number, y = 10, extra: Record<string, unknown> = {}) => ({ target, clientX: x, clientY: y, button: 0, pointerId: 1, ...extra });
  /** 누르고, 끌고, 놓는다. 끄는 곳은 화면 좌표의 x(와 y)다. */
  const dragOn = async (target: FakeEl, from: number[], to: number[], extra: Record<string, unknown> = {}) => {
    fn('startDrag')(pointer(target, from[0], from[1] ?? 10, extra));
    fn('moveDrag')(pointer(target, (from[0] + to[0]) / 2, ((from[1] ?? 10) + (to[1] ?? 10)) / 2, extra));
    fn('moveDrag')(pointer(target, to[0], to[1] ?? 10, extra));
    fn('endDrag')(pointer(target, to[0], to[1] ?? 10, extra));
    await settle();
  };
  const click = async (target: FakeEl, x: number, y = 10, extra: Record<string, unknown> = {}) => {
    fn('startDrag')(pointer(target, x, y, extra));
    fn('endDrag')(pointer(target, x, y, extra));
    await settle();
  };
  await settle();
  return {
    env, run, get, fn, settle, el, press, byAria, type, calls, ops, lastOp, picks, shares, key, emit, barOf, curveOf, dragOn, click, log, tokens, documentElement, win,
    state: () => state,
    setState: (s: Json) => { state = finish(s); rev += 1; },
    rev: () => `h${rev}`,
    reject: (summary: string) => { rejectNext = summary; },
  };
}

/** 시간 축의 길이가 a 초일 때 t 초의 가로 위치(시간 칸의 폭 800). */
const xAt = (tm: number, a: number) => (tm / a) * 800;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

// ---- 시험 ----

test('소리 계산: 화면 파일의 synth:begin 과 synth:end 사이가 src/synth.js 와 글자 그대로 같다', () => {
  const js = fs.readFileSync(path.join(here, 'synth.js'), 'utf8');
  const cut = (s: string) => {
    const a = s.indexOf('// synth:begin');
    const b = s.indexOf('// synth:end');
    assert.ok(a >= 0 && b > a, '표시 둘이 있다');
    return s.slice(a, b);
  };
  // 줄 끝은 받은 곳마다 다를 수 있어(CRLF, LF) 맞춘 뒤 견준다
  assert.equal(cut(html).replace(/\r\n/g, '\n'), cut(js).replace(/\r\n/g, '\n'));
  assert.equal(html.split('// synth:begin').length, 2, '표시는 한 번만 있다');
});

test('간단한 화면: 위쪽 줄은 아이콘 한 줄이고, 첫 효과음을 열어 파형과 층 막대를 그리며, 설정 칸과 보내는 칸과 쓰는 법은 숨긴 채 시작한다', async () => {
  const t = await setup();
  assert.deepEqual(t.log[0], { type: 'event', event: 'ready', token: undefined }, '화면 스크립트의 끝에서 ready 를 먼저 알린다');
  const bar = t.el('bar');
  const icons = findAll(bar, (e) => e.tag === 'button' && e.className.includes('icon'));
  for (const b of icons) assert.ok(b.attrs.get('aria-label') && b.attrs.get('title'), '아이콘 버튼에는 aria-label 과 title 이 있다');
  assert.deepEqual(icons.map((b) => b.attrs.get('aria-label')), ['Sound list', 'Play', 'Go to start', 'Selected layers only', 'Save WAV', 'Save', 'Settings', 'How to use']);
  assert.equal(t.byAria(bar, 'Play').attrs.get('title'), 'Play (Space)');
  assert.equal(t.el('panel').hidden, true, '설정 칸은 접힌 채 시작한다');
  assert.equal(t.el('help').hidden, true);
  assert.equal(t.el('talkBar').hidden, true, '보내는 칸은 고른 것이 있을 때만 뜬다');
  assert.equal(t.el('main').hidden, false);
  // 목록: 이름, 길이, WAV 상태 점. 첫 효과음이 열려 있다
  const list = t.el('list');
  assert.equal(text(findAll(list, (e) => e.tag === 'h2')[0]), '2 sounds');
  assert.deepEqual(findAll(list, (e) => e.tag === 'li').map((li) => `${li.className}|${text(li)}`), ['current|Jump0.3s', '|Boom0.2s']);
  assert.equal(t.get('currentId'), 's1');
  assert.ok(t.byAria(list, 'Add an empty sound'), '[+] 로 빈 효과음을 더한다');
  // 파형의 이름 칸과 재생 위치
  assert.match(text(t.el('waveLab')), /^Jump\s*Length 0\.3sPeak 0\.\d+$/);
  assert.equal(text(t.byAria(bar, 'Play position and length')), '0.00 / 0.30s');
  // 층 막대: 시간 축은 0.5초(효과음보다 조금 길게)이고 막대는 시작과 길이의 비율이다
  assert.equal(t.get('axis.len'), 0.5);
  assert.deepEqual([t.barOf('l1').style.left, t.barOf('l1').style.width], ['0%', '60%']);
  assert.deepEqual([t.barOf('l2').style.left, t.barOf('l2').style.width], ['10%', '20%']);
  assert.match(t.barOf('l1').attrs.get('title')!, /^body \(l1\): square, from 0s for 0\.3s\. Click to select it and show its curves/);
  // 눈금과 이름 붙은 시간
  const ruler = t.el('ruler');
  assert.deepEqual(findAll(ruler, (e) => e.className === 'tick').map((e) => text(e)), ['0', '0.05', '0.1', '0.15', '0.2', '0.25', '0.3', '0.35', '0.4', '0.45', '0.5']);
  assert.deepEqual(findAll(ruler, (e) => e.className.startsWith('mk')).map((e) => `${text(e)}@${e.style.left}/${e.style.width}`), ['takeoff@0%/calc(20% - 0%)']);
  // 다 그린 뒤 그 revision 의 토큰을 알린다
  const rendered = t.log.filter((m) => m.event === 'rendered').at(-1)!;
  assert.equal(t.tokens.get(rendered.token!), t.rev());
  // 쓰는 법과 설정 칸을 연다
  await t.press(bar, 'How to use');
  assert.match(text(t.el('help')), /^Click a sound in the list to open it\.[\s\S]*Selecting is enough: when you talk in the chat/);
  await t.press(bar, 'Settings');
  assert.equal(t.el('panel').hidden, false);
  assert.match(text(t.el('panel')), /Sound Jump \(s1\)No WAV yet/);
  await t.press(bar, 'Sound list');
  assert.equal(t.el('list').hidden, true, '목록을 접으면 작업 칸이 넓어진다');
  assert.equal(t.el('main').attrs.get('data-list'), 'closed');
});

test('파형: 표본을 시간 칸의 픽셀마다 sfxPeaks 로 줄여 그리고, 1 을 넘어 잘리는 곳은 빨갛게 칠하며 가장 큰 크기에 잘린다고 적는다', async () => {
  const t = await setup();
  const svg = t.el('waveSvg');
  const peakPath = findAll(svg, (e) => e.className === 'wv-peak')[0].attrs.get('d')!;
  // 0.3초 효과음이 0.5초 축의 800 픽셀에 그려지므로 480 칸이다
  assert.match(peakPath, /^M0 [\d.]+L0\.5 /);
  assert.ok(peakPath.includes('L479.5 ') && !peakPath.includes('L480.5 '), '효과음이 끝나는 곳까지만 그린다');
  assert.equal(findAll(svg, (e) => e.className === 'wv-clip').length, 0, 'Jump 는 잘리지 않는다');
  assert.equal(svg.attrs.get('viewBox'), '0 0 800 160');
  assert.equal(findAll(svg, (e) => e.className === 'wv-mark').length, 2, '이름 붙은 구간의 처음과 끝에 선을 긋는다');
  // Boom 은 크기 2 의 사인파라 1 을 넘는다
  await t.press(t.el('list'), 'Boom');
  const boom = t.state().sounds[1];
  const peak = sfxPeak(sfxRender(boom, boom.layers));
  assert.ok(peak > 1.9);
  const clips = findAll(svg, (e) => e.className === 'wv-clip');
  assert.ok(clips.length >= 2, `잘리는 곳이 여러 번 있다(${clips.length})`);
  assert.equal(clips[0].attrs.get('height'), '160');
  const lab = findAll(t.el('waveLab'), (e) => e.className === 'warn')[0];
  assert.equal(text(lab), `Peak ${r3(peak)}, clipped`);
  assert.match(lab.attrs.get('title')!, /The red parts of the waveform are cut off/);
  assert.equal(t.get('axis.len'), 0.3, '다른 효과음을 열면 그 효과음에 맞는 축을 고른다');
});

test('이름 붙은 시간: 겹치는 것은 눈금 줄의 아래 줄에 놓고 그만큼 눈금 줄을 높인다. 겹치지 않으면 한 줄이다', async () => {
  const s = scene();
  s.sounds[0].marks = [
    { id: 'm1', name: 'takeoff', from: 0, to: 0.1 },
    { id: 'm2', name: 'air', from: 0.1, to: 0.25 },
    { id: 'm3', name: 'whole', from: 0, to: 0.3 },
    { id: 'm4', name: 'peak', from: 0.12 },
  ];
  const t = await setup({ state: s });
  const tops = () => Object.fromEntries(findAll(t.el('ruler'), (e) => e.className.startsWith('mk')).map((e) => [text(e), e.style.top]));
  assert.deepEqual(tops(), { takeoff: '2px', air: '2px', whole: '18px', peak: '34px' });
  assert.equal(t.el('ruler').style.height, '66px');
  t.setState({ sounds: scene().sounds });
  await t.emit({ event: 'change', rev: t.rev() });
  assert.deepEqual(tops(), { takeoff: '2px' });
  assert.equal(t.el('ruler').style.height, '34px');
});

test('WAV 상태 점: wav.digest 가 지금 digest 와 같으면 같다, 다르면 옛 소리, 없으면 없다', async () => {
  const s = scene();
  s.sounds[0].wav = { file: 'file-7', digest: s.sounds[0].digest };
  s.sounds[1].wav = { file: 'file-8', digest: 'aaaaaaaa' };
  const t = await setup({ state: s });
  const dots = findAll(t.el('list'), (e) => e.tag === 'span' && e.className.startsWith('dot'));
  assert.deepEqual(dots.map((d) => [d.className, d.attrs.get('title')]), [
    ['dot ok', 'WAV up to date (file-7)'],
    ['dot old', 'WAV out of date: the sound changed after the WAV was made. Press Save WAV'],
  ]);
  const t2 = await setup();
  assert.deepEqual(findAll(t2.el('list'), (e) => e.tag === 'span' && e.className.startsWith('dot')).map((d) => d.className), ['dot none', 'dot none']);
});

test('고르기: 효과음, 층(Shift 로 여럿), 시간 구간, 곡선의 점, 이름 붙은 시간을 고르면 sfx.md 9절의 선택 내용이 되고 빈 칸은 빠진다', async () => {
  const t = await setup();
  // 목록에서 누르면 그 효과음 자체를 고른다
  await t.press(t.el('list'), 'Jump');
  assert.deepEqual(t.get('payloadOf(sel)'), { kind: 'aic.sfx/selection-1', sound: 's1', at: 0, playing: false });
  assert.equal(t.el('talkBar').hidden, false, '고른 바로 그때 보내는 칸이 뜬다');
  assert.match(text(t.el('talkBar')), /^Selected: Jump \(s1\)/);
  assert.equal(findAll(t.el('talkBar'), (e) => e.tag === 'select').length, 0, '보내는 칸에 역할 메뉴가 없다');
  // 층을 누르고 Shift 로 하나 더, 그리고 구간을 고르면 "이 층들의 이 구간" 이다
  await t.click(t.barOf('l1'), xAt(0.1, 0.5));
  await t.click(t.barOf('l2'), xAt(0.1, 0.5), 10, { shiftKey: true });
  await t.dragOn(t.el('waveSvg'), [xAt(0.05, 0.5)], [xAt(0.2, 0.5)]);
  assert.deepEqual(t.get('payloadOf(sel)'), { kind: 'aic.sfx/selection-1', sound: 's1', layers: ['l1', 'l2'], range: { from: 0.05, to: 0.2 }, at: 0.05, playing: false });
  assert.deepEqual(t.get('recordsOf(payloadOf(sel))'), ['s1', 'l1', 'l2']);
  assert.match(text(t.el('talkBar')), /^Selected: Jump \(s1\), body \(l1\), noise \(l2\), 0\.05s~0\.2s/);
  // Shift 로 이미 고른 층을 누르면 뺀다
  await t.click(t.barOf('l2'), xAt(0.1, 0.5), 10, { shiftKey: true });
  assert.deepEqual(t.get('sel.layers'), ['l1']);
  // 이름 붙은 시간을 누르면 그 구간이 고른 시간이 된다
  const mk = findAll(t.el('ruler'), (e) => e.attrs.get('data-mark') === 'm1')[0];
  await t.click(mk, xAt(0.05, 0.5));
  assert.deepEqual(t.get('payloadOf(sel)'), { kind: 'aic.sfx/selection-1', sound: 's1', layers: ['l1'], range: { from: 0, to: 0.1 }, mark: 'm1', at: 0, playing: false });
  assert.match(text(t.el('talkBar')), /"takeoff" 0s~0\.1s/);
  assert.deepEqual(t.get('recordsOf(payloadOf(sel))'), ['s1', 'l1', 'm1']);
  // 곡선의 점을 누르면 점만 남는다
  const pitch = t.curveOf('l1', 'pitch');
  assert.ok(pitch, '층을 누르면 그 층의 곡선이 펼쳐진다');
  const pt = findAll(pitch, (e) => e.attrs.get('data-index') === '1')[0];
  await t.click(pt, xAt(0.3, 0.5));
  assert.deepEqual(t.get('payloadOf(sel)'), { kind: 'aic.sfx/selection-1', sound: 's1', points: [{ layer: 'l1', curve: 'pitch', index: 1 }], at: 0, playing: false });
  assert.match(text(t.el('talkBar')), /point 2 of the Pitch of body \(l1\)/);
  // 파형을 누르기만 하면 재생 위치가 옮겨지고 점과 구간은 풀린다. 남은 것이 없으면 고른 것이 없다
  await t.click(t.el('waveSvg'), xAt(0.25, 0.5));
  assert.equal(t.get('now'), 0.25);
  assert.equal(t.get('sel'), null);
  assert.equal(t.el('talkBar').hidden, true);
  // Esc 는 고른 것을 푼다
  await t.click(t.barOf('l1'), xAt(0.1, 0.5));
  t.key({ key: 'Escape', code: 'Escape' });
  assert.equal(t.get('sel'), null);
});

test('보내는 칸: Enter 로 보내되 한글 조합 중의 Enter 는 보내지 않고, 끄는 동안 숨으며, 보낸 선택 내용에 at 과 playing 이 있다', async () => {
  const t = await setup();
  await t.click(t.barOf('l1'), xAt(0.1, 0.5));
  t.type(t.el('talkBar'), 'What to say about this selection', '더 높게');
  const box = t.byAria(t.el('talkBar'), 'What to say about this selection');
  box.fire('keydown', { key: 'Enter', isComposing: true, keyCode: 229, preventDefault() {} });
  await t.settle();
  assert.equal(t.shares().length, 0, '조합을 끝내는 Enter 는 보내지 않는다');
  box.fire('keydown', { key: 'Enter', isComposing: false, keyCode: 13, preventDefault() {} });
  await t.settle();
  const shared = t.shares().at(-1)!;
  assert.deepEqual([shared.role, shared.said, shared.base], ['change', '더 높게', t.rev()]);
  assert.deepEqual(shared.payload, { kind: 'aic.sfx/selection-1', sound: 's1', layers: ['l1'], at: 0, playing: false });
  assert.deepEqual(shared.records, ['s1', 'l1']);
  assert.match(text(t.el('talkBar')), /sent \(sel1\)/);
  assert.equal(text(t.el('toast')), 'Sent selection sel1 and your words to the AI');
  // 알림은 보내는 칸의 바로 아래에 뜬다(칸의 글을 가리지 않게). 가짜 요소의 아래 끝은 160 이다
  assert.equal(t.el('toast').style.top, '166px');
  // 끄는 동안에는 숨고 놓으면 다시 뜬다
  t.fn('startDrag')({ target: t.el('waveSvg'), clientX: 10, clientY: 10, button: 0, pointerId: 1 });
  t.fn('moveDrag')({ target: t.el('waveSvg'), clientX: 200, clientY: 10, pointerId: 1 });
  assert.equal(t.el('talkBar').hidden, true);
  t.fn('endDrag')({ target: t.el('waveSvg'), clientX: 200, clientY: 10, pointerId: 1 });
  await t.settle();
  assert.equal(t.el('talkBar').hidden, false);
});

test('고르기만 한 것: 고른 것이 바뀔 때 setPick 으로 알리고, 같은 것은 다시 알리지 않으며, 풀면 null 이다. 옛 호스트에는 알리지 않는다', async () => {
  const t = await setup();
  assert.deepEqual(t.picks(), []);
  await t.click(t.barOf('l1'), xAt(0.1, 0.5));
  assert.deepEqual(t.picks(), [{ base: t.rev(), payload: { kind: 'aic.sfx/selection-1', sound: 's1', layers: ['l1'], at: 0, playing: false }, records: ['s1', 'l1'] }]);
  // 다시 읽기만 한 때는 알리지 않는다
  await t.emit({ event: 'change', rev: t.rev() });
  assert.equal(t.picks().length, 1);
  // 재생 위치를 손으로 옮기면 at 이 바뀐다
  t.run('setNow(0.12, true)');
  await t.settle();
  assert.equal(t.picks().at(-1).payload.at, 0.12);
  t.run('clearSel()');
  await t.settle();
  assert.equal(t.picks().at(-1), null);
  const old = await setup({ caps: { conceptPick: false } });
  await old.click(old.barOf('l1'), xAt(0.1, 0.5));
  assert.deepEqual(old.picks(), []);
});

test('층 막대: 끌면 시작을 옮기고 오른쪽 끝을 끌면 길이를 바꿔 layer.set 을 보낸다. 끄는 동안은 그린 막대만 옮기고, 끝은 10초를 넘지 않는다', async () => {
  const t = await setup();
  const b = t.barOf('l2');
  // 0.1초 오른쪽으로 끈다(0.005초에 맞춘다)
  t.fn('startDrag')({ target: b, clientX: xAt(0.1, 0.5), clientY: 10, button: 0, pointerId: 1 });
  t.fn('moveDrag')({ target: b, clientX: xAt(0.201, 0.5), clientY: 10, pointerId: 1 });
  assert.equal(b.style.left, '30%', '끄는 동안 그린 막대가 따라온다');
  assert.equal(t.ops().length, 0, '끄는 동안은 보내지 않는다');
  t.fn('endDrag')({ target: b, clientX: xAt(0.201, 0.5), clientY: 10, pointerId: 1 });
  await t.settle();
  assert.deepEqual(t.lastOp(), [{ op: 'layer.set', input: { layer: 'l2', start: 0.15 } }]);
  assert.equal(t.state().sounds[0].layers[1].start, 0.15);
  // 오른쪽 끝을 끌어 길이를 늘린다. Alt 면 천분의 일 초까지 그대로다
  const grip = findAll(t.barOf('l1'), (e) => e.className === 'grip')[0];
  await t.dragOn(grip, [xAt(0.3, 0.5)], [xAt(0.4123, 0.5)], { altKey: true });
  assert.deepEqual(t.lastOp(), [{ op: 'layer.set', input: { layer: 'l1', length: 0.412 } }]);
  // 왼쪽 끝 밖으로 끌어도 시작은 0 이다
  await t.dragOn(t.barOf('l2'), [xAt(0.2, 0.5)], [-500]);
  assert.deepEqual(t.lastOp(), [{ op: 'layer.set', input: { layer: 'l2', start: 0 } }]);
  // 끝을 10초 넘게 끌 수 없다
  t.run(`liveBar(drag = { type: 'bar', layer: 'l1', mode: 'end', s0: 9, len0: 0.5, start: { raw: 0 } }, 5, false)`);
  assert.deepEqual(t.get('drag.live'), { length: 1 });
  t.run('drag = null');
  // 누르기만 하면 그 층을 고르고 곡선을 펼친다. 움직이지 않은 막대는 보내지 않는다
  const before = t.ops().length;
  await t.click(t.barOf('l1'), xAt(0.1, 0.5));
  assert.equal(t.ops().length, before);
  assert.deepEqual(t.get('sel.layers'), ['l1']);
  assert.equal(t.get('openLayer'), 'l1');
  assert.ok(t.curveOf('l1', 'pitch') && t.curveOf('l1', 'volume'));
  assert.equal(t.curveOf('l1', 'cutoff'), undefined, '필터가 없으면 기준 곡선이 없다');
  // 거절되면 논리의 글을 보이고 다시 읽어 그린다
  t.reject('start + length must be 10 or less');
  await t.dragOn(t.barOf('l1'), [xAt(0.1, 0.5)], [xAt(0.2, 0.5)]);
  assert.equal(text(t.el('toast')), 'start + length must be 10 or less');
  assert.equal(t.barOf('l1').style.left, '0%', '거절되면 막대가 제자리다');
});

test('곡선: 펼친 층의 높이와 크기(필터가 있으면 기준) 곡선을 소리와 같은 계산으로 그리고, 점을 끌면 curve.set 을 시각 차례로 보내 그 점을 고른다', async () => {
  const t = await setup();
  await t.click(t.barOf('l2'), xAt(0.1, 0.5));
  assert.deepEqual(findAll(t.el('rows'), (e) => e.className.startsWith('trow curve')).map((e) => e.attrs.get('data-curve')), ['pitch', 'volume', 'cutoff']);
  assert.match(text(t.el('rows')), /Noise rate/, '잡음의 높이 곡선은 빠르기다');
  const cut = t.curveOf('l2', 'cutoff');
  cut.rect = { left: 0, top: 0, width: 800, height: 64 };
  // 점은 층의 시작(0.05초)에서 잰 시각에 놓인다
  const dots = findAll(cut, (e) => e.tag === 'circle');
  assert.deepEqual(dots.map((d) => d.attrs.get('cx')), [String(xAt(0.05, 0.5)), String(xAt(0.1, 0.5)), String(xAt(0.15, 0.5))]);
  assert.match(text(dots[0]), /^Point 1: 0s, 3000 Hz \(F#7\), steady$/);
  // 첫 점을 두 번째 점 뒤로 가로로만 끌면 값은 그대로이고, 정리된 차례에서 두 번째가 된다
  const y = Number(dots[0].attrs.get('cy'));
  await t.dragOn(dots[0], [xAt(0.05, 0.5), y], [xAt(0.13, 0.5), y]);
  assert.deepEqual(t.lastOp(), [{ op: 'curve.set', input: { layer: 'l2', curve: 'cutoff', points: [[0.05, 500], [0.08, 3000], [0.1, 800]] } }]);
  assert.deepEqual(t.get('sel.points'), [{ layer: 'l2', curve: 'cutoff', index: 1 }], '옮긴 점의 새 번호를 고른다');
  // 크기 곡선의 점을 세로로만 끌면 시각은 그대로이고 값이 바뀐다(0~1.1 범위, 세로 64 의 가운데는 0.55)
  const vol = t.curveOf('l2', 'volume');
  vol.rect = { left: 0, top: 0, width: 800, height: 64 };
  const v0 = findAll(vol, (e) => e.tag === 'circle')[0];
  await t.dragOn(v0, [Number(v0.attrs.get('cx')), Number(v0.attrs.get('cy'))], [Number(v0.attrs.get('cx')), 32]);
  assert.deepEqual(t.lastOp(), [{ op: 'curve.set', input: { layer: 'l2', curve: 'volume', points: [[0, 0.55]] } }]);
  // 두 번 누르면 그곳에 점이 더해지고 그 점이 골라진다
  const pitch = t.curveOf('l2', 'pitch');
  pitch.rect = { left: 0, top: 0, width: 800, height: 64 };
  t.el('tracks').fire('dblclick', { target: pitch, clientX: xAt(0.1, 0.5), clientY: 32 });
  await t.settle();
  const added = t.lastOp()[0];
  assert.equal(added.op, 'curve.set');
  assert.equal(added.input.points.length, 2);
  assert.deepEqual(added.input.points[0], [0, 4000]);
  assert.equal(added.input.points[1][0], 0.05);
  assert.deepEqual(t.get('sel.points'), [{ layer: 'l2', curve: 'pitch', index: 1 }]);
  // Delete 는 고른 점을 지운다
  t.key({ key: 'Delete', code: 'Delete' });
  await t.settle();
  assert.deepEqual(t.lastOp(), [{ op: 'curve.set', input: { layer: 'l2', curve: 'pitch', points: [[0, 4000]] } }]);
  assert.equal(t.get('sel'), null);
  // 그린 곡선은 소리와 같은 계산(sfxCurveAt)이다: l1 의 높이는 300 Hz 에서 900 Hz 로 음의 높이로 고르게 오른다
  await t.click(t.barOf('l1'), xAt(0.1, 0.5));
  const line = findAll(t.curveOf('l1', 'pitch'), (e) => e.className === 'cv-line')[0].attrs.get('d')!;
  const ys = [...line.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((m) => Number(m[2]));
  const mid = ys[Math.floor(ys.length / 2)];
  assert.ok(Math.abs(mid - (ys[0] + ys.at(-1)!) / 2) < 1.5, `로그 축에서 가운데 값이 가운데에 있다(${ys[0]}, ${mid}, ${ys.at(-1)})`);
});

test('구간: 파형이나 눈금 줄을 끌면 구간을 고르고 재생 위치가 그 처음으로 간다. 끄는 동안 띠가 따라오고 설정 칸에서 이름을 붙인다', async () => {
  const t = await setup();
  t.fn('startDrag')({ target: t.el('waveSvg'), clientX: xAt(0.2, 0.5), clientY: 10, button: 0, pointerId: 1 });
  t.fn('moveDrag')({ target: t.el('waveSvg'), clientX: xAt(0.1, 0.5), clientY: 10, pointerId: 1 });
  const bandRect = findAll(t.el('waveSvg'), (e) => e.attrs.get('id') === 'waveBand')[0];
  assert.equal(bandRect.attrs.get('visibility'), 'visible');
  assert.equal(bandRect.attrs.get('x'), String(xAt(0.1, 0.5)));
  t.fn('endDrag')({ target: t.el('waveSvg'), clientX: xAt(0.1, 0.5), clientY: 10, pointerId: 1 });
  await t.settle();
  assert.deepEqual(t.get('sel.range'), { from: 0.1, to: 0.2 });
  assert.equal(t.get('now'), 0.1);
  assert.match(text(t.el('ruler')), /Range 0\.1s~0\.2s/);
  await t.press(t.el('bar'), 'Settings');
  t.type(t.el('panel'), 'Mark name', 'landing');
  await t.press(t.el('panel'), 'Add mark');
  assert.deepEqual(t.lastOp(), [{ op: 'mark.add', input: { sound: 's1', name: 'landing', from: 0.1, to: 0.2 } }]);
  // 이름 붙은 시간을 고르면 지우기가 보인다
  const mk = findAll(t.el('ruler'), (e) => e.attrs.get('data-mark') === 'm101')[0];
  await t.click(mk, 0);
  await t.press(t.el('panel'), 'Delete mark');
  assert.deepEqual(t.lastOp(), [{ op: 'mark.remove', input: { mark: 'm101' } }]);
});

test('재생: 처음 누를 때 AudioContext 를 만들고, sfxQuantize(sfxRender(...)) 를 그대로 재생하며, 구간과 고른 층만 듣기를 따른다', async () => {
  const t = await setup();
  assert.equal(FakeAudio.made.length, 0, '누르기 전에는 AudioContext 를 만들지 않는다');
  await t.press(t.el('bar'), 'Play');
  assert.equal(FakeAudio.made.length, 1);
  const a = FakeAudio.made[0];
  const s1 = t.state().sounds[0];
  const want = sfxQuantize(sfxRender(s1, s1.layers));
  assert.equal(a.buffers[0].rate, 44100);
  assert.ok(Buffer.from(a.buffers[0].data.buffer).equals(Buffer.from(want.buffer)), '재생한 값이 WAV 에 들어가는 값과 표본 하나까지 같다');
  assert.deepEqual(a.sources[0].started, [0, 0, want.length / 44100]);
  assert.equal(t.get('playing'), true);
  assert.equal(t.byAria(t.el('bar'), 'Stop').attrs.get('title'), 'Stop (Space)');
  const last = t.get('window.__sfxLast');
  assert.deepEqual([last.kind, last.sound, last.digest, last.samples, last.only], ['play', 's1', s1.digest, want.length, null]);
  assert.equal(t.documentElement.getAttribute('data-sfx-last'), JSON.stringify(t.win.__sfxLast), '확인용 표시를 html 의 속성에도 둔다');
  // 재생 위치는 AudioContext 의 시각을 따라 간다
  a.currentTime = 0.1;
  t.run('tick()');
  assert.equal(t.get('now'), 0.1);
  // Space 로 멈추면 그 위치에 남는다
  t.key({ code: 'Space', key: ' ' });
  assert.equal(t.get('playing'), false);
  assert.equal(a.sources[0].stopped, true);
  assert.equal(t.get('now'), 0.1);
  // 구간을 고르면 그 구간만, 끝까지 재생하면 시작한 곳으로 돌아간다
  t.run('pickRange(0.05, 0.15)');
  t.run('togglePlay()');
  assert.deepEqual(a.sources[1].started?.map(r3), [0, 0.05, 0.1]);
  a.sources[1].onended?.();
  assert.equal(t.get('playing'), false);
  assert.equal(t.get('now'), 0.05);
  // 고른 층만 듣기: l2 만 넣어 만든다
  await t.click(t.barOf('l2'), xAt(0.1, 0.5));
  await t.press(t.el('bar'), 'Selected layers only');
  assert.equal(t.byAria(t.el('bar'), 'Selected layers only').attrs.get('aria-pressed'), 'true');
  t.run('now = 0; togglePlay()');
  const only = sfxQuantize(sfxRender(s1, s1.layers, { only: ['l2'] }));
  assert.ok(Buffer.from(a.buffers.at(-1)!.data.buffer).equals(Buffer.from(only.buffer)));
  assert.deepEqual(t.get('window.__sfxLast.only'), ['l2']);
  t.run('togglePlay()');
  // 재생 중의 선택 내용은 playing 이 참이다
  t.run('togglePlay()');
  assert.equal(t.get('payloadOf(sel).playing'), true);
});

test('WAV 저장: sfxWav(sfxRender(...)) 를 효과음 이름의 .wav 로 addFile 에 올리고 그 파일과 지문으로 wav.set 을 보낸다. 재생한 값과 같은 값이다', async () => {
  const t = await setup();
  await t.press(t.el('bar'), 'Play');
  const played = t.get('window.__sfxLast');
  t.run('togglePlay()');
  await t.press(t.el('bar'), 'Save WAV');
  const add = t.calls('addFile');
  assert.equal(add.length, 1);
  const s1 = scene().sounds[0];
  const bytes = sfxWav(sfxRender(s1, s1.layers));
  assert.equal(add[0].raw.name, 'Jump.wav');
  assert.ok(add[0].raw.data instanceof Uint8Array || ArrayBuffer.isView(add[0].raw.data), '바이트를 typed array 로 넘긴다(base64 가 아니다)');
  assert.ok(Buffer.from(add[0].raw.data).equals(Buffer.from(bytes)), 'WAV 바이트가 같은 계산이다');
  // 다시 읽은 WAV 의 값이 재생한 값과 같다
  const back = sfxReadWav(Buffer.from(add[0].raw.data))!;
  assert.ok(Buffer.from(back.samples.buffer).equals(Buffer.from(sfxQuantize(sfxRender(s1, s1.layers)).buffer)));
  const made = t.get('window.__sfxLast');
  assert.deepEqual([made.kind, made.samples, made.sum, made.bytes], ['wav', played.samples, played.sum, bytes.length], '재생한 값과 WAV 의 지문이 같다');
  assert.deepEqual(t.lastOp(), [{ op: 'wav.set', input: { sound: 's1', file: 'file-1', digest: s1.digest } }]);
  assert.equal(text(t.el('toast')), 'Saved WAV Jump.wav as file-1');
  assert.equal(findAll(t.el('list'), (e) => e.tag === 'span' && e.className.startsWith('dot'))[0].className, 'dot ok');
  // 이미 같은 WAV 가 있으면 다시 올리지 않는다
  await t.press(t.el('bar'), 'Save WAV');
  assert.equal(t.calls('addFile').length, 1);
  assert.equal(text(t.el('toast')), 'The WAV is already up to date (file-1)');
  // 소리가 바뀌면 옛 WAV 가 되고, 다시 저장하면 새 파일이다
  await t.dragOn(t.barOf('l2'), [xAt(0.1, 0.5)], [xAt(0.2, 0.5)]);
  assert.equal(findAll(t.el('list'), (e) => e.tag === 'span' && e.className.startsWith('dot'))[0].className, 'dot old');
  await t.press(t.el('bar'), 'Save WAV');
  assert.equal(t.calls('addFile').length, 2);
  assert.equal(t.lastOp()[0].input.file, 'file-2');
  // 파일 이름에 쓰지 못하는 글자는 뺀다
  assert.equal(t.get(`wavName({ id: 's9', name: 'a/b:c?' })`), 'a b c.wav');
  assert.equal(t.get(`wavName({ id: 's9', name: '' })`), 's9.wav');
});

test('WAV 저장: 사람이 큰 파일 올리기를 그만두면 보내지 않고, addFile 이 없는 호스트에서는 버튼이 없으며, 호스트가 downloadFile 을 알리면 단 파일을 이어서 내려받는다', async () => {
  const cancel = await setup({ host: { addFile: async () => ({ ok: false, cancelled: true }) } });
  await cancel.press(cancel.el('bar'), 'Save WAV');
  assert.equal(cancel.ops().length, 0);
  const old = await setup({ caps: { files: { maxBytes: 1, largeBytes: 1 } } });
  assert.equal(old.byAria(old.el('bar'), 'Save WAV').hidden, true, 'addFile 을 모르는 호스트에서는 숨긴다');
  assert.equal(await old.run('saveWav()'), null);
  // downloadFile 을 모르는 호스트(기본)에서는 내려받지 않는다. 저장 메뉴의 saveOutput 도 부르지 않는다
  const plain = await setup();
  await plain.press(plain.el('bar'), 'Save WAV');
  assert.deepEqual([plain.calls('downloadFile').length, plain.calls('saveOutput').length], [0, 0]);
  const wav = await setup({ caps: { files: { ...FILES, download: true } } });
  assert.match(wav.byAria(wav.el('bar'), 'Save WAV').attrs.get('title')!, /keeps it with the work and downloads it/);
  await wav.press(wav.el('bar'), 'Save WAV');
  // 올린 파일을 wav.set 으로 단 뒤 그 파일 id 와 효과음 이름의 .wav 로 내려받는다. 바이트는 보내지 않는다
  assert.deepEqual(wav.calls('downloadFile').map((c) => c.params), [{ file: 'file-1', fileName: 'Jump.wav' }]);
  assert.equal(wav.calls('saveOutput').length, 0);
  assert.equal(text(wav.el('toast')), 'Downloaded Jump.wav (file-1)');
  // 이미 같은 WAV 가 있으면 다시 올리지 않고 그 파일을 내려받는다
  await wav.press(wav.el('bar'), 'Save WAV');
  assert.equal(wav.calls('addFile').length, 1);
  assert.deepEqual(wav.calls('downloadFile').at(-1)!.params, { file: 'file-1', fileName: 'Jump.wav' });
  // 코어가 거절하면 그 까닭을 보인다
  const no = await setup({ caps: { files: { ...FILES, download: true } }, host: { downloadFile: async () => ({ ok: false, error: 'INVALID_STATE', summary: 'Jump.wav 의 원본을 지워서 내려받을 수 없습니다' }) } });
  await no.press(no.el('bar'), 'Save WAV');
  assert.equal(text(no.el('toast')), 'Jump.wav 의 원본을 지워서 내려받을 수 없습니다');
  assert.equal(no.lastOp()[0].op, 'wav.set', 'WAV 는 작업에 달린 채로 남는다');
});

test('저장 메뉴: 코어가 밝힌 형식만 켜고, "열어 둔 효과음만" 은 보기를 받는 호스트에서만 보이며 view 로 보낸다', async () => {
  const t = await setup();
  const bar = t.el('bar');
  await t.press(bar, 'Save waveform as SVG');
  await t.press(bar, 'Save waveform as PNG');
  await t.press(bar, 'Save as HTML page');
  assert.deepEqual(t.calls('saveOutput').map((c) => c.params), [{ base: t.rev(), format: 'svg' }, { base: t.rev(), format: 'png' }, { base: t.rev(), format: 'html' }]);
  assert.equal(text(t.el('toast')), 'Saved: sounds.html');
  assert.equal(findAll(bar, (e) => e.tag === 'label' && e.className === 'check')[0].hidden, true);
  const v = await setup({ caps: { outputView: true } });
  const box = v.byAria(v.el('bar'), 'Only the open sound');
  box.fire('change', { target: { checked: true } });
  await v.press(v.el('bar'), 'Save waveform as SVG');
  assert.deepEqual(v.calls('saveOutput').at(-1)!.params, { base: v.rev(), format: 'svg', view: { sound: 's1' } });
  const none = await setup({ caps: { output: [] } });
  assert.ok(findAll(none.el('bar'), (e) => e.tag === 'button' && text(e) === 'Save waveform as SVG')[0].attrs.has('disabled'));
  assert.match(text(none.el('bar')), /Saving is not available on this screen/);
});

test('설정 칸: 효과음(이름, 크기, 메아리), 층(파형, 필터, 떨림, 끄기), 점(시각, 값, 변하는 방식)을 바꾼 칸만 보내고, 틀린 값은 보내지 않는다', async () => {
  const t = await setup();
  await t.press(t.el('bar'), 'Settings');
  const panel = t.el('panel');
  t.type(panel, 'Name', 'Big jump');
  t.type(panel, 'Volume (0 to 2)', '0.6');
  t.type(panel, 'Echo delay (s)', '0.12');
  await t.press(panel, 'Apply sound settings');
  assert.equal(t.ops().length, 0, '메아리 값이 하나만 있으면 보내지 않는다');
  assert.match(text(t.el('toast')), /Write all three echo values/);
  t.type(panel, 'Echo feedback', '0.4');
  t.type(panel, 'Echo mix', '0.3');
  await t.press(panel, 'Apply sound settings');
  assert.deepEqual(t.lastOp(), [{ op: 'sound.set', input: { sound: 's1', name: 'Big jump', gain: 0.6, echo: { delay: 0.12, feedback: 0.4, mix: 0.3 } } }]);
  // 층: 고른 층의 설정이다
  await t.click(t.barOf('l1'), xAt(0.1, 0.5));
  assert.match(text(panel), /Layer body \(l1\)/);
  const wave = t.byAria(panel, 'Wave');
  wave.fire('change', { target: { value: 'harmonics' } });
  t.type(panel, 'Harmonics (first is the base tone)', '1, 0.5, 0.25');
  t.byAria(panel, 'Filter').fire('change', { target: { value: 'highpass' } });
  t.type(panel, 'Vibrato rate (Hz)', '6');
  t.type(panel, 'Vibrato depth (semitones)', '0.5');
  t.byAria(panel, 'Mute this layer').fire('change', { target: { checked: true } });
  await t.press(panel, 'Apply layer settings');
  assert.deepEqual(t.lastOp(), [{ op: 'layer.set', input: { layer: 'l1', wave: 'harmonics', harmonics: [1, 0.5, 0.25], vibrato: { rate: 6, depth: 0.5 }, filter: { type: 'highpass', cutoff: [[0, 2000]], q: 0.707 }, mute: true } }]);
  await t.press(panel, 'Apply layer settings');
  assert.equal(text(t.el('toast')), 'Nothing changed');
  // 점: 시각과 값과 변하는 방식
  await t.click(t.barOf('l1'), xAt(0.1, 0.5));
  const pt = findAll(t.curveOf('l1', 'volume'), (e) => e.attrs.get('data-index') === '0')[0];
  await t.click(pt, 0);
  assert.match(text(panel), /point 1 of the Volume of body \(l1\)/);
  t.type(panel, 'Volume (0 to 4)', '1.2');
  t.byAria(panel, 'Until the next point').fire('change', { target: { value: 'smooth' } });
  await t.press(panel, 'Apply point settings');
  assert.deepEqual(t.lastOp(), [{ op: 'curve.set', input: { layer: 'l1', curve: 'volume', points: [[0, 1.2, 'smooth'], [0.3, 0]] } }]);
  t.type(panel, 'Time from the layer start (s)', 'soon');
  const before = t.ops().length;
  await t.press(panel, 'Apply point settings');
  assert.equal(t.ops().length, before, '숫자가 아닌 값은 보내지 않는다');
});

test('더하기와 지우기: [+] 는 빈 효과음을 더해 열고, [Add layer] 는 층을 더해 고르며, 복사와 지우기를 보낸다. 새 효과음의 이름은 영어다', async () => {
  const t = await setup({ caps: { language: 'ko' } });
  await t.press(t.el('list'), '빈 효과음 더하기');
  assert.deepEqual(t.lastOp(), [{ op: 'sound.add', as: '$sound', input: { name: 'Sound 3', after: 's2' } }]);
  assert.equal(t.get('currentId'), 's101');
  assert.equal(text(t.el('rows')), '층이 아직 없습니다. [층 더하기] 를 누르거나 AI 에게 어떤 소리인지 말합니다.층 더하기');
  await t.press(t.el('rows'), '층 더하기');
  assert.deepEqual(t.lastOp(), [{ op: 'layer.add', as: '$layer', input: { sound: 's101', wave: 'square', length: 0.25, pitch: [[0, 440]], volume: [[0, 0.5, 'exp'], [0.25, 0]] } }]);
  assert.deepEqual(t.get('sel.layers'), ['l102']);
  await t.press(t.el('bar'), '설정');
  await t.press(t.el('panel'), '층 지우기');
  assert.deepEqual(t.lastOp(), [{ op: 'layer.remove', input: { layer: 'l102' } }]);
  await t.press(t.el('panel'), '효과음 복사');
  assert.deepEqual(t.lastOp(), [{ op: 'sound.copy', input: { sound: 's101' } }]);
  await t.press(t.el('panel'), '효과음 지우기');
  assert.deepEqual(t.lastOp(), [{ op: 'sound.remove', input: { sound: 's101' } }]);
  assert.equal(t.get('currentId'), 's1', '열어 둔 효과음이 지워지면 첫 효과음을 연다');
});

test('보기만 하는 화면: 고치는 도구(WAV 저장, +, 층 더하기, 끝 손잡이, 설정의 칸)를 숨기고 끌어도 보내지 않으며, 재생과 고르기는 된다', async () => {
  for (const opts of [{ caps: { edit: false, conceptSelection: false, conceptPick: false, files: undefined } }, { editing: 'p2' }]) {
    const t = await setup(opts as Opts);
    assert.equal(t.get('readOnly()'), true, JSON.stringify(opts));
    assert.equal(findAll(t.el('bar'), (e) => text(e) === 'View only')[0].hidden, false);
    assert.equal(t.byAria(t.el('bar'), 'Save WAV').hidden, true);
    assert.equal(t.byAria(t.el('list'), 'Add an empty sound'), undefined);
    assert.equal(findAll(t.el('rows'), (e) => e.className === 'grip').length, 0);
    assert.equal(findAll(t.el('rows'), (e) => text(e) === 'Add layer').length, 0);
    await t.dragOn(t.barOf('l2'), [xAt(0.1, 0.5)], [xAt(0.3, 0.5)]);
    assert.equal(t.ops().length, 0);
    assert.equal(t.get('sel'), null, '끈 것은 누른 것이 아니다');
    await t.click(t.barOf('l1'), xAt(0.1, 0.5));
    assert.deepEqual(t.get('sel.layers'), ['l1'], '고르기는 된다');
    assert.equal(t.el('talkBar').hidden, true, '보기만 하는 화면에서는 보내는 칸이 뜨지 않는다');
    t.key({ key: 'Delete', code: 'Delete' });
    t.key({ key: 'z', ctrlKey: true });
    await t.settle();
    assert.equal(t.calls('undo').length, 0, '보기만 하는 화면에서는 되돌리기 키를 넘기지 않는다');
    await t.press(t.el('bar'), 'Settings');
    assert.equal(findAll(t.el('panel'), (e) => e.tag === 'input').length, 0, '설정 칸은 값만 보인다');
    await t.press(t.el('bar'), 'Play');
    assert.equal(t.get('playing'), true, '재생은 된다');
    assert.equal(await t.run(`send([{ op: 'sound.remove', input: { sound: 's1' } }])`), null);
    assert.equal(t.ops().length, 0);
  }
});

test('되돌리기 키: Ctrl+Z 는 undo, Ctrl+Shift+Z 와 Ctrl+Y 는 redo 를 호스트에게 넘기고, 글 칸 안과 한글 조합 중에는 넘기지 않는다', async () => {
  const t = await setup();
  t.key({ key: 'z', ctrlKey: true });
  t.key({ key: 'Z', ctrlKey: true, shiftKey: true });
  t.key({ key: 'y', metaKey: true });
  t.key({ key: 'z', ctrlKey: true, isComposing: true });
  const input = new FakeEl('input');
  t.key({ key: 'z', ctrlKey: true, target: input });
  t.key({ key: 'x', ctrlKey: true });
  await t.settle();
  assert.deepEqual(t.calls().filter((c) => c.method === 'undo' || c.method === 'redo').map((c) => c.method), ['undo', 'redo', 'redo']);
});

test('다시 읽기: 끄는 동안 온 바뀜은 놓은 뒤 읽고, AI 가 지운 층은 고른 것에서 빠지며, 재생 위치와 펼친 층은 지킨다', async () => {
  const t = await setup();
  await t.click(t.barOf('l1'), xAt(0.1, 0.5));
  await t.click(t.barOf('l2'), xAt(0.1, 0.5), 10, { shiftKey: true });
  t.run('setNow(0.2)');
  const reads = () => t.calls('readConcept').length;
  // 끄는 동안 바뀜이 오면 기다린다
  t.fn('startDrag')({ target: t.el('waveSvg'), clientX: 10, clientY: 10, button: 0, pointerId: 1 });
  const n0 = reads();
  const s = t.state();
  s.sounds[0].layers = s.sounds[0].layers.filter((l: Json) => l.id !== 'l2');
  t.setState(s);
  await t.emit({ event: 'change', rev: t.rev() });
  assert.equal(reads(), n0, '끄는 동안에는 읽지 않는다');
  t.fn('endDrag')({ target: t.el('waveSvg'), clientX: 10, clientY: 10, pointerId: 1 }, true);
  await t.settle();
  assert.equal(reads(), n0 + 1, '놓은 뒤 한 번 읽는다');
  assert.deepEqual(t.get('sel.layers'), ['l1']);
  assert.equal(text(t.el('toast')), 'Deleted items were taken out of your selection');
  assert.equal(t.barOf('l2'), undefined);
  assert.equal(t.get('now'), 0.2, '재생 위치는 지킨다');
  assert.equal(t.get('openLayer'), 'l1');
  // 쓰던 글은 다시 그려도 남는다
  t.type(t.el('talkBar'), 'What to say about this selection', '반쯤 쓴 말');
  await t.emit({ event: 'change', rev: t.rev() });
  assert.equal(t.byAria(t.el('talkBar'), 'What to say about this selection').value, '반쯤 쓴 말');
});

test('화면의 언어: 호스트가 language 로 ko 를 주면 처음 그린 글부터 한국어이고, AI 에게 보내는 선택 내용은 그대로다', async () => {
  const t = await setup({ caps: { language: 'ko' } });
  assert.equal(t.get('lang'), 'ko');
  assert.equal(t.documentElement.lang, 'ko');
  const bar = t.el('bar');
  assert.deepEqual(findAll(bar, (e) => e.tag === 'button' && e.className.includes('icon')).map((b) => b.attrs.get('aria-label')), ['효과음 목록', '재생', '처음으로', '고른 층만 듣기', 'WAV 저장', '저장', '설정', '쓰는 법']);
  assert.equal(text(t.byAria(bar, '재생 위치와 길이')), '0.00 / 0.30초');
  assert.equal(text(findAll(t.el('list'), (e) => e.tag === 'h2')[0]), '효과음 2개');
  assert.equal(t.el('talkBar').attrs.get('aria-label'), '고른 것을 AI 에게 보내기', '본문의 고정 글도 한국어다');
  assert.match(t.barOf('l1').attrs.get('title')!, /^body \(l1\): 사각파, 0초부터 0\.3초 동안\. 누르면 고르고 곡선을 펼칩니다/);
  await t.click(t.barOf('l2'), xAt(0.1, 0.5));
  t.run('pickRange(0.05, 0.1)');
  assert.match(text(t.el('talkBar')), /^고른 것: Jump \(s1\), 잡음 \(l2\), 0\.05초~0\.1초/);
  await t.press(t.el('talkBar'), 'AI 에게 보내기');
  assert.deepEqual(t.shares().at(-1)!.payload, { kind: 'aic.sfx/selection-1', sound: 's1', layers: ['l2'], range: { from: 0.05, to: 0.1 }, at: 0, playing: false });
  assert.equal(text(t.el('toast')), 'AI 에게 할 말 없이 고른 것만 보냈습니다(sel1)');
  // 곡선과 설정 칸, 쓰는 법도 한국어다
  assert.match(text(t.el('rows')), /잡음의 빠르기[\s\S]*크기[\s\S]*필터 기준/);
  await t.press(bar, '설정');
  assert.match(text(t.el('panel')), /효과음 Jump \(s1\)WAV 가 아직 없습니다[\s\S]*층 잡음 \(l2\)/);
  const wave = t.byAria(t.el('panel'), '파형');
  assert.deepEqual(wave.children.map((o: FakeEl) => text(o)), ['사인파', '사각파', '톱니파', '삼각파', '잡음', '배음']);
  await t.press(bar, '쓰는 법');
  assert.match(text(t.el('help')), /^목록에서 효과음을 누르면 엽니다/);
  await t.press(bar, 'WAV 저장');
  assert.equal(text(t.el('toast')), 'WAV Jump.wav 을 file-1 로 저장했습니다');
  assert.equal(t.get('langMissing.size'), 0, '사전에 없어 영어로 보인 글이 없다');
  // 논리가 준 글(조작의 summary)은 한국어 화면에서도 그대로다
  t.reject('layer l9 does not exist');
  await t.run(`send([{ op: 'layer.remove', input: { layer: 'l9' } }])`);
  await t.settle();
  assert.equal(text(t.el('toast')), 'layer l9 does not exist');
});

test('화면의 언어: language 가 없거나 ko 가 아니면 영어다', async () => {
  for (const caps of [{}, { language: 'en' }, { language: 'fr' }, { language: 'KO' }]) {
    const t = await setup({ caps });
    assert.equal(t.get('lang'), 'en', JSON.stringify(caps));
    assert.ok(t.byAria(t.el('bar'), 'Sound list'));
    assert.equal(t.el('talkBar').attrs.get('aria-label'), 'Send selection to the AI');
  }
});

test('화면 파일: 바깥 파일, innerHTML, fetch, 저장소, 알림 창, 내려받기 링크를 쓰지 않고, 부르는 method 는 화면 계약의 것뿐이며, 화면 문구에 줄표와 가운뎃점이 없다', () => {
  assert.doesNotMatch(html, /\.(innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(html, /<script\s+src|<link\s|@import|url\(\s*['"]?(?!data:|#)[a-z]+:/i);
  assert.doesNotMatch(html, /fetch\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|document\.cookie|blob:|createObjectURL|\balert\(|\bconfirm\(|\bprompt\(|window\.open|\bdownload=|eval\(|new Function/);
  assert.doesNotMatch(html, /[—·]/);
  const methods = new Set([...SCRIPT.matchAll(/call\('(\w+)'/g)].map((m) => m[1]));
  assert.deepEqual([...methods].sort(), ['addFile', 'applyOperation', 'capabilities', 'downloadFile', 'readConcept', 'saveOutput', 'setPick', 'shareSelection']);
  // 되돌리기와 다시 하기는 이름을 고른 뒤 부른다
  assert.match(SCRIPT, /call\(redo \? 'redo' : 'undo'\)/);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>Sound Effects<\/title>/);
  // 어두운 모드
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
});

// ---- 실제 논리(있을 때만) ----

const hasLogic = fs.existsSync(path.join(here, 'logic.ts')) && fs.existsSync(path.join(pluginDir, 'manifest.json'));

test('실제 논리: 논리가 준 JSON 으로 그리고 같은 계산의 지문이 같으며, 막대와 점을 끌어 보낸 조작과 작업의 파일로 올린 WAV 의 wav.set 이 받아진다', { skip: hasLogic ? false : '논리(src/logic.ts, manifest.json)가 아직 없다' }, async () => {
  const { build } = await import('esbuild');
  const core = await import('../../core/src/index.ts');
  const { WorkFiles } = await import('../../core/src/files/files.ts');
  const { runner, world, ok } = await import('../../../tests/conformance/helpers.ts');
  // 논리를 메모리 안에서 묶는다. dist/ 는 논리의 build.mjs 가 맡으므로 쓰지 않는다
  const made = await build({ entryPoints: [path.join(here, 'logic.ts')], bundle: true, format: 'iife', target: 'es2022', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['import'], legalComments: 'none', logLevel: 'warning', write: false });
  const plugin = core.makePlugin(JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8')), made.outputFiles[0].text, pluginDir);
  const w = await world('sqlite::memory:', [plugin]);
  // AI 가 효과음 하나를 층 둘과 함께 만든다(sound.add 의 layers)
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'sound.add', input: { name: 'Coin', layers: [
    { wave: 'square', length: 0.08, pitch: [[0, 988]], volume: [[0, 0.5]] },
    { wave: 'square', start: 0.08, length: 0.25, pitch: [[0, 1319]], volume: [[0, 0.5, 'exp'], [0.25, 0]] },
  ] } }]));
  const files = new WorkFiles(w.engine, w.reads);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-sfx-screen-'));
  const t = await setup({
    caps: { files: FILES },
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
    },
  });
  try {
    const body = t.get('data');
    assert.equal(body.sounds.length, 1, `효과음이 그려졌다: ${text(t.el('error'))}`);
    const s = body.sounds[0];
    assert.equal(s.digest, sfxDigest(s, s.layers), '논리의 digest 가 화면이 그린 값의 sfxDigest 와 같다');
    assert.equal(s.length, sfxLength(s, s.layers));
    assert.equal(t.get('currentId'), s.id);
    const [l1, l2] = s.layers.map((l: Json) => l.id);
    // 막대를 끌어 시작을 옮긴다
    const a = t.get('axis.len') as number;
    await t.dragOn(t.barOf(l2), [xAt(0.1, a)], [xAt(0.15, a)]);
    assert.equal(text(t.el('error')), '');
    assert.equal(t.get('data').sounds[0].layers[1].start, 0.13, `layer.set 이 받아졌다: ${text(t.el('toast'))}`);
    // 점을 끌어 높이를 바꾼다
    await t.click(t.barOf(l1), xAt(0.01, a));
    const pitch = t.curveOf(l1, 'pitch');
    pitch.rect = { left: 0, top: 0, width: 800, height: 64 };
    const dot = findAll(pitch, (e) => e.tag === 'circle')[0];
    await t.dragOn(dot, [Number(dot.attrs.get('cx')), Number(dot.attrs.get('cy'))], [Number(dot.attrs.get('cx')), 10]);
    const moved = t.get('data').sounds[0].layers[0].pitch[0][1];
    assert.ok(moved > 988, `curve.set 이 받아졌다(${moved} Hz): ${text(t.el('toast'))}`);
    // WAV 저장: 작업의 파일과 wav.set
    await t.press(t.el('bar'), 'Save WAV');
    const after = t.get('data').sounds[0];
    assert.ok(after.wav && /^file-\d+$/.test(after.wav.file), `wav.set 이 받아졌다: ${text(t.el('toast'))}`);
    assert.equal(after.wav.digest, after.digest, 'WAV 가 지금 소리와 같다');
    assert.equal(findAll(t.el('list'), (e) => e.tag === 'span' && e.className.startsWith('dot'))[0].className, 'dot ok');
    const rows = await w.tx((x) => x.workFiles());
    const row = rows.find((r: Json) => r.id === after.wav.file);
    assert.equal(row?.mediaType, 'audio/wav', '코어가 .wav 이름으로 audio/wav 로 받았다');
    // 실제 논리의 선택 설명이 화면의 선택 내용을 읽는다
    t.run(`pickRange(0.02, 0.06)`);
    if (runner.has(plugin, 'describeSelection')) {
      const snap = await w.tx(async (x) => core.pluginSnapshot(await w.engine.history.view(x, w.human.participant)));
      const d = runner.call(plugin, 'describeSelection' as 'describe', [snap, { selection: t.get('payloadOf(sel)'), redrawn: null }] as never) as Json;
      assert.ok(typeof d.text === 'string' && d.text.includes(s.id), JSON.stringify(d));
    }
  } finally {
    await w.storage.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
