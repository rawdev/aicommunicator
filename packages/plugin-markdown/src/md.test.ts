// 문서 읽기(src/md.js). 논리와 화면이 같은 계산으로 블록과 줄 번호를 얻는지, 더한 문법(할 일, 수식)과 확인할 것이 맞는지 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MD_BLOCK_KINDS, mdFileIds, mdFindHeadings, mdLines, mdMermaidKind, mdModel, mdNormalize, mdParser, mdSectionTo, mdSplitCells, mdUtf8Bytes, type MdBlock } from './md.js';

// markdown-it 의 토큰과 파서는 md.d.ts 에서 unknown 이라 시험에서는 any 로 본다
type Any = any;
const parser = (): Any => mdParser();

const pick = (b: MdBlock) => ({ kind: b.kind, from: b.from, to: b.to, parent: b.parent });

const DOC = [
  '# Title', //                              1
  '', //                                     2
  'Intro with $x^2$ and ![dot](file-3).', // 3
  '', //                                     4
  '## A', //                                 5
  '', //                                     6
  '- one', //                                7
  '  - nested', //                           8
  '- [x] done', //                           9
  '', //                                     10
  '> | a | b |', //                          11
  '> |---|---|', //                          12
  '> | 1 | 2 |', //                          13
  '', //                                     14
  '## B', //                                 15
  '', //                                     16
  '| h1 | h2 |', //                          17
  '|----|----|', //                          18
  '| x | y | z |', //                        19
  '', //                                     20
  '| not | a table |', //                   21
  '', //                                     22
  '$$', //                                   23
  'E = mc^2', //                             24
  '$$', //                                   25
  '', //                                     26
  '```mermaid', //                           27
  'graph TD', //                             28
  '  A --> B', //                            29
  '```', //                                  30
  '', //                                     31
  '### A', //                                32
  '', //                                     33
  'Uses <br> here.', //                      34
  '', //                                     35
  '```js', //                                36
  'let x = 1;', //                           37
].join('\n');

test('줄과 크기: BOM 과 CRLF 를 고치고 끝은 \\n 하나다. UTF-8 바이트는 TextEncoder 와 같다', () => {
  assert.equal(mdNormalize('﻿a\r\nb\r\n\r\n\n'), 'a\nb\n');
  assert.equal(mdNormalize('\n\n'), '');
  assert.deepEqual(mdLines('a\n\nb\n'), ['a', '', 'b']);
  assert.deepEqual(mdLines(''), []);
  for (const s of ['abc', '한글', 'é', '😀 emoji', '\ud800 lone']) assert.equal(mdUtf8Bytes(s), new TextEncoder().encode(s).length, s);
  assert.deepEqual(mdSplitCells('| a | b \\| c |'), [' a ', ' b \\| c ']);
});

test('블록: 종류, 줄, 그릇. 목록 항목 안의 문단은 블록이 아니고, 글 안의 수식과 그림은 그 블록 안의 작은 블록이다', () => {
  const m = mdModel(DOC);
  assert.equal(m.lines.length, 37);
  const kinds = m.blocks.map((b) => b.kind);
  for (const k of kinds) assert.ok(MD_BLOCK_KINDS.includes(k), k);
  const para = m.blocks.findIndex((b) => b.kind === 'paragraph');
  assert.deepEqual(pick(m.blocks[para]), { kind: 'paragraph', from: 3, to: 3, parent: -1 });
  // 글 안의 수식과 그림
  const inner = m.blocks.filter((b) => b.parent === para);
  assert.deepEqual(inner.map((b) => [b.kind, b.inline, b.from]), [['math', true, 3], ['image', true, 3]]);
  assert.equal(inner[0].tex, 'x^2');
  assert.equal(inner[1].src, 'file-3');
  // 목록: 바깥 목록, 항목 둘, 안쪽 목록과 항목
  const list = m.blocks.findIndex((b) => b.kind === 'list');
  assert.deepEqual(pick(m.blocks[list]), { kind: 'list', from: 7, to: 9, parent: -1 });
  const items = m.blocks.filter((b) => b.kind === 'list-item');
  assert.deepEqual(items.map((b) => [b.from, b.to, b.task ?? false, b.checked ?? false]), [[7, 8, false, false], [8, 8, false, false], [9, 9, true, true]]);
  assert.ok(!m.blocks.some((b) => b.kind === 'paragraph' && b.from === 7), '항목 안의 문단은 블록이 아니다');
  // 인용 안의 표: 인용 > 표 > 행 > 칸
  const quote = m.blocks.findIndex((b) => b.kind === 'blockquote');
  const table = m.blocks.findIndex((b) => b.kind === 'table' && b.parent === quote);
  assert.ok(table > quote);
  assert.equal(m.blocks[table].columns, 2);
  assert.equal(m.blocks[table].rows, 1);
  const cells = m.blocks.filter((b) => b.kind === 'table-cell' && b.from === 13);
  assert.deepEqual(cells.map((c) => [c.row, c.column, c.header, c.cell]), [[1, 1, 'a', '1'], [1, 2, 'b', '2']]);
  // 수식 블록, Mermaid, 닫히지 않은 코드
  assert.deepEqual(m.blocks.filter((b) => b.kind === 'math' && !b.inline).map((b) => [b.from, b.to, b.tex]), [[23, 25, 'E = mc^2']]);
  const mermaid = m.blocks.find((b) => b.kind === 'mermaid')!;
  assert.deepEqual([mermaid.from, mermaid.to, mermaid.diagram, mermaid.closed], [27, 30, 'flowchart', true]);
  const code = m.blocks.find((b) => b.kind === 'code')!;
  assert.deepEqual([code.from, code.to, code.language, code.closed], [36, 37, 'js', false]);
});

test('토큰에 블록 번호: 블록을 여는 토큰은 data-b 와 meta.b 를, 글 안의 수식과 그림은 meta.b 를 지닌다', () => {
  const m = mdModel(DOC);
  const tokens = m.tokens as Any[];
  const opened = tokens.filter((t) => t.nesting === 1 && t.attrGet('data-b') !== null);
  const numbers = opened.map((t) => Number(t.attrGet('data-b')));
  assert.equal(new Set(numbers).size, numbers.length);
  for (const t of opened) assert.equal(t.meta.b, Number(t.attrGet('data-b')));
  const inline = tokens.find((t) => t.type === 'inline' && t.content.startsWith('Intro'))!;
  const kids = inline.children.filter((c: Any) => c.type === 'math_inline' || c.type === 'image');
  assert.deepEqual(kids.map((c: Any) => m.blocks[c.meta.b].kind), ['math', 'image']);
});

test('제목과 절: 문서 바로 아래 제목만, 절의 끝, 경로로 찾기', () => {
  const m = mdModel(DOC);
  assert.deepEqual(m.headings.map((h) => [h.level, h.text, h.from, h.end, h.path.join(' > ')]), [
    [1, 'Title', 1, 37, ''],
    [2, 'A', 5, 14, 'Title'],
    [2, 'B', 15, 37, 'Title'],
    [3, 'A', 32, 37, 'Title > B'],
  ]);
  assert.equal(mdSectionTo(m, m.headings[1]), 13);
  assert.equal(mdFindHeadings(m, 'A').length, 2);
  assert.deepEqual(mdFindHeadings(m, 'B > A').map((h) => h.from), [32]);
  assert.deepEqual(mdFindHeadings(m, '## Title > A').map((h) => h.from), [5]);
  assert.deepEqual(mdFindHeadings(m, 'Nothing'), []);
  assert.deepEqual(mdFindHeadings(m, 'A >'), []);
});

test('확인할 것: 칸 수가 다른 행, 표가 아닌 표 같은 줄, 닫히지 않은 코드, 원문 HTML, 같은 글의 제목. 줄 차례다', () => {
  const m = mdModel(DOC);
  assert.deepEqual(m.problems.map((p) => [p.kind, p.line]), [
    ['same-heading', 5],
    ['table-cells', 19],
    ['table-like', 21],
    ['html', 34],
    ['fence-open', 36],
  ]);
  assert.deepEqual(m.problems[0].lines, [5, 32]);
  assert.equal(m.problems[1].cells, 3);
  assert.equal(m.problems[1].columns, 2);
  assert.equal(m.problems[3].text, '<br>');
  const open = mdModel('a\n\n$$\nx = 1\n');
  assert.deepEqual(open.problems.map((p) => [p.kind, p.line]), [['math-open', 3]]);
  // 닫힌 코드와 닫히지 않은 코드. 끝에 \n 이 있든 없든 같다
  for (const s of ['```js\nx\n```\n', '```js\nx\n```', '```\n```\n']) assert.equal(mdModel(s).blocks[0].closed, true, s);
  for (const s of ['```js\nx\n', '```js\nx', '```js\n', '```js\n\n\n']) assert.equal(mdModel(s).blocks[0].closed, false, s);
});

test('수식 규칙: 값 $5 와 $10, 빈칸이 붙은 $ 는 수식이 아니고, \\$ 는 건너뛴다. 한 줄의 $$...$$ 도 블록이다', () => {
  const kinds = (s: string) => mdModel(s).blocks.filter((b) => b.kind === 'math').map((b) => b.tex);
  assert.deepEqual(kinds('It costs $5 and $10.'), []);
  assert.deepEqual(kinds('A $ b $ c'), []);
  assert.deepEqual(kinds('Price \\$3 and $a+b$ ok'), ['a+b']);
  assert.deepEqual(kinds('$\\$x$'), ['\\$x']);
  assert.deepEqual(kinds('$$a^2$$'), ['a^2']);
  assert.deepEqual(kinds('```math\n\\int x\n```'), ['\\int x']);
});

test('할 일 목록: [ ] 와 [x] 는 항목의 표시가 되고 글에서 빠진다. 문단 안의 [x] 는 그대로다', () => {
  const m = mdModel('- [ ] open\n- [X] closed\n- [x]no space\n\n[x] text\n');
  assert.deepEqual(m.blocks.filter((b) => b.kind === 'list-item').map((b) => [b.task ?? false, b.checked ?? false]), [[true, false], [true, true], [false, false]]);
  const html = parser().renderer.render(m.tokens, parser().options, {});
  assert.match(html, /<li[^>]*>open<\/li>/);
  assert.match(html, /\[x\] text/);
});

test('Mermaid 의 종류와 파일 id', () => {
  assert.equal(mdMermaidKind('%% note\n---\ntitle: x\n---\nsequenceDiagram\n  A->>B: hi'), 'sequence');
  assert.equal(mdMermaidKind('flowchart-v2 LR'), 'flowchart');
  assert.equal(mdMermaidKind('stateDiagram-v2\n'), 'state');
  assert.equal(mdMermaidKind('gantt\n'), 'gantt');
  assert.equal(mdMermaidKind(''), '');
  const m = mdModel('![a](file-10) ![b](file-2) ![c](file-2) ![d](https://x.test/a.png) ![e](file-0)\n');
  assert.deepEqual(mdFileIds(m), ['file-2', 'file-10']);
});

test('원문 HTML 은 그리지 않는다: 태그는 글로 보이고 스크립트는 만들지 않는다', () => {
  const md = parser();
  const html = md.render('<script>alert(1)</script>\n\nA <b>bold</b> word\n');
  assert.doesNotMatch(html, /<script|<b>/);
  assert.match(html, /&lt;script&gt;/);
});
