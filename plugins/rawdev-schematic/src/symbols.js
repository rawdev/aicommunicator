// 회로 기호(docs/ko/history/draft_plugin_schematic.md 3.2절). 배치(layout.js), 그리기(draw.js), 논리의 핀 찾기와 다음 버전의 KiCad 내보내기가 이 파일 하나를 쓴다.
// 이 파일은 타입 없는 보통 JavaScript 다. 논리(QuickJS)와 화면(ui/index.html)이 같은 글을 쓴다.
// build.mjs 가 아래 "symbols:begin" 과 "symbols:end" 사이를 화면 파일의 같은 표시 사이에 넣고, layout.test.ts 가 둘이 같은지 본다.
// 시각, 난수, 전역 상태, 삼각함수를 쓰지 않는다. 같은 입력이면 같은 결과다(QuickJS 와 브라우저가 같은 수를 낸다).
// 단위는 격자 하나(KiCad 의 50 mil, 1.27 mm)이고 y 는 아래로 간다. 모든 핀 끝은 정수 격자 위에 있다. 기호의 원점은 기호의 가운데다.
// turn 은 화면에서 시계 방향의 각도다. KiCad 의 파일은 y 가 위로 가므로 다음 버전의 내보내기에서 y 를 뒤집어 적는다.

// symbols:begin
/** 그림에서 격자 하나의 크기(px). */
const SCH_GRID = 10;
/** 그림을 아는 종류. 모르는 종류는 chip 처럼 네모에 종류 이름을 적어 그린다. */
const SCH_KINDS = [
  'resistor', 'capacitor', 'capacitor-polarized', 'inductor', 'fuse', 'crystal',
  'diode', 'led', 'zener', 'schottky', 'npn', 'pnp', 'nmos', 'pmos',
  'voltage-source', 'current-source', 'battery',
  'switch', 'push-button', 'connector', 'test-point',
  'chip', 'opamp',
];
/** 흔한 다른 이름. 저장할 때 왼쪽 이름을 오른쪽 이름으로 바꾼다. */
const SCH_ALIASES = {
  res: 'resistor', resistance: 'resistor',
  cap: 'capacitor', 'ceramic-capacitor': 'capacitor',
  'polarized-capacitor': 'capacitor-polarized', electrolytic: 'capacitor-polarized', 'electrolytic-capacitor': 'capacitor-polarized', 'capacitor-electrolytic': 'capacitor-polarized', 'cap-polarized': 'capacitor-polarized', tantalum: 'capacitor-polarized',
  ind: 'inductor', coil: 'inductor', choke: 'inductor',
  xtal: 'crystal', resonator: 'crystal',
  rectifier: 'diode', 'light-emitting-diode': 'led', 'zener-diode': 'zener', 'schottky-diode': 'schottky',
  'npn-transistor': 'npn', 'pnp-transistor': 'pnp',
  'n-mosfet': 'nmos', nmosfet: 'nmos', 'mosfet-n': 'nmos', 'n-channel-mosfet': 'nmos', nfet: 'nmos',
  'p-mosfet': 'pmos', pmosfet: 'pmos', 'mosfet-p': 'pmos', 'p-channel-mosfet': 'pmos', pfet: 'pmos',
  vsource: 'voltage-source', 'dc-source': 'voltage-source', 'dc-voltage-source': 'voltage-source',
  isource: 'current-source',
  cell: 'battery',
  'toggle-switch': 'switch', button: 'push-button', pushbutton: 'push-button', 'tactile-switch': 'push-button', 'push-switch': 'push-button',
  conn: 'connector', header: 'connector', terminal: 'connector', 'terminal-block': 'connector', jack: 'connector',
  testpoint: 'test-point', tp: 'test-point',
  ic: 'chip', 'integrated-circuit': 'chip',
  'op-amp': 'opamp', 'operational-amplifier': 'opamp',
};
const SCH_KIND_NAME = /^[a-z0-9][a-z0-9-]{0,29}$/;
/** 네모로 그리고 핀을 AI 가 적는 종류. 모르는 종류도 네모다. */
const SCH_BOXES = ['chip', 'connector'];

/** 받은 종류 이름을 저장할 모양으로. 소문자로 바꾸고 빈칸과 _ 는 - 로 바꾼 뒤 흔한 이름을 바꾼다. 틀린 모양이면 null. */
function schKindName(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/[\s_]+/g, '-');
  const id = Object.prototype.hasOwnProperty.call(SCH_ALIASES, key) ? SCH_ALIASES[key] : key;
  return SCH_KIND_NAME.test(id) ? id : null;
}
/** 네모로 그리는 종류인가(chip, connector, 모르는 종류). */
const schIsBox = (kind) => SCH_BOXES.includes(kind) || !SCH_KINDS.includes(kind);

// --- 정해진 모양의 기호 ---
// 모양의 조각: ['l', x, y, x, y, ...] 꺾은 선, ['p', ...] 닫힌 선, ['g', ...] 칠한 닫힌 모양, ['c', x, y, r] 원, ['a', x1, y1, x2, y2, r, sweep] 원호.
// 핀: n 은 번호(넷에 적는 이름), name 은 다른 이름, x, y 는 핀 끝, d 는 핀이 밖으로 향하는 방향이다.

const SCH_LEADS = [['l', -3, 0, -2, 0], ['l', 2, 0, 3, 0]];
const schTwo = (a, b) => [{ n: '1', name: a, x: -3, y: 0, d: [-1, 0] }, { n: '2', name: b, x: 3, y: 0, d: [1, 0] }];
const schUpDown = (a, b, far) => [{ n: '1', name: a, x: 0, y: -far, d: [0, -1] }, { n: '2', name: b, x: 0, y: far, d: [0, 1] }];
const SCH_DIODE = [['l', -3, 0, -1, 0], ['l', 1, 0, 3, 0], ['p', -1, -1, 1, 0, -1, 1]];
const SCH_NPN_BODY = [['c', 0.6, 0, 2.5], ['l', -4, 0, -0.6, 0], ['l', -0.6, -1.6, -0.6, 1.6]];
const SCH_MOS_BODY = [['l', -4, 0, -1.2, 0], ['l', -1.2, -1.6, -1.2, 1.6], ['l', -0.5, -2, -0.5, -0.9], ['l', -0.5, -0.5, -0.5, 0.5], ['l', -0.5, 0.9, -0.5, 2]];
const SCH_FIXED = {
  resistor: { pins: schTwo(), box: [-3, -1, 3, 1], shape: [...SCH_LEADS, ['p', -2, -0.8, 2, -0.8, 2, 0.8, -2, 0.8]] },
  capacitor: { pins: schTwo(), box: [-3, -1.6, 3, 1.6], shape: [['l', -3, 0, -0.4, 0], ['l', 0.4, 0, 3, 0], ['l', -0.4, -1.6, -0.4, 1.6], ['l', 0.4, -1.6, 0.4, 1.6]] },
  'capacitor-polarized': {
    pins: schTwo('+', '-'), box: [-3, -1.8, 3, 1.6],
    shape: [['l', -3, 0, -0.6, 0], ['l', 0.6, 0, 3, 0], ['p', -0.6, -1.6, -0.2, -1.6, -0.2, 1.6, -0.6, 1.6], ['g', 0.2, -1.6, 0.6, -1.6, 0.6, 1.6, 0.2, 1.6], ['l', -2.1, -1.3, -1.1, -1.3], ['l', -1.6, -1.8, -1.6, -0.8]],
  },
  inductor: { pins: schTwo(), box: [-3, -1, 3, 1], shape: [...SCH_LEADS, ['a', -2, 0, -1, 0, 0.5, 1], ['a', -1, 0, 0, 0, 0.5, 1], ['a', 0, 0, 1, 0, 0.5, 1], ['a', 1, 0, 2, 0, 0.5, 1]] },
  fuse: { pins: schTwo(), box: [-3, -1, 3, 1], shape: [['l', -3, 0, 3, 0], ['p', -2, -0.6, 2, -0.6, 2, 0.6, -2, 0.6]] },
  crystal: { pins: schTwo(), box: [-3, -1.6, 3, 1.6], shape: [['l', -3, 0, -1.2, 0], ['l', 1.2, 0, 3, 0], ['l', -1.2, -1.2, -1.2, 1.2], ['l', 1.2, -1.2, 1.2, 1.2], ['p', -0.6, -1.6, 0.6, -1.6, 0.6, 1.6, -0.6, 1.6]] },
  diode: { pins: schTwo('A', 'K'), box: [-3, -1.2, 3, 1.2], shape: [...SCH_DIODE, ['l', 1, -1, 1, 1]] },
  led: {
    pins: schTwo('A', 'K'), box: [-3, -2.2, 3, 1.2],
    shape: [...SCH_DIODE, ['l', 1, -1, 1, 1], ['l', -0.2, -1.2, 0.6, -2], ['g', 0.6, -2, 0.42, -1.54, 0.14, -1.82], ['l', 0.6, -1.2, 1.4, -2], ['g', 1.4, -2, 1.22, -1.54, 0.94, -1.82]],
  },
  zener: { pins: schTwo('A', 'K'), box: [-3, -1.2, 3, 1.2], shape: [...SCH_DIODE, ['l', 0.6, -1.2, 1, -1, 1, 1, 1.4, 1.2]] },
  schottky: { pins: schTwo('A', 'K'), box: [-3, -1.2, 3, 1.2], shape: [...SCH_DIODE, ['l', 1.4, -0.6, 1.4, -1, 1, -1, 1, 1, 0.6, 1, 0.6, 0.6]] },
  npn: {
    pins: [{ n: '1', name: 'B', x: -4, y: 0, d: [-1, 0] }, { n: '2', name: 'C', x: 2, y: -4, d: [0, -1] }, { n: '3', name: 'E', x: 2, y: 4, d: [0, 1] }],
    box: [-4, -4, 3.1, 4], shape: [...SCH_NPN_BODY, ['l', -0.6, -0.8, 2, -2, 2, -4], ['l', -0.6, 0.8, 2, 2, 2, 4], ['g', 1.61, 1.82, 0.83, 1.85, 1.12, 1.21]],
  },
  pnp: {
    pins: [{ n: '1', name: 'B', x: -4, y: 0, d: [-1, 0] }, { n: '2', name: 'C', x: 2, y: 4, d: [0, 1] }, { n: '3', name: 'E', x: 2, y: -4, d: [0, -1] }],
    box: [-4, -4, 3.1, 4], shape: [...SCH_NPN_BODY, ['l', -0.6, -0.8, 2, -2, 2, -4], ['l', -0.6, 0.8, 2, 2, 2, 4], ['g', 0.05, -1.1, 0.54, -1.71, 0.83, -1.08]],
  },
  nmos: {
    pins: [{ n: '1', name: 'G', x: -4, y: 0, d: [-1, 0] }, { n: '2', name: 'D', x: 2, y: -4, d: [0, -1] }, { n: '3', name: 'S', x: 2, y: 4, d: [0, 1] }],
    box: [-4, -4, 2.5, 4], shape: [...SCH_MOS_BODY, ['l', -0.5, -1.4, 2, -1.4, 2, -4], ['l', -0.5, 1.4, 2, 1.4, 2, 4], ['l', -0.5, 0, 2, 0, 2, 1.4], ['g', -0.5, 0, 0.3, -0.4, 0.3, 0.4]],
  },
  pmos: {
    pins: [{ n: '1', name: 'G', x: -4, y: 0, d: [-1, 0] }, { n: '2', name: 'D', x: 2, y: 4, d: [0, 1] }, { n: '3', name: 'S', x: 2, y: -4, d: [0, -1] }],
    box: [-4, -4, 2.5, 4], shape: [...SCH_MOS_BODY, ['l', -0.5, -1.4, 2, -1.4, 2, -4], ['l', -0.5, 1.4, 2, 1.4, 2, 4], ['l', -0.5, 0, 2, 0, 2, -1.4], ['g', 1.2, 0, 0.4, -0.4, 0.4, 0.4]],
  },
  'voltage-source': { pins: schUpDown('+', '-', 4), box: [-2, -4, 2, 4], shape: [['c', 0, 0, 2], ['l', 0, -4, 0, -2], ['l', 0, 2, 0, 4], ['l', -0.5, -0.9, 0.5, -0.9], ['l', 0, -1.4, 0, -0.4], ['l', -0.5, 0.9, 0.5, 0.9]] },
  'current-source': { pins: schUpDown(undefined, undefined, 4), box: [-2, -4, 2, 4], shape: [['c', 0, 0, 2], ['l', 0, -4, 0, -2], ['l', 0, 2, 0, 4], ['l', 0, -1.2, 0, 0.6], ['g', -0.5, 0.4, 0, 1.2, 0.5, 0.4]] },
  battery: { pins: schUpDown('+', '-', 3), box: [-1.6, -3, 2, 3], shape: [['l', 0, -3, 0, -0.5], ['l', 0, 0.7, 0, 3], ['l', -1.6, -0.5, 1.6, -0.5], ['g', -0.8, 0.3, 0.8, 0.3, 0.8, 0.7, -0.8, 0.7], ['l', 1.2, -1.5, 2, -1.5], ['l', 1.6, -1.9, 1.6, -1.1]] },
  switch: { pins: schTwo(), box: [-3, -1.4, 3, 1], shape: [['l', -3, 0, -1.9, 0], ['l', 1.9, 0, 3, 0], ['c', -1.6, 0, 0.3], ['c', 1.6, 0, 0.3], ['l', -1.35, -0.15, 1.5, -1.2]] },
  'push-button': { pins: schTwo(), box: [-3, -2, 3, 1], shape: [['l', -3, 0, -1.9, 0], ['l', 1.9, 0, 3, 0], ['c', -1.6, 0, 0.3], ['c', 1.6, 0, 0.3], ['l', -2, -0.9, 2, -0.9], ['l', 0, -0.9, 0, -1.8], ['l', -0.6, -1.8, 0.6, -1.8]] },
  'test-point': { pins: [{ n: '1', x: 0, y: 2, d: [0, 1] }], box: [-1, -1, 1, 2], shape: [['c', 0, 0, 0.6], ['l', 0, 0.6, 0, 2]] },
};

// --- op amp ---
/** op amp 의 핀 역할과 흔한 다른 이름. 역할마다 삼각형의 정해진 곳에 놓인다. */
const SCH_OPAMP_ROLES = {
  '+': ['+', 'in+', 'inp', 'non-inv', 'noninv', 'ni'],
  '-': ['-', 'in-', 'inn', 'inv', 'i'],
  OUT: ['out', 'o', 'output'],
  'V+': ['v+', 'vcc', 'vdd', 'vs+', 'vp'],
  'V-': ['v-', 'vee', 'vss', 'vs-', 'vn', 'gnd'],
};
const SCH_OPAMP_AT = { '+': [-5, -2, -1, 0], '-': [-5, 2, -1, 0], OUT: [7, 0, 1, 0], 'V+': [1, -4, 0, -1], 'V-': [1, 4, 0, 1] };
const SCH_OPAMP_DEFAULT = [{ n: '1', name: '+' }, { n: '2', name: '-' }, { n: '3', name: 'OUT' }, { n: '4', name: 'V+' }, { n: '5', name: 'V-' }];
/** op amp 의 핀 이름이 맡는 역할. 모르는 이름이면 null. */
function schOpampRole(name) {
  if (typeof name !== 'string') return null;
  const key = name.trim().toLowerCase();
  for (const role of Object.keys(SCH_OPAMP_ROLES)) if (SCH_OPAMP_ROLES[role].includes(key)) return role;
  return null;
}

// --- 핀 ---

/** 이 부품의 핀 목록(놓기 전). { n, name?, side? }. 차례는 핀을 적는 차례다. */
function schPins(part) {
  const fixed = SCH_FIXED[part.kind];
  if (fixed) return fixed.pins.map((p) => (p.name ? { n: p.n, name: p.name } : { n: p.n }));
  if (part.kind === 'opamp') return (Array.isArray(part.pins) && part.pins.length ? part.pins : SCH_OPAMP_DEFAULT).map((p) => ({ n: p.n, name: p.name }));
  if (Array.isArray(part.pins) && part.pins.length) return part.pins.map((p) => ({ n: p.n, ...(p.name ? { name: p.name } : {}), ...(p.side ? { side: p.side } : {}) }));
  return [{ n: '1' }, { n: '2' }];
}
/** 핀을 가리키는 글(번호나 이름)을 핀 번호로. 번호, 이름, 대소문자를 가리지 않은 이름(하나뿐일 때), op amp 의 역할 이름 차례로 본다. 없으면 null. */
function schPinKey(part, text) {
  if (typeof text !== 'string' || !text) return null;
  const pins = schPins(part);
  const exact = pins.find((p) => p.n === text) ?? pins.find((p) => p.name === text);
  if (exact) return exact.n;
  const low = text.toLowerCase();
  const named = pins.filter((p) => typeof p.name === 'string' && p.name.toLowerCase() === low);
  if (named.length === 1) return named[0].n;
  if (!named.length && part.kind === 'opamp') {
    const role = schOpampRole(text);
    const hit = role && pins.filter((p) => schOpampRole(p.name) === role);
    if (hit && hit.length === 1) return hit[0].n;
  }
  return null;
}
/** 사람과 AI 가 읽는 핀의 이름. 이름이 그 부품에서 하나뿐이고 빈칸, 점, 쉼표가 없으면 이름(U1.OUT, C1.+), 아니면 번호다. */
function schPinLabel(part, n) {
  const pins = schPins(part);
  const p = pins.find((x) => x.n === n);
  if (!p || typeof p.name !== 'string' || !/^[^\s.,]+$/.test(p.name)) return n;
  const low = p.name.toLowerCase();
  if (pins.some((x) => x !== p && ((typeof x.name === 'string' && x.name.toLowerCase() === low) || x.n === p.name))) return n;
  return p.name;
}

// --- 글의 폭 ---

/** 글의 폭(격자). 글꼴을 모르므로 어림이다. 한글과 한자는 넓다. */
function schTextWidth(text, size) {
  let w = 0;
  for (const ch of String(text)) w += ch.codePointAt(0) > 0x2e7f ? 1 : /[MW@%]/.test(ch) ? 0.82 : /[il.,:;|!'1]/.test(ch) ? 0.34 : 0.6;
  return w * size;
}
const schEven = (v) => Math.ceil(v / 2 - 1e-9) * 2;

// --- 네모 기호(chip, connector, 모르는 종류) ---

const SCH_SIDES = ['left', 'top', 'right', 'bottom'];
const SCH_BOTTOM_NAME = /^(GND|VSS|AGND|DGND|PGND|GNDA|GNDD|V-|VEE)$/i;
const SCH_TOP_NAME = /^(VCC|VDD|V\+|AVCC|AVDD|DVDD|VDDA|VDDIO|VCCIO)$/i;
/** 네모 기호의 핀마다 놓을 쪽(돌리기 전). 적지 않은 핀은 전원 이름이면 위나 아래, 나머지는 앞의 반이 왼쪽이다. connector 는 한쪽(side)에 모은다. */
function schBoxSides(part, side) {
  const pins = schPins(part);
  const out = pins.map((p) => (SCH_SIDES.includes(p.side) ? p.side : null));
  if (part.kind === 'connector') return out.map((s) => s ?? side ?? 'right');
  const free = [];
  pins.forEach((p, i) => {
    if (out[i]) return;
    if (typeof p.name === 'string' && SCH_BOTTOM_NAME.test(p.name)) out[i] = 'bottom';
    else if (typeof p.name === 'string' && SCH_TOP_NAME.test(p.name)) out[i] = 'top';
    else free.push(i);
  });
  const half = Math.ceil(free.length / 2);
  free.forEach((i, k) => { out[i] = k < half ? 'left' : 'right'; });
  return out;
}
/** 돌린 쪽. turn 90 은 왼쪽을 위로 보낸다. */
const schTurnSide = (s, turn) => SCH_SIDES[(SCH_SIDES.indexOf(s) + Math.round(turn / 90)) % 4];
const SCH_PIN_NAME = 1;
const SCH_PIN_NUMBER = 0.8;
/**
 * 네모 기호를 놓은 곳(x, y)에 그린다. 원점은 네모의 가운데이고 폭과 높이가 짝수라 핀 끝이 격자 위에 온다.
 * 위와 아래 핀의 이름은 세로로 쓰고, 옆 핀은 그 이름들이 차지한 띠의 아래부터 놓아 글이 겹치지 않게 한다.
 */
function schBoxPlace(part, x, y, turn, side) {
  const pins = schPins(part);
  const sides = schBoxSides(part, side).map((s) => schTurnSide(s, turn));
  const on = { left: [], right: [], top: [], bottom: [] };
  pins.forEach((p, i) => on[sides[i]].push(i));
  const named = (list) => Math.max(0, ...list.map((i) => (pins[i].name ? schTextWidth(pins[i].name, SCH_PIN_NAME) : 0)));
  const topBand = on.top.length ? named(on.top) + 0.8 : 0;
  const bottomBand = on.bottom.length ? named(on.bottom) + 0.8 : 0;
  const rows = Math.max(on.left.length, on.right.length);
  const start = Math.max(2, schEven(topBand + 1));
  const end = Math.max(2, schEven(bottomBand + 1));
  const H = Math.max(4, rows ? start + (rows - 1) * 2 + end : schEven(topBand + bottomBand + 1.2));
  const across = named(on.left) + named(on.right) + (on.left.length && on.right.length ? 1.6 : 0) + 1.2;
  const minW = part.kind === 'connector' && !pins.some((p) => p.name) ? 2 : 4;
  const W = Math.max(minW, schEven(across), (Math.max(on.top.length, on.bottom.length) + 1) * 2);
  const [x0, y0, x1, y1] = [x - W / 2, y - H / 2, x + W / 2, y + H / 2];
  const shape = [['p', x0, y0, x1, y0, x1, y1, x0, y1]];
  const texts = [];
  const placed = [];
  const put = (i, px, py, d) => { placed[i] = { n: pins[i].n, name: pins[i].name, x: px, y: py, d }; };
  on.left.forEach((i, k) => {
    const py = y0 + start + k * 2;
    put(i, x0 - 2, py, [-1, 0]);
    shape.push(['l', x0 - 2, py, x0, py]);
    if (pins[i].name) texts.push({ s: pins[i].name, x: x0 + 0.6, y: py + 0.35, size: SCH_PIN_NAME, anchor: 'start', cls: 'pn' });
    texts.push({ s: pins[i].n, x: x0 - 1, y: py - 0.3, size: SCH_PIN_NUMBER, anchor: 'middle', cls: 'pnum' });
  });
  on.right.forEach((i, k) => {
    const py = y0 + start + k * 2;
    put(i, x1 + 2, py, [1, 0]);
    shape.push(['l', x1, py, x1 + 2, py]);
    if (pins[i].name) texts.push({ s: pins[i].name, x: x1 - 0.6, y: py + 0.35, size: SCH_PIN_NAME, anchor: 'end', cls: 'pn' });
    texts.push({ s: pins[i].n, x: x1 + 1, y: py - 0.3, size: SCH_PIN_NUMBER, anchor: 'middle', cls: 'pnum' });
  });
  on.top.forEach((i, k) => {
    const px = x0 + 2 + k * 2;
    put(i, px, y0 - 2, [0, -1]);
    shape.push(['l', px, y0 - 2, px, y0]);
    if (pins[i].name) texts.push({ s: pins[i].name, x: px + 0.35, y: y0 + 0.5, size: SCH_PIN_NAME, anchor: 'end', cls: 'pn', up: true });
    texts.push({ s: pins[i].n, x: px + 0.3, y: y0 - 0.7, size: SCH_PIN_NUMBER, anchor: 'start', cls: 'pnum' });
  });
  on.bottom.forEach((i, k) => {
    const px = x0 + 2 + k * 2;
    put(i, px, y1 + 2, [0, 1]);
    shape.push(['l', px, y1, px, y1 + 2]);
    if (pins[i].name) texts.push({ s: pins[i].name, x: px + 0.35, y: y1 - 0.5, size: SCH_PIN_NAME, anchor: 'start', cls: 'pn', up: true });
    texts.push({ s: pins[i].n, x: px + 0.3, y: y1 + 1.5, size: SCH_PIN_NUMBER, anchor: 'start', cls: 'pnum' });
  });
  const ends = placed.filter(Boolean);
  const box = { x0: Math.min(x0, ...ends.map((p) => p.x)), y0: Math.min(y0, ...ends.map((p) => p.y)), x1: Math.max(x1, ...ends.map((p) => p.x)), y1: Math.max(y1, ...ends.map((p) => p.y)) };
  return { pins: placed, box, body: { x0, y0, x1, y1 }, shape, texts, boxed: true };
}

// --- 놓기 ---

/** 점을 turn 만큼 시계 방향으로 돌린다(화면 좌표, y 는 아래). */
function schTurn(px, py, turn) {
  if (turn === 90) return [-py, px];
  if (turn === 180) return [-px, -py];
  if (turn === 270) return [py, -px];
  return [px, py];
}
/** 모양의 조각 하나를 돌리고 옮긴다. */
function schMove(piece, x, y, turn) {
  const [t, ...v] = piece;
  if (t === 'c') { const [cx, cy] = schTurn(v[0], v[1], turn); return [t, x + cx, y + cy, v[2]]; }
  if (t === 'a') { const [ax, ay] = schTurn(v[0], v[1], turn); const [bx, by] = schTurn(v[2], v[3], turn); return [t, x + ax, y + ay, x + bx, y + by, v[4], v[5]]; }
  const out = [t];
  for (let i = 0; i < v.length; i += 2) { const [px, py] = schTurn(v[i], v[i + 1], turn); out.push(x + px, y + py); }
  return out;
}
function schOpampPlace(part, x, y, turn) {
  const pins = schPins(part);
  const roles = pins.map((p) => schOpampRole(p.name));
  const shape = [['p', -3, -4, 5, 0, -3, 4]];
  const used = new Set(roles);
  if (used.has('+')) shape.push(['l', -5, -2, -3, -2], ['l', -2.6, -2, -1.8, -2], ['l', -2.2, -2.4, -2.2, -1.6]);
  if (used.has('-')) shape.push(['l', -5, 2, -3, 2], ['l', -2.6, 2, -1.8, 2]);
  if (used.has('OUT')) shape.push(['l', 5, 0, 7, 0]);
  if (used.has('V+')) shape.push(['l', 1, -4, 1, -2]);
  if (used.has('V-')) shape.push(['l', 1, 4, 1, 2]);
  const placed = pins.map((p, i) => {
    const [px, py, dx, dy] = SCH_OPAMP_AT[roles[i] ?? 'OUT'];
    const [qx, qy] = schTurn(px, py, turn);
    const [ex, ey] = schTurn(dx, dy, turn);
    return { n: p.n, name: p.name, x: x + qx, y: y + qy, d: [ex, ey] };
  });
  return { pins: placed, ...schFrame([-5, -4, 7, 4], shape, x, y, turn), texts: [] };
}
/** 정해진 모양의 상자와 조각을 돌려 놓는다. */
function schFrame(b, shape, x, y, turn) {
  const [ax, ay] = schTurn(b[0], b[1], turn);
  const [bx, by] = schTurn(b[2], b[3], turn);
  const box = { x0: x + Math.min(ax, bx), y0: y + Math.min(ay, by), x1: x + Math.max(ax, bx), y1: y + Math.max(ay, by) };
  return { box, body: box, shape: shape.map((s) => schMove(s, x, y, turn)) };
}
/**
 * 부품을 (x, y) 에 turn 으로 놓은 기호. pins 는 핀 끝의 자리와 밖으로 향하는 방향(d), box 는 핀 끝까지 덮는 네모,
 * body 는 몸통의 네모, shape 는 그릴 조각, texts 는 기호 안의 글(핀 이름, 번호, 모르는 종류의 이름)이다.
 * side 는 쪽을 적지 않은 connector 의 핀을 모을 쪽이다.
 */
function schPlace(part, x, y, turn, side) {
  if (schIsBox(part.kind)) return schBoxPlace(part, x, y, turn, side);
  if (part.kind === 'opamp') return schOpampPlace(part, x, y, turn);
  const f = SCH_FIXED[part.kind];
  const pins = f.pins.map((p) => {
    const [px, py] = schTurn(p.x, p.y, turn);
    const [dx, dy] = schTurn(p.d[0], p.d[1], turn);
    return { n: p.n, name: p.name, x: x + px, y: y + py, d: [dx, dy] };
  });
  return { pins, ...schFrame(f.box, f.shape, x, y, turn), texts: [] };
}

// --- 전원 기호와 넷 이름표 ---

/** 전원 글("5V", "-12V", "3.3V", "0V")의 전압. 읽지 못하면 null. */
function schVolts(power) {
  if (typeof power !== 'string') return null;
  const m = /^([+-]?\d+(?:\.\d+)?)\s*(m|k)?V?$/i.exec(power.trim());
  if (!m) return null;
  const k = m[2] ? (m[2].toLowerCase() === 'm' ? 0.001 : 1000) : 1;
  return Number(m[1]) * k;
}
/** 접지처럼 아래로 그리는 넷인가(0V 와 음의 전원). */
const schDown = (power) => { const v = schVolts(power); return v !== null && v <= 0; };
const schPerp = (d) => [d[1] === 0 ? 0 : 1, d[0] === 0 ? 0 : 1];
/**
 * 핀 끝(x, y)에서 d 쪽으로 그리는 전원 기호. 접지(0V)는 세 줄, 다른 전원은 막대와 이름이다. stem 은 핀에서 기호까지의 줄 길이다.
 * 핀이 어느 쪽을 보든 기호는 핀에서 밖으로 뻗는다. text 가 빈 글이면 이름을 쓰지 않는다(옆 핀에 같은 이름이 이미 있을 때).
 */
function schPowerShape(x, y, d, text, ground, stem) {
  const t0 = stem ?? 1.2;
  const [px, py] = schPerp(d);
  const at = (a, b) => [x + d[0] * a + px * b, y + d[1] * a + py * b];
  const line = (a1, b1, a2, b2) => ['l', ...at(a1, b1), ...at(a2, b2)];
  const shape = [line(0, 0, t0, 0)];
  let box;
  const texts = [];
  if (ground) {
    shape.push(line(t0, -0.9, t0, 0.9), line(t0 + 0.45, -0.55, t0 + 0.45, 0.55), line(t0 + 0.9, -0.2, t0 + 0.9, 0.2));
    box = schBoxOf([at(0, -0.9), at(t0 + 0.9, 0.9)]);
    if (text && text !== 'GND') {
      const t = schLabelAt(at(t0 + 0.9, 0), d, text, 0.9, 0.5);
      texts.push(t);
      box = schUnion(box, t.box);
    }
  } else {
    shape.push(line(t0, -1, t0, 1));
    box = schBoxOf([at(0, -1), at(t0, 1)]);
    if (text) {
      const t = schLabelAt(at(t0, 0), d, text, 1, 0.5);
      texts.push(t);
      box = schUnion(box, t.box);
    }
  }
  return { shape, texts, box };
}
/** 점(x, y)에서 d 쪽으로 gap 만큼 떨어져 놓는 한 줄의 글과 그 상자. 글은 늘 가로로 쓴다. */
function schLabelAt(p, d, s, size, gap) {
  const w = schTextWidth(s, size);
  const h = size;
  let x = p[0];
  let y = p[1];
  let anchor = 'middle';
  let bx;
  let by;
  if (d[0] > 0) { x += gap; anchor = 'start'; bx = [x, x + w]; by = [y - h * 0.5, y + h * 0.5]; y += h * 0.35; }
  else if (d[0] < 0) { x -= gap; anchor = 'end'; bx = [x - w, x]; by = [y - h * 0.5, y + h * 0.5]; y += h * 0.35; }
  else if (d[1] < 0) { y -= gap; bx = [x - w / 2, x + w / 2]; by = [y - h, y]; y -= h * 0.15; }
  else { y += gap; bx = [x - w / 2, x + w / 2]; by = [y, y + h]; y += h * 0.85; }
  return { s, x, y, size, anchor, cls: 'pw', box: { x0: bx[0], y0: by[0], x1: bx[1], y1: by[1] } };
}
/**
 * 핀 끝에 붙이는 넷 이름표. 같은 이름표끼리 이어진 것으로 읽는다. 핀이 옆을 보면 그 쪽으로 깃발을 놓고, 위나 아래를 보면 한 칸 뻗은 뒤 가로로 놓는다.
 */
function schNetLabel(x, y, d, text) {
  const size = 1.1;
  const w = schTextWidth(text, size) + 1.2;
  const h = 0.8;
  if (d[0] !== 0) {
    const s = d[0];
    const a = x + s * 0.6;
    const b = a + s * w;
    const shape = [['l', x, y, a, y], ['p', a, y, a + s * 0.6, y - h, b, y - h, b, y + h, a + s * 0.6, y + h]];
    return { shape, texts: [{ s: text, x: a + s * 0.9, y: y + size * 0.35, size, anchor: s > 0 ? 'start' : 'end', cls: 'nl' }], box: schBoxOf([[x, y - h], [b, y + h]]) };
  }
  const s = d[1];
  const c = y + s * 1.2;
  const far = c + s * h * 2;
  const shape = [['l', x, y, x, c], ['p', x - w / 2, c, x + w / 2, c, x + w / 2, far, x - w / 2, far]];
  return { shape, texts: [{ s: text, x, y: (c + far) / 2 + size * 0.35, size, anchor: 'middle', cls: 'nl' }], box: schBoxOf([[x - w / 2, y], [x + w / 2, far]]) };
}
function schBoxOf(points) {
  return { x0: Math.min(...points.map((p) => p[0])), y0: Math.min(...points.map((p) => p[1])), x1: Math.max(...points.map((p) => p[0])), y1: Math.max(...points.map((p) => p[1])) };
}
function schUnion(a, b) {
  if (!a) return b;
  if (!b) return a;
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}
// symbols:end

export {
  SCH_ALIASES, SCH_FIXED, SCH_GRID, SCH_KINDS, SCH_OPAMP_ROLES,
  schBoxOf, schDown, schIsBox, schKindName, schLabelAt, schNetLabel, schOpampRole, schPinKey, schPinLabel, schPins, schPlace, schPowerShape, schTextWidth, schTurn, schUnion, schVolts,
};
