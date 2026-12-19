// The test file and small helpers for the tests of the reader, the writer and the checker.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Model, ParaItem } from './model.ts';
import { openPackage, readModel } from './read.ts';
import { entryData, readZip } from './zip.ts';

export const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/sample.hwpx');
export const fixtureBytes = () => new Uint8Array(fs.readFileSync(FIXTURE));

export function load(bytes = fixtureBytes()) {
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
