// mp4 파일을 읽고 쓰는 작은 도구(docs/ko/plugins/video.md 10절, 13절). 화면이 완성 mp4 를 만들 때 원본의 표본 목록을 읽고(mp4Open, mp4ReadSamples)
// 다 만든 영상과 소리를 한 파일로 묶는다(mp4Muxer). 라이브러리를 들이지 않고 여기에 둔다.
// - 읽기는 Blob.slice 로 필요한 곳만 읽는다. 큰 원본도 통째로 메모리에 올리지 않는다(moov 와 읽는 표본만 올린다).
// - 쓰기는 moov 를 mdat 앞에 둔다(바로 재생할 수 있게). 표본 바이트는 Blob 조각으로 모아 큰 ArrayBuffer 하나를 만들지 않는다.
// 이 파일은 타입 없는 보통 JavaScript 다. build.mjs 가 아래 "mp4:begin" 과 "mp4:end" 사이를 화면 파일의 같은 표시 사이에 넣고, 시험(mp4.test.ts)이
// node 에서 이 파일을 바로 부른다(node 22 의 Blob 을 쓴다). 브라우저와 node 에 다 있는 것(Blob, Uint8Array, TextEncoder)만 쓴다.

// mp4:begin
/** moov 가 이보다 크면 읽지 않는다(몇 시간짜리 원본의 moov 도 수십 MB 다). */
const MP4_MAX_MOOV = 256 * 1024 * 1024;
/** 표본을 한 번에 읽는 가장 큰 바이트. 가까이 붙은 표본은 이만큼까지 한 번에 읽는다. */
const MP4_READ_SPAN = 4 * 1024 * 1024;
/** mdat 의 바이트를 이만큼 모으면 Blob 하나로 묶는다(브라우저가 큰 Blob 을 디스크에 둘 수 있게). */
const MP4_PART = 8 * 1024 * 1024;

const mp4U16 = (u, i) => (u[i] << 8) | u[i + 1];
const mp4U32 = (u, i) => u[i] * 16777216 + ((u[i + 1] << 16) | (u[i + 2] << 8) | u[i + 3]);
const mp4S32 = (u, i) => (u[i] << 24) | (u[i + 1] << 16) | (u[i + 2] << 8) | u[i + 3];
const mp4U64 = (u, i) => mp4U32(u, i) * 4294967296 + mp4U32(u, i + 4);
const mp4S64 = (u, i) => mp4S32(u, i) * 4294967296 + mp4U32(u, i + 4);
const mp4Fourcc = (u, i) => String.fromCharCode(u[i], u[i + 1], u[i + 2], u[i + 3]);
const mp4Hex = (n) => n.toString(16).padStart(2, '0');

async function mp4Slice(blob, a, b) {
  return new Uint8Array(await blob.slice(a, b).arrayBuffer());
}

/** 상자 안의 상자들. 망가진 상자를 만나면 거기서 멈춘다. */
function mp4Kids(u, from, to) {
  const out = [];
  let at = from;
  while (at + 8 <= to) {
    let size = mp4U32(u, at);
    const type = mp4Fourcc(u, at + 4);
    let head = 8;
    if (size === 1) {
      if (at + 16 > to) break;
      size = mp4U64(u, at + 8);
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) break;
    out.push({ type, at, body: at + head, end: at + size });
    at += size;
  }
  return out;
}
const mp4Find = (u, box, type) => (box ? mp4Kids(u, box.body, box.end).find((b) => b.type === type) ?? null : null);
const mp4All = (u, box, type) => (box ? mp4Kids(u, box.body, box.end).filter((b) => b.type === type) : []);

/** 파일 맨 위의 상자들을 차례로 읽어 moov 를 찾는다. 상자마다 머리 16바이트만 읽는다. */
async function mp4TopBoxes(blob) {
  const out = [];
  let at = 0;
  while (at + 8 <= blob.size && out.length < 100000) {
    const h = await mp4Slice(blob, at, Math.min(blob.size, at + 16));
    let size = mp4U32(h, 0);
    const type = mp4Fourcc(h, 4);
    let head = 8;
    if (size === 1) {
      if (h.length < 16) break;
      size = mp4U64(h, 8);
      head = 16;
    } else if (size === 0) size = blob.size - at;
    if (size < head) break;
    out.push({ type, at, head, size });
    if (type === 'moov') break;
    at += size;
  }
  return out;
}

/** 소리의 AudioSpecificConfig 에서 object type(5비트, 31 이면 6비트 더). */
function mp4AacObjectType(asc) {
  if (!asc || !asc.length) return 2;
  const t = asc[0] >> 3;
  return t === 31 && asc.length > 1 ? 32 + (((asc[0] & 7) << 3) | (asc[1] >> 5)) : t;
}

/** esds 에서 objectTypeIndication 과 DecoderSpecificInfo 를 꺼낸다. */
function mp4Esds(u, box) {
  let at = box.body + 4;
  const end = box.end;
  const len = () => {
    let n = 0;
    for (let k = 0; k < 4 && at < end; k += 1) {
      const b = u[at];
      at += 1;
      n = (n << 7) | (b & 0x7f);
      if (!(b & 0x80)) break;
    }
    return n;
  };
  let oti = null;
  let dsi = null;
  while (at < end) {
    const tag = u[at];
    at += 1;
    const n = len();
    const stop = Math.min(end, at + n);
    if (tag === 3) {
      const flags = u[at + 2];
      at += 3;
      if (flags & 0x80) at += 2;
      if (flags & 0x40) at += 1 + u[at];
      if (flags & 0x20) at += 2;
      continue;
    }
    if (tag === 4) {
      oti = u[at];
      at += 13;
      continue;
    }
    if (tag === 5) dsi = u.slice(at, stop);
    at = stop;
  }
  return { oti, dsi };
}

/** dOps(mp4 의 Opus 설정, 큰 끝)를 AudioDecoder 가 받는 OpusHead(작은 끝)로 옮긴다. */
function mp4OpusHead(u, box) {
  const b = box.body;
  const n = box.end - b;
  const out = new Uint8Array(8 + n + 1);
  out.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]);
  out[8] = 1;
  out[9] = u[b + 1];
  out[10] = u[b + 3];
  out[11] = u[b + 2];
  out[12] = u[b + 7];
  out[13] = u[b + 6];
  out[14] = u[b + 5];
  out[15] = u[b + 4];
  out[16] = u[b + 9];
  out[17] = u[b + 8];
  out[18] = u[b + 10];
  out.set(u.subarray(b + 11, box.end), 19);
  return out.subarray(0, 19 + Math.max(0, n - 11));
}

/**
 * H.264 SPS 의 VUI 에서 색 설명(colour_primaries, transfer_characteristics, matrix_coefficients, video_full_range_flag). 적혀 있지 않으면 null 이다.
 * sps 는 NAL 머리 바이트를 포함한다. 막는 바이트(00 00 03)는 빼고 읽는다.
 */
function mp4SpsColor(sps) {
  const raw = [];
  for (let i = 1; i < sps.length; i += 1) {
    if (i >= 3 && sps[i] === 3 && sps[i - 1] === 0 && sps[i - 2] === 0) continue;
    raw.push(sps[i]);
  }
  let bit = 0;
  const u = (n) => { let v = 0; for (let k = 0; k < n; k += 1) { v = v * 2 + ((raw[bit >> 3] >> (7 - (bit & 7))) & 1); bit += 1; } return v; };
  const ue = () => { let z = 0; while (u(1) === 0 && z < 32) z += 1; return 2 ** z - 1 + u(z); };
  const se = () => { const v = ue(); return v % 2 ? (v + 1) / 2 : -v / 2; };
  try {
    const profile = u(8);
    u(16);
    ue();
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
      const chroma = ue();
      if (chroma === 3) u(1);
      ue();
      ue();
      u(1);
      if (u(1)) {
        for (let i = 0; i < (chroma !== 3 ? 8 : 12); i += 1) {
          if (!u(1)) continue;
          let last = 8;
          let next = 8;
          for (let j = 0; j < (i < 6 ? 16 : 64); j += 1) {
            if (next !== 0) next = (last + se() + 256) % 256;
            last = next === 0 ? last : next;
          }
        }
      }
    }
    ue();
    const poc = ue();
    if (poc === 0) ue();
    else if (poc === 1) {
      u(1);
      se();
      se();
      for (let i = 0, n = ue(); i < n; i += 1) se();
    }
    ue();
    u(1);
    ue();
    ue();
    if (!u(1)) u(1);
    u(1);
    if (u(1)) { ue(); ue(); ue(); ue(); }
    if (!u(1)) return null;
    if (u(1) && u(8) === 255) u(32);
    if (u(1)) u(1);
    if (!u(1)) return null;
    u(3);
    const fullRange = u(1) === 1;
    if (!u(1)) return { primaries: 2, transfer: 2, matrix: 2, fullRange };
    return { primaries: u(8), transfer: u(8), matrix: u(8), fullRange };
  } catch {
    return null;
  }
}

/** 색 설명의 번호(ISO/IEC 23091-2)를 WebCodecs 의 VideoColorSpaceInit 로. 모르는 번호(2 는 정하지 않음)는 뺀다. */
function mp4ColorInit(c) {
  if (!c) return null;
  const primaries = { 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020', 12: 'smpte432' }[c.primaries];
  const transfer = { 1: 'bt709', 6: 'smpte170m', 8: 'linear', 13: 'iec61966-2-1', 14: 'bt709', 15: 'bt709', 16: 'pq', 18: 'hlg' }[c.transfer];
  const matrix = { 0: 'rgb', 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020-ncl' }[c.matrix];
  return { ...(primaries ? { primaries } : {}), ...(transfer ? { transfer } : {}), ...(matrix ? { matrix } : {}), fullRange: Boolean(c.fullRange) };
}

/** 32비트를 거꾸로 읽은 값(HEVC 의 codec 글). */
function mp4Reverse32(v) {
  let r = 0;
  for (let i = 0; i < 32; i += 1) r = r * 2 + ((v >>> i) & 1);
  return r;
}

/** 표본 설명(stsd 의 첫 항목)에서 WebCodecs 의 codec 글과 description. 모르는 것은 codec 이 null 이다. */
function mp4Entry(u, stsd, handler) {
  const entry = mp4Kids(u, stsd.body + 8, stsd.end)[0];
  if (!entry) return { type: null, codec: null };
  const type = entry.type;
  if (handler === 'vide') {
    const width = mp4U16(u, entry.at + 32);
    const height = mp4U16(u, entry.at + 34);
    const kids = mp4Kids(u, entry.at + 86, entry.end);
    const kid = (t) => kids.find((k) => k.type === t) ?? null;
    // 색 설명: 표본 설명의 colr(nclx) 상자. 없으면 아래에서 H.264 의 SPS 를 읽는다
    const colr = kid('colr');
    const color = colr && mp4Fourcc(u, colr.body) === 'nclx' ? { primaries: mp4U16(u, colr.body + 4), transfer: mp4U16(u, colr.body + 6), matrix: mp4U16(u, colr.body + 8), fullRange: (u[colr.body + 10] & 0x80) !== 0 } : null;
    const base = { type, width, height, codec: null, description: null, color };
    if (type === 'avc1' || type === 'avc3') {
      const c = kid('avcC');
      if (!c) return base;
      const spsLen = u[c.body + 5] & 31 ? mp4U16(u, c.body + 6) : 0;
      const sps = spsLen ? u.subarray(c.body + 8, c.body + 8 + spsLen) : null;
      return { ...base, codec: `avc1.${mp4Hex(u[c.body + 1])}${mp4Hex(u[c.body + 2])}${mp4Hex(u[c.body + 3])}`, description: u.slice(c.body, c.end), color: color ?? (sps ? mp4SpsColor(sps) : null) };
    }
    if (type === 'hvc1' || type === 'hev1') {
      const c = kid('hvcC');
      if (!c) return base;
      const b = c.body;
      const space = u[b + 1] >> 6;
      const tier = (u[b + 1] >> 5) & 1;
      const profile = u[b + 1] & 31;
      const compat = mp4Reverse32(mp4U32(u, b + 2));
      const cons = [...u.subarray(b + 6, b + 12)];
      while (cons.length && cons[cons.length - 1] === 0) cons.pop();
      const codec = `${type}.${['', 'A', 'B', 'C'][space]}${profile}.${compat.toString(16)}.${tier ? 'H' : 'L'}${u[b + 12]}${cons.map((x) => `.${x.toString(16)}`).join('')}`;
      return { ...base, codec, description: u.slice(c.body, c.end) };
    }
    return base;
  }
  if (handler === 'soun') {
    // QuickTime 의 소리 설명은 버전 1 과 2 에서 뒤에 칸이 더 붙는다
    const ver = mp4U16(u, entry.at + 16);
    let channels = mp4U16(u, entry.at + 24);
    let sampleRate = mp4U32(u, entry.at + 32) / 65536;
    let kidsAt = entry.at + 36;
    if (ver === 1) kidsAt += 16;
    else if (ver === 2) {
      const dv = new DataView(u.buffer, u.byteOffset + entry.at + 40, 8);
      sampleRate = dv.getFloat64(0);
      channels = mp4U32(u, entry.at + 48);
      kidsAt = entry.at + 72;
    }
    const kids = mp4Kids(u, kidsAt, entry.end);
    const deep = (t) => kids.find((k) => k.type === t) ?? (kids.find((k) => k.type === 'wave') ? mp4Find(u, kids.find((k) => k.type === 'wave'), t) : null);
    const base = { type, channels, sampleRate, codec: null, description: null };
    if (type === 'mp4a') {
      const e = deep('esds');
      if (!e) return base;
      const { oti, dsi } = mp4Esds(u, e);
      if (oti === 0x6b || oti === 0x69) return { ...base, codec: 'mp3' };
      if (oti === 0x40 || oti === 0x66 || oti === 0x67 || oti === 0x68) return { ...base, codec: `mp4a.40.${mp4AacObjectType(dsi)}`, description: dsi };
      return base;
    }
    if (type === 'Opus') {
      const d = deep('dOps');
      return d ? { ...base, codec: 'opus', description: mp4OpusHead(u, d), sampleRate: 48000 } : base;
    }
    if (type === '.mp3') return { ...base, codec: 'mp3' };
    return base;
  }
  return { type, codec: null };
}

/** trak 하나의 표본 목록. 표본은 풀기 차례이고 pts 는 편집 목록(elst)을 따른 보이는 시각(초)이다. */
function mp4Track(u, trak, movieScale) {
  const tkhd = mp4Find(u, trak, 'tkhd');
  const mdia = mp4Find(u, trak, 'mdia');
  const mdhd = mp4Find(u, mdia, 'mdhd');
  const hdlr = mp4Find(u, mdia, 'hdlr');
  const stbl = mp4Find(u, mp4Find(u, mdia, 'minf'), 'stbl');
  if (!tkhd || !mdhd || !hdlr || !stbl) return null;
  const id = u[tkhd.body] === 1 ? mp4U32(u, tkhd.body + 20) : mp4U32(u, tkhd.body + 12);
  const v1 = u[mdhd.body] === 1;
  const timescale = v1 ? mp4U32(u, mdhd.body + 20) : mp4U32(u, mdhd.body + 12);
  const handler = mp4Fourcc(u, hdlr.body + 8);
  const kind = handler === 'vide' ? 'video' : handler === 'soun' ? 'audio' : 'other';
  const stsd = mp4Find(u, stbl, 'stsd');
  const entry = stsd ? mp4Entry(u, stsd, handler) : { type: null, codec: null };
  // 표본의 크기
  let sizes;
  const stsz = mp4Find(u, stbl, 'stsz');
  const stz2 = mp4Find(u, stbl, 'stz2');
  if (stsz) {
    const one = mp4U32(u, stsz.body + 4);
    const n = mp4U32(u, stsz.body + 8);
    sizes = new Uint32Array(n);
    if (one) sizes.fill(one);
    else for (let i = 0; i < n; i += 1) sizes[i] = mp4U32(u, stsz.body + 12 + i * 4);
  } else if (stz2) {
    const field = u[stz2.body + 7];
    const n = mp4U32(u, stz2.body + 8);
    sizes = new Uint32Array(n);
    const b = stz2.body + 12;
    for (let i = 0; i < n; i += 1) sizes[i] = field === 4 ? (i % 2 ? u[b + (i >> 1)] & 15 : u[b + (i >> 1)] >> 4) : field === 8 ? u[b + i] : mp4U16(u, b + i * 2);
  } else sizes = new Uint32Array(0);
  const count = sizes.length;
  // 표본의 자리: stsc 의 조각마다 표본 수와 stco/co64 의 조각 자리
  const offset = new Float64Array(count);
  const stsc = mp4Find(u, stbl, 'stsc');
  const stco = mp4Find(u, stbl, 'stco');
  const co64 = mp4Find(u, stbl, 'co64');
  const chunks = stco ? mp4U32(u, stco.body + 4) : co64 ? mp4U32(u, co64.body + 4) : 0;
  const chunkAt = (c) => (stco ? mp4U32(u, stco.body + 8 + c * 4) : mp4U64(u, co64.body + 8 + c * 8));
  const runs = [];
  if (stsc) for (let i = 0, n = mp4U32(u, stsc.body + 4); i < n; i += 1) runs.push({ first: mp4U32(u, stsc.body + 8 + i * 12) - 1, per: mp4U32(u, stsc.body + 12 + i * 12) });
  let s = 0;
  for (let r = 0; r < runs.length && s < count; r += 1) {
    const last = r + 1 < runs.length ? runs[r + 1].first : chunks;
    for (let c = runs[r].first; c < last && s < count; c += 1) {
      let at = chunkAt(c);
      for (let k = 0; k < runs[r].per && s < count; k += 1) {
        offset[s] = at;
        at += sizes[s];
        s += 1;
      }
    }
  }
  if (s < count) throw new Error(`track ${id}: the sample table names ${count} samples but places only ${s}`);
  // 시각: stts(풀기 시각의 차), ctts(보이는 시각까지)
  const dts = new Float64Array(count);
  const dur = new Float64Array(count);
  const stts = mp4Find(u, stbl, 'stts');
  let i = 0;
  let tick = 0;
  if (stts) {
    for (let e = 0, n = mp4U32(u, stts.body + 4); e < n; e += 1) {
      const k = mp4U32(u, stts.body + 8 + e * 8);
      const d = mp4U32(u, stts.body + 12 + e * 8);
      for (let j = 0; j < k && i < count; j += 1) {
        dts[i] = tick;
        dur[i] = d;
        tick += d;
        i += 1;
      }
    }
  }
  for (; i < count; i += 1) dts[i] = tick;
  const cts = new Float64Array(count);
  const ctts = mp4Find(u, stbl, 'ctts');
  if (ctts) {
    const signed = u[ctts.body] === 1;
    let j = 0;
    for (let e = 0, n = mp4U32(u, ctts.body + 4); e < n; e += 1) {
      const k = mp4U32(u, ctts.body + 8 + e * 8);
      const o = signed ? mp4S32(u, ctts.body + 12 + e * 8) : mp4U32(u, ctts.body + 12 + e * 8);
      for (let x = 0; x < k && j < count; x += 1) cts[j++] = o;
    }
  }
  // 편집 목록: 앞의 빈 편집은 늦추기, 첫 편집의 media_time 은 그 시각을 0 으로 당기기. 둘째부터의 편집은 따르지 않는다
  let shift = 0;
  const elst = mp4Find(u, mp4Find(u, trak, 'edts'), 'elst');
  if (elst) {
    const ev1 = u[elst.body] === 1;
    const n = mp4U32(u, elst.body + 4);
    let delay = 0;
    for (let e = 0, at = elst.body + 8; e < n; e += 1, at += ev1 ? 20 : 12) {
      const seg = ev1 ? mp4U64(u, at) : mp4U32(u, at);
      const mt = ev1 ? mp4S64(u, at + 8) : mp4S32(u, at + 4);
      if (mt === -1) { delay += seg; continue; }
      shift = (movieScale ? delay / movieScale : 0) - mt / timescale;
      break;
    }
  }
  const pts = new Float64Array(count);
  for (let k = 0; k < count; k += 1) pts[k] = (dts[k] + cts[k]) / timescale + shift;
  // 열쇠 표본(stss 가 없으면 모두)
  const stss = mp4Find(u, stbl, 'stss');
  const key = new Uint8Array(count);
  if (stss) for (let e = 0, n = mp4U32(u, stss.body + 4); e < n; e += 1) { const k = mp4U32(u, stss.body + 8 + e * 4) - 1; if (k >= 0 && k < count) key[k] = 1; }
  else key.fill(1);
  const keys = [];
  for (let k = 0; k < count; k += 1) if (key[k]) keys.push(k);
  let duration = 0;
  for (let k = 0; k < count; k += 1) duration = Math.max(duration, pts[k] + dur[k] / timescale);
  return {
    id, kind, handler, type: entry.type, codec: entry.codec, description: entry.description ?? null, color: entry.color ?? null,
    width: entry.width ?? (tkhd ? mp4U32(u, tkhd.end - 8) / 65536 : 0), height: entry.height ?? (tkhd ? mp4U32(u, tkhd.end - 4) / 65536 : 0),
    channels: entry.channels ?? 0, sampleRate: entry.sampleRate ?? 0,
    timescale, shift, count, offset, size: sizes, dts, cts, dur, pts, key, keys: Int32Array.from(keys),
    duration: Math.max(0, duration),
  };
}

/**
 * mp4(또는 mov) Blob 을 연다. moov 만 읽어 트랙마다 표본 목록을 낸다: { duration, timescale, tracks: [{ id, kind, codec, description, width, height,
 * channels, sampleRate, timescale, shift, count, offset, size, dts, cts, dur, pts, key, keys, duration }] }. pts 는 초, 나머지 시각은 트랙의 timescale 이다.
 * 조각난 mp4(moof)와 moov 가 없는 파일은 거절한다.
 */
async function mp4Open(blob) {
  const top = await mp4TopBoxes(blob);
  const moov = top.find((b) => b.type === 'moov');
  if (!moov) throw new Error(top.length ? 'it is not an mp4 or mov file (no moov box)' : 'it is not an mp4 or mov file');
  if (moov.size > MP4_MAX_MOOV) throw new Error(`its moov box is too large (${moov.size} bytes)`);
  const u = await mp4Slice(blob, moov.at, moov.at + moov.size);
  if (u.length < moov.size) throw new Error('the file ends inside its moov box');
  const root = { body: moov.head, end: u.length };
  const mvhd = mp4Find(u, root, 'mvhd');
  const movieScale = mvhd ? (u[mvhd.body] === 1 ? mp4U32(u, mvhd.body + 20) : mp4U32(u, mvhd.body + 12)) : 0;
  const movieDur = mvhd ? (u[mvhd.body] === 1 ? mp4U64(u, mvhd.body + 24) : mp4U32(u, mvhd.body + 16)) : 0;
  const tracks = [];
  for (const trak of mp4All(u, root, 'trak')) {
    const tr = mp4Track(u, trak, movieScale);
    if (tr) tracks.push(tr);
  }
  if (mp4Find(u, root, 'mvex') && tracks.every((tr) => tr.count === 0)) throw new Error('it is a fragmented mp4, which this reader does not read');
  return { duration: movieScale ? movieDur / movieScale : Math.max(0, ...tracks.map((tr) => tr.duration)), timescale: movieScale, tracks };
}

/** 표본 차례(풀기 차례)에서 보이는 차례의 목록과 그 시각(초). 시각 t 에 보이는 표본을 찾을 때 쓴다. */
function mp4Presentation(track) {
  const order = Int32Array.from({ length: track.count }, (_, i) => i).sort((a, b) => track.pts[a] - track.pts[b] || a - b);
  const times = Float64Array.from(order, (i) => track.pts[i]);
  return { order, times };
}

/** 시각 t(초)에 보이는 표본: 보이는 시각이 t 와 같거나 앞인 것 가운데 마지막. t 가 첫 표본보다 앞이면 첫 표본이다. */
function mp4SampleAt(pres, t) {
  const { order, times } = pres;
  if (!order.length) return -1;
  let lo = 0;
  let hi = times.length - 1;
  if (t < times[0]) return order[0];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t + 1e-7) lo = mid;
    else hi = mid - 1;
  }
  return order[lo];
}

/** 풀기 차례로 표본 i 와 같거나 앞인 열쇠 표본. */
function mp4KeyBefore(track, i) {
  const keys = track.keys;
  if (!keys.length) return 0;
  let lo = 0;
  let hi = keys.length - 1;
  if (i < keys[0]) return keys[0];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (keys[mid] <= i) lo = mid;
    else hi = mid - 1;
  }
  return keys[lo];
}

/** 표본 from..to-1 의 바이트(Uint8Array 목록). 가까이 붙은 표본은 MP4_READ_SPAN 까지 한 번에 읽는다. */
async function mp4ReadSamples(blob, track, from, to) {
  const out = [];
  let i = Math.max(0, from);
  const end = Math.min(track.count, to);
  while (i < end) {
    const a = track.offset[i];
    let b = a + track.size[i];
    let j = i + 1;
    while (j < end && track.offset[j] >= b && track.offset[j] - b < 65536 && track.offset[j] + track.size[j] - a <= MP4_READ_SPAN) {
      b = track.offset[j] + track.size[j];
      j += 1;
    }
    const buf = await mp4Slice(blob, a, b);
    if (buf.length < b - a) throw new Error('the file ends before its last sample');
    for (let k = i; k < j; k += 1) out.push(buf.subarray(track.offset[k] - a, track.offset[k] - a + track.size[k]));
    i = j;
  }
  return out;
}

// ---- H.264 의 NAL ----

/** Annex B(시작 표시 00 00 01)로 적은 바이트를 NAL 목록으로. */
function mp4AnnexB(u) {
  const out = [];
  let i = 0;
  let start = -1;
  while (i + 2 < u.length) {
    if (u[i] === 0 && u[i + 1] === 0 && u[i + 2] === 1) {
      if (start >= 0) {
        let e = i;
        while (e > start && u[e - 1] === 0) e -= 1;
        out.push(u.subarray(start, e));
      }
      i += 3;
      start = i;
    } else i += 1;
  }
  if (start >= 0 && start < u.length) out.push(u.subarray(start));
  return out;
}
/** 4바이트 길이를 앞에 붙인 NAL 들이 바이트를 꼭 맞게 채우는지(mp4 표본의 모양). */
function mp4LooksAvcc(u) {
  let at = 0;
  while (at + 4 <= u.length) {
    const n = mp4U32(u, at);
    if (n === 0 || at + 4 + n > u.length) return false;
    at += 4 + n;
  }
  return at === u.length;
}
/**
 * Annex B 인지. 길이 292 의 NAL 은 길이 칸이 00 00 01 24 라서 시작 표시처럼 보인다. 그래서 길이를 붙인 모양으로 꼭 맞으면 Annex B 가 아니라고 본다.
 */
const mp4IsAnnexB = (u) => u.length > 4 && u[0] === 0 && u[1] === 0 && (u[2] === 1 || (u[2] === 0 && u[3] === 1)) && !mp4LooksAvcc(u);

/** NAL 목록을 mp4 표본(4바이트 길이를 앞에 붙인 것)으로. 매개변수 NAL(SPS 7, PPS 8)과 AUD(9)는 뺀다(avcC 에 있다). */
function mp4Avcc(nals) {
  const keep = nals.filter((n) => n.length && ![7, 8, 9].includes(n[0] & 31));
  const out = new Uint8Array(keep.reduce((a, n) => a + 4 + n.length, 0));
  let at = 0;
  for (const n of keep) {
    out[at] = n.length >>> 24;
    out[at + 1] = (n.length >>> 16) & 255;
    out[at + 2] = (n.length >>> 8) & 255;
    out[at + 3] = n.length & 255;
    out.set(n, at + 4);
    at += 4 + n.length;
  }
  return out;
}

/** SPS 와 PPS 로 avcC(AVCDecoderConfigurationRecord)를 만든다. */
function mp4AvcC(sps, pps) {
  const out = new Uint8Array(11 + sps.length + pps.length);
  out.set([1, sps[1], sps[2], sps[3], 0xff, 0xe1, sps.length >> 8, sps.length & 255]);
  out.set(sps, 8);
  const at = 8 + sps.length;
  out.set([1, pps.length >> 8, pps.length & 255], at);
  out.set(pps, at + 3);
  return out;
}

// ---- 쓰기 ----

const mp4Ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
function mp4Num(n, bytes) {
  const out = new Uint8Array(bytes);
  let v = n;
  for (let i = bytes - 1; i >= 0; i -= 1) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  return out;
}
const mp4B32 = (n) => mp4Num(n >>> 0, 4);
const mp4B16 = (n) => mp4Num(n & 0xffff, 2);

function mp4Cat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
/** 상자 하나. parts 는 Uint8Array 나 숫자 목록이다. */
function mp4Box(type, ...parts) {
  const body = mp4Cat(parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p))));
  return mp4Cat([mp4B32(body.length + 8), mp4Ascii(type), body]);
}
const mp4Full = (type, version, flags, ...parts) => mp4Box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts);
const MP4_MATRIX = mp4Cat([0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map(mp4B32));

/** ES 설명자의 길이(127 이하는 한 바이트, 넘으면 네 바이트). */
const mp4DescLen = (n) => (n < 128 ? [n] : [0x80 | ((n >> 21) & 127), 0x80 | ((n >> 14) & 127), 0x80 | ((n >> 7) & 127), n & 127]);
function mp4EsdsBox(asc, bitrate) {
  const dsi = [5, ...mp4DescLen(asc.length), ...asc];
  const dcd = [0x40, 0x15, 0, 0, 0, ...mp4B32(bitrate), ...mp4B32(bitrate), ...dsi];
  const dcdBox = [4, ...mp4DescLen(dcd.length), ...dcd];
  const es = [0, 0, 0, ...dcdBox, 6, 1, 2];
  return mp4Full('esds', 0, 0, [3, ...mp4DescLen(es.length), ...es]);
}
/** OpusHead(작은 끝)를 dOps(큰 끝)로. 없으면 48000Hz, 미리 건너뛰기 0 의 기본값이다. */
function mp4DOpsBox(head, channels) {
  const h = head && head.length >= 19 && String.fromCharCode(...head.subarray(0, 8)) === 'OpusHead' ? head : null;
  const ch = h ? h[9] : channels;
  const preSkip = h ? h[10] | (h[11] << 8) : 0;
  const rate = h ? (h[12] | (h[13] << 8) | (h[14] << 16)) + h[15] * 16777216 : 48000;
  const gain = h ? h[16] | (h[17] << 8) : 0;
  const family = h ? h[18] : 0;
  const rest = h && family ? [...h.subarray(19)] : [];
  return mp4Box('dOps', [0, ch, ...mp4B16(preSkip), ...mp4B32(rate), ...mp4B16(gain), family, ...rest]);
}

/** 색 정보(VideoColorSpaceInit)를 colr nclx 상자로. 모르는 값이면 2(정하지 않음)다. */
function mp4ColrBox(cs) {
  if (!cs) return null;
  const prim = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 }[cs.primaries] ?? 2;
  const tran = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13, linear: 8, pq: 16, hlg: 18 }[cs.transfer] ?? 2;
  const mat = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 }[cs.matrix] ?? 2;
  if (prim === 2 && tran === 2 && mat === 2) return null;
  return mp4Box('colr', mp4Ascii('nclx'), mp4B16(prim), mp4B16(tran), mp4B16(mat), [cs.fullRange ? 0x80 : 0]);
}

/** 같은 값이 이어지는 목록을 [개수, 값] 으로. */
function mp4Runs(values) {
  const out = [];
  for (const v of values) {
    const last = out[out.length - 1];
    if (last && last[1] === v) last[0] += 1;
    else out.push([1, v]);
  }
  return out;
}

/**
 * mp4 를 묶는다(조각내지 않은 파일, moov 가 mdat 앞). opts: { video: { width, height, fps }, audio: null 이나 { codec: 'aac' | 'opus', sampleRate,
 * channels, bitrate } }. 영상은 H.264(avc1) 만 받는다. 인코더가 알려 주는 description(avcC, AudioSpecificConfig, OpusHead)과 색은
 * setVideoConfig, setAudioConfig 로 나중에 준다(finish 앞까지).
 * - addVideo(bytes, key, frame): 장면 차례로. frame 은 장면 번호(장면 k 는 k / fps 초)이고 늘기만 한다. B 장면(풀기와 보이는 차례가 다른 것)은 받지 않는다.
 * - addAudio(bytes, frames): 소리 묶음 차례로. frames 는 그 묶음의 표본 수다.
 * - bytes: 지금까지 모은 표본 바이트. finish(): Blob(video/mp4). 영상과 소리를 1초씩 번갈아 둔다.
 */
function mp4Muxer(opts) {
  const fps = opts.video.fps;
  // 장면 하나를 1000 으로 둔다. fps 는 1ms 로 반올림한 값이라 timescale 이 정수다(29.97 이면 29970)
  const vScale = Math.round(fps * 1000);
  const video = { sizes: [], keys: [], frames: [], parts: [], pending: [], pendingBytes: 0, bytes: 0, description: null, color: null };
  const audio = opts.audio ? { sizes: [], frames: [], parts: [], pending: [], pendingBytes: 0, bytes: 0, description: null } : null;
  const flush = (tr) => {
    if (!tr.pending.length) return;
    tr.parts.push(new Blob(tr.pending));
    tr.pending = [];
    tr.pendingBytes = 0;
  };
  const push = (tr, bytes) => {
    tr.pending.push(bytes);
    tr.pendingBytes += bytes.length;
    tr.bytes += bytes.length;
    tr.sizes.push(bytes.length);
    if (tr.pendingBytes >= MP4_PART) flush(tr);
  };
  return {
    setVideoConfig(description, color) {
      if (description) video.description = new Uint8Array(description);
      if (color) video.color = color;
    },
    setAudioConfig(description) {
      if (audio && description) audio.description = new Uint8Array(description);
    },
    addVideo(bytes, key, frame) {
      const last = video.frames.length ? video.frames[video.frames.length - 1] : -1;
      if (!(frame > last)) throw new Error(`video frame ${frame} came after frame ${last}; frames must come in order`);
      let data = bytes;
      // 인코더가 Annex B 로 내면 길이를 앞에 붙인 모양으로 바꾸고 첫 SPS, PPS 로 avcC 를 만든다. 모양은 첫 장면에서 한 번 정한다
      // (인코더가 avcC 를 주었으면 길이를 붙인 모양이다)
      if (video.annexB === undefined) video.annexB = !video.description && mp4IsAnnexB(bytes);
      if (video.annexB) {
        const nals = mp4AnnexB(bytes);
        if (!video.description) {
          const sps = nals.find((n) => (n[0] & 31) === 7);
          const pps = nals.find((n) => (n[0] & 31) === 8);
          if (sps && pps) video.description = mp4AvcC(sps, pps);
        }
        data = mp4Avcc(nals);
      }
      if (!video.frames.length && !key) throw new Error('the first video frame must be a key frame');
      push(video, data);
      video.keys.push(key ? 1 : 0);
      video.frames.push(frame);
    },
    addAudio(bytes, frames) {
      if (!audio) throw new Error('this mp4 has no audio track');
      push(audio, bytes);
      audio.frames.push(frames);
    },
    get bytes() { return video.bytes + (audio ? audio.bytes : 0); },
    get videoCount() { return video.sizes.length; },
    get audioCount() { return audio ? audio.sizes.length : 0; },
    finish() {
      if (!video.sizes.length) throw new Error('no video frames');
      if (!video.description) throw new Error('the encoder gave no avcC (H.264 settings)');
      flush(video);
      if (audio) flush(audio);
      const vBlob = new Blob(video.parts);
      const aBlob = audio ? new Blob(audio.parts) : null;
      // 표본마다 그 트랙의 바이트 안 자리와 시각(초)
      const vAt = new Float64Array(video.sizes.length + 1);
      for (let i = 0; i < video.sizes.length; i += 1) vAt[i + 1] = vAt[i] + video.sizes[i];
      const vDur = video.frames.map((f, i) => (i + 1 < video.frames.length ? video.frames[i + 1] - f : 1) * 1000);
      const vTime = video.frames.map((f) => f / fps);
      const aAt = audio ? new Float64Array(audio.sizes.length + 1) : null;
      const aTime = [];
      if (audio) {
        let tick = 0;
        for (let i = 0; i < audio.sizes.length; i += 1) {
          aAt[i + 1] = aAt[i] + audio.sizes[i];
          aTime.push(tick / opts.audio.sampleRate);
          tick += audio.frames[i];
        }
      }
      // 1초씩 영상 조각과 소리 조각을 번갈아 둔다
      const chunks = { v: [], a: [] };
      const layout = [];
      let vi = 0;
      let ai = 0;
      let pos = 0;
      for (let w = 1; vi < video.sizes.length || (audio && ai < audio.sizes.length); w += 1) {
        const vj = (() => { let j = vi; while (j < video.sizes.length && vTime[j] < w - 1e-9) j += 1; return j; })();
        if (vj > vi) {
          chunks.v.push({ rel: pos, count: vj - vi });
          layout.push(vBlob.slice(vAt[vi], vAt[vj]));
          pos += vAt[vj] - vAt[vi];
          vi = vj;
        }
        if (audio) {
          let aj = ai;
          while (aj < audio.sizes.length && aTime[aj] < w - 1e-9) aj += 1;
          if (aj > ai) {
            chunks.a.push({ rel: pos, count: aj - ai });
            layout.push(aBlob.slice(aAt[ai], aAt[aj]));
            pos += aAt[aj] - aAt[ai];
            ai = aj;
          }
        }
      }
      const payload = pos;
      const big = payload + 16 > 0xffffffff;
      const mdatHead = big ? mp4Cat([mp4B32(1), mp4Ascii('mdat'), mp4Num(payload + 16, 8)]) : mp4Cat([mp4B32(payload + 8), mp4Ascii('mdat')]);
      const ftyp = mp4Box('ftyp', mp4Ascii('isom'), mp4B32(512), mp4Ascii('isom'), mp4Ascii('iso2'), mp4Ascii('avc1'), mp4Ascii('mp41'));
      const vDurTicks = vDur.reduce((a, b) => a + b, 0);
      const durMs = Math.round((vDurTicks / vScale) * 1000);
      const aTicks = audio ? audio.frames.reduce((a, b) => a + b, 0) : 0;
      const aDurMs = audio ? Math.round((aTicks / opts.audio.sampleRate) * 1000) : 0;
      const movieMs = Math.max(durMs, aDurMs);
      const table = (list, base, use64) => (use64
        ? mp4Full('co64', 0, 0, mp4B32(list.length), ...list.map((c) => mp4Num(base + c.rel, 8)))
        : mp4Full('stco', 0, 0, mp4B32(list.length), ...list.map((c) => mp4B32(base + c.rel))));
      const stsc = (list) => {
        const rows = [];
        list.forEach((c, i) => { if (!rows.length || rows[rows.length - 1][1] !== c.count) rows.push([i + 1, c.count]); });
        return mp4Full('stsc', 0, 0, mp4B32(rows.length), ...rows.map(([first, n]) => mp4Cat([mp4B32(first), mp4B32(n), mp4B32(1)])));
      };
      const stts = (durs) => { const runs = mp4Runs(durs); return mp4Full('stts', 0, 0, mp4B32(runs.length), ...runs.map(([n, d]) => mp4Cat([mp4B32(n), mp4B32(d)]))); };
      const stsz = (sizes) => mp4Full('stsz', 0, 0, mp4B32(0), mp4B32(sizes.length), mp4Cat(sizes.map(mp4B32)));
      const dinf = mp4Box('dinf', mp4Full('dref', 0, 0, mp4B32(1), mp4Full('url ', 0, 1)));
      const hdlr = (type, name) => mp4Full('hdlr', 0, 0, mp4B32(0), mp4Ascii(type), new Uint8Array(12), mp4Ascii(`${name}\0`));
      const mdhd = (scale, dur) => mp4Full('mdhd', 0, 0, mp4B32(0), mp4B32(0), mp4B32(scale), mp4B32(dur), mp4B16(0x55c4), mp4B16(0));
      const tkhd = (id, ms, volume, w, h) => mp4Full('tkhd', 0, 3, mp4B32(0), mp4B32(0), mp4B32(id), mp4B32(0), mp4B32(ms), new Uint8Array(8), mp4B16(0), mp4B16(0), mp4B16(volume), mp4B16(0), MP4_MATRIX, mp4B32(w * 65536), mp4B32(h * 65536));
      const moovOf = (base, use64) => {
        const W = opts.video.width;
        const H = opts.video.height;
        const colr = mp4ColrBox(video.color);
        const avc1 = mp4Box('avc1', new Uint8Array(6), mp4B16(1), new Uint8Array(16), mp4B16(W), mp4B16(H), mp4B32(0x00480000), mp4B32(0x00480000), mp4B32(0), mp4B16(1), new Uint8Array(32), mp4B16(0x18), mp4B16(0xffff), mp4Box('avcC', video.description), ...(colr ? [colr] : []));
        const keyList = [];
        video.keys.forEach((k, i) => { if (k) keyList.push(i + 1); });
        const vStbl = mp4Box('stbl', mp4Full('stsd', 0, 0, mp4B32(1), avc1), stts(vDur), ...(keyList.length === video.keys.length ? [] : [mp4Full('stss', 0, 0, mp4B32(keyList.length), ...keyList.map(mp4B32))]), stsc(chunks.v), stsz(video.sizes), table(chunks.v, base, use64));
        const vTrak = mp4Box('trak', tkhd(1, durMs, 0, W, H), mp4Box('mdia', mdhd(vScale, vDurTicks), hdlr('vide', 'VideoHandler'), mp4Box('minf', mp4Full('vmhd', 0, 1, new Uint8Array(8)), dinf, vStbl)));
        const traks = [vTrak];
        if (audio) {
          const a = opts.audio;
          const entryHead = [new Uint8Array(6), mp4B16(1), new Uint8Array(8), mp4B16(a.channels), mp4B16(16), mp4B16(0), mp4B16(0), mp4B32(a.sampleRate * 65536)];
          const entry = a.codec === 'opus'
            ? mp4Box('Opus', ...entryHead, mp4DOpsBox(audio.description, a.channels))
            : mp4Box('mp4a', ...entryHead, mp4EsdsBox(audio.description ?? mp4AacConfig(a.sampleRate, a.channels), a.bitrate || 128000));
          const aStbl = mp4Box('stbl', mp4Full('stsd', 0, 0, mp4B32(1), entry), stts(audio.frames), stsc(chunks.a), stsz(audio.sizes), table(chunks.a, base, use64));
          traks.push(mp4Box('trak', tkhd(2, aDurMs, 0x0100, 0, 0), mp4Box('mdia', mdhd(a.sampleRate, aTicks), hdlr('soun', 'SoundHandler'), mp4Box('minf', mp4Full('smhd', 0, 0, new Uint8Array(4)), dinf, aStbl))));
        }
        const mvhd = mp4Full('mvhd', 0, 0, mp4B32(0), mp4B32(0), mp4B32(1000), mp4B32(movieMs), mp4B32(0x00010000), mp4B16(0x0100), new Uint8Array(10), MP4_MATRIX, new Uint8Array(24), mp4B32(traks.length + 1));
        return mp4Box('moov', mvhd, ...traks);
      };
      // moov 의 크기는 자리 값에 따라 바뀌지 않는다(stco 와 co64 만 다르다). 한 번 재고 자리를 넣어 다시 만든다
      let use64 = false;
      let moov = moovOf(0, false);
      let base = ftyp.length + moov.length + mdatHead.length;
      if (base + payload > 0xffffffff) {
        use64 = true;
        moov = moovOf(0, true);
        base = ftyp.length + moov.length + mdatHead.length;
      }
      moov = moovOf(base, use64);
      return new Blob([ftyp, moov, mdatHead, ...layout], { type: 'video/mp4' });
    },
  };
}

/** AAC-LC 의 AudioSpecificConfig(인코더가 주지 않았을 때). */
function mp4AacConfig(sampleRate, channels) {
  const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  const f = Math.max(0, rates.indexOf(sampleRate));
  return Uint8Array.from([(2 << 3) | (f >> 1), ((f & 1) << 7) | (channels << 3)]);
}
// mp4:end

export {
  MP4_MAX_MOOV, MP4_READ_SPAN, MP4_PART, mp4Open, mp4Presentation, mp4SampleAt, mp4KeyBefore, mp4ReadSamples, mp4AnnexB, mp4IsAnnexB, mp4Avcc, mp4AvcC,
  mp4Muxer, mp4AacConfig, mp4AacObjectType, mp4Kids, mp4Box, mp4SpsColor, mp4ColorInit,
};
