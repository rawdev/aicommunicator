// 혼자 열리는 HTML 파일(renderOutput 의 html, docs/ko/plugins/mindmap.md 8절)과 SVG 파일이 같이 쓰는 그리기(viewer.js).
// 형식 고르기와 글 바꿔 적기는 실제 코어 엔진과 격리 실행기에서 보고, 보기는 파일에 든 고정 스크립트를 node:vm 의 가짜 문서에서 그대로 돌린다.
// 쪽과 부분의 틀, 확대와 옮기기 자체는 SDK 의 html-page.test.ts 가 본다. 여기서는 마인드맵이 그것을 써서 전과 같이 도는지 본다.
// 실제 브라우저에서 여는 확인은 check/html.check.mjs 가 한다(npm test 밖).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import { checkDeterministic, type StateSnapshot } from '@aic/plugin-sdk';
import { htmlJson, htmlPage } from '@aic/plugin-sdk/html-page';
import { makeHtmlScript } from '@aic/plugin-sdk/html-script';
import { pluginSnapshot } from '../../core/src/index.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { layoutMap, type LayoutInputLink, type LayoutInputNode } from './layout.js';
import { mindmap } from './load.ts';
import { svgText, type ScreenData } from './logic.ts';
import { MM_PART, mmMapSvg, mmViewerHtml, mmViewerPart } from './viewer.js';
import { HTML_SCRIPT, HTML_SCRIPT_SHA256 } from './viewer-source.js';

const VERSION = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')).version as string;
const snap = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(mindmap, method as 'describe', args as []) as any;
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('base64');
// 줄 나눔 글자 둘. 도구가 바꿔 적지 않게 수로 만든다
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const cspFor = (hash: string) => `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'`;

/** 파일의 한 부분. 앞 글 다음부터 뒤 글 앞까지. */
function between(text: string, start: string, end: string): string {
  const a = text.indexOf(start);
  assert.ok(a >= 0, `${start} 가 없다`);
  const b = text.indexOf(end, a + start.length);
  assert.ok(b >= 0, `${end} 가 없다`);
  return text.slice(a + start.length, b);
}
const DATA_OPEN = '<script type="application/json" data-aic-data>';
const dataBlock = (html: string) => between(html, DATA_OPEN, '</script>');
/** 쪽에 든 데이터 칸을 모두, 놓인 차례대로. */
const dataBlocks = (html: string) => html.split(DATA_OPEN).slice(1).map((s) => s.slice(0, s.indexOf('</script>')));
const scriptBlock = (html: string) => between(html, '\n<script>', '</script>\n</body>');
const staticSvg = (html: string) => between(html, '<div data-aic-stage>\n', '\n</div>');
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

async function sample(w: World) {
  const r = ok(
    await w.apply(w.ai, w.first, [
      { op: 'node.add', as: '$가운데', input: { title: '새 소설의 세계' } },
      { op: 'node.add', as: '$인물', input: { parent: '$가운데', title: '인물' } },
      { op: 'node.add', as: '$장소', input: { parent: '$가운데', title: '장소' } },
      { op: 'node.add', as: '$주인공', input: { parent: '$인물', title: '주인공' } },
      { op: 'node.add', as: '$적대자', input: { parent: '$인물', title: '적대자' } },
      { op: 'node.add', as: '$부하', input: { parent: '$적대자', title: '부하 셋' } },
      { op: 'node.add', as: '$항구', input: { parent: '$장소', title: '항구 도시' } },
      { op: 'node.add', as: '$등대', input: { parent: '$항구', title: '등대' } },
      { op: 'node.add', as: '$사건', input: { parent: '$가운데', title: '사건', color: 'purple' } },
      { op: 'link.add', as: '$선', input: { from: '$적대자', to: '$항구', label: '지배한다' } },
    ]),
  );
  return { ...r.ids, rev: r.revision } as Record<string, string> & { rev: string };
}

/** 화면이 받는 노드와 연결선에서 배치에 쓰는 칸만. HTML 파일의 데이터 칸이 이것과 같다. */
async function layoutInput(w: World) {
  const body = (await w.reads.readConcept(w.ai)).body as ScreenData;
  return {
    nodes: body.nodes.map((n) => ({ id: n.id, parent: n.parent, title: n.title, side: n.side, color: n.color })) as LayoutInputNode[],
    links: body.links.map((l) => ({ id: l.id, from: l.from, to: l.to, label: l.label })) as LayoutInputLink[],
  };
}

// --- SVG 파일은 바꾸기 전과 같다 ---

// 그리기를 viewer.js 로 옮기기 전의 svgText 가 낸 글이다. 한 글자라도 달라지면 이미 만든 SVG 파일과 슬라이드의 그림이 바뀐다
const GOLDEN = [
  `<svg xmlns="http://www.w3.org/2000/svg" width="1112" height="190" viewBox="0 0 1112 190" font-family="system-ui, 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif">`,
  '<!-- aic.mindmap 0.2.8; revision h3 - - x -->',
  '<rect width="1112" height="190" fill="#ffffff"/>',
  '<path d="M565 95 C593 95 593 50 621 50" fill="none" stroke="#d64545" stroke-width="3" stroke-linecap="round"/>',
  '<path d="M719 50 C747 50 747 50 775 50" fill="none" stroke="#d64545" stroke-width="2" stroke-linecap="round"/>',
  '<path d="M933 50 C961 50 961 50 989 50" fill="none" stroke="#b98c00" stroke-width="2" stroke-linecap="round"/>',
  '<path d="M300 95 C272 95 272 95 244 95" fill="none" stroke="#1f9c95" stroke-width="3" stroke-linecap="round"/>',
  '<path d="M151 95 C123 95 123 95 95 95" fill="none" stroke="#1f9c95" stroke-width="2" stroke-linecap="round"/>',
  '<path d="M565 95 C593 95 593 120 621 120" fill="none" stroke="#8a55d6" stroke-width="3" stroke-linecap="round"/>',
  '<path d="M985 52.3 Q540.1 32.9 99 93.4" fill="none" stroke="#6b7280" stroke-width="1.5" stroke-dasharray="5 4"/>',
  '<polygon points="99,93.4 108.3,87.5 109.5,96.5" fill="#6b7280"/>',
  '<text x="541.1" y="56.8" text-anchor="middle" font-size="12" fill="#374151" stroke="#ffffff" stroke-width="4" paint-order="stroke" stroke-linejoin="round">rules &lt;b&gt;&amp;amp;</text>',
  '<path d="M617 114.6 Q434.4 66 248 97.4" fill="none" stroke="#6b7280" stroke-width="1.5" stroke-dasharray="5 4"/>',
  '<polygon points="248,97.4 257.1,91.3 258.6,100.1" fill="#6b7280"/>',
  '<rect x="300" y="71" width="265" height="48" rx="14" fill="#1f2937" stroke="#1f2937" stroke-width="1.5"/>',
  '<text text-anchor="middle" font-size="18" font-weight="600" fill="#ffffff"><tspan x="432.5" y="100.8">Center &lt;topic&gt; &amp; &quot;quotes&quot;</tspan></text>',
  '<rect x="621" y="32" width="98" height="36" rx="8" fill="#fde8e8" stroke="#d64545" stroke-width="2"/>',
  '<text text-anchor="middle" font-size="15" fill="#111827"><tspan x="670" y="54.8">Right one</tspan></text>',
  '<rect x="775" y="35" width="158" height="30" rx="8" fill="#ffffff" stroke="#d64545" stroke-width="1.5"/>',
  '<text text-anchor="middle" font-size="13" fill="#111827"><tspan x="854" y="54.2">child &lt;/script&gt; &lt;!-- x</tspan></text>',
  '<rect x="989" y="35" width="91" height="30" rx="8" fill="#ffffff" stroke="#b98c00" stroke-width="1.5"/>',
  '<text text-anchor="middle" font-size="13" fill="#111827"><tspan x="1034.5" y="54.2">grand child</tspan></text>',
  '<rect x="151" y="77" width="93" height="36" rx="8" fill="#dcf3f1" stroke="#1f9c95" stroke-width="2"/>',
  '<text text-anchor="middle" font-size="15" fill="#111827"><tspan x="197.5" y="99.8">왼쪽 가지</tspan></text>',
  '<rect x="32" y="80" width="63" height="30" rx="8" fill="#ffffff" stroke="#1f9c95" stroke-width="1.5"/>',
  '<text text-anchor="middle" font-size="13" fill="#111827"><tspan x="63.5" y="99.2">ㅎctrl</tspan></text>',
  '<rect x="621" y="82" width="223" height="76" rx="8" fill="#eee6fb" stroke="#8a55d6" stroke-width="2"/>',
  '<text text-anchor="middle" font-size="15" fill="#111827"><tspan x="732.5" y="104.8">A rather long branch name</tspan><tspan x="732.5" y="124.8">that has to wrap onto more</tspan><tspan x="732.5" y="144.8">than one line here</tspan></text>',
  '</svg>',
  '',
].join('\n');

test('SVG 파일은 그리기를 HTML 파일과 나눈 뒤에도 글자 하나 다르지 않다', () => {
  const nodes: LayoutInputNode[] = [
    { id: 'n1', parent: null, title: 'Center <topic> & "quotes"', side: null, color: null },
    { id: 'n2', parent: 'n1', title: 'Right one', side: 'right', color: null },
    { id: 'n3', parent: 'n1', title: '왼쪽 가지', side: 'left', color: 'teal' },
    { id: 'n4', parent: 'n1', title: 'A rather long branch name that has to wrap onto more than one line here', side: 'right', color: 'purple' },
    { id: 'n5', parent: 'n2', title: 'child </script> <!-- x', side: null, color: null },
    { id: 'n6', parent: 'n5', title: 'grand child', side: null, color: 'yellow' },
    { id: 'n7', parent: 'n3', title: `ㅎ${String.fromCharCode(7)}ctrl`, side: null, color: null },
  ];
  const links: LayoutInputLink[] = [
    { id: 'ln1', from: 'n6', to: 'n7', label: 'rules <b>&amp;' },
    { id: 'ln2', from: 'n4', to: 'n3', label: '' },
  ];
  const m = layoutMap(nodes, links, {});
  assert.equal(svgText(m, 'aic.mindmap 0.2.8; revision h3 -- x'), GOLDEN);
  const clear = GOLDEN.replace('<!-- aic.mindmap 0.2.8; revision h3 - - x -->', '<!-- aic.mindmap 0.2.8 -->').replace('<rect width="1112" height="190" fill="#ffffff"/>\n', '');
  assert.equal(svgText(m, 'aic.mindmap 0.2.8', true), clear);
  // HTML 안의 그림은 이름공간과 주석만 없는 같은 글이다
  assert.equal(mmMapSvg(m), GOLDEN.replace(' xmlns="http://www.w3.org/2000/svg"', '').replace('<!-- aic.mindmap 0.2.8; revision h3 - - x -->\n', ''));
});

// --- 만든 파일이 원본과 같다 ---

test('viewer-source.js 는 layout.js, SDK html-page.js, viewer.js 의 표시 사이 글로 지금 만든 것과 같고 sha256 이 맞다', () => {
  // build.mjs 와 같은 목록이다
  const made = makeHtmlScript({
    parts: [
      { file: new URL('./layout.js', import.meta.url), region: 'layout' },
      { file: import.meta.resolve('@aic/plugin-sdk/html-page'), region: 'htmlview' },
      { file: new URL('./viewer.js', import.meta.url), region: 'viewer' },
    ],
    start: `htmlViewParts(document, window, '${MM_PART}', mmViewerStart);`,
  });
  const again = 'node packages/plugin-mindmap/build.mjs 로 viewer-source.js 를 다시 만든다';
  assert.equal(fs.readFileSync(new URL('./viewer-source.js', import.meta.url), 'utf8'), made.source, again);
  assert.equal(HTML_SCRIPT, made.script, again);
  assert.equal(sha256(HTML_SCRIPT), HTML_SCRIPT_SHA256, again);
  for (const name of ['function layoutMap', 'function htmlViewZoom', 'function htmlViewParts', 'function mmMapSvg', 'function mmViewerStart']) assert.ok(HTML_SCRIPT.includes(name), name);
  assert.ok(HTML_SCRIPT.endsWith(`htmlViewParts(document, window, 'aic.mindmap', mmViewerStart);\n})();\n`));
  // 고정 스크립트는 HTML 의 script 를 끝내거나 읽기 상태를 바꾸는 글을 품지 않는다
  assert.doesNotMatch(HTML_SCRIPT, /<\/script|<script|<!--/i);
});

// --- 형식 고르기 ---

test('형식 고르기: 기본은 전과 같은 svg, html 은 혼자 열리는 파일 하나, 그 밖의 형식과 html 의 보기는 거절한다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  await sample(w);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'n2' }] } }]));
  const st = await snap(w);
  const svg = callExtra('renderOutput', [st, { format: 'svg', revision: 'h3' }]);
  assert.equal(svg.mediaType, 'image/svg+xml; charset=utf-8');
  assert.deepEqual(callExtra('renderOutput', [st, { revision: 'h3' }]), svg, '형식을 빼면 svg 다');
  const html = callExtra('renderOutput', [st, { format: 'html', revision: 'h3' }]);
  assert.equal(html.ok, true);
  assert.equal(html.mediaType, 'text/html; charset=utf-8');
  assert.equal(html.fileName, '새 소설의 세계.html');
  assert.deepEqual(html.basis, { root: 'n1', revision: 'h3', nodes: 9, links: 1 });
  assert.ok(html.content.startsWith('<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'));
  assert.ok(html.content.includes(`<!-- aic.mindmap ${VERSION}; revision h3 -->`));
  assert.ok(html.content.includes('<title>새 소설의 세계</title>'));
  assert.ok(html.content.endsWith('</body>\n</html>\n'));
  // 마인드맵 부분 하나가 창 전체를 쓰는 쪽이다(SDK 의 htmlPage, fill)
  assert.ok(html.content.includes('<body class="aic-fill">\n<section data-aic-part="aic.mindmap" aria-label="Mind map: 새 소설의 세계">\n<div data-aic-bar role="toolbar" aria-label="Mind map view" hidden>\n'));
  assert.deepEqual([...html.content.matchAll(/data-aic-act="([a-z-]+)"/g)].map((m) => m[1]), ['zoom-in', 'zoom-out', 'fit', 'fold', 'unfold']);
  // 처음 모습은 SVG 파일과 같은 모두 편 그림이다(이름공간과 주석만 없다)
  const { nodes, links } = await layoutInput(w);
  assert.equal(staticSvg(html.content), mmMapSvg(layoutMap(nodes, links, {})).trimEnd());
  assert.equal(staticSvg(html.content), svg.content.replace(' xmlns="http://www.w3.org/2000/svg"', '').replace(/\n<!-- [^\n]* -->/, '').trimEnd());
  // 데이터 칸에는 배치에 쓰는 칸만 든다(순서 값, 스티커, 재생 순서는 없다)
  assert.deepEqual(JSON.parse(dataBlock(html.content)), { nodes, links });
  assert.doesNotMatch(dataBlock(html.content), /order|sticker|sequence|"play"/);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [st, { format: 'html', revision: 'h3' }]), (v) => JSON.stringify(v)));
  // 기준이 없으면 주석에 플러그인과 버전만, 기준의 -- 는 주석을 끝내지 못하게 나눈다
  assert.ok(callExtra('renderOutput', [st, { format: 'html' }]).content.includes(`<!-- aic.mindmap ${VERSION} -->`));
  assert.equal(callExtra('renderOutput', [st, { format: 'html' }]).basis.revision, null);
  assert.ok(callExtra('renderOutput', [st, { format: 'html', revision: 'h3--x' }]).content.includes('revision h3- -x -->'));
  // html 은 보기를 받지 않는다. null 은 보기가 없는 것과 같다
  for (const view of [{ sequence: 'sq1' }, { transparent: true }, {}, 'sq1']) {
    const r = callExtra('renderOutput', [st, { format: 'html', view }]);
    assert.equal(r.error, 'UNSUPPORTED_CAPABILITY', JSON.stringify(view));
    assert.match(r.summary, /only for svg/);
  }
  assert.equal(callExtra('renderOutput', [st, { format: 'html', view: null }]).ok, true);
  // 그 밖의 형식은 두 형식의 이름을 대며 거절한다(png 는 코어가 svg 에서 만든다)
  for (const format of ['pdf', 'png', 'HTML', '']) {
    const r = callExtra('renderOutput', [st, { format }]);
    assert.equal(r.error, 'UNSUPPORTED_CAPABILITY', format);
    assert.match(r.summary, /two output formats, svg and html/);
  }
  const empty = await world('sqlite::memory:', [mindmap]);
  assert.equal(callExtra('renderOutput', [await snap(empty), { format: 'html' }]).error, 'INVALID_STATE');
  // 파일 이름은 가운데 주제의 처음 40 글자다
  const long = await world('sqlite::memory:', [mindmap]);
  ok(await long.apply(long.ai, long.first, [{ op: 'node.add', input: { title: '가'.repeat(50) } }]));
  assert.equal(callExtra('renderOutput', [await snap(long), { format: 'html' }]).fileName, `${'가'.repeat(40)}.html`);
});

// --- 글 바꿔 적기 ---

test('바꿔 적기: 작업의 글은 script 를 끝내거나 새 태그를 열지 못하고, 데이터는 같은 값으로 읽히며, 실행되는 글은 고정 스크립트뿐이다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const r = ok(await w.apply(w.ai, w.first, [
    { op: 'node.add', as: '$c', input: { title: 'Plan </script><script>alert(1)</script>' } },
    { op: 'node.add', as: '$a', input: { parent: '$c', title: '</SCRIPT >' } },
    { op: 'node.add', as: '$b', input: { parent: '$c', title: '<!-- <script> not a comment' } },
    { op: 'node.add', as: '$d', input: { parent: '$a', title: `"double" 'single' & amp; &lt;` } },
    { op: 'node.add', as: '$e', input: { parent: '$b', title: ']]> <![CDATA[ x' } },
    { op: 'node.add', as: '$f', input: { parent: '$b', title: '<iframe src="https://example.com"></iframe><img src=x onerror=alert(1)>' } },
    { op: 'link.add', input: { from: '$d', to: '$e', label: '</script><!--' } },
  ]));
  // 노드 이름의 줄 나눔 글자 둘은 조작이 빈칸으로 바꾸므로 상태에 바로 넣는다. 그래도 파일은 안전해야 한다
  const st = await snap(w);
  const patched = structuredClone(st);
  (patched.records[r.ids.$e].content as { title: string }).title = `line${LS}sep${PS}end ]]>`;
  const out = callExtra('renderOutput', [patched, { format: 'html', revision: 'h2' }]);
  assert.equal(out.ok, true);
  const html = out.content as string;
  // script 는 데이터 칸과 고정 스크립트 둘뿐이고, 주석은 머리의 하나뿐이다
  assert.equal(count(html, /<script/gi), 2);
  assert.equal(count(html, /<\/script/gi), 2);
  assert.equal(count(html, /<!--/g), 1);
  assert.equal(count(html, /-->/g), 1);
  // 이름 속의 태그 꼴 글은 글자로만 남는다(onerror= 같은 글은 &lt;img 뒤의 보통 글이다)
  assert.doesNotMatch(html, /<iframe|<img|<object|<embed|<!\[CDATA\[|\]\]>/i);
  // 데이터 칸에는 <, >, &, 줄 나눔 글자 둘이 그대로 없고, 읽으면 상태의 값과 같다
  const block = dataBlock(html);
  assert.doesNotMatch(block, new RegExp(`[<>&${LS}${PS}]`));
  const { nodes, links } = await layoutInput(w);
  const expected = { nodes: nodes.map((n) => (n.id === r.ids.$e ? { ...n, title: `line${LS}sep${PS}end ]]>` } : n)), links };
  assert.deepEqual(JSON.parse(block), expected);
  assert.equal(expected.nodes.find((n) => n.id === r.ids.$c)!.title, 'Plan </script><script>alert(1)</script>');
  // 제목과 처음의 멈춘 그림은 XML 글자로 바꿔 적는다
  assert.ok(html.includes('<title>Plan &lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title>'));
  assert.equal(staticSvg(html), mmMapSvg(layoutMap(expected.nodes, expected.links, {})).trimEnd());
  for (const t of ['&lt;/SCRIPT &gt;', '&lt;!-- &lt;script&gt; not a comment', '&quot;double&quot; \'single\' &amp; amp; &amp;lt;', '&lt;/script&gt;&lt;!--']) assert.ok(staticSvg(html).includes(t), t);
  // 긴 이름은 여러 줄로 나뉘어도 줄마다 바꿔 적는다
  const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const tagLike = layoutMap(expected.nodes, expected.links, {}).nodes.find((n) => n.id === r.ids.$f)!;
  assert.ok(tagLike.lines.length > 1 && tagLike.lines[0] === '<iframe');
  for (const line of tagLike.lines) assert.ok(html.includes(`>${escape(line)}</tspan>`), line);
  // 실행되는 글은 빌드 때 정한 고정 스크립트와 바이트까지 같고, CSP 의 hash 가 그 sha256 이다
  assert.equal(scriptBlock(html), HTML_SCRIPT);
  assert.equal(sha256(scriptBlock(html)), HTML_SCRIPT_SHA256);
  assert.ok(html.includes(`<meta http-equiv="Content-Security-Policy" content="${cspFor(HTML_SCRIPT_SHA256)}">`));
  assert.equal(count(html, /Content-Security-Policy/g), 1);
  // 작업의 글은 고정 스크립트에 들지 않는다
  assert.ok(!HTML_SCRIPT.includes('Plan') && !HTML_SCRIPT.includes('alert'));
});

test('데이터 칸의 JSON: 위험한 글자를 \\u 꼴로 적고 JSON.parse 가 같은 값으로 읽는다', () => {
  const nasty = ['</script>', '</SCRIPT >', '<!--', '<script>alert(1)</script>', `"'&`, LS, PS, ']]>', '\\', String.fromCharCode(0), '가나다', '😀'];
  const value = { nodes: nasty.map((title, i) => ({ id: `n${i + 1}`, parent: i ? 'n1' : null, title, side: null, color: null })), links: [{ id: 'ln1', from: 'n2', to: 'n3', label: nasty.join(' ') }] };
  const text = htmlJson(value);
  assert.doesNotMatch(text, new RegExp(`[<>&${LS}${PS}]`));
  assert.deepEqual(JSON.parse(text), value);
  const bs = String.fromCharCode(92);
  for (const code of ['003c', '003e', '0026', '2028', '2029']) assert.ok(text.includes(`${bs}u${code}`), code);
  // 같은 데이터를 담은 파일 전체도 script 와 주석의 수가 그대로다
  const m = layoutMap(value.nodes, value.links, {});
  const html = mmViewerHtml({ title: nasty.join(' '), meta: 'aic.mindmap --x-- ---', map: m, data: value, script: HTML_SCRIPT, hash: HTML_SCRIPT_SHA256 });
  assert.equal(count(html, /<script/gi), 2);
  assert.equal(count(html, /<!--/g), 1);
  assert.ok(html.includes('<!-- aic.mindmap - -x- - - - - -->'));
  assert.deepEqual(JSON.parse(dataBlock(html)), value);
});

// --- 바깥 주소 ---

test('HTML 파일에는 바깥 주소가 없다: 불러오는 태그, 주소, 요청 함수가 없고 스크립트의 url(#mm-arrow) 하나만 문서 안을 가리킨다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  await sample(w);
  const html = callExtra('renderOutput', [await snap(w), { format: 'html', revision: 'h2' }]).content as string;
  const script = scriptBlock(html);
  const rest = html.replace(script, '');
  for (const re of [/https?:/i, /\/\/[a-z0-9]/i, /\bsrc\s*=/i, /\bhref\s*=/i, /<link/i, /@import/i, /url\(/i, /<iframe|<object|<embed|<img|<image|<use|<a\b|<form|<base/i, /xmlns/i]) {
    assert.doesNotMatch(rest, re, `파일의 고정 스크립트 밖: ${re}`);
  }
  // 고정 스크립트 안에서는 배치 계산(layout.js)의 재생 순서 그리기가 쓰는 문서 안 화살표 표시 하나만 url( 이다. HTML 파일은 그 그리기를 부르지 않는다
  assert.deepEqual([...new Set(script.match(/url\([^)]*\)/g))], ['url(#mm-arrow)']);
  for (const re of [/https?:/i, /\bsrc\s*=/i, /\bhref\s*=/i, /@import/i, /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|\bimport\s*\(|\beval\s*\(|new Function|localStorage|sessionStorage|document\.cookie|\.open\s*\(|location/]) {
    assert.doesNotMatch(script, re, `고정 스크립트: ${re}`);
  }
  // 고정 스크립트가 그리는 HTML 안의 그림에도 주소가 없다
  assert.doesNotMatch(mmMapSvg(layoutMap((await layoutInput(w)).nodes, (await layoutInput(w)).links, { collapsed: ['n2'] }), { interactive: true }), /https?:|xmlns|href|src=|url\(/i);
});

test('큰 그림도 1 MB 를 넘지 않는다: 노드 300 개와 연결선 10 개', () => {
  const nodes: LayoutInputNode[] = [{ id: 'n1', parent: null, title: '큰 그림의 가운데 주제', side: null, color: null }];
  for (let i = 2; i <= 300; i += 1) {
    const parent = i <= 9 ? 'n1' : `n${2 + ((i - 10) % 8)}`;
    nodes.push({ id: `n${i}`, parent: i > 60 ? `n${10 + ((i - 61) % 50)}` : parent, title: `가지 ${i}: 조금 긴 이름을 가진 노드`, side: i <= 9 ? (i % 2 ? 'left' : 'right') : null, color: null });
  }
  const links: LayoutInputLink[] = Array.from({ length: 10 }, (_, i) => ({ id: `ln${i + 1}`, from: `n${100 + i}`, to: `n${200 + i}`, label: `연결 ${i + 1}` }));
  const m = layoutMap(nodes, links, {});
  assert.equal(m.nodes.length, 300);
  const html = mmViewerHtml({ title: nodes[0].title, meta: 'aic.mindmap', map: m, data: { nodes, links }, script: HTML_SCRIPT, hash: HTML_SCRIPT_SHA256 });
  assert.ok(Buffer.byteLength(html) < 1_000_000, `${Buffer.byteLength(html)} 바이트`);
});

// --- 보기: 파일의 고정 스크립트를 가짜 문서에서 돌린다 ---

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
 * 쪽의 고정 스크립트가 쓰는 만큼만 흉내 낸 문서. 쪽의 부분(data-aic-part)마다 무대, 도구 줄, 데이터 칸을 가진 요소를 만든다. dataTexts 를
 * 주면 그 글을 부분의 데이터 칸으로 쓴다(null 이면 칸이 없다). body 의 aic-fill 은 쪽의 글을 따른다. 고정 스크립트는 쪽에 든 그대로 한 번 돈다.
 */
function openPage(html: string, dataTexts: Array<string | null> = dataBlocks(html)) {
  const scripts = html.split('\n<script>').slice(1).map((s) => s.slice(0, s.indexOf('</script>')));
  assert.deepEqual(scripts, [HTML_SCRIPT], '실행되는 스크립트는 마인드맵의 고정 스크립트 하나다');
  const plugins = [...html.matchAll(/<section data-aic-part="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(plugins.length, dataTexts.length);
  const docOn = listeners();
  const winOn = listeners();
  const errors: unknown[] = [];
  const bodyClasses = new Set<string>(html.includes('<body class="aic-fill">') ? ['aic-fill'] : []);
  const document: any = { body: { classList: classes(bodyClasses) }, addEventListener: docOn.add };
  const parts = plugins.map((plugin, i) => fakePart(document, plugin, dataTexts[i]));
  document.querySelectorAll = (s: string) => (s === '[data-aic-part]' ? parts.map((p) => p.root) : []);
  const window = { addEventListener: winOn.add, console: { error: (e: unknown) => void errors.push(e) }, innerHeight: 800 };
  vm.runInNewContext(scripts[0], { document, window }, { filename: 'mm-viewer.js' });
  return { parts, bodyClasses, errors, docOn, resize: () => winOn.fire('resize', {}) };
}

/** 부분 하나의 가짜 요소들. 창은 1000 x 700, 무대의 왼쪽 위는 (10, 20)이다. */
function fakePart(document: unknown, plugin: string, dataText: string | null) {
  const stageOn = listeners();
  const rootOn = listeners();
  const seen = { markup: '', writes: 0, viewBox: '', focused: null as string | null, focusOpts: null as unknown, captured: [] as number[] };
  let els: any[] = [];
  const nodeEl = (id: string) => {
    const el: any = { id, getAttribute: (n: string) => (n === 'data-node' ? id : null), closest: (s: string) => (s === '[data-node]' ? el : null), focus: (o: unknown) => ((seen.focused = id), (seen.focusOpts = o)) };
    return el;
  };
  const stageClasses = new Set<string>();
  const stage: any = {
    clientWidth: 1000,
    clientHeight: 700,
    get innerHTML() {
      return seen.markup;
    },
    set innerHTML(v: string) {
      seen.markup = v;
      seen.writes += 1;
      els = [...v.matchAll(/data-node="([^"]*)"/g)].map((m) => nodeEl(m[1]));
    },
    querySelector: (s: string) => (s === 'svg' && seen.markup.startsWith('<svg') ? { setAttribute: (n: string, v: string) => void (n === 'viewBox' && (seen.viewBox = v)) } : null),
    querySelectorAll: (s: string) => (s === '[data-node]' ? els : []),
    addEventListener: stageOn.add,
    classList: classes(stageClasses),
    getBoundingClientRect: () => ({ left: 10, top: 20 }),
    setPointerCapture: (id: number) => void seen.captured.push(id),
  };
  const buttons: Record<string, { disabled: boolean; addEventListener: (t: string, f: Handler) => void; click: () => void }> = {};
  for (const act of ['zoom-in', 'zoom-out', 'fit', 'fold', 'unfold']) {
    const on = listeners();
    buttons[act] = { disabled: false, addEventListener: on.add, click: () => on.fire('click', {}) };
  }
  const bar = { hidden: true };
  const attrs = new Map([['data-aic-part', plugin]]);
  const rootClasses = new Set<string>();
  const style: Record<string, string> = {};
  const root: any = {
    ownerDocument: document,
    getAttribute: (n: string) => attrs.get(n) ?? null,
    hasAttribute: (n: string) => attrs.has(n),
    setAttribute: (n: string, v: string) => void attrs.set(n, v),
    classList: classes(rootClasses),
    style: { setProperty: (n: string, v: string) => void (style[n] = v) },
    addEventListener: rootOn.add,
    contains: (t: unknown) => t === root || t === stage || els.includes(t) || Object.values(buttons).includes(t as never),
    querySelector: (s: string) => {
      if (s === 'script[data-aic-data]') return dataText === null ? null : { textContent: dataText };
      if (s === '[data-aic-stage]') return stage;
      if (s === '[data-aic-bar]') return bar;
      const act = /^\[data-aic-act="([a-z-]+)"\]$/.exec(s);
      return act ? (buttons[act[1]] ?? null) : null;
    },
  };
  return {
    root,
    rootClasses,
    rootOn,
    style,
    seen,
    stage,
    bar,
    buttons,
    stageClasses,
    stageOn,
    node: (id: string) => {
      const el = els.find((e) => e.id === id);
      assert.ok(el, `${id} 를 누를 수 없다`);
      return el;
    },
    click: (target: unknown) => stageOn.fire('click', { target }),
    key: (target: unknown, key: string) => {
      const ev = event({ key, target });
      stageOn.fire('keydown', ev);
      return ev;
    },
    wheel: (clientX: number, clientY: number, deltaY: number, deltaMode = 0) => {
      const ev = event({ clientX, clientY, deltaY, deltaMode });
      stageOn.fire('wheel', ev);
      return ev;
    },
    pointer: (type: string, pointerId: number, clientX: number, clientY: number) => stageOn.fire(type, { pointerId, clientX, clientY, button: 0 }),
    /** 지금 보는 곳. k 는 배율, at 은 그림의 점이 무대의 어디에 보이는가. */
    view: () => {
      const [a, b, vw] = seen.viewBox.split(' ').map(Number);
      const k = stage.clientWidth / vw;
      return { k, a, b, at: (x: number, y: number) => ({ x: (x - a) * k, y: (y - b) * k }) };
    },
  };
}

/** 마인드맵 하나만 담은 HTML 파일(창 전체를 쓰는 부분 하나)을 연다. 부분의 손잡이에 쪽의 것을 더해 돌려준다. */
function openFile(html: string, dataText: string | null = dataBlock(html)) {
  const page = openPage(html, [dataText]);
  return { ...page.parts[0], bodyClasses: page.bodyClasses, errors: page.errors, resize: page.resize };
}

async function opened() {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const html = callExtra('renderOutput', [await snap(w), { format: 'html', revision: 'h2' }]).content as string;
  const { nodes, links } = await layoutInput(w);
  /** collapsed 로 접은 그림. 보기는 이 글을 그대로 그려야 한다. */
  const drawn = (collapsed: string[]) => mmMapSvg(layoutMap(nodes, links, { collapsed }), { interactive: true });
  const box = (collapsed: string[], id: string) => layoutMap(nodes, links, { collapsed }).nodes.find((n) => n.id === id)!;
  return { s, html, nodes, links, drawn, box, page: openFile(html) };
}

const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} 와 ${b}`);

test('보기를 켜면: 모두 편 그림이 창에 맞게 보이고, 그림은 SVG 파일과 같으며, 아래 노드가 있는 노드만 누를 수 있다', async () => {
  const { s, html, nodes, links, drawn, page } = await opened();
  // 창 전체를 쓰는 부분이라 쪽과 부분이 함께 켜지고, 휠과 한 손가락을 처음부터 받는다
  assert.ok(page.bodyClasses.has('aic-fill') && page.bodyClasses.has('aic-live'));
  assert.ok(page.rootClasses.has('aic-live') && page.rootClasses.has('aic-active'));
  assert.equal(page.root.getAttribute('data-aic-started'), '');
  assert.deepEqual(page.errors, []);
  assert.equal(page.bar.hidden, false);
  assert.equal(page.seen.markup, drawn([]));
  assert.doesNotMatch(page.seen.markup, /aria-expanded="false"/);
  // 누를 수 있는 g 와 편 노드의 작은 동그라미를 빼면 처음의 멈춘 그림(SVG 파일과 같은 그림)과 같다
  const plain = (svg: string) => svg.replace(/<g class="mm-node"[^>]*>/g, '').replace(/<circle class="mm-open"[^>]*\/>/g, '').replace(/<\/g>/g, '').replace(/\n/g, '');
  assert.equal(plain(page.seen.markup), plain(staticSvg(html)));
  // 아래 노드가 있는 노드(n1 가운데, n2 인물, n3 장소, n5 적대자, n7 항구 도시)만 키보드로 갈 수 있는 버튼이다
  const parents = [s.$가운데, s.$인물, s.$장소, s.$적대자, s.$항구];
  assert.deepEqual(page.seen.markup.match(/data-node="[^"]*"/g)!.sort(), parents.map((id) => `data-node="${id}"`).sort());
  for (const id of parents) assert.match(page.seen.markup, new RegExp(`<g class="mm-node" data-node="${id}" tabindex="0" role="button" aria-expanded="true" aria-label="Fold [^"]+">`));
  assert.match(page.seen.markup, /aria-label="Fold 적대자"/);
  // 창(1000 x 700)에 맞추되 키우지는 않고, 가운데에 놓는다
  const m = layoutMap(nodes, links, {});
  const v = page.view();
  near(v.k, Math.min(1, 1000 / m.width, 700 / m.height), '배율');
  near(v.at(0, 0).x + v.at(m.width, 0).x, 1000, '가로 가운데');
  near(v.at(0, 0).y + v.at(0, m.height).y, 700, '세로 가운데');
  assert.deepEqual([page.buttons['fold'].disabled, page.buttons['unfold'].disabled], [false, true]);
  for (const type of ['click', 'keydown', 'wheel', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel']) assert.ok(page.stageOn.has(type), type);
});

test('누르면 접고 편다: 그림은 화면과 같은 배치 계산의 결과이고, 누른 노드는 화면의 같은 자리에 남는다', async () => {
  const { s, drawn, box, page } = await opened();
  const steps: Array<[string, string[]]> = [
    [s.$인물, [s.$인물]],
    [s.$항구, [s.$인물, s.$항구]],
    [s.$장소, [s.$인물, s.$항구, s.$장소]],
    [s.$인물, [s.$항구, s.$장소]],
    [s.$적대자, [s.$항구, s.$장소, s.$적대자]],
    [s.$장소, [s.$항구, s.$적대자]],
  ];
  let collapsed: string[] = [];
  for (const [id, after] of steps) {
    const before = page.view();
    const b = box(collapsed, id);
    const was = before.at(b.x, b.y);
    page.click(page.node(id));
    assert.equal(page.seen.markup, drawn(after), `${id} 를 누른 뒤`);
    const a = box(after, id);
    const now = page.view().at(a.x, a.y);
    near(now.x, was.x, `${id} 의 가로 자리`);
    near(now.y, was.y, `${id} 의 세로 자리`);
    near(page.view().k, before.k, '배율은 그대로');
    // 다시 그린 뒤 초점은 누른 노드에 돌아온다
    // 가짜 문서 밖(vm)에서 만든 값이라 글로 바꿔 견준다
    assert.deepEqual([page.seen.focused, JSON.stringify(page.seen.focusOpts)], [id, '{"preventScroll":true}']);
    collapsed = after;
  }
  // 접힌 노드는 화면처럼 동그라미 안에 숨은 노드의 수를 적고, aria-expanded 가 false 다
  assert.match(page.seen.markup, new RegExp(`data-node="${s.$적대자}" tabindex="0" role="button" aria-expanded="false" aria-label="Unfold 적대자">.*<circle [^>]*r="10" fill="#ffffff" stroke="#5f6771" stroke-width="1.2"/><text [^>]*font-size="11" fill="#5f6771">1</text></g>`));
  // 노드가 아닌 곳을 누르면 아무것도 바뀌지 않는다
  const writes = page.seen.writes;
  page.click({ closest: () => null });
  page.click(null);
  assert.equal(page.seen.writes, writes);
});

test('가운데 주제를 접으면 가운데만 남고, [Fold all] 은 가운데를 뺀 모두를 접고 [Unfold all] 은 처음으로 돌린다', async () => {
  const { s, nodes, drawn, box, page } = await opened();
  const center = page.view().at(box([], s.$가운데).x, box([], s.$가운데).y);
  page.click(page.node(s.$가운데));
  assert.equal(page.seen.markup, drawn([s.$가운데]));
  assert.equal(count(page.seen.markup, /<rect /g), 2, '바탕과 가운데 주제');
  assert.match(page.seen.markup, new RegExp(`aria-expanded="false" aria-label="Unfold 새 소설의 세계">.*>${nodes.length - 1}</text></g>`));
  near(page.view().at(box([s.$가운데], s.$가운데).x, 0).x, center.x, '가운데의 자리');
  page.key(page.node(s.$가운데), 'Enter');
  assert.equal(page.seen.markup, drawn([]));
  // 모두 접기. 가운데 주제가 화면의 같은 자리에 남는다
  page.buttons['fold'].click();
  const folded = [s.$가운데, s.$인물, s.$장소, s.$적대자, s.$항구].filter((id) => id !== s.$가운데);
  assert.equal(page.seen.markup, drawn(folded));
  assert.equal(count(page.seen.markup, /aria-expanded="false"/g), 2, '보이는 가지 중 접힌 것은 인물과 장소');
  const at = page.view().at(box(folded, s.$가운데).x, box(folded, s.$가운데).y);
  near(at.x, center.x, '모두 접은 뒤 가운데의 가로 자리');
  near(at.y, center.y, '모두 접은 뒤 가운데의 세로 자리');
  assert.deepEqual([page.buttons['fold'].disabled, page.buttons['unfold'].disabled], [true, false]);
  // 한 가지를 펴면 그 아래의 접어 둔 가지는 접힌 채 나온다
  page.click(page.node(s.$인물));
  assert.equal(page.seen.markup, drawn(folded.filter((id) => id !== s.$인물)));
  assert.match(page.seen.markup, new RegExp(`data-node="${s.$적대자}"[^>]*aria-expanded="false"`));
  page.buttons['unfold'].click();
  assert.equal(page.seen.markup, drawn([]));
  assert.deepEqual([page.buttons['fold'].disabled, page.buttons['unfold'].disabled], [false, true]);
});

test('키보드: 초점을 둔 노드에서 Enter 나 Space 로 접고 펴며, 다른 키와 노드 밖은 그대로 둔다', async () => {
  const { s, drawn, page } = await opened();
  const enter = page.key(page.node(s.$인물), 'Enter');
  assert.equal(enter.prevented, true);
  assert.equal(page.seen.markup, drawn([s.$인물]));
  assert.equal(page.seen.focused, s.$인물);
  const space = page.key(page.node(s.$인물), ' ');
  assert.equal(space.prevented, true);
  assert.equal(page.seen.markup, drawn([]));
  const writes = page.seen.writes;
  assert.equal(page.key(page.node(s.$인물), 'a').prevented, false);
  assert.equal(page.key(page.node(s.$인물), 'Tab').prevented, false);
  assert.equal(page.key({ closest: () => null }, 'Enter').prevented, false);
  assert.equal(page.seen.writes, writes);
});

test('확대: 휠은 커서 아래 점을 그대로 두고, + 와 - 는 가운데를 두고, 맞춤은 처음 보기로 돌아가며 한도를 넘지 않는다', async () => {
  const { page } = await opened();
  const first = page.seen.viewBox;
  const k0 = page.view().k;
  // 무대의 (300, 200)은 창의 (310, 220)이다. 그 아래 그림의 점이 휠 뒤에도 같은 자리에 있다
  const under = (v: ReturnType<typeof page.view>) => ({ x: v.a + 300 / v.k, y: v.b + 200 / v.k });
  const p0 = under(page.view());
  const ev = page.wheel(310, 220, -100);
  assert.equal(ev.prevented, true, '창이 함께 밀리지 않는다');
  near(page.view().k, k0 * Math.pow(1.0015, 100), '휠 한 칸의 배율');
  near(under(page.view()).x, p0.x, '커서 아래 가로');
  near(under(page.view()).y, p0.y, '커서 아래 세로');
  // 줄 단위 휠도 한 번에 1.5 배를 넘지 않는다
  const k1 = page.view().k;
  page.wheel(310, 220, -50, 1);
  near(page.view().k, k1 * 1.5, '줄 단위 휠');
  // + 와 - 는 무대 가운데(500, 350)를 그대로 둔다
  const mid = (v: ReturnType<typeof page.view>) => ({ x: v.a + 500 / v.k, y: v.b + 350 / v.k });
  const c0 = mid(page.view());
  const k2 = page.view().k;
  page.buttons['zoom-in'].click();
  near(page.view().k, k2 * 1.25, '+');
  near(mid(page.view()).x, c0.x, '+ 의 가운데');
  page.buttons['zoom-out'].click();
  near(page.view().k, k2, '-');
  near(mid(page.view()).y, c0.y, '- 의 가운데');
  // 한도. 많이 키워도 4 배, 많이 줄여도 0.2 배(또는 창에 맞춘 배율 중 작은 것)에서 멈춘다
  for (let i = 0; i < 40; i += 1) page.wheel(310, 220, -300);
  near(page.view().k, 4, '가장 큰 배율');
  for (let i = 0; i < 80; i += 1) page.buttons['zoom-out'].click();
  near(page.view().k, Math.min(0.2, k0), '가장 작은 배율');
  page.buttons['fit'].click();
  assert.equal(page.seen.viewBox, first);
});

test('끌어 옮기기와 두 손가락 확대: 끈 뒤의 누르기는 접지 않고, 5 픽셀 안의 흔들림은 누르기로 본다', async () => {
  const { s, drawn, page } = await opened();
  const v0 = page.view();
  page.pointer('pointerdown', 1, 110, 120);
  page.pointer('pointermove', 1, 112, 121);
  assert.equal(page.seen.viewBox.split(' ')[0], String(v0.a), '5 픽셀 안은 옮기지 않는다');
  page.pointer('pointermove', 1, 150, 160);
  near(page.view().a, v0.a - 40 / v0.k, '가로로 옮김');
  near(page.view().b, v0.b - 40 / v0.k, '세로로 옮김');
  assert.ok(page.stageClasses.has('aic-panning'));
  assert.deepEqual(page.seen.captured, [1]);
  page.pointer('pointerup', 1, 150, 160);
  assert.ok(!page.stageClasses.has('aic-panning'));
  const writes = page.seen.writes;
  page.click(page.node(s.$인물));
  assert.equal(page.seen.writes, writes, '끈 뒤의 click 은 접지 않는다');
  // 조금 흔들린 누르기는 누르기다
  page.pointer('pointerdown', 1, 300, 300);
  page.pointer('pointermove', 1, 302, 301);
  page.pointer('pointerup', 1, 302, 301);
  page.click(page.node(s.$인물));
  assert.equal(page.seen.markup, drawn([s.$인물]));
  // 두 손가락 사이가 두 배가 되면 배율도 두 배다
  const k = page.view().k;
  page.pointer('pointerdown', 1, 210, 220);
  page.pointer('pointerdown', 2, 260, 220);
  page.pointer('pointermove', 2, 310, 220);
  near(page.view().k, Math.min(4, k * 2), '두 손가락 확대');
  page.pointer('pointerup', 2, 310, 220);
  page.pointer('pointerup', 1, 210, 220);
  const after = page.seen.writes;
  page.click(page.node(s.$인물));
  assert.equal(page.seen.writes, after, '두 손가락 뒤의 click 은 접지 않는다');
});

test('창 크기가 바뀌면 사람이 확대하거나 옮기지 않았을 때만 다시 맞춘다', async () => {
  const { nodes, links, page } = await opened();
  const m = layoutMap(nodes, links, {});
  page.stage.clientWidth = 400;
  page.resize();
  near(page.view().k, Math.min(1, 400 / m.width, 700 / m.height), '좁은 창에 다시 맞춤');
  page.buttons['zoom-in'].click();
  const k = page.view().k;
  page.stage.clientWidth = 900;
  page.resize();
  near(page.view().k, k, '확대한 뒤에는 배율을 그대로 둔다');
});

test('데이터가 없거나 틀리면 보기를 켜지 않아 처음의 멈춘 그림이 그대로 남는다', async () => {
  const { html } = await opened();
  for (const bad of ['', 'not json', '{"nodes":[]}', '{"nodes":[{"id":"n1","parent":"n9"}],"links":[]}', 'null', null]) {
    const page = openFile(html, bad);
    assert.deepEqual([page.seen.writes, page.bar.hidden, page.bodyClasses.has('aic-live'), page.rootClasses.has('aic-live'), page.errors.length], [0, true, false, false, 0], String(bad));
  }
});

// --- 한 쪽에 여러 부분 ---

test('한 쪽에 마인드맵 부분 둘과 글: 스크립트는 한 번만 들고 두 부분을 따로 켜며, 문서 안의 부분은 누르기 전에는 휠을 문서에 둔다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const { nodes, links } = await layoutInput(w);
  const small = { nodes: nodes.filter((n) => [s.$가운데, s.$인물, s.$주인공].includes(n.id)), links: [] };
  const part = (title: string, data: { nodes: LayoutInputNode[]; links: LayoutInputLink[] }) => mmViewerPart({ title, map: layoutMap(data.nodes, data.links, {}), data, script: HTML_SCRIPT, hash: HTML_SCRIPT_SHA256 });
  const html = htmlPage({ title: '두 그림', body: ['<h1>두 그림</h1>', part('큰 그림', { nodes, links }), '<p>사이의 글</p>', part('작은 그림', small)] });
  // 실행되는 스크립트는 하나, 데이터 칸은 부분마다 하나, CSP 의 hash 는 하나, 마인드맵 CSS 도 한 번이다
  assert.equal(count(html, /<script>/g), 1);
  assert.equal(count(html, /<script type="application\/json" data-aic-data>/g), 2);
  assert.ok(html.includes(`content="${cspFor(HTML_SCRIPT_SHA256)}"`));
  assert.equal(count(html, /\.mm-node \{ cursor: pointer; \}/g), 1);
  assert.ok(html.includes('<body>\n<h1>두 그림</h1>\n<section data-aic-part="aic.mindmap"'));
  const page = openPage(html);
  assert.deepEqual(page.errors, []);
  assert.equal(page.bodyClasses.has('aic-fill') || page.bodyClasses.has('aic-live'), false, '쪽 전체는 그대로다');
  const [big, little] = page.parts;
  for (const p of page.parts) {
    assert.ok(p.rootClasses.has('aic-live') && !p.rootClasses.has('aic-active'));
    assert.equal(p.bar.hidden, false);
    assert.equal(p.style['--aic-h'], '700px', '문서 안의 높이는 멈춘 그림의 높이에서 정한다');
  }
  assert.equal(big.seen.markup, mmMapSvg(layoutMap(nodes, links, {}), { interactive: true }));
  assert.equal(little.seen.markup, mmMapSvg(layoutMap(small.nodes, small.links, {}), { interactive: true }));
  // 한 부분을 접어도 다른 부분은 그대로다
  const before = little.seen.markup;
  big.click(big.node(s.$인물));
  assert.equal(big.seen.markup, mmMapSvg(layoutMap(nodes, links, { collapsed: [s.$인물] }), { interactive: true }));
  assert.equal(little.seen.markup, before);
  big.buttons['fold'].click();
  assert.equal(little.seen.markup, before);
  assert.equal(little.buttons['unfold'].disabled, true);
  // 누르기 전의 휠은 문서를 내린다. Ctrl 과 함께면 확대한다. 누른 뒤에는 그 부분만 휠로 확대한다
  const k = little.view().k;
  assert.equal(little.wheel(310, 220, -100).prevented, false);
  near(little.view().k, k, '누르기 전에는 그대로');
  little.rootOn.fire('pointerdown', { target: little.root });
  assert.ok(little.rootClasses.has('aic-active'));
  assert.equal(little.wheel(310, 220, -100).prevented, true);
  assert.ok(little.view().k > k);
  assert.equal(big.wheel(310, 220, -100).prevented, false, '다른 부분은 아직 누르지 않았다');
  // 부분 밖을 누르면 다시 문서가 휠을 받는다
  page.docOn.fire('pointerdown', { target: { outside: true } });
  assert.ok(!little.rootClasses.has('aic-active'));
  assert.equal(little.wheel(310, 220, -100).prevented, false);
});

test('renderPart: 다른 쪽(html 디자인)에 넣는 부분은 html 파일의 부분과 같고, 빈 마인드맵은 거절한다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  await sample(w);
  const st = await snap(w);
  const r = callExtra('renderPart', [st, { revision: 'h3', instance: 'p2' }]);
  assert.equal(r.ok, true);
  assert.equal(r.part.plugin, MM_PART);
  assert.equal(r.part.script, HTML_SCRIPT);
  assert.equal(r.part.hash, HTML_SCRIPT_SHA256);
  assert.equal(sha256(r.part.script), r.part.hash);
  const html = callExtra('renderOutput', [st, { format: 'html', revision: 'h3' }]).content as string;
  assert.ok(html.includes(r.part.markup), 'html 파일의 부분과 글자 하나 다르지 않다');
  assert.ok(checkDeterministic(() => callExtra('renderPart', [st, { revision: 'h3', instance: 'p2' }]), (v) => JSON.stringify(v)));
  const empty = await world('sqlite::memory:', [mindmap]);
  assert.equal(callExtra('renderPart', [await snap(empty), { revision: 'h1', instance: 'p1' }]).error, 'INVALID_STATE');
});
