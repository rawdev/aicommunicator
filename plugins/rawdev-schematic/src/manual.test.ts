// 설명서(docs/manual.md)가 플러그인과 맞는지 본다. 적힌 조작 예를 위에서부터 차례로 실제로 돌리고, 조작의 이름이 모두 나오는지 본다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ok } from '../../../tests/conformance/helpers.ts';
import { LDO } from './samples.ts';
import { call, circuitOf, read, send, start } from './tools.ts';

const manual = readFileSync(new URL('../docs/manual.md', import.meta.url), 'utf8');

test('the examples of the manual run one after another', async () => {
  const steps = [...manual.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  assert.equal(steps.length, 5);
  // 첫 예는 시험과 화면 확인이 쓰는 보기 회로와 같다
  assert.deepEqual(steps[0], LDO);
  const w = await start([steps[0]]);
  for (const step of steps.slice(1)) {
    const { summary } = ok(await send(w, [step]));
    assert.doesNotMatch(summary, /New to look at/, summary);
  }
  assert.doesNotMatch((await read(w)).text, /To look at/);
  const c = await circuitOf(w);
  const c3 = Object.values(c.parts).find((p) => p.ref === 'C3')!;
  assert.deepEqual([c3.beside, c3.at], ['U1.2', undefined], 'part.move beside keeps C3 beside U1.VOUT');
});

test('the manual names every operation and every notice, and nothing else', () => {
  const known = (call('describe', []).operations as { op: string }[]).map((o) => o.op);
  for (const op of known) assert.ok(manual.includes(`\`${op}\``), op);
  for (const [, op] of manual.matchAll(/`([a-z]+\.(?:draw|add|set|remove|rename|move|connect|disconnect|merge))`/g)) assert.ok(known.includes(op), op);
  for (const notice of ['is not connected to anything', 'has only one pin', 'joins different supplies', 'which shorts it', 'so it does nothing', 'There is no ground net', 'so the drawing places']) assert.ok(manual.includes(notice), notice);
  assert.ok(manual.length <= 50_000);
  assert.doesNotMatch(manual, /[—·ㄱ-힣]/);
});
