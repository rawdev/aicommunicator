// Code Viewer 화면 글과 문법 색(plugin-guide 3.7절, 4.4절). 영어 사전과 한국어 사전의 항목이 같은지, 사전 밖에 한국어가 없는지,
// 화면의 언어 이름 바꾸기가 논리와 같은지, 언어마다 색을 입혀도 글이 한 글자도 바뀌지 않는지 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ALIASES } from './logic.ts';

const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const SCRIPT = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
const HANGUL = /[ㄱ-ㆎ가-힣]/;

const labelsFrom = SCRIPT.indexOf('const labels = {');
const labelsTo = SCRIPT.indexOf('\n};', labelsFrom) + 3;
const labels = vm.runInNewContext(`(${SCRIPT.slice(labelsFrom + 'const labels = '.length, labelsTo - 1)})`) as Record<'en' | 'ko', Record<string, string>>;

test('영어와 한국어 사전의 항목이 같고, 한국어는 쓰기 규칙을 지키며, 사전 밖에는 한국어가 없다', () => {
  assert.deepEqual(Object.keys(labels.ko).sort(), Object.keys(labels.en).sort());
  for (const [key, en] of Object.entries(labels.en)) {
    assert.ok(!HANGUL.test(en), `영어 원문에 한국어: ${key}`);
    const ko = labels.ko[key];
    assert.ok(ko.trim() !== '', `빈 한국어: ${key}`);
    assert.ok(!/[—·]/.test(ko), `줄표나 가운뎃점: ${ko}`);
    assert.ok(!/단추/.test(ko), `"단추" 대신 "버튼": ${ko}`);
  }
  for (const label of html.matchAll(/data-label="(\w+)"/g)) assert.ok(label[1] in labels.en, `사전에 없는 data-label: ${label[1]}`);
  const rest = (SCRIPT.slice(0, labelsFrom) + SCRIPT.slice(labelsTo)).replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  assert.deepEqual(rest.split('\n').filter((l) => HANGUL.test(l)), []);
  assert.ok(!HANGUL.test(html.slice(0, html.lastIndexOf('<script>'))), 'HTML 틀에 한국어가 있다');
});

const grammarFrom = SCRIPT.indexOf('const R = {');
const grammarTo = SCRIPT.indexOf('function languageId');
const sandbox = vm.runInNewContext(`${SCRIPT.slice(grammarFrom, grammarTo)}; ({ grammars, ALIASES })`) as {
  grammars: Record<string, { label: string; re: RegExp; classes: string[]; words: Set<string>; caseless: boolean }>;
  ALIASES: Record<string, string>;
};

test('화면의 언어 이름 바꾸기는 논리의 ALIASES 와 같고, 바꾼 이름은 모두 화면이 아는 언어거나 text 다', () => {
  assert.deepEqual({ ...sandbox.ALIASES }, ALIASES);
  for (const id of new Set(Object.values(ALIASES))) assert.ok(id === 'text' || id in sandbox.grammars, `색이 없는 이름: ${id}`);
});

/** 화면의 drawCode 와 같은 순서로 토큰을 나눈다. 글을 다시 이으면 원문과 같아야 한다. */
function tokens(id: string, source: string): Array<[string, string]> {
  const g = sandbox.grammars[id];
  const out: Array<[string, string]> = [];
  let end = 0;
  for (const m of source.matchAll(g.re)) {
    if (!m[0]) continue;
    const rule = g.classes.findIndex((_, i) => m.groups![`t${i}`] !== undefined);
    assert.ok(rule >= 0, `${id}: 규칙을 찾지 못한 토큰 ${m[0]}`);
    if (m.index! > end) out.push(['', source.slice(end, m.index)]);
    const kind = g.classes[rule];
    out.push([kind === 'word' ? (g.words.has(g.caseless ? m[0].toLowerCase() : m[0]) ? 'kw' : '') : kind, m[0]]);
    end = m.index! + m[0].length;
  }
  if (end < source.length) out.push(['', source.slice(end)]);
  return out;
}
const kinds = (id: string, source: string) => Object.fromEntries(tokens(id, source).filter(([k]) => k).map(([k, s]) => [s, k]));

const SAMPLES: Record<string, string> = {
  sql: "CREATE PROCEDURE dbo.usp_a @id int AS\nBEGIN -- note\n  SELECT [name], N'it''s' FROM #tmp WHERE id = @id;\nEND",
  cpp: '#include <vector>\n// c\nauto s = R"x(a "b")x"; int n = 0x1F; /* b */',
  c: '#define N 3\nint main(void) { return N; }',
  csharp: '[Obsolete] public async Task<int> Run() { var s = @"a""b"; return 1; }',
  java: '@Override public String toString() { return "x"; }',
  kotlin: 'fun main() { val s = """\nraw\n"""; println(s) }',
  swift: 'func greet(_ name: String) -> String { return "Hi \\(name)" }',
  javascript: 'const f = async (a) => `x ${a}`; // done',
  typescript: 'export interface A { b: string } type C = keyof A;',
  go: 'func main() { s := `raw`; fmt.Println(s) }',
  rust: "#[derive(Debug)]\nfn f<'a>(x: &'a str) -> char { println!(\"{}\", x); 'c' }",
  php: '<?php $a = "x"; # c\nfunction f() { return null; } ?>',
  python: '@dataclass\ndef f(x):\n    """doc"""\n    return rb"x" # c',
  ruby: "def f(x)\n  @a = :sym # c\n  puts \"#{x}\"\nend",
  lua: 'local t = {} -- c\nfunction f() return [[long]] end',
  shell: '#!/bin/bash\nfor f in *.txt; do echo "$f" # c\ndone',
  powershell: '<# block #>\n$items = Get-ChildItem -Path "C:\\x" # c\nif ($items.Count -gt 0) { return }',
  json: '{ "a": 1, "b": [true, null, "s"] }',
  yaml: '---\nname: app # c\nlist:\n  - &x "a"\n  - *x\nenabled: yes',
  xml: '<?xml version="1.0"?>\n<!-- c --><a href="x">it\'s &amp; </a>',
  html: '<!doctype html><p class="x">Hi</p>',
  css: '@media (max-width: 4px) { .a:hover { color: #fff; margin: -1.5em; --x: 1; } }',
  markdown: '# Title\n\n- item `code`\n> quote\n[link](http://x)',
};

test('알려진 언어마다 색을 입혀도 글이 한 글자도 바뀌지 않고, 대표 토큰이 맞는 색을 받는다', () => {
  assert.deepEqual(Object.keys(SAMPLES).sort(), Object.keys(sandbox.grammars).sort(), '모든 언어에 시험 글이 있다');
  for (const [id, source] of Object.entries(SAMPLES)) {
    assert.equal(tokens(id, source).map(([, s]) => s).join(''), source, id);
  }
  const sql = kinds('sql', SAMPLES.sql);
  assert.equal(sql.CREATE, 'kw');
  assert.equal(sql['-- note'], 'com');
  assert.equal(sql["N'it''s'"], 'str');
  assert.equal(sql['@id'], 'pre');
  assert.equal(sql['#tmp'], 'pre');
  const cpp = kinds('cpp', SAMPLES.cpp);
  assert.equal(cpp['#include'], 'pre');
  assert.equal(cpp['R"x(a "b")x"'], 'str');
  assert.equal(cpp['0x1F'], 'num');
  assert.equal(kinds('python', SAMPLES.python)['"""doc"""'], 'str');
  assert.equal(kinds('python', SAMPLES.python).def, 'kw');
  assert.equal(kinds('rust', SAMPLES.rust)["'a"], 'pre');
  assert.equal(kinds('rust', SAMPLES.rust)["'c'"], 'str');
  assert.equal(kinds('javascript', SAMPLES.javascript)['`x ${a}`'], 'str');
  assert.equal(kinds('powershell', SAMPLES.powershell)['$items'], 'pre');
  assert.equal(kinds('powershell', SAMPLES.powershell)['-gt'], 'pre');
  assert.equal(kinds('json', SAMPLES.json)['"a"'], 'kw');
  assert.equal(kinds('yaml', SAMPLES.yaml).name, 'kw');
  assert.equal(kinds('html', SAMPLES.html)['<p'], 'kw');
  assert.equal(kinds('html', SAMPLES.html)['"x"'], 'str');
});

test('닫히지 않은 주석과 글, 아주 긴 글도 빨리 끝난다', () => {
  const long = 'SELECT 1; -- x\n'.repeat(10000);
  for (const id of Object.keys(sandbox.grammars)) {
    for (const bad of ['/* open', '"open', "'open", '`open', '"""open', '<!-- open', '<# open', '[[open']) {
      assert.equal(tokens(id, `a ${bad}\nb`).map(([, s]) => s).join(''), `a ${bad}\nb`, `${id}: ${bad}`);
    }
    const started = performance.now();
    tokens(id, long);
    assert.ok(performance.now() - started < 2000, `${id}: 10,000줄이 느리다`);
  }
});
