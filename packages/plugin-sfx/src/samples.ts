// 내장 샘플(docs/ko/plugins/sfx.md 5절). 옛 게임기 같은 효과음 다섯: 점프, 동전, 맞음, 레이저, 폭발.
// 효과음은 sound.add 의 input 과 같은 모양이고, 같은 검사(layerValues)를 거쳐 record 가 된다. 이름 붙은 시간은 mark.add 와 같은 모양이다.
//
// 지킬 것(logic.test 가 본다):
// - 44,100 으로 만든 표본의 가장 큰 크기(sfxPeak)가 1 을 넘지 않는다(잘리지 않는다).
// - 크기 곡선의 shape 은 그 점에서 다음 점까지 변하는 방식이다. 줄어드는 소리는 줄어들기 시작하는 점에 exp 를 적는다.
// - 샘플을 바꾸면 version 을 올린다. 작업은 샘플을 record 로 복사하므로 옛 작업은 그대로 열린다.

export interface SampleSound {
  name: string;
  gain: number;
  echo: { delay: number; feedback: number; mix: number } | null;
  layers: Array<Record<string, unknown>>;
  marks: Array<{ name: string; from: number; to?: number }>;
}

export interface Sample {
  id: string;
  version: string;
  title: string;
  about: string;
  sounds: SampleSound[];
}

const RETRO: SampleSound[] = [
  {
    // 네모파의 높이가 위로 미끄러진다. 높이 곡선은 음의 높이로 고르게 올라가 빠르게 솟는 느낌이다
    name: 'Jump',
    gain: 0.8,
    echo: null,
    layers: [
      {
        name: 'tone',
        wave: 'square',
        duty: 0.5,
        length: 0.26,
        pitch: [[0, 180], [0.22, 640]],
        volume: [[0, 0], [0.006, 0.45], [0.06, 0.45, 'exp'], [0.26, 0]],
      },
    ],
    marks: [{ name: 'rise', from: 0, to: 0.22 }],
  },
  {
    // 두 음을 hold 로 잇는 아르페지오: 짧은 B5 뒤에 E6 이 울리며 줄어든다
    name: 'Coin',
    gain: 0.8,
    echo: null,
    layers: [
      {
        name: 'chime',
        wave: 'square',
        duty: 0.25,
        length: 0.42,
        pitch: [[0, 987.767, 'hold'], [0.07, 1318.51]],
        volume: [[0, 0], [0.004, 0.36], [0.09, 0.36, 'exp'], [0.42, 0]],
      },
    ],
    marks: [
      { name: 'first note', from: 0, to: 0.07 },
      { name: 'second note', from: 0.07, to: 0.42 },
    ],
  },
  {
    // 짧은 잡음(높은 쪽을 lowpass 로 깎아 내림)과 아래로 떨어지는 삼각파의 둔한 울림
    name: 'Hit',
    gain: 0.8,
    echo: null,
    layers: [
      {
        name: 'crack',
        wave: 'noise',
        length: 0.13,
        pitch: [[0, 8000], [0.12, 2000]],
        volume: [[0, 0], [0.002, 0.5, 'exp'], [0.13, 0]],
        filter: { type: 'lowpass', cutoff: [[0, 7000], [0.12, 1200]], q: 0.8 },
        seed: 7,
      },
      {
        name: 'thump',
        wave: 'triangle',
        length: 0.16,
        pitch: [[0, 220], [0.14, 55]],
        volume: [[0, 0], [0.003, 0.45, 'exp'], [0.16, 0]],
      },
    ],
    marks: [{ name: 'impact', from: 0 }],
  },
  {
    // 높은 곳에서 빠르게 떨어지는 네모파(위쪽 비율 0.25)에 살짝 떨림과 짧은 메아리
    name: 'Laser',
    gain: 0.7,
    echo: { delay: 0.07, feedback: 0.25, mix: 0.25 },
    layers: [
      {
        name: 'zap',
        wave: 'square',
        duty: 0.25,
        length: 0.2,
        pitch: [[0, 1700], [0.18, 260]],
        volume: [[0, 0], [0.003, 0.4], [0.03, 0.36, 'exp'], [0.2, 0]],
        vibrato: { rate: 28, depth: 0.6 },
      },
    ],
    marks: [{ name: 'fire', from: 0, to: 0.2 }],
  },
  {
    // 거친 잡음을 lowpass 로 점점 어둡게 깎으며 exp 로 줄이고, 아래에 낮게 떨어지는 삼각파의 울림을 깐다
    name: 'Explosion',
    gain: 0.8,
    echo: null,
    layers: [
      {
        name: 'blast',
        wave: 'noise',
        length: 1.1,
        pitch: [[0, 3000], [0.8, 500]],
        volume: [[0, 0], [0.004, 0.75], [0.05, 0.65, 'exp'], [1.1, 0]],
        filter: { type: 'lowpass', cutoff: [[0, 3200], [1, 140]], q: 0.9 },
        seed: 42,
      },
      {
        name: 'rumble',
        wave: 'triangle',
        length: 0.8,
        pitch: [[0, 90], [0.6, 35]],
        volume: [[0, 0], [0.005, 0.4, 'exp'], [0.8, 0]],
      },
    ],
    marks: [
      { name: 'blast', from: 0, to: 0.05 },
      { name: 'rumble', from: 0.05, to: 1.1 },
    ],
  },
];

export const SAMPLES: Sample[] = [
  {
    id: 'retro',
    version: '1',
    title: 'Retro game sounds',
    about: 'Five 8-bit style sounds: Jump (a rising square wave), Coin (a two-note arpeggio), Hit (a noise burst over a falling thump), Laser (a falling zap with a short echo) and Explosion (rough noise that gets darker and fades)',
    sounds: RETRO,
  },
];

export const sampleById = (id: string): Sample | undefined => SAMPLES.find((s) => s.id === id);
