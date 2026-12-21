// 화면의 언어. 화면 글은 영어가 원문이고 호스트가 capabilities 의 language 로 'ko' 를 주면 KO 사전(screen/lang.js)의 한국어를 보인다
// (plugin-guide 4.4절). 묶은 ui/index.html 에는 주석이 남지 않으므로 화면 소스(screen/*.js)를 글로 읽어 t() 의 열쇠와 KO 사전이 서로
// 빠짐없는지, {이름} 자리가 같은지, t() 의 첫 인자가 글자 그대로의 문자열인지, 사전과 주석 밖에 한국어가 없는지 본다(표의 lang.test.ts 와
// 같은 방식). 펜(packages/mark-pen)은 자기 사전을 따로 가지므로 여기서 보지 않는다. 한국어 화면이 실제로 그려지는지는 check 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SCREEN = new URL('../screen/', import.meta.url);
const FILES = fs.readdirSync(SCREEN).filter((f) => f.endsWith('.js')).sort();
const read = (f: string) => fs.readFileSync(new URL(f, SCREEN), 'utf8');
const LANG = read('lang.js');
const OTHERS = FILES.filter((f) => f !== 'lang.js').map((f) => `// ==== ${f} ====\n${read(f)}`).join('\n');
const HTML = read('page.html');
const BODY = HTML.slice(HTML.indexOf('<body>'), HTML.indexOf('<script>'));
const HANGUL = /[ㄱ-ㆎ가-힣]/;
const LANG_BEGIN = '// ---- 화면의 언어 ----';
const LANG_END = '// ---- 화면의 언어 끝 ----';

// ---- 스크립트를 글로 읽는 작은 lexer. 문자열, 템플릿 문자열(안의 식 포함), 주석, 정규식을 가른다(tests/e2e/host-lang.test.ts 와 같다) ----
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

/** 화면 소스의 언어 칸(LANG_BEGIN 에서 LANG_END 까지)을 vm 에서 돌려 KO 사전과 t() 를 꺼낸다. */
function langBlock(src: string) {
  const a = src.indexOf(LANG_BEGIN);
  const b = src.indexOf(LANG_END);
  assert.ok(a >= 0 && b > a, 'screen/lang.js 에 언어 칸의 표시가 있다');
  return { start: a, end: b + LANG_END.length, code: src.slice(a, b) };
}
function loadLang(src: string, language: 'ko' | 'en') {
  const warnings: string[] = [];
  const env = vm.createContext({ console: { warn: (m: string) => warnings.push(m) } });
  vm.runInContext(`${langBlock(src).code}\nlang = ${JSON.stringify(language)};\nthis.KO = KO; this.t = t;`, env);
  const api = env as unknown as { KO: Record<string, string>; t: (text: string, vars?: Record<string, unknown>) => string };
  return { KO: api.KO, t: api.t, warnings };
}

const placeholders = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();

/** 사전과 t() 가 맞는지. src 는 lang.js 다음에 다른 화면 파일을 이은 글이다. 문제를 글로 돌려준다(빈 목록이면 통과). */
function problems(src: string, body: string): string[] {
  const out: string[] = [];
  const tokens = lex(src);
  const comments = tokens.filter((tk) => tk.kind === 'comment');
  const block = langBlock(src);
  const { KO } = loadLang(src, 'ko');
  const keys = new Map<string, number>();
  for (const m of src.matchAll(/(?<![\w$.])t\(/g)) {
    if (/function\s+$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue;
    if (comments.some((c) => c.start <= m.index && m.index < c.end)) continue;
    // 첫 인자는 작은따옴표로 쓴 글자 그대로의 문자열이어야 사전과 맞춰 볼 수 있다
    const lit = /^('(?:[^'\\\n]|\\.)*')\s*[,)]/.exec(src.slice(m.index + 2));
    if (!lit) {
      out.push(`t() 의 첫 인자가 글자 그대로의 문자열이 아니다: ${src.slice(m.index, m.index + 50)}`);
      continue;
    }
    const key = new Function(`return ${lit[1]}`)() as string;
    keys.set(key, (keys.get(key) ?? 0) + 1);
  }
  for (const k of keys.keys()) if (!Object.prototype.hasOwnProperty.call(KO, k)) out.push(`KO 사전에 없는 열쇠: ${JSON.stringify(k)}`);
  for (const [k, v] of Object.entries(KO)) {
    if (!keys.has(k)) out.push(`쓰이지 않는 KO 열쇠: ${JSON.stringify(k)}`);
    if (typeof v !== 'string' || v.trim() === '') out.push(`한국어 글이 비었다: ${JSON.stringify(k)}`);
    if (JSON.stringify(placeholders(k)) !== JSON.stringify(placeholders(String(v)))) out.push(`{이름} 자리가 다르다: ${JSON.stringify(k)}`);
    if (/[—·]/.test(String(v))) out.push(`한국어 글에 줄표나 가운뎃점이 있다: ${JSON.stringify(k)}`);
  }
  // 사전과 주석을 뺀 소스, 그리고 본문에는 한국어가 없다(한국어는 KO 사전에서만 온다)
  let rest = '';
  let p = 0;
  for (const c of [...comments.filter((c) => c.end <= block.start || c.start >= block.end), { start: block.start, end: block.end }].sort((x, y) => x.start - y.start)) {
    rest += src.slice(p, c.start);
    p = c.end;
  }
  rest += src.slice(p);
  for (const line of rest.split('\n')) if (HANGUL.test(line)) out.push(`사전과 주석 밖의 한국어: ${line.trim().slice(0, 80)}`);
  const plainBody = body.replace(/<!--[\s\S]*?-->/g, '');
  if (HANGUL.test(plainBody)) out.push('본문(body)에 한국어가 있다');
  return out;
}

const SRC = `${LANG}\n${OTHERS}`;

test('사전: t() 의 열쇠는 모두 KO 사전에 있고, 사전의 열쇠는 모두 쓰이며, {이름} 자리가 같고, 사전과 주석 밖에는 한국어가 없다', () => {
  assert.ok(FILES.includes('main.js') && FILES.includes('marks.js') && FILES.includes('save.js'), FILES.join(', '));
  assert.deepEqual(problems(SRC, BODY), []);
  const { KO } = loadLang(SRC, 'ko');
  assert.ok(Object.keys(KO).length > 80, `KO 사전의 열쇠 수 ${Object.keys(KO).length}`);
});

test('사전 검사가 실제로 잡는다: 열쇠를 빼거나, 쓰지 않는 열쇠를 더하거나, {이름} 을 틀리거나, t() 에 변수를 주거나, 맨 한국어를 두면 실패한다', () => {
  const drop = SRC.replace(`  'Include corrections': '첨삭 넣기',\n`, '');
  assert.notEqual(drop, SRC);
  assert.match(problems(drop, BODY).join('\n'), /KO 사전에 없는 열쇠: "Include corrections"/);
  const unused = SRC.replace(`const KO = {\n`, `const KO = {\n  'Not used anywhere': '어디에도 쓰지 않음',\n`);
  assert.match(problems(unused, BODY).join('\n'), /쓰이지 않는 KO 열쇠: "Not used anywhere"/);
  const slot = SRC.replace(`'Row {row}, {column}': '{row}행, {column}'`, `'Row {row}, {column}': '{row}행, {col}'`);
  assert.notEqual(slot, SRC);
  assert.match(problems(slot, BODY).join('\n'), /\{이름\} 자리가 다르다: "Row \{row\}, \{column\}"/);
  assert.match(problems(`${SRC}\ntoast(t(word));`, BODY).join('\n'), /t\(\) 의 첫 인자가 글자 그대로의 문자열이 아니다: t\(word\)/);
  assert.match(problems(`${SRC}\ntoast(t(\`Saved \${x}\`));`, BODY).join('\n'), /t\(\) 의 첫 인자가 글자 그대로의 문자열이 아니다/);
  assert.match(problems(`${SRC}\ntoast('저장했습니다');`, BODY).join('\n'), /사전과 주석 밖의 한국어: toast\('저장했습니다'\);/);
  assert.deepEqual(problems(`${SRC}\n// 주석의 한국어는 괜찮다\n`, BODY), []);
  assert.match(problems(SRC, BODY.replace('aria-label="Note tools"', 'aria-label="노트 도구"')).join('\n'), /본문\(body\)에 한국어가 있다/);
  const dash = SRC.replace(`'Save': '저장'`, `'Save': '저 — 장'`);
  assert.notEqual(dash, SRC);
  assert.match(problems(dash, BODY).join('\n'), /줄표나 가운뎃점/);
});

test('t(): 영어 화면은 원문 그대로, 한국어 화면은 사전의 글을 쓰고 {이름} 을 채우며, 사전에 없는 글은 원문을 쓰고 한 번만 알린다', () => {
  const en = loadLang(LANG, 'en');
  assert.equal(en.t('Include corrections'), 'Include corrections');
  assert.equal(en.t('Row {row}, {column}', { row: 3, column: 'Price' }), 'Row 3, Price');
  assert.equal(en.t('Not in the dictionary'), 'Not in the dictionary');
  assert.deepEqual(en.warnings, [], '영어 화면은 알리지 않는다');
  const ko = loadLang(LANG, 'ko');
  assert.equal(ko.t('Include corrections'), '첨삭 넣기');
  assert.equal(ko.t('{n} open corrections', { n: 4 }), '열린 첨삭 4개');
  assert.equal(ko.t('What should change here?'), '여기서 무엇을 바꿀까요?');
  // 값 안의 {이름} 은 다시 채우지 않는다
  assert.equal(ko.t('Row {row}, {column}', { row: '{column}', column: 'x' }), '{column}행, x');
  assert.equal(ko.t('Not in the dictionary {n}', { n: 1 }), 'Not in the dictionary 1');
  ko.t('Not in the dictionary {n}', { n: 2 });
  assert.equal(ko.warnings.length, 1, '없는 글은 한 번만 알린다');
});

test('한국어 사전의 말: 소리만 옮긴 기술어와 "판", "단추", "자리" 를 쓰지 않는다(WRITING 원칙)', () => {
  const { KO } = loadLang(LANG, 'ko');
  const words = Object.values(KO).join('\n');
  assert.doesNotMatch(words, /단추|좌표|폴백|트리거|필터|소트|레이아웃|칼럼|컬럼|로우|셀렉트|다운로드|업로드|(?<![가-힣])판(?![가-힣])|자리/);
  // 받침 없는 말 뒤의 조사: "페이지을", "페이지으로", "페이지이나" 같은 것이 없다
  assert.doesNotMatch(words, /페이지(을|으로|이나|이)\b/);
});
