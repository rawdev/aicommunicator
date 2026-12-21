// 화면과 연결된 파일 맞추기(draft_file_sync.md)의 글 다루기. 파일의 바이트를 글로 읽고(BOM, 줄바꿈), 해시를 구하고, 다시 바이트로 만들고, 두 글의
// 다른 줄을 견준다. 엔진의 플러그인 검사(checkPluginDescription)와 sync.ts 가 함께 쓴다. sync.ts 는 엔진의 AicError 를 쓰므로 엔진이 sync.ts 를 부르면
// 두 모듈이 서로 부르는 고리가 생긴다. 그래서 둘 다 부르지 않는 이 모듈에 둔다(facts.ts 와 같은 까닭).
import { createHash } from 'node:crypto';
import type { RecordId } from '@aic/protocol';

/** 연결 record 의 종류와 id 앞 글자(2절 1번). 공통 record 처럼 owner 가 없다. 플러그인의 같은 이름 record 는 owner 가 있어 owner 로 가린다. */
export const SYNC_TYPE = 'sync';
export const SYNC_PREFIX = 'sync';

/** 코어의 파일 글 한도(UTF-8 바이트, 5.1절). 플러그인이 밝힌 maxBytes 가 더 크면 이것을 쓴다. */
export const SYNC_MAX_BYTES = 10 * 1024 * 1024;

/** 확장자 목록의 길이 한도. 확장자 하나는 점을 포함해 20 글자까지다. */
const SYNC_EXTENSIONS_MAX = 20;
const SYNC_EXTENSION = /^\.[a-z0-9][a-z0-9._+-]{0,18}$/;
/** summary 의 길이 한도. 한 문장이다. */
const SYNC_SUMMARY_MAX = 300;

/** 연결 record 의 내용(2절 1번). path 는 작업 폴더 안의 / 로 나눈 상대 경로다. 두 해시는 마지막으로 맞춘 때의 sha256 이다. */
export interface SyncContent {
  instance: RecordId;
  path: string;
  /** 파일 쪽 글(BOM 을 빼고 줄바꿈을 \n 으로 맞춘 것)의 해시. */
  fileBase: string;
  /** 화면 쪽 글(플러그인의 syncText)의 해시. */
  screenBase: string;
  eol: 'lf' | 'crlf';
  bom: boolean;
}

/** 공통 상태의 연결 record 인가. 플러그인의 같은 이름 record(owner 가 있다)는 아니다. */
export function isSyncRecord(r: { type: string; owner: RecordId | null } | undefined | null): boolean {
  return Boolean(r) && r!.type === SYNC_TYPE && r!.owner === null;
}

/**
 * describe() 의 sync 가 틀린 까닭(5.1절). 맞거나 없으면 null 이다. 선언이 있으면 syncText 와 syncFrom 이 함께 있어야 하고, 선언이 없는데 두 함수가
 * 있는 것은 받는다(지원하지 않는 화면으로 본다).
 */
export function syncDeclarationProblem(sync: unknown, has: { syncText: boolean; syncFrom: boolean }): string | null {
  if (sync === undefined) return null;
  if (!sync || typeof sync !== 'object' || Array.isArray(sync)) return 'sync must be an object { extensions, maxBytes, write, summary }';
  const s = sync as Record<string, unknown>;
  if (!Array.isArray(s.extensions) || s.extensions.length === 0 || s.extensions.length > SYNC_EXTENSIONS_MAX) return `sync.extensions must be a list of 1 to ${SYNC_EXTENSIONS_MAX} extensions`;
  for (const e of s.extensions) {
    if (typeof e !== 'string' || !SYNC_EXTENSION.test(e)) return `sync.extensions has ${JSON.stringify(e)}. Write each extension in lower case with its dot, such as .md`;
  }
  if (typeof s.maxBytes !== 'number' || !Number.isInteger(s.maxBytes) || s.maxBytes <= 0) return 'sync.maxBytes must be a positive whole number of bytes';
  if (typeof s.write !== 'boolean') return 'sync.write must be true or false';
  if (typeof s.summary !== 'string' || s.summary.trim() === '' || s.summary.length > SYNC_SUMMARY_MAX) return `sync.summary must be one sentence of up to ${SYNC_SUMMARY_MAX} characters`;
  if (!has.syncText || !has.syncFrom) return 'a plugin that declares sync must also have syncText and syncFrom';
  return null;
}

/** 파일 글의 한도. 플러그인의 한도와 코어의 한도 가운데 작은 것이다. */
export function syncLimit(maxBytes: number): number {
  return Math.min(maxBytes, SYNC_MAX_BYTES);
}

/** 파일에서 읽은 글(4.1절). text 는 BOM 을 빼고 줄바꿈을 \n 으로 맞춘 것이고, eol 과 bom 은 쓸 때 원래 모양을 살리는 데 쓴다. */
export interface FileText {
  text: string;
  eol: 'lf' | 'crlf';
  bom: boolean;
}

/**
 * 파일의 바이트를 글로 읽는다. UTF-8 로 읽히지 않으면 null 이다. 줄바꿈은 \r\n 이 \n 만인 줄보다 많거나 같으면 crlf 다. 홀로 있는 \r 도 \n 으로
 * 맞춘다.
 */
export function readFileText(bytes: Uint8Array): FileText | null {
  let raw: string;
  try {
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  const bom = raw.startsWith('\uFEFF');
  const body = bom ? raw.slice(1) : raw;
  const crlf = (body.match(/\r\n/g) ?? []).length;
  const lf = (body.match(/\n/g) ?? []).length - crlf;
  return { text: body.replace(/\r\n?/g, '\n'), eol: crlf > 0 && crlf >= lf ? 'crlf' : 'lf', bom };
}

/** 글의 sha256(16진수). 파일 쪽과 화면 쪽 해시가 같은 함수를 쓴다. */
export function textHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 화면 쪽 글(\n)을 파일에 쓸 바이트로(4.3절 4번). 연결 record 의 eol 과 bom 대로 줄바꿈과 BOM 을 되살린다. */
export function fileBytes(text: string, eol: 'lf' | 'crlf', bom: boolean): Buffer {
  const body = eol === 'crlf' ? text.replace(/\n/g, '\r\n') : text;
  return Buffer.from(bom ? `\uFEFF${body}` : body, 'utf8');
}

/**
 * 두 글의 다른 줄(4.2절). 앞과 뒤의 같은 줄을 뺀 가운데가 바뀐 곳이다. changedLines 는 가운데의 줄 수(지운 쪽과 새 쪽 가운데 많은 것)이고, from 은
 * now 에서 처음 바뀐 줄의 번호(1부터), lines 는 now 의 바뀐 줄 앞 몇 줄이다. 한 줄은 120 글자까지 싣는다. 같으면 changedLines 가 0 이다.
 */
export function changedLinesOf(base: string, now: string, max = 3): { changedLines: number; from: number; lines: string[] } {
  const split = (t: string) => (t === '' ? [] : t.replace(/\n$/, '').split('\n'));
  const a = split(base);
  const b = split(now);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const gone = a.length - head - tail;
  const added = b.slice(head, b.length - tail);
  const changedLines = Math.max(gone, added.length);
  // 끝의 줄바꿈만 다른 글은 줄로는 같다. 그래도 바뀐 것이므로 한 줄로 친다
  if (changedLines === 0 && base !== now) return { changedLines: 1, from: Math.max(1, b.length), lines: [] };
  return { changedLines, from: head + 1, lines: added.slice(0, max).map((l) => (l.length > 120 ? `${l.slice(0, 120)}...` : l)) };
}

/**
 * 맞추기의 판단(4.1절 표). 둘 다 그대로면 none, 파일만 바뀌었으면 import, 화면만 바뀌었으면 write, 둘 다 바뀌었으면 conflict 다. 사람이 고른
 * prefer 가 있으면 바뀐 것이 하나라도 있을 때 그쪽을 쓴다(4.2절).
 */
export function syncDecision(fileChanged: boolean, screenChanged: boolean, prefer?: 'file' | 'screen'): 'none' | 'import' | 'write' | 'conflict' {
  if (!fileChanged && !screenChanged) return 'none';
  if (prefer) return prefer === 'file' ? 'import' : 'write';
  if (fileChanged && screenChanged) return 'conflict';
  return fileChanged ? 'import' : 'write';
}
