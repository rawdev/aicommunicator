// Code Viewer 의 조작과 검사, AI 읽기(docs/ko/plugins/code-viewer.md). 실제 코어 엔진과 격리 실행기에 올려 돌린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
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
  assert.match(index, /\(code1\) login \[sql\]\n\n\(code2\) main\.rs \[rust\]/);
  assert.ok(!index.includes('CREATE PROCEDURE'), '목록에는 글이 없다');
  const one = await read(w, 'code1');
  assert.ok(one.includes(`--- source ---\n${PROC}\n--- end source ---`));
});

test('describe 는 manifest 와 같은 id 와 버전이다', async () => {
  const d = (await runner.call(codeViewer, 'describe', [])) as { id: string; version: string };
  const manifest = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(d.id, manifest.id);
  assert.equal(d.version, manifest.version);
});
