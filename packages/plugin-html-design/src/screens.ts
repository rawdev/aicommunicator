// 쪽에 넣는 같은 작업의 다른 화면(html-design.md 17절, 코어 032 30절 15번, rawdev 2026-12-05).
// AI 는 화면이 갈 곳에 <div data-aic-screen="p3"></div> 처럼 표시를 둔다(값은 그 화면의 인스턴스 id). 플러그인은 다른 화면을 읽지 못하므로
// 표시를 그대로 지키고, 편집 화면에는 이름이 적힌 칸으로 보이고, AI 가 읽는 글에 적고, renderOutput 에서 자리(screens 와 page)로 돌려준다.
// 코어가 저장할 때 그 화면을 같은 기준으로 그려 표시 안에 넣는다. 표시의 요소(여는 태그와 닫는 태그)는 남으므로 AI 가 준 class 와 크기가 그대로다.
// 화면을 넣은 파일에서는 플러그인의 고정 스크립트만 돈다. 그래서 그 파일의 글에서 AI 가 쓴 스크립트와 이벤트 속성(on...)을 뺀다.
import { tags, type Tag } from './keys.ts';

/** 표시의 속성. */
export const SCREEN_ATTR = 'data-aic-screen';
/** 표시의 값(인스턴스 id). 코어가 그런 화면이 있는지 본다. */
export const SCREEN_ID = /^[A-Za-z0-9_-]{1,40}$/;

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const hasChildren = (t: Tag) => t.kind === 'open' && !VOID.has(t.tag) && !t.selfClosing;

/** 여는 태그의 속성 하나. start 와 end 는 태그 글 안의 위치다(앞의 빈칸 포함). */
interface Attr {
  name: string;
  value: string | null;
  start: number;
  end: number;
}

/** 여는 태그 글의 속성들. 따옴표 안의 글을 속성으로 읽지 않는다. */
export function attrsOf(text: string): Attr[] {
  const out: Attr[] = [];
  const name = /^<[a-zA-Z][a-zA-Z0-9:-]*/.exec(text);
  let i = name ? name[0].length : text.length;
  const n = text.length;
  while (i < n) {
    const from = i;
    while (i < n && /[\s/]/.test(text[i])) i += 1;
    if (i >= n || text[i] === '>') break;
    const ns = i;
    while (i < n && !/[\s/>=]/.test(text[i])) i += 1;
    const attr = text.slice(ns, i);
    let j = i;
    while (j < n && /\s/.test(text[j])) j += 1;
    let value: string | null = null;
    if (text[j] === '=') {
      j += 1;
      while (j < n && /\s/.test(text[j])) j += 1;
      const q = text[j];
      if (q === '"' || q === "'") {
        const e = text.indexOf(q, j + 1);
        const end = e < 0 ? n : e;
        value = text.slice(j + 1, end);
        j = e < 0 ? n : e + 1;
      } else {
        const vs = j;
        while (j < n && !/[\s>]/.test(text[j])) j += 1;
        value = text.slice(vs, j);
      }
      i = j;
    }
    if (attr === '') {
      i = Math.max(i, from + 1);
      continue;
    }
    out.push({ name: attr.toLowerCase(), value, start: from, end: i });
  }
  return out;
}

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** 여는 태그에 표시가 있으면 그 값(앞뒤 빈칸을 뺀 것), 없으면 null. */
export function screenOf(t: Tag): string | null {
  const a = attrsOf(t.text).find((x) => x.name === SCREEN_ATTR);
  return a ? decode(a.value ?? '').trim() : null;
}

/** 표시 하나. open 은 여는 태그의 [시작, 끝], close 는 닫는 태그의 [시작, 끝](없으면 null, 글 끝까지다). */
export interface ScreenMark {
  instance: string;
  open: [number, number];
  close: [number, number] | null;
  tag: string;
  /** 여는 태그가 /> 로 끝나거나 빈 요소(img 같은)다. 안이 없다. */
  empty: boolean;
}

/**
 * 글 안의 표시들(나온 차례). svg 와 math 안, 다른 표시 안의 표시는 넣지 않는다(바깥 표시의 안은 화면으로 바뀐다). 값이 인스턴스 id 의 모양이
 * 아니면 bad 에 넣는다.
 */
export function screenMarks(html: string): { marks: ScreenMark[]; bad: string[] } {
  const marks: ScreenMark[] = [];
  const bad: string[] = [];
  const stack: Array<{ tag: string; mark: ScreenMark | null }> = [];
  for (const t of tags(html)) {
    if (t.kind === 'close') {
      const at = stack.map((x) => x.tag).lastIndexOf(t.tag);
      if (at < 0) continue;
      const mark = stack[at].mark;
      if (mark) mark.close = [t.start, t.end];
      stack.length = at;
      continue;
    }
    const blocked = stack.some((x) => x.mark || x.tag === 'svg' || x.tag === 'math');
    const id = blocked ? null : screenOf(t);
    let mark: ScreenMark | null = null;
    if (id !== null) {
      if (SCREEN_ID.test(id)) {
        mark = { instance: id, open: [t.start, t.end], close: null, tag: t.tag, empty: !hasChildren(t) };
        marks.push(mark);
      } else bad.push(id);
    }
    if (hasChildren(t)) stack.push({ tag: t.tag, mark });
  }
  return { marks, bad };
}

/**
 * 화면을 넣은 파일의 쪽 글(page.body). 글과 자리({ screen: key })를 섞은 목록이다. 표시마다 여는 태그 뒤에 자리를 두고 표시의 안(편집 화면의
 * 칸에 쓴 글)은 뺀다. 같은 화면의 두 번째 표시는 자리로 만들지 않는다(같은 화면을 두 번 넣지 않는다). 글은 composeSafe 로 거른다.
 */
export function composeBody(html: string): { body: Array<string | { screen: string }>; screens: Array<{ key: string; instance: string }> } {
  const { marks } = screenMarks(html);
  const body: Array<string | { screen: string }> = [];
  const screens: Array<{ key: string; instance: string }> = [];
  let at = 0;
  for (const m of marks) {
    if (screens.some((s) => s.instance === m.instance)) continue;
    const key = `s${screens.length + 1}`;
    screens.push({ key, instance: m.instance });
    const openText = html.slice(m.open[0], m.open[1]);
    if (m.empty && VOID.has(m.tag)) {
      body.push(html.slice(at, m.open[1]), { screen: key });
      at = m.open[1];
      continue;
    }
    // /> 로 닫은 div 같은 것은 HTML 에서 닫히지 않으므로 여는 태그로 고쳐 쓰고 닫는 태그를 붙인다
    const open = m.empty ? `${openText.replace(/\s*\/>$/, '>')}` : openText;
    body.push(html.slice(at, m.open[0]) + open, { screen: key });
    if (m.empty) {
      body.push(`</${m.tag}>`);
      at = m.open[1];
    } else if (m.close) {
      at = m.close[0];
    } else {
      body.push(`</${m.tag}>`);
      at = html.length;
    }
  }
  body.push(html.slice(at));
  // 이웃한 글을 하나로 잇는다
  const joined: Array<string | { screen: string }> = [];
  for (const x of body) {
    const last = joined[joined.length - 1];
    if (typeof x === 'string' && typeof last === 'string') joined[joined.length - 1] = last + x;
    else joined.push(x);
  }
  return { body: joined.map((x) => (typeof x === 'string' ? composeSafe(x) : x)), screens };
}

/**
 * 화면을 넣은 파일의 글을 거른다. 그 파일은 CSP 로 플러그인의 고정 스크립트만 돌리므로 AI 가 쓴 스크립트는 어차피 돌지 않고, 이벤트 속성과
 * 새로 고침(meta http-equiv)은 CSP 위반만 남긴다. script 요소(내용까지), on... 속성, meta http-equiv 를 빼고, 남은 <script 글(주석이나
 * 속성 값 안)은 &lt; 로 바꾼다. 글과 모양은 그대로다.
 */
export function composeSafe(html: string): string {
  const edits: Array<{ at: number; end: number; text: string }> = [];
  const ts = tags(html);
  for (let k = 0; k < ts.length; k += 1) {
    const t = ts[k];
    if (t.kind !== 'open') continue;
    if (t.tag === 'script') {
      const close = t.selfClosing ? null : ts.slice(k + 1).find((x) => x.kind === 'close' && x.tag === 'script');
      edits.push({ at: t.start, end: close ? close.end : t.selfClosing ? t.end : html.length, text: '' });
      continue;
    }
    const attrs = attrsOf(t.text);
    if (t.tag === 'meta' && attrs.some((a) => a.name === 'http-equiv')) {
      edits.push({ at: t.start, end: t.end, text: '' });
      continue;
    }
    const events = attrs.filter((a) => /^on/.test(a.name));
    if (!events.length) continue;
    let text = t.text;
    for (const a of [...events].reverse()) text = text.slice(0, a.start) + text.slice(a.end);
    edits.push({ at: t.start, end: t.end, text });
  }
  let out = html;
  for (const e of edits.sort((a, b) => b.at - a.at)) {
    // script 를 지운 범위 안의 다른 편집은 이미 지워졌다
    out = out.slice(0, e.at) + e.text + out.slice(e.end);
  }
  return out.replace(/<(\/?script)/gi, '&lt;$1');
}

/** 화면을 넣은 파일의 쪽 CSS. </style 과 <!-- 는 style 요소를 끝내거나 숨기므로 CSS 의 이스케이프(\3C)로 적는다. */
export const composeCss = (css: string) => css.replace(/<(\/style|!--)/gi, '\\3C $1');
