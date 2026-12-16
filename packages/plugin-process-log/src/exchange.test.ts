// 작업 과정 기록의 넘기기(plugin-guide 3.12절, draft_plugin_exchange.md). 내보내기의 모양과 범위, 보낸 표시를 빼고 수만 적는 것, 들이기(append),
// 다시 들이기(ctx.imported)와 보낸 표시가 있던 메모를 고칠 때의 표시, 거절에 붙는 항목 이름을 실제 코어 엔진과 넘기기(Exchanges)로 본다. 실제 들이기는
// 코어가 validate 를 돌린 뒤 revision 하나로 남기므로, ok 이면 검사를 통과한 것이다. 상태에 따른 거절과 큰 들이기는 실행기에 바로 불러 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExchangeData, StateSnapshot } from '@aic/plugin-sdk';
import { Exchanges, pluginSnapshot, Switches, type AicError, type LoadedPlugin } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { exchangePlugin } from '../../../tests/fixtures/exchange-fixture.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { processLog } from './load.ts';

const list = exchangePlugin('list');
let n = 0;
const rid = () => `log-x-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };

/** 작업 하나. 첫 플러그인이 p1(편집 인스턴스)이고 나머지를 차례로 p2, p3 으로 더한다. */
async function setup(plugins: LoadedPlugin[] = [processLog, processLog]) {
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
  /** 그 인스턴스의 메모를 목록의 차례로. */
  const records = async (instance: string) => {
    const view = await w.tx((t) => w.engine.history.view(t, w.ai.participant));
    return [...view.values()]
      .filter((r) => r.owner === instance && r.type === 'log')
      .sort((a, b) => (a.content as { order: number }).order - (b.content as { order: number }).order)
      .map((r) => ({ id: r.id, ...(r.content as Record<string, unknown>) }) as Record<string, any>);
  };
  const preview = (d: string, instance: string, instructions?: Record<string, unknown>) =>
    ex.importData(w.ai, { data: d, instance, preview: true, ...(instructions ? { instructions } : {}) }) as Promise<Record<string, any>>;
  const importReal = async (d: string, instructions?: Record<string, unknown>) =>
    okOf(await ex.importData(w.ai, { data: d, requestId: rid(), base: await w.latest(), ...(instructions ? { instructions } : {}) }));
  const snap = async (): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
  return { ...w, ex, concepts, add, switchTo, data, records, preview, importReal, snap };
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
const ctx = { tempNames: [], stepIndex: 0, preview: true, imported: {} };
const listData = (items: Array<Record<string, unknown>>) => ({ data: { shape: 'list', fields: {}, items } as ExchangeData, instructions: {} });

const CODE = '\n    indented()\r\n  next()  \n';

/** 메모 셋. 셋째를 맨 위로 옮겨 목록의 차례가 id 차례와 다르게 하고, 둘을 보낸 것으로 표시한다. */
async function sample(w: W) {
  const ids = (
    await w.add([
      { op: 'log.add', as: '$a', input: { title: 'Store in one SQLite file', decided: 'Work data goes in one SQLite file.', why: 'No server to install.' } },
      { op: 'log.add', as: '$b', input: { title: 'Backup command', decided: 'Back up by copying the file.', code: CODE } },
      { op: 'log.add', as: '$c', input: { title: 'Work names', decided: 'The person names the work.' } },
    ])
  ).ids as Record<string, string>;
  await w.add([{ op: 'log.move', input: { log: ids.$c, after: null } }]);
  await w.add([{ op: 'log.markSent', input: { logs: [ids.$a, ids.$b], representation: 'r-1a2b' } }]);
  return ids;
}

test('describe().data: 내보내기도 들이기도 list 이고 코어가 선언을 그대로 받는다(dataNotice 없음)', async () => {
  const w = await setup([processLog]);
  const d = await w.reads.describeDocument(w.ai);
  const row = d.instances.find((i) => i.id === 'p1') as unknown as Record<string, unknown>;
  assert.deepEqual([row.exports, row.imports], ['list', ['list']]);
  // 선언은 기본 describe_document 에 싣지 않고 guides: [패키지] 로 받는 전체 사용법에 있다(rawdev 2026-12-10)
  assert.equal((d.guides as Array<Record<string, any>>).find((g) => g.package === 'aic.process-log')!.data, undefined);
  const guide = ((await w.reads.describeForms(w.ai, { guides: ['aic.process-log'] })).guides as Array<Record<string, any>>).find((g) => g.package === 'aic.process-log')!;
  assert.equal(guide.dataNotice, undefined);
  assert.deepEqual(Object.keys(guide.data.exports.fields), ['title', 'decided', 'why', 'code']);
  const [listIn] = guide.data.imports;
  assert.equal(guide.data.imports.length, 1);
  assert.deepEqual(
    Object.entries(listIn.fields).map(([k, v]: [string, any]) => [k, v.type, v.required ?? false]),
    [['title', 'text', true], ['decided', 'text', true], ['why', 'text', false], ['code', 'text', false]],
  );
  assert.deepEqual([Object.keys(listIn.place), listIn.extras, listIn.options], [['append'], undefined, undefined]);
  const aiGuide = (runner.call(processLog, 'describe', []) as { aiGuide: string }).aiGuide;
  assert.match(aiGuide, /Moving data to and from other screens: export_data gives the memos as a list/);
  assert.match(aiGuide, /An imported memo is not saved to AiAkiv until you do steps 2 to 6/);
});

test('내보내기: 목록의 차례로 메모마다 id, title, decided, why, code(없는 칸은 빼고). 보낸 표시는 빼고 notIncluded 에 수만 적는다. records 와 화면의 선택은 그 메모만', async () => {
  const w = await setup([processLog]);
  await thrown(w.ex.exportData(w.ai, { instance: 'p1' }), 'INVALID_STATE');
  const s = await sample(w);
  const whole = await w.data((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.equal(whole.shape, 'list');
  assert.deepEqual(whole.items, [
    { id: s.$c, title: 'Work names', decided: 'The person names the work.' },
    { id: s.$a, title: 'Store in one SQLite file', decided: 'Work data goes in one SQLite file.', why: 'No server to install.' },
    // log.add 가 저장할 때 맞춘 글(줄바꿈은 LF, 앞의 빈 줄과 끝의 빈칸을 지움)이 그대로 나간다
    { id: s.$b, title: 'Backup command', decided: 'Back up by copying the file.', code: '    indented()\n  next()' },
  ]);
  const sentNote = 'Whether the memo was saved to AiAkiv from this log (log.markSent). Imported memos have none';
  assert.deepEqual(whole.notIncluded, [{ what: 'sent marks', count: 2, note: sentNote }]);

  const some = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: [s.$b, s.$c] } })).data);
  assert.deepEqual([(some.items as Array<{ id: string }>).map((x) => x.id), some.notIncluded], [[s.$c, s.$b], [{ what: 'sent marks', count: 1, note: sentNote }]]);
  const unsent = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: [s.$c] } })).data);
  assert.deepEqual(unsent.notIncluded, []);

  const share = async (logs: string[]) =>
    ((await w.concepts.shareSelection(w.human, null, {
      base: await w.latest(),
      payload: { format: 'aic.process-log/selection-1', rev: 'x', logs },
      records: logs,
      said: 'these memos',
    } as never)) as { selection: string }).selection;
  const bySel = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: await share([s.$a, s.$c]) } })).data);
  assert.deepEqual((bySel.items as Array<{ id: string }>).map((x) => x.id), [s.$c, s.$a]);

  // 지운 메모만 고른 범위와 빈 선택은 실행기에 바로 불러 본다(코어가 먼저 걸러 내는 것과 무관하게 논리가 스스로 거절한다)
  const state = await w.snap();
  assert.deepEqual(runner.call(processLog, 'exportData', [state, { scope: { records: ['lg99'] } }]), {
    error: 'TARGET_NOT_FOUND',
    summary: 'The selected memos were removed since: lg99. Export all memos, or give memo ids that exist',
  });
  const empty = runner.call(processLog, 'exportData', [state, { scope: { selection: { payload: { format: 'aic.process-log/selection-1', rev: 'x', logs: [] }, records: [] } } }]);
  assert.deepEqual(empty, { error: 'INVALID_INPUT', summary: 'The selection has no memo. Select memos on the screen, give memo ids in records, or leave scope out for all memos' });
});

test('들이기와 다시 들이기: 다른 작업 과정 기록으로 넘기면 메모가 끝에 붙고 보낸 표시가 없다. 다시 들이면 같은 메모의 바뀐 칸만 고치고, 보낸 메모는 "보낸 뒤 고침" 이 된다', async () => {
  const w = await setup();
  const s = await sample(w);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const p = okOf(await w.preview(out.data, 'p2'));
  assert.deepEqual([p.create, p.errors, p.dropped], [{ log: 3 }, undefined, []]);
  assert.equal(p.summary, 'Imported 3 items into the process log: 3 new memos at the end. Imported memos have no sent mark.');

  await w.switchTo('p2');
  await w.add([{ op: 'log.add', input: { title: 'Already here', decided: 'A memo written in p2 first.' } }]);
  const first = await w.importReal(out.data);
  assert.deepEqual(Object.keys(first.ids), [s.$c, s.$a, s.$b]);
  const got = await w.records('p2');
  assert.deepEqual(
    got.map(({ id: _id, order: _order, ...rest }) => rest),
    [
      { title: 'Already here', decided: 'A memo written in p2 first.' },
      { title: 'Work names', decided: 'The person names the work.' },
      { title: 'Store in one SQLite file', decided: 'Work data goes in one SQLite file.', why: 'No server to install.' },
      { title: 'Backup command', decided: 'Back up by copying the file.', code: '    indented()\n  next()' },
    ],
  );
  assert.deepEqual(got.slice(1).map((x) => x.id), [first.ids[s.$c], first.ids[s.$a], first.ids[s.$b]]);

  // p2 에서 들인 메모 둘을 AiAkiv 로 보냈고, 하나는 맨 위로 옮겼다. 원본에서는 두 메모의 칸을 고치고 메모 하나를 더했다
  const [mc, ma, mb] = [first.ids[s.$c], first.ids[s.$a], first.ids[s.$b]];
  await w.add([{ op: 'log.markSent', input: { logs: [ma, mb], representation: 'r-9z' } }]);
  await w.add([{ op: 'log.move', input: { log: mb, after: null } }]);
  await w.switchTo('p1');
  await w.add([
    { op: 'log.update', input: { log: s.$a, decided: 'Work data goes in one SQLite file in the data folder.' } },
    { op: 'log.update', input: { log: s.$c, title: 'Work names are chosen by the person' } },
    { op: 'log.add', input: { title: 'New memo', decided: 'Added after the first import.' } },
  ]);
  await w.switchTo('p2');
  const again = await w.importReal((await w.ex.exportData(w.ai, { instance: 'p1' })).data, { drop: ['why'] });
  assert.equal(
    again.summary,
    'Imported 4 items into the process log: 1 new memo at the end, 3 memos imported before kept (2 updated). Imported memos have no sent mark. 1 updated memo had been saved to AiAkiv, so it now shows edited after saving.',
  );
  assert.deepEqual(Object.fromEntries(Object.entries(again.ids).filter(([k]) => k in first.ids)), first.ids);
  const after = await w.records('p2');
  assert.deepEqual(after.map((x) => x.id).slice(0, 4), [mb, (got[0] as { id: string }).id, mc, ma]);
  const byId = Object.fromEntries(after.map((x) => [x.id, x]));
  assert.equal(byId[mc].title, 'Work names are chosen by the person');
  assert.equal(byId[mc].sent, undefined);
  // 바뀐 메모는 표시가 "보낸 뒤 고침" 이 되고, 데이터에서 뺀 why 는 그대로다. 바뀌지 않은 보낸 메모의 표시는 그대로다
  assert.deepEqual([byId[ma].decided, byId[ma].why, byId[ma].sent], ['Work data goes in one SQLite file in the data folder.', 'No server to install.', { to: 'AiAkiv', representation: 'r-9z', changed: true }]);
  assert.deepEqual(byId[mb].sent, { to: 'AiAkiv', representation: 'r-9z' });
  assert.deepEqual([after[4].title, after[4].sent], ['New memo', undefined]);
});

test('다른 화면의 목록: map 으로 칸 이름을 바꾸고, 꼭 있어야 하는 decided 가 없으면 코어가 data_not_accepted 로 거절한다. log.add 가 받지 않는 항목은 어느 항목인지 붙여 거절한다', async () => {
  const w = await setup([processLog, list]);
  await w.switchTo('p2');
  await w.add([{ op: 'node.add', input: { name: 'Use SQLite', color: 'red' } }]);
  const listOut = await w.ex.exportData(w.ai, { instance: 'p2' });
  const missing = await thrown(w.preview(listOut.data, 'p1', { map: { name: 'title' } }), 'INVALID_INPUT', 'data_not_accepted');
  assert.match(missing.message, /decided/);
  const p = okOf(await w.preview(listOut.data, 'p1', { map: { name: 'title', color: 'decided' } }));
  assert.deepEqual([p.create, p.dropped], [{ log: 1 }, []]);
  // 한 줄이어야 하는 제목에 줄바꿈이 든 항목은 log.add 가 거절하고, 코어는 어느 항목인지 붙은 그 글을 instructions_invalid 로 전한다
  await w.add([{ op: 'node.add', input: { name: 'two\nlines', color: 'blue' } }]);
  const twoOut = await w.ex.exportData(w.ai, { instance: 'p2' });
  const twoLines = await thrown(w.preview(twoOut.data, 'p1', { map: { name: 'title', color: 'decided' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(twoLines.message, /Item n2: Write title on one line/);

  const state = await w.snap();
  const long = runner.call(processLog, 'importData', [state, listData([{ id: 'ok', title: 'a', decided: 'b' }, { id: 'long', title: 'x'.repeat(201), decided: 'b' }]), ctx]);
  assert.deepEqual(long, { error: 'INVALID_INPUT', summary: 'Item long: title is 201 characters, over the limit of 200. Shorten the title to a one-line name and put the details in decided' });
  const blank = runner.call(processLog, 'importData', [state, listData([{ id: 'sp', title: 'a', decided: '   ' }]), ctx]);
  assert.deepEqual(blank, { error: 'INVALID_INPUT', summary: 'Item sp: decided is empty. Give text' });
  const table = runner.call(processLog, 'importData', [state, { data: { shape: 'table', fields: {}, rows: [] } as unknown as ExchangeData, instructions: {} }, ctx]);
  assert.deepEqual(table, { error: 'INVALID_INPUT', summary: 'The process log takes list data, not table' });
});

/**
 * 조작을 하나씩 plan 에 보내 들이기의 stepper 처럼 상태에 얹는다. 실행기가 plan 에 넘기는 상태에는 들이기의 목록 차례(LISTS)가 없으므로 처리기는
 * 모든 record 를 정렬하는 길로 돈다. 들이기의 변경이 이것과 같으면 들이기가 조작과 다른 길을 쓰지 않았고, 목록 차례를 쓰는 길이 정렬하는 길과 같다.
 */
function stepByStep(s: StateSnapshot, ops: Array<[string, Record<string, unknown>, number]>): Array<Record<string, any>> {
  const records = { ...s.records };
  const changes: Array<Record<string, any>> = [];
  for (const [op, input, stepIndex] of ops) {
    const out = runner.call(processLog, 'plan', [{ records }, { op, input }, { tempNames: [], stepIndex }]) as Record<string, any>;
    assert.equal(out.error, undefined, `${op}: ${out.summary}`);
    for (const c of out.changes) records[c.id] = { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
    changes.push(...out.changes);
  }
  return changes;
}

test('들이기의 변경은 log.add 와 log.update 를 하나씩 부른 것과 같다. 앞서 들인 메모가 지워졌으면 새로 만든다. 순서 값을 모두 다시 매기는 때도 같다', async () => {
  const w = await setup([processLog]);
  const s = await sample(w);
  const state = await w.snap();
  const items = [
    { id: 'x', title: 'New', decided: 'Made by import', why: 'reason', code: 'a()\r\nb()' },
    { id: 'y', title: 'Store in one SQLite file', decided: 'Work data goes in one SQLite file.' },
    { id: 'z', title: 'Gone before', decided: 'Its memo was removed' },
  ];
  const r = runner.call(processLog, 'importData', [state, listData(items), { ...ctx, imported: { y: s.$a, z: 'lg99' } }]) as Record<string, any>;
  assert.equal(r.error, undefined, r.summary);
  // y 는 앞서 들인 메모(lg1)와 칸이 같아 변경이 없다(1번 단계의 log.update 는 얹지 않는다). 보낸 표시도 그대로다
  assert.deepEqual(
    r.changes,
    stepByStep(state, [
      ['log.add', { title: 'New', decided: 'Made by import', why: 'reason', code: 'a()\r\nb()' }, 0],
      ['log.add', { title: 'Gone before', decided: 'Its memo was removed' }, 2],
    ]),
  );
  assert.deepEqual(r.ids, { x: '$~0.0', y: s.$a, z: '$~2.0' });
  assert.equal(r.summary, 'Imported 3 items into the process log: 2 new memos at the end, 1 memo imported before kept (0 updated). Imported memos have no sent mark.');
  assert.equal(r.changes[0].after.code, 'a()\nb()');

  // 맨 끝 메모의 순서 값이 정수 한도 가까이면 첫 메모가 모든 메모의 순서 값을 다시 매긴다. 들이기의 목록 차례도 그 뒤를 따라 다음 메모가 맨 끝에 든다
  const b = state.records[s.$b];
  const tail: StateSnapshot = { records: { ...state.records, [s.$b]: { ...b, content: { ...(b.content as object), order: Number.MAX_SAFE_INTEGER - 10 } } } };
  const three = ['P', 'Q', 'R'].map((x) => ({ id: x, title: x, decided: x.toLowerCase() }));
  const renumbered = runner.call(processLog, 'importData', [tail, listData(three), ctx]) as Record<string, any>;
  assert.equal(renumbered.error, undefined, renumbered.summary);
  assert.deepEqual(renumbered.changes, stepByStep(tail, three.map((x, i): [string, Record<string, unknown>, number] => ['log.add', { title: x.title, decided: x.decided }, i])));
  assert.deepEqual(
    renumbered.changes.map((c: any) => [c.id, c.after.order]),
    [[s.$c, 1024], [s.$a, 2048], [s.$b, 3072], ['$~0.0', 4096], ['$~1.0', 5120], ['$~2.0', 6144]],
  );
});

test('큰 들이기: 1000 항목의 목록도 실행기의 기본 한도(10초, 256MB, 8MB) 안에서 들이고 validate 를 통과한다. 1000 메모가 있는 기록에 1000 항목을 더 들이거나 다시 들여 모두 고쳐도 한도 안이다', async () => {
  const w = await setup([processLog]);
  const s = await w.snap();
  const items = Array.from({ length: 1000 }, (_, i) => ({ id: `i${i}`, title: `memo ${i}`, decided: `decided ${i}`, ...(i % 3 ? {} : { why: `why ${i}` }) }));
  const r = runner.call(processLog, 'importData', [s, listData(items), { ...ctx, preview: false }]) as Record<string, any>;
  assert.equal(r.error, undefined, r.summary);
  assert.equal(r.changes.length, 1000);
  const real = (id: string) => `lg${Number(id.slice(2, -2)) + 1}`;
  const full: StateSnapshot = { records: {} };
  for (const c of r.changes) full.records[real(c.id)] = { id: real(c.id), type: c.type, owner: 'p1', content: c.after };
  assert.deepEqual(runner.call(processLog, 'validate', [full, Object.keys(full.records)]), []);
  // 메모마다 모든 record 를 다시 정렬하면 이 꼴이 한도를 넘었다
  const added = runner.call(processLog, 'importData', [full, listData(items), { ...ctx, preview: false }]) as Record<string, any>;
  assert.equal(added.error, undefined, added.summary);
  assert.equal(added.changes.length, 1000);
  assert.equal(added.changes[999].after.order, 2000 * 1024);
  const imported = Object.fromEntries(Object.entries(r.ids as Record<string, string>).map(([k, v]) => [k, real(v)]));
  const more = runner.call(processLog, 'importData', [full, listData(items.map((x) => ({ ...x, decided: `${x.decided} again` }))), { ...ctx, preview: false, imported }]) as Record<string, any>;
  assert.equal(more.error, undefined, more.summary);
  assert.equal(more.changes.length, 1000);
  assert.match(more.summary, /1000 memos imported before kept \(1000 updated\)/);
});
