// 화면 주소의 QR 코드(install-and-cli.md 12절 8번, host-screen.md 2.1절). 휴대폰에서 접속하기 창이 쓴다. 주소에 사람의 접속 구분자가 들어
// 있으므로 바깥의 QR 서비스에 보내지 않고 이 브라우저 안에서만 만든다. 바이트 방식(UTF-8)만 쓰고, 버전(크기)은 1~40 가운데 글이 드는 가장
// 작은 것, 마스크는 벌점이 가장 낮은 것을 고른다. 글은 host.js 앞에 읽고 globalThis.AIC_QR 로만 내보낸다. 시험은 이 파일을 vm 에 넣어
// 만든 모양을 다시 읽어 본다(tests/e2e/host-qr.test.ts).
//
// 짜임(버전마다의 오류 정정 표, 모듈 수 식, 리드-솔로몬 계산, 모듈 놓는 차례)은 Project Nayuki 의 QR Code generator library 를 따라 이
// 파일에 맞게 줄여 다시 썼다. 그 사용권 글을 아래에 그대로 둔다.
//
// QR Code generator library
// Copyright (c) Project Nayuki. (MIT License)
// https://www.nayuki.io/page/qr-code-generator-library
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of
// this software and associated documentation files (the "Software"), to deal in
// the Software without restriction, including without limitation the rights to
// use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
// the Software, and to permit persons to whom the Software is furnished to do so,
// subject to the following conditions:
// - The above copyright notice and this permission notice shall be included in
//   all copies or substantial portions of the Software.
// - The Software is provided "as is", without warranty of any kind, express or
//   implied, including but not limited to the warranties of merchantability,
//   fitness for a particular purpose and noninfringement. In no event shall the
//   authors or copyright holders be liable for any claim, damages or other
//   liability, whether in an action of contract, tort or otherwise, arising from,
//   out of or in connection with the Software or the use or other dealings in the
//   Software.
(() => {
  'use strict';

  // 오류 정정 수준. 앞은 표의 줄, 뒤는 형식 정보에 넣는 두 비트다
  const LEVELS = { L: [0, 1], M: [1, 0], Q: [2, 3], H: [3, 2] };
  // 버전마다 블록 하나의 오류 정정 코드워드 수(줄은 L, M, Q, H). 0번 칸은 쓰지 않는다
  const ECC_PER_BLOCK = [
    [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
    [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  ];
  // 버전마다 오류 정정 블록 수(줄은 L, M, Q, H)
  const BLOCKS = [
    [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
    [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
    [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
  ];
  // 마스크 여덟 가지. x 는 열, y 는 줄이다
  const MASKS = [
    (x, y) => (x + y) % 2 === 0,
    (x, y) => y % 2 === 0,
    (x) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];

  const bit = (n, i) => ((n >>> i) & 1) !== 0;

  /** 그 버전에서 기능 무늬를 빼고 데이터와 오류 정정에 쓰는 모듈 수. */
  function rawModules(ver) {
    let n = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const align = Math.floor(ver / 7) + 2;
      n -= (25 * align - 10) * align - 55;
      if (ver >= 7) n -= 36;
    }
    return n;
  }

  /** 그 버전과 수준에서 데이터에 쓰는 코드워드(바이트) 수. */
  const dataCodewords = (ver, row) => Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK[row][ver] * BLOCKS[row][ver];

  /** GF(2^8)(다항식 0x11D)의 곱. */
  function gfMul(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }

  /** data 의 리드-솔로몬 오류 정정 코드워드 degree 개. */
  function reedSolomon(data, degree) {
    const divisor = new Array(degree).fill(0);
    divisor[degree - 1] = 1;
    let root = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < degree; j++) {
        divisor[j] = gfMul(divisor[j], root);
        if (j + 1 < degree) divisor[j] ^= divisor[j + 1];
      }
      root = gfMul(root, 0x02);
    }
    const out = new Array(degree).fill(0);
    for (const b of data) {
      const factor = b ^ out.shift();
      out.push(0);
      for (let i = 0; i < degree; i++) out[i] ^= gfMul(divisor[i], factor);
    }
    return out;
  }

  /** 정렬 무늬의 가운데 자리(줄과 열에 같이 쓴다). */
  function alignmentPositions(ver, size) {
    if (ver === 1) return [];
    const count = Math.floor(ver / 7) + 2;
    const step = Math.floor((ver * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
    const out = [6];
    for (let pos = size - 7; out.length < count; pos -= step) out.splice(1, 0, pos);
    return out;
  }

  /** 데이터 코드워드를 블록으로 나눠 오류 정정을 붙이고 번갈아 늘어놓는다. */
  function interleave(data, ver, row) {
    const blocks = BLOCKS[row][ver];
    const eccLen = ECC_PER_BLOCK[row][ver];
    const raw = Math.floor(rawModules(ver) / 8);
    const shortBlocks = blocks - (raw % blocks);
    const shortLen = Math.floor(raw / blocks);
    const all = [];
    for (let i = 0, k = 0; i < blocks; i++) {
      const dat = data.slice(k, k + shortLen - eccLen + (i < shortBlocks ? 0 : 1));
      k += dat.length;
      const ecc = reedSolomon(dat, eccLen);
      // 짧은 블록은 긴 블록과 길이를 맞추려 빈 칸 하나를 넣어 두고 늘어놓을 때 건너뛴다
      if (i < shortBlocks) dat.push(0);
      all.push(dat.concat(ecc));
    }
    const out = [];
    for (let i = 0; i < all[0].length; i++) {
      all.forEach((b, j) => {
        if (i !== shortLen - eccLen || j >= shortBlocks) out.push(b[i]);
      });
    }
    return out;
  }

  /** 벌점(마스크 고르기). 같은 색 다섯 이상의 줄, 같은 색 2x2, 찾기 무늬를 닮은 모양, 어두운 모듈의 비율이다. */
  function penalty(m) {
    const size = m.length;
    let score = 0;
    const line = (get) => {
      let run = 1;
      for (let i = 1; i <= size; i++) {
        if (i < size && get(i) === get(i - 1)) run += 1;
        else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      // 앞뒤로 밝은 모듈 넷이 붙은 1:1:3:1:1. 바깥은 밝은 것으로 본다
      const at = (i) => (i >= 0 && i < size ? get(i) : false);
      for (let i = -4; i < size; i++) {
        const core = at(i) && !at(i + 1) && at(i + 2) && at(i + 3) && at(i + 4) && !at(i + 5) && at(i + 6);
        if (!core) continue;
        if (!at(i - 1) && !at(i - 2) && !at(i - 3) && !at(i - 4)) score += 40;
        if (!at(i + 7) && !at(i + 8) && !at(i + 9) && !at(i + 10)) score += 40;
      }
    };
    for (let y = 0; y < size; y++) line((x) => m[y][x]);
    for (let x = 0; x < size; x++) line((y) => m[y][x]);
    let dark = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (m[y][x]) dark += 1;
        if (x + 1 < size && y + 1 < size && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) score += 3;
      }
    }
    const total = size * size;
    score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
    return score;
  }

  /**
   * text 의 QR 코드. 돌려주는 modules[y][x] 가 true 면 어두운 모듈이다. 바깥의 밝은 테두리(4모듈)는 넣지 않는다. 버전 40 에도 들지 않는 긴
   * 글은 RangeError 다.
   */
  function encode(text, level = 'M') {
    const row = LEVELS[level]?.[0];
    if (row === undefined) throw new RangeError(`Unknown error correction level: ${level}`);
    const bytes = Array.from(new TextEncoder().encode(String(text)));
    let ver = 1;
    for (; ver <= 40; ver++) if (4 + (ver < 10 ? 8 : 16) + bytes.length * 8 <= dataCodewords(ver, row) * 8) break;
    if (ver > 40) throw new RangeError('The text is too long for a QR code');
    const capacity = dataCodewords(ver, row) * 8;
    // 바이트 방식(0100), 글자 수, 글, 끝 표시(0 을 넷까지), 바이트 맞춤, 채움 바이트(0xEC, 0x11)
    const bits = [];
    const put = (value, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
    };
    put(4, 4);
    put(bytes.length, ver < 10 ? 8 : 16);
    for (const b of bytes) put(b, 8);
    put(0, Math.min(4, capacity - bits.length));
    put(0, (8 - (bits.length % 8)) % 8);
    for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) put(pad, 8);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
    const codewords = interleave(data, ver, row);

    const size = ver * 4 + 17;
    const modules = Array.from({ length: size }, () => new Array(size).fill(false));
    const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
    const set = (x, y, dark) => {
      modules[y][x] = dark;
      fixed[y][x] = true;
    };
    // 기능 무늬: 시간 무늬, 찾기 무늬(구분선 포함), 정렬 무늬, 형식 정보와 버전 정보의 자리
    for (let i = 0; i < size; i++) {
      set(6, i, i % 2 === 0);
      set(i, 6, i % 2 === 0);
    }
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          const x = cx + dx;
          const y = cy + dy;
          if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
        }
      }
    }
    const align = alignmentPositions(ver, size);
    const last = align.length - 1;
    align.forEach((cx, i) => {
      align.forEach((cy, j) => {
        if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      });
    });
    const drawFormat = (mask) => {
      const value = (LEVELS[level][1] << 3) | mask;
      let rem = value;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const f = ((value << 10) | rem) ^ 0x5412;
      for (let i = 0; i <= 5; i++) set(8, i, bit(f, i));
      set(8, 7, bit(f, 6));
      set(8, 8, bit(f, 7));
      set(7, 8, bit(f, 8));
      for (let i = 9; i < 15; i++) set(14 - i, 8, bit(f, i));
      for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(f, i));
      for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(f, i));
      // 늘 어두운 모듈
      set(8, size - 8, true);
    };
    drawFormat(0);
    if (ver >= 7) {
      let rem = ver;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const v = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        set(a, b, bit(v, i));
        set(b, a, bit(v, i));
      }
    }
    // 데이터: 오른쪽 아래에서 두 열씩 위아래로 번갈아 오르내린다. 세로 시간 무늬(6열)는 건너뛴다
    let n = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
          if (fixed[y][x] || n >= codewords.length * 8) continue;
          modules[y][x] = bit(codewords[n >>> 3], 7 - (n & 7));
          n += 1;
        }
      }
    }
    const apply = (mask) => {
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && MASKS[mask](x, y)) modules[y][x] = !modules[y][x];
    };
    let best = 0;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      apply(mask);
      drawFormat(mask);
      const score = penalty(modules);
      if (score < bestScore) {
        best = mask;
        bestScore = score;
      }
      // 마스크는 두 번 적용하면 원래대로 돌아온다
      apply(mask);
    }
    apply(best);
    drawFormat(best);
    return { version: ver, level, mask: best, size, modules };
  }

  /** 어두운 모듈을 그리는 SVG path 의 d. border 는 바깥의 밝은 테두리(모듈 수)이고 viewBox 는 0 0 (size + border*2) 이다. */
  function svgPath(qr, border = 4) {
    const parts = [];
    qr.modules.forEach((line, y) => {
      line.forEach((dark, x) => {
        if (dark) parts.push(`M${x + border} ${y + border}h1v1h-1z`);
      });
    });
    return parts.join('');
  }

  globalThis.AIC_QR = Object.freeze({ encode, svgPath, reedSolomon });
})();
