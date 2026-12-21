// Reading and writing the ZIP container of an HWPX file. fflate does the compression. The entries the
// writer does not change are copied as they were in the original file: local header, compressed bytes and
// data descriptor, so they stay the same byte for byte.
import { deflateSync, inflateSync } from 'fflate';

export interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  crc: number;
  csize: number;
  usize: number;
  /** Where the local header starts. */
  localStart: number;
  dataStart: number;
  dataEnd: number;
  /** After the data descriptor, when there is one. */
  blockEnd: number;
  /** The central directory record, as written. */
  central: Uint8Array;
}

export interface Zip {
  bytes: Uint8Array;
  /** In the order of the central directory. */
  entries: ZipEntry[];
  comment: Uint8Array;
}

export class ZipError extends Error {}

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
const put16 = (b: Uint8Array, at: number, v: number) => { b[at] = v & 0xff; b[at + 1] = (v >>> 8) & 0xff; };
const put32 = (b: Uint8Array, at: number, v: number) => { b[at] = v & 0xff; b[at + 1] = (v >>> 8) & 0xff; b[at + 2] = (v >>> 16) & 0xff; b[at + 3] = (v >>> 24) & 0xff; };

let table: Uint32Array | null = null;
export function crc32(data: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) c = table[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Marked pure so that a bundle that does not use them leaves them out: the logic uses the XML reader and writer
// (read.ts, write.ts) but not the ZIP, and its runner has no TextDecoder
const decoder = /* @__PURE__ */ new TextDecoder();
const encoder = /* @__PURE__ */ new TextEncoder();

/** Reads the central directory and finds where each entry lies. Throws ZipError for what it cannot read, such as ZIP64. */
export function readZip(bytes: Uint8Array): Zip {
  if (bytes.length < 22) throw new ZipError('The file is too short to be a ZIP file');
  let eocd = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at -= 1) {
    if (u32(bytes, at) === 0x06054b50 && at + 22 + u16(bytes, at + 20) <= bytes.length) { eocd = at; break; }
  }
  if (eocd < 0) throw new ZipError('The file is not a ZIP file (no end of central directory)');
  const count = u16(bytes, eocd + 10);
  const cdSize = u32(bytes, eocd + 12);
  const cdStart = u32(bytes, eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdStart === 0xffffffff) throw new ZipError('ZIP64 files are not supported');
  if (cdStart + cdSize > eocd) throw new ZipError('The central directory of the ZIP file is broken');
  const entries: ZipEntry[] = [];
  let at = cdStart;
  for (let k = 0; k < count; k += 1) {
    if (u32(bytes, at) !== 0x02014b50) throw new ZipError(`Entry ${k + 1} of the central directory is broken`);
    const flags = u16(bytes, at + 8);
    const method = u16(bytes, at + 10);
    const crc = u32(bytes, at + 16);
    const csize = u32(bytes, at + 20);
    const usize = u32(bytes, at + 24);
    const nameLen = u16(bytes, at + 28);
    const extraLen = u16(bytes, at + 30);
    const commentLen = u16(bytes, at + 32);
    const localStart = u32(bytes, at + 42);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    if (csize === 0xffffffff || usize === 0xffffffff || localStart === 0xffffffff) throw new ZipError(`${name} is a ZIP64 entry, which is not supported`);
    if (u32(bytes, localStart) !== 0x04034b50) throw new ZipError(`The local header of ${name} is broken`);
    const dataStart = localStart + 30 + u16(bytes, localStart + 26) + u16(bytes, localStart + 28);
    const dataEnd = dataStart + csize;
    if (dataEnd > bytes.length) throw new ZipError(`${name} goes past the end of the file`);
    let blockEnd = dataEnd;
    if (flags & 8) blockEnd += u32(bytes, dataEnd) === 0x08074b50 ? 16 : 12;
    const end = at + 46 + nameLen + extraLen + commentLen;
    entries.push({ name, method, flags, crc, csize, usize, localStart, dataStart, dataEnd, blockEnd, central: bytes.slice(at, end) });
    at = end;
  }
  return { bytes, entries, comment: bytes.slice(eocd + 22, eocd + 22 + u16(bytes, eocd + 20)) };
}

/** The bytes of one entry, uncompressed. Checks the CRC. */
export function entryData(zip: Zip, e: ZipEntry): Uint8Array {
  const raw = zip.bytes.subarray(e.dataStart, e.dataEnd);
  let out: Uint8Array;
  if (e.method === 0) out = raw.slice();
  else if (e.method === 8) out = inflateSync(raw, { out: new Uint8Array(e.usize) });
  else throw new ZipError(`${e.name} uses compression method ${e.method}, which is not supported`);
  if (out.length !== e.usize) throw new ZipError(`${e.name} has ${out.length} bytes, but the ZIP file says ${e.usize}`);
  if (crc32(out) !== e.crc) throw new ZipError(`The CRC of ${e.name} does not match`);
  return out;
}

export const entryText = (zip: Zip, e: ZipEntry): string => new TextDecoder('utf-8', { fatal: true }).decode(entryData(zip, e));

/**
 * Writes a new ZIP file. Entries not in changed are copied as they are, in the order of the original file, except
 * that mimetype always comes first. An entry in changed gets new data: stored when the original was stored or it
 * is mimetype, compressed otherwise. Its time, name, attributes and comment stay. added are new entries, written
 * after the others and stored without compression (they are pictures, which are compressed already), with the time
 * and attributes of the last entry of the file.
 */
export function writeZip(zip: Zip, changed: Map<string, Uint8Array>, added: Array<[string, Uint8Array]> = []): Uint8Array {
  const parts: Uint8Array[] = [];
  let pos = 0;
  const offsets = new Map<ZipEntry, number>();
  const centrals = new Map<ZipEntry, Uint8Array>();
  const order = [...zip.entries].sort((a, b) => (a.name === 'mimetype' ? -1 : b.name === 'mimetype' ? 1 : a.localStart - b.localStart));
  const template = order[order.length - 1];
  const names = new Set(zip.entries.map((e) => e.name));
  const extra: ZipEntry[] = [];
  for (const [name, data] of added) {
    if (names.has(name) || !template) throw new ZipError(`${name} cannot be added: ${template ? 'the file has it already' : 'the file has no entry to copy'}`);
    names.add(name);
    const nameBytes = encoder.encode(name);
    // a central record like the template's with the new name, no extra field and no comment; writing it below fills in the rest
    const central = new Uint8Array(46 + nameBytes.length);
    central.set(template.central.subarray(0, 46), 0);
    put16(central, 30, 0);
    put16(central, 32, 0);
    central.set(nameBytes, 46);
    extra.push({ name, method: 0, flags: 0, crc: 0, csize: 0, usize: 0, localStart: -1, dataStart: -1, dataEnd: -1, blockEnd: -1, central });
    changed = new Map(changed).set(name, data);
  }
  for (const e of [...order, ...extra]) {
    offsets.set(e, pos);
    const data = changed.get(e.name);
    if (!data) {
      const block = zip.bytes.subarray(e.localStart, e.blockEnd);
      parts.push(block);
      pos += block.length;
      const c = e.central.slice();
      put32(c, 42, offsets.get(e)!);
      centrals.set(e, c);
      continue;
    }
    const method = e.method === 0 || e.name === 'mimetype' ? 0 : 8;
    const body = method === 0 ? data : deflateSync(data, { level: 6 });
    const crc = crc32(data);
    const nameBytes = encoder.encode(e.name);
    const flags = e.flags & ~0x8;
    const local = new Uint8Array(30 + nameBytes.length);
    put32(local, 0, 0x04034b50);
    put16(local, 4, u16(e.central, 6));
    put16(local, 6, flags);
    put16(local, 8, method);
    put16(local, 10, u16(e.central, 12));
    put16(local, 12, u16(e.central, 14));
    put32(local, 14, crc);
    put32(local, 18, body.length);
    put32(local, 22, data.length);
    put16(local, 26, nameBytes.length);
    put16(local, 28, 0);
    local.set(nameBytes, 30);
    parts.push(local, body);
    pos += local.length + body.length;
    const commentLen = u16(e.central, 32);
    const comment = e.central.subarray(e.central.length - commentLen);
    const c = new Uint8Array(46 + nameBytes.length + comment.length);
    c.set(e.central.subarray(0, 46), 0);
    put16(c, 8, flags);
    put16(c, 10, method);
    put32(c, 16, crc);
    put32(c, 20, body.length);
    put32(c, 24, data.length);
    put16(c, 28, nameBytes.length);
    put16(c, 30, 0);
    put32(c, 42, offsets.get(e)!);
    c.set(nameBytes, 46);
    c.set(comment, 46 + nameBytes.length);
    centrals.set(e, c);
  }
  const cdStart = pos;
  const all = [...zip.entries, ...extra];
  for (const e of all) { const c = centrals.get(e)!; parts.push(c); pos += c.length; }
  const end = new Uint8Array(22 + zip.comment.length);
  put32(end, 0, 0x06054b50);
  put16(end, 8, all.length);
  put16(end, 10, all.length);
  put32(end, 12, pos - cdStart);
  put32(end, 16, cdStart);
  put16(end, 20, zip.comment.length);
  end.set(zip.comment, 22);
  parts.push(end);
  pos += end.length;
  const out = new Uint8Array(pos);
  let k = 0;
  for (const p of parts) { out.set(p, k); k += p.length; }
  return out;
}
