// 플러그인이 plan 의 답으로 만드는 작업 파일(draft_3d_shape_files.md 4.2절, rawdev 2026-12-16 10절의 추천을 모두 받음). 3D 의 모양 파일에서
// 시작했지만 모든 플러그인이 쓰는 계약이다(PlanOk.files). 엔진의 plan(planSteps)이 부른다. 여기서는 답의 모양을 보고 바꿀 값을 고르기만 하고,
// 넣기(blobs, files)와 거절(AicError)은 엔진이 한다. files.ts 와 folder.ts 는 엔진의 AicError 를 쓰므로 엔진이 부르면 서로 부르는 고리가 생긴다.
// 그래서 둘을 부르지 않는다(facts.ts 와 같은 까닭).
import { createHash } from 'node:crypto';
import { safeOutputName } from '../store/bundle.ts';
import { secretName } from './secret-names.ts';

/** 플러그인이 만드는 파일 하나의 한도(UTF-8 바이트). 큰 파일의 기준(10MB)보다 작게 두어 큰 파일의 규칙에 닿지 않는다(2.3절 2번). */
export const PLUGIN_FILE_MAX_BYTES = 2 * 1024 * 1024;
/** 플러그인이 만드는 파일의 형식. 스크립트나 그림으로 쓰일 수 있는 형식(SVG, HTML)을 만들지 못하게 이것 하나만 받는다(4.2절 3번). */
export const PLUGIN_FILE_MEDIA_TYPE = 'application/json; charset=utf-8';
/** 임시 이름의 모양. 조작의 as 와 같다(protocol 의 checkOperationRequest). $~ 로 시작하는 이름은 코어와 플러그인이 짓는 record 의 것이다. */
const TEMP_NAME = /^\$[^\s$~)][^\s)]*$/;
const FIELDS = new Set(['name', 'text', 'fileName']);
/** 짝이 없는 서로게이트. 이런 글은 UTF-8 로 옮길 수 없다(옮기면 U+FFFD 가 되어 다른 바이트가 된다). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** 검사를 지난 파일 하나. fileName 은 고친 보이는 이름이고 bytes 는 넣을 UTF-8 바이트, digest 는 그 sha256 이다. */
export interface CheckedPlanFile {
  name: string;
  text: string;
  fileName: string;
  bytes: Buffer;
  digest: string;
}

/** 보이는 이름. 경로 부분을 떼고 위험한 글자를 바꾼 뒤 끝에 .json 을 붙인다(이미 .json 이면 그대로). */
export function planFileName(name: string): string {
  return safeOutputName((name.split(/[\\/]/).pop() ?? '').trim(), '.json', new Set());
}

/**
 * 답의 files 를 본다. 모양이 맞으면 검사를 지난 파일들이고, 틀리면 까닭의 글(영어, 플러그인과 AI 가 읽는다)이다. 보는 것: 목록과 칸의 모양(모르는 칸은
 * 받지 않는다. 옛 코어가 모르는 칸을 조용히 버리는 일을 새 칸에서 되풀이하지 않으려는 것이다), 임시 이름의 모양과 겹침, 글이 UTF-8 로 옮겨지는지,
 * 한도(PLUGIN_FILE_MAX_BYTES), JSON 으로 풀리는지, 비밀 파일의 이름인지.
 */
export function checkPlanFiles(files: unknown): CheckedPlanFile[] | string {
  if (!Array.isArray(files)) return 'files must be a list of { name, text, fileName }';
  const out: CheckedPlanFile[] = [];
  const names = new Set<string>();
  for (const [i, f] of files.entries()) {
    const at = `files[${i}]`;
    if (!f || typeof f !== 'object' || Array.isArray(f)) return `${at} must be an object { name, text, fileName }`;
    const extra = Object.keys(f).filter((k) => !FIELDS.has(k));
    if (extra.length) return `${at} has fields this core does not know: ${extra.join(', ')}. A file has only name, text and fileName`;
    const { name, text, fileName } = f as Record<string, unknown>;
    if (typeof name !== 'string' || !TEMP_NAME.test(name)) return `${at}.name (${JSON.stringify(name) ?? 'undefined'}) must be a temporary name that starts with $, like $f1`;
    if (names.has(name)) return `The file name ${name} appears twice in files`;
    names.add(name);
    if (typeof text !== 'string') return `${at}.text of ${name} must be a string`;
    if (typeof fileName !== 'string') return `${at}.fileName of ${name} must be a string`;
    if (LONE_SURROGATE.test(text)) return `The text of file ${name} cannot be written as UTF-8 (it has a lone surrogate)`;
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.length > PLUGIN_FILE_MAX_BYTES) return `The text of file ${name} is ${bytes.length} bytes in UTF-8, over the limit of ${PLUGIN_FILE_MAX_BYTES} bytes (2 MB) for a file made by a plugin`;
    try {
      JSON.parse(text);
    } catch (e) {
      return `The text of file ${name} is not JSON (${(e as Error).message}). A file made by a plugin is application/json only`;
    }
    const shown = planFileName(fileName);
    if (secretName(shown)) return `The name of file ${name} becomes ${shown}, the name of a file that may hold keys or passwords. Choose another fileName`;
    out.push({ name, text, fileName: shown, bytes, digest: createHash('sha256').update(bytes).digest('hex') });
  }
  return out;
}

/**
 * 값 안에서 파일의 임시 이름과 똑같은 글 값을 파일 id 로 바꾼다. 객체의 열쇠와 더 긴 글 안의 이름은 바꾸지 않는다(엔진의 replaceTemps 와 같다).
 * used 에 바꾼 이름을 더한다.
 */
export function replaceFileNames(value: unknown, ids: ReadonlyMap<string, string>, used: Set<string>): unknown {
  if (typeof value === 'string') {
    const id = ids.get(value);
    if (id === undefined) return value;
    used.add(value);
    return id;
  }
  if (Array.isArray(value)) return value.map((v) => replaceFileNames(v, ids, used));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replaceFileNames(v, ids, used)]));
  return value;
}

/** 값 안에서 임시 이름의 모양($f1 같은 것)인 글 값을 모두 out 에 더한다. 객체의 열쇠는 보지 않는다. */
export function collectTempNames(value: unknown, out: Set<string>): void {
  if (typeof value === 'string') {
    if (TEMP_NAME.test(value)) out.add(value);
  } else if (Array.isArray(value)) {
    for (const v of value) collectTempNames(v, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectTempNames(v, out);
  }
}

/** 값 안에서 names 의 이름과 똑같은 글 값을 모두 out 에 더한다. 객체의 열쇠는 보지 않는다. */
export function collectNames(value: unknown, names: ReadonlySet<string>, out: Set<string>): void {
  if (typeof value === 'string') {
    if (names.has(value)) out.add(value);
  } else if (Array.isArray(value)) {
    for (const v of value) collectNames(v, names, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectNames(v, names, out);
  }
}

/** 값 안에서 names 의 이름과 똑같은 글 값 하나. 없으면 null 이다. */
export function findName(value: unknown, names: ReadonlySet<string>): string | null {
  if (typeof value === 'string') return names.has(value) ? value : null;
  if (Array.isArray(value)) {
    for (const v of value) {
      const found = findName(v, names);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) {
      const found = findName(v, names);
      if (found) return found;
    }
  }
  return null;
}
