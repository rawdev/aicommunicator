const CRC = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let bit = 0; bit < 8; bit += 1) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  return c;
});

async function crc32(blob) {
  let sum = -1;
  for await (const chunk of blob.stream()) for (const byte of chunk) sum = CRC[(sum ^ byte) & 255] ^ (sum >>> 8);
  return (sum ^ -1) >>> 0;
}

/** Store ZIP. Image and video input are already compressed, so keep their original bytes. */
export async function zipInputs(entries, maxBytes, report = () => true) {
  if (entries.length > 65535 || entries.reduce((sum, { blob }) => sum + blob.size, 0) > Math.min(maxBytes, 0xffffffff)) throw new Error('The ZIP exceeds the AIC file size limit.');
  const enc = new TextEncoder();
  const locals = [], central = [];
  let offset = 0, centralSize = 0;
  for (const [index, { name, blob }] of entries.entries()) {
    if (report(index, entries.length) === false) return null;
    const bytes = enc.encode(name);
    const crc = await crc32(blob);
    const local = new Uint8Array(30 + bytes.length);
    const directory = new Uint8Array(46 + bytes.length);
    const l = new DataView(local.buffer), c = new DataView(directory.buffer);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x800, true);
    l.setUint16(12, 33, true); l.setUint32(14, crc, true); l.setUint32(18, blob.size, true);
    l.setUint32(22, blob.size, true); l.setUint16(26, bytes.length, true);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x800, true);
    c.setUint16(14, 33, true); c.setUint32(16, crc, true); c.setUint32(20, blob.size, true);
    c.setUint32(24, blob.size, true); c.setUint16(28, bytes.length, true); c.setUint32(42, offset, true);
    local.set(bytes, 30); directory.set(bytes, 46);
    locals.push(local, blob); central.push(directory);
    offset += local.length + blob.size; centralSize += directory.length;
  }
  if (report(entries.length, entries.length) === false) return null;
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
  e.setUint32(12, centralSize, true); e.setUint32(16, offset, true);
  if (offset + centralSize + 22 > Math.min(maxBytes, 0xffffffff)) throw new Error('The ZIP exceeds the AIC file size limit.');
  return new Blob([...locals, ...central, e.buffer], { type: 'application/zip' });
}
