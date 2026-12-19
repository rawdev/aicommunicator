// Changing the pieces of a paragraph (hwpx/model.ts) with the least change: a text change replaces only the part
// that differs, keeps the formats of the rest, and never moves or removes an object (a table, a picture, a field).
// A piece the change did not touch keeps its place in the original file, so the writer copies it as it was.
import { type CharFmt, FMT_KEYS, type Fmt, type Piece, piecesText } from './hwpx/model.ts';

export const fmtKey = (f: Fmt | undefined) => (f ? FMT_KEYS.filter((k) => f[k] !== undefined).map((k) => `${k}=${f[k]}`).join(',') : '');

/** Drops the keys of f that the base format already has. undefined when nothing is left. */
export function normalizeFmt(f: Fmt, base: CharFmt | undefined): Fmt | undefined {
  const out: Fmt = {};
  for (const k of FMT_KEYS) {
    const v = f[k];
    if (v === undefined) continue;
    if (base && (k === 'color' ? String(v).toUpperCase() === base.color.toUpperCase() : base[k] === v)) continue;
    (out as Record<string, unknown>)[k] = v;
  }
  return fmtKey(out) ? out : undefined;
}

/** The format a piece shows: the base of the file with the changes on top. */
export function effective(p: Piece, charPrs: Record<string, CharFmt>): CharFmt {
  const base = charPrs[p.cp] ?? { size: 10, bold: false, italic: false, underline: false, strike: false, color: '#000000', font: '' };
  return { ...base, ...(p.f ?? {}) };
}

/** Joins neighbours from the same element with the same format, and drops emptied text pieces (keeping one text piece when there was text). */
export function tidy(runs: Piece[], keep?: Piece): Piece[] {
  const out: Piece[] = [];
  for (const p of runs) {
    const last = out[out.length - 1];
    if (p.t !== undefined && last?.t !== undefined && last.r === p.r && last.at === p.at && last.cp === p.cp && fmtKey(last.f) === fmtKey(p.f)) {
      out[out.length - 1] = { ...last, t: last.t + p.t };
      continue;
    }
    out.push(p);
  }
  if (out.some((p) => p.t)) return out.filter((p) => p.t === undefined || p.t !== '');
  // all text is gone (or there was none): keep one empty text piece where the text was, so the run keeps its text element
  const pick = (keep && out.find((p) => p.t !== undefined && p.r === keep.r && p.at === keep.at)) || out.find((p) => p.t !== undefined);
  return out.filter((p) => p.t === undefined || p === pick);
}

/** Splits a code unit offset so that it does not fall inside a surrogate pair. */
const safe = (s: string, i: number) => (i > 0 && i < s.length && /[\udc00-\udfff]/.test(s[i]) && /[\ud800-\udbff]/.test(s[i - 1]) ? i - 1 : i);

/**
 * Replaces the text from a to b (offsets in the paragraph text, objects have no width) with ins. The new text
 * takes the format of the first character it replaces; text only added takes the format of the character
 * before it, or of the character after it at the start.
 */
export function replaceRange(runs: Piece[], a: number, b: number, ins: string): Piece[] {
  const spans: Array<{ i: number; s: number; e: number }> = [];
  let pos = 0;
  runs.forEach((p, i) => { if (p.t !== undefined) { spans.push({ i, s: pos, e: pos + p.t.length }); pos += p.t.length; } });
  if (a < 0 || b < a || b > pos) throw new Error(`replaceRange: ${a}..${b} is outside 0..${pos}`);
  const host = b > a ? spans.find((x) => x.s <= a && a < x.e) : spans.find((x) => x.s < a && a <= x.e) ?? spans.find((x) => x.s <= a && a <= x.e);
  const out: Piece[] = [];
  if (!host) {
    // no text at all: the new text goes after the objects, in the run of the last one
    const last = runs[runs.length - 1];
    if (!ins) return runs;
    return [...runs, { r: last ? last.r : -1, at: -1, cp: last?.cp ?? '0', t: ins }];
  }
  runs.forEach((p, i) => {
    const x = spans.find((y) => y.i === i);
    if (!x || p.t === undefined) { out.push(p); return; }
    const len = p.t.length;
    const left = p.t.slice(0, Math.max(0, Math.min(len, a - x.s)));
    const right = p.t.slice(Math.max(0, Math.min(len, b - x.s)));
    out.push({ ...p, t: x === host ? left + ins + right : left + right });
  });
  return tidy(out, out[host.i]);
}

/** Sets the whole text: finds what differs from the old text and replaces only that. */
export function setText(runs: Piece[], text: string): Piece[] {
  const old = piecesText(runs);
  if (old === text) return runs;
  let p = 0;
  const max = Math.min(old.length, text.length);
  while (p < max && old[p] === text[p]) p += 1;
  p = safe(old, p);
  let s = 0;
  while (s < max - p && old[old.length - 1 - s] === text[text.length - 1 - s]) s += 1;
  // keep the suffix out of a surrogate pair
  while (s > 0 && /[\udc00-\udfff]/.test(old[old.length - s]) && old.length - s - 1 >= p && /[\ud800-\udbff]/.test(old[old.length - s - 1])) s -= 1;
  return replaceRange(runs, p, old.length - s, text.slice(p, text.length - s));
}

/** Splits text pieces so that a and b fall between pieces. */
export function splitAt(runs: Piece[], cuts: number[]): Piece[] {
  const out: Piece[] = [];
  let pos = 0;
  for (const p of runs) {
    if (p.t === undefined) { out.push(p); continue; }
    const s = pos;
    const e = pos + p.t.length;
    pos = e;
    const inner = [...new Set(cuts.filter((c) => c > s && c < e))].sort((x, y) => x - y);
    let from = s;
    for (const c of [...inner, e]) {
      if (c > from || s === e) out.push({ ...p, t: p.t.slice(from - s, c - s) });
      from = c;
    }
  }
  return out;
}

/** Applies a format change to the text from a to b. */
export function formatRange(runs: Piece[], a: number, b: number, change: Fmt, charPrs: Record<string, CharFmt>): Piece[] {
  let pos = 0;
  const out = splitAt(runs, [a, b]).map((p) => {
    if (p.t === undefined) return p;
    const s = pos;
    pos += p.t.length;
    if (s < a || s + p.t.length > b || !p.t.length) return p;
    const f = normalizeFmt({ ...(p.f ?? {}), ...change }, charPrs[p.cp]);
    const { f: _old, ...rest } = p;
    return f ? { ...rest, f } : rest;
  });
  return tidy(out);
}

/** All places of find in text, not overlapping, from the start. */
export function findAll(text: string, find: string): number[] {
  const out: number[] = [];
  if (!find) return out;
  for (let i = text.indexOf(find); i >= 0; i = text.indexOf(find, i + find.length)) out.push(i);
  return out;
}
