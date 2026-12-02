// 순서도의 접기, 재생 순서와 녹화(docs/ko/plugins/flowchart.md 12절, 032 39절). 조작과 검사, AI 가 읽는 글, 선택 설명, 움직이는 SVG 결과물을
// 실제 코어 엔진과 격리 실행기에서 본다. 움직임의 계산은 공통 모듈(@aic/plugin-sdk/sequence)의 시험이 본다. 여기서는 순서도가 준 배치와
// 그리기(접기의 뜻, 주인 상자, 화살표 이름의 가짜 노드, 선의 모양)가 그 모듈에서 도는지를 본다(마인드맵의 sequence.test.ts 와 같은 방식).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkDeterministic, type StateSnapshot } from '@aic/plugin-sdk';
import { SEQUENCE_GUIDE, animatedSvg, checkSequence, sequenceTimeline } from '@aic/plugin-sdk/sequence';
import { pluginSnapshot } from '../../core/src/index.ts';
import { checkSvg } from '../../core/src/files/svg.ts';
import { svgToPng, stopPngRenderer } from '../../core/src/render/png.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { FC_SEQ_PREFIX, fcFold, fcFoldSpot, fcLayout, fcSequenceParts, type FlowLayout } from './layout.js';
import { flowchart } from './load.ts';
import type { ScreenData } from './logic.ts';

after(() => stopPngRenderer());

const snap = (w: World, who: 'ai' | 'human' = 'ai'): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w[who].participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(flowchart, method as 'describe', args as []) as any;
const content = async (w: World, id: string) => (await snap(w)).records[id]?.content as Record<string, any> | undefined;
const flowText = async (w: World) => (await w.reads.readConcept(w.ai)).text.split('\nMemo box')[0].replace(/ \*/g, '');
const body = async (w: World) => (await w.reads.readConcept(w.ai)).body as ScreenData;
const layoutOf = (b: ScreenData): FlowLayout => fcLayout(b.nodes, b.edges, b.direction);

// n1 start, n2 ask, n3 found, n4 send, n5 fail, n6 done. e3 yes 와 e4 no 는 판단에서 나가고, e5 try again 은 되돌아간다
const RESET = [
  'flowchart TB',
  '  start([Start]) --> ask[/Enter email/]',
  '  ask --> found{Account exists?}',
  '  found -->|yes| send[Send reset link]',
  '  found -->|no| fail[Show an error]',
  '  fail -.->|try again| ask',
  '  send --> done([Done])',
].join('\n');

// 합치는 곳이 있는 흐름. n1 s, n2 d, n3 a, n4 b, n5 m(합치는 곳), n6 x(다른 시작), n7 e.
// e1 s>d, e2 d>a yes, e3 d>b no, e4 a>m, e5 b>m, e6 x>m, e7 m>e, e8 m>d again(되돌아감), e9 x>x(자기에게)
const MERGE = [
  'flowchart TB',
  '  s([Start]) --> d{Ok?}',
  '  d -->|yes| a[Path A]',
  '  d -->|no| b[Path B]',
  '  a --> m[Merge]',
  '  b --> m',
  '  x[Other entry] --> m',
  '  m --> e([End])',
  '  m -.->|again| d',
  '  x --> x',
].join('\n');

async function sample(w: World, text = RESET) {
  return ok(await w.apply(w.ai, await w.latest(), [{ op: 'flow.mermaid', input: { text } }]));
}

const STEPS = [
  { do: 'wait', seconds: 1 },
  { do: 'unfold', node: 'n1' },
  { do: 'view', target: { node: 'n3' } },
  { do: 'unfold', node: 'n2', together: true },
  { do: 'wait', seconds: 2 },
  { do: 'view', target: 'all', seconds: 1.2 },
  { do: 'unfold', node: 'n3', together: true },
];
const ALL_FOLDED = ['n1', 'n2', 'n3', 'n4'];

// ---- 접기의 뜻(배치와 그리기만, V8) ----

test('접기: 앞으로 가는 화살표가 나가는 상자만 접고, 접으면 그 상자를 지나야만 닿는 상자와 나가는 화살표가 숨으며, 합치는 곳은 다른 열린 길로 보인다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  await sample(w, MERGE);
  const m = layoutOf(await body(w));
  assert.deepEqual(m.edges.filter((e) => e.back).map((e) => e.id), ['e8'], '되돌아가는 화살표');
  assert.deepEqual(m.edges.filter((e) => e.self).map((e) => e.id), ['e9'], '자기에게 돌아오는 화살표');
  const f = fcFold(m);
  // 되돌아가는 화살표나 자기에게 돌아오는 화살표만 나가는 상자는 접지 않는다(e 는 나가는 것이 없다)
  assert.deepEqual([...f.foldable].sort(), ['n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
  const shown = (folded: string[]) => {
    const s = f.shown(folded);
    return { boxes: [...s.boxes].sort(), edges: [...s.edges].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))) };
  };
  const all = shown([]);
  assert.deepEqual(all.boxes, ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7']);
  assert.equal(all.edges.length, 9);
  // 판단 d 를 접으면 a 와 b 가 숨지만 m 은 x 에서 닿아 보인다. 되돌아가는 m>d 도 두 끝이 보이므로 그린다
  assert.deepEqual(shown(['n2']), { boxes: ['n1', 'n2', 'n5', 'n6', 'n7'], edges: ['e1', 'e6', 'e7', 'e8', 'e9'] });
  // a 하나만 접으면 숨는 상자는 없고 a 에서 나가는 화살표만 숨는다
  assert.deepEqual(shown(['n3']), { boxes: all.boxes, edges: ['e1', 'e2', 'e3', 'e5', 'e6', 'e7', 'e8', 'e9'] });
  // m 으로 오는 세 길(a, b, x)을 모두 접어야 m 과 그 뒤가 숨는다. m 이 숨으면 되돌아가는 m>d 도 그리지 않는다
  assert.deepEqual(shown(['n3', 'n4']).boxes, all.boxes);
  assert.deepEqual(shown(['n3', 'n4', 'n6']), { boxes: ['n1', 'n2', 'n3', 'n4', 'n6'], edges: ['e1', 'e2', 'e3'] });
  // 접은 상자의 자기에게 돌아오는 화살표와 되돌아가는 화살표도 숨는다
  assert.deepEqual(shown(['n6']).edges.includes('e9'), false);
  assert.deepEqual(shown(['n5']), { boxes: ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'], edges: ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e9'] });
  // 시작을 접으면 시작만 남고, 다른 시작(x)은 들어오는 것이 없어 늘 보인다
  assert.deepEqual(shown(['n1']).boxes, ['n1', 'n5', 'n6', 'n7']);
  // 접을 수 없는 상자(e), 모르는 id 와 화살표 id 는 접히지 않은 것으로 본다
  assert.deepEqual(shown(['n7', 'zz', 'e2']), all);
  assert.deepEqual([...f.shown(['n7', 'n2']).folded], ['n2']);
});

test('주인 상자(parentOf): 그 상자를 지나야만 닿는 상자의 바로 위이고, 여러 시작에서 닿는 합치는 곳은 맨 위이며, 숨는 수는 그 상자 하나만 접을 때 숨는 수다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  await sample(w, MERGE);
  const m = layoutOf(await body(w));
  const f = fcFold(m);
  assert.deepEqual(Object.fromEntries(f.parent), { n1: null, n2: 'n1', n3: 'n2', n4: 'n2', n6: null, n5: null, n7: 'n5' });
  assert.deepEqual(Object.fromEntries(f.hidden), { n1: 3, n2: 2, n3: 0, n4: 0, n6: 0, n5: 1, n7: 0 });
  // 숨는 수는 실제로 그 상자 하나만 접었을 때 숨는 상자의 수와 같다(모든 상자에서)
  const every = [...f.shown([]).boxes].length;
  for (const id of f.foldable) assert.equal(every - f.shown([id]).boxes.size, f.hidden.get(id), id);
  // 갈라졌다 다시 모이는 흐름(합치는 곳이 시작 하나에서만 닿는다)에서는 합치는 곳의 주인이 갈라지는 판단이다
  const one = fcFold(fcLayout(
    [{ id: 'n1', kind: 'start', label: 'S' }, { id: 'n2', kind: 'decision', label: 'D' }, { id: 'n3', kind: 'process', label: 'A' }, { id: 'n4', kind: 'process', label: 'B' }, { id: 'n5', kind: 'process', label: 'M' }, { id: 'n6', kind: 'end', label: 'E' }],
    [['n1', 'n2'], ['n2', 'n3'], ['n2', 'n4'], ['n3', 'n5'], ['n4', 'n5'], ['n5', 'n6']].map(([from, to], i) => ({ id: `e${i + 1}`, from, to, label: '', line: 'solid' })),
    'TB',
  ));
  assert.deepEqual(Object.fromEntries(one.parent), { n1: null, n2: 'n1', n3: 'n2', n4: 'n2', n5: 'n2', n6: 'n5' });
  assert.deepEqual([one.hidden.get('n2'), one.hidden.get('n3')], [4, 0]);
  // world.parentOf 는 상자의 주인과 가짜 노드의 나가는 상자다
  const { world: sw } = fcSequenceParts(m);
  assert.equal(sw.parentOf('n5'), null);
  assert.equal(sw.parentOf('n7'), 'n5');
  assert.equal(sw.parentOf(`${FC_SEQ_PREFIX}e2`), 'n2');
  assert.equal(sw.parentOf('zz'), null);
});

test('화살표 이름은 가짜 노드다: 이름 있는 화살표마다 하나, 위는 나가는 상자이고 화살표를 그릴 때만 보이며, 접기 표시는 없다. 아래가 없는 접을 수 있는 상자에는 크기 0 의 가짜 노드가 하나 붙는다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  await sample(w, MERGE);
  const m = layoutOf(await body(w));
  const f = fcFold(m);
  const { world: sw, draw } = fcSequenceParts(m);
  const open = sw.layout([]);
  const pseudo = Object.keys(open.boxes).filter((id) => id.startsWith(FC_SEQ_PREFIX)).sort();
  // 이름 있는 e2 yes, e3 no, e8 again 과, 주인 나무에서 아래가 없는 a, b, x 의 첫 앞 화살표(e4, e5, e6)
  assert.deepEqual(pseudo, ['e2', 'e3', 'e4', 'e5', 'e6', 'e8'].map((x) => `${FC_SEQ_PREFIX}${x}`));
  // 이름의 네모는 배치의 이름 자리이고, 이름이 없는 것은 선이 나가는 점의 크기 0 네모다
  const yes = m.edges.find((e) => e.id === 'e2')!;
  assert.deepEqual(open.boxes[`${FC_SEQ_PREFIX}e2`], { x: Math.round((yes.lx - yes.lw / 2) * 10) / 10, y: Math.round((yes.ly - yes.lh / 2) * 10) / 10, w: yes.lw, h: yes.lh });
  assert.deepEqual([open.boxes[`${FC_SEQ_PREFIX}e4`].w, open.boxes[`${FC_SEQ_PREFIX}e4`].h], [0, 0]);
  // 모든 접힌 집합에서 가짜 노드는 그 화살표를 그릴 때만 있다. 상자는 언제나 다 편 배치의 자리다
  const foldable = [...f.foldable];
  for (let mask = 0; mask < 1 << foldable.length; mask += 1) {
    const folded = foldable.filter((_, i) => mask & (1 << i));
    const L = sw.layout(folded);
    const drawn = new Set(L.edges.map((e) => e.id));
    for (const id of pseudo) assert.equal(id in L.boxes, drawn.has(id.slice(FC_SEQ_PREFIX.length)), `${folded} ${id}`);
    for (const [id, b] of Object.entries(L.boxes)) assert.deepEqual(b, open.boxes[id], `${folded} ${id} 는 움직이지 않는다`);
    for (const e of L.edges) assert.ok(L.boxes[e.from] && L.boxes[e.to]);
  }
  // 가짜 노드에는 접기 표시가 없고, 이름이 없는 것은 그리지 않는다
  assert.equal(draw.foldMark!(`${FC_SEQ_PREFIX}e2`, 0), '');
  assert.equal(draw.item(`${FC_SEQ_PREFIX}e4`), '');
  assert.match(draw.item(`${FC_SEQ_PREFIX}e2`), /^<text text-anchor="middle" [^>]*font-size="12"[^>]*stroke="#ffffff"[^>]*><tspan [^>]*>yes<\/tspan><\/text>$/);
  // 접을 수 없는 상자(e)도 접기 표시가 없다
  assert.equal(draw.foldMark!('n7', 0), '');
  assert.match(draw.foldMark!('n2', 99), />2<\/text>$/, '모듈이 준 수가 아니라 그 상자 하나만 접을 때 숨는 수다');
  assert.match(draw.foldMark!('n3', 99), />\+<\/text>$/, '숨는 상자가 없으면 + 다');
});

test('선: 두 끝이 제자리면 배치의 d 그대로이고, 끝이 위 상자 안으로 들어가면 명령은 같고 점이 함께 옮겨지며, 화살표 머리와 선의 모양은 marker 와 속성이다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  await sample(w, MERGE);
  const m = layoutOf(await body(w));
  const { world: sw, draw } = fcSequenceParts(m);
  const open = sw.layout([]);
  const sig = (d: string) => d.replace(/[^A-Za-z]/g, '');
  for (const e of open.edges) {
    const le = m.edges.find((x) => x.id === e.id)!;
    assert.equal(draw.edge(open.boxes[e.from], open.boxes[e.to], e), le.d, e.id);
    // 받는 상자가 보내는 상자의 가운데로 들어간 모습(펴기 전)
    const a = open.boxes[e.from];
    const b = open.boxes[e.to];
    const into = { x: a.x + a.w / 2 - b.w / 2, y: a.y + a.h / 2 - b.h / 2, w: b.w, h: b.h };
    const moved = draw.edge(a, into, e);
    assert.equal(sig(moved), sig(le.d), e.id);
    if (e.from !== e.to) assert.notEqual(moved, le.d, e.id);
    // 첫 점은 그대로이고 마지막 점은 받는 상자가 옮긴 만큼 옮긴다
    const nums = (d: string) => d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    const before = nums(le.d);
    const after = nums(moved);
    assert.deepEqual(after.slice(0, 2), before.slice(0, 2), e.id);
    assert.ok(Math.abs(after.at(-2)! - (before.at(-2)! + into.x - b.x)) < 0.11 && Math.abs(after.at(-1)! - (before.at(-1)! + into.y - b.y)) < 0.11, e.id);
  }
  // 굵은 선과 점선, 되돌아가는 화살표, 자기에게 돌아오는 화살표의 머리
  assert.match(draw.edgeAttrs!({ id: 'e8', from: 'n5', to: 'n2' }), /stroke-dasharray="5 4"[^]*marker-end="url\(#fc-arrow\)"/);
  assert.match(draw.edgeAttrs!({ id: 'e9', from: 'n6', to: 'n6' }), /marker-end="url\(#fc-arrow-tip\)"/);
  assert.match(draw.defs!, /<marker id="fc-arrow" [^>]*markerUnits="userSpaceOnUse" orient="auto">/);
  assert.match(draw.defs!, /<marker id="fc-arrow-tip-thick" /);
  const thick = fcSequenceParts(fcLayout([{ id: 'n1', kind: 'start', label: 'A' }, { id: 'n2', kind: 'end', label: 'B' }], [{ id: 'e1', from: 'n1', to: 'n2', label: '', line: 'thick' }], 'LR'));
  assert.match(thick.draw.edgeAttrs!({ id: 'e1', from: 'n1', to: 'n2' }), /stroke-width="3"[^]*marker-end="url\(#fc-arrow-thick\)"/);
});

test('보는 곳 "branch" 는 그 상자와 그 상자를 지나야만 닿는 것(주인 나무의 아래)이고, 합치는 곳은 들지 않는다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  await sample(w, MERGE);
  const m = layoutOf(await body(w));
  const { world: sw } = fcSequenceParts(m);
  const open = sw.layout([]);
  const center = (ids: string[]) => {
    const bs = ids.map((id) => open.boxes[id]);
    const x1 = Math.min(...bs.map((b) => b.x));
    const x2 = Math.max(...bs.map((b) => b.x + b.w));
    const y1 = Math.min(...bs.map((b) => b.y));
    const y2 = Math.max(...bs.map((b) => b.y + b.h));
    return [Math.round(((x1 + x2) / 2) * 100) / 100, Math.round(((y1 + y2) / 2) * 100) / 100];
  };
  const viewCenter = (target: unknown) => {
    const tl = sequenceTimeline({ start: { view: target }, steps: [] }, sw);
    assert.ok(tl.ok);
    return [Math.round((tl.start.view.x + tl.start.view.w / 2) * 100) / 100, Math.round((tl.start.view.y + tl.start.view.h / 2) * 100) / 100];
  };
  const P = FC_SEQ_PREFIX;
  // d 의 가지: d, a, b, 그 이름(yes, no)과 a, b 의 가짜 노드. 합치는 곳 m 과 그 뒤는 들지 않는다
  const branch = ['n2', 'n3', 'n4', `${P}e2`, `${P}e3`, `${P}e4`, `${P}e5`];
  const got = viewCenter({ node: 'n2' });
  const want = center(branch);
  assert.ok(Math.abs(got[0] - want[0]) < 0.02 && Math.abs(got[1] - want[1]) < 0.02, `${got} ${want}`);
  assert.notDeepEqual(center([...branch, 'n5']), want);
  // node 하나는 그 상자만
  const one = viewCenter({ node: 'n5', with: 'node' });
  assert.deepEqual(one, center(['n5']));
});

// ---- 조작과 읽는 글(코어 엔진과 격리 실행기) ----

test('재생 순서 쓰기: 빠진 칸을 채우고, key 는 노드 id 로 바꾸며, 요약에 단계 수와 길이를 적고, 이름을 빼면 번호를 붙인다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.revision, [{ op: 'sequence.add', as: '$sq', input: { name: 'Step by step', start: { folded: ['start', 'ask', 'found', 'n4'] }, steps: [...STEPS.slice(0, 2), { do: 'view', target: { node: 'found' } }, ...STEPS.slice(3)] } }]));
  assert.equal(r.ids.$sq, 'sq1');
  assert.match(r.summary, /Wrote playback sequence \(sq1\) "Step by step": 7 steps, 5\.7 s, plays once\./);
  const c = (await content(w, 'sq1'))!;
  assert.deepEqual([c.name, c.width, c.height], ['Step by step', 1280, 720]);
  assert.deepEqual(c.play.start, { folded: ALL_FOLDED, view: 'all' }, 'key 가 노드 id 로 바뀌어 저장된다');
  assert.deepEqual(c.play.steps[2], { do: 'view', target: { node: 'n3', with: 'branch' }, seconds: 0.9, ease: 'ease-in-out', together: false });
  assert.deepEqual([c.play.loop, c.play.hold], [false, 0]);
  const two = ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'found' }], loop: true, width: 800, height: 600 } }]));
  const c2 = (await content(w, 'sq2'))!;
  assert.deepEqual([c2.name, c2.width, c2.height, c2.play.loop, c2.play.hold, c2.play.steps[0].node], ['Sequence 2', 800, 600, true, 2, 'n3']);
  assert.match(two.summary, /repeats after 2 s/);
  const b = await body(w);
  assert.deepEqual(b.sequences.map((x) => [x.id, x.name, x.play.steps.length]), [['sq1', 'Step by step', 7], ['sq2', 'Sequence 2', 1]]);
  assert.deepEqual(b.recordings, []);
  assert.deepEqual(runner.call(flowchart, 'resolveTarget', [await snap(w), { id: 'sq1' }] as never), { found: true, label: 'Playback sequence sq1: Step by step' });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('재생 순서의 거절: 공통 모듈의 영어 문장을 그대로 돌려주고, 화살표와 가짜 노드는 거절하며, 없는 노드는 건너뛴다고 알린다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const bad = (input: Record<string, unknown>) => w.apply(w.ai, s.revision, [{ op: 'sequence.add', input }]);
  assert.match(fail(await bad({ steps: [{ do: 'jump', node: 'n2' }] }), 'INVALID_INPUT').summary, /steps\[0\]\.do must be "unfold", "fold", "view" or "wait" \(got "jump"\)\./);
  assert.match(fail(await bad({ steps: [{ do: 'unfold', node: 'n2', speed: 2 }] }), 'INVALID_INPUT').summary, /steps\[0\] has an unknown field "speed"/);
  assert.match(fail(await bad({}), 'INVALID_INPUT').summary, /needs "steps", a list of steps/);
  assert.match(fail(await bad({ steps: [], width: 20 }), 'INVALID_INPUT').summary, /width must be a whole number of pixels from 160 to 3840/);
  assert.match(fail(await bad({ steps: [], name: '   ' }), 'INVALID_INPUT').summary, /The name is empty/);
  assert.match(fail(await bad({ steps: [], recording: 'rec9' }), 'INVALID_INPUT').summary, /either recording .* or start and steps, not both/);
  // 화살표는 접거나 볼 수 없다. 화살표 이름의 가짜 노드와 chart 도 노드가 아니다
  assert.match(fail(await bad({ steps: [{ do: 'fold', node: 'e3' }] }), 'INVALID_INPUT').summary, /steps\[0\]\.node: e3 is a edge, not a node\. Give a node id or a key/);
  assert.match(fail(await bad({ steps: [{ do: 'view', target: { node: `${FC_SEQ_PREFIX}e3` } }] }), 'INVALID_INPUT').summary, /steps\[0\]\.target\.node: edge:e3 is not a node/);
  assert.match(fail(await bad({ start: { folded: ['n1', 'chart1'] }, steps: [] }), 'INVALID_INPUT').summary, /start\.folded\[1\]: chart1 is a chart, not a node/);
  assert.match(fail(await bad({ start: { view: { node: 'e1', with: 'node' } }, steps: [] }), 'INVALID_INPUT').summary, /start\.view\.node: e1 is a edge/);
  assert.equal((await flowText(w)).includes('Playback sequences'), false, '거절한 것은 남지 않는다');
  // 없는 노드를 가리키는 단계는 받되 건너뛴다고 적는다
  const r = ok(await w.apply(w.ai, s.revision, [{ op: 'sequence.add', input: { start: { folded: ['n99'] }, steps: [{ do: 'unfold', node: 'n2' }, { do: 'unfold', node: 'nothing' }] } }]));
  assert.match(r.summary, /Skipped because the node does not exist: start \(n99\), step 2 \(nothing\)\./);
  assert.match(await flowText(w), / {2}2\. unfold nothing \(no such node\) \(skipped: the node does not exist\)/);
  // 노드를 지우면 그 노드를 가리키던 단계가 건너뛰는 단계로 보인다
  const gone = ok(await w.apply(w.ai, r.revision, [{ op: 'node.remove', input: { node: 'send' } }, { op: 'sequence.update', input: { sequence: 'sq1', steps: [{ do: 'view', target: { node: 'n4', with: 'node' } }] } }]));
  assert.match(gone.summary, /Skipped because the node does not exist: start \(n99\), step 1 \(n4\)/);
});

test('재생 순서 고치기와 지우기: 준 칸만 바뀌고, 되풀이를 켜면 쉬는 시간의 기본 값이 들어간다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.revision, [{ op: 'sequence.add', input: { name: 'First', start: { folded: ALL_FOLDED }, steps: STEPS } }]));
  const a = ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', loop: true } }]));
  let c = (await content(w, 'sq1'))!;
  assert.deepEqual([c.name, c.play.loop, c.play.hold, c.play.steps.length, c.play.start.folded], ['First', true, 2, 7, ALL_FOLDED]);
  assert.match(a.summary, /Changed playback sequence \(sq1\) "First" \(loop\): 7 steps, 5\.7 s, repeats after 2 s\./);
  const b = ok(await w.apply(w.ai, a.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', name: 'Second', steps: [{ do: 'unfold', node: 'ask' }], hold: 4 } }]));
  c = (await content(w, 'sq1'))!;
  assert.deepEqual([c.name, c.play.loop, c.play.hold, c.play.steps], ['Second', true, 4, [{ do: 'unfold', node: 'n2', seconds: 0.6, ease: 'ease-in-out', together: false }]]);
  const off = ok(await w.apply(w.ai, b.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', loop: false } }]));
  assert.equal((await content(w, 'sq1'))!.play.loop, false);
  assert.match(fail(await w.apply(w.ai, off.revision, [{ op: 'sequence.update', input: { sequence: 'sq1' } }]), 'INVALID_INPUT').summary, /There is nothing to change/);
  assert.match(fail(await w.apply(w.ai, off.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', steps: [{ do: 'wait' }] } }]), 'INVALID_INPUT').summary, /steps\[0\]\.seconds must be a number of seconds/);
  fail(await w.apply(w.ai, off.revision, [{ op: 'sequence.update', input: { sequence: 'n2', loop: true } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, off.revision, [{ op: 'sequence.remove', input: { sequence: 'sq9' } }]), 'TARGET_NOT_FOUND');
  const rm = ok(await w.apply(w.ai, off.revision, [{ op: 'sequence.remove', input: { sequence: 'sq1' } }]));
  assert.match(rm.summary, /Removed playback sequence \(sq1\) "Second"\./);
  assert.equal(await content(w, 'sq1'), undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

const RECORDING = {
  start: { folded: ALL_FOLDED, view: { box: { x: 0, y: 0, w: 900, h: 700 } } },
  events: [
    { at: 800, do: 'unfold', node: 'n1' },
    { at: 2000, do: 'unfold', node: 'n2' },
    { at: 3000, do: 'view', box: { x: 0, y: 150, w: 600, h: 400 } },
    { at: 3200, do: 'view', box: { x: 10, y: 160, w: 580, h: 380 } },
    { at: 6000, do: 'unfold', node: 'n3' },
    { at: 6500, do: 'fold', node: 'n3' },
  ],
};

test('녹화: 화면이 보낸 것을 record 로 두고, AI 가 읽는 글에 시각과 한 일과 그때 보이던 상자(화살표 이름은 빼고)를 적는다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.revision, [{ op: 'recording.add', as: '$rec', input: RECORDING }]));
  assert.equal(r.ids.$rec, 'rec1');
  assert.match(r.summary, /Saved recording \(rec1\) "Recording 1": 6 actions over 6\.5 s\./);
  const c = (await content(w, 'rec1'))!;
  assert.equal(c.direction, 'TB', '녹화를 저장할 때의 방향');
  assert.deepEqual(c.recording.start, RECORDING.start);
  assert.deepEqual(c.recording.events, RECORDING.events);
  const text = await flowText(w);
  assert.match(text, /Recordings \(what the person did on the screen; boxes are in layout units with the top left of the whole chart at 0, 0\)\n- \(rec1\) Recording 1: 6 actions over 6\.5 s\n {2}start: folded n1 start \(Start\), n2 ask \(Enter email\), n3 found \(Account exists\?\), n4 send \(Send reset link\); view box x 0, y 0, w 900, h 700 \(everything shown at that moment is inside\)\n {2}at 0\.8s unfold n1 start \(Start\)\n {2}at 2s unfold n2 ask \(Enter email\)\n {2}at 3s view box x 0, y 150, w 600, h 400 \(whole nodes inside: n3 found \(Account exists\?\)\)/);
  assert.doesNotMatch(text, /edge:/, '화살표 이름의 가짜 노드는 읽는 글에 없다');
  assert.match(text, / {2}at 6s unfold n3 found \(Account exists\?\)\n {2}at 6\.5s fold n3 found \(Account exists\?\)/);
  // 좁혀 읽을 때는 적지 않는다
  assert.doesNotMatch((await w.reads.readConcept(w.ai, { target: 'n3' })).text, /Recordings/);
  // 선택 설명: 사람이 녹화를 골라 보내면 같은 줄들과 무엇을 하면 되는지를 준다
  const d = callExtra('describeSelection', [await snap(w), { selection: { format: 'aic.flowchart/selection-1', rev: r.revision, nodes: [], edges: [], recordings: ['rec1', 'rec7'], labels: { rec7: 'Recording 7' } }, redrawn: null }]);
  assert.deepEqual([d.targets, d.gone], [['rec1'], ['rec7']]);
  assert.match(d.text, /Selected recordings \(2\)\. The person recorded these on the screen\..*write a playback sequence with sequence\.add/);
  assert.match(d.text, /- \(rec1\) Recording 1: 6 actions over 6\.5 s\n {2}start: folded/);
  assert.match(d.text, /- \(rec7\) Recording 7 \(deleted since\)/);
  assert.doesNotMatch(d.text, /about the whole flowchart/);
  // 녹화를 그대로 재생 순서로 바꾼다. 0.4초 안에 이어진 보는 곳 바꾸기는 하나가 된다
  const made = ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.add', as: '$sq', input: { recording: 'rec1' } }]));
  assert.match(made.summary, /Wrote playback sequence \(sq1\) "Sequence 1", from recording rec1 as it is: /);
  const play = (await content(w, 'sq1'))!.play;
  assert.deepEqual(play.start, RECORDING.start);
  assert.deepEqual(play.steps.map((x: any) => x.do), ['unfold', 'wait', 'unfold', 'wait', 'view', 'wait', 'unfold', 'fold']);
  assert.deepEqual(play.steps[4].target, { box: { x: 10, y: 160, w: 580, h: 380 } });
  const sel = callExtra('describeSelection', [await snap(w), { selection: { format: 'aic.flowchart/selection-1', rev: made.revision, nodes: [], edges: [], sequences: ['sq1'] }, redrawn: null }]);
  assert.match(sel.text, /Selected playback sequences \(1\)\. Change one with sequence\.update:\n- \(sq1\) Sequence 1: 8 steps, [\d.]+ s, plays once, 1280x720 pixels/);
  assert.deepEqual(sel.targets, ['sq1']);
  // 방향을 바꾸면 녹화의 네모가 지금 그림과 맞지 않는다고 적는다
  const lr = ok(await w.apply(w.ai, made.revision, [{ op: 'chart.update', input: { direction: 'LR' } }]));
  const lrText = await flowText(w);
  assert.match(lrText, /- \(rec1\) Recording 1: 6 actions over 6\.5 s\. It was recorded top to bottom and the chart is now left to right, so its boxes are in the old layout and do not match the picture\n/);
  assert.match(lrText, / {2}at 3s view box x 0, y 150, w 600, h 400\n/);
  // 거절과 지우기
  assert.match(fail(await w.apply(w.ai, lr.revision, [{ op: 'recording.add', input: { events: [] } }]), 'INVALID_INPUT').summary, /The recording is empty/);
  assert.match(fail(await w.apply(w.ai, lr.revision, [{ op: 'recording.add', input: { events: [{ at: 1, do: 'spin' }] } }]), 'INVALID_INPUT').summary, /events\[0\]\.do must be "unfold", "fold" or "view"/);
  assert.match(fail(await w.apply(w.ai, lr.revision, [{ op: 'recording.add', input: { events: [{ at: 1, do: 'fold', node: `${FC_SEQ_PREFIX}e3` }] } }]), 'INVALID_INPUT').summary, /events\[0\]\.node: edge:e3 is not a node/);
  const rm = ok(await w.apply(w.ai, lr.revision, [{ op: 'recording.remove', input: { recording: 'rec1' } }]));
  assert.match(rm.summary, /Removed recording \(rec1\) "Recording 1"\./);
  assert.ok(await content(w, 'sq1'), '녹화를 지워도 그것으로 만든 재생 순서는 남는다');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('AI 가 읽는 글: 재생 순서의 단계마다 시각과 대상의 이름을 적고, 고른 상자가 접혀 있었으면 선택 설명에 적는다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.revision, [{ op: 'sequence.add', input: { name: 'Step by step', start: { folded: ALL_FOLDED }, steps: [...STEPS, { do: 'fold', node: 'n3', ease: 'linear', seconds: 0.3 }] } }]));
  const text = await flowText(w);
  assert.match(text, /Playback sequences \(each plays by itself as a moving SVG file; times are seconds from the start\)\n- \(sq1\) Step by step: 8 steps, 6 s, plays once, 1280x720 pixels\n {2}start: folded n1 start \(Start\), n2 ask \(Enter email\), n3 found \(Account exists\?\), n4 send \(Send reset link\); view all\n {2}1\. 0-1s wait 1 s\n {2}2\. 1-1\.6s unfold n1 start \(Start\)\n {2}3\. 1\.6-2\.5s view branch n3 found \(Account exists\?\)\n {2}4\. 1\.6-2\.2s unfold n2 ask \(Enter email\), together with the step before\n {2}5\. 2\.5-4\.5s wait 2 s\n {2}6\. 4\.5-5\.7s view all\n {2}7\. 4\.5-5\.1s unfold n3 found \(Account exists\?\), together with the step before\n {2}8\. 5\.7-6s fold n3 found \(Account exists\?\), linear/);
  const st = await snap(w);
  assert.ok(checkDeterministic(() => runner.call(flowchart, 'project', [st, null, []]), (v) => JSON.stringify(v)));
  // 재생 순서와 녹화는 검사 앞에 오고, 읽는 글은 검사로 끝난다(어디에도 닿지 않는 상자를 하나 더해 검사 알림을 만든다)
  ok(await w.apply(w.ai, r.revision, [{ op: 'node.add', input: { label: 'Lonely' } }]));
  const checked = await flowText(w);
  assert.ok(checked.indexOf('Playback sequences (') > 0 && checked.indexOf('Playback sequences (') < checked.indexOf('Check ('), '검사가 끝에 있다');
  // 고른 상자가 접혀 있었으면 그 뒤를 보지 못하고 말한 것이다
  const d = callExtra('describeSelection', [st, { selection: { format: 'aic.flowchart/selection-1', rev: r.revision, nodes: ['n3', 'n2'], edges: [], folded: ['n3'] }, redrawn: null }]);
  assert.match(d.text, /- \(n3\) found \[decision\][^\n]*It was folded on the person's screen, so the flow after it was not visible\./);
  assert.doesNotMatch(d.text.split('\n').find((l: string) => l.startsWith('- (n2)')), /folded/);
  assert.equal(callExtra('describeSelection', [st, { selection: { format: 'aic.flowchart/selection-1', rev: 'h1', nodes: [], edges: [], folded: 'n3' } }]).error, 'INVALID_INPUT');
});

test('key 가 재생 순서나 녹화의 id 와 같아도 노드를 가리킨다(노드 id, key, 다른 record 의 차례로 본다)', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.revision, [
    { op: 'sequence.add', input: { steps: [] } },
    { op: 'node.add', as: '$n', input: { label: 'Named like a sequence', key: 'sq1' } },
    { op: 'edge.add', input: { from: 'done', to: 'sq1' } },
  ]));
  const e = (await body(w)).edges.at(-1)!;
  assert.deepEqual([e.from, e.to], ['n6', r.ids.$n]);
  const seq = ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'sq1' }] } }]));
  assert.equal((await content(w, 'sq2'))!.play.steps[0].node, r.ids.$n);
  // 화살표 id 꼴은 key 가 되지 못하므로 화살표로 본다
  assert.match(fail(await w.apply(w.ai, seq.revision, [{ op: 'edge.add', input: { from: 'e1', to: 'n2' } }]), 'INVALID_INPUT').summary, /e1 is a edge, not a node/);
});

test('화면 파일의 재생 순서 모듈은 packages/plugin-sdk/src/sequence.js 와 같은 글이다', () => {
  const cut = (text: string) => text.replace(/\r\n/g, '\n').split('// sequence:begin')[1]?.split('// sequence:end')[0];
  const src = cut(fs.readFileSync(new URL('../../plugin-sdk/src/sequence.js', import.meta.url), 'utf8'));
  const ui = cut(fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8'));
  assert.ok(src && src.includes('function animatedSvg'));
  assert.equal(ui, src, 'node packages/plugin-flowchart/build.mjs 로 화면 파일에 다시 넣는다');
});

test('안내: 재생 순서의 안내 글이 AI 안내문과 설명서에 그대로 들어 있고, 순서도의 접기와 녹화 버튼을 알리며, 조작의 예는 그대로 보내면 성공한다', async () => {
  const d = runner.call(flowchart, 'describe', []) as any;
  assert.ok(d.aiGuide.endsWith(SEQUENCE_GUIDE));
  assert.deepEqual(d.views, [
    { summary: d.views[0].summary, input: { sequence: 'Playback sequence id', transparent: d.views[0].input.transparent }, example: { sequence: 'sq1' } },
    { summary: d.views[1].summary, input: { transparent: d.views[1].input.transparent }, example: { transparent: true } },
  ]);
  assert.match(d.aiGuide, /"transparent": true/);
  assert.match(d.aiGuide, /Folding follows the flow\./);
  assert.match(d.aiGuide, /a box that another open path still reaches stays/);
  assert.match(d.aiGuide, /fold every box at the start/);
  assert.match(d.aiGuide, /the red dot record button on the screen records what they fold, unfold and zoom/);
  assert.match(d.aiGuide, /save it yourself with save_output and the view \{ "sequence": id \}/);
  assert.match(d.aiGuide, /Saved files list of the Outputs tab/);
  assert.match(d.aiGuide, /uses the direction of the chart when it is saved or read/);
  const manual = fs.readFileSync(new URL('../docs/manual.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(manual.includes('{ "sequence": "sq1", "transparent": true }'), '설명서에 투명 배경의 view 를 적는다');
  assert.ok(manual.includes(SEQUENCE_GUIDE), '설명서에 SEQUENCE_GUIDE 를 그대로 넣는다');
  const w = await world('sqlite::memory:', [flowchart]);
  await w.apply(w.ai, await w.latest(), d.operations.find((o: any) => o.op === 'flow.mermaid').example);
  const add = ok(await w.apply(w.ai, await w.latest(), d.operations.find((o: any) => o.op === 'sequence.add').example));
  assert.doesNotMatch(add.summary, /Skipped/, '예의 key 는 예의 순서도에 있다');
  ok(await w.apply(w.ai, add.revision, d.operations.find((o: any) => o.op === 'sequence.update').example));
});

test('움직이는 SVG 결과물: view 의 sequence 로 고르고, 스크립트가 없으며 코어의 SVG 검사를 통과하고, 같은 상태면 같은 파일이다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.revision, [
    // 모듈이 실행되는 것으로 잘못 볼 수 있는 글(on 으로 시작하는 낱말과 등호, 쌍점)도 그려져야 한다. 모르는 종류는 작은 이름을 붙인다
    { op: 'node.add', as: '$x', input: { kind: 'my-step', label: 'one = two <b> key: value' } },
    { op: 'edge.add', input: { from: 'done', to: '$x', label: 'onclick=go', line: 'thick' } },
    { op: 'chart.update', input: { title: 'Reset/flow' } },
    // 끝에서 done 을 접어 둔다. 그 뒤의 새 상자는 중간에만 보인다
    { op: 'sequence.add', input: { name: 'Step by step', start: { folded: ALL_FOLDED }, steps: [...STEPS, { do: 'unfold', node: 'n4' }, { do: 'fold', node: 'done' }] } },
  ]));
  const st = await snap(w);
  const out = callExtra('renderOutput', [st, { format: 'svg', revision: 'h3', view: { sequence: 'sq1' } }]);
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
  assert.equal(out.mediaType, 'image/svg+xml; charset=utf-8');
  assert.equal(out.fileName, 'Reset-flow-Step by step.svg');
  assert.match(out.content, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1280" height="720" viewBox="0 0 1280 720">\n<!-- aic\.flowchart 0\.2\.0; revision h3; sequence sq1 -->/);
  assert.deepEqual(out.basis, { revision: 'h3', sequence: 'sq1', seconds: 6.9, skipped: [], direction: 'TB' });
  assert.deepEqual(checkSvg(out.content), { width: 1280, height: 720 });
  assert.doesNotMatch(out.content, /<script|NaN|undefined|Infinity/);
  for (const id of ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7']) assert.ok(out.content.includes(`data-node="${id}"`), id);
  for (const t of ['Start', 'Enter email', 'Account exists?', 'Send reset link', 'Show an error', 'Done', 'yes', 'no', 'try again']) assert.ok(out.content.includes(`>${t}<`), t);
  assert.ok(out.content.includes('one &#61; two &lt;b&gt; key&#58; value'));
  assert.ok(out.content.includes('>onclick&#61;go<'));
  assert.match(out.content, /font-size="10" fill="#6b7280">my-step<\/text>/, '모르는 종류는 작은 이름을 붙인다');
  // 11가지 모양: 판단은 마름모, 입출력은 기운 네모, 시작과 끝은 둥근 막대다
  assert.match(out.content, /data-node="n3"[^>]*>(?:\s*<[^>]+>)*\s*<path d="M[\d.]+ 0L[\d.]+ [\d.]+L[\d.]+ [\d.]+L0 [\d.]+Z" fill="#fdf3d6" stroke="#b98c00"/);
  assert.match(out.content, /data-node="n1"[^]*?<path d="M[^"]*A[^"]*Z" fill="#e3f4e6" stroke="#3a9a4a"/);
  // 선은 화살표 id 로 들어가고 marker 로 머리가 붙는다. 처음에 숨어 있던 선은 d 가 자란다
  assert.match(out.content, /<marker id="fc-arrow" /);
  assert.match(out.content, /<path class="aicsq-edge" data-edge="e2" d="M[^"]+" fill="none" stroke="#6b7280" stroke-width="1\.5" stroke-linecap="round" stroke-linejoin="round" marker-end="url\(#fc-arrow\)"><animate attributeName="d"/);
  assert.match(out.content, /data-edge="e5" d="[^"]+" fill="none" stroke="#6b7280" stroke-width="1\.5" stroke-dasharray="5 4"/);
  assert.match(out.content, /data-edge="e7" d="[^"]+" fill="none" stroke="#6b7280" stroke-width="3"[^>]*marker-end="url\(#fc-arrow-thick\)"/);
  // 화살표 이름은 가짜 노드로 들어간다
  assert.match(out.content, /data-node="edge:e3"[^>]*>[^]*?>yes<\/tspan>/);
  // 접힌 표시: 처음에 접혀 있던 판단(n3)에는 그 하나만 접으면 숨는 상자의 수(send, fail, done, 새 상자 = 4)를 적고, 펴면 숨는다.
  // 끝에 접은 done 의 표시는 끝 모습에서 보이고 숨는 상자 하나를 적는다
  assert.match(out.content, /data-node="n3"[^]*?<g class="aicsq-fold" display="none"><set attributeName="display" to="inline"\/><animate attributeName="opacity"[^>]*\/><circle [^>]*r="10"[^]*?>4<\/text>/);
  assert.match(out.content, /data-node="n6"[^]*?<g class="aicsq-fold"><animate attributeName="opacity"[^>]*\/><circle [^>]*r="10"[^]*?>1<\/text>/);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [st, { format: 'svg', revision: 'h3', view: { sequence: 'sq1' } }]), (v) => JSON.stringify(v)));
  // view 가 없으면 지금처럼 멈춘 그림이다
  const still = callExtra('renderOutput', [st, { format: 'svg', revision: 'h3' }]);
  assert.doesNotMatch(still.content, /<animate/);
  assert.equal(still.fileName, 'Reset-flow.svg');
  // 틀린 view 는 전체를 내지 않고 거절한다
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 'sq9' } }]).error, 'TARGET_NOT_FOUND');
  assert.match(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 'sq9' } }]).summary, /The playback sequences are: sq1/);
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 3 } }]).error, 'INVALID_INPUT');
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: {} }]).error, 'INVALID_INPUT');
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: 'sq1' }]).error, 'INVALID_INPUT');
  assert.equal(callExtra('renderOutput', [st, { format: 'html', view: { sequence: 'sq1' } }]).error, 'UNSUPPORTED_CAPABILITY');
});

test('방향: 움직이는 SVG 는 그릴 때의 순서도 방향으로 그리고, 근거에 방향을 적는다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.revision, [{ op: 'sequence.add', input: { start: { folded: ['n3'] }, steps: [{ do: 'unfold', node: 'n3' }] } }]));
  const tb = callExtra('renderOutput', [await snap(w), { format: 'svg', view: { sequence: 'sq1' } }]);
  ok(await w.apply(w.ai, r.revision, [{ op: 'chart.update', input: { direction: 'LR' } }]));
  const st = await snap(w);
  const lr = callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 'sq1' } }]);
  assert.equal(lr.basis.direction, 'LR');
  assert.notEqual(lr.content, tb.content);
  // 접기 표시는 흐름이 나가는 쪽(왼쪽에서 오른쪽이면 오른쪽 변)에 있다
  const m = layoutOf(await body(w));
  const n3 = m.nodes.find((n) => n.id === 'n3')!;
  const spot = fcFoldSpot({ x: 0, y: 0, w: n3.w, h: n3.h }, 'LR');
  assert.equal(spot.x, Math.round((n3.w + 12) * 10) / 10);
  assert.match(lr.content, new RegExp(`data-node="n3"[^]*?<g class="aicsq-fold"[^>]*>[^]*?<circle cx="${spot.x}" cy="${spot.y}" r="10"`));
});

test('투명 배경: view 의 transparent 가 참이면 배경 네모가 없고, 거짓이거나 없으면 전과 같은 파일이며, 참이나 거짓이 아니면 거절한다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.revision, [{ op: 'sequence.add', input: { start: { folded: ALL_FOLDED }, steps: STEPS } }]));
  const st = await snap(w);
  const render = (view?: unknown) => callExtra('renderOutput', [st, { format: 'svg', revision: 'h3', ...(view === undefined ? {} : { view }) }]);
  const white = render({ sequence: 'sq1' });
  const clear = render({ sequence: 'sq1', transparent: true });
  assert.equal(clear.ok, true, JSON.stringify(clear).slice(0, 300));
  assert.match(white.content, /<rect class="aicsq-background" width="1280" height="720" fill="#ffffff"\/>/);
  assert.doesNotMatch(clear.content, /aicsq-background/);
  assert.equal(clear.content, white.content.replace('\n<rect class="aicsq-background" width="1280" height="720" fill="#ffffff"/>', ''));
  assert.deepEqual(clear.basis, { ...white.basis, transparent: true });
  assert.deepEqual(checkSvg(clear.content), { width: 1280, height: 720 });
  assert.deepEqual(render({ sequence: 'sq1', transparent: false }), white);
  assert.equal('transparent' in white.basis, false);
  // 멈춘 SVG: transparent 하나만 주면 전체 그림이다. 빼거나 거짓이면 전과 바이트까지 같다
  const still = render();
  const stillClear = render({ transparent: true });
  assert.equal(stillClear.ok, true);
  assert.doesNotMatch(stillClear.content, /<animate/);
  assert.match(still.content, /\n<rect width="[\d.]+" height="[\d.]+" fill="#ffffff"\/>\n/);
  assert.equal(stillClear.content, still.content.replace(/\n<rect width="[\d.]+" height="[\d.]+" fill="#ffffff"\/>/, ''));
  assert.deepEqual(stillClear.basis, { ...still.basis, transparent: true });
  assert.deepEqual(render({ transparent: false }), still);
  for (const bad of ['yes', 1, null, {}]) {
    const r = render({ sequence: 'sq1', transparent: bad });
    assert.equal(r.error, 'INVALID_INPUT', JSON.stringify(bad));
    assert.equal(r.summary, 'view.transparent must be true or false');
    assert.equal(render({ transparent: bad }).error, 'INVALID_INPUT', JSON.stringify(bad));
  }
  assert.equal(render({ sequence: 'sq9', transparent: true }).error, 'TARGET_NOT_FOUND');
});

test('QuickJS(격리 실행기)와 V8 이 같은 글자를 낸다: 논리가 저장하는 파일과 화면의 미리보기가 같은 그림이다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w, MERGE);
  ok(await w.apply(w.ai, s.revision, [{ op: 'sequence.add', input: { start: { folded: ['s', 'd', 'a', 'b', 'x', 'm'], view: 'all' }, steps: [
    { do: 'unfold', node: 's' }, { do: 'view', target: { node: 'd' } }, { do: 'unfold', node: 'd', together: true }, { do: 'unfold', node: 'a' }, { do: 'unfold', node: 'x' },
    { do: 'view', target: 'all', seconds: 1 }, { do: 'unfold', node: 'm', together: true }, { do: 'fold', node: 'd' },
  ] } }]));
  const st = await snap(w);
  const file = callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 'sq1', transparent: true } }]);
  assert.equal(file.ok, true, JSON.stringify(file).slice(0, 300));
  const b = await body(w);
  const parts = fcSequenceParts(layoutOf(b), { width: 1280, height: 720 }, true);
  const v8 = animatedSvg(b.sequences[0].play, parts.world, parts.draw);
  assert.ok(v8.ok);
  assert.equal(file.content.replace(/\n<!--[^\n]*-->/, ''), v8.svg);
});

test('움직임을 모르는 프로그램은 마지막 모습을 그린다: PNG 로 그리면 끝에 편 상자가 보인다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.revision, [{ op: 'sequence.add', input: { start: { folded: ALL_FOLDED }, steps: [...STEPS, { do: 'unfold', node: 'n4' }] } }]));
  const out = callExtra('renderOutput', [await snap(w), { format: 'svg', view: { sequence: 'sq1' } }]);
  const png = await svgToPng(out.content, { side: 640 });
  assert.deepEqual([png.width, png.height], [640, 360]);
  assert.ok(png.bytes.length > 3000, '빈 그림이 아니다');
  // 처음 모습(시작 상자 하나)만 그리는 재생 순서보다 끝 모습이 더 많이 그려진다
  const first = await svgToPng(callExtra('renderOutput', [await snap(w), { format: 'svg', view: { sequence: 'sq1' } }]).content.replace(/<(animate|animateTransform|set)\b[^>]*\/>/g, ''), { side: 640 });
  assert.equal(first.bytes.length, png.bytes.length, '움직임을 지운 그림과 같다(마지막 모습)');
});

test('큰 순서도(노드 300, 화살표 543, 단계 200)의 움직이는 SVG 도 격리 실행기의 시간 안에 만든다', () => {
  const records: StateSnapshot['records'] = { chart1: { id: 'chart1', type: 'chart', owner: 'p1', content: { title: 'Big', direction: 'TB' } } };
  for (let i = 1; i <= 300; i += 1) records[`n${i}`] = { id: `n${i}`, type: 'node', owner: 'p1', content: { key: `n${i}`, kind: i === 1 ? 'start' : 'process', label: `Step number ${i}` } };
  const edges: Array<[number, number, string]> = [];
  for (let i = 1; i < 300; i += 1) edges.push([i, i + 1, '']);
  for (let i = 5; i <= 300; i += 3) edges.push([i, i - 3, 'retry']);
  for (let i = 1; i <= 290; i += 2) edges.push([i, i + 6, 'skip']);
  edges.forEach(([a, b, label], k) => { records[`e${k + 1}`] = { id: `e${k + 1}`, type: 'edge', owner: 'p1', content: { from: `n${a}`, to: `n${b}`, label, line: 'solid' } }; });
  const folded = [];
  for (let i = 1; i <= 300; i += 1) folded.push(`n${i}`);
  const steps = [];
  for (let i = 1; i <= 100; i += 1) steps.push({ do: 'unfold', node: `n${i}` }, { do: 'view', target: { node: `n${i + 1}`, with: 'node' }, together: true });
  const play = checkSequence({ start: { folded, view: 'all' }, steps });
  assert.ok(play.ok);
  records.sq1 = { id: 'sq1', type: 'sequence', owner: 'p1', content: { name: 'Long', width: 1280, height: 720, play: play.sequence } };
  const t0 = Date.now();
  const out = callExtra('renderOutput', [{ records }, { format: 'svg', view: { sequence: 'sq1' } }]);
  const ms = Date.now() - t0;
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
  console.log(`      격리 실행기에서 노드 300, 화살표 ${edges.length}, 단계 200: ${ms} ms, ${Math.round(out.content.length / 1024)} KB`);
  // 전체 읽기(재생 순서의 시각 계산)도 한도 안이다
  const read = callExtra('project', [{ records }, null, []]);
  assert.match(read.text, /- \(sq1\) Long: 200 steps/);
});
