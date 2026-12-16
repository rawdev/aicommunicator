// 파형 그림(docs/ko/plugins/sfx.md 3.1절, 6절). 위는 파형, 아래는 층마다 막대와 높이 곡선, 맨 아래는 시간 눈금이다.
// 논리는 QuickJS 에서 한 번 부름이 빨리 끝나야 한다(한도는 10초, 아래 값을 정할 때는 2초). 그래서 그림을 그릴 때는 표본 수(rate)를 낮춘다. 한 번 부름에서 만드는 표본은
// 모두 합쳐 120,000 을 넘지 않고, 층이 많은 효과음은 층마다 만드는 값이 따로 들므로 층의 일(층의 길이에 파형마다의 무게를 곱한 것)도
// 합쳐 WORK_BUDGET 을 넘지 않게 한다. 8,000 아래로는 내리지 않고, 그래도 넘치는 효과음은 그림 대신 짧은 글을 적는다.
import { synthLayer, synthSound, type LayerContent, type LayerNode, type SoundNode } from './model.ts';
import { WAVE_WORD } from './read.ts';
import { SFX_RATE, sfxCurveAt, sfxLength, sfxPeak, sfxPeaks, sfxRender, sfxSorted, type SortedPoint } from './synth.js';
import { fmt, sec } from './values.ts';

/** 한 번 부름에서 만드는 효과음 표본의 합(3.1절). */
export const SAMPLE_BUDGET = 120_000;
/**
 * 한 번 부름에서 만드는 층 표본의 무게 합. 무게 1 은 단순한 파형 층의 표본 하나다. QuickJS 에서 약 3.7µs 라 이 한도는 0.75초 안팎이다
 * (2026-12-01 이 컴퓨터에서 잼: 네모파 2.72초 443ms, 배음 32개 1초 605ms, 층 넷과 필터 1초 643ms).
 */
export const WORK_BUDGET = 200_000;
export const MIN_RATE = 8000;

/** 그림 하나에 그릴 효과음. only 가 있으면 그 층만 그린다(끈 층이어도 켜고 그린다). */
export interface Job {
  sound: SoundNode;
  only?: string;
}

/** 층 표본 하나의 무게. harmonics 는 배음마다 sin 을 하나씩 더 부르고, 필터와 떨림도 조금 더 든다. */
export function layerWeight(c: LayerContent): number {
  let w = 1;
  if (c.wave === 'harmonics') w += 0.085 * Math.max(1, (c.harmonics ?? [1]).filter((x) => x > 0).length);
  if (c.filter) w += 0.15;
  if (c.vibrato && c.vibrato.rate > 0 && c.vibrato.depth > 0) w += 0.1;
  return w;
}

/** 그 그림에서 소리를 내는 층. only 면 그 층만, 끈 층이어도 켠다. */
export function jobLayers(job: Job): LayerNode[] {
  if (job.only) return job.sound.layers.filter((l) => l.id === job.only).map((l) => ({ id: l.id, c: { ...l.c, mute: false } }));
  return job.sound.layers.filter((l) => !l.c.mute);
}

/** 1 Hz 당 드는 표본 수(초)와 일. */
function jobCost(job: Job): { seconds: number; work: number } {
  const layers = jobLayers(job);
  const seconds = sfxLength(synthSound(job.sound.c), layers.map(synthLayer));
  if (seconds === 0) return { seconds: 0, work: 0 };
  const echo = job.sound.c.echo ? 0.25 : 0;
  return { seconds, work: layers.reduce((a, l) => a + l.c.length * layerWeight(l.c), 0) + seconds * (0.25 + echo) };
}

export interface Plan {
  rate: number;
  /** 그릴 수 있으면 참. 소리가 없는 효과음도 참이다(만들 것이 없다). */
  fits: boolean[];
  /** 혼자 그려도 한도를 넘는 것. */
  heavy: boolean[];
}

/**
 * 그림 여럿의 표본 수. rate = min(44100, 120000 / 길이의 합, WORK_BUDGET / 일의 합) 이고 8,000 아래로 내리지 않는다(3.1절). 8,000 으로
 * 혼자 그려도 넘치는 것은 셈에서 빼서, 다른 효과음의 그림이 그것 때문에 거칠어지지 않게 한다. 그 뒤로 차례대로 남은 한도에 드는 것만 그린다.
 */
export function planRenders(jobs: readonly Job[]): Plan {
  const costs = jobs.map(jobCost);
  const heavy = costs.map((c) => c.seconds * MIN_RATE > SAMPLE_BUDGET || c.work * MIN_RATE > WORK_BUDGET);
  const light = costs.filter((_, i) => !heavy[i]);
  const seconds = light.reduce((a, c) => a + c.seconds, 0);
  const work = light.reduce((a, c) => a + c.work, 0);
  let rate = SFX_RATE;
  if (seconds > 0) rate = Math.min(rate, Math.floor(SAMPLE_BUDGET / seconds / 100) * 100);
  if (work > 0) rate = Math.min(rate, Math.floor(WORK_BUDGET / work / 100) * 100);
  rate = Math.max(MIN_RATE, rate);
  let usedS = 0;
  let usedW = 0;
  const fits = costs.map((c, i) => {
    if (c.seconds === 0) return true;
    if (heavy[i]) return false;
    const s = c.seconds * rate;
    const w = c.work * rate;
    if (usedS + s > SAMPLE_BUDGET || usedW + w > WORK_BUDGET) return false;
    usedS += s;
    usedW += w;
    return true;
  });
  return { rate, fits, heavy };
}

export interface Rendered {
  samples: Float64Array;
  rate: number;
  peak: number;
}

export function renderJob(job: Job, rate: number): Rendered {
  const samples = sfxRender(synthSound(job.sound.c), jobLayers(job).map(synthLayer), { rate });
  return { samples, rate, peak: sfxPeak(samples) };
}

/**
 * 그림 대신 적는 글(3.1절). 다른 효과음과 함께라서 넘친 것은 혼자 보라고 하고, 혼자서도 넘치는 효과음은 층 하나씩 보라고 한다.
 * 층 하나로도 넘치면(길고 배음이 많은 층) 그릴 수 없다고만 적는다. 글(read_concept)은 그래도 값을 그대로 보인다.
 */
export function tooLongNote(job: Job, heavy: boolean): string {
  if (!heavy) return `Too long to draw in one call together with the other sounds, view it alone: { "sound": "${job.sound.id}" }`;
  const layers = jobLayers(job);
  if (layers.length > 1) return `Too heavy to draw in one call with all ${layers.length} playing layers. View one layer at a time: { "sound": "${job.sound.id}", "layer": "${layers[0].id}" }`;
  return 'Too heavy to draw in one call (a long layer with many harmonics). Its settings in read_concept are exact; ask the person to listen';
}

// --- SVG ---

const W = 800;
const X0 = 12;
const X1 = W - 12;
const COLOR = {
  back: '#ffffff',
  text: '#263238',
  dim: '#78909c',
  grid: '#cfd8dc',
  peak: '#8f9be0',
  rms: '#3b4cc0',
  clip: '#d32f2f',
  bar: '#e8eaf6',
  barLine: '#3b4cc0',
  vol: '#9fa8da',
  pitch: '#1a237e',
  cutoff: '#00897b',
  mark: '#ffb300',
  muted: '#eceff1',
};
const n1 = (v: number) => String(Math.round(v * 10) / 10);
export const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 눈금 사이. 열 칸 안팎이 되는 가장 작은 값. */
function tickStep(span: number): number {
  for (const s of [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2]) if (span / s <= 10) return s;
  return 5;
}

export interface PanelInput {
  job: Job;
  /** 그린 표본. null 이면 note 를 적는다. */
  rendered: Rendered | null;
  note: string | null;
  from: number;
  to: number;
  /** 효과음 목록 전체를 한 장에 쌓을 때 참. 높이를 줄이고 곡선의 점을 줄인다. */
  compact: boolean;
  /** 머리에 덧붙이는 글(보기 조건). */
  caption?: string;
  /** 따로 보이는 이름 붙은 시간. */
  focusMark?: string;
}

/**
 * 곡선을 그릴 시각들: 고르게 나눈 시각과 점의 시각(hold 가 꺾이는 곳은 바로 앞도). exact 가 거짓이면(목록 전체를 쌓은 그림) 고르게 나눈
 * 시각만 쓴다. 그래야 층과 점이 많아도 그림 파일이 1MB 를 넘지 않는다.
 */
function curveTimes(points: readonly SortedPoint[], a: number, b: number, n: number, exact: boolean): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i += 1) out.push(a + ((b - a) * i) / n);
  if (!exact) return out;
  for (const p of points) {
    if (p[0] > a && p[0] < b) {
      out.push(p[0]);
      if (p[0] - 1e-6 > a) out.push(p[0] - 1e-6);
    }
  }
  return [...new Set(out)].sort((x, y) => x - y);
}

/** 효과음 하나의 그림 조각. y 에서 시작하고 높이를 돌려준다. */
export function panelSvg(p: PanelInput, y: number): { svg: string; height: number } {
  const n = p.job.sound;
  const span = Math.max(1e-6, p.to - p.from);
  const xOf = (t: number) => X0 + ((t - p.from) / span) * (X1 - X0);
  const out: string[] = [];
  // 머리
  const peak = p.rendered ? p.rendered.peak : null;
  const clips = peak !== null && peak > 1;
  const head = `${n.c.name} (${n.id})  ${sec(n.length)}${peak !== null ? `  peak ${fmt(Math.round(peak * 1000) / 1000)}${clips ? ' CLIPS' : ''}` : ''}${p.caption ? `  ${p.caption}` : ''}`;
  out.push(`<text x="${X0}" y="${y + 14}" font-size="${p.compact ? 12 : 13}" font-weight="bold" fill="${clips ? COLOR.clip : COLOR.text}">${esc(head)}</text>`);
  let top = y + 20;
  // 파형
  const waveH = p.compact ? 70 : 130;
  const mid = top + waveH / 2;
  out.push(`<rect x="${X0}" y="${top}" width="${X1 - X0}" height="${waveH}" fill="#f7f8fc" stroke="${COLOR.grid}"/>`);
  // 이름 붙은 시간(파형 뒤)
  for (const mk of n.marks) {
    const a = mk.c.from;
    const b = mk.c.to ?? mk.c.from;
    if (b < p.from || a > p.to) continue;
    const xa = xOf(Math.max(a, p.from));
    const xb = xOf(Math.min(b, p.to));
    const strong = p.focusMark === mk.id;
    if (mk.c.to === null) out.push(`<line x1="${n1(xa)}" y1="${top}" x2="${n1(xa)}" y2="${top + waveH}" stroke="${COLOR.mark}" stroke-width="${strong ? 2 : 1}"/>`);
    else {
      out.push(`<rect x="${n1(xa)}" y="${top}" width="${n1(Math.max(1, xb - xa))}" height="${waveH}" fill="${COLOR.mark}" fill-opacity="${strong ? 0.22 : 0.1}"/>`);
      out.push(`<line x1="${n1(xa)}" y1="${top}" x2="${n1(xa)}" y2="${top + waveH}" stroke="${COLOR.mark}"/>`);
    }
    out.push(`<text x="${n1(xa + 2)}" y="${top + 11}" font-size="10" fill="#8d6e00">${esc(mk.c.name)}</text>`);
  }
  out.push(`<line x1="${X0}" y1="${mid}" x2="${X1}" y2="${mid}" stroke="${COLOR.grid}"/>`);
  if (p.rendered && p.rendered.samples.length) {
    const r = p.rendered;
    const scale = Math.max(1, r.peak);
    const yOf = (v: number) => mid - (v / scale) * (waveH / 2 - 4);
    const cols = p.compact ? 200 : 388;
    const a = Math.round(p.from * r.rate);
    const b = Math.round(p.to * r.rate);
    const peaks = sfxPeaks(r.samples, a, b, cols);
    const colW = (X1 - X0) / cols;
    const xs = peaks.map((_, i) => X0 + (i + 0.5) * colW);
    const band = (hi: (k: number) => number, lo: (k: number) => number) =>
      `M${xs.map((x, i) => `${n1(x)},${n1(yOf(hi(i)))}`).join('L')}L${xs.map((_, i) => xs.length - 1 - i).map((i) => `${n1(xs[i])},${n1(yOf(lo(i)))}`).join('L')}Z`;
    out.push(`<path d="${band((i) => peaks[i][1], (i) => peaks[i][0])}" fill="${COLOR.peak}"/>`);
    out.push(`<path d="${band((i) => peaks[i][2], (i) => -peaks[i][2])}" fill="${COLOR.rms}"/>`);
    if (scale > 1) {
      for (const v of [1, -1]) out.push(`<line x1="${X0}" y1="${n1(yOf(v))}" x2="${X1}" y2="${n1(yOf(v))}" stroke="${COLOR.clip}" stroke-dasharray="4 3"/>`);
      peaks.forEach((pk, i) => {
        if (pk[1] > 1 || pk[0] < -1) out.push(`<rect x="${n1(X0 + i * colW)}" y="${top}" width="${n1(colW)}" height="4" fill="${COLOR.clip}"/>`);
      });
    }
  } else {
    const word = p.note ?? (n.length === 0 ? 'Silent: no layer plays. Add a layer or unmute one' : 'Silent in this range');
    out.push(`<text x="${(X0 + X1) / 2}" y="${mid + 4}" font-size="12" text-anchor="middle" fill="${COLOR.dim}">${esc(word)}</text>`);
  }
  top += waveH + 4;
  // 층 막대
  const rowH = p.compact ? 16 : 34;
  const layers = p.job.only ? n.layers.filter((l) => l.id === p.job.only) : n.layers;
  const vMax = Math.max(1, ...layers.map((l) => (l.c.volume.length ? Math.max(...l.c.volume.map((x) => x[1])) : 1)));
  for (const l of layers) {
    out.push(...layerRow(l, top, rowH, p, xOf, vMax));
    top += rowH + 2;
  }
  // 시간 눈금
  const step = tickStep(span);
  const first = Math.ceil(p.from / step - 1e-9) * step;
  out.push(`<line x1="${X0}" y1="${top}" x2="${X1}" y2="${top}" stroke="${COLOR.dim}"/>`);
  for (let t = first; t <= p.to + 1e-9; t += step) {
    const x = xOf(t);
    out.push(`<line x1="${n1(x)}" y1="${top}" x2="${n1(x)}" y2="${top + 4}" stroke="${COLOR.dim}"/>`);
    out.push(`<text x="${n1(x)}" y="${top + 14}" font-size="10" text-anchor="middle" fill="${COLOR.dim}">${fmt(t)}s</text>`);
  }
  top += 18;
  return { svg: out.join('\n'), height: top - y };
}

function layerRow(l: LayerNode, top: number, h: number, p: PanelInput, xOf: (t: number) => number, vMax: number): string[] {
  const c = l.c;
  const out: string[] = [];
  const a = Math.max(c.start, p.from);
  const b = Math.min(c.start + c.length, p.to);
  out.push(`<rect x="${X0}" y="${top}" width="${X1 - X0}" height="${h}" fill="#fafafa"/>`);
  const muted = c.mute && !p.job.only;
  if (b > a) {
    const xa = xOf(a);
    const xb = xOf(b);
    out.push(`<rect x="${n1(xa)}" y="${top}" width="${n1(Math.max(1, xb - xa))}" height="${h}" fill="${muted ? COLOR.muted : COLOR.bar}" stroke="${muted ? COLOR.dim : COLOR.barLine}"${muted ? ' stroke-dasharray="3 2"' : ''}/>`);
    const steps = p.compact ? 24 : 96;
    const vol = sfxSorted(c.volume);
    const pitch = sfxSorted(c.pitch);
    // 크기: 막대 아래쪽에서 올라오는 면
    const vt = curveTimes(vol, a, b, steps, !p.compact);
    const vy = (t: number) => top + h - ((vol.length ? sfxCurveAt(vol, t - c.start, false)! : 1) / vMax) * (h - 2);
    out.push(`<path d="M${n1(xOf(vt[0]))},${top + h}${vt.map((t) => `L${n1(xOf(t))},${n1(vy(t))}`).join('')}L${n1(xOf(vt[vt.length - 1]))},${top + h}Z" fill="${muted ? '#e0e0e0' : COLOR.vol}"/>`);
    // 높이: 그 층의 가장 낮은 값과 높은 값 사이를 로그로(한 옥타브보다 좁으면 한 옥타브)
    const pt = curveTimes(pitch, a, b, steps, !p.compact);
    const hz = pt.map((t) => (pitch.length ? sfxCurveAt(pitch, t - c.start, true)! : 440));
    let lo = Math.log2(Math.min(...hz));
    let hi = Math.log2(Math.max(...hz));
    if (hi - lo < 1) {
      const m = (hi + lo) / 2;
      lo = m - 0.5;
      hi = m + 0.5;
    }
    const py = (v: number) => top + h - 3 - ((Math.log2(v) - lo) / (hi - lo)) * (h - 6);
    out.push(`<path d="M${pt.map((t, i) => `${n1(xOf(t))},${n1(py(hz[i]))}`).join('L')}" fill="none" stroke="${muted ? COLOR.dim : c.wave === 'noise' ? COLOR.dim : COLOR.pitch}" stroke-width="1.5"/>`);
    if (!p.compact && pitch.length <= 64) {
      for (const q of pitch) {
        const t = c.start + q[0];
        if (t >= a && t <= b) out.push(`<circle cx="${n1(xOf(t))}" cy="${n1(py(q[1]))}" r="2" fill="${COLOR.pitch}"/>`);
      }
    }
    if (c.filter && !p.compact) {
      const cut = sfxSorted(c.filter.cutoff);
      const ct = curveTimes(cut, a, b, steps, !p.compact);
      const cy = (t: number) => {
        const v = cut.length ? sfxCurveAt(cut, t - c.start, true)! : 1000;
        return Math.min(top + h - 1, Math.max(top + 1, top + h - 3 - ((Math.log2(v) - lo) / (hi - lo)) * (h - 6)));
      };
      out.push(`<path d="M${ct.map((t) => `${n1(xOf(t))},${n1(cy(t))}`).join('L')}" fill="none" stroke="${COLOR.cutoff}" stroke-dasharray="3 2"/>`);
    }
    const [low, high] = [Math.round(Math.min(...hz)), Math.round(Math.max(...hz))];
    const range = low === high ? `${low} Hz` : `${low}~${high} Hz`;
    const label = `${c.name || l.id} ${WAVE_WORD[c.wave]}${p.compact ? '' : `  ${range}${c.filter ? `  ${c.filter.type}` : ''}`}${muted ? '  muted' : ''}`;
    out.push(`<text x="${n1(Math.min(xa + 3, X1 - 160))}" y="${top + (p.compact ? 12 : 12)}" font-size="${p.compact ? 10 : 11}" fill="${COLOR.text}">${esc(label)}</text>`);
  } else {
    out.push(`<text x="${X0 + 3}" y="${top + 12}" font-size="10" fill="${COLOR.dim}">${esc(`${c.name || l.id} ${WAVE_WORD[c.wave]}: not in this range (${sec(c.start)} to ${sec(c.start + c.length)})`)}</text>`);
  }
  return out;
}

/** 조각들을 위아래로 쌓은 SVG 한 장. */
export function stackSvg(panels: PanelInput[], comment: string): string {
  const parts: string[] = [];
  let y = 8;
  for (const p of panels) {
    const made = panelSvg(p, y);
    parts.push(made.svg);
    y += made.height + 10;
  }
  const height = Math.max(40, Math.round(y));
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" font-family="sans-serif">`,
    `<!-- ${comment.replace(/--/g, '- -')} -->`,
    `<rect width="${W}" height="${height}" fill="${COLOR.back}"/>`,
    ...parts,
    '</svg>',
    '',
  ].join('\n');
}

