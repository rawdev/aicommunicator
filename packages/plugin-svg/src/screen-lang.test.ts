// SVG 그림 화면(ui/index.html)의 한국어 사전을 글자 그대로 본다. 화면 글은 모두 t('...') 의 첫 인자나 tn(n, '...', '...') 의
// 둘째와 셋째 인자에 적으므로, 스크립트를 읽어 쓰인 글과 사전(KO)을 견줄 수 있다. 언어를 고른 뒤의 동작은 screen.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
const SCRIPT = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

/** 스크립트의 const KO = { ... }; 를 잘라 값으로 읽는다. */
function readKo(): Record<string, string> {
  const start = SCRIPT.indexOf('const KO = {');
  assert.ok(start >= 0, 'const KO 가 있다');
  const end = SCRIPT.indexOf('\n};', start);
  assert.ok(end > start, 'KO 가 }; 로 끝난다');
  const text = SCRIPT.slice(start + 'const KO = '.length, end + 2);
  return vm.runInNewContext(`(${text})`) as Record<string, string>;
}

/** 사전을 뺀 스크립트. 사전 안의 글이 t( 로 잘못 읽히지 않게 한다. */
function codeWithoutKo(): string {
  const start = SCRIPT.indexOf('const KO = {');
  const end = SCRIPT.indexOf('\n};', start);
  return SCRIPT.slice(0, start) + SCRIPT.slice(end + 3);
}

const STR = String.raw`'((?:[^'\\]|\\.)*)'`;
const unquote = (s: string) => vm.runInNewContext(`'${s}'`) as string;

/** t('...') 와 tn(x, '...', '...') 에 쓰인 글. */
function usedKeys(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(new RegExp(String.raw`\bt\(${STR}`, 'g'))) out.push(unquote(m[1]));
  for (const m of code.matchAll(new RegExp(String.raw`\btn\([^,()]*(?:\([^()]*\))?[^,()]*,\s*${STR},\s*${STR}`, 'g'))) out.push(unquote(m[1]), unquote(m[2]));
  return out;
}

const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('한국어 사전: 화면에 쓰인 글은 모두 사전에 있고, 쓰이지 않는 글이 사전에 없으며, {이름} 이 같다', () => {
  const ko = readKo();
  const code = codeWithoutKo();
  const used = new Set(usedKeys(code));
  assert.ok(used.size > 150, `쓰인 글 ${used.size}개`);
  const missing = [...used].filter((k) => !Object.prototype.hasOwnProperty.call(ko, k));
  assert.deepEqual(missing, [], '사전에 없는 화면 글');
  const unused = Object.keys(ko).filter((k) => !used.has(k));
  assert.deepEqual(unused, [], '쓰이지 않는 사전 글');
  for (const [en, kr] of Object.entries(ko)) {
    assert.deepEqual(holes(kr), holes(en), `{이름} 이 다르다: ${en}`);
    assert.doesNotMatch(kr, /[—·]|단추|좌표|자리/, `한국어 글: ${kr}`);
    assert.ok(kr.trim().length > 0, `빈 한국어 글: ${en}`);
  }
});

test('한국어 사전: t( 와 tn( 의 글은 따옴표 하나로 적은 글자 그대로다(변수나 템플릿 글이 아니다)', () => {
  const code = codeWithoutKo();
  const bad: string[] = [];
  for (const m of code.matchAll(/\bt\(/g)) {
    const before = code.slice(Math.max(0, m.index! - 9), m.index!);
    if (before.endsWith('function ')) continue;
    if (code[m.index! + 2] !== "'") bad.push(code.slice(m.index!, m.index! + 50));
  }
  assert.deepEqual(bad, [], "t( 의 첫 인자가 '...' 가 아니다");
  const tnCalls = [...code.matchAll(/\btn\(/g)].filter((m) => !code.slice(Math.max(0, m.index! - 9), m.index!).endsWith('function '));
  const tnLiteral = [...code.matchAll(new RegExp(String.raw`\btn\([^,()]*(?:\([^()]*\))?[^,()]*,\s*${STR},\s*${STR}`, 'g'))];
  assert.equal(tnLiteral.length, tnCalls.length, "tn( 의 둘째와 셋째 인자가 모두 '...' 다");
  assert.ok(tnCalls.length >= 8, `tn 호출 ${tnCalls.length}개`);
});

test('한국어 사전: 스크립트를 돌린 KO 와 잘라 읽은 KO 가 같고, t 와 tn 이 언어와 수에 따라 고른다', () => {
  const ko = readKo();
  const ctx = vm.createContext({});
  // 화면 스크립트는 DOM 이 있어야 돌므로, 사전과 t, tn 만 잘라 돌린다
  const start = SCRIPT.indexOf('let lang = ');
  const end = SCRIPT.indexOf('/** index.html 에 고정으로 적힌 aria-label.');
  assert.ok(start >= 0 && end > start);
  vm.runInContext(`${SCRIPT.slice(start, end)}; globalThis.api = { t, tn, KO, setLang: (l) => { lang = l; } };`, ctx);
  const api = (ctx as any).api;
  assert.deepEqual(Object.keys(api.KO), Object.keys(ko));
  assert.equal(api.t('Send to AI'), 'Send to AI', '영어가 기본이다');
  assert.equal(api.tn(1, '{n} part', '{n} parts'), '1 part');
  assert.equal(api.tn(3, '{n} part', '{n} parts'), '3 parts');
  api.setLang('ko');
  assert.equal(api.t('Send to AI'), 'AI 에게 보내기');
  assert.equal(api.tn(1, '{n} part', '{n} parts'), '부품 1개');
  assert.equal(api.tn(3, '{n} part', '{n} parts'), '부품 3개');
  assert.equal(api.t('Remove {name}', { name: '{n} 창' }), '{n} 창 빼기', '값 안의 {} 는 다시 채우지 않는다');
  assert.equal(api.t('Not in the dictionary'), 'Not in the dictionary', '사전에 없으면 영어 그대로다');
});
