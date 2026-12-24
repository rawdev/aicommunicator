// 토론의 글에 붙이는 SVG 그림의 검사와 크기(docs/ko/design/turn-taking.md 9절). QuickJS 안에서 도는 순수 함수다. 화면과 저장한 HTML 은 그림을 <img> 로만
// 보이므로 스크립트가 돌거나 바깥 것을 불러오지 않는다. 여기서 막는 것은 그 앞의 한 겹이고, 브라우저와 resvg 가 그리지 못하거나 서로 다르게 그릴 것과
// 짧은 코드로 그리기를 멈추게 하는 것(되풀이해 가리키는 use, pattern)도 함께 막는다. 거절의 글은 무엇을 고칠지를 말한다.

export const SVG_NS = 'http://www.w3.org/2000/svg';
/** cost 는 가리킨 것(use, url(#id))까지 펼쳐 그리는 요소의 수, depth 는 요소와 가리킨 것이 겹친 깊이다 */
export const SVG_LIMITS = { chars: 20_000, cost: 20_000, depth: 60, side: 100_000 } as const;

/** 고칠 것을 적은 거절. 부르는 쪽이 자기 거절로 바꾼다. */
export class BadSvg extends Error {}
const bad = (message: string) => new BadSvg(message);

const BANNED: Record<string, string> = {
  script: 'Scripts are not allowed',
  foreignobject: 'Use text and tspan for words',
  image: 'Draw it with shapes. Pictures inside the SVG are not allowed, also not as data: addresses',
  // 움직이면 사람은 움직임을, AI 는 첫 장면만 본다
  animate: 'The picture must be still', animatemotion: 'The picture must be still', animatetransform: 'The picture must be still', animatecolor: 'The picture must be still', set: 'The picture must be still',
};
const OPEN = /<([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
const CLOSE = /<\/([A-Za-z_][\w:.-]*)\s*>/y;
const ATTR = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const cut = (s: string) => { const c = [...s.replace(/\s+/g, ' ')]; return c.length > 60 ? `${c.slice(0, 60).join('')}...` : c.join(''); };

/** &amp; 와 &#...; 를 글자로 바꾼다. XML 이 모르는 이름(&nbsp;)과 홀로 있는 & 는 그림 전체를 그리지 못하게 하므로 거절한다. */
function decoded(text: string): string {
  return text.replace(/&([^;&\s]{0,12};)?/g, (_m, ref: string | undefined) => {
    const name = ref?.slice(0, -1) ?? '';
    if (Object.hasOwn(NAMED, name)) return NAMED[name];
    const n = /^#\d+$/.test(name) ? Number(name.slice(1)) : /^#x[0-9a-f]+$/i.test(name) ? parseInt(name.slice(2), 16) : -1;
    const legal = n === 9 || n === 10 || n === 13 || (n >= 32 && n < 0xd800) || (n >= 0xe000 && n < 0xfffe) || (n >= 0x10000 && n <= 0x10ffff);
    if (!legal) throw bad(`"&${cut(ref ?? '')}" is not valid here. Write & as &amp; and other characters as they are`);
    return String.fromCodePoint(n);
  });
}

/** uses 는 href, once 는 물려받지 않는 url(#id)(clip-path, mask 따위), each 는 안의 요소마다, marks 는 안의 꼭짓점마다 다시 그릴 수 있는 url(#id) 다 */
interface Refs { uses: string[]; once: string[]; each: string[]; marks: string[] }
/** cost 는 그리는 요소의 수, count 는 href 까지 펼친 요소의 수, points 는 그 꼭짓점의 수의 위쪽 한도다. cost 가 0 이면 아직 보지 않았고 -1 이면 보는 중이다. holds 는 안에 marker 따위의 정의가 있는지다 */
interface Node { name: string; children: Node[]; refs: Refs; cost: number; count: number; points: number; holds: boolean }

/** 브라우저는 #%61 을 #a 로 읽는다. 검사와 다르게 읽히는 id 는 받지 않는다. */
function plainId(id: string, where: string): string {
  if (id.includes('%')) throw bad(`${where} has % in #id. Use an id of plain letters`);
  return id;
}

/** 값 안의 url(...) 이 가리키는 id. 바깥을 가리키면 거절한다. */
function urlIds(value: string, where: string): string[] {
  return [...value.matchAll(/url\(\s*["']?\s*([^)"']*)/gi)].map((m) => {
    if (!m[1].startsWith('#')) throw bad(`${where} points outside the picture (${cut(m[1])}). Only #id inside the same SVG is allowed`);
    return plainId(m[1].slice(1).trim(), where);
  });
}

function css(text: string, where: string) {
  if (text.includes('\\')) throw bad(`${where} has a backslash. Leave it out`);
  if (/@|image-set\s*\(|\bsrc\s*\(/i.test(text)) throw bad(`${where} has an @ rule or loads something. Use only plain rules such as .box { fill: #eee }`);
}

function attributes(name: string, source: string, root: boolean, xlink: boolean): { attrs: Map<string, string>; refs: Refs } {
  const attrs = new Map<string, string>();
  const refs: Refs = { uses: [], once: [], each: [], marks: [] };
  for (const m of source.matchAll(ATTR)) {
    const key = m[1];
    const value = decoded(m[2] ?? m[3] ?? '');
    const at = `${key} of <${name}>`;
    if (attrs.has(key)) throw bad(`<${name}> has ${key} twice`);
    attrs.set(key, value);
    if (/^on/i.test(key)) throw bad(`${at} is an event. Leave it out`);
    if (key === 'xmlns' || key.startsWith('xmlns:')) {
      if (!root) throw bad(`Put ${key} only on the outer <svg>`);
      if (key === 'xmlns' && value !== SVG_NS) throw bad(`xmlns must be ${SVG_NS}`);
      continue;
    }
    if (key.includes(':') && !['xml:space', 'xml:lang'].includes(key) && !(key.startsWith('xlink:') && (xlink || (root && /\sxmlns:xlink\s*=/.test(source))))) {
      throw bad(`${at} is not allowed. ${key === 'xlink:href' ? 'Use href' : 'Leave it out'}`);
    }
    if (/^(xlink:)?href$/i.test(key)) {
      const id = value.trim();
      if (!id.startsWith('#')) throw bad(`${at} points outside the picture (${cut(id)}). Only #id inside the same SVG is allowed`);
      if (name.toLowerCase() !== 'a') refs.uses.push(plainId(id.slice(1), at));
    }
    // CSS 로 읽는 속성(fill 따위)에서는 u\72l 도 url 이다
    if (key === 'style') css(value, at);
    else if (value.includes('\\')) throw bad(`${at} has a backslash. Leave it out`);
    // fill, stroke, marker 는 안의 요소가 물려받는다. style 은 무엇이든 들 수 있어 가장 큰 것으로 본다
    refs[key === 'style' || key.startsWith('marker') ? 'marks' : key === 'fill' || key === 'stroke' ? 'each' : 'once'].push(...urlIds(value, at));
  }
  return { attrs, refs };
}

/** 가리킨 것까지 펼쳐 그리는 요소의 수. 서로 겹쳐 가리키거나 꼭짓점마다 marker 를 그리면 짧은 코드가 수억 개를 그려 사람의 화면이 멈춘다. */
function measure(node: Node, ids: Map<string, Node>, depth: number): Node {
  if (node.cost > 0) return node;
  if (node.cost < 0) throw bad('Something in the picture uses itself through #id. Leave that out');
  if (depth > SVG_LIMITS.depth) throw bad(`The elements are nested more than ${SVG_LIMITS.depth} deep. Use fewer groups`);
  node.cost = -1;
  let cost = 1;
  const spend = (n: number) => {
    cost += n;
    if (cost > SVG_LIMITS.cost) throw bad('The picture repeats too many elements with #id (use, markers, patterns). Draw fewer');
  };
  const look = (id: string) => { const x = ids.get(id); return x ? measure(x, ids, depth + 1) : null; };
  for (const x of [...node.children.map((c) => measure(c, ids, depth + 1)), ...node.refs.uses.map(look)]) {
    if (!x) continue;
    spend(x.cost);
    node.count += x.count;
    node.points += x.points;
  }
  node.holds = node.children.some((c) => c.holds || /^(marker|pattern|mask|clipPath)$/.test(c.name));
  for (const [list, times] of [[node.refs.once, 1], [node.refs.each, node.count], [node.refs.marks, node.count + node.points]] as const) {
    for (const id of list) {
      const x = look(id);
      // 정의가 안에 있으면 그것도 이 marker 와 fill 을 물려받아, 여기서 더한 것보다 훨씬 많이 그린다
      if (x && times > 1 && node.holds && !x.name.endsWith('Gradient')) throw bad(`<${node.name}> uses url(#${cut(id)}) and has a <marker>, <pattern>, <mask> or <clipPath> inside. Move those to a <defs> outside it`);
      spend((x?.cost ?? 0) * times);
    }
  }
  node.cost = cost;
  return node;
}
/** 꼭짓점의 수의 위쪽 한도: 명령 글자와 숫자마다 하나. path 가 아닌 선은 둘이다. */
const pointsIn = (attrs: Map<string, string>) => 2 + (`${attrs.get('d') ?? ''} ${attrs.get('points') ?? ''}`.match(/[a-z]|\d*\.\d+|\d+/gi)?.length ?? 0);

const number = (v: string | undefined) => (v !== undefined && /^\s*\d*\.?\d+(px)?\s*$/.test(v) ? parseFloat(v) : NaN);
function sizeOf(attrs: Map<string, string>): { width: number; height: number } | null {
  const box = (attrs.get('viewBox') ?? '').trim().split(/[\s,]+/).map((x) => (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(x) ? Number(x) : NaN));
  const ok = (w: number, h: number) => (w > 0 && h > 0 && w <= SVG_LIMITS.side && h <= SVG_LIMITS.side ? { width: w, height: h } : null);
  if (attrs.has('viewBox') && !(box.length === 4 && box.every(Number.isFinite) && ok(box[2], box[3]))) return null;
  return ok(number(attrs.get('width')), number(attrs.get('height'))) ?? (attrs.has('viewBox') ? ok(box[2], box[3]) : null);
}

/** 앞의 주석과 빈칸을 지나 뿌리 태그가 있을 곳. 정규식 하나로 보면 주석이 여럿일 때 나누는 방법이 수없이 많아 오래 멈춘다. */
function rootAt(svg: string): number {
  let i = 0;
  for (;;) {
    while (/\s/.test(svg[i] ?? '')) i += 1;
    if (!svg.startsWith('<!--', i)) return i;
    const end = svg.indexOf('-->', i + 4);
    if (end < 0) return svg.length;
    i = end + 3;
  }
}
const tooLong = (svg: string) => {
  const n = [...svg].length;
  if (n > SVG_LIMITS.chars) throw bad(`The code is ${n} characters, over the limit of ${SVG_LIMITS.chars}. Draw less detail, or use <use> for repeated shapes`);
};

/** SVG 하나를 검사하고 저장할 글을 돌려준다. XML 선언은 빼고, 없는 xmlns 는 넣는다(없으면 <img> 가 그리지 못한다). */
export function readSvg(raw: string): string {
  const svg = raw.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').trim().replace(/^<\?xml\s[^>]*\?>\s*/, '');
  tooLong(svg);
  const start = rootAt(svg);
  if (!/^<(svg[\s/>]|[!?])/.test(svg.slice(start, start + 5))) throw bad('Give the code of one SVG. It must start with <svg');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udfff]/u.test(svg)) throw bad('The code has a control character or half of a character. Leave it out');

  const ids = new Map<string, Node>();
  const open: Node[] = [];
  let root: Node | null = null;
  let size: { width: number; height: number } | null = null;
  let xlink = false;
  let named = false;
  for (let i = 0; i < svg.length;) {
    const lt = svg.indexOf('<', i);
    const text = svg.slice(i, lt < 0 ? svg.length : lt);
    const inside = open.at(-1);
    if (!inside && text.trim() !== '') throw bad(`There is text outside the <svg>: "${cut(text.trim())}"`);
    if (text.includes(']]>')) throw bad('Write ]]> as ]]&gt;');
    const words = decoded(text);
    if (inside?.name === 'style') {
      css(words, '<style>');
      if (/url\s*\(/i.test(words)) throw bad('<style> has url(). Write it as an attribute instead, such as fill="url(#id)"');
    }
    if (lt < 0) break;
    if (svg.startsWith('<!--', lt)) {
      const end = svg.indexOf('-->', lt + 4);
      if (end < 0 || svg.slice(lt + 4, end + 1).includes('--')) throw bad('A comment is not closed or has -- in it. Leave comments out');
      i = end + 3;
      continue;
    }
    if (svg[lt + 1] === '!' || svg[lt + 1] === '?') throw bad(`Leave out "${cut(svg.slice(lt, lt + 40))}". DOCTYPE, ENTITY, CDATA and <? are not allowed`);
    if (svg[lt + 1] === '/') {
      CLOSE.lastIndex = lt;
      const m = CLOSE.exec(svg);
      const last = open.pop();
      if (!m || !last || m[1] !== last.name) throw bad(`"${cut(svg.slice(lt, lt + 40))}" does not close ${last ? `<${last.name}>` : 'anything'}. Close every tag in order`);
      i = CLOSE.lastIndex;
      continue;
    }
    OPEN.lastIndex = lt;
    const m = OPEN.exec(svg);
    if (!m) throw bad(`The tag at "${cut(svg.slice(lt, lt + 60))}" is not valid. Put every attribute value in quotes, and write < in text as &lt;`);
    i = OPEN.lastIndex;
    const name = m[1];
    if (!open.length && root) throw bad('There is more than one <svg>. Send each picture on its own');
    if (name.includes(':')) throw bad(`<${name}> has a prefix. Use plain SVG elements`);
    if (Object.hasOwn(BANNED, name.toLowerCase())) throw bad(`<${name}> is not allowed. ${BANNED[name.toLowerCase()]}`);
    const { attrs, refs } = attributes(name, m[2], !root, xlink);
    const node: Node = { name, children: [], refs, cost: 0, count: 1, points: pointsIn(attrs), holds: false };
    if (!root) {
      root = node;
      xlink = attrs.has('xmlns:xlink');
      named = attrs.has('xmlns');
      size = sizeOf(attrs);
      if (!size) throw bad('The <svg> needs its size: viewBox="0 0 800 500" (four numbers), or width and height as numbers');
    }
    inside?.children.push(node);
    const id = attrs.get('id');
    if (id && !ids.has(id)) ids.set(id, node);
    if (!m[3]) open.push(node);
  }
  if (!root || open.length) throw bad(`<${open.at(-1)?.name ?? 'svg'}> is not closed. The code may be cut off`);
  if (!root.children.length) throw bad('The <svg> is empty');
  measure(root, ids, 0);
  if (named) return svg;
  const made = `${svg.slice(0, start + 4)} xmlns="${SVG_NS}"${svg.slice(start + 4)}`;
  tooLong(made);
  return made;
}

/** 저장한 SVG 의 크기(그림 단위). 검사를 지난 글이라 언제나 있지만, 옛 글이나 다른 곳에서 온 글이면 4:3 으로 본다. */
export function svgSize(svg: string): { width: number; height: number } {
  OPEN.lastIndex = rootAt(svg);
  const m = OPEN.exec(svg);
  const attrs = new Map([...(m?.[2] ?? '').matchAll(ATTR)].map((x) => [x[1], x[2] ?? x[3] ?? '']));
  return sizeOf(attrs) ?? { width: 800, height: 600 };
}

/** <img> 의 src 에 넣을 주소. HTML 에 그대로 넣어도 되게 태그와 따옴표도 바꾼다. 한글은 그대로 두어 파일이 세 배가 되지 않게 한다. */
export const svgUri = (svg: string) => `data:image/svg+xml;charset=utf-8,${svg.replace(/[%#<>"'&\u0000-\u001f\u007f]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)}`;
