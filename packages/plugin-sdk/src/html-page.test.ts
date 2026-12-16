// 혼자 열리는 HTML 파일의 공통 부분(html-page.js)의 시험. 논리 쪽 글(바꿔 적기, 부분, 쪽, CSP)은 V8 과 QuickJS 에서 같은지 보고,
// 브라우저 쪽("htmlview" 표시 사이)은 node:vm 의 가짜 문서에서 그대로 돌린다. 실제 브라우저에서 여는 확인은 마인드맵의 check/html.check.mjs 가 한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { DEFAULT_LIMITS, PluginRunner, makePlugin, type Manifest } from '../../core/src/runner/runner.ts';
import { HTML_VIEW_CSS, htmlComment, htmlCsp, htmlJson, htmlPage, htmlPart, htmlText, type HtmlPart, type HtmlPartInput } from './html-page.js';
import { HTML_PICTURE_PART, HTML_PICTURE_SCRIPT, HTML_PICTURE_SCRIPT_SHA256, htmlPicturePart } from './html-picture.js';
import { htmlRegion, makeHtmlScript } from './html-script.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('base64');
// 줄 나눔 글자 둘. 도구가 바꿔 적지 않게 수로 만든다
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;
const NASTY = ['</script>', '</SCRIPT >', '<!--', '<script>alert(1)</script>', `"'&`, LS, PS, ']]>', '-->', '--!>', '<![CDATA[ x'];

// 시험용 플러그인 둘의 고정 스크립트. SDK 의 htmlview 표시 사이 글에 부분을 켜는 문장만 붙인다
const scriptOf = (plugin: string) =>
  makeHtmlScript({ parts: [{ file: path.join(here, 'html-page.js'), region: 'htmlview' }], start: `htmlViewParts(document, window, '${plugin}', function (root) { root.setAttribute('data-test', '1'); });` });
const A = scriptOf('test.a');
const B = scriptOf('test.b');
const SVG = '<svg width="200" height="100" viewBox="0 0 200 100"><rect width="200" height="100" fill="#ffffff"/><text x="10" y="50">&lt;/script&gt; &amp; 가</text></svg>';
const partA = (o: Partial<HtmlPartInput> = {}) =>
  htmlPart({ plugin: 'test.a', label: 'A <b>"one"</b>', buttons: [{ act: 'fold', label: 'Fold all', icon: 'M7 4l5 5 5-5' }], content: SVG, data: { title: NASTY.join(' ') }, css: '[data-aic-part="test.a"] text { fill: #111111; }', script: A.script, hash: A.hash, ...o });
const partB = (o: Partial<HtmlPartInput> = {}) =>
  htmlPart({ plugin: 'test.b', label: 'B', zoom: false, content: '<p>table</p>', data: [1, 2], css: '[data-aic-part="test.b"] p { margin: 0; }', script: B.script, hash: B.hash, csp: { 'media-src': ['blob:'] }, ...o });
/** 쪽의 script 태그. 실행되는 것과 데이터 칸을 나눈다. */
const scriptTags = (html: string) => [...html.matchAll(/<script\b([^>]*)>([^]*?)<\/script>/gi)].map((m) => ({ attrs: m[1], text: m[2] }));
const executable = (html: string) => scriptTags(html).filter((s) => s.attrs === '');
const cspOf = (html: string) => {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html);
  assert.ok(m, 'CSP meta 가 있다');
  return m[1];
};
const BASE_CSP = (hashes: string) => `default-src 'none'; script-src ${hashes}; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'`;

// --- 바꿔 적기 ---

test('htmlText 와 htmlComment: 태그, 따옴표, 주석, CDATA 꼴의 글은 글자로만 남고 제어 문자는 빠진다', () => {
  assert.equal(htmlText('<a href="x">&amp;</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;amp;&lt;/a&gt;');
  assert.equal(htmlText(`a${String.fromCharCode(7)}b${String.fromCharCode(0)}c\td\ne`), 'abc\td\ne');
  assert.equal(htmlText(12), '12');
  for (const t of NASTY) {
    assert.doesNotMatch(htmlText(t), /[<>"]/, t);
    // 주석 안에는 -- 가 남지 않아 주석을 일찍 끝내지 못한다
    const c = `<!-- ${htmlComment(t)} -->`;
    assert.equal(count(c, /--/g), 2, c);
    assert.equal(count(c, /<!--/g), 1, c);
  }
  for (const t of ['--', '---', 'a--b', '-', 'a-', '- -']) assert.equal(count(`<!-- ${htmlComment(t)} -->`, /--/g), 2, t);
  assert.equal(htmlComment('test.a 1.0; revision h3--x ---'), 'test.a 1.0; revision h3- -x - - -');
});

test('htmlJson: 위험한 글자를 \\u 꼴로 적고 JSON.parse 가 같은 값으로 읽는다', () => {
  const value = { list: NASTY, nested: { all: NASTY.join(''), n: 1.5, t: true, z: null }, ko: '가나다', emoji: '😀', bs: String.fromCharCode(92) };
  const text = htmlJson(value);
  assert.doesNotMatch(text, new RegExp(`[<>&${LS}${PS}]`));
  assert.deepEqual(JSON.parse(text), value);
  const bs = String.fromCharCode(92);
  for (const code of ['003c', '003e', '0026', '2028', '2029']) assert.ok(text.includes(`${bs}u${code}`), code);
});

// --- 부분과 쪽 ---

test('창 전체를 쓰는 쪽(부분 하나): 머리의 차례, 실행되는 스크립트 하나, CSP 의 hash 는 쪽에 든 스크립트의 sha256 이다', () => {
  const html = htmlPage({ title: NASTY.join(' '), meta: 'test.a 1.0; revision h3--x', fill: true, body: [partA()] });
  assert.ok(html.startsWith('<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="'));
  assert.ok(html.endsWith(`<script>${A.script}</script>\n</body>\n</html>\n`));
  assert.equal(cspOf(html), BASE_CSP(`'sha256-${A.hash}'`));
  // 실행되는 스크립트는 하나이고 바이트까지 고정 스크립트와 같으며, CSP 가 그 sha256 을 허락한다
  const run = executable(html);
  assert.equal(run.length, 1);
  assert.equal(run[0].text, A.script);
  assert.equal(sha256(run[0].text), A.hash);
  assert.deepEqual(scriptTags(html).map((s) => s.attrs), [' type="application/json" data-aic-data', '']);
  assert.equal(count(html, /<script/gi), 2);
  assert.equal(count(html, /<\/script/gi), 2);
  assert.equal(count(html, /<!--/g), 1);
  assert.equal(count(html, /-->/g), 1);
  assert.ok(html.includes('<!-- test.a 1.0; revision h3- -x -->'));
  assert.ok(html.includes(`<title>${htmlText(NASTY.join(' '))}</title>`));
  // 부분 하나: 이름, 도구 줄(확대 셋과 플러그인의 버튼), 무대의 멈춘 그림, 데이터 칸의 차례
  assert.ok(html.includes([
    '<body class="aic-fill">',
    '<section data-aic-part="test.a" aria-label="A &lt;b&gt;&quot;one&quot;&lt;/b&gt;">',
    '<div data-aic-bar role="toolbar" aria-label="A &lt;b&gt;&quot;one&quot;&lt;/b&gt;" hidden>',
    '<button type="button" data-aic-act="zoom-in" title="Zoom in" aria-label="Zoom in"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14 M5 12h14"/></svg></button>',
    '<button type="button" data-aic-act="zoom-out" title="Zoom out" aria-label="Zoom out"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg></button>',
    '<button type="button" data-aic-act="fit" title="Fit to view" aria-label="Fit to view"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5"/></svg></button>',
    '<button type="button" data-aic-act="fold" title="Fold all" aria-label="Fold all"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l5 5 5-5"/></svg></button>',
    '</div>',
    '<div data-aic-stage>',
    SVG,
    '</div>',
    `<script type="application/json" data-aic-data>${htmlJson({ title: NASTY.join(' ') })}</script>`,
    '</section>',
  ].join('\n')));
  // CSS 는 틀(HTML_VIEW_CSS) 다음에 플러그인의 것
  assert.ok(html.includes(`<style>\n${HTML_VIEW_CSS}\n[data-aic-part="test.a"] text { fill: #111111; }\n</style>`));
  // 같은 입력이면 같은 글이다
  assert.equal(htmlPage({ title: NASTY.join(' '), meta: 'test.a 1.0; revision h3--x', fill: true, body: [partA()] }), html);
});

test('한 쪽에 여러 부분: 같은 플러그인의 스크립트와 CSS 는 한 번, CSP 는 든 스크립트의 sha256 모두와 부분이 더한 지시를 적는다', () => {
  const html = htmlPage({ title: 'Page', lang: 'ko', body: ['<h1>Title</h1>', partA(), '<p>between</p>', partB(), partA({ label: 'A two', data: { title: 'second' } })], css: 'h1 { font-size: 20px; }' });
  assert.ok(html.includes('<html lang="ko">'));
  assert.ok(html.includes('</head>\n<body>\n<h1>Title</h1>\n<section data-aic-part="test.a"'));
  assert.equal(cspOf(html), `${BASE_CSP(`'sha256-${A.hash}' 'sha256-${B.hash}'`)}; media-src blob:`);
  // 실행되는 스크립트는 플러그인마다 하나, 처음 나온 차례대로. 하나하나의 sha256 이 CSP 에 있다
  const run = executable(html);
  assert.deepEqual(run.map((s) => s.text), [A.script, B.script]);
  for (const s of run) assert.ok(cspOf(html).includes(`'sha256-${sha256(s.text)}'`));
  assert.equal(count(cspOf(html), /'sha256-/g), 2);
  // 데이터 칸은 부분마다 하나이고 그 부분 안에 있다
  const sections = [...html.matchAll(/<section data-aic-part="([^"]+)"[^]*?<\/section>/g)];
  assert.deepEqual(sections.map((m) => m[1]), ['test.a', 'test.b', 'test.a']);
  assert.deepEqual(sections.map((m) => JSON.parse(/data-aic-data>([^<]*)<\/script>/.exec(m[0])![1])), [{ title: NASTY.join(' ') }, [1, 2], { title: 'second' }]);
  // 확대하지 않는 부분(zoom: false)에 버튼이 없으면 도구 줄도 없다
  assert.doesNotMatch(sections[1][0], /data-aic-bar/);
  // CSS: 틀 하나, 플러그인마다 하나, 쪽의 것
  assert.equal(count(html, /\[data-aic-part="test\.a"\] text/g), 1);
  assert.ok(html.includes(`<style>\n${HTML_VIEW_CSS}\n[data-aic-part="test.a"] text { fill: #111111; }\n[data-aic-part="test.b"] p { margin: 0; }\nh1 { font-size: 20px; }\n</style>`));
  assert.ok(html.includes('<body>\n'));
  assert.doesNotMatch(html, /aic-fill"/);
});

test('부분이 없는 쪽은 스크립트를 하나도 허락하지 않고 틀의 CSS 도 넣지 않는다', () => {
  const html = htmlPage({ title: 'Only text', body: ['<p>hello &amp; bye</p>'] });
  assert.equal(cspOf(html), BASE_CSP("'none'"));
  assert.equal(count(html, /<script/gi), 0);
  assert.doesNotMatch(html, /<style>|<!--/);
});

test('CSP: 플러그인은 img-src, media-src, font-src 에 data: 와 blob: 만 더한다. 같은 지시는 합치고 차례는 늘 같다', () => {
  assert.equal(htmlCsp(['x', 'x']), BASE_CSP("'sha256-x'"));
  assert.equal(htmlCsp([], [{ 'img-src': ['blob:'] }]), BASE_CSP("'none'").replace('img-src data:', 'img-src data: blob:'));
  assert.equal(htmlCsp([], [{ 'font-src': ['data:'] }, { 'media-src': ['blob:', 'data:'] }, undefined]), `${BASE_CSP("'none'")}; media-src data: blob:; font-src data:`);
  for (const bad of [{ 'script-src': ['data:'] }, { 'default-src': ['data:'] }, { 'connect-src': ['blob:'] }, { 'media-src': ['https:'] }, { 'media-src': ["'self'"] }, { 'img-src': ['*'] }, { 'img-src': 'data:' }, ['img-src']]) {
    assert.throws(() => htmlCsp([], [bad as never]), /html-page: csp/, JSON.stringify(bad));
    assert.throws(() => partA({ csp: bad as never }), /html-page: csp/, JSON.stringify(bad));
  }
});

test('지킴 장치: 스크립트를 끝내거나 더하는 글, 틀린 id 와 hash, 같은 플러그인의 다른 스크립트, 창 전체 쪽의 부분 수를 거절한다', () => {
  const ok = partA();
  const refuse = (fn: () => unknown, re: RegExp) => assert.throws(fn, re);
  refuse(() => htmlPage({ title: 't', fill: true, body: [ok, partA()] }), /exactly one part, not 2/);
  refuse(() => htmlPage({ title: 't', fill: true, body: ['<p>x</p>'] }), /exactly one part, not 0/);
  refuse(() => htmlPage({ title: 't', body: [ok, { ...ok, script: B.script, hash: B.hash }] }), /share one script and one css/);
  refuse(() => htmlPage({ title: 't', body: [ok, { ...ok, css: '' }] }), /share one script and one css/);
  for (const s of ['<script>alert(1)</script>', '<SCRIPT src=x>', '</script>']) refuse(() => htmlPage({ title: 't', body: [s] }), /body markup must not contain/);
  // 부분의 마크업에는 자기 데이터 칸 밖의 script 가 없어야 하고, 자기 플러그인의 section 하나여야 한다
  refuse(() => htmlPage({ title: 't', body: [{ ...ok, markup: ok.markup.replace('</section>', '<script>alert(1)</script>\n</section>') }] }), /outside its data block/);
  refuse(() => htmlPage({ title: 't', body: [{ ...ok, markup: ok.markup.replace('data-aic-data>', 'data-aic-data><') }] }), /outside its data block/);
  refuse(() => htmlPage({ title: 't', body: [{ ...ok, plugin: 'test.b' }] }), /one data-aic-part section/);
  refuse(() => htmlPage({ title: 't', body: [{ ...ok, script: `${ok.script}</script><script>alert(1)` }] }), /script must not contain/);
  refuse(() => htmlPage({ title: 't', body: [{ ...ok, hash: 'abc' }] }), /hash must be a base64 sha256/);
  refuse(() => htmlPage({ title: 't', body: [{ ...ok, css: 'p{}</style><script>' }] }), /css must not contain/);
  refuse(() => htmlPage({ title: 't', body: [ok], css: '<!-- x' }), /css must not contain/);
  refuse(() => htmlPage({ title: 't', body: [{ ...ok, markup: undefined } as unknown as HtmlPart] }), /markup must be a string/);
  refuse(() => htmlPage({ title: 't', body: 'x' as never }), /body must be a list/);
  refuse(() => partA({ plugin: 'a b' }), /is not a plugin id/);
  refuse(() => partA({ plugin: 'x"y' }), /is not a plugin id/);
  refuse(() => partA({ script: '</SCRIPT >' }), /script must not contain/);
  refuse(() => partA({ script: 'a <!-- b' }), /script must not contain/);
  refuse(() => partA({ hash: `${A.hash}x` }), /hash must be a base64 sha256/);
  refuse(() => partA({ content: '<svg><script>alert(1)</script></svg>' }), /content must not contain/);
  refuse(() => partA({ content: '<svg></SCRIPT></svg>' }), /content must not contain/);
  refuse(() => partA({ buttons: [{ act: 'Fold', label: 'x', icon: '' }] }), /a button needs an act/);
  refuse(() => partA({ buttons: [{ act: 'x"y', label: 'x', icon: '' }] }), /a button needs an act/);
  refuse(() => partA({ buttons: [{ act: 'fit', label: 'x', icon: '' }] }), /button acts must differ/);
  refuse(() => partA({ css: '</style>' }), /css must not contain/);
  // 버튼의 이름과 아이콘은 바꿔 적는다
  const b = partA({ buttons: [{ act: 'go', label: '"><img>', icon: 'M0 0"/><script>' }] });
  assert.ok(b.markup.includes('data-aic-act="go" title="&quot;&gt;&lt;img&gt;" aria-label="&quot;&gt;&lt;img&gt;"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M0 0&quot;/&gt;&lt;script&gt;"/>'));
});

test('쪽에는 바깥 주소가 없다: 불러오는 태그, 주소, url(), @import 가 고정 스크립트 밖에 없다', () => {
  const html = htmlPage({ title: 'Report', meta: 'test.a 1.0', body: [partA(), partB(), '<p>x</p>'] });
  let rest = html;
  for (const s of executable(html)) rest = rest.replace(s.text, '');
  for (const re of [/https?:/i, /\/\/[a-z0-9]/i, /\bsrc\s*=/i, /\bhref\s*=/i, /<link/i, /@import/i, /url\(/i, /<iframe|<object|<embed|<img|<image|<use|<a\b|<form|<base/i]) {
    assert.doesNotMatch(rest, re, `${re}`);
  }
  // 틀의 CSS 는 부분의 구조(data-aic-*)와 aic- 로 시작하는 상태만 가리킨다
  for (const rule of HTML_VIEW_CSS.split('\n')) assert.match(rule, /^(body\.aic-fill|\[data-aic-|@media print \{ \[data-aic-)/, rule);
});

test('QuickJS(코어의 플러그인 실행기)에서도 돌고 V8 과 같은 쪽을 만든다', async () => {
  const text = fs.readFileSync(path.join(here, 'html-page.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.doesNotMatch(text, /^import /m, 'html-page.js 에는 import 가 없다');
  const body = text.replace(/^export \{[^}]*\};\n$/m, '');
  assert.notEqual(body, text);
  const code = `${body}\nglobalThis.__aicPlugin = { renderOutput(state, req) {
    const v = req.view;
    const a = (label, data) => htmlPart({ plugin: 'test.a', label, buttons: [{ act: 'fold', label: 'Fold all', icon: 'M7 4l5 5 5-5' }], content: v.svg, data, css: '[data-aic-part="test.a"] text { fill: #111111; }', script: v.a.script, hash: v.a.hash });
    const b = htmlPart({ plugin: 'test.b', label: 'B', zoom: false, content: '<p>table</p>', data: [1, 2], css: '[data-aic-part="test.b"] p { margin: 0; }', script: v.b.script, hash: v.b.hash, csp: { 'media-src': ['blob:'] } });
    return { ok: true, content: htmlPage({ title: v.title, meta: 'q', body: ['<h1>T</h1>', a('A <b>"one"</b>', { title: v.title }), b, a('A two', { title: 'second' })] }) };
  } };`;
  const runner = await PluginRunner.create();
  const plugin = makePlugin({ id: 'test.html', version: '0.0.1', logic: 'logic.js' } as Manifest, code);
  const view = { svg: SVG, title: NASTY.join(' '), a: { script: A.script, hash: A.hash }, b: { script: B.script, hash: B.hash } };
  const got = runner.call(plugin, 'renderOutput', [{ records: {} }, { format: 'html', revision: 'r1', view }]) as unknown as { ok: boolean; content: string };
  const want = htmlPage({ title: NASTY.join(' '), meta: 'q', body: ['<h1>T</h1>', partA(), partB(), partA({ label: 'A two', data: { title: 'second' } })] });
  assert.equal(got.content, want);
});

test('QuickJS 의 메모리 한도 64MB 에서 데이터 칸이 큰 쪽(약 5.6MB)을 만든다. 데이터 칸을 정규식으로 찾던 때는 메모리 한도를 넘었다', async () => {
  const body = fs.readFileSync(path.join(here, 'html-page.js'), 'utf8').replace(/\r\n/g, '\n').replace(/^export \{[^}]*\};\n$/m, '');
  const code = `${body}\nglobalThis.__aicPlugin = { renderOutput(state, req) {
    const data = [];
    for (let i = 0; i < 200000; i++) data.push([i * 1.25, i * 2.5, 'p' + i]);
    const part = htmlPart({ plugin: 'test.big', label: 'big', content: '<svg viewBox="0 0 10 10"></svg>', data, script: req.view.script, hash: req.view.hash });
    const page = htmlPage({ title: 'big', fill: true, body: [part] });
    return { ok: true, content: String(page.length) };
  } };`;
  const runner = await PluginRunner.create();
  const plugin = makePlugin({ id: 'test.big', version: '0.0.1', logic: 'logic.js' } as Manifest, code);
  // 기본 한도(256MB)에서는 정규식으로도 된다. 정규식이 돌아오면 실패하도록 이 시험을 쓴 때의 한도 64MB 로 부른다
  const limits = { ...DEFAULT_LIMITS, memoryBytes: 64 * 1024 * 1024 };
  const got = runner.call(plugin, 'renderOutput', [{ records: {} }, { format: 'html', revision: 'r1', view: { script: A.script, hash: A.hash } }], limits) as unknown as { content: string };
  assert.ok(Number(got.content) > 5 * 1024 * 1024, got.content);
});

test('html-page.js 가 내보내는 이름이 html-page.d.ts 에 적은 것과 같다', async () => {
  const names = Object.keys(await import('./html-page.js')).sort();
  const declared = [...fs.readFileSync(path.join(here, 'html-page.d.ts'), 'utf8').matchAll(/^export (?:const|function) (\w+)/gm)].map((m) => m[1]).sort();
  assert.deepEqual(names, declared);
});

// --- 브라우저 쪽: htmlview 표시 사이의 글을 가짜 문서에서 돌린다 ---

const REGION = htmlRegion(path.join(here, 'html-page.js'), 'htmlview');

test('htmlview 표시 사이는 import 없이 혼자 돌고, 시각, 난수, 타이머, 바깥 요청을 쓰지 않는다', () => {
  assert.doesNotMatch(REGION, /\bimport\b|\bexport\b|\bDate\b|Math\.random|setTimeout|setInterval|\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|\beval\s*\(|new Function|localStorage|sessionStorage|cookie|location|https?:|url\(|<\/script|<script|<!--/i);
  const lib = vm.runInNewContext(`${REGION}\n({ htmlViewZoom, htmlViewParts, htmlViewData, htmlViewButton, htmlText })`, {});
  assert.deepEqual(Object.keys(lib), ['htmlViewZoom', 'htmlViewParts', 'htmlViewData', 'htmlViewButton', 'htmlText']);
  // 브라우저의 htmlText 는 논리의 것과 같은 글이다
  for (const t of NASTY) assert.equal(lib.htmlText(t), htmlText(t));
});

type Handler = (ev: any) => void;
function listeners() {
  const all = new Map<string, Handler[]>();
  return {
    add: (type: string, fn: Handler) => all.set(type, [...(all.get(type) ?? []), fn]),
    fire: (type: string, ev: unknown) => {
      for (const fn of all.get(type) ?? []) fn(ev);
    },
    has: (type: string) => (all.get(type) ?? []).length > 0,
  };
}
const classes = (set: Set<string>) => ({ add: (c: string) => void set.add(c), remove: (c: string) => void set.delete(c), contains: (c: string) => set.has(c) });
const event = (o: Record<string, unknown>) => ({ ...o, prevented: false, preventDefault() {
  this.prevented = true;
} });

/**
 * 쪽 하나. fill 이면 body 가 aic-fill 이다. observe 면 창에 가짜 IntersectionObserver 가 있고, seen(target, yes) 가 그 요소를 지켜보는
 * 것들에게 보이게 되었는지(yes) 알린다.
 */
function fakeDoc(fill: boolean, observe = false) {
  const bodyClasses = new Set<string>(fill ? ['aic-fill'] : []);
  const on = listeners();
  const errors: unknown[] = [];
  const winOn = listeners();
  const doc: any = { body: { classList: classes(bodyClasses) }, addEventListener: on.add, parts: [] as any[] };
  doc.querySelectorAll = (s: string) => (s === '[data-aic-part]' ? doc.parts.map((p: any) => p.root) : []);
  const watched: Array<{ target: unknown; fn: (entries: Array<{ target: unknown; isIntersecting: boolean }>) => void }> = [];
  const win: any = { addEventListener: winOn.add, console: { error: (e: unknown) => void errors.push(e) } };
  if (observe) {
    win.IntersectionObserver = class {
      constructor(readonly fn: (entries: Array<{ target: unknown; isIntersecting: boolean }>) => void) {}
      observe(target: unknown) {
        watched.push({ target, fn: this.fn });
      }
    };
  }
  const seen = (target: unknown, yes: boolean) => {
    for (const w of watched) if (w.target === target) w.fn([{ target, isIntersecting: yes }]);
  };
  return { doc, win, bodyClasses, on, errors, watched, seen, resize: () => winOn.fire('resize', {}) };
}

/**
 * 부분 하나. 무대는 1000 x 300(멈춘 그림의 높이)이고 왼쪽 위가 (10, 20)이다. stage 를 false 로 주면 무대가 없다.
 * img 를 주면 무대에 svg 대신 그림(img)이 있고, 그 width 와 height 속성은 img 의 값이다(null 이면 속성이 없다).
 * scale 을 주면 무대가 CSS transform 으로 그만큼 줄거나 커진 곳에 있다(슬라이드의 쪽). getBoundingClientRect 는 바뀐 크기를,
 * offsetWidth 와 offsetHeight 는 바뀌기 전의 크기(clientWidth 와 clientHeight 와 같다)를 준다.
 */
function fakePart(doc: any, o: { plugin?: string; data?: string | null; stage?: boolean; acts?: string[]; img?: { width: string | null; height: string | null }; scale?: number; grow?: boolean } = {}) {
  const stageOn = listeners();
  const rootOn = listeners();
  const seen = { viewBox: '', captured: [] as number[] };
  const svg = { setAttribute: (n: string, v: string) => void (n === 'viewBox' && (seen.viewBox = v)) };
  const imgAttrs = o.img;
  const img = { getAttribute: (n: string) => (imgAttrs && (n === 'width' || n === 'height') ? imgAttrs[n] : null), style: { transform: '' } };
  const stageClasses = new Set<string>();
  const stage: any = {
    clientWidth: 1000,
    clientHeight: 300,
    get offsetWidth() {
      return Math.round(this.clientWidth);
    },
    get offsetHeight() {
      return Math.round(this.clientHeight);
    },
    querySelector: (s: string) => (imgAttrs ? (s === 'img' ? img : null) : s === 'svg' ? svg : null),
    addEventListener: stageOn.add,
    classList: classes(stageClasses),
    getBoundingClientRect: () => (o.scale === undefined ? { left: 10, top: 20 } : { left: 10, top: 20, width: stage.clientWidth * o.scale, height: stage.clientHeight * o.scale }),
    setPointerCapture: (id: number) => void seen.captured.push(id),
  };
  const buttons: Record<string, any> = {};
  for (const act of o.acts ?? ['zoom-in', 'zoom-out', 'fit']) {
    const on = listeners();
    buttons[act] = { addEventListener: on.add, click: () => on.fire('click', {}) };
  }
  const bar = { hidden: true };
  const attrs = new Map([['data-aic-part', o.plugin ?? 'test.a']]);
  const rootClasses = new Set<string>();
  const style: Record<string, string> = {};
  const root: any = {
    ownerDocument: doc,
    getAttribute: (n: string) => attrs.get(n) ?? null,
    hasAttribute: (n: string) => attrs.has(n),
    setAttribute: (n: string, v: string) => void attrs.set(n, v),
    classList: classes(rootClasses),
    style: { setProperty: (n: string, v: string) => void (style[n] = v) },
    addEventListener: rootOn.add,
    contains: (t: unknown) => t === root || t === stage || Object.values(buttons).includes(t),
    querySelector: (s: string) => {
      if (s === 'script[data-aic-data]') return o.data === null ? null : { textContent: o.data ?? '{"ok":true}' };
      if (s === '[data-aic-stage]') return o.stage === false ? null : stage;
      if (s === '[data-aic-bar]') return bar;
      const act = /^\[data-aic-act="([a-z-]+)"\]$/.exec(s);
      return act ? (buttons[act[1]] ?? null) : null;
    },
  };
  // grow 를 주면 root.closest 가 있고, true 면 부분이 data-aic-grow 를 가진 요소(화면을 넣은 발표 자료의 무대) 안에 있다
  if (o.grow !== undefined) root.closest = (s: string) => (s === '[data-aic-grow]' && o.grow ? { grow: true } : null);
  doc.parts.push({ root });
  return {
    root,
    attrs,
    rootClasses,
    rootOn,
    style,
    stage,
    stageOn,
    stageClasses,
    bar,
    buttons,
    seen,
    img,
    wheel: (clientX: number, clientY: number, deltaY: number, more: Record<string, unknown> = {}) => {
      const ev = event({ clientX, clientY, deltaY, deltaMode: 0, ...more });
      stageOn.fire('wheel', ev);
      return ev;
    },
    pointer: (type: string, pointerId: number, clientX: number, clientY: number) => stageOn.fire(type, { pointerId, clientX, clientY, button: 0 }),
    click: () => stageOn.fire('click', { target: stage }),
    /** 지금 보는 곳. k 는 배율, a 와 b 는 무대의 왼쪽 위에 보이는 그림의 점. svg 는 viewBox 에서, 그림은 transform 에서 읽는다. */
    view: () => {
      if (imgAttrs) {
        const m = /^translate\((-?[\d.e+-]+)px, (-?[\d.e+-]+)px\) scale\(([\d.e+-]+)\)$/.exec(img.style.transform);
        assert.ok(m, `transform: ${img.style.transform}`);
        const [tx, ty, k] = m.slice(1).map(Number);
        return { k, a: -tx / k, b: -ty / k };
      }
      const [a, b, vw] = seen.viewBox.split(' ').map(Number);
      return { k: stage.clientWidth / vw, a, b };
    },
  };
}

const lib = () => vm.runInNewContext(`${REGION}\n({ htmlViewZoom, htmlViewParts, htmlViewData, htmlViewButton })`, {});
const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} 와 ${b}`);

/** 창 전체를 쓰는 부분 하나를 켠다. 그림은 2000 x 1000 이다. */
function filled(opts: Record<string, unknown> = {}) {
  const d = fakeDoc(true);
  const p = fakePart(d.doc);
  p.stage.clientHeight = 700;
  const clicks: unknown[] = [];
  const zoom = lib().htmlViewZoom(p.root, d.win, { content: () => ({ width: 2000, height: 1000 }), onClick: (ev: unknown) => clicks.push(ev), ...opts });
  zoom.fit();
  return { ...d, p, zoom, clicks };
}

test('켜기와 맞춤: 창 전체를 쓰는 부분은 쪽과 함께 켜지고, 그림 전체를 가운데에 맞추되 1 배보다 키우지 않는다', () => {
  const { p, bodyClasses, zoom } = filled();
  assert.ok(bodyClasses.has('aic-live') && p.rootClasses.has('aic-live') && p.rootClasses.has('aic-active'));
  assert.equal(p.bar.hidden, false);
  assert.equal(p.style['--aic-h'], undefined, '창 전체를 쓰는 부분은 높이를 재지 않는다');
  // 2000 x 1000 을 1000 x 700 에: 0.5 배, 위아래로 100 씩 남는다
  assert.equal(p.seen.viewBox, '0 -200 2000 1400');
  assert.deepEqual(JSON.stringify(zoom.get()), JSON.stringify({ k: 0.5, tx: 0, ty: 100 }));
  for (const type of ['click', 'wheel', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel']) assert.ok(p.stageOn.has(type), type);
  // 작은 그림은 키우지 않고, 그림의 왼쪽 위가 (0, 0)이 아니어도 가운데에 놓는다
  const d = fakeDoc(true);
  const q = fakePart(d.doc);
  q.stage.clientHeight = 700;
  lib().htmlViewZoom(q.root, d.win, { content: () => ({ x: 100, y: 50, width: 400, height: 300 }) }).fit();
  assert.equal(q.seen.viewBox, '-200 -150 1000 700');
  // fitMax 를 주면 그만큼 키운다
  const e = fakeDoc(true);
  const r = fakePart(e.doc);
  r.stage.clientHeight = 700;
  lib().htmlViewZoom(r.root, e.win, { content: () => ({ width: 400, height: 300 }), fitMax: 2 }).fit();
  near(r.view().k, 2, 'fitMax');
});

test('휠과 버튼: 휠은 커서 아래 점을, + 와 - 는 가운데를 그대로 두고, 한도(기본 0.2 와 4, 바꿀 수 있다)를 넘지 않으며 맞춤은 처음으로 돌린다', () => {
  const { p } = filled();
  const first = p.seen.viewBox;
  const under = (x: number, y: number) => {
    const v = p.view();
    return { x: v.a + x / v.k, y: v.b + y / v.k };
  };
  const p0 = under(300, 200);
  const ev = p.wheel(310, 220, -100);
  assert.equal(ev.prevented, true);
  near(p.view().k, 0.5 * Math.pow(1.0015, 100), '휠 한 칸');
  near(under(300, 200).x, p0.x, '커서 아래 가로');
  near(under(300, 200).y, p0.y, '커서 아래 세로');
  // 줄 단위와 쪽 단위의 휠도 한 번에 1.5 배를 넘지 않는다
  let k = p.view().k;
  p.wheel(310, 220, -50, { deltaMode: 1 });
  near(p.view().k, k * 1.5, '줄 단위');
  k = p.view().k;
  p.wheel(310, 220, 3, { deltaMode: 2 });
  near(p.view().k, k / 1.5, '쪽 단위');
  const c0 = under(500, 350);
  k = p.view().k;
  p.buttons['zoom-in'].click();
  near(p.view().k, k * 1.25, '+');
  near(under(500, 350).x, c0.x, '+ 의 가운데');
  p.buttons['zoom-out'].click();
  near(p.view().k, k, '-');
  near(under(500, 350).y, c0.y, '- 의 가운데');
  for (let i = 0; i < 40; i += 1) p.wheel(310, 220, -300);
  near(p.view().k, 4, '가장 큰 배율');
  for (let i = 0; i < 80; i += 1) p.buttons['zoom-out'].click();
  near(p.view().k, 0.2, '가장 작은 배율');
  p.buttons['fit'].click();
  assert.equal(p.seen.viewBox, first);
  // 맞춘 배율이 0.2 보다 작으면 그보다 더 줄이지 않는다
  const big = filled({ content: () => ({ width: 20000, height: 1000 }) });
  for (let i = 0; i < 80; i += 1) big.p.buttons['zoom-out'].click();
  near(big.p.view().k, 1000 / 20000, '맞춘 배율이 가장 작은 배율');
  const limited = filled({ zoomMax: 2, zoomMin: 0.4 });
  for (let i = 0; i < 40; i += 1) limited.p.wheel(310, 220, -300);
  near(limited.p.view().k, 2, 'zoomMax');
  for (let i = 0; i < 80; i += 1) limited.p.wheel(310, 220, 300);
  near(limited.p.view().k, 0.4, 'zoomMin');
});

test('끌기와 누르기: 5 픽셀 안의 흔들림은 누르기, 그보다 멀면 옮기고 그 뒤의 click 은 onClick 에 넘기지 않는다. 두 손가락은 확대한다', () => {
  const { p, clicks } = filled();
  const v0 = p.view();
  p.pointer('pointerdown', 1, 110, 120);
  p.pointer('pointermove', 1, 112, 121);
  assert.equal(p.view().a, v0.a, '5 픽셀 안은 옮기지 않는다');
  p.pointer('pointermove', 1, 150, 160);
  near(p.view().a, v0.a - 40 / v0.k, '가로로 옮김');
  near(p.view().b, v0.b - 40 / v0.k, '세로로 옮김');
  assert.ok(p.stageClasses.has('aic-panning'));
  assert.deepEqual(p.seen.captured, [1]);
  p.pointer('pointerup', 1, 150, 160);
  assert.ok(!p.stageClasses.has('aic-panning'));
  p.click();
  assert.equal(clicks.length, 0, '끈 뒤의 click');
  p.pointer('pointerdown', 1, 300, 300);
  p.pointer('pointermove', 1, 302, 301);
  p.pointer('pointerup', 1, 302, 301);
  p.click();
  assert.equal(clicks.length, 1, '조금 흔들린 누르기');
  // 오른쪽 단추는 무시한다
  p.stageOn.fire('pointerdown', { pointerId: 3, clientX: 0, clientY: 0, button: 2 });
  p.pointer('pointermove', 3, 300, 300);
  assert.equal(p.view().a, p.view().a);
  // 두 손가락 사이가 두 배가 되면 배율도 두 배이고, 두 손가락의 가운데 점을 따라간다
  const k = p.view().k;
  p.pointer('pointerdown', 1, 210, 220);
  p.pointer('pointerdown', 2, 260, 220);
  p.pointer('pointermove', 2, 310, 220);
  near(p.view().k, k * 2, '두 손가락 확대');
  // 하나를 떼면 남은 손가락으로 이어서 옮긴다
  p.pointer('pointerup', 2, 310, 220);
  const before = p.view();
  p.pointer('pointermove', 1, 250, 220);
  near(p.view().a, before.a - 40 / before.k, '남은 손가락으로 옮김');
  p.pointer('pointerup', 1, 250, 220);
  p.click();
  assert.equal(clicks.length, 1, '두 손가락 뒤의 click');
});

test('창 크기: 사람이 움직이지 않았으면 다시 맞추고, 움직였으면 배율을 둔다. set 은 사람이 움직인 것으로 치지 않는다', () => {
  const { p, zoom, resize } = filled();
  p.stage.clientWidth = 400;
  resize();
  near(p.view().k, 0.2, '좁은 창에 다시 맞춤');
  zoom.set({ k: 0.3, tx: 1, ty: 2 });
  near(p.view().k, 0.3, 'set');
  resize();
  near(p.view().k, 0.2, 'set 뒤에도 다시 맞춤');
  p.buttons['zoom-in'].click();
  const k = p.view().k;
  p.stage.clientWidth = 900;
  resize();
  near(p.view().k, k, '확대한 뒤에는 그대로');
  p.buttons['fit'].click();
  near(p.view().k, 900 / 2000, '맞춤 버튼은 다시 맞추고 사람이 움직이지 않은 것으로 돌린다');
  p.stage.clientWidth = 1000;
  resize();
  near(p.view().k, 0.5, '맞춤 뒤의 창 크기');
});

test('문서 안의 부분: 누르기 전에는 휠과 한 손가락이 문서를 움직이고, Ctrl 이나 Command 와 함께면 확대하며, 누른 뒤에는 이 부분이 받는다', () => {
  const d = fakeDoc(false);
  const p = fakePart(d.doc);
  const zoom = lib().htmlViewZoom(p.root, d.win, { content: () => ({ width: 2000, height: 1000 }) });
  // 멈춘 그림의 높이(300)를 잰 뒤에 켠다. 쪽 전체는 바꾸지 않는다
  assert.equal(p.style['--aic-h'], '300px');
  assert.ok(p.rootClasses.has('aic-live') && !p.rootClasses.has('aic-active'));
  assert.equal(d.bodyClasses.has('aic-live'), false);
  p.stage.clientHeight = 700;
  zoom.fit();
  const k = p.view().k;
  assert.equal(p.wheel(310, 220, -100).prevented, false, '누르기 전의 휠은 문서를 내린다');
  near(p.view().k, k, '그대로');
  assert.equal(p.wheel(310, 220, -100, { ctrlKey: true }).prevented, true, 'Ctrl 과 함께면 확대한다');
  assert.ok(p.view().k > k);
  const k2 = p.view().k;
  assert.equal(p.wheel(310, 220, -100, { metaKey: true }).prevented, true, 'Command 와 함께면 확대한다');
  assert.ok(p.view().k > k2);
  // 부분을 누르면 이 부분이 휠을 받는다
  p.rootOn.fire('pointerdown', { target: p.stage, pointerType: 'mouse' });
  assert.ok(p.rootClasses.has('aic-active'));
  assert.equal(p.wheel(310, 220, -100).prevented, true);
  // 손가락이 떨어지며 나는 pointerleave 와, 누른 채 나가는 마우스는 그대로 둔다
  p.rootOn.fire('pointerleave', { pointerType: 'touch' });
  assert.ok(p.rootClasses.has('aic-active'));
  p.pointer('pointerdown', 1, 100, 100);
  p.rootOn.fire('pointerleave', { pointerType: 'mouse' });
  assert.ok(p.rootClasses.has('aic-active'), '끄는 중');
  p.pointer('pointerup', 1, 100, 100);
  // 마우스가 부분 밖으로 나가면 다시 문서가 받는다
  p.rootOn.fire('pointerleave', { pointerType: 'mouse' });
  assert.ok(!p.rootClasses.has('aic-active'));
  assert.equal(p.wheel(310, 220, -100).prevented, false);
  // 부분 안을 누르면 다시 받고, 밖을 누르면 문서가 받는다
  p.rootOn.fire('pointerdown', { target: p.stage, pointerType: 'touch' });
  d.on.fire('pointerdown', { target: p.stage });
  assert.ok(p.rootClasses.has('aic-active'), '안을 누름');
  d.on.fire('pointerdown', { target: { elsewhere: true } });
  assert.ok(!p.rootClasses.has('aic-active'), '밖을 누름');
  // 버튼은 누르기 전에도 돈다
  const k3 = p.view().k;
  p.buttons['zoom-in'].click();
  near(p.view().k, k3 * 1.25, '+');
});

test('transform 으로 줄이거나 키운 쪽(슬라이드의 페이지): 휠은 커서 아래 점을 두고, 끈 점과 두 손가락의 가운데는 손을 따라가며, 누르기와 끌기는 화면의 픽셀로 가른다', () => {
  for (const scale of [0.5, 0.25, 2]) {
    const d = fakeDoc(false);
    const p = fakePart(d.doc, { scale });
    p.stage.clientHeight = 700;
    const clicks: unknown[] = [];
    const zoom = lib().htmlViewZoom(p.root, d.win, { content: () => ({ width: 2000, height: 1000 }), onClick: (ev: unknown) => clicks.push(ev) });
    zoom.fit();
    p.rootOn.fire('pointerdown', { target: p.stage, pointerType: 'mouse' });
    // 화면의 점 (x, y) 아래에 있는 그림의 점. 무대의 점은 (화면의 점 - 무대의 왼쪽 위) / scale 이다
    const under = (x: number, y: number) => {
      const v = p.view();
      return { x: v.a + (x - 10) / scale / v.k, y: v.b + (y - 20) / scale / v.k };
    };
    const cursor = { x: 10 + 300 * scale, y: 20 + 200 * scale };
    const p0 = under(cursor.x, cursor.y);
    assert.equal(p.wheel(cursor.x, cursor.y, -100).prevented, true);
    assert.ok(p.view().k > 0.5, `${scale}: 휠 확대`);
    near(under(cursor.x, cursor.y).x, p0.x, `${scale}: 커서 아래 가로`);
    near(under(cursor.x, cursor.y).y, p0.y, `${scale}: 커서 아래 세로`);
    // 끌기: 화면에서 손이 움직인 만큼 손 아래의 그림 점이 따라간다(무대에서는 그 거리 / scale)
    const from = { x: 10 + 100 * scale, y: 20 + 100 * scale };
    const grabbed = under(from.x, from.y);
    p.pointer('pointerdown', 1, from.x, from.y);
    p.pointer('pointermove', 1, from.x + 40, from.y + 30);
    near(under(from.x + 40, from.y + 30).x, grabbed.x, `${scale}: 끈 점이 손을 따라간다(가로)`);
    near(under(from.x + 40, from.y + 30).y, grabbed.y, `${scale}: 끈 점이 손을 따라간다(세로)`);
    p.pointer('pointerup', 1, from.x + 40, from.y + 30);
    p.click();
    assert.equal(clicks.length, 0, `${scale}: 끈 뒤의 click`);
    // 화면에서 4 픽셀 흔들린 누르기는 무대에서 몇 픽셀이든(0.25 배면 16) 누르기다
    const still = p.view();
    p.pointer('pointerdown', 1, 300, 300);
    p.pointer('pointermove', 1, 303, 301);
    assert.deepEqual(p.view(), still, `${scale}: 흔들림은 옮기지 않는다`);
    p.pointer('pointerup', 1, 303, 301);
    p.click();
    assert.equal(clicks.length, 1, `${scale}: 흔들린 누르기는 onClick 에 간다`);
    // 두 손가락 사이가 두 배가 되면 배율도 두 배이고, 처음 두 손가락의 가운데에 있던 그림 점이 새 가운데에 온다
    const k = p.view().k;
    const mid = under(235, 220);
    p.pointer('pointerdown', 1, 210, 220);
    p.pointer('pointerdown', 2, 260, 220);
    p.pointer('pointermove', 2, 310, 220);
    near(p.view().k, k * 2, `${scale}: 두 손가락 확대`);
    near(under(260, 220).x, mid.x, `${scale}: 두 손가락의 가운데(가로)`);
    near(under(260, 220).y, mid.y, `${scale}: 두 손가락의 가운데(세로)`);
    p.pointer('pointerup', 2, 310, 220);
    p.pointer('pointerup', 1, 210, 220);
  }
  // transform 이 없는 쪽은 offsetWidth 의 반올림(1 픽셀 안)을 배율로 읽지 않는다
  const d = fakeDoc(true);
  const p = fakePart(d.doc, { scale: 1 });
  p.stage.clientWidth = 1000.4;
  p.stage.clientHeight = 700;
  lib().htmlViewZoom(p.root, d.win, { content: () => ({ width: 2000, height: 1000 }) }).fit();
  const v = p.view();
  p.wheel(310, 220, -100);
  const after = p.view();
  near(after.a + 300 / after.k, v.a + 300 / v.k, '1 배의 커서 아래 가로');
});

test('숨긴 곳(display: none 인 슬라이드)에서 켠 부분: 보이게 되면 멈춘 그림의 높이를 정하고 맞추며, 숨은 동안의 창 크기는 건드리지 않고, 다시 보일 때 크기가 바뀌었으면 다시 맞춘다', () => {
  const d = fakeDoc(false, true);
  const p = fakePart(d.doc);
  p.stage.clientWidth = 0;
  p.stage.clientHeight = 0;
  const zoom = lib().htmlViewZoom(p.root, d.win, { content: () => ({ width: 2000, height: 1000 }) });
  zoom.fit();
  assert.equal(p.style['--aic-h'], undefined, '숨은 무대는 높이를 재지 않는다');
  assert.ok(p.rootClasses.has('aic-live'));
  assert.deepEqual(d.watched.map((w) => w.target), [p.root], '부분이 보이게 되는지 지켜본다');
  const hidden = p.seen.viewBox;
  d.resize();
  d.seen(p.root, false);
  d.on.fire('aic-view-shown', {});
  assert.equal(p.seen.viewBox, hidden, '숨은 동안에는 맞추지 않는다');
  // 보이게 된다. 너비 1000 의 무대에서 2000 x 1000 그림의 멈춘 높이는 500 이고, CSS 가 그 높이를 주면 거기에 맞춘다
  p.stage.clientWidth = 1000;
  p.stage.clientHeight = 500;
  d.seen(p.root, true);
  assert.equal(p.style['--aic-h'], '500px');
  assert.equal(p.seen.viewBox, '0 0 2000 1000', '보인 크기에 맞춘다');
  // 크기가 같으면 다시 보여도 그대로다(마인드맵이 접은 자리에 둔 보기를 지킨다)
  zoom.set({ k: 0.3, tx: 5, ty: 6 });
  const kept = p.seen.viewBox;
  d.seen(p.root, true);
  d.on.fire('aic-view-shown', {});
  assert.equal(p.seen.viewBox, kept);
  // 숨은 동안 무대의 크기가 바뀌면 다시 보일 때(aic-view-shown 으로도) 맞춘다. 높이는 처음 보일 때 한 번만 정한다
  p.stage.clientWidth = 0;
  d.resize();
  assert.equal(p.seen.viewBox, kept, '숨은 동안의 창 크기');
  p.stage.clientWidth = 800;
  d.on.fire('aic-view-shown', {});
  near(p.view().k, 0.4, '800 너비에 다시 맞춤');
  assert.equal(p.style['--aic-h'], '500px');
  // 사람이 확대한 뒤에는 크기가 바뀌어도 배율을 둔다
  p.buttons['zoom-in'].click();
  const k = p.view().k;
  p.stage.clientWidth = 900;
  d.seen(p.root, true);
  near(p.view().k, k, '확대한 뒤에는 그대로');
  // IntersectionObserver 가 없는 브라우저에서도 aic-view-shown 이나 창 크기로 보이게 된 것을 안다
  const e = fakeDoc(false);
  const q = fakePart(e.doc);
  q.stage.clientWidth = 0;
  lib().htmlViewZoom(q.root, e.win, { content: () => ({ width: 400, height: 300 }) }).fit();
  q.stage.clientWidth = 1000;
  q.stage.clientHeight = 300;
  e.on.fire('aic-view-shown', {});
  assert.equal(q.style['--aic-h'], '300px', '그림이 무대보다 좁으면 제 높이다');
  assert.equal(q.seen.viewBox, '-300 0 1000 300');
  // 창 전체를 쓰는 부분과 처음부터 보이는 부분은 지켜보기만 하고 높이를 다시 정하지 않는다
  const f = fakeDoc(true, true);
  const r = fakePart(f.doc);
  lib().htmlViewZoom(r.root, f.win, { content: () => ({ width: 400, height: 300 }) }).fit();
  assert.deepEqual(f.watched, [], '창 전체를 쓰는 부분은 지켜보지 않는다');
  const g = fakeDoc(false, true);
  const s = fakePart(g.doc);
  lib().htmlViewZoom(s.root, g.win, { content: () => ({ width: 400, height: 300 }) }).fit();
  assert.equal(s.style['--aic-h'], '300px', '보이는 부분은 멈춘 그림을 잰다');
  g.seen(s.root, true);
  assert.equal(s.style['--aic-h'], '300px');
});

test('키워 채우는 곳(data-aic-grow 안): 맞출 때 작은 그림을 zoomMax 배까지 키워 무대를 채우고, 처음 높이는 무대의 너비에 맞춘 그림의 높이다. 밖은 그대로다', () => {
  /** 문서 안의 보이는 부분 하나를 켠다. 멈춘 그림의 높이는 300, 무대는 켠 뒤 1000 x 700 이다. */
  const visible = (grow: boolean | undefined, opts: Record<string, unknown> = {}, box = { width: 400, height: 300 }) => {
    const d = fakeDoc(false);
    const p = fakePart(d.doc, { grow });
    const zoom = lib().htmlViewZoom(p.root, d.win, { content: () => box, ...opts });
    const h = p.style['--aic-h'];
    p.stage.clientHeight = 700;
    zoom.fit();
    return { d, p, zoom, h };
  };
  // 400 x 300 을 1000 x 700 에: 가로 2.5 배, 세로 7/3 배 가운데 작은 것으로 키우고 가운데에 놓는다
  const g = visible(true);
  near(g.p.view().k, 7 / 3, '키워 채움');
  near(g.zoom.get().ty, 0, '세로를 채운다');
  near(g.zoom.get().tx, (1000 - 400 * (7 / 3)) / 2, '가로는 가운데');
  // 처음 높이: 멈춘 그림(300)이 아니라 무대의 너비(1000)에 맞춘 그림의 높이(750). CSS 가 한도를 둔다
  assert.equal(g.h, '750px');
  // 밖(closest 가 없거나 data-aic-grow 가 없음)은 1 배보다 키우지 않고 멈춘 그림의 높이를 쓴다
  for (const grow of [undefined, false]) {
    const n = visible(grow);
    near(n.p.view().k, 1, `${grow}: 키우지 않는다`);
    assert.equal(n.h, '300px', `${grow}: 멈춘 그림의 높이`);
    assert.equal(n.p.seen.viewBox, '-300 -200 1000 700');
  }
  // 아주 작은 그림은 zoomMax(기본 4, 바꿀 수 있다)까지만 키우고, fitMax 는 쓰지 않는다
  near(visible(true, {}, { width: 100, height: 50 }).p.view().k, 4, 'zoomMax 기본');
  near(visible(true, { zoomMax: 6 }, { width: 100, height: 50 }).p.view().k, 6, 'zoomMax 6');
  near(visible(true, { fitMax: 2 }, { width: 100, height: 50 }).p.view().k, 4, 'fitMax 는 쓰지 않는다');
  near(visible(false, { fitMax: 2 }, { width: 100, height: 50 }).p.view().k, 2, '밖에서는 fitMax 를 쓴다');
  // 큰 그림은 밖과 같이 줄여 맞춘다
  near(visible(true, {}, { width: 2000, height: 1000 }).p.view().k, 0.5, '큰 그림');
  // 키운 뒤에도 + 는 zoomMax 에서, - 는 zoomMin 에서 멈춘다
  for (let i = 0; i < 20; i += 1) g.p.buttons['zoom-in'].click();
  near(g.p.view().k, 4, '가장 큰 배율');
  for (let i = 0; i < 80; i += 1) g.p.buttons['zoom-out'].click();
  near(g.p.view().k, 0.2, '가장 작은 배율');
  g.p.buttons['fit'].click();
  near(g.p.view().k, 7 / 3, '맞춤은 다시 키운다');
  // 숨긴 곳(display: none 인 슬라이드)에서 켠 부분도 처음 보일 때 무대의 너비에 맞춘 높이를 정한다. 밖은 그림이 좁으면 제 높이다
  for (const [grow, want] of [[true, '750px'], [false, '300px']] as const) {
    const d = fakeDoc(false, true);
    const p = fakePart(d.doc, { grow });
    p.stage.clientWidth = 0;
    p.stage.clientHeight = 0;
    lib().htmlViewZoom(p.root, d.win, { content: () => ({ width: 400, height: 300 }) }).fit();
    assert.equal(p.style['--aic-h'], undefined);
    p.stage.clientWidth = 1000;
    p.stage.clientHeight = 750;
    d.seen(p.root, true);
    assert.equal(p.style['--aic-h'], want, `${grow}: 처음 보일 때의 높이`);
    near(p.view().k, grow ? 2.5 : 1, `${grow}: 처음 보일 때의 맞춤`);
  }
});

test('쪽 자신의 고정 스크립트(script, hash): 부분의 스크립트 뒤에 들고 CSP 가 그 sha256 도 허락한다. 둘은 함께 주고, 스크립트를 끝내는 글과 틀린 hash 는 거절한다', () => {
  const own = '\n(function () {\ndocument.documentElement.setAttribute("data-deck", "1");\n})();\n';
  const html = htmlPage({ title: 'Deck', body: ['<h1>T</h1>', partA(), partB()], script: own, hash: sha256(own) });
  assert.deepEqual(executable(html).map((s) => s.text), [A.script, B.script, own], '쪽의 스크립트는 부분의 것 뒤다');
  assert.equal(cspOf(html), `${BASE_CSP(`'sha256-${A.hash}' 'sha256-${B.hash}' 'sha256-${sha256(own)}'`)}; media-src blob:`);
  assert.ok(html.endsWith(`<script>${own}</script>\n</body>\n</html>\n`));
  // 부분이 없어도 쪽의 스크립트 하나만 허락하고, 틀의 CSS 는 넣지 않는다
  const alone = htmlPage({ title: 'x', body: ['<p>x</p>'], script: own, hash: sha256(own) });
  assert.equal(cspOf(alone), BASE_CSP(`'sha256-${sha256(own)}'`));
  assert.doesNotMatch(alone, /<style>/);
  const refuse = (p: Record<string, unknown>, re: RegExp) => assert.throws(() => htmlPage({ title: 't', body: ['<p>x</p>'], ...p }), re);
  refuse({ script: own }, /script and hash of the page go together/);
  refuse({ hash: sha256(own) }, /script and hash of the page go together/);
  refuse({ script: `${own}</script><script>alert(1)`, hash: sha256(own) }, /script must not contain/);
  refuse({ script: 'a <!-- b', hash: sha256(own) }, /script must not contain/);
  refuse({ script: own, hash: 'abc' }, /hash must be a base64 sha256/);
  refuse({ script: 1, hash: sha256(own) }, /script must be a string/);
});

test('htmlViewParts: 쪽에서 그 플러그인의 부분만 한 번씩 켜고, 한 부분의 오류는 콘솔에 적은 뒤 다음 부분을 켠다', () => {
  const d = fakeDoc(false);
  const a1 = fakePart(d.doc, { plugin: 'test.a', data: '{"n":1}' });
  const b1 = fakePart(d.doc, { plugin: 'test.b' });
  const a2 = fakePart(d.doc, { plugin: 'test.a', data: 'broken' });
  const a3 = fakePart(d.doc, { plugin: 'test.a', data: '{"n":3}' });
  const L = lib();
  const started: unknown[] = [];
  const start = (root: any) => {
    const data = L.htmlViewData(root);
    if (!data) throw new Error('no data');
    started.push(data.n);
  };
  L.htmlViewParts(d.doc, d.win, 'test.a', start);
  L.htmlViewParts(d.doc, d.win, 'test.a', start);
  assert.deepEqual(started, [1, 3]);
  assert.equal(d.errors.length, 1);
  assert.match(String(d.errors[0]), /no data/);
  assert.deepEqual([a1, a2, a3].map((p) => p.attrs.get('data-aic-started')), ['', '', '']);
  assert.equal(b1.attrs.has('data-aic-started'), false);
});

test('htmlViewData 와 htmlViewButton, 무대가 없는 부분', () => {
  const d = fakeDoc(false);
  const L = lib();
  assert.equal(L.htmlViewData(fakePart(d.doc, { data: null }).root), null);
  assert.equal(L.htmlViewData(fakePart(d.doc, { data: '{' }).root), null);
  assert.equal(L.htmlViewData(null), null);
  assert.equal(JSON.stringify(L.htmlViewData(fakePart(d.doc, { data: '{"a":[1,"<"]}' }).root)), '{"a":[1,"<"]}');
  const p = fakePart(d.doc, { acts: ['fold'] });
  assert.equal(L.htmlViewButton(p.root, 'fold'), p.buttons.fold);
  assert.equal(L.htmlViewButton(p.root, 'zoom-in'), null);
  // 확대 버튼이 없어도 켠다
  assert.ok(L.htmlViewZoom(p.root, d.win, { content: () => ({ width: 10, height: 10 }) }));
  // 무대가 없으면 아무것도 바꾸지 않는다
  const q = fakePart(d.doc, { stage: false });
  assert.equal(L.htmlViewZoom(q.root, d.win, {}), null);
  assert.deepEqual([q.rootClasses.size, q.bar.hidden], [0, true]);
});

// --- 그림 부분(html-picture.js): 자기 보기가 없는 플러그인의 그림을 img 로 넣는다 ---

const PICTURE_SPEC = {
  parts: [
    { file: path.join(here, 'html-page.js'), region: 'htmlview' },
    { file: path.join(here, 'html-picture.js'), region: 'picture' },
  ],
  start: "htmlViewParts(document, window, 'aic.picture', htmlPictureStart);",
};
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const SVG_SRC = `data:image/svg+xml;base64,${Buffer.from(SVG, 'utf8').toString('base64')}`;
/** 그림 부분의 고정 스크립트를 가짜 문서에서 그대로 돌린다. */
const runPicture = (d: ReturnType<typeof fakeDoc>) => vm.runInNewContext(HTML_PICTURE_SCRIPT, { document: d.doc, window: d.win });

test('그림 부분의 고정 스크립트: html-picture-source.js 는 SDK 의 build.mjs 와 같은 목록으로 만든 것과 같고, hash 는 그 sha256 이다', () => {
  const made = makeHtmlScript(PICTURE_SPEC);
  assert.equal(fs.readFileSync(path.join(here, 'html-picture-source.js'), 'utf8'), made.source);
  assert.equal(HTML_PICTURE_SCRIPT, made.script);
  assert.equal(HTML_PICTURE_SCRIPT_SHA256, sha256(made.script));
  assert.ok(made.script.endsWith(`${PICTURE_SPEC.start}\n})();\n`));
  // build.mjs 가 같은 목록을 쓴다
  const build = fs.readFileSync(path.join(here, '..', 'build.mjs'), 'utf8');
  for (const piece of ["'src/html-page.js'), region: 'htmlview'", "'src/html-picture.js'), region: 'picture'", PICTURE_SPEC.start]) assert.ok(build.includes(piece), piece);
  // picture 표시 사이도 htmlview 와 같은 금지 낱말을 쓰지 않는다
  assert.doesNotMatch(htmlRegion(path.join(here, 'html-picture.js'), 'picture'), /\bimport\b|\bexport\b|\bDate\b|Math\.random|setTimeout|setInterval|\bfetch\s*\(|XMLHttpRequest|WebSocket|\beval\s*\(|new Function|localStorage|cookie|location|https?:|url\(|<\/script|<script|<!--/i);
});

test('htmlPicturePart: 도구 줄(+, -, 맞춤)과 그림 하나, 이름은 바꿔 적고 데이터 칸은 없다. 여러 그림과 다른 부분을 한 쪽에 넣어도 스크립트는 플러그인마다 한 번이다', () => {
  const title = 'Plan <b>"one"</b> & 가';
  const t = 'Plan &lt;b&gt;&quot;one&quot;&lt;/b&gt; &amp; 가';
  const p = htmlPicturePart({ src: PNG, width: 640, height: 480.5, title });
  assert.equal(HTML_PICTURE_PART, 'aic.picture');
  assert.deepEqual([p.plugin, p.script, p.hash, p.css], [HTML_PICTURE_PART, HTML_PICTURE_SCRIPT, HTML_PICTURE_SCRIPT_SHA256, '']);
  const lines = p.markup.split('\n');
  assert.equal(lines[0], `<section data-aic-part="aic.picture" aria-label="${t}">`);
  assert.equal(lines[1], '<div data-aic-bar role="toolbar" aria-label="Picture view" hidden>');
  assert.deepEqual([...p.markup.matchAll(/data-aic-act="([^"]+)"/g)].map((m) => m[1]), ['zoom-in', 'zoom-out', 'fit']);
  assert.deepEqual(lines.slice(-4), ['<div data-aic-stage>', `<img src="${PNG}" width="640" height="480.5" alt="${t}" draggable="false">`, '</div>', '</section>']);
  assert.doesNotMatch(p.markup, /data-aic-data|<script/);
  assert.match(htmlPicturePart({ src: PNG, width: 1, height: 1, title: 'x', barLabel: 'Flowchart view' }).markup, /aria-label="Flowchart view" hidden>/);
  // 그림 둘, 다른 플러그인의 부분 하나, 글
  const html = htmlPage({ title: 'Report', body: ['<h1>Report</h1>', p, '<p>between</p>', htmlPicturePart({ src: SVG_SRC, width: 200, height: 100, title: 'Tree' }), partA()] });
  const run = executable(html);
  assert.deepEqual(run.map((s) => s.text), [HTML_PICTURE_SCRIPT, A.script]);
  assert.equal(sha256(run[0].text), HTML_PICTURE_SCRIPT_SHA256);
  assert.equal(cspOf(html), BASE_CSP(`'sha256-${HTML_PICTURE_SCRIPT_SHA256}' 'sha256-${A.hash}'`));
  assert.equal(count(html, /<section data-aic-part="aic\.picture"/g), 2);
  // 쪽의 src 는 모두 그림의 data: 주소이고, 고정 스크립트 밖에 바깥 주소가 없다
  for (const m of html.matchAll(/\bsrc="([^"]*)"/g)) assert.match(m[1], /^data:image\/(png|svg\+xml);base64,/);
  let rest = html.replace(/\bsrc="data:image\/[^"]*"/g, '');
  for (const s of run) rest = rest.replace(s.text, '');
  assert.doesNotMatch(rest, /https?:|\/\/[a-z0-9]|<link|@import|url\(|<iframe|<object|<embed|\bhref\s*=/i);
  // 창 전체를 쓰는 쪽(그림 하나)
  assert.match(htmlPage({ title: 'Tree', fill: true, body: [htmlPicturePart({ src: SVG_SRC, width: 200, height: 100, title: 'Tree' })] }), /<body class="aic-fill">\n<section data-aic-part="aic\.picture"/);
});

test('htmlPicturePart 의 지킴 장치: 그림의 data: 주소(base64), 0 보다 큰 크기, 글자인 이름만 받는다', () => {
  const ok = { src: PNG, width: 10, height: 10, title: 'x' };
  const bad: [Record<string, unknown>, RegExp][] = [
    [{ src: 'https://example.com/a.png' }, /src must be/],
    [{ src: 'javascript:alert(1)' }, /src must be/],
    [{ src: 'data:text/html;base64,PGI+' }, /src must be/],
    [{ src: 'data:image/svg+xml;utf8,<svg/>' }, /src must be/],
    [{ src: 'data:image/svg+xml;base64,' }, /src must be/],
    [{ src: 'data:image/png;base64,AA" onerror="x' }, /src must be/],
    [{ src: ` ${PNG}` }, /src must be/],
    [{ src: `${PNG}\n` }, /src must be/],
    [{ src: 5 }, /src must be/],
    [{ width: 0 }, /width must be a number above 0/],
    [{ width: -1 }, /width must be/],
    [{ height: Number.NaN }, /height must be/],
    [{ height: Number.POSITIVE_INFINITY }, /height must be/],
    [{ width: '100' }, /width must be/],
    [{ title: 5 }, /title must be a string/],
    [{ barLabel: 5 }, /barLabel must be a string/],
  ];
  for (const [o, re] of bad) assert.throws(() => htmlPicturePart({ ...ok, ...o } as never), re, JSON.stringify(o));
  assert.throws(() => htmlPicturePart(null as never), /needs an object/);
  assert.ok(htmlPicturePart(ok));
});

test('그림(img)의 부분: 창 전체에서 그림 전체를 맞추고, 휠, 버튼, 끌기, 두 손가락은 svg 와 같은 규칙으로 CSS transform 을 바꾼다', () => {
  const d = fakeDoc(true);
  const p = fakePart(d.doc, { plugin: 'aic.picture', img: { width: '2000', height: '1000' } });
  p.stage.clientHeight = 700;
  runPicture(d);
  assert.deepEqual(d.errors, []);
  assert.equal(p.attrs.get('data-aic-started'), '');
  assert.ok(d.bodyClasses.has('aic-live') && p.rootClasses.has('aic-live') && p.rootClasses.has('aic-active'));
  assert.equal(p.bar.hidden, false);
  // 2000 x 1000 을 1000 x 700 에: 0.5 배, 위아래로 100 씩 남는다. svg 의 viewBox 는 건드리지 않는다
  assert.equal(p.img.style.transform, 'translate(0px, 100px) scale(0.5)');
  assert.equal(p.seen.viewBox, '');
  const first = p.img.style.transform;
  const under = (x: number, y: number) => {
    const v = p.view();
    return { x: v.a + x / v.k, y: v.b + y / v.k };
  };
  const p0 = under(300, 200);
  assert.equal(p.wheel(310, 220, -100).prevented, true);
  near(p.view().k, 0.5 * Math.pow(1.0015, 100), '휠 한 칸');
  near(under(300, 200).x, p0.x, '커서 아래 가로');
  near(under(300, 200).y, p0.y, '커서 아래 세로');
  const c0 = under(500, 350);
  const k = p.view().k;
  p.buttons['zoom-in'].click();
  near(p.view().k, k * 1.25, '+');
  near(under(500, 350).x, c0.x, '+ 의 가운데');
  p.buttons['zoom-out'].click();
  near(p.view().k, k, '-');
  // 끌기
  const v0 = p.view();
  p.pointer('pointerdown', 1, 110, 120);
  p.pointer('pointermove', 1, 150, 160);
  near(p.view().a, v0.a - 40 / v0.k, '가로로 옮김');
  near(p.view().b, v0.b - 40 / v0.k, '세로로 옮김');
  p.pointer('pointerup', 1, 150, 160);
  // 두 손가락 사이가 두 배가 되면 배율도 두 배다
  const k2 = p.view().k;
  p.pointer('pointerdown', 1, 210, 220);
  p.pointer('pointerdown', 2, 260, 220);
  p.pointer('pointermove', 2, 310, 220);
  near(p.view().k, k2 * 2, '두 손가락 확대');
  p.pointer('pointerup', 2, 310, 220);
  p.pointer('pointerup', 1, 310, 220);
  // 한도와 맞춤
  for (let i = 0; i < 40; i += 1) p.wheel(310, 220, -300);
  near(p.view().k, 4, '가장 큰 배율');
  for (let i = 0; i < 80; i += 1) p.buttons['zoom-out'].click();
  near(p.view().k, 0.2, '가장 작은 배율');
  p.buttons['fit'].click();
  assert.equal(p.img.style.transform, first);
  // 같은 쪽에서 스크립트를 다시 돌려도 이미 켠 부분은 다시 켜지 않는다
  runPicture(d);
  assert.equal(p.img.style.transform, first);
});

test('문서 안의 그림 부분: 멈춘 그림의 높이를 재고, 누르기 전의 휠은 문서를 내리며, Ctrl 과 함께거나 누른 뒤에는 확대한다. 다른 플러그인의 부분은 켜지 않는다', () => {
  const d = fakeDoc(false);
  const p = fakePart(d.doc, { plugin: 'aic.picture', img: { width: '400', height: '200' } });
  const other = fakePart(d.doc, { plugin: 'test.a' });
  runPicture(d);
  assert.equal(p.style['--aic-h'], '300px');
  assert.ok(p.rootClasses.has('aic-live') && !p.rootClasses.has('aic-active'));
  assert.equal(d.bodyClasses.has('aic-live'), false);
  // 400 x 200 을 1000 x 300 에: 키우지 않고 가운데에 둔다
  assert.equal(p.img.style.transform, 'translate(300px, 50px) scale(1)');
  assert.equal(p.wheel(310, 220, -100).prevented, false, '누르기 전의 휠');
  assert.equal(p.img.style.transform, 'translate(300px, 50px) scale(1)');
  assert.equal(p.wheel(310, 220, -100, { ctrlKey: true }).prevented, true, 'Ctrl 과 함께');
  p.rootOn.fire('pointerdown', { target: p.stage, pointerType: 'mouse' });
  assert.equal(p.wheel(310, 220, -100).prevented, true, '누른 뒤');
  assert.deepEqual([other.rootClasses.size, other.bar.hidden, other.attrs.has('data-aic-started')], [0, true, false]);
});

test('그림 부분은 그림의 크기가 없거나 틀리면 켜지 않아 멈춘 그림이 그대로 남는다', () => {
  for (const img of [{ width: null, height: '10' }, { width: '0', height: '10' }, { width: 'abc', height: '10' }, { width: '10', height: '-5' }, { width: '10', height: null }]) {
    const d = fakeDoc(false);
    const p = fakePart(d.doc, { plugin: 'aic.picture', img });
    runPicture(d);
    assert.deepEqual([p.rootClasses.size, p.bar.hidden, p.img.style.transform, d.errors.length], [0, true, '', 0], JSON.stringify(img));
  }
  // 무대에 그림이 없는 부분
  const d = fakeDoc(false);
  const p = fakePart(d.doc, { plugin: 'aic.picture' });
  runPicture(d);
  assert.deepEqual([p.rootClasses.size, p.bar.hidden, p.seen.viewBox, d.errors.length], [0, true, '', 0]);
});

test('그림 부분은 QuickJS(코어의 플러그인 실행기)에서도 V8 과 같은 글을 만든다(esbuild 로 묶은 논리)', async () => {
  const { build } = await import('esbuild');
  const contents = [
    "import { htmlPage } from './html-page.js';",
    "import { htmlPicturePart } from './html-picture.js';",
    'globalThis.__aicPlugin = { renderOutput(state, req) {',
    '  const v = req.view;',
    '  const pic = (t) => htmlPicturePart({ src: v.src, width: v.width, height: v.height, title: t });',
    "  return { ok: true, content: htmlPage({ title: v.title, body: ['<h1>x</h1>', pic(v.title), pic('second')] }) };",
    '} };',
  ].join('\n');
  const made = await build({ stdin: { contents, resolveDir: here, loader: 'js' }, bundle: true, format: 'iife', target: 'es2022', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['import'], legalComments: 'none', logLevel: 'warning', write: false });
  const runner = await PluginRunner.create();
  const plugin = makePlugin({ id: 'test.picture', version: '0.0.1', logic: 'logic.js' } as Manifest, made.outputFiles[0].text);
  const view = { src: SVG_SRC, width: 200, height: 100, title: NASTY.join(' ') };
  const got = runner.call(plugin, 'renderOutput', [{ records: {} }, { format: 'html', revision: 'r1', view }]) as unknown as { ok: boolean; content: string };
  const pic = (t: string) => htmlPicturePart({ src: SVG_SRC, width: 200, height: 100, title: t });
  assert.equal(got.content, htmlPage({ title: view.title, body: ['<h1>x</h1>', pic(view.title), pic('second')] }));
});

test('html-picture.js 가 내보내는 이름이 html-picture.d.ts 에 적은 것과 같다', async () => {
  const names = Object.keys(await import('./html-picture.js')).sort();
  const declared = [...fs.readFileSync(path.join(here, 'html-picture.d.ts'), 'utf8').matchAll(/^export (?:const|function) (\w+)/gm)].map((m) => m[1]).sort();
  assert.deepEqual(names, declared);
});
