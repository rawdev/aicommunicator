// 출력 파일에 작업의 파일을 합친다(rawdev 2026-11-25 "2번으로 하자"). 저장한 출력의 글에는 asset:<키> 가 그대로 있고 파일 바이트는 없다.
// 출력 파일을 읽을 때(내려받기, 묶음의 outputs/) 그 자리에 원본의 data: 주소(base64)를 넣는다. 글을 그대로 바꾸므로 플러그인이 키를 무엇을
// 실행하지 않는 자리(그림은 <img src>)에만 둔다. 원본은 조금씩 읽어 base64 로 바꿔 흘려 보내므로 큰 파일도 메모리에 통째로 들지 않는다.
import { Readable } from 'node:stream';

/** 합칠 파일 하나. read 는 바이트(작은 원본과 줄인 그림, blob)나 흘려 읽는 것(큰 원본)을 준다. reduced 면 원본 대신 줄인 그림이다. */
export interface MergeSource {
  mediaType: string;
  reduced: boolean;
  /** 원본(이나 줄인 그림)의 바이트 수. 합친 파일의 크기를 미리 셀 때 쓴다. */
  bytes: number;
  read(): Promise<Buffer | AsyncIterable<Buffer>>;
}

/** 출력의 파일 키. 플러그인이 정하고 코어는 이 모양만 받는다. */
export const ASSET_KEY = /^[A-Za-z0-9_-]{1,100}$/;
const TOKEN = /asset:([A-Za-z0-9_-]+)/g;

/** 파일을 합친 출력의 크기 한도(rawdev 2026-11-25 "html은 최대 크기 제약을 둬. 이건 우리 플러그인의 문제가 아니라 브라우저의 문제잖아"). SVG 도 같다. */
export const MAX_MERGED_HTML_BYTES = 100 * 1024 * 1024;

/**
 * data: 주소에 쓰는 media type. 빈칸을 빼고(text/plain; charset=utf-8 은 text/plain;charset=utf-8 로), type/subtype 하나와 있으면 ;charset=<이름>
 * 하나만 받는다. 그 밖(따옴표, <, 다른 칸이 든 것)은 application/octet-stream 이다. 파일 줄은 가져온 파일에서 와 무엇이든 들 수 있기 때문이다.
 * 코어가 data: 주소를 쓰는 곳(합치기, 그리기)과 합친 크기의 셈이 모두 이것을 쓴다.
 */
export function dataMediaType(mediaType: string): string {
  const v = String(mediaType).replace(/\s+/g, '');
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(;charset=[a-z0-9][a-z0-9_.:-]*)?$/i.test(v) ? v : 'application/octet-stream';
}

/** data: 주소의 머리. */
const prefixOf = (mediaType: string) => `data:${dataMediaType(mediaType)};base64,`;

/** 합친 파일의 바이트 수. 글의 바이트에서 키 자리를 빼고, 자리마다 data: 머리와 base64(3바이트마다 4바이트)를 더한다. 그림이 없는 키는 그대로 남는다. */
export function mergedBytes(text: string, sources: ReadonlyMap<string, Pick<MergeSource, 'mediaType' | 'bytes'> | null>): number {
  let total = 0;
  for (const p of splitTokens(text, new Set(sources.keys()))) {
    if (typeof p === 'string') total += Buffer.byteLength(p, 'utf8');
    else {
      const s = sources.get(p.key);
      total += s ? Buffer.byteLength(prefixOf(s.mediaType), 'utf8') + 4 * Math.ceil(s.bytes / 3) : Buffer.byteLength(`asset:${p.key}`, 'utf8');
    }
  }
  return total;
}

/** 글을 글 조각과 키 자리로 나눈다. keys 에 없는 키의 asset: 은 글로 남긴다. 키는 끝까지 읽어 견준다(a1 이 a10 의 앞부분에 걸리지 않는다). */
export function splitTokens(text: string, keys: ReadonlySet<string>): Array<string | { key: string }> {
  const out: Array<string | { key: string }> = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (!keys.has(m[1])) continue;
    out.push(text.slice(at, m.index));
    out.push({ key: m[1] });
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return out;
}

/** 글에 실제로 나오는 키 가운데 축소본으로 넣는 것과 넣지 못하는 것(그림이 없음)의 수. */
export function mergeCounts(text: string, sources: ReadonlyMap<string, MergeSource | null>): { reduced: number; missing: number } {
  const used = new Set(splitTokens(text, new Set(sources.keys())).flatMap((p) => (typeof p === 'string' ? [] : [p.key])));
  let reduced = 0;
  let missing = 0;
  for (const k of used) {
    const s = sources.get(k);
    if (!s) missing += 1;
    else if (s.reduced) reduced += 1;
  }
  return { reduced, missing };
}

/** 한 번에 base64 로 바꾸는 원본 바이트 수. 3 의 배수라 조각 사이에 = 가 끼지 않는다. */
const RAW_CHUNK = 3 * 64 * 1024;

async function* base64(src: Buffer | AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  if (Buffer.isBuffer(src)) {
    for (let i = 0; i < src.length; i += RAW_CHUNK) yield Buffer.from(src.subarray(i, i + RAW_CHUNK).toString('base64'), 'latin1');
    return;
  }
  let carry = Buffer.alloc(0);
  for await (const c of src) {
    const buf = carry.length ? Buffer.concat([carry, c]) : c;
    const usable = buf.length - (buf.length % 3);
    if (usable) yield Buffer.from(buf.subarray(0, usable).toString('base64'), 'latin1');
    carry = Buffer.from(buf.subarray(usable));
  }
  if (carry.length) yield Buffer.from(carry.toString('base64'), 'latin1');
}

/**
 * 합친 파일을 흘려 준다. 키 자리마다 data:<형식>;base64, 와 그림의 base64 를 쓰고, 그림이 없는 키(null)는 asset:<키> 를 그대로 둔다. 같은 키가
 * 여러 번 나오면 그때마다 다시 읽는다.
 */
export function mergedStream(text: string, sources: ReadonlyMap<string, MergeSource | null>): Readable {
  const parts = splitTokens(text, new Set(sources.keys()));
  async function* chunks(): AsyncGenerator<Buffer> {
    for (const p of parts) {
      if (typeof p === 'string') {
        if (p) yield Buffer.from(p, 'utf8');
        continue;
      }
      const s = sources.get(p.key);
      if (!s) {
        yield Buffer.from(`asset:${p.key}`, 'utf8');
        continue;
      }
      yield Buffer.from(prefixOf(s.mediaType), 'utf8');
      yield* base64(await s.read());
    }
  }
  return Readable.from(chunks(), { objectMode: false });
}

/** 글의 키 자리를 주어진 글로 바꾼다(메모리 안에서). 코어가 SVG 를 그릴 때(read_image, PNG 저장) 쓴다. urls 에 없는 키는 그대로 둔다. */
export function replaceTokens(text: string, urls: ReadonlyMap<string, string>): string {
  return text.replace(TOKEN, (whole, key: string) => urls.get(key) ?? whole);
}
