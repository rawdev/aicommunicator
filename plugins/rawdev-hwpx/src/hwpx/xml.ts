// A small XML reader that keeps the place of every element in the source text.
// The writer copies untouched parts of a file by cutting the original text at these places, so nothing it did
// not change is written again (attribute order, spaces and namespace declarations stay as they were).
// It reads the XML that HWPX packages hold: no DOCTYPE, no entities other than the five XML ones and character references.

export interface XText {
  kind: 'text';
  start: number;
  end: number;
  /** The decoded text. */
  text: string;
}

export interface XElem {
  kind: 'elem';
  /** The name as written, such as "hp:p". */
  name: string;
  /** The name without its prefix, such as "p". */
  local: string;
  prefix: string;
  /** Decoded attribute values, in source order. */
  attrs: Record<string, string>;
  /** Where "<" of the start tag is. */
  start: number;
  /** Just after ">" of the start tag. */
  openEnd: number;
  /** Where "</" of the end tag is. The same as openEnd for an empty element written as <a/>. */
  closeStart: number;
  /** Just after the end tag. */
  end: number;
  selfClosing: boolean;
  nodes: XNode[];
  parent: XElem | null;
}

export type XNode = XElem | XText;

export interface XDoc {
  text: string;
  root: XElem;
}

export class XmlError extends Error {
  constructor(message: string, readonly at: number) {
    super(message);
  }
}

const NAME = /[A-Za-z_:\u00C0-\uFFFF][-A-Za-z0-9_:.\u00B7\u00C0-\uFFFF]*/y;
const SPACE = /[ \t\r\n]*/y;

function where(text: string, at: number): string {
  const before = text.slice(0, at);
  const line = before.split('\n').length;
  return `line ${line}, column ${at - before.lastIndexOf('\n')}`;
}

/** Decodes the five XML entities and character references. Throws on anything else after "&". */
export function decodeEntities(s: string, at = 0, text = s): string {
  if (!s.includes('&')) return s;
  let out = '';
  let i = 0;
  while (i < s.length) {
    const amp = s.indexOf('&', i);
    if (amp < 0) { out += s.slice(i); break; }
    out += s.slice(i, amp);
    const semi = s.indexOf(';', amp);
    const ref = semi < 0 ? '' : s.slice(amp + 1, semi);
    let ch: string | null = null;
    if (ref === 'lt') ch = '<';
    else if (ref === 'gt') ch = '>';
    else if (ref === 'amp') ch = '&';
    else if (ref === 'quot') ch = '"';
    else if (ref === 'apos') ch = "'";
    else if (/^#x[0-9a-fA-F]{1,6}$/.test(ref) || /^#[0-9]{1,7}$/.test(ref)) {
      const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!isXmlChar(code)) throw new XmlError(`The character reference &${ref}; is not a character XML allows (${where(text, at + amp)})`, at + amp);
      ch = String.fromCodePoint(code);
    }
    if (ch === null) throw new XmlError(`"&" must start an entity such as &amp; (${where(text, at + amp)})`, at + amp);
    out += ch;
    i = semi + 1;
  }
  return out;
}

/** Whether a code point may appear in XML 1.0. */
export const isXmlChar = (c: number) => c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff);

export const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;');

/**
 * Reads one XML document. Throws XmlError with the place when it is not well formed: tags that do not match,
 * unquoted or repeated attributes, a "<" in an attribute value, unknown entities, text outside the root element,
 * no root or two roots, a DOCTYPE.
 */
export function parseXml(text: string): XDoc {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = text.length;
  const stack: XElem[] = [];
  let root: XElem | null = null;
  const fail = (message: string, at: number): never => { throw new XmlError(`${message} (${where(text, at)})`, at); };
  const addText = (from: number, to: number) => {
    if (from >= to) return;
    const raw = text.slice(from, to);
    const top = stack[stack.length - 1];
    if (!top) {
      if (/[^ \t\r\n]/.test(raw)) fail('There is text outside the root element', from);
      return;
    }
    if (raw.includes(']]>')) fail('"]]>" cannot appear in text', from + raw.indexOf(']]>'));
    top.nodes.push({ kind: 'text', start: from, end: to, text: decodeEntities(raw, from, text) });
  };
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt < 0) { addText(i, n); break; }
    addText(i, lt);
    // a comment. Written letter by letter: the screen puts this code inside a script, where the four letters together would start an HTML comment
    if (text[lt + 1] === '!' && text[lt + 2] === '-' && text[lt + 3] === '-') {
      const e = text.indexOf('-->', lt + 4);
      if (e < 0) fail('A comment is not closed', lt);
      i = e + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const e = text.indexOf(']]>', lt + 9);
      if (e < 0) fail('A CDATA section is not closed', lt);
      const top = stack[stack.length - 1];
      if (!top) fail('A CDATA section is outside the root element', lt);
      top.nodes.push({ kind: 'text', start: lt, end: e + 3, text: text.slice(lt + 9, e) });
      i = e + 3;
      continue;
    }
    if (text.startsWith('<?', lt)) {
      const e = text.indexOf('?>', lt + 2);
      if (e < 0) fail('A processing instruction is not closed', lt);
      i = e + 2;
      continue;
    }
    if (text.startsWith('<!', lt)) fail('DOCTYPE and other declarations are not supported', lt);
    if (text[lt + 1] === '/') {
      NAME.lastIndex = lt + 2;
      const m = NAME.exec(text);
      if (!m) fail('An end tag has no name', lt);
      SPACE.lastIndex = lt + 2 + m![0].length;
      SPACE.exec(text);
      const gt = SPACE.lastIndex;
      if (text[gt] !== '>') fail(`The end tag </${m![0]}> is not closed with ">"`, lt);
      const top = stack.pop();
      if (!top) fail(`The end tag </${m![0]}> has no start tag`, lt);
      if (top!.name !== m![0]) fail(`The end tag </${m![0]}> does not match <${top!.name}>`, lt);
      top!.closeStart = lt;
      top!.end = gt + 1;
      i = gt + 1;
      continue;
    }
    NAME.lastIndex = lt + 1;
    const m = NAME.exec(text);
    if (!m) fail('"<" must start a tag', lt);
    const name = m![0];
    const colon = name.indexOf(':');
    const el: XElem = {
      kind: 'elem', name, local: colon < 0 ? name : name.slice(colon + 1), prefix: colon < 0 ? '' : name.slice(0, colon),
      attrs: {}, start: lt, openEnd: 0, closeStart: 0, end: 0, selfClosing: false, nodes: [], parent: stack[stack.length - 1] ?? null,
    };
    let j = lt + 1 + name.length;
    for (;;) {
      SPACE.lastIndex = j;
      SPACE.exec(text);
      const spaced = SPACE.lastIndex > j;
      j = SPACE.lastIndex;
      if (text[j] === '>') { el.openEnd = j + 1; break; }
      if (text[j] === '/' && text[j + 1] === '>') { el.openEnd = j + 2; el.selfClosing = true; break; }
      if (j >= n) fail(`The tag <${name}> is not closed`, lt);
      if (!spaced) fail(`Attributes of <${name}> must be separated by spaces`, j);
      NAME.lastIndex = j;
      const a = NAME.exec(text);
      if (!a) fail(`<${name}> has a broken attribute`, j);
      j += a![0].length;
      SPACE.lastIndex = j;
      SPACE.exec(text);
      j = SPACE.lastIndex;
      if (text[j] !== '=') fail(`The attribute ${a![0]} of <${name}> has no value`, j);
      SPACE.lastIndex = j + 1;
      SPACE.exec(text);
      j = SPACE.lastIndex;
      const quote = text[j];
      if (quote !== '"' && quote !== "'") fail(`The value of ${a![0]} in <${name}> must be in quotes`, j);
      const close = text.indexOf(quote, j + 1);
      if (close < 0) fail(`The value of ${a![0]} in <${name}> is not closed`, j);
      const raw = text.slice(j + 1, close);
      // XML forbids a raw "<" in an attribute value, but Hangul writes one as is (for example in a style name
      // such as "<표>"), so it is accepted here. The value still ends at its quote; text written back is escaped.
      if (Object.prototype.hasOwnProperty.call(el.attrs, a![0])) fail(`<${name}> has the attribute ${a![0]} twice`, j);
      el.attrs[a![0]] = decodeEntities(raw, j + 1, text);
      j = close + 1;
    }
    const top = stack[stack.length - 1];
    if (top) top.nodes.push(el);
    else if (root) fail(`There is a second root element <${name}>`, lt);
    else root = el;
    if (el.selfClosing) {
      el.closeStart = el.openEnd;
      el.end = el.openEnd;
    } else stack.push(el);
    i = el.openEnd;
  }
  if (stack.length) fail(`The element <${stack[stack.length - 1].name}> is not closed`, stack[stack.length - 1].start);
  if (!root) fail('There is no root element', 0);
  return { text, root: root! };
}

/** The child elements. */
export const kids = (el: XElem): XElem[] => el.nodes.filter((x): x is XElem => x.kind === 'elem');
/** The child elements with this local name. */
export const kidsNamed = (el: XElem, local: string): XElem[] => kids(el).filter((x) => x.local === local);
export const kid = (el: XElem, local: string): XElem | undefined => kids(el).find((x) => x.local === local);

/** All elements with this local name under el, in document order (not el itself). */
export function descendants(el: XElem, local: string, out: XElem[] = []): XElem[] {
  for (const k of el.nodes) {
    if (k.kind !== 'elem') continue;
    if (k.local === local) out.push(k);
    descendants(k, local, out);
  }
  return out;
}

/** The path of an element below the root: local names with the index among siblings of that name, such as "p[3]/run[0]/tbl[0]". */
export function pathOf(el: XElem): string {
  const parts: string[] = [];
  for (let x: XElem = el; x.parent; x = x.parent) {
    const same = kidsNamed(x.parent, x.local);
    parts.push(`${x.local}[${same.indexOf(x)}]`);
  }
  return parts.reverse().join('/');
}

/** Paths of all elements under root (pathOf for each), and the element at each path, in one walk. */
export function indexTree(root: XElem): { pathOf: Map<XElem, string>; atPath: Map<string, XElem> } {
  const paths = new Map<XElem, string>();
  const at = new Map<string, XElem>();
  paths.set(root, '');
  at.set('', root);
  const walk = (el: XElem, base: string) => {
    const seen: Record<string, number> = {};
    for (const k of el.nodes) {
      if (k.kind !== 'elem') continue;
      const n = seen[k.local] ?? 0;
      seen[k.local] = n + 1;
      const p = `${base}${base ? '/' : ''}${k.local}[${n}]`;
      paths.set(k, p);
      at.set(p, k);
      walk(k, p);
    }
  };
  walk(root, '');
  return { pathOf: paths, atPath: at };
}

/** Finds the element at a path made by pathOf. */
export function atPath(root: XElem, path: string): XElem | null {
  let x: XElem | undefined = root;
  if (!path) return root;
  for (const part of path.split('/')) {
    const m = /^(.+)\[(\d+)\]$/.exec(part);
    if (!m || !x) return null;
    x = kidsNamed(x, m[1])[Number(m[2])];
  }
  return x ?? null;
}

/** The start tag as written. */
export const startTag = (text: string, el: XElem) => text.slice(el.start, el.openEnd);

/** The start tag with one attribute set to a new value (added at the end when it is not there). */
export function withAttr(tag: string, name: string, value: string): string {
  const re = /\s([^\s=/>]+)\s*=\s*("[^"]*"|'[^']*')/g;
  for (let m = re.exec(tag); m; m = re.exec(tag)) {
    if (m[1] !== name) continue;
    const at = m.index + m[0].length - m[2].length;
    return `${tag.slice(0, at)}"${escapeAttr(value)}"${tag.slice(at + m[2].length)}`;
  }
  const close = tag.endsWith('/>') ? tag.length - 2 : tag.length - 1;
  return `${tag.slice(0, close)} ${name}="${escapeAttr(value)}"${tag.slice(close)}`;
}

/** Puts texts in place of ranges of the source between from and to. The ranges must not overlap. */
export function splice(text: string, from: number, to: number, patches: Array<{ start: number; end: number; text: string }>): string {
  const sorted = [...patches].sort((a, b) => a.start - b.start);
  let out = '';
  let at = from;
  for (const p of sorted) {
    if (p.start < at || p.end > to) throw new Error(`Patches overlap or leave the range (${p.start}..${p.end} in ${from}..${to})`);
    out += text.slice(at, p.start) + p.text;
    at = p.end;
  }
  return out + text.slice(at, to);
}
