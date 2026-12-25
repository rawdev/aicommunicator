// 호스트 화면의 언어(rawdev 2026-11-25 "언어 선택 기능을 두자. 현재는 영어/한국어 2개를 지원하자"). 화면 글이 빠짐없이 t() 를 지나고 영어
// 사전에 있는지, 설정 파일과 GET/POST /api/settings, 플러그인 화면에 주는 capabilities 의 language, AI 가 읽는 기본 저장소의 label, 영어
// 화면이 영어로 그리는지를 본다. 시험은 이 컴퓨터의 언어와 상관없이 돈다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, LanguageSetting, openStorage, readLanguage, resolveLanguage, systemLanguage, writeLanguage } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';
import { englishDictionary, hostLang } from './host-lang.ts';

const DIR = new URL('../../packages/host-ui/src/', import.meta.url);
const HOST = fs.readFileSync(new URL('host.js', DIR), 'utf8');
const HTML = fs.readFileSync(new URL('index.html', DIR), 'utf8');
const HANGUL = /[ㄱ-ㆎ가-힣]/;

/**
 * t() 를 지나지 않아도 되는 한국어 글. 글자 그대로(따옴표 포함)와 까닭이다. 한국어 화면에서만 쓰이거나 사람에게 보이는 글이 아니다.
 */
const ALLOWED = new Map<string, string>([
  ["'기본'", '옛 코어의 기본 저장소 이름(LEGACY_DEFAULT_STORAGE). 이름이 기본 저장소인지 가리는 데만 쓰고 화면에는 storageLabel 이 "로컬" 이나 t(\'기본\') 으로 보인다'],
  ["'를'", '한국어 목적격 조사. 한국어 화면에서만 호출 이름에 붙인다(noticeView)'],
  ["'을'", '한국어 목적격 조사. 한국어 화면에서만 호출 이름에 붙인다(noticeView)'],
  ["'한국어'", '언어 고르는 칸의 이름. 어느 언어 화면에서든 그 언어로 쓴 이름을 보인다'],
]);

// ---- host.js 를 글로 읽는 작은 lexer. 문자열, 템플릿 문자열(안의 식 포함), 주석, 정규식을 가른다 ----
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

/** host.js 를 읽어 t() 와 tIn() 의 열쇠(쓰인 곳 포함), 그리고 t() 밖의 한국어 글을 모은다. */
function scanHost(src: string) {
  const keys = new Map<string, number>(); // 열쇠 -> 쓰인 수
  const bare: string[] = [];
  const nonLiteral: string[] = [];
  const tokens = lex(src);
  const comments = tokens.filter((tk) => tk.kind === 'comment');
  // t() 와 tIn() 을 만드는 칸(화면의 언어) 안의 부름은 열쇠가 아니다
  const own = [src.indexOf('// ---- 화면의 언어 ----'), src.indexOf('// ---- 화면의 언어 끝 ----')];
  for (const m of src.matchAll(/(?<![\w$.])(t|tIn)\(/g)) {
    if (/function\s+$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue;
    if (comments.some((c) => c.start <= m.index && m.index < c.end)) continue;
    if (own[0] >= 0 && own[0] < m.index && m.index < own[1]) continue;
    // 첫 인자(tIn 은 둘째 인자)가 글자 그대로의 문자열이어야 사전과 맞춰 볼 수 있다
    const rest = src.slice(m.index + m[0].length);
    const re = m[1] === 't' ? /^\s*('(?:[^'\\]|\\.)*')/ : /^\s*('(?:[^'\\]|\\.)*')\s*,\s*('(?:[^'\\]|\\.)*')/;
    const lit = re.exec(rest);
    if (!lit) {
      nonLiteral.push(rest.slice(0, 40));
      continue;
    }
    const value = (s: string) => new Function(`return ${s}`)() as string;
    const key = m[1] === 't' ? value(lit[1]) : `${value(lit[1])}|${value(lit[2])}`;
    keys.set(key, (keys.get(key) ?? 0) + 1);
    // tIn 은 영어 사전에 문맥 없는 원문도 있어야 한다(문맥 열쇠가 없을 때 쓴다)
    if (m[1] === 'tIn') keys.set(value(lit[2]), (keys.get(value(lit[2])) ?? 0) + 1);
  }
  for (const tk of tokens) {
    if (tk.kind !== 'string' && tk.kind !== 'template') continue;
    if (!HANGUL.test(ownText(src, tk))) continue;
    const before = src.slice(Math.max(0, tk.start - 30), tk.start);
    if (/(?<![\w$.])t\(\s*$/.test(before) || /(?<![\w$.])tIn\(\s*'[^']*',\s*$/.test(before)) continue;
    bare.push(src.slice(tk.start, tk.end));
  }
  return { keys, bare, nonLiteral };
}

/** index.html 의 고정 글 가운데 한국어(글 노드, title, aria-label, placeholder, alt). style 과 script 는 보지 않는다. */
function scanHtml(html: string): string[] {
  const body = html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const out = new Set<string>();
  for (const m of body.matchAll(/>([^<]+)</g)) if (HANGUL.test(m[1])) out.add(m[1].trim());
  for (const m of body.matchAll(/\s(?:title|aria-label|placeholder|alt)="([^"]*)"/g)) if (HANGUL.test(m[1])) out.add(m[1].trim());
  return [...out];
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** 사전이 빠짐없는지. 문제를 글로 돌려준다(빈 목록이면 통과). */
function dictionaryProblems(src: string, html: string, dict: Record<string, string>): string[] {
  const problems: string[] = [];
  const { keys, bare, nonLiteral } = scanHost(src);
  for (const b of bare) if (!ALLOWED.has(b)) problems.push(`t() 를 지나지 않은 한국어 글: ${b}`);
  for (const n of nonLiteral) problems.push(`t() 의 첫 인자가 글자 그대로의 문자열이 아니다: ${n}`);
  const htmlTexts = scanHtml(html);
  for (const k of keys.keys()) if (!Object.prototype.hasOwnProperty.call(dict, k) && !k.includes('|')) problems.push(`사전에 없는 열쇠: ${JSON.stringify(k)}`);
  for (const k of htmlTexts) if (!Object.prototype.hasOwnProperty.call(dict, k)) problems.push(`index.html 의 글이 사전에 없다: ${JSON.stringify(k)}`);
  const used = new Set([...keys.keys(), ...htmlTexts]);
  for (const [k, v] of Object.entries(dict)) {
    if (!used.has(k)) problems.push(`쓰이지 않는 사전 열쇠: ${JSON.stringify(k)}`);
    if (typeof v !== 'string' || v.trim() === '') problems.push(`영어 글이 비었다: ${JSON.stringify(k)}`);
    else if (HANGUL.test(v)) problems.push(`영어 글에 한국어가 있다: ${JSON.stringify(k)}`);
    const source = k.includes('|') ? k.slice(k.indexOf('|') + 1) : k;
    if (JSON.stringify(placeholders(source)) !== JSON.stringify(placeholders(String(v)))) problems.push(`{이름} 자리가 다르다: ${JSON.stringify(k)}`);
  }
  return problems;
}

test('사전: host.js 의 한국어 글은 모두 t() 를 지나고, t() 의 열쇠와 index.html 의 고정 글은 모두 영어 사전에 있으며, 쓰이지 않는 열쇠와 {이름} 자리가 다른 글이 없다', () => {
  const dict = englishDictionary();
  assert.deepEqual(dictionaryProblems(HOST, HTML, dict), []);
  const { keys, bare } = scanHost(HOST);
  assert.ok(keys.size > 500, `t() 의 열쇠를 찾는다(${keys.size})`);
  assert.ok(scanHtml(HTML).length > 20, 'index.html 의 고정 글을 찾는다');
  assert.deepEqual([...new Set(bare)].sort(), [...ALLOWED.keys()].sort(), '허용 목록은 실제로 쓰이는 것만 둔다');
  // 지역 이름 t 는 화면 글의 t() 를 가린다(그 안의 t('...') 가 TypeError 가 된다). host.js 에서는 다른 이름을 쓴다
  const shadow = /\b(?:const|let|var)\s+t\b|\(\s*t\s*\)\s*=>|\(\s*t\s*,|,\s*t\s*\)\s*=>|function\s+\w+\s*\(\s*t\s*[,)]/g;
  assert.deepEqual([...HOST.matchAll(shadow)].map((m) => m[0]), [], 'host.js 에 t 라는 지역 이름이 없다');
});

test('사전 검사가 실제로 잡는다: 열쇠를 빼거나, 맨 한국어 글을 더하거나, {이름} 을 틀리거나, 영어에 한국어를 남기면 실패한다', () => {
  const dict = englishDictionary();
  const { '저장하는 중입니다': _gone, ...without } = dict;
  assert.match(dictionaryProblems(HOST, HTML, without).join('\n'), /사전에 없는 열쇠: "저장하는 중입니다"/);
  assert.match(dictionaryProblems(`${HOST}\nsetStatus('새로 넣은 글');`, HTML, dict).join('\n'), /t\(\) 를 지나지 않은 한국어 글: '새로 넣은 글'/);
  assert.match(dictionaryProblems(`${HOST}\nsetStatus(\`새 글 \${x}\`);`, HTML, dict).join('\n'), /t\(\) 를 지나지 않은 한국어 글/);
  assert.match(dictionaryProblems(HOST, HTML, { ...dict, '코어가 {status} 로 답했습니다': 'The core answered {code}' }).join('\n'), /\{이름\} 자리가 다르다/);
  assert.match(dictionaryProblems(HOST, HTML, { ...dict, '저장': '저장' }).join('\n'), /영어 글에 한국어가 있다: "저장"/);
  assert.match(dictionaryProblems(HOST, HTML, { ...dict, '쓰지 않는 글': 'unused' }).join('\n'), /쓰이지 않는 사전 열쇠/);
  assert.match(dictionaryProblems(HOST, HTML.replace('<h2 id="pluginTitle">플러그인</h2>', '<h2 id="pluginTitle">새 제목</h2>'), dict).join('\n'), /index\.html 의 글이 사전에 없다: "새 제목"/);
});

test('t(): 한국어는 원문 그대로 {이름} 만 채우고, 영어는 사전의 글을 쓰며 없으면 원문을 쓰고 한 번만 알린다. tIn 은 문맥 열쇠를 먼저 본다', () => {
  const ko = hostLang('ko');
  assert.equal(ko.t('코어가 {status} 로 답했습니다', { status: 503 }), '코어가 503 로 답했습니다');
  assert.equal(ko.t('결과물 칸(artifact)의 모양이 맞지 않습니다. { id, keys } 로 보냅니다'), '결과물 칸(artifact)의 모양이 맞지 않습니다. { id, keys } 로 보냅니다');
  // 템플릿 문자열의 ${x} 처럼 값을 String 으로 넣고, 값 안의 {이름} 은 다시 채우지 않는다
  assert.equal(ko.t('{a}/{b}', { a: undefined, b: '{a}' }), 'undefined/{a}');
  // 커서의 [가져오기] 는 [강제로 가져오기] 로 바뀌어 두 뜻이 아니게 되었다(032 47절 6-1번). 두 뜻인 [지우기] 로 본다
  assert.equal(ko.tIn('screen', '지우기'), '지우기');
  assert.equal(ko.dateLocale(), 'ko-KR');
  const en = hostLang('en');
  assert.equal(en.t('코어가 {status} 로 답했습니다', { status: 503 }), 'The core answered 503');
  assert.equal(en.tIn('screen', '지우기'), 'Remove');
  assert.equal(en.t('지우기'), 'Delete');
  assert.equal(en.t('사전에 없는 글 {n}', { n: 1 }), '사전에 없는 글 1');
  en.t('사전에 없는 글 {n}', { n: 2 });
  assert.equal(en.warnings.length, 1, '없는 글은 한 번만 알린다');
  assert.equal(en.dateLocale(), 'en-US');
  assert.deepEqual({ ...en.LANGUAGE_NAMES }, { ko: '한국어', en: 'English' });
});

test('영어 화면: 알림 칸, 저장소 이름, 날짜, 시간 글이 영어로 그려진다. 한국어 화면은 지금 그대로다', () => {
  type FakeNode = { tag: string; props: Record<string, unknown>; children: Array<FakeNode | string> };
  const fakeH = (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): FakeNode => ({
    tag,
    props: props ?? {},
    children: (children.flat(Infinity) as unknown[]).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'object' ? (c as FakeNode) : String(c))),
  });
  const fakeButton = (label: string, onClick: () => void, cls = 'btn', extra: Record<string, unknown> = {}) => fakeH('button', { type: 'button', class: cls, on: { click: onClick }, ...extra }, label);
  const text = (n: FakeNode | string): string => (typeof n === 'string' ? n : n.children.map(text).join(''));
  const slice = (from: string, to: string) => {
    const a = HOST.indexOf(from);
    const b = HOST.indexOf(to, a);
    assert.ok(a > 0 && b > a, `host.js 에서 ${from} 을 찾는다`);
    return HOST.slice(a, b);
  };
  const code = [
    slice('// ---- 등록 사이트의 알림(036 18절) ----', '// ---- 등록 사이트의 알림: 그리는 함수 끝 ----'),
    slice('const KIND_TEXT = ', 'const PROVIDERS = '),
    slice('function spanText(ms) {', '/** 여러 AI 의 것 가운데 가장 나중의 것. */'),
    slice('/** 작업을 마지막으로 고친 때.', 'function workListView() {'),
  ].join('\n');
  const render = (language: 'ko' | 'en') => {
    const l = hostLang(language);
    // 새 코어의 기본 저장소는 Default 이고 옛 코어는 "기본" 이다(999 4.2절). 둘 다 화면의 언어로 보인다
    const storages = [{ name: 'Default', kind: 'sqlite', isDefault: true }, { name: '회사', kind: 'postgres', isDefault: false }];
    const env = vm.createContext({ ...l, lang: language, h: fakeH, button: fakeButton, storageList: storages, homeStorages: () => storages });
    vm.runInContext(`${code}\nthis.api = { advisoryQuestionView, storageLabel, storageLabelOf, KIND_TEXT, spanText, workWhen, storageTestText, syncServiceName };`, env);
    const api = (env as unknown as { api: Record<string, (...a: unknown[]) => any> }).api;
    const advisory = { id: 'rawdev.tree', version: '0.1.3', title: 'Tree', pending: { serial: 2, state: 'removed', level: 'emergency', reason: 'reason text' }, askSerial: 2, question: true, blocked: true };
    return {
      warnings: l.warnings,
      advisory: text(api.advisoryQuestionView(advisory, () => undefined, false)),
      local: api.storageLabelOf('Default'),
      oldLocal: api.storageLabel({ name: '기본', kind: 'sqlite', isDefault: true }),
      pgDefault: [api.storageLabel({ name: 'Default', kind: 'postgres', isDefault: true }), api.storageLabel({ name: '기본', kind: 'postgres', isDefault: true })],
      // 기본 저장소가 아닌 저장소의 이름이 Default 이면(옛 코어에서 사람이 붙인 이름) 그대로 보인다
      namedDefault: api.storageLabel({ name: 'Default', kind: 'sqlite', isDefault: false }),
      tested: [api.storageTestText({ ok: true, result: 'connected', place: 'postgres @ db.test/aic', summary: 'Connected (postgres @ db.test/aic)' }), api.storageTestText({ ok: true, result: 'folder_exists', summary: 'The folder exists' }), api.storageTestText({ ok: true, summary: 'Old core text' })],
      sync: [api.syncServiceName('Google Drive'), api.syncServiceName('OneDrive')],
      other: api.storageLabelOf('회사'),
      kind: api.KIND_TEXT().postgres,
      span: api.spanText(65_000),
      when: api.workWhen('2001-02-03T04:05:06Z'),
    };
  };
  const en = render('en');
  assert.match(en.advisory, /^Emergency warning: Tree \(rawdev\.tree 0\.1\.3\)/);
  assert.match(en.advisory, /\[Delete\]: moves the plugin folder/);
  assert.match(en.advisory, /Keep using/);
  assert.doesNotMatch(en.advisory, HANGUL, '영어 화면의 알림 칸에 한국어가 없다');
  assert.equal(en.local, 'Local');
  assert.equal(en.oldLocal, 'Local');
  assert.deepEqual(en.pgDefault, ['Default', 'Default']);
  assert.equal(en.namedDefault, 'Default');
  assert.deepEqual(en.tested, ['Connected (postgres @ db.test/aic)', 'The folder exists', 'Old core text']);
  assert.deepEqual(en.sync, ['Google Drive', 'OneDrive']);
  assert.equal(en.other, '회사', '사람이 붙인 저장소 이름은 그대로다');
  assert.equal(en.kind, 'Internet database');
  assert.equal(en.span, '1 min 5 s');
  assert.match(en.when, /^2\/3\/2001$|^2\/2\/2001$/);
  assert.deepEqual(en.warnings, []);

  const ko = render('ko');
  assert.match(ko.advisory, /^긴급 경고: Tree \(rawdev\.tree 0\.1\.3\)/);
  assert.equal(ko.local, '로컬');
  assert.equal(ko.oldLocal, '로컬');
  assert.deepEqual(ko.pgDefault, ['기본', '기본'], '기본 저장소가 PostgreSQL 이면 새 이름(Default)도 옛 이름도 "기본" 으로 보인다');
  assert.equal(ko.namedDefault, 'Default');
  assert.deepEqual(ko.tested, ['접속했습니다(postgres @ db.test/aic)', '폴더가 있습니다', 'Old core text'], '모르는 결과(옛 코어)는 코어의 글이다');
  assert.deepEqual(ko.sync, ['구글 드라이브', 'OneDrive']);
  assert.deepEqual(ko.warnings, []);
  assert.equal(ko.span, '1분 5초');
  assert.match(ko.when, /^2001년 2월 [23]일$/);
});

// ---- 코어의 영어 글 대신 화면이 만드는 글(999 4.2절, rawdev 2026-11-30) ----

/** host.js 의 조각을 그 언어로 돌린다. 저장소 이름은 storageLabelOf 가 쓰는 목록에서 찾는다. */
function coreTextApi(language: 'ko' | 'en') {
  const slice = (from: string, to: string) => {
    const a = HOST.indexOf(from);
    const b = HOST.indexOf(to, a);
    assert.ok(a > 0 && b > a, `host.js 에서 ${from} 을 찾는다`);
    return HOST.slice(a, b);
  };
  const code = [
    slice('function refusalText(res) {', '/**\n * 목록의 [지우기]'),
    slice('// ---- 코어가 쓰는 변경 요약과 상태 글', '// ---- 사람의 되돌리기와 다시 하기'),
    slice('/** 메모의 보이는 글(코어의 display 와 같은 것)', 'function editor('),
    slice('function storageLabel(s) {', 'const PROVIDERS = '),
  ].join('\n');
  const l = hostLang(language);
  const storages = [{ name: 'Default', kind: 'sqlite', isDefault: true }, { name: '회사', kind: 'postgres', isDefault: false }];
  const env = vm.createContext({ ...l, lang: language, storageList: storages, homeStorages: () => storages });
  vm.runInContext(`${code}\nthis.api = { refusalText, storageErrorText, storageNoteTexts, coreFailText, revisionText, localChanges, switchOutcomeText, localMemos, STORAGE_REFUSALS, TRANSFER_REFUSALS };`, env);
  type Fn = (...a: any[]) => any;
  const api = (env as unknown as { api: Record<'refusalText' | 'storageErrorText' | 'storageNoteTexts' | 'coreFailText' | 'revisionText' | 'localChanges' | 'switchOutcomeText' | 'localMemos' | 'STORAGE_REFUSALS' | 'TRANSFER_REFUSALS', Fn> }).api;
  return { ...api, warnings: l.warnings };
}

test('코어의 거절: 저장소, 폴더, 내보내기와 가져오기의 reason 은 화면의 언어로 보이고, 모르는 reason 이면 코어의 글이다. 코어가 내는 reason 은 모두 화면에 있다', () => {
  const ko = coreTextApi('ko');
  const en = coreTextApi('en');
  const cases: Array<[Record<string, unknown>, string, string]> = [
    [{ reason: 'name_taken', details: { name: '회사' }, summary: 'Storage name "회사" already exists. Please enter another name' }, '저장소 이름 "회사" 은 이미 있습니다. 다른 이름을 적어 주세요', 'Storage name "회사" already exists. Please enter another name'],
    [{ reason: 'connect_failed', details: { place: 'postgres @ db.test/aic', message: 'ECONNREFUSED' } }, '접속하지 못했습니다(postgres @ db.test/aic): ECONNREFUSED', 'Could not connect (postgres @ db.test/aic): ECONNREFUSED'],
    [{ reason: 'default_folder' }, '이 폴더는 기본 저장소입니다. 목록에서 "로컬" 을 고르세요', 'This folder is the default storage. Choose "Local" in the list'],
    [{ reason: 'appdata_folder', details: { folder: 'C:\\Users\\me\\AppData\\Local\\works' } }, '폴더 C:\\Users\\me\\AppData\\Local\\works 은 AppData 아래에 있어 쓸 수 없습니다', 'Folder C:\\Users\\me\\AppData\\Local\\works is under AppData, so it cannot be used. Apps installed from the Microsoft Store (such as Claude Desktop) can keep a separate copy of it. Choose a folder outside AppData'],
    [{ reason: 'has_documents', details: { name: 'Default', documents: 3 } }, '저장소 "로컬" 에 작업이 3개 있습니다', 'Storage "Local" has works: 3'],
    [{ reason: 'reopen_failed', details: { message: 'The folder does not exist. It was deleted or moved', why: 'folder_gone' } }, '다시 열지 못했습니다: 폴더가 없습니다. 지워졌거나 옮겨졌습니다', 'Could not open it again: The folder does not exist. It was deleted or moved'],
    [{ reason: 'folder_slow', details: { folder: 'D:\\', seconds: 3 } }, 'D:\\ 이 3초 안에 답하지 않았습니다', 'Folder D:\\ did not answer within 3 seconds'],
    [{ reason: 'schema_newer', details: { version: 9, want: 7 } }, '파일의 스키마 버전(9)이 이 저장소(7)보다 높습니다', 'The schema version of the file (9) is higher than this storage (7)'],
    [{ reason: 'zip_damaged', summary: 'The CRC of work.sqlite does not match. The file is damaged' }, 'zip 파일을 읽지 못했습니다', 'Could not read the zip file'],
    [{ reason: 'upload_too_large', details: { limitMb: 1024 } }, '파일이 한도(1024MB)를 넘습니다', 'The file is over the limit (1024MB)'],
    [{ reason: 'some_new_reason', summary: 'English core text', error: 'INVALID_INPUT' }, 'English core text', 'English core text'],
    [{ error: 'INVALID_INPUT' }, 'INVALID_INPUT', 'INVALID_INPUT'],
  ];
  for (const [res, k, e] of cases) {
    assert.ok(ko.refusalText(res).includes(k), `${JSON.stringify(res)} -> ${ko.refusalText(res)}`);
    assert.ok(en.refusalText(res).includes(e), `${JSON.stringify(res)} -> ${en.refusalText(res)}`);
  }
  assert.equal(ko.coreFailText(null, { status: 502 }), '코어가 502 로 답했습니다');
  assert.equal(ko.coreFailText({ ok: false, reason: 'no_works', summary: 'The file has no works' }, { status: 200 }), '파일에 작업이 없습니다');
  assert.equal(en.coreFailText({ ok: false, reason: 'no_works', summary: 'The file has no works' }, { status: 200 }), 'The file has no works');
  // 열지 못한 저장소의 까닭
  assert.equal(ko.storageErrorText({ errorReason: 'dsn_not_saved', error: 'The connection address is not in the secrets file' }), '접속 주소가 비밀 파일에 없습니다. 전체 설정의 저장소 화면에서 다시 넣으세요');
  assert.equal(ko.storageErrorText({ error: 'connect ECONNREFUSED 127.0.0.1:5432' }), 'connect ECONNREFUSED 127.0.0.1:5432', '드라이버의 글은 그대로다');
  assert.equal(ko.storageErrorText({ error: null }), '까닭 모름');
  // 저장소의 알림은 종류와 값으로 만들고, 옛 코어(noteItems 없음)와 모르는 종류는 코어의 글이다
  const notes = { notes: ['Could not download plugin a.b 1.0.0, so its screens cannot be used', 'Restarting the core to use the downloaded plugins', 'new note'], noteItems: [{ kind: 'plugin_unavailable', plugin: 'a.b', version: '1.0.0' }, { kind: 'restarting' }, { kind: 'future' }] };
  assert.deepEqual(ko.storageNoteTexts(notes), ['플러그인 a.b 1.0.0 을 받지 못해 그 화면을 쓸 수 없습니다', '받은 플러그인을 쓰려고 코어를 다시 켭니다', 'new note']);
  assert.deepEqual(en.storageNoteTexts(notes), ['Could not download plugin a.b 1.0.0, so its screens cannot be used', 'Restarting the core to use the downloaded plugins', 'new note']);
  assert.deepEqual(ko.storageNoteTexts({ notes: ['old core text'] }), ['old core text']);
  // 저절로 받지 않은 플러그인(곳과 명령), 파일로 설치한 것, sha256 이 다른 것(plugin-source-updates 4절)
  const placed = {
    notes: ['a', 'b', 'c'],
    noteItems: [
      { kind: 'plugin_elsewhere', plugin: 'acme.mssql', version: '1.2.0', address: 'http://192.168.0.20:8089', command: 'aic plugin install acme.mssql@1.2.0 --registry http://192.168.0.20:8089' },
      { kind: 'plugin_from_file', plugin: 'rawdev.x', version: '0.1.0', address: 'C:/plugins/x.aicplugin' },
      { kind: 'plugin_sha256_differs', plugin: 'rawdev.y', version: '2.0.0' },
    ],
  };
  assert.deepEqual(ko.storageNoteTexts(placed), [
    '플러그인 acme.mssql 1.2.0 은 이 컴퓨터가 쓰는 등록 사이트가 아닌 곳(http://192.168.0.20:8089)에서 받는 것이라 저절로 받지 않았습니다. 그 곳을 확인한 뒤 이 명령으로 설치하세요: aic plugin install acme.mssql@1.2.0 --registry http://192.168.0.20:8089',
    '플러그인 rawdev.x 0.1.0 버전이 이 컴퓨터에 없습니다. 파일(C:/plugins/x.aicplugin)로 설치했던 것이라 AIC 가 저절로 받을 수 없습니다. 그 화면을 쓰려면 그 묶음 파일을 구해 aic plugin install <파일> 로 설치하세요',
    '이 컴퓨터의 플러그인 rawdev.y 2.0.0 은 저장소에 적힌 묶음과 sha256 이 다릅니다. 만든 사람이 같은 버전을 다시 만들었거나 묶음이 바뀌었습니다. 쓰기 전에 확인하세요',
  ]);
  assert.deepEqual(en.storageNoteTexts(placed), [
    'Plugin acme.mssql 1.2.0 comes from a place other than the registry site this computer uses (http://192.168.0.20:8089), so it was not downloaded automatically. Check that place, then install it with: aic plugin install acme.mssql@1.2.0 --registry http://192.168.0.20:8089',
    'Plugin rawdev.x 0.1.0 is not on this computer. It was installed from a file (C:/plugins/x.aicplugin), so AIC cannot download it. To use its screens, get that package file and install it with aic plugin install <file>',
    'Plugin rawdev.y 2.0.0 on this computer is not the package recorded in the storage (the sha256 differs). The maker may have rebuilt the same version, or the package was changed. Check it before using it',
  ]);
  assert.deepEqual([...ko.warnings, ...en.warnings], [], '영어 사전에 빠진 글이 없다');

  // 코어의 저장소, 폴더, 내보내기와 가져오기가 내는 reason 이 모두 화면에 있다. 새 reason 을 더하면 여기서 잡힌다
  const core = (p: string) => fs.readFileSync(new URL(`../../packages/core/src/${p}`, import.meta.url), 'utf8');
  const reasons = new Set<string>();
  // 거절을 만드는 줄에서 끝의 reason(뒤에 details 가 올 수 있다)
  const thrown = (src: string, cls: string) => {
    for (const line of src.split('\n')) {
      if (!line.includes(`${cls}(`)) continue;
      const m = /,\s*'([a-z][a-z_]+)'(?:,\s*\{[^;]*\})?\)+;?\s*$/.exec(line);
      if (m) reasons.add(m[1]);
    }
  };
  thrown(core('store/storages.ts'), 'StorageRequestError');
  thrown(core('store/transfer.ts'), 'TransferError');
  for (const m of core('store/transfer.ts').matchAll(/'(zip_[a-z_]+)'/g)) reasons.add(m[1]);
  thrown(core('store/folders.ts'), 'FolderListError');
  for (const m of core('host/server.ts').matchAll(/'(upload_too_large|not_listed|storage_closed)'/g)) reasons.add(m[1]);
  assert.ok(reasons.size >= 30, `코어의 reason 을 찾는다(${reasons.size})`);
  const known = new Set([...Object.keys(ko.STORAGE_REFUSALS({})), ...Object.keys(ko.TRANSFER_REFUSALS({})), 'sync_folder']);
  // 작업에 매인 거절(영구 삭제한 작업의 purged 를 작업 하나 내보내기도 낸다)은 refusalText 가 직접 안다. 모르면 코어의 글(summary)이 나온다
  const shown = (r: string) => known.has(r) || ko.refusalText({ reason: r, summary: '__core__' }) !== '__core__';
  assert.deepEqual([...reasons].filter((r) => !shown(r)), [], '화면이 모르는 코어의 reason');
});

test('변경 요약: 코어가 준 about 으로 화면의 언어의 글을 만들고, about 이 없거나 모르는 종류면 저장된 요약(옛 한국어 요약 포함)을 그대로 보인다', () => {
  const ko = coreTextApi('ko');
  const en = coreTextApi('en');
  const rows: Array<Record<string, unknown>> = [
    { revision: 'h5', summary: 'Instance renamed: i2 from "A" to "B"', about: { kind: 'renameInstance', instance: 'i2', from: 'A', title: 'B' } },
    { revision: 'h6', summary: 'Switch: from i1 to i2 (switched by the person, h6)', about: { kind: 'switch', from: 'i1', to: 'i2', mode: 'direct', proposer: 'human', reason: null, pendingHuman: [] } },
    { revision: 'h7', summary: 'Switch: ...', about: { kind: 'switch', from: 'i2', to: 'i1', mode: 'without_ai', proposer: 'human', reason: null, pendingHuman: ['h3'] } },
    { revision: 'h8', summary: 'Undone by the person: Scene added', about: { kind: 'undo', target: 'h4', targetSummary: 'Scene added' } },
    { revision: 'h9', summary: '인스턴스 이름 바꿈: i2 "A" 에서 "B" 로' },
    { revision: 'h10', summary: 'Something new', about: { kind: 'future_kind' } },
    { revision: 'h11', summary: 'Screen removed', about: { kind: 'removeInstance', instance: 'i3', title: 'Plan', closedGenerations: 2 } },
  ];
  assert.deepEqual(rows.map((r) => ko.revisionText(r)), [
    "화면 이름 바꿈: i2 'A' 에서 'B' 로",
    '옮김: i1 에서 i2 로(사람이 옮김, h6)',
    '옮김: i2 에서 i1 로(AI 확인 없이 옮김, h7). AI 가 아직 보지 않은 사람의 변경: h3',
    '사람이 되돌림: Scene added',
    '인스턴스 이름 바꿈: i2 "A" 에서 "B" 로',
    'Something new',
    "화면 지움: i3 'Plan'. 끝나지 않은 결과물 만들기 2개를 닫음",
  ]);
  assert.deepEqual(rows.map((r) => en.revisionText(r)), [
    "Screen renamed: i2 from 'A' to 'B'",
    'Switch: from i1 to i2 (switched by the person, h6)',
    'Switch: from i2 to i1 (switched without AI confirmation, h7). Changes by the person the AI has not seen yet: h3',
    'Undone by the person: Scene added',
    '인스턴스 이름 바꿈: i2 "A" 에서 "B" 로',
    'Something new',
    "Screen removed: i3 'Plan'. Unfinished output generations closed: 2",
  ]);
  // 질문함의 변경은 about 이 없어 바뀐 record 로 만든다(questions.md 5절). 질문과 답의 글은 나오지 않는다
  const change = (record: string, type: string, after: unknown, action = 'add') => ({ record, type, owner: null, action, before: null, after });
  const questions = [
    [change('ask1', 'question', { text: 'SECRET', to: 'person' }), change('ask2', 'question', { text: 'SECRET', to: 'ai' })],
    [change('ans1', 'answer', { question: 'ask1', text: 'SECRET', how: 'screen' })],
    [change('ans2', 'answer', { question: 'ask1', how: 'assumed' }), change('ans3', 'answer', { question: 'ask1', text: 'SECRET', how: 'chat' })],
    [change('ans4', 'answer', { question: 'ask2', text: 'SECRET', how: 'ai' })],
    [change('ask1', 'question', null, 'remove'), change('ans1', 'answer', null, 'remove')],
    [change('ask9', 'question', { text: 'SECRET', to: 'person' }), { ...change('sc1', 'scene', {}), owner: 'i1' }],
  ].map((changes) => ({ summary: 'core text', changes }));
  assert.deepEqual(questions.map((r) => ko.revisionText(r)), ['사람에게 질문 ask1 남김. AI 에게 질문 ask2 남김', '질문 ask1 에 화면에서 답함', '질문 ask1 를 가정대로 하기로 함. 질문 ask1 의 대화창 답을 AI 가 적음', '질문 ask2 에 AI 가 답함', '질문 ask1 지움', 'core text']);
  assert.equal(en.revisionText(questions[1]), 'ask1 was answered on the screen');
  // 플러그인 화면에 주는 readChanges 는 about 이 있는 줄의 summary 만 바꾸고 나머지 칸은 그대로다
  const out = ko.localChanges({ ok: true, latest: 'h11', newChanges: rows.slice(0, 1).concat([{ revision: 'h12', summary: 'plugin text', changes: [] }]), myEarlierPending: [], text: 'AI text' });
  assert.deepEqual(out.newChanges.map((c: { summary: string }) => c.summary), ["화면 이름 바꿈: i2 'A' 에서 'B' 로", 'plugin text']);
  assert.equal(out.newChanges[0].about.kind, 'renameInstance');
  assert.equal(out.text, 'AI text');
  assert.deepEqual(ko.localChanges({ ok: false, summary: 'x' }), { ok: false, summary: 'x' });
  assert.deepEqual([...ko.warnings, ...en.warnings], []);
});

test('옮기기의 상태 줄과 메모의 display: 코어의 outcome 과 메모의 조각으로 화면의 언어의 글을 만든다', () => {
  const ko = coreTextApi('ko');
  const en = coreTextApi('en');
  const held = { ok: true, switched: false, proposal: { id: 'sw3' }, summary: 'English', outcome: { kind: 'held', conflicts: ['c1', 'c2'], replaced: 'sw2' } };
  assert.equal(ko.switchOutcomeText(held), '앞의 제안 sw2 을 닫았습니다. 요청은 처리했고 옮기기는 보류했습니다. 부딪힘 c1, c2 을 푼 뒤 다시 [옮기기] 를 누르세요');
  assert.equal(en.switchOutcomeText(held), 'Closed the earlier proposal sw2. The request was processed and the switch is on hold. Resolve conflicts c1, c2, then press [Switch] again');
  assert.equal(ko.switchOutcomeText({ proposal: { id: 'sw4' }, outcome: { kind: 'closed', status: 'declined' } }), '옮기기 제안 sw4 을 그대로 두기로 닫았습니다');
  assert.equal(en.switchOutcomeText({ proposal: { id: 'sw4' }, outcome: { kind: 'waiting_human', unseen: ['h8'] } }), 'Did not switch because there are AI changes you have not seen yet (h8). Check them on the screen, then press [Switch] again');
  assert.equal(ko.switchOutcomeText({ proposal: { id: 'sw4' }, summary: 'old core text' }), 'old core text', 'outcome 이 없으면(옛 코어) 코어의 글이다');

  const memos = { base: 'h3', memos: [
    { id: 'memo1', deleted: false, text: ['철수 ', { ref: 'n1', text: '영희' }, ' 와 ', { ref: 'n2', text: '민수' }], targets: [{ id: 'n1', deleted: true, type: 'node' }, { id: 'n2', deleted: false }], display: '철수 영희 (deleted node) 와 민수' },
    { id: 'memo2', deleted: true },
  ] };
  assert.equal(ko.localMemos(memos).memos[0].display, '철수 영희(지워진 node) 와 민수');
  assert.equal(en.localMemos(memos).memos[0].display, '철수 영희(deleted node) 와 민수');
  assert.deepEqual(ko.localMemos(memos).memos[1], { id: 'memo2', deleted: true });
  assert.equal(ko.localMemos(memos).base, 'h3');
  assert.deepEqual([...ko.warnings, ...en.warnings], []);
});

// ---- 설정 파일과 언어를 정하는 차례 ----

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-lang-'));

test('설정 파일: 고른 값, 그다음 켠 쪽이 정한 값, 그다음 AIC_LANG, 그다음 이 컴퓨터의 언어 차례다. 다른 칸은 남기고 임시 파일 없이 쓴다', () => {
  const data = tmp();
  try {
    assert.equal(systemLanguage('ko-KR'), 'ko');
    assert.equal(systemLanguage('en-US'), 'en');
    assert.equal(systemLanguage('de-DE'), 'en');
    assert.deepEqual(resolveLanguage({ data, env: undefined, locale: 'ko-KR' }), { language: 'ko', chosen: false });
    assert.deepEqual(resolveLanguage({ data, env: undefined, locale: 'en-GB' }), { language: 'en', chosen: false });
    assert.deepEqual(resolveLanguage({ data, env: 'en', locale: 'ko-KR' }), { language: 'en', chosen: false }, 'AIC_LANG 이 이 컴퓨터의 언어보다 앞선다');
    assert.deepEqual(resolveLanguage({ data, env: 'xx', locale: 'ko-KR' }), { language: 'ko', chosen: false }, '모르는 AIC_LANG 은 건너뛴다');
    assert.deepEqual(resolveLanguage({ data, fallback: 'ko', env: 'en', locale: 'en-US' }), { language: 'ko', chosen: false }, '켠 쪽이 정한 값이 AIC_LANG 보다 앞선다');
    fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ other: 1 }));
    writeLanguage(data, 'en');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8')), { other: 1, language: 'en' });
    assert.deepEqual(fs.readdirSync(data), ['settings.json']);
    assert.equal(readLanguage(data), 'en');
    assert.deepEqual(resolveLanguage({ data, fallback: 'ko', env: 'ko', locale: 'ko-KR' }), { language: 'en', chosen: true }, '고른 값이 가장 앞선다');
    assert.throws(() => writeLanguage(data, 'fr' as 'en'));
    fs.writeFileSync(path.join(data, 'settings.json'), '{ 깨진');
    assert.equal(readLanguage(data), null, '깨진 파일은 고르지 않은 것으로 본다');
    // 데이터 폴더 없이 켠 코어는 고른 값을 메모리에만 두고, 고른 적이 없으면 한국어다
    const memory = new LanguageSetting();
    assert.deepEqual(memory.current(), { language: 'ko', chosen: false });
    memory.set('en');
    assert.deepEqual(memory.current(), { language: 'en', chosen: true });
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
});

async function core(opts: { data?: string; language?: 'ko' | 'en' } = {}) {
  const storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  const aiKey = await auth.issue(AI_ID);
  const humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  const server = await startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port: 0, ...opts });
  const req = async (p: string, key = humanKey, body?: unknown) => {
    const res = await fetch(`${server.url}${p}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  };
  const mcp = async () => {
    const client = new Client({ name: 'lang-test', version: '1.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
    return client;
  };
  return {
    req,
    mcp,
    aiKey,
    humanKey,
    url: server.url,
    close: async () => {
      await server.close();
      await storage.close();
    },
  };
}

test('GET/POST /api/settings: 어느 키든 읽고, 사람 키만 바꾸며(AI 키는 403, 모르는 값은 400), 바꾸면 settings 알림을 보내고, 데이터 폴더에 남아 다시 켜도 같다', async () => {
  const data = tmp();
  let c = await core({ data, language: 'ko' });
  try {
    assert.deepEqual((await c.req('/api/settings')).json, { ok: true, language: 'ko', chosen: false, languages: ['ko', 'en'], cursorToAi: true });
    assert.equal((await c.req('/api/settings', c.aiKey)).json.language, 'ko', 'AI 키도 읽는다');
    assert.equal((await c.req('/api/settings/language', c.aiKey, { language: 'en' })).status, 403);
    assert.equal((await c.req('/api/settings/language', c.humanKey, { language: 'fr' })).status, 400);
    assert.equal((await c.req('/api/settings/language', c.humanKey, {})).status, 400);
    assert.equal(fs.existsSync(path.join(data, 'settings.json')), false, '거절한 요청은 아무것도 쓰지 않는다');

    // 다른 창이 따라오도록 작업에 매이지 않는 알림 연결로 settings 를 보낸다
    const ctl = new AbortController();
    const res = await fetch(`${c.url}/api/events`, { headers: { authorization: `Bearer ${c.humanKey}` }, signal: ctl.signal });
    const reader = res.body!.getReader();
    let seen = '';
    const reading = (async () => {
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (done) return;
        seen += dec.decode(value);
      }
    })();
    assert.deepEqual((await c.req('/api/settings/language', c.humanKey, { language: 'en' })).json, { ok: true, language: 'en' });
    await new Promise((r) => setTimeout(r, 200));
    ctl.abort();
    await reading;
    assert.match(seen, /event: settings\ndata: en/);
    assert.deepEqual((await c.req('/api/settings')).json, { ok: true, language: 'en', chosen: true, languages: ['ko', 'en'], cursorToAi: true });
    assert.equal(readLanguage(data), 'en');
    await c.close();
    c = await core({ data, language: 'ko' });
    assert.equal((await c.req('/api/settings')).json.language, 'en', '다시 켜도 고른 값이 켠 쪽이 정한 값보다 앞선다');
  } finally {
    await c.close();
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('데이터 폴더도 언어도 주지 않고 켠 코어는 이 컴퓨터의 언어나 AIC_LANG 과 상관없이 한국어다', async () => {
  const before = process.env.AIC_LANG;
  process.env.AIC_LANG = 'en';
  const c = await core();
  try {
    assert.equal((await c.req('/api/settings')).json.language, 'ko');
  } finally {
    if (before === undefined) delete process.env.AIC_LANG;
    else process.env.AIC_LANG = before;
    await c.close();
  }
});

test('플러그인 화면의 capabilities 와 AI 가 읽는 기본 저장소에 지금 언어가 실린다(ko, en 둘 다)', async () => {
  for (const language of ['ko', 'en'] as const) {
    const c = await core({ language });
    try {
      assert.equal((await c.req('/api/capabilities')).json.language, language);
      const client = await c.mcp();
      const listed = JSON.parse(((await client.callTool({ name: 'list_documents', arguments: {} })) as { content: Array<{ text: string }> }).content[0].text) as { storages: Array<Record<string, unknown>> };
      // 새 코어의 기본 저장소 이름은 Default 다(999 4.2절)
      assert.deepEqual(listed.storages[0], { name: 'Default', label: language === 'en' ? 'Local' : '로컬', kind: 'sqlite', open: true }, '이름은 그대로이고 label 이 더해진다');
      await client.close();
    } finally {
      await c.close();
    }
  }
});

test('호스트 화면 파일: lang-en.js 를 host.js 앞에 읽고, 코어가 같은 CSP 로 내준다. 언어를 읽을 때까지 화면을 숨긴다', async () => {
  assert.ok(HTML.indexOf('<script src="/lang-en.js"></script>') > 0 && HTML.indexOf('<script src="/lang-en.js"></script>') < HTML.indexOf('<script src="/host.js"></script>'));
  assert.match(HTML, /<html lang="ko" class="lang-wait">/);
  const c = await core();
  try {
    const js = await fetch(`${c.url}/lang-en.js`);
    const host = await fetch(`${c.url}/host.js`);
    assert.equal(js.status, 200);
    assert.equal(js.headers.get('content-security-policy'), host.headers.get('content-security-policy'));
    assert.match(js.headers.get('content-type') ?? '', /javascript/);
    assert.match(await js.text(), /globalThis\.AIC_LANG_EN = \{/);
  } finally {
    await c.close();
  }
});

test('커서 띠와 거절 글: 커서를 쥔 AI 대화의 이름이 있으면 그 이름으로 적고, 없으면(옛 코어, MCP 가 아닌 AI 요청) 예전처럼 AI 로 적는다(032 33절 12번)', () => {
  const slice = (from: string, to: string) => {
    const a = HOST.indexOf(from);
    const b = HOST.indexOf(to, a);
    assert.ok(a > 0 && b > a, `host.js 에서 ${from} 을 찾는다`);
    return HOST.slice(a, b);
  };
  const code = [
    slice('function cursorLabel(cursor) {', 'let cursorBusy = false;'),
    slice('function refusalText(res) {', '/**\n * 저장소 화면의 거절'),
    slice('function undoRefusal(res, action) {', '/**\n * 되돌리기(undo)나 다시 하기(redo)를'),
  ].join('\n');
  const cursor = { holder: 'ai', participant: 'ai-1', since: 't', app: 'claude-code', label: 'claude-code (conversation 1)' };
  const old = { holder: 'ai', participant: 'ai-1', since: 't' };
  // 사람이 쥔 커서(032 47절). 이름이 없으면 참여자 id 다
  const person = { holder: 'human', participant: 'remote-1', since: 't', name: 'Mina' };
  const nameless = { holder: 'human', participant: 'remote-1', since: 't' };
  const render = (language: 'ko' | 'en') => {
    const l = hostLang(language);
    // 거절 글은 저장소와 옮기기의 거절 표를 함께 펼친다. 이 시험에는 쓰지 않으므로 빈 표를 준다
    const env = vm.createContext({ ...l, lang: language, STORAGE_REFUSALS: () => ({}), TRANSFER_REFUSALS: () => ({}) });
    vm.runInContext(`${code}\nthis.api = { aiWorkingText, refusalText, undoRefusal };`, env);
    const api = (env as unknown as { api: Record<string, (...a: unknown[]) => string> }).api;
    return {
      warnings: l.warnings,
      band: [api.aiWorkingText(cursor), api.aiWorkingText(old), api.aiWorkingText({ ...cursor, label: '' })],
      refusal: [api.refusalText({ ok: false, reason: 'cursor_with_ai', cursor }), api.refusalText({ ok: false, reason: 'cursor_with_ai', cursor: old })],
      undo: [api.undoRefusal({ reason: 'cursor_with_ai', cursor }, 'undo'), api.undoRefusal({ reason: 'cursor_with_ai' }, 'undo')],
      // 사람이 쥔 커서의 거절(032 47절 6번)
      person: [
        api.refusalText({ ok: false, reason: 'cursor_with_other_person', cursor: person }),
        api.refusalText({ ok: false, reason: 'cursor_with_other_person', cursor: nameless }),
        api.refusalText({ ok: false, reason: 'cursor_request_declined', cursor: person }),
        api.refusalText({ ok: false, reason: 'cursor_request_unknown', cursor: person }),
        api.undoRefusal({ reason: 'cursor_with_other_person', cursor: person }, 'undo'),
      ],
    };
  };
  // [가져오기] 는 [강제로 가져오기](Force take back)로 바뀌었고, 사람의 쓰기는 AI 에게 커서를 요청한다(032 47절 6-1번, rawdev 2026-12-06)
  const ko = render('ko');
  assert.deepEqual(ko.band, ['claude-code (conversation 1) 작업 중', 'AI 작업 중', 'AI 작업 중']);
  assert.match(ko.refusal[0], /^claude-code \(conversation 1\) 작업 중입니다\. AI 에게 커서를 요청했고, AI 가 끝내면 커서가 비어 고칠 수 있습니다\..*\[강제로 가져오기\].*그 AI 대화창에서 AI 를 중지시킵니다/);
  assert.match(ko.refusal[1], /^AI 작업 중입니다\. AI 에게 커서를 요청했고/);
  assert.deepEqual(ko.undo, ['claude-code (conversation 1) 작업 중이라 되돌리거나 다시 할 수 없습니다. 끝나기를 기다리거나 [강제로 가져오기] 를 누르세요', 'AI 작업 중이라 되돌리거나 다시 할 수 없습니다. 끝나기를 기다리거나 [강제로 가져오기] 를 누르세요']);
  assert.match(ko.person[0], /^Mina 님이 고치는 중입니다\. Mina 님에게 커서를 요청했고/);
  assert.match(ko.person[1], /^remote-1 님이 고치는 중입니다/);
  assert.match(ko.person[2], /^Mina 님이 커서 요청을 거절했습니다/);
  assert.equal(ko.person[3], '그 요청이 이미 없습니다. 화면을 다시 읽습니다');
  assert.match(ko.person[4], /^Mina 님이 고치는 중이라 되돌리거나 다시 할 수 없습니다/);
  const en = render('en');
  assert.deepEqual(en.band, ['claude-code (conversation 1) is working', 'AI is working', 'AI is working']);
  assert.match(en.refusal[0], /^claude-code \(conversation 1\) is working\. You asked the AI for the cursor; when the AI finishes, the cursor is free and you can edit\..*\[Force take back\].*stop the AI in that AI chat/);
  assert.match(en.refusal[1], /^The AI is working\. You asked the AI for the cursor/);
  assert.deepEqual(en.undo, ['claude-code (conversation 1) is working, so you cannot undo or redo now. Wait until it finishes, or press [Force take back]', 'The AI is working, so you cannot undo or redo now. Wait until it finishes, or press [Force take back]']);
  assert.deepEqual(en.person, [
    'Mina is editing. You asked Mina for the cursor, and it comes to you when they allow it. Memos can be used even now',
    'remote-1 is editing. You asked remote-1 for the cursor, and it comes to you when they allow it. Memos can be used even now',
    'Mina declined your request for the cursor. Editing again sends a new request',
    'That request is no longer there. Reading the screen again',
    'Mina is editing, so you cannot undo or redo now. You asked Mina for the cursor',
  ]);
  assert.deepEqual(en.warnings, [], '영어 사전에 빠진 글이 없다');
});
