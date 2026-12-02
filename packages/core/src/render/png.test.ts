// SVG 를 PNG 로 바꾸는 함수(032 30절 10번). PNG 머리, 정한 크기, 투명한 배경, 크기 검사, 바깥 파일을 가리키는 SVG 의 거절을 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AicError } from '../engine/engine.ts';
import { checkSvgReferences, MAX_PNG_BYTES, MAX_SAVED_PNG_BYTES, PNG_SIDE_MAX, pngSize, svgFileToken, svgToPng } from './png.ts';
import { encodePng } from '../../../../tests/fixtures/image-encode.ts';
import { decodePng, PNG_SIGNATURE } from '../../../../tests/fixtures/png-decode.ts';

// 40×20 그림의 가운데에 빨간 네모(20×10)가 있다. 네모 밖은 칠하지 않았다.
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" viewBox="0 0 40 20"><rect x="10" y="5" width="20" height="10" fill="#f00"/></svg>';

const code = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    if (typeof p === 'function') p();
    else await p;
  } catch (e) {
    assert.ok(e instanceof AicError, String(e));
    return e.code;
  }
  return 'ok';
};

test('svgToPng: PNG 머리이고, 배율이면 원래 크기의 배수, size 면 가장 긴 변이 그 값이며 비례를 지킨다', async () => {
  const one = await svgToPng(SVG, { scale: 1 });
  assert.ok(one.bytes.subarray(0, 8).equals(PNG_SIGNATURE));
  assert.deepEqual([one.width, one.height, one.svgWidth, one.svgHeight], [40, 20, 40, 20]);
  const two = decodePng((await svgToPng(SVG, { scale: 2 })).bytes);
  assert.deepEqual([two.width, two.height], [80, 40]);
  const side = await svgToPng(SVG, { side: 100 });
  assert.deepEqual([side.width, side.height], [100, 50]);
  assert.deepEqual([decodePng(side.bytes).width, decodePng(side.bytes).height], [100, 50], '머리에 적은 크기와 그린 크기가 같다');
  // 세로가 길면 세로가 그 값이다
  const tall = await svgToPng('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="40"/>', { side: 16 });
  assert.deepEqual([tall.width, tall.height], [4, 16]);
});

test('svgToPng: 배경을 칠하지 않아 그리지 않은 곳은 투명하고, 그린 곳은 그 색이다', async () => {
  const png = decodePng((await svgToPng(SVG, { scale: 2 })).bytes);
  assert.equal(png.alpha(0, 0), 0, '왼쪽 위 모서리');
  assert.equal(png.alpha(79, 39), 0, '오른쪽 아래 모서리');
  assert.deepEqual(png.rgba(40, 20), [255, 0, 0, 255], '가운데는 빨간 네모');
});

test('pngSize: scale 은 1, 2, 4, 8, size 는 범위 안의 정수, 둘을 함께 주면 거절하고 둘 다 없으면 기본값이다', async () => {
  assert.deepEqual(pngSize({}), { scale: 1 });
  assert.deepEqual(pngSize({}, { side: 512 }), { side: 512 });
  assert.deepEqual(pngSize({ scale: 4 }), { scale: 4 });
  assert.deepEqual(pngSize({ size: 16 }), { side: 16 });
  assert.deepEqual(pngSize({ size: PNG_SIDE_MAX }), { side: PNG_SIDE_MAX });
  for (const bad of [{ scale: 3 }, { scale: '2' }, { size: 15 }, { size: PNG_SIDE_MAX + 1 }, { size: 32.5 }, { scale: 2, size: 64 }]) {
    assert.equal(await code(() => pngSize(bad)), 'INVALID_INPUT', JSON.stringify(bad));
  }
  // AI 의 그림 읽기는 한도를 따로 준다
  assert.equal(await code(() => pngSize({ size: 2048 }, { side: 512 }, { min: 16, max: 1024 })), 'INVALID_INPUT');
});

test('svgToPng: 가장 긴 변이 4096px 을 넘는 그림, 크기가 없는 그림, SVG 가 아닌 글은 거절한다', async () => {
  const big = '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="10"/>';
  assert.equal(await code(svgToPng(big, { scale: 8 })), 'RESOURCE_LIMIT');
  assert.equal((await svgToPng(big, { scale: 4 })).width, 4000);
  assert.equal(await code(svgToPng('<svg xmlns="http://www.w3.org/2000/svg" width="0" height="10"/>', { scale: 1 })), 'INVALID_INPUT');
  assert.equal(await code(svgToPng('그림이 아니다', { scale: 1 })), 'INVALID_INPUT');
});

test('svgToPng: 이 컴퓨터의 파일을 가리키는 image 는 그리지 않고 거절한다. data: 그림과 #id, 링크(a)의 주소는 된다', async () => {
  // resvg 는 경로를 주면 파일을 읽는다. 거절하지 않으면 이 그림이 PNG 에 담긴다
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-png-'));
  const file = path.join(dir, 'secret.png');
  fs.writeFileSync(file, (await svgToPng('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#0f0"/></svg>', { scale: 1 })).bytes);
  const at = (href: string, attr = 'href') => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="8" height="8"><image ${attr}="${href}" width="8" height="8"/></svg>`;
  for (const svg of [
    at(file),
    at(file.replace(/\\/g, '/')),
    at(file, 'xlink:href'),
    at('secret.png'),
    at('https://example.com/a.png'),
    `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><filter id="f"><feImage href="${file}"/></filter><rect width="8" height="8" filter="url(#f)"/></svg>`,
    // 따옴표 안의 > 로 태그가 끝난 것처럼 보이게 해도 찾는다
    `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><image title="a>b" href="${file}" width="8" height="8"/></svg>`,
    // 엔티티로 주소를 감춘 것
    `<!DOCTYPE svg [<!ENTITY p "${file}">]><svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><image href="&p;" width="8" height="8"/></svg>`,
  ]) {
    assert.equal(await code(svgToPng(svg, { scale: 1 })), 'INVALID_INPUT', svg);
  }
  const dot = (await svgToPng('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#00f"/></svg>', { scale: 1 })).bytes.toString('base64');
  const ok = decodePng((await svgToPng(at(`data:image/png;base64,${dot}`), { scale: 1 })).bytes);
  assert.deepEqual(ok.rgba(4, 4), [0, 0, 255, 255], 'data: 그림은 그린다');
  checkSvgReferences('<svg xmlns="http://www.w3.org/2000/svg"><defs><rect id="r" width="2" height="2"/></defs><use href="#r"/><a href="https://example.com"><rect width="1" height="1"/></a></svg>');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('svgToPng: 글자가 든 그림도 만든다(이 컴퓨터의 글꼴을 읽는다)', async () => {
  const png = await svgToPng('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="20"><text x="2" y="16" font-size="14">가A</text></svg>', { scale: 1 });
  assert.deepEqual([png.width, png.height], [60, 20]);
});

// resvg 가 오류를 돌려주지 않고 멈추는 그림(032 30절 14번, PNG 그림 세션이 찾음, 2026-11-25). 같은 프로세스에서 그리던 때에는
// 이 시험 파일의 프로세스가 통째로 꺼졌다. 그림 밖으로 통째로 나간 묶음에 opacity 나 mask 가 있는 것이다.
const OUTSIDE = (attr: string, defs = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="313" height="251" viewBox="0 0 313 251">${defs}<g transform="translate(2000 2000)" ${attr}><rect width="313" height="251" fill="#48c"/></g></svg>`;

test('svgToPng: resvg 가 멈추는 그림은 그 요청만 renderer_crashed 로 거절하고, 이 프로세스는 살아서 다음 그림을 만든다', async () => {
  for (const svg of [OUTSIDE('opacity="0.9"'), OUTSIDE('mask="url(#m)"', '<defs><mask id="m"><rect width="313" height="251" fill="#fff"/></mask></defs>')]) {
    for (const size of [{ side: 16 }, { side: 313 }, { scale: 1 }]) {
      let caught: unknown;
      try {
        await svgToPng(svg, size);
      } catch (e) {
        caught = e;
      }
      assert.ok(caught instanceof AicError, `멈추는 그림이 거절되지 않았다: ${JSON.stringify(size)}`);
      assert.deepEqual([caught.code, caught.reason], ['INVALID_INPUT', 'renderer_crashed']);
      assert.ok(caught.message.includes('The drawing program (resvg) stopped'), caught.message);
      assert.ok(caught.message.includes('the core keeps running'), caught.message);
    }
    // 바로 뒤의 보통 그림은 지금까지처럼 만든다
    const after = await svgToPng(SVG, { side: 80 });
    assert.deepEqual([after.width, after.height, after.svgWidth, after.svgHeight], [80, 40, 40, 20]);
    assert.ok(after.bytes.subarray(0, 8).equals(PNG_SIGNATURE));
  }
  // 같은 묶음이라도 opacity 가 없으면 멈추지 않는다. 그림 밖이라 빈 그림이다
  const empty = decodePng((await svgToPng(OUTSIDE(''), { side: 16 })).bytes);
  assert.equal(empty.alpha(8, 6), 0);
});

test('svgToPng: 여러 그림을 한꺼번에 청해도 그림마다 따로 그려 서로 섞이지 않는다', async () => {
  const sides = [16, 24, 32, 48, 64, 96];
  const made = await Promise.all(sides.map((side) => svgToPng(SVG, { side })));
  assert.deepEqual(made.map((m) => [m.width, m.height]), sides.map((s) => [s, s / 2]));
  for (const m of made) assert.deepEqual(decodePng(m.bytes).rgba(m.width / 2, m.height / 2).slice(0, 3), [255, 0, 0]);
});

// 코어가 그릴 SVG 의 작업 파일(032 37절 9번, rawdev 2026-11-29). 코어는 그림을 임시 파일로 쓰고 SVG 에는 자리 글만 두며, 그리는 프로세스가
// 그 목록의 파일만 읽어 data: 주소로 넣는다.
const NONCE = 'ab'.repeat(16);
const ONE = (href: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><image href="${href}" width="8" height="8" preserveAspectRatio="none"/></svg>`;

test('svgToPng 의 files: 그리는 프로세스가 목록의 파일을 읽어 자리 글을 data: 주소로 바꿔 그린다. 같은 자리가 여러 번 나와도 된다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-png-files-'));
  try {
    const green = path.join(dir, '1');
    fs.writeFileSync(green, (await svgToPng('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#0f0"/></svg>', { scale: 1 })).bytes);
    const token = svgFileToken(NONCE, 0);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"><image href="${token}" width="8" height="8"/><image href="${token}" x="8" width="8" height="8"/></svg>`;
    const png = decodePng((await svgToPng(svg, { scale: 1 }, { files: [{ token, path: green, mediaType: 'image/png' }] })).bytes);
    assert.deepEqual([png.rgba(4, 4), png.rgba(12, 4)], [[0, 255, 0, 255], [0, 255, 0, 255]]);
    // 목록이 없으면 자리 글은 그냥 읽지 못하는 data: 주소라 빈 그림이다
    assert.equal(decodePng((await svgToPng(ONE(token), { scale: 1 })).bytes).alpha(4, 4), 0);
    // 목록의 파일이 없으면 그리지 않고 거절한다. 거절의 글에 경로를 적지 않는다
    let caught: unknown;
    try {
      await svgToPng(ONE(token), { scale: 1 }, { files: [{ token, path: path.join(dir, 'gone'), mediaType: 'image/png' }] });
    } catch (e) {
      caught = e;
    }
    assert.ok(caught instanceof AicError && caught.code === 'INVALID_STATE', String(caught));
    assert.ok(!caught.message.includes(dir), caught.message);
    // 자리 글과 경로는 코어가 정한 모양이어야 한다
    assert.equal(await code(svgToPng(ONE(token), { scale: 1 }, { files: [{ token: 'data:image/png;base64,', path: green, mediaType: 'image/png' }] })), 'PLUGIN_FAILURE');
    assert.equal(await code(svgToPng(ONE(token), { scale: 1 }, { files: [{ token, path: '1', mediaType: 'image/png' }] })), 'PLUGIN_FAILURE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('svgToPng 의 files: SVG 글에 임시 파일의 경로나 자리 글처럼 생긴 것을 적어도 그리는 프로세스는 그것을 읽지 않는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-draw-'));
  try {
    const secret = path.join(dir, '2');
    fs.writeFileSync(secret, (await svgToPng('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#f0f"/></svg>', { scale: 1 })).bytes);
    const blue = path.join(dir, '1');
    fs.writeFileSync(blue, (await svgToPng('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#00f"/></svg>', { scale: 1 })).bytes);
    const token = svgFileToken(NONCE, 0);
    const files = [{ token, path: blue, mediaType: 'image/png' }];
    const slash = secret.replace(/\\/g, '/');
    // 경로를 그대로 쓴 href 는 바깥 파일이라 거절한다(30절 10번)
    assert.equal(await code(svgToPng(ONE(secret), { scale: 1 }, { files })), 'INVALID_INPUT');
    // data: 로 시작해 검사를 지나는 모양들. 그리는 프로세스가 이것들로 secret 을 읽으면 분홍이 그려진다
    for (const href of [
      `data:aic-file;${secret}`,
      `data:aic-file;${slash}`,
      `data:image/png;base64,${secret}`,
      `data:,${slash}`,
      // 다른 요청의 nonce, 목록에 없는 차례, 자리 글 뒤에 경로를 붙인 것
      svgFileToken('cd'.repeat(16), 0),
      svgFileToken(NONCE, 1),
      `${token};${secret}`,
    ]) {
      const png = decodePng((await svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"><desc>${secret}</desc><text x="0" y="0" font-size="1">${slash}</text><image href="${href}" width="8" height="8"/><image href="${token}" x="8" width="8" height="8"/></svg>`, { scale: 1 }, { files })).bytes);
      assert.notDeepEqual(png.rgba(4, 4), [255, 0, 255, 255], `${href} 로 목록 밖의 파일을 읽었다`);
      assert.deepEqual(png.rgba(12, 4), [0, 0, 255, 255], '목록의 파일은 그린다');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PNG 의 바이트 한도: 따로 정하지 않으면 AI 가 읽는 그림의 한도(8MB)이고, 파일로 저장하는 PNG 는 MAX_SAVED_PNG_BYTES 다', { timeout: 120_000 }, async () => {
  // 4096×4096 RGBA 를 압축 없이 담아도(줄마다 1바이트, zlib 의 저장 구획 머리 5바이트가 64KB 마다) 저장 한도 안에 든다
  const raw = (4096 * 4 + 1) * 4096;
  assert.ok(MAX_SAVED_PNG_BYTES > raw + Math.ceil(raw / 65535) * 5 + 64 * 1024, String(MAX_SAVED_PNG_BYTES));
  assert.equal(MAX_PNG_BYTES, 8 * 1024 * 1024);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-png-limit-'));
  try {
    // 무작위 픽셀 2048×2048 은 PNG 로 8MB 를 넘는다
    const noise = path.join(dir, '1');
    fs.writeFileSync(noise, encodePng(2048, 2048, { random: true, level: 1 }));
    const token = svgFileToken(NONCE, 0);
    const files = [{ token, path: noise, mediaType: 'image/png' }];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048"><image href="${token}" width="2048" height="2048"/></svg>`;
    let caught: unknown;
    try {
      await svgToPng(svg, { scale: 1 }, { files });
    } catch (e) {
      caught = e;
    }
    assert.ok(caught instanceof AicError && caught.code === 'RESOURCE_LIMIT', String(caught));
    assert.match(caught.message, new RegExp(`limit ${MAX_PNG_BYTES} bytes`));
    const saved = await svgToPng(svg, { scale: 1 }, { files, maxBytes: MAX_SAVED_PNG_BYTES });
    assert.ok(saved.bytes.length > MAX_PNG_BYTES, String(saved.bytes.length));
    assert.deepEqual([saved.width, saved.height], [2048, 2048]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
