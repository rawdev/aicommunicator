// 화면 글의 한국어 사전(ui/index.html 의 KO)이 t() 에 준 영어 원문과 맞는지 본다(plugin-guide 3.7절과 4.4절, rawdev 2026-11-25).
// t() 에 준 원문마다 한국어가 있는지, 쓰이지 않는 항목이 없는지, {name} 자리가 두 언어에서 같은지, t() 에 글자 그대로의 원문만 주는지를 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
const SCRIPT = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

function dictionary(): Record<string, string> {
  const m = /const KO = (\{[\s\S]*?\n\});/.exec(SCRIPT);
  assert.ok(m, 'index.html 에서 const KO = {...}; 를 찾지 못함');
  return { ...(vm.runInNewContext(`(${m[1]})`) as Record<string, string>) };
}

/** 주석을 뺀 스크립트에서 t( 로 부른 곳의 첫 인자. 글자 그대로가 아니면 null */
function calls(): Array<string | null> {
  const code = SCRIPT.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*\*[\s\S]*?\*\//g, '').replace('function t(', 'function translate(');
  const out: Array<string | null> = [];
  const at = /(?<![\w$.])t\(/g;
  for (let m = at.exec(code); m; m = at.exec(code)) {
    const rest = code.slice(m.index + 2);
    const lit = /^(['"])((?:\\.|(?!\1)[^\\\n])*)\1\s*[,)]/.exec(rest);
    out.push(lit ? (vm.runInNewContext(`${lit[1]}${lit[2]}${lit[1]}`) as string) : null);
  }
  return out;
}

const slots = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort();

test('t() 에는 글자 그대로의 영어 원문만 준다', () => {
  const all = calls();
  assert.ok(all.length > 50, `t() 부름이 너무 적다(${all.length})`);
  assert.equal(all.filter((x) => x === null).length, 0, '변수나 템플릿 문자열을 t() 에 주면 사전과 맞춰 볼 수 없다');
});

test('t() 에 준 원문마다 한국어가 있고, 쓰이지 않는 항목이 없다', () => {
  const ko = dictionary();
  const used = new Set(calls() as string[]);
  assert.deepEqual([...used].filter((x) => !Object.hasOwn(ko, x)), [], '한국어가 없는 원문');
  assert.deepEqual(Object.keys(ko).filter((x) => !used.has(x)), [], '쓰이지 않는 사전 항목');
});

test('{name} 자리가 두 언어에서 같고, 한국어 글은 한국어로 쓰며 줄표와 가운뎃점과 "단추" 를 쓰지 않는다', () => {
  for (const [en, ko] of Object.entries(dictionary())) {
    assert.deepEqual(slots(ko), slots(en), `자리가 다름: ${en}`);
    assert.ok(ko.trim() !== '', `빈 번역: ${en}`);
    assert.doesNotMatch(ko, /[—·]|단추/, `쓰지 않는 글자: ${ko}`);
  }
});
