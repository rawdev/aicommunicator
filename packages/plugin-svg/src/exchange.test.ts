// SVG 그림의 내보내기(plugin-guide 3.12절, draft_plugin_exchange.md). 내보내기의 모양과 칸, 그리는 차례, 범위(전체, records, 선택), 감싼 묶음의
// 배치와 투명도를 부품에 적는 것, notIncluded 를 실제 코어 엔진과 넘기기(Exchanges)로 본다. 이 화면은 데이터를 들이지 않는다. 애니메이션 화면으로
// 옮기는 시험은 plugin-animation/src/exchange.test.ts 에 있다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { StateSnapshot } from '@aic/plugin-sdk';
import { Exchanges, pluginSnapshot, type AicError } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { pluginDir, svgPlugin } from './load.ts';

let n = 0;
const rid = () => `svg-x-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };

/** SVG 그림 하나뿐인 작업(p1). exported 는 내보낸 데이터를, share 는 사람이 보낸 선택의 id 를 돌려준다. */
async function setup() {
  const w = await world('sqlite::memory:', [svgPlugin]);
  const concepts = new ConceptScreens(w.engine, w.reads);
  const ex = new Exchanges(w.engine, w.reads, concepts, new WorkFiles(w.engine, w.reads));
  const add = async (steps: Step[]) => ok(await w.apply(w.ai, await w.latest(), steps));
  const exported = async (scope?: Record<string, unknown>) =>
    (await w.engine.exchange!.files.read((await ex.exportData(w.ai, { instance: 'p1', ...(scope ? { scope } : {}) } as never)).data, w.documentId)).data as Record<string, any>;
  const share = async (payload: Record<string, unknown>, records: string[]) => {
    const r = (await concepts.shareSelection(w.human, null, { base: await w.latest(), payload: { format: 'aic.svg/selection-1', rev: 'x', ...payload }, records, said: 'this' } as never)) as { selection?: string };
    assert.ok(r.selection, JSON.stringify(r));
    return r.selection;
  };
  const snap = (): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
  return { ...w, ex, concepts, add, exported, share, snap };
}
type W = Awaited<ReturnType<typeof setup>>;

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

/** 샘플(packages/plugin-svg/samples)의 조작을 차례로 보내 그 그림을 만든다. */
async function sample(w: W, file: string) {
  const j = JSON.parse(fs.readFileSync(path.join(pluginDir, 'samples', file), 'utf8')) as { revisions: Array<{ operations?: Step[] }> };
  for (const r of j.revisions) if (r.operations) await w.add(r.operations);
}

const ids = (d: Record<string, any>) => (d.items as Array<{ id: string }>).map((x) => x.id);
const item = (d: Record<string, any>, id: string) => (d.items as Array<Record<string, any>>).find((x) => x.id === id)!;
const FIELDS = ['kind', 'name', 'parent', 'shape', 'x', 'y', 'w', 'h', 'rx', 'cx', 'cy', 'r', 'ry', 'x1', 'y1', 'x2', 'y2', 'points', 'd', 'fill', 'stroke', 'strokeWidth', 'opacity', 'place', 'canvas'];
const IDENTITY = { move: [0, 0], rotate: 0, scale: [1, 1], pivot: null };

test('describe().data: 내보내기만 list 로 밝히고 들이기는 없다. 코어가 선언을 그대로 받고(dataNotice 없음) 이 화면으로 들이기는 코어가 막는다', async () => {
  const w = await setup();
  const d = await w.reads.describeDocument(w.ai);
  const row = d.instances.find((i) => i.id === 'p1') as unknown as Record<string, unknown>;
  assert.equal(row.exports, 'list');
  assert.equal('imports' in row, false);
  // 선언은 기본 describe_document 에 싣지 않고 guides: [패키지] 로 받는 전체 사용법에 있다(rawdev 2026-12-10)
  assert.equal((d.guides as Array<Record<string, any>>).find((g) => g.package === 'aic.svg')!.data, undefined);
  const guide = ((await w.reads.describeForms(w.ai, { guides: ['aic.svg'] })).guides as Array<Record<string, any>>).find((g) => g.package === 'aic.svg')!;
  assert.equal(guide.dataNotice, undefined);
  assert.deepEqual(Object.keys(guide.data.exports.fields), FIELDS);
  assert.equal(guide.data.exports.shape, 'list');
  assert.equal(guide.data.imports, undefined);
  const desc = runner.call(svgPlugin, 'describe', []) as unknown as { aiGuide: string; data: Record<string, unknown> };
  assert.deepEqual(Object.keys(desc.data), ['exports']);
  assert.match(desc.aiGuide, /Moving data to other screens: export_data gives a list of the parts in drawing order \(a group before the parts inside it\)/);
  assert.match(desc.aiGuide, /The Animation screen \(aic\.animation\) takes this list with import_data as it is/);
  assert.match(desc.aiGuide, /This screen does not import data\./);

  await sample(w, 'rocket-icon.json');
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await thrown(w.ex.importData(w.ai, { data: out.data, instance: 'p1', preview: true }), 'UNSUPPORTED_CAPABILITY', 'import_unsupported');
});

test('내보내기 전체: 샘플(로켓 아이콘)의 부품이 그리는 차례대로이고 묶음이 안의 부품보다 앞이다. 칸의 값은 record 와 같고 선에는 채움이 없다', async () => {
  const w = await setup();
  await sample(w, 'rocket-icon.json');
  const d = await w.exported();
  assert.equal(d.shape, 'list');
  assert.deepEqual(ids(d), ['pt1', 'pt2', 'pt3', 'pt4', 'pt5', 'pt6', 'pt7', 'pt8', 'pt9', 'pt10', 'pt11', 'pt12', 'pt13', 'pt16', 'pt14', 'pt15']);
  assert.deepEqual(d.canvas, { width: 64, height: 64 });
  assert.deepEqual(d.notIncluded, []);
  assert.deepEqual(item(d, 'pt3'), { id: 'pt3', kind: 'group', name: '불꽃', opacity: 1, place: { move: [0, 0], rotate: 0, scale: [1, 2], pivot: [32, 46] } });
  assert.deepEqual(item(d, 'pt4'), { id: 'pt4', kind: 'shape', name: '바깥 불꽃', parent: 'pt3', shape: 'path', d: 'M 25 46 Q 32 63 39 46 Z', fill: '#ff9800', stroke: 'none', strokeWidth: 1, opacity: 1, place: IDENTITY });
  assert.deepEqual(item(d, 'pt10'), { id: 'pt10', kind: 'shape', name: '가운데 날개', shape: 'rect', x: 31, y: 36, w: 2, h: 13, rx: 1, fill: '#bf360c', stroke: 'none', strokeWidth: 1, opacity: 1, place: IDENTITY });
  assert.deepEqual(item(d, 'pt12'), { id: 'pt12', kind: 'shape', name: '반짝임 세로', parent: 'pt11', shape: 'line', x1: 11, y1: 9, x2: 11, y2: 17, stroke: '#fbc02d', strokeWidth: 1.5, opacity: 1, place: IDENTITY });
  // 모든 항목의 칸이 밝힌 칸 안이고, 값이 record 와 같다
  const s = await w.snap();
  for (const x of d.items as Array<Record<string, any>>) {
    for (const k of Object.keys(x)) assert.ok(k === 'id' || FIELDS.includes(k), `${x.id}: ${k}`);
    const c = s.records[x.id].content as Record<string, any>;
    assert.equal(x.kind, c.kind);
    assert.deepEqual(x.place, c.place);
    assert.equal(x.opacity, c.opacity);
    if (c.kind === 'shape') {
      for (const [k, v] of Object.entries(c.geo)) assert.deepEqual(x[k], v, `${x.id}.${k}`);
      assert.equal(x.stroke, c.stroke ?? 'none');
      assert.equal(x.fill, c.shape === 'line' ? undefined : (c.fill ?? 'none'));
    }
  }

  // 마당의 고양이: 묶음 안의 묶음(pt57 안의 pt58, pt71 안의 꽃 셋)과 이름표(노드) 하나
  const w2 = await setup();
  await sample(w2, 'yard-cat.json');
  const cat = await w2.exported();
  assert.equal(cat.items.length, 71);
  assert.deepEqual([item(cat, 'pt58').parent, item(cat, 'pt34').parent, item(cat, 'pt64').parent, item(cat, 'pt66').parent], ['pt57', 'pt58', 'pt66', 'pt71']);
  assert.ok(ids(cat).indexOf('pt57') < ids(cat).indexOf('pt58') && ids(cat).indexOf('pt58') < ids(cat).indexOf('pt34'));
  assert.deepEqual(cat.canvas, { width: 512, height: 512 });
  assert.deepEqual(cat.notIncluded, [{ what: 'nodes (named places)', count: 1 }]);
});

test('records 범위: 고른 부품마다 그 안의 부품 전부이고 겹친 고르기는 한 번만 낸다. 부품이 아닌 id 는 거절한다', async () => {
  const w = await setup();
  await sample(w, 'yard-cat.json');
  const d = await w.exported({ records: ['pt36', 'pt71', 'pt58'] });
  assert.deepEqual(ids(d), ['pt58', 'pt34', 'pt35', 'pt36', 'pt37', 'pt38', 'pt39', 'pt40', 'pt41', 'pt42', 'pt43', 'pt44', 'pt45', 'pt46', 'pt47', 'pt48', 'pt49', 'pt50', 'pt71', 'pt62', 'pt59', 'pt60', 'pt61', 'pt66', 'pt63', 'pt64', 'pt65', 'pt70', 'pt67', 'pt68', 'pt69']);
  // pt58 을 감싼 pt57 은 내보내지 않으므로 parent 가 없다. pt57 의 배치는 그대로라 pt58 의 배치도 그대로다
  assert.equal(item(d, 'pt58').parent, undefined);
  assert.deepEqual(item(d, 'pt58').place, { move: [0, 0], rotate: 0, scale: [1.25, 1.25], pivot: [256, 296] });
  assert.equal(item(d, 'pt62').parent, 'pt71');
  assert.deepEqual(d.notIncluded, [
    { what: 'nodes (named places)', count: 1 },
    { what: 'groups around the exported parts', count: 1, note: 'Their placement and opacity are written into the exported parts, so the parts look the same' },
  ]);
  const bad = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['nd1'] } }), 'INVALID_INPUT');
  assert.match(bad.message, /nd1 is a node, not a part/);
});

test('감싼 묶음: 묶음 없이 내보낸 부품에는 그 묶음들의 배치와 투명도를 적는다. part.ungroup 으로 풀었을 때의 부품과 같다', async () => {
  const w = await setup();
  await sample(w, 'yard-cat.json');
  await w.add([
    { op: 'part.set', input: { part: 'pt71', opacity: 0.5 } },
    { op: 'part.set', input: { part: 'pt66', opacity: 0.8 } },
    { op: 'part.place', input: { part: 'pt71', move: [10, -20], rotate: 15 } },
  ]);
  const d = await w.exported({ records: ['pt64', 'pt60'] });
  assert.deepEqual(ids(d), ['pt60', 'pt64']);
  assert.deepEqual(d.notIncluded.find((x: { what: string }) => x.what === 'groups around the exported parts').count, 3);
  // 같은 그림에서 묶음을 바깥부터 풀면 부품이 같은 모습으로 맨 위 층에 남는다. 그 부품의 배치와 투명도가 내보낸 값이다
  await w.add([{ op: 'part.ungroup', input: { part: 'pt71' } }]);
  await w.add([{ op: 'part.ungroup', input: { part: 'pt66' } }, { op: 'part.ungroup', input: { part: 'pt62' } }]);
  const s = await w.snap();
  for (const id of ['pt60', 'pt64']) {
    const c = s.records[id].content as Record<string, any>;
    assert.equal(c.parent, null);
    const x = item(d, id);
    assert.equal(x.opacity, c.opacity, id);
    assert.equal(x.place.rotate, c.place.rotate, id);
    for (const k of ['move', 'scale', 'pivot']) (x.place[k] ?? []).forEach((v: number, i: number) => assert.ok(Math.abs(v - c.place[k][i]) < 1e-6, `${id}.${k}: ${x.place[k]} / ${c.place[k]}`));
  }
  assert.deepEqual([item(d, 'pt64').opacity, item(d, 'pt60').opacity], [0.4, 0.5]);
});

test('감싼 묶음: 돌림과 가로세로 다른 크기가 섞여 배치 하나로 적지 못하면 부품의 배치를 그대로 두고 notIncluded 에 적는다', async () => {
  const w = await setup();
  await w.add([
    { op: 'canvas.start', input: { width: 100, height: 100, reason: 'test' } },
    { op: 'part.add', input: { shape: 'rect', x: 10, y: 10, w: 20, h: 10, fill: '#ff0000' } },
  ]);
  await w.add([{ op: 'part.place', input: { part: 'pt1', rotate: 30 } }, { op: 'part.group', input: { parts: ['pt1'], name: 'G' } }]);
  await w.add([{ op: 'part.place', input: { part: 'pt2', scale: [2, 1] } }]);
  const own = ((await w.snap()).records.pt1.content as { place: unknown }).place;
  const d = await w.exported({ records: ['pt1'] });
  assert.deepEqual(item(d, 'pt1').place, own);
  assert.deepEqual(d.notIncluded, [
    { what: 'groups around the exported parts', count: 1, note: 'Their placement and opacity are written into the exported parts, so the parts look the same' },
    { what: 'group placements', count: 1, note: 'Not written into these parts: rotation mixed with unequal horizontal and vertical scales cannot be one placement. Export the group too' },
  ]);
  // 묶음째 내보내면 적을 것이 없다
  const whole = await w.exported({ records: ['pt2'] });
  assert.deepEqual([ids(whole), whole.notIncluded], [['pt2', 'pt1'], []]);
});

test('선택 범위: 누른 부품, 함께 고른 부품, 영역(화면이 적은 부품, 없으면 지금 걸친 도형), 점(맨 위 도형)을 읽는다. 지워졌으면 TARGET_NOT_FOUND', async () => {
  const w = await setup();
  await sample(w, 'rocket-icon.json');
  const by = async (payload: Record<string, unknown>, records: string[]) => w.exported({ selection: await w.share(payload, records) });

  const one = await by({ kind: 'part', part: 'pt14', groups: ['pt16'] }, ['pt14']);
  assert.deepEqual(ids(one), ['pt14']);
  assert.equal(item(one, 'pt14').parent, undefined);
  assert.deepEqual(item(one, 'pt14').place, { move: [-2, 10], rotate: 0, scale: [1, 1], pivot: null });

  assert.deepEqual(ids(await by({ kind: 'parts', parts: ['pt4', 'pt3'] }, ['pt4', 'pt3'])), ['pt3', 'pt4', 'pt5']);
  assert.deepEqual(ids(await by({ kind: 'area', area: { x: 0, y: 0, w: 64, h: 64 }, parts: ['pt8', 'pt7'] }, ['pt8', 'pt7'])), ['pt7', 'pt8']);
  assert.deepEqual(ids(await by({ kind: 'area', area: { x: 26, y: 18, w: 12, h: 12 } }, [])), ['pt6', 'pt7', 'pt8', 'pt9']);
  assert.deepEqual(ids(await by({ kind: 'point', point: { x: 32, y: 24 } }, [])), ['pt8']);
  assert.deepEqual(ids(await by({ kind: 'point', point: { x: 32, y: 24 }, parts: ['pt7'] }, ['pt7'])), ['pt7']);
  // 읽지 못하는 선택은 records 를 쓴다
  assert.deepEqual(ids(await by({ format: 'other/selection', kind: 'nothing' }, ['pt11'])), ['pt11', 'pt12', 'pt13']);

  const empty = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: await w.share({ kind: 'area', area: { x: 58, y: 58, w: 4, h: 4 } }, []) } }), 'INVALID_INPUT');
  assert.match(empty.message, /The selection has no part/);
  const sel = await w.share({ kind: 'part', part: 'pt14' }, ['pt14']);
  await w.add([{ op: 'part.remove', input: { part: 'pt14' } }]);
  const gone = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: sel } }), 'TARGET_NOT_FOUND');
  assert.match(gone.message, /removed since: pt14/);
});

test('그림이 없으면 내보낼 것이 없다(INVALID_STATE)', async () => {
  const w = await setup();
  const r = runner.call(svgPlugin, 'exportData', [await w.snap(), { scope: null }]) as Record<string, any>;
  assert.deepEqual([r.error, r.summary], ['INVALID_STATE', 'There is no picture yet. There is nothing to export']);
});
