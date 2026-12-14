// 악보의 조작(docs/ko/history/draft_plugin_score.md 4절). AI 는 익숙한 ABC 로 여러 마디를 한 번에 쓰고, 저장은 마디마다 된다.
// 요약에는 바뀐 마디와, 길이가 박자와 다른 마디, abcjs 가 읽지 못한 곳을 적는다. 초안 중인 마디가 있으므로 그것으로 거절하지 않는다.
import type { CallContext, StateSnapshot } from '@aic/plugin-sdk';
import type { Change } from '@aic/protocol';
import { abcjs } from './abc.ts';
import { BAR_FIELDS, barFields, barsInput, cellsInput, Edit, fieldsFromText, listed, lyricsAt, notice, ordersBetween, placesInput, putPart, voiceInput, voicesInput, type Input, type Work } from './input.ts';
import { barLabel, build, FORMATS, voiceLabel, type BarContent, type Format, type Model, type OutputContent, type VoiceContent } from './model.ts';
import { readAbc, type Part, type ScoreHead } from './score.js';
import { signature, transposeText } from './transpose.ts';
import { bad, cellProblem, clefInput, got, headerInput, intInput, isObject, keyInput, LIMIT, lineInput, many, meterInput, onlyKeys, q, Reject, some, tempoInput, unitInput } from './values.ts';

const room = (m: Model, n: number) => { if (m.bars.length + n > LIMIT.bars) throw new Reject('RESOURCE_LIMIT', `A piece has at most ${LIMIT.bars} bars (there would be ${m.bars.length + n})`); };

// --- 곡의 값 ---

const SCORE = ['title', 'composer', 'key', 'meter', 'unit', 'tempo', 'perLine', 'layout', 'header'];
const PAIR: Record<string, string> = { '}': '{', ']': '[', ')': '(' };
function layoutInput(m: Model, v: unknown): string[] {
  const tokens = typeof v === 'string' ? v.match(/[{}[\]()|]|[^\s{}[\]()|]+/g) ?? [] : v === null ? [] : null;
  if (!tokens) throw bad(`layout is how the voices are grouped, as in ABC %%score: "{v1 v2}" for a piano brace, "[v1 v2]" for a bracket, "(v1 v2)" for two voices on one staff. Got: ${got(v)}`);
  const out = tokens.map((t) => (/^[{}[\]()|]$/.test(t) ? t : voiceInput(m, t, 'layout')));
  const open: string[] = [];
  const seen = new Set<string>();
  for (const t of out) {
    if ('{[('.includes(t)) open.push(t);
    else if (PAIR[t]) { if (open.pop() !== PAIR[t]) throw bad(`layout: ${t} does not close what was opened`); } else if (t !== '|') { if (seen.has(t)) throw bad(`layout: ${t} is there twice`); seen.add(t); }
  }
  if (open.length) throw bad(`layout: ${open.pop()} is not closed`);
  const missing = m.voices.filter((x) => !seen.has(x.id));
  if (out.length && missing.length) throw bad(`layout must name every voice. Missing: ${some(missing.map((x) => voiceLabel(m, x.id)))}`);
  return out;
}

function optionsInput(v: unknown): string {
  const t = lineInput(v, 'options', null);
  if (t && !/^(\s*[a-z]+=("[^"\]]*"|[^\s"\]]+))+\s*$/i.test(t)) throw bad(`options is extra ABC voice settings as name=value, such as "stafflines=1" or "transpose=-2". Name, clef and program have their own fields. Got: ${got(v)}`);
  return t;
}

const OPERATIONS: Record<string, (w: Work) => string> = {
  'score.set'(w) {
    const { input, m, e } = w;
    onlyKeys(input, SCORE, 'score.set');
    const c: Partial<ScoreHead> = {};
    if (input.title !== undefined) c.title = lineInput(input.title, 'title', w.ctx);
    if (input.composer !== undefined) c.composer = lineInput(input.composer, 'composer', w.ctx);
    if (input.key !== undefined) c.key = keyInput(input.key, 'key');
    if (input.meter !== undefined) c.meter = meterInput(input.meter, 'meter');
    if (input.unit !== undefined) c.unit = unitInput(input.unit, 'unit');
    if (input.tempo !== undefined) c.tempo = input.tempo === null ? '' : tempoInput(input.tempo, 'tempo');
    if (input.perLine !== undefined) c.perLine = intInput(input.perLine, 'perLine', 1, 12);
    if (input.layout !== undefined) c.layout = layoutInput(m, input.layout);
    if (input.header !== undefined) c.header = headerInput(input.header, w.ctx);
    if (!Object.keys(c).length) throw bad(`score.set needs at least one of ${SCORE.join(', ')}`);
    e.patch(m.scoreId, c);
    const { score } = m.doc;
    const music = m.bars.length > 0;
    const more = [
      c.key && music && c.key !== score.key ? ' The note names stay, so notes without an accidental now sound in the new key. To move the music use bars.transpose.' : '',
      c.unit && music && c.unit !== score.unit ? ' Every note in every bar now counts in the new unit.' : '',
      music && (c.meter || c.unit) ? notice(e.after(), m.bars.map((b) => b.id)) : '',
    ].join('');
    return `Set ${Object.entries(c).map(([k, v]) => `${k} ${q(Array.isArray(v) ? v.join(' ') : String(v))}`).join(', ')}.${more}`;
  },

  'score.load'(w) {
    const { m, input, e, ctx } = w;
    onlyKeys(input, ['abc', 'replace'], 'score.load');
    if (typeof input.abc !== 'string' || !input.abc.trim()) throw bad('score.load needs abc, the whole piece as ABC text');
    if (input.abc.length > LIMIT.load) throw bad(`abc is at most ${LIMIT.load} characters (got ${input.abc.length}). Load the first part and add the rest with bars.add`);
    if (m.bars.length && input.replace !== true) throw new Reject('INVALID_STATE', `This piece already has ${many(m.bars.length, 'bar')}. To change some bars use bars.set. To throw all of it away and load the new text, add "replace": true`);
    if (!/^K:/m.test(input.abc)) throw bad('abc needs the header lines of ABC, ending with a key line such as K:C, before the notes');
    const read = readAbc(abcjs(), input.abc);
    if (!read.bars.length) throw bad('No bars were found in abc');
    if (read.bars.length > LIMIT.bars || read.voices.length > LIMIT.voices) throw new Reject('RESOURCE_LIMIT', `A piece has at most ${LIMIT.bars} bars and ${LIMIT.voices} voices (got ${read.bars.length} and ${read.voices.length})`);
    if (/^w:/m.test(input.abc) && read.bars.length * read.voices.length > LIMIT.sung) throw new Reject('RESOURCE_LIMIT', `This piece with lyrics is too long to load at once (${read.bars.length} bars, ${many(read.voices.length, 'voice')}). Load the first ${Math.floor(LIMIT.sung / read.voices.length)} bars and add the rest with bars.add`);
    for (const x of [...m.bars, ...m.voices]) e.remove(x.id);
    const left = [...read.left];
    /** 받지 못하는 값이면 or 로 두고, 빼놓은 것으로 적는다. */
    const soft = <T>(read_: () => T, or: T, what: string): T => { try { return read_(); } catch (x) { if (x instanceof Reject) { left.push(what); return or; } throw x; } };
    const ids = new Map(read.voices.map((v, i) => [v.id, w.fresh(i)]));
    const voiceOrders = ordersBetween(undefined, undefined, read.voices.length);
    read.voices.forEach((v, i) => e.add(ids.get(v.id)!, 'voice', {
      name: lineInput(v.name || (read.voices.length > 1 ? v.id : ''), 'a voice name', ctx), clef: soft(() => clefInput(v.clef, 'clef'), 'treble', `the clef ${v.clef}`), program: 0,
      options: soft(() => optionsInput(v.options), '', `the voice settings ${q(v.options)}`), order: voiceOrders[i],
    } satisfies VoiceContent));
    const made = ordersBetween(undefined, undefined, read.bars.length).map((order, i) => {
      const b = read.bars[i];
      const id = w.fresh(read.voices.length + i);
      const parts = b.parts.map((p) => { const x = cellProblem(p.text); if (x) throw bad(`Bar ${i + 1} cannot be loaded: its music ${x}`); return { ...p, voice: ids.get(p.voice)! }; });
      e.add(id, 'bar', {
        order, parts, start: b.start, end: b.end, ending: b.ending, newLine: false,
        key: b.key && soft(() => keyInput(b.key, 'key'), null, `the key ${b.key}`), meter: b.meter && soft(() => meterInput(b.meter, 'meter'), null, `the meter ${b.meter}`), tempo: b.tempo && soft(() => tempoInput(b.tempo, 'tempo'), null, `the tempo ${b.tempo}`),
      } satisfies BarContent);
      return id;
    });
    const h = read.score;
    const all = read.voices.every((v) => h.layout.includes(v.id));
    e.set(m.scoreId, {
      ...h, title: h.title.split('\n').map((t) => lineInput(t, 'title', ctx)).join('\n').slice(0, 1000), composer: lineInput(h.composer, 'composer', ctx),
      key: soft(() => keyInput(h.key, 'key'), 'C', `the key ${h.key}`), meter: soft(() => meterInput(h.meter, 'meter'), '4/4', `the meter ${h.meter}`), unit: soft(() => unitInput(h.unit, 'unit'), '1/8', `the unit ${h.unit}`),
      tempo: h.tempo ? soft(() => tempoInput(h.tempo, 'tempo'), '', `the tempo ${h.tempo}`) : '',
      layout: all ? h.layout.filter((t) => ids.has(t) || /^[{}[\]()|]$/.test(t)).map((t) => ids.get(t) ?? t) : [],
      header: soft(() => headerInput(h.header, ctx), '', 'the extra header lines'),
    } satisfies ScoreHead);
    return `Loaded ${many(made.length, 'bar')} and ${many(read.voices.length, 'voice')}: ${read.voices.map((v) => `${ids.get(v.id)} ${q(v.name || v.id)}`).join(', ')}. The bars are ${made[0]} to ${made[made.length - 1]}.${left.length ? ` Left out: ${some([...new Set(left)], 8)}.` : ''}${notice(e.after(), made)}`;
  },

  'voice.add'(w) {
    const { input, m, e } = w;
    onlyKeys(input, ['name', 'clef', 'program', 'options', 'after'], 'voice.add');
    if (m.voices.length >= LIMIT.voices) throw new Reject('RESOURCE_LIMIT', `A piece has at most ${LIMIT.voices} voices`);
    const after = input.after === undefined || input.after === null ? null : voiceInput(m, input.after, 'after');
    const at = input.after === null ? -1 : after ? m.voices.findIndex((v) => v.id === after) : m.voices.length - 1;
    const id = w.fresh(0);
    const name = lineInput(input.name ?? '', 'name', w.ctx);
    e.add(id, 'voice', { name, clef: clefInput(input.clef ?? 'treble', 'clef'), program: intInput(input.program ?? 0, 'program', 0, 127), options: optionsInput(input.options ?? ''), order: ordersBetween(m.voices[at], m.voices[at + 1], 1)[0] } satisfies VoiceContent);
    if (m.doc.score.layout.length) e.patch(m.scoreId, { layout: [...m.doc.score.layout, id] });
    return `Added the voice ${id}${name ? ` ${q(name)}` : ''}.${m.bars.length ? ' It rests in every bar until you write notes with bars.set.' : ''}`;
  },
  'voice.set'(w) {
    const { input, m, e } = w;
    onlyKeys(input, ['id', 'name', 'clef', 'program', 'options'], 'voice.set');
    const id = voiceInput(m, input.id, 'id');
    const c: Partial<VoiceContent> = {};
    if (input.name !== undefined) c.name = lineInput(input.name, 'name', w.ctx);
    if (input.clef !== undefined) c.clef = clefInput(input.clef, 'clef');
    if (input.program !== undefined) c.program = intInput(input.program, 'program', 0, 127);
    if (input.options !== undefined) c.options = optionsInput(input.options);
    if (!Object.keys(c).length) throw bad('voice.set needs at least one of name, clef, program, options');
    e.patch(id, c);
    return `Changed the voice ${id}: ${Object.entries(c).map(([k, v]) => `${k} ${q(String(v))}`).join(', ')}.`;
  },
  'voice.remove'(w) {
    const { input, m, e } = w;
    onlyKeys(input, ['id'], 'voice.remove');
    const id = voiceInput(m, input.id, 'id');
    e.remove(id);
    let layout = m.doc.score.layout.filter((t) => t !== id);
    // 성부가 하나도 남지 않은 묶음은 없앤다
    for (let i = 0; i < layout.length - 1; i += 1) if (PAIR[layout[i + 1]] === layout[i]) { layout = [...layout.slice(0, i), ...layout.slice(i + 2)]; i = -1; }
    if (m.doc.score.layout.length) e.patch(m.scoreId, { layout });
    const had = m.bars.filter((b) => b.parts.some((p) => p.voice === id));
    for (const b of had) e.patch(b.id, { parts: b.parts.filter((p) => p.voice !== id) });
    return `Removed the voice ${voiceLabel(m, id)} and its notes in ${many(had.length, 'bar')}.`;
  },

  'bars.add'(w) {
    const { input, m, e } = w;
    onlyKeys(input, ['after', 'voices', 'lyrics', ...BAR_FIELDS], 'bars.add');
    const c = cellsInput(w);
    if (!c.rows.size) throw bad(`bars.add needs voices: { voiceId: ABC text }, with | between bars. Voices: ${some(m.voices.map((x) => voiceLabel(m, x.id))) || 'none yet. Add one with voice.add, or send a whole piece with score.load'}`);
    const rows = [...c.rows.values()];
    const n = rows[0].length;
    if (c.count > n) throw bad(`The lyrics have more bars (${c.count}) than the notes (${n})`);
    room(m, n);
    const { first, last } = barFields(input);
    const ids = placesInput(m, input.after, n).map((order, i) => {
      const id = w.fresh(i);
      let parts: Part[] = [];
      for (const v of m.voices) { const row = c.rows.get(v.id)?.[i]; const words = lyricsAt(c.lyrics.get(v.id), i); if (row || words) parts = putPart(parts, v.id, row?.text ?? '', words); }
      e.add(id, 'bar', { order, parts, start: false, end: '|', ending: null, key: null, meter: null, tempo: null, newLine: false, ...fieldsFromText(rows.map((r) => r[i])), ...(i === 0 ? first : {}), ...(i === n - 1 ? last : {}) } satisfies BarContent);
      return id;
    });
    const after = e.after();
    const silent = m.voices.filter((v) => !c.rows.has(v.id));
    return `Added ${listed(after, ids)}.${silent.length ? ` ${some(silent.map((v) => voiceLabel(m, v.id)))} rest${silent.length === 1 ? 's' : ''} there.` : ''}${notice(after, ids)}`;
  },
  'bars.set'(w) {
    const { input, m, e } = w;
    onlyKeys(input, ['bars', 'voices', 'lyrics', ...BAR_FIELDS], 'bars.set');
    const at = barsInput(m, input.bars);
    const c = cellsInput(w);
    const rows = [...c.rows.values()];
    const { first, last } = barFields(input);
    for (const [k, r] of c.rows) if (r.length !== at.length) throw bad(`bars names ${many(at.length, 'bar')}, but the text for ${voiceLabel(m, k)} has ${r.length}. Write one | between bars. To add bars use bars.add`);
    if (c.count > at.length) throw bad(`bars names ${many(at.length, 'bar')}, but the lyrics have ${c.count}`);
    if (!c.rows.size && !c.lyrics.size && !Object.keys(first).length && !Object.keys(last).length) throw bad(`bars.set needs voices, lyrics or one of ${BAR_FIELDS.join(', ')}`);
    const ids = at.map((i, k) => {
      const b = m.bars[i];
      let { parts } = b;
      for (const [v, r] of c.rows) parts = putPart(parts, v, r[k].text, undefined);
      for (const [v, l] of c.lyrics) parts = putPart(parts, v, undefined, lyricsAt(l, k));
      e.patch(b.id, { parts, ...fieldsFromText(rows.map((r) => r[k])), ...(k === 0 ? first : {}), ...(k === at.length - 1 ? last : {}) });
      return b.id;
    });
    const after = e.after();
    const what = [...new Set([...c.rows.keys(), ...c.lyrics.keys()])].map((v) => voiceLabel(m, v));
    return `Changed ${listed(after, ids)}${what.length && m.voices.length > 1 ? ` in ${some(what)}` : ''}.${notice(after, ids)}`;
  },
  'bars.remove'(w) {
    const { input, m, e } = w;
    onlyKeys(input, ['bars'], 'bars.remove');
    const at = barsInput(m, input.bars);
    for (const i of at) e.remove(m.bars[i].id);
    const lost = at.some((i) => m.bars[i].key || m.bars[i].meter || m.bars[i].tempo);
    return `Removed ${listed(m, at.map((i) => m.bars[i].id))}. The piece now has ${many(m.bars.length - at.length, 'bar')}.${lost ? ' A change of key, meter or tempo was in them, so check the bars after them.' : ''}`;
  },
  'bars.move'(w) {
    const { input, m, e } = w;
    onlyKeys(input, ['bars', 'after'], 'bars.move');
    if (input.after === undefined) throw bad('bars.move needs after: a bar id, or null for the beginning');
    const ids = barsInput(m, input.bars).map((i) => m.bars[i].id);
    placesInput(m, input.after, ids.length, new Set(ids)).forEach((order, i) => e.patch(ids[i], { order }));
    return `Moved. They are now ${listed(e.after(), ids)}.`;
  },
  'bars.copy'(w) {
    const { input, m, e } = w;
    onlyKeys(input, ['bars', 'after', 'times'], 'bars.copy');
    const from = barsInput(m, input.bars);
    const n = from.length * intInput(input.times ?? 1, 'times', 1, 32);
    room(m, n);
    const after = input.after === undefined ? m.bars[from[from.length - 1]].id : input.after;
    const ids = placesInput(m, after, n).map((order, i) => {
      const { id: _, ...c } = m.bars[from[i % from.length]];
      const id = w.fresh(i);
      e.add(id, 'bar', { ...c, order } satisfies BarContent);
      return id;
    });
    return `Copied ${listed(m, from.map((i) => m.bars[i].id))} as ${listed(e.after(), ids)}.`;
  },
  'bars.transpose'(w) {
    const { input, m, e } = w;
    onlyKeys(input, ['bars', 'voices', 'semitones', 'key'], 'bars.transpose');
    const at = input.bars === undefined ? m.bars.map((_, i) => i) : barsInput(m, input.bars);
    if (!at.length) throw new Reject('INVALID_STATE', 'The piece has no bars yet');
    const voices = voicesInput(m, input.voices);
    const n = intInput(input.semitones, 'semitones (below 0 is down, 12 is an octave)', -48, 48);
    const key = input.key === undefined ? null : keyInput(input.key, 'key');
    const all = at.length === m.bars.length && voices.length === m.voices.length;
    if (key && !all) throw bad('key goes with the whole piece: leave bars and voices out. For some bars, transpose them without key');
    if (key && m.bars.some((b) => b.key)) throw bad(`This piece changes its key inside (${some(m.bars.filter((b) => b.key).map((b) => barLabel(m, b.id)), 5)}). Transpose without key, or take those changes out with bars.set { key: null } first`);
    for (const i of at) {
      const b = m.bars[i];
      const from = signature(m.states[i].key)!;
      const to = key ? signature(key)! : from;
      e.patch(b.id, { parts: b.parts.map((p) => {
        if (!voices.includes(p.voice) || !p.text) return p;
        const text = transposeText(p.text, n, from, to);
        const x = cellProblem(text);
        if (x) throw bad(`After transposing, the music of ${barLabel(m, b.id)} ${x}`);
        return { ...p, text };
      }) });
    }
    if (key) e.patch(m.scoreId, { key });
    const some_ = `${listed(m, at.map((i) => m.bars[i].id))}${voices.length < m.voices.length ? ` in ${some(voices.map((v) => voiceLabel(m, v)))}` : ''}`;
    return `Moved ${all ? 'the whole piece' : some_} ${n < 0 ? 'down' : 'up'} ${many(Math.abs(n), 'semitone')}${key ? ` into ${key}` : ''}.`;
  },

  'output.add'(w) {
    const { input, m, e } = w;
    onlyKeys(input, ['file', 'format', 'name', 'bars'], 'output.add');
    if (typeof input.file !== 'string' || !/^file-\d+$/.test(input.file)) throw bad(`file is the id of a file of this work, such as file-3. Got: ${got(input.file)}`);
    if (!FORMATS.includes(input.format as Format)) throw bad(`format is one of ${FORMATS.join(', ')}. Got: ${got(input.format)}`);
    const at = input.bars === undefined ? null : barsInput(m, input.bars);
    const name = lineInput(input.name ?? '', 'name', w.ctx);
    // 같은 이름으로 다시 저장하면 앞의 것을 바꾼다. 결과물의 목록이 끝없이 늘지 않게 한다
    const old = m.outputs.find((o) => o.name === name && o.format === input.format);
    if (!old && m.outputs.length >= LIMIT.outputs) throw new Reject('RESOURCE_LIMIT', `A piece keeps at most ${LIMIT.outputs} files. Remove some with output.remove`);
    const c: OutputContent = { file: input.file, format: input.format as Format, name, bars: at ? [m.bars[at[0]].id, m.bars[at[at.length - 1]].id] : null };
    const id = old?.id ?? w.fresh(0);
    if (old) e.set(id, c); else e.add(id, 'output', c);
    return `Kept ${input.file} (${c.format}) as ${id}${name ? ` ${q(name)}` : ''}.`;
  },
  'output.remove'(w) {
    const { input, m, e } = w;
    onlyKeys(input, ['id'], 'output.remove');
    if (!m.outputs.some((o) => o.id === input.id)) throw new Reject('TARGET_NOT_FOUND', `There is no output ${got(input.id)}. Outputs: ${some(m.outputs.map((o) => o.id)) || 'none'}`);
    e.remove(input.id as string);
    return `Took ${input.id} out of the outputs. The file stays in the work.`;
  },
};

export function operate(s: StateSnapshot, op: { op: string; as?: string; input?: Input }, ctx: CallContext): { changes: Change[]; summary: string } {
  const handler = Object.hasOwn(OPERATIONS, op.op) ? OPERATIONS[op.op] : undefined;
  if (!handler) throw bad(`Unknown operation ${op.op}. Operations: ${Object.keys(OPERATIONS).join(', ')}`);
  const input = op.input ?? {};
  if (!isObject(input)) throw bad('input is an object');
  const e = new Edit(s);
  // k 가 0 이면 이 조작의 첫 새 record 이고 AI 가 준 이름(as)을 쓴다
  const fresh = (k = 0) => (k === 0 && op.as ? op.as : `$~${ctx.stepIndex}.${k}`);
  const summary = handler({ s, m: build(s), e, input, ctx, fresh });
  return { changes: e.changes(), summary };
}
