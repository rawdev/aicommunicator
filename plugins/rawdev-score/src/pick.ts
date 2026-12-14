// 사람이 화면에서 고른 것(rawdev.score/selection-1)을 AI 가 읽을 글로 옮긴다(docs/ko/history/draft_plugin_score.md 6절 3번).
// 화면이 보낸 값은 믿지 않고 모양을 처음부터 본다. 고른 뒤 마디가 바뀌었으면 그때의 글과 지금 글을 함께 보인다.
//
// 내용: { v: 1, cells: [{ bar, voice, text, count, notes: null | [{ i, from, to, tone?, part? }] }] }
// text 는 고를 때 그 마디와 성부의 글, count 는 그 음표의 수다. notes 가 null 이면 마디 전체다. i 는 몇 번째 음표인지(0 부터), from 과 to 는 text 안의 위치,
// tone 은 화음에서 누른 음의 이름, part 는 'lyric' 이나 'chord' 다.
import { barLabel, voiceLabel, type Model } from './model.ts';
import { isObject, LIMIT, q, Reject } from './values.ts';

const MAX_CELLS = 600;
const MAX_NOTES = 400;
/** 글에 마디마다 적는 한도. 넘으면 나머지는 범위만 적는다. */
const SHOWN = 16;

interface Note { i: number; from: number; to: number; tone: string; part: '' | 'lyric' | 'chord' }
interface Cell { bar: string; voice: string; text: string; count: number; notes: Note[] | null }

function readPick(v: unknown): Cell[] {
  const bad = (what: string) => new Reject('INVALID_INPUT', `The selection from the screen has a wrong ${what}, so it cannot be read. Ask the person to pick again`);
  const isId = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 80;
  const int = (x: unknown, max: number): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= max;
  if (!isObject(v) || !Array.isArray(v.cells) || !v.cells.length || v.cells.length > MAX_CELLS) throw bad('list of bars');
  return v.cells.map((c: unknown) => {
    if (!isObject(c) || !isId(c.bar) || !isId(c.voice) || typeof c.text !== 'string' || c.text.length > LIMIT.cell || !int(c.count, 2000)) throw bad('bar');
    const { text } = c;
    if (c.notes !== null && !(Array.isArray(c.notes) && c.notes.length > 0 && c.notes.length <= MAX_NOTES)) throw bad('list of notes');
    const notes = (c.notes as unknown[] | null)?.map((n): Note => {
      if (!isObject(n) || !int(n.i, 2000) || !int(n.from, text.length) || !int(n.to, text.length) || n.to <= n.from) throw bad('note');
      const tone = typeof n.tone === 'string' && /^[\^_=]{0,2}[A-Ga-g][,']{0,6}$/.test(n.tone) ? n.tone : '';
      return { i: n.i, from: n.from, to: n.to, tone, part: n.part === 'lyric' || n.part === 'chord' ? n.part : '' };
    }) ?? null;
    return { bar: c.bar, voice: c.voice, text, count: c.count, notes: notes && notes.sort((a, b) => a.i - b.i) };
  });
}

/** 고른 음표를 "notes 2 to 3 of 5" 처럼 적는다. 떨어져 있으면 묶음마다 적는다. */
function noteText(c: Cell): string {
  const notes = c.notes!;
  const runs: Note[][] = [];
  for (const n of notes) { const r = runs[runs.length - 1]; if (r && n.i === r[r.length - 1].i + 1 && !n.tone && !n.part && !r[0].tone && !r[0].part) r.push(n); else runs.push([n]); }
  return runs.map((r) => {
    const [a, b] = [r[0], r[r.length - 1]];
    const text = c.text.slice(a.from, b.to).trim();
    if (a.part) return `the ${a.part === 'lyric' ? 'lyric under' : 'chord symbol at'} note ${a.i + 1} of ${c.count}: ${text}`;
    if (a.tone) return `the tone ${a.tone} in note ${a.i + 1} of ${c.count}: ${text}`;
    return `${r.length === 1 ? `note ${a.i + 1}` : `notes ${a.i + 1} to ${b.i + 1}`} of ${c.count}: ${text}`;
  }).join('; ');
}

export function describeSelection(m: Model, input: { selection: unknown }): { text: string; targets: string[]; gone: string[] } {
  const cells = readPick(input?.selection);
  const targets: string[] = [];
  const gone: string[] = [];
  const lines: string[] = [];
  const bars = [...new Set(cells.map((c) => c.bar))].sort((a, b) => (m.at.get(a) ?? 1e9) - (m.at.get(b) ?? 1e9));
  for (const id of bars) (m.at.has(id) ? targets : gone).push(id);
  const whole = (id: string) => m.voices.length > 1 && m.voices.every((v) => cells.some((c) => c.bar === id && c.voice === v.id && c.notes === null));

  // 모든 성부의 마디 전체를 이어서 골랐으면 한 줄로 적는다
  if (bars.length > 1 && !gone.length && bars.every(whole)) {
    const at = bars.map((b) => m.at.get(b)!);
    if (at.every((x, i) => i === 0 || x === at[i - 1] + 1)) lines.push(`Picked: bars ${at[0] + 1} to ${at[at.length - 1] + 1} (${bars[0]} to ${bars[bars.length - 1]}), all voices`);
  }
  const one = lines.length > 0;
  for (const id of bars.slice(0, SHOWN)) {
    const at = m.at.get(id);
    if (at === undefined) { lines.push(`Picked: bar ${id}, which was removed after it was picked. It was: ${cells.filter((c) => c.bar === id).map((c) => `${c.voice}: ${c.text}`).join(' / ')}`); continue; }
    const bar = m.bars[at];
    const textOf = (voice: string) => bar.parts.find((p) => p.voice === voice)?.text ?? '';
    const mine = cells.filter((c) => c.bar === id);
    if (whole(id)) { if (!one) lines.push(`Picked: ${barLabel(m, id)}, all voices`); } else for (const c of mine) lines.push(`Picked: ${barLabel(m, id)}, ${voiceLabel(m, c.voice)}, ${c.notes ? noteText(c) : 'the whole bar'}`);
    const changed = mine.filter((c) => m.voices.some((v) => v.id === c.voice) && textOf(c.voice) !== c.text);
    for (const c of changed) lines.push(`  This bar changed after it was picked. ${voiceLabel(m, c.voice)} was: ${c.text || '(rest)'}`);
    const now = m.states[at];
    lines.push(`  ${one ? barLabel(m, id) : 'The bar'} now (key ${now.key}, meter ${now.meter}): ${m.voices.map((v) => `${v.id}: ${textOf(v.id) || '(rest)'}`).join(' / ')}`);
    const words = bar.parts.filter((p) => p.lyrics).map((p) => `${p.voice}: ${p.lyrics!.replace(/\n/g, ' // ')}`);
    if (words.length) lines.push(`  Lyrics: ${words.join(' / ')}`);
    const chords = [...new Set(bar.parts.flatMap((p) => [...p.text.matchAll(/"([A-G][^"]*)"/g)].map((x) => x[1])))];
    if (chords.length) lines.push(`  Harmony: ${chords.join(', ')}`);
  }
  if (bars.length > SHOWN) lines.push(`and ${bars.length - SHOWN} more bars, to ${barLabel(m, bars[bars.length - 1])}. Read them with read_concept and their ids`);
  if (targets.length) lines.push(`Change them with bars.set { bars: ${q(targets.length === 1 ? targets[0] : 'ids')} }. The other bars stay.`.replace('"ids"', '[ids]'));
  return { text: lines.join('\n'), targets, gone };
}
