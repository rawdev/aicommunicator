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
import { BLINKER, LDO, synthetic } from './samples.ts';
import { SCH_KINDS, schPinKey, schPins } from './symbols.js';
import { drawn } from './tools.ts';

const shapes: [string, LayoutInput][] = [['LDO', toLayout(drawn(LDO))], ['blinker', toLayout(drawn(BLINKER))], ['30 parts', toLayout(drawn(synthetic(30)))], ['100 parts', toLayout(drawn(synthetic(100)))]];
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
