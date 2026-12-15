// 출력 파일에 작업의 파일을 합친다(rawdev 2026-11-25 "2번으로 하자"). 저장한 출력의 글에는 asset:<키> 가 그대로 있고 파일 바이트는 없다.
// 출력 파일을 읽을 때(내려받기, 묶음의 outputs/) 그 자리에 원본의 data: 주소(base64)를 넣는다. 글을 그대로 바꾸므로 플러그인이 키를 무엇을
// 실행하지 않는 자리(그림은 <img src>)에만 둔다. 원본은 조금씩 읽어 base64 로 바꿔 흘려 보내므로 큰 파일도 메모리에 통째로 들지 않는다.
// JSON 자리(as: "json", draft_3d_shape_files.md 6.3절)는 HTML 쪽의 JSON 데이터 칸 안의 글 값 "asset:<키>" 하나만 따옴표까지 그 파일의 JSON 으로
// 바꾼다. 칸 밖이나 더 긴 글 안의 것은 바꾸지 않고 글로 남긴다(저장할 때는 jsonAssetProblem 으로 거절한다).
import { Readable } from 'node:stream';

/**
 * 합칠 파일 하나. read 는 바이트(작은 원본과 줄인 그림, blob)나 흘려 읽는 것(큰 원본)을 준다. reduced 면 원본 대신 줄인 그림이다. json 이면
 * JSON 자리에 넣을 글(jsonMergeText 로 바꿔 적은 것)이고 bytes 는 그 글의 바이트 수다.
 */
export interface MergeSource {
  mediaType: string;
  reduced: boolean;
  /** 원본(이나 줄인 그림)의 바이트 수. 합친 파일의 크기를 미리 셀 때 쓴다. */
  bytes: number;
  read(): Promise<Buffer | AsyncIterable<Buffer>>;
  json?: boolean;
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

/** JSON 자리로 합칠 키(합칠 것의 json 이 참인 것). */
function jsonKeysOf(sources: ReadonlyMap<string, Pick<MergeSource, 'json'> | null>): Set<string> {
  const out = new Set<string>();
  for (const [k, s] of sources) if (s?.json) out.add(k);
  return out;
}

/**
 * 합친 파일의 바이트 수. 글의 바이트에서 키 자리를 빼고, 자리마다 data: 머리와 base64(3바이트마다 4바이트)를 더한다. 그림이 없는 키는 그대로 남는다.
 * JSON 자리는 따옴표까지 빼고 바꿔 적은 JSON 글의 바이트(bytes)를 더한다. 바꿔 적어 늘어난 몫이 그 안에 든다.
 */
export function mergedBytes(text: string, sources: ReadonlyMap<string, Pick<MergeSource, 'mediaType' | 'bytes' | 'json'> | null>): number {
  let total = 0;
  for (const p of splitTokens(text, new Set(sources.keys()), jsonKeysOf(sources))) {
    if (typeof p === 'string') total += Buffer.byteLength(p, 'utf8');
    else {
      const s = sources.get(p.key);
      total += !s ? Buffer.byteLength(`asset:${p.key}`, 'utf8') : s.json ? s.bytes : Buffer.byteLength(prefixOf(s.mediaType), 'utf8') + 4 * Math.ceil(s.bytes / 3);
    }
  }
  return total;
}

/**
 * 글을 글 조각과 키 자리로 나눈다. keys 에 없는 키의 asset: 은 글로 남긴다. 키는 끝까지 읽어 견준다(a1 이 a10 의 앞부분에 걸리지 않는다).
 * jsonKeys 의 키는 JSON 자리(jsonSpots)의 것만 자리이고, 그 자리는 앞뒤 따옴표까지다. 그 밖의 것은 글로 남긴다.
 */
export function splitTokens(text: string, keys: ReadonlySet<string>, jsonKeys: ReadonlySet<string> = new Set()): Array<string | { key: string }> {
  const out: Array<string | { key: string }> = [];
  const spots = jsonKeys.size ? jsonSpots(text, jsonKeys) : null;
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (!keys.has(m[1])) continue;
    if (jsonKeys.has(m[1])) {
      if (!spots?.has(m.index - 1)) continue;
      out.push(text.slice(at, m.index - 1));
      out.push({ key: m[1] });
      at = m.index + m[0].length + 1;
      continue;
    }
    out.push(text.slice(at, m.index));
    out.push({ key: m[1] });
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return out;
}

// ---- JSON 자리(draft_3d_shape_files.md 6.3절) ----

/** 쪽의 JSON 데이터 칸의 여는 태그. SDK 의 htmlPart 가 내는 것과 같다(html-page.js 의 HV_DATA_OPEN). */
export const DATA_OPEN = '<script type="application/json" data-aic-data>';
const DATA_CLOSE = '</script>';
/** 내용을 태그로 읽지 않는 요소(HTML 의 raw text, RCDATA). 이 안의 여는 태그 모양은 칸이 아니다. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);
const TAG_NAME = /<([A-Za-z][A-Za-z0-9-]*)/y;
const endTags = new Map<string, RegExp>();
/** 넣는 JSON 글에서 \uXXXX 로 바꿔 적는 글자. SDK 의 htmlJson 의 다섯(<, >, &, U+2028, U+2029)에 ' 를 더했다(작은따옴표 속성 안에서도 끝나지 않게). */
const JSON_ESCAPE = /[<>&'\u2028\u2029]/g;
/** JSON 자리 하나의 글. 따옴표까지다. */
const JSON_TOKEN = /^"asset:([A-Za-z0-9_-]+)"$/;

/** 여는 태그의 끝(>)의 자리. 따옴표 안의 > 는 건너뛴다. 없으면 -1 이다. */
function tagEnd(html: string, from: number): number {
  for (let j = from; j < html.length; j += 1) {
    const c = html.charCodeAt(j);
    if (c === 62) return j;
    if (c === 34 || c === 39) {
      const q = html.indexOf(html[j], j + 1);
      if (q < 0) return -1;
      j = q;
    }
  }
  return -1;
}

/**
 * 쪽의 JSON 데이터 칸들. 칸 안의 글의 처음과 끝(여는 태그와 닫는 태그는 뺀다)이다. 칸은 HTML 의 데이터 자리(주석, 다른 script, style 같은 글로만
 * 읽히는 요소, 태그의 속성 밖)에 있는 여는 태그가 DATA_OPEN 과 똑같고, 그 뒤의 첫 < 가 </script> 로 시작하는 것이다(SDK 의 hvStripData 와 같은 규칙).
 * 브라우저의 HTML 읽기를 모두 따르지는 않는다. script 안의 <!-- 가 바꾸는 상태는 보지 않는다. 그런 쪽에서는 칸을 덜 찾을 수도 더 찾을 수도
 * 있지만, 넣는 글은 <, >, &, ' 가 바꿔 적혀 있어 그 요소를 끝내지 못한다.
 */
export function dataBlocks(html: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) {
      const e = html.indexOf('-->', lt + 4);
      if (e < 0) break;
      i = e + 3;
      continue;
    }
    TAG_NAME.lastIndex = lt;
    const m = TAG_NAME.exec(html);
    if (!m) {
      i = lt + 1;
      continue;
    }
    const gt = tagEnd(html, lt + m[0].length);
    if (gt < 0) break;
    const name = m[1].toLowerCase();
    if (name === 'plaintext') break;
    i = gt + 1;
    if (!RAW_TEXT.has(name)) continue;
    if (name === 'script' && gt + 1 - lt === DATA_OPEN.length && html.startsWith(DATA_OPEN, lt)) {
      const close = html.indexOf('<', i);
      if (close >= 0 && html.startsWith(DATA_CLOSE, close)) {
        out.push({ start: i, end: close });
        i = close + DATA_CLOSE.length;
        continue;
      }
    }
    // 글로만 읽히는 요소는 그 닫는 태그까지 건너뛴다. 닫는 태그가 없으면 끝까지 그 요소다
    let re = endTags.get(name);
    if (!re) endTags.set(name, (re = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi')));
    re.lastIndex = i;
    const e = re.exec(html);
    if (!e) break;
    i = e.index + 2;
  }
  return out;
}

/** JSON 글의 따옴표(at)에서 시작한 글 값이 끝나는 따옴표의 자리. 없으면 -1 이다. */
function stringEnd(body: string, at: number): number {
  let k = at + 1;
  for (;;) {
    k = body.indexOf('"', k);
    if (k < 0) return -1;
    let b = k - 1;
    let slashes = 0;
    while (body.charCodeAt(b) === 92) {
      slashes += 1;
      b -= 1;
    }
    if (slashes % 2 === 0) return k;
    k += 1;
  }
}

/**
 * JSON 자리. 열쇠는 자리의 여는 따옴표의 글 안 자리이고 값은 키다. 데이터 칸(dataBlocks)의 글이 JSON 으로 풀리고, 그 안에서 글 값 하나가 따옴표까지
 * "asset:<키>" 와 똑같으며, 객체의 열쇠가 아닌(뒤에 : 가 오지 않는) 것만이다.
 */
export function jsonSpots(text: string, keys: ReadonlySet<string>): Map<number, string> {
  const spots = new Map<number, string>();
  if (!keys.size || !text.includes('asset:')) return spots;
  for (const b of dataBlocks(text)) {
    const body = text.slice(b.start, b.end);
    if (![...body.matchAll(TOKEN)].some((m) => keys.has(m[1]))) continue;
    try {
      JSON.parse(body);
    } catch {
      continue;
    }
    // 풀리는 JSON 이므로 글 값 밖에는 따옴표가 없다. 따옴표마다 글 값 하나다
    for (let j = 0; ; ) {
      const q = body.indexOf('"', j);
      if (q < 0) break;
      const close = stringEnd(body, q);
      if (close < 0) break;
      j = close + 1;
      if (close - q > 120) continue;
      const m = JSON_TOKEN.exec(body.slice(q, close + 1));
      if (!m || !keys.has(m[1])) continue;
      let p = close + 1;
      while (p < body.length && ' \t\n\r'.includes(body[p])) p += 1;
      if (body[p] !== ':') spots.set(b.start + q, m[1]);
    }
  }
  return spots;
}

/**
 * 저장할 출력의 글에서 JSON 자리의 규칙을 본다(draft_3d_shape_files.md 6.3절 3번). keys 는 as: "json" 인 키다. 그 키의 asset:<키> 가 모두 JSON 자리
 * (jsonSpots)에 있으면 null 이고, 하나라도 밖(칸 밖, 칸이 JSON 이 아님, 더 긴 글 안, 객체의 열쇠)에 있으면 그 키다. 스크립트 안에 파일의 데이터가
 * 들어가 실행되는 일을 막는다.
 */
export function jsonAssetProblem(text: string, keys: ReadonlySet<string>): string | null {
  if (!keys.size) return null;
  const spots = jsonSpots(text, keys);
  for (const m of text.matchAll(TOKEN)) if (keys.has(m[1]) && !spots.has(m.index - 1)) return m[1];
  return null;
}

/**
 * JSON 자리에 넣을 글. 원본 바이트가 UTF-8 이고 JSON 으로 풀려야 한다. <, >, &, ', U+2028, U+2029 를 \uXXXX 로 바꿔 적는다. 이 글자들은 JSON 에서
 * 글 값 안에만 나오므로 바꿔 적어도 같은 값으로 풀린다. 그래서 파일 안에 </script 가 있어도 칸이 끝나지 않는다. 틀리면 까닭의 글이다.
 */
export function jsonMergeText(bytes: Buffer): Buffer | string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return 'is not UTF-8 text';
  }
  try {
    JSON.parse(text);
  } catch (e) {
    return `is not JSON (${(e as Error).message})`;
  }
  return Buffer.from(text.replace(JSON_ESCAPE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`), 'utf8');
}

/** 글에 실제로 나오는 키 가운데 축소본으로 넣는 것과 넣지 못하는 것(그림이 없음)의 수. */
export function mergeCounts(text: string, sources: ReadonlyMap<string, MergeSource | null>): { reduced: number; missing: number } {
  const used = new Set(splitTokens(text, new Set(sources.keys()), jsonKeysOf(sources)).flatMap((p) => (typeof p === 'string' ? [] : [p.key])));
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
  const parts = splitTokens(text, new Set(sources.keys()), jsonKeysOf(sources));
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
      // JSON 자리는 바꿔 적은 JSON 글 그대로다(따옴표까지 바꾼다)
      if (s.json) {
        const body = await s.read();
        if (Buffer.isBuffer(body)) yield body;
        else for await (const c of body) yield c;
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
