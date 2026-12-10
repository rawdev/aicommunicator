// 032 18절 1번과 2번. AI 가 다른 참여자의 아직 공통에 들지 않은 변경의 내용을 읽고, scope 에 id 하나와 id 목록을 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, type PendingChange } from '@aic/protocol';
import { OTHERS_CONTENT_MAX } from '../../packages/core/src/index.ts';
import { ok, sample, world, type World } from './helpers.ts';

/** 그 장면의 첫 글 줄. sample 은 AI 가 만들었으므로 AI 의 상태에서 찾는다. */
const lineOf = (w: World, scene: string) =>
  w.tx(async (t) => [...(await w.engine.history.view(t, w.ai.participant)).values()].find((r) => r.type === 'line' && (r.content as { parent: string }).parent === scene)!);

/** read_concept 글에서 다른 참여자의 변경 칸만. */
// 칸은 빈 줄에서 끝난다. 빈 칸(알림 등)은 싣지 않으므로 다음 칸의 머리로 끝을 찾지 않는다(2026-12-10)
const othersSection = (text: string) => {
  const from = text.indexOf('Changes by other participants not yet in the shared history');
  return text.slice(from, text.indexOf('\n\n', from)).split('\n').filter(Boolean);
};

const changeOf = (pending: PendingChange[], revision: string, record: string) => pending.find((p) => p.revision === revision)!.changes.find((c) => c.record === record)!;

test('다른 참여자의 변경마다 바뀐 record 의 내용이 그 revision 줄 아래에 붙는다. 더하고 고친 것은 바뀐 뒤, 지운 것은 지우기 전이다', async () => {
  const w = await world();
  const s = await sample(w);
  const line = await lineOf(w, s.$장면1);
  const h1 = ok(
    await w.apply(w.human, s.rev, [
      { op: 'line.update', input: { line: line.id, text: '영희가 눈을 맞으며 도착한다' } },
      { op: 'node.add', as: '$역', input: { name: '역', kind: '장소' } },
    ]),
  );
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.remove', input: { node: s.$냇가 } }]));
  const station = h1.ids.$역;

  const read = await w.concept(w.ai);
  const lines = othersSection(read.text);
  const updated = changeOf(read.othersPending, h1.revision, line.id);
  const removed = changeOf(read.othersPending, h2.revision, s.$냇가);
  const at = (prefix: string) => lines.findIndex((l) => l.startsWith(prefix));

  // revision 줄 아래에 그 revision 의 변경이 이어진다
  assert.equal(at(`- ${h1.revision} Person: `), 1, lines.join('\n'));
  assert.equal(lines[2], `  - ${line.id} line edited, after the change: ${canonicalJson(updated.after)}`);
  assert.equal(lines[3], `  - ${station} node added: ${canonicalJson({ name: '역', kind: '장소', note: '' })}`);
  assert.equal(at(`- ${h2.revision} Person: `), 4, lines.join('\n'));
  assert.ok(lines.indexOf(`  - ${s.$냇가} node deleted, before deletion: ${canonicalJson(removed.before)}`) > 4, lines.join('\n'));
  assert.deepEqual(removed.before, { name: '냇가', kind: '장소', note: '' });
  // 냇가를 지우면 그 표시가 든 사실 줄도 바뀐다. 한 revision 의 여러 변경이 모두 그 줄 아래에 있다
  const h2Changes = read.othersPending.find((p) => p.revision === h2.revision)!.changes;
  assert.ok(h2Changes.length >= 2, JSON.stringify(h2Changes));
  assert.equal(lines.length, 5 + h2Changes.length, lines.join('\n'));
  assert.ok(lines.slice(5).every((l) => l.startsWith('  - ')));
  assert.match(read.text, /영희가 눈을 맞으며 도착한다/);

  // 읽기만 늘어난다. AI 의 상태에는 사람의 변경이 아직 없고, 다음 요청을 보낼 때 지금처럼 합쳐진다
  const aiView = await w.tx((t) => w.engine.history.view(t, w.ai.participant));
  assert.equal(aiView.has(station), false);
  assert.equal(aiView.has(s.$냇가), true);
  const next = ok(await w.apply(w.ai, read.base, [{ op: 'node.add', input: { name: 'AI 의 것' } }]));
  assert.equal(next.merged !== null, true);
  const after = await w.tx((t) => w.engine.history.view(t, w.ai.participant));
  assert.equal(after.has(station), true);
  assert.equal(after.has(s.$냇가), false);
});

test('변경 하나의 내용이 4,000자를 넘으면 자르고 read_history 로 전체를 읽으라고 적는다. 4,000자까지는 그대로다', async () => {
  const w = await world();
  const s = await sample(w);
  const line = await lineOf(w, s.$장면1);
  // 한글 한 글자는 JSON 에서도 한 글자다. 글 줄 내용의 나머지 칸 길이를 빼고 정확히 4,000자가 되게 한다
  const overhead = [...canonicalJson({ ...(line.content as object), text: [''] })].length;
  const exact = '가'.repeat(OTHERS_CONTENT_MAX - overhead);
  const h1 = ok(await w.apply(w.human, s.rev, [{ op: 'line.update', input: { line: line.id, text: exact } }]));
  const fit = changeOf((await w.concept(w.ai)).othersPending, h1.revision, line.id);
  const fitJson = canonicalJson(fit.after);
  assert.equal([...fitJson].length, OTHERS_CONTENT_MAX, '내용이 정확히 4,000자다');
  const fitText = (await w.concept(w.ai)).text;
  assert.ok(fitText.includes(`  - ${line.id} line edited, after the change: ${fitJson}\n`), '4,000자는 자르지 않는다');
  // 변경 내용(4,000자)은 자르지 않는다. revision 요약 줄은 따로 300자에서 자른다(lineSummary)
  assert.doesNotMatch(fitText, /cut at over 4,000 characters/);

  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'line.update', input: { line: line.id, text: `${exact}나` } }]));
  const read = await w.concept(w.ai);
  const long = canonicalJson(changeOf(read.othersPending, h2.revision, line.id).after);
  assert.equal([...long].length, OTHERS_CONTENT_MAX + 1);
  const shown = [...long].slice(0, OTHERS_CONTENT_MAX).join('');
  assert.ok(read.text.includes(`  - ${line.id} line edited, after the change: ${shown} ...(cut at over 4,000 characters. Read the whole with read_history, putting ${h2.revision} in at)`), read.text.slice(-600));
  assert.equal(read.text.includes(long), false, '자른 뒤의 글자는 글에 없다');
  // JSON 의 othersPending 과 read_history 는 자르지 않는다
  const history = await w.reads.readHistory(w.ai, h2.revision);
  assert.equal(canonicalJson((history as { changes: Array<{ record: string; after: unknown }> }).changes.find((c) => c.record === line.id)!.after), long);
});

test('read_concept 의 scope 가 목록이면 { targets } 로 플러그인에 넘긴다', async () => {
  const w = await world();
  const s = await sample(w);
  const one = await w.reads.readConcept(w.ai, { target: s.$장면1 });
  const both = await w.reads.readConcept(w.ai, { targets: [s.$장면1, s.$장면2] });
  const listOfOne = await w.reads.readConcept(w.ai, { targets: [s.$장면1] });
  assert.match(one.scope, /^Read scenes /);
  assert.equal(listOfOne.scope, one.scope, '목록 하나는 하나와 같은 범위다');
  assert.notEqual(both.scope, one.scope);
  const scenes = (r: { body: unknown }) => (r.body as { scenes: Array<{ id: string }> }).scenes.map((x) => x.id);
  assert.deepEqual(scenes(one), [s.$장면1]);
  assert.deepEqual(scenes(both).sort(), [s.$장면1, s.$장면2].sort());
});
