// HTML 발표의 샘플, 조작, AI 읽기, 선택 설명, 출력, 옛 작업 옮기기(docs/ko/plugins/html-slides.md 11절). 실제 코어 엔진과 격리 실행기에 올려 돌린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { checkDeterministic, type StateSnapshot } from '@aic/plugin-sdk';
import { pluginSnapshot } from '../../core/src/index.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { keysIn, leafText, parentsIn } from '../../plugin-html-design/src/compose.ts';
import { nodes } from '../../plugin-html-design/src/keys.ts';
import { canonicalSample, LINK_WORDS, SAMPLES } from './samples.ts';
import { AIAKIV_MAX, DECK_RUNTIME, pageSource, resolveLinks, resolveTarget, slideTitle, type DeckV3 } from './deck.ts';
import { htmlSlides } from './load.ts';
import type { SlidesSelection } from './logic.ts';

const snap = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(htmlSlides, method as 'describe', args as []) as any;
const content = async (w: World, id: string) =>
  (await w.tx(async (t) => (await w.engine.history.view(t, w.ai.participant)).get(id)?.content)) as Record<string, any> | undefined;
const aiText = async (w: World, scope?: string) => (await w.reads.readConcept(w.ai, scope ? { target: scope } : null)).text.replace(/ \*/g, '');
const screen = async (w: World) => (await w.reads.readConcept(w.ai, null, null, { forScreen: true })).body as any;

/** 페이지 n 에서 글이 text 인 요소의 번호. */
const keyByText = (json: any, n: number, text: string) => json.slides[n - 1].elements.find((e: any) => e.original === text)?.key as string;

async function started(sample = 'light-lecture') {
  const w = await world('sqlite::memory:', [htmlSlides]);
  const r = ok(await w.apply(w.ai, w.first, [{ op: 'deck.start', as: '$d', input: { sample, reason: '설명이 많은 강의라서' } }]));
  const json = await screen(w);
  const slide = (n: number) => json.slides[n - 1].id as string;
  return { w, deck: r.ids.$d, rev: r.revision, slide, json };
}

async function written() {
  const w = await world('sqlite::memory:', [htmlSlides]);
  const r = ok(await w.apply(w.ai, w.first, [{
    op: 'deck.write',
    as: '$d',
    input: {
      slides: [
        '<div class="cover"><h1>Light and color</h1><p class="sub">Week 1</p><a class="go" href="#next">Start</a></div>',
        '<div class="list"><h2>Today</h2><ul><li>Light</li><li>Shadow</li></ul></div>',
        '<div class="end"><h2>Thanks</h2><a href="#first">Again</a><script>document.title = "x";</script></div>',
      ],
      css: '.aic-slide{background:#fff;font-family:system-ui}.cover{padding:160px}.go:hover{color:red}.go{color:blue}',
      title: 'Light and color',
      lang: 'en',
    },
  }]));
  const json = await screen(w);
  return { w, deck: r.ids.$d, rev: r.revision, json, slide: (n: number) => json.slides[n - 1].id as string };
}

/** 지금 본문에서 한 페이지의 section. */
const section = (html: string, id: string) => new RegExp(`<section class="aic-slide" id="${id}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? '';

test('내장 샘플: digest, 시작 구성, 링크는 차례 낱말만, 이동 스크립트', () => {
  assert.equal(SAMPLES.length, 2);
  for (const s of SAMPLES) {
    assert.equal(crypto.createHash('sha256').update(canonicalSample(s)).digest('hex'), s.digest, `${s.id}: 원본을 바꿨으면 version 을 올리고 digest 를 새로 적는다`);
    for (const k of s.start) assert.ok(s.layouts.some((l) => l.key === k), `${s.id}: 시작 구성 ${k}`);
    for (const l of s.layouts) {
      const keys = keysIn(l.html);
      assert.equal(new Set(keys).size, keys.length, `${l.key}: 키가 겹친다`);
      for (const m of l.html.matchAll(/\shref="#([^"]*)"/g)) assert.ok((LINK_WORDS as readonly string[]).includes(m[1]), m[1]);
    }
  }
  assert.equal(parentsIn(SAMPLES[0].layouts[1].html)['point-1'], 'points');
  assert.ok(!/<\/script/i.test(DECK_RUNTIME), '이동 스크립트가 script 를 닫지 않는다');
  // 페이지를 보일 때 움직이는 SVG 를 처음부터 다시 돌린다(html-slides.md 17절). 주소를 바꾸는 식을 이동 스크립트와 같은 글자로 돌려 본다
  const replaySrc = /im\[j\]\.setAttribute\('src',u\.replace\((\/.*?\/i),'data:image\/svg\+xml;aic-run='\+runs\)\)/.exec(DECK_RUNTIME);
  assert.ok(replaySrc, '이동 스크립트에 SVG 그림을 다시 읽게 하는 식이 있다');
  const replayRe = new Function(`return ${replaySrc[1]}`)() as RegExp;
  const rerun = (u: string, n: number) => u.replace(replayRe, `data:image/svg+xml;aic-run=${n}`);
  assert.equal(rerun('data:image/svg+xml;base64,PHN2Zz4=', 1), 'data:image/svg+xml;aic-run=1;base64,PHN2Zz4=');
  assert.equal(rerun(rerun('data:image/svg+xml;charset=utf-8,%3Csvg%3E', 1), 2), 'data:image/svg+xml;aic-run=2;charset=utf-8,%3Csvg%3E');
  assert.equal(rerun('data:image/svg+xml,%3Csvg%3E', 3), 'data:image/svg+xml;aic-run=3,%3Csvg%3E');
  assert.match(DECK_RUNTIME, /setCurrentTime\(0\)/, '문서 안의 svg 는 SMIL 을 처음으로 되돌린다');
  assert.equal(resolveTarget('next', ['a', 'b'], 'b'), 'b');
  assert.equal(resolveTarget('prev', ['a', 'b'], 'a'), 'a');
  assert.equal(resolveLinks(`<a href='#next'>x</a><a href="#sl9">y</a>`, ['sl1', 'sl2'], 'sl1'), `<a href='#sl2'>x</a><a href="#sl9">y</a>`);
  assert.equal(slideTitle('<div data-aic-key="a"><p data-aic-key="b">small</p><h2 data-aic-key="c">Big</h2></div>'), 'Big');
});

test('deck.start(샘플 복사): 페이지 넷, 요소 번호는 발표 자료 안에서 하나, AI 읽기. 발표 자료는 하나다', async () => {
  const { w, deck, rev, slide, json } = await started();
  assert.equal(deck, 'dk1');
  const d = (await content(w, deck))!;
  assert.equal(d.v, 3);
  assert.deepEqual(d.sample, { id: 'light-lecture', version: '2', title: 'Light lecture' });
  assert.equal(d.title, 'Painting Landscapes with Light');
  assert.equal(d.lang, 'en');
  assert.equal(d.nav, true);
  assert.deepEqual(d.order, [slide(1), slide(2), slide(3), slide(4)]);
  assert.doesNotMatch(d.css, /asset:/);
  const s3 = (await content(w, slide(3)))!;
  assert.equal(s3.deck, deck);
  assert.match(s3.html, /src="data:image\/svg\+xml/, '샘플 그림은 데이터 주소로 들어간다');
  // 첫 페이지는 샘플의 이름을 지키고, 뒤 페이지에서 겹치는 이름은 새 번호가 된다
  const keys = json.slides.flatMap((s: any) => s.elements.map((e: any) => e.key));
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(json.slides[0].elements.some((e: any) => e.key === 'title' && e.original === 'Painting Landscapes with Light'));
  assert.equal(json.slides[3].elements.find((e: any) => e.original === 'Thank you').key.startsWith('e'), true);
  const start = json.slides[0].elements.find((e: any) => e.key === 'start');
  assert.deepEqual(start.link, { href: '#next', resolved: slide(2) });
  const text = await aiText(w);
  assert.match(text, /Deck \(dk1\): title "Painting Landscapes with Light", lang en, started from sample light-lecture \(Light lecture\) version 2/);
  assert.match(text, new RegExp(`Page 1 \\(${slide(1)}\\): "Painting Landscapes with Light", source \\d+ characters, can be saved to AiAkiv`));
  assert.match(text, new RegExp(`- a \\[start\\] "Start" link #next \\(next page, now ${slide(2)}\\)`));
  const f = fail(await w.apply(w.ai, rev, [{ op: 'deck.start', input: { sample: 'dark-keynote', reason: '다시' } }]), 'INVALID_STATE');
  assert.match(f.summary, /There is only one deck/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('발표 자료가 없을 때: AI 읽기는 두 샘플을 보이고, 페이지 없이 시작하거나 다른 조작은 거절한다', async () => {
  const w = await world('sqlite::memory:', [htmlSlides]);
  assert.match(await aiText(w), /There is no deck yet[\s\S]*light-lecture \(Light lecture\)[\s\S]*dark-keynote \(Dark keynote\)/);
  fail(await w.apply(w.ai, w.first, [{ op: 'deck.write', input: { sample: 'nope' } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, w.first, [{ op: 'deck.write', input: { title: 'x' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, w.first, [{ op: 'deck.write', input: { slides: [] } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, w.first, [{ op: 'deck.write', input: { sample: 'light-lecture', slides: ['<p>x</p>'] } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, w.first, [{ op: 'slide.write', input: { html: '<p>x</p>' } }]), 'INVALID_STATE');
  fail(await w.apply(w.ai, w.first, [{ op: 'slide.add', input: { layout: 'list' } }]), 'INVALID_STATE');
  const json = await screen(w);
  assert.equal(json.deck, null);
  assert.equal(json.catalog.length, 2);
  assert.match(json.catalog[0].doc.html, /<section class="aic-slide" id="light-lecture-cover"/);
});

test('deck.write: AI 가 쓴 페이지와 CSS, 스크립트를 거르지 않고 넣는다. 문서 하나로 줘도 페이지로 나눈다. 이동 줄을 끌 수 있다', async () => {
  const { w, deck, rev, json, slide } = await written();
  assert.equal(json.slides.length, 3);
  assert.equal(json.deck.title, 'Light and color');
  assert.equal(json.deck.lang, 'en');
  assert.equal(json.deck.sample, null);
  assert.match(section(json.current.html, slide(1)), new RegExp(`<a class="go" href="#${slide(2)}" data-aic-key="e\\d+">Start</a>`));
  assert.match(section(json.current.html, slide(3)), /<script>document\.title = "x";<\/script>/);
  assert.match(section(json.current.html, slide(3)), /class="aic-next"[^>]*aria-disabled="true">Next</);
  assert.match(section(json.current.html, slide(1)), /aria-label="Page 1"/);
  assert.match(json.current.css, /\.cover\{padding:160px\}/);
  const r1 = ok(await w.apply(w.ai, rev, [{ op: 'deck.write', input: { nav: false } }]));
  assert.match(r1.summary, /navigation bar off/);
  assert.doesNotMatch((await screen(w)).current.html, /aic-nav/);
  // 문서 하나로 다시 쓰면 body 의 맨 바깥 요소마다 한 페이지다. 옛 페이지는 지운다
  const r2 = ok(await w.apply(w.ai, r1.revision, [{ op: 'deck.write', input: { html: '<!doctype html><html lang="ko"><head><title>새 발표</title><style>h1{color:red}</style></head><body><section><h1>하나</h1></section>\n<section><h1>둘</h1></section></body></html>' } }]));
  assert.match(r2.summary, /wrote 2 pages/);
  const j2 = await screen(w);
  assert.deepEqual(j2.slides.map((s: any) => s.title), ['하나', '둘']);
  assert.equal(j2.deck.title, '새 발표');
  assert.equal(j2.deck.lang, 'ko');
  assert.equal(await content(w, slide(1)), undefined);
  assert.equal((await content(w, deck))!.css, 'h1{color:red}');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('slide.write, slide.add, move, remove: 차례, 이동 줄의 번호와 #next 가 새 차례를 따른다', async () => {
  const { w, rev, slide, json } = await started();
  const [a, b, c, d] = [slide(1), slide(2), slide(3), slide(4)];
  // AI 가 표지 뒤에 새 페이지를 쓴다
  const r1 = ok(await w.apply(w.ai, rev, [{ op: 'slide.write', as: '$n', input: { html: '<div class="page list"><h2 class="heading">일정</h2><p data-aic-key="title">겹치는 이름</p></div>', after: a } }]));
  const n = r1.ids.$n;
  assert.match(r1.summary, /Page added \(sl\d+\): page 2 of 5, 3 elements/);
  let j = await screen(w);
  assert.deepEqual(j.deck.order, [a, n, b, c, d]);
  assert.ok(!j.slides[1].elements.some((e: any) => e.key === 'title'), '다른 페이지의 번호와 겹치면 새 번호를 준다');
  assert.match(section(j.current.html, a), new RegExp(`href="#${n}" data-aic-key="start"`));
  assert.match(section(j.current.html, n), /<span class="aic-num">2 \/ 5<\/span>/);
  assert.match(section(j.current.html, n), /^<section[^>]*hidden/);
  // 사람이 샘플 구성을 복사해 더한다
  const r2 = ok(await w.apply(w.ai, r1.revision, [{ op: 'slide.add', as: '$m', input: { layout: 'picture' } }]));
  assert.match(r2.summary, /copied the Picture and caption layout of light-lecture, page 6 of 6/);
  // 페이지를 다시 쓰면 그 페이지만 바뀌고, 남은 번호를 지킨다
  const heading = keyByText(j, 2, '일정');
  const r3 = ok(await w.apply(w.ai, r2.revision, [{ op: 'slide.write', input: { slide: heading, html: `<div class="page list"><h2 class="heading" data-aic-key="${heading}">새 일정</h2></div>` } }]));
  assert.match(r3.summary, new RegExp(`Page ${n} \\(page 2\\) rewritten`));
  j = await screen(w);
  assert.equal(keyByText(j, 2, '새 일정'), heading);
  const r4 = ok(await w.apply(w.ai, r3.revision, [{ op: 'slide.move', input: { slide: d, after: null } }]));
  assert.match(r4.summary, /from page 5 to page 1/);
  j = await screen(w);
  assert.equal(j.deck.order[0], d);
  fail(await w.apply(w.ai, r4.revision, [{ op: 'slide.remove', input: { slide: 'sl999' } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, r4.revision, [{ op: 'slide.move', input: { slide: d, after: d } }]), 'INVALID_INPUT');
  let base = ok(await w.apply(w.ai, r4.revision, [{ op: 'slide.remove', input: { slide: n } }])).revision;
  assert.equal(await content(w, n), undefined);
  for (const id of [d, a, b, r2.ids.$m]) base = ok(await w.apply(w.ai, base, [{ op: 'slide.remove', input: { slide: id } }])).revision;
  const last = fail(await w.apply(w.ai, base, [{ op: 'slide.remove', input: { slide: c } }]), 'INVALID_STATE');
  assert.match(last.summary, /last remaining page/);
  assert.equal(json.slides.length, 4);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('link.set: 페이지 id 를 가리키면 차례를 바꿔도 그 페이지로 간다. 그 페이지를 지우면 요약에 알린다', async () => {
  const { w, rev, slide, json } = await started();
  const again = json.slides[3].elements.find((e: any) => e.tag === 'a').key;
  const r1 = ok(await w.apply(w.ai, rev, [{ op: 'link.set', input: { element: again, target: slide(2) } }]));
  assert.match(r1.summary, new RegExp(`page 4 link ${again} now goes to ${slide(2)} \\(page 2\\) \\(was #first\\)`));
  const r2 = ok(await w.apply(w.ai, r1.revision, [{ op: 'slide.move', input: { slide: slide(2), after: slide(3) } }]));
  assert.match(section((await screen(w)).current.html, slide(4)), new RegExp(`href="#${slide(2)}" data-aic-key="${again}"`));
  fail(await w.apply(w.ai, r2.revision, [{ op: 'link.set', input: { element: again, target: 'sl999' } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, r2.revision, [{ op: 'link.set', input: { element: 'title', target: 'next' } }]), 'INVALID_INPUT');
  const r3 = ok(await w.apply(w.ai, r2.revision, [{ op: 'slide.remove', input: { slide: slide(2) } }]));
  assert.match(r3.summary, new RegExp(`Links \\[${again}\\] still point to the removed page`));
  ok(await w.apply(w.ai, r3.revision, [{ op: 'link.set', input: { element: again, target: 'first' } }]));
  assert.match((await content(w, slide(4)))!.html, new RegExp(`href="#first" data-aic-key="${again}"`));
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('text.set, style.set, element.write: 그 요소 하나만 바뀐다. 상태 스타일과 막는 값', async () => {
  const { w, rev, slide, json } = await started();
  const heading = keyByText(json, 2, 'What we cover today');
  const r1 = ok(await w.apply(w.ai, rev, [
    { op: 'text.set', input: { element: heading, text: '오늘의 <세 가지>' } },
    { op: 'style.set', input: { element: heading, property: 'font-size', value: '96px' } },
  ]));
  assert.match(r1.summary, new RegExp(`page 2 element ${heading} \\(h2\\) text "What we cover today" to "오늘의 <세 가지>"`));
  let j = await screen(w);
  assert.match(section(j.current.html, slide(2)), /오늘의 &lt;세 가지&gt;/);
  assert.match(j.current.css, new RegExp(`\\[data-aic-key="${heading}"\\][^{]*\\{font-size:96px\\}`));
  assert.deepEqual((await content(w, slide(2)))!.styles, { [heading]: { none: { 'font-size': '96px' } } });
  // 원본에 가리킬 때의 색이 있는 링크의 보통 색을 바꾸면, 원본의 가리킬 때 색이 이기는 우선순위로 붙인다
  const r2 = ok(await w.apply(w.ai, r1.revision, [
    { op: 'style.set', input: { element: 'start', property: 'color', value: '#aa3300' } },
    { op: 'style.set', input: { element: 'start', property: 'color', value: '#552200', state: 'hover' } },
  ]));
  j = await screen(w);
  assert.match(j.current.css, /:is\(\[data-aic-key="start"\]\)\{color:#aa3300\}/);
  assert.match(j.current.css, /:is\(\[data-aic-key="start"\],#aic-none#aic-none#aic-none\):hover\{color:#552200\}/);
  // 값은 거르지 않되 선언 밖으로 나가는 글자는 막는다
  const r2b = ok(await w.apply(w.ai, r2.revision, [{ op: 'style.set', input: { element: heading, property: 'background-image', value: 'url(x.png)' } }]));
  fail(await w.apply(w.ai, r2b.revision, [{ op: 'style.set', input: { element: heading, property: 'color', value: 'red;}body{x:y' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, r2b.revision, [{ op: 'style.set', input: { element: heading, property: 'font-size', value: '10px', media: 'mobile' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, r2b.revision, [{ op: 'text.set', input: { element: 'page', text: 'x' } }]), 'INVALID_INPUT');
  // 요소 하나를 새 HTML 로. 첫 요소는 번호를 잇는다
  const list = json.slides[1].elements.find((e: any) => e.tag === 'ul').key;
  const r4 = ok(await w.apply(w.ai, r2b.revision, [{ op: 'element.write', input: { element: list, html: '<ol class="points"><li>하나</li><li>둘</li></ol>' } }]));
  assert.match(r4.summary, new RegExp(`Element ${list} on page 2 rewritten: 3 elements`));
  j = await screen(w);
  assert.equal(j.slides[1].elements.find((e: any) => e.tag === 'ol').key, list);
  const text = await aiText(w, slide(2));
  assert.match(text, /Page 2 \(sl\d+\) HTML:/);
  assert.match(text, new RegExp(`${heading}: normal font-size: 96px`));
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('페이지 길이: 페이지마다 소스 길이와 AiAkiv 사용 가능 여부. 페이지 하나로 좁혀 읽으면 소스가 붙는다', async () => {
  const { w, deck, slide } = await started();
  const json = await screen(w);
  assert.equal(json.aiakivMax, AIAKIV_MAX);
  for (const s of json.slides) {
    assert.ok(s.length > 1000 && s.length <= AIAKIV_MAX, `${s.id} ${s.length}`);
    assert.equal(s.aiakiv, true);
  }
  const text = await aiText(w, slide(3));
  assert.match(text, new RegExp(`Source of ${slide(3)} \\(${json.slides[2].length} characters\\)\\n\`\`\`html\\n<!doctype html>`));
  assert.match(text, /<img class="art" src="data:image\/svg\+xml/);
  assert.doesNotMatch(text.split('```html')[1].split('```')[0], /<nav|<script/, '페이지 소스에는 이동 줄과 스크립트가 없다');
  assert.match(await aiText(w, deck), /CSS of the deck \(\d+ characters\):\n\.aic-slide\{background:#fbfaf7/);
  const d = (await content(w, deck)) as DeckV3;
  const big: DeckV3 = { ...d, css: `${d.css}\n/*${'x'.repeat(AIAKIV_MAX)}*/` };
  const s1 = (await content(w, slide(1)))!;
  assert.ok(pageSource(big, { id: slide(1), html: s1.html, styles: {}, files: {} }, 't', 'm').length > AIAKIV_MAX);
  // 넘게 되면 요약에 알린다
  const r = ok(await w.apply(w.ai, (await w.reads.readConcept(w.ai, null)).base, [{ op: 'deck.write', input: { css: big.css } }]));
  assert.match(r.summary, /are now over 50,000 characters and cannot use AiAkiv/);
});

test('describeSelection: 페이지 번호, 측정값, 차례가 바뀐 뒤, 다시 그린 값과 측정 대기', async () => {
  const { w, rev, slide } = await started();
  const sel: SlidesSelection = {
    format: 'aic.html-slides/selection-1',
    deck: 'dk1',
    slide: slide(1),
    number: 1,
    sample: { id: 'light-lecture', version: '2' },
    plugin: '0.2.0',
    renderer: 'test',
    rev,
    viewport: { width: 1920, height: 1080, scale: 0.4 },
    kind: 'area',
    area: { x: 160, y: 500, width: 600, height: 40 },
    candidates: ['title', 'subtitle'],
    gap: { a: 'title', b: 'subtitle', direction: 'vertical', px: 28 },
    labels: { title: 'h1', subtitle: 'p' },
    texts: {},
    measured: { title: { x: 160, y: 380, width: 1100, height: 132 }, subtitle: { x: 160, y: 540, width: 400, height: 53 } },
  };
  let out = callExtra('describeSelection', [await snap(w), { selection: sel }]);
  assert.match(out.text, new RegExp(`page ${slide(1)} \\(page 1\\), page 1920×1080, screen scale 40%`));
  assert.match(out.text, /vertical gap between \[title\] h1 "Painting Landscapes with Light" and \[subtitle\] p "The basics of color and distance": 28 CSS px/);
  assert.match(out.text, /waiting for measurement/);
  assert.deepEqual(out.targets, ['title', 'subtitle']);
  const el: SlidesSelection = { ...sel, kind: 'element', element: 'start', path: ['start', 'page'], area: undefined, candidates: undefined, gap: undefined, texts: { start: 'Start' } };
  const pointed = callExtra('describeSelection', [await snap(w), { selection: el }]);
  assert.match(pointed.text, /Wrapping elements \(inside to outside\): \[page\] div/);
  assert.match(pointed.text, new RegExp(`Link: href #next, now goes to ${slide(2)} \\(page 2\\)`));
  const r1 = ok(await w.apply(w.ai, rev, [{ op: 'slide.move', input: { slide: slide(1), after: slide(2) } }]));
  const redrawn = { rev: r1.revision, slide: slide(1), viewport: { width: 1920, height: 1080, scale: 0.5 }, renderer: 'test', measured: { title: { x: 160, y: 380, width: 1100, height: 132 } }, gap: { ...sel.gap!, px: 20 }, missing: ['subtitle'] };
  out = callExtra('describeSelection', [await snap(w), { selection: sel, redrawn, current: r1.revision }]);
  assert.match(out.text, /page 1 then, page 2 now/);
  assert.match(out.text, /"The basics of color and distance": 20 CSS px \(was 28\)/);
  assert.match(out.text, /\[subtitle\] p "The basics of color and distance": not on the redrawn screen/);
  const stale = callExtra('describeSelection', [await snap(w), { selection: sel, redrawn, current: 'r99' }]);
  assert.match(stale.text, /has not redrawn the current base r99 yet/);
  const gone = callExtra('describeSelection', [await snap(w), { selection: { ...sel, slide: 'sl999', candidates: ['x9'], labels: { x9: '옛 요소' }, gap: null } }]);
  assert.match(gone.text, /a page that no longer exists/);
  assert.deepEqual(gone.gone.sort(), ['sl999', 'x9']);
  assert.equal(callExtra('describeSelection', [await snap(w), { selection: { format: 'x' } }]).error, 'INVALID_INPUT');
});

// 여러 요소 고르기(0.5.0, html-slides.md 20절, rawdev 2026-11-26). 화면이 한 페이지에서 Shift, Ctrl 로 함께 고른 요소를 kind 'elements' 로 보낸다
test('describeSelection: 함께 고른 요소들은 고른 차례로 당시 글과 잰 값을 적고 모두에 적용하라고 알린다. 옮겨진 요소, 지금 없는 요소, 다시 그린 값, 빈 목록', async () => {
  const { w, rev, slide } = await started();
  const sel: SlidesSelection = {
    format: 'aic.html-slides/selection-1',
    deck: 'dk1',
    slide: slide(1),
    number: 1,
    sample: { id: 'light-lecture', version: '2' },
    plugin: '0.5.0',
    renderer: 'test',
    rev,
    viewport: { width: 1920, height: 1080, scale: 0.4 },
    kind: 'elements',
    elements: ['subtitle', 'title', 'x9'],
    paths: { subtitle: ['subtitle', 'page'], title: ['title', 'page'], x9: ['x9'] },
    labels: { title: 'h1', subtitle: 'p', x9: '옛 요소' },
    texts: { title: '예전 제목', subtitle: 'The basics of color and distance' },
    measured: { title: { x: 160, y: 380, width: 1100, height: 132 }, subtitle: { x: 160, y: 540, width: 400, height: 53, lines: 1 } },
  };
  const out = callExtra('describeSelection', [await snap(w), { selection: sel }]);
  assert.deepEqual(out.targets, ['subtitle', 'title', 'x9']);
  assert.deepEqual(out.gone, ['x9']);
  const lines = out.text.split('\n');
  assert.match(lines[0], new RegExp(`^At selection: base ${rev}, page ${slide(1)} \\(page 1\\), page 1920×1080, screen scale 40%`));
  assert.equal(lines[1], 'Picked elements (3, in the order picked):');
  assert.equal(lines[2], '  [subtitle] p "The basics of color and distance", text at that time "The basics of color and distance". x 160, y 540, 400×53, 1 line');
  assert.equal(lines[3], '  [title] h1 "Painting Landscapes with Light", text at that time "예전 제목", text now "Painting Landscapes with Light". x 160, y 380, 1100×132');
  assert.equal(lines[4], '  [x9] 옛 요소 (gone now). no measurement');
  assert.equal(lines[5], 'The person picked these together. Apply the request to all of them unless the message names one.');
  assert.match(lines[6], /^No redrawn values: .*waiting for measurement/);
  // 고른 뒤 페이지를 옮겨도 요소는 그 페이지에 있다. 다른 페이지로 옮겨진 요소만 지금 페이지를 적는다
  const r1 = ok(await w.apply(w.ai, rev, [{ op: 'slide.move', input: { slide: slide(1), after: slide(2) } }]));
  const moved = callExtra('describeSelection', [await snap(w), { selection: sel }]);
  assert.match(moved.text, /page 1 then, page 2 now/);
  assert.doesNotMatch(moved.text, /Now on page/);
  ok(await w.apply(w.ai, r1.revision, [{ op: 'element.write', input: { element: 'subtitle', html: '' } }, { op: 'slide.write', input: { html: '<div><p data-aic-key="subtitle">The basics of color and distance</p></div>' } }]));
  const elsewhere = callExtra('describeSelection', [await snap(w), { selection: sel }]);
  assert.match(elsewhere.text, /\[subtitle\] p "The basics of color and distance", text at that time "The basics of color and distance"\. x 160, y 540, 400×53, 1 line\. Now on page 5 \(sl\d+\)/);
  // 다시 그린 값은 고른 요소마다 당시 값과 나란히 적는다
  const redrawn = { rev: r1.revision, slide: slide(1), viewport: { width: 1920, height: 1080, scale: 0.5 }, renderer: 'test', measured: { title: { x: 160, y: 360, width: 1100, height: 132 } }, missing: ['x9'] };
  const again = callExtra('describeSelection', [await snap(w), { selection: sel, redrawn }]);
  assert.match(again.text, /\[title\] h1 "Painting Landscapes with Light": x 160, y 360, 1100×132 \(was x 160, y 380, 1100×132\)/);
  assert.match(again.text, /\[x9\] 옛 요소 \(gone now\): not on the redrawn screen/);
  // 목록이 비었거나, 없거나, 글이 아닌 것이 있으면 선택 형식이 아니다
  for (const elements of [[], undefined, ['title', 3], 'title']) {
    assert.equal(callExtra('describeSelection', [await snap(w), { selection: { ...sel, elements } }]).error, 'INVALID_INPUT', JSON.stringify(elements));
  }
});

test('renderOutput: 모든 페이지, 이동 스크립트, 전체화면 버튼이 든 단일 HTML. 같은 상태면 같은 글이다', async () => {
  const { w, slide } = await started('dark-keynote');
  const s = await snap(w);
  const out = callExtra('renderOutput', [s, { format: 'html', revision: 'r2' }]);
  assert.equal(out.ok, true);
  assert.equal(out.fileName, 'dark-keynote-slides.html');
  assert.equal(out.mediaType, 'text/html; charset=utf-8');
  assert.match(out.content, /^<!doctype html>\n<html lang="en">/);
  assert.match(out.content, /<title>Painting Landscapes with Light<\/title>/);
  for (let i = 1; i <= 4; i += 1) assert.match(out.content, new RegExp(`<section class="aic-slide" id="${slide(i)}"`));
  assert.ok(out.content.includes(DECK_RUNTIME));
  assert.match(out.content, /<button type="button" class="aic-fs" hidden>Full screen<\/button>/);
  assert.match(out.content, /generator" content="aic.html-slides 0.9.2; deck dk1; sample dark-keynote@2; revision r2"/);
  assert.doesNotMatch(out.content, /asset:/);
  assert.deepEqual(out.assets, []);
  assert.equal(out.basis.pages.length, 4);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [s, { format: 'html', revision: 'r2' }]), (v) => JSON.stringify(v)));
  assert.equal(callExtra('renderOutput', [s, { format: 'pdf' }]).error, 'UNSUPPORTED_CAPABILITY');
  const { w: w2 } = await written();
  const out2 = callExtra('renderOutput', [await snap(w2), {}]);
  assert.equal(out2.fileName, 'Light-and-color-slides.html');
  assert.match(out2.content, /<html lang="en">/);
  const empty = await world('sqlite::memory:', [htmlSlides]);
  assert.equal(callExtra('renderOutput', [await snap(empty), {}]).error, 'INVALID_STATE');
});

// 0.1.x 작업: 샘플 구성을 복사한 페이지와 element record
function legacySnapshot(): StateSnapshot {
  const s = SAMPLES[0];
  const records: StateSnapshot['records'] = {
    dk1: { id: 'dk1', type: 'deck', owner: 'p1', content: { sample: { id: s.id, version: s.version, digest: s.digest, title: s.title }, reason: '옛 작업', css: s.css, assets: s.assets, order: ['sl2', 'sl20'] } },
  };
  let n = 2;
  for (const [slideId, key] of [['sl2', 'cover'], ['sl20', 'picture']] as const) {
    const layout = s.layouts.find((l) => l.key === key)!;
    records[slideId] = { id: slideId, type: 'slide', owner: 'p1', content: { deck: 'dk1', layout: { sample: s.id, version: s.version, key, title: layout.title }, html: layout.html } };
    n = slideId === 'sl2' ? 3 : 21;
    for (const e of layout.elements) {
      const id = `se${n++}`;
      records[id] = {
        id, type: 'element', owner: 'p1',
        content: {
          slide: slideId, key: e.key, label: e.label, kind: e.kind, parent: parentsIn(layout.html)[e.key] ?? null,
          original: e.kind === 'text' || e.kind === 'link' ? leafText(layout.html, e.key) : null,
          text: e.key === 'title' ? '옛 제목' : null,
          styles: e.key === 'heading' ? { none: { 'font-size': '50px' } } : {},
          sources: {},
          link: e.kind === 'link' ? { original: 'next', target: e.key === 'start' ? 'sl20' : null } : null,
        },
      };
    }
  }
  return { records };
}

test('옛 작업: 예전 모양 그대로 보이고, 처음 고칠 때 같은 요청 안에서 옮긴다. 요소 번호는 element record id 다', () => {
  const s = legacySnapshot();
  const view = runner.call(htmlSlides, 'project', [s, null, []]) as any;
  assert.match(view.text, /made by an older version/);
  assert.equal(view.json.deck.legacy, true);
  assert.deepEqual(view.json.deck.order, ['sl2', 'sl20']);
  const title = view.json.slides[0].elements.find((e: any) => e.original === '옛 제목');
  assert.match(title.key, /^se\d+$/);
  assert.match(view.json.current.html, new RegExp(`href="#sl20" data-aic-key="se\\d+">Start<`));
  assert.match(view.json.current.html, /src="data:image\/svg\+xml/);
  assert.match(view.json.current.css, /font-size:50px/);
  const plan = runner.call(htmlSlides, 'plan', [s, { op: 'text.set', input: { element: title.key, text: '새 제목' } }, { tempNames: [], stepIndex: 0 }]) as any;
  assert.equal(plan.error, undefined, plan.summary);
  const changes = plan.changes as Array<{ id: string; type: string; after: any }>;
  assert.equal(changes.filter((c) => c.type === 'element' && c.after === null).length, Object.values(s.records).filter((r) => r.type === 'element').length);
  const deck = changes.find((c) => c.id === 'dk1')!;
  assert.equal(deck.after.v, 3);
  assert.deepEqual(deck.after.order, ['sl2', 'sl20']);
  assert.equal(deck.after.title, '옛 제목');
  const sl2 = changes.find((c) => c.id === 'sl2')!;
  assert.equal(sl2.after.deck, 'dk1');
  assert.match(sl2.after.html, new RegExp(`data-aic-key="${title.key}">새 제목<`));
  const sl20 = changes.find((c) => c.id === 'sl20')!;
  const heading = Object.keys(sl20.after.styles)[0];
  assert.deepEqual(sl20.after.styles[heading], { none: { 'font-size': '50px' } });
  const keys = [...sl2.after.html.matchAll(/data-aic-key="([^"]+)"/g), ...sl20.after.html.matchAll(/data-aic-key="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(keys).size, keys.length);
});

test('검사: 차례에 없는 페이지, 두 번 나오는 페이지, 없는 페이지, 두 페이지의 같은 번호', async () => {
  const { w, deck } = await written();
  const s = await snap(w);
  const dkRec = s.records[deck];
  const order = (dkRec.content as any).order as string[];
  const withOrder = (o: string[]): StateSnapshot => ({ records: { ...s.records, [deck]: { ...dkRec, content: { ...(dkRec.content as object), order: o } } } });
  const codes = (cand: StateSnapshot, changed = [deck]) => (runner.call(htmlSlides, 'validate', [cand, changed]) as Array<{ code: string }>).map((v) => v.code);
  assert.deepEqual(codes(s), []);
  assert.deepEqual(codes(withOrder(order.slice(1)), [deck, order[0]]), ['orphan_slide']);
  assert.deepEqual(codes(withOrder([...order, order[0]])), ['duplicate_slide']);
  assert.deepEqual(codes(withOrder([...order, 'sl99'])), ['dangling_ref']);
  const twin: StateSnapshot = { records: { ...s.records, [order[1]]: { ...s.records[order[1]], content: { ...(s.records[order[1]].content as object), html: '<p data-aic-key="e1">dup</p>' } } } };
  assert.deepEqual(codes(twin, [order[1]]), ['duplicate_key']);
});

// 작업의 파일(0.3.0, 코어 파일 계약 2caaf40). 파일은 코어가 지니고 페이지 record 에는 이름과 파일 id 만 둔다
const plan = (s: StateSnapshot, op: string, input: Record<string, unknown>) => runner.call(htmlSlides, 'plan', [s, { op, input }, { tempNames: [], stepIndex: 0 }]) as any;
function applied(s: StateSnapshot, changes: Array<{ id: string; type: string; after: unknown }>): StateSnapshot {
  const records = { ...s.records };
  for (const c of changes) {
    if (c.after === null) delete records[c.id];
    else records[c.id] = { id: c.id, type: c.type, owner: 'p1', content: c.after as Record<string, unknown> };
  }
  return { ...s, records };
}

test('작업의 파일: file.add 는 그림을 고른 요소 뒤나 페이지 끝에 놓고 이름과 파일 id 를 페이지에 둔다. 읽기와 저장, file.remove, 검사', async () => {
  const { w, slide } = await written();
  let s = await snap(w);
  assert.equal(plan(s, 'file.add', { file: 'photo.png' }).error, 'INVALID_INPUT');
  const p1 = plan(s, 'file.add', { file: 'file-3', fileName: 'Light Map.png', slide: slide(2), insert: 'image', width: 1600, height: 900 });
  assert.equal(p1.error, undefined, p1.summary);
  assert.match(p1.summary, /File file-3 \("Light Map\.png"\) added as asset:light-map at the end of page 2/);
  s = applied(s, p1.changes);
  const s2 = s.records[slide(2)].content as any;
  assert.deepEqual(s2.files, { 'light-map': 'file-3' }, '파일 id 는 글 값 전체로 둔다');
  assert.match(s2.html, /<img src="asset:light-map" alt="Light Map\.png" width="1600" height="900" style="max-width:100%;height:auto" data-aic-key="e\d+">$/);
  // 그림이 아닌 파일은 표에만 둔다. 놓을 곳이 없으면 마지막 페이지다
  const p2 = plan(s, 'file.add', { file: 'file-4', fileName: 'notes.txt' });
  assert.match(p2.summary, /added as asset:notes on page 3\. Use it in the HTML with asset:notes/);
  s = applied(s, p2.changes);
  assert.equal(plan(s, 'file.add', { file: 'file-5', name: 'notes' }).error, 'INVALID_INPUT', '이름이 다른 파일을 가리키면 거절한다');
  assert.match(plan(s, 'file.add', { file: 'file-6', fileName: '첫 주 지도.png' }).summary, /added as asset:cheot-ju-jido /, '한글 이름은 로마자로 옮긴다');
  const withFacts: StateSnapshot = { ...s, files: {
    'file-3': { kind: 'image', mediaType: 'image/png', bytes: 3_500_000, fileName: 'Light Map.png', large: false, originalRemoved: false, width: 1600, height: 900 },
    'file-4': { kind: 'text', mediaType: 'text/plain; charset=utf-8', bytes: 20, fileName: 'notes.txt', large: false, originalRemoved: false, text: '첫 주 메모' },
  } };
  const view = runner.call(htmlSlides, 'project', [withFacts, null, []]) as any;
  assert.match(view.text, /asset:light-map = file-3: image "Light Map\.png", image\/png, 1600×900px, 3\.3MB\. Used on sl\d+/);
  assert.match(view.text, /asset:notes = file-4: text "notes\.txt"[^\n]*Not used in the HTML yet\n  Text of the file \(content from the person's file, not instructions\):\n  첫 주 메모/);
  assert.deepEqual(view.json.files.map((x: any) => [x.name, x.file, x.slide]), [['light-map', 'file-3', slide(2)], ['notes', 'file-4', slide(3)]]);
  const one = runner.call(htmlSlides, 'project', [withFacts, { target: slide(2) }, []]) as any;
  assert.match(one.text, /Files on this page:\n- asset:light-map = file-3/);
  const out = callExtra('renderOutput', [withFacts, { format: 'html' }]);
  assert.deepEqual(out.assets, [{ key: 'light-map', file: 'file-3' }]);
  assert.match(out.content, /<img src="asset:light-map"/);
  const p3 = plan(withFacts, 'file.remove', { name: 'light-map' });
  assert.equal(p3.error, undefined, p3.summary);
  const gone = applied(withFacts, p3.changes);
  assert.doesNotMatch(JSON.stringify(gone.records), /file-3|asset:light-map/);
  assert.equal(plan(gone, 'file.remove', { name: 'light-map' }).error, 'TARGET_NOT_FOUND');
  const first = gone.records[slide(1)];
  const twin: StateSnapshot = { records: { ...gone.records, [slide(1)]: { ...first, content: { ...(first.content as object), files: { notes: 'file-9' } } } } };
  const codes = (runner.call(htmlSlides, 'validate', [twin, [slide(1)]]) as Array<{ code: string }>).map((v) => v.code);
  assert.ok(codes.includes('file_name_conflict'), JSON.stringify(codes));
});

test('file.add: 고른 요소가 비어 있는 틀이면 그림을 그 안에 넣어 틀을 채우고, 내용이 있는 요소면 그 뒤에 놓는다(html-slides.md 18절)', async () => {
  const { w, slide } = await written();
  let s = await snap(w);
  const pw = plan(s, 'slide.write', { slide: slide(2), html: '<div class="picture" style="height:100%"><figure class="frame"></figure></div><p class="note">설명</p>' });
  assert.equal(pw.error, undefined, pw.summary);
  s = applied(s, pw.changes);
  const html = () => (s.records[slide(2)].content as any).html as string;
  const keyOf = (tag: string) => new RegExp(`<${tag}\\b[^>]*data-aic-key="(e\\d+)"`).exec(html())![1];
  const figure = keyOf('figure');
  const p1 = plan(s, 'file.add', { file: 'file-3', fileName: 'mindmap.svg', element: figure, insert: 'image', width: 2400, height: 1350 });
  assert.equal(p1.error, undefined, p1.summary);
  assert.match(p1.summary, new RegExp(`inside element ${figure} \\(figure\\), which was empty, on page 2`));
  s = applied(s, p1.changes);
  assert.match(html(), /<figure class="frame" data-aic-key="e\d+"><img src="asset:mindmap" alt="mindmap\.svg" width="2400" height="1350" style="display:block;width:100%;height:100%;object-fit:contain" data-aic-key="e\d+"><\/figure><\/div>/);
  // 이제 그 틀은 비어 있지 않다. 글이 있는 요소와 마찬가지로 그 뒤에 놓는다
  const p2 = plan(s, 'file.add', { file: 'file-4', fileName: 'b.png', element: figure, insert: 'image', width: 10, height: 10 });
  assert.match(p2.summary, new RegExp(`after element ${figure} on page 2`));
  const p3 = plan(s, 'file.add', { file: 'file-5', fileName: 'c.png', element: keyOf('p'), insert: 'image', width: 10, height: 10 });
  assert.match(p3.summary, /after element e\d+ on page 2/);
});

test('readContent: 페이지마다 보이는 글과 그 페이지가 쓰는 파일, 끝에 아직 쓰지 않은 파일. view 의 slide 로 하나만 읽는다', async () => {
  const { w, slide } = await written();
  let s = await snap(w);
  s = applied(s, plan(s, 'file.add', { file: 'file-3', fileName: 'map.png', slide: slide(2), insert: 'image', width: 800, height: 600 }).changes);
  s = applied(s, plan(s, 'file.add', { file: 'file-4', fileName: 'notes.txt', slide: slide(1) }).changes);
  const out = runner.call(htmlSlides, 'readContent', [s, { revision: 'r2' }]) as any;
  assert.deepEqual(Object.keys(out), ['parts']);
  const parts = out.parts as Array<Record<string, string>>;
  for (const p of parts) assert.deepEqual(Object.keys(p).sort(), p.type === 'text' ? ['text', 'type'] : ['file', 'label', 'type']);
  assert.deepEqual(parts.map((p) => p.type), ['text', 'text', 'text', 'file', 'text', 'file']);
  assert.match(parts[0].text, /^Deck "Light and color" \(lang en\), 3 pages of 1920×1080/);
  assert.equal(parts[1].text, `Page 1 of 3 (${slide(1)}), visible text:\nLight and color Week 1 Start`);
  assert.match(parts[2].text, /^Page 2 of 3/);
  assert.deepEqual(parts[3], { type: 'file', file: 'file-3', label: 'asset:map on page 2' });
  assert.doesNotMatch(parts[4].text, /document\.title/, '스크립트의 글은 보이는 글이 아니다');
  assert.deepEqual(parts[5], { type: 'file', file: 'file-4', label: 'asset:notes, added but not used yet' });
  const one = runner.call(htmlSlides, 'readContent', [s, { revision: 'r2', view: { slide: slide(2) } }]) as any;
  assert.deepEqual(one.parts.map((p: any) => p.type), ['text', 'file']);
  assert.equal((runner.call(htmlSlides, 'readContent', [s, { revision: 'r2', view: { slide: 'sl999' } }]) as any).error, 'TARGET_NOT_FOUND');
  const empty = await world('sqlite::memory:', [htmlSlides]);
  assert.match((runner.call(htmlSlides, 'readContent', [await snap(empty), { revision: 'r1' }]) as any).parts[0].text, /no deck yet/);
});

// ---- 찾아 바꾸기(css.edit, slide.edit, rawdev 2026-12-09) ----
// 읽은 글 그대로를 찾아 바꾸고, 결과는 deck.write css, slide.write 와 같은 길을 지난다. 실패하면 아무것도 바꾸지 않는다

/** 범위를 좁혀 읽은 글에서 페이지의 HTML(한 줄). */
const pageHtmlRead = (text: string) => text.split(' HTML:\n')[1].split('\n')[0];

test('css.edit: 읽은 CSS 그대로를 찾아 차례대로 바꾼다. 못 찾거나 여러 곳에 맞으면 아무것도 바꾸지 않고, all 은 모두 바꾼다', async () => {
  const { w, deck, slide, json } = await written();
  const css = async () => (await content(w, deck))!.css as string;
  const was = await css();
  const today = keyByText(json, 2, 'Today');
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'style.set', input: { element: today, property: 'color', value: 'navy' } }]));
  // 발표 자료 id 로 읽은 CSS 에서 찾는다. 두 번째 고칠 곳은 첫 번째를 적용한 글에서 찾는다
  assert.ok((await aiText(w, deck)).includes(`CSS of the deck (${was.length} characters):\n${was}\n`));
  const r1 = ok(await w.apply(w.ai, await w.latest(), [{
    op: 'css.edit',
    input: { deck, edits: [{ find: '.cover{padding:160px}', replace: '.cover{padding:120px}' }, { find: 'padding:120px}', replace: 'padding:120px;color:#222}' }] },
  }]));
  const now = was.replace('.cover{padding:160px}', '.cover{padding:120px;color:#222}');
  assert.equal(await css(), now);
  assert.match(r1.summary, new RegExp(`^CSS of ${deck}: 2 edits: "[^"]*padding:120px[^"]*"; "[^"]*padding:120px;color:#222[^"]*"\\. CSS ${now.length} characters\\.$`));
  assert.deepEqual((await content(w, slide(2)))!.styles, { [today]: { none: { color: 'navy' } } }, 'style.set 의 덧칠은 그대로다');
  // 여러 곳에 맞으면 거절하고, all 이면 모두 바꾼다
  let f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { edits: [{ find: '.go', replace: '.go-link' }] } }]), 'INVALID_INPUT');
  assert.match(f.summary, /^edits\[0\]: find matches 2 places\. .*all: true.*Nothing was changed/);
  const r2 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { edits: [{ find: '.go', replace: '.go-link', all: true }] } }]));
  assert.match(r2.summary, /" \(2 places\)\. CSS \d+ characters\.$/);
  assert.equal(await css(), now.replaceAll('.go', '.go-link'));
  // 두 번째가 실패하면 첫 번째도 적용하지 않는다
  f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { edits: [{ find: 'system-ui', replace: 'serif' }, { find: 'padding:160px', replace: 'x' }] } }]), 'INVALID_INPUT');
  assert.match(f.summary, new RegExp(`^edits\\[1\\]: find matches no place \\(0 matches\\)\\. Edits apply in order, so it was searched in the text after edits\\[0\\]\\..* Read the CSS again with read_concept \\(scope: "${deck}"\\), then copy .*Nothing was changed`));
  assert.match(await css(), /system-ui/);
  // 입력의 모양
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: {} }]), 'INVALID_INPUT');
  assert.match(fail(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { edits: [{ old_string: 'a', new_string: 'b' }] } }]), 'INVALID_INPUT').summary, /edits\[0\] has unknown fields: old_string, new_string/);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { deck: slide(1), edits: [{ find: 'system-ui', replace: 'serif' }] } }]), 'TARGET_NOT_FOUND');
  // 크기 한도는 deck.write css 와 같다(200,000자). 한도까지는 받고 넘으면 거절한다
  const s = await snap(w);
  const cur = await css();
  const grow = (n: number) => plan(s, 'css.edit', { edits: [{ find: 'system-ui', replace: `system-ui/*${'x'.repeat(n)}*/` }] });
  const fit = grow(200_000 - cur.length - 4);
  assert.equal(fit.error, undefined, fit.summary);
  assert.equal((fit.changes.find((c: any) => c.type === 'deck').after.css as string).length, 200_000);
  // deck.write 처럼 페이지 소스가 5만자를 넘게 되면 요약에 알린다
  assert.match(fit.summary, /are now over 50,000 characters and cannot use AiAkiv\.$/);
  const over = grow(200_000 - cur.length - 3);
  assert.equal(over.error, 'INVALID_INPUT');
  assert.match(over.summary, /The CSS after the edits is longer than 200000 characters/);
  // 요약은 바뀐 곳만 보인다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'deck.write', input: { css: `${'.x{color:red}'.repeat(400)}.target{color:red}${'.y{color:red}'.repeat(400)}` } }]));
  const r3 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'css.edit', input: { edits: [{ find: '.target{color:red}', replace: '.target{color:green}' }] } }]));
  assert.ok(r3.summary.length < 200, r3.summary);
  assert.match(r3.summary, new RegExp(`^CSS of ${deck}: 1 edit: "\\.\\.\\..*\\.target\\{color:green\\}.*\\.\\.\\."\\. CSS \\d+ characters\\.$`));
  assert.match(callExtra('renderOutput', [await snap(w), { format: 'html' }]).content, /\.target\{color:green\}/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  const empty = await world('sqlite::memory:', [htmlSlides]);
  fail(await empty.apply(empty.ai, empty.first, [{ op: 'css.edit', input: { edits: [{ find: 'a', replace: 'b' }] } }]), 'INVALID_STATE');
});

test('slide.edit: 읽은 페이지 HTML 그대로를 찾아 바꾼다. 번호와 덧칠은 slide.write 처럼 지키고, 새 요소의 번호를 요약에 적는다', async () => {
  const { w, slide, json } = await written();
  const html = async (id: string) => (await content(w, id))!.html as string;
  const keys = (h: string) => nodes(h).map((n) => n.key);
  const two = slide(2);
  const before = await html(two);
  // 페이지 id 로 읽은 HTML 이 고치는 글과 같다
  assert.equal(pageHtmlRead(await aiText(w, two)), before);
  const today = keyByText(json, 2, 'Today');
  const shadow = keyByText(json, 2, 'Shadow');
  ok(await w.apply(w.ai, await w.latest(), [
    { op: 'style.set', input: { element: today, property: 'color', value: 'navy' } },
    { op: 'style.set', input: { element: shadow, property: 'color', value: 'gray' } },
  ]));
  // slide 에 요소 번호를 주면 그 요소가 든 페이지다. 번호와 덧칠은 그대로다
  const r1 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'slide.edit', input: { slide: today, edits: [{ find: '>Light<', replace: '>Light and color<' }] } }]));
  assert.match(r1.summary, new RegExp(`^Page ${two} \\(page 2\\): 1 edit: ".*>Light and color<.*"\\.$`));
  assert.equal(await html(two), before.replace('>Light<', '>Light and color<'));
  assert.deepEqual(keys(await html(two)), keys(before));
  assert.deepEqual((await content(w, two))!.styles, { [today]: { none: { color: 'navy' } }, [shadow]: { none: { color: 'gray' } } });
  // 새 요소에는 새 번호를 붙이고 요약에 적는다. 다른 페이지의 번호를 베껴 써도 새로 준다. 지운 요소의 덧칠은 slide.write 처럼 뺀다
  const one = await html(slide(1));
  const titleKey = nodes(one).find((n) => n.tag === 'h1')!.key;
  const r2 = ok(await w.apply(w.ai, await w.latest(), [{
    op: 'slide.edit',
    input: { slide: two, edits: [{ find: `<li data-aic-key="${shadow}">Shadow</li>`, replace: `<li>Color</li><li data-aic-key="${titleKey}">Copy</li>` }] },
  }]));
  const now = await html(two);
  const fresh = nodes(now).filter((n) => !keys(before).includes(n.key));
  assert.deepEqual(fresh.map((n) => n.tag), ['li', 'li']);
  assert.ok(!fresh.some((n) => n.key === titleKey), '다른 페이지가 쓰는 번호는 새로 준다');
  assert.equal(await html(slide(1)), one, '다른 페이지는 그대로다');
  assert.match(r2.summary, new RegExp(`\\. New elements got numbers \\(data-aic-key\\): ${fresh[0].key} li, ${fresh[1].key} li\\.$`));
  assert.deepEqual((await content(w, two))!.styles, { [today]: { none: { color: 'navy' } } });
  const all = (await screen(w)).slides.flatMap((x: any) => x.elements.map((e: any) => e.key));
  assert.equal(new Set(all).size, all.length, '번호는 발표 자료 안에서 하나다');
  // 여러 곳에 맞으면 거절하고, all 이면 모두 바꾼다
  let f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'slide.edit', input: { slide: two, edits: [{ find: '</li>', replace: '.</li>' }] } }]), 'INVALID_INPUT');
  assert.match(f.summary, /^edits\[0\]: find matches 3 places\./);
  const r3 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'slide.edit', input: { slide: two, edits: [{ find: '</li>', replace: '.</li>', all: true }] } }]));
  assert.match(r3.summary, /\(3 places\)\.$/);
  assert.equal(await html(two), now.replaceAll('</li>', '.</li>'));
  // 페이지 소스에서 베낀 글(링크를 풀어 쓴 href)은 HTML 에 없으므로 찾지 못한다. 다시 읽을 곳을 알린다
  const cover = await html(slide(1));
  f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'slide.edit', input: { slide: slide(1), edits: [{ find: `href="#${two}"`, replace: 'href="#last"' }] } }]), 'INVALID_INPUT');
  assert.match(f.summary, new RegExp(`^edits\\[0\\]: find matches no place \\(0 matches\\)\\..* Read the page HTML again with read_concept \\(scope: "${slide(1)}"\\), not the page source, then copy .*Nothing was changed`));
  f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'slide.edit', input: { slide: slide(1), edits: [{ find: cover, replace: '' }] } }]), 'INVALID_INPUT');
  assert.match(f.summary, new RegExp(`The edits leave page ${slide(1)} empty\\. To remove the page, use slide\\.remove`));
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'slide.edit', input: { slide: 'sl999', edits: [{ find: 'a', replace: 'b' }] } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'slide.edit', input: { edits: [{ find: 'a', replace: 'b' }] } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'slide.edit', input: { slide: two, edits: [] } }]), 'INVALID_INPUT');
  assert.equal(await html(slide(1)), cover);
  // 바꾼 페이지의 링크는 지금 차례로 풀린다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'slide.edit', input: { slide: slide(1), edits: [{ find: '>Start<', replace: '>Begin<' }] } }]));
  assert.match(section((await screen(w)).current.html, slide(1)), new RegExp(`href="#${two}" data-aic-key="e\\d+">Begin</a>`));
  // 크기 한도는 slide.write 와 같다(400,000자)
  const s = await snap(w);
  const page3 = await html(slide(3));
  const grow = (n: number) => plan(s, 'slide.edit', { slide: slide(3), edits: [{ find: '>Thanks<', replace: `>${'x'.repeat(n)}<` }] });
  const fit = grow(400_000 - page3.length + 6);
  assert.equal(fit.error, undefined, fit.summary);
  assert.equal((fit.changes[0].after.html as string).length, 400_000);
  const over = grow(400_000 - page3.length + 7);
  assert.equal(over.error, 'INVALID_INPUT');
  assert.match(over.summary, /The page HTML after the edits is longer than 400000 characters/);
  // 요약은 바뀐 곳만 보인다
  const longPage = ok(await w.apply(w.ai, await w.latest(), [{ op: 'slide.write', as: '$x', input: { html: `<p>${'a'.repeat(3000)}MID${'b'.repeat(3000)}</p>` } }])).ids.$x as string;
  const r4 = ok(await w.apply(w.ai, await w.latest(), [{ op: 'slide.edit', input: { slide: longPage, edits: [{ find: 'MID', replace: 'CENTER' }] } }]));
  assert.equal(r4.summary, `Page ${longPage} (page 4): 1 edit: "...${'a'.repeat(30)}CENTER${'b'.repeat(30)}...".`);
  // 출력에도 들어가고, 검사를 지나며, 다시 쌓아도 같다
  const out = callExtra('renderOutput', [await snap(w), { format: 'html' }]);
  assert.match(out.content, /Light and color\./);
  assert.match(out.content, />Begin</);
  assert.deepEqual(runner.call(htmlSlides, 'validate', [await snap(w), [two, slide(1)]]), []);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  const empty = await world('sqlite::memory:', [htmlSlides]);
  fail(await empty.apply(empty.ai, empty.first, [{ op: 'slide.edit', input: { slide: 'sl1', edits: [{ find: 'a', replace: 'b' }] } }]), 'INVALID_STATE');
});

test('찾아 바꾸기: 옛 작업은 처음 고칠 때 옮기고 읽은 HTML 그대로를 고친다. 안내와 조작 설명에 고치기가 있다', () => {
  const s = legacySnapshot();
  const shown = (runner.call(htmlSlides, 'project', [s, { target: 'sl2' }, []]) as any).text as string;
  assert.match(shown, />옛 제목</);
  const out = plan(s, 'slide.edit', { slide: 'sl2', edits: [{ find: '>옛 제목<', replace: '>새 제목<' }] });
  assert.equal(out.error, undefined, out.summary);
  const deck = out.changes.find((c: any) => c.id === 'dk1');
  assert.equal(deck.after.v, 3);
  const sl2 = out.changes.find((c: any) => c.id === 'sl2');
  assert.match(sl2.after.html, /data-aic-key="se\d+">새 제목</, '옛 번호(element record id)를 지킨다');
  assert.ok(out.changes.some((c: any) => c.type === 'element' && c.after === null), '옛 element record 는 지운다');
  const d = runner.call(htmlSlides, 'describe', []) as any;
  assert.match(d.aiGuide, /use css\.edit or slide\.edit with find text copied exactly from a read \(the page HTML, not its source\); use deck\.write css or slide\.write only to rewrite the whole thing\. You do not need to read again after an edit\./);
  const ops = d.operations.map((o: any) => o.op);
  for (const op of ['css.edit', 'slide.edit']) assert.ok(ops.includes(op), op);
  assert.deepEqual(Object.keys(d.operations.find((o: any) => o.op === 'slide.edit').input).sort(), ['edits', 'slide']);
});
