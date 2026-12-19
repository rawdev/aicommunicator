// The test file and small helpers for the tests of the reader, the writer and the checker.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Model, ParaItem } from './model.ts';
import { openPackage, readModel } from './read.ts';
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
