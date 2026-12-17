// 순서도의 넘기기(plugin-guide 3.12절, draft_plugin_exchange.md). 내보내기의 그래프와 범위, 들이기의 세 모양(graph, list, tree)과 넣는 방법
// (append, replace), 방향, 다시 들이기와 나눠 들이기(ctx.imported), 버린 것(dropped)을 실제 코어 엔진과 넘기기(Exchanges)로 본다. 실제 들이기는
// 코어가 validate 를 돌린 뒤 revision 하나로 남기므로, ok 이면 검사를 통과한 것이다. 처리기의 거절과 한도는 실행기에 바로 불러 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExchangeData, StateSnapshot } from '@aic/plugin-sdk';
import { Exchanges, pluginSnapshot, Switches, type AicError, type LoadedPlugin } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { exchangePlugin } from '../../../tests/fixtures/exchange-fixture.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { mindmap } from '../../plugin-mindmap/src/load.ts';
import { flowchart } from './load.ts';

const list = exchangePlugin('list');
let n = 0;
const rid = () => `fc-x-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };

/** 작업 하나. 첫 플러그인이 p1(편집 인스턴스)이고 나머지를 차례로 p2, p3 으로 더한다. */
async function setup(plugins: LoadedPlugin[] = [flowchart, flowchart]) {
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
    return [...view.values()]
      .filter((r) => r.owner === instance && r.type === type)
      .sort((a, b) => Number(a.id.replace(/\D/g, '')) - Number(b.id.replace(/\D/g, '')))
      .map((r) => ({ id: r.id, ...(r.content as Record<string, unknown>) }) as Record<string, any>);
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

/** p1 의 순서도. n1 시작, n2 입력, n3 판단, n4 처리, n5 글 없는 연결점, n6 끝과 화살표 e1~e6. 제목과 방향 LR. */
async function sample(w: W) {
  await w.add([
    { op: 'node.add', as: '$s', input: { kind: 'start', label: 'Start' } },
    { op: 'node.add', as: '$a', input: { kind: 'io', label: 'Enter email' } },
    { op: 'node.add', as: '$d', input: { kind: 'decision', label: 'Account exists?' } },
    { op: 'node.add', as: '$o', input: { label: 'Send link' } },
    { op: 'node.add', as: '$c', input: { kind: 'connector', label: '' } },
    { op: 'node.add', as: '$e', input: { kind: 'end', label: 'Done' } },
    { op: 'edge.add', input: { from: '$s', to: '$a' } },
    { op: 'edge.add', input: { from: '$a', to: '$d' } },
    { op: 'edge.add', input: { from: '$d', to: '$o', label: 'yes' } },
    { op: 'edge.add', input: { from: '$d', to: '$c', label: 'no', line: 'dotted' } },
    { op: 'edge.add', input: { from: '$c', to: '$e' } },
    { op: 'edge.add', input: { from: '$o', to: '$e', line: 'thick' } },
    { op: 'chart.update', input: { title: 'Reset', direction: 'LR' } },
  ]);
}

test('describe().data: 내보내기는 graph, 들이기는 graph, list, tree 이고 코어가 선언을 그대로 받는다(dataNotice 없음)', async () => {
  const w = await setup([flowchart]);
  const d = await w.reads.describeDocument(w.ai);
  const row = d.instances.find((i) => i.id === 'p1') as unknown as Record<string, unknown>;
  assert.deepEqual([row.exports, row.imports], ['graph', ['graph', 'list', 'tree']]);
  // 선언은 기본 describe_document 에 싣지 않고 guides: [패키지] 로 받는 전체 사용법에 있다(rawdev 2026-12-10)
  assert.equal((d.guides as Array<Record<string, any>>).find((g) => g.package === 'aic.flowchart')!.data, undefined);
  const guide = ((await w.reads.describeForms(w.ai, { guides: ['aic.flowchart'] })).guides as Array<Record<string, any>>).find((g) => g.package === 'aic.flowchart')!;
  assert.equal(guide.dataNotice, undefined);
  assert.deepEqual(Object.keys(guide.data.exports.fields), ['label', 'kind', 'line', 'stickers', 'direction']);
  const [graphIn, listIn, treeIn] = guide.data.imports;
  // 그래프의 label 은 꼭 있지 않아도 된다(글 없는 상자). 목록과 나무는 꼭 있어야 한다
  assert.deepEqual([graphIn.fields.label.required, listIn.fields.label.required, treeIn.fields.label.required], [undefined, true, true]);
  assert.equal(graphIn.fields.kind.values, undefined);
  assert.deepEqual(graphIn.edgeFields.line.values, ['solid', 'dotted', 'thick']);
  assert.deepEqual(Object.keys(graphIn.extras), ['direction']);
  for (const im of [graphIn, listIn, treeIn]) assert.deepEqual(Object.keys(im.place), ['append', 'replace']);
  assert.match((runner.call(flowchart, 'describe', []) as { aiGuide: string }).aiGuide, /Moving data to and from other screens: export_data gives a graph/);
});

test('내보내기: 노드(label, kind)와 화살표(label, line), 옆의 direction. key 는 넘기지 않고 빈 글은 뺀다. 범위의 화살표 id 는 두 끝이다', async () => {
  const w = await setup([flowchart]);
  await sample(w);
  const whole = await w.data((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.deepEqual(whole.nodes, [
    { id: 'n1', label: 'Start', kind: 'start' },
    { id: 'n2', label: 'Enter email', kind: 'io' },
    { id: 'n3', label: 'Account exists?', kind: 'decision' },
    { id: 'n4', label: 'Send link', kind: 'process' },
    { id: 'n5', kind: 'connector' },
    { id: 'n6', label: 'Done', kind: 'end' },
  ]);
  assert.deepEqual((whole.edges as Array<Record<string, unknown>>).map((e) => [e.id, e.from, e.to, e.label ?? null, e.line]), [
    ['e1', 'n1', 'n2', null, 'solid'],
    ['e2', 'n2', 'n3', null, 'solid'],
    ['e3', 'n3', 'n4', 'yes', 'solid'],
    ['e4', 'n3', 'n5', 'no', 'dotted'],
    ['e5', 'n5', 'n6', null, 'solid'],
    ['e6', 'n4', 'n6', null, 'thick'],
  ]);
  assert.equal(whole.direction, 'LR');
  assert.deepEqual(whole.notIncluded, [{ what: 'chart title' }]);
  const part = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['n3', 'e5'] } })).data);
  assert.deepEqual([(part.nodes as Array<{ id: string }>).map((x) => x.id), (part.edges as Array<{ id: string }>).map((x) => x.id)], [['n3', 'n5', 'n6'], ['e4', 'e5']]);
  assert.deepEqual(part.notIncluded, [{ what: 'chart title' }, { what: 'edges with one end outside the exported nodes', count: 3 }]);
  const sel = (await w.concepts.shareSelection(w.human, null, {
    base: await w.latest(),
    payload: { format: 'aic.flowchart/selection-1', rev: 'x', nodes: ['n1'], edges: ['e1'] },
    records: ['n1', 'e1'],
    said: 'the start',
  } as never)) as { selection: string };
  const bySel = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: sel.selection } })).data);
  assert.deepEqual([(bySel.nodes as Array<{ id: string }>).map((x) => x.id), (bySel.edges as Array<{ id: string }>).map((x) => x.id)], [['n1', 'n2'], ['e1']]);
  const bad = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['chart1'] } }), 'INVALID_INPUT');
  assert.match(bad.message, /chart1 is a chart\. Give node ids or edge ids/);
});

test('그래프 들이기: append 는 더하고 방향은 바꾸지 않는다(dropped 에 적는다). 새 상자의 key 는 그 id 다. replace 는 방향을 쓰고 데이터에 없는 것을 지운다', async () => {
  const w = await setup();
  await sample(w);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const p = okOf(await w.preview(out.data, 'p2'));
  assert.deepEqual([p.create, p.change, p.remove, p.errors], [{ node: 6, edge: 6 }, {}, {}, undefined]);
  assert.deepEqual(p.dropped, [{ what: 'direction', note: 'LR is applied only with place replace; the chart keeps TB' }]);
  assert.equal(p.summary, 'Imported 6 nodes and 6 edges into the flowchart (append): 6 new nodes, 6 new edges.');
  await w.switchTo('p2');
  await w.add([{ op: 'node.add', input: { label: 'Old step' } }]);
  const done = await w.importReal(out.data);
  assert.deepEqual(done.ids, { n1: 'n8', n2: 'n9', n3: 'n10', n4: 'n11', n5: 'n12', n6: 'n13', e1: 'e7', e2: 'e8', e3: 'e9', e4: 'e10', e5: 'e11', e6: 'e12' });
  const nodes = await w.records('p2', 'node');
  assert.deepEqual(nodes.map((x) => [x.id, x.key, x.kind, x.label]), [
    ['n7', 'n7', 'process', 'Old step'],
    ['n8', 'n8', 'start', 'Start'],
    ['n9', 'n9', 'io', 'Enter email'],
    ['n10', 'n10', 'decision', 'Account exists?'],
    ['n11', 'n11', 'process', 'Send link'],
    ['n12', 'n12', 'connector', ''],
    ['n13', 'n13', 'end', 'Done'],
  ]);
  assert.deepEqual((await w.records('p2', 'edge')).map((x) => [x.from, x.to, x.label, x.line]), [
    ['n8', 'n9', '', 'solid'],
    ['n9', 'n10', '', 'solid'],
    ['n10', 'n11', 'yes', 'solid'],
    ['n10', 'n12', 'no', 'dotted'],
    ['n12', 'n13', '', 'solid'],
    ['n11', 'n13', '', 'thick'],
  ]);
  assert.equal((await w.records('p2', 'chart'))[0].direction, 'TB');
  // 원본을 고친 뒤 replace 로 다시 들인다: 앞서 들인 상자와 화살표는 같은 id 로 고치고, Old step 은 지우고, 방향은 LR 이 된다
  await w.switchTo('p1');
  await w.add([{ op: 'edge.update', input: { edge: 'e3', label: 'found' } }, { op: 'node.remove', input: { node: 'n5' } }, { op: 'edge.add', input: { from: 'n3', to: 'n6', label: 'no' } }]);
  await w.switchTo('p2');
  const again = await w.importReal((await w.ex.exportData(w.ai, { instance: 'p1' })).data, { place: { mode: 'replace' } });
  assert.deepEqual(again.dropped, []);
  assert.equal(again.ids.e3, 'e9');
  assert.equal(again.ids.n6, 'n13');
  assert.deepEqual((await w.records('p2', 'node')).map((x) => x.id), ['n8', 'n9', 'n10', 'n11', 'n13']);
  const edges = await w.records('p2', 'edge');
  assert.deepEqual(edges.map((x) => [x.id, x.from, x.to, x.label]), [
    ['e7', 'n8', 'n9', ''],
    ['e8', 'n9', 'n10', ''],
    ['e9', 'n10', 'n11', 'found'],
    ['e12', 'n11', 'n13', ''],
    [again.ids.e13, 'n10', 'n13', 'no'],
  ]);
  assert.equal((await w.records('p2', 'chart'))[0].direction, 'LR');
  assert.equal((await w.records('p2', 'chart'))[0].title, '', '제목은 넘기지 않는다');
});

test('나눠 들이기: 뒤 부분의 화살표는 ctx.imported 로 앞 부분의 상자를 가리킨다', async () => {
  const w = await setup();
  await sample(w);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  const one = await w.importReal(out.data, { select: { nodes: ['n1', 'n2', 'n3'] } });
  assert.deepEqual(Object.keys(one.ids), ['n1', 'n2', 'n3', 'e1', 'e2']);
  const two = await w.importReal(out.data, { select: { nodes: ['n4', 'n5', 'n6'] } });
  const edges = await w.records('p2', 'edge');
  // e3(n3 -> n4)와 e4(n3 -> n5)가 앞 부분의 판단 상자에서 나온다
  const fromDecision = edges.filter((x) => x.from === one.ids.n3).map((x) => [x.to, x.label]);
  assert.deepEqual(fromDecision, [[two.ids.n4, 'yes'], [two.ids.n5, 'no']]);
  assert.equal(edges.length, 6);
});

test('목록과 나무 들이기: 목록은 차례로 잇고 다시 들이면 같은 상자와 화살표다. 마인드맵의 나무는 map 으로 title 을 label 로 바꿔 부모에서 아이로 잇는다', async () => {
  const w = await setup([flowchart, list, mindmap]);
  await w.switchTo('p2');
  await w.add([{ op: 'node.add', input: { name: 'Plan', color: 'red' } }, { op: 'node.add', input: { name: 'Build' } }, { op: 'node.add', input: { name: 'Ship' } }]);
  const listOut = await w.ex.exportData(w.ai, { instance: 'p2' });
  await w.switchTo('p3');
  await w.add([
    { op: 'node.add', as: '$c', input: { title: 'Goal' } },
    { op: 'node.add', as: '$a', input: { parent: '$c', title: 'Way A', color: 'blue' } },
    { op: 'node.add', input: { parent: '$c', title: 'Way B' } },
    { op: 'node.add', input: { parent: '$a', title: 'Step A1' } },
  ]);
  const mapOut = await w.ex.exportData(w.ai, { instance: 'p3' });
  // 받는 칸이 없으면(map 을 빼면) 코어가 거절한다
  await thrown(w.preview(listOut.data, 'p1'), 'INVALID_INPUT', 'data_not_accepted');
  await w.switchTo('p1');
  const l = await w.importReal(listOut.data, { map: { name: 'label' } });
  assert.deepEqual(l.dropped.map((x: { what: string; count?: number }) => [x.what, x.count]), [['field color', 1]]);
  const boxes = await w.records('p1', 'node');
  assert.deepEqual(boxes.map((x) => [x.label, x.kind]), [['Plan', 'process'], ['Build', 'process'], ['Ship', 'process']]);
  const label = (id: string) => boxes.find((x) => x.id === id)!.label;
  assert.deepEqual((await w.records('p1', 'edge')).map((x) => `${label(x.from)}>${label(x.to)}`), ['Plan>Build', 'Build>Ship']);
  // 다시 들여도 상자와 화살표가 늘지 않는다
  const again = await w.importReal(listOut.data, { map: { name: 'label' } });
  assert.deepEqual(again.ids, l.ids);
  assert.equal(again.newRecords, 'New records: none');
  assert.equal((await w.records('p1', 'edge')).length, 2);
  // 마인드맵의 나무: 색, 쪽과 연결선은 코어가 뺀다. replace 라 목록의 상자는 지운다
  const t = await w.importReal(mapOut.data, { map: { title: 'label' }, place: { mode: 'replace' } });
  assert.deepEqual(t.dropped.map((x: { what: string }) => x.what), ['field color', 'field side']);
  const now = await w.records('p1', 'node');
  const named = (id: string) => now.find((x) => x.id === id)!.label;
  assert.deepEqual(now.map((x) => x.label), ['Goal', 'Way A', 'Step A1', 'Way B']);
  assert.deepEqual((await w.records('p1', 'edge')).map((x) => `${named(x.from)}>${named(x.to)}`), ['Goal>Way A', 'Goal>Way B', 'Way A>Step A1']);
});

test('스티커: 내보내기의 노드는 stickers(메모 id)를 싣고, 들이기는 keepStickers 일 때만 붙이며 아니면 dropped 에 적는다. 다시 들여도 같은 메모를 두 번 붙이지 않는다', async () => {
  const w = await setup();
  await sample(w);
  const made = await w.add([
    { op: 'core.memo.add', as: '$a', input: { text: 'Who answers the email?' } },
    { op: 'core.memo.add', as: '$b', input: { text: 'Check the limit' } },
    { op: 'sticker.add', input: { memo: '$a', node: 'n3' } },
    { op: 'sticker.add', input: { memo: '$b', node: 'n3' } },
    { op: 'sticker.add', input: { memo: '$b', node: 'n4' } },
    { op: 'sticker.add', input: { memo: '$a', node: 'n5' } },
  ]);
  const [a, b] = [made.ids.$a, made.ids.$b];
  // 지워진 상자의 스티커는 넘기지 않고 notIncluded 에 적는다
  await w.add([{ op: 'node.remove', input: { node: 'n5' } }]);
  const whole = await w.data((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.deepEqual((whole.nodes as Array<{ id: string; stickers?: string[] }>).map((x) => [x.id, x.stickers ?? null]), [['n1', null], ['n2', null], ['n3', [a, b]], ['n4', [b]], ['n6', null]]);
  assert.deepEqual(whole.notIncluded, [{ what: 'chart title' }, { what: 'stickers left on deleted boxes', count: 1 }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const p = okOf(await w.preview(out.data, 'p2'));
  assert.deepEqual(p.dropped, [
    { what: 'direction', note: 'LR is applied only with place replace; the chart keeps TB' },
    { what: 'stickers', count: 3, note: 'Not attached. Give options.keepStickers to attach the memos again as stickers; ask the person first' },
  ]);
  assert.equal(p.create.sticker, undefined);
  await w.switchTo('p2');
  const done = await w.importReal(out.data, { options: { keepStickers: true } });
  assert.deepEqual(done.dropped, [{ what: 'direction', note: 'LR is applied only with place replace; the chart keeps TB' }]);
  assert.match(done.summary, /, 3 stickers attached/);
  assert.deepEqual((await w.records('p2', 'sticker')).map((x) => [x.memo, x.node]), [[a, done.ids.n3], [b, done.ids.n3], [b, done.ids.n4]]);
  // 같은 원본에서 다시 들이면 앞서 붙인 메모를 다시 붙이지 않는다
  const again = await w.preview((await w.ex.exportData(w.ai, { instance: 'p1' })).data, 'p2', { options: { keepStickers: true } });
  assert.deepEqual([again.create, again.change, again.remove], [{}, {}, {}]);
});

test('스티커: 마인드맵의 나무가 싣고 온 스티커도 keepStickers 로 상자에 붙는다. replace 로 스티커가 있는 상자를 지우면 요약이 남은 수를 알린다', async () => {
  const w = await setup([flowchart, mindmap]);
  await w.add([
    { op: 'node.add', as: '$s', input: { label: 'Old step' } },
    { op: 'core.memo.add', as: '$o', input: { text: 'Old note' } },
    { op: 'sticker.add', input: { memo: '$o', node: '$s' } },
  ]);
  await w.switchTo('p2');
  const m = await w.add([
    { op: 'node.add', as: '$c', input: { title: 'Goal' } },
    { op: 'node.add', as: '$a', input: { parent: '$c', title: 'Way A' } },
    { op: 'core.memo.add', as: '$n', input: { text: 'Is Way A cheaper?' } },
    { op: 'sticker.add', input: { memo: '$n', node: '$a' } },
  ]);
  const mapOut = await w.ex.exportData(w.ai, { instance: 'p2' });
  await w.switchTo('p1');
  const t = await w.importReal(mapOut.data, { map: { title: 'label' }, place: { mode: 'replace' }, options: { keepStickers: true } });
  assert.match(t.summary, /1 sticker attached, 1 sticker remains on deleted boxes; move it with sticker\.attach or ask the person/);
  const stickers = await w.records('p1', 'sticker');
  assert.deepEqual(stickers.map((x) => [x.memo, x.node]), [['memo1', 'n1'], [m.ids.$n, t.ids[m.ids.$a]]]);
});

// --- 실행기에 바로 부르는 시험 ---

const snap = async (w: W): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const callImport = (s: StateSnapshot, data: Record<string, unknown>, instructions: Record<string, unknown> = {}, imported: Record<string, string> = {}) =>
  runner.call(flowchart, 'importData', [s, { data: { fields: {}, ...data } as ExchangeData, instructions }, { tempNames: [], stepIndex: 0, preview: false, imported }]) as Record<string, any>;

test('importData: 처리기의 거절(글의 길이, 종류, 상자 300 개)은 항목 id 를 붙여 INVALID_INPUT 이다. 끝을 찾지 못한 화살표와 틀린 방향은 dropped 에 적는다', async () => {
  const w = await setup([flowchart]);
  const s = await snap(w);
  const long = callImport(s, { shape: 'list', items: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B'.repeat(501) }] });
  assert.deepEqual([long.error, long.summary], ['INVALID_INPUT', 'Item b: The text in a box can be up to 500 characters. Split the step into several nodes']);
  const kind = callImport(s, { shape: 'list', items: [{ id: 'a', label: 'A', kind: 'Not A Kind!' }] });
  assert.match(kind.summary, /^Item a: The kind must be a short name/);
  const many = callImport(s, { shape: 'list', items: Array.from({ length: 301 }, (_, i) => ({ id: `i${i}`, label: `step ${i}` })) });
  assert.deepEqual([many.error, many.summary], ['INVALID_INPUT', 'Item i300: A flowchart can hold up to 300 nodes']);
  const g = callImport(s, {
    shape: 'graph',
    nodes: [{ id: 'a', label: 'A', kind: 'begin' }, { id: 'b' }],
    edges: [{ id: 'x', from: 'a', to: 'b', line: 'dotted' }, { id: 'y', from: 'b', to: 'gone' }],
    direction: 'sideways',
  }, { place: { mode: 'replace' } });
  assert.equal(g.error, undefined, g.summary);
  assert.deepEqual(g.changes.filter((c: any) => c.type === 'node').map((c: any) => [c.after.kind, c.after.label]), [['start', 'A'], ['process', '']]);
  assert.deepEqual(g.dropped, [
    { what: 'edges', count: 1, note: 'An end is not in this import or an earlier import from the same screen' },
    { what: 'direction', note: 'Not TB, BT, LR or RL; the chart keeps TB' },
  ]);
  assert.deepEqual(Object.keys(g.ids), ['a', 'b', 'x']);
});

test('큰 들이기: 상자 300 개와 화살표 299 개(순서도의 한도)의 목록도 실행기의 기본 한도(10초, 256MB, 8MB) 안에서 들이고 validate 를 통과한다', async () => {
  const w = await setup([flowchart]);
  const s = await snap(w);
  const r = callImport(s, { shape: 'list', items: Array.from({ length: 300 }, (_, i) => ({ id: `i${i}`, label: `step ${i}` })) });
  assert.equal(r.error, undefined, r.summary);
  assert.equal(r.changes.length, 599);
  // 코어의 assignIds 처럼 임시 이름을 진짜 id 꼴로 바꾸고, 내용에서 임시 이름과 똑같은 글(새 상자의 key, 화살표의 끝)도 바꾼다
  const temp = new Map<string, string>();
  for (const c of r.changes) temp.set(c.id, `${c.prefix}${temp.size + 100}`);
  const swap = (v: unknown): unknown => (typeof v === 'string' ? temp.get(v) ?? v : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)])) : v);
  const records = { ...s.records };
  for (const c of r.changes) records[temp.get(c.id)!] = { id: temp.get(c.id)!, type: c.type, owner: 'p1', content: swap(c.after) };
  assert.equal((records.n100.content as { key: string }).key, 'n100');
  assert.deepEqual(runner.call(flowchart, 'validate', [{ records }, [...temp.values()]]), []);
});
