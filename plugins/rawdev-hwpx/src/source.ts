// The source of paragraphs: read_concept with a scope such as "src:pa3" gives the OWPML XML a paragraph has now,
// with the header definitions it uses; src.set and src.patch replace it after checking it, and the records of the
// paragraph are read again from the new XML. With these the AI can change anything a paragraph holds (rows and
// merged cells of tables, pictures, formats) in one checked way, instead of one operation for each.
import { autoCharOf, COMPONENT_TAGS, currentXml, modelSource, OBJECT_TAGS, objectIds, tableProblems } from './hwpx/fragment.ts';
import { ADDED_KINDS, type AddedKind, type CharLook, type DefKind, type DefsItem, type DocItem, type Fmt, type Item, type Model, objectName, type ParaItem, type SecItem } from './hwpx/model.ts';
import { borderFillOf, charFmtOf, HwpxError, paraFmtOf, readBullet, readCharLook, readFragment, readNumbering, readParaLook } from './hwpx/read.ts';
import { charPrXml } from './hwpx/write.ts';
import { descendants, kids, kidsNamed, parseXml, splice, startTag, withAttr, type XElem, XmlError } from './hwpx/xml.ts';
import type { Tx } from './records.ts';
import { bad, cut, got, isObject, LIMIT, many, num, onlyKeys, q, Reject, some } from './values.ts';

type Input = Record<string, unknown>;
export type Get = (id: string) => Item | undefined;

/** Attributes of section XML that point to a definition of header.xml, or to a picture of the package (bin). */
const REF_KIND: Record<string, DefKind | 'bin'> = { charPrIDRef: 'charPr', paraPrIDRef: 'paraPr', styleIDRef: 'style', borderFillIDRef: 'borderFill', binaryItemIDRef: 'bin' };
const KIND_NAMES: Record<DefKind | 'bin', string> = { charPr: 'character format (charPr)', paraPr: 'paragraph format (paraPr)', style: 'style', borderFill: 'border fill (borderFill)', numbering: 'numbering', bullet: 'bullet', bin: 'picture (binary item)' };
/** An empty value and 4294967295 (all bits set) mean "none". */
const NONE = new Set(['', '4294967295']);
const PLACEHOLDER = /^new:[A-Za-z0-9_.-]{1,40}$/;
const FONT_LANGS: Record<string, string> = { hangul: 'HANGUL', latin: 'LATIN', hanja: 'HANJA', japanese: 'JAPANESE', other: 'OTHER', symbol: 'SYMBOL', user: 'USER' };
const BAD_CHAR = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;
const NO_SOURCE = 'This document was opened without its source XML (it was too large for that, or an older version of the plugin opened it), so src: reads, src.set and src.patch do not work on it; the other operations do. To change the XML, ask the person to split the document in Hangul and open a part';
/** The largest object id Hangul writes (a signed 32-bit number), and where new ids start when the ids of the file reach it. */
const MAX_ID = 2147483647;

// --- where a paragraph is ---

export function sectionOf(get: Get, id: string): string {
  let at = id;
  for (let k = 0; k < 64; k += 1) {
    const it = get(at);
    if (!it || it.type === 'doc' || it.type === 'output' || it.type === 'defs') break;
    if (it.type === 'sec') return at;
    at = it.in;
  }
  throw new Reject('INVALID_STATE', `${id} is not in a section`);
}

/** Where a paragraph is, for summaries: "pa3", "pa7 in cell ce2 of table tb1", "pa17 in the footnote bx1". */
function placeOf(get: Get, id: string): string {
  const p = get(id);
  const h = p?.type === 'para' ? get(p.in) : undefined;
  if (h?.type === 'cell') return `${id} in cell ${p!.type === 'para' ? p!.in : ''} of table ${h.in}`;
  if (h?.type === 'box') return `${id} in the ${objectName(h.kind)} ${(p as ParaItem).in}`;
  return id;
}

/** The paragraph whose source a target of src: gives: a paragraph, or the paragraph that holds a table, cell, picture or note. */
function sourcePara(get: Get, id: string): { pid: string; why: string } {
  const it = get(id);
  if (!it) throw new Reject('TARGET_NOT_FOUND', `There is no ${q(id.slice(0, 80))} in this document. src: takes a paragraph, table, cell, picture or note id, such as "src:pa3"`);
  if (it.type === 'para') return { pid: id, why: '' };
  if (it.type === 'doc' || it.type === 'sec' || it.type === 'output' || it.type === 'defs') throw new Reject('INVALID_INPUT', `src: takes a paragraph, table, cell, picture or note id, and ${id} is ${it.type === 'sec' ? 'a section' : it.type === 'doc' ? 'the document' : 'not one'}. Read the paragraphs of a section by their ids, such as "src:pa3"`);
  const what = it.type === 'cell' ? `cell ${id} of table ${it.in}` : it.type === 'table' ? `table ${id}` : it.type === 'pic' ? `picture ${id}` : `the ${objectName(it.kind)} ${id}`;
  let at = it.in;
  for (let k = 0; k < 64; k += 1) {
    const x = get(at);
    if (x?.type === 'para') return { pid: at, why: `, the paragraph that holds ${what}` };
    if (!x || x.type === 'doc' || x.type === 'sec' || x.type === 'output' || x.type === 'defs') break;
    at = x.in;
  }
  throw new Reject('INVALID_STATE', `${id} is not in a paragraph`);
}

export function defsOf(get: Get, doc: DocItem): DefsItem {
  const d = doc.defs ? get(doc.defs) : undefined;
  if (d?.type !== 'defs') throw new Reject('INVALID_STATE', NO_SOURCE);
  return d;
}

/** The XML a paragraph has now. */
function currentOf(m: Model, pid: string): string {
  try {
    return currentXml(m, pid);
  } catch (e) {
    if (e instanceof HwpxError) throw new Reject('INVALID_STATE', `The source of ${pid} cannot be made: ${e.message}`);
    throw e;
  }
}

/** The definition of an id as XML: one src.set added, or one of the file. */
const defXml = (doc: DocItem, defs: DefsItem, kind: DefKind, id: string): string | undefined => (ADDED_KINDS.includes(kind as AddedKind) ? doc.added?.[kind as AddedKind]?.[id] : undefined) ?? defs[kind][id];

/**
 * The header definitions some XML uses, in the order charPr, paraPr, style, borderFill, numbering, bullet: the ones
 * its attributes name, the border fills those formats name, and the numberings and bullets of the paragraph formats.
 */
function usedDefs(xml: string, doc: DocItem, defs: DefsItem, outline: string | undefined): Array<[DefKind, string, string | undefined]> {
  const want: Record<DefKind, Set<string>> = { charPr: new Set(), paraPr: new Set(), style: new Set(), borderFill: new Set(), numbering: new Set(), bullet: new Set() };
  const walk = (el: XElem) => {
    for (const [a, v] of Object.entries(el.attrs)) { const k = REF_KIND[a]; if (k && k !== 'bin' && !NONE.has(v) && !v.startsWith('new:')) want[k].add(v); }
    for (const k of kids(el)) walk(k);
  };
  walk(parseXml(xml).root);
  for (const id of want.style) { const s = doc.styles[id]; if (s) { if (s.paraPr) want.paraPr.add(s.paraPr); if (s.charPr) want.charPr.add(s.charPr); } }
  for (const kind of ['charPr', 'paraPr'] as const) {
    for (const id of want[kind]) {
      const x = defXml(doc, defs, kind, id);
      if (!x) continue;
      const el = parseXml(x).root;
      for (const b of [el, ...descendants(el, 'border')]) if (b.attrs.borderFillIDRef && !NONE.has(b.attrs.borderFillIDRef)) want.borderFill.add(b.attrs.borderFillIDRef);
      for (const h of descendants(el, 'heading')) {
        if (h.attrs.type === 'NUMBER' && h.attrs.idRef) want.numbering.add(h.attrs.idRef);
        if (h.attrs.type === 'BULLET' && h.attrs.idRef) want.bullet.add(h.attrs.idRef);
        if (h.attrs.type === 'OUTLINE' && outline) want.numbering.add(outline);
      }
    }
  }
  const order = (a: string, b: string) => Number(a) - Number(b) || (a < b ? -1 : a > b ? 1 : 0);
  return (Object.keys(want) as DefKind[]).flatMap((kind) => [...want[kind]].sort(order).map((id) => [kind, id, defXml(doc, defs, kind, id)] as [DefKind, string, string | undefined]));
}

// --- reading ---

/** The targets of src: in a scope, without the prefix. */
export const sourceTargets = (targets: string[]) => targets.filter((t) => t.startsWith('src:'));

/**
 * The sources a read_concept scope asks for with "src:id": the XML of each paragraph as it is now, the records it
 * holds, and the header definitions it uses. At most LIMIT.srcRead characters.
 */
export function readSources(m: Model, targets: string[]): { lines: string[]; labels: string[]; records: string[]; json: unknown[] } {
  const get: Get = (id) => m.items[id];
  const doc = m.items[m.doc!] as DocItem;
  const defs = defsOf(get, doc);
  const source = modelSource(m);
  const out = { lines: [] as string[], labels: [] as string[], records: [] as string[], json: [] as unknown[] };
  const seen = new Set<string>();
  let used = 0;
  const left: string[] = [];
  for (const t of targets) {
    const { pid, why } = sourcePara(get, t.slice(4));
    if (seen.has(pid)) continue;
    seen.add(pid);
    if (left.length) { left.push(pid); continue; }
    const xml = currentOf(m, pid);
    const sec = get(sectionOf(get, pid)) as SecItem;
    const list = usedDefs(xml, doc, defs, sec.outline);
    // the records inside, with the XML id of each table and picture, so the two can be matched
    const inside: string[] = [];
    const visit = (id: string) => {
      const it = get(id);
      if (!it) return;
      const xid = 'src' in it && it.src ? source.node(it.src)?.attrs.id : undefined;
      if (it.type === 'table') { inside.push(`table ${id} (hp:tbl${xid ? ` id="${xid}"` : ''}, cells ${it.cells[0]} to ${it.cells[it.cells.length - 1]})`); [...it.boxes, ...it.cells].forEach(visit); }
      if (it.type === 'pic') { inside.push(`picture ${id} (hp:pic${xid ? ` id="${xid}"` : ''})`); it.boxes.forEach(visit); }
      if (it.type === 'box') { inside.push(`${objectName(it.kind)} ${id}`); it.paras.forEach(visit); }
      if (it.type === 'cell') it.paras.forEach(visit);
      if (it.type === 'para') for (const x of it.runs) (x.ids ?? []).forEach(visit);
    };
    visit(pid);
    const block = [
      `Source of ${placeOf(get, pid)}${why}, as it is now: OWPML XML without the line layout, which Hangul makes again. Change it with src.patch (exact pieces of this text) or src.set (the whole paragraph).${inside.length ? ` It holds ${some(inside, 30)}.` : ''}`,
      xml,
      ...(/new:[^"~]{1,20}~/.test(xml) ? ['A charPrIDRef such as "new:9~bold=true" is a format changed in this work and not saved yet: format 9 with that change. Keep it as it is, or give the id of a format.'] : []),
      ...(list.length ? [`Header definitions it uses (header.xml, read only; to use a new one, define it in header of src.set or src.patch):`, ...list.map(([kind, id, x]) => x ?? `(${KIND_NAMES[kind]} ${id} is not in header.xml)`)] : []),
    ];
    const size = block.reduce((n, l) => n + l.length + 1, 0);
    if (used + size > LIMIT.srcRead) {
      if (!used) throw new Reject('RESOURCE_LIMIT', `The source of ${pid} with its definitions is ${many(size, 'character')}, more than one read gives (${num(LIMIT.srcRead)}). Read the paragraphs inside its cells by their own ids, such as "src:${firstInner(get, pid) ?? 'pa1'}", and change them one by one`);
      left.push(pid);
      continue;
    }
    used += size;
    out.lines.push(...block);
    out.labels.push(`source of ${pid}`);
    out.records.push(pid);
    out.json.push({ id: pid, xml, header: Object.fromEntries(list.filter(([, , x]) => x).map(([kind, id, x]) => [`${kind} ${id}`, x])) });
  }
  if (left.length) out.lines.push(`... the sources of ${some(left)} are not shown: one read gives ${num(LIMIT.srcRead)} characters. Read them in another read_concept.`);
  return out;
}

/** A paragraph inside the objects of a paragraph, for the advice to read a smaller part. */
function firstInner(get: Get, pid: string): string | undefined {
  const p = get(pid);
  for (const x of p?.type === 'para' ? p.runs : []) {
    for (const k of x.ids ?? []) {
      const it = get(k);
      const cell = it?.type === 'table' ? get(it.cells[0]) : undefined;
      if (cell?.type === 'cell') return cell.paras[0];
      if (it?.type === 'box') return it.paras[0];
    }
  }
  return undefined;
}

// --- the definitions an operation adds ---

/** The definitions of header.xml, those src.set added before, and those this operation adds. */
class Book {
  readonly made: Record<AddedKind, Record<string, string>> = { charPr: {}, paraPr: {}, borderFill: {} };
  /** Placeholders of header (new:name) and of formats not saved yet (new:9~bold=true), with the kind and the id they get. */
  readonly names = new Map<string, { kind: AddedKind; id: string }>();
  readonly used = new Set<string>();
  private readonly next: Partial<Record<AddedKind, number>> = {};
  constructor(readonly doc: DocItem, readonly defs: DefsItem) {}

  xml(kind: DefKind, id: string): string | undefined {
    return (ADDED_KINDS.includes(kind as AddedKind) ? this.made[kind as AddedKind][id] : undefined) ?? defXml(this.doc, this.defs, kind, id);
  }
  has(kind: DefKind | 'bin', id: string): boolean {
    return kind === 'bin' ? Boolean(this.doc.bins[id]) : this.xml(kind, id) !== undefined;
  }
  /** An id after the largest one of the kind. */
  fresh(kind: AddedKind): string {
    this.next[kind] ??= Math.max(-1, ...[...Object.keys(this.defs[kind]), ...Object.keys(this.doc.added?.[kind] ?? {})].map(Number).filter(Number.isFinite)) + 1;
    const id = String(this.next[kind]);
    this.next[kind]! += 1;
    return id;
  }
  /** The value to write for an attribute that names a placeholder, or null when it names none. */
  resolve(attr: string, v: string, what: string): string | null {
    if (!v.startsWith('new:')) return null;
    const kind = REF_KIND[attr];
    const named = this.names.get(v);
    if (named) {
      if (named.kind !== kind) throw bad(`${what}: ${attr}="${v}" names ${v}, which is a ${named.kind}, not a ${kind}`);
      this.used.add(v);
      return named.id;
    }
    const auto = attr === 'charPrIDRef' ? autoCharOf(v) : null;
    if (auto) return this.auto(v, auto.cp, auto.f, what);
    throw bad(`${what}: ${attr}="${v}" is not defined. Define ${v} in header, or use the id of a definition the document has`);
  }
  /** A format not saved yet (autoChar) becomes a new charPr, copied from the one it starts from. */
  private auto(name: string, cp: string, f: Fmt, what: string): string {
    const had = this.names.get(name);
    if (had) return had.id;
    const base = this.xml('charPr', cp);
    if (!base) throw bad(`${what}: ${name} starts from the character format ${cp}, which the document does not have`);
    const id = this.fresh('charPr');
    this.made.charPr[id] = charPrXml(base, parseXml(base).root, id, f);
    this.names.set(name, { kind: 'charPr', id });
    return id;
  }
}

/** XML with some attributes of some elements set, and some elements left out. */
function patched(text: string, sets: Map<XElem, Array<[string, string]>>, drops: XElem[]): string {
  const patches = drops.map((e) => ({ start: e.start, end: e.end, text: '' }));
  for (const [el, list] of sets) {
    let tag = startTag(text, el);
    for (const [a, v] of list) tag = withAttr(tag, a, v);
    patches.push({ start: el.start, end: el.openEnd, text: tag });
  }
  return splice(text, 0, text.length, patches);
}

/** Refuses XML with a comment, a declaration or a processing instruction, and XML that is not well formed. */
function parseGiven(text: string, what: string, wrap: boolean): XElem {
  if (/<[!?]/.test(text)) throw bad(`${what} holds <! or <? (a comment, a declaration or a processing instruction). Give only the elements`);
  try {
    return parseXml(wrap ? `<r>${text}</r>` : text).root;
  } catch (e) {
    if (!(e instanceof XmlError)) throw e;
    // the place in the text that was given, not in the wrapper
    const msg = wrap ? e.message.replace(/\(line 1, column (\d+)\)$/, (_, c: string) => `(line 1, column ${Number(c) - 3})`) : e.message;
    throw bad(`${what} is not well-formed XML: ${msg}`);
  }
}

/** Refuses prefixes the part does not declare at its root, and namespace declarations. */
function checkNamespaces(root: XElem, ns: Record<string, string>, what: string) {
  const walk = (el: XElem) => {
    if (!(el.prefix in ns)) throw bad(`${what}: the prefix of <${el.name}> is not one the document declares (${Object.keys(ns).filter(Boolean).join(', ')}). Use the prefixes of the source you read`);
    for (const a of Object.keys(el.attrs)) {
      if (a === 'xmlns' || a.startsWith('xmlns:')) throw bad(`${what}: <${el.name}> declares ${a}. Leave namespace declarations out: the document declares its prefixes once, at the top of the part`);
      const c = a.indexOf(':');
      if (c > 0 && a.slice(0, c) !== 'xml' && !(a.slice(0, c) in ns)) throw bad(`${what}: the prefix of the attribute ${a} of <${el.name}> is not one the document declares`);
    }
    for (const k of kids(el)) walk(k);
  };
  walk(root);
}

/** Refuses a reference to a definition or picture that is not there. */
function checkRefs(root: XElem, book: Book, what: string) {
  const walk = (el: XElem) => {
    for (const [a, v] of Object.entries(el.attrs)) {
      if (v.startsWith('new:')) throw bad(`${what}: <${el.name}> has ${a}="${v}". A new: name goes only in an attribute that names a character format, paragraph format or border fill (charPrIDRef, paraPrIDRef, borderFillIDRef)`);
      const kind = REF_KIND[a];
      if (!kind || NONE.has(v) || book.has(kind, v)) continue;
      throw bad(`${what}: <${el.name}> has ${a}="${v}", but the document has no ${KIND_NAMES[kind]} ${v}.${kind === 'bin' ? ' A picture can use only the pictures the document holds. To put in a new one, add the PNG or JPEG file with add_file and use pic.add' : ' Use one the source you read uses, or define a new one in header'}`);
    }
    for (const k of kids(el)) walk(k);
  };
  walk(root);
}

/** The ids and instids of objects in the document: in the source of every paragraph the records keep. */
export function documentIds(m: Model): { ids: Set<string>; inst: Set<string> } {
  const out = { ids: new Set<string>(), inst: new Set<string>() };
  for (const it of Object.values(m.items)) {
    if (it.type !== 'para' || typeof it.x !== 'string') continue;
    const found = objectIds(it.x);
    for (const v of found.ids) out.ids.add(v);
    for (const v of found.inst) out.inst.add(v);
  }
  return out;
}

/** New numbers after the largest one in use, or from 1,000,000 up past the ones in use when that is past MAX_ID. */
export function numbers(used: Set<string>): () => string {
  let next = Math.max(0, ...[...used].map(Number).filter((n) => Number.isInteger(n) && n <= MAX_ID)) + 1;
  const low = next > MAX_ID;
  if (low) next = 1_000_000;
  return () => {
    while (low && used.has(String(next))) next += 1;
    const v = String(next);
    used.add(v);
    next += 1;
    return v;
  };
}

/**
 * Refuses ids that clash. An id in the XML that the paragraph has now stays with its object, as often as the paragraph
 * has it (an object written twice in a switch keeps its id in both); any other id must be used by nothing else in
 * the document, and once.
 */
function checkIds(given: string[], now: string[], doc: Set<string>, attr: string) {
  const count = (l: string[]) => l.reduce((c, v) => c.set(v, (c.get(v) ?? 0) + 1), new Map<string, number>());
  const [g, n] = [count(given), count(now)];
  for (const [v, k] of g) {
    if (n.has(v)) { if (k > n.get(v)!) throw bad(`Two objects in the XML have ${attr}="${v}". A copy of an object needs its own ${attr}: leave ${attr} out of the copy, and a new one is given`); continue; }
    if (k > 1) throw bad(`Two objects in the XML have ${attr}="${v}". Leave ${attr} out of new objects, and a new one is given to each`);
    if (doc.has(v)) throw bad(`${attr}="${v}" is used by another object of the document. Leave ${attr} out of new objects, and a new one is given`);
  }
}

const tagCount = (xml: string, tag: string) => (xml.match(new RegExp(`<(?:[\\w.-]+:)?${tag}(?=[\\s/>])`, 'g')) ?? []).length;

/** Copies an item read from XML with new ids for the records it points to. */
export function renamed(it: Item, n: (id: string) => string): Item {
  const c = JSON.parse(JSON.stringify(it)) as Item;
  if (c.type === 'sec' || c.type === 'cell' || c.type === 'box') c.paras = c.paras.map(n);
  if (c.type === 'table') { c.cells = c.cells.map(n); c.boxes = c.boxes.map(n); }
  if (c.type === 'pic') c.boxes = c.boxes.map(n);
  if (c.type === 'para') c.runs = c.runs.map((x) => (x.ids ? { ...x, ids: x.ids.map(n) } : x));
  if ('in' in c) c.in = n(c.in);
  return c;
}

// --- src.set and src.patch ---

function xmlInput(v: unknown): string[] {
  const list = typeof v === 'string' ? [v] : Array.isArray(v) ? v : null;
  if (!list || !list.length || list.some((x) => typeof x !== 'string')) throw bad(`xml is the XML of the new paragraph (an hp:p, or several one after another), or a list of them. Got: ${got(v)}`);
  if (list.length > LIMIT.lines) throw bad(`xml takes at most ${LIMIT.lines} paragraphs (got ${list.length})`);
  return list as string[];
}

function headerInput(v: unknown): Array<[string, string]> {
  if (v === undefined) return [];
  if (!isObject(v)) throw bad(`header is an object of new definitions for header.xml, such as { "new:red": "<hh:charPr ...>...</hh:charPr>" }. Got: ${got(v)}`);
  const list = Object.entries(v);
  if (list.length > LIMIT.srcItems) throw bad(`header takes at most ${LIMIT.srcItems} definitions (got ${list.length})`);
  for (const [k, x] of list) {
    if (!PLACEHOLDER.test(k)) throw bad(`Each name in header is new: and up to 40 letters, digits, ".", "-" or "_", such as "new:red". Got: ${q(k.slice(0, 60))}`);
    if (typeof x !== 'string') throw bad(`header ${q(k)} is the XML of one hh:charPr, hh:paraPr or hh:borderFill. Got: ${got(x)}`);
  }
  return list as Array<[string, string]>;
}

export function setSource(tx: Tx, input: Input): string {
  onlyKeys(input, ['para', 'xml', 'header'], 'src.set');
  tx.para(input.para);
  return applySource(tx, input.para as string, xmlInput(input.xml), headerInput(input.header), 'src.set');
}

export function patchSource(tx: Tx, input: Input): string {
  onlyKeys(input, ['para', 'edits', 'header'], 'src.patch');
  const pid = input.para as string;
  tx.para(pid);
  const edits = input.edits;
  if (!Array.isArray(edits) || !edits.length || edits.length > LIMIT.srcItems) throw bad(`edits is a list of { old, new }: exact pieces of the source of the paragraph and what to put in their place, at most ${LIMIT.srcItems}. Got: ${got(edits)}`);
  defsOf((id) => tx.get(id), tx.doc());
  let xml = currentOf(tx.m, pid);
  edits.forEach((e, i) => {
    if (!isObject(e) || typeof e.old !== 'string' || typeof e.new !== 'string' || Object.keys(e).some((k) => k !== 'old' && k !== 'new')) throw bad(`edits[${i}] is { old, new }, two texts. Got: ${got(e)}`);
    if (!e.old) throw bad(`edits[${i}].old is empty. Give the piece of the source to change`);
    const at = xml.indexOf(e.old);
    if (at < 0) throw new Reject('TARGET_NOT_FOUND', `edits[${i}].old is not in the source of ${pid}${i ? ' after the edits before it' : ''}: ${cut(e.old, 80)}. Read it with read_concept scope "src:${pid}" and copy the text exactly`);
    if (xml.indexOf(e.old, at + 1) >= 0) throw bad(`edits[${i}].old is in the source of ${pid} more than once: ${cut(e.old, 80)}. Give more of the text around it, so that it is there once`);
    xml = xml.slice(0, at) + e.new + xml.slice(at + e.old.length);
  });
  return applySource(tx, pid, [xml], headerInput(input.header), 'src.patch');
}

/**
 * Replaces paragraph pid with the paragraphs of texts, after checking them, and adds the header definitions. One
 * paragraph keeps the id of the record; the records under it, and several paragraphs, get new ids.
 */
function applySource(tx: Tx, pid: string, texts: string[], header: Array<[string, string]>, op: string): string {
  const doc = tx.doc();
  const get: Get = (id) => tx.get(id);
  const defs = defsOf(get, doc);
  const p = tx.para(pid);
  const holder = tx.holder(p.in);
  const secId = sectionOf(get, pid);
  const sec = tx.get(secId) as SecItem;
  const part = sec.src.part;
  const place = placeOf(get, pid);
  const current = currentOf(tx.m, pid);
  if (!header.length && texts.join('') === current) return `The source of ${place} was already this XML. Nothing changed`;
  const size = texts.reduce((n, t) => n + t.length, 0) + header.reduce((n, [k, x]) => n + k.length + x.length, 0);
  if (size > LIMIT.srcChars) throw new Reject('RESOURCE_LIMIT', `One ${op} takes at most ${many(LIMIT.srcChars, 'character')} of XML (got ${num(size)}). Change a paragraph inside a cell by its own id, or use src.patch`);
  const book = new Book(doc, defs);

  // 1. the new definitions of header.xml get their ids
  const headNs = defs.ns[defs.header] ?? {};
  const declared = header.map(([name, x]) => {
    const what = `header ${q(name)}`;
    const el = parseGiven(x, what, false);
    const kind = el.local as AddedKind;
    if (!ADDED_KINDS.includes(kind)) throw bad(`${what} is <${el.name}>. header adds character formats (hh:charPr), paragraph formats (hh:paraPr) and border fills (hh:borderFill)`);
    checkNamespaces(el, headNs, what);
    const id = book.fresh(kind);
    book.names.set(name, { kind, id });
    return { name, kind, id, x, el, what };
  });

  // 2. the paragraphs: one or more hp:p of the section's namespace
  const ns = defs.ns[part] ?? {};
  const paras: string[] = [];
  texts.forEach((t, i) => {
    const what = texts.length > 1 ? `xml[${i}]` : 'xml';
    const root = parseGiven(t, what, true);
    for (const n of root.nodes) {
      if (n.kind === 'text') { if (/\S/.test(n.text)) throw bad(`${what} has text outside the paragraphs: ${cut(n.text.trim(), 40)}. Give only hp:p elements`); continue; }
      if (n.local !== 'p' || !(ns[n.prefix] ?? '').endsWith('/paragraph')) throw bad(`${what} has <${n.name}> at the top. src.set takes paragraphs (hp:p); tables, pictures and shapes go in a run (hp:run) of a paragraph`);
      paras.push(t.slice(n.start - 3, n.end - 3));
    }
  });
  if (!paras.length) throw bad('xml holds no paragraph (hp:p). To remove a paragraph, use para.remove');
  if (paras.length > LIMIT.lines) throw bad(`xml holds ${paras.length} paragraphs; one ${op} takes at most ${LIMIT.lines}`);

  // 3. ids: the ones given must not clash, the ones left out are given
  const now = objectIds(current);
  const given = objectIds(paras.join(''));
  const inDoc = documentIds(tx.m);
  checkIds(given.ids, now.ids, inDoc.ids, 'id');
  checkIds(given.inst, now.inst, inDoc.inst, 'instid');
  const newId = numbers(new Set([...inDoc.ids, ...given.ids, ...now.ids]));
  const newInst = numbers(new Set([...inDoc.inst, ...given.inst, ...now.inst]));
  const filled = { id: 0, inst: 0 };
  const finals = paras.map((s, k) => {
    const what = paras.length > 1 ? `Paragraph ${k + 1} of the XML` : 'The XML';
    const root = parseXml(s).root;
    checkNamespaces(root, ns, what);
    const sets = new Map<XElem, Array<[string, string]>>();
    const set = (el: XElem, a: string, v: string) => sets.set(el, [...(sets.get(el) ?? []), [a, v]]);
    const drops: XElem[] = [];
    const walk = (el: XElem) => {
      // Hangul lays the lines out again for a paragraph without them
      if (el.local === 'linesegarray') { drops.push(el); return; }
      for (const [a, v] of Object.entries(el.attrs)) { if (REF_KIND[a]) { const r = book.resolve(a, v, what); if (r !== null) set(el, a, r); } }
      if (el.local === 'p' && el.attrs.id === undefined) set(el, 'id', '0');
      if (OBJECT_TAGS.includes(el.local) && el.attrs.id === undefined) { set(el, 'id', newId()); filled.id += 1; }
      if (COMPONENT_TAGS.has(el.local) && el.attrs.instid === undefined) { set(el, 'instid', newInst()); filled.inst += 1; }
      for (const c of kids(el)) walk(c);
    };
    walk(root);
    return { what, xml: patched(s, sets, drops) };
  });

  // 4. the header definitions, with their ids and the placeholders they use
  for (const d of declared) {
    const sets = new Map<XElem, Array<[string, string]>>();
    const set = (el: XElem, a: string, v: string) => sets.set(el, [...(sets.get(el) ?? []), [a, v]]);
    set(d.el, 'id', d.id);
    const walk = (el: XElem) => {
      for (const [a, v] of Object.entries(el.attrs)) { if (REF_KIND[a]) { const r = book.resolve(a, v, d.what); if (r !== null) set(el, a, r); } }
      for (const c of kids(el)) walk(c);
    };
    walk(d.el);
    book.made[d.kind][d.id] = patched(d.x, sets, []);
  }
  for (const d of declared) {
    if (!book.used.has(d.name)) throw bad(`header ${q(d.name)} is not used: no attribute of the XML names it. Name it in a charPrIDRef, paraPrIDRef or borderFillIDRef, or leave it out`);
    const el = parseXml(book.made[d.kind][d.id]).root;
    checkRefs(el, book, d.what);
    if (d.kind === 'charPr') {
      const ref = kids(el).find((c) => c.local === 'fontRef');
      for (const [a, v] of Object.entries(ref?.attrs ?? {})) { const lang = FONT_LANGS[a]; if (lang && !defs.faces[lang]?.[v]) throw bad(`${d.what}: fontRef has ${a}="${v}", but the document has no ${lang} font ${v}`); }
    }
    for (const h of descendants(el, 'heading')) {
      const kind = h.attrs.type === 'NUMBER' ? 'numbering' : h.attrs.type === 'BULLET' ? 'bullet' : null;
      if (kind && !book.has(kind, h.attrs.idRef ?? '')) throw bad(`${d.what}: heading has idRef="${h.attrs.idRef ?? ''}", but the document has no ${kind} ${h.attrs.idRef ?? ''}`);
    }
  }

  // 5. what the new paragraphs must be
  for (const { what, xml } of finals) {
    const root = parseXml(xml).root;
    checkRefs(root, book, what);
    const c = BAD_CHAR.exec(xml);
    if (c) throw bad(`${what} holds the character U+${c[0].charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}, which XML does not allow`);
    if (!kidsNamed(root, 'run').length) throw bad(`${what} has a paragraph without a run (hp:run). Give it at least an empty one, such as <hp:run charPrIDRef="0"/>`);
    for (const tbl of descendants(root, 'tbl')) {
      const list = tableProblems(tbl);
      if (list.length) throw bad(`${what}: ${list.slice(0, 3).join('. ')}`);
    }
  }
  const first = holder.type === 'sec' && holder.paras[0] === pid;
  const settings = finals.map((f) => tagCount(f.xml, 'secPr'));
  if (first && (settings[0] !== tagCount(current, 'secPr') || settings.slice(1).some(Boolean))) throw bad(`${pid} is the first paragraph of its section and holds its page settings (hp:secPr). Keep them in the first paragraph of the XML, once`);
  if (!first && settings.some(Boolean)) throw bad('Only the first paragraph of a section holds page settings (hp:secPr). Leave hp:secPr out');
  const columns = finals.reduce((n, f) => n + tagCount(f.xml, 'colPr'), 0);
  if (columns !== tagCount(current, 'colPr')) throw bad(`The paragraph has ${tagCount(current, 'colPr')} column settings (hp:colPr) and the XML ${columns}. Keep them as they are`);

  // 6. the records, read again from the new XML
  const keep = finals.length === 1;
  if (keep) for (const x of p.runs) for (const k of x.ids ?? []) tx.removeDeep(k);
  else tx.removeDeep(pid);
  const roots: string[] = [];
  const sinks: Array<ReturnType<typeof readFragment>> = [];
  const objects: string[] = [];
  for (const { xml } of finals) {
    const rid = keep ? pid : tx.create({ type: 'para', in: p.in, src: null, paraPr: '0', style: '0', runs: [] });
    const f = readFragment(xml, part, rid, p.in);
    const names = new Map([[f.root, rid]]);
    for (const lid of Object.keys(f.items)) if (lid !== f.root) names.set(lid, tx.create(f.items[lid]));
    const n = (x: string) => names.get(x) ?? x;
    for (const [lid, it] of Object.entries(f.items)) {
      const c = renamed(it, n);
      if (lid === f.root && c.type === 'para') {
        c.x = xml;
        // a page break only counts in the body of a section; the place on the page is not known any more
        if (holder.type === 'sec' && /^<[^>]*\spageBreak="1"/.test(xml)) c.pageBreak = true;
      }
      if (c.type === 'table') objects.push(`table ${n(lid)} (${c.rows} by ${c.cols})`);
      if (c.type === 'pic') objects.push(`picture ${n(lid)}`);
      if (c.type === 'box') objects.push(`${objectName(c.kind)} ${n(lid)}`);
      tx.put(n(lid), c);
    }
    roots.push(rid);
    sinks.push(f);
  }
  if (!keep) {
    const list = tx.holder(p.in).paras.slice();
    list.splice(list.indexOf(pid), 1, ...roots);
    tx.put(p.in, { ...tx.holder(p.in), paras: list });
  }
  // new page settings: the height of the text area, and so where Hangul ended the pages, is not known any more
  if (first) {
    const secPr = (x: string) => { const r = parseXml(x).root; const el = descendants(r, 'secPr')[0]; return el ? x.slice(el.start, el.end) : ''; };
    if (secPr(current) !== secPr(finals[0].xml)) {
      const { body: _body, ...rest } = tx.get(secId) as SecItem;
      const outline = /\soutlineShapeIDRef="([^"]{1,20})"/.exec(secPr(finals[0].xml))?.[1];
      tx.put(secId, { ...rest, ...(rest.outline !== undefined && outline ? { outline } : {}) });
    }
  }
  const looked = withLooks(doc, defs, book, sinks);
  if (JSON.stringify(looked) !== JSON.stringify(doc)) tx.put(tx.m.doc!, looked);

  const madeText = [...book.names].filter(([, v]) => book.made[v.kind][v.id]).map(([name, v]) => `${v.kind} ${v.id} for ${name}`);
  const idsText = [filled.id && many(filled.id, 'object id'), filled.inst && many(filled.inst, 'instid')].filter(Boolean).join(' and ');
  return `Replaced the source of ${place} with ${roots.length === 1 ? `one paragraph (${roots[0]})` : `${roots.length} paragraphs (${roots[0]} to ${roots[roots.length - 1]})`}${objects.length ? `, holding ${some(objects, 12)}` : ''}${madeText.length ? `. Added to header.xml: ${some(madeText, 12)}` : ''}${idsText ? `. Gave ${idsText} that the XML left out` : ''}`;
}

/**
 * The document with the definitions the operation added and how the new ones and those the new paragraphs use look,
 * for the screen: formats, border fills, numberings and bullets it did not have yet.
 */
function withLooks(doc: DocItem, defs: DefsItem, book: Book, sinks: Array<{ fills: Set<string>; paraPrs: Set<string>; charPrs: Set<string> }>): DocItem {
  const d: DocItem = { ...doc };
  const made = ADDED_KINDS.filter((k) => Object.keys(book.made[k]).length);
  if (made.length) {
    d.added = { ...doc.added };
    for (const k of made) d.added[k] = { ...doc.added?.[k], ...book.made[k] };
  }
  const el = (kind: DefKind, id: string) => { const x = book.xml(kind, id); return x ? parseXml(x).root : undefined; };
  const hangul = Object.fromEntries(Object.entries(defs.faces.HANGUL ?? {}).map(([id, f]) => [id, f[0]]));
  const all = (k: 'fills' | 'paraPrs' | 'charPrs') => new Set(sinks.flatMap((s) => [...s[k]]));
  for (const id of Object.keys(book.made.charPr)) d.charPrs = { ...d.charPrs, [id]: charFmtOf(el('charPr', id)!, hangul) };
  for (const id of Object.keys(book.made.paraPr)) d.paraPrs = { ...d.paraPrs, [id]: paraFmtOf(el('paraPr', id)!) };
  if (d.paraLooks) {
    for (const id of all('paraPrs')) {
      if (d.paraLooks[id] || !el('paraPr', id)) continue;
      const look = readParaLook(el('paraPr', id)!);
      d.paraLooks = { ...d.paraLooks, [id]: look };
      const [kind, ref] = look.hd ?? [];
      if (kind === 'n' && !d.numberings?.[ref!] && el('numbering', ref!)) d.numberings = { ...d.numberings, [ref!]: readNumbering(el('numbering', ref!)!) };
      if (kind === 'b' && !d.bullets?.[ref!] && el('bullet', ref!)) d.bullets = { ...d.bullets, [ref!]: readBullet(el('bullet', ref!)!) };
    }
  }
  if (d.charLooks) {
    const fonts = [...(d.fonts ?? [])];
    const font = (name: string) => { let k = fonts.indexOf(name); if (k < 0) k = fonts.push(name) - 1; return k; };
    for (const id of all('charPrs')) {
      if (d.charLooks[id] || !el('charPr', id)) continue;
      d.charLooks = { ...d.charLooks, [id]: readCharLook(el('charPr', id)!, defs.faces, font) as CharLook };
    }
    if (fonts.length !== (d.fonts ?? []).length) d.fonts = fonts;
  }
  if (d.borderFills) for (const id of all('fills')) if (!d.borderFills[id] && el('borderFill', id)) d.borderFills = { ...d.borderFills, [id]: borderFillOf(el('borderFill', id)!) };
  return d;
}
