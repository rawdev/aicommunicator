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
