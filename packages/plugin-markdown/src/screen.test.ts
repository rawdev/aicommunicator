// 화면: 묶은 파일(ui/index.html)의 규칙과 고르기의 계산(screen/pick.js). 실제 브라우저로 눌러 보는 것은 check/core.check.mjs 다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { mdModel, mdParser } from './md.js';
import { mdDir } from './load.ts';
import { PICK_KINDS, selectionProblem } from './logic.ts';

type Any = any;
const load = async (name: string): Promise<Any> => import(String(new URL(`../screen/${name}`, import.meta.url)));
const built = await (await load('page.mjs')).buildPage(mdDir);
const page = fs.readFileSync(path.join(mdDir, 'ui/index.html'), 'utf8');
const { selectionPayload, pickItem, pickLabel, pickKey, pickLines, SELECTION_FORMAT, PICK_ITEMS, PICK_BYTES, SOURCE_CHARS } = await load('pick.js');
const scripts = page.split('<script>').slice(1).map((s) => s.slice(0, s.indexOf('</script>')));

test('묶은 화면: ui/index.html 과 라이선스 글은 지금 소스로 만든 것과 같다(소스를 고치면 build.mjs 를 돌린다)', () => {
  assert.equal(page, built.page, 'node packages/plugin-markdown/build.mjs 를 돌린다');
  assert.equal(fs.readFileSync(path.join(mdDir, 'ui/THIRD_PARTY_LICENSES.txt'), 'utf8'), built.licenses);
  for (const want of ['Mermaid 12.4.1', 'KaTeX 0.19.1', 'markdown-it 15.1.0', 'MIT License', 'THIRD_PARTY_LICENSES.txt']) assert.ok(page.slice(0, 600).includes(want), want);
  for (const want of ['mermaid', 'katex', 'markdown-it', 'DOMPurify', 'linkify-it', 'mdurl', 'uc.micro', 'punycode', 'entities']) assert.ok(built.licenses.includes(want), want);
  // AIC 1.23.0 까지의 묶음 한도 5MB 안이다. 그래야 옛 AIC 도 사이트에서 받는다
  assert.ok(Buffer.byteLength(page) < 4.5 * 1024 * 1024, `${Buffer.byteLength(page)} bytes`);
});

test('스크립트 셋(KaTeX, Mermaid, 화면)은 온전하고 스크립트 태그와 HTML 주석을 품지 않는다', () => {
  assert.equal(scripts.length, 3);
  for (const s of scripts) {
    assert.doesNotThrow(() => new vm.Script(s));
    assert.doesNotMatch(s, /<\/?script|<!--/i);
  }
  assert.match(scripts[0], /katex/);
  assert.match(scripts[1], /mermaid/);
});

test('화면의 코드와 모양은 바깥과 이야기하지 않는다: 바깥 주소, fetch, 저장소, eval 이 없고 KaTeX 글꼴은 파일 안에 있다', () => {
  // 라이브러리(KaTeX, Mermaid)의 코드를 뺀 이 화면의 부분: 화면 스크립트, 쪽의 틀과 모양. 화면 스크립트에 묶인 markdown-it 은 오류 글에
  // 자기 문서의 주소를 적고, linkify 는 글 안의 주소를 링크로 만들 때 http:// 를 붙인다. 둘 다 불러오는 주소가 아니다
  const own = [scripts[2], page.slice(0, page.indexOf('<style id="katex-css">')), page.slice(page.indexOf('</style>') + 8, page.indexOf('<script>'))].join('\n');
  const library = /^(https:\/\/github\.com\/markdown-it\/|https:\/\/mathiasbynens\.be\/notes\/|http:\/\/\$\{|http:\/\/www\.w3\.org\/)/;
  const outside = [...new Set(own.match(/\b(https?|wss?):\/\/[^\s"'`)]+/g))].filter((u) => !library.test(u));
  assert.deepEqual(outside, []);
  // 이 화면의 소스에는 바깥 주소가 하나도 없다
  for (const f of [...fs.readdirSync(path.join(mdDir, 'screen')).map((x) => `screen/${x}`), 'src/md.js']) {
    const text = fs.readFileSync(path.join(mdDir, f), 'utf8');
    assert.deepEqual((text.match(/\b(https?|wss?):\/\/[^\s"'`)]+/g) ?? []).filter((u) => !u.startsWith('http://www.w3.org/')), [], f);
  }
  assert.doesNotMatch(scripts[2], /\beval\s*\(|\bfetch\s*\(|localStorage|sessionStorage|XMLHttpRequest|new Worker|WebSocket|window\.open|\.href\s*=/);
  const katexCss = page.slice(page.indexOf('<style id="katex-css">'), page.indexOf('</style>'));
  assert.ok((katexCss.match(/@font-face/g) ?? []).length >= 10);
  assert.doesNotMatch(katexCss, /url\((?!data:font\/woff2;base64,)/);
  // 화면이 보이는 글은 영어다(주석은 한국어)
  for (const f of fs.readdirSync(path.join(mdDir, 'screen')).filter((x) => /\.(js|html|css)$/.test(x))) {
    const code = fs.readFileSync(path.join(mdDir, 'screen', f), 'utf8').replace(/(^|\s)\/\/.*|\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(code, /[가-힣—·]/, f);
  }
});

test('고르기의 모양은 논리가 받는 모양이다: 형식 이름, 한도, kind', () => {
  assert.equal(SELECTION_FORMAT, 'aic.markdown/selection-1');
  assert.equal(PICK_ITEMS, 200);
  assert.equal(SOURCE_CHARS, 4000);
  assert.ok(PICK_BYTES < 64 * 1024);
});

const DOC = [
  '# Guide', //                       1
  '', //                              2
  'Read **this** first. Cost $c = 2$.', // 3
  '', //                              4
  '## Steps', //                      5
  '', //                              6
  '1. Install', //                    7
  '2. Run', //                        8
  '', //                              9
  '| Name | Size |', //               10
  '|---|---|', //                     11
  '| a | 1 |', //                     12
  '', //                              13
  '```py', //                         14
  'print(1)', //                      15
  'print(2)', //                      16
  '```', //                           17
  '', //                              18
  '```mermaid', //                    19
  'flowchart LR', //                  20
  '  A --> B', //                     21
  '```', //                           22
].join('\n');

test('보내는 곳: 종류마다 줄과 원문과 제목들과 덧붙인 것을 담고, 원문 차례로 둔다. 논리의 검사를 통과한다', () => {
  const m = mdModel(DOC, mdParser());
  const find = (f: (b: Any) => boolean) => m.blocks.findIndex(f);
  const cell = find((b: Any) => b.kind === 'table-cell' && b.row === 1 && b.column === 2);
  const item = find((b: Any) => b.kind === 'list-item' && b.from === 8);
  const code = find((b: Any) => b.kind === 'code');
  const mer = find((b: Any) => b.kind === 'mermaid');
  const math = find((b: Any) => b.kind === 'math');
  const steps = m.headings.find((h: Any) => h.text === 'Steps')!.b;
  const para = find((b: Any) => b.kind === 'paragraph');
  const picks = [
    { type: 'mermaid-item', b: mer, item: { type: 'edge', id: 'L_A_B_0', from: 'A', to: 'B', rel: 2 } },
    { type: 'block', b: cell },
    { type: 'code-lines', b: code, a: 2, z: 2 },
    { type: 'section', b: steps },
    { type: 'block', b: item },
    { type: 'block', b: math },
    { type: 'source-lines', from: 10, to: 11 },
    { type: 'text', b1: para, b2: para, text: 'this', before: 'Read ', after: ' first.' },
  ];
  const errors = new Map([[math, 'Undefined control sequence']]);
  const p = selectionPayload(m, picks, 'h7', 'md1', errors);
  assert.equal(selectionProblem(p), null);
  assert.deepEqual(p.items.map((x: Any) => [x.kind, x.lines.join('-')]), [
    ['math', '3-3'], ['text', '3-3'], ['section', '5-22'], ['list-item', '8-8'], ['table-cell', '12-12'], ['source-lines', '10-11'], ['code-lines', '16-16'], ['mermaid-item', '19-22'],
  ].sort((a, b) => Number(a[1].split('-')[0]) - Number(b[1].split('-')[0])));
  for (const x of p.items) assert.ok(PICK_KINDS.includes(x.kind), x.kind);
  const by = (k: string) => p.items.find((x: Any) => x.kind === k);
  assert.deepEqual(by('table-cell').table, { row: 1, column: 2, header: 'Size', cell: '1' });
  assert.deepEqual(by('table-cell').path, ['Guide', 'Steps']);
  assert.deepEqual(by('code-lines').code, { language: 'py', codeLines: [2, 2] });
  assert.equal(by('code-lines').source, 'print(2)');
  assert.deepEqual(by('list-item').list, { ordered: true });
  assert.deepEqual(by('section').heading, { level: 2, text: 'Steps' });
  assert.deepEqual(by('section').path, ['Guide']);
  assert.deepEqual(by('math').math, { tex: 'c = 2', display: false, error: 'Undefined control sequence' });
  assert.deepEqual(by('mermaid-item').mermaid, { diagram: 'flowchart', item: { type: 'edge', id: 'L_A_B_0', from: 'A', to: 'B', line: 21 } });
  assert.deepEqual([by('text').text, by('text').before, by('text').after], ['this', 'Read ', ' first.']);
  assert.equal(p.more, undefined);
  // 짧은 이름
  assert.equal(pickLabel(m, picks[0]), 'Arrow A → B L21');
  assert.equal(pickLabel(m, picks[1]), 'Table cell "Size" L12');
  assert.equal(pickLabel(m, picks[3]), 'Section "Steps" L5-22');
  assert.equal(pickLabel(m, picks[5]), 'Math in text L3');
  assert.notEqual(pickKey(picks[1]), pickKey({ type: 'block', b: item }));
});

test('크기 한도: 48KB 를 넘는 곳은 싣지 않고 수만 more 로 보내며, 4,000자를 넘는 원문은 자르고 cut 을 단다. 없어진 블록은 뺀다', () => {
  const long = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} ${'x'.repeat(300)}`).join('\n\n');
  const m = mdModel(long, mdParser());
  const picks = m.blocks.map((_: Any, b: number) => ({ type: 'block', b }));
  const p = selectionPayload(m, picks, 'h2', 'md1', new Map());
  assert.ok(p.items.length > 50 && p.items.length < 200, String(p.items.length));
  assert.equal(p.items.length + p.more, 400);
  assert.ok(Buffer.byteLength(JSON.stringify(p)) <= PICK_BYTES);
  assert.equal(selectionProblem(p), null);
  const big = mdModel(`${'y'.repeat(5000)}\n`, mdParser());
  const one = pickItem(big, { type: 'block', b: 0 }, new Map());
  assert.equal(one.source.length, 4000);
  assert.equal(one.cut, true);
  assert.equal(pickItem(big, { type: 'block', b: 9 }, new Map()), null);
  assert.equal(pickLines(big, { type: 'source-lines', from: 1, to: 5 }), null);
});
