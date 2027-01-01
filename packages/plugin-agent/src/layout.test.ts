import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkRoutine, flatten, type Step } from '@aic/protocol/routine';
import { makeDeskRoutine, makeLoop, makeRoutine } from '../../../tests/agent-fixture.ts';
import { layout, type Diagram, type Point } from './layout.ts';

const example = makeDeskRoutine('example');
const task = (key: string): Step => ({
  do: 'task', key, role: 'role1', title: key, does: 'Find news', gives: 'News', uses: [],
});
const group = (key: string, ...inside: Step[]): Step => ({ do: 'together', key, title: key, inside });
const branch = (key: string, yes: Step[], no?: Step[]): Step => ({
  do: 'if', key, title: key, when: [{ var: 'flag', is: '=', to: true }], then: yes, else: no,
});

function inspect(steps: Step[], width: number, closed: string[] = []) {
  const graph = layout(steps, width, new Set(closed));
  const { places, wires, height } = graph;
  const inBounds = ({ x, y }: Point) => x >= 0 && x <= width && y >= 0 && y <= height;
  for (const [i, box] of places.entries()) {
    const message = width + 'px ' + box.step.key;
    assert.ok(inBounds(box) && inBounds({ x: box.x + box.width, y: box.y + box.height }), message);
    assert.ok(box.width > 0 && box.height > 0, message);
    for (const b of places.slice(i + 1)) {
      assert.ok(
        box.x >= b.x + b.width || b.x >= box.x + box.width ||
        box.y >= b.y + b.height || b.y >= box.y + box.height,
        message + ' overlaps ' + b.step.key,
      );
    }
    for (const { via } of wires) {
      for (let j = 1; j < via.length; j++) {
        const a = via[j - 1], b = via[j];
        assert.ok(inBounds(a) && inBounds(b) && (a.x === b.x || a.y === b.y), 'orthogonal wire inside board');
        assert.ok(
          Math.max(a.x, b.x) <= box.x || Math.min(a.x, b.x) >= box.x + box.width ||
          Math.max(a.y, b.y) <= box.y || Math.min(a.y, b.y) >= box.y + box.height,
          message + ' crossed by ' + JSON.stringify(via),
        );
      }
    }
  }
  return graph;
}

const byKey = (g: Diagram, key: string) => g.places.find((p) => p.step.key === key)!;

test('the same eleven desks fit wide and narrow layouts with a fork, diamond and return', () => {
  assert.deepEqual(checkRoutine(example, 'ko').errors, []);
  for (const width of [260, 296, 322, 360, 390, 450, 560, 628, 720, 830, 1010, 1030, 1135]) {
    const g = inspect(example.steps, width);
    assert.deepEqual(g.places.filter((p) => p.kind === 'desk').map((p) => p.number), Array.from({ length: 11 }, (_, i) => i + 1));
    assert.equal(byKey(g, 'mismatch').kind, 'diamond');
    assert.equal(byKey(g, 'gather').kind, 'fork');
    assert.ok(g.wires.some((w) => w.arrow && w.back));
    assert.equal(g.labels.filter((l) => l.kind !== 'back').length, 2);
  }
});

test('more steps extend the canvas without shrinking the desks or gaps', () => {
  const list = Array.from({ length: 30 }, (_, i) => task('t' + i));
  for (const width of [300, 840, 1130]) {
    const short = inspect(list.slice(0, 3), width);
    const full = inspect(list, width);
    assert.ok(full.height > short.height * 5);
    assert.equal(full.places.length, 30);
    for (const [i, p] of full.places.entries()) {
      assert.equal(p.width, short.places[0].width);
      assert.equal(p.height, short.places[0].height);
      if (!i) continue;
      const previous = full.places[i - 1];
      if (previous.y === p.y) assert.ok(p.x - previous.x - previous.width >= 60);
      else assert.ok(p.y - previous.y - previous.height >= 78);
    }
  }
});

test('folding a branch preserves numbering and the remaining roles', () => {
  const wide = inspect(example.steps, 1120, ['gather', 'mismatch']);
  assert.deepEqual(wide.places.filter((p) => p.kind === 'desk').map((p) => p.number), [4, 5, 6, 9, 10, 11]);
  assert.deepEqual(inspect(example.steps, 350, ['perCompany']).places.map((p) => p.kind), ['folded']);
});

test('parallel desks align with the next row, and narrow screens feed each desk separately', () => {
  const wide = inspect(example.steps, 1136);
  for (const [a, b] of [['filings', 'dedup'], ['press', 'trace'], ['past', 'numbers']]) {
    assert.equal(byKey(wide, a).x, byKey(wide, b).x);
  }
  const narrow = inspect(example.steps, 359);
  for (const key of ['filings', 'press', 'past']) {
    const desk = byKey(narrow, key);
    assert.ok(narrow.wires.some(({ arrow, via }) => {
      const to = via.at(-1)!;
      return arrow && to.x < desk.x && to.y === desk.y + desk.height / 2;
    }));
  }
});

test('nested groups, loop judges, missing alternatives, early exits and variable steps', () => {
  const d = makeRoutine('nested', 'en');
  const loop = makeLoop(d);
  loop.inside = d.steps;
  const v: Step = { key: 'set', do: 'set', name: 'count', to: 1 };
  const decide: Step = {
    key: 'judge', do: 'if', title: 'Compare', when: { ask: 'Approve?', uses: [], role: 'role2' },
    then: [v, task('confirm')], else: [{ key: 'finish', do: 'end', why: 'No sources' }],
  };
  const deep = [
    branch('outer', [loop, decide], [group('pair', task('a'), task('b'))]),
    branch('if', [task('c')]),
    group('many', ...Array.from({ length: 6 }, (_, i) => task('p' + i))),
    task('last'),
  ];
  for (const width of [260, 310, 390, 540, 720, 1040, 1120]) {
    const g = inspect(deep, width);
    assert.equal(g.places.filter((p) => p.kind === 'judge').length, 2);
    assert.equal(g.places.filter((p) => p.kind === 'bypass').length, 1);
    assert.equal(new Set(g.places.map((p) => p.step.key)).size, flatten(deep).length);
  }
});
