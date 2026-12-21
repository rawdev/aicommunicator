// pic.add: a PNG or JPEG file of the work put into the document as a new picture, in a new paragraph after a given
// one. The logic cannot read files: it takes the size of the picture in pixels from the facts AIC gives about the
// work file (state.files), and the document keeps only the id of that work file in its list of pictures (BinInfo
// file). The screen reads the bytes from the work when it draws the picture and when it writes the HWPX file, where
// src/hwpx/write.ts adds them to BinData and to the package list (content.hpf).
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { CellItem, Item, ParaItem, SecItem } from './hwpx/model.ts';
import { bodyWidth, readFragment } from './hwpx/read.ts';
import { parseXml } from './hwpx/xml.ts';
import type { Tx } from './records.ts';
import { defsOf, documentIds, type Get, numbers, renamed, sectionOf } from './source.ts';
import { bad, got, onlyKeys, q, Reject } from './values.ts';

type Input = Record<string, unknown>;

/** The pictures pic.add takes: the extension of the file in BinData and the media type Hangul writes for it (image/jpg for a JPEG). */
const KINDS: Record<string, [string, string]> = { 'image/png': ['png', 'image/png'], 'image/jpeg': ['jpg', 'image/jpg'] };
/** HWP units in a pixel at 96 pixels an inch (7200 HWP units an inch), the size a picture takes by default. */
const PER_PX = 75;
const PER_CM = 7200 / 2.54;
const cm = (hwp: number) => `${(hwp / PER_CM).toFixed(1)} cm`;

function cmInput(v: unknown, what: string): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0.1 || v > 500) throw bad(`${what} is the ${what} of the picture in cm, from 0.1 to 500, such as 8.5. Got: ${got(v)}`);
  return Math.round(v * PER_CM);
}

/** The prefix a part declares for a namespace of OWPML 2011 (paragraph or core), or undefined. */
function prefixOf(ns: Record<string, string>, name: 'paragraph' | 'core'): string | undefined {
  const fits = (p: string) => (ns[p] ?? '').endsWith(`/2011/${name}`);
  const usual = name === 'paragraph' ? 'hp' : 'hc';
  return fits(usual) ? usual : Object.keys(ns).find((p) => p && fits(p));
}

/**
 * How wide a new picture may be by default: the width of the cell it is in less the cell's inner margins, or the width
 * of the text area of the section's pages. undefined when neither is known.
 */
function roomOf(tx: Tx, p: ParaItem, secId: string): { width: number; where: string } | undefined {
  const h = tx.get(p.in);
  if (h?.type === 'cell') {
    const c = h as CellItem;
    const t = tx.get(c.in);
    const pad = c.pad ?? (t?.type === 'table' ? t.pad : undefined) ?? [0, 0, 0, 0];
    if (c.w) return { width: Math.max(1, c.w - pad[0] - pad[1]), where: 'its cell' };
  }
  const sec = tx.get(secId) as SecItem;
  const first = tx.get(sec.paras[0]);
  const x = first?.type === 'para' ? first.x : undefined;
  const width = x ? bodyWidth(parseXml(x).root) : undefined;
  return width ? { width, where: 'the page' } : undefined;
}

/** A new bin id after the BIN numbers in use (BIN0002 after BIN0001), whose path in BinData is free. */
function newBin(bins: Record<string, { href: string }>, ext: string): { id: string; href: string } {
  const hrefs = new Set(Object.values(bins).map((b) => b.href.toLowerCase()));
  let n = Math.max(0, ...Object.keys(bins).map((k) => Number(/^BIN(\d{1,9})$/i.exec(k)?.[1] ?? 0))) + 1;
  for (;; n += 1) {
    const id = `BIN${String(n).padStart(4, '0')}`;
    const href = `BinData/${id}.${ext}`;
    if (!bins[id] && !hrefs.has(href.toLowerCase())) return { id, href };
  }
}

/** The largest zOrder of the objects in the sources the records keep. */
function topOrder(tx: Tx): number {
  let top = 0;
  for (const it of Object.values(tx.m.items)) if (it.type === 'para' && typeof it.x === 'string') for (const m of it.x.matchAll(/\szOrder="(\d{1,9})"/g)) top = Math.max(top, Number(m[1]));
  return top;
}

/**
 * The XML of a paragraph that holds one picture, copied from what Hangul writes (a picture of a document saved by
 * Hangul 2022, read 2026-12-21): the original size (orgSz, imgRect, imgClip, imgDim) is the picture at 96 pixels an
 * inch, the shown size (curSz, sz) the size asked for, and scaMatrix the scale between them. A picture in the line has
 * pos treatAsChar="1"; a floating one sits at the left of the column at the top of its paragraph, with the text
 * above and below it.
 */
function pictureXml(o: { hp: string; hc: string; paraPr: string; style: string; cp: string; id: string; inst: string; z: number; bin: string; orgW: number; orgH: number; w: number; h: number; inline: boolean }): string {
  const { hp, hc } = o;
  const scale = (a: number, b: number) => String(Number((a / b).toFixed(6)));
  const unit = 'e2="0" e3="0" e4="0" e5="1" e6="0"';
  return `<${hp}:p id="0" paraPrIDRef="${o.paraPr}" styleIDRef="${o.style}" pageBreak="0" columnBreak="0" merged="0"><${hp}:run charPrIDRef="${o.cp}">`
    + `<${hp}:pic id="${o.id}" zOrder="${o.z}" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${o.inst}" reverse="0">`
    + `<${hp}:offset x="0" y="0"/><${hp}:orgSz width="${o.orgW}" height="${o.orgH}"/><${hp}:curSz width="${o.w}" height="${o.h}"/><${hp}:flip horizontal="0" vertical="0"/>`
    + `<${hp}:rotationInfo angle="0" centerX="${Math.floor(o.w / 2)}" centerY="${Math.floor(o.h / 2)}" rotateimage="1"/>`
    + `<${hp}:renderingInfo><${hc}:transMatrix e1="1" ${unit}/><${hc}:scaMatrix e1="${scale(o.w, o.orgW)}" e2="0" e3="0" e4="0" e5="${scale(o.h, o.orgH)}" e6="0"/><${hc}:rotMatrix e1="1" ${unit}/></${hp}:renderingInfo>`
    + `<${hp}:imgRect><${hc}:pt0 x="0" y="0"/><${hc}:pt1 x="${o.orgW}" y="0"/><${hc}:pt2 x="${o.orgW}" y="${o.orgH}"/><${hc}:pt3 x="0" y="${o.orgH}"/></${hp}:imgRect>`
    + `<${hp}:imgClip left="0" right="${o.orgW}" top="0" bottom="${o.orgH}"/><${hp}:inMargin left="0" right="0" top="0" bottom="0"/><${hp}:imgDim dimwidth="${o.orgW}" dimheight="${o.orgH}"/>`
    + `<${hc}:img binaryItemIDRef="${o.bin}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><${hp}:effects/>`
    + `<${hp}:sz width="${o.w}" widthRelTo="ABSOLUTE" height="${o.h}" heightRelTo="ABSOLUTE" protect="0"/>`
    + `<${hp}:pos treatAsChar="${o.inline ? 1 : 0}" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="${o.inline ? 'PARA' : 'COLUMN'}" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>`
    + `<${hp}:outMargin left="0" right="0" top="0" bottom="0"/><${hp}:shapeComment/></${hp}:pic><${hp}:t/></${hp}:run></${hp}:p>`;
}

export function addPicture(tx: Tx, input: Input, state: StateSnapshot): string {
  onlyKeys(input, ['para', 'file', 'width', 'height', 'inline'], 'pic.add');
  const doc = tx.doc();
  const get: Get = (id) => tx.get(id);
  const pid = input.para as string;
  const p = tx.para(pid);
  const defs = defsOf(get, doc);
  const file = input.file;
  if (typeof file !== 'string' || !/^file-\d{1,12}$/.test(file)) throw bad(`file is the id of a PNG or JPEG file of this work, such as "file-7", which add_file gives. Got: ${got(file)}`);
  const facts = state.files?.[file];
  if (!facts) throw new Reject('TARGET_NOT_FOUND', `${file} is not a file of this work. Add the PNG or JPEG file with add_file first, and give the file id it returns`);
  const kind = KINDS[facts.mediaType];
  if (!kind) throw bad(`${file} (${q(facts.fileName)}) is ${facts.mediaType}, not a PNG or JPEG picture. pic.add takes PNG and JPEG files; convert the picture first`);
  if (facts.originalRemoved) throw new Reject('INVALID_STATE', `The original of ${file} is not on this computer any more, so the screen cannot put it in the file. Add the picture again with add_file`);
  if (!facts.width || !facts.height) throw new Reject('INVALID_STATE', `AIC does not know the size in pixels of ${file}. Add the picture again with add_file`);
  if (input.inline !== undefined && typeof input.inline !== 'boolean') throw bad(`inline is true (the default: the picture sits in the line like a letter) or false (it floats, with the text above and below it). Got: ${got(input.inline)}`);
  const inline = input.inline !== false;
  const secId = sectionOf(get, pid);
  const part = (tx.get(secId) as SecItem).src.part;
  const ns = defs.ns[part] ?? {};
  const [hp, hc] = [prefixOf(ns, 'paragraph'), prefixOf(ns, 'core')];
  if (!hp || !hc) throw new Reject('INVALID_STATE', `${part} does not declare the OWPML paragraph and core namespaces, so a picture cannot be written into it`);

  // the size: the one asked for (one side keeps the shape of the picture), or the picture at 96 pixels an inch, made
  // narrower to fit its cell or the page
  const orgW = facts.width * PER_PX;
  const orgH = facts.height * PER_PX;
  const [askW, askH] = [cmInput(input.width, 'width'), cmInput(input.height, 'height')];
  let w = askW ?? (askH ? Math.round((askH * orgW) / orgH) : orgW);
  let h = askH ?? (askW ? Math.round((askW * orgH) / orgW) : orgH);
  let fitted = '';
  const room = askW === undefined && askH === undefined ? roomOf(tx, p, secId) : undefined;
  if (room && w > room.width) { h = Math.max(1, Math.round((h * room.width) / w)); w = room.width; fitted = `, made narrower to fit ${room.where}`; }
  w = Math.max(1, w);
  h = Math.max(1, h);

  // the picture of the package: the one this file already became, or a new one
  let bin = Object.entries(doc.bins).find(([, b]) => b.file === file)?.[0];
  if (!bin) {
    const made = newBin(doc.bins, kind[0]);
    bin = made.id;
    tx.put(tx.m.doc!, { ...doc, bins: { ...doc.bins, [bin]: { href: made.href, type: kind[1], file } } });
  }

  // the paragraph: the formats of the one it follows, new object ids after the ones in use
  const texts = p.runs.filter((x) => x.t !== undefined);
  const cp = texts[0]?.cp ?? p.cp ?? p.runs[0]?.cp ?? '0';
  const inDoc = documentIds(tx.m);
  const xml = pictureXml({ hp, hc, paraPr: p.paraPr, style: p.style, cp, id: numbers(inDoc.ids)(), inst: numbers(inDoc.inst)(), z: topOrder(tx) + 1, bin, orgW, orgH, w, h, inline });
  const rid = tx.create({ type: 'para', in: p.in, src: null, paraPr: p.paraPr, style: p.style, runs: [] });
  const f = readFragment(xml, part, rid, p.in);
  const names = new Map([[f.root, rid]]);
  for (const lid of Object.keys(f.items)) if (lid !== f.root) names.set(lid, tx.create(f.items[lid]));
  const n = (x: string) => names.get(x) ?? x;
  let picId = '';
  for (const [lid, it] of Object.entries(f.items)) {
    const c: Item = renamed(it, n);
    if (lid === f.root && c.type === 'para') c.x = xml;
    if (c.type === 'pic') picId = n(lid);
    tx.put(n(lid), c);
  }
  const holder = tx.holder(p.in);
  const paras = holder.paras.slice();
  paras.splice(paras.indexOf(pid) + 1, 0, rid);
  tx.put(p.in, { ...holder, paras });
  return `Added the picture ${picId} (${file} as ${bin}, ${cm(w)} by ${cm(h)}, ${inline ? 'in the line' : 'floating, with the text above and below it'}${fitted}) in a new paragraph ${rid} after ${pid}. To place, wrap or size it, read "src:${picId}" and change it with src.patch`;
}
