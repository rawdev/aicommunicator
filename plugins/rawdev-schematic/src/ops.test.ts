// 조작을 실제 코어에 보내 본다: 바뀐 것, 답의 글, 거절과 그 까닭(거절하면 아무것도 바뀌지 않는다).
import assert from 'node:assert/strict';
import test from 'node:test';
import { ok } from '../../../tests/conformance/helpers.ts';
import { BLINKER, LDO } from './samples.ts';
import { SELECTION } from './say.ts';
import { call, circuitOf, netByName, netId, no, one, partId, read, send, snap, start } from './tools.ts';

test('circuit.draw 는 빈 회로에만 그리고, replace 로 다시 그린다', async () => {
  const w = await start([LDO]);
  await no(w, 'circuit.draw', LDO.input, /already has 7 parts\. Add to it with part\.add and pin\.connect, or draw it again with replace: true/, 'INVALID_STATE');
  const r = await one(w, 'circuit.draw', { ...BLINKER.input, replace: true });
  assert.match(r.text, /Drew the circuit again: 8 parts and 7 nets/);
  const c = await circuitOf(w);
  assert.deepEqual(Object.values(c.parts).map((p) => p.ref), ['U1', 'R1', 'R2', 'C1', 'C2', 'R3', 'D1', 'BT1']);
});

test('circuit.draw 의 거절은 무엇을 하면 되는지 말한다', async () => {
  const w = await start([]);
  const draw = (input: object, want: RegExp, code?: string) => no(w, 'circuit.draw', input, want, code);
  await draw({ parts: [] }, /needs parts/);
  await draw({ parts: [{ ref: 'R1', kind: 'resistor' }, { ref: 'r1', kind: 'resistor' }] }, /already a part R1\. .*such as R2/);
  await draw({ parts: [{ ref: '1R', kind: 'resistor' }] }, /reference such as R1/);
  await draw({ parts: [{ ref: 'R.1', kind: 'resistor' }] }, /reference such as R1/);
  await draw({ parts: [{ ref: 'G1', kind: 'ground' }] }, /ground is not a part here\. Power and ground are nets/);
  await draw({ parts: [{ ref: 'U1', kind: 'chip' }] }, /U1 is a chip, so it needs its pins/);
  await draw({ parts: [{ ref: 'R1', kind: 'resistor', pins: 3 }] }, /A resistor has its own pins \(1, 2\)\. Leave pins out, or use kind chip/);
  await draw({ parts: [{ ref: 'U1', kind: 'opamp', pins: ['+', '-', 'OUT', 'X'] }] }, /An opamp pin is named \+, -, OUT, V\+ or V-\. X is not/);
  await draw({ parts: [{ ref: 'U1', kind: 'chip', pins: [{ n: '1' }, { n: '1' }] }] }, /the number 1 twice/);
  await draw({ parts: [{ ref: 'R1', kind: 'resistor', colour: 'red' }] }, /part 1 does not have colour\. Fields: ref, kind/);
  await draw({ parts: [{ ref: 'R1', kind: 'resistor' }], nets: [{ name: 'A', pins: ['R1.3'] }] }, /R1 has no pin "3"\. Its pins: 1, 2/, 'TARGET_NOT_FOUND');
  await draw({ parts: [{ ref: 'R1', kind: 'resistor' }], nets: [{ name: 'A', pins: ['R2.1'] }] }, /There is no part "R2"\. Parts: R1/, 'TARGET_NOT_FOUND');
  await draw({ parts: [{ ref: 'R1', kind: 'resistor' }], nets: [{ name: 'A', pins: ['R1'] }] }, /A pin is the part and the pin with a dot, such as "R1\.2"/, 'TARGET_NOT_FOUND');
  await draw({ parts: [{ ref: 'R1', kind: 'resistor' }], nets: [{ name: 'A', pins: ['R1.1'] }, { name: 'B', pins: ['R1.1'] }] }, /R1\.1 is already on net A\. A pin is on one net only/);
  await draw({ parts: [{ ref: 'R1', kind: 'resistor' }], nets: [{ name: 'A', pins: ['R1.1'] }, { name: 'a', pins: ['R1.2'] }] }, /already a net A\. .*net\.merge/);
  await draw({ parts: [{ ref: 'R1', kind: 'resistor' }], nets: [{ name: 'A', pins: [] }] }, /needs at least one pin/);
  await draw({ parts: [{ ref: 'R1', kind: 'resistor' }], nets: [{ name: 'GND', power: 'ground', pins: ['R1.1'] }] }, /a voltage such as "5V", "3\.3V", "-12V", or "0V" for ground/);
  await draw({ parts: [{ ref: 'R1', kind: 'resistor' }], nets: [{ name: 'V OUT', pins: ['R1.1'] }] }, /no spaces, commas or quotes/);
});

test('이름과 번호로 핀을 받고, 넷에는 번호로 적는다', async () => {
  const w = await start([{ op: 'circuit.draw', input: {
    parts: [
      { ref: 'Q1', kind: 'NPN transistor', value: '2N3904' },
      { ref: 'D1', kind: 'LED' },
      { ref: 'U1', kind: 'opamp' },
      { ref: 'U2', kind: 'chip', pins: ['IN', 'GND', { name: 'OUT', side: 'right' }] },
      { ref: 'J1', kind: 'connector', pins: 3 },
    ],
    nets: [{ name: 'A', pins: ['Q1.b', 'D1.K', 'U1.in+', 'U2.out', 'J1.3'] }, { name: 'B', pins: ['U1.Vcc', 'U2.2'] }],
  } }]);
  const c = await circuitOf(w);
  assert.deepEqual(netByName(c, 'A').pins, ['Q1.1', 'D1.2', 'U1.1', 'U2.3', 'J1.3']);
  assert.deepEqual(netByName(c, 'B').pins, ['U1.4', 'U2.2']);
  assert.equal(c.parts[partId(c, 'Q1')].kind, 'npn');
  assert.equal(c.parts[partId(c, 'D1')].kind, 'led');
  assert.deepEqual(c.parts[partId(c, 'U2')].pins, [{ n: '1', name: 'IN' }, { n: '2', name: 'GND' }, { n: '3', name: 'OUT', side: 'right' }]);
});

test('part.add 는 connect 로 핀을 넷에 잇고, 없는 넷은 만든다', async () => {
  const w = await start([LDO]);
  const r = await one(w, 'part.add', { ref: 'C3', kind: 'capacitor', value: '100n', connect: { 1: 'VOUT', 2: 'GND' } }, '$c3');
  assert.match(r.text, /Added C3 \(capacitor 100n\): C3\.1 on VOUT; C3\.2 on GND/);
  assert.match(r.id, /^pt\d+$/);
  const r2 = await one(w, 'part.add', { ref: 'TP1', kind: 'test-point', connect: { 1: 'PROBE' } });
  assert.match(r2.text, /TP1\.1 on the new net PROBE\. New to look at: Net PROBE has only one pin \(TP1\.1\)/);
  const c = await circuitOf(w);
  assert.ok(netByName(c, 'VOUT').pins.includes('C3.1'));
  await no(w, 'part.add', { ref: 'C3', kind: 'capacitor' }, /already a part C3\. .*such as C4/);
  await no(w, 'part.add', { ref: 'C9', kind: 'capacitor', connect: { 3: 'VOUT' } }, /C9 has no pin "3"/, 'TARGET_NOT_FOUND');
  await no(w, 'part.add', { ref: 'C9', kind: 'capacitor', connect: { 1: 5 } }, /connect is \{ "pin": "net name" \}/);
});

test('part.set 은 값과 종류를 바꾸고, 없어진 핀을 넷에서 뺀다', async () => {
  const w = await start([LDO]);
  const r = await one(w, 'part.set', { part: 'R1', value: '4.7k', footprint: '0603' });
  assert.match(r.text, /Changed the value, footprint of R1 \(resistor 4\.7k\)/);
  const r2 = await one(w, 'part.set', { part: 'U1', pins: [{ n: '1', name: 'GND' }, { n: '3', name: 'VIN' }] });
  assert.match(r2.text, /took U1\.2 off the nets, because U1 has no such pins now/);
  const c = await circuitOf(w);
  assert.deepEqual(netByName(c, 'VOUT').pins, ['C2.1', 'R1.1', 'J2.1']);
  const r3 = await one(w, 'part.set', { part: 'R1', value: null, nc: null });
  assert.equal((await circuitOf(w)).parts[partId(c, 'R1')].value, undefined);
  assert.match(r3.text, /Changed the value, nc of R1 \(resistor\)/);
  await no(w, 'part.set', { part: 'R1' }, /needs something to change/);
  await no(w, 'part.set', { part: 'R99', value: '1k' }, /There is no part "R99"\. Parts: J1, U1, C1/, 'TARGET_NOT_FOUND');
  await no(w, 'part.set', { part: 'U1', kind: 'resistor', pins: 2 }, /A resistor has its own pins/);
});

test('nc 로 일부러 비운 핀은 알리지 않고, 이으면 nc 에서 빠진다', async () => {
  const w = await start([BLINKER]);
  const r = await one(w, 'pin.disconnect', { pins: ['U1.CTRL'] });
  assert.match(r.text, /Took U1\.CTRL off CTRL\. New to look at: U1 pin 5 \(CTRL\) is not connected; Net CTRL has only one pin \(C2\.1\)/);
  const r2 = await one(w, 'part.set', { part: 'U1', nc: ['CTRL'] });
  assert.doesNotMatch(r2.text, /New to look at/);
  const r3 = await one(w, 'pin.connect', { pins: ['U1.5', 'C2.1'], net: 'CTRL' });
  assert.match(r3.text, /Connected U1\.CTRL to CTRL, which now has 2 pins/);
  assert.equal((await circuitOf(w)).parts[partId(await circuitOf(w), 'U1')].nc, undefined);
});

test('part.remove 와 part.rename 은 넷을 따라 고친다', async () => {
  const w = await start([LDO]);
  const r = await one(w, 'part.rename', { part: 'R1', to: 'R10' });
  assert.match(r.text, /Renamed R1 to R10\. The nets now list its 2 pins as R10/);
  let c = await circuitOf(w);
  assert.deepEqual(netByName(c, 'LED').pins, ['R10.2', 'D1.1']);
  await no(w, 'part.rename', { part: 'R10', to: 'c1' }, /already a part C1/);
  await no(w, 'part.rename', { part: 'R10', to: 'R10' }, /already called R10/, 'INVALID_STATE');
  const r2 = await one(w, 'part.remove', { parts: ['R10', 'D1'] });
  assert.match(r2.text, /Removed R10, D1 and took 4 pins off the nets; net LED had no pins left and was removed/);
  c = await circuitOf(w);
  assert.equal(Object.values(c.nets).some((n) => n.name === 'LED'), false);
  assert.deepEqual(netByName(c, 'VOUT').pins, ['U1.2', 'C2.1', 'J2.1']);
});

test('beside 는 부품 이름을 바꾸면 따라 고치고, 주인이 없어지면 알린다', async () => {
  const w = await start([LDO]);
  await one(w, 'part.move', { part: 'C2', beside: 'U1.VOUT' });
  // 읽는 글과 고른 것의 글은 핀 이름으로 적는다
  assert.match((await read(w)).text, /C2 \(pt\d+\) capacitor-polarized 22u, footprint 1206, beside U1\.VOUT/);
  let c = await circuitOf(w);
  const said = call('describeSelection', [await snap(w), { selection: { kind: SELECTION, items: [{ type: 'part', id: partId(c, 'C2') }] } }]);
  assert.match(said.text, /C2 \(capacitor-polarized 22u, pt\d+\), footprint 1206, beside U1\.VOUT: pins/);
  const r = await one(w, 'part.rename', { part: 'U1', to: 'U5' });
  assert.match(r.text, /Renamed U1 to U5\. The nets now list its 3 pins as U5\. C2 still stays beside it/);
  c = await circuitOf(w);
  assert.equal(c.parts[partId(c, 'C2')].beside, 'U5.2');
  assert.doesNotMatch((await one(w, 'part.set', { part: 'C2', value: '47u' })).text, /beside/);
  const r2 = await one(w, 'part.remove', { part: 'U5' });
  assert.match(r2.text, /C2 was beside U5\.VOUT, so the drawing places it by itself until you move it again or use part\.move free: true/);
  assert.match(r2.text, /New to look at: .*C2 is set to go beside U5\.2, but there is no part U5 now, so the drawing places C2 by itself/);
  c = await circuitOf(w);
  assert.equal(c.parts[partId(c, 'C2')].beside, 'U5.2');
  // 같은 이름의 부품이 다시 오면 다시 그 옆이고 알림도 없어진다
  await one(w, 'part.add', { ref: 'U5', kind: 'chip', pins: [{ n: '1', name: 'GND' }, { n: '2', name: 'VOUT' }] });
  assert.doesNotMatch((await read(w)).text, /set to go beside/);
  // 그 핀이 없어지면 알린다
  const r3 = await one(w, 'part.set', { part: 'U5', pins: [{ n: '1', name: 'GND' }] });
  assert.match(r3.text, /New to look at: .*C2 is set to go beside U5\.2, but U5 has no pin 2 now, so the drawing places C2 by itself/);
  const r4 = await one(w, 'part.move', { part: 'C2', free: true });
  assert.match(r4.text, /C2 is placed by the drawing again/);
  assert.doesNotMatch((await read(w)).text, /set to go beside/);
});

test('part.move 는 자리와 돌림을 정하고 풀어 준다', async () => {
  const w = await start([LDO]);
  const r = await one(w, 'part.move', { part: 'C1', at: [4, 30], turn: 90 });
  assert.match(r.text, /C1 is fixed at 4, 30 and turned 90 degrees/);
  let c = await circuitOf(w);
  assert.deepEqual([c.parts[partId(c, 'C1')].at, c.parts[partId(c, 'C1')].turn], [[4, 30], 90]);
  const r2 = await one(w, 'part.move', { part: 'C1', free: true, turn: null });
  assert.match(r2.text, /placed by the drawing again and turned by the drawing again/);
  const r3 = await one(w, 'part.move', { part: 'D1', beside: 'U1.VOUT' });
  assert.match(r3.text, /^D1 is placed beside U1\.VOUT and stays beside it when U1 moves$/);
  c = await circuitOf(w);
  assert.equal(c.parts[partId(c, 'C1')].at, undefined);
  // 0.1.1: 자리가 아니라 핀을 적는다(핀 번호로)
  assert.deepEqual([c.parts[partId(c, 'D1')].beside, c.parts[partId(c, 'D1')].at], ['U1.2', undefined]);
  // at 과 beside 는 하나만 남고, free 는 둘 다 지운다
  await one(w, 'part.move', { part: 'D1', at: [3, 4] });
  c = await circuitOf(w);
  assert.deepEqual([c.parts[partId(c, 'D1')].beside, c.parts[partId(c, 'D1')].at], [undefined, [3, 4]]);
  await one(w, 'part.move', { part: 'D1', beside: 'U1.2' });
  c = await circuitOf(w);
  assert.deepEqual([c.parts[partId(c, 'D1')].beside, c.parts[partId(c, 'D1')].at], ['U1.2', undefined]);
  await one(w, 'part.move', { part: 'D1', free: true });
  c = await circuitOf(w);
  assert.deepEqual([c.parts[partId(c, 'D1')].beside, c.parts[partId(c, 'D1')].at], [undefined, undefined]);
  await no(w, 'part.move', { part: 'D1', beside: 'D1.1' }, /D1 cannot go beside its own pin/);
  await no(w, 'part.move', { part: 'D1', beside: 'U9.1' }, /There is no part "U9"/, 'TARGET_NOT_FOUND');
  await no(w, 'part.move', { part: 'D1', beside: 'U1.EN' }, /U1 has no pin "EN"/, 'TARGET_NOT_FOUND');
  // 서로의 옆에 두는 고리는 막는다
  await one(w, 'part.move', { part: 'C2', beside: 'R1.1' });
  await one(w, 'part.move', { part: 'R1', beside: 'D1.1' });
  await no(w, 'part.move', { part: 'D1', beside: 'C2.1' }, /C2 is already placed beside D1, so D1 cannot go beside C2/);
  const r4 = await one(w, 'part.move', { part: 'R1', beside: null });
  assert.match(r4.text, /R1 is placed by the drawing again/);
  await no(w, 'part.move', { part: 'C1' }, /needs at \[x, y\], beside "U1\.3", turn, or free: true/);
  await no(w, 'part.move', { part: 'C1', turn: 45 }, /0, 90, 180 or 270/);
  await no(w, 'part.move', { part: 'C1', at: [1, 2], beside: 'U1.1' }, /Give at or beside, not both/);
  await no(w, 'part.move', { part: 'C1', at: [5000, 0] }, /from -2000 to 2000/);
});

test('pin.connect 와 pin.disconnect', async () => {
  const w = await start([LDO]);
  await no(w, 'pin.connect', { pins: ['R1.2', 'C1.1'] }, /different nets: LED and VIN\. Join the nets with net\.merge/);
  await no(w, 'pin.connect', { pins: ['R1.2'], net: 'VIN' }, /R1\.2 is on LED\. A pin is on one net only\. Take it off with pin\.disconnect first, or join the nets with net\.merge/);
  await no(w, 'pin.connect', { pins: ['C1.1'], net: 'VIN' }, /already on VIN/, 'INVALID_STATE');
  await no(w, 'pin.connect', { pins: ['C1.1'], net: 'VIN', power: '5V' }, /Change its power with net\.set/);
  await one(w, 'part.add', { ref: 'R5', kind: 'resistor' });
  const r = await one(w, 'pin.connect', { pins: ['R5.1', 'U1.VIN'] });
  assert.match(r.text, /Connected R5\.1 to VIN, which now has 4 pins/);
  const r2 = await one(w, 'pin.connect', { pins: ['R5.2'] });
  assert.match(r2.text, /Connected R5\.2 on the new net N1\. New to look at: Net N1 has only one pin \(R5\.2\)/);
  const r3 = await one(w, 'pin.disconnect', { pins: ['R5.1', 'R5.2'] });
  assert.match(r3.text, /Took R5\.1, R5\.2 off VIN, N1; net N1 had no pins left and was removed/);
  await no(w, 'pin.disconnect', { pins: ['R5.1'] }, /not on any net/, 'INVALID_STATE');
});

test('넷의 이름, 합치기, 전원', async () => {
  const w = await start([LDO]);
  await no(w, 'net.rename', { net: 'LED', to: 'vin' }, /already a net VIN/);
  const r = await one(w, 'net.rename', { net: 'LED', to: 'LED_A' });
  assert.match(r.text, /Renamed the net LED to LED_A/);
  const r2 = await one(w, 'net.set', { net: 'VOUT', power: '3.3V' });
  assert.match(r2.text, /VOUT is a supply of 3\.3V/);
  await one(w, 'net.set', { net: 'VIN', power: '+5v' });
  let c = await circuitOf(w);
  assert.equal(netByName(c, 'VIN').power, '5V');
  const r3 = await one(w, 'net.merge', { nets: ['VIN', 'VOUT'] });
  assert.match(r3.text, /Joined VIN, VOUT into VIN \(5V\) with 7 pins\. It joins different supplies: VIN 5V, VOUT 3\.3V/);
  assert.match(r3.text, /New to look at: Net VIN joins different supplies: VIN 5V and VOUT 3\.3V/);
  c = await circuitOf(w);
  assert.deepEqual(netByName(c, 'VIN').clash, ['VIN 5V', 'VOUT 3.3V']);
  const r4 = await one(w, 'net.set', { net: 'VIN', power: null });
  assert.match(r4.text, /VIN is a signal net now/);
  c = await circuitOf(w);
  assert.equal(netByName(c, 'VIN').clash, undefined);
  await no(w, 'net.merge', { nets: ['VIN'] }, /joins two or more nets/);
  await no(w, 'net.set', { net: 'VIN' }, /needs power/);
  await no(w, 'net.set', { net: 'NOPE', power: '5V' }, /There is no net "NOPE"\. Nets: /, 'TARGET_NOT_FOUND');
});

test('알림: 접지가 없는 회로, 양 끝이 한 넷인 전원, 한 넷에 모든 핀', async () => {
  const w = await start([{ op: 'circuit.draw', input: { parts: [{ ref: 'BT1', kind: 'battery' }, { ref: 'R1', kind: 'resistor' }], nets: [{ name: 'A', pins: ['BT1.1', 'BT1.2', 'R1.1', 'R1.2'] }] } }]);
  const r = ok(await send(w, [{ op: 'net.rename', input: { net: 'A', to: 'B' } }]));
  assert.match(r.summary, /New to look at: BT1 \(battery\) has both ends on B, which shorts it; R1 \(resistor\) has all its pins on B, so it does nothing/);
  assert.doesNotMatch(r.summary, /There is no ground net/, 'the notice was there before the change');
  const r2 = ok(await send(w, [{ op: 'part.add', input: { ref: 'R2', kind: 'resistor' } }]));
  assert.match(r2.summary, /New to look at: R2 is not connected to anything/);
  const c = await circuitOf(w);
  assert.ok(netId(c, 'B'));
});

test('as 는 part.add 에만 쓴다', async () => {
  const w = await start([LDO]);
  const f = await send(w, [{ op: 'net.rename', input: { net: 'LED', to: 'X' }, as: '$x' }]);
  assert.equal(f.ok, false);
  assert.match((f as { summary: string }).summary, /makes nothing new to name/);
});
