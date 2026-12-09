// HTML 발표의 논리(docs/ko/plugins/html-slides.md 11절). QuickJS 안에서 돌아가는 순수 함수들이다.
// 0.2.0 부터 AI 가 페이지마다 HTML 을 쓰고, 발표 자료의 CSS 와 스크립트도 직접 쓴다. 플러그인은 보여 주고 고른 것을 공유한다
// (rawdev 2026-11-25, HTML 디자인 0.3.0 과 같은 방향). 발표 자료(deck)는 제목, 언어, CSS, 이동 줄을 붙일지, 페이지 차례를 갖고,
// 페이지(slide)마다 HTML 과 style.set 의 덧칠을 둔다. 요소마다 플러그인이 붙인 번호(data-aic-key)로 가리키고, 번호는 발표 자료 안에서 하나다.
//
// 0.1.x 작업(샘플 구성 복사 + element record)은 그대로 열리고, 처음 고칠 때 같은 요청 안에서 이 모양으로 옮긴다(deck.ts 의 legacyToV3).
//
// 코어 계약(SDK 의 PluginLogic) 밖에 두 함수를 더 둔다.
// - describeSelection(state, { selection, redrawn, current }): 화면이 만든 선택 내용을 AI 가 읽을 글로 옮긴다.
// - renderOutput(state, { format, revision }): 지금 발표 자료를 단일 HTML 파일로 직렬화한다. AI 를 거치지 않는다. 페이지에 다른 화면의 표시
//   (data-aic-screen, 22절)가 있으면 코어가 그 화면을 넣어 엮을 screens 와 page 도 낸다(screens.ts).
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
import { assignKeys, escapeText, fromDocument, KEY, nodes, splitBlocks, textOf, type Node } from '../../plugin-html-design/src/keys.ts';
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
  MAX_IMPORT_FILES,
  nameFrom,
  outputAssets,
  removeImages,
  resizeImages,
  restParts,
  unitParts,
  type ContentPart,
} from '../../plugin-html-design/src/files.ts';
import {
  AIAKIV_MAX,
  deckBody,
  documentHtml,
  DECK_RUNTIME,
  inlineAssets,
  isLinkWord,
  legacyToV3,
  LINK_WORDS,
  pageSource,
  resolveTarget,
  SLIDE_H,
  SLIDE_W,
  slideTitle,
  STATES,
  type DeckV3,
  type LegacyDeck,
  type LegacyElement,
  type LegacySlide,
  type SlidePart,
  type SlideV3,
  type State,
  type Styles,
} from './deck.ts';
import { HTML_SCRIPT as DECK_SCRIPT, HTML_SCRIPT_SHA256 as DECK_SCRIPT_SHA256 } from './deck-source.js';
import { SAMPLES, layoutOf, sampleById, type Sample } from './samples.ts';
import { composeDeck, screenLines } from './screens.ts';

export const PACKAGE_ID = 'aic.html-slides';
export const VERSION = '0.9.0';
export const SELECTION_FORMAT = 'aic.html-slides/selection-1';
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
const all = (s: S, type: string) => Object.values(s.records).filter((r) => r.type === type);
const idNumber = (id: string) => Number(id.replace(/\D/g, ''));
const byIdNumber = (a: RecordValue, b: RecordValue) => idNumber(a.id) - idNumber(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const deckOf = (s: S): RecordValue | undefined => all(s, 'deck').sort(byIdNumber)[0];
const isV3 = (r: RecordValue | undefined) => (r?.content as { v?: number } | undefined)?.v === 3;
const dv = (r: RecordValue) => r.content as DeckV3;
const sv = (r: RecordValue) => r.content as SlideV3;
const STATE_WORD: Record<State, string> = { none: '', hover: ' (on hover)', focus: ' (keyboard focus)', active: ' (while pressed)' };
const LINK_WORD: Record<string, string> = { next: 'next page', prev: 'previous page', first: 'first page', last: 'last page' };
const short = (t: string, n = 80) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

// --- 보기: 0.2.0 이든 옛 모양이든 같은 모양으로 읽는다 ---

interface View {
  deck: RecordValue;
  d: DeckV3;
  slides: SlidePart[];
  /** 옛 모양(샘플 구성 복사 + element record)이면 참. 처음 고칠 때 옮긴다. */
  legacy: boolean;
}

function legacyView(s: S, deck: RecordValue): { d: DeckV3; slides: SlidePart[] } {
  const old = deck.content as LegacyDeck;
  const slideRecs = old.order.map((id) => s.records[id]).filter((r): r is RecordValue => r?.type === 'slide');
  const elements = all(s, 'element').sort(byIdNumber);
  const parts = slideRecs.map((r) => ({
    id: r.id,
    content: r.content as LegacySlide,
    elements: elements.filter((e) => (e.content as LegacyElement).slide === r.id).map((e) => ({ id: e.id, content: e.content as LegacyElement })),
  }));
  const moved = legacyToV3(old, parts, slideTitle);
  return { d: moved.deck, slides: moved.slides.map((x) => ({ id: x.id, html: x.content.html, styles: x.content.styles, files: {} })) };
}

function viewOf(s: S): View | null {
  const deck = deckOf(s);
  if (!deck) return null;
  if (isV3(deck)) {
    const d = dv(deck);
    const slides = d.order.map((id) => s.records[id]).filter((r): r is RecordValue => r?.type === 'slide').map((r) => ({ id: r.id, html: sv(r).html, styles: sv(r).styles ?? {}, files: sv(r).files ?? {} }));
    return { deck, d, slides, legacy: false };
  }
  return { deck, ...legacyView(s, deck), legacy: true };
}

interface Working {
  v: View;
  changes: Change[];
}

/** 발표 자료가 옛 모양이면 0.2.0 으로 옮기는 변경과, 옮긴 뒤의 보기를 낸다. 페이지 record 의 id 는 그대로다. */
function working(s: S): Working | null {
  const v = viewOf(s);
  if (!v) return null;
  if (!v.legacy) return { v, changes: [] };
  const changes: Change[] = [];
  for (const r of all(s, 'element')) changes.push({ id: r.id, type: 'element', after: null });
  const kept = new Set(v.slides.map((x) => x.id));
  // 차례 밖에 남은 옛 페이지는 지운다(0.1.x 에서는 생기지 않지만 남아 있으면 검사에 걸린다)
  for (const r of all(s, 'slide')) if (!kept.has(r.id)) changes.push({ id: r.id, type: 'slide', after: null });
  for (const x of v.slides) changes.push({ id: x.id, type: 'slide', after: { deck: v.deck.id, html: x.html, files: x.files, styles: x.styles } satisfies SlideV3 });
  changes.push({ id: v.deck.id, type: 'deck', after: v.d });
  return { v: { ...v, legacy: false }, changes };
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

export interface ElementView {
  /** 요소 번호. 화면과 선택이 id 로 쓴다. */
  id: string;
  key: string;
  tag: string;
  label: string;
  parent: string | null;
  slide: string;
  /** 안에 요소가 없을 때의 글. 아니면 null. */
  original: string | null;
  text: null;
  styles: Partial<Record<State, Record<string, string>>>;
  /** a 요소의 링크. href 가 # 으로 시작하면 resolved 에 그때 가는 페이지 id 가 있다. */
  link: { href: string; resolved: string | null } | null;
}

const hrefOf = (open: string) => {
  const m = /\shref\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(open);
  return m ? m[2] ?? m[3] ?? m[4] ?? '' : null;
};

function elementViews(v: View): ElementView[] {
  const order = v.slides.map((x) => x.id);
  const out: ElementView[] = [];
  for (const s of v.slides) {
    for (const n of nodes(s.html)) {
      const words = textOf(s.html.slice(n.inner[0], n.inner[1]));
      const href = n.tag === 'a' ? hrefOf(s.html.slice(n.start, n.inner[0])) : null;
      out.push({
        id: n.key,
        key: n.key,
        tag: n.tag,
        label: `${n.tag}${words ? ` "${short(words, 40)}"` : ''}`,
        parent: n.parent,
        slide: s.id,
        original: n.leaf ? words : null,
        text: null,
        styles: s.styles[n.key] ?? {},
        link: href === null ? null : { href, resolved: href.startsWith('#') ? resolveTarget(href.slice(1), order, s.id) : null },
      });
    }
  }
  return out;
}

function findNode(v: View, key: unknown, what: string): { slide: SlidePart; node: Node } {
  if (typeof key !== 'string' || key === '') throw new Reject('INVALID_INPUT', `${what}: give the element number (data-aic-key)`);
  for (const s of v.slides) {
    const n = nodes(s.html).find((x) => x.key === key);
    if (n) return { slide: s, node: n };
  }
  throw new Reject('TARGET_NOT_FOUND', `${what}: there is no element ${key}`);
}

/** 페이지를 id 로 찾는다. 요소 번호를 주면 그 요소가 든 페이지다. */
function findSlide(v: View, ref: unknown, what: string): SlidePart {
  if (typeof ref !== 'string' || ref === '') throw new Reject('INVALID_INPUT', `${what}: give a page id or an element number in it`);
  const s = v.slides.find((x) => x.id === ref);
  if (s) return s;
  return findNode(v, ref, what).slide;
}

const keysOf = (slides: SlidePart[]) => new Set(slides.flatMap((x) => nodes(x.html).map((n) => n.key)));
function nextNumber(keys: Iterable<string>, html = ''): number {
  let n = 0;
  for (const k of keys) { const m = /^e(\d+)$/.exec(k); if (m) n = Math.max(n, Number(m[1])); }
  for (const m of html.matchAll(/data-aic-key\s*=\s*["']?e(\d+)/g)) n = Math.max(n, Number(m[1]));
  return n + 1;
}

/** 발표 자료 전체의 파일 표(0.3.0, 코어 파일 계약). 이름마다 파일 id 와 그 이름을 지닌 페이지. */
function fileTable(v: View): Map<string, { file: string; slide: string }> {
  const out = new Map<string, { file: string; slide: string }>();
  for (const x of v.slides) for (const [k, file] of Object.entries(x.files)) if (!out.has(k)) out.set(k, { file, slide: x.id });
  return out;
}

/** 덧칠 중 이 HTML 에 남은 번호의 것만 둔다. */
const keepStyles = (styles: Styles, html: string): Styles => {
  const present = new Set(nodes(html).map((n) => n.key));
  return Object.fromEntries(Object.entries(styles).filter(([k]) => present.has(k)));
};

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

// --- 찾아 바꾸기(css.edit, slide.edit, rawdev 2026-12-09) ---
// 코어의 core.memo.edit 와 같은 SDK 함수를 쓴다(HTML 디자인의 css.edit, block.edit 와 같다). 고칠 곳은 차례대로 적용하고, all 이 없으면
// find 는 한 곳에만 맞아야 한다. 하나라도 실패하면 아무것도 바꾸지 않는다. 요약에는 바뀐 곳과 그 둘레만 적고 글 전체는 넣지 않는다.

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

/** "Page sl3: 2 edits: "...바뀐 곳..."; "...바뀐 곳..." (3 places)". */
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

function placeAfter(v: View, order: string[], slideId: string, input: Record<string, unknown>): string[] {
  const rest = order.filter((x) => x !== slideId);
  if (!('after' in input) || input.after === undefined) return [...rest, slideId];
  if (input.after === null) return [slideId, ...rest];
  const after = findSlide(v, input.after, 'after');
  if (after.id === slideId) throw new Reject('INVALID_INPUT', 'A page cannot be placed after itself');
  const at = rest.indexOf(after.id);
  return [...rest.slice(0, at + 1), slideId, ...rest.slice(at + 1)];
}

const pageNo = (v: View, id: string) => {
  const at = v.d.order.indexOf(id);
  return at >= 0 ? `page ${at + 1}` : 'not in the order';
};
const slideLabel = (s: SlidePart) => {
  const title = slideTitle(s.html);
  return title ? `"${short(title, 40)}"` : '(no title)';
};

/**
 * 페이지 하나를 새 HTML 로 바꾼다. slide.write 와 slide.edit 가 같이 쓴다. 있던 번호는 지키고, 번호가 없거나 다른 페이지의 번호와 겹치는
 * 요소에는 새 번호를 붙인다. 덧칠은 남은 번호의 것만 둔다.
 */
function rewriteSlide(w: Working, x: SlidePart, html: string, files: Record<string, string>): { change: Change; html: string; keys: string[] } {
  const keyed = assignKeys(html, keysOf(w.v.slides.filter((y) => y.id !== x.id)), nextNumber(keysOf(w.v.slides), html));
  const after: SlideV3 = { deck: w.v.deck.id, html: keyed.html, files, styles: keepStyles(x.styles, keyed.html) };
  return { change: { id: x.id, type: 'slide', after }, html: keyed.html, keys: keyed.keys };
}

/** 새 페이지 하나를 더한다. slide.write 와 slide.add 가 쓴다. */
function addSlide(w: Working, html: string, files: Record<string, string>, input: Record<string, unknown>, id: (k: number) => string): { changes: Change[]; sid: string; order: string[]; count: number } {
  const keyed = assignKeys(html, keysOf(w.v.slides), nextNumber(keysOf(w.v.slides), html));
  const sid = id(0);
  const order = placeAfter(w.v, w.v.d.order, sid, input);
  const changes: Change[] = [
    { id: sid, type: 'slide', prefix: 'sl', after: { deck: w.v.deck.id, html: keyed.html, files, styles: {} } satisfies SlideV3 },
    { id: w.v.deck.id, type: 'deck', after: { ...w.v.d, order } satisfies DeckV3 },
  ];
  return { changes, sid, order, count: keyed.keys.length };
}

/** 샘플의 기본 페이지들. 그림은 데이터 주소로 넣는다. */
const samplePages = (sample: Sample) => sample.start.map((k) => inlineAssets(layoutOf(sample, k)!.html, sample.assets, false));

const OPERATIONS: Record<string, Handler> = {
  'deck.write': (s, input, id, ctx) => {
    const w = working(s);
    const sample = typeof input.sample === 'string' ? sampleById(input.sample) : undefined;
    if (input.sample !== undefined && input.sample !== null && !sample) throw new Reject('TARGET_NOT_FOUND', `There is no built-in sample ${String(input.sample)}. Samples: ${SAMPLES.map((x) => x.id).join(', ')}`);
    const has = (k: string) => input[k] !== undefined && input[k] !== null;
    if (!sample && !['slides', 'html', 'css', 'title', 'lang', 'nav', 'reason'].some(has)) throw new Reject('INVALID_INPUT', 'Give at least one of sample, slides, html, css, title, lang, nav and reason');
    if ([sample, has('slides') || null, has('html') || null].filter(Boolean).length > 1) throw new Reject('INVALID_INPUT', 'Give the pages in only one of sample, slides and html');
    let pages: string[] | null = null;
    let css: string | null = has('css') ? textInput(input.css, 'css', ctx, MAX_CSS) : null;
    let title: string | null = has('title') ? textInput(input.title, 'title', ctx, 300).trim() : null;
    let lang: string | null = null;
    if (has('lang')) {
      if (typeof input.lang !== 'string' || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(input.lang)) throw new Reject('INVALID_INPUT', 'lang is a language tag such as ko or en');
      lang = input.lang;
    }
    if (has('nav') && typeof input.nav !== 'boolean') throw new Reject('INVALID_INPUT', 'nav is true or false');
    if (sample) {
      pages = samplePages(sample);
      css ??= inlineAssets(sample.css, sample.assets, true);
      title ??= slideTitle(pages[0]) || sample.title;
      lang ??= 'ko';
    }
    if (has('slides')) {
      if (!Array.isArray(input.slides)) throw new Reject('INVALID_INPUT', 'slides is a list of page HTML, one item per page');
      pages = (input.slides as unknown[]).map((x, i) => htmlInput(x, `slides[${i}]`, ctx));
    }
    if (has('html')) {
      // 문서 하나를 주면 body 의 맨 바깥 요소 하나가 페이지 하나다. head 의 style, title, lang 도 쓴다
      const doc = fromDocument(htmlInput(input.html, 'html', ctx));
      pages = splitBlocks(doc.body);
      if (doc.css !== null && css === null) css = doc.css;
      if (doc.title !== null && title === null) title = doc.title;
      if (doc.lang !== null && lang === null) lang = doc.lang;
    }
    if (pages !== null && pages.length === 0) throw new Reject('INVALID_INPUT', 'A deck needs at least one page');
    if (!w && pages === null) throw new Reject('INVALID_INPUT', 'There is no deck yet. Give the pages in sample, slides or html');
    const reason = has('reason') ? textInput(input.reason, 'reason', ctx, 1000).trim() : null;
    const deckId = w ? w.v.deck.id : id(0);
    const before: DeckV3 = w ? w.v.d : { v: 3, title: '', lang: 'en', css: '', nav: true, order: [], sample: null, reason: '' };
    const changes: Change[] = [];
    let order = before.order;
    if (pages !== null) {
      for (const x of w ? w.v.slides : []) changes.push({ id: x.id, type: 'slide', after: null });
      const taken = new Set<string>();
      let next = nextNumber([], pages.join('\n'));
      order = pages.map((_, i) => id(i + 1));
      pages.forEach((h, i) => {
        const keyed = assignKeys(h, taken, next);
        next = keyed.next;
        for (const k of keyed.keys) taken.add(k);
        changes.push({ id: order[i], type: 'slide', prefix: 'sl', after: { deck: deckId, html: keyed.html, files: {}, styles: {} } satisfies SlideV3 });
      });
    }
    const d: DeckV3 = {
      ...before,
      title: title ?? before.title,
      lang: lang ?? before.lang,
      css: css ?? before.css,
      nav: has('nav') ? (input.nav as boolean) : before.nav,
      order,
      sample: sample ? { id: sample.id, version: sample.version, title: sample.title } : pages !== null ? null : before.sample,
      reason: reason ?? before.reason,
    };
    changes.push(w ? { id: deckId, type: 'deck', after: d } : { id: deckId, type: 'deck', prefix: 'dk', after: d });
    const what = [
      sample ? `copied sample ${sample.id} (${sample.title}) version ${sample.version} in ${order.length} pages` : null,
      pages !== null && !sample ? `wrote ${order.length} page${order.length === 1 ? '' : 's'}` : null,
      has('css') ? `CSS ${css!.length} characters` : null,
      has('title') ? `title "${title}"` : null,
      has('lang') ? `lang ${lang}` : null,
      has('nav') ? `navigation bar ${d.nav ? 'on' : 'off'}` : null,
      reason !== null && reason !== '' ? `reason: ${reason}` : null,
    ].filter(Boolean).join(', ');
    return { changes: merge(w?.changes ?? [], changes), summary: `${w ? 'Deck' : 'Deck started'} (${deckId}): ${what}` };
  },
  // 0.1.x 의 이름. 샘플을 복사해 시작하는 것은 deck.write sample 과 같다
  'deck.start': (s, input, id, ctx) => {
    const existing = deckOf(s);
    if (existing) throw new Reject('INVALID_STATE', `There is only one deck. ${existing.id} already exists. Use deck.write to change it`);
    if (typeof input.sample !== 'string') throw new Reject('INVALID_INPUT', `Give a built-in sample id in sample: ${SAMPLES.map((x) => x.id).join(', ')}`);
    return OPERATIONS['deck.write'](s, { sample: input.sample, ...(input.reason !== undefined ? { reason: input.reason } : {}) }, id, ctx);
  },
  // 발표 자료 CSS 의 일부를 찾아 바꾼다. 찾기는 read_concept 에 발표 자료 id 를 주어 읽은 CSS 그대로에서 하고, 결과는 deck.write css 와
  // 같은 길(textInput, MAX_CSS)로 다시 읽는다. 페이지마다의 덧칠(style.set)은 그대로 둔다
  'css.edit': (s, input, _id, ctx) => {
    const w = working(s);
    if (!w) throw new Reject('INVALID_STATE', 'There is no deck. Start one with deck.write first');
    const deckId = w.v.deck.id;
    if (input.deck !== undefined && input.deck !== null && input.deck !== deckId) throw new Reject('TARGET_NOT_FOUND', `${String(input.deck)} is not the deck. The deck is ${deckId}`);
    const res = editsApplied(w.v.d.css, editsInput(input.edits), `Read the CSS again with read_concept (scope: "${deckId}")`);
    const css = textInput(res.text, 'The CSS after the edits', ctx, MAX_CSS);
    return {
      changes: merge(w.changes, [{ id: deckId, type: 'deck', after: { ...w.v.d, css } satisfies DeckV3 }]),
      summary: `${editSummary(`CSS of ${deckId}`, res.changes)}. CSS ${css.length} characters`,
    };
  },
  'slide.write': (s, input, id, ctx) => {
    const w = working(s);
    if (!w) throw new Reject('INVALID_STATE', 'There is no deck. Start one with deck.write first');
    const html = htmlInput(input.html, 'html', ctx);
    const files = filesInput(input.files);
    if (input.slide !== undefined && input.slide !== null) {
      const x = findSlide(w.v, input.slide, 'slide');
      const out = rewriteSlide(w, x, html, files ?? x.files);
      return { changes: merge(w.changes, [out.change]), summary: `Page ${x.id} (${pageNo(w.v, x.id)}) rewritten: ${out.keys.length} elements` };
    }
    const add = addSlide(w, html, files ?? {}, input, id);
    return { changes: merge(w.changes, add.changes), summary: `Page added (${add.sid}): page ${add.order.indexOf(add.sid) + 1} of ${add.order.length}, ${add.count} elements` };
  },
  // 페이지 하나의 일부를 찾아 바꾼다. 찾기는 read_concept 에 페이지 id 를 주어 읽은 HTML 그대로(data-aic-key 포함, 소스가 아니다)에서 하고,
  // 결과는 slide.write 와 같은 길(htmlInput, rewriteSlide)로 다시 읽는다. 그래서 번호와 덧칠을 지키는 것도 slide.write 와 같고, 파일 표는 그대로 둔다
  'slide.edit': (s, input, _id, ctx) => {
    const w = working(s);
    if (!w) throw new Reject('INVALID_STATE', 'There is no deck. Start one with deck.write first');
    const x = findSlide(w.v, input.slide, 'slide');
    const res = editsApplied(x.html, editsInput(input.edits), `Read the page HTML again with read_concept (scope: "${x.id}"), not the page source`);
    if (res.text.trim() === '') throw new Reject('INVALID_INPUT', `The edits leave page ${x.id} empty. To remove the page, use slide.remove. Nothing was changed`);
    const out = rewriteSlide(w, x, htmlInput(res.text, 'The page HTML after the edits', ctx), x.files);
    return { changes: merge(w.changes, [out.change]), summary: `${editSummary(`Page ${x.id} (${pageNo(w.v, x.id)})`, res.changes)}${newKeysNote(x.html, out.html)}` };
  },
  // 샘플의 구성 하나를 복사해 페이지를 더한다. 사람이 화면에서 페이지를 더할 때 쓴다
  'slide.add': (s, input, id) => {
    const w = working(s);
    if (!w) throw new Reject('INVALID_STATE', 'There is no deck. Start one with deck.write first');
    const sampleId = typeof input.sample === 'string' ? input.sample : w.v.d.sample?.id ?? SAMPLES[0].id;
    const sample = sampleById(sampleId);
    if (!sample) throw new Reject('TARGET_NOT_FOUND', `There is no built-in sample ${sampleId}. Samples: ${SAMPLES.map((x) => x.id).join(', ')}`);
    if (typeof input.layout !== 'string') throw new Reject('INVALID_INPUT', `Give a layout key in layout: ${sample.layouts.map((l) => `${l.key}(${l.title})`).join(', ')}`);
    const layout = layoutOf(sample, input.layout);
    if (!layout) throw new Reject('TARGET_NOT_FOUND', `There is no layout ${input.layout}. Layouts: ${sample.layouts.map((l) => `${l.key}(${l.title})`).join(', ')}`);
    const add = addSlide(w, inlineAssets(layout.html, sample.assets, false), {}, input, id);
    return { changes: merge(w.changes, add.changes), summary: `Page added (${add.sid}): copied the ${layout.title} layout of ${sample.id}, page ${add.order.indexOf(add.sid) + 1} of ${add.order.length}` };
  },
  'slide.remove': (s, input) => {
    const w = working(s);
    if (!w) throw new Reject('INVALID_STATE', 'There is no deck');
    const x = findSlide(w.v, input.slide, 'slide');
    if (w.v.d.order.length <= 1) throw new Reject('INVALID_STATE', 'The last remaining page cannot be removed');
    const order = w.v.d.order.filter((y) => y !== x.id);
    // 이 페이지로 가던 링크는 그대로 두고 알린다. 고칠지는 AI 가 정한다
    const pointing = elementViews(w.v).filter((e) => e.slide !== x.id && e.link?.href === `#${x.id}`).map((e) => `[${e.key}]`);
    return {
      changes: merge(w.changes, [{ id: x.id, type: 'slide', after: null }, { id: w.v.deck.id, type: 'deck', after: { ...w.v.d, order } satisfies DeckV3 }]),
      summary: `Page removed (${x.id}, ${slideLabel(x)}, ${pageNo(w.v, x.id)}). ${order.length} pages left${pointing.length ? `. Links ${pointing.join(', ')} still point to the removed page` : ''}`,
    };
  },
  'slide.move': (s, input) => {
    const w = working(s);
    if (!w) throw new Reject('INVALID_STATE', 'There is no deck');
    const x = findSlide(w.v, input.slide, 'slide');
    if (!('after' in input)) throw new Reject('INVALID_INPUT', 'Give the page that comes before it in after (a page id or an element number). Use null for the front');
    const order = placeAfter(w.v, w.v.d.order, x.id, input);
    const from = w.v.d.order.indexOf(x.id) + 1;
    const to = order.indexOf(x.id) + 1;
    return {
      changes: merge(w.changes, [{ id: w.v.deck.id, type: 'deck', after: { ...w.v.d, order } satisfies DeckV3 }]),
      summary: from === to ? `Page ${x.id}: the order is unchanged (page ${to})` : `Moved page ${x.id} (${slideLabel(x)}) from page ${from} to page ${to}`,
    };
  },
  'element.write': (s, input, _id, ctx) => {
    const w = working(s);
    if (!w) throw new Reject('INVALID_STATE', 'There is no deck');
    const { slide, node } = findNode(w.v, input.element, 'element');
    const html = htmlInput(input.html, 'html', ctx, true);
    // 바꾸는 요소 안의 번호는 다시 써도 된다. 나머지 번호와는 겹치지 않게 한다
    const inside = new Set(nodes(slide.html.slice(node.start, node.end)).map((n) => n.key));
    const taken = new Set([...keysOf(w.v.slides)].filter((k) => !inside.has(k)));
    const keyed = assignKeys(html, taken, nextNumber(keysOf(w.v.slides), html), node.key);
    const next = slide.html.slice(0, node.start) + keyed.html + slide.html.slice(node.end);
    const after: SlideV3 = { deck: w.v.deck.id, html: next, files: slide.files, styles: keepStyles(slide.styles, next) };
    return { changes: merge(w.changes, [{ id: slide.id, type: 'slide', after }]), summary: html.trim() === '' ? `Element ${node.key} (${node.tag}) removed from ${pageNo(w.v, slide.id)}` : `Element ${node.key} on ${pageNo(w.v, slide.id)} rewritten: ${keyed.keys.length} elements` };
  },
  'text.set': (s, input, _id, ctx) => {
    const w = working(s);
    if (!w) throw new Reject('INVALID_STATE', 'There is no deck');
    const { slide, node } = findNode(w.v, input.element, 'element');
    if (!node.leaf) throw new Reject('INVALID_INPUT', `Element ${node.key} (${node.tag}) has other elements inside. Use element.write to change it`);
    const text = textInput(input.text, 'text', ctx);
    const before = textOf(slide.html.slice(node.inner[0], node.inner[1]));
    const next = slide.html.slice(0, node.inner[0]) + escapeText(text) + slide.html.slice(node.inner[1]);
    const after: SlideV3 = { deck: w.v.deck.id, html: next, files: slide.files, styles: slide.styles };
    return { changes: merge(w.changes, [{ id: slide.id, type: 'slide', after }]), summary: before === text.trim() ? `Element ${node.key} text: no change` : `${pageNo(w.v, slide.id)} element ${node.key} (${node.tag}) text "${short(before, 60)}" to "${short(text.trim(), 60)}"` };
  },
  'style.set': (s, input) => {
    const w = working(s);
    if (!w) throw new Reject('INVALID_STATE', 'There is no deck');
    const { slide, node } = findNode(w.v, input.element, 'element');
    if (typeof input.property !== 'string' || !/^-{0,2}[a-zA-Z][a-zA-Z0-9-]*$/.test(input.property.trim())) throw new Reject('INVALID_INPUT', 'Give a CSS property name in property');
    const property = input.property.trim().toLowerCase();
    if (typeof input.value !== 'string') throw new Reject('INVALID_INPUT', 'value is text. To remove this change, give empty text');
    if (input.media !== undefined && input.media !== null && input.media !== 'all') throw new Reject('INVALID_INPUT', 'Slide pages are fixed at 1920×1080, so there is no media');
    const value = input.value.trim();
    // 선언 하나 밖으로 나가는 글자만 막는다. 무슨 값을 쓰는지는 막지 않는다
    if (value.length > 2000 || /[;{}<]/.test(value)) throw new Reject('INVALID_INPUT', `The value "${short(value, 60)}" leaves the declaration (it has ; { } or <). Put longer CSS in the deck CSS with css.edit`);
    const state = oneOf(input.state, STATES, 'state', 'none');
    const styles: Styles = JSON.parse(JSON.stringify(slide.styles));
    const decl = ((styles[node.key] ??= {})[state] ??= {});
    const before = decl[property];
    if (value === '') delete decl[property];
    else decl[property] = value;
    if (Object.keys(decl).length === 0) delete styles[node.key]![state];
    if (Object.keys(styles[node.key]!).length === 0) delete styles[node.key];
    const where = `${pageNo(w.v, slide.id)} ${node.key} (${node.tag})${STATE_WORD[state]}`;
    const summary = value === ''
      ? before === undefined ? `${where} ${property}: no change to remove` : `${where} ${property}: change removed`
      : `${where} ${property}: ${before ?? 'deck CSS'} to ${value}`;
    return { changes: merge(w.changes, [{ id: slide.id, type: 'slide', after: { deck: w.v.deck.id, html: slide.html, files: slide.files, styles } satisfies SlideV3 }]), summary };
  },
  // 사람이 화면에서 고른 파일(pickFile)을 발표 자료에 둔다. 그림이면 img 를 넣고, 아니면 표에만 두고 쓰는 것은 AI 가 정한다
  'file.add': (s, input, _id, ctx) => {
    const w = working(s);
    if (!w) throw new Reject('INVALID_STATE', 'There is no deck. Start one with deck.write first');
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
    let slide: SlidePart;
    let html: string;
    let where: string;
    if (input.element !== undefined && input.element !== null) {
      const found = findNode(w.v, input.element, 'element');
      slide = found.slide;
      const n = found.node;
      // 고른 요소가 비어 있는 틀(그림 자리로 둔 div, figure 등)이면 그 안에 넣고 틀을 채운다. 뒤에 붙이면 틀이 페이지를
      // 채우고 있을 때 그림이 페이지 아래로 밀려 보이지 않는다(코어 세션의 실제 시험, html-slides.md 18절)
      // 규칙과 채우는 그림은 HTML 디자인과 같은 files.ts 의 것을 쓴다(0.4.4)
      const inside = Boolean(tag) && isEmptyHolder(slide.html, n);
      if (inside) {
        html = slide.html.slice(0, n.inner[0]) + fillingImage(tag) + slide.html.slice(n.inner[1]);
        where = `inside element ${n.key} (${n.tag}), which was empty, on ${pageNo(w.v, slide.id)}. The picture fills that box and keeps its proportions`;
      } else {
        html = tag ? slide.html.slice(0, n.end) + tag + slide.html.slice(n.end) : slide.html;
        where = tag ? `after element ${n.key} on ${pageNo(w.v, slide.id)}` : `on ${pageNo(w.v, slide.id)}`;
      }
    } else {
      slide = input.slide !== undefined && input.slide !== null ? findSlide(w.v, input.slide, 'slide') : w.v.slides[w.v.slides.length - 1];
      html = tag ? `${slide.html}\n${tag}` : slide.html;
      where = tag ? `at the end of ${pageNo(w.v, slide.id)}` : `on ${pageNo(w.v, slide.id)}`;
    }
    const keyed = assignKeys(html, keysOf(w.v.slides.filter((x) => x.id !== slide.id)), nextNumber(keysOf(w.v.slides), html));
    const after: SlideV3 = { deck: w.v.deck.id, html: keyed.html, files: { ...slide.files, [name]: input.file }, styles: slide.styles };
    return { changes: merge(w.changes, [{ id: slide.id, type: 'slide', after }]), summary: `File ${input.file}${fileName ? ` ("${fileName}")` : ''} added as asset:${name} ${where}${tag ? '' : '. Use it in the HTML with asset:' + name}` };
  },
  // 파일을 발표 자료에서 뺀다. 표에서 지우고 그 파일을 가리키는 img 도 뺀다. 큰 파일의 원본을 지울지는 코어가 사람에게 묻는다
  'file.remove': (s, input) => {
    const w = working(s);
    if (!w) throw new Reject('INVALID_STATE', 'There is no deck');
    if (typeof input.name !== 'string' || !fileTable(w.v).has(input.name)) throw new Reject('TARGET_NOT_FOUND', `There is no file named ${String(input.name)}. Files: ${[...fileTable(w.v).keys()].join(', ') || 'none'}`);
    const name = input.name;
    const changes: Change[] = [];
    for (const x of w.v.slides) {
      const html = removeImages(x.html, name);
      if (!(name in x.files) && html === x.html) continue;
      const files = { ...x.files };
      delete files[name];
      changes.push({ id: x.id, type: 'slide', after: { deck: w.v.deck.id, html, files, styles: keepStyles(x.styles, html) } satisfies SlideV3 });
    }
    const left = w.v.slides.some((x) => assetNames(removeImages(x.html, name)).includes(name)) || w.v.d.css.includes(`asset:${name}`);
    return { changes: merge(w.changes, changes), summary: `File asset:${name} removed${left ? `. Other places still use asset:${name} (CSS or other tags); change them too` : ''}` };
  },
  // 링크가 갈 페이지. 차례 낱말(next, prev, first, last)은 그때의 차례로 풀고, 페이지 id 는 차례가 바뀌어도 그 페이지로 간다
  'link.set': (s, input) => {
    const w = working(s);
    if (!w) throw new Reject('INVALID_STATE', 'There is no deck');
    const { slide, node } = findNode(w.v, input.element, 'element');
    if (node.tag !== 'a') throw new Reject('INVALID_INPUT', `Element ${node.key} is a ${node.tag}, not a link (a). Use element.write to change it`);
    if (typeof input.target !== 'string' || input.target === '') throw new Reject('INVALID_INPUT', `target is ${LINK_WORDS.join(', ')} or a page id`);
    const target = input.target;
    if (!isLinkWord(target) && !w.v.d.order.includes(target)) throw new Reject('TARGET_NOT_FOUND', `${target} is not a page in this deck`);
    const open = slide.html.slice(node.start, node.inner[0]);
    const was = hrefOf(open);
    const tag = was === null ? open.replace(/^<a\b/i, `<a href="#${target}"`) : open.replace(/\shref\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+)/i, ` href="#${target}"`);
    const next = slide.html.slice(0, node.start) + tag + slide.html.slice(node.inner[0]);
    const word = (t: string) => LINK_WORD[t] ?? `${t} (${pageNo(w.v, t)})`;
    return {
      changes: merge(w.changes, [{ id: slide.id, type: 'slide', after: { deck: w.v.deck.id, html: next, files: slide.files, styles: slide.styles } satisfies SlideV3 }]),
      summary: was === `#${target}` ? `Link ${node.key}: no change` : `${pageNo(w.v, slide.id)} link ${node.key} now goes to ${word(target)}${was ? ` (was ${was})` : ''}`,
    };
  },
};

// --- 페이지 길이(8절) ---

const metaOf = (v: View, extra = '') => `${PACKAGE_ID} ${VERSION}; deck ${v.deck.id}${v.d.sample ? `; sample ${v.d.sample.id}@${v.d.sample.version}` : ''}${extra}`;

function pageLengths(v: View): Array<{ id: string; length: number; aiakiv: boolean }> {
  return v.slides.map((x) => {
    const length = pageSource(v.d, x, slideTitle(x.html) || v.d.title, metaOf(v, `; slide ${x.id}`)).length;
    return { id: x.id, length, aiakiv: length <= AIAKIV_MAX };
  });
}

// --- 검사 ---

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const decks = all(candidate, 'deck');
  if (decks.length > 1) err(decks.map((p) => p.id).find((x) => changed.includes(x)) ?? decks[1].id, 'second_deck', `There is only one deck: ${decks.map((p) => p.id).join(', ')}`);
  for (const deck of decks) {
    const order = (deck.content as { order: string[] }).order;
    const slides = all(candidate, 'slide').filter((r) => (r.content as { deck: string }).deck === deck.id);
    const touched = changed.includes(deck.id) || slides.some((x) => changed.includes(x.id));
    if (!touched) continue;
    if (new Set(order).size !== order.length) err(deck.id, 'duplicate_slide', 'The same page appears twice in the order');
    for (const id of order) if (candidate.records[id]?.type !== 'slide') err(deck.id, 'dangling_ref', `${id} in the order is not a page`);
    if (order.length === 0) err(deck.id, 'empty_deck', 'There are no pages');
    for (const x of slides) if (changed.includes(x.id) && !order.includes(x.id)) err(x.id, 'orphan_slide', `${x.id} is not in the order`);
    if (!isV3(deck)) continue;
    // 요소 번호는 발표 자료 안에서 하나다. 둘이 동시에 새 번호를 만들면 여기서 걸린다
    const seen = new Map<string, string>();
    for (const x of slides.sort(byIdNumber)) {
      for (const n of nodes(sv(x).html)) {
        const was = seen.get(n.key);
        if (was && (changed.includes(x.id) || changed.includes(was))) err(x.id, 'duplicate_key', `Element number ${n.key} is in both ${was} and ${x.id}`);
        seen.set(n.key, x.id);
      }
    }
  }
  const names = new Map<string, { file: string; slide: string }>();
  for (const r of all(candidate, 'slide').sort(byIdNumber)) {
    for (const [k, file] of Object.entries((r.content as { files?: Record<string, string> }).files ?? {})) {
      const was = names.get(k);
      if (was && was.file !== file && (changed.includes(r.id) || changed.includes(was.slide))) err(r.id, 'file_name_conflict', `The file name ${k} points to ${was.file} on ${was.slide} and to ${file} on ${r.id}`);
      if (!was) names.set(k, { file, slide: r.id });
    }
  }
  for (const r of all(candidate, 'slide')) if (changed.includes(r.id) && candidate.records[(r.content as { deck: string }).deck]?.type !== 'deck') err(r.id, 'dangling_ref', `The deck ${(r.content as { deck: string }).deck} that ${r.id} points to does not exist`);
  return out;
}

function refsOf(r: RecordValue): ContentRef[] {
  if (r.type === 'slide') return [{ from: r.id, to: (r.content as { deck: string }).deck, kind: 'deck' }];
  if (r.type === 'element') return [{ from: r.id, to: (r.content as LegacyElement).slide, kind: 'slide' }];
  return [];
}

// --- AI 가 읽는 글 ---

function styleLines(styles: Styles, key: string): string[] {
  const out: string[] = [];
  for (const state of STATES) {
    const decl = styles[key]?.[state];
    if (decl) for (const p of Object.keys(decl).sort()) out.push(`${state === 'none' ? 'normal' : STATE_WORD[state].trim()} ${p}: ${decl[p]}`);
  }
  return out;
}

const MAX_OUTLINE = 600;

function conceptText(s: S, ids: string[] | null, mine: PendingChange[]): string {
  const starred = new Set(mine.flatMap((m) => m.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star = (id: string) => (starred.has(id) ? ' *' : '');
  const catalog = SAMPLES.map((x) => `- ${x.id} (${x.title}) version ${x.version}: ${x.about} Layouts: ${x.layouts.map((l) => `${l.key}(${l.title})`).join(', ')}`);
  const v = viewOf(s);
  if (!v) {
    return [
      'There is no deck yet. Write the pages yourself with deck.write slides (one HTML per page), css, title and lang, or copy a built-in sample with deck.write sample when the person picks one. The samples are only references.',
      ...catalog,
    ].join('\n');
  }
  const lengths = new Map(pageLengths(v).map((x) => [x.id, x]));
  const lines = [
    `Deck (${v.deck.id})${star(v.deck.id)}: title "${v.d.title}", lang ${v.d.lang}${v.d.sample ? `, started from sample ${v.d.sample.id} (${v.d.sample.title}) version ${v.d.sample.version}` : ''}`,
    ...(v.d.reason ? [`Reason: ${v.d.reason}`] : []),
    `Pages are fixed at ${SLIDE_W}×${SLIDE_H} CSS px and scale to fit the window. Each page is drawn inside <section class="aic-slide">. ${v.d.nav ? 'A navigation bar with previous, page number and next is added to every page (turn it off with deck.write nav false).' : 'The navigation bar is off.'} Links to #next, #prev, #first and #last go to that page in the current order, and #<page id> goes to that page.`,
    `${v.slides.length} pages. A page whose source is ${AIAKIV_MAX} characters or fewer can be saved to AiAkiv.`,
    ...(v.legacy ? ['This deck was made by an older version. It moves to the new shape with your first change. Element numbers stay the same.'] : []),
  ];
  if (ids) {
    for (const id of ids) {
      if (id === v.deck.id) {
        lines.push('', `CSS of the deck (${v.d.css.length} characters):`, v.d.css);
        continue;
      }
      const x = v.slides.find((y) => y.id === id)!;
      lines.push('', `Page ${v.d.order.indexOf(x.id) + 1} (${x.id})${star(x.id)} HTML:`, x.html);
      const st = Object.keys(x.styles).flatMap((k) => styleLines(x.styles, k).map((y) => `${k}: ${y}`));
      if (st.length) lines.push('', 'Style changes (style.set):', ...st);
      const files = Object.entries(x.files);
      if (files.length) lines.push('Files on this page:', ...files.flatMap(([k, f]) => [`- ${fileLine(k, f, s.files?.[f])}`, ...(fileText(s.files?.[f], 20000) ? [fileText(s.files?.[f], 20000)!] : [])]));
    }
    // 페이지 하나로 좁혀 읽으면 그 페이지의 소스를 붙인다(8절). AiAkiv 에 저장할 때 이것을 쓴다
    const one = ids.length === 1 ? v.slides.find((y) => y.id === ids[0]) : undefined;
    if (one) lines.push('', `Source of ${one.id} (${lengths.get(one.id)?.length ?? 0} characters)`, '```html', pageSource(v.d, one, slideTitle(one.html) || v.d.title, metaOf(v, `; slide ${one.id}`)), '```');
    return lines.join('\n');
  }
  lines.push('', `Pages in order. The deck CSS is ${v.d.css.length} characters. Give a page id in scope to read its full HTML and source, and the deck id to read the CSS.`);
  let count = 0;
  v.slides.forEach((x, i) => {
    const len = lengths.get(x.id);
    lines.push('', `Page ${i + 1} (${x.id})${star(x.id)}: ${slideLabel(x)}, source ${len?.length ?? 0} characters, ${len?.aiakiv ? 'can be saved to AiAkiv' : `cannot use AiAkiv (over ${AIAKIV_MAX} characters)`}`);
    for (const n of nodes(x.html)) {
      count += 1;
      if (count > MAX_OUTLINE) continue;
      const words = n.leaf ? textOf(x.html.slice(n.inner[0], n.inner[1])) : '';
      const href = n.tag === 'a' ? hrefOf(x.html.slice(n.start, n.inner[0])) : null;
      const link = href && href.startsWith('#') ? ` link ${href}${isLinkWord(href.slice(1)) ? ` (${LINK_WORD[href.slice(1)]}, now ${resolveTarget(href.slice(1), v.d.order, x.id)})` : ''}` : href ? ` link ${href}` : '';
      lines.push(`${'  '.repeat(n.depth + 1)}- ${n.tag} [${n.key}]${words ? ` "${short(words, 60)}"` : ''}${link}`);
      for (const st of styleLines(x.styles, n.key)) lines.push(`${'  '.repeat(n.depth + 2)}style ${st}`);
    }
  });
  if (count > MAX_OUTLINE) lines.push(`(${count - MAX_OUTLINE} more elements are not listed. Read a page in scope to see them.)`);
  lines.push(...screenLines(v.slides, short));
  const table = fileTable(v);
  if (table.size) {
    lines.push('', 'Files the person added (the HTML and CSS point to a file with asset:name; you cannot open the files, this is what is known about them):');
    for (const [k, x] of table) {
      const used = v.slides.filter((y) => y.html.includes(`asset:${k}`)).map((y) => y.id);
      lines.push(`- ${fileLine(k, x.file, s.files?.[x.file])}. ${used.length ? `Used on ${used.join(', ')}` : v.d.css.includes(`asset:${k}`) ? 'Used in the CSS' : 'Not used in the HTML yet'}`);
      const text = fileText(s.files?.[x.file], 2000);
      if (text) lines.push(`  ${text.replace(/\n/g, '\n  ')}`);
    }
    lines.push('Put a picture where it can not run anything: <img src="asset:name"> or CSS url(asset:name). Give width and height (or a CSS size) from the original size so the layout is the same in the saved file.');
  }
  lines.push(
    '',
    'Built-in samples you can use as a reference (slide.add copies one of their layouts as a new page)',
    ...catalog,
    '',
    'Element position, size, line count and spacing are known only after the screen draws them. What the person points to on the screen, with the measurements at that time, comes as a selection (CSS px on the 1920×1080 page).',
  );
  return lines.join('\n');
}

function scopeIds(s: S, scope: Scope | null): string[] | null {
  const ids = scope?.targets ?? (scope?.target !== undefined ? [scope.target] : null);
  if (ids === null) return null;
  const v = viewOf(s);
  if (!v) throw new Reject('INVALID_STATE', 'There is no deck to read');
  for (const id of ids) {
    if (id !== v.deck.id && !v.slides.some((x) => x.id === id)) throw new Reject('TARGET_NOT_FOUND', `${id} is not a page or the deck. Pages: ${v.slides.map((x) => x.id).join(', ')}`);
  }
  return ids;
}

function catalogDoc(sample: Sample) {
  // 샘플을 미리 볼 때 쓰는 문서. 작업 record 가 아니므로 id 는 구성 키로 만든다
  const order = sample.start.map((k) => `${sample.id}-${k}`);
  const d: DeckV3 = { v: 3, title: sample.title, lang: 'ko', css: inlineAssets(sample.css, sample.assets, true), nav: true, order, sample: null, reason: '' };
  return deckBody(d, samplePages(sample).map((html, i) => ({ id: order[i], html, styles: {}, files: {} })));
}

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const ids = scopeIds(s, scope);
  const v = viewOf(s);
  const lengths = v ? new Map(pageLengths(v).map((x) => [x.id, x])) : new Map<string, { length: number; aiakiv: boolean }>();
  const els = v ? elementViews(v) : [];
  return {
    text: conceptText(s, ids, mine),
    scopeLabel: ids ? `Read ${ids.join(', ')}` : 'Read the outline',
    // 화면은 이것으로 그린다. current 는 저장하는 파일과 같은 함수(deckBody)에서 나온다
    json: {
      package: { id: PACKAGE_ID, version: VERSION },
      size: { width: SLIDE_W, height: SLIDE_H },
      aiakivMax: AIAKIV_MAX,
      runtime: DECK_RUNTIME,
      deck: v ? { id: v.deck.id, title: v.d.title, lang: v.d.lang, sample: v.d.sample, reason: v.d.reason, order: v.slides.map((x) => x.id), nav: v.d.nav, legacy: v.legacy } : null,
      current: v ? deckBody(v.d, v.slides) : null,
      slides: v ? v.slides.map((x, i) => ({
        id: x.id,
        number: i + 1,
        title: slideTitle(x.html),
        length: lengths.get(x.id)?.length ?? 0,
        aiakiv: lengths.get(x.id)?.aiakiv ?? false,
        elements: els.filter((e) => e.slide === x.id),
      })) : [],
      files: v ? [...fileTable(v)].map(([name, x]) => ({ name, file: x.file, slide: x.slide, facts: s.files?.[x.file] ?? null })) : [],
      catalog: SAMPLES.map((x) => ({
        id: x.id,
        version: x.version,
        title: x.title,
        about: x.about,
        layouts: x.layouts.map((l) => ({ key: l.key, title: l.title })),
        start: x.start,
        doc: catalogDoc(x),
      })),
    },
    ...(ids ? { records: ids } : {}),
  };
}

// --- 선택 설명 ---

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
  /** 화면이 페이지를 줄이거나 키운 배율. */
  scale?: number;
}
export interface Gap {
  a: string;
  b: string;
  direction: 'vertical' | 'horizontal';
  px: number;
}
/**
 * 화면이 만드는 선택 내용. 호스트는 뜻을 읽지 않고 보관한다. 좌표는 페이지 기준 CSS px 이고, 요소는 번호(data-aic-key)로 가리킨다.
 * 0.5.0 부터 kind 'elements' 는 사람이 Shift 나 Ctrl 을 누른 채 한 페이지에서 함께 고른 요소들이다(html-slides.md 20절). elements 는 고른 차례이고
 * paths 는 요소마다 감싼 요소들(안쪽에서 바깥으로, element 의 path 와 같은 모양)이다.
 */
export interface SlidesSelection {
  format: typeof SELECTION_FORMAT;
  deck: string;
  slide: string;
  number: number;
  sample?: { id: string; version: string } | null;
  plugin: string;
  renderer: string;
  rev: string;
  viewport: Viewport;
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
export interface Remeasure {
  rev: string;
  slide: string;
  viewport: Viewport;
  renderer: string;
  measured: Record<string, Box>;
  gap?: Gap | null;
  missing?: string[];
}

const px = (n: number) => `${Math.round(n * 10) / 10}`;
const boxText = (b: Box | undefined) => (b ? `x ${px(b.x)}, y ${px(b.y)}, ${px(b.width)}×${px(b.height)}${b.lines ? `, ${b.lines} line${b.lines === 1 ? '' : 's'}` : ''}${b.fontSize ? `, font ${b.fontSize}` : ''}` : 'no measurement');
const scaleText = (v: Viewport) => (typeof v.scale === 'number' ? `, screen scale ${Math.round(v.scale * 1000) / 10}%` : '');
const gapText = (g: Gap, labels: (id: string) => string) =>
  `${g.direction === 'vertical' ? 'vertical' : 'horizontal'} gap between ${labels(g.a)} and ${labels(g.b)}: ${px(g.px)} CSS px`;

/** 여러 요소 선택의 목록. 비어 있지 않은 글 목록이어야 한다. */
const isIdList = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((k) => typeof k === 'string');

function isSelection(v: unknown): v is SlidesSelection {
  const x = v as SlidesSelection;
  return typeof x === 'object' && x !== null && x.format === SELECTION_FORMAT && (x.kind === 'element' || x.kind === 'area' || (x.kind === 'elements' && isIdList(x.elements))) && typeof x.rev === 'string' && typeof x.slide === 'string' && typeof x.viewport === 'object';
}

function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT'; summary: string } {
  if (!isSelection(input?.selection)) return { error: 'INVALID_INPUT', summary: `The selection format is not ${SELECTION_FORMAT}` };
  const sel = input.selection;
  const v = viewOf(s);
  const order = v ? v.slides.map((x) => x.id) : [];
  const nowViews = v ? new Map(elementViews(v).map((e) => [e.id, e])) : new Map<string, ElementView>();
  const gone = new Set<string>();
  const name = (id: string) => {
    const e = nowViews.get(id);
    if (e) return `[${id}] ${e.label}`;
    gone.add(id);
    return `[${id}] ${sel.labels[id] ?? 'unknown element'} (gone now)`;
  };
  const lines: string[] = [];
  const at = order.indexOf(sel.slide);
  const slideNow = at >= 0;
  const pageNow = !slideNow ? 'a page that no longer exists' : at + 1 === sel.number ? `page ${sel.number}` : `page ${sel.number} then, page ${at + 1} now`;
  if (!slideNow) gone.add(sel.slide);
  lines.push(`At selection: base ${sel.rev}, page ${sel.slide} (${pageNow}), page ${sel.viewport.width}×${sel.viewport.height}${scaleText(sel.viewport)}, ${sel.renderer}`);
  const targets: string[] = [];
  if (sel.kind === 'element' && sel.element) {
    const id = sel.element;
    targets.push(id);
    const was = sel.texts[id];
    lines.push(`Pointed element: ${name(id)}${was !== undefined ? `, text at that time "${short(was, 120)}"` : ''}. ${boxText(sel.measured[id])}`);
    if (sel.path && sel.path.length > 1) lines.push(`Wrapping elements (inside to outside): ${sel.path.slice(1).map(name).join(', ')}`);
    const e = nowViews.get(id);
    if (e) {
      if (e.slide !== sel.slide) lines.push(`The element is now on page ${order.indexOf(e.slide) + 1} (${e.slide}).`);
      lines.push(`Read page ${e.slide} in scope to see its HTML.`);
      const sibs = [...nowViews.values()].filter((x) => x.parent === e.parent && x.slide === e.slide);
      const i = sibs.findIndex((x) => x.id === id);
      const near = [sibs[i - 1], sibs[i + 1]].filter(Boolean).map((x) => name(x!.id));
      if (near.length) lines.push(`Neighbors: ${near.join(', ')}`);
      const now = e.original;
      if (now !== null && was !== undefined && now !== was) lines.push(`Text now: "${short(now, 120)}"`);
      if (e.link) lines.push(`Link: href ${e.link.href}${e.link.resolved ? `, now goes to ${e.link.resolved}${order.includes(e.link.resolved) ? ` (page ${order.indexOf(e.link.resolved) + 1})` : ' (not a page)'}` : ''}. Change the target with link.set`);
      if (now) {
        const twins = [...nowViews.values()].filter((x) => x.id !== id && x.original === now);
        if (twins.length) lines.push(`Other elements with the same text: ${twins.map((x) => name(x.id)).join(', ')}. To change only this element, send the operation to ${id} only`);
      }
    }
  } else if (sel.kind === 'elements' && sel.elements) {
    // 한 페이지에서 함께 고른 요소들(0.5.0, html-slides.md 20절). 고른 차례로 적고, 요소마다 당시 글과 잰 값을 붙인다.
    // 고른 뒤 다른 페이지로 옮겨진 요소만 지금 있는 페이지를 적는다
    const ids = [...new Set(sel.elements)];
    targets.push(...ids);
    lines.push(`Picked elements (${ids.length}, in the order picked):`);
    for (const id of ids) {
      const was = sel.texts[id];
      const e = nowViews.get(id);
      const now = e?.original ?? null;
      lines.push(`  ${name(id)}${was !== undefined ? `, text at that time "${short(was, 120)}"` : ''}${now !== null && was !== undefined && now !== was ? `, text now "${short(now, 120)}"` : ''}. ${boxText(sel.measured[id])}${e && e.slide !== sel.slide ? `. Now on page ${order.indexOf(e.slide) + 1} (${e.slide})` : ''}`);
    }
    lines.push('The person picked these together. Apply the request to all of them unless the message names one.');
  } else if (sel.area) {
    const a = sel.area;
    lines.push(`Pointed area: x ${px(a.x)}, y ${px(a.y)}, ${px(a.width)}×${px(a.height)} (CSS px on the page)`);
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
  if (!r) lines.push('No redrawn values: the screen is closed, it has not drawn the new revision yet, or the person is looking at another page (waiting for measurement).');
  else {
    lines.push(`Redrawn values: base ${r.rev}, page ${r.viewport.width}×${r.viewport.height}${scaleText(r.viewport)}, ${r.renderer}`);
    if (typeof input.current === 'string' && input.current !== r.rev) lines.push(`These values are for base ${r.rev}. The screen has not redrawn the current base ${input.current} yet (waiting for measurement). Do not read the values below as the current look.`);
    if (sel.gap && r.gap) lines.push(`  ${gapText(r.gap, name)} (was ${px(sel.gap.px)})`);
    for (const k of Object.keys(r.measured)) lines.push(`  ${name(k)}: ${boxText(r.measured[k])} (was ${boxText(sel.measured[k])})`);
    for (const k of r.missing ?? []) lines.push(`  ${name(k)}: not on the redrawn screen`);
  }
  return { text: lines.join('\n'), targets, gone: [...gone] };
}

// --- 출력 ---

function renderOutput(s: S, req: { format?: string; revision?: string }) {
  if ((req?.format ?? 'html') !== 'html') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: 'The only output format in this version is html' };
  const v = viewOf(s);
  if (!v) return { error: 'INVALID_STATE' as const, summary: 'There is no deck. Start one with deck.write first' };
  const body = deckBody(v.d, v.slides);
  const meta = metaOf(v, req?.revision ? `; revision ${req.revision}` : '');
  const table = Object.fromEntries([...fileTable(v)].map(([k, x]) => [k, x.file]));
  // 샘플을 복사해 시작했으면 샘플 id, 아니면 제목이 파일 이름이다
  const base = (v.d.sample ? v.d.sample.id : v.d.title || 'slides').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'slides';
  // 다른 화면의 표시가 있으면 그 자리를 함께 낸다(22절). 코어가 그 화면을 그려 page 로 엮고, content 는 엮지 않는 코어가 저장하는 쪽이다.
  // 엮은 파일에서는 이동 줄과 키도 빌드 때 만든 고정 스크립트(deck-source.js)가 한다. AI 가 쓴 스크립트는 빠진다
  const composed = composeDeck(v.d, v.slides);
  return {
    ok: true as const,
    mediaType: 'text/html; charset=utf-8',
    fileName: `${base}-slides.html`,
    content: documentHtml(v.d.title || 'Slides', body, meta, DECK_RUNTIME, v.d.lang),
    basis: { deck: v.deck.id, sample: v.d.sample, revision: req?.revision ?? null, pages: pageLengths(v) },
    // 파일은 코어가 저장할 때 원본을 data: 주소로 합친다(코어 파일 계약). 표에 없는 이름은 빠진 자료로 알린다
    assets: outputAssets(assetNames(body.html, body.css), table),
    ...(composed
      ? {
          screens: composed.screens,
          // 글꼴과 영상 파일도 data: 주소로 들어가므로 font-src 와 media-src 에 data: 를 더한다(그림은 SDK 의 CSP 가 이미 받는다)
          page: {
            title: v.d.title || 'Slides',
            lang: v.d.lang,
            meta,
            css: composed.css,
            csp: { 'font-src': ['data:'], 'media-src': ['data:'] },
            body: composed.body,
            script: DECK_SCRIPT,
            hash: DECK_SCRIPT_SHA256,
          },
        }
      : {}),
  };
}

// --- 내용 읽기(read_content, 코어 032 38절) ---

/**
 * 화면이 지금 보이는 것을 AI 에게 조각으로 준다. 페이지마다 보이는 글 한 조각과 그 페이지가 쓰는 파일의 조각을 차례대로 내고,
 * 끝에 CSS 가 쓰는 파일과 사람이 넣었지만 아직 쓰지 않은 파일을 낸다. view 의 slide 로 페이지 하나만 읽는다.
 * 사람이 화면에 두지 않은 것은 넣지 않는다. 파일 조각은 이 발표 자료의 표에 있는 파일만이다.
 */
function readContent(s: S, req: { revision?: string; view?: Record<string, unknown> }): { parts: ContentPart[] } {
  const v = viewOf(s);
  if (!v) return { parts: [{ type: 'text', text: 'There is no deck yet. The screen shows the built-in samples.' }] };
  const table = fileTable(v);
  const one = req?.view?.slide;
  const slides = one === undefined || one === null ? v.slides : [findSlide(v, one, 'view.slide')];
  const parts: ContentPart[] = [];
  const whole = slides.length === v.slides.length;
  if (whole) parts.push({ type: 'text', text: `Deck "${v.d.title}" (lang ${v.d.lang}), ${v.slides.length} page${v.slides.length === 1 ? '' : 's'} of ${SLIDE_W}×${SLIDE_H}. Read a page in read_concept scope to see its HTML.` });
  const used = new Set<string>();
  for (const x of slides) {
    const at = v.d.order.indexOf(x.id) + 1;
    parts.push(...unitParts(`Page ${at} of ${v.slides.length} (${x.id}), visible text:`, x.html, table, `page ${at}`));
    for (const name of assetNames(x.html)) used.add(name);
  }
  if (whole) parts.push(...restParts(v.d.css, used, table));
  return { parts };
}

// --- 데이터 넘기기(draft_plugin_exchange.md, plugin-guide.md 3.12절) ---
// 다른 화면의 그림(export_data 의 picture 로 내보낸 file 데이터)을 받는다. 그림마다 file.add 를 insert image 로 부른 것과 같다. 파일 id 는 코어가
// 이 화면의 작업 파일로 넣은 것이고, 미리보기에서는 자리를 맡은 id 와 그 사실이다. 같은 원본 화면에서 같은 열쇠의 그림을 다시 들이면(ctx.imported)
// 앞서 넣은 그림의 파일만 바꾸고 자리는 그대로 둔다. 데이터를 내보내지는 않는다. HTML 디자인의 importData 와 같은 모양이다.

interface ExFile {
  key: string;
  mediaType: string;
  bytes: number;
  name: string;
  width?: number;
  height?: number;
  file?: string;
}

/** 변경을 얹은 상태. 그림을 하나씩 넣을 때 다음 file.add 가 앞의 것을 보고, lengthNote 가 바뀐 뒤의 길이를 잰다. */
function applied(before: S, changes: Change[]): S {
  const after: S = { ...before, records: { ...before.records } };
  for (const c of changes) {
    if (c.after === null) delete after.records[c.id];
    else after.records[c.id] = { id: c.id, type: c.type, owner: before.records[c.id]?.owner ?? null, content: c.after };
  }
  return after;
}

const sentence = (t: string) => (/[.?!]$/.test(t) ? t : `${t}.`);

/**
 * 그림을 들인다. place 가 slide 면 그 페이지 끝에, element 면 그 요소 뒤(빈 틀이면 안)에 놓고, 없으면 file.add 처럼 마지막 페이지 끝에 놓는다.
 * 요소 뒤에 여럿을 놓으면 데이터의 차례를 지킨다. ids 는 그림의 열쇠마다 그것을 담은 페이지다.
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
  const first = working(s);
  if (!first) throw new Reject('INVALID_STATE', 'There is no deck. Start one with deck.write first');
  if (!first.v.slides.length) throw new Reject('INVALID_STATE', 'The deck has no pages. Add one with slide.write first');
  // at 이 이 발표 자료에 있는지 먼저 본다. 지시의 잘못이므로 INVALID_INPUT 으로 알린다
  const check = (find: () => unknown) => {
    try {
      find();
    } catch (e) {
      if (e instanceof Reject && e.code === 'TARGET_NOT_FOUND') throw new Reject('INVALID_INPUT', e.message);
      throw e;
    }
  };
  if (place?.mode === 'slide') check(() => findSlide(first.v, place.at, 'place.at'));
  else if (place?.mode === 'element') check(() => findNode(first.v, place.at, 'place.at'));
  else if (place) throw new Reject('INVALID_INPUT', `place.mode is slide or element. Got: ${String(place.mode)}`);
  const given = typeof opt.name === 'string' ? opt.name : undefined;
  const none = (k: number) => `$~${ctx.stepIndex}.${k}`;
  let state = s;
  let changes: Change[] = [];
  const summaries: string[] = [];
  const ids: Record<string, string> = {};
  let element = place?.mode === 'element' ? place.at : undefined;
  for (const f of files) {
    if (typeof f.file !== 'string') throw new Reject('INVALID_STATE', `Picture ${f.key} has no work file`);
    const w = working(state)!;
    const dims = f.width && f.height ? { width: f.width, height: f.height } : null;
    // 다시 들이기: 앞서 이 열쇠의 그림을 담은 페이지에서 그 asset 을 찾아 파일만 바꾼다. 같은 이름을 지닌 페이지 모두를 바꾼다(이름은 발표 자료에 하나다)
    const was = ctx.imported[f.key];
    const holder = was ? w.v.slides.find((x) => x.id === was) : undefined;
    const old = holder ? earlierAsset(holder.files, s.files, f.name, given) : null;
    if (holder && old) {
      const out: Change[] = [];
      for (const x of w.v.slides) {
        if (!(old in x.files)) continue;
        const html = dims ? resizeImages(x.html, old, dims.width, dims.height) : x.html;
        out.push({ id: x.id, type: 'slide', after: { deck: w.v.deck.id, html, files: { ...x.files, [old]: f.file }, styles: x.styles } satisfies SlideV3 });
      }
      const swapped = merge(w.changes, out);
      changes = merge(changes, swapped);
      state = applied(state, swapped);
      ids[f.key] = holder.id;
      summaries.push(`Picture ${f.file} ("${f.name}") replaced the earlier picture of asset:${old} (was ${holder.files[old]}) on ${pageNo(w.v, holder.id)}. It keeps its place`);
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
        ...(element !== undefined ? { element } : place?.mode === 'slide' ? { slide: place.at } : {}),
      },
      none,
      ctx,
    );
    changes = merge(changes, out.changes);
    state = applied(state, out.changes);
    summaries.push(out.summary);
    const x = viewOf(state)?.slides.find((y) => y.files[name] === f.file);
    if (x) ids[f.key] = x.id;
    // 요소 뒤에 여럿을 놓을 때 차례를 지킨다. 다음 그림은 방금 놓은 img 뒤다. 빈 틀 안에 넣었으면 그 틀 뒤다
    if (element !== undefined && x) {
      const img = imageNode(x.html, name);
      if (img && img.parent !== element) element = img.key;
    }
  }
  return { changes, summary: `${summaries.map(sentence).join(' ')}${lengthNote(s, { changes, summary: '' })}`, ids };
}

const FILE_IMPORT: ImportDeclaration = {
  shape: 'file',
  summary: 'Pictures, such as a picture another screen exported with picture. Each becomes an img with asset:name, the way file.add with insert image adds it. Without place each goes at the end of the last page. A picture with the same key imported again from the same screen replaces the file of the earlier picture and keeps its place',
  files: { mediaTypes: IMAGE_TYPES, max: MAX_IMPORT_FILES },
  place: {
    slide: { about: 'At the end of the page given in at (a page id, or an element number on it)', at: 'required' },
    element: { about: 'After the element given in at (an element number), or inside it when it is an empty box such as a div or figure', at: 'required' },
  },
  options: {
    alt: { type: 'text', about: 'Alt text of the img. The file name if left out' },
    name: { type: 'text', about: 'Asset name: lowercase letters, digits and -, up to 60 characters. Only when the data has one picture. Made from the file name if left out' },
    insert: { type: 'text', values: ['image', 'none'], about: 'image (the default here) adds an img; none only lists the file as asset:name for you to use in HTML or CSS' },
  },
  example: { place: { mode: 'slide', at: 'sl3' }, options: { alt: 'Mind map of the launch plan' } },
};

const AI_GUIDE = [
  'This screen shows a presentation deck that you write, and shares with you what the person points to on it. Pages are fixed at 1920×1080 CSS px. You write the HTML of each page, the CSS of the deck and any scripts yourself. The screen does not limit what you write.',
  'Start with deck.write: give slides (one HTML per page), css, title and lang. If the person picks one of the built-in samples, copy it with deck.write sample and change it from there. The samples are only references.',
  'Rewrite one page with slide.write and slide, add one with slide.write without slide, and remove or move one with slide.remove and slide.move. slide.add copies a layout of a built-in sample as a new page. Change one element with element.write, the text of an element that has no elements inside with text.set, one style under a state with style.set, and where a link goes with link.set.',
  'To change part of the deck CSS or of a page, use css.edit or slide.edit with find text copied exactly from a read (the page HTML, not its source); use deck.write css or slide.write only to rewrite the whole thing. You do not need to read again after an edit.',
  'The screen gives every element a number in data-aic-key. The numbers are unique in the deck. Keep them when you rewrite HTML, so the person and you keep pointing at the same elements. New elements get new numbers.',
  'A navigation bar with previous, page number and next is added to every page and follows the order. Turn it off with deck.write nav false if you make your own. Links to #next, #prev, #first and #last follow the current order, and #<page id> goes to that page even after pages move.',
  'The editing screen does not load anything from outside addresses (web fonts, outside pictures, videos, requests). They work in the saved file. Fonts and pictures that the person adds as files show on the editing screen too.',
  'A page whose source is 50,000 characters or fewer can be saved to AiAkiv. A longer page cannot use AiAkiv, but editing and saving the file are not blocked. When you narrow the read to one page id, the source of that page is attached.',
  'Element position, size and spacing are not in the concept text. What the person points to on the screen comes as a selection, with the measurements at that time and the values redrawn after the change. If there are no redrawn values, do not guess. Say that you are waiting for measurement.',
  'You learn about a selection when aic watch wakes you or from the current selection in read_concept, and you read it with read_selection.',
  'How to read this screen. To find what to change, use read_concept: it lists the pages in order with element numbers and short texts, and it is cheap, so read it before each change. Give a page id in scope to read its HTML and source, and the deck id to read the CSS. To learn what the deck says, or when the person talks about a picture or file they added, use read_content: it gives the visible text of each page in order and the pictures and files the person added (reduced by AIC). Pictures cost input in proportion to their size, so give view { slide } to read one page instead of reading the whole deck again after each change. There is no picture of the pages themselves; read_image does not work on this screen. For position, size and spacing, use the measurements in the selection (read_selection), and the screen warns the person when a picture is mostly outside the 1920×1080 page. The person judges the overall look on the screen.',
  'The person can add files of any kind on the screen. You cannot open them; the concept text lists each file with its name, kind, size and, for a text file, its text. Use a file with asset:name in <img src> or CSS url(). To use a file the person added on a page you write, keep its name in files of slide.write.',
  'A moving SVG picture (CSS @keyframes or SMIL) starts over each time its page shows, on the editing screen and in the saved file. This works for an SVG file used with <img src="asset:name"> and for an <svg> written in the page.',
  'Full screen presenting happens in the saved HTML file. Write what you put into the deck in the language the person uses, and set lang to match.',
  'To show another screen of this work on a page (a mind map, flowchart, table, sound effects, animation and so on), put an empty element where it goes with the instance id from list_instances, such as <div data-aic-screen="p3" style="width:1600px;height:760px"></div>, and give that element the size and place you want on the 1920×1080 page. The screen is drawn large enough to fill that element (a small mind map is enlarged, not left small in the middle), so give it the free area of the page, for example all the space under the title, with both a width and a height; without a height it takes the height its picture needs at that width, at most the page height. The editing screen shows a box there. When the deck is saved as an html file (save_output), AIC puts that screen into the box at the same revision, and it stays interactive (zoom, fold, play) when its page shows. Clicks inside the screen and the keys it uses (Space and Enter) stay in it and do not turn the page. Put each screen on one page; only the first place gets it. A screen with no picture (code viewer, process log), an html design or another html slides screen, and this deck itself cannot be put in. In a deck with screens, only the page navigation and the fixed scripts of those screens run: your scripts, event attributes such as onclick and outside addresses (web fonts, pictures, videos) do not work there, so use files the person added (asset:name) for pictures and fonts.',
  'Moving data: import_data takes a file, such as a picture another screen exported with export_data picture, and puts it on the page given in at (place slide) or after the element given in at (place element) as an img with asset:name; options alt, name and insert work as in file.add. Importing a picture from the same screen again replaces the earlier picture and keeps its place; to show it in a second place, use file.add with its file id. A picture moved this way is fixed at that moment; use data-aic-screen when the screen should be placed as it is at save time and stay interactive.',
].join(' ');

const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: 'HTML Slides',
  aiGuide: AI_GUIDE,
  markGuide: 'html and css are written as they are, and so are find and replace in css.edit and slide.edit. text in text.set is plain text.',
  views: [{ summary: 'Read one page of the deck in read_content', input: { slide: 'Page id (sl number) or an element number on it' }, example: { slide: 'sl3' } }],
  data: { imports: [FILE_IMPORT] },
  operations: [
    {
      op: 'deck.write',
      input: {
        sample: `Built-in sample id to copy (${SAMPLES.map((x) => x.id).join(', ')}). Leave it out to write your own`,
        slides: 'List of page HTML, one item per page. Replaces all pages',
        html: 'Or one document whose outermost elements in the body are the pages (its style, title and lang are used too). Replaces all pages',
        css: 'The deck CSS. Replaces the whole CSS. To change part of it, use css.edit',
        title: 'The deck title',
        lang: 'Language tag such as ko or en',
        nav: 'true (default) adds the previous, page number and next bar to every page',
        reason: 'Why the person picked this start, if they said',
      },
      summary: 'Starts the deck or rewrites its pages, CSS, title, language or navigation bar. There is only one deck',
      example: [{ op: 'deck.write', input: { slides: ['<div class="cover"><h1>Light and color</h1><p>Week 1</p></div>', '<div class="list"><h2>Today</h2><ul><li>Light</li><li>Shadow</li></ul></div>'], css: '.aic-slide{background:#fff;font-family:system-ui}.cover{padding:160px}', title: 'Light and color', lang: 'en' } }],
    },
    {
      op: 'css.edit',
      input: {
        edits: `List of { find, replace, all? }, up to ${TEXT_EDITS_MAX}. find is exact text of the deck CSS as read_concept shows it with the deck id in scope. Without all, find must match one place; all: true changes every place. Edits apply in order`,
        deck: 'The deck id. It can be left out, as there is only one',
      },
      summary: 'Changes part of the deck CSS without sending the whole CSS. If a find does not match, nothing changes. The response shows only the changed places, so you do not need to read the CSS again. Style changes from style.set stay as they are',
      example: [{ op: 'css.edit', input: { edits: [{ find: '.cover{padding:160px}', replace: '.cover{padding:120px}' }] } }],
    },
    {
      op: 'slide.write',
      input: { slide: 'Page id or an element number in it. Leave it out to add a new page', html: 'The HTML of the page', after: 'For a new page: the page before it (id or element number). Leave it out for the end, null for the front', files: '{ name: file id } for asset:name in the HTML' },
      summary: 'Rewrites one page or adds a page. To change part of a page, use slide.edit',
      example: [{ op: 'slide.write', input: { html: '<div class="list"><h2>Questions</h2></div>', after: 'sl3' } }],
    },
    {
      op: 'slide.edit',
      input: {
        slide: 'Page id or an element number in it',
        edits: `List of { find, replace, all? }, up to ${TEXT_EDITS_MAX}. find is exact text of the page HTML as read_concept shows it with the page id in scope (not the page source), data-aic-key included. Without all, find must match one place; all: true changes every place. Edits apply in order`,
      },
      summary: 'Changes part of one page without sending its whole HTML. Element numbers and style changes stay as in slide.write, and new elements get new numbers, which the response lists. If a find does not match, nothing changes. You do not need to read the page again',
      example: [{ op: 'slide.edit', input: { slide: 'sl3', edits: [{ find: '>Shadow<', replace: '>Shadow and light<' }] } }],
    },
    {
      op: 'slide.add',
      input: { layout: 'Layout key of a built-in sample (cover, list, picture, closing)', sample: 'Sample id. Leave it out for the sample the deck started from', after: 'The page before it. Leave it out for the end, null for the front' },
      summary: 'Copies one layout of a built-in sample as a new page',
      example: [{ op: 'slide.add', input: { layout: 'list', after: 'sl2' } }],
    },
    {
      op: 'slide.remove',
      input: { slide: 'Page id or an element number in it' },
      summary: 'Removes a page. Links that pointed to it are listed in the summary',
      example: [{ op: 'slide.remove', input: { slide: 'sl8' } }],
    },
    {
      op: 'slide.move',
      input: { slide: 'Page id or an element number in it', after: 'The page before it. null for the front' },
      summary: 'Moves a page in the order',
      example: [{ op: 'slide.move', input: { slide: 'sl8', after: null } }],
    },
    {
      op: 'element.write',
      input: { element: 'Element number (data-aic-key)', html: 'New HTML for the element. Empty text removes it' },
      summary: 'Replaces one element with new HTML. The first element keeps the number if you leave it out',
      example: [{ op: 'element.write', input: { element: 'e7', html: '<p class="note">Questions go to the class board</p>' } }],
    },
    {
      op: 'text.set',
      input: { element: 'Element number', text: 'New text (plain text)' },
      summary: 'Changes the text of an element that has no elements inside',
      example: [{ op: 'text.set', input: { element: 'e3', text: 'Streets of light and color' } }],
    },
    {
      op: 'style.set',
      input: {
        element: 'Element number',
        property: 'CSS property name',
        value: 'CSS value. Empty text removes the change to this property in this state',
        state: 'none (default), hover, focus, active',
      },
      summary: 'Changes one style of one element, limited to a state',
      example: [{ op: 'style.set', input: { element: 'e3', property: 'font-size', value: '96px' } }],
    },
    {
      op: 'file.add',
      input: { file: 'File id from the screen (pickFile), such as file-3', fileName: 'The file name, for the asset name', name: 'Asset name. Leave it out to make one from fileName', element: 'Put it after this element, or inside it when it is an empty box such as a div or figure', slide: 'Or at the end of this page (default: the last page)', insert: 'image (adds an img) or none (default, only lists the file)', alt: 'Alt text for the image', width: 'Original width in px', height: 'Original height in px' },
      summary: 'Adds a file the person picked to the deck, as asset:name',
      example: [{ op: 'file.add', input: { file: 'file-3', fileName: 'map.png', slide: 'sl3', insert: 'image', width: 1200, height: 800 } }],
    },
    {
      op: 'file.remove',
      input: { name: 'Asset name' },
      summary: 'Removes a file from the deck and the img tags that show it, with an empty figure around them. The page stays',
      example: [{ op: 'file.remove', input: { name: 'map' } }],
    },
    {
      op: 'link.set',
      input: { element: 'Number of a link (a) element', target: 'next, prev, first, last or a page id' },
      summary: 'Changes the page a link goes to',
      example: [{ op: 'link.set', input: { element: 'e5', target: 'sl4' } }],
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

export interface HtmlSlidesLogic extends PluginLogic {
  describeSelection: typeof describeSelection;
  renderOutput: typeof renderOutput;
}

/** 조작 뒤 5만자를 넘게 된 페이지가 있으면 요약 끝에 알린다(8절). 막지는 않는다. */
function lengthNote(before: S, out: Out): string {
  const v = viewOf(applied(before, out.changes));
  if (!v) return '';
  const vb = viewOf(before);
  const was = vb ? new Map(pageLengths(vb).map((x) => [x.id, x.aiakiv])) : new Map<string, boolean>();
  const over = pageLengths(v).filter((x) => !x.aiakiv && was.get(x.id) !== false);
  return over.length ? ` Pages ${over.map((x) => `${x.id} (${x.length} characters)`).join(', ')} are now over 50,000 characters and cannot use AiAkiv.` : '';
}

const logic: HtmlSlidesLogic = {
  describe: () => DESCRIPTION,
  initialize: () => [],
  plan(state, op, ctx): PlanResult {
    const handler = OPERATIONS[op.op];
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. See the list of operations in describe_document` };
    const id = (k: number) => (k === 0 && op.as ? op.as : `$~${ctx.stepIndex}.${k}`);
    return run(() => {
      const out = handler(state, op.input ?? {}, id, ctx);
      const summary = /[.?!]$/.test(out.summary) ? out.summary : `${out.summary}.`;
      return { ...out, summary: `${summary}${lengthNote(state, out)}` };
    });
  },
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'HTML Slides does not make output that the AI rewrites. The deck is serialized and kept as it is (html-slides.md section 9)' }),
  interpretSelection(state, sel) {
    const text = sel.text.trim();
    const v = viewOf(state);
    if (text === '' || !v) return { candidates: [] };
    const candidates = elementViews(v)
      .filter((e) => e.original && (text.includes(e.original) || e.original.includes(text)))
      .slice(0, 20)
      .map((e) => ({ id: e.slide, label: `${e.label} [${e.key}] (${pageNo(v, e.slide)})`, why: 'The selected text overlaps the element text' }));
    return { candidates };
  },
  resolveTarget(state, target) {
    const r = state.records[target.id];
    if (!r) return { found: false };
    const v = viewOf(state);
    if (r.type === 'slide') {
      const x = v?.slides.find((y) => y.id === r.id);
      return { found: true, label: `Page ${r.id}${x && v ? ` (${pageNo(v, r.id)}): ${slideLabel(x)}` : ''}` };
    }
    if (r.type === 'deck') return { found: true, label: `Deck ${r.id}${v ? `: ${v.d.title}` : ''}` };
    if (r.type === 'element') return { found: true, label: `Element ${r.id}: ${(r.content as LegacyElement).label}` };
    return { found: true, label: r.id };
  },
  describeSelection,
  renderOutput,
  readContent: (state, req) => run(() => readContent(state, req)),
  importData: (state, input, ctx) => run(() => importData(state, input, ctx)),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
