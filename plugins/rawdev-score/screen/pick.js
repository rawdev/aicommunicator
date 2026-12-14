// 고르기의 계산(draft_plugin_score.md 5절). 화면 요소를 모르는 순수한 함수다.
//
// 고른 것(pick): { items: [{ bar, voice, i, tone?, part? }], anchor }. i 가 null 이면 그 마디와 성부 전체다. i 는 그 칸의 몇 번째 음표인지다(0 부터).
// 악보(sheet): { bars: [id], voices: [id](보이는 차례), cells: Map("마디 성부" -> { text, notes: [{ i, from, to, at }] }) }. at 은 마디 안의 시각이다.
export const cellKey = (bar, voice) => `${bar} ${voice}`;
export const itemKey = (x) => `${x.bar} ${x.voice} ${x.i ?? '*'} ${x.tone ?? ''} ${x.part ?? ''}`;
export const emptyPick = () => ({ items: [], anchor: null });

const whole = (bar, voice) => ({ bar, voice, i: null });
/** 칸의 음표를 모두 골랐으면 마디 전체로 바꾸고, 전체를 고른 칸의 음표는 뺀다. 악보의 차례로 놓는다. */
export function tidy(sheet, items) {
  const by = new Map();
  for (const x of items) { const k = cellKey(x.bar, x.voice); if (!by.has(k)) by.set(k, new Map()); by.get(k).set(itemKey(x), x); }
  const out = [];
  for (const bar of sheet.bars) for (const voice of sheet.voices) {
    const list = [...(by.get(cellKey(bar, voice))?.values() ?? [])];
    if (!list.length) continue;
    const notes = sheet.cells.get(cellKey(bar, voice))?.notes ?? [];
    const plain = new Set(list.filter((x) => x.i !== null && !x.tone && !x.part).map((x) => x.i));
    if (list.some((x) => x.i === null) || (notes.length > 1 && plain.size === notes.length)) out.push(whole(bar, voice));
    else out.push(...list.sort((a, b) => a.i - b.i));
  }
  return out;
}
const isWhole = (pick, bar, voice) => pick.items.some((x) => x.bar === bar && x.voice === voice && x.i === null);

/** Ctrl: 고른 것이면 빼고 아니면 더한다. 전체를 고른 칸에서 음표 하나를 빼면 나머지 음표가 남는다. */
function toggle(sheet, pick, items) {
  const has = (x) => pick.items.some((y) => itemKey(y) === itemKey(x)) || (x.i !== null && isWhole(pick, x.bar, x.voice));
  if (!items.every(has)) return [...pick.items, ...items];
  let left = pick.items;
  for (const x of items) {
    if (x.i !== null && isWhole({ items: left }, x.bar, x.voice)) left = left.flatMap((y) => (y.bar === x.bar && y.voice === x.voice && y.i === null ? (sheet.cells.get(cellKey(x.bar, x.voice))?.notes ?? []).map((n) => ({ bar: x.bar, voice: x.voice, i: n.i })) : [y]));
    left = left.filter((y) => (x.i === null ? !(y.bar === x.bar && y.voice === x.voice) : !(y.bar === x.bar && y.voice === x.voice && y.i === x.i)));
  }
  return left;
}
/** Shift: 앞에 고른 것부터 지금 누른 것까지. 둘 가운데 하나가 마디 전체이면 마디로, 둘 다 음표면 시각으로 고른다. */
function span(sheet, from, to) {
  const order = (x) => sheet.bars.indexOf(x.bar);
  const time = (x) => sheet.cells.get(cellKey(x.bar, x.voice))?.notes.find((n) => n.i === x.i)?.at ?? 0;
  const before = (a, b) => order(a) - order(b) || (a.i === null || b.i === null ? 0 : time(a) - time(b));
  const [a, b] = before(from, to) <= 0 ? [from, to] : [to, from];
  const rows = [from, to].flatMap((x) => [sheet.voices.indexOf(x.voice), sheet.voices.indexOf(x.last ?? x.voice)]);
  const voices = sheet.voices.slice(Math.min(...rows), Math.max(...rows) + 1);
  const out = [];
  for (let n = order(a); n <= order(b); n += 1) for (const voice of voices) {
    const bar = sheet.bars[n];
    if (a.i === null || b.i === null) { out.push(whole(bar, voice)); continue; }
    for (const note of sheet.cells.get(cellKey(bar, voice))?.notes ?? []) if ((n > order(a) || note.at >= time(a) - 1e-6) && (n < order(b) || note.at <= time(b) + 1e-6)) out.push({ bar, voice, i: note.i });
  }
  return out;
}

/** 누르거나 끌어서 고른다. how 는 one, add(Ctrl), span(Shift) 이다. */
export function choose(sheet, pick, items, how) {
  if (!items.length) return how === 'one' ? emptyPick() : pick;
  // 마디 번호처럼 여러 성부를 한 번에 고른 것도 이어 고를 수 있게 첫 성부와 마지막 성부를 지닌다
  const anchor = { ...items[0], last: items[items.length - 1].voice };
  if (how === 'span' && pick.anchor && sheet.bars.includes(pick.anchor.bar)) return { items: tidy(sheet, span(sheet, pick.anchor, anchor)), anchor: pick.anchor };
  if (how === 'add') return { items: tidy(sheet, toggle(sheet, pick, items)), anchor };
  return { items: tidy(sheet, items), anchor };
}

/** 다시 읽은 뒤 남는 것. 지워졌거나 글이 바뀐 칸의 것은 뺀다. */
export function keepPick(before, after, pick) {
  const same = (x) => { const now = after.cells.get(cellKey(x.bar, x.voice)); return now && now.text === before.cells.get(cellKey(x.bar, x.voice))?.text; };
  const items = pick.items.filter(same);
  return items.length === pick.items.length ? pick : { items: tidy(after, items), anchor: null };
}

const MAX_RECORDS = 200;
/** 보낼 것: 논리의 describeSelection(src/pick.ts)이 읽는 모양이다. */
export function payloadOf(sheet, pick) {
  const by = new Map();
  for (const x of pick.items) { const k = cellKey(x.bar, x.voice); if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
  const cells = [...by].map(([k, items]) => {
    const { text, notes } = sheet.cells.get(k);
    return {
      bar: items[0].bar, voice: items[0].voice, text, count: notes.length,
      notes: items[0].i === null ? null : items.map((x) => { const n = notes[x.i]; return { i: x.i, from: n.from, to: n.to, ...(x.tone ? { tone: x.tone } : {}), ...(x.part ? { part: x.part } : {}) }; }),
    };
  });
  return { payload: { v: 1, cells }, records: [...new Set(cells.map((c) => c.bar))].slice(0, MAX_RECORDS) };
}

/** 고른 것을 사람이 읽을 짧은 말로. */
export function pickText(sheet, pick, nameOf) {
  const bars = [...new Set(pick.items.map((x) => sheet.bars.indexOf(x.bar) + 1))].sort((a, b) => a - b);
  const runs = [];
  for (const n of bars) { const r = runs[runs.length - 1]; if (r && n === r[1] + 1) r[1] = n; else runs.push([n, n]); }
  const voices = sheet.voices.filter((v) => pick.items.some((x) => x.voice === v));
  const notes = pick.items.filter((x) => x.i !== null);
  const [only] = pick.items;
  const what = pick.items.length === 1 && only.part ? `the ${only.part === 'lyric' ? 'lyric' : 'chord symbol'} at note ${only.i + 1}` : pick.items.length === 1 && only.tone ? `one tone (${only.tone}) of note ${only.i + 1}` : notes.length ? `${notes.length} note${notes.length === 1 ? '' : 's'}${notes.length < pick.items.length ? ' and whole bars' : ''}` : '';
  return { name: `${bars.length === 1 ? 'Bar' : 'Bars'} ${runs.map(([a, b]) => (a === b ? a : `${a} to ${b}`)).join(', ')}`, more: [sheet.voices.length === 1 ? '' : voices.length === sheet.voices.length ? 'all voices' : voices.map(nameOf).join(', '), what].filter(Boolean).join(', ') };
}
