// 읽기(글과 화면의 body), 코드 읽기, 그림의 보기 조건과 한도, 사람이 고른 것의 설명, 걸리는 시간(docs/ko/history/draft_plugin_3d.md 4.3, 7.6, 8절).
// 실제 코어 엔진과 격리 실행기(QuickJS)에 올려 돌린다. 장면은 scenes.ts 의 항구다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StateSnapshot } from '@aic/plugin-sdk';
import { svgToPng } from '../../../packages/core/src/render/png.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { TD } from './draw.js';
import { storyboard } from './load.ts';
import type { screenJson } from './logic.ts';
import { buildScene } from './model.ts';
import { SELECTION } from './pick.ts';
import { VIEWS } from './render.ts';
import { drawSnap, factSnap, harbour, inlineModel, MONSTER, type Harbour } from './scenes.ts';

type Any = Record<string, any>;
const call = (method: string, args: unknown[]) => runner.call(storyboard, method as 'describe', args as []) as any;
/** 코어가 project, readContent, describeSelection 에 주는 상태(모양 파일의 글이 없다). */
const snapOf = ({ w }: Harbour): Promise<StateSnapshot> => factSnap(w);
/** 코어가 AI 의 그림에 주는 상태(모양 파일의 글이 있다). */
const drawOf = ({ w }: Harbour): Promise<StateSnapshot> => drawSnap(w);
const text = async ({ w }: Harbour, target?: string) => (await w.reads.readConcept(w.ai, target ? { target } : null)).text;
const draw = (s: StateSnapshot, view: Any) => call('renderOutput', [s, { format: 'svg', revision: 'h1', view }]);
const harbour1 = await harbour();
const snap1 = await snapOf(harbour1);
const dsnap1 = await drawOf(harbour1);
/** 모양 파일의 점(파일에 든 JSON). */
const fileOf = (s: StateSnapshot, model: string) => JSON.parse((s.files![(s.records[model].content as Any).file] as Any).text) as { parts: Array<{ v: string }> };

test('전체 읽기: 컷, 캐릭터, 자세, 클립, 모양, 관계가 글에 있고 모양의 점은 글에도 body 에도 없다', async () => {
  const { w, ids } = harbour1;
  const r = await w.reads.readConcept(w.ai, null);
  for (const want of [/8 cuts \(16 s\), 3 characters, 9 props, 2 shapes made by code, 5 poses, 2 clips/, /- s3 \* "Claw on the crane" 2 s from 4\.5: .*plays k1 \(c1\), ps4 \(c2\), ps5 \(c3\)/, /- c2 \* "Orange worker" mannequin height 1\.7 at 10\.6,0,4\.4/, /- m1 \* "Monster" 19 joints, 10 parts/, /- k2 \* "Both run" 1\.5 s, keys at 0, 1\.5, moves c2, c3, used in s7/]) assert.match(r.text, want);
  const points = fileOf(dsnap1, ids.monster).parts[0].v;
  assert.ok(points.length > 1000);
  for (const t of [r.text, JSON.stringify(r.body)]) { assert.ok(!t.includes(points.slice(0, 60))); assert.ok(!t.includes('joint(s +'), '코드도 싣지 않는다'); }
  assert.ok(r.text.length < 14000, `${r.text.length}`);
  assert.doesNotMatch(r.text, /[\u2014\u00b7]|undefined|NaN|\[object/);
});

test('범위 읽기: 컷의 어느 순간은 그 컷의 것만, 그 밖의 record 와 점 범위, 없는 범위의 거절', async () => {
  const { w, ids } = harbour1;
  const cut = await text(harbour1, 's2');
  assert.match(cut, /"Workers look up"/);
  assert.match(cut, /c2 \* "Orange worker"/);
  assert.doesNotMatch(cut, /The roar|"Reaches for the crane"/);
  // 그림 밖의 괴수와 다른 컷의 자세, 모양, 클립은 싣지 않는다. 코어가 앞뒤에 붙이는 글(메모함, 내 변경 목록)은 빼고 본다
  const plain = (scope: Any | null) => call('project', [snap1, scope, []]).text as string;
  assert.doesNotMatch(plain({ target: 's2' }), /Monster|\bc1\b|\bps1\b|\bk1\b|\bm1\b/);
  assert.ok(plain({ target: 's2' }).length < plain(null).length * 0.6);
  // 두 순간의 손 위치가 다르고, 계산한 값과 같다
  const ix = TD.index((await w.reads.readConcept(w.ai, null)).body as never);
  for (const t of [0.4, 1.2]) {
    const got = await text(harbour1, `s3@${t}`);
    const at = TD.jointPos(ix, TD.worldAt(ix, { shot: 's3', t }), ids.big, 'leftHand')!;
    const m = /leftHand[^\n]* at (-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/.exec(got)!;
    m.slice(1).map(Number).forEach((v, i) => assert.ok(Math.abs(v - at[i]) < 0.01, `${m[0]} ${at}`));
  }
  for (const [id, want] of [[ids.big, /Claw on the crane/], [ids.tower, /pr3/], [ids.grab, /leftShoulder/], [ids.attack, /1\.2/], [ids.crane, /tower/], ['cam1', /camera/]] as Array<[string, RegExp]>) assert.match(await text(harbour1, id), want, id);
  for (const bad of ['zz9', 's99', 's3@50', 'mesh:c1', 'mesh:m9 m1']) await assert.rejects(w.reads.readConcept(w.ai, { target: bad }), bad);
  // 파일에 둔 모양은 범위 mesh: 로 읽어도 점 대신 파일 id 를 준다. 화면은 그 파일을 읽는다
  const mesh = await w.reads.readConcept(w.ai, { target: `mesh:${ids.monster}` });
  const monster = snap1.records[ids.monster].content as Any;
  assert.deepEqual(mesh.body, { version: 1, meshes: [{ id: ids.monster, digest: monster.digest, file: monster.file }] });
  assert.match(mesh.text, new RegExp(`The points of ${ids.monster} are in ${monster.file}\\.`));
  assert.match(await text(harbour1, ids.crane), /Points: in the work file file-\d+\./);
  // 없는 모양은 빼고 준다
  const some = call('project', [snap1, { targets: ['mesh:m99', `mesh:${ids.monster}`] }, []]);
  assert.deepEqual([some.json.meshes.map((m: Any) => m.id), some.records], [[ids.monster], [ids.monster]]);
  assert.match(some.text, /There is no shape m99 here/);
});

test('옛 모양(점이 record 안에 있음): 범위 mesh: 로 점을 주고, 글은 model.store 를 알리고, 그림과 손의 거리는 점으로 잰다', async () => {
  const w = await world('sqlite::memory:', [storyboard]);
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'model.add', as: '$m', input: { name: 'Monster', code: MONSTER } }, { op: 'model.add', as: '$n', input: { name: 'Other', code: 'part("x", "#112233"); box([0, 0.5, 0], 1);' } }]));
  await inlineModel(w, r.ids.$m);
  const h = { w, ids: {} };
  const s = await snapOf(h);
  const old = s.records[r.ids.$m].content as Any;
  assert.deepEqual([Array.isArray(old.mesh), old.file, old.size], [true, undefined, undefined]);
  const got = call('project', [s, { targets: [`mesh:${r.ids.$m}`, `mesh:${r.ids.$n}`] }, []]).json.meshes;
  assert.deepEqual(got.map((m: Any) => Object.keys(m).sort()), [['digest', 'id', 'mesh'], ['digest', 'file', 'id']]);
  assert.equal(TD.meshDigest(got[0].mesh), old.digest);
  const all = await text(h);
  assert.match(all, new RegExp(`- ${r.ids.$m} \\* "Monster".*points still in the work data \\(model\\.store moves them to a file\\)`));
  assert.doesNotMatch(all, new RegExp(`- ${r.ids.$n} \\* "Other".*points still`));
  assert.match(all, new RegExp(`- ${r.ids.$n} \\* "Other"`));
  // 옛 모양은 그림에서도 점으로 그린다(파일의 글이 없어도)
  const svg = draw(s, { model: r.ids.$m }).content as string;
  assert.ok(svg.length > 20000, `${svg.length}`);
});

test('사람은 AI 가 방금 만든, 아직 합치지 않은 모양의 점도 읽는다', async () => {
  const { w, ids } = harbour1;
  const got = (await w.reads.readConcept(w.human, { targets: [ids.monster, ids.crane].map((id) => `mesh:${id}`) }, null, { forScreen: true })) as Any;
  assert.deepEqual(got.body.meshes, [], '공유 기록에는 아직 없다');
  // 파일에 둔 모양은 파일 id 를 주고, 사람의 작업 파일 목록에 그 파일이 있다(화면은 호스트의 readFile 로 읽는다)
  assert.deepEqual(got.withOthers.meshes.map((m: Any) => [m.id, m.file]), [ids.monster, ids.crane].map((id) => [id, (snap1.records[id].content as Any).file]));
  const files = await w.tx((t) => t.workFiles());
  for (const m of got.withOthers.meshes) {
    const row = files.find((f) => f.id === m.file)!;
    assert.match(row.fileName, /^shape (Monster|Crane)\.json$/);
    const model = (got.withOthers.models ?? []).find((x: Any) => x.id === m.id) ?? (snap1.records[m.id].content as Any);
    assert.ok(TD.fileMesh((await w.tx((t) => t.blobBytes(row.digest)))!.toString('utf8'), model, true));
  }
});

test('손과 모양의 가장 가까운 곳: 파일의 글이 없는 부름(plan, project)은 부분의 상자로, 글이 있으면 점으로 잰다', async () => {
  const w = await world('sqlite::memory:', [storyboard]);
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'model.add', as: '$m', input: { code: 'part("ball", "#112233"); ball([0, 1, 0], 0.5, 24, 16);' } }, { op: 'prop.add', as: '$p', input: { shape: 'model', model: '$m' } }]));
  const nearest = (s: StateSnapshot) => { const m = buildScene(s); return TD.nearestOn(m.ix, TD.worldAt(m.ix, null), r.ids.$p, [2, 2, 0])!; };
  const box = nearest(await factSnap(w));
  assert.ok(Math.abs(box.distance - Math.hypot(1.5, 0.5)) < 1e-6, `${box.distance}`);
  box.at.forEach((v, i) => assert.ok(Math.abs(v - [0.5, 1.5, 0][i]) < 1e-6, `${box.at}`));
  const mesh = nearest(await drawSnap(w));
  assert.ok(Math.abs(mesh.distance - (Math.sqrt(5) - 0.5)) < 0.02, `${mesh.distance}`);
  // 상자 밖이면(within) 없다
  const m = buildScene(await factSnap(w));
  assert.equal(TD.nearestOn(m.ix, TD.worldAt(m.ix, null), r.ids.$p, [2, 2, 0], 1), null);
});

test('화면이 받는 body 로 TD.index 와 TD.paint 를 부르면 AI 의 그림과 같다', async () => {
  const { w, ids } = harbour1;
  const body = (await w.reads.readConcept(w.ai, null, null, { forScreen: true })).body as ReturnType<typeof screenJson>;
  assert.deepEqual([body.version, body.length, body.shots.map((s) => s.start)], [1, 16, [0, 3, 4.5, 6.5, 8, 10, 12.5, 14]]);
  // 화면처럼 모양 파일을 읽어 지문을 맞추어 본다(main.js 의 readStored)
  const meshes: Record<string, never> = {};
  for (const m of body.models) { const mesh = TD.fileMesh((dsnap1.files![(m as Any).file] as Any).text, m, true); assert.ok(mesh, m.id); meshes[m.id] = mesh as never; }
  const ix = TD.index(body, meshes);
  const state = TD.worldAt(ix, { shot: ids.cut3, t: 1 });
  const mine = TD.paint(ix, state, state.camera, 1280, 720);
  assert.ok(draw(dsnap1, { shot: ids.cut3, time: 1 }).content.includes(mine.body));
  // 파일의 글이 없으면(그림 밖의 부름, 너무 많은 글) 모양을 부분의 상자로 그린다
  const rough = draw(snap1, { shot: ids.cut3, time: 1 }).content as string;
  assert.ok(!rough.includes(mine.body) && rough.length < draw(dsnap1, { shot: ids.cut3, time: 1 }).content.length);
  const omitted: StateSnapshot = { ...dsnap1, files: Object.fromEntries(Object.entries(dsnap1.files!).map(([k, f]) => { const { text: _t, ...rest } = f as Any; return [k, { ...rest, textOmitted: true }]; })) } as StateSnapshot;
  assert.equal(draw(omitted, { shot: ids.cut3, time: 1 }).content, rough);
});

test('코드 읽기: 목록, 줄 범위, 거절', () => {
  const read = (view: Any) => call('readContent', [snap1, { revision: 'h1', view }]);
  const t = (view: Any) => read(view).parts.map((p: Any) => p.text).join('\n');
  assert.match(t({}), /- m1 "Monster", 12 lines, used by c1/);
  assert.ok(t({ model: 'm1' }).endsWith(MONSTER));
  assert.equal(read({ model: 'm1', lines: [2, 3] }).parts[1].text, MONSTER.split('\n').slice(1, 3).join('\n'));
  assert.equal(read({ model: 'm9' }).error, 'TARGET_NOT_FOUND');
  for (const bad of [{ model: 'm1', lines: [0, 2] }, { model: 'm1', lines: [99, 100] }, { lines: [1, 2] }, { shot: 's1' }]) assert.equal(read(bad).error, 'INVALID_INPUT', JSON.stringify(bad));
});

test('그림: 보기의 예가 모두 1MB 와 2초 안에 그려지고, 같은 보기는 같은 그림이다', async () => {
  const views: Any[] = [{}, ...VIEWS.map((v) => v.example), { pose: 'ps2', preset: 'top' }, { shot: 's3', labels: true, ids: true }, { clip: 'k2', strip: [0, 0.5, 1, 1.5] }, { shots: ['s2', 's7'] }, { camera: { target: [0, 4, 0], yaw: 30, pitch: 10, distance: 30, fov: 40, projection: 'orthographic' } }, { model: 'm2', camera: { target: [0, 5, 0], from: [12, 8, 14], lens: 35 } }, { shot: 's3', highlight: { joints: [{ character: 'c2', joint: 'head' }], props: ['pr3'], parts: [{ record: 'c1', part: 'leftClaws' }] } }];
  for (const view of views) {
    const t = performance.now();
    const r = draw(dsnap1, view);
    const ms = performance.now() - t;
    assert.equal(r.ok, true, `${JSON.stringify(view)} ${r.summary}`);
    assert.ok(ms < 2000, `${JSON.stringify(view)} 가 ${ms}ms 걸렸다`);
    assert.ok(r.content.length < 1_000_000 && Buffer.byteLength(r.content) < 1_048_576, `${JSON.stringify(view)} ${r.content.length}`);
    assert.doesNotMatch(r.content, /NaN|undefined|Infinity|<script|href/);
    assert.match(r.fileName, /^storyboard-h1-[\w.-]+\.svg$/);
  }
  assert.equal(draw(dsnap1, { shot: 's3' }).content, draw(dsnap1, { shot: 's3' }).content);
  // 실제 그림으로 바뀐다(코어가 AI 에게 주는 PNG 의 경로)
  const png = await svgToPng(draw(dsnap1, { shots: 'all' }).content, { scale: 1 });
  assert.deepEqual([png.width, png.height], [1280, 720]);
});

test('그림: 자세를 정해진 시점에서 보면 장면 전체가 아니라 그 캐릭터와 든 것에 맞춘다', () => {
  // 400m 바다와 크레인이 있는 장면의 1.7m 사람이다. 머리와 발이 그림의 위아래에 있어야 자세를 볼 수 있다
  const tall = (view: Any) => { const ys = [...draw(dsnap1, { ...view, highlight: { joints: [{ character: 'c2', joint: 'head' }, { character: 'c2', joint: 'leftFoot' }] } }).content.matchAll(/<circle[^>]* cy="([-\d.]+)"/g)].map((m) => Number(m[1])); return Math.max(...ys) - Math.min(...ys); };
  assert.ok(tall({ pose: 'ps4', preset: 'front' }) > 400, `${tall({ pose: 'ps4', preset: 'front' })}`);
  assert.ok(tall({ shot: 's3', preset: 'front' }) < 60, '컷은 장면 전체에 맞춘다');
});

test('그림: 틀린 보기는 조용히 빼지 않고 무엇이 틀렸는지 알린다', () => {
  for (const [view, want] of [
    [{ cut: 's1' }, /does not know: cut\. Fields it takes: shot/], [{ shot: 's99' }, /There is no cut "s99"\. Cuts: s1/], [{ shot: 's3', time: 9 }, /time is 0 to 2 seconds/], [{ time: 1 }, /time goes with shot or clip/],
    [{ shot: 's1', pose: 'ps1' }, /shot cannot be used with pose/], [{ shots: [] }, /1 to 12 cut ids/], [{ preset: 'under' }, /preset is one of front, back/], [{ sheet: ['front', 'up'] }, /sheet is one of/],
    [{ shot: 's3', strip: [0, 5] }, /strip is 0 to 2/], [{ shot: 's1', camera: { from: [1, 1, 1], yaw: 3 } }, /not both/], [{ skeleton: 'yes' }, /true or false/], [{ highlight: { joints: [{ character: 'c1', joint: 'wing' }] } }, /no joint "wing"/], [{ model: 'm1', lines: [1, 2] }, /read_content/],
  ] as Array<[Any, RegExp]>) assert.match(draw(dsnap1, view).summary, want, JSON.stringify(view));
  assert.equal(call('renderOutput', [dsnap1, { format: 'pdf', revision: 'h1', view: {} }]).error, 'UNSUPPORTED_CAPABILITY');
});

test('빈 작업과 컷만 있는 작업도 읽고 그린다', async () => {
  const w = await world('sqlite::memory:', [storyboard]);
  const h = { w, ids: {} };
  assert.equal(draw(await drawOf(h), {}).ok, true);
  assert.equal(draw(await drawOf(h), { shots: 'all' }).error, 'INVALID_STATE');
  ok(await w.apply(w.ai, await w.latest(), Array.from({ length: 14 }, (_, i) => ({ op: 'shot.add', input: { name: `장면 ${i + 1}`, action: '아직 글만 있다' } }))));
  assert.match(draw(await drawOf(h), {}).content, /\+2 more cuts/);
  assert.match(draw(await drawOf(h), { shots: 'all' }).summary, /There are 14 cuts, and one picture holds 12/);
  assert.match(await text(h), /장면 14/);
});

test('사람이 고른 것: 이름과 그때의 값을 지금 상태에서 다시 적고, 없어진 것은 gone 에 적는다', async () => {
  const { ids } = harbour1;
  const pick = (v: Any) => call('describeSelection', [snap1, { selection: v, redrawn: null, current: 'h1' }]);
  const r = pick({
    joints: [{ character: ids.big, joint: 'leftHand' }, { character: ids.man, joint: 'rightUpperArm' }], parts: [{ record: ids.big, part: 'leftClaws' }], props: [ids.tower],
    shot: ids.cut3, at: 1.2, playing: false, range: [0.5, 1.5], keys: [{ camera: true, at: [0, 0.7] }, { clip: ids.attack, who: 'picked', at: [1.2], t: [1.2] }], view: { camera: { target: [1, 5, 0], yaw: 40, pitch: 10, distance: 20, fov: 40, roll: 0, projection: 'perspective' } }, point: { character: ids.big, joint: 'leftHand', at: [4, 8, 2] },
  });
  for (const want of [/The person picked 2 joints and 1 part and 1 prop, at cut s3 "Claw on the crane" t 1\.2 of 2 s \(paused\), range 0\.5\.\.1\.5, keys 0, 0\.7, 1\.2:/, /- at 0: the camera: shot\.set \{\"id\":\"s3\",\"camera\":\{\"t\":0,/, /- at 0\.7: a camera key that is not there now/, /- at 1\.2: a key of k1 at 1\.2 that is not there now/, /- c1 leftHand not turned \| at /, /- c2 rightUpperArm bend 130 side 10 \[-130 0 -10\] \| at/, /- part "leftClaws" #4a5157 of c1 "Monster", made by the code of m1, follows leftHand/, /- pr3 model m2 "Crane".*\| world x/, /This cut: The monster reaches up/, /In this cut clip k1 moves c1, and this moment is k1 at 1\.2 s\./, /Last click: on c1 leftHand at 4,8,2/]) assert.match(r.text, want);
  assert.deepEqual([r.targets.sort(), r.gone], [['c1', 'c2', 'pr3', 's3'], []]);
  // 적어 준 보기를 그대로 넣으면 그림이 된다
  const view = JSON.parse(/with the view (\{.*\})/.exec(r.text)![1]);
  assert.equal(draw(dsnap1, view).ok, true);
  const gone = pick({ joints: [{ character: 'c9', joint: 'head' }], props: ['pr99'], shot: 's99', at: 0, playing: true });
  assert.deepEqual([gone.targets, gone.gone.sort()], [[], ['c9', 'pr99', 's99']]);
  assert.match(gone.text, /at cut s99, which is gone \(PLAYING/);
  assert.match(pick({ at: 0 }).text, /^The person picked a moment, at the rest pose/);
  for (const bad of [null, {}, { at: -1 }, { at: 0, props: 'pr1' }, { at: 0, joints: [{ character: 'c1' }] }, { at: 0, range: [2, 1] }, { at: 0, view: { camera: { yaw: 1 } } }, { at: 0, point: { at: [1] } }, { at: 0, keys: [1.2] }, { at: 0, keys: [{ clip: 'k1', who: 'all', at: [1, 2], t: [1] }] }, { at: 0, keys: [{ clip: 'k1', who: [{ joint: 'neck' }], at: [1], t: [1] }] }, { at: 0, view: { cutFov: 0 } }]) assert.equal(pick(bad as Any).error, 'INVALID_INPUT', JSON.stringify(bad));
  assert.match(SELECTION, /^rawdev\.threejs-storyboard\/selection-1$/);
});

test('큰 장면(컷 12, 괴수 하나, 소품 30, 사람 둘): 읽기, 그리기, 키 하나가 2초 안에 끝난다', async (t) => {
  const big = await harbour(21, 12);
  const s = await drawOf(big);
  assert.deepEqual(['shot', 'prop', 'character'].map((k) => Object.values(s.records).filter((r) => r.type === k).length), [12, 30, 3]);
  const time = (name: string, f: () => unknown) => { const a = performance.now(); f(); const ms = performance.now() - a; t.diagnostic(`${name} ${Math.round(ms)}ms`); assert.ok(ms < 2000, `${name} ${ms}`); };
  time('project', () => call('project', [s, null, []]));
  time('project s3', () => call('project', [s, { target: 's3' }, []]));
  time('renderOutput all', () => assert.ok(draw(s, { shots: 'all' }).content.length < 1_000_000));
  time('renderOutput s3', () => draw(s, { shot: 's3' }));
  const op = { op: 'key.set', input: { clip: big.ids.attack, character: big.ids.big, t: 0.8, joints: { leftElbow: [0, 0, 40] } } };
  time('plan key.set', () => assert.equal(call('plan', [s, op, { tempNames: [], stepIndex: 0 }]).error, undefined));
  time('validate', () => assert.deepEqual(call('validate', [s, Object.values(s.records).filter((r) => r.type !== 'instance').map((r) => r.id)]), []));
  const a = performance.now();
  ok(await big.w.apply(big.w.ai, await big.w.latest(), [op]));
  t.diagnostic(`key.set through the engine ${Math.round(performance.now() - a)}ms`);
});

test('많이 놓은 장면(컷 100, 소품 200, 사람 20)도 2초 안에 읽고 그리고, 뺀 것이 있으면 그림에 적는다', async (t) => {
  const s = structuredClone(await drawOf(await harbour(0, 12))) as Any;
  const of = (type: string) => Object.values(s.records).filter((r: any) => r.type === type) as Any[];
  const box = of('prop').find((r) => r.content.shape === 'box' && !r.content.parent && !r.content.attach)!;
  const person = of('character').find((r) => r.content.source === 'mannequin')!;
  for (let i = of('prop').length; i < 200; i += 1) s.records[`pr${i + 900}`] = { ...box, id: `pr${i + 900}`, content: { ...box.content, shape: ['box', 'cylinder', 'sphere'][i % 3], ...[{ size: [1, 1, 1] }, { size: undefined, radius: 0.4, height: 1 }, { size: undefined, radius: 0.4 }][i % 3], position: [(i % 25) * 1.5 - 18, 0.5, -Math.floor(i / 25) * 1.5] } };
  for (let i = of('character').length; i < 20; i += 1) s.records[`c${i + 900}`] = { ...person, id: `c${i + 900}`, content: { ...person.content, position: [(i % 10) * 1.2 - 6, 0, 2 - Math.floor(i / 10)] } };
  const order = of('scene')[0].content.shots as string[];
  const first = [...order];
  for (let i = 12; i < 100; i += 1) { s.records[`s${i + 900}`] = { ...s.records[first[i % 12]], id: `s${i + 900}` }; order.push(`s${i + 900}`); }
  const full = JSON.parse(JSON.stringify(s)) as StateSnapshot;
  const time = (name: string, f: () => Any) => { const a = performance.now(); const r = f(); t.diagnostic(`${name} ${Math.round(performance.now() - a)}ms`); return r; };
  assert.deepEqual(time('validate', () => call('validate', [full, Object.values(full.records).filter((r) => r.type !== 'instance').map((r) => r.id)])), []);
  time('project', () => call('project', [full, null, []]));
  const all = time('renderOutput all', () => draw(full, { shots: first })).content;
  assert.ok(all.length < 1_000_000 && /\d+ small objects left out/.test(all), String(all.length));
  time('renderOutput sheet', () => draw(full, { sheet: ['front', 'left', 'top', 'iso'] }));
  assert.ok(!/left out/.test(time('renderOutput s3', () => draw(full, { shot: 's3' })).content), '컷 하나의 큰 그림에는 모두 그린다');
});
