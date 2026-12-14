// 악보의 소리. 음마다 파형을 계산해 한 덩어리로 더한다. 녹음한 악기 소리를 쓰지 않으므로 파일도 허가도 필요 없다(draft_plugin_score.md 6절 4번).
// 배음 여섯을 더한 부드러운 건반 소리다. 누르는 순간이 크고 차츰 작아지며, 높은 음이 더 빨리 작아진다.

const TABLE = 2048;
let table = null;
/** 한 주기의 파형 둘: 누른 순간의 밝은 소리와 이어지는 부드러운 소리. */
function waves() {
  if (table) return table;
  const make = (parts) => { const x = new Float32Array(TABLE + 1); for (let i = 0; i <= TABLE; i += 1) parts.forEach((a, k) => { x[i] += a * Math.sin((2 * Math.PI * (k + 1) * i) / TABLE); }); return x; };
  table = { bright: make([0.3, 0.35, 0.22, 0.14, 0.08, 0.05]), soft: make([1, 0.28, 0.09, 0.03]) };
  return table;
}
const RELEASE = 0.12;

/** 소리가 나는 길이(초). 마지막 음의 여운까지다. */
export const soundLength = (notes) => notes.reduce((n, e) => Math.max(n, e.t + e.d), 0) + RELEASE + 0.25;

/** 음 하나를 표본에 더한다. */
function add(x, rate, note) {
  const { bright, soft } = waves();
  const from = Math.round(note.t * rate);
  const held = Math.round(note.d * rate);
  const tail = Math.round(RELEASE * rate);
  const n = Math.min(held + tail, x.length - from);
  const step = (440 * 2 ** ((note.pitch - 69) / 12) * TABLE) / rate;
  // 높은 음에서 배음이 표본 속도의 반을 넘으면 거친 소리가 난다. 밝은 소리를 줄인다
  const edge = note.pitch > 84 ? 0.15 : 0.5;
  const fade = Math.exp(-(0.9 + Math.max(0, note.pitch - 48) * 0.03) / rate);
  const quick = Math.exp(-9 / rate);
  const attack = Math.max(1, Math.round(0.004 * rate));
  const loud = 0.2 * note.velocity * (note.pitch < 48 ? 1.15 : 1);
  let [phase, body, strike] = [0, 1, edge];
  for (let i = 0; i < n; i += 1) {
    const at = phase | 0;
    let gain = loud;
    if (i < attack) gain *= i / attack;
    if (i > held) gain *= (1 - (i - held) / tail) ** 2;
    x[from + i] += (soft[at] * body + bright[at] * strike) * gain;
    body *= fade;
    strike *= quick;
    phase += step;
    if (phase >= TABLE) phase -= TABLE;
  }
}

/** 큰 값이 1 을 넘지 않게 줄인다. 조용한 곡을 키우지는 않는다. */
export function level(x) {
  let top = 0;
  for (let i = 0; i < x.length; i += 1) top = Math.max(top, Math.abs(x[i]));
  if (top > 0.95) { const k = 0.95 / top; for (let i = 0; i < x.length; i += 1) x[i] *= k; }
  return x;
}

/** 음의 목록(score.js 의 soundOf)을 표본으로. 긴 곡에서 화면이 멈추지 않게 음 몇백 개마다 step 을 기다린다. step 이 false 를 주면 그만두고 null 이다. */
export async function render(notes, rate = 44100, step = null) {
  const x = new Float32Array(Math.ceil(soundLength(notes) * rate));
  for (let i = 0; i < notes.length; i += 1) {
    add(x, rate, notes[i]);
    if (step && i % 200 === 199 && (await step(i / notes.length)) === false) return null;
  }
  return level(x);
}

/** 16비트 한 채널 WAV. */
export function wavOf(x, rate = 44100) {
  const v = new DataView(new ArrayBuffer(44 + x.length * 2));
  const text = (at, s) => { for (let i = 0; i < s.length; i += 1) v.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); v.setUint32(4, 36 + x.length * 2, true); text(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  text(36, 'data'); v.setUint32(40, x.length * 2, true);
  for (let i = 0; i < x.length; i += 1) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i])) * 32767, true);
  return v.buffer;
}
