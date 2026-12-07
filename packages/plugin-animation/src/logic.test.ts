// 애니메이션의 샘플, 조작, 거절, 어느 순간의 값, 읽기, 선택 설명, 출력(docs/ko/plugins/animation.md).
// 조작과 읽기는 실제 코어 엔진과 격리 실행기(QuickJS)에 올려 돌린다. 계산만 보는 것은 같은 코드를 node 에서 바로 부른다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkDeterministic, orderBetween, type StateSnapshot } from '@aic/plugin-sdk';
import type { RecordValue } from '@aic/protocol';
import { AicError, pluginSnapshot } from '../../core/src/index.ts';
import { ConceptScreens, pluginViews } from '../../core/src/concept/concept.ts';
import { svgToPng } from '../../core/src/render/png.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { decodePng } from '../../../tests/fixtures/png-decode.ts';
import { IDENTITY, placeMatrix } from './geometry.ts';
import { animationPlugin, pluginDir } from './load.ts';
import type { AnimationSelection, ScreenData } from './logic.ts';
import { buildModel, frameAt } from './model.ts';
import { MO_BEZIER, MO_EASES, MO_PROPS, moEase, moMatrix, moMix, moStateAt, moValueAt } from './motion.js';
import { SAMPLES } from './samples.ts';
import { movingSvg, stillSvg } from './svg.ts';

const snapOf = (w: World, who = w.ai): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, who.participant)));
// SDK 의 PluginLogic 밖 함수라 이름을 바꿔 부른다
const callExtra = (method: string, args: unknown[]) => runner.call(animationPlugin, method as 'describe', args as []) as any;
const content = async (w: World, id: string) => (await snapOf(w)).records[id]?.content as Record<string, any> | undefined;
const aiText = async (w: World, scope?: string | string[]) =>
  (await w.reads.readConcept(w.ai, scope === undefined ? null : Array.isArray(scope) ? { targets: scope } : { target: scope })).text.replace(/ \*/g, '');
const screen = async (w: World) => (await w.reads.readConcept(w.ai, null, null, { forScreen: true })).body as ScreenData;
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} 와 ${b} 가 다르다`);
const send = async (w: World, steps: Array<{ op: string; as?: string; input: Record<string, unknown> }>) => w.apply(w.ai, await w.latest(), steps);

async function blank(extra: Record<string, unknown> = {}) {
  const w = await world('sqlite::memory:', [animationPlugin]);
  const r = ok(await w.apply(w.ai, w.first, [{ op: 'canvas.start', as: '$c', input: { width: 100, height: 100, reason: '시험', ...extra } }]));
  return { w, canvas: r.ids.$c };
}

/** 내장 샘플 "튀는 공" 으로 시작한다. pt1 바닥, pt2 그림자, pt3 공(묶음), pt4 공 몸통, pt5 공 빛이고 kf1 부터 kf16, mk1 부터 mk4 다. */
async function bounce() {
  const w = await world('sqlite::memory:', [animationPlugin]);
  const r = ok(await w.apply(w.ai, w.first, [{ op: 'canvas.start', input: { sample: 'bounce', reason: '샘플을 써 보려고' } }]));
  return { w, result: r };
}

const describe = async (w: World, sel: Partial<AnimationSelection>, current?: string) => {
  const rev = await w.latest();
  return callExtra('describeSelection', [await snapOf(w), { selection: { format: 'aic.animation/selection-1', rev, at: 0, ...sel }, redrawn: null, current: current ?? rev }]) as { text: string; targets: string[]; gone: string[]; error?: string; summary?: string };
};

test('manifest, describe, 계약의 나머지 함수', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
  const d = runner.call(animationPlugin, 'describe', []);
  assert.equal(d.id, manifest.id);
  assert.equal(d.version, manifest.version);
  assert.equal(manifest.id, 'aic.animation');
  assert.equal(manifest.dataVersion, 1);
  assert.equal(manifest.protocol, '0.1');
  assert.deepEqual(d.operations.map((o) => o.op), [
    'canvas.start', 'canvas.set', 'part.add', 'part.set', 'part.place', 'part.group', 'part.ungroup', 'part.order', 'part.remove',
    'key.set', 'key.update', 'key.shift', 'key.remove', 'mark.add', 'mark.set', 'mark.remove',
  ]);
  assert.ok(d.operations.every((o) => !o.op.startsWith('core.')));
  // 사람과 AI 가 읽는 글에는 줄표와 가운뎃점, "단추", "좌표" 를 쓰지 않는다
  const prose = JSON.stringify({ d, about: manifest.about, examples: manifest.examples });
  assert.doesNotMatch(prose, /[—·]|단추|좌표/);
  assert.doesNotMatch(manifest.about, /part\.|key\.|mark\.|canvas\.|pt\d|kf\d/, 'about 에는 조작 이름과 id 모양을 적지 않는다');
  assert.match(d.aiGuide, /read_selection/);
  assert.match(d.aiGuide, /t=0\.6/);
  const w = await world('sqlite::memory:', [animationPlugin]);
  const s = await snapOf(w);
  assert.equal((runner.call(animationPlugin, 'prepareGeneration', [s, { targets: null }, 'text']) as { error?: string }).error, 'UNSUPPORTED_CAPABILITY');
  assert.deepEqual(runner.call(animationPlugin, 'interpretSelection', [s, { text: '공', targets: [] }]), { candidates: [] });
  assert.deepEqual(runner.call(animationPlugin, 'initialize', [{}, { tempNames: [], stepIndex: 0 }]), []);
  assert.match(await aiText(w), /no picture yet[\s\S]*bounce \(튀는 공\)[\s\S]*Empty picture: give width and height/);
});

test('describe 의 예는 그대로 보내면 성공한다', async () => {
  const d = runner.call(animationPlugin, 'describe', []);
  const { w } = await blank({ duration: 2 });
  // 예가 가리키는 id(pt3, pt4, pt5, pt7, kf2)가 있게 부품을 먼저 만든다
  const parts = Array.from({ length: 7 }, (_, i) => ({ op: 'part.add', input: { shape: 'rect', x: 10 * i, y: 10, w: 8, h: 8, fill: '#336699' } }));
  ok(await send(w, parts));
  ok(await send(w, [{ op: 'key.set', input: { part: 'pt1', at: 0, move: [0, 0] } }, { op: 'key.set', input: { part: 'pt1', at: 1, move: [5, 0] } }]));
  for (const o of d.operations) {
    if (!o.example || o.op === 'canvas.start') continue;
    const r = await send(w, o.example as never);
    assert.equal(r.ok, true, `${o.op} 의 예: ${JSON.stringify(r)}`);
  }
});

test('내장 샘플: 같은 검사를 지나 시작되고, 부품과 키프레임과 이름표가 record 가 된다', async () => {
  assert.deepEqual(SAMPLES.map((s) => s.id), ['bounce']);
  const { w, result } = await bounce();
  assert.match(result.summary, /sample bounce \(튀는 공\) version 1, 160×120, length 1\.2s, 5 parts \(pt1 to pt5\), 16 keyframes, 4 marks/);
  const s = await snapOf(w);
  const types = Object.values(s.records).filter((r) => r.type !== 'instance').reduce<Record<string, number>>((n, r) => ({ ...n, [r.type]: (n[r.type] ?? 0) + 1 }), {});
  assert.deepEqual(types, { canvas: 1, part: 5, key: 16, mark: 4 });
  assert.deepEqual(s.records.cv1.content, { width: 160, height: 120, duration: 1.2, loop: true, source: { sample: 'bounce', version: '1', title: '튀는 공' }, reason: '샘플을 써 보려고' });
  assert.deepEqual(s.records.kf2.content, { part: 'pt3', prop: 'move', t: 0.6, value: [0, -60], ease: 'ease-in' });
  assert.deepEqual((s.records.pt3.content as any).place, { ...IDENTITY, pivot: [80, 100] });
  const text = await aiText(w);
  assert.match(text, /Animation picture \(cv1\): 160×120, length 1\.2s, starts over when it ends\. 5 parts \(shapes 4, groups 1\), 16 keyframes, 4 marks\./);
  assert.match(text, /- \(mk1\) "바닥에 닿음" 0s\n- \(mk2\) "올라감" 0s~0\.6s\n- \(mk3\) "가장 높은 곳" 0\.6s\n- \(mk4\) "내려옴" 0\.6s~1\.2s/);
  assert.match(text, /- \(pt3\) "공" group, 2 parts, pivot \(80, 100\), 7 keyframes \(move, scale\)\n {2}- \(pt4\) "공 몸통" circle cx 80 cy 86 r 14, fill #e53935, 3 keyframes \(fill\)/);
  assert.match(text, /- \(pt3\) "공" group\n {2}- move: \(kf1\) 0s \(0, 0\) \[ease-out\] \(kf2\) 0\.6s \(0, -60\) \[ease-in\] \(kf3\) 1\.2s \(0, 0\)\n {2}- scale: \(kf4\) 0s width 1\.2 height 0\.8 \[ease-out\] \(kf5\) 0\.15s 1 \[linear\] \(kf6\) 1\.05s 1 \[ease-in\] \(kf7\) 1\.2s width 1\.2 height 0\.8/);
  // 다시 시작하지 못한다
  assert.match(fail(await send(w, [{ op: 'canvas.start', input: { sample: 'bounce', reason: '다시' } }]), 'INVALID_STATE').summary, /There is only one picture/);
});

test('그리기 조작은 SVG 그림과 같은 입력을 받는다', async () => {
  const { w } = await blank();
  const r = ok(await send(w, [
    { op: 'part.add', as: '$머리', input: { shape: 'circle', cx: 32, cy: 20, r: 10, fill: '#ffcc80', name: '머리' } },
    { op: 'part.add', as: '$입', input: { shape: 'path', d: 'M 27 23 q 5 4 10 0', stroke: '#5d4037', strokeWidth: 1.5, name: '입', above: '$머리' } },
    { op: 'part.group', as: '$얼굴', input: { parts: ['$머리', '$입'], name: '얼굴' } },
    { op: 'part.place', input: { part: '$얼굴', scale: 1.2, pivot: [32, 30] } },
  ]));
  assert.deepEqual(r.ids, { $머리: 'pt1', $입: 'pt2', $얼굴: 'pt3' });
  assert.equal((await content(w, 'pt2'))!.geo.d, 'M 27 23 Q 32 27 37 23', 'path 는 절대 위치로 다시 적는다');
  assert.deepEqual((await content(w, 'pt3'))!.place, { move: [0, 0], rotate: 0, scale: [1.2, 1.2], pivot: [32, 30] });
  assert.equal((await content(w, 'pt1'))!.parent, 'pt3');
  assert.match(fail(await send(w, [{ op: 'part.add', input: { shape: 'path', d: 'M 0 0 A 5 5 0 0 1 10 10', stroke: '#000' } }]), 'INVALID_INPUT').summary, /Arcs/);
  assert.match(fail(await send(w, [{ op: 'part.add', input: { shape: 'rect', x: 0, y: 0, w: 5, h: 5, fill: 'red' } }]), 'INVALID_INPUT').summary, /Color names/);
  assert.match(fail(await send(w, [{ op: 'part.add', input: { shape: 'rect', x: 0, y: 0, w: 5, h: 5, fill: '#fff', color: '#000' } }]), 'INVALID_INPUT').summary, /does not know: color/);
  ok(await send(w, [{ op: 'part.ungroup', input: { part: 'pt3' } }]));
  assert.deepEqual((await content(w, 'pt1'))!.place.scale, [1.2, 1.2], '묶음의 배치를 안의 부품에 옮겨 적는다');
});

test('key.set: 준 속성마다 키프레임을 만들고, 같은 시각이면 고치며, 돌림과 크기에는 기준점을 정한다', async () => {
  const { w } = await blank({ duration: 2 });
  ok(await send(w, [{ op: 'part.add', input: { shape: 'rect', x: 10, y: 20, w: 20, h: 10, fill: '#336699', name: '팔' } }]));
  const r = ok(await send(w, [{ op: 'key.set', as: '$k', input: { part: 'pt1', at: 0.5, move: [5, 0], rotate: 30, ease: 'ease-out' } }]));
  assert.deepEqual(r.created, ['kf1', 'kf2']);
  assert.equal(r.ids.$k, 'kf1', 'as 는 첫 키프레임의 이름이다');
  assert.match(r.summary, /Keyframe of pt1 \(팔, rectangle\) at 0\.5s: move \(5, 0\) \(kf1\), rotate 30° \(kf2\), ease-out until the next keyframe\. Set the pivot to the center of the part's area \(20, 25\)\./);
  assert.deepEqual(await content(w, 'kf2'), { part: 'pt1', prop: 'rotate', t: 0.5, value: 30, ease: 'ease-out' });
  assert.deepEqual((await content(w, 'pt1'))!.place.pivot, [20, 25]);
  // 같은 시각이면 고친다. ease 를 빼면 있던 것을 지킨다
  const again = ok(await send(w, [{ op: 'key.set', input: { part: 'pt1', at: 0.5, rotate: 45 } }]));
  assert.deepEqual(again.created, []);
  assert.deepEqual(await content(w, 'kf2'), { part: 'pt1', prop: 'rotate', t: 0.5, value: 45, ease: 'ease-out' });
  // 새 키프레임의 ease 는 linear, 크기는 숫자 하나면 가로세로가 같다. 천분의 일 초까지 둔다
  ok(await send(w, [{ op: 'key.set', input: { part: 'pt1', at: 1.23456, scale: 2, opacity: 0.5, fill: '#F00' } }]));
  assert.deepEqual(await content(w, 'kf3'), { part: 'pt1', prop: 'scale', t: 1.235, value: [2, 2], ease: 'linear' });
  assert.deepEqual((await content(w, 'kf5'))!.value, '#ff0000', '색은 #rrggbb 로 적는다');
  // 같은 요청에서 만든 부품을 가리킨다
  const both = ok(await send(w, [
    { op: 'part.add', as: '$b', input: { shape: 'circle', cx: 50, cy: 50, r: 5, fill: '#000000' } },
    { op: 'key.set', input: { part: '$b', at: 0, move: [0, 0] } },
    { op: 'key.set', input: { part: '$b', at: 0, move: [1, 1] } },
  ]));
  assert.equal(both.created.length, 2, '같은 요청의 앞 조작이 만든 키프레임을 뒤 조작이 고친다');
  assert.deepEqual((await content(w, both.created[1]))!, { part: 'pt2', prop: 'move', t: 0, value: [1, 1], ease: 'linear' });

  const bad = async (input: Record<string, unknown>, code: string, re: RegExp) => assert.match(fail(await send(w, [{ op: 'key.set', input }]), code).summary, re);
  await bad({ part: 'pt1', at: 2.5, move: [0, 0] }, 'INVALID_INPUT', /between 0 and the picture length 2s[\s\S]*canvas\.set/);
  await bad({ part: 'pt1', at: '1', move: [0, 0] }, 'INVALID_INPUT', /a number of seconds/);
  await bad({ part: 'pt1', at: 1 }, 'INVALID_INPUT', /Give at least one value for that moment/);
  await bad({ part: 'pt1', at: 1, rotate: 30, ease: 'bounce' }, 'INVALID_INPUT', /ease is one of linear\(steady\)/);
  await bad({ part: 'pt1', at: 1, fill: '#ff000080' }, 'INVALID_INPUT', /a color with transparency/);
  await bad({ part: 'pt1', at: 1, fill: 'none' }, 'INVALID_INPUT', /does not take none/);
  await bad({ part: 'pt1', at: 1, stroke: '#000' }, 'INVALID_INPUT', /has no stroke color/);
  await bad({ part: 'pt9', at: 1, move: [0, 0] }, 'TARGET_NOT_FOUND', /pt9/);
  await bad({ part: 'pt1', at: 1, turn: 30 }, 'INVALID_INPUT', /does not know: turn/);
  ok(await send(w, [{ op: 'part.group', input: { parts: ['pt1'], name: '묶음' } }]));
  await bad({ part: 'pt3', at: 1, fill: '#000' }, 'INVALID_INPUT', /is a group, so it has no color/);
});

test('key.update, key.shift, key.remove: 하나씩, 목록으로, 부품과 속성과 구간으로', async () => {
  const { w } = await bounce();
  const r = ok(await send(w, [{ op: 'key.update', input: { key: 'kf2', at: 0.7, value: [0, -50], ease: 'ease-in-out' } }]));
  assert.match(r.summary, /Changed keyframe kf2 \(pt3 move\): time 0\.6s to 0\.7s, value \(0, -60\) to \(0, -50\), ease ease-in to ease-in-out\./);
  assert.match(fail(await send(w, [{ op: 'key.update', input: { key: 'kf2', at: 1.2 } }]), 'INVALID_STATE').summary, /already has keyframe kf3 for move at 1\.2s/);
  assert.match(fail(await send(w, [{ op: 'key.update', input: { key: 'kf2', value: 3 } }]), 'INVALID_INPUT').summary, /move is two numbers like \[x, y\]/);
  // 부품의 한 속성의 구간을 함께 옮긴다
  ok(await send(w, [{ op: 'key.shift', input: { part: 'pt3', prop: 'scale', from: 0.1, to: 1.1, by: 0.05 } }]));
  assert.equal((await content(w, 'kf5'))!.t, 0.2);
  assert.equal((await content(w, 'kf6'))!.t, 1.1);
  assert.equal((await content(w, 'kf4'))!.t, 0, '구간 밖은 그대로다');
  assert.match(fail(await send(w, [{ op: 'key.shift', input: { keys: ['kf6'], by: 0.1 } }]), 'INVALID_STATE').summary, /lands on keyframe kf7/);
  assert.match(fail(await send(w, [{ op: 'key.shift', input: { part: 'pt3', by: 0.5 } }]), 'INVALID_INPUT').summary, /outside 0 to the length 1\.2s/);
  assert.match(fail(await send(w, [{ op: 'key.shift', input: { key: 'kf1', keys: ['kf2'], by: 0.1 } }]), 'INVALID_INPUT').summary, /Give key\.shift one of/);
  // 함께 옮기면 서로는 겹치지 않는다
  assert.match(fail(await send(w, [{ op: 'key.shift', input: { keys: ['kf8', 'kf9'], by: 0.6 } }]), 'INVALID_STATE').summary, /Moving kf9 to 1\.2s lands on keyframe kf10/);
  ok(await send(w, [{ op: 'key.remove', input: { key: 'kf10' } }, { op: 'key.shift', input: { keys: ['kf8', 'kf9'], by: 0.6 } }]));
  assert.deepEqual([(await content(w, 'kf8'))!.t, (await content(w, 'kf9'))!.t], [0.6, 1.2], 'kf8 은 kf9 가 있던 시각으로 가지만 함께 옮겨 겹치지 않는다');
  const removed = ok(await send(w, [{ op: 'key.remove', input: { part: 'pt2', prop: ['opacity'] } }]));
  assert.match(removed.summary, /Removed 3 keyframes: kf11 \(pt2 opacity 0s\), kf12 \(pt2 opacity 0\.6s\), kf13 \(pt2 opacity 1\.2s\)/);
  assert.equal(await content(w, 'kf11'), undefined);
  assert.match(fail(await send(w, [{ op: 'key.remove', input: { part: 'pt2', prop: 'opacity' } }]), 'TARGET_NOT_FOUND').summary, /has no keyframes in that range/);
  assert.match(fail(await send(w, [{ op: 'key.remove', input: { key: 'kf99' } }]), 'TARGET_NOT_FOUND').summary, /kf99/);
});

test('키프레임이 있는 속성은 part.place 와 part.set 으로 바꾸지 못하고, 부품을 지우면 키프레임도 지운다', async () => {
  const { w } = await bounce();
  assert.match(fail(await send(w, [{ op: 'part.place', input: { part: 'pt3', move: [5, 5] } }]), 'INVALID_STATE').summary, /pt3 has keyframes for move \(kf1, kf2, kf3\)[\s\S]*key\.set or key\.update[\s\S]*key\.remove/);
  assert.match(fail(await send(w, [{ op: 'part.set', input: { part: 'pt4', fill: '#00ff00' } }]), 'INVALID_STATE').summary, /pt4 has keyframes for fill \(kf14, kf15, kf16\)/);
  // 키프레임이 없는 속성과 기준점은 바꾼다
  ok(await send(w, [{ op: 'part.place', input: { part: 'pt3', rotate: 10, pivot: [80, 86] } }]));
  ok(await send(w, [{ op: 'part.set', input: { part: 'pt4', name: '몸통', r: 15 } }]));
  // 크기 키프레임이 있는 부품의 기준점은 비워지지 않고 가운데로 다시 정해진다
  ok(await send(w, [{ op: 'part.place', input: { part: 'pt3', pivot: null } }]));
  assert.ok(Array.isArray((await content(w, 'pt3'))!.place.pivot));
  assert.match(fail(await send(w, [{ op: 'part.ungroup', input: { part: 'pt3' } }]), 'INVALID_STATE').summary, /Group pt3 has keyframes[\s\S]*cannot be ungrouped/);
  assert.match(fail(await send(w, [{ op: 'canvas.set', input: { duration: 1 } }]), 'INVALID_STATE').summary, /7 keyframes or marks after it outside \(kf3, kf6, kf7, kf10, kf13, kf16, mk4\)/);
  ok(await send(w, [{ op: 'canvas.set', input: { duration: 3, loop: false } }]));
  assert.deepEqual([(await content(w, 'cv1'))!.duration, (await content(w, 'cv1'))!.loop], [3, false]);
  const r = ok(await send(w, [{ op: 'part.remove', input: { part: 'pt3' } }]));
  assert.match(r.summary, /Removed a part \(pt3 \(공, group\)\), with the 2 parts inside it, with its 10 keyframes\./);
  const s = await snapOf(w);
  assert.deepEqual(Object.values(s.records).filter((x) => x.type === 'key').map((x) => (x.content as any).part).filter((p) => p !== 'pt2'), []);
});

test('validate: 어긋난 상태를 까닭과 함께 막는다', async () => {
  const { w } = await bounce();
  const s = await snapOf(w);
  const check = (edit: (records: Record<string, RecordValue>) => string[]) => {
    const records = JSON.parse(JSON.stringify(s.records)) as Record<string, RecordValue>;
    const changed = edit(records);
    return (runner.call(animationPlugin, 'validate', [{ records }, changed]) as Array<{ code: string; message: string }>).map((v) => v.code);
  };
  assert.deepEqual(check(() => []), []);
  assert.deepEqual(check((r) => { delete r.pt2; return ['pt2']; }).slice(0, 1), ['dangling_ref'], '부품만 지우면 남은 키프레임이 막는다');
  assert.deepEqual(check((r) => { (r.kf1.content as any).t = 5; return ['kf1']; }), ['key_out_of_time']);
  assert.deepEqual(check((r) => { (r.kf2.content as any).t = 0; return ['kf2']; }), ['same_time_key']);
  assert.deepEqual(check((r) => { (r.pt3.content as any).place.pivot = null; return ['pt3']; }), ['no_pivot', 'no_pivot', 'no_pivot', 'no_pivot']);
  assert.deepEqual(check((r) => { (r.pt4.content as any).fill = null; (r.pt4.content as any).stroke = '#000000'; return ['pt4']; }), ['key_prop_mismatch', 'key_prop_mismatch', 'key_prop_mismatch']);
  assert.deepEqual(check((r) => { (r.kf14.content as any).value = 'red'; return ['kf14']; }), ['bad_key']);
  assert.deepEqual(check((r) => { (r.cv1.content as any).duration = 0.5; return ['cv1']; }).filter((c, i, a) => a.indexOf(c) === i), ['key_out_of_time', 'mark_out_of_time']);
  assert.deepEqual(check((r) => { (r.mk2.content as any).from = 1; return ['mk2']; }), ['bad_mark']);
});

test('이름표: 순간과 구간에 이름을 붙이고 고치고 지운다', async () => {
  const { w } = await blank({ duration: 2 });
  const r = ok(await send(w, [{ op: 'mark.add', as: '$m', input: { name: '손을 든다', from: 0.5, to: 1.5, note: '천천히' } }, { op: 'mark.add', input: { name: '끝', at: 2 } }]));
  assert.match(r.summary, /Added mark \(mk1\) "손을 든다" 0\.5s~1\.5s\. Added mark \(mk2\) "끝" 2s\./);
  ok(await send(w, [{ op: 'mark.set', input: { mark: 'mk1', to: 1 } }]));
  assert.deepEqual(await content(w, 'mk1'), { name: '손을 든다', from: 0.5, to: 1, note: '천천히' });
  ok(await send(w, [{ op: 'mark.set', input: { mark: 'mk1', at: 0.25, name: '시작' } }]));
  assert.deepEqual(await content(w, 'mk1'), { name: '시작', from: 0.25, to: 0.25, note: '천천히' });
  assert.match(fail(await send(w, [{ op: 'mark.add', input: { name: '거꾸로', from: 1, to: 0.5 } }]), 'INVALID_INPUT').summary, /from \(1\) is later than to \(0\.5\)/);
  assert.match(fail(await send(w, [{ op: 'mark.add', input: { name: '둘 다', at: 1, to: 2 } }]), 'INVALID_INPUT').summary, /Do not give at \(one moment\) together/);
  assert.match(fail(await send(w, [{ op: 'mark.add', input: { at: 1 } }]), 'INVALID_INPUT').summary, /A mark needs a name/);
  ok(await send(w, [{ op: 'mark.remove', input: { mark: 'mk2' } }]));
  assert.equal(await content(w, 'mk2'), undefined);
});

test('어느 순간의 값: 변하는 방식 다섯 가지, 첫 키프레임 앞과 마지막 뒤, 색과 여러 바퀴', () => {
  assert.deepEqual([...MO_EASES], ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'hold']);
  assert.deepEqual([...MO_PROPS], ['move', 'rotate', 'scale', 'opacity', 'fill', 'stroke']);
  // CSS 의 같은 이름과 같은 곡선이다(cubic-bezier 를 직접 푼 값과 견준다)
  close(moEase('linear', 0.3), 0.3);
  close(moEase('ease-in-out', 0.5), 0.5);
  close(moEase('ease-in', 0.5), 0.3153568, 1e-5);
  close(moEase('ease-out', 0.5), 0.6846432, 1e-5);
  close(moEase('ease-in', 0.25), 0.0934, 1e-3);
  assert.equal(moEase('hold', 0.999), 0);
  assert.equal(moEase('hold', 1), 1);
  for (const e of ['ease-in', 'ease-out', 'ease-in-out']) {
    let prev = 0;
    for (let i = 1; i <= 100; i += 1) {
      const v = moEase(e, i / 100);
      assert.ok(v >= prev && v <= 1, `${e} 는 늘기만 한다`);
      prev = v;
    }
    assert.equal(MO_BEZIER[e].length, 4);
  }
  const keys = [{ id: 'a', t: 1, value: 0, ease: 'linear' as const }, { id: 'b', t: 2, value: 720, ease: 'hold' as const }, { id: 'c', t: 3, value: 0, ease: 'linear' as const }];
  assert.equal(moValueAt('rotate', keys, 0), 0, '첫 키프레임 앞은 첫 값');
  assert.equal(moValueAt('rotate', keys, 1.5), 360, '여러 바퀴는 숫자대로 잇는다');
  assert.equal(moValueAt('rotate', keys, 2.9), 720, 'hold 는 다음 키프레임까지 그대로다');
  assert.equal(moValueAt('rotate', keys, 3), 0);
  assert.equal(moValueAt('rotate', keys, 9), 0, '마지막 뒤는 마지막 값');
  assert.equal(moValueAt('rotate', [], 1), undefined);
  assert.equal(moMix('fill', '#000000', '#ff8000', 0.5), '#804000');
  assert.equal(moMix('fill', '#f00', '#00f', 0.5), '#800080');
  assert.deepEqual(moMix('move', [0, 0], [10, -20], 0.25), [2.5, -5]);
  // 키프레임이 없는 속성은 부품에 적힌 값이고, 행렬은 SVG 그림의 배치 행렬과 같다
  const part = { place: { move: [3, 4] as [number, number], rotate: 30, scale: [2, 0.5] as [number, number], pivot: [10, 20] as [number, number] }, opacity: 0.5, fill: '#112233', stroke: null };
  const st = moStateAt(part, { rotate: keys }, 1.5);
  assert.deepEqual([st.move, st.rotate, st.scale, st.opacity, st.fill, st.stroke], [[3, 4], 360, [2, 0.5], 0.5, '#112233', null]);
  const m = moMatrix(moStateAt(part, undefined, 0));
  placeMatrix(part.place, part.place.pivot).forEach((v, i) => close(m[i], v, 1e-12));
});

test('한 순간의 그림: 묶음의 움직임이 안의 부품에 적용되고, 읽기와 화면 데이터가 같은 계산에서 나온다', async () => {
  const { w } = await bounce();
  const m = buildModel(await snapOf(w));
  const top = frameAt(m, 0.6);
  // 0.6초: 공 묶음이 60 올라가 있고 크기는 1 이다. 공 몸통(cx 80, cy 86, r 14)은 y 12~40 에 있다
  const body = top.get('pt4')!.box!;
  close(body.y, 12, 0.01);
  close(body.y + body.h, 40, 0.01);
  assert.equal(top.get('pt4')!.st.fill, '#ff7043');
  // 0초: 공이 기준점 (80, 100) 에서 가로 1.2 세로 0.8 로 눌려 있다
  const squashed = frameAt(m, 0).get('pt4')!.box!;
  close(squashed.w, 28 * 1.2, 0.05);
  close(squashed.y + squashed.h, 100, 0.01);
  // 그림자는 0.6초에 0.55 로 작아지고 흐려진다
  close(top.get('pt2')!.box!.w, 32 * 0.55, 0.05);
  close(top.get('pt2')!.st.opacity, 0.15);

  const text = await aiText(w, 't=0.6');
  assert.match(text, /The picture at 0\.6s \(length 1\.2s, picture 160×120\)\./);
  assert.match(text, /Marks over this moment: \(mk2\) "올라감" 0s~0\.6s, \(mk3\) "가장 높은 곳" 0\.6s, \(mk4\) "내려옴" 0\.6s~1\.2s/);
  assert.match(text, /- \(pt3\) "공" group: move \(0, -60\) \(keyframe kf2\), scale 1 \(between kf5 \(0\.15s\) and kf6 \(1\.05s\), linear\)/);
  assert.match(text, /- \(pt4\) "공 몸통" circle: fill #ff7043 \(keyframe kf15\)/);
  assert.match(text, / {2}- \(pt4\) "공 몸통" circle: x 66~94 y 12~40/);
  // 글자 지도: 공(c)은 위에, 그림자(b)와 바닥(a)은 아래에 있다
  const map = text.split('\n').filter((l) => /^[.a-z]{16}$/.test(l));
  assert.equal(map.length, 12);
  assert.ok(map.slice(1, 4).some((l) => l.includes('c')) && !map.slice(6).some((l) => l.includes('c')), map.join('\n'));
  assert.ok(map[10].includes('a'), map.join('\n'));
  assert.match(text, /a \(pt1\) "바닥" line\nb \(pt2\) "그림자" ellipse\nc \(pt3\) "공" group/);
  // 0초의 지도에서는 공이 바닥에 있다
  const low = (await aiText(w, 't=0')).split('\n').filter((l) => /^[.a-z]{16}$/.test(l));
  assert.ok(!low.slice(0, 5).some((l) => l.includes('c')) && low.slice(7, 10).some((l) => l.includes('c')), low.join('\n'));
  // 두 키프레임 사이의 값
  assert.match(await aiText(w, 't=0.3'), /move \(0, -41\.\d+\) \(between kf1 \(0s\) and kf2 \(0\.6s\), ease-out\)/);

  const data = await screen(w);
  assert.equal(data.canvas!.duration, 1.2);
  assert.equal(data.keys.length, 16);
  assert.deepEqual(data.keys[0], { id: 'kf8', part: 'pt2', prop: 'scale', t: 0, value: [1, 1], ease: 'ease-out' }, '그리는 차례, 속성, 시각의 차례다');
  assert.deepEqual(data.marks.map((x) => x.id), ['mk1', 'mk2', 'mk3', 'mk4']);
  assert.deepEqual(data.parts.find((p) => p.id === 'pt3')!.anchor, [80, 100]);
  assert.equal(data.svg, stillSvg(m, 0), '화면에 넣는 그림은 첫 순간이다');
  assert.match(data.svg!, /<g id="pt3" data-name="공" transform="translate\(80 100\) scale\(1\.2 0\.8\) translate\(-80 -100\)">/);
  assert.match(data.svg!, /<ellipse id="pt2" data-name="그림자" cx="80" cy="102" rx="16" ry="3\.5" fill="#5d4037" opacity="0\.45"\/>/);
});

test('읽기의 범위: 부품, 키프레임, 이름표, 여럿, 모르는 범위', async () => {
  const { w } = await bounce();
  const part = await aiText(w, 'pt3');
  assert.match(part, /\nPart \(pt3\) "공" group, 2 parts, pivot \(80, 100\), 7 keyframes \(move, scale\)\nArea it covers at the first moment \(0s\): x 6\d(\.\d)?~9\d(\.\d)? y 7\d(\.\d)?~100/);
  assert.match(part, /Properties without keyframes \(rotate, opacity\) always have the value written on the part\./);
  assert.match(part, /Parts inside \(from the bottom layer up\)\n- \(pt4\) "공 몸통"[\s\S]*\n- \(pt5\) "공 빛"/);
  assert.match(await aiText(w, 'pt5'), /Groups around it \(nearest first\): \(pt3\) "공" group[\s\S]*It has no keyframes\. It moves when a group around it moves\./);
  assert.ok((await aiText(w, 'kf2')).includes('\nKeyframe (kf2): move of (pt3) "공" group, 0.6s, value (0, -60), ease-in (slow start) until the next keyframe.\nJust before: (kf1) 0s (0, 0) [ease-out]\nJust after: (kf3) 1.2s (0, 0) [linear]\n'));
  assert.match(await aiText(w, 'kf1'), /There is no keyframe just before\. Before this time the value stays the same\./);
  const mark = await aiText(w, 'mk4');
  assert.match(mark, /\nMark \(mk4\) "내려옴" 0\.6s~1\.2s\nKeyframes in this time range\n- scale of \(pt2\) "그림자" ellipse: \(kf9\) 0\.6s 0\.55 \[ease-in\] \(kf10\) 1\.2s 1 \[linear\]/);
  assert.match(mark, /give scope t=0\.6 or t=1\.2\.\n/);
  const scoped = await w.reads.readConcept(w.ai, { targets: ['kf2', 'mk1'] });
  assert.match(scoped.text, /Keyframe \(kf2\)[\s\S]*\n\nMark \(mk1\)/);
  const bad = await w.reads.readConcept(w.ai, { target: 'q.1' }).then(() => null, (e: Error & { code?: string }) => e);
  assert.ok(bad && /Cannot find scope "q\.1"[\s\S]*t=0\.6/.test(bad.message), String(bad));
  const late = await w.reads.readConcept(w.ai, { target: 't=9' }).then(() => null, (e: Error) => e);
  assert.ok(late && /is not between 0 and the length 1\.2s/.test(late.message), String(late));
});

test('선택 설명: 대상과 구간, 속성, 한 순간, 시간을 고르지 않은 것', async () => {
  const { w } = await bounce();
  // "이 묶음의 0.3초에서 0.9초 사이의 옮김"
  const d = await describe(w, { at: 0.45, targets: [{ part: 'pt3', props: ['move'] }], time: { from: 0.3, to: 0.9 }, seen: ['kf2'] });
  assert.match(d.text, /^Basis when selected: h\d+\. Picture 160×120, length 1\.2s, loops\. Positions are in picture units and time is in seconds\.\nThe paused moment the person was looking at: 0\.45s\.\nSelected time: from 0\.3s to 0\.9s \(0\.6s long\)\. Overlapping marks: \(mk2\) "올라감" 0s~0\.6s, \(mk3\) "가장 높은 곳" 0\.6s, \(mk4\) "내려옴" 0\.6s~1\.2s\./);
  assert.match(d.text, /1 selected targets:\n- \(pt3\) "공" group\. Selected properties: move\n {2}- move: \(0, -41\.\d+\) at 0\.3s, \(0, -41\.\d+\) at 0\.9s\. Keyframes in the range: \(kf2\) 0\.6s \(0, -60\) \[ease-in\]\. Just before: \(kf1\) 0s \(0, 0\) \[ease-out\]\. Just after: \(kf3\) 1\.2s \(0, 0\) \[linear\]/);
  assert.doesNotMatch(d.text, /- scale:/, '고른 속성만 적는다');
  assert.match(d.text, /- Area it covers in the picture: x 66~94 y \d+(\.\d)?~\d+(\.\d)? at 0\.3s, x 66~94/);
  assert.match(d.text, /To change only the motion in this range, change the keyframes inside it with key\.update[\s\S]*\{ part: "pt3", at: 0\.6, move: \.\.\. \}[\s\S]*Do not touch keyframes outside the range\.$/);
  assert.deepEqual(d.targets, ['pt3', 'kf2']);
  assert.deepEqual(d.gone, []);

  // 한 순간, 속성을 고르지 않음: 키프레임이 있는 속성을 모두 적고 없는 속성은 한 줄로
  const moment = await describe(w, { at: 0.6, targets: [{ part: 'pt3' }], time: { from: 0.6, to: 0.6 } });
  assert.match(moment.text, /Selected time: the moment 0\.6s\./);
  assert.match(moment.text, /- \(pt3\) "공" group\. No property was selected \(the whole part\)\n {2}- move: \(0, -60\) at this moment \(keyframe kf2\)\n {2}- scale: 1 at this moment \(between kf5 \(0\.15s\) and kf6 \(1\.05s\), linear\)\n {2}- Properties without keyframes: rotate 0°, opacity 1/);
  assert.match(moment.text, /To change the value at this moment, send key\.set with at 0\.6/);

  // 시간을 고르지 않음: 보고 있던 순간의 값과 키프레임 전부. 여럿이면 모두가 대상이다
  const none = await describe(w, { at: 0.15, targets: [{ part: 'pt2', props: ['opacity', 'rotate'] }, { part: 'pt5' }] });
  assert.match(none.text, /No time was selected\. The values below are for the moment the person was looking at\./);
  assert.match(none.text, /2 selected targets \(the person picked them one by one\. All of them are targets\):/);
  assert.match(none.text, /- rotate: no keyframes\. Always 0° \(the value written on the part\)\. To make it move, write rotate for this part with key\.set/);
  assert.match(none.text, /- opacity: 0\.\d+ at the moment being looked at \(between kf11 \(0s\) and kf12 \(0\.6s\), ease-out\)\. All keyframes: \(kf11\) 0s 0\.45 \[ease-out\] \(kf12\) 0\.6s 0\.15 \[ease-in\] \(kf13\) 1\.2s 0\.45 \[linear\]/);
  assert.match(none.text, /- \(pt5\) "공 빛" ellipse, groups around it \(nearest first\) \(pt3\) "공" group\. No property was selected \(the whole part\)\n {2}- No keyframes\. Values written on the part: no placement, opacity 1\. It moves with the keyframes of the groups around it/);
  assert.deepEqual(none.targets, ['pt2', 'pt5']);

  // 재생 중에 보낸 것
  const playing = await describe(w, { at: 0.83, playing: true, targets: [{ part: 'pt3' }] });
  assert.match(playing.text, /The person sent this while it was playing\. The play position when sent was 0\.83s/);
  // 아무것도 고르지 않고 시간만
  const time = await describe(w, { at: 0, time: { from: 0, to: 0.6 }, mark: 'mk2' });
  assert.match(time.text, /Selected mark: \(mk2\) "올라감" 0s~0\.6s\nSelected time: from 0s to 0\.6s/);
  assert.match(time.text, /No part or keyframe was selected\. The person is talking about the whole picture at that time/);
  assert.deepEqual(time.targets, ['mk2']);
  assert.match((await describe(w, { at: 0.2 })).text, /Nothing was selected\. The person is talking about the whole picture at the moment they were looking at\./);
});

test('선택 설명: 키프레임, 그림 위의 위치, 지워진 것, 틀린 내용', async () => {
  const { w } = await bounce();
  const keys = await describe(w, { at: 0.6, keys: ['kf2', 'kf15'] });
  assert.match(keys.text, /2 selected keyframes \(the person picked them one by one\):\n- \(kf2\) move of \(pt3\) "공" group, 0\.6s, value \(0, -60\), ease-in until the next keyframe\. Just before: \(kf1\) 0s \(0, 0\) \[ease-out\]\. Just after: \(kf3\) 1\.2s \(0, 0\) \[linear\]\n- \(kf15\) fill of \(pt4\) "공 몸통" circle, 0\.6s, value #ff7043/);
  assert.match(keys.text, /Change the value, time or ease of these keyframes with key\.update/);
  assert.deepEqual(keys.targets, ['kf2', 'kf15']);

  // 점: 0.6초에는 공이 위에 있다. 같은 점이 0초에는 빈 곳이다
  const up = await describe(w, { at: 0.6, time: { from: 0.6, to: 0.6 }, point: { x: 80, y: 26 } });
  assert.match(up.text, /Pointed spot: \(80, 26\), in the picture at 0\.6s\.\nPart drawn on top at that spot at that moment: \(pt4\) "공 몸통" circle \(inside group pt3\)/);
  assert.deepEqual(up.targets, ['pt4']);
  const empty = await describe(w, { at: 0, point: { x: 80, y: 26 } });
  assert.match(empty.text, /Pointed spot: \(80, 26\), in the picture at 0s\.\nNothing is drawn at that spot at that moment \(empty space\)\. If the person says "move it here" or "up to here", this spot is where it should go\./);
  const area = await describe(w, { at: 0, area: { x: 60, y: 70, w: 40, h: 40 } });
  assert.match(area.text, /Pointed area: x 60~100 y 70~110, 40×40, in the picture at 0s\.\n4 shapes overlap this area at that moment \(from the bottom layer up\):\n- \(pt1\) "바닥" line/);
  assert.match(area.text, /Several parts overlap/);

  // 고른 뒤 지워진 것
  const before = await w.latest();
  ok(await send(w, [{ op: 'key.remove', input: { key: 'kf2' } }, { op: 'part.remove', input: { part: 'pt2' } }, { op: 'mark.remove', input: { mark: 'mk3' } }]));
  const snap = await snapOf(w);
  const gone = callExtra('describeSelection', [snap, {
    selection: { format: 'aic.animation/selection-1', rev: before, at: 0.6, targets: [{ part: 'pt2' }, { part: 'pt3', props: ['move'] }], time: { from: 0.6, to: 0.6 }, mark: 'mk3', seen: ['kf2', 'kf9'], labels: { pt2: '그림자 타원', kf2: 'pt3 옮김 0.6초', kf9: 'pt2 크기 0.6초', mk3: '가장 높은 곳' } },
    redrawn: null,
    current: await w.latest(),
  }]);
  assert.match(gone.text, /Things changed after that \(now h\d+\)\. The values below are computed again from the current state\./);
  assert.match(gone.text, /The selected mark \(mk3\) 가장 높은 곳 has since been removed\./);
  assert.match(gone.text, /- \(pt2\) 그림자 타원 \(since removed\)/);
  assert.match(gone.text, /- move: \(0, 0\) at this moment \(between kf1 \(0s\) and kf3 \(1\.2s\), ease-out\)/, '값은 지금 상태로 다시 계산한다');
  assert.match(gone.text, /Keyframes that were inside when selected but have since been removed: \(kf2\) pt3 옮김 0\.6초, \(kf9\) pt2 크기 0\.6초/);
  assert.deepEqual(gone.targets, ['pt3']);
  assert.deepEqual(gone.gone.sort(), ['kf2', 'kf9', 'mk3', 'pt2']);
  const lost = callExtra('describeSelection', [snap, { selection: { format: 'aic.animation/selection-1', rev: before, at: 0, keys: ['kf2'], labels: { kf2: 'pt3 옮김 0.6초' } }, redrawn: null }]);
  assert.match(lost.text, /- \(kf2\) pt3 옮김 0\.6초 \(since removed\)/);

  for (const [sel, re] of [
    [{ format: 'aic.svg/selection-1', rev: 'h1', at: 0 }, /format is not aic\.animation\/selection-1/],
    [{ format: 'aic.animation/selection-1', rev: 'h1' }, /the person was looking at/],
    [{ format: 'aic.animation/selection-1', rev: 'h1', at: 0, targets: [{ part: 'pt1', props: ['color'] }] }, /props in targets is a list of move, rotate/],
    [{ format: 'aic.animation/selection-1', rev: 'h1', at: 0, time: { from: 1, to: 0.5 } }, /from is not later than to/],
  ] as Array<[unknown, RegExp]>) {
    const r = callExtra('describeSelection', [snap, { selection: sel, redrawn: null }]);
    assert.equal(r.error, 'INVALID_INPUT');
    assert.match(r.summary, re);
  }
});

test('보기 조건: AI 가 read_image 에 time 을 주면 그 순간의 그림을 본다. 빼면 0초이고, 틀린 값은 전체를 내지 않고 거절한다', async () => {
  const { w } = await bounce();
  const s = await snapOf(w);
  const m = buildModel(s);
  // describe().views 에 밝힌 것을 코어가 읽는다
  const views = pluginViews(w.engine, animationPlugin);
  assert.deepEqual(views.map((v) => Object.keys(v.input)), [['time'], ['time', 'region'], ['time', 'part'], ['times'], ['mark']]);
  assert.deepEqual(views.map((v) => v.example), [{ time: 0.6 }, { time: 0.6, region: { x: 60, y: 10, w: 40, h: 40 } }, { time: 0.6, part: 'pt3' }, { times: [0, 0.3, 0.6, 0.9] }, { mark: 'mk1', part: 'pt3' }]);
  // times 와 mark 는 read_content 의 것이다. read_image 에 주면 그렇게 알려 준다
  const many = callExtra('renderOutput', [s, { format: 'svg', view: { times: [0, 0.6] } }]);
  assert.equal(many.error, 'INVALID_INPUT');
  assert.match(many.summary, /times and mark are for read_content/);

  // 논리: 그 순간의 SVG 를 낸다. 움직임(style, @keyframes)이 없는 그림이고 화면이 그 순간에 그리는 것과 같은 글이다
  const at = callExtra('renderOutput', [s, { format: 'svg', revision: 'h2', view: { time: 0.6 } }]);
  assert.equal(at.ok, true);
  assert.equal(at.fileName, 'bounce-0.6s.svg');
  assert.equal(at.content, stillSvg(m, 0.6));
  assert.doesNotMatch(at.content, /<style|@keyframes/);
  assert.equal(at.basis.time, 0.6);
  // 양끝의 시각도 받는다
  assert.equal(callExtra('renderOutput', [s, { format: 'svg', view: { time: 0 } }]).content, stillSvg(m, 0));
  assert.equal(callExtra('renderOutput', [s, { format: 'svg', view: { time: 1.2 } }]).content, stillSvg(m, 1.2));
  // 조건이 없으면 지금까지처럼 움직이는 SVG 다
  const whole = callExtra('renderOutput', [s, { format: 'svg', revision: 'h2' }]);
  for (const view of [null, {}]) assert.equal(callExtra('renderOutput', [s, { format: 'svg', revision: 'h2', view }]).content, whole.content);
  // 틀린 값은 무엇이 틀렸고 어떤 값이면 되는지를 적어 거절한다
  for (const [view, code, re] of [
    [{ time: '0.6' }, 'INVALID_INPUT', /time is a number of seconds \(for example 0\.6\)\. Got: "0\.6"/],
    [{ time: -0.1 }, 'INVALID_INPUT', /time is seconds from 0 to 1\.2 \(the length of this picture\)\. Got: -0\.1/],
    [{ time: 1.3 }, 'INVALID_INPUT', /the length of this picture\)\. Got: 1\.3/],
    ['0.6', 'INVALID_INPUT', /The view is an object like \{ "time": seconds \}/],
    [{ region: { x: 0, y: 0, w: 10 } }, 'INVALID_INPUT', /region is \{ x, y, w, h \} in picture units, four numbers/],
    [{ region: { x: 0, y: 0, w: 0, h: 10 } }, 'INVALID_INPUT', /must be greater than 0/],
    [{ region: { x: 150, y: 0, w: 20, h: 10 } }, 'INVALID_INPUT', /region must be inside the picture \(x 0~160, y 0~120\)\. Got: x 150~170, y 0~10\. To see a part that moves outside the picture, give part instead/],
    [{ time: 0.6, region: { x: 0, y: 0, w: 10, h: 10 }, part: 'pt3' }, 'INVALID_INPUT', /Give region or part, not both/],
    [{ part: 'pt9' }, 'TARGET_NOT_FOUND', /There is no part pt9\. Parts: pt1, pt2, pt3, pt4, pt5/],
    [{ part: 3 }, 'INVALID_INPUT', /part is a part or group id/],
  ] as Array<[unknown, string, RegExp]>) {
    const r = callExtra('renderOutput', [s, { format: 'svg', view }]);
    assert.equal(r.error, code, JSON.stringify(view));
    assert.match(r.summary, re);
  }
  assert.equal(callExtra('renderOutput', [s, { format: 'html', view: { time: 0.6 } }]).error, 'UNSUPPORTED_CAPABILITY');
  assert.equal(callExtra('renderOutput', [s, { format: 'html', view: { part: 'pt3' } }]).error, 'UNSUPPORTED_CAPABILITY');

  // 영역: 그리는 요소는 그 순간의 그림과 같고 viewBox 와 크기만 그 영역이다. 시각을 빼면 0초다
  const region = callExtra('renderOutput', [s, { format: 'svg', view: { time: 0.6, region: { x: 60, y: 10, w: 40, h: 40 } } }]);
  assert.equal(region.fileName, 'bounce-0.6s-x60y10w40h40.svg');
  assert.deepEqual([region.basis.time, region.basis.region], [0.6, { x: 60, y: 10, w: 40, h: 40 }]);
  assert.equal(region.content, stillSvg(m, 0.6, { x: 60, y: 10, w: 40, h: 40 }));
  assert.match(region.content, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="40" height="40" viewBox="60 10 40 40">/);
  // 영역 밖에 통째로 있는 부품(0.6초의 바닥과 그림자)은 적지 않는다. 영역 안의 공은 한 순간의 그림과 같은 글이다
  assert.deepEqual([...region.content.matchAll(/ id="(pt\d)"/g)].map((x) => x[1]), ['pt3', 'pt4', 'pt5']);
  assert.ok(stillSvg(m, 0.6)!.includes(region.content.split('\n').slice(1, -2).join('\n')), '남은 요소는 한 순간의 그림과 같은 글이다');
  assert.equal(callExtra('renderOutput', [s, { format: 'svg', view: { region: { x: 0, y: 0, w: 160, h: 120 } } }]).content, stillSvg(m, 0), '영역만 주면 0초이고 그림 전체 영역이면 한 순간의 그림과 같다');
  // 부품: 그 순간 그 부품이 차지하는 영역에 긴 변의 1할을 여백으로 둔다. 움직이는 부품은 시각마다 보이는 범위가 따라간다
  const ballTop = callExtra('renderOutput', [s, { format: 'svg', view: { time: 0.6, part: 'pt4' } }]);
  assert.equal(ballTop.fileName, 'bounce-0.6s-pt4.svg');
  assert.equal(ballTop.basis.part, 'pt4');
  const b6 = frameAt(m, 0.6).get('pt4')!.box!;
  const pad6 = Math.max(b6.w, b6.h) * 0.1;
  const want6 = { x: b6.x - pad6, y: b6.y - pad6, w: b6.w + pad6 * 2, h: b6.h + pad6 * 2 };
  for (const k of ['x', 'y', 'w', 'h'] as const) close(ballTop.basis.box[k], want6[k], 0.001);
  const ballLow = callExtra('renderOutput', [s, { format: 'svg', view: { part: 'pt4' } }]);
  assert.ok(ballLow.basis.box.y > ballTop.basis.box.y + 50, '0초의 공은 0.6초보다 60 아래에 있다');
  // 선처럼 납작한 부품도 여백이 있어 높이가 0 이 아니다. 그림 밖으로 나가는 범위도 받는다
  const ground = callExtra('renderOutput', [s, { format: 'svg', view: { part: 'pt1' } }]);
  assert.ok(ground.basis.box.h > 10 && ground.basis.box.x < 20, JSON.stringify(ground.basis.box));

  // 실제 코어의 그림 읽기: 0.6초에는 공이 가장 높은 곳(가운데 80, 26)에 있고, 조건이 없으면 0초라 그곳이 비어 있다
  const screens = new ConceptScreens(w.engine, w.reads);
  const top = frameAt(m, 0.6).get('pt4')!.box!;
  close(top.x + top.w / 2, 80, 0.01);
  const cx = Math.round((top.x + top.w / 2) * 2);
  const cy = Math.round((top.y + top.h * 0.75) * 2);
  const seen = await screens.readImage(w.ai, { size: 320, view: { time: 0.6 } });
  assert.deepEqual([seen.png.svgWidth, seen.png.svgHeight, seen.png.width, seen.png.height], [160, 120, 320, 240]);
  assert.ok(seen.text.includes('view {"time":0.6} (this is the picture of this view, not the whole)'), seen.text);
  assert.deepEqual(decodePng(seen.png.bytes).rgba(cx, cy), [255, 112, 67, 255], '0.6초의 공 몸통 색(#ff7043)이다');
  const first = await screens.readImage(w.ai, { size: 320 });
  assert.equal(first.text.includes('보기 '), false);
  assert.equal(decodePng(first.png.bytes).alpha(cx, cy), 0, '0초에는 그곳에 공이 없다');
  // 부품 보기: 같은 size 로 공 몸통 하나를 크게 본다. 그림의 가운데가 공 몸통의 색이다
  const close6 = await screens.readImage(w.ai, { size: 320, view: { time: 0.6, part: 'pt4' } });
  assert.deepEqual([close6.png.width, close6.png.height], [320, 320]);
  assert.deepEqual(decodePng(close6.png.bytes).rgba(160, 200), [255, 112, 67, 255], '0.6초의 공 몸통 색이 그림 가운데 아래쪽을 채운다');
  // 영역 보기: 빈 곳만 고르면 투명하다
  const blankArea = await screens.readImage(w.ai, { size: 64, view: { time: 0.6, region: { x: 0, y: 0, w: 20, h: 20 } } });
  assert.equal(decodePng(blankArea.png.bytes).alpha(32, 32), 0);
  // 코어가 먼저 거르는 것(모르는 칸)과 플러그인이 거절한 것(범위 밖의 시각)
  const refused = async (view: unknown) => {
    try {
      await screens.readImage(w.ai, { view });
    } catch (e) {
      assert.ok(e instanceof AicError, String(e));
      return e;
    }
    throw new Error('거절되지 않았다');
  };
  const typo = await refused({ Time: 0.6 });
  assert.deepEqual([typo.code, typo.reason, typo.details], ['INVALID_INPUT', 'view_unknown_key', { unknown: ['Time'], accepted: ['time', 'region', 'part', 'times', 'mark'], suggestions: { Time: 'time' } }]);
  const late = await refused({ time: 5 });
  assert.deepEqual([late.code, late.reason], ['INVALID_INPUT', 'view_rejected']);
  assert.ok(late.message.startsWith('time is seconds from 0 to 1.2 (the length of this picture). Got: 5'), late.message);
});

test('여러 순간 한 번에 보기: read_content 는 움직임 글과 순간마다 작은 그림을 준다', async () => {
  const { w } = await bounce();
  const s = await snapOf(w);
  const m = buildModel(s);
  const read = (view?: Record<string, unknown>) => callExtra('readContent', [s, { revision: 'h2', ...(view ? { view } : {}) }]);
  const svgs = (r: { parts: Array<{ type: string; svg?: string; label?: string }> }) => r.parts.filter((p) => p.type === 'svg');
  // 조건이 없으면 처음, 길이의 4분의 1마다, 끝과 mark 의 시각이다. 이 샘플은 mark 가 0, 0.6, 1.2 라 0.6 의 고른 시각과 겹친다
  const all = read();
  assert.equal(all.parts[0].type, 'text');
  assert.deepEqual(svgs(all).map((p) => p.label), ['0s "바닥에 닿음", start of "올라감"', '0.3s', '0.6s end of "올라감", "가장 높은 곳", start of "내려옴"', '0.9s', '1.2s end of "내려옴"']);
  assert.deepEqual(svgs(all).map((p) => p.svg), [0, 0.3, 0.6, 0.9, 1.2].map((t) => stillSvg(m, t)), '순간마다 read_image 와 같은 그림이다');
  const text = all.parts[0].text as string;
  assert.match(text, /^Animation picture cv1: 160×120, length 1\.2s, starts over when it ends\. 5 pictures below, in time order: the start, every quarter/);
  assert.match(text, /\n- 0\.3s: [^\n]*공 \(pt3\) move/);
  assert.match(text, /read_concept with scope t=<seconds>/);
  assert.doesNotMatch(text, /[—·]/);
  // 고른 시각, 한 순간, mark 의 범위(고르게 다섯), 한 순간 mark
  assert.deepEqual(svgs(read({ times: [0.9, 0.3, 0.3] })).map((p) => p.label), ['0.3s', '0.9s'], '시각은 차례로 놓고 겹친 것은 하나다');
  assert.deepEqual(svgs(read({ time: 0.6 })).map((p) => p.svg), [stillSvg(m, 0.6)]);
  const rise = m.marks.find((x) => x.c.name === '올라감')!.id;
  const high = m.marks.find((x) => x.c.name === '가장 높은 곳')!.id;
  assert.deepEqual(svgs(read({ mark: rise })).map((p) => p.svg), [0, 0.15, 0.3, 0.45, 0.6].map((t) => stillSvg(m, t)));
  assert.equal(svgs(read({ mark: high })).length, 1);
  // 부품: 고른 순간들에서 그 부품이 차지한 곳을 모두 담는 하나의 곳이다. 그래야 움직임이 보인다
  const ball = read({ times: [0, 0.6], part: 'pt4' });
  const b0 = frameAt(m, 0).get('pt4')!.box!;
  const b6 = frameAt(m, 0.6).get('pt4')!.box!;
  const viewBoxes = svgs(ball).map((p) => /viewBox="([^"]+)"/.exec(p.svg!)![1]);
  assert.equal(viewBoxes[0], viewBoxes[1], '두 순간이 같은 곳을 본다');
  const [vx, vy, vw, vh] = viewBoxes[0].split(' ').map(Number);
  for (const b of [b0, b6]) assert.ok(vx <= b.x && vy <= b.y && b.x + b.w <= vx + vw && b.y + b.h <= vy + vh, `${viewBoxes[0]} 이 공 몸통을 담는다`);
  assert.match(ball.parts[0].text, /each fitted to the area pt4 covers over these moments/);
  const area = read({ times: [0.6], region: { x: 60, y: 10, w: 40, h: 40 } });
  assert.equal(svgs(area)[0].svg, stillSvg(m, 0.6, { x: 60, y: 10, w: 40, h: 40 }));
  // 틀린 조건은 전체를 내지 않고 거절한다
  const no = (view: Record<string, unknown>, code: string, re: RegExp) => {
    const r = read(view);
    assert.equal(r.error, code, JSON.stringify(view));
    assert.match(r.summary, re);
  };
  no({ times: [] }, 'INVALID_INPUT', /list of 1 to 8 numbers/);
  no({ times: [0, 1, 2, 3, 4, 5, 6, 7, 8] }, 'INVALID_INPUT', /list of 1 to 8 numbers/);
  no({ times: [0, 5] }, 'INVALID_INPUT', /from 0 to 1\.2[\s\S]*Outside: 5/);
  no({ times: [0], mark: rise }, 'INVALID_INPUT', /only one of times, mark and time/);
  no({ mark: 'mk99' }, 'TARGET_NOT_FOUND', /There is no mark mk99\. Marks: mk/);
  no({ part: 'pt99' }, 'TARGET_NOT_FOUND', /There is no part pt99/);
  no({ part: 'pt4', region: { x: 0, y: 0, w: 10, h: 10 } }, 'INVALID_INPUT', /region or part, not both/);
  no({ region: { x: 150, y: 0, w: 20, h: 10 } }, 'INVALID_INPUT', /inside the picture/);
  no({ size: 3 }, 'INVALID_INPUT', /does not know: size/);
  // 그림이 없으면 글 한 조각이다
  assert.deepEqual(callExtra('readContent', [{ records: {} }, { revision: 'h1' }]), { parts: [{ type: 'text', text: 'There is no picture yet. Start one with canvas.start.' }] });

  // 실제 코어의 read_content: 글 다음에 PNG 다섯 장이다
  const screens = new ConceptScreens(w.engine, w.reads);
  const items = await screens.readContent(w.ai, { size: 64 });
  const pngs = items.filter((x) => x.type === 'image');
  assert.equal(pngs.length, 5);
  assert.ok(pngs.every((x) => x.type === 'image' && x.mimeType === 'image/png'));
  const words = items.filter((x) => x.type === 'text').map((x) => (x as { text: string }).text).join('\n');
  assert.match(words, /0\.6s end of "올라감"/);
  const one = await screens.readContent(w.ai, { size: 64, view: { mark: rise, part: 'pt4' } });
  assert.equal(one.filter((x) => x.type === 'image').length, 5);
});

test('출력: 스스로 움직이는 SVG 와 HTML, 요소의 속성은 첫 순간이라 PNG 는 첫 순간의 그림이다', async () => {
  const { w } = await bounce();
  const s = await snapOf(w);
  const out = callExtra('renderOutput', [s, { format: 'svg', revision: 'h2' }]);
  assert.equal(out.ok, true);
  assert.equal(out.mediaType, 'image/svg+xml; charset=utf-8');
  assert.equal(out.fileName, 'bounce.svg');
  assert.deepEqual(out.basis, { canvas: 'cv1', source: { sample: 'bounce', version: '1', title: '튀는 공' }, revision: 'h2', parts: 5, keys: 16, duration: 1.2, loop: true });
  const svg: string = out.content;
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="160" height="120" viewBox="0 0 160 120">\n {2}<!-- aic.animation 0.3.0; canvas cv1; sample bounce@1; revision h2 -->\n {2}<style>/);
  assert.doesNotMatch(svg, /<script|href|onload|url\(/i, '스크립트와 바깥 주소가 없다');
  // 옮김과 크기는 속성마다 감싸는 <g> 가 따로 움직인다. 기준점은 transform 글 안에 적는다
  assert.match(svg, /@keyframes pt3-move \{\n {6}0% \{ transform: translate\(0px, 0px\); animation-timing-function: cubic-bezier\(0, 0, 0\.58, 1\); \}\n {6}50% \{ transform: translate\(0px, -60px\); animation-timing-function: cubic-bezier\(0\.42, 0, 1, 1\); \}\n {6}100% \{ transform: translate\(0px, 0px\); \}\n {4}\}/);
  assert.match(svg, /#pt3-move \{ animation: pt3-move 1\.2s linear infinite both; \}/);
  assert.match(svg, /12\.5% \{ transform: translate\(80px, 100px\) scale\(1, 1\) translate\(-80px, -100px\); animation-timing-function: linear; \}/);
  assert.match(svg, /@keyframes pt4-fill \{\n {6}0% \{ fill: #e53935; animation-timing-function: linear; \}\n {6}50% \{ fill: #ff7043;/);
  assert.match(svg, /#pt2 \{ animation: pt2-opacity 1\.2s linear infinite both; \}/);
  // 요소의 속성은 첫 순간의 값이다
  assert.match(svg, /<g id="pt3-move" transform="translate\(0 0\)">\n {4}<g id="pt3-scale" transform="translate\(80 100\) scale\(1\.2 0\.8\) translate\(-80 -100\)">\n {6}<g id="pt3" data-name="공">\n {8}<circle id="pt4" data-name="공 몸통" cx="80" cy="86" r="14" fill="#e53935"\/>/);
  assert.match(svg, /<g id="pt2-scale" transform="translate\(80 102\) scale\(1 1\) translate\(-80 -102\)">\n {4}<ellipse id="pt2" data-name="그림자" cx="80" cy="102" rx="16" ry="3\.5" fill="#5d4037" opacity="0\.45"\/>/);
  assert.equal((svg.match(/<g /g) ?? []).length, (svg.match(/<\/g>/g) ?? []).length, '여닫는 <g> 의 수가 같다');
  // 코어가 만드는 PNG 는 CSS 애니메이션을 모르므로 첫 순간의 그림과 같다
  const m = buildModel(s);
  const moving = await svgToPng(svg, { scale: 2 });
  const still = await svgToPng(stillSvg(m, 0)!, { scale: 2 });
  assert.ok(moving.bytes.equals(still.bytes), '움직이는 SVG 로 만든 PNG 가 첫 순간의 그림과 같다');
  assert.ok(!moving.bytes.equals((await svgToPng(stillSvg(m, 0.6)!, { scale: 2 })).bytes));

  const html = callExtra('renderOutput', [s, { format: 'html', revision: 'h2' }]);
  assert.equal(html.mediaType, 'text/html; charset=utf-8');
  assert.equal(html.fileName, 'bounce.html');
  assert.match(html.content, /^<!doctype html>\n<html lang="en">[\s\S]*<title>튀는 공<\/title>[\s\S]*<section data-aic-part="aic\.animation"[\s\S]*<svg xmlns[\s\S]*@keyframes pt3-move[\s\S]*<\/svg>\n<\/div>\n<\/section>\n<script>\n\(function \(\) \{[\s\S]*function moPartStart\(root\)/);
  assert.equal(callExtra('renderOutput', [s, { format: 'png' }]).error, 'UNSUPPORTED_CAPABILITY');
  // 빈 상태로 svg 를 청하면 형식은 받고 그림이 없다고 거절한다(코어가 이것으로 png 를 낼 수 있는지 안다)
  assert.equal(callExtra('renderOutput', [{ records: {} }, { format: 'svg' }]).error, 'INVALID_STATE');
});

test('출력: 첫 키프레임이 0초가 아니거나 마지막이 끝이 아니면 그 값으로 머무르고, 한 번만 재생하면 끝 모습에 멈춘다', async () => {
  const { w } = await blank({ duration: 4, loop: false });
  ok(await send(w, [
    { op: 'part.add', as: '$b', input: { shape: 'rect', x: 10, y: 10, w: 10, h: 10, fill: '#336699', stroke: '#000000', rotate: 15, name: '상자' } },
    { op: 'key.set', input: { part: '$b', at: 1, move: [0, 0], ease: 'hold' } },
    { op: 'key.set', input: { part: '$b', at: 3, move: [40, 0] } },
    { op: 'key.set', input: { part: '$b', at: 0.001, stroke: '#ff0000' } },
  ]));
  const svg = movingSvg(buildModel(await snapOf(w)))!;
  assert.match(svg, /@keyframes pt1-move \{\n {6}0% \{ transform: translate\(0px, 0px\); animation-timing-function: linear; \}\n {6}25% \{ transform: translate\(0px, 0px\); animation-timing-function: step-end; \}\n {6}75% \{ transform: translate\(40px, 0px\); animation-timing-function: linear; \}\n {6}100% \{ transform: translate\(40px, 0px\); \}/);
  assert.match(svg, /#pt1-move \{ animation: pt1-move 4s linear 1 both; \}/);
  assert.match(svg, /0\.025% \{ stroke: #ff0000;/, '천분의 일 초도 다른 비율로 적힌다');
  // 키프레임이 없는 돌림은 움직이지 않는 <g> 로 남는다
  assert.match(svg, /<g id="pt1-move" transform="translate\(0 0\)">\n {4}<g id="pt1-rotate" transform="translate\(15 15\) rotate\(15\) translate\(-15 -15\)">\n {6}<rect id="pt1" data-name="상자" x="10" y="10" width="10" height="10" fill="#336699" stroke="#ff0000" stroke-width="1"\/>/);
  assert.doesNotMatch(svg, /@keyframes pt1-rotate/);
});

test('화면 파일에 든 계산이 논리의 것과 같은 글이다', () => {
  const ui = path.join(pluginDir, 'ui/index.html');
  const cut = (text: string) => text.replace(/\r\n/g, '\n').split('// motion:begin')[1]?.split('// motion:end')[0];
  const src = cut(fs.readFileSync(path.join(pluginDir, 'src/motion.js'), 'utf8'));
  assert.ok(src && src.includes('function moValueAt'));
  assert.equal(cut(fs.readFileSync(ui, 'utf8')), src, 'node packages/plugin-animation/build.mjs 로 화면 파일에 다시 넣는다');
});

test('같은 입력이면 같은 결과이고, 부품과 키프레임이 많아도 한도 안에 끝난다', async () => {
  const records: Record<string, RecordValue> = {};
  records.cv1 = { id: 'cv1', type: 'canvas', owner: 'p1', content: { width: 512, height: 512, duration: 10, loop: true, source: null, reason: '많은 부품' } };
  let order: string | undefined;
  let kf = 0;
  for (let i = 1; i <= 600; i += 1) {
    order = orderBetween(order, undefined);
    const x = (i * 37) % 480;
    const y = (i * 91) % 480;
    records[`pt${i}`] = { id: `pt${i}`, type: 'part', owner: 'p1', content: { kind: 'shape', name: '', parent: null, order, shape: 'rect', geo: { x, y, w: 20, h: 12, rx: 0 }, fill: '#336699', stroke: null, strokeWidth: 1, opacity: 1, place: { ...IDENTITY, pivot: [x + 10, y + 6] } } };
    for (let k = 0; k < 6; k += 1) {
      kf += 1;
      const prop = k % 2 === 0 ? 'move' : 'rotate';
      records[`kf${kf}`] = { id: `kf${kf}`, type: 'key', owner: 'p1', content: { part: `pt${i}`, prop, t: Math.floor(k / 2) * 5, value: prop === 'move' ? [k, k] : k * 30, ease: 'ease-in-out' } };
    }
  }
  const state = { records };
  assert.deepEqual(runner.call(animationPlugin, 'validate', [state, Object.keys(records)]), []);
  const started = Date.now();
  const all = runner.call(animationPlugin, 'project', [state, null, []]) as { text: string };
  const moment = runner.call(animationPlugin, 'project', [state, { target: 't=2.5' }, []]) as { text: string };
  const out = callExtra('renderOutput', [state, { format: 'svg', revision: 'h1' }]);
  assert.ok(Date.now() - started < 6000, '읽기 둘과 출력이 한도(호출마다 2초) 안에 끝난다');
  assert.match(all.text, /600 parts \(shapes 600, groups 0\), 3600 keyframes/);
  assert.match(moment.text, /The picture at 2\.5s/);
  assert.equal(out.ok, true);
  assert.ok(out.content.length < 1024 * 1024, `저장할 파일이 1MB 를 넘지 않는다(${out.content.length})`);
  assert.ok(checkDeterministic(() => runner.call(animationPlugin, 'project', [state, { target: 't=2.5' }, []]), JSON.stringify));
});
