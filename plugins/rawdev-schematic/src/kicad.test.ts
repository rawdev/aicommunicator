// KiCad 회로도 내보내기(export.ts 의 kicad). KiCad 없이 파일을 읽어 본다: 모든 부품, 선분, 이름표, 전원 기호가 있는지, 핀 끝이 격자 위에 있고
// 그림의 핀 끝과 같은 곳인지(y 와 돌림), 파일만으로 이은 넷이 회로의 넷과 같은지, 같은 회로는 같은 파일인지.
// 실제 KiCad 10 으로 열어 넷리스트를 견주는 확인은 check/kicad.check.mts 다(KiCad 가 있을 때만 돈다).
import assert from 'node:assert/strict';
import test from 'node:test';
import { schLayout } from './layout.js';
import { schPins } from './symbols.js';
import { toLayout } from './circuit.ts';
import { KICAD_LIB, KICAD_VERSION, kicad, kicadNetName, kicadUuid } from './export.ts';
import type { Circuit } from './model.ts';
import { ATTINY, BLINKER, KINDS, LDO, synthetic } from './samples.ts';
import { drawn, kids, partId, sexpr, value, type S } from './tools.ts';

const MM = 1.27;
const num = (s: S) => Number(s);
/** at 이나 xy 의 두 수 */
const xy = (l: S[]): [number, number] => [num(l[1]), num(l[2])];
const onGrid = (v: number) => Math.abs(v / MM - Math.round(v / MM)) < 1e-6;
const key = (p: [number, number]) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
/** KiCad 의 기호 놓기: 기호 안의 점(y 가 위)을 화면 쪽(y 가 아래)으로 바꾼 뒤 반시계 방향으로 angle 만큼 돌린다 */
function place(lx: number, ly: number, angle: number): [number, number] {
  let [x, y] = [lx, -ly];
  for (let k = 0; k < angle / 90; k += 1) [x, y] = [y, -x];
  return [x, y];
}

interface LibPin { n: string; name: string; at: [number, number]; angle: number; type: string }
/** 파일을 읽은 것 */
function readSch(text: string) {
  const top = sexpr(text);
  assert.equal(top[0], 'kicad_sch');
  const libs = new Map<string, { power: boolean; pins: LibPin[] }>();
  for (const l of kids(kids(top, 'lib_symbols')[0], 'symbol')) {
    const pins: LibPin[] = [];
    for (const unit of kids(l, 'symbol')) {
      for (const p of kids(unit, 'pin')) pins.push({ type: p[1] as string, n: value(p, 'number')!, name: value(p, 'name')!, at: xy(kids(p, 'at')[0]), angle: num(kids(p, 'at')[0][3]) });
    }
    libs.set(l[1] as string, { power: kids(l, 'power').length === 1, pins });
  }
  const symbols = kids(top, 'symbol').map((s) => {
    const at = kids(s, 'at')[0];
    const props = new Map(kids(s, 'property').map((p) => [p[1] as string, { text: p[2] as string, hidden: kids(p, 'hide').length === 1, at: xy(kids(p, 'at')[0]), angle: num(kids(p, 'at')[0][3]) }]));
    return { lib: value(s, 'lib_id')!, at: xy(at), angle: num(at[3]), props, uuid: value(s, 'uuid')!, pins: kids(s, 'pin').map((p) => p[1] as string), instances: kids(kids(s, 'instances')[0], 'project') };
  });
  const wires = kids(top, 'wire').map((w) => kids(kids(w, 'pts')[0], 'xy').map(xy));
  const labels = kids(top, 'label').map((l) => ({ text: l[1] as string, at: xy(kids(l, 'at')[0]), angle: num(kids(l, 'at')[0][3]) }));
  const junctions = kids(top, 'junction').map((j) => xy(kids(j, 'at')[0]));
  const open = kids(top, 'no_connect').map((j) => xy(kids(j, 'at')[0]));
  const uuids = [...text.matchAll(/\(uuid "([^"]+)"\)/g)].map((m) => m[1]);
  return { top, libs, symbols, wires, labels, junctions, open, uuids };
}
type Sch = ReturnType<typeof readSch>;
/** 놓인 기호의 핀 끝(mm, 회로도 좌표)과 몸통 쪽 방향(화면, y 가 아래) */
function pinsOf(sch: Sch, s: Sch['symbols'][number]) {
  const lib = sch.libs.get(s.lib);
  assert.ok(lib, `${s.lib} is in lib_symbols`);
  return lib.pins.map((p) => {
    const [dx, dy] = place(p.at[0], p.at[1], s.angle);
    const a = (p.angle * Math.PI) / 180;
    const [bx, by] = place(Math.round(Math.cos(a)), Math.round(Math.sin(a)), s.angle);
    return { ...p, end: [s.at[0] + dx, s.at[1] + dy] as [number, number], body: [bx, by] };
  });
}

/**
 * 파일만으로 넷을 잇는다. KiCad 처럼 같은 점에 놓인 핀, 선분의 끝, 이름표는 이어지고, 같은 글의 이름표와 같은 값의 전원 기호도 이어진다.
 * 선분의 가운데에 다른 것의 끝이 닿으면 KiCad 와 이 셈이 다를 수 있으므로 그런 곳이 없는지도 본다.
 */
function netsOf(sch: Sch): Map<string, string> {
  const up = new Map<string, string>();
  const top = (k: string): string => { let r = k; while (up.has(r) && up.get(r) !== r) r = up.get(r)!; return r; };
  const join = (a: string, b: string) => { const [x, y] = [top(a), top(b)]; if (x !== y) up.set(x, y); };
  const points: [number, number][] = [];
  const pinAt = new Map<string, string>();
  for (const s of sch.symbols) {
    const ref = s.props.get('Reference')!.text;
    for (const p of pinsOf(sch, s)) {
      points.push(p.end);
      if (ref.startsWith('#PWR')) join(key(p.end), `power ${s.props.get('Value')!.text}`);
      else { join(key(p.end), `pin ${ref}.${p.n}`); pinAt.set(`${ref}.${p.n}`, key(p.end)); }
    }
  }
  for (const w of sch.wires) { join(key(w[0]), key(w[1])); points.push(w[0], w[1]); }
  for (const l of sch.labels) { join(key(l.at), `label ${l.text}`); points.push(l.at); }
  for (const w of sch.wires) {
    const [[x1, y1], [x2, y2]] = w;
    for (const p of points) {
      const inside = (x1 === x2 && Math.abs(p[0] - x1) < 1e-6 && p[1] > Math.min(y1, y2) + 1e-6 && p[1] < Math.max(y1, y2) - 1e-6)
        || (y1 === y2 && Math.abs(p[1] - y1) < 1e-6 && p[0] > Math.min(x1, x2) + 1e-6 && p[0] < Math.max(x1, x2) - 1e-6);
      assert.ok(!inside, `${key(p)} touches the middle of the wire ${key(w[0])} ${key(w[1])}`);
    }
    assert.ok(x1 === x2 || y1 === y2, 'wires are straight');
  }
  return new Map([...pinAt.keys()].map((pin) => [pin, top(`pin ${pin}`)]));
}

type Step = { op: string; input: unknown };
// ATtiny 를 고정한 것은 C1 의 5V 핀이 U1.VIN 과 2 칸 떨어져 마주 보아 전원 기호를 돌린다(0.1.1)
const FACING: Step[] = [{ op: 'part.move', input: { part: 'U1', at: [34, 8] } }, { op: 'part.move', input: { part: 'U2', at: [30, 34] } }, { op: 'part.move', input: { part: 'C1', at: [23, 7], turn: 180 } }];
const CASES: [string, Step[]][] = [['LDO', [LDO]], ['555', [BLINKER]], ['every kind', [KINDS]], ['ATtiny', [ATTINY]], ['ATtiny fixed', [ATTINY, ...FACING]]];

test('모든 부품, 선분, 갈라지는 점, 이름표, 전원 기호, 잇지 않음 표시가 그림과 같은 곳에 있다', () => {
  for (const [name, steps] of CASES) {
    const c = drawn(...steps);
    const text = kicad(c);
    const sch = readSch(text);
    const L = schLayout(toLayout(c), {});
    assert.equal(value(sch.top, 'version'), KICAD_VERSION, name);
    // 그림의 격자 하나는 1.27mm 이고 그림 전체를 정수 격자만큼 옮긴다. 첫 부품으로 옮긴 양을 찾는다
    const first = sch.symbols.find((s) => s.props.get('Reference')!.text === c.parts[L.parts[0].id].ref)!;
    const [ox, oy] = [Math.round(first.at[0] / MM - L.parts[0].x), Math.round(first.at[1] / MM - L.parts[0].y)];
    const mm = (x: number, y: number): [number, number] => [(x + ox) * MM, (y + oy) * MM];
    const same = (a: [number, number], b: [number, number], what: string) => assert.ok(Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6, `${name} ${what}: ${key(a)} is not ${key(b)}`);

    // 부품마다 기호 하나: 번호, 값, 풋프린트, 핀 번호와 이름, 그리고 핀 끝과 핀의 방향이 그림과 같다
    const parts = sch.symbols.filter((s) => !s.props.get('Reference')!.text.startsWith('#'));
    assert.equal(parts.length, L.parts.length, name);
    for (const lp of L.parts) {
      const p = c.parts[lp.id];
      const s = parts.find((x) => x.props.get('Reference')!.text === p.ref);
      assert.ok(s, `${name} ${p.ref}`);
      assert.ok(s.lib.startsWith(`${KICAD_LIB}:`));
      assert.equal(s.props.get('Value')!.text, p.value || p.kind);
      assert.equal(s.props.get('Value')!.hidden, !p.value);
      assert.equal(s.props.get('Footprint')!.text, p.footprint ?? '');
      assert.equal(s.props.get('Reference')!.hidden, false);
      assert.deepEqual(s.instances.map((x) => value(kids(x, 'path')[0], 'reference')), [p.ref]);
      same(s.at, mm(lp.x, lp.y), `${p.ref} origin`);
      const placed = pinsOf(sch, s);
      assert.deepEqual(placed.map((q) => q.n).sort(), schPins(p).map((q) => q.n).sort(), `${name} ${p.ref} pin numbers`);
      for (const q of schPins(p)) assert.equal(placed.find((x) => x.n === q.n)!.name, q.name ?? '', `${name} ${p.ref}.${q.n} name`);
      assert.deepEqual([...s.pins].sort(), schPins(p).map((q) => q.n).sort());
      for (const q of lp.pins) {
        const k = placed.find((x) => x.n === q.n)!;
        same(k.end, mm(q.x, q.y), `${p.ref}.${q.n} (turn ${lp.turn})`);
        assert.ok(onGrid(k.end[0]) && onGrid(k.end[1]), `${name} ${p.ref}.${q.n} on the grid`);
        // KiCad 의 핀 방향(끝에서 몸통 쪽)은 그림의 핀이 밖으로 향하는 쪽(d)의 반대다
        assert.deepEqual(k.body.map((v) => v + 0), [-q.d[0] + 0, -q.d[1] + 0], `${name} ${p.ref}.${q.n} direction (turn ${lp.turn})`);
        assert.equal(k.type, 'passive');
      }
    }

    // 전원 기호: 그림의 전원 기호마다 하나. 값은 넷 이름이고 번호는 숨긴 #PWR 이며 기호는 KiCad 의 전원(power) 기호다
    const powers = sch.symbols.filter((s) => s.props.get('Reference')!.text.startsWith('#PWR'));
    const drawnPowers = L.parts.flatMap((p) => p.powers);
    assert.equal(powers.length, drawnPowers.length, name);
    assert.equal(new Set(powers.map((s) => s.props.get('Reference')!.text)).size, powers.length);
    for (const s of powers) {
      assert.equal(sch.libs.get(s.lib)!.power, true);
      assert.equal(s.props.get('Reference')!.hidden, true);
      assert.deepEqual(sch.libs.get(s.lib)!.pins.map((q) => q.type), ['power_in']);
    }
    for (const g of drawnPowers) {
      const net = kicadNetName(toLayout(c).nets[g.net].name);
      // 핀 끝에 놓거나, 화면에서 옆 기호를 비키느라 줄을 늘린 것은 핀에서 d 쪽으로 늘린 만큼 떨어진 곳에 놓고 그 사이에 선을 긋는다
      const far = [0, 2, 4, 6, 8].find((k) => powers.some((s) => s.props.get('Value')!.text === net && key(pinsOf(sch, s)[0].end) === key(mm(g.x + g.d[0] * k, g.y + g.d[1] * k))));
      assert.ok(far !== undefined, `${name} power symbol of ${net} at ${g.x},${g.y}`);
      if (far) assert.ok(sch.wires.some((w) => key(w[0]) === key(mm(g.x, g.y)) && key(w[1]) === key(mm(g.x + g.d[0] * far, g.y + g.d[1] * far))), `${name} the stem wire of ${net}`);
      // 전원 기호의 핀 방향(몸통 쪽)이 그림의 기호가 뻗는 쪽(d)이다
      const s = powers.find((x) => x.props.get('Value')!.text === net && key(pinsOf(sch, x)[0].end) === key(mm(g.x + g.d[0] * far!, g.y + g.d[1] * far!)))!;
      assert.deepEqual(pinsOf(sch, s)[0].body.map((v) => v + 0), [g.d[0] + 0, g.d[1] + 0], `${name} ${net} power symbol direction`);
      // 화면이 이름을 쓰지 않은 것(옆 핀에 같은 이름이 있을 때, 이름이 GND 인 접지)은 KiCad 에서도 숨긴다
      assert.equal(s.props.get('Value')!.hidden, g.texts.length === 0, `${name} ${net} value shown`);
    }

    // 선분과 갈라지는 점과 이름표
    for (const w of L.wires) assert.ok(sch.wires.some((x) => (key(x[0]) === key(mm(...w.a)) && key(x[1]) === key(mm(...w.b)))), `${name} wire ${w.a} ${w.b}`);
    assert.ok(sch.wires.length >= L.wires.length);
    for (const w of sch.wires) for (const p of w) assert.ok(onGrid(p[0]) && onGrid(p[1]), `${name} wire end ${key(p)} on the grid`);
    assert.deepEqual(sch.junctions.map(key).sort(), L.dots.map((d) => key(mm(d.x, d.y))).sort(), name);
    assert.equal(sch.labels.length, L.labels.length, name);
    for (const l of L.labels) {
      const k = sch.labels.find((x) => key(x.at) === key(mm(l.x, l.y)));
      assert.ok(k, `${name} label at ${l.x},${l.y}`);
      assert.equal(k.text, kicadNetName(toLayout(c).nets[l.net].name));
      // 이름표의 글은 핀에서 밖으로 뻗는다(0 은 오른쪽, 90 은 위, 180 은 왼쪽, 270 은 아래)
      assert.deepEqual(place(1, 0, k.angle).map((v) => v + 0), [l.d[0] + 0, l.d[1] + 0]);
    }
    // 일부러 비운 핀(nc)에는 잇지 않음 표시
    const nc = L.parts.flatMap((lp) => lp.pins.filter((q) => c.parts[lp.id].nc?.includes(q.n)).map((q) => key(mm(q.x, q.y))));
    assert.deepEqual(sch.open.map(key).sort(), nc.sort(), name);

    // uuid 는 모두 다르고 버전 8 의 모양이다
    assert.equal(new Set(sch.uuids).size, sch.uuids.length, name);
    for (const u of sch.uuids) assert.match(u, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  }
});

test('파일만으로 이은 넷이 회로의 넷과 같다(KiCad 의 이음 규칙)', () => {
  for (const [name, steps] of [...CASES, ['300 parts', [synthetic(300)]] as [string, Step[]]]) {
    const c: Circuit = drawn(...steps);
    const sch = readSch(kicad(c));
    const root = netsOf(sch);
    const seen = new Set<string>();
    for (const n of Object.values(c.nets)) {
      const roots = new Set(n.pins.map((p) => root.get(p)));
      assert.equal(roots.size, 1, `${name} ${n.name} is one net in the file: ${n.pins.join(' ')}`);
      const r = [...roots][0]!;
      assert.ok(!seen.has(r), `${name} ${n.name} is joined to another net`);
      seen.add(r);
    }
    // 넷에 없는 핀은 홀로 있다
    const onNet = new Set(Object.values(c.nets).flatMap((n) => n.pins));
    for (const [pin, r] of root) if (!onNet.has(pin)) assert.ok(!seen.has(r), `${name} ${pin} is on no net but joined to one`);
  }
});

test('같은 회로는 같은 파일이고, 부품을 고쳐도 다른 부품의 uuid 는 그대로다', () => {
  const a = kicad(drawn(LDO));
  assert.equal(kicad(drawn(LDO)), a);
  const c = drawn(LDO);
  c.parts[partId(c, 'R1')] = { ...c.parts[partId(c, 'R1')], value: '2.2k' };
  const b = kicad(c);
  assert.notEqual(b, a);
  const uuidOf = (text: string, ref: string) => readSch(text).symbols.find((s) => s.props.get('Reference')!.text === ref)!.uuid;
  for (const ref of ['R1', 'U1', 'C2']) assert.equal(uuidOf(b, ref), uuidOf(a, ref), ref);
  // 다른 회로는 회로도의 uuid 가 다르다
  assert.notEqual(value(sexpr(b), 'uuid'), value(sexpr(a), 'uuid'));
  assert.equal(kicadUuid('x'), kicadUuid('x'));
  assert.notEqual(kicadUuid('x'), kicadUuid('y'));
});

test('종이, 제목, 넷 이름, 글의 방향', () => {
  const small = kicad(drawn(LDO), 'Power "LDO" \\ 3.3V');
  assert.match(small, /^\t\(paper "A4"\)$/m);
  assert.match(small, /^\t\(title_block \(title "Power \\"LDO\\" \\\\ 3\.3V"\)/m);
  assert.doesNotThrow(() => sexpr(small));
  const big = kicad(drawn(synthetic(300)));
  assert.match(big, /^\t\(paper "(A1|A0|User)( portrait| \d+ \d+)?"\)$/m);
  // KiCad 이 버스로 읽는 이름은 괄호를 바꾼다
  assert.equal(kicadNetName('D[0..7]'), 'D(0..7)');
  assert.equal(kicadNetName('X{A}'), 'X(A)');
  assert.equal(kicadNetName('{A}'), '(A)');
  assert.equal(kicadNetName('~{RESET}'), '~{RESET}');
  assert.equal(kicadNetName('VOUT'), 'VOUT');
  assert.equal(kicadNetName('A[1]'), 'A[1]');
  // 돌린 기호의 글도 가로로 읽게 각도를 적는다(KiCad 는 90 도로 돌린 기호의 글에서 가로와 세로를 바꾼다)
  const sch = readSch(kicad(drawn(KINDS)));
  assert.deepEqual([...new Set(sch.symbols.map((s) => s.angle))].sort(), [0, 180, 270, 90].sort());
  for (const s of sch.symbols) for (const f of ['Reference', 'Value']) assert.equal(s.props.get(f)!.angle, s.angle % 180 === 0 ? 0 : 90, `${s.props.get('Reference')!.text} ${f}`);
});
