// 발표 자료에 넣는 같은 작업의 다른 화면(html-slides.md 22절, 코어 032 30절 15번). 표시(data-aic-screen)가 조작을 거쳐 남는지, AI 가 읽는
// 글, renderOutput 의 screens 와 page, 화면이 없는 발표 자료의 출력이 바꾸기 전과 바이트까지 같은지 본다. 저장과 내려받기 전체는
// tests/e2e/compose-output.test.ts 가, 실제 브라우저는 check/compose.check.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import type { StateSnapshot } from '@aic/plugin-sdk';
import { makeHtmlScript } from '@aic/plugin-sdk/html-script';
import { pluginSnapshot } from '../../core/src/index.ts';
import { ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { BASE_CSS, DECK_RUNTIME } from './deck.ts';
import { DECK_SCRIPT_START, deckPartGuard } from './deck-runtime.js';
import * as DECK_SOURCE from './deck-source.js';
import { htmlSlides } from './load.ts';
import { VERSION } from './logic.ts';
import { GROW_STAGE_OPEN, SCREEN_CSS } from './screens.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const snap = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(htmlSlides, method as 'describe', args as []) as any;
const plan = (s: StateSnapshot, op: string, input: Record<string, unknown>) => runner.call(htmlSlides, 'plan', [s, { op, input }, { tempNames: [], stepIndex: 0 }]) as any;
function applied(s: StateSnapshot, changes: Array<{ id: string; type: string; after: unknown }>): StateSnapshot {
  const records = { ...s.records };
  for (const c of changes) {
    if (c.after === null) delete records[c.id];
    else records[c.id] = { id: c.id, type: c.type, owner: 'p1', content: c.after as Record<string, unknown> };
  }
  return { ...s, records };
}
const step = (s: StateSnapshot, op: string, input: Record<string, unknown>) => {
  const p = plan(s, op, input);
  assert.equal(p.error, undefined, p.summary);
  return applied(s, p.changes);
};

/**
 * 화면 표시가 없는 발표 자료 둘. plain-output.test.json 은 화면을 넣는 기능을 더하기 전의 코드(0.5.2)가 이 둘에 낸 renderOutput 이다
 * (플러그인의 버전만 @VERSION@ 으로 적었다). AI 가 쓴 스크립트, on 속성, meta 새로 고침, </script> 가 든 제목, 덧칠, 파일, 링크, 이동 줄을 끈
 * 샘플이 들어 있다. 표시가 없으면 이 기능을 더한 뒤에도 바이트까지 같아야 한다.
 */
async function plainDecks() {
  const a = await world('sqlite::memory:', [htmlSlides]);
  ok(await a.apply(a.ai, a.first, [{
    op: 'deck.write',
    input: {
      slides: [
        '<div class="cover"><h1>Light </script> and color</h1><p class="sub" onclick="go()">Week 1</p><a class="go" href="#next">Start</a><div data-aic-screen-like="p3">not a mark</div></div>',
        '<div class="list"><meta http-equiv="refresh" content="1"><h2>Today</h2><ul><li>Light</li><li>Shadow</li></ul><script>window.x = 1;</script><svg width="10" height="10"><circle r="4"/></svg></div>',
        '<div class="end"><h2>Thanks</h2><a href="#first">Again</a><a href="#prev">Back</a></div>',
      ],
      css: '.aic-slide{background:#fff;font-family:system-ui}.cover{padding:160px}.go:hover{color:red}.go{color:blue}/* </style><!-- */',
      title: 'Plain </script> deck',
      lang: 'en',
    },
  }]));
  let s = await snap(a);
  const order = (Object.values(s.records).find((r) => r.type === 'deck')!.content as { order: string[] }).order;
  const keyOf = (slide: string, tag: string) => new RegExp(`<${tag}\\b[^>]*data-aic-key="(e\\d+)"`).exec((s.records[slide].content as { html: string }).html)![1];
  s = step(s, 'style.set', { element: keyOf(order[0], 'h1'), property: 'font-size', value: '96px' });
  s = step(s, 'style.set', { element: keyOf(order[0], 'a'), property: 'color', value: 'green', state: 'hover' });
  s = step(s, 'file.add', { file: 'file-3', fileName: 'Light Map.png', slide: order[1], insert: 'image', width: 1600, height: 900 });
  s = step(s, 'link.set', { element: keyOf(order[2], 'a'), target: order[1] });
  const b = await world('sqlite::memory:', [htmlSlides]);
  ok(await b.apply(b.ai, b.first, [{ op: 'deck.start', input: { sample: 'light-lecture', reason: 'test' } }]));
  const t = step(await snap(b), 'deck.write', { nav: false, lang: 'ko-KR' });
  return { plain: s, sample: t };
}

test('화면 표시가 없는 발표 자료의 html 은 이 기능을 더하기 전과 바이트까지 같고, screens 와 page 가 없다', async () => {
  const before = JSON.parse(fs.readFileSync(path.join(here, 'plain-output.test.json'), 'utf8').split('aic.html-slides @VERSION@').join(`aic.html-slides ${VERSION}`));
  const decks = await plainDecks();
  const now = {
    plain: callExtra('renderOutput', [decks.plain, { format: 'html', revision: 'r7' }]),
    sample: callExtra('renderOutput', [decks.sample, { format: 'html' }]),
  };
  for (const k of ['plain', 'sample'] as const) {
    assert.ok(now[k].content === before[k].content, `${k}: content 가 바이트까지 같다`);
    assert.deepEqual(Object.keys(now[k]), ['ok', 'mediaType', 'fileName', 'content', 'basis', 'assets'], `${k}: screens 와 page 가 없다`);
    assert.ok(!now[k].content.includes('data-aic-grow'), `${k}: 화면이 없으면 키워 채우는 표시도 없다`);
    assert.equal(JSON.stringify(now[k]), JSON.stringify(before[k]), `${k}: 나머지도 같다`);
  }
  assert.match(now.plain.content, /<script>window\.x = 1;<\/script>/, 'AI 가 쓴 스크립트는 그대로 남는다');
  assert.match(now.plain.content, /onclick="go\(\)"/);
});

const aiText = async (w: World) => (await w.reads.readConcept(w.ai, null)).text.replace(/ \*/g, '');
const pageHtml = (s: StateSnapshot, n: number) => {
  const order = (Object.values(s.records).find((r) => r.type === 'deck')!.content as { order: string[] }).order;
  return { id: order[n - 1], html: (s.records[order[n - 1]].content as { html: string }).html };
};
const keyOf = (html: string, tag: string, text: string) => new RegExp(`<${tag}\\b[^>]*data-aic-key="(e\\d+)"[^>]*>${text}`).exec(html)![1];

/** 화면 표시가 든 발표 자료. 같은 화면(p3)을 두 페이지에, 값이 틀린 표시와 닫지 않은 표시, 흉내 낸 자리 글, AI 가 쓴 스크립트를 둔다. */
async function markedDeck() {
  const w = await world('sqlite::memory:', [htmlSlides]);
  ok(await w.apply(w.ai, w.first, [{
    op: 'deck.write',
    input: {
      slides: [
        '<div class="cover"><h1>Plan</h1><div class="map" data-aic-screen="p3"></div><script>window.bad = 1;</script></div>',
        '<div class="two"><h2 onclick="x()">Sounds</h2><div data-aic-screen="p4" style="width:800px;height:400px">box text</div><div data-aic-screen="p3"></div><meta http-equiv="refresh" content="1"></div>',
        '<div class="three"><p>{"screen":"s1"} and [object Object]</p><div data-aic-screen="bad id!"></div><section data-aic-screen="p5"><p>open</p></div>',
        '<div class="four"><h2>After</h2><a href="#first">Again</a></div>',
      ],
      css: '.aic-slide{background:#fff}.map{width:1200px;height:600px}/* </style><!-- */',
      title: 'Screens </script> deck',
      lang: 'en',
    },
  }]));
  return { w, s: await snap(w) };
}

test('표시는 deck.write, slide.write, element.write, text.set, style.set 을 거쳐 남고 번호(data-aic-key)를 받는다. AI 가 읽는 글에 페이지와 함께 적힌다', async () => {
  const { w, s } = await markedDeck();
  const one = pageHtml(s, 1);
  assert.match(one.html, /<div class="map" data-aic-screen="p3" data-aic-key="e\d+"><\/div>/, one.html);
  const text = await aiText(w);
  const mapKey = /data-aic-screen="p3" data-aic-key="(e\d+)"/.exec(one.html)![1];
  assert.ok(text.includes('Other screens placed on pages (data-aic-screen).'), text);
  assert.ok(text.includes(`- p3 on page 1 (${one.id}), element ${mapKey}`), text);
  const two = pageHtml(s, 2);
  assert.ok(text.includes(`- p3 on page 2 (${two.id}), element ${/data-aic-screen="p3" data-aic-key="(e\d+)"/.exec(two.html)![1]}. This screen is placed earlier too; only the first place gets it`), text);
  assert.ok(text.includes(`- p4 on page 2 (${two.id})`), text);
  assert.ok(text.includes(`- data-aic-screen="bad id!" on page 3 (${pageHtml(s, 3).id}) is not a screen id. Write the instance id of a screen of this work, such as p3`), text);
  assert.ok(text.includes(`- p5 on page 3`), text);
  // 조작을 거쳐도 표시는 그대로다
  const rev = await w.latest();
  const h2 = keyOf(two.html, 'h2', 'Sounds');
  ok(await w.apply(w.ai, rev, [
    { op: 'text.set', input: { element: h2, text: 'Sound effects' } },
    { op: 'style.set', input: { element: mapKey, property: 'height', value: '700px' } },
    { op: 'element.write', input: { element: keyOf(one.html, 'h1', 'Plan'), html: '<h1>New plan</h1>' } },
    { op: 'slide.write', input: { html: '<div class="five"><div data-aic-screen="p6"></div></div>' } },
  ]));
  const after = await snap(w);
  assert.match(pageHtml(after, 1).html, new RegExp(`data-aic-screen="p3" data-aic-key="${mapKey}"`));
  assert.match(pageHtml(after, 1).html, /<h1 data-aic-key="e\d+">New plan<\/h1>/);
  assert.match(pageHtml(after, 2).html, /data-aic-screen="p4"[^>]*>box text<\/div>/);
  assert.match(pageHtml(after, 5).html, /<div data-aic-screen="p6" data-aic-key="e\d+"><\/div>/);
  const again = await aiText(w);
  assert.ok(again.includes(`- p6 on page 5 (${pageHtml(after, 5).id}), element `), again);
  // 표시가 없는 발표 자료의 글에는 이 단락이 없다
  const plain = await world('sqlite::memory:', [htmlSlides]);
  ok(await plain.apply(plain.ai, plain.first, [{ op: 'deck.write', input: { slides: ['<h1>x</h1>'], lang: 'en' } }]));
  assert.ok(!(await aiText(plain)).includes('data-aic-screen'));
});

test('renderOutput: 표시가 있으면 screens 와 page(빌드 때 만든 이동 스크립트와 그 sha256)를 낸다. 자리는 표시에서만 생기고, 페이지마다 따로 나누며, 같은 화면은 처음 자리에만 넣는다', async () => {
  const { s } = await markedDeck();
  const out = callExtra('renderOutput', [s, { format: 'html', revision: 'r9' }]);
  assert.equal(out.ok, true);
  assert.deepEqual(out.screens, [{ key: 's1', instance: 'p3' }, { key: 's2', instance: 'p4' }, { key: 's3', instance: 'p5' }]);
  const page = out.page;
  assert.deepEqual(Object.keys(page), ['title', 'lang', 'meta', 'css', 'csp', 'body', 'script', 'hash']);
  assert.equal(page.title, 'Screens </script> deck', '제목은 바꿔 적지 않고 넘긴다(htmlPage 가 바꿔 적는다)');
  assert.equal(page.lang, 'en');
  assert.equal(page.meta, `aic.html-slides ${VERSION}; deck dk1; revision r9`);
  assert.deepEqual(page.csp, { 'font-src': ['data:'], 'media-src': ['data:'] });
  // 쪽의 스크립트는 deck-source.js 의 고정 스크립트이고, 이동 스크립트를 글자 그대로 담는다
  assert.equal(page.script, DECK_SOURCE.HTML_SCRIPT);
  assert.equal(page.hash, createHash('sha256').update(page.script, 'utf8').digest('base64'));
  assert.ok(page.script.endsWith(`deckPartGuard(document);\n${DECK_RUNTIME}\n})();\n`));
  // 자리는 표시에서만 생긴다. 글 속의 {"screen":"s1"} 은 글이다
  // 무대는 data-aic-grow 를 가져 넣은 화면이 표시 요소를 채운다(SDK 의 htmlViewZoom 이 맞출 때 키운다). 무대 하나에만 단다
  assert.equal(GROW_STAGE_OPEN, '<div class="aic-stage" data-aic-grow>\n');
  assert.ok(page.body[0].startsWith(GROW_STAGE_OPEN), page.body[0].slice(0, 80));
  assert.equal(page.body.filter((x: unknown) => typeof x === 'string').join('').split('data-aic-grow').length - 1, 1);
  const places = page.body.filter((x: unknown) => typeof x !== 'string');
  assert.deepEqual(places, [{ screen: 's1' }, { screen: 's2' }, { screen: 's3' }]);
  const text = page.body.filter((x: unknown) => typeof x === 'string').join('');
  assert.ok(text.includes('{"screen":"s1"} and [object Object]'));
  // AI 가 쓴 스크립트, on 속성, meta 새로 고침은 모든 페이지에서 빠지고 글과 모양은 남는다
  assert.doesNotMatch(text, /<script|onclick|http-equiv/i);
  assert.ok(text.includes('>Sounds</h2>'));
  // 표시 안의 글은 화면으로 바뀌고 요소와 속성은 남는다. 두 번째 p3 는 빈 요소로 남는다
  assert.ok(text.includes('<div data-aic-screen="p4" style="width:800px;height:400px" data-aic-key='), text);
  assert.ok(!text.includes('box text'));
  const i = page.body.findIndex((x: unknown) => typeof x !== 'string' && (x as { screen: string }).screen === 's2');
  assert.match(page.body[i + 1], /^<\/div><div data-aic-screen="p3" data-aic-key="e\d+"><\/div>/, '앞에 넣은 p3 는 두 번째 자리에 들지 않는다');
  // 닫지 않은 표시는 그 페이지의 끝까지만이다. 다음 페이지와 이동 줄이 남는다
  assert.ok(text.includes('<div class="four"'), '페이지 4 가 남는다');
  assert.equal(text.split('<nav class="aic-nav"').length - 1, 4, '이동 줄 넷');
  assert.equal(text.split('<section class="aic-slide"').length - 1, 4, '페이지 넷');
  // CSS: 틀, 화면의 CSS, AI 의 CSS 차례이고 </style 은 CSS 이스케이프로 적는다
  assert.ok(page.css.startsWith(`${BASE_CSS}\n${SCREEN_CSS}\n.aic-slide{background:#fff}`), page.css.slice(0, 800));
  assert.ok(page.css.includes('/* \\3C /style>\\3C !-- */'), page.css);
  // 같은 상태면 같은 글이다
  assert.equal(JSON.stringify(callExtra('renderOutput', [s, { format: 'html', revision: 'r9' }])), JSON.stringify(out));
  // content 는 엮지 않는 코어가 저장하는 쪽이다(지금까지의 파일, AI 의 스크립트가 남는다)
  assert.ok(out.content.includes('<script>window.bad = 1;</script>'));
});

test('renderOutput: 빈 표시만 있고 스크립트가 없는 발표 자료는 page 의 글을 이으면 지금까지의 본문과 같다(자리와 무대의 data-aic-grow 만 더한다)', async () => {
  const w = await world('sqlite::memory:', [htmlSlides]);
  ok(await w.apply(w.ai, w.first, [{ op: 'deck.start', input: { sample: 'light-lecture', reason: 'test' } }]));
  let s = await snap(w);
  const first = pageHtml(s, 2);
  s = step(s, 'slide.write', { slide: first.id, html: first.html.replace(/<\/div>\s*$/, '<div data-aic-screen="p7"></div></div>') });
  const out = callExtra('renderOutput', [s, { format: 'html' }]);
  assert.deepEqual(out.screens, [{ key: 's1', instance: 'p7' }]);
  const joined = out.page.body.map((x: unknown) => (typeof x === 'string' ? x : '')).join('');
  const body = /<body>\n([\s\S]*)\n<script>/.exec(out.content)![1];
  assert.ok(!body.includes('data-aic-grow'), '엮지 않고 저장하는 content 의 무대는 그대로다');
  assert.equal(joined.replace(GROW_STAGE_OPEN, '<div class="aic-stage">\n'), body);
});

test('deck-source.js 는 deck-runtime.js 의 guard 와 이동 스크립트로 지금 만든 것과 같고 sha256 이 맞다', () => {
  const made = makeHtmlScript({ parts: [{ file: path.join(here, 'deck-runtime.js'), region: 'guard' }], start: DECK_SCRIPT_START });
  const again = 'node packages/plugin-html-slides/build.mjs 로 deck-source.js 를 다시 만든다';
  assert.equal(fs.readFileSync(path.join(here, 'deck-source.js'), 'utf8'), made.source, again);
  assert.equal(DECK_SOURCE.HTML_SCRIPT, made.script);
  assert.equal(DECK_SOURCE.HTML_SCRIPT_SHA256, createHash('sha256').update(made.script, 'utf8').digest('base64'));
  assert.ok(made.script.includes(DECK_RUNTIME));
  // 엄격 모드(고정 스크립트의 'use strict') 안에서도 이동 스크립트가 돈다. 페이지가 없는 가짜 문서로 끝까지 돌려 본다
  const on: string[] = [];
  const ctx: Record<string, any> = {
    document: { documentElement: { style: { setProperty() {} } }, querySelectorAll: () => [], addEventListener: (t: string) => on.push(`doc:${t}`), dispatchEvent() {}, fullscreenEnabled: false },
    window: { innerWidth: 1920, innerHeight: 1080, addEventListener: (t: string) => on.push(`win:${t}`) },
    location: { hash: '' },
    history: {},
    Event: class {},
    CustomEvent: class {},
  };
  vm.runInNewContext(made.script, ctx);
  assert.equal(ctx.window.aicDeck.count, 0);
  assert.deepEqual(on, ['doc:aic-deck-show', 'doc:click', 'doc:keydown', 'win:hashchange', 'win:resize']);
});

test('deckPartGuard: 부분에서 올라오는 click 과 부분이 처리한 키, Space, Enter 는 부분에서 멈추고 화살표는 페이지로 간다. 페이지가 보이면 aic-view-shown 을 알린다', () => {
  const handlers = new Map<string, Array<(ev: any) => void>>();
  const part = { addEventListener: (t: string, fn: (ev: any) => void) => handlers.set(t, [...(handlers.get(t) ?? []), fn]) };
  const docOn = new Map<string, (ev: any) => void>();
  const sent: string[] = [];
  const doc = {
    querySelectorAll: (q: string) => (q === '[data-aic-part]' ? [part] : []),
    addEventListener: (t: string, fn: (ev: any) => void) => docOn.set(t, fn),
    dispatchEvent: (ev: Event) => void sent.push(ev.type),
  };
  deckPartGuard(doc);
  const fire = (type: string, o: Record<string, unknown>) => {
    const ev = { ...o, stopped: false, stopPropagation() {
      this.stopped = true;
    } };
    for (const fn of handlers.get(type) ?? []) fn(ev);
    return ev.stopped;
  };
  assert.equal(fire('click', { button: 0 }), true, 'click');
  assert.equal(fire('keydown', { key: ' ', defaultPrevented: false }), true, 'Space');
  assert.equal(fire('keydown', { key: 'Enter', defaultPrevented: false }), true, 'Enter');
  assert.equal(fire('keydown', { key: 'x', defaultPrevented: true }), true, '부분이 처리한 키');
  assert.equal(fire('keydown', { key: 'ArrowRight', defaultPrevented: false }), false, '화살표는 페이지를 넘긴다');
  assert.equal(fire('keydown', { key: 'f', defaultPrevented: false }), false, '전체 화면 키');
  docOn.get('aic-deck-show')!({});
  assert.deepEqual(sent, ['aic-view-shown']);
});
