// 시험이 만든 PNG 를 읽는다. 8비트 RGBA(color type 6)이고 interlace 가 없는 것만 읽는다(resvg 가 내는 모양). PNG 를 만든 쪽과
// 같은 도구로 읽지 않으려고 zlib 으로 직접 푼다. 줄마다의 filter(없음, 왼쪽, 위, 평균, Paeth)를 되돌린다.
import { inflateSync } from 'node:zlib';

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface DecodedPng {
  width: number;
  height: number;
  /** RGBA. (x, y) 의 값은 (y * width + x) * 4 부터 넷이다. */
  pixels: Buffer;
  alpha(x: number, y: number): number;
  rgba(x: number, y: number): [number, number, number, number];
}

export function decodePng(png: Buffer): DecodedPng {
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('PNG 머리가 아니다');
  let at = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) throw new Error(`8비트 RGBA 가 아니다(bit ${data[8]}, color ${data[9]}, interlace ${data[12]})`);
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const left = i >= 4 ? pixels[y * stride + i - 4] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + i] : 0;
      const corner = i >= 4 && y > 0 ? pixels[(y - 1) * stride + i - 4] : 0;
      let v = line[i];
      if (filter === 1) v += left;
      else if (filter === 2) v += up;
      else if (filter === 3) v += Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - corner;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - corner);
        v += pa <= pb && pa <= pc ? left : pb <= pc ? up : corner;
      } else if (filter !== 0) throw new Error(`모르는 filter ${filter}`);
      pixels[y * stride + i] = v & 0xff;
    }
  }
  const off = (x: number, y: number) => (y * width + x) * 4;
  return {
    width,
    height,
    pixels,
    alpha: (x, y) => pixels[off(x, y) + 3],
    rgba: (x, y) => [pixels[off(x, y)], pixels[off(x, y) + 1], pixels[off(x, y) + 2], pixels[off(x, y) + 3]],
  };
}
