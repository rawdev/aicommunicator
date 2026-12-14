// 상태에서 악보를 한 번 정리해 둔다(docs/ko/history/draft_plugin_score.md 3절). record 마다 칸의 모양을 보는 검사도 여기 있다.
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { RecordValue } from '@aic/protocol';
import { ENDS, stateAt, type Bar, type Doc, type ScoreHead, type Voice } from './score.js';
import { cellProblem, isObject, keyInput, LIMIT, meterInput, q, Reject, tempoInput, unitInput } from './values.ts';

export type Type = 'score' | 'voice' | 'bar' | 'output';
export const TYPES: Type[] = ['score', 'voice', 'bar', 'output'];
export const PREFIX: Record<Type, string> = { score: 's', voice: 'v', bar: 'b', output: 'ex' };
export const FORMATS = ['abc', 'mid', 'wav', 'musicxml'] as const;
export type Format = (typeof FORMATS)[number];

export type BarContent = Omit<Bar, 'id'> & { order: string };
export type VoiceContent = Omit<Voice, 'id'> & { order: string };
export interface OutputContent { file: string; format: Format; name: string; bars: [string, string] | null }
export const EMPTY: ScoreHead = { title: '', composer: '', key: 'C', meter: '4/4', unit: '1/8', tempo: '1/4=100', perLine: 4, layout: [], header: '' };

export interface Model {
  s: StateSnapshot;
  scoreId: string;
  doc: Doc;
  bars: Array<Bar & { order: string }>;
  voices: Array<Voice & { order: string }>;
  outputs: Array<OutputContent & { id: string }>;
  /** 마디 id 에서 순서(0 부터)로. */
  at: Map<string, number>;
  states: ReturnType<typeof stateAt>;
}

export const sortKey = (order: string, id: string) => `${order} ${id}`;
const list = <C>(s: StateSnapshot, type: Type) => Object.values(s.records).filter((r) => r.type === type).map((r) => ({ ...(r.content as C), id: r.id }));
const ordered = <T extends { id: string; order: string }>(l: T[]) => l.sort((a, b) => { const [x, y] = [sortKey(a.order, a.id), sortKey(b.order, b.id)]; return x < y ? -1 : x > y ? 1 : 0; });

export function build(s: StateSnapshot): Model {
  const [score] = list<ScoreHead>(s, 'score');
  const bars = ordered(list<BarContent>(s, 'bar'));
  const voices = ordered(list<VoiceContent>(s, 'voice'));
  const doc: Doc = { score: { ...EMPTY, ...score }, voices, bars };
  return { s, scoreId: score?.id ?? '', doc, bars, voices, outputs: list<OutputContent>(s, 'output'), at: new Map(bars.map((b, i) => [b.id, i])), states: stateAt(doc) };
}

export const voiceLabel = (m: Model, id: string) => { const v = m.voices.find((x) => x.id === id); return v?.name ? `${v.name} (${id})` : id; };
export const barLabel = (m: Model, id: string) => { const i = m.at.get(id); return i === undefined ? `bar ${id}` : `bar ${i + 1} (${id})`; };

/** record 하나의 모양. 문제가 없으면 빈 글이다. */
export function recordProblem(r: RecordValue): string {
  const c = r.content as Record<string, unknown>;
  if (!isObject(c)) return 'it is not an object';
  const text = (k: string, max: number) => (typeof c[k] === 'string' && (c[k] as string).length <= max ? '' : `${k} is not text of at most ${max} characters`);
  try {
    if (r.type === 'score') {
      keyInput(c.key, 'key'); meterInput(c.meter, 'meter'); unitInput(c.unit, 'unit'); if (c.tempo !== '') tempoInput(c.tempo, 'tempo');
      if (!Array.isArray(c.layout) || c.layout.length > 60 || !c.layout.every((x) => typeof x === 'string')) return 'layout is not a list of text';
      if (!Number.isInteger(c.perLine) || (c.perLine as number) < 1 || (c.perLine as number) > 12) return 'perLine is not 1 to 12';
      return text('title', 1000) || text('composer', 1000) || text('header', LIMIT.header);
    }
    if (r.type === 'voice') return text('name', LIMIT.text) || text('clef', 20) || text('options', LIMIT.text) || text('order', 400) || (Number.isInteger(c.program) ? '' : 'program is not a number');
    if (r.type === 'bar') {
      if (!Array.isArray(c.parts) || c.parts.length > LIMIT.voices) return 'parts is not a list';
      const seen = new Set<string>();
      for (const p of c.parts) {
        if (!isObject(p) || typeof p.voice !== 'string' || seen.has(p.voice)) return 'a part has no voice or the same voice twice';
        seen.add(p.voice);
        const x = cellProblem(p.text);
        if (x) return `the music of ${p.voice} ${x}`;
        if (p.lyrics !== undefined && (typeof p.lyrics !== 'string' || p.lyrics.length > LIMIT.lyrics || /[|\u0000-\u0009\u000b-\u001f%]/.test(p.lyrics))) return `the lyrics of ${p.voice} are not valid`;
      }
      if (!ENDS.includes(c.end as string)) return `end is not one of ${ENDS.join(' ')}`;
      if (c.key !== null) keyInput(c.key, 'key');
      if (c.meter !== null) meterInput(c.meter, 'meter');
      if (c.tempo !== null) tempoInput(c.tempo, 'tempo');
      if (c.ending !== null && !(typeof c.ending === 'string' && /^\d[\d,-]{0,9}$/.test(c.ending))) return 'ending is not a number such as 1 or 1,3';
      return typeof c.start === 'boolean' && typeof c.newLine === 'boolean' ? text('order', 400) : 'start and newLine are true or false';
    }
    if (r.type === 'output') return !FORMATS.includes(c.format as Format) ? 'format is not known' : typeof c.file === 'string' && /^file-\d+$/.test(c.file) ? text('name', LIMIT.text) : 'file is not a file id';
    return `the type ${q(r.type)} is not known`;
  } catch (e) {
    if (e instanceof Reject) return e.message;
    throw e;
  }
}
