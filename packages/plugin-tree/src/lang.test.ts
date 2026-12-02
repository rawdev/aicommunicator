// 트리 화면 글의 한국어 사전(plugin-guide 3.7절, 4.4절). tr() 에 준 영어 원문마다 한국어 항목이 있는지, 쓰이지 않는 항목이 없는지,
// {name} 자리가 두 언어에서 같은지, tr() 에는 글자 그대로의 원문만 주는지를 본다(코어의 tests/e2e/host-lang.test.ts 와 같은 일).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const SCRIPT = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
const START = 'const KO = {';
const from = SCRIPT.indexOf(START);
const to = SCRIPT.indexOf('\n};', from);
const KO: Record<string, string> = vm.runInNewContext(`(${SCRIPT.slice(from + START.length - 1, to + 2)})`);
const rest = SCRIPT.slice(0, from) + SCRIPT.slice(to + 3);
const HANGUL = /[ㄱ-ㆎ가-힣]/;
const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const unquote = (lit: string) => vm.runInNewContext(lit) as string;

/** tr( 뒤에 오는 것. 글자 그대로의 문자열이 아니면 null */
function trCalls(src: string): Array<string | null> {
  const out: Array<string | null> = [];
  for (const m of src.matchAll(/(?<![\w$.])tr\(/g)) {
    const after = src.slice(m.index! + 3);
    const lit = /^\s*('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")\s*[,)]/.exec(after);
    out.push(lit ? unquote(lit[1]) : null);
  }
  return out;
}

test('tr() 에는 글자 그대로의 영어 원문만 주고, 원문마다 한국어 항목이 있으며 쓰이지 않는 항목이 없다', () => {
  const calls = trCalls(rest.replace(/^function tr\(.*$/m, ''));
  assert.ok(calls.length > 100, `tr() 호출이 너무 적음: ${calls.length}`);
  assert.deepEqual(calls.filter((x) => x === null).length, 0, 'tr() 에 식을 준 곳이 있다');
  const used = new Set(calls as string[]);
  const missing = [...used].filter((k) => !Object.prototype.hasOwnProperty.call(KO, k));
  assert.deepEqual(missing, [], '사전에 없는 원문');
  const unused = Object.keys(KO).filter((k) => !used.has(k));
  assert.deepEqual(unused, [], '쓰이지 않는 사전 항목');
});

test('사전의 {name} 자리는 두 언어에서 같고, 한국어 글은 비어 있지 않으며 원문은 영어다', () => {
  for (const [en, ko] of Object.entries(KO)) {
    assert.deepEqual(holes(ko), holes(en), `자리가 다름: ${en}`);
    assert.ok(ko.trim() !== '', `빈 한국어: ${en}`);
    assert.ok(!HANGUL.test(en), `원문에 한국어: ${en}`);
    assert.ok(!/[—·]/.test(ko), `줄표나 가운뎃점: ${ko}`);
    assert.ok(!/단추/.test(ko), `"단추" 대신 "버튼": ${ko}`);
  }
});

test('사전 밖의 화면 코드에는 한국어 글이 없다(주석 빼고)', () => {
  const code = rest.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  const lines = code.split('\n').filter((l) => HANGUL.test(l));
  assert.deepEqual(lines, []);
});
