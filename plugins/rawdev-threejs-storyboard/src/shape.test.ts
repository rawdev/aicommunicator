// AI 가 쓴 모양 코드(docs/ko/history/draft_plugin_3d.md 5.8절): 만들어지는 것, 같은 결과, 한도, 나쁜 코드, 코드가 조작 밖에서 돌지 않는 것.
// 코드는 node 안에서 돌지 않게 되어 있으므로(shape.js) 모두 실제 코어 엔진과 격리 실행기(QuickJS)로 돌린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StateSnapshot } from '@aic/plugin-sdk';
import { pluginSnapshot } from '../../../packages/core/src/index.ts';
import { ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { storyboard } from './load.ts';
import type { ModelContent } from './model.ts';
import { buildShape, SHAPE_LIMITS } from './shape.js';
import { MONSTER, SNAIL } from './scenes.ts';

const blank = () => world('sqlite::memory:', [storyboard]);
const snap = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const send = async (w: World, code: string, more: Array<{ op: string; as?: string; input: Record<string, unknown> }> = []) => w.apply(w.ai, await w.latest(), [{ op: 'model.add', as: '$m', input: { name: 'Shape', code } }, ...more]);
const model = async (w: World, id: string) => (await snap(w)).records[id].content as ModelContent;
/** 거절되고 아무것도 바뀌지 않았는지 보고 그 까닭을 돌려준다. */
async function refused(w: World, code: string): Promise<string> {
  const before = await w.latest();
  const r = await send(w, code);
  assert.equal(r.ok, false, `거절해야 한다: ${code.slice(0, 80)}`);
  assert.equal(await w.latest(), before);
  return (r as { summary: string }).summary;
}

test('괴수와 달팽이: 관절, 부분, 크기, 같은 코드는 같은 결과', async () => {
  const [a, b] = [await blank(), await blank()];
  const r = ok(await send(a, MONSTER, [{ op: 'model.add', as: '$s', input: { code: SNAIL } }]));
  const m = await model(a, r.ids.$m);
  assert.equal(m.joints.length, 19);
  assert.deepEqual(m.parts.map((p) => p.name), ['torso', 'head', 'jaw', 'tail', 'leftArm', 'leftClaws', 'leftLeg', 'rightArm', 'rightClaws', 'rightLeg']);
  assert.equal(m.parts.reduce((s, p) => s + p.triangles, 0), 7636);
  // 지시서의 한도: 앞선 시험의 171KB 보다 커지지 않는다
  assert.ok(JSON.stringify(m.mesh).length < 80_000, `${JSON.stringify(m.mesh).length}`);
  const snail = await model(a, r.ids.$s);
  assert.deepEqual(snail.joints, []);
  assert.deepEqual(snail.parts.map((p) => p.name), ['shell', 'foot', 'neck', 'head', 'leftEye', 'rightEye']);
  const again = await model(b, ok(await send(b, MONSTER)).ids.$m);
  assert.deepEqual(again, { ...m, name: again.name });
  assert.match(JSON.stringify((r as unknown as { summary?: string }).summary ?? r), /10 parts \(torso, head/);
});

test('여러 도형과 이름 붙이기: box, ball, tube, lathe, extrude, grid, tri, 같은 부분에 이어 더하기', async () => {
  const w = await blank();
  const r = ok(await send(w, `
    joint("base", null, [0, 0, 0]); joint("top", "base", [0, 1, 0]);
    part("body", "#AABBCC", ["base", "top"]); box([0, .5, 0], [1, 1, 1]); ball([0, 1.5, 0], .3);
    part("trim", "#112233"); tube([[0,0,0],[0,1,0]], (u) => .1 + .1 * u, 8); lathe([[0, 2], [.2, 2.1], [0, 2.3]], [1, 0, 0]);
    extrude([[0,0],[1,0],[1,1]], .2, [0, 3, 0]); grid((u, v) => [u, 4, v], 2, 2); tri([0,0,0],[1,0,0],[0,1,0]);
    part("body"); box([0, 2.5, 0], .2);`));
  const m = await model(w, r.ids.$m);
  assert.deepEqual(m.parts.map((p) => [p.name, p.color, p.joints]), [['body', '#aabbcc', ['base', 'top']], ['trim', '#112233', ['base']]], '관절을 적지 않은 부분은 첫 관절을 따른다');
  assert.equal(m.parts[0].box[4], 2.6, '이어 더한 상자도 같은 부분이다');
});

test('나쁜 코드는 AI 가 고칠 수 있는 글로 거절하고, 줄 번호를 적는다', async () => {
  const w = await blank();
  const P = 'part("x", "#112233");';
  for (const [code, want] of [
    ['part("x"', /syntax|Syntax|expect/i],
    [`${P}\n\nbox([0,0,0],[1,1,1]);\nfoo();`, /line 4.*foo/s],
    [`${P}\nlet a = ;\nbox([0,0,0], 1);`, /line 2/],
    [`${P}\ntri([0,0,NaN],[0,0,0],[0,0,0])`, /line 2.*number/s],
    ['box([0,0,0],[1,1,1])', /part/],
    ['part("x","red"); box([0,0,0],1)', /line 1.*written like "#/],
    [`part("x","#112233","q"); box([0,0,0],1)`, /joint.*q|q.*joint/],
    ['joint("a",null,[0,0,0]);\njoint("a",null,[0,0,0])', /line 2.*a/s],
    ['joint("a","b",[0,0,0])', /b/],
    ['joint("a",null,[0,0,0]); joint("b",null,[0,0,0]); part("x","#112233","a"); box([0,0,0],1)', /root|parent/i],
    [`${P} grid((u) => [1, 2], 2, 2)`, /\[x, y, z\]|three|3/],
    [`${P} extrude([[0,0],[1,1],[1,0],[0,1]], 1)`, /cross/],
    ['', /code/],
    ['const a = 1;', /part|shape|nothing/i],
  ] as Array<[string, RegExp]>) {
    const said = await refused(w, code);
    assert.match(said, want, `${JSON.stringify(code)} 의 거절: ${said}`);
    assert.doesNotMatch(said, /[\u2014\u00b7]/);
  }
});

test('한도: 코드 길이, 삼각형, 부분, 관절, 크기', async () => {
  const w = await blank();
  assert.match(await refused(w, `// ${'a'.repeat(SHAPE_LIMITS.code)}`), /20000/);
  assert.match(await refused(w, 'part("x","#112233"); grid((u,v) => [u,v,0], 200, 200)'), /grid would make 80000 triangles\. One shape can have 50000/);
  assert.match(await refused(w, 'for (let i = 0; i < 101; i++) { part("p" + i, "#112233"); box([i,0,0], 1); }'), /100/);
  assert.match(await refused(w, 'joint("j0", null, [0,0,0]); for (let i = 1; i < 101; i++) joint("j" + i, "j0", [0,0,0]);'), /100/);
  assert.match(await refused(w, 'part("x","#112233"); box([0,0,0], 5000)'), /1,?000|meters/);
  // 세모를 넓은 곳에 흩어 놓으면 점을 함께 쓰지 못해 글이 길어진다
  assert.match(await refused(w, 'part("x","#112233"); let q = 1; const f = () => { q = (q * 48271) % 2147483647; return q / 2147483647 * 1900 - 950; }; for (let i = 0; i < 40000; i++) tri([f(),f(),f()],[f(),f(),f()],[f(),f(),f()]);'), /characters\. One shape can take 1000000/);
});

test('끝없는 반복, 메모리, 깊은 재귀는 그 요청만 실패하고 다음 요청은 된다', async () => {
  const w = await blank();
  for (const code of ['while (true) {}', 'const a = []; while (true) a.push(new Array(1e5).fill(1))', 'const f = (n) => [n].map((x) => f(x + 1)); f(0)']) {
    const before = await w.latest();
    const r = await send(w, code).catch((e: Error) => ({ ok: false, summary: e.message }));
    assert.equal(r.ok, false, code);
    assert.equal(await w.latest(), before);
    assert.equal(Object.values((await snap(w)).records).filter((x) => x.type === 'model').length, 0);
  }
  ok(await send(w, 'part("x","#112233"); box([0,0,0],1)'));
});

test('코드는 바깥에 닿지 못하고, 전역과 내장 객체를 바꿔 요청의 다른 결과를 속이지 못한다', async () => {
  const w = await blank();
  const P = 'part("x","#112233"); box([0,0,0],1);';
  for (const name of ['fetch', 'require', 'process', 'window', 'document', 'setTimeout', 'XMLHttpRequest', 'WebSocket', '__aicPlugin', '__aicInput', 'std', 'os']) {
    ok(await send(await blank(), `if (typeof ${name} !== "undefined" || "${name}" in globalThis) throw new Error("reached");${P}`));
  }
  for (const code of ['Math.random()', 'new Date()', 'Date.now()', 'fetch("http://example.com")']) assert.ok(await refused(w, `${code};${P}`), code);
  // import 는 읽어 올 곳이 없고, 나중에 도는 일(Promise, async)은 이 호출에서 돌지 않는다
  const late = ok(await send(w, `import("fs").then((m) => { box([0,9,0], 1); }); (async () => { await 0; box([0,9,0], 1); })(); Promise.resolve().then(() => box([0,9,0], 1)); ${P}`));
  assert.deepEqual((await model(w, late.ids.$m)).parts.map((p) => [p.triangles, p.box[4]]), [[12, 0.5]]);
  for (const code of [
    'Array.prototype.map = () => 1', 'JSON.stringify = () => "{}"', 'JSON = {}', 'globalThis.q = 1', 'delete globalThis.JSON', 'Object.defineProperty(Object.prototype, "x", { value: 1 })',
    '[][Symbol.iterator]().__proto__.next = () => ({ done: true })', 'Function("return this")().JSON = 1', 'String.prototype.slice = () => ""', 'Map.prototype.get = () => 1', 'Math.sqrt = () => 0', 'Object.setPrototypeOf(Object.prototype, {})',
  ]) assert.ok(await refused(w, `${code};${P}`), code);
  // 잡아서 감춘 실패도 실패다
  assert.ok(await refused(w, 'part("x","#112233"); try { box([0,0,0],[1,-1,1]) } catch (e) {} box([0,0,0],1)'));
  // 코드의 머리와 꼬리를 벗어나 바깥 글로 나가려는 것
  // 첫 모양(화살표 함수)만 보면 맞는 글이다. 함수를 닫고 바깥에서 돈 뒤 새 함수로 모양까지 만든다. 문법을 두 모양으로 보므로 돌기 전에 거절한다
  assert.match(await refused(w, `}); globalThis.q = 1; (function (joint, part, box) {${P}`), /The code is the body of one function/);
  for (const code of ['}, globalThis.q = 1, () => {', '}); globalThis.q = 1; (() => {', '} static { } m() {']) assert.ok(await refused(w, code), code);
  // 나쁜 코드 뒤의 같은 요청도, 좋은 코드 뒤의 다른 조작도 그대로다
  const r = ok(await send(w, `const keep = [].map; ${P}`, [{ op: 'prop.add', as: '$p', input: { shape: 'model', model: '$m', position: [1, 2, 3] } }, { op: 'shot.add', as: '$s', input: { name: 'A "quoted" name', action: 'one\ntwo' } }]));
  const s = await snap(w);
  assert.deepEqual((s.records[r.ids.$p].content as { position: number[] }).position, [1, 2, 3]);
  assert.deepEqual([(s.records[r.ids.$s].content as { name: string }).name, (s.records[r.ids.$s].content as { action: string }).action], ['A "quoted" name', 'one\ntwo']);
});

test('코드는 model.add 와 model.set 의 plan 밖에서 돌지 않는다', async () => {
  const w = await blank();
  const r = ok(await send(w, 'part("x","#112233"); box([0,0.5,0],1)', [{ op: 'prop.add', as: '$p', input: { shape: 'model', model: '$m' } }]));
  const s = await snap(w);
  // 돌면 반드시 실패하는 코드로 바꿔 넣는다. 받은 작업의 코드가 이렇게 올 수 있다
  const m = r.ids.$m;
  const bad: StateSnapshot = { ...s, records: { ...s.records, [m]: { ...s.records[m], content: { ...(s.records[m].content as object), code: 'while (true) {}' } } } };
  const call = (name: string, args: unknown[]) => runner.call(storyboard, name as 'describe', args as []) as unknown as Record<string, unknown>;
  assert.equal(typeof call('project', [bad, null, []]).text, 'string');
  assert.equal(typeof call('project', [bad, { target: m }, []]).text, 'string');
  assert.equal(typeof call('project', [bad, { target: `mesh:${m}` }, []]).text, 'string');
  // 코어는 인스턴스 record 를 validate 에 보내지 않는다
  assert.deepEqual(call('validate', [bad, Object.values(bad.records).filter((x) => x.type !== 'instance').map((x) => x.id)]), []);
  for (const view of [{}, { model: m }, { preset: 'iso' }]) assert.equal(call('renderOutput', [bad, { format: 'svg', revision: 'h1', view }]).ok, true);
  assert.match(JSON.stringify(call('readContent', [bad, { revision: 'h1', view: { model: m } }])), /while \(true\)/);
  assert.equal(typeof call('describeSelection', [bad, { selection: { at: 0, parts: [{ record: r.ids.$p, part: 'x' }] }, redrawn: null, current: 'h1' }]).text, 'string');
  assert.deepEqual(call('resolveTarget', [bad, { id: m }]).found, true);
  // 이름만 바꾸는 model.set 도, 다른 조작도 돌리지 않는다
  for (const op of [{ op: 'model.set', input: { id: m, name: 'Other' } }, { op: 'prop.set', input: { id: r.ids.$p, position: [1, 0, 0] } }, { op: 'prop.add', input: { shape: 'model', model: m } }]) {
    assert.equal(call('plan', [bad, op, { tempNames: [], stepIndex: 0 }]).error, undefined, op.op);
  }
  // node 에서 바로 부르면 아예 돌리지 않는다(QuickJS 밖에서 AI 의 코드가 도는 일을 막는다)
  assert.throws(() => buildShape('part("x","#112233"); box([0,0,0],1)'));
});
