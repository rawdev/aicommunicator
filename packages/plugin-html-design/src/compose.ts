// 원본과 작업본의 변경으로 지금의 HTML 과 CSS 를 얻는다(html-design.md 2절). 화면이 그리는 문서와 저장하는 파일이
// 같은 함수에서 나온다. QuickJS 안에서 돌므로 DOM 없이 글자로만 다룬다. 원본은 내장 샘플뿐이고(사람이나 AI 가 HTML 을
// 보내는 조작은 없다), 바뀌는 것은 이스케이프한 문구와 검사한 스타일 값뿐이라 글자로 다뤄도 된다.
import type { ElementKind } from './samples.ts';
import { analyze, normalSpec, selectorWithSpec, type CascadeInfo } from './cascade.ts';

export type Media = 'all' | 'mobile' | 'desktop';
export type State = 'none' | 'hover' | 'focus' | 'active' | 'open';
export const MEDIA: Media[] = ['all', 'mobile', 'desktop'];
export const STATES: State[] = ['none', 'hover', 'focus', 'active', 'open'];
export const condKey = (media: Media, state: State) => `${media}/${state}`;

export interface SourceRef {
  sample: string;
  version: string;
  key: string;
}

export interface PageContent {
  sample: { id: string; version: string; digest: string; title: string };
  reason: string;
  mobileMax: number;
  html: string;
  css: string;
  assets: Record<string, string>;
  /**
   * 구역의 키를 위에서 아래 차례로(0.2.0). 구역을 더하거나 지우거나 옮기기 전에는 없고, 그때는 원본의 차례 그대로다.
   * 원본에 있던 구역의 키와 더한 구역(section record)의 키가 섞여 있다.
   */
  order?: string[];
}

/** 더한 구역 하나(0.2.0). 더할 때 종류의 html, css, assets 를 `{k}` 를 바꿔 복사해 둔다. */
export interface SectionContent {
  page: string;
  key: string;
  kind: { key: string; title: string };
  html: string;
  css: string;
  assets: Record<string, string>;
}

/** 구역을 다시 쌓는 데 필요한 것. originals 는 원본에 있던 구역의 키(샘플이 정한 것)다. */
export interface Layout {
  originals: string[];
  sections: SectionContent[];
}

export interface ElementContent {
  page: string;
  key: string;
  label: string;
  kind: ElementKind;
  /** 원본에서 이 요소를 감싼 가장 가까운 편집 요소의 키. 없으면 null. */
  parent: string | null;
  /** 원본의 문구. 글이 아닌 요소는 null. */
  original: string | null;
  /** 바꾼 문구. 바꾸지 않았으면 null. */
  text: string | null;
  /** 조건(`mobile/none` 꼴)마다 속성과 값. */
  styles: Record<string, Record<string, string>>;
  /** `조건|속성` 마다 참고한 예시. */
  sources: Record<string, SourceRef>;
}

// 첫 버전에서 바꿀 수 있는 속성. 자원을 불러오거나 배치 밖으로 나가는 속성(background-image, content, position 등)은 넣지 않는다.
export const PROPERTIES = new Set([
  'color', 'background-color', 'opacity',
  'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-transform', 'text-decoration',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'gap', 'row-gap', 'column-gap',
  'width', 'max-width', 'min-width', 'height', 'max-height', 'min-height', 'aspect-ratio', 'object-fit',
  'border', 'border-width', 'border-style', 'border-color', 'border-radius',
  'display', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'grid-template-columns',
  'box-shadow', 'transform', 'transition',
]);

/** 값 검사. 문제가 없으면 null. 선언 하나 밖으로 나가거나 자원을 부르는 글자를 막는다. */
export function valueProblem(property: string, value: string): string | null {
  if (!PROPERTIES.has(property)) return `${property} is not a property you can change in this version. Properties you can change: ${[...PROPERTIES].join(', ')}`;
  if (value.length > 200) return 'The value is longer than 200 characters';
  if (/[;{}<>\\@"'`]|\/\*|url\s*\(|expression\s*\(|image-set|image\s*\(|!\s*important/i.test(value)) {
    return `The value "${value}" has a character or function that is not allowed (semicolon, braces, quotes, url(), !important and so on)`;
  }
  return null;
}

/** 원본 검사. 스크립트, 이벤트 처리기, 바깥 자원을 쓰면 문제 목록을 낸다(2절). 내장 샘플은 시험에서 이것을 통과해야 한다. */
export function sourceProblems(html: string, css: string): string[] {
  const out: string[] = [];
  if (/<\s*(script|iframe|object|embed|link|meta|base|form|frame|frameset|svg|math|template|style)\b/i.test(html)) out.push('There is a tag that is not allowed');
  if (/\son[a-z]+\s*=/i.test(html)) out.push('There is an inline event handler');
  if (/\sstyle\s*=/i.test(html)) out.push('There is a style attribute. Put styles in the CSS');
  for (const m of html.matchAll(/\s(src|href|srcset|action|formaction|poster|xlink:href)\s*=\s*"([^"]*)"/gi)) {
    const v = m[2];
    if (m[1].toLowerCase() === 'href' ? !/^#[\w-]*$/.test(v) : !/^asset:[a-z0-9-]+$/.test(v)) out.push(`${m[1]}="${v}" is not allowed. Links use #, images use asset:key`);
  }
  if (/@import|@font-face|javascript:|expression\s*\(|behavior\s*:|-moz-binding/i.test(css)) out.push('The CSS has a rule that is not allowed');
  for (const m of css.matchAll(/url\s*\(\s*["']?([^"')]*)/gi)) if (!/^asset:[a-z0-9-]+$/.test(m[1])) out.push(`url(${m[1]}) in the CSS is not allowed`);
  if (/<\/style/i.test(css)) out.push('The CSS has a closing style tag');
  return out;
}

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unescapeHtml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

const KEY = /^[a-z0-9-]+$/;
const leafPattern = (key: string) => new RegExp(`(<([a-zA-Z][\\w-]*)\\b[^>]*\\sdata-aic-key="${key}"[^>]*>)([^<]*)(</\\2\\s*>)`);

/** 안에 태그가 없는 요소의 글. 그런 요소가 아니면 null. */
export function leafText(html: string, key: string): string | null {
  if (!KEY.test(key)) return null;
  const m = leafPattern(key).exec(html);
  return m ? unescapeHtml(m[3]).replace(/\s+/g, ' ').trim() : null;
}

/** 원본에 나오는 data-aic-key 를 나온 차례대로. */
export function keysIn(html: string): string[] {
  return [...html.matchAll(/\sdata-aic-key="([^"]*)"/g)].map((m) => m[1]);
}

const VOID = new Set(['area', 'br', 'col', 'hr', 'img', 'input', 'wbr', 'source', 'track']);

/** 키마다 그 요소를 감싼 가장 가까운 편집 요소의 키. 원본은 내장 샘플이라 태그가 바르게 닫힌다고 본다. */
export function parentsIn(html: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  const stack: Array<{ tag: string; key: string | null }> = [];
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)\b([^>]*)>/g)) {
    const tag = m[2].toLowerCase();
    if (m[1] === '/') {
      const at = stack.map((s) => s.tag).lastIndexOf(tag);
      if (at >= 0) stack.length = at;
      continue;
    }
    const key = /\sdata-aic-key="([^"]*)"/.exec(m[3])?.[1] ?? null;
    if (key !== null) out[key] = [...stack].reverse().find((s) => s.key !== null)?.key ?? null;
    if (!VOID.has(tag) && !m[3].trim().endsWith('/')) stack.push({ tag, key });
  }
  return out;
}

function applyText(html: string, key: string, text: string): string {
  return html.replace(leafPattern(key), (_all, open: string, _tag: string, _inner: string, close: string) => `${open}${escapeHtml(text)}${close}`);
}

function resolveAssets(src: string, assets: Record<string, string>, css: boolean): string {
  return css
    ? src.replace(/url\(\s*(["']?)asset:([a-z0-9-]+)\1\s*\)/g, (_m, _q, k: string) => (assets[k] ? `url("${assets[k]}")` : 'none'))
    : src.replace(/"asset:([a-z0-9-]+)"/g, (_m, k: string) => `"${escapeHtml(assets[k] ?? '')}"`);
}

/**
 * 상태를 정한 변경의 선택자. :is() 안의 맞지 않는 id 세 개로 우선순위를 (3,0,0) 으로 올려 원본의 규칙과 보통 상태 변경보다
 * 앞서게 한다. 보통 상태 변경의 우선순위는 원본의 상태 규칙을 덮지 않게 cascade.ts 가 정한다(sol 리뷰 F2).
 */
export const stateSelector = (key: string) => `:is([data-aic-key="${key}"],#aic-none#aic-none#aic-none)`;
const STATE_SUFFIX: Record<State, string> = { none: '', hover: ':hover', focus: ':focus-visible', active: ':active', open: '[open]' };

export function mediaQuery(media: Media, mobileMax: number): string | null {
  if (media === 'mobile') return `(max-width:${mobileMax}px)`;
  if (media === 'desktop') return `(min-width:${mobileMax + 1}px)`;
  return null;
}

/**
 * 작업본의 스타일 변경을 원본 CSS 뒤에 붙일 CSS 로 옮긴다. 차례는 요소 id, 조건, 속성 이름 순으로 고정한다.
 * 보통 상태 변경은 속성마다 우선순위가 다를 수 있어 우선순위가 같은 속성끼리 한 규칙으로 묶는다.
 */
export function overrideCss(elements: Array<{ id: string; content: ElementContent }>, page: Pick<PageContent, 'html' | 'css' | 'mobileMax'>): string {
  const blocks: Record<Media, string[]> = { all: [], mobile: [], desktop: [] };
  let info: CascadeInfo | null = null;
  for (const { content: c } of elements) {
    for (const media of MEDIA) {
      for (const state of STATES) {
        const decl = c.styles[condKey(media, state)];
        if (!decl) continue;
        const props = Object.keys(decl).sort();
        if (props.length === 0) continue;
        if (state !== 'none') {
          blocks[media].push(`${stateSelector(c.key)}${STATE_SUFFIX[state]}{${props.map((p) => `${p}:${decl[p]}`).join(';')}}`);
          continue;
        }
        info ??= analyze(page.html, page.css);
        const groups = new Map<string, string[]>();
        for (const p of props) {
          const sel = selectorWithSpec(c.key, normalSpec(info, c.key, p, media, page.mobileMax).spec);
          groups.set(sel, [...(groups.get(sel) ?? []), `${p}:${decl[p]}`]);
        }
        for (const [sel, list] of groups) blocks[media].push(`${sel}{${list.join(';')}}`);
      }
    }
  }
  const out: string[] = [];
  for (const media of MEDIA) {
    if (blocks[media].length === 0) continue;
    const q = mediaQuery(media, page.mobileMax);
    out.push(q ? `@media ${q}{\n${blocks[media].join('\n')}\n}` : blocks[media].join('\n'));
  }
  return out.length ? `\n/* aic.html-design: working copy changes */\n${out.join('\n')}` : '';
}

/** 보통 상태 변경이 원본의 상태 규칙(:hover 등)을 남기는지. 요약과 AI 읽기에 쓴다. */
export function keepsOriginalState(page: Pick<PageContent, 'html' | 'css' | 'mobileMax'>, key: string, property: string, media: Media): boolean {
  return normalSpec(analyze(page.html, page.css), key, property, media, page.mobileMax).preserved;
}

/** key 가 붙은 요소의 여는 태그부터 닫는 태그 끝까지. 없으면 null. 원본은 내장 샘플이라 태그가 바르게 닫힌다고 본다. */
export function outerSpan(html: string, key: string): { start: number; end: number } | null {
  if (!KEY.test(key)) return null;
  const open = new RegExp(`<([a-zA-Z][\\w-]*)\\b[^>]*\\sdata-aic-key="${key}"[^>]*>`).exec(html);
  if (!open) return null;
  const tags = /<(\/?)([a-zA-Z][\w-]*)\b([^>]*)>/g;
  tags.lastIndex = open.index;
  let depth = 0;
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    const tag = m[2].toLowerCase();
    if (m[1] === '/') {
      depth -= 1;
      if (depth === 0) return { start: open.index, end: m.index + m[0].length };
    } else if (VOID.has(tag) || m[3].trim().endsWith('/')) {
      if (depth === 0) return { start: open.index, end: m.index + m[0].length };
    } else depth += 1;
  }
  return null;
}

/**
 * 구역의 차례대로 쌓은 원본(그림 주소를 풀기 전, 문구와 스타일 변경을 얹기 전). 구역을 손대지 않았으면 원본 그대로다.
 * 원본의 구역들은 서로 붙어 있으므로, 처음 구역 앞과 마지막 구역 뒤를 그대로 두고 사이를 차례대로 다시 잇는다.
 */
export function pageSource(page: PageContent, layout?: Layout): { html: string; css: string; assets: Record<string, string> } {
  if (!page.order || !layout) return { html: page.html, css: page.css, assets: page.assets };
  const spans = layout.originals.map((k) => ({ k, span: outerSpan(page.html, k) })).filter((x) => x.span !== null) as Array<{ k: string; span: { start: number; end: number } }>;
  if (spans.length === 0) return { html: page.html, css: page.css, assets: page.assets };
  spans.sort((a, b) => a.span.start - b.span.start);
  const prefix = page.html.slice(0, spans[0].span.start);
  const suffix = page.html.slice(spans[spans.length - 1].span.end);
  const added = new Map(layout.sections.map((s) => [s.key, s]));
  const own = new Map(spans.map((x) => [x.k, page.html.slice(x.span.start, x.span.end)]));
  const pieces = page.order.map((k) => added.get(k)?.html ?? own.get(k)).filter((x): x is string => x !== undefined);
  // 같은 종류의 구역이 여럿이어도 CSS 는 한 번만 붙인다
  const css = [page.css];
  for (const k of page.order) {
    const c = added.get(k)?.css;
    if (c && !css.includes(c)) css.push(c);
  }
  const assets = { ...page.assets };
  for (const s of layout.sections) Object.assign(assets, s.assets);
  return { html: prefix + pieces.join('\n') + suffix, css: css.join('\n'), assets };
}

/** 지금의 본문 HTML 과 CSS. 그림 주소는 data: 로 풀었다. */
export function composePage(page: PageContent, elements: Array<{ id: string; content: ElementContent }>, layout?: Layout): { html: string; css: string } {
  const src = pageSource(page, layout);
  let html = src.html;
  for (const { content: c } of elements) if (c.text !== null) html = applyText(html, c.key, c.text);
  const css = src.css + overrideCss(elements, { html: src.html, css: src.css, mobileMax: page.mobileMax });
  return { html: resolveAssets(html, src.assets, false), css: resolveAssets(css, src.assets, true) };
}

export function composeSample(s: { html: string; css: string; assets: Record<string, string> }): { html: string; css: string } {
  return { html: resolveAssets(s.html, s.assets, false), css: resolveAssets(s.css, s.assets, true) };
}

/** 단일 HTML 파일. 선택 표시와 편집 도구는 들어가지 않는다(5절). meta 는 어느 작업본의 어느 원본에서 나왔는지 적는다. */
export function documentHtml(title: string, body: { html: string; css: string }, meta: string, lang = 'ko'): string {
  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${escapeHtml(meta)}">
<title>${escapeHtml(title)}</title>
<style>
${body.css}
</style>
</head>
<body>
${body.html}
</body>
</html>
`;
}
