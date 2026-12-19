// PNG 그림 화면을 실제 브라우저에서 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-png/check/screen.check.mjs
// 논리 없이 돈다. 호스트 대신 작은 서버와 호스트 흉내 페이지가 플러그인 화면을 sandbox iframe(allow-scripts)과 server.ts 의
// PLUGIN_CSP 그대로 띄우고(SVG 그림의 check/screen.check.mjs 와 같은 방법), 개념 읽기는 6.3절의 JSON 을 손으로 만든 것으로 답한다.
// 조작은 화면이 보낸 모양을 기록하고, 다시 그려 볼 수 있게 그 결과를 JSON 에 흉내 낸다. 4320 서버와 data/ 는 쓰지 않는다.
// 볼 것: 파일 고르기로 넣기, 그림이 보이는지와 그 픽셀(브라우저가 그린 것과 같은 SVG 를 resvg 로 그린 것을 견준다), 고르기 도구들,
// 고른 모양 PNG, 조각 고르기와 끌어 옮기기, 보내기의 차례, setPick, 보기만 하는 화면.
// Edge 나 Chrome 이 필요하다(AIC_BROWSER). 화면 사진을 남기려면 AIC_SHOTS 에 폴더를 적는다. 포트는 AIC_PORT(기본 4531)와 그 다음이다.
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { pdSvg } from '../src/draw.js';

const PORT = Number(process.env.AIC_PORT ?? 4531);
const DEBUG = PORT + 1;
const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const serverTs = fs.readFileSync(path.resolve(here, '../../core/src/host/server.ts'), 'utf8');
const PLUGIN_CSP = /const PLUGIN_CSP = "([^"]*)"/.exec(serverTs)[1];
const HOST_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-png-screen-'));
const shots = process.env.AIC_SHOTS ?? null;

// ---- PNG 만들기와 풀기(8비트) ----
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, body) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const tb = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(tb));
  return Buffer.concat([len, tb, crc]);
}
function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y += 1) Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function decodePng(buf) {
  let p = 8;
  let w = 0;
  let h = 0;
  let type = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const t = buf.toString('latin1', p + 4, p + 8);
    const body = buf.subarray(p + 8, p + 8 + len);
    if (t === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); type = body[9]; if (body[8] !== 8) throw new Error('8비트만 푼다'); }
    if (t === 'IDAT') idat.push(body);
    p += 12 + len;
  }
  const bpp = type === 6 ? 4 : type === 2 ? 3 : type === 4 ? 2 : 1;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (stride + 1)];
    const cur = new Uint8Array(stride);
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
      if (type === 6) out.set(cur.subarray(s, s + 4), o);
      else if (type === 2) { out.set(cur.subarray(s, s + 3), o); out[o + 3] = 255; } else if (type === 4) { out[o] = out[o + 1] = out[o + 2] = cur[s]; out[o + 3] = cur[s + 1]; } else { out[o] = out[o + 1] = out[o + 2] = cur[s]; out[o + 3] = 255; }
    }
    prev = cur;
  }
  return { w, h, data: out };
}
const pixelsOf = (w, h, fn) => { const d = new Uint8Array(w * h * 4); for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) d.set(fn(x, y), (y * w + x) * 4); return d; };
// 왼쪽 반은 빨강, 오른쪽 반은 파랑인 40×40(지시서의 예)
const HALF_PNG = encodePng(40, 40, pixelsOf(40, 40, (x) => (x < 20 ? [255, 0, 0, 255] : [0, 0, 255, 255])));
const HALF_B64 = HALF_PNG.toString('base64');
// 색이 고르게 바뀌는 64×64. 색조 돌리기와 채도가 브라우저와 resvg 에서 같은지 보려고 쓴다
const GRAD_PNG = encodePng(64, 64, pixelsOf(64, 64, (x, y) => [x * 4, y * 4, 160, 255]));
// 가운데 원만 고른 40×40 고른 모양(검정에 알파)
const RING_PNG = encodePng(40, 40, pixelsOf(40, 40, (x, y) => ((x + 0.5 - 20) ** 2 + (y + 0.5 - 20) ** 2 <= 15 ** 2 ? [0, 0, 0, 255] : [0, 0, 0, 0])));

// ---- 가짜 호스트의 JSON(6.3절) ----
const LIMITS = { imageBytes: 4194304, side: 4096, maskChars: 800000, pieces: 200, regions: 200, clip: 8, holes: 40, points: 400 };
const ADJ = () => ({ hue: 0, saturate: 1, brightness: 1, tint: null, opacity: 1 });
const maskKey = (data) => { let h = 0x811c9dc5; for (let i = 0; i < data.length; i += 1) { h ^= data.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return `mk${h.toString(16).padStart(8, '0')}-${data.length.toString(36)}`; };
/** 배치 행렬: 옮김(move) 옮김(pivot) 돌림(rotate) 크기(scale) 옮김(-pivot)(3.1절). */
function placeMatrix(pl) {
  const t = (pl.rotate * Math.PI) / 180;
  const [sx, sy] = pl.scale;
  const [px, py] = pl.pivot ?? [0, 0];
  const a = Math.cos(t) * sx;
  const b = Math.sin(t) * sx;
  const c = -Math.sin(t) * sy;
  const d = Math.cos(t) * sy;
  return [a, b, c, d, pl.move[0] + px - (a * px + c * py), pl.move[1] + py - (b * px + d * py)];
}
function boxOf(m, r) {
  const pts = [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}
function makePiece(id, image, size, extra = {}) {
  const place = { move: [0, 0], rotate: 0, scale: [1, 1], pivot: null, ...(extra.place ?? {}) };
  const inner = { x: 0, y: 0, w: size[0], h: size[1] };
  const matrix = placeMatrix(place);
  return { id, name: '', image, hidden: false, clip: [], holes: [], adjust: ADJ(), from: null, ...extra, place, matrix, inner, box: boxOf(matrix, inner) };
}
let datas = {};
let state = null;
let rev = 1;
let seq = 0;
const empty = () => ({ version: '0.1.0', canvas: null, images: [], pieces: [], regions: [], samples: [{ id: 'otter', title: '수달' }], limits: LIMITS });
function halfScene() {
  datas = { im1: HALF_B64 };
  return { ...empty(), canvas: { id: 'cv1', width: 40, height: 40, source: null }, images: [{ id: 'im1', name: 'half.png', width: 40, height: 40, bytes: HALF_PNG.length }], pieces: [makePiece('pc1', 'im1', [40, 40], { name: '바탕' })] };
}
/** 보이는 곳(알파로 읽는 고른 모양), 지운 곳, 배치, 색 바꾸기가 모두 든 그림. 브라우저가 그린 것과 resvg 가 그린 것을 견준다. */
function richScene() {
  const ring = RING_PNG.toString('base64');
  const key = maskKey(ring);
  datas = { im1: HALF_B64, im2: GRAD_PNG.toString('base64'), [key]: ring };
  const mask = { kind: 'mask', x: 0, y: 0, w: 40, h: 40, key, m: null };
  return {
    ...empty(),
    canvas: { id: 'cv2', width: 80, height: 80, source: null },
    images: [{ id: 'im1', name: 'half.png', width: 40, height: 40, bytes: HALF_PNG.length }, { id: 'im2', name: 'grad.png', width: 64, height: 64, bytes: GRAD_PNG.length }],
    pieces: [
      makePiece('pc1', 'im2', [64, 64], { name: '바탕', place: { scale: [1.25, 1.25] }, holes: [{ kind: 'ellipse', cx: 32, cy: 32, rx: 9, ry: 6, m: null }, { kind: 'rect', x: 2, y: 50, w: 10, h: 8, m: null }] }),
      makePiece('pc2', 'im1', [40, 40], { name: '돌린 원', place: { move: [24, 6], rotate: 30, pivot: [20, 20] }, clip: [mask], adjust: { ...ADJ(), hue: 90 } }),
      makePiece('pc3', 'im2', [64, 64], { name: '색 입힌 것', place: { move: [44, 40], scale: [0.5, 0.5] }, clip: [{ kind: 'polygon', points: [[0, 0], [64, 0], [32, 64]], m: null }], holes: [mask], adjust: { hue: 0, saturate: 0.2, brightness: 1.3, tint: { color: '#00c853', amount: 0.4 }, opacity: 0.75 } }),
    ],
  };
}
const shapeOfWhere = (where) => {
  if (typeof where === 'string') return structuredClone(state.regions.find((r) => r.id === where).shape);
  if (where.rect) return { kind: 'rect', x: where.rect[0], y: where.rect[1], w: where.rect[2], h: where.rect[3] };
  if (where.ellipse) return { kind: 'ellipse', cx: where.ellipse[0], cy: where.ellipse[1], rx: where.ellipse[2], ry: where.ellipse[3] };
  if (where.polygon) return { kind: 'polygon', points: where.polygon };
  const key = maskKey(where.mask.data);
  datas[key] = where.mask.data;
  return { kind: 'mask', x: where.mask.x, y: where.mask.y, w: where.mask.w, h: where.mask.h, key };
};
const shapeBox = (s) => (s.kind === 'ellipse' ? { x: s.cx - s.rx, y: s.cy - s.ry, w: 2 * s.rx, h: 2 * s.ry } : s.kind === 'polygon' ? (() => { const xs = s.points.map((p) => p[0]); const ys = s.points.map((p) => p[1]); return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; })() : { x: s.x, y: s.y, w: s.w, h: s.h });
/** 받은 조작을 손으로 만든 JSON 에 흉내 낸다. 화면이 그 결과를 다시 그리게 하려는 것이라 논리의 계산을 모두 하지는 않는다(조각이 제 위치에 있다고 본다). */
function applyFake(steps) {
  const ids = {};
  const created = [];
  const pc = (id) => state.pieces.find((p) => p.id === (ids[id] ?? id));
  for (const st of steps) {
    const input = st.input;
    if (st.op === 'canvas.start') {
      state = halfScene();
      if (input.image?.file) {
        // 작업의 파일로 시작했다. 그림 파일 id 는 작업 안에서 다시 쓰이지 않으므로 새 id 를 준다(화면은 받은 그림을 id 로 지닌다)
        datas = {};
        const im = `im${(seq += 1) + 200}`;
        state.canvas = { ...state.canvas, width: input.image.width, height: input.image.height };
        state.images = [{ id: im, name: input.image.name, width: input.image.width, height: input.image.height, bytes: input.image.bytes ?? 0, mime: input.image.mime, file: input.image.file }];
        state.pieces = [makePiece('pc1', im, [input.image.width, input.image.height], { name: '바탕' })];
      } else if (input.image) { datas.im1 = input.image.data; state.images[0].name = input.image.name; }
    } else if (st.op === 'canvas.clear') state = null;
    else if (st.op === 'region.add') {
      const shape = shapeOfWhere(input.where);
      const id = `rg${(seq += 1)}`;
      state.regions.push({ id, name: input.name ?? '', note: '', auto: Boolean(input.auto), shape, box: shapeBox(shape) });
      ids[st.as] = id;
      created.push(id);
    } else if (st.op === 'piece.lift') {
      const from = pc(input.from);
      const shape = { ...shapeOfWhere(input.where), m: null };
      const id = `pc${(seq += 1) + 10}`;
      const np = { ...structuredClone(from), id, name: '뗀 조각', from: from.id, clip: [...from.clip, shape], holes: [], box: shapeBox(shape) };
      if (input.cut !== false) from.holes.push(shape);
      state.pieces.splice(state.pieces.indexOf(from) + 1, 0, np);
      ids[st.as] = id;
      created.push(id);
    } else if (st.op === 'piece.erase') pc(input.piece).holes.push({ ...shapeOfWhere(input.where), m: null });
    else if (st.op === 'piece.place') {
      const p = pc(input.piece);
      const [mx, my] = p.place.move;
      for (const k of ['move', 'rotate', 'scale', 'pivot']) if (k in input) p.place[k] = input[k];
      p.matrix = placeMatrix(p.place);
      // 뗀 조각의 차지하는 곳은 보이는 곳이라 옮긴 만큼만 옮긴다(이 점검은 뗀 조각을 옮기기만 한다)
      p.box = p.from ? { ...p.box, x: p.box.x + p.place.move[0] - mx, y: p.box.y + p.place.move[1] - my } : boxOf(p.matrix, p.inner);
    } else if (st.op === 'piece.adjust') { const p = pc(input.piece); for (const k of ['hue', 'saturate', 'brightness', 'tint', 'opacity']) if (k in input) p.adjust[k] = input[k]; }
    else if (st.op === 'piece.set') { const p = pc(input.piece); if ('name' in input) p.name = input.name; if ('hidden' in input) p.hidden = input.hidden; }
    else if (st.op === 'piece.add') {
      const im = `im${(seq += 1) + 10}`;
      let size;
      if (input.image.file) {
        size = [input.image.width, input.image.height];
        state.images.push({ id: im, name: input.image.name, width: size[0], height: size[1], bytes: input.image.bytes ?? 0, mime: input.image.mime, file: input.image.file });
      } else {
        datas[im] = input.image.data;
        const head = Buffer.from(input.image.data.slice(0, 44), 'base64');
        size = [head.readUInt32BE(16), head.readUInt32BE(20)];
        state.images.push({ id: im, name: input.image.name, width: size[0], height: size[1], bytes: Buffer.from(input.image.data, 'base64').length });
      }
      const id = `pc${(seq += 1) + 10}`;
      state.pieces.push(makePiece(id, im, size, { name: input.name ?? '' }));
      ids[st.as] = id;
      created.push(id);
    } else if (st.op === 'piece.remove') state.pieces = state.pieces.filter((p) => p.id !== input.piece);
  }
  rev += 1;
  return { ok: true, revision: `h${rev}`, ids, created, summary: `조작 ${steps.map((s) => s.op).join(', ')}`, notices: [], conflicts: [] };
}

// ---- 서버 ----
let capsNow = { edit: true, selection: true, conceptSelection: true, conceptPick: true, output: ['html', 'svg', 'png'] };
const calls = [];
const events = [];
const pushes = [];
const tokens = new Map();
let tokenSeq = 0;
const token = () => { const t = `t${(tokenSeq += 1)}`; tokens.set(t, `h${rev}`); return t; };
const read = () => ({ ok: true, base: `h${rev}`, body: structuredClone(state ?? empty()), withOthers: structuredClone(state ?? empty()), instance: 'p1', editing: { id: 'p1', title: 'PNG 그림', kind: 'concept' }, myPending: [], othersPending: [], notices: [], conflicts: [], renderToken: token() });
// 작업의 파일(13.4절). 파일 id 에서 { name, type, bytes, large, reduced } 로. 실제 호스트처럼 pickFile 은 고르는 창을 열지만 여기서는 다음에 줄
// 파일(pickNext)을 그대로 준다. 큰 파일(large)은 원본을 주지 않고 줄인 그림(reduced)을 준다
const workFiles = new Map();
let pickNext = null;
const sniff = (b) => (b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b.toString('latin1', 0, 3) === 'GIF' ? 'image/gif' : b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : 'application/octet-stream');
/** PNG 는 IHDR, JPEG 은 SOF 구획에서 크기를 읽는다. */
function sizeOfPicture(b, type) {
  if (type === 'image/png') return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (type === 'image/jpeg') {
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xc2) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}
function addWorkFile(name, bytes, extra = {}) {
  const id = `file-${workFiles.size + 1}`;
  const type = sniff(bytes);
  const size = sizeOfPicture(bytes, type);
  workFiles.set(id, { name, type, bytes, large: false, reduced: null, ...extra });
  return { id, kind: type.startsWith('image/') ? 'image' : 'other', mediaType: type, bytes: bytes.length, fileName: name, large: Boolean(extra.large), ...(size ? { width: size[0], height: size[1] } : {}), reduced: null };
}
const answers = {
  pickFile: async () => { const f = pickNext; pickNext = null; return f ?? { ok: false, cancelled: true }; },
  readFile: async (p) => {
    const f = workFiles.get(p?.file);
    if (!f) return { ok: false, error: 'TARGET_NOT_FOUND', summary: `${p?.file} is not in this work` };
    if (p.original && f.large) return { ok: false, error: 'RESOURCE_LIMIT', summary: `${f.name} is a large file` };
    const out = !p.original && f.reduced ? { type: 'image/png', bytes: f.reduced } : f;
    return { ok: true, kind: 'image', mediaType: f.type, bytes: f.bytes.length, fileName: f.name, large: f.large, dataUrl: `data:${out.type};base64,${out.bytes.toString('base64')}` };
  },
  // 호스트 흉내 페이지가 받은 바이트(Blob 이나 typed array)를 base64(data64)로 바꿔 보낸다
  addFile: async (p) => ({ ok: true, file: addWorkFile(p.name, Buffer.from(p.data64, 'base64')) }),
  readConcept: async (p) => {
    if (!Array.isArray(p?.targets)) return read();
    const out = {};
    for (const t of p.targets) {
      const n = String(t).slice(5);
      if (!(n in datas)) throw new Error(`TARGET_NOT_FOUND: ${n}`);
      out[n] = datas[n];
    }
    return { ...read(), body: { data: out }, withOthers: { data: out } };
  },
  capabilities: async () => capsNow,
  applyOperation: async (req) => applyFake(req.steps),
  shareSelection: async () => ({ ok: true, selection: `sel${calls.filter((c) => c.method === 'shareSelection').length}` }),
  setPick: async () => ({ ok: true }),
  saveOutput: async () => ({ ok: true, output: 'o1', artifact: 'o1', fileName: 'half-40x40.png', width: 40, height: 40 }),
};
const HOST = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}iframe{display:block;width:100vw;height:100vh;border:0}</style></head><body><iframe id="f" sandbox="allow-scripts" src="/plugin"></iframe><script src="/host.js"></script></body></html>`;
// 메시지를 받은 차례(n)를 붙여 서버에 보낸다. 요청이 서버에 닿는 차례는 바뀔 수 있어 보내기의 차례는 n 으로 본다
const HOSTJS = `const f = document.getElementById('f');
let n = 0;
addEventListener('message', async (e) => {
  if (e.source !== f.contentWindow || !e.data || e.data.aic !== 1) return;
  const d = e.data;
  const k = (n += 1);
  if (d.event) { fetch('/api/event', { method: 'POST', body: JSON.stringify({ ...d, n: k }) }); return; }
  let params = d.params;
  if (d.method === 'addFile') {
    const blob = params.data instanceof Blob ? params.data : new Blob([params.data]);
    const b = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < b.length; i += 1) s += String.fromCharCode(b[i]);
    params = { name: params.name, data64: btoa(s), blob: params.data instanceof Blob, type: blob.type };
  }
  const j = await (await fetch('/api/call', { method: 'POST', body: JSON.stringify({ method: d.method, params, n: k }) })).json();
  f.contentWindow.postMessage(j.error ? { aic: 1, id: d.id, error: j.error } : { aic: 1, id: d.id, result: j.result }, '*');
});
setInterval(async () => { for (const m of await (await fetch('/api/push')).json()) f.contentWindow.postMessage(m, '*'); }, 120);`;
const body = (req) => new Promise((r) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => r(s ? JSON.parse(s) : null)); });
const server = http.createServer(async (req, res) => {
  const send = (status, text, type, csp) => { res.writeHead(status, { 'content-type': type, ...(csp ? { 'content-security-policy': csp } : {}) }); res.end(text); };
  try {
    if (req.url === '/') return send(200, HOST, 'text/html; charset=utf-8', HOST_CSP);
    if (req.url === '/host.js') return send(200, HOSTJS, 'text/javascript');
    if (req.url === '/plugin') return send(200, fs.readFileSync(path.join(pluginDir, 'ui/index.html')), 'text/html; charset=utf-8', PLUGIN_CSP);
    if (req.url === '/api/event') { events.push({ ...(await body(req)), at: Date.now() }); return send(200, '{}', 'application/json'); }
    if (req.url === '/api/push') return send(200, JSON.stringify(pushes.splice(0)), 'application/json');
    if (req.url === '/api/call') {
      const { method, params, n } = await body(req);
      calls.push({ method, params, n, at: Date.now() });
      if (!answers[method]) return send(200, JSON.stringify({ error: `모르는 호출 ${method}` }), 'application/json');
      return send(200, JSON.stringify({ result: await answers[method](params) }), 'application/json');
    }
    send(404, '', 'text/plain');
  } catch (e) {
    send(200, JSON.stringify({ error: e.message }), 'application/json');
  }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

// ---- 브라우저 ----
const browserPath = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다'); process.exit(2); }
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
let list;
for (let i = 0; i < 150; i += 1) { try { list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json(); if (list.find((t) => t.type === 'page')) break; } catch {} await sleep(100); }
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let wsSeq = 0;
const waits = new Map();
const sessions = new Set();
const problems = [];
const choosers = [];
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const i = (wsSeq += 1);
  waits.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
});
let darkMode = false;
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); return; }
  if (m.method === 'Target.attachedToTarget') {
    const s = m.params.sessionId;
    sessions.add(s);
    for (const x of ['Runtime.enable', 'Log.enable', 'Page.enable']) send(x, {}, s).catch(() => {});
    send('Page.setInterceptFileChooserDialog', { enabled: true }, s).catch(() => {});
    if (darkMode) send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, s).catch(() => {});
    send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, s).catch(() => {});
  }
  if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
  if (m.method === 'Page.fileChooserOpened') choosers.push({ ...m.params, sessionId: m.sessionId });
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url ?? '')) problems.push(m.params.entry.text);
};
await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('Page.setInterceptFileChooserDialog', { enabled: true });
await send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
const W = 1200;
const H = 860;
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });

async function waitFor(fn, what, ms = 8000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(60);
  }
  throw new Error(`기다리다 끝남: ${what}${last ? ` (${last.message})` : ''}`);
}

/** 플러그인 frame 안에서 식을 돌린다. 다른 프로세스의 frame 이면 그 세션에서 돈다. 격리된 world 라 DOM 만 본다. */
async function plugin(expression) {
  for (const s of [undefined, ...sessions]) {
    let tree;
    try { tree = await send('Page.getFrameTree', {}, s); } catch { continue; }
    const frames = [];
    const walk = (n) => { frames.push(n.frame); for (const c of n.childFrames ?? []) walk(c); };
    walk(tree.frameTree);
    for (const f of frames.filter((x) => /\/plugin$/.test(x.url))) {
      try {
        const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: f.id, worldName: 'check' }, s);
        const r = await send('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true, awaitPromise: true }, s);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
      } catch (e) {
        if (/Cannot find|No frame|not found/i.test(e.message)) continue;
        throw e;
      }
    }
  }
  throw new Error('frame 을 찾지 못했다');
}
const main = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;
const framePos = () => main(`(() => { const b = document.getElementById('f').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
const paperNow = () => plugin(`(() => { const p = document.getElementById('paper'); const b = p.getBoundingClientRect(); const s = document.getElementById('stage').getBoundingClientRect(); const vb = document.getElementById('drawing').viewBox.baseVal; return { left: b.left, top: b.top, width: b.width, height: b.height, zoom: b.width / vb.width, stage: { left: s.left, top: s.top, width: s.width, height: s.height, bottom: s.bottom } }; })()`);
async function toPage(x, y) {
  const f = await framePos();
  const p = await paperNow();
  return { x: f.x + p.left + x * p.zoom, y: f.y + p.top + y * p.zoom };
}
const MOD = { alt: 1, shift: 8 };
const mouse = (type, p, extra = {}) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
async function clickAt(q, modifiers = 0) { await mouse('mouseMoved', q, { buttons: 0, modifiers }); await mouse('mousePressed', q, { modifiers }); await mouse('mouseReleased', q, { modifiers }); await sleep(120); }
const clickDrawing = async (x, y, modifiers = 0) => clickAt(await toPage(x, y), modifiers);
async function dragPage(p, q, modifiers = 0, steps = 8, mid = null) {
  await mouse('mouseMoved', p, { buttons: 0, modifiers });
  await mouse('mousePressed', p, { modifiers });
  await sleep(60);
  for (let i = 1; i <= steps; i += 1) {
    await mouse('mouseMoved', { x: p.x + ((q.x - p.x) * i) / steps, y: p.y + ((q.y - p.y) * i) / steps }, { modifiers });
    if (mid && i === steps) await mid();
  }
  await mouse('mouseReleased', q, { modifiers });
  await sleep(150);
}
const dragDrawing = async (a, b, modifiers = 0, mid = null) => dragPage(await toPage(a[0], a[1]), await toPage(b[0], b[1]), modifiers, 8, mid);
async function pluginPoint(selectorExpr, what) {
  const b = await waitFor(() => plugin(`(() => { const b = ${selectorExpr}; if (!b || b.disabled || b.hidden) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`), what);
  const f = await framePos();
  return { x: f.x + b.x, y: f.y + b.y };
}
const buttonExpr = (label, scope = 'document') => `[...${scope}.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)})`;
const clickButton = async (label, scope) => clickAt(await pluginPoint(buttonExpr(label, scope), `${label} 버튼`));
const tool = (label) => clickButton(label, `document.getElementById('bar')`);
const setField = (aria, text) => plugin(`(() => { const e = document.querySelector('[aria-label=${JSON.stringify(aria)}]'); e.value = ${JSON.stringify(text)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const rendered = () => events.filter((e) => e.event === 'rendered').length;
const callsOf = (method) => calls.filter((c) => c.method === method);
const lastCall = (method) => callsOf(method).at(-1);
const close = (a, b, eps, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} 와 ${b} 가 ${eps} 보다 더 다르다`);
const talkText = () => plugin(`document.getElementById('talkBar').hidden ? '' : document.getElementById('talkBar').innerText`);
const toastText = () => plugin(`(() => { const t = document.getElementById('toast'); return t.hidden ? '' : t.textContent; })()`);
async function changed() {
  const before = rendered();
  pushes.push({ aic: 1, event: 'change', rev: null });
  await waitFor(() => rendered() > before, '바뀜 뒤 다시 그림');
  await sleep(150);
}
async function shot(name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  const s = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, name), Buffer.from(s.data, 'base64'));
}
/** 마지막 setPick 이 n 번째보다 뒤에 오기를 기다려 그 내용을 돌려준다. */
async function nextPick(before, what) {
  return (await waitFor(() => callsOf('setPick').length > before && lastCall('setPick'), what)).params;
}
/**
 * 브라우저가 만든 그림 파일의 바이트(24×16, 왼쪽 반은 초록, 오른쪽 반은 노랑). WebP 와 JPEG 은 Node 로 만들기 어려워 브라우저의 canvas 로 만든다.
 * 호스트 흉내 페이지에서 돈다(그 페이지의 CSP 는 이 식을 막지 않는다).
 */
async function browserPicture(type, quality) {
  const url = await main(`(() => { const c = document.createElement('canvas'); c.width = 24; c.height = 16; const x = c.getContext('2d'); x.fillStyle = 'rgb(0,170,80)'; x.fillRect(0, 0, 12, 16); x.fillStyle = 'rgb(250,200,0)'; x.fillRect(12, 0, 12, 16); return c.toDataURL(${JSON.stringify(type)}, ${quality}); })()`);
  assert.ok(url.startsWith(`data:${type};base64,`), `브라우저가 ${type} 를 만들지 못했다: ${url.slice(0, 30)}`);
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

/** 파일 고르기 창이 열리기를 기다렸다가 그 파일을 넣는다. */
async function chooseFile(file, before) {
  const c = await waitFor(() => choosers.length > before && choosers.at(-1), '파일 고르기 창');
  await send('DOM.setFileInputFiles', { files: [file], backendNodeId: c.backendNodeId }, c.sessionId);
}

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(`통과: ${name}`);
  } catch (e) {
    results.push(`실패: ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });

await step('시작 화면: 그림이 없으면 파일을 넣는 큰 칸이 있고, 파일 고르기 창으로 고른 PNG 가 아닌 파일은 알리고 PNG 는 canvas.start 로 보낸다', async () => {
  await waitFor(() => rendered() >= 1, '첫 rendered', 15000);
  const v = await plugin(`(() => { const s = document.getElementById('startView'); const d = document.getElementById('drop').getBoundingClientRect(); return { shown: !s.hidden, main: document.getElementById('main').hidden, text: s.innerText, w: d.width, h: d.height }; })()`);
  assert.equal(v.shown, true);
  assert.equal(v.main, true);
  assert.match(v.text, /Drop a picture file here, or click to choose one\. You can also paste one \(Ctrl\+V\)\./);
  assert.match(v.text, /PNG, JPEG, GIF and WebP pictures, with the longest side up to 4096 pixels\. They go in as PNG, up to 4\.0MB each\./, '작업의 파일이 없는 호스트의 글');
  assert.match(v.text, /Start with sample/);
  assert.ok(v.w >= 400 && v.h >= 300, `큰 칸이다(${v.w}×${v.h})`);
  await shot('png-start.png');
  // 깨진 JPEG: 화면이 PNG 로 바꾸려다 열지 못하고 알린다
  const jpg = path.join(tmp, 'photo.jpg');
  fs.writeFileSync(jpg, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]));
  let c0 = choosers.length;
  await clickAt(await pluginPoint(`document.getElementById('drop')`, '큰 칸'));
  await chooseFile(jpg, c0);
  assert.equal(await waitFor(async () => { const t = await toastText(); return t || null; }, '알림'), 'Could not open this picture file. Add a PNG, JPEG, GIF or WebP file');
  assert.equal(callsOf('applyOperation').length, 0);
  // PNG: [파일 고르기] 버튼으로 연 창에서 고른다. FileReader 로 읽어 data: 머리를 떼고 보낸다
  const png = path.join(tmp, 'half.png');
  fs.writeFileSync(png, HALF_PNG);
  c0 = choosers.length;
  await clickButton('Choose file');
  await chooseFile(png, c0);
  const op = await waitFor(() => lastCall('applyOperation'), 'canvas.start');
  assert.deepEqual(op.params.steps, [{ op: 'canvas.start', input: { image: { name: 'half.png', data: HALF_B64 }, reason: 'The person added the image file half.png (40×40) on the screen' } }]);
  await waitFor(() => plugin(`!document.getElementById('main').hidden && !!document.querySelector('#imageDefs image')`), '그림을 그림');
  assert.deepEqual(callsOf('readConcept').filter((c) => c.params?.targets).map((c) => c.params.targets), [['data:im1']], '그림 파일은 data: 범위로 따로 받는다');
});

await step('그림 칸: 체크무늬 위에 그림을 칸에 맞춰 크게 그리고, 위쪽 줄은 얇은 아이콘 한 줄이며 그림판 크기와 확대 비율이 보인다', async () => {
  const p = await paperNow();
  assert.ok(p.zoom > 5, `40×40 그림이 크게 보인다(확대 ${p.zoom})`);
  assert.ok(p.width <= p.stage.width && p.height <= p.stage.height, '그림 전체가 칸에 들어온다');
  const v = await plugin(`(() => { const b = document.getElementById('bar').getBoundingClientRect(); return { h: b.height, text: document.getElementById('bar').innerText.replace(/\\s+/g, ' ').trim(), side: document.getElementById('side').hidden, talk: document.getElementById('talkBar').hidden, note: document.getElementById('stageNote').hidden, icons: [...document.querySelectorAll('#bar button.icon')].map((x) => [x.getAttribute('aria-label'), x.title, Math.round(x.getBoundingClientRect().width)]), bg: getComputedStyle(document.getElementById('paper')).backgroundImage }; })()`);
  assert.ok(v.h <= 40, `위쪽 줄 높이 ${v.h}`);
  assert.match(v.text, /^− \d+% \+ 40×40$/, `늘 보이는 글은 확대 비율과 그림판 크기뿐이다: ${v.text}`);
  assert.deepEqual([v.side, v.talk, v.note], [true, true, true]);
  // 아이콘은 16개다. 고른 조각 지우기는 조각을 골랐을 때만 보인다
  assert.ok(v.icons.length === 16 && v.icons.every(([l, t, w]) => l && t && (w <= 30 || l === 'Delete selected pieces (Delete)')), JSON.stringify(v.icons));
  assert.match(v.bg, /linear-gradient/, '체크무늬 바탕');
  await shot('png-picture.png');
});

await step('픽셀: 보이는 곳(mask-type alpha 의 고른 모양), 지운 곳, 돌린 조각, 색조와 채도와 밝기와 색 입히기와 불투명도를 브라우저가 resvg 와 같게 그린다', async () => {
  state = richScene();
  await changed();
  await waitFor(() => plugin(`document.querySelectorAll('#pieces [data-piece]').length === 3`), '세 조각을 그림');
  // 화면에 넣은 그림 SVG 를 그대로 꺼내 같은 크기의 canvas 에 그린다(화면이 지금 보이는 그림 전체의 픽셀을 얻는 방법과 같다)
  const got = await plugin(`(async () => {
    const d = document.getElementById('drawing');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80">' + d.innerHTML + '</svg>';
    const img = new Image();
    await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('그림을 열지 못함')); img.src = 'data:image/svg+xml;base64,' + btoa(svg); });
    await img.decode();
    const c = document.createElement('canvas'); c.width = 80; c.height = 80;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0, 80, 80);
    return { px: Array.from(x.getImageData(0, 0, 80, 80).data), svg };
  })()`);
  // 같은 장면을 그리기 코드(src/draw.js)로 SVG 글로 만들어 코어처럼 resvg 로 그린다
  // 그리기 코드의 dataOf 는 href 에 넣을 주소 전체를 돌려준다(0.2.0)
  const want = pdSvg({ width: 80, height: 80, images: state.images, pieces: state.pieces }, (n) => `data:image/png;base64,${datas[n]}`);
  assert.ok(got.svg.includes('mask-type="alpha"') && got.svg.includes('hueRotate'), '화면의 그림에 알파로 읽는 고른 모양과 색조가 들었다');
  const ref = decodePng(new Resvg(want, { font: { loadSystemFonts: false } }).render().asPng());
  let worst = 0;
  let off = 0;
  for (let i = 0; i < 80 * 80; i += 1) {
    const o = i * 4;
    const da = Math.abs(got.px[o + 3] - ref.data[o + 3]);
    const both = Math.min(got.px[o + 3], ref.data[o + 3]);
    const dc = both >= 128 ? Math.max(...[0, 1, 2].map((k) => Math.abs(got.px[o + k] - ref.data[o + k]))) : 0;
    const d = Math.max(da, dc);
    worst = Math.max(worst, d);
    if (d > 8) off += 1;
  }
  const at = (px, x, y) => Array.from(px.slice((y * 80 + x) * 4, (y * 80 + x) * 4 + 4));
  // 바탕(pc1)의 지운 타원 가운데는 다른 조각이 없으면 투명하다. 돌린 원(pc2)의 고른 모양 밖은 그리지 않는다
  assert.equal(at(got.px, 40, 46)[3], at(ref.data, 40, 46)[3]);
  assert.equal(at(got.px, 5, 66)[3], 0, '바탕의 지운 사각형(2,50 10×8 에 1.25배)은 투명하다');
  console.log(`  픽셀 견주기: 다른 픽셀(8 넘게 다름) ${off}개 / 6400, 가장 큰 차이 ${worst}`);
  assert.ok(off <= 6400 * 0.03, `가장자리 말고는 같다(다른 픽셀 ${off}개, 가장 큰 차이 ${worst})`);
  // 색조 90도: 빨강은 초록 쪽으로 돈다. 그 픽셀이 브라우저와 resvg 에서 같다
  const pt = (() => { const m = state.pieces[1].matrix; return [Math.round(m[0] * 12 + m[2] * 20 + m[4]), Math.round(m[1] * 12 + m[3] * 20 + m[5])]; })();
  const hueGot = at(got.px, pt[0], pt[1]);
  const hueRef = at(ref.data, pt[0], pt[1]);
  assert.ok(hueGot[1] > hueGot[0] && hueGot[3] === 255, `빨강이 색조 90도로 돌았다 ${hueGot}`);
  for (let k = 0; k < 4; k += 1) close(hueGot[k], hueRef[k], 3, `색조를 돌린 픽셀의 ${k}`);
  await shot('png-rich.png');
  // 화면이 스스로 얻은 그림 전체의 픽셀: 비슷한 색으로 그 색을 누르면 화면이 고른 곳의 주된 색을 알려 준다
  await tool('Similar colors');
  const before = callsOf('setPick').length;
  await clickDrawing(pt[0] + 0.5, pt[1] + 0.5);
  const pick = await nextPick(before, '비슷한 색으로 고름');
  assert.equal(pick.payload.how, 'wand');
  const hex = `#${hueRef.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  const near = (a, b) => [1, 3, 5].every((k) => Math.abs(parseInt(a.slice(k, k + 2), 16) - parseInt(b.slice(k, k + 2), 16)) <= 18);
  assert.ok(near(pick.payload.colors[0].color, hex), `화면이 읽은 주된 색 ${pick.payload.colors[0].color} 이 resvg 의 ${hex} 와 가깝다`);
  assert.deepEqual(pick.payload.under, ['pc2'], '그곳에 보이는 조각은 돌린 원이다');
  // 뜨는 칸의 [×] 와 [고르기] 메뉴의 [Deselect] 가 같은 이름이라 뜨는 칸 안에서 찾는다
  await clickButton('Deselect', `document.getElementById('talkBar')`);
});

await step('사각형 끌어 고르기: 끈 사각형이 { rect } 로 알려지고, 주된 색과 보이는 조각이 맞으며, 고른 곳이 그림 위에 겹쳐 보인다', async () => {
  state = halfScene();
  await changed();
  await tool('Rectangle');
  const before = callsOf('setPick').length;
  await dragDrawing([5, 5], [25, 15]);
  const p = await nextPick(before, '사각형으로 고름');
  assert.deepEqual(p.payload, { format: 'aic.png/selection-1', kind: 'area', where: { rect: [5, 5, 20, 10] }, region: null, unsaved: false, how: 'rect', box: [5, 5, 20, 10], pixels: 200, colors: [{ color: '#ff0000', share: 0.75 }, { color: '#0000ff', share: 0.25 }], under: ['pc1'] });
  assert.deepEqual(p.records, ['pc1']);
  assert.equal(p.base, tokens.get(events.filter((e) => e.event === 'rendered').at(-1).token), '그렸다고 알린 revision 이 기준이다');
  const over = await plugin(`(() => { const c = document.getElementById('selCanvas'); const x = c.getContext('2d'); const a = (px, py) => x.getImageData(px, py, 1, 1).data[3]; const ants = [...document.querySelectorAll('#overlay .ov-ants')]; const r = ants[0]?.getBoundingClientRect(); const p = document.getElementById('paper').getBoundingClientRect(); return { size: [c.width, c.height], inside: a(15, 10), edge: a(5, 5), out: a(30, 30), ants: ants.length, d: ants[0]?.getAttribute('d'), box: r ? { x: (r.left - p.left), y: (r.top - p.top), w: r.width, h: r.height, z: p.width / 40 } : null }; })()`);
  assert.deepEqual(over.size, [40, 40]);
  assert.ok(over.inside >= 30 && over.inside <= 45, `안은 아주 옅게 칠해 원래 색이 보인다(알파 ${over.inside})`);
  assert.equal(over.edge, over.inside, '가장자리 픽셀도 덮어 칠하지 않는다');
  assert.equal(over.out, 0);
  assert.equal(over.ants, 2, '가장자리 선(흰 선과 검은 점선)이 보인다');
  assert.equal(over.d, 'M5 5H25M5 15H25M5 5V15M25 5V15');
  for (const [k, v] of Object.entries({ x: 5, y: 5, w: 20, h: 10 })) close(over.box[k] / over.box.z, v, 0.2, `가장자리 선의 ${k}`);
  assert.match(await talkText(), /Selected: Rectangle 20×10, 200 pixels/);
  // 고르면 뜨는 칸은 그림 칸의 위쪽(아이콘 줄 바로 아래)에 뜨고, 고른 곳을 가리지 않는다(rawdev 2026-11-25 "가능하면 상단에 둬")
  const place = await plugin(`(() => { const t = document.getElementById('talkBar'); const b = t.getBoundingClientRect(); const w = document.getElementById('stageWrap').getBoundingClientRect(); const a = document.querySelector('#overlay .ov-ants').getBoundingClientRect(); return { at: t.getAttribute('data-at'), gapTop: b.top - w.top, barBottom: b.bottom, selTop: a.top }; })()`);
  assert.equal(place.at, 'top', '칸은 위에 뜬다');
  assert.ok(place.gapTop <= 12, `칸이 그림 칸의 맨 위에 붙어 있다(${place.gapTop})`);
  assert.ok(place.barBottom <= place.selTop, `칸이 고른 곳을 가리지 않는다(칸 아래 ${place.barBottom}, 고른 곳 위 ${place.selTop})`);
  await shot('png-rect.png');
});

await step('비슷한 색: 빨강을 누르면 왼쪽 반이 골라지고, Shift 로 더하고 Alt 로 빼며 뒤집는다', async () => {
  await tool('Similar colors');
  let before = callsOf('setPick').length;
  await clickDrawing(10.5, 20.5);
  let p = await nextPick(before, '빨강을 고름');
  assert.deepEqual({ box: p.payload.box, pixels: p.payload.pixels, how: p.payload.how, wand: p.payload.wand, where: p.payload.where, unsaved: p.payload.unsaved, colors: p.payload.colors }, { box: [0, 0, 20, 40], pixels: 800, how: 'wand', wand: { x: 10, y: 20, tolerance: 32, contiguous: true }, where: null, unsaved: true, colors: [{ color: '#ff0000', share: 1 }] });
  before = callsOf('setPick').length;
  await clickDrawing(30.5, 20.5, MOD.shift);
  p = await nextPick(before, 'Shift 로 파랑을 더함');
  assert.deepEqual([p.payload.how, p.payload.pixels], ['mixed', 1600]);
  await tool('Rectangle');
  before = callsOf('setPick').length;
  await dragDrawing([10, 10], [30, 30], MOD.alt);
  p = await nextPick(before, 'Alt 로 뺌');
  assert.deepEqual([p.payload.how, p.payload.pixels, p.payload.box], ['mixed', 1600 - 400, [0, 0, 40, 40]]);
  await clickButton('Select', `document.getElementById('bar')`);
  before = callsOf('setPick').length;
  await clickButton('Invert');
  p = await nextPick(before, '뒤집기');
  assert.deepEqual([p.payload.pixels, p.payload.box], [400, [10, 10, 20, 20]]);
  await clickButton('Select', `document.getElementById('bar')`);
});

let liftedId = null;
await step('떼어 내기: 비슷한 색으로 고른 곳은 고른 모양 PNG(검정에 알파, 감싸는 사각형 크기)로 piece.lift 를 보내고, 새 조각을 고른다', async () => {
  await tool('Similar colors');
  const before = callsOf('setPick').length;
  await clickDrawing(10.5, 20.5);
  await nextPick(before, '빨강을 고름');
  const n = callsOf('applyOperation').length;
  await clickButton('Lift');
  const op = (await waitFor(() => callsOf('applyOperation').length > n && lastCall('applyOperation'), 'piece.lift')).params;
  assert.equal(op.steps.length, 1);
  const { op: name, as, input } = op.steps[0];
  assert.equal(name, 'piece.lift');
  assert.equal(as, '$새조각');
  assert.deepEqual([input.from, input.cut, Object.keys(input.where)], ['pc1', true, ['mask']]);
  const mk = input.where.mask;
  assert.deepEqual([mk.x, mk.y, mk.w, mk.h], [0, 0, 20, 40]);
  const png = decodePng(Buffer.from(mk.data, 'base64'));
  assert.deepEqual([png.w, png.h], [20, 40]);
  let bad = 0;
  for (let i = 0; i < png.data.length; i += 4) if (png.data[i] || png.data[i + 1] || png.data[i + 2] || png.data[i + 3] !== 255) bad += 1;
  assert.equal(bad, 0, '모든 픽셀이 검정에 알파 255 다(브라우저가 만든 PNG)');
  liftedId = state.pieces[1].id;
  await waitFor(async () => (await talkText()).includes(`Piece ${liftedId}`) || (await talkText()).includes('뗀 조각'), '새 조각을 고름');
  assert.equal(await plugin(`document.querySelector('#bar [aria-label="Select piece"]').getAttribute('aria-pressed')`), 'true', '[Select piece] 로 바뀐다');
  await shot('png-lifted.png');
});

await step('조각 끌어 옮기기: 끄는 동안은 그 조각의 transform 만 바꾸고, 놓으면 piece.place 의 move 를 픽셀 단위로 보낸다', async () => {
  const z = (await paperNow()).zoom;
  const n = callsOf('applyOperation').length;
  let mid = null;
  await dragDrawing([10, 20], [20.2, 22.4], 0, async () => { mid = await plugin(`document.querySelector('#pieces [data-piece="${liftedId}"]').getAttribute('transform')`); });
  assert.equal(mid, 'translate(10 2)', `끄는 동안의 transform: ${mid}`);
  const op = (await waitFor(() => callsOf('applyOperation').length > n && lastCall('applyOperation'), 'piece.place')).params;
  assert.deepEqual(op.steps, [{ op: 'piece.place', input: { piece: liftedId, move: [10, 2] } }]);
  assert.ok(z > 0);
  await waitFor(() => plugin(`document.querySelector('#pieces [data-piece="${liftedId}"]')?.getAttribute('transform') === 'matrix(1 0 0 1 10 2)'`), '옮긴 조각을 다시 그림');
});

await step('조각 눌러 고르기: 지운 곳(투명)은 지나가고, 맨 위에 보이는 조각이 골라진다. Shift 로 여럿을 고른다', async () => {
  await clickDrawing(5, 20);
  await waitFor(async () => (await talkText()) === '', '지운 곳을 누르면 아무것도 고르지 않는다');
  await clickDrawing(25, 20);
  await waitFor(async () => /뗀 조각/.test(await talkText()), '옮긴 조각을 고름');
  await clickDrawing(35, 20, MOD.shift);
  await waitFor(async () => /2 pieces \(뗀 조각, 바탕\)/.test(await talkText()), '바탕을 더함');
  const marks = await plugin(`document.querySelectorAll('#overlay .ov-sel').length`);
  assert.equal(marks, 2, '고른 조각마다 테두리를 그린다');
  await shot('png-pieces.png');
});

await step('AI 에게 보내기: region.add(auto) 다음 그 변경을 그렸다는 rendered 다음 shareSelection 의 차례이고, 그 영역 id 로 보낸다', async () => {
  // 뗀 빨강을 (10, 2) 옮겼으므로 보이는 파랑은 오른쪽 열 칸과 맨 위 두 줄이다
  await tool('Similar colors');
  const before = callsOf('setPick').length;
  await clickDrawing(35.5, 20.5);
  await nextPick(before, '파랑을 고름');
  await setField('Message about this selection', '이 파란 곳을 더 밝게');
  const n0 = Math.max(0, ...calls.map((c) => c.n), ...events.map((e) => e.n ?? 0));
  await clickButton('Send to AI');
  const share = await waitFor(() => lastCall('shareSelection'), 'shareSelection');
  const seqs = [...calls, ...events].filter((x) => x.n > n0).sort((a, b) => a.n - b.n);
  const iAdd = seqs.findIndex((x) => x.method === 'applyOperation');
  const iRead = seqs.findIndex((x, i) => i > iAdd && x.method === 'readConcept' && !x.params?.targets);
  const iRend = seqs.findIndex((x, i) => i > iRead && x.event === 'rendered');
  const iShare = seqs.findIndex((x) => x.method === 'shareSelection');
  assert.ok(iAdd >= 0 && iAdd < iRead && iRead < iRend && iRend < iShare, `차례: ${seqs.map((x) => x.method ?? x.event).join(' > ')}`);
  assert.deepEqual(seqs[iAdd].params.steps.map((s) => [s.op, s.input.auto, Object.keys(s.input.where)]), [['region.add', true, ['mask']]]);
  const rg = state.regions.at(-1).id;
  assert.equal(tokens.get(seqs[iRend].token), share.params.base);
  assert.deepEqual({ ...share.params.payload, colors: undefined }, { format: 'aic.png/selection-1', kind: 'area', where: rg, region: rg, unsaved: false, how: 'wand', wand: { x: 35, y: 20, tolerance: 32, contiguous: true }, box: [20, 0, 20, 40], pixels: 10 * 40 + 10 * 2, colors: undefined, under: ['pc1'] });
  assert.deepEqual(share.params.records, [rg, 'pc1']);
  assert.equal(share.params.said, '이 파란 곳을 더 밝게');
  await waitFor(async () => /Sent to the AI \(selection sel1\)/.test(await talkText()), '보냈다고 보임');
  await shot('png-sent.png');
});

await step('오른쪽 칸: 조각 목록, 고른 조각의 값, 영역 목록, 그림 파일이 보이고 조절 막대를 놓으면 piece.adjust 를 보낸다', async () => {
  await clickButton('Pieces and info');
  await waitFor(() => plugin(`!document.getElementById('side').hidden`), '오른쪽 칸이 열림');
  await clickAt(await pluginPoint(`document.querySelector('#side [data-pick="${liftedId}"]')`, '목록의 뗀 조각'));
  await waitFor(() => plugin(`!!document.querySelector('[aria-label="Hue"]')`), '값이 보임');
  const text = await plugin(`document.getElementById('side').innerText`);
  assert.match(text, /Piece list \(2\)\n[\s\S]*뗀 조각[\s\S]*바탕/);
  assert.match(text, /Region list \(1\)/);
  assert.match(text, /Image files \(1\)/);
  const n = callsOf('applyOperation').length;
  // 조절 막대를 끈다(input 여러 번), 놓으면(change) 한 번 보낸다
  await plugin(`(() => { const e = document.querySelector('[aria-label="Brightness"]'); for (const v of ['1.1', '1.3', '1.5']) { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
  await sleep(200);
  assert.equal(callsOf('applyOperation').length, n, '끄는 동안은 보내지 않는다');
  assert.match(await plugin(`document.getElementById('pieceDefs').innerHTML`), /slope="1\.5"/, '미리 보이는 그림에 밝기가 든다');
  await plugin(`(() => { const e = document.querySelector('[aria-label="Brightness"]'); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const op = (await waitFor(() => callsOf('applyOperation').length > n && lastCall('applyOperation'), 'piece.adjust')).params;
  assert.deepEqual(op.steps, [{ op: 'piece.adjust', input: { piece: liftedId, brightness: 1.5 } }]);
  await shot('png-side.png');
  // 보내며 남긴 자동 영역(고른 모양 PNG)을 목록에서 고르면 그 PNG 를 받아 읽어 같은 곳을 고른다
  const rg = state.regions.at(-1).id;
  const before = callsOf('setPick').length;
  await clickAt(await pluginPoint(`[...document.querySelectorAll('#side [data-region="${rg}"] button')].find((b) => b.textContent === 'Select region')`, 'Select region'));
  const p = await nextPick(before, '영역을 고름');
  assert.deepEqual([p.payload.where, p.payload.region, p.payload.unsaved, p.payload.how, p.payload.pixels, p.payload.box], [rg, rg, false, 'mixed', 420, [20, 0, 20, 40]]);
});

await step('[그림 올리기]: 파일 고르기 창으로 고른 PNG 를 piece.add 로 올린다', async () => {
  const png = path.join(tmp, 'grad.png');
  fs.writeFileSync(png, GRAD_PNG);
  const c0 = choosers.length;
  const n = callsOf('applyOperation').length;
  await clickButton('Add picture');
  await chooseFile(png, c0);
  const op = (await waitFor(() => callsOf('applyOperation').length > n && lastCall('applyOperation'), 'piece.add')).params;
  assert.deepEqual(op.steps, [{ op: 'piece.add', as: '$올린조각', input: { image: { name: 'grad.png', data: GRAD_PNG.toString('base64') }, name: 'grad' } }]);
  await waitFor(() => plugin(`document.querySelectorAll('#pieces [data-piece]').length === 3`), '올린 조각을 그림');
  // 브라우저가 만든 WebP(무손실)를 고르면 화면이 PNG 로 바꿔 base64 로 올린다(작업의 파일이 없는 호스트)
  const webp = path.join(tmp, 'green dot.webp');
  fs.writeFileSync(webp, await browserPicture('image/webp', 1));
  assert.equal(fs.readFileSync(webp).toString('latin1', 8, 12), 'WEBP', '브라우저가 WebP 를 만들었다');
  const c1 = choosers.length;
  const n1 = callsOf('applyOperation').length;
  await clickButton('Add picture');
  await chooseFile(webp, c1);
  const op2 = (await waitFor(() => callsOf('applyOperation').length > n1 && lastCall('applyOperation'), 'WebP 를 바꾼 piece.add')).params;
  const img = op2.steps[0].input.image;
  assert.deepEqual([op2.steps[0].op, img.name, op2.steps[0].input.name], ['piece.add', 'green dot.png', 'green dot']);
  const made = decodePng(Buffer.from(img.data, 'base64'));
  assert.deepEqual([made.w, made.h], [24, 16], 'PNG 로 바뀌었다');
  const px = (x, y) => Array.from(made.data.slice((y * made.w + x) * 4, (y * made.w + x) * 4 + 4));
  for (const [got, want, what] of [[px(2, 2), [0, 170, 80, 255], '초록'], [px(20, 12), [250, 200, 0, 255], '노랑']]) close(Math.max(...got.map((v, i) => Math.abs(v - want[i]))), 0, 4, `WebP 의 ${what}`);
  assert.equal(await waitFor(async () => { const t = await toastText(); return /Converted/.test(t) ? t : null; }, '바꿨다는 알림'), 'Converted green dot.png to PNG and added it');
});

const perf = {};
await step('큰 그림(1254×1254, 수달 그림과 같은 크기): 받아 그리기, 비슷한 색 고르기, 고른 모양 PNG 만들기가 쓸 만한 시간에 끝난다', async () => {
  const N = 1254;
  const inCircle = (x, y, cx, cy, r) => (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r;
  // 위쪽 바탕에 잔무늬를 넣어 파일을 수달 그림(1.1MB)쯤으로 키운다. 원과 띠는 한 색이다
  let seed = 12345;
  const noise = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % 13 - 6; };
  const big = encodePng(N, N, pixelsOf(N, N, (x, y) => (inCircle(x, y, 400, 500, 300) ? [120, 80, 50, 255] : inCircle(x, y, 850, 700, 250) ? [60, 120, 200, 255] : y >= 1000 && y < 1150 && x >= 100 && x < 1100 ? [40, 160, 90, 255] : y < 330 ? [245 + noise(), 236 + noise(), 214 + noise(), 255] : [245, 236, 220, 255])));
  // 그림 파일 id 는 작업 안에서 다시 쓰이지 않는다(코어의 번호는 늘기만 한다). 화면은 받은 글을 id 로 지니므로 새 id 를 준다
  datas = { im90: big.toString('base64') };
  state = { ...empty(), canvas: { id: 'cv3', width: N, height: N, source: null }, images: [{ id: 'im90', name: 'big.png', width: N, height: N, bytes: big.length }], pieces: [makePiece('pc1', 'im90', [N, N], { name: '바탕' })] };
  perf.fileBytes = big.length;
  const r0 = rendered();
  let t = Date.now();
  pushes.push({ aic: 1, event: 'change', rev: null });
  await waitFor(() => rendered() > r0, '큰 그림의 rendered', 20000);
  perf.drawMs = Date.now() - t;
  await sleep(300);
  await tool('Similar colors');
  let before = callsOf('setPick').length;
  t = Date.now();
  await clickDrawing(400.5, 500.5);
  const p = (await waitFor(() => callsOf('setPick').length > before && lastCall('setPick'), '큰 그림에서 비슷한 색으로 고름', 20000)).params;
  perf.wandMs = Date.now() - t;
  const want = Math.PI * 300 * 300;
  await shot('png-big-wand.png');
  assert.ok(Math.abs(p.payload.pixels - want) / want < 0.01, `원 하나가 골라졌다(${p.payload.pixels} 픽셀, 누른 곳 ${JSON.stringify(p.payload.wand)}, 감싸는 사각형 ${p.payload.box}, 색 ${JSON.stringify(p.payload.colors)}, 보이는 조각 ${p.payload.under})`);
  assert.deepEqual(p.payload.colors[0], { color: '#785032', share: 1 });
  before = callsOf('applyOperation').length;
  t = Date.now();
  await clickButton('Lift');
  const op = (await waitFor(() => callsOf('applyOperation').length > before && lastCall('applyOperation'), '큰 그림에서 떼어 냄', 20000)).params;
  perf.liftMs = Date.now() - t;
  const mk = op.steps[0].input.where.mask;
  perf.maskChars = mk.data.length;
  assert.deepEqual([mk.x, mk.y, mk.w, mk.h], [100, 200, 600, 600]);
  await waitFor(() => plugin(`document.querySelectorAll('#pieces [data-piece]').length === 2`), '뗀 조각을 그림', 20000);
  await shot('png-big.png');
  console.log(`  큰 그림: ${JSON.stringify(perf)}`);
  for (const k of ['drawMs', 'wandMs', 'liftMs']) assert.ok(perf[k] < 6000, `${k} ${perf[k]}ms`);
});

await step('어두운 화면에서도 읽힌다', async () => {
  darkMode = true;
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  for (const s of sessions) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, s).catch(() => {});
  await sleep(300);
  assert.equal(await plugin(`getComputedStyle(document.body).backgroundColor`), 'rgb(25, 27, 30)');
  await tool('Rectangle');
  await dragDrawing([300, 300], [700, 900]);
  await sleep(200);
  await shot('png-dark.png');
  // 좁은 폭(700px): 오른쪽 칸이 그림 아래로 가고 옆으로 넘치지 않는다
  await send('Emulation.setDeviceMetricsOverride', { width: 700, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const narrow = await plugin(`(() => { const s = document.getElementById('stage').getBoundingClientRect(); const a = document.getElementById('side').getBoundingClientRect(); const t = document.getElementById('talkBar').getBoundingClientRect(); return { sideTop: a.top, stageBottom: s.bottom, stageTop: s.top, talkTop: t.top, talkBottom: t.bottom, scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, barH: document.getElementById('bar').getBoundingClientRect().height }; })()`);
  assert.ok(narrow.sideTop >= narrow.stageBottom, '좁으면 오른쪽 칸이 그림 아래로 간다');
  assert.ok(narrow.scrollW <= narrow.clientW, '옆으로 넘치지 않는다');
  assert.ok(narrow.talkTop >= narrow.stageTop && narrow.talkBottom <= narrow.stageBottom + 1, '뜨는 칸은 그림 칸 안에 있다');
  await shot('png-dark-700.png');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  darkMode = false;
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  for (const s of sessions) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, s).catch(() => {});
  await sleep(200);
});

await step('보기만 하는 화면: 고치는 버튼과 뜨는 칸과 파일 넣기를 숨기고, 그림과 확대와 고르기는 된다', async () => {
  capsNow = { ...capsNow, edit: false, conceptSelection: false, conceptPick: false };
  const r0 = rendered();
  await send('Page.reload');
  await waitFor(() => rendered() > r0, '다시 연 화면', 15000);
  await waitFor(() => plugin(`!document.querySelector('#bar span.cap[title^="This screen is view only"]').hidden`), '보기만 표시');
  const v = await plugin(`(() => ({ upload: document.querySelector('[aria-label="Add picture"]').hidden, text: document.getElementById('bar').innerText }))()`);
  assert.equal(v.upload, true);
  assert.match(v.text, /View only/);
  await tool('Rectangle');
  await dragDrawing([2, 2], [12, 12]);
  await sleep(200);
  assert.equal(await plugin(`document.getElementById('talkBar').hidden`), true, '고르기는 되지만 뜨는 칸은 없다');
  assert.ok((await plugin(`document.getElementById('selCanvas').getContext('2d').getImageData(6, 6, 1, 1).data[3]`)) > 0, '고른 곳은 보인다');
  const z0 = (await paperNow()).zoom;
  await clickButton('Zoom in');
  assert.ok((await paperNow()).zoom > z0, '확대는 된다');
  await shot('png-readonly.png');
  capsNow = { ...capsNow, edit: true, conceptSelection: true, conceptPick: true };
});

await step('한국어 화면: capabilities 의 language 가 ko 면 다시 연 화면의 위쪽 줄, 뜨는 칸, 화면 파일의 글이 한국어이고 html lang 이 ko 다', async () => {
  capsNow = { ...capsNow, language: 'ko' };
  const r0 = rendered();
  await send('Page.reload');
  await waitFor(() => rendered() > r0, '다시 연 화면', 15000);
  await waitFor(() => plugin(`document.documentElement.lang === 'ko' && !!document.querySelector('#bar [aria-label="사각형"]')`), '한국어 위쪽 줄');
  const v = await plugin(`(() => ({ title: document.title, stage: document.getElementById('stage').getAttribute('aria-label'), icons: [...document.querySelectorAll('#bar button.icon')].map((x) => x.getAttribute('aria-label')) }))()`);
  assert.equal(v.title, 'PNG 그림');
  assert.equal(v.stage, '그림');
  assert.deepEqual(v.icons, ['조각 고르기', '사각형', '타원', '둘러 그리기', '비슷한 색', '화면 이동', '표시 펜', '축소', '확대', '화면에 맞춤', '고른 조각 지우기(Delete)', '고르기', '그림 올리기', '처음부터 다시', '저장', '도구 설명', '조각과 정보']);
  await tool('사각형');
  await dragDrawing([2, 2], [12, 12]);
  const talk = await waitFor(async () => { const s = await talkText(); return /AI 에게 보내기/.test(s) ? s : null; }, '한국어 뜨는 칸');
  assert.match(talk, /고른 것: 사각형 10×10, 픽셀 100개/);
  assert.match(talk, /떼어 내기/);
  await shot('png-korean.png');
  await plugin(`(() => { document.getElementById('stage').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`);
  const { language, ...rest } = capsNow;
  capsNow = rest;
});

/** 플러그인 화면에 보이는 그림 SVG 를 그 크기의 canvas 에 그려 (x, y) 의 픽셀을 얻는다. */
const drawnPixel = (x, y) => plugin(`(async () => {
  const d = document.getElementById('drawing'); const vb = d.viewBox.baseVal;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + vb.width + '" height="' + vb.height + '" viewBox="0 0 ' + vb.width + ' ' + vb.height + '">' + d.innerHTML + '</svg>';
  const img = new Image();
  await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('그림을 열지 못함')); img.src = 'data:image/svg+xml;base64,' + btoa(svg); });
  await img.decode();
  const c = document.createElement('canvas'); c.width = vb.width; c.height = vb.height;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  return Array.from(g.getImageData(${x}, ${y}, 1, 1).data);
})()`);
const nearPixel = (got, want, eps, what) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= eps), `${what}: ${got} 와 ${want} 가 ${eps} 보다 더 다르다`);
const keyPress = async (key, code, vk) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk }); await sleep(150); };

await step('작업의 파일이 있는 호스트: [파일 고르기] 는 pickFile 의 JPEG 를 파일 id 로 보내고 readFile 로 받아 그리며, 놓은 WebP 는 PNG 로 바꿔 addFile 로 올린다. 큰 파일은 줄인 그림이다', async () => {
  state = null;
  datas = {};
  const t0 = Date.now();
  // 앞 단계가 실패해 한국어가 남아 있어도 영어 화면을 본다
  const { language: _l, ...plain } = capsNow;
  capsNow = { ...plain, files: { maxBytes: 1073741824, largeBytes: 10485760, addFile: true } };
  const r0 = rendered();
  await send('Page.reload');
  await waitFor(() => rendered() > r0, '다시 연 화면', 15000);
  const start = await waitFor(() => plugin(`(() => { const s = document.getElementById('startView'); return s.hidden ? null : s.innerText; })()`), '시작 화면');
  assert.match(start, /PNG, JPEG, GIF and WebP pictures, with the longest side up to 4096 pixels\. WebP goes in as PNG\./);
  // 사람이 고르는 창에서 JPEG 을 골랐다. 화면은 파일 칸을 열지 않고 호스트의 pickFile 을 부른다
  const jpeg = await browserPicture('image/jpeg', 0.95);
  pickNext = { ok: true, file: addWorkFile('photo.jpg', jpeg) };
  const c0 = choosers.length;
  const n0 = callsOf('applyOperation').length;
  await clickButton('Choose file');
  const op = (await waitFor(() => callsOf('applyOperation').length > n0 && lastCall('applyOperation'), 'canvas.start')).params;
  assert.deepEqual(lastCall('pickFile').params, { accept: ['image'] });
  assert.equal(choosers.length, c0, '화면의 파일 칸을 열지 않는다');
  assert.deepEqual(op.steps, [{ op: 'canvas.start', input: { image: { file: 'file-1', name: 'photo.jpg', width: 24, height: 16, mime: 'image/jpeg', bytes: jpeg.length }, reason: 'The person added the image file photo.jpg (24×16) on the screen' } }]);
  await waitFor(() => plugin(`(document.querySelector('#imageDefs image')?.getAttribute('href') ?? '').startsWith('data:image/jpeg;base64,')`), 'readFile 의 JPEG 로 그림');
  assert.deepEqual(callsOf('readFile').map((c) => c.params), [{ file: 'file-1', original: true }]);
  assert.equal(callsOf('readConcept').filter((c) => c.at >= t0 && c.params?.targets).length, 0, '파일 그림은 data: 범위로 받지 않는다');
  nearPixel(await drawnPixel(3, 8), [0, 170, 80, 255], 12, 'JPEG 의 초록');
  nearPixel(await drawnPixel(20, 8), [250, 200, 0, 255], 12, 'JPEG 의 노랑');
  // 파일 그림의 픽셀로 비슷한 색을 고른다
  await tool('Similar colors');
  const before = callsOf('setPick').length;
  await clickDrawing(3.5, 8.5);
  const pick = await nextPick(before, '비슷한 색');
  assert.ok(Math.abs(pick.payload.pixels - 12 * 16) <= 16, `초록 반쪽이 골라졌다(${pick.payload.pixels} 픽셀)`);
  await plugin(`(() => { document.getElementById('stage').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`);
  // 브라우저가 만든 WebP 를 그림 칸에 놓으면 PNG 로 바꿔 addFile 로 올리고 그 파일 id 로 조각을 올린다
  const webp = path.join(tmp, 'sticker.webp');
  fs.writeFileSync(webp, await browserPicture('image/webp', 1));
  const n1 = callsOf('applyOperation').length;
  const at = await toPage(12, 8);
  for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data: { items: [], files: [webp], dragOperationsMask: 1 } });
  const add = (await waitFor(() => callsOf('applyOperation').length > n1 && lastCall('applyOperation'), '놓은 WebP 의 piece.add')).params;
  const up = lastCall('addFile').params;
  assert.equal(up.name, 'sticker.png');
  assert.equal(up.blob, false, '바꾼 PNG 는 typed array 로 올린다');
  assert.deepEqual([...Buffer.from(up.data64, 'base64').subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], '올린 것은 PNG 다');
  assert.deepEqual(add.steps[0].input.image, { file: 'file-2', name: 'sticker.png', width: 24, height: 16, mime: 'image/png', bytes: Buffer.from(up.data64, 'base64').length });
  assert.equal(await waitFor(async () => { const t = await toastText(); return /Converted/.test(t) ? t : null; }, '바꿨다는 알림'), 'Converted sticker.png to PNG and added it');
  // 놓은 JPEG 은 바꾸지 않고 그 파일(Blob) 그대로 올린다
  const jpgPath = path.join(tmp, 'again.jpg');
  fs.writeFileSync(jpgPath, jpeg);
  const n2 = callsOf('addFile').length;
  for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data: { items: [], files: [jpgPath], dragOperationsMask: 1 } });
  const up2 = (await waitFor(() => callsOf('addFile').length > n2 && lastCall('addFile'), '놓은 JPEG 의 addFile')).params;
  assert.deepEqual([up2.name, up2.blob, Buffer.from(up2.data64, 'base64').equals(jpeg)], ['again.jpg', true, true]);
  await waitFor(() => plugin(`document.querySelectorAll('#pieces [data-piece]').length === 3`), '올린 조각 둘을 그림');
  // 큰 파일: 원본을 주지 않으면 줄인 그림으로 그리고 위쪽 줄에 알린다
  workFiles.get('file-1').large = true;
  workFiles.get('file-1').reduced = encodePng(24, 16, pixelsOf(24, 16, (x) => (x < 12 ? [0, 170, 80, 255] : [250, 200, 0, 255])));
  const r1 = rendered();
  const t1 = Date.now();
  await send('Page.reload');
  await waitFor(() => rendered() > r1, '다시 연 화면', 15000);
  await waitFor(() => plugin(`!document.querySelector('#bar span.cap[title^="Large picture files"]').hidden`), '줄인 그림의 알림');
  assert.match(await plugin(`document.getElementById('bar').innerText`), /Reduced picture/);
  assert.deepEqual(callsOf('readFile').filter((c) => c.at >= t1 && c.params.file === 'file-1').map((c) => c.params), [{ file: 'file-1', original: true }, { file: 'file-1' }], '원본을 청하고 거절되면 줄인 그림을 청한다');
  nearPixel(await drawnPixel(3, 8), [0, 170, 80, 255], 2, '줄인 그림의 초록');
  await shot('png-work-files.png');
  workFiles.get('file-1').large = false;
});

await step('mark pen: real drags and clicks draw marks on their own layer, the marks go with setPick and shareSelection, stay on the picture place when zooming, and send no operation', async () => {
  const ops0 = callsOf('applyOperation').length;
  const picks0 = callsOf('setPick').length;
  const layerMarks = () => plugin(`document.querySelectorAll('[data-mark-pen="layer"] [data-mark]').length`);
  await clickButton('Mark pen');
  await waitFor(() => plugin(`document.querySelector('[data-mark-pen="layer"]').getAttribute('data-on') === 'true' && !document.querySelector('[data-mark-pen="panel"]').hidden`), 'the pen is on and its window is open');
  assert.equal(await plugin(`document.querySelectorAll('.mp-swatch').length`), 30);
  await clickButton('blue');
  await shot('png-mark-pen-window.png');
  // a pen stroke with one corner. The presses go to the pen's layer, not to the picture's tools
  const a = await toPage(2, 2);
  const b = await toPage(20, 2);
  const c = await toPage(20, 14);
  const lerp = (p, q, k) => ({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k });
  await mouse('mouseMoved', a, { buttons: 0 });
  await mouse('mousePressed', a);
  for (let i = 1; i <= 10; i += 1) await mouse('mouseMoved', lerp(a, b, i / 10));
  for (let i = 1; i <= 10; i += 1) await mouse('mouseMoved', lerp(b, c, i / 10));
  await mouse('mouseReleased', c);
  await sleep(150);
  const pick = await nextPick(picks0, 'setPick with the mark');
  await shot('png-mark-pen-stroke.png');
  const m = pick.payload.marks[0];
  assert.deepEqual([pick.payload.kind, m.kind, m.color, m.colorName, m.closed], ['marks', 'pen', '#1971c2', 'blue', false]);
  assert.ok(m.points.length >= 3 && m.points.length <= 6, `the corner is kept and the straight runs are reduced: ${JSON.stringify(m.points)}`);
  close(m.points[0][0], 2, 0.6, 'start x');
  close(m.points.at(-1)[1], 14, 0.6, 'end y');
  assert.ok(m.over?.pieces?.length > 0, 'the pieces under the mark go with it');
  // drawing folded the small window away; the pen button opens it again while the pen stays on
  assert.equal(await plugin(`document.querySelector('[data-mark-pen="panel"]').hidden`), true, 'the window folded away when drawing started');
  await clickButton('Mark pen');
  await waitFor(() => plugin(`!document.querySelector('[data-mark-pen="panel"]').hidden && document.querySelector('[data-mark-pen="layer"]').getAttribute('data-on') === 'true'`), 'the window again, the pen still on');
  // lines: two clicks and Esc drop the line being drawn; three clicks and Enter make the second mark
  await clickButton('Lines');
  await clickDrawing(2, 8);
  await clickDrawing(10, 8);
  await keyPress('Escape', 'Escape', 27);
  assert.equal(await layerMarks(), 1, 'Esc dropped only the line being drawn');
  assert.equal(await plugin(`document.querySelector('[data-mark-pen="layer"]').getAttribute('data-on')`), 'true', 'the pen is still on');
  await clickDrawing(2, 8);
  await clickDrawing(10, 8);
  await clickDrawing(10, 12);
  await keyPress('Enter', 'Enter', 13);
  await waitFor(async () => (await layerMarks()) === 2, 'the second mark');
  // the mark sits on the same picture place before and after zooming
  const drawnBox = () => plugin(`(() => { const r = document.querySelector('[data-mark="2"] [data-mark-line]').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const wanted = async () => { const p = await paperNow(); return { x: p.left + 2 * p.zoom, y: p.top + 8 * p.zoom, w: 8 * p.zoom, h: 4 * p.zoom }; };
  const same = async (what) => { const [g, w] = [await drawnBox(), await wanted()]; for (const k of ['x', 'y', 'w', 'h']) close(g[k], w[k], 2, `${what} ${k}`); };
  await same('before zooming');
  const z0 = (await paperNow()).zoom;
  await clickButton('Zoom in');
  await clickButton('Zoom in');
  await sleep(200);
  assert.ok((await paperNow()).zoom > z0);
  await same('after zooming');
  await shot('png-mark-pen.png');
  // Esc turns the pen off; the message box shows the marks and sends them
  await keyPress('Escape', 'Escape', 27);
  const talk = await waitFor(async () => { const s = await talkText(); return /2 marks/.test(s) ? s : null; }, 'the message box with the marks');
  assert.match(talk, /2 marks: 1 blue, 2 blue/);
  const s0 = callsOf('shareSelection').length;
  await clickButton('Send to AI', `document.getElementById('talkBar')`);
  const share = (await waitFor(() => callsOf('shareSelection').length > s0 && lastCall('shareSelection'), 'shareSelection')).params;
  assert.deepEqual([share.payload.kind, share.payload.marks.length], ['marks', 2]);
  await shot('png-mark-pen-sent.png');
  assert.equal(callsOf('applyOperation').length, ops0, 'drawing and sending marks sent no operation');
  await clickButton('Clear marks', `document.getElementById('talkBar')`);
  await waitFor(async () => (await layerMarks()) === 0, 'marks cleared');
});

await step('조각 지우기와 처음부터 다시: 조각을 누르고 Delete 를 누르면 piece.remove 를 보내고, [처음부터 다시] 는 두 번 눌러야 canvas.clear 를 보낸다', async () => {
  await tool('Select piece');
  await clickDrawing(20.5, 8.5);
  await waitFor(() => plugin(`!document.querySelector('[aria-label="Delete selected pieces (Delete)"]').hidden`), '위쪽 줄의 지우기 버튼');
  const picked = await plugin(`[...document.querySelectorAll('#talkBar b')].map((x) => x.textContent).join(' ')`);
  const n0 = callsOf('applyOperation').length;
  await keyPress('Delete', 'Delete', 46);
  const op = (await waitFor(() => callsOf('applyOperation').length > n0 && lastCall('applyOperation'), 'Delete 로 지움')).params;
  assert.equal(op.steps.length, 1, picked);
  assert.equal(op.steps[0].op, 'piece.remove');
  assert.match(await waitFor(async () => { const t = await toastText(); return /^Deleted/.test(t) ? t : null; }, '지웠다는 알림'), /^Deleted /);
  await waitFor(() => plugin(`document.querySelector('[aria-label="Delete selected pieces (Delete)"]').hidden`), '지운 뒤에는 버튼을 숨긴다');
  // 처음부터 다시: 첫 누름은 묻기만 한다
  const n1 = callsOf('applyOperation').length;
  await clickButton('Start over');
  await waitFor(() => plugin(`!document.querySelector('[aria-label="Start over menu"]').hidden`), '묻는 칸');
  assert.match(await plugin(`document.querySelector('[aria-label="Start over menu"]').innerText`), /Start over\? This removes the whole picture/);
  await sleep(300);
  assert.equal(callsOf('applyOperation').length, n1, '첫 누름은 보내지 않는다');
  await clickButton('Yes, start over');
  const clear = (await waitFor(() => callsOf('applyOperation').length > n1 && lastCall('applyOperation'), 'canvas.clear')).params;
  assert.deepEqual(clear.steps, [{ op: 'canvas.clear', input: { reason: 'The person chose to start over on the screen' } }]);
  await waitFor(() => plugin(`!document.getElementById('startView').hidden && !!document.getElementById('drop') && document.getElementById('main').hidden`), '그림이 없을 때의 큰 칸');
  await shot('png-start-over.png');
  const { files, ...rest } = capsNow;
  capsNow = rest;
});

for (const r of results) console.log(r);
if (problems.length) { console.log(`브라우저 오류 ${problems.length}개:\n${problems.join('\n')}`); process.exitCode = 1; }
// 브라우저에게 스스로 끝내라고 먼저 말한다. Windows 에서는 kill 만으로 Edge 가 남아, 다음 실행이 같은 포트의 옛 브라우저에 붙어 단계가 어긋난다
await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]);
ws.close();
browser.kill();
server.close();
setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} process.exit(process.exitCode ?? 0); }, 400);
