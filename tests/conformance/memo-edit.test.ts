// 메모와 작업 의도의 일부 고치기(core.memo.edit, core.intent.edit, rawdev 2026-12-09). 글 전체를 보내지 않고 정확한 글을 찾아 바꾼다.
// 찾기는 read_memos 가 보이는 글에서 하고, 결과는 core.memo.update 와 같은 길로 다시 읽는다. 실패하면 아무것도 바뀌지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INTENT_ID } from '@aic/protocol';
import { SNIPPET_MAX } from '@aic/plugin-sdk';
import { CORE_OPERATION_DESCRIPTIONS } from '../../packages/core/src/index.ts';
import { fail, ok, sample, world, type World } from './helpers.ts';

const contentOf = (w: World, id: string) => w.tx(async (t) => (await w.engine.history.view(t, w.ai.participant)).get(id)?.content as any);
const add = async (w: World, base: string, text: string, extra: Record<string, unknown> = {}) => {
  const r = ok(await w.apply(w.ai, base, [{ op: 'core.memo.add', as: '$m', input: { text, ...extra } }]));
  return { memo: r.ids.$m, rev: r.revision };
};
const edit = (w: World, base: string, memo: string, edits: unknown) => w.apply(w.ai, base, [{ op: 'core.memo.edit', input: { memo, edits } }]);
/** read_memos 가 보이는 메모 한 줄에서 "- (memo1) " 뒤의 글. */
const memoLine = async (w: World, memo: string) => {
  const line = (await w.reads.readMemoPage(w.ai, { ids: [memo] })).text.split('\n').find((l) => l.startsWith(`- (${memo}) `))!;
  return line.slice(`- (${memo}) `.length);
};

test('core.memo.edit: 찾은 곳만 바꾸고 표시는 그대로 두며, 요약에는 바뀐 곳만 있다', async () => {
  const w = await world();
  const s = await sample(w);
  const { memo, rev } = await add(w, s.rev, `[철수](${s.$철수}) 는 월요일에 [냇가](${s.$냇가}) 에 간다`);
  const r = ok(await edit(w, rev, memo, [{ find: '월요일', replace: '화요일' }]));
  assert.deepEqual((await contentOf(w, memo)).text, [{ ref: s.$철수, text: '철수' }, ' 는 화요일에 ', { ref: s.$냇가, text: '냇가' }, ' 에 간다']);
  assert.equal(r.summary, `${memo}: 1 edit: "[철수](${s.$철수}) 는 화요일에 [냇가](${s.$냇가}) 에 간다"`);
  // read_memos 가 보인 글을 그대로 찾기에 쓸 수 있다
  const shown = await memoLine(w, memo);
  const r2 = ok(await edit(w, r.revision, memo, [{ find: shown.slice(0, shown.indexOf(' 는')), replace: `[영희](${s.$영희})` }]));
  assert.deepEqual((await contentOf(w, memo)).text, [{ ref: s.$영희, text: '영희' }, ' 는 화요일에 ', { ref: s.$냇가, text: '냇가' }, ' 에 간다']);
  // 빈 표시 글자는 update 처럼 지금 이름으로 채운다
  ok(await edit(w, r2.revision, memo, [{ find: ' 에 간다', replace: ` 에 [](${s.$철수}) 와 간다` }]));
  assert.deepEqual((await contentOf(w, memo)).text.slice(-3), [' 에 ', { ref: s.$철수, text: '철수' }, ' 와 간다']);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('core.memo.edit: 실패하면 아무것도 바꾸지 않고 차례, 까닭, 맞은 수, 다시 읽는 방법을 준다', async () => {
  const w = await world();
  const s = await sample(w);
  const { memo, rev } = await add(w, s.rev, '사과 두 개와 사과 한 개');
  const before = await contentOf(w, memo);
  const notFound = fail(await edit(w, rev, memo, [{ find: '배', replace: '감' }]), 'INVALID_INPUT', 'edit_not_found');
  assert.match(notFound.summary, /edits\[0\]: find matches no place \(0 matches\)/);
  assert.ok(notFound.summary.includes(`read_memos (ids: ["${memo}"])`), notFound.summary);
  assert.deepEqual(notFound.details, { memo, edit: 0, reason: 'not_found', count: 0 });
  const many = fail(await edit(w, rev, memo, [{ find: '사과', replace: '감' }]), 'INVALID_INPUT', 'edit_not_unique');
  assert.match(many.summary, /find matches 2 places/);
  assert.deepEqual(many.details, { memo, edit: 0, reason: 'not_unique', count: 2 });
  fail(await edit(w, rev, memo, [{ find: '', replace: '감' }]), 'INVALID_INPUT', 'edit_empty_find');
  // 앞의 고칠 곳이 맞아도 뒤에서 실패하면 앞의 것도 적용하지 않는다
  const second = fail(await edit(w, rev, memo, [{ find: '두 개', replace: '세 개' }, { find: '두 개', replace: '네 개' }]), 'INVALID_INPUT', 'edit_not_found');
  assert.match(second.summary, /edits\[1\]: .*Edits apply in order/);
  assert.equal(await w.latest(), rev, '거절된 요청은 revision 을 남기지 않는다');
  assert.deepEqual(await contentOf(w, memo), before);
  // all 이면 모두 바꾼다
  const all = ok(await edit(w, rev, memo, [{ find: '사과', replace: '감', all: true }]));
  assert.deepEqual((await contentOf(w, memo)).text, ['감 두 개와 감 한 개']);
  assert.equal(all.summary, `${memo}: 1 edit: "감 두 개와 감 한 개" (2 places)`);
});

test('core.memo.edit: 입력의 모양, 없는 메모, 빈 글, 코어 record 를 가리키는 표시는 update 처럼 거절한다', async () => {
  const w = await world();
  const s = await sample(w);
  const { memo, rev } = await add(w, s.rev, '글');
  for (const edits of [undefined, [], [{ find: '글' }], [{ find: '글', replace: '말', extra: 1 }], [{ old_string: '글', new_string: '말' }], Array.from({ length: 51 }, () => ({ find: '글', replace: '말' }))]) {
    fail(await edit(w, rev, memo, edits), 'INVALID_INPUT', 'edits_invalid');
  }
  fail(await edit(w, rev, 'memo99', [{ find: '글', replace: '말' }]), 'TARGET_NOT_FOUND');
  fail(await edit(w, rev, s.$철수, [{ find: '글', replace: '말' }]), 'INVALID_INPUT');
  const empty = fail(await edit(w, rev, memo, [{ find: '글', replace: ' ' }]), 'INVALID_INPUT');
  assert.match(empty.summary, /The memo text after the edits is empty/);
  const other = await add(w, rev, '다른 메모');
  fail(await edit(w, other.rev, memo, [{ find: '글', replace: `[메모](${other.memo})` }]), 'INVALID_INPUT');
  fail(await edit(w, other.rev, memo, [{ find: '글', replace: '[없음](n99)' }]), 'TARGET_NOT_FOUND');
  assert.equal(await w.latest(), other.rev);
  assert.deepEqual((await contentOf(w, memo)).text, ['글']);
});

test('core.memo.edit: 외부 결과 메모는 글만 바뀌고 외부 결과는 그대로이며, 글을 비울 수도 있다', async () => {
  const w = await world();
  const s = await sample(w);
  const { memo, rev } = await add(w, s.rev, 'Figma 시안 1번', { external: { tool: 'Figma', link: 'https://figma.example/f/1', note: '첫 시안' } });
  const external = (await contentOf(w, memo)).external;
  const r = ok(await edit(w, rev, memo, [{ find: '1번', replace: '2번' }]));
  assert.deepEqual(await contentOf(w, memo), { text: ['Figma 시안 2번'], external });
  assert.doesNotMatch(r.summary, /figma\.example/, '요약에 외부 결과를 다시 적지 않는다');
  ok(await edit(w, r.revision, memo, [{ find: 'Figma 시안 2번', replace: '' }]));
  assert.deepEqual(await contentOf(w, memo), { text: [], external });
});

test('core.memo.edit: 긴 메모를 고쳐도 응답의 요약에는 메모 전체가 없고 바뀐 곳의 짧은 글만 있다', async () => {
  const w = await world();
  const s = await sample(w);
  const head = '처음 부분의 긴 글. '.repeat(150);
  const tail = ' 끝 부분의 긴 글.'.repeat(150);
  const { memo, rev } = await add(w, s.rev, `${head}여기는 고칠 곳이다${tail}`);
  const r = ok(await edit(w, rev, memo, [{ find: '고칠 곳이다', replace: '고친 곳이다\n줄을 바꿨다' }]));
  assert.ok(r.summary.length < SNIPPET_MAX + 40, r.summary);
  assert.match(r.summary, new RegExp(`^${memo}: 1 edit: "\\.\\.\\..*여기는 고친 곳이다⏎줄을 바꿨다.*\\.\\.\\."$`));
  assert.ok(!r.summary.includes(head.slice(0, 60)));
  assert.deepEqual((await contentOf(w, memo)).text, [`${head}여기는 고친 곳이다\n줄을 바꿨다${tail}`]);
  // 많이 고쳐도 짧은 글은 EDIT_SNIPPETS_SHOWN(10) 개까지만 싣는다
  const words = Array.from({ length: 12 }, (_, i) => `낱말${i}가`);
  const many = await add(w, r.revision, words.join(' '));
  const m = ok(await edit(w, many.rev, many.memo, words.map((x) => ({ find: x, replace: x.replace('가', '나') }))));
  assert.match(m.summary, new RegExp(`^${many.memo}: 12 edits: `));
  assert.match(m.summary, /; 2 more not shown$/);
  assert.equal(m.summary.split('"; "').length, 10);
});

test('core.memo.edit: 한 요청에서 두 메모를 고치고, 같은 요청에서 만든 메모도 고친다', async () => {
  const w = await world();
  const s = await sample(w);
  const a = await add(w, s.rev, '첫 메모의 글');
  const b = await add(w, a.rev, '둘째 메모의 글');
  const r = ok(
    await w.apply(w.ai, b.rev, [
      { op: 'core.memo.edit', input: { memo: a.memo, edits: [{ find: '첫', replace: '하나째' }] } },
      { op: 'core.memo.edit', input: { memo: b.memo, edits: [{ find: '둘째', replace: '두째' }] } },
      { op: 'core.memo.add', as: '$new', input: { text: '새 메모' } },
      { op: 'core.memo.edit', input: { memo: '$new', edits: [{ find: '새', replace: '새로 만든' }] } },
    ]),
  );
  assert.deepEqual((await contentOf(w, a.memo)).text, ['하나째 메모의 글']);
  assert.deepEqual((await contentOf(w, b.memo)).text, ['두째 메모의 글']);
  assert.deepEqual((await contentOf(w, r.ids.$new)).text, ['새로 만든 메모']);
  assert.match(r.summary, new RegExp(`^${a.memo}: 1 edit: "하나째 메모의 글"\\. ${b.memo}: 1 edit: "두째 메모의 글"\\. `));
  // 한 revision 이다
  assert.deepEqual((await w.tx(async (t) => await t.changesOf(r.revision))).map((c) => c.record).sort(), [a.memo, b.memo, r.ids.$new].sort());
  // 둘째 메모에서 실패하면 첫 메모도 바뀌지 않는다
  fail(
    await w.apply(w.ai, r.revision, [
      { op: 'core.memo.edit', input: { memo: a.memo, edits: [{ find: '하나째', replace: '1' }] } },
      { op: 'core.memo.edit', input: { memo: b.memo, edits: [{ find: '없는 글', replace: '2' }] } },
    ]),
    'INVALID_INPUT',
    'edit_not_found',
  );
  assert.deepEqual((await contentOf(w, a.memo)).text, ['하나째 메모의 글']);
});

test('core.memo.edit: 지워진 대상의 표시는 read_memos 의 모양 그대로 찾고, 그대로 두면 update 처럼 거절한다', async () => {
  const w = await world();
  const s = await sample(w);
  const { memo, rev } = await add(w, s.rev, `[철수](${s.$철수}) 처음`);
  const removed = ok(await w.apply(w.ai, rev, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  assert.equal(await memoLine(w, memo), `[철수](${s.$철수}, deleted node) 처음`);
  fail(await edit(w, removed.revision, memo, [{ find: '처음', replace: '고침' }]), 'TARGET_NOT_FOUND');
  ok(await edit(w, removed.revision, memo, [{ find: `[철수](${s.$철수}, deleted node)`, replace: '철수' }, { find: '처음', replace: '고침' }]));
  assert.deepEqual((await contentOf(w, memo)).text, ['철수 고침']);
});

test('core.memo.edit: 대괄호와 역슬래시는 read_memos 처럼 감싼 모양으로 찾는다', async () => {
  const w = await world();
  const s = await sample(w);
  const { memo, rev } = await add(w, s.rev, '\\[참고\\] a\\\\b');
  assert.deepEqual((await contentOf(w, memo)).text, ['[참고] a\\b']);
  assert.equal(await memoLine(w, memo), '\\[참고\\] a\\\\b');
  fail(await edit(w, rev, memo, [{ find: '[참고]', replace: '참고:' }]), 'INVALID_INPUT', 'edit_not_found');
  ok(await edit(w, rev, memo, [{ find: '\\[참고\\]', replace: '참고:' }]));
  assert.deepEqual((await contentOf(w, memo)).text, ['참고: a\\b']);
});

test('core.intent.edit: 작업 의도의 일부를 바꾸고, 실패하면 그대로이며, 빈 글이 되면 지운다', async () => {
  const w = await world();
  const s = await sample(w);
  fail(await w.apply(w.ai, s.rev, [{ op: 'core.intent.edit', input: { edits: [{ find: '가', replace: '나' }] } }]), 'TARGET_NOT_FOUND');
  // 같은 요청에서 적고 고친다
  const set = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.intent.set', input: { text: '어린이가 읽는 여름 이야기.\n짧게 쓴다.' } },
      { op: 'core.intent.edit', input: { edits: [{ find: '여름', replace: '겨울' }] } },
    ]),
  );
  assert.deepEqual(await contentOf(w, INTENT_ID), { text: '어린이가 읽는 겨울 이야기.\n짧게 쓴다.' });
  assert.match(set.summary, /Work intent: 1 edit: "어린이가 읽는 겨울 이야기\.⏎짧게 쓴다\."$/);
  const many = fail(await w.apply(w.ai, set.revision, [{ op: 'core.intent.edit', input: { edits: [{ find: '이야기', replace: '글' }, { find: '.', replace: '!' }] } }]), 'INVALID_INPUT', 'edit_not_unique');
  assert.match(many.summary, /edits\[1\]: find matches 2 places/);
  assert.match(fail(await w.apply(w.ai, set.revision, [{ op: 'core.intent.edit', input: { edits: [{ find: '봄', replace: '가을' }] } }]), 'INVALID_INPUT', 'edit_not_found').summary, /read_concept/);
  fail(await w.apply(w.ai, set.revision, [{ op: 'core.intent.edit', input: {} }]), 'INVALID_INPUT', 'edits_invalid');
  assert.equal(await w.latest(), set.revision);
  assert.deepEqual(await contentOf(w, INTENT_ID), { text: '어린이가 읽는 겨울 이야기.\n짧게 쓴다.' });
  const r = ok(await w.apply(w.ai, set.revision, [{ op: 'core.intent.edit', input: { edits: [{ find: '.', replace: '!', all: true }] } }]));
  assert.equal((await contentOf(w, INTENT_ID)).text, '어린이가 읽는 겨울 이야기!\n짧게 쓴다!');
  assert.match(r.summary, /\(2 places\)$/);
  const cleared = ok(await w.apply(w.ai, r.revision, [{ op: 'core.intent.edit', input: { edits: [{ find: '어린이가 읽는 겨울 이야기!\n짧게 쓴다!', replace: '' }] } }]));
  assert.equal(cleared.summary, 'Cleared the work intent');
  assert.equal(await contentOf(w, INTENT_ID), undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('describe_document 의 코어 조작에 core.memo.edit 와 core.intent.edit 가 있다', async () => {
  const ops = CORE_OPERATION_DESCRIPTIONS.map((o) => o.op);
  assert.deepEqual(ops, ['core.memo.add', 'core.memo.edit', 'core.memo.update', 'core.memo.remove', 'core.link.add', 'core.link.update', 'core.link.remove', 'core.intent.set', 'core.intent.edit', 'core.brief.set', 'core.brief.edit', 'core.question.add', 'core.question.answer', 'core.question.accept', 'core.question.remove']);
  const w = await world();
  const d = (await w.reads.describeDocument(w.ai)) as { operations: Array<{ op: string }> };
  assert.ok(d.operations.some((o) => o.op === 'core.memo.edit'));
  assert.ok(d.operations.some((o) => o.op === 'core.intent.edit'));
});
