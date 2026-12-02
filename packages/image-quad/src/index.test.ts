// 조각 계산과 글자 지도(image-editing.md 4.1절, 11.5절). 그림 종류를 모르는 코드라 숫자만으로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assignGlyphs,
  childPieces,
  contains,
  deepestPieceAt,
  GLYPH_OVERFLOW,
  GLYPHS,
  glyphMap,
  makeGrid,
  maxDepth,
  overlaps,
  parentPiece,
  pieceChain,
  pieceDepth,
  pieceId,
  piecePath,
  pieceProblem,
  pieceRect,
  quadrantOf,
  smallestPieceContaining,
  spanInParent,
} from './index.ts';

test('조각 id 읽기: q 와 점으로 이은 1~4 만 받는다', () => {
  assert.deepEqual(piecePath('q'), []);
  assert.deepEqual(piecePath('q.2.3'), [2, 3]);
  for (const bad of ['', 'Q', 'q.', 'q.0', 'q.5', 'q.12', 'q..1', '.q.1', 'r.1', 'q.1 ', 3, null]) assert.equal(piecePath(bad), null, String(bad));
  assert.equal(pieceId([2, 3]), 'q.2.3');
  assert.equal(pieceId([]), 'q');
  assert.equal(pieceDepth('q.4.4.1'), 3);
  assert.deepEqual(pieceChain('q.2.3'), ['q', 'q.2', 'q.2.3']);
  assert.deepEqual(pieceChain('q'), ['q']);
});

test('가장 깊은 단계는 짧은 변이 하한보다 작아지지 않는 데까지다', () => {
  assert.equal(maxDepth(512, 512, 32), 4);
  assert.equal(maxDepth(512, 512, 8), 6);
  assert.equal(maxDepth(24, 24, 8), 1);
  assert.equal(maxDepth(7, 7, 8), 0);
  assert.equal(maxDepth(512, 128, 8), 4, '짧은 변으로 정한다');
  assert.equal(maxDepth(1024, 1024, 32), 5, '설계 문서 4.1절의 예');
  assert.equal(maxDepth(0, 10, 1), 0);
  assert.equal(maxDepth(1e9, 1e9, 1e-9) <= 30, true, '단계에는 한도가 있다');
});

test('id 에서 영역: 가로와 세로를 각각 반씩 나눈다. 정사각형이 아니어도 된다', () => {
  const g = makeGrid(512, 512, 8);
  assert.deepEqual(pieceRect(g, 'q'), { x: 0, y: 0, w: 512, h: 512 });
  assert.deepEqual(pieceRect(g, 'q.1'), { x: 0, y: 0, w: 256, h: 256 });
  assert.deepEqual(pieceRect(g, 'q.2'), { x: 256, y: 0, w: 256, h: 256 });
  assert.deepEqual(pieceRect(g, 'q.3'), { x: 0, y: 256, w: 256, h: 256 });
  assert.deepEqual(pieceRect(g, 'q.2.3'), { x: 256, y: 128, w: 128, h: 128 });
  assert.deepEqual(pieceRect(g, 'q.4.4.4.4.4.4'), { x: 504, y: 504, w: 8, h: 8 });
  assert.equal(pieceRect(g, 'q.4.4.4.4.4.4.4'), null, '가장 깊은 단계보다 깊다');
  const wide = makeGrid(300, 100, 10);
  assert.equal(wide.depth, 3);
  assert.deepEqual(pieceRect(wide, 'q.4'), { x: 150, y: 50, w: 150, h: 50 });
  assert.deepEqual(pieceRect(wide, 'q.2.3'), { x: 150, y: 25, w: 75, h: 25 });
});

test('부모, 자식, 부모 안에서의 위치, 그리고 거절 문장', () => {
  const g = makeGrid(64, 64, 8);
  assert.equal(g.depth, 3);
  assert.equal(parentPiece('q.2.3'), 'q.2');
  assert.equal(parentPiece('q.1'), 'q');
  assert.equal(parentPiece('q'), null);
  assert.equal(quadrantOf('q.2.3'), 3);
  assert.equal(quadrantOf('q'), null);
  assert.deepEqual(childPieces(g, 'q.2'), ['q.2.1', 'q.2.2', 'q.2.3', 'q.2.4']);
  assert.deepEqual(childPieces(g, 'q.2.3.1'), [], '가장 깊은 단계에는 자식이 없다');
  assert.equal(pieceProblem(g, 'q.2.3.1'), null);
  assert.match(pieceProblem(g, 'q.2.3.1.1') ?? '', /is at level 4, but the deepest level in this picture is 3/);
  assert.match(pieceProblem(g, 'q.9') ?? '', /has the wrong shape\. The root is q/);
  assert.deepEqual(spanInParent('q.2.3', 16, 16), { cols: [1, 8], rows: [9, 16] });
  assert.deepEqual(spanInParent('q.4', 16, 16), { cols: [9, 16], rows: [9, 16] });
  assert.equal(spanInParent('q', 16, 16), null);
});

test('겹침과 포함: 변만 닿은 것은 겹치지 않는다', () => {
  const a = { x: 0, y: 0, w: 10, h: 10 };
  assert.equal(overlaps(a, { x: 10, y: 0, w: 5, h: 5 }), false);
  assert.equal(overlaps(a, { x: 9.5, y: 9.5, w: 5, h: 5 }), true);
  assert.equal(overlaps(a, { x: 3, y: 4, w: 0, h: 0 }), true, '안쪽의 점은 겹친다');
  assert.equal(contains(a, { x: 0, y: 0, w: 10, h: 10 }), true);
  assert.equal(contains(a, { x: 1, y: 1, w: 10, h: 1 }), false);
});

test('영역을 통째로 담는 가장 작은 조각과 점이 든 가장 깊은 조각', () => {
  const g = makeGrid(512, 512, 8);
  // 시제품 그림의 사과 셋(11.12절)은 q.1.3 안에 있다
  assert.equal(smallestPieceContaining(g, { x: 51, y: 193, w: 52, h: 56 }), 'q.1.3');
  assert.equal(smallestPieceContaining(g, { x: 250, y: 10, w: 20, h: 20 }), 'q', '가운데 세로선에 걸치면 루트');
  assert.equal(smallestPieceContaining(g, { x: -5, y: 10, w: 20, h: 20 }), 'q', '그림 밖으로 나가면 루트');
  assert.equal(smallestPieceContaining(g, { x: 1, y: 1, w: 2, h: 2 }), 'q.1.1.1.1.1.1', '가장 깊은 단계에서 멈춘다');
  assert.equal(deepestPieceAt(g, 1, 1), 'q.1.1.1.1.1.1');
  assert.equal(deepestPieceAt(g, 256, 256), 'q.4.1.1.1.1.1', '경계 위의 점은 오른쪽 아래 조각');
  assert.equal(deepestPieceAt(g, 512, 512), 'q.4.4.4.4.4.4', '그림의 오른쪽 아래 끝');
  assert.equal(deepestPieceAt(g, 513, 10), null);
  assert.equal(deepestPieceAt(g, -1, 10), null);
  assert.equal(deepestPieceAt(makeGrid(5, 5, 8), 2, 2), 'q', '루트뿐인 그림');
});

test('글자 지도: 칸 가운데를 묻고, 글자는 부르는 쪽이 준다', () => {
  const asked: string[] = [];
  const rows = glyphMap(
    { x: 0, y: 0, w: 40, h: 20 },
    4,
    2,
    (c) => {
      asked.push(`${c.col},${c.row}:${c.cx},${c.cy}:${c.w}x${c.h}`);
      if (c.cx < 10) return 'left';
      return c.cy > 10 ? 'bottom' : null;
    },
    (k) => (k === 'left' ? 'a' : 'b'),
  );
  assert.deepEqual(rows, ['a...', 'abbb']);
  assert.equal(asked[0], '0,0:5,5:10x10');
  assert.equal(asked.length, 8);
});

test('글자 배정: 위에서 받은 글자는 그대로, 새것에는 쓰지 않은 글자, 모자라면 이 조각에 없는 것의 글자를 돌려받는다', () => {
  const held = new Map([
    ['p1', 'a'],
    ['p2', 'b'],
  ]);
  const next = assignGlyphs(held, ['p2', 'p3', 'p4'], () => true);
  assert.deepEqual([...next], [['p1', 'a'], ['p2', 'b'], ['p3', 'c'], ['p4', 'd']]);
  assert.deepEqual([...held], [['p1', 'a'], ['p2', 'b']], '받은 지도는 바꾸지 않는다');
  // 글자 셋뿐인 알파벳으로 모자람을 만든다. p1 은 이 조각에 없으니 글자를 돌려받는다
  const small = assignGlyphs(held, ['p3', 'p4', 'p5'], (k) => k !== 'p1', 'abc');
  assert.deepEqual([...small], [['p2', 'b'], ['p3', 'c'], ['p4', 'a'], ['p5', GLYPH_OVERFLOW]]);
  assert.equal(new Set(GLYPHS).size, GLYPHS.length, '알파벳에 같은 글자가 없다');
  for (const reserved of ['.', '+', '#', ' ', '"', "'", '`', '\\']) assert.equal(GLYPHS.includes(reserved), false, reserved);
  assert.ok(GLYPHS.length >= 80, '한 조각에 자세히 보이는 부품의 한도(80)만큼은 글자가 있다');
});
