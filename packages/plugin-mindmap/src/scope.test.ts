// 마인드맵의 좁혀 읽기(rawdev 2026-12-12). 범위에 노드와 연결선의 id 를 섞어 준다. 노드만 준 읽기와 전체 읽기는 고치기 전과 한 글자도 다르지 않아야
// 하므로 고치기 전의 코드가 낸 글의 sha256 과 견준다. 코어 링크(core.link.add)는 같은 읽기를 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type { Scope } from '@aic/protocol';
import { pluginSnapshot } from '../../core/src/index.ts';
import { fail, ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { mindmap } from './load.ts';

type Read = { text: string; scopeLabel: string; json: unknown; records?: string[] };
const project = (sn: any, scope: Scope | null) => runner.call(mindmap, 'project', [sn, scope, []]) as unknown as Read;
const read = (sn: any, ...targets: string[]) => project(sn, { targets });

/**
 * 가운데 n1 World, 그 아래 n2 People 과 n3 Places, n2 아래 n4 Villain, n4 아래 n5 Henchman, n3 아래 n6 Harbor, n6 아래 n7 Dock.
 * 연결선 ln1(n4, n6, rules), ln2(n5, n1, 이름 없음), ln3(n2, n3, meet). 스티커 st1 은 n4 에. 재생 순서 sq1.
 */
async function rich() {
  const w = await world('sqlite::memory:', [mindmap]);
  const at = async (steps: any[]) => ok(await w.apply(w.ai, await w.latest(), steps));
  await at([
    { op: 'node.add', as: '$world', input: { title: 'World' } },
    { op: 'node.add', as: '$people', input: { parent: '$world', title: 'People' } },
    { op: 'node.add', as: '$places', input: { parent: '$world', title: 'Places' } },
    { op: 'node.add', as: '$villain', input: { parent: '$people', title: 'Villain' } },
    { op: 'node.add', as: '$henchman', input: { parent: '$villain', title: 'Henchman' } },
    { op: 'node.add', as: '$harbor', input: { parent: '$places', title: 'Harbor' } },
    { op: 'node.add', input: { parent: '$harbor', title: 'Dock' } },
    { op: 'link.add', input: { from: '$villain', to: '$harbor', label: 'rules' } },
    { op: 'link.add', input: { from: '$henchman', to: '$world' } },
    { op: 'link.add', input: { from: '$people', to: '$places', label: 'meet' } },
    { op: 'core.memo.add', as: '$m', input: { text: 'scary' } },
    { op: 'sticker.add', input: { memo: '$m', node: '$villain' } },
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

/** 전체 읽기, 빈 목록, 노드 하나씩, 노드 둘씩, 같은 노드 두 번의 글과 이름과 records 를 모은 sha256. */
function oldReads(sn: { records: Record<string, any> }): string {
  const nodes = Object.values(sn.records).filter((r) => r.type === 'node').map((r) => r.id as string);
  const scopes: Array<Scope | null> = [null, { targets: [] }, ...nodes.map((target) => ({ target })), ...nodes.map((a, i) => ({ targets: [a, nodes[(i + 3) % nodes.length]] })), { targets: [nodes[1], nodes[1]] }];
  const h = createHash('sha256');
  for (const s of scopes) {
    const r = project(sn, s);
    h.update(JSON.stringify([r.text, r.scopeLabel, r.records ?? null, r.json]));
  }
  return h.digest('hex');
}

test('전체 읽기와 노드만 준 읽기는 고치기 전의 코드와 글, 이름, records 가 같다', async () => {
  const { sn } = await rich();
  assert.deepEqual({ club: oldReads(sampleState('book-club.json')), rich: oldReads(sn) }, GOLDEN);
});

test('연결선: 이름과 두 끝 노드, 그 위의 이름만. 아래 노드는 없다', async () => {
  const { sn } = await rich();
  const r = read(sn, 'ln1');
  assert.equal(r.text, 'Connecting lines read\n- (ln1) rules\n  From (n4) Villain, under World > People\n  To (n6) Harbor, under World > Places');
  assert.equal(r.scopeLabel, 'Read connecting line ln1 with the names of both end nodes');
  assert.deepEqual(r.records, ['ln1']);
  assert.deepEqual(r.json, project(sn, null).json);
  const two = read(sn, 'ln2', 'ln1', 'ln2');
  assert.match(two.text, /- \(ln2\) \(no name\)\n  From \(n5\) Henchman, under World > People > Villain\n  To \(n1\) World\n- \(ln1\) rules/);
  assert.deepEqual([two.scopeLabel, two.records], ['Read connecting lines ln2, ln1 with the names of both end nodes', ['ln2', 'ln1']]);
});

test('섞은 목록: 노드의 글 뒤에 연결선을 적고, 이미 나온 연결선은 되풀이하지 않는다', async () => {
  const { sn } = await rich();
  const n6 = read(sn, 'n6');
  const mixed = read(sn, 'ln3', 'n6', 'ln1', 'n6');
  assert.equal(mixed.text, `${n6.text}\n\n${read(sn, 'ln3').text}`);
  assert.equal(mixed.scopeLabel, `${n6.scopeLabel}; connecting line ln3 with the names of both end nodes`);
  assert.deepEqual(mixed.records, [...n6.records!, 'ln3']);
  const bare = ({ text, scopeLabel, records }: Read) => [text, scopeLabel, records];
  assert.deepEqual(bare(read(sn, 'ln1', 'n6')), bare(n6));
});

test('거절: 스티커와 재생 순서와 없는 id. 줄 수 있는 id 를 적는다', async () => {
  const { w, sn } = await rich();
  for (const [id, more] of [['st1', /st1 is a sticker\. Read its node$/], ['sq1', /sq1 is a sequence\. A full read shows it$/]] as const) {
    const e = read(sn, 'ln1', id) as unknown as { error: string; summary: string };
    assert.equal(e.error, 'INVALID_INPUT', id);
    assert.match(e.summary, /takes the ids of nodes \(n1\) and connecting lines \(ln1\)/);
    assert.match(e.summary, more);
    fail(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.add', input: { from: 'n5', targets: [id] } }]), 'INVALID_INPUT', 'link_target_unreadable');
  }
  assert.deepEqual(read(sn, 'ln99'), { error: 'TARGET_NOT_FOUND', summary: 'Cannot find ln99 in this mind map' });
});

test('링크: 연결선을 노드와 함께 가리키고 read_concept 의 link 가 그 글을 돌려준다', async () => {
  const { w, at } = await rich();
  await at([{ op: 'core.link.add', input: { from: 'n2', targets: ['ln1', 'n7'] } }]);
  const r = await w.reads.readLink(w.ai, 'lnk1');
  assert.equal(r.screens[0].error, undefined);
  assert.match(r.text, /Node read \(n7\)/);
  assert.match(r.text, /- \(ln1\)[^\n]* rules\n  From \(n4\) Villain, under World > People/);
  assert.doesNotMatch(r.text, /Henchman/);
});

/** 고치기 전의 코드(f2b72ec)가 낸 것의 sha256. 전체 읽기나 노드 읽기의 글을 일부러 바꿀 때만 고친다. */
const GOLDEN = {
  club: '69aebe455e2c00dfdfc42f542994595b6080b8d9ff2bcb8f3823948f82ff07b1',
  rich: '54cbae9ef0e0a508892b5ff0676f14e29f00656da8309d5c80edc3ff410abeb6',
};
