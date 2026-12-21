// PNG 그림 화면(ui/index.html)의 한국어 사전(KO). 화면 글은 영어로 적고 t() 로 감싸며, 호스트가 capabilities 의 language 로 'ko' 를
// 알리면 KO 의 한국어를 보인다(plugin-guide 3.7절, 4.4절). 여기서는 화면 파일을 글로 읽어 t() 의 글과 화면 파일에 적힌 글이 빠짐없이
// KO 에 있는지, 쓰이지 않는 것은 없는지, {이름} 이 같은지, 한국어가 사전 밖으로 새지 않는지 본다. 화면을 실제로 한국어로 돌리는 것은
// src/screen.test.ts 가 본다. lexer 는 tests/e2e/host-lang.test.ts 의 것을 이 화면에 맞게 줄인 것이다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.resolve(here, '../ui/index.html'), 'utf8');
const SCRIPT = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
const HANGUL = /[ㄱ-ㆎ가-힣]/;
const BEGIN = '// ---- screen language ----';
const END = '// ---- screen language end ----';

/** 사전 밖에 있어도 되는 한국어 글. 글자 그대로(따옴표 포함)와 까닭이다. */
const ALLOWED = new Map<string, string>([
  ["'$올린조각'", '조작의 임시 이름(as). 호스트에게 보내는 이름이고 사람에게 보이지 않는다'],
  ["'$새조각'", '조작의 임시 이름(as)'],
  ["'$고른곳'", '조작의 임시 이름(as)'],
]);

// ---- 스크립트를 글로 읽는 작은 lexer. 문자열, 템플릿 문자열(안의 식 포함), 주석, 정규식을 가른다 ----
type Token = { kind: 'string' | 'template' | 'comment' | 'regex'; start: number; end: number; exprs: Array<{ start: number; end: number }> };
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
        out.push({ kind: 'comment', start: i, end, exprs: [] });
        i = end;
        continue;
      }
      if (c === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2) + 2;
        out.push({ kind: 'comment', start: i, end, exprs: [] });
        i = end;
        continue;
      }
      if (c === "'" || c === '"') {
        const start = i;
        for (i += 1; src[i] !== c; i += 1) if (src[i] === '\\') i += 1;
        i += 1;
        out.push({ kind: 'string', start, end: i, exprs: [] });
        prev = 'lit';
        continue;
      }
      if (c === '`') {
        const start = i;
        const exprs: Token['exprs'] = [];
        i += 1;
        while (src[i] !== '`') {
          if (src[i] === '\\') i += 2;
          else if (src[i] === '$' && src[i + 1] === '{') {
            const es = i;
            i += 2;
            scan(true);
            exprs.push({ start: es, end: i });
          } else i += 1;
        }
        i += 1;
        out.push({ kind: 'template', start, end: i, exprs });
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
          out.push({ kind: 'regex', start, end: i, exprs: [] });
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

/** 템플릿 문자열의 글 부분(식은 뺀다). */
const ownText = (src: string, tk: Token) => {
  if (tk.kind !== 'template') return src.slice(tk.start, tk.end);
  let s = '';
  let p = tk.start;
  for (const e of tk.exprs) {
    s += src.slice(p, e.start);
    p = e.end;
  }
  return s + src.slice(p, tk.end);
};

/** 그 위치가 주석, 문자열, 정규식, 템플릿의 글 부분(식 밖) 안인가. */
const inText = (tokens: Token[], pos: number) => tokens.some((tk) => tk.start <= pos && pos < tk.end && (tk.kind !== 'template' || !tk.exprs.some((e) => e.start <= pos && pos < e.end)));

/** 스크립트를 읽어 t() 의 글(쓰인 수), 글자 그대로가 아닌 t() 의 첫 인자, 사전 밖의 한국어 글을 모은다. */
function scanScript(src: string) {
  const tokens = lex(src);
  const block = [src.indexOf(BEGIN), src.indexOf(END)];
  // the mark pen (packages/mark-pen) has its own Korean text (MP_KO). Its own test checks it
  const pen = [src.indexOf('// mark-pen:begin'), src.indexOf('// mark-pen:end')];
  const inPen = (pos: number) => pen[0] < pos && pos < pen[1];
  const keys = new Map<string, number>();
  const nonLiteral: string[] = [];
  const bare: string[] = [];
  for (const m of src.matchAll(/(?<![\w$.])t\(/g)) {
    if (/function\s+$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue;
    if (inText(tokens, m.index)) continue;
    if ((block[0] < m.index && m.index < block[1]) || inPen(m.index)) continue;
    // 첫 인자는 문자열 하나뿐이어야 KO 와 맞춰 볼 수 있다(뒤에 , 나 ) 가 바로 온다)
    const lit = /^\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*[,)]/.exec(src.slice(m.index + m[0].length));
    if (!lit) { nonLiteral.push(src.slice(m.index, m.index + 50)); continue; }
    const key = new Function(`return ${lit[1]}`)() as string;
    keys.set(key, (keys.get(key) ?? 0) + 1);
  }
  for (const tk of tokens) {
    if (tk.kind !== 'string' && tk.kind !== 'template') continue;
    if ((block[0] < tk.start && tk.start < block[1]) || inPen(tk.start)) continue;
    if (!HANGUL.test(ownText(src, tk))) continue;
    const raw = src.slice(tk.start, tk.end);
    if (!ALLOWED.has(raw)) bare.push(raw);
  }
  return { keys, nonLiteral, bare };
}

/** 화면 파일에 적힌 글(제목, body 의 글 노드, title, aria-label, placeholder). style 과 script 는 보지 않는다. */
function markupTexts(src: string): string[] {
  const out = new Set<string>();
  const title = /<title>([^<]*)<\/title>/.exec(src);
  if (title && title[1].trim()) out.add(title[1].trim());
  const body = src.slice(src.indexOf('<body>')).replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  for (const m of body.matchAll(/>([^<]+)</g)) if (m[1].trim()) out.add(m[1].trim());
  for (const m of body.matchAll(/\s(?:title|aria-label|placeholder)="([^"]*)"/g)) if (m[1].trim()) out.add(m[1].trim());
  return [...out];
}

/** 사전 칸만 떼어 돌린다. 한국어로 바꾸는 함수도 함께 돌려준다. */
function loadBlock(src: string) {
  const a = src.indexOf(BEGIN);
  const b = src.indexOf(END);
  assert.ok(a >= 0 && b > a, '사전 칸의 표시 둘이 있다');
  const code = `${src.slice(a, b)}\n;({ KO, t, ko, setLang: (v) => { lang = v; } })`;
  return vm.runInNewContext(code, {}) as { KO: Record<string, string>; t: (s: string, v?: Record<string, unknown>) => string; ko: (s: string) => string; setLang: (v: string) => void };
}

const placeholders = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();

test('화면 사전: t() 의 글과 화면 파일의 글이 모두 KO 에 있고, 쓰이지 않는 것이 없으며, {이름} 이 같고, 한국어가 사전 밖으로 새지 않는다', () => {
  const { KO } = loadBlock(SCRIPT);
  const { keys, nonLiteral, bare } = scanScript(SCRIPT);
  const marks = markupTexts(html);
  assert.ok(keys.size > 100, `t() 의 글을 찾았다(${keys.size})`);
  assert.deepEqual(nonLiteral, [], 't() 의 첫 인자는 글자 그대로의 문자열이다');
  assert.deepEqual([...keys.keys()].filter((k) => !Object.prototype.hasOwnProperty.call(KO, k)), [], 't() 의 글이 모두 KO 에 있다');
  assert.deepEqual(marks.filter((k) => !Object.prototype.hasOwnProperty.call(KO, k)), [], '화면 파일의 글이 모두 KO 에 있다');
  const used = new Set([...keys.keys(), ...marks]);
  assert.deepEqual(Object.keys(KO).filter((k) => !used.has(k)), [], '쓰이지 않는 KO 가 없다');
  assert.deepEqual(Object.entries(KO).filter(([k, v]) => placeholders(k).join() !== placeholders(v).join()).map(([k]) => k), [], '{이름} 이 영어와 한국어에서 같다');
  assert.deepEqual(Object.entries(KO).filter(([, v]) => typeof v !== 'string' || !v.trim() || !HANGUL.test(v)).map(([k]) => k), [], '한국어 글이 비지 않았고 한글이 있다');
  assert.deepEqual(Object.keys(KO).filter((k) => HANGUL.test(k) || !k.trim()), [], '열쇠는 영어 글이다');
  assert.deepEqual(bare, [], '사전 밖의 스크립트 글에 한국어가 없다(영어 화면에 한국어가 새지 않는다)');
});

test('화면 사전의 한국어: 줄표와 가운뎃점, 쓰지 않기로 한 말이 없다', () => {
  const { KO } = loadBlock(SCRIPT);
  const bad = Object.entries(KO).filter(([, v]) => /[—·]|단추|정본|좌표|(?<!가장)자리|실측|경합|세다|셉니다|세어|센다/.test(v));
  assert.deepEqual(bad, []);
});

test('t(): 고른 언어가 ko 일 때만 한국어이고, {이름} 을 한 번만 채우며, 없는 글은 영어 그대로다', () => {
  const { t, ko, setLang } = loadBlock(SCRIPT);
  assert.equal(t('Send to AI'), 'Send to AI');
  assert.equal(t('Piece {id}', { id: 'pc1' }), 'Piece pc1');
  setLang('ko');
  assert.equal(t('Send to AI'), 'AI 에게 보내기');
  assert.equal(t('Piece {id}', { id: 'pc1' }), '조각 pc1');
  // 채운 값 안의 {이름} 은 다시 채우지 않는다(사람이 적은 말에 중괄호가 있어도 그대로)
  assert.equal(t('message "{said}"', { said: '{id} 그대로' }), '말 "{id} 그대로"');
  assert.equal(t('No such text {x}', { x: 1 }), 'No such text 1');
  assert.equal(ko('PNG Image'), 'PNG 그림');
  // 개수: 한국어는 하나든 여럿이든 같은 꼴이다
  assert.equal(t('{n} {thing}', { n: '1', thing: t('piece') }), '조각 1개');
  assert.equal(t('{n} {thing}s', { n: '3', thing: t('piece') }), '조각 3개');
  setLang('en');
  assert.equal(t('{n} {thing}s', { n: '3', thing: t('piece') }), '3 pieces');
  setLang('fr');
  assert.equal(t('Send to AI'), 'Send to AI', '다른 값이면 영어다');
});
