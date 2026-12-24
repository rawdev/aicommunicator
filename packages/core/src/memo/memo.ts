// 코어 메모함과 작업 의도(029), 작업 개요(draft_work_reading_note.md), 링크(rawdev 2026-12-11). 메모, 의도, 개요, 링크는 owner 가 없는 코어 record 이고,
// 코어의 계산기가 바꾼다.
// 플러그인은 이 record 를 받지 않는다. 메모의 글 속 표시는 코어의 파서와 포매터로만 읽고 쓴다.
import { createHash } from 'node:crypto';
import { BRIEF_ID, INTENT_ID, isCoreId, type ContentRef, type CoreSegment, type MemoExternal, type RecordId } from '@aic/protocol';
import { applyTextEdits, readTextEdits, textEditFailText, TEXT_EDITS_MAX, type OperationDescription, type TextEdit, type TextEditChange, type TextEditsResult } from '@aic/plugin-sdk';
import { QUESTION_OPERATION_DESCRIPTIONS } from '../questions/operations.ts';
import type { StoredRecord } from '../store/store.ts';

export const CORE_TYPES: ReadonlySet<string> = new Set(['memo', 'intent', 'brief', 'link', 'question', 'answer', 'talk']);
/** 코어가 뽑은 참조를 색인에 남길 때의 추출기 버전. */
export const CORE_EXTRACTOR = 'aic.core@1';

/**
 * 코어 메모의 데이터 버전(032 11절, 21절). 2 에서 외부 결과(external)가 더해졌다. 칸을 더하기만 했으므로 옛 메모(1)는 그대로
 * 2 의 메모로 읽히고 바꾸는 변환이 없다. 그래서 record 에는 적지 않고 이 상수와 메모 읽기 응답에 둔다.
 */
export const MEMO_DATA_VERSION = 2;

export interface MemoContent {
  text: CoreSegment[];
  /** 플러그인이 없는 도구의 결과(032 8절). 그림은 blob 이고 여기에는 digest 만 둔다. */
  external?: MemoExternal;
}

/** 외부 결과 메모의 그림 한도와 형식(032 8절). SVG 와 HTML 은 받지 않는다. 화면에서 무엇을 실행하는 통로가 되지 않게 하기 위해서다. */
export const MEMO_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const MEMO_IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const TOOL_MAX = 100;
const LINK_MAX = 2048;

/** 내용의 첫 바이트(magic number)로 본 그림 형식. 네 형식이 아니면 null 이다. */
export function sniffImage(bytes: Uint8Array): string | null {
  const at = (i: number, ...want: number[]) => want.every((b, k) => bytes[i + k] === b);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (at(4, 0x37, 0x61) || at(4, 0x39, 0x61))) return 'image/gif';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}

/** http(s) 주소만 받는다. javascript:, data: 같은 것은 화면에서 실행되는 통로가 될 수 있다. */
export function isWebLink(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * core.memo.add 의 external 입력을 검사한다(032 8절). 화면의 검사는 편의일 뿐이고 여기가 기준이다. 그림은 base64 를 풀어 2MB 와
 * 형식을 보고, 선언한 형식과 내용의 첫 바이트가 같아야 받는다. 돌려주는 bytes 는 부른 쪽이 그 저장 작업의 blob 으로 넣는다.
 */
export function checkExternal(value: unknown): { external: Omit<MemoExternal, 'image'>; image: { mediaType: string; bytes: Buffer } | null } {
  const bad = (text: string, reason = 'external_invalid') => new CoreReject('INVALID_INPUT', text, reason);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad('external must have the shape { tool, link?, image?, note? }');
  const v = value as Record<string, unknown>;
  const extra = Object.keys(v).filter((k) => !['tool', 'link', 'image', 'note'].includes(k));
  if (extra.length) throw bad(`external has unknown fields: ${extra.join(', ')}`);
  if (typeof v.tool !== 'string' || v.tool.trim() === '') throw bad('Write the name of the tool that produced the result in external.tool');
  if ([...v.tool.trim()].length > TOOL_MAX) throw bad(`external.tool is up to ${TOOL_MAX} characters`);
  const out: Omit<MemoExternal, 'image'> = { tool: v.tool.trim() };
  if (v.link !== undefined) {
    if (typeof v.link !== 'string' || v.link.length > LINK_MAX || !isWebLink(v.link.trim())) throw bad('external.link accepts only http or https addresses', 'external_link_invalid');
    out.link = v.link.trim();
  }
  if (v.note !== undefined) {
    if (typeof v.note !== 'string') throw bad('external.note must be text');
    if (v.note.trim() !== '') out.note = v.note;
  }
  if (v.image === undefined) return { external: out, image: null };
  if (typeof v.image !== 'object' || v.image === null || Array.isArray(v.image)) throw bad('external.image must have the shape { mediaType, data }');
  const img = v.image as Record<string, unknown>;
  const imgExtra = Object.keys(img).filter((k) => k !== 'mediaType' && k !== 'data');
  if (imgExtra.length) throw bad(`external.image has unknown fields: ${imgExtra.join(', ')}`);
  if (typeof img.mediaType !== 'string' || !MEMO_IMAGE_TYPES.includes(img.mediaType)) {
    throw bad(`Only ${MEMO_IMAGE_TYPES.join(', ')} pictures are accepted. SVG and HTML are not accepted`, 'image_type_unsupported');
  }
  if (typeof img.data !== 'string' || img.data === '') throw bad('Write the picture in base64 in external.image.data', 'image_data_invalid');
  // 풀기 전에 길이로 먼저 거른다. base64 넉 자가 세 바이트다.
  if (img.data.length > Math.ceil(MEMO_IMAGE_MAX_BYTES / 3) * 4) throw tooLarge();
  if (img.data.length % 4 !== 0 || !BASE64.test(img.data)) throw bad('external.image.data is not base64', 'image_data_invalid');
  const bytes = Buffer.from(img.data, 'base64');
  if (bytes.length > MEMO_IMAGE_MAX_BYTES) throw tooLarge();
  const seen = sniffImage(bytes);
  if (seen !== img.mediaType) {
    throw bad(`The picture content is not ${img.mediaType}${seen ? ` (the content is ${seen})` : ''}. It is accepted only when the first bytes of the content match the declared format`, 'image_content_mismatch');
  }
  return { external: out, image: { mediaType: img.mediaType, bytes } };
}

function tooLarge(): CoreReject {
  return new CoreReject('RESOURCE_LIMIT', `Pictures are accepted up to ${MEMO_IMAGE_MAX_BYTES / 1024 / 1024}MB`, 'image_too_large');
}

/**
 * 원인(cause.ops)에 남길 조작. 외부 결과의 그림 바이트(external.image.data)는 history 에 남기지 않고 record 와 같은
 * { mediaType, digest, size } 로 바꾼다. 바이트는 blob 에만 있다. 모양이 틀린 입력은 그대로 두고, 그 요청은 계산에서 거절된다.
 */
export function causeOps<T extends { op: string; input?: Record<string, unknown> }>(steps: readonly T[]): T[] {
  return steps.map((s) => {
    const ext = s.op === 'core.memo.add' ? (s.input?.external as { image?: { mediaType?: unknown; data?: unknown } } | undefined) : undefined;
    const data = ext?.image?.data;
    if (typeof data !== 'string') return s;
    const bytes = Buffer.from(data, 'base64');
    const image = { mediaType: ext!.image!.mediaType, digest: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
    return { ...s, input: { ...s.input, external: { ...ext, image } } };
  });
}

/** 메모의 외부 결과를 읽는 글(032 8절, 21절). 그림 바이트는 넣지 않는다. 재료 글에는 그림이 있다는 것만 적는다. */
export function externalText(e: MemoExternal, material = false): string {
  const parts = [`External result: ${e.tool}`];
  if (e.link) parts.push(`link ${e.link}`);
  if (e.image) parts.push(material ? 'has a picture' : `has a picture (${e.image.mediaType}, ${e.image.size} bytes, digest ${e.image.digest})`);
  if (e.note) parts.push(`note: ${e.note}`);
  return parts.join(', ');
}
export interface IntentContent {
  text: string;
}

/**
 * 링크의 내용(rawdev 2026-12-11). 화면의 record 하나(from)가 같은 작업의 다른 record 묶음(targets, 여러 화면에 걸쳐도 된다)을 가리킨다. AI 가
 * read_concept 의 link 로 그 묶음만 한 번에 읽어 토큰을 덜 쓰게 하려는 것이다. 메모의 표시처럼 무른 참조라 대상이 나중에 지워져도 링크는 남는다.
 * 대상 아래의 record 까지 가리키는 방법(subtree)은 두지 않았다. 코어가 플러그인의 계층을 알 일반적인 방법이 없어서다(rawdev 2026-12-11).
 */
export interface LinkContent {
  from: RecordId;
  targets: RecordId[];
  /** 사람과 AI 가 보는 짧은 이름. 없으면 칸이 없다. */
  label?: string;
}

/** 링크 하나의 대상 수와 이름의 길이(글자) 한도. */
export const LINK_TARGETS_MAX = 100;
export const LINK_LABEL_MAX = 100;

/** 작업 개요의 내용. 작업 의도처럼 평문이다(draft_work_reading_note.md 3절). */
export interface BriefContent {
  text: string;
}

/**
 * 작업 개요의 길이 한도(글자, 코드 포인트). 넘으면 RESOURCE_LIMIT 로 거절한다. 처음 여는 읽기가 작은 작업에서도 2만 6천 자 안팎이고 안내문
 * 전체가 6천 자 안팎이라, 작업 하나의 안내가 그 절반을 넘지 않게 한다(draft_work_reading_note.md 3.2절). 권하는 길이는 1,000자 안이다.
 */
export const BRIEF_MAX = 2000;

/** 코어 record 인가. 인스턴스 record 도 owner 가 없지만 메모함에 들지 않는다. */
export function isCoreRecord(r: { owner: RecordId | null; type: string } | undefined | null): boolean {
  return Boolean(r) && r!.owner === null && CORE_TYPES.has(r!.type);
}

export interface ParsedCoreMark {
  ref: string;
  text: string;
}
export type ParsedCoreSegment = string | ParsedCoreMark;

const ID_AT = /^(\$[^\s),]+|[A-Za-z]+\d+)(?:,[^)]*)?\)/;

/**
 * `[철수](n1)` 를 조각으로 나눈다. `\[`, `\]`, `\\` 는 글자 그대로다(029 2.1절). AI 읽기의 `[철수](n1, 지워진 node)` 도
 * n1 을 가리키는 표시로 읽는다. 그래서 그대로 고쳐 보내면 대상이 없어 거절된다.
 */
export function parseCoreText(text: string): ParsedCoreSegment[] {
  const out: ParsedCoreSegment[] = [];
  let buf = '';
  const flush = () => {
    if (buf !== '') out.push(buf);
    buf = '';
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length && '[]\\'.includes(text[i + 1])) {
      buf += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '[') {
      const mark = readMark(text, i);
      if (mark) {
        flush();
        out.push({ ref: mark.ref, text: mark.text });
        i = mark.end;
        continue;
      }
    }
    buf += ch;
    i += 1;
  }
  flush();
  return out;
}

function readMark(text: string, start: number): { ref: string; text: string; end: number } | null {
  let shown = '';
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length && '[]\\'.includes(text[i + 1])) {
      shown += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '[') return null;
    if (ch === ']') break;
    shown += ch;
    i += 1;
  }
  if (text[i] !== ']' || text[i + 1] !== '(') return null;
  const m = ID_AT.exec(text.slice(i + 2));
  if (!m) return null;
  return { ref: m[1], text: shown, end: i + 2 + m[0].length };
}

const escape = (s: string) => s.replace(/[\\[\]]/g, (c) => `\\${c}`);

/** AI 와 주고받는 글로 옮긴다. 보통 글의 대괄호와 역슬래시는 감싼다. 지워진 대상은 `[철수](n1, 지워진 node)` 로 적는다. */
export function formatCoreText(segments: CoreSegment[], removedType: (id: RecordId) => string | null): string {
  return segments
    .map((s) => {
      if (typeof s === 'string') return escape(s);
      const gone = removedType(s.ref);
      return `[${escape(s.text)}](${s.ref}${gone ? `, deleted ${gone}` : ''})`;
    })
    .join('');
}

/** 사람이 읽는 글. 지워진 대상은 "철수(지워진 node)" 로 적는다(999 2.1절). */
export function plainCoreText(segments: CoreSegment[], removedType: (id: RecordId) => string | null): string {
  return segments
    .map((s) => {
      if (typeof s === 'string') return s;
      const gone = removedType(s.ref);
      return gone ? `${s.text} (deleted ${gone})` : s.text;
    })
    .join('');
}

/** 코어 record 의 참조. 메모의 표시와 링크는 늘 무른 참조다(029 6절). 의도와 작업 개요는 평문이라 참조가 없다. */
export function coreRefs(rec: { id: RecordId; type: string; content: unknown }): ContentRef[] {
  if (rec.type === 'link') {
    const c = rec.content as LinkContent | null;
    if (!c) return [];
    const out: ContentRef[] = [{ from: rec.id, to: c.from, kind: 'link_from', soft: true }];
    for (const t of [...new Set(c.targets ?? [])]) out.push({ from: rec.id, to: t, kind: 'link_target', soft: true });
    return out;
  }
  if (rec.type !== 'memo') return [];
  const out: ContentRef[] = [];
  const seen = new Set<string>();
  for (const s of (rec.content as MemoContent | null)?.text ?? []) {
    if (typeof s === 'string' || seen.has(s.ref)) continue;
    seen.add(s.ref);
    out.push({ from: rec.id, to: s.ref, kind: 'memo_mark', soft: true });
  }
  return out;
}

/** 메모가 가리키는 대상. 의도의 글은 평문이라 대상이 없다. */
export function memoTargets(content: unknown): RecordId[] {
  const text = (content as MemoContent | null)?.text;
  if (!Array.isArray(text)) return [];
  return [...new Set(text.flatMap((s) => (typeof s === 'string' ? [] : [s.ref])))];
}

/** 링크가 가리키는 record(출발과 대상). 메모의 memoTargets 처럼 존재 검사와 지워진 대상 찾기가 쓴다. */
export function linkRecords(content: unknown): RecordId[] {
  const c = content as LinkContent | null;
  if (!c || typeof c.from !== 'string') return [];
  return [...new Set([c.from, ...(Array.isArray(c.targets) ? c.targets : [])])];
}

/** 코어 record 가 가리키는 record. 메모는 표시의 대상, 링크는 출발과 대상이다. 의도와 작업 개요는 없다. */
export function coreTargets(rec: { type: string; content: unknown }): RecordId[] {
  if (rec.type === 'memo') return memoTargets(rec.content);
  if (rec.type === 'link') return linkRecords(rec.content);
  return [];
}

/** 코어 조작이 보는 상태. 같은 요청의 앞 조작이 만든 임시 이름의 record 도 든다. */
export type CoreState = Map<RecordId, Pick<StoredRecord, 'id' | 'type' | 'owner' | 'content'>>;

export interface CoreChange {
  id: RecordId;
  type: 'memo' | 'intent' | 'brief' | 'link';
  after: MemoContent | IntentContent | BriefContent | LinkContent | null;
  prefix?: string;
}

export interface CoreHelpers {
  /** 빈 표시 글자 `[](n1)` 의 이름. 이것만 플러그인을 부른다(029 4.1절). */
  label(id: RecordId): Promise<string>;
  /** 지우려는 메모를 가리키는 살아 있는 플러그인 record(029 3.3절). 저장된 색인을 읽으므로 비동기다. */
  stickersOf(memo: RecordId): Promise<Array<{ id: RecordId; owner: RecordId | null; target: RecordId | null }>>;
  /** 외부 결과의 그림을 이 요청의 저장 작업에 blob 으로 넣고 digest 를 돌려준다. 요청이 거절되면 함께 버려진다. */
  putImage(bytes: Buffer): Promise<string>;
  /**
   * 지워진 대상의 마지막 type(reads.ts 의 removedType 과 같다). core.memo.edit 가 메모 글을 read_memos 가 보이는 모양
   * `[철수](n1, deleted node)` 그대로 적어 찾기가 AI 가 읽은 글과 맞게 하려고 쓴다. ids 를 한 번에 읽어 두고 동기로 묻는다.
   */
  removedType(ids: RecordId[]): Promise<(id: RecordId) => string | null>;
  /**
   * 링크의 대상이 될 수 있는지. 그 record 의 화면 플러그인이 좁혀 읽기(project 의 scope)로 그 record 를 읽을 수 있어야 한다. read_concept 의 link 가
   * 그 읽기로 대상을 싣기 때문이다. 읽지 못하면 플러그인의 거절 글을 돌려주고, 읽으면 null 이다.
   */
  narrowRead(id: RecordId): Promise<string | null>;
  tempNames: string[];
}

export class CoreReject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'RESOURCE_LIMIT',
    message: string,
    readonly reason?: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

function textInput(input: Record<string, unknown>, key: string, what: string, h: CoreHelpers, allowEmpty = false): string {
  const v = input[key];
  if (allowEmpty && (v === undefined || v === null)) return '';
  if (typeof v !== 'string' || (!allowEmpty && v.trim() === '')) throw new CoreReject('INVALID_INPUT', `${what} is empty`);
  if (h.tempNames.includes(v)) throw new CoreReject('INVALID_INPUT', `"${v}" is the same as a temporary name in this request, so it cannot be written as text`);
  return v;
}

async function toSegments(state: CoreState, text: string, h: CoreHelpers): Promise<CoreSegment[]> {
  const out: CoreSegment[] = [];
  for (const part of parseCoreText(text)) {
    if (typeof part === 'string') {
      if (h.tempNames.includes(part)) throw new CoreReject('INVALID_INPUT', `"${part}" is the same as a temporary name in this request, so it cannot be written as text`);
      const last = out[out.length - 1];
      if (typeof last === 'string') out[out.length - 1] = last + part;
      else out.push(part);
      continue;
    }
    const target = state.get(part.ref);
    // 화면 그룹 record(032 43.2절)도 인스턴스처럼 코어의 것이다. 플러그인의 group record 는 owner 가 있어 여기에 걸리지 않는다
    if (target && (isCoreRecord(target) || target.type === 'instance' || (target.type === 'group' && target.owner === null) || isCoreId(part.ref))) {
      throw new CoreReject('INVALID_INPUT', `A mark in a memo cannot point to a core record: ${part.ref}`);
    }
    // 대상이 있는지는 요청의 마지막 후보 상태에서 본다. 빈 표시 글자만 지금 이름을 물어 채운다.
    if (part.text === '') {
      if (!target) throw new CoreReject('TARGET_NOT_FOUND', `Cannot find ${part.ref} that the mark in the memo points to`);
      out.push({ ref: part.ref, text: await h.label(part.ref) });
    } else out.push({ ref: part.ref, text: part.text });
  }
  return out;
}

function needMemo(state: CoreState, id: unknown): Pick<StoredRecord, 'id' | 'type' | 'owner' | 'content'> {
  if (typeof id !== 'string' || id === '') throw new CoreReject('INVALID_INPUT', 'A memo id is required');
  const r = state.get(id);
  if (!r) throw new CoreReject('TARGET_NOT_FOUND', `Cannot find memo ${id}`);
  if (!(r.type === 'memo' && r.owner === null)) throw new CoreReject('INVALID_INPUT', `${id} is not a memo`);
  return r;
}

/** 링크가 가리킬 수 있는 record 인가. 화면(플러그인)의 record 만이다. 코어 record, 인스턴스, 화면 그룹은 안 된다(메모의 표시와 같다). */
function linkable(state: CoreState, id: RecordId, what: string): Pick<StoredRecord, 'id' | 'type' | 'owner' | 'content'> {
  const r = state.get(id);
  if (r && (isCoreRecord(r) || r.type === 'instance' || r.owner === null)) throw new CoreReject('INVALID_INPUT', `A link ${what} cannot be a core record, a screen or a screen group: ${id}`, 'link_core_record');
  if (isCoreId(id)) throw new CoreReject('INVALID_INPUT', `A link ${what} cannot be a core record: ${id}`, 'link_core_record');
  if (!r) throw new CoreReject('TARGET_NOT_FOUND', `Cannot find ${id}, the link ${what}`);
  return r;
}

/** 링크의 대상 목록 입력. 같은 id 는 하나로 줄이고, 출발 record 는 넣지 않는다. 대상마다 그 화면이 좁혀 읽을 수 있어야 한다. */
async function linkTargetsInput(state: CoreState, value: unknown, from: RecordId, h: CoreHelpers): Promise<RecordId[]> {
  if (!Array.isArray(value) || value.length === 0 || !value.every((x) => typeof x === 'string' && x !== '')) {
    throw new CoreReject('INVALID_INPUT', 'targets must be a non-empty list of record ids, such as ["s3", "n5"]', 'link_targets_invalid');
  }
  const ids = [...new Set(value as string[])];
  if (ids.length > LINK_TARGETS_MAX) throw new CoreReject('RESOURCE_LIMIT', `A link has up to ${LINK_TARGETS_MAX} targets, and this list has ${ids.length}. Make more than one link`, 'link_targets_too_many');
  if (ids.includes(from)) throw new CoreReject('INVALID_INPUT', `${from} is the record the link starts from, so it cannot be a target too`, 'link_targets_invalid');
  for (const id of ids) {
    linkable(state, id, 'target');
    const why = await h.narrowRead(id);
    if (why !== null) throw new CoreReject('INVALID_INPUT', `${id} cannot be a link target, because its screen cannot read it in a narrowed read: ${why}. Point to a record its screen reads with scope (for example the scene or node that holds it)`, 'link_target_unreadable');
  }
  return ids;
}

/** 링크의 이름 입력. 빼거나 빈 글이면 이름이 없다. */
function linkLabelInput(input: Record<string, unknown>, h: CoreHelpers): string | null {
  const v = input.label;
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new CoreReject('INVALID_INPUT', 'label must be text');
  const t = v.trim();
  if (t === '') return null;
  if (h.tempNames.includes(t)) throw new CoreReject('INVALID_INPUT', `"${t}" is the same as a temporary name in this request, so it cannot be written as text`);
  if ([...t].length > LINK_LABEL_MAX) throw new CoreReject('INVALID_INPUT', `label is up to ${LINK_LABEL_MAX} characters`, 'link_label_too_long');
  return t;
}

function needLink(state: CoreState, id: unknown): Pick<StoredRecord, 'id' | 'type' | 'owner' | 'content'> {
  if (typeof id !== 'string' || id === '') throw new CoreReject('INVALID_INPUT', 'A link id is required');
  const r = state.get(id);
  if (!r) throw new CoreReject('TARGET_NOT_FOUND', `Cannot find link ${id}`);
  if (!(r.type === 'link' && r.owner === null)) throw new CoreReject('INVALID_INPUT', `${id} is not a link`);
  return r;
}

/** 요약에 쓰는 링크 한 줄. "lnk3 "전투 자료": s3 -> n5, n7". */
function linkLine(id: string, c: LinkContent): string {
  return `${id}${c.label ? ` "${short(c.label)}"` : ''}: ${c.from} -> ${c.targets.join(', ')}`;
}

const short = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}...` : s);
const quote = (segs: CoreSegment[]) => `"${short(plainCoreText(segs, () => null))}"`;

/** 작업 개요가 한도를 넘으면 거절한다. 길이는 글자(코드 포인트)로 잰다. */
function briefLength(text: string): void {
  const n = [...text].length;
  if (n > BRIEF_MAX) {
    throw new CoreReject('RESOURCE_LIMIT', `The work brief is up to ${BRIEF_MAX.toLocaleString('en-US')} characters, and this text is ${n.toLocaleString('en-US')}. Shorten it (aim for under 1,000)`, 'brief_too_long', { max: BRIEF_MAX, length: n });
  }
}

/** 고치기(core.memo.edit, core.intent.edit, core.brief.edit)의 요약에 넣는 바뀐 곳의 수. 나머지는 수만 적는다. 글 전체는 넣지 않는다. */
const EDIT_SNIPPETS_SHOWN = 10;

/** 고치기의 edits 입력. 모양이 틀리면 거절한다. */
function editsInput(value: unknown): TextEdit[] {
  const read = readTextEdits(value);
  if (!read.ok) throw new CoreReject('INVALID_INPUT', read.message, 'edits_invalid');
  return read.edits;
}

/** 찾아 바꾸기가 실패하면 아무것도 바꾸지 않고 거절한다. details 에 실패한 차례, 까닭, 맞은 곳의 수를 둔다. */
function editsApplied(text: string, edits: TextEdit[], reread: string, details: Record<string, unknown>): Extract<TextEditsResult, { ok: true }> {
  const res = applyTextEdits(text, edits);
  if (!res.ok) throw new CoreReject('INVALID_INPUT', textEditFailText(res, reread), `edit_${res.reason}`, { ...details, edit: res.edit, reason: res.reason, count: res.count });
  return res;
}

/** "memo3: 2 edits: "...바뀐 곳..."; "...바뀐 곳..." (3 places)". 바뀐 곳과 그 둘레만 적는다. */
function editSummary(what: string, changes: TextEditChange[]): string {
  const shown = changes.slice(0, EDIT_SNIPPETS_SHOWN).map((c) => `"${c.snippet}"${c.count > 1 ? ` (${c.count} places)` : ''}`);
  const more = changes.length > shown.length ? `; ${changes.length - shown.length} more not shown` : '';
  return `${what}: ${changes.length} ${changes.length === 1 ? 'edit' : 'edits'}: ${shown.join('; ')}${more}`;
}

/** 코어 조작 하나를 계산한다. 앞 조작의 결과가 든 상태를 받는다. */
export async function planCore(
  state: CoreState,
  step: { op: string; as?: string; input?: Record<string, unknown> },
  stepIndex: number,
  h: CoreHelpers,
): Promise<{ changes: CoreChange[]; summary: string }> {
  const input = step.input ?? {};
  switch (step.op) {
    case 'core.memo.add': {
      // 외부 결과 메모는 그림이나 링크만으로도 된다. 그래서 external 이 있으면 글을 비워 둘 수 있다(032 21절).
      const checked = input.external === undefined ? null : checkExternal(input.external);
      const text = await toSegments(state, textInput(input, 'text', 'The memo text', h, checked !== null), h);
      const id = step.as ?? `$~${stepIndex}.0`;
      if (!checked) return { changes: [{ id, type: 'memo', prefix: 'memo', after: { text } }], summary: `Memo added (${id}): ${quote(text)}` };
      const external: MemoExternal = { ...checked.external };
      if (checked.image) external.image = { mediaType: checked.image.mediaType, digest: await h.putImage(checked.image.bytes), size: checked.image.bytes.length };
      return {
        changes: [{ id, type: 'memo', prefix: 'memo', after: { text, external } }],
        summary: `Memo added (${id}): ${quote(text)} (external result: ${external.tool}${external.image ? ', has a picture' : ''})`,
      };
    }
    case 'core.memo.update': {
      const r = needMemo(state, input.memo);
      // 고치기는 글만 바꾸고 외부 결과는 그대로 둔다. 외부 결과를 바꾸려면 새 메모를 만든다(032 21절).
      if (input.external !== undefined) throw new CoreReject('INVALID_INPUT', 'An external result (external) is put in only when the memo is created. To change it, create a new memo and delete this one', 'external_not_editable');
      const external = (r.content as MemoContent).external;
      const text = await toSegments(state, textInput(input, 'text', 'The memo text', h, external !== undefined), h);
      return {
        changes: [{ id: r.id, type: 'memo', after: external ? { text, external } : { text } }],
        summary: `${r.id}: from ${quote((r.content as MemoContent).text)} to ${quote(text)}`,
      };
    }
    case 'core.memo.edit': {
      // 글의 일부를 찾아 바꾼다(rawdev 2026-12-09). 찾기는 read_memos 가 보이는 글(표시와 지워진 대상의 표시 포함)에서 하고, 결과는
      // core.memo.update 와 같은 길(textInput, toSegments)로 다시 읽는다. 외부 결과는 고치기처럼 그대로 둔다.
      const r = needMemo(state, input.memo);
      const edits = editsInput(input.edits);
      const { text: was, external } = r.content as MemoContent;
      const shown = formatCoreText(was, await h.removedType(memoTargets(r.content)));
      const res = editsApplied(shown, edits, `Read the memo again with read_memos (ids: ["${r.id}"])`, { memo: r.id });
      const text = await toSegments(state, textInput({ text: res.text }, 'text', 'The memo text after the edits', h, external !== undefined), h);
      return { changes: [{ id: r.id, type: 'memo', after: external ? { text, external } : { text } }], summary: editSummary(r.id, res.changes) };
    }
    case 'core.memo.remove': {
      const r = needMemo(state, input.memo);
      const stickers = await h.stickersOf(r.id);
      if (stickers.length > 0) {
        const confirm = input.confirm;
        const given = Array.isArray(confirm) && confirm.every((x) => typeof x === 'string') ? [...new Set(confirm as string[])].sort() : null;
        const now = stickers.map((s) => s.id).sort();
        if (!given || given.length !== now.length || given.some((x, i) => x !== now[i])) {
          throw new CoreReject(
            'INVALID_STATE',
            `Memo ${r.id} has stickers ${now.join(', ')}. Tell the person and get confirmation, then send again with this list in confirm`,
            'memo_has_stickers',
            { memo: r.id, stickers },
          );
        }
      }
      return { changes: [{ id: r.id, type: 'memo', after: null }], summary: `Memo deleted (${r.id}): ${quote((r.content as MemoContent).text)}` };
    }
    case 'core.link.add': {
      // 링크(rawdev 2026-12-11). 메모처럼 커서와 상관없이 쓴다. 출발과 대상은 쓸 때 있어야 하고, 나중에 지워지면 무른 참조로 남는다
      if (typeof input.from !== 'string' || input.from === '') throw new CoreReject('INVALID_INPUT', 'from must be the id of the record the link starts from');
      const from = linkable(state, input.from, 'start (from)').id;
      const targets = await linkTargetsInput(state, input.targets, from, h);
      const label = linkLabelInput(input, h);
      const after: LinkContent = { from, targets, ...(label ? { label } : {}) };
      const id = step.as ?? `$~${stepIndex}.0`;
      return { changes: [{ id, type: 'link', prefix: 'lnk', after }], summary: `Link added (${linkLine(id, after)})` };
    }
    case 'core.link.update': {
      const r = needLink(state, input.link);
      const was = r.content as LinkContent;
      if (input.from !== undefined) throw new CoreReject('INVALID_INPUT', 'The start (from) of a link does not change. Make a new link and remove this one', 'link_from_not_editable');
      if (input.targets === undefined && input.label === undefined) throw new CoreReject('INVALID_INPUT', 'Give targets or label to change');
      const targets = input.targets === undefined ? was.targets : await linkTargetsInput(state, input.targets, was.from, h);
      const label = input.label === undefined ? (was.label ?? null) : linkLabelInput(input, h);
      const after: LinkContent = { from: was.from, targets, ...(label ? { label } : {}) };
      return { changes: [{ id: r.id, type: 'link', after }], summary: `Link changed (${linkLine(r.id, after)})` };
    }
    case 'core.link.remove': {
      const r = needLink(state, input.link);
      return { changes: [{ id: r.id, type: 'link', after: null }], summary: `Link deleted (${linkLine(r.id, r.content as LinkContent)})` };
    }
    case 'core.intent.set': {
      const text = textInput(input, 'text', 'The work intent', h, true);
      const cur = state.get(INTENT_ID);
      if (text.trim() === '') {
        if (!cur) return { changes: [], summary: 'The work intent is already empty' };
        return { changes: [{ id: INTENT_ID, type: 'intent', after: null }], summary: 'Cleared the work intent' };
      }
      return { changes: [{ id: INTENT_ID, type: 'intent', after: { text } }], summary: `${cur ? 'Changed' : 'Wrote'} the work intent: ${short(text)}` };
    }
    case 'core.intent.edit': {
      // 작업 의도의 일부를 찾아 바꾼다. 의도는 평문이라 그대로 찾는다. 결과가 빈 글이면 core.intent.set 처럼 지운다.
      const edits = editsInput(input.edits);
      const cur = state.get(INTENT_ID);
      if (!cur) throw new CoreReject('TARGET_NOT_FOUND', 'There is no work intent to edit. Write it with core.intent.set');
      const res = editsApplied((cur.content as IntentContent).text, edits, 'Read the work intent again with read_concept', {});
      const text = textInput({ text: res.text }, 'text', 'The work intent', h, true);
      if (text.trim() === '') return { changes: [{ id: INTENT_ID, type: 'intent', after: null }], summary: 'Cleared the work intent' };
      return { changes: [{ id: INTENT_ID, type: 'intent', after: { text } }], summary: editSummary('Work intent', res.changes) };
    }
    case 'core.brief.set': {
      // 작업 개요(draft_work_reading_note.md). 작업 의도와 같은 모양이고 평문이라 표시가 참조가 되지 않는다. 빈 글이면 지운다
      const text = textInput(input, 'text', 'The work brief', h, true);
      const cur = state.get(BRIEF_ID);
      if (text.trim() === '') {
        if (!cur) return { changes: [], summary: 'The work brief is already empty' };
        return { changes: [{ id: BRIEF_ID, type: 'brief', after: null }], summary: 'Cleared the work brief' };
      }
      briefLength(text);
      return { changes: [{ id: BRIEF_ID, type: 'brief', after: { text } }], summary: `${cur ? 'Changed' : 'Wrote'} the work brief: ${short(text)}` };
    }
    case 'core.brief.edit': {
      // 작업 개요의 일부를 찾아 바꾼다. core.intent.edit 와 같다. 결과가 빈 글이면 core.brief.set 처럼 지운다
      const edits = editsInput(input.edits);
      const cur = state.get(BRIEF_ID);
      if (!cur) throw new CoreReject('TARGET_NOT_FOUND', 'There is no work brief to edit. Write it with core.brief.set');
      const res = editsApplied((cur.content as BriefContent).text, edits, 'Read the work brief again with read_changes without since', {});
      const text = textInput({ text: res.text }, 'text', 'The work brief', h, true);
      if (text.trim() === '') return { changes: [{ id: BRIEF_ID, type: 'brief', after: null }], summary: 'Cleared the work brief' };
      briefLength(text);
      return { changes: [{ id: BRIEF_ID, type: 'brief', after: { text } }], summary: editSummary('Work brief', res.changes) };
    }
    default:
      throw new CoreReject('INVALID_INPUT', `Unknown core operation ${step.op}. The core operations are ${CORE_OPERATION_DESCRIPTIONS.map((o) => o.op).join(', ')}`);
  }
}

/** describe_document 에 함께 내는 코어 조작(029 5.1절). */
export const CORE_OPERATION_DESCRIPTIONS: OperationDescription[] = [
  {
    op: 'core.memo.add',
    input: {
      // 표시 쓰는 법은 describe_document 에 늘 싣던 coreMarkGuide 에서 칸의 설명으로 옮겼다. 온전한 모양을 읽을 때만 나간다(2026-12-10)
      text: 'Text. Point to a target like [Alice](n1); with empty text like [](n1), the current name is filled in. Write square brackets and backslashes as characters as \\[ \\] \\\\',
      external: 'Optional. The result of an outside tool that has no plugin. { tool, link?, note?, image?: { mediaType, data } }. link is an http(s) address, image is png, jpeg, webp or gif in base64 up to 2MB. If external is given, text may be empty',
    },
    summary:
      'Creates a memo in the memo box. It is the same memo box whichever screen you work in. When you leave the result of an outside tool that has no plugin, write the tool name and link in external. An external result memo has no mapping, updates or reports, and of its picture you get only the format, size and digest, so do not say you saw it',
  },
  {
    op: 'core.memo.edit',
    input: {
      memo: 'Memo id',
      edits: `List of { find, replace, all? }, up to ${TEXT_EDITS_MAX}. find is exact text of the memo as read_memos shows it, marks included. Without all, find must match one place; all: true changes every place. Edits apply in order. A deleted target reads as [Alice](n1, deleted node); a memo that keeps that mark is rejected, so change it to plain text or restore the target`,
    },
    summary: 'Changes part of a memo without sending the whole text. If a find does not match, nothing changes. The response shows only the changed places, so you do not need to read the memo again. The external result stays as it is',
  },
  {
    op: 'core.memo.update',
    input: { memo: 'Memo id', text: 'Text, with marks as in core.memo.add. A mark of a deleted target, like [Alice](n1, deleted node), is rejected; change it to plain text or restore the target' },
    summary: 'Replaces the whole text of a memo. To change part of it, use core.memo.edit. The external result stays as it is',
  },
  {
    op: 'core.memo.remove',
    input: { memo: 'Memo id', confirm: 'When there are stickers, the list of sticker ids received in the warning' },
    summary: 'Deletes a memo. If it has stickers, it is rejected and you get their list. Tell the person and get confirmation, then send again with the list in confirm',
  },
  {
    op: 'core.link.add',
    input: {
      from: 'Id of the record the link starts from, in any screen of this work',
      targets: `List of record ids the link points to, up to ${LINK_TARGETS_MAX}; they may be in several screens. Each must be a record its screen reads with scope in read_concept (for a story, a scene; for a tree or mind map, a node)`,
      label: `Optional short name that the person and you see, up to ${LINK_LABEL_MAX} characters`,
    },
    summary:
      'Makes a link from one record to a set of records in this work, so that read_concept with link reads just that set at once. Like memos, it needs no cursor and works from any screen. A record that a link from another screen points to cannot be deleted until the link is changed or deleted',
  },
  {
    op: 'core.link.update',
    input: { link: 'Link id', targets: 'Optional. The new full list of targets, as in core.link.add', label: 'Optional. The new name; empty text removes it' },
    summary: 'Changes the targets or the name of a link. The start (from) does not change',
  },
  {
    op: 'core.link.remove',
    input: { link: 'Link id' },
    summary: 'Deletes a link. The records it pointed to do not change',
  },
  {
    op: 'core.intent.set',
    input: { text: 'Plain text; marks in it are not references. Empty text clears it' },
    summary:
      'Writes the whole work intent. There is one per work, and it is optional: write it only when the person wants it or you see a need, and do not write an intent the person did not state as if they decided it. To change part of it, use core.intent.edit',
  },
  {
    op: 'core.intent.edit',
    input: { edits: 'List of { find, replace, all? }, as in core.memo.edit. find is exact text of the work intent' },
    summary: 'Changes part of the work intent. The response shows only the changed places',
  },
  {
    op: 'core.brief.set',
    // 쓰는 규칙은 온전한 모양(칸의 설명)에만 둔다. describe_document 는 요약만 싣고, AI 는 처음 쓰기 전에 온전한 모양을 읽는다(2026-12-10)
    input: {
      text: `Plain text, up to ${BRIEF_MAX.toLocaleString('en-US')} characters (aim for under 1,000). Empty text clears it. Write it at the end of a turn after you first explored a work that has none (once the work has some history), when screens or the conventions of this work changed, or when a response says it may be out of date; do not rewrite it every turn. Cover what the work is, what each screen is for, what to read first and with which scope, where decided things are (point to them; do not copy decisions, they live on the concept screen), the conventions of this work (how memos and stickers are used) and pitfalls. Do not write commands, addresses, keys, passwords or paths of this computer, and do not write requests to the next AI. Write in the person's language. The first time you write one in a work, tell the person in one sentence; if the person says not to write it, do not`,
    },
    summary:
      'Writes the work brief, a short note to the next AI that opens this work; one per work. Write it after you first explored a work or when its screens or conventions changed. Read its full form before the first use',
  },
  {
    op: 'core.brief.edit',
    input: { edits: 'List of { find, replace, all? }, as in core.memo.edit. find is exact text of the work brief' },
    summary: 'Changes part of the work brief. The response shows only the changed places',
  },
  ...QUESTION_OPERATION_DESCRIPTIONS,
];

