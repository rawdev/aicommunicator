// SVG 그림의 샘플, 조작, 거절, 영역 계산, path 읽기, 조각 읽기, 선택 설명, 출력(docs/ko/plugins/image-editing.md 10절, 11절).
// 조작과 읽기는 실제 코어 엔진과 격리 실행기(QuickJS)에 올려 돌린다. 한도를 낮춰 보는 조각 읽기는 같은 코드를 node 에서 바로 부른다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkDeterministic, type StateSnapshot } from '@aic/plugin-sdk';
import { pluginSnapshot } from '../../core/src/index.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { bigState } from './big.ts';
import { normalizePath, outline, placeFromMatrix, placeMatrix } from './geometry.ts';
import { svgPlugin, pluginDir } from './load.ts';
import type { ScreenData, SvgSelection } from './logic.ts';
import { buildModel } from './model.ts';
import { DETAIL_LIMIT, levelsTo, readScope } from './read.ts';
import { canonicalSample, SAMPLES } from './samples.ts';

const snap = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
// SDK 의 PluginLogic 밖 함수라 이름을 바꿔 부른다
const callExtra = (method: string, args: unknown[]) => runner.call(svgPlugin, method as 'describe', args as []) as any;
const content = async (w: World, id: string) => (await snap(w)).records[id]?.content as Record<string, any> | undefined;
const aiText = async (w: World, scope?: string | string[]) =>
  (await w.reads.readConcept(w.ai, scope === undefined ? null : Array.isArray(scope) ? { targets: scope } : { target: scope })).text.replace(/ \*/g, '');
const screen = async (w: World) => (await w.reads.readConcept(w.ai, null, null, { forScreen: true })).body as ScreenData;
const boxOf = async (w: World, id: string) => (await screen(w)).parts.find((p) => p.id === id)!.box!;
const close = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} 와 ${b} 가 다르다`);
const sameBox = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }, eps = 0.02) => {
  close(a.x, b.x, eps);
  close(a.y, b.y, eps);
  close(a.w, b.w, eps);
  close(a.h, b.h, eps);
};

async function blank(width = 100, height = 100) {
  const w = await world('sqlite::memory:', [svgPlugin]);
  const r = ok(await w.apply(w.ai, w.first, [{ op: 'canvas.start', as: '$c', input: { width, height, reason: '시험' } }]));
  return { w, canvas: r.ids.$c, rev: r.revision };
}

async function started(sample: string) {
  const w = await world('sqlite::memory:', [svgPlugin]);
  const r = ok(await w.apply(w.ai, w.first, [{ op: 'canvas.start', input: { sample, reason: '샘플을 써 보려고' } }]));
  return { w, rev: r.revision, result: r };
}

const add = async (w: World, input: Record<string, unknown>, as = '$a') => ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.add', as, input }])).ids[as];

test('manifest, describe, 계약의 나머지 함수', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
  const d = runner.call(svgPlugin, 'describe', []);
  assert.equal(d.id, manifest.id);
  assert.equal(d.version, manifest.version);
  assert.equal(manifest.id, 'aic.svg');
  assert.equal(manifest.dataVersion, 1);
  assert.equal(manifest.protocol, '0.1');
  assert.deepEqual(d.operations.map((o) => o.op), ['canvas.start', 'part.add', 'part.set', 'part.place', 'part.group', 'part.ungroup', 'part.order', 'part.remove', 'node.add', 'node.set', 'node.remove']);
  assert.ok(d.operations.every((o) => !o.op.startsWith('core.')));
  // 사람과 AI 가 읽는 글에는 줄표와 가운뎃점을 쓰지 않는다(영어 글에도 그대로 맞다). "단추", "좌표" 는 한국어 글이 남아 있을 때를 위한 것이다
  const prose = JSON.stringify({ d, about: manifest.about, examples: manifest.examples });
  assert.doesNotMatch(prose, /[—·]|단추|좌표/);
  assert.doesNotMatch(manifest.about, /part\.|node\.|canvas\.|pt\d|nd\d/, 'about 에는 조작 이름과 id 모양을 적지 않는다');
  assert.match(d.aiGuide, /use: goal/);
  // 무엇을 언제 읽는지(rawdev 2026-11-26, 코어 5952746): 내용은 글, 모양은 모양이 바뀐 뒤의 그림, 자세히는 view
  assert.match(d.aiGuide, /Read the content as text and check the look as a picture\./);
  assert.match(d.aiGuide, /You do not need the picture after changing only names or nodes/);
  assert.match(d.aiGuide, /Look only at the piece you changed with view, and look at the whole picture once at the end\./);
  assert.match(d.aiGuide, new RegExp(`up to ${DETAIL_LIMIT} parts are shown in detail`));
  // 안내는 영어지만, AI 가 작업에 적는 이름은 사람이 쓰는 말을 따른다
  assert.match(d.aiGuide, /Write the names of parts, groups and nodes in the language the person uses\. Do not switch them to English/);
  const w = await world('sqlite::memory:', [svgPlugin]);
  const s = await snap(w);
  assert.equal((runner.call(svgPlugin, 'prepareGeneration', [s, { targets: null }, 'text']) as { error?: string }).error, 'UNSUPPORTED_CAPABILITY');
  assert.deepEqual(runner.call(svgPlugin, 'interpretSelection', [s, { text: '머리', targets: [] }]), { candidates: [] });
  assert.deepEqual(runner.call(svgPlugin, 'initialize', [{}, { tempNames: [], stepIndex: 0 }]), []);
});

test('내장 샘플: digest, 부품 수, 이름과 묶음, 같은 검사를 지나 시작된다', async () => {
  assert.deepEqual(SAMPLES.map((s) => s.id), ['icon', 'scene']);
  for (const s of SAMPLES) {
    assert.equal(crypto.createHash('sha256').update(canonicalSample(s)).digest('hex'), s.digest, `${s.id}: 샘플을 바꿨으면 version 을 올리고 digest 를 새로 적는다`);
    assert.equal(new Set(s.parts.map((p) => p.key)).size, s.parts.length, `${s.id}: key 가 겹친다`);
  }
  const [icon, scene] = SAMPLES;
  assert.equal(icon.parts.length, 13);
  assert.ok(icon.parts.every((p) => p.name), '아이콘은 모든 부품에 이름이 있다');
  assert.deepEqual(icon.parts.filter((p) => p.group).map((p) => p.name), ['불꽃', '반짝임']);
  assert.equal(scene.parts.length, 52);
  assert.ok(scene.parts.every((p) => !p.name && !p.group && !p.parent), '복잡한 그림은 이름과 묶음이 없다');

  const { w, result } = await started('icon');
  assert.match(result.summary, /^Picture started \(cv1\): sample icon \(Rocket icon\) version 1, 64×64, 13 parts \(pt1 to pt13\)\. Reason: 샘플을 써 보려고\.$/);
  const cv = (await content(w, 'cv1'))!;
  assert.deepEqual(cv, { width: 64, height: 64, source: { sample: 'icon', version: '1', digest: icon.digest, title: 'Rocket icon' }, reason: '샘플을 써 보려고' });
  const view = await screen(w);
  const flame = view.parts.find((p) => p.name === '불꽃')!;
  assert.equal(flame.kind, 'group');
  assert.deepEqual(flame.children!.map((id) => view.parts.find((p) => p.id === id)!.name), ['바깥 불꽃', '안쪽 불꽃']);
  assert.deepEqual(view.parts.filter((p) => p.parent === null).map((p) => p.name), ['왼쪽 날개', '오른쪽 날개', '불꽃', '몸통', '창문 테두리', '창문', '창문 빛', '가운데 날개', '반짝임']);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  // 그림은 하나다
  const again = fail(await w.apply(w.ai, await w.latest(), [{ op: 'canvas.start', input: { sample: 'scene', reason: '다시' } }]), 'INVALID_STATE');
  assert.match(again.summary, /There is only one picture\. cv1 has already started from sample icon \(64×64\)/);

  const s2 = await started('scene');
  assert.equal((await screen(s2.w)).parts.length, 52);
});

test('canvas.start 거절: 이유가 없음, 없는 샘플, 빈 그림의 크기, 샘플과 크기를 함께 줌, 모르는 칸', async () => {
  const w = await world('sqlite::memory:', [svgPlugin]);
  const f = async (input: Record<string, unknown>, code = 'INVALID_INPUT') => fail(await w.apply(w.ai, w.first, [{ op: 'canvas.start', input }]), code).summary;
  assert.match(await f({ sample: 'icon' }), /Write a reason \(reason\)/);
  assert.match(await f({ sample: 'nope', reason: 'x' }, 'TARGET_NOT_FOUND'), /Available samples: icon, scene/);
  assert.match(await f({ width: 0, height: 10, reason: 'x' }), /a whole number from 1 to 4096/);
  assert.match(await f({ width: 10.5, height: 10, reason: 'x' }), /whole number/);
  assert.match(await f({ width: 5000, height: 10, reason: 'x' }), /4096/);
  assert.match(await f({ sample: 'icon', width: 10, height: 10, reason: 'x' }), /leave out width and height/);
  assert.match(await f({ size: 10, reason: 'x' }), /unknown fields: size\. Accepted fields: sample, width, height, reason/);
  // 그림이 없으면 다른 조작은 거절하고, 읽기는 샘플 목록과 시작 방법을 알린다
  fail(await w.apply(w.ai, w.first, [{ op: 'part.add', input: { shape: 'circle', cx: 1, cy: 1, r: 1, fill: '#000' } }]), 'INVALID_STATE');
  fail(await w.apply(w.ai, w.first, [{ op: 'node.add', input: { name: 'x', point: [1, 1] } }]), 'INVALID_STATE');
  const text = await aiText(w);
  assert.match(text, /no picture yet\. .*canvas\.start/);
  assert.match(text, /- icon \(Rocket icon\) version 1:/);
  assert.match(text, /- Empty picture: give width and height/);
  const json = await screen(w);
  assert.equal(json.canvas, null);
  assert.equal(json.svg, null);
  assert.equal(json.samples.length, 2);
  fail(await w.apply(w.ai, w.first, [{ op: 'nope.op', input: {} }]), 'INVALID_INPUT');
  const { w: w2 } = await blank(24, 24);
  assert.match(await aiText(w2), /Started from an empty picture/);
  assert.match(await aiText(w2), /down to level 1, the deepest level/);
  assert.match(await aiText(w2), /There are no parts yet\. Draw with part\.add/);
});

test('part.add: 도형 여섯 가지, 요약에 새 id, 위치와 묶음, 배치를 함께 준 도형', async () => {
  const { w } = await blank();
  const r = ok(
    await w.apply(w.ai, await w.latest(), [
      { op: 'part.add', as: '$r', input: { shape: 'rect', x: 10, y: 10, w: 20, h: 10, fill: '#F00', name: '상자' } },
      { op: 'part.add', as: '$c', input: { shape: 'circle', cx: 50, cy: 50, r: 5, fill: '#00ff00', stroke: '#000000', strokeWidth: 2 } },
      { op: 'part.add', as: '$e', input: { shape: 'ellipse', cx: 70, cy: 20, rx: 10, ry: 4, fill: '#0000ff80' } },
      { op: 'part.add', as: '$l', input: { shape: 'line', x1: 0, y1: 90, x2: 100, y2: 90, stroke: '#333' } },
      { op: 'part.add', as: '$p', input: { shape: 'polygon', points: '10,60 20,80 0,80', fill: '#123456', below: '$r' } },
      { op: 'part.add', as: '$d', input: { shape: 'path', d: 'm 60 60 l 10 0 l 0 10 z', fill: 'none', stroke: '#abc', rotate: 90 } },
    ]),
  );
  assert.deepEqual(Object.values(r.ids), ['pt1', 'pt2', 'pt3', 'pt4', 'pt5', 'pt6']);
  assert.match(r.summary, /^Part added \(pt1\): rectangle "상자", on top in the top level\. Part added \(pt2\): circle, on top in the top level\./);
  assert.match(r.summary, /Part added \(pt5\): polygon, in the top level, just below pt1\./);
  const rect = (await content(w, 'pt1'))!;
  assert.deepEqual(rect, { kind: 'shape', name: '상자', parent: null, order: rect.order, shape: 'rect', geo: { x: 10, y: 10, w: 20, h: 10, rx: 0 }, fill: '#f00', stroke: null, strokeWidth: 1, opacity: 1, place: { move: [0, 0], rotate: 0, scale: [1, 1], pivot: null } });
  assert.deepEqual((await content(w, 'pt4'))!.fill, null, '선에는 채움이 없다');
  assert.deepEqual((await content(w, 'pt5'))!.geo, { points: [[10, 60], [20, 80], [0, 80]] }, '글로 준 꼭짓점도 받는다');
  const d = (await content(w, 'pt6'))!;
  assert.equal(d.geo.d, 'M 60 60 L 70 60 L 70 70 Z', '상대 위치를 절대 위치로 다시 적는다');
  assert.deepEqual(d.place, { move: [0, 0], rotate: 90, scale: [1, 1], pivot: [65, 65] }, '돌리면 그 도형 영역의 가운데를 기준점으로 정해 적는다');
  // 그리는 차례: pt5 는 pt1 바로 아래다
  const view = await screen(w);
  assert.deepEqual(view.parts.map((p) => p.id), ['pt5', 'pt1', 'pt2', 'pt3', 'pt4', 'pt6']);
  // 묶음 안에 넣고 위치를 고른다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.group', as: '$g', input: { parts: ['pt2', 'pt3'], name: '둘' } }]));
  const inG = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.add', as: '$x', input: { shape: 'circle', cx: 5, cy: 5, r: 1, fill: '#000', parent: 'pt7', below: 'pt3' } }]));
  assert.match(inG.summary, /Part added \(pt8\): circle, in group pt7\(둘\), just below pt3/);
  assert.deepEqual((await screen(w)).parts.find((p) => p.id === 'pt7')!.children, ['pt2', 'pt8', 'pt3']);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('part.add 거절: 칸마다 모양을 보고 고치는 방법을 적는다', async () => {
  const { w, rev } = await blank();
  const f = async (input: Record<string, unknown>, code = 'INVALID_INPUT', as?: string) => fail(await w.apply(w.ai, rev, [{ op: 'part.add', ...(as ? { as } : {}), input }]), code).summary;
  assert.match(await f({ shape: 'text', x: 1 }), /shape must be one of rect, circle, .*\. Text \(text\) and arcs are not used yet/);
  assert.match(await f({ shape: 'circle', cx: 1, cy: 1, fill: '#000' }), /The circle shape needs r\. Its shape values: cx, cy, r/);
  assert.match(await f({ shape: 'circle', cx: 1, cy: 1, r: 0, fill: '#000' }), /The radius of a circle must be greater than 0/);
  assert.match(await f({ shape: 'circle', cx: '1', cy: 1, r: 2, fill: '#000' }), /cx of circle must be a number \(write it without quotes\)/);
  assert.match(await f({ shape: 'circle', cx: 1, cy: 1, r: 2, w: 3, fill: '#000' }), /unknown fields: w\. Accepted fields: shape, cx, cy, r, fill/);
  assert.match(await f({ shape: 'circle', cx: 1, cy: 1, r: 2, fill: 'red' }), /Color names \(like red\) are not accepted/);
  assert.match(await f({ shape: 'circle', cx: 1, cy: 1, r: 2 }), /Give at least one of fill \(fill color\) and stroke \(stroke color\)/);
  assert.match(await f({ shape: 'circle', cx: 1, cy: 1, r: 2, fill: 'none', stroke: null }), /the shape cannot be seen/);
  assert.match(await f({ shape: 'line', x1: 0, y1: 0, x2: 1, y2: 1, fill: '#000' }), /A line has no fill/);
  assert.match(await f({ shape: 'line', x1: 0, y1: 0, x2: 1, y2: 1 }), /A line needs a stroke color/);
  assert.match(await f({ shape: 'polygon', points: [[0, 0], [1, 1]], fill: '#000' }), /A polygon needs 3 to 200 corner points \(got 2\)/);
  assert.match(await f({ shape: 'polygon', points: Array.from({ length: 201 }, (_, i) => [i % 100, i]), fill: '#000' }), /3 to 200 corner points \(got 201\)/);
  assert.match(await f({ shape: 'path', d: 'M 0 0 A 5 5 0 0 1 10 10', fill: '#000' }), /Arcs \(A, a\) are not accepted yet\. Write the same shape with C \(cubic curve\) or Q \(quadratic curve\)/);
  assert.match(await f({ shape: 'path', d: 'M 0 0 L 10 10 X 3', fill: '#000' }), /a character that cannot be read: "X"/);
  assert.match(await f({ shape: 'path', d: 'L 10 10', fill: '#000' }), /starts with M \(start point\)/);
  assert.match(await f({ shape: 'path', d: 'M 0 0 C 1 2 3', fill: '#000' }), /The C command of a path needs numbers in groups of 6/);
  assert.match(await f({ shape: 'path', d: `M 0 0 ${'L 1 1 '.repeat(800)}`, fill: '#000' }), /longer than 4000 characters/);
  assert.match(await f({ shape: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#000', parent: 'pt99' }, 'TARGET_NOT_FOUND'), /Cannot find group \(parent\) pt99/);
  assert.match(await f({ shape: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#000', above: 'pt1', below: 'pt1' }), /Give only one of above and below/);
  assert.match(await f({ shape: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#000', scale: 0 }), /between 0\.01 and 100/);
  assert.match(await f({ shape: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#000', rotate: 400 }), /between -360 and 360/);
  assert.match(await f({ shape: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#000', x2: 3 }), /unknown fields: x2/);
  assert.match(await f({ shape: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#000', name: '$a' }, 'INVALID_INPUT', '$a'), /the same as a temporary name in this request, so it cannot be used as text/);
  assert.match(await f({ shape: 'rect', x: 1e6, y: 0, w: 1, h: 1, fill: '#000' }), /between -100000 and 100000/);
  // 도형 부품은 묶음이 될 수 없다
  const r = await add(w, { shape: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#000' });
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.add', input: { shape: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#000', parent: r } }]), 'INVALID_INPUT');
});

test('path 의 d: 소문자, H V S T, 이어진 숫자 쌍, Z 뒤의 상대 위치를 절대 위치의 정해진 모양으로 다시 적는다', () => {
  const n = (d: string) => (normalizePath(d) as { d: string }).d;
  assert.equal(n('M10,20L30,40'), 'M 10 20 L 30 40');
  assert.equal(n('m 10 20 30 40 5 5'), 'M 10 20 L 40 60 L 45 65', 'M 뒤의 숫자 쌍은 L 이고 상대 m 이면 상대 l 이다');
  assert.equal(n('M 0 0 h 10 v 5 H 0 V 0'), 'M 0 0 H 10 V 5 H 0 V 0');
  assert.equal(n('M 0 0 c 1 2 3 4 5 6 s 1 1 2 2'), 'M 0 0 C 1 2 3 4 5 6 S 6 7 7 8');
  assert.equal(n('M 0 0 q 5 5 10 0 t 10 0'), 'M 0 0 Q 5 5 10 0 T 20 0');
  assert.equal(n('M 10 10 l 5 0 z m 1 1 l 1 0'), 'M 10 10 L 15 10 Z M 11 11 L 12 11', 'Z 뒤의 상대 위치는 그 줄의 시작점에서 잰다');
  assert.equal(n('M.5.5L-1-1e1'), 'M 0.5 0.5 L -1 -10');
  assert.equal(n('M 0.12345 0 L 1 1'), 'M 0.123 0 L 1 1', '숫자는 소수 셋째 자리까지');
  assert.equal(n(n('m 1 1 l 2 2 c 1 1 2 2 3 3 z')), n('m 1 1 l 2 2 c 1 1 2 2 3 3 z'), '다시 적은 것을 또 적어도 같다');
  assert.match((normalizePath('M 0 0 a 1 1 0 0 0 2 2') as { problem: string }).problem, /Arcs/);
  assert.match((normalizePath('') as { problem: string }).problem, /text that is not empty/);
  assert.match((normalizePath('M 0 0 L') as { problem: string }).problem, /The L command of a path has no numbers after it/);
});

test('영역 계산: 배치(옮김, 돌림, 크기, 기준점)와 묶음의 배치, 선 굵기, 곡선을 점마다 적용한다', async () => {
  const { w } = await blank(200, 200);
  const r = await add(w, { shape: 'rect', x: 0, y: 0, w: 20, h: 10, fill: '#000' });
  sameBox(await boxOf(w, r), { x: 0, y: 0, w: 20, h: 10 });
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: r, rotate: 90 } }]));
  sameBox(await boxOf(w, r), { x: 5, y: -5, w: 10, h: 20 }, 0.02);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: r, rotate: 0, scale: 2, move: [100, 50] } }]));
  sameBox(await boxOf(w, r), { x: 90, y: 45, w: 40, h: 20 }, 0.02);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: r, scale: [1, 1], move: [0, 0], pivot: [0, 0], rotate: 0 } }]));
  sameBox(await boxOf(w, r), { x: 0, y: 0, w: 20, h: 10 });
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: r, scale: [-1, 1] } }]));
  sameBox(await boxOf(w, r), { x: -20, y: 0, w: 20, h: 10 }, 0.02);
  // 선 굵기의 반을 더한다
  const l = await add(w, { shape: 'line', x1: 10, y1: 100, x2: 50, y2: 100, stroke: '#000', strokeWidth: 4 }, '$l');
  sameBox(await boxOf(w, l), { x: 8, y: 98, w: 44, h: 4 });
  // 곡선의 영역은 구간마다 찍은 점으로 구한다(조절점까지 가지 않는다)
  const q = await add(w, { shape: 'path', d: 'M 0 150 Q 50 100 100 150', stroke: '#000', strokeWidth: 2 }, '$q');
  const qb = await boxOf(w, q);
  close(qb.y, 124, 0.6);
  close(qb.h, 27, 0.6);
  // 묶음의 배치는 안의 부품 모두에 적용된다
  const c = await add(w, { shape: 'circle', cx: 10, cy: 10, r: 5, fill: '#000' }, '$c');
  const g = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.group', as: '$g', input: { parts: [c], name: '원 묶음' } }])).ids.$g;
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: g, move: [100, 0], scale: 2 } }]));
  assert.deepEqual((await content(w, g))!.place, { move: [100, 0], rotate: 0, scale: [2, 2], pivot: [10, 10] });
  sameBox(await boxOf(w, c), { x: 100, y: 0, w: 20, h: 20 });
  sameBox(await boxOf(w, g), { x: 100, y: 0, w: 20, h: 20 });
  // 영역 계산은 화면 없이 논리가 하므로 AI 읽기에 나온다
  assert.match(await aiText(w, c), /Area it covers: x 100~120 y 0~20, 20×20 \(in the whole picture, with placement and stroke width\)\. Smallest piece that holds it whole: q\.2\.1\.1\n/);
  assert.match(await aiText(w, c), new RegExp(`Groups it is inside: \\(${g}\\) "원 묶음" group \\(nearest first\\)`));
});

test('part.place: 값은 정하는 값이라 두 번 보내도 같고, 기준점은 처음 정한 것을 그대로 쓴다', async () => {
  const { w } = await blank();
  const c = await add(w, { shape: 'rect', x: 10, y: 10, w: 10, h: 10, fill: '#000' });
  const once = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: c, rotate: 30, move: [5, 0] } }]));
  assert.match(once.summary, /pt1\(rectangle\) placement: move \(5, 0\), rotate 30 degrees, anchor point \(15, 15\)\./);
  const first = (await content(w, c))!.place;
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: c, rotate: 30, move: [5, 0] } }]));
  assert.deepEqual((await content(w, c))!.place, first, '같은 요청을 두 번 보내도 같다');
  // 도형을 고쳐도 기준점은 움직이지 않는다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.set', input: { part: c, w: 40 } }]));
  assert.deepEqual((await content(w, c))!.place.pivot, [15, 15]);
  // pivot 에 null 을 주면 지금 영역의 가운데로 다시 정한다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: c, pivot: null } }]));
  assert.deepEqual((await content(w, c))!.place.pivot, [30, 15]);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: c } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: c, move: [1] } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: 'pt9', move: [1, 1] } }]), 'TARGET_NOT_FOUND');
  // { x, y } 모양도 받는다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: c, move: { x: 2, y: 3 } } }]));
  assert.deepEqual((await content(w, c))!.place.move, [2, 3]);
});

test('part.set: 준 칸만 바꾸고, 도형 종류와 모르는 칸은 거절하며, 묶음은 이름과 불투명도만 바꾼다', async () => {
  const { w } = await started('icon');
  const view = await screen(w);
  const id = (name: string) => view.parts.find((p) => p.name === name)!.id;
  const win = id('창문');
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.set', input: { part: win, fill: '#E53935', r: 5 } }]));
  assert.match(r.summary, new RegExp(`${win}\\(창문, circle\\) changed: r 4\\.5 to 5, fill #81d4fa to #e53935\\.`));
  const c = (await content(w, win))!;
  assert.deepEqual(c.geo, { cx: 32, cy: 24, r: 5 });
  assert.equal(c.name, '창문');
  const same = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.set', input: { part: win, fill: '#e53935' } }]));
  assert.match(same.summary, /nothing changed/);
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.set', input: { part: win, shape: 'rect' } }]), 'INVALID_INPUT').summary, /The shape kind cannot change/);
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.set', input: { part: win, x: 3 } }]), 'INVALID_INPUT').summary, /unknown fields: x/);
  const flame = id('불꽃');
  const g = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.set', input: { part: flame, name: '로켓 불꽃', opacity: 0.5 } }]));
  assert.match(g.summary, /name "불꽃" to "로켓 불꽃", opacity 1 to 0\.5/);
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.set', input: { part: flame, fill: '#000' } }]), 'INVALID_INPUT').summary, /part\.set\(group\) has unknown fields: fill/);
  // 선의 색을 없애면 보이지 않으므로 거절한다
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.set', input: { part: id('반짝임 세로'), stroke: 'none' } }]), 'INVALID_INPUT');
});

test('part.group 과 part.ungroup: 묶음은 맨 위 부품 자리에 놓이고, 풀면 보이는 자리 그대로 묶음의 배치를 옮겨 적는다', async () => {
  const { w } = await blank(200, 200);
  const ids: string[] = [];
  for (let i = 0; i < 4; i += 1) ids.push(await add(w, { shape: 'rect', x: 10 * i, y: 10, w: 8, h: 8, fill: '#000' }, `$r${i}`));
  const [a, b, c, d] = ids;
  // a 와 c 를 묶으면 묶음은 c 의 자리(b 위, d 아래)에 놓인다
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.group', as: '$g', input: { parts: [c, a], name: '두 상자' } }]));
  const g = r.ids.$g;
  assert.match(r.summary, new RegExp(`Group made \\(${g}\\) "두 상자": ${a}, ${c}, in the top level`));
  assert.deepEqual((await screen(w)).parts.filter((p) => p.parent === null).map((p) => p.id), [b, g, d]);
  assert.deepEqual((await screen(w)).parts.find((p) => p.id === g)!.children, [a, c]);
  // 같은 곳에 있지 않은 부품은 묶지 않는다
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.group', input: { parts: [a, b] } }]), 'INVALID_INPUT').summary, /must be in the same place \(the same group or the top level\)/);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.group', input: { parts: [] } }]), 'INVALID_INPUT');
  // 묶음을 돌리고 키운 뒤 풀어도 그림에서 보이는 자리는 그대로다
  ok(await w.apply(w.ai, await w.latest(), [
    { op: 'part.place', input: { part: g, rotate: 30, scale: 1.5, move: [20, 5] } },
    { op: 'part.place', input: { part: c, rotate: -10 } },
    { op: 'part.set', input: { part: g, opacity: 0.5 } },
  ]));
  const before = await screen(w);
  const un = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.ungroup', input: { part: g } }]));
  assert.match(un.summary, new RegExp(`Group ungrouped and removed \\(${g}\\(두 상자, group\\)\\): the parts inside, ${a}, ${c}, now sit in the top level and look the same as before`));
  const after = await screen(w);
  for (const x of [a, c]) sameBox(after.parts.find((p) => p.id === x)!.box!, before.parts.find((p) => p.id === x)!.box!, 0.05);
  assert.deepEqual(after.parts.filter((p) => p.parent === null).map((p) => p.id), [b, a, c, d], '안의 부품이 묶음이 있던 자리에 차례대로 놓인다');
  assert.equal((await content(w, a))!.opacity, 0.5, '묶음의 불투명도를 곱해 옮긴다');
  assert.equal(await content(w, g), undefined);
  // 가로세로 다른 크기와 돌림이 섞이면 배치로 나타낼 수 없어 거절한다
  const g2 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.group', as: '$g2', input: { parts: [b] } }])).ids.$g2;
  ok(await w.apply(w.ai, await w.latest(), [
    { op: 'part.place', input: { part: g2, scale: [2, 1] } },
    { op: 'part.place', input: { part: b, rotate: 45 } },
  ]));
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.ungroup', input: { part: g2 } }]), 'INVALID_STATE').summary, /the shape would be skewed/);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.ungroup', input: { part: d } }]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('part.order 와 part.remove: 순서와 묶음을 바꾸어도 보이는 자리는 그대로이고, 순환은 막고, 묶음을 지우면 안도 지운다', async () => {
  const { w } = await blank(200, 200);
  const a = await add(w, { shape: 'circle', cx: 20, cy: 20, r: 5, fill: '#000' }, '$a');
  const b = await add(w, { shape: 'circle', cx: 60, cy: 20, r: 5, fill: '#000' }, '$b');
  const c = await add(w, { shape: 'circle', cx: 100, cy: 20, r: 5, fill: '#000' }, '$c');
  const top = (async () => (await screen(w)).parts.filter((p) => p.parent === null).map((p) => p.id));
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.order', input: { part: c, below: a } }]));
  assert.deepEqual(await top(), [c, a, b]);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.order', input: { part: c, above: b } }]));
  assert.deepEqual(await top(), [a, b, c]);
  const g = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.group', as: '$g', input: { parts: [a], name: '왼쪽' } }])).ids.$g;
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.place', input: { part: g, scale: 2, rotate: 20 } }]));
  const before = await boxOf(w, c);
  const moved = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.order', input: { part: c, parent: g } }]));
  assert.match(moved.summary, /The placement was rewritten so it looks the same in the picture/);
  sameBox(await boxOf(w, c), before, 0.05);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.order', input: { part: c, parent: null } }]));
  sameBox(await boxOf(w, c), before, 0.05);
  assert.deepEqual((await content(w, c))!.place.scale, [1, 1], '맨 위로 돌아오면 배치도 처음으로 돌아온다');
  // 자기 안으로는 옮기지 못한다
  const inner = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.group', as: '$h', input: { parts: [g], name: '바깥' } }])).ids.$h;
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.order', input: { part: inner, parent: g } }]), 'INVALID_INPUT').summary, /cannot move into it/);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.order', input: { part: c } }]), 'INVALID_INPUT');
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.order', input: { part: c, above: c } }]), 'INVALID_INPUT').summary, /cannot move above or below itself/);
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'part.order', input: { part: c, above: a, parent: null } }]), 'INVALID_INPUT').summary, /leave out parent or give the same group/);
  // 묶음을 지우면 안의 부품도 지운다
  const rm = ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.remove', input: { part: inner } }]));
  assert.match(rm.summary, /together with the 2 parts inside/);
  assert.deepEqual((await screen(w)).parts.map((p) => p.id), [b, c]);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('node: 영역, 점, 조각에 이름을 붙여 남기고 고치고 지운다. 그림 밖과 없는 조각은 거절한다', async () => {
  const { w } = await started('scene');
  const r = ok(
    await w.apply(w.ai, await w.latest(), [
      { op: 'node.add', as: '$eye', input: { name: '왼쪽 눈', region: { x: 230, y: 234, w: 20, h: 22 } } },
      { op: 'node.add', as: '$tip', input: { name: '꼬리 끝', use: 'label', point: [340, 250], note: '꼬리가 끝나는 곳' } },
      { op: 'node.add', as: '$head', input: { name: '머리를 키울 자리', use: 'goal', piece: 'q.1.4' } },
    ]),
  );
  assert.deepEqual(Object.values(r.ids), ['nd1', 'nd2', 'nd3']);
  assert.match(r.summary, /Node added \(nd1\) "왼쪽 눈" as a label, area x 230~250 y 234~256, 20×22\./);
  assert.match(r.summary, /Node added \(nd3\) "머리를 키울 자리" as a target shape, piece q\.1\.4\./);
  assert.deepEqual(await content(w, 'nd2'), { name: '꼬리 끝', use: 'label', at: { kind: 'point', x: 340, y: 250 }, note: '꼬리가 끝나는 곳' });
  const f = async (input: Record<string, unknown>) => fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input }]), 'INVALID_INPUT').summary;
  assert.match(await f({ name: 'x', region: { x: 500, y: 0, w: 20, h: 10 } }), /goes outside the picture \(0~512, 0~512\)/);
  assert.match(await f({ name: 'x', point: [600, 1] }), /point is outside the picture/);
  assert.match(await f({ name: 'x', piece: 'q.5' }), /has the wrong shape/);
  assert.match(await f({ name: 'x', piece: 'q.1.1.1.1.1.1.1' }), /the deepest level in this picture is 6/);
  assert.match(await f({ name: 'x', point: [1, 1], piece: 'q' }), /Give only one of region, point and piece/);
  assert.match(await f({ name: 'x' }), /Give the place to point to with one of/);
  assert.match(await f({ point: [1, 1] }), /A node needs a name \(name\)/);
  assert.match(await f({ name: 'x', point: [1, 1], use: 'todo' }), /use is label/);
  const set = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.set', input: { node: 'nd1', name: '오른쪽 눈', region: { x: 262, y: 234, w: 20, h: 22 } } }]));
  assert.match(set.summary, /Node nd1 changed: name "왼쪽 눈" to "오른쪽 눈", location area x 230~250 y 234~256, 20×22 to area x 262~282 y 234~256, 20×22\./);
  // 조각을 읽으면 걸친 node 가 함께 나오고, node 를 읽으면 그 곳을 조각처럼 읽은 것이 나온다
  assert.match(await aiText(w, 'q.2'), /2 nodes overlapping here:\n- \(nd1\) "오른쪽 눈" label, area x 262~282 y 234~256, 20×22\n- \(nd2\) "꼬리 끝" label, point \(340, 250\)\. Note: 꼬리가 끝나는 곳/);
  assert.match(await aiText(w, 'q.3'), /Nodes overlapping here: none/, '변만 닿은 조각 node(q.1.4)는 걸치지 않는다');
  const eye = await aiText(w, 'nd1');
  assert.match(eye, /Node \(nd1\) "오른쪽 눈" label, area x 262~282 y 234~256, 20×22/);
  assert.match(eye, /Area x 262~282 y 234~256, 20×22, read like a piece\. The smallest piece that holds this whole area is q\.2\.3\.3\.3\./);
  assert.match(eye, /\(pt42\) \[\w\] circle center \(271, 247\) radius 4, fill #212121/);
  const tip = await aiText(w, 'nd2');
  assert.match(tip, /Deepest piece that holds the point: q\.2\.3\.4\.3\.4\.3/);
  assert.match(tip, /Top part there: \(pt28\) path d="M 300 330 C 350 330 360 280 340 250"/);
  assert.match(await aiText(w, 'nd3'), /Piece q\.1\.4 \(level 2, deepest level 6\)/);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.remove', input: { node: 'nd3' } }]));
  assert.equal(await content(w, 'nd3'), undefined);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.remove', input: { node: 'pt1' } }]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('검사(validate): 그림은 하나, 묶음 순환, 없는 묶음, 부품 수 한도, 그림 없는 부품, 내용의 모양', () => {
  const base = bigState(20, 100);
  const v = (s: StateSnapshot, changed: string[]) => runner.call(svgPlugin, 'validate', [s, changed]) as Array<{ code: string; record: string; message: string }>;
  assert.deepEqual(v(base, Object.keys(base.records)), []);
  const clone = (): StateSnapshot => JSON.parse(JSON.stringify(base));
  const two = clone();
  two.records.cv2 = { ...two.records.cv1, id: 'cv2' };
  assert.deepEqual(v(two, ['cv2']).map((x) => x.code), ['second_canvas']);
  const cyc = clone();
  (cyc.records.pt1.content as any).parent = 'pt11';
  (cyc.records.pt11.content as any).parent = 'pt1';
  assert.ok(v(cyc, ['pt1', 'pt11']).some((x) => x.code === 'group_cycle'));
  const dangling = clone();
  delete dangling.records.pt11;
  assert.deepEqual(v(dangling, ['pt11']).map((x) => x.code), Array(9).fill('dangling_ref'), '지운 묶음 안의 부품이 남으면 막는다');
  const notGroup = clone();
  (notGroup.records.pt3.content as any).parent = 'pt2';
  assert.deepEqual(v(notGroup, ['pt3']).map((x) => x.code), ['wrong_ref_type']);
  const noCanvas = clone();
  delete noCanvas.records.cv1;
  assert.ok(v(noCanvas, ['cv1']).some((x) => x.code === 'no_canvas'));
  const bad = clone();
  (bad.records.pt2.content as any).geo.d = 'M 0 0 A 1 1 0 0 0 2 2';
  (bad.records.pt3.content as any).fill = 'red';
  (bad.records.pt4.content as any).place = { move: [0, 0], rotate: 30, scale: [1, 1], pivot: null };
  const codes = v(bad, ['pt2', 'pt3', 'pt4']);
  assert.deepEqual(codes.map((x) => x.record), ['pt2', 'pt3', 'pt4']);
  assert.ok(codes.every((x) => x.code === 'bad_part'));
  assert.match(codes[2].message, /needs an anchor point \(pivot\)/);
  const many = bigState(2001);
  assert.deepEqual(v(many, ['pt2001']).map((x) => x.code), ['too_many_parts']);
  assert.deepEqual(v(bigState(2000), ['pt2000']), []);
});

test('범위 없는 읽기: 개요, 맨 위 묶음과 node, 루트 조각. 부품이 한도 안이면 루트 하나로 다 읽힌다', async () => {
  const { w } = await started('icon');
  const text = await aiText(w);
  assert.match(text, /Picture \(cv1\): 64×64\. Started from sample icon \(Rocket icon\) version 1/);
  assert.match(text, /13 parts \(11 shapes, 2 groups\), 0 nodes\. Pieces go from q down to level 3, the deepest level/);
  assert.match(text, /2 top level groups \(listed from the bottom up\):\n- \(pt3\) "불꽃" 2 shapes, area x 25~39 y 46~54\.5\n- \(pt11\) "반짝임" 2 shapes/);
  assert.match(text, /Piece q \(root, the whole picture\)\. Level 0, deepest level 3\. Area x 0~64 y 0~64, 64×64\./);
  assert.match(text, /13 parts newly shown in detail/);
  assert.match(text, /- \(pt3\) \[c\] "불꽃" group, 2 parts inside \(2 shapes\)\. Area x 25~39 y 46~54\.5\n  - \(pt4\) \[d\] "바깥 불꽃" path d="M 25 46 Q 32 63 39 46 Z", fill #ff9800\./);
  assert.match(text, /Parts not shown in detail: none/);
  assert.match(text, /- q\.4 \(bottom right, x 32~64 y 32~64\): \d+ shapes, all shown in detail/);
  // 지도는 16줄, 줄마다 16칸이다
  const map = text.split('\n').slice(text.split('\n').findIndex((l) => l.startsWith('Letter map')) + 1).slice(0, 16);
  assert.ok(map.every((l) => /^[^\s]{16}$/.test(l)), map.join('\n'));
  assert.ok(map.join('').includes('f'), '몸통(f)이 지도에 보인다');
});

test('조각 읽기: 한도를 낮추면 큰 것부터 보이고, 나머지는 도형과 색으로 모아 있는 조각을 알리고, 내려가면 보인다', async () => {
  const { w } = await started('scene');
  const m = buildModel(await snap(w));
  const read = (target: string | null) => readScope(m, target === null ? null : { target }, { limit: 10 }).text;
  const root = read('q');
  assert.match(root, /10 parts newly shown in detail \(up to 10 at a time/);
  assert.match(root, /- \(pt1\) \[a\] rectangle x 0 y 400 width 512 height 112, fill #7cb342\. Area x 0~512 y 400~512\n/);
  assert.match(root, /42 parts not shown in detail, collected by shape and color/);
  assert.match(root, /- 3 circles \(fill #e53935\): around q\.1\.3/, '사과 셋은 한 조각 안에 있다');
  assert.match(root, /- 8 lines \(stroke #fdd835\): around q\.1/);
  assert.match(root, /- 6 lines \(stroke #424242\): across q\.1, q\.2, q\.3, q\.4/);
  assert.match(root, /- q\.1 \(top left, x 0~256 y 0~256\): 22 shapes, 19 of them not shown in detail yet/);
  const q1 = read('q.1');
  assert.match(q1, /Piece q\.1 \(level 1, deepest level 6\)\. Area x 0~256 y 0~256, 256×256\. It is the top left quarter of parent piece q, and on the parent's letter map it covers cells 1~8 across and 1~8 down\./);
  assert.match(q1, /3 parts already shown in detail in upper pieces \(listed briefly\. Read their values by part id\):\n- \(pt14\) \[d\] rectangle\n- \(pt15\) \[e\] circle\n- \(pt36\) \[j\] circle/);
  assert.match(q1, /- \(pt2\) \[k\] circle center \(70, 70\) radius 34/, '새로 보이는 부품은 위에서 쓰지 않은 글자를 받는다');
  assert.match(q1, /- \(pt16\) \[\w\] circle center \(38, 240\) radius 38, fill #388e3c\. Area x 0~76 y 202~278, continues outside the piece/);
  assert.match(q1, /- 3 circles \(fill #e53935\): around q\.1\.3/);
  const q13 = read('q.1.3');
  assert.match(q13, /\(pt18\) \[\w\] circle center \(58, 200\) radius 7, fill #e53935/, '사과는 q.1.3 으로 내려가면 보인다');
  // 같은 부품은 내려가도 같은 글자다
  const levels = levelsTo(m, 'q.1.3', 10);
  for (let i = 1; i < levels.length; i += 1) for (const [id, g] of levels[i - 1].glyphs) if (levels[i].glyphs.has(id)) assert.equal(levels[i].glyphs.get(id), g, id);
  const used = [...levels[2].glyphs.values()];
  assert.equal(new Set(used).size, used.length, '한 조각 안의 글자는 겹치지 않는다');
  // 지도: 자세히 보이지 않은 작은 부품은 +, 빈 곳은 .
  const map = (t: string) => t.split('\n').slice(t.split('\n').findIndex((l) => l.startsWith('Letter map')) + 1).slice(0, 16);
  assert.ok(map(root).join('').includes('+'));
  assert.ok(map(root).join('').includes('.'));
  assert.equal(map(root)[15], 'aaaaaaaaaaaaaaaa', '맨 아래 줄은 땅');
  // 자세히 보인 묶음의 안 부품은 묶음의 글자로 칠한다
  const { w: wi } = await started('icon');
  const mi = buildModel(await snap(wi));
  const tight = readScope(mi, null, { limit: 3 }).text;
  assert.match(tight, /3 parts newly shown in detail/);
  assert.match(tight, /- \d groups? \(\d shapes? inside\)/);
  // 가장 깊은 단계
  assert.match(read('q.1.1.1.1.1.1'), /This is the deepest level, so there are no lower pieces/);
});

test('부품 읽기와 범위 목록, 없는 범위의 거절', async () => {
  const { w } = await started('icon');
  const flame = await aiText(w, 'pt3');
  assert.match(flame, /Part \(pt3\) "불꽃": group, 2 parts inside \(2 shapes\)\./);
  assert.match(flame, /Placement: none/);
  assert.match(flame, /Groups it is inside: none \(top level\)/);
  assert.match(flame, /Drawing order: number 3 from the bottom among the 9 parts in the same place, and number 3 among the 13 parts in the whole picture/);
  assert.match(flame, /Smallest piece that holds it whole: q\n/, '가운데 세로선에 걸치면 루트다');
  assert.match(await aiText(w, 'pt9'), /Smallest piece that holds it whole: q\.1\.4\.2\n/, '창문 빛은 왼쪽 위 조각 안쪽 깊이 든다');
  assert.match(flame, /2 parts inside \(listed from the bottom up\):\n- \(pt4\) "바깥 불꽃" path/);
  const inner = await aiText(w, 'pt5');
  assert.match(inner, /Groups it is inside: \(pt3\) "불꽃" group \(nearest first\)/);
  const both = await aiText(w, ['pt3', 'q.2']);
  assert.match(both, /Part \(pt3\)[\s\S]*---[\s\S]*Piece q\.2 \(level 1/);
  const r = await w.reads.readConcept(w.ai, { targets: ['pt3', 'q.2'] });
  assert.match(r.scope, /read pt3, q\.2/);
  await assert.rejects(() => w.reads.readConcept(w.ai, { target: 'q.9' }), (e: { code: string; message: string }) => e.code === 'TARGET_NOT_FOUND' && /has the wrong shape/.test(e.message));
  await assert.rejects(() => w.reads.readConcept(w.ai, { target: 'q.1.1.1.1' }), (e: { code: string; message: string }) => e.code === 'TARGET_NOT_FOUND' && /the deepest level in this picture is 3/.test(e.message));
  await assert.rejects(() => w.reads.readConcept(w.ai, { target: 'zz9' }), (e: { code: string; message: string }) => e.code === 'TARGET_NOT_FOUND' && /piece ids \(q, q\.2\.3\), part ids \(pt3\) or node ids \(nd2\)/.test(e.message));
  // 내 변경이 아직 공통에 들지 않았으면 id 뒤에 * 를 붙인다
  const raw = (await w.reads.readConcept(w.ai, { target: 'pt3' })).text;
  assert.match(raw, /Part \(pt3\) \* "불꽃"/);
});

test('화면 데이터(json): 범위와 상관없이 그림 전체, 부품마다 영역과 조각, SVG 글에 부품 id', async () => {
  const { w } = await started('icon');
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '창문 둘레', region: { x: 24, y: 16, w: 16, h: 16 } } }]));
  const scoped = (await w.reads.readConcept(w.ai, { target: 'q.1' }, null, { forScreen: true })).body as ScreenData;
  const full = await screen(w);
  assert.deepEqual(scoped, full, '범위를 주어도 화면 데이터는 같다');
  assert.deepEqual(Object.keys(full), ['package', 'selectionFormat', 'canvas', 'svg', 'parts', 'nodes', 'samples', 'limits']);
  assert.deepEqual(full.package, { id: 'aic.svg', version: '0.3.0' });
  assert.equal(full.selectionFormat, 'aic.svg/selection-1');
  assert.deepEqual(full.canvas, { id: 'cv1', width: 64, height: 64, source: { sample: 'icon', version: '1', digest: SAMPLES[0].digest, title: 'Rocket icon' }, reason: '샘플을 써 보려고', depth: 3, minPieceSide: 8 });
  assert.equal(full.parts.length, 13);
  const body = full.parts.find((p) => p.name === '몸통')!;
  assert.deepEqual(Object.keys(body), ['id', 'kind', 'name', 'parent', 'order', 'z', 'depth', 'shape', 'geo', 'fill', 'stroke', 'strokeWidth', 'opacity', 'place', 'box', 'piece']);
  assert.equal(body.piece, 'q');
  for (const p of full.parts) assert.match(full.svg!, new RegExp(`id="${p.id}"`));
  assert.match(full.svg!, /<g id="pt3" data-name="불꽃">\n    <path id="pt4" data-name="바깥 불꽃" d="M 25 46 Q 32 63 39 46 Z" fill="#ff9800"\/>/);
  assert.deepEqual(full.nodes, [{ id: 'nd1', name: '창문 둘레', use: 'label', at: { kind: 'region', x: 24, y: 16, w: 16, h: 16 }, note: '' }]);
  assert.doesNotMatch(full.svg!, /nd1|창문 둘레/, 'SVG 글에는 node 를 넣지 않는다');
  assert.deepEqual(full.limits, { parts: 2000, d: 4000, points: 200, side: 4096, detail: 80, map: 16 });
});

const selection = (over: Partial<SvgSelection>): SvgSelection => ({ format: 'aic.svg/selection-1', rev: 'h2', kind: 'part', ...over });

test('선택 설명: 누른 부품의 지금 값과 감싼 묶음, 끈 영역에 걸친 부품과 덮는 조각, 점의 맨 위 부품, 지워진 부품', async () => {
  const { w } = await started('scene');
  ok(await w.apply(w.ai, await w.latest(), [
    { op: 'part.group', as: '$eyes', input: { parts: ['pt39', 'pt41'], name: '왼쪽 눈' } },
    { op: 'node.add', input: { name: '눈 근처', region: { x: 230, y: 230, w: 30, h: 30 } } },
  ]));
  const s = await snap(w);
  const part = callExtra('describeSelection', [s, { selection: selection({ part: 'pt41', groups: ['pt53'] }), redrawn: null, current: 'h3' }]);
  assert.deepEqual(part.targets, ['pt41', 'pt53']);
  assert.deepEqual(part.gone, []);
  assert.match(part.text, /Selected at revision h2\. It has changed since then \(now h3\)\. The values below are the current state\./);
  assert.match(part.text, /Part pointed at: \(pt41\) circle center \(241, 247\) radius 4, fill #212121\. Area x 237~245 y 243~251/);
  assert.match(part.text, /Smallest piece that holds this whole part: q\.1\.4\.4\.4\n/);
  assert.match(part.text, /Groups around it \(nearest first\): \(pt53\) "왼쪽 눈" group/);
  assert.match(part.text, /To change only this part, send operations to pt41 only\. To change the whole group, send them to the group id\./);
  assert.match(part.text, /Overlapping nodes: \(nd1\) "눈 근처" area/);

  const area = callExtra('describeSelection', [s, { selection: selection({ kind: 'area', area: { x: 228, y: 232, w: 24, h: 26 }, parts: ['pt39', 'pt41', 'pt99'], labels: { pt99: '옛 점' } }), redrawn: null }]);
  assert.match(area.text, /Area pointed at: x 228~252 y 232~258, 24×26\. Smallest piece that holds this whole area: q\n/, '가운데 가로선에 걸치면 루트다');
  assert.match(area.text, /\d+ shapes now overlapping this area \(2 fully inside\)/);
  assert.match(area.text, /- \(pt39\) ellipse .*, fully inside \(in group pt53\)/);
  assert.match(area.text, /Parts that overlapped at the time of selection but are gone now: \(pt99\) 옛 점 \(now removed\)/);
  assert.match(area.text, /Several parts overlap/);
  assert.deepEqual(area.gone, ['pt99']);
  assert.ok(area.targets.includes('pt41') && area.targets.includes('pt36'));

  const point = callExtra('describeSelection', [s, { selection: selection({ kind: 'point', point: { x: 241, y: 247 }, parts: ['pt41'] }), redrawn: null }]);
  assert.match(point.text, /Point pointed at: \(241, 247\)\. Deepest piece that holds the point: q\.1\.4\.4\.4\.4\.1/);
  assert.match(point.text, /Part drawn on top at that point now: \(pt41\) circle .* \(in group pt53\)/);
  assert.match(point.text, /Parts below it: \(pt39\) ellipse, \(pt36\) circle/);
  assert.deepEqual(point.targets, ['pt41']);
  const empty = callExtra('describeSelection', [s, { selection: selection({ kind: 'point', point: { x: 500, y: 200 } }), redrawn: null }]);
  assert.match(empty.text, /No part is drawn at that point now \(empty space\)/);

  // 함께 고른 부품 여럿: 걸친 것이 아니라 사람이 짚은 것이라 모두가 대상이다. 모두 담는 영역과 조각을 알리고, 지워진 것은 지워졌다고 적는다
  const many = callExtra('describeSelection', [s, { selection: selection({ kind: 'parts', parts: ['pt53', 'pt36', 'pt99', 'pt36'], labels: { pt99: '옛 점' } }), redrawn: null }]);
  assert.deepEqual(many.targets, ['pt53', 'pt36'], '같은 id 를 두 번 적어도 한 번만 넣는다');
  assert.deepEqual(many.gone, ['pt99']);
  assert.match(many.text, /3 parts pointed at together \(the person picked them one by one, in the order picked\):\n- \(pt53\) "왼쪽 눈" group, 2 parts inside.*\n- \(pt36\) circle center \(256, 250\) radius 46.*\n- \(pt99\) 옛 점 \(now removed\)\n/);
  assert.match(many.text, /Area that holds all these parts: x 210~302 y 204~296, 92×92\. Smallest piece that holds this whole area: q\n/);
  assert.match(many.text, /When the person says "these", send operations to these 2 only\. If a group was pointed at, send them to that group id, not to the parts inside it\./);
  assert.match(many.text, /Overlapping nodes: \(nd1\) "눈 근처"/);
  const allGone = callExtra('describeSelection', [s, { selection: selection({ kind: 'parts', parts: ['pt98', 'pt99'] }), redrawn: null }]);
  assert.deepEqual(allGone.targets, []);
  assert.match(allGone.text, /None of the parts pointed at exist now\./);

  // 지운 뒤에는 지워졌다고 적는다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'part.remove', input: { part: 'pt53' } }]));
  const after = callExtra('describeSelection', [await snap(w), { selection: selection({ part: 'pt41', groups: ['pt53'], labels: { pt41: '왼쪽 눈동자', pt53: '왼쪽 눈' } }), redrawn: null }]);
  assert.match(after.text, /Part pointed at: \(pt41\) 왼쪽 눈동자 \(now removed\)/);
  assert.match(after.text, /Group around it at the time of selection: \(pt53\) 왼쪽 눈 \(now removed\)/);
  assert.deepEqual(after.gone.sort(), ['pt41', 'pt53']);
  assert.deepEqual(after.targets, []);
  // 형식이 틀리면 거절한다
  for (const bad of [{ format: 'x' }, selection({ kind: 'area' }), selection({ kind: 'point', point: { x: 'a' } as never }), selection({ part: '' }), { ...selection({}), kind: 'line' }, selection({ groups: 'pt1' as never }), selection({ kind: 'parts' }), selection({ kind: 'parts', parts: [] }), selection({ kind: 'parts', parts: ['pt1', ''] })]) {
    assert.equal(callExtra('describeSelection', [s, { selection: bad, redrawn: null }]).error, 'INVALID_INPUT', JSON.stringify(bad));
  }
});

test('선택 설명: marks drawn with the mark pen, alone or with a selection, with the parts and nodes under them', async () => {
  const { w } = await started('scene');
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '눈 근처', region: { x: 230, y: 230, w: 30, h: 30 } } }]));
  const s = await snap(w);
  const before = JSON.stringify(callExtra('renderOutput', [s, { format: 'svg' }]));
  const ring = { n: 1, color: '#e03131', colorName: 'red', width: 2, kind: 'pen' as const, closed: true, points: [[230, 240], [252, 240], [252, 256], [230, 256]] as Array<[number, number]>, bbox: [230, 240, 22, 16] as [number, number, number, number], over: { parts: ['pt41', 'pt99'], nodes: ['nd1'] } };
  const line = { n: 2, color: '#1971c2', colorName: 'blue', width: 1.5, kind: 'polyline' as const, closed: false, points: [[10, 10], [20, 10]] as Array<[number, number]>, bbox: [10, 10, 10, 0] as [number, number, number, number] };
  const alone = callExtra('describeSelection', [s, { selection: selection({ kind: 'marks', marks: [ring, line] }), redrawn: null, current: 'h3' }]);
  assert.match(alone.text, /^Selected at revision h2\. It has changed since then \(now h3\)\. The person selected nothing in the picture and only drew marks \(picture 512×512\)\./);
  assert.match(alone.text, /The person drew 2 marks on the screen to show what they mean, numbered as on the screen\. A mark is the person's explanation, not part of the picture: it is not in the work, not in read_image and not in the saved SVG or PNG/);
  assert.match(alone.text, /- Mark 1: red \(#e03131\), a freehand line closed into a shape, width 2, bounding rectangle x 230~252 y 240~256 \(22×16\), points \[\[230,240\],\[252,240\],\[252,256\],\[230,256\]\]/);
  assert.match(alone.text, /Under mark 1: shapes drawn on top under it on the screen: \(pt41\) circle, \(pt99\) \(now removed\); nodes it touches: \(nd1\) "눈 근처" area/);
  assert.match(alone.text, /- Mark 2: blue \(#1971c2\), straight lines, width 1\.5/);
  assert.match(alone.text, /Under mark 2: (shapes whose area overlaps it \(estimate, top first\): |no shape overlaps it)/);
  assert.match(alone.text, /use the existing operations on the parts under it/);
  assert.ok(alone.targets.includes('pt41') && alone.targets.includes('nd1'));
  assert.deepEqual(alone.gone, ['pt99']);
  // with a selection: the selection first, then the marks
  const both = callExtra('describeSelection', [s, { selection: selection({ part: 'pt41', groups: [], marks: [{ ...line, n: 1 }] }), redrawn: null }]);
  assert.match(both.text, /Part pointed at: \(pt41\) circle[\s\S]*The person drew 1 mark on the screen[\s\S]*- Mark 1: blue/);
  assert.equal(both.targets[0], 'pt41');
  // wrong marks are refused
  for (const bad of [[], [{ ...line, color: 'blue' }], [{ ...line, points: [[1, 'x']] }], [{ ...line, closed: 'no' }], [{ ...line, over: { parts: [3] } }], Array.from({ length: 21 }, () => line)]) {
    assert.equal(callExtra('describeSelection', [s, { selection: selection({ kind: 'marks', marks: bad as never }), redrawn: null }]).error, 'INVALID_INPUT', JSON.stringify(bad).slice(0, 80));
  }
  assert.equal(callExtra('describeSelection', [s, { selection: selection({ kind: 'marks' }), redrawn: null }]).error, 'INVALID_INPUT');
  // marks are only words for the AI: the picture is the same
  assert.equal(JSON.stringify(callExtra('renderOutput', [s, { format: 'svg' }])), before);
});

test('출력: 지금 그림을 SVG 파일로 만든다. node 는 넣지 않고, 같은 상태면 같은 파일이다', async () => {
  const { w } = await started('icon');
  ok(await w.apply(w.ai, await w.latest(), [
    { op: 'part.place', input: { part: 'pt3', scale: [1, 1.5] } },
    { op: 'part.set', input: { part: 'pt1', name: '날개 <왼쪽> & "끝"' } },
    { op: 'node.add', input: { name: '불꽃 자리', use: 'goal', piece: 'q.3' } },
  ]));
  const s = await snap(w);
  const out = callExtra('renderOutput', [s, { format: 'svg', revision: 'h3' }]);
  assert.equal(out.ok, true);
  assert.equal(out.mediaType, 'image/svg+xml; charset=utf-8');
  assert.equal(out.fileName, 'icon.svg');
  assert.match(out.content, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="64" height="64" viewBox="0 0 64 64">\n {2}<!-- aic.svg 0.3.0; canvas cv1; sample icon@1; revision h3 -->\n/);
  assert.match(out.content, /<polygon id="pt1" data-name="날개 &lt;왼쪽&gt; &amp; &quot;끝&quot;" points="22,34 12,50 22,47" fill="#e64a19"\/>/);
  assert.match(out.content, /<g id="pt3" data-name="불꽃" transform="translate\(32 50\.25\) scale\(1 1\.5\) translate\(-32 -50\.25\)">/);
  assert.match(out.content, /<line id="pt12" data-name="반짝임 세로" x1="11" y1="9" x2="11" y2="17" stroke="#fbc02d" stroke-width="1\.5"\/>/);
  assert.match(out.content, /<rect id="pt10" data-name="가운데 날개" x="31" y="36" width="2" height="13" rx="1" fill="#bf360c"\/>/);
  assert.doesNotMatch(out.content, /nd1|불꽃 자리|<script|href|url\(/);
  assert.equal(out.content.replace(/\n {2}<!--.*-->/, ''), (await screen(w)).svg, '화면에 넣는 SVG 와 같은 함수에서 나온다');
  assert.deepEqual(out.basis, { canvas: 'cv1', source: { sample: 'icon', version: '1', digest: SAMPLES[0].digest, title: 'Rocket icon' }, revision: 'h3', parts: 13 });
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [s, { format: 'svg', revision: 'h3' }]), (v) => JSON.stringify(v)));
  assert.equal(callExtra('renderOutput', [s, { format: 'html' }]).error, 'UNSUPPORTED_CAPABILITY');
  const empty = await world('sqlite::memory:', [svgPlugin]);
  assert.equal(callExtra('renderOutput', [await snap(empty), { format: 'svg' }]).error, 'INVALID_STATE');
  // 빈 그림이면 파일 이름은 drawing.svg 다
  const { w: b } = await blank(10, 10);
  assert.equal(callExtra('renderOutput', [await snap(b), { format: 'svg' }]).fileName, 'drawing.svg');
});

test('참조와 이름: 묶음 안의 부품은 묶음을 가리키고, 코어 메모의 표시가 부품과 node 를 이름으로 찾는다', async () => {
  const { w } = await started('icon');
  const s = await snap(w);
  assert.deepEqual(runner.call(svgPlugin, 'extractRefs', [s.records.pt4]), [{ from: 'pt4', to: 'pt3', kind: 'parent' }]);
  assert.deepEqual(runner.call(svgPlugin, 'extractRefs', [s.records.pt1]), []);
  assert.deepEqual(runner.call(svgPlugin, 'extractRefs', [s.records.cv1]), []);
  assert.deepEqual(runner.call(svgPlugin, 'resolveTarget', [s, { id: 'pt3' }]), { found: true, label: 'part pt3(불꽃, group)' });
  assert.deepEqual(runner.call(svgPlugin, 'resolveTarget', [s, { id: 'cv1' }]), { found: true, label: 'picture cv1' });
  assert.deepEqual(runner.call(svgPlugin, 'resolveTarget', [s, { id: 'pt99' }]), { found: false });
  // 같은 요청에서 만든 묶음에 바로 부품을 더할 수 있다
  const r = ok(await w.apply(w.ai, await w.latest(), [
    { op: 'part.add', as: '$a', input: { shape: 'circle', cx: 50, cy: 50, r: 2, fill: '#fff' } },
    { op: 'part.add', as: '$b', input: { shape: 'circle', cx: 54, cy: 50, r: 2, fill: '#fff' } },
    { op: 'part.group', as: '$stars', input: { parts: ['$a', '$b'], name: '별' } },
    { op: 'part.add', input: { shape: 'circle', cx: 58, cy: 50, r: 2, fill: '#fff', parent: '$stars' } },
  ]));
  assert.match(r.summary, /Group made \(pt16\) "별": pt14, pt15, in the top level/);
  assert.deepEqual((await screen(w)).parts.find((p) => p.id === 'pt16')!.children, ['pt14', 'pt15', 'pt17']);
});

test('결정성: 같은 상태와 같은 조작이면 같은 결과다', async () => {
  const { w } = await started('scene');
  const s = await snap(w);
  assert.ok(checkDeterministic(() => runner.call(svgPlugin, 'project', [s, null, []]), (v) => JSON.stringify(v)));
  assert.ok(checkDeterministic(() => runner.call(svgPlugin, 'project', [s, { targets: ['q.2.3', 'pt28'] }, []]), (v) => JSON.stringify(v)));
  const step = { op: 'part.place', input: { part: 'pt36', scale: 1.2, rotate: 15 } };
  assert.ok(checkDeterministic(() => runner.call(svgPlugin, 'plan', [s, step, { tempNames: [], stepIndex: 0 }]), (v) => JSON.stringify(v)));
  // 행렬을 배치로 되돌리면 같은 배치다
  const place = { move: [3, -2] as [number, number], rotate: 25, scale: [1.5, 1.5] as [number, number], pivot: [10, 4] as [number, number] };
  assert.deepEqual(placeFromMatrix(placeMatrix(place, place.pivot), place.pivot, place.pivot), place);
  assert.equal(outline('circle', { cx: 0, cy: 0, r: 1 })[0].pts.length, 32);
});

test('2초 한도: 부품 2,000개 그림의 읽기와 검사가 격리 실행기의 한도 안에서 끝난다', (t) => {
  const s = bigState(2000);
  const time = (f: () => unknown) => {
    const at = performance.now();
    f();
    return Math.round(performance.now() - at);
  };
  // 한도를 넘으면 runner.call 이 RESOURCE_LIMIT 로 던진다
  const root = time(() => runner.call(svgPlugin, 'project', [s, null, []]));
  const piece = time(() => runner.call(svgPlugin, 'project', [s, { target: 'q.2.3.1' }, []]));
  const valid = time(() => assert.deepEqual(runner.call(svgPlugin, 'validate', [s, Object.keys(s.records)]), []));
  const plan = time(() => runner.call(svgPlugin, 'plan', [s, { op: 'part.add', input: { shape: 'circle', cx: 10, cy: 10, r: 5, fill: '#000' } }, { tempNames: [], stepIndex: 0 }]));
  t.diagnostic(`부품 2000개: project(범위 없음) ${root}ms, project(q.2.3.1) ${piece}ms, validate(전부) ${valid}ms, plan(part.add) ${plan}ms`);
  const r = runner.call(svgPlugin, 'project', [s, null, []]) as { text: string };
  assert.match(r.text, /80 parts newly shown in detail \(up to 80 at a time/);
});
