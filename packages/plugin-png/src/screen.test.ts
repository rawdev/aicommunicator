// PNG 그림 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(SVG 그림의 screen.test.ts 와 같은 방식).
// 논리가 없어도 돌도록 호스트는 6.3절의 JSON 을 손으로 만든 것으로 답하고, 조작은 화면이 보내는 모양만 받아 그 결과를 흉내 낸다.
// 픽셀(그림을 canvas 에 그려 읽기)과 끌기의 실제 모습은 브라우저에서만 되므로 check/screen.check.mjs 가 실제 브라우저로 본다. 여기서는
// 그림 파일 받기, 고른 곳의 픽셀 표 계산, 조작과 선택 내용의 모양, 보내는 차례, 조각 찾기, 오른쪽 칸, 보기만 하는 화면을 본다.
// 논리(src/logic.ts 와 manifest.json)가 있으면 마지막 시험이 실제 논리로 그림 파일 받기와 고른 모양 PNG 를 본다. 없으면 건너뛴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const html = fs.readFileSync(path.join(pluginDir, 'ui/index.html'), 'utf8');
const SCRIPT = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

// ---- PNG 만들기와 풀기(8비트 RGBA) ----

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf: Buffer): number {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type: string, body: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const tb = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(tb));
  return Buffer.concat([len, tb, crc]);
}
export function encodePng(w: number, h: number, rgba: Uint8Array | Uint8ClampedArray): Buffer {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y += 1) Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
export function decodePng(buf: Buffer): { w: number; h: number; data: Uint8Array } {
  let p = 8;
  let w = 0;
  let h = 0;
  let type = 0;
  const idat: Buffer[] = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const t = buf.toString('latin1', p + 4, p + 8);
    const body = buf.subarray(p + 8, p + 8 + len);
    if (t === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); type = body[9]; assert.equal(body[8], 8, '8비트만 푼다'); }
    if (t === 'IDAT') idat.push(body);
    p += 12 + len;
  }
  const bpp = type === 6 ? 4 : type === 2 ? 3 : type === 4 ? 2 : 1;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = new Uint8Array(w * h * 4);
  const prev = new Uint8Array(stride);
  const cur = new Uint8Array(stride);
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i += 1) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = x;
      if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) { const pp = a + b - c; const pa = Math.abs(pp - a); const pb = Math.abs(pp - b); const pc = Math.abs(pp - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      cur[i] = v & 0xff;
    }
    for (let x = 0; x < w; x += 1) {
      const o = (y * w + x) * 4;
      const s = x * bpp;
      if (type === 6) { out[o] = cur[s]; out[o + 1] = cur[s + 1]; out[o + 2] = cur[s + 2]; out[o + 3] = cur[s + 3]; } else if (type === 2) { out[o] = cur[s]; out[o + 1] = cur[s + 1]; out[o + 2] = cur[s + 2]; out[o + 3] = 255; } else if (type === 4) { out[o] = out[o + 1] = out[o + 2] = cur[s]; out[o + 3] = cur[s + 1]; } else { out[o] = out[o + 1] = out[o + 2] = cur[s]; out[o + 3] = 255; }
    }
    prev.set(cur);
  }
  return { w, h, data: out };
}

/** 왼쪽 반은 빨강, 오른쪽 반은 파랑인 w×h 그림의 픽셀. clear 를 주면 그 사각형은 투명하다. */
function halfPixels(w = 40, h = 40, clear: { x: number; y: number; w: number; h: number } | null = null): Uint8Array {
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = (y * w + x) * 4;
      if (clear && x >= clear.x && x < clear.x + clear.w && y >= clear.y && y < clear.y + clear.h) continue;
      if (x < w / 2) d[o] = 255; else d[o + 2] = 255;
      d[o + 3] = 255;
    }
  }
  return d;
}
const HALF = halfPixels();
const HALF_PNG = encodePng(40, 40, HALF);
const HALF_B64 = HALF_PNG.toString('base64');

// ---- 가짜 DOM ----

class FakeNode {}
type Handler = (e: any) => unknown;
class FakeEl extends FakeNode {
  children: FakeEl[] | any[] = [];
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
  clientHeight = 600;
  width = 300;
  height = 150;
  clicks = 0;
  files: unknown[] | null = null;
  ctx: FakeCtx | null = null;
  cls = new Set<string>();
  classList = { add: (c: string) => this.cls.add(c), remove: (c: string) => this.cls.delete(c), toggle: (c: string, on?: boolean) => { const v = on ?? !this.cls.has(c); if (v) this.cls.add(c); else this.cls.delete(c); return v; }, contains: (c: string) => this.cls.has(c) };
  constructor(public tag: string, public localName = tag) { super(); }
  get textContent(): string { return this.children.length ? this.children.map(text).join('') : this.ownText; }
  set textContent(v: string) { this.children = []; this.ownText = String(v); }
  get childNodes() { return [...this.children]; }
  get attributes() { return [...this.attrs.entries()].map(([name, value]) => ({ name, value })); }
  // 실제 DOM 은 배열을 넣으면 "[object HTMLElement]" 같은 글로 바꿔 보인다. 그런 실수를 시험에서 바로 알게 거절한다
  append(...c: unknown[]) { for (const x of c) { if (Array.isArray(x) || (typeof x === 'object' && x !== null && !(x instanceof FakeEl))) throw new Error(`요소가 아닌 것을 넣었다: ${String(x)}`); if (x instanceof FakeEl) x.parentEl = this; this.children.push(x as FakeEl); } }
  replaceChildren(...c: unknown[]) { this.children = []; this.append(...c); }
  setAttribute(k: string, v: string) { this.attrs.set(k, String(v)); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  hasAttribute(k: string) { return this.attrs.has(k); }
  removeAttribute(k: string) { this.attrs.delete(k); }
  addEventListener(type: string, fn: Handler) { this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]); }
  fire(type: string, e: any = {}) { let r: unknown; for (const fn of this.handlers.get(type) ?? []) r = fn(e); return r; }
  matches(sel: string): boolean {
    if (sel === '*') return true;
    const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(sel);
    if (m) return this.attrs.has(m[1]) && (m[2] === undefined || this.attrs.get(m[1]) === m[2]);
    return this.tag === sel;
  }
  querySelectorAll(sel: string): FakeEl[] { return findAll(this, (e) => e !== this && e.matches(sel)); }
  querySelector(sel: string): FakeEl | null { return this.querySelectorAll(sel)[0] ?? null; }
  remove() { if (this.parentEl) this.parentEl.children = this.parentEl.children.filter((c) => c !== this); this.parentEl = null; }
  focus() {}
  click() { this.clicks += 1; }
  setPointerCapture() {}
  releasePointerCapture() {}
  getBoundingClientRect() { const left = parseFloat(this.style.left ?? '') || 0; const top = parseFloat(this.style.top ?? '') || 0; return { left, top, right: left, bottom: top, width: parseFloat(this.style.width ?? '') || 0, height: parseFloat(this.style.height ?? '') || 0 }; }
  getContext() { this.ctx ??= new FakeCtx(this); return this.ctx; }
  /** 마지막으로 칠한 픽셀을 진짜 PNG 로 만든다. 그래서 화면이 만든 고른 모양을 풀어 볼 수 있고, 실제 논리도 받는다. */
  toDataURL() { const c = this.getContext(); return `data:image/png;base64,${encodePng(this.width, this.height, c.pixels()).toString('base64')}`; }
}
class FakeCtx {
  buf: Uint8ClampedArray | null = null;
  puts: Array<{ x: number; y: number; w: number; h: number; data: Uint8ClampedArray }> = [];
  constructor(private canvas: FakeEl) {}
  pixels() { if (!this.buf || this.buf.length !== this.canvas.width * this.canvas.height * 4) this.buf = new Uint8ClampedArray(this.canvas.width * this.canvas.height * 4); return this.buf; }
  createImageData(w: number, h: number) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
  putImageData(img: { width: number; height: number; data: Uint8ClampedArray }, x: number, y: number) {
    this.puts.push({ x, y, w: img.width, h: img.height, data: img.data });
    const b = this.pixels();
    for (let j = 0; j < img.height; j += 1) for (let i = 0; i < img.width; i += 1) for (let k = 0; k < 4; k += 1) b[((y + j) * this.canvas.width + x + i) * 4 + k] = img.data[(j * img.width + i) * 4 + k];
  }
  clearRect() { this.buf = null; }
  drawImage() {}
  getImageData() { return { data: this.pixels() }; }
}

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const text = (n: unknown): string => (typeof n === 'string' ? n : n instanceof FakeEl ? n.textContent : '');
function findAll(n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) findAll(c, pred, out);
  return out;
}

// ---- 6.3절의 JSON(손으로 만든 것) ----

const LIMITS = { imageBytes: 4194304, side: 4096, maskChars: 800000, pieces: 200, regions: 200, clip: 8, holes: 40, points: 400 };
const ADJ = { hue: 0, saturate: 1, brightness: 1, tint: null, opacity: 1 };
type Json = any;
function piece(id: string, extra: Json = {}): Json {
  return { id, name: '', image: 'im1', hidden: false, place: { move: [0, 0], rotate: 0, scale: [1, 1], pivot: null }, matrix: [1, 0, 0, 1, 0, 0], clip: [], holes: [], adjust: { ...ADJ }, from: null, inner: { x: 0, y: 0, w: 40, h: 40 }, box: { x: 0, y: 0, w: 40, h: 40 }, ...extra };
}
function scene(): Json {
  return {
    version: '0.1.0',
    canvas: { id: 'cv1', width: 40, height: 40, source: null },
    images: [{ id: 'im1', name: 'half.png', width: 40, height: 40, bytes: HALF_PNG.length }],
    pieces: [piece('pc1', { name: '바탕' })],
    regions: [],
    samples: [{ id: 'otter', title: '수달' }],
    limits: LIMITS,
  };
}
const empty = (): Json => ({ ...scene(), canvas: null, images: [], pieces: [], regions: [] });

/** 키(3.2절): mk, FNV-1a 32비트 16진수 8자, 줄표, 글자 수의 36진수. 가짜 호스트가 고른 모양에 이름을 붙일 때 쓴다. */
function maskKey(data: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i += 1) { h ^= data.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `mk${h.toString(16).padStart(8, '0')}-${data.length.toString(36)}`;
}

interface Opts { caps?: Record<string, unknown>; state?: Json | null; ro?: boolean; host?: Record<string, (p: any) => Promise<unknown>> }

async function setup(opts: Opts = {}) {
  let state: Json | null = opts.state === undefined ? scene() : opts.state;
  const datas: Record<string, string> = { im1: HALF_B64 };
  let rev = 1;
  let seq = 0;
  let tokenSeq = 0;
  let selSeq = 0;
  let rejectNext: string | null = null;
  const log: Array<{ type: 'call' | 'event'; method?: string; params?: any; event?: string; token?: string }> = [];
  const tokens = new Map<string, string>();
  const parsed: string[] = [];
  let listener: ((e: unknown) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const parent: Record<string, unknown> = {};
  const token = () => { const t = `t${(tokenSeq += 1)}`; tokens.set(t, `h${rev}`); return t; };
  const shapeOf = (where: any): Json => {
    if (typeof where === 'string') return clone(state.regions.find((r: Json) => r.id === where).shape);
    if (where.rect) return { kind: 'rect', x: where.rect[0], y: where.rect[1], w: where.rect[2], h: where.rect[3] };
    if (where.ellipse) return { kind: 'ellipse', cx: where.ellipse[0], cy: where.ellipse[1], rx: where.ellipse[2], ry: where.ellipse[3] };
    if (where.polygon) return { kind: 'polygon', points: where.polygon };
    const key = maskKey(where.mask.data);
    datas[key] = where.mask.data;
    return { kind: 'mask', x: where.mask.x, y: where.mask.y, w: where.mask.w, h: where.mask.h, key };
  };
  const boxOf = (s: Json) => (s.kind === 'rect' || s.kind === 'mask' ? { x: s.x, y: s.y, w: s.w, h: s.h } : s.kind === 'ellipse' ? { x: s.cx - s.rx, y: s.cy - s.ry, w: 2 * s.rx, h: 2 * s.ry } : { x: Math.min(...s.points.map((p: number[]) => p[0])), y: Math.min(...s.points.map((p: number[]) => p[1])), w: 0, h: 0 });
  const placed = (s: Json) => ({ ...s, m: null });
  /** 받은 조작을 손으로 만든 JSON 에 흉내 낸다. 화면이 다시 읽어 그리게 하려는 것이라 논리의 계산을 모두 하지는 않는다. */
  function applyFake(steps: any[]) {
    const ids: Record<string, string> = {};
    const created: string[] = [];
    const ref = (v: string) => ids[v] ?? v;
    for (const st of steps) {
      const input = st.input;
      const pcOf = (id: string) => state.pieces.find((p: Json) => p.id === ref(id));
      if (st.op === 'canvas.start') {
        state = scene();
        if (input.image?.file) { delete datas.im1; Object.assign(state.images[0], { name: input.image.name, bytes: input.image.bytes ?? 0, mime: input.image.mime, file: input.image.file }); }
        else if (input.image) { datas.im1 = input.image.data; state.images[0].name = input.image.name; state.images[0].bytes = Buffer.from(input.image.data, 'base64').length; }
        else state.canvas.source = { sample: input.sample, title: '수달' };
      } else if (st.op === 'canvas.clear') state = null;
      else if (st.op === 'region.add') {
        const shape = shapeOf(input.where);
        const id = `rg${(seq += 1)}`;
        state.regions.push({ id, name: input.name ?? '', note: '', auto: Boolean(input.auto), shape, box: boxOf(shape) });
        ids[st.as] = id;
        created.push(id);
      } else if (st.op === 'piece.lift') {
        const from = pcOf(input.from);
        const shape = placed(shapeOf(input.where));
        const id = `pc${(seq += 10)}`;
        const np = { ...clone(from), id, name: '뗀 조각', from: from.id, clip: [...from.clip, shape], box: boxOf(shape) };
        if (input.cut !== false) from.holes.push(shape);
        state.pieces.splice(state.pieces.indexOf(from) + 1, 0, np);
        if (st.as) ids[st.as] = id;
        created.push(id);
      } else if (st.op === 'piece.erase') pcOf(input.piece).holes.push(placed(shapeOf(input.where)));
      else if (st.op === 'piece.place') {
        const p = pcOf(input.piece);
        if (input.move) { const dx = input.move[0] - p.place.move[0]; const dy = input.move[1] - p.place.move[1]; p.place.move = input.move; p.matrix = [p.matrix[0], p.matrix[1], p.matrix[2], p.matrix[3], p.matrix[4] + dx, p.matrix[5] + dy]; p.box = { ...p.box, x: p.box.x + dx, y: p.box.y + dy }; }
        if (input.rotate !== undefined) p.place.rotate = input.rotate;
        if (input.scale !== undefined) p.place.scale = input.scale;
      } else if (st.op === 'piece.adjust') { const p = pcOf(input.piece); for (const k of ['hue', 'saturate', 'brightness', 'tint', 'opacity']) if (k in input) p.adjust[k] = input[k]; }
      else if (st.op === 'piece.set') { const p = pcOf(input.piece); if ('name' in input) p.name = input.name; if ('hidden' in input) p.hidden = input.hidden; }
      else if (st.op === 'piece.remove') state.pieces = state.pieces.filter((p: Json) => p.id !== ref(input.piece));
      else if (st.op === 'piece.unerase') pcOf(input.piece).holes = [];
      else if (st.op === 'piece.add') {
        // 처음 그림 파일(im1)과 겹치지 않는 id 다
        const imId = `im${100 + (seq += 1)}`;
        if (input.image.file) state.images.push({ id: imId, name: input.image.name, width: 40, height: 40, bytes: input.image.bytes ?? 0, mime: input.image.mime, file: input.image.file });
        else {
          datas[imId] = input.image.data;
          state.images.push({ id: imId, name: input.image.name, width: 40, height: 40, bytes: 100 });
        }
        const id = `pc${(seq += 10)}`;
        state.pieces.push(piece(id, { image: imId, name: input.name ?? '' }));
        if (st.as) ids[st.as] = id;
        created.push(id);
      } else if (st.op === 'canvas.crop') {
        const s = shapeOf(input.where);
        const b = boxOf(s);
        state.canvas = { ...state.canvas, width: Math.round(b.w), height: Math.round(b.h) };
      } else if (st.op === 'image.toFile') {
        // 옛 base64 그림 파일을 작업의 파일로 바꾼다. 그림은 그대로라 받아 둔 글을 그대로 쓴다
        const im = state.images.find((x: Json) => x.id === input.image);
        delete im.old;
        Object.assign(im, { mime: 'image/png', file: input.file });
      }
    }
    rev += 1;
    return { ok: true, revision: `h${rev}`, ids, created, summary: `조작 ${steps.map((s) => s.op).join(', ')}`, notices: [], conflicts: [] };
  }
  const caps = { edit: true, selection: true, conceptSelection: true, conceptPick: true, output: ['html', 'svg', 'png'], ...(opts.caps ?? {}) };
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async (p) => {
      if (Array.isArray(p?.targets)) {
        const out: Record<string, string> = {};
        for (const t of p.targets) {
          const n = String(t).slice('data:'.length);
          if (!(n in datas)) throw new Error(`TARGET_NOT_FOUND: ${n} 이 없다`);
          out[n] = datas[n];
        }
        return { ok: true, base: `h${rev}`, body: { data: out }, withOthers: { data: out }, instance: 'p1', editing: { id: 'p1', title: 'PNG Image', kind: 'concept' }, renderToken: token() };
      }
      const body = state ?? empty();
      return { ok: true, base: `h${rev}`, body: clone(body), withOthers: clone(body), instance: 'p1', editing: { id: 'p1', title: 'PNG Image', kind: 'concept' }, renderToken: token() };
    },
    capabilities: async () => (opts.ro ? { ...caps, edit: false, conceptSelection: false, conceptPick: false } : caps),
    applyOperation: async (req) => {
      if (rejectNext) { const summary = rejectNext; rejectNext = null; return { ok: false, error: 'INVALID_INPUT', summary }; }
      return applyFake(req.steps);
    },
    shareSelection: async () => ({ ok: true, selection: `sel${(selSeq += 1)}` }),
    setPick: async () => ({ ok: true }),
    saveOutput: async () => ({ ok: true, output: 'o1', artifact: 'o1', fileName: 'half-40x40.png', width: 40, height: 40 }),
    ...(opts.host ?? {}),
  };
  parent.postMessage = (msg: Record<string, any>) => {
    if (typeof msg.method !== 'string') { log.push({ type: 'event', event: msg.event, token: msg.token }); return; }
    log.push({ type: 'call', method: msg.method, params: clone(msg.params) });
    const id = msg.id;
    last = answers[msg.method](msg.params).then(
      (result) => listener!({ source: parent, data: { aic: 1, id, result } }),
      (err: Error) => listener!({ source: parent, data: { aic: 1, id, error: err.message } }),
    );
  };
  const els = new Map<string, FakeEl>();
  const TAGS: Record<string, string> = { selCanvas: 'canvas', drawing: 'svg', overlay: 'svg', imageDefs: 'defs', pieceDefs: 'defs', pieces: 'g' };
  const getEl = (id: string) => { if (!els.has(id)) els.set(id, new FakeEl(TAGS[id] ?? 'div')); return els.get(id)!; };
  // 화면 파일에 적힌 요소는 그 글(aria-label, title, placeholder)과 함께 미리 만들어 둔다. 언어를 바꿀 때 화면이 이 요소들의 글을 바꾼다
  const markup: FakeEl[] = [];
  for (const m of html.slice(html.indexOf('<body>'), html.indexOf('<script>')).matchAll(/<(\w+)\s([^>]*)>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[2])?.[1];
    if (!id) continue;
    const n = getEl(id);
    for (const a of m[2].matchAll(/\b(aria-label|title|placeholder)="([^"]*)"/g)) n.setAttribute(a[1], a[2]);
    markup.push(n);
  }
  /** 그림의 글을 읽는다. 조각들(<g data-piece>)은 요소로 만들어 끌기를 볼 수 있게 하고, 읽은 글은 모아 둔다. */
  class DOMParser {
    parseFromString(t: string) {
      parsed.push(t);
      const root = new FakeEl('svg');
      Object.defineProperty(root, 'nodeName', { value: 'svg' });
      for (const m of t.matchAll(/<g data-piece="([^"]+)"(?: transform="([^"]+)")?(?: opacity="([^"]+)")?>/g)) {
        const g = new FakeEl('g');
        g.setAttribute('data-piece', m[1]);
        if (m[2]) g.setAttribute('transform', m[2]);
        if (m[3]) g.setAttribute('opacity', m[3]);
        root.append(g);
      }
      return { documentElement: root, getElementsByTagName: () => [] };
    }
  }
  const winHandlers = new Map<string, Handler[]>();
  const document = {
    documentElement: { lang: 'en' },
    title: /<title>([^<]*)<\/title>/.exec(html)![1],
    body: { querySelectorAll: () => [...markup] },
    getElementById: getEl,
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    importNode: (n: unknown) => n,
    activeElement: null,
    querySelector: (sel: string) => { for (const e of els.values()) { if (e.matches(sel)) return e; const f = e.querySelector(sel); if (f) return f; } return null; },
  };
  const env = vm.createContext({
    parent,
    Node: FakeNode,
    DOMParser,
    atob: (s: string) => Buffer.from(s, 'base64').toString('latin1'),
    btoa: (s: string) => Buffer.from(s, 'latin1').toString('base64'),
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    document,
    window: { addEventListener: (type: string, fn: Handler) => { if (type === 'message') listener = fn; winHandlers.set(type, [...(winHandlers.get(type) ?? []), fn]); } },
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
  const buttons = (root: FakeEl, label: string) => findAll(root, (e) => e.tag === 'button' && (text(e) === label || e.attrs.get('aria-label') === label));
  const press = async (root: FakeEl, label: string) => {
    const hit = buttons(root, label);
    assert.ok(hit.length > 0, `${label} 버튼을 찾지 못함`);
    assert.ok(!hit[0].attrs.has('disabled'), `${label} 버튼이 꺼져 있다`);
    void hit[0].fire('click', {});
    await settle();
  };
  const byAria = (root: FakeEl, aria: string) => findAll(root, (e) => e.attrs.get('aria-label') === aria)[0];
  const calls = (method?: string) => log.filter((x) => x.type === 'call' && (!method || x.method === method));
  const ops = () => calls('applyOperation').map((c) => c.params);
  const picks = () => calls('setPick').map((c) => c.params);
  const shares = () => calls('shareSelection').map((c) => c.params);
  /** 지금 보이는 그림 전체의 픽셀과 그림 파일의 픽셀을 넣어 둔다(브라우저가 하는 일). */
  const setPixels = (comp: Uint8Array = HALF, imgs: Record<string, Uint8Array> = { im1: HALF }) => {
    (env as any).__comp = { seq: -1, w: 40, h: 40, data: comp };
    (env as any).__imgs = Object.fromEntries(Object.entries(imgs).map(([k, d]) => [k, { w: 40, h: 40, data: d }]));
    run(`compositePixels = () => Promise.resolve(__comp); for (const [k, v] of Object.entries(__imgs)) pixelCache.set(k, { ready: v, promise: Promise.resolve(v) });`);
  };
  /** 그림판 위치 (x, y) 를 그림 칸의 화면 위치로. */
  const at = (x: number, y: number) => { const v = get('({ x: view.x, y: view.y, z: view.zoom })'); return { clientX: v.x + x * v.z, clientY: v.y + y * v.z }; };
  const pointer = (type: string, x: number, y: number, mods: Record<string, unknown> = {}) => el('stage').fire(`pointer${type}`, { ...at(x, y), button: 0, pointerId: 1, preventDefault() {}, ...mods });
  const dragTo = async (a: [number, number], b: [number, number], mods: Record<string, unknown> = {}) => {
    pointer('down', a[0], a[1], mods);
    await settle();
    for (let i = 1; i <= 4; i += 1) pointer('move', a[0] + ((b[0] - a[0]) * i) / 4, a[1] + ((b[1] - a[1]) * i) / 4, mods);
    pointer('up', b[0], b[1], mods);
    await settle();
  };
  const clickAt = async (x: number, y: number, mods: Record<string, unknown> = {}) => {
    pointer('down', x, y, mods);
    await settle();
    pointer('up', x, y, mods);
    await settle();
  };
  const tool = (k: string) => run(`setTool(${JSON.stringify(k)})`);
  const emit = async (d: Record<string, unknown>) => { listener!({ source: parent, data: { aic: 1, ...d } }); await settle(); };
  await settle();
  return {
    env, log, tokens, parsed, datas, run, get, settle, el, press, buttons, byAria, calls, ops, picks, shares, setPixels, pointer, dragTo, clickAt, tool, emit, winHandlers,
    get state() { return state; },
    set state(v: Json) { state = v; },
    reject(summary: string) { rejectNext = summary; },
    rev: () => `h${rev}`,
  };
}

const maskCount = (m: Uint8Array) => m.reduce((n, v) => n + (v ? 1 : 0), 0);

// ---- 작업의 파일(13.4절, 15절) ----

const FILES = { maxBytes: 1073741824, largeBytes: 10485760 };
/** 화면이 바이트를 올릴 수 있는 호스트(AIC 0.3.11 부터). */
const ADD_FILES = { files: { ...FILES, addFile: true } };
const JPEG_URL = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]).toString('base64')}`;
const WEBP_URL = `data:image/webp;base64,${Buffer.from('RIFF\0\0\0\0WEBPVP8 ').toString('base64')}`;
const HALF_URL = `data:image/png;base64,${HALF_B64}`;
const NEED_NEWER = 'Adding pictures needs AIC 0.3.11 or later. Update AIC and try again';
const workFile = (extra: Json = {}): Json => ({ id: 'file-3', kind: 'image', mediaType: 'image/jpeg', bytes: 5000, fileName: 'photo.jpg', large: false, width: 40, height: 40, reduced: null, ...extra });
/** 늘 그림의 원본으로 HALF 를 주는 readFile. */
const readHalf = async () => ({ ok: true, kind: 'image', mediaType: 'image/png', dataUrl: HALF_URL });

/**
 * 가짜 호스트의 addFile. 받은 것을 added 에 모으고 file-1, file-2 차례로 id 를 준다. 올린 것이 PNG 바이트면 그 IHDR 의 너비와 높이와 바이트 수를,
 * 놓은 파일 그대로면 40×40 과 그 파일의 형식을 작업의 파일의 사실로 돌려준다(코어가 하는 일).
 */
function adder(added: Json[]) {
  return async (p: any) => {
    added.push(p);
    const bytes = ArrayBuffer.isView(p.data) ? Buffer.from(p.data as Uint8Array) : null;
    const png = Boolean(bytes && bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47);
    return {
      ok: true,
      file: workFile({
        id: `file-${added.length}`,
        mediaType: png ? 'image/png' : String(p.data?.type ?? ''),
        fileName: p.name,
        bytes: bytes ? bytes.length : Number(p.data?.size ?? 0),
        width: png ? bytes!.readUInt32BE(16) : 40,
        height: png ? bytes!.readUInt32BE(20) : 40,
      }),
    };
  };
}

// ---- 시험 ----

test('그리기 코드: 화면 파일의 draw:begin 과 draw:end 사이가 src/draw.js 와 글자 그대로 같다', () => {
  const js = fs.readFileSync(path.join(here, 'draw.js'), 'utf8');
  const cut = (s: string) => {
    const a = s.indexOf('// draw:begin');
    const b = s.indexOf('// draw:end');
    assert.ok(a >= 0 && b > a, '표시 둘이 있다');
    return s.slice(a, b);
  };
  // 줄 끝은 받은 곳마다 다를 수 있어(CRLF, LF) 맞춘 뒤 견준다
  assert.equal(cut(html).replace(/\r\n/g, '\n'), cut(js).replace(/\r\n/g, '\n'));
  assert.equal(html.split('// draw:begin').length, 2, '표시는 한 번만 있다');
});

test('시작 화면: 그림이 없으면 파일을 넣는 큰 칸과 [샘플로 시작] 이 있고, 샘플이나 작업의 파일로 올린 그림으로 canvas.start 를 보낸다. 옛 호스트에서는 그림을 넣지 않고 AIC 를 올리라고 알린다', async () => {
  const t = await setup({ state: null });
  const start = t.el('startView');
  assert.equal(start.hidden, false);
  assert.equal(t.el('main').hidden, true);
  assert.equal(t.el('bar').hidden, true);
  assert.match(text(start), /Drop a picture file here, or click to choose one\. You can also paste one \(Ctrl\+V\)\.Adding pictures needs AIC 0\.3\.11 or later\. Update AIC and try again/);
  // 작업의 파일이 없는 옛 호스트(AIC 0.3.11 앞): 큰 칸, [파일 고르기], 놓기, 붙여 넣기 모두 AIC 를 올리라고 알리고 아무것도 보내지 않는다
  const toastAfter = async (fn: () => unknown) => { t.el('toast').textContent = ''; fn(); await t.settle(); return t.el('toast').textContent; };
  assert.equal(await toastAfter(() => findAll(start, (e) => e.attrs.get('id') === 'drop')[0].fire('click', {})), NEED_NEWER);
  assert.equal(await toastAfter(() => t.buttons(start, 'Choose file')[0].fire('click', {})), NEED_NEWER);
  assert.equal(await toastAfter(() => t.winHandlers.get('drop')![0]({ dataTransfer: { files: [{ name: 'a.png', type: 'image/png', size: 100 }] }, preventDefault() {} })), NEED_NEWER);
  assert.equal(await toastAfter(() => t.winHandlers.get('paste')![0]({ target: null, clipboardData: { files: [{ name: 'b.png', type: 'image/png', size: 100 }] }, preventDefault() {} })), NEED_NEWER);
  (t.env as any).__u = HALF_URL;
  assert.equal(await toastAfter(() => t.run(`acceptDataUrl('half.png', __u, 'start')`)), NEED_NEWER, 'base64 로 넣지 않는다');
  assert.equal(t.calls('addFile').length + t.calls('pickFile').length, 0);
  assert.equal(t.ops().length, 0);
  assert.equal(start.hidden, false);
  await t.press(start, 'Start with sample');
  assert.deepEqual(t.ops()[0].steps, [{ op: 'canvas.start', input: { sample: 'otter', reason: 'The person chose the sample otter (수달) on the screen' } }]);
  assert.equal(t.el('main').hidden, false);
  assert.equal(t.el('startView').hidden, true);

  // addFile 이 있는 호스트: PNG 는 바이트 그대로 올리고 받은 파일 id 로 보낸다. PNG 가 아니면 PNG 로 바꾸는데, 열지 못하면 알리고 올리지 않는다.
  // 긴 변의 한도는 올린 파일의 사실(코어가 읽은 너비와 높이)로 본다
  const added: Json[] = [];
  const f = await setup({ state: null, caps: ADD_FILES, host: { addFile: adder(added), readFile: readHalf } });
  const accept = (name: string, b64: string) => { (f.env as any).__u = `data:image/png;base64,${b64}`; f.run(`acceptDataUrl(${JSON.stringify(name)}, __u, 'start')`); return f.settle(); };
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60)]).toString('base64');
  await accept('photo.jpg', jpeg);
  assert.equal(f.ops().length, 0);
  assert.equal(added.length, 0, '열지 못한 그림은 올리지 않는다');
  assert.equal(f.el('toast').textContent, 'Could not open this picture file. Add a PNG, JPEG, GIF or WebP file');
  const wide = Buffer.from(HALF_PNG);
  wide.writeUInt32BE(5000, 16);
  await accept('wide.png', wide.toString('base64'));
  assert.equal(f.el('toast').textContent, 'The picture is too large (5000×40, longest side limit 4096 pixels)');
  assert.equal(f.ops().length, 0, '틀린 파일은 보내지 않는다');
  await accept('half.png', HALF_B64);
  assert.equal(added.at(-1).name, 'half.png');
  assert.deepEqual(Buffer.from(added.at(-1).data), HALF_PNG, 'PNG 의 바이트를 바꾸지 않고 올린다');
  assert.deepEqual(f.ops()[0].steps, [{ op: 'canvas.start', input: { image: { file: 'file-2', name: 'half.png', width: 40, height: 40, mime: 'image/png', bytes: HALF_PNG.length }, reason: 'The person added the image file half.png (40×40) on the screen' } }]);
  assert.equal(f.el('main').hidden, false);

  // 보기만 하는 화면: 그림이 없다고만 적는다
  const ro = await setup({ state: null, ro: true });
  assert.equal(text(ro.el('startView')), 'No picture yet.');
  assert.equal(findAll(ro.el('startView'), (e) => e.tag === 'button').length, 0);
});

test('그림 파일 받기: 처음 그릴 때 data:<이름> 으로 따로 받아 그 글로 그리고, 받은 것은 다시 받지 않으며, 다 그린 뒤 rendered 를 보낸다', async () => {
  const t = await setup();
  const reads = t.calls('readConcept').map((c) => c.params ?? null);
  assert.deepEqual(reads, [null, { targets: ['data:im1'] }], '개념을 읽고 아직 없는 그림 파일만 따로 받는다');
  const defs = t.parsed.find((s) => s.includes('<image id="i-im1"'))!;
  assert.ok(defs.includes(`href="data:image/png;base64,${HALF_B64}"`), '받은 base64 로 그린다');
  assert.ok(t.parsed.some((s) => s.includes('<g data-piece="pc1"><use href="#i-im1"/></g>')));
  const rendered = t.log.filter((x) => x.type === 'event' && x.event === 'rendered');
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].token, 't1', '개념 읽기의 표를 돌려보낸다(그림 파일을 받은 읽기의 표가 아니다)');
  assert.ok(t.log.indexOf(rendered[0]) > t.log.findIndex((x) => x.params?.targets), '그림 파일을 받은 뒤 그렸다고 알린다');
  assert.equal(text(t.byAria(t.el('bar'), 'Canvas size')), '40×40');
  // 조각을 옮겨도 그림 파일은 다시 받지 않고, 정의(수 MB)도 다시 넣지 않는다
  const parsedBefore = t.parsed.length;
  t.state.pieces[0].matrix = [1, 0, 0, 1, 3, 0];
  t.state.pieces[0].place.move = [3, 0];
  await t.emit({ event: 'change', rev: 'h2' });
  assert.equal(t.calls('readConcept').filter((c) => c.params?.targets).length, 1);
  assert.deepEqual(t.parsed.slice(parsedBefore), ['<svg xmlns="http://www.w3.org/2000/svg"><g data-piece="pc1" transform="matrix(1 0 0 1 3 0)"><use href="#i-im1"/></g></svg>'], '바뀐 조각들만 다시 넣는다');
  // 고른 모양이 든 조각이 생기면 그 key 만 받는다
  const key = maskKey('AAAA');
  t.datas[key] = 'AAAA';
  t.state.pieces.push(piece('pc2', { clip: [{ kind: 'mask', x: 0, y: 0, w: 2, h: 2, key, m: null }] }));
  await t.emit({ event: 'change', rev: 'h3' });
  assert.deepEqual(t.calls('readConcept').filter((c) => c.params?.targets).map((c) => c.params.targets), [['data:im1'], [`data:${key}`]]);
  assert.ok(t.parsed.some((s) => s.includes(`<image id="m-${key}" width="2" height="2" href="data:image/png;base64,AAAA"/>`)));
  // 받지 못한 이름은 그 부분만 그리지 못했다고 알리고, 그래도 그렸다고 알린다(호스트가 기다리지 않게)
  t.state.pieces.push(piece('pc3', { clip: [{ kind: 'mask', x: 0, y: 0, w: 2, h: 2, key: 'mk00000000-1', m: null }] }));
  const r0 = t.log.filter((x) => x.event === 'rendered').length;
  await t.emit({ event: 'change', rev: 'h4' });
  assert.match(t.el('error').textContent, /Could not load mk00000000-1 \(image files or selection shapes\), so those parts are not drawn/);
  assert.equal(t.el('error').hidden, false);
  assert.equal(t.log.filter((x) => x.event === 'rendered').length, r0 + 1);
});

test('고른 곳의 픽셀 표: 사각형, 타원, 둘러 그리기(감은 수), 비슷한 색(이어진 곳만과 그림 전체), 뒤집기, 넓히기, 좁히기', async () => {
  const t = await setup();
  const m = (code: string) => vm.runInContext(code, t.env) as Uint8Array;
  const rect = m('rectMask(10, 10, { x: 2, y: 3, w: 4, h: 2 })');
  assert.equal(maskCount(rect), 8);
  assert.deepEqual([rect[3 * 10 + 2], rect[3 * 10 + 5], rect[3 * 10 + 6], rect[5 * 10 + 2]], [1, 1, 0, 0]);
  // 타원: 지름 8 의 원은 가운데가 픽셀 가운데 안인 픽셀 52개다(위아래와 좌우가 같다)
  const circle = m('ellipseMask(10, 10, { cx: 5, cy: 5, rx: 4, ry: 4 })');
  assert.equal(maskCount(circle), 52);
  for (let y = 0; y < 10; y += 1) for (let x = 0; x < 10; x += 1) assert.equal(circle[y * 10 + x], circle[y * 10 + (9 - x)], '좌우가 같다');
  // 다각형: 삼각형, 그리고 별 모양(자기와 겹친 다각형)은 감은 수로 가운데도 안이다(SVG 의 기본 채움 규칙)
  assert.equal(maskCount(m('polygonMask(10, 10, [[0, 0], [10, 0], [0, 10]])')), 45);
  const star = m('polygonMask(20, 20, [[10, 0], [16, 19], [1, 7], [19, 7], [4, 19]])');
  assert.equal(star[11 * 20 + 10], 1, '별의 가운데가 골라진다');
  assert.ok(t.get('windingAt([[10, 0], [16, 19], [1, 7], [19, 7], [4, 19]], 10.5, 11.5)') !== 0);
  // 비슷한 색: 빨강 둘이 파랑 줄로 나뉜 그림. 이어진 곳만이면 누른 쪽만, 그림 전체면 둘 다다
  const px = new Uint8Array(6 * 2 * 4);
  for (let y = 0; y < 2; y += 1) for (let x = 0; x < 6; x += 1) { const o = (y * 6 + x) * 4; px.set(x === 2 ? [0, 0, 255, 255] : x === 5 ? [240, 10, 10, 255] : [255, 0, 0, 255], o); }
  (t.env as any).__px = { w: 6, h: 2, data: px };
  assert.equal(maskCount(m('wandMask(__px, 0, 0, 32, true)')), 4, '파랑 줄에서 멈춘다');
  assert.equal(maskCount(m('wandMask(__px, 0, 0, 32, false)')), 10, '그림 전체에서 비슷한 빨강을 모두 고른다');
  assert.equal(maskCount(m('wandMask(__px, 0, 0, 10, false)')), 8, '허용 범위가 좁으면 조금 다른 빨강(빨강이 15 다름)은 빠진다');
  assert.equal(maskCount(m('wandMask(__px, 0, 0, 255, true)')), 12);
  // 뒤집기와 더하기, 빼기
  assert.equal(maskCount(m('invertMask(rectMask(10, 10, { x: 2, y: 3, w: 4, h: 2 }))')), 92);
  assert.equal(maskCount(m(`combineMasks(rectMask(10, 10, { x: 0, y: 0, w: 4, h: 4 }), rectMask(10, 10, { x: 2, y: 2, w: 4, h: 4 }), 'add')`)), 28);
  assert.equal(maskCount(m(`combineMasks(rectMask(10, 10, { x: 0, y: 0, w: 4, h: 4 }), rectMask(10, 10, { x: 2, y: 2, w: 4, h: 4 }), 'sub')`)), 12);
  // 넓히기: 한 픽셀을 1 넓히면 위아래 왼쪽 오른쪽으로 다섯, 2 넓히면 거리 2 안의 열셋이다
  assert.equal(maskCount(m('growMask(rectMask(9, 9, { x: 4, y: 4, w: 1, h: 1 }), 9, 9, { x: 4, y: 4, w: 1, h: 1 }, 1)')), 5);
  assert.equal(maskCount(m('growMask(rectMask(9, 9, { x: 4, y: 4, w: 1, h: 1 }), 9, 9, { x: 4, y: 4, w: 1, h: 1 }, 2)')), 13);
  assert.equal(maskCount(m('growMask(rectMask(9, 9, { x: 0, y: 0, w: 1, h: 1 }), 9, 9, { x: 0, y: 0, w: 1, h: 1 }, 3)')), 11, '그림판 밖으로는 넓히지 않는다');
  // 좁히기: 5×5 를 1 좁히면 3×3, 2 좁히면 1×1 이다. 그림판 전체를 고르고 좁히면 가장자리에서는 좁히지 않는다
  assert.equal(maskCount(m('shrinkMask(rectMask(9, 9, { x: 2, y: 2, w: 5, h: 5 }), 9, 9, { x: 2, y: 2, w: 5, h: 5 }, 1)')), 9);
  assert.equal(maskCount(m('shrinkMask(rectMask(9, 9, { x: 2, y: 2, w: 5, h: 5 }), 9, 9, { x: 2, y: 2, w: 5, h: 5 }, 2)')), 1);
  assert.equal(maskCount(m('shrinkMask(rectMask(9, 9, { x: 0, y: 0, w: 9, h: 9 }), 9, 9, { x: 0, y: 0, w: 9, h: 9 }, 2)')), 81);
  assert.deepEqual(t.get('maskInfo(rectMask(10, 10, { x: 2, y: 3, w: 4, h: 2 }), 10, 10)'), { box: { x: 2, y: 3, w: 4, h: 2 }, pixels: 8 });
  // 가장자리 선: 픽셀 경계를 따라가고 이어진 경계는 한 토막이다. L 모양은 토막 여섯이다
  assert.equal(t.get('outlineOf(rectMask(4, 4, { x: 1, y: 1, w: 2, h: 2 }), 4, 4, { x: 1, y: 1, w: 2, h: 2 })'), 'M1 1H3M1 3H3M1 1V3M3 1V3');
  (t.env as any).__l = Uint8Array.from([1, 0, 1, 1]);
  assert.equal(t.get('outlineOf(__l, 2, 2, { x: 0, y: 0, w: 2, h: 2 })'), 'M0 0H1M1 1H2M0 2H2M0 0V2M1 0V1M2 1V2');
  assert.deepEqual(t.get('maskInfo(new Uint8Array(100), 10, 10)'), { box: null, pixels: 0 });
  // 둘러 그린 꼭짓점은 그림판 안으로 넣고 겹친 것을 빼며 한도까지 고르게 줄인다
  const many = Array.from({ length: 1000 }, (_, i) => [20 + 15 * Math.cos(i / 159.2), 20 + 15 * Math.sin(i / 159.2)]);
  (t.env as any).__pts = many;
  const reduced = t.get('reducePoints(__pts, 400)') as number[][];
  assert.equal(reduced.length, 400);
  assert.deepEqual(t.get('reducePoints([[-5, 3], [-5, 3], [50, 3], [50, 50.04]], 400)'), [[0, 3], [40, 3], [40, 40]]);
});

test('사각형으로 끌어 고르면 { rect } 를 where 로 알리고, 더하거나 빼면 고른 모양 PNG(검정에 알파)로 떼어 낸다', async () => {
  const t = await setup();
  t.setPixels();
  t.tool('rect');
  await t.dragTo([5, 5], [25, 15]);
  assert.equal(t.get('selection.kind'), 'area');
  const p0 = t.picks().at(-1);
  assert.deepEqual(p0, {
    base: t.rev(),
    payload: { format: 'aic.png/selection-1', kind: 'area', where: { rect: [5, 5, 20, 10] }, region: null, unsaved: false, how: 'rect', box: [5, 5, 20, 10], pixels: 200, colors: [{ color: '#ff0000', share: 0.75 }, { color: '#0000ff', share: 0.25 }], under: ['pc1'] },
    records: ['pc1'],
  });
  assert.equal(t.el('talkBar').hidden, false);
  assert.match(text(t.el('talkBar')), /^Selected: Rectangle 20×10, 200 pixels/);
  assert.deepEqual(t.buttons(t.el('talkBar'), '').length, 0);
  for (const b of ['Lift', 'Copy', 'Erase', 'Crop', 'Adjust colors', 'Send to AI', 'Deselect']) assert.equal(t.buttons(t.el('talkBar'), b).length, 1, b);
  // 모양 하나로 고른 곳은 떼기에도 모양 그대로 보낸다
  await t.press(t.el('talkBar'), 'Copy');
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.lift', as: '$새조각', input: { where: { rect: [5, 5, 20, 10] }, from: 'pc1', cut: false } }]);
  assert.equal(t.get('tool'), 'piece', '뗀 뒤에는 [조각 고르기] 로 바꾼다');
  const made = t.state.pieces.find((p: Json) => p.from === 'pc1');
  assert.deepEqual(t.get('selection.list'), [made.id], '새 조각을 고른다');
  // 타원으로 고른 뒤 Shift 로 사각형을 더하고 Alt 로 빼면 섞어 고른 곳이다
  t.run(`setSelection(null)`);
  t.tool('ellipse');
  await t.dragTo([0, 0], [10, 10]);
  assert.deepEqual(t.picks().at(-1).payload.where, { ellipse: [5, 5, 5, 5] });
  t.tool('rect');
  await t.dragTo([20, 20], [30, 30], { shiftKey: true });
  await t.dragTo([24, 24], [26, 26], { altKey: true });
  const mixed = t.picks().at(-1).payload;
  assert.equal(mixed.how, 'mixed');
  assert.equal(mixed.where, null);
  assert.equal(mixed.region, null);
  assert.equal(mixed.unsaved, true, '픽셀로 고른 곳은 저장하지 않았다고 알린다');
  assert.deepEqual(mixed.box, [0, 0, 30, 30]);
  const circle = 80; // 지름 10 의 원에 가운데가 드는 픽셀(줄마다 10, 10, 8, 8, 4 의 두 배)
  assert.equal(mixed.pixels, circle + 100 - 4);
  assert.match(text(t.el('talkBar')), /^Selected: Combined area 30×30/);
  // 떼어 내기: 고른 모양 PNG 는 감싸는 사각형 크기이고, 고른 픽셀은 검정에 알파 255, 아니면 알파 0 이다
  await t.press(t.el('talkBar'), 'Lift');
  const lift = t.ops().at(-1).steps[0];
  assert.equal(lift.op, 'piece.lift');
  assert.equal(lift.input.from, made.id, '고른 곳에 보이는 맨 위 조각(under[0])에서 뗀다. 앞에서 복사해 뗀 조각이 (5, 5)~(25, 15) 를 덮어 맨 위다');
  assert.equal(lift.input.cut, true);
  const mk = lift.input.where.mask;
  assert.deepEqual([mk.x, mk.y, mk.w, mk.h], [0, 0, 30, 30]);
  assert.doesNotMatch(mk.data, /^data:/, 'data: 머리를 떼고 보낸다');
  const png = decodePng(Buffer.from(mk.data, 'base64'));
  assert.deepEqual([png.w, png.h], [30, 30]);
  const alphaAt = (x: number, y: number) => png.data[(y * 30 + x) * 4 + 3];
  assert.deepEqual([alphaAt(5, 5), alphaAt(0, 0), alphaAt(22, 22), alphaAt(25, 25), alphaAt(15, 15)], [255, 0, 255, 0, 0]);
  let wrongColor = 0;
  for (let i = 0; i < png.data.length; i += 4) if (png.data[i + 3] !== 0 && png.data[i + 3] !== 255) wrongColor += 1; else if (png.data[i + 3] === 255 && (png.data[i] || png.data[i + 1] || png.data[i + 2])) wrongColor += 1;
  assert.equal(wrongColor, 0, '고른 픽셀은 검정이고 알파는 0 이나 255 뿐이다');
  assert.equal(png.data.reduce((n, v, i) => n + (i % 4 === 3 && v === 255 ? 1 : 0), 0), circle + 100 - 4);
});

test('비슷한 색: 빨강을 누르면 이어진 왼쪽 반이 골라지고, 허용 범위와 이어진 곳만을 메뉴에서 바꾼다', async () => {
  const t = await setup();
  t.setPixels();
  t.tool('wand');
  await t.clickAt(10.5, 20.5);
  const p = t.picks().at(-1).payload;
  assert.deepEqual({ ...p, colors: undefined }, { format: 'aic.png/selection-1', kind: 'area', where: null, region: null, unsaved: true, how: 'wand', wand: { x: 10, y: 20, tolerance: 32, contiguous: true }, box: [0, 0, 20, 40], pixels: 800, colors: undefined, under: ['pc1'] });
  assert.deepEqual(p.colors, [{ color: '#ff0000', share: 1 }]);
  // 허용 범위를 바꾸고 그림 전체에서 고른다
  t.byAria(t.el('bar'), 'Tolerance value').fire('change', { target: { value: '300' } });
  assert.equal(t.get('wandOpt.tolerance'), 255, '0 에서 255 사이로 맞춘다');
  t.byAria(t.el('bar'), 'Tolerance').fire('input', { target: { value: '12' } });
  t.byAria(t.el('bar'), 'Connected only').fire('change', { target: { checked: false } });
  assert.match(t.byAria(t.el('bar'), 'Similar colors').attrs.get('title')!, /Current: tolerance 12, whole picture\.$/);
  await t.clickAt(30.5, 3.5);
  assert.deepEqual(t.picks().at(-1).payload.wand, { x: 30, y: 3, tolerance: 12, contiguous: false });
  assert.deepEqual(t.picks().at(-1).payload.box, [20, 0, 20, 40]);
  // Shift 로 다른 색을 더하면 섞어 고른 곳이다
  await t.clickAt(5.5, 5.5, { shiftKey: true });
  assert.equal(t.picks().at(-1).payload.how, 'mixed');
  assert.equal(t.picks().at(-1).payload.pixels, 1600);
  // 메뉴의 좁히기와 뒤집기
  t.byAria(t.el('bar'), 'Pixels to grow or shrink').fire('change', { target: { value: '2' } });
  await t.press(t.el('bar'), 'Shrink');
  assert.equal(t.picks().at(-1).payload.pixels, 1600, '그림판 전체를 고르면 가장자리에서는 좁히지 않는다');
  await t.press(t.el('bar'), 'Invert');
  assert.equal(t.get('selection'), null, '뒤집어 남는 것이 없으면 고른 것을 푼다');
  assert.equal(t.picks().at(-1), null);
});

test('AI 에게 보내기: 픽셀로 고른 곳은 region.add(auto) 를 먼저 보내고 다시 그려 rendered 를 알린 뒤 그 영역 id 로 shareSelection 을 부른다', async () => {
  const t = await setup();
  t.setPixels();
  t.tool('wand');
  await t.clickAt(10.5, 20.5);
  const said = t.byAria(t.el('talkBar'), 'Message about this selection');
  said.fire('input', { target: { value: '이 빨간 곳을 조금 어둡게' } });
  const n0 = t.log.length;
  await t.press(t.el('talkBar'), 'Send to AI');
  const after = t.log.slice(n0);
  const iAdd = after.findIndex((x) => x.method === 'applyOperation');
  const iRead = after.findIndex((x, i) => i > iAdd && x.method === 'readConcept' && !x.params?.targets);
  const iRendered = after.findIndex((x, i) => i > iRead && x.event === 'rendered');
  const iShare = after.findIndex((x) => x.method === 'shareSelection');
  assert.ok(iAdd >= 0 && iAdd < iRead && iRead < iRendered && iRendered < iShare, `차례: ${after.map((x) => x.method ?? x.event).join(' > ')}`);
  const add = after[iAdd].params;
  assert.equal(add.steps.length, 1);
  assert.equal(add.steps[0].op, 'region.add');
  assert.equal(add.steps[0].input.auto, true);
  assert.deepEqual(Object.keys(add.steps[0].input.where), ['mask']);
  assert.deepEqual([add.steps[0].input.where.mask.x, add.steps[0].input.where.mask.y, add.steps[0].input.where.mask.w, add.steps[0].input.where.mask.h], [0, 0, 20, 40]);
  const share = after[iShare].params;
  assert.equal(t.tokens.get(after[iRendered].token!), share.base, '보내는 기준은 그렸다고 알린 revision 이다');
  assert.deepEqual(share, {
    base: t.rev(), role: 'change', said: '이 빨간 곳을 조금 어둡게',
    payload: { format: 'aic.png/selection-1', kind: 'area', where: 'rg1', region: 'rg1', unsaved: false, how: 'wand', wand: { x: 10, y: 20, tolerance: 32, contiguous: true }, box: [0, 0, 20, 40], pixels: 800, colors: [{ color: '#ff0000', share: 1 }], under: ['pc1'] },
    records: ['rg1', 'pc1'],
  });
  assert.match(text(t.el('talkBar')), /Sent to the AI \(selection sel1\) Similar colors 20×40, 800 pixels, region rg1, message "이 빨간 곳을 조금 어둡게"/);
  assert.equal(t.get('talk.said'), '', '보낸 말은 지운다');
  // 다시 보내면 저장한 영역을 그대로 쓴다. 그 영역으로 떼기도 영역 id 로 한다
  await t.press(t.el('talkBar'), 'Send to AI');
  assert.equal(t.ops().filter((o) => o.steps[0].op === 'region.add').length, 1);
  assert.equal(t.shares().at(-1).payload.where, 'rg1');
  await t.press(t.el('talkBar'), 'Erase');
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.erase', input: { where: 'rg1', piece: 'pc1' } }]);
  // 모양으로 고른 곳은 저장하지 않고 모양 그대로 보낸다(왼쪽 반은 방금 지웠으므로 오른쪽 반에서 고른다). 조각과 점도 보낸다
  t.tool('rect');
  await t.dragTo([24, 0], [28, 4]);
  await t.press(t.el('talkBar'), 'Send to AI');
  assert.equal(t.ops().filter((o) => o.steps[0].op === 'region.add').length, 1);
  assert.deepEqual(t.shares().at(-1).payload.where, { rect: [24, 0, 4, 4] });
  assert.deepEqual(t.shares().at(-1).records, ['pc1']);
  t.run(`selectPieces(['pc1'])`);
  await t.settle();
  // 역할 메뉴는 없고(032 30절 1번) role 은 늘 change 로 보낸다. 0.3.0 앞의 호스트는 role 이 없으면 거절한다
  assert.equal(t.el('talkBar').querySelectorAll('select').length, 0, '역할을 고르는 메뉴가 없다');
  await t.press(t.el('talkBar'), 'Send to AI');
  assert.deepEqual(t.shares().at(-1), { base: t.rev(), role: 'change', said: '', payload: { format: 'aic.png/selection-1', kind: 'pieces', pieces: ['pc1'], labels: ['바탕'] }, records: ['pc1'] });
  assert.equal(t.buttons(t.el('talkBar'), 'Lift').length, 0, '조각을 골랐으면 말 칸만 있다');
  await t.clickAt(30.5, 2.2);
  await t.press(t.el('talkBar'), 'Send to AI');
  assert.deepEqual(t.shares().at(-1).payload, { format: 'aic.png/selection-1', kind: 'point', x: 30, y: 2, color: '#0000ff', piece: 'pc1' });
});

test('고르기만 한 것: 끌기가 끝날 때와 고른 것이 바뀔 때 setPick 으로 알리고, 풀면 null 이며, 같은 것은 다시 알리지 않는다', async () => {
  const t = await setup();
  t.setPixels();
  assert.equal(t.picks().length, 0, '고른 것이 없을 때는 알릴 것이 없다');
  t.tool('rect');
  t.pointer('down', 2, 2);
  t.pointer('move', 6, 6);
  t.pointer('move', 10, 10);
  await t.settle();
  assert.equal(t.picks().length, 0, '끄는 동안에는 알리지 않는다');
  t.pointer('up', 10, 10);
  await t.settle();
  assert.equal(t.picks().length, 1);
  // 그림이 바뀌지 않은 다시 읽기는 다시 알리지 않는다
  await t.emit({ event: 'change', rev: null });
  assert.equal(t.picks().length, 1);
  t.run(`selectPieces(['pc1'])`);
  await t.settle();
  assert.deepEqual(t.picks().at(-1).payload, { format: 'aic.png/selection-1', kind: 'pieces', pieces: ['pc1'], labels: ['바탕'] });
  t.el('stage').fire('keydown', { key: 'Escape', preventDefault() {} });
  await t.settle();
  assert.equal(t.picks().at(-1), null);
  assert.equal(t.picks().length, 3);
  // 옛 호스트(conceptPick 없음)와 보기만 하는 화면에서는 부르지 않는다
  for (const caps of [{ conceptPick: false }, { edit: false }]) {
    const o = await setup({ caps });
    o.setPixels();
    o.run(`selectPieces(['pc1'])`);
    await o.settle();
    assert.equal(o.picks().length, 0, JSON.stringify(caps));
  }
});

test('조각 찾기: 투명한 곳은 지나 아래 조각을 고르고, 보이는 곳과 지운 곳과 배치를 따른다. 누르면 고르고 끌면 함께 옮긴다', async () => {
  const st = scene();
  // pc2 는 pc1 에서 왼쪽 반(빨강)을 뗀 조각을 오른쪽으로 10 옮긴 것이다. 가운데에 지운 타원이 있다. pc3 는 왼쪽 위가 투명한 그림이다
  st.images.push({ id: 'im2', name: 'hole.png', width: 40, height: 40, bytes: 100 });
  st.pieces.push(piece('pc2', { name: '뗀 빨강', place: { move: [10, 0], rotate: 0, scale: [1, 1], pivot: null }, matrix: [1, 0, 0, 1, 10, 0], clip: [{ kind: 'rect', x: 0, y: 0, w: 20, h: 40, m: null }], holes: [{ kind: 'ellipse', cx: 10, cy: 20, rx: 3, ry: 3, m: null }], box: { x: 10, y: 0, w: 20, h: 40 } }));
  st.pieces.push(piece('pc3', { name: '구멍 난 그림', image: 'im2', place: { move: [0, 0], rotate: 0, scale: [0.5, 0.5], pivot: [0, 0] }, matrix: [0.5, 0, 0, 0.5, 0, 0], box: { x: 0, y: 0, w: 20, h: 20 } }));
  const t = await setup({ state: st });
  t.datas.im2 = HALF_B64;
  await t.emit({ event: 'change', rev: null });
  t.setPixels(HALF, { im1: HALF, im2: halfPixels(40, 40, { x: 0, y: 0, w: 20, h: 20 }) });
  const top = (x: number, y: number) => t.get(`topPieceAt(${x}, ${y})?.id ?? null`);
  assert.equal(top(5, 30), 'pc1', 'pc2 는 오른쪽으로 옮겨져 여기에는 없다');
  assert.equal(top(15, 30), 'pc2');
  assert.equal(top(20.5, 20.5), 'pc1', 'pc2 의 지운 타원 안은 그 아래 pc1 이다');
  assert.equal(top(35, 30), 'pc1', 'pc2 의 보이는 곳(안쪽 x 20 까지) 밖이다');
  assert.equal(top(5, 5), 'pc1', 'pc3 의 투명한 픽셀은 지나간다');
  assert.equal(top(15, 15), 'pc3', 'pc3 는 반으로 줄어 (0, 0)~(20, 20) 에 있고 오른쪽 아래는 보인다');
  t.run(`pieceById.get('pc2').hidden = true`);
  assert.equal(top(15, 30), 'pc1', '숨긴 조각은 눌리지 않는다');
  t.run(`pieceById.get('pc2').hidden = false`);
  // 누르면 그 조각을 고르고, Shift 로 더하고 빼며, 빈 곳을 누르면 푼다
  t.tool('piece');
  await t.clickAt(15, 30);
  assert.deepEqual(t.get('selection.list'), ['pc2']);
  await t.clickAt(15, 15, { shiftKey: true });
  assert.deepEqual(t.get('selection.list'), ['pc2', 'pc3']);
  assert.match(text(t.el('talkBar')), /^Selected: 2 pieces \(뗀 빨강, 구멍 난 그림\)/);
  // 고른 것 가운데 하나를 끌면 모두 옮긴다. 끄는 동안은 그린 조각의 transform 만 바꾸고 픽셀 단위로 옮긴다
  const z = t.get('view.zoom') as number;
  t.pointer('down', 15, 30);
  await t.settle();
  t.pointer('move', 15 + 3.4, 30);
  t.pointer('move', 15 + 6.6, 30 + 1.2);
  const g2 = findAll(t.el('pieces'), (e) => e.attrs.get('data-piece') === 'pc2')[0];
  assert.equal(g2.attrs.get('transform'), 'translate(7 1) matrix(1 0 0 1 10 0)');
  assert.equal(t.ops().length, 0, '끄는 동안에는 보내지 않는다');
  t.pointer('up', 15 + 6.6, 30 + 1.2);
  await t.settle();
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.place', input: { piece: 'pc2', move: [17, 1] } }, { op: 'piece.place', input: { piece: 'pc3', move: [7, 1] } }]);
  assert.ok(z > 0);
  assert.deepEqual(t.get('selection.list'), ['pc2', 'pc3'], '옮긴 뒤에도 고른 것을 지킨다');
  // 고른 것 하나를 끌지 않고 누르면 그것만 고른다. 빈 곳(그림판 밖)을 누르면 푼다
  await t.clickAt(20, 31);
  assert.deepEqual(t.get('selection.list'), ['pc2']);
  await t.clickAt(-3, -3);
  assert.equal(t.get('selection'), null);
  // 점: 사각형 도구로 한 번 누르면 그 픽셀의 위치와 색과 보이는 조각이다. pc2 는 (17, 1) 로 옮겨져 그림판 x 37 까지 보인다
  t.tool('rect');
  await t.clickAt(36.2, 8.7);
  assert.deepEqual(t.picks().at(-1).payload, { format: 'aic.png/selection-1', kind: 'point', x: 36, y: 8, color: '#0000ff', piece: 'pc2' });
  await t.clickAt(38.2, 8.7);
  assert.deepEqual(t.picks().at(-1).payload, { format: 'aic.png/selection-1', kind: 'point', x: 38, y: 8, color: '#0000ff', piece: 'pc1' });
});

test('곳으로 할 일: [지우기], [자르기], [색 바꾸기], 고른 곳에 보이는 조각이 없으면 떼기와 지우기를 끈다. 거절되면 논리의 문장을 보인다', async () => {
  const t = await setup();
  t.setPixels(halfPixels(40, 40, { x: 0, y: 0, w: 10, h: 10 }), { im1: halfPixels(40, 40, { x: 0, y: 0, w: 10, h: 10 }) });
  t.tool('ellipse');
  await t.dragTo([10, 10], [30, 20]);
  await t.press(t.el('talkBar'), 'Erase');
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.erase', input: { where: { ellipse: [20, 15, 10, 5] }, piece: 'pc1' } }]);
  await t.press(t.el('talkBar'), 'Crop');
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'canvas.crop', input: { where: { ellipse: [20, 15, 10, 5] } } }]);
  assert.equal(t.get('selection'), null, '그림판의 크기가 바뀌면 고른 것을 푼다');
  assert.equal(text(t.byAria(t.el('bar'), 'Canvas size')), '20×10');
  // [색 바꾸기]: 복사로 떼고(cut false) 새 조각을 골라 오른쪽 칸의 색 조절을 연다
  t.state = scene();
  await t.emit({ event: 'change', rev: null });
  t.setPixels();
  t.tool('lasso');
  t.pointer('down', 2, 2);
  for (const [x, y] of [[15, 2], [15, 15], [2, 15], [2.5, 2.5]]) t.pointer('move', x, y);
  t.pointer('up', 2.5, 2.5);
  await t.settle();
  const poly = t.picks().at(-1).payload.where.polygon;
  assert.ok(poly.length >= 4 && poly.length <= 400);
  assert.equal(t.el('side').hidden, true);
  await t.press(t.el('talkBar'), 'Adjust colors');
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.lift', as: '$새조각', input: { where: { polygon: poly }, from: 'pc1', cut: false } }]);
  assert.equal(t.el('side').hidden, false, '오른쪽 칸을 연다');
  assert.ok(t.byAria(t.el('side'), 'Hue'), '고른 조각의 색 조절이 보인다');
  // 투명한 곳만 골랐으면 떼기와 지우기를 끄고 까닭을 적는다
  const h = await setup();
  h.setPixels(halfPixels(40, 40, { x: 0, y: 0, w: 10, h: 10 }), { im1: halfPixels(40, 40, { x: 0, y: 0, w: 10, h: 10 }) });
  h.tool('rect');
  await h.dragTo([1, 1], [5, 5]);
  for (const b of ['Lift', 'Erase', 'Adjust colors']) {
    const x = h.buttons(h.el('talkBar'), b)[0];
    assert.ok(x.attrs.has('disabled'), b);
    assert.equal(x.attrs.get('title'), 'No visible piece in the selected area');
  }
  assert.ok(!h.buttons(h.el('talkBar'), 'Crop')[0].attrs.has('disabled'));
  // 거절: 논리의 summary 를 그대로 보인다
  h.reject('Cannot lift from this piece any more');
  await h.press(h.el('talkBar'), 'Crop');
  assert.equal(h.el('toast').textContent, 'Cannot lift from this piece any more');
  assert.ok(h.el('toast').cls.has('bad'));
});

test('오른쪽 칸: 조각 목록은 위에서 아래로이고 숨기기, 위로, 아래로, 지우기를 보낸다. 조각의 값은 숫자 칸을 바꾸면 보내고 조절 막대는 놓을 때 보낸다', async () => {
  const st = scene();
  st.pieces.push(piece('pc2', { name: '눈', holes: [{ kind: 'rect', x: 0, y: 0, w: 2, h: 2, m: null }] }), piece('pc3', { name: '' }));
  st.regions.push({ id: 'rg4', name: '왼쪽 눈', note: '', auto: false, shape: { kind: 'rect', x: 2, y: 3, w: 4, h: 5 }, box: { x: 2, y: 3, w: 4, h: 5 } });
  const t = await setup({ state: st });
  t.setPixels();
  assert.equal(t.el('side').hidden, true, '숨긴 채 시작한다');
  t.byAria(t.el('bar'), 'Pieces and info').fire('click', {});
  assert.equal(t.el('side').hidden, false);
  const rows = () => findAll(t.el('side'), (e) => e.attrs.has('data-row')).map((r) => r.attrs.get('data-row'));
  assert.deepEqual(rows(), ['pc3', 'pc2', 'pc1'], '위에 그려진 것이 위에 온다');
  assert.match(text(t.el('side')), /Piece list \(3\)No namepc3눈pc2바탕pc1/);
  const mini = (aria: string) => t.byAria(t.el('side'), aria);
  assert.ok(mini('Move pc3 up').attrs.has('disabled'), '맨 위는 더 올리지 못한다');
  assert.ok(mini('Move 바탕 down').attrs.has('disabled'));
  for (const [aria, step] of [
    ['Hide pc3', { op: 'piece.set', input: { piece: 'pc3', hidden: true } }],
    ['Move 눈 up', { op: 'piece.order', input: { piece: 'pc2', above: 'pc3' } }],
    ['Move 눈 down', { op: 'piece.order', input: { piece: 'pc2', below: 'pc1' } }],
    ['Delete pc3', { op: 'piece.remove', input: { piece: 'pc3' } }],
  ] as const) {
    mini(aria).fire('click', {});
    await t.settle();
    assert.deepEqual(t.ops().at(-1).steps, [step], aria);
  }
  // 목록에서 누르면 고르고 Shift 로 더한다
  findAll(t.el('side'), (e) => e.attrs.get('data-pick') === 'pc2')[0].fire('click', {});
  await t.settle();
  assert.deepEqual(t.get('selection.list'), ['pc2']);
  findAll(t.el('side'), (e) => e.attrs.get('data-pick') === 'pc1')[0].fire('click', { shiftKey: true });
  await t.settle();
  assert.deepEqual(t.get('selection.list'), ['pc2', 'pc1']);
  assert.equal(t.byAria(t.el('side'), 'Hue'), undefined, '값은 하나를 골랐을 때만 고친다');
  findAll(t.el('side'), (e) => e.attrs.get('data-pick') === 'pc2')[0].fire('click', {});
  await t.settle();
  // 이름, 옮김, 크기, 돌림
  t.byAria(t.el('side'), 'Piece name').fire('input', { target: { value: '오른쪽 눈' } });
  await t.press(t.el('side'), 'Rename');
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.set', input: { piece: 'pc2', name: '오른쪽 눈' } }]);
  for (const [aria, value, input] of [['Move x', '12', { move: [12, 0] }], ['Vertical scale', '1.5', { scale: [1, 1.5] }], ['Rotation (degrees, clockwise)', '-30', { rotate: -30 }]] as const) {
    t.byAria(t.el('side'), aria).fire('change', { target: { value } });
    await t.settle();
    assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.place', input: { piece: 'pc2', ...input } }], aria);
  }
  // 조절 막대: 끄는 동안은 그림에서만 미리 보이고 보내지 않는다. 그 사이 온 바뀜은 놓은 뒤 읽는다
  const n = t.ops().length;
  const reads = t.calls('readConcept').length;
  t.byAria(t.el('side'), 'Hue').fire('input', { target: { value: '90' } });
  assert.ok(t.parsed.at(-2)!.includes('<filter id="f-pc2"') && t.parsed.at(-2)!.includes('values="90"'), '미리 보이는 그림에 색조가 든다');
  await t.emit({ event: 'change', rev: null });
  assert.equal(t.calls('readConcept').length, reads, '끄는 동안에는 다시 읽지 않는다');
  assert.equal(t.ops().length, n);
  t.byAria(t.el('side'), 'Hue').fire('change', { target: { value: '90' } });
  await t.settle();
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.adjust', input: { piece: 'pc2', hue: 90 } }]);
  assert.equal(t.get('sliding'), false);
  t.byAria(t.el('side'), 'Tint amount').fire('input', { target: { value: '0.4' } });
  t.byAria(t.el('side'), 'Tint amount').fire('change', { target: { value: '0.4' } });
  await t.settle();
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.adjust', input: { piece: 'pc2', tint: { color: '#ff0000', amount: 0.4 } } }]);
  t.byAria(t.el('side'), 'Tint color').fire('change', { target: { value: '#00AA00' } });
  await t.settle();
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.adjust', input: { piece: 'pc2', tint: { color: '#00aa00', amount: 0.4 } } }]);
  t.byAria(t.el('side'), 'Opacity').fire('change', { target: { value: '1' } });
  await t.settle();
  assert.equal(t.ops().at(-1).steps[0].input.tint !== undefined, true, '값이 그대로면 보내지 않는다');
  await t.press(t.el('side'), 'Restore erased');
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.unerase', input: { piece: 'pc2' } }]);
  // 영역 목록: 이 영역 고르기는 그 영역의 모양을 고른 곳으로 하고 where 는 영역 id 다. 눈(pc2)은 위에서 x 12 로 옮겨 여기에 없다
  await t.press(t.el('side'), 'Select region');
  assert.deepEqual(t.picks().at(-1).payload, { format: 'aic.png/selection-1', kind: 'area', where: 'rg4', region: 'rg4', unsaved: false, how: 'rect', box: [2, 3, 4, 5], pixels: 20, colors: [{ color: '#ff0000', share: 1 }], under: ['pc1'] });
  assert.deepEqual(t.picks().at(-1).records, ['rg4', 'pc1']);
  t.byAria(t.el('side'), 'Delete region 왼쪽 눈').fire('click', {});
  await t.settle();
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'region.remove', input: { region: 'rg4' } }]);
  // 고른 곳에 이름을 붙여 영역으로 남긴다
  t.tool('rect');
  await t.dragTo([1, 1], [9, 9]);
  t.byAria(t.el('side'), 'Region name').fire('input', { target: { value: '수달 코' } });
  await t.press(t.el('side'), 'Name region');
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'region.add', input: { where: { rect: [1, 1, 8, 8] }, name: '수달 코' } }]);
  assert.match(text(t.el('side')), /Image files \(1\)half\.pngim1, 40×40, 1KB, \d+ pieces?/);
});

test('고른 모양 PNG 가 한도(limits.maskChars)를 넘으면 떼기도 보내기도 하지 않고 까닭을 알린다. 영역 보기를 켜면 영역의 테두리와 이름이 보인다', async () => {
  const st = scene();
  st.limits = { ...LIMITS, maskChars: 50 };
  st.regions.push({ id: 'rg4', name: '왼쪽 눈', note: '', auto: false, shape: { kind: 'ellipse', cx: 10, cy: 10, rx: 4, ry: 3 }, box: { x: 6, y: 7, w: 8, h: 6 } });
  const t = await setup({ state: st });
  t.setPixels();
  t.tool('wand');
  await t.clickAt(10.5, 20.5);
  await t.press(t.el('talkBar'), 'Lift');
  assert.equal(t.ops().length, 0);
  assert.match(t.el('toast').textContent, /^The selected shape is too large \(PNG \d+ characters, limit 50 characters\)\. Select a smaller area, or use Rectangle or Freehand$/);
  assert.ok(t.el('toast').cls.has('bad'));
  await t.press(t.el('talkBar'), 'Send to AI');
  assert.equal(t.ops().length, 0, '자동 영역도 남기지 않는다');
  assert.equal(t.shares().length, 0);
  // 영역 보기: 꺼진 채 시작하고, 켜면 영역의 모양과 이름을 겹쳐 보기에 그린다
  const regionMarks = () => findAll(t.el('overlay'), (e) => /\bregion\b|ov-region/.test(e.attrs.get('class') ?? ''));
  assert.equal(regionMarks().length, 0);
  t.byAria(t.el('bar'), 'Show regions').fire('change', { target: { checked: true } });
  assert.deepEqual(regionMarks().map((e) => [e.tag, e.attrs.get('class'), text(e)]), [['ellipse', 'ov-region', ''], ['text', 'ov-name region', '왼쪽 눈']]);
});

test('알림: 사람이 한 조작이 성공하면 요약의 첫 문장만 80자까지 보이고, 거절된 까닭은 줄이지 않고 다 보인다', async () => {
  const long = '그림판 시작(cv1): 그림 파일 "otter.png", 1254×1254, 1128986 바이트. 그림 파일 im1 과 그림 전체를 보이는 첫 조각 pc2 을 만들었다. 이유: 사람이 화면에서 그림 파일 otter.png(1254×1254)을 넣었다';
  const t = await setup({ host: { applyOperation: async () => ({ ok: true, revision: 'h1', ids: {}, created: [], summary: long }) } });
  const short = (s: string) => t.get(`shortSummary(${JSON.stringify(s)})`);
  assert.equal(short(long), '그림판 시작(cv1): 그림 파일 "otter.png", 1254×1254, 1128986 바이트.');
  assert.equal(short('조각 pc2 배치: 옮김 (17.5, 1). 조각 pc3 배치: 옮김 (7, 1)'), '조각 pc2 배치: 옮김 (17.5, 1).', '소수점에서는 끊지 않는다');
  assert.equal(short('Piece pc2 placed: move (17.5, 1). Piece pc3 placed: move (7, 1)'), 'Piece pc2 placed: move (17.5, 1).', '영어 요약도 첫 문장에서 끊는다');
  const cut = short(`${'가'.repeat(100)}.`) as string;
  assert.equal(cut.length, 80);
  assert.ok(cut.endsWith('…'));
  assert.equal(short('영역 지움(rg2)'), '영역 지움(rg2)');
  // 실제로 보내면 알림에는 첫 문장만 뜬다
  await t.run(`send([{ op: 'piece.set', input: { piece: 'pc1', name: '바탕' } }])`);
  await t.settle();
  assert.equal(t.el('toast').textContent, '그림판 시작(cv1): 그림 파일 "otter.png", 1254×1254, 1128986 바이트.');
  assert.ok(!t.el('toast').cls.has('bad'));
  // 거절된 까닭은 다 보인다
  const r = await setup();
  r.reject(long);
  await r.run(`send([{ op: 'piece.set', input: { piece: 'pc1', name: '바탕' } }])`);
  await r.settle();
  assert.equal(r.el('toast').textContent, long);
  assert.ok(r.el('toast').cls.has('bad'));
});

test('[그림 올리기]: 다른 그림을 작업의 파일로 올려 piece.add 로 맨 위 조각으로 두고 그 조각을 고른다. 그림 칸에 놓거나 붙여 넣어도 같다', async () => {
  // 작업의 파일이 없는 옛 호스트: 고르는 창이 없으므로 AIC 를 올리라고 알리고 아무것도 보내지 않는다
  const old = await setup();
  old.byAria(old.el('bar'), 'Add picture').fire('click', {});
  await old.settle();
  assert.equal(old.el('toast').textContent, NEED_NEWER);
  assert.equal(old.ops().length, 0);
  assert.equal(old.calls('pickFile').length, 0);

  const added: Json[] = [];
  const t = await setup({ caps: ADD_FILES, host: { addFile: adder(added), readFile: readHalf } });
  t.setPixels();
  (t.env as any).__u = HALF_URL;
  t.run(`acceptDataUrl('star sticker.png', __u, 'add')`);
  await t.settle();
  assert.deepEqual(added.map((p) => [p.name, Buffer.from(p.data)]), [['star sticker.png', HALF_PNG]]);
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.add', as: '$올린조각', input: { image: { file: 'file-1', name: 'star sticker.png', width: 40, height: 40, mime: 'image/png', bytes: HALF_PNG.length }, name: 'star sticker' } }]);
  assert.deepEqual(t.get('selection.list'), [t.state.pieces.at(-1).id]);
  // 놓은 파일: 그림판이 있으면 조각으로 올린다(FileReader 로 읽는 것은 브라우저 점검이 본다)
  (t.env as any).__got = [];
  t.run('takeFile = (f, purpose) => { __got.push([f.name, purpose]); return null; }');
  t.winHandlers.get('drop')![0]({ dataTransfer: { files: [{ name: 'a.png', type: 'image/png' }] }, preventDefault() {} });
  t.winHandlers.get('paste')![0]({ target: null, clipboardData: { files: [{ name: 'b.png', type: 'image/png' }] }, preventDefault() {} });
  t.winHandlers.get('paste')![0]({ target: { tagName: 'INPUT' }, clipboardData: { files: [{ name: 'c.png', type: 'image/png' }] }, preventDefault() {} });
  assert.deepEqual(clone((t.env as any).__got), [['a.png', 'add'], ['b.png', 'add']], '글을 쓰는 칸에서 붙여 넣은 것은 받지 않는다');
});

// ---- 작업의 파일로 고르기(13.4절) ----

test('작업의 파일: 호스트에 files 가 있으면 [파일 고르기] 와 큰 칸이 pickFile 을 부르고, PNG, JPEG, GIF 는 그 파일 id 로 보내며 readFile 의 원본으로 그린다', async () => {
  const picked: Json[] = [];
  const reads: Json[] = [];
  let next: Json = { ok: true, file: workFile() };
  const t = await setup({
    state: null,
    caps: { files: FILES },
    host: {
      pickFile: async (p) => { picked.push(clone(p)); return next; },
      readFile: async (p) => { reads.push(clone(p)); return { ok: true, kind: 'image', mediaType: 'image/jpeg', dataUrl: JPEG_URL }; },
    },
  });
  const start = t.el('startView');
  assert.match(text(start), /PNG, JPEG, GIF and WebP pictures, with the longest side up to 4096 pixels\. WebP goes in as PNG\./);
  findAll(start, (e) => e.attrs.get('id') === 'drop')[0].fire('click', {});
  await t.settle();
  assert.deepEqual(picked, [{ accept: ['image'] }], '호스트의 고르는 창을 쓴다');
  assert.deepEqual(t.ops()[0].steps, [{ op: 'canvas.start', input: { image: { file: 'file-3', name: 'photo.jpg', width: 40, height: 40, mime: 'image/jpeg', bytes: 5000 }, reason: 'The person added the image file photo.jpg (40×40) on the screen' } }]);
  // 파일 그림은 data: 범위로 받지 않고 readFile 의 원본으로 그린다
  assert.deepEqual(reads, [{ file: 'file-3', original: true }]);
  assert.equal(t.calls('readConcept').filter((c) => c.params?.targets).length, 0);
  assert.ok(t.parsed.some((s) => s.includes(`<image id="i-im1" width="40" height="40" href="${JPEG_URL}"/>`)), '받은 주소로 그린다');
  assert.equal(t.el('error').hidden, true);
  assert.equal(findAll(t.el('bar'), (e) => e.tag === 'span' && text(e) === 'Reduced picture')[0].hidden, true, '원본이면 줄인 그림의 알림이 없다');
  // [그림 올리기] 로 GIF 를 조각으로 올린다. 받은 파일은 다시 읽지 않는다
  next = { ok: true, file: workFile({ id: 'file-4', mediaType: 'image/gif', fileName: 'star.gif', width: 8, height: 8, bytes: 70 }) };
  t.byAria(t.el('bar'), 'Add picture').fire('click', {});
  await t.settle();
  assert.deepEqual(t.ops().at(-1).steps, [{ op: 'piece.add', as: '$올린조각', input: { image: { file: 'file-4', name: 'star.gif', width: 8, height: 8, mime: 'image/gif', bytes: 70 }, name: 'star' } }]);
  assert.deepEqual(reads, [{ file: 'file-3', original: true }, { file: 'file-4', original: true }]);
  // 고르기를 그만두면 아무것도 하지 않고, 거절은 그 까닭을 알린다
  const n = t.ops().length;
  next = { ok: false, cancelled: true };
  t.run(`chooseFile('add')`);
  await t.settle();
  assert.equal(t.ops().length, n);
  next = { ok: false, error: 'RESOURCE_LIMIT', summary: 'big.png is over the limit' };
  t.run(`chooseFile('add')`);
  await t.settle();
  assert.equal(t.el('toast').textContent, 'big.png is over the limit');
  // 그림이 아닌 파일과 긴 변이 한도를 넘는 그림은 알리고 보내지 않는다
  next = { ok: true, file: { id: 'file-5', kind: 'text', mediaType: 'text/plain', bytes: 5, fileName: 'a.txt', large: false, reduced: null } };
  t.run(`chooseFile('add')`);
  await t.settle();
  assert.equal(t.el('toast').textContent, 'That is not a picture file. Add a PNG, JPEG, GIF or WebP file');
  next = { ok: true, file: workFile({ id: 'file-6', width: 5000, height: 10 }) };
  t.run(`chooseFile('add')`);
  await t.settle();
  assert.equal(t.el('toast').textContent, 'The picture is too large (5000×10, longest side limit 4096 pixels)');
  assert.equal(t.ops().length, n);
  // 오른쪽 칸의 그림 파일 목록에 작업의 파일 id 와 형식이 있다
  t.byAria(t.el('bar'), 'Pieces and info').fire('click', {});
  await t.settle();
  assert.match(text(t.el('side')), /photo\.jpgim1, work file file-3, JPEG, 40×40, 5KB, 1 piece/);
  // 보기만 하는 화면은 고르지 않는다
  const ro = await setup({ caps: { files: FILES }, ro: true, host: { pickFile: async () => { throw new Error('부르면 안 된다'); } } });
  ro.run(`chooseFile('add')`);
  await ro.settle();
  assert.equal(ro.calls('pickFile').length, 0);
});

test('작업의 파일: 큰 파일이라 원본을 읽지 못하면 readFile 의 줄인 그림으로 그리고 위쪽 줄에 알린다. 읽지 못하면 그 부분을 그리지 못했다고 알린다', async () => {
  const st = scene();
  st.images[0] = { ...st.images[0], name: 'otter.png', mime: 'image/png', file: 'file-3', bytes: 12000000 };
  const reads: Json[] = [];
  const t = await setup({
    state: st,
    caps: { files: FILES },
    host: { readFile: async (p) => { reads.push(clone(p)); return p.original ? { ok: false, error: 'RESOURCE_LIMIT', summary: 'otter.png is a large file' } : { ok: true, kind: 'image', dataUrl: `data:image/png;base64,${HALF_B64}`, reduced: 'image' }; } },
  });
  assert.deepEqual(reads, [{ file: 'file-3', original: true }, { file: 'file-3' }]);
  assert.ok(t.parsed.some((s) => s.includes(`href="data:image/png;base64,${HALF_B64}"`)), '줄인 그림으로 그린다');
  assert.equal(t.calls('readConcept').filter((c) => c.params?.targets).length, 0);
  const note = findAll(t.el('bar'), (e) => e.tag === 'span' && text(e) === 'Reduced picture')[0];
  assert.equal(note.hidden, false);
  assert.match(note.attrs.get('title')!, /^Large picture files are shown from a reduced picture \(longest side 1024 pixels\), so similar colors and clicking pieces are less precise on them: otter\.png$/);
  t.byAria(t.el('bar'), 'Pieces and info').fire('click', {});
  await t.settle();
  assert.match(text(t.el('side')), /otter\.pngim1, work file file-3, PNG, 40×40, 11\.4MB, 1 piece, shown reduced/);
  // 원본이 코어가 그리지 못하는 형식이어도 줄인 그림을 쓴다
  const webp = await setup({ state: st, caps: { files: FILES }, host: { readFile: async (p) => (p.original ? { ok: true, kind: 'image', dataUrl: WEBP_URL } : { ok: true, kind: 'image', dataUrl: `data:image/png;base64,${HALF_B64}` }) } });
  assert.ok(webp.parsed.some((s) => s.includes(`href="data:image/png;base64,${HALF_B64}"`)));
  assert.ok(!webp.parsed.some((s) => s.includes('data:image/webp')));
  // 읽지 못하면 그 부분만 그리지 못했다고 알리고, 그래도 그렸다고 알린다
  const bad = await setup({ state: st, caps: { files: FILES }, host: { readFile: async () => ({ ok: false, error: 'TARGET_NOT_FOUND', summary: 'file-3 is not in this work' }) } });
  assert.match(bad.el('error').textContent, /^Could not load im1 \(image files or selection shapes\), so those parts are not drawn\. file-3 is not in this work$/);
  assert.equal(bad.log.filter((x) => x.event === 'rendered').length, 1);
  // 작업의 파일이 없는 옛 호스트는 readFile 에 답하지 않으므로 부르지 않고, 그 그림만 그리지 못했다고 알리며 그렸다고 알린다
  const old = await setup({ state: st, host: { readFile: async () => { throw new Error('부르면 안 된다'); } } });
  assert.equal(old.calls('readFile').length, 0);
  assert.match(old.el('error').textContent, /^Could not load im1 \(image files or selection shapes\), so those parts are not drawn\. This host cannot read work files$/);
  assert.equal(old.log.filter((x) => x.event === 'rendered').length, 1);
});

test('WebP 와 그 밖의 그림: addFile 이 있으면 화면이 PNG 로 바꿔 올리고, JPEG 을 놓으면 그 바이트 그대로 올린다. addFile 이 없으면 넣지 않고 AIC 를 올리라고 알린다', async () => {
  // 작업의 파일이 없는 옛 호스트: WebP 도, 놓은 JPEG 도, 붙여 넣은 PNG 도 읽거나 바꾸지 않고 AIC 를 올리라고 알린다(base64 로 넣지 않는다)
  const old = await setup({ state: null });
  (old.env as any).__seen = [];
  old.run(`toPng = async (u) => { __seen.push(u); return 'data:image/png;base64,${HALF_B64}'; }`);
  old.run(`readFileUrl = async (f) => { __seen.push(f.name); return ${JSON.stringify(JPEG_URL)}; }`);
  const oldToast = async (fn: () => unknown) => { old.el('toast').textContent = ''; fn(); await old.settle(); return old.el('toast').textContent; };
  (old.env as any).__u = WEBP_URL;
  assert.equal(await oldToast(() => old.run(`acceptDataUrl('cat.webp', __u, 'start')`)), NEED_NEWER);
  assert.equal(await oldToast(() => old.winHandlers.get('drop')![0]({ dataTransfer: { files: [{ name: 'photo.jpg', type: 'image/jpeg', size: 300 }] }, preventDefault() {} })), NEED_NEWER);
  assert.equal(await oldToast(() => old.winHandlers.get('paste')![0]({ target: null, clipboardData: { files: [{ name: 'shot.png', type: 'image/png', size: 100 }] }, preventDefault() {} })), NEED_NEWER);
  assert.deepEqual(clone((old.env as any).__seen), [], '읽지도 바꾸지도 않는다');
  assert.equal(old.ops().length, 0);
  assert.equal(old.calls('addFile').length, 0);

  // 작업의 파일은 있고 addFile 이 없는 호스트(AIC 0.3.11 앞): pickFile 로 고른 PNG, JPEG, GIF 는 그 파일 id 로 넣는다. 고른 WebP 는 PNG 로 바꿔
  // 올릴 곳이 없으므로 원본을 읽은 뒤 AIC 를 올리라고 알리고, 바꾸지도 보내지도 않는다. 놓은 파일도 올리지 않는다
  let pickNext: Json = workFile({ id: 'file-7', mediaType: 'image/webp', fileName: 'cat.webp' });
  const mid = await setup({
    caps: { files: FILES },
    host: {
      pickFile: async () => ({ ok: true, file: pickNext }),
      readFile: async (p) => (p.file === 'file-7' ? { ok: true, kind: 'image', dataUrl: WEBP_URL } : readHalf()),
    },
  });
  (mid.env as any).__seen = [];
  mid.run(`toPng = async (u) => { __seen.push(u); return 'data:image/png;base64,${HALF_B64}'; }`);
  mid.byAria(mid.el('bar'), 'Add picture').fire('click', {});
  await mid.settle();
  assert.deepEqual(mid.calls('readFile').map((c) => c.params), [{ file: 'file-7', original: true }]);
  assert.deepEqual(clone((mid.env as any).__seen), []);
  assert.equal(mid.ops().length, 0);
  assert.equal(mid.el('toast').textContent, NEED_NEWER);
  pickNext = workFile({ id: 'file-8', mediaType: 'image/png', fileName: 'b.png', bytes: 120 });
  mid.byAria(mid.el('bar'), 'Add picture').fire('click', {});
  await mid.settle();
  assert.deepEqual(mid.ops().at(-1).steps, [{ op: 'piece.add', as: '$올린조각', input: { image: { file: 'file-8', name: 'b.png', width: 40, height: 40, mime: 'image/png', bytes: 120 }, name: 'b' } }]);
  mid.el('toast').textContent = '';
  mid.run(`readFileUrl = async () => 'data:image/png;base64,${HALF_B64}'`);
  mid.winHandlers.get('drop')![0]({ dataTransfer: { files: [{ name: 'a.png', type: 'image/png', size: 100 }] }, preventDefault() {} });
  await mid.settle();
  assert.equal(mid.el('toast').textContent, NEED_NEWER);
  assert.equal(mid.ops().length, 1);
  assert.equal(mid.calls('addFile').length, 0);

  // addFile 이 있는 호스트: 놓은 WebP 를 PNG 로 바꿔 올리고, 그 파일 id 로 넣는다
  const added: Json[] = [];
  const up = await setup({
    caps: { files: { ...FILES, addFile: true } },
    host: {
      addFile: async (p) => { added.push(p); return { ok: true, file: workFile({ id: `file-${8 + added.length}`, mediaType: p.name.endsWith('.png') ? 'image/png' : 'image/jpeg', fileName: p.name, bytes: 114 }) }; },
      readFile: async (p) => (p.file === 'file-20' ? { ok: true, kind: 'image', dataUrl: WEBP_URL } : readHalf()),
      pickFile: async () => ({ ok: true, file: workFile({ id: 'file-20', mediaType: 'image/webp', fileName: 'dog.webp' }) }),
    },
  });
  up.run(`toPng = async () => 'data:image/png;base64,${HALF_B64}'`);
  up.run(`readFileUrl = async () => ${JSON.stringify(WEBP_URL)}`);
  up.winHandlers.get('drop')![0]({ dataTransfer: { files: [{ name: 'cat.webp', type: 'image/webp', size: 100 }] }, preventDefault() {} });
  await up.settle();
  assert.equal(added.length, 1);
  assert.equal(added[0].name, 'cat.png');
  assert.deepEqual(Buffer.from(added[0].data), HALF_PNG, '바꾼 PNG 의 바이트를 올린다');
  assert.deepEqual(up.ops().at(-1).steps, [{ op: 'piece.add', as: '$올린조각', input: { image: { file: 'file-9', name: 'cat.png', width: 40, height: 40, mime: 'image/png', bytes: 114 }, name: 'cat' } }]);
  assert.equal(up.el('toast').textContent, 'Converted cat.png to PNG and added it');
  // 놓은 JPEG 과 붙여 넣은 GIF 는 바꾸지 않고 그 파일 그대로 올린다
  const jpeg = { name: 'photo.jpg', type: 'image/jpeg', size: 300 };
  up.winHandlers.get('drop')![0]({ dataTransfer: { files: [jpeg] }, preventDefault() {} });
  await up.settle();
  assert.equal(added[1].data, jpeg);
  assert.equal(added[1].name, 'photo.jpg');
  assert.deepEqual(up.ops().at(-1).steps[0].input.image, { file: 'file-10', name: 'photo.jpg', width: 40, height: 40, mime: 'image/jpeg', bytes: 114 });
  // 그림이 아닌 파일은 올리지 않는다
  up.winHandlers.get('drop')![0]({ dataTransfer: { files: [{ name: 'notes.txt', type: 'text/plain', size: 5 }] }, preventDefault() {} });
  await up.settle();
  assert.equal(added.length, 2);
  assert.equal(up.el('toast').textContent, 'That is not a picture file. Add a PNG, JPEG, GIF or WebP file');
  // [그림 올리기] 로 고른 WebP 는 원본을 읽어 PNG 로 바꾸고, 바꾼 PNG 를 올려 그 파일 id 로 넣는다
  up.byAria(up.el('bar'), 'Add picture').fire('click', {});
  await up.settle();
  assert.deepEqual(up.calls('readFile').filter((c) => c.params.file === 'file-20').map((c) => c.params), [{ file: 'file-20', original: true }]);
  assert.equal(added.length, 3);
  assert.equal(added[2].name, 'dog.png');
  assert.deepEqual(Buffer.from(added[2].data), HALF_PNG);
  assert.deepEqual(up.ops().at(-1).steps[0].input.image, { file: 'file-11', name: 'dog.png', width: 40, height: 40, mime: 'image/png', bytes: 114 });
  assert.equal(up.el('toast').textContent, 'Converted dog.png to PNG and added it');
  // 열지 못한 그림은 알리고 올리지도 보내지도 않는다
  const sent = up.ops().length;
  up.run(`toPng = async () => { throw new Error('Could not open this picture file. Add a PNG, JPEG, GIF or WebP file'); }`);
  (up.env as any).__u = WEBP_URL;
  up.run(`acceptDataUrl('broken.webp', __u, 'add')`);
  await up.settle();
  assert.equal(added.length, 3);
  assert.equal(up.ops().length, sent);
  assert.equal(up.el('toast').textContent, 'Could not open this picture file. Add a PNG, JPEG, GIF or WebP file');
  // 올리기를 사람이 그만두면(큰 파일을 묻는 창) 아무것도 보내지 않는다
  const before = up.ops().length;
  up.run(`call = (m, p) => (m === 'addFile' ? Promise.resolve({ ok: false, cancelled: true }) : Promise.reject(new Error(m)))`);
  up.winHandlers.get('drop')![0]({ dataTransfer: { files: [jpeg] }, preventDefault() {} });
  await up.settle();
  assert.equal(up.ops().length, before);
});

// ---- 옛 base64 그림 파일을 작업의 파일로(15절) ----

const DOT_PNG = encodePng(2, 2, new Uint8Array(16).fill(255));
const DOT_B64 = DOT_PNG.toString('base64');
/** 옛 작업: 조각이 쓰는 base64 그림 파일 im1 과 아무 조각도 쓰지 않는 base64 그림 파일 im2. 논리는 둘에 old 를 붙인다. */
function oldScene(): Json {
  const s = scene();
  s.images[0].old = true;
  s.images.push({ id: 'im2', name: 'dot.png', width: 2, height: 2, bytes: DOT_PNG.length, old: true });
  return s;
}
const toFilesBtn = (t: { el: (id: string) => FakeEl }, label = 'Store as files') => findAll(t.el('bar'), (e) => e.tag === 'button' && text(e) === label)[0];

test('[파일로 바꾸기]: 옛 base64 그림 파일(old)이 있고 고칠 수 있으며 addFile 이 있을 때만 보인다', async () => {
  const none = await setup({ caps: ADD_FILES });
  assert.equal(toFilesBtn(none).hidden, true, '옛 그림이 없으면 숨긴다');
  const ro = await setup({ state: oldScene(), caps: ADD_FILES, ro: true });
  assert.equal(toFilesBtn(ro).hidden, true, '보기만 하는 화면이면 숨긴다');
  const noAdd = await setup({ state: oldScene(), caps: { files: FILES } });
  assert.equal(toFilesBtn(noAdd).hidden, true, 'addFile 이 없으면 숨긴다');
  const noFiles = await setup({ state: oldScene() });
  assert.equal(toFilesBtn(noFiles).hidden, true, '작업의 파일이 없으면 숨긴다');
  const done = scene();
  done.images[0] = { ...done.images[0], old: true, file: 'file-1', mime: 'image/png' };
  const already = await setup({ state: done, caps: ADD_FILES, host: { readFile: readHalf } });
  assert.equal(toFilesBtn(already).hidden, true, '이미 작업의 파일이면 숨긴다');
  const t = await setup({ state: oldScene(), caps: ADD_FILES, host: { readFile: readHalf } });
  const b = toFilesBtn(t);
  assert.equal(b.hidden, false);
  assert.equal(b.attrs.get('title'), 'This work keeps pictures as text (base64), the old way. Store them as work files to make the work smaller. The picture does not change');
  // 바꾸는 조작을 받아 old 가 없어지면 숨긴다
  t.state.images.forEach((im: Json, i: number) => { delete im.old; im.file = `file-${i + 1}`; });
  await t.emit({ event: 'change', rev: 'h2' });
  assert.equal(toFilesBtn(t).hidden, true);
  // 한국어 화면
  const ko = await setup({ state: oldScene(), caps: { ...ADD_FILES, language: 'ko' } });
  const kb = toFilesBtn(ko, '파일로 바꾸기');
  assert.ok(kb, '파일로 바꾸기 버튼');
  assert.equal(kb.hidden, false);
  assert.equal(kb.attrs.get('title'), '이 작업은 그림을 옛 방식인 글(base64)로 담고 있습니다. 작업의 파일로 바꾸면 작업이 작아집니다. 그림은 바뀌지 않습니다');
  const koOld = await setup({ state: null, caps: { language: 'ko' } });
  koOld.run(`chooseFile('start')`);
  await koOld.settle();
  assert.equal(koOld.el('toast').textContent, '그림을 넣으려면 AIC 0.3.11 이상이 필요합니다. AIC 를 올린 뒤 다시 해 주세요');
});

test('[파일로 바꾸기]: 옛 그림마다 data: 범위로 받은 base64 의 바이트를 addFile 로 올리고, 받은 id 로 image.toFile 을 한 조작에 담아 보낸다. 하나라도 못 올리면 보내지 않는다', async () => {
  const added: Json[] = [];
  const t = await setup({ state: oldScene(), caps: ADD_FILES, host: { addFile: adder(added), readFile: readHalf } });
  t.datas.im2 = DOT_B64;
  const reads = t.calls('readConcept').length;
  await t.press(t.el('bar'), 'Store as files');
  // im1 은 그릴 때 받아 두었고, 조각이 쓰지 않는 im2 는 이때 data: 범위로 받는다
  assert.deepEqual(t.calls('readConcept').slice(reads).filter((c) => c.params?.targets).map((c) => c.params.targets), [['data:im2']]);
  assert.deepEqual(added.map((p) => [p.name, Buffer.from(p.data)]), [['half.png', HALF_PNG], ['dot.png', DOT_PNG]], 'base64 를 푼 바이트를 그대로 올린다');
  assert.equal(t.ops().length, 1, '조작은 한 번이다');
  assert.deepEqual(t.ops()[0].steps, [{ op: 'image.toFile', input: { image: 'im1', file: 'file-1' } }, { op: 'image.toFile', input: { image: 'im2', file: 'file-2' } }]);
  const order = t.log.filter((x) => x.type === 'call' && (x.method === 'addFile' || x.method === 'applyOperation')).map((x) => x.method);
  assert.deepEqual(order, ['addFile', 'addFile', 'applyOperation'], '다 올린 뒤에 보낸다');
  assert.equal(toFilesBtn(t).hidden, true, '바꾼 뒤에는 숨긴다');
  assert.deepEqual(t.state.images.map((im: Json) => [im.id, im.file, im.old]), [['im1', 'file-1', undefined], ['im2', 'file-2', undefined]]);

  // 올리기를 사람이 그만두면 아무것도 보내지 않고 알리지도 않는다. 거절되면 그 까닭을 알린다
  let answer: Json = { ok: false, cancelled: true };
  const c = await setup({ state: oldScene(), caps: ADD_FILES, host: { addFile: async (p) => (p.name === 'dot.png' ? answer : { ok: true, file: workFile({ id: 'file-1', mediaType: 'image/png', fileName: p.name }) }) } });
  c.datas.im2 = DOT_B64;
  c.el('toast').textContent = '';
  await c.press(c.el('bar'), 'Store as files');
  assert.equal(c.calls('addFile').length, 2);
  assert.equal(c.ops().length, 0, '하나라도 그만두면 보내지 않는다');
  assert.equal(c.el('toast').textContent, '');
  assert.equal(toFilesBtn(c).hidden, false, '그대로 남는다');
  answer = { ok: false, error: 'RESOURCE_LIMIT', summary: 'dot.png is over the limit' };
  await c.press(c.el('bar'), 'Store as files');
  assert.equal(c.ops().length, 0);
  assert.equal(c.el('toast').textContent, 'dot.png is over the limit');

  // 옛 그림을 받지 못하면 알리고 보내지 않는다
  const miss = await setup({ state: oldScene(), caps: ADD_FILES, host: { addFile: adder([]) } });
  await miss.press(miss.el('bar'), 'Store as files');
  assert.equal(miss.ops().length, 0);
  assert.equal(miss.el('toast').textContent, 'Could not read the picture');
});

// ---- 조각 지우기와 처음부터 다시 ----

test('조각 지우기: Delete 와 Backspace, 위쪽 줄의 버튼, 오른쪽 칸의 버튼이 고른 조각마다 piece.remove 를 한 요청으로 보낸다. 글을 쓰는 칸과 보기만 하는 화면에서는 하지 않는다', async () => {
  const st = scene();
  st.pieces.push(piece('pc2', { name: '별' }), piece('pc3'));
  const t = await setup({ state: st });
  const bar = t.el('bar');
  const del = t.byAria(bar, 'Delete selected pieces (Delete)');
  assert.equal(del.hidden, true, '고른 조각이 없으면 위쪽 줄의 버튼을 숨긴다');
  assert.equal(del.attrs.get('title'), 'Delete selected pieces (Delete)');
  const key = (k: string, target: unknown = null) => { for (const fn of t.winHandlers.get('keydown')!) fn({ key: k, code: k, target, preventDefault() {} }); };
  key('Delete');
  await t.settle();
  assert.equal(t.ops().length, 0, '고른 것이 없으면 하지 않는다');
  t.run(`selectPieces(['pc1', 'pc3'])`);
  await t.settle();
  assert.equal(del.hidden, false, '조각을 고르면 보인다');
  key('Delete', { tagName: 'INPUT' });
  key('Backspace', { tagName: 'TEXTAREA' });
  key('Delete', { tagName: 'SELECT' });
  await t.settle();
  assert.equal(t.ops().length, 0, '글을 쓰는 칸에서는 지우지 않는다');
  key('Delete');
  await t.settle();
  assert.deepEqual(t.ops()[0].steps, [{ op: 'piece.remove', input: { piece: 'pc1' } }, { op: 'piece.remove', input: { piece: 'pc3' } }], '한 요청이다');
  assert.equal(t.el('toast').textContent, 'Deleted 2 pieces');
  assert.equal(t.get('selection'), null);
  assert.equal(del.hidden, true);
  // 위쪽 줄의 버튼도 같다
  t.run(`selectPieces(['pc2'])`);
  await t.settle();
  await t.press(bar, 'Delete selected pieces (Delete)');
  assert.deepEqual(t.ops()[1].steps, [{ op: 'piece.remove', input: { piece: 'pc2' } }]);
  assert.equal(t.el('toast').textContent, 'Deleted 별 (pc2)');
  // 곳을 고른 동안에는 Delete 가 조각을 지우지 않는다
  t.state = scene();
  await t.emit({ event: 'change' });
  t.setPixels();
  t.tool('rect');
  await t.dragTo([2, 2], [10, 10]);
  assert.equal(del.hidden, true);
  key('Delete');
  await t.settle();
  assert.equal(t.ops().length, 2);
  // 오른쪽 칸의 버튼과 Backspace
  t.byAria(bar, 'Pieces and info').fire('click', {});
  t.run(`selectPieces(['pc1'])`);
  await t.settle();
  await t.press(t.el('side'), 'Delete this piece (Delete)');
  assert.deepEqual(t.ops()[2].steps, [{ op: 'piece.remove', input: { piece: 'pc1' } }]);
  t.state = scene();
  t.state.pieces.push(piece('pc2'));
  await t.emit({ event: 'change' });
  t.run(`selectPieces(['pc1', 'pc2'])`);
  await t.settle();
  assert.ok(t.byAria(t.el('side'), 'Delete these pieces (Delete)'), '여럿이면 버튼 이름이 다르다');
  key('Backspace', { tagName: 'BUTTON' });
  await t.settle();
  assert.deepEqual(t.ops()[3].steps, [{ op: 'piece.remove', input: { piece: 'pc1' } }, { op: 'piece.remove', input: { piece: 'pc2' } }]);
  // 거절되면 고른 것을 그대로 두고 까닭을 알린다
  t.state = scene();
  await t.emit({ event: 'change' });
  t.run(`selectPieces(['pc1'])`);
  await t.settle();
  t.reject('pc1 is locked');
  key('Delete');
  await t.settle();
  assert.equal(t.el('toast').textContent, 'pc1 is locked');
  assert.deepEqual(t.get('selection.list'), ['pc1']);
  // 보기만 하는 화면(AI 가 커서를 쥔 동안 포함)에서는 버튼이 없고 Delete 도 하지 않는다
  const ro = await setup({ ro: true });
  ro.run(`selectPieces(['pc1'])`);
  await ro.settle();
  assert.equal(ro.byAria(ro.el('bar'), 'Delete selected pieces (Delete)').hidden, true);
  for (const fn of ro.winHandlers.get('keydown')!) fn({ key: 'Delete', code: 'Delete', target: null, preventDefault() {} });
  await ro.settle();
  assert.equal(ro.ops().length, 0);
  ro.byAria(ro.el('bar'), 'Pieces and info').fire('click', {});
  await ro.settle();
  assert.equal(ro.byAria(ro.el('side'), 'Delete this piece (Delete)'), undefined);
});

test('[처음부터 다시]: 위쪽 줄의 버튼은 묻기만 하고, 그 아래의 [네, 처음부터 다시] 를 눌러야 canvas.clear 를 보낸다. 지우면 시작 화면이 다시 보인다', async () => {
  const t = await setup();
  const bar = t.el('bar');
  const panel = t.byAria(bar, 'Start over menu');
  assert.equal(panel.hidden, true);
  await t.press(bar, 'Start over');
  assert.equal(t.ops().length, 0, '첫 누름은 묻기만 한다');
  assert.equal(panel.hidden, false);
  assert.match(text(panel), /^Start overStart over\? This removes the whole pictureYes, start over$/);
  // 다시 누르면 닫히고 보내지 않는다
  t.byAria(bar, 'Start over').fire('click', {});
  assert.equal(panel.hidden, true);
  assert.equal(t.ops().length, 0);
  await t.press(bar, 'Start over');
  await t.press(panel, 'Yes, start over');
  assert.deepEqual(t.ops().map((o) => o.steps), [[{ op: 'canvas.clear', input: { reason: 'The person chose to start over on the screen' } }]]);
  assert.equal(panel.hidden, true);
  assert.equal(t.el('startView').hidden, false, '그림이 없을 때의 큰 칸이 다시 보인다');
  assert.equal(t.el('main').hidden, true);
  assert.ok(findAll(t.el('startView'), (e) => e.attrs.get('id') === 'drop').length);
  // 보기만 하는 화면에는 없다
  const ro = await setup({ ro: true });
  assert.equal((ro.byAria(ro.el('bar'), 'Start over') as any).parentEl.hidden, true);
});

test('간단한 화면: 위쪽 줄은 아이콘 한 줄이고 모든 아이콘에 aria-label 과 title 이 있으며, 오른쪽 칸과 도구 설명은 숨긴 채 시작한다', async () => {
  const t = await setup();
  const bar = t.el('bar');
  const tools = ['Select piece', 'Rectangle', 'Ellipse', 'Freehand', 'Similar colors', 'Move view'].map((n) => t.byAria(bar, n));
  assert.deepEqual(tools.map((b) => [b.tag, text(b), b.className, findAll(b, (e) => e.tag === 'svg').length]), tools.map(() => ['button', '', 'btn icon', 1]));
  assert.deepEqual(tools.map((b) => b.attrs.get('aria-pressed')), ['true', 'false', 'false', 'false', 'false', 'false']);
  tools[4].fire('click', {});
  assert.equal(t.get('tool'), 'wand');
  assert.equal(t.el('stage').attrs.get('data-tool'), 'wand');
  assert.match(tools[4].attrs.get('title')!, /^Similar colors: Selects colors similar to the spot you click\./);
  // 버튼은 모두 이름이 있고, 아이콘 버튼은 마우스를 올렸을 때의 글도 있다
  const all = findAll(t.el('bar'), (e) => e.tag === 'button');
  for (const b of all) {
    const name = b.attrs.get('aria-label') ?? text(b);
    assert.ok(name, '이름 없는 버튼이 없다');
    if (b.className.includes('icon')) assert.ok(b.attrs.get('title') && b.attrs.get('aria-label'), `${name} 의 title 과 aria-label`);
  }
  assert.deepEqual(findAll(bar, (e) => e.tag === 'button' && e.className === 'btn icon').map((b) => b.attrs.get('aria-label')),
    ['Select piece', 'Rectangle', 'Ellipse', 'Freehand', 'Similar colors', 'Move view', 'Mark pen', 'Zoom out', 'Zoom in', 'Fit to screen', 'Delete selected pieces (Delete)', 'Select', 'Add picture', 'Start over', 'Save', 'Tool help', 'Pieces and info']);
  // 한눈에 보여야 하는 것: 그림판 크기와 확대 비율
  assert.equal(text(t.byAria(bar, 'Canvas size')), '40×40');
  assert.match(text(bar), /\d+%/);
  // 메뉴는 닫힌 채 시작하고 한 번에 하나만 열린다
  const panel = (name: string) => t.byAria(bar, `${name} menu`);
  assert.deepEqual([panel('Select').hidden, panel('Save').hidden], [true, true]);
  t.byAria(bar, 'Select').fire('click', {});
  assert.deepEqual([panel('Select').hidden, panel('Save').hidden], [false, true]);
  t.byAria(bar, 'Save').fire('click', {});
  assert.deepEqual([panel('Select').hidden, panel('Save').hidden], [true, false]);
  assert.match(text(panel('Select')), /InvertDeselectGrowShrinkpixelsSimilar colors toleranceConnected only \(off: whole picture\)Show regions/);
  // 도구 설명
  assert.equal(t.el('stageNote').hidden, true);
  t.byAria(bar, 'Tool help').fire('click', {});
  assert.match(text(t.el('stageNote')), /^Similar colors: Selects colors similar to the spot you click\..*Even if you only select, the AI reads your selection when you talk to it in the AI chat/);
  assert.equal(t.el('side').hidden, true);
  assert.equal(t.el('talkBar').hidden, true, '고르기 전에는 뜨는 칸이 없다');
});

/** 화면에 보이는 글(요소 안의 글, aria-label, title, placeholder) 가운데 영어 낱말이 둘 이어진 것. 한국어 화면에서는 없어야 한다. */
function englishLeft(root: FakeEl): string[] {
  const out: string[] = [];
  for (const e of findAll(root, () => true)) {
    const texts = e.children.length ? e.children.filter((c: unknown) => typeof c === 'string') : [e.textContent];
    for (const a of ['aria-label', 'title', 'placeholder']) if (e.attrs.has(a)) texts.push(e.attrs.get(a));
    for (const s of texts) if (/[A-Za-z]{2,} [A-Za-z]{2,}/.test(s)) out.push(s);
  }
  return out;
}

test('화면 언어: capabilities 의 language 가 ko 면 위쪽 줄, 오른쪽 칸, 뜨는 칸, 시작 화면, 화면 파일의 글과 html lang 이 한국어다. 논리가 만든 글은 그대로 보인다', async () => {
  const t = await setup({ caps: { language: 'ko' } });
  const doc = (t.env as any).document;
  assert.equal(t.get('lang'), 'ko');
  assert.equal(doc.documentElement.lang, 'ko');
  assert.equal(doc.title, 'PNG 그림');
  assert.deepEqual(['stage', 'talkBar', 'side'].map((id) => t.el(id).attrs.get('aria-label')), ['그림', '고른 것으로 할 일', '조각과 정보']);
  // 위쪽 줄은 한국어로 다시 만들어졌고 그대로 움직인다
  const bar = t.el('bar');
  assert.deepEqual(findAll(bar, (e) => e.tag === 'button' && e.className === 'btn icon').map((b) => b.attrs.get('aria-label')),
    ['조각 고르기', '사각형', '타원', '둘러 그리기', '비슷한 색', '화면 이동', '표시 펜', '축소', '확대', '화면에 맞춤', '고른 조각 지우기(Delete)', '고르기', '그림 올리기', '처음부터 다시', '저장', '도구 설명', '조각과 정보']);
  assert.equal(t.byAria(bar, '사각형').attrs.get('title'), '사각형: 끌어서 사각형으로 고릅니다. Shift 를 누른 채 끌면 고른 곳에 더하고, Alt 를 누른 채 끌면 뺍니다. 한 번 누르면 그 점의 위치와 색을 고릅니다.');
  assert.equal(t.byAria(bar, '그림판 크기').attrs.get('title'), '그림판 40×40, 조각 1개, 영역 0개, 그림 파일 1개');
  assert.equal(t.byAria(bar, '고르기 메뉴').hidden, true);
  t.byAria(bar, '비슷한 색').fire('click', {});
  assert.equal(t.get('tool'), 'wand');
  assert.match(t.byAria(bar, '비슷한 색').attrs.get('title')!, /지금 허용 범위 32, 이어진 곳만\.$/);
  t.byAria(bar, '도구 설명').fire('click', {});
  assert.match(text(t.el('stageNote')), /^비슷한 색: 누른 곳과 비슷한 색을 고릅니다\..*고르면 그림 칸의 위쪽에 칸이 나옵니다\./);
  assert.deepEqual(findAll(bar, (e) => e.tag === 'option').map(text), ['40×40 (원래 크기)', '80×80 (2배)', '160×160 (4배)', '320×320 (8배)', '긴 변 256', '긴 변 512', '긴 변 1024']);
  // 오른쪽 칸
  t.byAria(bar, '조각과 정보').fire('click', {});
  t.run(`selectPieces(['pc1'])`);
  await t.settle();
  assert.match(text(t.el('side')), /그림그림판40×40시작그림 파일들어 있는 것조각 1개, 영역 0개, 그림 파일 1개/);
  assert.match(text(t.el('side')), /고른 조각의 값/);
  assert.match(text(t.el('side')), /조각 목록 \(1개\)/);
  // 뜨는 칸: 사각형으로 고르고 AI 에게 보낸다
  t.setPixels();
  t.tool('rect');
  await t.dragTo([5, 5], [25, 15]);
  const talkBar = t.el('talkBar');
  assert.match(text(talkBar), /^고른 것: 사각형 20×10, 픽셀 200개 대화창에서 말하면 AI 가 이것을 읽습니다\./);
  assert.deepEqual(findAll(talkBar, (e) => e.tag === 'button').map((b) => b.attrs.get('aria-label') ?? text(b)), ['떼어 내기', '복사해 떼기', '지우기', '자르기', '색 바꾸기', 'AI 에게 보내기', '고른 것 풀기']);
  assert.equal(t.byAria(talkBar, '이 선택에 대해 할 말').attrs.get('placeholder'), '예: 이 부분만 더 밝게(비워 두어도 됩니다)');
  assert.deepEqual([...englishLeft(bar), ...englishLeft(t.el('side')), ...englishLeft(talkBar)], [], '한국어 화면에 영어 문장이 남지 않았다');
  await t.press(talkBar, 'AI 에게 보내기');
  assert.equal(text(t.el('toast')), '선택 sel1 을 말 없이 AI 에게 보냈습니다');
  assert.match(text(talkBar), /^AI 에게 보냈습니다\(선택 sel1\) 사각형 20×10, 픽셀 200개, 말 없음\. AI 가 이 선택을 읽고 일합니다\./);
  // 논리가 만든 글(거절 까닭, 조작의 요약)은 영어 그대로 보인다
  t.reject('The piece is locked');
  await t.press(talkBar, '지우기');
  assert.equal(text(t.el('toast')), 'The piece is locked');
  // 시작 화면
  const s = await setup({ state: null, caps: { language: 'ko' } });
  assert.match(text(s.el('startView')), /^그림 파일을 여기에 놓거나 눌러서 고릅니다\. 붙여 넣기\(Ctrl\+V\)도 됩니다\.그림을 넣으려면 AIC 0\.3\.11 이상이 필요합니다\. AIC 를 올린 뒤 다시 해 주세요파일 고르기샘플로 시작$/);
  assert.deepEqual(englishLeft(s.el('startView')), []);
});

test('화면 언어: language 가 없거나 en 이나 다른 값이면 영어 그대로이고 html lang 도 en 이다', async () => {
  for (const caps of [{}, { language: 'en' }, { language: 'fr' }]) {
    const t = await setup({ caps });
    const doc = (t.env as any).document;
    assert.equal(t.get('lang'), 'en', JSON.stringify(caps));
    assert.equal(doc.documentElement.lang, 'en');
    assert.equal(doc.title, 'PNG Image');
    assert.equal(t.el('stage').attrs.get('aria-label'), 'Picture');
    assert.ok(t.byAria(t.el('bar'), 'Select piece'), '영어 도구 이름');
    assert.equal(t.byAria(t.el('bar'), 'Canvas size').attrs.get('title'), 'Canvas 40×40, 1 piece, 0 regions, 1 image file');
  }
});

test('PNG 저장: 코어가 png 를 밝힐 때만 보이고, 원래 크기를 먼저 고르며 고른 크기를 saveOutput 에 보낸다. SVG 저장 버튼은 없다', async () => {
  const off = await setup({ caps: { output: ['html', 'svg'] } });
  assert.equal(off.byAria(off.el('bar'), 'Save PNG').hidden, true);
  assert.match(text(off.el('bar')), /This core version does not support saving PNG yet/);
  const t = await setup();
  const size = t.byAria(t.el('bar'), 'PNG size');
  assert.deepEqual(size.children.map((o: any) => [o.value, text(o)]), [['scale:1', '40×40 (original size)'], ['scale:2', '80×80 (2x)'], ['scale:4', '160×160 (4x)'], ['scale:8', '320×320 (8x)'], ['size:256', 'Longest side 256'], ['size:512', 'Longest side 512'], ['size:1024', 'Longest side 1024']]);
  assert.equal(size.value, 'scale:1');
  await t.press(t.el('bar'), 'Save PNG');
  assert.deepEqual(t.calls('saveOutput').at(-1)!.params, { base: t.rev(), format: 'png', scale: 1 });
  assert.match(t.el('toast').textContent, /Saved: half-40x40\.png \(40×40\)/);
  size.fire('change', { target: { value: 'size:512' } });
  await t.press(t.el('bar'), 'Save PNG');
  assert.deepEqual(t.calls('saveOutput').at(-1)!.params, { base: t.rev(), format: 'png', size: 512 });
  assert.equal(findAll(t.el('bar'), (e) => e.tag === 'button' && /SVG/.test(`${text(e)} ${e.attrs.get('aria-label') ?? ''} ${e.attrs.get('title') ?? ''}`)).length, 0);
});

test('보기만 하는 화면: 고치는 버튼, 뜨는 칸, 파일 넣기를 숨기고 그림과 확대와 고르기는 된다', async () => {
  const t = await setup({ ro: true });
  t.setPixels();
  assert.equal(findAll(t.el('bar'), (e) => e.tag === 'span' && text(e) === 'View only')[0].hidden, false);
  assert.equal(t.byAria(t.el('bar'), 'Add picture').hidden, true);
  t.tool('rect');
  await t.dragTo([2, 2], [10, 10]);
  assert.equal(t.get('selection.kind'), 'area', '고르기는 된다');
  assert.equal(t.el('talkBar').hidden, true, '뜨는 칸은 없다');
  assert.equal(t.buttons(t.el('talkBar'), 'Lift').length, 0);
  t.byAria(t.el('bar'), 'Pieces and info').fire('click', {});
  t.run(`selectPieces(['pc1'])`);
  await t.settle();
  assert.match(text(t.el('side')), /This screen is view only/);
  assert.equal(t.byAria(t.el('side'), 'Hue'), undefined);
  assert.match(text(t.el('side')), /Piece valuesName바탕Move0, 0/);
  for (const b of ['Hide 바탕', 'Delete 바탕', 'Name region']) assert.equal(t.byAria(t.el('side'), b), undefined, b);
  const z = t.get('view.zoom') as number;
  t.buttons(t.el('bar'), 'Zoom in')[0].fire('click', {});
  assert.ok((t.get('view.zoom') as number) > z, '확대는 된다');
  // 파일을 놓아도 받지 않는다
  (t.env as any).__f = { name: 'x.png', size: 10 };
  await t.run('takeFile(__f, "add")');
  assert.equal(t.el('toast').textContent, 'This screen is view only, so you cannot add pictures');
  t.tool('piece');
  t.run(`selectPieces(['pc1'])`);
  t.pointer('down', 10, 10);
  await t.settle();
  t.pointer('move', 20, 20);
  t.pointer('up', 20, 20);
  await t.settle();
  assert.equal(t.ops().length, 0, '끌어도 옮기지 않는다');
});

test('그리기 전에 거르기: 그리는 태그 밖의 요소, on 속성, #id 나 data:image/png, jpeg, gif 가 아닌 href, 다른 style 과 url() 을 지운다', async () => {
  const t = await setup();
  const root = new FakeEl('svg');
  const bad = new FakeEl('script');
  const obj = new FakeEl('foreignObject');
  const img = new FakeEl('image');
  img.setAttribute('id', 'i-im1');
  img.setAttribute('href', 'data:image/png;base64,AAAA');
  img.setAttribute('onload', 'x');
  const use = new FakeEl('use');
  use.setAttribute('href', 'http://a/b.png');
  const mask = new FakeEl('mask');
  mask.setAttribute('style', 'mask-type:alpha');
  mask.setAttribute('mask-type', 'alpha');
  const g = new FakeEl('g');
  g.setAttribute('style', 'fill:url(http://a)');
  g.setAttribute('mask', 'url(#c-pc1-0)');
  g.setAttribute('filter', 'url(http://a#f)');
  // 파일 그림의 주소: JPEG 와 GIF 는 남기고, WebP, SVG, 글, 코어의 asset: 자리는 지운다(화면은 asset: 을 쓰지 않는다)
  const hrefs = ['data:image/jpeg;base64,/9j/', 'data:image/gif;base64,R0lG', 'data:image/webp;base64,UklG', 'data:image/svg+xml;base64,PHN2', 'data:text/html;base64,PGI+', 'asset:im1', '#m-mk1', 'DATA:image/png;base64,AAAA'];
  const imgs = hrefs.map((h) => { const e = new FakeEl('image'); e.setAttribute('href', h); return e; });
  root.append(bad, obj, img, use, mask, g, ...imgs);
  (t.env as any).__probe = root;
  t.run('sanitizeSvg(__probe)');
  assert.deepEqual(root.children.map((c: FakeEl) => c.tag), ['image', 'use', 'mask', 'g', ...imgs.map(() => 'image')]);
  assert.deepEqual([...img.attrs.keys()], ['id', 'href']);
  assert.deepEqual([...use.attrs.keys()], []);
  assert.deepEqual([...mask.attrs.keys()], ['style', 'mask-type']);
  assert.deepEqual([...g.attrs.keys()], ['mask']);
  assert.deepEqual(imgs.map((e) => e.attrs.get('href') ?? null), ['data:image/jpeg;base64,/9j/', 'data:image/gif;base64,R0lG', null, null, null, null, '#m-mk1', null]);
});

test('그리기 코드의 pdHref: #id, asset:<키>, data:image/png, jpeg, gif 만 그대로 적고 나머지는 빈 글이다', async () => {
  const t = await setup();
  const href = (v: string) => { (t.env as any).__h = v; return t.get('pdHref(__h)'); };
  for (const ok of ['#i-im1', '#aic-missing-file', 'asset:im3', `data:image/png;base64,${HALF_B64}`, 'data:image/jpeg;base64,/9j/', 'data:image/gif;base64,R0lG']) assert.equal(href(ok), ok);
  for (const no of ['', 'data:image/webp;base64,UklG', 'data:image/svg+xml;base64,PHN2', 'asset:im3"/><script', 'data:image/png;base64,AA"onload="x', 'data:image/png;base64,AA<b', 'http://a/b.png', 'asset:', `#${'a'.repeat(300)}`]) assert.equal(href(no), '', no);
});

test('화면 파일: 바깥 파일과 innerHTML 을 쓰지 않고, 화면 문구에 줄표와 가운뎃점과 쓰지 않기로 한 말이 없다', () => {
  assert.doesNotMatch(html, /\.(innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(html, /<script\s+src|<link\s|@import|url\(\s*['"]?(?!data:|#)[a-z]+:/i);
  assert.doesNotMatch(html, /fetch\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|blob:|createObjectURL/);
  assert.doesNotMatch(html, /[—·]/);
  // 그리기 코드(src/draw.js 의 글)는 그 파일의 말을 그대로 둔다
  const own = html.slice(0, html.indexOf('// draw:begin')) + html.slice(html.indexOf('// draw:end'));
  assert.doesNotMatch(own, /단추|좌표|(?<!가장)자리|레이어|마스크/);
  // 사람의 입력(조각 이름, 영역 이름, 말)은 textContent 와 속성으로만 넣는다. 그림의 글은 DOMParser 로 SVG 문서로 읽는다
  assert.match(html, /new DOMParser\(\)\.parseFromString\(`<svg xmlns="\$\{SVG_NS\}">\$\{text\}<\/svg>`, 'image\/svg\+xml'\)/);
  assert.equal((html.match(/parseFromString/g) ?? []).length, 1, 'SVG 로 읽는 곳은 그림을 넣는 한 곳뿐이다');
  // 부르는 호스트의 method 는 plugin-guide 4.4절의 것과 작업의 파일(pickFile, readFile, addFile)뿐이다
  const methods = new Set([...SCRIPT.matchAll(/call\('(\w+)'/g)].map((m) => m[1]));
  // readViewState and saveViewState keep the mark pen's color, width and mode (mpViewStateStorage)
  assert.deepEqual([...methods].sort(), ['addFile', 'applyOperation', 'capabilities', 'pickFile', 'readConcept', 'readFile', 'readViewState', 'saveOutput', 'saveViewState', 'setPick', 'shareSelection']);
});

test('화면 글은 영어다: 주석과 한국어 사전(KO) 밖에 한글이 없다. 조작의 임시 이름(as)만 호스트에게 보내는 이름이라 그대로 둔다', () => {
  // 그리기 코드(src/draw.js 의 글)는 그 파일이 맡으므로 빼고 본다. 한국어 사전은 src/lang.test.ts 가 본다
  const cut = (s: string, a: string, b: string) => { assert.ok(s.includes(a) && s.includes(b), `${a} 와 ${b} 가 있다`); return s.slice(0, s.indexOf(a)) + s.slice(s.indexOf(b)); };
  // the mark pen (packages/mark-pen) keeps its own Korean text (MP_KO), which packages/mark-pen/src/index.test.ts checks
  const own = cut(cut(cut(html, '// draw:begin', '// draw:end'), '// mark-pen:begin', '// mark-pen:end'), '// ---- screen language ----', '// ---- screen language end ----');
  const left: string[] = [];
  let block = false;
  for (const raw of own.split(/\r?\n/)) {
    let code = raw;
    if (block) {
      const end = code.indexOf('*/');
      if (end < 0) continue;
      code = code.slice(end + 2);
      block = false;
    }
    code = code.replace(/\/\*.*?\*\//g, '').replace(/<!--.*?-->/g, '');
    const open = code.indexOf('/*');
    if (open >= 0) { code = code.slice(0, open); block = true; }
    code = code.replace(/(^|\s)\/\/.*$/, '').replace(/'\$(올린조각|새조각|고른곳)'/g, '');
    if (/[\uac00-\ud7a3]/.test(code)) left.push(raw.trim());
  }
  assert.deepEqual(left, []);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>PNG Image<\/title>/);
});

// ---- mark pen (packages/mark-pen) ----

/** The mark pen's layer in the picture panel, and helpers that press on it at canvas positions. */
function penKit(t: Awaited<ReturnType<typeof setup>>) {
  const layer = findAll(t.el('stage'), (e) => e.attrs.get('data-mark-pen') === 'layer')[0];
  assert.ok(layer, 'the pen has its own layer in the picture panel');
  const ev = (x: number, y: number, more: Record<string, unknown> = {}) => {
    const v = t.get('({ x: view.x, y: view.y, z: view.zoom })');
    return { clientX: v.x + x * v.z, clientY: v.y + y * v.z, button: 0, pointerId: 1, preventDefault() {}, stopPropagation() {}, ...more };
  };
  const drag = async (pts: Array<[number, number]>) => {
    layer.fire('pointerdown', ev(...pts[0]));
    for (const p of pts.slice(1)) layer.fire('pointermove', ev(...p));
    layer.fire('pointerup', ev(...pts[pts.length - 1]));
    await t.settle();
  };
  const click = async (x: number, y: number) => {
    layer.fire('pointerdown', ev(x, y));
    layer.fire('pointerup', ev(x, y));
    await t.settle();
  };
  /** A key on the window, as the browser gives it to every keydown listener there. */
  const key = async (k: string) => {
    for (const fn of t.winHandlers.get('keydown') ?? []) fn({ key: k, target: null, preventDefault() {}, stopPropagation() {} });
    await t.settle();
  };
  const button = () => t.byAria(t.el('bar'), 'Mark pen');
  const marks = () => t.get('pen.marks()') as Json[];
  /** Screen points of the colored line of mark n. */
  const line = (n: number) => {
    const g = findAll(layer, (e) => e.attrs.get('data-mark') === String(n))[0];
    return findAll(g, (e) => e.attrs.has('data-mark-line'))[0].attrs.get('points')!.split(' ').map((s) => s.split(',').map(Number));
  };
  return { layer, ev, drag, click, key, button, marks, line };
}

test('mark pen: the text between mark-pen:begin and mark-pen:end is packages/mark-pen/src/mark-pen.js word for word', () => {
  const part = (s: string) => s.slice(s.indexOf('// mark-pen:begin'), s.indexOf('// mark-pen:end'));
  const src = fs.readFileSync(path.resolve(pluginDir, '../mark-pen/src/mark-pen.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(part(src).includes('function createMarkPen'));
  assert.equal(part(html.replace(/\r\n/g, '\n')), part(src));
});

test('mark pen: one pen drag and one line of three points make one mark each, Esc drops only the line being drawn, and no operation is sent', async () => {
  const t = await setup();
  t.setPixels();
  const k = penKit(t);
  assert.deepEqual([k.button().attrs.get('aria-pressed'), (k.button() as any).parentEl.hidden], ['false', false]);
  k.button().fire('click', {});
  assert.deepEqual([t.get('pen.isOn()'), k.button().attrs.get('aria-pressed'), k.layer.attrs.get('data-on')], [true, 'true', 'true']);
  await k.drag([[5, 5], [10, 8], [15, 12], [20, 20]]);
  assert.equal(t.get('pen.count()'), 1);
  await t.press(t.el('bar'), 'Lines');
  await k.click(5, 30);
  await k.click(20, 30);
  await k.click(20, 38);
  assert.equal(t.get('pen.drawing()'), true);
  await k.key('Escape');
  assert.deepEqual([t.get('pen.drawing()'), t.get('pen.count()'), t.get('pen.isOn()')], [false, 1, true], 'Esc dropped the line being drawn only');
  await k.click(5, 30);
  await k.click(20, 30);
  await k.click(20, 38);
  await k.key('Enter');
  const marks = k.marks();
  assert.deepEqual(marks.map((m) => [m.n, m.kind, m.closed, m.color, m.colorName]), [[1, 'pen', false, '#e03131', 'red'], [2, 'polyline', false, '#e03131', 'red']]);
  assert.deepEqual(marks[1].points, [[5, 30], [20, 30], [20, 38]]);
  // while the pen is on, the plugin's selecting and moving stop: presses on the panel, Esc and Delete do nothing to the selection
  t.run(`selectPieces(['pc1'])`);
  await t.settle();
  t.el('stage').fire('keydown', { key: 'Escape', preventDefault() {} });
  t.pointer('down', 30, 30);
  t.pointer('move', 35, 35);
  t.pointer('up', 35, 35);
  await t.settle();
  await k.key('Delete');
  assert.deepEqual([t.get('selection.kind'), t.get('selection.list')], ['pieces', ['pc1']]);
  // Esc with nothing being drawn turns the pen off. The marks stay, and the plugin's selecting works again
  await k.key('Escape');
  assert.deepEqual([t.get('pen.isOn()'), t.get('pen.count()'), k.button().attrs.get('aria-pressed')], [false, 2, 'false']);
  t.tool('rect');
  await t.dragTo([22, 22], [30, 30]);
  assert.equal(t.get('selection.kind'), 'area');
  assert.equal(t.ops().length, 0, 'drawing marks sent no operation, so the work history did not change');
});

test('mark pen: marks go to the AI alone or with the selection, with the pieces under them, and stay on the screen after sending', async () => {
  const t = await setup();
  t.setPixels();
  const k = penKit(t);
  k.button().fire('click', {});
  await k.drag([[2, 2], [10, 2], [10, 10]]);
  // reported as picked right away, with what is under the mark
  const zoom = t.get('view.zoom') as number;
  const pick = t.picks().at(-1)!;
  assert.deepEqual(pick.payload, { format: 'aic.png/selection-1', kind: 'marks', marks: [{ n: 1, color: '#e03131', colorName: 'red', width: Math.round((4 / zoom) * 100) / 100, kind: 'pen', closed: false, points: [[2, 2], [10, 2], [10, 10]], bbox: [2, 2, 8, 8], over: { pieces: ['pc1'], regions: [] } }] });
  assert.deepEqual(pick.records, ['pc1']);
  // the message box shows the marks while the pen is still on, and stays when the pen is off
  const talk = t.el('talkBar');
  assert.equal(talk.hidden, false);
  await k.key('Escape');
  assert.equal(talk.hidden, false);
  assert.match(text(talk), /^1 mark: 1 red The marks go to the AI with your message\. They are not part of the picture\./);
  assert.ok(t.byAria(talk, 'Clear marks'), 'the box can clear the marks');
  await t.press(talk, 'Send to AI');
  const share = t.shares().at(-1)!;
  assert.deepEqual([share.role, share.payload.kind, share.payload.marks.length, share.records], ['change', 'marks', 1, ['pc1']]);
  assert.match(text(talk), /^Sent to the AI \(selection sel1\) 1 mark: 1 red, no message\./);
  const picks = t.picks().length;
  // with a selection: the marks go with it
  t.tool('rect');
  await t.dragTo([20, 20], [30, 30]);
  const withSel = t.picks().at(-1)!;
  assert.ok(t.picks().length > picks);
  assert.deepEqual([withSel.payload.kind, withSel.payload.marks.length], ['area', 1]);
  assert.match(text(talk), /^Selected: Rectangle 10×10, 100 pixels, 1 mark: 1 red /);
  await t.press(talk, 'Send to AI');
  const sent = t.shares().at(-1)!;
  assert.deepEqual([sent.payload.kind, sent.payload.marks[0].points, sent.records.includes('pc1')], ['area', [[2, 2], [10, 2], [10, 10]], true]);
  assert.match(text(talk), /^Sent to the AI \(selection sel2\) Rectangle 10×10, 100 pixels, 1 mark: 1 red, no message\./);
  // marks stay until the person clears them
  assert.equal(t.get('pen.count()'), 1);
  assert.equal(findAll(k.layer, (e) => e.attrs.get('data-mark') === '1').length, 1);
  t.run('setSelection(null)');
  await t.settle();
  t.byAria(talk, 'Clear marks').fire('click', {});
  await t.settle();
  assert.deepEqual([t.get('pen.count()'), talk.hidden, findAll(k.layer, (e) => e.attrs.has('data-mark')).length], [0, true, 0]);
  assert.equal(t.ops().length, 0);
});

test('mark pen: after zooming and moving the view the mark is on the same canvas place, and it is not in the picture or the saved PNG', async () => {
  const t = await setup();
  t.setPixels();
  const k = penKit(t);
  k.button().fire('click', {});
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
  assert.deepEqual(k.marks()[0].points, pts, 'the canvas positions did not change');
  assert.deepEqual(k.line(1), expected(), 'drawn again at the new view');
  // the picture and the plugin's own overlay hold no marks
  for (const id of ['drawing', 'pieces', 'overlay']) assert.equal(findAll(t.el(id), (e) => e.attrs.has('data-mark') || e.attrs.has('data-mark-line')).length, 0, id);
  // saving asks for the same file as without marks: marks are never part of the work
  await k.key('Escape');
  await t.press(t.el('bar'), 'Save PNG');
  assert.deepEqual(t.calls('saveOutput').at(-1)!.params, { base: t.rev(), format: 'png', scale: 1 });
  assert.equal(t.ops().length, 0);
  // a new canvas (here a crop changes its size) clears the marks, because they pointed at places of the old one
  t.state = { ...t.state, canvas: { ...t.state.canvas, width: 30 } };
  await t.emit({ event: 'change', rev: 'h9' });
  assert.equal(t.get('pen.count()'), 0);
});

test('mark pen: only where the screen can send, and its color, width and mode are kept in the host view state', async () => {
  for (const opts of [{ ro: true }, { caps: { conceptSelection: false } }]) {
    const t = await setup(opts);
    assert.equal((t.byAria(t.el('bar'), 'Mark pen') as any).parentEl.hidden, true, JSON.stringify(opts));
  }
  const saved: Json[] = [];
  const t = await setup({
    caps: { viewState: true },
    host: {
      readViewState: async () => ({ ok: true, value: { markPen: { color: '#1971c2', width: 7, mode: 'polyline' } } }),
      saveViewState: async (p) => { saved.push(clone(p)); return { ok: true, saved: true }; },
    },
  });
  assert.deepEqual(t.get('pen.prefs()'), { color: '#1971c2', width: 7, mode: 'polyline' });
  t.byAria(t.el('bar'), 'Mark pen').fire('click', {});
  await t.press(t.el('bar'), 'pink');
  assert.deepEqual(saved, [{ value: { markPen: { color: '#e64980', width: 7, mode: 'polyline' } } }]);
  assert.equal(t.calls('readViewState').length, 1);
});

// ---- 실제 논리(있을 때만) ----

const hasLogic = fs.existsSync(path.join(here, 'logic.ts')) && fs.existsSync(path.join(pluginDir, 'manifest.json'));

test('실제 논리: 화면이 작업의 파일로 올린 PNG 로 시작하고, 화면이 만든 고른 모양 PNG 로 영역을 남기며, 그 영역으로 떼고 고른 모양을 data: 범위로 받아 그린다', { skip: hasLogic ? false : '논리(src/logic.ts, manifest.json)가 아직 없다' }, async () => {
  const { build } = await import('esbuild');
  const core = await import('../../core/src/index.ts');
  const { runner, world } = await import('../../../tests/conformance/helpers.ts');
  // 논리를 메모리 안에서 묶는다. dist/ 는 논리의 build.mjs 가 맡으므로 쓰지 않는다
  const made = await build({ entryPoints: [path.join(here, 'logic.ts')], bundle: true, format: 'iife', target: 'es2022', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['import'], legalComments: 'none', logLevel: 'warning', write: false });
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
  const plugin = core.makePlugin(manifest, made.outputFiles[0].text, pluginDir);
  const w = await world('sqlite::memory:', [plugin]);
  const screenBody = async () => (await w.reads.readConcept(w.human, null, null, { forScreen: true })).body as Json;
  // 호스트의 답을 실제 Reads 와 Engine 으로 한다. 선택 보내기와 작업의 파일(addFile, readFile)만 받은 것으로 답한다
  const added: Json[] = [];
  const t = await setup({
    state: null,
    caps: ADD_FILES,
    host: {
      readConcept: async (p) => {
        const scope = Array.isArray(p?.targets) ? { targets: p.targets } : null;
        const read = await w.reads.readConcept(w.human, scope, null, { forScreen: true });
        return { ok: true, ...read, renderToken: `r-${read.base}` };
      },
      applyOperation: async (req) => w.engine.apply(w.human, { requestId: `ui-${Math.random()}`, ...req }),
      addFile: adder(added),
      readFile: readHalf,
    },
  });
  assert.equal(t.el('startView').hidden, false);
  (t.env as any).__u = HALF_URL;
  t.run(`acceptDataUrl('half.png', __u, 'start')`);
  await t.settle();
  const body = t.get('data');
  assert.ok(body?.canvas, `그림판이 생겼다: ${t.el('toast').textContent}`);
  assert.deepEqual([body.canvas.width, body.canvas.height], [40, 40]);
  assert.equal(body.pieces.length, 1);
  assert.deepEqual(added.map((p) => [p.name, Buffer.from(p.data)]), [['half.png', HALF_PNG]]);
  assert.deepEqual(body.images.map((x: Json) => [x.name, x.mime, x.file, x.width, x.height, x.bytes, 'old' in x]), [['half.png', 'image/png', 'file-1', 40, 40, HALF_PNG.length, false]], '새 그림은 작업의 파일이고 옛 그림이 아니다');
  const imId = body.images[0].id;
  assert.equal(t.get(`store.get(${JSON.stringify(imId)})`), HALF_URL, '그림 파일을 readFile 로 받아 그림 주소로 둔다');
  assert.equal(t.calls('readConcept').filter((c) => c.params?.targets).length, 0, '파일 그림은 data: 범위로 받지 않는다');
  assert.deepEqual(t.calls('readFile').map((c) => c.params), [{ file: 'file-1', original: true }]);
  assert.ok(t.parsed.some((s) => s.includes(`href="${HALF_URL}"`)));
  // 비슷한 색으로 왼쪽 반을 고르고 보낸다. 화면이 만든 고른 모양 PNG(검정에 알파)를 논리가 받아 자동 영역으로 남긴다
  const pid = body.pieces[0].id;
  t.setPixels(HALF, { [imId]: HALF });
  t.tool('wand');
  await t.clickAt(10.5, 20.5);
  assert.deepEqual(t.get('selection.under'), [pid]);
  await t.press(t.el('talkBar'), 'Send to AI');
  const add = t.ops().find((o) => o.steps[0].op === 'region.add');
  assert.ok(add, 'region.add 를 보냈다');
  const saved = await screenBody();
  assert.equal(saved.regions.length, 1, `영역이 남았다: ${t.el('toast').textContent}`);
  assert.equal(saved.regions[0].auto, true);
  assert.equal(saved.regions[0].shape.kind, 'mask');
  assert.deepEqual([saved.regions[0].shape.x, saved.regions[0].shape.y, saved.regions[0].shape.w, saved.regions[0].shape.h], [0, 0, 20, 40]);
  const share = t.shares().at(-1)!;
  assert.equal(share.payload.region, saved.regions[0].id);
  assert.deepEqual(share.records, [saved.regions[0].id, pid]);
  // 논리의 선택 설명이 그 내용을 읽는다
  if (runner.has(plugin, 'describeSelection')) {
    const snap = await w.tx(async (x) => core.pluginSnapshot(await w.engine.history.view(x, w.human.participant)));
    const d = runner.call(plugin, 'describeSelection' as 'describe', [snap, { selection: share.payload, redrawn: null }] as never) as any;
    assert.ok(typeof d.text === 'string' && d.text.length > 0, JSON.stringify(d));
  }
  // 그 영역으로 떼어 낸다
  await t.press(t.el('talkBar'), 'Lift');
  const lift = t.ops().at(-1).steps[0];
  assert.deepEqual(lift.input, { where: saved.regions[0].id, from: pid, cut: true });
  const lifted = await screenBody();
  assert.equal(lifted.pieces.length, 2, `조각이 둘이다: ${t.el('toast').textContent}`);
  assert.deepEqual(t.get('selection.list'), [lifted.pieces[1].id], '새 조각을 고른다');
  // 고른 모양이 든 조각을 그리려고 그 key 를 받았다
  const key = lifted.pieces[1].clip.find((s: Json) => s.kind === 'mask')?.key;
  assert.ok(key && t.calls('readConcept').some((c) => c.params?.targets?.includes(`data:${key}`)), `고른 모양 ${key} 를 받았다`);
  await w.storage.close();
});

test('실제 논리: 호스트의 pickFile 로 고른 파일 id 로 시작하면 화면 데이터에 파일 id 가 오고, 화면은 그 그림을 readFile 로 받아 그린다', { skip: hasLogic ? false : '논리(src/logic.ts, manifest.json)가 아직 없다' }, async () => {
  const { build } = await import('esbuild');
  const core = await import('../../core/src/index.ts');
  const { world } = await import('../../../tests/conformance/helpers.ts');
  const made = await build({ entryPoints: [path.join(here, 'logic.ts')], bundle: true, format: 'iife', target: 'es2022', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['import'], legalComments: 'none', logLevel: 'warning', write: false });
  const plugin = core.makePlugin(JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8')), made.outputFiles[0].text, pluginDir);
  const w = await world('sqlite::memory:', [plugin]);
  const t = await setup({
    state: null,
    caps: { files: FILES },
    host: {
      readConcept: async (p) => {
        const scope = Array.isArray(p?.targets) ? { targets: p.targets } : null;
        const read = await w.reads.readConcept(w.human, scope, null, { forScreen: true });
        return { ok: true, ...read, renderToken: `r-${read.base}` };
      },
      applyOperation: async (req) => w.engine.apply(w.human, { requestId: `ui-${Math.random()}`, ...req }),
      pickFile: async () => ({ ok: true, file: workFile({ id: 'file-3', mediaType: 'image/png', fileName: 'half.png', bytes: HALF_PNG.length }) }),
      readFile: async () => ({ ok: true, kind: 'image', mediaType: 'image/png', dataUrl: `data:image/png;base64,${HALF_B64}` }),
    },
  });
  await t.press(t.el('startView'), 'Choose file');
  const body = t.get('data');
  assert.ok(body?.canvas, `그림판이 생겼다: ${t.el('toast').textContent}`);
  assert.deepEqual(body.images.map((x: Json) => [x.name, x.mime, x.file, x.width, x.height]), [['half.png', 'image/png', 'file-3', 40, 40]]);
  assert.equal(t.calls('readConcept').filter((c) => c.params?.targets).length, 0, '파일 그림은 data: 범위로 받지 않는다');
  assert.deepEqual(t.calls('readFile').map((c) => c.params), [{ file: 'file-3', original: true }]);
  assert.ok(t.parsed.some((s) => s.includes(`href="data:image/png;base64,${HALF_B64}"`)));
  // 논리는 asset: 자리로 낸다
  const snap = await w.tx(async (x) => core.pluginSnapshot(await w.engine.history.view(x, w.human.participant)));
  const { runner } = await import('../../../tests/conformance/helpers.ts');
  const svg = runner.call(plugin, 'renderOutput' as 'describe', [snap, { format: 'svg' }] as never) as any;
  assert.deepEqual(svg.assets, [{ key: body.images[0].id, file: 'file-3' }]);
  assert.match(svg.content, new RegExp(`href="asset:${body.images[0].id}"`));
  await w.storage.close();
});

