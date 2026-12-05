// 혼자 열리는 HTML 파일(renderOutput 의 html, docs/ko/plugins/animation.md 9절)과 다른 쪽에 넣는 부분(renderPart, 코어 032 30절 15번)의
// 고정 스크립트와 CSP. 움직이는 그림은 SDK 의 HTML 부분 하나이고, 파일은 그 부분 하나를 담은 쪽이다.
// 형식과 글 바꿔 적기는 실제 코어 엔진과 격리 실행기에서 보고, 누르면 멈추는 것은 파일에 든 고정 스크립트를 node:vm 의 가짜 문서에서 그대로 돌린다.
// 실제 브라우저에서 여는 확인은 check/html.check.mjs 가 한다(npm test 밖).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import type { StateSnapshot } from '@aic/plugin-sdk';
import { htmlCsp, htmlPage } from '@aic/plugin-sdk/html-page';
import { makeHtmlScript } from '@aic/plugin-sdk/html-script';
import { pluginSnapshot } from '../../core/src/index.ts';
import { ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { HTML_SCRIPT, HTML_SCRIPT_SHA256 } from './html-source.js';
import { animationPlugin, pluginDir } from './load.ts';
import { buildModel } from './model.ts';
import { movingHtml, movingSvg } from './svg.ts';
import { MO_SCRIPT_START } from './viewer.js';

const snapOf = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(animationPlugin, method as 'describe', args as []) as any;
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('base64');
// 줄 나눔 글자 둘. 도구가 바꿔 적지 않게 수로 만든다
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

/** 파일의 한 부분. 앞 글 다음부터 뒤 글 앞까지. */
function between(text: string, start: string, end: string): string {
  const a = text.indexOf(start);
  assert.ok(a >= 0, `${start} 가 없다`);
  const b = text.indexOf(end, a + start.length);
  assert.ok(b >= 0, `${end} 가 없다`);
  return text.slice(a + start.length, b);
}
const scriptBlock = (html: string) => between(html, '\n<script>', '</script>\n</body>');
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

// 스크립트를 끝내거나 HTML 의 읽기 상태를 바꾸려는 이름들
const NASTY = ['</script>', '</SCRIPT >', '<!--', '<script>alert(1)</script>', `"'&`, `a${LS}b${PS}c`];

/** 이름이 NASTY 인 부품 여섯과, 움직이는 부품 하나. */
async function nastyWork() {
  const w = await world('sqlite::memory:', [animationPlugin]);
  ok(await w.apply(w.ai, w.first, [{ op: 'canvas.start', input: { width: 100, height: 100, reason: '시험' } }]));
  ok(await w.apply(w.ai, await w.latest(), [
    ...NASTY.map((name, i) => ({ op: 'part.add', input: { shape: 'rect', x: 5 + i * 15, y: 10, w: 10, h: 10, fill: '#336699', name } })),
    { op: 'part.add', as: '$b', input: { shape: 'circle', cx: 50, cy: 70, r: 8, fill: '#e53935', name: 'ball' } },
    { op: 'key.set', input: { part: '$b', at: 0, move: [0, 0] } },
    { op: 'key.set', input: { part: '$b', at: 0.5, move: [0, -40] } },
  ]));
  return w;
}

test('고정 스크립트(html-source.js)가 SDK 의 htmlview 와 viewer.js 의 표시 사이 글로 만든 것과 같고, sha256 이 맞으며, 작업의 글이 들 곳이 없다', () => {
  const again = makeHtmlScript({
    parts: [
      { file: fileURLToPath(import.meta.resolve('@aic/plugin-sdk/html-page')), region: 'htmlview' },
      { file: path.join(pluginDir, 'src/viewer.js'), region: 'pause' },
    ],
    start: MO_SCRIPT_START,
  });
  assert.equal(HTML_SCRIPT, again.script, 'node packages/plugin-animation/build.mjs 로 다시 만든다');
  assert.equal(HTML_SCRIPT_SHA256, again.hash);
  assert.equal(HTML_SCRIPT_SHA256, sha256(HTML_SCRIPT));
  assert.doesNotMatch(HTML_SCRIPT, /<\/script|<!--|<script/i);
  assert.ok(HTML_SCRIPT.includes('function moPartStart(root)') && HTML_SCRIPT.trimEnd().endsWith(`${MO_SCRIPT_START}\n})();`));
});

test('출력 html: 제목과 부품 이름의 </script>, <!--, 따옴표, 줄 나눔 글자가 스크립트를 끝내지 못하고, 실행되는 글은 고정 스크립트뿐이며 CSP 가 그 hash 만 허락한다', async () => {
  const w = await nastyWork();
  const s = await snapOf(w);
  const out = callExtra('renderOutput', [s, { format: 'html', revision: 'h2' }]);
  assert.equal(out.ok, true);
  const page: string = out.content;
  assert.match(page, /^<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="[^"]+">\n/);
  assert.equal(count(page, /<script/gi), 1, 'script 는 고정 스크립트 하나뿐이다');
  assert.equal(count(page, /<\/script/gi), 1);
  assert.equal(count(page, /<!--/g), 1, '주석은 출처 한 줄뿐이다');
  // 실행되는 글은 고정 스크립트와 바이트까지 같고 CSP 의 hash 가 그 글의 sha256 이다
  const script = scriptBlock(page);
  assert.equal(script, HTML_SCRIPT);
  assert.ok(page.includes(`<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${htmlCsp([sha256(script)])}">\n`), 'CSP 는 charset 바로 다음이다');
  // 고정 스크립트는 데이터를 읽지 않으므로 데이터 칸이 없다
  assert.doesNotMatch(page, /application\/json/);
  // 부품 이름은 SVG 의 data-name 에 바꿔 적어 든다
  const names = [...page.matchAll(/data-name="([^"]*)"/g)].map((x) => x[1]);
  assert.deepEqual(names, ['&lt;/script&gt;', '&lt;/SCRIPT &gt;', '&lt;!--', '&lt;script&gt;alert(1)&lt;/script&gt;', '&quot;&#39;&amp;', `a${LS}b${PS}c`, 'ball']);
  // 부분 안의 SVG 는 SVG 출력과 같은 그리기다(출처 주석만 없다). 혼자 여는 파일은 id 에 아무것도 붙이지 않는다
  const m = buildModel(s);
  assert.ok(page.includes(`<div data-aic-stage>\n${movingSvg(m)!.trimEnd()}\n</div>\n</section>\n<script>`));
  assert.match(page, /@keyframes pt7-move/);
  // 제목도 바꿔 적고, 출처 주석에 -- 가 남지 않는다
  const titled = movingHtml(m, `${NASTY.join(' ')}`, 'aic.animation x; revision h3--->x')!;
  assert.ok(titled.includes(`<title>&lt;/script&gt; &lt;/SCRIPT &gt; &lt;!-- &lt;script&gt;alert(1)&lt;/script&gt; &quot;'&amp; a${LS}b${PS}c</title>`), titled.slice(0, 800));
  assert.ok(titled.includes('<!-- aic.animation x; revision h3- - -&gt;x -->'));
  assert.equal(count(titled, /<script/gi), 1);
  assert.equal(count(titled, /-->/g), 1);
});

test('출력 html: 바깥 주소가 없다(SVG 의 이름공간 글 말고는 src, href, link, @import, url(), 글꼴, CDN 이 없다)', async () => {
  const page = callExtra('renderOutput', [await snapOf(await nastyWork()), { format: 'html' }]).content as string;
  // xmlns 는 이름일 뿐 불러오지 않는다
  const rest = page.split(' xmlns="http://www.w3.org/2000/svg"').join('');
  assert.equal(count(page, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g), 1);
  assert.doesNotMatch(rest, /https?:|\/\/[a-z0-9.-]+\.[a-z]{2,}\//i);
  assert.doesNotMatch(rest, /\s(src|href|xlink:href|action|formaction|srcset|poster)\s*=/i);
  assert.doesNotMatch(rest, /<link\b|<iframe\b|<object\b|<embed\b|<img\b|<image\b|<use\b|<foreignObject\b|<base\b|@import|@font-face|url\(/i);
  // data: 는 SDK 의 CSP(img-src data:)에만 있다. 그림 파일과 작업의 파일을 담지 않는다
  assert.doesNotMatch(rest.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''), /data:|asset:/);
});

/** 쪽의 고정 스크립트를 node:vm 에서 돌린다. 문서에는 움직이는 그림 부분들만 있고, 그림마다 누름과 class 를 적어 둔다. */
function runPage(page: string) {
  const n = count(page, /<section data-aic-part="aic\.animation"/g);
  const svgs = Array.from({ length: n }, () => {
    const classes = new Set<string>();
    const handlers: Array<() => void> = [];
    return {
      classes,
      handlers,
      classList: { toggle: (c: string) => (classes.has(c) ? classes.delete(c) : classes.add(c)), contains: (c: string) => classes.has(c) },
      addEventListener: (type: string, f: () => void) => {
        assert.equal(type, 'click');
        handlers.push(f);
      },
    };
  });
  const asked: string[] = [];
  const roots = svgs.map((svg) => {
    const attrs = new Map<string, string>([['data-aic-part', 'aic.animation']]);
    return {
      getAttribute: (k: string) => attrs.get(k) ?? null,
      hasAttribute: (k: string) => attrs.has(k),
      setAttribute: (k: string, v: string) => void attrs.set(k, v),
      querySelector: (q: string) => (asked.push(q), svg),
    };
  });
  const env = vm.createContext({ document: { querySelectorAll: (q: string) => (assert.equal(q, '[data-aic-part]'), roots) }, window: { console } });
  vm.runInContext(scriptBlock(page), env);
  return { svgs, asked, env };
}

test('출력 html 의 누르기: 고정 스크립트가 그림에 누름을 달고, 누를 때마다 paused 가 붙었다 떨어진다', async () => {
  const page = callExtra('renderOutput', [await snapOf(await nastyWork()), { format: 'html' }]).content as string;
  const { svgs, asked, env } = runPage(page);
  assert.deepEqual(asked, ['[data-aic-stage] svg']);
  assert.equal(Object.keys(env).filter((k) => k !== 'document' && k !== 'window').length, 0, '고정 스크립트는 전역에 이름을 남기지 않는다');
  const svg = svgs[0];
  assert.equal(svg.handlers.length, 1);
  assert.equal(svg.classList.contains('paused'), false);
  svg.handlers[0]();
  assert.equal(svg.classList.contains('paused'), true, '누르면 멈춘다');
  svg.handlers[0]();
  assert.equal(svg.classList.contains('paused'), false, '다시 누르면 이어진다');
  // 멈춤은 CSS 가 한다. 그림과 그 안의 모든 요소의 움직임을 멈춘다
  assert.ok(page.includes('[data-aic-part="aic.animation"] svg.paused, [data-aic-part="aic.animation"] svg.paused * { animation-play-state: paused !important; }'));
});

test('renderPart: 다른 쪽에 넣는 부분은 id 와 @keyframes 에 인스턴스 id 를 붙여, 한 쪽의 두 그림이 서로의 움직임을 덮지 않는다', async () => {
  const s = await snapOf(await nastyWork());
  const a = callExtra('renderPart', [s, { revision: 'h2', instance: 'p2' }]);
  const b = callExtra('renderPart', [s, { revision: 'h2', instance: 'p7' }]);
  assert.equal(a.ok, true);
  assert.equal(a.part.plugin, 'aic.animation');
  assert.equal(a.part.hash, sha256(a.part.script));
  assert.equal(a.part.script, HTML_SCRIPT);
  assert.match(a.part.markup, /@keyframes p2-pt7-move/);
  assert.match(a.part.markup, /#p2-pt7-move \{ animation: p2-pt7-move /);
  assert.match(a.part.markup, /<g id="p2-pt7-move"/);
  assert.doesNotMatch(a.part.markup, /id="pt\d/, '붙이지 않은 id 가 없다');
  assert.match(b.part.markup, /@keyframes p7-pt7-move/);
  const page = htmlPage({ title: 'Two', body: ['<p>first</p>', a.part, '<p>second</p>', b.part] });
  assert.equal(count(page, /<script>/g), 1, '고정 스크립트는 한 번');
  const ids = [...page.matchAll(/\sid="([^"]+)"/g)].map((x) => x[1]);
  assert.equal(new Set(ids).size, ids.length, '쪽의 id 가 겹치지 않는다');
  const { svgs } = runPage(page);
  svgs[1].handlers[0]();
  assert.deepEqual(svgs.map((x) => x.classList.contains('paused')), [false, true], '누른 그림만 멈춘다');
  // 모양이 틀린 인스턴스 id 는 붙이지 않고 정한 글을 쓴다
  assert.match(callExtra('renderPart', [s, { revision: 'h2', instance: '1"x' }]).part.markup, /<g id="part-pt7-move"/);
  assert.equal(callExtra('renderPart', [{ records: {} }, { revision: 'h1', instance: 'p2' }]).error, 'INVALID_STATE');
});

test('키워 채우는 곳(data-aic-grow 안, 화면을 넣은 발표 자료): 부분의 CSS 가 그림을 부분에 채우는 규칙을 더하되 모두 data-aic-grow 아래로 좁히고, 그 밖의 규칙과 파일은 전과 같다', async () => {
  const s = await snapOf(await nastyWork());
  const part = callExtra('renderPart', [s, { revision: 'h2', instance: 'p2' }]).part;
  const rules = part.css.split('\n');
  // 전부터 있던 두 줄(제 크기를 넘지 않는 그림과 누르면 멈추기)은 글자까지 같다
  assert.deepEqual(rules.slice(0, 2), [
    '[data-aic-part="aic.animation"] svg { display: block; max-width: 100%; height: auto; cursor: pointer; }',
    '[data-aic-part="aic.animation"] svg.paused, [data-aic-part="aic.animation"] svg.paused * { animation-play-state: paused !important; }',
  ]);
  const grow = rules.slice(2);
  assert.deepEqual(grow, [
    '[data-aic-grow] [data-aic-part="aic.animation"] { display: flex; flex-direction: column; }',
    '[data-aic-grow] [data-aic-part="aic.animation"] > [data-aic-stage] { flex: 1 1 auto; min-height: 0; }',
    '[data-aic-grow] [data-aic-part="aic.animation"] > [data-aic-stage] > svg { width: 100%; height: 100%; max-width: none; }',
  ]);
  for (const r of grow) assert.ok(r.split(',').every((sel) => sel.trim().startsWith('[data-aic-grow] ')), `${r}: data-aic-grow 밖에는 걸리지 않는다`);
  // 그림은 viewBox 가 있고 preserveAspectRatio 를 바꾸지 않아, 부분을 채울 때 가로세로 비를 지켜 가운데에 놓인다
  const svg = /<svg [^>]*>/.exec(part.markup)![0];
  assert.match(svg, /viewBox="[\d. -]+"/);
  assert.doesNotMatch(svg, /preserveAspectRatio/);
  // 혼자 열리는 파일과 그 쪽에는 data-aic-grow 가 없다. 그림은 전처럼 쪽의 CSS 가 정한 너비를 쓴다
  const out = callExtra('renderOutput', [s, { format: 'html' }]);
  assert.equal(out.ok, true);
  // CSS 와 고정 스크립트(SDK 의 보기가 이 이름을 찾는다) 밖의 마크업에는 이 속성이 없다
  const markup = out.content.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<script>[\s\S]*?<\/script>/g, '');
  assert.ok(out.content.includes(grow[0]), '파일의 CSS 에도 규칙은 든다(걸리지 않을 뿐이다)');
  assert.doesNotMatch(markup, /data-aic-grow/, '쪽의 요소에 data-aic-grow 가 없다');
});
