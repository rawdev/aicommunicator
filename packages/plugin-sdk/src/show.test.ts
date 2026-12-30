// AI 가 보인 곳의 공통 모듈(show.js)의 시험. 메시지 읽기와 보는 곳 계산을 보고, 화면 파일들에 넣은 글이 이 파일의 것과 같은지 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { SHOW_LIMITS, SHOW_PADDING, SHOW_SEEN_KEPT, SHOW_ZOOM_MAX, showBox, showClears, showRead, showView } from './show.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const cut = (text: string) => {
  const t = text.replace(/\r\n/g, '\n');
  const a = t.indexOf('// show:begin');
  const b = t.indexOf('// show:end');
  assert.ok(a >= 0 && b > a, '표시가 있다');
  return t.slice(a, b);
};

test('showRead: 모양이 맞는 show 만 읽고, 같은 id 는 한 번만 받으며, targets 는 글자만 한 번씩 남긴다', () => {
  const seen: string[] = [];
  assert.deepEqual(showRead({ aic: 1, event: 'show', id: 'a', targets: ['n1', 'n2', 'n1', 3, '', null], zoom: true }, seen), { id: 'a', targets: ['n1', 'n2'], zoom: true });
  assert.equal(showRead({ aic: 1, event: 'show', id: 'a', targets: ['n3'] }, seen), null, '같은 id');
  assert.deepEqual(showRead({ aic: 1, event: 'show', id: 'b', targets: [], zoom: 'yes' }, seen), { id: 'b', targets: [], zoom: false }, 'zoom 은 true 일 때만');
  for (const bad of [null, 'show', { event: 'focus', id: 'c', targets: [] }, { event: 'show', targets: [] }, { event: 'show', id: '', targets: [] },
    { event: 'show', id: 'x'.repeat(SHOW_LIMITS.idLength + 1), targets: [] }, { event: 'show', id: 'd', targets: 'n1' }]) {
    assert.equal(showRead(bad, seen), null, JSON.stringify(bad));
  }
  assert.deepEqual(seen, ['a', 'b'], '틀린 것은 적지 않는다');
  // 너무 긴 id 는 빼고, 받는 수에는 한도가 있다
  const many = Array.from({ length: SHOW_LIMITS.targets + 5 }, (_, i) => `r${i}`);
  assert.equal(showRead({ event: 'show', id: 'e', targets: ['y'.repeat(SHOW_LIMITS.idLength + 1), ...many] }, seen)!.targets.length, SHOW_LIMITS.targets);
  // 기억하는 id 의 수에도 한도가 있다
  const kept: string[] = [];
  for (let i = 0; i < SHOW_SEEN_KEPT + 10; i += 1) showRead({ event: 'show', id: `s${i}`, targets: [] }, kept);
  assert.equal(kept.length, SHOW_SEEN_KEPT);
  assert.equal(kept[0], 's10');
});

test('showClears: 지금 보이는 것과 id 가 같은 show-clear 만 지운다', () => {
  const current = { id: 'a', targets: ['n1'], zoom: false };
  assert.equal(showClears({ event: 'show-clear', id: 'a' }, current), true);
  assert.equal(showClears({ event: 'show-clear', id: 'b' }, current), false);
  assert.equal(showClears({ event: 'show', id: 'a' }, current), false);
  assert.equal(showClears({ event: 'show-clear', id: 'a' }, null), false);
  assert.equal(showClears(null, current), false);
});

test('showBox: 네모들을 둘러싼 네모이고, 없거나 숫자가 아니면 뺀다', () => {
  assert.deepEqual(showBox([{ x: 10, y: 20, w: 30, h: 10 }, { x: -5, y: 40, w: 5, h: 5 }]), { x: -5, y: 20, w: 45, h: 25 });
  assert.deepEqual(showBox([{ x: 1, y: 2, w: Number.NaN, h: -3 }, null, { x: Number.NaN, y: 0, w: 1, h: 1 }]), { x: 1, y: 2, w: 0, h: 0 });
  assert.equal(showBox([]), null);
});

test('showView: zoom 이면 여백을 두고 맞춰 가운데에 두며 배율은 SHOW_ZOOM_MAX 와 화면의 한도를 넘지 않는다', () => {
  const size = { w: 1000, h: 600 };
  const view = { k: 1, tx: 0, ty: 0 };
  // 작은 곳: 한도 4 에 걸린다. 화면 한도가 3 이면 3 이다
  const small = { x: 100, y: 100, w: 20, h: 10 };
  const a = showView(view, small, size, { zoom: true });
  assert.equal(a.k, SHOW_ZOOM_MAX);
  assert.equal(a.tx + (small.x + small.w / 2) * a.k, size.w / 2, '가운데');
  assert.equal(a.ty + (small.y + small.h / 2) * a.k, size.h / 2);
  assert.equal(showView(view, small, size, { zoom: true, max: 3 }).k, 3);
  assert.equal(showView(view, small, size, { zoom: true, max: 9 }).k, SHOW_ZOOM_MAX, '화면 한도가 더 커도 4');
  // 큰 곳: 여백 안에 맞추고, 화면의 가장 작은 배율보다 작아지지 않는다
  const big = { x: 0, y: 0, w: 4000, h: 1000 };
  assert.equal(showView(view, big, size, { zoom: true }).k, (size.w - 2 * SHOW_PADDING) / big.w);
  assert.equal(showView(view, big, size, { zoom: true, min: 0.5 }).k, 0.5);
});

test('showView: zoom 이 아니면 배율을 두고, 이미 여백 안에 보이면 움직이지 않으며, 아니면 가운데로 옮긴다', () => {
  const size = { w: 1000, h: 600 };
  const view = { k: 2, tx: -100, ty: -50 };
  const inside = { x: 100, y: 100, w: 50, h: 20 }; // 화면에서 (100, 150) 부터 (200, 190)
  assert.deepEqual(showView(view, inside, size, {}), view);
  const outside = { x: 600, y: 100, w: 50, h: 20 }; // 화면에서 x 1100 부터라 밖이다
  const moved = showView(view, outside, size, {});
  assert.equal(moved.k, 2);
  assert.equal(moved.tx + (outside.x + outside.w / 2) * 2, size.w / 2);
  assert.equal(moved.ty + (outside.y + outside.h / 2) * 2, size.h / 2);
  // 가장자리 여백 안쪽에 걸치면 옮긴다
  const edge = { x: 60, y: 100, w: 10, h: 10 }; // 화면 x 20 은 여백(40) 밖이다
  assert.notDeepEqual(showView(view, edge, size, {}), view);
  assert.deepEqual(showView(view, edge, size, { padding: 0 }), view, '여백을 0 으로 주면 그대로다');
});

test('표시 사이는 import, export, DOM 없이 혼자 돌고, 화면 파일들에 넣은 글이 이 파일의 것과 같다', () => {
  const body = cut(fs.readFileSync(path.join(here, 'show.js'), 'utf8'));
  assert.doesNotMatch(body, /\bimport\b|\bexport\b|document\.|window\.|parent\./, '표시 사이는 혼자 돈다');
  const ctx = vm.createContext({});
  vm.runInContext(`${body}\nglobalThis.out = showRead({ event: 'show', id: 'v', targets: ['a'] }, []);`, ctx);
  assert.equal(JSON.stringify(ctx.out), JSON.stringify({ id: 'v', targets: ['a'], zoom: false }));
  for (const plugin of ['plugin-mindmap', 'plugin-tree', 'plugin-flowchart', 'plugin-plan', 'plugin-process-log', 'plugin-story', 'plugin-html-design', 'plugin-html-slides', 'plugin-discussion', 'plugin-agent']) {
    const ui = fs.readFileSync(path.join(here, '../..', plugin, 'ui/index.html'), 'utf8');
    assert.equal(cut(ui), body, `${plugin} 의 ui/index.html 이 다르다. node packages/${plugin}/build.mjs 로 다시 넣는다`);
  }
});
