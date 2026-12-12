// 스토리의 좁혀 읽기(rawdev 2026-12-12). 범위에 장면, 사실, 문단, 글 줄, node, 관계, 스티커, 묶음의 id 를 섞어 준다. 장면은 이어진 사실만 함께 보이고,
// 이어진 사실이 없는 장면이 있으면 모두 보인다. records 는 보인 것 그대로다. 전체 읽기와 생성 재료의 글은 고치기 전과 한 글자도 다르지 않아야 하므로
// 고치기 전의 코드가 낸 글의 sha256 과 견준다. 코어 링크(core.link.add)는 같은 읽기를 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Scope } from '@aic/protocol';
import { Generations, snapshotOf } from '../../packages/core/src/index.ts';
import { fail, ok, runner, story, storyDir, world, type World } from '../conformance/helpers.ts';

const sha = (x: unknown) => createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
type Read = { text: string; scopeLabel: string; json: any; records?: string[] };
const project = (sn: any, scope: Scope | null) => runner.call(story, 'project', [sn, scope, []]) as unknown as Read;
const read = (sn: any, ...targets: string[]) => project(sn, { targets });
const material = (sn: any, targets: string[] | null) => runner.call(story, 'prepareGeneration', [sn, { targets }, 'text']) as any;
const heads = (text: string) => text.split('\n').filter((l) => ['Characters and places', 'World lines and calendars', 'Facts', 'Scenes', 'Lines', 'Body paragraphs', 'Stickers'].includes(l));

/**
 * 인물 n1 Mina, n2 Tom, 장소 n3 Harbor, n4 Tower(아무 데도 나오지 않는다). 관계 r1(n1, n2), r2(n2, n3). 달력 cal1, 세계선 w1 Empire(cal1), w2 Port(지구).
 * 사실 f1(1999년, w2), f2(시각 없음), f3(w1, 제국력의 시각). 장면 s1(사실 f1, 줄 둘, 문단 셋), s2(사실 f3, 문단 하나), s3(사실 없음).
 * 묶음 g1 안에 s1 과 g2, g2 안에 s2. 빈 묶음 g3. 스티커 st1 은 f2 에, st2 는 b2 에, st3 은 n2 에, st4 는 작업 공간에.
 */
async function rich() {
  const w = await world();
  const at = async (steps: any[]) => ok(await w.apply(w.ai, await w.latest(), steps));
  await at([
    { op: 'node.add', input: { name: 'Mina', kind: 'character', note: 'twelve' } },
    { op: 'node.add', input: { name: 'Tom', kind: 'character' } },
    { op: 'node.add', input: { name: 'Harbor', kind: 'place' } },
    { op: 'node.add', input: { name: 'Tower', kind: 'place' } },
    { op: 'calendar.set', input: { data: { base: 'earth', name: 'Imperial', epoch: { text: '2001년' }, eras: [{ name: 'Imperial', start: { text: '2001년' }, direction: 1 }] } } },
  ]);
  await at([
    { op: 'relation.add', input: { a: 'n1', b: 'n2', name: 'siblings' } },
    { op: 'relation.add', input: { a: 'n2', b: 'n3', name: 'works at' } },
    { op: 'world.add', input: { name: 'Empire', calendar: 'cal1' } },
    { op: 'world.add', input: { name: 'Port', calendar: 'earth' } },
  ]);
  await at([
    { op: 'row.add', input: { list: 'fact', lines: ['[Mina](n1) was born', 'in the [Harbor](n3)'], time: { text: '1999년', world: 'w2' }, meta: { worlds: ['w2'] } } },
    { op: 'row.add', input: { list: 'fact', title: 'The flood', lines: ['The river rose'] } },
    { op: 'row.add', input: { list: 'fact', lines: ['The empire fell'], time: { text: 'Imperial 3년', world: 'w1' }, meta: { worlds: ['w1'] } } },
  ]);
  await at([
    { op: 'row.add', input: { list: 'scene', title: 'Snow road', lines: ['[Mina](n1) walks', 'It snows'], meta: { facts: ['f1'], pov: 'n1' } } },
    { op: 'row.add', input: { list: 'scene', lines: ['The last day of the empire, told by someone who was not there'], meta: { facts: ['f3'] } } },
    { op: 'row.add', input: { list: 'scene', title: 'Night', lines: ['[Tom](n2) sleeps'] } },
  ]);
  await at([
    { op: 'group.add', as: '$part', input: { title: 'Part 1', items: ['s1'] } },
    { op: 'group.add', input: { title: 'Chapter 1', parent: '$part', items: ['s2'] } },
    { op: 'group.add', input: { title: 'Empty', parent: null } },
    { op: 'para.add', input: { scene: 's1', text: 'The road was white.' } },
    { op: 'para.add', input: { scene: 's1', text: '[Mina](n1) met [Tom](n2). He said nothing.' } },
    { op: 'para.add', input: { scene: 's1', text: 'They went home.' } },
    { op: 'para.add', input: { scene: 's2', text: '[Tom](n2) heard the news.' } },
  ]);
  await at(
    ['f2', 'b2', 'n2', undefined].flatMap((target, i) => [
      { op: 'core.memo.add', as: `$m${i}`, input: { text: `memo on ${target ?? 'the work area'}` } },
      { op: 'sticker.add', input: { memo: `$m${i}`, ...(target ? { target } : {}) } },
    ]),
  );
  const sn = (await w.tx(async (t) => snapshotOf(await w.engine.history.view(t, w.ai.participant)))) as any;
  return { w, sn, at };
}

/** 샘플 작업의 마지막 상태. 기록된 변경을 차례로 얹는다. */
function sampleState(name: string) {
  const d = JSON.parse(fs.readFileSync(path.join(storyDir, 'samples', name), 'utf8'));
  const records: Record<string, unknown> = {};
  for (const r of d.revisions) {
    for (const c of r.changes ?? []) {
      if (c.owner !== 'p1') continue;
      if (c.after === null) delete records[c.record];
      else records[c.record] = { id: c.record, type: c.type, content: c.after };
    }
  }
  return { records };
}

test('전체 읽기와 생성 재료는 고치기 전의 코드와 한 글자도 다르지 않다', async () => {
  const { sn } = await rich();
  const body = sampleState('scene-body.json');
  const time = sampleState('time-and-groups.json');
  const got = {
    body: [sha(project(body, null).text), sha(material(body, null)), sha(material(body, ['s1']))],
    time: [sha(project(time, null).text), sha(material(time, null)), sha(material(time, ['s2']))],
    rich: [sha(project(sn, null)), sha(material(sn, null)), sha(material(sn, ['s2', 's3']))],
  };
  assert.deepEqual(got, GOLDEN);
});

test('생성: 이어진 사실이 있는 장면도 재료에 사실이 모두 있고, 장면이 아닌 id 는 거절한다', async () => {
  const { sn } = await rich();
  const m = material(sn, ['s1']);
  for (const f of ['f1', 'f2', 'f3']) {
    assert.ok(m.material.includes(`- (${f}) `), f);
    assert.ok(m.records.includes(f), f);
  }
  assert.ok(!m.material.includes('not shown'));
  for (const id of ['f1', 'n1', 'b1', 'g1']) assert.deepEqual(material(sn, [id]), { error: 'TARGET_NOT_FOUND', summary: `Cannot find the scene ${id}` });
});

test('장면: 줄, 본문, 나오는 node 와 관계, 붙은 스티커와 이어진 사실만. 나머지 사실은 수만 적고, 세계선은 쓰는 것만이며 빈 절은 없다', async () => {
  const { sn } = await rich();
  const r = read(sn, 's1');
  assert.equal(
    r.text,
    [
      'Characters and places',
      '- [Mina](n1) character: twelve',
      '- [Tom](n2) character',
      '- (r1) [Mina](n1), [Tom](n2): siblings',
      '',
      'World lines and calendars',
      '- Default calendar: 지구 달력(earth)',
      '- (w2) world line Port: calendar 지구 달력(earth)',
      '',
      'Facts',
      '- (f1) [time 1999년. world lines Port(w2)] l1: [Mina](n1) was born',
      '       l2: in the [Harbor](n3)',
      '- 2 other facts are not shown; read them with their ids or read everything',
      '',
      'Scenes',
      'Group (g1) "Part 1": 2 scenes',
      '  1. (s1) title "Snow road" [facts f1. point of view Mina(n1). time 1999년 (from facts)] l5: [Mina](n1) walks',
      '          l6: It snows',
      '     Body b1: The road was white.',
      '          b2: [Mina](n1) met [Tom](n2). He said nothing.',
      '          b3: They went home.',
      '',
      'Stickers',
      '- (st2) memo memo2, attached to paragraph b2 of scene 1',
    ].join('\n'),
  );
  assert.equal(r.scopeLabel, 'Read scenes s1 with their body text, the nodes and relations in them, the facts connected to them; the world lines and calendars they use; the stickers attached to them');
  assert.deepEqual([...r.records!].sort(), ['b1', 'b2', 'b3', 'f1', 'g1', 'l1', 'l2', 'l5', 'l6', 'n1', 'n2', 'r1', 's1', 'st2', 'w2']);
  // JSON 의 칸은 전체 읽기의 칸을 모두 갖는다
  const whole = project(sn, null).json;
  for (const k of Object.keys(whole)) assert.ok(k in r.json, k);
  assert.deepEqual([r.json.facts.map((f: any) => f.id), r.json.otherFacts, r.json.worlds.map((x: any) => x.id)], [['f1'], 2, ['w2']]);
  assert.ok(r.json.calendars.some((c: any) => c.id === r.json.defaultCalendar));
  // 하나만 남으면 단수다
  assert.match(read(sn, 's1', 's2').text, /- 1 other fact is not shown; read it with its id or read everything/);
});

test('장면 여럿: 이어진 사실의 합이고, 이어진 사실이 없는 장면이 하나라도 있으면 모두다', async () => {
  const { sn } = await rich();
  const facts = (...ids: string[]) => read(sn, ...ids).json.facts.map((f: any) => f.id);
  assert.deepEqual(facts('s1', 's2'), ['f1', 'f3']);
  assert.deepEqual(facts('s1', 's3'), ['f1', 'f3', 'f2']);
  const bare = read(sn, 's3');
  assert.deepEqual(bare.json.facts.length, 3);
  assert.doesNotMatch(bare.text, /not shown/);
  assert.match(bare.scopeLabel, /all facts \(s3 has no connected facts\)/);
  assert.match(bare.text, /Body \(none\)/);
  // 이어진 사실에 준 사실을 더한다
  assert.deepEqual(facts('s1', 'f2'), ['f1', 'f2']);
});

test('사실: 줄, 시각, 세계선과 그 달력, 붙은 스티커만', async () => {
  const { sn } = await rich();
  const f3 = read(sn, 'f3');
  assert.deepEqual(heads(f3.text), ['World lines and calendars', 'Facts']);
  assert.match(f3.text, /- \(f3\) \[time Imperial 3년\. world lines Empire\(w1\)\] l4: The empire fell/);
  assert.match(f3.text, /- \(cal1\) calendar Imperial: /);
  assert.deepEqual(f3.records, ['f3', 'l4', 'w1', 'cal1']);
  assert.equal(f3.scopeLabel, 'Read fact f3; the world lines and calendars they use');
  // 시각도 세계선도 없으면 달력 절이 없다. 다른 사실의 수는 장면을 읽을 때만 적는다
  const f2 = read(sn, 'f2');
  assert.equal(f2.text, 'Facts\n- (f2) title "The flood" l3: The river rose\n\nStickers\n- (st1) memo memo1, attached to [Fact: The flood](f2)');
  assert.deepEqual(f2.records, ['f2', 'l3', 'st1']);
});

test('문단과 글 줄: 그 글과 어디의 몇 번째인지만. 본문의 나머지는 없다. 장면을 함께 주면 되풀이하지 않는다', async () => {
  const { sn } = await rich();
  const b = read(sn, 'b2');
  assert.equal(b.text, 'Body paragraphs\n- (b2) [Scene 1: Snow road](s1), paragraph 2 of 3: [Mina](n1) met [Tom](n2). He said nothing.\n\nStickers\n- (st2) memo memo2, attached to paragraph b2 of scene 1');
  assert.deepEqual(b.records, ['b2', 'st2']);
  assert.equal(b.scopeLabel, 'Read paragraph b2; the stickers attached to them');
  assert.deepEqual(b.json.paras.map((p: any) => [p.id, p.parent, p.at, p.of, p.display]), [['b2', 's1', 2, 3, 'Mina met Tom. He said nothing.']]);
  const l = read(sn, 'l6', 'l3');
  assert.equal(l.text, 'Lines\n- (l3) [Fact: The flood](f2), line 1 of 1: The river rose\n- (l6) [Scene 1: Snow road](s1), line 2 of 2: It snows');
  assert.deepEqual(l.records, ['l3', 'l6']);
  const both = read(sn, 'b2', 's1', 'l6');
  assert.ok(!heads(both.text).includes('Body paragraphs') && !heads(both.text).includes('Lines'), both.text);
  assert.equal(both.text.split('He said nothing').length, 2);
});

test('node: 이름, 종류, 메모, 다른 쪽 이름이 든 관계와 나오는 장면의 목록. 본문은 없다', async () => {
  const { sn } = await rich();
  const r = read(sn, 'n2');
  assert.equal(
    r.text,
    [
      'Characters and places',
      '- [Tom](n2) character',
      '  Mentioned in 3 scenes',
      '  1. (s1) "Snow road"',
      '  2. (s2) The last day of the empire, told by some...',
      '  3. (s3) "Night"',
      '- (r1) [Mina](n1), [Tom](n2): siblings',
      '- (r2) [Tom](n2), [Harbor](n3): works at',
      '',
      'Stickers',
      '- (st3) memo memo3, attached to [Tom](n2)',
    ].join('\n'),
  );
  // 이름만 적은 장면과 관계의 다른 쪽은 records 에 없다
  assert.deepEqual(r.records, ['n2', 'r1', 'r2', 'st3']);
  assert.deepEqual(r.json.mentions.n2.map((x: any) => [x.id, x.number]), [['s1', 1], ['s2', 2], ['s3', 3]]);
  // 사실의 줄에 나온 것은 장면이 아니다
  assert.match(read(sn, 'n3').text, /No scene mentions it/);
  assert.equal(read(sn, 'n4').text, 'Characters and places\n- [Tower](n4) place\n  No scene mentions it');
});

test('관계, 스티커, 묶음도 읽는다. 묶음은 안의 장면을 한 줄씩만 적는다', async () => {
  const { sn } = await rich();
  const rel = read(sn, 'r2');
  assert.equal(rel.text, 'Characters and places\n- (r2) [Tom](n2), [Harbor](n3): works at');
  assert.deepEqual(rel.records, ['r2']);
  const st = read(sn, 'st4');
  assert.equal(st.text, 'Stickers\n- (st4) memo memo4, on the work area');
  assert.equal(st.scopeLabel, 'Read sticker st4');
  const g = read(sn, 'g1');
  assert.equal(g.text, 'Scenes\nGroup (g1) "Part 1": 2 scenes\n  1. (s1) "Snow road"\n  Group (g2) "Chapter 1": 1 scene\n    2. (s2) The last day of the empire, told by some...');
  assert.deepEqual(g.records, ['g1', 'g2']);
  assert.equal(read(sn, 'g3').text, 'Scenes\nGroup (g3) "Empty": no scenes');
  // 묶음과 그 안의 장면을 함께 주면 그 장면은 통째다
  const mixed = read(sn, 'g1', 's2').text;
  assert.match(mixed, /1\. \(s1\) "Snow road"\n/);
  assert.match(mixed, /Body b4: \[Tom\]\(n2\) heard the news\./);
});

test('종류를 섞어 주고, 순서와 되풀이는 결과를 바꾸지 않는다', async () => {
  const { sn } = await rich();
  const r = read(sn, 's2', 'f2', 'b1', 'n3', 'l5');
  assert.deepEqual(heads(r.text), ['Characters and places', 'World lines and calendars', 'Facts', 'Scenes', 'Lines', 'Body paragraphs', 'Stickers']);
  assert.deepEqual(r.json.facts.map((f: any) => f.id), ['f3', 'f2']);
  assert.deepEqual([...r.records!].sort(), ['b1', 'b4', 'cal1', 'f2', 'f3', 'g1', 'g2', 'l3', 'l4', 'l5', 'l7', 'n2', 'n3', 'r2', 's2', 'st1', 'w1']);
  assert.match(r.scopeLabel, /^Read scenes s2 .*; fact f2; line l5; paragraph b1; node n3 with its relations/);
  const again = read(sn, 'l5', 'n3', 'b1', 'f2', 's2', 'f2');
  assert.deepEqual([again.text, again.records, again.scopeLabel], [r.text, r.records, r.scopeLabel]);
});

test('없는 id 는 TARGET_NOT_FOUND, 세계선과 달력은 따로 읽지 못한다', async () => {
  const { w, sn } = await rich();
  const code = async (id: string) => (await w.concept(w.ai, id).catch((e) => e)) as { code: string; message: string };
  for (const id of ['s9', 'b99', 'toString']) {
    const e = await code(id);
    assert.equal(e.code, 'TARGET_NOT_FOUND', id);
    assert.match(e.message, new RegExp(`Cannot find ${id} on this screen`));
    assert.doesNotMatch(e.message, /scene/);
  }
  assert.deepEqual(read(sn, 's1', 'zz'), { error: 'TARGET_NOT_FOUND', summary: 'Cannot find zz on this screen' });
  for (const id of ['w1', 'cal1']) {
    const e = await code(id);
    assert.equal(e.code, 'INVALID_INPUT', id);
    assert.match(e.message, /cannot be read on its own\. Read a fact or a scene that uses it/);
  }
  // 범위가 빈 목록이면 전체다
  assert.equal(project(sn, { targets: [] }).text, project(sn, null).text);
});

test('코어는 records 로 메모를 고른다. 문단을 읽으면 그 문단의 메모만, 사실을 읽으면 그 사실의 메모만 닿는다', async () => {
  const { w } = await rich();
  const memos = async (id: string) => (await w.concept(w.ai, id)).text.split('\n').filter((l) => /^- \(memo\d+, /.test(l)).map((l) => /memo on (.*)"/.exec(l)![1]);
  assert.deepEqual(await memos('b2'), ['b2']);
  assert.deepEqual(await memos('b1'), []);
  assert.deepEqual(await memos('f2'), ['f2']);
  assert.deepEqual(await memos('n2'), ['n2']);
  assert.deepEqual(await memos('s1'), ['b2']);
});

const addLink = async (w: World, from: string, targets: string[]) => ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.add', input: { from, targets } }]));

test('링크: 사실, 문단, node 를 가리키고 read_concept 의 link 가 그 글을 돌려준다', async () => {
  const { w } = await rich();
  await addLink(w, 's3', ['f2', 'b2', 'n3', 'l6']);
  const r = await w.reads.readLink(w.ai, 'lnk1');
  assert.equal(r.screens[0].error, undefined);
  assert.match(r.text, /The river rose/);
  assert.match(r.text, /paragraph 2 of 3: \[Mina\]\(n1\) met \[Tom\]\(n2\)\. He said nothing\./);
  assert.match(r.text, /- \[Harbor\]\(n3\) \* place/);
  assert.match(r.text, /line 2 of 2: It snows/);
  assert.doesNotMatch(r.text, /They went home|The empire fell/);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.add', input: { from: 's3', targets: ['w1'] } }]), 'INVALID_INPUT', 'link_target_unreadable');
});

test('링크: para.edit 는 문단의 id 를 지키고, 결과물로 장면의 본문을 바꾸면(replace) 옛 문단은 지워진 대상이 되며 장면은 새 본문을 보인다', async () => {
  const { w, at } = await rich();
  await addLink(w, 's3', ['b1', 's1']);
  await addLink(w, 's3', ['b1']);
  await at([{ op: 'para.edit', input: { para: 'b1', edits: [{ find: 'white', replace: 'grey' }] } }]);
  assert.match((await w.reads.readLink(w.ai, 'lnk2')).text, /The road was grey\./);
  const gens = new Generations(w.engine, w.reads);
  const g = (await gens.begin(w.ai, { requestId: 'scope-g', base: await w.latest(), scope: ['s1'], medium: 'text' })) as any;
  assert.equal(g.ok, true, JSON.stringify(g));
  const out = (await gens.finish(w.ai, { generation: g.generation, body: '<<s1>>\nA new road.\n' })) as any;
  assert.equal(out.ok, true, JSON.stringify(out));
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'body.adopt', input: { mode: 'replace' } }], { artifact: { id: out.artifact } }));
  const para = await w.reads.readLink(w.ai, 'lnk2');
  assert.match(para.text, /Deleted targets: b1 \(deleted para\)/);
  assert.doesNotMatch(para.text, /The road was/);
  const both = await w.reads.readLink(w.ai, 'lnk1');
  assert.deepEqual(both.deleted, ['b1']);
  assert.match(both.text, /A new road\./);
});

test('안내: 범위에 줄 수 있는 것과 오래 둘 링크는 장면을 가리키라는 것이 aiGuide 에 있다', () => {
  const guide = (runner.call(story, 'describe', []) as { aiGuide: string }).aiGuide;
  assert.match(guide, /only the facts connected to it in meta\.facts \(all facts if any scene read has none\)/);
  assert.match(guide, /Point a link that should last at a scene, because body\.adopt with mode replace gives the paragraphs new ids/);
});

/** 고치기 전의 코드(7ecfa51)가 낸 글의 sha256. 전체 읽기의 글을 일부러 바꿀 때만 고친다. */
const GOLDEN = {
  body: [
    '7c6aa1e5e05745f4618dcd80adda1178c90c3a070338baca36e6cecf828f38cf',
    'a78f88e9ed35bc998ad57a6c69fc5d552b3d85dc51f8f1c0c3adfdca0f424ea2',
    '7362aed7a3cfd9cd189836de0f89434ee1da533f0f94931562fa2b2195ede61b',
  ],
  rich: [
    'd522e09f4db56df4ab450c7d508c3fedffa880cfa004293ade54baa126ca67bc',
    '28b33f7a58013e97455bd73b38b5a614415407222468d5e40bafb684e2f8a6a7',
    'a3239fb9ccc6c9be24f90ae1ac989635f653940c65a3b41cc4ff6a58bca2eac4',
  ],
  time: [
    '2b19b9f896a9903e63c991869cc75ce36fb79562f830ca8c7822d1b359ed2050',
    'e7860815b7b02df132535a587fb91fdb5f1833bc8884358e79d5e50508ab5d2a',
    '17f9242fd9b599b5f658f308cc8c6975a7b4f955add2bd4752b85fc5ccd73280',
  ],
};
