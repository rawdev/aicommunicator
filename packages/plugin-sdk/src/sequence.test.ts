// 재생 순서 모듈(sequence.js)의 시험. 시험용 world 와 draw 는 작은 트리(노드 일곱 개)이고, QuickJS 에서도 같은 글로 돌리려고 JS 글로 둔다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSvg } from '../../core/src/files/svg.ts';
import { svgToPng, stopPngRenderer } from '../../core/src/render/png.ts';
import { PluginRunner, makePlugin, type Manifest } from '../../core/src/runner/runner.ts';
import { decodePng } from '../../../tests/fixtures/png-decode.ts';
import {
  SEQUENCE_GUIDE,
  animatedSvg,
  checkSequence,
  createRecording,
  sequenceFromRecording,
  sequenceTimeline,
  type SequenceDraw,
  type SequenceWorld,
} from './sequence.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// 시험용 세계. 잎은 한 줄씩 60 단위로 쌓고, 위 노드는 아래 노드들의 가운데에 둔다. 깊이마다 160 단위씩 오른쪽이다
const WORLD_SRC = `
function makeWorld(nodes, width, height) {
  const parentMap = {};
  const kids = {};
  for (const n of nodes) { parentMap[n[0]] = n[1]; kids[n[0]] = []; }
  for (const n of nodes) if (n[1] !== null) kids[n[1]].push(n[0]);
  const root = nodes[0][0];
  return {
    viewport: { width, height },
    padding: 20,
    parentOf: (id) => (Object.prototype.hasOwnProperty.call(parentMap, id) ? parentMap[id] : null),
    layout(folded) {
      const hidden = new Set(folded);
      const boxes = {};
      const edges = [];
      let row = 0;
      const place = (id, depth) => {
        const box = { x: depth * 160, y: 0, w: 100, h: 40 };
        boxes[id] = box;
        if (parentMap[id] !== null) edges.push({ id: 'e-' + id, from: parentMap[id], to: id });
        const ks = hidden.has(id) ? [] : kids[id];
        if (ks.length === 0) { box.y = row * 60; row += 1; }
        else { const ys = ks.map((k) => place(k, depth + 1)); box.y = (ys[0] + ys[ys.length - 1]) / 2; }
        return box.y;
      };
      place(root, 0);
      return { boxes, edges };
    },
  };
}
function makeDraw(colors) {
  const r = (v) => Math.round(v * 100) / 100;
  return {
    background: '#ffffff',
    item: (id) => '<rect width="100" height="40" rx="6" fill="' + (colors[id] || '#999999') + '"/>',
    foldMark: (id, n) => '<circle cx="100" cy="20" r="7" fill="#222222"/>',
    edge: (a, b) => {
      const x1 = r(a.x + a.w), y1 = r(a.y + a.h / 2), x2 = r(b.x), y2 = r(b.y + b.h / 2), mx = r((x1 + x2) / 2);
      return 'M' + x1 + ' ' + y1 + ' C' + mx + ' ' + y1 + ' ' + mx + ' ' + y2 + ' ' + x2 + ' ' + y2;
    },
    edgeAttrs: () => 'fill="none" stroke="#555555" stroke-width="2"',
  };
}
function bigNodes(n) {
  const out = [['n0', null]];
  for (let i = 1; i < n; i += 1) out.push(['n' + i, 'n' + Math.floor((i - 1) / 3)]);
  return out;
}
const SMALL = [['r', null], ['a', 'r'], ['b', 'r'], ['a1', 'a'], ['a2', 'a'], ['a11', 'a1'], ['b1', 'b']];
const COLORS = { r: '#d03030', a: '#30a030', b: '#3050d0', a1: '#d0a020', a2: '#a030c0', a11: '#20b0b0', b1: '#e07020' };
`;
type Lib = {
  makeWorld(nodes: Array<[string, string | null]>, w: number, h: number): SequenceWorld;
  makeDraw(colors: Record<string, string>): SequenceDraw;
  bigNodes(n: number): Array<[string, string | null]>;
  SMALL: Array<[string, string | null]>;
  COLORS: Record<string, string>;
};
const lib = new Function(`${WORLD_SRC}; return { makeWorld, makeDraw, bigNodes, SMALL, COLORS };`)() as Lib;
const W = 640;
const H = 360;
const world = () => lib.makeWorld(lib.SMALL, W, H);
const draw = () => lib.makeDraw(lib.COLORS);

const svgOf = (seq: unknown, w: SequenceWorld = world(), d: SequenceDraw = draw()) => {
  const r = animatedSvg(seq, w, d);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as Extract<typeof r, { ok: true }>;
};
const errorOf = (seq: unknown, w?: SequenceWorld) => {
  const r = checkSequence(seq, w);
  assert.equal(r.ok, false, `거절해야 한다: ${JSON.stringify(seq).slice(0, 200)}`);
  const e = (r as { error: string }).error;
  // 플러그인이 AI 에게 그대로 전하는 영어 한 문장이다
  assert.match(e, /^[A-Za-z"][^\n]*\.$/, e);
  assert.doesNotMatch(e, /[가-힣]/, e);
  return e;
};
const near = (a: number, b: number, eps: number, what: string) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} 와 ${b}`);

after(() => stopPngRenderer());

test('checkSequence: 빠진 칸을 채우고, 모양이 틀리면 무엇이 틀렸는지 영어 한 문장으로 거절한다', () => {
  const ok = checkSequence({ start: { folded: ['a', 'a', 'b'] }, steps: [{ do: 'unfold', node: 'a' }, { do: 'view', target: { node: 'a' }, together: true }, { do: 'wait', seconds: 1 }, { do: 'fold', node: 'b', seconds: 2, ease: 'linear' }] });
  assert.deepEqual(ok, {
    ok: true,
    sequence: {
      start: { folded: ['a', 'b'], view: 'all' },
      steps: [
        { do: 'unfold', node: 'a', seconds: 0.6, ease: 'ease-in-out', together: false },
        { do: 'view', target: { node: 'a', with: 'branch' }, seconds: 0.9, ease: 'ease-in-out', together: true },
        { do: 'wait', seconds: 1 },
        { do: 'fold', node: 'b', seconds: 2, ease: 'linear', together: false },
      ],
      loop: false,
      hold: 0,
    },
    skipped: [],
  });
  assert.equal((checkSequence({ start: {}, steps: [], loop: true }) as { sequence: { hold: number } }).sequence.hold, 2, 'loop 의 기본 hold');

  const base = { start: { folded: [], view: 'all' }, steps: [] as unknown[] };
  assert.match(errorOf({ ...base, speed: 2 }), /unknown field "speed"/);
  assert.match(errorOf({ steps: [] }), /needs "start"/);
  assert.match(errorOf({ ...base, start: { folded: [], view: 'all', zoom: 2 } }), /start has an unknown field "zoom"/);
  assert.match(errorOf({ ...base, steps: [{ do: 'unfold', node: 'a', color: 'red' }] }), /steps\[0\] has an unknown field "color"/);
  assert.match(errorOf({ ...base, steps: [{ do: 'wait', seconds: 1, together: true }] }), /steps\[0\] has an unknown field "together"/);
  assert.match(errorOf({ ...base, steps: [{ do: 'jump', node: 'a' }] }), /steps\[0\]\.do must be "unfold", "fold", "view" or "wait"/);
  assert.match(errorOf({ ...base, steps: [{ do: 'unfold' }] }), /steps\[0\]\.node must be a node id/);
  assert.match(errorOf({ ...base, steps: [{ do: 'view' }] }), /steps\[0\] needs a "target"/);
  assert.match(errorOf({ ...base, steps: [{ do: 'view', target: { node: 'a', with: 'tree' } }] }), /steps\[0\]\.target\.with must be "node" or "branch"/);
  assert.match(errorOf({ ...base, steps: [{ do: 'view', target: { box: { x: 0, y: 0, w: 0, h: 5 } } }] }), /width and a height above 0/);
  assert.match(errorOf({ ...base, steps: [{ do: 'view', target: 'everything' }] }), /must be "all"/);
  assert.match(errorOf({ ...base, steps: [{ do: 'fold', node: 'a', ease: 'bounce' }] }), /ease must be one of linear, ease-in, ease-out, ease-in-out/);
  assert.match(errorOf({ ...base, steps: [{ do: 'fold', node: 'a', together: 'yes' }] }), /together must be true or false/);
  assert.match(errorOf({ ...base, loop: 'yes' }), /loop must be true or false/);
  assert.match(errorOf({ ...base, loop: true, hold: 61 }), /hold must be a number of seconds from 0 to 60/);
  assert.match(errorOf({ ...base, steps: [{ do: 'view', target: 'all' }, { do: 'unfold', node: 'a', together: true }, { do: 'view', target: { node: 'a' }, together: true }] }), /steps\[2\] moves the view together with steps\[0\]/);
  assert.match(errorOf('play everything'), /must be an object/);
});

test('checkSequence: 한도는 단계 200개, 전체 600초, 한 단계 0.05초에서 60초다', () => {
  const start = { folded: [], view: 'all' };
  assert.match(errorOf({ start, steps: [{ do: 'wait', seconds: 0.01 }] }), /steps\[0\]\.seconds must be a number of seconds from 0\.05 to 60 \(got 0\.01\)/);
  assert.match(errorOf({ start, steps: [{ do: 'unfold', node: 'a', seconds: 61 }] }), /from 0\.05 to 60 \(got 61\)/);
  assert.match(errorOf({ start, steps: [{ do: 'wait', seconds: Number.NaN }] }), /seconds must be a number/);
  assert.equal(checkSequence({ start, steps: [{ do: 'wait', seconds: 0.05 }, { do: 'wait', seconds: 60 }] }).ok, true, '양 끝은 받는다');
  assert.equal(checkSequence({ start, steps: Array.from({ length: 200 }, () => ({ do: 'wait', seconds: 0.05 })) }).ok, true);
  assert.match(errorOf({ start, steps: Array.from({ length: 201 }, () => ({ do: 'wait', seconds: 0.05 })) }), /201 steps; the limit is 200/);
  assert.equal(checkSequence({ start, steps: Array.from({ length: 10 }, () => ({ do: 'wait', seconds: 60 })) }).ok, true, '600초는 받는다');
  assert.match(errorOf({ start, steps: Array.from({ length: 11 }, () => ({ do: 'wait', seconds: 60 })) }), /lasts 660 seconds; the limit is 600 seconds/);
  assert.match(errorOf({ start, steps: Array.from({ length: 10 }, () => ({ do: 'wait', seconds: 60 })), loop: true, hold: 1 }), /lasts 601 seconds with hold/);
  // together 로 함께 시작하는 단계는 길이를 더하지 않는다
  assert.equal(checkSequence({ start, steps: Array.from({ length: 20 }, (_, i) => ({ do: 'unfold', node: 'a', seconds: 60, together: i % 2 === 1 })) }).ok, true);
});

test('checkSequence: world 를 주면 없는 노드를 가리키는 것은 거절하지 않고 건너뛸 것으로 적는다', () => {
  const r = checkSequence({ start: { folded: ['qq', 'a'], view: { node: 'gone' } }, steps: [{ do: 'unfold', node: 'a' }, { do: 'unfold', node: 'zz' }, { do: 'view', target: { node: 'zz', with: 'node' } }, { do: 'view', target: { box: { x: 0, y: 0, w: 10, h: 10 } } }] }, world());
  assert.equal(r.ok, true, JSON.stringify(r));
  const ok = r as Extract<typeof r, { ok: true }>;
  assert.deepEqual(ok.sequence.start, { folded: ['a'], view: 'all' });
  assert.deepEqual(ok.skipped, [{ step: 'start', node: 'qq' }, { step: 'start', node: 'gone' }, { step: 1, node: 'zz' }, { step: 2, node: 'zz' }]);
  // 때의 흐름에서도 건너뛴 단계는 시간을 쓰지 않는다
  const t = sequenceTimeline({ start: { folded: ['a'] }, steps: [{ do: 'unfold', node: 'zz' }, { do: 'unfold', node: 'a' }] }, world());
  assert.equal(t.ok, true);
  const tl = t as Extract<typeof t, { ok: true }>;
  assert.deepEqual(tl.steps.map((s) => [s.skipped, s.from, s.to]), [[true, 0, 0], [false, 0, 0.6]]);
  assert.equal(svgOf({ start: { folded: ['a'] }, steps: [{ do: 'unfold', node: 'zz' }] }).skipped.length, 1);
});

test('createRecording 과 sequenceFromRecording: 짧은 사이의 보는 곳 바꾸기는 하나로, 긴 쉼은 3초까지의 wait 로', () => {
  const rec = createRecording({ folded: ['a', 'b'], view: 'all' });
  rec.unfold(500, 'a');
  rec.view(1500, { x: 0, y: 0, w: 400, h: 200 });
  rec.view(1700, { x: 10, y: 0, w: 300, h: 150 });
  rec.view(2000, { x: 20.04, y: 5, w: 200, h: 100 });
  rec.fold(9000, 'b');
  rec.unfold(9100, 'b');
  rec.view(9600, { x: 0, y: 0, w: 100, h: 50 });
  rec.view(10101, { x: 1, y: 1, w: 100, h: 50 });
  const recording = rec.done();
  assert.equal(recording.events.length, 8);
  // done 은 복사본이다
  recording.events.length = 0;
  assert.equal(rec.done().events.length, 8);
  const r = sequenceFromRecording(rec.done());
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual((r as Extract<typeof r, { ok: true }>).sequence, {
    start: { folded: ['a', 'b'], view: 'all' },
    steps: [
      { do: 'unfold', node: 'a', seconds: 0.6, ease: 'ease-in-out', together: false },
      { do: 'wait', seconds: 0.4 },
      { do: 'view', target: { box: { x: 20, y: 5, w: 200, h: 100 } }, seconds: 0.9, ease: 'ease-in-out', together: false },
      { do: 'wait', seconds: 3 },
      { do: 'fold', node: 'b', seconds: 0.6, ease: 'ease-in-out', together: false },
      { do: 'unfold', node: 'b', seconds: 0.6, ease: 'ease-in-out', together: false },
      { do: 'view', target: { box: { x: 0, y: 0, w: 100, h: 50 } }, seconds: 0.9, ease: 'ease-in-out', together: false },
      { do: 'view', target: { box: { x: 1, y: 1, w: 100, h: 50 } }, seconds: 0.9, ease: 'ease-in-out', together: false },
    ],
    loop: false,
    hold: 0,
  });
  // 녹화의 모양이 틀리면 거절한다
  assert.match((sequenceFromRecording({ start: {}, events: [{ at: 0, do: 'zoom' }] }) as { error: string }).error, /events\[0\]\.do must be/);
  assert.match((sequenceFromRecording({ start: {}, events: [], extra: 1 }) as { error: string }).error, /unknown field "extra"/);
  assert.throws(() => createRecording({ folded: 'a' } as never), /folded must be a list/);
  assert.throws(() => rec.view(1, { x: 0, y: 0, w: -1, h: 1 }), /width and a height/);
});

test('sequenceTimeline: 단계마다의 시각과 그 뒤의 접힌 집합, 화면이 보는 네모. together 는 앞 단계와 함께 시작한다', () => {
  const t = sequenceTimeline({
    start: { folded: ['a', 'b'] },
    steps: [
      { do: 'view', target: { node: 'a' } },
      { do: 'unfold', node: 'a', together: true },
      { do: 'wait', seconds: 1 },
      { do: 'unfold', node: 'b' },
      { do: 'fold', node: 'a', seconds: 0.8, together: true },
    ],
  }, world());
  assert.equal(t.ok, true, JSON.stringify(t));
  const tl = t as Extract<typeof t, { ok: true }>;
  assert.deepEqual(tl.steps.map((s) => [s.index, s.do, s.from, s.to, s.folded]), [
    [0, 'view', 0, 0.9, ['a', 'b']],
    [1, 'unfold', 0, 0.6, ['b']],
    [2, 'wait', 0.9, 1.9, ['b']],
    // 함께 시작한 펴기와 접기는 한 움직임이고 가장 긴 길이를 쓴다
    [3, 'unfold', 1.9, 2.7, []],
    [4, 'fold', 1.9, 2.7, ['a']],
  ]);
  assert.deepEqual([tl.seconds, tl.cycle, tl.loop], [2.7, 2.7, false]);
  // 처음: a 와 b 를 접은 배치 전체(가로 0~260, 세로 0~100)
  assert.deepEqual(tl.start.folded, ['a', 'b']);
  // 묶음 1 뒤: 편 a 의 가지(가로 160~580, 세로 0~100)를 배율 600/420 으로 본다
  const v = tl.steps[0].view;
  near(v.w, 640 / (600 / 420), 0.01, '보는 넓이');
  near(v.x + v.w / 2, 370, 0.01, '보는 가운데 x');
  near(v.y + v.h / 2, 50, 0.01, '보는 가운데 y');
  // 마지막: a 를 접어 가지는 a 하나다. 배치가 바뀌어도 대상을 따라가고, 확대는 3배까지다
  const e = tl.steps[4].view;
  assert.deepEqual(e, tl.end.view);
  near(e.w, 640 / 3, 0.01, '마지막 넓이');
  near(e.x + e.w / 2, 210, 0.01, '마지막 가운데 x');
  near(e.y + e.h / 2, 20, 0.01, '마지막 가운데 y');
});

const ZOOM = {
  start: { folded: ['a1', 'b'], view: 'all' },
  steps: [
    { do: 'unfold', node: 'a1' },
    { do: 'wait', seconds: 0.5 },
    { do: 'view', target: { node: 'a11', with: 'node' }, seconds: 1 },
  ],
};

test('animatedSvg: 스크립트가 없고 코어의 checkSvg 를 지나며, 같은 입력이면 같은 글자다', () => {
  const a = svgOf(ZOOM);
  const b = svgOf(JSON.parse(JSON.stringify(ZOOM)));
  assert.equal(a.svg, b.svg);
  assert.deepEqual(checkSvg(a.svg), { width: 640, height: 360 });
  assert.equal(a.seconds, 2.1);
  assert.doesNotMatch(a.svg, /<script|\son[a-z]+=|javascript:/i);
  assert.match(a.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="640" height="360" viewBox="0 0 640 360">\n/);
  // 한 번 재생이면 끝난 뒤 멈춘다
  assert.match(a.svg, /dur="2\.1s" fill="freeze"/);
  assert.doesNotMatch(a.svg, /repeatCount/);
  // loop 면 되풀이하고 한 바퀴는 hold 를 더한 길이다
  const loop = svgOf({ ...ZOOM, loop: true, hold: 1.5 });
  assert.equal(loop.seconds, 3.6);
  assert.match(loop.svg, /dur="3\.6s" repeatCount="indefinite"/);
  assert.doesNotMatch(loop.svg, /fill="freeze"/);
  // 모듈이 만드는 클래스는 앞 글자가 붙고, 플러그인의 id 는 그대로 data- 속성에 든다
  for (const m of a.svg.matchAll(/class="([^"]+)"/g)) assert.match(m[1], /^aicsq-/);
  assert.match(a.svg, /<g class="aicsq-node" data-node="a11" transform="translate\(480 0\)">/);
});

test('animatedSvg: 한 번도 보이지 않는 노드와 선은 넣지 않고, 움직이지 않는 것에는 움직임을 적지 않는다', () => {
  const s = svgOf(ZOOM).svg;
  assert.doesNotMatch(s, /data-node="b1"/);
  assert.doesNotMatch(s, /data-edge="e-b1"/);
  for (const id of ['r', 'a', 'b', 'a1', 'a2', 'a11']) assert.match(s, new RegExp(`data-node="${id}"`));
  // 보는 곳만 옮기면 노드는 움직이지 않는다(화면의 묶음 둘만 움직인다)
  const still = svgOf({ start: { folded: ['b'] }, steps: [{ do: 'view', target: { node: 'a1' } }, { do: 'wait', seconds: 1 }, { do: 'view', target: 'all' }] }).svg;
  assert.equal([...still.matchAll(/<animateTransform/g)].length, 2);
  assert.equal([...still.matchAll(/<animate /g)].length, 0);
  // 단계가 없으면 움직임이 하나도 없는 그림이다
  const none = svgOf({ start: { folded: ['a'] }, steps: [] });
  assert.equal(none.seconds, 0);
  assert.doesNotMatch(none.svg, /<animate|<set/);
  assert.deepEqual(checkSvg(none.svg), { width: 640, height: 360 });
});

test('animatedSvg: 속성의 기본 값은 마지막 모습이고, 마지막에 보이지 않는 것은 display="none" 과 재생 동안의 <set> 이다', () => {
  const s = svgOf({ start: { folded: [] }, steps: [{ do: 'fold', node: 'b' }] }).svg;
  // b1 은 처음에 보이고 마지막에 b 안으로 들어간다
  const b1 = /<g class="aicsq-node" data-node="b1"[^>]*>[^\n]*/.exec(s)![0];
  assert.match(b1, /display="none"><set attributeName="display" to="inline"\/>/);
  assert.match(b1, /<animate attributeName="opacity" dur="0\.6s" fill="freeze" values="1;0" keyTimes="0;1" calcMode="spline" keySplines="0\.42 0 0\.58 1"\/>/);
  // b 는 마지막에 접혀 있어 접힘 표시가 보인다. 처음에는 투명이다
  assert.match(s, /<g class="aicsq-fold"><animate attributeName="opacity" [^>]*values="0;1"[^>]*\/><circle/);
  // 마지막에 보이는 것에는 opacity 속성이 없다(resvg 는 그림 밖의 opacity 묶음에서 멈춘다)
  assert.doesNotMatch(s, /<g [^>]*\sopacity="/);
});

test('animatedSvg: 코어가 PNG 로 그리면(움직임을 모른다) 다 펼친 마지막 모습이 나온다', async () => {
  const r = svgOf(ZOOM);
  const png = decodePng((await svgToPng(r.svg, { scale: 1 })).bytes);
  assert.deepEqual([png.width, png.height], [640, 360]);
  // 마지막에 a11(처음에는 접혀 숨어 있다)이 화면 가운데에 3배로 보인다
  assert.deepEqual(png.rgba(320, 180), [0x20, 0xb0, 0xb0, 255]);
  assert.deepEqual(png.rgba(180, 140), [0x20, 0xb0, 0xb0, 255], '3배면 a11 의 왼쪽 끝(170) 안이다');
  assert.deepEqual(png.rgba(100, 100), [255, 255, 255, 255], 'a11 밖은 배경이다');
  // 확대 없이 마지막에 편 것: a1 을 펴면 a11 이 a1 오른쪽에 보인다
  const t = sequenceTimeline({ start: { folded: ['a1', 'b'] }, steps: [{ do: 'unfold', node: 'a1' }] }, world());
  const v = (t as Extract<typeof t, { ok: true }>).end.view;
  const z = 640 / v.w;
  const at = (x: number, y: number) => [Math.round((x - v.x) * z), Math.round((y - v.y) * z)] as const;
  const png2 = decodePng((await svgToPng(svgOf({ start: { folded: ['a1', 'b'] }, steps: [{ do: 'unfold', node: 'a1' }] }).svg, { scale: 1 })).bytes);
  assert.deepEqual(png2.rgba(...at(530, 20)), [0x20, 0xb0, 0xb0, 255], 'a11 의 가운데');
  assert.deepEqual(png2.rgba(...at(370, 20)), [0xd0, 0xa0, 0x20, 255], 'a1 의 가운데');
  // 마지막에 접은 것: a 아래의 노드는 a 의 가운데로 들어가 있지만 그려지지 않아 a 의 색이 보인다
  const folded = { start: { folded: [] }, steps: [{ do: 'fold', node: 'a' }] };
  const t3 = sequenceTimeline(folded, world());
  const v3 = (t3 as Extract<typeof t3, { ok: true }>).end.view;
  const png3 = decodePng((await svgToPng(svgOf(folded).svg, { scale: 1 })).bytes);
  // 접은 배치에서 a 는 (160, 0) 의 100 x 40 이다
  const z3 = 640 / v3.w;
  assert.deepEqual(png3.rgba(Math.round((210 - v3.x) * z3), Math.round((20 - v3.y) * z3)), [0x30, 0xa0, 0x30, 255], 'a 의 가운데');
});

test('animatedSvg: 크게 확대할 때 화면의 대상이 화면 밖으로 튀지 않는다(사이 점을 찍어 곱으로 확대한다)', () => {
  // 노드 a11 안의 작은 네모(20 x 10)로 30배 확대한다. 이동과 배율을 따로 곧게 이으면 가운데쯤에서 대상이 화면 밖으로 나간다
  const target = { x: 540, y: 10, w: 20, h: 10 };
  const s = svgOf({ start: { folded: ['b'], view: 'all' }, steps: [{ do: 'view', target: { box: target }, seconds: 1, ease: 'linear' }] }).svg;
  const camera = /<g class="aicsq-camera" [^>]*><animateTransform [^>]*values="([^"]+)" keyTimes="([^"]+)"/.exec(s)!;
  const scale = /<g transform="scale\([^)]+\)"><animateTransform [^>]*values="([^"]+)" keyTimes="([^"]+)"/.exec(s)!;
  const tv = camera[1].split(';').map((v) => v.split(' ').map(Number));
  const tk = camera[2].split(';').map(Number);
  const sv = scale[1].split(';').map(Number);
  assert.deepEqual(scale[2].split(';').map(Number), tk, '옮김과 배율의 점이 같은 때에 있다');
  assert.ok(tk.length >= 8, `사이 점이 있다: ${tk.length}`);
  const cx = target.x + target.w / 2;
  const cy = target.y + target.h / 2;
  // 점에서뿐 아니라 점 사이(곧게 이은 값)에서도 본다
  for (let i = 0; i + 1 < tk.length; i += 1) {
    for (const f of [0, 0.25, 0.5, 0.75]) {
      const lerp = (a: number, b: number) => a + (b - a) * f;
      const sx = lerp(tv[i][0], tv[i + 1][0]) + lerp(sv[i], sv[i + 1]) * cx;
      const sy = lerp(tv[i][1], tv[i + 1][1]) + lerp(sv[i], sv[i + 1]) * cy;
      assert.ok(sx >= 0 && sx <= W && sy >= 0 && sy <= H, `${tk[i]}+${f}: 대상의 가운데가 화면 (${sx.toFixed(1)}, ${sy.toFixed(1)}) 에 있다`);
    }
  }
  near(sv[sv.length - 1], 30, 1e-4, '마지막 배율');
});

test('animatedSvg: 지킴 장치. 플러그인의 글에 스크립트나 이벤트 처리기가 있거나 선의 명령이 바뀌면 거절한다', () => {
  const d = draw();
  const bad = (patch: Partial<SequenceDraw>) => {
    const r = animatedSvg(ZOOM, world(), { ...d, ...patch });
    assert.equal(r.ok, false);
    return (r as { error: string }).error;
  };
  assert.match(bad({ item: (id) => (id === 'a' ? '<script>alert(1)</script>' : d.item(id)) }), /draw\.item\("a"\) returned a script/);
  assert.match(bad({ item: () => '<rect width="1" height="1" onclick="x()"/>' }), /returned a script, an embedded document or an event handler/);
  assert.match(bad({ edgeAttrs: () => 'stroke="red" onload="x()"' }), /draw\.edgeAttrs/);
  assert.match(bad({ defs: '<foreignObject></foreignObject>' }), /draw\.defs/);
  assert.match(bad({ background: 'red" onload="x' }), /draw\.background must be a color/);
  assert.match(bad({ edge: (a, b) => (b.x > 400 ? `M${a.x} ${a.y} L${b.x} ${b.y}` : `M${a.x} ${a.y} C0 0 0 0 ${b.x} ${b.y}`) }), /same path commands in every state/);
  // 틀린 world 는 거절 글로 돌려준다
  assert.match((animatedSvg(ZOOM, { ...world(), viewport: { width: 0, height: 10 } }, d) as { error: string }).error, /world\.viewport/);
  // 모양이 틀린 재생 순서는 그대로 거절한다
  assert.match((animatedSvg({ ...ZOOM, extra: true }, world(), d) as { error: string }).error, /unknown field "extra"/);
});

test('sequence.js 가 내보내는 이름이 sequence.d.ts 에 적은 것과 같다', async () => {
  const names = Object.keys(await import('./sequence.js')).sort();
  const declared = [...fs.readFileSync(path.join(here, 'sequence.d.ts'), 'utf8').matchAll(/^export (?:const|function) (\w+)/gm)].map((m) => m[1]).sort();
  assert.deepEqual(names, declared);
});

test('SEQUENCE_GUIDE: AI 에게 주는 영어 안내 글이 단계의 모양과 다듬을 때 지킬 것을 담는다', () => {
  assert.doesNotMatch(SEQUENCE_GUIDE, /[가-힣]/);
  for (const w of ['"unfold"', '"fold"', '"view"', '"wait"', '"together"', '"branch"', '"box"', '"loop"', '"hold"', '200 steps', '600 seconds', '0.4 to 1.2 seconds', 'opened and closed again']) assert.ok(SEQUENCE_GUIDE.includes(w), w);
});

// 큰 입력: 노드 300개(세 갈래 나무), 단계 100개. 처음에는 속이 있는 노드를 모두 접는다
const bigSequence = () => {
  const internal = Array.from({ length: 100 }, (_, i) => `n${i}`);
  const steps: unknown[] = [];
  for (let i = 0; steps.length < 100; i += 1) {
    steps.push({ do: 'unfold', node: internal[i] });
    if (i % 4 === 3) steps.push({ do: 'view', target: { node: internal[i], with: 'branch' }, together: true });
  }
  return { start: { folded: internal, view: 'all' }, steps };
};

test('animatedSvg: 노드 300개, 단계 100개의 결과 크기를 잰다', async () => {
  const w = lib.makeWorld(lib.bigNodes(300), 1280, 720);
  const r = svgOf(bigSequence(), w, lib.makeDraw({}));
  const bytes = Buffer.byteLength(r.svg);
  console.log(`      큰 입력의 결과: ${bytes} 바이트, ${r.seconds}초, 노드 ${[...r.svg.matchAll(/data-node=/g)].length}개, 움직임 요소 ${[...r.svg.matchAll(/<animate/g)].length}개`);
  assert.ok(bytes < 2_000_000, `${bytes} 바이트`);
  assert.deepEqual(checkSvg(r.svg), { width: 1280, height: 720 });
  // 마지막 화면 밖의 노드가 많아도 resvg 가 멈추지 않는다
  const png = await svgToPng(r.svg, { scale: 1 });
  assert.equal(png.width, 1280);
});

test('QuickJS(코어의 플러그인 실행기, 2초와 64MB 한도, Date 와 Math.random 없음)에서도 돌고 V8 과 같은 글자를 낸다', async () => {
  const text = fs.readFileSync(path.join(here, 'sequence.js'), 'utf8').replace(/\r\n/g, '\n');
  const a = text.indexOf('// sequence:begin');
  const b = text.indexOf('// sequence:end');
  assert.ok(a >= 0 && b > a, '표시가 있다');
  const body = text.slice(a, b);
  assert.doesNotMatch(body, /\bimport\b|\bexport\b|\bDate\b|Math\.random|setTimeout|document\.|window\./, '표시 사이는 혼자 돈다');
  const code = `${body}\n${WORLD_SRC}\nglobalThis.__aicPlugin = { renderOutput(state, req) {
    const v = req.view;
    const w = v.big ? makeWorld(bigNodes(300), 1280, 720) : makeWorld(SMALL, ${W}, ${H});
    return animatedSvg(v.sequence, w, makeDraw(v.big ? {} : COLORS));
  } };`;
  const runner = await PluginRunner.create();
  const plugin = makePlugin({ id: 'test.sequence', version: '0.0.1', logic: 'logic.js' } as Manifest, code);
  const run = (sequence: unknown, big: boolean) => runner.call(plugin, 'renderOutput', [{ records: {} }, { format: 'svg', revision: 'r1', view: { sequence, big } }]) as unknown as { ok: boolean; svg: string };
  const small = run(ZOOM, false);
  assert.equal(small.svg, svgOf(ZOOM).svg, '작은 입력: QuickJS 와 V8 이 같다');
  const started = performance.now();
  const big = run(bigSequence(), true);
  const ms = Math.round(performance.now() - started);
  console.log(`      QuickJS 에서 큰 입력: ${ms} ms`);
  assert.equal(big.svg, svgOf(bigSequence(), lib.makeWorld(lib.bigNodes(300), 1280, 720), lib.makeDraw({})).svg, '큰 입력: QuickJS 와 V8 이 같다');
});
