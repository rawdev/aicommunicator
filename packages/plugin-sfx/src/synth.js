// 효과음을 만드는 계산(docs/ko/plugins/sfx.md 3절, 4절). 합성 값(층, 곡선, 필터, 메아리)에서 소리의 표본을 만들고, WAV 바이트와
// 파형 그림의 값을 낸다. 이 파일은 타입 없는 보통 JavaScript 다. 논리(파형 그림, 읽기, 선택 설명)와 화면(ui/index.html 의 재생과
// WAV 만들기)이 같은 글을 쓴다. build.mjs 가 아래 "synth:begin" 과 "synth:end" 사이를 화면 파일의 같은 표시 사이에 넣고,
// logic.test.ts 가 둘이 같은지 본다. 화면은 sfxWav 로 만든 바이트를 작업의 파일로 올리고, 재생도 그 바이트를 다시 읽은 값
// (sfxQuantize)으로 하므로 사람이 들은 소리와 저장된 파일이 같다. 시각, Math.random, 전역 상태를 쓰지 않는다(잡음은 seed 로 만든다).

// synth:begin
const SFX_VERSION = 1;
const SFX_RATE = 44100;
const SFX_WAVES = ['sine', 'square', 'saw', 'triangle', 'noise', 'harmonics'];
const SFX_FILTERS = ['lowpass', 'highpass', 'bandpass'];
const SFX_SHAPES = ['linear', 'exp', 'smooth', 'hold'];
const SFX_CURVES = ['pitch', 'volume', 'cutoff'];
// 한도. 논리의 검사와 화면이 같은 값을 쓴다
const SFX_LIMITS = {
  seconds: 10, // 효과음 하나의 길이(메아리 꼬리를 넣은 길이)
  layers: 32, // 효과음 하나의 층
  points: 256, // 곡선 하나의 점
  harmonics: 32, // harmonics 파형의 배음
  minHz: 1,
  maxHz: 22050,
  echoTail: 3, // 메아리가 남기는 꼬리의 최대 초
};
// 층의 시작과 끝에서 딸깍 소리가 나지 않게 크기를 0 에서 올리고 0 으로 내리는 시간(초)
const SFX_DECLICK = 0.001;

/** 곡선 점의 시각이 차례인지와 관계없이 시각 차례로 정리한 사본. 점은 [t, v] 나 [t, v, shape] 이다. */
function sfxSorted(points) {
  return (points || []).map((p, i) => [p[0], p[1], p[2] || 'linear', i]).sort((a, b) => a[0] - b[0] || a[3] - b[3]);
}

/** 곡선 하나의 t 초(층의 시작에서 잰 초)의 값. 소리 높이와 필터의 기준은 음의 높이(로그)로, 크기는 그대로 잇는다. */
function sfxCurveAt(points, t, logDomain) {
  const n = points.length;
  if (n === 0) return null;
  if (t <= points[0][0]) return points[0][1];
  if (t >= points[n - 1][0]) return points[n - 1][1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= t) lo = mid;
    else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  const span = b[0] - a[0];
  let u = span > 0 ? (t - a[0]) / span : 1;
  const shape = a[2];
  if (shape === 'hold') return a[1];
  if (shape === 'smooth') u = (1 - Math.cos(Math.PI * u)) / 2;
  if (logDomain || shape === 'exp') {
    const floor = logDomain ? SFX_LIMITS.minHz : 0.001;
    const x = Math.log(Math.max(a[1], floor));
    const y = Math.log(Math.max(b[1], floor));
    const v = Math.exp(x + (y - x) * u);
    // exp 로 0 까지 내려가는 크기는 끝에서 0 에 닿는다
    return !logDomain && b[1] <= 0 && u >= 1 ? 0 : v;
  }
  return a[1] + (b[1] - a[1]) * u;
}

/** 시드 하나로 늘 같은 차례의 수를 내는 난수(mulberry32). -1 에서 1 사이를 낸다. */
function sfxNoise(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = s;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return (((x ^ (x >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

/** 각진 파형의 꺾인 곳을 부드럽게 다듬는 값(polyBLEP). 높은 소리에서 거슬리는 겹친 소리(앨리어싱)를 줄인다. */
function sfxBlep(p, dp) {
  if (dp <= 0) return 0;
  if (p < dp) {
    const x = p / dp;
    return x + x - x * x - 1;
  }
  if (p > 1 - dp) {
    const x = (p - 1) / dp;
    return x * x + x + x + 1;
  }
  return 0;
}

/** 층 하나가 차지하는 시각(효과음의 처음에서 잰 초). */
function sfxLayerSpan(layer) {
  const start = Math.max(0, Number(layer.start) || 0);
  const length = Math.max(0, Number(layer.length) || 0);
  return [start, start + length];
}

/** 메아리가 남기는 꼬리의 초. 되돌아오는 소리가 1/1000 아래로 줄어들 때까지이고 SFX_LIMITS.echoTail 을 넘지 않는다. */
function sfxEchoTail(echo) {
  if (!echo || !(echo.mix > 0) || !(echo.delay > 0)) return 0;
  const fb = Math.min(Math.max(echo.feedback || 0, 0), 0.95);
  const repeats = fb > 0 ? Math.ceil(Math.log(0.001) / Math.log(fb)) : 1;
  return Math.min(SFX_LIMITS.echoTail, echo.delay * Math.max(1, repeats));
}

/** 효과음의 길이(초). 가장 늦게 끝나는 층의 끝에 메아리 꼬리를 더하고 SFX_LIMITS.seconds 를 넘지 않는다. 층이 없으면 0 이다. */
function sfxLength(sound, layers) {
  let end = 0;
  for (const l of layers) if (!l.mute) end = Math.max(end, sfxLayerSpan(l)[1]);
  if (end === 0) return 0;
  return Math.min(SFX_LIMITS.seconds, end + sfxEchoTail(sound && sound.echo));
}

/** 층 하나를 out(효과음 전체의 표본) 위에 더한다. */
function sfxAddLayer(out, layer, rate) {
  const [start, end] = sfxLayerSpan(layer);
  const first = Math.round(start * rate);
  const last = Math.min(out.length, Math.round(end * rate));
  if (last <= first) return;
  const pitch = sfxSorted(layer.pitch);
  const volume = sfxSorted(layer.volume);
  const wave = layer.wave;
  const duty = Math.min(0.95, Math.max(0.05, layer.duty == null ? 0.5 : layer.duty));
  const vib = layer.vibrato && layer.vibrato.depth > 0 && layer.vibrato.rate > 0 ? layer.vibrato : null;
  const harm = wave === 'harmonics' ? (layer.harmonics && layer.harmonics.length ? layer.harmonics : [1]) : null;
  let harmSum = 0;
  if (harm) for (const a of harm) harmSum += Math.abs(a);
  if (harmSum === 0) harmSum = 1;
  const rand = wave === 'noise' ? sfxNoise(layer.seed == null ? 1 : layer.seed) : null;
  let held = rand ? rand() : 0;
  const filter = layer.filter && SFX_FILTERS.includes(layer.filter.type) ? layer.filter : null;
  const cutoff = filter ? sfxSorted(filter.cutoff) : null;
  const q = filter ? Math.min(20, Math.max(0.1, filter.q == null ? 0.707 : filter.q)) : 0;
  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a1 = 0;
  let a2 = 0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  const declick = Math.max(1, Math.round(SFX_DECLICK * rate));
  const nyquist = rate / 2;
  let phase = 0;
  for (let n = first; n < last; n += 1) {
    const t = (n - first) / rate;
    let hz = pitch.length ? sfxCurveAt(pitch, t, true) : 440;
    if (vib) hz *= Math.pow(2, (vib.depth * Math.sin(2 * Math.PI * vib.rate * t)) / 12);
    hz = Math.min(SFX_LIMITS.maxHz, Math.max(SFX_LIMITS.minHz, hz));
    const dp = hz / rate;
    let s;
    if (wave === 'sine') s = Math.sin(2 * Math.PI * phase);
    else if (wave === 'square') {
      s = phase < duty ? 1 : -1;
      s += sfxBlep(phase, dp);
      let p2 = phase - duty;
      if (p2 < 0) p2 += 1;
      s -= sfxBlep(p2, dp);
    } else if (wave === 'saw') s = 2 * phase - 1 - sfxBlep(phase, dp);
    else if (wave === 'triangle') s = 1 - 4 * Math.abs(phase - 0.5);
    else if (wave === 'noise') s = held;
    else if (harm) {
      s = 0;
      for (let k = 0; k < harm.length; k += 1) {
        if ((k + 1) * hz >= nyquist) break;
        if (harm[k]) s += harm[k] * Math.sin(2 * Math.PI * (k + 1) * phase);
      }
      s /= harmSum;
    } else s = 0;
    phase += dp;
    if (phase >= 1) {
      phase -= Math.floor(phase);
      if (rand) held = rand();
    }
    if (filter) {
      // 필터의 계수는 32 표본마다 다시 구한다(기준 주파수가 곡선을 따라 움직인다)
      if ((n - first) % 32 === 0) {
        const fc = Math.min(nyquist * 0.9, Math.max(10, cutoff.length ? sfxCurveAt(cutoff, t, true) : 1000));
        const w = (2 * Math.PI * fc) / rate;
        const cw = Math.cos(w);
        const alpha = Math.sin(w) / (2 * q);
        const a0 = 1 + alpha;
        if (filter.type === 'lowpass') {
          b0 = (1 - cw) / 2 / a0;
          b1 = (1 - cw) / a0;
          b2 = b0;
        } else if (filter.type === 'highpass') {
          b0 = (1 + cw) / 2 / a0;
          b1 = -(1 + cw) / a0;
          b2 = b0;
        } else {
          b0 = alpha / a0;
          b1 = 0;
          b2 = -alpha / a0;
        }
        a1 = (-2 * cw) / a0;
        a2 = (1 - alpha) / a0;
      }
      const y = b0 * s + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = s;
      y2 = y1;
      y1 = y;
      s = y;
    }
    let v = volume.length ? sfxCurveAt(volume, t, false) : 1;
    const fromStart = n - first;
    const toEnd = last - 1 - n;
    if (fromStart < declick) v *= fromStart / declick;
    if (toEnd < declick) v *= toEnd / declick;
    out[n] += s * v;
  }
}

/**
 * 효과음 하나의 표본(Float64Array, -1~1 을 넘을 수 있다). sound 는 { gain, echo }, layers 는 그 효과음의 층(차례대로)이다.
 * 끈 층(mute)은 넣지 않는다. opts.rate 는 표본의 수(초당)이고 기본은 SFX_RATE 다. opts.only 가 있으면 그 id 의 층만 넣는다.
 */
function sfxRender(sound, layers, opts) {
  const rate = (opts && opts.rate) || SFX_RATE;
  const only = opts && opts.only ? opts.only : null;
  const used = layers.filter((l) => !l.mute && (!only || only.includes(l.id)));
  const seconds = sfxLength(sound, used);
  const out = new Float64Array(Math.round(seconds * rate));
  for (const l of used) sfxAddLayer(out, l, rate);
  const gain = sound && sound.gain != null ? sound.gain : 1;
  if (gain !== 1) for (let i = 0; i < out.length; i += 1) out[i] *= gain;
  const echo = sound && sound.echo;
  if (echo && echo.mix > 0 && echo.delay > 0) {
    const d = Math.max(1, Math.round(echo.delay * rate));
    const fb = Math.min(Math.max(echo.feedback || 0, 0), 0.95);
    const mix = Math.min(Math.max(echo.mix, 0), 1);
    const wet = new Float64Array(out.length);
    for (let i = d; i < out.length; i += 1) wet[i] = out[i - d] + fb * wet[i - d];
    for (let i = 0; i < out.length; i += 1) out[i] += mix * wet[i];
  }
  return out;
}

/** 표본을 16비트 정수로 바꾼 값(-32767~32767). 1 을 넘는 값은 1 로 자른다. WAV 와 재생이 같은 값을 쓴다. */
function sfxInt16(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const x = samples[i] > 1 ? 1 : samples[i] < -1 ? -1 : samples[i];
    out[i] = Math.round(x * 32767);
  }
  return out;
}

/** 재생에 쓰는 값. WAV 에 들어가는 16비트 정수를 다시 -1~1 로 옮긴 것이라 저장한 파일과 같은 소리다. */
function sfxQuantize(samples) {
  const ints = sfxInt16(samples);
  const out = new Float32Array(ints.length);
  for (let i = 0; i < ints.length; i += 1) out[i] = ints[i] / 32767;
  return out;
}

/** 표본을 WAV 파일의 바이트(Uint8Array, 16비트 PCM, 한 채널)로. */
function sfxWav(samples, rate) {
  const r = rate || SFX_RATE;
  const ints = sfxInt16(samples);
  const bytes = new Uint8Array(44 + ints.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at, s) => {
    for (let i = 0; i < s.length; i += 1) bytes[at + i] = s.charCodeAt(i);
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + ints.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, r, true);
  view.setUint32(28, r * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, ints.length * 2, true);
  for (let i = 0; i < ints.length; i += 1) view.setInt16(44 + i * 2, ints[i], true);
  return bytes;
}

/** WAV 바이트(sfxWav 가 만든 모양)를 다시 -1~1 의 값으로. 시험과 화면의 확인이 쓴다. 모양이 다르면 null 이다. */
function sfxReadWav(bytes) {
  if (!bytes || bytes.length < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(36) !== 'data' || view.getUint16(34, true) !== 16) return null;
  const n = view.getUint32(40, true) / 2;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = view.getInt16(44 + i * 2, true) / 32767;
  return { rate: view.getUint32(24, true), samples: out };
}

/**
 * 파형 그림의 값. from 에서 to 까지(표본 번호)를 columns 칸으로 나눠 칸마다 [가장 작은 값, 가장 큰 값, 제곱 평균의 제곱근] 을 낸다.
 * 그림이 사람 화면과 AI 의 그림에서 같도록 둘이 이것을 쓴다.
 */
function sfxPeaks(samples, from, to, columns) {
  const a = Math.max(0, Math.min(samples.length, from));
  const b = Math.max(a, Math.min(samples.length, to));
  const out = [];
  for (let c = 0; c < columns; c += 1) {
    const s = a + Math.floor(((b - a) * c) / columns);
    const e = Math.max(s + 1, a + Math.floor(((b - a) * (c + 1)) / columns));
    let lo = 0;
    let hi = 0;
    let sq = 0;
    let k = 0;
    for (let i = s; i < e && i < b; i += 1) {
      const v = samples[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      sq += v * v;
      k += 1;
    }
    out.push([lo, hi, k ? Math.sqrt(sq / k) : 0]);
  }
  return out;
}

/** 표본 전체의 가장 큰 크기. 1 을 넘으면 저장할 때 잘린다. */
function sfxPeak(samples) {
  let m = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = Math.abs(samples[i]);
    if (v > m) m = v;
  }
  return m;
}

/** 소리를 바꾸는 값만 모은 글. 효과음이 바뀌었는지(만든 WAV 가 지금 소리와 같은지) 볼 때 쓴다. */
function sfxSource(sound, layers) {
  const pick = (l) => [l.wave, l.start, l.length, l.pitch, l.volume, l.duty, l.harmonics, l.vibrato, l.filter, l.seed, !!l.mute];
  return JSON.stringify([SFX_VERSION, SFX_RATE, sound ? sound.gain : null, sound ? sound.echo || null : null, layers.map(pick)]);
}

/** sfxSource 의 짧은 지문(FNV-1a 32비트, 16진수 8자). */
function sfxDigest(sound, layers) {
  const s = sfxSource(sound, layers);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
// synth:end

export {
  SFX_VERSION,
  SFX_RATE,
  SFX_WAVES,
  SFX_FILTERS,
  SFX_SHAPES,
  SFX_CURVES,
  SFX_LIMITS,
  SFX_DECLICK,
  sfxSorted,
  sfxCurveAt,
  sfxLayerSpan,
  sfxEchoTail,
  sfxLength,
  sfxRender,
  sfxInt16,
  sfxQuantize,
  sfxWav,
  sfxReadWav,
  sfxPeaks,
  sfxPeak,
  sfxSource,
  sfxDigest,
};
