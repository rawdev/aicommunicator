// Code Viewer 의 넘기기(plugin-guide 3.12절, draft_plugin_exchange.md). 내보내기의 모양과 범위, 들이기(append), 다시 들이기(ctx.imported), 글이
// 바이트 그대로 오는지, 한도를 넘은 항목의 거절을 실제 코어 엔진과 넘기기(Exchanges)로 본다. 실제 들이기는 코어가 validate 를 돌린 뒤 revision 하나로
// 남기므로, ok 이면 검사를 통과한 것이다. 상태에 따른 거절은 실행기에 바로 불러 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExchangeData, StateSnapshot } from '@aic/plugin-sdk';
import { Exchanges, pluginSnapshot, Switches, type AicError, type LoadedPlugin } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { exchangePlugin } from '../../../tests/fixtures/exchange-fixture.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { codeViewer } from './load.ts';

const list = exchangePlugin('list');
let n = 0;
const rid = () => `code-x-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };

/** 작업 하나. 첫 플러그인이 p1(편집 인스턴스)이고 나머지를 차례로 p2, p3 으로 더한다. */
async function setup(plugins: LoadedPlugin[] = [codeViewer, codeViewer]) {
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
  const records = async (instance: string) => {
    const view = await w.tx((t) => w.engine.history.view(t, w.ai.participant));
    return [...view.values()]
      .filter((r) => r.owner === instance && r.type === 'snippet')
      .sort((a, b) => Number(a.id.slice(4)) - Number(b.id.slice(4)))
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

/** 줄 끝 CRLF, 탭, 줄 끝 빈칸, 앞의 빈 줄, 끝의 빈 줄이 든 글. 들이기를 지나도 한 바이트도 바뀌지 않아야 한다. */
const RAW = '\r\n\tSELECT 1;   \r\n\r\n  -- note\t \r\nGO\n\n';
const SQL = 'CREATE PROCEDURE dbo.usp_a\r\nAS\r\nSELECT 1;';

async function sample(w: W) {
  return (
    await w.add([
      { op: 'snippet.add', as: '$a', input: { title: 'dbo.usp_a', language: 'mssql', source: SQL } },
      { op: 'snippet.add', as: '$b', input: { title: 'raw.sql', source: RAW } },
      { op: 'snippet.add', as: '$c', input: { title: 'report.py', source: 'print(1)\n' } },
    ])
  ).ids as Record<string, string>;
}

test('describe().data: 내보내기도 들이기도 list 이고 코어가 선언을 그대로 받는다(dataNotice 없음)', async () => {
  const w = await setup([codeViewer]);
  const d = await w.reads.describeDocument(w.ai);
  const row = d.instances.find((i) => i.id === 'p1') as unknown as Record<string, unknown>;
  assert.deepEqual([row.exports, row.imports], ['list', ['list']]);
  // 선언은 기본 describe_document 에 싣지 않고 guides: [패키지] 로 받는 전체 사용법에 있다(rawdev 2026-12-10)
  assert.equal((d.guides as Array<Record<string, any>>).find((g) => g.package === 'aic.code-viewer')!.data, undefined);
  const guide = ((await w.reads.describeForms(w.ai, { guides: ['aic.code-viewer'] })).guides as Array<Record<string, any>>).find((g) => g.package === 'aic.code-viewer')!;
  assert.equal(guide.dataNotice, undefined);
  assert.deepEqual(Object.keys(guide.data.exports.fields), ['title', 'language', 'source']);
  const [listIn] = guide.data.imports;
  assert.equal(guide.data.imports.length, 1);
  assert.deepEqual(Object.entries(listIn.fields).map(([k, v]: [string, any]) => [k, v.type, v.required ?? false]), [['title', 'text', true], ['language', 'text', false], ['source', 'text', true]]);
  assert.deepEqual([Object.keys(listIn.place), listIn.extras, listIn.options], [['append'], undefined, undefined]);
  assert.match((runner.call(codeViewer, 'describe', []) as { aiGuide: string }).aiGuide, /Moving data to and from other screens: export_data gives a list of snippets/);
});

test('내보내기: 목록의 차례로 조각마다 id, title, language, source(저장한 그대로). records 는 그 조각만', async () => {
  const w = await setup([codeViewer]);
  await thrown(w.ex.exportData(w.ai, { instance: 'p1' }), 'INVALID_STATE');
  const s = await sample(w);
  const whole = await w.data((await w.ex.exportData(w.ai, { instance: 'p1' })).data);
  assert.deepEqual(whole.items, [
    { id: s.$a, title: 'dbo.usp_a', language: 'sql', source: SQL },
    { id: s.$b, title: 'raw.sql', language: 'sql', source: RAW },
    { id: s.$c, title: 'report.py', language: 'python', source: 'print(1)\n' },
  ]);
  assert.deepEqual(whole.notIncluded, []);
  const some = await w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: [s.$c, s.$a] } })).data);
  assert.deepEqual((some.items as Array<{ id: string }>).map((x) => x.id), [s.$a, s.$c]);
});

test('선택으로 내보내기: 고른 차례대로 줄 범위는 범위마다 조각 하나(id 는 code1:2-3, 글은 지금 그 줄 그대로), 조각 전체는 그 조각이고 여러 조각이 함께 나온다. 다른 모양의 선택은 records 의 조각 전체다', async () => {
  const w = await setup([codeViewer]);
  const s = await sample(w);
  const base = await w.latest();
  const share = async (payload: unknown, records: string[]) =>
    ((await w.concepts.shareSelection(w.human, null, { base: await w.latest(), role: 'change', payload, records, said: 'these lines' } as never)) as { selection: string }).selection;
  const exported = async (selection: string) => w.data((await w.ex.exportData(w.ai, { instance: 'p1', scope: { selection } })).data);
  const payload = (items: unknown[]) => ({ format: 'aic.code-viewer/selection-1', rev: base, open: s.$a, items });
  const range = (snippet: string, lines: [number, number], text: string) => ({ snippet, title: 't', language: 'sql', lines, text });
  const lines = await exported(await share(payload([range(s.$a, [2, 3], 'AS\r\nSELECT 1;'), range(s.$b, [4, 99], ''), { snippet: s.$c, title: 'report.py', language: 'python' }]), [s.$a, s.$b, s.$c]));
  assert.deepEqual(lines.items, [
    { id: `${s.$a}:2-3`, title: 'dbo.usp_a (lines 2 to 3)', language: 'sql', source: 'AS\r\nSELECT 1;' },
    // 끝을 넘은 범위는 마지막 줄까지다
    { id: `${s.$b}:4-7`, title: 'raw.sql (lines 4 to 7)', language: 'sql', source: '  -- note\t \r\nGO\n\n' },
    { id: s.$c, title: 'report.py', language: 'python', source: 'print(1)\n' },
  ]);
  assert.deepEqual(lines.notIncluded, [{ what: `lines of ${s.$a} outside the selection`, count: 1 }, { what: `lines of ${s.$b} outside the selection`, count: 3 }]);
  const other = await exported(await share({ lines: [1, 2] }, [s.$a]));
  assert.deepEqual((other.items as Array<{ id: string }>).map((x) => x.id), [s.$a]);
  const none = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: await share(payload([]), []) } }), 'INVALID_INPUT');
  assert.match(none.message, /No lines were selected/);
  const beyond = await thrown(w.ex.exportData(w.ai, { instance: 'p1', scope: { selection: await share(payload([range(s.$c, [9, 12], 'x')]), [s.$c]) } }), 'INVALID_INPUT');
  assert.match(beyond.message, /past the end of their snippets now \(code3:9-12\)/);
});

test('들이기와 다시 들이기: 다른 Code Viewer 로 넘기면 글이 바이트 그대로 온다(CRLF, 탭, 줄 끝 빈칸, 앞뒤 빈 줄). 다시 들이면 같은 조각의 바뀐 칸만 고친다', async () => {
  const w = await setup();
  const s = await sample(w);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const p = okOf(await w.preview(out.data, 'p2'));
  assert.deepEqual([p.create, p.errors, p.dropped], [{ snippet: 3 }, undefined, []]);
  assert.equal(p.summary, 'Imported 3 items into the code list: 3 new snippets.');
  await w.switchTo('p2');
  const first = await w.importReal(out.data);
  assert.deepEqual(Object.keys(first.ids), [s.$a, s.$b, s.$c]);
  const got = await w.records('p2');
  assert.deepEqual(got.map((x) => [x.title, x.language, x.source]), [['dbo.usp_a', 'sql', SQL], ['raw.sql', 'sql', RAW], ['report.py', 'python', 'print(1)\n']]);
  assert.equal(Buffer.from(got[1].source, 'utf8').equals(Buffer.from(RAW, 'utf8')), true);

  // 사람이 p2 에서 언어를 고쳤다. 원본에서는 이름과 글을 고치고 조각 하나를 더했다
  await w.add([{ op: 'snippet.update', input: { snippet: first.ids[s.$c], language: 'text' } }]);
  await w.switchTo('p1');
  await w.add([{ op: 'snippet.update', input: { snippet: s.$a, title: 'dbo.usp_a2' } }, { op: 'snippet.update', input: { snippet: s.$b, source: `${RAW}-- more\r\n` } }]);
  await w.add([{ op: 'snippet.add', input: { title: 'new.ts', source: 'export {}' } }]);
  await w.switchTo('p2');
  const again = await w.importReal((await w.ex.exportData(w.ai, { instance: 'p1' })).data, { drop: ['language'] });
  assert.equal(again.summary, 'Imported 4 items into the code list: 1 new snippet, 3 snippets imported before kept (2 updated).');
  assert.deepEqual(Object.fromEntries(Object.entries(again.ids).filter(([k]) => k in first.ids)), first.ids);
  const after = await w.records('p2');
  assert.deepEqual(after.map((x) => [x.title, x.language]), [['dbo.usp_a2', 'sql'], ['raw.sql', 'sql'], ['report.py', 'text'], ['new.ts', 'typescript']]);
  assert.equal(after[1].source, `${RAW}-- more\r\n`);
});

test('다른 화면의 목록: map 으로 칸 이름을 바꾸고, 꼭 있어야 하는 source 가 없으면 코어가 data_not_accepted 로 거절한다. 한도를 넘은 항목은 어느 항목인지 붙여 거절한다', async () => {
  const w = await setup([codeViewer, list]);
  await w.switchTo('p2');
  await w.add([{ op: 'node.add', input: { name: 'notes.md', color: 'red' } }]);
  const listOut = await w.ex.exportData(w.ai, { instance: 'p2' });
  const missing = await thrown(w.preview(listOut.data, 'p1', { map: { name: 'title' } }), 'INVALID_INPUT', 'data_not_accepted');
  assert.match(missing.message, /source/);
  const p = okOf(await w.preview(listOut.data, 'p1', { map: { name: 'title', color: 'source' } }));
  assert.deepEqual([p.create, p.dropped], [{ snippet: 1 }, []]);
  // 한도는 snippet.add 가 그대로 거절하고, 코어는 어느 항목인지 붙은 그 글을 instructions_invalid 로 전한다
  const lines = Array.from({ length: 10001 }, () => 'x').join('\n');
  await w.add([{ op: 'node.add', input: { name: lines, color: 'blue' } }]);
  const longOut = await w.ex.exportData(w.ai, { instance: 'p2' });
  const tooLong = await thrown(w.preview(longOut.data, 'p1', { map: { name: 'source', color: 'title' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(tooLong.message, /Item n2: Split source longer than 200,000 characters or 10,000 lines into separate snippets/);
  const snap = async (): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
  const ctx = { tempNames: [], stepIndex: 0, preview: true, imported: {} };
  const r = runner.call(codeViewer, 'importData', [await snap(), { data: { shape: 'list', fields: {}, items: [{ id: 'ok', title: 'a.sql', source: 'x' }, { id: 'long', title: 'b.sql', source: lines }] } as ExchangeData, instructions: {} }, ctx]) as Record<string, any>;
  assert.deepEqual(r, { error: 'INVALID_INPUT', summary: 'Item long: Split source longer than 200,000 characters or 10,000 lines into separate snippets.' });
  const guessed = runner.call(codeViewer, 'importData', [await snap(), { data: { shape: 'list', fields: {}, items: [{ id: 'g', title: 'tool.ps1', source: 'Get-Item .' }, { id: 'h', title: 'Q', language: 'T-SQL', source: 'SELECT 1' }] } as ExchangeData, instructions: {} }, ctx]) as Record<string, any>;
  assert.deepEqual(guessed.changes.map((c: any) => [c.id, c.after.language]), [['$~0', 'powershell'], ['$~1', 'sql']]);
  assert.deepEqual(guessed.ids, { g: '$~0', h: '$~1' });
});
