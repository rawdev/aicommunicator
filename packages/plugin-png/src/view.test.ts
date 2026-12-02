// 보기 조건(view): AI 가 read_image 로 그림의 한 부분만 크게 본다(png-editing.md 8절, 코어 032 30절 13번).
// 실제 코어의 그림 읽기(ConceptScreens.readImage)를 거쳐 PNG 의 픽셀을 본다. 구역(quad tree), 조각, 영역과 사각형, 덧칠, 거절이다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { AicError } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { decodePng } from '../../../tests/fixtures/png-decode.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { pngPlugin } from './load.ts';
import { VIEWS } from './view.ts';

type Rgba = [number, number, number, number];

function makePng(width: number, height: number, at: (x: number, y: number) => Rgba | null): string {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) { const c = at(x, y); if (c) raw.set(c, y * (width * 4 + 1) + 1 + x * 4); }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

const RED: Rgba = [255, 0, 0, 255];
const BLUE: Rgba = [0, 0, 255, 255];
const GREEN: Rgba = [0, 160, 0, 255];
const YELLOW: Rgba = [255, 220, 0, 255];
const colorOf = (x: number, y: number): Rgba => (y < 128 ? (x < 128 ? RED : BLUE) : x < 128 ? GREEN : YELLOW);
/** 256×256. 네 구역이 빨강(q.1), 파랑(q.2), 초록(q.3), 노랑(q.4)이고, 빨강 구역의 오른쪽 아래 구석(q.1.4)에만 흰 점(8×8)이 있다. */
const QUARTERS = makePng(256, 256, (x, y) => (x >= 100 && x < 108 && y >= 100 && y < 108 ? [255, 255, 255, 255] : colorOf(x, y)));

async function opened() {
  const w = await world('sqlite::memory:', [pngPlugin]);
  // 새 그림은 작업의 파일로만 넣는다(15절). 그림을 임시 파일로 써서 코어에 넣고 그 id 로 시작한다
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-png-view-'));
  const file = path.join(dir, 'quarters.png');
  fs.writeFileSync(file, Buffer.from(QUARTERS, 'base64'));
  const f = (await new WorkFiles(w.engine, w.reads).add(w.ai, file, 'quarters.png')).file;
  fs.rmSync(dir, { recursive: true, force: true });
  ok(await w.apply(w.ai, w.first, [{ op: 'canvas.start', input: { image: { file: f.id, name: 'quarters.png' } } }]));
  const screens = new ConceptScreens(w.engine, w.reads);
  const read = async (view: unknown, size = 64) => {
    const out = await screens.readImage(w.ai, { size, view });
    const img = decodePng(out.png.bytes);
    const at = (x: number, y: number): Rgba => img.rgba(x, y);
    return { text: out.text, width: img.width, height: img.height, at };
  };
  const refused = async (view: unknown): Promise<AicError> => {
    try { await screens.readImage(w.ai, { size: 64, view }); } catch (e) { assert.ok(e instanceof AicError, String(e)); return e; }
    throw new Error(`거절되지 않았다: ${JSON.stringify(view)}`);
  };
  return { w, read, refused };
}
const near = (c: Rgba, want: Rgba, what: string) => c.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 6, `${what}: ${c} 가 ${want} 와 다르다`));

test('describe 의 views: 받는 보기 셋을 밝히고 예가 그대로 통한다', () => {
  const d = runner.call(pngPlugin, 'describe', []) as unknown as { views: typeof VIEWS };
  assert.deepEqual(d.views, JSON.parse(JSON.stringify(VIEWS)));
  assert.deepEqual([...new Set(d.views.flatMap((v) => Object.keys(v.input)))].sort(), ['alone', 'margin', 'mark', 'piece', 'region']);
});

test('구역: 아래 구역으로 내려가면 같은 크기의 그림에 더 좁은 곳이 자세히 보인다', async () => {
  const { read } = await opened();
  // 루트(q)는 그림 전체다. 64 픽셀로 줄이면 8×8 흰 점은 2 픽셀이다
  const root = await read({ piece: 'q' });
  assert.deepEqual([root.width, root.height], [64, 64]);
  near(root.at(10, 10), RED, 'q 의 왼쪽 위');
  near(root.at(50, 10), BLUE, 'q 의 오른쪽 위');
  near(root.at(10, 50), GREEN, 'q 의 왼쪽 아래');
  near(root.at(50, 50), YELLOW, 'q 의 오른쪽 아래');
  // q.2 는 오른쪽 위 구역만이다. 모두 파랑이다
  const q2 = await read({ piece: 'q.2' });
  assert.deepEqual([q2.width, q2.height], [64, 64]);
  for (const [x, y] of [[2, 2], [32, 32], [61, 61]]) near(q2.at(x, y), BLUE, `q.2 의 (${x}, ${y})`);
  // 코어가 어떤 보기의 그림인지와 그 부분의 원래 크기를 글에 적는다
  assert.match(q2.text, /view \{"piece":"q\.2"\}.*SVG original size 128×128/);
  // q.1.4 는 빨강 구역의 오른쪽 아래 64×64 다(x 64~128, y 64~128). 흰 점(100~108)이 그대로 8 픽셀로 보인다
  const q14 = await read({ piece: 'q.1.4' });
  assert.deepEqual([q14.width, q14.height], [64, 64]);
  near(q14.at(40, 40), [255, 255, 255, 255], 'q.1.4 의 흰 점');
  near(q14.at(10, 10), RED, 'q.1.4 의 빨강');
  // 둘레를 더하면 옆 구역이 조금 보인다
  const wide = await read({ piece: 'q.1.4', margin: 16 }, 96);
  assert.deepEqual([wide.width, wide.height], [96, 96]);
  near(wide.at(90, 20), BLUE, '둘레에 보이는 옆 구역');
});

test('조각과 영역: 차지하는 곳만, 그 조각만, 사각형, 영역의 덧칠', async () => {
  const { w, read } = await opened();
  const r = ok(await w.apply(w.ai, await w.latest(), [
    { op: 'piece.lift', as: '$dot', input: { where: { rect: [96, 96, 16, 16] }, cut: false, name: '점' } },
    { op: 'region.add', as: '$rg', input: { where: { ellipse: [192, 64, 32, 32] }, name: '동그라미' } },
  ]));
  const dot = r.ids.$dot;
  const rg = r.ids.$rg;
  // 조각이 차지하는 곳(96~112)만 16×16 을 64 로 키워 본다. 가운데는 흰 점, 구석은 빨강이다
  const here = await read({ piece: dot });
  assert.deepEqual([here.width, here.height], [64, 64]);
  near(here.at(32, 32), [255, 255, 255, 255], '조각의 가운데');
  near(here.at(4, 4), RED, '조각의 구석');
  // 그 조각만: 둘레를 더해도 다른 조각(바탕)은 그리지 않아 조각 밖은 투명하다
  const alone = await read({ piece: dot, alone: true, margin: 16 }, 96);
  assert.equal(alone.at(4, 4)[3], 0, '조각 밖은 투명하다');
  near(alone.at(48, 48), [255, 255, 255, 255], '그 조각의 가운데');
  // 사각형: 왼쪽 반은 빨강, 오른쪽 반은 파랑인 곳
  const box = await read({ region: { x: 96, y: 0, w: 64, h: 64 } });
  near(box.at(10, 30), RED, '사각형의 왼쪽');
  near(box.at(54, 30), BLUE, '사각형의 오른쪽');
  // 영역: 감싸는 사각형(160~224, 32~96). 덧칠하면 타원 안은 분홍이 섞이고 구석은 파랑 그대로다
  const plain = await read({ region: rg });
  near(plain.at(32, 32), BLUE, '영역의 가운데(덧칠 없음)');
  const marked = await read({ region: rg, mark: true });
  const c = marked.at(32, 32);
  assert.ok(c[0] > 100 && c[2] > 200, `타원 안은 분홍이 섞였다: ${c}`);
  near(marked.at(2, 2), BLUE, '타원 밖 구석');
  assert.match(marked.text, /view \{"region":"rg\d+","mark":true\}/);
});

test('거절: 틀린 값은 까닭을 적어 거절하고 전체 그림으로 대신하지 않는다', async () => {
  const { refused } = await opened();
  const cases: Array<[unknown, RegExp]> = [
    [{ piece: 'q.9' }, /Section id "q\.9" has the wrong form/],
    [{ piece: 'q.1.1.1.1' }, /Section q\.1\.1\.1\.1 is at level 4, but the deepest level in this picture is 2/],
    [{ piece: 'pc99' }, /There is no piece pc99/],
    [{ region: 'rg99' }, /There is no region rg99/],
    [{ region: { x: 0, y: 0, w: 0, h: 10 } }, /greater than 0/],
    [{ region: { x: 900, y: 900, w: 10, h: 10 } }, /outside the canvas \(256×256\)/],
    [{ piece: 'q', region: { x: 0, y: 0, w: 10, h: 10 } }, /only one of piece/],
    [{ margin: 10 }, /only one of piece/],
    [{ piece: 'q.1', alone: true }, /alone is used only/],
    [{ region: { x: 0, y: 0, w: 10, h: 10 }, mark: true }, /mark is used only/],
    [{ piece: 'q.1', margin: 9999 }, /margin must be/],
    [{ piece: 12 }, /piece must be/],
  ];
  for (const [view, why] of cases) {
    const e = await refused(view);
    assert.match(e.message, why, JSON.stringify(view));
  }
  // 모양이 틀린 구역 id 는 입력의 잘못, 이 그림에 없는 깊은 단계는 찾을 수 없는 것으로 거절한다
  assert.equal((await refused({ piece: 'q.9' })).code, 'INVALID_INPUT');
  assert.equal((await refused({ piece: 'q.1.1.1.1' })).code, 'TARGET_NOT_FOUND');
  // 코어가 먼저 거르는 것: 밝히지 않은 칸 이름
  const unknown = await refused({ zone: 'q.1' });
  assert.match(unknown.message, /zone/);
});
