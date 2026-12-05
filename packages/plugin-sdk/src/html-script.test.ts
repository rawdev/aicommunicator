// 고정 스크립트를 빌드 때 만드는 도구(html-script.js)의 시험. 표시 사이 글 자르기, 잇기, sha256, 바뀐 때만 쓰기를 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { htmlRegion, htmlScript, makeHtmlScript, writeHtmlScript } from './html-script.js';

function folder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-html-script-'));
  const put = (name: string, text: string) => {
    const at = path.join(dir, name);
    fs.writeFileSync(at, text);
    return at;
  };
  return { dir, put, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('htmlRegion: begin 줄부터 end 앞까지 자르고 줄 끝을 \\n 으로 바꾼다. 표시가 없거나 두 번이면 거절한다', () => {
  const f = folder();
  try {
    const a = f.put('a.js', 'import x;\r\n// one:begin\r\nconst a = 1;\r\n// one:end\r\nexport { a };\r\n');
    assert.equal(htmlRegion(a, 'one'), '// one:begin\nconst a = 1;\n');
    assert.equal(htmlRegion(pathToFileURL(a), 'one'), '// one:begin\nconst a = 1;\n', 'file: URL');
    assert.equal(htmlRegion(pathToFileURL(a).href, 'one'), '// one:begin\nconst a = 1;\n', 'file: 주소 글');
    assert.throws(() => htmlRegion(a, 'two'), /two:begin 과 two:end 표시가 없다/);
    assert.throws(() => htmlRegion(f.put('b.js', '// one:end\n// one:begin\n'), 'one'), /표시가 없다/);
    assert.throws(() => htmlRegion(f.put('c.js', '// one:begin\n// one:begin\n// one:end\n'), 'one'), /one 표시가 두 번 있다/);
    assert.throws(() => htmlRegion(f.put('d.js', '// one:begin\n// one:end\n// one:end\n'), 'one'), /두 번/);
  } finally {
    f.done();
  }
});

test('makeHtmlScript: 표시 사이 글을 차례로 이어 즉시 실행 함수로 감싸고, sha256 과 소스 파일의 글을 돌려준다. 같은 원본이면 같은 글이다', async () => {
  const f = folder();
  try {
    const a = f.put('first.js', 'x\n// one:begin\nfunction one() { return 1; }\n// one:end\ny\n');
    const b = f.put('second.js', '// two:begin\nfunction two() { return one() + 1; }\n// two:end\n');
    const spec = { parts: [{ file: a, region: 'one' }, { file: b, region: 'two' }], start: 'globalThis.result = two();' };
    const made = makeHtmlScript(spec);
    assert.equal(made.script, "\n(function () {\n'use strict';\n// one:begin\nfunction one() { return 1; }\n// two:begin\nfunction two() { return one() + 1; }\nglobalThis.result = two();\n})();\n");
    assert.equal(made.script, htmlScript([htmlRegion(a, 'one'), htmlRegion(b, 'two')], spec.start));
    assert.equal(made.hash, createHash('sha256').update(made.script, 'utf8').digest('base64'));
    // 소스 파일에는 경로 없이 파일 이름만 적는다
    assert.equal(made.source.split('\n')[1], '// HTML 파일의 고정 스크립트와 CSP 의 script-src 에 적을 그 sha256(base64)이다. 원본: first.js 의 one, second.js 의 two');
    assert.ok(!made.source.includes(f.dir));
    assert.deepEqual(makeHtmlScript(spec), made);
    // 소스 파일은 모듈로 읽어 같은 값을 낸다
    const out = f.put('made.mjs', made.source);
    const m = await import(pathToFileURL(out).href);
    assert.deepEqual([m.HTML_SCRIPT, m.HTML_SCRIPT_SHA256], [made.script, made.hash]);
    // 스크립트는 돌고, 즉시 실행 함수 안의 이름(one, two)은 밖으로 새지 않는다
    const g: Record<string, unknown> = {};
    vm.runInNewContext(made.script, g);
    assert.deepEqual(Object.keys(g), ['result']);
    assert.equal(g.result, 2);
  } finally {
    f.done();
  }
});

test('makeHtmlScript: HTML 안에서 스크립트를 끝내거나 읽기를 바꾸는 글(</script, <script, <!--)이 있으면 거절한다', () => {
  const f = folder();
  try {
    for (const bad of ["const s = '</script>';", "const s = '</SCRIPT >';", "const s = '<script>';", "const s = '<!-- x';"]) {
      const at = f.put('bad.js', `// one:begin\n${bad}\n// one:end\n`);
      assert.throws(() => makeHtmlScript({ parts: [{ file: at, region: 'one' }], start: '' }), /고정 스크립트에 .* 가 있다/, bad);
    }
    const ok = f.put('ok.js', '// one:begin\nconst a = 1;\n// one:end\n');
    assert.throws(() => makeHtmlScript({ parts: [{ file: ok, region: 'one' }], start: "document.write('</script>');" }), /고정 스크립트에/);
  } finally {
    f.done();
  }
});

test('writeHtmlScript: 처음과 원본이 바뀐 때만 쓰고, 같으면 파일을 건드리지 않는다', () => {
  const f = folder();
  try {
    const src = f.put('src.js', '// one:begin\nconst a = 1;\n// one:end\n');
    const out = path.join(f.dir, 'out.js');
    const spec = { parts: [{ file: src, region: 'one' }], start: 'void a;' };
    assert.equal(writeHtmlScript(out, spec), true);
    assert.equal(fs.readFileSync(out, 'utf8'), makeHtmlScript(spec).source);
    const old = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(out, old, old);
    assert.equal(writeHtmlScript(pathToFileURL(out), spec), false);
    assert.equal(fs.statSync(out).mtimeMs, old.getTime(), '같으면 쓰지 않는다');
    fs.writeFileSync(src, '// one:begin\nconst a = 2;\n// one:end\n');
    assert.equal(writeHtmlScript(out, spec), true);
    assert.match(fs.readFileSync(out, 'utf8'), /const a = 2;/);
    // 거절하는 원본이면 쓰지 않는다
    fs.writeFileSync(src, "// one:begin\nconst a = '<!--';\n// one:end\n");
    const before = fs.readFileSync(out, 'utf8');
    assert.throws(() => writeHtmlScript(out, spec), /고정 스크립트에/);
    assert.equal(fs.readFileSync(out, 'utf8'), before);
  } finally {
    f.done();
  }
});
