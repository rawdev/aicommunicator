// plugin-story 의 조작과 검사(017 8.1절), 결정성(8.3절), 그리고 참여자 하나의 apply 와 restore(9절 4번).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson } from '@aic/protocol';
import { CORE_EXTRACTOR, snapshotOf } from '../../packages/core/src/index.ts';
import { fail, ok, runner, sample, story, world, type World } from './helpers.ts';

const content = async (w: World, who: 'ai' | 'human', id: string) =>
  (await w.tx(async (t) => (await w.engine.history.view(t, who === 'ai' ? w.ai.participant : w.human.participant)).get(id)?.content)) as Record<string, any> | undefined;

test('임시 이름과 응답: 새 id 를 모두 돌려주고 요약에 임시 이름이 남지 않는다', async () => {
  const w = await world();
  const s = await sample(w);
  assert.deepEqual(Object.keys(s.result.ids).sort(), ['$냇가', '$사실', '$영희', '$장면1', '$장면2', '$철수'].sort());
  assert.ok(s.result.created.includes(s.$철수));
  assert.ok(s.result.created.some((id) => id.startsWith('l')), '임시 이름이 없는 글 줄의 id 도 돌려준다');
  assert.ok(s.result.created.some((id) => id.startsWith('r')));
  assert.equal(s.$철수, 'n1');
  assert.ok(!s.result.summary.includes('$'), s.result.summary);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  const text = (await w.concept(w.ai)).text;
  assert.match(text, /\[철수\]\(n1\) \* 인물/);
  assert.match(text, /\[Scene 1\]\(s\d+\) 에서 떠올린다/);
  assert.match(text, /base revision h2/);
});

test('요청 하나는 모두 저장되거나 모두 거절된다', async () => {
  const w = await world();
  const s = await sample(w);
  const before = await w.latest();
  const f = fail(
    await w.apply(w.ai, s.rev, [
      { op: 'node.add', as: '$새', input: { name: '새 인물' } },
      { op: 'line.update', input: { line: 'l999', text: '없는 줄' } },
    ]),
    'TARGET_NOT_FOUND',
  );
  assert.match(f.summary, /Operation 2/);
  assert.equal(await w.latest(), before);
  assert.equal(await content(w, 'ai', 'n4'), undefined);
  // 조작이 없으면 합치기만 하고 아무것도 바꾸지 않는다(032 26절)
  const mergeOnly = await w.apply(w.ai, s.rev, []);
  assert.equal(mergeOnly.ok, true, JSON.stringify(mergeOnly));
  assert.equal(await content(w, 'ai', 'n4'), undefined);
  fail(await w.apply(w.ai, s.rev, [{ op: 'nope.nope' }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, s.rev, [{ op: 'line.add', input: { parent: s.$사실, text: '[없음](n99) 이 있다' } }]), 'TARGET_NOT_FOUND');
  fail(
    await w.apply(w.ai, s.rev, [
      { op: 'node.add', as: '$가', input: { name: '가' } },
      { op: 'node.add', as: '$가', input: { name: '나' } },
    ]),
    'INVALID_INPUT',
  );
  fail(await w.apply(w.ai, s.rev, [{ op: 'relation.add', input: { a: s.$철수, b: s.$철수 } }]), 'INVALID_INPUT');
});

test('임시 이름과 똑같은 보통 글은 조용히 바뀌지 않고 거절된다', async () => {
  const w = await world();
  const s = await sample(w);
  fail(
    await w.apply(w.ai, s.rev, [
      { op: 'node.add', as: '$가', input: { name: '$가' } },
    ]),
    'INVALID_INPUT',
  );
  fail(
    await w.apply(w.ai, s.rev, [
      { op: 'node.add', as: '$가', input: { name: '가' } },
      { op: 'line.add', input: { parent: s.$사실, text: '$가' } },
    ]),
    'INVALID_INPUT',
  );
});

test('[그](n1) 저장 뒤 다시 읽고 이름을 바꾸면 그 글자와 id 가 모두 남는다', async () => {
  const w = await world();
  const s = await sample(w);
  const r = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'line.add', input: { parent: s.$사실, text: '[그](n1)는 [철수](n1)다' } },
    ]),
  );
  const line = r.created[0];
  assert.deepEqual((await content(w, 'ai', line))!.text, [{ node: 'n1', text: '그' }, '는 ', { node: 'n1' }, '다']);
  assert.ok(r.notices.some((n) => n.kind === 'display_text_differs' && n.record === line));
  const r2 = ok(await w.apply(w.ai, r.revision, [{ op: 'node.update', input: { node: 'n1', name: '철호' } }]));
  assert.equal(r2.notices.filter((n) => n.kind === 'display_text_differs').length, 0, '알림은 생길 때 한 번만');
  const text = (await w.concept(w.ai)).text;
  assert.ok(text.includes(`${line} *: [그](n1)는 [철호](n1)다`), text);
});

test('node 를 지우면 글 줄의 표시는 보통 글이 되고 relation 은 함께 지워진다. 메모와 스티커는 그대로다', async () => {
  const w = await world();
  const s = await sample(w);
  const m = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', as: '$m', input: { text: '[그](n1)와 [철수](n1)' } },
      { op: 'sticker.add', as: '$st', input: { memo: '$m', target: s.$철수 } },
    ]),
  );
  const r = ok(await w.apply(w.ai, m.revision, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  const v = await w.tx(async (t) => await w.engine.history.view(t, w.ai.participant));
  assert.equal(v.has(s.$철수), false);
  assert.equal([...v.values()].filter((x) => x.type === 'relation').length, 0);
  const line = [...v.values()].find((x) => x.type === 'line' && JSON.stringify(x.content).includes('열 살'))!;
  assert.deepEqual((line.content as any).text, ['열 살 여름, 철수는 ', { node: s.$냇가 }, '에서 혼자 놀았다']);
  assert.deepEqual((v.get(m.ids.$m)!.content as any).text, [{ ref: 'n1', text: '그' }, '와 ', { ref: 'n1', text: '철수' }]);
  assert.equal(v.get(m.ids.$m)!.owner, null);
  assert.deepEqual(v.get(m.ids.$st)!.content, { memo: m.ids.$m, target: s.$철수, basis: 'target', pos: [1, 0] });
  assert.deepEqual((await w.tx(async (t) => await t.changesOf(r.revision))).map((c) => c.record).filter((id) => id === m.ids.$m || id === m.ids.$st), []);
  assert.match((await w.concept(w.ai)).text, /\[그\]\(n1, deleted node\)와 \[철수\]\(n1, deleted node\)/);
  assert.equal((await w.reads.readMemos(w.human)).memos[0].display, '그 (deleted node)와 철수 (deleted node)');
});

test('장면을 지우면 글 줄이 함께 지워지고 틀 표시는 지울 때의 이름이 된다', async () => {
  const w = await world();
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'row.remove', input: { row: s.$장면1 } }]));
  assert.match(r.summary, /영희가 도착한다/);
  const v = await w.tx(async (t) => await w.engine.history.view(t, w.ai.participant));
  const line = [...v.values()].find((x) => x.type === 'line' && JSON.stringify(x.content).includes('떠올린다'))!;
  assert.deepEqual((line.content as any).text, ['Scene 1 에서 떠올린다']);
  assert.equal([...v.values()].filter((x) => x.type === 'line' && (x.content as any).parent === s.$장면1).length, 0);
});

test('장면을 옮겨도 다른 줄은 그대로이고, 글 속 표시는 새 번호로 보인다', async () => {
  const w = await world();
  const s = await sample(w);
  const before = (await content(w, 'ai', s.$장면1))!.order;
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'row.move', input: { row: s.$장면2, after: null } }]));
  assert.equal((await content(w, 'ai', s.$장면1))!.order, before);
  assert.deepEqual(r.created, []);
  const text = (await w.concept(w.ai)).text;
  const lines = text.split('\n');
  const idx = lines.findIndex((l) => l === 'Scenes');
  assert.ok(lines[idx + 1].startsWith(`1. (${s.$장면2})`), text);
  assert.ok(lines[idx + 1].includes(`[Scene 2](${s.$장면1})`), lines[idx + 1]);
  assert.ok(lines[idx + 2].startsWith(`2. (${s.$장면1})`), text);
  fail(await w.apply(w.ai, r.revision, [{ op: 'row.move', input: { row: s.$장면2 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, r.revision, [{ op: 'row.move', input: { row: s.$장면2, after: s.$사실 } }]), 'INVALID_INPUT');
});

test('같은 요청에서 만든 줄 뒤에 다시 줄을 넣어도 순서가 맞다', async () => {
  const w = await world();
  const s = await sample(w);
  const r = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'row.add', as: '$a', input: { list: 'scene', after: s.$장면1, lines: ['가', '나'] } },
      { op: 'row.add', as: '$b', input: { list: 'scene', after: '$a', lines: ['다'] } },
      { op: 'line.add', as: '$c', input: { parent: '$a', after: null, text: '맨 앞' } },
    ]),
  );
  const body = (await w.concept(w.ai)).body as any;
  assert.deepEqual(
    body.scenes.map((x: any) => x.id),
    [s.$장면1, r.ids.$a, r.ids.$b, s.$장면2],
  );
  assert.deepEqual(
    body.scenes[1].lines.map((l: any) => l.display),
    ['맨 앞', '가', '나'],
  );
});

test('스티커: 메모함의 메모를 붙이고, 옮기고, 떼어도 메모는 메모함에 남는다', async () => {
  const w = await world();
  const s = await sample(w);
  const r = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', as: '$m', input: { text: '영희가 늦는 이유를 못 정했다' } },
      { op: 'sticker.add', as: '$st', input: { memo: '$m', target: s.$장면1 } },
    ]),
  );
  const m = r.ids.$m;
  const st = r.ids.$st;
  assert.match(m, /^memo\d+$/);
  assert.match(st, /^st\d+$/);
  assert.deepEqual(await content(w, 'ai', st), { memo: m, target: s.$장면1, basis: 'target', pos: [1, 0] });
  const text = (await w.concept(w.ai)).text;
  assert.ok(text.includes(`(${st}) * memo ${m}, attached to [Scene 1](${s.$장면1})`), text);
  // 메모 칸을 고르지 않았으므로 메모는 글자 수와 글의 처음이다(rawdev 2026-12-09). 짧은 메모라 글이 다 보인다
  assert.ok(text.includes(`(${m}, ${[...'영희가 늦는 이유를 못 정했다'].length} chars) "영희가 늦는 이유를 못 정했다" [stickers ${st}: ${s.$장면1}]`), text);
  const all = (await w.reads.readConcept(w.ai, null, null, { memos: 'all' })).text;
  assert.ok(all.includes(`(${m}) 영희가 늦는 이유를 못 정했다 [stickers ${st}: ${s.$장면1}]`), all);

  const a = ok(await w.apply(w.ai, r.revision, [{ op: 'sticker.attach', input: { sticker: st } }]));
  assert.deepEqual(await content(w, 'ai', st), { memo: m, target: null, basis: 'canvas', pos: [0.95, 0.05] });
  const b = ok(await w.apply(w.ai, a.revision, [{ op: 'sticker.move', input: { sticker: st, position: [0.5, 0.5] } }]));
  assert.deepEqual((await content(w, 'ai', st))!.pos, [0.5, 0.5]);
  const c = ok(await w.apply(w.ai, b.revision, [{ op: 'sticker.remove', input: { sticker: st } }]));
  assert.equal(await content(w, 'ai', st), undefined);
  assert.ok(await content(w, 'ai', m), '메모는 메모함에 남는다');
  ok(await w.apply(w.ai, c.revision, [{ op: 'core.memo.remove', input: { memo: m } }]));
  assert.equal(await content(w, 'ai', m), undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('같은 요청에서 만들고 지운 것은 남지 않는다', async () => {
  const w = await world();
  const s = await sample(w);
  const r = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'node.add', as: '$잠깐', input: { name: '잠깐' } },
      { op: 'node.remove', input: { node: '$잠깐' } },
      { op: 'node.add', as: '$남음', input: { name: '남음' } },
    ]),
  );
  assert.deepEqual(r.ids, { $남음: r.created[0] });
  assert.equal(r.created.length, 1);
});

test('범위를 좁혀 읽으면 그 장면과 나오는 node, 사실 전체, 붙은 스티커와 그 범위에 닿은 메모를 준다', async () => {
  const w = await world();
  const s = await sample(w);
  const r = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', as: '$붙음', input: { text: '여기 붙음' } },
      { op: 'sticker.add', input: { memo: '$붙음', target: s.$장면1 } },
      { op: 'core.memo.add', as: '$다른', input: { text: '다른 곳' } },
      { op: 'sticker.add', input: { memo: '$다른', target: s.$장면2 } },
      { op: 'core.memo.add', as: '$영희', input: { text: '[영희](n3)의 마음' } },
      { op: 'core.memo.add', as: '$사실', input: { text: `[사실](${s.$사실}) 확인` } },
      { op: 'core.memo.add', as: '$냇가', input: { text: '[냇가](n2) 는 장면 1 에 없다' } },
    ]),
  );
  const v = await w.concept(w.ai, s.$장면1);
  const body = v.body as any;
  assert.deepEqual(body.nodes.map((x: any) => x.name), ['영희']);
  assert.equal(body.facts.length, 1);
  assert.deepEqual(body.scenes.map((x: any) => x.id), [s.$장면1]);
  assert.equal(body.stickers.length, 1);
  assert.equal(body.stickers[0].memo, r.ids.$붙음);
  assert.match(v.scope, /scenes/);
  assert.match(v.text, /3 memos touching this scope, 2 other memos/);
  // 메모 줄은 짧은 모양이다(- (id, 글자 수) "글의 처음"). id 다음이 쉼표다
  const memoLine = (k: string) => v.text.split('\n').some((l) => l.startsWith(`- (${r.ids[k]}, `));
  for (const k of ['$붙음', '$영희', '$사실']) assert.ok(memoLine(k), k);
  for (const k of ['$다른', '$냇가']) assert.ok(!memoLine(k), k);
  await assert.rejects(() => w.concept(w.ai, 'n99'), /Cannot find n99 on this screen/);
});

test('결정성: 같은 입력에 같은 결과를 낸다', async () => {
  const w = await world();
  const s = await sample(w);
  const snap = await w.tx(async (t) => snapshotOf(await w.engine.history.view(t, w.ai.participant))) as any;
  const ctx = { tempNames: ['$x'], stepIndex: 0 };
  const steps: Array<[string, Record<string, unknown>]> = [
    ['node.add', { name: '가' }],
    ['node.update', { node: s.$철수, name: '나' }],
    ['node.remove', { node: s.$철수 }],
    ['relation.add', { a: s.$철수, b: s.$영희 }],
    ['row.add', { list: 'scene', after: s.$장면1, lines: ['글'] }],
    ['row.move', { row: s.$장면2, after: null }],
    ['row.update', { row: s.$장면2, title: '제목' }],
    ['row.remove', { row: s.$장면1 }],
    ['line.add', { parent: s.$사실, text: '글' }],
    ['sticker.add', { memo: 'memo1', target: s.$장면1 }],
  ];
  for (const [op, input] of steps) {
    const a = runner.call(story, 'plan', [snap, { op, input }, ctx]);
    const b = runner.call(story, 'plan', [snap, { op, input }, ctx]);
    assert.equal(canonicalJson(a), canonicalJson(b), op);
    assert.ok(!('error' in a), `${op}: ${JSON.stringify(a)}`);
  }
  const ids = Object.keys(snap.records);
  assert.equal(canonicalJson(runner.call(story, 'validate', [snap, ids])), canonicalJson(runner.call(story, 'validate', [snap, ids])));
  assert.equal(canonicalJson(runner.call(story, 'project', [snap, null, []])), canonicalJson(runner.call(story, 'project', [snap, null, []])));
  for (const id of ids) {
    if (snap.records[id].type === 'instance') continue;
    assert.equal(canonicalJson(runner.call(story, 'extractRefs', [snap.records[id]])), canonicalJson(runner.call(story, 'extractRefs', [snap.records[id]])));
  }
});

test('refindex: 색인이 원본에서 다시 만든 것과 같고, 맞는 추출기가 없으면 덮어쓰지 않고 알린다', async () => {
  const w = await world();
  const s = await sample(w);
  const m = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', as: '$m', input: { text: '[철수](n1)' } },
      { op: 'sticker.add', input: { memo: '$m', target: s.$장면1 } },
    ]),
  );
  await w.tx(async (t) => {
    assert.deepEqual(await w.engine.refs.rebuild(t, runner, story), { ok: true, differences: [] });
    const refs = (await t.refsOfRevision(s.rev)).filter((r) => r.kind !== 'owner');
    assert.ok(refs.some((r) => r.kind === 'node_mark' && r.to === s.$철수));
    assert.ok(refs.every((r) => r.extractorVersion === story.extractorVersion));
    // 코어 record 의 참조는 코어가 뽑고 늘 무르다
    const memoRefs = (await t.refsOfRevision(m.revision)).filter((r) => r.from === m.ids.$m);
    assert.deepEqual(memoRefs.map((r) => [r.kind, r.to, r.soft, r.extractorVersion]), [['memo_mark', 'n1', true, CORE_EXTRACTOR]]);
    const stickerRefs = (await t.refsOfRevision(m.revision)).filter((r) => r.kind.startsWith('sticker_'));
    assert.ok(stickerRefs.length === 2 && stickerRefs.every((r) => r.soft));
    const other = { ...story, extractorVersion: 'aic.story@9.9.9' };
    const report = await w.engine.refs.rebuild(t, runner, other);
    assert.equal(report.ok, false);
    assert.match(report.differences[0], /needs repair/);
    assert.ok((await t.refsOfRevision(s.rev)).length > 0, '덮어쓰지 않는다');
  });
  // soft 가 다르면 차이로 나온다
  await w.tx(async (t) => {
    const stored = await t.refsOfRevision(m.revision);
    await t.deleteRefsOfRevision(m.revision);
    for (const r of stored) await t.insertRefs(m.revision, [{ from: r.from, to: r.to, kind: r.kind }], r.extractorVersion);
    const report = await w.engine.refs.rebuild(t, runner, story);
    assert.equal(report.ok, false);
    assert.ok(report.differences.some((d) => d.includes('memo_mark~soft')), report.differences.join('\n'));
  });
});

test('restore: 지난 내용을 다시 쓰는 새 revision 이고 history 를 지우지 않는다', async () => {
  const w = await world();
  const s = await sample(w);
  const line = s.result.created.find((id) => id.startsWith('l'))!;
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: '고친 글' } }]));
  const b = ok(await w.apply(w.ai, a.revision, [{ op: 'node.add', input: { name: '새 인물' } }]));
  const r = await w.engine.restore(w.ai, { requestId: 'restore-1', base: b.revision, to: s.rev });
  const okr = ok(r);
  assert.ok(okr.revision !== s.rev);
  assert.match(JSON.stringify(await content(w, 'ai', line)), /열 살 여름/);
  assert.equal(await content(w, 'ai', b.created[0]), undefined);
  const hist = await w.reads.readHistory(w.ai, line) as any;
  assert.equal(hist.revisions.length, 3, '기록이 남는다');
  // 고른 record 만 되돌리기
  const c = ok(await w.apply(w.ai, okr.revision, [{ op: 'line.update', input: { line, text: '또 고친 글' } }]));
  const d = ok(await w.apply(w.ai, c.revision, [{ op: 'node.add', input: { name: '남을 인물' } }]));
  const e = ok(await w.engine.restore(w.ai, { requestId: 'restore-2', base: d.revision, to: s.rev, records: [line] }));
  assert.match(JSON.stringify(await content(w, 'ai', line)), /열 살 여름/);
  assert.ok(await content(w, 'ai', d.created[0]));
  fail(await w.engine.restore(w.ai, { requestId: 'restore-3', base: e.revision, to: 'h999' }), 'TARGET_NOT_FOUND');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('기준 검사와 재전송', async () => {
  const w = await world();
  const s = await sample(w);
  const a = ok(await w.engine.apply(w.ai, { requestId: 'same', base: s.rev, steps: [{ op: 'node.add', input: { name: '가' } }] }));
  // 저장 뒤 응답을 잃고 다시 보내면 기준 오류 대신 원래 저장 결과를 돌려준다
  const b = ok(await w.engine.apply(w.ai, { requestId: 'same', base: s.rev, steps: [{ op: 'node.add', input: { name: '가' } }] }));
  assert.deepEqual(a, b);
  fail(await w.engine.apply(w.ai, { requestId: 'same', base: a.revision, steps: [{ op: 'node.add', input: { name: '나' } }] }), 'REQUEST_ID_REUSED');
  // 내 끝보다 앞선 기준
  const f = fail(await w.apply(w.ai, s.rev, [{ op: 'node.add', input: { name: '다' } }]), 'STALE_BASE', 'base_behind_own_end');
  assert.equal(f.latest, a.revision);
  fail(await w.apply(w.ai, 'h999', [{ op: 'node.add', input: { name: '라' } }]), 'INVALID_INPUT', 'base_unknown');
  fail(await w.engine.apply({ ...w.ai, documentId: '없음' }, { requestId: 'x', base: 'h1', steps: [{ op: 'node.add', input: { name: '마' } }] }), 'TARGET_NOT_FOUND');
});
