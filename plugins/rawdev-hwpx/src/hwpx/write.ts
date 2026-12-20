// Writing an HWPX file from the original package and the model. Only what changed is written again:
// - a ZIP entry nobody changed is copied byte for byte (zip.ts);
// - in a changed part, every element that did not change is cut from the original text, not written again;
// - a changed paragraph is written from its pieces, and its tables, pictures and other objects are still cut
//   from the original (with their own changed paragraphs put in);
// - a paragraph whose page break is the only change gets only its pageBreak attribute changed, and keeps its line layout;
// - a changed character format becomes a new charPr in header.xml, copied from the one it starts from.
import { ADDED_KINDS, type AddedKind, FMT_KEYS, type Fmt, type Holder, isHolder, type Item, type Model, type ParaItem, type Piece, piecesText, type Src } from './model.ts';
import { HwpxError, MIMETYPE, paraPieces, type Pkg, tText } from './read.ts';
import { descendants, escapeText, indexTree, kid, kids, kidsNamed, parseXml, splice, startTag, withAttr, type XElem } from './xml.ts';
import { writeZip } from './zip.ts';

/**
 * Whether a changed paragraph loses its line layout (hp:linesegarray). Hangul computes the layout again when it
 * opens a paragraph without one; a layout left from the old text is said to make letters overlap. This is the
 * one place to change the default. check/review.mts makes files both ways to compare in Hangul.
 */
export const DROP_LINESEGS = true;

/** Whether a changed file gets a new Preview/PrvText.txt (the text a file browser shows), so deleted text does not stay in it. */
export const REFRESH_PREVIEW_TEXT = true;

export interface WriteOptions {
  dropLineSegs?: boolean;
  refreshPreview?: boolean;
  /**
   * The bytes of the pictures pic.add put in the document (a BinInfo with file), by work file id. The screen reads
   * them from the work; every one a picture of the model uses must be here.
   */
  pictures?: Map<string, Uint8Array>;
}

/** What a PNG and a JPEG file start with. */
const PICTURE_MAGIC: Record<string, number[]> = { png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], jpg: [0xff, 0xd8, 0xff] };

/**
 * The pictures to add to the package: those that pic.add put in the document and a picture of the model still uses.
 * One that was put in and then removed again is not written.
 */
function newPictures(pkg: Pkg, model: Model, given: Map<string, Uint8Array> | undefined): Array<{ id: string; href: string; type: string; bytes: Uint8Array }> {
  const doc = model.items[model.doc!];
  if (doc?.type !== 'doc') return [];
  const used = new Set(Object.values(model.items).filter((x) => x.type === 'pic').map((x) => (x as { bin: string }).bin));
  const out: Array<{ id: string; href: string; type: string; bytes: Uint8Array }> = [];
  for (const [id, b] of Object.entries(doc.bins)) {
    if (!b.file || !used.has(id)) continue;
    if (pkg.manifest.has(id) || pkg.entries.has(b.href)) throw new HwpxError(`The new picture ${id} has the id or path (${b.href}) of a picture the file already holds.`, 'bad_model');
    const bytes = given?.get(b.file);
    if (!bytes) throw new HwpxError(`The picture ${id} comes from the work file ${b.file}, which was not read. Save again, and if it stays, add the picture to the work again.`, 'missing_picture');
    const ext = /\.(png|jpg)$/.exec(b.href)?.[1];
    if (!ext || !PICTURE_MAGIC[ext].every((x, i) => bytes[i] === x)) throw new HwpxError(`The work file ${b.file} is not the ${ext === 'png' ? 'PNG' : 'JPEG'} picture ${b.href} says.`, 'bad_picture');
    out.push({ id, href: b.href, type: b.type, bytes });
  }
  return out;
}

export interface WriteReport {
  /** Parts written again. The others are copied byte for byte. */
  changed: string[];
  /** Paragraphs written again from their pieces, new ones included. */
  paragraphs: number;
  /** New character formats added to header.xml. */
  charPrs: number;
}

type Patch = { start: number; end: number; text: string };

const SCHEMA_ORDER = ['fontRef', 'ratio', 'spacing', 'relSz', 'offset', 'italic', 'bold', 'underline', 'strikeout', 'outline', 'shadow', 'emboss', 'engrave', 'supscript', 'subscript'];
const INLINE_TAGS: Record<string, string> = { '\t': 'tab', '\n': 'lineBreak', '\u00a0': 'nbSpace', '\u3000': 'fwSpace', '\u00ad': 'hyphen' };

/** The text of an hp:t written as XML: tabs, line breaks and special spaces become their elements. */
export function textXml(text: string, prefix: string): string {
  let out = '';
  let plain = '';
  for (const ch of text) {
    const tag = INLINE_TAGS[ch];
    if (!tag) { plain += ch; continue; }
    out += escapeText(plain) + `<${prefix}:${tag}/>`;
    plain = '';
  }
  return out + escapeText(plain);
}

/** A key for a format change, the same for the same changes. */
export const fmtKey = (f: Fmt | undefined) => (f ? FMT_KEYS.filter((k) => f[k] !== undefined).map((k) => `${k}=${f[k]}`).join(',') : '');

/**
 * Where the writer finds the element an item comes from (its src) and the text that element is cut from: the part of
 * the file, or the source (x) of the paragraph src.at names. The screen has the file (pkgSource); the logic has only
 * the sources the records keep (src/hwpx/fragment.ts).
 */
export interface SourceText {
  text(src: Src): string;
  node(src: Src): XElem | undefined;
}

/** The sources of items made from XML that an operation gave: the x of the paragraph at, read once. */
export function atSources(items: Record<string, Item>): (at: string) => { text: string; atPath: Map<string, XElem> } {
  const cache = new Map<string, { text: string; atPath: Map<string, XElem> }>();
  return (at) => {
    let c = cache.get(at);
    if (!c) {
      const p = items[at];
      if (p?.type !== 'para' || typeof p.x !== 'string') throw new HwpxError(`The work has no source for ${at}.`, 'bad_model');
      c = { text: p.x, atPath: indexTree(parseXml(p.x).root).atPath };
      cache.set(at, c);
    }
    return c;
  };
}

/** The sources on the screen: the parts of the original file, and the x of paragraphs made from XML. */
export function pkgSource(pkg: Pkg, items: Record<string, Item>): SourceText {
  const at = atSources(items);
  return {
    text: (src) => (src.at ? at(src.at).text : pkg.text(src.part)),
    node: (src) => (src.at ? at(src.at).atPath.get(src.path) : pkg.paths(src.part).atPath.get(src.path)),
  };
}

export interface ParaWriterOptions {
  /** Whether a paragraph written again loses its line layout (DROP_LINESEGS). */
  drop: boolean;
  /** The charPrIDRef of text in format cp with the changes f. */
  charOf: (cp: string, f: Fmt | undefined) => string;
  /** The id of a paragraph an operation added (one without src). */
  newParaId: () => string;
}

/**
 * Writes paragraphs from their records: a paragraph that did not change is cut from its source, with its own changed
 * objects put in; one that changed is written from its pieces. holderPatches gives the patches of a list of
 * paragraphs (section, cell, note) to its source text.
 */
export function paraWriter(source: SourceText, items: Record<string, Item>, o: ParaWriterOptions) {
  const { drop, charOf, newParaId } = o;
  const get = <T extends Item['type']>(id: string, type: T): Extract<Item, { type: T }> => {
    const it = items[id];
    if (!it || it.type !== type) throw new HwpxError(`The work has no ${type} ${id}.`, 'bad_model');
    return it as Extract<Item, { type: T }>;
  };
  const nodeAt = (src: Src): XElem => {
    const el = source.node(src);
    if (!el) throw new HwpxError(src.at ? `The source of ${src.at} has nothing at ${src.path || 'its root'}.` : `The original file has nothing at ${src.part} ${src.path}. Was another file picked?`, 'bad_model');
    return el;
  };
  const sameSource = (a: Src, b: Src) => a.part === b.part && (a.at ?? '') === (b.at ?? '');
  let paragraphs = 0;

  const ownSame = (rec: ParaItem, node: XElem): boolean => {
    if ((node.attrs.paraPrIDRef ?? '0') !== rec.paraPr || (node.attrs.styleIDRef ?? '0') !== rec.style) return false;
    const orig = paraPieces(node);
    if (orig.length !== rec.runs.length) return false;
    return orig.every((o, i) => {
      const p = rec.runs[i];
      return o.r === p.r && o.at === p.at && o.cp === p.cp && o.t === p.t && o.o === p.o && !fmtKey(p.f);
    });
  };

  /** The new value of pageBreak when the record changed it, or null. A record without pageBreak leaves it as it is. */
  const breakOf = (rec: ParaItem, node: XElem): string | null => (rec.pageBreak === undefined || (node.attrs.pageBreak === '1') === rec.pageBreak ? null : rec.pageBreak ? '1' : '0');
  /** Only the start tag of a paragraph whose page break changed, so its line layout and everything else stay. */
  const breakPatch = (rec: ParaItem, node: XElem, text: string): Patch[] => {
    const b = breakOf(rec, node);
    return b === null ? [] : [{ start: node.start, end: node.openEnd, text: withAttr(startTag(text, node), 'pageBreak', b) }];
  };

  const holderNode = (h: Holder): XElem => {
    const el = nodeAt(h.src);
    if (h.type !== 'cell') return el;
    const sub = kid(el, 'subList');
    if (!sub) throw new HwpxError(`A table cell at ${h.src.path} has no text list.`, 'bad_model');
    return sub;
  };

  const recordPatches = (id: string): Patch[] => {
    const it = items[id];
    if (!it) throw new HwpxError(`The work has no record ${id}.`, 'bad_model');
    if (it.type === 'table') return [...it.cells.flatMap((c) => holderPatches(get(c, 'cell'))), ...it.boxes.flatMap((b) => holderPatches(get(b, 'box')))];
    if (it.type === 'pic') return it.boxes.flatMap((b) => holderPatches(get(b, 'box')));
    if (it.type === 'box') return holderPatches(it);
    throw new HwpxError(`Record ${id} is a ${it.type}, not an object of a paragraph.`, 'bad_model');
  };

  const objectText = (text: string, el: XElem, ids: string[] | undefined): string => splice(text, el.start, el.end, (ids ?? []).flatMap(recordPatches));

  const runsXml = (rec: ParaItem, text: string, node: XElem | null, prefix: string): string => {
    const origRuns = node ? kidsNamed(node, 'run') : [];
    const pieces = rec.runs.length ? rec.runs : [{ r: origRuns.length ? 0 : -1, at: -1, cp: origRuns[0]?.attrs.charPrIDRef ?? '0', t: '' } as Piece];
    const count = new Map<string, number>();
    for (const p of pieces) count.set(`${p.r}:${p.at}`, (count.get(`${p.r}:${p.at}`) ?? 0) + 1);
    let out = '';
    let k = 0;
    while (k < pieces.length) {
      const first = pieces[k];
      const key = `${first.r}|${first.cp}|${fmtKey(first.f)}`;
      let end = k + 1;
      while (end < pieces.length && `${pieces[end].r}|${pieces[end].cp}|${fmtKey(pieces[end].f)}` === key) end += 1;
      const run = first.r >= 0 ? origRuns[first.r] : undefined;
      const cp = charOf(first.cp, first.f);
      let tag = run ? startTag(text, run) : `<${prefix}:run charPrIDRef="${cp}">`;
      if (run) {
        if (run.selfClosing) tag = tag.replace(/\s*\/>$/, '>');
        tag = withAttr(tag, 'charPrIDRef', cp);
      }
      const runPrefix = run?.prefix || prefix;
      let inner = '';
      for (const p of pieces.slice(k, end)) {
        const el = run ? kids(run)[p.at] : undefined;
        if (p.o !== undefined) {
          if (!el || el.local === 't') throw new HwpxError(`Paragraph ${rec.src?.path ?? 'new'} lost its ${p.o}.`, 'bad_model');
          inner += objectText(text, el, p.ids);
        } else if (el && el.local === 't' && count.get(`${p.r}:${p.at}`) === 1 && tText(el) === p.t) {
          inner += text.slice(el.start, el.end);
        } else {
          const tp = el?.local === 't' ? el.prefix : runPrefix;
          inner += p.t ? `<${tp}:t>${textXml(p.t, tp)}</${tp}:t>` : `<${tp}:t/>`;
        }
      }
      out += `${tag}${inner}</${run ? run.name : `${prefix}:run`}>`;
      k = end;
    }
    return out;
  };

  /** A paragraph written out in full. prefix is for a paragraph an operation added. */
  const paraXml = (rec: ParaItem, prefix: string): string => {
    const node = rec.src ? nodeAt(rec.src) : null;
    const text = rec.src ? source.text(rec.src) : '';
    if (node && ownSame(rec, node)) return splice(text, node.start, node.end, [...breakPatch(rec, node, text), ...rec.runs.flatMap((p) => (p.ids ?? []).flatMap(recordPatches))]);
    paragraphs += 1;
    let tag: string;
    if (node) {
      tag = startTag(text, node);
      if (node.selfClosing) tag = tag.replace(/\s*\/>$/, '>');
      if ((node.attrs.paraPrIDRef ?? '0') !== rec.paraPr) tag = withAttr(tag, 'paraPrIDRef', rec.paraPr);
      if ((node.attrs.styleIDRef ?? '0') !== rec.style) tag = withAttr(tag, 'styleIDRef', rec.style);
      const b = breakOf(rec, node);
      if (b !== null) tag = withAttr(tag, 'pageBreak', b);
    } else tag = `<${prefix}:p id="${newParaId()}" paraPrIDRef="${rec.paraPr}" styleIDRef="${rec.style}" pageBreak="${rec.pageBreak ? 1 : 0}" columnBreak="0" merged="0">`;
    const runs = runsXml(rec, text, node, node?.prefix || prefix);
    let body = '';
    let placed = false;
    for (const c of node?.nodes ?? []) {
      if (c.kind === 'text') continue;
      if (c.local === 'run') { if (!placed) { body += runs; placed = true; } continue; }
      if (c.local === 'linesegarray' && drop) continue;
      body += text.slice(c.start, c.end);
    }
    if (!placed) body = runs + body;
    return `${tag}${body}</${node ? node.name : `${prefix}:p`}>`;
  };

  function holderPatches(h: Holder): Patch[] {
    const node = holderNode(h);
    const orig = kidsNamed(node, 'p');
    const recs = h.paras.map((id) => get(id, 'para'));
    const same = recs.length === orig.length && recs.every((r, i) => r.src !== null && sameSource(r.src, h.src) && source.node(r.src) === orig[i]);
    if (same) {
      const text = source.text(h.src);
      return recs.flatMap((r, i) => {
        const p = orig[i];
        if (ownSame(r, p)) return [...breakPatch(r, p, text), ...r.runs.flatMap((x) => (x.ids ?? []).flatMap(recordPatches))];
        return [{ start: p.start, end: p.end, text: paraXml(r, p.prefix) }];
      });
    }
    const prefix = orig[0]?.prefix || node.prefix || 'hp';
    const xml = recs.map((r) => paraXml(r, prefix)).join('');
    if (orig.length) return [{ start: orig[0].start, end: orig[orig.length - 1].end, text: xml }];
    if (node.selfClosing) throw new HwpxError(`The text list at ${h.src.path} is empty and cannot take paragraphs.`, 'bad_model');
    return [{ start: node.openEnd, end: node.closeStart, text: xml }];
  }

  return { paraXml, holderPatches, written: () => paragraphs };
}

/** Where src.set can add definitions in header.xml: the list of each kind. */
const LISTS: Record<AddedKind, string> = { charPr: 'charProperties', paraPr: 'paraProperties', borderFill: 'borderFills' };

export function writeHwpx(pkg: Pkg, model: Model, options: WriteOptions = {}): { bytes: Uint8Array; report: WriteReport } {
  const encoder = new TextEncoder();
  const items = model.items;
  const doc = model.doc ? items[model.doc] : undefined;
  if (!doc || doc.type !== 'doc') throw new HwpxError('There is no document to write.', 'no_document');
  const sec = (id: string) => {
    const it = items[id];
    if (it?.type !== 'sec') throw new HwpxError(`The work has no sec ${id}.`, 'bad_model');
    return it;
  };
  const added = doc.added ?? {};

  // New character formats, numbered after the largest charPr id (and those src.set added), in document order.
  const headRoot = pkg.xml(pkg.header).root;
  const headText = pkg.text(pkg.header);
  const charList = descendants(headRoot, 'charProperties')[0];
  const baseChars = charList ? kidsNamed(charList, 'charPr') : [];
  let nextChar = Math.max(-1, ...[...baseChars.map((c) => c.attrs.id), ...Object.keys(added.charPr ?? {})].map(Number).filter(Number.isFinite)) + 1;
  const newChars = new Map<string, { id: string; cp: string; f: Fmt }>();
  const charOf = (cp: string, f: Fmt | undefined): string => {
    if (!f || !fmtKey(f)) return cp;
    const key = `${cp}|${fmtKey(f)}`;
    if (!newChars.has(key)) { newChars.set(key, { id: String(nextChar), cp, f }); nextChar += 1; }
    return newChars.get(key)!.id;
  };

  // Paragraph ids for new paragraphs: numbers no paragraph of the file uses.
  const usedIds = new Set<string>();
  for (const part of pkg.sections) for (const p of descendants(pkg.xml(part).root, 'p')) usedIds.add(p.attrs.id ?? '');
  let nextPara = 1000000;
  const newParaId = () => { while (usedIds.has(String(nextPara))) nextPara += 1; usedIds.add(String(nextPara)); return String(nextPara); };

  const w = paraWriter(pkgSource(pkg, items), items, { drop: options.dropLineSegs ?? DROP_LINESEGS, charOf, newParaId });
  const changed = new Map<string, Uint8Array>();
  const changedParts: string[] = [];
  let anyText = false;
  for (const sid of doc.sections) {
    const s = sec(sid);
    const text = pkg.text(s.src.part);
    const out = splice(text, 0, text.length, w.holderPatches(s));
    if (out === text) continue;
    anyText = true;
    changed.set(s.src.part, encoder.encode(out));
    changedParts.push(s.src.part);
  }

  // Definitions src.set added, then the character formats of format changes, at the end of their lists.
  const adds = new Map<AddedKind, string[]>();
  for (const kind of ADDED_KINDS) {
    const list = Object.entries(added[kind] ?? {}).sort((a, b) => Number(a[0]) - Number(b[0])).map(([, xml]) => xml);
    if (list.length) adds.set(kind, list);
  }
  if (newChars.size) {
    const baseOf = (cp: string): [string, XElem] => {
      const el = baseChars.find((c) => c.attrs.id === cp);
      if (el) return [headText, el];
      const own = added.charPr?.[cp];
      return own ? [own, parseXml(own).root] : [headText, baseChars[0]];
    };
    adds.set('charPr', [...(adds.get('charPr') ?? []), ...[...newChars.values()].map(({ id, cp, f }) => charPrXml(...baseOf(cp), id, f))]);
  }
  if (adds.size) {
    const patches: Patch[] = [];
    for (const [kind, xmls] of adds) {
      const list = descendants(headRoot, LISTS[kind])[0];
      if (!list) throw new HwpxError(`header.xml has no list of ${kind} (${LISTS[kind]}) to add to.`, 'bad_header');
      const tag = withAttr(startTag(headText, list), 'itemCnt', String(kidsNamed(list, kind).length + xmls.length));
      if (list.selfClosing) patches.push({ start: list.start, end: list.end, text: `${tag.replace(/\s*\/>$/, '>')}${xmls.join('')}</${list.name}>` });
      else patches.push({ start: list.start, end: list.openEnd, text: tag }, { start: list.closeStart, end: list.closeStart, text: xmls.join('') });
    }
    changed.set(pkg.header, encoder.encode(splice(headText, 0, headText.length, patches)));
    changedParts.push(pkg.header);
  }

  // New pictures: an item of the package list for each, as Hangul writes them (isEmbeded="1"), and its bytes in BinData
  const pictures = newPictures(pkg, model, options.pictures);
  if (pictures.length) {
    const hpfText = pkg.text(pkg.hpf);
    const list = descendants(pkg.xml(pkg.hpf).root, 'manifest')[0];
    if (!list || list.selfClosing) throw new HwpxError(`${pkg.hpf} has no package list (manifest) to add the new pictures to.`, 'bad_package');
    const prefix = list.prefix ? `${list.prefix}:` : '';
    const items = pictures.map((p) => `<${prefix}item id="${p.id}" href="${p.href}" media-type="${p.type}" isEmbeded="1"/>`).join('');
    changed.set(pkg.hpf, encoder.encode(splice(hpfText, 0, hpfText.length, [{ start: list.closeStart, end: list.closeStart, text: items }])));
    changedParts.push(pkg.hpf, ...pictures.map((p) => p.href));
  }

  const preview = 'Preview/PrvText.txt';
  if (anyText && (options.refreshPreview ?? REFRESH_PREVIEW_TEXT) && pkg.entries.has(preview)) {
    changed.set(preview, encoder.encode(previewText(model)));
    changedParts.push(preview);
  }
  // a mimetype that is not first, compressed or has an extra field is written again, first and stored
  const mime = pkg.entries.get('mimetype');
  const first = [...pkg.zip.entries].sort((a, b) => a.localStart - b.localStart)[0];
  if (mime && (mime !== first || mime.method !== 0 || mime.dataStart !== mime.localStart + 38)) { changed.set('mimetype', encoder.encode(MIMETYPE)); changedParts.push('mimetype'); }
  return { bytes: writeZip(pkg.zip, changed, pictures.map((p) => [p.href, p.bytes])), report: { changed: changedParts, paragraphs: w.written(), charPrs: newChars.size } };
}

/** A copy of a charPr with a new id and the changes of f. */
export function charPrXml(text: string, base: XElem, id: string, f: Fmt): string {
  let tag = withAttr(startTag(text, base), 'id', id);
  if (base.selfClosing) tag = tag.replace(/\s*\/>$/, '>');
  if (f.size !== undefined) tag = withAttr(tag, 'height', String(Math.round(f.size * 100)));
  if (f.color !== undefined) tag = withAttr(tag, 'textColor', f.color);
  const prefix = base.prefix ? `${base.prefix}:` : '';
  const children = kids(base).map((c) => ({ local: c.local, xml: text.slice(c.start, c.end) }));
  const put = (local: string, xml: string) => {
    const at = SCHEMA_ORDER.indexOf(local);
    const before = children.findIndex((c) => SCHEMA_ORDER.indexOf(c.local) > at);
    children.splice(before < 0 ? children.length : before, 0, { local, xml });
  };
  for (const key of ['italic', 'bold'] as const) {
    if (f[key] === undefined) continue;
    const has = children.findIndex((c) => c.local === key);
    if (f[key] && has < 0) put(key, `<${prefix}${key}/>`);
    if (!f[key] && has >= 0) children.splice(has, 1);
  }
  if (f.underline !== undefined) {
    const u = children.find((c) => c.local === 'underline');
    const type = f.underline ? 'BOTTOM' : 'NONE';
    if (u) u.xml = u.xml.replace(/^<[^>]*?\/?>/, (t) => withAttr(t, 'type', type));
    else if (f.underline) put('underline', `<${prefix}underline type="BOTTOM" shape="SOLID" color="${f.color ?? '#000000'}"/>`);
  }
  return `${tag}${children.map((c) => c.xml).join('')}</${base.name}>`;
}

/** The text a file browser shows: the body, a table as its cells in angle brackets, at most 1024 characters. */
export function previewText(model: Model): string {
  const items = model.items;
  const lines: string[] = [];
  const paraLine = (id: string): string => {
    const p = items[id];
    if (!p || p.type !== 'para') return '';
    let s = piecesText(p.runs).replace(/[\t\n]/g, ' ');
    for (const x of p.runs) for (const t of x.ids ?? []) {
      const tb = items[t];
      if (tb?.type === 'table') s += tb.cells.map((c) => { const cell = items[c]; return isHolder(cell) ? `<${cell.paras.map(paraLine).join(' ')}>` : ''; }).join('');
    }
    return s;
  };
  const doc = model.doc ? items[model.doc] : undefined;
  for (const sid of doc?.type === 'doc' ? doc.sections : []) {
    const sec = items[sid];
    if (sec?.type === 'sec') for (const p of sec.paras) lines.push(paraLine(p));
  }
  return [...lines.join('\r\n')].slice(0, 1024).join('');
}
