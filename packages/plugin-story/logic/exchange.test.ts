// 스토리 목록의 넘기기(plugin-guide 3.12절, draft_plugin_exchange.md, story.md 9절). 내보내기의 모양과 범위(전체, records, 선택), 들이기의 놓는
// 곳(append, after, group), 다시 들이기(ctx.imported), 버린 것(dropped), 보통 글로 두기, 다른 화면(목록)의 데이터를 실제 코어 엔진과 넘기기(Exchanges)로
// 본다. 실제 들이기는 코어가 validate 를 돌린 뒤 revision 하나로 남기므로, ok 이면 검사를 통과한 것이다. 놓는 곳의 차례, 거절, 큰 들이기는 실행기에
// 바로 불러 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExchangeData, StateSnapshot } from '@aic/plugin-sdk';
import { Exchanges, pluginSnapshot, Switches, type AicError, type LoadedPlugin } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { exchangePlugin } from '../../../tests/fixtures/exchange-fixture.ts';
import { ok, runner, story, world } from '../../../tests/conformance/helpers.ts';

const list = exchangePlugin('list');
let n = 0;
const rid = () => `story-x-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };

/** 작업 하나. 첫 플러그인이 p1(편집 인스턴스)이고 나머지를 차례로 p2, p3 으로 더한다. */
async function setup(plugins: LoadedPlugin[] = [story, story]) {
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
  /** 내보낸 데이터. scope 를 주지 않으면 전체다. */
  const exported = async (instance: string, scope?: Record<string, unknown>) => data((await ex.exportData(w.ai, { instance, ...(scope ? { scope } : {}) })).data);
  const preview = (d: string, instance: string, instructions?: Record<string, unknown>) =>
    ex.importData(w.ai, { data: d, instance, preview: true, ...(instructions ? { instructions } : {}) }) as Promise<Record<string, any>>;
  const importReal = async (d: string, instructions?: Record<string, unknown>) =>
    okOf(await ex.importData(w.ai, { data: d, requestId: rid(), base: await w.latest(), ...(instructions ? { instructions } : {}) }));
  return { ...w, ex, concepts, add, switchTo, data, records, exported, preview, importReal };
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

/**
 * p1 의 이야기. 인물 n1(Mina)과 장소 n2(Village), 관계 r1. 사실 f1(시각 있음, 줄 l1)과 f2(제목 The flood, 줄 l2). 장면 s1(Snow road, 줄 l3 과 l4,
 * 다루는 사실 f1 과 시점 n1, 문단 b1 과 b2)과 묶음 g1(Part 1) 안의 s2(Night, 줄 l5, 문단 b3). 스티커 st1 은 l4 에 붙었다.
 */
async function sample(w: W) {
  await w.add([
    { op: 'node.add', input: { name: 'Mina', kind: 'character' } },
    { op: 'node.add', input: { name: 'Village', kind: 'place' } },
  ]);
  await w.add([
    { op: 'relation.add', input: { a: 'n1', b: 'n2', name: 'lives in' } },
    { op: 'row.add', as: '$f1', input: { list: 'fact', lines: ['[Mina](n1) was twelve'], time: { text: '1999년 12월' } } },
    { op: 'row.add', input: { list: 'fact', title: 'The flood', lines: ['The river rose'] } },
    { op: 'row.add', input: { list: 'scene', title: 'Snow road', lines: ['[Mina](n1) walks', 'It snows'], meta: { facts: ['$f1'], pov: 'n1' } } },
    { op: 'row.add', input: { list: 'scene', title: 'Night', lines: ['Dark'] } },
  ]);
  await w.add([
    { op: 'group.add', input: { title: 'Part 1', items: ['s2'] } },
    { op: 'para.add', input: { scene: 's1', text: '[Mina](n1) stood at [Village](n2).' } },
    { op: 'para.add', input: { scene: 's1', text: 'Second paragraph' } },
    { op: 'para.add', input: { scene: 's2', text: 'Night falls' } },
    { op: 'core.memo.add', as: '$m', input: { text: 'Is it snowing that night?' } },
    { op: 'sticker.add', input: { memo: '$m', target: 'l4' } },
  ]);
}

const WHOLE = [
  { id: 'f1', kind: 'fact', time: '1999년 12월', lines: ['Mina was twelve'] },
  { id: 'f2', kind: 'fact', title: 'The flood', lines: ['The river rose'] },
  { id: 's1', kind: 'scene', title: 'Snow road', lines: ['Mina walks', 'It snows'], body: ['Mina stood at Village.', 'Second paragraph'] },
  { id: 's2', kind: 'scene', title: 'Night', group: 'Part 1', lines: ['Dark'], body: ['Night falls'] },
];

test('describe().data: 내보내기와 들이기는 list 하나씩이고 코어가 선언을 그대로 받는다(dataNotice 없음)', async () => {
  const w = await setup([story]);
  const d = await w.reads.describeDocument(w.ai);
  const row = d.instances.find((i) => i.id === 'p1') as unknown as Record<string, unknown>;
  assert.deepEqual([row.exports, row.imports], ['list', ['list']]);
  // 선언은 기본 describe_document 에 싣지 않고 guides: [패키지] 로 받는 전체 사용법에 있다(rawdev 2026-12-10)
  assert.equal((d.guides as Array<Record<string, any>>).find((g) => g.package === 'aic.story')!.data, undefined);
  const guide = ((await w.reads.describeForms(w.ai, { guides: ['aic.story'] })).guides as Array<Record<string, any>>).find((g) => g.package === 'aic.story')!;
  assert.equal(guide.dataNotice, undefined);
  assert.deepEqual(Object.keys(guide.data.exports.fields), ['kind', 'title', 'time', 'group', 'lines', 'body']);
  const [listIn] = guide.data.imports;
  assert.equal(guide.data.imports.length, 1);
  assert.deepEqual(Object.keys(listIn.fields), ['title', 'kind', 'lines', 'body']);
  assert.deepEqual([listIn.fields.kind.values, listIn.fields.title.required, listIn.fields.lines.type, listIn.fields.body.type], [['fact', 'scene'], undefined, 'texts', 'texts']);
  assert.deepEqual([Object.keys(listIn.place), listIn.place.append.at, listIn.place.after.at, listIn.place.group.at, listIn.options], [['append', 'after', 'group'], undefined, 'required', 'required', undefined]);
  assert.match((runner.call(story, 'describe', []) as { aiGuide: string }).aiGuide, /Moving data to and from other screens: export_data gives a list of rows, the facts in the order shown and then the scenes in reading order/);
});

test('내보내기: 사실을 보이는 차례로 먼저, 장면을 읽는 차례로 뒤에. 표시는 보이는 이름으로 바꾼 보통 글이고 담지 않은 것은 notIncluded 에 센다', async () => {
  const w = await setup([story]);
  const empty = await thrown(w.ex.exportData(w.ai, { instance: 'p1' }), 'INVALID_STATE');
  assert.match(empty.message, /The story has no facts or scenes/);
  await sample(w);
  const whole = await w.exported('p1');
  assert.deepEqual([whole.shape, Object.keys(whole.fields)], ['list', ['kind', 'title', 'time', 'group', 'lines', 'body']]);
  assert.deepEqual(whole.items, WHOLE);
  assert.deepEqual(
    (whole.notIncluded as Array<{ what: string; count: number }>).map((x) => [x.what, x.count]),
    [['characters and places', 2], ['relations', 1], ['stickers', 1], ['row metadata', 1], ['marks turned into plain text', 4]],
  );
  // 시각이 있는 사실이 앞이다. 시각이 없는 사실을 그 앞으로 옮겨도 보이는 차례는 그대로다
  await w.add([{ op: 'row.move', input: { row: 'f2', after: null } }]);
  assert.deepEqual(((await w.exported('p1')).items as Array<{ id: string }>).map((x) => x.id), ['f1', 'f2', 's1', 's2']);
});

test('내보내기의 범위: 줄 id 는 그 줄 전부, 글 줄과 문단 id 는 그것만. 선택은 payload 의 records 를 읽고, 고른 것이 모두 지워졌으면 TARGET_NOT_FOUND', async () => {
  const w = await setup([story]);
  await sample(w);
  const some = await w.exported('p1', { records: ['l4', 'b2', 'f2'] });
  assert.deepEqual(some.items, [WHOLE[1], { id: 's1', kind: 'scene', title: 'Snow road', lines: ['It snows'], body: ['Second paragraph'] }]);
  // 스티커는 담은 것에 붙은 것만 센다(st1 은 l4 에 붙었다). 표시는 담은 글에 없다
  assert.deepEqual((some.notIncluded as Array<{ what: string; count: number }>).map((x) => [x.what, x.count]), [['characters and places', 2], ['relations', 1], ['stickers', 1], ['row metadata', 1]]);
  const onlyBody = await w.exported('p1', { records: ['b1'] });
  assert.deepEqual(onlyBody.items, [{ id: 's1', kind: 'scene', title: 'Snow road', body: ['Mina stood at Village.'] }]);
  // 같은 줄을 통째로도 고르면 통째다
  const both = await w.exported('p1', { records: ['l3', 's1'] });
  assert.deepEqual(both.items, [WHOLE[2]]);
  const bad = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['n1'] } }), 'INVALID_INPUT');
  assert.match(bad.message, /n1 is a node, not a row, line or paragraph/);
  const sel = (await w.concepts.shareSelection(w.human, null, {
    base: await w.latest(),
    payload: { format: 'aic.story/selection-1', rev: 'x', records: ['b3', 'n1'], labels: {} },
    records: ['b3', 'n1'],
    said: 'this paragraph',
  } as never)) as { selection: string };
  const bySel = await w.exported('p1', { selection: sel.selection });
  assert.deepEqual(bySel.items, [{ id: 's2', kind: 'scene', title: 'Night', group: 'Part 1', body: ['Night falls'] }]);
  await w.add([{ op: 'row.remove', input: { row: 's2' } }]);
  const gone = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: sel.selection } }), 'TARGET_NOT_FOUND');
  assert.match(gone.message, /removed since: b3/);
});

test('들이기와 다시 들이기: 다른 이야기에 사실과 장면을 만들고 시각과 묶음은 코어가 뺀다. 다시 들이면 앞서 만든 줄의 제목, 글 줄, 본문을 고치고 새로 만들지 않는다', async () => {
  const w = await setup();
  await sample(w);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const p = okOf(await w.preview(out.data, 'p2'));
  assert.deepEqual([p.create, p.errors], [{ row: 4, line: 5, para: 3 }, undefined]);
  assert.equal(p.summary, 'Imported 4 items into the story: 2 new facts at the end of the facts, 2 new scenes in the scene list, with 5 lines and 3 body paragraphs.');
  assert.deepEqual((p.dropped as Array<{ what: string; count: number }>).map((x) => [x.what, x.count]), [['field time', 1], ['field group', 1]]);
  await w.switchTo('p2');
  const first = await w.importReal(out.data);
  assert.deepEqual(first.ids, { f1: 'f3', f2: 'f4', s1: 's3', s2: 's4' });
  // 글은 보통 글 한 조각이다. 시각과 묶음은 들이지 않았다
  assert.deepEqual((await w.exported('p2')).items, [
    { id: 'f3', kind: 'fact', lines: ['Mina was twelve'] },
    { id: 'f4', kind: 'fact', title: 'The flood', lines: ['The river rose'] },
    { id: 's3', kind: 'scene', title: 'Snow road', lines: ['Mina walks', 'It snows'], body: ['Mina stood at Village.', 'Second paragraph'] },
    { id: 's4', kind: 'scene', title: 'Night', lines: ['Dark'], body: ['Night falls'] },
  ]);
  assert.deepEqual((await w.records('p2', 'line')).find((x) => x.parent === 's3')!.text, ['Mina walks']);
  // p2 에서 s3 의 둘째 글 줄(It snows)에 스티커를 붙인다. p1 에서 첫 글 줄을 지우고 제목을 바꾸고 문단을 더한다
  const snows = (await w.records('p2', 'line')).find((x) => x.parent === 's3' && x.text[0] === 'It snows')!.id;
  await w.add([{ op: 'core.memo.add', as: '$m', input: { text: 'Keep the snow' } }, { op: 'sticker.add', input: { memo: '$m', target: snows } }]);
  await w.switchTo('p1');
  await w.add([{ op: 'row.update', input: { row: 's1', title: 'Snow road v2' } }, { op: 'line.remove', input: { line: 'l3' } }, { op: 'para.add', input: { scene: 's1', text: 'Third paragraph' } }]);
  await w.switchTo('p2');
  const again = await w.importReal((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.deepEqual(again.ids, first.ids);
  assert.equal(
    again.summary,
    'Imported 4 items into the story: 4 rows imported before updated (1 title, 1 line rewritten, 1 line removed, 1 body paragraph added), 1 sticker left on the removed lines and paragraphs, as removing them does (the memos stay in the memo box).',
  );
  assert.equal((await w.records('p2', 'row')).length, 4);
  assert.deepEqual(((await w.exported('p2')).items as Array<Record<string, unknown>>)[2], {
    id: 's3',
    kind: 'scene',
    title: 'Snow road v2',
    lines: ['It snows'],
    body: ['Mina stood at Village.', 'Second paragraph', 'Third paragraph'],
  });
  // 스티커는 지운 글 줄에 그대로 남는다(line.remove 와 같다)
  assert.deepEqual((await w.records('p2', 'sticker')).map((x) => x.target), [snows]);
  assert.equal((await w.records('p2', 'line')).some((x) => x.id === snows), false);
  // 같은 데이터를 한 번 더 들이면 바꿀 것이 없다
  const same = await w.importReal((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.match(same.summary, /4 rows imported before updated \(nothing changed\)/);
  assert.equal((await w.records('p2', 'row')).length, 4);
});

test('다른 화면의 데이터: 목록의 name 을 map 으로 title 로 바꿔 장면으로 들이고, at 의 장면 뒤에 차례로 둔다. 틀린 at 은 지시의 거절이다', async () => {
  const w = await setup([story, list]);
  await sample(w);
  await w.switchTo('p2');
  await w.add([{ op: 'node.add', input: { name: 'First', color: 'red' } }, { op: 'node.add', input: { name: 'Second' } }]);
  const listOut = await w.ex.exportData(w.ai, { instance: 'p2' });
  await w.switchTo('p1');
  const bad = await thrown(w.preview(listOut.data, 'p1', { map: { name: 'title' }, place: { mode: 'after', at: 'n1' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(bad.message, /place\.at must be a fact, scene or group id of this story; n1 is not/);
  const notGroup = await thrown(w.preview(listOut.data, 'p1', { map: { name: 'title' }, place: { mode: 'group', at: 's1' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(notGroup.message, /place\.at must be a group id of this story; s1 is not/);
  const r = await w.importReal(listOut.data, { map: { name: 'title' }, place: { mode: 'after', at: 's1' } });
  assert.equal(r.summary, 'Imported 2 items into the story: 2 new scenes after s1.');
  assert.deepEqual(r.dropped.map((x: { what: string; count: number }) => [x.what, x.count]), [['field color', 1]]);
  const order = ((await w.exported('p1')).items as Array<{ title?: string; group?: string }>).map((x) => [x.title ?? '', x.group ?? '']);
  assert.deepEqual(order, [['', ''], ['The flood', ''], ['Snow road', ''], ['First', ''], ['Second', ''], ['Night', 'Part 1']]);
});

test('임시 이름과 똑같은 글: 이 들이기가 쓴 임시 이름과 같은 글 줄과 제목은 코어가 data_not_accepted 로 거절해 글이 id 로 바뀌지 않고, 같은 꼴이라도 쓰지 않은 이름이면 글 그대로 들어간다', async () => {
  const w = await setup();
  // 조작의 임시 이름($~0.0, $~1.0, $~1.1 ...)과 겹치지 않게 둘째와 셋째 조작에서 쓴다
  await w.add([
    { op: 'node.add', input: { name: 'Mina', kind: 'character' } },
    { op: 'row.add', input: { list: 'scene', title: 'Clash', lines: ['$~0.1'] } },
    { op: 'row.add', input: { list: 'scene', title: '$~9.0', lines: ['Fine'] } },
  ]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  assert.deepEqual((await w.data(out.data)).items, [
    { id: 's1', kind: 'scene', title: 'Clash', lines: ['$~0.1'], body: [] },
    { id: 's2', kind: 'scene', title: '$~9.0', lines: ['Fine'], body: [] },
  ]);
  // 첫 항목의 줄이 $~0.0, 그 글 줄이 $~0.1 이다. 코어가 바꾸면 글 줄의 글이 그 글 줄의 id 가 된다
  const p = await thrown(w.preview(out.data, 'p2'), 'INVALID_INPUT', 'data_not_accepted');
  assert.match(p.message, /^Screen p2 \(aic\.story\): the data does not fit what it takes, so nothing was imported\. 1 problem: s1 lines: "\$~0\.1" is exactly the temporary name of a new record in this import/);
  assert.deepEqual((p.details as { problems: Array<Record<string, unknown>> }).problems.map((x) => [x.item, x.field, x.value]), [['s1', 'lines', '$~0.1']]);
  await w.switchTo('p2');
  const latest = await w.latest();
  const real = (await w.ex.importData(w.ai, { data: out.data, requestId: rid(), base: latest })) as Record<string, any>;
  assert.deepEqual([real.ok, real.error, real.reason, real.summary], [false, 'INVALID_INPUT', 'data_not_accepted', p.message]);
  assert.equal(await w.latest(), latest);
  assert.deepEqual(await w.records('p2', 'row'), []);
  // 둘째 항목만 들이면 $~9.0 은 이 들이기가 쓰지 않은 이름이라 제목 그대로다
  const done = await w.importReal(out.data, { select: { items: ['s2'] } });
  assert.deepEqual((await w.exported('p2')).items, [{ id: done.ids.s2, kind: 'scene', title: '$~9.0', lines: ['Fine'], body: [] }]);
});

// --- 실행기에 바로 부르는 시험 ---

const snap = async (w: W): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const ctx = { tempNames: [], stepIndex: 0, preview: true, imported: {} };
type Item = Record<string, unknown> & { id: string };
const importOf = (s: StateSnapshot, items: Item[], instructions: Record<string, unknown> = {}, imported: Record<string, string> = {}) =>
  runner.call(story, 'importData', [s, { data: { shape: 'list', fields: {}, items } as ExchangeData, instructions }, { ...ctx, imported }]) as Record<string, any>;
/** 들이기의 변경을 얹은 상태. 임시 이름을 id 로 그대로 둔다. */
function applied(s: StateSnapshot, changes: Array<{ id: string; type: string; after: unknown }>): StateSnapshot {
  const records = { ...s.records };
  for (const c of changes) {
    if (c.after === null) delete records[c.id];
    else records[c.id] = { id: c.id, type: c.type, owner: 'p1', content: c.after as Record<string, unknown> };
  }
  return { records };
}
/** 내보내기로 본 차례. 제목(없으면 첫 글 줄)과 묶음의 제목. */
const shown = (s: StateSnapshot) =>
  ((runner.call(story, 'exportData', [s, { scope: null }]) as ExchangeData & { items: Array<Record<string, any>> }).items).map((x) => `${x.kind} ${x.title ?? x.lines?.[0]}${x.group ? ` in ${x.group}` : ''}`);

test('놓는 곳: append 는 사실 목록의 끝과 마지막 장면 뒤(그 묶음 안), after 는 at 의 사실이나 장면이나 묶음 뒤에 차례로, group 은 at 의 묶음 끝. 다른 목록의 항목은 그 목록의 끝이다', async () => {
  const w = await setup([story]);
  await sample(w);
  const s = await snap(w);
  const items: Item[] = [
    { id: 'a', kind: 'fact', title: 'F a' },
    { id: 'b', title: 'S a' },
    { id: 'c', kind: 'fact', title: 'F b' },
    { id: 'd', kind: 'scene', title: 'S b' },
  ];
  const before = ['fact Mina was twelve', 'fact The flood', 'scene Snow road', 'scene Night in Part 1'];
  const run = (instructions: Record<string, unknown>) => {
    const r = importOf(s, items, instructions);
    assert.equal(r.error, undefined, r.summary);
    return [shown(applied(s, r.changes)), r.summary];
  };
  assert.deepEqual(run({}), [
    [...before.slice(0, 2), 'fact F a', 'fact F b', ...before.slice(2), 'scene S a in Part 1', 'scene S b in Part 1'],
    'Imported 4 items into the story: 2 new facts at the end of the facts, 2 new scenes after the last scene in reading order.',
  ]);
  // 시각이 있는 f1 뒤에 든 새 사실은 시각이 없어 시각 없는 사실들의 앞(f2 앞)에 보인다
  assert.deepEqual(run({ place: { mode: 'after', at: 'f1' } }), [
    [before[0], 'fact F a', 'fact F b', before[1], ...before.slice(2), 'scene S a in Part 1', 'scene S b in Part 1'],
    'Imported 4 items into the story: 2 new facts after f1, 2 new scenes after the last scene in reading order.',
  ]);
  assert.deepEqual(run({ place: { mode: 'after', at: 's1' } }), [
    [...before.slice(0, 2), 'fact F a', 'fact F b', before[2], 'scene S a', 'scene S b', before[3]],
    'Imported 4 items into the story: 2 new facts at the end of the facts, 2 new scenes after s1.',
  ]);
  assert.deepEqual(run({ place: { mode: 'after', at: 'g1' } }), [
    [...before.slice(0, 2), 'fact F a', 'fact F b', ...before.slice(2), 'scene S a', 'scene S b'],
    'Imported 4 items into the story: 2 new facts at the end of the facts, 2 new scenes after g1.',
  ]);
  assert.deepEqual(run({ place: { mode: 'group', at: 'g1' } }), [
    [...before.slice(0, 2), 'fact F a', 'fact F b', ...before.slice(2), 'scene S a in Part 1', 'scene S b in Part 1'],
    'Imported 4 items into the story: 2 new facts at the end of the facts, 2 new scenes at the end of group "Part 1".',
  ]);
});

test('importData: 글은 표시로 읽지 않는다. 빈 글 줄과 문단, 사실의 본문, 빈 항목은 dropped 에. 사실과 장면은 서로 바뀌지 않고 빈 데이터는 거절한다. 임시 이름 꼴의 글도 보통 글로 둔다', async () => {
  const w = await setup([story]);
  await sample(w);
  const s = await snap(w);
  const plain = importOf(s, [{ id: 'a', lines: ['[x](n1) says hi'], body: ['[y](s1)', '  '] }, { id: 'b', kind: 'fact', lines: ['ok', ''], body: ['p', 'q'] }, { id: 'c' }]);
  assert.equal(plain.error, undefined, plain.summary);
  assert.deepEqual(plain.changes.filter((c: any) => c.type !== 'row').map((c: any) => [c.type, c.after.text]), [
    ['line', ['[x](n1) says hi']],
    ['para', ['[y](s1)']],
    ['line', ['ok']],
  ]);
  assert.deepEqual(plain.dropped, [
    { what: 'empty items', count: 1, note: 'No title, lines or body, so no row was made. Map a field of the data to title, lines or body' },
    { what: 'blank lines and paragraphs', count: 2, note: 'A line or a paragraph needs text, so none was made' },
    { what: 'body paragraphs of facts', count: 2, note: 'A fact has no body text. Put what matters in its lines' },
  ]);
  assert.deepEqual(Object.keys(plain.ids), ['a', 'b']);
  const kind = importOf(s, [{ id: 'a', kind: 'scene', title: 'x' }], {}, { a: 'f1' });
  assert.deepEqual([kind.error, /Item a was imported before as the fact f1, and a row cannot change between fact and scene/.test(kind.summary)], ['INVALID_INPUT', true]);
  // 글 줄의 record 가 $~0.1 이고 그 글도 $~0.1 이다. 스토리는 거절하지 않고 글 그대로 둔다. 이 들이기가 쓴 임시 이름과 똑같은 글은 코어가 거절한다(아래 시험)
  const temp = importOf(s, [{ id: 'a', lines: ['$~0.1'] }]);
  assert.equal(temp.error, undefined, temp.summary);
  assert.deepEqual(temp.changes.filter((c: any) => c.type === 'line').map((c: any) => [c.id, c.after.text]), [['$~0.1', ['$~0.1']]]);
  const none = importOf(s, [{ id: 'a', lines: [' '] }]);
  assert.deepEqual([none.error, none.summary], ['INVALID_INPUT', 'Nothing to import: no item has a title, lines or body. Map a field of the data to title, lines or body']);
  // 앞서 들인 줄이 지워졌으면 새로 만든다
  const redo = importOf(s, [{ id: 'a', title: 'Back' }], {}, { a: 's99' });
  assert.deepEqual([redo.error, redo.changes.length, redo.ids], [undefined, 1, { a: '$~0.0' }]);
});

test('큰 들이기: 장면 300개에 문단 20개씩(문단 6000개)을 실행기의 기본 한도(10초, 256MB, 8MB) 안에서 한 번에 들이고 validate 를 통과한다. 그 장면들을 다시 들여 문단 6000개를 모두 고쳐도 한도 안이다', async () => {
  const w = await setup([story]);
  await w.add([{ op: 'row.add', input: { list: 'scene', title: 'Opening' } }]);
  const s = await snap(w);
  const items = Array.from({ length: 300 }, (_, i) => ({
    id: `i${i}`,
    title: `Scene ${i}`,
    lines: [`What happens in ${i}`, `Who is there in ${i}`],
    body: Array.from({ length: 20 }, (_, k) => `Paragraph ${k} of scene ${i}. `.repeat(8)),
  }));
  const t0 = Date.now();
  const r = importOf(s, items, {}, {});
  const ms = Date.now() - t0;
  assert.equal(r.error, undefined, r.summary);
  assert.equal(r.changes.length, 300 + 600 + 6000);
  const after = applied(s, r.changes);
  assert.deepEqual(runner.call(story, 'validate', [after, r.changes.map((c: { id: string }) => c.id)]), []);
  // 임시 이름을 진짜 id 꼴로 바꾼 이야기에 같은 장면들을 다시 들인다. 문단마다 글이 달라 6000번 고친다
  const real = new Map<string, string>();
  for (const c of r.changes) real.set(c.id, `${c.type === 'row' ? 's' : c.type === 'line' ? 'l' : 'b'}${100 + real.size}`);
  const full: StateSnapshot = { records: { ...s.records } };
  for (const c of r.changes) {
    const content = { ...c.after, ...(c.after.parent ? { parent: real.get(c.after.parent) } : {}), ...(c.after.scene ? { scene: real.get(c.after.scene) } : {}) };
    full.records[real.get(c.id)!] = { id: real.get(c.id)!, type: c.type, owner: 'p1', content };
  }
  const imported = Object.fromEntries(Object.entries(r.ids as Record<string, string>).map(([k, v]) => [k, real.get(v)!]));
  const changed = items.map((x) => ({ ...x, body: x.body.map((b) => `${b}(revised)`) }));
  const t1 = Date.now();
  const again = importOf(full, changed, {}, imported);
  const ms2 = Date.now() - t1;
  assert.equal(again.error, undefined, again.summary);
  assert.equal(again.changes.length, 6000);
  assert.match(again.summary, /300 rows imported before updated \(6000 body paragraphs rewritten\)/);
  console.log(`  큰 들이기: 처음 ${ms}ms, 다시 들이기 ${ms2}ms (실행기 호출 전체, 한도는 호출마다 10000ms)`);
});

/**
 * 조작을 하나씩 plan 에 보내 들이기의 stepper 처럼 상태에 얹는다. 실행기가 plan 에 넘기는 상태에는 들이기의 표(TYPED, KIDS)가 없으므로
 * 처리기는 모든 record 를 훑는 방법으로 돈다. 들이기의 변경이 이것과 같으면 표를 쓰는 방법이 훑는 방법과 같은 결과를 낸다(트리와 같다).
 */
function stepByStep(s: StateSnapshot, ops: Array<{ op: string; input: Record<string, unknown> }>): unknown[] {
  const records = { ...s.records };
  const changes: unknown[] = [];
  ops.forEach((o, i) => {
    const out = runner.call(story, 'plan', [{ records }, o, { tempNames: [], stepIndex: i }]) as Record<string, any>;
    assert.equal(out.error, undefined, `${o.op}: ${out.summary}`);
    for (const c of out.changes) {
      if (c.after === null) delete records[c.id];
      else records[c.id] = { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
    }
    changes.push(...out.changes);
  });
  return changes;
}

test('들이기의 표: 들이기의 변경은 같은 조작을 하나씩 plan 에 보낸 것과 같다(after 로 둔 사실과 장면과 본문, 앞서 들인 장면을 고치는 다시 들이기)', async () => {
  const w = await setup([story]);
  await sample(w);
  const s = await snap(w);
  const r = importOf(s, [
    { id: 'a', kind: 'fact', title: 'F', lines: ['x'] },
    { id: 'b', title: 'S', lines: ['y', 'z'], body: ['p', 'q'] },
    { id: 'c', title: 'T', body: ['r'] },
  ], { place: { mode: 'after', at: 's1' } });
  assert.equal(r.error, undefined, r.summary);
  assert.deepEqual(
    r.changes,
    stepByStep(s, [
      { op: 'row.add', input: { list: 'fact', title: 'F', lines: ['x'] } },
      { op: 'row.add', input: { list: 'scene', title: 'S', lines: ['y', 'z'], after: 's1' } },
      { op: 'para.add', input: { scene: '$~1.0', text: 'p' } },
      { op: 'para.add', input: { scene: '$~1.0', text: 'q' } },
      { op: 'row.add', input: { list: 'scene', title: 'T', after: '$~1.0' } },
      { op: 'para.add', input: { scene: '$~4.0', text: 'r' } },
    ]),
  );
  // append: 마지막 장면 s2 가 묶음 g1 안이라 새 장면도 g1 안이다. group: g1 의 끝. after f1: 사실이 f1 뒤에 차례로
  const three = [{ id: 'a', kind: 'fact', title: 'F' }, { id: 'b', title: 'S' }, { id: 'c', kind: 'fact', title: 'G' }, { id: 'd', title: 'T', body: ['t'] }];
  const cases: Array<[Record<string, unknown>, Array<{ op: string; input: Record<string, unknown> }>]> = [
    [{}, [
      { op: 'row.add', input: { list: 'fact', title: 'F' } },
      { op: 'row.add', input: { list: 'scene', title: 'S' } },
      { op: 'row.add', input: { list: 'fact', title: 'G' } },
      { op: 'row.add', input: { list: 'scene', title: 'T' } },
      { op: 'para.add', input: { scene: '$~3.0', text: 't' } },
    ]],
    [{ place: { mode: 'group', at: 'g1' } }, [
      { op: 'row.add', input: { list: 'fact', title: 'F' } },
      { op: 'row.add', input: { list: 'scene', title: 'S', group: 'g1' } },
      { op: 'row.add', input: { list: 'fact', title: 'G' } },
      { op: 'row.add', input: { list: 'scene', title: 'T', group: 'g1' } },
      { op: 'para.add', input: { scene: '$~3.0', text: 't' } },
    ]],
    [{ place: { mode: 'after', at: 'f1' } }, [
      { op: 'row.add', input: { list: 'fact', title: 'F', after: 'f1' } },
      { op: 'row.add', input: { list: 'scene', title: 'S' } },
      { op: 'row.add', input: { list: 'fact', title: 'G', after: '$~0.0' } },
      { op: 'row.add', input: { list: 'scene', title: 'T' } },
      { op: 'para.add', input: { scene: '$~3.0', text: 't' } },
    ]],
  ];
  for (const [instructions, ops] of cases) {
    const x = importOf(s, three, instructions);
    assert.equal(x.error, undefined, x.summary);
    assert.deepEqual(x.changes, stepByStep(s, ops), JSON.stringify(instructions));
  }
  // 다시 들이기: 같은 글(표시가 있는 b1)은 그대로 두고, 다른 글은 고치고, 남은 글 줄은 지우고, 모자란 문단은 더한다
  const r2 = importOf(s, [{ id: 'k', kind: 'scene', title: 'Snow road v2', lines: ['It snows'], body: ['Mina stood at Village.', 'Second paragraph', 'Third'] }], {}, { k: 's1' });
  assert.equal(r2.error, undefined, r2.summary);
  assert.deepEqual(
    r2.changes,
    stepByStep(s, [
      { op: 'row.update', input: { row: 's1', title: 'Snow road v2' } },
      { op: 'line.update', input: { line: 'l3', text: 'It snows' } },
      { op: 'line.remove', input: { line: 'l4' } },
      { op: 'para.add', input: { scene: 's1', text: 'Third' } },
    ]),
  );
  assert.equal(r2.summary, 'Imported 1 item into the story: 1 row imported before updated (1 title, 1 line rewritten, 1 line removed, 1 body paragraph added), 1 sticker left on the removed lines and paragraphs, as removing them does (the memos stay in the memo box).');
});
