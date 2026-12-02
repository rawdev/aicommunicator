// 내용이 SVG 인 작업 파일의 검사(rawdev 2026-11-25). 파일 이름과 상관없이 내용이 SVG 면 이 검사를 지나야 받는다.
//
// SVG 는 플러그인 화면에 그림으로 보이고, 코어가 합친 파일(HTML)에 들어가 AIC 밖의 브라우저에서도 열린다. 그래서 무엇을 실행하거나 바깥을
// 불러오는 것은 모두 거절한다. 코어가 쓰는 작은 XML 읽기로 요소와 속성을 하나씩 보고(엔티티를 풀고, 대소문자와 이름공간 앞 글자와 공백을
// 보지 않는다), 그와 따로 엔티티를 푼 뒤 공백을 모두 뺀 글 전체에서 위험한 글자를 한 번 더 찾는다. <style>, @keyframes, 보통 속성의 SMIL
// 움직임은 받는다. 크기(가로, 세로)는 맨 위 요소의 width, height 나 viewBox 에서 읽고, 읽지 못하면 받지 않는다.
import { AicError } from '../engine/engine.ts';

/** 그림 한 변의 한도(detect.ts 와 같다). */
const SIDE_MAX = 65535;
const sideOk = (n: number) => Number.isInteger(n) && n > 0 && n <= SIDE_MAX;

const bad = (message: string, reason = 'svg_invalid') => new AicError('INVALID_INPUT', message, reason);

/** 거절하는 요소(이름공간 앞 글자를 뺀 이름, 작은 글자). 무엇을 실행하거나 다른 문서를 들이는 것이다. */
const FORBIDDEN_ELEMENTS = new Set(['script', 'foreignobject', 'iframe', 'embed', 'object', 'handler', 'listener', 'frame', 'frameset', 'applet', 'link', 'meta', 'base']);
/** 움직임 요소. attributeName 이 주소 칸이면 거절한다. */
const ANIMATION_ELEMENTS = new Set(['animate', 'set', 'animatecolor', 'animatetransform', 'animatemotion']);
/** 주소를 받는 속성(이름공간 앞 글자를 뺀 이름). */
const LINK_ATTRIBUTES = new Set(['href', 'src']);
/** 엔티티를 풀고 공백을 뺀 글 전체에서 찾는 것. 요소와 속성으로 읽은 검사와 따로 한 번 더 본다. */
const FORBIDDEN_TEXT = ['javascript:', 'vbscript:', '<script', '<foreignobject', '<iframe', '<embed', '<object', '<!entity', '@import'];
/** CSS 에서 거절하는 것. 바깥을 부르거나(이름 없는 주소를 받는 함수) 무엇을 실행하던 옛 기능이다. */
const FORBIDDEN_CSS = ['@import', 'expression(', '-moz-binding', 'behavior:', 'image-set(', 'image(', 'src(', 'javascript:', 'vbscript:'];
/** 받는 주소: 같은 그림 안의 #id 나 PNG, JPEG 의 base64 data: 주소. 공백을 뺀 뒤 본다. */
const SAFE_URL = /^(?:#[^#]*|data:image\/(?:png|jpeg);base64,[a-z0-9+/=]*)$/i;
const NAMED_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** 공백과 제어 글자를 모두 뺀다. 브라우저는 주소의 탭과 줄바꿈을 지우고 읽는다. */
const squeeze = (s: string) => s.replace(/[\s\u0000-\u001f\u007f\u00a0\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff]+/g, '');

/** XML 의 엔티티를 푼다. 숫자 엔티티와 다섯 개의 이름 엔티티만 있다. 모르는 이름의 엔티티가 있으면 던진다. */
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);?/gi, (whole, name: string) => {
    if (!whole.endsWith(';')) throw bad('The SVG has an entity without an end (;)', 'svg_entity');
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) throw bad('The SVG has an invalid numeric entity', 'svg_entity');
      return String.fromCodePoint(code);
    }
    const v = NAMED_ENTITIES[name];
    if (v === undefined) throw bad(`The SVG has an unknown entity (&${name};). Entity declarations are not accepted`, 'svg_entity');
    return v;
  });
}

/** CSS 의 이스케이프(\6a, \:)를 푼다. 주소와 위험한 글을 찾기 전에 푼다. */
function decodeCss(s: string): string {
  return s.replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?|\\([^\n\r\f0-9a-f])|\\\r?\n/gi, (_w, hex: string | undefined, ch: string | undefined) => {
    if (hex) {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�';
    }
    return ch ?? '';
  });
}

/** CSS 글(<style> 의 글, style 속성, 표현 속성의 값)을 본다. 주석은 빼고 본다. */
function checkCss(css: string, where: string): void {
  const flat = squeeze(decodeCss(css.replace(/\/\*[\s\S]*?\*\//g, ''))).toLowerCase();
  for (const f of FORBIDDEN_CSS) if (flat.includes(f)) throw bad(`${where} of the SVG has CSS that is not accepted (${f})`, 'svg_css');
  for (const m of flat.matchAll(/url\(/g)) {
    const rest = flat.slice(m.index + 4);
    const close = rest.indexOf(')');
    if (close < 0) throw bad(`${where} of the SVG has an unclosed url(`, 'svg_css');
    const target = rest.slice(0, close).replace(/^(["'])([\s\S]*)\1$/, '$2');
    if (!SAFE_URL.test(target)) throw bad(`${where} of the SVG points to an outside address (${target.slice(0, 60)}). Only #id inside the picture or data: addresses of PNG and JPEG are accepted`, 'svg_url');
  }
}

/** 주소 속성의 값을 본다. */
function checkLink(value: string, where: string): void {
  const v = squeeze(value);
  if (!SAFE_URL.test(v)) throw bad(`${where} of the SVG points to an outside address or an address that is not accepted (${v.slice(0, 60)}). Only #id inside the picture or data: addresses of PNG and JPEG are accepted`, 'svg_url');
}

const localName = (name: string) => name.slice(name.lastIndexOf(':') + 1).toLowerCase();

/** 길이와 단위. px 로 바꾼다. 퍼센트나 읽지 못하는 값은 null 이다. */
function length(v: string | undefined): number | null {
  if (v === undefined) return null;
  const m = /^\s*([0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?)\s*(px|pt|pc|mm|cm|in)?\s*$/i.exec(v);
  if (!m) return null;
  const n = Number(m[1]) * ({ px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 } as Record<string, number>)[(m[2] ?? 'px').toLowerCase()];
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * SVG 글을 검사하고 크기(px, 정수로 반올림)를 돌려준다. XML 로 읽지 못하거나, 위험한 것이 있거나, 크기를 읽지 못하면 INVALID_INPUT 으로 던진다.
 * 거절하는 것: <script>, <foreignObject>, <iframe>, <embed>, <object>(와 같은 무리), on 으로 시작하는 속성, 엔티티 선언, 안쪽 선언이 있는
 * DOCTYPE, 어디든 javascript:, #id 나 PNG, JPEG 의 data: 가 아닌 href, xlink:href, src 와 CSS 의 url(...), CSS 의 @import, attributeName 이
 * href 인 움직임, xml-stylesheet 같은 처리 명령, xml:base.
 */
export function checkSvg(input: string): { width: number; height: number } {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw bad('The SVG has control characters. It cannot be read as XML', 'svg_xml');
  // 글 전체를 한 번 더 본다. 엔티티를 풀고 공백과 제어 글자를 빼고 작은 글자로 본다
  const decoded = decodeEntities(text);
  const flat = squeeze(decoded).toLowerCase();
  for (const f of FORBIDDEN_TEXT) if (flat.includes(f)) throw bad(`The SVG has something that is not accepted (${f})`, 'svg_forbidden');
  // 속성은 공백 뒤에 온다. base64 그림의 글(줄을 바꿔 쓴 것 포함)이 on...= 처럼 보이지 않게 data: 그림은 빼고 본다
  if (/\son[a-z]+\s*=/i.test(decoded.replace(/data:image\/(?:png|jpeg);base64,[a-z0-9+/=\s]*/gi, ''))) throw bad('The SVG has an attribute that starts with on (an event handler)', 'svg_event');

  const stack: string[] = [];
  let root: { name: string; attrs: Map<string, string> } | null = null;
  let closedRoot = false;
  let i = 0;
  const fail = (what: string) => bad(`Could not read the SVG as XML (${what}). Save it again as SVG in a drawing program`, 'svg_xml');
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    const chunk = lt < 0 ? text.slice(i) : text.slice(i, lt);
    if (chunk) {
      if (stack.length === 0 && squeeze(chunk) !== '') throw fail('text outside the top element');
      if (stack.at(-1) === 'style') checkCss(decodeEntities(chunk), '<style>');
    }
    if (lt < 0) break;
    i = lt;
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      if (end < 0) throw fail('unclosed comment');
      if (text.slice(i + 4, end).includes('--')) throw fail('-- inside a comment');
      i = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      const end = text.indexOf(']]>', i + 9);
      if (end < 0) throw fail('unclosed CDATA');
      if (stack.length === 0) throw fail('CDATA outside the top element');
      if (stack.at(-1) === 'style') checkCss(text.slice(i + 9, end), '<style>');
      i = end + 3;
      continue;
    }
    if (text.startsWith('<?', i)) {
      const end = text.indexOf('?>', i + 2);
      if (end < 0) throw fail('unclosed processing instruction');
      // 맨 앞의 XML 선언만 받는다. xml-stylesheet 같은 처리 명령은 바깥 스타일을 부른다
      if (i !== 0 || !/^<\?xml\s/.test(text.slice(i, end + 2))) throw bad('The SVG has a processing instruction (<?...?>). Only the XML declaration at the very start is accepted', 'svg_forbidden');
      i = end + 2;
      continue;
    }
    if (/^<!doctype/i.test(text.slice(i, i + 9))) {
      if (root) throw fail('DOCTYPE after an element');
      const end = text.indexOf('>', i);
      if (end < 0) throw fail('unclosed DOCTYPE');
      const decl = text.slice(i, end + 1);
      if (decl.includes('[')) throw bad('The DOCTYPE of the SVG has inner declarations ([...]). They are not accepted', 'svg_doctype');
      i = end + 1;
      continue;
    }
    if (text.startsWith('<!', i)) throw fail('unknown declaration');
    if (text.startsWith('</', i)) {
      const m = /^<\/([A-Za-z_][\w.:-]*)\s*>/.exec(text.slice(i, i + 300));
      if (!m) throw fail('shape of a closing tag');
      const name = localName(m[1]);
      if (stack.pop() !== name) throw fail(`</${m[1]}> does not match its pair`);
      if (stack.length === 0) closedRoot = true;
      i += m[0].length;
      continue;
    }
    // 여는 태그. 이름, 속성들, 끝(> 나 />)
    const nameMatch = /^<([A-Za-z_][\w.:-]*)/.exec(text.slice(i, i + 300));
    if (!nameMatch) throw fail('shape of a tag');
    if (closedRoot) throw fail('there is more than one top element');
    const rawName = nameMatch[1];
    const name = localName(rawName);
    let p = i + nameMatch[0].length;
    const attrs = new Map<string, string>();
    let selfClosing = false;
    for (;;) {
      const ws = /^\s*/.exec(text.slice(p, p + 1000))![0].length;
      p += ws;
      if (text.startsWith('/>', p)) {
        selfClosing = true;
        p += 2;
        break;
      }
      if (text[p] === '>') {
        p += 1;
        break;
      }
      if (ws === 0) throw fail(`no space between attributes of <${rawName}>`);
      const a = /^([A-Za-z_][\w.:-]*)\s*=\s*("([^"<]*)"|'([^'<]*)')/.exec(text.slice(p));
      if (!a) throw fail(`shape of the attributes of <${rawName}>`);
      const attrName = a[1];
      if (attrs.has(attrName)) throw fail(`attribute ${attrName} of <${rawName}> appears twice`);
      attrs.set(attrName, decodeEntities(a[3] ?? a[4] ?? ''));
      p += a[0].length;
    }
    if (FORBIDDEN_ELEMENTS.has(name)) throw bad(`The SVG has an element that is not accepted: <${rawName}>`, 'svg_forbidden');
    if (stack.at(-1) === 'style') throw fail('an element inside <style>');
    for (const [attrName, value] of attrs) {
      const local = localName(attrName);
      if (local.startsWith('on')) throw bad(`<${rawName}> of the SVG has an event handler attribute (${attrName})`, 'svg_event');
      if (attrName.toLowerCase() === 'xml:base') throw bad('xml:base in the SVG is not accepted', 'svg_url');
      if (LINK_ATTRIBUTES.has(local)) checkLink(value, `${attrName} of <${rawName}>`);
      if (local === 'style') checkCss(value, `style of <${rawName}>`);
      else if (/url\s*\(/i.test(value) || /\\/.test(value)) checkCss(value, `${attrName} of <${rawName}>`);
      if (ANIMATION_ELEMENTS.has(name) && local === 'attributename') {
        const target = localName(squeeze(value));
        if (LINK_ATTRIBUTES.has(target) || target.startsWith('on')) throw bad(`<${rawName}> of the SVG changes an address field (${value})`, 'svg_animation');
      }
    }
    if (!root) {
      if (name !== 'svg') throw bad('The top element of the SVG is not <svg>', 'svg_xml');
      root = { name, attrs };
    }
    if (!selfClosing) stack.push(name);
    else if (stack.length === 0) closedRoot = true;
    i = p;
  }
  if (!root) throw fail('there is no element');
  if (stack.length > 0) throw fail(`<${stack.at(-1)}> is not closed`);
  const attr = (n: string) => [...root!.attrs].find(([k]) => k === n)?.[1];
  if (attr('xmlns') !== 'http://www.w3.org/2000/svg') throw bad('The top element of the SVG has no xmlns="http://www.w3.org/2000/svg". Without it, browsers do not draw it', 'svg_xml');
  // 크기. width, height 가 있으면 그것이고, 없거나 퍼센트면 viewBox 의 크기와 비율로 채운다
  const vb = attr('viewBox')?.trim().split(/[\s,]+/).map(Number);
  const box = vb && vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0 ? { w: vb[2], h: vb[3] } : null;
  let w = length(attr('width'));
  let h = length(attr('height'));
  if (w === null && h === null && box) [w, h] = [box.w, box.h];
  else if (w === null && h !== null && box) w = (h * box.w) / box.h;
  else if (h === null && w !== null && box) h = (w * box.h) / box.w;
  if (w === null || h === null) throw bad('Could not read the size of the SVG. Write width and height or viewBox on the top element', 'image_size');
  const width = Math.max(1, Math.round(w));
  const height = Math.max(1, Math.round(h));
  if (!sideOk(width) || !sideOk(height)) throw bad(`The size of the SVG (${width}×${height}) is too large`, 'image_size');
  return { width, height };
}
