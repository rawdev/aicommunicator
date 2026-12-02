// 작업 파일의 형식을 가린다(rawdev 2026-11-25 "그림뿐만 아니라 모든 파일에 대해서 가능해야해", "정체를 알수 없는 파일은 이미지로 보여주게
// 하거나 텍스트로 인식하게 해야해"). 형식은 먼저 내용으로 가리고(첫 바이트, 글로 읽히는지), 내용으로 모르면 파일 이름의 확장자를 작은 표에서
// 찾고, 그것도 없으면 application/octet-stream 이다. 파일 이름은 경로로 쓰지 않는다.
//
//   내용                                    media type                  kind
//   89 50 4E 47 0D 0A 1A 0A                 image/png                   image
//   FF D8 FF                                image/jpeg                  image
//   GIF87a, GIF89a                          image/gif                   image
//   RIFF....WEBP                            image/webp                  image
//   %PDF-                                   application/pdf             other
//   UTF-8 글이고 맨 위 요소가 <svg           image/svg+xml               image (SVG 검사를 지나야 받는다)
//   UTF-8, BOM 이 있는 UTF-16, EUC-KR 글     확장자 표의 글 형식, 없으면 text/plain(; charset=인코딩)   text
//   그 밖                                    확장자 표의 바이너리 형식, 없으면 application/octet-stream   other
//
// 글로 보는 조건: 그 인코딩으로 오류 없이 풀리고(TextDecoder fatal), NUL 이 없고(UTF-16 은 풀린 글에 NUL 이 없고), 제어 글자가 천 글자에
// 하나를 넘지 않는다. 한 번 흘려 읽으며 sha256, 앞부분, UTF-8 으로 읽히는지를 함께 보고, UTF-8 이 아니면 UTF-16(BOM)이나 EUC-KR 로 한 번 더
// 흘려 읽는다. 1GB 파일도 메모리에 통째로 들지 않는다.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type { WorkFileKind } from '../store/store.ts';

/** 앞부분으로 잡아 두는 바이트 수. 줄인 글(2만 자)이 어느 인코딩으로도 이 안에 든다(UTF-8 한 글자 4바이트까지). */
export const HEAD_BYTES = 128 * 1024;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** 그림 한 변의 한도(JPEG 와 GIF 의 머리에 적을 수 있는 가장 큰 값). */
const SIDE_MAX = 65535;

/** 첫 바이트로 아는 바이너리 형식. */
export function sniffBinary(head: Uint8Array): string | null {
  const b = Buffer.from(head.buffer, head.byteOffset, Math.min(head.length, 16));
  if (b.length >= 8 && b.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return 'image/gif';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 5 && b.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

/** 그림 형식(래스터). 축소본을 만들 수 있는지와 상관없이 그림이다. */
export const RASTER_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const sideOk = (n: number) => Number.isInteger(n) && n > 0 && n <= SIDE_MAX;
const dims = (width: number, height: number) => (sideOk(width) && sideOk(height) ? { width, height } : null);

/** PNG 의 첫 IHDR 에서 가로와 세로. */
function pngDimensions(b: Buffer): { width: number; height: number } | null {
  if (b.length < 24 || b.readUInt32BE(8) !== 13 || b.toString('latin1', 12, 16) !== 'IHDR') return null;
  return dims(b.readUInt32BE(16), b.readUInt32BE(20));
}

/** GIF 의 화면 크기(logical screen). */
function gifDimensions(b: Buffer): { width: number; height: number } | null {
  return b.length >= 10 ? dims(b.readUInt16LE(6), b.readUInt16LE(8)) : null;
}

/** WebP 의 첫 구획(VP8, VP8L, VP8X)에서 가로와 세로. */
function webpDimensions(b: Buffer): { width: number; height: number } | null {
  if (b.length < 30) return null;
  const chunk = b.toString('latin1', 12, 16);
  if (chunk === 'VP8X') return dims(b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1);
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const v = b.readUInt32LE(21);
    return dims((v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1);
  }
  if (chunk === 'VP8 ') {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return dims(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
  }
  return null;
}

/** JPEG 의 프레임 머리(SOF0 부터 SOF15, DHT, JPG, DAC 는 빼고)에서 가로와 세로. 파일을 조금씩 읽어 구획을 건너뛴다. */
export function jpegDimensions(file: string): { width: number; height: number } | null {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const b = Buffer.alloc(9);
    const read = (at: number, n: number) => (at + n <= size && fs.readSync(fd, b, 0, n, at) === n ? b : null);
    if (!read(0, 2) || b[0] !== 0xff || b[1] !== 0xd8) return null;
    let at = 2;
    for (let guard = 0; guard < 100_000 && at < size; guard += 1) {
      if (!read(at, 1) || b[0] !== 0xff) return null;
      // 채움 바이트(0xff 가 이어짐)를 건너뛴다
      let m = 0xff;
      while (m === 0xff) {
        at += 1;
        if (!read(at, 1)) return null;
        m = b[0];
      }
      at += 1;
      // 길이가 없는 표시(RSTn, TEM)
      if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) continue;
      // 그림의 끝이나 흐름의 시작까지 프레임 머리가 없으면 크기를 모른다
      if (m === 0xd9 || m === 0xda) return null;
      if (!read(at, 2)) return null;
      const length = b.readUInt16BE(0);
      if (length < 2) return null;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        if (length < 7 || !read(at + 2, 5)) return null;
        return dims(b.readUInt16BE(3), b.readUInt16BE(1));
      }
      at += length;
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/** 래스터 그림의 가로와 세로. 읽지 못하면 null 이다. */
export function rasterDimensions(file: string, mediaType: string, head: Buffer): { width: number; height: number } | null {
  if (mediaType === 'image/png') return pngDimensions(head);
  if (mediaType === 'image/jpeg') return jpegDimensions(file);
  if (mediaType === 'image/gif') return gifDimensions(head);
  if (mediaType === 'image/webp') return webpDimensions(head);
  return null;
}

/**
 * 파일에 든 그림의 형식과 가로, 세로. 형식은 첫 바이트로 가리고 그림이 아니거나 크기를 읽지 못하면 null 이다. 저장소에서 꺼내 쓴 그림을
 * 그리기 전에 다시 볼 때 쓴다(가져온 작업의 줄에는 무엇이든 적혀 있을 수 있다). 앞부분과 JPEG 의 구획 머리만 읽는다.
 */
export function rasterOfFile(file: string): { mediaType: string; width: number; height: number } | null {
  const head = Buffer.alloc(32);
  const fd = fs.openSync(file, 'r');
  let got: number;
  try {
    got = fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  const front = head.subarray(0, got);
  const mediaType = sniffBinary(front);
  if (!mediaType || !RASTER_TYPES.has(mediaType)) return null;
  const size = rasterDimensions(file, mediaType, front);
  return size ? { mediaType, ...size } : null;
}

/** 글 파일의 확장자 표. 내용이 글일 때만 쓴다. svg 는 없다(SVG 는 내용으로만 가린다). */
const TEXT_TYPES: Record<string, string> = {
  txt: 'text/plain',
  text: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  html: 'text/html',
  htm: 'text/html',
  xml: 'application/xml',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  ics: 'text/calendar',
  srt: 'text/plain',
  vtt: 'text/vtt',
};

/** 바이너리 파일의 확장자 표. 내용으로 모르는 파일에만 쓴다. 브라우저가 무엇을 실행하는 형식(html 같은 것)은 넣지 않는다. */
const BINARY_TYPES: Record<string, string> = {
  zip: 'application/zip',
  gz: 'application/gzip',
  '7z': 'application/x-7z-compressed',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
  hwp: 'application/x-hwp',
  hwpx: 'application/hwp+zip',
  psd: 'image/vnd.adobe.photoshop',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
};

/** 파일 이름의 마지막 확장자(작은 글자). 없으면 빈 글이다. */
export function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(base);
  return m ? m[1].toLowerCase() : '';
}

export function textMediaType(name: string, encoding: string): string {
  return `${TEXT_TYPES[extensionOf(name)] ?? 'text/plain'}; charset=${encoding}`;
}

export function binaryMediaType(name: string): string {
  return BINARY_TYPES[extensionOf(name)] ?? 'application/octet-stream';
}

/** 제어 글자로 세는 것: C0 에서 탭, 줄바꿈, VT, FF, CR, ESC 를 뺀 것과 DEL. NUL 은 따로 본다. */
const CONTROL = /[\u0001-\u0008\u000e-\u001a\u001c-\u001f\u007f]/g;

/** 풀린 글의 글자 수(코드 포인트), 제어 글자 수, NUL 이 있는지. */
class TextStats {
  chars = 0;
  controls = 0;
  nul = false;
  add(s: string): void {
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      if (c < 0xdc00 || c > 0xdfff) this.chars += 1;
    }
    if (s.includes('\u0000')) this.nul = true;
    this.controls += s.match(CONTROL)?.length ?? 0;
  }
  looksLikeText(): boolean {
    return !this.nul && this.controls * 1000 <= this.chars;
  }
}

/** 한 번 흘려 읽은 결과. */
export interface Scan {
  digest: string;
  bytes: number;
  head: Buffer;
  /** UTF-8 글로 읽혔다면 그 글자 수. 아니면 null 이다. */
  utf8Chars: number | null;
  /** 바이트에 0 이 있다. */
  nulByte: boolean;
}

/** 파일을 한 번 흘려 읽으며 sha256, 앞부분, UTF-8 글인지를 본다. */
export async function scanFile(file: string): Promise<Scan> {
  const hash = createHash('sha256');
  const heads: Buffer[] = [];
  let headBytes = 0;
  let bytes = 0;
  let nulByte = false;
  let decoder: TextDecoder | null = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  const stats = new TextStats();
  for await (const part of fs.createReadStream(file, { highWaterMark: 1024 * 1024 })) {
    const chunk = part as Buffer;
    hash.update(chunk);
    bytes += chunk.length;
    if (headBytes < HEAD_BYTES) {
      const take = chunk.subarray(0, HEAD_BYTES - headBytes);
      heads.push(Buffer.from(take));
      headBytes += take.length;
    }
    if (!nulByte && chunk.includes(0)) nulByte = true;
    if (decoder) {
      try {
        stats.add(decoder.decode(chunk, { stream: true }));
        if (!stats.looksLikeText() && stats.chars > 4096) decoder = null;
      } catch {
        decoder = null;
      }
    }
  }
  if (decoder) {
    try {
      stats.add(decoder.decode());
    } catch {
      decoder = null;
    }
  }
  return { digest: hash.digest('hex'), bytes, head: Buffer.concat(heads), utf8Chars: decoder && stats.looksLikeText() ? stats.chars : null, nulByte };
}

/** UTF-8 이 아닌 글 인코딩 가운데 이 파일에 해 볼 것. BOM 이 있으면 UTF-16, 바이트에 0 이 없으면 EUC-KR 이다. */
export function otherEncodings(scan: Scan): string[] {
  if (scan.head.length >= 2 && scan.head[0] === 0xff && scan.head[1] === 0xfe) return ['utf-16le'];
  if (scan.head.length >= 2 && scan.head[0] === 0xfe && scan.head[1] === 0xff) return ['utf-16be'];
  return scan.nulByte ? [] : ['euc-kr'];
}

/** 파일 전체가 그 인코딩의 글로 읽히면 글자 수, 아니면 null 이다. 흘려 읽고, 글이 아닌 것이 보이면 바로 멈춘다. */
export async function decodesAs(file: string, encoding: string): Promise<number | null> {
  const decoder = new TextDecoder(encoding, { fatal: true });
  const stats = new TextStats();
  const stream = fs.createReadStream(file, { highWaterMark: 1024 * 1024 });
  try {
    for await (const part of stream) {
      stats.add(decoder.decode(part as Buffer, { stream: true }));
      if (stats.nul) return null;
    }
    stats.add(decoder.decode());
  } catch {
    return null;
  } finally {
    stream.destroy();
  }
  return stats.looksLikeText() ? stats.chars : null;
}

/** 앞부분을 그 인코딩으로 풀어 처음 limit 글자(코드 포인트)를 준다. 앞부분 끝에서 잘린 글자는 버린다. BOM 은 넣지 않는다. */
export function leadingText(head: Buffer, encoding: string, limit: number): string {
  const text = new TextDecoder(encoding).decode(head, { stream: true });
  let out = '';
  let n = 0;
  for (const ch of text) {
    if (n >= limit) break;
    out += ch;
    n += 1;
  }
  return out;
}

/** UTF-8 글의 맨 위 요소가 <svg 인가. BOM, XML 선언, 주석, DOCTYPE, 공백은 건너뛴다. */
export function looksLikeSvg(text: string): boolean {
  let s = text.replace(/^\ufeff/, '');
  // 닫는 표시 뒤로 건너뛴다. 닫는 표시가 없으면 글이 끝난 것으로 본다
  const after = (end: string) => {
    const at = s.indexOf(end);
    return at < 0 ? '' : s.slice(at + end.length);
  };
  for (let guard = 0; guard < 1000; guard += 1) {
    const before = s;
    s = s.replace(/^\s+/, '');
    if (s.startsWith('<?')) s = after('?>');
    else if (s.startsWith('<!--')) s = after('-->');
    else if (/^<!doctype/i.test(s)) {
      // 안쪽 선언([...])이 있는 DOCTYPE 도 끝까지 건너뛰어 SVG 로 가린다. 그래야 SVG 검사가 그것을 거절한다
      const close = s.indexOf('>');
      const open = s.indexOf('[');
      if (open >= 0 && (close < 0 || open < close)) s = after(']');
      s = after('>');
    }
    if (s === before) break;
  }
  return /^<svg[\s/>]/i.test(s);
}

/** 파일의 종류. 내용으로 정한 media type 에서 나온다. */
export function kindOf(mediaType: string, text: boolean): WorkFileKind {
  if (RASTER_TYPES.has(mediaType) || mediaType === 'image/svg+xml') return 'image';
  return text ? 'text' : 'other';
}
