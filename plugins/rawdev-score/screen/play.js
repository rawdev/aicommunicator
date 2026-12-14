// 듣기. 파형은 src/synth.js 가 계산하고, 브라우저의 소리 장치로 낸다. 재생하는 음의 요소에 색을 입힌다.
import { compose, soundOf } from '../src/score.js';
import { render } from '../src/synth.js';
import { toast } from './dom.js';

/** 이보다 긴 곡은 표본 속도를 반으로 낮춰 메모리를 아낀다(초). */
const LONG = 240;

/** 들을 음. items 가 있으면 고른 마디의 고른 성부와 음만, from 이 있으면 그 마디부터 끝까지, 없으면 곡 전체다. */
export function heardNotes(doc, { items = [], from = null, off = new Set(), speed = 1 }) {
  const at = new Map(doc.bars.map((b, i) => [b.id, i]));
  const picked = [...new Set(items.map((x) => at.get(x.bar)))].filter((n) => n !== undefined).sort((a, b) => a - b);
  // 고른 마디만 이어 붙인다. 되풀이를 빼고, 조와 박자와 빠르기는 앞에서 정해진 것을 적어 준다
  const composed = picked.length ? compose(pieces(doc, picked), { plain: true }) : compose(doc, from ? { from: at.get(from) } : {});
  const [tune] = ABCJS.parseOnly(composed.abc);
  const only = picked.length ? new Map() : null;
  if (only) for (const x of items) { const k = `${x.bar} ${x.voice}`; if (!only.has(k)) only.set(k, new Set()); only.get(k).add(x.i); }
  const starts = new Map();
  const { notes } = soundOf(tune, composed);
  const list = notes.filter((n) => {
    if (n.voice && off.has(n.voice)) return false;
    if (!only || !n.voice) return true;
    if (!n.bar) return [...only.keys()].some((k) => k.endsWith(` ${n.voice}`));
    const want = only.get(`${n.bar} ${n.voice}`);
    if (!want) return false;
    if (want.has(null)) return true;
    if (!starts.has(n.bar)) starts.set(n.bar, true);
    return want.has(app.noteIndex(n.bar, n.voice, n.from));
  });
  const first = only && list.length ? Math.min(...list.map((n) => n.t)) : 0;
  return list.map((n) => ({ ...n, t: (n.t - first) / speed, d: n.d / speed }));
}
let app = null;
/** 고른 마디만 담은 자료. 마디마다 그곳의 조와 박자와 빠르기를 적는다. */
function pieces(doc, picked) {
  let { key, meter, tempo } = doc.score;
  const bars = [];
  doc.bars.forEach((b, i) => { key = b.key ?? key; meter = b.meter ?? meter; tempo = b.tempo ?? tempo; if (picked.includes(i)) bars.push({ ...b, key, meter, tempo: tempo || null, ending: null }); });
  return { ...doc, bars };
}

export function makePlayer(theApp) {
  app = theApp;
  let context = null;
  let now = null;       // { source, notes, start, frame, lit }
  let asked = 0;

  const unlight = () => { for (const e of now?.lit ?? []) e.classList.remove('play'); };
  const stop = () => {
    asked += 1;
    app.preparing = false;
    if (now) { cancelAnimationFrame(now.frame); now.source.onended = null; try { now.source.stop(); } catch { /* 이미 끝났다 */ } unlight(); now = null; }
    app.playing = false;
    app.updateTools();
  };
  const follow = () => {
    if (!now) return;
    const t = context.currentTime - now.start;
    const lit = new Set();
    let first = null;
    for (const n of now.notes) { if (n.t > t) break; if (t < n.t + n.d && n.bar) { const x = app.noteAt(n.bar, n.voice, n.from); if (x) { for (const e of x.els) lit.add(e); first ??= x; } } }
    for (const e of now.lit) if (!lit.has(e)) e.classList.remove('play');
    for (const e of lit) if (!now.lit.has(e)) e.classList.add('play');
    now.lit = lit;
    if (first) app.reveal(first.box);
    now.frame = requestAnimationFrame(follow);
  };

  async function play(what) {
    stop();
    const turn = asked;
    let notes;
    try { notes = heardNotes(app.doc, { ...what, off: app.off, speed: app.speed }); } catch (err) { toast(`Could not read this music for playing: ${err.message}`, true); return; }
    if (!notes.length) { toast(app.off.size ? 'Nothing to play. The voices of these notes are off' : 'There are no notes to play here'); return; }
    // 사람이 누른 그때 켜야 브라우저가 소리를 허락한다
    try { context ??= new AudioContext(); void context.resume(); } catch { toast('This browser cannot play sound', true); return; }
    app.preparing = true;
    app.updateTools();
    const rate = notes[notes.length - 1].t > LONG ? 22050 : 44100;
    const x = await render(notes, rate, async () => { await new Promise((r) => { setTimeout(r, 0); }); return turn === asked; });
    if (!x || turn !== asked) return;
    const buffer = context.createBuffer(1, x.length, rate);
    buffer.copyToChannel(x, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = stop;
    const start = context.currentTime + 0.05;
    source.start(start);
    now = { source, notes, start, frame: 0, lit: new Set() };
    app.preparing = false;
    app.playing = true;
    app.updateTools();
    follow();
  }
  return { play, stop, relight: () => { if (now) now.lit = new Set(); } };
}
