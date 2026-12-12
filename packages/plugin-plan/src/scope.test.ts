// 작업 트리의 좁혀 읽기(rawdev 2026-12-12). 범위에 가지, 질문, 대안, 결과의 id 를 섞어 준다. 가지만 준 읽기와 전체 읽기는 고치기 전과 한 글자도
// 다르지 않아야 하므로 고치기 전의 코드가 낸 글의 sha256 과 견준다. 코어 링크(core.link.add)는 같은 읽기를 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type { Scope } from '@aic/protocol';
import { pluginSnapshot } from '../../core/src/index.ts';
import { fail, ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { plan } from './load.ts';

type Read = { text: string; scopeLabel: string; json: unknown; records?: string[] };
const project = (sn: any, scope: Scope | null) => runner.call(plan, 'project', [sn, scope, []]) as unknown as Read;
const read = (sn: any, ...targets: string[]) => project(sn, { targets });

/**
 * 목표 t1, 그 아래 t2(Venue)와 t3(Food), t2 아래 t4(Deposit), t3 아래 t5(Cake). t3 이 t2 를 기다린다(dp1).
 * q1(t4, 답 없음, o1 추천, o2), q2(t4, o4 로 답함, o3, o4, o5), q3(t3, 맡김, o6). 결과 rs1(t4), rs2(t5). 다른 화면의 링크 lk1(t4). 재생 순서 sq1.
 */
async function rich() {
  const w = await world('sqlite::memory:', [plan]);
  const at = async (steps: any[]) => ok(await w.apply(w.ai, await w.latest(), steps));
  await at([
    { op: 'task.add', as: '$goal', input: { title: 'Plan the party', aim: 'everyone has fun' } },
    { op: 'task.add', as: '$venue', input: { parent: '$goal', title: 'Venue', method: 'visit two places' } },
    { op: 'task.add', as: '$food', input: { parent: '$goal', title: 'Food' } },
    { op: 'task.add', as: '$deposit', input: { parent: '$venue', title: 'Deposit', aim: 'hold the date' } },
    { op: 'task.add', as: '$cake', input: { parent: '$food', title: 'Cake' } },
    { op: 'dep.add', input: { from: '$food', to: '$venue' } },
  ]);
  await at([{ op: 'question.add', input: { task: 't4', text: 'Who pays?', why: 'only you know', impact: 'the budget', options: [{ title: 'Mina pays', detail: 'by card' }, { title: 'Tom pays' }], recommend: 0 } }]);
  await at([{ op: 'question.add', input: { task: 't4', text: 'Which day?', why: 'your calendar', impact: 'the price', options: [{ title: 'Friday' }, { title: 'Saturday', detail: 'costs more' }, { title: 'Sunday' }], recommend: 0 } }]);
  await at([{ op: 'question.add', input: { task: 't3', text: 'Which menu?', why: 'taste', impact: 'the order', options: [{ title: 'Pizza' }], recommend: 0 } }]);
  await at([
    { op: 'question.answer', input: { question: 'q2', choice: 'o4', text: 'after lunch' } },
    { op: 'question.answer', input: { question: 'q3', delegated: true } },
    { op: 'result.add', as: '$a', input: { task: 't4', text: 'Called the owner', check: 'partial', note: 'wait for the bill' } },
    { op: 'result.add', as: '$b', input: { task: 't5', text: 'Ordered the cake', check: 'meets' } },
    { op: 'link.add', input: { task: 't4', record: 's3', label: 'a scene' } },
    { op: 'sequence.add', input: { name: 'tour', steps: [{ do: 'wait', seconds: 1 }] } },
  ]);
  const sn = (await w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)))) as any;
  return { w, sn, at };
}

/** 샘플 작업의 마지막 상태. 기록된 변경을 차례로 얹는다. */
function sampleState(name: string) {
  const d = JSON.parse(fs.readFileSync(new URL(`../samples/${name}`, import.meta.url), 'utf8'));
  const records: Record<string, any> = {};
  for (const c of d.revisions.flatMap((r: any) => r.changes ?? [])) {
    if (c.owner !== 'p1') continue;
    if (c.after === null) delete records[c.record];
    else records[c.record] = { id: c.record, type: c.type, owner: c.owner, content: c.after };
  }
  return { records };
}

/** 전체 읽기, 빈 목록, 가지 하나씩, 가지 둘씩, 같은 가지 두 번의 글과 이름과 records 를 모은 sha256. */
function oldReads(sn: { records: Record<string, any> }): string {
  const tasks = Object.values(sn.records).filter((r) => r.type === 'task').map((r) => r.id as string);
  const scopes: Array<Scope | null> = [null, { targets: [] }, ...tasks.map((target) => ({ target })), ...tasks.map((a, i) => ({ targets: [a, tasks[(i + 3) % tasks.length]] })), { targets: [tasks[1], tasks[1]] }];
  const h = createHash('sha256');
  for (const s of scopes) {
    const r = project(sn, s);
    h.update(JSON.stringify([r.text, r.scopeLabel, r.records ?? null, r.json]));
  }
  return h.digest('hex');
}

test('전체 읽기와 가지만 준 읽기는 고치기 전의 코드와 글, 이름, records 가 같다', async () => {
  const { sn } = await rich();
  assert.deepEqual(
    { kimchi: oldReads(sampleState('kimchi-day.json')), reading: oldReads(sampleState('reading-class.json')), meeting: oldReads(sampleState('meeting-outline.json')), rich: oldReads(sn) },
    GOLDEN,
  );
});

test('질문: 상태, 대안 전부와 고른 것, 붙은 가지와 그 위의 이름. 가지의 다른 내용은 없다', async () => {
  const { sn } = await rich();
  const q2 = read(sn, 'q2');
  assert.equal(
    q2.text,
    [
      'Questions read',
      'Question (q2) Which day? [answer: (o4) Saturday, "after lunch"]',
      '  Why: your calendar',
      '  Impact: the price',
      '  Option (o3) Friday [recommended]',
      '  Option (o4) Saturday [chosen]: costs more',
      '  Option (o5) Sunday',
      '  Branch: (t4) Deposit, under Plan the party > Venue',
    ].join('\n'),
  );
  assert.equal(q2.scopeLabel, 'Read question q2 with its options');
  assert.deepEqual(q2.records, ['q2', 'o3', 'o4', 'o5']);
  assert.deepEqual(q2.json, project(sn, null).json);
  assert.match(read(sn, 'q1').text, /Who pays\? \[no answer\][\s\S]*Waiting branches: \(t4\) Deposit/);
  assert.equal(read(sn, 'q1', 'q2').scopeLabel, 'Read questions q1, q2 with their options');
});

test('대안: 그 대안과 고른 상태, 질문, 가지만. 다른 대안은 없다', async () => {
  const { sn } = await rich();
  const o4 = read(sn, 'o4');
  assert.equal(o4.text, 'Options read\nOption (o4) Saturday [chosen]: costs more\n  Question: (q2) Which day?\n  Branch: (t4) Deposit');
  assert.deepEqual([o4.scopeLabel, o4.records], ['Read option o4', ['o4']]);
  assert.equal(read(sn, 'o3').text, 'Options read\nOption (o3) Friday [recommended, not chosen]\n  Question: (q2) Which day?\n  Branch: (t4) Deposit');
  assert.match(read(sn, 'o1').text, /Mina pays \[recommended, not chosen, the question has no answer yet\]: by card/);
  assert.match(read(sn, 'o6').text, /Pizza \[recommended, not chosen, AI to decide\]/);
});

test('결과: 그 결과와 붙은 가지만', async () => {
  const { sn } = await rich();
  const r = read(sn, 'rs1');
  assert.equal(r.text, 'Results read\nResult (rs1) [partly] Called the owner\n  Note: wait for the bill\n  Branch: (t4) Deposit');
  assert.deepEqual([r.scopeLabel, r.records], ['Read result rs1', ['rs1']]);
});

test('섞은 목록: 가지의 글 뒤에 나머지를 적고, 이미 나온 것은 되풀이하지 않는다. records 는 나온 것 그대로다', async () => {
  const { sn } = await rich();
  const t5 = read(sn, 't5');
  const mixed = read(sn, 'rs1', 'o4', 't5', 'q1', 'o1', 'rs2', 't5', 'q1');
  // q1 이 o1 을, t5 가 rs2 를 이미 보인다
  assert.equal(mixed.text, [t5.text, read(sn, 'q1').text, read(sn, 'o4').text, read(sn, 'rs1').text].join('\n\n'));
  assert.equal(mixed.scopeLabel, `${t5.scopeLabel}; question q1 with its options; option o4; result rs1`);
  assert.deepEqual([...mixed.records!].sort(), [...t5.records!, 'q1', 'o1', 'o2', 'o4', 'rs1'].sort());
  // 가지의 글에 다 나오는 것이면 가지만 준 읽기와 같다. q3 은 위 가지(t3)의 질문이라 t5 의 글에 있다
  const bare = ({ text, scopeLabel, records }: Read) => [text, scopeLabel, records];
  assert.deepEqual(bare(read(sn, 't2', 'q1', 'o4', 'rs1')), bare(read(sn, 't2')));
  assert.deepEqual(bare(read(sn, 'q3', 'o6', 't5')), bare(t5));
});

test('거절: 의존, 다른 화면의 링크, 재생 순서와 없는 id. 줄 수 있는 id 를 적는다', async () => {
  const { w, sn } = await rich();
  for (const [id, more] of [['dp1', /dp1 is a dep\. Read its branch$/], ['lk1', /lk1 is a link\. Read its branch$/], ['sq1', /sq1 is a sequence\. A full read shows it$/]] as const) {
    const e = read(sn, 'q1', id) as unknown as { error: string; summary: string };
    assert.equal(e.error, 'INVALID_INPUT', id);
    assert.match(e.summary, /takes the ids of branches \(t1\), questions \(q1\), options \(o1\) and results \(rs1\)/);
    assert.match(e.summary, more);
    fail(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.add', input: { from: 't5', targets: [id] } }]), 'INVALID_INPUT', 'link_target_unreadable');
  }
  assert.deepEqual(read(sn, 'q99'), { error: 'TARGET_NOT_FOUND', summary: 'q99 not found in this plan' });
});

test('링크: 질문, 대안, 결과를 가리키고 read_concept 의 link 가 그 글을 돌려준다. 메모는 읽은 record 의 것만 닿는다', async () => {
  const { w, at } = await rich();
  await at([{ op: 'core.link.add', input: { from: 't5', targets: ['q1', 'o4', 'rs1'] } }]);
  const r = await w.reads.readLink(w.ai, 'lnk1');
  assert.equal(r.screens[0].error, undefined);
  for (const x of [/Question \(q1\)[^\n]* Who pays\?/, /Option \(o4\)[^\n]* Saturday \[chosen\]/, /Result \(rs1\)[^\n]* Called the owner/]) assert.match(r.text, x);
  assert.doesNotMatch(r.text, /Friday|hold the date|Ordered the cake/);
  await at([
    { op: 'core.memo.add', input: { text: 'on [](q2)' } },
    { op: 'core.memo.add', input: { text: 'on [](rs1)' } },
  ]);
  const memos = (await w.concept(w.ai, 'q2')).text;
  assert.match(memos, /memo1, /);
  assert.doesNotMatch(memos, /memo2, /);
});

/** 고치기 전의 코드(f2b72ec)가 낸 것의 sha256. 전체 읽기나 가지 읽기의 글을 일부러 바꿀 때만 고친다. */
const GOLDEN = {
  kimchi: 'c2fe3ad1f83697d07834302b9b336e7997ad3c128fbaec809db95b6d727b0a2a',
  reading: '417c65b69764a58b6aead65f5730919fb3ddd1f8f53fe7cbea92bd9a0e01d6c7',
  meeting: '7bcc1e203b7206685f73cade097849b0e21824029990eb5e96ad910ef8bc4174',
  rich: 'eaa1aa8e553602aa8b2f76d2b5ca6678915fa4fbda62ba53659406c321285305',
};
