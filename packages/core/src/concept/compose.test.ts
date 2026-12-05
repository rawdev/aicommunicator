// 다른 화면을 넣은 HTML 출력의 순수한 검사와 글 만들기(compose.ts, 032 30절 15번). 저장과 내려받기 전체는 tests/e2e/compose-output.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { htmlPart } from '@aic/plugin-sdk/html-page';
import { HTML_PICTURE_PART, HTML_PICTURE_SCRIPT_SHA256 } from '@aic/plugin-sdk/html-picture';
import { AicError } from '../engine/engine.ts';
import { splitTokens } from '../files/merge.ts';
import { composeHtml, composePlan, MAX_SCREENS, partOf, picturePart, pictureSrc, renameKeys, scriptHash, svgSize } from './compose.ts';

const SCRIPT = '(function(){document.title;})();';
const part = (plugin = 'aic.mindmap', script = SCRIPT) => htmlPart({ plugin, label: 'Map', content: '<svg width="10" height="10"></svg>', data: { title: '</script><script>x' }, script, hash: scriptHash(script) });
const throwsCode = (fn: () => unknown, code: string, text?: RegExp) =>
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof AicError, String(e));
    assert.equal(e.code, code, e.message);
    if (text) assert.match(e.message, text);
    return true;
  });

test('composePlan: 화면 자리는 겹치지 않고 body 에 꼭 한 번 나오며, 밝히지 않은 자리와 다른 모양은 플러그인 실패다', () => {
  const page = { title: 'T', body: ['<p>a</p>', { screen: 's1' }, { screen: 's2' }] };
  const ok = composePlan([{ key: 's1', instance: 'p2' }, { key: 's2', instance: 'p3' }], page);
  assert.deepEqual(ok.screens, [{ key: 's1', instance: 'p2' }, { key: 's2', instance: 'p3' }]);
  const plan = (screens: unknown, p: unknown = page) => () => composePlan(screens, p);
  throwsCode(plan([]), 'PLUGIN_FAILURE', /has no screens list/);
  throwsCode(plan('s1'), 'PLUGIN_FAILURE', /has no screens list/);
  throwsCode(plan([{ key: 's1', instance: 'p2' }, { key: 's1', instance: 'p3' }]), 'PLUGIN_FAILURE', /names screen place s1 twice/);
  throwsCode(plan([{ key: 'a b', instance: 'p2' }]), 'PLUGIN_FAILURE', /not \{ key, instance \}/);
  throwsCode(plan([{ key: 's1', instance: 'p2' }]), 'PLUGIN_FAILURE', /puts screen place s2 in the body without naming it in screens/);
  throwsCode(plan([{ key: 's1', instance: 'p2' }, { key: 's2', instance: 'p3' }, { key: 's3', instance: 'p4' }]), 'PLUGIN_FAILURE', /puts screen place s3 in the body 0 times/);
  throwsCode(plan([{ key: 's1', instance: 'p2' }], { title: 'T', body: [{ screen: 's1' }, { screen: 's1' }] }), 'PLUGIN_FAILURE', /s1 in the body 2 times/);
  throwsCode(plan([{ key: 's1', instance: 'p2' }], { title: 'T', body: [{ screen: 's1', html: '<script>' }] }), 'PLUGIN_FAILURE', /neither text nor \{ screen \}/);
  throwsCode(plan([{ key: 's1', instance: 'p2' }], { body: [{ screen: 's1' }] }), 'PLUGIN_FAILURE', /has no title or body/);
  throwsCode(plan([{ key: 's1', instance: 'p2' }], { title: 'T', css: 1, body: [{ screen: 's1' }] }), 'PLUGIN_FAILURE', /css that is not text/);
  const many = Array.from({ length: MAX_SCREENS + 1 }, (_, i) => ({ key: `s${i}`, instance: `p${i}` }));
  throwsCode(plan(many, { title: 'T', body: many.map((s) => ({ screen: s.key })) }), 'RESOURCE_LIMIT', new RegExp(`puts ${MAX_SCREENS + 1} screens in it \\(limit ${MAX_SCREENS}\\)`));
});

test('partOf: 부분의 플러그인 id 는 그 화면의 플러그인이어야 하고, 스크립트의 sha256 은 코어가 다시 잰 값과 같아야 한다', () => {
  const good = part();
  assert.deepEqual(partOf({ ok: true, part: good }, 'aic.mindmap', 'p2'), { ...good, csp: {} });
  throwsCode(() => partOf({ ok: true, part: good }, 'aic.sfx', 'p3'), 'PLUGIN_FAILURE', /The part aic\.sfx gave for screen p3 names another plugin \(aic\.mindmap\)/);
  throwsCode(() => partOf({ ok: true, part: { ...good, script: `${SCRIPT} ` } }, 'aic.mindmap', 'p2'), 'PLUGIN_FAILURE', /does not match its sha256/);
  throwsCode(() => partOf({ ok: true, part: { ...good, hash: HTML_PICTURE_SCRIPT_SHA256 } }, 'aic.mindmap', 'p2'), 'PLUGIN_FAILURE', /does not match its sha256/);
  // 그 화면의 거절은 코드를 지키고(AI 가 고칠 수 있는 것이 플러그인 실패로 보이지 않게) 어느 화면인지 붙인다. 모르는 코드는 플러그인 실패다
  throwsCode(() => partOf({ error: 'INVALID_STATE', summary: 'The mind map is empty.' }, 'aic.mindmap', 'p2'), 'INVALID_STATE', /^aic\.mindmap could not make screen p2 for the page: The mind map is empty\. Nothing was saved$/);
  throwsCode(() => partOf({ error: 'NO_SUCH_CODE', summary: 'odd' }, 'aic.mindmap', 'p2'), 'PLUGIN_FAILURE', /could not make screen p2 for the page: odd\. Nothing was saved/);
  throwsCode(() => partOf({ ok: true }, 'aic.mindmap', 'p2'), 'PLUGIN_FAILURE', /gave no part/);
  throwsCode(() => partOf('x', 'aic.mindmap', 'p2'), 'PLUGIN_FAILURE', /wrong shape/);
});

test('svgSize: width 와 height, 없거나 퍼센트면 viewBox 에서 읽는다', () => {
  assert.deepEqual(svgSize('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80px"></svg>'), { width: 120, height: 80 });
  assert.deepEqual(svgSize('<svg viewBox="0 0 300 150"></svg>'), { width: 300, height: 150 });
  assert.deepEqual(svgSize('<svg width="100%" height="100%" viewBox="0,0,40,20"></svg>'), { width: 40, height: 20 });
  assert.deepEqual(svgSize("<svg width='60' viewBox='0 0 300 150'></svg>"), { width: 60, height: 30 });
  assert.equal(svgSize('<svg></svg>'), null);
  assert.equal(svgSize('<p>no</p>'), null);
});

test('pictureSrc: 파일이 없으면 base64 svg 이고, 있으면 퍼센트로 적되 밝힌 파일 키만 새 이름의 asset: 으로 남긴다', () => {
  const svg = '<svg width="10" height="10"><image href="asset:img"/><text>asset:other 100% "q" &amp; 한</text></svg>';
  const plain = pictureSrc(svg, new Map());
  assert.ok(plain.startsWith('data:image/svg+xml;base64,'));
  assert.equal(Buffer.from(plain.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8'), svg);
  const src = pictureSrc(svg, new Map([['img', 'p6-img']]));
  assert.ok(src.startsWith('data:image/svg+xml;charset=utf-8,'));
  assert.ok(src.includes('asset:p6-img') && !src.includes('asset:img'));
  assert.ok(src.includes('asset%3Aother'), '밝히지 않은 asset: 은 : 가 바뀌어 합쳐지지 않는다');
  assert.doesNotMatch(src, /["<>&\s]/, '속성 값을 끊는 글자가 없다');
  // 내려받기의 합치기(merge.ts)는 새 이름만 찾는다. 키 자리를 되돌리면 원래 svg 다
  assert.deepEqual(splitTokens(src, new Set(['p6-img', 'other', 'img'])).filter((x) => typeof x !== 'string'), [{ key: 'p6-img' }]);
  assert.equal(decodeURIComponent(src.slice('data:image/svg+xml;charset=utf-8,'.length).replace('asset:p6-img', 'asset%3Aimg')), svg);
  const pic = picturePart(svg, new Map([['img', 'p6-img']]), 'Photo </script>', 'p6');
  assert.equal(pic.plugin, HTML_PICTURE_PART);
  assert.ok(pic.markup.includes(`<img src="${src}" width="10" height="10" alt="Photo &lt;/script&gt;"`), pic.markup);
  throwsCode(() => picturePart('<svg></svg>', new Map(), 'x', 'p7'), 'PLUGIN_FAILURE', /Could not read the size of the SVG of screen p7/);
  throwsCode(() => pictureSrc('<svg>\ud800</svg>', new Map([['a', 'b']])), 'PLUGIN_FAILURE', /unpaired surrogate/);
});

test('renameKeys: <화면 id>-<키> 이고, 이미 쓰인 이름이면 <화면 id>-f<n> 이다', () => {
  const taken = new Set(['logo', 'p6-b']);
  const out = renameKeys('p6', ['a', 'b', 'a2'], taken);
  assert.deepEqual([...out], [['a', 'p6-a'], ['b', 'p6-f1'], ['a2', 'p6-a2']]);
  assert.deepEqual([...taken].sort(), ['logo', 'p6-a', 'p6-a2', 'p6-b', 'p6-f1']);
  const long = renameKeys('p7', ['x'.repeat(100)], new Set());
  assert.equal(long.get('x'.repeat(100)), 'p7-f1', '100 글자를 넘으면 짧은 이름이다');
});

test('composeHtml: CSP 는 든 스크립트의 sha256 만 적고, 플러그인마다 스크립트는 하나다. 쪽의 파일 키가 든 스크립트와 스크립트가 든 글은 거절한다', () => {
  const page = { title: 'Report </script>', lang: 'ko', meta: 'aic.html-design 0.6.2; revision h9', css: 'body{margin:0}', body: ['<h1>R</h1>', { screen: 's1' }, { screen: 's2' }, { screen: 's3' }] };
  const pic = picturePart('<svg width="5" height="5"></svg>', new Map(), 'Flow', 'p4');
  const html = composeHtml(page, new Map([['s1', part()], ['s2', part()], ['s3', pic]]), new Set(), 'screens p2 aic.mindmap 0.3.0');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 2, '마인드맵 둘과 그림 하나, 스크립트는 둘');
  const csp = /content="(default-src[^"]*)"/.exec(html)![1];
  assert.equal(csp.split('; ').find((d) => d.startsWith('script-src')), `script-src ${scripts.map((s) => `'sha256-${scriptHash(s)}'`).join(' ')}`);
  assert.ok(html.includes('<title>Report &lt;/script&gt;</title>'));
  assert.ok(html.includes('<!-- aic.html-design 0.6.2; revision h9; screens p2 aic.mindmap 0.3.0 -->'), html.slice(0, 900));
  assert.ok(html.includes('<html lang="ko">'));
  throwsCode(() => composeHtml(page, new Map([['s1', part('aic.mindmap', 'var a="asset:logo";')], ['s2', part()], ['s3', pic]]), new Set(['logo']), ''), 'PLUGIN_FAILURE', /The script of aic\.mindmap has asset:logo, a file key of this page/);
  throwsCode(() => composeHtml({ ...page, body: ['<script>alert(1)</script>', { screen: 's1' }, { screen: 's2' }, { screen: 's3' }] }, new Map([['s1', part()], ['s2', part()], ['s3', pic]]), new Set(), ''), 'PLUGIN_FAILURE', /Could not put the page together: .*body markup/);
  throwsCode(() => composeHtml(page, new Map([['s1', part()], ['s2', part('aic.mindmap', `${SCRIPT};`)], ['s3', pic]]), new Set(), ''), 'PLUGIN_FAILURE', /parts of aic\.mindmap must share one script and one css/);
});

test('쪽 자신의 고정 스크립트(page.script 와 page.hash, html-slides.md 22절): 둘은 함께 오고 sha256 이 맞아야 하며, 부분의 스크립트 뒤에 들고 CSP 가 그것도 허락한다', () => {
  const NAV = '(function(){document.body.setAttribute("data-deck","1");})();';
  const screens = [{ key: 's1', instance: 'p2' }];
  const body = ['<section>1</section>', { screen: 's1' }];
  const ok = composePlan(screens, { title: 'Deck', body, script: NAV, hash: scriptHash(NAV) });
  assert.equal(ok.page.script, NAV);
  throwsCode(() => composePlan(screens, { title: 'Deck', body, script: NAV }), 'PLUGIN_FAILURE', /has a script without its sha256 or a sha256 without its script/);
  throwsCode(() => composePlan(screens, { title: 'Deck', body, hash: scriptHash(NAV) }), 'PLUGIN_FAILURE', /has a script without its sha256 or a sha256 without its script/);
  throwsCode(() => composePlan(screens, { title: 'Deck', body, script: `${NAV};`, hash: scriptHash(NAV) }), 'PLUGIN_FAILURE', /has a script that does not match its sha256/);
  throwsCode(() => composePlan(screens, { title: 'Deck', body, script: 1, hash: scriptHash(NAV) }), 'PLUGIN_FAILURE', /has a script that is not text/);
  const html = composeHtml(ok.page, new Map([['s1', part()]]), new Set(), 'screens p2');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.deepEqual(scripts, [SCRIPT, NAV], '부분의 스크립트 뒤에 쪽의 것');
  const csp = /content="(default-src[^"]*)"/.exec(html)![1];
  assert.equal(csp.split('; ').find((d) => d.startsWith('script-src')), `script-src 'sha256-${scriptHash(SCRIPT)}' 'sha256-${scriptHash(NAV)}'`);
  // 쪽의 파일 키가 든 쪽의 스크립트는 내려받을 때 바뀌므로 거절한다. 스크립트를 끝내는 글은 htmlPage 가 거절한다
  const keyed = 'var a="asset:logo";';
  throwsCode(() => composeHtml({ ...ok.page, script: keyed, hash: scriptHash(keyed) }, new Map([['s1', part()]]), new Set(['logo']), ''), 'PLUGIN_FAILURE', /The script of the page has asset:logo, a file key of this page/);
  const closing = 'var a="</script><script>alert(1)";';
  throwsCode(() => composeHtml({ ...ok.page, script: closing, hash: scriptHash(closing) }, new Map([['s1', part()]]), new Set(), ''), 'PLUGIN_FAILURE', /Could not put the page together: html-page: script must not contain/);
});
