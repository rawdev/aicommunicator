// 설명서(docs/manual.md)가 플러그인과 맞는지 본다. 적힌 조작 예를 위에서부터 차례로 실제로 돌리고, 조작의 이름과 한도가 맞는지 본다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { score } from './load.ts';
import { LIMIT } from './values.ts';

const manual = readFileSync(new URL('../docs/manual.md', import.meta.url), 'utf8');

test('the examples of the manual run one after another', async () => {
  const steps = [...manual.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  assert.equal(steps.length, 7);
  const w = await world('sqlite::memory:', [score]);
  // 끝의 마디줄을 바꾸는 것과 마디를 더하는 것은 설명서대로 한 번에 보낸다
  for (const list of [[steps[0]], [steps[1]], [steps[2]], [steps[3], steps[4]], [steps[5]], [steps[6]]]) {
    const { summary } = ok(await w.apply(w.ai, await w.latest(), list));
    assert.doesNotMatch(summary, /Check:|Left out/, summary);
  }
});

test('the manual names every operation, and no other, and the right limits', () => {
  const known = ((runner.call(score, 'describe', []) as any).operations as { op: string }[]).map((o) => o.op);
  for (const op of known) assert.ok(manual.includes(`\`${op}\``), op);
  for (const [, op] of manual.matchAll(/`((?:score|voice|bars|output|core)\.[a-z.]+)`/g)) assert.ok(known.includes(op) || op === 'core.link.add', op);
  for (const [row, n] of [['Bars', LIMIT.bars], ['Voices', LIMIT.voices], ['Music and lyrics of all bars', LIMIT.total], ['ABC text loaded at once', LIMIT.load], ['A piece with lyrics loaded at once', LIMIT.sung], ['One picture', LIMIT.drawn], ['Saved files in the list', LIMIT.outputs]] as const) assert.ok(manual.includes(`| ${row} | ${n.toLocaleString('en-US')}`), row);
  assert.ok(manual.length <= 50_000);
  assert.doesNotMatch(manual, /[—·]/);
});
