// 로그의 넘기기(plugin-guide 3.12절). 내보내기는 줄마다 line, time, level, text 의 표이고 들이기는 목록을 끝에 더한다. 실제 코어 엔진과 넘기기(Exchanges)로
// 범위(chunk, 선택), 빈 로그, 다시 들이기(ctx.imported)를 보고, 다른 화면(시험용 목록 패키지)과 주고받는다. 실제 들이기는 코어가 validate 를 돌린 뒤
// revision 하나로 남기므로 ok 이면 검사를 통과한 것이다. 줄 나누기와 한도는 실행기에 바로 불러 본다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExchangeData, StateSnapshot } from '@aic/plugin-sdk';
import { Exchanges, pluginSnapshot, Switches, type AicError, type LoadedPlugin } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { exchangePlugin } from '../../../tests/fixtures/exchange-fixture.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { log } from './load.ts';

const list = exchangePlugin('list');
let n = 0;
const rid = () => `log-x-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };

const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-log-exchange-'));
after(() => fs.rmSync(fileDir, { recursive: true, force: true }));

/** 작업 하나. 첫 플러그인이 p1(편집 인스턴스)이고 나머지를 차례로 p2, p3 으로 더한다. */
async function setup(plugins: LoadedPlugin[] = [log]) {
  const w = await world('sqlite::memory:', plugins);
  for (const p of plugins.slice(1)) ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: p.manifest.id }));
  const concepts = new ConceptScreens(w.engine, w.reads);
  const files = new WorkFiles(w.engine, w.reads);
  const ex = new Exchanges(w.engine, w.reads, concepts, files);
  const add = async (steps: Step[]) => ok(await w.apply(w.ai, await w.latest(), steps));
  const switchTo = async (to: string) => {
    const r = await new Switches(w.engine).propose(w.human, { requestId: rid(), base: await w.latest(), to });
    assert.equal(r.ok && (r as { switched?: boolean }).switched, true, JSON.stringify(r));
  };
  const data = async (id: string) => (await w.engine.exchange!.files.read(id, w.documentId)).data as Record<string, any>;
  const records = async (instance: string, type: string) => {
    const view = await w.tx((t) => w.engine.history.view(t, w.ai.participant));
    return [...view.values()].filter((r) => r.owner === instance && r.type === type).map((r) => ({ id: r.id, ...(r.content as Record<string, unknown>) }) as Record<string, any>);
  };
  const preview = (d: string, instance: string, instructions?: Record<string, unknown>) =>
    ex.importData(w.ai, { data: d, instance, preview: true, ...(instructions ? { instructions } : {}) }) as Promise<Record<string, any>>;
  const importReal = async (d: string, instructions?: Record<string, unknown>) =>
    okOf(await ex.importData(w.ai, { data: d, requestId: rid(), base: await w.latest(), ...(instructions ? { instructions } : {}) }));
  const addFile = async (text: string, name: string) => {
    const p = path.join(fileDir, `${rid()}.log`);
    fs.writeFileSync(p, text);
    return (await files.add(w.ai, p, name)).file;
  };
  return { ...w, ex, concepts, add, switchTo, data, records, preview, importReal, addFile };
}
type W = Awaited<ReturnType<typeof setup>>;

const okOf = (r: unknown) => {
  assert.equal((r as { ok?: boolean }).ok, true, JSON.stringify(r));
  return r as Record<string, any>;
};
const thrown = async (p: Promise<unknown>, code: string): Promise<AicError> => {
  try {
    await p;
  } catch (e) {
    const err = e as AicError;
    assert.equal(err.code, code, err.message);
    return err;
  }
  return assert.fail(`no ${code}`);
};

const FILE = ['2026-12-09 10:00:00 INFO started', '2026-12-09 10:00:01 ERROR failed to bind', '  at server.listen'].join('\n');

/** p1 의 로그: 파일 세 줄, AI 가 더한 줄 둘(lc1), 형식 space-date 와 이어 붙이기. */
async function sample(w: W) {
  const f = await w.addFile(FILE, 'app.log');
  await w.add([
    { op: 'log.load', input: { file: f.id, lines: 3 } },
    { op: 'line.append', input: { lines: ['2026-12-09 10:00:02 WARN retrying', '2026-12-09 10:00:03 INFO bound'] } },
    { op: 'format.set', input: { preset: 'space-date', join: true } },
  ]);
  return f;
}

test('describe().data: 내보내기는 table, 들이기는 list 이고 코어가 선언을 그대로 받는다(dataNotice 없음)', async () => {
  const w = await setup();
  const d = await w.reads.describeDocument(w.ai);
  const row = d.instances.find((i) => i.id === 'p1') as unknown as Record<string, unknown>;
  assert.deepEqual([row.exports, row.imports], ['table', ['list']]);
  // 선언은 기본 describe_document 에 싣지 않고 guides: [패키지] 로 받는 전체 사용법에 있다(rawdev 2026-12-10)
  assert.equal((d.guides as Array<Record<string, any>>).find((g) => g.package === 'aic.log')!.data, undefined);
  const guide = ((await w.reads.describeForms(w.ai, { guides: ['aic.log'] })).guides as Array<Record<string, any>>).find((g) => g.package === 'aic.log')!;
  assert.equal(guide.dataNotice, undefined);
  assert.deepEqual(Object.keys(guide.data.exports.fields), ['line', 'time', 'level', 'text']);
  const [listIn] = guide.data.imports;
  assert.deepEqual([Object.keys(listIn.fields), Object.keys(listIn.place)], [['text'], ['append']]);
  assert.match((runner.call(log, 'describe', []) as { aiGuide: string }).aiGuide, /export_data gives a table/);
  await w.storage.close();
});

test('내보내기: 파일의 줄과 더한 줄을 지금 형식으로 나눈 표. 범위는 chunk id 나 로그 id 이고, 빈 로그는 INVALID_STATE 다', async () => {
  const w = await setup();
  await thrown(w.ex.exportData(w.ai, { instance: 'p1' }), 'INVALID_STATE');
  await sample(w);
  const whole = await w.data((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.equal(whole.shape, 'table');
  assert.deepEqual(whole.columns.map((c: { key: string }) => c.key), ['line', 'time', 'level', 'text']);
  assert.deepEqual(whole.rows, [
    ['f1', '2026-12-09 10:00:00', 'info', 'started'],
    ['f2', '2026-12-09 10:00:01', 'error', 'failed to bind'],
    ['f3', '', '', '  at server.listen'],
    ['a1', '2026-12-09 10:00:02', 'warn', 'retrying'],
    ['a2', '2026-12-09 10:00:03', 'info', 'bound'],
  ]);
  assert.deepEqual(whole.notIncluded ?? [], []);
  const added = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['lc1'] } })).data);
  assert.deepEqual(added.rows.map((r: string[]) => r[0]), ['a1', 'a2']);
  const all = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['lg1', 'lc1'] } })).data);
  assert.equal(all.rows.length, 5);
  await w.storage.close();
});

test('내보내기: 큰 파일은 앞 20,000자에서 읽은 줄만 싣고 나머지 줄의 수를 notIncluded 에 적는다', async () => {
  const w = await setup();
  const big = Array.from({ length: 2000 }, (_, i) => `2026-12-09 10:00:00 INFO request ${i + 1}`).join('\n');
  const f = await w.addFile(big, 'big.log');
  await w.add([{ op: 'log.load', input: { file: f.id, lines: 2000 } }]);
  const d = await w.data((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  const readable = d.rows.length;
  assert.ok(readable > 100 && readable < 2000, String(readable));
  assert.deepEqual(d.notIncluded, [{ what: 'file lines the plugin cannot read', count: 2000 - readable, note: `Plugins get only the first 20,000 characters of a file. The whole file is work file ${f.id}` }]);
  await w.storage.close();
});

test('내보내기: 선택을 범위로 주면 고른 줄만 싣는다. 더한 줄은 지금의 글로, 로그를 지우면 TARGET_NOT_FOUND 다', async () => {
  const w = await setup();
  const f = await sample(w);
  const sel = (await w.concepts.shareSelection(w.human, null, {
    base: await w.latest(),
    payload: { format: 'aic.log/selection-1', rev: 'x', file: f.id, lines: [{ ref: 'f2', raw: '2026-12-09 10:00:01 ERROR failed to bind', rec: 'lg1' }, { ref: 'a1', raw: 'old text', rec: 'lc1' }] },
    records: ['lg1', 'lc1'],
    said: 'these two',
  } as never)) as { selection: string };
  const bySel = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: sel.selection } })).data);
  assert.deepEqual(bySel.rows, [['f2', '2026-12-09 10:00:01', 'error', 'failed to bind'], ['a1', '2026-12-09 10:00:02', 'warn', 'retrying']]);
  await w.add([{ op: 'log.clear', input: {} }]);
  const err = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: sel.selection } }), 'TARGET_NOT_FOUND');
  assert.match(err.message, /The selected lines are gone/);
  await w.storage.close();
});

test('다른 화면과 주고받기: 목록의 name 을 text 로 들여 끝에 더하고, 다시 들이면 앞서 들인 항목은 건너뛴다. 로그의 표는 목록 화면이 받는다', async () => {
  const w = await setup([log, list]);
  await sample(w);
  await w.switchTo('p2');
  await w.add([{ op: 'node.add', input: { name: 'deploy started' } }, { op: 'node.add', input: { name: 'deploy finished\nall green' } }]);
  const listOut = await w.ex.exportData(w.ai, { instance: 'p2' });
  // 로그의 표를 목록 화면에 미리 들여 본다(text 를 name 으로)
  const logOut = await w.ex.exportData(w.ai, { instance: 'p1' });
  const toList = okOf(await w.preview(logOut.data, 'p2', { map: { text: 'name' } }));
  assert.equal(toList.errors, undefined);
  await w.switchTo('p1');
  const p = okOf(await w.preview(listOut.data, 'p1', { map: { name: 'text' } }));
  assert.match(p.summary, /^Imported 2 items as 3 lines at the end of the log \(a3 to a5\)\.$/);
  const first = await w.importReal(listOut.data, { map: { name: 'text' } });
  assert.deepEqual(Object.values(first.ids).length, 2);
  const chunks = await w.records('p1', 'chunk');
  assert.deepEqual(chunks.find((c) => c.id === 'lc1')!.lines.slice(2), ['deploy started', 'deploy finished', 'all green']);
  const again = await w.importReal(listOut.data, { map: { name: 'text' } });
  assert.match(again.summary, /Imported nothing: all 2 items were imported before/);
  assert.deepEqual(again.dropped, [{ what: 'items imported before', count: 2, note: 'Skipped; they are already in the log' }]);
  await w.storage.close();
});

// --- 실행기에 바로 부르는 시험 ---

const snap = async (w: W): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const ctx = { tempNames: [], stepIndex: 0, preview: true, imported: {} };

test('importData: 줄바꿈이 든 글은 여러 줄, 2000자 넘는 줄은 잘라 dropped 에 적고, 5000줄 넘는 데이터와 목록이 아닌 데이터는 거절한다', async () => {
  const w = await setup();
  const s = await snap(w);
  const call = (items: unknown[], shape = 'list') => runner.call(log, 'importData', [s, { data: { shape, fields: {}, items } as unknown as ExchangeData, instructions: {} }, ctx]) as Record<string, any>;
  const r = call([{ id: 'i1', text: 'one\r\ntwo\n' }, { id: 'i2', text: 'z'.repeat(2500) }]);
  assert.equal(r.error, undefined, r.summary);
  assert.equal(r.summary, 'Imported 2 items as 3 lines at the end of the log (a1 to a3).');
  assert.deepEqual(r.ids, { i1: '$~0.1', i2: '$~0.1' });
  assert.deepEqual(r.changes.map((c: { id: string; type: string }) => [c.id, c.type]), [['$~0.0', 'log'], ['$~0.1', 'chunk']]);
  assert.deepEqual(r.changes[1].after.lines.map((x: string) => x.length), [3, 3, 2000]);
  assert.deepEqual(r.dropped, [{ what: 'the rest of long lines', count: 1, note: 'Lines are cut at 2,000 characters' }]);
  const many = call(Array.from({ length: 5001 }, (_, i) => ({ id: `i${i}`, text: 'x' })));
  assert.deepEqual([many.error, /more than 5,000 lines/.test(many.summary)], ['INVALID_INPUT', true]);
  assert.equal(call([], 'tree').error, 'INVALID_INPUT');
  await w.storage.close();
});
