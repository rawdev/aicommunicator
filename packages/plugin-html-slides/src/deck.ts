// 발표 자료의 지금 HTML 과 CSS 를 얻는다(html-slides.md 4절, 6절, 8절, 11절). 화면이 그리는 문서, 저장하는 파일, 페이지 하나의
// 소스가 모두 여기서 나온다. QuickJS 안에서 돌므로 DOM 없이 글자로만 다룬다.
// 0.2.0 부터 페이지의 HTML 과 CSS 는 AI 가 쓴다(rawdev 2026-11-25). 플러그인은 페이지를 1920×1080 무대에 놓고, 이동 줄과
// 이동 스크립트를 붙이고, 차례를 따르는 링크 낱말(#next 등)을 그때의 페이지 id 로 풀고, style.set 의 덧칠을 CSS 로 얹을 뿐이다.
// 0.1.x 의 작업(샘플 구성 복사 + element record)을 0.2.0 모양으로 옮기는 함수도 여기 둔다(legacyToV3).
import { escapeHtml } from '../../plugin-html-design/src/compose.ts';
import { analyze, normalSpec, selectorWithSpec, type CascadeInfo } from '../../plugin-html-design/src/cascade.ts';
import { assignKeys, nodes, textOf } from '../../plugin-html-design/src/keys.ts';
import { DECK_RUNTIME, SLIDE_H, SLIDE_W } from './deck-runtime.js';

// 페이지의 크기와 이동 스크립트(6절)는 build.mjs 도 읽으므로 deck-runtime.js 에 있다
export { DECK_RUNTIME, SLIDE_H, SLIDE_W };
/** 이 길이 이하인 페이지는 AiAkiv 에 저장할 수 있다(html-slides.md 8절). 넘어도 막지 않는다. */
export const AIAKIV_MAX = 50000;

export type State = 'none' | 'hover' | 'focus' | 'active';
export const STATES: State[] = ['none', 'hover', 'focus', 'active'];
const STATE_SUFFIX: Record<State, string> = { none: '', hover: ':hover', focus: ':focus-visible', active: ':active' };

export const LINK_WORDS = ['next', 'prev', 'first', 'last'] as const;
export type LinkWord = (typeof LINK_WORDS)[number];
export const isLinkWord = (v: string): v is LinkWord => (LINK_WORDS as readonly string[]).includes(v);

/** style.set 의 덧칠. 요소 번호, 상태, 속성마다 값. */
export type Styles = Record<string, Partial<Record<State, Record<string, string>>>>;

/** 0.2.0 의 발표 자료. */
export interface DeckV3 {
  v: 3;
  title: string;
  lang: string;
  /** 모든 페이지가 함께 쓰는 CSS. */
  css: string;
  /** 페이지마다 이전, 쪽 번호, 다음 줄을 붙이는지. */
  nav: boolean;
  /** 페이지 차례. slide id 목록. */
  order: string[];
  /** 샘플을 복사해 시작했으면 그 샘플. */
  sample: { id: string; version: string; title: string } | null;
  reason: string;
}

/** 0.2.0 의 페이지. files 는 HTML 의 `asset:이름` 이 가리키는 파일 id 다(코어 파일 계약, 값 하나로 둔다). */
export interface SlideV3 {
  deck: string;
  html: string;
  files: Record<string, string>;
  styles: Styles;
}

export interface SlidePart {
  id: string;
  html: string;
  styles: Styles;
  files: Record<string, string>;
}

/** 무대와 페이지의 틀. 발표 자료 CSS 앞에 들어간다. 크기는 고정이고 스크립트가 --aic-scale 로 창에 맞춘다. */
export const BASE_CSS = `html,body{margin:0;height:100%;background:#000;overflow:hidden}
.aic-stage{position:absolute;left:50%;top:50%;width:${SLIDE_W}px;height:${SLIDE_H}px;transform:translate(-50%,-50%) scale(var(--aic-scale,.5));transform-origin:50% 50%}
.aic-slide{position:absolute;inset:0;overflow:hidden}
.aic-slide[hidden]{display:none}
.aic-nav{position:absolute;right:48px;bottom:36px;display:flex;gap:16px;align-items:center;z-index:10}
.aic-nav [aria-disabled="true"]{opacity:.3;cursor:default}
.aic-nav [hidden]{display:none}`;

/** 차례 낱말을 그때의 차례로 slide id 로 푼다. 차례 밖이면 그 페이지 자신이다. */
export function resolveTarget(target: string, order: string[], self: string): string {
  const at = order.indexOf(self);
  if (target === 'next') return order[Math.min(order.length - 1, at + 1)] ?? self;
  if (target === 'prev') return order[Math.max(0, at - 1)] ?? self;
  if (target === 'first') return order[0] ?? self;
  if (target === 'last') return order[order.length - 1] ?? self;
  return target;
}

/** href="#next" 같은 차례 낱말 링크를 그때의 페이지 id 로 푼다. AI 가 쓴 다른 링크는 그대로 둔다. */
export function resolveLinks(html: string, order: string[], self: string): string {
  return html.replace(/(\shref\s*=\s*)(["'])#(next|prev|first|last)\2/gi, (_m, head: string, q: string, w: string) => `${head}${q}#${resolveTarget(w.toLowerCase(), order, self)}${q}`);
}

/** 페이지의 제목: 처음 나오는 제목 요소(h1 에서 h6)의 글, 없으면 처음 글이 있는 요소의 글. */
export function slideTitle(html: string): string {
  const list = nodes(html);
  const words = (n: (typeof list)[number]) => textOf(html.slice(n.inner[0], n.inner[1]));
  const h = list.find((n) => /^h[1-6]$/.test(n.tag) && words(n));
  if (h) return words(h);
  const any = list.find((n) => n.leaf && words(n));
  return any ? words(any) : '';
}

/** 우선순위 계산에 쓰는 페이지 모양. CSS 가 .aic-slide 아래를 가리킬 수 있으므로 그 틀 안에 넣어 본다. */
const analysisHtml = (html: string) => `<section class="aic-slide">${html}</section>`;
const HIGH = (key: string) => `:is([data-aic-key="${key}"],#aic-none#aic-none#aic-none)`;

/** style.set 덧칠의 CSS. 보통 상태는 원본의 상태 규칙(:hover 등)을 덮지 않는 우선순위를 고르고, 읽지 못하면 높게 붙인다. */
export function stylesCss(slides: SlidePart[], css: string): string {
  const out: string[] = [];
  for (const s of slides) {
    const present = new Set(nodes(s.html).map((n) => n.key));
    let info: CascadeInfo | null | undefined;
    for (const key of Object.keys(s.styles).sort()) {
      if (!present.has(key)) continue;
      for (const state of STATES) {
        const decl = s.styles[key]?.[state];
        if (!decl) continue;
        const props = Object.keys(decl).sort();
        if (!props.length) continue;
        if (state !== 'none') {
          out.push(`${HIGH(key)}${STATE_SUFFIX[state]}{${props.map((p) => `${p}:${decl[p]}`).join(';')}}`);
          continue;
        }
        if (info === undefined) {
          try { info = analyze(analysisHtml(s.html), css); } catch { info = null; }
        }
        const groups = new Map<string, string[]>();
        for (const p of props) {
          let sel = HIGH(key);
          if (info) {
            try { sel = selectorWithSpec(key, normalSpec(info, key, p, 'all', 0).spec); } catch { sel = HIGH(key); }
          }
          groups.set(sel, [...(groups.get(sel) ?? []), `${p}:${decl[p]}`]);
        }
        for (const [sel, list] of groups) out.push(`${sel}{${list.join(';')}}`);
      }
    }
  }
  return out.length ? `\n/* aic.html-slides: style changes */\n${out.join('\n')}` : '';
}

const NAV_WORDS: Record<string, { label: string; prev: string; next: string; full: string; page: (n: number) => string }> = {
  ko: { label: '페이지 이동', prev: '이전', next: '다음', full: '전체화면', page: (n) => `${n}쪽` },
  en: { label: 'Page navigation', prev: 'Previous', next: 'Next', full: 'Full screen', page: (n) => `Page ${n}` },
};
const navWords = (lang: string) => NAV_WORDS[lang.toLowerCase().split('-')[0]] ?? NAV_WORDS.en;

function navHtml(order: string[], at: number, lang: string): string {
  const w = navWords(lang);
  const prev = order[at - 1];
  const next = order[at + 1];
  const link = (cls: string, to: string | undefined, word: string) =>
    `<a class="${cls}" href="#${to ?? order[at]}"${to ? '' : ' aria-disabled="true"'}>${word}</a>`;
  return `<nav class="aic-nav" aria-label="${w.label}">${link('aic-prev', prev, w.prev)}<span class="aic-num">${at + 1} / ${order.length}</span>${link('aic-next', next, w.next)}<button type="button" class="aic-fs" hidden>${w.full}</button></nav>`;
}

/** 페이지 하나의 틀. open 과 close 사이에 페이지의 HTML(차례 낱말 링크를 푼 것)이 든다. close 는 이동 줄(켰으면)과 닫는 태그다. */
export interface SlideFrame {
  id: string;
  open: string;
  html: string;
  close: string;
}

/** 페이지들을 담는 무대의 여는 글과 닫는 글. 페이지 틀 사이에는 줄 바꿈 하나가 든다. */
export const STAGE_OPEN = '<div class="aic-stage">\n';
export const STAGE_CLOSE = '\n</div>';

/**
 * 차례대로 페이지의 틀과, BASE_CSS 뒤에 붙는 발표 자료의 CSS(AI 의 CSS 와 덧칠). 첫 페이지 말고는 hidden 으로 둔다(스크립트가 없어도 첫
 * 페이지가 보인다). deckBody 와 화면을 넣은 발표 자료(screens.ts 의 composeDeck)가 같이 쓴다.
 */
export function deckFrames(d: DeckV3, slides: SlidePart[]): { frames: SlideFrame[]; css: string } {
  const byId = new Map(slides.map((s) => [s.id, s]));
  const order = d.order.filter((id) => byId.has(id));
  const w = navWords(d.lang);
  const frames = order.map((id, i) => ({
    id,
    open: `<section class="aic-slide" id="${id}" data-aic-slide="${id}" aria-label="${w.page(i + 1)}"${i > 0 ? ' hidden' : ''}>\n`,
    html: resolveLinks(byId.get(id)!.html, order, id),
    close: `${d.nav ? `\n${navHtml(order, i, d.lang)}` : ''}\n</section>`,
  }));
  return { frames, css: `${d.css}${stylesCss(order.map((id) => byId.get(id)!), d.css)}` };
}

/** 모든 페이지를 담은 본문과 CSS. */
export function deckBody(d: DeckV3, slides: SlidePart[]): { html: string; css: string } {
  const { frames, css } = deckFrames(d, slides);
  return { html: `${STAGE_OPEN}${frames.map((f) => `${f.open}${f.html}${f.close}`).join('\n')}${STAGE_CLOSE}`, css: `${BASE_CSS}\n${css}` };
}

export function documentHtml(title: string, body: { html: string; css: string }, meta: string, script: string | null, lang = 'ko'): string {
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
${script === null ? '' : `<script>\n${script}\n</script>\n`}</body>
</html>
`;
}

/**
 * 페이지 하나의 소스(8절). 발표 자료 CSS, 그 페이지의 덧칠 CSS, 그 페이지의 HTML 이 들어간다. 이동 줄, 이동 스크립트,
 * 다른 페이지는 넣지 않는다. 페이지 안의 링크는 다른 페이지를 가리키므로 그대로 두되 이 파일 안에서는 움직이지 않는다.
 */
export function pageSource(d: DeckV3, slide: SlidePart, title: string, meta: string): string {
  const css = `${BASE_CSS}\n${d.css}${stylesCss([slide], d.css)}`;
  const html = `<div class="aic-stage">\n<section class="aic-slide" id="${slide.id}" data-aic-slide="${slide.id}">\n${resolveLinks(slide.html, d.order, slide.id)}\n</section>\n</div>`;
  return documentHtml(title, { html, css }, meta, null, d.lang);
}

// --- 0.1.x 의 작업을 옮긴다 ---

/** 0.1.x 의 발표 자료와 페이지, 요소 record 의 모양. */
export interface LegacyDeck {
  sample: { id: string; version: string; digest: string; title: string };
  reason: string;
  css: string;
  assets: Record<string, string>;
  order: string[];
}
export interface LegacySlide {
  deck: string;
  layout: { sample: string; version: string; key: string; title: string };
  html: string;
}
export interface LegacyElement {
  slide: string;
  key: string;
  label: string;
  kind: string;
  parent: string | null;
  original: string | null;
  text: string | null;
  styles: Partial<Record<State, Record<string, string>>>;
  sources?: Record<string, unknown>;
  link: { original: string; target: string | null } | null;
}

const openTag = (key: string) => new RegExp(`<[a-zA-Z][\\w-]*\\b[^>]*\\sdata-aic-key="${key.replace(/[^a-z0-9-]/g, '')}"[^>]*>`);
const leafPattern = (key: string) => new RegExp(`(<([a-zA-Z][\\w-]*)\\b[^>]*\\sdata-aic-key="${key.replace(/[^a-z0-9-]/g, '')}"[^>]*>)([^<]*)(</\\2\\s*>)`);

function resolveAssets(src: string, assets: Record<string, string>, css: boolean): string {
  return css
    ? src.replace(/url\(\s*(["']?)asset:([a-z0-9-]+)\1\s*\)/g, (_m, _q, k: string) => (assets[k] ? `url("${assets[k]}")` : 'none'))
    : src.replace(/"asset:([a-z0-9-]+)"/g, (_m, k: string) => `"${escapeHtml(assets[k] ?? '')}"`);
}

/** 샘플의 그림을 데이터 주소로 넣은 HTML 과 CSS. 샘플을 복사할 때와 옛 작업을 옮길 때 쓴다. */
export const inlineAssets = resolveAssets;

/**
 * 0.1.x 의 발표 자료를 0.2.0 모양으로 옮긴다. 페이지 record 의 id 는 그대로 두고, 요소 번호는 그 요소 record 의 id(se 번호)로 바꾼다.
 * 그래서 옛 선택이 가리키던 페이지와 요소를 옮긴 뒤에도 같은 번호로 찾는다. 바꾼 문구, 링크 대상, 스타일은 HTML 과 덧칠에 넣는다.
 */
export function legacyToV3(deck: LegacyDeck, slides: Array<{ id: string; content: LegacySlide; elements: Array<{ id: string; content: LegacyElement }> }>, titleOf: (html: string) => string): { deck: DeckV3; slides: Array<{ id: string; content: SlideV3 }> } {
  const out: Array<{ id: string; content: SlideV3 }> = [];
  const taken = new Set<string>();
  for (const s of slides) {
    let html = s.content.html;
    for (const { content: c } of s.elements) {
      if (c.text !== null) html = html.replace(leafPattern(c.key), (_all, open: string, _tag: string, _inner: string, close: string) => `${open}${escapeHtml(c.text!)}${close}`);
      if (c.link?.target) html = html.replace(openTag(c.key), (tag) => tag.replace(/\shref="[^"]*"/, ` href="#${c.link!.target}"`));
    }
    const styles: Styles = {};
    for (const { id, content: c } of s.elements) {
      html = html.replace(new RegExp(`\\sdata-aic-key="${c.key.replace(/[^a-z0-9-]/g, '')}"`), ` data-aic-key="${id}"`);
      if (Object.keys(c.styles ?? {}).length) styles[id] = JSON.parse(JSON.stringify(c.styles));
      taken.add(id);
    }
    html = resolveAssets(html, deck.assets, false);
    out.push({ id: s.id, content: { deck: '', html, files: {}, styles } });
  }
  // 번호가 없는 요소가 있으면 새 번호를 준다. 같은 입력이면 같은 번호가 나온다
  let next = 1;
  for (const s of out) {
    const keyed = assignKeys(s.content.html, new Set([...taken].filter((k) => !nodes(s.content.html).some((n) => n.key === k))), next);
    s.content.html = keyed.html;
    next = keyed.next;
    for (const k of keyed.keys) taken.add(k);
  }
  const first = out.find((s) => s.id === deck.order[0]);
  const d: DeckV3 = {
    v: 3,
    title: (first ? titleOf(first.content.html) : '') || deck.sample.title,
    lang: 'ko',
    css: resolveAssets(deck.css, deck.assets, true),
    nav: true,
    order: deck.order,
    sample: { id: deck.sample.id, version: deck.sample.version, title: deck.sample.title },
    reason: deck.reason,
  };
  return { deck: d, slides: out };
}
