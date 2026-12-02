// 3단계 글 결과물의 왕복(030 10절의 시험).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson } from '@aic/protocol';
import type { GenerationStartOk } from '@aic/protocol';
import { Engine, Generations, Reads, snapshotOf } from '../../packages/core/src/index.ts';
import { makePlugin } from '../../packages/core/src/runner/runner.ts';
import { fail, ok, runner, sample, story, world, type World } from './helpers.ts';

type W = World;
let n = 0;
const gens = (w: W) => new Generations(w.engine, w.reads);
const begin = (w: W, who: W['ai'] | W['human'], base: string, scope: string[] | null = null, requestId = `g${(n += 1)}`) =>
  gens(w).begin(who, { requestId, base, scope, medium: 'text' });
const started = (r: Awaited<ReturnType<typeof begin>>) => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as GenerationStartOk;
};
const finished = (r: Awaited<ReturnType<Generations['finish']>>) => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as Extract<typeof r, { ok: true }>;
};
const body = (parts: Array<[string, string]>) => parts.map(([k, t]) => `<<${k}>>\n${t}`).join('\n\n');

/** 사람이 sample 을 합쳐 둔 상태에서 AI 가 두 장면으로 결과물을 만든다. */
async function made(w: W, s: Awaited<ReturnType<typeof sample>>) {
  const h = ok(await w.apply(w.human, s.rev, [{ op: 'node.add', input: { name: '사람' } }]));
  const g = started(await begin(w, w.ai, h.revision, [s.$장면1, s.$장면2]));
  const f = finished(await gens(w).finish(w.ai, { generation: g.generation, body: body([[s.$장면1, '영희가 역에 닿았다.'], [s.$장면2, '철수는 그날을 떠올린다.']]) }));
  return { g, f, h };
}

test('장면 둘의 범위로 만들고 표시를 단 본문을 넣으면 결과물 하나와 대응 둘이 생기고, 결과물 글에 표시가 없다', async () => {
  const w = await world();
  const s = await sample(w);
  const { g, f } = await made(w, s);
  assert.deepEqual(g.sections.map((x: { key: string }) => x.key), [s.$장면1, s.$장면2]);
  assert.match(g.material, /Writing format/);
  assert.match(g.material, /Reference memos \(not binding\)/);
  const a = await gens(w).readArtifact(w.human, f.artifact);
  assert.equal(a.text, '영희가 역에 닿았다.\n\n철수는 그날을 떠올린다.');
  assert.deepEqual(a.mapping.map((m) => [m.key, a.text.slice(m.start, m.end)]), [
    [s.$장면1, '영희가 역에 닿았다.'],
    [s.$장면2, '철수는 그날을 떠올린다.'],
  ]);
  assert.equal(a.mapping[0].label, 'Scene 1');
  assert.ok(!a.text.includes('<<'));
});

test('형식이 틀리면 INVALID_INPUT 이고 생성은 열린 채 남아 고쳐 보낼 수 있다', async () => {
  const w = await world();
  const s = await sample(w);
  const g = started(await begin(w, w.ai, s.rev, [s.$장면1]));
  const bad = [
    `<<s99>>\n글`,
    body([[s.$장면1, '하나'], [s.$장면1, '둘']]),
    `머리말\n${body([[s.$장면1, '글']])}`,
    '표시 없는 글',
    `<<${s.$장면1}>>\n   \n`,
  ];
  for (const b of bad) fail(await gens(w).finish(w.ai, { generation: g.generation, body: b }), 'INVALID_INPUT');
  finished(await gens(w).finish(w.ai, { generation: g.generation, body: body([[s.$장면1, '이제 맞다']]) }));
});

test('범위의 장면 하나가 본문에 없으면 결과물은 만들어지고 빠진 장면이 응답에 있다', async () => {
  const w = await world();
  const s = await sample(w);
  const g = started(await begin(w, w.ai, s.rev, [s.$장면1, s.$장면2]));
  const f = finished(await gens(w).finish(w.ai, { generation: g.generation, body: body([[s.$장면2, '둘째만']]) }));
  assert.deepEqual(f.missing.map((m) => m.key), [s.$장면1]);
  assert.match(f.summary, /Scenes not in the body/);
});

test('AI 의 overlay 가 있으면 확정 안 된 변경 포함이고, 기준 두 revision 으로 그때 상태를 정확히 다시 만든다. 그 뒤 공통이 바뀌어도 같다', async () => {
  const w = await world();
  const s = await sample(w);
  const g = started(await begin(w, w.ai, s.rev));
  assert.equal(g.unconfirmed, true);
  const atStart = await w.tx(async (t) => snapshotOf(await w.engine.history.view(t, w.ai.participant)));
  // 사람이 합치고 고친 뒤에도 그때 상태는 그대로 나온다
  ok(await w.apply(w.human, s.rev, [{ op: 'node.update', input: { node: s.$철수, name: '철호' } }]));
  ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: '새 인물' } }]));
  ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '또' } }]));
  const past = await w.tx(async (t) => snapshotOf(await w.engine.history.pastView(t, g.basis.common, g.basis.participant)));
  assert.equal(canonicalJson(past), canonicalJson(atStart));
});

test('begin_generation 이 사람의 삭제를 공통에 넣은 뒤 옛 기준의 요청은 자기 개념 변경이 없었어도 거절한다', async () => {
  const w = await world();
  const s = await sample(w);
  const h0 = ok(await w.apply(w.human, s.rev, [{ op: 'node.add', input: { name: '사람' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'row.remove', input: { row: s.$장면2 } }]));
  const g = started(await begin(w, w.ai, h1.revision, [s.$장면1]));
  assert.ok(g.merged, '사람의 삭제가 공통에 들어갔다');
  fail(await w.apply(w.ai, s.rev, [{ op: 'node.add', input: { name: '옛 기준' } }]), 'STALE_BASE', 'base_regressed');
});

test('같은 요청 id 로 begin_generation 을 다시 보내면 같은 생성과 응답이다. 거절되면 아무것도 남지 않는다', async () => {
  const w = await world();
  const s = await sample(w);
  const a = started(await begin(w, w.ai, s.rev, [s.$장면1], 'same-req'));
  const b = started(await begin(w, w.ai, s.rev, [s.$장면1], 'same-req'));
  assert.deepEqual(b, a);
  fail(await begin(w, w.ai, s.rev, ['s99'], 'bad-scope'), 'TARGET_NOT_FOUND');
  const c = started(await begin(w, w.ai, s.rev, [s.$장면1]));
  assert.equal(c.generation, 'gen2', '거절된 요청의 id 는 버려진다');
});

test('재료 글에는 범위에 닿은 메모만 참고로 들고 나머지는 개수만 있다. 작업 의도는 만들 때의 것이 남는다', async () => {
  const w = await world();
  const s = await sample(w);
  const r = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.intent.set', input: { text: '기다림의 이야기' } },
      { op: 'core.memo.add', as: '$닿음', input: { text: '[영희](n3)가 늦는 이유' } },
      { op: 'core.memo.add', as: '$붙음', input: { text: '비가 오면 좋겠다' } },
      { op: 'sticker.add', input: { memo: '$붙음', target: s.$장면1 } },
      { op: 'core.memo.add', as: '$먼', input: { text: '[장면 2](' + s.$장면2 + ') 는 나중에' } },
    ]),
  );
  const g = started(await begin(w, w.ai, r.revision, [s.$장면1]));
  assert.match(g.material, /^Work intent: 기다림의 이야기/);
  assert.match(g.material, /2 memos touching this scope, 1 other memo(?!s)/);
  assert.ok(g.material.includes(`(${r.ids.$닿음})`) && g.material.includes(`(${r.ids.$붙음})`));
  assert.ok(!g.material.includes(`(${r.ids.$먼})`));
  ok(await w.apply(w.ai, g.revision, [{ op: 'core.intent.set', input: { text: '바뀐 의도' } }]));
  const stored = await w.tx(async (t) => await t.blob((await t.generation(g.generation))!.material));
  assert.match(stored ?? '', /Work intent: 기다림의 이야기/);
});

test('finish 는 시작한 참여자만, 끝난 생성에는 원문이 같은 본문만 받는다', async () => {
  const w = await world();
  const s = await sample(w);
  const g = started(await begin(w, w.ai, s.rev, [s.$장면1, s.$장면2]));
  const text = body([[s.$장면1, '하나'], [s.$장면2, '둘']]);
  fail(await gens(w).finish(w.human, { generation: g.generation, body: text }), 'PERMISSION_DENIED');
  const f = finished(await gens(w).finish(w.ai, { generation: g.generation, body: text }));
  const again = finished(await gens(w).finish(w.ai, { generation: g.generation, body: text.replace(/\n/g, '\r\n') }));
  assert.equal(again.artifact, f.artifact, 'CRLF 를 LF 로 맞춘 원문이 같으면 재전송이다');
  fail(await gens(w).finish(w.ai, { generation: g.generation, body: `${text}\n` }), 'INVALID_STATE');
  fail(await gens(w).finish(w.ai, { generation: g.generation, body: body([[s.$장면2, '하나'], [s.$장면1, '둘']]) }), 'INVALID_STATE');
  assert.equal((await gens(w).listArtifacts(w.human)).length, 1, '재전송은 결과물을 새로 만들지 않는다');
});

test('begin 뒤 장면 제목과 순서를 바꿔도 대응의 이름과 순서는 begin 때 것이다', async () => {
  const w = await world();
  const s = await sample(w);
  const g = started(await begin(w, w.ai, s.rev, [s.$장면1, s.$장면2]));
  ok(await w.apply(w.ai, g.revision, [{ op: 'row.update', input: { row: s.$장면1, title: '새 제목' } }, { op: 'row.move', input: { row: s.$장면2, after: null } }]));
  const f = finished(await gens(w).finish(w.ai, { generation: g.generation, body: body([[s.$장면1, '하나'], [s.$장면2, '둘']]) }));
  assert.deepEqual(f.mapping.map((m) => m.label), ['Scene 1', 'Scene 2']);
});

test('작업 둘에 각각 gen1 이 있어도 작업으로 한정해 섞이지 않는다', async () => {
  const w = await world();
  const s = await sample(w);
  const other = await w.engine.createDocument({ participant: w.ai.participant }, { title: '둘째', documentId: 'story-b' });
  const ai2 = { documentId: 'story-b', participant: w.ai.participant };
  const s2 = ok(await w.engine.apply(ai2, { requestId: 'b1', base: other.revision, steps: [{ op: 'row.add', as: '$장면', input: { list: 'scene', lines: ['둘째 작업의 장면'] } }] }));
  const ga = started(await begin(w, w.ai, s.rev, [s.$장면1]));
  const gb = started(await gens(w).begin(ai2, { requestId: 'b2', base: s2.revision, scope: [s2.ids.$장면], medium: 'text' }));
  assert.equal(ga.generation, 'gen1');
  assert.equal(gb.generation, 'gen1');
  fail(await gens(w).finish(ai2, { generation: 'gen1', body: body([[s.$장면2, '첫 작업에만 있는 장면']]) }), 'INVALID_INPUT');
  finished(await gens(w).finish(ai2, { generation: 'gen1', body: body([[s2.ids.$장면, '둘째']]) }));
  finished(await gens(w).finish(w.ai, { generation: 'gen1', body: body([[s.$장면1, '첫째']]) }));
  assert.equal((await gens(w).readArtifact(w.ai, 'art1')).text, '첫째');
  assert.equal((await gens(w).readArtifact(ai2, 'art1')).text, '둘째');
});

test('플러그인을 불러오지 못하면 begin_generation 은 거절하고 메모함은 그대로 열린다', async () => {
  const w = await world();
  const s = await sample(w);
  const bare = new Engine(w.storage, runner, new Map());
  const reads = new Reads(bare);
  const g = new Generations(bare, reads);
  const r = await g.begin(w.ai, { requestId: 'np', base: s.rev, scope: null, medium: 'text' });
  fail(r as never, 'INCOMPATIBLE_VERSION');
  assert.ok((await reads.readMemos(w.ai)).base);
});

test('선택: 두 장면에 걸치면 이어진 장면이 둘이고, 위치는 검증만 한다', async () => {
  const w = await world();
  const s = await sample(w);
  const { f } = await made(w, s);
  const a = await gens(w).readArtifact(w.human, f.artifact);
  const start = a.mapping[0].end - 3;
  const end = a.mapping[1].start + 3;
  const sel = await gens(w).select(w.human, { artifact: f.artifact, start, end, text: a.text.slice(start, end), words: '여기서 철수는 거짓말한다' });
  assert.equal(sel.ok, true, JSON.stringify(sel));
  assert.deepEqual((sel as { targets: string[] }).targets, [s.$장면1, s.$장면2]);
  const sep = a.mapping[0].end;
  for (const bad of [
    { start: 0, end: 3, text: '다른' },
    { start: 0.5, end: 3, text: a.text.slice(0, 3) },
    { start: 0, end: a.text.length + 1, text: a.text },
    { start: 3, end: 3, text: '' },
    { start: sep, end: sep + 2, text: '\n\n' },
  ]) fail(await gens(w).select(w.human, { artifact: f.artifact, ...bad }) as never, 'INVALID_INPUT');
  fail(await gens(w).select(w.human, { artifact: 'art9', start: 0, end: 1, text: a.text[0] }) as never, 'TARGET_NOT_FOUND');
});

test('선택의 위치는 UTF-16 단위다. 이모지와 결합 문자 앞뒤를 고를 수 있다', async () => {
  const w = await world();
  const s = await sample(w);
  ok(await w.apply(w.human, s.rev, [{ op: 'node.add', input: { name: '사람' } }]));
  const g = started(await begin(w, w.ai, (await w.concept(w.ai)).base, [s.$장면1]));
  const text = '가😀나 é 끝\n둘째 줄';
  const f = finished(await gens(w).finish(w.ai, { generation: g.generation, body: body([[s.$장면1, text]]) }));
  const ok1 = await gens(w).select(w.human, { artifact: f.artifact, start: 1, end: 3, text: '😀' });
  assert.equal(ok1.ok, true);
  fail(await gens(w).select(w.human, { artifact: f.artifact, start: 2, end: 3, text: '😀' }) as never, 'INVALID_INPUT');
  const i = text.indexOf('e');
  assert.equal((await gens(w).select(w.human, { artifact: f.artifact, start: i, end: i + 2, text: 'é' })).ok, true);
  const j = text.indexOf('끝');
  assert.equal((await gens(w).select(w.human, { artifact: f.artifact, start: j, end: text.length, text: text.slice(j) })).ok, true, '여러 줄');
});

test('선택의 말을 고치면 새 선택 id 이고 앞 선택과 말은 그대로다. 지우면 지금 선택만 없어진다', async () => {
  const w = await world();
  const s = await sample(w);
  const { f } = await made(w, s);
  const a = await gens(w).readArtifact(w.human, f.artifact);
  const one = await gens(w).select(w.human, { artifact: f.artifact, start: 0, end: 3, text: a.text.slice(0, 3), words: '처음 말' }) as { selection: string };
  const two = await gens(w).select(w.human, { artifact: f.artifact, start: 0, end: 3, text: a.text.slice(0, 3), words: '고친 말' }) as { selection: string };
  assert.notEqual(one.selection, two.selection);
  const old = (await w.tx(async (t) => await t.selection(one.selection)))!;
  assert.equal(old.words, '처음 말');
  assert.equal(old.current, false);
  assert.equal((await gens(w).readSelection(w.ai)).selection?.id, two.selection);
  await gens(w).clearSelection(w.human);
  assert.equal((await gens(w).readSelection(w.ai)).selection, null);
  assert.equal((await gens(w).readSelection(w.ai, one.selection)).selection?.words?.text, '처음 말', '지난 선택도 id 로 읽는다');
});

test('선택 id 를 붙인 조작은 원인에 남고 read_history 가 고른 글과 말을 펼친다. 화면의 말과 대화의 정정은 둘 다 남는다', async () => {
  const w = await world();
  const s = await sample(w);
  const { f } = await made(w, s);
  const a = await gens(w).readArtifact(w.human, f.artifact);
  const sel = await gens(w).select(w.human, { artifact: f.artifact, start: 0, end: 3, text: a.text.slice(0, 3), words: '팔을 내려' }) as { selection: string };
  const r = ok(
    await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'line.add', input: { parent: s.$장면1, text: '[영희](n3)는 손을 흔든다' } }], {
      selection: sel.selection,
      humanWords: '아니, 그대로 두고 손을 흔들게 해',
    }),
  );
  const h = await w.reads.readHistory(w.ai, r.revision) as { cause: { selection: string; humanWords: Array<{ text: string }> }; selection: { text: string; words: string } };
  assert.equal(h.cause.selection, sel.selection);
  assert.equal(h.selection.words, '팔을 내려');
  assert.equal(h.cause.humanWords[0].text, '아니, 그대로 두고 손을 흔들게 해');
  assert.match((await w.concept(w.ai)).text, new RegExp(`Current selection: ${sel.selection}`));
});

test('read_selection 의 후보는 고른 글에 이름이 나오는 node 이고, 같은 이름이 둘이면 둘 다다', async () => {
  const w = await world();
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'node.add', input: { name: '영희', kind: '장소' } }]));
  const { f } = await made(w, s);
  const a = await gens(w).readArtifact(w.human, f.artifact);
  const end = a.text.indexOf('가') + 1;
  await gens(w).select(w.human, { artifact: f.artifact, start: 0, end, text: a.text.slice(0, end) });
  const read = await gens(w).readSelection(w.ai);
  assert.deepEqual(read.candidates.map((c) => c.label), ['영희', '영희']);
  assert.match(read.text, /Picked text: "영희가"/);
});

test('이어진 장면이 지워져도 선택은 읽히고, 지금 상태 표시만 달라진다', async () => {
  const w = await world();
  const s = await sample(w);
  const { f } = await made(w, s);
  const a = await gens(w).readArtifact(w.human, f.artifact);
  const start = a.mapping[0].end - 2;
  const end = a.mapping[1].start + 2;
  const sel = await gens(w).select(w.human, { artifact: f.artifact, start, end, text: a.text.slice(start, end), words: '둘 다' }) as { selection: string };
  const r1 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'row.remove', input: { row: s.$장면2 } }]));
  let read = await gens(w).readSelection(w.ai);
  assert.deepEqual(read.selection?.targets.map((t) => [t.key, t.deleted]), [
    [s.$장면1, false],
    [s.$장면2, true],
  ]);
  assert.equal(read.selection?.words?.text, '둘 다');
  assert.ok(read.concept?.includes(s.$장면1));
  const r2 = ok(await w.apply(w.ai, r1.revision, [{ op: 'row.remove', input: { row: s.$장면1 } }]));
  read = await gens(w).readSelection(w.ai);
  assert.equal(read.concept, null);
  assert.match(read.text, /all linked scenes were deleted/);
  ok(await w.engine.restore(w.ai, { requestId: 'back', base: r2.revision, to: s.rev, records: [s.$장면1, s.$장면2, ...s.result.created.filter((id) => id.startsWith('l'))] }));
  read = await gens(w).readSelection(w.ai, sel.selection);
  assert.ok(read.selection?.targets.every((t) => !t.deleted));
});

test('만든 뒤 바뀐 것: 글 줄은 장면이, 이름과 사실과 의도와 메모는 재료가, 되돌리면 바뀌지 않음이다. 사람은 화면이 그리는 상태로 본다', async () => {
  const w = await world();
  const s = await sample(w);
  const { f } = await made(w, s);
  const changes = async (who: W['ai'] | W['human']) => (await gens(w).readArtifact(who, f.artifact)).changes!;
  const state = async (who: W['ai'] | W['human']) => Object.fromEntries((await changes(who)).scenes.map((x) => [x.key, x.state]));
  assert.deepEqual(await state(w.ai), { [s.$장면1]: 'same', [s.$장면2]: 'same' });
  assert.equal((await changes(w.ai)).materialChanged, false);

  const line = (await w.concept(w.ai)).body as { scenes: Array<{ id: string; lines: Array<{ id: string }> }> };
  const l2 = line.scenes.find((x) => x.id === s.$장면1)!.lines[0].id;
  const up = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'line.update', input: { line: l2, text: '[영희](n3)가 늦게 도착한다' } }]));
  assert.equal((await state(w.ai))[s.$장면1], 'changed');
  assert.equal((await state(w.human))[s.$장면1], 'changed', '사람의 화면은 AI 의 확정 안 된 변경을 얹어 그리므로 사람에게도 바뀐 것이다');
  ok(await w.apply(w.ai, up.revision, [{ op: 'line.update', input: { line: l2, text: '[영희](n3)가 도착한다' } }]));
  assert.equal((await state(w.ai))[s.$장면1], 'same', '바꿨다 되돌리면 바뀌지 않음');

  const rename = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.update', input: { node: 'n3', name: '영이' } }]));
  assert.equal((await state(w.ai))[s.$장면1], 'same', '이름은 장면이 아니라 재료다');
  assert.equal((await changes(w.ai)).materialChanged, true);
  ok(await w.apply(w.ai, rename.revision, [{ op: 'node.update', input: { node: 'n3', name: '영희' } }]));
  assert.equal((await changes(w.ai)).materialChanged, false);

  ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'core.intent.set', input: { text: '새 의도' } }]));
  assert.equal((await changes(w.ai)).materialChanged, true);
  assert.deepEqual(Object.values(await state(w.ai)), ['same', 'same']);
});

test('결정성: prepareGeneration 과 interpretSelection 이 같은 입력에 같은 결과', async () => {
  const w = await world();
  const s = await sample(w);
  const snap = await w.tx(async (t) => snapshotOf(await w.engine.history.view(t, w.ai.participant))) as never;
  const a = runner.call(story, 'prepareGeneration', [snap, { targets: null }, 'text']);
  const b = runner.call(story, 'prepareGeneration', [snap, { targets: null }, 'text']);
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(canonicalJson(runner.call(story, 'interpretSelection', [snap, { text: '철수와 영희', targets: [s.$장면1] }])), canonicalJson(runner.call(story, 'interpretSelection', [snap, { text: '철수와 영희', targets: [s.$장면1] }])));
  assert.deepEqual((runner.call(story, 'prepareGeneration', [snap, { targets: null }, 'image']) as { error: string }).error, 'UNSUPPORTED_CAPABILITY');
});

/** 불러오기는 되지만 fn 을 부르면 실패하는 story. kind 가 limit 이면 반환이 한도를 넘는다. */
function brokenStory(fn: string, kind: 'throw' | 'limit') {
  const body = kind === 'throw' ? `throw new Error('${fn} 실패');` : `return { text: 'x'.repeat(9 * 1024 * 1024) };`;
  return makePlugin(story.manifest, `${story.code}\nglobalThis.__aicPlugin.${fn} = () => { ${body} };`);
}

test('플러그인 실행이 실패해도 선택과 결과물의 원문, 말, 기준, 실제 삭제 상태는 읽히고 오류 코드가 따로 나온다', async () => {
  const cases: Array<[string, 'throw' | 'limit', string]> = [
    ['project', 'throw', 'PLUGIN_FAILURE'],
    ['project', 'limit', 'RESOURCE_LIMIT'],
    ['interpretSelection', 'throw', 'PLUGIN_FAILURE'],
    ['interpretSelection', 'limit', 'RESOURCE_LIMIT'],
    ['prepareGeneration', 'throw', 'PLUGIN_FAILURE'],
    ['prepareGeneration', 'limit', 'RESOURCE_LIMIT'],
  ];
  for (const [fn, kind, code] of cases) {
    const w = await world();
    const s = await sample(w);
    const { f } = await made(w, s);
    const a = await gens(w).readArtifact(w.human, f.artifact);
    await gens(w).select(w.human, { artifact: f.artifact, start: 0, end: 2, text: a.text.slice(0, 2), words: '여기' });
    const broken = brokenStory(fn, kind);
    const engine = new Engine(w.storage, runner, new Map([[broken.manifest.id, broken]]));
    const g = new Generations(engine, new Reads(engine));
    const read = await g.readSelection(w.ai);
    const label = `${fn} ${kind}`;
    assert.equal(read.selection?.text, a.text.slice(0, 2), label);
    assert.equal(read.selection?.words?.text, '여기', label);
    assert.deepEqual(read.selection?.targets.map((t) => t.deleted), [false], label);
    assert.equal(read.base, await w.latest(), label);
    assert.equal(read.pluginError?.code, code, label);
    assert.match(read.text, new RegExp(`Plugin error ${code}`), label);
    assert.doesNotMatch(read.text, /모두 지워졌다/, label);
    if (fn === 'prepareGeneration') {
      assert.equal(read.changes, null, label);
      assert.ok(read.concept, `${label}: 지금 개념은 project 로 읽힌다`);
    } else {
      assert.equal(read.concept, null, label);
      assert.match(read.text, /were not deleted/, label);
    }
    const art = await g.readArtifact(w.human, f.artifact);
    assert.equal(art.text, a.text, label);
    assert.equal(art.pluginError?.code ?? null, fn === 'prepareGeneration' ? code : null, label);
    await w.storage.close();
  }
});

test('플러그인 패키지가 없으면 선택은 읽히고, 장면이 지워졌다고 쓰지 않는다', async () => {
  const w = await world();
  const s = await sample(w);
  const { f } = await made(w, s);
  await gens(w).select(w.human, { artifact: f.artifact, start: 0, end: 2, text: (await gens(w).readArtifact(w.human, f.artifact)).text.slice(0, 2) });
  const bare = new Engine(w.storage, runner, new Map());
  const read = await new Generations(bare, new Reads(bare)).readSelection(w.ai);
  assert.ok(read.selection?.targets.every((t) => !t.deleted));
  assert.equal(read.pluginError?.code, 'INCOMPATIBLE_VERSION');
  assert.doesNotMatch(read.text, /모두 지워졌다/);
  assert.match(read.text, /could not be read because of a plugin error \(INCOMPATIBLE_VERSION\)/);
});

test('작업 의도를 바꿨다가 되돌리거나 같은 글로 다시 쓰면 재료는 바뀌지 않음이다. 보낸 재료 글에는 출처가 남는다', async () => {
  const w = await world();
  const s = await sample(w);
  const i1 = ok(await w.apply(w.ai, s.rev, [{ op: 'core.intent.set', input: { text: '의도 A' } }]));
  const g = started(await begin(w, w.ai, i1.revision, [s.$장면1]));
  assert.match(g.material, /Work intent: 의도 A \(last written by .+, h\d+\)/);
  const f = finished(await gens(w).finish(w.ai, { generation: g.generation, body: body([[s.$장면1, '영희가 왔다.']]) }));
  const changed = async () => (await gens(w).readArtifact(w.ai, f.artifact)).changes!.materialChanged;
  assert.equal(await changed(), false);
  const before = await w.latest();
  ok(await w.apply(w.ai, before, [{ op: 'core.intent.set', input: { text: '의도 B' } }]));
  assert.equal(await changed(), true);
  ok(await w.engine.restore(w.ai, { requestId: 'intent-back', base: await w.latest(), to: before, records: ['intent1'] }));
  assert.equal(await changed(), false, 'restore 로 되돌림');
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.intent.set', input: { text: '의도 B' } }]));
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.intent.set', input: { text: '의도 A' } }]));
  assert.equal(await changed(), false, '같은 글로 다시 씀');
});

test('AI 의 변경이 아직 확정되지 않았어도 사람의 결과물 읽기는 화면에 보이는 장면을 지워졌다고 적지 않는다(031 D1)', async () => {
  const w = await world();
  const s = await sample(w);
  const g = started(await begin(w, w.ai, s.rev, [s.$장면1, s.$장면2]));
  assert.equal(g.unconfirmed, true);
  const f = finished(await gens(w).finish(w.ai, { generation: g.generation, body: body([[s.$장면1, '영희가 왔다.'], [s.$장면2, '철수가 떠올린다.']]) }));
  const human = async () => (await gens(w).readArtifact(w.human, f.artifact)).changes!;
  assert.deepEqual((await human()).scenes.map((x) => x.state), ['same', 'same']);
  assert.equal((await human()).materialChanged, false);
  // AI 가 더 고치면 사람의 화면에도 보이므로 사람에게도 바뀐 것이다. 사람의 상태(공통)만으로는 여전히 장면이 없다
  const line = ((await w.concept(w.ai)).body as { scenes: Array<{ id: string; lines: Array<{ id: string }> }> }).scenes.find((x) => x.id === s.$장면2)!.lines[0].id;
  ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'line.update', input: { line, text: '철수가 오래 떠올린다' } }]));
  assert.deepEqual((await human()).scenes.map((x) => x.state), ['same', 'changed']);
  assert.equal(await w.tx(async (t) => (await w.engine.history.view(t, w.human.participant)).has(s.$장면2)), false);
  // AI 의 read_selection 은 AI 자신의 상태로 본다
  await gens(w).select(w.human, { artifact: f.artifact, start: 0, end: 2, text: '영희' });
  assert.deepEqual((await gens(w).readSelection(w.ai)).changes?.scenes.map((x) => x.state), ['same', 'changed']);
});
