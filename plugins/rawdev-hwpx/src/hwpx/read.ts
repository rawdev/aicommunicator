// Reading an HWPX package: the ZIP, the package list (content.hpf), the formats (header.xml) and the body
// (section*.xml), into the model the logic keeps. Pure code without browser APIs: the screen and the Node tests run it.
import type { BinInfo, BorderFill, BoxItem, CellItem, CharFmt, DocItem, Item, Model, ParaFmt, ParaItem, PicItem, Piece, StyleInfo, TableItem } from './model.ts';
import { descendants, indexTree, kid, kids, kidsNamed, parseXml, type XDoc, type XElem, XmlError } from './xml.ts';
import { entryData, readZip, type Zip, type ZipEntry, ZipError } from './zip.ts';

export class HwpxError extends Error {
  constructor(message: string, readonly reason: string) {
    super(message);
  }
}

export const MIMETYPE = 'application/hwp+zip';

/** What the bytes look like: an HWPX (ZIP), an HWP 5.0 or 3.0 file, another ZIP, or something else. */
export function sniff(bytes: Uint8Array): 'zip' | 'hwp' | 'other' {
  const ole = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  if (ole.every((b, i) => bytes[i] === b)) return 'hwp';
  if (new TextDecoder('latin1').decode(bytes.subarray(0, 23)) === 'HWP Document File V3.00') return 'hwp';
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return 'zip';
  return 'other';
}

export interface Pkg {
  zip: Zip;
  entries: Map<string, ZipEntry>;
  /** The package list, usually Contents/content.hpf. */
  hpf: string;
  /** The formats, usually Contents/header.xml. */
  header: string;
  /** The body parts in reading order, usually Contents/section0.xml and up. */
  sections: string[];
  /** Package list items: id to href and media type. */
  manifest: Map<string, { href: string; type: string }>;
  bytes(part: string): Uint8Array;
  text(part: string): string;
  xml(part: string): XDoc;
  /** Paths of the elements of a part, and the element at each path. */
  paths(part: string): { pathOf: Map<XElem, string>; atPath: Map<string, XElem> };
}

/** Opens the package and finds its parts. Throws HwpxError with a reason a person can act on. */
export function openPackage(bytes: Uint8Array): Pkg {
  const kind = sniff(bytes);
  if (kind === 'hwp') throw new HwpxError('This is an HWP file (the older binary format), not HWPX. Open it in Hangul and save it as HWPX, then pick that file.', 'hwp');
  if (kind !== 'zip') throw new HwpxError('This is not an HWPX file. An HWPX file is a ZIP package saved by Hangul.', 'not_hwpx');
  let zip: Zip;
  try { zip = readZip(bytes); } catch (e) { throw new HwpxError(`The ZIP package cannot be read: ${(e as Error).message}`, 'bad_zip'); }
  const entries = new Map(zip.entries.map((e) => [e.name, e]));
  const datas = new Map<string, Uint8Array>();
  const texts = new Map<string, string>();
  const xmls = new Map<string, XDoc>();
  const pkgBytes = (part: string) => {
    const e = entries.get(part);
    if (!e) throw new HwpxError(`The package has no ${part}`, 'missing_part');
    if (!datas.has(part)) {
      try { datas.set(part, entryData(zip, e)); } catch (err) { throw new HwpxError(`${part} cannot be read: ${(err as Error).message}`, err instanceof ZipError ? 'bad_zip' : 'bad_part'); }
    }
    return datas.get(part)!;
  };
  const text = (part: string) => {
    if (!texts.has(part)) {
      try { texts.set(part, new TextDecoder('utf-8', { fatal: true }).decode(pkgBytes(part))); } catch (err) {
        if (err instanceof HwpxError) throw err;
        throw new HwpxError(`${part} is not UTF-8 text`, 'bad_part');
      }
    }
    return texts.get(part)!;
  };
  const xml = (part: string) => {
    if (!xmls.has(part)) {
      try { xmls.set(part, parseXml(text(part))); } catch (err) {
        if (err instanceof XmlError) throw new HwpxError(`${part} is not well-formed XML: ${err.message}`, 'bad_xml');
        throw err;
      }
    }
    return xmls.get(part)!;
  };
  const indexes = new Map<string, ReturnType<typeof indexTree>>();
  const paths = (part: string) => {
    if (!indexes.has(part)) indexes.set(part, indexTree(xml(part).root));
    return indexes.get(part)!;
  };
  if (entries.has('mimetype')) {
    const m = text('mimetype').trim();
    if (m !== MIMETYPE) throw new HwpxError(`This ZIP package is not an HWPX file (its mimetype is ${JSON.stringify(m.slice(0, 60))}).`, 'not_hwpx');
  }
  if (entries.has('META-INF/manifest.xml') && /encryption-data/.test(text('META-INF/manifest.xml'))) {
    throw new HwpxError('This HWPX file is encrypted, so it cannot be read. It is a distribution document (read only), or it has a password. A distribution document cannot be changed without the password of the person who made it, so ask them for an editable copy. If you know the password, open the file in Hangul, remove the password, save it and pick it again.', 'encrypted');
  }
  let hpf = 'Contents/content.hpf';
  if (entries.has('META-INF/container.xml')) {
    const root = descendants(xml('META-INF/container.xml').root, 'rootfile').find((r) => r.attrs['media-type'] === 'application/hwpml-package+xml');
    if (root?.attrs['full-path'] && entries.has(root.attrs['full-path'])) hpf = root.attrs['full-path'];
  }
  if (!entries.has(hpf)) throw new HwpxError('This ZIP package has no HWPX package list (Contents/content.hpf).', 'not_hwpx');
  const dir = hpf.includes('/') ? hpf.slice(0, hpf.lastIndexOf('/') + 1) : '';
  const resolve = (href: string) => (entries.has(href) ? href : entries.has(dir + href) ? dir + href : href);
  const manifest = new Map<string, { href: string; type: string }>();
  const hpfRoot = xml(hpf).root;
  for (const it of descendants(hpfRoot, 'item')) if (it.attrs.id) manifest.set(it.attrs.id, { href: resolve(it.attrs.href ?? ''), type: it.attrs['media-type'] ?? '' });
  const spine = descendants(hpfRoot, 'itemref').map((r) => manifest.get(r.attrs.idref ?? '')?.href ?? '').filter(Boolean);
  const isSection = (href: string) => /(^|\/)section\d+\.xml$/i.test(href);
  let sections = spine.filter(isSection);
  if (!sections.length) sections = [...entries.keys()].filter((k) => /^Contents\/section\d+\.xml$/i.test(k)).sort((a, b) => Number(/(\d+)\.xml$/i.exec(a)![1]) - Number(/(\d+)\.xml$/i.exec(b)![1]));
  if (!sections.length) throw new HwpxError('This HWPX file has no body (no Contents/section0.xml).', 'no_body');
  for (const s of sections) if (!entries.has(s)) throw new HwpxError(`The package list names ${s}, but it is not in the file.`, 'missing_part');
  const header = manifest.get('header')?.href ?? [...manifest.values()].find((m) => /(^|\/)header\.xml$/i.test(m.href))?.href ?? 'Contents/header.xml';
  if (!entries.has(header)) throw new HwpxError('This HWPX file has no formats (Contents/header.xml).', 'missing_part');
  return { zip, entries, hpf, header, sections, manifest, bytes: pkgBytes, text, xml, paths };
}

// --- text of a paragraph ---

/** What the inline elements of hp:t stand for in the text. Others (highlight marks, change marks) have no text. */
export const INLINE_CHARS: Record<string, string> = { tab: '\t', lineBreak: '\n', nbSpace: '\u00a0', fwSpace: '\u3000', hyphen: '\u00ad' };

export function tText(t: XElem): string {
  let s = '';
  for (const n of t.nodes) s += n.kind === 'text' ? n.text : INLINE_CHARS[n.local] ?? '';
  return s;
}

/** The kind of an element in a run, for an object piece. */
export function objectKind(el: XElem): string {
  if (el.local === 'tbl') return 'table';
  if (el.local === 'pic') return 'picture';
  if (el.local === 'ctrl') return kids(el)[0]?.local ?? 'ctrl';
  return el.local;
}

export type PieceAt = Piece & { node: XElem };

/** The pieces of a paragraph (hp:p), with the element each comes from. */
export function paraPieces(p: XElem): PieceAt[] {
  const out: PieceAt[] = [];
  kidsNamed(p, 'run').forEach((run, r) => {
    const cp = run.attrs.charPrIDRef ?? '0';
    kids(run).forEach((c, at) => {
      if (c.local === 't') out.push({ r, at, cp, t: tText(c), node: c });
      else out.push({ r, at, cp, o: objectKind(c), node: c });
    });
  });
  return out;
}

/** The text lists (hp:subList) inside an object that are not inside a paragraph of it. */
export function subLists(el: XElem, out: XElem[] = []): XElem[] {
  for (const c of kids(el)) {
    if (c.local === 'subList') out.push(c);
    else if (c.local !== 'p') subLists(c, out);
  }
  return out;
}

// --- formats ---

const num = (v: string | undefined, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

export function readHeader(root: XElem): { charPrs: Record<string, CharFmt>; paraPrs: Record<string, ParaFmt>; styles: Record<string, StyleInfo> } {
  const fonts: Record<string, string> = {};
  const hangul = descendants(root, 'fontface').find((f) => f.attrs.lang === 'HANGUL');
  for (const f of hangul ? kidsNamed(hangul, 'font') : []) fonts[f.attrs.id ?? ''] = f.attrs.face ?? '';
  const charPrs: Record<string, CharFmt> = {};
  for (const c of descendants(root, 'charPr')) {
    const under = kid(c, 'underline');
    const strike = kid(c, 'strikeout');
    charPrs[c.attrs.id ?? ''] = {
      size: num(c.attrs.height, 1000) / 100,
      bold: Boolean(kid(c, 'bold')),
      italic: Boolean(kid(c, 'italic')),
      underline: Boolean(under && under.attrs.type && under.attrs.type !== 'NONE'),
      strike: Boolean(strike && strike.attrs.shape && strike.attrs.shape !== 'NONE'),
      color: /^#[0-9a-fA-F]{6}$/.test(c.attrs.textColor ?? '') ? c.attrs.textColor!.toUpperCase() : '#000000',
      font: fonts[kid(c, 'fontRef')?.attrs.hangul ?? ''] ?? '',
    };
  }
  const paraPrs: Record<string, ParaFmt> = {};
  for (const p of descendants(root, 'paraPr')) {
    const align = descendants(p, 'align')[0]?.attrs.horizontal ?? 'JUSTIFY';
    const h = descendants(p, 'heading')[0];
    paraPrs[p.attrs.id ?? ''] = { align, heading: h && h.attrs.type && h.attrs.type !== 'NONE' ? `${h.attrs.type.toLowerCase()} ${num(h.attrs.level) + 1}` : '' };
  }
  const styles: Record<string, StyleInfo> = {};
  for (const s of descendants(root, 'style')) styles[s.attrs.id ?? ''] = { name: s.attrs.name ?? '', eng: s.attrs.engName ?? '', kind: s.attrs.type ?? 'PARA', paraPr: s.attrs.paraPrIDRef ?? '', charPr: s.attrs.charPrIDRef ?? '' };
  return { charPrs, paraPrs, styles };
}

const hexColor = (v: string | undefined) => (/^#[0-9a-fA-F]{6}$/.test(v ?? '') ? v!.toUpperCase() : undefined);
const BORDER_TAGS = { l: 'leftBorder', r: 'rightBorder', t: 'topBorder', b: 'bottomBorder' } as const;

/** The middle of some colors, for a gradation the screen draws as one color. */
function mixColors(list: string[]): string | undefined {
  if (!list.length) return undefined;
  const part = (k: number) => Math.round(list.reduce((s, c) => s + parseInt(c.slice(1 + 2 * k, 3 + 2 * k), 16), 0) / list.length);
  return `#${[0, 1, 2].map((k) => part(k).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

/**
 * The border fills of header.xml, as the screen draws them. A plain fill (winBrush) gives its color, a gradation the
 * middle of its colors, and a picture fill nothing. Lines of the kind NONE are left out.
 */
export function readBorderFills(root: XElem): Record<string, BorderFill> {
  const out: Record<string, BorderFill> = {};
  for (const bf of descendants(root, 'borderFill')) {
    const look: BorderFill = {};
    const brush = descendants(bf, 'fillBrush')[0];
    const win = brush ? descendants(brush, 'winBrush')[0] : undefined;
    const grad = brush ? descendants(brush, 'gradation')[0] : undefined;
    const fill = hexColor(win?.attrs.faceColor) ?? (grad ? mixColors(kidsNamed(grad, 'color').map((c) => hexColor(c.attrs.value)).filter((c): c is string => Boolean(c))) : undefined);
    if (fill) look.fill = fill;
    for (const [side, tag] of Object.entries(BORDER_TAGS) as Array<[keyof typeof BORDER_TAGS, string]>) {
      const line = kid(bf, tag);
      const kind = line?.attrs.type ?? 'NONE';
      if (kind === 'NONE') continue;
      const width = Number.parseFloat(line?.attrs.width ?? '');
      look[side] = [kind.slice(0, 40), Number.isFinite(width) && width >= 0 ? Math.min(width, 20) : 0.12, hexColor(line?.attrs.color) ?? '#000000'];
    }
    out[bf.attrs.id ?? ''] = look;
  }
  return out;
}

/** Inner margins (left, right, top, bottom) in HWP units, or undefined. */
function margins(el: XElem | undefined): number[] | undefined {
  if (!el) return undefined;
  return ['left', 'right', 'top', 'bottom'].map((k) => Math.max(0, Math.round(num(el.attrs[k]))));
}

// --- the model ---

/** Things the plugin keeps as they are and does not count as content worth naming to the AI. */
const QUIET = new Set(['table', 'picture', 'secPr', 'colPr']);

export function readModel(pkg: Pkg, opts: { file: string; name: string }): Model {
  const items: Record<string, Item> = {};
  const pathOf = (part: string, el: XElem) => pkg.paths(part).pathOf.get(el)!;
  const count: Record<string, number> = {};
  const next = (k: string) => { const n = count[k] ?? 0; count[k] = n + 1; return `${k}${n}`; };
  const kept: Record<string, number> = {};
  const usedFills = new Set<string>();

  const readBox = (sub: XElem, part: string, inId: string, kind: string): string => {
    const bid = next('b');
    const box: BoxItem = { type: 'box', in: inId, kind, src: { part, path: pathOf(part, sub) }, paras: [] };
    items[bid] = box;
    for (const p of kidsNamed(sub, 'p')) box.paras.push(readPara(p, part, bid));
    return bid;
  };
  const boxKind = (sub: XElem, fallback: string) => {
    for (let x = sub.parent; x; x = x.parent) {
      if (x.local === 'caption') return 'caption';
      if (x.local === 'drawText') return 'textbox';
      if (['header', 'footer', 'footNote', 'endNote'].includes(x.local)) return x.local;
    }
    return fallback;
  };
  const readTable = (tbl: XElem, part: string, inId: string): string => {
    const tid = next('t');
    const trs = kidsNamed(tbl, 'tr');
    const table: TableItem = { type: 'table', in: inId, src: { part, path: pathOf(part, tbl) }, rows: num(tbl.attrs.rowCnt, trs.length), cols: num(tbl.attrs.colCnt, 0), cells: [], boxes: [] };
    items[tid] = table;
    // how it looks, for the screen
    const look = (it: TableItem | CellItem, bf: string | undefined, width: string | undefined, pad: number[] | undefined) => {
      if (bf) { it.bf = bf; usedFills.add(bf); }
      const w = Math.round(num(width));
      if (w > 0) it.w = w;
      if (pad) it.pad = pad;
    };
    look(table, tbl.attrs.borderFillIDRef, kid(tbl, 'sz')?.attrs.width, margins(kid(tbl, 'inMargin')));
    for (const c of kids(tbl)) {
      if (c.local === 'caption') for (const sub of subLists(c)) table.boxes.push(readBox(sub, part, tid, 'caption'));
      if (c.local !== 'tr') continue;
      for (const tc of kidsNamed(c, 'tc')) {
        const cid = next('c');
        const addr = kid(tc, 'cellAddr')?.attrs ?? {};
        const span = kid(tc, 'cellSpan')?.attrs ?? {};
        const cell: CellItem = { type: 'cell', in: tid, src: { part, path: pathOf(part, tc) }, row: num(addr.rowAddr), col: num(addr.colAddr), rowSpan: Math.max(1, num(span.rowSpan, 1)), colSpan: Math.max(1, num(span.colSpan, 1)), paras: [] };
        items[cid] = cell;
        table.cells.push(cid);
        const sub = kid(tc, 'subList');
        const size = kid(tc, 'cellSz')?.attrs ?? {};
        look(cell, tc.attrs.borderFillIDRef, size.width, tc.attrs.hasMargin === '1' ? margins(kid(tc, 'cellMargin')) : undefined);
        const h = Math.round(num(size.height));
        if (h > 0) cell.h = h;
        const va = sub?.attrs.vertAlign;
        if (va === 'CENTER' || va === 'BOTTOM') cell.va = va === 'CENTER' ? 'center' : 'bottom';
        if (/^VERTICAL/.test(sub?.attrs.textDirection ?? '')) cell.vert = true;
        for (const p of sub ? kidsNamed(sub, 'p') : []) cell.paras.push(readPara(p, part, cid));
      }
    }
    if (!table.cols) table.cols = Math.max(0, ...table.cells.map((id) => { const c = items[id] as CellItem; return c.col + c.colSpan; }));
    return tid;
  };
  const readPic = (pic: XElem, part: string, inId: string): string => {
    const iid = next('i');
    const size = kid(pic, 'curSz') ?? kid(pic, 'sz');
    const item: PicItem = { type: 'pic', in: inId, src: { part, path: pathOf(part, pic) }, bin: descendants(pic, 'img')[0]?.attrs.binaryItemIDRef ?? '', width: num(size?.attrs.width), height: num(size?.attrs.height), boxes: [] };
    items[iid] = item;
    for (const sub of subLists(pic)) item.boxes.push(readBox(sub, part, iid, 'caption'));
    return iid;
  };
  const readPara = (p: XElem, part: string, inId: string): string => {
    const pid = next('p');
    const para: ParaItem = { type: 'para', in: inId, src: { part, path: pathOf(part, p) }, paraPr: p.attrs.paraPrIDRef ?? '0', style: p.attrs.styleIDRef ?? '0', runs: [] };
    items[pid] = para;
    para.runs = paraPieces(p).map(({ node, ...piece }) => {
      if (piece.o === undefined) return piece;
      const ids = piece.o === 'table' ? [readTable(node, part, pid)] : piece.o === 'picture' ? [readPic(node, part, pid)] : subLists(node).map((sub) => readBox(sub, part, pid, boxKind(sub, piece.o!)));
      if (!ids.length && !QUIET.has(piece.o)) kept[piece.o] = (kept[piece.o] ?? 0) + 1;
      return ids.length ? { ...piece, ids } : piece;
    });
    return pid;
  };

  const docId = next('d');
  const head = readHeader(pkg.xml(pkg.header).root);
  const bins: Record<string, BinInfo> = {};
  for (const [id, m] of pkg.manifest) if (m.type.startsWith('image/') || m.href.startsWith('BinData/')) bins[id] = { href: m.href, type: m.type };
  const version = pkg.entries.has('version.xml') ? pkg.xml('version.xml').root.attrs : {};
  const doc: DocItem = {
    type: 'doc', file: opts.file, name: opts.name, sections: [], ...head, bins,
    app: [version.application, version.appVersion].filter(Boolean).join(' '), kept,
  };
  items[docId] = doc;
  for (const part of pkg.sections) {
    const sid = next('s');
    const sec = { type: 'sec' as const, src: { part, path: '' }, paras: [] as string[] };
    items[sid] = sec;
    doc.sections.push(sid);
    for (const p of kidsNamed(pkg.xml(part).root, 'p')) {
      const pid = readPara(p, part, sid);
      sec.paras.push(pid);
      // a page break only counts in the body of a section, not in a cell or a note
      if (p.attrs.pageBreak === '1') (items[pid] as ParaItem).pageBreak = true;
    }
  }
  // only the border fills that tables and cells use, to keep the record small
  const fills = readBorderFills(pkg.xml(pkg.header).root);
  doc.borderFills = Object.fromEntries([...usedFills].filter((id) => fills[id]).map((id) => [id, fills[id]]));
  return { doc: docId, items };
}
