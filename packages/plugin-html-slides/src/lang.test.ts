// 화면의 언어(rawdev 2026-11-25, plugin-guide.md 4.4절). ui/index.html 을 글로 읽어, 화면 글이 빠짐없이 t() 를 지나 한국어 사전(KO)에
// 있는지, 쓰이지 않는 사전 항목이 없는지, {이름} 자리가 두 언어에서 같은지, 한국어 글이 문장 규칙을 지키는지 본다. 사전과 주석 밖에 한글이
// 남았는지도 본다. 화면 동작(capabilities 를 받은 뒤 한국어로 그리기)은 check/core.check.mjs 가 실제 브라우저로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const HTML = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
const SCRIPT_AT = HTML.indexOf('<script>');
const BODY = HTML.slice(0, SCRIPT_AT);
const SCRIPT = HTML.slice(SCRIPT_AT + '<script>'.length, HTML.lastIndexOf('</script>'));
const HANGUL = /[ㄱ-ㆎ가-힣]/;

/** t() 를 지나는 글 안에 있어도 되는 한글과 까닭. */
const ALLOWED_HANGUL = new Map<string, string>([
  ['[전체화면]', '저장한 파일의 전체화면 버튼 이름. 논리(src/deck.ts)가 작업 내용으로 넣는 글이라 영어 화면에서도 그 이름을 그대로 적는다'],
]);

const LANG_START = '// ---- 화면의 언어 ----';
const LANG_END = '// ---- 화면의 언어 끝 ----';

/** const KO = { ... }; 의 글자 범위. */
function dictionaryRange(src: string): [number, number] {
  const start = src.indexOf('const KO = {');
  assert.ok(start >= 0, 'const KO 를 찾지 못했다');
  const end = src.indexOf('\n};', start);
  assert.ok(end > start, 'KO 의 끝을 찾지 못했다');
  return [start, end + 3];
}

const KO: Record<string, string> = (() => {
  const [start, end] = dictionaryRange(SCRIPT);
  const text = SCRIPT.slice(start, end).replace(/^const KO = /, '').replace(/;$/, '');
  return vm.runInNewContext(`(${text})`) as Record<string, string>;
})();

/** 주석을 지운 스크립트. 블록 주석과, 줄 처음이나 공백 뒤에서 시작하는 줄 주석을 지운다. */
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

const CODE = (() => {
  const [start, end] = dictionaryRange(SCRIPT);
  return stripComments(SCRIPT.slice(0, start) + SCRIPT.slice(end));
})();

/** 글자 그대로의 문자열을 그 값으로 바꾼다. */
const literalValue = (lit: string): string => (lit.startsWith('`') ? lit.slice(1, -1) : (vm.runInNewContext(lit) as string));

const T_CALL = /(?<![\w$.]|function )t\(/g;
const T_LITERAL = /(?<![\w$.]|function )t\(\s*('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\$]|\\.|\$(?!\{))*`)\s*[,)]/g;

/** 스크립트에서 t() 에 준 원문. */
function tSources(): string[] {
  return [...CODE.matchAll(T_LITERAL)].map((m) => literalValue(m[1]));
}

/** index.html 본문의 고정 글: data-t 요소의 글과 title, aria-label, placeholder 속성. */
function staticSources(): string[] {
  const out: string[] = [];
  for (const m of BODY.matchAll(/<\w+[^>]*\sdata-t(?=[\s>=])[^>]*>([^<]*)</g)) out.push(m[1].trim());
  for (const m of BODY.matchAll(/\s(?:title|aria-label|placeholder)="([^"]*)"/g)) out.push(m[1].trim());
  return out.filter(Boolean);
}

const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('t() 에는 글자 그대로의 원문만 준다(변수나 ${} 가 든 백틱은 시험이 원문을 찾지 못한다)', () => {
  // setLanguage 만 고정 글(data-t 와 속성)을 변수로 넘긴다. 그 원문은 staticSources 가 본문에서 찾는다
  const a = CODE.indexOf('function setLanguage(');
  const b = CODE.indexOf('\n}\n', a);
  assert.ok(a >= 0 && b > a, 'setLanguage 를 찾지 못했다');
  const rest = CODE.slice(0, a) + CODE.slice(b);
  const calls = [...rest.matchAll(T_CALL)].length;
  const literals = [...rest.matchAll(T_LITERAL)].length;
  assert.ok(literals > 100, `t() 원문이 너무 적다: ${literals}`);
  assert.equal(literals, calls, '글자 그대로가 아닌 것을 받는 t() 가 있다');
});

test('t() 의 원문과 고정 글의 원문마다 사전에 한국어가 있다', () => {
  const statics = staticSources();
  assert.ok(statics.includes('End presentation (Esc)') && statics.includes('Send what you picked to the AI'), JSON.stringify(statics));
  const missing = [...new Set([...tSources(), ...statics])].filter((s) => !Object.prototype.hasOwnProperty.call(KO, s));
  assert.deepEqual(missing, []);
});

test('쓰이지 않는 사전 항목이 없다', () => {
  const used = new Set([...tSources(), ...staticSources()]);
  assert.deepEqual(Object.keys(KO).filter((k) => !used.has(k)), []);
});

test('{이름} 자리가 영어와 한국어에서 같다', () => {
  const bad = Object.entries(KO).filter(([en, ko]) => names(en).join() !== names(ko).join());
  assert.deepEqual(bad, []);
});

test('사전의 한국어는 옮긴 글이고 문장 규칙을 지킨다("단추", 줄표, 가운뎃점을 쓰지 않는다)', () => {
  assert.deepEqual(Object.entries(KO).filter(([, ko]) => /단추|—|·/.test(ko)), []);
  assert.deepEqual(Object.entries(KO).filter(([, ko]) => !HANGUL.test(ko)), [], '옮기지 않은 항목');
});

test('사전과 주석 밖에 한글이 남지 않았다', () => {
  let rest = stripComments(BODY.replace(/<style>[\s\S]*?<\/style>/, '')) + CODE;
  for (const allowed of ALLOWED_HANGUL.keys()) rest = rest.split(allowed).join('');
  const lines = rest.split('\n').filter((l) => HANGUL.test(l)).map((l) => l.trim());
  assert.deepEqual(lines, []);
});

test('t() 와 setLanguage: 기본은 영어이고, ko 일 때만 한국어로 바꾸며 고정 글과 lang 도 맞춘다', () => {
  const a = SCRIPT.indexOf(LANG_START);
  const b = SCRIPT.indexOf(LANG_END);
  assert.ok(a >= 0 && b > a, '화면의 언어 칸을 찾지 못했다');
  const fakeEl = (attrs: Record<string, string>, text = '') => {
    const map = new Map(Object.entries(attrs));
    return {
      textContent: text,
      hasAttribute: (n: string) => map.has(n),
      getAttribute: (n: string) => map.get(n) ?? null,
      setAttribute: (n: string, v: string) => { map.set(n, v); },
    };
  };
  const endShow = fakeEl({ 'data-t': '' }, 'End presentation (Esc)');
  const talk = fakeEl({ 'aria-label': 'Send what you picked to the AI' });
  const document = { documentElement: { lang: 'en' }, body: { querySelectorAll: () => [endShow, talk] } };
  const ctx = vm.createContext({ document, frame: null });
  vm.runInContext(`${SCRIPT.slice(a, b)}\nthis.api = { t, setLanguage, lang: () => lang };`, ctx);
  const api = ctx.api as { t: (s: string, v?: Record<string, unknown>) => string; setLanguage: (c: unknown) => void; lang: () => string };
  assert.equal(api.t('Sent selection {id}', { id: 'sel-1' }), 'Sent selection sel-1');
  for (const code of [undefined, null, 'en', 'fr', 'KO']) api.setLanguage(code);
  assert.equal(api.lang(), 'en');
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(endShow.textContent, 'End presentation (Esc)');
  api.setLanguage('ko');
  assert.equal(api.lang(), 'ko');
  assert.equal(document.documentElement.lang, 'ko');
  assert.equal(endShow.textContent, '발표 끝내기 (Esc)');
  assert.equal(talk.getAttribute('aria-label'), '고른 것을 AI 에게 보내기');
  assert.equal(api.t('Sent selection {id}', { id: 'sel-1' }), '선택을 보냈습니다(sel-1)');
  assert.equal(api.t('{label} on {page}', { label: '제목', page: api.t('page {number}', { number: 3 }) }), '3쪽의 제목');
  // 사전에 없는 글은 영어로 보인다
  assert.equal(api.t('Not in the dictionary {x}', { x: 1 }), 'Not in the dictionary 1');
});
