// 내장 샘플 둘(image-editing.md 11.11절). 아이콘은 부품 열 개 남짓에 이름과 묶음이 있고, 복잡한 그림은 이름과 묶음이 없다.
// 복잡한 그림은 조각 읽기 실험(11.12절)에 쓴 그림이다(가운데 고양이, 왼쪽 나무, 오른쪽 집, 해, 구름, 땅). 설계 문서는 부품 53개라 적었지만 실험 스크립트의 그림은 52개다.
// 실험에서는 부품 id 를 섞었지만, 바깥에서 들여온 SVG 처럼 그리는 차례대로 둔다.
//
// 지킬 것(logic.test 가 본다):
// - 부품은 같은 묶음 안에서 아래에 깔린 것부터 적는다. 묶음의 안쪽 부품은 parent 에 묶음의 key 를 적는다.
// - 도형 값과 색은 part.add 가 받는 모양이다. canvas.start 가 같은 검사를 거쳐 record 를 만든다.
// - 샘플을 바꾸면 version 을 올리고 digest 를 새로 적는다. 작업은 시작할 때 부품을 record 로 복사하므로 옛 작업은 그대로 열린다.
import type { Geo, ShapeKind } from './geometry.ts';

export interface SamplePart {
  key: string;
  /** 넣을 묶음의 key. 없으면 맨 위다. */
  parent?: string;
  name?: string;
  /** 묶음이면 참이다. 묶음에는 도형 값과 색이 없다. */
  group?: boolean;
  shape?: ShapeKind;
  geo?: Geo;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
}

export interface Sample {
  id: string;
  version: string;
  title: string;
  about: string;
  width: number;
  height: number;
  parts: SamplePart[];
  /** sha256(canonicalSample) 의 16진수. logic.test 가 맞는지 본다. */
  digest: string;
}

const ICON: Omit<Sample, 'digest'> = {
  id: 'icon',
  version: '1',
  title: 'Rocket icon',
  about: 'A 64×64 rocket icon. Its 13 parts (11 shapes and 2 groups) have names, and the flame and the sparkle are groups. Use it to try operations and pointing at things quickly',
  width: 64,
  height: 64,
  parts: [
    { key: 'wing-l', name: '왼쪽 날개', shape: 'polygon', geo: { points: [[22, 34], [12, 50], [22, 47]] }, fill: '#e64a19' },
    { key: 'wing-r', name: '오른쪽 날개', shape: 'polygon', geo: { points: [[42, 34], [52, 50], [42, 47]] }, fill: '#e64a19' },
    { key: 'flame', name: '불꽃', group: true },
    { key: 'flame-out', parent: 'flame', name: '바깥 불꽃', shape: 'path', geo: { d: 'M 25 46 Q 32 63 39 46 Z' }, fill: '#ff9800' },
    { key: 'flame-in', parent: 'flame', name: '안쪽 불꽃', shape: 'path', geo: { d: 'M 28.5 46 Q 32 56 35.5 46 Z' }, fill: '#ffeb3b' },
    { key: 'body', name: '몸통', shape: 'path', geo: { d: 'M 32 5 C 41 12 44 28 42 47 L 22 47 C 20 28 23 12 32 5 Z' }, fill: '#eceff1', stroke: '#455a64', strokeWidth: 1.5 },
    { key: 'window-rim', name: '창문 테두리', shape: 'circle', geo: { cx: 32, cy: 24, r: 6 }, fill: '#455a64' },
    { key: 'window', name: '창문', shape: 'circle', geo: { cx: 32, cy: 24, r: 4.5 }, fill: '#81d4fa' },
    { key: 'shine', name: '창문 빛', shape: 'ellipse', geo: { cx: 30.5, cy: 22.5, rx: 1.5, ry: 1 }, fill: '#ffffff' },
    { key: 'fin', name: '가운데 날개', shape: 'rect', geo: { x: 31, y: 36, w: 2, h: 13, rx: 1 }, fill: '#bf360c' },
    { key: 'sparkle', name: '반짝임', group: true },
    { key: 'sparkle-v', parent: 'sparkle', name: '반짝임 세로', shape: 'line', geo: { x1: 11, y1: 9, x2: 11, y2: 17 }, stroke: '#fbc02d', strokeWidth: 1.5 },
    { key: 'sparkle-h', parent: 'sparkle', name: '반짝임 가로', shape: 'line', geo: { x1: 7, y1: 13, x2: 15, y2: 13 }, stroke: '#fbc02d', strokeWidth: 1.5 },
  ],
};

// 해의 햇살 여덟 개는 실험 스크립트가 Math.round(70 + 44cos t) 같은 식으로 낸 값을 그대로 적는다
const RAYS: Array<[number, number, number, number]> = [
  [114, 70, 132, 70],
  [101, 101, 114, 114],
  [70, 114, 70, 132],
  [39, 101, 26, 114],
  [26, 70, 8, 70],
  [39, 39, 26, 26],
  [70, 26, 70, 8],
  [101, 39, 114, 26],
];
const WHISKERS: Array<[number, number, number, number]> = [
  [236, 262, 206, 256],
  [236, 266, 204, 268],
  [236, 270, 208, 280],
  [276, 262, 306, 256],
  [276, 266, 308, 268],
  [276, 270, 304, 280],
];
const poly = (points: Array<[number, number]>) => ({ points });
// key 는 아래에서 차례대로 붙인다(s1, s2, ...)
const p = (shape: ShapeKind, geo: Geo, paint: { fill?: string; stroke?: string; strokeWidth?: number }): SamplePart => ({ key: '', shape, geo, ...paint });

const SCENE: Omit<Sample, 'digest'> = {
  id: 'scene',
  version: '1',
  title: 'Yard with a cat',
  about: 'A 512×512 picture of a cat in the middle, a tree on the left, a house on the right, the sun, clouds and the ground, drawn with 52 parts. The parts have no names and no groups. Use it to check how the AI reads the picture by pieces, names the parts and groups them',
  width: 512,
  height: 512,
  parts: [
    p('rect', { x: 0, y: 400, w: 512, h: 112, rx: 0 }, { fill: '#7cb342' }),
    p('circle', { cx: 70, cy: 70, r: 34 }, { fill: '#fdd835' }),
    ...RAYS.map(([x1, y1, x2, y2]) => p('line', { x1, y1, x2, y2 }, { stroke: '#fdd835', strokeWidth: 5 })),
    p('ellipse', { cx: 330, cy: 60, rx: 44, ry: 22 }, { fill: '#ffffff' }),
    p('ellipse', { cx: 370, cy: 50, rx: 38, ry: 26 }, { fill: '#ffffff' }),
    p('ellipse', { cx: 405, cy: 64, rx: 40, ry: 20 }, { fill: '#ffffff' }),
    p('rect', { x: 60, y: 250, w: 28, h: 150, rx: 0 }, { fill: '#795548' }),
    p('circle', { cx: 74, cy: 210, r: 58 }, { fill: '#388e3c' }),
    p('circle', { cx: 38, cy: 240, r: 38 }, { fill: '#388e3c' }),
    p('circle', { cx: 112, cy: 238, r: 40 }, { fill: '#388e3c' }),
    p('circle', { cx: 58, cy: 200, r: 7 }, { fill: '#e53935' }),
    p('circle', { cx: 96, cy: 220, r: 7 }, { fill: '#e53935' }),
    p('circle', { cx: 70, cy: 242, r: 7 }, { fill: '#e53935' }),
    p('rect', { x: 462, y: 240, w: 14, h: 30, rx: 0 }, { fill: '#8d6e63' }),
    p('rect', { x: 380, y: 290, w: 110, h: 110, rx: 0 }, { fill: '#ffcc80' }),
    p('polygon', poly([[370, 290], [435, 235], [500, 290]]), { fill: '#d84315' }),
    p('rect', { x: 396, y: 345, w: 26, h: 55, rx: 0 }, { fill: '#6d4c41' }),
    p('rect', { x: 440, y: 315, w: 34, h: 30, rx: 0 }, { fill: '#81d4fa' }),
    p('line', { x1: 457, y1: 315, x2: 457, y2: 345 }, { stroke: '#ffffff', strokeWidth: 2 }),
    p('line', { x1: 440, y1: 330, x2: 474, y2: 330 }, { stroke: '#ffffff', strokeWidth: 2 }),
    p('path', { d: 'M 300 330 C 350 330 360 280 340 250' }, { stroke: '#9e9e9e', strokeWidth: 8 }),
    p('rect', { x: 222, y: 385, w: 16, h: 30, rx: 0 }, { fill: '#757575' }),
    p('rect', { x: 244, y: 390, w: 14, h: 26, rx: 0 }, { fill: '#757575' }),
    p('rect', { x: 264, y: 390, w: 14, h: 26, rx: 0 }, { fill: '#757575' }),
    p('rect', { x: 284, y: 385, w: 16, h: 30, rx: 0 }, { fill: '#757575' }),
    p('ellipse', { cx: 256, cy: 340, rx: 52, ry: 60 }, { fill: '#9e9e9e' }),
    p('polygon', poly([[218, 225], [224, 188], [246, 212]]), { fill: '#bdbdbd' }),
    p('polygon', poly([[294, 225], [288, 188], [266, 212]]), { fill: '#bdbdbd' }),
    p('circle', { cx: 256, cy: 250, r: 46 }, { fill: '#bdbdbd' }),
    p('polygon', poly([[224, 218], [227, 198], [239, 212]]), { fill: '#f8bbd0' }),
    p('polygon', poly([[288, 218], [285, 198], [273, 212]]), { fill: '#f8bbd0' }),
    p('ellipse', { cx: 240, cy: 245, rx: 9, ry: 11 }, { fill: '#ffffff' }),
    p('ellipse', { cx: 272, cy: 245, rx: 9, ry: 11 }, { fill: '#ffffff' }),
    p('circle', { cx: 241, cy: 247, r: 4 }, { fill: '#212121' }),
    p('circle', { cx: 271, cy: 247, r: 4 }, { fill: '#212121' }),
    p('polygon', poly([[251, 258], [261, 258], [256, 264]]), { fill: '#ec407a' }),
    p('path', { d: 'M 246 266 Q 256 276 266 266' }, { stroke: '#424242', strokeWidth: 2 }),
    ...WHISKERS.map(([x1, y1, x2, y2]) => p('line', { x1, y1, x2, y2 }, { stroke: '#424242', strokeWidth: 1.5 })),
    p('rect', { x: 232, y: 290, w: 48, h: 8, rx: 3 }, { fill: '#e53935' }),
    p('circle', { cx: 256, cy: 300, r: 6 }, { fill: '#fdd835' }),
  ].map((x, i) => ({ ...x, key: `s${i + 1}` })),
};

/** digest 를 낼 때 쓰는 모양. 칸의 순서를 고정한다. */
export function canonicalSample(s: Pick<Sample, 'width' | 'height' | 'parts'>): string {
  const parts = s.parts.map((x) => [x.key, x.parent ?? null, x.name ?? '', x.group === true, x.shape ?? null, x.geo ?? null, x.fill ?? null, x.stroke ?? null, x.strokeWidth ?? null]);
  return JSON.stringify({ width: s.width, height: s.height, parts });
}

export const SAMPLES: Sample[] = [
  { ...ICON, digest: '' },
  { ...SCENE, digest: '' },
];

// digest 는 QuickJS 에 해시가 없어 미리 계산해 적는다. logic.test 가 node:crypto 로 같은지 본다.
const DIGESTS: Record<string, string> = {
  'icon@1': '1dbf20846209cffeaa28635bf7df938fb9e9a66521a06fae044f069d49fb69bd',
  'scene@1': '2ca649288db24fc5b56a57ce268decb58fb620240de62d2b05472633248bee80',
};
for (const s of SAMPLES) s.digest = DIGESTS[`${s.id}@${s.version}`] ?? '';

export const sampleById = (id: string): Sample | undefined => SAMPLES.find((s) => s.id === id);
