// 화면: 묶은 파일(ui/index.html)의 규칙과 그리기의 계산(screen/render.js, screen/marks.js). 실제 브라우저로 눌러 보는 것과 저장한 HTML,
// PNG 는 check/core.check.mjs 가 본다. 언어 사전은 lang.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import katex from 'katex';
import { noteDir } from './load.ts';
import { noteInline } from './inline.js';

type Any = any;
(globalThis as Any).katex = katex;
const load = async (name: string): Promise<Any> => import(String(new URL(`../screen/${name}`, import.meta.url)));
const built = await (await load('page.mjs')).buildPage(noteDir);
const page = fs.readFileSync(path.join(noteDir, 'ui/index.html'), 'utf8');
const { inlineHtml, blockHtml, noteHtml } = await load('render.js');
const { numberMarks, mathParts } = await load('marks.js');
const scripts = page.split('<script>').slice(1).map((s) => s.slice(0, s.indexOf('</script>')));

test('묶은 화면: ui/index.html 과 라이선스 글은 지금 소스로 만든 것과 같다(소스를 고치면 build.mjs 를 돌린다)', () => {
  assert.equal(page, built.page, 'node packages/plugin-note/build.mjs 를 돌린다');
  assert.equal(fs.readFileSync(path.join(noteDir, 'ui/THIRD_PARTY_LICENSES.txt'), 'utf8'), built.licenses);
  for (const want of ['KaTeX 0.19.1', 'MIT License', 'THIRD_PARTY_LICENSES.txt']) assert.ok(page.slice(0, 600).includes(want), want);
  assert.match(built.licenses, /katex 0\.19\.1 \(MIT\)/);
  // AIC 1.23.0 까지의 묶음 한도 5MB 보다 한참 작다
  assert.ok(Buffer.byteLength(page) < 2 * 1024 * 1024, `${Buffer.byteLength(page)} bytes`);
});

test('스크립트 둘(KaTeX, 화면)은 온전하고 스크립트 태그와 HTML 주석을 품지 않는다', () => {
  assert.equal(scripts.length, 2);
  for (const s of scripts) {
    assert.doesNotThrow(() => new vm.Script(s));
    assert.doesNotMatch(s, /<\/?script|<!--/i);
  }
  assert.match(scripts[0], /katex/);
  // 논리(src/logic.ts)는 화면에 들어가지 않는다
  assert.doesNotMatch(scripts[1], /__aicPlugin/);
});

test('화면의 코드와 모양은 바깥과 이야기하지 않는다: 바깥 주소, fetch, 저장소, eval 이 없고 KaTeX 글꼴은 파일 안에 있다', () => {
  const own = [scripts[1], page.slice(0, page.indexOf('<style id="katex-css">')), page.slice(page.indexOf('</style>') + 8, page.indexOf('<script>'))].join('\n');
  const outside = [...new Set(own.match(/\b(https?|wss?):\/\/[^\s"'`)]+/g))].filter((u) => !u.startsWith('http://www.w3.org/'));
  assert.deepEqual(outside, []);
  assert.doesNotMatch(scripts[1], /\beval\s*\(|\bfetch\s*\(|localStorage|sessionStorage|XMLHttpRequest|new Worker|WebSocket|window\.open|\.href\s*=/);
  const katexCss = page.slice(page.indexOf('<style id="katex-css">'), page.indexOf('</style>'));
  assert.ok((katexCss.match(/@font-face/g) ?? []).length >= 10);
  assert.doesNotMatch(katexCss, /url\((?!data:font\/woff2;base64,)/);
  // 화면 소스의 글(주석 밖)에는 줄표와 가운뎃점이 없다. 한국어는 lang.test.ts 가 본다
  for (const f of fs.readdirSync(path.join(noteDir, 'screen')).filter((x) => /\.(js|html|css|mjs)$/.test(x))) {
    const code = fs.readFileSync(path.join(noteDir, 'screen', f), 'utf8').replace(/(^|\s)\/\/.*|\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(code, /[—·]/, f);
  }
});

test('그리기는 노트의 글을 HTML 로 옮기기만 한다: 태그와 따옴표는 글자로, 링크는 열리지 않는 글로, 수식의 \\href 는 믿지 않는다', () => {
  const html = inlineHtml(noteInline('Hi <img src=x onerror="alert(1)"> and [here](javascript:alert(1)) **"b"**'));
  assert.doesNotMatch(html, /<img|<a\b|href=/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /<span class="link" title="javascript:alert\(1\)"><span class="t" data-s="39" data-e="43">here<\/span><\/span>/);
  const math = blockHtml({ id: 'bk1', kind: 'math', tex: '\\href{javascript:alert(1)}{x}' }, {});
  assert.doesNotMatch(math, /<a\b|href="javascript/);
  // 첨삭을 칠할 때만 \htmlClass 를 믿고, 그때도 \href 는 믿지 않는다
  const marked = blockHtml({ id: 'bk1', kind: 'math', tex: 'a+\\href{javascript:alert(1)}{b}' }, { mathParts: new Map([['bk1', [{ id: 'mk1', from: 0, to: 1 }]]]) });
  assert.doesNotMatch(marked, /<a\b|href="javascript/);
  const pic = blockHtml({ id: 'bk2', kind: 'image', file: 'file-1', alt: '"><script>' }, { pics: new Map(), files: {} });
  assert.doesNotMatch(pic, /<script/);
  // 원문 자리: 굵게 표시 안의 글은 표시를 뺀 원문 자리를 단다
  assert.match(inlineHtml(noteInline('a **b**')), /<strong><span class="t" data-s="4" data-e="5">b<\/span><\/strong>/);
});

test('수식의 첨삭은 그 부분을 \\htmlClass 로 감싸 칠하고, 감싸면 수식이 깨질 때는 수식 전체를 칠한다', () => {
  const marks = [
    { id: 'mk1', block: 'bk1', state: 'open', anchor: { at: 'math', from: 0, to: 5 } },
    { id: 'mk2', block: 'bk2', state: 'open', anchor: { at: 'math', from: 5, to: 7 } },
    { id: 'mk3', block: 'bk1', state: 'dismissed', anchor: { at: 'math', from: 6, to: 7 } },
  ];
  const parts = mathParts(marks);
  assert.deepEqual([...parts.keys()], ['bk1', 'bk2']);
  const good = blockHtml({ id: 'bk1', kind: 'math', tex: '(x+1)(x-2)' }, { mathParts: parts });
  assert.match(good, /class="enclosing nmk nmk-mk1"|class="nmk nmk-mk1/);
  assert.doesNotMatch(good, /nmk-whole/);
  // \frac{1}{2} 의 5~7 은 "{1" 이라 감싸면 깨진다
  const broken = blockHtml({ id: 'bk2', kind: 'math', tex: '\\frac{1}{2}' }, { mathParts: parts });
  assert.match(broken, /nb-math nmk-whole/);
  assert.doesNotMatch(broken, / err/);
});

test('첨삭 번호는 읽는 차례다: 블록의 차례, 블록 안에서는 글자 위치나 행이고, 닫힌 첨삭에는 번호가 없다', () => {
  const blocks = [{ id: 'bk3' }, { id: 'bk1' }, { id: 'bk2' }];
  const marks = [
    { id: 'mk1', block: 'bk1', state: 'open', anchor: { at: 'text', from: 20, to: 25 } },
    { id: 'mk2', block: 'bk1', state: 'open', anchor: { at: 'text', from: 3, to: 5 } },
    { id: 'mk3', block: 'bk2', state: 'open', anchor: { at: 'row', row: 4 } },
    { id: 'mk4', block: 'bk2', state: 'open', anchor: { at: 'cell', row: 2, column: 'x' } },
    { id: 'mk5', block: 'bk3', state: 'open', anchor: { at: 'block' } },
    { id: 'mk6', block: 'bk3', state: 'accepted', anchor: { at: 'block' } },
  ];
  assert.deepEqual(Object.fromEntries(numberMarks(marks, blocks)), { mk5: 1, mk2: 2, mk1: 3, mk4: 4, mk3: 5 });
});

test('노트 전체: 제목과 블록을 차례대로 그리고, 블록마다 data-block 을 단다', () => {
  const html = noteHtml({ title: 'T <1>', blocks: [{ id: 'bk1', kind: 'heading', level: 2, text: 'Hi' }, { id: 'bk2', kind: 'divider' }, { id: 'bk3', kind: 'table', columns: [{ name: 'a', type: 'number' }], rows: [[1], [2]] }] }, { byId: new Map() });
  assert.match(html, /^<h1 class="nt-title">T &lt;1&gt;<\/h1><h2 class="nb[^"]*" data-block="bk1">/);
  assert.match(html, /data-block="bk2"><hr><\/div>/);
  assert.equal((html.match(/<td data-row="\d" data-col="a" class="num">/g) ?? []).length, 2);
});
