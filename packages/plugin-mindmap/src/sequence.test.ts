// 마인드맵의 재생 순서와 녹화(032 39절). 조작과 검사, AI 가 읽는 글, 선택 설명, 움직이는 SVG 결과물을 실제 코어 엔진과 격리 실행기에서 본다.
// 움직임의 계산은 공통 모듈(@aic/plugin-sdk/sequence)의 시험이 본다. 여기서는 마인드맵이 준 배치와 그리기가 그 모듈에서 도는지를 본다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkDeterministic, type StateSnapshot } from '@aic/plugin-sdk';
import { SEQUENCE_GUIDE, animatedSvg, sequenceTimeline } from '@aic/plugin-sdk/sequence';
import { pluginSnapshot } from '../../core/src/index.ts';
import { checkSvg } from '../../core/src/files/svg.ts';
import { svgToPng, stopPngRenderer } from '../../core/src/render/png.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { layoutMap, mmSequenceParts } from './layout.js';
import { mindmap } from './load.ts';
import type { ScreenData } from './logic.ts';

after(() => stopPngRenderer());

const snap = (w: World, who: 'ai' | 'human' = 'ai'): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w[who].participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(mindmap, method as 'describe', args as []) as any;
const content = async (w: World, id: string) => (await snap(w)).records[id]?.content as Record<string, any> | undefined;
const mapText = async (w: World) => (await w.reads.readConcept(w.ai)).text.split('\nMemo box')[0].replace(/ \*/g, '');

async function sample(w: World) {
  const r = ok(
    await w.apply(w.ai, w.first, [
      { op: 'node.add', as: '$가운데', input: { title: '새 소설의 세계' } },
      { op: 'node.add', as: '$인물', input: { parent: '$가운데', title: '인물' } },
      { op: 'node.add', as: '$장소', input: { parent: '$가운데', title: '장소' } },
      { op: 'node.add', as: '$주인공', input: { parent: '$인물', title: '주인공' } },
      { op: 'node.add', as: '$적대자', input: { parent: '$인물', title: '적대자' } },
      { op: 'node.add', as: '$항구', input: { parent: '$장소', title: '항구 도시' } },
      { op: 'link.add', as: '$선', input: { from: '$적대자', to: '$항구', label: '지배한다' } },
    ]),
  );
  return { ...r.ids, rev: r.revision } as Record<string, string> & { rev: string };
}

const STEPS = [
  { do: 'wait', seconds: 1 },
  { do: 'view', target: { node: 'n2' } },
  { do: 'unfold', node: 'n2', together: true },
  { do: 'wait', seconds: 2 },
  { do: 'view', target: 'all', seconds: 1.2 },
  { do: 'unfold', node: 'n3', together: true },
];

test('재생 순서 쓰기: 빠진 칸을 채워 두고, 요약에 단계 수와 길이를 적으며, 이름을 빼면 번호를 붙인다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', as: '$sq', input: { name: '인물 먼저', start: { folded: ['n2', 'n3'] }, steps: STEPS } }]));
  assert.equal(r.ids.$sq, 'sq1');
  assert.match(r.summary, /Wrote playback sequence \(sq1\) "인물 먼저": 6 steps, 5\.1 s, plays once\./);
  const c = (await content(w, 'sq1'))!;
  assert.deepEqual([c.name, c.width, c.height], ['인물 먼저', 1280, 720]);
  assert.deepEqual(c.play.start, { folded: ['n2', 'n3'], view: 'all' });
  assert.deepEqual(c.play.steps[1], { do: 'view', target: { node: 'n2', with: 'branch' }, seconds: 0.9, ease: 'ease-in-out', together: false });
  assert.deepEqual([c.play.loop, c.play.hold], [false, 0]);
  // 이름을 빼면 번호 붙은 이름. start 를 빼면 접힌 것 없이 전체 보기다
  const two = ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'n2' }], loop: true, width: 800, height: 600 } }]));
  const c2 = (await content(w, 'sq2'))!;
  assert.deepEqual([c2.name, c2.width, c2.height, c2.play.loop, c2.play.hold], ['Sequence 2', 800, 600, true, 2]);
  assert.match(two.summary, /repeats after 2 s/);
  // 화면이 받는 데이터와 대상 이름
  const body = (await w.reads.readConcept(w.ai)).body as ScreenData;
  assert.deepEqual(body.sequences.map((x) => [x.id, x.name, x.play.steps.length]), [['sq1', '인물 먼저', 6], ['sq2', 'Sequence 2', 1]]);
  assert.deepEqual(body.recordings, []);
  assert.deepEqual(runner.call(mindmap, 'resolveTarget', [await snap(w), { id: 'sq1' }] as never), { found: true, label: 'Playback sequence sq1: 인물 먼저' });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('재생 순서의 거절: 공통 모듈의 영어 문장을 그대로 돌려주고, 없는 노드는 거절하지 않고 건너뛴다고 알린다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const bad = (input: Record<string, unknown>) => w.apply(w.ai, s.rev, [{ op: 'sequence.add', input }]);
  assert.match(fail(await bad({ steps: [{ do: 'jump', node: 'n2' }] }), 'INVALID_INPUT').summary, /steps\[0\]\.do must be "unfold", "fold", "view" or "wait" \(got "jump"\)\./);
  assert.match(fail(await bad({ steps: [{ do: 'unfold', node: 'n2', speed: 2 }] }), 'INVALID_INPUT').summary, /steps\[0\] has an unknown field "speed"/);
  assert.match(fail(await bad({}), 'INVALID_INPUT').summary, /needs "steps", a list of steps/);
  assert.match(fail(await bad({ steps: [], start: { view: { node: 3 } } }), 'INVALID_INPUT').summary, /start\.view\.node must be a node id/);
  assert.match(fail(await bad({ steps: [], width: 20 }), 'INVALID_INPUT').summary, /width must be a whole number of pixels from 160 to 3840/);
  assert.match(fail(await bad({ steps: [], name: '   ' }), 'INVALID_INPUT').summary, /The name is empty/);
  assert.match(fail(await bad({ steps: [], recording: 'rec9' }), 'INVALID_INPUT').summary, /either recording .* or start and steps, not both/);
  assert.equal((await mapText(w)).includes('Playback sequences'), false, '거절한 것은 남지 않는다');
  // 없는 노드를 가리키는 단계는 받되 건너뛴다고 적는다
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { start: { folded: ['n99'] }, steps: [{ do: 'unfold', node: 'n2' }, { do: 'unfold', node: 'n77' }] } }]));
  assert.match(r.summary, /Skipped because the node does not exist: start \(n99\), step 2 \(n77\)\./);
  assert.match(await mapText(w), / {2}2\. unfold n77 \(no such node\) \(skipped: the node does not exist\)/);
  // 노드를 지우면 그 노드를 가리키던 단계가 건너뛰는 단계로 보인다
  const gone = ok(await w.apply(w.ai, r.revision, [{ op: 'node.remove', input: { node: s.$주인공 } }, { op: 'sequence.update', input: { sequence: 'sq1', steps: [{ do: 'view', target: { node: s.$주인공, with: 'node' } }] } }]));
  assert.match(gone.summary, /Skipped because the node does not exist: start \(n99\), step 1 \(n4\)/);
});

test('재생 순서 고치기와 지우기: 준 칸만 바뀌고, 되풀이를 켜면 쉬는 시간의 기본 값이 들어간다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { name: '처음', start: { folded: ['n2'] }, steps: STEPS } }]));
  const a = ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', loop: true } }]));
  let c = (await content(w, 'sq1'))!;
  assert.deepEqual([c.name, c.play.loop, c.play.hold, c.play.steps.length, c.play.start.folded], ['처음', true, 2, 6, ['n2']]);
  assert.match(a.summary, /Changed playback sequence \(sq1\) "처음" \(loop\): 6 steps, 5\.1 s, repeats after 2 s\./);
  const b = ok(await w.apply(w.ai, a.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', name: '둘째', steps: STEPS.slice(0, 3), hold: 4 } }]));
  c = (await content(w, 'sq1'))!;
  assert.deepEqual([c.name, c.play.loop, c.play.hold, c.play.steps.length], ['둘째', true, 4, 3]);
  const off = ok(await w.apply(w.ai, b.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', loop: false } }]));
  assert.equal((await content(w, 'sq1'))!.play.loop, false);
  assert.match(fail(await w.apply(w.ai, off.revision, [{ op: 'sequence.update', input: { sequence: 'sq1' } }]), 'INVALID_INPUT').summary, /There is nothing to change/);
  assert.match(fail(await w.apply(w.ai, off.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', steps: [{ do: 'wait' }] } }]), 'INVALID_INPUT').summary, /steps\[0\]\.seconds must be a number of seconds/);
  fail(await w.apply(w.ai, off.revision, [{ op: 'sequence.update', input: { sequence: 'n2', loop: true } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, off.revision, [{ op: 'sequence.remove', input: { sequence: 'sq9' } }]), 'TARGET_NOT_FOUND');
  const rm = ok(await w.apply(w.ai, off.revision, [{ op: 'sequence.remove', input: { sequence: 'sq1' } }]));
  assert.match(rm.summary, /Removed playback sequence \(sq1\) "둘째"\./);
  assert.equal(await content(w, 'sq1'), undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

const RECORDING = {
  start: { folded: ['n2', 'n3'], view: { box: { x: -400, y: -300, w: 800, h: 600 } } },
  events: [
    { at: 800, do: 'unfold', node: 'n2' },
    { at: 3000, do: 'view', box: { x: 0, y: -200, w: 500, h: 400 } },
    { at: 3200, do: 'view', box: { x: 20, y: -180, w: 460, h: 360 } },
    { at: 6000, do: 'unfold', node: 'n3' },
    { at: 6500, do: 'fold', node: 'n3' },
  ],
};

test('녹화: 화면이 보낸 것을 record 로 두고, AI 가 읽는 글에 시각과 한 일과 그때 보이던 노드를 적는다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'recording.add', as: '$rec', input: RECORDING }]));
  assert.equal(r.ids.$rec, 'rec1');
  assert.match(r.summary, /Saved recording \(rec1\) "Recording 1": 5 actions over 6\.5 s\./);
  const c = (await content(w, 'rec1'))!;
  assert.deepEqual(c.recording.start, RECORDING.start);
  assert.deepEqual(c.recording.events, RECORDING.events);
  const text = await mapText(w);
  assert.match(text, /Recordings \(what the person did on the screen; boxes are in layout units with the center of the center topic at 0, 0\)\n- \(rec1\) Recording 1: 5 actions over 6\.5 s\n {2}start: folded n2 \(인물\), n3 \(장소\); view box x -400, y -300, w 800, h 600 \(everything shown at that moment is inside\)\n {2}at 0\.8s unfold n2 \(인물\)\n {2}at 3s view box x 0, y -200, w 500, h 400 \(whole nodes inside: n2 \(인물\), n4 \(주인공\), n5 \(적대자\)\)/);
  assert.match(text, / {2}at 6s unfold n3 \(장소\)\n {2}at 6\.5s fold n3 \(장소\)/);
  // 좁혀 읽을 때는 적지 않는다
  assert.doesNotMatch((await w.reads.readConcept(w.ai, { target: s.$인물 })).text, /Recordings/);
  // 선택 설명: 사람이 녹화를 골라 보내면 같은 줄들과 무엇을 하면 되는지를 준다
  const d = callExtra('describeSelection', [await snap(w), { selection: { format: 'aic.mindmap/selection-1', rev: r.revision, nodes: [], links: [], recordings: ['rec1', 'rec7'], labels: { rec7: 'Recording 7' } }, redrawn: null }]);
  assert.deepEqual([d.targets, d.gone], [['rec1'], ['rec7']]);
  assert.match(d.text, /Selected recordings \(2\)\. The person recorded these on the screen\..*write a playback sequence with sequence\.add/);
  assert.match(d.text, /- \(rec1\) Recording 1: 5 actions over 6\.5 s\n {2}start: folded/);
  assert.match(d.text, /- \(rec7\) Recording 7 \(deleted since\)/);
  assert.doesNotMatch(d.text, /about the whole picture/);
  // 녹화를 그대로 재생 순서로 바꾼다. 0.4초 안에 이어진 보는 곳 바꾸기는 하나가 된다
  const made = ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.add', as: '$sq', input: { recording: 'rec1' } }]));
  assert.match(made.summary, /Wrote playback sequence \(sq1\) "Sequence 1", from recording rec1 as it is: /);
  const play = (await content(w, 'sq1'))!.play;
  assert.deepEqual(play.start, RECORDING.start);
  assert.deepEqual(play.steps.map((x: any) => x.do), ['unfold', 'wait', 'view', 'wait', 'unfold', 'fold']);
  assert.deepEqual(play.steps[2].target, { box: { x: 20, y: -180, w: 460, h: 360 } });
  const sel = callExtra('describeSelection', [await snap(w), { selection: { format: 'aic.mindmap/selection-1', rev: made.revision, nodes: [], links: [], sequences: ['sq1'] }, redrawn: null }]);
  assert.match(sel.text, /Selected playback sequences \(1\)\. Change one with sequence\.update:\n- \(sq1\) Sequence 1: 6 steps, [\d.]+ s, plays once, 1280x720 pixels/);
  assert.deepEqual(sel.targets, ['sq1']);
  // 거절과 지우기
  assert.match(fail(await w.apply(w.ai, made.revision, [{ op: 'recording.add', input: { events: [] } }]), 'INVALID_INPUT').summary, /The recording is empty/);
  assert.match(fail(await w.apply(w.ai, made.revision, [{ op: 'recording.add', input: { events: [{ at: 1, do: 'spin' }] } }]), 'INVALID_INPUT').summary, /events\[0\]\.do must be "unfold", "fold" or "view"/);
  const rm = ok(await w.apply(w.ai, made.revision, [{ op: 'recording.remove', input: { recording: 'rec1' } }]));
  assert.match(rm.summary, /Removed recording \(rec1\) "Recording 1"\./);
  assert.ok(await content(w, 'sq1'), '녹화를 지워도 그것으로 만든 재생 순서는 남는다');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('AI 가 읽는 글: 재생 순서의 단계마다 시각과 대상의 이름을 적는다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { name: '인물 먼저', start: { folded: ['n2', 'n3'] }, steps: [...STEPS, { do: 'fold', node: 'n2', ease: 'linear', seconds: 0.3 }] } }]));
  const text = await mapText(w);
  assert.match(text, /Playback sequences \(each plays by itself as a moving SVG file; times are seconds from the start\)\n- \(sq1\) 인물 먼저: 7 steps, 5\.4 s, plays once, 1280x720 pixels\n {2}start: folded n2 \(인물\), n3 \(장소\); view all\n {2}1\. 0-1s wait 1 s\n {2}2\. 1-1\.9s view branch n2 \(인물\)\n {2}3\. 1-1\.6s unfold n2 \(인물\), together with the step before\n {2}4\. 1\.9-3\.9s wait 2 s\n {2}5\. 3\.9-5\.1s view all\n {2}6\. 3\.9-4\.5s unfold n3 \(장소\), together with the step before\n {2}7\. 5\.1-5\.4s fold n2 \(인물\), linear/);
  const st = await snap(w);
  assert.ok(checkDeterministic(() => runner.call(mindmap, 'project', [st, null, []]), (v) => JSON.stringify(v)));
});

test('화면 파일의 재생 순서 모듈은 packages/plugin-sdk/src/sequence.js 와 같은 글이다', () => {
  const cut = (text: string) => text.replace(/\r\n/g, '\n').split('// sequence:begin')[1]?.split('// sequence:end')[0];
  const src = cut(fs.readFileSync(new URL('../../plugin-sdk/src/sequence.js', import.meta.url), 'utf8'));
  const ui = cut(fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8'));
  assert.ok(src && src.includes('function animatedSvg'));
  assert.equal(ui, src, 'node packages/plugin-mindmap/build.mjs 로 화면 파일에 다시 넣는다');
});

test('안내: 재생 순서의 안내 글이 AI 안내문과 설명서에 그대로 들어 있고, 조작의 예는 그대로 보내면 성공한다', async () => {
  const d = runner.call(mindmap, 'describe', []) as any;
  assert.ok(d.aiGuide.endsWith(SEQUENCE_GUIDE));
  assert.deepEqual(d.views, [
    { summary: d.views[0].summary, input: { sequence: 'Playback sequence id', transparent: d.views[0].input.transparent }, example: { sequence: 'sq1' } },
    { summary: d.views[1].summary, input: { transparent: d.views[1].input.transparent }, example: { transparent: true } },
  ]);
  assert.match(d.aiGuide, /"transparent": true/);
  const manual = fs.readFileSync(new URL('../docs/manual.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(manual.includes('{ "sequence": "sq1", "transparent": true }'), '설명서에 투명 배경의 view 를 적는다');
  assert.ok(manual.includes(SEQUENCE_GUIDE), '설명서에 SEQUENCE_GUIDE 를 그대로 넣는다');
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const add = ok(await w.apply(w.ai, s.rev, d.operations.find((o: any) => o.op === 'sequence.add').example));
  ok(await w.apply(w.ai, add.revision, d.operations.find((o: any) => o.op === 'sequence.update').example));
});

test('움직이는 SVG 결과물: view 의 sequence 로 고르고, 스크립트가 없으며 코어의 SVG 검사를 통과하고, 같은 상태면 같은 파일이다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [
    // 모듈이 실행되는 것으로 잘못 볼 수 있는 이름(on 으로 시작하는 낱말과 등호)도 그려져야 한다
    { op: 'node.add', input: { parent: s.$장소, title: 'one = two <b>' } },
    { op: 'sequence.add', input: { name: '인물 먼저', start: { folded: ['n2', 'n3'] }, steps: STEPS } },
  ]));
  const st = await snap(w);
  const out = callExtra('renderOutput', [st, { format: 'svg', revision: 'h3', view: { sequence: 'sq1' } }]);
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
  assert.equal(out.mediaType, 'image/svg+xml; charset=utf-8');
  assert.equal(out.fileName, '새 소설의 세계-인물 먼저.svg');
  assert.match(out.content, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1280" height="720" viewBox="0 0 1280 720">\n<!-- aic\.mindmap 0.2.8; revision h3; sequence sq1 -->/);
  assert.deepEqual(out.basis, { root: 'n1', revision: 'h3', sequence: 'sq1', seconds: 5.1, skipped: [] });
  assert.deepEqual(checkSvg(out.content), { width: 1280, height: 720 });
  assert.doesNotMatch(out.content, /<script|NaN|undefined|Infinity/);
  for (const id of ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7']) assert.ok(out.content.includes(`data-node="${id}"`), id);
  for (const title of ['새 소설의 세계', '인물', '주인공', '항구 도시']) assert.ok(out.content.includes(`>${title}<`), title);
  assert.ok(out.content.includes('one &#61; two &lt;b&gt;'));
  // 가지 선은 아래 노드의 id, 연결선은 연결선의 id 로 들어가고 화살표가 붙는다. 두 끝이 처음에는 접혀 있으므로 나타나는 움직임이 있다
  assert.match(out.content, /<path class="aicsq-edge" data-edge="n4" d="M[^"]+ C[^"]+"/);
  assert.match(out.content, /<path class="aicsq-edge" data-edge="ln1" d="M[^"]+ Q[^"]+" fill="none" stroke="#6b7280" stroke-width="1\.5" stroke-dasharray="5 4" marker-end="url\(#mm-arrow\)"><animate attributeName="d"/);
  assert.match(out.content, /<animateTransform attributeName="transform" type="translate" dur="5\.1s" fill="freeze"/);
  // 접힌 표시는 처음에 접혀 있던 노드에만 있고 그 아래 노드의 수를 적는다
  assert.match(out.content, /data-node="n2"[^]*?<g class="aicsq-fold" display="none">[^]*?>2<\/text>/);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [st, { format: 'svg', revision: 'h3', view: { sequence: 'sq1' } }]), (v) => JSON.stringify(v)));
  // view 가 없으면 지금처럼 멈춘 그림이다
  const still = callExtra('renderOutput', [st, { format: 'svg', revision: 'h3' }]);
  assert.doesNotMatch(still.content, /<animate/);
  // 틀린 view 는 전체를 내지 않고 거절한다
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 'sq9' } }]).error, 'TARGET_NOT_FOUND');
  assert.match(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 'sq9' } }]).summary, /The playback sequences are: sq1/);
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 3 } }]).error, 'INVALID_INPUT');
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: {} }]).error, 'INVALID_INPUT');
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: 'sq1' }]).error, 'INVALID_INPUT');
  assert.equal(callExtra('renderOutput', [st, { format: 'html', view: { sequence: 'sq1' } }]).error, 'UNSUPPORTED_CAPABILITY');
});

test('투명 배경: view 의 transparent 가 참이면 배경 네모가 없고, 거짓이거나 없으면 전과 같은 파일이며, 참이나 거짓이 아니면 거절한다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { start: { folded: ['n2', 'n3'] }, steps: STEPS } }]));
  const st = await snap(w);
  const render = (view?: unknown) => callExtra('renderOutput', [st, { format: 'svg', revision: 'h3', ...(view === undefined ? {} : { view }) }]);
  // 움직이는 SVG
  const white = render({ sequence: 'sq1' });
  const clear = render({ sequence: 'sq1', transparent: true });
  assert.equal(clear.ok, true, JSON.stringify(clear).slice(0, 300));
  assert.match(white.content, /<rect class="aicsq-background" width="1280" height="720" fill="#ffffff"\/>/);
  assert.doesNotMatch(clear.content, /aicsq-background/);
  // 배경 네모 한 줄만 빠지고 나머지는 같다
  assert.equal(clear.content, white.content.replace('\n<rect class="aicsq-background" width="1280" height="720" fill="#ffffff"/>', ''));
  assert.deepEqual(clear.basis, { ...white.basis, transparent: true });
  assert.deepEqual(checkSvg(clear.content), { width: 1280, height: 720 });
  assert.deepEqual(render({ sequence: 'sq1', transparent: false }), white);
  assert.equal('transparent' in white.basis, false);
  assert.ok(checkDeterministic(() => render({ sequence: 'sq1', transparent: true }), (v) => JSON.stringify(v)));
  // 멈춘 SVG: transparent 하나만 주면 전체 그림이다
  const still = render();
  const stillClear = render({ transparent: true });
  assert.equal(stillClear.ok, true);
  assert.doesNotMatch(stillClear.content, /<animate/);
  assert.match(still.content, /\n<rect width="\d+" height="\d+" fill="#ffffff"\/>\n/);
  assert.equal(stillClear.content, still.content.replace(/\n<rect width="\d+" height="\d+" fill="#ffffff"\/>/, ''));
  assert.deepEqual(stillClear.basis, { ...still.basis, transparent: true });
  assert.deepEqual(render({ transparent: false }), still);
  assert.equal(stillClear.fileName, still.fileName);
  // 참이나 거짓이 아닌 값은 거절한다
  for (const bad of ['yes', 1, null, {}]) {
    const r = render({ sequence: 'sq1', transparent: bad });
    assert.equal(r.error, 'INVALID_INPUT', JSON.stringify(bad));
    assert.equal(r.summary, 'view.transparent must be true or false');
    assert.equal(render({ transparent: bad }).error, 'INVALID_INPUT', JSON.stringify(bad));
  }
  // 재생 순서가 틀리면 투명을 주어도 그대로 거절한다
  assert.equal(render({ sequence: 'sq9', transparent: true }).error, 'TARGET_NOT_FOUND');
});

test('가운데 주제를 접은 채 시작해 펴는 재생 순서: 가운데 하나에서 시작해 모두 나오고, 접힌 표시는 가운데의 아래쪽 가운데에 있다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { name: '가운데부터', start: { folded: [s.$가운데] }, steps: [{ do: 'unfold', node: s.$가운데 }] } }]));
  assert.match(r.summary, /1 step, 0\.6 s, plays once/);
  assert.doesNotMatch(r.summary, /Skipped/);
  assert.match(await mapText(w), / {2}start: folded n1 \(새 소설의 세계\); view all\n {2}1\. 0-0\.6s unfold n1 \(새 소설의 세계\)/);
  // 시작은 가운데 하나, 끝은 모두 편 그림이다
  const body = (await w.reads.readConcept(w.ai)).body as ScreenData;
  const { world: sw } = mmSequenceParts(body.nodes, body.links);
  assert.deepEqual([Object.keys(sw.layout([s.$가운데]).boxes), sw.layout([s.$가운데]).edges], [[s.$가운데], []]);
  const tl = sequenceTimeline({ start: { folded: [s.$가운데] }, steps: [{ do: 'unfold', node: s.$가운데 }] }, sw);
  assert.ok(tl.ok);
  assert.deepEqual([tl.start.folded, tl.end.folded], [[s.$가운데], []]);
  assert.ok(tl.end.view.w > tl.start.view.w, '편 뒤에는 넓어진 그림에 맞춘다');
  const out = callExtra('renderOutput', [await snap(w), { format: 'svg', revision: 'h3', view: { sequence: 'sq1' } }]);
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
  assert.deepEqual(out.basis.skipped, []);
  assert.deepEqual(checkSvg(out.content), { width: 1280, height: 720 });
  for (const id of ['n1', 'n2', 'n3', 'n4', 'n5', 'n6']) assert.ok(out.content.includes(`data-node="${id}"`), id);
  // 가운데의 접힌 표시는 처음에 보이다가 펴면서 사라지고(끝 모습에서는 숨는다) 아래 노드 5개를 적으며, 동그라미는 노드의 아래쪽 가운데(너비의 절반, 높이 + 12)에 있다
  const n1 = layoutMap(body.nodes, body.links, {}).nodes[0];
  const mark = out.content.match(/data-node="n1"[^]*?<g class="aicsq-fold"[^>]*><set attributeName="display" to="inline"\/><animate attributeName="opacity" [^>]*values="1;0"[^>]*\/><circle cx="([\d.]+)" cy="([\d.]+)" r="10"[^]*?>5<\/text>/);
  assert.ok(mark, out.content.slice(out.content.indexOf('data-node="n1"'), out.content.indexOf('data-node="n1"') + 1500));
  assert.deepEqual([Number(mark[1]), Number(mark[2])], [Math.round((n1.w / 2) * 10) / 10, Math.round((n1.h + 12) * 10) / 10]);
  // 다른 노드의 접힌 표시는 지금처럼 바깥쪽 옆이다
  ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', start: { folded: [s.$인물] }, steps: [{ do: 'unfold', node: s.$인물 }] } }]));
  const right = callExtra('renderOutput', [await snap(w), { format: 'svg', view: { sequence: 'sq1' } }]);
  const n2 = layoutMap(body.nodes, body.links, {}).nodes.find((n) => n.id === s.$인물)!;
  assert.match(right.content, new RegExp(`data-node="n2"[^]*?<g class="aicsq-fold"[^>]*>[^]*?<circle cx="${n2.w + 12}" cy="${Math.round((n2.h / 2) * 10) / 10}" r="10"`));
});

test('움직임을 모르는 프로그램은 마지막 모습을 그린다: PNG 로 그리면 끝에 편 노드가 보인다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { start: { folded: ['n2', 'n3'] }, steps: STEPS } }]));
  const out = callExtra('renderOutput', [await snap(w), { format: 'svg', view: { sequence: 'sq1' } }]);
  const png = await svgToPng(out.content, { side: 640 });
  assert.deepEqual([png.width, png.height], [640, 360]);
  assert.ok(png.bytes.length > 3000, '빈 그림이 아니다');
});

test('배치와 그리기: 가운데 주제는 접어도 움직이지 않고, 선의 명령은 어느 상태에서나 같으며, 보는 곳이 노드를 따라간다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  await sample(w);
  const body = (await w.reads.readConcept(w.ai)).body as ScreenData;
  const { world: sw, draw } = mmSequenceParts(body.nodes, body.links, { width: 800, height: 600 });
  const open = sw.layout([]);
  const shut = sw.layout(['n2', 'n3']);
  const center = (b: { x: number; y: number; w: number; h: number }) => [b.x + b.w / 2, b.y + b.h / 2];
  assert.deepEqual(center(open.boxes.n1), [0, 0]);
  assert.deepEqual(center(shut.boxes.n1), [0, 0]);
  assert.deepEqual(Object.keys(shut.boxes).sort(), ['n1', 'n2', 'n3']);
  assert.deepEqual(open.edges.map((e) => e.id), ['n2', 'n4', 'n5', 'n3', 'n6', 'ln1']);
  assert.deepEqual(shut.edges.map((e) => e.id), ['n2', 'n3'], '한 끝이 접혀 보이지 않는 연결선은 그리지 않는다');
  assert.equal(sw.parentOf('n4'), 'n2');
  assert.equal(sw.parentOf('n1'), null);
  const sig = (d: string) => d.replace(/[^A-Za-z]/g, '');
  for (const L of [open, shut]) for (const e of L.edges) assert.equal(sig(draw.edge(L.boxes[e.from], L.boxes[e.to], e)), e.id === 'ln1' ? 'MQ' : 'MC');
  // 겹친 두 네모 사이에서도 연결선의 path 는 같은 명령이다(접힌 끝은 위 노드의 가운데에 놓인다)
  assert.equal(sig(draw.edge(open.boxes.n2, open.boxes.n2, { id: 'ln1', from: 'n5', to: 'n6', kind: 'link' })), 'MQ');
  // 왼쪽 가지의 선은 위 노드의 왼쪽 변에서 나온다
  assert.ok(draw.edge(open.boxes.n1, open.boxes.n3, open.edges[3]).startsWith(`M${open.boxes.n1.x} `));
  const seq = { start: { folded: ['n2', 'n3'], view: { node: 'n2' } }, steps: [{ do: 'unfold', node: 'n2' }] };
  const tl = sequenceTimeline(seq, sw);
  assert.ok(tl.ok && tl.seconds === 0.6 && tl.end.view.x !== tl.start.view.x, '노드 대상은 편 뒤의 가지를 따라 옮겨 간다');
  const svg = animatedSvg(seq, sw, draw);
  assert.ok(svg.ok && svg.svg.includes('class="aicsq-camera"'));
});
