// 화면 사이에 데이터를 넘기는 두 단계(draft_plugin_exchange.md). 엔진과 넘기기(Exchanges)만으로 내보내기의 설명, 범위, 사람의 화면과 같은 상태,
// 그림, 데이터 파일의 지우기, 지시의 검사, 미리보기, 실제 들이기와 되돌리기, 대상의 규정에 맞지 않는 데이터, 나눠 들이기와 다시 들이기, 실행기의 한도,
// 그림의 작업 파일 규칙, 바깥 표시와 바깥으로 나가는 문, AI 가 쓴 데이터(data_json, data_file)를 본다. 원본은 p1(처음 편집 인스턴스)에 쓰고, 실제 들이기 앞에 사람이 대상 화면으로 옮긴다.
// MCP 와 원격 참여자, 응답의 경로는 tests/e2e/exchange.test.ts 가 본다. select 로 자르는 규칙과 map, drop 으로 바꾸고 규정과 견주는 규칙 하나하나는
// packages/core/src/exchange/shapes.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExchangeState, Exchanges, fixedConnections, Switches, type AicError, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { ConceptScreens } from '../../packages/core/src/concept/concept.ts';
import { REMOTE_FOLDER_MISSING_TEXT } from '../../packages/core/src/auth/participants.ts';
import { DATA_JSON_MAX_BYTES } from '../../packages/core/src/exchange/exchange.ts';
import { WorkFiles } from '../../packages/core/src/files/files.ts';
import { WorkFolders } from '../../packages/core/src/files/folder.ts';
import { screenRelayMarks } from '../../packages/core/src/link/relay-marks.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { exchangePlugin } from '../fixtures/exchange-fixture.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';
import { decodePng } from '../fixtures/png-decode.ts';
import { revisionSeq } from '@aic/protocol';
import { screenChanges } from '../../packages/core/src/turns/joint.ts';
import { fail, ok, runner, story, world } from './helpers.ts';

const tree = exchangePlugin('tree');
const graph = exchangePlugin('graph');
const list = exchangePlugin('list');
const table = exchangePlugin('table');
const RELAY = { name: 'Company DB', kind: 'relay', account: 'none', install: true, relay: { connection: 'company-db', actions: ['read_view'] } };
const MCP_DOOR = { name: 'Vendor', kind: 'mcp', account: 'free', install: false };
/** 중개기 항목과 MCP 항목을 밝힌 나무 패키지(바깥 표시와 바깥으로 나가는 문의 시험). */
const relayTree = exchangePlugin('tree', { id: 'aic.ex-relay', manifest: { requires: { os: 'any', external: [RELAY, MCP_DOOR] } } as never });

let n = 0;
const rid = () => `x-${(n += 1)}`;
test.after(() => stopPngRenderer());

type Step = { op: string; as?: string; input?: Record<string, unknown> };

/** 작업 하나. 첫 플러그인이 p1(편집 인스턴스)이고 나머지를 차례로 p2, p3 으로 더한다. */
async function setup(plugins: LoadedPlugin[] = [tree, tree], state?: ExchangeState) {
  const w = await world(undefined, plugins);
  for (const p of plugins.slice(1)) ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: p.manifest.id }));
  if (state) w.engine.exchange = state;
  const concepts = new ConceptScreens(w.engine, w.reads);
  const ex = new Exchanges(w.engine, w.reads, concepts, new WorkFiles(w.engine, w.reads));
  /** 편집 인스턴스에 조작을 보낸다. */
  const add = async (steps: Step[], who: typeof w.ai | typeof w.human = w.ai, extra: object = {}) => ok(await w.apply(who, await w.latest(), steps, extra));
  /** 사람이 화면에서 그 화면으로 바로 옮긴다(mode direct). */
  const switchTo = async (to: string) => {
    const r = await new Switches(w.engine).propose(w.human, { requestId: rid(), base: await w.latest(), to });
    assert.equal(r.ok && (r as { switched?: boolean }).switched, true, JSON.stringify(r));
  };
  /** AI 의 상태에서 그 화면의 노드. */
  const nodes = async (instance: string) => {
    const view = await w.tx((t) => w.engine.history.view(t, w.ai.participant));
    return [...view.values()].filter((r) => r.owner === instance && r.type === 'node').map((r) => ({ id: r.id, ...(r.content as Record<string, unknown>) }) as Record<string, any>);
  };
  /** 실제 들이기(편집 인스턴스로). */
  const importReal = async (data: string, instructions?: Record<string, unknown>, extra: object = {}) =>
    ex.importData(w.ai, { data, requestId: rid(), base: await w.latest(), ...(instructions ? { instructions } : {}), ...extra });
  return { ...w, ex, concepts, add, switchTo, nodes, importReal };
}

type World = Awaited<ReturnType<typeof setup>>;

/** p1 의 노드 여섯(가운데 아래 셋, 첫 가지 아래 둘)과 선 하나. 노드 id 는 n1 부터다. */
const SAMPLE: Step[] = [
  { op: 'node.add', as: '$c', input: { name: 'Launch' } },
  { op: 'node.add', as: '$a', input: { name: 'Risks', parent: '$c', color: 'red' } },
  { op: 'node.add', as: '$b', input: { name: 'Budget', parent: '$c' } },
  { op: 'node.add', as: '$d', input: { name: 'People', parent: '$c' } },
  { op: 'node.add', input: { name: 'Delay', parent: '$a' } },
  { op: 'node.add', input: { name: 'Cost', parent: '$a' } },
  { op: 'edge.add', input: { from: '$b', to: '$d', label: 'pays' } },
];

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
const okOf = (r: unknown) => {
  assert.equal((r as { ok?: boolean }).ok, true, JSON.stringify(r));
  return r as Record<string, any>;
};

test('describe().data: 맞는 선언은 describe_document 의 화면 줄(exports, imports, picture)과 그 화면의 전체 사용법(guides: [패키지])의 data 에 싣고, 틀린 항목은 빼고 dataNotice 로 알린다', async () => {
  const bad = exchangePlugin('list', { id: 'aic.ex-bad', badData: true });
  const w = await setup([tree, bad, fixture]);
  const d = await w.reads.describeDocument(w.ai);
  const row = (id: string) => d.instances.find((i) => i.id === id) as unknown as Record<string, unknown>;
  assert.deepEqual([row('p1').exports, row('p1').imports, row('p1').picture], ['tree', ['tree', 'list', 'graph', 'table', 'file'], true]);
  // 틀린 exports 는 빠지고 맞는 imports 하나만 남는다
  assert.deepEqual([row('p2').exports, row('p2').imports], [undefined, ['tree']]);
  // 내보내지도 받지도 그리지도 않는 화면에는 칸이 없다
  assert.deepEqual([row('p3').exports, row('p3').imports, row('p3').picture], [undefined, undefined, undefined]);
  // 편집 화면(p1)의 사용법만 전체이고, 다른 화면은 짧은 모양이다. 넘기기의 선언은 그 화면의 전체 사용법에 있다(rawdev 2026-12-09)
  const listed = (pkg: string) => (d.guides as Array<Record<string, any>>).find((g) => g.package === pkg)!;
  assert.deepEqual([listed('aic.ex-bad').data, listed('aic.ex-bad').dataNotice, listed('aic.ex-bad').fullGuide], [undefined, undefined, 'describe_document guides: ["aic.ex-bad"]']);
  // 편집 화면의 사용법에도 선언은 없다. describe_document 에 늘 싣지 않고 guides: [패키지] 로 읽는다(rawdev 2026-12-10, 2026-12-09 에는 실었다)
  assert.equal(typeof listed('aic.ex-tree').aiGuide, 'string');
  assert.deepEqual([listed('aic.ex-tree').data, listed('aic.ex-tree').dataNotice], [undefined, undefined]);
  assert.equal('data' in d, false, '넘기기의 선언은 guides 에만 있고 맨 위에 두 번 싣지 않는다');
  const full = (await w.reads.describeForms(w.ai, { guides: 'all' })).guides as Array<Record<string, any>>;
  assert.deepEqual(full.map((g) => g.package), ['aic.ex-bad', 'aic.ex-tree', 'aic.fixture']);
  const guide = (pkg: string) => full.find((g) => g.package === pkg)!;
  assert.equal(guide('aic.ex-tree').aiGuide, listed('aic.ex-tree').aiGuide, '편집 화면의 사용법 글은 describe_document 의 것과 같다');
  assert.equal(guide('aic.ex-tree').data.exports.shape, 'tree');
  assert.equal(guide('aic.ex-tree').data.imports.length, 5);
  // 받는 규정(8.1절)은 밝힌 그대로 싣는다
  const treeImport = guide('aic.ex-tree').data.imports[0];
  assert.deepEqual(treeImport.fields.name, { type: 'text', required: true, about: 'Node name' });
  assert.deepEqual(Object.keys(treeImport.place), ['append', 'under']);
  assert.deepEqual(guide('aic.ex-tree').data.imports[4].files, { mediaTypes: ['image/png', 'image/svg+xml'] });
  assert.match(guide('aic.ex-bad').dataNotice, /data\.exports must have shape/);
  assert.match(guide('aic.ex-bad').dataNotice, /data\.imports item 1 \(list\): list needs fields/);
  // 옛 모양(instructions 로 지시의 뜻을 적던 것)은 모르는 열쇠로 뺀다
  assert.match(guide('aic.ex-bad').dataNotice, /data\.imports item 2 \(graph\): it has unknown keys \(instructions\)/);
  assert.match(guide('aic.ex-bad').dataNotice, /declares shape tree twice/);
  assert.equal(guide('aic.fixture').data, undefined);
  // 이름만 필요한 목록(list_documents)은 넘기기를 싣지 않는다
  const names = await w.reads.describeDocument(w.ai, { guides: false });
  assert.equal((names.instances[0] as unknown as Record<string, unknown>).exports, undefined);
});

test('외부 연결 화면: 내보내기와 들이기는 export_unsupported, import_unsupported 이고 describe_document 에 넘기기 칸이 없다', async () => {
  const w = await setup([tree]);
  w.engine.connections = fixedConnections({ vendor: { transport: 'http', url: 'http://vendor.test/mcp', title: 'Vendor' } });
  ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), connection: 'vendor' }));
  await thrown(w.ex.exportData(w.ai, { instance: 'p2' }), 'UNSUPPORTED_CAPABILITY', 'export_unsupported');
  await w.add(SAMPLE);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await thrown(w.ex.importData(w.ai, { data: out.data, instance: 'p2', preview: true }), 'UNSUPPORTED_CAPABILITY', 'import_unsupported');
  const link = (await w.reads.describeDocument(w.ai)).instances.find((i) => i.id === 'p2') as unknown as Record<string, unknown>;
  assert.deepEqual([link.kind, link.exports, link.imports, link.picture], ['link', undefined, undefined, undefined]);
});

test('내보내기: 나무의 설명은 수, 층마다의 수, 너비 우선의 표본(아이 수), fields, notIncluded 와 나눔이다. 데이터 파일에 만든 작업과 참여자를 적는다', async () => {
  const w = await setup([tree, tree]);
  await w.add(SAMPLE);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  assert.match(out.data, /^data-\d+$/);
  assert.deepEqual(out.from, { instance: 'p1', plugin: 'aic.ex-tree', revision: await w.latest(), scope: null });
  assert.equal(out.shape, 'tree');
  assert.deepEqual(out.counts, { items: 6, roots: 1, depth: 3, byDepth: [1, 3, 2] });
  assert.deepEqual(
    (out.samples as Array<Record<string, unknown>>).map((s) => [s.name, s.children]),
    [['Launch', 3], ['Risks', 2], ['Budget', 0], ['People', 0], ['Delay', 0]],
  );
  assert.equal(out.fields.links, 'Lines between nodes: from, to, label');
  assert.deepEqual(out.notIncluded, [{ what: 'playback sequences', count: 0 }]);
  assert.deepEqual(out.parts, { suggested: 1, unit: 'top branches' });
  assert.equal(out.note, undefined);
  const stored = await w.engine.exchange!.files.read(out.data, w.documentId);
  assert.deepEqual([stored.meta.document, stored.meta.participant, stored.meta.instance, stored.meta.shape], [w.documentId, w.ai.participant, 'p1', 'tree']);
});

test('내보내기: 표, 그래프, 목록의 수와 표본. 긴 글은 200 자에서 자른다', async () => {
  const checks: Array<[LoadedPlugin, (o: any) => void]> = [
    [table, (o) => { assert.deepEqual(o.counts, { rows: 3, columns: 2 }); assert.equal(o.samples.columns.length, 2); assert.equal(o.samples.rows.length, 3); assert.equal(o.parts.unit, 'rows'); }],
    [graph, (o) => { assert.deepEqual(o.counts, { nodes: 3, edges: 1 }); assert.equal(o.samples.nodes.length, 3); assert.equal(o.samples.edges[0].label, 'x'); }],
    [list, (o) => { assert.deepEqual(o.counts, { items: 3 }); assert.equal([...o.samples[0].name].length, 201); assert.ok(o.samples[0].name.endsWith('…')); }],
  ];
  for (const [plugin, check] of checks) {
    const w = await setup([plugin]);
    await w.add([
      { op: 'node.add', as: '$a', input: { name: 'L'.repeat(500) } },
      { op: 'node.add', as: '$b', input: { name: 'B', color: 'blue' } },
      { op: 'node.add', input: { name: 'C' } },
      { op: 'edge.add', input: { from: '$a', to: '$b', label: 'x' } },
    ]);
    check(await w.ex.exportData(w.ai, { instance: 'p1' }));
  }
});

test('내보내기의 나눔: 큰 나무는 하나뿐인 뿌리를 첫 부분으로 하고 위쪽 가지를 묶고, 큰 목록은 항목 구간이다', async () => {
  const w = await setup([tree]);
  // 뿌리 n1 과 가지 n2, n3, n4. 가지마다 잎 450 을 요청 여럿으로 나눠 더한다(요청 하나의 실행 시간 상한 안에서)
  await w.add([{ op: 'node.add', as: '$root', input: { name: 'root' } }, ...[0, 1, 2].map((b) => ({ op: 'node.add', input: { name: `branch ${b}`, parent: '$root' } }))]);
  for (const parent of ['n2', 'n3', 'n4']) {
    for (let k = 0; k < 3; k += 1) await w.add(Array.from({ length: 150 }, (_, i) => ({ op: 'node.add', input: { name: `leaf ${parent}.${k * 150 + i}`, parent } })));
  }
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const parts = out.parts as { suggested: number; selects: Array<Record<string, unknown>>; note: string };
  assert.equal((out.counts as { items: number }).items, 1354);
  // 뿌리 하나, 가지 둘(902), 가지 하나(451)
  assert.equal(parts.suggested, 3);
  assert.deepEqual(parts.selects[0], { subtree: 'n1', depth: 1 });
  assert.deepEqual(parts.selects[1], { subtrees: ['n2', 'n3'] });
  assert.deepEqual(parts.selects[2], { subtree: 'n4' });
  assert.match(parts.note, /single root n1 alone/);
  const l = await setup([list]);
  for (let k = 0; k < 1300; k += 260) await l.add(Array.from({ length: 260 }, (_, i) => ({ op: 'node.add', input: { name: `i${k + i}` } })));
  const lp = (await l.ex.exportData(l.ai, { instance: 'p1' })).parts as { suggested: number; selects: unknown[] };
  assert.deepEqual(lp, { suggested: 2, unit: 'items', selects: [{ range: [0, 999] }, { range: [1000, 1299] }] });
});

test('내보내기의 범위: record id 는 그 화면의 것이어야 하고, 선택은 이 작업의 그 화면의 것이며 그 records 와 payload 가 플러그인에 그대로 간다', async () => {
  const w = await setup([tree, tree]);
  await w.add(SAMPLE);
  const byRecords = await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['n2', 'n5'] } });
  assert.deepEqual(byRecords.counts, { items: 2, roots: 1, depth: 2, byDepth: [1, 1] });
  assert.deepEqual(byRecords.from.scope, { records: ['n2', 'n5'] });
  await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['n2', 'zz9'] } }), 'TARGET_NOT_FOUND');
  // 사람이 p1 에서 고르고 보낸 선택(payload 의 nodes 를 플러그인이 읽는다)
  const sel = (await w.concepts.shareSelection(w.human, null, { base: await w.latest(), payload: { nodes: ['n3', 'n4'] }, records: ['n3'], said: 'these' } as never)) as { selection: string };
  const bySel = await w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: sel.selection } });
  assert.deepEqual((bySel.samples as Array<{ name: string }>).map((s) => s.name), ['Budget', 'People']);
  assert.deepEqual(bySel.from.scope, { selection: sel.selection });
  await thrown(w.ex.exportData(w.ai, { instance: 'p2', scope: { selection: sel.selection } }), 'INVALID_INPUT', 'selection_other_screen');
  await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: 'sel999' } }), 'TARGET_NOT_FOUND');
  await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { records: [] } }), 'INVALID_INPUT');
});

test('내보내기는 사람의 화면과 같은 상태다: 다른 참여자의 아직 공통에 들지 않은 변경을 얹고 note 에 그 revision 을 적는다. 읽기라 아무것도 쓰지 않는다', async () => {
  const w = await setup([tree, tree]);
  await w.add(SAMPLE);
  const human = await w.add([{ op: 'node.add', input: { name: 'Made by the person' } }], w.human);
  const before = await w.latest();
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  assert.equal((out.counts as { items: number }).items, 7);
  assert.equal(out.note, `Included changes by other participants not yet merged: ${human.revision}`);
  const stored = await w.engine.exchange!.files.read(out.data, w.documentId);
  assert.deepEqual(stored.meta.overlaid, [human.revision]);
  assert.equal(await w.latest(), before);
});

test('내보내기의 거절: exportData 도 그림도 없으면 export_unsupported, 플러그인의 거절은 그 코드와 화면, 틀린 뼈대는 PLUGIN_FAILURE 다', async () => {
  const w = await setup([tree, fixture]);
  await thrown(w.ex.exportData(w.ai, { instance: 'p2' }), 'UNSUPPORTED_CAPABILITY', 'export_unsupported');
  await thrown(w.ex.exportData(w.ai, { instance: 'p2', picture: { format: 'png' } }), 'UNSUPPORTED_CAPABILITY', 'export_unsupported');
  await thrown(w.ex.exportData(w.ai, { instance: 'p9' }), 'TARGET_NOT_FOUND');
  await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['n1'] }, picture: { format: 'png' } }), 'INVALID_INPUT');
  const boom = await w.add([{ op: 'node.add', input: { name: 'boom' } }]);
  const refused = await thrown(w.ex.exportData(w.ai, { instance: 'p1' }), 'INVALID_STATE');
  assert.match(refused.message, /^Screen p1 \(aic\.ex-tree\) refused the export: the screen has a boom node/);
  ok(await w.apply(w.ai, boom.revision, [{ op: 'node.update', input: { node: 'n1', name: 'broken' } }]));
  const broken = await thrown(w.ex.exportData(w.ai, { instance: 'p1' }), 'PLUGIN_FAILURE');
  assert.match(broken.message, /^Screen p1 \(aic\.ex-tree\) exported data with a broken frame: id n1 appears twice/);
});

test('그림 내보내기: exportData 를 부르지 않고 코어가 svg 와 png 를 원래 크기로 그린다. 줄이지 않는다', async () => {
  const w = await setup([tree, tree]);
  await w.add([{ op: 'node.add', input: { name: 'wide' } }, { op: 'node.add', input: { name: 'b' } }]);
  const png = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'png' } });
  assert.equal(png.shape, 'file');
  assert.deepEqual(png.from.picture, { format: 'png' });
  const item = (png.samples as Array<Record<string, any>>)[0];
  assert.deepEqual([item.key, item.mediaType, item.width, item.height, item.name], ['picture', 'image/png', 3000, 100, 'ex-3000x100.png']);
  assert.deepEqual(png.counts, { files: 1, bytes: item.bytes });
  const stored = await w.engine.exchange!.files.read(png.data, w.documentId);
  const side = w.engine.exchange!.files.sidecarFile(stored.meta, 'picture')!;
  assert.equal(path.basename(side), `${png.data}.0.png`);
  const decoded = decodePng(fs.readFileSync(side));
  assert.deepEqual([decoded.width, decoded.height], [3000, 100], '읽기 그림의 한도(1024)보다 커도 줄이지 않는다');
  const sized = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'png', size: 600 } });
  assert.equal((sized.samples as Array<Record<string, any>>)[0].width, 600, 'size 를 주었을 때만 그 크기다');
  const svg = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'svg' } });
  const svgItem = (svg.samples as Array<Record<string, any>>)[0];
  assert.deepEqual([svgItem.mediaType, svgItem.name], ['image/svg+xml', 'ex.svg']);
  const svgFile = w.engine.exchange!.files.sidecarFile((await w.engine.exchange!.files.read(svg.data, w.documentId)).meta, 'picture')!;
  assert.match(fs.readFileSync(svgFile, 'utf8'), /^<svg[^>]*width="3000"/);
  await thrown(w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'svg', size: 100 } }), 'INVALID_INPUT');
  await thrown(w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'gif' } }), 'INVALID_INPUT');
});

test('데이터 파일: 없는 id, 다른 작업의 id, 코어를 끄고 켠 뒤, 마지막으로 쓴 뒤 하루가 지난 뒤에는 data_not_found 이고 다시 내보내라고 한다', async () => {
  let clock = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-exchange-test-'));
  const state = new ExchangeState({ dir, now: () => clock });
  await state.open();
  const w = await setup([tree, tree], state);
  await w.add(SAMPLE);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const missing = await thrown(w.ex.importData(w.ai, { data: 'data-999', preview: true, instance: 'p2' }), 'TARGET_NOT_FOUND', 'data_not_found');
  assert.match(missing.message, /Export it again with export_data/);
  await thrown(w.ex.importData(w.ai, { data: '../keys.json', preview: true, instance: 'p2' }), 'TARGET_NOT_FOUND', 'data_not_found');
  // 다른 작업(같은 코어, 같은 데이터 폴더)
  const other = await w.engine.createDocument({ participant: w.ai.participant }, { title: 'other', plugin: 'aic.ex-tree' });
  await thrown(w.ex.importData({ ...w.ai, documentId: other.documentId }, { data: out.data, preview: true }), 'TARGET_NOT_FOUND', 'data_not_found');
  // 들이면 마지막으로 쓴 때가 고쳐진다. 하루 가까이 지나도 들인 뒤로는 남는다
  clock += 23 * 3600_000;
  okOf(await w.ex.importData(w.ai, { data: out.data, preview: true, instance: 'p2' }));
  clock += 23 * 3600_000;
  assert.deepEqual(await state.files.sweep(), []);
  okOf(await w.ex.importData(w.ai, { data: out.data, preview: true, instance: 'p2' }));
  // 마지막으로 쓴 뒤 하루가 지나면 지운다
  clock += 25 * 3600_000;
  assert.deepEqual(await state.files.sweep(), [out.data]);
  await thrown(w.ex.importData(w.ai, { data: out.data, preview: true, instance: 'p2' }), 'TARGET_NOT_FOUND', 'data_not_found');
  // 끄고 켜면 폴더를 비운다
  const again = await w.ex.exportData(w.ai, { instance: 'p1' });
  await state.close();
  await state.open();
  await thrown(w.ex.importData(w.ai, { data: again.data, preview: true, instance: 'p2' }), 'TARGET_NOT_FOUND', 'data_not_found');
  await state.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('지시의 검사: 모르는 말, 틀린 모양, 모양에 맞지 않는 select, 데이터에 없는 칸과 id, 대상이 밝히지 않은 place 와 options 는 instructions_invalid 이고 받는 말과 대상의 규정을 싣는다', async () => {
  const w = await setup([tree, tree]);
  await w.add(SAMPLE);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const pv = (instructions: unknown) => w.ex.importData(w.ai, { data: out.data, instance: 'p2', preview: true, instructions });
  const unknown = await thrown(pv({ where: 'x' }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(unknown.message, /unknown words: where/);
  assert.match(unknown.message, /The instruction words are select, map, drop, place, options/);
  assert.match(unknown.message, /The target screen takes tree data with fields name \(text, required\), color \(text: red, blue, green, gray\); beside the items links; place append, under \(at required\); options fail \(boolean\)/);
  const details = unknown.details as { words: string[]; accepted: Record<string, any> };
  assert.deepEqual(details.words, ['select', 'map', 'drop', 'place', 'options']);
  assert.equal(details.accepted.shape, 'tree');
  assert.equal(details.accepted.options.fail.type, 'boolean');
  await thrown(pv({ map: { name: 3 } }), 'INVALID_INPUT', 'instructions_invalid');
  await thrown(pv({ map: { color: { to: 'color', colour: 'x' } } }), 'INVALID_INPUT', 'instructions_invalid');
  await thrown(pv({ drop: 'color' }), 'INVALID_INPUT', 'instructions_invalid');
  await thrown(pv({ place: { at: 'n1' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match((await thrown(pv({ select: { rows: [0, 1] } }), 'INVALID_INPUT', 'instructions_invalid')).message, /does not fit tree data. For tree, select takes subtree, subtrees, depth/);
  assert.match((await thrown(pv({ select: { subtree: 'n77' } }), 'INVALID_INPUT', 'instructions_invalid')).message, /not in the data: n77/);
  // 데이터에 없는 칸과 뼈대 칸
  assert.match((await thrown(pv({ drop: ['size'] }), 'INVALID_INPUT', 'instructions_invalid')).message, /drop names size, which is not a field of the data/);
  assert.match((await thrown(pv({ map: { id: 'name' } }), 'INVALID_INPUT', 'instructions_invalid')).message, /map names id, which is part of the frame of tree data/);
  // place 는 대상이 밝힌 방법이고 at 은 그 방법이 받을 때만, options 는 밝힌 이름과 종류만
  assert.match((await thrown(pv({ place: { mode: 'replace' } }), 'INVALID_INPUT', 'instructions_invalid')).message, /place\.mode replace is not a mode the target takes\. It takes append, under/);
  assert.match((await thrown(pv({ place: { mode: 'under' } }), 'INVALID_INPUT', 'instructions_invalid')).message, /place\.mode under needs at \(Under the node given in at\)/);
  assert.match((await thrown(pv({ place: { mode: 'append', at: 'n1' } }), 'INVALID_INPUT', 'instructions_invalid')).message, /place\.mode append takes no at/);
  assert.match((await thrown(pv({ options: { keepStickers: true } }), 'INVALID_INPUT', 'instructions_invalid')).message, /options\.keepStickers is not an option the target takes\. It takes fail, big, spin, blank, note/);
  assert.match((await thrown(pv({ options: { big: 'yes' } }), 'INVALID_INPUT', 'instructions_invalid')).message, /options\.big: "yes" is not true or false/);
  // 플러그인이 지시를 거절하면 그 글과 대상의 규정을 싣는다. 상태를 보아야 아는 것(place.at 이 이 화면의 노드인지)은 플러그인이 본다
  const plugin = await thrown(pv({ options: { fail: true } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(plugin.message, /^Screen p2 \(aic\.ex-tree\) refused the instructions: options\.fail is set, so this screen refuses the import/);
  assert.match(plugin.message, /The target screen takes tree data with fields name/);
  assert.equal((plugin.details as { accepted: { shape: string } }).accepted.shape, 'tree');
  const at = await thrown(pv({ place: { mode: 'under', at: 'n99' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(at.message, /refused the instructions: place\.at must be a node id of this screen/);
  // 받지 않는 모양과 들이지 않는 화면
  const noImport = await setup([tree, fixture]);
  await noImport.add(SAMPLE);
  const d2 = await noImport.ex.exportData(noImport.ai, { instance: 'p1' });
  await thrown(noImport.ex.importData(noImport.ai, { data: d2.data, instance: 'p2', preview: true }), 'UNSUPPORTED_CAPABILITY', 'import_unsupported');
  const narrow = await setup([tree, exchangePlugin('list', { id: 'aic.ex-bad', badData: true })]);
  await narrow.add([{ op: 'node.add', input: { name: 'x' } }]);
  const d3 = await narrow.ex.exportData(narrow.ai, { instance: 'p1', picture: { format: 'png' } });
  const shape = await thrown(narrow.ex.importData(narrow.ai, { data: d3.data, instance: 'p2', preview: true }), 'UNSUPPORTED_CAPABILITY', 'shape_not_accepted');
  assert.deepEqual(shape.details, { accepted: ['tree'] });
});

test('미리보기: 같은 차례로 importData 와 validate 를 돌리고 아무것도 남기지 않는다(revision, history, id 번호, blob, 파일 줄). 커서를 쥐지 않고 어느 화면에서나 된다', async () => {
  const w = await setup([tree, tree]);
  w.engine.cursorOn = true;
  await w.add(SAMPLE);
  w.engine.cursors.release(w.documentId, w.ai.participant);
  assert.equal(w.engine.cursors.view(w.documentId, w.ai).holder, null);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const pic = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'png' } });
  const sideBytes = fs.readFileSync(w.engine.exchange!.files.sidecarFile((await w.engine.exchange!.files.read(pic.data, w.documentId)).meta, 'picture')!);
  const digest = createHash('sha256').update(sideBytes).digest('hex');
  const snapshot = () => w.tx(async (t) => ({ latest: await t.latestRevision(), revisions: (await t.allRevisions()).length, files: (await t.workFiles()).length, blob: await t.blobBytes(digest) }));
  const before = await snapshot();
  const p = okOf(await w.ex.importData(w.ai, { data: out.data, instance: 'p2', preview: true, instructions: { select: { subtree: 'n2' }, drop: ['color'], options: { note: 'kept the order of the source' } } }));
  assert.deepEqual([p.preview, p.instance, p.shape, p.items], [true, 'p2', 'tree', 3]);
  assert.deepEqual([p.create, p.change, p.remove], [{ node: 3 }, {}, {}]);
  assert.deepEqual(p.newRecords, [{ type: 'node', label: 'Risks' }, { type: 'node', label: 'Delay' }, { type: 'node', label: 'Cost' }]);
  // 코어가 뺀 것(drop 의 color 를 지닌 항목은 Risks 하나) 뒤에 플러그인이 돌려준 것이 온다
  assert.deepEqual(p.dropped, [{ what: 'field color', count: 1 }, { what: 'kept the order of the source' }]);
  // 대상이 받는 칸 이름(바꾸고 뺀 뒤)
  assert.deepEqual(p.received, { fields: ['name'], extras: ['links'] });
  assert.equal(p.summary, 'Imported 3 items (preview)');
  assert.deepEqual(p.onTarget, { changed: 0, removed: 0, records: [] });
  assert.equal(p.outside, undefined);
  assert.equal(p.outsideDoors, undefined);
  const f = okOf(await w.ex.importData(w.ai, { data: pic.data, instance: 'p2', preview: true }));
  assert.deepEqual(f.files, [{ key: 'picture', name: (pic.samples as Array<{ name: string }>)[0].name, bytes: sideBytes.length, to: 'database' }]);
  assert.deepEqual(await snapshot(), before);
  assert.equal(w.engine.cursors.view(w.documentId, w.ai).holder, null, '미리보기는 커서를 쥐지 않는다');
  // id 번호가 앞으로 가지 않았다(미리보기가 n7, n8, n9 를 맡았다 버렸다)
  const real = await w.add([{ op: 'node.add', input: { name: 'next' } }]);
  assert.deepEqual(real.created, ['n7']);
  // validate 의 오류는 던지지 않고 싣는다(이름 없는 노드를 만드는 시험용 option)
  const bad = okOf(await w.ex.importData(w.ai, { data: out.data, instance: 'p2', preview: true, instructions: { options: { blank: true } } }));
  assert.equal(bad.errors[0].code, 'empty_name');
  assert.match(bad.refused, /would be refused/);
});

test('미리보기는 다른 참여자의 남은 변경을 실제 들이기처럼 합친 상태에서 계획하고, 합친 것은 남기지 않는다', async () => {
  const w = await setup([tree, tree]);
  await w.add(SAMPLE);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  // 사람이 대상 화면에 노드를 쓴다. AI 의 상태에는 아직 합쳐지지 않았다
  const held = await w.add([{ op: 'node.add', input: { name: 'Holder' } }], w.human);
  const holder = held.created![0];
  assert.deepEqual(await w.nodes('p2'), []);
  const snapshot = () => w.tx(async (t) => ({ latest: await t.latestRevision(), revisions: (await t.allRevisions()).length }));
  const before = await snapshot();
  const instructions = { select: { subtree: 'n2' }, place: { mode: 'under', at: holder } };
  // 사람의 노드 아래에 넣는 들이기. 합치지 않고 계획하면 place.at 이 없는 노드라 거절된다
  const p = okOf(await w.ex.importData(w.ai, { data: out.data, instance: 'p2', preview: true, instructions }));
  assert.deepEqual([p.create, p.change, p.remove], [{ node: 3 }, {}, {}]);
  assert.deepEqual(p.newRecords, [{ type: 'node', label: 'Risks' }, { type: 'node', label: 'Delay' }, { type: 'node', label: 'Cost' }]);
  assert.equal(p.errors, undefined);
  // 미리보기의 합치기는 버려진다. revision 도, AI 의 상태도 그대로다
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await w.nodes('p2'), []);
  // 실제 들이기는 미리보기가 말한 대로 한다
  const done = okOf(await w.importReal(out.data, instructions));
  const changes = await w.tx((t) => t.changesOf(done.revision));
  assert.equal(changes.length, 3);
  assert.equal(done.summary, p.summary.replace(' (preview)', ''));
  const after = await w.nodes('p2');
  assert.deepEqual(
    after.filter((x) => x.id !== holder).map((x) => [x.name, x.parent === holder ? 'holder' : after.find((y) => y.id === x.parent)?.name]).sort(),
    [['Cost', 'Risks'], ['Delay', 'Risks'], ['Risks', 'holder']],
  );
});

test('실제 들이기: instance 로 준 화면에 가고 revision 하나다. 편집 인스턴스가 아니어도 옮기지 않고 들인다(rawdev 2026-12-11). 원인에 importData 를 남기고 restore 로 되돌린다', async () => {
  const w = await setup([tree, tree]);
  await w.add(SAMPLE);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const noBase = fail((await w.ex.importData(w.ai, { data: out.data, instance: 'p2' })) as never, 'INVALID_INPUT');
  assert.match(noBase.summary, /base_revision and request_id are required/);
  const before = await w.latest();
  const done = okOf(await w.importReal(out.data, { select: { subtree: 'n2' }, place: { mode: 'append' } }, { humanWords: 'put the risks there', instance: 'p2' }));
  assert.equal(await w.latest(), done.revision);
  // 편집 인스턴스(p1)는 그대로이고 응답이 고친 화면을 적는다
  assert.equal(await w.tx((t) => w.engine.editing(t)), 'p1');
  assert.equal(done.editing.id, 'p1');
  assert.deepEqual(done.edited, [{ id: 'p2', title: 'Exchange test', package: 'aic.ex-tree' }]);
  assert.deepEqual(done.ids, { n2: 'n7', n5: 'n8', n6: 'n9' });
  assert.equal(done.newRecords, 'New records: n7(node), n8(node), n9(node)');
  assert.deepEqual(done.dropped, []);
  const rev = await w.tx((t) => t.revision(done.revision));
  const changes = await w.tx((t) => t.changesOf(done.revision));
  assert.equal(rev!.kind, 'op');
  assert.equal(changes.length, 3);
  const cause = rev!.cause as Record<string, any>;
  assert.deepEqual(cause.importData, { data: out.data, from: { instance: 'p1', plugin: 'aic.ex-tree', revision: out.from.revision }, instructions: { select: { subtree: 'n2' }, place: { mode: 'append' } }, ids: { n2: 'n7', n5: 'n8', n6: 'n9' } });
  assert.equal(cause.humanWords[0].text, 'put the risks there');
  assert.equal(cause.ops, undefined);
  assert.deepEqual((await w.nodes('p2')).map((x) => [x.id, x.name, x.parent]), [['n7', 'Risks', null], ['n8', 'Delay', 'n7'], ['n9', 'Cost', 'n7']]);
  // 같은 요청을 다시 보내면 같은 응답이다(데이터 파일이 지워졌어도)
  const replay = await w.ex.importData(w.ai, { data: out.data, requestId: 'same', base: done.revision, instance: 'p2' });
  ok(replay as never);
  await w.engine.exchange!.files.remove(out.data);
  assert.deepEqual(await w.ex.importData(w.ai, { data: out.data, requestId: 'same', base: done.revision, instance: 'p2' }), replay);
  ok(await w.engine.restore(w.ai, { requestId: rid(), base: await w.latest(), to: before }));
  assert.deepEqual(await w.nodes('p2'), []);
});

test('대상의 규정에 맞지 않는 데이터: 미리보기는 data_not_accepted 를 던지고 실제 들이기는 그 답을 돌려주며 아무것도 남기지 않는다. map 의 values 와 else 로 값을 바꾸면 들어간다', async () => {
  const w = await setup([tree, tree]);
  await w.add(SAMPLE);
  // 대상의 color 는 red, blue, green, gray 가운데 하나다
  await w.add([{ op: 'node.add', input: { name: 'Rose', color: 'pink' } }, { op: 'node.add', input: { name: 'Plum', color: 'purple' } }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const refused = await thrown(w.ex.importData(w.ai, { data: out.data, instance: 'p2', preview: true }), 'INVALID_INPUT', 'data_not_accepted');
  assert.match(
    refused.message,
    /^Screen p2 \(aic\.ex-tree\): the data does not fit what it takes, so nothing was imported\. 2 problems: n7 color: "pink" is not one of the allowed values \("red", "blue", "green", "gray"\); n8 color: "purple" is not one/,
  );
  assert.match(refused.message, /Fix map \(values, else or as change values; a name renames a field\) or drop, and call again/);
  const details = refused.details as { problems: Array<Record<string, unknown>>; count: number; accepted: { shape: string; fields: Record<string, unknown> } };
  assert.equal(details.count, 2);
  assert.deepEqual(details.problems[0], { item: 'n7', field: 'color', value: 'pink', problem: '"pink" is not one of the allowed values ("red", "blue", "green", "gray")' });
  assert.equal(details.accepted.shape, 'tree');
  assert.deepEqual(Object.keys(details.accepted.fields), ['name', 'color']);
  // 실제 들이기는 apply_operation 과 같은 거절의 답이다. revision 이 늘지 않는다
  await w.switchTo('p2');
  const switched = await w.latest();
  const real = fail((await w.importReal(out.data)) as never, 'INVALID_INPUT', 'data_not_accepted') as unknown as Record<string, any>;
  assert.equal(real.details.count, 2);
  assert.equal(real.latest, switched);
  assert.equal(await w.latest(), switched);
  assert.deepEqual(await w.nodes('p2'), []);
  // values 로 pink 를 red 로, 정하지 않은 값은 else 로 gray 로 바꾼다. 원래 맞던 red 는 values 에 그대로 둔다
  const map = { color: { to: 'color', values: { pink: 'red', red: 'red' }, else: 'gray' } };
  const pv = okOf(await w.ex.importData(w.ai, { data: out.data, preview: true, instructions: { map } }));
  assert.deepEqual(pv.dropped, []);
  assert.deepEqual(pv.received, { fields: ['name', 'color'], extras: ['links'] });
  const done = okOf(await w.importReal(out.data, { map, options: { note: 'colors were matched to this screen' } }));
  assert.deepEqual(done.dropped, [{ what: 'colors were matched to this screen' }]);
  assert.deepEqual(Object.fromEntries((await w.nodes('p2')).map((x) => [x.name, x.color ?? null])), {
    Launch: null,
    Rose: 'red',
    Plum: 'gray',
    Risks: 'red',
    Budget: null,
    People: null,
    Delay: null,
    Cost: null,
  });
  // 원인에는 AI 가 준 지시가 그대로 남는다
  const cause = (await w.tx((t) => t.revision(done.revision)))!.cause as Record<string, any>;
  assert.deepEqual(cause.importData.instructions, { map, options: { note: 'colors were matched to this screen' } });
});

test('나눠 들이기: 그래프를 두 부분으로 들이면 뒤 부분의 선이 ctx.imported 로 앞 부분의 노드를 가리킨다', async () => {
  const w = await setup([graph, graph]);
  await w.add([
    { op: 'node.add', as: '$a', input: { name: 'A' } },
    { op: 'node.add', as: '$b', input: { name: 'B' } },
    { op: 'node.add', as: '$c', input: { name: 'C' } },
    { op: 'node.add', as: '$d', input: { name: 'D' } },
    { op: 'edge.add', input: { from: '$a', to: '$b', label: 'ab' } },
    { op: 'edge.add', input: { from: '$b', to: '$c', label: 'bc' } },
    { op: 'edge.add', input: { from: '$c', to: '$d', label: 'cd' } },
  ]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  const one = okOf(await w.importReal(out.data, { select: { nodes: ['n1', 'n2'] } }));
  assert.deepEqual(one.ids, { n1: 'n5', n2: 'n6', e1: 'e4' });
  const two = okOf(await w.importReal(out.data, { select: { nodes: ['n3', 'n4'] } }));
  assert.deepEqual(two.ids, { n3: 'n7', n4: 'n8', e2: 'e5', e3: 'e6' });
  const view = await w.tx((t) => w.engine.history.view(t, w.ai.participant));
  assert.deepEqual(view.get('e5')!.content, { from: 'n6', to: 'n7', label: 'bc', src: 'e2' }, '앞 부분의 B(n6)를 가리킨다');
});

test('다시 들이기: 새로 내보낸 같은 원본을 다시 들이면 같은 record 를 고친다(코어를 다시 켠 뒤에도). 들이기를 되돌린 뒤에는 옛 id 를 넘기지 않는다', async () => {
  const w = await setup([tree, tree]);
  await w.add(SAMPLE);
  const first = await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['n2', 'n5'] } });
  await w.switchTo('p2');
  const base0 = await w.latest();
  const a = okOf(await w.importReal(first.data));
  assert.deepEqual(a.ids, { n2: 'n7', n5: 'n8' });
  // 원본을 고친다(원본 화면으로 옮겨 고치고 대상으로 돌아온다)
  await w.switchTo('p1');
  await w.add([{ op: 'node.update', input: { node: 'n2', name: 'Risks v2' } }]);
  await w.switchTo('p2');
  // 코어를 다시 켠 것처럼 넘기기의 상태를 새로 만든다. 앞서 들인 것의 표는 history 에서 다시 읽는다
  w.engine.exchange = new ExchangeState();
  const ex2 = new Exchanges(w.engine, w.reads, w.concepts, new WorkFiles(w.engine, w.reads));
  const second = await ex2.exportData(w.ai, { instance: 'p1', scope: { records: ['n2', 'n5'] } });
  const b = okOf(await ex2.importData(w.ai, { data: second.data, requestId: rid(), base: await w.latest() }));
  assert.deepEqual(b.ids, { n2: 'n7', n5: 'n8' });
  assert.equal(b.newRecords, 'New records: none');
  assert.deepEqual((await w.nodes('p2')).map((x) => [x.id, x.name]), [['n7', 'Risks v2'], ['n8', 'Delay']]);
  // 두 들이기를 되돌리면 그 record 가 없으므로 옛 id 를 넘기지 않고 새로 만든다
  ok(await w.engine.restore(w.ai, { requestId: rid(), base: await w.latest(), to: base0 }));
  const c = okOf(await ex2.importData(w.ai, { data: second.data, requestId: rid(), base: await w.latest() }));
  assert.deepEqual(c.ids, { n2: 'n9', n5: 'n10' });
});

test('실행기의 한도: importData 의 돌려주는 값이 한도를 넘으면 part_too_large 이고 나눌 수를 싣는다. 아무것도 남지 않는다', async () => {
  const w = await setup([tree, tree]);
  await w.add(SAMPLE);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const preview = await thrown(w.ex.importData(w.ai, { data: out.data, instance: 'p2', preview: true, instructions: { options: { big: true } } }), 'RESOURCE_LIMIT', 'part_too_large');
  assert.deepEqual(preview.details, { suggestedParts: 2 });
  assert.match(preview.message, /Split it with select into at least 2 parts/);
  await w.switchTo('p2');
  const before = await w.latest();
  const real = (await w.importReal(out.data, { options: { big: true } })) as Record<string, unknown>;
  fail(real as never, 'RESOURCE_LIMIT', 'part_too_large');
  assert.deepEqual(real.details, { suggestedParts: 2 });
  assert.equal(await w.latest(), before);
});

test('그림 들이기: 10MB 까지는 DB 의 작업 파일, 넘으면 대상 화면의 폴더에 줄이지 않고 쓴다. 거절되면 쓴 파일을 지운다. 폴더가 없으면 folder_missing(경로 없음), 폴더 기능이 없으면 folder_unavailable', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-exchange-files-'));
  try {
    const w = await setup([tree, tree]);
    await w.add([{ op: 'node.add', input: { name: 'wide' } }, { op: 'node.add', input: { name: 'b' } }]);
    const pic = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'png' } });
    const bytes = (pic.samples as Array<{ bytes: number }>)[0].bytes;
    await w.switchTo('p2');
    // 폴더 기능이 없는 코어에서 큰 그림
    w.engine.fileLimits = { ...w.engine.fileLimits, largeBytes: 64 };
    fail((await w.importReal(pic.data)) as never, 'UNSUPPORTED_CAPABILITY', 'folder_unavailable');
    w.engine.fileLimits = { ...w.engine.fileLimits, largeBytes: 10 * 1024 * 1024 };
    const small = okOf(await w.importReal(pic.data));
    const row = await w.tx((t) => t.workFile(small.files.picture));
    assert.deepEqual([row!.location, row!.bytes, row!.width, row!.height], ['db', bytes, 3000, 100]);
    assert.equal((await w.nodes('p2'))[0].file, small.files.picture);
    // 작업 폴더를 쓰는 코어에서 10MB(여기서는 낮춘 한도)를 넘는 그림
    w.engine.workFolders = new WorkFolders(w.engine, { data, computer: 'c'.repeat(32), settleMs: 50, settleMaxMs: 500 });
    w.engine.fileLimits = { ...w.engine.fileLimits, largeBytes: 64 };
    const other = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'png', size: 900 } });
    // 플러그인이 거절하면 폴더에 쓴 파일은 지운다
    const refused = (await w.importReal(other.data, { options: { fail: true } })) as Record<string, unknown>;
    fail(refused as never, 'INVALID_INPUT', 'instructions_invalid');
    const folder = (await w.engine.workFolders.folderOf(w.documentId))!;
    const screenDir = path.join(folder, 'aic-screens', 'aic.ex-tree', 'p2');
    assert.deepEqual(fs.existsSync(screenDir) ? fs.readdirSync(screenDir) : [], []);
    assert.equal((await w.tx((t) => t.workFiles())).length, 1);
    const big = okOf(await w.importReal(other.data));
    const bigRow = await w.tx((t) => t.workFile(big.files.picture));
    assert.deepEqual([bigRow!.location, bigRow!.path, bigRow!.width], ['folder', 'aic-screens/aic.ex-tree/p2/ex-900x30.png', 900]);
    assert.equal(fs.statSync(path.join(screenDir, 'ex-900x30.png')).size, (other.samples as Array<{ bytes: number }>)[0].bytes);
    // 정한 폴더가 이 컴퓨터에 없다
    const third = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'png', size: 800 } });
    fs.rmSync(folder, { recursive: true, force: true });
    const missing = (await w.importReal(third.data)) as Record<string, unknown>;
    fail(missing as never, 'INVALID_STATE', 'folder_missing');
    assert.equal(missing.summary, REMOTE_FOLDER_MISSING_TEXT);
    assert.equal(missing.details, undefined);
    assert.ok(!JSON.stringify(missing).includes(folder));
    const missingPreview = okOf(await w.ex.importData(w.ai, { data: third.data, preview: true }));
    assert.equal(missingPreview.files[0].refused, 'folder_missing');
    assert.equal(missingPreview.files[0].to, 'screen folder');
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('바깥 표시: 내보낸 항목 가운데 중개기 데이터로 만든 record 의 것은 표본을 감싸고 outside 에 적으며 데이터 파일이 그 항목과 중개기를 지닌다. 들이면 그 수를 알리고 들인 record 가 표시를 갖는다. 대상의 바깥으로 나가는 문을 알린다', async () => {
  const w = await setup([relayTree, relayTree]);
  await w.add([{ op: 'node.add', as: '$a', input: { name: 'Inside' } }]);
  const marked = await w.add([{ op: 'node.add', input: { name: 'From the company DB' } }], w.human, { relay: 'Company DB' });
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  assert.equal(typeof out.samples, 'string');
  assert.match(out.samples as string, /Relay data/);
  assert.deepEqual([out.outside!.items, out.outside!.itemCount], [['n2'], 1]);
  assert.match(out.outside!.note, /^Outside data: n2 was made or changed by the person's screen from data received through relay company-db/);
  const stored = await w.engine.exchange!.files.read(out.data, w.documentId);
  const relay = { name: 'Company DB', connection: 'company-db', plugin: 'aic.ex-relay' };
  assert.deepEqual((stored.meta as unknown as { outside: unknown }).outside, { all: false, items: { n2: relay }, relays: [relay] });
  // 그림도 머리 줄을 단다
  const pic = await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'svg' } });
  assert.match(pic.outside!.note, /The picture shows them/);
  assert.deepEqual(pic.outside!.items, ['picture']);
  // 미리보기와 실제 들이기가 바깥 자료의 수와 대상의 바깥으로 나가는 문을 알린다
  const doors = { entries: [{ name: 'Company DB', kind: 'relay', connection: 'company-db' }, { name: 'Vendor', kind: 'mcp' }] };
  const p = okOf(await w.ex.importData(w.ai, { data: out.data, instance: 'p2', preview: true }));
  assert.deepEqual([p.outside.items, p.outside.relays], [1, [relay]]);
  assert.deepEqual(p.outsideDoors.entries, doors.entries);
  assert.match(p.outsideDoors.note, /can send its content outside AIC through Company DB \(relay, connection company-db\), Vendor \(mcp\)/);
  const inside = okOf(await w.ex.importData(w.ai, { data: out.data, instance: 'p2', preview: true, instructions: { select: { subtree: 'n1' } } }));
  assert.equal(inside.outside, undefined, '바깥 자료가 아닌 항목만 들이면 알리지 않는다');
  await w.switchTo('p2');
  const seq = revisionSeq(await w.latest());
  const done = okOf(await w.importReal(out.data));
  assert.deepEqual([done.outside.items, done.outsideDoors.entries], [1, doors.entries]);
  // 함께 작업은 AI 가 들인 것을 바뀐 화면으로 본다(joint-work.md). 사람의 화면이 중개기에서 받아 적은 것은 보지 않는다
  const changes = (after: number) => w.tx((t) => screenChanges(t, after, 'p1', (c) => c.title ?? c.package));
  assert.deepEqual(await changes(seq), { seq: revisionSeq(done.revision), changed: true, screens: [(await changes(seq)).screens[0]], ids: ['p2'], person: false });
  await w.add([{ op: 'node.add', input: { name: 'Received' } }], w.human, { relay: 'Company DB' });
  assert.equal((await changes(revisionSeq(done.revision))).changed, false);
  const cause = (await w.tx((t) => t.revision(done.revision)))!.cause as Record<string, any>;
  assert.deepEqual(cause.relay, relay);
  assert.deepEqual(cause.importData.relays, [relay]);
  // 안전한 쪽: 이 들이기가 바꾼 record 가 모두 표시를 갖는다(n3, n4). 사람의 원래 record(n2)도 그대로다
  const marks = await w.tx(async (t) => (await screenRelayMarks(t, await w.engine.history.view(t, w.ai.participant), 'p2')).marks);
  assert.deepEqual([...marks.keys()].sort(), ['n3', 'n4']);
  assert.ok(marked.revision);
});

/** 임시 이름과 같은 글의 거절에서 맞지 않는 것 하나의 까닭. */
const sameAsTemp = (v: string) => `"${v}" is exactly the temporary name of a new record in this import, and the core cannot tell such text from a reference to that record`;

test('임시 이름과 똑같은 글: 이 들이기가 쓴 임시 이름과 같은 데이터의 글은 바뀌지 않게 data_not_accepted 로 거절하고(미리보기와 실제 들이기), 같은 꼴이라도 쓰지 않은 이름이면 글 그대로 들인다', async () => {
  const w = await setup([list, tree]);
  // 시험 화면의 조작은 $~0, $~1 을 쓰므로 이름과 겹치지 않는다. 받는 쪽의 importData 는 노드마다 $~n1, $~n2 를 쓴다
  await w.add([{ op: 'node.add', input: { name: 'A' } }, { op: 'node.add', input: { name: '$~n2' } }, { op: 'node.add', input: { name: '$~n9' } }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const snapshot = () => w.tx(async (t) => ({ latest: await t.latestRevision(), revisions: (await t.allRevisions()).length }));
  const before = await snapshot();
  // 둘째 항목의 노드가 $~n2 이고 그 이름도 $~n2 다. 코어가 바꾸면 이름이 새 노드의 id 가 된다
  const p = await thrown(w.ex.importData(w.ai, { data: out.data, instance: 'p2', preview: true }), 'INVALID_INPUT', 'data_not_accepted');
  assert.match(p.message, /^Screen p2 \(aic\.ex-tree\): the data does not fit what it takes, so nothing was imported\. 1 problem: n2 name: "\$~n2" is exactly the temporary name of a new record in this import/);
  const details = p.details as { problems: unknown[]; count: number; accepted: { shape: string } };
  assert.deepEqual([details.problems, details.count, details.accepted.shape], [[{ item: 'n2', field: 'name', value: '$~n2', problem: sameAsTemp('$~n2') }], 1, 'list']);
  assert.deepEqual(await snapshot(), before);
  await w.switchTo('p2');
  const switched = await snapshot();
  const real = fail((await w.importReal(out.data)) as never, 'INVALID_INPUT', 'data_not_accepted') as unknown as Record<string, any>;
  assert.equal(real.summary, p.message);
  assert.deepEqual(await snapshot(), switched);
  assert.deepEqual(await w.nodes('p2'), []);
  // 둘째 항목을 빼면 $~n9 는 이 들이기가 쓰지 않은 이름이라 글 그대로 들어간다($~n1, $~n2 만 쓴다)
  const done = okOf(await w.importReal(out.data, { select: { items: ['n1', 'n3'] } }));
  assert.deepEqual(done.ids, { n1: 'n4', n3: 'n5' });
  assert.deepEqual((await w.nodes('p2')).map((x) => [x.id, x.name, x.src]), [['n4', 'A', 'n1'], ['n5', '$~n9', 'n3']]);
});

test('임시 이름과 똑같은 글은 플러그인마다 같다: 트리와 스토리가 목록의 이름을 제목으로 받을 때 그 들이기의 임시 이름($~1.0)과 같은 제목은 거절하고, 쓰지 않은 이름($~7.0)은 글 그대로 둔다', async () => {
  const realTree = runner.load(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/plugin-tree'));
  const w = await setup([list, realTree, story]);
  await w.add([{ op: 'node.add', input: { name: 'Alpha' } }, { op: 'node.add', input: { name: '$~1.0' } }, { op: 'node.add', input: { name: '$~7.0' } }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const map = { name: 'title' };
  /** 그 화면에 들이고 미리보기와 실제 들이기의 거절을 본 뒤, 둘째 항목을 빼고 들인 두 record 의 제목. */
  const check = async (instance: string, pkg: string) => {
    const p = await thrown(w.ex.importData(w.ai, { data: out.data, instance, preview: true, instructions: { map } }), 'INVALID_INPUT', 'data_not_accepted');
    assert.ok(p.message.startsWith(`Screen ${instance} (${pkg}): the data does not fit what it takes, so nothing was imported. 1 problem: n2 title: "$~1.0" is exactly the temporary name`), p.message);
    assert.deepEqual((p.details as { problems: unknown[] }).problems, [{ item: 'n2', field: 'title', value: '$~1.0', problem: sameAsTemp('$~1.0') }]);
    const latest = await w.latest();
    const real = fail((await w.importReal(out.data, { map })) as never, 'INVALID_INPUT', 'data_not_accepted');
    assert.equal(real.summary, p.message);
    assert.equal(await w.latest(), latest);
    const done = okOf(await w.importReal(out.data, { map, select: { items: ['n1', 'n3'] } }));
    const view = await w.tx((t) => w.engine.history.view(t, w.ai.participant));
    return [done.ids.n1, done.ids.n3].map((id: string) => (view.get(id)!.content as { title: string }).title);
  };
  // 트리는 목록을 뿌리 아래에 받고 항목마다 node.add 한 단계라 둘째 항목의 노드가 $~1.0 이다
  await w.switchTo('p2');
  await w.add([{ op: 'node.add', input: { title: 'Root' } }]);
  assert.deepEqual(await check('p2', 'aic.tree'), ['Alpha', '$~7.0']);
  // 스토리는 항목마다 row.add 한 단계라 둘째 항목의 줄이 $~1.0 이다
  await w.switchTo('p3');
  assert.deepEqual(await check('p3', 'aic.story'), ['Alpha', '$~7.0']);
});

test('미리보기도 실제 들이기처럼 기준을 본다: 없는 기준, 옮긴 뒤에 도착한 옛 기준, 내 history 의 끝보다 앞선 기준은 같은 코드와 까닭과 글로 거절하고 아무것도 남기지 않는다. 다른 참여자의 남은 변경이 있어도 같다', async () => {
  const w = await setup([tree, tree]);
  await w.add(SAMPLE);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const beforeSwitch = await w.latest();
  await w.switchTo('p2');
  const switched = await w.latest();
  // AI 가 대상 화면에 쓴다. AI 의 history 의 끝이 옮긴 revision 뒤로 간다. 사람도 쓴다(AI 에게는 아직 합치지 않은 변경)
  await w.add([{ op: 'node.add', input: { name: 'Mine' } }]);
  await w.add([{ op: 'node.add', input: { name: 'Holder' } }], w.human);
  const snapshot = () => w.tx(async (t) => ({ latest: await t.latestRevision(), revisions: (await t.allRevisions()).length }));
  const before = await snapshot();
  const instructions = { select: { subtree: 'n2' } };
  const cases: Array<[string, string, string]> = [
    ['h9999', 'INVALID_INPUT', 'base_unknown'],
    [beforeSwitch, 'INVALID_STATE', 'switched_since_base'],
    [switched, 'STALE_BASE', 'base_behind_own_end'],
  ];
  for (const [base, code, reason] of cases) {
    const p = await thrown(w.ex.importData(w.ai, { data: out.data, preview: true, base, instructions }), code, reason);
    const real = fail((await w.ex.importData(w.ai, { data: out.data, requestId: rid(), base, instructions })) as never, code, reason);
    assert.equal(real.summary, p.message);
  }
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual((await w.nodes('p2')).map((x) => x.name), ['Mine']);
  // 지금의 기준이면 미리보기가 사람의 남은 변경을 합친 상태에서 계획하고, 실제 들이기도 된다
  const base = await w.latest();
  const p = okOf(await w.ex.importData(w.ai, { data: out.data, preview: true, base, instructions }));
  assert.deepEqual([p.base, p.create], [base, { node: 3 }]);
  assert.deepEqual(await snapshot(), before);
  okOf(await w.importReal(out.data, instructions));
});

test('map 의 as lines 와 text: 과정 기록의 decided(글)를 스토리의 lines(글의 목록)로 줄마다 나눠 들이고, 스토리의 lines 를 과정 기록의 decided(글)로 이어 들인다', async () => {
  const processLog = runner.load(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/plugin-process-log'));
  const w = await setup([processLog, story]);
  const items = async (instance: string) => (await w.engine.exchange!.files.read((await w.ex.exportData(w.ai, { instance })).data, w.documentId)).data.items as Array<Record<string, unknown>>;
  // 과정 기록은 글의 줄바꿈을 \n 으로 고치고 앞뒤 빈칸을 빼고 둔다. \r\n 과 끝의 줄바꿈은 shapes.test.ts 가 본다
  await w.add([
    { op: 'log.add', input: { title: 'Storage', decided: 'Keep data files in the temp folder\nDelete them after a day', why: 'They are only for handing over' } },
    { op: 'log.add', input: { title: 'Gaps', decided: 'First\n\nThird' } },
  ]);
  const logOut = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  // as 없이는 글을 글의 목록 칸에 넣지 못한다. 미리보기도 실제 들이기도 거절하고 아무것도 남기지 않는다
  const asIs = { map: { decided: 'lines' } };
  const plain = await thrown(w.ex.importData(w.ai, { data: logOut.data, instance: 'p2', preview: true, instructions: asIs }), 'INVALID_INPUT', 'data_not_accepted');
  assert.deepEqual((plain.details as { problems: Array<Record<string, unknown>> }).problems.map((x) => [x.field, x.problem]), [
    ['lines', '"Keep data files in the temp folder\\nDelete them after a day" is not a list of texts'],
    ['lines', '"First\\n\\nThird" is not a list of texts'],
  ]);
  const latest = await w.latest();
  assert.equal(fail((await w.importReal(logOut.data, asIs)) as never, 'INVALID_INPUT', 'data_not_accepted').summary, plain.message);
  assert.equal(await w.latest(), latest);
  // as lines 는 줄마다 나누고 가운데의 빈 줄은 빈 글로 둔다. why 는 스토리가 받지 않아 코어가 뺀다
  const toStory = { map: { decided: { to: 'lines', as: 'lines' } } };
  const preview = okOf(await w.ex.importData(w.ai, { data: logOut.data, instance: 'p2', preview: true, instructions: toStory }));
  assert.deepEqual(preview.received, { fields: ['title', 'lines'] });
  const done = okOf(await w.importReal(logOut.data, toStory));
  // 코어는 빈 줄을 빈 글로 넘기고, 빈 글 줄을 만들지 않는 스토리가 그것을 빼고 dropped 에 적는다
  assert.deepEqual(done.dropped, [
    { what: 'field why', count: 1, note: 'the target does not take it' },
    { what: 'blank lines and paragraphs', count: 1, note: 'A line or a paragraph needs text, so none was made' },
  ]);
  assert.deepEqual(
    (await items('p2')).map((x) => [x.title, x.lines]),
    [
      ['Storage', ['Keep data files in the temp folder', 'Delete them after a day']],
      ['Gaps', ['First', 'Third']],
    ],
  );

  // 거꾸로: 스토리의 lines 를 as text 로 \n 으로 이어 과정 기록의 decided 로 들인다
  await w.add([{ op: 'row.add', input: { list: 'scene', title: 'Opening', lines: ['Mina waits.', 'The train is late.'] } }]);
  const storyOut = await w.ex.exportData(w.ai, { instance: 'p2' });
  await w.switchTo('p1');
  const toLog = { map: { lines: { to: 'decided', as: 'text' } } };
  const back = okOf(await w.importReal(storyOut.data, toLog));
  assert.equal(Object.keys(back.ids).length, 3);
  assert.deepEqual(
    (await items('p1')).map((x) => [x.title, x.decided]),
    [
      ['Storage', 'Keep data files in the temp folder\nDelete them after a day'],
      ['Gaps', 'First\n\nThird'],
      ['Storage', 'Keep data files in the temp folder\nDelete them after a day'],
      ['Gaps', 'First\nThird'],
      ['Opening', 'Mina waits.\nThe train is late.'],
    ],
  );
});

// -------------------------------------------------------------------------------------------------------------------------------
// AI 가 쓴 데이터(14절, 13절 21번). 내보낸 데이터 id 대신 data_json(인자의 JSON, 1MB 까지)이나 data_file(작업 파일의 JSON)을 준다

/** AI 가 쓴 목록 데이터. 항목 id 는 원본(CLI 의 결과 같은 것)의 열쇠다. */
const written = (items: Array<Record<string, unknown>>) => ({ shape: 'list', fields: { name: 'Task name', color: 'Status color' }, items });

test('AI 가 쓴 데이터(data_json): 객체나 그 글을 받아 데이터 id 와 설명을 준다. 미리보기는 데이터 파일 말고 아무것도 남기지 않고, 실제 들이기는 원인에 written 을 남기며 바깥 표시가 없다', async () => {
  const w = await setup([tree]);
  const data = written([{ id: 'job-1', name: 'Build', color: 'red' }, { id: 'job-2', name: 'Test' }]);
  const snapshot = () => w.tx(async (t) => ({ latest: await t.latestRevision(), revisions: (await t.allRevisions()).length, files: (await t.workFiles()).length }));
  const before = await snapshot();
  const p = okOf(await w.ex.importData(w.ai, { dataJson: data, preview: true }));
  assert.match(p.data, /^data-\d+$/);
  assert.deepEqual([p.preview, p.instance, p.shape, p.items, p.create], [true, 'p1', 'list', 2, { node: 2 }]);
  assert.deepEqual(p.newRecords, [{ type: 'node', label: 'Build' }, { type: 'node', label: 'Test' }]);
  // 설명은 export_data 의 설명과 같은 칸이고, 데이터 id 를 다시 쓰라고 적는다
  const d = p.description as Record<string, any>;
  assert.deepEqual([d.shape, d.counts, d.fields, d.notIncluded, d.parts], ['list', { items: 2 }, data.fields, [], { suggested: 1, unit: 'items' }]);
  assert.deepEqual((d.samples as Array<{ name: string }>).map((s) => s.name), ['Build', 'Test']);
  assert.ok(d.note.startsWith(`Your data is kept in AIC as ${p.data}. To import it again, into another screen, or in parts with the selects in parts, give data: "${p.data}"`), d.note);
  assert.deepEqual(await snapshot(), before);
  const stored = await w.engine.exchange!.files.read(p.data, w.documentId);
  assert.deepEqual(
    [stored.meta.instance, stored.meta.plugin, stored.meta.revision, stored.meta.written, stored.meta.participant, stored.meta.shape],
    [null, null, null, { written: 'text' }, w.ai.participant, 'list'],
  );
  // 같은 JSON 을 글로 주어도 같은 데이터 파일이다
  assert.equal(okOf(await w.ex.importData(w.ai, { dataJson: JSON.stringify(data), preview: true })).data, p.data);
  const base = await w.latest();
  const done = okOf(await w.ex.importData(w.ai, { dataJson: data, requestId: 'same-json', base }));
  assert.equal(done.data, p.data, '미리보기 뒤에 같은 데이터를 주면 그 데이터 파일을 다시 쓴다');
  assert.deepEqual(done.description, p.description);
  assert.deepEqual(done.ids, { 'job-1': 'n1', 'job-2': 'n2' });
  assert.equal(done.newRecords, 'New records: n1(node), n2(node)');
  const cause = (await w.tx((t) => t.revision(done.revision)))!.cause as Record<string, any>;
  assert.deepEqual(cause.importData, { data: p.data, from: { written: 'text' }, instructions: {}, ids: { 'job-1': 'n1', 'job-2': 'n2' } });
  assert.equal(cause.relay, undefined);
  assert.equal(done.outside, undefined);
  const marks = await w.tx(async (t) => (await screenRelayMarks(t, await w.engine.history.view(t, w.ai.participant), 'p1')).marks);
  assert.equal(marks.size, 0, 'apply_operation 처럼 바깥 표시를 붙이지 않는다');
  assert.deepEqual((await w.nodes('p1')).map((x) => [x.id, x.name, x.color ?? null, x.src]), [['n1', 'Build', 'red', 'job-1'], ['n2', 'Test', null, 'job-2']]);
  // 같은 요청을 다시 보내면 같은 응답이다(데이터 파일이 지워졌어도). 같은 요청 id 에 다른 데이터는 REQUEST_ID_REUSED 다
  await w.engine.exchange!.files.remove(p.data);
  assert.deepEqual(await w.ex.importData(w.ai, { dataJson: data, requestId: 'same-json', base }), done);
  fail((await w.ex.importData(w.ai, { dataJson: written([{ id: 'job-1', name: 'Other' }]), requestId: 'same-json', base })) as never, 'REQUEST_ID_REUSED');
  assert.equal(await w.latest(), done.revision);
  // 같은 항목 id 로 다시 쓰면 앞서 만든 record 를 고치고 새 id 는 새로 만든다
  const again = okOf(await w.ex.importData(w.ai, { dataJson: written([{ id: 'job-1', name: 'Build v2' }, { id: 'job-3', name: 'Deploy' }]), requestId: rid(), base: await w.latest() }));
  assert.notEqual(again.data, p.data);
  assert.deepEqual(again.ids, { 'job-1': 'n1', 'job-3': 'n3' });
  assert.equal(again.newRecords, 'New records: n3(node)');
  assert.deepEqual((await w.nodes('p1')).map((x) => [x.id, x.name]), [['n1', 'Build v2'], ['n2', 'Test'], ['n3', 'Deploy']]);
});

test('data_json 의 한도: UTF-8 로 1MB(1048576 바이트)까지 받고 1 바이트라도 넘으면 data_json_too_large 이며 작업 파일(data_file)로 주라고 알린다. 글자 수가 아니라 바이트로 잰다', async () => {
  const w = await setup([tree]);
  assert.equal(DATA_JSON_MAX_BYTES, 1024 * 1024);
  const folder = await w.engine.exchange!.files.folder();
  /** 이름 하나로 그 바이트를 채운 목록의 JSON 글. 한글 한 글자는 UTF-8 로 3 바이트다. */
  const sized = (bytes: number) => {
    const head = '{"shape":"list","fields":{"name":"Name"},"items":[{"id":"big","name":"';
    const tail = '"}]}';
    const room = bytes - Buffer.byteLength(head + tail);
    const text = head + '가'.repeat(Math.floor(room / 3)) + 'x'.repeat(room % 3) + tail;
    assert.equal(Buffer.byteLength(text, 'utf8'), bytes);
    return text;
  };
  const at = okOf(await w.ex.importData(w.ai, { dataJson: sized(DATA_JSON_MAX_BYTES), preview: true }));
  assert.deepEqual([at.items, at.create], [1, { node: 1 }]);
  const files = fs.readdirSync(folder);
  const over = await thrown(w.ex.importData(w.ai, { dataJson: sized(DATA_JSON_MAX_BYTES + 1), preview: true }), 'RESOURCE_LIMIT', 'data_json_too_large');
  assert.deepEqual(over.details, { bytes: DATA_JSON_MAX_BYTES + 1, max: DATA_JSON_MAX_BYTES });
  assert.match(over.message, /^data_json is 1048577 bytes of JSON, over 1048576 bytes \(1MB\), the limit for data written in the argument\. Nothing was imported\./);
  assert.match(over.message, /Write the same JSON to a file in the folder of the target screen \(screen_folder in describe_document\), add it with add_file and give its file id in data_file; a file has no such limit/);
  // 객체로 주어도 그 JSON 의 바이트로 잰다. 글자 수(35 만)는 한도 아래이지만 바이트(105 만)는 넘는다
  const wide = { shape: 'list', fields: {}, items: [{ id: 'k', name: '가'.repeat(350_000) }] };
  assert.ok(JSON.stringify(wide).length < DATA_JSON_MAX_BYTES);
  const obj = await thrown(w.ex.importData(w.ai, { dataJson: wide, preview: true }), 'RESOURCE_LIMIT', 'data_json_too_large');
  assert.equal((obj.details as { bytes: number }).bytes, Buffer.byteLength(JSON.stringify(wide), 'utf8'));
  // 실제 들이기는 apply_operation 과 같은 거절의 답이다. 넘는 데이터는 데이터 파일을 만들지 않고 revision 도 늘지 않는다
  const base = await w.latest();
  const real = fail((await w.ex.importData(w.ai, { dataJson: sized(DATA_JSON_MAX_BYTES + 1), requestId: rid(), base })) as never, 'RESOURCE_LIMIT', 'data_json_too_large');
  assert.equal(real.summary, over.message);
  assert.equal(await w.latest(), base);
  assert.deepEqual(fs.readdirSync(folder), files);
});

test('AI 가 쓴 데이터의 거절: JSON 이 아니거나, 뼈대가 틀리거나, 항목 id 가 없거나 겹치면 data_invalid 이고 고칠 것을 적는다. 데이터 파일을 만들지 않고 미리보기와 실제 들이기가 같다', async () => {
  const w = await setup([tree]);
  const folder = await w.engine.exchange!.files.folder();
  const files = fs.readdirSync(folder);
  const cases: Array<[unknown, RegExp]> = [
    ['{"shape":"list",', /^data_json is not data in an AIC JSON shape: it is not JSON \(.+\)\. Nothing was imported\./],
    [{ shape: 'list', fields: {}, items: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }] }, /^data_json is not data in an AIC JSON shape: id a appears twice\. Nothing was imported\. Write it like export_data data/],
    [{ shape: 'list', fields: {}, items: [{ id: 'a', name: 'A' }, { name: 'B' }] }, /: each list item must have an id \(non-empty text\)\. Nothing was imported/],
    [{ shape: 'tree', fields: {}, roots: [{ id: 'r', children: [{ id: '' }] }] }, /: each tree item must have an id/],
    [{ shape: 'graph', fields: {}, nodes: [{ id: 'n', name: 'N' }], edges: [{ id: 'e', from: 'n' }] }, /: edge e must have from and to \(text\)/],
    [{ shape: 'rows', fields: {}, items: [] }, /: shape must be one of tree, table, graph, list, file/],
    [{ shape: 'list', items: [] }, /: fields must be an object/],
    [{ shape: 'table', fields: {}, columns: [{ key: 'name', name: 'Name', type: 'text' }], rows: [['a']], rowIndex: [0] }, /: rowIndex is made by the core when it cuts rows/],
    [{ shape: 'file', fields: {}, files: [{ key: 'p', name: 'p.png', mediaType: 'image/png', bytes: 3 }] }, /: file p has no work file id \(file\)/],
    [{ shape: 'file', fields: {}, files: [{ key: 'p', file: 'file-40' }] }, /: file-40 is not a work file of this work\. Add the file with add_file first/],
  ];
  for (const [dataJson, pattern] of cases) {
    const p = await thrown(w.ex.importData(w.ai, { dataJson, preview: true }), 'INVALID_INPUT', 'data_invalid');
    assert.match(p.message, pattern);
    assert.match(p.message, /Give every item an id that is unique in the data and stays the same for the same item of the source \(a file name or a row key, for example\), so that importing it again updates the records made before$/);
    const base = await w.latest();
    const real = fail((await w.ex.importData(w.ai, { dataJson, requestId: rid(), base })) as never, 'INVALID_INPUT', 'data_invalid');
    assert.equal(real.summary, p.message);
    assert.equal(await w.latest(), base);
  }
  assert.deepEqual(fs.readdirSync(folder), files, '틀린 데이터는 데이터 파일을 만들지 않는다');
  assert.match((await thrown(w.ex.importData(w.ai, { dataJson: 42, preview: true }), 'INVALID_INPUT', 'data_invalid')).message, /^data_json must be the data itself/);
  // 데이터는 셋 가운데 하나만 준다
  assert.match((await thrown(w.ex.importData(w.ai, { preview: true }), 'INVALID_INPUT')).message, /^Give the data to import: data is a data id from export_data or from an earlier import_data, data_json is data you wrote/);
  assert.match((await thrown(w.ex.importData(w.ai, { data: 'data-1', dataJson: written([]), preview: true }), 'INVALID_INPUT')).message, /^Give only one of data, data_json and data_file/);
  assert.match((await thrown(w.ex.importData(w.ai, { dataJson: written([]), dataFile: 'file-1', preview: true }), 'INVALID_INPUT')).message, /^Give only one of/);
});

test('AI 가 쓴 데이터(data_file): 작업 파일의 JSON 을 코어의 작업 파일 읽기로 읽고 원인에는 그 파일 id 만 남긴다. 글로 준 것과 같은 항목 id 면 앞서 만든 record 를 고친다. 작업 폴더의 큰 파일도 새 한도 없이 읽고, 읽지 못하면 경로 없이 알린다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-written-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-written-data-'));
  try {
    const w = await setup([tree]);
    const workFiles = new WorkFiles(w.engine, w.reads);
    const put = async (name: string, content: string | Buffer) => {
      const f = path.join(dir, name);
      fs.writeFileSync(f, content);
      return (await workFiles.add(w.ai, f, name)).file;
    };
    // 글로 먼저 들인다
    const first = okOf(await w.ex.importData(w.ai, { dataJson: written([{ id: 'job-1', name: 'Build' }, { id: 'job-2', name: 'Test' }]), requestId: rid(), base: await w.latest() }));
    assert.deepEqual(first.ids, { 'job-1': 'n1', 'job-2': 'n2' });
    // 같은 원본의 새 결과를 JSON 파일로 준다(앞의 BOM 은 글로 풀 때 빠진다)
    const json = await put('cli.json', `﻿${JSON.stringify(written([{ id: 'job-2', name: 'Test v2', color: 'green' }, { id: 'job-3', name: 'Deploy' }]))}`);
    const p = okOf(await w.ex.importData(w.ai, { dataFile: json.id, preview: true }));
    assert.deepEqual([p.create, p.change, p.description.counts], [{ node: 1 }, { node: 1 }, { items: 2 }]);
    const done = okOf(await w.ex.importData(w.ai, { dataFile: json.id, requestId: rid(), base: await w.latest() }));
    assert.equal(done.data, p.data);
    assert.deepEqual(done.ids, { 'job-2': 'n2', 'job-3': 'n3' });
    assert.equal(done.newRecords, 'New records: n3(node)');
    const cause = (await w.tx((t) => t.revision(done.revision)))!.cause as Record<string, any>;
    assert.deepEqual(cause.importData.from, { written: 'file', file: json.id });
    assert.deepEqual((await w.engine.exchange!.files.read(done.data, w.documentId)).meta.written, { written: 'file', file: json.id });
    assert.deepEqual((await w.nodes('p1')).map((x) => [x.id, x.name, x.color ?? null]), [['n1', 'Build', null], ['n2', 'Test v2', null], ['n3', 'Deploy', null]]);
    // 파일 항목은 작업 파일을 가리키고, 형식과 바이트는 작업 파일의 것이다
    const png = await put('chart.png', fs.readFileSync(w.engine.exchange!.files.sidecarFile((await w.engine.exchange!.files.read((await w.ex.exportData(w.ai, { instance: 'p1', picture: { format: 'png' } })).data, w.documentId)).meta, 'picture')!));
    const pic = okOf(await w.ex.importData(w.ai, { dataJson: { shape: 'file', fields: {}, files: [{ key: 'chart', file: png.id, mediaType: 'text/plain', bytes: 1 }] }, preview: true }));
    assert.deepEqual(pic.description.samples, [{ key: 'chart', file: png.id, mediaType: 'image/png', bytes: png.bytes, name: 'chart.png', width: png.width, height: png.height }]);
    assert.deepEqual(pic.create, { node: 1 });
    // 거절. 작업 파일 id 의 모양이 아니거나, 이 작업에 없거나, 글이 아니거나, 뼈대가 틀린 파일
    assert.match((await thrown(w.ex.importData(w.ai, { dataFile: '../cli.json', preview: true }), 'INVALID_INPUT', 'data_invalid')).message, /^data_file must be the id of a work file of this work, such as file-7/);
    assert.match((await thrown(w.ex.importData(w.ai, { dataFile: 'file-999', preview: true }), 'TARGET_NOT_FOUND', 'data_file_not_found')).message, /^Work file file-999 is not in this work/);
    const bin = await put('blob.bin', Buffer.from([0, 1, 2, 3, 255, 254, 0, 0, 7, 9]));
    assert.match((await thrown(w.ex.importData(w.ai, { dataFile: bin.id, preview: true }), 'INVALID_INPUT', 'data_invalid')).message, new RegExp(`^Work file ${bin.id} \\(blob\\.bin, .+\\) is not text`));
    const broken = await put('broken.json', '{"shape":"list","fields":{},"items":[{"id":"a"},{"id":"a"}]}');
    assert.match((await thrown(w.ex.importData(w.ai, { dataFile: broken.id, preview: true }), 'INVALID_INPUT', 'data_invalid')).message, new RegExp(`^data_file ${broken.id} is not data in an AIC JSON shape: id a appears twice`));

    // 작업 폴더를 쓰는 코어에서 10MB(여기서는 낮춘 한도)를 넘는 JSON 파일. 작업 파일의 규칙대로 폴더에 두고, 들일 때 폴더와 견준 뒤 흘려 읽는다
    w.engine.workFolders = new WorkFolders(w.engine, { data, computer: 'c'.repeat(32), settleMs: 50, settleMaxMs: 500 });
    w.engine.fileLimits = { ...w.engine.fileLimits, largeBytes: 256 };
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `job-${i + 1}`, name: `Job ${i + 1}` }));
    const bigJson = await put('big.json', JSON.stringify(written(many)));
    const bigRow = await w.tx((t) => t.workFile(bigJson.id));
    assert.deepEqual([bigRow!.location, bigRow!.bytes > 256], ['folder', true]);
    const big = okOf(await w.ex.importData(w.ai, { dataFile: bigJson.id, requestId: rid(), base: await w.latest() }));
    assert.deepEqual([big.ids['job-1'], big.ids['job-2'], big.ids['job-3'], big.ids['job-4']], ['n1', 'n2', 'n3', 'n4']);
    assert.equal((await w.nodes('p1')).length, 40);
    // 폴더에서 사라진 파일과 폴더 밖에서 바뀐 파일은 경로 없이 알린다
    const folder = (await w.engine.workFolders.folderOf(w.documentId))!;
    const gone = await put('gone.json', JSON.stringify(written(many.map((x) => ({ ...x, name: `${x.name} gone` })))));
    const goneRow = (await w.tx((t) => t.workFile(gone.id)))!;
    fs.rmSync(path.join(folder, goneRow.path!));
    const missing = await thrown(w.ex.importData(w.ai, { dataFile: gone.id, preview: true }), 'INVALID_STATE', 'folder_file_missing');
    assert.equal(missing.message, `Work file ${gone.id} was not read as data, because it is missing from the work folder. Ask the person to put it back, or write the JSON file again and add it with add_file. Nothing was imported`);
    assert.equal(missing.details, undefined);
    const changed = await put('changed.json', JSON.stringify(written(many.map((x) => ({ ...x, name: `${x.name} changed` })))));
    const changedRow = (await w.tx((t) => t.workFile(changed.id)))!;
    fs.writeFileSync(path.join(folder, changedRow.path!), JSON.stringify(written([{ id: 'other', name: 'Written outside AIC' }])));
    const outside = await thrown(w.ex.importData(w.ai, { dataFile: changed.id, preview: true }), 'INVALID_STATE', 'folder_file_changed');
    for (const e of [missing, outside]) {
      assert.ok(!e.message.includes(folder) && !e.message.includes('aic-files') && !e.message.includes('.json'), e.message);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('AI 가 쓴 데이터를 나눠 들이기: 그래프를 글로 한 번 주고 응답의 데이터 id 로 뒤 부분을 들이면, 뒤 부분의 선이 앞 부분의 노드를 가리킨다', async () => {
  const w = await setup([graph]);
  const data = {
    shape: 'graph',
    fields: { name: 'Service name', label: 'What the call does' },
    nodes: [{ id: 'api', name: 'API' }, { id: 'db', name: 'DB' }, { id: 'queue', name: 'Queue' }, { id: 'worker', name: 'Worker' }],
    edges: [{ id: 'api-db', from: 'api', to: 'db', label: 'reads' }, { id: 'db-queue', from: 'db', to: 'queue', label: 'feeds' }, { id: 'queue-worker', from: 'queue', to: 'worker', label: 'runs' }],
  };
  const one = okOf(await w.ex.importData(w.ai, { dataJson: data, instructions: { select: { nodes: ['api', 'db'] } }, requestId: rid(), base: await w.latest() }));
  assert.deepEqual(one.ids, { api: 'n1', db: 'n2', 'api-db': 'e1' });
  assert.deepEqual(one.description.counts, { nodes: 4, edges: 3 });
  const two = okOf(await w.ex.importData(w.ai, { data: one.data, instructions: { select: { nodes: ['queue', 'worker'] } }, requestId: rid(), base: await w.latest() }));
  assert.deepEqual(two.ids, { queue: 'n3', worker: 'n4', 'db-queue': 'e2', 'queue-worker': 'e3' });
  assert.equal(two.data, one.data);
  assert.equal(two.description, undefined, '데이터 id 로 들이면 설명을 다시 싣지 않는다');
  const view = await w.tx((t) => w.engine.history.view(t, w.ai.participant));
  assert.deepEqual(view.get('e2')!.content, { from: 'n2', to: 'n3', label: 'feeds', src: 'db-queue' }, '앞 부분의 DB(n2)를 가리킨다');
  const cause = (await w.tx((t) => t.revision(two.revision)))!.cause as Record<string, any>;
  assert.deepEqual([cause.importData.data, cause.importData.from], [one.data, { written: 'text' }]);
});

test('데이터 파일을 만든 뒤의 거절은 그 데이터 id 를 붙여 같은 데이터를 다시 보내지 않고 고쳐 부르게 한다(미리보기와 실제 들이기). 데이터 id 로 준 들이기의 거절에는 붙이지 않는다', async () => {
  const w = await setup([tree]);
  const data = written([{ id: 'a', name: 'Pink', color: 'pink' }]);
  const p = await thrown(w.ex.importData(w.ai, { dataJson: data, preview: true }), 'INVALID_INPUT', 'data_not_accepted');
  const details = p.details as { data: string; count: number; problems: unknown[] };
  assert.match(details.data, /^data-\d+$/);
  assert.equal(details.count, 1, '원래의 details 는 그대로 둔다');
  assert.ok(p.message.startsWith('Screen p1 (aic.ex-tree): the data does not fit what it takes, so nothing was imported. 1 problem: a color'), p.message);
  assert.ok(p.message.endsWith(`. The data you gave is kept in AIC as ${details.data}; call again with data: "${details.data}" instead of sending it again`), p.message);
  const base = await w.latest();
  const real = fail((await w.ex.importData(w.ai, { dataJson: data, requestId: rid(), base })) as never, 'INVALID_INPUT', 'data_not_accepted');
  assert.equal((real.details as { data: string }).data, details.data);
  assert.equal(real.summary, p.message);
  assert.equal(await w.latest(), base);
  // 데이터 id 로 고쳐 부르면 들어간다
  const done = okOf(await w.ex.importData(w.ai, { data: details.data, instructions: { map: { color: { to: 'color', values: { red: 'red' }, else: 'gray' } } }, requestId: rid(), base }));
  assert.deepEqual([done.data, done.ids], [details.data, { a: 'n1' }]);
  const plain = await thrown(w.ex.importData(w.ai, { data: details.data, preview: true }), 'INVALID_INPUT', 'data_not_accepted');
  assert.ok(!plain.message.includes('kept in AIC'), plain.message);
});
