// 휴대폰에서 접속하기의 QR 코드(install-and-cli.md 12절 8번, packages/host-ui/src/qr.js). 브라우저 안에서 만드는 인코더를 vm 에 넣어, 만든
// 모듈을 이 시험의 읽기 코드로 다시 읽는다. 읽기 코드는 인코더의 함수를 쓰지 않고 표준(ISO/IEC 18004)의 표와 식으로 따로 썼다. 형식 정보와 버전
// 정보의 BCH 검사, 정렬 무늬의 자리, 블록마다의 리드-솔로몬 신드롬(0 이어야 한다), 바이트 방식의 글을 본다. 리드-솔로몬은 널리 쓰이는 예
// ("HELLO WORLD" 1-M 의 코드워드)와도 견준다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const QR_JS = fs.readFileSync(new URL('../../packages/host-ui/src/qr.js', import.meta.url), 'utf8');

type Qr = { version: number; level: string; mask: number; size: number; modules: boolean[][] };
type AicQr = { encode: (text: string, level?: string) => Qr; svgPath: (qr: Qr, border?: number) => string; reedSolomon: (data: number[], degree: number) => number[] };

function load(): AicQr {
  const env = vm.createContext({ TextEncoder });
  vm.runInContext(QR_JS, env);
  return (env as unknown as { AIC_QR: AicQr }).AIC_QR;
}
const QR = load();

// ---- 표준의 표(시험에 쓰는 버전만) ----
/** 정렬 무늬의 가운데 자리(ISO/IEC 18004 부록 E). */
const ALIGN: Record<number, number[]> = { 1: [], 2: [6, 18], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 10: [6, 28, 50], 14: [6, 26, 46, 66], 25: [6, 32, 58, 84, 110], 40: [6, 30, 58, 86, 114, 142, 170] };
/** 버전의 모든 코드워드 수와 나머지 비트 수. */
const TOTAL: Record<number, [number, number]> = { 1: [26, 0], 2: [44, 7], 5: [134, 7], 6: [172, 7], 7: [196, 0], 10: [346, 0], 14: [581, 3], 25: [1588, 4], 40: [3706, 0] };
/** 수준마다 [블록 수, 블록 하나의 오류 정정 코드워드 수]. */
const ECC: Record<string, Record<number, [number, number]>> = {
  L: { 1: [1, 7], 40: [25, 30] },
  M: { 1: [1, 10], 2: [1, 16], 5: [2, 24], 6: [4, 16], 7: [4, 18], 10: [5, 26], 14: [9, 24], 25: [21, 28], 40: [49, 28] },
  Q: { 1: [1, 13], 40: [68, 30] },
  H: { 1: [1, 17], 40: [81, 30] },
};
/** 형식 정보의 수준 비트. */
const LEVEL_BITS: Record<number, string> = { 0b01: 'L', 0b00: 'M', 0b11: 'Q', 0b10: 'H' };
/** M 수준의 형식 정보 15비트(마스크 0~7, 표준의 표). */
const FORMAT_M = ['101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000'];

// ---- GF(2^8) ----
const EXP: number[] = [];
const LOG: number[] = new Array(256).fill(0);
for (let i = 0, v = 1; i < 255; i++) {
  EXP[i] = v;
  LOG[v] = i;
  v <<= 1;
  if (v & 0x100) v ^= 0x11d;
}
const mul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[(LOG[a] + LOG[b]) % 255]);

/** 다항식 나머지가 0 인가(BCH 검사). value 는 bits 비트이고 gen 은 생성 다항식이다. */
function bchOk(value: number, bits: number, gen: number, genBits: number) {
  let v = value;
  for (let i = bits - 1; i >= genBits - 1; i--) if ((v >>> i) & 1) v ^= gen << (i - (genBits - 1));
  return v === 0;
}

/** 표준의 마스크 식. i 는 줄, j 는 열이다. */
function maskAt(mask: number, i: number, j: number) {
  switch (mask) {
    case 0: return (i + j) % 2 === 0;
    case 1: return i % 2 === 0;
    case 2: return j % 3 === 0;
    case 3: return (i + j) % 3 === 0;
    case 4: return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0;
    case 5: return ((i * j) % 2) + ((i * j) % 3) === 0;
    case 6: return (((i * j) % 2) + ((i * j) % 3)) % 2 === 0;
    default: return (((i + j) % 2) + ((i * j) % 3)) % 2 === 0;
  }
}

/** 이 시험의 읽기 코드. QR 모듈에서 글을 꺼내고, 가는 길에 본 것을 함께 돌려준다. */
function decode(m: boolean[][]) {
  const size = m.length;
  const ver = (size - 17) / 4;
  assert.ok(Number.isInteger(ver) && ver >= 1 && ver <= 40, `size ${size}`);
  const at = (row: number, col: number) => (m[row][col] ? 1 : 0);

  // 찾기 무늬 셋: 7x7 의 바깥 어둡고, 다음 밝고, 가운데 3x3 어둡다. 구분선은 밝다
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const row = r0 + r;
        const col = c0 + c;
        if (row < 0 || col < 0 || row >= size || col >= size) continue;
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        assert.equal(at(row, col), ring === 2 || ring === 4 ? 0 : 1, `finder (${row}, ${col})`);
      }
    }
  }
  // 시간 무늬
  for (let i = 8; i < size - 8; i++) {
    assert.equal(at(6, i), i % 2 === 0 ? 1 : 0, `timing row ${i}`);
    assert.equal(at(i, 6), i % 2 === 0 ? 1 : 0, `timing col ${i}`);
  }
  // 늘 어두운 모듈
  assert.equal(at(size - 8, 8), 1, 'dark module');

  // 형식 정보: 왼쪽 위(8번 줄의 0~5, 7, 8 열과 8번 열의 7, 5~0 줄, 앞이 가장 높은 비트)와 다른 한 벌(8번 열의 아래 일곱, 8번 줄의 오른쪽 여덟)
  const firstPos: Array<[number, number]> = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  const secondPos: Array<[number, number]> = [];
  for (let i = 0; i < 7; i++) secondPos.push([size - 1 - i, 8]);
  for (let i = 0; i < 8; i++) secondPos.push([8, size - 8 + i]);
  const read = (pos: Array<[number, number]>) => pos.map(([r, c]) => at(r, c)).join('');
  const format = read(firstPos);
  assert.equal(read(secondPos), format, '형식 정보 두 벌이 같다');
  const unmasked = parseInt(format, 2) ^ 0x5412;
  assert.ok(bchOk(unmasked, 15, 0x537, 11), `형식 정보 BCH ${format}`);
  const level = LEVEL_BITS[unmasked >>> 13];
  const mask = (unmasked >>> 10) & 7;

  // 버전 정보(7 이상): 오른쪽 위 6x3 과 왼쪽 아래 3x6. i 번 비트는 (i/3 줄, size-11+i%3 열)이다
  let versionBits: number | null = null;
  if (ver >= 7) {
    let a = 0;
    let b = 0;
    for (let i = 17; i >= 0; i--) {
      a = (a << 1) | at(Math.floor(i / 3), size - 11 + (i % 3));
      b = (b << 1) | at(size - 11 + (i % 3), Math.floor(i / 3));
    }
    assert.equal(a, b, '버전 정보 두 벌이 같다');
    assert.equal(a >>> 12, ver, '버전 정보의 버전');
    assert.ok(bchOk(a, 18, 0x1f25, 13), `버전 정보 BCH ${a.toString(2)}`);
    versionBits = a;
  }

  // 기능 무늬 자리
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const mark = (r0: number, c0: number, h: number, w: number) => {
    for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) if (r >= 0 && c >= 0 && r < size && c < size) fixed[r][c] = true;
  };
  mark(0, 0, 9, 9);
  mark(0, size - 8, 9, 8);
  mark(size - 8, 0, 8, 9);
  mark(6, 0, 1, size);
  mark(0, 6, size, 1);
  const align = ALIGN[ver];
  assert.ok(align, `시험의 표에 버전 ${ver} 의 정렬 무늬가 있다`);
  for (const r of align) {
    for (const c of align) {
      if ((r === 6 && c === 6) || (r === 6 && c === align[align.length - 1]) || (r === align[align.length - 1] && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) assert.equal(at(r + dr, c + dc), Math.max(Math.abs(dr), Math.abs(dc)) === 1 ? 0 : 1, `alignment (${r + dr}, ${c + dc})`);
      mark(r - 2, c - 2, 5, 5);
    }
  }
  if (ver >= 7) {
    mark(0, size - 11, 6, 3);
    mark(size - 11, 0, 3, 6);
  }
  const [total, remainder] = TOTAL[ver];
  let free = 0;
  for (const line of fixed) for (const f of line) if (!f) free += 1;
  assert.equal(free, total * 8 + remainder, '데이터 자리의 수가 표준의 코드워드 수와 맞는다');

  // 데이터 비트: 오른쪽 아래에서 두 열씩, 위로 아래로 번갈아. 6번 열은 건너뛴다
  const bits: number[] = [];
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let k = 0; k < size; k++) {
      const row = upward ? size - 1 - k : k;
      for (const c of [col, col - 1]) if (!fixed[row][c]) bits.push(at(row, c) ^ (maskAt(mask, row, c) ? 1 : 0));
    }
    upward = !upward;
  }
  const codewords: number[] = [];
  for (let i = 0; i + 8 <= total * 8; i += 8) codewords.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));

  // 블록 나누기와 리드-솔로몬 신드롬
  const [blocks, eccLen] = ECC[level][ver];
  const shortBlocks = blocks - (total % blocks);
  const shortLen = Math.floor(total / blocks);
  const dataLen = (i: number) => shortLen - eccLen + (i < shortBlocks ? 0 : 1);
  const parts: number[][] = Array.from({ length: blocks }, () => []);
  let k = 0;
  for (let i = 0; i < shortLen - eccLen + 1; i++) for (let j = 0; j < blocks; j++) if (i < dataLen(j)) parts[j].push(codewords[k++]);
  for (let i = 0; i < eccLen; i++) for (let j = 0; j < blocks; j++) parts[j].push(codewords[k++]);
  assert.equal(k, total);
  for (const [j, block] of parts.entries()) {
    for (let s = 0; s < eccLen; s++) {
      let v = 0;
      for (const c of block) v = mul(v, EXP[s]) ^ c;
      assert.equal(v, 0, `block ${j} syndrome ${s}`);
    }
  }
  const data = parts.flatMap((b, j) => b.slice(0, dataLen(j)));

  // 바이트 방식의 글
  const dataBits = data.flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (b >>> i) & 1));
  let p = 0;
  const take = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | dataBits[p++];
    return v;
  };
  assert.equal(take(4), 0b0100, '바이트 방식');
  const count = take(ver < 10 ? 8 : 16);
  const bytes = Array.from({ length: count }, () => take(8));
  // 끝 표시 뒤의 채움 바이트는 0xEC, 0x11 의 되풀이다
  const end = Math.ceil((p + Math.min(4, dataBits.length - p)) / 8);
  data.slice(end).forEach((b, i) => assert.equal(b, i % 2 === 0 ? 0xec : 0x11, `pad ${i}`));
  return { text: new TextDecoder().decode(new Uint8Array(bytes)), version: ver, level, mask, format, versionBits };
}

test('리드-솔로몬: 널리 쓰이는 "HELLO WORLD" 1-M 의 데이터 코드워드에서 같은 오류 정정 코드워드가 나온다', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(Array.from(QR.reedSolomon(data, 10)), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test('휴대폰 화면 주소(사람의 접속 구분자 64자)를 만든 QR 코드를 다시 읽으면 같은 주소다', () => {
  for (const url of [`http://192.168.0.39:4320/#key=${'0123456789abcdef'.repeat(4)}`, `http://192.168.100.200:65535/#key=${'f'.repeat(64)}`]) {
    const qr = QR.encode(url, 'M');
    const got = decode(qr.modules);
    assert.equal(got.text, url);
    assert.equal(got.level, 'M');
    assert.equal(got.mask, qr.mask, '형식 정보의 마스크가 고른 마스크다');
    assert.equal(got.format, FORMAT_M[qr.mask], '형식 정보가 표준의 표와 같다');
    assert.equal(got.version, qr.version);
  }
  // 64자 키의 주소는 버전 5~7(37~45 모듈)이라 휴대폰 카메라가 쉽게 읽는다
  const v = QR.encode(`http://192.168.0.39:4320/#key=${'a'.repeat(64)}`).version;
  assert.ok(v >= 5 && v <= 7, `version ${v}`);
});

test('여러 버전과 수준, 버전 정보, 짧은 블록과 긴 블록이 섞인 경우도 다시 읽힌다', () => {
  const cases: Array<[string, string, number]> = [
    ['a'.repeat(14), 'M', 1],
    ['a'.repeat(15), 'M', 2],
    ['b'.repeat(84), 'M', 5],
    ['c'.repeat(122), 'M', 7],
    ['d'.repeat(213), 'M', 10],
    ['e'.repeat(362), 'M', 14],
    ['한글 주소도 UTF-8 로 담는다 '.repeat(26), 'M', 25],
    ['x'.repeat(17), 'L', 1],
    ['x'.repeat(11), 'Q', 1],
    ['x'.repeat(7), 'H', 1],
  ];
  for (const [text, level, version] of cases) {
    const qr = QR.encode(text, level);
    assert.equal(qr.version, version, `${level} ${text.length}`);
    const got = decode(qr.modules);
    assert.equal(got.text, text);
    assert.equal(got.level, level);
  }
  // 버전 7 의 버전 정보는 표준의 값 000111110010010100 이다
  assert.equal(decode(QR.encode('c'.repeat(122), 'M').modules).versionBits, 0x07c94);
});

test('바이트 방식의 담을 수 있는 글자 수가 표준의 표와 같다. 넘치면 다음 버전이고, 버전 40 도 넘치면 RangeError 다', () => {
  const capacity: Array<[string, number, number]> = [
    ['M', 1, 14], ['M', 2, 26], ['M', 3, 42], ['M', 4, 62], ['M', 5, 84], ['M', 6, 106], ['M', 7, 122], ['M', 8, 152], ['M', 9, 180], ['M', 10, 213],
    ['L', 1, 17], ['Q', 1, 11], ['H', 1, 7],
    ['L', 40, 2953], ['M', 40, 2331], ['Q', 40, 1663], ['H', 40, 1273],
  ];
  for (const [level, version, chars] of capacity) {
    assert.equal(QR.encode('z'.repeat(chars), level).version, version, `${level} ${chars}`);
    if (version < 40) assert.equal(QR.encode('z'.repeat(chars + 1), level).version, version + 1, `${level} ${chars + 1}`);
    else assert.throws(() => QR.encode('z'.repeat(chars + 1), level), { name: 'RangeError' });
  }
  // 버전 40 의 끝까지 찬 코드도 다시 읽힌다(블록 25~81 개)
  for (const level of ['L', 'M', 'Q', 'H']) {
    const text = 'y'.repeat({ L: 2953, M: 2331, Q: 1663, H: 1273 }[level]!);
    assert.equal(decode(QR.encode(text, level).modules).text, text, level);
  }
  assert.throws(() => QR.encode('a', 'X'), { name: 'RangeError' });
});

test('SVG path 는 어두운 모듈마다 한 칸이고 테두리만큼 옮겨 그린다', () => {
  const qr = QR.encode('http://192.168.0.39:4320/#key=00');
  const d = QR.svgPath(qr, 4);
  let dark = 0;
  for (const line of qr.modules) for (const v of line) if (v) dark += 1;
  assert.equal((d.match(/M/g) ?? []).length, dark);
  assert.ok(d.startsWith('M4 4h1v1h-1z'), '왼쪽 위 찾기 무늬의 첫 모듈이 테두리 4 안쪽에 있다');
  assert.match(d, /^(M\d+ \d+h1v1h-1z)+$/);
});
