// 내장 샘플 "사과"(64×64 PNG)를 만들어 src/samples.ts 의 APPLE_PNG 줄에 base64 로 넣는다(docs/ko/plugins/png-editing.md 1절 3번).
// 바탕은 투명하고 면마다 한 가지 색(몸통 빨강, 빛 분홍, 꼭지 갈색, 잎 초록)으로 칠한다. 가장자리를 부드럽게 하지 않아 화면의
// 비슷한 색 고르기가 면 하나를 깔끔하게 고른다. 그림을 바꾸면 samples.ts 의 APPLE_VERSION 을 올린다.
// 쓰는 법: node packages/plugin-png/check/make-sample.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const SIZE = 64;
const COLORS = {
  body: [0xd6, 0x28, 0x28],
  shine: [0xff, 0x9e, 0x9e],
  stem: [0x7f, 0x4f, 0x24],
  leaf: [0x3a, 0x9d, 0x23],
};

const inEllipse = (x, y, cx, cy, rx, ry, turn = 0) => {
  const t = (turn * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  const u = dx * Math.cos(t) + dy * Math.sin(t);
  const v = -dx * Math.sin(t) + dy * Math.cos(t);
  return (u * u) / (rx * rx) + (v * v) / (ry * ry) <= 1;
};

/** 픽셀 가운데에서 본 색. 위에 그린 것이 이긴다. 없으면 null(투명). */
function colorAt(px, py) {
  const x = px + 0.5;
  const y = py + 0.5;
  let c = null;
  if (inEllipse(x, y, 25, 39, 16, 17) || inEllipse(x, y, 39, 39, 16, 17)) c = COLORS.body;
  if (c && inEllipse(x, y, 20, 33, 3, 6, 20)) c = COLORS.shine;
  if (x >= 30 && x < 33 && y >= 10 && y < 25) c = COLORS.stem;
  if (inEllipse(x, y, 41, 15, 9, 4, -30)) c = COLORS.leaf;
  return c;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y += 1) {
  raw[y * (SIZE * 4 + 1)] = 0;
  for (let x = 0; x < SIZE; x += 1) {
    const c = colorAt(x, y);
    const at = y * (SIZE * 4 + 1) + 1 + x * 4;
    if (c) {
      raw[at] = c[0];
      raw[at + 1] = c[1];
      raw[at + 2] = c[2];
      raw[at + 3] = 255;
    }
  }
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
const b64 = png.toString('base64');

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/samples.ts');
const text = fs.readFileSync(file, 'utf8');
const line = /^const APPLE_PNG =\n? *'[A-Za-z0-9+/=]*';$/m;
if (!line.test(text)) throw new Error('src/samples.ts 에 const APPLE_PNG = \'...\'; 줄이 없다');
const next = text.replace(line, `const APPLE_PNG =\n  '${b64}';`);
if (next !== text) fs.writeFileSync(file, next);
console.log(`사과 샘플: ${SIZE}×${SIZE}, ${png.length} 바이트, base64 ${b64.length}자${next === text ? '(바뀐 것 없음)' : ', src/samples.ts 에 넣었다'}`);
