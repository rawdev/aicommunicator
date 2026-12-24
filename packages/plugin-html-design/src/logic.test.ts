// HTML 디자인 0.4.0 의 논리(docs/ko/plugins/html-design.md 10절, 11절). 실제 코어 엔진과 격리 실행기에 올려 돌린다.
// AI 가 HTML 을 쓰고 플러그인은 요소 번호를 붙여 보여 주고 고른 것을 공유한다(rawdev 2026-11-25).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { checkDeterministic, type StateSnapshot } from '@aic/plugin-sdk';
import { pluginSnapshot } from '../../core/src/index.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { canonicalSample, SAMPLES } from './samples.ts';
import { keysIn, leafText, parentsIn, sourceProblems } from './compose.ts';
import { analyze, cssRules, normalSpec, selectorWithSpec } from './cascade.ts';
import { assignKeys, fromDocument, nodes, splitBlocks, tags, textOf } from './keys.ts';
import { htmlDesign } from './load.ts';
import { isEmptyHtml, nameFrom, removeImages, romanize } from './files.ts';
import type { HtmlSelection, Remeasure } from './logic.ts';

const snap = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
// SDK 의 PluginLogic 밖 함수라 이름을 바꿔 부른다
const callExtra = (method: string, args: unknown[]) => runner.call(htmlDesign, method as 'describe', args as []) as any;
const content = async (w: World, id: string) =>
  (await w.tx(async (t) => (await w.engine.history.view(t, w.ai.participant)).get(id)?.content)) as Record<string, any> | undefined;
const aiText = async (w: World, scope?: string) => (await w.reads.readConcept(w.ai, scope ? { target: scope } : null)).text.replace(/ \*/g, '');
const screenJson = async (w: World) => (await w.reads.readConcept(w.ai, null, null, { forScreen: true })).body as any;

async function fromSample(sample = 'photo-first') {
  const w = await world('sqlite::memory:', [htmlDesign]);
  const r = ok(await w.apply(w.ai, w.first, [{ op: 'page.write', as: '$p', input: { sample, reason: '사진이 먼저 눈에 들어와서' } }]));
  return { w, page: r.ids.$p as string, rev: r.revision };
}

const PAGE = `<!doctype html><html lang="en"><head><title>Studio Noon</title><style>body{margin:0}.hero h1{font-size:40px}</style></head>
<body>
<header class="top"><a href="https://example.com">Studio Noon</a><nav><a href="#work">Work</a><a href="mailto:hi@example.com">Mail</a></nav></header>
<section class="hero"><h1>We make <em>quiet</em> things</h1><p>Since 2019</p><button onclick="go()">Start</button></section>
<script>function go(){ if (1 < 2 && "a>b") document.body.dataset.go = "1"; }</script>
<footer><p>© Studio Noon</p></footer>
</body></html>`;

async function written() {
  const w = await world('sqlite::memory:', [htmlDesign]);
  const r = ok(await w.apply(w.ai, w.first, [{ op: 'page.write', as: '$p', input: { html: PAGE } }]));
  return { w, page: r.ids.$p as string, rev: r.revision };
}

test('내장 샘플: digest, 원본 검사, 키, 글 요소, 두 샘플의 같은 내용', () => {
  assert.equal(SAMPLES.length, 2);
  for (const s of SAMPLES) {
    assert.equal(crypto.createHash('sha256').update(canonicalSample(s)).digest('hex'), s.digest, `${s.id}: 원본을 바꿨으면 version 을 올리고 digest 를 새로 적는다`);
    assert.deepEqual(sourceProblems(s.html, s.css), [], `${s.id} 원본 검사`);
    const keys = keysIn(s.html);
    assert.equal(new Set(keys).size, keys.length, `${s.id}: 키가 겹친다`);
    assert.deepEqual([...keys].sort(), s.elements.map((e) => e.key).sort(), `${s.id}: elements 와 원본의 키가 다르다`);
    assert.equal(parentsIn(s.html).title, 'hero');
  }
  const [a, b] = SAMPLES;
  for (const key of ['title', 'subtitle', 'caption', 'cta', 'about-body']) assert.equal(leafText(a.html, key), leafText(b.html, key));
});

test('keys: 따옴표 안의 >, 주석, script 를 태그로 읽지 않고, 번호를 붙이고 지키며, 겹친 번호는 새로 준다', () => {
  const html = '<div class="a" title="x>y"><!-- <p> --><p data-aic-key="keep">a<b>b</b></p><script>if (a<b) x("<p>")</script><svg viewBox="0 0 1 1"><path d="M0 0"/></svg><br><img src="x.png"></div>';
  assert.deepEqual(tags(html).filter((t) => t.kind === 'open').map((t) => t.tag), ['div', 'p', 'b', 'script', 'svg', 'path', 'br', 'img']);
  const out = assignKeys(html, new Set(['e2']), 1);
  // script, br, svg 안쪽에는 붙이지 않는다. 있던 번호는 지키고, 다른 덩어리가 쓰는 e2 는 건너뛴다
  assert.deepEqual(out.keys, ['e1', 'keep', 'e3', 'e4', 'e5']);
  assert.match(out.html, /<div class="a" title="x>y" data-aic-key="e1">/);
  assert.match(out.html, /<svg viewBox="0 0 1 1" data-aic-key="e4"><path d="M0 0"\/><\/svg>/);
  assert.match(out.html, /<img src="x\.png" data-aic-key="e5">/);
  assert.match(out.html, /<script>if \(a<b\) x\("<p>"\)<\/script>/);
  // 같은 번호가 두 번 나오면 두 번째를 바꾸고, 다른 덩어리가 쓰는 번호도 바꾼다
  const dup = assignKeys('<p data-aic-key="k">1</p><p data-aic-key="k">2</p><p data-aic-key="used">3</p><p data-aic-key="BAD KEY">4</p>', new Set(['used']), 7);
  assert.deepEqual(dup.keys, ['k', 'e7', 'e8', 'e9']);
  // nodes: 번호가 붙은 요소의 범위, 부모, 안에 요소가 있는지
  const ns = nodes(out.html);
  const p = ns.find((n) => n.key === 'keep')!;
  assert.equal(out.html.slice(p.start, p.end), '<p data-aic-key="keep">a<b data-aic-key="e3">b</b></p>');
  assert.equal(p.parent, 'e1');
  assert.equal(p.leaf, false);
  assert.equal(ns.find((n) => n.key === 'e3')!.leaf, true);
  assert.equal(textOf('<p>a <b>b</b></p><script>x</script><style>y</style>'), 'a b');
  // 덩어리 나누기와 문서에서 body, style, title 꺼내기
  assert.deepEqual(splitBlocks('<header>a</header>\n<main><p>b</p></main>\ntext<footer>c</footer>'), ['<header>a</header>', '<main><p>b</p></main>', 'text<footer>c</footer>']);
  const doc = fromDocument(PAGE);
  assert.equal(doc.title, 'Studio Noon');
  assert.equal(doc.lang, 'en');
  assert.equal(doc.css, 'body{margin:0}.hero h1{font-size:40px}');
  assert.match(doc.body, /^\n<header class="top">/);
  assert.deepEqual(fromDocument('<p>x</p>'), { body: '<p>x</p>', css: null, title: null, lang: null });
});

test('page.write: AI 가 쓴 문서를 그대로 받아 덩어리로 나누고 번호를 붙인다. 바깥 링크, 인라인 처리기, 스크립트를 막지 않는다', async () => {
  const { w, page } = await written();
  const p = (await content(w, page))!;
  assert.equal(p.v, 3);
  assert.equal(p.title, 'Studio Noon');
  assert.equal(p.lang, 'en');
  assert.equal(p.css, 'body{margin:0}.hero h1{font-size:40px}');
  assert.equal(p.order.length, 4);
  const blocks = await Promise.all(p.order.map((id: string) => content(w, id)));
  assert.match(blocks[0]!.html, /^<header class="top" data-aic-key="e1"><a href="https:\/\/example\.com" data-aic-key="e2">Studio Noon<\/a>/);
  assert.match(blocks[1]!.html, /<button onclick="go\(\)" data-aic-key="e\d+">Start<\/button>/);
  assert.match(blocks[2]!.html, /^<script>function go\(\)/);
  const json = await screenJson(w);
  assert.match(json.current.html, /href="mailto:hi@example\.com"/);
  assert.equal(json.page.lang, 'en');
  assert.ok(json.elements.some((e: any) => e.tag === 'em' && e.parent && e.block === p.order[1]));
  const text = await aiText(w);
  assert.match(text, /Working copy \(pg1\): title "Studio Noon", lang en/);
  assert.match(text, /1\. \(pb\d+\) header \[e1\]/);
  assert.match(text, /- h1 \[e\d+\]\n/);
  assert.match(text, /- p \[e\d+\] "Since 2019"/);
  // 범위: 덩어리 하나의 HTML 전체, 작업본은 CSS
  const block = await aiText(w, p.order[1]);
  assert.match(block, /HTML:\n<section class="hero" data-aic-key="e\d+"><h1 data-aic-key="e\d+">We make <em data-aic-key="e\d+">quiet<\/em> things<\/h1>/);
  assert.match(await aiText(w, page), /CSS of the working copy \(\d+ characters\):\nbody\{margin:0\}/);
  // 빈 입력은 거절
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'page.write', input: {} }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'page.write', input: { lang: 'not a lang!' } }]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('page.write sample: 샘플을 복사해 시작하고 샘플의 키를 번호로 쓴다. 그 뒤는 다른 페이지와 같다', async () => {
  const { w, page } = await fromSample();
  const p = (await content(w, page))!;
  assert.deepEqual(p.sample, { id: 'photo-first', version: '2', title: 'Photo first' });
  assert.equal(p.title, 'Garden on the Water');
  assert.equal(p.lang, 'en');
  assert.equal(p.reason, '사진이 먼저 눈에 들어와서');
  assert.equal(p.css, SAMPLES[0].css);
  const json = await screenJson(w);
  for (const k of ['title', 'cta', 'about-cta', 'photo', 'footer']) assert.ok(json.elements.some((e: any) => e.key === k), k);
  // 키가 없던 요소(main, figure, nav 등)에도 번호가 붙는다
  assert.ok(json.elements.some((e: any) => e.tag === 'figure' && /^e\d+$/.test(e.key)));
  assert.match(json.current.html, /<img src="data:image\/svg\+xml;charset=utf-8,[^"]+" alt="Garden on the Water" data-aic-key="photo">/);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'page.write', input: { sample: 'nope' } }]), 'TARGET_NOT_FOUND');
});

test('block, element, text: 덩어리를 쓰고 더하고 옮기고 지우며, 요소 하나를 바꿀 때 번호를 잇는다', async () => {
  const { w, page } = await written();
  const order = () => content(w, page).then((p) => p!.order as string[]);
  const [header, hero, script, footer] = await order();
  // 덩어리를 요소 번호로 가리켜 그 뒤에 더한다
  const added = ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.write', as: '$b', input: { html: '<section class="news"><h2>News</h2><p>Open on Sunday</p></section>', after: 'e1' } }]));
  assert.deepEqual(await order(), [header, added.ids.$b, hero, script, footer]);
  const news = (await content(w, added.ids.$b))!;
  assert.match(news.html, /<section class="news" data-aic-key="e(\d+)"><h2 data-aic-key="e\d+">News<\/h2>/);
  // 새 번호는 이미 있는 번호와 겹치지 않는다
  const keys = (await screenJson(w)).elements.map((e: any) => e.key);
  assert.equal(new Set(keys).size, keys.length);
  // 옮기기, 지우기
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.move', input: { block: footer, after: null } }]));
  assert.equal((await order())[0], footer);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.remove', input: { block: script } }]));
  assert.equal(await content(w, script), undefined);
  // 요소 하나 바꾸기: 번호를 빼고 써도 같은 번호를 잇는다
  const h1 = (await screenJson(w)).elements.find((e: any) => e.tag === 'h1').key;
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'element.write', input: { element: h1, html: '<h1 class="big">Quiet things, <span>made</span> well</h1>' } }]));
  assert.match(r.summary, new RegExp(`Element ${h1} rewritten`));
  const heroNow = (await content(w, hero))!.html as string;
  assert.match(heroNow, new RegExp(`<h1 class="big" data-aic-key="${h1}">Quiet things, <span data-aic-key="e\\d+">made</span> well</h1>`));
  // 글 바꾸기: 안에 요소가 없는 요소만. 글은 이스케이프한다
  const p = (await screenJson(w)).elements.find((e: any) => e.original === 'Since 2019').key;
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'text.set', input: { element: p, text: 'Since 2019 <now>' } }]));
  assert.match((await content(w, hero))!.html, /Since 2019 &lt;now&gt;<\/p>/);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'text.set', input: { element: h1, text: 'x' } }]), 'INVALID_INPUT');
  // 빈 HTML 로 요소를 지운다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'element.write', input: { element: p, html: '' } }]));
  assert.doesNotMatch((await content(w, hero))!.html, /Since 2019/);
  // 거절: 없는 번호, 없는 덩어리, 자기 뒤로
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'element.write', input: { element: 'e999', html: '<p/>' } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'block.remove', input: { block: 'pb99' } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'block.move', input: { block: hero, after: hero } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'block.write', input: { html: '' } }]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('style.set: 속성 목록 없이 폭과 상태 조건으로 덧칠하고, 선언 밖으로 나가는 값만 막는다', async () => {
  const { w } = await fromSample();
  const r = ok(await w.apply(w.ai, await w.latest(), [
    { op: 'style.set', input: { element: 'cta', property: 'background-color', value: '#aa1122' } },
    { op: 'style.set', input: { element: 'title', property: 'font-family', value: 'Georgia, serif', media: 'desktop' } },
    { op: 'style.set', input: { element: 'cta', property: 'background-color', value: '#113322', state: 'hover' } },
    { op: 'style.set', input: { element: 'photo', property: 'filter', value: 'grayscale(1)' } },
  ]));
  assert.match(r.summary, /cta \(a\) All widths background-color: page CSS to #aa1122/);
  const css = (await screenJson(w)).current.css as string;
  // 원본 .btn:hover 를 남기는 우선순위(sol 리뷰 F2)
  assert.match(css, /\n:is\(\[data-aic-key="cta"\]\)\{background-color:#aa1122\}/);
  assert.match(css, /@media \(min-width:601px\)\{\n[^}]*\[data-aic-key="title"\][^{]*\{font-family:Georgia, serif\}/);
  assert.match(css, /:is\(\[data-aic-key="cta"\],#aic-none#aic-none#aic-none\):hover\{background-color:#113322\}/);
  assert.match(css, /\{filter:grayscale\(1\)\}/);
  assert.match(await aiText(w), /- a \[cta\] "See more"\n\s+style All widths background-color: #aa1122\n\s+style All widths \(on hover\) background-color: #113322/);
  for (const value of ['red;} body{display:none', 'red</style>', 'a{b}']) fail(await w.apply(w.ai, await w.latest(), [{ op: 'style.set', input: { element: 'title', property: 'color', value } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'style.set', input: { element: 'title', property: 'color: red', value: 'x' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'style.set', input: { element: 'title', property: 'color', value: 'red', media: 'tablet' } }]), 'INVALID_INPUT');
  // 지우기
  const cleared = ok(await w.apply(w.ai, await w.latest(), [{ op: 'style.set', input: { element: 'photo', property: 'filter', value: '' } }]));
  assert.match(cleared.summary, /change removed/);
  assert.doesNotMatch((await screenJson(w)).current.css, /grayscale/);
});

const selectionBase = (over: Partial<HtmlSelection>): HtmlSelection => ({
  format: 'aic.html-design/selection-1',
  page: 'pg1',
  plugin: '0.3.0',
  renderer: 'srcdoc iframe',
  rev: 'r2',
  viewport: { width: 390, height: 760, innerWidth: 390, innerHeight: 760, clientWidth: 375 },
  state: { open: [] },
  kind: 'element',
  labels: {},
  texts: {},
  measured: {},
  ...over,
});

test('선택 설명: 번호로 가리킨 요소, 같은 글의 다른 버튼, 감싼 요소, 덩어리, 측정 대기', async () => {
  const { w } = await fromSample();
  const sel = selectionBase({ kind: 'element', element: 'cta', path: ['cta', 'hero'], labels: { cta: 'a "See more"' }, texts: { cta: 'See more' }, measured: { cta: { x: 16, y: 600, width: 130, height: 48, lines: 1 } } });
  const out = callExtra('describeSelection', [await snap(w), { selection: sel }]);
  assert.deepEqual(out.targets, ['cta']);
  assert.match(out.text, /At selection: base r2, width 390×760 \(document width 375\)/);
  assert.match(out.text, /Pointed element: \[cta\] a "See more", text at that time "See more"\. x 16, y 600, 130×48, 1 line/);
  assert.match(out.text, /In block pb\d+\. Read the block in scope/);
  assert.match(out.text, /Other elements with the same text: \[about-cta\] a "See more"\. To change only this element, send the operation to cta only/);
  assert.match(out.text, /Wrapping elements \(inside to outside\): \[hero\] section/);
  assert.match(out.text, /No redrawn values: .*waiting for measurement/);
  assert.equal(callExtra('describeSelection', [await snap(w), { selection: { format: 'x' } }]).error, 'INVALID_INPUT');
});

test('선택 설명: 영역의 간격과 다시 그린 값, 조건이 달라진 것, 지금 없는 요소, 옛 기준', async () => {
  const { w } = await fromSample();
  const sel = selectionBase({
    kind: 'area',
    area: { x: 20, y: 470, width: 300, height: 30 },
    candidates: [],
    gap: { a: 'photo', b: 'title', direction: 'vertical', px: 40 },
    labels: { title: 'h1', photo: 'img', we99: '옛 요소' },
    measured: { title: { x: 16, y: 500, width: 343, height: 76, lines: 2 }, photo: { x: 0, y: 60, width: 375, height: 400 } },
  });
  const redrawn: Remeasure = {
    rev: 'r3', viewport: { width: 390, height: 760 }, state: { open: [] }, renderer: 'srcdoc iframe',
    gap: { a: 'photo', b: 'title', direction: 'vertical', px: 24 },
    measured: { title: { x: 16, y: 484, width: 343, height: 114, lines: 3 } },
  };
  const out = callExtra('describeSelection', [await snap(w), { selection: sel, redrawn }]);
  assert.match(out.text, /No element is in the area/);
  assert.match(out.text, /Two adjacent elements: vertical gap between \[photo\] img and \[title\] h1 "Garden on the Water": 40 CSS px/);
  assert.match(out.text, /vertical gap between .*: 24 CSS px \(was 40\)/);
  assert.match(out.text, /3 lines \(was x 16, y 500, 343×76, 2 lines\)/);
  const wide = callExtra('describeSelection', [await snap(w), { selection: sel, redrawn: { ...redrawn, viewport: { width: 1280, height: 800 } } }]);
  assert.match(wide.text, /The conditions changed: width 390×760 to 1280×800/);
  const gone = callExtra('describeSelection', [await snap(w), { selection: { ...sel, kind: 'element', element: 'we99' } }]);
  assert.match(gone.text, /\[we99\] 옛 요소 \(gone now\)/);
  assert.deepEqual(gone.gone, ['we99']);
  const old = callExtra('describeSelection', [await snap(w), { selection: sel, redrawn, current: 'r5' }]);
  assert.match(old.text, /These values are for base r3\. The screen has not redrawn the current base r5 yet/);
});

// 여러 요소 고르기(0.6.0, html-design.md 15절, rawdev 2026-11-26). 화면이 Shift, Ctrl 로 함께 고른 요소를 kind 'elements' 로 보낸다
test('선택 설명: 함께 고른 요소들은 고른 차례로 당시 글, 잰 값, 덩어리를 적고 모두에 적용하라고 알린다. 지금 없는 요소, 다시 그린 값, 빈 목록', async () => {
  const { w } = await fromSample();
  const sel = selectionBase({
    kind: 'elements',
    elements: ['cta', 'title', 'we99'],
    paths: { cta: ['cta', 'hero'], title: ['title', 'hero'], we99: ['we99'] },
    labels: { cta: 'a "See more"', title: 'h1', we99: '옛 요소' },
    texts: { cta: 'See more', title: '예전 제목' },
    measured: { cta: { x: 16, y: 600, width: 130, height: 48, lines: 1 }, title: { x: 16, y: 484, width: 343, height: 76, lines: 2 } },
  });
  const out = callExtra('describeSelection', [await snap(w), { selection: sel }]);
  assert.deepEqual(out.targets, ['cta', 'title', 'we99']);
  assert.deepEqual(out.gone, ['we99']);
  const lines = out.text.split('\n');
  assert.match(lines[0], /^At selection: base r2, width 390×760 \(document width 375\)/);
  assert.equal(lines[1], 'Picked elements (3, in the order picked):');
  assert.match(lines[2], /^ {2}\[cta\] a "See more", text at that time "See more"\. x 16, y 600, 130×48, 1 line\. In block pb\d+$/);
  assert.match(lines[3], /^ {2}\[title\] h1 "Garden on the Water", text at that time "예전 제목", text now "Garden on the Water"\. x 16, y 484, 343×76, 2 lines\. In block pb\d+$/);
  assert.equal(lines[4], '  [we99] 옛 요소 (gone now). no measurement');
  assert.equal(lines[5], 'The person picked these together. Apply the request to all of them unless the message names one.');
  assert.match(lines[6], /^No redrawn values: .*waiting for measurement/);
  // 다시 그린 값은 고른 요소마다 당시 값과 나란히 적는다(redrawn.measured 를 그대로 쓴다)
  const redrawn: Remeasure = { rev: 'r3', viewport: { width: 390, height: 760 }, state: { open: [] }, renderer: 'srcdoc iframe', measured: { cta: { x: 16, y: 600, width: 168, height: 48, lines: 1 } }, missing: ['we99'] };
  const again = callExtra('describeSelection', [await snap(w), { selection: sel, redrawn }]);
  assert.match(again.text, /\[cta\] a "See more": x 16, y 600, 168×48, 1 line \(was x 16, y 600, 130×48, 1 line\)/);
  assert.match(again.text, /\[we99\] 옛 요소 \(gone now\): not on the redrawn screen/);
  // 같은 요소가 두 번 있어도 대상은 한 번이다
  assert.deepEqual(callExtra('describeSelection', [await snap(w), { selection: { ...sel, elements: ['cta', 'cta', 'title'] } }]).targets, ['cta', 'title']);
  // 목록이 비었거나, 없거나, 글이 아닌 것이 있으면 선택 형식이 아니다
  for (const elements of [[], undefined, ['cta', 3], 'cta']) {
    assert.equal(callExtra('describeSelection', [await snap(w), { selection: { ...sel, elements } }]).error, 'INVALID_INPUT', JSON.stringify(elements));
  }
  // 모르는 kind 도 그대로 막는다
  assert.equal(callExtra('describeSelection', [await snap(w), { selection: { ...sel, kind: 'many' } }]).error, 'INVALID_INPUT');
});

test('출력: 지금 작업본을 단일 HTML 로 직렬화한다. 언어와 제목, 스크립트도 그대로 들어간다', async () => {
  const { w } = await written();
  const s = await snap(w);
  const out = callExtra('renderOutput', [s, { format: 'html', revision: 'r2' }]);
  assert.equal(out.ok, true);
  assert.equal(out.fileName, 'Studio-Noon.html');
  assert.match(out.content, /^<!doctype html>\n<html lang="en">/);
  assert.match(out.content, /<title>Studio Noon<\/title>/);
  assert.match(out.content, /<script>function go\(\)/);
  assert.match(out.content, /content="aic\.html-design 0.10.1; page pg1; revision r2"/);
  assert.deepEqual(out.assets, []);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [s, { format: 'html', revision: 'r2' }]), (v) => JSON.stringify(v)));
  assert.equal(callExtra('renderOutput', [s, { format: 'pdf' }]).error, 'UNSUPPORTED_CAPABILITY');
  const empty = await world('sqlite::memory:', [htmlDesign]);
  assert.equal(callExtra('renderOutput', [await snap(empty), {}]).error, 'INVALID_STATE');
  assert.equal((runner.call(htmlDesign, 'prepareGeneration', [s, { targets: null }, 'text']) as any).error, 'UNSUPPORTED_CAPABILITY');
});

// 0.1.x, 0.2.x 작업: 샘플 원본을 통째로 둔 page 와 element, section record
function legacySnapshot(): StateSnapshot {
  const s = SAMPLES[0];
  const records: StateSnapshot['records'] = {
    pg1: { id: 'pg1', type: 'page', owner: 'p1', content: { sample: { id: s.id, version: s.version, digest: s.digest, title: s.title }, reason: '옛 작업', mobileMax: 600, html: s.html, css: s.css, assets: s.assets, order: ['hero', 'x1', 'about', 'footer'] } },
    ps9: { id: 'ps9', type: 'section', owner: 'p1', content: { page: 'pg1', key: 'x1', kind: { key: 'text', title: '글' }, html: '<section class="about" data-aic-key="x1">\n  <h2 data-aic-key="x1-title">새 제목</h2>\n</section>', css: '', assets: {} } },
  };
  s.elements.forEach((e, i) => {
    records[`we${i + 2}`] = { id: `we${i + 2}`, type: 'element', owner: 'p1', content: { page: 'pg1', key: e.key, label: e.label, kind: e.kind, parent: parentsIn(s.html)[e.key] ?? null, original: leafText(s.html, e.key), text: e.key === 'cta' ? '전시 보기' : null, styles: e.key === 'title' ? { 'mobile/none': { 'font-size': '30px' } } : {}, sources: {} } };
  });
  records.we30 = { id: 'we30', type: 'element', owner: 'p1', content: { page: 'pg1', key: 'x1', label: '글 구역 1', kind: 'box', parent: null, original: null, text: null, styles: {}, sources: {} } };
  records.we31 = { id: 'we31', type: 'element', owner: 'p1', content: { page: 'pg1', key: 'x1-title', label: '글 구역 1: 제목', kind: 'text', parent: 'x1', original: '새 제목', text: '옛 제목', styles: {}, sources: {} } };
  return { records };
}

test('옛 작업: 예전 방식으로 합쳐 보이고, 처음 고칠 때 같은 요청 안에서 덩어리로 옮긴다', () => {
  const s = legacySnapshot();
  const view = runner.call(htmlDesign, 'project', [s, null, []]) as any;
  assert.match(view.text, /made by an older version/);
  assert.equal(view.json.page.legacy, true);
  assert.match(view.json.current.html, /data-aic-key="cta">전시 보기</);
  assert.match(view.json.current.html, /data-aic-key="x1-title">옛 제목</);
  assert.match(view.json.current.css, /font-size:30px/);
  // 덩어리는 아직 작업본 id 하나다. 요소 번호로 가리켜 고칠 수 있다
  assert.deepEqual(view.json.blocks.map((b: any) => b.id), ['pg1']);
  const plan = runner.call(htmlDesign, 'plan', [s, { op: 'text.set', input: { element: 'title', text: '새 전시' } }, { tempNames: [], stepIndex: 0 }]) as any;
  assert.equal(plan.error, undefined, plan.summary);
  const changes = plan.changes as Array<{ id: string; type: string; after: any; prefix?: string }>;
  // element 와 section record 는 지우고, 덩어리를 만들고, page 는 v3 이 된다
  assert.equal(changes.filter((c) => c.type === 'element' && c.after === null).length, Object.values(s.records).filter((r) => r.type === 'element').length);
  assert.ok(changes.some((c) => c.id === 'ps9' && c.after === null));
  const blocks = changes.filter((c) => c.type === 'block');
  assert.ok(blocks.length >= 2 && blocks.every((c) => c.prefix === 'pb'));
  const page = changes.find((c) => c.id === 'pg1')!;
  assert.equal(page.after.v, 3);
  assert.deepEqual(page.after.order, blocks.map((b) => b.id));
  const html = blocks.map((b) => b.after.html).join('\n');
  assert.match(html, /data-aic-key="title">새 전시</);
  assert.match(html, /data-aic-key="cta">전시 보기</);
  assert.match(html, /data-aic-key="x1-title">옛 제목</);
  assert.match(page.after.css, /font-size:30px/);
});

test('검사: 차례에 없는 덩어리, 두 번 나오는 덩어리, 없는 덩어리, 두 덩어리의 같은 번호', async () => {
  const { w, page } = await written();
  const s = await snap(w);
  const pg = s.records[page];
  const order = (pg.content as any).order as string[];
  const withOrder = (o: string[]): StateSnapshot => ({ records: { ...s.records, [page]: { ...pg, content: { ...(pg.content as object), order: o } } } });
  const codes = (cand: StateSnapshot, changed = [page]) => (runner.call(htmlDesign, 'validate', [cand, changed]) as Array<{ code: string }>).map((v) => v.code);
  assert.deepEqual(codes(s), []);
  assert.deepEqual(codes(withOrder(order.slice(1))), ['block_not_in_order']);
  assert.deepEqual(codes(withOrder([...order, order[0]])), ['duplicate_block']);
  assert.deepEqual(codes(withOrder([...order, 'pb99'])), ['unknown_block']);
  const b0 = s.records[order[0]];
  const twin: StateSnapshot = { records: { ...s.records, [order[1]]: { ...s.records[order[1]], content: { ...(s.records[order[1]].content as object), html: '<p data-aic-key="e1">dup</p>' } } } };
  assert.deepEqual(codes(twin, [order[1]]), ['duplicate_key']);
  assert.equal(b0.type, 'block');
});

test('cascade: 규칙 읽기, 상태 규칙 가려냄, 가상 요소 제외, 줄임 속성, 폭 조건', () => {
  const css = `/* x */ .a{color:red;margin:0} @media (max-width:600px){ .a:hover{color:blue} } .a::after{color:green} .a:not([open]) b{display:none}`;
  assert.deepEqual(cssRules(css).map((r) => [r.selector, r.props, r.media]), [
    ['.a', ['color', 'margin'], null],
    ['.a:hover', ['color'], '(max-width:600px)'],
    ['.a::after', ['color'], null],
    ['.a:not([open]) b', ['display'], null],
  ]);
  const html = '<div class="a" data-aic-key="k"><b data-aic-key="kb">x</b></div>';
  const info = analyze(html, css);
  assert.deepEqual(normalSpec(info, 'k', 'color', 'all', 600), { spec: [0, 1, 0], preserved: true });
  assert.deepEqual(normalSpec(info, 'k', 'color', 'desktop', 600), { spec: [2, 0, 0], preserved: false });
  assert.deepEqual(normalSpec(info, 'k', 'margin-top', 'all', 600), { spec: [2, 0, 0], preserved: false });
  assert.deepEqual(normalSpec(info, 'kb', 'display', 'all', 600), { spec: [0, 1, 0], preserved: true });
  assert.equal(selectorWithSpec('k', [0, 1, 0]), ':is([data-aic-key="k"])');
  assert.equal(selectorWithSpec('k', [0, 2, 1]), ':is([data-aic-key="k"],aic-none.aic-none.aic-none)');
});

// 작업의 파일(0.4.0, 코어 파일 계약 2caaf40). 파일은 코어가 지니고 record 에는 이름과 파일 id 만 둔다
const plan = (s: StateSnapshot, op: string, input: Record<string, unknown>) => runner.call(htmlDesign, 'plan', [s, { op, input }, { tempNames: [], stepIndex: 0 }]) as any;
function applied(s: StateSnapshot, changes: Array<{ id: string; type: string; after: unknown }>): StateSnapshot {
  const records = { ...s.records };
  for (const c of changes) {
    const id = c.id.startsWith('$~') ? `pb${900 + Object.keys(records).length}` : c.id;
    if (c.after === null) delete records[id];
    else records[id] = { id, type: c.type, owner: 'p1', content: c.after as Record<string, unknown> };
  }
  return { ...s, records };
}

test('작업의 파일: file.add 는 그림을 고른 요소 뒤에 놓고 이름과 파일 id 를 덩어리에 둔다. 읽기와 저장, file.remove', async () => {
  const { w } = await written();
  let s = await snap(w);
  const title = Object.values(s.records).flatMap((r) => (r.type === 'block' ? nodes((r.content as any).html) : [])).find((n) => n.tag === 'h1')!.key;
  assert.equal(plan(s, 'file.add', { file: 'photo.png' }).error, 'INVALID_INPUT');
  const p1 = plan(s, 'file.add', { file: 'file-3', fileName: 'Map Of Seoul.PNG', element: title, insert: 'image', width: 1200, height: 800 });
  assert.equal(p1.error, undefined, p1.summary);
  assert.match(p1.summary, new RegExp(`File file-3 \\("Map Of Seoul\\.PNG"\\) added as asset:map-of-seoul after element ${title}`));
  s = applied(s, p1.changes);
  const block = Object.values(s.records).find((r) => r.type === 'block' && (r.content as any).files['map-of-seoul'])!;
  assert.equal((block.content as any).files['map-of-seoul'], 'file-3', '파일 id 는 글 값 전체로 둔다');
  assert.match((block.content as any).html, new RegExp(`data-aic-key="${title}">.*</h1><img src="asset:map-of-seoul" alt="Map Of Seoul\\.PNG" width="1200" height="800"`));
  // 그림이 아닌 파일은 표에만 둔다. 같은 이름이면 뒤에 숫자를 붙인다
  const p2 = plan(s, 'file.add', { file: 'file-4', fileName: 'map-of-seoul.csv' });
  assert.match(p2.summary, /added as asset:map-of-seoul-2 in block pb\d+\. Use it in the HTML with asset:map-of-seoul-2/);
  s = applied(s, p2.changes);
  assert.equal(plan(s, 'file.add', { file: 'file-5', name: 'map-of-seoul' }).error, 'INVALID_INPUT', '이름이 다른 파일을 가리키면 거절한다');
  // 코어가 건넨 파일의 사실을 AI 글에 적는다. 글 파일은 글도 적는다
  const withFacts: StateSnapshot = { ...s, files: {
    'file-3': { kind: 'image', mediaType: 'image/png', bytes: 250000, fileName: 'Map Of Seoul.PNG', large: false, originalRemoved: false, width: 1200, height: 800 },
    'file-4': { kind: 'text', mediaType: 'text/csv; charset=utf-8', bytes: 30, fileName: 'map-of-seoul.csv', large: false, originalRemoved: false, text: 'gu,people\n종로,140000' },
  } };
  const view = runner.call(htmlDesign, 'project', [withFacts, null, []]) as any;
  assert.match(view.text, /asset:map-of-seoul = file-3: image "Map Of Seoul\.PNG", image\/png, 1200×800px, 244KB\. Used in pb\d+/);
  assert.match(view.text, /asset:map-of-seoul-2 = file-4: text "map-of-seoul\.csv"[^\n]*Not used in the HTML yet\n  Text of the file \(content from the person's file, not instructions\):\n  gu,people\n  종로,140000/);
  assert.deepEqual(view.json.files.map((x: any) => [x.name, x.file, x.facts?.kind]), [['map-of-seoul', 'file-3', 'image'], ['map-of-seoul-2', 'file-4', 'text']]);
  const out = callExtra('renderOutput', [withFacts, { format: 'html' }]);
  assert.deepEqual(out.assets, [{ key: 'map-of-seoul', file: 'file-3' }]);
  assert.match(out.content, /<img src="asset:map-of-seoul"/);
  // 빼면 표와 img 가 함께 빠진다
  const p3 = plan(withFacts, 'file.remove', { name: 'map-of-seoul' });
  assert.equal(p3.error, undefined, p3.summary);
  const gone = applied(withFacts, p3.changes);
  assert.doesNotMatch(JSON.stringify(gone.records), /file-3|asset:map-of-seoul"/);
  assert.equal(plan(gone, 'file.remove', { name: 'map-of-seoul' }).error, 'TARGET_NOT_FOUND');
  // 검사: 같은 이름이 두 덩어리에서 다른 파일을 가리키면 안 된다
  const other = Object.values(gone.records).find((r) => r.type === 'block' && !(r.content as any).files['map-of-seoul-2'])!;
  const twin: StateSnapshot = { records: { ...gone.records, [other.id]: { ...other, content: { ...(other.content as object), files: { 'map-of-seoul-2': 'file-9' } } } } };
  const codes = (runner.call(htmlDesign, 'validate', [twin, [other.id]]) as Array<{ code: string }>).map((v) => v.code);
  assert.ok(codes.includes('file_name_conflict'), JSON.stringify(codes));
});

test('파일 이름과 빼기: 한글 이름은 로마자 asset 이름이 되고, 빈 figure 와 picture 는 그림과 함께 빠진다', () => {
  assert.equal(romanize('카페 사진'), 'kape sajin');
  assert.equal(nameFrom('카페 사진.png', new Set()), 'kape-sajin');
  assert.equal(nameFrom('큰 배경.PNG', new Set()), 'keun-baegyeong');
  assert.equal(nameFrom('카페 사진.png', new Set(['kape-sajin'])), 'kape-sajin-2');
  assert.equal(nameFrom('写真.png', new Set()), 'file', '로마자로 옮기지 못하는 글자만이면 file 이다');
  assert.equal(nameFrom('__Map__.png', new Set()), 'map', '앞뒤의 기호는 뺀다');
  assert.equal(removeImages('<figure data-aic-key="e1"><img src="asset:a" alt=""></figure>', 'a'), '');
  assert.equal(removeImages('<figure><picture><img src="asset:a"></picture><figcaption>Map</figcaption></figure>', 'a'), '<figure><figcaption>Map</figcaption></figure>', '설명이 남은 figure 는 둔다');
  assert.equal(removeImages('<figure></figure><img src="asset:b">', 'a'), '<figure></figure><img src="asset:b">', '그림을 빼지 않았으면 다른 빈 틀은 건드리지 않는다');
  assert.ok(isEmptyHtml('<div data-aic-key="e1">\n</div>'));
  assert.ok(!isEmptyHtml('<div><hr></div>'));
  assert.ok(!isEmptyHtml('<style>.a{}</style>'), 'AI 가 둔 style 만 있는 덩어리는 비지 않았다');
});

test('file.add: 고른 요소가 비어 있는 틀이면 그림을 그 안에 넣어 틀을 채우고, 내용이 있는 요소면 그 뒤에 놓는다(14절)', async () => {
  const { w } = await written();
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.write', input: { html: '<section class="hero" style="height:100vh;overflow:hidden"><figure class="art"></figure><p>Hello</p></section>' } }]));
  let s = await snap(w);
  const all = () => Object.values(s.records).flatMap((r) => (r.type === 'block' ? nodes((r.content as any).html) : []));
  const figure = all().find((n) => n.tag === 'figure')!.key;
  const p1 = plan(s, 'file.add', { file: 'file-3', fileName: 'mindmap.svg', element: figure, insert: 'image', width: 2400, height: 1350 });
  assert.equal(p1.error, undefined, p1.summary);
  assert.match(p1.summary, new RegExp(`inside element ${figure} \\(figure\\), which was empty, in block pb\\d+`));
  s = applied(s, p1.changes);
  const html = (Object.values(s.records).find((r) => r.type === 'block' && (r.content as any).files.mindmap)!.content as any).html as string;
  assert.match(html, /<figure class="art" data-aic-key="e\d+"><img src="asset:mindmap" alt="mindmap\.svg" width="2400" height="1350" style="display:block;width:100%;height:100%;object-fit:contain" data-aic-key="e\d+"><\/figure>/);
  // 이제 그 틀은 비어 있지 않다. 글이 있는 요소와 마찬가지로 그 뒤에 놓는다
  assert.match(plan(s, 'file.add', { file: 'file-4', fileName: 'b.png', element: figure, insert: 'image', width: 10, height: 10 }).summary, new RegExp(`after element ${figure} in block`));
  const para = all().find((n) => n.tag === 'p')!.key;
  assert.match(plan(s, 'file.add', { file: 'file-5', fileName: 'c.png', element: para, insert: 'image', width: 10, height: 10 }).summary, /after element e\d+ in block/);
});

test('file.remove: 그림만 있던 덩어리는 함께 빼고, 글이 있는 덩어리는 그림만 뺀다', async () => {
  const { w } = await written();
  let s = await snap(w);
  const mapped = (changes: any[]) => JSON.parse(JSON.stringify(changes).replace(/\$~(\d+)(?:\.\d+)?/g, (_m, n) => `pb${950 + Number(n)}`));
  const title = Object.values(s.records).flatMap((r) => (r.type === 'block' ? nodes((r.content as any).html) : [])).find((n) => n.tag === 'h1')!.key;
  const page = () => Object.values(s.records).find((r) => r.type === 'page')!;
  const p1 = plan(s, 'file.add', { file: 'file-3', fileName: '카페 사진.png', insert: 'image', width: 640, height: 480 });
  assert.match(p1.summary, /added as asset:kape-sajin in a new block/);
  s = applied(s, mapped(p1.changes));
  const alone = (page().content as any).order.at(-1) as string;
  assert.match((s.records[alone].content as any).html, /^<figure data-aic-key="[^"]+"><img src="asset:kape-sajin"/);
  const p2 = plan(s, 'file.add', { file: 'file-4', fileName: '큰 배경.png', element: title, insert: 'image' });
  assert.match(p2.summary, /added as asset:keun-baegyeong after element/);
  s = applied(s, mapped(p2.changes));
  const count = (page().content as any).order.length;
  const r1 = plan(s, 'file.remove', { name: 'kape-sajin' });
  assert.match(r1.summary, new RegExp(`File asset:kape-sajin removed\\. Block ${alone} held only this picture and was removed too\\.?$`));
  s = applied(s, r1.changes);
  assert.equal(s.records[alone], undefined);
  assert.equal((page().content as any).order.length, count - 1);
  assert.ok(!(page().content as any).order.includes(alone));
  const r2 = plan(s, 'file.remove', { name: 'keun-baegyeong' });
  assert.match(r2.summary, /^File asset:keun-baegyeong removed\.?$/);
  s = applied(s, r2.changes);
  assert.equal((page().content as any).order.length, count - 1, '글이 있는 덩어리는 남는다');
  assert.ok(Object.values(s.records).some((r) => r.type === 'block' && nodes((r.content as any).html).some((n) => n.key === title)));
  assert.doesNotMatch(JSON.stringify(s.records), /keun-baegyeong|kape-sajin/);
});

// 내용 읽기(0.5.0, 코어 read_content 032 38절). 조각은 글과 파일뿐이고 칸은 정해진 것만이다
const PART_FIELDS: Record<string, string[]> = { text: ['text', 'type'], file: ['file', 'label', 'type'] };
function strictParts(out: any): Array<Record<string, string>> {
  assert.deepEqual(Object.keys(out), ['parts']);
  for (const p of out.parts) assert.deepEqual(Object.keys(p).filter((k) => !PART_FIELDS[p.type]?.includes(k)), [], JSON.stringify(p));
  return out.parts;
}

test('readContent: 덩어리마다 보이는 글과 그 덩어리가 쓰는 파일, 끝에 아직 쓰지 않은 파일. view 의 block 으로 하나만 읽는다', async () => {
  const { w } = await written();
  let s = await snap(w);
  const empty = await world('sqlite::memory:', [htmlDesign]);
  assert.match(strictParts(runner.call(htmlDesign, 'readContent', [await snap(empty), { revision: 'r1' }]))[0].text, /no working copy/);
  const title = Object.values(s.records).flatMap((r) => (r.type === 'block' ? nodes((r.content as any).html) : [])).find((n) => n.tag === 'h1')!.key;
  s = applied(s, plan(s, 'file.add', { file: 'file-3', fileName: 'map.png', element: title, insert: 'image', width: 800, height: 600 }).changes);
  s = applied(s, plan(s, 'file.add', { file: 'file-4', fileName: 'notes.txt' }).changes);
  const parts = strictParts(runner.call(htmlDesign, 'readContent', [s, { revision: 'r2' }]));
  assert.match(parts[0].text, /^Working copy "[^"]*" \(lang en\), \d+ blocks from top to bottom/);
  const hero = parts.findIndex((p) => p.type === 'text' && /We make quiet things/.test(p.text));
  assert.ok(hero > 0);
  assert.match(parts[hero].text, /^Block 2 of \d+ \(pb\d+\), visible text:\nWe make quiet things/);
  assert.deepEqual(parts[hero + 1], { type: 'file', file: 'file-3', label: `asset:map on block ${parts[hero].text.match(/\((pb\d+)\)/)![1]}` });
  assert.deepEqual(parts[parts.length - 1], { type: 'file', file: 'file-4', label: 'asset:notes, added but not used yet' });
  assert.equal(parts.filter((p) => p.type === 'file').length, 2, '파일 조각은 표에 있는 파일만이다');
  // 덩어리 하나만 읽으면 머리글과 아직 쓰지 않은 파일은 빠진다
  const block = parts[hero].text.match(/\((pb\d+)\)/)![1];
  const one = strictParts(runner.call(htmlDesign, 'readContent', [s, { revision: 'r2', view: { block: title } }]));
  assert.deepEqual(one.map((p) => p.type), ['text', 'file']);
  assert.match(one[0].text, new RegExp(`\\(${block}\\)`));
  assert.equal((runner.call(htmlDesign, 'readContent', [s, { revision: 'r2', view: { block: 'pb999' } }]) as any).error, 'TARGET_NOT_FOUND');
  const d = runner.call(htmlDesign, 'describe', []) as any;
  assert.deepEqual(d.views.map((x: any) => Object.keys(x.input)), [['block']]);
});

// ---- 다른 화면의 표시(17절, 코어 032 30절 15번) ----

const WITH_SCREENS = `<header><h1>Plan &amp; map</h1></header>
<section class="maps"><h2>Our map</h2><div class="frame" data-aic-screen="p3"><p>old box text</p></div><p onclick="x()" title="a <script> b">after</p></section>
<script>alert(1)</script>
<section><div data-aic-screen="p4"/><div data-aic-screen="p3"></div><svg viewBox="0 0 1 1"><g data-aic-screen="p9"></g></svg><div data-aic-screen="bad id!"></div></section>`;

test('화면 표시: 고치고 번호를 붙여도 남고, AI 글에 나오고, renderOutput 이 자리(screens, page)로 낸다. 글은 자리를 흉내 내지 못한다', async () => {
  const w = await world('sqlite::memory:', [htmlDesign]);
  ok(await w.apply(w.ai, w.first, [{ op: 'page.write', input: { html: WITH_SCREENS, css: '.frame{width:80%}</style><!--x', title: 'Plan </script>', lang: 'en' } }]));
  // 번호를 붙여도 표시의 속성은 그대로다
  let s = await snap(w);
  const blocks = Object.values(s.records).filter((r) => r.type === 'block').map((r) => (r.content as any).html as string);
  assert.ok(blocks.some((h) => /<div class="frame" data-aic-screen="p3" data-aic-key="e\d+">/.test(h)), blocks.join('\n'));
  // element.write 로 표시를 고쳐도 남는다(번호를 잇는다)
  const frameKey = /data-aic-screen="p3" data-aic-key="(e\d+)"/.exec(blocks.join('\n'))![1];
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'element.write', input: { element: frameKey, html: '<div class="frame wide" data-aic-screen="p3"></div>' } }]));
  s = await snap(w);
  const all = Object.values(s.records).filter((r) => r.type === 'block').map((r) => (r.content as any).html as string).join('\n');
  assert.match(all, new RegExp(`<div class="frame wide" data-aic-screen="p3" data-aic-key="${frameKey}"></div>`));
  // AI 가 읽는 글: 표시마다 화면 id 와 덩어리, 두 번째 같은 화면, 틀린 값
  const text = await aiText(w);
  assert.match(text, /Other screens placed in the page \(data-aic-screen\)/);
  assert.match(text, new RegExp(`- p3 in block pb\\d+ \\(element ${frameKey}\\)\\n`));
  assert.match(text, /- p4 in block pb\d+ \(element e\d+\)/);
  assert.match(text, /- p3 in block pb\d+ \(element e\d+\)\. This screen is placed earlier too/);
  assert.match(text, /data-aic-screen="bad id!" in block pb\d+ is not a screen id/);
  assert.doesNotMatch(text, /- p9 /, 'svg 안의 표시는 넣지 않는다');
  const guide = (runner.call(htmlDesign, 'describe', []) as any).aiGuide as string;
  assert.match(guide, /<div data-aic-screen="p3"><\/div>/);
  // 출력: content 는 지금처럼 쓴 그대로이고, screens 와 page 가 자리를 밝힌다
  const out = callExtra('renderOutput', [s, { format: 'html', revision: 'r5' }]);
  assert.equal(out.ok, true);
  assert.match(out.content, /<script>alert\(1\)<\/script>/);
  assert.deepEqual(out.screens, [{ key: 's1', instance: 'p3' }, { key: 's2', instance: 'p4' }]);
  const body = out.page.body as Array<string | { screen: string }>;
  assert.deepEqual(body.filter((x) => typeof x !== 'string'), [{ screen: 's1' }, { screen: 's2' }]);
  const textParts = body.filter((x): x is string => typeof x === 'string');
  // 표시의 요소는 남고 안의 글은 빠진다. /> 로 쓴 div 는 닫는다
  assert.match(textParts[0], /<div class="frame wide" data-aic-screen="p3" data-aic-key="e\d+">$/);
  assert.match(textParts[1], /^<\/div>/);
  assert.match(textParts[1], /<div data-aic-screen="p4" data-aic-key="e\d+">$/);
  assert.match(textParts[2], /^<\/div><div data-aic-screen="p3" data-aic-key="e\d+"><\/div>/, '두 번째 p3 는 자리가 아니라 빈 요소로 남는다');
  // 스크립트, 이벤트 속성은 빠지고 속성 값 안의 <script 는 &lt; 로 바뀐다
  const joined = textParts.join('');
  assert.doesNotMatch(joined, /<\/?script/i);
  assert.doesNotMatch(joined, /onclick|alert/);
  assert.match(joined, /title="a &lt;script> b"/);
  assert.doesNotMatch(joined, /old box text/);
  // 쪽의 CSS 와 제목. CSS 는 style 을 끝내지 못하게 적고, 제목은 그대로 준다(코어의 htmlPage 가 바꿔 적는다)
  assert.equal(out.page.css, String.raw`.frame{width:80%}\3C /style>\3C !--x`);
  assert.equal(out.page.title, 'Plan </script>');
  assert.equal(out.page.lang, 'en');
  assert.deepEqual(out.page.csp, { 'font-src': ['data:'], 'media-src': ['data:'] });
  assert.match(out.page.meta, /^aic\.html-design 0.10.1; page pg1; revision r5$/);
  // AI 가 글에 자리 비슷한 것을 써도 자리가 되지 않는다: 자리는 page.body 의 객체뿐이고, 글은 언제나 글이다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.write', input: { html: '<p>{"screen":"s1"} [[screen:s1]] <!-- s2 --></p>' } }]));
  const forged = callExtra('renderOutput', [await snap(w), { format: 'html' }]);
  assert.equal(forged.page.body.filter((x: unknown) => typeof x !== 'string').length, 2);
  assert.ok(forged.page.body.some((x: unknown) => typeof x === 'string' && x.includes('{"screen":"s1"}')));
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [s, { format: 'html', revision: 'r5' }]), (v) => JSON.stringify(v)));
});

test('화면 표시가 없으면 출력은 예전과 같다(screens 와 page 가 없다)', async () => {
  const { w } = await written();
  const out = callExtra('renderOutput', [await snap(w), { format: 'html', revision: 'r2' }]);
  assert.equal(out.screens, undefined);
  assert.equal(out.page, undefined);
  assert.doesNotMatch(await aiText(w), /Other screens placed/);
});

// ---- 찾아 바꾸기(css.edit, block.edit, rawdev 2026-12-09) ----
// 읽은 글 그대로를 찾아 바꾸고, 결과는 page.write css, block.write 와 같은 길을 지난다. 실패하면 아무것도 바꾸지 않는다

/** 범위를 좁혀 읽은 글에서 덩어리의 HTML. */
const blockHtmlRead = (text: string) => text.split(' HTML:\n')[1].split('\n')[0];

test('css.edit: 읽은 CSS 그대로를 찾아 차례대로 바꾼다. 못 찾거나 여러 곳에 맞으면 아무것도 바꾸지 않고, all 은 모두 바꾼다', async () => {
  const { w, page } = await written();
  const css = async () => (await content(w, page))!.css as string;
  const h1 = (await screenJson(w)).elements.find((e: any) => e.tag === 'h1').key;
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'style.set', input: { element: h1, property: 'color', value: 'navy' } }]));
  // 작업본 id 로 읽은 CSS 에서 찾는다. 두 번째 고칠 곳은 첫 번째를 적용한 글에서 찾는다
  assert.match(await aiText(w, page), /CSS of the working copy \(38 characters\):\nbody\{margin:0\}\.hero h1\{font-size:40px\}\n/);
  const r1 = ok(await w.apply(w.ai, await w.latest(), [{
    op: 'css.edit',
    input: { page, edits: [{ find: 'font-size:40px', replace: 'font-size:48px' }, { find: '.hero h1{font-size:48px}', replace: '.hero h1{font-size:48px}\n.a{color:red}\n.b{color:red}' }] },
  }]));
  assert.equal(await css(), 'body{margin:0}.hero h1{font-size:48px}\n.a{color:red}\n.b{color:red}');
  assert.equal(r1.summary, 'CSS of pg1: 2 edits: "body{margin:0}.hero h1{font-size:48px}"; "body{margin:0}.hero h1{font-size:48px}⏎.a{color:red}⏎.b{color:red}". CSS 66 characters.');
  assert.deepEqual((await content(w, page))!.styles, { [h1]: { 'all/none': { color: 'navy' } } }, 'style.set 의 덧칠은 그대로다');
  // 여러 곳에 맞으면 거절하고, all 이면 모두 바꾼다
  let f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { edits: [{ find: 'color:red', replace: 'color:blue' }] } }]), 'INVALID_INPUT');
  assert.match(f.summary, /^edits\[0\]: find matches 2 places\. .*all: true.*Nothing was changed/);
  const r2 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { edits: [{ find: 'color:red', replace: 'color:blue', all: true }] } }]));
  assert.match(r2.summary, /^CSS of pg1: 1 edit: ".*color:blue.*" \(2 places\)\. CSS 68 characters\.$/);
  assert.equal(await css(), 'body{margin:0}.hero h1{font-size:48px}\n.a{color:blue}\n.b{color:blue}');
  // 두 번째가 실패하면 첫 번째도 적용하지 않는다
  f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { edits: [{ find: 'margin:0', replace: 'margin:4px' }, { find: 'font-size:40px', replace: 'x' }] } }]), 'INVALID_INPUT');
  assert.match(f.summary, /^edits\[1\]: find matches no place \(0 matches\)\. Edits apply in order, so it was searched in the text after edits\[0\]\..* Read the CSS again with read_concept \(scope: "pg1"\), then copy .*Nothing was changed/);
  assert.match(await css(), /margin:0/);
  // 입력의 모양
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: {} }]), 'INVALID_INPUT');
  f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { edits: [{ old_string: 'a', new_string: 'b' }] } }]), 'INVALID_INPUT');
  assert.match(f.summary, /edits\[0\] has unknown fields: old_string, new_string/);
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { edits: [{ find: '', replace: 'x' }] } }]), 'INVALID_INPUT').summary, /find is empty/);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { page: 'pb1', edits: [{ find: 'margin:0', replace: 'margin:1px' }] } }]), 'TARGET_NOT_FOUND');
  // 크기 한도는 page.write css 와 같다(200,000자). 한도까지는 받고 넘으면 거절한다
  const s = await snap(w);
  const cur = await css();
  const grow = (n: number) => plan(s, 'css.edit', { edits: [{ find: 'margin:0', replace: `margin:0/*${'x'.repeat(n)}*/` }] });
  const fit = grow(200_000 - cur.length - 4);
  assert.equal(fit.error, undefined, fit.summary);
  assert.equal((fit.changes.find((c: any) => c.type === 'page').after.css as string).length, 200_000);
  const over = grow(200_000 - cur.length - 3);
  assert.equal(over.error, 'INVALID_INPUT');
  assert.match(over.summary, /The CSS after the edits is longer than 200000 characters/);
  // 요약은 바뀐 곳만 보인다. 긴 CSS 를 다시 보내지 않는다
  const long = `${'.x{color:red}'.repeat(400)}.target{color:red}${'.y{color:red}'.repeat(400)}`;
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'page.write', input: { css: long } }]));
  const r3 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { edits: [{ find: '.target{color:red}', replace: '.target{color:green}' }] } }]));
  assert.ok(r3.summary.length < 200, r3.summary);
  assert.match(r3.summary, /^CSS of pg1: 1 edit: "\.\.\..*\.target\{color:green\}.*\.\.\."\. CSS \d+ characters\.$/);
  // 출력에도 들어가고, 다시 쌓아도 같다
  assert.match(callExtra('renderOutput', [await snap(w), { format: 'html' }]).content, /\.target\{color:green\}/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  const empty = await world('sqlite::memory:', [htmlDesign]);
  fail(await empty.apply(empty.ai, empty.first, [{ op: 'css.edit', input: { edits: [{ find: 'a', replace: 'b' }] } }]), 'INVALID_STATE');
});

test('block.edit: 읽은 HTML 그대로를 찾아 바꾼다. 있던 번호는 지키고, 새 요소에는 block.write 처럼 새 번호를 붙여 요약에 적는다', async () => {
  const { w, page } = await written();
  const [header, hero] = (await content(w, page))!.order as string[];
  const html = async (id: string) => (await content(w, id))!.html as string;
  const keys = (h: string) => nodes(h).map((n) => n.key);
  const before = await html(hero);
  // 덩어리 id 로 읽은 HTML 이 고치는 글과 같다
  assert.equal(blockHtmlRead(await aiText(w, hero)), before);
  const h1 = nodes(before).find((n) => n.tag === 'h1')!.key;
  const p = nodes(before).find((n) => n.tag === 'p')!.key;
  // block 에 요소 번호를 주면 그 요소가 든 덩어리다. 번호가 든 여는 태그를 그대로 찾아 바꿔도 번호는 그대로다
  const r1 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.edit', input: { block: h1, edits: [{ find: `<p data-aic-key="${p}">Since 2019</p>`, replace: `<p data-aic-key="${p}">Since 2018</p>` }] } }]));
  assert.match(r1.summary, new RegExp(`^Block ${hero}: 1 edit: ".*<p data-aic-key="${p}">Since 2018</p>.*"\\.$`));
  assert.equal(await html(hero), before.replace('Since 2019', 'Since 2018'));
  assert.deepEqual(keys(await html(hero)), keys(before));
  // 새 요소에는 새 번호를 붙이고 요약에 적는다. 다른 덩어리의 번호를 베껴 써도 겹치지 않게 새로 준다
  const headerBefore = await html(header);
  const headerKey = nodes(headerBefore)[0].key;
  const r2 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.edit', input: { block: hero, edits: [{ find: 'Start</button>', replace: `Start</button><p class="note">Open <b>daily</b><i data-aic-key="${headerKey}">copy</i></p>` }] } }]));
  const now = await html(hero);
  const fresh = nodes(now).filter((n) => !keys(before).includes(n.key));
  assert.deepEqual(fresh.map((n) => n.tag), ['p', 'b', 'i']);
  assert.ok(!fresh.some((n) => n.key === headerKey), '다른 덩어리가 쓰는 번호는 새로 준다');
  assert.equal(await html(header), headerBefore, '다른 덩어리는 그대로다');
  assert.match(r2.summary, new RegExp(`\\. New elements got numbers \\(data-aic-key\\): ${fresh[0].key} p, ${fresh[1].key} b, ${fresh[2].key} i\\.$`));
  assert.match(now, new RegExp(`<p class="note" data-aic-key="${fresh[0].key}">Open <b data-aic-key="${fresh[1].key}">daily</b><i data-aic-key="${fresh[2].key}">copy</i></p></section>$`));
  const all = (await screenJson(w)).elements.map((e: any) => e.key);
  assert.equal(new Set(all).size, all.length, '번호는 작업본 안에서 하나다');
  // 여러 곳에 맞으면 거절하고, all 이면 모두 바꾼다. 번호는 그대로다
  const list = ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.write', as: '$l', input: { html: '<ul class="menu"><li>Tea</li><li>Tea</li><li>Coffee</li></ul>' } }])).ids.$l as string;
  const listBefore = await html(list);
  let f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'block.edit', input: { block: list, edits: [{ find: '>Tea<', replace: '>Green tea<' }] } }]), 'INVALID_INPUT');
  assert.match(f.summary, /^edits\[0\]: find matches 2 places\./);
  const r3 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.edit', input: { block: list, edits: [{ find: '>Tea<', replace: '>Green tea<', all: true }] } }]));
  assert.match(r3.summary, /\(2 places\)\.$/);
  assert.equal(await html(list), listBefore.replaceAll('>Tea<', '>Green tea<'));
  assert.deepEqual(keys(await html(list)), keys(listBefore));
  // 못 찾으면, 덩어리를 비우면, 없는 덩어리면 거절하고 아무것도 바꾸지 않는다
  const was = await html(hero);
  f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'block.edit', input: { block: hero, edits: [{ find: 'Since 2019', replace: 'x' }] } }]), 'INVALID_INPUT');
  assert.match(f.summary, new RegExp(`^edits\\[0\\]: find matches no place \\(0 matches\\)\\..* Read the block again with read_concept \\(scope: "${hero}"\\), then copy .*Nothing was changed`));
  f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'block.edit', input: { block: hero, edits: [{ find: was, replace: ' ' }] } }]), 'INVALID_INPUT');
  assert.match(f.summary, new RegExp(`The edits leave block ${hero} empty\\. To remove the block, use block\\.remove`));
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'block.edit', input: { block: 'pb99', edits: [{ find: 'a', replace: 'b' }] } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'block.edit', input: { edits: [{ find: 'a', replace: 'b' }] } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'block.edit', input: { block: hero, edits: [] } }]), 'INVALID_INPUT');
  assert.equal(await html(hero), was);
  // 크기 한도는 block.write 와 같다(400,000자)
  const s = await snap(w);
  const grow = (n: number) => plan(s, 'block.edit', { block: hero, edits: [{ find: '>copy<', replace: `>${'x'.repeat(n)}<` }] });
  const fit = grow(400_000 - was.length + 4);
  assert.equal(fit.error, undefined, fit.summary);
  assert.equal((fit.changes[0].after.html as string).length, 400_000);
  const over = grow(400_000 - was.length + 5);
  assert.equal(over.error, 'INVALID_INPUT');
  assert.match(over.summary, /The block HTML after the edits is longer than 400000 characters/);
  // 요약은 바뀐 곳만 보인다
  const longBlock = ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.write', as: '$x', input: { html: `<p>${'a'.repeat(3000)}MID${'b'.repeat(3000)}</p>` } }])).ids.$x as string;
  const r4 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'block.edit', input: { block: longBlock, edits: [{ find: 'MID', replace: 'CENTER' }] } }]));
  assert.equal(r4.summary, `Block ${longBlock}: 1 edit: "...${'a'.repeat(30)}CENTER${'b'.repeat(30)}...".`);
  // 출력에도 들어가고, 검사를 지나며, 다시 쌓아도 같다
  const out = callExtra('renderOutput', [await snap(w), { format: 'html' }]);
  assert.match(out.content, /Since 2018/);
  assert.match(out.content, /Green tea/);
  assert.deepEqual(runner.call(htmlDesign, 'validate', [await snap(w), [hero, list]]), []);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  const empty = await world('sqlite::memory:', [htmlDesign]);
  fail(await empty.apply(empty.ai, empty.first, [{ op: 'block.edit', input: { block: 'pb1', edits: [{ find: 'a', replace: 'b' }] } }]), 'INVALID_STATE');
});

test('찾아 바꾸기: 옛 작업은 처음 고칠 때 옮기고 읽은 CSS 그대로를 고친다. 안내와 조작 설명에 고치기가 있다', () => {
  const s = legacySnapshot();
  const shown = (runner.call(htmlDesign, 'project', [s, { target: 'pg1' }, []]) as any).text as string;
  const legacyCss = shown.split(/CSS \(\d+ characters\):\n/)[1];
  const find = legacyCss.slice(0, 60);
  const out = plan(s, 'css.edit', { edits: [{ find, replace: `${find}/* edited */` }] });
  assert.equal(out.error, undefined, out.summary);
  const pg = out.changes.find((c: any) => c.id === 'pg1');
  assert.equal(pg.after.v, 3);
  assert.equal(pg.after.css, legacyCss.replace(find, `${find}/* edited */`));
  assert.ok(out.changes.some((c: any) => c.type === 'block' && c.prefix === 'pb'), '덩어리로 옮긴다');
  const d = runner.call(htmlDesign, 'describe', []) as any;
  assert.match(d.aiGuide, /use css\.edit or block\.edit with find text copied exactly from a read; use page\.write css or block\.write only to rewrite the whole thing\. You do not need to read again after an edit\./);
  const ops = d.operations.map((o: any) => o.op);
  for (const op of ['css.edit', 'block.edit']) assert.ok(ops.includes(op), op);
  assert.deepEqual(Object.keys(d.operations.find((o: any) => o.op === 'block.edit').input).sort(), ['block', 'edits']);
});
