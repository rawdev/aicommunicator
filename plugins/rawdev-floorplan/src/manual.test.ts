// 설명서(docs/manual.md)가 플러그인과 맞는지 본다. 적힌 조작 예를 위에서부터 차례로 실제로 돌리고, 조작의 이름이 모두 나오는지 본다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { call, planOf, read, send, start } from './tools.ts';
import { ok } from '../../../tests/conformance/helpers.ts';

const manual = readFileSync(new URL('../docs/manual.md', import.meta.url), 'utf8');

test('the examples of the manual run one after another', async () => {
  const steps = [...manual.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  assert.equal(steps.length, 7);
  const w = await start([steps[0]]);
  // 설명서의 벽 id 는 거실과 주방 사이의 벽 없는 선이다
  assert.equal((await planOf(w)).walls[steps[2].input.wall].kind, 'open');
  // 벽과 문이 이어지는 둘은 설명서대로 한 번에 보낸다. 벽만 있는 동안의 알림은 설명서에 적혀 있다
  for (const list of [[steps[1]], [steps[2], steps[3]], [steps[4]], [steps[5], steps[6]]]) {
    const { summary } = ok(await send(w, list));
    if (list.length === 1) assert.doesNotMatch(summary, /New to look at/, summary); else assert.match(summary, /There is no way into r/);
  }
  assert.doesNotMatch((await read(w)).text, /To look at/);
});

test('the manual names every operation, and no other', () => {
  const known = (call('describe', []).operations as { op: string }[]).map((o) => o.op);
  for (const op of known) assert.ok(manual.includes(`\`${op}\``), op);
  const others = ['model.add', 'prop.add', 'model.set', 'core.link.add'];
  for (const [, op] of manual.matchAll(/`([a-z.]+\.(?:add|set|move|merge|remove|draw))`/g)) assert.ok(known.includes(op) || others.includes(op), op);
  assert.ok(manual.length <= 50_000);
  assert.doesNotMatch(manual, /[—·]/);
});
