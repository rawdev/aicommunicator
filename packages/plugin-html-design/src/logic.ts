// HTML 디자인의 논리(docs/ko/plugins/html-design.md 10절). QuickJS 안에서 돌아가는 순수 함수들이다.
// 0.3.0 부터 AI 가 HTML, CSS, 스크립트를 직접 쓰고 플러그인은 보여 주고 고른 것을 공유한다(rawdev 2026-11-25).
// 작업본(page)은 제목, 언어, CSS, 스타일 덧칠, 덩어리 차례를 갖고, 덩어리(block)마다 본문 HTML 조각을 둔다.
// 요소마다 플러그인이 붙인 번호(data-aic-key)로 가리킨다.
//
// 0.1.x, 0.2.x 작업(샘플 원본 + element, section record)은 그대로 열리고, 처음 고칠 때 같은 요청 안에서 이 모양으로 옮긴다.
//
// 코어 계약(SDK 의 PluginLogic) 밖에 두 함수를 더 둔다(html-design.md 8절).
// - describeSelection(state, { selection, redrawn, current }): 화면이 만든 선택 내용을 AI 가 읽을 글로 옮긴다.
// - renderOutput(state, { format, revision }): 지금 작업본을 단일 HTML 파일로 직렬화한다. AI 를 거치지 않는다.
import {
  applyTextEdits,
  readTextEdits,
  textEditFailText,
  TEXT_EDITS_MAX,
  type CallContext,
  type Description,
  type ExchangeData,
  type ImportContext,
  type ImportDeclaration,
  type ImportInstructions,
  type ImportOk,
  type PlanResult,
  type PluginLogic,
  type ProjectResult,
  type StateSnapshot,
  type TextEdit,
  type TextEditChange,
  type Violation,
} from '@aic/plugin-sdk';
import type { Change, ContentRef, PendingChange, RecordValue, Scope } from '@aic/protocol';
import {
  composePage,
  composeSample,
  condKey,
  documentHtml,
  leafText,
  MEDIA,
  overrideCss,
  stateSelector,
  STATES,
  type ElementContent,
  type Layout,
  type Media,
  type PageContent,
  type SectionContent,
  type State,
} from './compose.ts';
import { assignKeys, escapeText, fromDocument, KEY, nodes, splitBlocks, textOf, type Node } from './keys.ts';
import {
  assetNames,
  earlierAsset,
  FILE_ID,
  FILE_NAME,
  fileLine,
  fileText,
  fillingImage,
  IMAGE_TYPES,
  imageNode,
  imageTag,
  isEmptyHolder,
  isEmptyHtml,
  MAX_IMPORT_FILES,
  nameFrom,
  outputAssets,
  removeImages,
  resizeImages,
  restParts,
  unitParts,
  type ContentPart,
} from './files.ts';
import { SAMPLES, sampleById } from './samples.ts';
import { composeBody, composeCss, screenMarks } from './screens.ts';

export const PACKAGE_ID = 'aic.html-design';
export const VERSION = '0.10.0';
export const SELECTION_FORMAT = 'aic.html-design/selection-1';
const MAX_HTML = 400_000;
const MAX_CSS = 200_000;

class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY',
    message: string,
  ) {
    super(message);
  }
}

type S = StateSnapshot;
type Styles = Record<string, Record<string, Record<string, string>>>;

/** 0.3.0 의 작업본. */
export interface PageV3 {
  v: 3;
  title: string;
  lang: string;
  /** 이 폭(CSS px) 이하를 모바일로 본다. style.set 의 media 가 쓴다. */
  mobileMax: number;
  css: string;
  /** style.set 의 덧칠. 요소 번호, 조건(`mobile/none` 꼴), 속성마다 값. */
  styles: Styles;
  /** 덩어리(block record id)의 차례. */
  order: string[];
  /** 샘플을 복사해 시작했으면 그 샘플. */
  sample: { id: string; version: string; title: string } | null;
  reason: string;
}

/** 본문의 덩어리 하나. files 는 HTML 의 `asset:이름` 이 가리키는 파일 id 다(코어 파일 계약, 값 하나로 둔다). */
export interface BlockContent {
  page: string;
  html: string;
  files: Record<string, string>;
}

const all = (s: S, type: string) => Object.values(s.records).filter((r) => r.type === type);
const idNumber = (id: string) => Number(id.replace(/\D/g, ''));
const byIdNumber = (a: RecordValue, b: RecordValue) => idNumber(a.id) - idNumber(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const pageOf = (s: S): RecordValue | undefined => all(s, 'page').sort(byIdNumber)[0];
const isV3 = (r: RecordValue | undefined) => (r?.content as { v?: number } | undefined)?.v === 3;
const pv = (r: RecordValue) => r.content as PageV3;
const bc = (r: RecordValue) => r.content as BlockContent;
const MEDIA_WORD: Record<Media, string> = { all: 'All widths', mobile: 'Mobile', desktop: 'Desktop' };
const STATE_WORD: Record<State, string> = { none: '', hover: ' (on hover)', focus: ' (keyboard focus)', active: ' (while pressed)', open: ' (when open)' };

// --- 보기: 0.3.0 이든 옛 모양이든 같은 모양으로 읽는다 ---

interface Block {
  id: string;
  html: string;
  files: Record<string, string>;
}
interface View {
  page: RecordValue;
  p: PageV3;
  blocks: Block[];
  /** 옛 모양(샘플 원본 + element record)이면 참. 덩어리는 작업본 id 하나로 보인다. */
  legacy: boolean;
}

function legacyBody(s: S, page: RecordValue): { html: string; css: string; title: string } {
  const p = page.content as PageContent;
  const elements = all(s, 'element').filter((r) => (r.content as ElementContent).page === page.id).sort(byIdNumber).map((r) => ({ id: r.id, content: r.content as ElementContent }));
  const sections = all(s, 'section').filter((r) => (r.content as SectionContent).page === page.id).sort(byIdNumber).map((r) => r.content as SectionContent);
  const sample = sampleById(p.sample.id);
  const layout: Layout = { originals: (sample?.sections ?? []).filter((k) => p.html.includes(`data-aic-key="${k}"`)), sections };
  const body = composePage(p, elements, layout);
  const title = elements.find((e) => e.content.key === 'title');
  return { ...body, title: title ? title.content.text ?? title.content.original ?? p.sample.title : p.sample.title };
}

function viewOf(s: S): View | null {
  const page = pageOf(s);
  if (!page) return null;
  if (isV3(page)) {
    const p = pv(page);
    const blocks = p.order.map((id) => s.records[id]).filter((r): r is RecordValue => r?.type === 'block').map((r) => ({ id: r.id, html: bc(r).html, files: bc(r).files ?? {} }));
    return { page, p, blocks, legacy: false };
  }
  const old = page.content as PageContent;
  const body = legacyBody(s, page);
  const p: PageV3 = { v: 3, title: body.title, lang: 'ko', mobileMax: old.mobileMax, css: body.css, styles: {}, order: [page.id], sample: { id: old.sample.id, version: old.sample.version, title: old.sample.title }, reason: old.reason };
  return { page, p, blocks: [{ id: page.id, html: body.html, files: {} }], legacy: true };
}

export interface ElementView {
  /** 요소 번호. 화면과 선택이 id 로 쓴다. */
  id: string;
  key: string;
  tag: string;
  label: string;
  parent: string | null;
  block: string;
  /** 안에 요소가 없을 때의 글. 아니면 null. */
  original: string | null;
  text: null;
  /** style.set 의 덧칠. 조건마다 속성과 값 */
  styles: Record<string, Record<string, string>>;
  /** 짧게 줄인 글(80자) */
  summary: string;
}

const short = (t: string, n = 80) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

function elementViews(v: View): ElementView[] {
  const out: ElementView[] = [];
  for (const b of v.blocks) {
    for (const n of nodes(b.html)) {
      const words = textOf(b.html.slice(n.inner[0], n.inner[1]));
      out.push({
        id: n.key,
        key: n.key,
        tag: n.tag,
        label: `${n.tag}${words ? ` "${short(words, 40)}"` : ''}`,
        parent: n.parent,
        block: b.id,
        original: n.leaf ? words : null,
        text: null,
        styles: v.p.styles[n.key] ?? {},
        summary: short(words),
      });
    }
  }
  return out;
}

function findNode(v: View, key: unknown, what: string): { block: Block; node: Node } {
  if (typeof key !== 'string' || key === '') throw new Reject('INVALID_INPUT', `${what}: give the element number (data-aic-key)`);
  for (const b of v.blocks) {
    const n = nodes(b.html).find((x) => x.key === key);
    if (n) return { block: b, node: n };
  }
  throw new Reject('TARGET_NOT_FOUND', `${what}: there is no element ${key}`);
}

/** 덩어리를 id 로 찾는다. 요소 번호를 주면 그 요소가 든 덩어리다. */
function findBlock(v: View, ref: unknown, what: string): Block {
  if (typeof ref !== 'string' || ref === '') throw new Reject('INVALID_INPUT', `${what}: give a block id or an element number in it`);
  const b = v.blocks.find((x) => x.id === ref);
  if (b) return b;
  return findNode(v, ref, what).block;
}

const allKeys = (blocks: Block[]) => new Set(blocks.flatMap((b) => nodes(b.html).map((n) => n.key)));
function nextNumber(keys: Iterable<string>, html = ''): number {
  let n = 0;
  for (const k of keys) { const m = /^e(\d+)$/.exec(k); if (m) n = Math.max(n, Number(m[1])); }
  for (const m of html.matchAll(/data-aic-key\s*=\s*["']?e(\d+)/g)) n = Math.max(n, Number(m[1]));
  return n + 1;
}

// --- 작업의 파일(0.4.0, 코어 파일 계약) ---

/** 작업본 전체의 파일 표. 이름마다 파일 id 와 그 이름을 지닌 덩어리. */
function fileTable(v: View): Map<string, { file: string; block: string }> {
  const out = new Map<string, { file: string; block: string }>();
  for (const b of v.blocks) for (const [k, file] of Object.entries(b.files)) if (!out.has(k)) out.set(k, { file, block: b.id });
  return out;
}

// --- 옛 모양을 옮긴다 ---

interface Working {
  v: View;
  changes: Change[];
}

/** 작업본이 옛 모양이면 0.3.0 으로 옮기는 변경과, 옮긴 뒤의 보기를 낸다. */
function working(s: S, id: (k: number) => string): Working | null {
  const v = viewOf(s);
  if (!v) return null;
  if (!v.legacy) return { v, changes: [] };
  const html = assignKeys(v.blocks[0].html, new Set(), 1).html;
  const pieces = splitBlocks(html);
  const changes: Change[] = [];
  for (const r of [...all(s, 'element'), ...all(s, 'section')]) changes.push({ id: r.id, type: r.type, after: null });
  const ids = pieces.map((_, i) => id(1000 + i));
  pieces.forEach((h, i) => changes.push({ id: ids[i], type: 'block', prefix: 'pb', after: { page: v.page.id, html: h, files: {} } satisfies BlockContent }));
  const p: PageV3 = { ...v.p, order: ids };
  changes.push({ id: v.page.id, type: 'page', after: p });
  return { v: { page: v.page, p, blocks: pieces.map((h, i) => ({ id: ids[i], html: h, files: {} })), legacy: false }, changes };
}

/** 같은 record 의 변경은 뒤의 것으로 합친다. 새로 만드는 record 의 prefix 는 지킨다. 만들고 바로 지운 record 는 뺀다. */
function merge(a: Change[], b: Change[]): Change[] {
  const out = [...a];
  for (const c of b) {
    const at = out.findIndex((x) => x.id === c.id);
    if (at < 0) out.push(c);
    else out[at] = { ...out[at], ...c, ...(out[at].prefix && !c.prefix ? { prefix: out[at].prefix } : {}) };
  }
  return out.filter((c) => !(c.after === null && c.prefix));
}

// --- 입력 검사 ---

function textInput(v: unknown, what: string, ctx: CallContext, max = 2000): string {
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', `${what} must be text`);
  const t = v.replace(/\r\n?/g, '\n');
  if (t.length > max) throw new Reject('INVALID_INPUT', `${what} is longer than ${max} characters`);
  // 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다(트리와 같다)
  if (ctx.tempNames.includes(t.trim())) throw new Reject('INVALID_INPUT', `"${t.trim()}" is the same as a temporary name in this request, so it cannot be used as text`);
  return t;
}

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string, fallback: T): T {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new Reject('INVALID_INPUT', `${what} must be one of ${list.join(', ')}`);
  return v as T;
}

function filesInput(v: unknown): Record<string, string> | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw new Reject('INVALID_INPUT', 'files is { name: file id }. The HTML points to a file with asset:name');
  const out: Record<string, string> = {};
  for (const [k, f] of Object.entries(v as Record<string, unknown>)) {
    if (!KEY.test(k)) throw new Reject('INVALID_INPUT', `files: the name ${k} may use only lowercase letters, digits and -`);
    if (typeof f !== 'string' || !/^file-\d+$/.test(f)) throw new Reject('INVALID_INPUT', `files: ${k} must be a file id such as file-3`);
    out[k] = f;
  }
  return out;
}

/** 쓰는 HTML 의 크기만 본다. 무엇을 쓰는지는 막지 않는다(rawdev 2026-11-25). */
function htmlInput(v: unknown, what: string, ctx: CallContext, allowEmpty = false): string {
  const h = textInput(v, what, ctx, MAX_HTML);
  if (!allowEmpty && h.trim() === '') throw new Reject('INVALID_INPUT', `${what} is empty`);
  return h;
}

// --- 찾아 바꾸기(css.edit, block.edit, rawdev 2026-12-09) ---
// 코어의 core.memo.edit 와 같은 SDK 함수를 쓴다. 고칠 곳은 차례대로 적용하고, all 이 없으면 find 는 한 곳에만 맞아야 한다.
// 하나라도 실패하면 아무것도 바꾸지 않는다. 요약에는 바뀐 곳과 그 둘레만 적고 글 전체는 넣지 않는다.

/** 요약에 적는 바뀐 곳의 수. 나머지는 수만 적는다(core.memo.edit 와 같다). */
const EDIT_SNIPPETS_SHOWN = 10;

function editsInput(v: unknown): TextEdit[] {
  const read = readTextEdits(v);
  if (!read.ok) throw new Reject('INVALID_INPUT', read.message);
  return read.edits;
}

/** 찾아 바꾼 글과 바뀐 곳. 실패하면 몇 번째가 왜 실패했고 몇 곳에 맞았는지 알리고 거절한다. reread 는 그 글을 다시 읽는 방법이다. */
function editsApplied(text: string, edits: TextEdit[], reread: string): { text: string; changes: TextEditChange[] } {
  const res = applyTextEdits(text, edits);
  if (!res.ok) throw new Reject('INVALID_INPUT', textEditFailText(res, reread));
  return res;
}

/** "Block pb2: 2 edits: "...바뀐 곳..."; "...바뀐 곳..." (3 places)". */
function editSummary(what: string, changes: TextEditChange[]): string {
  const shown = changes.slice(0, EDIT_SNIPPETS_SHOWN).map((c) => `"${c.snippet}"${c.count > 1 ? ` (${c.count} places)` : ''}`);
  const more = changes.length > shown.length ? `; ${changes.length - shown.length} more not shown` : '';
  return `${what}: ${changes.length} ${changes.length === 1 ? 'edit' : 'edits'}: ${shown.join('; ')}${more}`;
}

/** 고친 뒤 새로 붙은 요소 번호. AI 가 쓴 글에는 없던 번호라 요약에 적어, 다시 읽지 않고도 그 요소를 가리키게 한다. */
function newKeysNote(before: string, after: string): string {
  const had = new Set(nodes(before).map((n) => n.key));
  const fresh = nodes(after).filter((n) => !had.has(n.key)).map((n) => `${n.key} ${n.tag}`);
  if (!fresh.length) return '';
  const shown = fresh.slice(0, EDIT_SNIPPETS_SHOWN);
  return `. New elements got numbers (data-aic-key): ${shown.join(', ')}${fresh.length > shown.length ? ` and ${fresh.length - shown.length} more` : ''}`;
}

// --- 조작 ---

type Out = { changes: Change[]; summary: string };
type Handler = (s: S, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) => Out;

function placeAfter(v: View, order: string[], blockId: string, input: Record<string, unknown>): string[] {
  const rest = order.filter((x) => x !== blockId);
  if (!('after' in input) || input.after === undefined) return [...rest, blockId];
  if (input.after === null) return [blockId, ...rest];
  const after = findBlock(v, input.after, 'after');
  if (after.id === blockId) throw new Reject('INVALID_INPUT', 'A block cannot be placed after itself');
  const at = rest.indexOf(after.id);
  return [...rest.slice(0, at + 1), blockId, ...rest.slice(at + 1)];
}

const blockLabel = (b: Block) => {
  const first = nodes(b.html)[0];
  const words = textOf(b.html);
  return `${first ? `${first.tag} [${first.key}]` : 'text'}${words ? ` "${short(words, 30)}"` : ''}`;
};

/**
 * 덩어리 하나를 새 HTML 로 바꾼다. block.write 와 block.edit 가 같이 쓴다. 있던 번호는 지키고, 번호가 없거나 다른 덩어리의 번호와 겹치는
 * 요소에는 새 번호를 붙인다.
 */
function rewriteBlock(w: Working, b: Block, html: string, files: Record<string, string>): { change: Change; html: string; keys: string[] } {
  const taken = allKeys(w.v.blocks.filter((x) => x.id !== b.id));
  const keyed = assignKeys(html, taken, nextNumber(allKeys(w.v.blocks), html));
  return { change: { id: b.id, type: 'block', after: { page: w.v.page.id, html: keyed.html, files } satisfies BlockContent }, html: keyed.html, keys: keyed.keys };
}

const OPERATIONS: Record<string, Handler> = {
  'page.write': (s, input, id, ctx) => {
    const w = working(s, id);
    const sample = typeof input.sample === 'string' ? sampleById(input.sample) : undefined;
    if (input.sample !== undefined && input.sample !== null && !sample) throw new Reject('TARGET_NOT_FOUND', `There is no built-in sample ${String(input.sample)}. Samples: ${SAMPLES.map((x) => x.id).join(', ')}`);
    const has = (k: string) => input[k] !== undefined && input[k] !== null;
    if (!sample && !has('html') && !has('css') && !has('title') && !has('lang') && !has('reason')) throw new Reject('INVALID_INPUT', 'Give at least one of sample, html, css, title, lang and reason');
    let body: string | null = null;
    let css: string | null = has('css') ? textInput(input.css, 'css', ctx, MAX_CSS) : null;
    let title: string | null = has('title') ? textInput(input.title, 'title', ctx, 300).trim() : null;
    let lang: string | null = null;
    if (has('lang')) {
      if (typeof input.lang !== 'string' || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(input.lang)) throw new Reject('INVALID_INPUT', 'lang is a language tag such as ko or en');
      lang = input.lang;
    }
    if (sample) {
      body = composeSample(sample).html;
      css ??= sample.css;
      title ??= leafText(sample.html, 'title') ?? sample.title;
      lang ??= 'ko';
    }
    if (has('html')) {
      const doc = fromDocument(htmlInput(input.html, 'html', ctx, true));
      body = doc.body;
      if (doc.css !== null && css === null) css = doc.css;
      if (doc.title !== null && title === null) title = doc.title;
      if (doc.lang !== null && lang === null) lang = doc.lang;
    }
    const reason = has('reason') ? textInput(input.reason, 'reason', ctx, 1000).trim() : null;
    const changes: Change[] = [];
    const pageId = w ? w.v.page.id : id(0);
    const before: PageV3 = w ? w.v.p : { v: 3, title: '', lang: 'en', mobileMax: 600, css: '', styles: {}, order: [], sample: null, reason: '' };
    let order = before.order;
    let made = 0;
    if (body !== null) {
      const keyed = assignKeys(body, new Set(), nextNumber([], body));
      const pieces = splitBlocks(keyed.html);
      for (const b of w ? w.v.blocks : []) changes.push({ id: b.id, type: 'block', after: null });
      order = pieces.map((_, i) => id(i + 1));
      pieces.forEach((h, i) => changes.push({ id: order[i], type: 'block', prefix: 'pb', after: { page: pageId, html: h, files: {} } satisfies BlockContent }));
      made = pieces.length;
    }
    const p: PageV3 = {
      ...before,
      title: title ?? before.title,
      lang: lang ?? before.lang,
      css: css ?? before.css,
      // 본문을 통째로 바꾸면 남은 번호가 없을 수 있으니 덧칠도 비운다
      styles: body !== null ? {} : before.styles,
      order,
      sample: sample ? { id: sample.id, version: sample.version, title: sample.title } : body !== null ? null : before.sample,
      reason: reason ?? before.reason,
    };
    changes.push(w ? { id: pageId, type: 'page', after: p } : { id: pageId, type: 'page', prefix: 'pg', after: p });
    const what = [
      sample ? `copied sample ${sample.id} (${sample.title}) in ${made} blocks` : null,
      body !== null && !sample ? `wrote the body in ${made} block${made === 1 ? '' : 's'}` : null,
      has('css') ? `CSS ${css!.length} characters` : null,
      has('title') ? `title "${title}"` : null,
      has('lang') ? `lang ${lang}` : null,
      reason !== null ? `reason: ${reason}` : null,
    ].filter(Boolean).join(', ');
    return { changes: merge(w?.changes ?? [], changes), summary: `${w ? 'Working copy' : 'Working copy started'} (${pageId}): ${what}` };
  },
  // 0.2.x 까지의 이름. 샘플을 복사해 시작하는 것은 page.write sample 과 같다(옛 AI 안내와 코어 시험이 쓴다)
  'page.start': (s, input, id, ctx) => {
    if (viewOf(s)) throw new Reject('INVALID_STATE', 'There is only one working copy. Use page.write to change it');
    if (typeof input.sample !== 'string') throw new Reject('INVALID_INPUT', `Give a built-in sample id in sample: ${SAMPLES.map((x) => x.id).join(', ')}`);
    return OPERATIONS['page.write'](s, { sample: input.sample, ...(input.reason !== undefined ? { reason: input.reason } : {}) }, id, ctx);
  },
  // 작업본 CSS 의 일부를 찾아 바꾼다. 찾기는 read_concept 에 작업본 id 를 주어 읽은 CSS 그대로에서 하고, 결과는 page.write css 와 같은
  // 길(textInput, MAX_CSS)로 다시 읽는다. style.set 의 덧칠은 그대로 둔다
  'css.edit': (s, input, id, ctx) => {
    const w = working(s, id);
    if (!w) throw new Reject('INVALID_STATE', 'There is no working copy. Start one with page.write first');
    const pageId = w.v.page.id;
    if (input.page !== undefined && input.page !== null && input.page !== pageId) throw new Reject('TARGET_NOT_FOUND', `${String(input.page)} is not the working copy. The working copy is ${pageId}`);
    const res = editsApplied(w.v.p.css, editsInput(input.edits), `Read the CSS again with read_concept (scope: "${pageId}")`);
    const css = textInput(res.text, 'The CSS after the edits', ctx, MAX_CSS);
    return {
      changes: merge(w.changes, [{ id: pageId, type: 'page', after: { ...w.v.p, css } satisfies PageV3 }]),
      summary: `${editSummary(`CSS of ${pageId}`, res.changes)}. CSS ${css.length} characters`,
    };
  },
  'block.write': (s, input, id, ctx) => {
    const w = working(s, id);
    if (!w) throw new Reject('INVALID_STATE', 'There is no working copy. Start one with page.write first');
    const html = htmlInput(input.html, 'html', ctx);
    const files = filesInput(input.files);
    const changes: Change[] = [];
    if (input.block !== undefined && input.block !== null) {
      const b = findBlock(w.v, input.block, 'block');
      const out = rewriteBlock(w, b, html, files ?? b.files);
      return { changes: merge(w.changes, [out.change]), summary: `Block ${b.id} rewritten: ${out.keys.length} elements` };
    }
    const keyed = assignKeys(html, allKeys(w.v.blocks), nextNumber(allKeys(w.v.blocks), html));
    const bid = id(0);
    const order = placeAfter(w.v, w.v.p.order, bid, input);
    changes.push({ id: bid, type: 'block', prefix: 'pb', after: { page: w.v.page.id, html: keyed.html, files: files ?? {} } satisfies BlockContent });
    changes.push({ id: w.v.page.id, type: 'page', after: { ...w.v.p, order } satisfies PageV3 });
    return { changes: merge(w.changes, changes), summary: `Block added (${bid}): block ${order.indexOf(bid) + 1} of ${order.length}, ${keyed.keys.length} elements` };
  },
  // 덩어리 하나의 일부를 찾아 바꾼다. 찾기는 read_concept 에 덩어리 id 를 주어 읽은 HTML 그대로(data-aic-key 포함)에서 하고, 결과는
  // block.write 와 같은 길(htmlInput, rewriteBlock)로 다시 읽는다. 그래서 번호를 지키는 것도 block.write 와 같고, 파일 표는 그대로 둔다
  'block.edit': (s, input, id, ctx) => {
    const w = working(s, id);
    if (!w) throw new Reject('INVALID_STATE', 'There is no working copy. Start one with page.write first');
    const b = findBlock(w.v, input.block, 'block');
    const res = editsApplied(b.html, editsInput(input.edits), `Read the block again with read_concept (scope: "${b.id}")`);
    if (res.text.trim() === '') throw new Reject('INVALID_INPUT', `The edits leave block ${b.id} empty. To remove the block, use block.remove. Nothing was changed`);
    const out = rewriteBlock(w, b, htmlInput(res.text, 'The block HTML after the edits', ctx), b.files);
    return { changes: merge(w.changes, [out.change]), summary: `${editSummary(`Block ${b.id}`, res.changes)}${newKeysNote(b.html, out.html)}` };
  },
  'block.remove': (s, input, id) => {
    const w = working(s, id);
    if (!w) throw new Reject('INVALID_STATE', 'There is no working copy');
    const b = findBlock(w.v, input.block, 'block');
    const order = w.v.p.order.filter((x) => x !== b.id);
    const gone = new Set(nodes(b.html).map((n) => n.key));
    const styles = Object.fromEntries(Object.entries(w.v.p.styles).filter(([k]) => !gone.has(k)));
    const changes: Change[] = [{ id: b.id, type: 'block', after: null }, { id: w.v.page.id, type: 'page', after: { ...w.v.p, order, styles } satisfies PageV3 }];
    return { changes: merge(w.changes, changes), summary: `Block removed (${b.id}, ${blockLabel(b)}). ${order.length} blocks left` };
  },
  'block.move': (s, input, id) => {
    const w = working(s, id);
    if (!w) throw new Reject('INVALID_STATE', 'There is no working copy');
    const b = findBlock(w.v, input.block, 'block');
    if (!('after' in input)) throw new Reject('INVALID_INPUT', 'Give the block that comes before it in after (a block id or an element number). Use null for the top');
    const order = placeAfter(w.v, w.v.p.order, b.id, input);
    const from = w.v.p.order.indexOf(b.id) + 1;
    const to = order.indexOf(b.id) + 1;
    return {
      changes: merge(w.changes, [{ id: w.v.page.id, type: 'page', after: { ...w.v.p, order } satisfies PageV3 }]),
      summary: from === to ? `Block ${b.id}: the order is unchanged (block ${to})` : `Moved block ${b.id} (${blockLabel(b)}) from block ${from} to block ${to}`,
    };
  },
  'element.write': (s, input, id, ctx) => {
    const w = working(s, id);
    if (!w) throw new Reject('INVALID_STATE', 'There is no working copy');
    const { block, node } = findNode(w.v, input.element, 'element');
    const html = htmlInput(input.html, 'html', ctx, true);
    // 바꾸는 요소 안의 번호는 다시 써도 된다. 나머지 번호와는 겹치지 않게 한다
    const inside = new Set(nodes(block.html.slice(node.start, node.end)).map((n) => n.key));
    const taken = new Set([...allKeys(w.v.blocks)].filter((k) => !inside.has(k)));
    const keyed = assignKeys(html, taken, nextNumber(allKeys(w.v.blocks), html), node.key);
    const next = block.html.slice(0, node.start) + keyed.html + block.html.slice(node.end);
    const changes: Change[] = [{ id: block.id, type: 'block', after: { page: w.v.page.id, html: next, files: block.files } satisfies BlockContent }];
    return { changes: merge(w.changes, changes), summary: html.trim() === '' ? `Element ${node.key} (${node.tag}) removed` : `Element ${node.key} rewritten: ${keyed.keys.length} elements` };
  },
  'text.set': (s, input, id, ctx) => {
    const w = working(s, id);
    if (!w) throw new Reject('INVALID_STATE', 'There is no working copy');
    const { block, node } = findNode(w.v, input.element, 'element');
    if (!node.leaf) throw new Reject('INVALID_INPUT', `Element ${node.key} (${node.tag}) has other elements inside. Use element.write to change it`);
    const text = textInput(input.text, 'text', ctx);
    const before = textOf(block.html.slice(node.inner[0], node.inner[1]));
    const next = block.html.slice(0, node.inner[0]) + escapeText(text) + block.html.slice(node.inner[1]);
    const changes: Change[] = [{ id: block.id, type: 'block', after: { page: w.v.page.id, html: next, files: block.files } satisfies BlockContent }];
    return { changes: merge(w.changes, changes), summary: before === text.trim() ? `Element ${node.key} text: no change` : `Element ${node.key} (${node.tag}) text "${short(before, 60)}" to "${short(text.trim(), 60)}"` };
  },
  // 사람이 화면에서 고른 파일(pickFile)을 작업본에 둔다. 그림이면 img 를 넣고, 아니면 표에만 두고 쓰는 것은 AI 가 정한다
  'file.add': (s, input, id, ctx) => {
    const w = working(s, id);
    if (!w) throw new Reject('INVALID_STATE', 'There is no working copy. Start one with page.write first');
    if (typeof input.file !== 'string' || !FILE_ID.test(input.file)) throw new Reject('INVALID_INPUT', 'file is a file id such as file-3 (from pickFile)');
    const table = fileTable(w.v);
    const fileName = typeof input.fileName === 'string' ? textInput(input.fileName, 'fileName', ctx, 300).trim() : '';
    let name: string;
    if (input.name !== undefined && input.name !== null) {
      if (typeof input.name !== 'string' || !FILE_NAME.test(input.name)) throw new Reject('INVALID_INPUT', 'name may use only lowercase letters, digits and -, up to 60 characters');
      if (table.has(input.name) && table.get(input.name)!.file !== input.file) throw new Reject('INVALID_INPUT', `The name ${input.name} is already used for ${table.get(input.name)!.file}`);
      name = input.name;
    } else name = nameFrom(fileName || input.file, new Set(table.keys()));
    const insert = oneOf(input.insert, ['image', 'none'] as const, 'insert', 'none');
    const dims = (k: string) => (typeof input[k] === 'number' && Number.isInteger(input[k]) && (input[k] as number) > 0 ? (input[k] as number) : undefined);
    const tag = insert === 'image' ? imageTag(name, typeof input.alt === 'string' ? textInput(input.alt, 'alt', ctx, 300).trim() : fileName, dims('width'), dims('height')) : '';
    const changes: Change[] = [];
    let where: string;
    if (input.element !== undefined && input.element !== null) {
      const { block, node } = findNode(w.v, input.element, 'element');
      // 고른 요소가 비어 있는 틀이면 그 안에 넣어 틀을 채운다(14절). 아니면 그 뒤에 놓는다
      const inside = Boolean(tag) && isEmptyHolder(block.html, node);
      const html = inside
        ? block.html.slice(0, node.inner[0]) + fillingImage(tag) + block.html.slice(node.inner[1])
        : tag ? block.html.slice(0, node.end) + tag + block.html.slice(node.end) : block.html;
      const keyed = assignKeys(html, allKeys(w.v.blocks.filter((x) => x.id !== block.id)), nextNumber(allKeys(w.v.blocks), html));
      changes.push({ id: block.id, type: 'block', after: { page: w.v.page.id, html: keyed.html, files: { ...block.files, [name]: input.file } } satisfies BlockContent });
      where = inside
        ? `inside element ${node.key} (${node.tag}), which was empty, in block ${block.id}. The picture fills that box and keeps its proportions`
        : tag ? `after element ${node.key} in block ${block.id}` : `in block ${block.id}`;
    } else if (input.block !== undefined && input.block !== null) {
      const block = findBlock(w.v, input.block, 'block');
      const html = tag ? `${block.html}\n${tag}` : block.html;
      const keyed = assignKeys(html, allKeys(w.v.blocks.filter((x) => x.id !== block.id)), nextNumber(allKeys(w.v.blocks), html));
      changes.push({ id: block.id, type: 'block', after: { page: w.v.page.id, html: keyed.html, files: { ...block.files, [name]: input.file } } satisfies BlockContent });
      where = tag ? `at the end of block ${block.id}` : `in block ${block.id}`;
    } else if (tag || w.v.blocks.length === 0) {
      // 놓을 곳을 주지 않았으면 맨 아래에 새 덩어리를 만든다
      const html = tag ? `<figure>${tag}</figure>` : '<div></div>';
      const keyed = assignKeys(html, allKeys(w.v.blocks), nextNumber(allKeys(w.v.blocks), html));
      const bid = id(0);
      changes.push({ id: bid, type: 'block', prefix: 'pb', after: { page: w.v.page.id, html: keyed.html, files: { [name]: input.file } } satisfies BlockContent });
      changes.push({ id: w.v.page.id, type: 'page', after: { ...w.v.p, order: [...w.v.p.order, bid] } satisfies PageV3 });
      where = `in a new block ${bid} at the end`;
    } else {
      const last = w.v.blocks[w.v.blocks.length - 1];
      changes.push({ id: last.id, type: 'block', after: { page: w.v.page.id, html: last.html, files: { ...last.files, [name]: input.file } } satisfies BlockContent });
      where = `in block ${last.id}`;
    }
    return { changes: merge(w.changes, changes), summary: `File ${input.file}${fileName ? ` ("${fileName}")` : ''} added as asset:${name} ${where}${tag ? '' : '. Use it in the HTML with asset:' + name}` };
  },
  // 파일을 작업본에서 뺀다. 표에서 지우고 그 파일을 가리키는 img 도 뺀다. 큰 파일의 원본을 지울지는 코어가 사람에게 묻는다
  'file.remove': (s, input, id) => {
    const w = working(s, id);
    if (!w) throw new Reject('INVALID_STATE', 'There is no working copy');
    if (typeof input.name !== 'string' || !fileTable(w.v).has(input.name)) throw new Reject('TARGET_NOT_FOUND', `There is no file named ${String(input.name)}. Files: ${[...fileTable(w.v).keys()].join(', ') || 'none'}`);
    const name = input.name;
    const changes: Change[] = [];
    // 그림만 있던 덩어리는 그림을 빼면 아무것도 보이지 않으므로 덩어리도 뺀다(코어 세션 2026-11-25 실제 시험: 빈 figure 덩어리가 남았다)
    const emptied: Block[] = [];
    for (const b of w.v.blocks) {
      const html = removeImages(b.html, name);
      if (!(name in b.files) && html === b.html) continue;
      if (html !== b.html && isEmptyHtml(html)) { emptied.push(b); changes.push({ id: b.id, type: 'block', after: null }); continue; }
      const files = { ...b.files };
      delete files[name];
      changes.push({ id: b.id, type: 'block', after: { page: w.v.page.id, html, files } satisfies BlockContent });
    }
    if (emptied.length) {
      const drop = new Set(emptied.map((b) => b.id));
      const gone = new Set(emptied.flatMap((b) => nodes(b.html).map((n) => n.key)));
      const order = w.v.p.order.filter((x) => !drop.has(x));
      const styles = Object.fromEntries(Object.entries(w.v.p.styles).filter(([k]) => !gone.has(k)));
      changes.push({ id: w.v.page.id, type: 'page', after: { ...w.v.p, order, styles } satisfies PageV3 });
    }
    const left = w.v.blocks.some((b) => assetNames(removeImages(b.html, name)).includes(name)) || w.v.p.css.includes(`asset:${name}`);
    const also = emptied.length ? `. ${emptied.length === 1 ? `Block ${emptied[0].id} held only this picture and was removed too` : `Blocks ${emptied.map((b) => b.id).join(', ')} held only this picture and were removed too`}` : '';
    return { changes: merge(w.changes, changes), summary: `File asset:${name} removed${also}${left ? `. Other places still use asset:${name} (CSS or other tags); change them too` : ''}` };
  },
  'style.set': (s, input, id) => {
    const w = working(s, id);
    if (!w) throw new Reject('INVALID_STATE', 'There is no working copy');
    const { node } = findNode(w.v, input.element, 'element');
    if (typeof input.property !== 'string' || !/^-{0,2}[a-zA-Z][a-zA-Z0-9-]*$/.test(input.property.trim())) throw new Reject('INVALID_INPUT', 'Give a CSS property name in property');
    const property = input.property.trim().toLowerCase();
    if (typeof input.value !== 'string') throw new Reject('INVALID_INPUT', 'value is text. To remove this change, give empty text');
    const value = input.value.trim();
    // 선언 하나 밖으로 나가는 글자만 막는다. 무슨 값을 쓰는지는 막지 않는다
    if (value.length > 2000 || /[;{}<]/.test(value)) throw new Reject('INVALID_INPUT', `The value "${short(value, 60)}" leaves the declaration (it has ; { } or <). Put longer CSS in the page CSS with css.edit`);
    const media = oneOf(input.media, MEDIA, 'media', 'all');
    const state = oneOf(input.state, STATES, 'state', 'none');
    const cond = condKey(media, state);
    const styles: Styles = JSON.parse(JSON.stringify(w.v.p.styles));
    const decl = ((styles[node.key] ??= {})[cond] ??= {});
    const before = decl[property];
    if (value === '') delete decl[property];
    else decl[property] = value;
    if (Object.keys(decl).length === 0) delete styles[node.key][cond];
    if (Object.keys(styles[node.key]).length === 0) delete styles[node.key];
    const where = `${MEDIA_WORD[media]}${STATE_WORD[state]}`;
    const summary = value === ''
      ? before === undefined ? `${node.key} ${where} ${property}: no change to remove` : `${node.key} ${where} ${property}: change removed`
      : `${node.key} (${node.tag}) ${where} ${property}: ${before ?? 'page CSS'} to ${value}`;
    return { changes: merge(w.changes, [{ id: w.v.page.id, type: 'page', after: { ...w.v.p, styles } satisfies PageV3 }]), summary };
  },
};

// --- 그리기와 저장 ---

/** 스타일 덧칠의 CSS. 원본의 상태 규칙(:hover 등)을 덮지 않는 우선순위를 cascade 로 고른다. 읽지 못하면 높게 붙인다. */
function stylesCss(v: View, html: string): string {
  const present = new Set(nodes(html).map((n) => n.key));
  const list = Object.entries(v.p.styles).filter(([k]) => present.has(k)).map(([key, styles]) => ({ id: key, content: { key, styles } as unknown as ElementContent }));
  if (!list.length) return '';
  try {
    return overrideCss(list, { html, css: v.p.css, mobileMax: v.p.mobileMax });
  } catch {
    const out: string[] = [];
    for (const { content: c } of list) {
      for (const [cond, decl] of Object.entries(c.styles)) {
        const [media, state] = cond.split('/') as [Media, State];
        const rule = `${stateSelector(c.key)}${state === 'none' ? '' : state === 'open' ? '[open]' : `:${state === 'focus' ? 'focus-visible' : state}`}{${Object.entries(decl).map(([p, x]) => `${p}:${x}`).join(';')}}`;
        out.push(media === 'all' ? rule : `@media (${media === 'mobile' ? 'max' : 'min'}-width:${media === 'mobile' ? v.p.mobileMax : v.p.mobileMax + 1}px){${rule}}`);
      }
    }
    return `\n/* aic.html-design: working copy changes */\n${out.join('\n')}`;
  }
}

function currentDoc(v: View): { html: string; css: string } {
  const html = v.blocks.map((b) => b.html).join('\n');
  return { html, css: v.p.css + stylesCss(v, html) };
}

// --- AI 가 읽는 글 ---

function styleLines(styles: Styles, key: string): string[] {
  const out: string[] = [];
  for (const media of MEDIA) for (const state of STATES) {
    const decl = styles[key]?.[condKey(media, state)];
    if (decl) for (const p of Object.keys(decl).sort()) out.push(`${MEDIA_WORD[media]}${STATE_WORD[state]} ${p}: ${decl[p]}`);
  }
  return out;
}

const MAX_OUTLINE = 600;

/** 쪽에 둔 다른 화면의 표시(17절). AI 가 어디에 무엇을 두었는지 읽는다. 없으면 빈 목록이다. */
function screenLines(v: View): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const b of v.blocks) {
    const { marks, bad } = screenMarks(b.html);
    for (const m of marks) {
      const key = /\sdata-aic-key\s*=\s*["']?([a-z0-9-]+)/i.exec(b.html.slice(m.open[0], m.open[1]))?.[1];
      out.push(`- ${m.instance} in block ${b.id}${key ? ` (element ${key})` : ''}${seen.has(m.instance) ? '. This screen is placed earlier too; only the first place gets it' : ''}`);
      seen.add(m.instance);
    }
    for (const x of bad) out.push(`- data-aic-screen="${short(x, 40)}" in block ${b.id} is not a screen id. Write the instance id of a screen of this work, such as p3`);
  }
  if (!out.length) return [];
  return [
    '',
    'Other screens placed in the page (data-aic-screen). The editing screen shows a box in each place. When the page is saved as an html file, AIC puts that screen there at the same revision, and it stays interactive:',
    ...out,
  ];
}

function conceptText(s: S, ids: string[] | null, mine: PendingChange[]): string {
  const starred = new Set(mine.flatMap((m) => m.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star = (id: string) => (starred.has(id) ? ' *' : '');
  const catalog = SAMPLES.map((x) => `- ${x.id} (${x.title}) version ${x.version}: ${x.about}`);
  const v = viewOf(s);
  if (!v) {
    return [
      'There is no working copy yet. Write the page yourself with page.write html (and css, title, lang), or copy a built-in sample with page.write sample when the person picks one. The samples are only references.',
      ...catalog,
    ].join('\n');
  }
  const lines = [
    `Working copy (${v.page.id})${star(v.page.id)}: title "${v.p.title}", lang ${v.p.lang}${v.p.sample ? `, started from sample ${v.p.sample.id} (${v.p.sample.title}) version ${v.p.sample.version}` : ''}`,
    ...(v.p.reason ? [`Reason: ${v.p.reason}`] : []),
    `Mobile means a width of ${v.p.mobileMax}px or less. Desktop means wider.`,
    ...(v.legacy ? ['This working copy was made by an older version. It moves to blocks with your first change. Until then it is shown as one block, and you point to blocks by an element number in them.'] : []),
  ];
  if (ids) {
    for (const id of ids) {
      if (id === v.page.id && !v.legacy) {
        lines.push('', `CSS of the working copy (${v.p.css.length} characters):`, v.p.css);
        const st = Object.keys(v.p.styles).flatMap((k) => styleLines(v.p.styles, k).map((x) => `${k}: ${x}`));
        if (st.length) lines.push('', 'Style changes (style.set):', ...st);
        continue;
      }
      const b = v.blocks.find((x) => x.id === id)!;
      lines.push('', `Block ${b.id}${star(b.id)} (block ${v.p.order.indexOf(b.id) + 1} of ${v.blocks.length}) HTML:`, b.html);
      if (v.legacy) lines.push('', `CSS (${v.p.css.length} characters):`, v.p.css);
      const files = Object.entries(b.files);
      if (files.length) lines.push('Files in this block:', ...files.flatMap(([k, f]) => [`- ${fileLine(k, f, s.files?.[f])}`, ...(fileText(s.files?.[f], 20000) ? [fileText(s.files?.[f], 20000)!] : [])]));
    }
    return lines.join('\n');
  }
  lines.push('', `Blocks from top to bottom. The page CSS is ${v.p.css.length} characters. Give a block id in scope to read its full HTML, and the working copy id to read the CSS.`);
  let count = 0;
  v.blocks.forEach((b, i) => {
    lines.push(`${i + 1}. (${b.id})${star(b.id)} ${blockLabel(b)}`);
    for (const n of nodes(b.html)) {
      count += 1;
      if (count > MAX_OUTLINE) continue;
      const words = n.leaf ? textOf(b.html.slice(n.inner[0], n.inner[1])) : '';
      lines.push(`${'  '.repeat(n.depth + 1)}- ${n.tag} [${n.key}]${words ? ` "${short(words, 60)}"` : ''}`);
      for (const st of styleLines(v.p.styles, n.key)) lines.push(`${'  '.repeat(n.depth + 2)}style ${st}`);
    }
  });
  if (count > MAX_OUTLINE) lines.push(`(${count - MAX_OUTLINE} more elements are not listed. Read a block in scope to see them.)`);
  if (v.blocks.length === 0) lines.push('(The body is empty.)');
  lines.push(...screenLines(v));
  const table = fileTable(v);
  if (table.size) {
    lines.push('', 'Files the person added (the HTML and CSS point to a file with asset:name; you cannot open the files, this is what is known about them):');
    for (const [k, x] of table) {
      const used = v.blocks.filter((b) => b.html.includes(`asset:${k}`)).map((b) => b.id);
      lines.push(`- ${fileLine(k, x.file, s.files?.[x.file])}. ${used.length ? `Used in ${used.join(', ')}` : v.p.css.includes(`asset:${k}`) ? 'Used in the CSS' : 'Not used in the HTML yet'}`);
      const text = fileText(s.files?.[x.file], 2000);
      if (text) lines.push(`  ${text.replace(/\n/g, '\n  ')}`);
    }
    lines.push('Put a picture where it can not run anything: <img src="asset:name"> or CSS url(asset:name). Give width and height (or a CSS size) from the original size so the layout is the same in the saved file.');
  }
  lines.push(
    '',
    'Built-in samples you can use as a reference',
    ...catalog,
    '',
    'Element position, size, line count and spacing are known only after the screen draws them. What the person points to on the screen, with the measurements at that time, comes as a selection.',
  );
  return lines.join('\n');
}

function scopeIds(s: S, scope: Scope | null): string[] | null {
  const ids = scope?.targets ?? (scope?.target !== undefined ? [scope.target] : null);
  if (ids === null) return null;
  const v = viewOf(s);
  if (!v) throw new Reject('INVALID_STATE', 'There is no working copy to read');
  for (const id of ids) {
    if (id !== v.page.id && !v.blocks.some((b) => b.id === id)) throw new Reject('TARGET_NOT_FOUND', `${id} is not a block or the working copy. Blocks: ${v.blocks.map((b) => b.id).join(', ')}`);
  }
  return ids;
}

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const ids = scopeIds(s, scope);
  const v = viewOf(s);
  return {
    text: conceptText(s, ids, mine),
    scopeLabel: ids ? `Read ${ids.join(', ')}` : 'Read the outline',
    // 화면은 이것으로 그린다. current 는 저장하는 파일과 같은 함수(currentDoc)에서 나온다
    json: {
      package: { id: PACKAGE_ID, version: VERSION },
      page: v ? { id: v.page.id, title: v.p.title, lang: v.p.lang, sample: v.p.sample, reason: v.p.reason, mobileMax: v.p.mobileMax, legacy: v.legacy } : null,
      current: v ? currentDoc(v) : null,
      elements: v ? elementViews(v) : [],
      blocks: v ? v.blocks.map((b) => ({ id: b.id, label: blockLabel(b), first: nodes(b.html)[0]?.key ?? null })) : [],
      files: v ? [...fileTable(v)].map(([name, x]) => ({ name, file: x.file, block: x.block, facts: s.files?.[x.file] ?? null })) : [],
      catalog: SAMPLES.map((x) => ({ id: x.id, version: x.version, title: x.title, about: x.about, mobileMax: x.mobileMax, doc: composeSample(x) })),
    },
    ...(ids ? { records: ids } : {}),
  };
}

// --- 검사 ---

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const pages = all(candidate, 'page');
  if (pages.length > 1) err(pages.map((p) => p.id).find((x) => changed.includes(x)) ?? pages[1].id, 'second_page', `There is only one working copy: ${pages.map((p) => p.id).join(', ')}`);
  for (const page of pages) {
    if (!isV3(page)) continue;
    const p = pv(page);
    const blocks = all(candidate, 'block').filter((r) => bc(r).page === page.id);
    const touched = changed.includes(page.id) || blocks.some((b) => changed.includes(b.id));
    if (!touched) continue;
    if (new Set(p.order).size !== p.order.length) err(page.id, 'duplicate_block', `A block appears twice in the order: ${p.order.join(', ')}`);
    for (const id of p.order) if (candidate.records[id]?.type !== 'block') err(page.id, 'unknown_block', `Block ${id} in the order does not exist`);
    for (const b of blocks) if (!p.order.includes(b.id)) err(b.id, 'block_not_in_order', `Block ${b.id} is not in the order of ${page.id}`);
    // 요소 번호는 작업본 안에서 하나다. 둘이 동시에 새 번호를 만들면 여기서 걸린다
    const seen = new Map<string, string>();
    for (const b of blocks.sort(byIdNumber)) {
      for (const n of nodes(bc(b).html)) {
        const was = seen.get(n.key);
        if (was && (changed.includes(b.id) || changed.includes(was))) err(b.id, 'duplicate_key', `Element number ${n.key} is in both ${was} and ${b.id}`);
        seen.set(n.key, b.id);
      }
    }
  }
  const names = new Map<string, { file: string; block: string }>();
  for (const r of all(candidate, 'block').sort(byIdNumber)) {
    for (const [k, file] of Object.entries(bc(r).files ?? {})) {
      const was = names.get(k);
      if (was && was.file !== file && (changed.includes(r.id) || changed.includes(was.block))) err(r.id, 'file_name_conflict', `The file name ${k} points to ${was.file} in ${was.block} and to ${file} in ${r.id}`);
      if (!was) names.set(k, { file, block: r.id });
    }
  }
  for (const r of all(candidate, 'block')) if (changed.includes(r.id) && candidate.records[bc(r).page]?.type !== 'page') err(r.id, 'dangling_ref', `The working copy ${bc(r).page} that ${r.id} points to does not exist`);
  return out;
}

function refsOf(r: RecordValue): ContentRef[] {
  if (r.type === 'block') return [{ from: r.id, to: bc(r).page, kind: 'page' }];
  if (r.type === 'element') return [{ from: r.id, to: (r.content as ElementContent).page, kind: 'page' }];
  if (r.type === 'section') return [{ from: r.id, to: (r.content as SectionContent).page, kind: 'page' }];
  return [];
}

// --- 선택 설명(3절, 4절) ---

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  lines?: number;
  fontSize?: string;
}
export interface Viewport {
  width: number;
  height: number;
  innerWidth?: number;
  innerHeight?: number;
  clientWidth?: number;
  scrollY?: number;
}
export interface Gap {
  a: string;
  b: string;
  direction: 'vertical' | 'horizontal';
  px: number;
}
/**
 * 화면이 만드는 선택 내용. 호스트는 뜻을 읽지 않고 보관한다. 0.3.0 부터 요소는 번호(data-aic-key)로 가리킨다.
 * 0.6.0 부터 kind 'elements' 는 사람이 Shift 나 Ctrl 을 누른 채 함께 고른 요소들이다(html-design.md 15절). elements 는 고른 차례이고
 * paths 는 요소마다 감싼 요소들(안쪽에서 바깥으로, element 의 path 와 같은 모양)이다.
 */
export interface HtmlSelection {
  format: typeof SELECTION_FORMAT;
  page: string;
  sample?: { id: string; version: string } | null;
  plugin: string;
  renderer: string;
  rev: string;
  viewport: Viewport;
  state: { open: string[] };
  kind: 'element' | 'area' | 'elements';
  element?: string;
  path?: string[];
  elements?: string[];
  paths?: Record<string, string[]>;
  area?: { x: number; y: number; width: number; height: number };
  candidates?: string[];
  gap?: Gap | null;
  labels: Record<string, string>;
  texts: Record<string, string>;
  measured: Record<string, Box>;
}
/** 수정된 revision 을 그린 뒤 같은 대상을 다시 잰 값. */
export interface Remeasure {
  rev: string;
  viewport: Viewport;
  state: { open: string[] };
  renderer: string;
  measured: Record<string, Box>;
  gap?: Gap | null;
  missing?: string[];
}

const px = (n: number) => `${Math.round(n * 10) / 10}`;
const boxText = (b: Box | undefined) => (b ? `x ${px(b.x)}, y ${px(b.y)}, ${px(b.width)}×${px(b.height)}${b.lines ? `, ${b.lines} line${b.lines === 1 ? '' : 's'}` : ''}${b.fontSize ? `, font ${b.fontSize}` : ''}` : 'no measurement');
const vpText = (v: Viewport, open: string[], labels: (id: string) => string) =>
  `width ${v.width}×${v.height}${v.clientWidth !== undefined && v.clientWidth !== v.width ? ` (document width ${v.clientWidth})` : ''}${open.length ? `, open: ${open.map(labels).join(', ')}` : ''}`;
const gapText = (g: Gap, labels: (id: string) => string) =>
  `${g.direction === 'vertical' ? 'vertical' : 'horizontal'} gap between ${labels(g.a)} and ${labels(g.b)}: ${px(g.px)} CSS px`;

/** 여러 요소 선택의 목록. 비어 있지 않은 글 목록이어야 한다. */
const isIdList = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((k) => typeof k === 'string');

function isSelection(v: unknown): v is HtmlSelection {
  const x = v as HtmlSelection;
  return typeof x === 'object' && x !== null && x.format === SELECTION_FORMAT && (x.kind === 'element' || x.kind === 'area' || (x.kind === 'elements' && isIdList(x.elements))) && typeof x.rev === 'string' && typeof x.viewport === 'object';
}

function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT'; summary: string } {
  if (!isSelection(input?.selection)) return { error: 'INVALID_INPUT', summary: `The selection format is not ${SELECTION_FORMAT}` };
  const sel = input.selection;
  const v = viewOf(s);
  const nowViews = v ? new Map(elementViews(v).map((e) => [e.id, e])) : new Map<string, ElementView>();
  const gone = new Set<string>();
  const name = (id: string) => {
    const e = nowViews.get(id);
    if (e) return `[${id}] ${e.label}`;
    gone.add(id);
    return `[${id}] ${sel.labels[id] ?? 'unknown element'} (gone now)`;
  };
  const lines: string[] = [];
  const open = sel.state?.open ?? [];
  lines.push(`At selection: base ${sel.rev}, ${vpText(sel.viewport, open, name)}, ${sel.renderer}`);
  const targets: string[] = [];
  if (sel.kind === 'element' && sel.element) {
    const id = sel.element;
    targets.push(id);
    const was = sel.texts[id];
    lines.push(`Pointed element: ${name(id)}${was !== undefined ? `, text at that time "${short(was, 120)}"` : ''}. ${boxText(sel.measured[id])}`);
    if (sel.path && sel.path.length > 1) lines.push(`Wrapping elements (inside to outside): ${sel.path.slice(1).map(name).join(', ')}`);
    const e = nowViews.get(id);
    if (e) {
      lines.push(`In block ${e.block}. Read the block in scope to see its HTML.`);
      const sibs = [...nowViews.values()].filter((x) => x.parent === e.parent && x.block === e.block);
      const at = sibs.findIndex((x) => x.id === id);
      const near = [sibs[at - 1], sibs[at + 1]].filter(Boolean).map((x) => name(x!.id));
      if (near.length) lines.push(`Neighbors: ${near.join(', ')}`);
      const now = e.original;
      if (now !== null && was !== undefined && now !== was) lines.push(`Text now: "${short(now, 120)}"`);
      // 같은 문구를 쓰는 다른 요소가 있으면 알린다. "이 버튼만" 을 그 번호에 한정하게 하려는 것이다(7절 2)
      if (now) {
        const twins = [...nowViews.values()].filter((x) => x.id !== id && x.original === now);
        if (twins.length) lines.push(`Other elements with the same text: ${twins.map((x) => name(x.id)).join(', ')}. To change only this element, send the operation to ${id} only`);
      }
    }
  } else if (sel.kind === 'elements' && sel.elements) {
    // 함께 고른 요소들(0.6.0, html-design.md 15절). 고른 차례로 적고, 요소마다 당시 글과 잰 값, 지금 든 덩어리를 붙인다
    const ids = [...new Set(sel.elements)];
    targets.push(...ids);
    lines.push(`Picked elements (${ids.length}, in the order picked):`);
    for (const id of ids) {
      const was = sel.texts[id];
      const e = nowViews.get(id);
      const now = e?.original ?? null;
      lines.push(`  ${name(id)}${was !== undefined ? `, text at that time "${short(was, 120)}"` : ''}${now !== null && was !== undefined && now !== was ? `, text now "${short(now, 120)}"` : ''}. ${boxText(sel.measured[id])}${e ? `. In block ${e.block}` : ''}`);
    }
    lines.push('The person picked these together. Apply the request to all of them unless the message names one.');
  } else if (sel.area) {
    const a = sel.area;
    lines.push(`Pointed area: x ${px(a.x)}, y ${px(a.y)}, ${px(a.width)}×${px(a.height)} (CSS px in the viewport)`);
    const cands = sel.candidates ?? [];
    targets.push(...cands);
    lines.push(cands.length ? `${cands.length} elements in the area: ${cands.map(name).join(', ')}` : 'No element is in the area');
    if (cands.length > 1) lines.push('Several elements are in the area. Decide which one to change from what the person said, or ask the person.');
    if (sel.gap) {
      lines.push(`Two adjacent elements: ${gapText(sel.gap, name)}`);
      for (const k of [sel.gap.a, sel.gap.b]) if (!targets.includes(k)) targets.push(k);
      for (const k of [sel.gap.a, sel.gap.b]) lines.push(`  ${name(k)}: ${boxText(sel.measured[k])}`);
    }
  }
  const r = input.redrawn as Remeasure | null | undefined;
  if (!r) lines.push('No redrawn values: the screen is closed or has not drawn the new revision yet (waiting for measurement).');
  else {
    const rOpen = r.state?.open ?? [];
    lines.push(`Redrawn values: base ${r.rev}, ${vpText(r.viewport, rOpen, name)}, ${r.renderer}`);
    // 코어가 지금 기준을 넘기면, 그 뒤에 바뀐 것을 화면이 아직 그리지 않았는지 알린다(화면을 닫은 뒤 고친 경우 등)
    if (typeof input.current === 'string' && input.current !== r.rev) lines.push(`These values are for base ${r.rev}. The screen has not redrawn the current base ${input.current} yet (waiting for measurement). Do not read the values below as the current look.`);
    const diffs: string[] = [];
    if (r.viewport.width !== sel.viewport.width || r.viewport.height !== sel.viewport.height) diffs.push(`width ${sel.viewport.width}×${sel.viewport.height} to ${r.viewport.width}×${r.viewport.height}`);
    if ([...open].sort().join() !== [...rOpen].sort().join()) diffs.push('open state is different');
    if (diffs.length) lines.push(`The conditions changed: ${diffs.join(', ')}. Do not compare the two values directly.`);
    if (sel.gap && r.gap) lines.push(`  ${gapText(r.gap, name)} (was ${px(sel.gap.px)})`);
    for (const k of Object.keys(r.measured)) lines.push(`  ${name(k)}: ${boxText(r.measured[k])} (was ${boxText(sel.measured[k])})`);
    for (const k of r.missing ?? []) lines.push(`  ${name(k)}: not on the redrawn screen`);
  }
  return { text: lines.join('\n'), targets, gone: [...gone] };
}

// --- 출력(5절) ---

function renderOutput(s: S, req: { format?: string; revision?: string }) {
  if ((req?.format ?? 'html') !== 'html') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: 'The only output format in this version is html' };
  const v = viewOf(s);
  if (!v) return { error: 'INVALID_STATE' as const, summary: 'There is no working copy. Start one with page.write first' };
  const body = currentDoc(v);
  const meta = `${PACKAGE_ID} ${VERSION}; page ${v.page.id}${v.p.sample ? `; sample ${v.p.sample.id}@${v.p.sample.version}` : ''}${req?.revision ? `; revision ${req.revision}` : ''}`;
  const table = Object.fromEntries([...fileTable(v)].map(([k, x]) => [k, x.file]));
  // 샘플을 복사해 시작했으면 샘플 id, 아니면 제목이 파일 이름이다
  const base = (v.p.sample ? v.p.sample.id : v.p.title || 'page').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'page';
  // 다른 화면의 표시가 있으면 그 자리를 함께 낸다(17절). 코어가 그 화면을 그려 page 로 엮고, content 는 엮지 않는 코어가 저장하는 쪽이다
  const composed = composeBody(body.html);
  return {
    ok: true as const,
    mediaType: 'text/html; charset=utf-8',
    fileName: `${base}.html`,
    content: documentHtml(v.p.title || 'Page', body, meta, v.p.lang),
    basis: { page: v.page.id, sample: v.p.sample, revision: req?.revision ?? null },
    // 파일은 코어가 저장할 때 원본을 data: 주소로 합친다(코어 파일 계약). 표에 없는 이름은 빠진 자료로 알린다
    assets: outputAssets(assetNames(body.html, body.css), table),
    ...(composed.screens.length
      ? {
          screens: composed.screens,
          // 글꼴과 영상 파일도 data: 주소로 들어가므로 font-src 와 media-src 에 data: 를 더한다(그림은 SDK 의 CSP 가 이미 받는다)
          page: { title: v.p.title || 'Page', lang: v.p.lang, meta, css: composeCss(body.css), csp: { 'font-src': ['data:'], 'media-src': ['data:'] }, body: composed.body },
        }
      : {}),
  };
}

// --- 내용 읽기(read_content, 코어 032 38절) ---

/**
 * 화면이 지금 보이는 것을 AI 에게 조각으로 준다. 덩어리마다 보이는 글 한 조각과 그 덩어리가 쓰는 파일의 조각을 차례대로 내고,
 * 끝에 CSS 가 쓰는 파일과 사람이 넣었지만 아직 쓰지 않은 파일을 낸다. view 의 block 으로 덩어리 하나만 읽는다.
 * 사람이 화면에 두지 않은 것은 넣지 않는다. 파일 조각은 이 작업본의 표에 있는 파일만이다.
 */
function readContent(s: S, req: { revision?: string; view?: Record<string, unknown> }): { parts: ContentPart[] } {
  const v = viewOf(s);
  if (!v) return { parts: [{ type: 'text', text: 'There is no working copy yet. The screen shows the built-in samples.' }] };
  const table = fileTable(v);
  const one = req?.view?.block;
  const blocks = one === undefined || one === null ? v.blocks : [findBlock(v, one, 'view.block')];
  const parts: ContentPart[] = [];
  if (!blocks.length || blocks.length === v.blocks.length) parts.push({ type: 'text', text: `Working copy "${v.p.title}" (lang ${v.p.lang}), ${v.blocks.length} block${v.blocks.length === 1 ? '' : 's'} from top to bottom. Read a block in read_concept scope to see its HTML.` });
  const used = new Set<string>();
  for (const b of blocks) {
    const at = v.p.order.indexOf(b.id) + 1;
    parts.push(...unitParts(`Block ${at} of ${v.blocks.length} (${b.id}), visible text:`, b.html, table, `block ${b.id}`));
    for (const name of assetNames(b.html)) used.add(name);
  }
  if (blocks.length === v.blocks.length) parts.push(...restParts(v.p.css, used, table));
  return { parts };
}

// --- 데이터 넘기기(draft_plugin_exchange.md, plugin-guide.md 3.12절) ---
// 다른 화면의 그림(export_data 의 picture 로 내보낸 file 데이터)을 받는다. 그림마다 file.add 를 insert image 로 부른 것과 같다. 파일 id 는 코어가
// 이 화면의 작업 파일로 넣은 것이고, 미리보기에서는 자리를 맡은 id 와 그 사실이다. 같은 원본 화면에서 같은 열쇠의 그림을 다시 들이면(ctx.imported)
// 앞서 넣은 그림의 파일만 바꾸고 자리는 그대로 둔다. 데이터를 내보내지는 않는다.

interface ExFile {
  key: string;
  mediaType: string;
  bytes: number;
  name: string;
  width?: number;
  height?: number;
  file?: string;
}

/** 변경을 얹은 상태. 그림을 하나씩 넣을 때 다음 file.add 가 앞의 것을 본다. */
function applied(s: S, changes: Change[]): S {
  const records = { ...s.records };
  for (const c of changes) {
    if (c.after === null) delete records[c.id];
    else records[c.id] = { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
  }
  return { ...s, records };
}

const sentence = (t: string) => (/[.?!]$/.test(t) ? t : `${t}.`);

/**
 * 그림을 들인다. place 가 block 이면 그 덩어리 끝에, element 면 그 요소 뒤(빈 틀이면 안)에 놓고, 없으면 file.add 처럼 맨 아래 새 덩어리에 놓는다.
 * 요소 뒤에 여럿을 놓으면 데이터의 차례를 지킨다. ids 는 그림의 열쇠마다 그것을 담은 덩어리다.
 */
function importData(s: S, input: { data: ExchangeData; instructions: Pick<ImportInstructions, 'select' | 'place' | 'options'> }, ctx: ImportContext): ImportOk {
  const d = input.data;
  if (d.shape !== 'file') throw new Reject('INVALID_INPUT', `This screen takes pictures (file data), not ${d.shape}`);
  const files = d.files as ExFile[];
  const ins = input.instructions ?? {};
  const opt = ins.options ?? {};
  const place = ins.place;
  if (!files.length) throw new Reject('INVALID_INPUT', 'The data has no pictures');
  if (opt.name !== undefined && files.length > 1) throw new Reject('INVALID_INPUT', `options.name names one picture, but the data has ${files.length}. Leave it out, or pick one picture with select.files`);
  // 그림마다 임시 이름의 번호를 나눈다(file.add 가 새 덩어리를 만들 때 겹치지 않게)
  const step = (i: number) => (k: number) => `$~${ctx.stepIndex}.${i * 10000 + k}`;
  const first = working(s, step(0));
  if (!first) throw new Reject('INVALID_STATE', 'There is no working copy. Start one with page.write first');
  // at 이 이 작업본에 있는지 먼저 본다. 지시의 잘못이므로 INVALID_INPUT 으로 알린다
  const check = (find: () => unknown) => {
    try {
      find();
    } catch (e) {
      if (e instanceof Reject && e.code === 'TARGET_NOT_FOUND') throw new Reject('INVALID_INPUT', e.message);
      throw e;
    }
  };
  if (place?.mode === 'block') check(() => findBlock(first.v, place.at, 'place.at'));
  else if (place?.mode === 'element') check(() => findNode(first.v, place.at, 'place.at'));
  else if (place) throw new Reject('INVALID_INPUT', `place.mode is block or element. Got: ${String(place.mode)}`);
  const given = typeof opt.name === 'string' ? opt.name : undefined;
  let state = s;
  let changes: Change[] = [];
  const summaries: string[] = [];
  const ids: Record<string, string> = {};
  let element = place?.mode === 'element' ? place.at : undefined;
  for (const [i, f] of files.entries()) {
    if (typeof f.file !== 'string') throw new Reject('INVALID_STATE', `Picture ${f.key} has no work file`);
    const w = working(state, step(i))!;
    const dims = f.width && f.height ? { width: f.width, height: f.height } : null;
    // 다시 들이기: 앞서 이 열쇠의 그림을 담은 덩어리에서 그 asset 을 찾아 파일만 바꾼다. 같은 이름을 지닌 덩어리 모두를 바꾼다(이름은 작업본에 하나다)
    const was = ctx.imported[f.key];
    const holder = was ? w.v.blocks.find((b) => b.id === was) : undefined;
    const old = holder ? earlierAsset(holder.files, s.files, f.name, given) : null;
    if (holder && old) {
      const out: Change[] = [];
      for (const b of w.v.blocks) {
        if (!(old in b.files)) continue;
        const html = dims ? resizeImages(b.html, old, dims.width, dims.height) : b.html;
        out.push({ id: b.id, type: 'block', after: { page: w.v.page.id, html, files: { ...b.files, [old]: f.file } } satisfies BlockContent });
      }
      const swapped = merge(w.changes, out);
      changes = merge(changes, swapped);
      state = applied(state, swapped);
      ids[f.key] = holder.id;
      summaries.push(`Picture ${f.file} ("${f.name}") replaced the earlier picture of asset:${old} (was ${holder.files[old]}) in block ${holder.id}. It keeps its place`);
      continue;
    }
    const name = given ?? nameFrom(f.name || f.file, new Set(fileTable(w.v).keys()));
    const out = OPERATIONS['file.add'](
      state,
      {
        file: f.file,
        fileName: f.name.slice(0, 300),
        name,
        insert: typeof opt.insert === 'string' ? opt.insert : 'image',
        ...(typeof opt.alt === 'string' ? { alt: opt.alt } : {}),
        ...(dims ?? {}),
        ...(element !== undefined ? { element } : place?.mode === 'block' ? { block: place.at } : {}),
      },
      step(i),
      ctx,
    );
    changes = merge(changes, out.changes);
    state = applied(state, out.changes);
    summaries.push(out.summary);
    const b = viewOf(state)?.blocks.find((x) => x.files[name] === f.file);
    if (b) ids[f.key] = b.id;
    // 요소 뒤에 여럿을 놓을 때 차례를 지킨다. 다음 그림은 방금 놓은 img 뒤다. 빈 틀 안에 넣었으면 그 틀 뒤다
    if (element !== undefined && b) {
      const img = imageNode(b.html, name);
      if (img && img.parent !== element) element = img.key;
    }
  }
  return { changes, summary: summaries.map(sentence).join(' '), ids };
}

const FILE_IMPORT: ImportDeclaration = {
  shape: 'file',
  summary: 'Pictures, such as a picture another screen exported with picture. Each becomes an img with asset:name, the way file.add with insert image adds it. Without place each goes into a new block at the end. A picture with the same key imported again from the same screen replaces the file of the earlier picture and keeps its place',
  files: { mediaTypes: IMAGE_TYPES, max: MAX_IMPORT_FILES },
  place: {
    block: { about: 'At the end of the block given in at (a block id, or an element number in it)', at: 'required' },
    element: { about: 'After the element given in at (an element number), or inside it when it is an empty box such as a div or figure', at: 'required' },
  },
  options: {
    alt: { type: 'text', about: 'Alt text of the img. The file name if left out' },
    name: { type: 'text', about: 'Asset name: lowercase letters, digits and -, up to 60 characters. Only when the data has one picture. Made from the file name if left out' },
    insert: { type: 'text', values: ['image', 'none'], about: 'image (the default here) adds an img; none only lists the file as asset:name for you to use in HTML or CSS' },
  },
  example: { place: { mode: 'block', at: 'pb2' }, options: { alt: 'Mind map of the launch plan' } },
};

const AI_GUIDE = [
  'This screen shows a web page that you write, and shares with you what the person points to on it. You write the HTML, CSS and scripts yourself. The screen does not limit what you write.',
  'Start with page.write: give html (the body, or a whole document), css, title and lang. If the person picks one of the built-in samples, copy it with page.write sample and change it from there. The samples are only references.',
  'The body is split into blocks from top to bottom. Change one block with block.write, add one with block.write without block, and remove or move one with block.remove and block.move. Change one element with element.write, the text of an element that has no elements inside with text.set, and one style under a width or state condition with style.set.',
  'To change part of the CSS or of a block, use css.edit or block.edit with find text copied exactly from a read; use page.write css or block.write only to rewrite the whole thing. You do not need to read again after an edit.',
  'The screen gives every element a number in data-aic-key. Keep the numbers when you rewrite HTML, so the person and you keep pointing at the same elements. New elements get new numbers. Point to elements and blocks by these numbers.',
  'The editing screen does not load anything from outside addresses (web fonts, outside pictures, videos, requests). They work in the saved file. Fonts and pictures that the person adds as files show on the editing screen too.',
  'If the person says "only this button", send the operation to that element only. For "only on mobile", give mobile in the media of style.set.',
  'Element position, size and spacing are not in the concept text. What the person points to on the screen comes as a selection, with the measurements at that time and the values redrawn after the change. If there are no redrawn values, do not guess. Say that you are waiting for measurement.',
  'You learn about a selection when aic watch wakes you or from the current selection in read_concept, and you read it with read_selection.',
  'How to read this screen. To find what to change, use read_concept: it lists the blocks from top to bottom with element numbers and short texts, and it is cheap, so read it before each change. Give a block id in scope to read its HTML, and the working copy id to read the CSS. To learn what the page says, or when the person talks about a picture or file they added, use read_content: it gives the visible text of each block in order and the pictures and files the person added (reduced by AIC). Pictures cost input in proportion to their size, so give view { block } to read one block instead of reading the whole page again after each change. There is no picture of the page itself; read_image does not work on this screen. For position, size and spacing, use the measurements in the selection (read_selection). The person judges the overall look on the screen.',
  'After a change, tell the person what you changed and also the side effects you see in the new measurements. The person judges the overall look on the screen.',
  'The person can add files of any kind on the screen. You cannot open them; the concept text lists each file with its name, kind, size and, for a text file, its text. Use a file with asset:name in <img src> or CSS url(). To use a file the person added in a block you write, keep its name in files of block.write.',
  'Write what you put into the work in the language the person uses, and set lang to match.',
  'To show another screen of this work inside the page (a mind map, flowchart, table, sound effects, animation and so on), put an empty element where it goes with the instance id from list_instances, such as <div data-aic-screen="p3"></div>, and give that element the width and margins you want. The editing screen shows a box there. When the page is saved as an html file (save_output), AIC puts that screen into the box at the same revision, and it stays interactive (zoom, fold, play). A screen with no picture (code viewer, process log), another html design or html slides screen, and this page itself cannot be put in. In a file with screens, only the fixed scripts of those screens run: your scripts, event attributes such as onclick and outside addresses (web fonts, pictures, videos) do not work there, so use files the person added (asset:name) for pictures and fonts.',
  'Moving data: import_data takes a file, such as a picture another screen exported with export_data picture, and puts it into the block given in at (place block) or after the element given in at (place element) as an img with asset:name; options alt, name and insert work as in file.add. Importing a picture from the same screen again replaces the earlier picture and keeps its place; to show it in a second place, use file.add with its file id. A picture moved this way is fixed at that moment; use data-aic-screen when the screen should be placed as it is at save time and stay interactive.',
].join(' ');

const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: 'HTML Design',
  aiGuide: AI_GUIDE,
  markGuide: 'html and css are written as they are, and so are find and replace in css.edit and block.edit. text in text.set is plain text.',
  views: [{ summary: 'Read one block of the working copy in read_content', input: { block: 'Block id (pb number) or an element number in it' }, example: { block: 'pb2' } }],
  data: { imports: [FILE_IMPORT] },
  operations: [
    {
      op: 'page.write',
      input: {
        sample: `Built-in sample id to copy (${SAMPLES.map((x) => x.id).join(', ')}). Leave it out to write your own`,
        html: 'The body HTML, or a whole document (its style and title are used too). Replaces all blocks',
        css: 'The page CSS. Replaces the whole CSS. To change part of it, use css.edit',
        title: 'The page title',
        lang: 'Language tag such as ko or en',
        reason: 'Why the person picked this start, if they said',
      },
      summary: 'Starts the working copy or rewrites its body, CSS, title or language. There is only one working copy',
      example: [{ op: 'page.write', input: { html: '<header><h1>Studio Noon</h1></header>\n<section><p>Hello</p></section>', css: 'body{margin:0;font-family:system-ui}', title: 'Studio Noon', lang: 'en' } }],
    },
    {
      op: 'css.edit',
      input: {
        edits: `List of { find, replace, all? }, up to ${TEXT_EDITS_MAX}. find is exact text of the page CSS as read_concept shows it with the working copy id in scope. Without all, find must match one place; all: true changes every place. Edits apply in order`,
        page: 'The working copy id. It can be left out, as there is only one',
      },
      summary: 'Changes part of the page CSS without sending the whole CSS. If a find does not match, nothing changes. The response shows only the changed places, so you do not need to read the CSS again. Style changes from style.set stay as they are',
      example: [{ op: 'css.edit', input: { edits: [{ find: '.hero h1{font-size:40px}', replace: '.hero h1{font-size:48px}' }] } }],
    },
    {
      op: 'block.write',
      input: { block: 'Block id or an element number in it. Leave it out to add a new block', html: 'The HTML of the block', after: 'For a new block: the block before it (id or element number). Leave it out for the end, null for the top', files: '{ name: file id } for asset:name in the HTML' },
      summary: 'Rewrites one block or adds a block. To change part of a block, use block.edit',
      example: [{ op: 'block.write', input: { html: '<section class="news"><h2>News</h2><p>Open on Sunday</p></section>', after: 'e12' } }],
    },
    {
      op: 'block.edit',
      input: {
        block: 'Block id or an element number in it',
        edits: `List of { find, replace, all? }, up to ${TEXT_EDITS_MAX}. find is exact text of the block HTML as read_concept shows it with the block id in scope, data-aic-key included. Without all, find must match one place; all: true changes every place. Edits apply in order`,
      },
      summary: 'Changes part of one block without sending its whole HTML. Element numbers stay as in block.write, and new elements get new numbers, which the response lists. If a find does not match, nothing changes. You do not need to read the block again',
      example: [{ op: 'block.edit', input: { block: 'pb2', edits: [{ find: '>Open on Sunday<', replace: '>Open every day<' }] } }],
    },
    {
      op: 'block.remove',
      input: { block: 'Block id or an element number in it' },
      summary: 'Removes a block',
      example: [{ op: 'block.remove', input: { block: 'pb3' } }],
    },
    {
      op: 'block.move',
      input: { block: 'Block id or an element number in it', after: 'The block before it. null for the top' },
      summary: 'Moves a block in the order',
      example: [{ op: 'block.move', input: { block: 'pb5', after: null } }],
    },
    {
      op: 'element.write',
      input: { element: 'Element number (data-aic-key)', html: 'New HTML for the element. Empty text removes it' },
      summary: 'Replaces one element with new HTML. The first element keeps the number if you leave it out',
      example: [{ op: 'element.write', input: { element: 'e7', html: '<a class="btn" href="#contact">Contact us</a>' } }],
    },
    {
      op: 'text.set',
      input: { element: 'Element number', text: 'New text (plain text)' },
      summary: 'Changes the text of an element that has no elements inside',
      example: [{ op: 'text.set', input: { element: 'e13', text: 'See the works' } }],
    },
    {
      op: 'file.add',
      input: { file: 'File id from the screen (pickFile), such as file-3', fileName: 'The file name, for the asset name', name: 'Asset name. Leave it out to make one from fileName', element: 'Put it after this element, or inside it when it is an empty box such as a div or figure', block: 'Or at the end of this block', insert: 'image (adds an img) or none (default, only lists the file)', alt: 'Alt text for the image', width: 'Original width in px', height: 'Original height in px' },
      summary: 'Adds a file the person picked to the working copy, as asset:name',
      example: [{ op: 'file.add', input: { file: 'file-3', fileName: 'map.png', element: 'e12', insert: 'image', width: 1200, height: 800 } }],
    },
    {
      op: 'file.remove',
      input: { name: 'Asset name' },
      summary: 'Removes a file from the working copy and the img tags that show it. An empty figure around them goes too, and so does a block left with nothing to show',
      example: [{ op: 'file.remove', input: { name: 'map' } }],
    },
    {
      op: 'style.set',
      input: {
        element: 'Element number',
        property: 'CSS property name',
        value: 'CSS value. Empty text removes the change to this property under this condition',
        media: 'all (default), mobile, desktop',
        state: 'none (default), hover, focus, active, open',
      },
      summary: 'Changes one style of one element, limited to a width and state condition',
      example: [{ op: 'style.set', input: { element: 'e9', property: 'margin-bottom', value: '8px', media: 'mobile' } }],
    },
  ],
};

const run = <T>(f: () => T): T | { error: Reject['code']; summary: string } => {
  try {
    return f();
  } catch (e) {
    if (e instanceof Reject) return { error: e.code, summary: e.message };
    throw e;
  }
};

export interface HtmlDesignLogic extends PluginLogic {
  describeSelection: typeof describeSelection;
  renderOutput: typeof renderOutput;
}

const logic: HtmlDesignLogic = {
  describe: () => DESCRIPTION,
  initialize: () => [],
  plan(state, op, ctx): PlanResult {
    const handler = OPERATIONS[op.op];
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. See the list of operations in describe_document` };
    const id = (k: number) => (k === 0 && op.as ? op.as : `$~${ctx.stepIndex}.${k}`);
    return run(() => {
      const out = handler(state, op.input ?? {}, id, ctx);
      return { ...out, summary: /[.?!]$/.test(out.summary) ? out.summary : `${out.summary}.` };
    });
  },
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'HTML Design does not make output that the AI rewrites. The working copy is serialized and kept as it is (html-design.md section 5)' }),
  interpretSelection(state, sel) {
    const text = sel.text.trim();
    const v = viewOf(state);
    if (text === '' || !v) return { candidates: [] };
    const candidates = elementViews(v)
      .filter((e) => e.original && (text.includes(e.original) || e.original.includes(text)))
      .slice(0, 20)
      .map((e) => ({ id: e.block, label: `${e.label} [${e.key}]`, why: 'The selected text overlaps the element text' }));
    return { candidates };
  },
  resolveTarget(state, target) {
    const r = state.records[target.id];
    if (!r) return { found: false };
    if (r.type === 'block') return { found: true, label: `Block ${r.id}: ${blockLabel({ id: r.id, html: bc(r).html, files: {} })}` };
    if (r.type === 'page') return { found: true, label: `Working copy ${r.id}${isV3(r) ? `: ${pv(r).title}` : `: sample ${(r.content as PageContent).sample.id}`}` };
    return { found: true, label: r.id };
  },
  describeSelection,
  renderOutput,
  readContent: (state, req) => run(() => readContent(state, req)),
  importData: (state, input, ctx) => run(() => importData(state, input, ctx)),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
