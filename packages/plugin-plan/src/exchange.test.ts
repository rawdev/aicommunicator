// 작업 트리의 넘기기(plugin-guide 3.12절, draft_plugin_exchange.md). 내보내기의 모양과 범위, 들이기의 넣는 방법(append, under), 빈 계획,
// 다시 들이기(ctx.imported), 버린 것(dropped: 코어가 뺀 질문과 결과, 계획이 거절한 의존), 다른 화면(목록)의 데이터를 실제 코어 엔진과 넘기기(Exchanges)로
// 본다. 실제 들이기는 코어가 validate 를 돌린 뒤 revision 하나로 남기므로, ok 이면 검사를 통과한 것이다. 상태에 따른 거절과 큰 들이기는 실행기에 바로 불러 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExchangeData, ImportContext, StateSnapshot } from '@aic/plugin-sdk';
import { Exchanges, pluginSnapshot, Switches, type AicError, type LoadedPlugin } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { exchangePlugin } from '../../../tests/fixtures/exchange-fixture.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { plan } from './load.ts';

const list = exchangePlugin('list');
let n = 0;
const rid = () => `plan-x-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };

/** 작업 하나. 첫 플러그인이 p1(편집 인스턴스)이고 나머지를 차례로 p2, p3 으로 더한다. */
async function setup(plugins: LoadedPlugin[] = [plan, plan]) {
  const w = await world('sqlite::memory:', plugins);
  for (const p of plugins.slice(1)) ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: p.manifest.id }));
  const concepts = new ConceptScreens(w.engine, w.reads);
  const ex = new Exchanges(w.engine, w.reads, concepts, new WorkFiles(w.engine, w.reads));
  const add = async (steps: Step[]) => ok(await w.apply(w.ai, await w.latest(), steps));
  const switchTo = async (to: string) => {
    const r = await new Switches(w.engine).propose(w.human, { requestId: rid(), base: await w.latest(), to });
    assert.equal(r.ok && (r as { switched?: boolean }).switched, true, JSON.stringify(r));
  };
  const data = async (id: string) => (await w.engine.exchange!.files.read(id, w.documentId)).data;
  const records = async (instance: string, type: string) => {
    const view = await w.tx((t) => w.engine.history.view(t, w.ai.participant));
    return [...view.values()].filter((r) => r.owner === instance && r.type === type).map((r) => ({ id: r.id, ...(r.content as Record<string, unknown>) }) as Record<string, any>);
  };
  const preview = (d: string, instance: string, instructions?: Record<string, unknown>) =>
    ex.importData(w.ai, { data: d, instance, preview: true, ...(instructions ? { instructions } : {}) }) as Promise<Record<string, any>>;
  const importReal = async (d: string, instructions?: Record<string, unknown>) =>
    okOf(await ex.importData(w.ai, { data: d, requestId: rid(), base: await w.latest(), ...(instructions ? { instructions } : {}) }));
  return { ...w, ex, concepts, add, switchTo, data, records, preview, importReal };
}
type W = Awaited<ReturnType<typeof setup>>;

const okOf = (r: unknown) => {
  assert.equal((r as { ok?: boolean }).ok, true, JSON.stringify(r));
  return r as Record<string, any>;
};
const thrown = async (p: Promise<unknown>, code: string, reason?: string): Promise<AicError> => {
  try {
    await p;
  } catch (e) {
    const err = e as AicError;
    assert.equal(err.code, code, err.message);
    if (reason) assert.equal(err.reason, reason, err.message);
    return err;
  }
  return assert.fail(`no ${code}`);
};
const droppedOf = (r: Record<string, any>) => Object.fromEntries((r.dropped as Array<{ what: string; count?: number; note?: string }>).map((x) => [x.what, [x.count, x.note]]));

/**
 * p1 의 계획. 목표 t1 아래 t2(그 아래 t4)와 t3. t2 에 답한 질문 하나(대안 둘), t3 에 답을 기다리는 질문 하나, t4 에 결과 하나와 다른 화면 링크 하나,
 * t3 이 t2 를 기다리는 의존 하나, 재생 순서 하나.
 */
async function sample(w: W) {
  const r = await w.add([
    { op: 'task.add', as: '$r', input: { title: 'Launch', aim: 'Ship v1', conditions: 'Before June' } },
    { op: 'task.add', as: '$a', input: { parent: '$r', title: 'Risks', method: 'List and rank', status: 'doing' } },
    { op: 'task.add', as: '$b', input: { parent: '$r', title: 'Budget' } },
    { op: 'task.add', as: '$d', input: { parent: '$a', title: 'Delay' } },
    {
      op: 'question.add', as: '$q',
      input: { task: '$a', text: 'Which risk first?', why: 'Only you know the market', impact: 'Order of work', options: [{ title: 'Delay', detail: '2 weeks' }, { title: 'Cost' }], recommend: 0 },
    },
    { op: 'question.add', input: { task: '$b', text: 'How much can we spend?' } },
    { op: 'result.add', input: { task: '$d', text: 'Vendor called', check: 'partial', note: 'Waiting for reply' } },
    { op: 'link.add', input: { task: '$d', record: 's7', label: 'Scene 1' } },
    { op: 'dep.add', input: { from: '$b', to: '$a', note: 'Needs the risk list' } },
  ]);
  const ids = r.ids as Record<string, string>;
  const options = (await w.records('p1', 'option')).sort((a, b) => (a.order < b.order ? -1 : 1));
  await w.add([{ op: 'question.answer', input: { question: ids.$q, choice: options[0].id, text: 'Start here' } }]);
  await w.add([{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: ids.$a }] } }]);
  return ids;
}

test('describe().data: 내보내기는 tree, 들이기는 tree 와 list 이고 코어가 선언을 그대로 받는다(dataNotice 없음)', async () => {
  const w = await setup([plan]);
  const d = await w.reads.describeDocument(w.ai);
  const row = d.instances.find((i) => i.id === 'p1') as unknown as Record<string, unknown>;
  assert.deepEqual([row.exports, row.imports], ['tree', ['tree', 'list']]);
  // 선언은 기본 describe_document 에 싣지 않고 guides: [패키지] 로 받는 전체 사용법에 있다(rawdev 2026-12-10)
  assert.equal((d.guides as Array<Record<string, any>>).find((g) => g.package === 'aic.plan')!.data, undefined);
  const guide = ((await w.reads.describeForms(w.ai, { guides: ['aic.plan'] })).guides as Array<Record<string, any>>).find((g) => g.package === 'aic.plan')!;
  assert.equal(guide.dataNotice, undefined);
  assert.deepEqual(Object.keys(guide.data.exports.fields), ['title', 'aim', 'conditions', 'method', 'status', 'questions', 'results', 'deps']);
  const [treeIn, listIn] = guide.data.imports;
  assert.deepEqual(Object.keys(treeIn.fields), ['title', 'aim', 'conditions', 'method', 'status']);
  assert.deepEqual([treeIn.fields.title.required, treeIn.fields.status.values], [true, ['todo', 'doing', 'done']]);
  assert.deepEqual([Object.keys(treeIn.extras), Object.keys(treeIn.place), treeIn.place.under.at, treeIn.options], [['deps'], ['append', 'under'], 'required', undefined]);
  assert.match(treeIn.summary, /Questions, answers and results are not imported/);
  assert.deepEqual([Object.keys(listIn.fields), Object.keys(listIn.place), listIn.extras], [['title', 'aim', 'conditions', 'method', 'status'], ['append', 'under'], undefined]);
  assert.match((runner.call(plan, 'describe', []) as { aiGuide: string }).aiGuide, /Moving data to and from other screens: export_data gives a tree of branches with title, aim/);
});

test('내보내기: 목표부터의 나무, 빈 칸은 빼고 질문과 결과는 json 으로, 의존은 deps 에. 범위는 고른 가지마다 그 아래 전부이고 선택은 payload 의 tasks 를 읽는다', async () => {
  const w = await setup([plan]);
  const s = await sample(w);
  const whole = await w.data((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.deepEqual(whole.roots, [
    {
      id: s.$r,
      title: 'Launch',
      aim: 'Ship v1',
      conditions: 'Before June',
      status: 'todo',
      children: [
        {
          id: s.$a,
          title: 'Risks',
          method: 'List and rank',
          status: 'doing',
          questions: [
            {
              text: 'Which risk first?',
              why: 'Only you know the market',
              impact: 'Order of work',
              options: [{ title: 'Delay', detail: '2 weeks' }, { title: 'Cost' }],
              answer: { choice: 'Delay', text: 'Start here', delegated: false },
            },
          ],
          children: [{ id: s.$d, title: 'Delay', status: 'todo', results: [{ text: 'Vendor called', check: 'partial', note: 'Waiting for reply' }], children: [] }],
        },
        { id: s.$b, title: 'Budget', status: 'todo', questions: [{ text: 'How much can we spend?', answer: null }], children: [] },
      ],
    },
  ]);
  assert.deepEqual(whole.deps, [{ from: s.$b, to: s.$a, note: 'Needs the risk list' }]);
  assert.deepEqual(whole.notIncluded, [{ what: 'links to other screens', count: 1 }, { what: 'playback sequences', count: 1 }]);

  // 고른 가지 안의 가지는 바깥 가지가 담는다. 한 끝만 든 의존은 notIncluded 에
  const nested = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: [s.$d, s.$a] } })).data);
  assert.deepEqual([(nested.roots as Array<{ id: string }>).map((r) => r.id), nested.deps], [[s.$a], []]);
  assert.deepEqual(nested.notIncluded, [
    { what: 'links to other screens', count: 1 },
    { what: 'playback sequences', count: 1 },
    { what: 'dependencies with one end outside the exported branches', count: 1 },
  ]);
  const bad = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { records: [s.$q] } }), 'INVALID_INPUT');
  assert.match(bad.message, new RegExp(`${s.$q} is a question, not a branch`));

  const share = async (tasks: string[], questions: string[]) =>
    ((await w.concepts.shareSelection(w.human, null, {
      base: await w.latest(),
      payload: { format: 'aic.plan/selection-1', rev: 'x', tasks, questions },
      records: [...tasks, ...questions],
      said: 'this one',
    } as never)) as { selection: string }).selection;
  const bySel = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: await share([s.$d], []) } })).data);
  assert.deepEqual((bySel.roots as Array<{ id: string; title: string }>).map((r) => [r.id, r.title]), [[s.$d, 'Delay']]);
  const onlyQuestion = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: await share([], [s.$q]) } }), 'INVALID_INPUT');
  assert.match(onlyQuestion.message, /The selection has no branch/);
});

test('들이기와 다시 들이기: 빈 계획에는 하나뿐인 뿌리가 목표가 된다. 질문과 결과는 코어가 빼고 dropped 에 적는다. 다시 들이면 앞서 만든 가지를 그 자리에서 고치고 새 항목만 더한다', async () => {
  const w = await setup();
  const s = await sample(w);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const p = okOf(await w.preview(out.data, 'p2'));
  assert.deepEqual([p.create, p.errors], [{ task: 4, dep: 1 }, undefined]);
  assert.equal(p.summary, 'Imported 4 items into the plan with the one root as the goal of the plan: 4 new branches, 1 dependency added or updated.');
  assert.deepEqual(droppedOf(p), { 'field questions': [2, 'the target does not take it'], 'field results': [1, 'the target does not take it'] });
  await w.switchTo('p2');
  const first = await w.importReal(out.data);
  const tasks = async () => Object.fromEntries((await w.records('p2', 'task')).map((x) => [x.title, x]));
  let t = await tasks();
  assert.deepEqual(Object.keys(first.ids).sort(), [s.$a, s.$b, s.$d, s.$r].sort());
  assert.deepEqual([t.Launch.parent, t.Launch.aim, t.Launch.conditions, t.Risks.parent, t.Risks.status, t.Risks.method, t.Delay.parent, t.Budget.parent], [null, 'Ship v1', 'Before June', t.Launch.id, 'doing', 'List and rank', t.Risks.id, t.Launch.id]);
  assert.deepEqual((await w.records('p2', 'dep')).map((x) => [x.from, x.to, x.note]), [[t.Budget.id, t.Risks.id, 'Needs the risk list']]);
  assert.deepEqual([(await w.records('p2', 'question')).length, (await w.records('p2', 'result')).length], [0, 0]);

  // 사람이 p2 에서 고친 것: Risks 에 aim 을 적고 Delay 를 Budget 아래로 옮겼다
  await w.add([{ op: 'task.update', input: { task: t.Risks.id, aim: 'Local aim' } }, { op: 'task.move', input: { task: t.Delay.id, parent: t.Budget.id } }]);
  await w.switchTo('p1');
  await w.add([
    { op: 'task.update', input: { task: s.$b, title: 'Budget v2' } },
    { op: 'task.update', input: { task: s.$a, status: 'done' } },
    { op: 'task.add', as: '$h', input: { parent: s.$b, title: 'Hiring' } },
  ]);
  await w.switchTo('p2');
  const again = await w.importReal((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.equal(Object.keys(again.ids).length, 5);
  assert.deepEqual(Object.fromEntries(Object.entries(again.ids).filter(([k]) => k in first.ids)), first.ids);
  assert.match(again.summary, /1 new branch, 4 branches imported before kept in place \(2 updated\)\./);
  t = await tasks();
  assert.deepEqual(Object.keys(t).sort(), ['Budget v2', 'Delay', 'Hiring', 'Launch', 'Risks']);
  // 바뀐 칸만 고친다. 데이터에 없는 칸(aim)은 그대로이고, 옮긴 가지는 사람이 둔 자리에 있다
  assert.deepEqual([t.Risks.status, t.Risks.aim, t.Delay.parent, t['Budget v2'].id, t.Hiring.parent], ['done', 'Local aim', t['Budget v2'].id, first.ids[s.$b], t['Budget v2'].id]);
  assert.equal((await w.records('p2', 'dep')).length, 1);
});

test('under 와 목록: under 는 at 의 가지 아래에 고른 가지를 넣는다. 목록은 map 으로 칸 이름과 값을 바꿔 목표 아래에 차례대로, 빈 계획에는 받지 않는다', async () => {
  const w = await setup([plan, plan, list]);
  const s = await sample(w);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p3');
  await w.add([{ op: 'node.add', input: { name: 'First', color: 'red' } }, { op: 'node.add', input: { name: 'Second' } }]);
  const listOut = await w.ex.exportData(w.ai, { instance: 'p3' });
  const empty = await thrown(w.preview(listOut.data, 'p2', { map: { name: 'title' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(empty.message, /The plan is empty\. Write the goal first/);

  await w.switchTo('p2');
  const own = await w.add([{ op: 'task.add', as: '$g', input: { title: 'Plan' } }, { op: 'task.add', as: '$i', input: { parent: '$g', title: 'Ideas' } }]);
  const under = await w.importReal(out.data, { select: { subtree: s.$a }, place: { mode: 'under', at: own.ids.$i } });
  assert.deepEqual(Object.keys(under.ids).sort(), [s.$a, s.$d].sort());
  const byTitle = async () => Object.fromEntries((await w.records('p2', 'task')).map((x) => [x.title, x]));
  let t = await byTitle();
  assert.deepEqual([t.Risks.parent, t.Delay.parent], [own.ids.$i, t.Risks.id]);
  // Budget 는 고르지 않았으므로 의존은 한 끝이 없어 코어가 뺀다
  assert.equal((await w.records('p2', 'dep')).length, 0);
  const bad = await thrown(w.preview(out.data, 'p2', { place: { mode: 'under', at: 'q1' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(bad.message, /place\.at must be a branch id of this plan; q1 is not/);

  // 목록: name 은 title 로, color 는 status 로 값까지 바꾼다(red 는 done, 그 밖은 todo)
  const l = await w.importReal(listOut.data, { map: { name: 'title', color: { to: 'status', values: { red: 'done' }, else: 'todo' } } });
  assert.deepEqual([Object.keys(l.ids).length, l.dropped], [2, []]);
  t = await byTitle();
  assert.deepEqual([t.First.parent, t.First.status, t.Second.parent, t.Second.status], [own.ids.$g, 'done', own.ids.$g, 'todo']);
  const kids = (await w.records('p2', 'task')).filter((x) => x.parent === own.ids.$g).sort((a, b) => (a.order < b.order ? -1 : 1));
  assert.deepEqual(kids.map((x) => x.title), ['Ideas', 'First', 'Second']);
  // 정해진 값 밖의 상태는 코어가 data_not_accepted 로 거절한다
  await thrown(w.preview(listOut.data, 'p2', { map: { name: 'title', color: 'status' } }), 'INVALID_INPUT', 'data_not_accepted');
});

// --- 실행기에 바로 부르는 시험 ---

const snap = async (w: W): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const ctx = { tempNames: [], stepIndex: 0, preview: true, imported: {} };
const call = (s: StateSnapshot, data: Record<string, unknown>, instructions: Record<string, unknown> = {}, c: ImportContext = ctx) =>
  runner.call(plan, 'importData', [s, { data: { fields: {}, ...data } as ExchangeData, instructions }, c]) as Record<string, any>;

test('importData: 빈 계획에 뿌리가 여럿이거나 목록이면 거절한다. 계획의 규칙에 걸린 의존은 들이기를 막지 않고 까닭과 함께 dropped 에 적는다', async () => {
  const w = await setup([plan]);
  const two = call(await snap(w), { shape: 'tree', roots: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] });
  assert.deepEqual([two.error, /the data has 2 roots/.test(two.summary)], ['INVALID_INPUT', true]);
  const lst = call(await snap(w), { shape: 'list', items: [{ id: 'a', title: 'A' }] });
  assert.deepEqual([lst.error, /The plan is empty\. Write the goal first/.test(lst.summary)], ['INVALID_INPUT', true]);

  await w.add([{ op: 'task.add', input: { title: 'Root' } }]);
  const roots = [
    { id: 'x', title: 'X', children: [{ id: 'y', title: 'Y' }] },
    { id: 'a', title: 'A' },
    { id: 'b', title: 'B' },
  ];
  const deps = [
    { from: 'y', to: 'x' }, // 조상과 자손
    { from: 'a', to: 'b', note: 'B first' },
    { from: 'b', to: 'a' }, // 순환
    { from: 'a', to: 'gone' }, // 한 끝이 없다
  ];
  const r = call(await snap(w), { shape: 'tree', roots, deps });
  assert.equal(r.error, undefined, r.summary);
  assert.deepEqual(r.changes.filter((c: any) => c.type === 'dep').map((c: any) => [c.after.from, c.after.to, c.after.note]), [[r.ids.a, r.ids.b, 'B first']]);
  assert.deepEqual(r.dropped, [
    { what: 'dependencies', count: 1, note: 'An end is not in this import or an earlier import from the same screen' },
    {
      what: 'dependencies',
      count: 2,
      note: 'Not added by the dependency rules of the plan: y to x: item y and item x are ancestor and descendant. They are already nested, so no dependency is added; b to a: item a already waits for item b through dependencies, so this would make a cycle',
    },
  ]);
  // 한 칸이라도 계획이 받지 않는 항목은 어느 항목인지 붙여 거절한다
  const blank = call(await snap(w), { shape: 'list', items: [{ id: 'ok', title: 'Fine' }, { id: 'sp', title: '   ' }] });
  assert.deepEqual([blank.error, blank.summary], ['INVALID_INPUT', 'Item sp: name (title) is empty']);
});

test('다시 들이기의 의존: 앞서 들인 두 가지 사이의 같은 의존은 다시 만들지 않고, 데이터에 설명이 있고 다를 때만 고친다', async () => {
  const w = await setup([plan]);
  await w.add([
    { op: 'task.add', as: '$r', input: { title: 'Root' } },
    { op: 'task.add', as: '$a', input: { parent: '$r', title: 'A' } },
    { op: 'task.add', as: '$b', input: { parent: '$r', title: 'B' } },
    { op: 'dep.add', input: { from: '$a', to: '$b', note: 'old' } },
  ]);
  const s = await snap(w);
  const id = (title: string) => Object.values(s.records).find((r) => r.type === 'task' && (r.content as { title: string }).title === title)!.id;
  const dep = Object.values(s.records).find((r) => r.type === 'dep')!.id;
  const imported = { a: id('A'), b: id('B') };
  const roots = [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }];
  const same = call(s, { shape: 'tree', roots, deps: [{ from: 'a', to: 'b' }] }, {}, { ...ctx, imported });
  assert.deepEqual([same.changes, same.dropped], [[], []]);
  const renamed = call(s, { shape: 'tree', roots, deps: [{ from: 'a', to: 'b', note: 'new' }] }, {}, { ...ctx, imported });
  assert.deepEqual(renamed.changes, [{ id: dep, type: 'dep', after: { from: id('A'), to: id('B'), note: 'new' } }]);
  assert.deepEqual(renamed.ids, imported);
});

test('큰 들이기: 목표 아래 1000 항목의 목록도 실행기의 기본 한도(10초, 256MB, 8MB) 안에서 들이고 validate 를 통과한다. 이미 1000 가지가 있는 계획에 1000 항목을 한 번 더 들여도 한도 안이다', async () => {
  const w = await setup([plan]);
  await w.add([{ op: 'task.add', input: { title: 'Root' } }]);
  const s = await snap(w);
  const items = Array.from({ length: 1000 }, (_, i) => ({ id: `i${i}`, title: `item ${i}`, status: i % 2 ? 'doing' : 'todo' }));
  const r = runner.call(plan, 'importData', [s, { data: { shape: 'list', fields: {}, items } as ExchangeData, instructions: {} }, { ...ctx, preview: false }]) as Record<string, any>;
  assert.equal(r.error, undefined, r.summary);
  assert.equal(r.changes.length, 1000);
  const records = { ...s.records };
  for (const c of r.changes) records[c.id] = { id: c.id, type: c.type, owner: 'p1', content: c.after };
  assert.deepEqual(runner.call(plan, 'validate', [{ records }, r.changes.map((c: { id: string }) => c.id)]), []);
  // 두 번째 부분: 임시 이름을 진짜 id 꼴로 바꾼 계획에 다시 1000 항목(가지를 더할 때마다 모든 record 를 훑으면 이 꼴이 한도를 넘었다)
  const real = (id: string) => (id.startsWith('$') ? `t${1000 + r.changes.findIndex((c: { id: string }) => c.id === id)}` : id);
  const full: StateSnapshot = { records: { ...s.records } };
  for (const c of r.changes) full.records[real(c.id)] = { id: real(c.id), type: c.type, owner: 'p1', content: { ...c.after, parent: real(c.after.parent) } };
  const more = runner.call(plan, 'importData', [full, { data: { shape: 'list', fields: {}, items } as ExchangeData, instructions: {} }, { ...ctx, preview: false }]) as Record<string, any>;
  assert.equal(more.error, undefined, more.summary);
  assert.equal(more.changes.length, 1000);
});

/**
 * 조작을 하나씩 plan 에 보내 들이기의 stepper 처럼 상태에 얹는다. 실행기가 plan 에 넘기는 상태에는 들이기의 표(KIDS)가 없으므로 처리기는 모든
 * record 를 훑는 길로 돈다. 들이기의 변경이 이것과 같으면 들이기가 조작과 다른 길을 쓰지 않았고, 표를 쓰는 길이 훑는 길과 같은 결과를 낸다.
 */
function stepByStep(s: StateSnapshot, ops: Array<{ op: string; input: Record<string, unknown> }>): unknown[] {
  const records = { ...s.records };
  const changes: unknown[] = [];
  ops.forEach((o, i) => {
    const out = runner.call(plan, 'plan', [{ records }, o, { tempNames: [], stepIndex: i }]) as Record<string, any>;
    assert.equal(out.error, undefined, `${o.op}: ${out.summary}`);
    for (const c of out.changes) {
      if (c.after === null) delete records[c.id];
      else records[c.id] = { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
    }
    changes.push(...out.changes);
  });
  return changes;
}

test('들이기의 변경은 같은 조작(task.add, task.update, dep.add)을 하나씩 plan 에 보낸 것과 같다', async () => {
  const w = await setup([plan]);
  await w.add([{ op: 'task.add', as: '$r', input: { title: 'Root' } }, { op: 'task.add', input: { parent: '$r', title: 'Old', aim: 'keep' } }]);
  const s = await snap(w);
  const root = Object.values(s.records).find((r) => r.type === 'task' && (r.content as { parent: unknown }).parent === null)!.id;
  const old = Object.values(s.records).find((r) => r.type === 'task' && (r.content as { title: string }).title === 'Old')!.id;
  const roots = [
    { id: 'k', title: ' Old renamed ', status: 'done', children: [{ id: 'k1', title: 'Under old', method: 'm' }] },
    { id: 'n', title: 'New', aim: 'a', conditions: 'c' },
  ];
  const r = call(s, { shape: 'tree', roots, deps: [{ from: 'n', to: 'k1', note: 'wait' }] }, {}, { ...ctx, imported: { k: old } });
  assert.equal(r.error, undefined, r.summary);
  assert.deepEqual(r.changes, stepByStep(s, [
    { op: 'task.update', input: { task: old, title: ' Old renamed ', status: 'done' } },
    { op: 'task.add', input: { parent: old, title: 'Under old', method: 'm' } },
    { op: 'task.add', input: { parent: root, title: 'New', aim: 'a', conditions: 'c' } },
    { op: 'dep.add', input: { from: '$~2.0', to: '$~1.0', note: 'wait' } },
  ]));

  // 가지 8개마다 아래 4개, 그 가운데 하나 아래 하나 더. 형제 사이의 순서 값이 훑는 길과 같아야 한다
  const many = Array.from({ length: 8 }, (_, b) => ({
    id: `b${b}`,
    title: `B ${b}`,
    children: Array.from({ length: 4 }, (_, i) => ({ id: `b${b}.${i}`, title: `B ${b}.${i}`, ...(i === 2 ? { children: [{ id: `b${b}.${i}.k`, title: `K ${b}` }] } : {}) })),
  }));
  const ops: Array<{ op: string; input: Record<string, unknown> }> = [];
  const walk = (items: any[], parent: string) => {
    for (const x of items) {
      const at = `$~${ops.length}.0`;
      ops.push({ op: 'task.add', input: { parent, title: x.title } });
      walk(x.children ?? [], at);
    }
  };
  walk(many, old);
  const r2 = call(s, { shape: 'tree', roots: many }, { place: { mode: 'under', at: old } });
  assert.equal(r2.error, undefined, r2.summary);
  assert.deepEqual(r2.changes, stepByStep(s, ops));
});
