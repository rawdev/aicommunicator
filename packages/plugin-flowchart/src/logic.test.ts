// 순서도의 조작과 거절, 종류 이름, Mermaid 받기와 내보내기, AI 읽기와 검사, 배치, 선택 설명, SVG 출력(docs/ko/plugins/flowchart.md).
// 실제 코어 엔진과 격리 실행기에 올려 돌린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkDeterministic, type StateSnapshot } from '@aic/plugin-sdk';
import { pluginSnapshot } from '../../core/src/index.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { FC_ALIASES, FC_KINDS, fcKindName, fcLayout, type FlowLayout } from './layout.js';
import { flowchart } from './load.ts';
import { formatMermaid, parseMermaid, type ParsedFlow } from './mermaid.ts';
import type { FlowchartSelection, ScreenData } from './logic.ts';

const snap = (w: World, who: 'ai' | 'human' = 'ai'): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w[who].participant)));
// SDK 의 PluginLogic 밖 함수라 이름을 바꿔 부른다
const callExtra = (method: string, args: unknown[]) => runner.call(flowchart, method as 'describe', args as []) as any;
const content = async (w: World, id: string) => (await snap(w)).records[id]?.content as Record<string, any> | undefined;
/** 읽기 글에서 플러그인이 쓴 부분. 그 뒤의 메모함과 내 변경 목록은 코어가 붙인다. */
const flowText = async (w: World, scope?: string) => {
  const text = (await w.reads.readConcept(w.ai, scope ? { target: scope } : null)).text.split('\nMemo box')[0].replace(/ \*/g, '');
  return text.slice(text.indexOf('\n\n') + 2).trimEnd();
};
const body = async (w: World) => (await w.reads.readConcept(w.ai)).body as ScreenData;
const selection = (over: Partial<FlowchartSelection>): FlowchartSelection => ({ format: 'aic.flowchart/selection-1', rev: 'h2', nodes: [], edges: [], ...over });
const parsed = (text: string): ParsedFlow => {
  const r = parseMermaid(text);
  assert.equal(r.ok, true, JSON.stringify(r));
  return (r as { ok: true; flow: ParsedFlow }).flow;
};

const RESET = [
  'flowchart TB',
  '  start([Start]) --> ask[/Enter email/]',
  '  ask --> found{Account exists?}',
  '  found -->|yes| send[Send reset link]',
  '  found -->|no| fail[Show an error]',
  '  fail -.->|try again| ask',
  '  send --> done([Done])',
].join('\n');

async function sample(w: World) {
  return ok(await w.apply(w.ai, await w.latest(), [{ op: 'flow.mermaid', input: { text: RESET } }]));
}

test('chart 는 작업을 만들 때 하나 생기고, 제목과 방향은 준 칸만 바뀐다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const st = await snap(w);
  assert.deepEqual(Object.values(st.records).filter((r) => r.type !== 'instance').map((r) => [r.id, r.type, r.content]), [['chart1', 'chart', { title: '', direction: 'TB' }]]);
  assert.deepEqual([(await body(w)).direction, (await body(w)).title], ['TB', '']);
  const a = ok(await w.apply(w.ai, await w.latest(), [{ op: 'chart.update', input: { direction: 'lr' } }]));
  assert.match(a.summary, /^Chart: direction top to bottom to left to right\.$/);
  const b = ok(await w.apply(w.ai, a.revision, [{ op: 'chart.update', input: { title: '  Password\n reset ', direction: 'TD' } }]));
  assert.match(b.summary, /title "" to "Password reset", direction left to right to top to bottom/);
  assert.deepEqual(await content(w, 'chart1'), { title: 'Password reset', direction: 'TB' });
  for (const input of [{}, { direction: 'XY' }, { direction: 3 }, { title: 'x'.repeat(201) }, { title: 5 }]) fail(await w.apply(w.ai, b.revision, [{ op: 'chart.update', input }]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('node.add: 종류를 빼면 process, 흔한 이름은 바꾸고 모르는 이름은 그대로 두며, key 를 빼면 id 가 key 다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const r = ok(await w.apply(w.ai, await w.latest(), [
    { op: 'node.add', as: '$a', input: { label: 'Collect the form' } },
    { op: 'node.add', as: '$b', input: { kind: 'IF', label: 'Valid?', key: 'valid' } },
    { op: 'node.add', as: '$c', input: { kind: 'Prepare Data', label: '' } },
    { op: 'node.add', as: '$d', input: { kind: 'my_shape', label: 'Line one<br>  line   two\r\n\nline three  ' } },
    { op: 'node.add', as: '$e', input: { kind: 'stadium', label: 'Begin', key: 'n77' } },
  ]));
  assert.deepEqual(await content(w, r.ids.$a), { key: 'n1', kind: 'process', label: 'Collect the form' });
  assert.deepEqual(await content(w, r.ids.$b), { key: 'valid', kind: 'decision', label: 'Valid?' });
  assert.deepEqual(await content(w, r.ids.$c), { key: 'n3', kind: 'prepare-data', label: '' });
  assert.deepEqual(await content(w, r.ids.$d), { key: 'n4', kind: 'my-shape', label: 'Line one\nline two\n\nline three' });
  // 노드 id 꼴의 key 는 그 노드 자기의 id 가 된다
  assert.deepEqual(await content(w, r.ids.$e), { key: 'n5', kind: 'start', label: 'Begin' });
  assert.match(r.summary, /Added node \(n1\) \[process\] Collect the form\. Added node \(n2, key valid\) \[decision\] Valid\? \(kind "IF" is saved as decision\)\./);
  assert.match(r.summary, /key n77 looks like a node id, so the key is the new node's own id/);
  const rev = r.revision;
  assert.match(fail(await w.apply(w.ai, rev, [{ op: 'node.add', input: { label: 'x', key: 'valid' } }]), 'INVALID_INPUT').summary, /Node n2 already has the key "valid"/);
  assert.match(fail(await w.apply(w.ai, rev, [{ op: 'node.add', input: { label: 'x', key: 'end' } }]), 'INVALID_INPUT').summary, /"end" is a Mermaid word/);
  for (const key of ['e3', 'chart2', '한글', 'a b', 'x'.repeat(41), '']) fail(await w.apply(w.ai, rev, [{ op: 'node.add', input: { label: 'x', key } }]), 'INVALID_INPUT');
  for (const input of [{}, { label: 3 }, { label: 'x'.repeat(501) }, { label: 'x', kind: 'bad!' }, { label: 'x', kind: '' }, { label: 'x', kind: 'a'.repeat(31) }]) fail(await w.apply(w.ai, rev, [{ op: 'node.add', input }]), 'INVALID_INPUT');
  // 임시 이름과 같은 글은 받지 않는다
  fail(await w.apply(w.ai, rev, [{ op: 'node.add', as: '$z', input: { label: 'x' } }, { op: 'node.add', input: { label: '$z' } }]), 'INVALID_INPUT');
  // node.update: 준 칸만 바뀐다. key 는 겹치지 않고, 노드 id 꼴은 자기 id 일 때만 받는다
  const u = ok(await w.apply(w.ai, rev, [{ op: 'node.update', input: { node: 'valid', kind: 'diamond', label: 'Form valid?' } }]));
  assert.match(u.summary, /Node n2: text "Valid\?" to "Form valid\?"/);
  assert.equal((await content(w, 'n2'))!.kind, 'decision');
  assert.match(fail(await w.apply(w.ai, u.revision, [{ op: 'node.update', input: { node: 'n1', key: 'n2' } }]), 'INVALID_INPUT').summary, /always that node's own id/);
  ok(await w.apply(w.ai, u.revision, [{ op: 'node.update', input: { node: 'n2', key: 'n2' } }]));
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.update', input: { node: 'n1' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.update', input: { node: 'nope', label: 'x' } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.update', input: { node: 'chart1', label: 'x' } }]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('노드를 지우면 닿은 화살표도 지워지고, 화살표는 id 나 key 로 잇고 여러 개와 자기에게 돌아오는 것도 된다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  assert.deepEqual((await body(w)).edges.map((e) => e.id), ['e1', 'e2', 'e3', 'e4', 'e5', 'e6']);
  const gone = ok(await w.apply(w.ai, s.revision, [{ op: 'node.remove', input: { node: 'found' } }]));
  assert.match(gone.summary, /^Deleted node \(n3 found\) \[decision\] Account exists\?, with 3 edges that touched it\.$/);
  const b = await body(w);
  assert.deepEqual(b.nodes.map((n) => n.id), ['n1', 'n2', 'n4', 'n5', 'n6']);
  assert.deepEqual(b.edges.map((e) => e.id), ['e1', 'e5', 'e6']);
  const add = ok(await w.apply(w.ai, gone.revision, [
    { op: 'edge.add', as: '$x', input: { from: 'ask', to: 'n4', label: 'ok' } },
    { op: 'edge.add', as: '$y', input: { from: 'n2', to: 'send', label: 'skip', line: 'thick' } },
    { op: 'edge.add', as: '$z', input: { from: 'fail', to: 'fail', label: 'again' } },
  ]));
  assert.match(add.summary, /Drew edge \(e7\) n2 ask -> n4 send: ok\. Drew edge \(e8\) n2 ask -> n4 send: skip \[thick\]\. Drew edge \(e9\) n5 fail -> n5 fail: again\./);
  const rev = add.revision;
  fail(await w.apply(w.ai, rev, [{ op: 'edge.add', input: { from: 'nope', to: 'n4' } }]), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, rev, [{ op: 'edge.add', input: { from: 'e1', to: 'n4' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, rev, [{ op: 'edge.add', input: { from: 'n1', to: 'n4', line: 'wavy' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, rev, [{ op: 'edge.add', input: { from: 'n1', to: 'n4', label: 'x'.repeat(101) } }]), 'INVALID_INPUT');
  const u = ok(await w.apply(w.ai, rev, [{ op: 'edge.update', input: { edge: 'e8', to: 'done', label: '', line: 'dotted' } }]));
  assert.match(u.summary, /Edge e8: n2 ask -> n4 send: skip \[thick\] became n2 ask -> n6 done \[dotted\]/);
  assert.deepEqual(await content(w, 'e8'), { from: 'n2', to: 'n6', label: '', line: 'dotted' });
  fail(await w.apply(w.ai, u.revision, [{ op: 'edge.update', input: { edge: 'e8' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, u.revision, [{ op: 'edge.update', input: { edge: 'n2', label: 'x' } }]), 'INVALID_INPUT');
  const r = ok(await w.apply(w.ai, u.revision, [{ op: 'edge.remove', input: { edge: 'e9' } }]));
  assert.match(r.summary, /Deleted edge \(e9\) n5 fail -> n5 fail: again/);
  assert.equal(await content(w, 'e9'), undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('종류 이름: 설계 표의 흔한 이름은 바뀌고, 바꾼 이름은 아는 종류나 prepare 이며 다시 바꿔도 같다', () => {
  const table: Record<string, string[]> = {
    start: ['begin'], end: ['stop', 'finish'], process: ['step', 'action', 'task'], decision: ['if', 'condition', 'choice'],
    io: ['input', 'output', 'inout'], subprocess: ['subroutine', 'call', 'predefined'], database: ['db', 'storage', 'data'],
    document: ['doc', 'report'], manual: ['manual-input'], connector: ['circle', 'junction'], note: ['comment'],
  };
  for (const [kind, names] of Object.entries(table)) {
    assert.ok(FC_KINDS.includes(kind), kind);
    for (const name of names) assert.equal(fcKindName(name), kind, name);
    assert.equal(fcKindName(kind), kind);
  }
  for (const target of new Set(Object.values(FC_ALIASES))) {
    assert.ok(FC_KINDS.includes(target) || target === 'prepare', target);
    assert.equal(fcKindName(target), target, `${target} 는 다시 바꿔도 같다`);
  }
  assert.equal(fcKindName('  Manual Input '), 'manual');
  assert.equal(fcKindName('Loop_Limit'), 'loop-limit');
  assert.equal(fcKindName('!'), null);
});

test('Mermaid 받기: 모양, 화살표와 이름, 이어 쓰기, &, 따옴표, 주석, 앞머리 제목, 읽지 않는 줄을 센다', async () => {
  const text = [
    '%% the order flow',
    '---',
    'title: Order flow',
    '---',
    'graph LR',
    '  %% a comment line',
    '  a([Begin]) --> b[Step one] --> c{OK?}',
    '  c -- yes --> d[(Orders DB)]',
    '  c -->|"no (retry)"| e[[Retry later]]',
    '  e -.-> b',
    '  d & e ==> f((J))',
    '  f --> g[/Print receipt/]',
    '  g --> h[\\Manual check\\]',
    '  h --> i>A note]',
    '  i --- j(Rounded)',
    '  j --> k@{ shape: doc, label: "Report" }',
    '  k --> l@{ shape: hex, label: "Prep" }',
    '  l --> m@{ shape: stadium, label: "End" }',
    '  m --> n["Quote (with brackets) and #quot;marks#quot;<br>second line"]; n --> o[/Fill the form\\]',
    '  classDef red fill:#f00',
    '  class a red',
    '  style b fill:#eee',
    '  click c call()',
    '  linkStyle 0 stroke:#f00',
    '  subgraph S [Group]',
    '    direction TB',
    '    x1[In group]',
    '  end',
    '  b:::red --> x1',
  ].join('\n');
  const f = parsed(text);
  assert.deepEqual([f.direction, f.title], ['LR', 'Order flow']);
  assert.deepEqual(f.order, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'x1']);
  const kinds = Object.fromEntries([...f.nodes.values()].map((n) => [n.key, n.kind]));
  assert.deepEqual(kinds, { a: 'start', b: 'process', c: 'decision', d: 'database', e: 'subprocess', f: 'connector', g: 'io', h: 'io', i: 'note', j: 'process', k: 'document', l: 'prepare', m: 'end', n: 'process', o: 'manual', x1: 'process' });
  assert.equal(f.nodes.get('n')!.label, 'Quote (with brackets) and "marks"\nsecond line');
  assert.deepEqual(f.edges.map((e) => `${e.from}>${e.to}:${e.label}:${e.line}`), [
    'a>b::solid', 'b>c::solid', 'c>d:yes:solid', 'c>e:no (retry):solid', 'e>b::dotted', 'd>f::thick', 'e>f::thick', 'f>g::solid',
    'g>h::solid', 'h>i::solid', 'i>j::solid', 'j>k::solid', 'k>l::solid', 'l>m::solid', 'm>n::solid', 'n>o::solid', 'b>x1::solid',
  ]);
  assert.deepEqual(f.skipped, [['classDef', 1], ['class', 1], ['style', 1], ['click', 1], ['linkStyle', 1], ['subgraph', 1], ['direction', 1], ['end', 1], [':::class', 1]]);
  assert.equal(f.plainEnds, 1, 'i --- j 는 화살촉이 없다');
  // 조작으로 넣으면 요약에 읽지 않은 줄과 화살촉 없는 선을 알린다
  const w = await world('sqlite::memory:', [flowchart]);
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'flow.mermaid', input: { text } }]));
  assert.match(r.summary, /^Read the Mermaid text \(replace\)\. Nodes: 16 added\. Edges: 17 added\. New nodes \(key id\): a n1, b n2, /);
  assert.match(r.summary, /Direction top to bottom to left to right\. Title "Order flow"\. Skipped what it does not read: classDef 1, class 1, style 1, click 1, linkStyle 1, subgraph 1, direction 1, end 1, :::class 1\. 1 edge without an arrow head or with another end is drawn as an arrow to the second node\./);
  const b = await body(w);
  assert.deepEqual([b.direction, b.title, b.nodes.length, b.edges.length], ['LR', 'Order flow', 16, 17]);
  assert.deepEqual(b.nodes.find((n) => n.key === 'x1'), { id: 'n16', key: 'x1', kind: 'process', label: 'In group' });
  // 모양 없이 이름만 쓴 새 노드는 이름이 글이고 process 다. 둥근 막대는 들어오는 것이 없으면 start, 있으면 end 다
  const g = parsed('flowchart TB\n  A --> B([Stop])\n  C([Go]) --> A\n  D([Alone])');
  assert.deepEqual([...g.nodes.values()].map((n) => [n.key, n.kind, n.label]), [['A', null, null], ['B', 'end', 'Stop'], ['C', 'start', 'Go'], ['D', 'start', 'Alone']]);
  // 한 줄에 머리와 문장, 세미콜론, 줄 끝 주석
  const h = parsed('graph TD; A-->B; B-->C %% done');
  assert.deepEqual([h.direction, h.edges.length], ['TB', 2]);
  assert.equal(parsed('flowchart\n  A --> B').direction, null, '방향을 적지 않으면 null 이고 지금 방향을 지킨다');
});

test('Mermaid 의 문법 오류는 줄 번호와 이유를 적어 거절하고 아무것도 바꾸지 않는다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const before = await body(w);
  const cases: Array<[string, RegExp]> = [
    ['A --> B', /^Line 1: start with "flowchart TB"/],
    ['sequenceDiagram\n  A->>B: hi', /^Line 1: this is a sequenceDiagram, not a flowchart/],
    ['flowchart XY\n  A --> B', /^Line 1: the direction "XY" is unknown/],
    ['flowchart TB\n  A --> B\n  B --> C[not closed\n  C --> D', /^Line 3: a node text is not closed with \]/],
    ['flowchart TB\n  시작[Start] --> B', /^Line 2: node names \(keys\) must use English letters/],
    ['flowchart TB\n  end --> A', /^Line 2: "end" is a Mermaid word/],
    ['flowchart TB\n  A --> B\n\n  A -->', /^Line 4: a node name is missing at the end of the line/],
    ['flowchart TB\n  A ~~~ B', /^Line 2: invisible links \(~~~\) are not drawn/],
    ['flowchart TB\n  A B', /^Line 2: expected an arrow such as --> at "B"/],
    ['---\ntitle: x\nflowchart TB', /^Line 1: the front matter that starts with --- has no closing ---/],
    ['flowchart TB\n  A["open quote] --> B', /^Line 2: a quoted text has no closing "/],
    ['flowchart TB\n  A@{ shape: "bad shape!" } --> B', /^Line 2: the shape "bad shape!" is not a short name/],
    [`flowchart TB\n  A[${'x'.repeat(501)}]`, /^Line 2: a node text can be up to 500 characters/],
    ['flowchart TB\n  A -->|' + 'x'.repeat(101) + '| B', /^Line 2: an edge text can be up to 100 characters/],
    ['flowchart TB\n  e1 --> B', /^Line 2: The key "e1" looks like an edge or chart id/],
  ];
  for (const [text, why] of cases) {
    const r = fail(await w.apply(w.ai, s.revision, [{ op: 'flow.mermaid', input: { text } }]), 'INVALID_INPUT');
    assert.match(r.summary, why, text);
    assert.match(r.summary, /Nothing was changed\.$/, text);
  }
  for (const input of [{}, { text: '  ' }, { text: RESET, mode: 'add' }, { text: 5 }]) fail(await w.apply(w.ai, s.revision, [{ op: 'flow.mermaid', input }]), 'INVALID_INPUT');
  // 앞 조작이 성공해도 같은 요청의 Mermaid 가 틀리면 모두 거절된다
  fail(await w.apply(w.ai, s.revision, [{ op: 'chart.update', input: { title: 'x' } }, { op: 'flow.mermaid', input: { text: 'flowchart TB\n  A B' } }]), 'INVALID_INPUT');
  assert.deepEqual(await body(w), before);
  assert.equal(await w.latest(), s.revision);
});

test('replace: key 가 같은 노드는 id 가 이어지고, 글에 없는 노드와 화살표는 지워지며, 화살표는 같은 두 노드 사이의 차례로 이어진다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const text = [
    'flowchart TB',
    '  start([Start]) --> ask[/Enter email/]',
    '  ask --> found{Is there an account?}',
    '  found -->|ok| send[Send reset link]',
    '  found -->|maybe| send',
    '  found -->|no| log[(Audit log)]',
    '  send --> done([Done])',
  ].join('\n');
  const r = ok(await w.apply(w.ai, s.revision, [{ op: 'flow.mermaid', input: { text } }]));
  assert.match(r.summary, /^Read the Mermaid text \(replace\)\. Nodes: 1 added, 1 changed, 4 unchanged, 1 deleted\. Edges: 2 added, 1 changed, 3 unchanged, 2 deleted\. New nodes \(key id\): log n7\. Check: These never reach an end node: n7 log\.$/);
  const b = await body(w);
  assert.deepEqual(b.nodes.map((n) => [n.id, n.key]), [['n1', 'start'], ['n2', 'ask'], ['n3', 'found'], ['n4', 'send'], ['n6', 'done'], ['n7', 'log']]);
  assert.equal(b.nodes.find((n) => n.id === 'n3')!.label, 'Is there an account?');
  // found -> send 의 첫 화살표(e3)는 id 를 지키고 이름만 바뀐다. 둘째는 새 화살표다
  assert.deepEqual(b.edges.map((e) => [e.id, e.from, e.to, e.label]), [['e1', 'n1', 'n2', ''], ['e2', 'n2', 'n3', ''], ['e3', 'n3', 'n4', 'ok'], ['e6', 'n4', 'n6', ''], ['e7', 'n3', 'n4', 'maybe'], ['e8', 'n3', 'n7', 'no']]);
  // 같은 글을 다시 넣으면 바뀌는 것이 없다
  const again = ok(await w.apply(w.ai, r.revision, [{ op: 'flow.mermaid', input: { text } }]));
  assert.match(again.summary, /Nodes: 6 unchanged\. Edges: 6 unchanged\./);
  assert.deepEqual(await body(w), b);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('merge: 지우지 않고 더하고 바꾸기만 하며, 두 끝과 이름이 같은 화살표는 같은 것이고, 방향은 적었을 때만 바뀐다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const lr = ok(await w.apply(w.ai, s.revision, [{ op: 'chart.update', input: { direction: 'LR' } }]));
  const text = ['flowchart', '  done --> archive[(Archive)]', '  found -->|yes| send', '  found -.->|no| fail', '  send[Send the link]'].join('\n');
  const r = ok(await w.apply(w.ai, lr.revision, [{ op: 'flow.mermaid', input: { text, mode: 'merge' } }]));
  assert.match(r.summary, /^Read the Mermaid text \(merge\)\. Nodes: 1 added, 1 changed, 3 unchanged\. Edges: 1 added, 1 changed, 1 unchanged\. New nodes \(key id\): archive n7\. Check: These never reach an end node: n7 archive\.$/);
  const b = await body(w);
  assert.equal(b.direction, 'LR', '방향을 적지 않았으니 그대로다');
  assert.deepEqual([b.nodes.length, b.edges.length], [7, 7]);
  assert.equal(b.nodes.find((n) => n.key === 'send')!.label, 'Send the link');
  assert.equal(b.edges.find((e) => e.id === 'e4')!.line, 'dotted', '두 끝과 이름이 같은 화살표는 선만 바뀐다');
  assert.deepEqual(b.edges.at(-1), { id: 'e7', from: 'n6', to: 'n7', label: '', line: 'solid' });
});

test('내보낸 Mermaid 글을 다시 넣으면 같은 작업이 된다(제목, 방향, 모르는 종류, 줄 바꿈, 특수 글자, 빈 글)', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  ok(await w.apply(w.ai, await w.latest(), [
    { op: 'chart.update', input: { title: 'Weird "title": x\\y', direction: 'RL' } },
    { op: 'node.add', as: '$a', input: { kind: 'start', label: 'Start', key: 'a' } },
    { op: 'node.add', as: '$b', input: { kind: 'document', label: 'Report "Q3" [draft] | final', key: 'b' } },
    { op: 'node.add', as: '$c', input: { kind: 'manual', label: 'Type the code\nthen press OK', key: 'c' } },
    { op: 'node.add', as: '$d', input: { kind: 'my-kind', label: 'Something {odd} (x) <y> #1;', key: 'd' } },
    { op: 'node.add', as: '$e', input: { kind: 'connector', label: '' } },
    { op: 'node.add', as: '$f', input: { kind: 'io', label: 'a/b\\c', key: 'f' } },
    { op: 'node.add', as: '$g', input: { kind: 'note', label: 'Remember: 한글도 된다', key: 'g' } },
    { op: 'node.add', as: '$h', input: { kind: 'decision', label: 'OK?', key: 'h' } },
    { op: 'node.add', as: '$i', input: { kind: 'database', label: 'DB', key: 'i' } },
    { op: 'node.add', as: '$j', input: { kind: 'subprocess', label: 'Sub', key: 'j' } },
    { op: 'node.add', as: '$k', input: { kind: 'end', label: 'End', key: 'k' } },
    { op: 'edge.add', input: { from: '$a', to: '$b', label: 'a | b "c"' } },
    { op: 'edge.add', input: { from: '$b', to: '$c', line: 'dotted' } },
    { op: 'edge.add', input: { from: '$c', to: '$d', line: 'thick', label: 'x' } },
    { op: 'edge.add', input: { from: '$d', to: '$e' } },
    { op: 'edge.add', input: { from: '$e', to: '$f' } },
    { op: 'edge.add', input: { from: '$f', to: '$g' } },
    { op: 'edge.add', input: { from: '$g', to: '$h' } },
    { op: 'edge.add', input: { from: '$h', to: '$i', label: 'yes' } },
    { op: 'edge.add', input: { from: '$h', to: '$j', label: 'no' } },
    { op: 'edge.add', input: { from: '$i', to: '$k' } },
    { op: 'edge.add', input: { from: '$j', to: '$k' } },
    { op: 'edge.add', input: { from: '$j', to: '$j', label: 'loop' } },
  ]));
  const before = await body(w);
  const read = await flowText(w, 'mermaid');
  const text = read.slice(read.indexOf('```mermaid\n') + 11, read.lastIndexOf('```'));
  assert.match(text, /^---\ntitle: "Weird \\"title\\": x\\\\y"\n---\nflowchart RL\n/);
  assert.match(text, /\n {4}b@\{ shape: doc, label: "Report #quot;Q3#quot; \[draft\] \| final" \}\n/);
  assert.match(text, /\n {4}c@\{ shape: sl-rect, label: "Type the code<br>then press OK" \}\n/);
  assert.match(text, /\n {4}d@\{ shape: my-kind, label: /);
  assert.match(text, /\n {4}n5\(\(""\)\)\n/);
  assert.match(text, /\n {4}g>"Remember: 한글도 된다"\]\n/);
  assert.match(text, /\n {4}a -->\|"a #124; b #quot;c#quot;"\| b\n {4}b -\.-> c\n {4}c ==>\|x\| d\n/);
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'flow.mermaid', input: { text } }]));
  assert.match(r.summary, /Nodes: 11 unchanged\. Edges: 12 unchanged\./);
  assert.deepEqual(await body(w), before);
  // 읽기만으로도 같다
  const f = parsed(formatMermaid(before, before.nodes, before.edges));
  assert.deepEqual([...f.nodes.values()].map((n) => [n.key, n.kind, n.label]), before.nodes.map((n) => [n.key, n.kind, n.label]));
  assert.deepEqual([f.title, f.direction], [before.title, before.direction]);
});

test('AI 읽기: 노드마다 들어오고 나가는 화살표, 화살표 목록, 노드나 화살표 id 로 좁혀 읽기, 빈 순서도', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const empty = await flowText(w);
  assert.match(empty, /^Flowchart \(top to bottom\), 0 nodes, 0 edges\nThe flowchart is empty\. Draw the flow the person describes with one flow\.mermaid/);
  await sample(w);
  assert.equal(await flowText(w), [
    'Flowchart (top to bottom), 6 nodes, 6 edges',
    'Nodes',
    '- (n1) start [start] Start',
    '  -> (e1) n2 ask',
    '- (n2) ask [io] Enter email',
    '  <- (e1) n1 start',
    '  <- (e5) n5 fail: try again [dotted]',
    '  -> (e2) n3 found',
    '- (n3) found [decision] Account exists?',
    '  <- (e2) n2 ask',
    '  -> (e3) n4 send: yes',
    '  -> (e4) n5 fail: no',
    '- (n4) send [process] Send reset link',
    '  <- (e3) n3 found: yes',
    '  -> (e6) n6 done',
    '- (n5) fail [process] Show an error',
    '  <- (e4) n3 found: no',
    '  -> (e5) n2 ask: try again [dotted]',
    '- (n6) done [end] Done',
    '  <- (e6) n4 send',
    '',
    'Edges',
    '- (e1) n1 start -> n2 ask',
    '- (e2) n2 ask -> n3 found',
    '- (e3) n3 found -> n4 send: yes',
    '- (e4) n3 found -> n5 fail: no',
    '- (e5) n5 fail -> n2 ask: try again [dotted]',
    '- (e6) n4 send -> n6 done',
  ].join('\n'));
  const narrow = await w.reads.readConcept(w.ai, { target: 'n3' });
  const nt = narrow.text.split('\nMemo box')[0];
  assert.match(nt, /- \(n2\)[^\n]* ask \[io\] Enter email\n {2}-> \(e2\) n3 found\n/);
  assert.doesNotMatch(nt, /\(n1\)|\(n6\)|\(e1\)|\(e5\)/);
  assert.match(narrow.scope, /^Read n3 with the nodes right before and after/);
  // 화살표 id 로 좁히면 그 두 끝을 읽는다
  const viaEdge = await flowText(w, 'e5');
  assert.match(viaEdge, /Read n5, n2 with the nodes right before and after them/);
  await assert.rejects(async () => { const r = await w.reads.readConcept(w.ai, { target: 'n99' }); assert.equal((r as any).ok, false); throw new Error('거절'); });
  const st = await snap(w);
  assert.equal(callExtra('project', [st, { target: 'chart1' }, []]).error, 'INVALID_INPUT');
  assert.equal(callExtra('project', [st, { targets: ['mermaid', 'n1'] }, []]).error, 'INVALID_INPUT');
  assert.equal(callExtra('project', [st, { target: 'n99' }, []]).error, 'TARGET_NOT_FOUND');
  assert.deepEqual((runner.call(flowchart, 'project', [st, { target: 'n3' }, []] as never) as any).records, ['n2', 'n3', 'n4', 'n5', 'e2', 'e3', 'e4']);
});

test('검사: 막지 않고 알리기만 한다(시작 없음, 끝 없음, 시작에서 닿지 않음, 끝에 닿지 않음, 판단의 나가는 화살표)', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  await sample(w);
  assert.doesNotMatch(await flowText(w), /Check/, '잘 짜인 흐름에는 알림이 없다');
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'flow.mermaid', input: { text: 'flowchart TB\n  a[Do] --> q{Which?}\n  q --> b[One]\n  q --> c[Two]\n  q2{Dead end?}\n  x[Lost] --> b\n  m>Just a note] -.- a' } }]));
  assert.match(r.summary, /Check: There is no start node; give the first step the kind start\. There is no end node; give the last step the kind end\. Decision n8 q has 2 edges going out without a name; name them, for example yes and no\. Decision n11 q2 has no edge going out\.$/);
  const text = await flowText(w);
  assert.match(text, /\nCheck \(notices only; nothing is blocked\)\n- There is no start node; give the first step the kind start\.\n- There is no end node; give the last step the kind end\.\n- Decision n8 q has 2 edges going out without a name; name them, for example yes and no\.\n- Decision n11 q2 has no edge going out\.$/);
  // 시작과 끝을 주면 닿지 않는 것과 끝에 닿지 않는 것을 알린다. 노트는 흐름에서 뺀다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'flow.mermaid', input: { text: 'flowchart TB\n  s([Go]) --> a[Do] --> q{Which?}\n  q -->|one| b[One] --> e([End])\n  q -->|two| c[Two]\n  x[Lost] --> b\n  m>Just a note] -.- a' } }]));
  const t2 = await flowText(w);
  assert.match(t2, /- A start node cannot reach n12 x\.\n- These never reach an end node: n10 c\.$/);
});

test('배치: 되돌아가는 화살표는 옆으로 돌아 올라가고, 긴 화살표는 층마다 점을 지나며, 상자가 겹치지 않고, 네 방향이 같은 층을 쓴다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  await sample(w);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'edge.add', input: { from: 'start', to: 'done', label: 'skip' } }, { op: 'edge.add', input: { from: 'done', to: 'done' } }]));
  const b = await body(w);
  const lay = (dir: string) => fcLayout(b.nodes, b.edges, dir);
  const m = lay('TB');
  const at = (L: FlowLayout, id: string) => L.nodes.find((n) => n.id === id)!;
  const edge = (L: FlowLayout, id: string) => L.edges.find((e) => e.id === id)!;
  assert.deepEqual(m.nodes.map((n) => [n.id, n.layer]), [['n1', 0], ['n2', 1], ['n3', 2], ['n4', 3], ['n5', 3], ['n6', 4]]);
  assert.deepEqual(m.edges.filter((e) => e.back).map((e) => e.id), ['e5'], 'fail -> ask 만 거꾸로 본다');
  assert.equal(edge(m, 'e8').self, true);
  const noOverlap = (L: FlowLayout) => {
    for (const a of L.nodes) {
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= L.width && a.y + a.h <= L.height, `${a.id} 가 그림 안에 있다`);
      for (const c of L.nodes) if (a.id < c.id) assert.ok(a.x + a.w <= c.x || c.x + c.w <= a.x || a.y + a.h <= c.y || c.y + c.h <= a.y, `${a.id} 와 ${c.id} 가 겹치지 않는다`);
    }
  };
  for (const dir of ['TB', 'BT', 'LR', 'RL']) noOverlap(lay(dir));
  // 위에서 아래면 층이 아래로, BT 는 위로, LR 은 오른쪽으로, RL 은 왼쪽으로 늘어난다
  const order = (L: FlowLayout, f: (n: FlowLayout['nodes'][number]) => number) => ['n1', 'n2', 'n3', 'n6'].map((id) => f(at(L, id)));
  const rising = (xs: number[]) => xs.every((x, i) => i === 0 || x > xs[i - 1]);
  assert.ok(rising(order(m, (n) => n.y)));
  assert.ok(rising(order(lay('BT'), (n) => -n.y)));
  assert.ok(rising(order(lay('LR'), (n) => n.x)));
  assert.ok(rising(order(lay('RL'), (n) => -n.x)));
  // 앞으로 가는 화살표의 화살촉은 받는 상자의 위 변에 닿는다(위에서 아래)
  const e2 = edge(m, 'e2');
  const tip = e2.arrow.split(' ')[0].split(',').map(Number);
  assert.ok(Math.abs(tip[1] - at(m, 'n3').y) < 0.15 && tip[0] > at(m, 'n3').x && tip[0] < at(m, 'n3').x + at(m, 'n3').w, `${tip}`);
  // 되돌아가는 화살표는 위 노드의 옆 변으로 들어간다(화살촉의 x 가 상자의 왼쪽이나 오른쪽 끝)
  const e5 = edge(m, 'e5');
  const back = e5.arrow.split(' ')[0].split(',').map(Number);
  const ask = at(m, 'n2');
  assert.ok(Math.abs(back[0] - (ask.x + ask.w - 6)) < 1 || Math.abs(back[0] - (ask.x + 6)) < 1, `${back} 가 평행사변형의 옆 변`);
  assert.ok(back[1] > ask.y && back[1] < ask.y + ask.h);
  // 판단에서 나가는 화살표는 꼭짓점에서 나간다
  const found = at(m, 'n3');
  const vertices = [[found.x + found.w / 2, found.y + found.h], [found.x, found.y + found.h / 2], [found.x + found.w, found.y + found.h / 2]];
  for (const id of ['e3', 'e4']) {
    const p0 = edge(m, id).d.slice(1).split(/[LCQ]/)[0].split(' ').map(Number);
    assert.ok(vertices.some((v) => Math.abs(v[0] - p0[0]) < 0.15 && Math.abs(v[1] - p0[1]) < 0.15), `${id}: ${edge(m, id).d}`);
  }
  // 네 층을 건너는 화살표(start -> done)는 보이지 않는 점 세 개를 지나 층 사이를 네 번 건넌다
  assert.equal((edge(m, 'e7').d.match(/C/g) ?? []).length, 4);
  // 화살표 이름은 층 사이에 놓인다
  const e3 = edge(m, 'e3');
  assert.ok(e3.ly > found.y + found.h && e3.ly < at(m, 'n4').y, '이름은 판단과 다음 상자 사이');
  assert.ok(checkDeterministic(() => lay('LR'), (v) => JSON.stringify(v)));
  assert.deepEqual(fcLayout([], [], 'TB'), { width: 0, height: 0, direction: 'TB', nodes: [], edges: [] });
  // 모르는 종류는 처리 상자에 작은 종류 이름을 붙인다. 끝이 없는 화살표는 그리지 않는다
  const unk = fcLayout([{ id: 'n1', kind: 'prepare', label: 'Warm up' }], [{ id: 'e1', from: 'n1', to: 'n9', label: '', line: 'solid' }], 'XY');
  assert.deepEqual([unk.direction, unk.nodes[0].shape, unk.nodes[0].tag, unk.edges.length], ['TB', 'process', 'prepare', 0]);
});

/** 코어를 거치지 않고 만든 큰 상태. 노드 하나마다 코어가 참조를 뽑느라 실제로 넣으면 시험이 길어진다. */
function bigState(edges: Array<[number, number, string]>): StateSnapshot {
  const records: StateSnapshot['records'] = { chart1: { id: 'chart1', type: 'chart', owner: 'p1', content: { title: 'Big', direction: 'TB' } } };
  for (let i = 1; i <= 300; i += 1) records[`n${i}`] = { id: `n${i}`, type: 'node', owner: 'p1', content: { key: `n${i}`, kind: i === 1 ? 'start' : 'process', label: `Step number ${i}` } };
  edges.forEach(([a, b, label], k) => { records[`e${k + 1}`] = { id: `e${k + 1}`, type: 'edge', owner: 'p1', content: { from: `n${a}`, to: `n${b}`, label, line: 'solid' } }; });
  return { records };
}

test('배치는 큰 순서도도 격리 실행기의 시간(2초) 안에 SVG 로 만든다(노드 300, 화살표 600, 멀리 건너는 화살표가 많아도)', () => {
  const near: Array<[number, number, string]> = [];
  for (let i = 1; i < 300; i += 1) near.push([i, i + 1, '']);
  for (let i = 5; i <= 300; i += 3) near.push([i, i - 3, 'retry']);
  for (let i = 1; i <= 290; i += 2) near.push([i, i + 6, 'skip']);
  const far: Array<[number, number, string]> = [];
  for (let i = 1; i < 300; i += 1) far.push([i, i + 1, '']);
  for (let i = 1; i <= 301; i += 1) far.push([((i * 7) % 300) + 1, ((i * 13) % 300) + 1, i % 5 ? '' : 'go']);
  for (const edges of [near, far]) {
    const st = bigState(edges);
    const out = callExtra('renderOutput', [st, { format: 'svg', revision: 'h3' }]);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal((out.content.match(/<polygon /g) ?? []).length, edges.length);
  }
  // 노드와 화살표는 정한 수까지만 받는다
  const st = bigState(far);
  const ctx = { tempNames: [], stepIndex: 0 };
  assert.equal(callExtra('plan', [st, { op: 'node.add', input: { label: 'one more' } }, ctx]).error, 'INVALID_INPUT');
  assert.equal(callExtra('plan', [st, { op: 'edge.add', input: { from: 'n1', to: 'n2' } }, ctx]).error, 'INVALID_INPUT');
});

test('화면 파일의 종류 이름과 배치 계산은 src/layout.js 와 같은 글이다', () => {
  const cut = (text: string) => text.replace(/\r\n/g, '\n').split('// layout:begin')[1]?.split('// layout:end')[0];
  const src = cut(fs.readFileSync(new URL('./layout.js', import.meta.url), 'utf8'));
  const ui = cut(fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8'));
  assert.ok(src && src.includes('function fcLayout') && src.includes('const FC_ALIASES'));
  assert.equal(ui, src, 'node packages/plugin-flowchart/build.mjs 로 화면 파일에 다시 넣는다');
});

test('선택 설명: 고른 노드의 종류와 글, 들어오고 나가는 화살표, 고른 화살표의 두 끝, 그 뒤 지워진 것, 고른 것이 없을 때', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const st = await snap(w);
  const one = callExtra('describeSelection', [st, { selection: selection({ nodes: ['n3'] }), redrawn: null, current: 'h2' }]);
  assert.deepEqual([one.targets, one.gone], [['n3'], []]);
  assert.equal(one.text, 'Revision when selected: h2.\nSelected nodes (1):\n- (n3) found [decision] Account exists? Comes from (e2) n2 ask [io] Enter email. Goes to (e3) n4 send [process] Send reset link: yes; (e4) n5 fail [process] Show an error: no.');
  const two = callExtra('describeSelection', [st, { selection: selection({ nodes: ['n1'], edges: ['e5'] }), redrawn: null, current: 'h9' }]);
  assert.match(two.text, /Something changed after that \(now h9\)/);
  assert.match(two.text, /- \(n1\) start \[start\] Start\. Nothing comes into it\. Goes to \(e1\) n2 ask \[io\] Enter email\./);
  assert.match(two.text, /Selected edges \(1\):\n- \(e5\) n5 fail \[process\] Show an error -> n2 ask \[io\] Enter email: try again \[dotted\]/);
  assert.match(two.text, /More than one thing is selected/);
  assert.deepEqual(two.targets, ['n1', 'e5']);
  const none = callExtra('describeSelection', [st, { selection: selection({}), redrawn: null }]);
  assert.match(none.text, /No node or edge is selected\. The words are about the whole flowchart \(6 nodes, 6 edges, top to bottom\)\./);
  ok(await w.apply(w.ai, s.revision, [{ op: 'node.remove', input: { node: 'fail' } }]));
  const after = callExtra('describeSelection', [await snap(w), { selection: selection({ nodes: ['n5'], edges: ['e5'], labels: { n5: '(n5 fail) Show an error', e5: 'fail -> ask' } }), redrawn: null }]);
  assert.deepEqual([after.targets, after.gone], [[], ['n5', 'e5']]);
  assert.match(after.text, /- \(n5\) \(n5 fail\) Show an error \(deleted since\)/);
  for (const bad of [null, {}, { format: 'x' }, selection({ nodes: 'n1' as never }), { ...selection({}), rev: 3 }, selection({ edges: [1] as never }), selection({ labels: [] as never })]) {
    assert.equal(callExtra('describeSelection', [st, { selection: bad, redrawn: null }]).error, 'INVALID_INPUT', JSON.stringify(bad));
  }
  assert.ok(checkDeterministic(() => callExtra('describeSelection', [st, { selection: selection({ nodes: ['n3'] }), redrawn: null }]), (v) => JSON.stringify(v)));
});

test('SVG 출력: 모든 상자와 화살표와 이름이 들어 있고, 글의 특수 글자를 바꿔 적으며, 같은 상태면 같은 파일이다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  ok(await w.apply(w.ai, s.revision, [{ op: 'chart.update', input: { title: 'Reset: <v2> & "more"' } }, { op: 'node.add', input: { kind: 'prepare', label: '<script>alert(1)</script>' } }]));
  const st = await snap(w);
  const out = callExtra('renderOutput', [st, { format: 'svg', revision: 'h3' }]);
  assert.equal(out.ok, true);
  assert.equal(out.mediaType, 'image/svg+xml; charset=utf-8');
  assert.equal(out.fileName, 'Reset- -v2- & -more-.svg');
  assert.match(out.content, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="[\d.]+" height="[\d.]+"/);
  assert.match(out.content, /<title>Reset: &lt;v2&gt; &amp; &quot;more&quot;<\/title>\n<!-- aic.flowchart 0.4.1; revision h3 -->/);
  for (const t of ['Start', 'Enter email', 'Account exists?', 'Send reset link', 'Show an error', 'Done', 'yes', 'no', 'try again', 'prepare']) assert.ok(out.content.includes(`>${t}<`), t);
  assert.ok(out.content.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal((out.content.match(/<polygon /g) ?? []).length, 6);
  assert.equal((out.content.match(/stroke-dasharray="5 4"/g) ?? []).length, 1, '점선 화살표 하나');
  assert.doesNotMatch(out.content, /<script|href=|NaN|undefined|Infinity/);
  assert.deepEqual(out.basis, { revision: 'h3', nodes: 7, edges: 6, direction: 'TB' });
  // 파일의 상자 모양은 화면이 쓰는 배치 계산과 같다
  const b = (await w.reads.readConcept(w.ai)).body as ScreenData;
  const m = fcLayout(b.nodes, b.edges, b.direction);
  for (const e of m.edges) assert.ok(out.content.includes(`<path d="${e.d}"`), `${e.id} 의 선`);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [st, { format: 'svg', revision: 'h3' }]), (v) => JSON.stringify(v)));
  assert.equal(callExtra('renderOutput', [st, { format: 'html' }]).error, 'UNSUPPORTED_CAPABILITY');
  const empty = await world('sqlite::memory:', [flowchart]);
  assert.equal(callExtra('renderOutput', [await snap(empty), { format: 'svg' }]).error, 'INVALID_STATE');
});

test('사람과 AI 가 같은 순서도를 본다: 사람이 방향을 바꾸고 AI 가 노드를 더하면 둘 다 남고, 메모가 노드를 가리킨다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const h = ok(await w.apply(w.human, s.revision, [{ op: 'chart.update', input: { direction: 'LR' } }]));
  const a = ok(await w.apply(w.ai, h.revision, [
    { op: 'node.add', as: '$log', input: { kind: 'database', label: 'Audit log', key: 'log' } },
    { op: 'edge.add', input: { from: 'fail', to: '$log' } },
    { op: 'core.memo.add', as: '$m', input: { text: '[Audit log](n7) keeps 90 days' } },
  ]));
  const b = await body(w);
  assert.equal(b.direction, 'LR');
  assert.equal(b.nodes.at(-1)!.key, 'log');
  const memos = await w.reads.readMemos(w.ai);
  assert.deepEqual(memos.memos.find((x) => x.id === a.ids.$m)!.targets, [{ id: 'n7', deleted: false }]);
  assert.deepEqual(runner.call(flowchart, 'resolveTarget', [await snap(w), { id: 'n7' }] as never), { found: true, label: 'Node n7 log: Audit log' });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('스티커: 새 메모와 함께 붙이거나 있는 메모를 붙이고, 같은 상자에 두 번은 붙이지 않으며, 화살표에는 붙이지 않는다(마인드맵과 같다)', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.revision, [
    { op: 'core.memo.add', as: '$m', input: { text: 'How long does a reset link stay valid?' } },
    { op: 'sticker.add', as: '$st', input: { memo: '$m', node: 'found' } },
  ]));
  const memo = r.ids.$m;
  assert.match(memo, /^memo\d+$/);
  assert.equal(r.ids.$st, 'st1');
  assert.deepEqual(await content(w, 'st1'), { memo, node: 'n3' }, 'key 로 준 상자는 그 id 로 저장한다');
  assert.match(r.summary, /Attached sticker \(st1\): memo memo\d+ to node n3 found\./);
  assert.equal((await w.reads.readMemos(w.ai)).memos.find((x) => x.id === memo)!.stickers, 1, '코어가 스티커로 알아본다');
  // 있는 메모를 다른 상자에도 붙인다. 메모는 복제되지 않는다
  const more = ok(await w.apply(w.ai, r.revision, [
    { op: 'sticker.add', as: '$a', input: { memo, node: 'n4' } },
    { op: 'sticker.add', as: '$b', input: { memo, node: 'n1' } },
  ]));
  assert.equal((await w.reads.readMemos(w.ai)).memos.filter((x) => !x.deleted).length, 1);
  assert.match(fail(await w.apply(w.ai, more.revision, [{ op: 'sticker.add', input: { memo, node: 'send' } }]), 'INVALID_INPUT').summary, /Memo memo\d+ is already attached to node n4 send as sticker st2/);
  assert.match(fail(await w.apply(w.ai, more.revision, [{ op: 'sticker.attach', input: { sticker: 'st1', node: 'n4' } }]), 'INVALID_INPUT').summary, /is already attached to node n4 send as sticker st2/);
  // 화살표에는 붙이지 않는다
  assert.match(fail(await w.apply(w.ai, more.revision, [{ op: 'sticker.add', input: { memo, node: 'e3' } }]), 'INVALID_INPUT').summary, /e3 is an edge\. Stickers attach to boxes \(nodes\) only/);
  assert.match(fail(await w.apply(w.ai, more.revision, [{ op: 'sticker.attach', input: { sticker: 'st1', node: 'e3' } }]), 'INVALID_INPUT').summary, /e3 is an edge/);
  // 없는 메모는 코어가 거절하고, 메모 꼴이 아닌 id, 같은 요청에 없는 임시 이름, 없는 상자는 플러그인이 거절한다
  fail(await w.apply(w.ai, more.revision, [{ op: 'sticker.add', input: { memo: 'memo99', node: 'n2' } }]), 'TARGET_NOT_FOUND');
  assert.match(fail(await w.apply(w.ai, more.revision, [{ op: 'sticker.add', input: { memo: 'n2', node: 'n2' } }]), 'INVALID_INPUT').summary, /n2 is not a memo/);
  fail(await w.apply(w.ai, more.revision, [{ op: 'sticker.add', input: { memo: '$none', node: 'n2' } }]), 'INVALID_INPUT');
  assert.match(fail(await w.apply(w.ai, more.revision, [{ op: 'sticker.add', input: { node: 'n2' } }]), 'INVALID_INPUT').summary, /A sticker needs a memo/);
  fail(await w.apply(w.ai, more.revision, [{ op: 'core.memo.add', as: '$x', input: { text: 'nowhere' } }, { op: 'sticker.add', input: { memo: '$x', node: 'n99' } }]), 'TARGET_NOT_FOUND');
  assert.equal((await w.reads.readMemos(w.ai)).memos.length, 1, '붙일 상자가 없으면 메모도 생기지 않는다');
  fail(await w.apply(w.ai, more.revision, [{ op: 'sticker.remove', input: { sticker: 'n2' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, more.revision, [{ op: 'sticker.attach', input: { sticker: 'st9', node: 'n2' } }]), 'TARGET_NOT_FOUND');
  // 읽는 글: 상자 밑에 스티커, 머리에 수. 화면 데이터에도 있다
  const text = await flowText(w);
  assert.match(text, /^Flowchart \(top to bottom\), 6 nodes, 6 edges, 3 stickers\n/);
  assert.match(text, /- \(n1\) start \[start\] Start\n {2}Sticker \(st3\): memo memo\d+\n {2}-> \(e1\)/);
  assert.match(text, /- \(n3\) found \[decision\] Account exists\?\n {2}Sticker \(st1\): memo memo\d+\n {2}<- \(e2\)/);
  assert.deepEqual((await body(w)).stickers.map((x) => [x.id, x.node]), [['st1', 'n3'], ['st2', 'n4'], ['st3', 'n1']]);
  // 옮겨 붙이기와 떼기. 떼도 메모는 남는다
  const moved = ok(await w.apply(w.ai, more.revision, [{ op: 'sticker.attach', input: { sticker: 'st1', node: 'fail' } }]));
  assert.match(moved.summary, /Moved sticker \(st1\): to node n5 fail\./);
  assert.equal((await content(w, 'st1'))!.node, 'n5');
  const off = ok(await w.apply(w.ai, moved.revision, [{ op: 'sticker.remove', input: { sticker: 'st3' } }]));
  assert.match(off.summary, /Removed sticker \(st3\)\. Memo memo\d+ stays in the memo box\./);
  assert.equal((await w.reads.readMemos(w.ai)).memos.find((x) => x.id === memo)!.stickers, 2);
  // 선택 설명과 이름
  const st = await snap(w);
  const d = callExtra('describeSelection', [st, { selection: selection({ nodes: ['n5'] }), redrawn: null }]);
  assert.match(d.text, /Stickers on it: \(st1\) memo memo\d+\. Read the memo text in the memo box\./);
  assert.deepEqual(runner.call(flowchart, 'resolveTarget', [st, { id: 'st1' }] as never), { found: true, label: `Sticker st1: memo ${memo} on node n5 fail` });
  // 스티커 id 로 좁혀 읽지 않는다. 그 상자를 읽으라고 한다
  assert.match(callExtra('project', [st, { target: 'st1' }, []]).summary, /st1 is a sticker\. .*A sticker is read with its node \(n5\)/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('스티커: 상자를 지워도 남아 지워진 상자를 가리키고 요약이 그 수를 알린다. key 가 같은 상자는 flow.mermaid 뒤에도 스티커가 그대로다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  const s = await sample(w);
  const r = ok(await w.apply(w.ai, s.revision, [
    { op: 'core.memo.add', as: '$m', input: { text: 'Error text is not decided' } },
    { op: 'sticker.add', input: { memo: '$m', node: 'fail' } },
    { op: 'core.memo.add', as: '$k', input: { text: 'Keep this one' } },
    { op: 'sticker.add', input: { memo: '$k', node: 'send' } },
  ]));
  // 좁혀 읽으면 보인 상자의 스티커가 범위의 record 에 든다
  const narrow = runner.call(flowchart, 'project', [await snap(w), { target: 'n4' }, []] as never) as any;
  assert.deepEqual(narrow.records, ['n3', 'n4', 'n6', 'e3', 'e6', 'st2']);
  assert.match(narrow.text, /- \(n4\) send \[process\] Send reset link\n {2}Sticker \(st2\): memo memo\d+/);
  // Mermaid 로 읽으면 수만 적는다
  const mer = await w.reads.readConcept(w.ai, { target: 'mermaid' });
  assert.match(mer.text, /```\n2 stickers \(memos attached to boxes\) are not in Mermaid text\. Boxes that keep their key keep their stickers; a full read lists them\./);
  // node.remove: 스티커는 남고 요약이 알린다
  const gone = ok(await w.apply(w.ai, r.revision, [{ op: 'node.remove', input: { node: 'fail' } }]));
  assert.match(gone.summary, /Deleted node \(n5 fail\) \[process\] Show an error, with 2 edges that touched it\. 1 sticker attached to it remains; move it with sticker\.attach or ask the person\./);
  assert.deepEqual(await content(w, 'st1'), { memo: r.ids.$m, node: 'n5' });
  assert.match(await flowText(w), /\n\nStickers left on deleted boxes \(move them with sticker\.attach, or ask the person and remove them\)\n- Sticker \(st1\): memo memo\d+, deleted node n5/);
  assert.match((await w.reads.readConcept(w.ai, { target: 'mermaid' })).text, /2 stickers \(memos attached to boxes\) are not in Mermaid text, 1 of them on deleted boxes\./);
  assert.match(runner.call(flowchart, 'resolveTarget', [await snap(w), { id: 'st1' }] as never).label ?? '', /on node n5 \(deleted\)$/);
  // flow.mermaid replace: send 의 key 를 지키면 id 와 스티커가 그대로고, done 을 빼면 그 스티커 수를 알린다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'sticker.attach', input: { sticker: 'st1', node: 'done' } }]));
  const re = ok(await w.apply(w.ai, await w.latest(), [{ op: 'flow.mermaid', input: { text: 'flowchart TB\n  start([Start]) --> ask[/Enter email/]\n  ask --> send[Send the link]' } }]));
  assert.match(re.summary, /Nodes: 1 changed, 2 unchanged, 2 deleted\..*1 sticker remains on deleted boxes; move it with sticker\.attach or ask the person\./);
  assert.deepEqual([(await content(w, 'st2'))!.node, (await content(w, 'n4'))!.label], ['n4', 'Send the link']);
  assert.deepEqual(await content(w, 'st1'), { memo: r.ids.$m, node: 'n6' });
  // 다시 붙이면 지워진 상자의 칸이 사라진다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'sticker.attach', input: { sticker: 'st1', node: 'n1' } }]));
  assert.doesNotMatch(await flowText(w), /Stickers left on deleted boxes/);
  // 스티커는 저장하는 SVG 에 그리지 않는다
  const svgOut = callExtra('renderOutput', [await snap(w), { format: 'svg' }]);
  assert.equal(svgOut.ok, true);
  assert.doesNotMatch(svgOut.content, /st1|st2|memo\d/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('함수는 결정적이고, 결과물 생성은 하지 않으며, 안내의 예는 그대로 보내면 성공한다', async () => {
  const w = await world('sqlite::memory:', [flowchart]);
  await sample(w);
  const st = await snap(w);
  assert.ok(checkDeterministic(() => runner.call(flowchart, 'project', [st, null, []]), (v) => JSON.stringify(v)));
  assert.ok(checkDeterministic(() => runner.call(flowchart, 'project', [st, { target: 'mermaid' }, []]), (v) => JSON.stringify(v)));
  assert.ok(checkDeterministic(() => runner.call(flowchart, 'describe', []), (v) => JSON.stringify(v)));
  assert.equal((runner.call(flowchart, 'prepareGeneration', [st, null, 'text'] as never) as any).error, 'UNSUPPORTED_CAPABILITY');
  assert.deepEqual(runner.call(flowchart, 'interpretSelection', [st, { text: 'Enter email', targets: [] }] as never), { candidates: [{ id: 'n2', label: 'Node n2 ask: Enter email', why: 'The selected text overlaps the node text' }] });
  const d = runner.call(flowchart, 'describe', []) as any;
  assert.deepEqual([d.id, d.version, d.title], ['aic.flowchart', '0.4.1', 'Flowchart']);
  assert.deepEqual(d.operations.map((o: any) => o.op), ['flow.mermaid', 'chart.update', 'node.add', 'node.update', 'node.remove', 'edge.add', 'edge.update', 'edge.remove', 'sticker.add', 'sticker.attach', 'sticker.remove', 'sequence.add', 'sequence.update', 'sequence.remove', 'recording.add', 'recording.remove']);
  const guide = String(d.aiGuide);
  assert.match(guide, /Write node text and edge names in the language the person uses\./);
  assert.match(guide, /How to read this screen: read it as text with read_concept\./);
  assert.match(guide, /use read_image only to check how it looks/);
  assert.match(guide, /There is no read_content for this screen\./);
  // 안내의 예는 그대로 보내면 성공한다(edge.add 의 예는 예의 순서도 위에서)
  const fresh = await world('sqlite::memory:', [flowchart]);
  for (const op of d.operations) if (op.example && op.op !== 'edge.add') ok(await fresh.apply(fresh.ai, await fresh.latest(), op.example));
  ok(await fresh.apply(fresh.ai, await fresh.latest(), d.operations.find((o: any) => o.op === 'edge.add').example));
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual([manifest.id, manifest.version], [d.id, d.version]);
});
