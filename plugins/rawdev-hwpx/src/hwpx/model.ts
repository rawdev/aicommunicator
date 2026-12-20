// The shape of a document that the reader makes, the logic keeps as records and the writer reads.
// The reader gives its own ids (p0, t0); the logic turns them into record ids. The writer takes any ids.

/** A character format, as read from header.xml (charPr). size is in points. */
export interface CharFmt {
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string;
  font: string;
}

/** What an operation changed on top of a character format. Only the keys that differ from the base are kept. */
export interface Fmt {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  size?: number;
  color?: string;
}
export const FMT_KEYS = ['bold', 'italic', 'underline', 'size', 'color'] as const;

/**
 * One piece of a paragraph, in document order. A text piece has t; an object piece (table, picture, control,
 * shape) has o and no text. r is the index of the run (hp:run) in the original paragraph and at the index of
 * the element in that run; both are -1 for text an operation added where there was no run. cp is the charPrIDRef
 * of the run, and f what an operation changed on top of it.
 */
export interface Piece {
  r: number;
  at: number;
  cp: string;
  t?: string;
  o?: string;
  /** Records that belong to this object: a table, a picture, or the text boxes (box) inside it. */
  ids?: string[];
  f?: Fmt;
}

/**
 * Where an item comes from: the part (file in the ZIP) and the element path in it. An item made from XML that an
 * operation gave (src.set, src.patch) has at, the id of the paragraph whose source (ParaItem x) holds it; path is
 * then the path below that paragraph, '' for the paragraph itself. part is still the section it is in.
 */
export interface Src {
  part: string;
  path: string;
  at?: string;
}

export interface StyleInfo { name: string; eng: string; kind: string; paraPr: string; charPr: string }
export interface ParaFmt { align: string; heading: string }
/**
 * A picture of the package (an item of content.hpf): its path in the ZIP and its media type. file is the work file a
 * picture pic.add put in the document comes from: it is not in the original file yet, and the writer adds it to
 * BinData and content.hpf from the bytes of that work file.
 */
export interface BinInfo { href: string; type: string; file?: string }
/** One border line: its kind as Hangul names it (SOLID, DASH, DOUBLE_SLIM and others), its width in mm and its color. */
export type BorderLine = [string, number, string];
/**
 * How a border fill (borderFill in header.xml) looks, for the screen: the fill color and the left, right, top and
 * bottom lines. A line Hangul does not draw (NONE) is left out, and so is a fill without one color.
 */
export interface BorderFill { fill?: string; l?: BorderLine; r?: BorderLine; t?: BorderLine; b?: BorderLine }
export const BORDER_SIDES = ['l', 'r', 't', 'b'] as const;

/**
 * How a paragraph format (paraPr in header.xml) looks, for the screen, beyond its alignment (ParaFmt): m is the left
 * margin, the right margin and the first-line indent in HWP units (a negative indent hangs the lines after the
 * first), ls the line spacing as Hangul names it with its value (PERCENT in percent; FIXED, AT_LEAST and
 * BETWEEN_LINES in HWP units), sp the space before and after in HWP units, and hd the number or bullet in front
 * of the paragraph: its kind (n a numbering, o the outline of the section, b a bullet), the id of the numbering or
 * bullet, and the level from 0. A value Hangul has by default (no margins, no space) is left out.
 */
export interface ParaLook { m?: [number, number, number]; ls?: [string, number]; sp?: [number, number]; hd?: ['n' | 'o' | 'b', string, number] }
/** One level of a numbering: the number format (DIGIT, HANGUL_SYLLABLE, CIRCLED_DIGIT and others), the text with ^1 to ^10 for the numbers of the levels, and the first number. */
export type NumberLevel = [string, string, number];
/**
 * How the characters of a character format (charPr) look beyond CharFmt, for the screen: fn the fonts, as indexes
 * into the doc's fonts in the order the screen tries them (Hangul, then Latin, then their substitutes), sp the
 * spacing and ra the width of the letters in percent (the Hangul values; left out at 0 and 100), sh the highlight
 * color, and va a superscript or subscript.
 */
export interface CharLook { fn?: number[]; sp?: number; ra?: number; sh?: string; va?: 'sup' | 'sub' }

export interface DocItem {
  type: 'doc';
  file: string;
  name: string;
  sections: string[];
  charPrs: Record<string, CharFmt>;
  paraPrs: Record<string, ParaFmt>;
  styles: Record<string, StyleInfo>;
  bins: Record<string, BinInfo>;
  /** The program that saved the file, from version.xml. */
  app: string;
  /** Kinds of content the plugin keeps but does not show as text, with their count, such as { equation: 2 }. */
  kept: Record<string, number>;
  /** The border fills that tables and cells use, by id. Works loaded before the screen drew them have none. */
  borderFills?: Record<string, BorderFill>;
  /**
   * How paragraphs and characters look, read when the file is opened and never written: only the paragraph and
   * character formats the paragraphs use, the numberings and bullets they use, and the fonts of those character
   * formats. Works loaded before the screen drew them have none.
   */
  paraLooks?: Record<string, ParaLook>;
  charLooks?: Record<string, CharLook>;
  numberings?: Record<string, NumberLevel[]>;
  bullets?: Record<string, string>;
  fonts?: string[];
  /** The id of the defs record, which holds the definitions of header.xml as written. Works loaded without the source of the file have none. */
  defs?: string;
  /** Definitions that operations added to header.xml (src.set with header), by kind and id, as XML. The writer appends them. */
  added?: Partial<Record<AddedKind, Record<string, string>>>;
}
/** The kinds of header definitions src.set can add. */
export const ADDED_KINDS = ['charPr', 'paraPr', 'borderFill'] as const;
export type AddedKind = typeof ADDED_KINDS[number];
/** The kinds of header definitions the defs record keeps. */
export const DEF_KINDS = ['charPr', 'paraPr', 'borderFill', 'style', 'numbering', 'bullet'] as const;
export type DefKind = typeof DEF_KINDS[number];
/**
 * The definitions of header.xml as they are written in the file, by kind and id, so that the AI can read the ones a
 * paragraph uses and the logic can check references. Read when the file is opened and never changed. faces is the
 * fonts of each language (readFonts in read.ts), ns the namespace declarations of the root of header.xml and of
 * each section, by part, and header the part of header.xml.
 */
export type DefsItem = { type: 'defs'; header: string; faces: Record<string, Record<string, [string, string]>>; ns: Record<string, Record<string, string>> } & Record<DefKind, Record<string, string>>;
/**
 * outline: the numbering of the outline levels of the section (outlineShapeIDRef), when a paragraph uses it. body:
 * the height of the text area of its pages in HWP units (the paper less the top and bottom margins, the header and
 * the footer), read when the file is opened; left out when the section has more than one column or no page
 * settings, and in works loaded before.
 */
export interface SecItem { type: 'sec'; src: Src; paras: string[]; outline?: string; body?: number }
/**
 * Where Hangul laid a paragraph of a section out when it saved the file (src/hwpx/read.ts, readLayout), in HWP
 * units: the top of its first line on its page, or -1 when that is not known any more (the file was changed after
 * Hangul laid it out, or an operation changed the paragraph or what is before it); the height of its first line
 * and the space after that line; the page ends Hangul put just before it (0 or 1); and the page ends inside it,
 * where Hangul cut it. The last two are left out when they are 0.
 */
export type Lay = [number, number, number] | [number, number, number, number] | [number, number, number, number, number];
/**
 * pageBreak: the paragraph starts a new page (pageBreak="1" in the file). Only paragraphs of a section have it, and
 * only when it is set; page.break sets it to false to take a break away. lay: where Hangul laid it out (Lay); only
 * paragraphs of a section have it, and works loaded before have none. cp: the character format of a paragraph with
 * no text and no objects (Hangul writes an empty run with only its charPrIDRef), so that a paragraph made like it
 * takes the same format and so the same line height; left out otherwise. x: the source of the paragraph, its OWPML
 * XML (hp:p) without line layout: as the file has it, for a paragraph of a section, so that the AI can read it; or
 * as src.set or src.patch gave it, for a paragraph of any list, whose src.at is then its own id. Works loaded without
 * the source of the file have none.
 */
export interface ParaItem { type: 'para'; in: string; src: Src | null; paraPr: string; style: string; runs: Piece[]; pageBreak?: boolean; lay?: Lay; cp?: string; x?: string }
/**
 * What the screen needs to draw a table or a cell like Hangul, read when the file is opened and never written: bf is
 * the borderFillIDRef, w and h the size in HWP units, pad the inner margins (left, right, top, bottom) in HWP units,
 * va the vertical alignment when it is not the top, and vert when the text runs from top to bottom. A table's pad
 * is the margin of its cells; a cell has its own pad only when it does not use the table's. Works loaded before
 * have none of them.
 */
export interface TableLook { bf?: string; w?: number; pad?: number[] }
export interface CellLook extends TableLook { h?: number; va?: 'center' | 'bottom'; vert?: boolean }
export interface TableItem extends TableLook { type: 'table'; in: string; src: Src; rows: number; cols: number; cells: string[]; boxes: string[] }
export interface CellItem extends CellLook { type: 'cell'; in: string; src: Src; row: number; col: number; rowSpan: number; colSpan: number; paras: string[] }
/** Text that lives inside an object: a header, a footer, a footnote, an endnote, a text box or a caption. */
export interface BoxItem { type: 'box'; in: string; kind: string; src: Src; paras: string[] }
/**
 * Where a floating picture (hp:pos treatAsChar="0") sits, as the file says: wrap is its textWrap (SQUARE,
 * TOP_AND_BOTTOM, BEHIND_TEXT, IN_FRONT_OF_TEXT, TIGHT, THROUGH), v and h the vertical and horizontal place: what it
 * is measured from (vertRelTo PAPER, PAGE or PARA; horzRelTo PAPER, PAGE, COLUMN or PARA), the alignment (TOP,
 * CENTER, BOTTOM; LEFT, CENTER, RIGHT, INSIDE, OUTSIDE) and the offset in HWP units. m is the outer margin (left,
 * right, top, bottom), left out when it is 0; side the textFlow when it is not BOTH_SIDES; flow is false when the
 * picture does not move with the text (flowWithText="0").
 */
export interface PicFloat { wrap: string; v: [string, string, number]; h: [string, string, number]; m?: number[]; side?: string; flow?: false }
/** width and height are in HWP units (7200 in an inch). float is left out for a picture that sits in the line like a letter (treatAsChar="1"). */
export interface PicItem { type: 'pic'; in: string; src: Src; bin: string; width: number; height: number; boxes: string[]; float?: PicFloat }
export interface OutputItem { type: 'output'; file: string; name: string }

export type Item = DocItem | SecItem | ParaItem | TableItem | CellItem | BoxItem | PicItem | OutputItem | DefsItem;
export type ItemType = Item['type'];
/** Items that hold paragraphs. */
export type Holder = SecItem | CellItem | BoxItem;

export interface Model {
  /** The id of the doc item, or null when no file is loaded. */
  doc: string | null;
  items: Record<string, Item>;
}

export const isHolder = (x: Item | undefined): x is Holder => x?.type === 'sec' || x?.type === 'cell' || x?.type === 'box';

/** The text of a paragraph: its text pieces joined. Objects have no width. */
export const piecesText = (runs: Piece[]) => runs.map((p) => p.t ?? '').join('');

/**
 * Where the pages start: the paragraph that starts each page, and the number of that page from the top. A page
 * starts at the first paragraph of every section and at a paragraph of a section with a page break. Nothing is
 * laid out: a page that Hangul starts because the text runs over is not here.
 */
export function pageStarts(m: Model): Map<string, number> {
  const out = new Map<string, number>();
  const doc = m.doc ? m.items[m.doc] : undefined;
  if (doc?.type !== 'doc') return out;
  for (const sid of doc.sections) {
    const s = m.items[sid];
    if (s?.type !== 'sec') continue;
    s.paras.forEach((pid, k) => {
      const p = m.items[pid];
      if (k === 0 || (p?.type === 'para' && p.pageBreak)) out.set(pid, out.size + 1);
    });
  }
  return out;
}

/** All paragraphs in document order, with the section each is in: the body, and in each paragraph its tables (captions, then cells), pictures and boxes. */
export function parasInOrder(m: Model): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const visit = (id: string, sec: string) => {
    const it = m.items[id];
    if (!it) return;
    if (it.type === 'sec' || it.type === 'cell' || it.type === 'box') for (const p of it.paras) visit(p, sec);
    else if (it.type === 'para') { out.push([id, sec]); for (const x of it.runs) for (const k of x.ids ?? []) visit(k, sec); }
    else if (it.type === 'table') for (const c of [...it.boxes, ...it.cells]) visit(c, sec);
    else if (it.type === 'pic') for (const b of it.boxes) visit(b, sec);
  };
  const doc = m.doc ? m.items[m.doc] : undefined;
  if (doc?.type === 'doc') for (const s of doc.sections) visit(s, s);
  return out;
}

const HANGUL_SYLLABLES = '가나다라마바사아자차카타파하';
const HANGUL_JAMO = 'ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ';
const HANGUL_PHONETIC = ['일', '이', '삼', '사', '오', '육', '칠', '팔', '구', '십'];
const IDEOGRAPHS = '一二三四五六七八九十';
const fromCode = (first: number, count: number) => (n: number) => (n >= 1 && n <= count ? String.fromCodePoint(first + n - 1) : String(n));
const fromList = (list: string | string[]) => (n: number) => (n >= 1 && n <= list.length ? [...list][n - 1] : String(n));
const roman = (n: number) => {
  if (n < 1 || n > 3999) return String(n);
  let s = '';
  for (const [v, r] of [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']] as const) for (; n >= v; n -= v) s += r;
  return s;
};
const latin = (n: number) => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s || String(n); };
const circledDigit = (n: number) => (n >= 1 && n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : n <= 35 ? String.fromCodePoint(0x3251 + n - 21) : n <= 50 ? String.fromCodePoint(0x32b1 + n - 36) : String(n));
/** A number in a number format of Hangul. A format it does not know, or a number past the end of a list (such as 가 to 하), is written in digits. */
const NUMBER_FORMATS: Record<string, (n: number) => string> = {
  DIGIT: String,
  CIRCLED_DIGIT: circledDigit,
  ROMAN_CAPITAL: roman,
  ROMAN_SMALL: (n) => roman(n).toLowerCase(),
  LATIN_CAPITAL: latin,
  LATIN_SMALL: (n) => latin(n).toLowerCase(),
  CIRCLED_LATIN_CAPITAL: fromCode(0x24b6, 26),
  CIRCLED_LATIN_SMALL: fromCode(0x24d0, 26),
  HANGUL_SYLLABLE: fromList(HANGUL_SYLLABLES),
  CIRCLED_HANGUL_SYLLABLE: fromCode(0x326e, 14),
  HANGUL_JAMO: fromList(HANGUL_JAMO),
  CIRCLED_HANGUL_JAMO: fromCode(0x3260, 14),
  HANGUL_PHONETIC: fromList(HANGUL_PHONETIC),
  IDEOGRAPH: fromList(IDEOGRAPHS),
  CIRCLED_IDEOGRAPH: fromCode(0x3280, 10),
};
export const numberText = (format: string, n: number) => (NUMBER_FORMATS[format] ?? String)(n);

/**
 * The number or bullet in front of each numbered paragraph, such as "1." or "가)", as Hangul shows it. The numbers
 * are counted in document order for each numbering: a paragraph at a level takes the next number of that level and
 * starts the deeper levels again from their first number. A paragraph of the outline uses the numbering of its
 * section. Works loaded before the screen drew numbers have no paragraph looks, so nothing is numbered.
 */
export function paraNumbers(m: Model): Map<string, string> {
  const out = new Map<string, string>();
  const doc = m.doc ? m.items[m.doc] : undefined;
  if (doc?.type !== 'doc' || !doc.paraLooks) return out;
  const counters = new Map<string, Array<number | undefined>>();
  for (const [pid, sid] of parasInOrder(m)) {
    const p = m.items[pid];
    const hd = p?.type === 'para' ? doc.paraLooks[p.paraPr]?.hd : undefined;
    if (!hd) continue;
    const [kind, ref, level] = hd;
    if (kind === 'b') {
      const c = doc.bullets?.[ref];
      if (c) out.set(pid, c);
      continue;
    }
    const sec = m.items[sid];
    const id = kind === 'o' ? (sec?.type === 'sec' ? sec.outline : undefined) : ref;
    const levels = id === undefined ? undefined : doc.numberings?.[id];
    if (!levels?.[level]) continue;
    const key = `${kind}:${id}`;
    const now = counters.get(key) ?? [];
    const first = (k: number) => levels[k]?.[2] ?? 1;
    now[level] = now[level] === undefined ? first(level) : now[level]! + 1;
    now.length = level + 1;
    counters.set(key, now);
    const text = levels[level][1].replace(/\^(10|[1-9])/g, (_, k: string) => { const i = Number(k) - 1; return numberText(levels[i]?.[0] ?? 'DIGIT', now[i] ?? first(i)); });
    if (text) out.set(pid, text);
  }
  return out;
}

/** The generic family the screen falls back to for a font: serif for Myeongjo and Batang kinds, sans-serif for the rest. */
export function fontKind(name: string): 'serif' | 'sans-serif' {
  if (/sans|고딕|돋움|굴림|gothic|dotum|gulim|malgun|맑은|arial|helvetica|헤드라인|견고딕/i.test(name)) return 'sans-serif';
  return /명조|바탕|궁서|serif|batang|myeongjo|myungjo|gungsuh|times|roman|mincho|georgia|garamond|song|ming/i.test(name) ? 'serif' : 'sans-serif';
}

/** Names people use for the kinds of objects. */
export const OBJECT_NAMES: Record<string, string> = {
  table: 'table', picture: 'picture', secPr: 'section settings', colPr: 'column settings', header: 'header', footer: 'footer',
  footNote: 'footnote', endNote: 'endnote', fieldBegin: 'field start', fieldEnd: 'field end', bookmark: 'bookmark',
  pageNum: 'page number', autoNum: 'number', newNum: 'new number', pageNumCtrl: 'page number setting', pageHiding: 'page hiding',
  indexmark: 'index mark', equation: 'equation', rect: 'rectangle', ellipse: 'ellipse', line: 'line', arc: 'arc',
  polygon: 'polygon', curve: 'curve', connectLine: 'connector', container: 'group of shapes', textart: 'text art',
  ole: 'embedded object', chart: 'chart', video: 'video', compose: 'composed characters', dutmal: 'dutmal', btn: 'button',
  checkBtn: 'check box', radioBtn: 'radio button', comboBox: 'combo box', edit: 'input field', listBox: 'list box',
  scrollBar: 'scroll bar', caption: 'caption', textbox: 'text box', ctrl: 'control',
};
export const objectName = (o: string) => OBJECT_NAMES[o] ?? o;
