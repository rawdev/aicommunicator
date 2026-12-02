// 화면 글의 한국어 사전(032 36절, plugin-guide 3.7절과 4.4절, rawdev 2026-11-25 "넣기"). 화면(ui/index.html)의 tr() 와 trIn() 에 준 영어 원문마다
// 한국어 항목이 있는지, 쓰이지 않는 항목이 없는지, {이름} 위치가 두 언어에서 같은지, index.html 에 적힌 고정 글도 사전에 있는지 본다.
// 코어의 tests/e2e/host-lang.test.ts 와 같은 일을 이 화면에 맞게 작게 한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const HTML = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const SCRIPT = HTML.slice(HTML.lastIndexOf('<script>') + '<script>'.length, HTML.lastIndexOf('</script>'));
const HANGUL = /[ㄱ-ㆎ가-힣]/;
const STRING = String.raw`'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"`;

/** 사전(<ko-dictionary> 와 </ko-dictionary> 사이의 const KO = {...})을 읽는다. */
export function dictionary(script: string = SCRIPT): Record<string, string> {
  const start = script.indexOf('// <ko-dictionary>');
  const end = script.indexOf('// </ko-dictionary>');
  assert.ok(start >= 0 && end > start, '사전 표시를 찾는다');
  const body = script.slice(start, end);
  const obj = body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1);
  return vm.runInNewContext(`(${obj})`) as Record<string, string>;
}

/** 사전 밖의 스크립트에서 tr('...') 와 trIn('문맥', '...') 의 열쇠를 모은다. 첫 인자가 글자 그대로가 아니면 nonLiteral 에 넣는다. */
export function scan(script: string = SCRIPT) {
  const start = script.indexOf('// <ko-dictionary>');
  const end = script.indexOf('// </ko-dictionary>');
  const code = script.slice(0, start) + script.slice(end);
  const keys = new Set<string>();
  const nonLiteral: string[] = [];
  const lit = (s: string) => vm.runInNewContext(s) as string;
  for (const m of code.matchAll(/(?<![\w$.])(tr|trIn)\(/g)) {
    const before = code.slice(Math.max(0, m.index - 9), m.index);
    if (/function\s+$/.test(before)) continue;
    const rest = code.slice(m.index + m[0].length);
    if (m[1] === 'tr') {
      const a = new RegExp(`^\\s*(${STRING})`).exec(rest);
      // trIn 안에서 넘겨받은 열쇠로 부르는 두 곳은 trIn 의 열쇠로 이미 모았다
      if (!a) { if (!/^(key|text), vars\)/.test(rest)) nonLiteral.push(rest.slice(0, 40)); continue; }
      keys.add(lit(a[1]));
    } else {
      const a = new RegExp(`^\\s*(${STRING})\\s*,\\s*(${STRING})`).exec(rest);
      if (!a) { if (!/^context, text, vars\)/.test(rest)) nonLiteral.push(rest.slice(0, 40)); continue; }
      keys.add(`${lit(a[1])}|${lit(a[2])}`);
    }
  }
  return { keys, nonLiteral };
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** 사전과 쓰인 열쇠를 맞춰 보고 문제를 모은다. 시험이 실제로 잡는지 보려고 글을 바꿔 넣을 수 있게 둔다. */
export function problems(script: string = SCRIPT, html: string = HTML): string[] {
  const out: string[] = [];
  const ko = dictionary(script);
  const { keys, nonLiteral } = scan(script);
  for (const n of nonLiteral) out.push(`tr() 의 첫 인자가 글자 그대로의 문자열이 아니다: ${n}`);
  for (const k of keys) if (!Object.prototype.hasOwnProperty.call(ko, k)) out.push(`사전에 없는 열쇠: ${JSON.stringify(k)}`);
  for (const [k, v] of Object.entries(ko)) {
    if (!keys.has(k)) out.push(`쓰이지 않는 열쇠: ${JSON.stringify(k)}`);
    if (HANGUL.test(k)) out.push(`영어 원문에 한국어가 있다: ${JSON.stringify(k)}`);
    if (!HANGUL.test(v)) out.push(`한국어가 아닌 값: ${JSON.stringify(k)}`);
    if (/[—·]/.test(v)) out.push(`줄표나 가운뎃점: ${JSON.stringify(v)}`);
    if (/단추/.test(v)) out.push(`"단추" 대신 "버튼": ${JSON.stringify(v)}`);
    const en = placeholders(k.includes('|') ? k.slice(k.indexOf('|') + 1) : k);
    if (JSON.stringify(en) !== JSON.stringify(placeholders(v))) out.push(`{이름} 위치가 다르다: ${JSON.stringify(k)}`);
  }
  // index.html 에 적힌 고정 글(제목, 말 칸)은 applyLanguage() 가 tr() 로 바꾼다. 그 글이 모두 열쇠에 있어야 한다
  const body = html.slice(0, html.indexOf('<script>'));
  const fixed = new Set<string>();
  for (const m of body.matchAll(/<(title|button)[^>]*>([^<]+)</g)) if (/[A-Za-z]/.test(m[2])) fixed.add(m[2].trim());
  for (const m of body.matchAll(/\s(?:title|aria-label|placeholder)="([^"]*)"/g)) fixed.add(m[1].trim());
  for (const f of fixed) if (!keys.has(f)) out.push(`index.html 의 고정 글이 tr() 를 지나지 않는다: ${JSON.stringify(f)}`);
  return out;
}

test('사전: tr() 와 trIn() 의 열쇠는 모두 한국어 사전에 있고, 쓰이지 않는 항목과 {이름} 위치가 다른 항목이 없으며, 고정 글도 사전에 있다', () => {
  const { keys } = scan();
  assert.ok(keys.size > 150, `열쇠를 찾는다(${keys.size})`);
  assert.deepEqual(problems(), []);
});

test('사전 검사가 실제로 잡는다: 항목을 빼거나, 글자 그대로가 아닌 열쇠를 쓰거나, {이름} 을 틀리거나, 고정 글을 더하면 실패한다', () => {
  const swap = (from: string, to: string) => {
    assert.ok(SCRIPT.includes(from), from);
    return SCRIPT.replace(from, to);
  };
  assert.ok(problems(swap(`  'Remove?': '지울까요?',\n`, '')).some((p) => p.includes('사전에 없는 열쇠: "Remove?"')));
  assert.ok(problems(swap(`tr('Remove?')`, `tr(word)`)).some((p) => p.startsWith('tr() 의 첫 인자')));
  assert.ok(problems(swap(`'Id {id}': '번호 {id}'`, `'Id {id}': '번호 {num}'`)).some((p) => p.includes('{이름} 위치가 다르다')));
  assert.ok(problems(swap(`'Done': '끝남'`, `'Done': 'Done'`)).some((p) => p.includes('한국어가 아닌 값')));
  assert.ok(problems(SCRIPT, HTML.replace('<span id="quickWhat"></span>', '<span id="quickWhat" title="Something new"></span>')).some((p) => p.includes('Something new')));
  assert.ok(problems(swap(`const KO = {\n`, `const KO = {\n  'Unused check key never shown': '안 씀',\n`)).some((p) => p.includes('쓰이지 않는 열쇠')));
});
