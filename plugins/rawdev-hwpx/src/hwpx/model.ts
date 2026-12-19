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

/** Where an item comes from in the original file: the part (file in the ZIP) and the element path in it. */
export interface Src {
  part: string;
  path: string;
}

export interface StyleInfo { name: string; eng: string; kind: string; paraPr: string; charPr: string }
export interface ParaFmt { align: string; heading: string }
export interface BinInfo { href: string; type: string }
/** One border line: its kind as Hangul names it (SOLID, DASH, DOUBLE_SLIM and others), its width in mm and its color. */
export type BorderLine = [string, number, string];
/**
 * How a border fill (borderFill in header.xml) looks, for the screen: the fill color and the left, right, top and
 * bottom lines. A line Hangul does not draw (NONE) is left out, and so is a fill without one color.
 */
export interface BorderFill { fill?: string; l?: BorderLine; r?: BorderLine; t?: BorderLine; b?: BorderLine }
export const BORDER_SIDES = ['l', 'r', 't', 'b'] as const;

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
}
export interface SecItem { type: 'sec'; src: Src; paras: string[] }
/**
 * pageBreak: the paragraph starts a new page (pageBreak="1" in the file). Only paragraphs of a section have it, and
 * only when it is set; page.break sets it to false to take a break away.
 */
export interface ParaItem { type: 'para'; in: string; src: Src | null; paraPr: string; style: string; runs: Piece[]; pageBreak?: boolean }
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
/** width and height are in HWP units (7200 in an inch). */
export interface PicItem { type: 'pic'; in: string; src: Src; bin: string; width: number; height: number; boxes: string[] }
export interface OutputItem { type: 'output'; file: string; name: string }

export type Item = DocItem | SecItem | ParaItem | TableItem | CellItem | BoxItem | PicItem | OutputItem;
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
