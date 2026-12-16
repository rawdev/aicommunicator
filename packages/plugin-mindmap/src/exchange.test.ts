// 마인드맵의 넘기기(plugin-guide 3.12절, draft_plugin_exchange.md). 내보내기의 모양과 범위, 들이기의 넣는 방법(append, under, replace), 빈 그림,
// 다시 들이기(ctx.imported), 버린 것(dropped), 다른 화면(트리, 목록)의 데이터를 실제 코어 엔진과 넘기기(Exchanges)로 본다. 실제 들이기는 코어가
// validate 를 돌린 뒤 revision 하나로 남기므로, ok 이면 검사를 통과한 것이다. 칸 하나하나의 예외는 실행기에 바로 불러 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExchangeData, StateSnapshot } from '@aic/plugin-sdk';
import { Exchanges, pluginSnapshot, Switches, type AicError, type LoadedPlugin } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { exchangePlugin } from '../../../tests/fixtures/exchange-fixture.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { tree } from '../../plugin-tree/src/load.ts';
import { mindmap } from './load.ts';

const list = exchangePlugin('list');
let n = 0;
const rid = () => `mm-x-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };

/** 작업 하나. 첫 플러그인이 p1(편집 인스턴스)이고 나머지를 차례로 p2, p3 으로 더한다. */
async function setup(plugins: LoadedPlugin[] = [mindmap, mindmap]) {
  const w = await world('sqlite::memory:', plugins);
  for (const p of plugins.slice(1)) ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: p.manifest.id }));
  const concepts = new ConceptScreens(w.engine, w.reads);
  const ex = new Exchanges(w.engine, w.reads, concepts, new WorkFiles(w.engine, w.reads));
  const add = async (steps: Step[]) => ok(await w.apply(w.ai, await w.latest(), steps));
  const switchTo = async (to: string) => {
    const r = await new Switches(w.engine).propose(w.human, { requestId: rid(), base: await w.latest(), to });
    assert.equal(r.ok && (r as { switched?: boolean }).switched, true, JSON.stringify(r));
  };
  /** 내보낸 데이터 파일의 몸통. */
  const data = async (id: string) => (await w.engine.exchange!.files.read(id, w.documentId)).data;
  /** AI 의 상태에서 그 화면의 record(종류마다). */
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

/** p1 의 마인드맵. 가운데 n1, 왼쪽 가지 n2(빨강) 아래 n4(스티커 하나), 오른쪽 가지 n3 아래 n5, 연결선 둘, 재생 순서 하나. */
const SAMPLE: Step[] = [
  { op: 'node.add', as: '$c', input: { title: 'Launch' } },
  { op: 'node.add', as: '$a', input: { parent: '$c', title: 'Risks', color: 'red', side: 'left' } },
  { op: 'node.add', as: '$b', input: { parent: '$c', title: 'Budget' } },
  { op: 'node.add', as: '$d', input: { parent: '$a', title: 'Delay' } },
  { op: 'node.add', as: '$e', input: { parent: '$b', title: 'Cost' } },
  { op: 'core.memo.add', as: '$m', input: { text: 'Ask the vendor first' } },
  { op: 'sticker.add', input: { memo: '$m', node: '$d' } },
  { op: 'link.add', input: { from: '$d', to: '$e', label: 'raises' } },
  { op: 'link.add', input: { from: '$a', to: '$b', label: 'shares' } },
];
type W = Awaited<ReturnType<typeof setup>>;
async function sample(w: W) {
  await w.add(SAMPLE);
  await w.add([{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'n2' }] } }]);
}

test('describe().data: 내보내기는 tree, 들이기는 tree 와 list 이고 코어가 선언을 그대로 받는다(dataNotice 없음)', async () => {
  const w = await setup([mindmap]);
  const d = await w.reads.describeDocument(w.ai);
  const row = d.instances.find((i) => i.id === 'p1') as unknown as Record<string, unknown>;
  assert.deepEqual([row.exports, row.imports], ['tree', ['tree', 'list']]);
  // 선언은 기본 describe_document 에 싣지 않고 guides: [패키지] 로 받는 전체 사용법에 있다(rawdev 2026-12-10)
  assert.equal((d.guides as Array<Record<string, any>>).find((g) => g.package === 'aic.mindmap')!.data, undefined);
  const guide = ((await w.reads.describeForms(w.ai, { guides: ['aic.mindmap'] })).guides as Array<Record<string, any>>).find((g) => g.package === 'aic.mindmap')!;
  assert.equal(guide.dataNotice, undefined);
  assert.deepEqual(Object.keys(guide.data.exports.fields), ['title', 'color', 'side', 'stickers', 'links']);
  const [treeIn, listIn] = guide.data.imports;
  assert.deepEqual(Object.keys(treeIn.fields), ['title', 'color', 'side', 'stickers']);
  assert.equal(treeIn.fields.title.required, true);
  assert.deepEqual(treeIn.fields.side.values, ['left', 'right']);
  assert.deepEqual(Object.keys(treeIn.place), ['append', 'under', 'replace']);
  assert.equal(treeIn.place.under.at, 'required');
  assert.deepEqual(Object.keys(treeIn.extras), ['links']);
  assert.deepEqual(Object.keys(treeIn.options), ['keepStickers']);
  assert.deepEqual([Object.keys(listIn.fields), Object.keys(listIn.place)], [['title'], ['append', 'under']]);
  assert.match((runner.call(mindmap, 'describe', []) as { aiGuide: string }).aiGuide, /Moving data to and from other screens: export_data gives a tree/);
});

test('내보내기: 가운데 주제를 뿌리로 한 나무. 색과 쪽과 스티커는 있을 때만, 연결선은 두 끝이 든 것만, 재생 순서는 notIncluded 에 수로', async () => {
  const w = await setup([mindmap]);
  await sample(w);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  assert.deepEqual(out.counts, { items: 5, roots: 1, depth: 3, byDepth: [1, 2, 2] });
  const d = await w.data(out.data);
  assert.deepEqual(d.roots, [
    {
      id: 'n1',
      title: 'Launch',
      children: [
        { id: 'n2', title: 'Risks', color: 'red', side: 'left', children: [{ id: 'n4', title: 'Delay', stickers: ['memo1'], children: [] }] },
        { id: 'n3', title: 'Budget', side: 'right', children: [{ id: 'n5', title: 'Cost', children: [] }] },
      ],
    },
  ]);
  assert.deepEqual(d.links, [{ from: 'n4', to: 'n5', label: 'raises' }, { from: 'n2', to: 'n3', label: 'shares' }]);
  assert.deepEqual(d.notIncluded, [{ what: 'playback sequences', count: 1 }]);
});

test('형제의 차례: 앞으로 옮긴 노드는 내보낸 나무에서도 앞이다(아래 노드의 정렬은 이미 차례대로일 때만 건너뛴다)', async () => {
  const w = await setup([mindmap]);
  await w.add([
    { op: 'node.add', as: '$c', input: { title: 'C' } },
    { op: 'node.add', input: { parent: '$c', title: 'A', side: 'right' } },
    { op: 'node.add', input: { parent: '$c', title: 'B', side: 'right' } },
  ]);
  await w.add([{ op: 'node.move', input: { node: 'n3', parent: 'n1', after: null } }]);
  const d = await w.data((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.deepEqual((d.roots as Array<{ children: Array<{ title: string }> }>)[0].children.map((x) => x.title), ['B', 'A']);
});

test('내보내기의 범위: 고른 노드마다 그 아래 전부, 고른 노드 아래의 고른 노드는 바깥 것에 합친다. 선택은 payload 의 nodes 를 읽는다', async () => {
  const w = await setup([mindmap]);
  await sample(w);
  const nested = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['n4', 'n2'] } })).data);
  assert.deepEqual((nested.roots as Array<{ id: string }>).map((r) => r.id), ['n2']);
  assert.deepEqual(nested.links, []);
  assert.deepEqual(nested.notIncluded, [{ what: 'playback sequences', count: 1 }, { what: 'connecting lines with one end outside the exported nodes', count: 2 }]);
  // 그림을 읽는 차례로(n4 가 n5 앞이다), 두 끝이 든 연결선은 함께 간다
  const two = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['n5', 'n4'] } })).data);
  assert.deepEqual((two.roots as Array<{ id: string }>).map((r) => r.id), ['n4', 'n5']);
  assert.deepEqual(two.links, [{ from: 'n4', to: 'n5', label: 'raises' }]);
  // 연결선 id 는 노드가 아니다
  const bad = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['ln1'] } }), 'INVALID_INPUT');
  assert.match(bad.message, /ln1 is a link, not a node/);
  const sel = (await w.concepts.shareSelection(w.human, null, {
    base: await w.latest(),
    payload: { format: 'aic.mindmap/selection-1', rev: 'x', nodes: ['n3'], links: ['ln1'] },
    records: ['n3', 'ln1'],
    said: 'this branch',
  } as never)) as { selection: string };
  const bySel = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: sel.selection } })).data);
  assert.deepEqual((bySel.roots as Array<{ id: string; children: unknown[] }>).map((r) => [r.id, r.children.length]), [['n3', 1]]);
});

test('들이기: 빈 그림에는 하나뿐인 뿌리가 가운데 주제가 되고, 스티커는 keepStickers 없이 버린다. 미리보기는 아무것도 남기지 않는다', async () => {
  const w = await setup();
  await sample(w);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const before = await w.latest();
  const p = okOf(await w.preview(out.data, 'p2'));
  assert.deepEqual([p.create, p.change, p.remove], [{ node: 5, link: 2 }, {}, {}]);
  assert.equal(p.errors, undefined);
  assert.deepEqual(p.received, { fields: ['title', 'color', 'side', 'stickers'], extras: ['links'] });
  assert.deepEqual(p.dropped, [{ what: 'stickers', count: 1, note: 'Not attached. Give options.keepStickers to attach the memos again as stickers; ask the person first' }]);
  assert.match(p.summary, /^Imported 5 items into the mind map with the one root as the center topic: 5 new nodes, 2 connecting lines drawn or renamed\.$/);
  assert.equal(await w.latest(), before);
  await w.switchTo('p2');
  const done = await w.importReal(out.data);
  assert.deepEqual(done.ids, { n1: 'n6', n2: 'n7', n4: 'n8', n3: 'n9', n5: 'n10' });
  const nodes = Object.fromEntries((await w.records('p2', 'node')).map((x) => [x.id, [x.title, x.parent, x.side, x.color]]));
  assert.deepEqual(nodes, {
    n6: ['Launch', null, null, null],
    n7: ['Risks', 'n6', 'left', 'red'],
    n8: ['Delay', 'n7', null, null],
    n9: ['Budget', 'n6', 'right', null],
    n10: ['Cost', 'n9', null, null],
  });
  assert.deepEqual((await w.records('p2', 'link')).map((x) => [x.from, x.to, x.label]), [['n8', 'n10', 'raises'], ['n7', 'n9', 'shares']]);
  assert.deepEqual(await w.records('p2', 'sticker'), []);
});

test('다시 들이기: 같은 원본에서 다시 들이면 앞서 만든 노드를 고치고(이름, 색) 새 항목만 더한다. 연결선은 다시 긋지 않는다. keepStickers 는 메모를 붙인다', async () => {
  const w = await setup();
  await sample(w);
  await w.switchTo('p2');
  const first = await w.importReal((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  await w.switchTo('p1');
  await w.add([{ op: 'node.update', input: { node: 'n2', title: 'Risks v2', color: 'orange' } }, { op: 'node.add', input: { parent: 'n3', title: 'Hiring' } }]);
  await w.switchTo('p2');
  const again = await w.importReal((await w.ex.exportData(w.ai, { instance: 'p1' })).data, { options: { keepStickers: true } });
  // 앞서 들인 다섯은 같은 record 이고, 원본에 더한 Hiring(n11)만 새 노드다
  assert.deepEqual(again.ids, { ...first.ids, n11: 'n12' });
  assert.equal(again.newRecords, 'New records: n12(node), st2(sticker)');
  assert.deepEqual(again.dropped, []);
  const nodes = await w.records('p2', 'node');
  assert.equal(nodes.length, 6);
  assert.deepEqual(nodes.find((x) => x.id === 'n7')!.title, 'Risks v2');
  assert.deepEqual(nodes.find((x) => x.id === 'n7')!.color, 'orange');
  assert.deepEqual(nodes.find((x) => x.id === 'n12')!.parent, 'n9');
  assert.equal((await w.records('p2', 'link')).length, 2);
  assert.deepEqual((await w.records('p2', 'sticker')).map((x) => [x.memo, x.node]), [['memo1', 'n8']]);
  // 세 번째: 바뀐 것이 없으면 변경도 없다(같은 메모를 같은 노드에 다시 붙이지 않는다)
  const third = await w.preview((await w.ex.exportData(w.ai, { instance: 'p1' })).data, 'p2', { options: { keepStickers: true } });
  assert.deepEqual([third.create, third.change, third.remove], [{}, {}, {}]);
});

test('under 와 replace: under 는 at 의 노드 아래(쪽은 버린다), replace 는 가운데 주제와 그 이름을 두고 그 아래를 바꾼다. 앞서 들인 노드는 데이터의 자리로 옮긴다', async () => {
  const w = await setup();
  await sample(w);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  await w.add([
    { op: 'node.add', as: '$c', input: { title: 'Plan' } },
    { op: 'node.add', as: '$i', input: { parent: '$c', title: 'Ideas', side: 'right' } },
    { op: 'node.add', input: { parent: '$c', title: 'Old', side: 'left' } },
  ]);
  // n6 Plan, n7 Ideas, n8 Old. Risks 가지만 Ideas 아래로
  const under = await w.importReal(out.data, { select: { subtree: 'n2' }, place: { mode: 'under', at: 'n7' } });
  assert.deepEqual(under.ids, { n2: 'n9', n4: 'n10' });
  const risks = (await w.records('p2', 'node')).find((x) => x.id === 'n9')!;
  assert.deepEqual([risks.parent, risks.side, risks.color], ['n7', null, 'red']);
  // replace: Plan 과 그 이름은 남고 Ideas, Old 는 지워진다. 앞서 들인 Risks(n9)는 데이터의 뿌리 Launch 아래로 옮긴다
  const p = okOf(await w.preview(out.data, 'p2', { place: { mode: 'replace' } }));
  assert.deepEqual(p.onTarget.removed, 2);
  assert.equal(p.summary, 'Imported 5 items into the mind map under (n6) Plan: 3 new nodes, 2 nodes imported before kept and updated, 2 nodes removed, 2 connecting lines drawn or renamed.');
  const done = await w.importReal(out.data, { place: { mode: 'replace' } });
  assert.equal(done.ids.n2, 'n9');
  assert.equal(done.ids.n4, 'n10');
  const after = Object.fromEntries((await w.records('p2', 'node')).map((x) => [x.title, [x.id, x.parent, x.side]]));
  assert.deepEqual(Object.keys(after).sort(), ['Budget', 'Cost', 'Delay', 'Launch', 'Plan', 'Risks']);
  assert.deepEqual(after.Plan, ['n6', null, null]);
  assert.equal(after.Launch[1], 'n6');
  assert.ok(['left', 'right'].includes(after.Launch[2]), '가운데 바로 아래 가지는 쪽을 가진다');
  assert.deepEqual(after.Risks, ['n9', after.Launch[0], null]);
  // at 이 노드가 아니면 지시가 틀렸다고 받는 규정과 함께 거절한다
  const bad = await thrown(w.preview(out.data, 'p2', { place: { mode: 'under', at: 'ln1' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(bad.message, /place\.at must be a node id of this mind map; ln1 is not/);
});

test('목록 들이기와 다른 화면의 나무: 목록은 map 으로 name 을 title 로 바꿔 가운데 아래에 차례로, 빈 그림에는 받지 않는다. 트리의 나무는 칸이 같아 그대로 든다', async () => {
  const w = await setup([mindmap, list, tree]);
  await w.switchTo('p2');
  await w.add([{ op: 'node.add', input: { name: 'First', color: 'red' } }, { op: 'node.add', input: { name: 'Second' } }, { op: 'node.add', input: { name: 'Third' } }]);
  const listOut = await w.ex.exportData(w.ai, { instance: 'p2' });
  const empty = await thrown(w.preview(listOut.data, 'p1', { map: { name: 'title' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(empty.message, /The mind map is empty\. Write the center topic first/);
  // 받는 칸이 없으면(map 을 빼면) 코어가 data_not_accepted 로 거절한다
  await thrown(w.preview(listOut.data, 'p1'), 'INVALID_INPUT', 'data_not_accepted');
  await w.switchTo('p1');
  await w.add([{ op: 'node.add', input: { title: 'Center' } }]);
  const done = await w.importReal(listOut.data, { map: { name: 'title' } });
  // 받지 않는 칸(color)은 코어가 빼고 적는다
  assert.deepEqual(done.dropped.map((x: { what: string; count?: number }) => [x.what, x.count]), [['field color', 1]]);
  const kids = (await w.records('p1', 'node')).filter((x) => x.parent !== null).sort((a, b) => (a.order < b.order ? -1 : 1));
  assert.deepEqual(kids.map((x) => x.title), ['First', 'Second', 'Third']);
  // 트리(p3)의 나무: title 과 stickers 가 같은 이름이다. under 로 First 아래에
  await w.switchTo('p3');
  await w.add([{ op: 'node.add', as: '$r', input: { title: 'Tree root' } }, { op: 'node.add', input: { parent: '$r', title: 'Leaf' } }]);
  const treeOut = await w.ex.exportData(w.ai, { instance: 'p3' });
  await w.switchTo('p1');
  const first = kids[0].id as string;
  const t = await w.importReal(treeOut.data, { place: { mode: 'under', at: first } });
  assert.equal(Object.keys(t.ids).length, 2);
  const leaf = (await w.records('p1', 'node')).find((x) => x.title === 'Leaf')!;
  assert.equal((await w.records('p1', 'node')).find((x) => x.id === leaf.parent)!.title, 'Tree root');
});

// --- 실행기에 바로 부르는 시험(코어가 걸러 주지 않는 옆 칸과 상태에 따른 거절) ---

const snap = async (w: W): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const callImport = (s: StateSnapshot, data: Record<string, unknown>, instructions: Record<string, unknown> = {}, imported: Record<string, string> = {}) =>
  runner.call(mindmap, 'importData', [s, { data: { fields: {}, ...data } as ExchangeData, instructions }, { tempNames: [], stepIndex: 0, preview: true, imported }]) as Record<string, any>;

test('importData: 연결선은 두 끝이 이번이나 앞서 들인 노드일 때만, 틀린 것과 처리기가 거절한 것은 dropped 에 수로. 쪽은 가운데 바로 아래에만 쓴다', async () => {
  const w = await setup([mindmap]);
  await w.add([{ op: 'node.add', as: '$c', input: { title: 'Center' } }, { op: 'node.add', input: { parent: '$c', title: 'Earlier' } }]);
  const s = await snap(w);
  const roots = [{ id: 'a', title: 'A', side: 'left', children: [{ id: 'b', title: 'B', side: 'right' }] }];
  const links = [
    { from: 'a', to: 'b', label: 'ok' },
    { from: 'b', to: 'x9', label: 'away' },
    { from: 'b', to: 'old', label: 'to an earlier import' },
    { from: 'a', to: 'a', label: 'self' },
    { from: 'a' },
  ];
  const r = callImport(s, { shape: 'tree', roots, links }, {}, { old: 'n2' });
  assert.equal(r.error, undefined, r.summary);
  const nodes = r.changes.filter((c: any) => c.type === 'node');
  assert.deepEqual(nodes.map((c: any) => [c.after.title, c.after.side]), [['A', 'left'], ['B', null]]);
  assert.deepEqual(r.changes.filter((c: any) => c.type === 'link').map((c: any) => c.after.label), ['ok', 'to an earlier import']);
  assert.deepEqual(r.dropped, [
    { what: 'connecting lines', count: 1, note: 'An end is not in this import or an earlier import from the same screen' },
    { what: 'connecting lines', count: 2, note: 'Not drawn: A connecting line joins two different nodes' },
  ]);
  assert.deepEqual(r.ids, { a: nodes[0].id, b: nodes[1].id });
});

test('importData: 빈 그림에 뿌리가 여럿이면, 노드가 아닌 at 이면, 처리기가 이름을 거절하면 INVALID_INPUT 이다. 메모 id 가 아닌 스티커는 버린다', async () => {
  const w = await setup([mindmap]);
  const empty = await snap(w);
  const two = callImport(empty, { shape: 'tree', roots: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] });
  assert.equal(two.error, 'INVALID_INPUT');
  assert.match(two.summary, /the data has 2 roots/);
  await w.add([{ op: 'node.add', input: { title: 'Center' } }]);
  const s = await snap(w);
  assert.match(callImport(s, { shape: 'list', items: [{ id: 'a', title: 'A' }] }, { place: { mode: 'under', at: 'n9' } }).summary, /place\.at must be a node id/);
  const long = callImport(s, { shape: 'list', items: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B'.repeat(201) }] });
  assert.equal(long.error, 'INVALID_INPUT');
  assert.match(long.summary, /^Item b: A name can be up to 200 characters/);
  const st = callImport(s, { shape: 'tree', roots: [{ id: 'a', title: 'A', stickers: ['memo3', 'note7'] }] }, { options: { keepStickers: true } });
  assert.deepEqual(st.changes.filter((c: any) => c.type === 'sticker').map((c: any) => c.after.memo), ['memo3']);
  assert.deepEqual(st.dropped, [{ what: 'stickers', count: 1, note: 'Not memo ids of this work (such as memo3)' }]);
});

test('큰 들이기: 가운데 아래 1000 항목의 목록(가장 무거운 꼴)도 실행기의 기본 한도(10초, 256MB, 8MB) 안에서 들이고 validate 를 통과한다. 이미 1000 노드가 있는 그림에 1000 항목을 한 번 더 들여도 한도 안이다', async () => {
  const w = await setup([mindmap]);
  await w.add([{ op: 'node.add', input: { title: 'Center' } }]);
  const s = await snap(w);
  const items = Array.from({ length: 1000 }, (_, i) => ({ id: `i${i}`, title: `item ${i}` }));
  // 실행기의 기본 한도로 부른다(코어의 들이기와 같은 한도)
  const r = runner.call(mindmap, 'importData', [s, { data: { shape: 'list', fields: {}, items } as ExchangeData, instructions: {} }, { tempNames: [], stepIndex: 0, preview: false, imported: {} }]) as Record<string, any>;
  assert.equal(r.error, undefined, r.summary);
  assert.equal(r.changes.length, 1000);
  const records = { ...s.records };
  for (const c of r.changes) records[c.id] = { id: c.id, type: c.type, owner: 'p1', content: c.after };
  assert.deepEqual(runner.call(mindmap, 'validate', [{ records }, r.changes.map((c: { id: string }) => c.id)]), []);
  // 두 번째 부분: 임시 이름을 진짜 id 꼴로 바꾼 그림에 다시 1000 항목(노드를 더할 때마다 모든 record 를 훑으면 이 꼴이 한도를 넘었다)
  const real = (id: string) => (id.startsWith('$') ? `n${1000 + r.changes.findIndex((c: { id: string }) => c.id === id)}` : id);
  const full: StateSnapshot = { records: { ...s.records } };
  for (const c of r.changes) full.records[real(c.id)] = { id: real(c.id), type: c.type, owner: 'p1', content: { ...c.after, parent: real(c.after.parent) } };
  const more = runner.call(mindmap, 'importData', [full, { data: { shape: 'list', fields: {}, items } as ExchangeData, instructions: {} }, { tempNames: [], stepIndex: 0, preview: false, imported: {} }]) as Record<string, any>;
  assert.equal(more.error, undefined, more.summary);
  assert.equal(more.changes.length, 1000);
});

test('큰 들이기를 코어로: 1000 항목의 목록을 한 요청으로 들인다. 검사와 참조 색인의 extractRefs 를 플러그인마다 한 실행 문맥에서 부르므로(runner.callEach) record 마다 부르던 때(수십 초)보다 훨씬 빠르고, 색인은 record 마다 부른 것과 같다', async (t) => {
  const w = await setup([mindmap, list]);
  await w.switchTo('p2');
  for (let i = 0; i < 1000; i += 250) await w.add(Array.from({ length: 250 }, (_, k) => ({ op: 'node.add', input: { name: `item ${i + k}` } })));
  const listOut = await w.ex.exportData(w.ai, { instance: 'p2' });
  await w.switchTo('p1');
  await w.add([{ op: 'node.add', input: { title: 'Center' } }]);
  const t0 = performance.now();
  await w.importReal(listOut.data, { map: { name: 'title' } });
  const importMs = performance.now() - t0;
  const { view, stored } = await w.tx(async (tx) => {
    const v = await w.engine.history.view(tx, w.ai.participant);
    const ids = [...v.values()].filter((r) => r.owner === 'p1' && r.type === 'node' && (r.content as { parent: string | null }).parent !== null).map((r) => r.id);
    return { view: v, stored: await w.engine.refs.refsFromMany(tx, v, ids) };
  });
  const nodes = [...stored.keys()].map((id) => {
    const r = view.get(id)!;
    return { id: r.id, type: r.type, owner: r.owner, content: r.content };
  });
  assert.equal(nodes.length, 1000);
  // 실행기만 따로: 1000 노드를 한 실행 문맥에서 부른 시간과, 따로 부른 시간(50 개로 재어 1000 개로 늘린 값)
  const t1 = performance.now();
  const each = runner.callEach(mindmap, 'extractRefs', nodes.map((r): [StateSnapshot['records'][string]] => [r]));
  const eachMs = performance.now() - t1;
  const t2 = performance.now();
  const oneByOne = nodes.slice(0, 50).map((r) => runner.call(mindmap, 'extractRefs', [r]));
  const separateMs = ((performance.now() - t2) / 50) * 1000;
  t.diagnostic(`import of 1000 list items through the core: ${importMs.toFixed(0)} ms`);
  t.diagnostic(`extractRefs over 1000 mind map nodes: ${eachMs.toFixed(0)} ms in one context (callEach), about ${separateMs.toFixed(0)} ms as 1000 separate calls (measured over 50)`);
  assert.deepEqual(each.slice(0, 50), oneByOne);
  // 색인에 든 참조가 record 마다 부른 extractRefs 와 owner 참조를 합한 것과 같다(앞 50 개)
  const key = (refs: Array<{ from: string; to: string; kind: string; soft?: boolean }>) => refs.map((r) => `${r.from}>${r.to}:${r.kind}${r.soft ? '~' : ''}`).sort();
  nodes.slice(0, 50).forEach((r, i) => assert.deepEqual(key(stored.get(r.id)!), key([...oneByOne[i], { from: r.id, to: 'p1', kind: 'owner' }])));
  // 넉넉한 상한. record 마다 부르던 때는 들이기가 36초에서 64초, 1000 노드의 extractRefs 만 17초쯤이었다
  assert.ok(importMs < 10_000, `import took ${importMs.toFixed(0)} ms`);
  assert.ok(eachMs < 3_000, `callEach took ${eachMs.toFixed(0)} ms`);
});

/**
 * 조작을 하나씩 plan 에 보내 들이기의 stepper 처럼 상태에 얹는다. 실행기가 plan 에 넘기는 상태에는 들이기의 표(TYPED, KIDS)가 없으므로
 * 처리기는 모든 record 를 훑는 길로 돈다. 들이기의 변경이 이것과 같으면 표를 쓰는 길이 훑는 길과 같은 결과를 낸다.
 */
function stepByStep(s: StateSnapshot, ops: Array<{ op: string; input: Record<string, unknown> }>): unknown[] {
  const records = { ...s.records };
  const changes: unknown[] = [];
  ops.forEach((o, i) => {
    const out = runner.call(mindmap, 'plan', [{ records }, o, { tempNames: [], stepIndex: i }]) as Record<string, any>;
    assert.equal(out.error, undefined, `${o.op}: ${out.summary}`);
    for (const c of out.changes) {
      if (c.after === null) delete records[c.id];
      else records[c.id] = { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
    }
    changes.push(...out.changes);
  });
  return changes;
}

test('들이기의 표: 들이기의 변경은 같은 조작을 하나씩 plan 에 보낸 것과 같다(나무의 append 와 쪽과 색과 스티커, 앞서 들인 노드를 옮기는 replace 와 연결선)', async () => {
  const w = await setup([mindmap]);
  await w.add([
    { op: 'node.add', as: '$c', input: { title: 'Center' } },
    { op: 'node.add', as: '$a', input: { parent: '$c', title: 'A', side: 'left' } },
    { op: 'node.add', as: '$b', input: { parent: '$c', title: 'B' } },
    { op: 'node.add', as: '$cc', input: { parent: '$c', title: 'C' } },
    { op: 'node.add', as: '$a1', input: { parent: '$a', title: 'A1' } },
    { op: 'node.add', as: '$a2', input: { parent: '$a', title: 'A2' } },
    { op: 'link.add', input: { from: '$a1', to: '$a', label: 'x' } },
    { op: 'link.add', input: { from: '$cc', to: '$b', label: 'y' } },
    { op: 'link.add', input: { from: '$a2', to: '$b', label: 'z' } },
  ]);
  const s = await snap(w);
  const id = (title: string) => Object.values(s.records).find((r) => r.type === 'node' && (r.content as { title: string }).title === title)!.id;
  const lineOf = (a: string, b: string) => Object.values(s.records).find((r) => r.type === 'link' && (r.content as { from: string }).from === a && (r.content as { to: string }).to === b)!.id;
  const center = id('Center');

  // 1. append: 쪽(가운데 바로 아래에만 쓴다), 색, 같은 메모 두 번(한 번만 붙는다)
  const roots = Array.from({ length: 8 }, (_, b) => ({
    id: `b${b}`,
    title: `B ${b}`,
    ...(b % 5 === 0 ? { side: 'left' } : {}),
    ...(b % 4 === 1 ? { color: 'blue' } : {}),
    ...(b === 3 ? { stickers: ['memo1', 'memo1'] } : {}),
    children: Array.from({ length: 4 }, (_, i) => ({
      id: `b${b}.${i}`,
      title: `B ${b}.${i}`,
      ...(i === 1 ? { side: 'left', color: 'green' } : {}),
      ...(i === 2 ? { children: [{ id: `b${b}.${i}.k`, title: `K ${b}` }] } : {}),
    })),
  }));
  const ops: Array<{ op: string; input: Record<string, unknown> }> = [];
  const made: Record<string, string> = {};
  const walk = (list: any[], parent: string) => {
    for (const x of list) {
      made[x.id] = `$~${ops.length}.0`;
      ops.push({ op: 'node.add', input: { parent, title: x.title, ...(x.color ? { color: x.color } : {}), ...(parent === center && x.side ? { side: x.side } : {}) } });
      walk(x.children ?? [], made[x.id]);
    }
  };
  walk(roots, center);
  ops.push({ op: 'sticker.add', input: { memo: 'memo1', node: made.b3 } });
  const r = callImport(s, { shape: 'tree', roots }, { options: { keepStickers: true } });
  assert.equal(r.error, undefined, r.summary);
  assert.deepEqual(r.changes, stepByStep(s, ops));
  assert.ok(r.changes.some((c: any) => c.after?.side === 'left') && r.changes.some((c: any) => c.after?.side === 'right'));

  // 2. replace: A2 와 B 는 앞서 들인 노드. 남길 것을 품지 않은 A1, C 를 먼저 지우고(닿은 연결선도), A2 를 가운데 아래로 옮기고, 끝에 A 를 지운다.
  // A2 와 B 사이의 선은 이름만 고치고, 새 노드와 B 사이에 선을 긋는다
  const data = {
    shape: 'tree',
    roots: [{ id: 'k1', title: 'A2', children: [{ id: 'new1', title: 'New 1' }] }, { id: 'new2', title: 'New 2', side: 'left' }, { id: 'k2', title: 'B renamed' }],
    links: [{ from: 'k1', to: 'k2', label: 'renamed' }, { from: 'new1', to: 'k2', label: 'L' }],
  };
  const r2 = callImport(s, data, { place: { mode: 'replace' } }, { k1: id('A2'), k2: id('B') });
  assert.equal(r2.error, undefined, r2.summary);
  const ops2 = [
    { op: 'node.remove', input: { node: id('A1') } },
    { op: 'node.remove', input: { node: id('C') } },
    { op: 'node.move', input: { node: id('A2'), parent: center } },
    { op: 'node.add', input: { parent: id('A2'), title: 'New 1' } },
    { op: 'node.add', input: { parent: center, title: 'New 2', side: 'left' } },
    { op: 'node.update', input: { node: id('B'), title: 'B renamed' } },
    { op: 'node.move', input: { node: id('B'), parent: center } },
    { op: 'node.remove', input: { node: id('A') } },
    { op: 'link.update', input: { link: lineOf(id('A2'), id('B')), label: 'renamed' } },
    { op: 'link.add', input: { from: '$~3.0', to: id('B'), label: 'L' } },
  ];
  assert.deepEqual(r2.changes, stepByStep(s, ops2));
  // A1 과 A 사이의 선은 A1 을 지울 때 한 번만 지운다
  assert.equal(r2.changes.filter((c: any) => c.id === lineOf(id('A1'), id('A'))).length, 1);
});
