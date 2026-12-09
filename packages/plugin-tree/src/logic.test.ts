// 트리의 조작과 검사, AI 읽기, 스티커와 메모(docs/ko/plugins/tree.md). 실제 코어 엔진과 격리 실행기에 올려 돌린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDeterministic, type StateSnapshot } from '@aic/plugin-sdk';
import { pluginSnapshot } from '../../core/src/index.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { tree } from './load.ts';
import { svgToPng } from '../../core/src/render/png.ts';

const snap = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(tree, method as 'describe', args as []) as any;
const selection = (over: Record<string, unknown>) => ({ format: 'aic.tree/selection-1', rev: 'h2', nodes: [], ...over });

const content = async (w: World, id: string, who: 'ai' | 'human' = 'ai') =>
  (await w.tx(async (t) => (await w.engine.history.view(t, w[who].participant)).get(id)?.content)) as Record<string, any> | undefined;
/** 읽기 글에서 플러그인이 쓴 부분. 그 뒤의 메모함과 내 변경 목록은 코어가 붙인다. */
const treeText = async (w: World, who: 'ai' | 'human' = 'ai', scope?: string) =>
  (await w.reads.readConcept(w[who], scope ? { target: scope } : null)).text.split('\nMemo box')[0].replace(/ \*/g, '');

async function sample(w: World) {
  const r = ok(
    await w.apply(w.ai, w.first, [
      { op: 'node.add', as: '$뿌리', input: { title: '첫 공개 준비' } },
      { op: 'node.add', as: '$설치', input: { parent: '$뿌리', title: '설치 파일' } },
      { op: 'node.add', as: '$서명', input: { parent: '$설치', title: '서명' } },
      { op: 'node.add', as: '$알림', input: { parent: '$뿌리', title: '알리기' } },
    ]),
  );
  return { ...r.ids, rev: r.revision } as Record<string, string> & { rev: string };
}

test('뿌리와 노드: id 앞 글자, 뿌리는 하나, 노드에는 이름만 있다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  assert.equal(s.$뿌리, 'n1');
  assert.deepEqual(Object.keys((await content(w, s.$설치))!).sort(), ['order', 'parent', 'title']);
  const f = fail(await w.apply(w.ai, s.rev, [{ op: 'node.add', input: { title: '둘째 뿌리' } }]), 'INVALID_INPUT');
  assert.match(f.summary, /There is only one root/);
  fail(await w.apply(w.ai, s.rev, [{ op: 'node.remove', input: { node: s.$뿌리 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, s.rev, [{ op: 'node.add', input: { parent: s.$설치, title: ' ' } }]), 'INVALID_INPUT');
  // 작업 트리의 조작은 없다
  for (const op of ['task.add', 'question.add', 'dep.add', 'result.add', 'link.add']) fail(await w.apply(w.ai, s.rev, [{ op, input: {} }]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('이름 바꾸기와 옮기기는 id 를 지키고, 자기 아래로 옮기기와 뿌리 옮기기를 막는다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  // 새 노드의 id 가 요약에 있어 read_changes 만 읽어도 가리킬 수 있다
  const added = ok(await w.apply(w.ai, s.rev, [{ op: 'node.add', as: '$새', input: { parent: s.$알림, title: '공지 초안' } }]));
  assert.equal(added.summary, `Node added (${added.ids.$새}, under ${s.$알림}): 공지 초안.`);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.remove', input: { node: added.ids.$새 } }]));
  const changes = await w.reads.readChanges(w.ai);
  assert.ok(JSON.stringify(changes).includes(`Node added (${added.ids.$새}, `), '바뀐 기록의 요약에도 진짜 id 가 있다');
  const renamed = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.update', input: { node: s.$설치, title: '설치 프로그램' } }]));
  assert.match(renamed.summary, /Node n2 renamed from "설치 파일" to "설치 프로그램"\./);
  const moved = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.move', input: { node: s.$서명, parent: s.$알림 } }]));
  assert.match(moved.summary, /Moved \(n3 서명\): under \(n4\) 알리기/);
  assert.equal((await content(w, s.$서명))!.parent, s.$알림);
  const front = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.move', input: { node: s.$알림, parent: s.$뿌리, after: null } }]));
  assert.match(front.summary, /to the front/);
  assert.match(await treeText(w), /Root \(n1\) 첫 공개 준비\n- \(n4\) 알리기\n  - \(n3\) 서명\n- \(n2\) 설치 프로그램/);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.move', input: { node: s.$알림, parent: s.$서명 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.move', input: { node: s.$뿌리, parent: s.$알림 } }]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('스티커를 붙이면 그 본체가 될 새 메모가 같은 요청에서 메모함에 생긴다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  const r = ok(await w.apply(w.human, s.rev, [
    { op: 'core.memo.add', as: '$m', input: { text: '서명이 필요한지 아직 모른다' } },
    { op: 'sticker.add', as: '$st', input: { memo: '$m', node: s.$서명 } },
  ]));
  const memo = r.ids.$m;
  assert.match(memo, /^memo\d+$/);
  assert.match(r.ids.$st, /^st\d+$/);
  assert.deepEqual(await content(w, r.ids.$st, 'human'), { memo, node: s.$서명 });
  const memos = await w.reads.readMemos(w.human);
  const m = memos.memos.find((x) => x.id === memo)!;
  assert.equal(m.stickers, 1);
  assert.match(JSON.stringify(m.text), /서명이 필요한지 아직 모른다/);
  assert.match(await treeText(w, 'human'), /- \(n3\) 서명\n    Sticker \(st\d+\): memo memo\d+/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('메모함에 있는 메모를 한 요청에 여럿 붙이고, 메모는 복제되지 않는다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  const made = ok(await w.apply(w.human, s.rev, [
    { op: 'core.memo.add', as: '$a', input: { text: '서명 인증서는 회사 것을 쓴다' } },
    { op: 'core.memo.add', as: '$b', input: { text: '알림은 블로그에 먼저' } },
    { op: 'core.memo.add', as: '$c', input: { text: '설치 파일 이름 규칙' } },
  ]));
  const [a, b, c] = [made.ids.$a, made.ids.$b, made.ids.$c];
  const before = (await w.reads.readMemos(w.ai)).memos.length;
  const r = ok(await w.apply(w.ai, await w.latest(), [
    { op: 'sticker.add', input: { memo: a, node: s.$서명 } },
    { op: 'sticker.add', input: { memo: b, node: s.$알림 } },
    { op: 'sticker.add', input: { memo: c, node: s.$설치 } },
    // 같은 메모를 다른 노드에도 붙일 수 있다
    { op: 'sticker.add', input: { memo: c, node: s.$서명 } },
  ]));
  assert.equal(r.created.filter((x) => x.startsWith('st')).length, 4);
  // 요약에 새 스티커 id 가 있다
  assert.match(r.summary, new RegExp(`Sticker added \\(st\\d+\\): memo ${a} on \\(n3\\) 서명\\.`));
  const memos = (await w.reads.readMemos(w.ai)).memos;
  assert.equal(memos.length, before, '메모를 새로 만들지 않는다');
  assert.equal(memos.find((m) => m.id === c)!.stickers, 2);
  assert.match(await treeText(w), new RegExp(`- \\(n2\\) 설치 파일\\n  Sticker \\(st\\d+\\): memo ${c}\\n  - \\(n3\\) 서명\\n    Sticker \\(st\\d+\\): memo ${a}\\n    Sticker \\(st\\d+\\): memo ${c}`));
  // 같은 노드에 같은 메모를 두 번 붙이지 않는다. 한 요청 안에서도 그렇다
  let f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'sticker.add', input: { memo: a, node: s.$서명 } }]), 'INVALID_INPUT');
  assert.match(f.summary, /already on .* as sticker st\d+/);
  fail(await w.apply(w.ai, await w.latest(), [
    { op: 'sticker.add', input: { memo: b, node: s.$뿌리 } },
    { op: 'sticker.add', input: { memo: b, node: s.$뿌리 } },
  ]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('없는 메모, 지워진 메모는 코어의 참조 검사가 거절하고 요청 전체가 저장되지 않는다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  const gone = ok(await w.apply(w.human, s.rev, [{ op: 'core.memo.add', as: '$m', input: { text: '지울 메모' } }])).ids.$m;
  ok(await w.apply(w.human, await w.latest(), [{ op: 'core.memo.remove', input: { memo: gone } }]));
  const keep = ok(await w.apply(w.human, await w.latest(), [{ op: 'core.memo.add', as: '$m', input: { text: '남은 메모' } }])).ids.$m;
  let f = fail(await w.apply(w.ai, await w.latest(), [{ op: 'sticker.add', input: { memo: 'memo99', node: s.$서명 } }]), 'TARGET_NOT_FOUND');
  assert.match(f.summary, /memo99 that st1 points to does not exist/);
  f = fail(await w.apply(w.ai, await w.latest(), [
    { op: 'sticker.add', input: { memo: keep, node: s.$알림 } },
    { op: 'sticker.add', input: { memo: gone, node: s.$서명 } },
  ]), 'TARGET_NOT_FOUND');
  assert.match(f.summary, new RegExp(`${gone} that st\\d+ points to does not exist`));
  assert.equal((await w.reads.readMemos(w.ai, [keep])).memos[0].stickers ?? 0, 0, '앞의 스티커도 저장되지 않았다');
  // 같은 요청에서 지운 메모도 붙이지 못한다
  fail(await w.apply(w.ai, await w.latest(), [
    { op: 'core.memo.remove', input: { memo: keep } },
    { op: 'sticker.add', input: { memo: keep, node: s.$서명 } },
  ]), 'TARGET_NOT_FOUND');
});

test('메모가 아닌 것은 받지 않고, 새 메모와 함께 붙지 못하면 메모도 생기지 않는다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  let f = fail(await w.apply(w.ai, s.rev, [{ op: 'sticker.add', input: { node: s.$서명 } }]), 'INVALID_INPUT');
  assert.match(f.summary, /core\.memo\.add/);
  f = fail(await w.apply(w.ai, s.rev, [{ op: 'sticker.add', input: { memo: s.$알림, node: s.$서명 } }]), 'INVALID_INPUT');
  assert.match(f.summary, /n4 is not a memo/);
  // 요청에 없는 임시 이름도, 이 트리의 노드를 가리키는 임시 이름도 받지 않는다
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'sticker.add', input: { memo: '$없음', node: s.$서명 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [
    { op: 'node.add', as: '$새', input: { parent: s.$뿌리, title: '새 노드' } },
    { op: 'sticker.add', input: { memo: '$새', node: s.$서명 } },
  ]), 'INVALID_INPUT');
  // 붙일 노드가 없으면 메모도 생기지 않는다
  const before = (await w.reads.readMemos(w.ai)).memos.length;
  fail(await w.apply(w.ai, await w.latest(), [
    { op: 'core.memo.add', as: '$m', input: { text: '붙지 못할 메모' } },
    { op: 'sticker.add', input: { memo: '$m', node: 'n99' } },
  ]), 'TARGET_NOT_FOUND');
  assert.equal((await w.reads.readMemos(w.ai)).memos.length, before);
});

test('스티커를 떼거나 노드를 지워도 메모는 남고, 지운 노드의 스티커는 자동으로 떨어지지 않는다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [
    { op: 'core.memo.add', as: '$a', input: { text: '설치 파일 이름 규칙' } },
    { op: 'sticker.add', as: '$sa', input: { memo: '$a', node: s.$설치 } },
    { op: 'core.memo.add', as: '$b', input: { text: '서명 인증서 값' } },
    { op: 'sticker.add', as: '$sb', input: { memo: '$b', node: s.$서명 } },
  ]));
  const removed = ok(await w.apply(w.ai, r.revision, [{ op: 'node.remove', input: { node: s.$설치 } }]));
  assert.match(removed.summary, /Node removed \(n2\): 설치 파일, with 1 node\(s\) under it\. 2 sticker\(s\) that were on it stay\./);
  assert.ok(await content(w, r.ids.$sa));
  let text = await treeText(w);
  assert.match(text, /Stickers left on removed nodes\n- Sticker \(st\d+\): memo memo\d+, removed node n2\n- Sticker \(st\d+\): memo memo\d+, removed node n3/);
  // 다른 노드로 옮겨 붙이면 다시 트리에 나온다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'sticker.attach', input: { sticker: r.ids.$sa, node: s.$알림 } }]));
  text = await treeText(w);
  assert.match(text, /- \(n4\) 알리기\n  Sticker/);
  const off = ok(await w.apply(w.ai, await w.latest(), [{ op: 'sticker.remove', input: { sticker: r.ids.$sb } }]));
  assert.match(off.summary, /Sticker removed \(st\d+\)\. Memo memo\d+ stays in the memo box\./);
  const memos = (await w.reads.readMemos(w.ai)).memos;
  assert.equal(memos.find((x) => x.id === r.ids.$b)!.deleted, false);
  assert.equal(memos.find((x) => x.id === r.ids.$b)!.stickers ?? 0, 0);
  // 지운 노드로는 옮겨 붙이지 못한다
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'sticker.attach', input: { sticker: r.ids.$sa, node: s.$서명 } }]), 'TARGET_NOT_FOUND');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('스티커가 있는 메모를 지우려 하면 코어가 먼저 경고한다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [
    { op: 'core.memo.add', as: '$m', input: { text: '지울 메모' } },
    { op: 'sticker.add', as: '$st', input: { memo: '$m', node: s.$알림 } },
  ]));
  const first = await w.apply(w.human, r.revision, [{ op: 'core.memo.remove', input: { memo: r.ids.$m } }]);
  assert.equal(first.ok, false, JSON.stringify(first));
  const sure = ok(await w.apply(w.human, r.revision, [{ op: 'core.memo.remove', input: { memo: r.ids.$m, confirm: [r.ids.$st] } }]));
  assert.ok(sure.revision);
  assert.equal((await w.reads.readMemos(w.human, [r.ids.$m])).memos[0].deleted, true);
});

test('좁혀 읽기: 노드와 그 아래, 위 노드의 이름, 거기 붙은 스티커', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [
    { op: 'core.memo.add', as: '$m', input: { text: '알림 문구' } },
    { op: 'sticker.add', input: { memo: '$m', node: s.$알림 } },
  ]));
  const read = await w.reads.readConcept(w.ai, { target: s.$설치 });
  read.text = read.text.replace(/ \*/g, '');
  assert.match(read.text, /Nodes above\n- \(n1\) 첫 공개 준비\n\nNode being read \(n2\)\n- \(n2\) 설치 파일\n  - \(n3\) 서명/);
  assert.doesNotMatch(read.text.split('\nMemo box')[0], /알리기/);
  fail(await w.reads.readConcept(w.ai, { target: 'st9' }).then(() => ({ ok: true }), (e) => ({ ok: false, error: e.code })), 'TARGET_NOT_FOUND');
  assert.ok(checkDeterministic(() => runner.call(tree, 'project', [{ records: {} }, null, []]), JSON.stringify));
  // 아직 공통 history 에 들지 않은 내 변경에는 * 가 붙는다
  assert.match((await w.reads.readConcept(w.ai)).text, /\(n1\) \* 첫 공개 준비/);
});

test('describeSelection: 고른 노드의 경로, 아래 노드, 스티커, 접힘, 지워진 노드를 AI 가 읽을 글로 쓴다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  const m = ok(await w.apply(w.ai, s.rev, [
    { op: 'core.memo.add', as: '$m', input: { text: '서명 비용' } },
    { op: 'sticker.add', as: '$st', input: { memo: '$m', node: s.$서명 } },
  ]));
  const st = await snap(w);
  const one = callExtra('describeSelection', [st, { selection: selection({ nodes: [s.$설치], collapsed: [s.$설치] }), redrawn: null, current: 'h9' }]);
  assert.deepEqual(one.targets, [s.$설치]);
  assert.match(one.text, /Revision when selected: h2\. Something changed after that \(now h9\)/);
  assert.match(one.text, /\(n2\) 설치 파일: path 첫 공개 준비 > 설치 파일\. 1 node under it \(1 directly under: \(n3\) 서명\)\. It was collapsed/);
  const two = callExtra('describeSelection', [st, { selection: selection({ nodes: [s.$서명, s.$뿌리] }), redrawn: null }]);
  assert.match(two.text, new RegExp(`Stickers on it: \\(${m.ids.$st}\\) memo memo\\d+`));
  assert.match(two.text, /\(n1\) 첫 공개 준비: it is the root/);
  assert.match(two.text, /More than one node is selected/);
  const none = callExtra('describeSelection', [st, { selection: selection({}), redrawn: null }]);
  assert.match(none.text, /No node is selected\. The words are about the whole tree \(root \(n1\) 첫 공개 준비\)/);
  ok(await w.apply(w.ai, m.revision, [{ op: 'node.remove', input: { node: s.$알림 } }]));
  const gone = callExtra('describeSelection', [await snap(w), { selection: selection({ nodes: [s.$알림], labels: { [s.$알림]: '알리기' } }), redrawn: null }]);
  assert.deepEqual(gone.gone, [s.$알림]);
  assert.match(gone.text, /\(n4\) 알리기 \(removed since\)/);
  for (const bad of [null, {}, { format: 'x' }, selection({ nodes: 'n1' }), selection({ rev: 3 }), selection({ collapsed: [1] })]) {
    assert.equal(callExtra('describeSelection', [st, { selection: bad, redrawn: null }]).error, 'INVALID_INPUT', JSON.stringify(bad));
  }
  assert.ok(checkDeterministic(() => callExtra('describeSelection', [st, { selection: selection({ nodes: [s.$설치] }), redrawn: null }]), (v) => JSON.stringify(v)));
});

test('describeSelection: 고른 스티커의 메모 id, 붙은 노드와 경로, 지워진 스티커, 지워진 노드에 남은 스티커를 적는다(0.5.0)', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  const m = ok(await w.apply(w.ai, s.rev, [
    { op: 'core.memo.add', as: '$a', input: { text: '서명 비용' } },
    { op: 'sticker.add', as: '$sa', input: { memo: '$a', node: s.$서명 } },
    { op: 'core.memo.add', as: '$b', input: { text: '알림 문구' } },
    { op: 'sticker.add', as: '$sb', input: { memo: '$b', node: s.$알림 } },
    { op: 'core.memo.add', as: '$c', input: { text: '뿌리 메모' } },
    { op: 'sticker.add', as: '$sc', input: { memo: '$c', node: s.$뿌리 } },
  ]));
  const { $sa: sa, $sb: sb, $sc: sc, $a: memoA } = m.ids;
  let st = await snap(w);
  const only = callExtra('describeSelection', [st, { selection: selection({ stickers: [sa] }), redrawn: null }]);
  assert.deepEqual(only.targets, [sa]);
  assert.deepEqual(only.gone, []);
  assert.ok(only.text.includes(`Selected stickers (1):\n- (${sa}) memo ${memoA} on node (n3) 서명, path 첫 공개 준비 > 설치 파일 > 서명.\nRead the memo text in the memo box with read_memos.`), only.text);
  assert.doesNotMatch(only.text, /No node is selected|Selected nodes|More than one/, '스티커만 골라도 트리 전체에 대한 말이 아니다');
  const onRoot = callExtra('describeSelection', [st, { selection: selection({ stickers: [sc] }), redrawn: null }]);
  assert.ok(onRoot.text.includes(`- (${sc}) memo ${m.ids.$c} on node (n1) 첫 공개 준비, path 첫 공개 준비.`), onRoot.text);
  // 노드와 섞어 고른다
  const mixed = callExtra('describeSelection', [st, { selection: selection({ nodes: [s.$알림], stickers: [sa] }), redrawn: null }]);
  assert.deepEqual(mixed.targets, [s.$알림, sa]);
  assert.match(mixed.text, /Selected nodes \(1\):\n- \(n4\) 알리기/);
  assert.match(mixed.text, /Selected stickers \(1\):/);
  assert.match(mixed.text, /More than one item is selected\. If it is not clear which one the person means, ask the person\./);
  assert.doesNotMatch(mixed.text, /More than one node is selected/);
  // 지운 스티커는 이름표와 함께 removed since 로, 지운 노드에 남은 스티커는 노드에 없다고 적는다
  ok(await w.apply(w.ai, m.revision, [{ op: 'sticker.remove', input: { sticker: sb } }, { op: 'node.remove', input: { node: s.$설치 } }]));
  st = await snap(w);
  const later = callExtra('describeSelection', [st, { selection: selection({ stickers: [sb, sa], labels: { [sb]: '알림 문구' } }), redrawn: null }]);
  assert.deepEqual(later.gone, [sb]);
  assert.deepEqual(later.targets, [sa]);
  assert.ok(later.text.includes(`- (${sb}) 알림 문구 (removed since)`), later.text);
  assert.ok(later.text.includes(`- (${sa}) memo ${memoA} not on a node (its node n3 was removed).`), later.text);
  assert.match(later.text, /Read the memo text in the memo box with read_memos\./);
  const allGone = callExtra('describeSelection', [st, { selection: selection({ stickers: [sb] }), redrawn: null }]);
  assert.ok(allGone.text.includes(`- (${sb}) memo text unknown (removed since)`), allGone.text);
  assert.doesNotMatch(allGone.text, /read_memos/, '읽을 메모가 없으면 메모함을 읽으라고 하지 않는다');
  // stickers 는 없어도 되는 칸이다. 있으면 id 목록이어야 한다
  assert.match(callExtra('describeSelection', [st, { selection: selection({}), redrawn: null }]).text, /No node is selected\. The words are about the whole tree/);
  for (const bad of [selection({ stickers: 'st1' }), selection({ stickers: [1] }), selection({ stickers: { st1: true } })]) {
    const r = callExtra('describeSelection', [st, { selection: bad, redrawn: null }]);
    assert.equal(r.error, 'INVALID_INPUT', JSON.stringify(bad));
    assert.match(r.summary, /stickers of the selection must be a list of sticker ids/);
  }
  assert.ok(checkDeterministic(() => callExtra('describeSelection', [st, { selection: selection({ nodes: [s.$알림], stickers: [sa, sb] }), redrawn: null }]), (v) => JSON.stringify(v)));
});

test('aiGuide 와 버전: 사람이 스티커도 고른다고 알리고, 0.5.2 이다', () => {
  const d = runner.call(tree, 'describe', []) as { aiGuide: string; version: string };
  assert.equal(d.version, '0.5.2');
  assert.match(d.aiGuide, /When the person selects nodes or stickers on the screen and sends them with words, read them with read_selection\./);
  assert.match(d.aiGuide, /A selected sticker gives its memo id and its node; read the memo text with read_memos\./);
});

test('SVG 출력: 모든 노드가 펼쳐져 들어 있고, 홈페이지가 거절하는 것이 없으며, 같은 상태면 같은 파일이다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [
    { op: 'node.add', input: { parent: s.$알림, title: '<공지> & "블로그"' } },
    { op: 'core.memo.add', as: '$m', input: { text: '스티커 글은 그림에 넣지 않는다' } },
    { op: 'sticker.add', input: { memo: '$m', node: s.$서명 } },
  ]));
  const st = await snap(w);
  const out = callExtra('renderOutput', [st, { format: 'svg', revision: 'h3' }]);
  assert.equal(out.ok, true);
  assert.equal(out.mediaType, 'image/svg+xml; charset=utf-8');
  assert.equal(out.fileName, '첫 공개 준비.svg');
  assert.match(out.content, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="\d+" height="\d+" viewBox="0 0 \d+ \d+"/);
  assert.match(out.content, /<!-- aic\.tree \d+\.\d+\.\d+; revision h3 -->/);
  for (const title of ['첫 공개 준비', '설치 파일', '서명', '알리기']) assert.ok(out.content.includes(`>${title}<`), title);
  assert.ok(out.content.includes('&lt;공지&gt; &amp; &quot;블로그&quot;'));
  assert.ok(!out.content.includes('스티커 글'), '스티커는 그리지 않는다');
  assert.equal((out.content.match(/<rect /g) ?? []).length, 1 + 5, '바탕 하나와 노드 다섯');
  assert.equal((out.content.match(/<path /g) ?? []).length, 4, '뿌리 말고 노드마다 이음선 하나');
  // 코어가 홈페이지에 넣을 그림으로 받지 않는 것
  assert.doesNotMatch(out.content.replace(' xmlns="http://www.w3.org/2000/svg"', ''), /<script|<foreignObject|<image|<style|<a\b|\son\w+=|href|url\(|https?:|NaN|undefined|Infinity/i);
  // 들여쓰기: 자식은 부모보다 오른쪽, 아래에 있다
  const box = (t: string) => {
    const m = new RegExp(`<rect x="([0-9.]+)" y="([0-9.]+)"[^>]*/>\\n<text[^>]*><tspan[^>]*>${t}<`).exec(out.content);
    assert.ok(m, t);
    return { x: Number(m![1]), y: Number(m![2]) };
  };
  assert.ok(box('서명').x > box('설치 파일').x && box('서명').y > box('설치 파일').y);
  assert.ok(box('알리기').x === box('설치 파일').x && box('알리기').y > box('서명').y);
  assert.deepEqual(out.basis, { root: s.$뿌리, revision: 'h3', nodes: 5 });
  // 코어가 이 SVG 로 PNG 를 그린다(바깥 주소가 있으면 거절한다)
  const png = await svgToPng(out.content, { side: 512 });
  assert.ok(png.bytes.length > 1000, 'PNG 를 만든다');
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [st, { format: 'svg', revision: 'h3' }]), (v) => JSON.stringify(v)));
  assert.equal(callExtra('renderOutput', [st, { format: 'html' }]).error, 'UNSUPPORTED_CAPABILITY');
  const empty = await world('sqlite::memory:', [tree]);
  assert.equal(callExtra('renderOutput', [await snap(empty), { format: 'svg' }]).error, 'INVALID_STATE');
});

test('SVG 출력: 긴 이름은 여러 줄로 나누고 상자 높이가 맞춰진다', async () => {
  const w = await world('sqlite::memory:', [tree]);
  const long = '아주 긴 이름 '.repeat(20).trim();
  ok(await w.apply(w.ai, w.first, [{ op: 'node.add', as: '$r', input: { title: 'a/b:c' } }, { op: 'node.add', input: { parent: '$r', title: long } }]));
  const out = callExtra('renderOutput', [await snap(w), { format: 'svg' }]);
  assert.equal(out.fileName, 'a_b_c.svg');
  const text = /<text font-size="14"[^>]*>(.*)<\/text>/.exec(out.content)![1];
  const spans = text.match(/<tspan /g)!.length;
  assert.ok(spans > 1, '여러 줄');
  assert.equal(text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), long);
  const width = Number(/width="(\d+)"/.exec(out.content)![1]);
  assert.ok(width < 620, `그림 너비 ${width}`);
});
