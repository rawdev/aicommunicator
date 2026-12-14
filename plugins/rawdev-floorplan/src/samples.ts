// 시험에 쓰는 평면: 2층 집, 방 30개인 사무실, 한도까지 채운 층. 조작의 입력 그대로다.
import type { OperationStep } from '@aic/protocol';

type Any = Record<string, unknown>;

export const HOUSE: OperationStep[] = [
  { op: 'plan.draw', input: {
    name: 'Ground floor',
    rooms: [
      { name: 'Living', x: 0, y: 360, w: 500, d: 420 }, { name: 'Kitchen', x: 500, y: 360, w: 360, d: 420 },
      { name: 'Bedroom', x: 0, y: 0, w: 360, d: 360 }, { name: 'Bathroom', x: 360, y: 0, w: 180, d: 220 },
      { name: 'Hall', points: [[540, 0], [860, 0], [860, 360], [360, 360], [360, 220], [540, 220]] },
    ],
    open: [['Living', 'Kitchen']],
    doors: [
      { room: 'Hall', side: 'east', along: 240, entry: true }, { between: ['Hall', 'Bedroom'] },
      { between: ['Hall', 'Bathroom'], side: 'west', along: 'end', width: 75 }, { between: ['Hall', 'Living'], kind: 'opening', width: 110 },
    ],
    windows: [
      { room: 'Living', side: 'south', width: 260, sill: 30, height: 190 }, { room: 'Living', side: 'west' }, { room: 'Kitchen', side: 'south', width: 140 },
      { room: 'Bedroom', side: 'west' }, { room: 'Bathroom', side: 'north', width: 60, sill: 140, height: 60 },
    ],
    items: [
      { name: 'Rug', x: 215, y: 600, w: 170, d: 230 }, { name: 'Sofa', room: 'Living', against: 'west', along: 230, w: 210, d: 90 }, { name: 'Coffee table', x: 195, y: 600, w: 100, d: 55, turn: 270 }, { name: 'TV cabinet', kind: 'tv', x: 400, y: 600, w: 180, d: 40, turn: 90 },
      { name: 'Double bed', room: 'Bedroom', against: 'north', along: 160, w: 160, d: 205 }, { name: 'Wardrobe', room: 'Bedroom', against: 'south', along: 'start', w: 200, d: 60 },
      { name: 'Toilet', room: 'Bathroom', against: 'north', along: 35, w: 40, d: 68 }, { name: 'Sink', room: 'Bathroom', against: 'west', along: 155, w: 60, d: 45 }, { name: 'Shower', room: 'Bathroom', against: 'east', along: 'start', w: 85, d: 85 },
      { name: 'Counter', room: 'Kitchen', against: 'east', along: 'end', w: 220, d: 60 }, { name: 'Fridge', room: 'Kitchen', against: 'east', along: 'start', w: 70, d: 68 }, { name: 'Dining table', x: 620, y: 610, w: 150, d: 85, turn: 90 },
      ...[[-1, 575], [-1, 645], [1, 575], [1, 645]].map(([k, y], n) => ({ name: `Chair ${n + 1}`, x: 620 + k * 55, y, w: 42, d: 42, turn: k * 90 })),
      { name: 'Stairs', x: 680, y: 57, w: 90, d: 240, turn: 270 },
    ],
  } },
  { op: 'plan.draw', input: {
    name: 'Upper floor',
    rooms: [
      { name: 'Main bedroom', x: 0, y: 360, w: 500, d: 420 }, { name: 'Dressing', x: 500, y: 360, w: 360, d: 420 }, { name: 'Kids room', x: 0, y: 0, w: 360, d: 360 },
      { name: 'Landing', points: [[360, 0], [860, 0], [860, 200], [480, 200], [480, 360], [360, 360]] }, { name: 'Bath 2', x: 480, y: 200, w: 380, d: 160 },
    ],
    doors: [{ between: ['Landing', 'Kids room'], along: 'end' }, { between: ['Landing', 'Bath 2'], along: 60 }, { between: ['Landing', 'Main bedroom'] }, { between: ['Main bedroom', 'Dressing'], slide: true, along: 80 }],
    windows: [{ room: 'Kids room', side: 'west' }, { room: 'Main bedroom', side: 'south', width: 240 }, { room: 'Main bedroom', side: 'west' }, { room: 'Dressing', side: 'south', width: 120 }, { room: 'Bath 2', side: 'east', width: 60, sill: 140, height: 60 }],
    items: [
      { name: 'Stairs', x: 680, y: 57, w: 90, d: 240, turn: 270 }, { name: 'King bed', room: 'Main bedroom', against: 'west', along: 250, w: 180, d: 210 }, { name: 'Wardrobe', room: 'Dressing', against: 'east', w: 300, d: 60 },
      { name: 'Single bed', room: 'Kids room', against: 'north', along: 'start', w: 100, d: 205 }, { name: 'Desk', room: 'Kids room', against: 'south', along: 'start', w: 130, d: 65 },
      { name: 'Bathtub', room: 'Bath 2', against: 'east', w: 140, d: 75 }, { name: 'Toilet', room: 'Bath 2', against: 'south', along: 150, w: 40, d: 68 }, { name: 'Sink', room: 'Bath 2', against: 'south', along: 220, w: 60, d: 45 },
    ],
  } },
];

/** 방의 줄: 폭 wide 를 n 으로 나눈 방과 문, 방마다 책상과 의자와 장 */
function row(to: { rooms: Any[]; doors: Any[]; windows: Any[]; items: Any[] }, { n, y, d, name, side, hall, desks, wide = 3000 }: { n: number; y: number; d: number; name: string; side?: string; hall: string; desks: number; wide?: number }): void {
  const w = wide / n;
  for (let i = 0; i < n; i += 1) {
    const room = `${name} ${i + 1}`;
    to.rooms.push({ name: room, x: i * w, y, w, d });
    to.doors.push({ between: [hall, room], width: 90 });
    if (side) to.windows.push({ room, side, width: 160 });
    for (let k = 0; k < desks; k += 1) to.items.push({ name: 'Desk', room, against: k ? 'east' : 'west', along: 'start', w: 120, d: 60 }, { name: 'Chair', x: i * w + (k ? w - 110 : 110), y: y + 85, w: 45, d: 45, turn: k ? 270 : 90 });
    to.items.push({ name: 'Cabinet', room, against: 'west', along: 'end', w: 80, d: 40 });
  }
}
/** 30m x 20m 사무실: 방 30개, 가구 130개쯤 */
export function office(): OperationStep {
  const f = { rooms: [{ name: 'North corridor', x: 0, y: 600, w: 3000, d: 180 }, { name: 'South corridor', x: 0, y: 1220, w: 3000, d: 180 }] as Any[], doors: [] as Any[], windows: [] as Any[], items: [] as Any[] };
  row(f, { n: 10, y: 0, d: 600, name: 'Office', side: 'north', hall: 'North corridor', desks: 2 });
  row(f, { n: 8, y: 780, d: 440, name: 'Meeting', hall: 'North corridor', desks: 2 });
  row(f, { n: 10, y: 1400, d: 600, name: 'Team', side: 'south', hall: 'South corridor', desks: 2 });
  f.doors.push({ room: 'North corridor', side: 'west', entry: true, width: 120 }, { between: ['Meeting 4', 'South corridor'], width: 90 });
  return { op: 'plan.draw', input: { name: 'Office', passage: 80, ...f } };
}
/** 한도까지 채운 층: 방 60개, 가구 300개 */
export function full(): OperationStep {
  const f = { rooms: [{ name: 'North corridor', x: 0, y: 500, w: 5600, d: 200 }, { name: 'South corridor', x: 0, y: 1700, w: 5600, d: 200 }, { name: 'Core A', x: 0, y: 1200, w: 2800, d: 500 }, { name: 'Core B', x: 2800, y: 1200, w: 2800, d: 500 }] as Any[], doors: [] as Any[], windows: [] as Any[], items: [] as Any[] };
  row(f, { n: 19, y: 0, d: 500, name: 'North', side: 'north', hall: 'North corridor', desks: 2, wide: 5600 });
  row(f, { n: 18, y: 700, d: 500, name: 'Middle', hall: 'North corridor', desks: 2, wide: 5600 });
  row(f, { n: 19, y: 1900, d: 500, name: 'South', side: 'south', hall: 'South corridor', desks: 2, wide: 5600 });
  for (let i = 0; f.items.length < 300; i += 1) f.items.push({ name: 'Plant', x: 100 + i * 250, y: 1450, w: 50, d: 50 });
  f.doors.push({ room: 'North corridor', side: 'west', entry: true, width: 120 }, { between: ['South corridor', 'Core A'] }, { between: ['South corridor', 'Core B'] }, { between: ['Core A', 'Core B'] }, { between: ['Middle 2', 'Core A'] });
  return { op: 'plan.draw', input: { name: 'Full floor', ...f } };
}
