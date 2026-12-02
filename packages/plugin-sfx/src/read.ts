// AI 가 읽는 글(docs/ko/plugins/sfx.md 6절). 효과음마다 길이, gain, 메아리, WAV 상태, 층마다 파형과 시작과 길이와 곡선의 점을 적는다.
// 높이는 Hz 와 음 이름으로 적는다(440 Hz (A4)). 소리를 만들지 않는다. 가장 큰 크기는 read_content 가 낮춘 표본 수로 잰다.
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { LayerContent, LayerNode, MarkContent, SoundNode } from './model.ts';
import { sfxCurveAt, sfxEchoTail, sfxSorted, type CurveName, type Point } from './synth.js';
import { fmt, hzText, q, sec } from './values.ts';

export type Star = (id: string) => string;
const noStar: Star = () => '';

export const WAVE_WORD: Record<string, string> = {
  sine: 'sine wave',
  square: 'square wave',
  saw: 'saw wave',
  triangle: 'triangle wave',
  noise: 'noise',
  harmonics: 'harmonics wave',
};

/** 곡선 하나를 한 줄로. 점마다 "시각 값" 이고 [shape] 는 그 점에서 다음 점까지 변하는 방식이다. 마지막 점의 shape 은 쓰이지 않아 적지 않는다. */
export function curveText(points: readonly Point[], curve: CurveName, noise = false): string {
  if (points.length === 0) return curve === 'volume' ? 'no points (1 all the way)' : curve === 'pitch' ? `no points (${noise ? '440 Hz noise rate' : hzText(440)} all the way)` : 'no points (1000 Hz all the way)';
  return points
    .map((p, i) => {
      const value = curve === 'volume' ? fmt(p[1]) : noise ? `${fmt(p[1])} Hz` : hzText(p[1]);
      const shape = p[2] && i + 1 < points.length ? ` [${p[2]}]` : '';
      return `${sec(p[0])} ${value}${shape}`;
    })
    .join(', ');
}

export function markText(id: string, c: MarkContent, star: Star = noStar): string {
  return `(${id})${star(id)} ${q(c.name)} ${c.to === null ? sec(c.from) : `${sec(c.from)}~${sec(c.to)}`}`;
}

/** 층의 이름표. 예: (ly2) "noise" noise. */
export const layerLabel = (n: LayerNode) => `(${n.id})${n.c.name ? ` ${q(n.c.name)}` : ''} ${WAVE_WORD[n.c.wave]}`;
export const soundLabel = (n: SoundNode) => `(${n.id}) ${q(n.c.name)}`;

/** 층 하나의 줄들. 첫 줄은 "- " 로 시작하고 곡선은 그 아래에 들여 적는다. */
export function layerLines(n: LayerNode, star: Star = noStar, indent = ''): string[] {
  const c = n.c;
  const bits = [`${WAVE_WORD[c.wave]}`];
  if (c.wave === 'square') bits.push(`duty ${fmt(c.duty)}`);
  if (c.wave === 'harmonics') bits.push(`harmonics [${(c.harmonics ?? [1]).map(fmt).join(', ')}]${c.harmonics ? '' : ' (none given, so a plain sine)'}`);
  if (c.wave === 'noise') bits.push(`seed ${c.seed}`);
  bits.push(`plays ${sec(c.start)} to ${sec(c.start + c.length)} (${sec(c.length)} long)`);
  if (c.vibrato) bits.push(`vibrato ${fmt(c.vibrato.rate)} per second, ${fmt(c.vibrato.depth)} semitones`);
  if (c.mute) bits.push('MUTED (silent, not counted in the length)');
  const lines = [`${indent}- (${n.id})${star(n.id)}${c.name ? ` ${q(c.name)}` : ''}: ${bits.join(', ')}`];
  lines.push(`${indent}  ${c.wave === 'noise' ? 'pitch (noise rate: how often the noise value changes)' : 'pitch'}: ${curveText(c.pitch, 'pitch', c.wave === 'noise')}`);
  lines.push(`${indent}  volume: ${curveText(c.volume, 'volume')}`);
  if (c.filter) lines.push(`${indent}  filter: ${c.filter.type}, q ${fmt(c.filter.q)}, cutoff: ${curveText(c.filter.cutoff, 'cutoff')}`);
  return lines;
}

/** WAV 상태(6절). digest 가 지금 소리의 지문과 같으면 최신이다. */
export function wavText(n: SoundNode, files: StateSnapshot['files']): string {
  const wav = n.c.wav;
  if (!wav) return 'none';
  const f = files?.[wav.file];
  const missing = files && !f ? ` (file ${wav.file} is not in this work any more)` : '';
  if (wav.digest === n.digest) return `up to date (file ${wav.file}${f ? `, ${f.bytes} bytes` : ''})${missing}`;
  return `out of date (the sound changed after the WAV was made; ask the person to press Save WAV)${missing}`;
}

/** 층의 크기가 가장 클 때(곡선의 가장 큰 점, 없으면 1). */
const loudest = (c: LayerContent) => (c.volume.length ? Math.max(...c.volume.map((p) => p[1])) : 1);

/**
 * 소리를 만들지 않고 구한 크기의 위 끝: 소리가 나는 층의 가장 큰 크기를 더하고 gain 을 곱하고, 메아리가 돌아오는 몫을 더한다. 필터의
 * 울림은 넣지 않으므로 어림이다. 1 을 넘을 때만 글에 적는다(잘릴 수 있다).
 */
export function levelBound(n: SoundNode): number {
  const sum = n.layers.filter((l) => !l.c.mute).reduce((a, l) => a + loudest(l.c), 0);
  const e = n.c.echo;
  const echo = e && sfxEchoTail(e) > 0 ? 1 + e.mix / Math.max(0.05, 1 - e.feedback) : 1;
  return sum * n.c.gain * echo;
}

/** 효과음의 첫 줄. */
export function soundHead(n: SoundNode, files: StateSnapshot['files'], star: Star = noStar): string {
  const c = n.c;
  const echo = c.echo ? `echo delay ${sec(c.echo.delay)}, feedback ${fmt(c.echo.feedback)}, mix ${fmt(c.echo.mix)}` : 'no echo';
  const playing = n.layers.filter((l) => !l.c.mute).length;
  const layers = `${n.layers.length} layer${n.layers.length === 1 ? '' : 's'}${playing < n.layers.length ? ` (${n.layers.length - playing} muted)` : ''}`;
  const bound = levelBound(n);
  const warn = bound > 1 ? `. The layers can add up to about ${fmt(Math.round(bound * 100) / 100)}, so it may clip above 1: read_content measures the real peak` : '';
  return `(${n.id})${star(n.id)} ${q(c.name)}: length ${n.length > 0 ? sec(n.length) : '0s (silent: no layer plays)'}, gain ${fmt(c.gain)}, ${echo}, ${layers}, WAV ${wavText(n, files)}${warn}`;
}

/** 효과음 하나의 줄들. layers 와 marks 를 주면 그것만 적는다. */
export function soundLines(n: SoundNode, files: StateSnapshot['files'], star: Star = noStar, only?: { layers?: string[]; marks?: string[] }): string[] {
  const lines = [soundHead(n, files, star)];
  const layers = only?.layers ? n.layers.filter((l) => only.layers!.includes(l.id)) : only?.marks ? [] : n.layers;
  for (const l of layers) lines.push(...layerLines(l, star));
  if (!only && n.layers.length === 0) lines.push('- no layers yet. Add one with layer.add');
  const marks = only?.marks ? n.marks.filter((x) => only.marks!.includes(x.id)) : only?.layers ? [] : n.marks;
  if (marks.length) lines.push(`marks: ${marks.map((x) => markText(x.id, x.c, star)).join(', ')}`);
  return lines;
}

/** 층의 t 초(효과음의 처음에서 잰 초)의 높이와 크기. 층이 그때 소리 나지 않으면 null 이다. */
export function layerAt(c: LayerContent, t: number): { hz: number; volume: number } | null {
  if (t < c.start || t > c.start + c.length) return null;
  const u = t - c.start;
  const pitch = sfxSorted(c.pitch);
  const volume = sfxSorted(c.volume);
  return { hz: pitch.length ? sfxCurveAt(pitch, u, true)! : 440, volume: volume.length ? sfxCurveAt(volume, u, false)! : 1 };
}

export const READ_HEAD =
  'Times are in seconds. A curve point is "time value" and t is counted from the start of its layer, not of the sound. [shape] after a point says how the value moves from that point to the next (linear if not written). Pitch is in Hz with the nearest note. Peaks are not measured here: read_content measures them.';
