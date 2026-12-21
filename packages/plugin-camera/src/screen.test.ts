// 화면: 묶은 파일(ui/index.html)의 규칙과 언어 사전. 실제 브라우저로 눌러 보는 것은 check/core.check.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { cameraDir } from './load.ts';

type Any = any;
const load = async (name: string): Promise<Any> => import(String(new URL(`../screen/${name}`, import.meta.url)));
const built = await (await load('page.mjs')).buildPage(cameraDir);
const page = fs.readFileSync(path.join(cameraDir, 'ui/index.html'), 'utf8');
const scripts = page.split('<script>').slice(1).map((s) => s.slice(0, s.indexOf('</script>')));
const sources = fs.readdirSync(path.join(cameraDir, 'screen')).filter((x) => /\.(js|html|css|mjs)$/.test(x));
/** 주석을 뺀 소스의 글. CSS 는 블록 주석, 나머지는 줄 주석을 뺀다(JS 의 'image/*' 를 블록 주석의 시작으로 읽지 않게). */
const code = (f: string) => {
  const text = fs.readFileSync(path.join(cameraDir, 'screen', f), 'utf8');
  return f.endsWith('.css') ? text.replace(/\/\*[\s\S]*?\*\//g, '') : text.replace(/(^|\s)\/\/.*/g, '');
};

test('묶은 화면: ui/index.html 은 지금 소스로 만든 것과 같다(소스를 고치면 build.mjs 를 돌린다)', () => {
  assert.equal(page, built, 'node packages/plugin-camera/build.mjs 를 돌린다');
  assert.ok(page.slice(0, 300).includes('MIT License'));
  assert.ok(Buffer.byteLength(page) < 200 * 1024, `${Buffer.byteLength(page)} bytes`);
});

test('스크립트는 하나이고 온전하며, 논리(src/logic.ts)가 들지 않는다', () => {
  assert.equal(scripts.length, 1);
  assert.doesNotThrow(() => new vm.Script(scripts[0]));
  assert.doesNotMatch(scripts[0], /<\/?script|<!--/i);
  assert.doesNotMatch(scripts[0], /__aicPlugin/);
});

test('화면은 바깥과 이야기하지 않는다: 바깥 주소, fetch, 저장소, eval, 내려받기, 대화 창이 없다', () => {
  const outside = [...new Set(page.match(/\b(https?|wss?):\/\/[^\s"'`)]+/g))].filter((u) => !u.startsWith('http://www.w3.org/'));
  assert.deepEqual(outside, []);
  assert.doesNotMatch(scripts[0], /\beval\s*\(|\bfetch\s*\(|localStorage|sessionStorage|XMLHttpRequest|new Worker|WebSocket|window\.open|\.href\s*=|\balert\(|\bconfirm\(|download=/);
  // 사진은 호스트가 고르는 창을 연다(pickFile). 화면이 파일 칸을 직접 만들지 않는다
  assert.doesNotMatch(scripts[0], /type:\s*["']file["']|input\[type=file\]/);
  assert.match(scripts[0], /pickFile/);
  assert.match(scripts[0], /image\/\*/);
});

test('화면 글: 영어 원문과 한국어 사전의 열쇠가 서로 맞고, 줄표와 가운뎃점이 없다', async () => {
  const { KO } = await load('lang.js');
  const used = new Set<string>();
  for (const f of sources.filter((x) => x.endsWith('.js'))) {
    for (const m of code(f).matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) used.add(m[1].replace(/\\'/g, "'"));
  }
  const keys = new Set(Object.keys(KO));
  assert.deepEqual([...used].filter((k) => !keys.has(k)), [], '사전에 없는 글');
  assert.deepEqual([...keys].filter((k) => !used.has(k)), [], '쓰이지 않는 사전 글');
  for (const [en, ko] of Object.entries(KO) as [string, string][]) {
    assert.doesNotMatch(`${en} ${ko}`, /[—·]/, en);
    // 자리 표시({n} 같은 것)는 두 글에 같게 있다
    assert.deepEqual((ko.match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), en);
  }
  for (const f of sources) assert.doesNotMatch(code(f), /[—·]/, f);
});
