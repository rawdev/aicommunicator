// 시간 막대의 계산(7.4절): 지금 보는 것의 길이와 프레임, 줄마다의 키, 순간과 구간과 키 고르기. DOM 을 쓰지 않는다.
import { TD } from '../src/draw.js';
import { motionName } from './pick.js';

/** 컷은 MP4 와 같은 초당 30장으로 본다. 클립은 자기 fps 다. */
export const SHOT_FPS = 30;
const round4 = (t) => TD.rnd(t, 4);

export const lengthOf = (ix, watch) => (watch?.shot ? ix.shots.get(watch.shot)?.length : watch?.clip ? ix.clips.get(watch.clip)?.length : 0) ?? 0;
export const fpsOf = (ix, watch) => (watch?.clip ? ix.clips.get(watch.clip)?.fps : SHOT_FPS) ?? SHOT_FPS;
/** 보는 것과 시각을 draw.js 의 when 으로. */
export const whenOf = (watch, now) => (watch?.shot ? { shot: watch.shot, t: now } : watch?.clip ? { clip: watch.clip, t: now } : watch?.pose ? { pose: watch.pose } : null);
export const frameOf = (t, fps) => Math.round(t * fps);
/** 가장 가까운 프레임의 시각. 끝은 프레임에 맞지 않아도 닿을 수 있다. */
export function snap(t, fps, length) {
  if (t >= length - 0.5 / fps) return length;
  return round4(TD.clamp(Math.round(t * fps) / fps, 0, length));
}
/** n 프레임 앞이나 뒤. 끝(프레임에 맞지 않는 곳)에서 뒤로 가면 그 앞의 프레임이다. */
export function step(t, n, fps, length) {
  const f = t * fps;
  const at = n > 0 ? Math.floor(f + 1e-3) : Math.ceil(f - 1e-3);
  const to = (at + n) / fps;
  return round4(TD.clamp(to > length - 1e-3 / fps ? length : to, 0, length));
}

/** 컷에서 트랙의 키가 보이는 시각들. 클립은 from 부터 나오므로 그만큼 당긴다. */
function keysIn(ix, watch, want) {
  const length = lengthOf(ix, watch);
  const out = new Set();
  const take = (clipId, from) => {
    for (const tr of ix.clips.get(clipId)?.tracks ?? []) if (want(tr.target)) for (const k of tr.keys) { const t = round4(k[0] - from); if (t >= 0 && t <= length) out.add(t); }
  };
  if (watch?.shot) for (const p of ix.shots.get(watch.shot)?.play ?? []) { if (p.clip) take(p.clip, p.from ?? 0); }
  else if (watch?.clip) take(watch.clip, 0);
  return [...out].sort((a, b) => a - b);
}

/**
 * 시간 막대의 줄 [{ id, name, picked, keys(시각) }]. 컷이면 카메라 줄이 먼저다. 아래 줄은 고른 것의 키이고, 고른 것이 없으면 이 컷이나 클립의 모든 움직임이다.
 * 자세를 보고 있으면 시간이 없으므로 줄도 없다.
 */
export function rowsOf(ix, watch, items) {
  if (!watch || watch.pose) return [];
  const rows = [];
  const length = lengthOf(ix, watch);
  if (watch.shot) rows.push({ id: 'camera', name: 'Camera', picked: false, keys: (ix.shots.get(watch.shot)?.camera ?? []).map((k) => round4(k.t)).filter((t) => t <= length) });
  else rows.push({ id: 'all', name: 'All motion', picked: false, keys: keysIn(ix, watch, () => true) });
  if (items.length) {
    const hit = (t) => items.some((x) => (x.prop !== undefined ? t.prop === x.prop : t.character === x.character && t.joint === x.joint));
    rows.push({ id: 'motion', name: items.length === 1 ? motionName(ix, items[0]) : `${items.length} picked`, picked: true, keys: keysIn(ix, watch, hit) });
  } else if (watch.shot) rows.push({ id: 'motion', name: 'Motion', picked: false, keys: keysIn(ix, watch, () => true) });
  return rows;
}

/** 고른 키: list([{ row, t }]), base(Shift 의 기준), span. 규칙은 장면의 고르기와 같고 Shift 는 같은 줄의 시간 차례다. */
export const emptyKeys = () => ({ list: [], base: null, span: [] });
const sameKey = (a, b) => Boolean(a && b) && a.row === b.row && a.t === b.t;
export function pickKey(keys, key, how, rows) {
  if (how === 'one' || (how === 'span' && !keys.base)) return { list: [key], base: key, span: [] };
  if (how === 'toggle') {
    if (keys.list.some((k) => sameKey(k, key))) return { list: keys.list.filter((k) => !sameKey(k, key)), base: sameKey(keys.base, key) ? null : keys.base, span: [] };
    return { list: [...keys.list, key], base: key, span: [] };
  }
  const kept = keys.list.filter((k) => !keys.span.some((s) => sameKey(s, k)));
  const [a, b] = [Math.min(keys.base.t, key.t), Math.max(keys.base.t, key.t)];
  const list = keys.base.row === key.row ? (rows.find((r) => r.id === key.row)?.keys ?? []).filter((t) => t >= a && t <= b).map((t) => ({ row: key.row, t })) : [key];
  return { list: [...kept.filter((k) => !list.some((x) => sameKey(x, k))), ...list], base: keys.base, span: list.filter((k) => !kept.some((x) => sameKey(x, k))) };
}
/** 다시 읽은 뒤에도 있는 키만 남긴다. 장면에서 다른 것을 골라 줄이 바뀐 것은 지우지 않는다(장면과 시간의 고르기는 따로 남는다, 7.4절 4번). */
export function keepKeys(ix, watch, keys) {
  const rows = rowsOf(ix, watch, []);
  const camera = rows.find((r) => r.id === 'camera')?.keys ?? [];
  const motion = rows.find((r) => r.id !== 'camera')?.keys ?? [];
  const there = (k) => Boolean(k) && (k.row === 'camera' ? camera : motion).includes(k.t);
  return { list: keys.list.filter(there), base: there(keys.base) ? keys.base : null, span: keys.span.filter(there) };
}

/** 재생: dt 초 뒤의 { watch, now, playing }. 컷은 끝에서 멈추고, through 면 다음 컷으로 넘어가며 남은 시간도 이어 쓴다. 클립은 처음부터 되풀이한다. */
export function advance(ix, watch, now, dt, through) {
  let at = now + dt;
  let w = watch;
  for (let length = lengthOf(ix, w); at >= length; length = lengthOf(ix, w)) {
    if (w.clip) return { watch: w, now: length > 0 ? at % length : 0, playing: length > 0 };
    const ids = [...ix.shots.keys()];
    const next = through ? ids[ids.indexOf(w.shot) + 1] : undefined;
    if (next === undefined) return { watch: w, now: length, playing: false };
    at -= length;
    w = { shot: next };
  }
  return { watch: w, now: at, playing: true };
}

/** 고른 순간을 적는 글: at 0.80 s, from 0.50 to 1.20 s. */
export const secText = (t) => `${t.toFixed(2)} s`;

/** 컷들을 차례로 이은 영상의 장면마다 { shot, t, first(컷의 첫 장면) }. 컷의 길이가 프레임에 맞지 않아도 전체 길이가 어긋나지 않게 이은 시간에서 잰다. */
export function movieFrames(shots, fps = SHOT_FPS) {
  const out = [];
  let start = 0;
  for (const s of shots) {
    const end = start + s.length;
    for (let k = out.length; k < Math.round(end * fps); k += 1) out.push({ shot: s.id, t: TD.clamp(k / fps - start, 0, s.length), first: out[out.length - 1]?.shot !== s.id });
    start = end;
  }
  return out;
}
