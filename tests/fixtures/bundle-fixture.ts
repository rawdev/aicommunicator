// 패키지의 고정 파일(assets 의 { key, bundle })과 큰 글을 내는 시험용 개념 패키지(rawdev 2026-12-15, memos-and-files.md 8절 11번). 쪽지
// 패키지(plugin-fixture)에 renderOutput 과 renderPart 를 더한다. 실제 플러그인의 빌드처럼 SDK 의 htmlPage 를 esbuild 로 논리에 묶고, ui/viewer.js 의
// sha256 만 논리에 적는다. 파일은 시험이 준 폴더에 쓰므로 시험마다 다른 스크립트를 쓸 수 있다. 쪽지의 글이 무엇을 낼지 정한다.
// - "file-3": 그 파일을 쪽의 그림(asset:f<차례>)으로 낸다. 쪽지가 그 파일을 가리킨다
// - "p2": 그 화면을 쪽에 넣는다(screens 와 page). 쪽의 스크립트도 asset:viewer 다
// - "fill:5000000": 그만큼의 글자를 더한다(한 글자가 한 바이트)
// - 그 밖: 바꿔 적은 글 한 문단
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { makePlugin, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { fixture } from './fixture-plugin.ts';

/** SDK 의 htmlPage 묶음. 논리 안에서 sdk.htmlPage 로 부른다. */
const SDK = buildSync({
  stdin: { contents: "export { htmlPage, htmlPart, htmlText } from '@aic/plugin-sdk/html-page';", resolveDir: path.dirname(fileURLToPath(import.meta.url)) },
  bundle: true,
  format: 'iife',
  globalName: 'sdk',
  target: 'es2022',
  platform: 'neutral',
  conditions: ['import'],
  write: false,
}).outputFiles[0].text;

const EXTRA = `
function notesOf(s) {
  return Object.values(s.records).filter(function (r) { return r.type === 'note'; }).sort(function (a, b) { return Number(a.id.replace(/\\D/g, '')) - Number(b.id.replace(/\\D/g, '')); });
}
globalThis.__aicPlugin.renderOutput = function (s, req) {
  var texts = notesOf(s).map(function (n) { return n.content.text; });
  var fill = texts.filter(function (t) { return /^fill:/.test(t); }).map(function (t) { return 'x'.repeat(Number(t.slice(5))); }).join('');
  if (req.format === 'svg') {
    return { ok: true, mediaType: 'image/svg+xml; charset=utf-8', fileName: 'big.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><desc>' + fill + '</desc></svg>' };
  }
  if (req.format !== 'html') return { error: 'UNSUPPORTED_CAPABILITY', summary: 'html and svg only' };
  var assets = [{ key: 'viewer', bundle: 'ui/viewer.js' }];
  var screens = [];
  var body = [];
  texts.forEach(function (t, i) {
    if (/^file-[0-9]+$/.test(t)) {
      assets.push({ key: 'f' + (i + 1), file: t });
      body.push('<img src="asset:f' + (i + 1) + '" alt="">');
    } else if (/^p[0-9]+$/.test(t)) {
      screens.push({ key: 's' + (i + 1), instance: t });
      body.push({ screen: 's' + (i + 1) });
    } else if (!/^fill:/.test(t)) body.push('<p>' + sdk.htmlText(t) + '</p>');
  });
  if (fill) body.push('<pre hidden>' + fill + '</pre>');
  var page = { title: 'Bundled', body: body, script: 'asset:viewer', hash: VIEWER_HASH };
  var out = { ok: true, mediaType: 'text/html; charset=utf-8', fileName: 'page.html', assets: assets };
  if (!screens.length) return Object.assign(out, { content: sdk.htmlPage(page) });
  return Object.assign(out, { content: '<p>without the screens</p>', screens: screens, page: page });
};
globalThis.__aicPlugin.renderPart = function (s, req) {
  var part = sdk.htmlPart({ plugin: PLUGIN_ID, label: 'Notes', zoom: false, content: '<p>' + notesOf(s).length + '</p>', data: { instance: req.instance }, script: 'asset:viewer', hash: VIEWER_HASH });
  return { ok: true, part: part, assets: [{ key: 'viewer', bundle: 'ui/viewer.js' }] };
};
`;

/** 고정 스크립트의 sha256(base64). 플러그인의 빌드가 재는 것과 같다. */
export const scriptSha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('base64');

/**
 * 패키지 하나. root 아래의 폴더에 ui/viewer.js 를 쓰고 올린다. viewer 가 null 이면 파일을 쓰지 않는다. hash 는 논리에 적는 sha256 이고 빼면 파일의
 * 것이다. code 는 뒤에 붙이는 논리다(잘못 낸 출력을 시험한다). dir 이 false 면 폴더가 없는 플러그인이다(코드로만 만든 것).
 */
export function bundleFixture(root: string, o: { id?: string; viewer: string | Buffer | null; hash?: string; code?: string; dir?: false }): LoadedPlugin {
  const id = o.id ?? 'aic.fixture-bundle';
  const dir = fs.mkdtempSync(path.join(root, 'plugin-'));
  fs.mkdirSync(path.join(dir, 'ui'));
  if (o.viewer !== null) fs.writeFileSync(path.join(dir, 'ui/viewer.js'), o.viewer);
  const names = `var VIEWER_HASH = ${JSON.stringify(o.hash ?? scriptSha(o.viewer ?? ''))};\nvar PLUGIN_ID = ${JSON.stringify(id)};`;
  return makePlugin({ ...fixture.manifest, id, title: 'Bundled notes' }, [fixture.code, SDK, names, EXTRA, o.code ?? ''].join('\n'), o.dir === false ? undefined : dir);
}
