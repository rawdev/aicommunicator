// 화면: 묶은 파일의 규칙과 고르기의 계산. 실제 브라우저로 눌러 보는 것은 check/screen.check.mts 다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { check } from './check.ts';
import { pluginDir } from './load.ts';
import { HOUSE } from './samples.ts';
import { MOST_PICKED, SELECTION } from './say.ts';
import { drawn, type Any } from './tools.ts';

const load = async (name: string): Promise<Any> => import(String(new URL(`../screen/${name}`, import.meta.url)));
const page: string = await (await load('page.mjs')).buildPage(pluginDir);
const { emptyPick, choose, chooseMany, below, keepPick, payloadOf, gather, clearOf, fitView } = await load('pick.js');

test('화면 파일: 바깥에서 받는 것이 없고 저작권 표시가 있고 스크립트 둘이 온전하다', () => {
  // 남는 것은 SVG 와 HTML 의 이름공간, 그리고 Three.js 가 오류 글에 적는 주소뿐이다
  const outside = [...new Set(page.match(/\b(https?|wss?):\/\/[^\s"'`)]+/g))].filter((u) => !u.startsWith('http://www.w3.org/'));
  assert.deepEqual(outside, []);
  assert.ok(!/\beval\s*\(|\bfetch\s*\(|localStorage|sessionStorage|XMLHttpRequest|new Worker/.test(page));
  for (const want of ['Three.js 0.187.0', 'three.js authors', 'MIT License']) assert.ok(page.slice(0, 700).includes(want), want);
  const scripts = page.split('<script>').slice(1).map((s) => s.slice(0, s.indexOf('</script>')));
  assert.equal(scripts.length, 2);
  for (const s of scripts) assert.doesNotThrow(() => new Function(s));
  const files = fs.readdirSync(path.join(pluginDir, 'screen')).filter((f) => !['page.mjs', 'three.js'].includes(f));
  assert.ok(files.length >= 11, files.join());
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(pluginDir, 'screen', f), 'utf8').replace(/(^|\s)\/\/.*|\/\*[\s\S]*?\*\//g, ''), /[가-힣—·]/, f);
});

const w1 = { type: 'wall', id: 'w1' };
const i2 = { type: 'item', id: 'i2' };
const r1 = { type: 'room', id: 'r1', at: [12.4, 80.6] };
const ids = (p: Any) => p.items.map((t: Any) => t.id).join(' ');

test('고르기: 하나, 더하고 빼기, 끌어서 여럿, 겹친 것', () => {
  let p = choose(emptyPick(), w1, false);
  assert.equal(ids(p), 'w1');
  assert.equal(ids(choose(p, i2, false)), 'i2');
  p = choose(p, i2, true);
  assert.equal(ids(p), 'w1 i2');
  assert.equal(ids(choose(p, w1, true)), 'i2');
  // 빈 곳: 그냥 누르면 풀고, 더하는 중이면 그대로다
  assert.equal(ids(choose(p, null, false)), '');
  assert.equal(choose(p, null, true), p);
  assert.equal(ids(chooseMany(p, [i2, r1], true)), 'w1 i2 r1');
  assert.equal(ids(chooseMany(p, [r1], false)), 'r1');
  const many = Array.from({ length: MOST_PICKED + 30 }, (_, n) => ({ type: 'item', id: `i${n}` }));
  assert.equal(choose(chooseMany(emptyPick(), many, false), w1, true).items.length, MOST_PICKED);

  assert.equal(below([i2, r1], choose(emptyPick(), i2, false)), r1);
  assert.equal(below([i2, r1], choose(emptyPick(), r1, false)), i2);
  assert.equal(below([i2, r1], emptyPick()), i2);
  assert.equal(below([], emptyPick()), null);
});

test('보내는 모양과, 다시 읽은 뒤에 남는 것', () => {
  const m = drawn(...HOUSE).floors.f1;
  const notes = gather(check(m).notes);
  assert.equal(notes.length, 1);
  const pick = { items: [w1, r1, i2], note: { text: notes[0].text, ids: notes[0].ids } };
  assert.deepEqual(payloadOf('f1', pick, '2d'), {
    payload: { kind: SELECTION, floor: 'f1', items: [w1, { type: 'room', id: 'r1', at: [12, 81] }, i2], note: { text: notes[0].text, ids: ['i7', 'i8', 'i9'] }, view: '2d' },
    records: ['w1', 'r1', 'i2'],
  });
  assert.equal(keepPick(pick, m, notes), pick, '바뀐 것이 없으면 같은 값');
  const { i2: _, ...items } = m.items;
  const after = keepPick(pick, { ...m, items }, []);
  assert.equal(ids(after), 'w1 r1');
  assert.equal(after.note, null, '없어진 알림은 함께 빠진다');
  assert.equal(ids(keepPick(pick, null, [])), '');
});

test('가까운 알림은 느낌표 하나로 묶인다', () => {
  const n = (x: number, text: string, id: string) => ({ at: [x, 0], ids: [id], text });
  assert.deepEqual(gather([n(0, 'One', 'a'), n(10, 'Two', 'b'), n(200, 'Three', 'a'), n(5, 'Four', 'a')]), [
    { at: [0, 0], ids: ['a', 'b'], text: 'One. Two. Four', count: 3 }, { at: [200, 0], ids: ['a'], text: 'Three', count: 1 },
  ]);
});

test('겹치는 표시는 옆으로 비켜 놓는다', () => {
  assert.deepEqual(clearOf([100, 50], []), [100, 50]);
  assert.deepEqual(clearOf([100, 50], [[60, 50], [100, 90]]), [100, 50]);
  const put: number[][] = [];
  for (const at of [[100, 50], [104, 58], [98, 45], [130, 50], [100, 50]]) put.push(clearOf(at, put));
  assert.deepEqual(put[0], [100, 50]);
  for (const [i, p] of put.entries()) for (const q of put.slice(i + 1)) assert.ok(Math.abs(p[0] - q[0]) >= 25 || Math.abs(p[1] - q[1]) >= 25, JSON.stringify(put));
});

test('처음 맞춤: 넓거나 좁은 칸에서 치수와 벽이 모두 들어오고 아래 버튼이 가리지 않는다', () => {
  const b = { x0: -10, y0: -10, x1: 870, y1: 790 };
  for (const [w, h, foot] of [[1180, 700, 42], [372, 560, 42], [372, 560, 80], [600, 200, 42], [200, 900, 0]]) {
    const v = fitView(b, { before: 80, after: 20 }, w, h, foot);
    const px = (x: number, y: number) => [(x - v.cx) / v.k + w / 2, (y - v.cy) / v.k + h / 2];
    const [left, top] = px(b.x0 - 80, b.y0 - 80);
    const [right, bottom] = px(b.x1 + 20, b.y1 + 20);
    const told = `${w}x${h}: ${[left, top, right, bottom].map(Math.round)}`;
    assert.ok(left >= 9.9 && top >= 9.9 && right <= w - 9.9 && bottom <= h - foot - 9.9, told);
    // 어느 한쪽은 칸에 꽉 찬다
    assert.ok(Math.min(left - 10, top - 10) < 0.1, told);
  }
});
