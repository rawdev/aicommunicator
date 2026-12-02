// 부품이 많은 그림의 상태를 만든다. 2초 한도를 재는 시험이 쓴다. 정해진 식으로 만들어 언제나 같은 상태다.
import { orderBetween, type StateSnapshot } from '@aic/plugin-sdk';
import type { RecordValue } from '@aic/protocol';
import { IDENTITY, r3, type CanvasContent, type PartContent } from './geometry.ts';

/** count 개의 부품. 열 개마다 묶음 하나를 두고 그 안에 도형 아홉 개를 넣는다. 그림은 1024×1024 다. */
export function bigState(count: number, side = 1024): StateSnapshot {
  const records: Record<string, RecordValue> = {};
  records.cv1 = { id: 'cv1', type: 'canvas', owner: 'p1', content: { width: side, height: side, source: null, reason: '많은 부품' } satisfies CanvasContent };
  let seed = 7;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const orders = new Map<string | null, string>();
  const nextOrder = (parent: string | null) => {
    const o = orderBetween(orders.get(parent), undefined);
    orders.set(parent, o);
    return o;
  };
  let group: string | null = null;
  for (let i = 1; i <= count; i += 1) {
    const id = `pt${i}`;
    if (i % 10 === 1) {
      group = id;
      records[id] = { id, type: 'part', owner: 'p1', content: { kind: 'group', name: `묶음 ${i}`, parent: null, order: nextOrder(null), opacity: 1, place: IDENTITY } satisfies PartContent };
      continue;
    }
    const x = r3(rnd() * (side - 60));
    const y = r3(rnd() * (side - 60));
    const s = r3(4 + rnd() * 50);
    const kind = i % 6;
    const base = { name: '', parent: group, order: nextOrder(group), opacity: 1, place: IDENTITY, strokeWidth: 1 };
    let c: PartContent;
    if (kind === 0) c = { kind: 'shape', ...base, shape: 'rect', geo: { x, y, w: s, h: r3(s / 2), rx: 0 }, fill: '#336699', stroke: null };
    else if (kind === 1) c = { kind: 'shape', ...base, shape: 'circle', geo: { cx: x, cy: y, r: r3(s / 2) }, fill: '#cc3333', stroke: '#000000' };
    else if (kind === 2) c = { kind: 'shape', ...base, shape: 'ellipse', geo: { cx: x, cy: y, rx: s, ry: r3(s / 3) }, fill: '#33aa55', stroke: null };
    else if (kind === 3) c = { kind: 'shape', ...base, shape: 'line', geo: { x1: x, y1: y, x2: r3(x + s), y2: r3(y + s / 2) }, fill: null, stroke: '#222222', strokeWidth: 2 };
    else if (kind === 4) c = { kind: 'shape', ...base, shape: 'polygon', geo: { points: [[x, y], [r3(x + s), y], [r3(x + s / 2), r3(y + s)], [r3(x - s / 4), r3(y + s / 2)]] }, fill: '#aa8800', stroke: null };
    else c = { kind: 'shape', ...base, shape: 'path', geo: { d: `M ${x} ${y} C ${r3(x + s)} ${y} ${r3(x + s)} ${r3(y + s)} ${x} ${r3(y + s)} Q ${r3(x - s / 2)} ${r3(y + s / 2)} ${x} ${y} Z` }, fill: '#884499', stroke: '#111111' };
    records[id] = { id, type: 'part', owner: 'p1', content: c };
  }
  return { records };
}
