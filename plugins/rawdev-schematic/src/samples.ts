// 보기 회로 둘(지시서의 확인용 회로: LDO 와 555 깜박이)과 시험용으로 크게 만드는 회로. 시험과 화면 확인(check/)이 쓴다.
// 설명서(docs/manual.md)의 예도 같은 회로이고 manual.test.ts 가 그 예를 차례로 돌려 본다.

/** 5V 를 받아 3.3V 를 내는 LDO 전원. */
export const LDO = {
  op: 'circuit.draw',
  input: {
  parts: [
    { ref: 'J1', kind: 'connector', value: '5V in', pins: ['VIN', 'GND'] },
    { ref: 'U1', kind: 'chip', value: 'AMS1117-3.3', footprint: 'SOT-223', pins: [{ n: '3', name: 'VIN', side: 'left' }, { n: '2', name: 'VOUT', side: 'right' }, { n: '1', name: 'GND', side: 'bottom' }] },
    { ref: 'C1', kind: 'capacitor', value: '10u', footprint: '0805' },
    { ref: 'C2', kind: 'capacitor-polarized', value: '22u', footprint: '1206' },
    { ref: 'R1', kind: 'resistor', value: '1k', footprint: '0603' },
    { ref: 'D1', kind: 'led', value: 'green', footprint: '0603' },
    { ref: 'J2', kind: 'connector', value: '3.3V out', pins: ['VOUT', 'GND'] },
  ],
  nets: [
    { name: 'VIN', pins: ['J1.VIN', 'U1.VIN', 'C1.1'] },
    { name: 'VOUT', pins: ['U1.VOUT', 'C2.+', 'R1.1', 'J2.VOUT'] },
    { name: 'LED', pins: ['R1.2', 'D1.A'] },
    { name: 'GND', power: '0V', pins: ['J1.GND', 'U1.GND', 'C1.2', 'C2.-', 'D1.K', 'J2.GND'] },
  ],
  },
};

/** 555 로 LED 를 깜박이는 회로(astable). */
export const BLINKER = {
  op: 'circuit.draw',
  input: {
  parts: [
    {
      ref: 'U1', kind: 'chip', value: 'NE555', footprint: 'DIP-8',
      pins: [
        { n: '8', name: 'VCC', side: 'top' }, { n: '4', name: 'RESET', side: 'top' },
        { n: '7', name: 'DIS', side: 'left' }, { n: '6', name: 'THR', side: 'left' }, { n: '2', name: 'TRIG', side: 'left' },
        { n: '3', name: 'OUT', side: 'right' }, { n: '5', name: 'CTRL', side: 'right' },
        { n: '1', name: 'GND', side: 'bottom' },
      ],
    },
    { ref: 'R1', kind: 'resistor', value: '10k' },
    { ref: 'R2', kind: 'resistor', value: '47k' },
    { ref: 'C1', kind: 'capacitor-polarized', value: '10u' },
    { ref: 'C2', kind: 'capacitor', value: '10n' },
    { ref: 'R3', kind: 'resistor', value: '470' },
    { ref: 'D1', kind: 'led', value: 'red' },
    { ref: 'BT1', kind: 'battery', value: '9V' },
  ],
  nets: [
    { name: 'VCC', power: '9V', pins: ['U1.VCC', 'U1.RESET', 'R1.1', 'BT1.+'] },
    { name: 'DIS', pins: ['U1.DIS', 'R1.2', 'R2.1'] },
    { name: 'THR', pins: ['U1.THR', 'U1.TRIG', 'R2.2', 'C1.+'] },
    { name: 'CTRL', pins: ['U1.CTRL', 'C2.1'] },
    { name: 'OUT', pins: ['U1.OUT', 'R3.1'] },
    { name: 'LED', pins: ['R3.2', 'D1.A'] },
    { name: 'GND', power: '0V', pins: ['U1.GND', 'C1.-', 'C2.2', 'D1.K', 'BT1.-'] },
  ],
  },
};

/**
 * USB 5V 에서 3.3V 를 만들어 ATtiny85 에 주는 회로. rawdev 가 0.1.0 으로 그린 실제 작업이다.
 * 전원에만 붙은 콘덴서(C1, C2, C3), 전원 핀만 있는 칩(U1), 고정한 부품 둘레의 배치(0.1.1 의 고침)를 이 회로로 본다.
 */
export const ATTINY = {
  op: 'circuit.draw',
  input: {
  parts: [
    { ref: 'J1', kind: 'connector', pins: [{ n: '1', name: 'VBUS', side: 'right' }, { n: '2', name: 'GND', side: 'right' }] },
    { ref: 'F1', kind: 'fuse' },
    { ref: 'C1', kind: 'capacitor', value: '10u' },
    { ref: 'U1', kind: 'chip', value: 'AMS1117-3.3', pins: [{ n: '3', name: 'VIN', side: 'left' }, { n: '2', name: 'VOUT', side: 'right' }, { n: '1', name: 'GND', side: 'bottom' }] },
    { ref: 'C2', kind: 'capacitor', value: '22u' },
    { ref: 'C3', kind: 'capacitor', value: '100n' },
    { ref: 'R1', kind: 'resistor', value: '1k' },
    { ref: 'D1', kind: 'led' },
    {
      ref: 'U2', kind: 'chip', value: 'ATtiny85', nc: ['3', '6', '7'],
      pins: [
        { n: '1', name: 'PB5/RESET', side: 'left' }, { n: '2', name: 'PB3', side: 'left' }, { n: '3', name: 'PB4', side: 'left' }, { n: '4', name: 'GND', side: 'bottom' },
        { n: '5', name: 'PB0', side: 'right' }, { n: '6', name: 'PB1', side: 'right' }, { n: '7', name: 'PB2', side: 'right' }, { n: '8', name: 'VCC', side: 'top' },
      ],
    },
    { ref: 'R2', kind: 'resistor', value: '10k' },
    { ref: 'SW1', kind: 'push-button' },
    { ref: 'R3', kind: 'resistor', value: '330' },
    { ref: 'D2', kind: 'led' },
  ],
  nets: [
    { name: 'VBUS', pins: ['J1.VBUS', 'F1.1'] },
    { name: '5V', power: '5V', pins: ['F1.2', 'C1.1', 'U1.VIN', 'R1.1'] },
    { name: 'PWR_LED', pins: ['R1.2', 'D1.A'] },
    { name: '3V3', power: '3.3V', pins: ['U1.VOUT', 'C2.1', 'C3.1', 'U2.VCC', 'R2.1'] },
    { name: 'RESET', pins: ['R2.2', 'U2.1'] },
    { name: 'BTN', pins: ['U2.2', 'SW1.1'] },
    { name: 'LED', pins: ['U2.5', 'R3.1'] },
    { name: 'LED_A', pins: ['R3.2', 'D2.A'] },
    { name: 'GND', power: '0V', pins: ['J1.GND', 'C1.2', 'U1.GND', 'C2.2', 'C3.2', 'D1.K', 'U2.GND', 'SW1.2', 'D2.K'] },
  ],
  },
};

/**
 * 기호마다 하나씩. 네 가지 돌림(turn), 정한 자리(at), 돌린 칩, 모르는 종류(relay), 일부러 비운 핀(nc), 핀 하나의 넷과 핀이 많은 넷(이름표),
 * 음의 전원, 옆 핀의 다른 전원(전원 기호의 줄을 늘린다)이 다 있다. KiCad 내보내기의 시험(kicad.test.ts, check/kicad.check.mts)이 쓴다.
 */
export const KINDS = {
  op: 'circuit.draw',
  input: {
  parts: [
    { ref: 'R1', kind: 'resistor', value: '10k', turn: 0 },
    { ref: 'R2', kind: 'resistor', value: '22k', turn: 90 },
    { ref: 'R3', kind: 'resistor', value: '47k', turn: 180 },
    { ref: 'R4', kind: 'resistor', value: '1k', turn: 270 },
    { ref: 'C1', kind: 'capacitor', value: '100n' },
    { ref: 'C2', kind: 'capacitor-polarized', value: '10u', turn: 90 },
    { ref: 'L1', kind: 'inductor', value: '10u', turn: 270 },
    { ref: 'F1', kind: 'fuse', value: '1A' },
    { ref: 'Y1', kind: 'crystal', value: '16MHz' },
    { ref: 'D1', kind: 'diode', value: '1N4148', turn: 180 },
    { ref: 'D2', kind: 'zener', value: '5V1' },
    { ref: 'D3', kind: 'schottky', value: 'BAT54' },
    { ref: 'D4', kind: 'led', value: 'red' },
    { ref: 'Q1', kind: 'npn', value: '2N3904', turn: 90 },
    { ref: 'Q2', kind: 'pnp', value: '2N3906', turn: 180 },
    { ref: 'M1', kind: 'nmos', value: '2N7002', turn: 270 },
    { ref: 'M2', kind: 'pmos', value: 'AO3401' },
    { ref: 'V1', kind: 'voltage-source', value: '5V' },
    { ref: 'I1', kind: 'current-source', value: '1m', turn: 90 },
    { ref: 'BT1', kind: 'battery', value: '3V' },
    { ref: 'SW1', kind: 'switch' },
    { ref: 'SW2', kind: 'push-button', turn: 90 },
    { ref: 'TP1', kind: 'test-point', at: [-30, 0] },
    { ref: 'U1', kind: 'opamp', value: 'LM358' },
    { ref: 'U2', kind: 'opamp', value: 'TL071', turn: 90, pins: [{ n: '3', name: '+' }, { n: '2', name: '-' }, { n: '6', name: 'OUT' }, { n: '7', name: 'V+' }, { n: '4', name: 'V-' }] },
    {
      ref: 'U3', kind: 'chip', value: 'MCU', footprint: 'Package_SO:SOIC-8_3.9x4.9mm_P1.27mm', turn: 90, nc: ['5', '7'],
      pins: [{ n: '1', name: 'VDD', side: 'top' }, { n: '2', name: 'VDDA', side: 'top' }, { n: '3', name: 'GND', side: 'bottom' }, { n: '4', name: 'PA0', side: 'left' }, { n: '5', name: 'PA1', side: 'left' }, { n: '6', name: 'PB0', side: 'right' }, { n: '7', name: 'PB1', side: 'right' }],
    },
    { ref: 'K1', kind: 'relay', value: 'G5V-1', pins: ['COIL+', 'COIL-', 'COM', 'NO', 'NC'], nc: ['5'] },
    { ref: 'J1', kind: 'connector', value: 'Header 14', pins: 14 },
  ],
  nets: [
    { name: 'VCC', power: '5V', pins: ['R1.1', 'U1.V+', 'U2.V+', 'U3.VDD', 'Q2.E', 'M2.S', 'V1.+', 'K1.COIL+'] },
    { name: '3V3', power: '3.3V', pins: ['U3.VDDA', 'BT1.+', 'TP1.1'] },
    { name: 'VEE', power: '-5V', pins: ['U1.V-', 'U2.V-'] },
    { name: 'GND', power: '0V', pins: ['R4.2', 'C1.2', 'C2.-', 'D4.K', 'Q1.E', 'M1.S', 'V1.-', 'BT1.-', 'I1.2', 'U3.GND', 'J1.14', 'D2.A', 'K1.COIL-'] },
    { name: 'A', pins: ['R1.2', 'R2.1', 'C1.1', 'U1.+'] },
    { name: 'B', pins: ['R2.2', 'R3.1', 'L1.1', 'U1.-'] },
    { name: 'C', pins: ['R3.2', 'R4.1', 'D1.A', 'U1.OUT'] },
    { name: 'D', pins: ['L1.2', 'D1.K', 'D2.K', 'Q1.B'] },
    { name: 'E', pins: ['Q1.C', 'D3.A', 'Y1.1'] },
    { name: 'F', pins: ['D3.K', 'Y1.2', 'Q2.B', 'C2.+'] },
    { name: 'G', pins: ['Q2.C', 'M1.G', 'D4.A', 'I1.1'] },
    { name: 'H', pins: ['M1.D', 'M2.G', 'SW1.1', 'U2.+'] },
    { name: 'I', pins: ['M2.D', 'SW1.2', 'SW2.1', 'U2.-'] },
    { name: 'J', pins: ['SW2.2', 'U2.OUT', 'U3.PA0', 'K1.COM'] },
    { name: 'K', pins: ['U3.PB0', 'K1.NO', 'F1.2'] },
    { name: 'LONELY', pins: ['F1.1'] },
    { name: 'BUS', pins: ['J1.1', 'J1.2', 'J1.3', 'J1.4', 'J1.5', 'J1.6', 'J1.7', 'J1.8', 'J1.9', 'J1.10', 'J1.11', 'J1.12', 'J1.13'] },
  ],
  },
};

type Pin = { n: string; name?: string; side?: string };
type Part = { ref: string; kind: string; value?: string; footprint?: string; pins?: Pin[] };
type Net = { name: string; pins: string[]; power?: string };

/**
 * 시험용으로 부품이 count 개쯤인 회로를 만든다. 칩 하나와 수동 부품 아홉의 묶음이 앞 묶음의 출력을 입력으로 받아 사슬처럼 이어지고,
 * 묶음 다섯마다 사슬을 끊어 떨어진 회로 여럿이 된다. 전원은 VCC(5V)와 GND(0V)다.
 */
export function synthetic(count: number): { op: 'circuit.draw'; input: { parts: Part[]; nets: Net[] } } {
  const parts: Part[] = [];
  const nets: Net[] = [];
  const vcc: string[] = [];
  const gnd: string[] = [];
  const blocks = Math.ceil(count / 10);
  for (let b = 1; b <= blocks; b += 1) {
    const u = `U${b}`;
    const r = (k: number) => `R${(b - 1) * 5 + k}`;
    parts.push(
      {
        ref: u, kind: 'chip', value: 'AMP1',
        pins: [{ n: '1', name: 'IN' }, { n: '2', name: 'FB' }, { n: '3', name: 'EN' }, { n: '4', name: 'GND' }, { n: '5', name: 'OUT' }, { n: '6', name: 'A' }, { n: '7', name: 'B' }, { n: '8', name: 'VCC' }],
      },
      { ref: r(1), kind: 'resistor', value: '10k' },
      { ref: r(2), kind: 'resistor', value: '4.7k' },
      { ref: r(3), kind: 'resistor', value: '47k' },
      { ref: r(4), kind: 'resistor', value: '330' },
      { ref: r(5), kind: 'resistor', value: '1k' },
      { ref: `C${b * 2 - 1}`, kind: 'capacitor', value: '100n' },
      { ref: `C${b * 2}`, kind: 'capacitor', value: '1u' },
      { ref: `D${b}`, kind: 'led', value: 'red' },
      { ref: `Q${b}`, kind: 'npn', value: '2N3904' },
    );
    const before = b % 5 === 1 ? null : nets.find((x) => x.name === `OUT${b - 1}`);
    if (before) before.pins.push(`${r(1)}.1`);
    else nets.push({ name: `IN${b}`, pins: [`${r(1)}.1`] });
    nets.push(
      { name: `X${b}`, pins: [`${r(1)}.2`, `${u}.IN`] },
      { name: `FB${b}`, pins: [`${u}.FB`, `${r(2)}.1`, `${r(3)}.1`] },
      { name: `OUT${b}`, pins: [`${u}.OUT`, `${r(3)}.2`, `C${b * 2 - 1}.1`] },
      { name: `A${b}`, pins: [`${u}.A`, `${r(4)}.1`] },
      { name: `LED${b}`, pins: [`${r(4)}.2`, `D${b}.A`] },
      { name: `B${b}`, pins: [`${u}.B`, `${r(5)}.1`] },
      { name: `QB${b}`, pins: [`${r(5)}.2`, `Q${b}.B`] },
      { name: `EN${b}`, pins: [`${u}.EN`, `Q${b}.C`] },
    );
    vcc.push(`${u}.VCC`, `C${b * 2}.1`);
    gnd.push(`${u}.GND`, `${r(2)}.2`, `C${b * 2 - 1}.2`, `C${b * 2}.2`, `D${b}.K`, `Q${b}.E`);
  }
  nets.push({ name: 'VCC', power: '5V', pins: vcc }, { name: 'GND', power: '0V', pins: gnd });
  return { op: 'circuit.draw', input: { parts, nets } };
}
