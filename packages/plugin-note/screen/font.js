// 너비 400 노트의 글꼴(Pretendard, OFL 1.1). 기기마다 줄이 같은 곳에서 나뉘어야 블록에 붙은 선이 글에서 벗어나지 않으므로 글꼴을 화면 안에 둔다.
// 원본은 fonts/pretendard 의 woff2 조각(굵기 400 과 700 에 92개씩)이고, build.mjs 가 화면의 끝에 있는 #note-font 칸에 JSON 으로 넣는다.
// 너비 800 노트는 이 칸을 읽지 않는다. 400 노트는 쓰인 글자의 조각만 글꼴로 만들고, 저장 파일에도 그 조각만 넣는다.
// document.fonts.ready 는 아직 쓰이지 않은 글꼴을 기다리지 않으므로 믿지 않고, 조각마다 읽혔는지(status) 본다.
import { byId } from './dom.js';

const FAMILY = 'Pretendard';
/** 화면에 넣은 굵기. 600 과 650 은 700 으로 그린다. */
export const FONT_WEIGHTS = [400, 700];
/** 영어 글자와 숫자는 늘 읽어 둔다. 첨삭의 번호처럼 작업에 없는 글자도 노트에 나온다. */
const ALWAYS = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');

/** unicode-range 의 목록을 [처음, 끝, 조각 번호] 로. 처음 글자의 차례로 둔다. */
export function fontSpans(ranges) {
  return ranges.flatMap((r, i) => r.split(',').map((p) => {
    const [a, b] = p.trim().slice(2).split('-').map((h) => parseInt(h, 16));
    return [a, b ?? a, i];
  })).sort((x, y) => x[0] - y[0]);
}

/** 글을 그리는 데 드는 조각의 번호. 글꼴에 없는 글자(한자 대부분, 그림 글자)에는 조각이 없고 기기의 글꼴로 그린다. */
export function slicesOf(spans, text) {
  const out = new Set();
  for (const ch of new Set(text)) {
    const c = ch.codePointAt(0);
    let lo = 0;
    let hi = spans.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [a, b, i] = spans[mid];
      if (c < a) hi = mid - 1;
      else if (c > b) lo = mid + 1;
      else { out.add(i); break; }
    }
  }
  return [...out].sort((x, y) => x - y);
}

let data = null;
/** #note-font 의 내용. 칸은 화면 코드 뒤에 있어서 문서를 끝까지 읽은 뒤에 읽는다. */
async function fontData() {
  if (data) return data;
  if (document.readyState === 'loading') await new Promise((r) => { document.addEventListener('DOMContentLoaded', r, { once: true }); });
  if (!data) {
    const d = JSON.parse(byId('note-font').textContent);
    data = { ...d, spans: fontSpans(d.ranges) };
  }
  return data;
}

const srcOf = (d, weight, i) => `url(${d.slices[weight][i]}) format("woff2")`;
const faces = new Map(); // `${굵기}/${조각}` → FontFace

/**
 * 글(text)을 그리는 데 드는 조각을 읽는다. withMath 면 수식과 코드에 쓰는 KaTeX 의 글꼴도 읽는다. 모두 읽히면 true 다.
 * 이것이 끝난 뒤에 노트를 그려야 처음부터 줄이 제자리에서 나뉜다.
 */
export async function loadNoteFont(text, withMath) {
  const d = await fontData();
  const want = [];
  for (const i of slicesOf(d.spans, ALWAYS + text)) {
    for (const weight of FONT_WEIGHTS) {
      const key = `${weight}/${i}`;
      if (!faces.has(key)) {
        const face = new FontFace(FAMILY, srcOf(d, weight, i), { weight: String(weight), unicodeRange: d.ranges[i] });
        document.fonts.add(face);
        faces.set(key, face);
      }
      want.push(faces.get(key));
    }
  }
  if (withMath) for (const f of document.fonts) if (/^["']?KaTeX_/.test(f.family)) want.push(f);
  await Promise.all(want.map((f) => (f.status === 'loaded' ? null : f.load().catch(() => null))));
  return want.every((f) => f.status === 'loaded');
}

/** 수식 안에서 이 글꼴로 그리는 글자(note.css): KaTeX 의 글꼴에 없는 한글과 한글 낱자, 동그라미 숫자, 단위 글자들이다. */
const NOT_MATH = /[\u1100-\u11ff\u2103\u2109\u2460-\u24ff\u3000-\ud7ff\uff00-\uffef]/g;

/**
 * 저장 파일에 넣을 글꼴의 CSS. 그려 둔 노트(root)의 글자를 굵기마다 모아 그 조각만 넣는다. 수식의 글자는 KaTeX 의 글꼴에 없는 것만 넣고, 차트의 글은
 * 다른 글꼴이다.
 */
export async function noteFontCss(root) {
  const d = await fontData();
  const used = new Map(FONT_WEIGHTS.map((w) => [w, '']));
  const weights = new Map();
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const e = n.parentElement;
    if (e.closest('svg, .katex-mathml')) continue;
    const text = e.closest('.katex') ? (n.data.match(NOT_MATH) ?? []).join('') : n.data;
    if (!text) continue;
    if (!weights.has(e)) weights.set(e, Number(getComputedStyle(e).fontWeight) > 500 ? 700 : 400);
    const w = weights.get(e);
    used.set(w, used.get(w) + text);
  }
  const rules = [];
  for (const [w, text] of used) for (const i of slicesOf(d.spans, text)) rules.push(`@font-face{font-family:${FAMILY};font-style:normal;font-weight:${w};src:${srcOf(d, w, i)};unicode-range:${d.ranges[i]}}`);
  return rules.length ? [`/* ${d.credit} */`, ...rules].join('\n') : '';
}
