// 바깥 툴 예제(examples/outside-tool)의 맞추기(가이드 4.10절). 플러그인의 진짜 논리(plugin/logic.js)를 코어에 올리고, 가짜 편집기의 장면
// (tool/scene.mjs)과 맞추기 계산(plugin/src/reconcile.js)을 화면의 차례(ui/index.html 의 syncOnce)대로 이어 규칙 1~6 의 경우를 모두 본다.
// 중계기는 부르지 않고 같은 함수를 직접 부른다(중계기와 편집기의 HTTP 는 outside-tool-relay.test.ts 가 본다).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OperationResponse, OperationStep } from '@aic/protocol';
import { AI_ID, HUMAN_ID, Undos } from '../../packages/core/src/index.ts';
import { fail, ok, runner, world, type World } from '../conformance/helpers.ts';
import { otCalls, otChoose, otReconcile, type OtPlan, type OtScene, type OtWork } from '../../examples/outside-tool/plugin/src/reconcile.js';
import * as S from '../../examples/outside-tool/tool/scene.mjs';

const exampleDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../examples/outside-tool');
const plugin = runner.load(path.join(exampleDir, 'plugin'));
const RELAY = 'Example editor';

type Doc = { documentId: string; participant: string };
let seq = 0;
const rid = () => `ot${(seq += 1)}`;

/** 중계기가 편집기에 넘기는 것과 같다. 입력은 JSON 으로 오가므로 복사해서 넘긴다. */
function relayTo(scene: S.Scene, action: string, input: Record<string, unknown>) {
  const i = structuredClone(input) as Record<string, never>;
  if (action === 'create_boxes') return S.createBoxes(scene, i.boxes);
  if (action === 'set_boxes') return S.setBoxes(scene, i.boxes);
  if (action === 'delete_boxes') return S.deleteBoxes(scene, i.boxes ?? [], i.forget ?? []);
  if (action === 'reveal') return S.reveal(scene, i.ids);
  if (action === 'link_scene') return S.linkScene(scene, i.link);
  throw new Error(`모르는 동작 ${action}`);
}

/** 플러그인 화면 하나. 읽고, 비교하고, 보내고, 쓴다(ui/index.html 의 syncOnce 와 같은 차례). */
class Screen {
  calls: string[] = [];
  writes: OperationResponse[] = [];
  /** 다음 n 번의 중개기 호출이 실패한다(편집기가 꺼졌거나 호출이 거절됨). 실패한 호출은 편집기를 바꾸지 않는다 */
  failNext = 0;
  last: OtPlan | null = null;
  constructor(
    readonly w: World,
    readonly human: Doc,
    readonly scene: S.Scene,
  ) {}

  /** 호스트는 다른 쪽이 커서를 쥔 동안 화면에 edit: false 를 준다 */
  canWrite() {
    const v = this.w.engine.cursors.view(this.human.documentId);
    return v.holder === null || (v.holder === 'human' && v.participant === this.human.participant);
  }

  async read() {
    const c = await this.w.reads.readConcept(this.human, null);
    return { base: c.base, instance: c.instance, work: (c.withOthers ?? c.body) as OtWork };
  }

  relay(action: string, input: Record<string, unknown>) {
    this.calls.push(action);
    if (this.failNext > 0) {
      this.failNext -= 1;
      return false;
    }
    relayTo(this.scene, action, input);
    return true;
  }

  /** 편집기에서 온 값을 넣는 쓰기는 relay 표시를 단다(가이드 4.10절 8번). [Link] 의 쓰기는 편집기에서 온 것이 아니라 달지 않는다 */
  async write(steps: OperationStep[], base?: string, fromTool = true) {
    const r = await this.w.engine.apply(this.human, { requestId: rid(), base: base ?? (await this.read()).base, steps, ...(fromTool ? { relay: RELAY } : {}) });
    this.writes.push(r);
    return r;
  }

  plan(work: OtWork, canWrite = this.canWrite()) {
    return otReconcile(work, S.sceneView(this.scene) as OtScene, { canWrite });
  }

  /** 한 번 비교한다. 보냈거나 썼으면 true 다 */
  async once(canWrite = this.canWrite()) {
    const { base, work } = await this.read();
    const plan = this.plan(work, canWrite);
    this.last = plan;
    if (plan.link !== 'linked') return false;
    let did = false;
    for (const c of otCalls(plan.send)) {
      if (!this.relay(c.action, c.input)) return did;
      did = true;
    }
    if (plan.steps.length > 0 && (await this.write(plan.steps, base)).ok) did = true;
    return did;
  }

  /** 할 일이 없을 때까지 비교한다. 마지막(할 일이 없던) 계획을 돌려준다 */
  async sync() {
    for (let i = 0; i < 8; i += 1) if (!(await this.once())) return this.last!;
    throw new Error('맞추기가 끝나지 않는다');
  }

  /** [Link]. 작업에 키를 쓰고 장면을 이 작업에 잇는다 */
  async link() {
    const key = randomBytes(16).toString('hex');
    ok(await this.write([{ op: 'tool.link', input: { key } }], undefined, false));
    relayTo(this.scene, 'link_scene', { link: key });
    return key;
  }
}

/** 커서를 켠 코어(실제 코어와 같다)와 예제 플러그인의 작업, 이어 둔 장면 하나, 화면 하나. */
async function setup({ linked = true }: { linked?: boolean } = {}) {
  const w = await world(undefined, [plugin]);
  w.engine.cursorOn = true;
  const scene = S.newScene();
  const s = new Screen(w, w.human, scene);
  if (linked) {
    await s.link();
    // 잇기는 사람의 쓰기라 커서를 쥔다. [Done] 으로 돌려준다
    await w.engine.cursorAction(w.human, { action: 'done' });
  }
  const ai = async (steps: OperationStep[]) => ok(await w.apply(w.ai, await w.latest(), steps));
  const aiDone = () => w.engine.cursors.release(w.documentId, AI_ID);
  const holder = () => w.engine.cursors.view(w.documentId).holder;
  const records = async () => ((await s.read()).work.boxes);
  const box = (aicId: string) => scene.boxes.find((b) => b.aicId === aicId);
  return { w, scene, s, ai, aiDone, holder, records, box };
}

const vals = (o: { name: string; x: number; y: number; color: string }) => ({ name: o.name, x: o.x, y: o.y, color: o.color });

test('AI 의 변경: 화면이 편집기에 보내고 기준도 함께 보낸다. 화면은 쓰지 않으므로 커서는 AI 에게 그대로이고 revision 도 늘지 않는다', async () => {
  const { w, scene, s, ai, holder, box } = await setup();
  const add = await ai([{ op: 'box.add', as: '$a', input: { name: 'Start', x: 40, y: 40, color: 'green' } }]);
  const id = add.ids.$a;
  const rev = await w.latest();
  await s.sync();
  assert.equal(scene.boxes.length, 1);
  assert.deepEqual({ ...vals(box(id)!), base: box(id)!.base }, { name: 'Start', x: 40, y: 40, color: 'green', base: { name: 'Start', x: 40, y: 40, color: 'green' } });
  assert.equal(await w.latest(), rev, '화면은 쓰지 않는다');
  assert.equal(holder(), 'ai');

  await ai([{ op: 'box.set', input: { box: id, x: 300, name: 'Begin' } }]);
  const rev2 = await w.latest();
  await s.sync();
  assert.deepEqual(vals(box(id)!), { name: 'Begin', x: 300, y: 40, color: 'green' });
  assert.deepEqual(box(id)!.base, vals(box(id)!), '값과 기준이 한 번에 간다');
  assert.equal(await w.latest(), rev2);
  assert.equal(holder(), 'ai');

  // 다시 비교해도 보낼 것이 없다(되돌아오는 반영 없음)
  const calls = s.calls.length;
  const version = scene.version;
  const plan = await s.sync();
  assert.equal(s.calls.length, calls);
  assert.equal(scene.version, version);
  assert.deepEqual(plan.send, { create: [], set: [], remove: [], forget: [] });
  assert.deepEqual(plan.steps, []);
  await w.storage.close();
});

test('사람이 편집기에서 바꾼 것: 화면이 relay 표시로 record 에 넣고, 돌아온 revision 은 기준만 고친 뒤 더 할 일이 없다', async () => {
  const { w, scene, s, ai, aiDone, holder, records, box } = await setup();
  const id = (await ai([{ op: 'box.add', as: '$a', input: { name: 'Start', x: 40, y: 40 } }])).ids.$a;
  await s.sync();
  aiDone();
  const t = box(id)!.id;
  S.editSet(scene, t, { x: 500, color: 'red' });
  const before = s.writes.length;
  await s.sync();
  assert.equal(s.writes.length, before + 1, '쓰기는 한 번이다');
  assert.deepEqual((await records()).map((r) => [r.id, r.x, r.color, r.toolId]), [[id, 500, 'red', t]]);
  assert.deepEqual(box(id)!.base, vals(box(id)!), '돌아온 revision 은 기준만 고친다');
  // 화면의 쓰기는 사람의 쓰기라 빈 커서를 쥔다(가이드 4.10절 5번)
  assert.equal(holder(), 'human');
  // AI 가 다음에 읽으면(사람의 변경이 공통에 들어간 뒤) 바깥 자료로 표시된다
  ok(await w.apply(w.ai, await w.latest(), []));
  const forAi = await w.reads.readConcept(w.ai, null);
  assert.deepEqual(forAi.outside?.records.map((r) => [r.record, r.connection]), [[id, 'outside-tool-example']]);
  assert.match(forAi.text, /Relay data/);

  const rev = await w.latest();
  const calls = s.calls.length;
  await s.sync();
  assert.equal(await w.latest(), rev, '더 쓰지 않는다');
  assert.equal(s.calls.length, calls, '더 보내지 않는다');
  await w.storage.close();
});

test('부딪힘: 양쪽이 모두 바꾸면 어느 쪽도 덮지 않는다. 사람이 고르면 편집기 값이나 작업의 값으로 맞춘다', async () => {
  const { w, scene, s, ai, aiDone, records, box } = await setup();
  const id = (await ai([{ op: 'box.add', as: '$a', input: { name: 'Start', x: 40, y: 40 } }])).ids.$a;
  await s.sync();
  const t = box(id)!.id;

  // 1) AI 가 300 으로, 사람이 편집기에서 500 으로 옮겼다
  await ai([{ op: 'box.set', input: { box: id, x: 300 } }]);
  S.editSet(scene, t, { x: 500 });
  const plan = await s.sync();
  assert.deepEqual(plan.conflicts.map((c) => [c.kind, c.box, c.toolId, c.here?.x, c.there?.x, c.base?.x]), [['both_changed', id, t, 300, 500, 40]]);
  assert.equal(box(id)!.x, 500, '편집기 값을 덮지 않는다');
  assert.equal((await records())[0].x, 300, '작업의 값을 덮지 않는다');
  assert.equal(box(id)!.base!.x, 40, '기준도 그대로다');
  // 사람이 [Use the editor's] 를 고른다. 쓰기라 커서가 필요하다
  aiDone();
  const take = otChoose(plan.conflicts[0], 'tool');
  assert.deepEqual(take.send, { create: [], set: [], remove: [], forget: [] });
  ok(await s.write(take.steps));
  const after = await s.sync();
  assert.deepEqual(after.conflicts, []);
  assert.equal((await records())[0].x, 500);
  assert.deepEqual(box(id)!.base, vals(box(id)!));
  await w.engine.cursorAction(w.human, { action: 'done' });

  // 2) 다시 부딪히고 이번에는 [Use this work's] 를 고른다. 보내기만 하므로 커서가 필요 없다
  await ai([{ op: 'box.set', input: { box: id, x: 100 } }]);
  S.editSet(scene, t, { x: 700 });
  const again = await s.sync();
  assert.equal(again.conflicts.length, 1);
  const keep = otChoose(again.conflicts[0], 'work');
  assert.deepEqual(keep.steps, []);
  for (const c of otCalls(keep.send)) s.relay(c.action, c.input);
  assert.equal(box(id)!.x, 100);
  const done = await s.sync();
  assert.deepEqual(done.conflicts, []);
  assert.equal((await records())[0].x, 100);
  await w.storage.close();
});

test('화면이 읽은 뒤 보내기 전에 사람이 편집기에서 고친 값은 덮지 않는다(expect). 다음 비교가 부딪힘으로 보인다', async () => {
  const { w, scene, s, ai, records, box } = await setup();
  const id = (await ai([{ op: 'box.add', as: '$a', input: { name: 'A', x: 40 } }])).ids.$a;
  await s.sync();
  await ai([{ op: 'box.set', input: { box: id, x: 300 } }]);
  const plan = s.plan((await s.read()).work);
  // 보내기가 닿기 전에 사람이 옮겼다
  S.editSet(scene, box(id)!.id, { x: 777 });
  for (const c of otCalls(plan.send)) s.relay(c.action, c.input);
  assert.deepEqual([box(id)!.x, box(id)!.base!.x], [777, 40], '사람의 값과 기준이 그대로다');
  const next = await s.sync();
  assert.deepEqual(next.conflicts.map((c) => [c.kind, c.here?.x, c.there?.x]), [['both_changed', 300, 777]]);
  assert.equal((await records())[0].x, 300);
  await w.storage.close();
});

test('두 화면이 같은 것을 보내도 결과가 같다. 같은 만들기, 같은 값 두기, 같은 들이기를 두 번 해도 하나다', async () => {
  const { w, scene, s, ai, aiDone, records, box } = await setup();
  const s2 = new Screen(w, w.human, scene);
  const id = (await ai([{ op: 'box.add', as: '$a', input: { name: 'Start' } }])).ids.$a;
  // 두 창이 같은 상태를 읽고 둘 다 보낸다
  const p1 = s.plan((await s.read()).work);
  const p2 = s2.plan((await s2.read()).work);
  assert.deepEqual(p1, p2);
  for (const c of otCalls(p1.send)) s.relay(c.action, c.input);
  const version = scene.version;
  for (const c of otCalls(p2.send)) s2.relay(c.action, c.input);
  assert.equal(scene.boxes.length, 1, '두 번째 만들기는 아무것도 만들지 않는다');
  assert.equal(scene.version, version);

  // 같은 값 두기를 두 번
  await ai([{ op: 'box.set', input: { box: id, y: 200 } }]);
  const q1 = s.plan((await s.read()).work);
  const q2 = s2.plan((await s2.read()).work);
  for (const c of otCalls(q1.send)) s.relay(c.action, c.input);
  const v2 = scene.version;
  for (const c of otCalls(q2.send)) s2.relay(c.action, c.input);
  assert.equal(box(id)!.y, 200);
  assert.equal(scene.version, v2, '두 번째 값 두기는 바꾸는 것이 없다');
  aiDone();

  // 사람이 편집기에서 바꾸고 두 창이 같은 들이기를 쓴다. 두 번째는 빈 변경이다(실패가 아니다)
  S.editSet(scene, box(id)!.id, { name: 'Moved' });
  const { base, work } = await s.read();
  const r1 = s.plan(work);
  const r2 = s2.plan(work);
  ok(await s.write(r1.steps, base));
  const second = ok(await s2.write(r2.steps, await w.latest()));
  assert.deepEqual(second.created, []);
  assert.match(second.summary, /already has the editor's values/, '빈 변경이다');
  assert.deepEqual((await records()).map((r) => [r.id, r.name]), [[id, 'Moved']]);

  // 사람이 만든 상자도 두 창이 같이 들여도 record 는 하나다
  const t2 = S.editCreate(scene, { name: 'Mine', x: 10, y: 10, color: 'gray' });
  const now = await s.read();
  const a1 = s.plan(now.work);
  const a2 = s2.plan(now.work);
  ok(await s.write(a1.steps, now.base));
  ok(await s2.write(a2.steps, await w.latest()));
  assert.deepEqual((await records()).filter((r) => r.toolId === t2).length, 1);
  await w.storage.close();
});

test('새 물체: 화면이 닫혀 있을 때 AI 가 만든 상자는 열 때 한 번 간다. 만들기를 보내고 답을 보기 전에 닫혀도 두 번 만들지 않는다', async () => {
  const { w, scene, ai, aiDone, box } = await setup();
  // 화면이 닫혀 있다
  const a = (await ai([{ op: 'box.add', as: '$a', input: { name: 'A' } }])).ids.$a;
  const b = (await ai([{ op: 'box.add', as: '$b', input: { name: 'B' } }])).ids.$b;
  aiDone();
  const opened = new Screen(w, w.human, scene);
  await opened.sync();
  assert.deepEqual(scene.boxes.map((x) => x.aicId), [a, b]);

  // 만들기를 보낸 뒤 답을 보기 전에 화면이 닫혔다. 화면은 다시 보낼 수도 있다
  const c = (await ai([{ op: 'box.add', as: '$c', input: { name: 'C' } }])).ids.$c;
  const first = new Screen(w, w.human, scene);
  const plan = first.plan((await first.read()).work);
  const create = otCalls(plan.send).find((x) => x.action === 'create_boxes')!;
  first.relay(create.action, create.input);
  first.relay(create.action, create.input);
  const reopened = new Screen(w, w.human, scene);
  const after = await reopened.sync();
  assert.deepEqual(scene.boxes.map((x) => x.aicId), [a, b, c]);
  assert.deepEqual(after.send.create, []);
  assert.ok(box(c)!.base, '만들 때 기준도 적힌다');
  // record 에 툴 id 를 쓰지 않는다. 짝은 편집기 쪽의 record id 로 찾는다
  const rows = (await reopened.read()).work.boxes;
  assert.deepEqual(rows.map((r) => r.toolId), [null, null, null]);
  assert.deepEqual(after.toolOf, { [a]: box(a)!.id, [b]: box(b)!.id, [c]: box(c)!.id });
  await w.storage.close();
});

test('사람이 편집기에서 만든 상자: 화면이 record 를 만들고 record id 와 기준을 상자에 적는다. 잇기 전에 있던 상자도 잇는 때 들어온다', async () => {
  const { w, scene, s, records, box } = await setup({ linked: false });
  const t1 = S.editCreate(scene, { name: 'Before 1', x: 10, y: 10, color: 'gray' });
  const t2 = S.editCreate(scene, { name: 'Before 2', x: 200, y: 10, color: 'blue' });
  // 잇기 전에는 아무것도 하지 않는다
  const none = await s.sync();
  assert.equal(none.link, 'none');
  assert.deepEqual(s.calls, []);
  assert.deepEqual(await records(), []);

  await s.link();
  await s.sync();
  const rows = await records();
  assert.deepEqual(rows.map((r) => [r.name, r.toolId]), [['Before 1', t1], ['Before 2', t2]]);
  for (const r of rows) assert.deepEqual({ aicId: box(r.id)?.aicId, base: box(r.id)?.base }, { aicId: r.id, base: vals(r) });

  // 잇고 난 뒤 만든 상자
  const t3 = S.editCreate(scene, { name: 'After', x: 400, y: 300, color: 'purple' });
  await s.sync();
  const added = (await records()).find((r) => r.toolId === t3)!;
  assert.equal(box(added.id)?.id, t3);
  // 들인 조작은 화면용이고 relay 표시가 있다
  ok(await w.apply(w.ai, await w.latest(), []));
  const forAi = await w.reads.readConcept(w.ai, null);
  assert.ok(forAi.outside?.records.some((r) => r.record === added.id));
  await w.storage.close();
});

test('복사: 사본이 같은 record id 를 지니면 앞의 것이 원본이고 사본은 새 record 가 된다. 같은 툴 id 가 둘이면 손대지 않고 문제로 보인다', async () => {
  const { w, scene, s, ai, aiDone, records, box } = await setup();
  const id = (await ai([{ op: 'box.add', as: '$a', input: { name: 'Original', x: 40, y: 40 } }])).ids.$a;
  await s.sync();
  aiDone();
  const original = box(id)!.id;
  const [copy] = S.editCopy(scene, [original]);
  assert.equal(scene.boxes.find((b) => b.id === copy)!.aicId, id, '사본은 record id 를 지닌다');
  await s.sync();
  const rows = await records();
  assert.equal(rows.length, 2);
  const made = rows.find((r) => r.id !== id)!;
  assert.deepEqual([made.toolId, made.x, made.y], [copy, 60, 60]);
  assert.equal(scene.boxes.find((b) => b.id === original)!.aicId, id, '원본은 제 record 를 지킨다');
  assert.equal(scene.boxes.find((b) => b.id === copy)!.aicId, made.id, '사본에는 새 record id 가 적힌다');

  // 같은 툴 id 가 둘이 된 장면(이 편집기는 만들지 않지만 진짜 툴은 그럴 수 있다)
  const dup = scene.boxes.find((b) => b.id === original)!;
  scene.boxes.push({ ...dup, x: 900 });
  scene.version += 1;
  const calls = s.calls.length;
  const rev = await w.latest();
  const plan = await s.sync();
  assert.deepEqual(plan.problems, [{ kind: 'same_tool_id', toolId: original, count: 2 }]);
  assert.equal(s.calls.length, calls, '그 record 를 새 상자로 다시 만들지 않는다');
  assert.equal(await w.latest(), rev, '그 record 를 지우거나 바꾸지 않는다');
  assert.equal(scene.boxes.length, 3);
  await w.storage.close();
});

test('지우기 네 경우: 편집기에서 지웠고 record 가 그대로면 record 를 지운다. 작업에서 지웠고 상자가 그대로면 상자를 지운다. 한쪽이 지우고 다른 쪽이 고쳤으면 부딪힘이다', async () => {
  const { w, scene, s, ai, aiDone, records, box } = await setup();
  const ids = (await ai([
    { op: 'box.add', as: '$a', input: { name: 'A' } },
    { op: 'box.add', as: '$b', input: { name: 'B' } },
    { op: 'box.add', as: '$c', input: { name: 'C' } },
    { op: 'box.add', as: '$d', input: { name: 'D' } },
  ])).ids;
  await s.sync();
  aiDone();
  const tool = (id: string) => box(id)!.id;
  const [ta, tb, tc, td] = [ids.$a, ids.$b, ids.$c, ids.$d].map(tool);

  // 1) 편집기에서 지웠고 record 는 기준과 같다: record 를 지운다. 들인 지우기는 편집기 목록에서 잊는다
  S.editDelete(scene, [ta]);
  await s.sync();
  assert.ok(!(await records()).some((r) => r.id === ids.$a));
  assert.deepEqual(scene.removed, []);
  await w.engine.cursorAction(w.human, { action: 'done' });

  // 2) 편집기에서 지웠는데 AI 가 그 사이 고쳤다: 부딪힘. [Put it back in the editor] 는 새 상자로 다시 만든다
  await ai([{ op: 'box.set', input: { box: ids.$b, x: 333 } }]);
  S.editDelete(scene, [tb]);
  const p2 = await s.sync();
  assert.deepEqual(p2.conflicts.map((c) => [c.kind, c.box]), [['changed_here_removed_there', ids.$b]]);
  assert.ok((await records()).some((r) => r.id === ids.$b), 'record 를 지우지 않는다');
  for (const c of otCalls(otChoose(p2.conflicts[0], 'work').send)) s.relay(c.action, c.input);
  assert.equal(box(ids.$b)!.x, 333);
  assert.notEqual(box(ids.$b)!.id, tb, '새 툴 id 다');
  assert.deepEqual((await s.sync()).conflicts, []);

  // 3) AI 가 record 를 지웠고 상자는 기준과 같다: 상자를 지운다
  await ai([{ op: 'box.remove', input: { box: ids.$c } }]);
  await s.sync();
  assert.ok(!scene.boxes.some((b) => b.id === tc));

  // 4) AI 가 record 를 지웠는데 사람이 그 사이 상자를 고쳤다: 부딪힘. [Keep the editor's box] 는 새 record 로 들인다
  await ai([{ op: 'box.remove', input: { box: ids.$d } }]);
  S.editSet(scene, td, { name: 'D changed' });
  const p4 = await s.sync();
  assert.deepEqual(p4.conflicts.map((c) => [c.kind, c.box, c.toolId]), [['removed_here_changed_there', ids.$d, td]]);
  assert.ok(scene.boxes.some((b) => b.id === td), '상자를 지우지 않는다');
  aiDone();
  ok(await s.write(otChoose(p4.conflicts[0], 'tool').steps));
  await s.sync();
  const kept = (await records()).find((r) => r.toolId === td)!;
  assert.equal(kept.name, 'D changed');
  assert.equal(scene.boxes.find((b) => b.id === td)!.aicId, kept.id);

  // 4 의 다른 고르기: [Remove it from the editor]
  await w.engine.cursorAction(w.human, { action: 'done' });
  await ai([{ op: 'box.remove', input: { box: kept.id } }]);
  S.editSet(scene, td, { name: 'D again' });
  const p5 = await s.sync();
  assert.equal(p5.conflicts.length, 1);
  for (const c of otCalls(otChoose(p5.conflicts[0], 'work').send)) s.relay(c.action, c.input);
  assert.ok(!scene.boxes.some((b) => b.id === td));
  assert.deepEqual((await s.sync()).conflicts, []);
  await w.storage.close();
});

test('커서: AI 가 쥔 동안 편집기의 변경은 기다리고 잃지 않는다. 화면이 써 보아도 거절될 뿐이고, 커서가 비면 들어온다', async () => {
  const { w, scene, s, ai, aiDone, records, box } = await setup();
  const id = (await ai([{ op: 'box.add', as: '$a', input: { name: 'A', x: 40 } }])).ids.$a;
  await s.sync();
  const t = box(id)!.id;
  S.editSet(scene, t, { x: 640 });
  const writes = s.writes.length;
  const waiting = await s.sync();
  assert.equal(waiting.waiting, 1);
  assert.deepEqual(waiting.steps, []);
  assert.equal(s.writes.length, writes, '쓰지 않는다');
  assert.equal((await records())[0].x, 40);
  assert.deepEqual([box(id)!.x, box(id)!.base!.x], [640, 40], '편집기의 값과 기준이 그대로 있다');

  // 쓸 수 있다고 잘못 알고 써도 코어가 거절하고 아무것도 바뀌지 않는다
  await s.once(true);
  fail(s.writes.at(-1)!, 'INVALID_STATE', 'cursor_with_ai');
  assert.equal((await records())[0].x, 40);

  aiDone();
  const after = await s.sync();
  assert.equal(after.waiting, 0);
  assert.equal((await records())[0].x, 640);
  assert.deepEqual(box(id)!.base, vals(box(id)!));
  await w.storage.close();
});

test('실패: 중개기 호출이 실패하면 편집기도 기준도 바뀌지 않고, 다음 비교가 다시 보낸다', async () => {
  const { w, scene, s, ai, box } = await setup();
  const id = (await ai([{ op: 'box.add', as: '$a', input: { name: 'A', x: 40 } }])).ids.$a;
  s.failNext = 1;
  await s.once();
  assert.equal(scene.boxes.length, 0);
  await s.sync();
  assert.equal(scene.boxes.length, 1, '다시 보내서 하나 만든다');

  await ai([{ op: 'box.set', input: { box: id, x: 300 } }]);
  s.failNext = 1;
  await s.once();
  assert.deepEqual([box(id)!.x, box(id)!.base!.x], [40, 40], '실패한 보내기는 값도 기준도 바꾸지 않는다');
  await s.sync();
  assert.deepEqual([box(id)!.x, box(id)!.base!.x], [300, 300]);
  await w.storage.close();
});

test('되돌리기와 restore: record 가 되감기면 다음 비교가 그 값을 편집기에 보낸다. 되돌린 것이 사람의 변경으로 오해되어 사라지지 않는다', async () => {
  const { w, scene, s, ai, aiDone, records, box } = await setup();
  const id = (await ai([{ op: 'box.add', as: '$a', input: { name: 'A', x: 40 } }])).ids.$a;
  await s.sync();
  aiDone();
  // 사람이 편집기에서 옮겼고 화면이 들였다
  S.editSet(scene, box(id)!.id, { x: 500 });
  await s.sync();
  assert.equal((await records())[0].x, 500);
  // 사람이 AIC 화면에서 Ctrl+Z
  const { base, instance } = await s.read();
  const undone = await new Undos(w.engine).undo(w.human, { requestId: rid(), base, instance });
  assert.equal(undone.ok, true, JSON.stringify(undone));
  assert.equal((await records())[0].x, 40);
  await s.sync();
  assert.equal(box(id)!.x, 40, '되돌린 값이 편집기에 간다');
  assert.equal((await records())[0].x, 40, '되돌린 것이 다시 덮이지 않는다');
  await w.engine.cursorAction(w.human, { action: 'done' });

  // AI 의 restore
  const before = await w.latest();
  await ai([{ op: 'box.set', input: { box: id, x: 900, name: 'Far' } }]);
  await s.sync();
  assert.equal(box(id)!.x, 900);
  ok(await w.engine.restore(w.ai, { requestId: rid(), base: await w.latest(), to: before }) as OperationResponse);
  await s.sync();
  assert.deepEqual([box(id)!.x, box(id)!.name], [40, 'A']);

  // 지운 것을 되돌리면 상자가 새로 만들어진다
  aiDone();
  S.editDelete(scene, [box(id)!.id]);
  await s.sync();
  assert.deepEqual(await records(), []);
  const now = await s.read();
  ok((await new Undos(w.engine).undo(w.human, { requestId: rid(), base: now.base, instance: now.instance })) as OperationResponse);
  await s.sync();
  assert.equal(box(id)?.name, 'A', '되살린 record 의 상자가 다시 생긴다');
  assert.equal(scene.boxes.length, 1);
  await w.storage.close();
});

test('잇기: 이어지지 않은 작업은 장면에 아무것도 보내지 않는다. 다른 작업이 장면을 가져가면 앞 작업은 상자를 지우지 않고 멈춘다', async () => {
  const { w, scene, s, ai, aiDone, records, box } = await setup();
  const id = (await ai([{ op: 'box.add', as: '$a', input: { name: 'A' } }])).ids.$a;
  await s.sync();
  aiDone();
  assert.ok(box(id));

  // 둘째 작업(record 가 없다)이 같은 장면을 잇는다
  const second = await w.engine.createDocument({ participant: AI_ID }, { title: 'second', plugin: 'example.outside-tool' });
  const s2 = new Screen(w, { documentId: second.documentId, participant: HUMAN_ID }, scene);
  const before = s2.plan((await s2.read()).work);
  assert.equal(before.link, 'none');
  await s2.link();
  await s2.sync();
  const rows2 = (await s2.read()).work.boxes;
  assert.deepEqual(rows2.map((r) => r.name), ['A'], '둘째 작업이 장면의 상자를 들인다');
  assert.equal(scene.boxes.length, 1, '둘째 작업은 상자를 지우지 않는다');

  // 앞 작업은 장면이 다른 곳에 이어졌음을 보고 아무것도 보내거나 쓰지 않는다
  const calls = s.calls.length;
  const rev = await w.latest();
  const plan = await s.sync();
  assert.equal(plan.link, 'elsewhere');
  assert.equal(s.calls.length, calls);
  assert.equal(await w.latest(), rev);
  assert.deepEqual((await records()).map((r) => r.id), [id]);
  assert.equal(scene.boxes.length, 1);
  await w.storage.close();
});

test('예제 플러그인의 논리: describe 에는 AI 의 조작만 있고, 화면용 조작은 두 번 보내도 결과가 같으며 기대한 값이 다르면 거절한다', async () => {
  const w = await world(undefined, [plugin]);
  const described = runner.call(plugin, 'describe', []) as { operations: Array<{ op: string }>; aiGuide: string };
  assert.deepEqual(described.operations.map((o) => o.op), ['box.add', 'box.set', 'box.remove']);
  assert.match(described.aiGuide, /Do not use operations whose names start with tool/);
  assert.match(described.aiGuide, /read_selection/);

  const at = async () => w.latest();
  const add = ok(await w.apply(w.human, await at(), [{ op: 'tool.add', input: { toolId: 't7', name: 'From editor', x: 1, y: 2, color: 'red' } }], { relay: RELAY }));
  const id = add.created[0];
  const again = ok(await w.apply(w.human, await at(), [{ op: 'tool.add', input: { toolId: 't7', name: 'From editor', x: 1, y: 2, color: 'red' } }], { relay: RELAY }));
  assert.deepEqual(again.created, [], '같은 툴 id 를 두 번 들여도 하나다');
  assert.match(again.summary, /already holds editor box t7/);

  const from = { name: 'From editor', x: 1, y: 2, color: 'red' };
  const to = { name: 'Moved', x: 100, y: 2, color: 'red' };
  ok(await w.apply(w.human, await at(), [{ op: 'tool.take', input: { box: id, from, to } }], { relay: RELAY }));
  const twice = ok(await w.apply(w.human, await at(), [{ op: 'tool.take', input: { box: id, from, to } }], { relay: RELAY }));
  assert.match(twice.summary, /already has the editor's values/, '이미 들인 값은 빈 변경이다');
  // record 가 그 사이 바뀌었으면 거절한다
  fail(await w.apply(w.human, await at(), [{ op: 'tool.take', input: { box: id, from, to: { ...to, x: 5 } } }], { relay: RELAY }), 'INVALID_STATE');
  ok(await w.apply(w.ai, await at(), [{ op: 'box.set', input: { box: id, x: 300 } }]));
  fail(await w.apply(w.human, await at(), [{ op: 'tool.removed', input: { box: id, from: to } }], { relay: RELAY }), 'INVALID_STATE');
  ok(await w.apply(w.human, await at(), [{ op: 'tool.removed', input: { box: id, from: { ...to, x: 300 } } }], { relay: RELAY }));
  const gone = ok(await w.apply(w.human, await at(), [{ op: 'tool.removed', input: { box: id, from: to } }], { relay: RELAY }));
  assert.match(gone.summary, /already gone/, '이미 지운 상자는 빈 변경이다');

  // 같은 툴 id 를 두 record 가 쥐게 하는 변경은 validate 가 막는다
  const b1 = ok(await w.apply(w.ai, await at(), [{ op: 'box.add', as: '$x', input: { name: 'X' } }])).ids.$x;
  ok(await w.apply(w.human, await at(), [{ op: 'tool.add', input: { toolId: 't9', name: 'Y', x: 0, y: 0, color: 'gray' } }], { relay: RELAY }));
  const clash = await w.apply(w.human, await at(), [{ op: 'tool.take', input: { box: b1, from: { name: 'X', x: 40, y: 40, color: 'blue' }, to: { name: 'X', x: 40, y: 40, color: 'blue' }, toolId: 't9' } }], { relay: RELAY });
  assert.equal(clash.ok, false, JSON.stringify(clash));

  // 잇기 키는 하나다
  ok(await w.apply(w.human, await at(), [{ op: 'tool.link', input: { key: 'a'.repeat(32) } }]));
  const same = ok(await w.apply(w.human, await at(), [{ op: 'tool.link', input: { key: 'a'.repeat(32) } }]));
  assert.match(same.summary, /already linked/);
  fail(await w.apply(w.human, await at(), [{ op: 'tool.link', input: { key: 'not hex' } }]), 'INVALID_INPUT');
  await w.storage.close();
});

test('화면 파일의 맞추기 계산은 src/reconcile.js 와 글자까지 같다(build.mjs 가 넣는다)', () => {
  const cut = (text: string) => {
    const t = text.replace(/\r\n/g, '\n');
    const a = t.indexOf('// reconcile:begin');
    const b = t.indexOf('// reconcile:end');
    assert.ok(a >= 0 && b > a);
    return t.slice(a, b);
  };
  const src = cut(fs.readFileSync(path.join(exampleDir, 'plugin/src/reconcile.js'), 'utf8'));
  const ui = cut(fs.readFileSync(path.join(exampleDir, 'plugin/ui/index.html'), 'utf8'));
  assert.ok(src.includes('function otReconcile('));
  assert.equal(ui, src, 'node examples/outside-tool/plugin/build.mjs 를 돌린다');
});
