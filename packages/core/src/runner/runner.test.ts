import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '@aic/protocol';
import { makePlugin, PluginRunner, PluginCallError, type Manifest } from './runner.ts';

const manifest: Manifest = { id: 'test', version: '0', dataVersion: 1, logic: 'x' };
const storyDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../plugin-story');
const runner = await PluginRunner.create();

const sample = (body: string) => makePlugin(manifest, `globalThis.__aicPlugin = { describe() { ${body} } };`);

test('호출마다 새 문맥이라 모듈 전역 변수의 상태가 넘어가지 않는다', () => {
  const p = sample('globalThis.n = (globalThis.n || 0) + 1; return { n: globalThis.n };');
  assert.deepEqual(runner.call(p, 'describe', []), { n: 1 });
  assert.deepEqual(runner.call(p, 'describe', []), { n: 1 });
});

test('시각과 난수를 쓰려는 플러그인은 실패한다', () => {
  for (const body of ['return new Date().getTime();', 'return Date.now();', 'return Math.random();']) {
    assert.throws(
      () => runner.call(sample(body), 'describe', []),
      (e) => e instanceof PluginCallError && e.code === 'PLUGIN_FAILURE',
      body,
    );
  }
  assert.throws(() => runner.call(sample('return fetch("http://x");'), 'describe', []), PluginCallError);
  assert.throws(() => runner.call(sample('return require("fs");'), 'describe', []), PluginCallError);
});

test('시간과 메모리와 반환 크기에 한도가 있다', () => {
  const limits = { timeoutMs: 100, memoryBytes: 8 * 1024 * 1024, maxResultBytes: 1000 };
  const expectLimit = (body: string) =>
    assert.throws(
      () => runner.call(sample(body), 'describe', [], limits),
      (e) => e instanceof PluginCallError && e.code === 'RESOURCE_LIMIT',
      body,
    );
  expectLimit('for (;;) {}');
  expectLimit('var a = []; for (;;) a.push(new Array(1000).fill(1));');
  expectLimit('return "x".repeat(5000);');
});

test('객체 키의 순서와 소수 계산이 실행마다 같다', () => {
  const p = sample('var o = {}; o.b = 0.1 + 0.2; o.a = 1 / 3; o[2] = Math.sqrt(2); o[1] = Math.sin(1); return o;');
  const a = JSON.stringify(runner.call(p, 'describe', []));
  const b = JSON.stringify(runner.call(p, 'describe', []));
  assert.equal(a, b);
  assert.equal(a, '{"1":0.8414709848078965,"2":1.4142135623730951,"b":0.30000000000000004,"a":0.3333333333333333}');
});

test('기본 스토리 플러그인을 패키지로 읽어 돌리고, digest 를 확인한다', () => {
  const story = runner.load(storyDir);
  assert.equal(story.manifest.id, 'aic.story');
  assert.equal(story.digest.length, 64);
  const d = runner.call(story, 'describe', []);
  assert.equal(d.operations.length, 32);
  assert.equal(canonicalJson(d), canonicalJson(runner.call(story, 'describe', [])));
});
