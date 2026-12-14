// 조작의 입력을 마디와 성부로 읽는 것과, 바뀐 마디에서 이상해 보이는 것을 알리는 것(docs/ko/history/draft_plugin_score.md 3.3절, 4절).
import { boundAfterOrder, orderBetween, type CallContext, type StateSnapshot } from '@aic/plugin-sdk';
import type { Change } from '@aic/protocol';
import { parse } from './abc.ts';
import { barLabel, build, PREFIX, sortKey, voiceLabel, type BarContent, type Model, type Type } from './model.ts';
import { barLength, compose, ENDS, measure, notesOf, splitBars, splitLyrics, warningsOf, type Part, type SplitBar } from './score.js';
import { bad, boolInput, cellProblem, got, isObject, keyInput, LIMIT, many, meterInput, onlyKeys, q, Reject, some, tempoInput } from './values.ts';

export type Input = Record<string, unknown>;
export interface Work { s: StateSnapshot; m: Model; e: Edit; input: Input; ctx: CallContext; fresh(k?: number): string }

/** 한 조작이 바꾼 record. */
export class Edit {
  private out = new Map<string, Change>();
  constructor(private s: StateSnapshot) {}
  get<C>(id: string): C { return (this.out.get(id)?.after ?? this.s.records[id].content) as C; }
  set(id: string, after: unknown) { const p = this.out.get(id); this.out.set(id, p ? { ...p, after } : { id, type: this.s.records[id].type, after }); }
  patch(id: string, part: object) { this.set(id, { ...this.get<object>(id), ...part }); }
  add(id: string, type: Type, after: unknown) { this.out.set(id, { id, type, prefix: PREFIX[type], after }); }
  remove(id: string) { this.out.set(id, { id, type: this.s.records[id].type, after: null }); }
  changes(): Change[] { return [...this.out.values()]; }
  after(): Model {
    const records = { ...this.s.records };
    for (const c of this.out.values()) { if (c.after === null) delete records[c.id]; else records[c.id] = { id: c.id, type: c.type, owner: null, content: c.after }; }
    return build({ ...this.s, records });
  }
}

// --- 성부와 마디 ---

export function voiceInput(m: Model, v: unknown, what: string): string {
  const named = m.voices.filter((x) => x.name && x.name === v);
  const hit = m.voices.find((x) => x.id === v) ?? (named.length === 1 ? named[0] : undefined);
  if (!hit) throw new Reject('TARGET_NOT_FOUND', `${what}: there is no voice ${got(v)}. Voices: ${some(m.voices.map((x) => voiceLabel(m, x.id))) || 'none yet. Add one with voice.add, or send a whole piece with score.load'}`);
  return hit.id;
}
export const voicesInput = (m: Model, v: unknown): string[] => (v === undefined ? m.voices.map((x) => x.id) : [...new Set((Array.isArray(v) ? v : [v]).map((x) => voiceInput(m, x, 'voices')))]);

export function barInput(m: Model, v: unknown, what: string): number {
  const i = typeof v === 'string' ? m.at.get(v) : undefined;
  if (i !== undefined) return i;
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : 0;
  const hint = m.bars[n - 1] ? `Bar ${n} is ${m.bars[n - 1].id}` : `There is no bar ${got(v)}${m.bars.length ? `. The bars go from ${m.bars[0].id} to ${m.bars[m.bars.length - 1].id}` : ', because the piece is empty'}`;
  throw new Reject('TARGET_NOT_FOUND', `${what} takes bar ids, not bar numbers. ${hint}`);
}
/** 마디의 순서를 악보의 차례로 준다. 받는 것: "b3", ["b3", "b4"], { from, to }. */
export function barsInput(m: Model, v: unknown, what = 'bars'): number[] {
  if (isObject(v)) {
    onlyKeys(v, ['from', 'to'], what);
    const [a, b] = [barInput(m, v.from, `${what}.from`), barInput(m, v.to, `${what}.to`)];
    if (b < a) throw bad(`${what}: ${barLabel(m, v.to as string)} comes before ${barLabel(m, v.from as string)}`);
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  }
  const l = Array.isArray(v) ? v : [v];
  if (v === undefined || !l.length) throw bad(`${what} is a bar id ("b3"), a list of them, or { "from": "b3", "to": "b6" }`);
  return [...new Set(l.map((x) => barInput(m, x, what)))].sort((a, b) => a - b);
}

interface Placed { id: string; order: string }
const leftKey = (x: Placed | undefined) => (x ? (x.id.startsWith('$') ? boundAfterOrder(x.order) : sortKey(x.order, x.id)) : undefined);
const rightKey = (x: Placed | undefined) => (x ? (x.id.startsWith('$') ? x.order : sortKey(x.order, x.id)) : undefined);
/** 두 record 사이에 놓일 순서 값 n 개. */
export function ordersBetween(left: Placed | undefined, right: Placed | undefined, n: number): string[] {
  let l = leftKey(left);
  const r = rightKey(right);
  return Array.from({ length: n }, () => { const o = orderBetween(l, r); l = boundAfterOrder(o); return o; });
}
/** after 뒤에 놓일 마디의 순서 값. 없으면 맨 뒤, null 이면 맨 앞이다. skip 은 옮기는 중인 마디다. */
export function placesInput(m: Model, after: unknown, n: number, skip = new Set<string>()): string[] {
  const list = m.bars.filter((b) => !skip.has(b.id));
  let at = after === null ? -1 : list.length - 1;
  if (after !== null && after !== undefined) {
    const { id } = m.bars[barInput(m, after, 'after')];
    at = list.findIndex((b) => b.id === id);
    if (at < 0) throw bad(`after: ${barLabel(m, id)} is one of the bars being moved`);
  }
  return ordersBetween(list[at], list[at + 1], n);
}

// --- 글과 가사 ---

export interface Cells { rows: Map<string, SplitBar[]>; lyrics: Map<string, string[][]>; count: number }
/** 성부마다의 ABC 글과 가사를 마디로 나눈다. */
export function cellsInput(w: Work): Cells {
  const { m, input } = w;
  const rows = new Map<string, SplitBar[]>();
  const lyrics = new Map<string, string[][]>();
  if (input.voices !== undefined) {
    if (!isObject(input.voices)) throw bad(`voices is { voiceId: ABC text }, with | between bars, for example { "v1": "C D E F | G4" }. Got: ${got(input.voices)}`);
    for (const [k, t] of Object.entries(input.voices)) {
      const id = voiceInput(m, k, 'voices');
      if (typeof t !== 'string') throw bad(`voices.${k} is ABC text. Got: ${got(t)}`);
      if (t.length > LIMIT.load) throw bad(`voices.${k} is longer than ${LIMIT.load} characters. Send the bars in several requests`);
      if (/(^|\n)\s*[wVKMLQTX]:/.test(t)) throw bad(`voices.${k} takes only notes and bar lines. Lyrics go in lyrics, and a key or meter change inside the notes is written [K:D] or [M:3/4]. A whole ABC piece goes to score.load`);
      const split = splitBars(t);
      rows.set(id, split.length ? split : [{ text: '', start: false, end: null, ending: null }]);
    }
  }
  if (input.lyrics !== undefined) {
    if (!isObject(input.lyrics)) throw bad(`lyrics is { voiceId: text }, with | between bars, "-" inside a word and a list for several verses, for example { "v1": "Twin-kle twin-kle | lit-tle star" }. Got: ${got(input.lyrics)}`);
    for (const [k, t] of Object.entries(input.lyrics)) {
      const verses: unknown[] = Array.isArray(t) ? t : [t];
      if (!verses.length || !verses.every((x) => typeof x === 'string')) throw bad(`lyrics.${k} is text or a list of text. Got: ${got(t)}`);
      if (verses.some((x) => /[%\u0000-\u001f]/.test(x as string))) throw bad(`lyrics.${k} cannot have a line break or %. Give several verses as a list`);
      lyrics.set(voiceInput(m, k, 'lyrics'), verses.map((x) => splitLyrics(x as string)));
    }
  }
  const music = [...rows].map(([k, r]) => [k, r.length] as const);
  if (new Set(music.map((x) => x[1])).size > 1) throw bad(`The voices do not have the same number of bars: ${music.map(([k, n]) => `${voiceLabel(m, k)} ${n}`).join(', ')}. Write | between bars in every voice, and a rest such as z4 where a voice is silent`);
  // 가사 끝의 세로줄은 마디를 만들지 않는다
  const verseBars = (v: string[]) => { let n = v.length; while (n > 1 && !v[n - 1]) n -= 1; return n; };
  return { rows, lyrics, count: Math.max(0, ...music.map((x) => x[1]), ...[...lyrics.values()].flat().map(verseBars)) };
}

export const BAR_FIELDS = ['start', 'end', 'ending', 'key', 'meter', 'tempo', 'newLine'];
/** 마디의 칸. 여러 마디면 end 는 마지막 마디에, 나머지는 첫 마디에 붙는다. */
export function barFields(input: Input): { first: Partial<BarContent>; last: Partial<BarContent> } {
  const first: Partial<BarContent> = {};
  const last: Partial<BarContent> = {};
  if (input.start !== undefined) {
    if (input.start !== null && input.start !== '|:' && typeof input.start !== 'boolean') throw bad(`start is "|:" for the start of a repeat, or null. Got: ${got(input.start)}`);
    first.start = Boolean(input.start);
  }
  if (input.end !== undefined) {
    if (input.end !== null && !ENDS.includes(input.end as string)) throw bad(`end is one of ${ENDS.map(q).join(', ')}. Got: ${got(input.end)}`);
    last.end = (input.end as string | null) ?? '|';
  }
  if (input.ending !== undefined) {
    const v = typeof input.ending === 'number' ? String(input.ending) : input.ending;
    if (v !== null && !(typeof v === 'string' && /^\d[\d,-]{0,9}$/.test(v))) throw bad(`ending is 1, 2 or "1,3", or null. Got: ${got(v)}`);
    first.ending = v as string | null;
  }
  for (const [k, read] of [['key', keyInput], ['meter', meterInput], ['tempo', tempoInput]] as const) if (input[k] !== undefined) first[k] = input[k] === null ? null : read(input[k], k);
  if (input.newLine !== undefined) first.newLine = boolInput(input.newLine, 'newLine');
  return { first, last };
}
/** 글에서 빼낸 마디줄과 조바꿈을 칸으로. 보통 마디줄은 아무것도 말하지 않은 것으로 본다. */
export function fieldsFromText(rows: SplitBar[]): Partial<BarContent> {
  const out: Partial<BarContent> = {};
  for (const r of rows) {
    if (r.start) out.start = true;
    if (r.end && r.end !== '|') out.end = r.end;
    if (r.ending) out.ending = r.ending;
    if (r.key) out.key = keyInput(r.key, 'A key change in the notes');
    if (r.meter) out.meter = meterInput(r.meter, 'A meter change in the notes');
    if (r.tempo) out.tempo = tempoInput(r.tempo, 'A tempo change in the notes');
  }
  return out;
}
/** 성부 하나의 글과 가사를 마디에 넣는다. undefined 는 그대로 둔다. */
export function putPart(parts: Part[], voice: string, text: string | undefined, lyrics: string | undefined): Part[] {
  const problem = text === undefined ? '' : cellProblem(text);
  if (problem) throw bad(`The music ${q(text!.slice(0, 60))} ${problem}`);
  const next: Part = { ...(parts.find((p) => p.voice === voice) ?? { voice, text: '' }), ...(text !== undefined ? { text } : {}) };
  if (lyrics !== undefined) { if (lyrics) next.lyrics = lyrics; else delete next.lyrics; }
  return [...parts.filter((p) => p.voice !== voice), next];
}
export const lyricsAt = (l: string[][] | undefined, i: number) => (l ? l.map((v) => v[i] ?? '').join('\n').replace(/\n+$/, '') : undefined);

// --- 알림 ---

const len = (x: number) => { for (const d of [1, 2, 4, 8, 16, 32, 64]) if (Math.abs(x * d - Math.round(x * d)) < 1e-6) return `${Math.round(x * d)}/${d}`; return x.toFixed(3); };
/** 바뀐 마디에서 이상해 보이는 것. 앞뒤 한 마디를 함께 읽어 이음줄과 마침이 온전하게 한다. */
export function notice(m: Model, ids: string[]): string {
  const want = new Set(ids);
  const every = m.bars.map((b, i) => (want.has(b.id) ? i : -1)).filter((i) => i >= 0);
  if (!every.length || !m.voices.length) return '';
  const room = Math.max(1, Math.floor(LIMIT.checked / m.voices.length));
  const at = every.filter((i) => i < every[0] + room);
  const rest = at.length < every.length ? ` Only bars ${at[0] + 1} to ${at[at.length - 1] + 1} were checked, because there are many.` : '';
  const c = compose(m.doc, { from: Math.max(0, at[0] - 1), to: at[at.length - 1] + 2 });
  const tune = parse(c);
  const sizes = measure(notesOf(tune, c));
  const name = (bar: string, voice: string) => `${barLabel(m, bar)}${m.voices.length > 1 ? `, ${voiceLabel(m, voice)}` : ''}`;
  const out: string[] = [];
  for (const w of warningsOf(tune, c)) if (w.cell && want.has(w.cell.bar)) out.push(`${name(w.cell.bar, w.cell.voice)}: ${w.what}${w.at ? ` at ${q(w.at)}` : ''}`);
  for (const i of at) {
    const b = m.bars[i];
    const full = barLength(m.states[i].meter);
    const parts = b.parts.filter((p) => p.text).map((p) => ({ p, size: sizes.get(`${b.id} ${p.voice}`) ?? { length: 0, sung: 0 } }));
    const same = parts.length > 0 && parts.every((x) => Math.abs(x.size.length - parts[0].size.length) < 1e-6);
    // 첫 마디는 못갖춘마디, 되풀이와 마지막 마디는 그것을 채우는 짧은 마디일 수 있다. 모든 성부가 같이 짧으면 알리지 않는다
    const short = same && (i === 0 || i === m.bars.length - 1 || b.end !== '|' || b.start) && parts[0].size.length < full;
    for (const { p, size } of parts) {
      if (full && !short && Math.abs(size.length - full) > 1e-6) out.push(`${name(b.id, p.voice)} is ${len(size.length)} long and the meter is ${m.states[i].meter}`);
      const words = (p.lyrics ?? '').split('\n')[0].replace(/\\-/g, '').split(/[\s-]+|(?=_)/).filter(Boolean).length;
      if (words > size.sung) out.push(`${name(b.id, p.voice)} has ${many(words, 'syllable')} for ${many(size.sung, 'note')}`);
    }
  }
  return out.length ? ` Check: ${out.slice(0, 8).join('; ')}${out.length > 8 ? `; and ${out.length - 8} more` : ''}.${rest}` : rest;
}
export function listed(m: Model, ids: string[]): string {
  const l = ids.map((id) => ({ id, n: m.at.get(id)! + 1 }));
  if (l.length === 1) return `bar ${l[0].n} (${l[0].id})`;
  return l.every((x, i) => i === 0 || x.n === l[i - 1].n + 1) ? `bars ${l[0].n} to ${l[l.length - 1].n} (${l[0].id} to ${l[l.length - 1].id})` : `bars ${some(l.map((x) => `${x.n} (${x.id})`), 12)}`;
}
