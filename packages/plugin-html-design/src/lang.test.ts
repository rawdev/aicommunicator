// HTML 디자인 화면(ui/index.html)의 언어(plugin-guide.md 4.4절, rawdev 2026-11-25). 영어가 원문이고, 호스트가 "ko" 를 주면 같은 파일
// 안의 사전 KO 에서 한국어를 찾는다. 이 시험은 index.html 을 글로 읽어, 화면 글이 빠짐없이 t() 를 지나고 사전과 맞는지 본다.
// 코어의 tests/e2e/host-lang.test.ts 와 같은 일을 이 화면의 모양(t() 하나, data-t 를 단 고정 글)에 맞춰 한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const HTML = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
const HANGUL = /[ㄱ-ㆎ가-힣]/;
/** 사전의 한국어에 쓰지 않는 글자와 말(사람이 읽는 글의 규칙). */
const BANNED = ['단추', '—', '·', '폴백', '트리거', '정본', '좌표', '실측', '경합'];

const scriptOf = (html: string) => html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
/** script 와 style 을 뺀 HTML(고정 글이 있는 곳). */
const markupOf = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<script>[\s\S]*<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '');

/** 사전 KO 의 글 범위와 값. */
function dictionaryOf(script: string): { start: number; end: number; dict: Record<string, string> } {
  const m = /const KO = (\{[\s\S]*?\n\});/.exec(script);
  assert.ok(m, 'const KO = { ... }; 를 찾는다');
  return { start: m.index, end: m.index + m[0].length, dict: new Function(`return ${m[1]}`)() as Record<string, string> };
}

// ---- script 를 글로 읽는 작은 lexer. 문자열, 템플릿 문자열(안의 식 포함), 주석, 정규식을 가른다 ----
type Token = { kind: 'string' | 'template' | 'comment' | 'regex'; start: number; end: number };
const KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'instanceof', 'await', 'yield']);

function lex(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const scan = (inExpr: boolean) => {
    let prev = '';
    let braces = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === '/' && src[i + 1] === '/') {
        const e = src.indexOf('\n', i);
        const end = e < 0 ? src.length : e;
        out.push({ kind: 'comment', start: i, end });
        i = end;
        continue;
      }
      if (c === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2) + 2;
        out.push({ kind: 'comment', start: i, end });
        i = end;
        continue;
      }
      if (c === "'" || c === '"') {
        const start = i;
        for (i += 1; src[i] !== c; i += 1) if (src[i] === '\\') i += 1;
        i += 1;
        out.push({ kind: 'string', start, end: i });
        prev = 'lit';
        continue;
      }
      if (c === '`') {
        const start = i;
        i += 1;
        while (src[i] !== '`') {
          if (src[i] === '\\') i += 2;
          else if (src[i] === '$' && src[i + 1] === '{') {
            i += 2;
            scan(true);
          } else i += 1;
        }
        i += 1;
        out.push({ kind: 'template', start, end: i });
        prev = 'lit';
        continue;
      }
      if (c === '/') {
        if (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev) || KEYWORDS.has(prev)) {
          const start = i;
          let cls = false;
          for (i += 1; ; i += 1) {
            if (src[i] === '\\') i += 1;
            else if (src[i] === '[') cls = true;
            else if (src[i] === ']') cls = false;
            else if (src[i] === '/' && !cls) break;
          }
          i += 1;
          while (/[a-z]/i.test(src[i] ?? '')) i += 1;
          out.push({ kind: 'regex', start, end: i });
          prev = 'lit';
          continue;
        }
        prev = '/';
        i += 1;
        continue;
      }
      if (inExpr && c === '{') braces += 1;
      if (inExpr && c === '}') {
        if (braces === 0) {
          i += 1;
          return;
        }
        braces -= 1;
      }
      if (/[\w$]/.test(c)) {
        let j = i;
        while (j < src.length && /[\w$]/.test(src[j])) j += 1;
        const word = src.slice(i, j);
        prev = KEYWORDS.has(word) ? word : 'id';
        i = j;
        continue;
      }
      if (!/\s/.test(c)) prev = c === ')' || c === ']' ? 'id' : c;
      i += 1;
    }
  };
  scan(false);
  return out.sort((a, b) => a.start - b.start);
}

/** 고정 글. data-t 를 단 요소의 바꿀 글과, data-t 로 덮지 않은 글(빠진 것). */
function staticTexts(html: string): { texts: string[]; unmarked: string[] } {
  const markup = markupOf(html);
  const texts: string[] = [];
  const unmarked: string[] = [];
  for (const m of markup.matchAll(/<(\w+)((?:\s[^>]*)?)>([^<]*)/g)) {
    const attrs = new Map([...m[2].matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)].map((a) => [a[1], a[2] ?? '']));
    const marked = new Set((attrs.get('data-t') ?? '').split(/\s+/).filter(Boolean));
    const body = m[3].trim();
    if (body) (marked.has('text') ? texts : unmarked).push(body);
    for (const name of ['title', 'aria-label', 'placeholder', 'alt']) {
      const v = attrs.get(name);
      if (v !== undefined && v.trim() !== '') (marked.has(name) ? texts : unmarked).push(v);
    }
  }
  return { texts, unmarked };
}

/** script 를 읽어 t() 에 준 원문(쓰인 수), 글자 그대로가 아닌 t() 인자, 사전과 주석 밖의 한국어를 모은다. */
function scanScript(script: string) {
  const keys = new Map<string, number>();
  const nonLiteral: string[] = [];
  const hangul: string[] = [];
  const tokens = lex(script);
  const { start, end } = dictionaryOf(script);
  const inComment = (at: number) => tokens.some((tk) => tk.kind === 'comment' && tk.start <= at && at < tk.end);
  for (const m of script.matchAll(/(?<![\w$.])t\(/g)) {
    if (/function\s+$/.test(script.slice(Math.max(0, m.index - 12), m.index))) continue;
    if (inComment(m.index)) continue;
    const rest = script.slice(m.index + m[0].length);
    const lit = /^\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\$]|\\.)*`)\s*[,)]/.exec(rest);
    if (!lit) {
      nonLiteral.push(rest.slice(0, 40));
      continue;
    }
    const key = new Function(`return ${lit[1]}`)() as string;
    keys.set(key, (keys.get(key) ?? 0) + 1);
  }
  for (const tk of tokens) {
    if (tk.kind === 'comment' || (tk.start >= start && tk.end <= end)) continue;
    if (HANGUL.test(script.slice(tk.start, tk.end))) hangul.push(script.slice(tk.start, tk.end));
  }
  return { keys, nonLiteral, hangul };
}

const placeholders = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();

/** 사전이 빠짐없는지. 문제를 글로 돌려준다(빈 목록이면 통과). */
function problemsOf(html: string): string[] {
  const problems: string[] = [];
  const script = scriptOf(html);
  const { dict } = dictionaryOf(script);
  const { keys, nonLiteral, hangul } = scanScript(script);
  const { texts, unmarked } = staticTexts(html);
  const has = (k: string) => Object.prototype.hasOwnProperty.call(dict, k);
  for (const n of nonLiteral) problems.push(`t() 의 첫 인자가 글자 그대로의 문자열이 아니다: ${n}`);
  for (const k of keys.keys()) if (!has(k)) problems.push(`사전에 없는 원문: ${JSON.stringify(k)}`);
  for (const k of texts) if (!has(k)) problems.push(`index.html 의 고정 글이 사전에 없다: ${JSON.stringify(k)}`);
  for (const k of unmarked) problems.push(`data-t 로 표시하지 않은 고정 글: ${JSON.stringify(k)}`);
  for (const h of hangul) problems.push(`사전과 주석 밖의 한국어: ${h}`);
  if (HANGUL.test(markupOf(html))) problems.push('script 밖의 HTML 에 한국어가 있다');
  const used = new Set([...keys.keys(), ...texts]);
  for (const [k, v] of Object.entries(dict)) {
    if (!used.has(k)) problems.push(`쓰이지 않는 사전 항목: ${JSON.stringify(k)}`);
    if (typeof v !== 'string' || v.trim() === '') problems.push(`한국어가 비었다: ${JSON.stringify(k)}`);
    else {
      if (!HANGUL.test(v)) problems.push(`한국어에 한글이 없다: ${JSON.stringify(k)}`);
      for (const b of BANNED) if (v.includes(b)) problems.push(`한국어에 쓰지 않는 말 ${JSON.stringify(b)}: ${JSON.stringify(k)}`);
    }
    if (HANGUL.test(k)) problems.push(`원문에 한국어가 있다: ${JSON.stringify(k)}`);
    if (JSON.stringify(placeholders(k)) !== JSON.stringify(placeholders(String(v)))) problems.push(`{이름} 자리가 다르다: ${JSON.stringify(k)}`);
  }
  return problems;
}

test('사전: t() 에 준 원문과 data-t 고정 글은 모두 사전에 있고, 쓰이지 않는 항목, {이름} 이 다른 항목, 사전과 주석 밖의 한국어가 없다', () => {
  assert.deepEqual(problemsOf(HTML), []);
  const { keys } = scanScript(scriptOf(HTML));
  assert.ok(keys.size > 100, `t() 의 원문을 찾는다(${keys.size})`);
  assert.deepEqual(staticTexts(HTML).texts.sort(), ['HTML Design', 'Send what you picked to the AI'], '고정 글은 제목과 보내는 칸의 이름이다');
});

test('사전의 한국어에 "단추", 줄표(—), 가운뎃점(·) 같은 쓰지 않는 말이 없다', () => {
  const { dict } = dictionaryOf(scriptOf(HTML));
  for (const [k, v] of Object.entries(dict)) for (const b of BANNED) assert.ok(!v.includes(b), `${k}: ${v}`);
});

test('화면 글의 t() 를 가리는 지역 이름 t 가 없다(안쪽 문서에서 도는 agentMain 은 빼고 본다)', () => {
  const script = scriptOf(HTML);
  const a = script.indexOf('function agentMain(');
  const b = script.indexOf('// ---- 그리기 ----');
  assert.ok(a > 0 && b > a);
  const outside = script.slice(0, a) + script.slice(b);
  const shadow = /\b(?:const|let|var)\s+t\b|\(\s*t\s*\)\s*=>|\(\s*t\s*,|,\s*t\s*\)\s*=>|function\s+\w+\s*\(\s*t\s*[,)]/g;
  assert.deepEqual([...outside.matchAll(shadow)].map((m) => m[0]), []);
});

test('사전 검사가 실제로 잡는다: 항목을 빼거나 더하거나, {이름} 을 틀리거나, 쓰지 않는 말을 쓰거나, t() 를 빠뜨리면 실패한다', () => {
  const swap = (from: string, to: string) => {
    assert.ok(HTML.includes(from), `바꿀 글을 찾는다: ${from}`);
    return HTML.replace(from, to);
  };
  assert.match(problemsOf(swap("  'Send to AI': 'AI 에게 보내기',\n", '')).join('\n'), /사전에 없는 원문: "Send to AI"/);
  assert.match(problemsOf(swap("  'Mode': '모드',\n", "  'Mode': '모드',\n  'Unused': '쓰지 않음',\n")).join('\n'), /쓰이지 않는 사전 항목: "Unused"/);
  assert.match(problemsOf(swap("'Saved: {file}': '저장했습니다: {file}'", "'Saved: {file}': '저장했습니다: {name}'")).join('\n'), /\{이름\} 자리가 다르다: "Saved: \{file\}"/);
  assert.match(problemsOf(swap("'Pick': '고르기'", "'Pick': '고르기 단추'")).join('\n'), /쓰지 않는 말 "단추"/);
  assert.match(problemsOf(swap("'Pick': '고르기'", "'Pick': '고르기 — 요소'")).join('\n'), /쓰지 않는 말 "—"/);
  assert.match(problemsOf(swap("btn(t('Preview'),", "btn('Preview',")).join('\n'), /쓰이지 않는 사전 항목: "Preview"/);
  assert.match(problemsOf(swap("t('Could not save')", 't(label)')).join('\n'), /t\(\) 의 첫 인자가 글자 그대로의 문자열이 아니다/);
  assert.match(problemsOf(swap("t('Could not save')", 't(`Could not ${x}`)')).join('\n'), /t\(\) 의 첫 인자가 글자 그대로의 문자열이 아니다/);
  assert.match(problemsOf(swap("t('Could not save')", "'저장하지 못함'")).join('\n'), /사전과 주석 밖의 한국어: '저장하지 못함'/);
  assert.match(problemsOf(swap('<title data-t="text">HTML Design</title>', '<title>HTML Design</title>')).join('\n'), /data-t 로 표시하지 않은 고정 글: "HTML Design"/);
  assert.match(problemsOf(swap('<div id="toast" role="status" hidden>', '<div id="toast" role="status" aria-label="Notice" data-t="aria-label" hidden>')).join('\n'), /index\.html 의 고정 글이 사전에 없다: "Notice"/);
});
