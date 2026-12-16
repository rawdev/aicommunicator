// 트리의 넘기기(plugin-guide 3.12절, draft_plugin_exchange.md). 내보내기의 모양과 범위, 들이기의 넣는 방법(append, under, replace), 빈 트리,
// 다시 들이기(ctx.imported), 버린 것(dropped), 다른 화면(마인드맵, 목록)의 데이터를 실제 코어 엔진과 넘기기(Exchanges)로 본다. 실제 들이기는 코어가
// validate 를 돌린 뒤 revision 하나로 남기므로, ok 이면 검사를 통과한 것이다. 상태에 따른 거절과 큰 들이기는 실행기에 바로 불러 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExchangeData, StateSnapshot } from '@aic/plugin-sdk';
import { Exchanges, pluginSnapshot, Switches, type AicError, type LoadedPlugin } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { exchangePlugin } from '../../../tests/fixtures/exchange-fixture.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { mindmap } from '../../plugin-mindmap/src/load.ts';
import { tree } from './load.ts';

const list = exchangePlugin('list');
let n = 0;
const rid = () => `tree-x-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };

/** 작업 하나. 첫 플러그인이 p1(편집 인스턴스)이고 나머지를 차례로 p2, p3 으로 더한다. */
async function setup(plugins: LoadedPlugin[] = [tree, tree]) {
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

/** p1 의 트리. 뿌리 n1 아래 n2(그 아래 n4, 스티커 하나)와 n3, 재생 순서 하나. */
async function sample(w: W) {
  await w.add([
    { op: 'node.add', as: '$r', input: { title: 'Launch' } },
    { op: 'node.add', as: '$a', input: { parent: '$r', title: 'Risks' } },
    { op: 'node.add', as: '$b', input: { parent: '$r', title: 'Budget' } },
    { op: 'node.add', as: '$d', input: { parent: '$a', title: 'Delay' } },
    { op: 'core.memo.add', as: '$m', input: { text: 'Ask the vendor first' } },
    { op: 'sticker.add', input: { memo: '$m', node: '$d' } },
  ]);
  await w.add([{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'n2' }] } }]);
}

test('describe().data: 내보내기는 tree, 들이기는 tree 와 list 이고 코어가 선언을 그대로 받는다(dataNotice 없음)', async () => {
  const w = await setup([tree]);
  const d = await w.reads.describeDocument(w.ai);
  const row = d.instances.find((i) => i.id === 'p1') as unknown as Record<string, unknown>;
  assert.deepEqual([row.exports, row.imports], ['tree', ['tree', 'list']]);
  // 선언은 기본 describe_document 에 싣지 않고 guides: [패키지] 로 받는 전체 사용법에 있다(rawdev 2026-12-10)
  assert.equal((d.guides as Array<Record<string, any>>).find((g) => g.package === 'aic.tree')!.data, undefined);
  const guide = ((await w.reads.describeForms(w.ai, { guides: ['aic.tree'] })).guides as Array<Record<string, any>>).find((g) => g.package === 'aic.tree')!;
  assert.equal(guide.dataNotice, undefined);
  assert.deepEqual(Object.keys(guide.data.exports.fields), ['title', 'stickers']);
  const [treeIn, listIn] = guide.data.imports;
  assert.deepEqual(Object.keys(treeIn.fields), ['title', 'stickers']);
  assert.deepEqual([Object.keys(treeIn.place), treeIn.place.under.at, Object.keys(treeIn.options)], [['append', 'under', 'replace'], 'required', ['keepStickers']]);
  assert.equal(treeIn.extras, undefined);
  assert.deepEqual([Object.keys(listIn.fields), Object.keys(listIn.place)], [['title'], ['append', 'under']]);
  assert.match((runner.call(tree, 'describe', []) as { aiGuide: string }).aiGuide, /Moving data to and from other screens: export_data gives a tree of nodes with title and stickers/);
});

test('내보내기: 뿌리부터의 나무, 스티커는 있을 때만, 재생 순서는 notIncluded 에. 범위는 고른 노드마다 그 아래 전부이고 선택은 payload 의 nodes 를 읽는다', async () => {
  const w = await setup([tree]);
  await sample(w);
  const whole = await w.data((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.deepEqual(whole.roots, [
    {
      id: 'n1',
      title: 'Launch',
      children: [
        { id: 'n2', title: 'Risks', children: [{ id: 'n4', title: 'Delay', stickers: ['memo1'], children: [] }] },
        { id: 'n3', title: 'Budget', children: [] },
      ],
    },
  ]);
  assert.equal(whole.links, undefined);
  assert.deepEqual(whole.notIncluded, [{ what: 'playback sequences', count: 1 }]);
  const nested = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['n4', 'n3', 'n2'] } })).data);
  assert.deepEqual((nested.roots as Array<{ id: string }>).map((r) => r.id), ['n2', 'n3']);
  const bad = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['st1'] } }), 'INVALID_INPUT');
  assert.match(bad.message, /st1 is a sticker, not a node/);
  const sel = (await w.concepts.shareSelection(w.human, null, {
    base: await w.latest(),
    payload: { format: 'aic.tree/selection-1', rev: 'x', nodes: ['n4'] },
    records: ['n4'],
    said: 'this one',
  } as never)) as { selection: string };
  const bySel = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: sel.selection } })).data);
  assert.deepEqual(bySel.roots, [{ id: 'n4', title: 'Delay', stickers: ['memo1'], children: [] }]);
  // 고른 노드가 모두 지워졌으면 TARGET_NOT_FOUND
  await w.add([{ op: 'node.remove', input: { node: 'n4' } }]);
  await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: sel.selection } }), 'TARGET_NOT_FOUND');
  // 지운 노드에 남은 스티커를 알린다
  const after = await w.data((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.deepEqual(after.notIncluded, [{ what: 'playback sequences', count: 1 }, { what: 'stickers left on removed nodes', count: 1 }]);
});

test('내보내기: 선택의 스티커는 그것이 붙은 노드를 뜻하고, 노드와 섞으면 더하며, 지워진 노드에 남은 스티커뿐이면 TARGET_NOT_FOUND 다(0.5.0)', async () => {
  const w = await setup([tree]);
  await sample(w);
  await w.add([{ op: 'core.memo.add', as: '$m', input: { text: 'Budget note' } }, { op: 'sticker.add', input: { memo: '$m', node: 'n3' } }]);
  const share = async (payload: Record<string, unknown>, records: string[]) =>
    ((await w.concepts.shareSelection(w.human, null, { base: await w.latest(), payload: { format: 'aic.tree/selection-1', rev: 'x', ...payload }, records, said: 'this one' } as never)) as { selection: string }).selection;
  const roots = async (selection: string) => ((await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { selection } })).data)).roots as Array<{ id: string }>).map((r) => r.id);
  // 스티커만 골랐으면 그 스티커가 붙은 노드를 그 아래와 함께 내보낸다(st1 은 n4, st2 는 n3 에 붙어 있다)
  assert.deepEqual(await roots(await share({ nodes: [], stickers: ['st1'] }, ['st1'])), ['n4']);
  // 노드와 섞으면 더한다. 고른 노드 아래에 붙은 스티커는 더하는 것이 없다
  assert.deepEqual(await roots(await share({ nodes: ['n2'], stickers: ['st2', 'st1'] }, ['n2', 'st2', 'st1'])), ['n2', 'n3']);
  // 노드를 지우면 그 스티커는 남지만 내보낼 노드가 없다
  const orphan = await share({ nodes: [], stickers: ['st1'] }, ['st1']);
  await w.add([{ op: 'node.remove', input: { node: 'n4' } }]);
  const err = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: orphan } }), 'TARGET_NOT_FOUND');
  assert.match(err.message, /The selected nodes or the nodes of the selected stickers were removed since: n4/);
});

test('형제의 차례: 앞으로 옮긴 노드는 내보낸 나무에서도 앞이다(아래 노드의 정렬은 이미 차례대로일 때만 건너뛴다)', async () => {
  const w = await setup([tree]);
  await w.add([{ op: 'node.add', as: '$r', input: { title: 'R' } }, { op: 'node.add', input: { parent: '$r', title: 'A' } }, { op: 'node.add', input: { parent: '$r', title: 'B' } }]);
  await w.add([{ op: 'node.move', input: { node: 'n3', parent: 'n1', after: null } }]);
  const d = await w.data((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.deepEqual((d.roots as Array<{ children: Array<{ title: string }> }>)[0].children.map((x) => x.title), ['B', 'A']);
});

test('들이기와 다시 들이기: 빈 트리에는 하나뿐인 뿌리가 트리의 뿌리가 된다. 다시 들이면 앞서 만든 노드의 이름을 고치고 새 항목만 더한다', async () => {
  const w = await setup();
  await sample(w);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const p = okOf(await w.preview(out.data, 'p2'));
  assert.deepEqual([p.create, p.errors], [{ node: 4 }, undefined]);
  assert.equal(p.summary, 'Imported 4 items into the tree with the one root as the root of the tree: 4 new nodes.');
  assert.deepEqual(p.dropped, [{ what: 'stickers', count: 1, note: 'Not attached. Give options.keepStickers to attach the memos again as stickers; ask the person first' }]);
  await w.switchTo('p2');
  const first = await w.importReal(out.data);
  assert.deepEqual(first.ids, { n1: 'n5', n2: 'n6', n4: 'n7', n3: 'n8' });
  assert.deepEqual((await w.records('p2', 'node')).map((x) => [x.id, x.title, x.parent]), [['n5', 'Launch', null], ['n6', 'Risks', 'n5'], ['n7', 'Delay', 'n6'], ['n8', 'Budget', 'n5']]);
  await w.switchTo('p1');
  await w.add([{ op: 'node.update', input: { node: 'n3', title: 'Budget v2' } }, { op: 'node.add', input: { parent: 'n3', title: 'Hiring' } }]);
  await w.switchTo('p2');
  const again = await w.importReal((await w.ex.exportData(w.ai, { instance: 'p1' })).data, { options: { keepStickers: true } });
  assert.deepEqual(again.ids, { ...first.ids, n9: 'n10' });
  assert.equal(again.newRecords, 'New records: n10(node), st2(sticker)');
  const nodes = await w.records('p2', 'node');
  assert.deepEqual([nodes.length, nodes.find((x) => x.id === 'n8')!.title, nodes.find((x) => x.id === 'n10')!.parent], [5, 'Budget v2', 'n8']);
  assert.deepEqual((await w.records('p2', 'sticker')).map((x) => [x.memo, x.node]), [['memo1', 'n7']]);
});

test('under 와 replace: under 는 at 의 노드 아래, replace 는 뿌리와 그 이름을 두고 그 아래를 바꾸며 앞서 들인 노드는 데이터의 자리로 옮긴다', async () => {
  const w = await setup();
  await sample(w);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  await w.add([{ op: 'node.add', as: '$r', input: { title: 'Plan' } }, { op: 'node.add', input: { parent: '$r', title: 'Ideas' } }, { op: 'node.add', input: { parent: '$r', title: 'Old' } }]);
  // n5 Plan, n6 Ideas, n7 Old. Risks 가지만 Ideas 아래로
  const under = await w.importReal(out.data, { select: { subtree: 'n2' }, place: { mode: 'under', at: 'n6' } });
  assert.deepEqual(under.ids, { n2: 'n8', n4: 'n9' });
  const p = okOf(await w.preview(out.data, 'p2', { place: { mode: 'replace' } }));
  assert.equal(p.summary, 'Imported 4 items into the tree under (n5) Plan: 2 new nodes, 2 nodes imported before kept and updated, 2 nodes removed.');
  const done = await w.importReal(out.data, { place: { mode: 'replace' } });
  assert.deepEqual([done.ids.n2, done.ids.n4], ['n8', 'n9']);
  const after = Object.fromEntries((await w.records('p2', 'node')).map((x) => [x.title, [x.id, x.parent]]));
  assert.deepEqual(Object.keys(after).sort(), ['Budget', 'Delay', 'Launch', 'Plan', 'Risks']);
  assert.deepEqual([after.Plan, after.Launch[1], after.Risks], [['n5', null], 'n5', ['n8', after.Launch[0]]]);
  const bad = await thrown(w.preview(out.data, 'p2', { place: { mode: 'under', at: 'n99' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(bad.message, /place\.at must be a node id of this tree; n99 is not/);
});

test('다른 화면의 데이터: 마인드맵의 나무는 색과 쪽과 연결선을 코어가 빼고 들인다. 목록은 map 으로 name 을 title 로 바꿔 뿌리 아래에, 빈 트리에는 받지 않는다', async () => {
  const w = await setup([tree, mindmap, list]);
  await w.switchTo('p2');
  await w.add([
    { op: 'node.add', as: '$c', input: { title: 'Map center' } },
    { op: 'node.add', as: '$a', input: { parent: '$c', title: 'Left', color: 'red', side: 'left' } },
    { op: 'node.add', as: '$b', input: { parent: '$c', title: 'Right' } },
    { op: 'link.add', input: { from: '$a', to: '$b', label: 'x' } },
  ]);
  const mapOut = await w.ex.exportData(w.ai, { instance: 'p2' });
  await w.switchTo('p3');
  await w.add([{ op: 'node.add', input: { name: 'First' } }, { op: 'node.add', input: { name: 'Second' } }]);
  const listOut = await w.ex.exportData(w.ai, { instance: 'p3' });
  const empty = await thrown(w.preview(listOut.data, 'p1', { map: { name: 'title' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(empty.message, /The tree is empty\. Write the root first/);
  await w.switchTo('p1');
  const m = await w.importReal(mapOut.data);
  assert.deepEqual(m.dropped.map((x: { what: string; count?: number }) => [x.what, x.count]), [['field color', 1], ['field side', 2], ['links', 1]]);
  assert.deepEqual((await w.records('p1', 'node')).map((x) => [x.title, x.parent]), [['Map center', null], ['Left', m.ids.n1], ['Right', m.ids.n1]]);
  const l = await w.importReal(listOut.data, { map: { name: 'title' } });
  assert.equal(Object.keys(l.ids).length, 2);
  const kids = (await w.records('p1', 'node')).filter((x) => x.parent === m.ids.n1).sort((a, b) => (a.order < b.order ? -1 : 1));
  assert.deepEqual(kids.map((x) => x.title), ['Left', 'Right', 'First', 'Second']);
});

// --- 실행기에 바로 부르는 시험 ---

const snap = async (w: W): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const ctx = { tempNames: [], stepIndex: 0, preview: true, imported: {} };

test('importData: 빈 트리에 뿌리가 여럿이면 거절하고, 메모 id 가 아닌 스티커는 버린다. 같은 노드에 같은 메모는 다시 붙이지 않는다', async () => {
  const w = await setup([tree]);
  const two = runner.call(tree, 'importData', [await snap(w), { data: { shape: 'tree', fields: {}, roots: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] } as ExchangeData, instructions: {} }, ctx]) as Record<string, any>;
  assert.deepEqual([two.error, /the data has 2 roots/.test(two.summary)], ['INVALID_INPUT', true]);
  await w.add([{ op: 'node.add', input: { title: 'Root' } }]);
  const roots = [{ id: 'a', title: 'A', stickers: ['memo3', 'memo3', 'x1'] }];
  const r = runner.call(tree, 'importData', [await snap(w), { data: { shape: 'tree', fields: {}, roots } as ExchangeData, instructions: { options: { keepStickers: true } } }, ctx]) as Record<string, any>;
  assert.deepEqual(r.changes.filter((c: any) => c.type === 'sticker').map((c: any) => c.after.memo), ['memo3']);
  assert.deepEqual(r.dropped, [{ what: 'stickers', count: 1, note: 'Not memo ids of this work (such as memo3)' }]);
});

test('큰 들이기: 뿌리 아래 1000 항목의 목록도 실행기의 기본 한도(10초, 256MB, 8MB) 안에서 들이고 validate 를 통과한다. 이미 1000 노드가 있는 트리에 1000 항목을 한 번 더 들여도 한도 안이다', async () => {
  const w = await setup([tree]);
  await w.add([{ op: 'node.add', input: { title: 'Root' } }]);
  const s = await snap(w);
  const items = Array.from({ length: 1000 }, (_, i) => ({ id: `i${i}`, title: `item ${i}` }));
  const r = runner.call(tree, 'importData', [s, { data: { shape: 'list', fields: {}, items } as ExchangeData, instructions: {} }, { ...ctx, preview: false }]) as Record<string, any>;
  assert.equal(r.error, undefined, r.summary);
  assert.equal(r.changes.length, 1000);
  const records = { ...s.records };
  for (const c of r.changes) records[c.id] = { id: c.id, type: c.type, owner: 'p1', content: c.after };
  assert.deepEqual(runner.call(tree, 'validate', [{ records }, r.changes.map((c: { id: string }) => c.id)]), []);
  // 두 번째 부분: 임시 이름을 진짜 id 꼴로 바꾼 트리에 다시 1000 항목(노드를 더할 때마다 모든 record 를 훑으면 이 꼴이 한도를 넘었다)
  const real = (id: string) => (id.startsWith('$') ? `n${1000 + r.changes.findIndex((c: { id: string }) => c.id === id)}` : id);
  const full: StateSnapshot = { records: { ...s.records } };
  for (const c of r.changes) full.records[real(c.id)] = { id: real(c.id), type: c.type, owner: 'p1', content: { ...c.after, parent: real(c.after.parent) } };
  const more = runner.call(tree, 'importData', [full, { data: { shape: 'list', fields: {}, items } as ExchangeData, instructions: {} }, { ...ctx, preview: false }]) as Record<string, any>;
  assert.equal(more.error, undefined, more.summary);
  assert.equal(more.changes.length, 1000);
});

/**
 * 조작을 하나씩 plan 에 보내 들이기의 stepper 처럼 상태에 얹는다. 실행기가 plan 에 넘기는 상태에는 들이기의 표(TYPED, KIDS)가 없으므로
 * 처리기는 모든 record 를 훑는 길로 돈다. 들이기의 변경이 이것과 같으면 표를 쓰는 길이 훑는 길과 같은 결과를 낸다(마인드맵과 같다).
 */
function stepByStep(s: StateSnapshot, ops: Array<{ op: string; input: Record<string, unknown> }>): unknown[] {
  const records = { ...s.records };
  const changes: unknown[] = [];
  ops.forEach((o, i) => {
    const out = runner.call(tree, 'plan', [{ records }, o, { tempNames: [], stepIndex: i }]) as Record<string, any>;
    assert.equal(out.error, undefined, `${o.op}: ${out.summary}`);
    for (const c of out.changes) {
      if (c.after === null) delete records[c.id];
      else records[c.id] = { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
    }
    changes.push(...out.changes);
  });
  return changes;
}

test('들이기의 표: 들이기의 변경은 같은 조작을 하나씩 plan 에 보낸 것과 같다(나무의 append 와 스티커, 앞서 들인 노드를 옮기는 replace)', async () => {
  const w = await setup([tree]);
  await w.add([
    { op: 'node.add', as: '$r', input: { title: 'Root' } },
    { op: 'node.add', as: '$a', input: { parent: '$r', title: 'A' } },
    { op: 'node.add', input: { parent: '$r', title: 'B' } },
    { op: 'node.add', input: { parent: '$r', title: 'C' } },
    { op: 'node.add', input: { parent: '$a', title: 'A1' } },
    { op: 'node.add', input: { parent: '$a', title: 'A2' } },
  ]);
  const s = await snap(w);
  const id = (title: string) => Object.values(s.records).find((r) => r.type === 'node' && (r.content as { title: string }).title === title)!.id;
  const root = id('Root');

  // 1. append: 같은 메모 두 번(한 번만 붙는다)
  const roots = Array.from({ length: 8 }, (_, b) => ({
    id: `b${b}`,
    title: `B ${b}`,
    ...(b === 3 ? { stickers: ['memo1', 'memo1'] } : {}),
    children: Array.from({ length: 4 }, (_, i) => ({ id: `b${b}.${i}`, title: `B ${b}.${i}`, ...(i === 2 ? { children: [{ id: `b${b}.${i}.k`, title: `K ${b}` }] } : {}) })),
  }));
  const ops: Array<{ op: string; input: Record<string, unknown> }> = [];
  const made: Record<string, string> = {};
  const walk = (list: any[], parent: string) => {
    for (const x of list) {
      made[x.id] = `$~${ops.length}.0`;
      ops.push({ op: 'node.add', input: { parent, title: x.title } });
      walk(x.children ?? [], made[x.id]);
    }
  };
  walk(roots, root);
  ops.push({ op: 'sticker.add', input: { memo: 'memo1', node: made.b3 } });
  const r = runner.call(tree, 'importData', [s, { data: { shape: 'tree', fields: {}, roots } as ExchangeData, instructions: { options: { keepStickers: true } } }, ctx]) as Record<string, any>;
  assert.equal(r.error, undefined, r.summary);
  assert.deepEqual(r.changes, stepByStep(s, ops));

  // 2. replace: A2 와 B 는 앞서 들인 노드. 남길 것을 품지 않은 A1, C 를 먼저 지우고, A2 를 뿌리 아래로 옮기고, 끝에 A 를 지운다
  const data = { shape: 'tree', fields: {}, roots: [{ id: 'k1', title: 'A2', children: [{ id: 'new1', title: 'New 1' }] }, { id: 'new2', title: 'New 2' }, { id: 'k2', title: 'B renamed' }] };
  const r2 = runner.call(tree, 'importData', [s, { data: data as ExchangeData, instructions: { place: { mode: 'replace' } } }, { ...ctx, imported: { k1: id('A2'), k2: id('B') } }]) as Record<string, any>;
  assert.equal(r2.error, undefined, r2.summary);
  const ops2 = [
    { op: 'node.remove', input: { node: id('A1') } },
    { op: 'node.remove', input: { node: id('C') } },
    { op: 'node.move', input: { node: id('A2'), parent: root } },
    { op: 'node.add', input: { parent: id('A2'), title: 'New 1' } },
    { op: 'node.add', input: { parent: root, title: 'New 2' } },
    { op: 'node.update', input: { node: id('B'), title: 'B renamed' } },
    { op: 'node.move', input: { node: id('B'), parent: root } },
    { op: 'node.remove', input: { node: id('A') } },
  ];
  assert.deepEqual(r2.changes, stepByStep(s, ops2));
});
