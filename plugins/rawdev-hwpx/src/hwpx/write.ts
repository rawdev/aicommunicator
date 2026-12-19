// Writing an HWPX file from the original package and the model. Only what changed is written again:
// - a ZIP entry nobody changed is copied byte for byte (zip.ts);
// - in a changed part, every element that did not change is cut from the original text, not written again;
// - a changed paragraph is written from its pieces, and its tables, pictures and other objects are still cut
//   from the original (with their own changed paragraphs put in);
// - a paragraph whose page break is the only change gets only its pageBreak attribute changed, and keeps its line layout;
// - a changed character format becomes a new charPr in header.xml, copied from the one it starts from.
import { FMT_KEYS, type Fmt, type Holder, isHolder, type Item, type Model, type ParaItem, type Piece, piecesText } from './model.ts';
import { HwpxError, MIMETYPE, paraPieces, type Pkg, tText } from './read.ts';
import { descendants, escapeText, kid, kids, kidsNamed, splice, startTag, withAttr, type XElem } from './xml.ts';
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

const encoder = new TextEncoder();

export function writeHwpx(pkg: Pkg, model: Model, options: WriteOptions = {}): { bytes: Uint8Array; report: WriteReport } {
  const drop = options.dropLineSegs ?? DROP_LINESEGS;
  const items = model.items;
  const doc = model.doc ? items[model.doc] : undefined;
  if (!doc || doc.type !== 'doc') throw new HwpxError('There is no document to write.', 'no_document');
  const get = <T extends Item['type']>(id: string, type: T): Extract<Item, { type: T }> => {
    const it = items[id];
    if (!it || it.type !== type) throw new HwpxError(`The work has no ${type} ${id}.`, 'bad_model');
    return it as Extract<Item, { type: T }>;
  };
  const nodeAt = (part: string, path: string): XElem => {
    const el = pkg.paths(part).atPath.get(path);
    if (!el) throw new HwpxError(`The original file has nothing at ${part} ${path}. Was another file picked?`, 'bad_model');
    return el;
  };
  let paragraphs = 0;

  // New character formats, numbered after the largest charPr id, in document order.
  const headRoot = pkg.xml(pkg.header).root;
  const charList = descendants(headRoot, 'charProperties')[0];
  const baseChars = charList ? kidsNamed(charList, 'charPr') : [];
  let nextChar = Math.max(-1, ...baseChars.map((c) => Number(c.attrs.id)).filter(Number.isFinite)) + 1;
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
  const breakPatch = (rec: ParaItem, node: XElem, part: string): Patch[] => {
    const b = breakOf(rec, node);
    return b === null ? [] : [{ start: node.start, end: node.openEnd, text: withAttr(startTag(pkg.text(part), node), 'pageBreak', b) }];
  };

  const holderNode = (h: Holder): XElem => {
    const el = nodeAt(h.src.part, h.src.path);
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

  const objectText = (part: string, el: XElem, ids: string[] | undefined): string => splice(pkg.text(part), el.start, el.end, (ids ?? []).flatMap(recordPatches));

  const runsXml = (rec: ParaItem, part: string, node: XElem | null, prefix: string): string => {
    const text = node ? pkg.text(part) : '';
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
          inner += objectText(part, el, p.ids);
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

  /** A paragraph written out in full. */
  const paraXml = (rec: ParaItem, part: string, prefix: string): string => {
    const node = rec.src ? nodeAt(rec.src.part, rec.src.path) : null;
    const text = pkg.text(part);
    if (node && ownSame(rec, node)) return splice(text, node.start, node.end, [...breakPatch(rec, node, part), ...rec.runs.flatMap((p) => (p.ids ?? []).flatMap(recordPatches))]);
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
    const runs = runsXml(rec, part, node, node?.prefix || prefix);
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
    const part = h.src.part;
    const node = holderNode(h);
    const orig = kidsNamed(node, 'p');
    const recs = h.paras.map((id) => get(id, 'para'));
    const same = recs.length === orig.length && recs.every((r, i) => r.src?.part === part && pkg.paths(part).atPath.get(r.src.path) === orig[i]);
    if (same) {
      return recs.flatMap((r, i) => {
        const p = orig[i];
        if (ownSame(r, p)) return [...breakPatch(r, p, part), ...r.runs.flatMap((x) => (x.ids ?? []).flatMap(recordPatches))];
        return [{ start: p.start, end: p.end, text: paraXml(r, part, p.prefix) }];
      });
    }
    const prefix = orig[0]?.prefix || node.prefix || 'hp';
    const xml = recs.map((r) => paraXml(r, part, prefix)).join('');
    if (orig.length) return [{ start: orig[0].start, end: orig[orig.length - 1].end, text: xml }];
    if (node.selfClosing) throw new HwpxError(`The text list at ${h.src.path} is empty and cannot take paragraphs.`, 'bad_model');
    return [{ start: node.openEnd, end: node.closeStart, text: xml }];
  }

  const changed = new Map<string, Uint8Array>();
  const changedParts: string[] = [];
  let anyText = false;
  for (const sid of doc.sections) {
    const sec = get(sid, 'sec');
    const text = pkg.text(sec.src.part);
    const out = splice(text, 0, text.length, holderPatches(sec));
    if (out === text) continue;
    anyText = true;
    changed.set(sec.src.part, encoder.encode(out));
    changedParts.push(sec.src.part);
  }

  if (newChars.size) {
    if (!charList) throw new HwpxError('header.xml has no character formats (charProperties) to add to.', 'bad_header');
    const text = pkg.text(pkg.header);
    const xml = [...newChars.values()].map(({ id, cp, f }) => charPrXml(text, baseChars.find((c) => c.attrs.id === cp) ?? baseChars[0], id, f)).join('');
    const listTag = withAttr(startTag(text, charList), 'itemCnt', String(baseChars.length + newChars.size));
    const out = splice(text, 0, text.length, [{ start: charList.start, end: charList.openEnd, text: listTag }, { start: charList.closeStart, end: charList.closeStart, text: xml }]);
    changed.set(pkg.header, encoder.encode(out));
    changedParts.push(pkg.header);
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
  return { bytes: writeZip(pkg.zip, changed), report: { changed: changedParts, paragraphs, charPrs: newChars.size } };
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
