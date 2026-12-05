// 마인드맵의 조작과 검사, AI 읽기, 배치, 선택 설명, SVG 출력(docs/ko/plugins/mindmap.md). 실제 코어 엔진과 격리 실행기에 올려 돌린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkDeterministic, type StateSnapshot } from '@aic/plugin-sdk';
import { pluginSnapshot } from '../../core/src/index.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { layoutMap, MM_COLORS } from './layout.js';
import { mindmap } from './load.ts';
import type { MindmapSelection, ScreenData } from './logic.ts';

const snap = (w: World, who: 'ai' | 'human' = 'ai'): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w[who].participant)));
// SDK 의 PluginLogic 밖 함수라 이름을 바꿔 부른다
const callExtra = (method: string, args: unknown[]) => runner.call(mindmap, method as 'describe', args as []) as any;
const content = async (w: World, id: string, who: 'ai' | 'human' = 'ai') => (await snap(w, who)).records[id]?.content as Record<string, any> | undefined;
/** 읽기 글에서 플러그인이 쓴 부분. 그 뒤의 메모함과 내 변경 목록은 코어가 붙인다. */
const mapText = async (w: World, scope?: string) =>
  (await w.reads.readConcept(w.ai, scope ? { target: scope } : null)).text.split('\nMemo box')[0].replace(/ \*/g, '');
const screen = async (w: World) => (await w.reads.readConcept(w.ai)).body as ScreenData;
const selection = (over: Partial<MindmapSelection>): MindmapSelection => ({ format: 'aic.mindmap/selection-1', rev: 'h2', nodes: [], links: [], ...over });

async function sample(w: World) {
  const r = ok(
    await w.apply(w.ai, w.first, [
      { op: 'node.add', as: '$가운데', input: { title: '새 소설의 세계' } },
      { op: 'node.add', as: '$인물', input: { parent: '$가운데', title: '인물' } },
      { op: 'node.add', as: '$장소', input: { parent: '$가운데', title: '장소' } },
      { op: 'node.add', as: '$주인공', input: { parent: '$인물', title: '주인공' } },
      { op: 'node.add', as: '$적대자', input: { parent: '$인물', title: '적대자' } },
      { op: 'node.add', as: '$항구', input: { parent: '$장소', title: '항구 도시' } },
      { op: 'link.add', as: '$선', input: { from: '$적대자', to: '$항구', label: '지배한다' } },
    ]),
  );
  return { ...r.ids, rev: r.revision } as Record<string, string> & { rev: string };
}

test('가운데 주제는 하나이고, 첫 단계 가지는 쪽을 가지며 쪽을 빼면 적은 쪽에 놓인다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  assert.equal(s.$가운데, 'n1');
  assert.equal(s.$선, 'ln1');
  assert.deepEqual(Object.keys((await content(w, s.$인물))!).sort(), ['color', 'order', 'parent', 'side', 'title']);
  assert.equal((await content(w, s.$가운데))!.side, null);
  // 첫 가지는 오른쪽, 다음은 가지 수가 적은 왼쪽. 같은 요청 안에서도 앞 조작을 보고 고른다
  assert.equal((await content(w, s.$인물))!.side, 'right');
  assert.equal((await content(w, s.$장소))!.side, 'left');
  assert.equal((await content(w, s.$주인공))!.side, null);
  const more = ok(await w.apply(w.ai, s.rev, [
    { op: 'node.add', as: '$a', input: { parent: s.$가운데, title: '사건' } },
    { op: 'node.add', as: '$b', input: { parent: s.$가운데, title: '주제', side: 'right' } },
    { op: 'node.add', as: '$c', input: { parent: s.$가운데, title: '분위기' } },
  ]));
  assert.equal((await content(w, more.ids.$a))!.side, 'right');
  assert.equal((await content(w, more.ids.$b))!.side, 'right');
  assert.equal((await content(w, more.ids.$c))!.side, 'left');
  assert.match(more.summary, /Added node \(n7, under n1, right\): 사건\./);
  const rev = await w.latest();
  assert.match(fail(await w.apply(w.ai, rev, [{ op: 'node.add', input: { title: '둘째 가운데' } }]), 'INVALID_INPUT').summary, /only one center topic/);
  fail(await w.apply(w.ai, rev, [{ op: 'node.remove', input: { node: s.$가운데 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, rev, [{ op: 'node.move', input: { node: s.$가운데, parent: s.$인물 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, rev, [{ op: 'node.add', input: { parent: s.$인물, title: ' ' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, rev, [{ op: 'node.add', input: { parent: s.$인물, title: '가'.repeat(201) } }]), 'INVALID_INPUT');
  assert.match(fail(await w.apply(w.ai, rev, [{ op: 'node.add', input: { parent: s.$인물, title: '조력자', side: 'left' } }]), 'INVALID_INPUT').summary, /only to a branch directly under the center/);
  fail(await w.apply(w.ai, rev, [{ op: 'node.add', input: { parent: s.$가운데, title: '사건', side: 'up' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, rev, [{ op: 'node.add', input: { parent: 'n99', title: '없는 곳' } }]), 'TARGET_NOT_FOUND');
  // 작업 트리의 조작은 없다
  for (const op of ['task.add', 'question.add', 'dep.add']) fail(await w.apply(w.ai, rev, [{ op, input: {} }]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('이름과 색 바꾸기: 준 칸만 바뀌고, 정해 둔 색만 받는다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'node.update', input: { node: s.$인물, color: 'blue' } }]));
  assert.match(a.summary, /Node n2: color to blue\./);
  assert.deepEqual([(await content(w, s.$인물))!.title, (await content(w, s.$인물))!.color], ['인물', 'blue']);
  const b = ok(await w.apply(w.ai, a.revision, [{ op: 'node.update', input: { node: s.$인물, title: '등장인물' } }]));
  assert.match(b.summary, /Node n2: name "인물" to "등장인물"\./);
  assert.equal((await content(w, s.$인물))!.color, 'blue');
  const c = ok(await w.apply(w.ai, b.revision, [{ op: 'node.update', input: { node: s.$인물, color: null } }]));
  assert.match(c.summary, /color removed/);
  assert.equal((await content(w, s.$인물))!.color, null);
  fail(await w.apply(w.ai, c.revision, [{ op: 'node.update', input: { node: s.$인물, color: '#ff0000' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, c.revision, [{ op: 'node.update', input: { node: s.$인물 } }]), 'INVALID_INPUT');
  // 이름의 줄 바꿈과 겹친 빈칸은 빈칸 하나로 줄인다
  ok(await w.apply(w.ai, c.revision, [{ op: 'node.update', input: { node: s.$주인공, title: '  주인공\n  이름  ' } }]));
  assert.equal((await content(w, s.$주인공))!.title, '주인공 이름');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('옮기기: id 를 지키고, 가운데 아래로 오면 쪽이 생기고 나가면 사라지며, side 만 주면 차례는 그대로다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const down = ok(await w.apply(w.ai, s.rev, [{ op: 'node.move', input: { node: s.$장소, parent: s.$인물, after: null } }]));
  assert.match(down.summary, /Moved \(n3 장소\): under \(n2\) 인물, to the front\./);
  assert.equal((await content(w, s.$장소))!.side, null);
  assert.match(await mapText(w), /- \(n2\) \[right\] 인물\n  - \(n3\) 장소\n    - \(n6\) 항구 도시\n  - \(n4\) 주인공/);
  const up = ok(await w.apply(w.ai, down.revision, [{ op: 'node.move', input: { node: s.$장소, parent: s.$가운데 } }]));
  assert.equal((await content(w, s.$장소))!.side, 'left', '쪽을 주지 않으면 적은 쪽에 놓인다');
  const before = (await content(w, s.$인물))!.order;
  const flip = ok(await w.apply(w.ai, up.revision, [{ op: 'node.move', input: { node: s.$인물, side: 'left' } }]));
  assert.match(flip.summary, /within the same parent, to the left\./);
  assert.deepEqual([(await content(w, s.$인물))!.side, (await content(w, s.$인물))!.order], ['left', before]);
  // 같은 부모 안에서 차례만 바꾸면 쪽은 그대로다
  ok(await w.apply(w.ai, flip.revision, [{ op: 'node.move', input: { node: s.$인물, after: s.$장소 } }]));
  assert.equal((await content(w, s.$인물))!.side, 'left');
  const rev = await w.latest();
  fail(await w.apply(w.ai, rev, [{ op: 'node.move', input: { node: s.$인물, parent: s.$주인공 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, rev, [{ op: 'node.move', input: { node: s.$인물 } }]), 'INVALID_INPUT');
  assert.match(fail(await w.apply(w.ai, rev, [{ op: 'node.move', input: { node: s.$주인공, side: 'left' } }]), 'INVALID_INPUT').summary, /only to a branch directly under the center/);
  assert.match(fail(await w.apply(w.ai, rev, [{ op: 'node.move', input: { node: s.$주인공, after: s.$항구 } }]), 'INVALID_INPUT').summary, /is not a sibling/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('연결선: 서로 다른 두 노드를 하나만 잇고, 노드를 지우면 닿은 연결선도 함께 지워진다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  assert.deepEqual(await content(w, s.$선), { from: s.$적대자, to: s.$항구, label: '지배한다' });
  fail(await w.apply(w.ai, s.rev, [{ op: 'link.add', input: { from: s.$적대자, to: s.$적대자 } }]), 'INVALID_INPUT');
  // 방향이 반대여도 같은 두 노드다
  assert.match(fail(await w.apply(w.ai, s.rev, [{ op: 'link.add', input: { from: s.$항구, to: s.$적대자 } }]), 'INVALID_INPUT').summary, /already joined by connecting line ln1/);
  fail(await w.apply(w.ai, s.rev, [{ op: 'link.add', input: { from: s.$항구, to: s.$선 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, s.rev, [{ op: 'link.add', input: { from: s.$항구, to: 'n99' } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, s.rev, [{ op: 'link.add', input: { from: s.$항구, to: s.$주인공, label: '가'.repeat(101) } }]), 'INVALID_INPUT');
  const named = ok(await w.apply(w.ai, s.rev, [
    { op: 'link.update', input: { link: s.$선, label: '빼앗으려 한다' } },
    { op: 'link.add', as: '$둘', input: { from: s.$주인공, to: s.$항구 } },
  ]));
  assert.match(named.summary, /Connecting line ln1: name "지배한다" to "빼앗으려 한다"\. Drew connecting line \(ln2\): from \(n4\) 주인공 to \(n6\) 항구 도시\./);
  assert.equal((await content(w, named.ids.$둘))!.label, '');
  fail(await w.apply(w.ai, named.revision, [{ op: 'link.update', input: { link: s.$선 } }]), 'INVALID_INPUT');
  // 장소를 지우면 그 아래 항구 도시와, 항구 도시에 닿은 연결선 둘이 함께 지워진다
  const gone = ok(await w.apply(w.ai, named.revision, [{ op: 'node.remove', input: { node: s.$장소 } }]));
  assert.match(gone.summary, /Deleted node \(n3\): 장소, with 1 node under it, with 2 connecting lines that touched it\./);
  assert.equal(await content(w, s.$선), undefined);
  assert.equal(await content(w, named.ids.$둘), undefined);
  assert.equal(await content(w, s.$적대자) !== undefined, true);
  assert.doesNotMatch(await mapText(w), /Connecting lines/);
  const again = ok(await w.apply(w.ai, gone.revision, [{ op: 'link.add', as: '$셋', input: { from: s.$주인공, to: s.$적대자, label: '맞선다' } }]));
  ok(await w.apply(w.ai, again.revision, [{ op: 'link.remove', input: { link: again.ids.$셋 } }]));
  assert.equal(await content(w, again.ids.$셋), undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('AI 읽기: 쪽과 색, 연결선 목록, 노드 id 로 좁혀 읽기', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'node.update', input: { node: s.$장소, color: 'green' } }, { op: 'node.update', input: { node: s.$주인공, color: 'red' } }]));
  const whole = await mapText(w);
  assert.equal(whole.slice(whole.indexOf('Center (')).trimEnd(), [
    'Center (n1) 새 소설의 세계',
    '- (n2) [right] 인물',
    '  - (n4) [red] 주인공',
    '  - (n5) 적대자',
    '- (n3) [left, green] 장소',
    '  - (n6) 항구 도시',
    '',
    'Connecting lines',
    '- (ln1) (n5) 적대자 -> (n6) 항구 도시: 지배한다',
  ].join('\n'));
  const narrow = await w.reads.readConcept(w.ai, { target: s.$장소 });
  assert.match(narrow.text, /Nodes above\n- \(n1\) \*? ?새 소설의 세계\n\nNode read \(n3\)/);
  assert.match(narrow.text, /Connecting lines that touch the nodes read\n- \(ln1\)/);
  assert.doesNotMatch(narrow.text.split('\nMemo box')[0], /주인공/);
  assert.match(narrow.scope, /Read node n3 and everything under it/);
  await assert.rejects(async () => { const r = await w.reads.readConcept(w.ai, { target: 'n99' }); assert.equal((r as any).ok, false); throw new Error('거절'); });
  const empty = await world('sqlite::memory:', [mindmap]);
  assert.match((await empty.reads.readConcept(empty.ai)).text, /The mind map is empty/);
  const body = await screen(w);
  assert.equal(body.root, 'n1');
  assert.deepEqual(body.colors, MM_COLORS);
  assert.deepEqual(body.links, [{ id: 'ln1', from: 'n5', to: 'n6', label: '지배한다' }]);
});

test('배치: 쪽대로 양쪽에 놓이고 겹치지 않으며, 접으면 아래가 사라지고 연결선은 보이는 위 노드에 이어진다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const body = await screen(w);
  const m = layoutMap(body.nodes, body.links, {});
  const at = (id: string) => m.nodes.find((n) => n.id === id)!;
  assert.equal(m.nodes.length, 6);
  assert.ok(at(s.$인물).x > at(s.$가운데).x + at(s.$가운데).w, '오른쪽 가지는 가운데의 오른쪽');
  assert.ok(at(s.$장소).x + at(s.$장소).w < at(s.$가운데).x, '왼쪽 가지는 가운데의 왼쪽');
  assert.ok(at(s.$항구).x + at(s.$항구).w < at(s.$장소).x, '왼쪽 가지의 아래 노드는 더 왼쪽');
  assert.ok(at(s.$주인공).y + at(s.$주인공).h < at(s.$적대자).y, '형제는 차례대로 위에서 아래로');
  for (const a of m.nodes) {
    assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= m.width && a.y + a.h <= m.height, `${a.id} 가 그림 안에 있다`);
    for (const b of m.nodes) if (a.id < b.id) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id} 와 ${b.id} 가 겹치지 않는다`);
  }
  // 색을 주지 않은 첫 단계 가지는 차례대로 서로 다른 색, 아래 노드는 위 가지의 색
  assert.deepEqual([at(s.$가운데).color, at(s.$인물).color, at(s.$장소).color, at(s.$적대자).color], [null, 'red', 'orange', 'red']);
  assert.equal(m.edges.length, 5);
  assert.deepEqual(m.links.map((l) => [l.id, l.label, l.rerouted]), [['ln1', '지배한다', false]]);
  const folded = layoutMap(body.nodes, body.links, { collapsed: [s.$장소, s.$주인공] });
  assert.deepEqual(folded.nodes.map((n) => n.id).sort(), ['n1', 'n2', 'n3', 'n4', 'n5']);
  assert.deepEqual([folded.nodes.find((n) => n.id === s.$장소)!.collapsed, folded.nodes.find((n) => n.id === s.$장소)!.hidden], [true, 1]);
  assert.equal(folded.nodes.find((n) => n.id === s.$주인공)!.collapsed, false, '아래 노드가 없으면 접힌 것으로 치지 않는다');
  assert.equal(folded.links[0].rerouted, true);
  // 가운데 주제를 접으면 가운데 하나만 남고, 양쪽의 아래 노드 수가 모두 hidden 에 들어가며, 두 끝이 가운데로 모인 연결선은 그리지 않는다
  const center = layoutMap(body.nodes, body.links, { collapsed: [s.$가운데] });
  assert.deepEqual(center.nodes.map((n) => [n.id, n.collapsed, n.hidden]), [[s.$가운데, true, 5]]);
  assert.deepEqual([center.edges, center.links], [[], []]);
  assert.deepEqual([center.nodes[0].x, center.nodes[0].y, center.width, center.height], [32, 32, center.nodes[0].w + 64, center.nodes[0].h + 64]);
  // 가운데와 그 아래를 함께 접어도 같고, 가운데를 펴면 접어 둔 가지는 접힌 채 나온다
  assert.deepEqual(layoutMap(body.nodes, body.links, { collapsed: [s.$인물, s.$장소, s.$가운데] }).nodes.map((n) => n.id), [s.$가운데]);
  const reopened = layoutMap(body.nodes, body.links, { collapsed: [s.$인물, s.$장소] });
  assert.deepEqual(reopened.nodes.map((n) => [n.id, n.collapsed]), [[s.$가운데, false], [s.$인물, true], [s.$장소, true]]);
  // 아래 노드가 없는 가운데 주제는 접힌 것으로 치지 않는다
  assert.equal(layoutMap([{ id: 'n1', parent: null, title: '혼자', side: null, color: null }], [], { collapsed: ['n1'] }).nodes[0].collapsed, false);
  // 긴 이름은 여러 줄로 나뉘고 상자가 그만큼 높아진다
  const long = layoutMap([{ id: 'n1', parent: null, title: '가운데', side: null, color: null }, { id: 'n2', parent: 'n1', title: '아주 긴 이름을 가진 가지는 한 줄에 다 들어가지 않아서 여러 줄로 나뉜다', side: 'right', color: null }], [], {});
  assert.ok(long.nodes[1].lines.length > 1);
  assert.ok(long.nodes[1].w <= 220 + 28 + 1);
  assert.ok(checkDeterministic(() => layoutMap(body.nodes, body.links, {}), (v) => JSON.stringify(v)));
  assert.deepEqual(layoutMap([], [], {}), { width: 0, height: 0, nodes: [], edges: [], links: [] });
});

test('AI 안내: 읽는 방법은 글(read_concept)이 기본이고 그림(read_image)은 모양을 볼 때만이며 read_content 는 없다', async () => {
  const guide = String((await callExtra('describe', [])).aiGuide);
  assert.match(guide, /How to read this screen: read it as text with read_concept\./);
  assert.match(guide, /use read_image only to see the shape/);
  assert.match(guide, /There is no read_content for this screen\./);
});

test('화면 파일의 배치 계산은 src/layout.js 와 같은 글이다', () => {
  const cut = (text: string) => text.replace(/\r\n/g, '\n').split('// layout:begin')[1]?.split('// layout:end')[0];
  const src = cut(fs.readFileSync(new URL('./layout.js', import.meta.url), 'utf8'));
  const ui = cut(fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8'));
  assert.ok(src && src.includes('function layoutMap'));
  assert.equal(ui, src, 'node packages/plugin-mindmap/build.mjs 로 화면 파일에 다시 넣는다');
});

test('선택 설명: 경로와 아래 노드와 연결선, 접힌 채 고른 것, 그 뒤 지워진 것, 고른 것이 없을 때', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const st = await snap(w);
  const one = callExtra('describeSelection', [st, { selection: selection({ nodes: [s.$인물], collapsed: [s.$인물] }), redrawn: null, current: 'h2' }]);
  assert.deepEqual([one.targets, one.gone], [[s.$인물], []]);
  assert.match(one.text, /Revision when selected: h2\.\nSelected nodes \(1\):\n- \(n2\) 인물: path 새 소설의 세계 > 인물\. It is a right branch\. 2 nodes under it \(2 directly under: \(n4\) 주인공, \(n5\) 적대자\)\. It was folded on the person's screen, so the nodes under it were not visible\./);
  // 가운데 주제를 접은 채 고른 것도 같은 문장으로 적는다
  const center = callExtra('describeSelection', [st, { selection: selection({ nodes: [s.$가운데], collapsed: [s.$가운데] }), redrawn: null, current: 'h2' }]);
  assert.match(center.text, /- \(n1\) 새 소설의 세계: it is the center topic\. 5 nodes under it \(2 directly under: \(n2\) 인물, \(n3\) 장소\)\. It was folded on the person's screen, so the nodes under it were not visible\./);
  const two = callExtra('describeSelection', [st, { selection: selection({ nodes: [s.$적대자, s.$가운데], links: [s.$선] }), redrawn: null, current: 'h9' }]);
  assert.match(two.text, /Something changed after that \(now h9\)/);
  assert.match(two.text, /- \(n5\) 적대자: path 새 소설의 세계 > 인물 > 적대자\. It has no nodes under it\. Connecting lines that touch it: \(ln1\) \(n5\) 적대자 -> \(n6\) 항구 도시: 지배한다\./);
  assert.match(two.text, /- \(n1\) 새 소설의 세계: it is the center topic\./);
  assert.match(two.text, /Selected connecting lines \(1\):\n- \(ln1\) \(n5\) 적대자 -> \(n6\) 항구 도시: 지배한다/);
  assert.match(two.text, /More than one node is selected/);
  assert.deepEqual(two.targets, [s.$적대자, s.$가운데, s.$선]);
  const none = callExtra('describeSelection', [st, { selection: selection({}), redrawn: null }]);
  assert.match(none.text, /about the whole picture \(center \(n1\) 새 소설의 세계\)/);
  ok(await w.apply(w.ai, s.rev, [{ op: 'node.remove', input: { node: s.$장소 } }]));
  const after = callExtra('describeSelection', [await snap(w), { selection: selection({ nodes: [s.$항구], links: [s.$선], labels: { [s.$항구]: '항구 도시', [s.$선]: '적대자 -> 항구 도시' } }), redrawn: null }]);
  assert.deepEqual([after.targets, after.gone], [[], [s.$항구, s.$선]]);
  assert.match(after.text, /- \(n6\) 항구 도시 \(deleted since\)/);
  for (const bad of [null, {}, { format: 'x' }, selection({ nodes: 'n1' as never }), { ...selection({}), rev: 3 }, selection({ collapsed: [1] as never })]) {
    assert.equal(callExtra('describeSelection', [st, { selection: bad, redrawn: null }]).error, 'INVALID_INPUT', JSON.stringify(bad));
  }
  assert.ok(checkDeterministic(() => callExtra('describeSelection', [st, { selection: selection({ nodes: [s.$인물] }), redrawn: null }]), (v) => JSON.stringify(v)));
});

test('SVG 출력: 모든 노드와 연결선이 들어 있고, 글의 특수 글자를 바꿔 적으며, 같은 상태면 같은 파일이다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.rev, [{ op: 'node.add', input: { parent: s.$장소, title: '<성> & "탑"' } }]));
  const st = await snap(w);
  const out = callExtra('renderOutput', [st, { format: 'svg', revision: 'h3' }]);
  assert.equal(out.ok, true);
  assert.equal(out.mediaType, 'image/svg+xml; charset=utf-8');
  assert.equal(out.fileName, '새 소설의 세계.svg');
  assert.match(out.content, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="[\d.]+" height="[\d.]+"/);
  assert.match(out.content, /<!-- aic\.mindmap 0.2.8; revision h3 -->/);
  for (const title of ['새 소설의 세계', '인물', '주인공', '적대자', '장소', '항구 도시', '지배한다']) assert.ok(out.content.includes(`>${title}<`), title);
  assert.ok(out.content.includes('&lt;성&gt; &amp; &quot;탑&quot;'));
  assert.equal((out.content.match(/<rect /g) ?? []).length, 1 + 7, '바탕 하나와 노드 일곱');
  assert.equal((out.content.match(/<polygon /g) ?? []).length, 1);
  assert.doesNotMatch(out.content, /<script|href=|NaN|undefined|Infinity/);
  assert.deepEqual(out.basis, { root: 'n1', revision: 'h3', nodes: 7, links: 1 });
  // 파일의 배치는 화면이 쓰는 배치 계산과 같다
  const body = (await w.reads.readConcept(w.ai)).body as ScreenData;
  const m = layoutMap(body.nodes, body.links, {});
  for (const n of m.nodes) assert.ok(out.content.includes(`<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}"`), `${n.id} 의 위치`);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [st, { format: 'svg', revision: 'h3' }]), (v) => JSON.stringify(v)));
  // html 은 viewer.test.ts 가 본다. 그 밖의 형식은 만들지 않는다
  assert.equal(callExtra('renderOutput', [st, { format: 'pdf' }]).error, 'UNSUPPORTED_CAPABILITY');
  const empty = await world('sqlite::memory:', [mindmap]);
  assert.equal(callExtra('renderOutput', [await snap(empty), { format: 'svg' }]).error, 'INVALID_STATE');
});

test('사람과 AI 가 같은 그림을 고친다: 사람이 만든 노드에 AI 가 가지를 더하고, 메모가 노드를 가리킨다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const h = ok(await w.apply(w.human, s.rev, [{ op: 'node.add', as: '$사건', input: { parent: s.$가운데, title: '사건', side: 'left' } }]));
  const a = ok(await w.apply(w.ai, h.revision, [
    { op: 'node.add', input: { parent: h.ids.$사건, title: '항구 봉쇄' } },
    { op: 'core.memo.add', as: '$m', input: { text: `[사건](${h.ids.$사건}) 은 3장까지만 다룬다` } },
  ]));
  assert.match(await mapText(w), /- \(n7\) \[left\] 사건\n  - \(n8\) 항구 봉쇄/);
  const memos = await w.reads.readMemos(w.ai);
  assert.deepEqual(memos.memos.find((x) => x.id === a.ids.$m)!.targets, [{ id: h.ids.$사건, deleted: false }]);
  assert.deepEqual(runner.call(mindmap, 'resolveTarget', [await snap(w), { id: h.ids.$사건 }] as never), { found: true, label: 'Node n7: 사건' });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('스티커: 새 메모와 함께 붙이거나 있는 메모를 붙이고, 같은 노드에 두 번은 붙이지 않는다(트리와 같다)', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const r = ok(await w.apply(w.human, s.rev, [
    { op: 'core.memo.add', as: '$m', input: { text: '적대자가 항구를 지배하게 된 까닭은 아직 정하지 않았다' } },
    { op: 'sticker.add', as: '$st', input: { memo: '$m', node: s.$적대자 } },
  ]));
  const memo = r.ids.$m;
  assert.match(memo, /^memo\d+$/);
  assert.equal(r.ids.$st, 'st1');
  assert.deepEqual(await content(w, r.ids.$st, 'human'), { memo, node: s.$적대자 });
  assert.match(r.summary, /Attached sticker \(st1\): memo memo\d+ to \(n5\) 적대자\./);
  const m = (await w.reads.readMemos(w.human)).memos.find((x) => x.id === memo)!;
  assert.equal(m.stickers, 1, '코어가 스티커로 알아본다');
  // 있는 메모를 다른 노드에도 붙인다. 메모는 복제되지 않는다
  const more = ok(await w.apply(w.human, r.revision, [
    { op: 'sticker.add', as: '$a', input: { memo, node: s.$항구 } },
    { op: 'sticker.add', as: '$b', input: { memo, node: s.$가운데 } },
  ]));
  assert.equal((await w.reads.readMemos(w.human)).memos.filter((x) => !x.deleted).length, 1);
  assert.match(fail(await w.apply(w.human, more.revision, [{ op: 'sticker.add', input: { memo, node: s.$항구 } }]), 'INVALID_INPUT').summary, /is already attached to .* as sticker st2/);
  assert.match(fail(await w.apply(w.human, more.revision, [{ op: 'sticker.attach', input: { sticker: r.ids.$st, node: s.$항구 } }]), 'INVALID_INPUT').summary, /is already attached to .* as sticker st2/);
  // 없는 메모는 코어가 거절하고, 메모 꼴이 아닌 id 와 없는 노드는 플러그인이 거절한다
  fail(await w.apply(w.human, more.revision, [{ op: 'sticker.add', input: { memo: 'memo99', node: s.$인물 } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.human, more.revision, [{ op: 'sticker.add', input: { memo: s.$인물, node: s.$인물 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.human, more.revision, [{ op: 'sticker.add', input: { memo: '$없음', node: s.$인물 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.human, more.revision, [{ op: 'core.memo.add', as: '$x', input: { text: '붙일 곳이 없다' } }, { op: 'sticker.add', input: { memo: '$x', node: 'n99' } }]), 'TARGET_NOT_FOUND');
  assert.equal((await w.reads.readMemos(w.human)).memos.length, 1, '붙일 노드가 없으면 메모도 생기지 않는다');
  const text = (await w.reads.readConcept(w.human)).text;
  assert.match(text, /Center \(n1\)[^\n]*새 소설의 세계\n  Sticker \(st3\)[^\n]*: memo memo\d+/);
  assert.match(text, /  - \(n5\)[^\n]*적대자\n    Sticker \(st1\)[^\n]*: memo memo\d+/);
  const body = (await w.reads.readConcept(w.human)).body as ScreenData;
  assert.deepEqual(body.stickers.map((x) => [x.id, x.node]), [['st1', 'n5'], ['st2', 'n6'], ['st3', 'n1']]);
  // 옮겨 붙이기와 떼기. 떼도 메모는 남는다
  const moved = ok(await w.apply(w.human, more.revision, [{ op: 'sticker.attach', input: { sticker: r.ids.$st, node: s.$주인공 } }]));
  assert.equal((await content(w, r.ids.$st, 'human'))!.node, s.$주인공);
  const off = ok(await w.apply(w.human, moved.revision, [{ op: 'sticker.remove', input: { sticker: more.ids.$b } }]));
  assert.match(off.summary, /Removed sticker \(st3\)\. Memo memo\d+ stays in the memo box\./);
  assert.equal((await w.reads.readMemos(w.human)).memos.find((x) => x.id === memo)!.stickers, 2);
  // 선택 설명에 붙은 스티커가 나온다
  const d = callExtra('describeSelection', [await snap(w, 'human'), { selection: selection({ nodes: [s.$주인공] }), redrawn: null }]);
  assert.match(d.text, /Stickers on it: \(st1\) memo memo\d+\. Read the memo text in the memo box\./);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('스티커: 노드를 지워도 남아 지워진 노드를 가리키고, 다른 노드로 옮기거나 뗀다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.rev, [
    { op: 'core.memo.add', as: '$m', input: { text: '항구의 이름을 정해야 한다' } },
    { op: 'sticker.add', as: '$st', input: { memo: '$m', node: s.$항구 } },
  ]));
  const gone = ok(await w.apply(w.ai, r.revision, [{ op: 'node.remove', input: { node: s.$장소 } }]));
  assert.match(gone.summary, /with 1 connecting line that touched it\. 1 sticker attached to it remain\./);
  assert.deepEqual(await content(w, r.ids.$st), { memo: r.ids.$m, node: s.$항구 });
  assert.match(await mapText(w), /Stickers left on deleted nodes\n- Sticker \(st1\): memo memo\d+, deleted node n6/);
  // 스티커가 있는 메모를 지우려 하면 코어가 먼저 경고한다(999 2.1절)
  const warn = await w.apply(w.ai, gone.revision, [{ op: 'core.memo.remove', input: { memo: r.ids.$m } }]);
  assert.equal(warn.ok, false, JSON.stringify(warn));
  const back = ok(await w.apply(w.ai, gone.revision, [{ op: 'sticker.attach', input: { sticker: r.ids.$st, node: s.$인물 } }]));
  assert.doesNotMatch(await mapText(w), /Stickers left on deleted nodes/);
  ok(await w.apply(w.ai, back.revision, [{ op: 'sticker.remove', input: { sticker: r.ids.$st } }]));
  assert.equal(await content(w, r.ids.$st), undefined);
  // 좁혀 읽으면 그 범위의 스티커가 record 에 든다
  const again = ok(await w.apply(w.ai, await w.latest(), [{ op: 'sticker.add', as: '$st', input: { memo: r.ids.$m, node: s.$적대자 } }]));
  const narrow = await w.reads.readConcept(w.ai, { target: s.$인물 });
  assert.match(narrow.text, new RegExp(`Sticker \\(${again.ids.$st}\\)`));
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('함수는 결정적이고, 결과물 생성은 하지 않는다', async () => {
  const w = await world('sqlite::memory:', [mindmap]);
  await sample(w);
  const st = await snap(w);
  assert.ok(checkDeterministic(() => runner.call(mindmap, 'project', [st, null, []]), (v) => JSON.stringify(v)));
  assert.ok(checkDeterministic(() => runner.call(mindmap, 'describe', []), (v) => JSON.stringify(v)));
  assert.equal((runner.call(mindmap, 'prepareGeneration', [st, null, 'text'] as never) as any).error, 'UNSUPPORTED_CAPABILITY');
  const d = runner.call(mindmap, 'describe', []) as any;
  assert.deepEqual(d.operations.map((o: any) => o.op), ['node.add', 'node.update', 'node.move', 'node.remove', 'link.add', 'link.update', 'link.remove', 'sticker.add', 'sticker.attach', 'sticker.remove', 'sequence.add', 'sequence.update', 'sequence.remove', 'recording.add', 'recording.remove']);
  // 안내의 예는 그대로 보내면 성공한다
  const fresh = await world('sqlite::memory:', [mindmap]);
  ok(await fresh.apply(fresh.ai, fresh.first, d.operations[0].example));
});
