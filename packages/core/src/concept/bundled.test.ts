// HTML 출력에 넣는 패키지의 고정 파일의 순수한 검사와 글 만들기(bundled.ts, rawdev 2026-12-15). 파일 읽기와 저장 전체는
// tests/e2e/output-bundle.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { htmlPage, htmlPart } from '@aic/plugin-sdk/html-page';
import { AicError } from '../engine/engine.ts';
import { bundledScript, isBundlePath, placeBundles, withBundledScript, type BundledScript } from './bundled.ts';
import { scriptHash } from './compose.ts';

const none = new Set<string>();
const script = (text: string, name = 'ui/viewer.js of aic.x'): BundledScript => bundledScript(name, Buffer.from(text, 'utf8'), none);
const refused = (fn: () => unknown, text: RegExp) =>
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof AicError, String(e));
    assert.equal(e.code, 'PLUGIN_FAILURE', e.message);
    assert.match(e.message, text);
    assert.match(e.message, /Nothing was saved$/);
    return true;
  });

test('isBundlePath: ui/ 바로 아래의 .js 파일 하나만 받는다', () => {
  for (const p of ['ui/viewer.js', 'ui/a-b_c.min.js']) assert.equal(isBundlePath(p), true, p);
  for (const p of ['ui/index.html', 'ui/viewer.mjs', 'ui/lib/viewer.js', 'dist/logic.js', 'viewer.js', '../ui/viewer.js', 'ui/../dist/logic.js', 'ui\\viewer.js', '/ui/viewer.js', 'ui/', '', null, 3]) assert.equal(isBundlePath(p), false, String(p));
});

test('bundledScript: 글과 sha256 을 돌려준다. UTF-8 이 아니거나, 스크립트 요소를 끝내거나 여는 글, CR, NUL, 같은 출력의 파일 키가 있으면 거절한다', () => {
  const text = "const s = '한글 $& $1 asset:viewer'; // < script\n";
  assert.deepEqual(script(text), { name: 'ui/viewer.js of aic.x', text, hash: scriptHash(text) });
  // 파일 앞의 BOM 을 떼지 않는다. 떼면 파일의 sha256 과 달라진다
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a()')]);
  assert.equal(Buffer.from(bundledScript('n', bom, none).text, 'utf8').equals(bom), true);
  refused(() => bundledScript('n', Buffer.from([0x61, 0xff, 0x62]), none), /^n is not UTF-8 text/);
  for (const bad of ['"</script>"', '"</SCRIPT"', "'<script'", '"<!-- "']) {
    refused(() => script(bad), /which would end its script element or open another/);
    // SDK 의 htmlPage 도 같은 글을 거절한다. 둘의 규칙이 어긋나면 여기서 안다
    assert.throws(() => htmlPage({ title: 't', body: [], script: bad, hash: scriptHash(bad) }), /script must not contain/, bad);
  }
  refused(() => script('a()\r\nb()'), /has a CR line ending or a NUL character.*LF line endings/);
  refused(() => script('a("\u0000")'), /has a CR line ending or a NUL character/);
  refused(() => bundledScript('n', Buffer.from('x = "asset:f1"'), new Set(['f1'])), /^n contains asset:f1, a file key of this output/);
  assert.equal(bundledScript('n', Buffer.from('x = "asset:f10"'), new Set(['f1'])).text, 'x = "asset:f10"', '키는 끝까지 읽어 견준다');
});

test('placeBundles: htmlPage 가 낸 <script>asset:키</script> 만 파일의 글로 바꾼다. 작업의 글에 든 asset:viewer 와 파일의 $& 는 그대로다', () => {
  const s = script("go('$&', '$1', '$`', \"$'\", '$$');\n");
  const page = (body: string[]) => htmlPage({ title: 'asset:viewer', body, script: 'asset:viewer', hash: s.hash });
  const html = page(['<p>asset:viewer and $& stay</p>']);
  const out = placeBundles(html, new Map([['viewer', s]]));
  assert.equal(out, html.split('<script>asset:viewer</script>').join(`<script>${s.text}</script>`));
  assert.ok(out.includes('<p>asset:viewer and $& stay</p>') && out.includes('<title>asset:viewer</title>'));
  // 파일을 처음부터 넣어 엮은 쪽과 같은 글이다
  assert.equal(out, htmlPage({ title: 'asset:viewer', body: ['<p>asset:viewer and $& stay</p>'], script: s.text, hash: s.hash }));
});

test('placeBundles: 부분의 스크립트가 asset:키 인 쪽(지침서 3.11절의 예). 같은 플러그인의 부분이 둘이어도 자리는 하나다', () => {
  const s = script('start();');
  const part = (label: string) => htmlPart({ plugin: 'aic.x', label, content: '<p>asset:viewer</p>', data: { text: '<script>asset:viewer</script>' }, script: 'asset:viewer', hash: s.hash });
  for (const body of [[part('a')], [part('a'), '<p>between</p>', part('b')]]) {
    const html = htmlPage({ title: 't', body });
    assert.equal(placeBundles(html, new Map([['viewer', s]])), html.replace('<script>asset:viewer</script>', '<script>start();</script>'));
  }
});

test('placeBundles: 여러 파일을 저마다의 자리에 넣는다', () => {
  const a = script('a();');
  const b = script('b();', 'ui/b.js of aic.x');
  const html = `<meta http-equiv='Content-Security-Policy' content="script-src 'sha256-${a.hash}' 'sha256-${b.hash}'"><script>asset:b</script><i></i><script>asset:a</script>`;
  assert.equal(placeBundles(html, new Map([['a', a], ['b', b]])), html.replace('asset:a', 'a();').replace('asset:b', 'b();'));
});

test('placeBundles 의 거절: 자리가 없거나 두 번이거나, CSP meta 가 없거나, CSP 가 그 sha256 을 허락하지 않는다', () => {
  const s = script('a();');
  const place = (html: string) => () => placeBundles(html, new Map([['viewer', s]]));
  const meta = `<meta http-equiv="Content-Security-Policy" content="script-src 'sha256-${s.hash}'">`;
  const tag = '<script>asset:viewer</script>';
  assert.equal(place(meta + tag)(), `${meta}<script>a();</script>`);
  refused(place(meta), /has no <script>asset:viewer<\/script> for it/);
  refused(place(`${meta}<p>asset:viewer</p><script>asset:viewer;</script><script type="module">asset:viewer</script>`), /has no <script>asset:viewer<\/script> for it/);
  refused(place(meta + tag + tag), /more than once/);
  refused(place(tag), /no Content-Security-Policy meta/);
  refused(place(`<meta name="viewport" content="x">${tag}<p>'sha256-${s.hash}'</p>`), /no Content-Security-Policy meta/);
  const other = scriptHash('other');
  refused(place(`<meta http-equiv="Content-Security-Policy" content="script-src 'sha256-${other}'">${tag}`), /^The sha256 of ui\/viewer\.js of aic\.x is not in the Content-Security-Policy of the output\. .*different builds.*Build the plugin again/);
  // 정책이 둘이면 브라우저는 둘 다 지킨다
  refused(place(`${meta}<meta http-equiv="Content-Security-Policy" content="script-src 'none'">${tag}`), /different builds/);
});

test('withBundledScript: 쪽과 부분의 script 가 asset:키 이면 바꾸고, script 가 그것이 아니거나 hash 가 다르면 거절한다', () => {
  const s = script('a("$&");');
  const scripts = new Map([['viewer', s]]);
  const part = { plugin: 'aic.x', markup: '<p>asset:viewer</p>', script: 'asset:viewer', hash: s.hash };
  assert.deepEqual(withBundledScript(part, scripts, 'The part'), { ...part, script: 'a("$&");' });
  assert.equal(part.script, 'asset:viewer', '받은 것을 고치지 않는다');
  assert.equal(withBundledScript(part, new Map(), 'The part'), part, '밝힌 파일이 없으면 그대로다');
  assert.equal(withBundledScript(undefined, scripts, 'The part'), undefined, '모양이 틀린 것은 compose.ts 가 거절한다');
  refused(() => withBundledScript({ ...part, script: 'asset:other' }, scripts, 'The page'), /^The page names ui\/viewer\.js of aic\.x as asset viewer, but its script is not asset:viewer/);
  refused(() => withBundledScript({ ...part, script: undefined }, scripts, 'The page'), /its script is not asset:viewer/);
  refused(() => withBundledScript({ ...part, hash: scriptHash('old') }, scripts, 'The page'), /^The sha256 of ui\/viewer\.js of aic\.x is not the hash of the page\. .*different builds/);
  refused(() => withBundledScript(part, new Map([['viewer', s], ['two', s]]), 'The page'), /as asset two, but its script is not asset:two/);
});
