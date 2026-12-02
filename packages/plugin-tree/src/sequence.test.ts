// 트리의 재생 순서와 녹화(032 39절, 마인드맵 0.2.0 과 같은 방식). 조작과 검사, AI 가 읽는 글, 선택 설명, 움직이는 SVG 결과물을
// 실제 코어 엔진과 격리 실행기에서 본다. 움직임의 계산은 공통 모듈(@aic/plugin-sdk/sequence)의 시험이 본다. 여기서는 트리가 준 배치와
// 그리기가 그 모듈에서 도는지, 멈춘 SVG 와 같은 배치인지를 본다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkDeterministic, type StateSnapshot } from '@aic/plugin-sdk';
import { SEQUENCE_GUIDE, animatedSvg, sequenceTimeline } from '@aic/plugin-sdk/sequence';
import { pluginSnapshot } from '../../core/src/index.ts';
import { checkSvg } from '../../core/src/files/svg.ts';
import { svgToPng, stopPngRenderer } from '../../core/src/render/png.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { treeLayout, treeSequenceParts } from './layout.js';
import { tree } from './load.ts';

after(() => stopPngRenderer());

const snap = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(tree, method as 'describe', args as []) as any;
const content = async (w: World, id: string) => (await snap(w)).records[id]?.content as Record<string, any> | undefined;
const treeText = async (w: World) => (await w.reads.readConcept(w.ai)).text.split('\nMemo box')[0].replace(/ \*/g, '');
const body = async (w: World) => (await w.reads.readConcept(w.ai)).body as any;

/** n1 뿌리, n2 설치 파일(아래에 n3 서명), n4 알리기(아래에 n5) */
async function sample(w: World) {
  const r = ok(
    await w.apply(w.ai, w.first, [
      { op: 'node.add', as: '$뿌리', input: { title: '첫 공개 준비' } },
      { op: 'node.add', as: '$설치', input: { parent: '$뿌리', title: '설치 파일' } },
      { op: 'node.add', as: '$서명', input: { parent: '$설치', title: '서명' } },
      { op: 'node.add', as: '$알림', input: { parent: '$뿌리', title: '알리기' } },
      { op: 'node.add', as: '$공지', input: { parent: '$알림', title: '<공지> & "블로그"' } },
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
  { do: 'unfold', node: 'n4', together: true },
];

test('재생 순서 쓰기: 빠진 칸을 채워 두고, 요약에 단계 수와 길이를 적으며, 이름을 빼면 번호를 붙인다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', as: '$sq', input: { name: '설치 먼저', start: { folded: ['n2', 'n4'] }, steps: STEPS } }]));
  assert.equal(r.ids.$sq, 'sq1');
  assert.match(r.summary, /Wrote playback sequence \(sq1\) "설치 먼저": 6 steps, 5\.1 s, plays once\./);
  const c = (await content(w, 'sq1'))!;
  assert.deepEqual([c.name, c.width, c.height], ['설치 먼저', 1280, 720]);
  assert.deepEqual(c.play.start, { folded: ['n2', 'n4'], view: 'all' });
  assert.deepEqual(c.play.steps[1], { do: 'view', target: { node: 'n2', with: 'branch' }, seconds: 0.9, ease: 'ease-in-out', together: false });
  assert.deepEqual([c.play.loop, c.play.hold], [false, 0]);
  // 이름을 빼면 번호 붙은 이름. start 를 빼면 접힌 것 없이 전체 보기다
  const two = ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'n2' }], loop: true, width: 800, height: 600 } }]));
  const c2 = (await content(w, 'sq2'))!;
  assert.deepEqual([c2.name, c2.width, c2.height, c2.play.loop, c2.play.hold], ['Sequence 2', 800, 600, true, 2]);
  assert.match(two.summary, /repeats after 2 s/);
  // 화면이 받는 데이터와 대상 이름
  const b = await body(w);
  assert.deepEqual(b.sequences.map((x: any) => [x.id, x.name, x.play.steps.length]), [['sq1', '설치 먼저', 6], ['sq2', 'Sequence 2', 1]]);
  assert.deepEqual(b.recordings, []);
  assert.deepEqual(runner.call(tree, 'resolveTarget', [await snap(w), { id: 'sq1' }] as never), { found: true, label: 'Playback sequence sq1: 설치 먼저' });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('재생 순서의 거절: 공통 모듈의 영어 문장을 그대로 돌려주고, 없는 노드는 거절하지 않고 건너뛴다고 알린다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  const bad = (input: Record<string, unknown>) => w.apply(w.ai, s.rev, [{ op: 'sequence.add', input }]);
  assert.match(fail(await bad({ steps: [{ do: 'jump', node: 'n2' }] }), 'INVALID_INPUT').summary, /steps\[0\]\.do must be "unfold", "fold", "view" or "wait" \(got "jump"\)\./);
  assert.match(fail(await bad({ steps: [{ do: 'unfold', node: 'n2', speed: 2 }] }), 'INVALID_INPUT').summary, /steps\[0\] has an unknown field "speed"/);
  assert.match(fail(await bad({}), 'INVALID_INPUT').summary, /needs "steps", a list of steps/);
  assert.match(fail(await bad({ steps: [], start: { view: { node: 3 } } }), 'INVALID_INPUT').summary, /start\.view\.node must be a node id/);
  assert.match(fail(await bad({ steps: [], width: 20 }), 'INVALID_INPUT').summary, /width must be a whole number of pixels from 160 to 3840/);
  assert.match(fail(await bad({ steps: [], name: '   ' }), 'INVALID_INPUT').summary, /The name is empty/);
  assert.match(fail(await bad({ steps: [], recording: 'rec9' }), 'INVALID_INPUT').summary, /either recording .* or start and steps, not both/);
  fail(await bad({ recording: 'rec9' }), 'TARGET_NOT_FOUND');
  assert.equal((await treeText(w)).includes('Playback sequences'), false, '거절한 것은 남지 않는다');
  // 없는 노드를 가리키는 단계는 받되 건너뛴다고 적는다
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { start: { folded: ['n99'] }, steps: [{ do: 'unfold', node: 'n2' }, { do: 'unfold', node: 'n77' }] } }]));
  assert.match(r.summary, /Skipped because the node does not exist: start \(n99\), step 2 \(n77\)\./);
  assert.match(await treeText(w), / {2}2\. unfold n77 \(no such node\) \(skipped: the node does not exist\)/);
  // 노드를 지우면 그 노드를 가리키던 단계가 건너뛰는 단계로 보인다
  const gone = ok(await w.apply(w.ai, r.revision, [{ op: 'node.remove', input: { node: s.$서명 } }, { op: 'sequence.update', input: { sequence: 'sq1', steps: [{ do: 'view', target: { node: s.$서명, with: 'node' } }] } }]));
  assert.match(gone.summary, /Skipped because the node does not exist: start \(n99\), step 1 \(n3\)/);
});

test('재생 순서 고치기와 지우기: 준 칸만 바뀌고, 되풀이를 켜면 쉬는 시간의 기본 값이 들어간다', async () => {
  const w = await world('sqlite::memory:', [tree]);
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

// 화면의 [Focus here] 가 n2 와 그 아래 보이는 n3 을 감싸는 네모를 적은 모습이다(n2 를 편 뒤)
const RECORDING = {
  start: { folded: ['n2', 'n4'], view: 'all' },
  events: [
    { at: 800, do: 'unfold', node: 'n2' },
    { at: 3000, do: 'view', box: { x: 52, y: 74, w: 80.2, h: 72 } },
    { at: 3200, do: 'view', box: { x: 52, y: 74, w: 80.2, h: 72 } },
    { at: 6000, do: 'unfold', node: 'n4' },
    { at: 6500, do: 'fold', node: 'n4' },
  ],
};

test('녹화: 화면이 보낸 것을 record 로 두고, AI 가 읽는 글에 시각과 한 일과 그때 보이던 노드를 적는다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'recording.add', as: '$rec', input: RECORDING }]));
  assert.equal(r.ids.$rec, 'rec1');
  assert.match(r.summary, /Saved recording \(rec1\) "Recording 1": 5 actions over 6\.5 s\./);
  const c = (await content(w, 'rec1'))!;
  assert.deepEqual(c.recording.start, RECORDING.start);
  assert.deepEqual(c.recording.events, RECORDING.events);
  const text = await treeText(w);
  assert.match(text, /Recordings \(what the person did on the screen; boxes are in layout units of the tree picture: the top-left corner of the root row is at 24, 24, x grows to the right and y downward, and each row is about 40 high\)\n- \(rec1\) Recording 1: 5 actions over 6\.5 s\n {2}start: folded n2 \(설치 파일\), n4 \(알리기\); view all\n {2}at 0\.8s unfold n2 \(설치 파일\)\n {2}at 3s view box x 52, y 74, w 80\.2, h 72 \(whole nodes inside: n2 \(설치 파일\), n3 \(서명\)\)/);
  assert.match(text, / {2}at 6s unfold n4 \(알리기\)\n {2}at 6\.5s fold n4 \(알리기\)/);
  // 좁혀 읽을 때는 적지 않는다
  assert.doesNotMatch((await w.reads.readConcept(w.ai, { target: s.$설치 })).text, /Recordings/);
  // 선택 설명: 사람이 녹화를 골라 보내면 같은 줄들과 무엇을 하면 되는지를 준다
  const d = callExtra('describeSelection', [await snap(w), { selection: { format: 'aic.tree/selection-1', rev: r.revision, nodes: [], recordings: ['rec1', 'rec7'], labels: { rec7: 'Recording 7' } }, redrawn: null }]);
  assert.deepEqual([d.targets, d.gone], [['rec1'], ['rec7']]);
  assert.match(d.text, /Selected recordings \(2\)\. The person recorded these on the screen\..*write a playback sequence with sequence\.add/);
  assert.match(d.text, /- \(rec1\) Recording 1: 5 actions over 6\.5 s\n {2}start: folded/);
  assert.match(d.text, /- \(rec7\) Recording 7 \(removed since\)/);
  assert.doesNotMatch(d.text, /about the whole tree|Selected nodes/);
  assert.equal(callExtra('describeSelection', [await snap(w), { selection: { format: 'aic.tree/selection-1', rev: 'h1', nodes: [], recordings: 'rec1' } }]).error, 'INVALID_INPUT');
  // 녹화를 그대로 재생 순서로 바꾼다. 0.4초 안에 이어진 보는 곳 바꾸기는 하나가 된다
  const made = ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.add', as: '$sq', input: { recording: 'rec1' } }]));
  assert.match(made.summary, /Wrote playback sequence \(sq1\) "Sequence 1", from recording rec1 as it is: /);
  const play = (await content(w, 'sq1'))!.play;
  assert.deepEqual(play.start, RECORDING.start);
  assert.deepEqual(play.steps.map((x: any) => x.do), ['unfold', 'wait', 'view', 'wait', 'unfold', 'fold']);
  assert.deepEqual(play.steps[2].target, { box: { x: 52, y: 74, w: 80.2, h: 72 } });
  const sel = callExtra('describeSelection', [await snap(w), { selection: { format: 'aic.tree/selection-1', rev: made.revision, nodes: [], sequences: ['sq1'] }, redrawn: null }]);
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
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { name: '설치 먼저', start: { folded: ['n2', 'n4'] }, steps: [...STEPS, { do: 'fold', node: 'n2', ease: 'linear', seconds: 0.3 }] } }]));
  const text = await treeText(w);
  assert.match(text, /Playback sequences \(each plays by itself as a moving SVG file; times are seconds from the start\)\n- \(sq1\) 설치 먼저: 7 steps, 5\.4 s, plays once, 1280x720 pixels\n {2}start: folded n2 \(설치 파일\), n4 \(알리기\); view all\n {2}1\. 0-1s wait 1 s\n {2}2\. 1-1\.9s view branch n2 \(설치 파일\)\n {2}3\. 1-1\.6s unfold n2 \(설치 파일\), together with the step before\n {2}4\. 1\.9-3\.9s wait 2 s\n {2}5\. 3\.9-5\.1s view all\n {2}6\. 3\.9-4\.5s unfold n4 \(알리기\), together with the step before\n {2}7\. 5\.1-5\.4s fold n2 \(설치 파일\), linear/);
  const st = await snap(w);
  assert.ok(checkDeterministic(() => runner.call(tree, 'project', [st, null, []]), (v) => JSON.stringify(v)));
});

test('화면 파일의 배치와 재생 순서 모듈은 src/layout.js 와 packages/plugin-sdk/src/sequence.js 와 같은 글이다', () => {
  const cut = (text: string, name: string) => text.replace(/\r\n/g, '\n').split(`// ${name}:begin`)[1]?.split(`// ${name}:end`)[0];
  const ui = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
  const seq = cut(fs.readFileSync(new URL('../../plugin-sdk/src/sequence.js', import.meta.url), 'utf8'), 'sequence');
  assert.ok(seq && seq.includes('function animatedSvg'));
  assert.equal(cut(ui, 'sequence'), seq, 'node packages/plugin-tree/build.mjs 로 화면 파일에 다시 넣는다');
  const lay = cut(fs.readFileSync(new URL('./layout.js', import.meta.url), 'utf8'), 'layout');
  assert.ok(lay && lay.includes('function treeSequenceParts'));
  assert.equal(cut(ui, 'layout'), lay, 'node packages/plugin-tree/build.mjs 로 화면 파일에 다시 넣는다');
});

test('안내: 재생 순서의 안내 글이 AI 안내문과 설명서에 그대로 들어 있고, 조작의 예는 그대로 보내면 성공한다', async () => {
  const d = runner.call(tree, 'describe', []) as any;
  assert.ok(d.aiGuide.endsWith(SEQUENCE_GUIDE));
  const transparent = 'true for a transparent background; white if left out';
  assert.deepEqual(d.views, [
    { summary: d.views[0].summary, input: { sequence: 'Playback sequence id', transparent }, example: { sequence: 'sq1' } },
    { summary: d.views[1].summary, input: { transparent }, example: { transparent: true } },
  ]);
  assert.deepEqual(d.operations.map((o: any) => o.op), ['node.add', 'node.update', 'node.move', 'node.remove', 'sticker.add', 'sticker.attach', 'sticker.remove', 'sequence.add', 'sequence.update', 'sequence.remove', 'recording.add', 'recording.remove']);
  const manual = fs.readFileSync(new URL('../docs/manual.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(manual.includes(SEQUENCE_GUIDE), '설명서에 SEQUENCE_GUIDE 를 그대로 넣는다');
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  const add = ok(await w.apply(w.ai, s.rev, d.operations.find((o: any) => o.op === 'sequence.add').example));
  ok(await w.apply(w.ai, add.revision, d.operations.find((o: any) => o.op === 'sequence.update').example));
});

test('움직이는 SVG 결과물: view 의 sequence 로 고르고, 스크립트가 없으며 코어의 SVG 검사를 통과하고, 같은 상태면 같은 파일이다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [
    // 모듈이 실행되는 것으로 잘못 볼 수 있는 이름(on 으로 시작하는 낱말과 등호, 쌍점)도 그려져야 한다. "javascript:" 나 "onclick=" 이 든 이름은 코어의 SVG 검사가
    // 멈춘 그림에서도 거절하므로(엔티티를 풀고 본다) 여기서 쓰지 않는다
    { op: 'node.add', input: { parent: s.$서명, title: 'one = two: x' } },
    { op: 'sequence.add', input: { name: '설치 먼저', start: { folded: ['n2', 'n4'] }, steps: STEPS } },
  ]));
  const st = await snap(w);
  const out = callExtra('renderOutput', [st, { format: 'svg', revision: 'h3', view: { sequence: 'sq1' } }]);
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
  assert.equal(out.mediaType, 'image/svg+xml; charset=utf-8');
  assert.equal(out.fileName, '첫 공개 준비-설치 먼저.svg');
  assert.match(out.content, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1280" height="720" viewBox="0 0 1280 720">\n<!-- aic\.tree \d+\.\d+\.\d+; revision h3; sequence sq1 -->/);
  assert.deepEqual(out.basis, { root: 'n1', revision: 'h3', sequence: 'sq1', seconds: 5.1, skipped: [] });
  assert.deepEqual(checkSvg(out.content), { width: 1280, height: 720 });
  assert.doesNotMatch(out.content, /<script|NaN|undefined|Infinity/);
  for (const id of ['n1', 'n2', 'n3', 'n4', 'n5', 'n6']) assert.ok(out.content.includes(`data-node="${id}"`), id);
  for (const title of ['첫 공개 준비', '설치 파일', '서명', '알리기']) assert.ok(out.content.includes(`>${title}<`), title);
  assert.ok(out.content.includes('&lt;공지&gt; &amp; &quot;블로그&quot;'));
  assert.ok(out.content.includes('one &#61; two&#58; x'));
  // 이음선은 아래 노드의 id 로 들어가고, 멈춘 SVG 와 같은 꺾인 선(M, V, H)이다. 처음에 접혀 있던 가지는 나타나는 움직임이 있다
  assert.match(out.content, /<path class="aicsq-edge" data-edge="n3" d="M[\d.]+ [\d.]+V[\d.]+H[\d.]+" fill="none" stroke="#c3c8d0" stroke-width="1\.5"><animate attributeName="d"/);
  assert.match(out.content, /<animateTransform attributeName="transform" type="translate" dur="5\.1s" fill="freeze"/);
  // 접힌 표시는 처음에 접혀 있던 노드에만 있고 그 아래 노드의 수를 적는다(n2 아래에는 n3 과 새 노드)
  assert.match(out.content, /data-node="n2"[^]*?<g class="aicsq-fold" display="none">[^]*?>\+2<\/text>/);
  // 글꼴은 노드의 글마다 적는다(바깥 svg 에는 글꼴이 없다)
  assert.match(out.content, /<text font-family="system-ui, 'Malgun Gothic'[^"]*" font-size="17" font-weight="600" fill="#ffffff">/);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [st, { format: 'svg', revision: 'h3', view: { sequence: 'sq1' } }]), (v) => JSON.stringify(v)));
  // view 가 없으면 지금처럼 멈춘 그림이다
  const still = callExtra('renderOutput', [st, { format: 'svg', revision: 'h3' }]);
  assert.doesNotMatch(still.content, /<animate/);
  assert.equal(still.fileName, '첫 공개 준비.svg');
  // 틀린 view 는 전체를 내지 않고 거절한다
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 'sq9' } }]).error, 'TARGET_NOT_FOUND');
  assert.match(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 'sq9' } }]).summary, /The playback sequences are: sq1/);
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 'n2' } }]).error, 'TARGET_NOT_FOUND');
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 3 } }]).error, 'INVALID_INPUT');
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: {} }]).error, 'INVALID_INPUT');
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: 'sq1' }]).error, 'INVALID_INPUT');
  assert.equal(callExtra('renderOutput', [st, { format: 'html', view: { sequence: 'sq1' } }]).error, 'UNSUPPORTED_CAPABILITY');
});

test('투명 배경: view 의 transparent 가 true 면 움직이는 SVG 와 멈춘 그림에 흰 바탕이 없고, 빼거나 false 면 지금처럼 흰 바탕이며, 참거짓이 아니면 거절한다(rawdev 2026-11-26)', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { name: '설치 먼저', start: { folded: ['n2', 'n4'] }, steps: STEPS } }]));
  const st = await snap(w);
  const render = (view?: unknown) => callExtra('renderOutput', [st, { format: 'svg', revision: 'h3', ...(view === undefined ? {} : { view }) }]);
  const BG = '<rect class="aicsq-background" width="1280" height="720" fill="#ffffff"/>';
  // 움직이는 SVG
  const white = render({ sequence: 'sq1' });
  assert.equal(white.ok, true);
  assert.ok(white.content.includes(BG), '빼면 흰 바탕');
  assert.equal(render({ sequence: 'sq1', transparent: false }).content, white.content, 'false 는 뺀 것과 같다');
  const clear = render({ sequence: 'sq1', transparent: true });
  assert.equal(clear.ok, true, JSON.stringify(clear).slice(0, 300));
  assert.ok(!clear.content.includes('aicsq-background'), '바탕 네모가 없다');
  // 바탕 말고는 같은 그림이고, 파일 이름과 주석, basis 도 같다
  assert.equal(clear.content, white.content.replace(`${BG}\n`, ''));
  assert.equal(clear.fileName, white.fileName);
  assert.deepEqual(clear.basis, white.basis);
  assert.deepEqual(checkSvg(clear.content), { width: 1280, height: 720 });
  assert.ok(checkDeterministic(() => render({ sequence: 'sq1', transparent: true }), (v) => JSON.stringify(v)));
  // 멈춘 그림: transparent 만 주면 바탕 없는 멈춘 그림이다. 노드의 흰 상자는 그대로다
  const still = render();
  const stillBg = /<rect width="(\d+)" height="(\d+)" fill="#ffffff"\/>\n/.exec(still.content);
  assert.ok(stillBg, '보기가 없으면 흰 바탕');
  const clearStill = render({ transparent: true });
  assert.equal(clearStill.ok, true, JSON.stringify(clearStill).slice(0, 300));
  assert.doesNotMatch(clearStill.content, /<rect width="\d+" height="\d+" fill="#ffffff"\/>/, '그림 크기의 흰 네모가 없다');
  assert.doesNotMatch(clearStill.content, /<animate/);
  assert.equal(clearStill.content, still.content.replace(stillBg![0], ''));
  assert.ok(clearStill.content.includes('fill="#ffffff" stroke="#c3c8d0"'), '노드 상자의 흰 칠은 남는다');
  assert.equal(clearStill.fileName, still.fileName);
  assert.deepEqual(clearStill.basis, still.basis);
  assert.equal(render({ transparent: false }).content, still.content);
  // 참거짓이 아니면 거절한다. sequence 가 있어도 같다
  for (const bad of ['yes', 1, null, 'true', {}]) {
    for (const view of [{ transparent: bad }, { sequence: 'sq1', transparent: bad }]) {
      const out = render(view);
      assert.equal(out.error, 'INVALID_INPUT', JSON.stringify(view));
      assert.match(out.summary, /^view\.transparent must be true or false \(got .+\)\. Leave it out for a white background$/, JSON.stringify(view));
    }
  }
  // sequence 를 주면 지금처럼 sequence 를 본다
  assert.equal(render({ sequence: 3, transparent: true }).error, 'INVALID_INPUT');
  assert.equal(render({ sequence: '', transparent: true }).error, 'INVALID_INPUT');
  assert.equal(render({ sequence: 'sq9', transparent: true }).error, 'TARGET_NOT_FOUND');
});

const MANIFEST_VERSION: string = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')).version;
// 0.1.6 의 논리가 같은 트리에서 낸 멈춘 SVG 그대로다(배치를 layout.js 로 옮기기 전에 찍었다). 버전 글만 다르다
const STILL_0_1_6 = `<svg xmlns="http://www.w3.org/2000/svg" width="243" height="250" viewBox="0 0 243 250" font-family="system-ui, 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif">
<!-- aic.tree ${MANIFEST_VERSION}; revision h9 -->
<rect width="243" height="250" fill="#ffffff"/>
<path d="M38 66V90H52" fill="none" stroke="#c3c8d0" stroke-width="1.5"/>
<path d="M66 106V130H80" fill="none" stroke="#c3c8d0" stroke-width="1.5"/>
<path d="M38 66V170H52" fill="none" stroke="#c3c8d0" stroke-width="1.5"/>
<path d="M66 186V210H80" fill="none" stroke="#c3c8d0" stroke-width="1.5"/>
<rect x="24" y="24" width="123.2" height="42" rx="10" fill="#1f2937" stroke="#1f2937" stroke-width="1.2"/>
<text font-size="17" font-weight="600" fill="#ffffff"><tspan x="38" y="50.4">첫 공개 준비</tspan></text>
<rect x="52" y="74" width="80.2" height="32" rx="7" fill="#eef2f7" stroke="#c3c8d0" stroke-width="1.2"/>
<text font-size="14" fill="#111827"><tspan x="62" y="94.5">설치 파일</tspan></text>
<rect x="80" y="114" width="48" height="32" rx="7" fill="#ffffff" stroke="#c3c8d0" stroke-width="1.2"/>
<text font-size="14" fill="#111827"><tspan x="90" y="134.5">서명</tspan></text>
<rect x="52" y="154" width="62" height="32" rx="7" fill="#eef2f7" stroke="#c3c8d0" stroke-width="1.2"/>
<text font-size="14" fill="#111827"><tspan x="62" y="174.5">알리기</tspan></text>
<rect x="80" y="194" width="139" height="32" rx="7" fill="#ffffff" stroke="#c3c8d0" stroke-width="1.2"/>
<text font-size="14" fill="#111827"><tspan x="90" y="214.5">&lt;공지&gt; &amp; &quot;블로그&quot;</tspan></text>
</svg>
`;

test('멈춘 SVG 는 0.1.6 과 같은 글자다. 재생 순서와 녹화가 있어도 바뀌지 않는다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  const still = () => snap(w).then((st) => callExtra('renderOutput', [st, { format: 'svg', revision: 'h9' }]));
  const before = await still();
  assert.equal(before.content, STILL_0_1_6);
  assert.deepEqual(before.basis, { root: 'n1', revision: 'h9', nodes: 5 });
  ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { start: { folded: ['n2'] }, steps: STEPS } }, { op: 'recording.add', input: RECORDING }]));
  assert.equal((await still()).content, STILL_0_1_6);
});

test('움직임을 모르는 프로그램은 마지막 모습을 그린다: PNG 로 그리면 끝에 편 노드가 보인다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { start: { folded: ['n2', 'n4'] }, steps: STEPS } }]));
  const out = callExtra('renderOutput', [await snap(w), { format: 'svg', view: { sequence: 'sq1' } }]);
  const png = await svgToPng(out.content, { side: 640 });
  assert.deepEqual([png.width, png.height], [640, 360]);
  assert.ok(png.bytes.length > 3000, '빈 그림이 아니다');
});

test('배치와 그리기: 멈춘 SVG 와 같은 자리이고, 접으면 아래 줄이 올라오며, 뿌리는 움직이지 않고, 선의 명령은 어느 상태에서나 같다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  await sample(w);
  const b = await body(w);
  const { world: sw, draw } = treeSequenceParts(b.nodes, b.root, { width: 800, height: 600 });
  const open = sw.layout([]);
  const shut = sw.layout(['n2']);
  // 다 편 배치는 멈춘 SVG 의 상자와 같은 자리다
  const still = callExtra('renderOutput', [await snap(w), { format: 'svg' }]).content as string;
  for (const id of Object.keys(open.boxes)) {
    const r = open.boxes[id];
    assert.ok(still.includes(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"`), id);
  }
  assert.deepEqual(open.boxes, Object.fromEntries(treeLayout(b.nodes, b.root, []).rows.map((r) => [r.id, { x: r.x, y: r.y, w: r.w, h: r.h }])));
  // 접으면 그 아래는 빠지고, 아래 줄이 그만큼 올라온다. 뿌리는 그대로다
  assert.deepEqual(Object.keys(shut.boxes), ['n1', 'n2', 'n4', 'n5']);
  assert.deepEqual(shut.boxes.n1, open.boxes.n1);
  assert.equal(open.boxes.n4.y - shut.boxes.n4.y, open.boxes.n3.h + 8);
  assert.deepEqual(open.edges.map((e) => e.id), ['n2', 'n3', 'n4', 'n5']);
  assert.deepEqual(shut.edges.map((e) => e.id), ['n2', 'n4', 'n5']);
  // 뿌리를 접으면 뿌리만 남는다(화면의 접기와 같다)
  assert.deepEqual(Object.keys(sw.layout(['n1']).boxes), ['n1']);
  assert.equal(sw.parentOf('n3'), 'n2');
  assert.equal(sw.parentOf('n1'), null);
  assert.equal(sw.parentOf('n99'), null);
  const sig = (d: string) => d.replace(/[^A-Za-z]/g, '');
  for (const L of [open, shut]) for (const e of L.edges) assert.equal(sig(draw.edge(L.boxes[e.from], L.boxes[e.to], e)), 'MVH');
  // 겹친 두 네모 사이에서도 같은 명령이다(접힌 끝은 위 노드의 가운데에 놓인다)
  assert.equal(sig(draw.edge(open.boxes.n2, open.boxes.n2, { id: 'n3', from: 'n2', to: 'n3' })), 'MVH');
  assert.equal(draw.edgeAttrs!({ id: 'n3', from: 'n2', to: 'n3' }), 'fill="none" stroke="#c3c8d0" stroke-width="1.5"');
  assert.match(draw.foldMark!('n2', 3), /^<text x="[\d.]+" y="[\d.]+"[^>]*>\+3<\/text>$/);
  const seq = { start: { folded: ['n2', 'n4'], view: { node: 'n2' } }, steps: [{ do: 'unfold', node: 'n2' }] };
  const tl = sequenceTimeline(seq, sw);
  assert.ok(tl.ok && tl.seconds === 0.6 && tl.end.view.y !== tl.start.view.y, '노드 대상은 편 뒤의 가지를 따라 옮겨 간다');
  const svg = animatedSvg(seq, sw, draw);
  assert.ok(svg.ok && svg.svg.includes('class="aicsq-camera"'));
});
