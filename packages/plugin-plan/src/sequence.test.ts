// 작업 트리의 재생 순서와 녹화(032 39절). 조작과 검사, AI 가 읽는 글, 선택 설명, 움직이는 SVG 결과물을 실제 코어 엔진과 격리 실행기에서 본다.
// 움직임의 계산은 공통 모듈(@aic/plugin-sdk/sequence)의 시험이 본다. 여기서는 작업 트리가 준 그림(src/picture.js)이 그 모듈에서 도는지를 본다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkDeterministic, type StateSnapshot } from '@aic/plugin-sdk';
import { SEQUENCE_GUIDE, animatedSvg, sequenceTimeline } from '@aic/plugin-sdk/sequence';
import { pluginSnapshot } from '../../core/src/index.ts';
import { checkView, pluginViews, rendersSvg } from '../../core/src/concept/concept.ts';
import { checkSvg } from '../../core/src/files/svg.ts';
import { svgToPng, stopPngRenderer } from '../../core/src/render/png.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { TP_SIZE, taskPictureParts, type PictureTask } from './picture.js';
import { plan } from './load.ts';

after(() => stopPngRenderer());

const snap = (w: World, who: 'ai' | 'human' = 'ai'): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w[who].participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(plan, method as 'describe', args as []) as any;
const content = async (w: World, id: string) => (await snap(w)).records[id]?.content as Record<string, any> | undefined;
const planText = async (w: World, scope?: string) => (await w.reads.readConcept(w.ai, scope ? { target: scope } : null)).text.split('\nMemo box')[0].replace(/ \*/g, '');
/** 화면이 받는 JSON 에서 그림에 넣을 가지 목록을 만든다. 화면(ui/index.html 의 pictureTasks)과 같은 방법이다. */
const tasksOf = (body: any): PictureTask[] => body.tasks.map((t: any) => ({
  id: t.id, parent: t.parent, title: t.title, status: t.status,
  asks: body.questions.filter((q: any) => q.task === t.id && q.answer === null).length,
}));

async function sample(w: World) {
  const r = ok(
    await w.apply(w.ai, w.first, [
      { op: 'task.add', as: '$목표', input: { title: '첫 화면을 공개한다' } },
      { op: 'task.add', as: '$만들기', input: { parent: '$목표', title: '만든다', status: 'doing' } },
      { op: 'task.add', as: '$안', input: { parent: '$만들기', title: '안쪽 일' } },
      { op: 'task.add', as: '$밖', input: { parent: '$만들기', title: '바깥 일', status: 'done' } },
      { op: 'task.add', as: '$알리기', input: { parent: '$목표', title: '알린다' } },
      { op: 'task.add', as: '$글', input: { parent: '$알리기', title: '글을 쓴다' } },
      { op: 'question.add', as: '$질문', input: { task: '$알리기', text: '어디에 알릴까?', options: [{ title: '블로그' }, { title: '메일' }], recommend: 0 } },
    ]),
  );
  return { ...r.ids, rev: r.revision } as Record<string, string> & { rev: string };
}

const STEPS = [
  { do: 'wait', seconds: 1 },
  { do: 'view', target: { node: 't2' } },
  { do: 'unfold', node: 't2', together: true },
  { do: 'wait', seconds: 2 },
  { do: 'view', target: 'all', seconds: 1.2 },
  { do: 'unfold', node: 't5', together: true },
];

test('가지 id 는 차례대로 t1 부터다(아래 시험이 기대는 것)', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  assert.deepEqual([s.$목표, s.$만들기, s.$안, s.$밖, s.$알리기, s.$글], ['t1', 't2', 't3', 't4', 't5', 't6']);
});

test('재생 순서 쓰기: 빠진 칸을 채워 두고, 요약에 단계 수와 길이를 적으며, 이름을 빼면 번호를 붙인다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', as: '$sq', input: { name: '만들기 먼저', start: { folded: ['t2', 't5'] }, steps: STEPS } }]));
  assert.equal(r.ids.$sq, 'sq1');
  assert.match(r.summary, /Wrote playback sequence \(sq1\) "만들기 먼저": 6 steps, 5\.1 s, plays once\./);
  const c = (await content(w, 'sq1'))!;
  assert.deepEqual([c.name, c.width, c.height], ['만들기 먼저', 1280, 720]);
  assert.deepEqual(c.play.start, { folded: ['t2', 't5'], view: 'all' });
  assert.deepEqual(c.play.steps[1], { do: 'view', target: { node: 't2', with: 'branch' }, seconds: 0.9, ease: 'ease-in-out', together: false });
  assert.deepEqual([c.play.loop, c.play.hold], [false, 0]);
  const two = ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 't2' }], loop: true, width: 800, height: 600 } }]));
  const c2 = (await content(w, 'sq2'))!;
  assert.deepEqual([c2.name, c2.width, c2.height, c2.play.loop, c2.play.hold], ['Sequence 2', 800, 600, true, 2]);
  assert.match(two.summary, /repeats after 2 s/);
  // 화면이 받는 데이터와 대상 이름
  const body = (await w.reads.readConcept(w.ai)).body as any;
  assert.deepEqual(body.sequences.map((x: any) => [x.id, x.name, x.play.steps.length]), [['sq1', '만들기 먼저', 6], ['sq2', 'Sequence 2', 1]]);
  assert.deepEqual(body.recordings, []);
  assert.deepEqual(runner.call(plan, 'resolveTarget', [await snap(w), { id: 'sq1' }] as never), { found: true, label: 'Playback sequence sq1: 만들기 먼저' });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('재생 순서의 거절: 공통 모듈의 영어 문장을 그대로 돌려주고, 없는 가지는 거절하지 않고 건너뛴다고 알린다. 가지를 지워도 막지 않는다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  const bad = (input: Record<string, unknown>) => w.apply(w.ai, s.rev, [{ op: 'sequence.add', input }]);
  assert.match(fail(await bad({ steps: [{ do: 'jump', node: 't2' }] }), 'INVALID_INPUT').summary, /steps\[0\]\.do must be "unfold", "fold", "view" or "wait" \(got "jump"\)\./);
  assert.match(fail(await bad({ steps: [{ do: 'unfold', node: 't2', speed: 2 }] }), 'INVALID_INPUT').summary, /steps\[0\] has an unknown field "speed"/);
  assert.match(fail(await bad({}), 'INVALID_INPUT').summary, /needs "steps", a list of steps/);
  assert.match(fail(await bad({ steps: [], width: 20 }), 'INVALID_INPUT').summary, /width must be a whole number of pixels from 160 to 3840/);
  assert.match(fail(await bad({ steps: [], name: '   ' }), 'INVALID_INPUT').summary, /The name is empty/);
  assert.match(fail(await bad({ steps: [], recording: 'rec9' }), 'INVALID_INPUT').summary, /either recording .* or start and steps, not both/);
  fail(await bad({ recording: 'rec9' }), 'TARGET_NOT_FOUND');
  fail(await bad({ recording: 't2' }), 'INVALID_INPUT');
  assert.equal((await planText(w)).includes('Playback sequences'), false, '거절한 것은 남지 않는다');
  // 없는 가지를 가리키는 단계는 받되 건너뛴다고 적는다
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { start: { folded: ['t99'] }, steps: [{ do: 'unfold', node: 't2' }, { do: 'unfold', node: 't77' }] } }]));
  assert.match(r.summary, /Skipped because the branch does not exist: start \(t99\), step 2 \(t77\)\./);
  assert.match(await planText(w), / {2}2\. unfold \(t77\) no such branch \(skipped: the branch does not exist\)/);
  // 가지를 지워도 재생 순서가 막지 않고(참조로 잡지 않는다), 그 가지를 가리키던 단계가 건너뛰는 단계로 보인다
  const gone = ok(await w.apply(w.ai, r.revision, [{ op: 'task.remove', input: { task: s.$안 } }, { op: 'sequence.update', input: { sequence: 'sq1', steps: [{ do: 'view', target: { node: s.$안, with: 'node' } }] } }]));
  assert.match(gone.summary, /Branch removed \(t3\)/);
  assert.match(gone.summary, /Skipped because the branch does not exist: start \(t99\), step 1 \(t3\)/);
  // 재생 순서 id 로 좁혀 읽지 않는다
  await assert.rejects(w.reads.readConcept(w.ai, { target: 'sq1' }), /takes the ids of branches .* sq1 is a sequence/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('재생 순서 고치기와 지우기: 준 칸만 바뀌고, 되풀이를 켜면 쉬는 시간의 기본 값이 들어간다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { name: '처음', start: { folded: ['t2'] }, steps: STEPS } }]));
  const a = ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', loop: true } }]));
  let c = (await content(w, 'sq1'))!;
  assert.deepEqual([c.name, c.play.loop, c.play.hold, c.play.steps.length, c.play.start.folded], ['처음', true, 2, 6, ['t2']]);
  assert.match(a.summary, /Changed playback sequence \(sq1\) "처음" \(loop\): 6 steps, 5\.1 s, repeats after 2 s\./);
  const b = ok(await w.apply(w.ai, a.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', name: '둘째', steps: STEPS.slice(0, 3), hold: 4 } }]));
  c = (await content(w, 'sq1'))!;
  assert.deepEqual([c.name, c.play.loop, c.play.hold, c.play.steps.length], ['둘째', true, 4, 3]);
  const off = ok(await w.apply(w.ai, b.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', loop: false } }]));
  assert.equal((await content(w, 'sq1'))!.play.loop, false);
  assert.match(fail(await w.apply(w.ai, off.revision, [{ op: 'sequence.update', input: { sequence: 'sq1' } }]), 'INVALID_INPUT').summary, /There is nothing to change/);
  assert.match(fail(await w.apply(w.ai, off.revision, [{ op: 'sequence.update', input: { sequence: 'sq1', steps: [{ do: 'wait' }] } }]), 'INVALID_INPUT').summary, /steps\[0\]\.seconds must be a number of seconds/);
  fail(await w.apply(w.ai, off.revision, [{ op: 'sequence.update', input: { sequence: 't2', loop: true } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, off.revision, [{ op: 'sequence.remove', input: { sequence: 'sq9' } }]), 'TARGET_NOT_FOUND');
  const rm = ok(await w.apply(w.ai, off.revision, [{ op: 'sequence.remove', input: { sequence: 'sq1' } }]));
  assert.match(rm.summary, /Removed playback sequence \(sq1\) "둘째"\./);
  assert.equal(await content(w, 'sq1'), undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

// 화면이 쓰는 모양: 처음에 t2 와 t5 가 접혀 있고, t2 를 펴고, t2 에 초점을 맞추고, t5 를 폈다가 접는다
const RECORDING = {
  start: { folded: ['t2', 't5'], view: 'all' },
  events: [
    { at: 800, do: 'unfold', node: 't2' },
    { at: 3000, do: 'view', box: { x: 32, y: 50, w: 200, h: 120 } },
    { at: 3200, do: 'view', box: { x: 30, y: 48, w: 210, h: 124 } },
    { at: 6000, do: 'unfold', node: 't5' },
    { at: 6500, do: 'fold', node: 't5' },
  ],
};

test('녹화: 화면이 보낸 것을 record 로 두고, AI 가 읽는 글에 시각과 한 일과 그때 네모 안의 가지를 적는다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'recording.add', as: '$rec', input: RECORDING }]));
  assert.equal(r.ids.$rec, 'rec1');
  assert.match(r.summary, /Saved recording \(rec1\) "Recording 1": 5 actions over 6\.5 s\./);
  const c = (await content(w, 'rec1'))!;
  assert.deepEqual(c.recording.start, RECORDING.start);
  assert.deepEqual(c.recording.events, RECORDING.events);
  // 그때의 배치: t2 를 편 뒤 t2(만든다) 아래에 t3, t4 가 보인다. 네모는 t2 와 그 아래를 덮는다
  const body = (await w.reads.readConcept(w.ai)).body as any;
  const L = taskPictureParts(tasksOf(body)).world.layout(['t5']);
  const inBox = (id: string, box: { x: number; y: number; w: number; h: number }) => { const b = L.boxes[id]; return b.x >= box.x && b.y >= box.y && b.x + b.w <= box.x + box.w && b.y + b.h <= box.y + box.h; };
  const box = RECORDING.events[1].box!;
  assert.deepEqual(Object.keys(L.boxes).filter((id) => inBox(id, box)).sort(), ['t2', 't3'], JSON.stringify({ boxes: L.boxes, box }));
  const text = await planText(w);
  assert.match(text, /Recordings \(what the person did on the screen; boxes are in layout units with the top left of the goal at 0, 0\)\n- \(rec1\) Recording 1: 5 actions over 6\.5 s\n {2}start: folded \(t2\) 만든다, \(t5\) 알린다; view all\n {2}at 0\.8s unfold \(t2\) 만든다\n {2}at 3s view box x 32, y 50, w 200, h 120 \(whole branches inside: \(t2\) 만든다, \(t3\) 안쪽 일\)/);
  assert.match(text, / {2}at 6s unfold \(t5\) 알린다\n {2}at 6\.5s fold \(t5\) 알린다/);
  // 좁혀 읽을 때는 적지 않는다
  assert.doesNotMatch(await planText(w, s.$만들기), /Recordings/);
  // 선택 설명: 사람이 녹화를 골라 보내면 같은 줄들과 무엇을 하면 되는지를 준다
  const d = callExtra('describeSelection', [await snap(w), { selection: { format: 'aic.plan/selection-1', rev: r.revision, tasks: [], questions: [], recordings: ['rec1', 'rec7'], labels: { rec7: 'Recording 7' } }, redrawn: null }]);
  assert.deepEqual([d.targets, d.gone], [['rec1'], ['rec7']]);
  assert.match(d.text, /Selected recordings \(2\)\. The person recorded these on the screen by expanding, collapsing and focusing branches\..*write a playback sequence with sequence\.add/);
  assert.match(d.text, /- \(rec1\) Recording 1: 5 actions over 6\.5 s\n {2}start: folded/);
  assert.match(d.text, /- \(rec7\) Recording 7 \(removed since\)/);
  assert.doesNotMatch(d.text, /about the whole plan/);
  // 녹화를 그대로 재생 순서로 바꾼다. 0.4초 안에 이어진 보는 곳 바꾸기는 하나가 된다
  const made = ok(await w.apply(w.ai, r.revision, [{ op: 'sequence.add', as: '$sq', input: { recording: 'rec1' } }]));
  assert.match(made.summary, /Wrote playback sequence \(sq1\) "Sequence 1", from recording rec1 as it is: /);
  const play = (await content(w, 'sq1'))!.play;
  assert.deepEqual(play.start, RECORDING.start);
  assert.deepEqual(play.steps.map((x: any) => x.do), ['unfold', 'wait', 'view', 'wait', 'unfold', 'fold']);
  assert.deepEqual(play.steps[2].target, { box: { x: 30, y: 48, w: 210, h: 124 } });
  const sel = callExtra('describeSelection', [await snap(w), { selection: { format: 'aic.plan/selection-1', rev: made.revision, tasks: [], questions: [], sequences: ['sq1'] }, redrawn: null }]);
  assert.match(sel.text, /Selected playback sequences \(1\)\. Change one with sequence\.update:\n- \(sq1\) Sequence 1: 6 steps, [\d.]+ s, plays once, 1280x720 pixels/);
  assert.deepEqual(sel.targets, ['sq1']);
  // 선택의 모양이 틀리면 거절한다
  assert.equal(callExtra('describeSelection', [await snap(w), { selection: { format: 'aic.plan/selection-1', rev: 'h1', tasks: [], questions: [], recordings: 'rec1' }, redrawn: null }]).error, 'INVALID_INPUT');
  // 거절과 지우기
  assert.match(fail(await w.apply(w.ai, made.revision, [{ op: 'recording.add', input: { events: [] } }]), 'INVALID_INPUT').summary, /The recording is empty/);
  assert.match(fail(await w.apply(w.ai, made.revision, [{ op: 'recording.add', input: { events: [{ at: 1, do: 'spin' }] } }]), 'INVALID_INPUT').summary, /events\[0\]\.do must be "unfold", "fold" or "view"/);
  const rm = ok(await w.apply(w.ai, made.revision, [{ op: 'recording.remove', input: { recording: 'rec1' } }]));
  assert.match(rm.summary, /Removed recording \(rec1\) "Recording 1"\./);
  assert.ok(await content(w, 'sq1'), '녹화를 지워도 그것으로 만든 재생 순서는 남는다');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('검사(validate): 모양이 틀린 재생 순서와 녹화 record 는 받지 않고, 바른 것은 가지를 참조로 잡지 않는다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { start: { folded: ['t2'] }, steps: [{ do: 'unfold', node: 't2' }] } }, { op: 'recording.add', input: RECORDING }]));
  const st = await snap(w);
  assert.deepEqual(callExtra('validate', [st, ['sq1', 'rec1']]), []);
  assert.deepEqual(callExtra('extractRefs', [st.records.sq1]), []);
  assert.deepEqual(callExtra('extractRefs', [st.records.rec1]), []);
  const sq = st.records.sq1 as any;
  const rec = st.records.rec1 as any;
  const bad = { records: { ...st.records, sq1: { ...sq, content: { ...sq.content, play: { start: {}, steps: [{ do: 'jump' }] }, width: 10 } }, rec1: { ...rec, content: { name: '', recording: { events: 'x' } } } } };
  const v = callExtra('validate', [bad, ['sq1', 'rec1']]);
  assert.deepEqual(v.map((x: any) => `${x.record} ${x.code}`).sort(), ['rec1 bad_recording', 'rec1 no_name', 'sq1 bad_sequence', 'sq1 bad_size']);
});

test('AI 가 읽는 글: 재생 순서의 단계마다 시각과 대상 가지의 이름을 적고, 같은 상태면 같은 글이다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { name: '만들기 먼저', start: { folded: ['t2', 't5'] }, steps: [...STEPS, { do: 'fold', node: 't2', ease: 'linear', seconds: 0.3 }] } }]));
  const text = await planText(w);
  assert.match(text, /Playback sequences \(each plays by itself as a moving SVG file; times are seconds from the start\)\n- \(sq1\) 만들기 먼저: 7 steps, 5\.4 s, plays once, 1280x720 pixels\n {2}start: folded \(t2\) 만든다, \(t5\) 알린다; view all\n {2}1\. 0-1s wait 1 s\n {2}2\. 1-1\.9s view branch \(t2\) 만든다\n {2}3\. 1-1\.6s unfold \(t2\) 만든다, together with the step before\n {2}4\. 1\.9-3\.9s wait 2 s\n {2}5\. 3\.9-5\.1s view all\n {2}6\. 3\.9-4\.5s unfold \(t5\) 알린다, together with the step before\n {2}7\. 5\.1-5\.4s fold \(t2\) 만든다, linear/);
  // 재생 순서와 녹화는 트리 뒤에 온다
  assert.ok(text.indexOf('Playback sequences') > text.indexOf('글을 쓴다'));
  const st = await snap(w);
  assert.ok(checkDeterministic(() => runner.call(plan, 'project', [st, null, []]), (v) => JSON.stringify(v)));
});

test('화면 파일의 그림과 재생 순서 모듈은 src/picture.js 와 packages/plugin-sdk/src/sequence.js 와 같은 글이다', () => {
  const ui = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
  for (const [name, file] of [['picture', './picture.js'], ['sequence', '../../plugin-sdk/src/sequence.js']]) {
    const cut = (text: string) => text.replace(/\r\n/g, '\n').split(`// ${name}:begin`)[1]?.split(`// ${name}:end`)[0];
    const src = cut(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
    assert.ok(src && src.length > 1000, name);
    assert.equal(cut(ui), src, `${name}: node packages/plugin-plan/build.mjs 로 화면 파일에 다시 넣는다`);
  }
});

test('안내: 재생 순서의 안내 글이 AI 안내문과 설명서에 그대로 들어 있고, 조작의 예는 그대로 보내면 성공한다', async () => {
  const d = runner.call(plan, 'describe', []) as any;
  assert.ok(d.aiGuide.endsWith(SEQUENCE_GUIDE));
  assert.match(d.aiGuide, /In a sequence, "node" and the ids in "folded" are branch ids/);
  const clearNote = d.views[0].input.transparent;
  assert.match(clearNote, /no background/);
  assert.deepEqual(d.views, [
    { summary: d.views[0].summary, input: { sequence: 'Playback sequence id', transparent: clearNote }, example: { sequence: 'sq1' } },
    { summary: d.views[1].summary, input: { transparent: clearNote }, example: { transparent: true } },
  ]);
  assert.match(d.aiGuide, /"transparent": true/);
  assert.deepEqual(d.operations.slice(-5).map((o: any) => o.op), ['sequence.add', 'sequence.update', 'sequence.remove', 'recording.add', 'recording.remove']);
  const manual = fs.readFileSync(new URL('../docs/manual.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(manual.includes(SEQUENCE_GUIDE), '설명서에 SEQUENCE_GUIDE 를 그대로 넣는다');
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  const add = ok(await w.apply(w.ai, s.rev, d.operations.find((o: any) => o.op === 'sequence.add').example));
  assert.doesNotMatch(add.summary, /Skipped/);
  ok(await w.apply(w.ai, add.revision, d.operations.find((o: any) => o.op === 'sequence.update').example));
});

test('움직이는 SVG 결과물: view 의 sequence 로 고르고, 묶은 논리(QuickJS)가 소스와 같은 글을 내며, 스크립트 없이 코어의 SVG 검사를 통과한다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [
    // 모듈이 실행되는 것으로 잘못 볼 수 있는 이름(등호, 쌍점, 꺾쇠)도 그려져야 한다
    { op: 'task.add', input: { parent: s.$알리기, title: 'one = two: <b>' } },
    { op: 'sequence.add', input: { name: '만들기 먼저', start: { folded: ['t2', 't5'] }, steps: STEPS } },
  ]));
  const st = await snap(w);
  const out = callExtra('renderOutput', [st, { format: 'svg', revision: 'h3', view: { sequence: 'sq1' } }]);
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
  assert.equal(out.mediaType, 'image/svg+xml; charset=utf-8');
  assert.equal(out.fileName, '첫 화면을 공개한다-만들기 먼저.svg', '마인드맵과 트리처럼 맨 위의 이름과 재생 순서의 이름이다');
  assert.deepEqual(out.basis, { revision: 'h3', sequence: 'sq1', seconds: 5.1, skipped: [] });
  // 화면이 같은 데이터로 만드는 미리보기와 바이트까지 같다(묶은 논리는 QuickJS, 이쪽은 소스를 V8 에서 돌린다)
  const body = (await w.reads.readConcept(w.ai)).body as any;
  const seq = body.sequences[0];
  const parts = taskPictureParts(tasksOf(body), { width: seq.width, height: seq.height });
  const preview = animatedSvg(seq.play, parts.world, parts.draw) as any;
  assert.equal(out.content, preview.svg);
  assert.match(out.content, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1280" height="720" viewBox="0 0 1280 720">/);
  assert.deepEqual(checkSvg(out.content), { width: 1280, height: 720 });
  assert.doesNotMatch(out.content, /<script|NaN|undefined|Infinity/);
  for (const id of ['t1', 't2', 't3', 't4', 't5', 't6', 't7']) assert.ok(out.content.includes(`data-node="${id}"`), id);
  for (const title of ['첫 화면을 공개한다', '만든다', '안쪽 일', '바깥 일', '알린다', '글을 쓴다']) assert.ok(out.content.includes(`>${title}<`), title);
  assert.ok(out.content.includes('one &#61; two&#58; &lt;b&gt;'));
  // 답을 기다리는 질문이 있는 가지(알린다)에 "? 1" 이 있고, 처음에 접혀 있던 가지에 그 아래 가지 수가 적힌다
  assert.match(out.content, /data-node="t5"[^]*?>\? 1<\/text>/);
  assert.match(out.content, /data-node="t2"[^]*?<g class="aicsq-fold" display="none">[^]*?>\+2<\/text>/);
  assert.match(out.content, /<path class="aicsq-edge" data-edge="t3" d="M[\d.]+ [\d.]+L[\d.]+ [\d.]+L[\d.]+ [\d.]+"/);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [st, { format: 'svg', revision: 'h3', view: { sequence: 'sq1' } }]), (v) => JSON.stringify(v)));
  // 틀린 view 는 전체를 내지 않고 거절한다
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 'sq9' } }]).error, 'TARGET_NOT_FOUND');
  assert.match(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 'sq9' } }]).summary, /The playback sequences are: sq1/);
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 't2' } }]).error, 'TARGET_NOT_FOUND');
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: 3 } }]).error, 'INVALID_INPUT');
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: { sequence: '' } }]).error, 'INVALID_INPUT');
  assert.equal(callExtra('renderOutput', [st, { format: 'svg', view: 'sq1' }]).error, 'INVALID_INPUT');
  // sequence 가 없는 view 는 멈춘 그림이다(코어는 빈 객체를 view 가 없는 것으로 보고 넘기지 않는다)
  assert.deepEqual(callExtra('renderOutput', [st, { format: 'svg', view: {} }]), callExtra('renderOutput', [st, { format: 'svg' }]));
  for (const format of ['html', 'png', 'text']) assert.equal(callExtra('renderOutput', [st, { format, view: { sequence: 'sq1' } }]).error, 'UNSUPPORTED_CAPABILITY', format);
  // 파일 이름에 쓰지 못하는 글자는 바꾸고, 재생 순서의 이름이 남지 않으면 id 다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'sequence.add', input: { name: 'a/b: "c"', steps: [] } }, { op: 'sequence.add', input: { name: '...', steps: [] } }]));
  const st2 = await snap(w);
  assert.equal(callExtra('renderOutput', [st2, { format: 'svg', view: { sequence: 'sq2' } }]).fileName, '첫 화면을 공개한다-a-b- -c-.svg');
  assert.equal(callExtra('renderOutput', [st2, { format: 'svg', view: { sequence: 'sq3' } }]).fileName, '첫 화면을 공개한다-sq3.svg');
  // 목표의 이름도 같게 바꾸고 40 글자로 줄이며, 남지 않으면 task-tree 다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'task.update', input: { task: 't1', title: `계획/${'가'.repeat(50)}` } }]));
  assert.equal(callExtra('renderOutput', [await snap(w), { format: 'svg', view: { sequence: 'sq3' } }]).fileName, `계획-${'가'.repeat(37)}-sq3.svg`);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'task.update', input: { task: 't1', title: '...' } }]));
  assert.equal(callExtra('renderOutput', [await snap(w), { format: 'svg', view: { sequence: 'sq3' } }]).fileName, 'task-tree-sq3.svg');
  assert.equal(callExtra('renderOutput', [await snap(w), { format: 'svg' }]).fileName, 'task-tree.svg');
});

test('멈춘 그림: view 가 없으면 모든 가지를 편 계획 전체를 1배로 그리고, PNG 로도 그려지며, 빈 계획은 거절하되 코어는 svg 를 낸다고 안다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  // 빈 계획: 형식을 먼저 보고, svg 는 비었다고 거절한다. 코어가 빈 상태로 물어 svg 를 내는지 아는 방법이다
  const empty = await snap(w);
  assert.equal(callExtra('renderOutput', [empty, { format: 'html' }]).error, 'UNSUPPORTED_CAPABILITY');
  assert.deepEqual(callExtra('renderOutput', [empty, { format: 'svg', revision: '' }]), { error: 'INVALID_STATE', summary: 'The plan is empty. Write the goal first' });
  assert.equal(rendersSvg(w.engine, plan), true);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { start: { folded: ['t1'] }, steps: [] } }]));
  const st = await snap(w);
  const out = callExtra('renderOutput', [st, { format: 'svg', revision: 'h2' }]);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.fileName, '첫 화면을 공개한다.svg');
  assert.deepEqual(out.basis, { revision: 'h2', branches: 6 });
  assert.doesNotMatch(out.content, /<animate|<set /);
  for (const title of ['첫 화면을 공개한다', '만든다', '안쪽 일', '바깥 일', '알린다', '글을 쓴다']) assert.ok(out.content.includes(`>${title}<`), title);
  assert.doesNotMatch(out.content, /어디에 알릴까|블로그/, '질문과 대안은 그리지 않는다');
  // 크기는 윤곽 전체에 여백 32 를 두른 것이고, 배율은 1 이다
  const body = (await w.reads.readConcept(w.ai)).body as any;
  const L = taskPictureParts(tasksOf(body)).world.layout([]);
  const right = Math.max(...Object.values(L.boxes).map((b) => b.x + b.w));
  const bottom = Math.max(...Object.values(L.boxes).map((b) => b.y + b.h));
  const size = checkSvg(out.content);
  assert.deepEqual(size, { width: Math.ceil(right + 64), height: Math.max(160, Math.ceil(bottom + 64)) });
  assert.match(out.content, /<g class="aicsq-camera" transform="translate\(32 32\)">\n<g transform="scale\(1\)">/);
  const png = await svgToPng(out.content, { side: 640 });
  assert.equal(Math.max(png.width, png.height), 640);
  assert.ok(png.bytes.length > 2000, '빈 그림이 아니다');
});

test('투명 배경: view 의 transparent 가 true 면 움직이는 SVG 와 멈춘 그림 모두 흰 바탕 사각형만 빠지고, 빼거나 false 면 지금까지의 흰 바탕 그대로다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'sequence.add', input: { name: '만들기 먼저', start: { folded: ['t2'] }, steps: STEPS } }]));
  const st = await snap(w);
  const render = (view?: unknown) => callExtra('renderOutput', [st, { format: 'svg', revision: 'h3', ...(view === undefined ? {} : { view }) }]);
  const BG = /<rect class="aicsq-background" width="[\d.]+" height="[\d.]+" fill="#ffffff"\/>\n/;
  // 움직이는 SVG. 흰 바탕은 picture.js 의 draw 를 그대로 쓴 글(화면의 미리보기)과 바이트까지 같다
  const body = (await w.reads.readConcept(w.ai)).body as any;
  const seq = body.sequences[0];
  const parts = taskPictureParts(tasksOf(body), { width: seq.width, height: seq.height });
  const white = render({ sequence: 'sq1' });
  assert.equal(white.content, (animatedSvg(seq.play, parts.world, parts.draw) as any).svg);
  assert.match(white.content, BG);
  assert.deepEqual(render({ sequence: 'sq1', transparent: false }), white);
  const clear = render({ sequence: 'sq1', transparent: true });
  assert.equal(clear.ok, true, JSON.stringify(clear).slice(0, 300));
  assert.doesNotMatch(clear.content, /aicsq-background/);
  assert.equal(clear.content, white.content.replace(BG, ''), '바탕 사각형 말고는 같다');
  assert.equal(clear.fileName, white.fileName, '파일 이름은 같다');
  assert.deepEqual(clear.basis, { ...white.basis, transparent: true });
  assert.deepEqual(checkSvg(clear.content), { width: 1280, height: 720 });
  // 멈춘 그림도 { transparent: true } 하나로 바탕이 빠진다
  const still = render();
  assert.match(still.content, BG);
  assert.deepEqual(render({ transparent: false }), still);
  const stillClear = render({ transparent: true });
  assert.equal(stillClear.ok, true, JSON.stringify(stillClear).slice(0, 300));
  assert.equal(stillClear.content, still.content.replace(BG, ''));
  assert.equal(stillClear.fileName, '첫 화면을 공개한다.svg');
  assert.deepEqual(stillClear.basis, { revision: 'h3', branches: 6, transparent: true });
  assert.doesNotMatch(stillClear.content, /<animate|<set /);
  assert.ok(checkDeterministic(() => render({ transparent: true }), (v) => JSON.stringify(v)));
  // true 나 false 가 아닌 값은 거절한다(전체를 흰 바탕으로 내지 않는다)
  for (const bad of ['true', 1, null, {}]) {
    for (const view of [{ transparent: bad }, { sequence: 'sq1', transparent: bad }]) {
      const out = render(view);
      assert.equal(out.error, 'INVALID_INPUT', JSON.stringify(view));
      assert.equal(out.summary, 'view.transparent must be true or false. Leave it out for a white background');
    }
  }
  // 코어는 describe().views 에 밝힌 칸만 받는다. 화면의 저장과 AI 의 read_image 가 같은 검사를 지난다
  const views = pluginViews(w.engine, plan);
  for (const view of [{ transparent: true }, { sequence: 'sq1', transparent: true }]) assert.deepEqual(checkView(view, views, '작업 트리', 'save'), view);
  assert.throws(() => checkView({ sequence: 'sq1', transparant: true }, views, '작업 트리', 'save'), /transparant/);
});

test('그림: 목표의 왼쪽 위는 접어도 (0, 0) 이고, 선의 명령은 어느 상태에서나 같으며, 접힌 가지는 아래 가지를 숨긴다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  await sample(w);
  const body = (await w.reads.readConcept(w.ai)).body as any;
  const tasks = tasksOf(body);
  // 목록은 형제의 차례(order)로 정렬한 것이다. 다른 부모의 가지는 섞여 있어도 된다
  assert.deepEqual(tasks.map((t) => [t.id, t.parent, t.asks]).sort(), [['t1', null, 0], ['t2', 't1', 0], ['t3', 't2', 0], ['t4', 't2', 0], ['t5', 't1', 1], ['t6', 't5', 0]]);
  const { world: sw, draw } = taskPictureParts(tasks, { width: 800, height: 600 });
  assert.deepEqual(sw.viewport, { width: 800, height: 600 });
  assert.deepEqual(taskPictureParts(tasks).world.viewport, TP_SIZE);
  const open = sw.layout([]);
  const shut = sw.layout(['t2', 't5']);
  assert.deepEqual([open.boxes.t1.x, open.boxes.t1.y], [0, 0]);
  assert.deepEqual([shut.boxes.t1.x, shut.boxes.t1.y], [0, 0]);
  assert.deepEqual(Object.keys(shut.boxes).sort(), ['t1', 't2', 't5']);
  assert.deepEqual(open.edges.map((e) => e.id), ['t2', 't3', 't4', 't5', 't6']);
  assert.ok(open.boxes.t3.x > open.boxes.t2.x && open.boxes.t3.y > open.boxes.t2.y, '아래 가지는 들여 위 가지 아래에 놓인다');
  assert.equal(sw.parentOf('t3'), 't2');
  assert.equal(sw.parentOf('t1'), null);
  const sig = (d: string) => d.replace(/[^A-Za-z]/g, '');
  for (const L of [open, shut]) for (const e of L.edges) assert.equal(sig(draw.edge(L.boxes[e.from], L.boxes[e.to], e)), 'MLL');
  const seq = { start: { folded: ['t2'], view: { node: 't2' } }, steps: [{ do: 'unfold', node: 't2' }] };
  const tl = sequenceTimeline(seq, sw);
  // 가지 대상은 편 뒤에 아래로 늘어난 가지를 따라 내려간다(배율은 가장 큰 배율 2 에 막혀 같다)
  assert.ok(tl.ok && tl.seconds === 0.6 && tl.end.view.y > tl.start.view.y && tl.end.view.h === tl.start.view.h, JSON.stringify(tl.ok && [tl.start.view, tl.end.view]));
});
