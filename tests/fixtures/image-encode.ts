// 시험이 쓰는 그림 파일을 만든다(작업의 그림, rawdev 2026-11-25). 그림 도구를 들이지 않으려고 Node 의 zlib 으로 PNG 를, 같은 색 칸만 있는
// 흑백 JPEG(baseline, 양자화 표가 모두 1)를 직접 쓴다. PNG 는 8비트 RGBA 이고 줄마다 filter 0 이다. noise 를 주면 칸마다 다른 값을 넣어
// 압축되지 않게 하고, level 0 이면 압축하지 않아 원하는 크기의 큰 파일을 만든다.
import zlib from 'node:zlib';

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/**
 * width×height 의 PNG. color 는 [r, g, b, a] 이고, split 을 주면 왼쪽 절반은 color, 오른쪽 절반은 split 이다. stripes 를 주면 홀수 번째 열이
 * stripes 다(한 픽셀 폭의 세로 줄. 줄여 그리면 섞여 흐려지므로 원본 크기로 그렸는지 알 수 있다). noise 면 바이트마다 다른 값을 섞어 압축되지
 * 않는다(큰 파일을 만들 때). random 이면 R, G, B 가 모두 무작위인 불투명한 그림이라 PNG 로 그려도 거의 줄지 않는다(사진보다 나쁜 경우,
 * 저장하는 PNG 가 8MB 를 넘는지 볼 때). level 은 zlib 의 압축 정도다.
 */
export function encodePng(width: number, height: number, opts: { color?: number[]; split?: number[]; stripes?: number[]; noise?: boolean; random?: boolean; level?: number } = {}): Buffer {
  const color = opts.color ?? [255, 0, 0, 255];
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  let seed = 12345;
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x++) {
      const c = opts.stripes && x % 2 === 1 ? opts.stripes : opts.split && x >= width / 2 ? opts.split : color;
      const at = y * stride + 1 + x * 4;
      if (opts.random) {
        for (let k = 0; k < 3; k++) {
          seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
          raw[at + k] = seed >>> 24;
        }
        raw[at + 3] = 255;
      } else if (opts.noise) {
        seed = (seed * 1103515245 + 12345) >>> 0;
        raw[at] = c[0] ^ (seed & 0x0f);
        raw[at + 1] = c[1] ^ ((seed >>> 8) & 0x0f);
        raw[at + 2] = c[2] ^ ((seed >>> 16) & 0x0f);
        raw[at + 3] = c[3];
      } else {
        raw[at] = c[0];
        raw[at + 1] = c[1];
        raw[at + 2] = c[2];
        raw[at + 3] = c[3];
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: opts.level ?? 6 })), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * width×height 의 GIF(색 네 개, 모든 칸이 첫 색). LZW 는 칸 둘마다 지움 부호(clear)를 넣어 부호 길이가 3비트로 머물게 쓴다. 크기가 작지
 * 않아도 압축 계산 없이 맞는 GIF 가 된다.
 */
export function encodeGif(width: number, height: number, rgb: number[] = [0, 128, 255]): Buffer {
  const head = Buffer.alloc(13);
  head.write('GIF89a', 0, 'latin1');
  head.writeUInt16LE(width, 6);
  head.writeUInt16LE(height, 8);
  head[10] = 0x81; // 전역 색표, 색 4개(2^(1+1))
  const palette = Buffer.from([...rgb, 255, 255, 255, 0, 0, 0, 0, 0, 0]);
  const desc = Buffer.alloc(10);
  desc[0] = 0x2c;
  desc.writeUInt16LE(width, 5);
  desc.writeUInt16LE(height, 7);
  // 부호: clear=4, eoi=5. [clear, 0, 0] 을 되풀이한다. 3비트씩 LSB 부터 채운다
  const codes: number[] = [];
  const pixels = width * height;
  for (let i = 0; i < pixels; i += 2) codes.push(4, 0, ...(i + 1 < pixels ? [0] : []));
  codes.push(5);
  const bytes: number[] = [];
  let acc = 0;
  let nbits = 0;
  for (const c of codes) {
    acc |= c << nbits;
    nbits += 3;
    while (nbits >= 8) {
      bytes.push(acc & 0xff);
      acc >>= 8;
      nbits -= 8;
    }
  }
  if (nbits > 0) bytes.push(acc & 0xff);
  const blocks: number[] = [2];
  for (let i = 0; i < bytes.length; i += 255) {
    const part = bytes.slice(i, i + 255);
    blocks.push(part.length, ...part);
  }
  blocks.push(0);
  return Buffer.concat([head, palette, desc, Buffer.from(blocks), Buffer.from([0x3b])]);
}

/** 1×1 의 무손실 WebP(널리 쓰이는 가장 작은 예). 크기를 읽는 쪽과 그리는 프로그램이 WebP 를 아는지 볼 때 쓴다. */
export const WEBP_1X1 = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');

/** 모든 칸이 gray 인 흑백 JPEG(baseline). 앞에 APP 구획(EXIF 자리)을 넣으면 크기를 읽는 쪽이 구획을 건너뛰는지 본다. */
export function encodeJpeg(width: number, height: number, gray = 200, opts: { app?: number } = {}): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])];
  const seg = (marker: number, body: Buffer) => {
    const h = Buffer.alloc(4);
    h[0] = 0xff;
    h[1] = marker;
    h.writeUInt16BE(body.length + 2, 2);
    parts.push(h, body);
  };
  if (opts.app) seg(0xe1, Buffer.alloc(opts.app, 0x41));
  seg(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)]));
  const sof = Buffer.alloc(9);
  sof[0] = 8;
  sof.writeUInt16BE(height, 1);
  sof.writeUInt16BE(width, 3);
  sof[5] = 1;
  sof[6] = 1;
  sof[7] = 0x11;
  sof[8] = 0;
  seg(0xc0, sof);
  // 표준 밝기 DC 표와, EOB(0x00) 하나만 든 AC 표(부호 '0')
  seg(0xc4, Buffer.from([0x00, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]));
  seg(0xc4, Buffer.from([0x10, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x00]));
  seg(0xda, Buffer.from([1, 1, 0x00, 0, 63, 0]));
  const dcCode = ['00', '010', '011', '100', '101', '110', '1110', '11110', '111110', '1111110', '11111110', '111111110'];
  const dc = 8 * (gray - 128);
  const cat = dc === 0 ? 0 : Math.floor(Math.log2(Math.abs(dc))) + 1;
  const val = dc >= 0 ? dc : dc + (1 << cat) - 1;
  const blocks = Math.ceil(width / 8) * Math.ceil(height / 8);
  let bits = '';
  for (let i = 0; i < blocks; i++) bits += (i === 0 ? dcCode[cat] + (cat ? val.toString(2).padStart(cat, '0') : '') : dcCode[0]) + '0';
  while (bits.length % 8) bits += '1';
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    const b = parseInt(bits.slice(i, i + 8), 2);
    data.push(b);
    if (b === 0xff) data.push(0);
  }
  parts.push(Buffer.from(data), Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}
