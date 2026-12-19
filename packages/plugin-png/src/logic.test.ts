// PNG 그림의 조작, 거절, 한도, 임시 이름, 검사, 읽기, 선택 설명, 출력(docs/ko/plugins/png-editing.md 3절에서 8절).
// 조작과 읽기는 실제 코어 엔진과 격리 실행기(QuickJS)에 올려 돌린다. 그린 결과는 시험이 zlib 로 만든 PNG 를 넣고 renderOutput 의
// SVG 를 resvg 로 그려 픽셀을 본다(코어의 PNG 저장과 read_image 가 같은 resvg 를 쓴다).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { checkDeterministic, type StateSnapshot, type WorkFileFacts } from '@aic/plugin-sdk';
import type { RecordValue } from '@aic/protocol';
import { pluginSnapshot } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { encodeGif, encodeJpeg } from '../../../tests/fixtures/image-encode.ts';
import { decodePng } from '../../../tests/fixtures/png-decode.ts';
import { pngPlugin, pluginDir } from './load.ts';
import type { PngSelection, ScreenData } from './logic.ts';
import { SAMPLES } from './samples.ts';
import { maskKey, MAX_DATA_CHARS, pngHead } from './shapes.ts';

const { Resvg } = await import('@resvg/resvg-js');

// --- 도우미 ---

type Rgba = [number, number, number, number];

/** 8비트 RGBA PNG 를 만든다. at 이 null 이면 투명하다. */
function makePng(width: number, height: number, at: (x: number, y: number) => Rgba | null, level = 9): Buffer {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const c = at(x, y);
      if (c) raw.set(c, y * (width * 4 + 1) + 1 + x * 4);
    }
  }
  return pngOf(width, height, raw, level);
}

function pngOf(width: number, height: number, raw: Buffer, level = 9): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level })), chunk('IEND', Buffer.alloc(0))]);
}

const RED: Rgba = [255, 0, 0, 255];
const BLUE: Rgba = [0, 0, 255, 255];
const GREEN: Rgba = [0, 160, 0, 255];
/** 40×40, 왼쪽 절반(x < 20) 빨강, 오른쪽 절반 파랑. */
const HALVES = makePng(40, 40, (x) => (x < 20 ? RED : BLUE)).toString('base64');
const HALVES_BYTES = Buffer.from(HALVES, 'base64').length;
const TINY = (c: Rgba = GREEN) => makePng(2, 2, () => c).toString('base64');
/** 고른 모양 PNG: 검정에 알파. pick 이 참인 픽셀만 고른다. */
const maskPng = (w: number, h: number, pick: (x: number, y: number) => boolean) => makePng(w, h, (x, y) => (pick(x, y) ? [0, 0, 0, 255] : null)).toString('base64');

const snap = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
// SDK 의 PluginLogic 밖 함수라 이름을 바꿔 부른다
const callExtra = (method: string, args: unknown[]) => runner.call(pngPlugin, method as 'describe', args as []) as any;
const content = async (w: World, id: string) => (await snap(w)).records[id]?.content as Record<string, any> | undefined;
const aiText = async (w: World, scope?: string | string[]) =>
  (await w.reads.readConcept(w.ai, scope === undefined ? null : Array.isArray(scope) ? { targets: scope } : { target: scope })).text.replace(/ \*/g, '');
const screen = async (w: World) => (await w.reads.readConcept(w.ai, null, null, { forScreen: true })).body as ScreenData;
type Step = { op: string; as?: string; input?: Record<string, unknown> };

// 새 그림은 base64 로 받지 않고 작업의 파일로만 받는다(0.3.0, rawdev 2026-11-30). 시험의 조작에 적은 image { name, data } 는 같은 PNG
// 바이트를 실제 코어에 작업의 파일로 넣고 { file, name } 으로 바꿔 보낸다(filed). 넣은 바이트는 world 마다 파일 id 로 기억해 두고,
// 그린 결과의 asset:<그림 파일 id> 자리에 넣어 resvg 로 그린다(drawn).
const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-png-logic-'));
after(() => fs.rmSync(fileDir, { recursive: true, force: true }));
let fileCount = 0;
const workFiles = new WeakMap<World, { files: WorkFiles; bytes: Map<string, { mediaType: string; bytes: Buffer }> }>();

/** 바이트를 그 world 의 작업의 파일로 넣는다. 같은 바이트가 이미 있으면 코어가 그 파일을 돌려준다. */
async function addPicture(w: World, bytes: Buffer, name: string) {
  let k = workFiles.get(w);
  if (!k) workFiles.set(w, (k = { files: new WorkFiles(w.engine, w.reads), bytes: new Map() }));
  fileCount += 1;
  const p = path.join(fileDir, `${fileCount}.bin`);
  fs.writeFileSync(p, bytes);
  const f = (await k.files.add(w.ai, p, name)).file;
  k.bytes.set(f.id, { mediaType: f.mediaType, bytes });
  return f;
}

/** 조작의 image { name, data } 를 같은 바이트의 작업의 파일 { file, name } 으로 바꾼다. 이름을 빼면 작업의 파일 이름이 picture.png 다. */
async function filed(w: World, steps: Step[]): Promise<Step[]> {
  const out: Step[] = [];
  for (const s of steps) {
    const img = s.input?.image as { name?: string; data?: unknown } | undefined;
    if (!img || typeof img !== 'object' || 'file' in img || typeof img.data !== 'string') {
      out.push(s);
      continue;
    }
    const f = await addPicture(w, Buffer.from(img.data, 'base64'), img.name ?? 'picture.png');
    out.push({ ...s, input: { ...s.input, image: { file: f.id, ...(img.name !== undefined ? { name: img.name } : {}) } } });
  }
  return out;
}

const send = async (w: World, steps: Step[]) => w.apply(w.ai, await w.latest(), await filed(w, steps));
/** 바꾸지 않고 그대로 보낸다. base64 입력을 거절하는지 볼 때 쓴다. */
const sendAsIs = async (w: World, steps: Step[]) => w.apply(w.ai, await w.latest(), steps);

async function started(input: Record<string, unknown> = { image: { name: 'halves.png', data: HALVES } }) {
  const w = await world('sqlite::memory:', [pngPlugin]);
  const r = ok(await w.apply(w.ai, w.first, await filed(w, [{ op: 'canvas.start', input }])));
  return { w, r };
}

/** 지금 상태를 renderOutput 으로 그려 픽셀을 읽는다. 파일 그림의 asset: 자리에는 시험이 넣은 그 파일의 바이트를 넣는다. */
async function drawn(w: World) {
  const out = callExtra('renderOutput', [await snap(w), { format: 'svg', revision: 'h1' }]);
  assert.equal(out.ok, true, JSON.stringify(out));
  let svg = out.content as string;
  for (const a of (out.assets ?? []) as Array<{ key: string; file: string }>) {
    const f = workFiles.get(w)?.bytes.get(a.file);
    assert.ok(f, `${a.file} 는 시험이 넣은 작업의 파일이다`);
    const parts = svg.split(`href="asset:${a.key}"`);
    assert.equal(parts.length, 2, `asset:${a.key} 자리가 SVG 에 한 번 있다`);
    svg = parts.join(`href="data:${f.mediaType};base64,${f.bytes.toString('base64')}"`);
  }
  assert.doesNotMatch(svg, /href="asset:/, '바꾸지 않은 asset: 자리가 없다');
  const img = new Resvg(svg, { font: { loadSystemFonts: false }, logLevel: 'off' }).render();
  const px = img.pixels;
  return {
    svg,
    width: img.width,
    height: img.height,
    at: (x: number, y: number): Rgba => {
      const i = (y * img.width + x) * 4;
      return [px[i], px[i + 1], px[i + 2], px[i + 3]];
    },
  };
}
const isRed = (c: Rgba) => c[0] > 240 && c[1] < 15 && c[2] < 15 && c[3] > 240;
const isBlue = (c: Rgba) => c[0] < 15 && c[1] < 15 && c[2] > 240 && c[3] > 240;
const isClear = (c: Rgba) => c[3] === 0;
const see = (d: { at: (x: number, y: number) => Rgba }, x: number, y: number, want: (c: Rgba) => boolean, what: string) => assert.ok(want(d.at(x, y)), `(${x}, ${y}) 는 ${what} 여야 하는데 ${JSON.stringify(d.at(x, y))} 다`);

// --- 계약과 안내 ---

test('manifest, describe, 계약의 나머지 함수', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
  const d = runner.call(pngPlugin, 'describe', []);
  assert.equal(manifest.id, 'aic.png');
  assert.equal(d.id, manifest.id);
  assert.equal(d.version, manifest.version);
  assert.equal(manifest.version, '0.3.3');
  assert.equal(manifest.dataVersion, 1);
  assert.equal(manifest.protocol, '0.1');
  assert.equal(manifest.title, 'PNG Image');
  assert.equal(d.title, 'PNG Image');
  assert.equal(manifest.logic, 'dist/logic.js');
  assert.equal(manifest.ui, 'ui/index.html');
  assert.deepEqual(d.operations.map((o) => o.op), [
    'canvas.start',
    'canvas.clear',
    'canvas.crop',
    'piece.add',
    'piece.lift',
    'piece.erase',
    'piece.unerase',
    'piece.place',
    'piece.adjust',
    'piece.set',
    'piece.order',
    'piece.remove',
    'image.toFile',
    'region.add',
    'region.set',
    'region.remove',
  ]);
  // 사람과 AI 가 읽는 글에는 줄표와 가운뎃점과 쓰지 않기로 한 말을 넣지 않는다
  const prose = JSON.stringify({ d, about: manifest.about, examples: manifest.examples });
  assert.doesNotMatch(prose, /[—·]|단추|좌표|레이어|마스크/);
  assert.doesNotMatch(manifest.about, /piece\.|canvas\.|region\.|pc\d|rg\d|im\d/, 'about 에는 조작 이름과 id 모양을 적지 않는다');
  for (const k of ['read_image', 'read_concept', 'default size', 'Pictures do not show ids', 'read_selection', 'piece.lift', 'cut: false', 'add_file', 'drop it onto the screen', 'canvas.clear', 'section', 'Never put a picture in as base64 text']) assert.ok(d.aiGuide.includes(k), `aiGuide 에 ${k} 가 있다`);
  // 그림은 파일로만 받는다고 조작의 설명에도 적는다(0.3.0)
  for (const op of ['canvas.start', 'piece.add']) assert.match(JSON.stringify(d.operations.find((o) => o.op === op)!.input), /Base64 text is not accepted/, op);
  // 플러그인의 안내 글은 영어로 쓴다(rawdev 2026-11-25). describe 전체와 내장 샘플의 이름과 설명에 한글이 없다
  assert.doesNotMatch(JSON.stringify(d), /[가-힣]/, 'describe 의 글은 영어다');
  for (const s of SAMPLES) assert.doesNotMatch(`${s.title} ${s.about}`, /[가-힣]/, `샘플 ${s.id} 의 이름과 설명은 영어다`);
  const w = await world('sqlite::memory:', [pngPlugin]);
  const s = await snap(w);
  assert.equal((runner.call(pngPlugin, 'prepareGeneration', [s, { targets: null }, 'text']) as { error?: string }).error, 'UNSUPPORTED_CAPABILITY');
  assert.deepEqual(runner.call(pngPlugin, 'interpretSelection', [s, { text: '잎', targets: [] }]), { candidates: [] });
  assert.deepEqual(runner.call(pngPlugin, 'initialize', [{}, { tempNames: [], stepIndex: 0 }]), []);
});

test('describe 의 예는 그대로 보내면 샘플에서 통과한다', async () => {
  const d = runner.call(pngPlugin, 'describe', []);
  for (const o of d.operations) {
    if (!o.example) continue;
    if (o.op === 'canvas.start') {
      const w = await world('sqlite::memory:', [pngPlugin]);
      ok(await w.apply(w.ai, w.first, o.example as Array<{ op: string; input: Record<string, unknown> }>));
      continue;
    }
    const { w } = await started({ sample: 'apple' });
    // 예가 가리키는 pc2 를 다른 예의 곳과 겹치지 않는 왼쪽 아래 구석에 만들어 둔다
    ok(await send(w, [{ op: 'piece.lift', input: { where: { rect: [0, 58, 6, 6] }, cut: false, name: '구석' } }]));
    ok(await send(w, o.example as Array<{ op: string; input: Record<string, unknown> }>));
  }
});

// --- 그림 파일 검사(4절) ---

test('PNG 머리 읽기: 너비와 높이, 바이트, 거절하는 파일', () => {
  assert.deepEqual(pngHead(HALVES, 'x', 1e7), { width: 40, height: 40, bytes: Buffer.from(HALVES, 'base64').length });
  const head = (b: Buffer) => () => pngHead(b.toString('base64'), 'x', 1e7);
  assert.throws(head(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1])), /Only PNG files are accepted \(x is a JPEG file\)/);
  assert.throws(head(Buffer.from('GIF89a........................')), /is a GIF file/);
  assert.throws(head(Buffer.from('RIFF....WEBPVP8 ....................')), /is a WebP file/);
  assert.throws(head(Buffer.from('hello, this is not a png file at all')), /does not start with the PNG signature/);
  // IHDR 의 CRC 가 틀리면 깨진 파일이다
  const broken = Buffer.from(HALVES, 'base64');
  broken[20] ^= 1;
  assert.throws(head(broken), /Could not read the PNG header \(IHDR\)/);
  // 너비와 높이의 한도
  const wide = pngOf(5000, 1, Buffer.alloc(5000 * 4 + 1), 1);
  assert.throws(head(wide), /1 to 4096 pixels \(x is 5000×1\)/);
  // 4MB 를 넘는 파일
  const huge = Buffer.concat([Buffer.from(HALVES, 'base64'), Buffer.alloc(4194305 - Buffer.from(HALVES, 'base64').length)]);
  assert.throws(head(huge), /up to 4MB, 4194304 bytes\. The file received is 4194305 bytes/);
  assert.doesNotThrow(head(huge.subarray(0, 4194304)));
  // base64 가 아닌 글
  assert.throws(() => pngHead(`data:image/png;base64,${HALVES}`, 'x', 1e7), /Remove the data: prefix/);
  assert.throws(() => pngHead(`${HALVES.slice(0, 40)}\n${HALVES.slice(40)}`, 'x', 1e7), /only base64 characters/);
  assert.throws(() => pngHead(`${HALVES.slice(0, 40)}=A${HALVES.slice(42)}`, 'x', 1e7), /may appear only at the end/);
  assert.throws(() => pngHead(HALVES, 'x', 100), /longer than 100 characters/);
  assert.throws(() => pngHead(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]).toString('base64'), 'x', 1e7), /too short/);
  // 고른 모양의 이름은 FNV-1a 32비트와 글자 수다
  assert.equal(maskKey(''), 'mk811c9dc5-0');
  assert.equal(maskKey('a'), 'mke40c292c-1');
  assert.match(maskKey(HALVES), new RegExp(`^mk[0-9a-f]{8}-${HALVES.length.toString(36)}$`));
});

test('내장 샘플 사과: 같은 검사를 지나 시작되고 면마다 한 가지 색이다', async () => {
  assert.deepEqual(SAMPLES.map((s) => s.id), ['apple']);
  assert.deepEqual(pngHead(SAMPLES[0].data, 'sample', 1e7), { width: 64, height: 64, bytes: Buffer.from(SAMPLES[0].data, 'base64').length });
  const { w, r } = await started({ sample: 'apple', reason: '샘플을 써 보려고' });
  assert.equal(r.summary, `Started canvas (cv1): sample apple (Apple), 64×64, ${pngHead(SAMPLES[0].data, 's', 1e7).bytes} bytes. Made image file im1 and the first piece pc1, which shows the whole picture. Reason: 샘플을 써 보려고.`);
  assert.deepEqual(await content(w, 'cv1'), { width: 64, height: 64, source: { sample: 'apple', title: 'Apple' }, reason: '샘플을 써 보려고' });
  assert.equal((await content(w, 'pc1'))!.name, 'Apple');
  const d = await drawn(w);
  assert.deepEqual(d.at(2, 2), [0, 0, 0, 0], '바탕은 투명하다');
  assert.deepEqual(d.at(32, 45).slice(0, 3), [0xd6, 0x28, 0x28], '몸통');
  assert.deepEqual(d.at(41, 15).slice(0, 3), [0x3a, 0x9d, 0x23], '잎');
  assert.deepEqual(d.at(31, 12).slice(0, 3), [0x7f, 0x4f, 0x24], '꼭지');
  assert.deepEqual(d.at(20, 33).slice(0, 3), [0xff, 0x9e, 0x9e], '빛');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

// --- 조작 ---

test('canvas.start: 그림 파일, 샘플, 빈 그림판과 거절', async () => {
  const { w, r } = await started({ image: { name: 'halves.png', data: HALVES }, reason: '두 색을 나눠 보려고' });
  assert.equal(r.summary, `Started canvas (cv1): image file "halves.png", PNG 40×40, ${HALVES_BYTES} bytes, work file file-1. Made image file im1 and the first piece pc1, which shows the whole picture. Reason: 두 색을 나눠 보려고.`);
  // 그림 파일 record 에는 바이트가 아니라 작업의 파일 id 와 코어의 사실에서 얻은 크기와 바이트 수가 있다
  assert.deepEqual(await content(w, 'im1'), { name: 'halves.png', mime: 'image/png', width: 40, height: 40, bytes: HALVES_BYTES, file: 'file-1' });
  assert.deepEqual(await content(w, 'pc1'), {
    name: 'halves',
    image: 'im1',
    order: (await content(w, 'pc1'))!.order,
    hidden: false,
    place: { move: [0, 0], rotate: 0, scale: [1, 1], pivot: null },
    clip: [],
    holes: [],
    adjust: { hue: 0, saturate: 1, brightness: 1, tint: null, opacity: 1 },
    from: null,
  });
  // 그림판은 하나다
  assert.match(fail(await send(w, [{ op: 'canvas.start', input: { sample: 'apple' } }]), 'INVALID_STATE').summary, /There is only one canvas\. cv1 already exists at 40×40/);

  const blank = await world('sqlite::memory:', [pngPlugin]);
  const f = async (input: Record<string, unknown>, code = 'INVALID_INPUT', as?: string) => fail(await blank.apply(blank.ai, blank.first, [{ op: 'canvas.start', ...(as ? { as } : {}), input }]), code).summary;
  assert.match(await f({}), /Give only one of image \(an image file\), sample \(built-in sample: apple\), or width and height \(an empty canvas\)/);
  assert.match(await f({ sample: 'apple', width: 10, height: 10 }), /Give only one of/);
  assert.match(await f({ sample: 'pear' }, 'TARGET_NOT_FOUND'), /Available samples: apple/);
  assert.match(await f({ width: 0, height: 10 }), /whole number from 1 to 4096/);
  assert.match(await f({ width: 10.5, height: 10 }), /whole number/);
  assert.match(await f({ width: 10 }), /give height as/);
  assert.match(await f({ size: 10 }), /Unknown fields for canvas\.start: size\. Accepted fields: image, sample, width, height, reason/);
  const IMAGE_HELP = 'image is { "file": a work file id such as file-3, "width", "height", "mime" } for a picture file added with add_file or on the screen';
  assert.equal(await f({ image: HALVES }), IMAGE_HELP);
  assert.equal(await f({ image: { name: 'a.png' } }), IMAGE_HELP, 'file 도 data 도 없는 객체');
  assert.equal(await f({ image: [] }), IMAGE_HELP);
  // 새 그림은 base64 로 받지 않는다(0.3.0). 다른 칸이 더 있어도 같은 까닭으로 거절한다
  const BASE64_NO = /^Pictures are no longer accepted as base64 text \(image \{ name, data \}\)\. Save the picture as a file, add it with the add_file tool \(an absolute path\) and give image \{ "file": its id \}\. If there is no add_file tool, ask the person to drop the picture onto the screen\./;
  assert.match(await f({ image: { name: 'a.png', data: HALVES } }), BASE64_NO);
  assert.match(await f({ image: { data: HALVES } }), BASE64_NO);
  assert.match(await f({ image: { name: 'a.png', data: HALVES, width: 40 } }), BASE64_NO);
  // 이름의 검사는 파일 모양에도 그대로다(사실이 없는 file-7 이라 크기는 입력에서 받는다)
  assert.match(await f({ image: { file: 'file-7', width: 4, height: 4, name: 'a\nb.png' } }), /image\.name \(file name\) must not contain line breaks or control characters/);
  assert.match(await f({ image: { file: 'file-7', width: 4, height: 4, name: '$이름' } }, 'INVALID_INPUT', '$이름'), /"\$이름" is the same as a temporary name in this request/);
  // 빈 그림판도 시작된다
  const r2 = ok(await blank.apply(blank.ai, blank.first, [{ op: 'canvas.start', input: { width: 300, height: 200 } }]));
  assert.equal(r2.summary, 'Started canvas (cv1): empty canvas 300×200.');
  assert.deepEqual(await content(blank, 'cv1'), { width: 300, height: 200, source: null, reason: '' });
  // piece.add 도 base64 를 거절한다
  assert.match(fail(await sendAsIs(blank, [{ op: 'piece.add', input: { image: { name: 'g.png', data: TINY() } } }]), 'INVALID_INPUT').summary, BASE64_NO);
  // 이름을 빼면 코어가 plan 에 건넨 사실의 파일 이름이다
  const dot = await addPicture(blank, Buffer.from(TINY(), 'base64'), 'dot.png');
  const r3 = ok(await sendAsIs(blank, [{ op: 'piece.add', input: { image: { file: dot.id } } }]));
  assert.equal(r3.summary, `Added piece (pc1 "dot"): put image file "dot.png" (PNG 2×2, ${dot.bytes} bytes, work file ${dot.id}) in as image file im1 and placed it on top. Move (149, 99).`);
});

test('canvas.crop: 그 곳을 감싸는 정수 사각형으로 자르고 조각과 영역의 위치를 옮겨 적는다', async () => {
  const { w } = await started();
  ok(await send(w, [
    { op: 'piece.lift', as: '$a', input: { where: { rect: [2, 2, 6, 6] }, name: '모서리' } },
    { op: 'piece.place', input: { piece: '$a', move: [25, 25] } },
    { op: 'region.add', input: { where: { rect: [12, 12, 4, 4] }, name: '작은 곳' } },
    { op: 'region.add', input: { where: { polygon: [[12, 30], [16, 30], [14, 34]] }, name: '세모' } },
    { op: 'region.add', input: { where: { ellipse: [30, 12, 2, 3] }, name: '타원' } },
  ]));
  const r = ok(await send(w, [{ op: 'canvas.crop', input: { where: { rect: [10.4, 10.6, 19.2, 19] } } }]));
  assert.match(r.summary, /^Cropped canvas \(cv1\) from 40×40 to 20×20\. It was cut to the whole-pixel rectangle around rectangle x 10\.4~29\.6 y 10\.6~29\.6\(19\.2×19\)\. The new top left is \(10, 10\) on the old canvas\. Shifted the positions of 2 pieces and 3 regions/);
  assert.deepEqual((await content(w, 'cv1'))!.width, 20);
  assert.deepEqual((await content(w, 'pc1'))!.place.move, [-10, -10]);
  assert.deepEqual((await content(w, 'pc2'))!.place.move, [15, 15]);
  assert.deepEqual((await content(w, 'rg1'))!.shape, { kind: 'rect', x: 2, y: 2, w: 4, h: 4 });
  assert.deepEqual((await content(w, 'rg2'))!.shape, { kind: 'polygon', points: [[2, 20], [6, 20], [4, 24]] });
  assert.deepEqual((await content(w, 'rg3'))!.shape, { kind: 'ellipse', cx: 20, cy: 2, rx: 2, ry: 3 });
  // 숫자 넷으로도 자르고, 그림판 밖으로 넓힐 수도 있다
  ok(await send(w, [{ op: 'canvas.crop', input: { x: -5, y: 0, width: 30, height: 20 } }]));
  assert.deepEqual((await content(w, 'pc1'))!.place.move, [-5, -10]);
  const f = async (input: Record<string, unknown>) => fail(await send(w, [{ op: 'canvas.crop', input }]), 'INVALID_INPUT').summary;
  assert.match(await f({ where: { rect: [0, 0, 5, 5] }, x: 1 }), /Do not give where together with x/);
  assert.match(await f({ x: 0, y: 0, width: 5 }), /with where, or with all four of x, y, width, height/);
  assert.match(await f({ x: 0, y: 0, width: 5000, height: 5 }), /1 to 4096 pixels wide and high \(5000×5\)/);
  assert.match(await f({ where: 'q.1' }), /A section \(q\.1\) cannot be used as where/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('where 의 모양: 사각형, 타원, 다각형, 고른 모양, 영역 id 와 거절', async () => {
  const { w } = await started();
  const mask = maskPng(10, 10, (x) => x < 5);
  const r = ok(await send(w, [
    { op: 'region.add', as: '$r', input: { where: { rect: { x: 1, y: 2, w: 3, h: 4 } }, name: '객체로 준 사각형' } },
    { op: 'region.add', input: { where: { ellipse: [10, 10, 3, 2] }, name: '타원' } },
    { op: 'region.add', input: { where: { polygon: [[0, 0], [5, 0], [0, 5]] }, name: '세모' } },
    { op: 'region.add', input: { where: { mask: { x: 3, y: 4, w: 10, h: 10, data: mask } }, name: '고른 모양' } },
    { op: 'region.add', input: { where: '$r', name: '같은 곳' } },
  ]));
  assert.match(r.summary, /Saved region \(rg4 "고른 모양"\): selection shape \(selected by pixels on the screen, name mk[0-9a-f]{8}-[0-9a-z]+\) x 3~13 y 4~14\(10×10\)/);
  assert.match(r.summary, /Saved region \(rg5 "같은 곳"\): region rg1 \(rectangle x 1~4 y 2~6\(3×4\)\)\.$/);
  assert.deepEqual((await content(w, 'rg1'))!.shape, { kind: 'rect', x: 1, y: 2, w: 3, h: 4 });
  assert.deepEqual((await content(w, 'rg5'))!.shape, { kind: 'rect', x: 1, y: 2, w: 3, h: 4 });
  assert.deepEqual((await content(w, 'rg4'))!.shape, { kind: 'mask', x: 3, y: 4, w: 10, h: 10, key: maskKey(mask), data: mask });
  const f = async (where: unknown, code = 'INVALID_INPUT') => fail(await send(w, [{ op: 'region.add', input: { where, name: 'x' } }]), code).summary;
  assert.match(await f(undefined), /where is required\. The area \(where\) is one of: a region id/);
  assert.match(await f({ rect: [0, 0, 1, 1], ellipse: [1, 1, 1, 1] }), /An object has exactly one key/);
  assert.match(await f({ circle: [1, 1, 1] }), /circle in where is an unknown shape/);
  assert.match(await f({ rect: [0, 0, 0, 1] }), /w of rect must be greater than 0/);
  assert.match(await f({ rect: [0, 0, '1', 1] }), /w of rect must be a number/);
  assert.match(await f({ rect: [0, 0, 1] }), /rect is four numbers in the form \[x, y, w, h\]/);
  assert.match(await f({ ellipse: [1, 1, 1, -1] }), /ry of ellipse must be greater than 0/);
  assert.match(await f({ polygon: [[0, 0], [1, 1]] }), /A polygon has 3 to 400 points \(got 2\)/);
  assert.match(await f({ polygon: Array.from({ length: 401 }, (_, i) => [i, i % 2]) }), /\(got 401\)/);
  assert.match(await f({ polygon: [[0, 0], [1, 1], [2, 2]] }), /has no area/);
  assert.match(await f({ mask: { x: 0, y: 0, w: 8, h: 10, data: mask } }), /The mask PNG is 10×10, but w, h is 8×10/);
  assert.match(await f({ mask: { x: 0, y: 0, w: 10, h: 10, data: mask, key: 'mk' } }), /Unknown fields for mask: key/);
  assert.match(await f({ mask: { x: 0, y: 0, w: 10.5, h: 10, data: mask } }), /w of mask must be a whole number from 1 to 4096/);
  assert.match(await f({ mask: { x: 0, y: 0, w: 10, h: 10, data: 'A'.repeat(800004) } }), /mask\.data is longer than 800000 characters/);
  assert.match(await f('rg99', 'TARGET_NOT_FOUND'), /Cannot find region rg99/);
  assert.match(await f('pc1'), /pc1 is a piece, not a region\. Text in where is a region id/);
});

test('piece.lift: 오려 내기와 복사, from 을 빼면 걸친 조각 하나, 지운 곳의 복사, 한도', async () => {
  const { w } = await started();
  ok(await send(w, [
    { op: 'piece.erase', input: { where: { rect: [1, 1, 2, 2] } } },
    { op: 'piece.erase', input: { where: { rect: [30, 30, 5, 5] } } },
  ]));
  const r = ok(await send(w, [{ op: 'piece.lift', as: '$a', input: { where: { rect: [0, 0, 10, 10] }, name: '모서리' } }]));
  assert.equal(r.summary, 'Lifted piece (pc2 "모서리"): cut out rectangle x 0~10 y 0~10(10×10) from pc1("halves") (erased that area of pc1). The new piece sits right above pc1 with the same placement and color adjustment.');
  const a = (await content(w, 'pc2'))!;
  assert.deepEqual(a.clip, [{ kind: 'rect', x: 0, y: 0, w: 10, h: 10, m: null }]);
  assert.deepEqual(a.holes, [{ kind: 'rect', x: 1, y: 1, w: 2, h: 2, m: null }], '그 곳과 겹치는 지운 곳만 복사한다');
  assert.equal(a.from, 'pc1');
  assert.equal((await content(w, 'pc1'))!.holes.length, 3);
  // 복사해 떼면 원래 조각은 그대로다
  const before = (await content(w, 'pc1'))!;
  ok(await send(w, [{ op: 'piece.lift', input: { where: { rect: [25, 0, 10, 10] }, cut: false } }]));
  assert.deepEqual(await content(w, 'pc1'), before);
  // 걸친 보이는 조각이 여럿이면 from 이 필요하다
  assert.match(fail(await send(w, [{ op: 'piece.lift', input: { where: { rect: [5, 5, 10, 10] } } }]), 'INVALID_INPUT').summary, /Several visible pieces overlap the area \(top to bottom: pc2\("모서리"\), pc1\("halves"\)\)\. Give the id of the piece to lift from in from/);
  // 숨긴 조각은 걸친 조각에 들지 않는다
  ok(await send(w, [{ op: 'piece.set', input: { piece: 'pc2', hidden: true } }]));
  ok(await send(w, [{ op: 'piece.lift', input: { where: { rect: [5, 5, 3, 3] }, cut: false } }]));
  // 겹치지 않는 조각에서는 떼지 못한다
  assert.match(fail(await send(w, [{ op: 'piece.lift', input: { where: { rect: [30, 30, 3, 3] }, from: 'pc2' } }]), 'INVALID_INPUT').summary, /the area \(x 30~33 y 30~33\(3×3\)\) does not overlap the area piece pc2 covers \(x 0~10 y 0~10\(10×10\)\)/);
  assert.match(fail(await send(w, [{ op: 'piece.lift', input: { where: { rect: [50, 50, 3, 3] } } }]), 'INVALID_INPUT').summary, /No visible piece overlaps the area/);
  assert.match(fail(await send(w, [{ op: 'piece.lift', input: { where: { rect: [0, 0, 3, 3] }, cut: 'yes' } }]), 'INVALID_INPUT').summary, /cut must be true or false/);
  assert.match(fail(await send(w, [{ op: 'piece.lift', input: { where: { rect: [0, 0, 3, 3] }, from: 'rg1' } }]), 'TARGET_NOT_FOUND').summary, /Cannot find piece rg1 given in from/);

  // 보이는 곳이 8개인 조각은 더 떼지 못한다. 뗀 조각에서 다시 떼면 보이는 곳이 하나씩 는다
  const deep = await started();
  let from = 'pc1';
  for (let i = 0; i < 8; i += 1) {
    const x = ok(await send(deep.w, [{ op: 'piece.lift', as: '$n', input: { where: { rect: [i, i, 30 - i, 30 - i] }, from, cut: false } }]));
    from = x.ids.$n;
  }
  assert.equal((await content(deep.w, from))!.clip.length, 8);
  assert.match(fail(await send(deep.w, [{ op: 'piece.lift', input: { where: { rect: [10, 10, 5, 5] }, from } }]), 'INVALID_STATE').summary, /Cannot lift from this piece any more\. pc9 is already the result of 8 lifts/);
  // 지운 곳이 40개면 오려 내지 못한다(복사는 된다)
  const holes = await started();
  ok(await send(holes.w, Array.from({ length: 40 }, (_, i) => ({ op: 'piece.erase', input: { where: { rect: [i, 0, 0.5, 0.5] } } }))));
  assert.match(fail(await send(holes.w, [{ op: 'piece.lift', input: { where: { rect: [0, 20, 5, 5] } } }]), 'INVALID_STATE').summary, /pc1 already has 40 erased areas, so nothing more can be cut out of it\. Lift a copy with cut: false/);
  ok(await send(holes.w, [{ op: 'piece.lift', input: { where: { rect: [0, 20, 5, 5] }, cut: false } }]));
  assert.match(fail(await send(holes.w, [{ op: 'piece.erase', input: { where: { rect: [0, 30, 5, 5] }, piece: 'pc1' } }]), 'INVALID_STATE').summary, /pc1: the limit of 40 erased areas is reached, so nothing more can be erased/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('piece.lift 의 m: 옮기거나 돌린 조각에서 떼면 그림판 위치를 조각 안쪽 위치로 옮기는 행렬을 적는다', async () => {
  const { w } = await started();
  ok(await send(w, [{ op: 'piece.place', input: { piece: 'pc1', rotate: 90 } }]));
  assert.deepEqual((await content(w, 'pc1'))!.place, { move: [0, 0], rotate: 90, scale: [1, 1], pivot: [20, 20] }, '기준점은 차지하는 안쪽 영역의 가운데다');
  ok(await send(w, [{ op: 'region.add', input: { where: { rect: [0, 0, 40, 10] }, name: '위쪽 띠' } }]));
  // 영역 id 로 주어도 같은 행렬이다
  ok(await send(w, [
    { op: 'piece.lift', as: '$s', input: { where: 'rg1', cut: false, name: '띠' } },
    { op: 'piece.lift', input: { where: { rect: [0, 0, 40, 10] }, from: 'pc1', cut: false } },
  ]));
  const s = (await content(w, 'pc2'))!;
  assert.deepEqual(s.clip, [{ kind: 'rect', x: 0, y: 0, w: 40, h: 10, m: [0, -1, 1, 0, 0, 40] }]);
  assert.deepEqual((await content(w, 'pc3'))!.clip, s.clip);
  assert.deepEqual(s.place, (await content(w, 'pc1'))!.place, '같은 배치를 가진다');
  // 옮기기만 한 조각이면 m 은 옮김을 되돌리는 행렬이다
  ok(await send(w, [{ op: 'piece.place', input: { piece: 'pc1', rotate: 0, move: [3.5, -2] } }]));
  ok(await send(w, [{ op: 'piece.erase', input: { where: { rect: [10, 10, 2, 2] }, piece: 'pc1' } }]));
  assert.deepEqual((await content(w, 'pc1'))!.holes.at(-1), { kind: 'rect', x: 10, y: 10, w: 2, h: 2, m: [1, 0, 0, 1, -3.5, 2] });
});

test('piece.erase 와 piece.unerase: 걸친 보이는 조각 모두, 조각 하나', async () => {
  const { w } = await started();
  ok(await send(w, [{ op: 'piece.lift', input: { where: { rect: [0, 0, 20, 20] }, cut: false, name: '왼쪽 위' } }]));
  const r = ok(await send(w, [{ op: 'piece.erase', input: { where: { ellipse: [10, 10, 4, 4] } } }]));
  assert.equal(r.summary, 'Erased: made ellipse center (10, 10) horizontal radius 4 vertical radius 4 transparent in pc2("왼쪽 위"), pc1("halves").');
  assert.equal((await content(w, 'pc1'))!.holes.length, 1);
  assert.equal((await content(w, 'pc2'))!.holes.length, 1);
  ok(await send(w, [{ op: 'piece.erase', input: { where: { rect: [2, 2, 2, 2] }, piece: 'pc1' } }]));
  assert.equal((await content(w, 'pc2'))!.holes.length, 1);
  assert.equal(ok(await send(w, [{ op: 'piece.unerase', input: { piece: 'pc1' } }])).summary, 'Restored 2 erased areas of pc1("halves").');
  assert.deepEqual((await content(w, 'pc1'))!.holes, []);
  assert.match(fail(await send(w, [{ op: 'piece.erase', input: { where: { rect: [100, 100, 2, 2] } } }]), 'INVALID_INPUT').summary, /No visible piece overlaps the area/);
  assert.match(fail(await send(w, [{ op: 'piece.erase', input: { where: { rect: [30, 30, 2, 2] }, piece: 'pc2' } }]), 'INVALID_INPUT').summary, /piece\.erase: the area .* does not overlap the area piece pc2 covers/);
  assert.match(fail(await send(w, [{ op: 'piece.erase', input: { where: { rect: [1, 1, 2, 2] }, pieces: ['pc2'] } }]), 'INVALID_INPUT').summary, /Unknown fields for piece\.erase: pieces\. Accepted fields: where, piece/);
});

test('piece.place, piece.adjust, piece.set: 정하는 값, 기준점, 범위와 거절', async () => {
  const { w } = await started();
  ok(await send(w, [{ op: 'piece.lift', as: '$a', input: { where: { rect: [4, 6, 10, 8] } } }]));
  const r = ok(await send(w, [{ op: 'piece.place', input: { piece: 'pc2', scale: 1.5, move: [1.23456, 2] } }]));
  assert.equal(r.summary, 'pc2 placement: move (1.235, 2), scale 1.5, pivot (9, 10).');
  // 같은 요청을 두 번 보내도 결과가 같다
  ok(await send(w, [{ op: 'piece.place', input: { piece: 'pc2', scale: 1.5, move: [1.23456, 2] } }]));
  assert.deepEqual((await content(w, 'pc2'))!.place, { move: [1.235, 2], rotate: 0, scale: [1.5, 1.5], pivot: [9, 10] });
  ok(await send(w, [{ op: 'piece.place', input: { piece: 'pc2', scale: [2, -1], pivot: [0, 0] } }]));
  assert.deepEqual((await content(w, 'pc2'))!.place, { move: [1.235, 2], rotate: 0, scale: [2, -1], pivot: [0, 0] });
  const scr = (await screen(w)).pieces.find((p) => p.id === 'pc2')!;
  assert.deepEqual(scr.matrix, [2, 0, 0, -1, 1.235, 2]);
  assert.deepEqual(scr.inner, { x: 4, y: 6, w: 10, h: 8 });
  assert.deepEqual(scr.box, { x: 9.235, y: -12, w: 20, h: 8 });
  const f = async (op: string, input: Record<string, unknown>) => fail(await send(w, [{ op, input }]), 'INVALID_INPUT').summary;
  assert.match(await f('piece.place', { piece: 'pc2' }), /Give at least one of move, rotate, scale, pivot/);
  assert.match(await f('piece.place', { piece: 'pc2', scale: 0 }), /from 0\.01 to 100/);
  assert.match(await f('piece.place', { piece: 'pc2', rotate: 400 }), /rotate \(degrees\) must be from -360 to 360/);

  const a = ok(await send(w, [{ op: 'piece.adjust', input: { piece: 'pc2', hue: 30, saturate: 1.2, tint: { color: '#F00', amount: 0.25 } } }]));
  assert.equal(a.summary, 'pc2 color adjustment: hue 30°, saturation 1.2, tint #ff0000 0.25.');
  ok(await send(w, [{ op: 'piece.adjust', input: { piece: 'pc2', brightness: 0.5, opacity: 0.4 } }]));
  assert.deepEqual((await content(w, 'pc2'))!.adjust, { hue: 30, saturate: 1.2, brightness: 0.5, tint: { color: '#ff0000', amount: 0.25 }, opacity: 0.4 });
  ok(await send(w, [{ op: 'piece.adjust', input: { piece: 'pc2', tint: null, hue: 0 } }]));
  assert.deepEqual((await content(w, 'pc2'))!.adjust, { hue: 0, saturate: 1.2, brightness: 0.5, tint: null, opacity: 0.4 });
  assert.match(await f('piece.adjust', { piece: 'pc2' }), /Give at least one of hue, saturate, brightness, tint, opacity/);
  assert.match(await f('piece.adjust', { piece: 'pc2', hue: 200 }), /hue \(degrees\) must be from -180 to 180/);
  assert.match(await f('piece.adjust', { piece: 'pc2', saturate: 3 }), /saturate \(saturation\) must be from 0 to 2/);
  assert.match(await f('piece.adjust', { piece: 'pc2', tint: { color: 'red', amount: 1 } }), /tint\.color is a color in the form #rrggbb or #rgb/);
  assert.match(await f('piece.adjust', { piece: 'pc2', tint: { color: '#ff0000', amount: 1, mode: 'x' } }), /Unknown fields for tint: mode/);
  assert.match(await f('piece.adjust', { piece: 'pc2', tint: '#ff0000' }), /tint is \{ "color": "#rrggbb", "amount": 0~1 \} or null/);

  assert.equal(ok(await send(w, [{ op: 'piece.set', input: { piece: 'pc2', name: '모서리', hidden: true } }])).summary, 'Changed piece pc2: name "" to "모서리", hidden.');
  assert.deepEqual([(await content(w, 'pc2'))!.name, (await content(w, 'pc2'))!.hidden], ['모서리', true]);
  assert.match(await f('piece.set', { piece: 'pc2' }), /Give at least one of name or hidden/);
  assert.match(await f('piece.set', { piece: 'pc2', hidden: 'true' }), /hidden must be true or false/);
  assert.match(await f('piece.set', { piece: 'pc2', name: 'x'.repeat(81) }), /longer than 80 characters/);
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'region.add', as: '$t', input: { where: { rect: [0, 0, 1, 1] }, name: 'x' } }, { op: 'piece.set', input: { piece: 'pc2', name: '$t' } }]), 'INVALID_INPUT').summary, /"\$t" is the same as a temporary name in this request/);
  assert.match(fail(await send(w, [{ op: 'piece.set', input: { piece: 'pc9', name: 'x' } }]), 'TARGET_NOT_FOUND').summary, /Cannot find piece pc9 given in piece/);
  assert.match(fail(await send(w, [{ op: 'piece.melt', input: {} }]), 'INVALID_INPUT').summary, /Unknown operation piece\.melt/);
});

test('piece.add, piece.order, piece.remove: 그리는 차례와 쓰이지 않는 그림 파일 지우기', async () => {
  const { w } = await started();
  const r = ok(await send(w, [{ op: 'piece.add', as: '$g', input: { image: { name: 'green.png', data: TINY() }, name: '초록', move: [5, 5] } }]));
  assert.equal(r.ids.$g, 'pc2');
  assert.match(r.summary, /^Added piece \(pc2 "초록"\): put image file "green\.png" \(PNG 2×2, \d+ bytes, work file file-2\) in as image file im2 and placed it on top\. Move \(5, 5\)\.$/);
  ok(await send(w, [
    { op: 'piece.lift', input: { where: { rect: [30, 30, 5, 5] }, from: 'pc1', cut: false, name: '파랑 조각' } },
    { op: 'piece.add', input: { image: { name: 'red.png', data: TINY(RED) } } },
  ]));
  const order = async () => (await screen(w)).pieces.map((p) => p.id);
  assert.deepEqual(await order(), ['pc1', 'pc3', 'pc2', 'pc4'], '뗀 조각은 원래 조각 바로 위, 올린 조각은 맨 위다');
  assert.equal(ok(await send(w, [{ op: 'piece.order', input: { piece: 'pc4', to: 'bottom' } }])).summary, 'Changed the stacking order of pc4("red"): to the bottom.');
  assert.deepEqual(await order(), ['pc4', 'pc1', 'pc3', 'pc2']);
  ok(await send(w, [{ op: 'piece.order', input: { piece: 'pc4', above: 'pc3' } }]));
  assert.deepEqual(await order(), ['pc1', 'pc3', 'pc4', 'pc2']);
  ok(await send(w, [{ op: 'piece.order', input: { piece: 'pc1', below: 'pc2' } }]));
  assert.deepEqual(await order(), ['pc3', 'pc4', 'pc1', 'pc2']);
  ok(await send(w, [{ op: 'piece.order', input: { piece: 'pc3', to: 'top' } }]));
  assert.deepEqual(await order(), ['pc4', 'pc1', 'pc2', 'pc3']);
  const f = async (input: Record<string, unknown>) => fail(await send(w, [{ op: 'piece.order', input }]), 'INVALID_INPUT').summary;
  assert.match(await f({ piece: 'pc1' }), /Give only one of above \(right above this piece\), below \(right below this piece\), to \("top" for the top, "bottom" for the bottom\)/);
  assert.match(await f({ piece: 'pc1', above: 'pc2', to: 'top' }), /Give only one of/);
  assert.match(await f({ piece: 'pc1', to: 'up' }), /to is "top" \(the top\) or "bottom" \(the bottom\)/);
  assert.match(await f({ piece: 'pc1', above: 'pc1' }), /Cannot move pc1 above or below itself/);
  // 그 그림 파일을 쓰는 조각이 더 없으면 그림 파일도 지운다
  assert.equal(ok(await send(w, [{ op: 'piece.remove', input: { piece: 'pc4' } }])).summary, 'Removed piece (pc4("red")). Also removed image file im3, which no piece uses any more.');
  assert.equal(await content(w, 'im3'), undefined);
  assert.equal(ok(await send(w, [{ op: 'piece.remove', input: { piece: 'pc1' } }])).summary, 'Removed piece (pc1("halves")).', 'pc3 이 아직 im1 을 쓴다');
  assert.ok(await content(w, 'im1'));
  // 뗀 조각의 from 이 가리키는 조각이 지워져도 그대로 그리고 읽는다
  assert.match(await aiText(w, 'pc3'), /Lifted from pc1 \(now removed\)\./);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  // 같은 요청에서 조각을 지우고 그 그림 파일을 쓰는 새 조각을 떼어도 그림 파일은 남는다
  ok(await send(w, [
    { op: 'piece.lift', as: '$c', input: { where: { rect: [30, 30, 2, 2] }, from: 'pc3', cut: false } },
    { op: 'piece.remove', input: { piece: 'pc3' } },
  ]));
  assert.ok(await content(w, 'im1'));
});

test('region.add, region.set, region.remove: 이름, 자동 영역은 다섯 개까지', async () => {
  const { w } = await started();
  assert.match(fail(await send(w, [{ op: 'region.add', input: { where: { rect: [0, 0, 5, 5] } } }]), 'INVALID_INPUT').summary, /Give the region a name \(name\)/);
  const autos = Array.from({ length: 6 }, (_, i) => ({ op: 'region.add', input: { where: { rect: [i, i, 5, 5] }, auto: true } }));
  ok(await send(w, autos.slice(0, 4)));
  ok(await send(w, [{ op: 'region.add', input: { where: { rect: [9, 9, 5, 5] }, name: '봉투', note: '편지 봉투' } }]));
  const r = ok(await send(w, autos.slice(4)));
  assert.equal(r.summary, 'Saved region (rg6, automatic): rectangle x 4~9 y 4~9(5×5). Saved region (rg7, automatic): rectangle x 5~10 y 5~10(5×5). Removed old automatic region rg1.');
  const ids = async () => (await screen(w)).regions.map((x) => x.id);
  assert.deepEqual(await ids(), ['rg2', 'rg3', 'rg4', 'rg5', 'rg6', 'rg7'], '자동 영역 다섯과 이름 붙인 영역 하나가 남는다');
  // 같은 요청에서 여럿을 넣어도 다섯 개만 남는다
  ok(await send(w, autos.slice(0, 3)));
  assert.deepEqual(await ids(), ['rg5', 'rg6', 'rg7', 'rg8', 'rg9', 'rg10']);
  // 이름을 붙이면 자동 영역에서 빠져 지워지지 않는다
  assert.equal(ok(await send(w, [{ op: 'region.set', input: { region: 'rg6', name: '잎', note: '초록 잎' } }])).summary, 'Changed region rg6: name "" to "잎", note changed, no longer an automatic region.');
  assert.equal((await content(w, 'rg6'))!.auto, false);
  ok(await send(w, autos.slice(0, 5)));
  assert.deepEqual(await ids(), ['rg5', 'rg6', 'rg11', 'rg12', 'rg13', 'rg14', 'rg15']);
  assert.match(fail(await send(w, [{ op: 'region.set', input: { region: 'rg5', name: '' } }]), 'INVALID_INPUT').summary, /The name of a region cannot be empty/);
  assert.match(fail(await send(w, [{ op: 'region.set', input: { region: 'rg5' } }]), 'INVALID_INPUT').summary, /Give at least one of name or note/);
  assert.equal(ok(await send(w, [{ op: 'region.remove', input: { region: 'rg5' } }])).summary, 'Removed region (rg5("봉투")).');
  assert.match(fail(await send(w, [{ op: 'region.remove', input: { region: 'pc1' } }]), 'INVALID_INPUT').summary, /pc1 given in region is a piece, not a region/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

// --- 검사(validate)와 한도 ---

const rec = (id: string, type: string, c: unknown): RecordValue => ({ id, type, owner: 'p1', content: c });
const piece = (image: string, extra: Record<string, unknown> = {}) => ({
  name: '',
  image,
  order: 'V',
  hidden: false,
  place: { move: [0, 0], rotate: 0, scale: [1, 1], pivot: null },
  clip: [],
  holes: [],
  adjust: { hue: 0, saturate: 1, brightness: 1, tint: null, opacity: 1 },
  from: null,
  ...extra,
});
const image = (data: string) => ({ name: 'a.png', mime: 'image/png', width: 40, height: 40, bytes: Buffer.from(data, 'base64').length, data });
const state = (...list: RecordValue[]) => ({ records: Object.fromEntries(list.map((r) => [r.id, r])) });
const validate = (s: StateSnapshot, changed: string[]) => runner.call(pngPlugin, 'validate', [s, changed]).map((v) => v.code);

test('validate: 그림판 하나, 그림 파일이 있어야 함, 한도, data 글자 합, 고른 모양 이름의 겹침', async () => {
  const cv = rec('cv1', 'canvas', { width: 40, height: 40, source: null, reason: '' });
  const im = rec('im1', 'image', image(HALVES));
  assert.deepEqual(validate(state(cv, im, rec('pc1', 'piece', piece('im1'))), ['cv1', 'im1', 'pc1']), []);
  assert.deepEqual(validate(state(cv, rec('cv2', 'canvas', { width: 1, height: 1, source: null, reason: '' })), ['cv2']), ['second_canvas']);
  assert.deepEqual(validate(state(im), ['im1']), ['no_canvas']);
  assert.deepEqual(validate(state(cv, rec('pc1', 'piece', piece('im9'))), ['pc1']), ['dangling_image']);
  assert.deepEqual(validate(state(cv, rec('pc1', 'piece', piece('im1'))), ['im1']), ['dangling_image'], '지운 그림 파일을 남은 조각이 쓰면 막는다');
  assert.deepEqual(validate(state(cv, im, rec('pc1', 'piece', piece('im1', { clip: Array(9).fill({ kind: 'rect', x: 0, y: 0, w: 1, h: 1, m: null }) }))), ['pc1']), ['bad_piece']);
  assert.deepEqual(validate(state(cv, im, rec('pc1', 'piece', piece('im1', { place: { move: [0, 0], rotate: 10, scale: [1, 1], pivot: null } }))), ['pc1']), ['bad_piece']);
  assert.deepEqual(validate(state(cv, im, rec('pc1', 'piece', piece('im1', { adjust: { hue: 0, saturate: 1, brightness: 1, tint: { color: 'red', amount: 1 }, opacity: 1 } }))), ['pc1']), ['bad_piece']);
  assert.deepEqual(validate(state(cv, rec('im1', 'image', { ...image(HALVES), bytes: 1 })), ['im1']), ['bad_image']);
  assert.deepEqual(validate(state(cv, rec('rg1', 'region', { name: 'x', note: '', auto: false, shape: { kind: 'mask', x: 0, y: 0, w: 2, h: 2, key: 'mk00000000-5', data: 'AAAA' } })), ['rg1']), ['bad_region'], '이름의 글자 수가 data 와 맞지 않는다');
  // 수의 한도. 지우는 변경은 언제나 받는다
  const many = Array.from({ length: 201 }, (_, i) => rec(`pc${i + 1}`, 'piece', piece('im1')));
  assert.deepEqual(validate(state(cv, im, ...many), ['pc201']), ['too_many_pieces']);
  assert.deepEqual(validate(state(cv, im, ...many), ['pc202']), []);
  const regions = Array.from({ length: 201 }, (_, i) => rec(`rg${i + 1}`, 'region', { name: 'x', note: '', auto: false, shape: { kind: 'rect', x: 0, y: 0, w: 1, h: 1 } }));
  assert.deepEqual(validate(state(cv, ...regions), ['rg1']), ['too_many_regions']);
  const images = Array.from({ length: 21 }, (_, i) => rec(`im${i + 1}`, 'image', image(TINY())));
  assert.deepEqual(validate(state(cv, ...images), ['im21']), ['too_many_images']);
  // data 글자 합: 그림 파일과, 조각과 영역에 든 고른 모양을 든 곳마다 더한다
  const fat = 'A'.repeat(3_500_000);
  const fatImage = (id: string) => rec(id, 'image', { name: 'f.png', mime: 'image/png', width: 1, height: 1, bytes: (fat.length / 4) * 3, data: fat });
  assert.deepEqual(validate(state(cv, fatImage('im1'), fatImage('im2')), ['im2']), [], '7,000,000자까지는 된다');
  const m = { kind: 'mask', x: 0, y: 0, w: 1, h: 1, key: `mk00000000-${(8).toString(36)}`, data: 'AAAAAAAA', m: null };
  assert.equal(MAX_DATA_CHARS, 7_000_000);
  assert.deepEqual(validate(state(cv, fatImage('im1'), fatImage('im2'), rec('pc1', 'piece', piece('im1', { holes: [m] }))), ['pc1']), ['too_much_data']);
  assert.deepEqual(validate(state(cv, fatImage('im1'), fatImage('im2'), rec('pc1', 'piece', piece('im1', { holes: [m] }))), ['pc9']), [], '지우기만 한 변경은 받는다');
  // 같은 이름에 다른 data 면 화면이 한 번만 받아 두는 것이 틀어지므로 막는다
  const other = { ...m, data: 'BBBBBBBB' };
  assert.deepEqual(validate(state(cv, im, rec('pc1', 'piece', piece('im1', { clip: [m] })), rec('pc2', 'piece', piece('im1', { clip: [other] }))), ['pc2']), ['mask_key_clash']);
  assert.deepEqual(validate(state(cv, im, rec('pc1', 'piece', piece('im1', { clip: [m] })), rec('pc2', 'piece', piece('im1', { clip: [m] }))), ['pc2']), []);
});

test('한도: 그림 파일 20개, 실제 요청에서 거절된다', async () => {
  const { w } = await started();
  ok(await send(w, Array.from({ length: 19 }, (_, i) => ({ op: 'piece.add', input: { image: { name: `t${i}.png`, data: TINY([i, 0, 0, 255]) } } }))));
  const f = fail(await send(w, [{ op: 'piece.add', input: { image: { name: 'one-more.png', data: TINY() } } }]), 'INVALID_STATE');
  assert.equal(f.reason, 'too_many_images');
  assert.match(f.summary, /Up to 20 image files are allowed \(there are 21\)/);
});

test('extractRefs: 조각에서 그림 파일로는 굳은 참조, from 은 무른 참조', () => {
  assert.deepEqual(runner.call(pngPlugin, 'extractRefs', [rec('pc2', 'piece', piece('im1', { from: 'pc1' }))]), [
    { from: 'pc2', to: 'im1', kind: 'image' },
    { from: 'pc2', to: 'pc1', kind: 'from', soft: true },
  ]);
  assert.deepEqual(runner.call(pngPlugin, 'extractRefs', [rec('pc1', 'piece', piece('im1'))]), [{ from: 'pc1', to: 'im1', kind: 'image' }]);
  assert.deepEqual(runner.call(pngPlugin, 'extractRefs', [rec('rg1', 'region', { name: 'x', note: '', auto: false, shape: { kind: 'rect', x: 0, y: 0, w: 1, h: 1 } })]), []);
});

// --- 읽기(8절)와 화면 데이터(6.3절) ---

test('읽기: 그림이 없을 때, 개요, 조각, 영역, 구역과 범위의 거절', async () => {
  const empty = await world('sqlite::memory:', [pngPlugin]);
  const none = await aiText(empty);
  assert.match(none, /There is no picture yet\. The person adds picture files on the screen\. If you have a picture file on this computer, add it with add_file and start with canvas\.start and image \{ "file": its id \}\. You can also start a sample or an empty canvas with canvas\.start/);
  assert.match(none, /- sample apple \(Apple\):/);
  const blankScreen = await screen(empty);
  assert.deepEqual(blankScreen.canvas, null);
  assert.deepEqual([blankScreen.images, blankScreen.pieces, blankScreen.regions], [[], [], []]);
  assert.deepEqual(blankScreen.samples, [{ id: 'apple', title: 'Apple' }]);
  fail(await empty.apply(empty.ai, empty.first, [{ op: 'piece.erase', input: { where: { rect: [0, 0, 1, 1] } } }]), 'INVALID_STATE');

  // 구역이 여러 단계가 되게 큰 빈 그림판에 그림 파일 둘을 올린다
  const w = await world('sqlite::memory:', [pngPlugin]);
  ok(await w.apply(w.ai, w.first, [{ op: 'canvas.start', input: { width: 300, height: 260, reason: '읽기 시험' } }]));
  ok(await send(w, [
    { op: 'piece.add', input: { image: { name: 'halves.png', data: HALVES }, move: [10, 10] } },
    { op: 'piece.add', input: { image: { name: 'green.png', data: TINY() }, move: [200, 200], name: '초록 점' } },
  ]));
  ok(await send(w, [
    { op: 'piece.lift', as: '$a', input: { where: { rect: [12, 12, 6, 6] }, from: 'pc1', name: '빨강 조각' } },
    { op: 'piece.place', input: { piece: '$a', rotate: 45 } },
    { op: 'piece.adjust', input: { piece: '$a', hue: 90, opacity: 0.5 } },
    { op: 'region.add', input: { where: { polygon: [[150, 150], [190, 150], [170, 190]] }, name: '세모', note: '빈 곳' } },
  ]));
  const all = await aiText(w);
  assert.match(all, /Canvas \(cv1\): 300×260 pixels\. Reason for starting: 읽기 시험/);
  assert.match(all, /2 image files:\n- \(im1\) "halves\.png" PNG 40×40, \d+ bytes, work file file-1\n- \(im2\) "green\.png" PNG 2×2, \d+ bytes, work file file-2\n/);
  assert.match(all, /3 pieces \(stacking order, bottom to top\):\n- \(pc1\) "halves", image file im1, covered area \(estimate\) x 10~50 y 10~50\(40×40\), placement move \(10, 10\), color adjustment none, 0 visible areas, 1 erased area\n- \(pc3\) "빨강 조각", image file im1, covered area \(estimate\) x 10\.8~19\.2 y 10\.8~19\.2\(8\.5×8\.5\), placement move \(10, 10\), rotate 45°, pivot \(5, 5\), color adjustment hue 90°, opacity 0\.5, 1 visible area, 0 erased areas, lifted from pc1\n- \(pc2\) "초록 점"/);
  assert.match(all, /1 region:\n- \(rg1\) "세모" polygon with 3 points, bounding rectangle x 150~190 y 150~190\(40×40\)\. Note: 빈 곳/);
  assert.match(all, /from the root q down to the deepest level 2 \(each side at least 64 pixels\)/);
  const p = await aiText(w, 'pc3');
  assert.match(p, /Piece \(pc3\) "빨강 조각": image file im1 \("halves\.png", 40×40\)\. It is number 2 from the bottom in the stacking order of 3 pieces\./);
  assert.match(p, /Lifted from pc1\./);
  assert.match(p, /Area covered inside the piece \(pixel positions in the image file\): x 2~8 y 2~8\(6×6\)/);
  assert.match(p, /Area covered on the canvas \(estimate\): x 10\.8~19\.2 y 10\.8~19\.2\(8\.5×8\.5\)\. Smallest section that holds all of it: q\.1\.1/);
  assert.match(p, /1 visible area \(only the part inside all of them shows\):\n- rectangle, now on the canvas at x 10\.8~19\.2 y 10\.8~19\.2/);
  const g = await aiText(w, 'rg1');
  assert.match(g, /polygon with 3 points \(150, 150\) \(190, 150\) \(170, 190\)/);
  assert.match(g, /Give "rg1" as where to lift or erase exactly this shape/);
  assert.match(g, /Visible pieces overlapping it: none/);
  const q = await aiText(w, 'q.4');
  assert.match(q, /Section q\.4 \(level 1, deepest level 2\)\. x 150~300 y 130~260\(150×130\)\. It is the bottom right of the parent section q\./);
  assert.match(q, /Pieces overlapping here \(1, .*\n- \(pc2\) "초록 점"/);
  assert.match(q, /Regions overlapping here \(1\):\n- \(rg1\) "세모"/);
  assert.match(q, /Lower sections: q\.4\.1 \(top left/);
  const r = await w.reads.readConcept(w.ai, { targets: ['pc3', 'rg1'] });
  assert.match(r.text, /Read pc3, rg1/);
  const bad = async (scope: string, code: string) => assert.equal((await w.reads.readConcept(w.ai, { target: scope }).catch((e) => e)).code, code);
  await bad('pc9', 'TARGET_NOT_FOUND');
  await bad('q.5', 'TARGET_NOT_FOUND');
  await bad('q.1.1.1', 'TARGET_NOT_FOUND');
});

test('화면 데이터: 6.3절의 칸 그대로, 고른 모양의 data 는 빼고 data: 범위로 따로 준다', async () => {
  const { w } = await started();
  const mask = maskPng(10, 10, (x, y) => x + y < 10);
  ok(await send(w, [
    { op: 'region.add', as: '$m', input: { where: { mask: { x: 0, y: 0, w: 10, h: 10, data: mask } }, auto: true } },
    { op: 'piece.lift', input: { where: '$m', name: '세모' } },
  ]));
  const body = await screen(w);
  assert.deepEqual(Object.keys(body), ['version', 'canvas', 'images', 'pieces', 'regions', 'samples', 'limits']);
  assert.equal(body.version, '0.3.3');
  assert.deepEqual(body.canvas, { id: 'cv1', width: 40, height: 40, source: null });
  assert.deepEqual(body.images, [{ id: 'im1', name: 'halves.png', width: 40, height: 40, bytes: HALVES_BYTES, mime: 'image/png', file: 'file-1' }], '작업의 파일 그림에는 old 가 없다');
  assert.deepEqual(Object.keys(body.pieces[0]), ['id', 'name', 'image', 'hidden', 'place', 'matrix', 'clip', 'holes', 'adjust', 'from', 'inner', 'box']);
  const key = maskKey(mask);
  assert.deepEqual(body.pieces[1].clip, [{ kind: 'mask', x: 0, y: 0, w: 10, h: 10, key, m: null }]);
  assert.deepEqual(body.pieces[0].holes, [{ kind: 'mask', x: 0, y: 0, w: 10, h: 10, key, m: null }]);
  assert.deepEqual(Object.keys(body.regions[0]), ['id', 'name', 'note', 'auto', 'shape', 'box']);
  assert.deepEqual(body.regions[0].shape, { kind: 'mask', x: 0, y: 0, w: 10, h: 10, key });
  assert.deepEqual(body.limits, { imageBytes: 4194304, side: 4096, maskChars: 800000, pieces: 200, regions: 200, clip: 8, holes: 40, points: 400 });
  assert.ok(!JSON.stringify(body).includes(mask.slice(20, 60)), '화면 데이터에는 data 가 없다');
  // data: 범위. 파일 그림은 readFile 로 받으므로 여기서는 고른 모양만 준다
  const got = await w.reads.readConcept(w.ai, { targets: [`data:${key}`] }, null, { forScreen: true });
  assert.deepEqual(got.body, { data: { [key]: mask } });
  assert.match(got.text, /Gave the screen the picture data of 1 item \(mk[0-9a-f]{8}-[0-9a-z]+\)/);
  const err = async (scope: { target?: string; targets?: string[] }) => (await w.reads.readConcept(w.ai, scope).catch((e) => e)).code;
  assert.equal(await err({ target: 'data:im9' }), 'TARGET_NOT_FOUND');
  assert.equal(await err({ targets: [`data:${key}`, 'pc1'] }), 'INVALID_INPUT');
  assert.equal(await err({ target: 'data:im1' }), 'INVALID_INPUT', '파일 그림');

  // base64 record(내장 샘플)는 실제 코어에서도 data: 범위로 그림과 고른 모양을 함께 준다. 화면 데이터에는 data 가 없고, 샘플은 old 가 아니다
  const apple = (await started({ sample: 'apple' })).w;
  ok(await send(apple, [{ op: 'region.add', input: { where: { mask: { x: 0, y: 0, w: 10, h: 10, data: mask } }, auto: true } }]));
  const appleBody = await screen(apple);
  assert.deepEqual(appleBody.images, [{ id: 'im1', name: 'apple.png', width: 64, height: 64, bytes: Buffer.from(SAMPLES[0].data, 'base64').length, mime: 'image/png', file: null }]);
  assert.ok(!JSON.stringify(appleBody).includes(SAMPLES[0].data.slice(100, 140)), '화면 데이터에는 그림의 base64 가 없다');
  const both = await apple.reads.readConcept(apple.ai, { targets: ['data:im1', `data:${key}`] }, null, { forScreen: true });
  assert.deepEqual(both.body, { data: { im1: SAMPLES[0].data, [key]: mask } });
  assert.match(both.text, /Gave the screen the picture data of 2 items \(im1, mk[0-9a-f]{8}-[0-9a-z]+\)/);
  assert.ok(both.text.length < 2000, 'AI 가 읽는 글에는 data 를 싣지 않는다');
});

// --- 선택 설명(7.2절) ---

test('describeSelection: 조각, 곳(저장한 영역, 모양, 저장되지 않은 것), 점, 지워진 것', async () => {
  const { w } = await started();
  ok(await send(w, [
    { op: 'piece.lift', input: { where: { rect: [0, 0, 20, 20] }, cut: false, name: '빨강 위' } },
    { op: 'region.add', input: { where: { rect: [2, 2, 10, 10] }, name: '안쪽' } },
    { op: 'region.add', input: { where: { rect: [30, 30, 4, 4] }, auto: true } },
  ]));
  const s = await snap(w);
  const ask = (selection: unknown, current?: string) => callExtra('describeSelection', [s, { selection, redrawn: null, ...(current ? { current } : {}) }]);
  const F = 'aic.png/selection-1';
  const pieces = ask({ format: F, rev: 'h2', kind: 'pieces', pieces: ['pc2', 'pc7'], labels: ['빨강 위', '사라진 것'] }, 'h4');
  assert.match(pieces.text, /^Selected at h2\. Things have changed since then \(now h4\)\. The values of pieces and regions are the current ones\. Positions are canvas pixels \(canvas 40×40\)\./);
  assert.match(pieces.text, /The person clicked 2 pieces \(in the order selected\):/);
  assert.match(pieces.text, /- \(pc2\) "빨강 위", image file im1, covered area \(estimate\) x 0~20 y 0~20/);
  assert.match(pieces.text, /- \(pc7\) "사라진 것" \(now removed\)/);
  assert.match(pieces.text, /When the person says "this" or "these", send operations only to this piece \(give the id in piece\)\./);
  assert.deepEqual([pieces.targets, pieces.gone], [['pc2'], ['pc7']]);

  const saved = ask({ format: F, kind: 'area', where: null, region: 'rg2', unsaved: false, how: 'wand', wand: { x: 31, y: 31, tolerance: 32, contiguous: true }, box: [30, 30, 4, 4], pixels: 16, colors: [{ color: '#0000ff', share: 1 }], under: ['pc1'] });
  assert.match(saved.text, /Selected area \(selected by similar colors\): bounding rectangle x 30~34 y 30~34\(4×4\), 1% of the canvas, 16 selected pixels\./);
  assert.match(saved.text, /Similar colors: clicked at \(31, 31\), tolerance 32, connected area only\./);
  assert.match(saved.text, /Main colors \(most first\): #0000ff 100%/);
  assert.match(saved.text, /Pieces actually visible in the selected area \(checked by pixels on the screen, top to bottom\): \(pc1\) "halves"/);
  assert.match(saved.text, /This shape is saved in region rg2\. Give "rg2" as where to lift \(piece\.lift\) or erase \(piece\.erase\) exactly this shape/);
  assert.deepEqual(saved.targets, ['rg2', 'pc1']);

  const shaped = ask({ format: F, kind: 'area', where: { rect: [1, 1, 12, 12] }, region: null, unsaved: false, how: 'rect', box: [1, 1, 12, 12], pixels: 144, colors: [], under: [] });
  assert.match(shaped.text, /Visible pieces overlapping it \(by estimated covered area, top to bottom\): \(pc2\) "빨강 위", \(pc1\) "halves"/);
  assert.match(shaped.text, /Named regions overlapping it: \(rg1\) "안쪽"/);
  assert.match(shaped.text, /Smallest section that holds all of this area: q/);
  assert.match(shaped.text, /Write \{"rect":\[1,1,12,12\]\} as where, as it is, to lift or erase this area/);
  assert.match(shaped.text, /If several pieces overlap, give the id of the piece to lift from in the from field of piece\.lift/);

  const unsaved = ask({ format: F, kind: 'area', where: null, region: null, unsaved: true, how: 'mixed', box: [5, 5, 10, 8], pixels: 50, colors: [{ color: '#ff0000', share: 0.62 }], under: ['pc2', 'pc8'] });
  assert.match(unsaved.text, /This shape is not saved yet\. To edit exactly this shape, the person has to send the selection to you from the screen\. You can also edit an estimate using the bounding rectangle \(where: \{ "rect": \[5, 5, 10, 8\] \}\)/);
  assert.match(unsaved.text, /\(pc8\) \(now removed\)/);
  assert.deepEqual([unsaved.targets, unsaved.gone], [['pc2'], ['pc8']]);
  const goneRegion = ask({ format: F, kind: 'area', region: 'rg9', box: [5, 5, 1, 1] });
  assert.match(goneRegion.text, /Region rg9, which saved this shape, has been removed/);
  assert.deepEqual(goneRegion.gone, ['rg9']);

  const point = ask({ format: F, kind: 'point', x: 5, y: 5, color: '#ff0000', piece: 'pc2' });
  assert.match(point.text, /Selected point: \(5, 5\)\. Color there: #ff0000\. Deepest section containing the point: q/);
  assert.match(point.text, /Top visible piece there: \(pc2\) "빨강 위"/);
  assert.match(point.text, /Regions containing the point \(by bounding rectangle\): \(rg1\) "안쪽"/);
  assert.deepEqual(point.targets, ['pc2']);
  assert.match(ask({ format: F, kind: 'point', x: 39, y: 1, color: null, piece: null }).text, /Color there: transparent \(no visible pixel\)\..*\nNo piece is visible there/);

  assert.equal(ask({ format: 'aic.svg/selection-1', kind: 'pieces', pieces: ['pc1'] }).error, 'INVALID_INPUT');
  assert.equal(ask({ format: F, kind: 'area' }).error, 'INVALID_INPUT');
  assert.equal(ask({ format: F, kind: 'area', box: [0, 0, 1, 1], how: 'brush' }).error, 'INVALID_INPUT');
  assert.equal(ask({ format: F, kind: 'blob' }).error, 'INVALID_INPUT');
  assert.equal(callExtra('describeSelection', [{ records: {} }, { selection: { format: F, kind: 'point', x: 1, y: 1 }, redrawn: null }]).error, 'INVALID_STATE');
});
test('describeSelection: marks drawn with the mark pen, alone or with a selection, with the pieces and regions under them', async () => {
  const { w } = await started();
  ok(await send(w, [
    { op: 'piece.lift', input: { where: { rect: [0, 0, 20, 20] }, cut: false, name: '빨강 위' } },
    { op: 'region.add', input: { where: { rect: [2, 2, 10, 10] }, name: '안쪽' } },
  ]));
  const s = await snap(w);
  const before = JSON.stringify(callExtra('renderOutput', [s, { format: 'svg' }]));
  const ask = (selection: unknown) => callExtra('describeSelection', [s, { selection, redrawn: null }]);
  const F = 'aic.png/selection-1';
  const ring = { n: 1, color: '#e03131', colorName: 'red', width: 2, kind: 'pen', closed: true, points: [[2, 2], [14, 2], [14, 14], [2, 14]], bbox: [2, 2, 12, 12], over: { pieces: ['pc2', 'pc9'], regions: ['rg1'] } };
  const line = { n: 2, color: '#1971c2', colorName: 'blue', width: 1.5, kind: 'polyline', closed: false, points: [[30, 30], [38, 30]], bbox: [30, 30, 8, 0] };
  const alone = ask({ format: F, rev: 'h3', kind: 'marks', marks: [ring, line] });
  assert.match(alone.text, /^Selected at h3\. The person selected nothing in the picture and only drew marks \(canvas 40×40\)\./);
  assert.match(alone.text, /The person drew 2 marks on the screen to show what they mean, numbered as on the screen\. A mark is the person's explanation, not part of the picture: it is not in the work, not in read_image and not in the saved PNG/);
  assert.match(alone.text, /- Mark 1: red \(#e03131\), a freehand line closed into a shape, width 2, bounding rectangle x 2~14 y 2~14\(12×12\), points \[\[2,2\],\[14,2\],\[14,14\],\[2,14\]\]/);
  assert.match(alone.text, /Under mark 1: pieces seen under it on the screen \(top first\): \(pc2\) "빨강 위", \(pc9\) \(now removed\); regions it touches: \(rg1\) "안쪽"\./);
  assert.match(alone.text, /- Mark 2: blue \(#1971c2\), straight lines, width 1\.5/);
  assert.match(alone.text, /Under mark 2: visible pieces whose covered area overlaps it \(estimate, top first\): \(pc1\) "halves"\./);
  assert.match(alone.text, /give where as \{ "rect": \[x, y, w, h\] \} from the bounding rectangle, or as \{ "polygon": points \} from a closed mark/);
  assert.deepEqual([alone.targets, alone.gone], [['pc2', 'rg1', 'pc1'], ['pc9']]);
  // with a selection: the selection first, then the marks
  const both = ask({ format: F, kind: 'pieces', pieces: ['pc1'], labels: ['halves'], marks: [{ ...line, n: 1 }] });
  assert.match(both.text, /The person clicked 1 piece[\s\S]*The person drew 1 mark on the screen[\s\S]*- Mark 1: blue/);
  assert.deepEqual(both.targets, ['pc1']);
  // a long mark is shown by 60 evenly spaced points, first and last kept
  const long = { ...line, kind: 'pen', points: Array.from({ length: 200 }, (_, i) => [i / 5, 20]), bbox: [0, 20, 39.8, 0] };
  const many = ask({ format: F, kind: 'marks', marks: [long] });
  assert.match(many.text, /60 of its 200 points, evenly spaced: \[\[0,20\],/);
  assert.match(many.text, /\[39\.8,20\]\]/);
  // wrong marks are refused
  for (const bad of [[], [{ ...line, color: 'red' }], [{ ...line, points: [] }], [{ ...line, kind: 'spray' }], [{ ...line, over: { pieces: 'pc1' } }], Array.from({ length: 21 }, () => line)]) {
    assert.equal(ask({ format: F, kind: 'marks', marks: bad }).error, 'INVALID_INPUT', JSON.stringify(bad).slice(0, 80));
  }
  assert.equal(ask({ format: F, kind: 'marks' }).error, 'INVALID_INPUT');
  assert.equal(ask({ format: F, kind: 'point', x: 1, y: 1, marks: [{ ...line, width: 0 }] }).error, 'INVALID_INPUT');
  // marks are only words for the AI: the picture is the same
  assert.equal(JSON.stringify(callExtra('renderOutput', [s, { format: 'svg' }])), before);
});

// --- 출력과 그린 결과의 픽셀(6절) ---

test('renderOutput: svg 만, 그림판이 없으면 거절, 파일 이름, 고른 모양은 한 번만 넣는다', async () => {
  assert.equal(callExtra('renderOutput', [{ records: {} }, { format: 'html' }]).error, 'UNSUPPORTED_CAPABILITY');
  assert.equal(callExtra('renderOutput', [{ records: {} }, { format: 'png' }]).error, 'UNSUPPORTED_CAPABILITY');
  assert.equal(callExtra('renderOutput', [{ records: {} }, { format: 'svg' }]).error, 'INVALID_STATE');
  const { w } = await started({ image: { name: 'Otter Photo.PNG', data: HALVES } });
  const mask = maskPng(8, 8, (x) => x < 4);
  ok(await send(w, [
    { op: 'region.add', as: '$m', input: { where: { mask: { x: 2, y: 2, w: 8, h: 8, data: mask } }, auto: true } },
    { op: 'piece.lift', input: { where: '$m' } },
  ]));
  const s = await snap(w);
  const out = callExtra('renderOutput', [s, { format: 'svg', revision: 'h3' }]);
  assert.equal(out.mediaType, 'image/svg+xml; charset=utf-8');
  assert.equal(out.fileName, 'Otter Photo.svg');
  assert.deepEqual(out.basis, { canvas: 'cv1', revision: 'h3', pieces: 2, shown: 2 });
  assert.equal(out.content.split(`id="m-${maskKey(mask)}"`).length, 2, '같은 고른 모양(뗀 조각의 보이는 곳, 원래 조각의 지운 곳, 영역)은 SVG 에 한 번 들어간다');
  assert.equal(out.content.split('id="i-im1"').length, 2);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [s, { format: 'svg', revision: 'h3' }]), JSON.stringify));
  // 그림 파일이 없어지면 이름은 picture 다
  const blank = await world('sqlite::memory:', [pngPlugin]);
  ok(await blank.apply(blank.ai, blank.first, [{ op: 'canvas.start', input: { width: 10, height: 10 } }]));
  const empty = callExtra('renderOutput', [await snap(blank), { format: 'svg' }]);
  assert.equal(empty.fileName, 'picture.svg');
  assert.equal(empty.content, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><defs></defs></svg>');
});

test('그린 결과: 떼어 옮긴 조각(오려 내기와 복사), 지운 곳, 숨긴 조각', async () => {
  const cut = await started();
  ok(await send(cut.w, [
    { op: 'piece.lift', as: '$a', input: { where: { rect: [0, 0, 10, 10] } } },
    { op: 'piece.place', input: { piece: '$a', move: [20, 20] } },
  ]));
  let d = await drawn(cut.w);
  assert.deepEqual([d.width, d.height], [40, 40]);
  see(d, 5, 5, isClear, '오려 낸 빈 곳(투명)');
  see(d, 25, 25, isRed, '옮긴 빨강 조각');
  see(d, 15, 15, isRed, '그대로인 빨강');
  see(d, 35, 35, isBlue, '그대로인 파랑');
  see(d, 31, 31, isBlue, '옮긴 조각 밖');

  const copy = await started();
  ok(await send(copy.w, [
    { op: 'piece.lift', as: '$a', input: { where: { rect: [0, 0, 10, 10] }, cut: false } },
    { op: 'piece.place', input: { piece: '$a', move: [20, 20] } },
    { op: 'piece.erase', input: { where: { rect: [30, 0, 10, 10] }, piece: 'pc1' } },
  ]));
  d = await drawn(copy.w);
  see(d, 5, 5, isRed, '복사해 뗀 원래 자리');
  see(d, 25, 25, isRed, '옮긴 빨강 조각');
  see(d, 35, 5, isClear, '지운 곳');
  see(d, 35, 15, isBlue, '지운 곳 밖');
  // 숨긴 조각은 그리지 않는다
  ok(await send(copy.w, [{ op: 'piece.set', input: { piece: 'pc1', hidden: true } }]));
  d = await drawn(copy.w);
  assert.ok(!d.svg.includes('data-piece="pc1"'));
  see(d, 5, 5, isClear, '숨긴 조각의 자리');
  see(d, 25, 25, isRed, '보이는 조각');
  // 되살리면 지운 곳이 돌아온다
  ok(await send(copy.w, [{ op: 'piece.set', input: { piece: 'pc1', hidden: false } }, { op: 'piece.unerase', input: { piece: 'pc1' } }]));
  see(await drawn(copy.w), 35, 5, isBlue, '되살린 곳');
});

test('그린 결과: 돌린 조각에서 뗀 곳은 그림판에서 고른 그 위치다(m)', async () => {
  const { w } = await started();
  ok(await send(w, [{ op: 'piece.place', input: { piece: 'pc1', rotate: 90 } }]));
  let d = await drawn(w);
  // 시계 방향으로 90도 돌리면 왼쪽의 빨강이 위로 간다
  see(d, 20, 5, isRed, '돌린 뒤 위쪽');
  see(d, 20, 35, isBlue, '돌린 뒤 아래쪽');
  ok(await send(w, [
    { op: 'piece.lift', input: { where: { rect: [0, 0, 40, 10] }, cut: false, name: '위쪽 띠' } },
    { op: 'piece.set', input: { piece: 'pc1', hidden: true } },
  ]));
  d = await drawn(w);
  for (const x of [2, 20, 37]) see(d, x, 5, isRed, '뗀 위쪽 띠');
  see(d, 20, 15, isClear, '띠 아래');
  // m 이 없으면 안쪽의 위쪽 띠를 돌린 오른쪽 세로 띠가 보였을 것이다
  see(d, 35, 30, isClear, '오른쪽 세로 띠');
  // 크기를 바꾸고 옮겨도 고른 모양(mask)이 함께 따라간다
  const mask = await started();
  const m = maskPng(10, 10, (x) => x < 5);
  ok(await send(mask.w, [
    { op: 'piece.place', input: { piece: 'pc1', move: [5, 0] } },
    { op: 'piece.lift', as: '$a', input: { where: { mask: { x: 5, y: 10, w: 10, h: 10, data: m } }, cut: true } },
    { op: 'piece.place', input: { piece: '$a', move: [5, 20] } },
  ]));
  d = await drawn(mask.w);
  see(d, 6, 12, isClear, '고른 모양으로 오려 낸 곳(왼쪽 반)');
  see(d, 12, 12, isRed, '고른 모양에서 고르지 않은 곳(오른쪽 반)');
  see(d, 6, 32, isRed, '옮긴 고른 모양 조각');
  see(d, 12, 32, isRed, '옮긴 조각의 오른쪽 반은 비고 아래의 빨강이 보인다');
  see(d, 2, 32, isClear, '옮겨 생긴 왼쪽 빈 곳');
});

test('그린 결과: 자르면 그림판의 크기와 그림의 위치가 맞는다', async () => {
  const { w } = await started();
  ok(await send(w, [{ op: 'canvas.crop', input: { where: { rect: [10, 10, 20, 20] } } }]));
  const d = await drawn(w);
  assert.deepEqual([d.width, d.height], [20, 20]);
  see(d, 5, 5, isRed, '예전 (15, 15)');
  see(d, 15, 5, isBlue, '예전 (25, 15)');
  see(d, 9, 19, isRed, '예전 (19, 29)');
  see(d, 10, 19, isBlue, '예전 (20, 29)');
});

// --- 실제 엔진을 거친 흐름 ---

test('엔진 흐름: 시작, 떼기, 옮기기, 색 바꾸기, 지우기, 자르기, 되돌리기', async () => {
  const { w, r } = await started({ sample: 'apple' });
  const r1 = ok(await send(w, [
    { op: 'piece.lift', as: '$잎', input: { where: { ellipse: [41, 15, 11, 7] }, name: '잎' } },
    { op: 'piece.place', input: { piece: '$잎', move: [6, -4], rotate: 15 } },
  ]));
  assert.deepEqual(r1.ids, { $잎: 'pc2' });
  assert.match(r1.summary, /^Lifted piece \(pc2 "잎"\): cut out ellipse .* from pc1\("Apple"\)/);
  const r2 = ok(await send(w, [
    { op: 'piece.lift', as: '$몸통', input: { where: { ellipse: [32, 39, 24, 18] }, from: 'pc1', cut: false, name: '몸통' } },
    { op: 'piece.adjust', input: { piece: '$몸통', hue: 100 } },
  ]));
  assert.equal(r2.ids.$몸통, 'pc3');
  const before = await drawn(w);
  ok(await send(w, [{ op: 'piece.erase', input: { where: { rect: [28, 6, 8, 6] }, piece: 'pc1' } }]));
  const r3 = ok(await send(w, [{ op: 'canvas.crop', input: { where: { rect: [4, 0, 56, 60] } } }]));
  assert.match(r3.summary, /from 64×64 to 56×60/);
  const cropped = await drawn(w);
  assert.deepEqual([cropped.width, cropped.height], [56, 60]);
  assert.deepEqual(cropped.at(28, 40), before.at(32, 40), '자른 뒤에도 같은 자리의 색이다');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  // 되돌리기: 색 바꾸기 앞으로 돌아가면 몸통 조각이 없어지고 잎은 남는다
  ok(await w.engine.restore(w.ai, { requestId: 'back', base: await w.latest(), to: r1.revision }));
  const back = await snap(w);
  assert.deepEqual(Object.keys(back.records).filter((x) => !x.startsWith('p') || x.startsWith('pc')).sort(), ['cv1', 'im1', 'pc1', 'pc2']);
  assert.equal((back.records.cv1.content as { width: number }).width, 64);
  assert.equal((back.records.pc1.content as { holes: unknown[] }).holes.length, 1, '잎을 오려 낸 곳만 남는다');
  ok(await w.engine.restore(w.ai, { requestId: 'start', base: await w.latest(), to: r.revision }));
  assert.deepEqual((await content(w, 'pc1'))!.holes, []);
  assert.equal(await content(w, 'pc2'), undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

// --- 작업의 파일로 넣은 그림(13절, 0.2.0) ---

const planOp = (s: StateSnapshot, op: string, input: Record<string, unknown>) => runner.call(pngPlugin, 'plan', [s, { op, input }, { tempNames: [], stepIndex: 0 }]) as any;
const facts = (extra: Record<string, unknown> = {}) => ({ kind: 'image', mediaType: 'image/jpeg', bytes: 52000, fileName: 'Otter Photo.jpg', large: false, originalRemoved: false, width: 640, height: 480, ...extra });
const nearRgba = (c: number[], want: number[], what: string) => c.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 6, `${what}: ${c} 가 ${want} 와 다르다`));

test('작업의 파일: canvas.start 와 piece.add 는 image { file, width, height, mime } 를 받고, 사실이 없으면 크기를 입력에서 받는다', async () => {
  const { w, r } = await started({ image: { file: 'file-3', width: 30, height: 20, mime: 'image/jpeg' } });
  assert.equal(r.summary, 'Started canvas (cv1): image file "picture.jpg", JPEG 30×20, work file file-3. Made image file im1 and the first piece pc1, which shows the whole picture.');
  assert.deepEqual(await content(w, 'im1'), { name: 'picture.jpg', mime: 'image/jpeg', width: 30, height: 20, bytes: 0, file: 'file-3' });
  assert.deepEqual(await content(w, 'cv1'), { width: 30, height: 20, source: null, reason: '' });
  assert.equal((await content(w, 'pc1'))!.name, 'picture');
  const r2 = ok(await send(w, [{ op: 'piece.add', input: { image: { file: 'file-4', name: 'sticker.gif', width: 10, height: 10, mime: 'image/gif', bytes: 321 } } }]));
  assert.equal(r2.summary, 'Added piece (pc2 "sticker"): put image file "sticker.gif" (GIF 10×10, 321 bytes, work file file-4) in as image file im2 and placed it on top. Move (10, 5).');
  // mime 을 빼면 PNG 로 본다. 같은 파일을 두 그림 파일이 가리켜도 된다
  ok(await send(w, [{ op: 'piece.add', input: { image: { file: 'file-4', width: 10, height: 10 } } }]));
  assert.deepEqual(await content(w, 'im3'), { name: 'picture.png', mime: 'image/png', width: 10, height: 10, bytes: 0, file: 'file-4' });
  const f = async (image: unknown) => fail(await send(w, [{ op: 'piece.add', input: { image } }]), 'INVALID_INPUT').summary;
  assert.match(await f({ file: 'photo.jpg', width: 1, height: 1 }), /image\.file is a work file id such as file-3 \(from add_file or the screen\)\. Received: "photo\.jpg"/);
  assert.match(await f({ file: 'file-0', width: 1, height: 1 }), /image\.file is a work file id/);
  assert.match(await f({ file: 'file-5' }), /Give image\.width and image\.height, the size of the picture in pixels from add_file or the screen \(the logic did not receive the facts of file-5\)/);
  assert.match(await f({ file: 'file-5', width: 5000, height: 10 }), /must be 1 to 4096 pixels \(file-5 is 5000×10\)/);
  assert.match(await f({ file: 'file-5', width: 1.5, height: 10 }), /image\.width is the width of the picture in pixels, a whole number/);
  assert.match(await f({ file: 'file-5', width: 10, height: 10, mime: 'image/webp' }), /file-5 is a WebP picture, which the core cannot draw\. Ask the person to drop the picture onto the screen\. The screen turns it into PNG/);
  assert.match(await f({ file: 'file-5', width: 10, height: 10, mime: 'image/bmp' }), /image\.mime is one of image\/png, image\/jpeg, image\/gif/);
  assert.match(await f({ file: 'file-5', data: HALVES, width: 10, height: 10 }), /Unknown fields for image: data\. Accepted fields: file, name, width, height, mime, bytes/);
  assert.match(await f({ file: 'file-5', width: 10, height: 10, bytes: -1 }), /image\.bytes is the file size, a whole number of bytes/);
  assert.match(await f({ file: 'file-5', width: 10, height: 10, name: 'a\nb.jpg' }), /line breaks or control characters/);
  // 파일 모양은 4MB 와 data 글자 합에 들지 않는다. 화면 데이터에는 형식과 파일 id 가 있다
  assert.deepEqual((await screen(w)).images.map((x) => [x.id, x.mime, x.file]), [['im1', 'image/jpeg', 'file-3'], ['im2', 'image/gif', 'file-4'], ['im3', 'image/png', 'file-4']]);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('작업의 파일: 코어가 plan 에 사실을 건네면 크기, 형식, 이름을 사실에서 얻고, 입력과 다르거나 그리지 못하는 파일이면 거절한다', () => {
  const s = {
    records: {},
    files: {
      'file-3': facts(),
      'file-4': { kind: 'text', mediaType: 'text/plain; charset=utf-8', bytes: 30, fileName: 'notes.txt', large: false, originalRemoved: false },
      'file-5': facts({ mediaType: 'image/webp', fileName: 'a.webp' }),
      'file-6': facts({ width: 5000, height: 10 }),
      'file-7': facts({ mediaType: 'image/svg+xml', fileName: 'a.svg' }),
      'file-8': facts({ fileName: 'tab\tname.jpg' }),
    },
  } as unknown as StateSnapshot;
  const p = planOp(s, 'canvas.start', { image: { file: 'file-3' } });
  assert.equal(p.error, undefined, p.summary);
  assert.deepEqual(p.changes[1].after, { name: 'Otter Photo.jpg', mime: 'image/jpeg', width: 640, height: 480, bytes: 52000, file: 'file-3' });
  assert.deepEqual(p.changes[0].after, { width: 640, height: 480, source: null, reason: '' });
  assert.equal(p.changes[2].after.name, 'Otter Photo');
  assert.equal(p.summary, 'Started canvas ($~0.0): image file "Otter Photo.jpg", JPEG 640×480, 52000 bytes, work file file-3. Made image file $~0.1 and the first piece $~0.2, which shows the whole picture.');
  // 사실과 같은 값과 이름은 받는다. 사실의 파일 이름에 든 제어 글자는 빈칸이 된다
  assert.equal(planOp(s, 'canvas.start', { image: { file: 'file-3', width: 640, height: 480, mime: 'image/jpeg', bytes: 52000, name: 'otter.jpg' } }).changes[1].after.name, 'otter.jpg');
  assert.equal(planOp(s, 'canvas.start', { image: { file: 'file-8' } }).changes[1].after.name, 'tab name.jpg');
  const bad = (image: unknown) => {
    const r = planOp(s, 'canvas.start', { image });
    assert.equal(r.error, 'INVALID_INPUT', JSON.stringify(r));
    return r.summary as string;
  };
  assert.match(bad({ file: 'file-3', width: 600, height: 480 }), /image says 600×480, but file-3 is 640×480\. Leave width and height out/);
  assert.match(bad({ file: 'file-3', height: 400 }), /image says \?×400, but file-3 is 640×480/);
  assert.match(bad({ file: 'file-3', mime: 'image/png' }), /image\.mime is image\/png, but file-3 is image\/jpeg\. Leave mime out/);
  assert.match(bad({ file: 'file-3', bytes: 1 }), /image\.bytes is 1, but file-3 is 52000 bytes/);
  assert.match(bad({ file: 'file-4' }), /file-4 \("notes\.txt"\) is not a picture file \(text\/plain; charset=utf-8\)\. Add a PNG, JPEG or GIF picture/);
  assert.match(bad({ file: 'file-5' }), /file-5 is a WebP picture, which the core cannot draw/);
  assert.match(bad({ file: 'file-6' }), /1 to 4096 pixels \(file-6 is 5000×10\)/);
  assert.match(bad({ file: 'file-7' }), /file-7 is image\/svg\+xml, which the core cannot draw\. Only PNG, JPEG and GIF picture files are accepted/);
  // 사실이 없는 파일 id(없는 파일)는 크기를 입력에서 받는다
  assert.match(bad({ file: 'file-9' }), /Give image\.width and image\.height/);
  assert.equal(planOp(s, 'canvas.start', { image: { file: 'file-9', width: 4, height: 4 } }).error, undefined);
});

test('작업의 파일: validate 는 두 모양을 받고, 파일 모양은 4MB 한도와 data 글자 합에 들지 않는다', () => {
  const cv = rec('cv1', 'canvas', { width: 40, height: 40, source: null, reason: '' });
  const fileImage = (extra: Record<string, unknown> = {}) => ({ name: 'p.jpg', mime: 'image/jpeg', width: 40, height: 40, bytes: 0, file: 'file-3', ...extra });
  assert.deepEqual(validate(state(cv, rec('im1', 'image', fileImage()), rec('pc1', 'piece', piece('im1'))), ['cv1', 'im1', 'pc1']), []);
  assert.deepEqual(validate(state(cv, rec('im1', 'image', fileImage({ bytes: 900_000_000 }))), ['im1']), [], '파일 하나의 한도는 코어의 것이다');
  for (const extra of [{ mime: 'image/webp' }, { file: 'photo.jpg' }, { data: HALVES }, { bytes: -1 }, { width: 5000 }, { name: '' }]) {
    assert.deepEqual(validate(state(cv, rec('im1', 'image', fileImage(extra))), ['im1']), ['bad_image'], JSON.stringify(extra));
  }
  assert.deepEqual(validate(state(cv, rec('im1', 'image', { ...image(HALVES), mime: 'image/jpeg' })), ['im1']), ['bad_image'], 'base64 모양은 PNG 뿐이다');
  // data 글자 합: 넘은 상태에서 파일 모양을 더하는 것은 받고, base64 를 더하는 것은 막는다
  const fat = 'A'.repeat(3_500_000);
  const fatImage = (id: string) => rec(id, 'image', { name: 'f.png', mime: 'image/png', width: 1, height: 1, bytes: (fat.length / 4) * 3, data: fat });
  const m = { kind: 'mask', x: 0, y: 0, w: 1, h: 1, key: `mk00000000-${(8).toString(36)}`, data: 'AAAAAAAA' };
  const over = [cv, fatImage('im1'), fatImage('im2'), rec('rg1', 'region', { name: 'x', note: '', auto: false, shape: m })];
  assert.deepEqual(validate(state(...over, rec('im3', 'image', fileImage())), ['im3']), []);
  assert.deepEqual(validate(state(...over, rec('im3', 'image', image(TINY()))), ['im3']), ['too_much_data']);
});

test('작업의 파일: renderOutput 은 asset:<그림 파일 id> 를 그리고 보이는 조각이 쓰는 파일만 assets 로 낸다. 보기 조건도 같고, data: 범위는 파일 그림을 주지 않는다', async () => {
  const { w } = await started({ image: { file: 'file-3', width: 40, height: 40, mime: 'image/jpeg' } });
  ok(await send(w, [
    { op: 'piece.add', input: { image: { name: 'b.png', data: TINY() } } },
    { op: 'piece.add', input: { image: { file: 'file-4', width: 8, height: 8 } } },
  ]));
  ok(await send(w, [{ op: 'piece.set', input: { piece: 'pc3', hidden: true } }]));
  const s = await snap(w);
  assert.equal((s.records.im2.content as { file?: string }).file, 'file-1', 'b.png 는 실제 코어에 넣은 작업의 파일이다');
  const out = callExtra('renderOutput', [s, { format: 'svg', revision: 'h3' }]);
  assert.deepEqual(out.assets, [{ key: 'im1', file: 'file-3' }, { key: 'im2', file: 'file-1' }], '숨긴 조각(pc3)이 쓰는 file-4 는 넣지 않는다');
  assert.match(out.content, /<image id="i-im1" width="40" height="40" href="asset:im1"\/>/);
  assert.match(out.content, /<image id="i-im2" width="2" height="2" href="asset:im2"\/>/);
  assert.doesNotMatch(out.content, /file-4|i-im3/);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [s, { format: 'svg', revision: 'h3' }]), JSON.stringify));
  // 보기 조건도 그린 그림의 파일만 낸다
  assert.deepEqual(callExtra('renderOutput', [s, { format: 'svg', view: { piece: 'pc1' } }]).assets, [{ key: 'im1', file: 'file-3' }, { key: 'im2', file: 'file-1' }], 'pc1 의 자리에는 가운데의 pc2 도 보인다');
  assert.deepEqual(callExtra('renderOutput', [s, { format: 'svg', view: { piece: 'pc1', alone: true } }]).assets, [{ key: 'im1', file: 'file-3' }]);
  assert.deepEqual(callExtra('renderOutput', [s, { format: 'svg', view: { piece: 'pc2', alone: true } }]).assets, [{ key: 'im2', file: 'file-1' }]);
  // 옛 작업의 base64 그림 파일은 data: 주소로 그리고 assets 에 넣지 않는다. 파일 그림이 없는 곳이면 assets 칸이 없다
  const old = { ...s, records: { ...s.records, im2: { ...s.records.im2, content: { name: 'b.png', mime: 'image/png', width: 2, height: 2, bytes: Buffer.from(TINY(), 'base64').length, data: TINY() } } } };
  const oldOut = callExtra('renderOutput', [old, { format: 'svg', revision: 'h3' }]);
  assert.deepEqual(oldOut.assets, [{ key: 'im1', file: 'file-3' }]);
  assert.ok(oldOut.content.includes(`<image id="i-im2" width="2" height="2" href="data:image/png;base64,${TINY()}"/>`));
  assert.equal(callExtra('renderOutput', [old, { format: 'svg', view: { piece: 'pc2', alone: true } }]).assets, undefined);
  const plain = callExtra('renderOutput', [await snap((await started({ sample: 'apple' })).w), { format: 'svg' }]);
  assert.equal('assets' in plain, false, 'base64 그림(샘플)만이면 assets 칸이 없다');
  // 코어가 건넨 사실이 그림이 아니거나 그리지 못하는 형식이면 그 그림은 빈 곳이다(코어의 빠진 파일 자리와 같은 이름). 파일 그림이 im1 하나인 old 로 본다
  const off = callExtra('renderOutput', [{ ...old, files: { 'file-3': facts({ kind: 'other', mediaType: 'application/octet-stream', width: undefined, height: undefined }) } }, { format: 'svg' }]);
  assert.equal(off.assets, undefined);
  assert.match(off.content, /<image id="i-im1" width="40" height="40" href="#aic-missing-file"\/>/);
  const webp = callExtra('renderOutput', [{ ...old, files: { 'file-3': facts({ mediaType: 'image/webp' }) } }, { format: 'svg' }]);
  assert.match(webp.content, /href="#aic-missing-file"/);
  assert.deepEqual(callExtra('renderOutput', [{ ...old, files: { 'file-3': facts({ width: 40, height: 40 }) } }, { format: 'svg' }]).assets, [{ key: 'im1', file: 'file-3' }]);
  // data: 범위는 base64 그림과 고른 모양만 준다. 파일 그림의 이름을 청하면 readFile 로 읽으라고 거절한다
  const err = await w.reads.readConcept(w.ai, { target: 'data:im1' }, null, { forScreen: true }).catch((e) => e);
  assert.equal(err.code, 'INVALID_INPUT');
  assert.match(err.message, /im1 is the work file file-3\. The data: scope gives only base64 pictures and selection shapes\. Read a work file with readFile/);
  assert.match((await w.reads.readConcept(w.ai, { target: 'data:im2' }, null, { forScreen: true }).catch((e) => e)).message, /im2 is the work file file-1\./);
  // 옛 base64 그림 파일은 data: 범위로 준다
  assert.deepEqual((runner.call(pngPlugin, 'project', [old, { target: 'data:im2' }, []]) as { json: unknown }).json, { data: { im2: TINY() } });
  assert.match((runner.call(pngPlugin, 'project', [old, { targets: ['data:im2', 'data:im1'] }, []]) as { error: string; summary: string }).summary, /^im1 is the work file file-3\./);
});

test('작업의 파일: read_concept 의 그림 파일 줄은 형식과 파일 id 를 적고, 사실이 record 와 다르거나 그리지 못하면 그 줄에 적는다', async () => {
  const { w } = await started({ image: { file: 'file-3', width: 40, height: 40, mime: 'image/jpeg' } });
  const s = await snap(w);
  const read = (files?: Record<string, unknown>) => (runner.call(pngPlugin, 'project', [{ ...s, ...(files ? { files: files as Record<string, WorkFileFacts> } : {}) }, null, []]) as { text: string }).text;
  assert.match(read(), /- \(im1\) "picture\.jpg" JPEG 40×40, work file file-3\n/, '사실을 건네지 않는 코어');
  assert.match(read({ 'file-3': facts({ width: 40, height: 40, bytes: 900 }) }), /- \(im1\) "picture\.jpg" JPEG 40×40, 900 bytes, work file file-3\n/);
  assert.match(read({ 'file-3': facts({ width: 80, height: 60, bytes: 900, mediaType: 'image/png' }) }), /- \(im1\) "picture\.jpg" JPEG 40×40, 900 bytes, work file file-3\. The actual file is 80×60 PNG\. It is drawn at the size in this record \(40×40\)\n/);
  assert.match(read({ 'file-3': { kind: 'text', mediaType: 'text/plain', bytes: 5, fileName: 'a.txt', large: false, originalRemoved: false } }), /work file file-3\. The work file is not a picture \(text\/plain\), so the image file is not drawn\n/);
  assert.match(read({ 'file-3': facts({ width: 40, height: 40, mediaType: 'image/webp' }) }), /work file file-3\. The work file is WebP, which the core cannot draw, so the image file is not drawn\. Ask the person to drop the picture onto the screen, which turns it into PNG\n/);
  assert.match(read({}), /work file file-3\. This work file is missing from this work, so the image file is not drawn\n/);
  assert.match(read({ 'file-3': facts({ width: 40, height: 40, originalRemoved: true }) }), /work file file-3\. The original file was removed, so the reduced picture is drawn\n/);
});

test('작업의 파일: 실제 코어에 넣은 JPEG 와 GIF 를 그 파일 id 로 넣고, read_image 에서 코어가 asset: 자리에 파일을 넣어 그린다', async () => {
  const w = await world('sqlite::memory:', [pngPlugin]);
  const files = new WorkFiles(w.engine, w.reads);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-png-files-'));
  const put = async (name: string, bytes: Buffer) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, bytes);
    return (await files.add(w.ai, p, name)).file;
  };
  try {
    const jpg = await put('gray.jpg', encodeJpeg(32, 16, 200));
    assert.deepEqual([jpg.kind, jpg.mediaType, jpg.width, jpg.height], ['image', 'image/jpeg', 32, 16]);
    const gif = await put('blue.gif', encodeGif(8, 8));
    ok(await w.apply(w.ai, w.first, [{ op: 'canvas.start', input: { image: { file: jpg.id, name: jpg.fileName, width: jpg.width, height: jpg.height, mime: jpg.mediaType } } }]));
    ok(await send(w, [{ op: 'piece.add', input: { image: { file: gif.id, width: 8, height: 8, mime: 'image/gif' }, move: [24, 8] } }]));
    const screens = new ConceptScreens(w.engine, w.reads);
    const out = await screens.readImage(w.ai, { size: 32 });
    const img = decodePng(out.png.bytes);
    assert.deepEqual([img.width, img.height], [32, 16]);
    nearRgba(img.rgba(4, 4), [200, 200, 200, 255], 'JPEG 의 회색');
    nearRgba(img.rgba(28, 12), [0, 128, 255, 255], 'GIF 의 파랑');
    // 보기 조건도 같은 파일로 그린다
    const part = await screens.readImage(w.ai, { size: 16, view: { region: { x: 24, y: 8, w: 8, h: 8 } } });
    nearRgba(decodePng(part.png.bytes).rgba(8, 8), [0, 128, 255, 255], '보기 조건의 GIF');
    // 코어가 project 에 건넨 사실로 읽는 글을 쓴다. 이름을 주지 않은 GIF 는 코어가 plan 에 사실을 건네면 그 파일 이름이고, 아니면 picture.gif 다
    assert.match(await aiText(w), new RegExp(`- \\(im1\\) "gray\\.jpg" JPEG 32×16, \\d+ bytes, work file ${jpg.id}\\n- \\(im2\\) "(blue|picture)\\.gif" GIF 8×8, \\d+ bytes, work file ${gif.id}\\n`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await w.storage.close();
  }
});

// --- 옛 base64 그림 파일을 작업의 파일로(image.toFile, 0.3.0) ---

/** base64 PNG 와 같은 파일이라고 코어가 건넬 사실. extra 로 한 가지씩 다르게 한다. */
const pngFacts = (data: string, extra: Record<string, unknown> = {}) => {
  const h = pngHead(data, 'x', 1e7);
  return { kind: 'image', mediaType: 'image/png', bytes: h.bytes, fileName: 'a.png', large: false, originalRemoved: false, width: h.width, height: h.height, ...extra };
};
/** 옛 작업: base64 그림 파일 im1(HALVES, "a.png")과 그것을 쓰는 조각 둘(pc2 는 뗀 조각). */
const oldWork = (files: Record<string, unknown> = {}) =>
  ({
    ...state(
      rec('cv1', 'canvas', { width: 40, height: 40, source: null, reason: '' }),
      rec('im1', 'image', image(HALVES)),
      rec('pc1', 'piece', piece('im1')),
      rec('pc2', 'piece', piece('im1', { order: 'W', clip: [{ kind: 'rect', x: 0, y: 0, w: 10, h: 10, m: null }], from: 'pc1' })),
    ),
    files,
  }) as unknown as StateSnapshot;
const withRecord = (s: StateSnapshot, id: string, c: unknown) => ({ ...s, records: { ...s.records, [id]: { ...s.records[id], content: c } } }) as StateSnapshot;

test('image.toFile: 옛 base64 그림 파일을 같은 PNG 의 작업의 파일로 바꾸고, 조각과 그림은 그대로다', () => {
  const s = oldWork({ 'file-2': pngFacts(HALVES) });
  const p = planOp(s, 'image.toFile', { image: 'im1', file: 'file-2' });
  assert.equal(p.error, undefined, p.summary);
  assert.equal(p.summary, 'Stored image file im1 "a.png" as the work file file-2 instead of base64 text. The picture does not change.');
  assert.deepEqual(p.changes, [{ id: 'im1', type: 'image', after: { name: 'a.png', mime: 'image/png', width: 40, height: 40, bytes: HALVES_BYTES, file: 'file-2' } }], '조각은 바꾸지 않는다');
  // 바꾼 상태는 검사를 지나고, 그 그림 파일을 asset:im1 로 그린다. 그 자리에 같은 바이트를 넣으면 바꾸기 전의 SVG 와 같은 글이다
  const next = withRecord(s, 'im1', p.changes[0].after);
  assert.deepEqual(validate(next, ['im1']), []);
  const out = callExtra('renderOutput', [next, { format: 'svg' }]);
  assert.deepEqual(out.assets, [{ key: 'im1', file: 'file-2' }]);
  assert.ok(!out.content.includes(HALVES.slice(100, 140)), 'SVG 에 base64 가 없다');
  const before = callExtra('renderOutput', [s, { format: 'svg' }]);
  assert.equal(before.assets, undefined);
  assert.equal(out.content.replace('href="asset:im1"', `href="data:image/png;base64,${HALVES}"`), before.content);
  // 이미 파일이면 다시 바꾸지 않는다
  const again = planOp(next, 'image.toFile', { image: 'im1', file: 'file-2' });
  assert.equal(again.error, 'INVALID_STATE');
  assert.equal(again.summary, 'im1 is already the work file file-2');
});

test('image.toFile: 없는 그림 파일, 잘못된 입력, 파일 id, 사실이 없는 파일, 같은 그림이 아닌 파일을 거절한다', () => {
  const s = oldWork({
    'file-2': pngFacts(HALVES),
    'file-3': pngFacts(HALVES, { kind: 'text', mediaType: 'text/plain' }),
    'file-4': pngFacts(HALVES, { mediaType: 'image/jpeg' }),
    'file-5': pngFacts(HALVES, { width: 41 }),
    'file-6': pngFacts(HALVES, { height: 39 }),
    'file-7': pngFacts(HALVES, { bytes: HALVES_BYTES + 1 }),
    'file-8': pngFacts(HALVES, { width: undefined, height: undefined }),
    'file-9': pngFacts(HALVES, { mediaType: 'image/webp' }),
  });
  const bad = (input: Record<string, unknown>, code: string, at = s) => {
    const r = planOp(at, 'image.toFile', input);
    assert.equal(r.error, code, JSON.stringify(r));
    return r.summary as string;
  };
  assert.match(bad({ image: 'im9', file: 'file-2' }, 'TARGET_NOT_FOUND'), /^Cannot find image im9 given in image/);
  assert.match(bad({ image: 'pc1', file: 'file-2' }, 'INVALID_INPUT'), /^pc1 given in image is a piece, not an image file/);
  assert.match(bad({ file: 'file-2' }, 'INVALID_INPUT'), /^image needs the id of an image file/);
  assert.match(bad({ image: 'im1', file: 'file-2', name: 'b.png' }, 'INVALID_INPUT'), /^Unknown fields for image\.toFile: name\. Accepted fields: image, file/);
  for (const file of ['photo.png', 'file-0', 2, undefined]) assert.match(bad({ image: 'im1', file }, 'INVALID_INPUT'), /^file is a work file id such as file-3\. Received: /, String(file));
  assert.equal(bad({ image: 'im1', file: 'file-10' }, 'INVALID_STATE'), 'The logic did not receive the facts of file-10, so it cannot check that the file is the same picture. This needs AIC 0.3.11 or later');
  assert.equal(bad({ image: 'im1', file: 'file-5' }, 'INVALID_INPUT'), `file-5 (image/png, 41×40, ${HALVES_BYTES} bytes) is not the same picture as im1 (PNG, 40×40, ${HALVES_BYTES} bytes). Upload the bytes of im1 as they are`);
  assert.match(bad({ image: 'im1', file: 'file-8' }, 'INVALID_INPUT'), /^file-8 \(image\/png, \?×\?, \d+ bytes\) is not the same picture/);
  for (const file of ['file-3', 'file-4', 'file-6', 'file-7', 'file-9']) {
    assert.match(bad({ image: 'im1', file }, 'INVALID_INPUT'), new RegExp(`^${file} \\(.+\\) is not the same picture as im1 \\(PNG, 40×40, ${HALVES_BYTES} bytes\\)\\. Upload the bytes of im1 as they are`), file);
  }
  // 이미 파일인 그림 파일은 파일 id 를 보기 전에 거절한다
  const done = withRecord(s, 'im1', { name: 'a.png', mime: 'image/png', width: 40, height: 40, bytes: HALVES_BYTES, file: 'file-2' });
  assert.equal(bad({ image: 'im1', file: 'photo.png' }, 'INVALID_STATE', done), 'im1 is already the work file file-2');
});

test('화면 데이터의 old: 내장 샘플이 아닌 base64 그림 파일만 old 이고, 파일로 바꾸면 빠진다. 옛 그림은 data: 범위로 준다', () => {
  const sampleBytes = Buffer.from(SAMPLES[0].data, 'base64').length;
  const s = withRecord(
    {
      ...oldWork({ 'file-4': pngFacts(HALVES) }),
      records: {
        ...oldWork().records,
        im2: rec('im2', 'image', { name: 'apple.png', mime: 'image/png', width: 64, height: 64, bytes: sampleBytes, data: SAMPLES[0].data }),
        im3: rec('im3', 'image', { name: 'p.jpg', mime: 'image/jpeg', width: 40, height: 40, bytes: 900, file: 'file-3' }),
        pc3: rec('pc3', 'piece', piece('im2', { order: 'X' })),
        pc4: rec('pc4', 'piece', piece('im3', { order: 'Y' })),
      },
    } as unknown as StateSnapshot,
    'cv1',
    { width: 64, height: 64, source: null, reason: '' },
  );
  assert.deepEqual(validate(s, Object.keys(s.records)), []);
  const images = (at: StateSnapshot) => (runner.call(pngPlugin, 'project', [at, null, []]) as { json: ScreenData }).json.images;
  assert.deepEqual(images(s), [
    { id: 'im1', name: 'a.png', width: 40, height: 40, bytes: HALVES_BYTES, mime: 'image/png', file: null, old: true },
    { id: 'im2', name: 'apple.png', width: 64, height: 64, bytes: sampleBytes, mime: 'image/png', file: null },
    { id: 'im3', name: 'p.jpg', width: 40, height: 40, bytes: 900, mime: 'image/jpeg', file: 'file-3' },
  ]);
  // 옛 그림과 샘플은 data: 범위로 base64 를 준다
  assert.deepEqual((runner.call(pngPlugin, 'project', [s, { targets: ['data:im1', 'data:im2'] }, []]) as { json: unknown }).json, { data: { im1: HALVES, im2: SAMPLES[0].data } });
  // 파일로 바꾸면 old 가 빠진다
  const p = planOp(s, 'image.toFile', { image: 'im1', file: 'file-4' });
  assert.equal(p.error, undefined, p.summary);
  assert.deepEqual(images(withRecord(s, 'im1', p.changes[0].after))[0], { id: 'im1', name: 'a.png', width: 40, height: 40, bytes: HALVES_BYTES, mime: 'image/png', file: 'file-4' });
});

test('image.toFile: 실제 코어가 plan 에 그 파일의 사실을 건네 base64 record 를 같은 바이트의 작업의 파일로 바꾸고, 코어가 그린 그림이 같다', async () => {
  // 실제 코어로 지금 만들 수 있는 base64 record 는 내장 샘플뿐이다. 샘플은 old 가 아니라 화면이 바꾸자고 하지 않지만, 조작은 같은 검사로 받는다
  const { w } = await started({ sample: 'apple' });
  const screens = new ConceptScreens(w.engine, w.reads);
  const before = decodePng((await screens.readImage(w.ai, { size: 64 })).png.bytes);
  // 다른 그림의 파일이면 코어가 건넨 사실로 거절한다
  const other = await addPicture(w, Buffer.from(HALVES, 'base64'), 'halves.png');
  assert.match(fail(await sendAsIs(w, [{ op: 'image.toFile', input: { image: 'im1', file: other.id } }]), 'INVALID_INPUT').summary, new RegExp(`^${other.id} \\(image/png, 40×40, ${HALVES_BYTES} bytes\\) is not the same picture as im1 \\(PNG, 64×64`));
  const sample = Buffer.from(SAMPLES[0].data, 'base64');
  const f = await addPicture(w, sample, 'apple.png');
  const r = ok(await sendAsIs(w, [{ op: 'image.toFile', input: { image: 'im1', file: f.id } }]));
  assert.equal(r.summary, `Stored image file im1 "apple.png" as the work file ${f.id} instead of base64 text. The picture does not change.`);
  assert.deepEqual(await content(w, 'im1'), { name: 'apple.png', mime: 'image/png', width: 64, height: 64, bytes: sample.length, file: f.id });
  assert.deepEqual((await screen(w)).images, [{ id: 'im1', name: 'apple.png', width: 64, height: 64, bytes: sample.length, mime: 'image/png', file: f.id }]);
  const after = decodePng((await screens.readImage(w.ai, { size: 64 })).png.bytes);
  assert.deepEqual([after.width, after.height], [before.width, before.height]);
  assert.ok(after.pixels.equals(before.pixels), '코어가 asset: 자리에 파일을 넣어 그린 그림이 base64 로 그린 그림과 픽셀까지 같다');
  assert.match(fail(await sendAsIs(w, [{ op: 'image.toFile', input: { image: 'im1', file: f.id } }]), 'INVALID_STATE').summary, new RegExp(`^im1 is already the work file ${f.id}$`));
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

// --- 처음부터 다시(canvas.clear) ---

test('canvas.clear: 그림판과 모든 그림 파일, 조각, 영역을 지우고, 그림판이 없으면 거절한다. 지운 뒤 새로 시작한다', async () => {
  const { w } = await started();
  ok(await send(w, [
    { op: 'piece.add', input: { image: { name: 'g.png', data: TINY() } } },
    { op: 'region.add', input: { where: { rect: [0, 0, 5, 5] }, name: '구석' } },
    { op: 'piece.lift', input: { where: { rect: [0, 0, 5, 5] }, from: 'pc1', cut: false } },
  ]));
  const r = ok(await send(w, [{ op: 'canvas.clear', input: { reason: '다시 하려고' } }]));
  assert.equal(r.summary, 'Cleared canvas (cv1, 40×40): removed 2 image files, 3 pieces and 1 region. Start a new picture with canvas.start. Reason: 다시 하려고.');
  const own = async () => Object.keys((await snap(w)).records).filter((x) => /^(cv|im|pc|rg)\d/.test(x));
  assert.deepEqual(await own(), []);
  assert.equal((await screen(w)).canvas, null);
  assert.match(await aiText(w), /\nThere is no picture yet\./);
  assert.match(fail(await send(w, [{ op: 'canvas.clear', input: {} }]), 'INVALID_STATE').summary, /There is no canvas yet/);
  assert.match(fail(await send(w, [{ op: 'canvas.clear', input: { all: true } }]), 'INVALID_INPUT').summary, /Unknown fields for canvas\.clear: all\. Accepted fields: reason/);
  // 지운 뒤 새로 시작하고, 같은 요청에서 지우고 다시 시작해도 된다
  assert.match(ok(await send(w, [{ op: 'canvas.start', input: { sample: 'apple' } }])).summary, /^Started canvas \(cv\d+\): sample apple/);
  assert.deepEqual(validate(await snap(w), await own()), []);
  ok(await send(w, [{ op: 'canvas.clear', input: {} }, { op: 'canvas.start', input: { width: 10, height: 10 } }]));
  const after = await screen(w);
  assert.deepEqual([after.canvas?.width, after.images.length, after.pieces.length], [10, 0, 0]);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

// --- 큰 그림 ---

test('큰 옛 base64 그림(약 1.5MB): 떼기, 검사, 읽기, data: 범위, 출력, 파일로 바꾸기가 한도(호출 한 번 2초, 반환 8MB) 안에 끝난다', async () => {
  // 넷째 줄마다 압축이 안 되는 무늬를 넣는다. 시험의 난수는 정해진 씨앗에서 나온다
  let seed = 12345;
  const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 24;
  const big = makePng(1200, 1200, (x, y) => (y % 4 === 0 ? [rnd(), rnd(), rnd(), 255] : [x & 255, y & 255, 128, 255]), 6);
  const data = big.toString('base64');
  assert.ok(big.length > 1_300_000 && big.length < 2_000_000, `시험 그림은 약 1.5MB 다(${big.length} 바이트)`);
  const timed = <T>(what: string, f: () => T): T => {
    const t = Date.now();
    const out = f();
    assert.ok(Date.now() - t < 2000, `${what} 가 2초 안에 끝난다(${Date.now() - t}ms)`);
    return out;
  };
  const ctx = { tempNames: [], stepIndex: 0 };
  // 새 그림으로는 받지 않는다(0.3.0). 큰 base64 도 바로 거절한다
  const no = timed('canvas.start base64', () => runner.call(pngPlugin, 'plan', [{ records: {} }, { op: 'canvas.start', input: { image: { name: 'big.png', data } } }, ctx])) as { error?: string; summary: string };
  assert.equal(no.error, 'INVALID_INPUT');
  assert.match(no.summary, /^Pictures are no longer accepted as base64 text/);
  // 옛 작업에 남은 큰 base64 record 는 그대로 읽고 고친다
  const bigImage = { name: 'big.png', mime: 'image/png', width: 1200, height: 1200, bytes: big.length, data };
  const s = state(rec('cv1', 'canvas', { width: 1200, height: 1200, source: null, reason: '' }), rec('im1', 'image', bigImage), rec('pc1', 'piece', piece('im1')));
  const lift = timed('piece.lift', () => runner.call(pngPlugin, 'plan', [s, { op: 'piece.lift', input: { where: { rect: [100, 100, 300, 300] } } }, ctx])) as { changes: unknown[] };
  assert.equal(lift.changes.length, 2);
  timed('validate', () => assert.deepEqual(runner.call(pngPlugin, 'validate', [s, ['cv1', 'im1', 'pc1']]), []));
  const read = timed('project', () => runner.call(pngPlugin, 'project', [s, null, []])) as { text: string };
  assert.match(read.text, /1200×1200 pixels/);
  const got = timed('project data:', () => runner.call(pngPlugin, 'project', [s, { target: 'data:im1' }, []])) as { json: { data: Record<string, string> } };
  assert.equal(got.json.data.im1, data);
  const out = timed('renderOutput', () => callExtra('renderOutput', [s, { format: 'svg', revision: 'h1' }]));
  assert.ok(out.content.length < 8 * 1024 * 1024 && out.content.includes(data));
  // 같은 바이트의 작업의 파일로 바꾸면 record 에서 base64 가 빠진다
  const toFile = timed('image.toFile', () =>
    runner.call(pngPlugin, 'plan', [{ ...s, files: { 'file-1': { kind: 'image', mediaType: 'image/png', bytes: big.length, fileName: 'big.png', large: false, originalRemoved: false, width: 1200, height: 1200 } } }, { op: 'image.toFile', input: { image: 'im1', file: 'file-1' } }, ctx]),
  ) as { changes: Array<{ after: Record<string, unknown> }> };
  assert.deepEqual(toFile.changes[0].after, { name: 'big.png', mime: 'image/png', width: 1200, height: 1200, bytes: big.length, file: 'file-1' });
  // 4MB 에 가까운 옛 그림 파일 하나도 검사를 지난다
  const near = Buffer.concat([big, Buffer.alloc(4194304 - big.length)]).toString('base64');
  const nearState = state(rec('cv1', 'canvas', { width: 1200, height: 1200, source: null, reason: '' }), rec('im1', 'image', { ...bigImage, bytes: 4194304, data: near }), rec('pc1', 'piece', piece('im1')));
  timed('4MB validate', () => assert.deepEqual(runner.call(pngPlugin, 'validate', [nearState, ['cv1', 'im1', 'pc1']]), []));
  assert.ok(checkDeterministic(() => runner.call(pngPlugin, 'project', [s, null, []]), JSON.stringify));
});

// --- 화면 파일과 같은 그리기 ---

test('화면 파일에 든 그리기 코드가 src/draw.js 와 같은 글이다', (t) => {
  const ui = path.join(pluginDir, 'ui/index.html');
  const cut = (text: string) => text.replace(/\r\n/g, '\n').split('// draw:begin')[1]?.split('// draw:end')[0];
  const src = cut(fs.readFileSync(path.join(pluginDir, 'src/draw.js'), 'utf8'));
  assert.ok(src && src.includes('function pdSvg'));
  const screenText = fs.existsSync(ui) ? cut(fs.readFileSync(ui, 'utf8')) : undefined;
  if (screenText === undefined) {
    t.skip('화면 파일이나 draw:begin, draw:end 표시가 아직 없다');
    return;
  }
  assert.equal(screenText, src, 'node packages/plugin-png/build.mjs 로 화면 파일에 다시 넣는다');
});
