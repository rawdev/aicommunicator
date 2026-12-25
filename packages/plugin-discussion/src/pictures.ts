// 토론의 글에 붙이는 SVG 그림의 검사와 크기(docs/ko/design/turn-taking.md 9절). QuickJS 안에서 도는 순수 함수다.
//
// 막을 것을 찾지 않고 받을 것을 정한다. 요소, 속성, CSS 속성은 아래 목록에 있는 것만, 값은 정한 모양만 받는다. 그리고 받은 글을 그대로 저장하지 않고
// 읽은 것으로 새로 적는다. 그래서 검사가 읽은 것과 브라우저가 읽는 것이 다를 수 없다(속성 안의 줄바꿈, 따옴표 안의 괄호, 주석으로 자른 낱말). 화면과 저장한
// HTML 은 그림을 <img> 로만 보이므로 스크립트와 바깥 주소는 이 검사가 아니어도 돌지 않는다. 검사가 맡는 것은 셋이다: 짧은 코드가 사람의 화면이나 코어의
// 그리기를 멈추는 것, 브라우저와 resvg 가 다르게 그리는 것, 그리고 AI 가 무엇을 고칠지 한 번에 아는 것이다.

export const SVG_NS = 'http://www.w3.org/2000/svg';
/**
 * use, marker, clipPath 로 되풀이한 것까지 더한 한도. 그리기가 느린 순서로 정했다(2026-12-24, 768픽셀, 이 PC): 화면을 다 덮는 요소는 코어에서 하나에
 * 2ms, 그라디언트나 투명도나 clipPath 가 있으면 4~6ms, 글자는 한글 하나에 5ms 이고, 기본 글꼴에 없는 글자를 찾는 시간이 <text> 와 <tspan> 마다 더 든다(searchOf). 브라우저는 그래픽카드가 없어도 훨씬 빠르다. side 는 좌표와 크기, scale 은 겹친 배율이다.
 */
export const SVG_LIMITS = { chars: 20_000, draws: 3_000, points: 20_000, letters: 1_500, dashes: 50_000, depth: 40, side: 100_000, least: 0.000001, ratio: 50, scale: 200, fontSize: 500, rules: 100, problems: 5 } as const;

/** 고칠 것을 적은 거절. 부르는 쪽이 자기 거절로 바꾼다. */
export class BadSvg extends Error {}

// ---- 받는 것 ----

const SHAPES = ['rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path'];
const LINES = ['line', 'polyline', 'polygon', 'path'];
const GRADIENTS = ['linearGradient', 'radialGradient'];
const ABOUT = ['title', 'desc'];
const ANY = ['svg', 'g', 'defs', 'symbol', 'use', 'text', 'style', 'marker', 'clipPath', ...GRADIENTS, ...SHAPES, ...ABOUT];
/** 요소마다 그 안에 둘 수 있는 것. marker 와 clipPath 안에는 모양만 두어, 되풀이가 겹치는 것은 use 하나뿐이게 한다 */
const INSIDE: Record<string, string[]> = {
  svg: ANY, g: ANY, defs: ANY, symbol: ANY,
  marker: ['g', ...SHAPES, ...ABOUT], clipPath: [...SHAPES, ...ABOUT],
  text: ['tspan', ...ABOUT], tspan: ['tspan', ...ABOUT],
  ...Object.fromEntries(GRADIENTS.map((n) => [n, ['stop', ...ABOUT]])),
  ...Object.fromEntries([...SHAPES, 'use', 'stop'].map((n) => [n, ABOUT])),
  style: [], title: [], desc: [],
};
const ELEMENT_HINTS: Record<string, string> = {
  script: 'Scripts are not allowed', foreignobject: 'Use text and tspan for words', image: 'Draw it with shapes. Pictures inside the SVG are not allowed',
  filter: 'For a shadow, draw a second shape in a light gray behind the first', mask: 'Use clipPath, or draw the shape itself', pattern: 'Draw the lines or dots with one path, or with use',
  textpath: 'Use text', br: 'Use a tspan with x and dy for a new line', p: 'Use text', div: 'Use g and text', span: 'Use tspan', a: 'Leave the link out and keep what is inside',
  ...Object.fromEntries(['animate', 'animatemotion', 'animatetransform', 'set'].map((n) => [n, 'The picture must be still'])),
};
/** 그림에 상관이 없어 적지 않고 버리는 속성 */
const DROPPED = /^(data-.*|aria-.*|role|lang|tabindex|focusable|pointer-events|cursor|version|baseProfile|xmlns:.*|(?!xlink:href$|xml:space$)[\w.-]+:.*)$/;

const NUM = String.raw`[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?`;
const ID = '[A-Za-z_][\\w.-]*';
const whole = (source: string) => new RegExp(`^(?:${source})$`);
const words = (...xs: string[]) => whole(xs.join('|'));
const IS_ID = whole(ID);
const IS_NUM = whole(NUM);
const NUMS = new RegExp(NUM, 'g');
const PATH_TOKEN = new RegExp(`\\s*,?\\s*(?:(${NUM})|([A-Za-z])|$)`, 'y');
const PATH_FLAG = /\s*,?\s*([01])/y;
const REF = whole(String.raw`url\(\s*(["']?)#(${ID})\1\s*\)`);
const LENGTH = whole(`(${NUM})(px|%|)`);
const TEXT_LENGTH = whole(`(${NUM})(px|em|%|)`);
const SHARE = whole(`(${NUM})(%|)`);
/** 브라우저와 resvg 가 같게 읽는 색만: 이름, #, 정수나 % 로 된 rgb, hsl. 투명도는 0에서 1의 수로 */
const COLOR = whole(`#[0-9a-fA-F]{3,4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|[a-zA-Z]{3,24}|(?:rgba?\\(\\s*(?:\\d{1,3}(?:\\s*,\\s*\\d{1,3}){2}|${NUM}%(?:\\s*,\\s*${NUM}%){2})|hsla?\\(\\s*${NUM}(?:\\s*,\\s*${NUM}%){2})(?:\\s*,\\s*${NUM})?\\s*\\)`);
const FONT_NAME = /^[\p{L}\p{N} _.+-]+$/u;

type Kind = RegExp | 'family' | 'paint' | 'color' | 'length' | 'size' | 'share' | 'dash';
/** 속성으로도 CSS 로도 받는 것과 그 값의 모양. 브라우저와 resvg 가 같게 그리는 것만 둔다 */
const STYLES: Record<string, Kind> = {
  fill: 'paint', stroke: 'paint', color: 'color', 'stop-color': 'color',
  opacity: 'share', 'fill-opacity': 'share', 'stroke-opacity': 'share', 'stop-opacity': 'share',
  'stroke-width': 'length', 'stroke-dashoffset': 'length', 'stroke-miterlimit': 'length', 'letter-spacing': 'length', 'word-spacing': 'length',
  'stroke-dasharray': 'dash', 'font-size': 'size', 'font-family': 'family',
  'stroke-linecap': words('butt', 'round', 'square'), 'stroke-linejoin': words('miter', 'round', 'bevel'),
  'fill-rule': words('nonzero', 'evenodd'), 'clip-rule': words('nonzero', 'evenodd'),
  'font-weight': words('normal', 'bold', 'bolder', 'lighter', '[1-9]00'), 'font-style': words('normal', 'italic', 'oblique'),
  'text-anchor': words('start', 'middle', 'end'), 'text-decoration': words('none', 'underline', 'line-through', 'overline'),
  'dominant-baseline': words('auto', 'middle', 'central', 'hanging', 'alphabetic'),
  display: words('none', 'inline', 'block'), visibility: words('visible', 'hidden'), overflow: words('visible', 'hidden'),
  'paint-order': words('normal', '(fill|stroke|markers)( (fill|stroke|markers)){0,2}'),
  'shape-rendering': words('auto', 'crispEdges', 'geometricPrecision', 'optimizeSpeed'), 'text-rendering': words('auto', 'optimizeLegibility', 'geometricPrecision', 'optimizeSpeed'),
};
const STYLE_HINTS: Record<string, string> = {
  'alignment-baseline': 'Use dominant-baseline', background: 'Draw a rect behind the rest', 'background-color': 'Draw a rect behind the rest',
  filter: 'For a shadow, draw a second shape in a light gray behind the first', font: 'Write font-size, font-weight and font-family',
  ...Object.fromEntries(['marker', 'marker-start', 'marker-mid', 'marker-end', 'clip-path'].map((n) => [n, 'Write it as an attribute of each element that needs it'])),
  ...Object.fromEntries(['transform', 'rx', 'ry', 'x', 'y', 'width', 'height', 'cx', 'cy', 'r', 'd'].map((n) => [n, 'Write it as an attribute of the element'])),
};
/** 그림에 상관이 없어 버리는 CSS */
const HARMLESS = /^(cursor|pointer-events|user-select|transition)$/;
/** 속성으로만 받는 것 */
const ATTRS: Record<string, Kind | 'textLength' | 'numbers'> = {
  ...Object.fromEntries(['width', 'height', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'refX', 'refY', 'markerWidth', 'markerHeight'].map((n) => [n, 'length' as const])),
  ...Object.fromEntries(['x', 'y', 'dx', 'dy', 'rotate'].map((n) => [n, 'textLength' as const])),
  points: 'numbers', offset: 'share', id: IS_ID, class: /^\s*[A-Za-z_-][\w-]*(\s+[A-Za-z_-][\w-]*)*\s*$/,
  orient: whole(`auto|auto-start-reverse|${NUM}(?:deg)?`), spreadMethod: words('pad', 'reflect', 'repeat'),
  ...Object.fromEntries(['gradientUnits', 'clipPathUnits'].map((n) => [n, words('userSpaceOnUse', 'objectBoundingBox')])), markerUnits: words('strokeWidth', 'userSpaceOnUse'),
  preserveAspectRatio: whole('none|xM(?:in|id|ax)YM(?:in|id|ax)(?: (?:meet|slice))?'), 'xml:space': words('preserve', 'default'),
};

// ---- XML 읽기 ----

const OPEN = /<([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
const CLOSE = /<\/([A-Za-z_][\w:.-]*)\s*>/y;
const ATTR = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** XML 이 모르는 이름 가운데 AI 가 자주 쓰는 것. 고칠 글자를 알려 준다 */
const HTML_NAMES: Record<string, string> = { nbsp: 'a space', rarr: '→', larr: '←', middot: '·', bull: '•', mdash: '—', ndash: '–', hellip: '…', times: '×', copy: '©' };

const cut = (s: string) => { const c = [...s.replace(/\s+/g, ' ')]; return c.length > 60 ? `${c.slice(0, 60).join('')}...` : c.join(''); };
const escaped = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/]]>/g, ']]&gt;');

interface Node {
  name: string;
  /** 저장할 속성. 검사를 지나 새로 적은 값이다 */
  attrs: [string, string][];
  children: (Node | string)[];
  /** href 가 가리키는 id */
  href?: string;
  /** url(#id) 로 가리킨 것: [속성, id] */
  refs: [string, string][];
  classes: string[];
  id?: string;
  /** 이 요소만의 크기. 안쪽과 가리킨 것은 load 가 더한다 */
  points: number;
  length: number;
  scale: number;
  /** 투명도처럼 따로 그려 합쳐야 하는 것이 있는가 */
  layer: boolean;
  /** 점선이면 길이 1에 드는 선의 수 */
  dash: number;
  /** 점선이 class 의 규칙에서만 왔는가. 규칙이 맞는지는 다 보지 않으므로 물려받을 수도 있다고 본다 */
  maybe: boolean;
  /** 물려주는 조상의 점선과 그라디언트 수. marker 안의 모양은 쓰는 선이 아니라 marker 의 조상에게서 물려받는다 */
  outer: { dash: number; paints: number };
  done?: Load | 'now';
}
/** 그리는 양. letters 는 글자(한글 하나가 1), length 는 점선을 아직 정하지 않은 선의 길이, dashes 는 점선의 수, depth 와 scale 은 겹친 것 가운데 가장 큰 것이다 */
interface Load { draws: number; points: number; letters: number; length: number; dashes: number; depth: number; scale: number }
interface Rule { selectors: string[]; styles: [string, string][] }

/** 고칠 것을 모은다. 코드의 모양이 깨져 더 읽을 수 없으면 stop 이 모은 것과 함께 곧바로 거절한다. */
class Problems {
  private found = new Set<string>();
  add(message: string) { this.found.add(message); }
  stop(message: string): never {
    this.found = new Set([message, ...this.found]);
    return this.refuse();
  }
  refuse(): never {
    const all = [...this.found];
    if (all.length === 1) throw new BadSvg(all[0]);
    const shown = all.slice(0, SVG_LIMITS.problems);
    throw new BadSvg(`${all.length} things to change: ${shown.map((m, i) => `(${i + 1}) ${m}`).join('. ')}${all.length > shown.length ? `. And ${all.length - shown.length} more of this kind` : ''}`);
  }
  check() { if (this.found.size) this.refuse(); }
}

/** &amp; 와 &#...; 를 글자로 바꾼다. 줄바꿈은 새로 적어도 같은 글이 되게 \n 하나로 맞춘다. */
function decoded(text: string, p: Problems): string {
  return text.replace(/&([^;&\s]{0,12};)?/g, (_m, ref: string | undefined) => {
    const name = ref?.slice(0, -1) ?? '';
    if (Object.hasOwn(NAMED, name)) return NAMED[name];
    const n = /^#\d+$/.test(name) ? Number(name.slice(1)) : /^#x[0-9a-f]+$/i.test(name) ? parseInt(name.slice(2), 16) : -1;
    if (n === 9 || n === 10 || n === 13 || (n >= 32 && n < 0xd800) || (n >= 0xe000 && n < 0xfffe) || (n >= 0x10000 && n <= 0x10ffff)) return String.fromCodePoint(n);
    p.add(Object.hasOwn(HTML_NAMES, name) ? `"&${name};" is not valid in SVG. Write ${HTML_NAMES[name]} itself` : ref ? `"&${cut(ref)}" is not valid here. Write the character itself` : 'A single & is not valid. Write it as &amp;');
    return '';
  }).replace(/\r\n?/g, '\n');
}

// ---- 값 읽기 ----

/** 0에 아주 가까운 수도 받지 않는다. 나눈 값이 무한대가 되면 아래의 한도가 모두 소용없다. */
const numberOf = (text: string) => { const n = Number(text); return n === 0 || (Math.abs(n) >= SVG_LIMITS.least && Math.abs(n) <= SVG_LIMITS.side) ? n : NaN; };
const tooFar = `Numbers go up to ${SVG_LIMITS.side}, and a number under 0.000001 is written as 0`;

/** 좌표 목록이나 path 의 꼭짓점 수와 선의 길이(위쪽 한도). 읽을 수 없으면 까닭이다. */
function outline(d: string): { points: number; length: number } | string {
  const ARGS: Record<string, string> = { M: 'nn', L: 'nn', H: 'n', V: 'n', C: 'nnnnnn', S: 'nnnn', Q: 'nnnn', T: 'nn', A: 'nnnffnn', Z: '' };
  let [i, x, y, startX, startY, points, length] = [0, 0, 0, 0, 0, 0, 0];
  let command = '';
  /** 바로 앞 곡선의 마지막 조절점. S 와 T 는 이것을 뒤집어 쓴다 */
  let last: { of: string; x: number; y: number } | null = null;
  const where = () => `near "${cut(d.slice(Math.max(0, i - 10), i + 15))}"`;
  for (;;) {
    PATH_TOKEN.lastIndex = i;
    const m = PATH_TOKEN.exec(d);
    if (!m) return where();
    if (m[2] !== undefined) {
      command = m[2];
      i = PATH_TOKEN.lastIndex;
      if (!Object.hasOwn(ARGS, command.toUpperCase()) || (!points && command.toUpperCase() !== 'M')) return where();
    } else if (m[1] === undefined) return { points, length };
    else if (!command || command.toUpperCase() === 'Z') return where();
    const kind = command.toUpperCase();
    const args: number[] = [];
    for (const type of ARGS[kind]) {
      const re = type === 'f' ? PATH_FLAG : PATH_TOKEN;
      re.lastIndex = i;
      const v = re.exec(d);
      const n = v?.[1] === undefined ? NaN : numberOf(v[1]);
      if (Number.isNaN(n)) return where();
      args.push(n);
      i = re.lastIndex;
    }
    const relative = command !== kind;
    const [fromX, fromY] = [x, y];
    const pairs: [number, number][] = [];
    if (kind === 'Z') pairs.push([startX, startY]);
    else if (kind === 'H') pairs.push([args[0] + (relative ? x : 0), y]);
    else if (kind === 'V') pairs.push([x, args[0] + (relative ? y : 0)]);
    else for (let k = kind === 'A' ? 5 : 0; k < args.length; k += 2) pairs.push([args[k] + (relative ? x : 0), args[k + 1] + (relative ? y : 0)]);
    const family = 'CS'.includes(kind) ? 'C' : 'QT'.includes(kind) ? 'Q' : '';
    if (kind === 'S' || kind === 'T') pairs.unshift(last?.of === family ? [2 * x - last.x, 2 * y - last.y] : [x, y]);
    // 곡선은 조절점을 이은 선보다 길지 않다
    if (kind !== 'M') for (const [nx, ny] of pairs) [length, x, y] = [length + Math.hypot(nx - x, ny - y), nx, ny];
    if (kind === 'A') {
      // 호는 그 타원의 둘레보다 길지 않다. 두 점이 멀면 타원이 닿을 때까지 커진다
      const [rx, ry] = [Math.abs(args[0]), Math.abs(args[1])];
      if (rx && ry) length += 7 * Math.max(rx, ry) + 4 * Math.hypot(x - fromX, y - fromY) * Math.max(rx / ry, ry / rx);
    }
    last = family ? { of: family, x: pairs.at(-2)![0], y: pairs.at(-2)![1] } : null;
    [x, y] = pairs.at(-1)!;
    if (Math.abs(x) > SVG_LIMITS.side || Math.abs(y) > SVG_LIMITS.side) return `${where()}. ${tooFar}`;
    if (kind === 'M') {
      [startX, startY] = [x, y];
      // M 뒤에 이어진 좌표는 선이다
      command = relative ? 'l' : 'L';
    }
    points += 1;
  }
}

const TRANSFORM = new RegExp(`\\s*,?\\s*(translate|scale|rotate|skewX|skewY|matrix)\\s*\\(\\s*(${NUM}(?:(?:\\s*,\\s*|\\s+)${NUM})*)\\s*\\)`, 'y');
/** transform 의 배율(위쪽 한도). 읽을 수 없으면 NaN 이다. */
function scaleOf(value: string): number {
  const counts: Record<string, number[]> = { translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1], matrix: [6] };
  let [i, scale] = [0, 1];
  while (value.slice(i).trim() !== '') {
    TRANSFORM.lastIndex = i;
    const m = TRANSFORM.exec(value);
    const n = (m?.[2].match(NUMS) ?? []).map(numberOf);
    if (!m || n.some(Number.isNaN) || !counts[m[1]].includes(n.length)) return NaN;
    if (m[1] === 'scale') scale *= Math.max(...n.map(Math.abs));
    if (m[1] === 'matrix') scale *= Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]) + Math.abs(n[3]);
    if (m[1].startsWith('skew')) scale *= 1 + Math.abs(Math.tan((n[0] * Math.PI) / 180));
    i = TRANSFORM.lastIndex;
  }
  return scale;
}
function boxOf(value: string): { width: number; height: number } | null {
  const n = value.trim().split(/\s*,\s*|\s+/).map((x) => (IS_NUM.test(x) ? numberOf(x) : NaN));
  return n.length === 4 && !n.some(Number.isNaN) && n[2] > 0 && n[3] > 0 ? { width: n[2], height: n[3] } : null;
}

const allowedWords = (kind: Kind | 'textLength' | 'numbers'): string => {
  if (kind === IS_ID) return 'Start it with a letter, and use only plain letters, digits, _, - and .';
  // 낱말의 목록이면 그 낱말을 알려 준다
  if (kind instanceof RegExp) return /^\^\(\?:[\w|-]+\)\$$/.test(kind.source) ? `Use ${kind.source.slice(4, -2).split('|').join(', ')}` : 'Use a usual SVG value, or leave it out';
  return {
    family: 'Write font names with commas between them', paint: 'Write the color itself, such as #06c or none, or url(#id) of a gradient', color: 'Write the color itself, such as #06c', length: `Write a plain number. ${tooFar}`, textLength: `Write plain numbers. ${tooFar}`,
    numbers: `Write pairs of plain numbers. ${tooFar}`, size: `Write a plain number up to ${SVG_LIMITS.fontSize}`, share: 'Write a number from 0 to 1', dash: 'Write plain numbers, such as 6 4',
  }[kind];
};
/** 값이 그 모양이면 저장할 글, 아니면 null. */
function valueOf(kind: Kind | 'textLength' | 'numbers', raw: string): string | null {
  const v = raw.trim().replace(/\s+/g, ' ');
  if (kind instanceof RegExp) return kind.test(v) ? v.replace(/"/g, "'") : null;
  if (kind === 'family') {
    const names = v.split(',').map((x) => x.trim().replace(/^(["'])(.*)\1$/, '$2').trim());
    return names.every((x) => FONT_NAME.test(x)) ? names.map((x) => (/^[A-Za-z][\w-]*( [A-Za-z][\w-]*)*$/.test(x) ? x : `'${x}'`)).join(',') : null;
  }
  if (kind === 'paint') return COLOR.test(v) || REF.test(v) ? v.replace(REF, 'url(#$2)') : null;
  if (kind === 'color') return COLOR.test(v) ? v : null;
  const one = (x: string, re: RegExp) => { const m = re.exec(x); return m && !Number.isNaN(numberOf(m[1])) ? m : null; };
  if (kind === 'length') return one(v, LENGTH) ? v : null;
  if (kind === 'share') return one(v, SHARE) ? v : null;
  if (kind === 'size') { const m = one(v, LENGTH); return m && m[2] !== '%' && Number(m[1]) >= 0 && Number(m[1]) <= SVG_LIMITS.fontSize ? v : null; }
  if (kind === 'dash' && v === 'none') return v;
  const list = kind === 'numbers' ? (v.match(NUMS) ?? []) : v.split(/\s*,\s*|\s+/);
  if (kind === 'numbers' && (list.length % 2 || v.replace(NUMS, '').replace(/[\s,]/g, ''))) return null;
  return list.every((x) => { const m = one(x, kind === 'textLength' ? TEXT_LENGTH : LENGTH); return m && (kind !== 'dash' || (m[2] !== '%' && Number(m[1]) >= 0)); }) ? list.join(' ') : null;
}

/** CSS 속성 하나, 또는 같은 이름의 SVG 속성 하나. where 는 거절에 적는 곳이다. */
function styleOf(name: string, raw: string, where: string, p: Problems): string | null {
  if (!Object.hasOwn(STYLES, name)) {
    p.add(`${name} ${where} is not allowed. ${(Object.hasOwn(STYLE_HINTS, name) && STYLE_HINTS[name]) || 'Leave it out'}`);
    return null;
  }
  const inSheet = where.startsWith('in <style>');
  if (inSheet && REF.test(raw.trim())) {
    p.add(`${name} ${where} has url(). Write ${name}="${cut(raw.trim())}" on the element itself`);
    return null;
  }
  const v = valueOf(STYLES[name], raw);
  if (v === null) p.add(`${name} ${where} has "${cut(raw.trim())}". ${allowedWords(STYLES[name])}`);
  return v;
}
/** name: value 의 목록. 같은 이름은 마지막 것만 남긴다. */
function declarations(text: string, where: string, p: Problems, read: (name: string, value: string) => string | null): [string, string][] {
  const out = new Map<string, string>();
  for (const x of text.split(';')) {
    if (x.trim() === '') continue;
    const m = /^\s*([\w-]+)\s*:([^]*)$/.exec(x);
    if (!m) {
      p.add(`${where} has "${cut(x.trim())}". Write name: value`);
      continue;
    }
    const name = m[1].toLowerCase();
    if (HARMLESS.test(name)) continue;
    const v = read(name, m[2]);
    out.delete(name);
    if (v !== null) out.set(name, v);
  }
  return [...out];
}
/** 선택자는 요소 이름, .class, #id 를 붙인 것 셋까지를 빈칸이나 > 로 이은 것이다. */
const COMPOUND = String.raw`(?:\*|[A-Za-z]+(?:[.#][A-Za-z_-][\w-]*)*|(?:[.#][A-Za-z_-][\w-]*)+)`;
const SELECTOR = whole(`${COMPOUND}(?:(?:\\s*>\\s*|\\s+)${COMPOUND}){0,2}`);
function rulesOf(text: string, p: Problems): Rule[] {
  const css = text.split('*/').map((x) => { const at = x.indexOf('/*'); return at < 0 ? x : x.slice(0, at); }).join(' ');
  const rules: Rule[] = [];
  if (css.includes('@')) {
    p.add('<style> has an @ rule. Use only plain rules such as .box { fill: #eee }');
    return rules;
  }
  const parts = css.split('}');
  const nested = parts.pop()!.trim() !== '' || parts.some((x) => x.split('{').length !== 2);
  if (nested) p.add('<style> has a rule inside a rule, or a { or } that does not match. Use only plain rules such as .box { fill: #eee }');
  else for (const part of parts) {
    const [names, body] = part.split('{');
    const selectors = names.split(',').map((x) => x.trim().replace(/\s+/g, ' '));
    for (const x of selectors) if (!SELECTOR.test(x)) p.add(`<style> has the selector "${cut(x)}". Use an element name, .class or #id, such as .box text`);
    const where = `in <style> (${cut(names.trim())})`;
    rules.push({ selectors, styles: declarations(body, where, p, (name, value) => styleOf(name, value, where, p)) });
  }
  return rules;
}

// ---- 요소 ----

function elementOf(name: string, source: string, root: boolean, p: Problems): Node {
  const node: Node = { name, attrs: [], children: [], refs: [], classes: [], points: 0, length: 0, scale: 1, layer: false, dash: 0, maybe: false, outer: { dash: 0, paints: 0 } };
  const seen = new Set<string>();
  const at = (key: string) => `${key} of <${name}>`;
  const styled = (key: string, raw: string): string | null => {
    const v = raw.trim();
    const ref = REF.exec(v)?.[2];
    const marker = /^marker-(start|mid|end)$/.test(key);
    if (marker || key === 'clip-path') {
      if (v === 'none') return v;
      if (marker && !LINES.includes(name)) p.add(`${at(key)} is not allowed. Put it on each path, line, polyline or polygon`);
      else if (!ref) p.add(`${at(key)} has "${cut(v)}". Write url(#id) of a ${marker ? 'marker' : 'clipPath'} in the same SVG`);
      else {
        node.refs.push([key, ref]);
        return `url(#${ref})`;
      }
      return null;
    }
    const out = styleOf(key, v, `of <${name}>`, p);
    if (out !== null && ref) node.refs.push([key, ref]);
    return out;
  };
  for (const m of source.matchAll(ATTR)) {
    const key = m[1] === 'xlink:href' ? 'href' : m[1];
    let value = decoded(m[2] ?? m[3] ?? '', p).replace(/\s+/g, ' ').trim();
    // 계산으로 만든 좌표에는 6.1e-15 같은 수가 섞인다. 0으로 적는다
    if (['d', 'points', 'transform', 'gradientTransform'].includes(key)) value = value.replace(NUMS, (x) => (Number(x) !== 0 && Math.abs(Number(x)) < SVG_LIMITS.least ? '0 ' : x)).replace(/\s+/g, ' ').trim();
    if (seen.has(key)) p.add(`<${name}> has ${key} twice`);
    seen.add(key);
    let v: string | null = null;
    if (/^on/i.test(key)) p.add(`${at(key)} is an event. Leave it out`);
    else if (key === 'xmlns') {
      if (value !== SVG_NS) p.add(`xmlns must be ${SVG_NS}`);
    } else if (DROPPED.test(key) || (name === 'style' && key === 'type')) continue;
    else if (key === 'href') {
      const id = value.trim();
      if (name !== 'use' && !GRADIENTS.includes(name)) p.add(`${at(key)} is not allowed. Leave it out`);
      else if (!id.startsWith('#') || !IS_ID.test(id.slice(1))) p.add(`${at(key)} is "${cut(id)}". Only #id inside the same SVG is allowed, with an id of plain letters, digits, _ and -`);
      else [node.href, v] = [id.slice(1), id];
    } else if (key === 'style') {
      // 크기는 뿌리의 viewBox 가 정한다
      const out = declarations(value, `style of <${name}>`, p, (k, x) => (root && /^(max-)?(width|height)$|^margin$/.test(k) ? null : styled(k, x)));
      if (out.length) v = out.map(([k, x]) => `${k}:${x}`).join(';');
    } else if (key === 'viewBox' && ['svg', 'symbol', 'marker'].includes(name)) {
      if (boxOf(value)) v = value.trim();
      else if (!root) p.add(`${at(key)} must be four numbers such as 0 0 24 24, with a size over 0`);
    } else if (key === 'd' && name === 'path') {
      const line = outline(value);
      if (typeof line === 'string') p.add(`d of <path> cannot be read ${line}`);
      else [node.points, node.length, v] = [line.points, line.length, value.trim()];
    } else if (name === 'svg' && (key === 'transform' || key === 'display')) p.add(`${at(key)} is not allowed. Put it on a <g> inside`);
    else if (key === 'transform' || key === 'gradientTransform') {
      const k = scaleOf(value);
      if (Number.isNaN(k)) p.add(`${at(key)} cannot be read: "${cut(value)}"`);
      else [node.scale, v] = [node.scale * k, value.trim()];
    } else if (Object.hasOwn(ATTRS, key)) {
      const text = name === 'text' || name === 'tspan';
      const kind = ATTRS[key] === 'textLength' && !text ? 'length' : ATTRS[key];
      v = valueOf(kind, value);
      // 뿌리의 크기는 아래의 rootSize 가 본다
      if (v === null && !(root && (key === 'width' || key === 'height'))) p.add(`${at(key)} has "${cut(value)}". ${allowedWords(kind)}`);
    } else v = styled(key, value);
    if (v === null) continue;
    if (key === 'id') node.id = v;
    if (key === 'class') node.classes = v.split(/\s+/);
    node.attrs.push([key, v]);
  }
  return node;
}

/** 뿌리의 크기. 숫자인 width 와 height, 없으면 viewBox 다. 둘 다 없으면 그림의 비율을 알 수 없다. */
function rootSize(attrs: [string, string][]): { width: number; height: number } | null {
  const of = (key: string) => attrs.find(([k]) => k === key)?.[1];
  const n = (key: string) => { const m = LENGTH.exec(of(key) ?? ''); return m && m[2] !== '%' ? Number(m[1]) : 0; };
  const [width, height] = [n('width'), n('height')];
  return width > 0 && height > 0 ? { width, height } : of('viewBox') === undefined ? null : boxOf(of('viewBox')!);
}

/** 코드를 나무로 읽는다. 요소, 속성, 값, 놓인 곳을 본다. */
function read(raw: string, p: Problems): { root: Node; nodes: Node[]; rules: Rule[]; refused: Set<string> } {
  const svg = raw.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').trim().replace(/^<\?xml\s[^>]*\?>/, '');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udfff]/u.test(svg)) p.stop('The code has a control character or half of a character. Leave it out');
  const nodes: Node[] = [];
  const rules: Rule[] = [];
  /** 받지 않은 요소의 id. 이것을 가리킨 곳까지 고치라고 하지 않는다 */
  const refused = new Set<string>();
  /** 열린 요소와 그 안에 둘 수 있는 것. 받지 않는 요소면 null 이다 */
  const open: { node: Node; inside: string[] | null; css: string }[] = [];
  let root: Node | null = null;
  const words = (text: string) => {
    const last = open.at(-1);
    // 어느 글꼴에도 없는 글자는 그리는 프로그램이 글자마다 모든 글꼴을 찾아보게 한다
    const none = /[\p{Cn}\p{Co}]/u.exec(text);
    if (none) p.add(`The words have the character U+${none[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}, which fonts do not have. Leave it out`);
    if (!last) return text.trim() === '' ? undefined : p.stop(root ? `There is text outside the <svg>: "${cut(text.trim())}"` : 'Give the code of one SVG. It must start with <svg');
    if (last.node.name === 'style') last.css += text;
    else if (['text', 'tspan', 'title', 'desc'].includes(last.node.name) || text.trim() === '') last.node.children.push(text);
    else p.add(`<${last.node.name}> has the words "${cut(text.trim())}" outside a <text>`);
  };
  for (let i = 0; i < svg.length;) {
    const lt = svg.indexOf('<', i);
    const text = svg.slice(i, lt < 0 ? svg.length : lt);
    const last = open.at(-1);
    // 받지 않는 요소의 안은 다시 말하지 않는다
    if (text && (!last || last.inside)) words(decoded(text, p));
    if (lt < 0) break;
    if (svg.startsWith('<!--', lt)) {
      const end = svg.indexOf('-->', lt + 4);
      if (end < 0) p.stop('A comment is not closed');
      if (last?.node.name === 'style') p.add('<style> has a comment <!-- -->. Leave it out');
      i = end + 3;
      continue;
    }
    if (svg.startsWith('<![CDATA[', lt) && last?.node.name === 'style') {
      const end = svg.indexOf(']]>', lt);
      if (end < 0) p.stop('CDATA is not closed');
      last.css += svg.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (svg[lt + 1] === '!' || svg[lt + 1] === '?') {
      const doctype = /<!DOCTYPE\s+svg[^<>[\]]*>/iy;
      doctype.lastIndex = lt;
      if (root || !doctype.test(svg)) p.stop(`Leave out "${cut(svg.slice(lt, lt + 40))}". DOCTYPE with ENTITY, CDATA outside <style> and <? are not allowed`);
      i = doctype.lastIndex;
      continue;
    }
    if (svg[lt + 1] === '/') {
      CLOSE.lastIndex = lt;
      const m = CLOSE.exec(svg);
      open.pop();
      if (!m || !last || m[1] !== last.node.name) p.stop(`"${cut(svg.slice(lt, lt + 40))}" does not close ${last ? `<${last.node.name}>` : 'anything'}. Close every tag in order`);
      if (last!.node.name === 'style') rules.push(...rulesOf(last!.css, p));
      i = CLOSE.lastIndex;
      continue;
    }
    OPEN.lastIndex = lt;
    const m = OPEN.exec(svg);
    if (!m) return p.stop(`The tag at "${cut(svg.slice(lt, lt + 60))}" is not valid. Put every attribute value in quotes, and write < in text as &lt;`);
    i = OPEN.lastIndex;
    const name = m[1];
    if (!last && root) p.stop('There is more than one <svg>. Send each picture on its own');
    if (!last && name !== 'svg') p.stop('Give the code of one SVG. It must start with <svg');
    const known = Object.hasOwn(INSIDE, name) || name === 'tspan' || name === 'stop';
    let inside: string[] | null = null;
    if (!known) {
      if (!last || last.inside) p.add(`<${name}> is not allowed. ${(Object.hasOwn(ELEMENT_HINTS, name.toLowerCase()) && ELEMENT_HINTS[name.toLowerCase()]) || 'Use shapes, text, g, use, marker, clipPath and gradients'}`);
    } else if (last?.inside && !last.inside.includes(name)) p.add(`<${name}> cannot be inside <${last.node.name}>. ${name === 'tspan' ? 'Put it inside a <text>' : `<${last.node.name}> can have ${last.inside.join(', ') || 'only words'}`}`);
    else if (!last || last.inside) inside = name === 'g' && last ? (last.inside!.includes('use') ? ANY : last.inside) : INSIDE[name];
    // 받지 않는 요소의 속성까지 말하면 고칠 것이 묻힌다
    const node = inside ? elementOf(name, m[2], !last, p) : { name, attrs: [], children: [], refs: [], classes: [], points: 0, length: 0, scale: 1, layer: false, dash: 0, maybe: false, outer: { dash: 0, paints: 0 } };
    if (!root) root = node;
    last?.node.children.push(node);
    if (inside) nodes.push(node);
    else for (const a of m[2].matchAll(ATTR)) if (a[1] === 'id') refused.add(a[2] ?? a[3] ?? '');
    if (!m[3]) open.push({ node, inside, css: '' });
    if (open.length > SVG_LIMITS.depth) p.stop(`The elements are nested more than ${SVG_LIMITS.depth} deep. Use fewer groups`);
  }
  if (!root) return p.stop('Give the code of one SVG. It must start with <svg');
  if (open.length) p.stop(`<${open.at(-1)!.node.name}> is not closed. The code may be cut off`);
  if (!root.children.some((c) => typeof c !== 'string')) p.stop('The <svg> is empty');
  return { root, nodes, rules, refused };
}

// ---- 가리킨 것과 그리는 양 ----

const placeIn = (node: Node, key: string, wide: number) => { const m = LENGTH.exec(node.attrs.find(([k]) => k === key)?.[1] ?? ''); return m ? Number(m[1]) * (m[2] === '%' ? wide / 100 : 1) : 0; };
const sizeIn = (node: Node, key: string, wide: number) => Math.abs(placeIn(node, key, wide));

/** 가리킨 것이 있는지, 맞는 종류인지 본다. 모두 이 SVG 안의 것이다. */
function links(nodes: Node[], refused: Set<string>, p: Problems): Map<string, Node> {
  const ids = new Map<string, Node>();
  for (const n of nodes) {
    if (n.id === undefined) continue;
    if (ids.has(n.id)) p.add(`The id "${n.id}" is there twice. Give each element its own id`);
    ids.set(n.id, n);
  }
  const look = (n: Node, key: string, id: string, names: string[], what: string) => {
    const x = ids.get(id);
    if (!x && refused.has(id)) return;
    if (!x) p.add(`${key} of <${n.name}> points to #${id}, which is not in this SVG`);
    else if (!names.includes(x.name)) p.add(`${key} of <${n.name}> points to #${id}, which is <${x.name}>. It must be ${what}`);
  };
  for (const n of nodes) {
    if (n.href !== undefined) {
      if (n.name === 'use') look(n, 'href', n.href, ['g', 'svg', 'symbol', 'text', 'use', ...SHAPES], 'a shape, text, g or symbol');
      else {
        look(n, 'href', n.href, GRADIENTS, 'a gradient');
        if (ids.get(n.href)?.href !== undefined) p.add(`href of <${n.name}> points to #${n.href}, which has href itself. Write the stops there`);
      }
    }
    for (const [key, id] of n.refs) {
      if (key.startsWith('marker')) {
        look(n, key, id, ['marker'], 'a marker');
        if (key === 'marker-start' && ids.get(id)?.attrs.some(([k, v]) => k === 'orient' && v === 'auto-start-reverse')) p.add(`marker-start of <${n.name}> uses a marker with orient="auto-start-reverse", which is not drawn the same everywhere. Give the start its own marker, with the arrow turned around and orient="auto"`);
      }
      else if (key === 'clip-path') look(n, key, id, ['clipPath'], 'a clipPath');
      else look(n, key, id, GRADIENTS, 'a gradient');
    }
  }
  // resvg 는 auto-start-reverse 를 모르고 화살표를 돌리지 않는다. 시작에 쓰지 않으면 auto 와 같다
  for (const n of nodes) if (n.name === 'marker') n.attrs = n.attrs.map(([k, v]) => [k, k === 'orient' && v === 'auto-start-reverse' ? 'auto' : v]);
  return ids;
}

const tooDeep = `The elements are nested more than ${SVG_LIMITS.depth} deep, counting use. Use fewer groups`;

/** 요소 하나와 그 안, 그것이 가리킨 것을 모두 그리는 양. 되풀이는 use 로만 겹치고, marker 와 clipPath 의 안에는 모양만 있다. */
function load(node: Node, all: { root: Node; ids: Map<string, Node>; wide: number; letter: number }, p: Problems, level = 1): Load {
  const { ids, wide } = all;
  if (node.done === 'now') return p.stop(`#${node.id} uses itself. Leave that out`);
  if (node.done) return node.done;
  if (level > SVG_LIMITS.depth) return p.stop(tooDeep);
  node.done = 'now';
  const inText = node.name === 'text' || node.name === 'tspan';
  const own: Load = { draws: node.layer ? 3 : 1, points: node.points, letters: 0, length: node.length, dashes: 0, depth: 0, scale: 1 };
  const add = (x: Load, times = 1) => {
    for (const k of ['draws', 'points', 'letters', 'length', 'dashes'] as const) own[k] += x[k] * times;
    own.depth = Math.max(own.depth, x.depth);
    own.scale = Math.max(own.scale, x.scale);
  };
  for (const c of node.children) {
    if (typeof c !== 'string') add(load(c, all, p, level + 1));
    else if (inText) {
      const n = [...c.replace(/\s+/g, '')].length;
      own.letters += n - (c.match(/[!-~]/g)?.length ?? 0) / 2 + searchOf(c);
      own.length += n * all.letter;
    }
  }
  if (inText) {
    // x 나 y 를 글자마다 적으면 resvg 는 글자마다 글꼴을 다시 찾는다
    const places = Math.max(...['x', 'y'].map((k) => node.attrs.find(([key]) => key === k)?.[1].split(' ').length ?? 1));
    if (places > 1) own.letters += (places - 1) * Math.max(1, searchOf(textIn(node)));
  }
  let zoom = node.scale;
  if (node.name === 'use' && node.href !== undefined) {
    const to = ids.get(node.href)!;
    add(load(to, all, p, level + 1));
    if (to.name === 'symbol' || to.name === 'svg') zoom *= zoomOf(to, node, wide);
  } else if (node.name === 'svg' && node !== all.root) zoom *= zoomOf(node, node, wide);
  for (const [key, id] of node.refs) {
    if (key.startsWith('marker')) add(load(ids.get(id)!, all, p, level + 1), key === 'marker-mid' ? node.points : 1);
    if (key === 'clip-path') add(load(ids.get(id)!, all, p, level + 1), 2);
  }
  if (node.name === 'marker') zoom *= zoomOf(node, node, wide);
  // 그라디언트와 점선은 묶음에 적으면 그 안의 모든 요소에 걸린다. 점선은 가장 가까운 것 하나만 걸리므로 걸린 길이는 다시 넣지 않는다
  own.draws *= 1 + paintsOf(node) + (node.name === 'marker' ? node.outer.paints : 0);
  const dash = node.name === 'marker' ? Math.max(node.dash, node.outer.dash) : node.dash;
  if (dash >= 0) own.dashes += own.length * dash;
  if ((dash >= 0 && !node.maybe) || node.name === 'marker') own.length = 0;
  own.depth += 1;
  own.scale *= Math.max(1, zoom);
  if (own.depth > SVG_LIMITS.depth) p.stop(tooDeep);
  return (node.done = own);
}
const paintsOf = (n: Node) => n.refs.filter(([key]) => key === 'fill' || key === 'stroke').length;
const textIn = (n: Node): string => n.children.map((c) => (typeof c === 'string' ? c : textIn(c))).join('');
/** 기본 글꼴에 없는 글자를 찾는 시간. 글자 수의 단위(5ms)로 적는다(2026-12-24, 이 PC). 영문은 0, 한글은 50ms, 한자와 기호 하나는 200ms, 그림 글자와 드문 글자 하나는 600ms 다. */
function searchOf(text: string): number {
  const others = [...new Set(text)].filter((c) => !COMMON.test(c));
  // 한자와 가나, 그림 글자는 저마다 글꼴 하나에 모여 있어 한 번만 찾는다. 다른 기호는 글꼴이 흩어져 있어 글자마다 다시 찾는다
  const kinds = new Set(others.map((c) => (CHINESE.test(c) ? 40 : !SYMBOL.test(c) && /[\p{Extended_Pictographic}\p{Emoji_Component}]/u.test(c) ? 120 : c)));
  return (/[^\u0000-\u007f]/.test(text) ? 10 : 0) + [...kinds].reduce<number>((sum, k) => sum + (typeof k === 'number' ? k : SYMBOL.test(k) ? 40 : 120), 0);
}
const COMMON = /[\u0000-\u024f\u0370-\u04ff\u2010-\u2027\u20a9\u20ac\u2190-\u2193\u2212\u2264\u2265\u2460-\u2473\u2500-\u257f\u25a0-\u25cf\u2605\u2606\u3131-\u318e\uac00-\ud7a3]/;
const CHINESE = /[\u3000-\u30ff\u4e00-\u9fef\uff00-\uffef]/;
const SYMBOL = /[\u2000-\u22ff\u2400-\u2aff\u3100-\u33ff]/;

/** 안쪽 svg 와 symbol, marker 가 viewBox 때문에 커지는 배율(위쪽 한도). 크기를 적지 않았으면 그림 전체만큼 커진다. */
function zoomOf(to: Node, by: Node, wide: number): number {
  const view = to.attrs.find(([k]) => k === 'viewBox');
  const box = view && boxOf(view[1]);
  if (!box) return 1;
  const side = (key: 'width' | 'height') => (to.name === 'marker' ? sizeIn(to, key === 'width' ? 'markerWidth' : 'markerHeight', wide) || 3 : sizeIn(by, key, wide) || sizeIn(to, key, wide) || wide) / box[key];
  return Math.max(side('width'), side('height'));
}

/** 점선의 한 마디에 드는 선의 수를 그 길이로 나눈 값 가운데 가장 큰 것. 점선을 적지 않았으면 -1, none 이면 0이다. */
const dashDensity = (values: string[]) => values.reduce((most, v) => {
  const n = v === 'none' ? [] : v.split(' ').map((x) => parseFloat(x));
  const sum = n.reduce((a, b) => a + b, 0);
  return Math.max(most, sum > 0 ? n.length / sum : 0);
}, -1);

function weigh(root: Node, nodes: Node[], rules: Rule[], ids: Map<string, Node>, p: Problems) {
  if (rules.reduce((n, r) => n + r.selectors.length, 0) > SVG_LIMITS.rules) p.stop(`<style> has more than ${SVG_LIMITS.rules} rules. Use fewer classes`);
  // 규칙이 맞는지는 마지막 마디만 본다. 앞의 마디까지 맞아야 하므로 이보다 적게 맞을 수는 있어도 많이 맞을 수는 없다
  const heavy = rules.flatMap((r) => {
    const styles = r.styles.filter(([k]) => k === 'opacity' || k === 'stroke-dasharray');
    return styles.length ? [{ lasts: [...new Set(r.selectors.map((x) => x.split(/[ >]+/).at(-1)!))].map((x) => x.split(/(?=[.#])/)), styles }] : [];
  });
  const matches = (n: Node, last: string[]) => last.every((x) => x === '*' || (x[0] === '.' ? n.classes.includes(x.slice(1)) : x[0] === '#' ? n.id === x.slice(1) : n.name === x));
  const size = rootSize(root.attrs)!;
  const wide = Math.max(size.width, size.height, ...nodes.filter((n) => ['svg', 'symbol', 'use'].includes(n.name)).flatMap((n) => [sizeIn(n, 'width', 0), sizeIn(n, 'height', 0), ...n.attrs.filter(([k]) => k === 'viewBox').flatMap(([, v]) => Object.values(boxOf(v)!))]));
  let font = 16;
  const fonts = (styles: [string, string][]) => { for (const [k, v] of styles) if (k === 'font-size') font = Math.max(font, parseFloat(v)); };
  for (const x of rules) fonts(x.styles);
  for (const n of nodes) {
    const styles = n.attrs.flatMap(([k, v]) => (k === 'style' ? v.split(';').map((x) => x.split(':') as [string, string]) : [[k, v] as [string, string]]));
    fonts(styles);
    const isDash = ([k]: [string, string]) => k === 'stroke-dasharray';
    n.maybe = !styles.some(isDash);
    for (const x of heavy) if (x.lasts.some((last) => matches(n, last))) styles.push(...x.styles);
    n.layer = styles.some(([k]) => k === 'opacity' || k === 'clip-path');
    n.dash = dashDensity(styles.filter(isDash).map(([, v]) => v));
    const at = (k: string) => sizeIn(n, k, wide);
    if (n.name === 'rect') [n.points, n.length] = [4, 2 * (at('width') + at('height'))];
    if (n.name === 'circle') [n.points, n.length] = [4, 7 * at('r')];
    if (n.name === 'ellipse') [n.points, n.length] = [4, 7 * Math.max(at('rx'), at('ry'))];
    if (n.name === 'line') [n.points, n.length] = [2, Math.hypot(placeIn(n, 'x2', wide) - placeIn(n, 'x1', wide), placeIn(n, 'y2', wide) - placeIn(n, 'y1', wide))];
    if (n.name === 'polyline' || n.name === 'polygon') {
      const line = outline(`M${n.attrs.find(([k]) => k === 'points')?.[1] || '0 0'}${n.name === 'polygon' ? 'z' : ''}`);
      if (typeof line === 'string') p.add(`points of <${n.name}> cannot be read ${line}`);
      else [n.points, n.length] = [line.points, line.length];
    }
  }
  p.check();
  const inherit = (n: Node, outer: Node['outer']) => {
    n.outer = outer;
    const next = { dash: Math.max(outer.dash, n.dash), paints: Math.min(2, outer.paints + paintsOf(n)) };
    for (const c of n.children) if (typeof c !== 'string') inherit(c, next);
  };
  inherit(root, { dash: -1, paints: 0 });
  // 한 글자의 테두리는 글자 크기의 열 배를 넘지 않는다
  const all = load(root, { root, ids, wide, letter: font * 10 }, p);
  if (!(all.draws <= SVG_LIMITS.draws)) p.add(`The picture draws more than ${SVG_LIMITS.draws} elements, counting each one that use, marker-mid and clip-path repeat. One with opacity or clip-path counts as 3, and one with a gradient as 2. Draw fewer, or join lines into one path`);
  if (!(all.points <= SVG_LIMITS.points)) p.add(`The lines have more than ${SVG_LIMITS.points} points, counting what use and markers repeat. Use fewer points`);
  if (!(all.letters <= SVG_LIMITS.letters)) p.add(`The picture has too many words: ${Math.ceil(all.letters)}, over the limit of ${SVG_LIMITS.letters}, counting what use repeats. A Korean letter counts as 1 and a plain Latin letter as a half. Each <text> or <tspan> counts as 10 more with Korean, 40 more with Chinese characters, 40 more for each different symbol, and 120 more with emoji. Keep short labels, and put the rest in your text`);
  if (!(all.scale <= SVG_LIMITS.scale)) p.add(`The picture enlarges something more than ${SVG_LIMITS.scale} times (scale and viewBox together). Draw it nearer to its real size`);
  if (!(all.dashes <= SVG_LIMITS.dashes)) p.add(`The dashes are too small for these lines (more than ${SVG_LIMITS.dashes} of them). Use longer dashes, such as 6 4, or plain thin lines`);
}

// ---- 저장할 글 ----

function written(n: Node, css: string): string {
  const attrs = n.attrs.map(([k, v]) => ` ${k}="${escaped(v).replace(/"/g, '&quot;')}"`).join('');
  const inside = n.name === 'style' ? escaped(css) : n.children.map((c) => (typeof c === 'string' ? escaped(c) : written(c, css))).join('');
  return `<${n.name}${attrs}${inside === '' ? '/>' : `>${inside}</${n.name}>`}`;
}
const cssOf = (rules: Rule[]) => rules.map((r) => `${r.selectors.join(',')}{${r.styles.map(([k, v]) => `${k}:${v}`).join(';')}}`).join('');

/**
 * SVG 하나를 검사하고 저장할 글을 돌려준다. 읽은 것으로 새로 적은 글이라 주석과 그림에 상관없는 속성이 없고, 뿌리에 xmlns 가 있다(없으면 <img> 가 그리지
 * 못한다). 돌려준 글을 다시 넣으면 같은 글이 나온다.
 */
export function readSvg(raw: string): string {
  const p = new Problems();
  const tooLong = (text: string) => {
    const n = [...text].length;
    if (n > SVG_LIMITS.chars) p.stop(`The code is ${n} characters, over the limit of ${SVG_LIMITS.chars}. Draw less detail, or use <use> for repeated shapes`);
  };
  tooLong(raw);
  const { root, nodes, rules, refused } = read(raw, p);
  // 비율이나 mm 로 적은 크기는 viewBox 가 있으면 필요 없다
  const sized = root.attrs.filter(([k, v]) => (k === 'width' || k === 'height') && !v.endsWith('%') && parseFloat(v) > 0).length === 2;
  root.attrs = [['xmlns', SVG_NS], ...root.attrs.filter(([k]) => (k !== 'width' && k !== 'height') || sized)];
  const size = rootSize(root.attrs);
  if (!size) p.add('The <svg> needs its size: viewBox="0 0 800 500" (four numbers), or width and height as numbers');
  else if (Math.min(size.width, size.height) < 1) p.add('The size of the <svg> is under 1. Draw it about 800 wide');
  else if (Math.max(size.width / size.height, size.height / size.width) > SVG_LIMITS.ratio) p.add(`The <svg> is more than ${SVG_LIMITS.ratio} times longer on one side than on the other. Fold it into rows or columns`);
  const ids = links(nodes, refused, p);
  p.check();
  weigh(root, nodes, rules, ids, p);
  p.check();
  // style 이 여럿이어도 규칙은 첫 번째에 모은다
  const styles = nodes.filter((n) => n.name === 'style');
  const drop = new Set<Node | string>(rules.length ? styles.slice(1) : styles);
  if (drop.size) for (const n of nodes) n.children = n.children.filter((c) => !drop.has(c));
  const made = written(root, cssOf(rules));
  tooLong(made);
  return made;
}

/** 저장한 SVG 의 크기(그림 단위). 검사를 지난 글이라 언제나 있지만, 다른 곳에서 온 글이면 4:3 으로 본다. */
export function svgSize(svg: string): { width: number; height: number } {
  const tag = /^<svg([^<>]*)>/.exec(svg)?.[1] ?? '';
  return rootSize([...tag.matchAll(ATTR)].map((m) => [m[1], m[2] ?? m[3] ?? ''])) ?? { width: 800, height: 600 };
}

/** <img> 의 src 에 넣을 주소. HTML 에 그대로 넣어도 되게 태그와 따옴표도 바꾼다. 한글은 그대로 두어 파일이 세 배가 되지 않게 한다. */
export const svgUri = (svg: string) => `data:image/svg+xml;charset=utf-8,${svg.replace(/[%#<>"'&\u0000-\u001f\u007f]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)}`;
