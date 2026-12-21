// Reading an HWPX package: the ZIP, the package list (content.hpf), the formats (header.xml) and the body
// (section*.xml), into the model the logic keeps. Pure code without browser APIs: the screen and the Node tests run it.
import { type BinInfo, type BorderFill, type BoxItem, type CellItem, type CharFmt, type CharLook, DEF_KINDS, type DefKind, type DocItem, type Item, type Model, type NumberLevel, type ParaFmt, type ParaItem, type ParaLook, type PicFloat, type PicItem, type Piece, type SecItem, type Src, type StyleInfo, type TableItem } from './model.ts';
import { descendants, indexTree, kid, kids, kidsNamed, parseXml, splice, type XDoc, type XElem, XmlError } from './xml.ts';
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
  if (kind === 'hwp') throw new HwpxError('This is an HWP file (the older binary format), not HWPX. Convert it to HWPX first (a Chrome extension that saves HWP as HWPX, the standard HWP to HWPX converter, or Save As HWPX in Hangul), then pick that file.', 'hwp');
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

/** A character format (charPr). fonts gives the name of each Hangul font by id. */
export function charFmtOf(c: XElem, fonts: Record<string, string>): CharFmt {
  const under = kid(c, 'underline');
  const strike = kid(c, 'strikeout');
  return {
    size: num(c.attrs.height, 1000) / 100,
    bold: Boolean(kid(c, 'bold')),
    italic: Boolean(kid(c, 'italic')),
    underline: Boolean(under && under.attrs.type && under.attrs.type !== 'NONE'),
    // Hangul writes shape="3D" on text that shows no strikeout (checked against the file's own preview), so only
    // the line shapes count.
    strike: Boolean(strike && strike.attrs.shape && !['NONE', '3D'].includes(strike.attrs.shape)),
    color: /^#[0-9a-fA-F]{6}$/.test(c.attrs.textColor ?? '') ? c.attrs.textColor!.toUpperCase() : '#000000',
    font: fonts[kid(c, 'fontRef')?.attrs.hangul ?? ''] ?? '',
  };
}

/** The alignment and heading of a paragraph format (paraPr). */
export function paraFmtOf(p: XElem): ParaFmt {
  const align = descendants(p, 'align')[0]?.attrs.horizontal ?? 'JUSTIFY';
  const h = descendants(p, 'heading')[0];
  return { align, heading: h && h.attrs.type && h.attrs.type !== 'NONE' ? `${h.attrs.type.toLowerCase()} ${num(h.attrs.level) + 1}` : '' };
}

export function readHeader(root: XElem): { charPrs: Record<string, CharFmt>; paraPrs: Record<string, ParaFmt>; styles: Record<string, StyleInfo> } {
  const fonts: Record<string, string> = {};
  const hangul = descendants(root, 'fontface').find((f) => f.attrs.lang === 'HANGUL');
  for (const f of hangul ? kidsNamed(hangul, 'font') : []) fonts[f.attrs.id ?? ''] = f.attrs.face ?? '';
  const charPrs: Record<string, CharFmt> = {};
  for (const c of descendants(root, 'charPr')) charPrs[c.attrs.id ?? ''] = charFmtOf(c, fonts);
  const paraPrs: Record<string, ParaFmt> = {};
  for (const p of descendants(root, 'paraPr')) paraPrs[p.attrs.id ?? ''] = paraFmtOf(p);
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
  for (const bf of descendants(root, 'borderFill')) out[bf.attrs.id ?? ''] = borderFillOf(bf);
  return out;
}

/** How one border fill looks (readBorderFills). */
export function borderFillOf(bf: XElem): BorderFill {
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
  return look;
}

// --- how paragraphs and characters look, for the screen ---

const HEADINGS: Record<string, 'n' | 'o' | 'b'> = { NUMBER: 'n', OUTLINE: 'o', BULLET: 'b' };
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
/** A name or a text from the file, without control characters, and not longer than max. */
const clean = (s: string | undefined, max: number) => [...(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '')].slice(0, max).join('');

/**
 * How a paragraph format looks. Hangul writes the margins and the line spacing twice in a switch: the case of the
 * HwpUnitChar namespace holds HWP units, and the default holds the same values doubled, for programs older than it.
 * The case is used when it is there; otherwise the default, or a margin outside a switch, is halved, as those were
 * written in the doubled units. A percent of line spacing is the same in both.
 */
export function readParaLook(p: XElem): ParaLook {
  const look: ParaLook = {};
  const sw = kid(p, 'switch');
  const unitChar = sw ? kidsNamed(sw, 'case').find((c) => Object.entries(c.attrs).some(([k, v]) => k.endsWith('required-namespace') && /HwpUnitChar/.test(v))) : undefined;
  const from = unitChar ?? (sw ? kid(sw, 'default') : undefined) ?? p;
  const half = unitChar ? 1 : 2;
  const hwp = (v: string | undefined) => clamp(Math.round(num(v) / half), -1e7, 1e7);
  const margin = kid(from, 'margin');
  const side = (name: string) => { const e = margin ? kid(margin, name) : undefined; return hwp(e ? e.attrs.value : margin?.attrs[name]); };
  const [left, right, indent, prev, next] = [side('left'), side('right'), side('intent'), side('prev'), side('next')];
  if (left || right || indent) look.m = [left, right, indent];
  if (prev || next) look.sp = [prev, next];
  const ls = kid(from, 'lineSpacing');
  if (ls) {
    const type = /^[A-Z_]{1,20}$/.test(ls.attrs.type ?? '') ? ls.attrs.type! : 'PERCENT';
    look.ls = [type, type === 'PERCENT' ? clamp(Math.round(num(ls.attrs.value, 160)), 0, 1000) : Math.max(0, hwp(ls.attrs.value))];
  }
  const h = kid(p, 'heading');
  const kind = HEADINGS[h?.attrs.type ?? ''];
  if (kind) look.hd = [kind, clean(h!.attrs.idRef ?? '0', 20), clamp(Math.round(num(h!.attrs.level)), 0, 9)];
  return look;
}

/** The levels of a numbering, from level 1: the number format, the text with ^n, and the first number. */
export function readNumbering(n: XElem): NumberLevel[] {
  const levels: NumberLevel[] = [];
  for (const h of kidsNamed(n, 'paraHead')) {
    const level = Math.round(num(h.attrs.level));
    if (level < 1 || level > 10) continue;
    const format = /^[A-Z_]{1,40}$/.test(h.attrs.numFormat ?? '') ? h.attrs.numFormat! : 'DIGIT';
    levels[level - 1] = [format, clean(tText(h), 100), clamp(Math.round(num(h.attrs.start, 1)), 0, 1e6)];
  }
  return Array.from({ length: levels.length }, (_, k) => levels[k] ?? ['DIGIT', '', 1]);
}

/**
 * The character of a bullet. A picture bullet, and a character of a symbol font (in the private use area, which
 * a browser draws only with that font), are shown as a plain bullet.
 */
export function readBullet(b: XElem): string {
  const c = clean(b.attrs.char, 4);
  return !c || b.attrs.useImage === '1' || /[\ue000-\uf8ff]/.test(c) ? '\u2022' : c;
}

/** The fonts of each language (fontface lang), by id: the name and the name of its substitute. */
export function readFonts(root: XElem): Record<string, Record<string, [string, string]>> {
  const out: Record<string, Record<string, [string, string]>> = {};
  for (const face of descendants(root, 'fontface')) {
    const list: Record<string, [string, string]> = (out[face.attrs.lang ?? ''] ??= {});
    for (const f of kidsNamed(face, 'font')) list[f.attrs.id ?? ''] = [clean(f.attrs.face, 100), clean(kid(f, 'substFont')?.attrs.face, 100)];
  }
  return out;
}

/** How a character format looks beyond CharFmt. font gives the index of a font name in the doc's list. */
export function readCharLook(c: XElem, fonts: ReturnType<typeof readFonts>, font: (name: string) => number): CharLook {
  const look: CharLook = {};
  const ref = kid(c, 'fontRef')?.attrs ?? {};
  const faces = [fonts.HANGUL?.[ref.hangul ?? ''], fonts.LATIN?.[ref.latin ?? '']];
  const names = [...new Set([...faces.map((f) => f?.[0]), ...faces.map((f) => f?.[1])].filter((x): x is string => Boolean(x)))];
  if (names.length) look.fn = names.map(font);
  const sp = clamp(Math.round(num(kid(c, 'spacing')?.attrs.hangul)), -50, 50);
  if (sp) look.sp = sp;
  const ra = clamp(Math.round(num(kid(c, 'ratio')?.attrs.hangul, 100)), 50, 200);
  if (ra !== 100) look.ra = ra;
  const sh = hexColor(c.attrs.shadeColor);
  if (sh) look.sh = sh;
  if (kid(c, 'supscript')) look.va = 'sup';
  else if (kid(c, 'subscript')) look.va = 'sub';
  return look;
}

/** Inner margins (left, right, top, bottom) in HWP units, or undefined. */
function margins(el: XElem | undefined): number[] | undefined {
  if (!el) return undefined;
  return ['left', 'right', 'top', 'bottom'].map((k) => Math.max(0, Math.round(num(el.attrs[k]))));
}

// --- the model ---

/** Things the plugin keeps as they are and does not count as content worth naming to the AI. */
const QUIET = new Set(['table', 'picture', 'secPr', 'colPr']);

/**
 * Where the item readers put what they read: the items, a new id for each (by kind: p, t, c, b, i), the source of
 * each element, the kinds of content kept as they are, and the border fills, paragraph formats and character
 * formats used. readModel reads a whole file into one; readFragment reads the XML of one paragraph.
 */
export interface ReadSink {
  items: Record<string, Item>;
  next: (kind: string) => string;
  src: (el: XElem) => Src;
  kept: Record<string, number>;
  fills: Set<string>;
  paraPrs: Set<string>;
  charPrs: Set<string>;
}

function readBox(sub: XElem, s: ReadSink, inId: string, kind: string): string {
  const bid = s.next('b');
  const box: BoxItem = { type: 'box', in: inId, kind, src: s.src(sub), paras: [] };
  s.items[bid] = box;
  for (const p of kidsNamed(sub, 'p')) box.paras.push(readPara(p, s, bid));
  return bid;
}

function boxKind(sub: XElem, fallback: string): string {
  for (let x = sub.parent; x; x = x.parent) {
    if (x.local === 'caption') return 'caption';
    if (x.local === 'drawText') return 'textbox';
    if (['header', 'footer', 'footNote', 'endNote'].includes(x.local)) return x.local;
  }
  return fallback;
}

function readTable(tbl: XElem, s: ReadSink, inId: string): string {
  const tid = s.next('t');
  const trs = kidsNamed(tbl, 'tr');
  const table: TableItem = { type: 'table', in: inId, src: s.src(tbl), rows: num(tbl.attrs.rowCnt, trs.length), cols: num(tbl.attrs.colCnt, 0), cells: [], boxes: [] };
  s.items[tid] = table;
  // how it looks, for the screen
  const look = (it: TableItem | CellItem, bf: string | undefined, width: string | undefined, pad: number[] | undefined) => {
    if (bf) { it.bf = bf; s.fills.add(bf); }
    const w = Math.round(num(width));
    if (w > 0) it.w = w;
    if (pad) it.pad = pad;
  };
  look(table, tbl.attrs.borderFillIDRef, kid(tbl, 'sz')?.attrs.width, margins(kid(tbl, 'inMargin')));
  for (const c of kids(tbl)) {
    if (c.local === 'caption') for (const sub of subLists(c)) table.boxes.push(readBox(sub, s, tid, 'caption'));
    if (c.local !== 'tr') continue;
    for (const tc of kidsNamed(c, 'tc')) {
      const cid = s.next('c');
      const addr = kid(tc, 'cellAddr')?.attrs ?? {};
      const span = kid(tc, 'cellSpan')?.attrs ?? {};
      const cell: CellItem = { type: 'cell', in: tid, src: s.src(tc), row: num(addr.rowAddr), col: num(addr.colAddr), rowSpan: Math.max(1, num(span.rowSpan, 1)), colSpan: Math.max(1, num(span.colSpan, 1)), paras: [] };
      s.items[cid] = cell;
      table.cells.push(cid);
      const sub = kid(tc, 'subList');
      const size = kid(tc, 'cellSz')?.attrs ?? {};
      look(cell, tc.attrs.borderFillIDRef, size.width, tc.attrs.hasMargin === '1' ? margins(kid(tc, 'cellMargin')) : undefined);
      const h = Math.round(num(size.height));
      if (h > 0) cell.h = h;
      const va = sub?.attrs.vertAlign;
      if (va === 'CENTER' || va === 'BOTTOM') cell.va = va === 'CENTER' ? 'center' : 'bottom';
      if (/^VERTICAL/.test(sub?.attrs.textDirection ?? '')) cell.vert = true;
      for (const p of sub ? kidsNamed(sub, 'p') : []) cell.paras.push(readPara(p, s, cid));
    }
  }
  if (!table.cols) table.cols = Math.max(0, ...table.cells.map((id) => { const c = s.items[id] as CellItem; return c.col + c.colSpan; }));
  return tid;
}

/** An offset of hp:pos: Hangul writes a negative one as an unsigned 32-bit number (4294966969 for -327). */
export const signedOffset = (v: string | undefined) => { const n = Math.round(num(v)); return clamp(n >= 2 ** 31 ? n - 2 ** 32 : n, -1e7, 1e7); };
const CODE = /^[A-Z_]{1,30}$/;
const code = (v: string | undefined, d: string) => (CODE.test(v ?? '') ? v! : d);

/** Where a picture sits when it floats (PicFloat), or undefined when it sits in the line like a letter. */
export function readFloat(pic: XElem): PicFloat | undefined {
  const pos = kid(pic, 'pos');
  if (!pos || pos.attrs.treatAsChar === '1') return undefined;
  const a = pos.attrs;
  const out: PicFloat = { wrap: code(pic.attrs.textWrap, 'TOP_AND_BOTTOM'), v: [code(a.vertRelTo, 'PARA'), code(a.vertAlign, 'TOP'), signedOffset(a.vertOffset)], h: [code(a.horzRelTo, 'COLUMN'), code(a.horzAlign, 'LEFT'), signedOffset(a.horzOffset)] };
  const m = margins(kid(pic, 'outMargin'));
  if (m?.some(Boolean)) out.m = m.map((x) => Math.min(x, 1e7));
  const side = code(pic.attrs.textFlow, 'BOTH_SIDES');
  if (side !== 'BOTH_SIDES') out.side = side;
  if (a.flowWithText === '0') out.flow = false;
  return out;
}

function readPic(pic: XElem, s: ReadSink, inId: string): string {
  const iid = s.next('i');
  const size = kid(pic, 'curSz') ?? kid(pic, 'sz');
  const item: PicItem = { type: 'pic', in: inId, src: s.src(pic), bin: descendants(pic, 'img')[0]?.attrs.binaryItemIDRef ?? '', width: num(size?.attrs.width), height: num(size?.attrs.height), boxes: [] };
  const float = readFloat(pic);
  if (float) item.float = float;
  s.items[iid] = item;
  for (const sub of subLists(pic)) item.boxes.push(readBox(sub, s, iid, 'caption'));
  return iid;
}

/** Reads a paragraph and what it holds into the sink, and gives its id. */
export function readPara(p: XElem, s: ReadSink, inId: string): string {
  const pid = s.next('p');
  const para: ParaItem = { type: 'para', in: inId, src: s.src(p), paraPr: p.attrs.paraPrIDRef ?? '0', style: p.attrs.styleIDRef ?? '0', runs: [] };
  s.items[pid] = para;
  s.paraPrs.add(para.paraPr);
  para.runs = paraPieces(p).map(({ node, ...piece }) => {
    if (piece.o === undefined) { s.charPrs.add(piece.cp); return piece; }
    const ids = piece.o === 'table' ? [readTable(node, s, pid)] : piece.o === 'picture' ? [readPic(node, s, pid)] : subLists(node).map((sub) => readBox(sub, s, pid, boxKind(sub, piece.o!)));
    if (!ids.length && !QUIET.has(piece.o)) s.kept[piece.o] = (s.kept[piece.o] ?? 0) + 1;
    return ids.length ? { ...piece, ids } : piece;
  });
  // an empty paragraph keeps the format of its empty run, for a paragraph made like it
  const run = kidsNamed(p, 'run')[0];
  if (!para.runs.length && run?.attrs.charPrIDRef) { para.cp = clean(run.attrs.charPrIDRef, 20); s.charPrs.add(para.cp); }
  return pid;
}

/** A new sink with ids p0, t0 and so on. */
export function newSink(src: (el: XElem) => Src): ReadSink {
  const count: Record<string, number> = {};
  const next = (k: string) => { const n = count[k] ?? 0; count[k] = n + 1; return `${k}${n}`; };
  return { items: {}, next, src, kept: {}, fills: new Set(), paraPrs: new Set(), charPrs: new Set() };
}

/** The text of an element without the line layout (hp:linesegarray) of its paragraphs. */
export function withoutLines(text: string, el: XElem): string {
  return splice(text, el.start, el.end, descendants(el, 'linesegarray').map((l) => ({ start: l.start, end: l.end, text: '' })));
}

/** The namespace declarations of an element, by prefix ('' for the default one). */
export function namespacesOf(el: XElem): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(el.attrs)) if (k === 'xmlns' || k.startsWith('xmlns:')) out[k === 'xmlns' ? '' : k.slice(6)] = v;
  return out;
}

/** The definitions of header.xml as written, by kind and id, for the defs record. */
export function readDefs(text: string, root: XElem): Record<DefKind, Record<string, string>> {
  const out = Object.fromEntries(DEF_KINDS.map((k) => [k, {}])) as Record<DefKind, Record<string, string>>;
  for (const kind of DEF_KINDS) for (const el of descendants(root, kind)) if (el.attrs.id !== undefined) out[kind][el.attrs.id] = text.slice(el.start, el.end);
  return out;
}

/**
 * Reads the file into the model. With source (the default), every paragraph of a section keeps its XML without line
 * layout (x), and a defs record keeps the definitions of header.xml, so the AI can read and replace the source; the
 * screen opens a document too large for that without them.
 */
export function readModel(pkg: Pkg, opts: { file: string; name: string; source?: boolean }): Model {
  let part = '';
  const s = newSink((el) => ({ part, path: pkg.paths(part).pathOf.get(el)! }));
  const items = s.items;
  const source = opts.source !== false;

  const docId = s.next('d');
  const headRoot = pkg.xml(pkg.header).root;
  const head = readHeader(headRoot);
  const bins: Record<string, BinInfo> = {};
  for (const [id, m] of pkg.manifest) if (m.type.startsWith('image/') || m.href.startsWith('BinData/')) bins[id] = { href: m.href, type: m.type };
  const version = pkg.entries.has('version.xml') ? pkg.xml('version.xml').root.attrs : {};
  const doc: DocItem = {
    type: 'doc', file: opts.file, name: opts.name, sections: [], ...head, bins,
    app: [version.application, version.appVersion].filter(Boolean).join(' '), kept: s.kept,
  };
  items[docId] = doc;
  const laid: Array<[SecItem, XElem[], XElem]> = [];
  for (part of pkg.sections) {
    const sid = s.next('s');
    const sec: SecItem = { type: 'sec', src: { part, path: '' }, paras: [] };
    items[sid] = sec;
    doc.sections.push(sid);
    const body = kidsNamed(pkg.xml(part).root, 'p');
    laid.push([sec, body, pkg.xml(part).root]);
    // the numbering of the outline levels, in the section settings of the first paragraph
    const outline = body[0] ? kidsNamed(body[0], 'run').flatMap((r) => kidsNamed(r, 'secPr'))[0]?.attrs.outlineShapeIDRef : undefined;
    if (outline) sec.outline = clean(outline, 20);
    for (const p of body) {
      const pid = readPara(p, s, sid);
      sec.paras.push(pid);
      const para = items[pid] as ParaItem;
      // a page break only counts in the body of a section, not in a cell or a note
      if (p.attrs.pageBreak === '1') para.pageBreak = true;
      if (source) para.x = withoutLines(pkg.text(part), p);
    }
  }
  // only the border fills that tables and cells use, to keep the record small
  const fills = readBorderFills(headRoot);
  doc.borderFills = Object.fromEntries([...s.fills].filter((id) => fills[id]).map((id) => [id, fills[id]]));
  Object.assign(doc, readLooks(headRoot, items, s.paraPrs, s.charPrs));
  for (const [sec, body, root] of laid) readLayout(sec, body, root, items, doc.paraLooks ?? {});
  if (source) {
    const ns: Record<string, Record<string, string>> = { [pkg.header]: namespacesOf(headRoot) };
    for (const p of pkg.sections) ns[p] = namespacesOf(pkg.xml(p).root);
    const did = s.next('h');
    items[did] = { type: 'defs', header: pkg.header, ...readDefs(pkg.text(pkg.header), headRoot), faces: readFonts(headRoot), ns };
    doc.defs = did;
  }
  return { doc: docId, items };
}

/**
 * Reads the XML of one paragraph that an operation gave (src.set, src.patch) into items with ids p0, t0 and so on;
 * p0 is the paragraph. Every item gets src { part, path below the paragraph, at }. The caller gives the records
 * their ids.
 */
export function readFragment(xml: string, part: string, at: string, inId: string): ReadSink & { root: string } {
  const root = parseXml(xml).root;
  const index = indexTree(root);
  const s = newSink((el) => ({ part, path: index.pathOf.get(el)!, at }));
  return { ...s, root: readPara(root, s, inId) };
}

/**
 * How the paragraphs and characters look, for the screen: only the paragraph formats and character formats the
 * paragraphs use, the numberings and bullets of those paragraph formats (and the outline numbering of a section
 * only when a paragraph is in the outline), and the fonts of those character formats. This keeps the record small.
 */
function readLooks(root: XElem, items: Record<string, Item>, paraPrs: Set<string>, charPrs: Set<string>): Pick<DocItem, 'paraLooks' | 'charLooks' | 'numberings' | 'bullets' | 'fonts'> {
  const paraLooks: Record<string, ParaLook> = {};
  for (const p of descendants(root, 'paraPr')) if (paraPrs.has(p.attrs.id ?? '')) paraLooks[p.attrs.id!] = readParaLook(p);
  const used = { n: new Set<string>(), b: new Set<string>(), o: false };
  for (const look of Object.values(paraLooks)) if (look.hd) { if (look.hd[0] === 'o') used.o = true; else used[look.hd[0]].add(look.hd[1]); }
  if (used.o) for (const it of Object.values(items)) if (it.type === 'sec' && it.outline) used.n.add(it.outline);
  if (!used.o) for (const it of Object.values(items)) if (it.type === 'sec') delete it.outline;
  const numberings: Record<string, NumberLevel[]> = {};
  for (const n of descendants(root, 'numbering')) if (used.n.has(n.attrs.id ?? '')) numberings[n.attrs.id!] = readNumbering(n);
  const bullets: Record<string, string> = {};
  for (const b of descendants(root, 'bullet')) if (used.b.has(b.attrs.id ?? '')) bullets[b.attrs.id!] = readBullet(b);
  const faces = readFonts(root);
  const fonts: string[] = [];
  const font = (name: string) => { let k = fonts.indexOf(name); if (k < 0) k = fonts.push(name) - 1; return k; };
  const charLooks: Record<string, CharLook> = {};
  for (const c of descendants(root, 'charPr')) if (charPrs.has(c.attrs.id ?? '')) charLooks[c.attrs.id!] = readCharLook(c, faces, font);
  return { paraLooks, charLooks, numberings, bullets, fonts };
}

// --- where Hangul ended the pages ---
//
// Hangul saves the lines it laid out in each paragraph (hp:linesegarray, one hp:lineseg for each line), in HWP units.
// What the files say, read from four government documents and a long guideline saved by Hangul 2020 to 2024
// (2026-12-19); none of this is computed here, it is only read:
// - vertpos is the top of the line from the top of the text area of its page, and starts again near 0 on a new
//   page. vertsize is the height of the line and spacing the space after it (it can be negative). Between two
//   paragraphs on one page, the top of the next one is exactly the top of the last line before it, plus its height and
//   its spacing, plus the space after that paragraph and the space before the next one (paraPr margin next and prev):
//   1,415 of 1,423 cases, and the 8 others came after a floating table (below).
// - The text area of a page is the paper height less the margins top and bottom, the header and the footer
//   (pagePr, margin). With landscape NARROWLY the paper is turned, and the width is the height (the line widths,
//   horzsize, show it). A line fits when its top plus its height is no lower than that; the space after it may run
//   over. At every page end in the files the next line would not have fitted, and no line ran over.
// - A new page starts at a paragraph with pageBreak="1" (its first line at 0, or at its space before) and where the
//   next line does not fit (its first line at 0). A paragraph that does not fit is cut: its lines start again at 0
//   in the middle of its line list.
// - A table or picture treated as a letter (pos treatAsChar="1") is one line of the paragraph that holds it: vertsize
//   is its height with its outer margins (outMargin top and bottom). No such line ran over a page end in the files,
//   so how Hangul writes a table it cuts in that way was not seen; a line lower than the text area is read as a
//   table cut at the page end.
// - A floating table with textWrap TOP_AND_BOTTOM and vertRelTo PARA does not change the line of its paragraph:
//   it sits at the top of the paragraph plus vertOffset (a negative one written as an unsigned 32-bit number) and
//   its outer margin top, and the next paragraph starts below it, at its height (hp:sz) plus both outer margins.
// - Hangul cuts a floating table that does not fit (pageBreak CELL or TABLE). Then hp:sz holds only the height of
//   the part on the first page, which ends near the bottom of the text area, while the cells (cellSz) keep their
//   full heights: two tables in the guideline, of 78,364 and 113,422 by their rows, had 46,811 and 54,547 in hp:sz,
//   and the next paragraph sat on the next page at exactly the rest of the rows plus both outer margins. So a table
//   whose rows (the tallest cell of each row that spans one row) do not fit below its top is read as cut, and the
//   rest is the rows less hp:sz, plus the rows marked as header (tc header="1") when it repeats them; the next
//   paragraph is checked against that. A rest taller than a page is counted as one page end for each text area it
//   runs over, an estimate, and the paragraph after it is not checked. No cut table with header rows was in the
//   files, so the header rows are an assumption that the check of the next paragraph will catch when it is wrong.
// - Floating objects with other wraps or other anchors change the lines in ways not read here, so the paragraph
//   after them is not checked.
// - Files that Hangul did not lay out, such as ones a converter made from HWP, have no linesegarray at all.
// A line list that does not agree with these rules, as when a program changed the file after Hangul laid it out
// and kept the old lines, gives a top of -1: the place of that paragraph is not known.

interface Line { v: number; h: number; s: number }
/** The lines of a paragraph, or null when it has none or they are not numbers. */
function linesOf(p: XElem): Line[] | null {
  const a = kid(p, 'linesegarray');
  const out = (a ? kidsNamed(a, 'lineseg') : []).map((l) => ({ v: Number(l.attrs.vertpos), h: Number(l.attrs.vertsize), s: Number(l.attrs.spacing) }));
  const ok = (n: number, min: number) => Number.isInteger(n) && n >= min && n <= 1e7;
  return out.length && out.every((l) => ok(l.v, 0) && ok(l.h, 0) && ok(l.s, -1e7)) ? out : null;
}

/** The height of the text area of the pages of a section, from its page settings, or undefined. */
export function bodyHeight(first: XElem | undefined): number | undefined {
  const secPr = first ? kidsNamed(first, 'run').flatMap((r) => kidsNamed(r, 'secPr'))[0] : undefined;
  const page = secPr ? kid(secPr, 'pagePr') : undefined;
  const margin = page ? kid(page, 'margin') : undefined;
  if (!page || !margin) return undefined;
  const n = (v: string | undefined) => { const x = Number(v); return Number.isInteger(x) && x >= 0 && x <= 1e7 ? x : NaN; };
  const tall = page.attrs.landscape === 'NARROWLY' ? n(page.attrs.width) : n(page.attrs.height);
  const body = tall - n(margin.attrs.top) - n(margin.attrs.bottom) - n(margin.attrs.header) - n(margin.attrs.footer);
  return Number.isInteger(body) && body > 0 ? body : undefined;
}

/** The width of the text area of the pages of a section (the paper less the margins left and right and the gutter), from its page settings, or undefined. */
export function bodyWidth(first: XElem | undefined): number | undefined {
  const secPr = first ? kidsNamed(first, 'run').flatMap((r) => kidsNamed(r, 'secPr'))[0] : undefined;
  const page = secPr ? kid(secPr, 'pagePr') : undefined;
  const margin = page ? kid(page, 'margin') : undefined;
  if (!page || !margin) return undefined;
  const n = (v: string | undefined) => { const x = Number(v ?? 0); return Number.isInteger(x) && x >= 0 && x <= 1e7 ? x : NaN; };
  const wide = page.attrs.landscape === 'NARROWLY' ? n(page.attrs.height) : n(page.attrs.width);
  const body = wide - n(margin.attrs.left) - n(margin.attrs.right) - n(margin.attrs.gutter);
  return Number.isInteger(body) && body > 0 ? body : undefined;
}

/** The height of the rows of a table by its cells: the tallest cell of each row among the cells that span one row. */
function rowHeights(tbl: XElem): { all: number; header: number } {
  const rows = new Map<number, number>();
  const heads = new Set<number>();
  for (const tr of kidsNamed(tbl, 'tr')) {
    for (const tc of kidsNamed(tr, 'tc')) {
      if (num(kid(tc, 'cellSpan')?.attrs.rowSpan, 1) !== 1) continue;
      const row = num(kid(tc, 'cellAddr')?.attrs.rowAddr);
      rows.set(row, Math.max(rows.get(row) ?? 0, num(kid(tc, 'cellSz')?.attrs.height)));
      if (tc.attrs.header === '1') heads.add(row);
    }
  }
  let all = 0;
  let header = 0;
  for (const [row, h] of rows) { all += h; if (heads.has(row)) header += h; }
  return { all, header };
}

/**
 * How the floating objects of a paragraph whose first line is at top push what comes after it: below, the top of
 * what comes next on the same page; over, the page ends inside a cut table; rest, the top of what comes next on the
 * page after a cut table; open, when what comes next cannot be checked.
 */
function floats(p: XElem, top: number, body: number): { below: number; over: number; rest: number | null; open: boolean } {
  const out = { below: -Infinity, over: 0, rest: null as number | null, open: false };
  for (const run of kidsNamed(p, 'run')) {
    for (const c of kids(run)) {
      const pos = kid(c, 'pos');
      if (!pos || pos.attrs.treatAsChar === '1') continue;
      const wrap = c.attrs.textWrap ?? '';
      if (wrap === 'BEHIND_TEXT' || wrap === 'IN_FRONT_OF_TEXT') continue;
      if (wrap !== 'TOP_AND_BOTTOM' || pos.attrs.vertRelTo !== 'PARA') { out.open = true; continue; }
      const m = kid(c, 'outMargin')?.attrs ?? {};
      // Hangul writes a negative offset as an unsigned 32-bit number (4294966969 for -327). The one table in the
      // files that a negative offset would lift above the text area stayed at its top (the next paragraph showed it)
      const off = num(pos.attrs.vertOffset);
      const from = Math.max(0, top + (off >= 2 ** 31 ? off - 2 ** 32 : off)) + num(m.top);
      const height = num(kid(c, 'sz')?.attrs.height);
      const rows = c.local === 'tbl' ? rowHeights(c) : { all: 0, header: 0 };
      if (from + height <= body && from + rows.all > body && rows.all > height) {
        // cut at a row: the rest goes on the next page, with the header rows again
        const rest = rows.all - height + (c.attrs.repeatHeader === '1' ? rows.header : 0);
        if (rest <= body) { out.over += 1; out.rest = Math.max(out.rest ?? -Infinity, rest + num(m.top) + num(m.bottom)); } else { out.over += 1 + Math.ceil((rest - body) / body); out.open = true; }
        continue;
      }
      const end = from + height;
      if (end > body) { out.over += Math.ceil((end - body) / body); out.open = true; } else out.below = Math.max(out.below, end + num(m.bottom));
    }
  }
  return out;
}

/**
 * Reads where Hangul laid out the paragraphs of the body of a section into their lay, and the height of the text
 * area into the section's body. A section with more than one column is left out: its lines start again at each column.
 * So is a section none of whose paragraphs has lines, as in a file a converter made: it has no layout to read.
 */
function readLayout(sec: SecItem, body: XElem[], root: XElem, items: Record<string, Item>, looks: Record<string, ParaLook>) {
  const height = bodyHeight(body[0]);
  if (height === undefined || descendants(root, 'colPr').some((c) => num(c.attrs.colCount, 1) > 1)) return;
  if (!body.some((p) => linesOf(p))) return;
  sec.body = height;
  let prev: { last: Line; next: number; below: number; rest: number | null; open: boolean } | null = null;
  body.forEach((p, k) => {
    const para = items[sec.paras[k]] as ParaItem;
    const lines = linesOf(p);
    if (!lines) { prev = null; return; }
    const [before, after] = looks[para.paraPr]?.sp ?? [0, 0];
    const first = lines[0];
    const startsPage = k === 0 || p.attrs.pageBreak === '1' || p.attrs.columnBreak === '1';
    let known: boolean;
    let soft = 0;
    if (startsPage) known = first.v <= Math.max(0, before);
    else if (!prev) known = false;
    else if (prev.open) known = true;
    else if (prev.rest !== null) known = first.v === prev.rest || first.v === prev.rest + before;
    else {
      const text = prev.last.v + prev.last.h + prev.last.s + prev.next + before;
      const next = Math.max(text, prev.below);
      if (first.v < prev.last.v) {
        soft = 1;
        known = first.v <= Math.max(0, before) && next + first.h > height;
      } else known = first.v === next || first.v === Math.max(text, prev.below + before);
    }
    // page ends inside: lines that start again at the top, a line lower than the text area, a floating table cut
    let cuts = 0;
    for (let i = 1; i < lines.length; i += 1) if (lines[i].v < lines[i - 1].v) cuts += 1;
    const low = Math.max(...lines.map((l) => l.v + l.h));
    const f = floats(p, first.v, height);
    if (low > height) cuts += Math.ceil((low - height) / height);
    cuts += f.over;
    const lay: number[] = [known ? first.v : -1, first.h, first.s];
    if (soft || cuts) lay.push(soft);
    if (cuts) lay.push(cuts);
    para.lay = lay as ParaItem['lay'];
    prev = { last: lines[lines.length - 1], next: after, below: f.below, rest: f.rest, open: f.open || low > height };
  });
}
