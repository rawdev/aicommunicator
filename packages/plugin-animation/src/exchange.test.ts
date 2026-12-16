// 애니메이션의 넘기기(plugin-guide 3.12절, draft_plugin_exchange.md). SVG 그림(aic.svg)의 샘플을 넘기기로 빈 애니메이션에 옮기면 0초를 저장한 SVG 가
// SVG 그림을 저장한 SVG 와 같은지, 애니메이션끼리 키프레임까지 옮기는 것, 범위(전체, records, 선택), 넣는 방법(append, group), 다시 들이기(ctx.imported),
// 나눠 들이기, 버린 것(dropped)을 실제 코어 엔진과 넘기기(Exchanges)로 본다. 실제 들이기는 코어가 validate 를 돌린 뒤 revision 하나로 남기므로 ok 이면
// 검사를 통과한 것이다. 거절, 한도, 큰 들이기, 조작을 하나씩 보낸 것과 같은지는 실행기에 바로 불러 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ExchangeData, StateSnapshot } from '@aic/plugin-sdk';
import { Exchanges, pluginSnapshot, Switches, type AicError, type LoadedPlugin } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { pluginDir as svgDir, svgPlugin } from '../../plugin-svg/src/load.ts';
import { animationPlugin } from './load.ts';

let n = 0;
const rid = () => `anim-x-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };

/** 작업 하나. 첫 플러그인이 p1(편집 인스턴스)이고 나머지를 차례로 p2, p3 으로 더한다. */
async function setup(plugins: LoadedPlugin[] = [animationPlugin, animationPlugin]) {
  const w = await world('sqlite::memory:', plugins);
  for (const p of plugins.slice(1)) ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: p.manifest.id }));
  const concepts = new ConceptScreens(w.engine, w.reads);
  const ex = new Exchanges(w.engine, w.reads, concepts, new WorkFiles(w.engine, w.reads));
  const add = async (steps: Step[]) => ok(await w.apply(w.ai, await w.latest(), steps));
  const switchTo = async (to: string) => {
    const r = await new Switches(w.engine).propose(w.human, { requestId: rid(), base: await w.latest(), to });
    assert.equal(r.ok && (r as { switched?: boolean }).switched, true, JSON.stringify(r));
  };
  const data = async (id: string) => (await w.engine.exchange!.files.read(id, w.documentId)).data as Record<string, any>;
  const exported = async (instance: string, scope?: Record<string, unknown>) => data((await ex.exportData(w.ai, { instance, ...(scope ? { scope } : {}) } as never)).data);
  const records = async (instance: string, type: string) => {
    const view = await w.tx((t) => w.engine.history.view(t, w.ai.participant));
    return [...view.values()].filter((r) => r.owner === instance && r.type === type).map((r) => ({ id: r.id, ...(r.content as Record<string, unknown>) }) as Record<string, any>);
  };
  const preview = (d: string, instance: string, instructions?: Record<string, unknown>) =>
    ex.importData(w.ai, { data: d, instance, preview: true, ...(instructions ? { instructions } : {}) }) as Promise<Record<string, any>>;
  const importReal = async (d: string, instructions?: Record<string, unknown>) =>
    okOf(await ex.importData(w.ai, { data: d, requestId: rid(), base: await w.latest(), ...(instructions ? { instructions } : {}) }));
  /** 화면의 출력을 AI 가 저장한 파일(save_output)의 글. */
  const saved = async (instance: string, input: Record<string, unknown>) => {
    const r = (await concepts.saveOutputByAi(w.ai, instance, input as never)) as { output?: string };
    assert.ok(r.output, JSON.stringify(r));
    const f = await concepts.outputFile(w.ai, r.output);
    assert.ok(f && Buffer.isBuffer(f.body));
    return (f.body as Buffer).toString('utf8');
  };
  const share = async (payload: Record<string, unknown>, records: string[]) => {
    const r = (await concepts.shareSelection(w.human, null, { base: await w.latest(), payload: { format: 'aic.animation/selection-1', rev: 'x', at: 0, ...payload }, records, said: 'this' } as never)) as { selection?: string };
    assert.ok(r.selection, JSON.stringify(r));
    return r.selection;
  };
  const snap = (): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
  return { ...w, ex, concepts, add, switchTo, data, exported, records, preview, importReal, saved, share, snap };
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

/** SVG 그림의 샘플(packages/plugin-svg/samples)의 조작을 차례로 보내 그 그림을 만든다. */
async function svgSample(w: W, file: string) {
  const j = JSON.parse(fs.readFileSync(path.join(svgDir, 'samples', file), 'utf8')) as { revisions: Array<{ operations?: Step[] }> };
  for (const r of j.revisions) if (r.operations) await w.add(r.operations);
}

/** 저장한 SVG 의 글에서 설명 줄(<!-- -->)을 빼고 부품 id 를 옮긴 쪽의 id 로 바꾼다. 두 화면의 그림을 글자 그대로 견주는 데 쓴다. */
const mapSvg = (text: string, ids: Record<string, string>) =>
  text
    .split('\n')
    .filter((l) => !/^\s*<!--.*-->\s*$/.test(l))
    .join('\n')
    .replace(/id="(pt\d+)"/g, (_, id: string) => `id="${ids[id] ?? id}"`);
/** 내보낸 항목의 id 와 parent 를 옮긴 쪽의 id 로 바꾼다. */
const mapItems = (items: Array<Record<string, any>>, ids: Record<string, string>) => items.map((x) => ({ ...x, id: ids[x.id], ...(x.parent ? { parent: ids[x.parent] } : {}) }));

const PART_FIELDS = ['kind', 'name', 'parent', 'shape', 'x', 'y', 'w', 'h', 'rx', 'cx', 'cy', 'r', 'ry', 'x1', 'y1', 'x2', 'y2', 'points', 'd', 'fill', 'stroke', 'strokeWidth', 'opacity', 'place'];
const KEYED_NOTE = 'These items have no keys, so the keyframes in this animation stay and the values written on those parts were not changed';

test('describe().data: 내보내기와 들이기 모두 list 이고 코어가 선언을 그대로 받는다(dataNotice 없음)', async () => {
  const w = await setup([animationPlugin]);
  const d = await w.reads.describeDocument(w.ai);
  const row = d.instances.find((i) => i.id === 'p1') as unknown as Record<string, unknown>;
  assert.deepEqual([row.exports, row.imports], ['list', ['list']]);
  // 선언은 기본 describe_document 에 싣지 않고 guides: [패키지] 로 받는 전체 사용법에 있다(rawdev 2026-12-10)
  assert.equal((d.guides as Array<Record<string, any>>).find((g) => g.package === 'aic.animation')!.data, undefined);
  const guide = ((await w.reads.describeForms(w.ai, { guides: ['aic.animation'] })).guides as Array<Record<string, any>>).find((g) => g.package === 'aic.animation')!;
  assert.equal(guide.dataNotice, undefined);
  assert.deepEqual(Object.keys(guide.data.exports.fields), [...PART_FIELDS, 'keys', 'canvas']);
  const [imp] = guide.data.imports;
  assert.deepEqual(Object.keys(imp.fields), [...PART_FIELDS, 'keys']);
  assert.deepEqual(imp.fields.kind, { type: 'text', required: true, values: ['shape', 'group'], about: 'shape or group' });
  assert.deepEqual(imp.fields.shape.values, ['rect', 'circle', 'ellipse', 'line', 'polygon', 'path']);
  assert.deepEqual(
    ['x', 'points', 'd', 'fill', 'parent', 'place', 'keys'].map((k) => imp.fields[k].type),
    ['number', 'json', 'text', 'text', 'text', 'json', 'json'],
  );
  assert.deepEqual([Object.keys(imp.place), imp.place.group.at, imp.options, Object.keys(imp.extras)], [['append', 'group'], 'required', undefined, ['canvas']]);
  const desc = runner.call(animationPlugin, 'describe', []) as { aiGuide: string };
  assert.match(desc.aiGuide, /Moving data to and from other screens: export_data gives a list of the parts in drawing order/);
  assert.match(desc.aiGuide, /to animate an SVG picture, export it there and import it here instead of reading it and drawing it again/);
});

for (const file of ['rocket-icon.json', 'yard-cat.json']) {
  test(`SVG 그림의 샘플(${file})을 넘기기로 빈 애니메이션에 옮기면, 애니메이션의 0초를 저장한 SVG 가 SVG 그림을 저장한 SVG 와 같은 부품을 그린다`, async () => {
    const w = await setup([svgPlugin, animationPlugin]);
    await svgSample(w, file);
    const out = await w.ex.exportData(w.ai, { instance: 'p1' });
    const count = (out.counts as { items: number }).items;
    const size = file === 'rocket-icon.json' ? 64 : 512;
    await w.switchTo('p2');
    const p = okOf(await w.preview(out.data, 'p2'));
    assert.equal(p.summary, `Imported ${count} items into the animation at the top level: ${count} new parts. Started the picture at the size of the data, ${size}×${size}.`);
    const done = await w.importReal(out.data);
    assert.equal(Object.keys(done.ids).length, count);
    // 같은 도형, 같은 값, 같은 색, 같은 묶음과 배치, 같은 그리는 차례(SVG 의 글이 id 말고는 한 글자도 다르지 않다)
    const svgFile = await w.saved('p1', { format: 'svg' });
    const still = await w.saved('p2', { format: 'svg', view: { time: 0 } });
    assert.equal(still, mapSvg(svgFile, done.ids));
    assert.equal((await w.records('p2', 'part')).length, count);
    const [cv] = await w.records('p2', 'canvas');
    assert.deepEqual([cv.width, cv.height, cv.reason], [size, size, 'Started for the parts imported from another screen']);
  });
}

test('다시 들이기(SVG 그림에서): 앞서 만든 부품을 고치고 새 부품만 더한다. 이 화면에서 움직이게 한 속성의 값은 고치지 않고 dropped 에 적는다', async () => {
  const w = await setup([svgPlugin, animationPlugin]);
  await svgSample(w, 'rocket-icon.json');
  await w.switchTo('p2');
  const first = await w.importReal((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  const win = first.ids.pt8;
  await w.add([{ op: 'key.set', input: { part: win, at: 0, fill: '#aed581' } }, { op: 'key.set', input: { part: win, at: 1, fill: '#ffffff' } }]);
  await w.switchTo('p1');
  await w.add([
    { op: 'part.set', input: { part: 'pt8', fill: '#ff0000' } },
    { op: 'part.set', input: { part: 'pt7', fill: '#000000', name: '테두리' } },
    { op: 'part.place', input: { part: 'pt3', rotate: 10 } },
    { op: 'part.add', input: { shape: 'circle', cx: 5, cy: 5, r: 2, fill: '#00ff00', parent: 'pt16' } },
  ]);
  await w.switchTo('p2');
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const p = okOf(await w.preview(out.data, 'p2'));
  assert.equal(p.summary, 'Imported 17 items into the animation at the top level: 1 new part, 16 parts imported before kept (2 updated).');
  assert.deepEqual(p.dropped, [{ what: 'values of properties that move with keyframes', count: 1, note: KEYED_NOTE }]);
  const again = await w.importReal(out.data);
  const fresh = Object.keys(again.ids).filter((id) => !(id in first.ids));
  assert.equal(fresh.length, 1);
  assert.deepEqual({ ...again.ids, [fresh[0]]: undefined }, { ...first.ids, [fresh[0]]: undefined });
  assert.equal((await w.records('p2', 'part')).length, 17);
  assert.equal((await w.records('p2', 'key')).length, 2);
  // 창문은 0초의 키프레임 색이고, 나머지 고침(이름, 색, 돌림, 묶음 안의 새 부품)은 SVG 그림과 같다
  const svgFile = mapSvg(await w.saved('p1', { format: 'svg' }), again.ids).replace(`id="${win}" data-name="창문" cx="32" cy="24" r="4.5" fill="#ff0000"`, `id="${win}" data-name="창문" cx="32" cy="24" r="4.5" fill="#aed581"`);
  assert.equal(await w.saved('p2', { format: 'svg', view: { time: 0 } }), svgFile);
  assert.match(svgFile, /data-name="테두리"/);
  // 바뀐 것이 없는 데이터를 다시 들이면 고친 부품이 없다고 말한다
  const same = okOf(await w.preview(out.data, 'p2'));
  assert.equal(same.summary, 'Imported 17 items into the animation at the top level: 0 new parts, 17 parts imported before kept (0 updated).');
});

test('애니메이션끼리: 키프레임까지 옮겨 내보내기가 같아지고 이름표(mark)는 notIncluded 에 적는다. 다시 들이면 키프레임이 데이터의 것으로 바뀐다', async () => {
  const w = await setup();
  await w.add([{ op: 'canvas.start', input: { sample: 'bounce', reason: 'test' } }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const d1 = await w.data(out.data);
  assert.deepEqual(d1.canvas, { width: 160, height: 120, duration: 1.2, loop: true });
  assert.deepEqual(d1.notIncluded, [{ what: 'marks (named moments)', count: 4 }]);
  const byName = (d: Record<string, any>, name: string) => (d.items as Array<Record<string, any>>).find((x) => x.name === name)!;
  assert.deepEqual(byName(d1, '바닥').keys, {});
  assert.deepEqual(byName(d1, '공').keys, {
    move: [
      { t: 0, value: [0, 0], ease: 'ease-out' },
      { t: 0.6, value: [0, -60], ease: 'ease-in' },
      { t: 1.2, value: [0, 0], ease: 'linear' },
    ],
    scale: [
      { t: 0, value: [1.2, 0.8], ease: 'ease-out' },
      { t: 0.15, value: [1, 1], ease: 'linear' },
      { t: 1.05, value: [1, 1], ease: 'ease-in' },
      { t: 1.2, value: [1.2, 0.8], ease: 'linear' },
    ],
  });
  assert.equal(byName(d1, '공 몸통').parent, byName(d1, '공').id);

  await w.switchTo('p2');
  const p = okOf(await w.preview(out.data, 'p2'));
  assert.equal(p.summary, 'Imported 5 items into the animation at the top level: 5 new parts, 16 keyframes set. Started the picture at the size of the data, 160×120.');
  const done = await w.importReal(out.data);
  const d2 = await w.exported('p2');
  assert.deepEqual(d2.items, mapItems(d1.items, done.ids));
  assert.deepEqual([d2.canvas, d2.notIncluded], [d1.canvas, []]);
  for (const t of [0, 0.15, 0.3, 0.6, 0.9, 1.2]) assert.equal(await w.saved('p2', { format: 'svg', view: { time: t } }), mapSvg(await w.saved('p1', { format: 'svg', view: { time: t } }), done.ids), `t=${t}`);

  // 원본의 움직임을 고쳐 다시 들인다: 공의 크기 키프레임 하나를 지우고 돌림을 더하고, 그림자의 투명도 움직임을 없애고, 몸통의 색 하나를 바꾼다
  await w.switchTo('p1');
  const ball = byName(d1, '공').id;
  const keys = await w.records('p1', 'key');
  const k015 = keys.find((k) => k.part === ball && k.prop === 'scale' && k.t === 0.15)!.id;
  await w.add([
    { op: 'key.remove', input: { keys: [k015] } },
    { op: 'key.set', input: { part: ball, at: 0.3, rotate: 20 } },
    { op: 'key.remove', input: { part: byName(d1, '그림자').id, prop: 'opacity' } },
    { op: 'key.set', input: { part: byName(d1, '공 몸통').id, at: 0.6, fill: '#00ff00' } },
  ]);
  await w.switchTo('p2');
  const d1b = await w.exported('p1');
  const again = await w.importReal((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.deepEqual(again.ids, done.ids);
  assert.deepEqual((await w.exported('p2')).items, mapItems(d1b.items, done.ids));
  assert.equal((await w.records('p2', 'part')).length, 5);
  assert.equal((await w.records('p2', 'key')).length, (await w.records('p1', 'key')).length);
});

test('내보내기 범위: records 는 고른 부품마다 그 안의 부품 전부이고, 선택은 read_selection 의 대상(키프레임은 그 부품)이다. 지워졌으면 TARGET_NOT_FOUND', async () => {
  const w = await setup([animationPlugin]);
  await w.add([{ op: 'canvas.start', input: { sample: 'bounce', reason: 'test' } }]);
  const parts = Object.fromEntries((await w.records('p1', 'part')).map((r) => [r.name, r.id]));
  const ids = (d: Record<string, any>) => (d.items as Array<{ id: string }>).map((x) => x.id);
  const ball = parts['공'];
  const inBall = [ball, parts['공 몸통'], parts['공 빛']];

  assert.deepEqual(ids(await w.exported('p1', { records: [parts['공 빛'], ball] })), inBall);
  const body = await w.exported('p1', { records: [parts['공 몸통']] });
  assert.deepEqual([ids(body), body.items[0].parent], [[parts['공 몸통']], undefined]);
  assert.deepEqual(body.notIncluded, [
    { what: 'marks (named moments)', count: 4 },
    { what: 'groups around the exported parts', count: 1, note: 'Not exported, with their placement, opacity and keyframes, so the parts may look and move differently. Export the groups too' },
  ]);
  const key = (await w.records('p1', 'key')).find((k) => k.part === ball)!.id;
  const bad = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { records: [key] } }), 'INVALID_INPUT');
  assert.match(bad.message, new RegExp(`${key} is a key, not a part`));

  const by = async (payload: Record<string, unknown>, records: string[]) => ids(await w.exported('p1', { selection: await w.share(payload, records) }));
  assert.deepEqual(await by({ targets: [{ part: parts['그림자'], props: ['scale'] }] }, [parts['그림자']]), [parts['그림자']]);
  assert.deepEqual(await by({ keys: [key] }, [key]), inBall);
  assert.deepEqual(await by({ point: { x: 80, y: 86 } }, []), [parts['공 몸통']]);
  const mark = (await w.records('p1', 'mark'))[0].id;
  const none = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: await w.share({ mark }, [mark]) } }), 'INVALID_INPUT');
  assert.match(none.message, /The selection has no part/);
  const sel = await w.share({ targets: [{ part: parts['바닥'] }] }, [parts['바닥']]);
  await w.add([{ op: 'part.remove', input: { part: parts['바닥'] } }]);
  await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: sel } }), 'TARGET_NOT_FOUND');
});

test('group 으로 넣기: at 의 묶음 안 맨 위에 넣는다. 그림 크기가 다르면 크기를 그대로 두고 요약에 적는다. at 이 묶음이 아니면 지시를 거절한다', async () => {
  const w = await setup([svgPlugin, animationPlugin]);
  await svgSample(w, 'rocket-icon.json');
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  await w.add([{ op: 'canvas.start', input: { width: 100, height: 80, reason: 'test' } }]);
  await w.add([{ op: 'part.add', input: { shape: 'rect', x: 0, y: 0, w: 10, h: 10, fill: '#123456' } }]);
  const [old] = (await w.records('p2', 'part')).map((r) => r.id);
  await w.add([{ op: 'part.group', input: { parts: [old], name: 'holder' } }]);
  const holder = (await w.records('p2', 'part')).find((r) => r.kind === 'group')!.id;
  const bad = await thrown(w.preview(out.data, 'p2', { place: { mode: 'group', at: old } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(bad.message, new RegExp(`place\\.at must be the id of a group part of this animation; ${old} is not`));
  const p = okOf(await w.preview(out.data, 'p2', { place: { mode: 'group', at: holder } }));
  assert.equal(
    p.summary,
    `Imported 16 items into the animation inside ${holder} (holder, group): 16 new parts. The canvas of the data is 64×64 and this picture is 100×80. The size stays and the parts keep their positions, so some may sit outside the picture or leave space.`,
  );
  const done = await w.importReal(out.data, { place: { mode: 'group', at: holder } });
  const parts = await w.records('p2', 'part');
  const top = ['pt1', 'pt2', 'pt3', 'pt6', 'pt7', 'pt8', 'pt9', 'pt10', 'pt11', 'pt16'].map((id) => done.ids[id]);
  for (const id of top) assert.equal(parts.find((r) => r.id === id)!.parent, holder, id);
  // 넣은 부품은 묶음 안에 있던 부품보다 위에 그려진다
  const inHolder = parts.filter((r) => r.parent === holder).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  assert.deepEqual(inHolder.map((r) => r.id), [old, ...top]);
  const [cv] = await w.records('p2', 'canvas');
  assert.deepEqual([cv.width, cv.height], [100, 80]);
});

test('나눠 들이기: select.range 로 묶음에서 끊어 두 번 들여도(앞 부분의 끝은 안이 빈 묶음) 한 번에 들인 것과 같은 그림이다. 코어의 drop 은 dropped 에 적힌다', async () => {
  const w = await setup([svgPlugin, animationPlugin, animationPlugin]);
  await svgSample(w, 'rocket-icon.json');
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  const a = await w.importReal(out.data, { select: { range: [0, 2] } });
  assert.deepEqual(Object.keys(a.ids), ['pt1', 'pt2', 'pt3']);
  const b = await w.importReal(out.data, { select: { range: [3, 15] } });
  const ids = { ...a.ids, ...b.ids };
  assert.equal(Object.keys(ids).length, 16);
  assert.equal(await w.saved('p2', { format: 'svg', view: { time: 0 } }), mapSvg(await w.saved('p1', { format: 'svg' }), ids));

  await w.switchTo('p3');
  const c = await w.importReal(out.data, { drop: ['name'] });
  assert.deepEqual(c.dropped, [{ what: 'field name', count: 16 }]);
  assert.deepEqual([...new Set((await w.records('p3', 'part')).map((r) => r.name))], ['']);
});

// --- 실행기에 바로 부르는 시험 ---

const ctx = { tempNames: [], stepIndex: 0, preview: true, imported: {} };
const call = (s: StateSnapshot, data: Record<string, unknown>, instructions: Record<string, unknown> = {}, imported: Record<string, string> = {}) =>
  runner.call(animationPlugin, 'importData', [s, { data: { shape: 'list', fields: {}, ...data } as ExchangeData, instructions }, { ...ctx, imported }]) as Record<string, any>;
const rect = (id: string, more: Record<string, unknown> = {}) => ({ id, kind: 'shape', shape: 'rect', x: 1, y: 1, w: 4, h: 4, fill: '#ff0000', ...more });

test('importData 의 거절: 데이터 밖의 parent, 도형인 parent, 도형 칸이 있는 묶음, 고리, 틀린 keys 와 place, 조작의 거절(항목 id 를 붙인다), 앞서 들인 것과 다른 kind', async () => {
  const w = await setup([animationPlugin]);
  await w.add([{ op: 'canvas.start', input: { width: 64, height: 64, reason: 'test' } }, { op: 'part.add', input: { shape: 'circle', cx: 5, cy: 5, r: 2, fill: '#000000' } }]);
  const s = await w.snap();
  const fails = (items: unknown[], pattern: RegExp, imported: Record<string, string> = {}, instructions: Record<string, unknown> = {}) => {
    const r = call(s, { items }, instructions, imported);
    assert.equal(r.error, 'INVALID_INPUT', JSON.stringify(r));
    assert.match(r.summary, pattern);
  };
  fails([rect('a', { parent: 'zz' })], /^Item a: its parent zz is not a group in the data or one imported before from the same screen/);
  fails([rect('a'), rect('b', { parent: 'a' })], /^Item b: its parent a is a shape, not a group$/);
  fails([{ id: 'g', kind: 'group', fill: '#ffffff', strokeWidth: 2 }], /^Item g: a group has no fill, strokeWidth/);
  fails([{ id: 'g', kind: 'group', parent: 'h' }, { id: 'h', kind: 'group', parent: 'g' }], /^Item g: its groups hold each other in a loop/);
  fails([rect('a', { keys: { spin: [{ t: 0, value: 1 }] } })], /^Item a: keys has "spin", which is not a property/);
  fails([rect('a', { keys: { rotate: [{ t: 0, value: 0 }, { t: 0.0001, value: 5 }] } })], /^Item a: keys has two rotate keyframes at/);
  fails([rect('a', { keys: { rotate: [{ t: 0, value: 0, id: 'kf1' }] } })], /^Item a: a keyframe in keys has only t, value and ease \(it has id\)/);
  fails([rect('a', { keys: [] })], /^Item a: keys must be an object like/);
  fails([rect('a', { place: { move: [0, 0], skew: 1 } })], /^Item a: place has fields it does not know: skew/);
  fails([rect('a', { w: undefined })], /^Item a: /);
  fails([{ id: 'g', kind: 'group' }], /^Item g was imported before as pt1 \(circle\), but the data now says group/, { g: 'pt1' });
  fails([rect('a')], /^place\.at must be the id of a group part of this animation; pt1 is not$/, {}, { place: { mode: 'group', at: 'pt1' } });
  // 키프레임의 값과 시각은 key.set 이 본다
  const late = call(s, { items: [rect('a', { keys: { rotate: [{ t: 9, value: 0 }] } })] });
  assert.equal(late.error, 'INVALID_INPUT');
  assert.match(late.summary, /^Item a: /);
});

test('importData 의 그림과 한도: 빈 애니메이션은 데이터의 canvas 가 있어야 하고, 부품 한도(2000)와 키프레임 한도(5000)는 아무것도 만들기 전에 거절한다. 틀린 canvas 는 버린다', async () => {
  const w = await setup([animationPlugin]);
  const empty = await w.snap();
  const none = call(empty, { items: [rect('a')] });
  assert.deepEqual([none.error, none.changes], ['INVALID_STATE', undefined]);
  assert.match(none.summary, /no picture yet, and the data has no canvas/);
  const started = call(empty, { items: [rect('a')], canvas: { width: 32, height: 16, duration: 2, loop: false } });
  assert.equal(started.error, undefined, started.summary);
  assert.deepEqual(started.changes[0].after, { width: 32, height: 16, duration: 2, loop: false, source: null, reason: 'Started for the parts imported from another screen' });
  const many = Array.from({ length: 2001 }, (_, i) => rect(`i${i}`));
  const over = call(empty, { items: many, canvas: { width: 64, height: 64 } });
  assert.deepEqual([over.error, over.summary], ['INVALID_STATE', 'This import would add 2001 parts to the 0 in the picture, over the limit of 2000 parts. Import fewer items with select, or remove parts first']);
  // 한 속성은 천분의 일 초마다 하나라 1초 길이에 1000개까지다. 부품 다섯에 1000개씩과 하나 더
  const thousand = Array.from({ length: 1000 }, (_, i) => ({ t: i / 1000, value: i }));
  const heavy = [0, 1, 2, 3, 4].map((i) => rect(`k${i}`, { keys: { rotate: thousand } }));
  const tooMany = call(empty, { items: [...heavy, rect('k5', { keys: { opacity: [{ t: 0, value: 1 }] } })], canvas: { width: 64, height: 64 } });
  assert.deepEqual([tooMany.error, tooMany.summary], ['INVALID_STATE', 'This import would leave 5001 keyframes in the picture, over the limit of 5000. Import fewer items with select, or remove keyframes first']);

  await w.add([{ op: 'canvas.start', input: { width: 64, height: 64, reason: 'test' } }]);
  const r = call(await w.snap(), { items: [rect('a')], canvas: 'big' });
  assert.equal(r.error, undefined, r.summary);
  assert.deepEqual(r.dropped, [{ what: 'canvas', note: 'Not { width, height } with numbers, so it was not used' }]);
  assert.equal(r.summary, 'Imported 1 item into the animation at the top level: 1 new part.');
});

test('큰 들이기: 묶음 200개와 그 안의 도형 1800개(부품 2000개, 한도 그대로), 키프레임 400개를 실행기의 기본 한도(10초, 256MB, 8MB) 안에서 들이고 validate 를 통과한다', async () => {
  const w = await setup([animationPlugin]);
  const s = await w.snap();
  const items: Array<Record<string, unknown>> = [];
  for (let g = 0; g < 200; g += 1) {
    items.push({ id: `g${g}`, kind: 'group', name: `group ${g}`, keys: { move: [{ t: 0, value: [0, 0] }, { t: 1, value: [g % 7, 3] }] } });
    for (let i = 0; i < 9; i += 1) items.push(rect(`g${g}.${i}`, { parent: `g${g}`, x: (g % 20) * 25 + i, y: Math.floor(g / 20) * 25 }));
  }
  const r = runner.call(animationPlugin, 'importData', [s, { data: { shape: 'list', fields: {}, items, canvas: { width: 512, height: 512 } } as ExchangeData, instructions: {} }, { ...ctx, preview: false }]) as Record<string, any>;
  assert.equal(r.error, undefined, r.summary);
  assert.equal(r.summary, 'Imported 2000 items into the animation at the top level: 2000 new parts, 400 keyframes set. Started the picture at the size of the data, 512×512.');
  const records: StateSnapshot['records'] = { ...s.records };
  for (const c of r.changes) records[c.id] = { id: c.id, type: c.type, owner: 'p1', content: c.after };
  assert.equal(Object.values(records).filter((x) => x.type === 'part').length, 2000);
  assert.deepEqual(runner.call(animationPlugin, 'validate', [{ records }, Object.keys(records)]), []);
});

/**
 * 조작을 하나씩 plan 에 보내 들이기의 stepper 처럼 상태에 얹는다. 실행기가 plan 에 넘기는 상태에는 들이기의 표(TYPED, KIDS, KEYS)가 없으므로
 * 처리기는 모든 record 를 훑는 방법으로 돈다. 들이기의 변경이 이것과 같으면 표를 쓰는 방법이 훑는 방법과 같은 결과를 낸다(트리와 같다).
 */
function stepByStep(s: StateSnapshot, ops: Array<{ op: string; input: Record<string, unknown> }>): unknown[] {
  const records = { ...s.records };
  const changes: unknown[] = [];
  ops.forEach((o, i) => {
    const out = runner.call(animationPlugin, 'plan', [{ records }, o, { tempNames: [], stepIndex: i }]) as Record<string, any>;
    assert.equal(out.error, undefined, `${o.op}: ${out.summary}`);
    for (const c of out.changes) {
      if (c.after === null) delete records[c.id];
      else records[c.id] = { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
    }
    changes.push(...out.changes);
  });
  return changes;
}

test('들이기의 표: 들이기의 변경은 같은 조작을 하나씩 plan 에 보낸 것과 같다(묶음 안의 묶음과 키프레임, 앞서 들인 부품을 고치는 다시 들이기)', async () => {
  const w = await setup([animationPlugin]);
  await w.add([
    { op: 'canvas.start', input: { width: 64, height: 64, reason: 'test' } },
    { op: 'part.add', as: '$a', input: { shape: 'rect', x: 0, y: 0, w: 8, h: 8, fill: '#111111' } },
    { op: 'part.add', input: { shape: 'circle', cx: 30, cy: 30, r: 5, fill: '#222222' } },
  ]);
  await w.add([{ op: 'part.group', input: { parts: ['pt1'], name: 'G' } }]);
  await w.add([
    { op: 'key.set', input: { part: 'pt1', at: 0, fill: '#111111' } },
    { op: 'key.set', input: { part: 'pt1', at: 1, fill: '#333333' } },
    { op: 'key.set', input: { part: 'pt2', at: 0, fill: '#222222' } },
    { op: 'key.set', input: { part: 'pt2', at: 1, fill: '#444444' } },
  ]);
  const s = await w.snap();

  // 1. 새로 만들기: 도형, 묶음 안의 도형과 묶음, 묶음과 도형의 키프레임
  const place = { move: [1, 1], rotate: 10, scale: [1, 1], pivot: [10, 10] };
  const items = [
    rect('a', { name: 'a', stroke: 'none', strokeWidth: 1, opacity: 1, place: { move: [2, 3], rotate: 0, scale: [1, 1], pivot: null } }),
    { id: 'g', kind: 'group', name: 'g', opacity: 0.5, place, keys: { rotate: [{ t: 0, value: 0, ease: 'linear' }, { t: 1, value: 90 }] } },
    { id: 'b', kind: 'shape', parent: 'g', shape: 'circle', cx: 10, cy: 10, r: 3, fill: '#00ff00', keys: { fill: [{ t: 0, value: '#00ff00' }, { t: 0.5, value: '#0000ff', ease: 'ease-in' }] } },
    { id: 'h', kind: 'group', parent: 'g', name: 'h' },
    { id: 'c', kind: 'shape', parent: 'h', shape: 'line', x1: 0, y1: 0, x2: 5, y2: 5, stroke: '#000000', strokeWidth: 2 },
  ];
  const r = call(s, { items });
  assert.equal(r.error, undefined, r.summary);
  const t = (i: number) => `$~${i}.0`;
  const ops = [
    { op: 'part.add', input: { shape: 'rect', x: 1, y: 1, w: 4, h: 4, fill: '#ff0000', stroke: 'none', strokeWidth: 1, opacity: 1, name: 'a', move: [2, 3], rotate: 0, scale: [1, 1], pivot: null } },
    { op: 'part.add', input: { shape: 'circle', cx: 10, cy: 10, r: 3, fill: '#00ff00' } },
    { op: 'key.set', input: { part: t(1), at: 0, fill: '#00ff00' } },
    { op: 'key.set', input: { part: t(1), at: 0.5, ease: 'ease-in', fill: '#0000ff' } },
    { op: 'part.add', input: { shape: 'line', x1: 0, y1: 0, x2: 5, y2: 5, stroke: '#000000', strokeWidth: 2 } },
    { op: 'part.group', input: { parts: [t(4)], name: 'h' } },
    { op: 'part.group', input: { parts: [t(1), t(5)], name: 'g' } },
    { op: 'part.set', input: { part: t(6), opacity: 0.5 } },
    { op: 'part.place', input: { part: t(6), ...place } },
    { op: 'key.set', input: { part: t(6), at: 0, ease: 'linear', rotate: 0 } },
    { op: 'key.set', input: { part: t(6), at: 1, rotate: 90 } },
  ];
  assert.deepEqual(r.changes, stepByStep(s, ops));
  assert.deepEqual(r.ids, { a: t(0), b: t(1), c: t(4), h: t(5), g: t(6) });

  // 2. 다시 들이기: k2 는 묶음 G(pt3), k1 은 그 안의 pt1, k3 은 pt2 이고 pt1 과 pt2 는 채움이 움직인다. k1 에는 keys 가 없어 채움은 고치지 않고
  //    dropped 에 적는다. k3 의 keys 는 비어 있어 pt2 의 키프레임을 지우고, 그 뒤라 채움을 고친다(지운 키프레임이 표에서도 빠져야 한다)
  const again = [
    { id: 'k2', kind: 'group', name: 'G2', keys: { move: [{ t: 0, value: [0, 0] }, { t: 1, value: [5, 5] }] } },
    { id: 'k1', kind: 'shape', parent: 'k2', shape: 'rect', x: 0, y: 0, w: 8, h: 8, fill: '#ff00ff', opacity: 0.7, place: { move: [3, 3] } },
    { id: 'k3', kind: 'shape', shape: 'circle', fill: '#abcdef', keys: {} },
  ];
  const r2 = call(s, { items: again }, {}, { k1: 'pt1', k2: 'pt3', k3: 'pt2' });
  assert.equal(r2.error, undefined, r2.summary);
  const ops2 = [
    { op: 'part.set', input: { part: 'pt3', name: 'G2' } },
    { op: 'key.set', input: { part: 'pt3', at: 0, move: [0, 0] } },
    { op: 'key.set', input: { part: 'pt3', at: 1, move: [5, 5] } },
    { op: 'part.set', input: { part: 'pt1', opacity: 0.7 } },
    { op: 'part.place', input: { part: 'pt1', move: [3, 3] } },
    { op: 'key.remove', input: { keys: ['kf3', 'kf4'] } },
    { op: 'part.set', input: { part: 'pt2', fill: '#abcdef' } },
  ];
  assert.deepEqual(r2.changes, stepByStep(s, ops2));
  assert.deepEqual(r2.dropped, [{ what: 'values of properties that move with keyframes', count: 1, note: KEYED_NOTE }]);
  assert.equal(r2.summary, 'Imported 3 items into the animation at the top level: 0 new parts, 3 parts imported before kept (3 updated), 2 keyframes set.');
});
