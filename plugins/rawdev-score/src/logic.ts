// 악보의 논리(docs/ko/history/draft_plugin_score.md). QuickJS 안에서 돌아가는 순수 함수들이다. rawdev 의 개인 플러그인이고 공식 플러그인이 아니다.
// 마디마다 record 하나이고 그 안에 모든 성부의 ABC 글이 든다. 화면과 같은 score.js 로 글을 이어 붙이고, 같은 abcjs 로 AI 의 그림을 그린다.
//
// 코어 계약(SDK 의 PluginLogic)의 선택 함수 둘도 둔다.
// - describeSelection: 화면이 보낸 고른 것(rawdev.score/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput: 마디 범위와 성부의 SVG.
import type { CallContext, Description, PluginLogic, ProjectFail, ProjectResult, StateSnapshot, Violation } from '@aic/plugin-sdk';
import type { ContentRef, PendingChange, PluginOutput, RecordValue, Scope } from '@aic/protocol';
import { drawAbc, node } from './abc.ts';
import { barsInput, voicesInput } from './input.ts';
import { barLabel, build, EMPTY, PREFIX, recordProblem, TYPES, voiceLabel, type Model, type OutputContent, type Type } from './model.ts';
import { operate } from './ops.ts';
import { describeSelection } from './pick.ts';
import { cellBoxes, compose } from './score.js';
import { LIMIT, many, q, Reject, some } from './values.ts';

export const PACKAGE_ID = 'rawdev.score';
export const VERSION = '0.1.0';
/** 플러그인 이름. manifest 의 title 과 같다. */
export const TITLE = 'Sheet Music';

type S = StateSnapshot;

// --- 참조와 검사 ---

function refsOf(r: RecordValue): ContentRef[] {
  const c = (r.content ?? {}) as Record<string, unknown>;
  const to = r.type === 'bar' ? ((c.parts as Array<{ voice: string }> | undefined) ?? []).map((p) => p.voice) : r.type === 'score' ? ((c.layout as string[] | undefined) ?? []).filter((t) => /^[a-z$]/i.test(t)) : [];
  return [...new Set(to)].map((x) => ({ from: r.id, to: x, kind: 'voice' }));
}

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => { out.push({ level: 'error', code, record, message }); };
  const { records } = candidate;
  for (const id of changed) { const r = records[id]; const p = r ? recordProblem(r) : ''; if (p) err(id, 'bad_record', `${r.type} ${id} is not valid: ${p}`); }
  if (out.length) return out;
  const all = Object.values(records);
  const first = changed.find((id) => records[id]) ?? all[0]?.id ?? '';
  for (const [type, max] of [['score', 1], ['voice', LIMIT.voices], ['bar', LIMIT.bars], ['output', LIMIT.outputs]] as const) { const n = all.filter((r) => r.type === type).length; if (n > max) err(first, `too_many_${type}s`, `A piece can have ${many(max, type)} (there would be ${n})`); }
  for (const r of all) for (const ref of refsOf(r)) if (records[ref.to]?.type !== 'voice') err(r.id, 'dangling_ref', `${r.type} ${r.id} points to the voice ${ref.to}, which does not exist`);
  const size = all.filter((r) => r.type === 'bar').reduce((n, r) => n + (r.content as { parts: Array<{ text: string; lyrics?: string }> }).parts.reduce((k, p) => k + p.text.length + (p.lyrics?.length ?? 0), 0), 0);
  if (size > LIMIT.total) err(first, 'too_long', `All bars together can have ${LIMIT.total} characters (there would be ${size})`);
  return out;
}

// --- 읽기 ---

/** 화면이 읽는 JSON. 화면은 이것을 그대로 score.js 의 compose 에 넣는다. */
const screenJson = (m: Model, only: Set<string> | null = null) => ({
  version: 1, scoreId: m.scoreId, score: m.doc.score, voices: m.voices,
  bars: m.bars.map((b, i) => ({ ...b, n: i + 1 })).filter((b) => !only || only.has(b.id)),
  outputs: m.outputs,
});

function barLines(m: Model, i: number, star: (id: string) => string): string[] {
  const b = m.bars[i];
  const marks = [b.start && '|:', b.ending && `ending ${b.ending}`, b.key && `key ${b.key}`, b.meter && `meter ${b.meter}`, b.tempo && `tempo ${b.tempo}`, b.newLine && 'new line', b.end !== '|' && `ends with ${b.end}`].filter(Boolean);
  const parts = m.voices.map((v) => ({ v, p: b.parts.find((p) => p.voice === v.id) }));
  const words = parts.filter((x) => x.p?.lyrics).flatMap((x) => x.p!.lyrics!.split('\n').map((l, k) => `  lyrics ${x.v.id}${k ? ` verse ${k + 1}` : ''}: ${l}`));
  return [`bar ${i + 1} (${b.id})${star(b.id)}${marks.length ? ` [${marks.join(', ')}]` : ''}`, ...parts.map(({ v, p }) => `  ${v.id}: ${p?.text || '(rest)'}`), ...words];
}
function headLines(m: Model, star: (id: string) => string): string[] {
  const { score } = m.doc;
  return [
    `${score.title ? q(score.title.replace(/\n/g, ' / ')) : 'A piece without a title'} (${m.scoreId})${star(m.scoreId)}${score.composer ? ` by ${score.composer}` : ''}. Key ${score.key}, meter ${score.meter}, unit ${score.unit} (a note without a number is this long), tempo ${score.tempo || 'not set'}, ${many(m.bars.length, 'bar')}, ${score.perLine} in a line.`,
    `Voices: ${m.voices.map((v) => `${v.id}${star(v.id)} ${q(v.name)} clef ${v.clef}${v.program ? ` program ${v.program}` : ''}${v.options ? ` ${v.options}` : ''}`).join(', ') || 'none yet'}.${score.layout.length ? ` Layout: ${score.layout.join(' ')}.` : ''}`,
    ...(score.header ? [`Extra header lines: ${score.header.split('\n').map(q).join(', ')}`] : []),
    ...(m.outputs.length ? [`Saved files: ${some(m.outputs.map((o) => `${o.id} ${q(o.name)} ${o.format} ${o.file}`), 20)}`] : []),
  ];
}

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const starred = new Set(mine.flatMap((p) => p.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star = (id: string) => (starred.has(id) ? ' *' : '');
  const m = build(s);
  const ids = scope?.targets?.length ? scope.targets : scope?.target !== undefined ? [scope.target] : [];
  if (!ids.length) {
    const text = m.bars.length ? m.bars.flatMap((_, i) => barLines(m, i, star)) : ['No bars yet. Write a whole piece with score.load, or add voices and bars.'];
    return { text: [...headLines(m, star), ...text].join('\n'), json: screenJson(m), scopeLabel: 'The whole piece' };
  }
  const records = new Set<string>();
  const lines = headLines(m, star);
  const bars = new Set<number>();
  for (const id of ids) {
    const type = s.records[id]?.type as Type | undefined;
    if (!type || !TYPES.includes(type)) throw new Reject('TARGET_NOT_FOUND', `There is no ${q(id.slice(0, 80))} in this piece. A scope is a bar id such as ${q(m.bars[0]?.id ?? 'b1')}, a voice id or ${q(m.scoreId)}`);
    records.add(id);
    if (type === 'bar') bars.add(m.at.get(id)!);
    if (type === 'voice') lines.push(`Voice ${voiceLabel(m, id)}, bar by bar: ${m.bars.map((b) => b.parts.find((p) => p.voice === id)?.text || '(rest)').join(' | ') || 'no bars yet'}`);
    if (type === 'output') { const o = m.outputs.find((x) => x.id === id)!; lines.push(`Saved file ${id}: ${q(o.name)}, ${o.format}, ${o.file}${o.bars ? `, ${o.bars.map((b) => barLabel(m, b)).join(' to ')}` : ''}`); }
  }
  for (const i of [...bars].sort((a, b) => a - b)) {
    const now = m.states[i];
    lines.push(...barLines(m, i, star));
    if (now.key !== m.doc.score.key || now.meter !== m.doc.score.meter) lines.push(`  (key ${now.key} and meter ${now.meter} are in effect here)`);
  }
  return { text: lines.join('\n'), json: screenJson(m, records), scopeLabel: ids.length === 1 ? (bars.size ? barLabel(m, ids[0]) : ids[0]) : `${ids.length} parts of the piece`, records: [...records] };
}

const WIDTH = 800;
const VIEW = ['from', 'to', 'voices'];
function renderOutput(s: S, req: { format: string; revision: string; view?: Record<string, unknown> }): PluginOutput | ProjectFail {
  if (req.format !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY', summary: `Sheet Music makes svg pictures (png is made from them). It does not make ${req.format}` };
  const m = build(s);
  const view = req.view ?? {};
  const other = Object.keys(view).filter((k) => !VIEW.includes(k));
  if (other.length) throw new Reject('INVALID_INPUT', `A view takes ${VIEW.join(', ')}. Not ${other.join(', ')}`);
  if (!m.bars.length) throw new Reject('INVALID_STATE', 'There are no bars to draw yet');
  const at = view.from === undefined && view.to === undefined ? m.bars.map((_, i) => i) : barsInput(m, { from: view.from ?? m.bars[0].id, to: view.to ?? m.bars[m.bars.length - 1].id }, 'view');
  const voices = voicesInput(m, view.voices);
  const few = `Use a view with fewer bars, for example { "from": ${q(m.bars[at[0]].id)}, "to": ${q(m.bars[Math.min(at[0] + 15, at[at.length - 1])].id)} }`;
  if (at.length * voices.length > LIMIT.drawn) throw new Reject('RESOURCE_LIMIT', `${many(at.length, 'bar')} with ${many(voices.length, 'voice')} are too many for one picture. ${few}`);
  const c = compose(m.doc, { from: at[0], to: at[at.length - 1] + 1, voices });
  const { tune, svg } = drawAbc(c, WIDTH);
  // 마디 번호. abcjs 의 번호는 못갖춘마디를 빼고 시작해 화면의 번호와 달라지므로 직접 적는다
  const seen = new Set<string>();
  for (const b of cellBoxes(tune, c)) if (!seen.has(b.bar)) { seen.add(b.bar); svg.appendChild(node('text', { x: Math.round(b.x0 + (m.bars[m.at.get(b.bar)!].ending ? 24 : 2)), y: Math.round(b.y0 - 14), 'font-size': 10, 'font-family': 'Helvetica', fill: '#1f6a8c' }, String(m.at.get(b.bar)! + 1))); }
  svg.insertBefore(node('rect', { x: 0, y: 0, width: '100%', height: '100%', fill: '#ffffff' }), svg.firstChild);
  const [w, h] = [Number(svg.attrs.width) || WIDTH, Number(svg.attrs.height) || 100];
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  const whole = at.length === m.bars.length && voices.length === m.voices.length;
  // 좌표의 소수를 줄여 크기를 낮춘다
  const content = svg.ser().replace(/font-family="Helvetica"/g, 'font-family="Arial, Helvetica, sans-serif"').replace(/\d+\.\d{3,}/g, (x) => String(Math.round(Number(x) * 100) / 100));
  if (content.length > 1_000_000) throw new Reject('RESOURCE_LIMIT', `The picture of ${many(at.length, 'bar')} is too large. ${few}`);
  return { ok: true, mediaType: 'image/svg+xml; charset=utf-8', fileName: `score-${req.revision}${whole ? '' : `-bars-${at[0] + 1}-${at[at.length - 1] + 1}`}.svg`, content };
}

// --- 설명 ---

const VOICES = '{ voiceId: ABC text }, with | between bars. Repeats and changes can be in the text: "|: C4 :|", "|1 C4 :|2 D4 |]", "[K:D] D4", "[M:3/4] C3"';
const LYRICS = '{ voiceId: text }, with | between bars, spaces between words, "-" inside a word, "_" to hold, "*" to skip a note. A list gives several verses';
const BARS = '"b3", ["b3", "b4"] or { "from": "b3", "to": "b6" }';
const FIELDS = { start: '"|:" when a repeat starts at the first of these bars, or null', end: '"|", "||", "|]" or ":|" at the end of the last of these bars', ending: 'First or second ending: 1, 2, or null', key: 'New key from the first of these bars, or null', meter: 'New meter from there, or null', tempo: 'New tempo from there, or null', newLine: 'true starts a new line at the first of these bars' };
const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: TITLE,
  markGuide: 'Plain text.',
  aiGuide: [
    'Sheet music for drafts, written in ABC notation. The person sees the music, listens, picks notes or bars and says what to change. You write and change the music. Speed of talking with the person matters more than finish. This is a personal plugin by rawdev, not an official AIC plugin.',
    'New piece: send it whole with score.load, as ordinary ABC with a header and [V:1] lines. To change it, send only the bars that change with bars.set, and only the voices that change. Never load the whole piece again for a small change.',
    'ABC in short: C D E F G A B is the octave from middle C, c d e the next one up, C, one down, c\' one up from c. A number makes a note longer: with unit 1/8, C is an eighth, C2 a quarter, C4 a half, C/ a sixteenth. z is a rest. [CEG]2 is a chord, (3CDE a triplet, C-|C a tie, (CDE) a slur, .C staccato, ^F sharp, _B flat, =F natural. "Am" in quotes before a note is a chord symbol. !f! !p! !crescendo(! !crescendo)! !fermata! are marks. Notes written without a space share a beam.',
    'Bars are stored one by one. Each has a number, which the person says and which changes when bars are added, and an id such as b12, which never changes. Operations take ids. read_concept gives both.',
    'Every voice must have the same bars. A bar must be as long as the meter: with 4/4 and unit 1/8 the numbers add up to 8. The answer of each operation names bars that are too short or too long, words ABC cannot read and lyrics that do not fit. Fix those before you go on.',
    'Two hands on a piano: two voices (treble and bass) and layout "{v1 v2}". Transposing: use bars.transpose instead of rewriting notes.',
    'You cannot hear the music. Do not say that it sounds good. Say what you wrote (the harmony, the rhythm, the range) and ask the person to play it and tell you. Picked notes come with the bar, the other voices and the chord symbols there.',
    'Text is enough to know the notes. Use read_image only to see how easy it is to read, about 8 bars at a time: { "from": "b1", "to": "b8" }.',
    'A bar, a voice or the piece can be linked to records on other screens of this work with core.link.add, for example a bar to the story scene it is for. When the person speaks of that scene, read only the link with read_concept { link }. For a range of bars, link from its first bar and write the range in the label.',
  ].join('\n'),
  operations: [
    { op: 'score.load', input: { abc: 'A whole piece in ABC: header lines, K: last, then the notes', replace: 'true to throw away the music that is there' }, summary: 'Write a whole new piece, or load ABC the person gave', example: { op: 'score.load', input: { abc: 'X:1\nT:Ode to Joy\nM:4/4\nL:1/4\nQ:1/4=110\n%%score {1 2}\nV:1 clef=treble name="Right hand"\nV:2 clef=bass name="Left hand"\nK:C\n[V:1] E E F G | G F E D | C C D E | E>D D2 |]\n[V:2] C,2 G,2 | G,,2 B,,2 | C,2 G,2 | G,,4 |]' } } },
    { op: 'score.set', input: { title: 'Title', composer: 'Composer', key: 'C, G, Bb, F#m, D dorian', meter: '4/4, 3/4, 6/8, C, C|, none', unit: 'Length of a note without a number: 1/4, 1/8, 1/16. Changing it changes every note', tempo: 'Quarter notes in a minute, or "3/8=90". null for none', perLine: 'Bars in a line, 1 to 12', layout: 'Voice groups: "{v1 v2}" brace, "[v1 v2]" bracket, "(v1 v2)" one staff. null for none', header: 'Other ABC header lines, such as "R:waltz"' }, summary: 'Change the values of the whole piece', example: { op: 'score.set', input: { title: 'Evening walk', tempo: 84 } } },
    { op: 'voice.add', input: { name: 'Name before the staff', clef: 'treble, bass, alto, tenor, perc, treble-8', program: 'MIDI instrument 0 to 127, for MIDI files. The screen plays one simple sound', options: 'Other ABC voice settings as name=value', after: 'Voice id, or null for the top. Last when left out' }, summary: 'Add a voice (a staff)', example: { op: 'voice.add', as: '$lh', input: { name: 'Left hand', clef: 'bass' } } },
    { op: 'voice.set', input: { id: 'Voice id', name: 'Name', clef: 'Clef', program: 'MIDI instrument', options: 'Other settings' }, summary: 'Change a voice', example: { op: 'voice.set', input: { id: 'v1', name: 'Flute', program: 73 } } },
    { op: 'voice.remove', input: { id: 'Voice id' }, summary: 'Remove a voice with its notes', example: { op: 'voice.remove', input: { id: 'v2' } } },
    { op: 'bars.add', input: { after: 'Bar id to put them after, or null for the beginning. At the end when left out', voices: VOICES, lyrics: LYRICS, ...FIELDS }, summary: 'Add bars. Voices that are left out rest', example: { op: 'bars.add', input: { after: 'b4', voices: { v1: 'G2 E2 | F E D2', v2: 'C,4 | G,,4' } } } },
    { op: 'bars.set', input: { bars: BARS, voices: `${VOICES}. One bar of text for each bar`, lyrics: LYRICS, ...FIELDS }, summary: 'Change bars. Only the voices and fields given change', example: { op: 'bars.set', input: { bars: { from: 'b3', to: 'b4' }, voices: { v2: '[C,E,G,]4 | [G,,B,,D,]4' } } } },
    { op: 'bars.remove', input: { bars: BARS }, summary: 'Remove bars in all voices', example: { op: 'bars.remove', input: { bars: 'b4' } } },
    { op: 'bars.move', input: { bars: BARS, after: 'Bar id, or null for the beginning' }, summary: 'Move bars', example: { op: 'bars.move', input: { bars: ['b4'], after: 'b1' } } },
    { op: 'bars.copy', input: { bars: BARS, after: 'Bar id, or null for the beginning. Right after the copied bars when left out', times: 'How many times, 1 to 32' }, summary: 'Copy bars', example: { op: 'bars.copy', input: { bars: { from: 'b1', to: 'b2' }, after: 'b4' } } },
    { op: 'bars.transpose', input: { semitones: 'Whole number. -12 is an octave down', bars: `${BARS}. All when left out`, voices: 'A list of voice ids. All when left out', key: 'The new key, only for the whole piece' }, summary: 'Move notes and chord symbols up or down', example: { op: 'bars.transpose', input: { semitones: 2, key: 'D' } } },
    { op: 'output.add', input: { file: 'File id such as file-3, already in this work', format: 'abc, mid, wav or musicxml', name: 'Name', bars: BARS }, summary: 'Keep a finished file with the piece. The screen does this when the person saves', example: { op: 'output.add', input: { file: 'file-3', format: 'mid', name: 'Ode to Joy.mid' } } },
    { op: 'output.remove', input: { id: 'Output id' }, summary: 'Take a file out of the outputs. The file stays in the work', example: { op: 'output.remove', input: { id: 'ex1' } } },
  ],
  views: [{ summary: 'Some bars, with their numbers above the first staff. Everything when left out', input: { from: 'First bar id', to: 'Last bar id', voices: 'A list of voice ids' }, example: { from: 'b1', to: 'b8' } }],
};

// --- 계약 ---

const run = <T>(f: () => T): T | { error: Reject['code']; summary: string } => {
  try {
    return f();
  } catch (e) {
    if (e instanceof Reject) return { error: e.code, summary: e.message };
    throw e;
  }
};

const logic: PluginLogic = {
  describe: () => DESCRIPTION,
  initialize: () => [{ id: '$~0.0', type: 'score', prefix: PREFIX.score, after: { ...EMPTY } }],
  plan: (state, op, ctx: CallContext) => run(() => operate(state, op, ctx)),
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'Sheet Music does not make text output for the AI to rewrite. It gives svg pictures' }),
  interpretSelection: () => ({ candidates: [] }),
  resolveTarget(state, target) {
    const r = state.records[target.id];
    if (!r || !TYPES.includes(r.type as Type)) return { found: false };
    const m = build(state);
    if (r.type === 'bar') return { found: true, label: barLabel(m, r.id) };
    if (r.type === 'voice') return { found: true, label: `voice ${voiceLabel(m, r.id)}` };
    if (r.type === 'score') return { found: true, label: m.doc.score.title ? `the piece ${q(m.doc.score.title)}` : 'the piece' };
    return { found: true, label: `file ${q((r.content as OutputContent).name)}` };
  },
  describeSelection: (state, input) => run(() => describeSelection(build(state), input)),
  renderOutput: (state, req) => run(() => renderOutput(state, req)),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
