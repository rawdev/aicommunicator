// 혼자 열리는 HTML 파일(html-page.js)에 넣을 고정 스크립트를 빌드 때 만든다. 플러그인의 build.mjs 와 시험이 node 에서 쓴다.
// 논리는 hash 함수가 없는 QuickJS 에서 돌아 CSP 에 적을 sha256 을 잴 수 없다. 그래서 build.mjs 가 여기서 스크립트와 그 sha256 을 만들어
// 플러그인의 소스 파일 하나(예: src/viewer-source.js)에 적고, 논리는 그 파일을 묶어 htmlPart 에 넘긴다.
// 스크립트는 여러 파일의 "이름:begin" 과 "이름:end" 표시 사이 글을 차례로 이어 즉시 실행 함수 하나로 감싼 것이다. 그 안의 이름은 밖에 새지
// 않으므로 한 쪽에 여러 플러그인의 스크립트가 들어도 부딪치지 않는다. 시각을 넣지 않아 같은 원본이면 같은 글이다.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const filePath = (file) => (file instanceof URL || String(file).startsWith('file:') ? fileURLToPath(file) : String(file));

/** 파일의 "// 이름:begin" 줄부터 "// 이름:end" 앞까지. 줄 끝은 \n 으로 바꾼다. 표시는 한 번씩만 있어야 한다. */
function htmlRegion(file, name) {
  const at = filePath(file);
  const text = fs.readFileSync(at, 'utf8').replace(/\r\n/g, '\n');
  const begin = `// ${name}:begin`;
  const end = `// ${name}:end`;
  const a = text.indexOf(begin);
  const b = text.indexOf(end);
  if (a < 0 || b < a) throw new Error(`${at} 에 ${name}:begin 과 ${name}:end 표시가 없다`);
  if (text.indexOf(begin, a + 1) >= 0 || text.indexOf(end, b + 1) >= 0) throw new Error(`${at} 에 ${name} 표시가 두 번 있다`);
  return text.slice(a, b);
}

/** 고정 스크립트의 글. 표시 사이 글을 차례로 잇고 마지막에 start(예: "htmlViewParts(document, window, 'aic.x', xStart);")를 둔다. */
function htmlScript(regions, start) {
  return `\n(function () {\n'use strict';\n${regions.join('')}${start}\n})();\n`;
}

/**
 * spec: { parts: [{ file, region }], start }. file 은 경로나 file: URL 이다.
 * 돌려주는 것: { script, hash, source }. hash 는 script 의 UTF-8 바이트의 sha256(base64), source 는 플러그인의 소스 파일에 적을 글이다
 * (HTML_SCRIPT 와 HTML_SCRIPT_SHA256 을 내보낸다). 스크립트에 </script, <script, <!-- 가 있으면 HTML 의 읽기를 바꾸므로 거절한다.
 */
function makeHtmlScript(spec) {
  const parts = spec.parts.map((p) => ({ name: path.basename(filePath(p.file)), region: p.region, text: htmlRegion(p.file, p.region) }));
  const script = htmlScript(parts.map((p) => p.text), spec.start);
  const bad = script.match(/<\/script|<script|<!--/i);
  if (bad) throw new Error(`고정 스크립트에 ${bad[0]} 가 있다. HTML 안에서 스크립트를 끝내거나 읽기를 바꾼다`);
  const hash = createHash('sha256').update(script, 'utf8').digest('base64');
  const source = `${[
    '// build.mjs 가 @aic/plugin-sdk/html-script 로 만든 파일이다. 손으로 고치지 않는다. 원본을 고친 뒤 build.mjs 를 다시 돌린다.',
    `// HTML 파일의 고정 스크립트와 CSP 의 script-src 에 적을 그 sha256(base64)이다. 원본: ${parts.map((p) => `${p.name} 의 ${p.region}`).join(', ')}`,
    '',
    `export const HTML_SCRIPT = ${JSON.stringify(script)};`,
    `export const HTML_SCRIPT_SHA256 = '${hash}';`,
  ].join('\n')}\n`;
  return { script, hash, source };
}

/** makeHtmlScript 의 source 를 out 에 쓴다. 이미 같으면 쓰지 않는다. 썼으면 true 다. */
function writeHtmlScript(out, spec) {
  const at = filePath(out);
  const { source } = makeHtmlScript(spec);
  if (fs.existsSync(at) && fs.readFileSync(at, 'utf8') === source) return false;
  fs.writeFileSync(at, source);
  return true;
}

export { htmlRegion, htmlScript, makeHtmlScript, writeHtmlScript };
