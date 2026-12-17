// Code Viewer 의 조작과 검사, AI 읽기(docs/ko/plugins/code-viewer.md). 실제 코어 엔진과 격리 실행기에 올려 돌린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { pluginSnapshot } from '../../core/src/index.ts';
import { codeViewer } from './load.ts';

const content = async (w: World, id: string) =>
  (await w.tx(async (t) => (await w.engine.history.view(t, w.ai.participant)).get(id)?.content)) as Record<string, any> | undefined;
const read = async (w: World, target?: string) =>
  (await w.reads.readConcept(w.ai, target ? { target } : null)).text.split('\nMemo box')[0];

const PROC = 'CREATE PROCEDURE dbo.usp_login @user nvarchar(50)\r\nAS\r\nBEGIN\r\n  SELECT 1;\r\nEND';

test('snippet.add 는 code 앞 글자의 id 를 주고, 글은 줄 끝까지 그대로 둔다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  const r = ok(
    await w.apply(w.ai, w.first, [
      { op: 'snippet.add', as: '$p', input: { title: '  dbo.usp_login  ', language: 'sql', source: PROC } },
      { op: 'snippet.add', as: '$c', input: { title: 'Hash', language: 'cpp', source: 'int f() { return 1; }' } },
    ]),
  );
  assert.equal(r.ids.$p, 'code1');
  assert.equal(r.ids.$c, 'code2');
  assert.deepEqual(await content(w, 'code1'), { title: 'dbo.usp_login', language: 'sql', source: PROC });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('언어는 정해진 목록으로 막지 않는다: 흔한 이름은 바꾸고, 모르는 이름은 그대로, 없으면 확장자로 짐작한다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  const steps = [
    ['a', 'MSSQL'],
    ['b', 'C++'],
    ['c', 'c#'],
    ['d', 'js'],
    ['e', 'haskell'],
    ['f', 'Fortran'],
  ].map(([title, language]) => ({ op: 'snippet.add', input: { title, language, source: 'x' } }));
  ok(await w.apply(w.ai, w.first, steps));
  const languages = [];
  for (let i = 1; i <= 6; i++) languages.push((await content(w, `code${i}`))!.language);
  assert.deepEqual(languages, ['sql', 'cpp', 'csharp', 'javascript', 'haskell', 'fortran']);

  ok(
    await w.apply(w.ai, await w.latest(), [
      { op: 'snippet.add', input: { title: 'tools/report.py', source: 'print(1)' } },
      { op: 'snippet.add', input: { title: 'dbo.usp_logout', source: 'SELECT 1' } },
      { op: 'snippet.add', input: { title: 'deploy.yml', language: '', source: 'a: 1' } },
    ]),
  );
  assert.equal((await content(w, 'code7'))!.language, 'python');
  assert.equal((await content(w, 'code8'))!.language, 'text', '확장자가 모르는 것이면 text');
  assert.equal((await content(w, 'code9'))!.language, 'yaml');
});

test('틀린 언어, 빈 이름, 빈 글은 고치는 방법과 함께 거절한다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  const add = (input: Record<string, unknown>) => w.apply(w.ai, w.first, [{ op: 'snippet.add', input }]);
  assert.match(fail(await add({ title: 'a', language: 'has space', source: 'x' }), 'INVALID_INPUT').summary, /short name/);
  assert.match(fail(await add({ title: 'a', language: 42, source: 'x' }), 'INVALID_INPUT').summary, /short name/);
  assert.match(fail(await add({ title: 'a', language: 'x'.repeat(31), source: 'x' }), 'INVALID_INPUT').summary, /at most 30/);
  fail(await add({ title: ' ', language: 'sql', source: 'x' }), 'INVALID_INPUT');
  fail(await add({ title: 'a\nb', language: 'sql', source: 'x' }), 'INVALID_INPUT');
  fail(await add({ title: 'a', language: 'sql', source: '  ' }), 'INVALID_INPUT');
  fail(await w.apply(w.ai, w.first, [{ op: 'snippet.remove', input: {} }]), 'INVALID_INPUT');
});

test('snippet.update 는 준 칸만 바꾸고, 언어를 빼면 지금 언어를 지킨다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  ok(await w.apply(w.ai, w.first, [{ op: 'snippet.add', input: { title: 'p', language: 'sql', source: PROC } }]));
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'snippet.update', input: { snippet: 'code1', title: 'q' } }]));
  assert.deepEqual(await content(w, 'code1'), { title: 'q', language: 'sql', source: PROC });
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'snippet.update', input: { snippet: 'code1', language: 'PostgreSQL' } }]));
  assert.equal((await content(w, 'code1'))!.language, 'sql');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'snippet.update', input: { snippet: 'code9', title: 'z' } }]), 'TARGET_NOT_FOUND');
});

test('읽기: 전체는 목록만, 범위를 주면 그 조각의 글 전체', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  assert.match(await read(w), /No code snippets yet/);
  ok(
    await w.apply(w.ai, w.first, [
      { op: 'snippet.add', input: { title: 'login', language: 'sql', source: PROC } },
      { op: 'snippet.add', input: { title: 'main.rs', source: 'fn main() {}' } },
    ]),
  );
  const index = await read(w);
  assert.match(index, /\(code1\) login \[sql\], 5 lines\n\n\(code2\) main\.rs \[rust\], 1 line/);
  assert.ok(!index.includes('CREATE PROCEDURE'), '목록에는 글이 없다');
  const one = await read(w, 'code1');
  assert.ok(one.includes(`(code1) login [sql], 5 lines\n--- source ---\n${PROC}\n--- end source ---`));
});

/** 줄마다 "line N" 인 글. 끝 줄 뒤에 줄바꿈이 없다. */
const numbered = (n: number, eol = '\n') => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join(eol);
const readScope = async (w: World, scope: { target: string } | { targets: string[] }) => await w.reads.readConcept(w.ai, scope);

test('줄 범위 읽기: id:from-to 는 그 줄만 저장한 그대로 주고, 줄 번호는 머리 줄에만 있어 읽은 글을 find 에 그대로 쓸 수 있다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  ok(
    await w.apply(w.ai, w.first, [
      { op: 'snippet.add', input: { title: 'long.sql', source: numbered(300) } },
      { op: 'snippet.add', input: { title: 'proc.sql', source: PROC } },
    ]),
  );
  const part = await readScope(w, { target: 'code1:120-122' });
  const text = part.text.split('\nMemo box')[0];
  assert.ok(text.includes('(code1) long.sql [sql], 300 lines\n--- lines 120 to 122 ---\nline 120\nline 121\nline 122\n--- end lines 120 to 122 ---'), text);
  assert.ok(!text.includes('line 119\n') && !text.includes('line 123'), '범위 밖의 줄은 없다');
  assert.match(text, /Read lines 120 to 122 of code1/);
  assert.deepEqual(part.body, { snippets: [{ id: 'code1', title: 'long.sql', language: 'sql', lines: [120, 122], totalLines: 300, part: 'line 120\nline 121\nline 122' }] });

  // 끝을 넘는 to 는 마지막 줄까지다. CRLF 글은 줄바꿈까지 그대로다
  const tail = (await readScope(w, { target: 'code2:4-99' })).text;
  assert.ok(tail.includes('--- lines 4 to 5 ---\n  SELECT 1;\r\nEND\n--- end lines 4 to 5 ---'), tail);
  // 읽은 줄을 그대로 find 에 넣으면 맞는다
  const copied = (await readScope(w, { target: 'code2:3-4' })).body as { snippets: Array<{ part: string }> };
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'snippet.edit', input: { snippet: 'code2', edits: [{ find: copied.snippets[0].part, replace: 'BEGIN\r\n  SELECT 2;' }] } }]));
  assert.equal((await content(w, 'code2'))!.source, PROC.replace('SELECT 1;', 'SELECT 2;'));

  // 전체와 범위를 함께 고를 수 있고, 목록의 차례다. 메모를 고르는 record 는 조각 id 다
  const mixed = await readScope(w, { targets: ['code2', 'code1:1-1'] });
  assert.match(mixed.text, /\(code1\) long\.sql \[sql\], 300 lines\n--- lines 1 to 1 ---\nline 1\n--- end lines 1 to 1 ---\n\n\(code2\) proc\.sql \[sql\], 5 lines\n--- source ---\n/);

  // 틀린 범위는 고치는 방법과 함께 거절한다
  const rejects = async (target: string, code: string, reason: RegExp) =>
    assert.rejects(readScope(w, { target }), (e: { code?: string; message?: string }) => e.code === code && reason.test(e.message ?? ''), target);
  await rejects('code1:0-3', 'INVALID_INPUT', /first line must be 1 or more/);
  await rejects('code1:9-3', 'INVALID_INPUT', /first line must be 1 or more and not after the last line/);
  await rejects('code1:301-310', 'INVALID_INPUT', /code1 has 300 lines\. Give a first line from 1 to 300/);
  await rejects('code1:abc', 'INVALID_INPUT', /such as code3:120-180/);
  await rejects('code9:1-3', 'TARGET_NOT_FOUND', /Choose a snippet/);
  await rejects('code9', 'TARGET_NOT_FOUND', /Choose a snippet/);

  // 줄은 화면처럼 \r 하나로도 나뉜다. 끝의 줄바꿈 뒤는 빈 줄 하나다
  const project = (source: string, target: string) =>
    runner.call(codeViewer, 'project', [{ records: { code1: { id: 'code1', type: 'snippet', owner: 'p1', content: { title: 't', language: 'text', source } } } }, { target }, []]) as unknown as { json: { snippets: Array<{ part: string; totalLines: number }> } };
  assert.deepEqual(project('a\rb\r\nc\nd', 'code1:2-3').json.snippets[0], { id: 'code1', title: 't', language: 'text', lines: [2, 3], totalLines: 4, part: 'b\r\nc' });
  assert.deepEqual(project('a\nb\n', 'code1:2-9').json.snippets[0].part, 'b\n');
  assert.deepEqual(project('a\nb\n', 'code1:3-3').json.snippets[0].part, '');
});

test('form json 의 범위 없는 읽기는 화면이 그리는 데이터라 글 전체가 든다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  ok(await w.apply(w.ai, w.first, [{ op: 'snippet.add', input: { title: 'p', language: 'sql', source: PROC } }]));
  const all = await w.reads.readConcept(w.ai, null);
  assert.deepEqual(all.body, { snippets: [{ id: 'code1', title: 'p', language: 'sql', source: PROC }] });
});

const LONG = `${numbered(40)}\n-- marker\n${numbered(40)}`;

test('snippet.edit: 찾은 곳만 바꾸고, 요약에는 바뀐 곳의 짧은 글만 있다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  ok(await w.apply(w.ai, w.first, [{ op: 'snippet.add', input: { title: 'big.sql', source: LONG } }]));
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'snippet.edit', input: { snippet: 'code1', edits: [{ find: '-- marker', replace: '-- changed marker' }] } }]));
  assert.equal((await content(w, 'code1'))!.source, LONG.replace('-- marker', '-- changed marker'));
  assert.match(r.summary, /^Edited big\.sql \(code1\): 1 edit: "\.\.\.[^"]*line 40⏎-- changed marker⏎line 1⏎[^"]*\.\.\."\.$/);
  assert.ok(r.summary.length < 200, r.summary);
  assert.ok(!r.summary.includes('line 20'), '글 전체를 요약에 넣지 않는다');

  // 차례대로 적용한다(둘째 고침은 첫째가 만든 글을 찾는다). all 은 모든 곳을 바꾸고 그 수를 적는다
  const many = ok(
    await w.apply(w.ai, await w.latest(), [
      {
        op: 'snippet.edit',
        input: { snippet: 'code1', edits: [{ find: 'changed marker', replace: 'edited marker' }, { find: '-- edited', replace: '-- final' }, { find: 'line 3\n', replace: 'L3\n', all: true }] },
      },
    ]),
  );
  assert.match(many.summary, /: 3 edits: "[^"]*-- edited marker[^"]*"; "[^"]*-- final marker[^"]*"; "[^"]*L3[^"]*" \(2 places\)\.$/);
  assert.equal((await content(w, 'code1'))!.source, LONG.replace('-- marker', '-- final marker').split('line 3\n').join('L3\n'));
  // 같은 요청에서 더한 조각을 임시 이름으로 고친다
  const made = ok(
    await w.apply(w.ai, await w.latest(), [
      { op: 'snippet.add', as: '$n', input: { title: 'new.sql', source: 'SELECT a FROM t;' } },
      { op: 'snippet.edit', input: { snippet: '$n', edits: [{ find: 'a FROM', replace: 'b FROM' }] } },
    ]),
  );
  assert.equal((await content(w, made.ids.$n))!.source, 'SELECT b FROM t;');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('snippet.edit: 맞는 곳이 없거나 여럿이면 아무것도 바꾸지 않고, 몇 번째 고침이 왜 실패했는지와 맞은 곳의 수를 적는다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  ok(await w.apply(w.ai, w.first, [{ op: 'snippet.add', input: { title: 'big.sql', source: LONG } }]));
  const edit = async (input: Record<string, unknown>) => w.apply(w.ai, await w.latest(), [{ op: 'snippet.edit', input }]);
  const none = fail(await edit({ snippet: 'code1', edits: [{ find: '-- marker', replace: '-- a' }, { find: 'no such text', replace: 'x' }] }), 'INVALID_INPUT');
  assert.match(none.summary, /^edits\[1\]: find matches no place \(0 matches\)\. Edits apply in order[^]*Read the snippet again with read_concept scope code1 \(or code1:from-to for some lines\)[^]*Nothing was changed\.$/);
  const two = fail(await edit({ snippet: 'code1', edits: [{ find: 'line 7\n', replace: 'x' }] }), 'INVALID_INPUT');
  assert.match(two.summary, /^edits\[0\]: find matches 2 places\. [^]*all: true[^]*Nothing was changed\.$/);
  assert.equal((await content(w, 'code1'))!.source, LONG, '실패한 요청은 앞의 맞은 고침도 남기지 않는다');
  // 모양이 틀린 edits, 다른 칸, 없는 조각
  assert.match(fail(await edit({ snippet: 'code1', edits: [] }), 'INVALID_INPUT').summary, /edits must be a non-empty list/);
  assert.match(fail(await edit({ snippet: 'code1', edits: [{ old_string: 'a', new_string: 'b' }] }), 'INVALID_INPUT').summary, /unknown fields: old_string, new_string/);
  assert.match(fail(await edit({ snippet: 'code1', edits: [{ find: '', replace: 'b' }] }), 'INVALID_INPUT').summary, /find is empty/);
  assert.match(fail(await edit({ snippet: 'code1', title: 'x', edits: [{ find: 'line 1\n', replace: 'b' }] }), 'INVALID_INPUT').summary, /takes only snippet and edits, not title/);
  fail(await edit({ snippet: 'code9', edits: [{ find: 'a', replace: 'b' }] }), 'TARGET_NOT_FOUND');
  assert.equal((await content(w, 'code1'))!.source, LONG);
});

test('snippet.edit: 결과는 snippet.update 와 같이 한도와 검사를 지난다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  ok(
    await w.apply(w.ai, w.first, [
      { op: 'snippet.add', input: { title: 'big.sql', source: `${'x'.repeat(199990)}\nEND` } },
      { op: 'snippet.add', input: { title: 'short.sql', source: 'a\nEND' } },
    ]),
  );
  const edit = async (edits: unknown, snippet = 'code1') => w.apply(w.ai, await w.latest(), [{ op: 'snippet.edit', input: { snippet, edits } }]);
  // 200,000자를 넘는 결과
  assert.match(fail(await edit([{ find: 'END', replace: 'E'.repeat(20) }]), 'INVALID_INPUT').summary, /^After the edits: Split source longer than 200,000 characters or 10,000 lines[^]*Nothing was changed\.$/);
  // 10,000줄을 넘는 결과(글자는 한도 안)
  assert.match(fail(await edit([{ find: 'END', replace: '\n'.repeat(9999) }], 'code2'), 'INVALID_INPUT').summary, /After the edits: Split source longer than 200,000 characters or 10,000 lines/);
  ok(await edit([{ find: 'END', replace: '\n'.repeat(9998) }], 'code2'));
  assert.equal(((await content(w, 'code2'))!.source as string).split('\n').length, 10000);
  // 빈 글
  assert.match(fail(await edit([{ find: 'x', replace: '', all: true }, { find: 'END', replace: ' ' }]), 'INVALID_INPUT').summary, /would leave the source empty/);
  assert.equal(((await content(w, 'code1'))!.source as string).length, 199994);
  // 한도 안이면 받는다
  ok(await edit([{ find: 'END', replace: 'E'.repeat(9) }]));
  assert.equal(((await content(w, 'code1'))!.source as string).length, 200000);
});

test('snippet.edit: 줄바꿈이 모두 CRLF 인 글에서는 find 와 replace 의 줄바꿈을 CRLF 로 읽고, 섞인 글은 받은 그대로 찾는다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  ok(
    await w.apply(w.ai, w.first, [
      { op: 'snippet.add', input: { title: 'p.sql', source: PROC } },
      { op: 'snippet.add', input: { title: 'mixed.sql', source: 'a\r\nb\nc' } },
    ]),
  );
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'snippet.edit', input: { snippet: 'code1', edits: [{ find: 'BEGIN\n  SELECT 1;\nEND', replace: 'BEGIN\n  SELECT 2;\n  SELECT 3;\nEND' }] } }]));
  assert.equal((await content(w, 'code1'))!.source, 'CREATE PROCEDURE dbo.usp_login @user nvarchar(50)\r\nAS\r\nBEGIN\r\n  SELECT 2;\r\n  SELECT 3;\r\nEND');
  // 섞인 글은 그대로 찾는다: a\nb 는 없다
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'snippet.edit', input: { snippet: 'code2', edits: [{ find: 'a\nb', replace: 'x' }] } }]), 'INVALID_INPUT');
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'snippet.edit', input: { snippet: 'code2', edits: [{ find: 'b\nc', replace: 'b\nd' }] } }]));
  assert.equal((await content(w, 'code2'))!.source, 'a\r\nb\nd');
});

test('describe 의 조작 예는 차례대로 그대로 보내면 된다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  const d = (await runner.call(codeViewer, 'describe', [])) as { operations: Array<{ op: string; example?: unknown }> };
  assert.deepEqual(d.operations.map((o) => o.op), ['snippet.add', 'snippet.update', 'snippet.edit']);
  for (const o of d.operations) if (o.example) ok(await w.apply(w.ai, await w.latest(), o.example as never));
  assert.equal((await content(w, 'code1'))!.source, 'SELECT 2;');
});

test('describe 는 manifest 와 같은 id 와 버전이다', async () => {
  const d = (await runner.call(codeViewer, 'describe', [])) as { id: string; version: string };
  const manifest = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(d.id, manifest.id);
  assert.equal(d.version, manifest.version);
});

// --- 고른 줄의 설명(describeSelection) ---

const snapshot = async (w: World) => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const describeSel = (state: unknown, selection: unknown, current?: string) =>
  runner.call(codeViewer, 'describeSelection' as 'describe', [state, { selection, redrawn: null, ...(current ? { current } : {}) }] as never) as unknown as Record<string, any>;
const sel = (rev: string, items: unknown[], open: string | null = 'code1') => ({ format: 'aic.code-viewer/selection-1', rev, open, items });
const range = (snippet: string, lines: [number, number], text: string, title = 'login', language = 'sql') => ({ snippet, title, language, lines, text });
const whole = (snippet: string, title = 'login', language = 'sql') => ({ snippet, title, language });
const NOTE = 'Line numbers before the bar are not part of the source. To change the code, copy only the text after "| " into snippet.edit.';

test('고른 것의 설명: 범위마다 조각과 줄 번호를 붙인 글이고, 여러 조각의 범위와 조각 전체가 한 선택에 든다. 고른 것이 없으면 보던 조각이나 목록에 대한 말이다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  ok(await w.apply(w.ai, w.first, [
    { op: 'snippet.add', input: { title: 'login', language: 'sql', source: PROC } },
    { op: 'snippet.add', input: { title: 'main.rs', source: 'fn main() {}\n// end' } },
  ]));
  const rev = await w.latest();
  const st = await snapshot(w);
  const one = describeSel(st, sel(rev, [range('code1', [2, 4], 'AS\r\nBEGIN\r\n  SELECT 1;')]), rev);
  assert.deepEqual([one.targets, one.gone], [['code1'], []]);
  assert.equal(one.text, `Revision when selected: ${rev}.\n${NOTE}\nSelected lines 2 to 4 of (code1) login [sql], 5 lines:\n2 | AS\n3 | BEGIN\n4 |   SELECT 1;`);
  const two = describeSel(st, sel(rev, [whole('code2', 'main.rs', 'rust'), range('code1', [5, 5], 'END')]));
  assert.equal(
    two.text,
    `Revision when selected: ${rev}.\n${NOTE}\nSelected the whole snippet (code2) main.rs [rust], 2 lines:\n1 | fn main() {}\n2 | // end\nSelected line 5 of (code1) login [sql], 5 lines:\n5 | END\n` +
      '2 ranges are selected. If it is not clear which one the person means, ask the person.',
  );
  assert.deepEqual(two.targets, ['code2', 'code1']);
  const open = describeSel(st, sel(rev, []));
  assert.match(open.text, /No lines are selected\. The person had \(code1\) login \[sql\] open, 5 lines; the words may be about that snippet or about the code in general\. Read it with read_concept scope code1\./);
  assert.deepEqual(open.targets, ['code1']);
  const list = describeSel(st, sel(rev, [], null));
  assert.match(list.text, /No lines are selected\. The words are about the code list \(2 snippets\)\./);
  assert.deepEqual(list.targets, []);
  const many = Array.from({ length: 21 }, () => range('code1', [1, 1], 'x'));
  for (const bad of [null, {}, { ...sel(rev, []), format: 'x' }, { ...sel(rev, []), rev: 3 }, { ...sel(rev, []), open: 1 }, sel(rev, many), sel(rev, [range('code1', [0, 1], '')]), sel(rev, [range('code1', [3, 2], '')]), sel(rev, [{ snippet: 'code1', title: 'x', language: 'sql', lines: [1, 1] }]), sel(rev, [{ snippet: 'code1' }]), sel(rev, 'x' as never)]) {
    assert.equal(describeSel(st, bad).error, 'INVALID_INPUT', JSON.stringify(bad));
  }
});

test('고른 것의 설명: 고른 뒤 글이 바뀌면 그렇다고 적고 고른 글이 옮겨 간 줄을 알리며, 지워진 조각은 화면이 담아 보낸 글로 적는다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  ok(await w.apply(w.ai, w.first, [{ op: 'snippet.add', input: { title: 'login', language: 'sql', source: PROC } }]));
  const rev = await w.latest();
  ok(await w.apply(w.ai, rev, [{ op: 'snippet.edit', input: { snippet: 'code1', edits: [{ find: 'AS\r\n', replace: '-- header\r\nAS\r\n' }] } }]));
  const now = await w.latest();
  const moved = describeSel(await snapshot(w), sel(rev, [range('code1', [2, 3], 'AS\r\nBEGIN')]), now);
  assert.match(moved.text, new RegExp(`^Revision when selected: ${rev}\\. Something changed after that \\(now ${now}\\)\\. What follows is the current state\\.`));
  assert.match(moved.text, /Selected lines 2 to 3 of \(code1\) login \[sql\], 6 lines, but the source changed after the selection\. The selected text is now at lines 3 to 4\. Now lines 2 to 3 read:\n2 \| -- header\n3 \| AS/);
  // 지워진 조각(조각을 지우는 조작은 없어 상태에서 뺀다)
  const st = await snapshot(w);
  const gone = describeSel({ ...st, records: {} }, sel(rev, [range('code1', [2, 2], 'AS'), whole('code9', 'old.sql')]), now);
  assert.deepEqual([gone.targets, gone.gone], [[], ['code1', 'code9']]);
  assert.match(gone.text, /Line 2 of \(code1\) login \[sql\] \(deleted since\), which read:\n2 \| AS\nThe whole snippet \(code9\) old\.sql \[sql\] \(deleted since\)\./);
});

test('고른 것의 설명은 모든 범위를 합해 줄과 글자 수에 한도가 있고, 잘린 것과 넘친 범위는 줄 범위 읽기로 읽게 한다', async () => {
  const w = await world('sqlite::memory:', [codeViewer]);
  ok(await w.apply(w.ai, w.first, [{ op: 'snippet.add', input: { title: 'big.txt', source: numbered(500) } }]));
  const rev = await w.latest();
  const st = await snapshot(w);
  const d = describeSel(st, sel(rev, [range('code1', [10, 450], linesText(numbered(500), 10, 450), 'big.txt', 'text'), whole('code1', 'big.txt', 'text'), range('code1', [480, 481], 'line 480\nline 481', 'big.txt', 'text')]));
  assert.match(d.text, /Selected lines 480 to 481 of \(code1\) big\.txt \[text\], 500 lines: not shown, because the selection is long\. Read them with read_concept scope code1:480-481\./);
  const shown = d.text.split('\n').filter((l: string) => /^\s*\d+ \| /.test(l));
  assert.equal(shown.length, 200);
  assert.equal(shown[0], ' 10 | line 10');
  assert.equal(shown.at(-1), '209 | line 209');
  assert.match(d.text, /\.\.\. 241 lines more not shown\. Read them with read_concept scope code1:210-450\.\n/);
  assert.match(d.text, /Selected the whole snippet \(code1\) big\.txt \[text\], 500 lines: not shown, because the selection is long\. Read it with read_concept scope code1, or a line range such as code1:1-100\./);
  // 조각 전체도 같은 한도 안에서 보이고 나머지는 줄 범위로 읽게 한다
  const all = describeSel(st, sel(rev, [whole('code1', 'big.txt', 'text')]));
  assert.match(all.text, /\n200 \| line 200\n\.\.\. 300 lines more not shown\. Read them with read_concept scope code1:201-500\.$/);
  // 아주 긴 줄은 그 줄의 앞만 보인다
  const minified = `a\n${'x'.repeat(50000)}\nb`;
  ok(await w.apply(w.ai, rev, [{ op: 'snippet.add', input: { title: 'min.js', source: minified } }]));
  const long = describeSel(await snapshot(w), sel(rev, [range('code2', [1, 3], minified, 'min.js', 'javascript')]));
  assert.ok(long.text.length < 25000, String(long.text.length));
  assert.match(long.text, /Selected lines 1 to 3 of \(code2\) min\.js \[javascript\], 3 lines:\n1 \| a\n/);
  assert.match(long.text, /2 \| x{2000} \.\.\. \(this line has 50000 characters; the rest is not shown\)/);
});

/** 화면의 linesOf 와 같은 일(시험용): from..to 줄을 \n 으로 이은 글. */
function linesText(source: string, from: number, to: number) {
  return source.split('\n').slice(from - 1, to).join('\n');
}
