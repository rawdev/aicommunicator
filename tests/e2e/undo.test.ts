// 사람의 되돌리기와 다시 하기(032 42절, rawdev 2026-11-30)의 끝에서 끝까지. 사람은 실제 호스트 API(POST undo, redo, GET undo-state)로
// 되돌리고 다시 하며, AI 는 엔진과 읽기로 요청한다. 한 단계는 사람이 그 화면에서 보낸 조작 하나(kind op)다. 아직 공통에 들지 않은 변경은
// 새 변경 없이 거두고(withdraw 표시), 이미 든 변경은 고치기 전 값을 넣는 새 변경(undo)으로 되돌린다. 다시 하기는 거꾸로다. 같은 시험을
// SQLite 와 PostgreSQL(AIC_TEST_DSN 이 있을 때만, 새 aic_test_ schema 를 만들고 끝나면 지운다)에서 돈다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OperationOk, UndoOk } from '@aic/protocol';
import { AI_ID, Auth, COMMON, Engine, HUMAN_ID, openStorage, Reads, REDO_REFUSALS, UNDO_REFUSALS, Undos, type InstanceContent, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';
import { TEST_DSN, pgSchema, type TestSchema } from '../storage/pg-schema.ts';

process.env.AIC_NO_BROWSER = '1';

let dataDir: string;
let n = 0;
const rid = () => `undo-${(n += 1)}`;
const ai = (doc: string) => ({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } });
const human = (doc: string) => ({ documentId: doc, participant: HUMAN_ID, tool: { name: 'host' } });

before(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-undo-'));
});
after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let pg: TestSchema | null = null;
const targets = [
  { name: 'SQLite', dsn: async () => `sqlite:${path.join(dataDir, 'undo.sqlite')}` },
  {
    name: 'PostgreSQL',
    dsn: async () => {
      pg = await pgSchema();
      return pg.dsn;
    },
    ...(TEST_DSN ? {} : { skip: 'AIC_TEST_DSN 이 없다' }),
  },
];

for (const target of targets) {
  describe(`사람의 되돌리기와 다시 하기(032 42절): ${target.name}`, { skip: 'skip' in target ? target.skip : undefined }, () => {
    let dsn: string;
    let st: Storage;
    let eng: Engine;
    let srv: CoreServer;
    let humanKey: string;
    let aiKey: string;

    const open = async () => {
      st = await openStorage(dsn);
      const auth = new Auth(st);
      await auth.ensureDefaults();
      aiKey = await auth.issue(AI_ID);
      humanKey = await auth.issue(HUMAN_ID);
      const plugins = new Map([[story.manifest.id, story]]);
      eng = new Engine(st, runner, plugins);
      srv = await startCoreServer({ engine: eng, auth, plugins, port: 0 });
    };
    const close = async () => {
      await srv?.close();
      await st?.close();
    };
    before(async () => {
      dsn = await target.dsn();
      await open();
    });
    after(async () => {
      await close();
      if (target.name === 'PostgreSQL') await pg?.drop();
    });

    const fetchApi = (p: string, body?: unknown, key = humanKey) =>
      fetch(`${srv.url}${p}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const api = async (p: string, body?: unknown, key = humanKey) => (await fetchApi(p, body, key)).json();
    const latest = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
    async function work(title: string): Promise<string> {
      const made = await api('/api/documents', { title, plugin: 'aic.story' });
      assert.ok(made.documentId, JSON.stringify(made));
      return made.documentId as string;
    }
    /** 사람이 화면에서 보낸 조작. 인스턴스를 빼면 편집 인스턴스다. */
    async function op(doc: string, steps: unknown[]) {
      const out = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latest(doc), steps });
      assert.equal(out.ok, true, JSON.stringify(out));
      return out as OperationOk;
    }
    const undo = async (doc: string, instance = 'p1', key = humanKey) => api(`/api/documents/${doc}/undo`, { requestId: rid(), base: await latest(doc), instance }, key);
    const redo = async (doc: string, instance = 'p1', key = humanKey) => api(`/api/documents/${doc}/redo`, { requestId: rid(), base: await latest(doc), instance }, key);
    const state = async (doc: string, instance = 'p1') => api(`/api/documents/${doc}/undo-state?instance=${instance}`);
    /** 성공한 되돌리기나 다시 하기. */
    const ok = (out: unknown, kind: UndoOk['kind'], step: string): UndoOk => {
      const r = out as UndoOk;
      assert.equal(r.ok, true, JSON.stringify(out));
      assert.deepEqual([r.kind, r.step.revision], [kind, step], JSON.stringify(out));
      return r;
    };
    const refused = (out: { ok: boolean; error?: string; reason?: string; summary?: string }, reason: string) => {
      assert.deepEqual([out.ok, out.reason], [false, reason], JSON.stringify(out));
    };
    /** AI 의 요청. steps 를 비우면 합치기만 한다(032 26절). */
    async function aiApply(doc: string, steps: unknown[] = []) {
      const out = await eng.apply(ai(doc), { requestId: rid(), base: await latest(doc), steps } as never);
      assert.equal(out.ok, true, JSON.stringify(out));
      return out as OperationOk;
    }
    /** 사람이 지금 보는 것(공통 위에 사람의 남은 변경)과 공통의 node 이름. */
    const nodes = (doc: string, who: string = HUMAN_ID) =>
      st.transaction(doc, async (tx) => {
        const view = who === COMMON ? await eng.history.commonState(tx) : await eng.history.view(tx, who);
        return [...view.values()].filter((r) => r.type === 'node').map((r) => `${r.id}:${(r.content as { name: string }).name}`).sort();
      });
    const revisionOf = (doc: string, id: string) => st.transaction(doc, async (tx) => ({ rev: (await tx.revision(id))!, changes: await tx.changesOf(id) }));
    const rebuildOk = (doc: string) => st.transaction(doc, (tx) => eng.history.rebuild(tx));

    test('공통에 들기 전의 변경 셋을 차례로 되돌리면 새 변경 없이 거두고, 다시 하면 되돌려 넣는다. 거둔 것은 AI 에게 가지 않고 read_history 에는 표시와 함께 남는다', async () => {
      const doc = await work('공통에 들기 전');
      const base0 = await latest(doc);
      const r1 = await op(doc, [{ op: 'node.add', as: '$a', input: { name: '철수' } }]);
      const a = r1.ids.$a;
      const r2 = await op(doc, [{ op: 'node.add', as: '$b', input: { name: '영희' } }]);
      const b = r2.ids.$b;
      const r3 = await op(doc, [{ op: 'node.update', input: { node: a, name: '민수' } }]);
      assert.deepEqual(await nodes(doc), [`${a}:민수`, `${b}:영희`]);
      assert.deepEqual(await state(doc), { ok: true, instance: 'p1', canUndo: true, canRedo: false, undo: { revision: r3.revision, summary: r3.summary }, redo: null });

      // 셋을 차례로 되돌린다. 바뀐 record 가 없는 withdraw 표시만 쓰고, 사람이 보는 내용에서 빠진다
      const u3 = ok(await undo(doc), 'withdraw', r3.revision);
      assert.deepEqual([u3.canUndo, u3.undo?.revision, u3.canRedo, u3.redo?.revision], [true, r2.revision, true, r3.revision]);
      assert.equal(u3.step.summary, r3.summary);
      const w3 = await revisionOf(doc, u3.revision);
      assert.deepEqual([w3.rev.kind, w3.rev.branch, w3.rev.cause, w3.changes], ['withdraw', HUMAN_ID, { withdraw: r3.revision }, []]);
      assert.deepEqual(await nodes(doc), [`${a}:철수`, `${b}:영희`]);
      ok(await undo(doc), 'withdraw', r2.revision);
      const u1 = ok(await undo(doc), 'withdraw', r1.revision);
      assert.deepEqual([u1.canUndo, u1.undo, u1.canRedo, u1.redo?.revision], [false, null, true, r1.revision]);
      assert.deepEqual(await nodes(doc), []);
      assert.deepEqual((await rebuildOk(doc)).differences, []);
      // 더 되돌릴 것이 없으면 거절하고 아무것도 쓰지 않는다
      const before0 = await latest(doc);
      const none = await undo(doc);
      refused(none, 'nothing_to_undo');
      assert.equal(none.summary, UNDO_REFUSALS.nothing_to_undo);
      assert.equal(await latest(doc), before0);

      // 거둔 것은 지우지 않고 read_history 에 표시와 함께 남는다
      const hist = await api(`/api/documents/${doc}/history?at=${r1.revision}`);
      assert.deepEqual([hist.ok, hist.kind, hist.withdrawn], [true, 'op', true], JSON.stringify(hist).slice(0, 300));
      const byRecord = await api(`/api/documents/${doc}/history?at=${a}`);
      assert.deepEqual(byRecord.revisions.map((r: { revision: string; withdrawn?: boolean }) => [r.revision, r.withdrawn ?? false]), [[r1.revision, true], [r3.revision, true]]);

      // AI 의 다음 요청에는 아무것도 합쳐지지 않는다. AI 의 응답과 read_changes 에 거둔 것도 표시도 없다
      const merged = await aiApply(doc);
      assert.equal(merged.merged, null);
      assert.deepEqual(merged.others_pending, []);
      assert.deepEqual(await nodes(doc, COMMON), []);
      const read = await new Reads(eng).readChanges(ai(doc), base0);
      assert.deepEqual(read.newChanges.map((c) => c.revision), []);
      assert.doesNotMatch(read.text, new RegExp(`${r1.revision}|${r2.revision}|${r3.revision}|withdrew`));
      const waiting = await api(`/api/documents/${doc}/waiting`, undefined, aiKey);
      assert.deepEqual(waiting.pending, []);

      // 다시 하면 거둔 것을 차례로 되돌려 넣는다(reinstate 표시)
      const d1 = ok(await redo(doc), 'reinstate', r1.revision);
      assert.deepEqual((await revisionOf(doc, d1.revision)).rev.cause, { reinstate: r1.revision });
      assert.deepEqual([d1.undo?.revision, d1.redo?.revision], [r1.revision, r2.revision]);
      assert.deepEqual(await nodes(doc), [`${a}:철수`]);
      ok(await redo(doc), 'reinstate', r2.revision);
      const d3 = ok(await redo(doc), 'reinstate', r3.revision);
      assert.deepEqual([d3.canRedo, d3.redo, d3.undo?.revision], [false, null, r3.revision]);
      assert.deepEqual(await nodes(doc), [`${a}:민수`, `${b}:영희`]);
      const noRedo = await redo(doc);
      refused(noRedo, 'nothing_to_redo');
      assert.equal(noRedo.summary, REDO_REFUSALS.nothing_to_redo);
      assert.equal((await api(`/api/documents/${doc}/history?at=${r1.revision}`)).withdrawn, undefined);
      assert.deepEqual((await rebuildOk(doc)).differences, []);

      // 되돌려 넣은 것은 AI 의 다음 요청에 보통의 변경처럼 합쳐진다
      const merged2 = await aiApply(doc);
      assert.deepEqual(merged2.merged?.revisions, [r1.revision, r2.revision, r3.revision]);
      assert.deepEqual(await nodes(doc, COMMON), [`${a}:민수`, `${b}:영희`]);
    });

    test('공통에 든 변경을 되돌리면 고치기 전 값을 넣는 새 변경(undo)을 쓰고, 다시 하면 고친 뒤 값을 다시 넣는다(redo). 만들기와 지우기도 거꾸로 한다', async () => {
      const doc = await work('공통에 든 변경');
      const made = await op(doc, [
        { op: 'node.add', as: '$c', input: { name: '철수' } },
        { op: 'node.add', as: '$d', input: { name: '영희' } },
      ]);
      const [c, d] = [made.ids.$c, made.ids.$d];
      await aiApply(doc);
      // 만든 것의 되돌리기는 지우기다
      const base1 = await latest(doc);
      const u = ok(await undo(doc), 'undo', made.revision);
      const undone = await revisionOf(doc, u.revision);
      assert.deepEqual([undone.rev.kind, undone.rev.branch, undone.rev.cause, undone.rev.summary], ['undo', HUMAN_ID, { undo: made.revision }, `Undone by the person: ${made.summary}`]);
      assert.deepEqual(undone.changes.map((x) => [x.record, x.before !== null, x.after]), [[c, true, null], [d, true, null]]);
      assert.deepEqual(await nodes(doc), []);
      assert.deepEqual([u.canUndo, u.canRedo, u.redo?.revision], [false, true, made.revision]);
      // AI 는 다른 변경처럼 read_changes 와 합치기로 안다
      const read = await new Reads(eng).readChanges(ai(doc), base1);
      assert.deepEqual(read.newChanges.map((x) => x.revision), [u.revision]);
      assert.match(read.text, new RegExp(`Undone by the person: ${made.summary}`));
      assert.deepEqual((await aiApply(doc)).merged?.revisions, [u.revision]);
      assert.deepEqual(await nodes(doc, COMMON), []);

      // 다시 하면 같은 id 로 다시 만든다
      const r = ok(await redo(doc), 'redo', made.revision);
      const redone = await revisionOf(doc, r.revision);
      assert.deepEqual([redone.rev.kind, redone.rev.cause, redone.rev.summary], ['redo', { redo: made.revision }, `Redone by the person: ${made.summary}`]);
      assert.deepEqual(r.created, [c, d]);
      assert.deepEqual(await nodes(doc), [`${c}:철수`, `${d}:영희`]);
      await aiApply(doc);

      // 지운 것의 되돌리기는 같은 id 와 내용으로 다시 만들기다. 함께 지운 관계도 돌아온다
      const related = await op(doc, [{ op: 'relation.add', as: '$r', input: { a: c, b: d, name: '친구' } }]);
      const rel = related.ids.$r;
      const removed = await op(doc, [{ op: 'node.remove', input: { node: c } }]);
      await aiApply(doc);
      const relBefore = await st.transaction(doc, async (tx) => (await tx.changesOf(removed.revision)).find((x) => x.record === rel)!.before);
      const back = ok(await undo(doc), 'undo', removed.revision);
      assert.deepEqual(back.created.sort(), [c, rel].sort());
      const restored = await st.transaction(doc, async (tx) => (await eng.history.view(tx, HUMAN_ID)).get(rel)?.content);
      assert.deepEqual(restored, relBefore);
      assert.deepEqual(await nodes(doc), [`${c}:철수`, `${d}:영희`]);
      // 그 앞의 단계(관계 만들기)도 이어서 되돌린다
      assert.deepEqual(back.undo, { revision: related.revision, summary: related.summary });
      ok(await undo(doc), 'undo', related.revision);
      assert.deepEqual((await rebuildOk(doc)).differences, []);
    });

    test('되돌린 뒤 새 변경을 하면 다시 하기 목록이 빈다. 거둔 것은 다시 넣을 수 없게 되고 AI 에게도 가지 않는다', async () => {
      const doc = await work('새 변경');
      // 공통에 들기 전
      const a1 = await op(doc, [{ op: 'node.add', input: { name: '하나' } }]);
      ok(await undo(doc), 'withdraw', a1.revision);
      assert.equal((await state(doc)).canRedo, true);
      const a2 = await op(doc, [{ op: 'node.add', input: { name: '둘' } }]);
      assert.deepEqual(await state(doc), { ok: true, instance: 'p1', canUndo: true, canRedo: false, undo: { revision: a2.revision, summary: a2.summary }, redo: null });
      refused(await redo(doc), 'nothing_to_redo');
      assert.equal((await api(`/api/documents/${doc}/history?at=${a1.revision}`)).withdrawn, true);
      assert.deepEqual((await aiApply(doc)).merged?.revisions, [a2.revision]);
      // 공통에 든 것
      const b1 = await op(doc, [{ op: 'node.add', input: { name: '셋' } }]);
      await aiApply(doc);
      ok(await undo(doc), 'undo', b1.revision);
      await op(doc, [{ op: 'node.add', input: { name: '넷' } }]);
      assert.equal((await state(doc)).canRedo, false);
      refused(await redo(doc), 'nothing_to_redo');
    });

    test('공통에 든 변경을 그 뒤에 AI 가 고쳤으면 changed_after 로 거절하고 그 단계는 목록에 남는다. 다시 하기도 같다. 풀리지 않은 부딪힘에 걸린 변경은 거두지 않는다', async () => {
      const doc = await work('그 뒤의 변경');
      const made = await op(doc, [{ op: 'node.add', as: '$e', input: { name: '철수' } }]);
      const e = made.ids.$e;
      await aiApply(doc);
      await aiApply(doc, [{ op: 'node.update', input: { node: e, name: 'AI 가 고침' } }]);
      const base = await latest(doc);
      const r = await undo(doc);
      refused(r, 'changed_after');
      assert.deepEqual([r.error, r.summary], ['INVALID_STATE', 'Not undone, because the AI or another person changed this part after it']);
      assert.equal(await latest(doc), base, '거절은 아무것도 바꾸지 않았다');
      assert.deepEqual((await state(doc)).undo, { revision: made.revision, summary: made.summary });

      // 다시 하기: 되돌린 뒤 AI 가 같은 record 를 고쳤다
      const g = (await op(doc, [{ op: 'node.add', as: '$g', input: { name: '영희' } }])).ids.$g;
      await aiApply(doc);
      const renamed = await op(doc, [{ op: 'node.update', input: { node: g, name: '민지' } }]);
      await aiApply(doc);
      ok(await undo(doc), 'undo', renamed.revision);
      await aiApply(doc);
      await aiApply(doc, [{ op: 'node.update', input: { node: g, name: '수지' } }]);
      const again = await redo(doc);
      refused(again, 'changed_after');
      assert.equal(again.summary, REDO_REFUSALS.changed_after);
      assert.deepEqual((await state(doc)).redo, { revision: renamed.revision, summary: renamed.summary });

      // 공통에 들기 전이면 공통 쪽에서 AI 가 같은 record 를 고쳤어도 거절하지 않는다. 빼면 그 record 는 AI 가 고친 값으로 보인다
      // 부딪힘에 걸린 변경은 거두지 않는다. AI 의 기준을 사람의 변경 앞에 두어 둘이 같은 record 를 고친 채 남게 한다
      const h = (await op(doc, [{ op: 'node.add', as: '$h', input: { name: '처음' } }])).ids.$h;
      await aiApply(doc);
      const aiBase = await latest(doc);
      await op(doc, [{ op: 'node.update', input: { node: h, name: '사람' } }]);
      const aiOut = await eng.apply(ai(doc), { requestId: rid(), base: aiBase, steps: [{ op: 'node.update', input: { node: h, note: 'AI 의 메모' } }] } as never);
      assert.equal(aiOut.ok, true, JSON.stringify(aiOut));
      // 사람의 합치기만 하는 요청이 AI 의 변경을 넣으려다 부딪힘을 남긴다
      const mergeOnly = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latest(doc), steps: [] });
      assert.equal(mergeOnly.ok, true, JSON.stringify(mergeOnly));
      assert.equal(mergeOnly.conflicts.length, 1, JSON.stringify(mergeOnly.conflicts));
      const blocked = await undo(doc);
      refused(blocked, 'open_conflicts');
      assert.equal(blocked.summary, UNDO_REFUSALS.open_conflicts);
    });

    test('아직 공통에 들지 않은 변경을 거두면 공통 쪽에서 AI 가 같은 record 를 고친 값이 보인다', async () => {
      const doc = await work('공통 쪽 변경');
      const k = (await op(doc, [{ op: 'node.add', as: '$k', input: { name: '처음' } }])).ids.$k;
      await aiApply(doc);
      // AI 가 먼저 고치고(아직 AI 의 갈래), 사람은 AI 의 변경을 들인 뒤 같은 record 를 고친다
      await aiApply(doc, [{ op: 'node.update', input: { node: k, name: 'AI' } }]);
      const mine = await op(doc, [{ op: 'node.update', input: { node: k, name: '사람' } }]);
      assert.deepEqual(await nodes(doc), [`${k}:사람`]);
      ok(await undo(doc), 'withdraw', mine.revision);
      assert.deepEqual(await nodes(doc), [`${k}:AI`]);
      assert.equal((await aiApply(doc)).merged, null);
    });

    test('되돌린 뒤의 내용이 플러그인 검사를 지나지 않으면 invalid_after_undo 로 거절한다', async () => {
      const doc = await work('검사');
      const m = (await op(doc, [{ op: 'node.add', as: '$m', input: { name: '철수' } }])).ids.$m;
      const added = await op(doc, [{ op: 'node.add', as: '$n', input: { name: '영희' } }]);
      await aiApply(doc);
      // AI 가 사람이 만든 node 를 가리키는 관계를 만든다. 그 node 를 지우는 되돌리기는 관계를 끊는다
      await aiApply(doc, [{ op: 'relation.add', input: { a: m, b: added.ids.$n, name: '친구' } }]);
      const base = await latest(doc);
      const r = await undo(doc);
      refused(r, 'invalid_after_undo');
      assert.equal(r.error, 'INVALID_STATE');
      assert.ok(r.summary.startsWith(`${UNDO_REFUSALS.invalid_after_undo}: `), r.summary);
      assert.equal(await latest(doc), base);
    });

    test('다른 화면의 변경, 메모, AI 의 변경은 대상이 아니다', async () => {
      const doc = await work('화면 둘');
      const added = (await eng.addInstance(ai(doc), { requestId: rid(), base: await latest(doc), package: 'aic.story', title: '둘째' })) as OperationOk & { instance: string };
      assert.equal(added.ok, true, JSON.stringify(added));
      const p2 = added.instance;
      const mine = await op(doc, [{ op: 'node.add', input: { name: '첫 화면' } }]);
      // AI 의 변경과 사람의 메모는 목록에 들지 않는다
      await aiApply(doc, [{ op: 'node.add', input: { name: 'AI 의 것' } }]);
      await op(doc, [{ op: 'core.memo.add', input: { text: '메모' } }]);
      const switched = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latest(doc), to: p2 });
      assert.equal(switched.switched, true, JSON.stringify(switched));
      const there = await op(doc, [{ op: 'node.add', input: { name: '둘째 화면' } }]);
      assert.deepEqual((await state(doc, p2)).undo, { revision: there.revision, summary: there.summary });
      assert.deepEqual((await state(doc, 'p1')).undo, { revision: mine.revision, summary: mine.summary });
      // 지금 고치는 화면이 아니면 되돌리지 않는다. 상태는 읽는다
      refused(await undo(doc, 'p1'), 'not_editing_instance');
      const back = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latest(doc), to: 'p1' });
      assert.equal(back.switched, true, JSON.stringify(back));
      ok(await undo(doc, 'p1'), 'undo', mine.revision);
      const after1 = await state(doc, 'p1');
      assert.deepEqual([after1.canUndo, after1.undo], [false, null]);
      // 다른 화면의 목록은 그대로다
      assert.deepEqual((await state(doc, p2)).undo, { revision: there.revision, summary: there.summary });
    });

    test('AI 키는 403 이고 엔진도 사람만 받는다. 커서가 AI 에게 있거나 지운 화면이면 거절한다', async () => {
      const doc = await work('거절');
      const made = await op(doc, [{ op: 'node.add', input: { name: '철수' } }]);
      const base = await latest(doc);
      for (const p of ['undo', 'redo']) {
        const res = await fetchApi(`/api/documents/${doc}/${p}`, { requestId: rid(), base, instance: 'p1' }, aiKey);
        assert.equal(res.status, 403, p);
      }
      assert.equal((await fetchApi(`/api/documents/${doc}/undo-state?instance=p1`, undefined, aiKey)).status, 403);
      const undos = new Undos(eng);
      const byAi = await undos.undo(ai(doc), { requestId: rid(), base, instance: 'p1' });
      assert.deepEqual([byAi.ok, !byAi.ok && byAi.error, !byAi.ok && byAi.reason], [false, 'PERMISSION_DENIED', 'person_only']);
      assert.deepEqual([(await undos.state(ai(doc), 'p1')).ok], [false]);
      // 모양이 틀린 요청
      const shape = await api(`/api/documents/${doc}/undo`, { requestId: rid(), base, instance: '' });
      assert.deepEqual([shape.ok, shape.error], [false, 'INVALID_INPUT']);
      const noBase = await api(`/api/documents/${doc}/undo`, { requestId: rid(), instance: 'p1' });
      assert.deepEqual([noBase.ok, noBase.error], [false, 'INVALID_INPUT']);
      const missing = await undo(doc, 'p99');
      assert.deepEqual([missing.ok, missing.error], [false, 'TARGET_NOT_FOUND']);
      assert.equal(await latest(doc), base);

      // 커서가 AI 에게 있으면 cursor_with_ai 다
      eng.cursorOn = true;
      try {
        await aiApply(doc, [{ op: 'node.add', input: { name: 'AI' } }]);
        const r = await undo(doc);
        refused(r, 'cursor_with_ai');
        assert.ok(r.cursor && r.editing, JSON.stringify(r));
        refused(await redo(doc), 'cursor_with_ai');
        const took = await api(`/api/documents/${doc}/cursor`, { action: 'take' });
        assert.equal(took.ok, true, JSON.stringify(took));
        // AI 의 요청이 사람의 변경을 공통에 넣었으므로 새 변경으로 되돌린다
        ok(await undo(doc), 'undo', made.revision);
      } finally {
        eng.cursorOn = false;
      }

      // 지운 화면은 instance_inactive 다
      const added = (await eng.addInstance(ai(doc), { requestId: rid(), base: await latest(doc), package: 'aic.story', title: '둘째' })) as OperationOk & { instance: string };
      assert.equal(added.ok, true, JSON.stringify(added));
      const gone = await api(`/api/documents/${doc}/instance-active`, { requestId: rid(), base: await latest(doc), instance: added.instance, active: false });
      assert.equal(gone.ok, true, JSON.stringify(gone));
      assert.equal(((await st.transaction(doc, async (tx) => (await eng.instanceRecord(tx, added.instance))!.content)) as InstanceContent).active, false);
      refused(await undo(doc, added.instance), 'instance_inactive');
      refused(await redo(doc, added.instance), 'instance_inactive');
      // 지운 화면의 상태는 읽는다
      assert.equal((await state(doc, added.instance)).ok, true);
    });

    test('거둔 뒤 그 사람의 다른 화면 변경이 공통에 들어 되돌려 넣을 수 없으면 다시 하기는 새 변경(redo)이다', async () => {
      const doc = await work('밀린 거둔 것');
      const added = (await eng.addInstance(ai(doc), { requestId: rid(), base: await latest(doc), package: 'aic.story', title: '둘째' })) as OperationOk & { instance: string };
      assert.equal(added.ok, true, JSON.stringify(added));
      const x = await op(doc, [{ op: 'node.add', as: '$x', input: { name: '거둘 것' } }]);
      ok(await undo(doc), 'withdraw', x.revision);
      const to2 = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latest(doc), to: added.instance });
      assert.equal(to2.switched, true, JSON.stringify(to2));
      const y = await op(doc, [{ op: 'node.add', input: { name: '둘째 화면' } }]);
      // AI 의 요청이 y 를 합쳐 사람의 반영 기록이 거둔 x 뒤로 간다. x 는 남은 구간 밖이다
      assert.deepEqual((await aiApply(doc)).merged?.revisions, [y.revision]);
      const to1 = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latest(doc), to: 'p1' });
      assert.equal(to1.switched, true, JSON.stringify(to1));
      assert.deepEqual((await state(doc)).redo, { revision: x.revision, summary: x.summary });
      const d = ok(await redo(doc), 'redo', x.revision);
      const written = await revisionOf(doc, d.revision);
      assert.deepEqual([written.rev.cause, written.changes.map((c) => [c.record, c.before, (c.after as { name: string }).name])], [{ redo: x.revision }, [[x.ids.$x, null, '거둘 것']]]);
      assert.ok((await nodes(doc)).includes(`${x.ids.$x}:거둘 것`));
      assert.deepEqual((await aiApply(doc)).merged?.revisions, [d.revision]);
      // 이어서 되돌리면 공통에 든 것이므로 새 변경(undo)이다
      ok(await undo(doc), 'undo', x.revision);
      assert.ok(!(await nodes(doc)).includes(`${x.ids.$x}:거둘 것`));
      assert.deepEqual((await rebuildOk(doc)).differences, []);
    });

    test('같은 요청 id 로 다시 보내면 같은 응답이고 두 번 되돌리지 않는다', async () => {
      const doc = await work('재전송');
      const r1 = await op(doc, [{ op: 'node.add', input: { name: '하나' } }]);
      const r2 = await op(doc, [{ op: 'node.add', input: { name: '둘' } }]);
      const body = { requestId: rid(), base: await latest(doc), instance: 'p1' };
      const first = await api(`/api/documents/${doc}/undo`, body);
      const second = await api(`/api/documents/${doc}/undo`, body);
      ok(first, 'withdraw', r2.revision);
      assert.deepEqual(second, first);
      assert.deepEqual((await state(doc)).undo, { revision: r1.revision, summary: r1.summary });
    });

    test('코어를 다시 켜도 목록이 이어진다', async () => {
      const doc = await work('다시 켬');
      const r1 = await op(doc, [{ op: 'node.add', input: { name: '하나' } }]);
      await aiApply(doc);
      const r2 = await op(doc, [{ op: 'node.add', input: { name: '둘' } }]);
      const r3 = await op(doc, [{ op: 'node.add', input: { name: '셋' } }]);
      ok(await undo(doc), 'withdraw', r3.revision);
      ok(await undo(doc), 'withdraw', r2.revision);
      ok(await undo(doc), 'undo', r1.revision);
      const before1 = await state(doc);
      assert.deepEqual([before1.canUndo, before1.redo?.revision], [false, r1.revision]);
      await close();
      await open();
      assert.deepEqual(await state(doc), before1);
      ok(await redo(doc), 'redo', r1.revision);
      ok(await redo(doc), 'reinstate', r2.revision);
      const last = ok(await redo(doc), 'reinstate', r3.revision);
      assert.deepEqual([last.canRedo, last.undo?.revision], [false, r3.revision]);
      assert.equal((await nodes(doc)).length, 3);
      assert.deepEqual((await rebuildOk(doc)).differences, []);
    });
  });
}
