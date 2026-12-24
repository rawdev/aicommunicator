// 화면: 묶은 파일(ui/index.html)의 규칙과 그리기의 계산(screen/render.js, screen/marks.js). 실제 브라우저로 눌러 보는 것과 저장한 HTML,
// PNG 는 check/core.check.mjs 가 본다. 언어 사전은 lang.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
const { numberMarks, mathParts, readingOrder, shownMarks } = await load('marks.js');
const { fitRatio } = await load('fit.js');
const { pinchZoom, ZOOM_MAX } = await load('touch.js');
const { fontSpans, slicesOf, FONT_WEIGHTS } = await load('font.js');
const fontJson = /<script type="application\/json" id="note-font">([^<]*)<\/script>/.exec(page)?.[1] ?? '';
const scripts = page.split('<script>').slice(1).map((s) => s.slice(0, s.indexOf('</script>')));

test('묶은 화면: ui/index.html 과 라이선스 글은 지금 소스로 만든 것과 같다(소스를 고치면 build.mjs 를 돌린다)', () => {
  assert.equal(page, built.page, 'node packages/plugin-note/build.mjs 를 돌린다');
  assert.equal(fs.readFileSync(path.join(noteDir, 'ui/THIRD_PARTY_LICENSES.txt'), 'utf8'), built.licenses);
  for (const want of ['KaTeX 0.19.1', 'MIT License', 'THIRD_PARTY_LICENSES.txt']) assert.ok(page.slice(0, 600).includes(want), want);
  assert.match(built.licenses, /katex 0\.19\.1 \(MIT\)/);
  // 너비 400 노트의 글꼴이 3MB 쯤이다. AIC 1.23.0 까지의 묶음 한도 5MB 를 넘지 않는다
  assert.ok(Buffer.byteLength(page) < 5_000_000, `${Buffer.byteLength(page)} bytes`);
});

test('너비 400 노트의 글꼴: 조각은 npm 의 것 그대로 두 굵기에 92개씩 들고, 라이선스와 저작권 표시가 함께 있다', () => {
  const font = JSON.parse(fontJson);
  assert.equal(font.ranges.length, 92);
  assert.deepEqual(Object.keys(font.slices).map(Number), FONT_WEIGHTS);
  for (const [weight, name] of [[400, 'Regular'], [700, 'Bold']] as const) {
    assert.equal(font.slices[weight].length, 92);
    font.slices[weight].forEach((url: string, i: number) => {
      const head = 'data:font/woff2;base64,';
      assert.ok(url.startsWith(head));
      const bytes = Buffer.from(url.slice(head.length), 'base64');
      assert.equal(bytes.subarray(0, 4).toString('latin1'), 'wOF2');
      assert.ok(bytes.equals(fs.readFileSync(path.join(noteDir, `fonts/pretendard/Pretendard-${name}.subset.${i}.woff2`))), `${name} ${i}`);
    });
  }
  // OFL 1.1 의 2항: 저작권 표시와 라이선스를 글꼴과 함께 둔다
  assert.match(font.credit, /Pretendard 1\.3\.9, Copyright \(c\) 2021 Kil Hyung-jin, SIL Open Font License 1\.1/);
  for (const want of ['Copyright (c) 2021, Kil Hyung-jin', 'with Reserved Font Name Pretendard', 'SIL OPEN FONT LICENSE Version 1.1', 'pretendard 1.3.9 (OFL-1.1)']) assert.ok(built.licenses.includes(want), want);
  assert.ok(page.slice(0, 600).includes('Pretendard 1.3.9'));
  // 화면 코드보다 뒤에 있어 화면이 늦게 시작하지 않는다
  assert.ok(page.indexOf('id="note-font"') > page.lastIndexOf('<script>'));
});

test('글꼴 조각 찾기: 글자마다 그 조각 하나이고, 한글 음절은 모두 있고, 글꼴에 없는 글자에는 조각이 없다', () => {
  const spans = fontSpans(['U+20-7e', 'U+ac00,U+ac02-ac04', 'U+1f600']);
  assert.deepEqual(spans, [[0x20, 0x7e, 0], [0xac00, 0xac00, 1], [0xac02, 0xac04, 1], [0x1f600, 0x1f600, 2]]);
  assert.deepEqual(slicesOf(spans, '가 a각\u{1f600}'), [0, 1, 2]);
  assert.deepEqual(slicesOf(spans, '\uac01\u{1f601}漢'), []);
  const real = fontSpans(JSON.parse(fontJson).ranges);
  for (let i = 1; i < real.length; i += 1) assert.ok(real[i][0] > real[i - 1][1], '조각의 글자는 겹치지 않는다');
  for (let c = 0xac00; c <= 0xd7a3; c += 1) assert.equal(slicesOf(real, String.fromCharCode(c)).length, 1, c.toString(16));
  assert.equal(slicesOf(real, '漢').length, 0);
});

test('너비 800 노트의 모양은 그대로다: 400 노트의 규칙은 모두 .w400 아래에만 있고, 새 글꼴은 다른 곳에 쓰이지 않는다', () => {
  const css = fs.readFileSync(path.join(noteDir, 'screen/note.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1]!.trim(), m[2]!.trim()] as const);
  for (const [selector, body] of rules) if (/Pretendard|KaTeX_|geometricPrecision/.test(body)) assert.match(selector, /^\.sheet\.w400 /, selector);
  const note = rules.find(([s]) => s === '.note')![1];
  for (const want of ['width: 800px', 'padding: 40px 48px 56px', 'font: 16px/1.65 -apple-system, "Segoe UI", "Noto Sans", "Noto Sans KR", "Malgun Gothic", Helvetica, Arial, sans-serif']) assert.ok(note.includes(want), want);
  // 1px 테두리를 그대로 두는 것은 800 노트의 HTML 뿐이다
  assert.ok(rules.some(([s, b]) => s === '.sheet.export .note' && b === 'box-shadow: none; border: 1px solid #d8dee4;'));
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

/** 0.2.0 과 견주는 노트: 블록의 종류마다 하나씩 있고 너비가 적혀 있지 않다. */
const OLD_NOTE = {
  title: 'Old <note>',
  blocks: [
    { id: 'bk1', kind: 'heading', level: 2, text: 'A *heading*' },
    { id: 'bk2', kind: 'text', text: 'Some **bold** text, `code`, $x^2$ and [a link](https://example.org).' },
    { id: 'bk3', kind: 'math', tex: '\\frac{a}{b} = (x+1)(x-2)' },
    { id: 'bk4', kind: 'table', columns: [{ name: 'Item', type: 'text' }, { name: 'Before', type: 'number' }, { name: 'After', type: 'number' }], rows: [['A', 1, 4], ['B', 2, 3]], caption: 'A table' },
    { id: 'bk5', kind: 'chart', table: 'bk4', chart: { kind: 'bar', x: 'Item', y: ['Before', 'After'], title: 'A chart' } },
    { id: 'bk6', kind: 'chart', table: 'bk4', chart: { kind: 'pie', x: 'Item', y: ['Before'], title: 'A pie' } },
    { id: 'bk7', kind: 'image', file: 'file-1', alt: 'A picture', width: 300 },
    { id: 'bk8', kind: 'divider' },
  ],
};
const oldCtx = (width?: number) => ({ byId: (id: string) => OLD_NOTE.blocks.find((b) => b.id === id), pics: new Map(), files: {}, mathParts: new Map(), ...(width ? { width } : {}) });

test('0.2.0 의 노트는 그대로 그린다: 0.2.0 의 소스가 만든 HTML 과 글자까지 같고, 너비 800 을 주어도 같다', () => {
  // 0.2.0 의 screen/render.js 로 만든 것의 sha256 이다. KaTeX 의 버전은 같다(0.19.1)
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  assert.equal(sha(noteHtml(OLD_NOTE, oldCtx())), 'e06e47df76eb65dea81ecd29278f88c4030c5cce30aff8c1583190eb3603640a');
  assert.equal(noteHtml(OLD_NOTE, oldCtx(800)), noteHtml(OLD_NOTE, oldCtx()));
});

test('0.2.0 뒤에 더한 노트의 모양은 400 노트와 새로 생긴 이름에만 듣는다', () => {
  const css = fs.readFileSync(path.join(noteDir, 'screen/note.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => `${m[1]!.trim()} { ${m[2]!.trim().replace(/\s+/g, ' ')} }`);
  const isNew = (r: string) => /^\.sheet\.w400|\.exact\b|\.ln\b|\.mk-c\b|\.closed\b|\.mk-was|\.mk-side/.test(r.slice(0, r.indexOf('{')));
  assert.equal(createHash('sha256').update(rules.filter((r) => !isNew(r)).join('\n')).digest('hex'), 'cbe7cf0ed849aeb7831aaf6e839fbdc59d1f01df85130c843b38fb9cabd7a093');
  assert.ok(rules.some(isNew));
});

test('너비 400 의 차트: 안쪽 너비 368 로 그리고, 제목은 잘리지 않게 그림 위의 글이 된다. 범례가 있으면 조금 넓게 그린다', () => {
  const block = (id: string, width: number) => blockHtml(OLD_NOTE.blocks.find((b) => b.id === id), oldCtx(width));
  const view = (html: string) => /<svg[^>]*viewBox="0 0 (\d+) (\d+)"/.exec(html)!.slice(1).map(Number);
  assert.deepEqual(view(block('bk5', 800)), [720, 360]);
  assert.doesNotMatch(block('bk5', 800), /class="ct"/);
  assert.deepEqual(view(block('bk5', 400)), [460, 300]);
  assert.deepEqual(view(block('bk6', 400)), [460, 300]);
  assert.match(block('bk5', 400), /<div class="ct">A chart<\/div>/);
  assert.equal((block('bk5', 400).match(/A chart/g) ?? []).length, 1, '그림 안에는 제목이 없다');
  const one = blockHtml({ id: 'bk9', kind: 'chart', table: 'bk4', chart: { kind: 'bar', x: 'Item', y: ['Before'], title: '<b>' } }, oldCtx(400));
  assert.deepEqual(view(one), [368, 250]);
  assert.match(one, /<div class="ct">&lt;b&gt;<\/div>/);
});

test('400 노트에 맞추기: 들어가는 것은 줄이지 않고, 넘으면 올린 너비로 줄여 368px 를 넘지 않는다', () => {
  assert.equal(fitRatio(368), 1);
  assert.equal(fitRatio(200), 1);
  for (const w of [368.5, 400, 611, 1203]) {
    const k = fitRatio(w);
    assert.ok(k < 1 && w * k <= 368 && w * k > 368 - 8, `${w}: ${w * k}`);
  }
  // 기기 배율마다 조금 다르게 잰 너비도 같은 비율이 된다
  assert.equal(fitRatio(600.2), fitRatio(604.9));
});

test('두 손가락 확대: 손가락 사이가 벌어진 만큼 커지고, 맞춘 크기와 3배 사이이며, 한 손가락은 확대하지 않는다', () => {
  assert.equal(ZOOM_MAX, 3);
  assert.equal(pinchZoom(1, 100, 180), 1.8);
  assert.equal(pinchZoom(2, 100, 50), 1);
  assert.equal(pinchZoom(1, 100, 900), 3);
  assert.equal(pinchZoom(3, 100, 10), 1);
  assert.equal(pinchZoom(1.5, 0, 200), 1.5);
});

test('닫힌 첨삭: 켰을 때만 보일 목록에 들고, 읽는 차례에 끼며, 번호는 열린 것만 갖는다. 수식의 부분도 같은 목록으로 칠한다', () => {
  const blocks = [{ id: 'bk1' }, { id: 'bk2' }];
  const marks = [
    { id: 'mk1', block: 'bk2', state: 'open', anchor: { at: 'math', from: 0, to: 1 } },
    { id: 'mk2', block: 'bk1', state: 'accepted', anchor: { at: 'text', from: 9, to: 12 } },
    { id: 'mk3', block: 'bk1', state: 'open', anchor: { at: 'text', from: 20, to: 22 } },
    { id: 'mk4', block: 'bk2', state: 'dismissed', anchor: { at: 'math', from: 2, to: 3 } },
    { id: 'mk5', block: 'bk2', state: 'dismissed', lost: 'gone', anchor: { at: 'math', from: 4, to: 5 } },
  ];
  const ids = (list: Any[]) => list.map((m) => m.id);
  assert.deepEqual(ids(shownMarks(marks)), ['mk1', 'mk3'], '처음에는 꺼져 있다');
  assert.deepEqual(ids(readingOrder(shownMarks(marks, true), blocks)), ['mk2', 'mk3', 'mk1', 'mk4', 'mk5']);
  assert.deepEqual(Object.fromEntries(numberMarks(marks, blocks)), { mk3: 1, mk1: 2 });
  assert.deepEqual(ids(mathParts(shownMarks(marks)).get('bk2')), ['mk1']);
  assert.deepEqual(ids(mathParts(shownMarks(marks, true)).get('bk2')), ['mk1', 'mk4'], '위치를 잃은 것은 짐작해 칠하지 않는다');
});
