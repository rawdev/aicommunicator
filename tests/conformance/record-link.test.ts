// 코어 링크(rawdev 2026-12-11). 화면의 record 하나가 같은 작업의 record 묶음(여러 화면에 걸쳐도 된다)을 가리키고, AI 는 read_concept 의 link 로
// 그 묶음만 화면마다 좁혀 읽은 글로 한 번에 읽는다. 메모처럼 owner 가 없는 코어 record(lnk1, lnk2, ...)이고 커서와 상관없이 쓴다. 쓸 때 출발과
// 대상이 있어야 하고 나중에 지워지면 무른 참조로 남는다. 대상은 그 화면이 좁혀 읽을 수 있는 record 여야 한다. history, restore, 작업 파일, 보관
// 작업의 규칙은 메모와 같다. 대상 아래까지 가리키는 방법(subtree)은 두지 않았다(rawdev 2026-12-11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OperationOk, OperationStep } from '@aic/protocol';
import { AI_ID, Archives, exportWork, HUMAN_ID, importStorage, openStorage, Auth, Engine, Reads, Switches, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { fail, ok, runner, sample, story, storyDir, world, type World } from './helpers.ts';

const tree: LoadedPlugin = runner.load(path.join(storyDir, '..', 'plugin-tree'));

let n = 0;
const rid = () => `rl-${(n += 1)}`;

/** 스토리(p1)와 트리(p2)가 있는 작업. 장면 둘과 노드 셋(뿌리, 설치, 서명)을 만든다. */
async function setup(more: OperationStep[] = []): Promise<{ w: World; s: Record<string, string>; t: Record<string, string>; p2: string }> {
  const w = await world(undefined, [story, tree]);
  const made = await sample(w);
  const s = { ...made, ...(more.length ? ok(await w.apply(w.ai, made.rev, more)).ids : {}) } as Record<string, string>;
  const added = ok(await w.engine.addInstance(w.human, { requestId: rid(), base: await w.latest(), package: tree.manifest.id, title: '할 일' })) as OperationOk & { instance: string };
  const p2 = added.instance;
  // 트리를 고치려고 편집 인스턴스를 p2 로 옮긴다. 링크 조작은 편집 인스턴스와 상관없다
  assert.equal((await new Switches(w.engine).propose(w.human, { requestId: rid(), base: await w.latest(), to: p2 })).ok, true);
  const t = ok(
    await w.apply(w.ai, await w.latest(), [
      { op: 'node.add', as: '$뿌리', input: { title: '첫 공개 준비' } },
      { op: 'node.add', as: '$설치', input: { parent: '$뿌리', title: '설치 파일' } },
      { op: 'node.add', as: '$서명', input: { parent: '$설치', title: '서명' } },
    ], { instance: p2 }),
  ).ids as Record<string, string>;
  return { w, s, t, p2 };
}

const link = (from: string, targets: string[], label?: string): OperationStep[] => [{ op: 'core.link.add', input: { from, targets, ...(label ? { label } : {}) } }];

test('core.link.add 는 lnk1 을 만들고 커서와 편집 인스턴스와 상관없이 쓴다. 대상은 여러 화면에 걸친다', async () => {
  const { w, s, t, p2 } = await setup();
  // 링크는 편집 인스턴스가 아닌 스토리 화면의 장면도 가리킨다
  const r = ok(await w.apply(w.ai, await w.latest(), link(t.$설치, [s.$장면1, t.$서명], '설치 장면')));
  assert.match(r.summary, /Link added \(lnk1 "설치 장면": n\d+ -> s?\w+\d+, n\d+\)/);
  const rec = await w.tx(async (tx) => (await w.engine.history.view(tx, AI_ID)).get('lnk1'));
  assert.deepEqual([rec?.type, rec?.owner, rec?.content], ['link', null, { from: t.$설치, targets: [s.$장면1, t.$서명], label: '설치 장면' }]);
  // 사람도 쓴다(화면에는 버튼이 없지만 조작은 같다)
  ok(await w.apply(w.human, await w.latest(), link(s.$장면2, [t.$뿌리])));
  assert.equal((await w.tx(async (tx) => (await w.engine.history.view(tx, HUMAN_ID)).get('lnk2')))?.type, 'link');
  assert.ok(p2);
});

test('쓸 때의 거절: 없는 대상, 코어 record, 화면, 좁혀 읽지 못하는 record, 출발과 같은 대상, 빈 목록, 출발 바꾸기', async () => {
  const { w, s, t } = await setup([{ op: 'world.add', as: '$세계', input: { name: '본편' } }]);
  fail(await w.apply(w.ai, await w.latest(), link(s.$장면1, ['n999'])), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, await w.latest(), link('s999', [t.$뿌리])), 'TARGET_NOT_FOUND');
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.memo.add', input: { text: '메모' } }]));
  fail(await w.apply(w.ai, await w.latest(), link(s.$장면1, ['memo1'])), 'INVALID_INPUT', 'link_core_record');
  fail(await w.apply(w.ai, await w.latest(), link('memo1', [s.$장면1])), 'INVALID_INPUT', 'link_core_record');
  fail(await w.apply(w.ai, await w.latest(), link(s.$장면1, ['p2'])), 'INVALID_INPUT', 'link_core_record');
  // 스토리의 세계선은 따로 좁혀 읽지 못한다. 그것을 쓰는 사실이나 장면을 가리키라고 한다
  const f = fail(await w.apply(w.ai, await w.latest(), link(t.$뿌리, [s.$세계])), 'INVALID_INPUT', 'link_target_unreadable');
  assert.match(f.summary, /w1 is a world line, which cannot be read on its own/);
  assert.match(f.summary, /cannot be a link target, because its screen cannot read it in a narrowed read/);
  fail(await w.apply(w.ai, await w.latest(), link(s.$장면1, [s.$장면1])), 'INVALID_INPUT', 'link_targets_invalid');
  fail(await w.apply(w.ai, await w.latest(), link(s.$장면1, [])), 'INVALID_INPUT', 'link_targets_invalid');
  ok(await w.apply(w.ai, await w.latest(), link(s.$장면1, [t.$뿌리])));
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.update', input: { link: 'lnk1', from: s.$장면2 } }]), 'INVALID_INPUT', 'link_from_not_editable');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.update', input: { link: 'memo1', label: 'x' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.remove', input: { link: 'lnk9' } }]), 'TARGET_NOT_FOUND');
  // 플러그인은 link 앞 글자를 쓰지 못한다(코어가 예약)
  assert.equal((await import('@aic/protocol')).isCoreId('lnk3'), true);
});

test('같은 요청에서 만든 record 를 임시 이름으로 가리키고, 고치기와 지우기를 한다', async () => {
  const { w, t, p2 } = await setup();
  const r = ok(
    await w.apply(w.ai, await w.latest(), [
      { op: 'node.add', as: '$새', input: { parent: t.$뿌리, title: '새 노드' } },
      { op: 'core.link.add', as: '$링크', input: { from: t.$뿌리, targets: ['$새'] } },
    ], { instance: p2 }),
  );
  const made = r.ids as Record<string, string>;
  assert.equal(made.$링크, 'lnk1');
  const content = await w.tx(async (tx) => (await w.engine.history.view(tx, AI_ID)).get('lnk1')!.content);
  assert.deepEqual(content, { from: t.$뿌리, targets: [made.$새] });
  const u = ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.update', input: { link: 'lnk1', targets: [t.$서명, made.$새], label: '둘' } }]));
  assert.match(u.summary, /Link changed \(lnk1 "둘": /);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.update', input: { link: 'lnk1', label: '' } }]));
  assert.deepEqual(await w.tx(async (tx) => (await w.engine.history.view(tx, AI_ID)).get('lnk1')!.content), { from: t.$뿌리, targets: [t.$서명, made.$새] });
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.remove', input: { link: 'lnk1' } }]));
  assert.equal(await w.tx(async (tx) => (await w.engine.history.view(tx, AI_ID)).has('lnk1')), false);
});

test('대상이 지워져도 링크는 남는다(무른 참조). 읽기는 deleted 로 적고, 지워진 대상을 둔 채 고치면 거절된다. restore 로 함께 돌아간다', async () => {
  const { w, s, t, p2 } = await setup();
  // 다른 화면의 링크가 가리키는 노드는 지우지 못하므로(linked_from) 같은 화면에서 시작한 링크로 본다
  const made = ok(await w.apply(w.ai, await w.latest(), link(t.$뿌리, [t.$서명, s.$장면2], '자료')));
  const rm = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.remove', input: { node: t.$서명 } }], { instance: p2 }));
  // 무른 참조의 알림이 링크에 온다
  assert.ok((rm.notices ?? []).some((x) => x.kind === 'ref_target_removed' && x.record === 'lnk1'), JSON.stringify(rm.notices));
  const read = await w.reads.readLink(w.ai, 'lnk1');
  assert.match(read.text, new RegExp(`Deleted targets: ${t.$서명} \\(deleted node\\)`));
  assert.deepEqual(read.deleted, [t.$서명]);
  assert.deepEqual(read.screens.map((x) => [x.instance, x.targets]), [['p1', [s.$장면2]]]);
  // 이름만 바꾸어도 지워진 대상이 남아 있으면 거절된다(메모와 같다)
  const f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.update', input: { link: 'lnk1', label: '새 이름' } }]), 'TARGET_NOT_FOUND');
  assert.match(f.summary, /Leave it out of targets or restore it/);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.update', input: { link: 'lnk1', targets: [s.$장면2] } }]));
  // 링크를 만든 때로 되돌리면 링크와 노드가 함께 돌아간다
  ok(await w.engine.restore(w.ai, { requestId: rid(), base: await w.latest(), to: made.revision }));
  const back = await w.reads.readLink(w.ai, 'lnk1');
  assert.deepEqual(back.deleted, []);
  assert.deepEqual(back.screens.map((x) => [x.instance, x.targets]), [['p2', [t.$서명]], ['p1', [s.$장면2]]]);
  // 링크를 만들기 전으로 되돌리면 링크가 없다. 지워진 링크를 읽으면 그렇다고 알린다
  ok(await w.engine.restore(w.ai, { requestId: rid(), base: await w.latest(), to: s.rev }));
  await assert.rejects(w.reads.readLink(w.ai, 'lnk1'), /Link lnk1 was deleted/);
  await assert.rejects(w.reads.readLink(w.ai, 'lnk7'), /Cannot find link lnk7/);
  // history 에 남는다
  const h = await w.reads.readHistory(w.ai, 'lnk1');
  assert.ok(JSON.stringify(h).includes('Link added'), JSON.stringify(h).slice(0, 400));
});

test('read_concept link: 대상을 화면마다 묶어 그 화면의 좁혀 읽은 글로 싣는다. 대상이 늘고 주는 것을 따른다. instance 로 화면 하나만 읽는다', async () => {
  const { w, s, t, p2 } = await setup();
  ok(await w.apply(w.ai, await w.latest(), link(s.$장면1, [t.$설치, s.$장면2], '참고')));
  const read = await w.reads.readLink(w.ai, 'lnk1');
  const lines = read.text.split('\n');
  assert.match(lines[0], new RegExp(`^Link lnk1 "참고", work ${w.documentId}, base revision h\\d+\\. From ${s.$장면1} in p1; 2 targets in 2 screens$`));
  assert.ok(lines.includes(`Screen ${p2} "할 일": ${t.$설치}. Read nodes ${t.$설치} and everything under them, the nodes above up to the root, and the stickers on them`), read.text);
  assert.match(read.text, /설치 파일/);
  assert.match(read.text, /Screen p1 "[^"]*": s?\w*\d+\. Read scenes/);
  assert.match(read.text, /떠올린다/);
  // 트리의 좁혀 읽기는 노드 아래까지 싣는다. 노드를 더하면 다음 읽기에 따라 나온다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { parent: t.$설치, title: '새로 더한 노드' } }], { instance: p2 }));
  assert.match((await w.reads.readLink(w.ai, 'lnk1')).text, /새로 더한 노드/);
  // 대상 목록에서 빼면 그 화면이 빠진다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.update', input: { link: 'lnk1', targets: [t.$설치] } }]));
  const one = await w.reads.readLink(w.ai, 'lnk1');
  assert.deepEqual(one.screens.map((x) => x.instance), [p2]);
  assert.doesNotMatch(one.text, /Read scenes/);
  // instance 로 한 화면만
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.update', input: { link: 'lnk1', targets: [t.$설치, s.$장면2] } }]));
  const only = await w.reads.readLink(w.ai, 'lnk1', 'p1');
  assert.deepEqual(only.screens.map((x) => x.instance), ['p1']);
  assert.doesNotMatch(only.text, /설치 파일/);
  await assert.rejects(w.reads.readLink(w.ai, 'lnk1', 'p9'), /Link lnk1 has no target in p9/);
});

test('read_concept link: 크면 싣지 않고 화면마다 대상 수와 글자 수, 나눠 읽는 방법을 적는다', async () => {
  const { w, s, t } = await setup();
  ok(await w.apply(w.ai, await w.latest(), link(s.$장면1, [t.$설치, s.$장면2])));
  const full = await w.reads.readLink(w.ai, 'lnk1');
  const total = full.screens.reduce((a, x) => a + x.chars, 0);
  const big = await w.reads.readLink(w.ai, 'lnk1', null, { maxChars: total - 1 });
  assert.equal(big.large, true);
  assert.ok(big.screens.every((x) => !x.included));
  assert.match(big.text, new RegExp(`The records come to ${total.toLocaleString('en-US')} characters, more than one read holds`));
  assert.match(big.text, /Read one screen at a time with read_concept \{ link: "lnk1", instance: "<screen>" \}/);
  assert.doesNotMatch(big.text, /설치 파일/);
  assert.ok(big.text.length < 600, String(big.text.length));
  // 화면 하나를 주면 그 화면이 한도 안이면 싣는다
  const p1 = await w.reads.readLink(w.ai, 'lnk1', 'p1', { maxChars: total - 1 });
  assert.equal(p1.large, undefined);
  assert.match(p1.text, /떠올린다/);
  // 같은 한도는 기존 read_content 의 글 한도다
  const { LINK_READ_MAX_CHARS } = await import('../../packages/core/src/reads/reads.ts');
  const { READ_CONTENT_LIMITS } = await import('../../packages/core/src/concept/concept.ts');
  assert.equal(LINK_READ_MAX_CHARS, READ_CONTENT_LIMITS.textChars);
});

test('출발 record 가 있는 화면의 read_concept 에 링크 칸이 짧게 붙는다. 범위를 주면 범위의 record 에서 나가는 것만이다', async () => {
  const { w, s, t, p2 } = await setup();
  ok(await w.apply(w.ai, await w.latest(), link(s.$장면1, [t.$설치, s.$장면2], '참고')));
  ok(await w.apply(w.ai, await w.latest(), link(t.$뿌리, [s.$장면1])));
  const p1 = (await w.reads.readConcept(w.ai, null, 'p1')).text;
  assert.ok(p1.includes('Links from this screen (1 link). Read the records a link points to with read_concept link'), p1);
  assert.ok(p1.includes(`- lnk1 "참고" from ${s.$장면1}: ${t.$설치} in ${p2} "할 일"; ${s.$장면2} in p1 "`), p1);
  const tr = (await w.reads.readConcept(w.ai, null, p2)).text;
  assert.ok(tr.includes(`- lnk2 from ${t.$뿌리}: ${s.$장면1} in p1 "`), tr);
  // 범위: 장면 2 만 읽으면 장면 1 에서 나가는 링크는 없다
  assert.doesNotMatch((await w.reads.readConcept(w.ai, { target: s.$장면2 }, 'p1')).text, /Links from this screen/);
  assert.match((await w.reads.readConcept(w.ai, { target: s.$장면1 }, 'p1')).text, /Links from this screen/);
  // 화면이 읽는 개념(forScreen)에는 싣지 않는다
  assert.doesNotMatch((await w.reads.readConcept(w.human, null, 'p1', { forScreen: true })).text, /Links from this screen/);
  // 출발 record 가 지워지면 칸에서 빠지고, 대상이 지워지면 (deleted) 를 붙인다. 같은 화면의 링크는 지우기를 막지 않는다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'row.remove', input: { row: s.$장면2 } }], { instance: 'p1' }));
  const cut = (await w.reads.readConcept(w.ai, null, 'p1')).text;
  assert.ok(cut.includes(`${t.$설치} in ${p2} "할 일"; ${s.$장면2} (deleted)`), cut);
});

test('사람 화면의 링크 칸: 나가는 링크와 들어오는 링크, 화면과 이름, 지워진 대상', async () => {
  const { w, s, t, p2 } = await setup();
  ok(await w.apply(w.ai, await w.latest(), link(s.$장면1, [t.$설치, s.$장면2], '참고')));
  ok(await w.apply(w.ai, await w.latest(), link(t.$뿌리, [s.$장면1])));
  const got = await w.reads.readRecordLinks(w.human, s.$장면1);
  assert.deepEqual(got.outgoing.map((l) => [l.id, l.label, l.targets.map((x) => [x.id, x.instance, x.deleted])]), [['lnk1', '참고', [[t.$설치, p2, false], [s.$장면2, 'p1', false]]]]);
  assert.deepEqual(got.incoming.map((l) => [l.id, l.from.id, l.from.instance]), [['lnk2', t.$뿌리, p2]]);
  assert.match(got.outgoing[0].targets[0].label, /설치 파일/);
  assert.equal(got.outgoing[0].targets[0].screen, '할 일');
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'row.remove', input: { row: s.$장면2 } }], { instance: 'p1' }));
  const after = await w.reads.readRecordLinks(w.human, s.$장면1);
  assert.deepEqual(after.outgoing[0].targets[1], { id: s.$장면2, instance: null, screen: null, label: s.$장면2, deleted: true, type: 'row' });
  assert.deepEqual((await w.reads.readRecordLinks(w.human, 'n999')).outgoing, []);
});

test('플러그인 화면의 링크(readScreenLinks): 화면의 출발만, record 를 주면 화면마다 글, 한도, 지워진 대상, 바뀌면 새 글', async () => {
  const { w, s, t, p2 } = await setup();
  ok(await w.apply(w.ai, await w.latest(), link(t.$설치, [s.$장면1, s.$장면2, t.$서명], '장면')));
  ok(await w.apply(w.ai, await w.latest(), link(t.$뿌리, [s.$장면1])));
  ok(await w.apply(w.ai, await w.latest(), link(s.$장면1, [t.$뿌리])));
  // record 없이: 트리 화면(p2)의 출발만, 글 없이 화면마다 대상
  const all = await w.reads.readScreenLinks(w.human, p2);
  assert.equal(all.total, 2);
  assert.deepEqual(all.links.map((l) => [l.id, l.from, l.screens.map((x) => [x.instance, x.plugin, x.targets.length, x.text])]), [
    ['lnk1', t.$설치, [['p1', story.manifest.id, 2, undefined], [p2, tree.manifest.id, 1, undefined]]],
    ['lnk2', t.$뿌리, [['p1', story.manifest.id, 1, undefined]]],
  ]);
  assert.equal(all.links[0].screens[1].title, '할 일');
  // record 를 주면 그 record 의 링크만, 화면마다 read_concept 의 link 와 같은 글
  const one = await w.reads.readScreenLinks(w.human, p2, t.$설치);
  assert.deepEqual(one.links.map((l) => l.id), ['lnk1']);
  // 화면에는 * 표시(아직 공통에 들지 않은 AI 의 변경)를 넘기지 않으므로 그것을 빼고 견준다
  const ai = (await w.reads.readLink(w.ai, 'lnk1')).text.replace(/ \* /g, ' ');
  for (const x of one.links[0].screens) {
    assert.ok(typeof x.text === 'string' && x.text.length > 0 && ai.includes(x.text), `${x.instance}\n${x.text}\n---\n${ai}`);
    assert.equal(x.chars, x.text!.length);
  }
  assert.match(one.links[0].screens[0].text!, /영희/);
  assert.match(one.links[0].screens[1].text!, /서명/);
  // 다른 화면의 record 나 없는 record 는 링크가 없다
  assert.deepEqual((await w.reads.readScreenLinks(w.human, p2, s.$장면1)).links, []);
  assert.deepEqual((await w.reads.readScreenLinks(w.human, p2, 'n999')).links, []);
  // 한도를 넘는 링크는 글 없이 large 와 글자 수만
  const small = await w.reads.readScreenLinks(w.human, p2, t.$설치, { maxChars: 10 });
  assert.equal(small.links[0].large, true);
  assert.ok(small.links[0].screens.every((x) => x.text === undefined && (x.chars ?? 0) > 0));
  // 대상이 바뀌면 base 와 글이 바뀐다. 지워진 대상은 deleted 에 마지막 종류와 함께 나온다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.update', input: { node: t.$서명, title: '코드 서명' } }], { instance: p2 }));
  const renamed = await w.reads.readScreenLinks(w.human, p2, t.$설치);
  assert.notEqual(renamed.base, one.base);
  assert.match(renamed.links[0].screens[1].text!, /코드 서명/);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.remove', input: { node: t.$서명 } }], { instance: p2 }));
  const after = await w.reads.readScreenLinks(w.human, p2, t.$설치);
  assert.deepEqual(after.links[0].deleted, [{ id: t.$서명, type: 'node' }]);
  assert.deepEqual(after.links[0].screens.map((x) => x.instance), ['p1']);
});

test('작업 파일로 내보내고 가져오면 링크가 함께 간다', async () => {
  const { w, s, t } = await setup();
  ok(await w.apply(w.ai, await w.latest(), link(s.$장면1, [t.$설치], '참고')));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-record-link-'));
  try {
    const file = path.join(dir, 'work.sqlite');
    await exportWork(w.storage, w.documentId, file);
    const dst = await openStorage('sqlite::memory:');
    await new Auth(dst).ensureDefaults();
    const engine = new Engine(dst, runner, new Map([[story.manifest.id, story], [tree.manifest.id, tree]]));
    const doc = (await importStorage(dst, file)).works[0].id;
    const reads = new Reads(engine);
    const read = await reads.readLink({ documentId: doc, participant: AI_ID }, 'lnk1');
    assert.match(read.text, /설치 파일/);
    assert.equal(read.label, '참고');
    await dst.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('보관 작업으로 옮기기: 출발과 대상 하나 이상이 함께 옮겨지는 링크는 사본이 가고(옮기지 않은 대상은 뺀다) 원래 작업의 링크는 남는다', async () => {
  const { w, s, t, p2 } = await setup();
  ok(await w.apply(w.ai, await w.latest(), link(t.$뿌리, [t.$설치, s.$장면1], '같이 감')));
  ok(await w.apply(w.ai, await w.latest(), link(s.$장면1, [t.$설치], '남음')));
  // 편집 인스턴스는 옮기지 못하므로 p1 로 돌린다
  assert.equal((await new Switches(w.engine).propose(w.human, { requestId: rid(), base: await w.latest(), to: 'p1' })).ok, true);
  const moved = (await new Archives(w.engine).move(w.human, { requestId: rid(), base: await w.latest(), instances: [p2], moveId: 'rl-move' })) as OperationOk & { archive: { document: string } };
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const archive = moved.archive.document;
  const links = await w.storage.transaction(archive, async (tx) => [...(await w.engine.history.view(tx, AI_ID)).values()].filter((r) => r.type === 'link'));
  assert.equal(links.length, 1);
  const c = links[0].content as { from: string; targets: string[]; label: string };
  assert.equal(c.label, '같이 감');
  assert.equal(c.targets.length, 1);
  const copied = await w.reads.readLink({ documentId: archive, participant: AI_ID }, links[0].id);
  assert.match(copied.text, /설치 파일/);
  // 원래 작업의 링크는 남고 옮긴 대상은 지워진 것으로 읽힌다
  const left = await w.reads.readLink(w.ai, 'lnk2');
  assert.deepEqual(left.deleted, [t.$설치]);
  assert.match(left.text, new RegExp(`From ${s.$장면1} in p1`));
});

test('다른 화면의 링크가 가리키는 record 는 지우지 못한다(linked_from). 위 노드를 지워 함께 지워지는 것도 막고, 링크를 빼거나 지우면 된다', async () => {
  const { w, s, t, p2 } = await setup();
  const extra = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', as: '$따로', input: { parent: t.$뿌리, title: '따로' } }], { instance: p2 })).ids!.$따로;
  ok(await w.apply(w.ai, await w.latest(), link(s.$장면1, [t.$서명, extra], '자료')));
  // 설치를 지우면 그 아래의 서명도 지워진다. 사람과 AI 가 같다
  for (const who of [w.ai, w.human]) {
    const f = fail(await w.apply(who, await w.latest(), [{ op: 'node.remove', input: { node: t.$설치 } }], { instance: p2 }), 'INVALID_STATE', 'linked_from');
    assert.match(f.summary, new RegExp(`lnk1 "자료" from ${s.$장면1} in p1 to ${t.$서명}`));
    assert.deepEqual((f.details as { links: unknown }).links, [{ link: 'lnk1', label: '자료', from: s.$장면1, screen: 'p1', target: t.$서명 }]);
  }
  assert.ok(await w.tx(async (tx) => (await w.engine.history.view(tx, AI_ID)).has(t.$서명)), '거절되면 그대로 남는다');
  // 같은 요청에서 대상을 빼면 지운다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.update', input: { link: 'lnk1', targets: [extra] } }, { op: 'node.remove', input: { node: t.$서명 } }], { instance: p2 }));
  // 같은 화면에서 시작한 링크는 막지 않는다
  ok(await w.apply(w.ai, await w.latest(), link(t.$뿌리, [t.$설치])));
  ok(await w.apply(w.human, await w.latest(), [{ op: 'node.remove', input: { node: t.$설치 } }], { instance: p2 }));
  // 링크를 지우면 막지 않는다
  fail(await w.apply(w.human, await w.latest(), [{ op: 'node.remove', input: { node: extra } }], { instance: p2 }), 'INVALID_STATE', 'linked_from');
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.remove', input: { link: 'lnk1' } }]));
  ok(await w.apply(w.human, await w.latest(), [{ op: 'node.remove', input: { node: extra } }], { instance: p2 }));
});

test('다른 화면의 링크가 가리키는 노드를 만들기 전으로 그 노드만 되돌리는 restore 도 막는다. 작업 전체를 되돌리면 링크도 함께 없어져 된다', async () => {
  const { w, s, t } = await setup();
  ok(await w.apply(w.ai, await w.latest(), link(s.$장면1, [t.$서명])));
  fail(await w.engine.restore(w.ai, { requestId: rid(), base: await w.latest(), to: s.rev, records: [t.$서명] }), 'INVALID_STATE', 'linked_from');
  ok(await w.engine.restore(w.ai, { requestId: rid(), base: await w.latest(), to: s.rev }));
});

test('다른 화면의 링크가 가리키는 record 가 있는 화면은 지우지 못한다. 출발 화면을 지우거나 링크를 지우면 된다', async () => {
  const { w, s, t, p2 } = await setup();
  const p3 = (ok(await w.engine.addInstance(w.human, { requestId: rid(), base: await w.latest(), package: tree.manifest.id, title: '셋째' })) as OperationOk & { instance: string }).instance;
  assert.equal((await new Switches(w.engine).propose(w.human, { requestId: rid(), base: await w.latest(), to: p3 })).ok, true);
  // AI 의 링크가 아직 공통에 들지 않았어도 막는다
  ok(await w.apply(w.ai, await w.latest(), link(s.$장면1, [t.$서명])));
  const want = [{ link: 'lnk1', from: s.$장면1, screen: 'p1', target: t.$서명 }];
  const many = fail(await w.engine.deactivateInstances(w.ai, { requestId: rid(), base: await w.latest(), instances: [p2] }), 'INVALID_STATE', 'instances_refused');
  assert.deepEqual((many.details as { refused: unknown }).refused, [{ instance: p2, reason: 'linked_from', links: want }]);
  const one = fail(await w.engine.setInstanceActive(w.human, { requestId: rid(), base: await w.latest(), instance: p2, active: false }), 'INVALID_STATE', 'linked_from');
  assert.deepEqual((one.details as { links: unknown }).links, want);
  // 출발 화면을 먼저 지우면 막지 않는다
  ok(await w.engine.setInstanceActive(w.human, { requestId: rid(), base: await w.latest(), instance: 'p1', active: false }));
  ok(await w.engine.setInstanceActive(w.human, { requestId: rid(), base: await w.latest(), instance: p2, active: false }));
  // 되살린 뒤 함께 지우면 서로의 링크는 걸리지 않는다
  for (const id of ['p1', p2]) ok(await w.engine.setInstanceActive(w.human, { requestId: rid(), base: await w.latest(), instance: id, active: true }));
  ok(await w.engine.deactivateInstances(w.human, { requestId: rid(), base: await w.latest(), instances: ['p1', p2] }));
});
