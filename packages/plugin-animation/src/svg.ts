// 그림을 SVG 글로 적는다(docs/ko/plugins/animation.md 9절).
// - stillSvg: 한 순간의 그림. 화면이 이것을 넣어 두고 재생 위치가 바뀔 때마다 요소의 속성을 고친다. 부품 하나가 요소 하나다.
// - movingSvg: 스스로 움직이는 파일. 움직임은 <style> 안의 CSS 애니메이션이고 스크립트는 없다. 요소의 속성에는 첫 순간의 값을
//   적어, CSS 애니메이션을 모르는 곳(코어의 PNG 만들기)에서는 첫 순간의 그림이 보인다.
// 부품의 id 는 id 속성, 이름은 data-name, 묶음은 <g> 다. 글은 검사를 거친 record 의 숫자와 색과 다시 적은 d 로만 만든다.
import { fmt, type Geo, type ShapeContent, type Vec } from './geometry.ts';
import { htmlPage, htmlPart, type HtmlPart } from '@aic/plugin-sdk/html-page';
import { frameAt, stateAt, type Model, type PartNode } from './model.ts';
import { HTML_SCRIPT, HTML_SCRIPT_SHA256 } from './html-source.js';
import { MO_BEZIER, type Ease, type KeyValue, type MotionState, type Prop, type TrackKey } from './motion.js';

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const n = (v: unknown) => fmt(v as number);

const isUnit = (st: MotionState) => st.move[0] === 0 && st.move[1] === 0 && st.rotate === 0 && st.scale[0] === 1 && st.scale[1] === 1;

/** 상태의 배치를 SVG 의 transform 글로. 행렬(moMatrix)과 같은 순서다. */
export function transformText(st: MotionState): string | null {
  if (isUnit(st)) return null;
  const out: string[] = [];
  if (st.move[0] !== 0 || st.move[1] !== 0) out.push(`translate(${fmt(st.move[0])} ${fmt(st.move[1])})`);
  if (st.rotate !== 0 || st.scale[0] !== 1 || st.scale[1] !== 1) {
    const pivot: Vec = st.pivot ?? [0, 0];
    out.push(`translate(${fmt(pivot[0])} ${fmt(pivot[1])})`);
    if (st.rotate !== 0) out.push(`rotate(${fmt(st.rotate)})`);
    if (st.scale[0] !== 1 || st.scale[1] !== 1) out.push(st.scale[0] === st.scale[1] ? `scale(${fmt(st.scale[0])})` : `scale(${fmt(st.scale[0])} ${fmt(st.scale[1])})`);
    out.push(`translate(${fmt(-pivot[0])} ${fmt(-pivot[1])})`);
  }
  return out.join(' ');
}

function geoAttrs(shape: ShapeContent['shape'], g: Geo): string {
  if (shape === 'rect') return `x="${n(g.x)}" y="${n(g.y)}" width="${n(g.w)}" height="${n(g.h)}"${(g.rx as number) > 0 ? ` rx="${n(g.rx)}"` : ''}`;
  if (shape === 'circle') return `cx="${n(g.cx)}" cy="${n(g.cy)}" r="${n(g.r)}"`;
  if (shape === 'ellipse') return `cx="${n(g.cx)}" cy="${n(g.cy)}" rx="${n(g.rx)}" ry="${n(g.ry)}"`;
  if (shape === 'line') return `x1="${n(g.x1)}" y1="${n(g.y1)}" x2="${n(g.x2)}" y2="${n(g.y2)}"`;
  if (shape === 'polygon') return `points="${(g.points as Vec[]).map((p) => `${fmt(p[0])},${fmt(p[1])}`).join(' ')}"`;
  return `d="${esc(String(g.d))}"`;
}

/** 요소 하나의 여는 글. transform 은 주는 대로 적는다(null 이면 없다). prefix 는 id 앞에 붙인다(한 쪽에 그림이 여럿일 때, movingPart). */
function openTag(node: PartNode, st: MotionState, transform: string | null, prefix = ''): { tag: string; attrs: string } {
  const c = node.c;
  const head = `id="${prefix}${node.id}"${c.name ? ` data-name="${esc(c.name)}"` : ''}`;
  const tail = `${st.opacity !== 1 ? ` opacity="${fmt(st.opacity)}"` : ''}${transform ? ` transform="${transform}"` : ''}`;
  if (c.kind === 'group') return { tag: 'g', attrs: `${head}${tail}` };
  const fill = c.shape === 'line' ? '' : ` fill="${st.fill ?? 'none'}"`;
  const stroke = st.stroke ? ` stroke="${st.stroke}" stroke-width="${fmt(c.strokeWidth)}"` : '';
  return { tag: c.shape, attrs: `${head} ${geoAttrs(c.shape, c.geo)}${fill}${stroke}${tail}` };
}

/** 보이는 범위. 그림 단위이고 그림 밖으로 나가도 된다(나간 곳은 비어 있다). */
export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function header(m: Model, comment?: string, box?: ViewBox): string[] {
  const { width, height } = m.canvas!.c;
  const b = box ?? { x: 0, y: 0, w: width, h: height };
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(b.w)}" height="${fmt(b.h)}" viewBox="${fmt(b.x)} ${fmt(b.y)} ${fmt(b.w)} ${fmt(b.h)}">`];
  if (comment) out.push(`  <!-- ${comment.replace(/--/g, '- -')} -->`);
  return out;
}

/**
 * t 초의 그림. 그림이 없으면 null 이다. 부품 하나가 요소 하나이고 배치는 그 요소의 transform 에 적는다.
 * box 를 주면 그 범위만 보이는 그림이다(AI 의 보기 조건 region, part). 그리는 요소는 같고 viewBox 와 크기만 다르다.
 */
export function stillSvg(m: Model, t: number, box?: ViewBox): string | null {
  if (!m.canvas) return null;
  const out = header(m, undefined, box);
  // 범위를 좁힌 그림에서는 범위 밖에 통째로 있는 부품을 적지 않는다. 보이지 않는 부품이고, 코어의 그리는 프로그램(resvg)은
  // 그리는 곳 밖에 통째로 있는 요소에 opacity 가 있으면 멈추기 때문이다. 경계에 걸친 것은 남기도록 1 단위를 더 본다
  const frame = box ? frameAt(m, t) : null;
  const away = (node: PartNode) => {
    if (!frame || !box) return false;
    const b = frame.get(node.id)?.box;
    return !b || b.x > box.x + box.w + 1 || b.y > box.y + box.h + 1 || b.x + b.w < box.x - 1 || b.y + b.h < box.y - 1;
  };
  const element = (node: PartNode, pad: string) => {
    if (away(node)) return;
    const st = stateAt(node, t);
    const { tag, attrs } = openTag(node, st, transformText(st));
    if (node.c.kind !== 'group' || node.children.length === 0) {
      out.push(`${pad}<${tag} ${attrs}/>`);
      return;
    }
    out.push(`${pad}<g ${attrs}>`);
    for (const k of node.children) element(k, `${pad}  `);
    out.push(`${pad}</g>`);
  };
  for (const r of m.roots) element(r, '  ');
  out.push('</svg>');
  return `${out.join('\n')}\n`;
}

// --- 움직이는 파일 ---

const TIMING: Record<Ease, string> = {
  linear: 'linear',
  'ease-in': `cubic-bezier(${MO_BEZIER['ease-in'].join(', ')})`,
  'ease-out': `cubic-bezier(${MO_BEZIER['ease-out'].join(', ')})`,
  'ease-in-out': `cubic-bezier(${MO_BEZIER['ease-in-out'].join(', ')})`,
  hold: 'step-end',
};

/** 길이에 대한 비율(%). 천분의 일 초가 600초 길이에서도 다른 값으로 적히게 소수 여섯째 자리까지 적는다. */
const percent = (t: number, duration: number) => `${String(Math.round((t / duration) * 1e8) / 1e6)}%`;

type Wrap = 'move' | 'rotate' | 'scale';
const pivotOf = (st: MotionState): Vec => st.pivot ?? [0, 0];

/** 감싸는 <g> 하나의 transform. attr 는 SVG 속성의 글, css 는 CSS 의 글이다(단위가 붙는다). 둘은 같은 행렬이다. */
function wrapTransform(kind: Wrap, value: KeyValue, pivot: Vec): { attr: string; css: string } {
  if (kind === 'move') {
    const v = value as Vec;
    return { attr: `translate(${fmt(v[0])} ${fmt(v[1])})`, css: `translate(${fmt(v[0])}px, ${fmt(v[1])}px)` };
  }
  const [px, py] = pivot;
  const around = (attr: string, css: string) => ({
    attr: `translate(${fmt(px)} ${fmt(py)}) ${attr} translate(${fmt(-px)} ${fmt(-py)})`,
    css: `translate(${fmt(px)}px, ${fmt(py)}px) ${css} translate(${fmt(-px)}px, ${fmt(-py)}px)`,
  });
  if (kind === 'rotate') return around(`rotate(${fmt(value as number)})`, `rotate(${fmt(value as number)}deg)`);
  const s = value as Vec;
  return around(`scale(${fmt(s[0])} ${fmt(s[1])})`, `scale(${fmt(s[0])}, ${fmt(s[1])})`);
}

/**
 * 한 속성의 키프레임을 CSS 의 @keyframes 로. 첫 키프레임 앞과 마지막 키프레임 뒤는 그 값으로 머무르게 0% 와 100% 를 채운다.
 * 변하는 방식은 키프레임마다의 animation-timing-function 으로 적는다(그 키프레임에서 다음 키프레임까지).
 */
function keyframesText(name: string, keys: readonly TrackKey[], duration: number, decl: (v: KeyValue) => string): string {
  const stops: Array<{ at: string; body: string }> = [];
  const push = (t: number, k: TrackKey, timing: string | null) => {
    const at = percent(t, duration);
    const body = `${decl(k.value)}${timing ? ` animation-timing-function: ${timing};` : ''}`;
    // 반올림해 같은 비율이 된 키프레임은 뒤의 것으로 바꾼다(같은 비율을 두 번 적으면 브라우저가 합쳐 읽는다)
    if (stops.length && stops[stops.length - 1].at === at) stops[stops.length - 1] = { at, body };
    else stops.push({ at, body });
  };
  if (keys[0].t > 0) push(0, keys[0], 'linear');
  keys.forEach((k, i) => push(k.t, k, i + 1 < keys.length ? TIMING[k.ease] : k.t < duration ? 'linear' : null));
  const last = keys[keys.length - 1];
  if (last.t < duration) push(duration, last, null);
  return `@keyframes ${name} {\n${stops.map((s) => `  ${s.at} { ${s.body} }`).join('\n')}\n}`;
}

/**
 * 스스로 움직이는 SVG 글. 그림이 없으면 null 이다. comment 는 파일에만 넣는 출처 한 줄이다.
 * 옮김, 돌림, 크기는 속성마다 키프레임의 시각과 변하는 방식이 달라 한 요소의 transform 하나로 적지 못한다. 그런 키프레임이 있는
 * 부품은 속성마다 감싸는 <g>(id 는 pt3-move 같은 것)를 두고 그 <g> 의 transform 을 따로 움직인다. 기준점은 transform 글 안에 적는다.
 */
export function movingSvg(m: Model, comment?: string, prefix = ''): string | null {
  if (!m.canvas) return null;
  const { duration, loop } = m.canvas.c;
  const css: string[] = [];
  const play = (name: string) => `${name} ${fmt(duration)}s linear ${loop ? 'infinite' : '1'} both`;
  const body: string[] = [];
  const element = (node: PartNode, pad: string) => {
    const st = stateAt(node, 0);
    const tracks = node.tracks;
    const wraps: Wrap[] = [];
    const split = Boolean(tracks.move || tracks.rotate || tracks.scale);
    if (split) {
      if (tracks.move || st.move[0] !== 0 || st.move[1] !== 0) wraps.push('move');
      if (tracks.rotate || st.rotate !== 0) wraps.push('rotate');
      if (tracks.scale || st.scale[0] !== 1 || st.scale[1] !== 1) wraps.push('scale');
    }
    let inner = pad;
    for (const w of wraps) {
      const id = `${prefix}${node.id}-${w}`;
      body.push(`${inner}<g id="${id}" transform="${wrapTransform(w, st[w], pivotOf(st)).attr}">`);
      const keys = tracks[w];
      if (keys) {
        css.push(keyframesText(id, keys, duration, (v) => `transform: ${wrapTransform(w, v, pivotOf(st)).css};`));
        css.push(`#${id} { animation: ${play(id)}; }`);
      }
      inner += '  ';
    }
    // 불투명도와 색은 요소 자신에 움직임을 붙인다
    const own: string[] = [];
    for (const prop of ['opacity', 'fill', 'stroke'] as Prop[]) {
      const keys = tracks[prop];
      if (!keys) continue;
      const name = `${prefix}${node.id}-${prop}`;
      css.push(keyframesText(name, keys, duration, (v) => `${prop}: ${typeof v === 'number' ? fmt(v) : String(v)};`));
      own.push(play(name));
    }
    if (own.length) css.push(`#${prefix}${node.id} { animation: ${own.join(', ')}; }`);
    const { tag, attrs } = openTag(node, st, split ? null : transformText(st), prefix);
    if (node.c.kind !== 'group' || node.children.length === 0) body.push(`${inner}<${tag} ${attrs}/>`);
    else {
      body.push(`${inner}<g ${attrs}>`);
      for (const k of node.children) element(k, `${inner}  `);
      body.push(`${inner}</g>`);
    }
    for (let i = wraps.length - 1; i >= 0; i -= 1) body.push(`${pad}${'  '.repeat(i)}</g>`);
  };
  for (const r of m.roots) element(r, '  ');
  const out = header(m, comment);
  if (css.length) out.push('  <style>', ...css.join('\n').split('\n').map((l) => `    ${l}`), '  </style>');
  out.push(...body, '</svg>');
  return `${out.join('\n')}\n`;
}

// --- HTML 파일과 HTML 부분 ---

/** 움직이는 그림 부분의 부분 이름(data-aic-part). 플러그인 id 다. */
export const ANIMATION_PART = 'aic.animation';

/**
 * 움직이는 그림 부분의 CSS. [data-aic-part="aic.animation"] 아래로 좁혀 쓴다. 그림은 제 크기를 넘지 않고 칸이 좁으면 줄어든다. 누르면 멈추는 것은
 * CSS 가 한다. 그림과 그 안의 모든 요소의 움직임을 멈춘다(고정 스크립트는 paused 만 붙였다 뗀다).
 * 키워 채우는 곳(data-aic-grow 안, 화면을 넣은 발표 자료, rawdev 2026-12-05 "채우도록 바꿔")에서는 그림이 제 크기에서 멈추지 않고 부분을 채운다.
 * 부분에 높이가 있으면 그 안에 그림의 가로세로 비를 지켜 가운데에 맞추고(svg 의 viewBox 와 preserveAspectRatio 의 기본값), 높이가 없으면
 * 너비에 맞춘 그림의 높이가 부분의 높이다. 높이의 한도는 쪽의 CSS 가 정한다(발표 자료는 페이지 높이). 그 밖의 쪽에서는 전과 같다.
 */
const PART_CSS = [
  '[data-aic-part="aic.animation"] svg { display: block; max-width: 100%; height: auto; cursor: pointer; }',
  '[data-aic-part="aic.animation"] svg.paused, [data-aic-part="aic.animation"] svg.paused * { animation-play-state: paused !important; }',
  '[data-aic-grow] [data-aic-part="aic.animation"] { display: flex; flex-direction: column; }',
  '[data-aic-grow] [data-aic-part="aic.animation"] > [data-aic-stage] { flex: 1 1 auto; min-height: 0; }',
  '[data-aic-grow] [data-aic-part="aic.animation"] > [data-aic-stage] > svg { width: 100%; height: 100%; max-width: none; }',
].join('\n');

/**
 * 움직이는 그림 부분 하나(SDK 의 htmlPart). 그림이 없으면 null 이다. 무대에는 movingSvg 의 그림이 그대로 들고, 고정 스크립트(viewer.js 의
 * moPartStart)는 그림에 누름을 달 뿐 데이터를 읽지 않는다. prefix 는 그림의 id 와 @keyframes 이름 앞에 붙는다. 한 쪽에 움직이는 그림이 여럿이면
 * 그 이름이 문서 전체에 걸려 겹치므로 다른 쪽에 넣는 부분(renderPart)은 인스턴스 id 를 붙인다. 작업에서 온 글(제목, 부품 이름)은 바꿔 적는다.
 */
export function movingPart(m: Model, title: string, prefix = ''): HtmlPart | null {
  const svg = movingSvg(m, undefined, prefix);
  if (!svg) return null;
  return htmlPart({ plugin: ANIMATION_PART, label: `Animation: ${title}`, zoom: false, content: svg.trimEnd(), css: PART_CSS, script: HTML_SCRIPT, hash: HTML_SCRIPT_SHA256 });
}

/**
 * 움직이는 SVG 를 가운데에 놓은 HTML 파일. 그림을 누르면 멈추고 다시 누르면 이어진다. 그림은 움직이는 그림 부분 하나(movingPart)이고 쪽은
 * SDK 의 htmlPage 가 엮는다. 작업에서 온 글(제목, 부품 이름)은 <title> 과 SVG 의 속성에만 바꿔 적어 든다. 실행되는 것은 고정 스크립트뿐이고
 * CSP 가 그 sha256 만 허락한다. 바깥 주소는 하나도 없다.
 */
export function movingHtml(m: Model, title: string, comment?: string): string | null {
  const part = movingPart(m, title);
  if (!part || !m.canvas) return null;
  const { width, height } = m.canvas.c;
  return htmlPage({
    title,
    meta: comment,
    css: [
      'html, body { height: 100%; margin: 0; }',
      'body { display: flex; align-items: center; justify-content: center; background: #f5f5f2; }',
      `[data-aic-part="aic.animation"] { width: min(96vw, calc(96vh * ${fmt(width)} / ${fmt(height)})); }`,
      '[data-aic-part="aic.animation"] svg { width: 100%; }',
    ].join('\n'),
    body: [part],
  });
}
