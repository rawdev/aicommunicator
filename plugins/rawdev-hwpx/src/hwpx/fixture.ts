// The test file and small helpers for the tests of the reader, the writer and the checker.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Model, ParaItem } from './model.ts';
import { openPackage, readModel } from './read.ts';
import { withAttr } from './xml.ts';
import { entryData, readZip, writeZip } from './zip.ts';

export const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/sample.hwpx');
export const fixtureBytes = () => new Uint8Array(fs.readFileSync(FIXTURE));

export function load(bytes: Uint8Array = fixtureBytes()) {
  const pkg = openPackage(bytes);
  return { bytes, pkg, model: readModel(pkg, { file: 'file-1', name: 'sample.hwpx' }) };
}

/** Every entry of the ZIP with its uncompressed bytes. */
export function entries(bytes: Uint8Array): Map<string, Uint8Array> {
  const zip = readZip(bytes);
  return new Map(zip.entries.map((e) => [e.name, entryData(zip, e)]));
}

/** The paragraph whose text starts with this. */
export function paraWith(m: Model, start: string): [string, ParaItem] {
  for (const [id, it] of Object.entries(m.items)) if (it.type === 'para' && it.runs.map((x) => x.t ?? '').join('').startsWith(start)) return [id, it];
  throw new Error(`no paragraph starts with ${start}`);
}

export const textOf = (p: ParaItem) => p.runs.map((x) => x.t ?? '').join('');

/**
 * The test file with pageBreak="1" on the paragraphs whose text (in the section part) starts with one of these.
 * Every other byte of the parts stays.
 */
export function withPageBreaks(starts: string[], bytes = fixtureBytes()): Uint8Array {
  const zip = readZip(bytes);
  const changed = new Map<string, Uint8Array>();
  for (const e of zip.entries) {
    if (!/^Contents\/section\d+\.xml$/.test(e.name)) continue;
    let text = new TextDecoder().decode(entryData(zip, e));
    for (const start of starts) {
      const at = text.indexOf(`>${start}`);
      if (at < 0) continue;
      const p = text.lastIndexOf('<hp:p ', at);
      const end = text.indexOf('>', p);
      text = text.slice(0, p) + text.slice(p, end).replace('pageBreak="0"', 'pageBreak="1"') + text.slice(end);
    }
    changed.set(e.name, new TextEncoder().encode(text));
  }
  return writeZip(zip, changed);
}

/** Two border fills for the test file: a dark fill with four kinds of lines, and a gradation with a line kind the screen does not know. */
export const LOOK_FILLS = '<hh:borderFill id="4" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>'
  + '<hh:leftBorder type="NONE" width="0.1 mm" color="#000000"/><hh:rightBorder type="DOT" width="0.12 mm" color="#ff0000"/><hh:topBorder type="LONG_DASH" width="0.4 mm" color="#2D629C"/><hh:bottomBorder type="DOUBLE_SLIM" width="0.7 mm" color="#000000"/>'
  + '<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/><hc:fillBrush><hc:winBrush faceColor="#1F3864" hatchColor="#000000" alpha="0"/></hc:fillBrush></hh:borderFill>'
  + '<hh:borderFill id="5" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>'
  + '<hh:leftBorder type="ZIGZAG" width="0.5 mm" color="#000000"/><hh:rightBorder type="NONE" width="0.1 mm" color="#000000"/><hh:topBorder type="NONE" width="0.1 mm" color="#000000"/><hh:bottomBorder type="NONE" width="0.1 mm" color="#000000"/>'
  + '<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/><hc:fillBrush><hc:gradation type="LINEAR" angle="90" centerX="0" centerY="0" step="255" colorNum="2" stepCenter="50" alpha="0"><hc:color value="#FFFFFF"/><hc:color value="#000000"/></hc:gradation></hc:fillBrush></hh:borderFill>';

/**
 * The test file with the two border fills of LOOK_FILLS in header.xml, and attributes changed on the cells (hp:tc)
 * and their text lists (hp:subList) whose text starts with the given one. Every other byte of the parts stays.
 */
export interface CellLookEdit { start: string; tc?: Record<string, string>; subList?: Record<string, string>; margin?: string }
export function withCellLooks(cells: CellLookEdit[], bytes = fixtureBytes()): Uint8Array {
  const zip = readZip(bytes);
  const changed = new Map<string, Uint8Array>();
  const head = new TextDecoder().decode(entryData(zip, zip.entries.find((e) => e.name === 'Contents/header.xml')!));
  changed.set('Contents/header.xml', new TextEncoder().encode(head.replace('<hh:borderFills itemCnt="3">', '<hh:borderFills itemCnt="5">').replace('</hh:borderFills>', `${LOOK_FILLS}</hh:borderFills>`)));
  const part = zip.entries.find((e) => e.name === 'Contents/section0.xml')!;
  let text = new TextDecoder().decode(entryData(zip, part));
  for (const c of cells) {
    const at = text.indexOf(`>${c.start}`);
    if (at < 0) throw new Error(`no cell starts with ${c.start}`);
    const tc = text.lastIndexOf('<hp:tc ', at);
    const sub = text.indexOf('<hp:subList ', tc);
    const edit = (from: number, attrs: Record<string, string> = {}) => {
      const end = text.indexOf('>', from) + 1;
      let tag = text.slice(from, end);
      for (const [k, v] of Object.entries(attrs)) tag = withAttr(tag, k, v);
      text = text.slice(0, from) + tag + text.slice(end);
    };
    edit(sub, c.subList);
    edit(tc, c.tc);
    if (c.margin) {
      const m = text.indexOf('<hp:cellMargin ', tc);
      text = text.slice(0, m) + `<hp:cellMargin ${c.margin}/>` + text.slice(text.indexOf('>', m) + 1);
    }
  }
  changed.set(part.name, new TextEncoder().encode(text));
  return writeZip(zip, changed);
}

/** For withCellLooks: a dark cell, and a vertical cell with its own margins. */
export const LOOKS: CellLookEdit[] = [
  { start: '칸 0-0', tc: { borderFillIDRef: '4' } },
  { start: '칸 1-2', tc: { borderFillIDRef: '5', hasMargin: '1' }, subList: { textDirection: 'VERTICAL', vertAlign: 'BOTTOM' }, margin: 'left="100" right="200" top="300" bottom="400"' },
];

/** A paragraph format for withParaLooks: the HwpUnitChar case holds HWP units, the default the same doubled. */
const paraPr = (id: string, align: string, heading: string, margin: number[], line: [string, number], inSwitch = true) => {
  const body = (k: number) => `<hh:margin>${['intent', 'left', 'right', 'prev', 'next'].map((n, i) => `<hc:${n} value="${margin[i] * k}" unit="HWPUNIT"/>`).join('')}</hh:margin><hh:lineSpacing type="${line[0]}" value="${line[0] === 'PERCENT' ? line[1] : line[1] * k}" unit="HWPUNIT"/>`;
  const sizes = inSwitch ? `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">${body(1)}</hp:case><hp:default>${body(2)}</hp:default></hp:switch>` : body(2);
  return `<hh:paraPr id="${id}" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0" textDir="LTR"><hh:align horizontal="${align}" vertical="BASELINE"/>${heading}`
    + `<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="BREAK_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/><hh:autoSpacing eAsianEng="0" eAsianNum="0"/>${sizes}`
    + '<hh:border borderFillIDRef="2" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/></hh:paraPr>';
};
const charPr = (id: string, attrs: string, font: string, ratio: number, spacing: number, extra: string) => `<hh:charPr id="${id}" height="1000" textColor="#000000" ${attrs} useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="2">`
  + `<hh:fontRef hangul="${font}" latin="${font}" hanja="1" japanese="1" other="1" symbol="1" user="1"/><hh:ratio hangul="${ratio}" latin="${ratio}" hanja="100" japanese="100" other="100" symbol="100" user="100"/>`
  + `<hh:spacing hangul="${spacing}" latin="${spacing}" hanja="0" japanese="0" other="0" symbol="0" user="0"/><hh:relSz hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>`
  + `<hh:offset hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>${extra}<hh:underline type="NONE" shape="SOLID" color="#000000"/><hh:strikeout shape="NONE" color="#000000"/><hh:outline type="NONE"/><hh:shadow type="NONE" color="#C0C0C0" offsetX="10" offsetY="10"/></hh:charPr>`;
const paraHead = (level: number, format: string, start: number, text: string) => `<hh:paraHead start="${start}" level="${level}" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="${format}" charPrIDRef="4294967295" checkable="0">${text}</hh:paraHead>`;
const font = (id: string, face: string, subst = '') => `<hh:font id="${id}" face="${face}" type="TTF" isEmbedded="0">${subst ? `<hh:substFont face="${subst}" type="TTF" isEmbedded="0" binaryItemIDRef=""/>` : ''}<hh:typeInfo familyType="FCAT_MYUNGJO" weight="6" proportion="4" contrast="0" strokeVariation="1" armStyle="1" letterform="1" midline="1" xHeight="1"/></hh:font>`;

/**
 * What withParaLooks adds to header.xml: paragraph formats 20 to 24 (centered with margins, a hanging indent and
 * spacing; distributed, numbered at level 1 with a fixed line; numbered at level 2 with a line of at least; a bullet
 * with a margin outside a switch; the outline at level 2), numbering 2 with two levels, bullet 1, a Hangul font
 * "휴먼명조" (with the substitute "한컴바탕") and a Latin font "Times New Roman" as font 2, and character formats 12 (font
 * 2, spacing -5, width 90, a yellow highlight, superscript) and 13 (subscript).
 */
export const PARA_LOOK_HEADER: Array<[string, string]> = [
  ['<hh:fontface lang="HANGUL" fontCnt="2">', `<hh:fontface lang="HANGUL" fontCnt="3">${font('2', '휴먼명조', '한컴바탕')}`],
  ['<hh:fontface lang="LATIN" fontCnt="2">', `<hh:fontface lang="LATIN" fontCnt="3">${font('2', 'Times New Roman')}`],
  ['<hh:numberings itemCnt="1">', `<hh:numberings itemCnt="2"><hh:numbering id="2" start="0">${paraHead(1, 'DIGIT', 1, '^1.')}${paraHead(2, 'HANGUL_SYLLABLE', 3, '^1-^2)')}</hh:numbering>`],
  ['</hh:numberings>', '</hh:numberings><hh:bullets itemCnt="1"><hh:bullet id="1" char="●" useImage="0"><hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0"/></hh:bullet></hh:bullets>'],
  ['<hh:paraProperties itemCnt="20">', '<hh:paraProperties itemCnt="25">'],
  ['</hh:paraProperties>', [
    paraPr('20', 'CENTER', '<hh:heading type="NONE" idRef="0" level="0"/>', [-700, 1000, 500, 400, 200], ['PERCENT', 200]),
    paraPr('21', 'DISTRIBUTE', '<hh:heading type="NUMBER" idRef="2" level="0"/>', [0, 0, 0, 0, 0], ['FIXED', 2000]),
    paraPr('22', 'DISTRIBUTE_SPACE', '<hh:heading type="NUMBER" idRef="2" level="1"/>', [300, 0, 0, 0, 0], ['AT_LEAST', 1500]),
    paraPr('23', 'RIGHT', '<hh:heading type="BULLET" idRef="1" level="0"/>', [0, 1000, 0, 0, 0], ['PERCENT', 130], false),
    paraPr('24', 'LEFT', '<hh:heading type="OUTLINE" idRef="0" level="1"/>', [0, 0, 0, 0, 0], ['BETWEEN_LINES', 600]),
  ].join('') + '</hh:paraProperties>'],
  ['<hh:charProperties itemCnt="12">', '<hh:charProperties itemCnt="14">'],
  ['</hh:charProperties>', `${charPr('12', 'shadeColor="#FFFF00"', '2', 90, -5, '<hh:supscript/>')}${charPr('13', 'shadeColor="none"', '0', 100, 0, '<hh:subscript/>')}</hh:charProperties>`],
];

/** For withParaLooks: which paragraph takes which format, by the start of its text. */
export interface ParaLookEdit { start: string; paraPr?: string; charPr?: string }
export const PARA_LOOKS: ParaLookEdit[] = [
  { start: '첫 문단', paraPr: '21' },
  { start: '특수 문자', paraPr: '22' },
  { start: '탭', paraPr: '22' },
  { start: '칸 0-1', paraPr: '23' },
  { start: '칸 1-0', charPr: '13' },
  { start: '각주가 달린', paraPr: '21' },
  { start: '마지막', paraPr: '22' },
  { start: '둘째 구역', paraPr: '24' },
  { start: 'Second section', paraPr: '20', charPr: '12' },
];

/**
 * The test file with the formats of PARA_LOOK_HEADER in header.xml, and the paragraphs (and the run of their text)
 * whose text starts with the given one set to the given paragraph and character formats. Every other byte stays.
 */
export function withParaLooks(edits: ParaLookEdit[] = PARA_LOOKS, bytes = fixtureBytes()): Uint8Array {
  const zip = readZip(bytes);
  const changed = new Map<string, Uint8Array>();
  let head = new TextDecoder().decode(entryData(zip, zip.entries.find((e) => e.name === 'Contents/header.xml')!));
  for (const [from, to] of PARA_LOOK_HEADER) {
    if (head.split(from).length !== 2) throw new Error(`header.xml does not have ${from} once`);
    head = head.replace(from, () => to);
  }
  changed.set('Contents/header.xml', new TextEncoder().encode(head));
  const left = new Set(edits);
  for (const e of zip.entries) {
    if (!/^Contents\/section\d+\.xml$/.test(e.name)) continue;
    let text = new TextDecoder().decode(entryData(zip, e));
    for (const edit of edits) {
      const at = text.indexOf(`>${edit.start}`);
      if (at < 0) continue;
      left.delete(edit);
      const set = (tag: string, attr: string, value: string | undefined) => {
        if (value === undefined) return;
        const from = text.lastIndexOf(tag, at);
        const end = text.indexOf('>', from) + 1;
        text = text.slice(0, from) + withAttr(text.slice(from, end), attr, value) + text.slice(end);
      };
      set('<hp:run ', 'charPrIDRef', edit.charPr);
      set('<hp:p ', 'paraPrIDRef', edit.paraPr);
    }
    changed.set(e.name, new TextEncoder().encode(text));
  }
  if (left.size) throw new Error(`no paragraph starts with ${[...left].map((x) => x.start).join(', ')}`);
  return writeZip(zip, changed);
}

/** The text height of the body of a page of the test file: A4 less its margins, header and footer (read.ts bodyHeight). */
export const FIXTURE_BODY = 65762;
/** An empty paragraph as Hangul writes it: a run with only its character format, and one line. */
const emptyPara = (pos: number) => '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"/>'
  + `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${pos}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray></hp:p>`;

/**
 * The test file laid out as Hangul does it, with `empties` empty paragraphs put in the first section before the
 * paragraph whose text starts with `before`. The lines of the paragraphs of the section get the places Hangul gives
 * them: each line below the one before (its height and its spacing), and at the top of the next page (0) when it does
 * not fit on the page. A paragraph whose lines go over a page end is cut. The footnote paragraph, which has no line
 * layout in the test file, gets one line. With floatRow the table floats below the line of its paragraph (treatAsChar
 * 0) with rows of that height, and when its rows do not fit below that line Hangul cuts it after the last row that
 * fits: hp:sz then holds the part on the page, and the next paragraph starts below the rest on the next page.
 */
export function withLayout(empties: number, before: string, bytes = fixtureBytes(), floatRow = 0): Uint8Array {
  const zip = readZip(bytes);
  const e = zip.entries.find((x) => x.name === 'Contents/section0.xml')!;
  const text = new TextDecoder().decode(entryData(zip, e));
  // the paragraphs of the section, not those inside tables and notes
  const top: Array<[number, number]> = [];
  const tag = /<hp:p [^>]*>|<\/hp:p>/g;
  let depth = 0;
  let from = 0;
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    if (m[0] !== '</hp:p>') { if (depth === 0) from = m.index; depth += 1; } else { depth -= 1; if (depth === 0) top.push([from, m.index + m[0].length]); }
  }
  const head = text.slice(0, top[0][0]);
  const tail = text.slice(top[top.length - 1][1]);
  const paras = top.map(([a, b]) => text.slice(a, b));
  const at = paras.findIndex((p) => p.includes(`<hp:t>${before}`));
  if (at < 0) throw new Error(`no paragraph starts with ${before}`);
  paras.splice(at, 0, ...Array.from({ length: empties }, () => emptyPara(0)));
  let pos = 0;
  const out = paras.map((q, k) => {
    const floats = floatRow > 0 && q.includes('<hp:tbl ');
    const p = !floats ? q : q.replace('treatAsChar="1"', 'treatAsChar="0"').replace(/<hp:cellSz width="(\d+)" height="\d+"\/>/g, `<hp:cellSz width="$1" height="${floatRow}"/>`)
      .replace(/(<hp:lineseg [^>]*)vertsize="5764" textheight="5764" baseline="4899"/, '$1vertsize="1000" textheight="1000" baseline="850"');
    const own = /<hp:linesegarray>((?:(?!<hp:linesegarray>)[\s\S])*?)<\/hp:linesegarray><\/hp:p>$/.exec(p);
    const body = own ? own[1] : '<hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/>';
    const lines = body.replace(/<hp:lineseg [^>]*\/>/g, (line) => {
      const size = Number(/vertsize="(\d+)"/.exec(line)![1]);
      const spacing = Number(/spacing="(\d+)"/.exec(line)![1]);
      if (k > 0 && pos + size > FIXTURE_BODY) pos = 0;
      const placed = line.replace(/vertpos="\d+"/, `vertpos="${pos}"`);
      pos += size + spacing;
      return placed;
    });
    let done = own ? p.slice(0, own.index) + `<hp:linesegarray>${lines}</hp:linesegarray></hp:p>` : `${p.slice(0, -'</hp:p>'.length)}<hp:linesegarray>${lines}</hp:linesegarray></hp:p>`;
    if (floats) {
      const from = Number(/vertpos="(\d+)"/.exec(lines)![1]);
      const rows = 3 * floatRow;
      const part = rows <= FIXTURE_BODY - from ? rows : Math.floor((FIXTURE_BODY - from) / floatRow) * floatRow;
      done = done.replace(/(<hp:sz width="42520" widthRelTo="ABSOLUTE" height=")\d+"/, `$1${part}"`);
      pos = part < rows ? rows - part : Math.max(pos, from + rows);
    }
    return done;
  });
  return writeZip(zip, new Map([[e.name, new TextEncoder().encode(head + out.join('') + tail)]]));
}
