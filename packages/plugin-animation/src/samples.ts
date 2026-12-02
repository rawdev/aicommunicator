// 내장 샘플 하나(docs/ko/plugins/animation.md 1절 7번). 공이 바닥에서 튀어 오르고 내려오는 1.2초의 되풀이다.
// 묶음의 움직임(공의 옮김과 크기), 도형의 움직임(그림자의 크기와 불투명도), 색의 움직임(공 몸통의 채움 색), 이름표를 한 번씩 쓴다.
//
// 지킬 것(logic.test 가 본다):
// - 부품은 같은 묶음 안에서 아래에 깔린 것부터 적는다. 묶음의 안쪽 부품은 parent 에 묶음의 key 를 적는다.
// - 도형 값과 색은 part.add 가, 키프레임은 key.set 이, 이름표는 mark.add 가 받는 모양이다. canvas.start 가 같은 검사를 거친다.
// - 샘플을 바꾸면 version 을 올린다. 작업은 시작할 때 record 로 복사하므로 옛 작업은 그대로 열린다.
import type { Geo, ShapeKind, Vec } from './geometry.ts';
import type { Ease, KeyValue, Prop } from './motion.js';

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
  /** 돌리고 키울 때의 기준점. 돌림이나 크기의 키프레임이 있는 부품에 적는다. */
  pivot?: Vec;
}
export interface SampleKey {
  part: string;
  prop: Prop;
  t: number;
  value: KeyValue;
  ease?: Ease;
}
export interface SampleMark {
  name: string;
  from: number;
  to: number;
}
export interface Sample {
  id: string;
  version: string;
  title: string;
  about: string;
  width: number;
  height: number;
  duration: number;
  loop: boolean;
  parts: SamplePart[];
  keys: SampleKey[];
  marks: SampleMark[];
}

const BOUNCE: Sample = {
  id: 'bounce',
  version: '1',
  title: '튀는 공',
  about: 'A 1.2 second loop in a 160×120 picture where a ball bounces up from the ground and comes back down. The ball is a group whose position and size move. The shadow\'s size and opacity move, and the ball body\'s fill color moves. Use it to try selecting keyframes and pointing at things',
  width: 160,
  height: 120,
  duration: 1.2,
  loop: true,
  parts: [
    { key: 'ground', name: '바닥', shape: 'line', geo: { x1: 20, y1: 102, x2: 140, y2: 102 }, stroke: '#8d6e63', strokeWidth: 2 },
    { key: 'shadow', name: '그림자', shape: 'ellipse', geo: { cx: 80, cy: 102, rx: 16, ry: 3.5 }, fill: '#5d4037', pivot: [80, 102] },
    { key: 'ball', name: '공', group: true, pivot: [80, 100] },
    { key: 'ball-body', parent: 'ball', name: '공 몸통', shape: 'circle', geo: { cx: 80, cy: 86, r: 14 }, fill: '#e53935' },
    { key: 'ball-shine', parent: 'ball', name: '공 빛', shape: 'ellipse', geo: { cx: 75, cy: 80, rx: 4, ry: 2.5 }, fill: '#ffcdd2' },
  ],
  keys: [
    { part: 'ball', prop: 'move', t: 0, value: [0, 0], ease: 'ease-out' },
    { part: 'ball', prop: 'move', t: 0.6, value: [0, -60], ease: 'ease-in' },
    { part: 'ball', prop: 'move', t: 1.2, value: [0, 0] },
    { part: 'ball', prop: 'scale', t: 0, value: [1.2, 0.8], ease: 'ease-out' },
    { part: 'ball', prop: 'scale', t: 0.15, value: [1, 1] },
    { part: 'ball', prop: 'scale', t: 1.05, value: [1, 1], ease: 'ease-in' },
    { part: 'ball', prop: 'scale', t: 1.2, value: [1.2, 0.8] },
    { part: 'shadow', prop: 'scale', t: 0, value: [1, 1], ease: 'ease-out' },
    { part: 'shadow', prop: 'scale', t: 0.6, value: [0.55, 0.55], ease: 'ease-in' },
    { part: 'shadow', prop: 'scale', t: 1.2, value: [1, 1] },
    { part: 'shadow', prop: 'opacity', t: 0, value: 0.45, ease: 'ease-out' },
    { part: 'shadow', prop: 'opacity', t: 0.6, value: 0.15, ease: 'ease-in' },
    { part: 'shadow', prop: 'opacity', t: 1.2, value: 0.45 },
    { part: 'ball-body', prop: 'fill', t: 0, value: '#e53935' },
    { part: 'ball-body', prop: 'fill', t: 0.6, value: '#ff7043' },
    { part: 'ball-body', prop: 'fill', t: 1.2, value: '#e53935' },
  ],
  marks: [
    { name: '바닥에 닿음', from: 0, to: 0 },
    { name: '올라감', from: 0, to: 0.6 },
    { name: '가장 높은 곳', from: 0.6, to: 0.6 },
    { name: '내려옴', from: 0.6, to: 1.2 },
  ],
};

export const SAMPLES: readonly Sample[] = [BOUNCE];
export const sampleById = (id: string): Sample | undefined => SAMPLES.find((x) => x.id === id);
