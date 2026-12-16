import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '@aic/protocol';
import { DEFAULT_LIMITS, makePlugin, PluginRunner, PluginCallError, type Manifest } from './runner.ts';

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

test('기본 한도는 호출마다 10초, 메모리 256MB, 돌려주는 값 8MB 다(rawdev 2026-12-16). 한도를 주지 않은 호출은 덩어리 하나를 200MB 까지 잡는다', () => {
  assert.deepEqual(DEFAULT_LIMITS, { timeoutMs: 10_000, memoryBytes: 256 * 1024 * 1024, maxResultBytes: 8 * 1024 * 1024 });
  const block = sample(`return new Uint8Array(${200 * 1024 * 1024}).length;`);
  assert.equal(runner.call(block, 'describe', []), 200 * 1024 * 1024);
  // 앞의 한도 128MB 에서는 같은 덩어리를 잡지 못한다
  assert.throws(
    () => runner.call(block, 'describe', [], { ...DEFAULT_LIMITS, memoryBytes: 128 * 1024 * 1024 }),
    (e) => e instanceof PluginCallError && e.code === 'RESOURCE_LIMIT' && /out of memory/i.test(e.message),
  );
});

test('객체 키의 순서와 소수 계산이 실행마다 같다', () => {
  const p = sample('var o = {}; o.b = 0.1 + 0.2; o.a = 1 / 3; o[2] = Math.sqrt(2); o[1] = Math.sin(1); return o;');
  const a = JSON.stringify(runner.call(p, 'describe', []));
  const b = JSON.stringify(runner.call(p, 'describe', []));
  assert.equal(a, b);
  assert.equal(a, '{"1":0.8414709848078965,"2":1.4142135623730951,"b":0.30000000000000004,"a":0.3333333333333333}');
});

// callEach 를 보는 플러그인. content.n 만큼 돌고, forever 면 끝나지 않고, size 만큼 긴 글을 돌려주고, fail 이면 던진다
const refs = makePlugin(
  manifest,
  `globalThis.__aicPlugin = {
    extractRefs(r) {
      var c = r.content || {}, x = 0;
      for (var i = 0; i < (c.n || 0); i++) x = (x + i) % 7;
      if (c.forever) for (;;) {}
      if (c.fail) throw new Error('bad record ' + r.id);
      globalThis.seen = (globalThis.seen || 0) + 1;
      return c.size ? 'x'.repeat(c.size) : [{ from: r.id, to: c.to || 'none', kind: 'k' + x }];
    },
  };`,
);
const rec = (id: string, content: Record<string, unknown> = {}) => ({ id, type: 'node', owner: 'p1', content });

test('callEach 는 입력마다 call 과 같은 결과를 같은 차례로 돌려주고, 입력이 없으면 실행 문맥을 만들지 않는다', () => {
  const recs = [rec('a', { to: 'b' }), rec('b', { to: 'c', n: 10 }), rec('c'), rec('d', { to: 'a', n: 3 })];
  const each = runner.callEach(refs, 'extractRefs', recs.map((r): [typeof r] => [r]));
  assert.deepEqual(
    each,
    recs.map((r) => runner.call(refs, 'extractRefs', [r])),
  );
  assert.deepEqual(each[1], [{ from: 'b', to: 'c', kind: 'k3' }]);
  // 실행 문맥이 하나라 모듈 전역 변수가 입력 사이에 남는다. 그래서 호출 사이의 상태에 기대지 않는 함수에만 쓴다
  const counted = makePlugin(manifest, `globalThis.__aicPlugin = { describe() { globalThis.n = (globalThis.n || 0) + 1; return { n: globalThis.n }; } };`);
  assert.deepEqual(runner.callEach(counted, 'describe', [[], [], []]), [{ n: 1 }, { n: 2 }, { n: 3 }]);
  // 입력이 없으면 코드를 올리지 않는다. 올리면 던지는 코드도 빈 목록을 돌려준다
  const broken = makePlugin(manifest, `throw new Error('loaded');`);
  assert.deepEqual(runner.callEach(broken, 'extractRefs', []), []);
  assert.throws(() => runner.callEach(broken, 'extractRefs', [[rec('a')]]), (e) => e instanceof PluginCallError && e.code === 'PLUGIN_FAILURE' && /loaded/.test(e.message));
});

test('callEach 에서 입력 하나가 실패하면 call 이 던졌을 오류를 그대로 던진다', () => {
  const bad = rec('x', { fail: true });
  const fromCall = (() => {
    try {
      runner.call(refs, 'extractRefs', [bad]);
    } catch (e) {
      return e as PluginCallError;
    }
    return assert.fail('call did not throw');
  })();
  assert.ok(fromCall instanceof PluginCallError);
  assert.throws(
    () => runner.callEach(refs, 'extractRefs', [[rec('a')], [bad], [rec('c')]]),
    (e) => e instanceof PluginCallError && e.code === fromCall.code && e.message === fromCall.message && /bad record x/.test(e.message),
  );
});

test('callEach 의 시간 한도는 입력마다 새로 건다. 앞 입력들의 시간을 합하면 한도를 넘어도 통과하고, 끝나지 않는 입력은 RESOURCE_LIMIT 다', () => {
  // 한 입력이 한도의 10분의 1쯤 걸리게 도는 횟수를 이 컴퓨터에서 잰다(플러그인 안에는 시각이 없다)
  const timeoutMs = 300;
  const probe = 2_000_000;
  const started = Date.now();
  runner.call(refs, 'extractRefs', [rec('p', { n: probe })]);
  const perLoop = Math.max(1, Date.now() - started) / probe;
  const n = Math.max(1000, Math.floor(timeoutMs / 10 / perLoop));
  const limits = { timeoutMs, memoryBytes: 64 * 1024 * 1024, maxResultBytes: 8 * 1024 * 1024 };
  const slow = Array.from({ length: 40 }, (_, i): [ReturnType<typeof rec>] => [rec(`s${i}`, { n })]);
  const t0 = Date.now();
  assert.equal(runner.callEach(refs, 'extractRefs', slow, limits).length, 40);
  const took = Date.now() - t0;
  assert.ok(took > timeoutMs, `마흔 입력을 합한 시간(${took}ms)이 한도(${timeoutMs}ms)를 넘어야 입력마다 한도를 새로 건 것이 보인다`);
  assert.throws(
    () => runner.callEach(refs, 'extractRefs', [...slow, [rec('loop', { forever: true })], [rec('after')]], limits),
    (e) => e instanceof PluginCallError && e.code === 'RESOURCE_LIMIT' && /interrupted/i.test(e.message),
  );
});

test('callEach 의 돌려주는 값 크기는 입력마다 본다. 합이 한도를 넘어도 하나하나가 한도 안이면 통과한다', () => {
  const limits = { timeoutMs: 2000, memoryBytes: 64 * 1024 * 1024, maxResultBytes: 1000 };
  const small = Array.from({ length: 5 }, (_, i): [ReturnType<typeof rec>] => [rec(`m${i}`, { size: 900 })]);
  assert.deepEqual(
    runner.callEach(refs, 'extractRefs', small, limits).map((r) => (r as unknown as string).length),
    [900, 900, 900, 900, 900],
  );
  assert.throws(
    () => runner.callEach(refs, 'extractRefs', [...small, [rec('big', { size: 5000 })]], limits),
    (e) => e instanceof PluginCallError && e.code === 'RESOURCE_LIMIT' && /too large/.test(e.message),
  );
});

test('기본 스토리 플러그인을 패키지로 읽어 돌리고, digest 를 확인한다', () => {
  const story = runner.load(storyDir);
  assert.equal(story.manifest.id, 'aic.story');
  assert.equal(story.digest.length, 64);
  const d = runner.call(story, 'describe', []);
  assert.equal(d.operations.length, 35);
  assert.equal(canonicalJson(d), canonicalJson(runner.call(story, 'describe', [])));
});
