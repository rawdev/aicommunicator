// 번갈아 쓰기가 엔진에 더한 것(turn-taking.md 3절, 4절): plan 의 CallContext 에 건네는 글쓴이와 차례와 때, 다시 온 요청의 알림, 차례를 받은 때의
// revision 부터 받는 기준. 차례의 규칙은 packages/core/src/turns/turns.test.ts 가, MCP 를 지나는 전체 흐름은 tests/e2e/turns.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CallContext } from '@aic/plugin-sdk';
import { Exchanges, Switches } from '../../packages/core/src/index.ts';
import { ConceptScreens } from '../../packages/core/src/concept/concept.ts';
import { WorkFiles } from '../../packages/core/src/files/files.ts';
import { exchangePlugin } from '../fixtures/exchange-fixture.ts';
import { fail, ok, runner, world } from './helpers.ts';

/** 플러그인 함수가 받은 마지막 칸(ctx)을 부른 차례로 모은다. */
function record(fn: 'plan' | 'importData'): { seen: CallContext[]; stop: () => void } {
  const seen: CallContext[] = [];
  const real = runner.call;
  runner.call = function (this: typeof runner, ...args: Parameters<typeof real>) {
    if (args[1] === fn) seen.push((args[2] as unknown[]).at(-1) as CallContext);
    return real.apply(this, args);
  } as typeof real;
  return { seen, stop: () => { runner.call = real; } };
}

const add = (name: string, as?: string) => ({ op: 'node.add', ...(as ? { as } : {}), input: { name, kind: '인물' } });
const connection = (app: string) => ({ session: 's-1', app });

test('plan 의 ctx: 사람의 쓰기는 그 이름, AI 의 쓰기는 대화창의 이름이고 차례는 없다. 때는 엔진의 시계다', async () => {
  const w = await world();
  const r = record('plan');
  try {
    const before = new Date().toISOString();
    const a = ok(await w.apply(w.human, w.first, [add('철수')]));
    const name = (await w.storage.participant(w.human.participant))!.name;
    assert.deepEqual(r.seen[0].writer, { kind: 'human', name });
    assert.equal(r.seen[0].turn, undefined);
    assert.ok(r.seen[0].at! >= before && r.seen[0].at! <= new Date().toISOString() && /^\d{4}-\d\d-\d\dT.*Z$/.test(r.seen[0].at!), r.seen[0].at);
    const b = ok(await w.engine.apply({ ...w.ai, connection: connection('codex-mcp-client') }, { requestId: 't-1', base: a.revision, steps: [add('영희')] }));
    assert.deepEqual(r.seen[1].writer, { kind: 'ai', name: 'Codex', app: 'Codex' });
    const c = ok(await w.engine.apply({ ...w.ai, connection: connection('my-app') }, { requestId: 't-2', base: b.revision, steps: [add('민수')] }));
    assert.deepEqual(r.seen[2].writer, { kind: 'ai', name: 'my-app', app: 'my-app' });
    // 연결이 없는 요청(엔진만 쓰는 곳)은 참여자의 이름이다
    ok(await w.apply(w.ai, c.revision, [add('수진')]));
    assert.equal(r.seen[3].writer!.kind, 'ai');
    assert.equal(r.seen[3].writer!.app, undefined);
  } finally {
    r.stop();
  }
});

test('부른 쪽이 준 writer 와 turn 은 그대로 plan 에 가고, 조작마다 같은 것을 받는다', async () => {
  const w = await world();
  const r = record('plan');
  try {
    const writer = { kind: 'ai' as const, name: '검토', app: 'Codex' };
    const turn = { do: 'answer' as const, agree: true };
    ok(await w.engine.apply({ ...w.ai, writer, turn }, { requestId: 't-1', base: w.first, steps: [add('철수'), add('영희')] }));
    assert.equal(r.seen.length, 2);
    for (const ctx of r.seen) assert.deepEqual([ctx.writer, ctx.turn], [writer, turn]);
    assert.equal(r.seen[0].at, r.seen[1].at);
  } finally {
    r.stop();
  }
});

test('다시 온 요청은 onReplay 로 앞의 revision 을 알린다. turn 이 달라도 같은 요청이다', async () => {
  const w = await world();
  const seen: string[] = [];
  const onReplay = (rev: string) => seen.push(rev);
  const req = { requestId: 't-1', base: w.first, steps: [add('철수')] };
  const first = ok(await w.engine.apply({ ...w.ai, onReplay, turn: { do: 'answer' } }, req));
  assert.deepEqual(seen, []);
  const again = ok(await w.engine.apply({ ...w.ai, onReplay, turn: { do: 'finish', agreed: false } }, req));
  assert.deepEqual(seen, [first.revision]);
  assert.equal(again.revision, first.revision);
  fail(await w.engine.apply({ ...w.ai, onReplay }, { ...req, steps: [add('영희')] }), 'REQUEST_ID_REUSED');
  assert.equal(seen.length, 1);
});

test('turnBase: 차례를 받은 때의 revision 부터는 내 기록의 끝보다 앞이어도 받고, 그보다 앞서거나 옮기기 앞이면 거절한다', async () => {
  const w = await world();
  const start = ok(await w.apply(w.ai, w.first, [add('철수')])).revision;
  const turnBase = start;
  // 같은 기준으로 넷이 답한다. 앞의 답이 내 기록의 끝을 옮겨도 모두 저장된다
  for (let i = 1; i <= 4; i += 1) ok(await w.engine.apply({ ...w.ai, turnBase }, { requestId: `t-${i}`, base: start, steps: [add(`답 ${i}`)] }));
  const nodes = await w.tx(async (t) => [...(await w.engine.history.view(t, w.ai.participant)).values()].filter((x) => x.type === 'node').length);
  assert.equal(nodes, 5);
  fail(await w.apply(w.ai, start, [add('차례 없이')]), 'STALE_BASE', 'base_behind_own_end');
  fail(await w.engine.apply({ ...w.ai, turnBase }, { requestId: 't-5', base: w.first, steps: [add('앞선 기준')] }), 'STALE_BASE', 'base_behind_own_end');
  // 옮긴 뒤에는 차례를 받은 때의 기준이어도 다시 읽게 한다
  ok(await w.engine.addInstance(w.ai, { requestId: 'add', base: await w.latest(), package: 'aic.story' }));
  const moved = await new Switches(w.engine).propose(w.human, { requestId: 'sw', base: await w.latest(), to: 'p2' });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  fail(await w.engine.apply({ ...w.ai, turnBase }, { requestId: 't-6', base: start, steps: [add('옮긴 뒤')] }), 'INVALID_STATE', 'switched_since_base');
});

test('turnBase: 같은 기준의 답이 그 뒤에 같은 AI 키의 다른 대화가 고친 record 를 다시 고치면 거절하고, 새 record 만 더하면 받는다(turn-taking.md 3절 8번)', async () => {
  const w = await world();
  const made = ok(await w.apply(w.ai, w.first, [{ op: 'node.add', as: '$a', input: { name: '철수', kind: '인물' } }, { op: 'node.add', as: '$b', input: { name: '영희', kind: '인물' } }]));
  const [a, b] = [made.ids.$a, made.ids.$b];
  const turnBase = made.revision;
  let n = 0;
  const answer = (base: string, steps: Parameters<typeof w.apply>[2]) => w.engine.apply({ ...w.ai, turnBase }, { requestId: `t-${(n += 1)}`, base, steps });
  const note = (node: string, text: string) => ({ op: 'node.update', input: { node, note: text } });
  const notes = async (node: string) => w.tx(async (t) => ((await w.engine.history.view(t, w.ai.participant)).get(node)!.content as { note: string }).note);
  ok(await answer(turnBase, [note(a, '첫째 대화')]));
  // 앞의 답이 아직 내 갈래에만 있을 때
  fail(await answer(turnBase, [note(a, '둘째 대화')]), 'STALE_BASE', 'record_changed_after_base');
  fail(await answer(turnBase, [add('함께'), { op: 'node.remove', input: { node: a } }]), 'STALE_BASE', 'record_changed_after_base');
  assert.equal(await notes(a), '첫째 대화');
  // 그사이 바뀌지 않은 record 를 고치거나 새 record 만 더하는 답은 앞의 기준으로도 받는다
  ok(await answer(turnBase, [note(b, '다른 record')]));
  ok(await answer(turnBase, [add('새 글')]));
  // 사람이 받아들여 공통에 들어간 뒤에도 같다
  ok(await w.apply(w.human, await w.latest(), [add('사람')]));
  assert.ok((await w.tx((t) => t.commonChangesAfter(0, [a]))).some((c) => (c.after as { note?: string } | null)?.note === '첫째 대화'), '공통에 들어갔다');
  fail(await answer(turnBase, [note(a, '둘째 대화')]), 'STALE_BASE', 'record_changed_after_base');
  // 다시 읽고 보내면 된다
  ok(await answer(await w.latest(), [note(a, '둘째 대화')]));
  assert.equal(await notes(a), '둘째 대화');
});

test('데이터 들이기의 importData 에는 글쓴이와 차례와 때를 주지 않는다', async () => {
  const tree = exchangePlugin('tree');
  const w = await world(undefined, [tree]);
  ok(await w.engine.addInstance(w.ai, { requestId: 'add', base: await w.latest(), package: tree.manifest.id }));
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: 'Launch' } }]));
  const ex = new Exchanges(w.engine, w.reads, new ConceptScreens(w.engine, w.reads), new WorkFiles(w.engine, w.reads));
  const out = (await ex.exportData(w.ai, { instance: 'p1' })) as unknown as { data: string };
  const r = record('importData');
  try {
    await ex.importData({ ...w.ai, writer: { kind: 'ai', name: '검토' }, turn: { do: 'answer' } }, { data: out.data, instance: 'p2', requestId: 'im', base: await w.latest() });
    assert.ok(r.seen.length > 0);
    for (const ctx of r.seen) assert.deepEqual([ctx?.writer, ctx?.turn, ctx?.at], [undefined, undefined, undefined]);
  } finally {
    r.stop();
  }
});
