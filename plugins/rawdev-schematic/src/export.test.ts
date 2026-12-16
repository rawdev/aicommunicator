// 다른 프로그램이 읽는 글: SPICE 넷리스트와 부품 목록(BOM).
import assert from 'node:assert/strict';
import test from 'node:test';
import { bom, csvCell, refOrder, spice, spiceValue } from './export.ts';
import { BLINKER, LDO } from './samples.ts';
import { drawn } from './tools.ts';

test('값을 SPICE 의 수로 옮긴다', () => {
  const cases: [string, string | null][] = [['4k7', '4.7k'], ['10k', '10k'], ['2u2', '2.2u'], ['100n', '100n'], ['4.7µF', '4.7u'], ['1M', '1Meg'], ['1Meg', '1Meg'], ['10 ohm', '10'], ['470R', '470'], ['4R7', '4.7'], ['9V', '9'], ['1K', '1k'], ['1m', '1m'], ['abc', null], ['', null]];
  for (const [v, want] of cases) assert.equal(spiceValue(v), want, v);
});

test('555 깜박이의 SPICE 넷리스트', () => {
  assert.equal(spice(drawn(BLINKER), 'Blinker'), [
    '* Blinker',
    '* Made by the Circuit Diagram plugin (rawdev.schematic). It holds the connections; check values and models before you simulate.',
    'XU1 0 THR OUT VCC CTRL THR DIS VCC NE555',
    'R1 VCC DIS 10k',
    'R2 DIS THR 47k',
    'C1 THR 0 10u',
    'C2 CTRL 0 10n',
    'R3 OUT LED 470',
    'D1 LED 0 red',
    'VBT1 VCC 0 DC 9',
    '* Supply VCC is 9V. Add a source if nothing drives it: VVCC VCC 0 DC 9',
    '* U1 needs a .subckt NE555 with its pins in the order 1 2 3 4 5 6 7 8',
    '* D1 needs a .model red D(...)',
    '.end',
    '',
  ].join('\n'));
});

test('트랜지스터, MOSFET, op amp, 잇지 않은 핀, 겹치는 노드 이름', () => {
  const c = drawn({ op: 'circuit.draw', input: {
    parts: [{ ref: 'Q1', kind: 'npn', value: '2N3904' }, { ref: 'M1', kind: 'nmos', value: '2N7000' }, { ref: 'U1', kind: 'opamp', value: 'LM358' }, { ref: 'SW1', kind: 'switch' }, { ref: 'R1', kind: 'resistor', value: 'big' }],
    nets: [{ name: 'A-B', pins: ['Q1.B', 'U1.OUT'] }, { name: 'A_B', pins: ['Q1.C', 'M1.G'] }, { name: 'GND', power: '0V', pins: ['Q1.E', 'M1.S', 'U1.V-', 'SW1.2'] }, { name: 'VCC', power: '5V', pins: ['U1.V+', 'R1.1'] }],
  } });
  const text = spice(c, 'T');
  assert.match(text, /^Q1 A_B_2 A_B 0 2N3904$/m);
  assert.match(text, /^M1 NC_M1_2 A_B_2 0 0 2N7000$/m);
  assert.match(text, /^XU1 NC_U1_1 NC_U1_2 VCC 0 A_B LM358$/m);
  assert.match(text, /^\* SW1 \(switch\) is not simulated: 1=NC_SW1_1 2=0$/m);
  assert.match(text, /^R1 VCC NC_R1_2 1$/m);
  assert.match(text, /^\* R1 has the value "big", which is not a number\. 1 is written in its place$/m);
  assert.match(text, /^\* U1 needs a \.subckt LM358 with its pins in the order 1 2 4 5 3$/m);
});

test('부품 목록은 종류, 값, 풋프린트가 같은 것을 한 줄에 모은다', () => {
  const c = drawn(LDO, { op: 'part.add', input: { ref: 'C10', kind: 'capacitor', value: '10u', footprint: '0805' } }, { op: 'part.add', input: { ref: 'C3', kind: 'capacitor', value: '10u', footprint: '0805' } });
  assert.equal(bom(c), [
    'References,Quantity,Value,Kind,Footprint',
    'C1 C3 C10,3,10u,capacitor,0805',
    'C2,1,22u,capacitor-polarized,1206',
    'D1,1,green,led,0603',
    'J1,1,5V in,connector,',
    'J2,1,3.3V out,connector,',
    'R1,1,1k,resistor,0603',
    'U1,1,AMS1117-3.3,chip,SOT-223',
    '',
  ].join('\r\n'));
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=1+2'), "'=1+2");
  assert.equal(csvCell('-12V'), "'-12V");
  assert.equal(csvCell('@x'), "'@x");
  assert.deepEqual(['R10', 'C2', 'R2', 'BT1', 'R1'].sort(refOrder), ['BT1', 'C2', 'R1', 'R2', 'R10']);
});
