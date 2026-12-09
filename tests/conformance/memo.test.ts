// 코어 메모함, 작업 의도, 스티커(029 10절의 시험).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson } from '@aic/protocol';
import { Auth, Engine, makePlugin, openStorage, Reads } from '../../packages/core/src/index.ts';
import { fail, ok, runner, sample, world, type World } from './helpers.ts';

type W = World;
const common = async (w: W, id: string) => (await w.tx(async (t) => (await w.engine.history.commonState(t)).get(id))) as any;
const viewOf = async (w: W, who: { participant: string }, id: string) => (await w.tx(async (t) => (await w.engine.history.view(t, who.participant)).get(id))) as any;

/** 메모 하나와 그 메모의 스티커 하나를 만들고 사람이 합친 상태. */
async function withSticker(w: W, s: Awaited<ReturnType<typeof sample>>, text = '메모') {
  const m = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', as: '$m', input: { text } },
      { op: 'sticker.add', as: '$st', input: { memo: '$m', target: s.$장면1 } },
    ]),
  );
  const h = ok(await w.apply(w.human, m.revision, [{ op: 'node.add', input: { name: '사람' } }]));
  return { memo: m.ids.$m, sticker: m.ids.$st, m, h };
}

test('core.memo.add 다음 sticker.add 를 임시 이름으로 이으면 한 revision 이고, 메모는 owner 가 없고 스티커는 p1 이다', async () => {
  const w = await world();
  const s = await sample(w);
  const r = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', as: '$m', input: { text: '생각' } },
      { op: 'sticker.add', as: '$st', input: { memo: '$m', target: s.$장면1 } },
    ]),
  );
  const changes = await w.tx(async (t) => await t.changesOf(r.revision));
  assert.deepEqual(changes.map((c) => [c.record, c.owner]), [
    [r.ids.$m, null],
    [r.ids.$st, 'p1'],
  ]);
  assert.equal(r.ids.$m, 'memo1');
  assert.equal((await viewOf(w, w.ai, r.ids.$st)).content.memo, 'memo1');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('line.add 와 core.memo.remove 를 한 요청으로 보내면 한 revision 이고, 뒤 조작이 실패하면 둘 다 없다', async () => {
  const w = await world();
  const s = await sample(w);
  const m = ok(await w.apply(w.ai, s.rev, [{ op: 'core.memo.add', as: '$m', input: { text: '영희는 늦는다' } }]));
  const memo = m.ids.$m;
  const bad = fail(
    await w.apply(w.ai, m.revision, [
      { op: 'line.add', input: { parent: s.$장면1, text: '[영희](n3)는 늦는다' } },
      { op: 'core.memo.remove', input: { memo: 'memo99' } },
    ]),
    'TARGET_NOT_FOUND',
  );
  assert.match(bad.summary, /Operation 2 \(core\.memo\.remove\)/);
  assert.equal(await w.latest(), m.revision);
  const r = ok(
    await w.apply(w.ai, m.revision, [
      { op: 'line.add', input: { parent: s.$장면1, text: '[영희](n3)는 늦는다' } },
      { op: 'core.memo.remove', input: { memo } },
    ]),
  );
  assert.deepEqual((await w.tx(async (t) => await t.changesOf(r.revision))).map((c) => c.record).sort(), ['l4', memo].sort());
  assert.equal(await viewOf(w, w.ai, memo), undefined);
});

// 코어의 규칙을 시험하려고 일부러 잘못 만든 플러그인
function fakePlugin(opts: { coreOp?: boolean; initPrefix?: string } = {}) {
  const code = `
    globalThis.__aicPlugin = {
      describe: () => ({ id: 'fake', version: '1.0.0', title: '가짜', markGuide: '', aiGuide: '', operations: [
        { op: 'fake.add', input: {}, summary: '' },
        ${opts.coreOp ? "{ op: 'core.memo.add', input: {}, summary: '' }," : ''}
      ] }),
      initialize: () => ${opts.initPrefix ? `[{ id: '$i', type: 'thing', prefix: '${opts.initPrefix}', after: {} }]` : '[]'},
      plan: (state, op, ctx) => {
        if (op.op === 'fake.add') return { changes: [{ id: op.as || ('$~' + ctx.stepIndex + '.0'), type: 'thing', prefix: 't', after: { v: 1 } }], summary: 'add' };
        if (op.op === 'fake.touch') return { changes: [{ id: op.input.id, type: 'memo', after: { text: ['x'] } }], summary: 'touch' };
        if (op.op === 'fake.prefix') return { changes: [{ id: '$x', type: 'thing', prefix: (op.input && op.input.prefix) || 'memo', after: {} }], summary: 'prefix' };
        return { error: 'INVALID_INPUT', summary: 'no' };
      },
      validate: () => [],
      project: () => ({ text: '', json: {}, scopeLabel: '' }),
      extractRefs: () => [],
      resolveTarget: () => ({ found: false }),
    };`;
  return makePlugin({ id: 'fake', version: '1.0.0', dataVersion: 1, logic: 'x.js' }, code);
}

async function fakeWorld(plugin = fakePlugin()) {
  const storage = await openStorage('sqlite::memory:');
  await new Auth(storage).ensureDefaults();
  const engine = new Engine(storage, runner, new Map([[plugin.manifest.id, plugin]]));
  return { storage, engine };
}

test('플러그인이 코어 record 를 바꾸거나 memo 앞 글자로 record 를 만들려 하면 PLUGIN_FAILURE 다', async () => {
  const { engine } = await fakeWorld();
  const ai = { documentId: 'd', participant: 'ai-1' };
  const made = await engine.createDocument({ participant: 'ai-1' }, { title: '가짜', plugin: 'fake', documentId: 'd' });
  const m = ok(await engine.apply(ai, { requestId: 'f1', base: made.revision, steps: [{ op: 'core.memo.add', input: { text: '메모' } }] }));
  fail(await engine.apply(ai, { requestId: 'f2', base: m.revision, steps: [{ op: 'fake.touch', input: { id: 'memo1' } }] }), 'PLUGIN_FAILURE');
  fail(await engine.apply(ai, { requestId: 'f3', base: m.revision, steps: [{ op: 'fake.prefix' }] }), 'PLUGIN_FAILURE');
  // 같은 요청에서 코어가 만든 임시 이름의 record 도 플러그인은 바꾸지 못한다
  fail(
    await engine.apply(ai, {
      requestId: 'f4',
      base: m.revision,
      steps: [
        { op: 'core.memo.add', as: '$m', input: { text: '새 메모' } },
        { op: 'fake.touch', input: { id: '$m' } },
      ],
    }),
    'PLUGIN_FAILURE',
  );
  ok(await engine.apply(ai, { requestId: 'f5', base: m.revision, steps: [{ op: 'fake.add' }] }));
  // 처음 record 도 같은 검사를 받는다
  const bad = await fakeWorld(fakePlugin({ initPrefix: 'memo' }));
  await assert.rejects(() => bad.engine.createDocument({ participant: 'ai-1' }, { title: '가짜', plugin: 'fake' }), /reserved/);
  const bad1 = await fakeWorld(fakePlugin({ initPrefix: 'memo1' }));
  await assert.rejects(() => bad1.engine.createDocument({ participant: 'ai-1' }, { title: '가짜', plugin: 'fake' }), /reserved/);
});

test('앞 글자가 memo1 이어도 할당된 실제 id 가 memo11 이면 거절하고, 다른 앞 글자의 id 와 겹쳐도 거절한다', async () => {
  // Sol 리뷰(evt_8f65aead0a594e38b268b304ff937609) 3번의 재현
  const { engine, storage } = await fakeWorld();
  const ai = { documentId: 'd', participant: 'ai-1' };
  const made = await engine.createDocument({ participant: 'ai-1' }, { title: '가짜', plugin: 'fake', documentId: 'd' });
  const ten = ok(await engine.apply(ai, { requestId: 'p0', base: made.revision, steps: Array.from({ length: 11 }, () => ({ op: 'core.memo.add', input: { text: '메모' } })) }));
  fail(await engine.apply(ai, { requestId: 'p1', base: ten.revision, steps: [{ op: 'fake.prefix', input: { prefix: 'memo1' } }] }), 'PLUGIN_FAILURE');
  const next = ok(await engine.apply(ai, { requestId: 'p2', base: ten.revision, steps: [{ op: 'core.memo.add', input: { text: '열둘째' } }] }));
  assert.deepEqual(next.created, ['memo12']);
  // t 앞 글자로 t11 까지 만든 뒤 t1 앞 글자로 만들면 t11 이 겹친다
  const many = ok(await engine.apply(ai, { requestId: 'p3', base: next.revision, steps: Array.from({ length: 11 }, () => ({ op: 'fake.add' })) }));
  const f = fail(await engine.apply(ai, { requestId: 'p4', base: many.revision, steps: [{ op: 'fake.prefix', input: { prefix: 't1' } }] }), 'PLUGIN_FAILURE');
  assert.match(f.summary, /t11/);
  assert.equal((await storage.transaction('d', async (t) => (await engine.history.view(t, 'ai-1')).get('t11')))?.type, 'thing');
});

test('describe 에 core. 조작을 낸 플러그인은 불러올 때 거절한다', async () => {
  await assert.rejects(() => fakeWorld(fakePlugin({ coreOp: true })), /operation names the core reserved/);
});

test('메모에 [철수](n1) 를 쓰고 n1 을 지우면 메모는 그대로이고, 지워진 것으로 읽히며 알림이 간다', async () => {
  const w = await world();
  const s = await sample(w);
  const m = ok(await w.apply(w.ai, s.rev, [{ op: 'core.memo.add', as: '$m', input: { text: '[철수](n1)가 먼저 온다' } }]));
  const memo = m.ids.$m;
  const r = ok(await w.apply(w.ai, m.revision, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  assert.deepEqual((await viewOf(w, w.ai, memo)).content, { text: [{ ref: 'n1', text: '철수' }, '가 먼저 온다'] });
  assert.equal(r.conflicts.length, 0);
  assert.deepEqual(
    r.notices.filter((n) => n.kind === 'ref_target_removed').map((n) => [n.record, (n.detail as any).target]),
    [[memo, 'n1']],
  );
  // 메모 칸을 고르지 않은 read_concept 는 메모의 처음만이다(rawdev 2026-12-09). 글 전체는 memos: 'all' 이다
  assert.ok((await w.reads.readConcept(w.ai, null, null, { memos: 'all' })).text.includes(`- (${memo}) [철수](n1, deleted node)가 먼저 온다`));
  const shownText = '[철수](n1, deleted node)가 먼저 온다';
  assert.ok((await w.concept(w.ai)).text.includes(`- (${memo}, ${[...shownText].length} chars) "${shownText}"`));
  const read = await w.reads.readMemos(w.ai);
  assert.equal(read.memos[0].display, '철수 (deleted node)가 먼저 온다');
  assert.deepEqual(read.memos[0].targets, [{ id: 'n1', deleted: true, type: 'node' }]);
  // 사람의 다음 요청에서 합쳐져도 부딪히지 않는다
  const h = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  assert.equal(h.conflicts.length, 0);
  assert.ok((await w.concept(w.human)).notices.some((n) => n.kind === 'ref_target_removed' && n.record === memo));
});

test('상대가 n1 을 지우는 동안 n1 을 가리키는 메모를 쓰면 합칠 때 부딪힘이 아니라 알림이다', async () => {
  const w = await world();
  const s = await sample(w);
  const h0 = ok(await w.apply(w.human, s.rev, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(await w.apply(w.ai, s.rev, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'core.memo.add', as: '$m', input: { text: '[철수](n1) 생각' } }]));
  const a = ok(await w.apply(w.ai, h1.revision, [{ op: 'node.add', input: { name: 'AI' } }]));
  assert.deepEqual(a.conflicts, []);
  assert.ok(a.notices.some((n) => n.kind === 'ref_target_removed' && n.record === h1.ids.$m), JSON.stringify(a.notices));
  assert.deepEqual((await common(w, h1.ids.$m)).content.text[0], { ref: 'n1', text: '철수' });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('없는 id 나 코어 record 를 메모에 쓰면 거절하고, 빈 표시 글자는 지금 이름으로 채운다', async () => {
  const w = await world();
  const s = await sample(w);
  fail(await w.apply(w.ai, s.rev, [{ op: 'core.memo.add', input: { text: '[누구](n99)' } }]), 'TARGET_NOT_FOUND');
  const m = ok(await w.apply(w.ai, s.rev, [{ op: 'core.memo.add', as: '$m', input: { text: '[](n1)와 [](' + s.$장면1 + ')' } }]));
  assert.deepEqual((await viewOf(w, w.ai, m.ids.$m)).content.text, [{ ref: 'n1', text: '철수' }, '와 ', { ref: s.$장면1, text: 'Scene 1' }]);
  fail(await w.apply(w.ai, m.revision, [{ op: 'core.memo.add', input: { text: `[메모](${m.ids.$m})` } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, m.revision, [{ op: 'core.memo.add', input: { text: '[화면](p1)' } }]), 'INVALID_INPUT');
});

test('스티커의 대상 줄을 지워도 스티커는 그대로이고 부딪히지 않는다', async () => {
  const w = await world();
  const s = await sample(w);
  let line = '';
  for (const id of s.result.created) {
    if (id.startsWith('l') && JSON.stringify((await viewOf(w, w.ai, id)).content).includes(s.$장면1)) {
      line = id;
      break;
    }
  }
  const m = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', as: '$m', input: { text: '이 줄' } },
      { op: 'sticker.add', as: '$st', input: { memo: '$m', target: line } },
    ]),
  );
  const r = ok(await w.apply(w.ai, m.revision, [{ op: 'line.remove', input: { line } }]));
  assert.equal((await viewOf(w, w.ai, m.ids.$st)).content.target, line);
  const body = (await w.concept(w.ai)).body as any;
  assert.equal(body.stickers[0].targetGone, true, '화면은 대상이 지워진 스티커를 그리지 않는다');
  assert.equal(r.conflicts.length, 0);
});

test('스티커가 있는 메모를 확인 없이 지우면 거절하고 목록을 주며, 합치기와 id 도 버린다. 확인하면 메모만 지운다', async () => {
  const w = await world();
  const s = await sample(w);
  const { memo, sticker, h } = await withSticker(w, s);
  const f = fail(
    await w.apply(w.ai, h.revision, [
      { op: 'core.memo.add', as: '$새', input: { text: '버려질 메모' } },
      { op: 'core.memo.remove', input: { memo } },
    ]),
    'INVALID_STATE',
    'memo_has_stickers',
  );
  assert.deepEqual(f.details, { memo, stickers: [{ id: sticker, owner: 'p1', target: s.$장면1 }] });
  assert.equal(f.latest, h.revision);
  assert.equal(await w.tx(async (t) => [...(await w.engine.history.commonState(t)).values()].some((r) => (r.content as any)?.name === '사람')), false, '합치기도 버려졌다');
  const next = ok(await w.apply(w.ai, h.revision, [{ op: 'core.memo.add', as: '$둘', input: { text: '둘째' } }]));
  assert.equal(next.ids.$둘, 'memo2', '거절된 요청의 id 는 다시 쓴다');
  fail(await w.apply(w.ai, next.revision, [{ op: 'core.memo.remove', input: { memo, confirm: true } }]), 'INVALID_STATE', 'memo_has_stickers');
  ok(await w.apply(w.ai, next.revision, [{ op: 'core.memo.remove', input: { memo, confirm: [sticker] } }]));
  assert.equal(await viewOf(w, w.ai, memo), undefined);
  assert.ok(await viewOf(w, w.ai, sticker), '스티커는 남는다');
  assert.match((await w.concept(w.ai)).text, new RegExp(`1 sticker of deleted memos: ${sticker} \\(${memo}\\)\\. It is not shown on the screen\\. Decide with the person whether to remove it`));
});

test('경고를 받은 뒤 스티커가 하나 늘면 옛 목록으로 확인해도 다시 경고한다', async () => {
  const w = await world();
  const s = await sample(w);
  const { memo, sticker, h } = await withSticker(w, s);
  const f1 = fail(await w.apply(w.ai, h.revision, [{ op: 'core.memo.remove', input: { memo } }]), 'INVALID_STATE', 'memo_has_stickers');
  const h2 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'sticker.add', as: '$둘', input: { memo, target: s.$장면2 } }]));
  const f2 = fail(await w.apply(w.ai, h2.revision, [{ op: 'core.memo.remove', input: { memo, confirm: [sticker] } }]), 'INVALID_STATE', 'memo_has_stickers');
  assert.equal((f1.details as any).stickers.length, 1);
  assert.deepEqual((f2.details as any).stickers.map((x: any) => x.id), [sticker, h2.ids.$둘].sort());
  ok(await w.apply(w.ai, h2.revision, [{ op: 'core.memo.remove', input: { memo, confirm: (f2.details as any).stickers.map((x: any) => x.id) } }]));
});

test('같은 요청의 앞에서 붙인 스티커는 경고에 들고, 앞에서 뗀 스티커는 들지 않는다', async () => {
  const w = await world();
  const s = await sample(w);
  const { memo, sticker, h } = await withSticker(w, s);
  // sticker.add(memo) 다음 core.memo.remove(memo): 요청 전체 거절
  fail(
    await w.apply(w.ai, h.revision, [
      { op: 'sticker.add', input: { memo, target: s.$장면2 } },
      { op: 'core.memo.remove', input: { memo, confirm: [sticker] } },
    ]),
    'INVALID_STATE',
    'memo_has_stickers',
  );
  // core.memo.add($m) 다음 sticker.add($m) 다음 core.memo.remove($m): 요청 전체 거절
  fail(
    await w.apply(w.ai, h.revision, [
      { op: 'core.memo.add', as: '$m', input: { text: '잠깐' } },
      { op: 'sticker.add', input: { memo: '$m' } },
      { op: 'core.memo.remove', input: { memo: '$m' } },
    ]),
    'INVALID_STATE',
  );
  // sticker.remove(st) 다음 core.memo.remove(memo): 경고 없이 지워진다
  ok(
    await w.apply(w.ai, h.revision, [
      { op: 'sticker.remove', input: { sticker } },
      { op: 'core.memo.remove', input: { memo } },
    ]),
  );
});

test('n1 을 지운 뒤 n1 을 가리키는 메모를 고치려면 표시를 보통 글로 바꾸거나 n1 을 되살려야 한다', async () => {
  const w = await world();
  const s = await sample(w);
  const m = ok(await w.apply(w.ai, s.rev, [{ op: 'core.memo.add', as: '$m', input: { text: '[철수](n1) 처음' } }]));
  const memo = m.ids.$m;
  const removed = ok(await w.apply(w.ai, m.revision, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  // 읽은 그대로 다른 글만 고쳐 보낸다
  fail(await w.apply(w.ai, removed.revision, [{ op: 'core.memo.update', input: { memo, text: '[철수](n1, 지워진 node) 고침' } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, removed.revision, [{ op: 'core.memo.update', input: { memo, text: '[철수](n1) 고침' } }]), 'TARGET_NOT_FOUND');
  const plain = ok(await w.apply(w.ai, removed.revision, [{ op: 'core.memo.update', input: { memo, text: '철수 고침' } }]));
  const back = ok(await w.engine.restore(w.ai, { requestId: 'n1-back', base: plain.revision, to: m.revision, records: [s.$철수] }));
  ok(await w.apply(w.ai, back.revision, [{ op: 'core.memo.update', input: { memo, text: '[철수](n1) 다시' } }]));
});

test('메모를 지운 뒤 남은 스티커를 옮기거나 다시 붙이면 거절하고, 메모를 되살리면 통과하며 스티커가 다시 보인다', async () => {
  const w = await world();
  const s = await sample(w);
  const { memo, sticker, h } = await withSticker(w, s);
  const gone = ok(await w.apply(w.ai, h.revision, [{ op: 'core.memo.remove', input: { memo, confirm: [sticker] } }]));
  fail(await w.apply(w.ai, gone.revision, [{ op: 'sticker.move', input: { sticker, position: [2, 2] } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, gone.revision, [{ op: 'sticker.attach', input: { sticker, target: s.$장면2 } }]), 'TARGET_NOT_FOUND');
  assert.equal((await w.reads.readMemos(w.ai, [memo])).memos[0].deleted, true);
  const back = ok(await w.engine.restore(w.ai, { requestId: 'memo-back', base: gone.revision, to: h.revision, records: [memo] }));
  assert.equal((await w.reads.readMemos(w.ai, [memo])).memos[0].stickers, 1);
  assert.doesNotMatch((await w.concept(w.ai)).text, /stickers of deleted memos/);
  ok(await w.apply(w.ai, back.revision, [{ op: 'sticker.move', input: { sticker, position: [2, 2] } }]));
});

test('메모를 쓰고 같은 요청에서 그 대상을 지우면 거절한다', async () => {
  const w = await world();
  const s = await sample(w);
  fail(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', input: { text: '[철수](n1) 생각' } },
      { op: 'node.remove', input: { node: s.$철수 } },
    ]),
    'TARGET_NOT_FOUND',
  );
});

test('지워진 대상을 가리키는 쪽을 take 로 고르면 거절하고, 끊긴 참조를 뺀 내용으로 보정하면 통과한다', async () => {
  const w = await world();
  const s = await sample(w);
  const m = ok(await w.apply(w.ai, s.rev, [{ op: 'core.memo.add', as: '$m', input: { text: '글' } }]));
  const memo = m.ids.$m;
  const h0 = ok(await w.apply(w.human, m.revision, [{ op: 'node.add', input: { name: '사람' } }]));
  const a1 = ok(await w.apply(w.ai, m.revision, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  ok(await w.apply(w.ai, a1.revision, [{ op: 'core.memo.update', input: { memo, text: 'AI 글' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'core.memo.update', input: { memo, text: '[철수](n1) 사람 글' } }]));
  const a3 = ok(await w.apply(w.ai, h1.revision, [{ op: 'node.add', input: { name: 'AI' } }]));
  const c = a3.conflicts.find((x) => x.record === memo)!;
  assert.equal(c.reason, 'same_record');
  fail(await w.apply(w.ai, (await w.concept(w.ai)).base, [], { resolves: [c.id], take: 'theirs' }), 'TARGET_NOT_FOUND');
  ok(
    await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'core.memo.update', input: { memo, text: '철수 사람 글' } }], {
      resolves: [c.id],
      chosenByHuman: '철수는 지웠으니 글로만 남겨',
    }),
  );
  assert.deepEqual((await common(w, memo)).content.text, ['철수 사람 글']);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('역슬래시로 감싼 \\[철수](n1) 는 참조가 되지 않고, AI 읽기로 받아 그대로 보내면 같은 글로 돌아온다', async () => {
  const w = await world();
  const s = await sample(w);
  const m = ok(await w.apply(w.ai, s.rev, [{ op: 'core.memo.add', as: '$m', input: { text: '\\[철수](n1) 와 a\\\\b 와 ]' } }]));
  const memo = m.ids.$m;
  assert.deepEqual((await viewOf(w, w.ai, memo)).content.text, ['[철수](n1) 와 a\\b 와 ]']);
  assert.deepEqual(await w.tx(async (t) => (await t.refsOfRevision(m.revision)).filter((r) => r.from === memo)), []);
  const line = (await w.reads.readConcept(w.ai, null, null, { memos: 'all' })).text.split('\n').find((l) => l.startsWith(`- (${memo}) `))!;
  const shown = line.slice(`- (${memo}) `.length);
  assert.equal(shown, '\\[철수\\](n1) 와 a\\\\b 와 \\]');
  const again = ok(await w.apply(w.ai, m.revision, [{ op: 'core.memo.update', input: { memo, text: shown } }]));
  assert.deepEqual(await w.tx(async (t) => await t.changesOf(again.revision)), [], '같은 글이라 바뀐 것이 없다');
});

test('상대의 아직 합쳐지지 않은 메모와 스티커를 readMemos 와 withOthers 가 같은 상태로 보여 준다', async () => {
  const w = await world();
  const s = await sample(w);
  const h1 = ok(
    await w.apply(w.human, s.rev, [
      { op: 'core.memo.add', as: '$m', input: { text: '사람의 메모' } },
      { op: 'sticker.add', as: '$st', input: { memo: '$m', target: s.$장면1 } },
    ]),
  );
  const memo = h1.ids.$m;
  const c1 = await w.concept(w.ai);
  const read1 = await w.reads.readMemos(w.ai);
  assert.equal(read1.base, c1.base);
  assert.deepEqual(read1.memos.map((x) => [x.id, x.display, x.lastEditor, x.stickers]), [[memo, '사람의 메모', 'Person', 1]]);
  assert.deepEqual((c1.withOthers as any).stickers.map((x: any) => x.memo), [memo]);
  assert.equal((c1.withOthers as any).memos, undefined, '플러그인의 화면에는 코어 record 가 넘어가지 않는다');
  const pendingMemo = c1.othersPending.flatMap((p) => p.changes).find((x) => x.record === memo)!;
  assert.equal(pendingMemo.owner, null);
  assert.equal(c1.memos.length, 0, 'AI 자신의 상태에는 아직 없다');

  ok(await w.apply(w.human, h1.revision, [{ op: 'core.memo.update', input: { memo, text: '고친 메모' } }]));
  assert.equal((await w.reads.readMemos(w.ai)).memos[0].display, '고친 메모');
  ok(
    await w.apply(w.human, (await w.concept(w.human)).base, [
      { op: 'sticker.remove', input: { sticker: h1.ids.$st } },
      { op: 'core.memo.remove', input: { memo } },
    ]),
  );
  assert.deepEqual((await w.reads.readMemos(w.ai, [memo])).memos, [{ id: memo, deleted: true }]);
  assert.deepEqual(((await w.concept(w.ai)).withOthers as any).stickers, []);
});

test('readConcept 와 readMemos 사이에 revision 이 바뀌면 base 가 달라 화면이 다시 읽는다', async () => {
  const w = await world();
  const s = await sample(w);
  const c = await w.concept(w.human);
  ok(await w.apply(w.ai, s.rev, [{ op: 'core.memo.add', input: { text: '사이에 생김' } }]));
  assert.notEqual((await w.reads.readMemos(w.human)).base, c.base);
});

test('플러그인을 불러오지 못하는 작업에서도 메모를 쓰고 읽는다. 빈 표시 글자만 거절한다', async () => {
  const w = await world();
  const s = await sample(w);
  const bare = new Engine(w.storage, runner, new Map());
  const reads = new Reads(bare);
  fail(await bare.apply(w.ai, { requestId: 'p-0', base: s.rev, steps: [{ op: 'node.add', input: { name: '안 됨' } }] }), 'INCOMPATIBLE_VERSION');
  const r = ok(await bare.apply(w.ai, { requestId: 'p-1', base: s.rev, steps: [{ op: 'core.memo.add', input: { text: '[철수](n1) 는 그대로' } }] }));
  const r2 = ok(await bare.apply(w.ai, { requestId: 'p-2', base: r.revision, steps: [{ op: 'core.intent.set', input: { text: '플러그인 없이도' } }] }));
  const read = await reads.readMemos(w.ai);
  assert.deepEqual(read.memos.map((m) => m.display), ['철수 는 그대로']);
  assert.equal(read.intent?.text, '플러그인 없이도');
  fail(await bare.apply(w.ai, { requestId: 'p-3', base: r2.revision, steps: [{ op: 'core.memo.add', input: { text: '[](n1)' } }] }), 'INCOMPATIBLE_VERSION');
  await assert.rejects(() => reads.readConcept(w.ai), /Plugin/);
});

test('메모의 글을 둘이 다르게 고치면 같은 record 의 부딪힘이고, 보정은 코어 계산기가 한다', async () => {
  const w = await world();
  const s = await sample(w);
  const { memo, h } = await withSticker(w, s, '처음');
  ok(await w.apply(w.ai, h.revision, [{ op: 'core.memo.update', input: { memo, text: 'AI 글' } }]));
  const h1 = ok(await w.apply(w.human, h.revision, [{ op: 'core.memo.update', input: { memo, text: '사람 글' } }]));
  const h2 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '다음' } }]));
  const c = h2.conflicts.find((x) => x.record === memo)!;
  assert.equal(c.reason, 'same_record');
  ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'core.memo.update', input: { memo, text: '사람 글과 AI 글' } }], { resolves: [c.id] }));
  assert.deepEqual((await common(w, memo)).content.text, ['사람 글과 AI 글']);
  assert.equal((await common(w, memo)).owner, null);
  assert.ok(h1);
});

test('작업 의도는 하나다. 빈 글이면 지우고, 다시 적으면 intent1 이며, 처음으로 restore 하면 사라진다', async () => {
  const w = await world();
  const s = await sample(w);
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'core.intent.set', input: { text: '철수의 성장 이야기' } }]));
  const b = ok(await w.apply(w.ai, a.revision, [{ op: 'core.intent.set', input: { text: '철수와 영희의 우정' } }]));
  assert.deepEqual((await w.tx(async (t) => await t.changesOf(b.revision))).map((c) => [c.record, c.owner]), [['intent1', null]]);
  assert.match((await w.concept(w.ai)).text, /Work intent: 철수와 영희의 우정 \(last written by AI, h\d+\)/);
  const c = ok(await w.apply(w.ai, b.revision, [{ op: 'core.intent.set', input: { text: '' } }]));
  assert.equal(await viewOf(w, w.ai, 'intent1'), undefined);
  assert.doesNotMatch((await w.concept(w.ai)).text, /작업 의도:/);
  const d = ok(await w.apply(w.ai, c.revision, [{ op: 'core.intent.set', input: { text: '[철수](n1) 는 참조가 아니다' } }]));
  assert.deepEqual((await viewOf(w, w.ai, 'intent1')).content, { text: '[철수](n1) 는 참조가 아니다' });
  assert.deepEqual(await w.tx(async (t) => await t.refsOfRevision(d.revision)), []);
  const r = ok(await w.engine.restore(w.ai, { requestId: 'to-first', base: d.revision, to: w.first }));
  assert.equal(await viewOf(w, w.ai, 'intent1'), undefined);
  assert.ok(r.revision);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('n1 이 restore 나 보정으로 사라져도 직접 지울 때와 같은 알림을 낸다', async () => {
  // restore
  const w = await world();
  const s = await sample(w);
  const add = ok(await w.apply(w.ai, s.rev, [{ op: 'node.add', as: '$새', input: { name: '새 인물' } }]));
  const m = ok(await w.apply(w.ai, add.revision, [{ op: 'core.memo.add', as: '$m', input: { text: `[새 인물](${add.ids.$새})` } }]));
  const r = ok(await w.engine.restore(w.ai, { requestId: 'rs', base: m.revision, to: s.rev, records: [add.ids.$새] }));
  assert.deepEqual(r.notices.filter((n) => n.kind === 'ref_target_removed').map((n) => n.record), [m.ids.$m]);

  // 보정: 사람이 AI 의 삭제를 고른다
  const w2 = await world();
  const s2 = await sample(w2);
  const m2 = ok(await w2.apply(w2.ai, s2.rev, [{ op: 'core.memo.add', as: '$m', input: { text: '[철수](n1)' } }]));
  const h0 = ok(await w2.apply(w2.human, m2.revision, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(await w2.apply(w2.ai, m2.revision, [{ op: 'node.remove', input: { node: s2.$철수 } }]));
  const h1 = ok(await w2.apply(w2.human, h0.revision, [{ op: 'node.update', input: { node: s2.$철수, note: '사람의 설명' } }]));
  const a2 = ok(await w2.apply(w2.ai, h1.revision, [{ op: 'node.add', input: { name: 'AI' } }]));
  const c = a2.conflicts.find((x) => x.record === s2.$철수)!;
  const fixed = ok(await w2.apply(w2.human, (await w2.concept(w2.human)).base, [], { resolves: [c.id], take: 'theirs' }));
  assert.deepEqual(fixed.notices.filter((n) => n.kind === 'ref_target_removed').map((n) => n.record), [m2.ids.$m]);
  assert.ok((await w2.concept(w2.ai)).notices.some((n) => n.kind === 'ref_target_removed' && n.record === m2.ids.$m), '다른 참여자에게도 남는다');
});

test('결정성: 코어 조작이 섞인 요청도 같은 입력에 같은 결과를 낸다', async () => {
  const run = async () => {
    const w = await world();
    const s = await sample(w);
    const r = await w.apply(w.ai, s.rev, [
      { op: 'core.intent.set', input: { text: '의도' } },
      { op: 'core.memo.add', as: '$m', input: { text: '[](n1) 와 \\[글자\\]' } },
      { op: 'sticker.add', input: { memo: '$m', target: s.$장면1 } },
      { op: 'line.add', input: { parent: s.$장면1, text: '[철수](n1)가 온다' } },
    ]);
    const { requestId: _r, ...rest } = r as any;
    return canonicalJson({ r: rest, state: await w.tx(async (t) => [...(await w.engine.history.view(t, w.ai.participant)).values()].map(({ rev: _rev, ...x }) => x)) });
  };
  assert.equal(await run(), await run());
});
