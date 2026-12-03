// 동영상 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM, 캔버스, <video>, 호스트만 바꿔 끼운다(효과음의 screen.test.ts 와 같은 방식).
// 호스트 쪽은 실제 코어 엔진과 실제 논리(QuickJS)에 붙인다. readConcept 는 사람의 읽기, applyOperation 은 사람의 조작, addFile 은 코어의 WorkFiles 다.
// 그래서 화면이 보내는 조작이 논리에서 실제로 받아지는지까지 본다. 실제 영상의 재생과 그림, 소리는 브라우저에서만 되므로 check/core.check.mjs 가 본다.
// 여기서는 첫 그리기, 시간 막대의 띠, AI 가 바꾼 것의 점선, 끌어다 놓아 원본 넣기와 길이 알아내기, 장면 넘기기 키, 고르기(클립, Ctrl, 구간, 영역)와
// setPick, 보내기(정지 장면을 올리고 frame.add 뒤 shareSelection), 정지 장면이 저절로 뜨기와 요청 채우기, 되돌리기 키, 보기만 하는 화면, 언어를 본다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { HUMAN_ID } from '../../core/src/index.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { ok, world, type World } from '../../../tests/conformance/helpers.ts';
import { encodePng } from '../../../tests/fixtures/image-encode.ts';
import { videoPlugin } from './load.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(here, '../ui/index.html'), 'utf8');
const SCRIPT = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
const BODY = html.slice(html.indexOf('<body>'), html.indexOf('<script>'));
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-video-screen-'));
after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

type Handler = (e: any) => unknown;

// ---- 가짜 DOM ----

class FakeNode {}
class FakeEl extends FakeNode {
  children: any[] = [];
  parentEl: FakeEl | null = null;
  attrs = new Map<string, string>();
  style: Record<string, any> = {};
  handlers = new Map<string, Handler[]>();
  hidden = false;
  private ownText = '';
  value = '';
  className = '';
  clientWidth = 800;
  clientHeight = 300;
  rect: { left: number; top: number; width: number; height: number } | null = null;
  classList = {
    add: (c: string) => this.classList.toggle(c, true),
    remove: (c: string) => this.classList.toggle(c, false),
    toggle: (c: string, on?: boolean) => { const set = new Set(this.className.split(/\s+/).filter(Boolean)); const v = on ?? !set.has(c); if (v) set.add(c); else set.delete(c); this.className = [...set].join(' '); return v; },
    contains: (c: string) => this.className.split(/\s+/).includes(c),
  };
  constructor(public tag: string) { super(); }
  get tagName() { return this.tag.toUpperCase(); }
  get textContent(): string { return this.children.length ? this.children.map(text).join('') : this.ownText; }
  set textContent(v: string) { this.children = []; this.ownText = String(v); }
  get offsetLeft() { return this.attrs.get('data-lane') ? 118 : 0; }
  append(...c: unknown[]) {
    for (const x of c) {
      if (Array.isArray(x) || (typeof x === 'object' && x !== null && !(x instanceof FakeEl))) throw new Error(`요소가 아닌 것을 넣었다: ${String(x)}`);
      if (x instanceof FakeEl) x.parentEl = this;
      this.children.push(x);
    }
  }
  replaceChildren(...c: unknown[]) { this.children = []; this.append(...c); }
  remove() { if (this.parentEl) this.parentEl.children = this.parentEl.children.filter((x) => x !== this); }
  setAttribute(k: string, v: string) { if (k === 'class') this.className = String(v); else this.attrs.set(k, String(v)); }
  getAttribute(k: string) { return k === 'class' ? this.className : this.attrs.get(k) ?? null; }
  hasAttribute(k: string) { return this.attrs.has(k); }
  removeAttribute(k: string) { this.attrs.delete(k); }
  addEventListener(type: string, fn: Handler) { this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]); }
  fire(type: string, e: any = {}) { let r: unknown; for (const fn of this.handlers.get(type) ?? []) r = fn(e); return r; }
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
  getBoundingClientRect() { const r = this.rect ?? { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; return { ...r, right: r.left + r.width, bottom: r.top + r.height }; }
}
const text = (n: unknown): string => (typeof n === 'string' ? n : n instanceof FakeEl ? n.textContent : '');
function findAll(n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) findAll(c, pred, out);
  return out;
}

/** 캔버스 2D 를 흉내 낸다. 부른 것을 적는다. */
function fakeCtx(log: string[]) {
  const state: Record<string, unknown> = { filter: 'none', globalAlpha: 1, imageSmoothingEnabled: true };
  return new Proxy(state, {
    get(target, k) {
      if (k in target) return target[k as string];
      if (k === 'measureText') return (s: string) => ({ width: String(s).length * 10 });
      return (...a: unknown[]) => { log.push(`${String(k)}(${a.map((x) => (typeof x === 'number' ? Math.round(x) : typeof x === 'string' ? x : (x as { tag?: string })?.tag ?? typeof x)).join(',')})`); };
    },
    set(target, k, v) { target[k as string] = v; return true; },
  });
}
class FakeCanvas extends FakeEl {
  width = 300;
  height = 150;
  draws: string[] = [];
  getContext() { return fakeCtx(this.draws); }
  toBlob(cb: (b: Blob) => void, type: string) { cb(new Blob([new Uint8Array(encodePng(Math.max(1, this.width), Math.max(1, this.height)))], { type })); }
}
/** <video> 를 흉내 낸다. src 를 주면 곧 장면을 가진 것으로 하고, currentTime 을 바꾸면 seeked 를 보낸다. 재생 중에는 장면 알림(requestVideoFrameCallback)을 30 fps 로 보낸다. */
class FakeVideo extends FakeEl {
  static all: FakeVideo[] = [];
  readyState = 0;
  videoWidth = 0;
  videoHeight = 0;
  duration = NaN;
  paused = true;
  muted = false;
  volume = 1;
  playbackRate = 1;
  preload = '';
  playsInline = false;
  private time = 0;
  private frames = 0;
  constructor() { super('video'); FakeVideo.all.push(this); }
  set src(v: string) {
    this.attrs.set('src', v);
    const meta = videoMeta.get(v);
    queueMicrotask(() => {
      if (!meta) return;
      Object.assign(this, { readyState: 4, videoWidth: meta.width, videoHeight: meta.height, duration: meta.duration });
      this.fire('loadedmetadata');
      this.fire('loadeddata');
    });
  }
  get currentTime() { return this.time; }
  set currentTime(v: number) { this.time = v; queueMicrotask(() => this.fire('seeked')); }
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  captureStream() { return { getAudioTracks: () => [{}] }; }
  requestVideoFrameCallback(cb: (n: number, m: { mediaTime: number; presentedFrames: number }) => void) {
    setImmediate(() => { if (this.paused) return; this.frames += 1; cb(0, { mediaTime: this.frames / 30, presentedFrames: this.frames }); });
  }
}
const videoMeta = new Map<string, { width: number; height: number; duration: number }>();

// ---- 화면을 띄운다 ----

interface Opts { caps?: Record<string, unknown>; w?: World }

/** 시험이 바꾸는 downloadFile 의 답: 작업 폴더에 저장(코어 f439925 부터), 또는 폴더를 정하는 창을 사람이 취소함. */
let downloadCancels = false;
async function setup(opts: Opts = {}) {
  const w = opts.w ?? (await world('sqlite::memory:', [videoPlugin]));
  const human = { ...w.human, tool: { name: 'screen-test' } };
  const log: Array<{ method?: string; params?: any; event?: string; token?: string }> = [];
  let listener: ((e: unknown) => void) | null = null;
  const pending = new Set<Promise<unknown>>();
  const parent: Record<string, unknown> = {};
  let urlSeq = 0;
  let fileSeq = 0;
  const caps = { edit: true, selection: true, conceptSelection: true, conceptPick: true, output: ['svg', 'png'], files: { maxBytes: 1 << 30, largeBytes: 10 << 20, addFile: true, download: true }, ...(opts.caps ?? {}) };
  const latest = () => w.latest();
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => {
      const r = await w.reads.readConcept(human, null, null, { forScreen: true });
      return { ok: true, base: await latest(), body: r.body, withOthers: r.withOthers, instance: 'p1', editing: { id: 'p1', title: 'Video', kind: 'concept' }, renderToken: `tok-${await latest()}`, othersPending: r.othersPending ?? [], myPending: [], notices: [], conflicts: [] };
    },
    capabilities: async () => caps,
    applyOperation: async (req) => w.apply(human, req.base, req.steps),
    shareSelection: async () => ({ ok: true, selection: 'sel1' }),
    setPick: async () => ({ ok: true }),
    readFile: async (p) => {
      const facts = (await w.tx((t) => t.workFiles())).find((f: { id: string }) => f.id === p.file);
      if (!facts) return { ok: false, error: 'TARGET_NOT_FOUND', summary: 'no file' };
      if (p.original) return { ok: true, kind: facts.kind, mediaType: facts.mediaType, blob: new Blob([new Uint8Array(8)], { type: facts.mediaType }), location: 'folder' };
      return { ok: true, kind: facts.kind, dataUrl: 'data:image/png;base64,AAAA' };
    },
    addFile: async (p) => {
      fileSeq += 1;
      const f = path.join(tmpDir, `${Date.now()}-${fileSeq}.bin`);
      fs.writeFileSync(f, new Uint8Array(await (p.data as Blob).arrayBuffer()));
      const r = await new WorkFiles(w.engine, w.reads).add(human, f, p.name ?? 'file');
      return { ok: true, file: r.file };
    },
    pickFile: async () => ({ ok: false, cancelled: true }),
    downloadFile: async (p) => (downloadCancels ? { ok: false, cancelled: true, summary: 'The person closed the folder dialog. Nothing was saved' } : { ok: true, fileName: p.fileName ?? p.file, bytes: 10, mediaType: 'video/mp4', savedTo: 'folder', path: `aic-outputs/${p.fileName ?? p.file}` }),
    undo: async () => ({ ok: true }),
    redo: async () => ({ ok: true }),
  };
  parent.postMessage = (msg: Record<string, any>) => {
    if (typeof msg.method !== 'string') { log.push({ event: msg.event, token: msg.token }); return; }
    // 화면의 값은 다른 realm 의 객체라 시험의 deepEqual 이 프로토타입까지 견준다. 글로 옮겼다 되살려 둔다(파일의 바이트는 raw 로 쓴다)
    log.push({ method: msg.method, params: msg.params === undefined || msg.params === null ? msg.params : JSON.parse(JSON.stringify(msg.params)) });
    const id = msg.id;
    const p = answers[msg.method](msg.params).then(
      (result) => listener!({ source: parent, data: { aic: 1, id, result } }),
      (err: Error) => listener!({ source: parent, data: { aic: 1, id, error: err.message } }),
    );
    pending.add(p);
    p.finally(() => pending.delete(p));
  };
  // 화면 파일의 본문을 요소 나무로 만든다
  const els = new Map<string, FakeEl>();
  const root = new FakeEl('body');
  const stack: FakeEl[] = [root];
  for (const m of BODY.slice('<body>'.length).matchAll(/<(\/?)(\w+)([^>]*)>/g)) {
    if (m[1]) { stack.pop(); continue; }
    const n = m[2] === 'canvas' ? new FakeCanvas('canvas') : new FakeEl(m[2]);
    for (const a of m[3].matchAll(/([\w-]+)="([^"]*)"/g)) { if (a[1] === 'class') n.className = a[2]; else n.setAttribute(a[1], a[2]); }
    if (/\bhidden\b(?!=)/.test(m[3])) n.hidden = true;
    stack[stack.length - 1].append(n);
    if (n.getAttribute('id')) els.set(n.getAttribute('id')!, n);
    stack.push(n);
  }
  const getEl = (id: string) => { if (!els.has(id)) { const found = findAll(root, (e) => e.getAttribute('id') === id)[0]; if (found) return found; els.set(id, new FakeEl('div')); } return els.get(id)!; };
  els.get('overlay')!.rect = { left: 0, top: 0, width: 640, height: 360 };
  els.get('stage')!.rect = { left: 0, top: 0, width: 648, height: 368 };
  const winHandlers = new Map<string, Handler[]>();
  const documentElement = new FakeEl('html');
  const timers: Array<() => void> = [];
  const win: Record<string, any> = { addEventListener: (type: string, fn: Handler) => { if (type === 'message') listener = fn; winHandlers.set(type, [...(winHandlers.get(type) ?? []), fn]); }, devicePixelRatio: 1 };
  FakeVideo.all = [];
  const env = vm.createContext({
    parent, Node: FakeNode, Blob, File, Promise, console, queueMicrotask, atob,
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    URL: { createObjectURL: () => { urlSeq += 1; const u = `blob:test/${urlSeq}`; videoMeta.set(u, { width: 1920, height: 1080, duration: 10 }); return u; }, revokeObjectURL: () => {} },
    performance: { now: () => 0 },
    document: { documentElement, getElementById: getEl, createElement: (tag: string) => (tag === 'video' ? new FakeVideo() : tag === 'canvas' ? new FakeCanvas('canvas') : new FakeEl(tag)), createElementNS: (_ns: string, tag: string) => new FakeEl(tag), activeElement: null },
    window: win,
  });
  vm.runInContext(SCRIPT, env);
  const settle = async (rounds = 30) => {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.all([...pending]);
      await new Promise((r) => setImmediate(r));
    }
  };
  /** 미뤄 둔 setTimeout 을 돌린다(정지 장면을 저절로 뜨는 것). */
  const flush = async () => { for (let i = 0; i < 8; i += 1) { const run = timers.splice(0); for (const fn of run) fn(); await settle(); if (!timers.length) break; } };
  const get = (code: string) => JSON.parse(JSON.stringify(vm.runInContext(code, env) ?? null));
  const fn = (name: string) => (env as any)[name] as (...a: any[]) => any;
  const el = (id: string) => getEl(id);
  const calls = (method?: string) => log.filter((x) => x.method && (!method || x.method === method));
  const key = async (k: Record<string, unknown>) => { const e = { preventDefault() {}, target: root, ...k }; for (const h of winHandlers.get('keydown') ?? []) h(e); await settle(); };
  const emit = async (d: Record<string, unknown>) => { listener!({ source: parent, data: { aic: 1, ...d } }); await settle(); };
  const byAria = (r: FakeEl, aria: string) => findAll(r, (e) => e.attrs.get('aria-label') === aria)[0];
  /** 시간 칸의 위치를 그린 폭대로 둔다(가짜 요소는 배치를 모른다). */
  const layout = () => { for (const lane of findAll(el('tlInner'), (e) => e.classList.contains('lane'))) lane.rect = { left: 118, top: 0, width: parseFloat(lane.style.width) || 600, height: 30 }; };
  const pointer = (target: FakeEl, x: number, y = 10, extra: Record<string, unknown> = {}) => ({ target, clientX: x, clientY: y, button: 0, pointerId: 1, ...extra });
  const click = async (target: FakeEl, x = 120, y = 10, extra: Record<string, unknown> = {}) => { layout(); fn('startDrag')(pointer(target, x, y, extra)); fn('endDrag')(pointer(target, x, y, extra)); await settle(); };
  const dragOn = async (target: FakeEl, from: number[], to: number[], extra: Record<string, unknown> = {}) => {
    layout();
    fn('startDrag')(pointer(target, from[0], from[1] ?? 10, extra));
    fn('moveDrag')(pointer(target, (from[0] + to[0]) / 2, ((from[1] ?? 10) + (to[1] ?? 10)) / 2, extra));
    fn('moveDrag')(pointer(target, to[0], to[1] ?? 10, extra));
    fn('endDrag')(pointer(target, to[0], to[1] ?? 10, extra));
    await settle();
  };
  /** 시간 칸에서 t 초의 화면 x. */
  const xOf = (t: number) => { const g = get('geo'); return 118 + (t / g.axis) * g.laneW; };
  await settle();
  return { w, human, log, env, get, fn, el, calls, key, emit, settle, flush, byAria, click, dragOn, layout, xOf, root, documentElement, timers };
}

const ai = async (w: World, steps: unknown[]) => ok(await w.apply(w.ai, await w.latest(), steps as never));
async function withClips() {
  const w = await world('sqlite::memory:', [videoPlugin]);
  fs.writeFileSync(path.join(tmpDir, 'v.bin'), new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 1, 2, 3]));
  const file = (await new WorkFiles(w.engine, w.reads).add(w.ai, path.join(tmpDir, 'v.bin'), 'talk.mp4')).file.id;
  await ai(w, [
    { op: 'source.add', as: '$s', input: { file, meta: { duration: 10, width: 1920, height: 1080, fps: 30, hasAudio: true } } },
    { op: 'clip.add', as: '$a', input: { source: '$s', in: 1, out: 3 } },
    { op: 'clip.add', input: { source: '$s', in: 5, out: 7 } },
    { op: 'text.add', input: { text: 'Title', start: 0, length: 2 } },
    { op: 'key.set', input: { target: '$a', at: 1, scale: 1.2 } },
  ]);
  return w;
}

// ---- 시험 ----

test('첫 그리기: ready 를 먼저 알리고, 아이콘에는 이름이 있으며, 빈 작업은 넣는 법을 알리고 그린 revision 의 토큰을 돌려준다', async () => {
  const t = await setup();
  assert.deepEqual(t.log[0], { event: 'ready', token: undefined });
  const icons = findAll(t.el('bar'), (e) => e.tag === 'button' && e.className.includes('icon'));
  assert.ok(icons.length >= 12 && icons.every((b) => b.attrs.get('aria-label') && b.attrs.get('title')), '아이콘 버튼에는 aria-label 과 title 이 있다');
  assert.equal(t.el('talkBar').hidden, true);
  assert.equal(t.el('empty').hidden, false);
  assert.match(text(t.el('empty')), /^Add a video with the \+ button or drop it here/);
  const rendered = t.log.filter((m) => m.event === 'rendered').at(-1)!;
  assert.equal(rendered.token, `tok-${await t.w.latest()}`);
});

test('시간 막대: 위 줄부터 줄마다 클립 띠(시작과 길이의 비율), 키프레임 마름모, AI 가 바꾼 것은 점선이고, 누르면 점선이 풀린다', async () => {
  const w = await withClips();
  const t = await setup({ w });
  const g = t.get('geo');
  const strips = findAll(t.el('tlInner'), (e) => e.classList.contains('clip'));
  assert.deepEqual(strips.map((s) => `${s.attrs.get('data-record')}:${s.className}`), ['cl3:clip k-text ai', 'cl1:clip k-video ai', 'cl2:clip k-video ai'], '글자 줄이 위에 있다');
  const px = (v: number) => `${Math.round(v * 10) / 10}px`;
  assert.deepEqual([strips[1].style.left, strips[1].style.width], [px(0), px((2 / g.axis) * g.laneW)]);
  assert.equal(strips[2].style.left, px((2 / g.axis) * g.laneW));
  assert.equal(findAll(strips[1], (e) => e.classList.contains('key')).length, 1);
  assert.equal(g.axis, 4 * 1.04);
  await t.click(strips[1]);
  assert.doesNotMatch(findAll(t.el('tlInner'), (e) => e.attrs.get('data-record') === 'cl1' && e.classList.contains('clip'))[0].className, /\bai\b/);
  assert.match(text(t.el('talkBar')), /Selected: talk\.mp4 \(cl1\)/);
  assert.deepEqual(t.calls('setPick').at(-1)!.params.records, ['cl1']);
});

test('원본 넣기: 끌어다 놓은 파일을 addFile 로 올리고 source.add 를 보내며, 열어 본 영상의 길이, 크기, fps, 소리를 source.probe 로 적는다', async () => {
  const t = await setup();
  const file = new File([new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 9, 9])], 'drop.mp4', { type: 'video/mp4' });
  t.el('stage').fire('drop', { preventDefault() {}, dataTransfer: { files: [file] } });
  await t.settle(60);
  const ops = t.calls('applyOperation').map((c) => c.params.steps[0]);
  assert.deepEqual(ops.map((s: { op: string }) => s.op), ['source.add', 'source.probe']);
  assert.deepEqual(ops[1].input, { source: 'src1', duration: 10, width: 1920, height: 1080, fps: 30, hasAudio: true });
  const body = (await t.w.reads.readConcept(t.human, null, null, { forScreen: true })).withOthers as any;
  assert.deepEqual(body.sources[0].meta, { duration: 10, width: 1920, height: 1080, fps: 30, hasAudio: true });
  assert.match(text(t.el('empty')), /Your videos are added/);
});

test('장면 넘기기: 마침표와 오른쪽 화살표는 다음 장면, 쉼표는 앞 장면, Shift 는 1초, 시간 표기가 장면 번호를 따른다', async () => {
  const t = await setup({ w: await withClips() });
  const time = () => text(t.byAria(t.el('bar'), 'Play position'));
  assert.equal(time(), '00:00:00.00 / 00:00:04.00');
  await t.key({ key: '.' });
  await t.key({ key: 'ArrowRight' });
  assert.equal(t.get('now'), 0.067);
  assert.equal(time(), '00:00:00.02 / 00:00:04.00');
  for (let i = 0; i < 30; i += 1) await t.key({ key: '.' });
  assert.equal(t.get('now'), 1.067, '1ms 로 반올림한 장면 시작에서도 멈추지 않고 넘어간다');
  await t.key({ key: ',' });
  assert.equal(t.get('now'), 1.033);
  await t.key({ key: 'ArrowRight', shiftKey: true });
  assert.equal(time(), '00:00:02.01 / 00:00:04.00');
  const drawn = JSON.parse(t.documentElement.getAttribute('data-video-drawn')!);
  assert.deepEqual([drawn.frame, drawn.items], [61, ['cl2']]);
});

test('고르기와 보내기: Ctrl 로 여럿, 눈금 줄을 끌어 장면 단위 구간, 멈춘 화면에 네모, 보낼 때 구간의 처음과 가운데와 끝을 합성해 영역을 그려 올리고 frame.add 뒤에 shareSelection 한다', async () => {
  const t = await setup({ w: await withClips() });
  const strip = (id: string) => findAll(t.el('tlInner'), (e) => e.attrs.get('data-record') === id && e.classList.contains('clip'))[0];
  await t.click(strip('cl1'));
  await t.click(strip('cl2'), 120, 10, { ctrlKey: true });
  assert.deepEqual(t.calls('setPick').at(-1)!.params.records, ['cl1', 'cl2']);
  const ruler = findAll(t.el('tlInner'), (e) => e.attrs.get('data-lane') === 'ruler')[0];
  await t.dragOn(ruler, [t.xOf(0.51), 10], [t.xOf(1.49), 10]);
  const sel = t.get('sel');
  assert.deepEqual(sel.range, { from: 0.5, to: 1.5 }, '장면 단위로 맞춘다(끝 장면까지 넣는다)');
  assert.equal(t.get('now'), 0.5, '구간의 처음으로 간다');
  // 네모 도구로 멈춘 화면에 그린다(미리 보기 640x360 이 완성 화면 1280x720)
  t.fn('setTool')('rect');
  await t.dragOn(t.el('overlay'), [100, 50], [300, 150]);
  assert.deepEqual(t.get('sel.regions'), [{ at: 0.5, shape: 'rect', x: 200, y: 100, w: 400, h: 200 }]);
  assert.match(text(t.el('talkBar')), /Selected: 00:00:00\.15 to 00:00:01\.15 \(30 frames\); a region over the range; talk\.mp4 \(cl1\), talk\.mp4 \(cl2\)/);
  // 말을 적고 보낸다
  const input = findAll(t.el('talkBar'), (e) => e.tag === 'input')[0];
  input.fire('input', { target: { value: '여기 흐리게' } });
  await t.fn('shareSelection')();
  await t.settle(60);
  const adds = t.calls('addFile').map((c) => c.params.name);
  assert.deepEqual(adds, ['selection-0.500s.jpg', 'selection-1.000s.jpg', 'selection-1.467s.jpg']);
  const op = t.calls('applyOperation').at(-1)!.params.steps;
  assert.deepEqual(op.map((s: any) => [s.op, s.input.at, s.input.why, s.input.region]), [0.5, 1, 1.467].map((at) => ['frame.add', at, 'selection', [{ shape: 'rect', x: 200, y: 100, w: 400, h: 200 }]]));
  assert.ok(op.every((s: any) => /^[0-9a-f]{8}$/.test(s.input.digest) && s.input.width === 640 && s.input.height === 360));
  const share = t.calls('shareSelection').at(-1)!.params;
  assert.equal(share.said, '여기 흐리게');
  assert.equal(share.payload.kind, 'aic.video/selection-1');
  assert.deepEqual(share.payload.frames, ['fr1', 'fr2', 'fr3']);
  assert.deepEqual(share.payload.records, ['cl1', 'cl2']);
  assert.deepEqual(share.records, ['cl1', 'cl2', 'fr1', 'fr2', 'fr3']);
  assert.equal(share.base, await t.w.latest(), '올린 정지 장면까지 그린 revision 이 기준이다');
  // 논리가 정지 장면을 받았다
  const fr = (await t.w.reads.readConcept(t.human, null, null, { forScreen: true })).withOthers as any;
  assert.deepEqual(fr.frames.map((f: any) => [f.id, f.why, f.source]), [['fr1', 'selection', null], ['fr2', 'selection', null], ['fr3', 'selection', null]]);
  assert.match(text(t.el('talkBar')), /sent \(sel1\)/);
});

test('정지 장면이 저절로 뜬다: 클립마다 in, 가운데, out 의 원본 장면과 10초 간격을 긴 변 320 으로 올리고, 같은 장면은 다시 뜨지 않으며, AI 의 요청을 먼저 채운다', async () => {
  const w = await withClips();
  const t = await setup({ w });
  await t.flush();
  const steps = t.calls('applyOperation').flatMap((c) => c.params.steps);
  const autos = steps.filter((s: any) => s.op === 'frame.add' && s.input.why === 'auto');
  assert.deepEqual(autos.slice(0, 6).map((s: any) => s.input.at), [1.0167, 2.0167, 2.9833, 5.0167, 6.0167, 6.9833], '클립의 in, 가운데, out');
  assert.ok(autos.every((s: any) => s.input.source === 'src1' && s.input.width === 320 && s.input.height === 180));
  const keys = autos.map((s: any) => Math.floor(s.input.at * 30));
  assert.equal(new Set(keys).size, keys.length, '같은 장면을 두 번 뜨지 않는다');
  assert.ok(autos.some((s: any) => s.input.at === 0.0167), '원본의 10초 간격(0초)');
  // AI 가 장면을 청하면 다음 차례에 채운다
  await ai(w, [{ op: 'want.add', input: { at: 3.2 } }]);
  await t.emit({ event: 'change', rev: await w.latest() });
  await t.flush();
  const fill = t.calls('applyOperation').flatMap((c) => c.params.steps).filter((s: any) => s.op === 'want.fill');
  assert.equal(fill.length, 1);
  assert.deepEqual([fill[0].input.want, fill[0].input.width, fill[0].input.height], ['wt1', 640, 360]);
  assert.match(fill[0].input.digest, /^[0-9a-f]{8}$/);
});

test('되돌리기 키는 호스트에 넘기고 글 칸 안에서는 넘기지 않으며, Esc 는 고른 것을 지운다', async () => {
  const t = await setup({ w: await withClips() });
  await t.key({ key: 'z', ctrlKey: true });
  await t.key({ key: 'z', ctrlKey: true, shiftKey: true });
  await t.key({ key: 'y', ctrlKey: true });
  const input = new FakeEl('input');
  await t.key({ key: 'z', ctrlKey: true, target: input });
  assert.deepEqual(t.calls().filter((c) => c.method === 'undo' || c.method === 'redo').map((c) => c.method), ['undo', 'redo', 'redo']);
  await t.click(findAll(t.el('tlInner'), (e) => e.classList.contains('clip'))[0]);
  assert.equal(t.el('talkBar').hidden, false);
  await t.key({ key: 'Escape' });
  assert.equal(t.el('talkBar').hidden, true);
  assert.equal(t.calls('setPick').at(-1)!.params, null);
});

test('보기만 하는 화면: 넣기, 표시, 영역 도구가 숨고, 골라도 보내는 칸이 뜨지 않으며, 정지 장면을 뜨지 않는다', async () => {
  const t = await setup({ w: await withClips(), caps: { edit: false, conceptSelection: false, conceptPick: false, files: { maxBytes: 1, largeBytes: 1, download: true } } });
  const bar = t.el('bar');
  for (const label of ['Add a video, picture or sound', 'Add a mark at the play position or the selected range', 'Draw a box on the picture']) assert.equal(t.byAria(bar, label).hidden, true, label);
  await t.click(findAll(t.el('tlInner'), (e) => e.classList.contains('clip'))[0]);
  assert.equal(t.el('talkBar').hidden, true);
  await t.flush();
  assert.deepEqual(t.calls('addFile'), []);
  assert.deepEqual(t.calls('applyOperation'), []);
  assert.ok(t.calls('readFile').length >= 1, '보기만 하는 화면도 원본을 읽어 그린다');
});

test('완성 mp4: WebCodecs 가 없는 브라우저는 [MP4 만들기] 대신 짧은 글을 보이고, AI 가 적은 완성 파일은 [폴더에 저장]이 downloadFile 로 작업 폴더에 저장하며(취소하면 말하지 않는다), 편집이 바뀌면 다르다고 알리고, 만드는 동안은 편집을 막는다', async () => {
  const w = await withClips();
  const t = await setup({ w });
  const bar = t.el('bar');
  const note = findAll(bar, (e) => e.className.split(' ')[0] === 'mp4')[0];
  assert.equal(t.byAria(bar, 'Make MP4').hidden, true, '이 시험의 가짜 브라우저에는 VideoEncoder 가 없다');
  assert.deepEqual([note.hidden, text(note)], [false, 'MP4 cannot be made in this browser']);
  assert.match(note.getAttribute('title')!, /The AI can still make one with ffmpeg/);
  assert.equal(t.byAria(bar, 'Save the MP4 to the work folder').hidden, true, '완성 파일이 없으면 저장 아이콘이 없다');
  // AI 가 ffmpeg 로 만든 파일을 작업에 넣고 render.set 으로 적는다
  fs.writeFileSync(path.join(tmpDir, 'made.bin'), new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 7, 7, 7]));
  const file = (await new WorkFiles(w.engine, w.reads).add(w.ai, path.join(tmpDir, 'made.bin'), 'final.mp4')).file.id;
  await ai(w, [{ op: 'project.set', input: { name: 'Final cut' } }, { op: 'render.set', input: { file, by: 'ai' } }]);
  await t.emit({ event: 'change', rev: await w.latest() });
  assert.deepEqual([note.hidden, text(note)], [false, 'MP4 up to date']);
  assert.equal(note.getAttribute('title'), 'The MP4 matches the current edit: made by the AI, 1280x720, 30 fps, 4s, sound not stated');
  const dl = t.byAria(bar, 'Save the MP4 to the work folder');
  assert.equal(dl.hidden, false);
  dl.fire('click');
  await t.settle();
  assert.deepEqual(t.calls('downloadFile').at(-1)!.params, { file, fileName: 'Final cut.mp4' }, '작업 이름으로 저장한다');
  assert.equal(text(t.el('toast')), 'Saved Final cut.mp4 to the work folder: aic-outputs/Final cut.mp4');
  // 폴더를 정하는 창을 사람이 취소하면 호스트가 이미 알리므로 화면은 실패를 말하지 않는다
  vm.runInContext('toast("")', t.env);
  downloadCancels = true;
  dl.fire('click');
  await t.settle();
  downloadCancels = false;
  assert.equal(t.calls('downloadFile').length, 2);
  assert.equal(text(t.el('toast')), '', '취소는 알리지 않는다');
  // 그림을 바꾸는 편집이면 지금 편집과 다르다
  await ai(w, [{ op: 'clip.update', input: { clip: 'cl1', opacity: 0.5 } }]);
  await t.emit({ event: 'change', rev: await w.latest() });
  assert.equal(text(note), 'MP4 out of date');
  assert.match(note.className, /\bold\b/);
  // 만드는 동안은 이 화면의 조작(표시 남기기 같은 것)과 되돌리기를 보내지 않는다
  vm.runInContext('making = { cancel: false, done: 0, total: 1, started: 0, phase: "frames" }', t.env);
  const before = t.calls('applyOperation').length;
  t.fn('addMark')();
  await t.settle();
  assert.equal(t.calls('applyOperation').length, before);
  assert.equal(text(t.el('toast')), 'Wait until the MP4 is made, or stop it');
  await t.key({ key: 'z', ctrlKey: true });
  assert.equal(t.calls('undo').length, 0);
  vm.runInContext('making = null', t.env);
  t.fn('addMark')();
  await t.settle();
  assert.equal(t.calls('applyOperation').length, before + 1, '다 만든 뒤에는 보낸다');
});

test('한국어 화면: capabilities 의 language 가 ko 면 아이콘의 이름과 빈 작업의 안내가 한국어다', async () => {
  const t = await setup({ caps: { language: 'ko' } });
  assert.equal((t.documentElement as FakeEl & { lang?: string }).lang, 'ko');
  assert.ok(t.byAria(t.el('bar'), '재생(Space)'));
  assert.ok(t.byAria(t.el('bar'), '화면에 네모 그리기'));
  assert.match(text(t.el('empty')), /^\+ 버튼으로 영상을 넣거나/);
  assert.equal(HUMAN_ID.length > 0, true);
});
