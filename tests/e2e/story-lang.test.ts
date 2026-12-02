// 스토리 화면의 언어(plugin-guide 3.7절, 4.4절). 화면 글은 영어 원문을 t() 로 감싸고, capabilities().language 가 "ko" 일 때만 KO 사전에서 찾는다.
// ui/index.html 을 글로 읽어 t(), tKey(), tCount() 의 글과 KO 사전을 견준다. 사전에 빠진 글, 쓰지 않는 사전 글, {이름} 자리가 다른 글을 찾는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../../packages/plugin-story/ui/index.html', import.meta.url), 'utf8');
const SCRIPT = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
const MARKUP = html.slice(0, html.lastIndexOf('<script>'));

/** 따옴표 글 하나를 JavaScript 처럼 읽는다. */
const unquote = (q: string): string => new Function(`return ${q};`)() as string;

/** KO 사전. `const KO = {` 부터 줄 첫머리의 `};` 까지를 객체로 읽는다. */
function koDictionary(): Record<string, string> {
  const start = SCRIPT.indexOf('const KO = {');
  assert.ok(start >= 0, 'KO 사전이 있다');
  const end = SCRIPT.indexOf('\n};', start);
  return new Function(`return ${SCRIPT.slice(start + 'const KO = '.length, end + 2)};`)() as Record<string, string>;
}

const QUOTED = String.raw`('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\x60(?:\\.|[^\x60\\$])*\x60)`;

/** 화면 코드가 t(), tKey(), tCount() 로 넘기는 글. 변수를 넘기는 t(x) 는 tKey() 로 표시한 글이 맡는다. */
function sourceTexts(): Set<string> {
  const out = new Set<string>();
  for (const m of SCRIPT.matchAll(new RegExp(String.raw`(?<![\w$.])(?:t|tKey)\(\s*${QUOTED}`, 'g'))) out.add(unquote(m[1]));
  for (const m of SCRIPT.matchAll(new RegExp(String.raw`(?<![\w$.])tCount\([^,]+,\s*${QUOTED},\s*${QUOTED}`, 'g'))) {
    out.add(unquote(m[1]));
    out.add(unquote(m[2]));
  }
  return out;
}

/** HTML 에 바로 적힌 글(제목, title, placeholder, aria-label, 버튼 글). 시작할 때 setLanguage 가 t() 로 바꿔 넣는다. */
function markupTexts(): string[] {
  const out: string[] = [];
  out.push(/<title>([^<]*)<\/title>/.exec(MARKUP)![1]);
  for (const m of MARKUP.matchAll(/\b(?:title|placeholder|aria-label)="([^"]*)"/g)) out.push(m[1]);
  for (const m of MARKUP.matchAll(/<button\b[^>]*>([^<]*)<\/button>/g)) out.push(m[1].trim());
  return out.filter(Boolean);
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('스토리 화면의 t() 글은 모두 한국어 사전에 있고, 사전에는 쓰지 않는 글이 없다', () => {
  const ko = koDictionary();
  const used = sourceTexts();
  assert.ok(used.size > 200, `t() 로 옮기는 글을 찾았다(${used.size}개)`);
  const missing = [...used].filter((x) => !Object.prototype.hasOwnProperty.call(ko, x));
  assert.deepEqual(missing, [], '사전에 없는 글');
  const unused = Object.keys(ko).filter((x) => !used.has(x));
  assert.deepEqual(unused, [], '쓰지 않는 사전 글');
});

test('HTML 에 바로 적힌 글도 시작할 때 t() 로 옮기는 글이다', () => {
  const used = sourceTexts();
  const texts = markupTexts();
  assert.ok(texts.includes('Story List') && texts.includes('Send'), '제목과 버튼 글을 찾았다');
  assert.deepEqual(texts.filter((x) => !used.has(x)), [], 't() 로 옮기지 않는 HTML 글');
});

test('사전의 한국어는 영어와 같은 {이름} 자리를 쓰고, 줄표와 가운뎃점과 "단추" 를 쓰지 않는다', () => {
  const ko = koDictionary();
  for (const [en, kr] of Object.entries(ko)) {
    assert.deepEqual(placeholders(kr), placeholders(en), `${en} 의 자리`);
    assert.ok(!/[—·]/.test(kr), `${kr} 에 줄표나 가운뎃점이 없다`);
    assert.ok(!kr.includes('단추'), `${kr} 에 "단추" 가 없다`);
    assert.ok(kr.trim() !== '', `${en} 의 한국어가 비어 있지 않다`);
  }
});

test('t() 는 한국어일 때만 사전을 쓰고, 사전에 없거나 다른 언어면 영어 원문에 값을 넣는다', () => {
  const start = SCRIPT.indexOf('// ---- 화면의 언어 ----');
  const end = SCRIPT.indexOf('// ---- 화면의 언어 끝 ----');
  const block = SCRIPT.slice(start, end);
  const make = new Function(`${block}; return { t, tCount, setLang: (x) => { lang = x === 'ko' ? 'ko' : 'en'; } };`) as () => {
    t: (text: string, vars?: Record<string, unknown>) => string;
    tCount: (n: number, one: string, many: string, vars?: Record<string, unknown>) => string;
    setLang: (x: unknown) => void;
  };
  const { t, tCount, setLang } = make();
  assert.equal(t('Cancel'), 'Cancel');
  assert.equal(t('Remove {what}', { what: 'line' }), 'Remove line');
  assert.equal(tCount(1, '{n} scene', '{n} scenes'), '1 scene');
  assert.equal(tCount(3, '{n} scene', '{n} scenes'), '3 scenes');
  setLang('ko');
  assert.equal(t('Cancel'), '취소');
  assert.equal(t('Remove {what}', { what: t('line') }), '글 줄 지우기');
  assert.equal(tCount(3, '{n} scene', '{n} scenes'), '장면 3개');
  assert.equal(t('no such text {x}', { x: 1 }), 'no such text 1', '사전에 없으면 영어');
  setLang('fr');
  assert.equal(t('Cancel'), 'Cancel', '다른 언어는 영어');
});
