// 배치와 선 긋기(layout.js)와 기호(symbols.js): 겹치지 않음, 핀 끝이 격자 위, 같은 입력이면 같은 결과, 넷의 핀이 모두 이어짐,
// 그리고 화면 파일(ui/index.html)에 들어간 글이 논리와 같은지.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { toLayout } from './circuit.ts';
import { schLayout } from './layout.js';
import type { Layout, LayoutInput } from './layout.js';
import { pluginDir } from './load.ts';
import { ATTINY, BLINKER, KINDS, LDO, synthetic } from './samples.ts';
import { SCH_KINDS, schPinKey, schPins } from './symbols.js';
import { drawingStats, drawn } from './tools.ts';

/** rawdev 가 0.1.0 에서 U1 과 U2 를 이 자리에 고정하자 선이 그림을 가로질렀다 */
const FIX_U1_U2 = [{ op: 'part.move', input: { part: 'U1', at: [34, 8] } }, { op: 'part.move', input: { part: 'U2', at: [30, 34] } }];
const shapes: [string, LayoutInput][] = [
  ['LDO', toLayout(drawn(LDO))], ['blinker', toLayout(drawn(BLINKER))], ['30 parts', toLayout(drawn(synthetic(30)))], ['100 parts', toLayout(drawn(synthetic(100)))],
  ['ATtiny', toLayout(drawn(ATTINY))], ['ATtiny with U1 and U2 fixed', toLayout(drawn(ATTINY, ...FIX_U1_U2))],
];
const laid = new Map(shapes.map(([name, s]) => [name, schLayout(s)]));
const overlap = (a: { x0: number; y0: number; x1: number; y1: number }, b: typeof a) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0;
const key = (x: number, y: number) => `${x},${y}`;

test('부품의 몸통과 핀 끝은 다른 부품과 겹치지 않는다', () => {
  for (const [name, L] of laid) {
    for (let i = 0; i < L.parts.length; i += 1) {
      for (let j = i + 1; j < L.parts.length; j += 1) {
        const [a, b] = [L.parts[i], L.parts[j]];
        assert.ok(!overlap(a.box, b.box), `${name}: ${a.ref} and ${b.ref}`);
      }
    }
  }
});

test('핀 끝, 선분, 점은 모두 정수 격자 위이고 선분은 가로나 세로다', () => {
  for (const [name, L] of laid) {
    for (const p of L.parts) for (const q of p.pins) assert.ok(Number.isInteger(q.x) && Number.isInteger(q.y), `${name}: ${p.ref}.${q.n} at ${q.x}, ${q.y}`);
    for (const s of L.wires) {
      assert.ok([...s.a, ...s.b].every(Number.isInteger), `${name}: ${JSON.stringify(s)}`);
      assert.ok(s.a[0] === s.b[0] || s.a[1] === s.b[1], `${name}: slanted ${JSON.stringify(s)}`);
    }
    for (const d of L.dots) assert.ok(Number.isInteger(d.x) && Number.isInteger(d.y));
  }
});

test('같은 회로는 언제나 같은 그림이다', () => {
  for (const [name, s] of shapes) assert.equal(JSON.stringify(schLayout(structuredClone(s))), JSON.stringify(laid.get(name)), name);
});

/** 선으로 이은 넷마다 선분과 핀 끝이 한 덩어리인지. 다른 넷의 선이 겹치거나 다른 넷의 핀을 지나지 않는지 */
function connected(s: LayoutInput, L: Layout) {
  const problems: string[] = [];
  const pinAt = new Map<string, number>();
  for (const p of L.parts) for (const q of p.pins) pinAt.set(key(q.x, q.y), q.net);
  const owner = new Map<string, number>();  // 단위 선분 -> 넷
  for (let k = 0; k < s.nets.length; k += 1) {
    const segs = L.wires.filter((w) => w.net === k);
    if (s.nets[k].power || L.labeled.includes(k)) {
      if (segs.length) problems.push(`${s.nets[k].name} has wires`);
      continue;
    }
    const ends = L.parts.flatMap((p) => p.pins.filter((q) => q.net === k).map((q) => key(q.x, q.y)));
    if (ends.length < 2) continue;
    const up = new Map<string, string>();
    const find = (a: string): string => { while (up.has(a) && up.get(a) !== a) a = up.get(a)!; return a; };
    const join = (a: string, b: string) => { up.set(find(a), find(b)); };
    for (const w of segs) {
      const [dx, dy] = [Math.sign(w.b[0] - w.a[0]), Math.sign(w.b[1] - w.a[1])];
      for (let [x, y] = w.a; x !== w.b[0] || y !== w.b[1]; x += dx, y += dy) {
        const unit = [key(x, y), key(x + dx, y + dy)].sort().join(' ');
        if (owner.has(unit) && owner.get(unit) !== k) problems.push(`${s.nets[k].name} runs over ${s.nets[owner.get(unit)!].name} at ${unit}`);
        owner.set(unit, k);
        join(key(x, y), key(x + dx, y + dy));
        for (const at of [key(x, y), key(x + dx, y + dy)]) if (pinAt.has(at) && pinAt.get(at) !== k) problems.push(`${s.nets[k].name} touches a pin of another net at ${at}`);
      }
    }
    const roots = new Set(ends.map(find));
    if (roots.size !== 1) problems.push(`${s.nets[k].name} is in ${roots.size} pieces`);
  }
  return problems;
}

test('선으로 이은 넷은 모든 핀이 이어지고, 다른 넷의 선이나 핀과 닿지 않는다', () => {
  for (const [name, s] of shapes) assert.deepEqual(connected(s, laid.get(name)!), [], name);
});

test('전원 넷은 핀마다 전원 기호이고, 이름표로 이은 넷은 핀마다 이름표다', () => {
  for (const [name, s] of shapes) {
    const L = laid.get(name)!;
    for (let k = 0; k < s.nets.length; k += 1) {
      const pins = L.parts.flatMap((p) => p.pins.filter((q) => q.net === k).map((q) => `${p.ref}.${q.n}`));
      if (s.nets[k].power) assert.deepEqual(L.parts.flatMap((p) => p.powers.filter((g) => g.net === k).map((g) => `${p.ref}.${g.pin}`)), pins, `${name} ${s.nets[k].name}`);
      else if (L.labeled.includes(k)) assert.deepEqual(L.labels.filter((l) => l.net === k).map((l) => `${L.parts[l.part].ref}.${l.pin}`), pins, `${name} ${s.nets[k].name}`);
    }
  }
  // 보기 회로는 모든 넷을 선으로 잇는다
  assert.deepEqual(laid.get('LDO')!.labeled, []);
  assert.deepEqual(laid.get('blinker')!.labeled, []);
});

test('선 셋 이상이 만나는 곳에만 점을 찍는다', () => {
  for (const [name, L] of laid) {
    const degree = new Map<string, number>();
    for (const w of L.wires) for (const e of [w.a, w.b]) degree.set(`${w.net} ${key(e[0], e[1])}`, (degree.get(`${w.net} ${key(e[0], e[1])}`) ?? 0) + 1);
    for (const d of L.dots) assert.ok((degree.get(`${d.net} ${key(d.x, d.y)}`) ?? 0) >= 3, `${name}: dot at ${d.x}, ${d.y}`);
  }
  assert.equal(laid.get('LDO')!.dots.length, 3);
});

test('at 이 있는 부품은 그 자리에 두고, 다른 부품은 비킨다', () => {
  const s = toLayout(drawn(LDO, { op: 'part.move', input: { part: 'C1', at: [0, 0], turn: 90 } }));
  const L = schLayout(s);
  const c1 = L.parts.find((p) => p.ref === 'C1')!;
  assert.deepEqual([c1.x, c1.y, c1.turn, c1.fixed], [0, 0, 90, true]);
  for (const p of L.parts) if (p !== c1) assert.ok(!overlap(p.box, c1.box), p.ref);
});

test('모르는 종류는 네모에 종류 이름을 적고, 핀 이름과 번호로 핀을 찾는다', () => {
  const s = toLayout(drawn({ op: 'circuit.draw', input: { parts: [{ ref: 'K1', kind: 'relay', pins: ['COIL1', 'COIL2', 'COM', 'NO'] }, { ref: 'R1', kind: 'resistor' }], nets: [{ name: 'A', pins: ['K1.COM', 'R1.1'] }] } }));
  const L = schLayout(s);
  const k1 = L.parts.find((p) => p.ref === 'K1')!;
  assert.equal(k1.boxed, true);
  assert.ok(k1.texts.some((t) => t.s === 'relay'), JSON.stringify(k1.texts));
  assert.ok(!SCH_KINDS.includes('relay'));
  const part = { ref: 'U1', kind: 'opamp' };
  assert.deepEqual(schPins(part).map((p: { n: string; name?: string }) => `${p.n} ${p.name}`), ['1 +', '2 -', '3 OUT', '4 V+', '5 V-']);
  assert.equal(schPinKey(part, 'in+'), '1');
  assert.equal(schPinKey(part, 'out'), '3');
  assert.equal(schPinKey(part, '9'), null);
});

test('화면 파일에 들어간 기호, 배치, 그리기는 논리의 것과 같은 글이다', async () => {
  const { buildPage, cut, SHARED } = await import(String(new URL('../screen/page.mjs', import.meta.url)));
  const page: string = await buildPage(pluginDir);
  const built = fs.readFileSync(path.join(pluginDir, 'ui/index.html'), 'utf8');
  assert.equal(built, page, 'ui/index.html is old. Run node build.mjs');
  for (const name of SHARED as string[]) {
    const source = fs.readFileSync(path.join(pluginDir, 'src', `${name}.js`), 'utf8').replace(/\r\n/g, '\n');
    const body = cut(source, name);
    assert.ok(body.length > 1000, name);
    assert.equal(page.split(body).length, 2, `${name}.js is not in the page as it is`);
    assert.equal(cut(page, name), body, name);
  }
});

test('공통 파일은 시각, 난수, 삼각함수, 전역을 쓰지 않는다', () => {
  for (const name of ['symbols', 'layout', 'draw']) {
    const text = fs.readFileSync(path.join(pluginDir, 'src', `${name}.js`), 'utf8').replace(/(^|\s)\/\/.*|\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(text, /\bDate\b|Math\.random|performance|Math\.(sin|cos|tan|atan2?|asin|acos)\b|globalThis|window\.|\bthis\b/, name);
    // 맨 바깥의 값은 const 뿐이다. 바뀌는 값(let, var)은 함수 안에만 있다
    assert.doesNotMatch(text, /^(let|var)\s/m, name);
  }
});

// --- 0.1.1: 전원에만 붙은 부품, beside, 자리를 받은 부품 둘레, 겹치는 글 ---
const partOf = (L: Layout, ref: string) => { const p = L.parts.find((x) => x.ref === ref); assert.ok(p, ref); return p; };
const pinOf = (L: Layout, ref: string, n: string) => { const q = partOf(L, ref).pins.find((x) => x.n === n); assert.ok(q, `${ref}.${n}`); return q; };
/** 두 핀 끝 사이의 거리(가로 + 세로, 격자) */
const apart = (L: Layout, a: string, b: string) => {
  const [p, q] = [a, b].map((t) => pinOf(L, t.slice(0, t.indexOf('.')), t.slice(t.indexOf('.') + 1)));
  return Math.abs(p.x - q.x) + Math.abs(p.y - q.y);
};
/** 부품 기호 둘(핀 끝까지) 사이의 빈 거리. 겹치면 0 */
const between = (a: { box: { x0: number; y0: number; x1: number; y1: number } }, b: typeof a) => Math.max(0, a.box.x0 - b.box.x1, b.box.x0 - a.box.x1) + Math.max(0, a.box.y0 - b.box.y1, b.box.y0 - a.box.y1);
/** 콘덴서의 전원 핀 끝과 그것이 돕는 핀 끝이 이보다 가깝다(0.1.0 은 맨 아래 줄에 두어 C1 은 80 칸, C3 은 29 칸쯤 떨어졌다) */
const NEAR = 20;

test('전원에만 붙은 콘덴서는 그것이 돕는 핀 옆에 세운다. 전원이 위, 접지가 아래다', () => {
  const L = laid.get('ATtiny')!;
  // 1 uF 이상은 레귤레이터의 핀, 그보다 작은 것은 다른 칩의 전원 핀
  for (const [cap, host] of [['C1.1', 'U1.3'], ['C2.1', 'U1.2'], ['C3.1', 'U2.8']]) {
    assert.ok(apart(L, cap, host) <= NEAR, `${cap} to ${host}: ${apart(L, cap, host)}`);
    const ref = cap.slice(0, 2);
    const [top, bottom] = [pinOf(L, ref, '1'), pinOf(L, ref, '2')];
    assert.ok(top.x === bottom.x && top.y < bottom.y, `${ref} stands with the supply on top`);
  }
  // 같은 핀의 콘덴서 여럿은 나란히 둔다
  const more = schLayout(toLayout(drawn(ATTINY,
    { op: 'part.add', input: { ref: 'C4', kind: 'capacitor', value: '100n', connect: { 1: '3V3', 2: 'GND' } } },
    { op: 'part.add', input: { ref: 'C5', kind: 'capacitor', value: '10u', connect: { 1: '3V3', 2: 'GND' } } })));
  for (const [cap, host] of [['C3.1', 'U2.8'], ['C4.1', 'U2.8'], ['C2.1', 'U1.2'], ['C5.1', 'U1.2']]) assert.ok(apart(more, cap, host) <= NEAR + 8, `${cap} to ${host}: ${apart(more, cap, host)}`);
  assert.deepEqual(drawingStats(more).overlaps, []);
  for (const [a, b] of [['C3', 'C4'], ['C2', 'C5']]) assert.equal(pinOf(more, a, '1').y, pinOf(more, b, '1').y, `${a} and ${b} side by side`);
  // 555 의 전지는 회로의 왼쪽, 회로 가까이에 둔다(맨 아래 줄이 아니다)
  const blinker = laid.get('blinker')!;
  const bt1 = partOf(blinker, 'BT1');
  const others = blinker.parts.filter((p) => p !== bt1);
  assert.ok(others.every((p) => bt1.box.x1 < p.box.x0), 'BT1 is on the left');
  assert.ok(Math.min(...others.map((p) => between(bt1, p))) <= 12, 'BT1 is near the circuit');
  assert.ok(bt1.box.y0 < Math.max(...others.map((p) => p.box.y1)), 'BT1 is not below the circuit');
});

test('beside 로 둔 부품은 그 핀의 부품이 움직여도 옆에 있고, 그 부품이 없어지면 그림이 스스로 놓는다', () => {
  // C2(22 uF)는 스스로는 U1.VOUT 옆으로 가지만, 사람이 U2 의 전원 핀 옆을 원했다
  const c = drawn(ATTINY, { op: 'part.move', input: { part: 'C2', beside: 'U2.VCC' } });
  const L1 = schLayout(toLayout(c));
  assert.ok(apart(L1, 'C2.1', 'U2.8') <= NEAR, `before: ${apart(L1, 'C2.1', 'U2.8')}`);
  // 부품을 더하고 U2 를 옮겨도 C2 는 따라간다(0.1.0 은 그때의 자리를 at 으로 적어 남았다)
  const later = drawn(ATTINY, { op: 'part.move', input: { part: 'C2', beside: 'U2.VCC' } },
    { op: 'part.add', input: { ref: 'R9', kind: 'resistor', value: '1k', connect: { 1: 'LED', 2: 'GND' } } },
    { op: 'part.add', input: { ref: 'J2', kind: 'connector', pins: 4, connect: { 1: 'RESET', 2: 'BTN', 3: 'LED', 4: 'GND' } } });
  const L2 = schLayout(toLayout(later));
  assert.ok(apart(L2, 'C2.1', 'U2.8') <= NEAR, `after adding: ${apart(L2, 'C2.1', 'U2.8')}`);
  for (const at of [[70, 60], [-20, 5], [0, 0]]) {
    const L3 = schLayout(toLayout(drawn(ATTINY, { op: 'part.move', input: { part: 'C2', beside: 'U2.VCC' } }, { op: 'part.move', input: { part: 'U2', at } })));
    assert.deepEqual([partOf(L3, 'U2').x, partOf(L3, 'U2').y], at);
    assert.ok(apart(L3, 'C2.1', 'U2.8') <= NEAR, `U2 at ${at}: ${apart(L3, 'C2.1', 'U2.8')}`);
    assert.deepEqual(drawingStats(L3).overlaps, [], `U2 at ${at}`);
  }
  // 신호 넷의 부품도 옆에 둘 수 있다
  const L4 = schLayout(toLayout(drawn(ATTINY, { op: 'part.move', input: { part: 'R3', beside: 'U1.VOUT' } })));
  assert.ok(between(partOf(L4, 'R3'), partOf(L4, 'U1')) <= 12, 'R3 beside U1');
  // 그 부품이 없어지면 beside 가 없는 것과 같은 그림이다
  const gone = schLayout(toLayout(drawn(ATTINY, { op: 'part.move', input: { part: 'C2', beside: 'U2.VCC' } }, { op: 'part.remove', input: { part: 'U2' } })));
  const plain = schLayout(toLayout(drawn(ATTINY, { op: 'part.remove', input: { part: 'U2' } })));
  assert.deepEqual(gone.parts.map((p) => [p.ref, p.x, p.y, p.turn]), plain.parts.map((p) => [p.ref, p.x, p.y, p.turn]));
  // 서로의 옆에 두는 고리(조작은 막지만 들여온 record 에는 있을 수 있다)는 둘 다 그림이 스스로 놓는다
  const s = toLayout(drawn(ATTINY));
  const loop = structuredClone(s);
  loop.parts.find((p) => p.ref === 'R1')!.beside = 'D1.1';
  loop.parts.find((p) => p.ref === 'D1')!.beside = 'R1.2';
  assert.deepEqual(schLayout(loop).parts.map((p) => [p.ref, p.x, p.y]), schLayout(s).parts.map((p) => [p.ref, p.x, p.y]));
});

test('자리를 받은 부품이 있어도 이어진 부품은 그 둘레에 모이고, 선이 그림을 가로지르지 않는다', () => {
  const free = drawingStats(laid.get('ATtiny')!);
  const L = laid.get('ATtiny with U1 and U2 fixed')!;
  assert.deepEqual([partOf(L, 'U1').x, partOf(L, 'U1').y, partOf(L, 'U2').x, partOf(L, 'U2').y], [34, 8, 30, 34]);
  const fixedStats = drawingStats(L);
  // 0.1.0 은 선의 길이 262, 엇갈림 6 이었다(스스로 놓으면 55, 0)
  assert.ok(fixedStats.length <= free.length + 20, `length ${fixedStats.length}, free ${free.length}`);
  assert.ok(fixedStats.crossings <= free.crossings, `crossings ${fixedStats.crossings}, free ${free.crossings}`);
  for (const ref of ['R2', 'SW1', 'R3']) assert.ok(between(partOf(L, ref), partOf(L, 'U2')) <= 12, `${ref} stays near U2`);
  for (const [cap, host] of [['C1.1', 'U1.3'], ['C2.1', 'U1.2'], ['C3.1', 'U2.8']]) assert.ok(apart(L, cap, host) <= NEAR, `${cap} to ${host}`);
});

test('글, 전원 기호, 이름표는 서로 겹치지 않는다(같은 넷의 핀이 마주 보아도)', () => {
  const cases: [string, Layout][] = [...laid, ['kinds', schLayout(toLayout(drawn(KINDS)))]];
  // C1 의 5V 핀을 U1.VIN 과 마주 보게 1 칸에서 6 칸 떨어뜨려 고정한다(0.1.0 은 두 5V 기호가 겹쳤다)
  const base = schLayout(toLayout(drawn(ATTINY, FIX_U1_U2[0], { op: 'part.move', input: { part: 'C1', at: [0, 0], turn: 180 } })));
  const vin = pinOf(base, 'U1', '3');
  const lead = pinOf(base, 'C1', '1');
  assert.deepEqual(lead.d.map((v) => v + 0), [1, 0]);
  for (let gap = 1; gap <= 6; gap += 1) {
    const at = [vin.x - gap - lead.x, vin.y - lead.y];
    const L = schLayout(toLayout(drawn(ATTINY, FIX_U1_U2[0], { op: 'part.move', input: { part: 'C1', at, turn: 180 } })));
    assert.equal(pinOf(L, 'C1', '1').x, vin.x - gap);
    // 두 핀 모두 5V 기호가 있고, 적어도 하나는 이름을 적는다
    const fives = L.parts.flatMap((p) => p.powers.filter((g) => (p.ref === 'C1' && g.pin === '1') || (p.ref === 'U1' && g.pin === '3')));
    assert.equal(fives.length, 2);
    assert.ok(fives.some((g) => g.texts.length), `gap ${gap}: a 5V name`);
    cases.push([`facing ${gap}`, L]);
  }
  for (const [name, L] of cases) assert.deepEqual(drawingStats(L).overlaps, [], name);
});
