// 연결 검사(draft 4절)를 코어 없이 논리만으로 본다.
import assert from 'node:assert/strict';
import test from 'node:test';
import { errors, notices } from './check.ts';
import { BLINKER, LDO } from './samples.ts';
import { drawn } from './tools.ts';

const draw = (input: object) => drawn({ op: 'circuit.draw', input });
const codes = (c: ReturnType<typeof drawn>) => notices(c).map((n) => n.code);

test('보기 회로 둘은 볼 것이 없다', () => {
  assert.deepEqual(notices(drawn(LDO)), []);
  assert.deepEqual(notices(drawn(BLINKER)), []);
  assert.deepEqual(errors(drawn(LDO)), []);
});

test('잇지 않은 핀은 nc 가 아니면 알린다', () => {
  const c = draw({ parts: [{ ref: 'U1', kind: 'chip', pins: ['A', 'B', 'C'] }, { ref: 'R1', kind: 'resistor' }], nets: [{ name: 'GND', power: '0V', pins: ['U1.A', 'R1.1'] }] });
  assert.deepEqual(notices(c).map((n) => n.text), ['U1 pins 2 (B), 3 (C) are not connected', 'R1 pin 2 is not connected']);
  const quiet = draw({ parts: [{ ref: 'U1', kind: 'chip', pins: ['A', 'B', 'C'], nc: ['B', '3'] }, { ref: 'R1', kind: 'resistor', nc: [2] }], nets: [{ name: 'GND', power: '0V', pins: ['U1.A', 'R1.1'] }] });
  assert.deepEqual(notices(quiet), []);
  const alone = draw({ parts: [{ ref: 'R1', kind: 'resistor' }, { ref: 'R2', kind: 'resistor' }], nets: [{ name: 'GND', power: '0V', pins: ['R1.1', 'R1.2'] }] });
  assert.deepEqual(notices(alone).map((n) => n.text), ['R1 (resistor) has all its pins on GND, so it does nothing', 'R2 is not connected to anything']);
  assert.deepEqual(notices(alone)[1].parts, ['pt2']);
});

test('핀 하나인 넷, 다른 전원의 합치기, 양 끝이 한 넷인 전원, 접지 없음', () => {
  const c = drawn(
    { op: 'circuit.draw', input: { parts: [{ ref: 'BT1', kind: 'battery', value: '9V' }, { ref: 'V1', kind: 'voltage-source' }, { ref: 'R1', kind: 'resistor' }], nets: [{ name: 'A', power: '5V', pins: ['BT1.+', 'BT1.-', 'R1.1'] }, { name: 'B', power: '3.3V', pins: ['V1.1', 'V1.2'] }, { name: 'C', pins: ['R1.2'] }] } },
    { op: 'net.merge', input: { nets: ['A', 'B'] } },
  );
  assert.deepEqual(codes(c), ['source_short', 'source_short', 'two_supplies', 'one_pin', 'no_ground']);
  const texts = notices(c).map((n) => n.text);
  assert.equal(texts[0], 'BT1 (battery 9V) has both ends on A, which shorts it');
  assert.equal(texts[2], 'Net A joins different supplies: A 5V and B 3.3V');
  assert.equal(texts[3], 'Net C has only one pin (R1.2)');
  assert.equal(texts[4], 'There is no ground net. Mark one with net.set { "net": "GND", "power": "0V" }');
  // 알림이 가리키는 것은 record id 다
  assert.deepEqual(notices(c)[3].nets, ['n3']);
  assert.deepEqual(notices(c)[3].parts, ['pt3']);
});

test('막는 틀림: 같은 번호, 같은 넷 이름, 없는 부품과 핀, 두 넷의 핀', () => {
  const c = drawn(LDO);
  c.parts.pt5 = { ...c.parts.pt5, ref: 'c1' };
  c.nets.n2 = { ...c.nets.n2, name: 'vin', pins: [...c.nets.n2.pins, 'U1.9', 'J1.1'] };
  assert.deepEqual(errors(c).map((e) => e.code), ['same_ref', 'same_net_name', 'no_part', 'no_pin', 'pin_in_two_nets', 'no_part']);
  assert.match(errors(c)[0].message, /Two parts are called c1 \(pt3 and pt5\)/);
});
