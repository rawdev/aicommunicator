// 패키지 버전이 다른 작업 열기(033 4.3절, 6절의 버전 시험). 같은 저장을 버전만 다른 플러그인 빌드를 올린 코어 여럿이 연다.
// 코어를 다른 빌드로 다시 켠 것과 같다. 시험용 쪽지 패키지는 0.2.0 부터 핀 record 를 더한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { revisionSeq, type OperationFail, type OperationStep } from '@aic/protocol';
import { AI_ID, Auth, compareVersions, Engine, Generations, HUMAN_ID, openStorage, Reads, type DocTx, type InstanceContent } from '../../packages/core/src/index.ts';
import { fixtureBuild } from '../fixtures/fixture-plugin.ts';
import { fail, ok, runner } from './helpers.ts';

const v1 = fixtureBuild('0.1.0');
const v2 = fixtureBuild('0.2.0');
const v3 = fixtureBuild('0.3.0');

async function versions() {
  const storage = await openStorage('sqlite::memory:');
  await new Auth(storage).ensureDefaults();
  const core = (plugin = v1) => new Engine(storage, runner, new Map([[plugin.manifest.id, plugin]]));
  const e1 = core(v1);
  const e2 = core(v2);
  const e3 = core(v3);
  const made = await e1.createDocument({ participant: AI_ID }, { title: '버전', plugin: 'aic.fixture' });
  const ai = { documentId: made.documentId, participant: AI_ID };
  const human = { documentId: made.documentId, participant: HUMAN_ID };
  const tx = <T>(work: (t: DocTx) => Promise<T>) => storage.transaction(made.documentId, work);
  const instance = () => tx(async (t) => (await e1.history.commonState(t)).get('p1')!.content as InstanceContent);
  const latest = () => tx(async (t) => (await t.latestRevision())!);
  const upgrades = () => tx(async (t) => (await t.revisionsOf('')).filter((r) => r.kind === 'instance'));
  return { storage, core, e1, e2, e3, made, ai, human, tx, instance, latest, upgrades };
}

const add = (text: string): OperationStep[] => [{ op: 'note.add', input: { text } }];

test('0.1.0 으로 만든 작업에 0.2.0 코어가 처음 쓰면 공통에 버전 revision 하나가 먼저 생기고 조작이 이어진다. 참여자 history 에는 버전 변경이 없다', async () => {
  const w = await versions();
  // 코어 조작만 있는 요청은 플러그인에 쓰지 않으므로 올리지 않는다
  const memo = ok(await w.e2.apply(w.ai, { requestId: 'v-0', base: w.made.revision, steps: [{ op: 'core.memo.add', input: { text: '메모' } }] }));
  assert.equal((await w.upgrades()).length, 0);
  const r = ok(await w.e2.apply(w.ai, { requestId: 'v-1', base: memo.revision, steps: add('새 코드의 쪽지') }));
  const [up] = await w.upgrades();
  assert.deepEqual(up.cause, { upgrade: { package: 'aic.fixture', from: '0.1.0', to: '0.2.0' } });
  assert.equal(up.participant, AI_ID);
  assert.equal(up.branch, '');
  assert.ok(revisionSeq(up.id) < revisionSeq(r.revision), '계획 앞에 올린다');
  const inst = await w.instance();
  assert.equal(inst.version, '0.2.0');
  assert.equal(inst.digest, v2.digest);
  const [change] = await w.tx((t) => t.changesOf(up.id));
  const before = change.before as Record<string, unknown>;
  const after = change.after as Record<string, unknown>;
  assert.deepEqual(Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).sort(), ['digest', 'version'], '바뀌는 것은 version 과 digest 뿐이다');
  const mine = await w.tx(async (t) => {
    const out = [];
    for (const x of await t.revisionsOf(AI_ID)) out.push(...(await t.changesOf(x.id)));
    return out;
  });
  assert.ok(mine.length > 0 && mine.every((c) => c.type !== 'instance'), '참여자 history 에는 인스턴스 record 의 변경이 없다');
  ok(await w.e2.apply(w.ai, { requestId: 'v-2', base: r.revision, steps: add('또') }));
  assert.equal((await w.upgrades()).length, 1, '한 번만 올린다');
  assert.match((await new Reads(w.e2).readChanges(w.human)).text, new RegExp(`${up.id} "AI": aic\\.fixture from 0\\.1\\.0 to 0\\.2\\.0 \\(p1\\)`));
});

test('조작이 실패하면 버전 revision 도 남지 않고 다음 쓰기가 다시 올린다', async () => {
  const w = await versions();
  const base = await w.latest();
  fail(await w.e2.apply(w.ai, { requestId: 'v-1', base, steps: [{ op: 'note.update', input: { note: 'k99', text: 'x' } }] }), 'TARGET_NOT_FOUND');
  fail(await w.e2.apply(w.ai, { requestId: 'v-2', base, steps: [...add('먼저'), { op: 'note.update', input: { note: 'k1', text: '' } }] }), 'INVALID_STATE');
  assert.equal((await w.instance()).version, '0.1.0');
  assert.equal(await w.latest(), base);
  assert.equal((await w.upgrades()).length, 0);
  ok(await w.e2.apply(w.ai, { requestId: 'v-3', base, steps: add('된다') }));
  assert.equal((await w.instance()).version, '0.2.0');
});

test('성공한 요청의 재전송은 저장한 응답을 먼저 돌려주고 버전 검사도 올리기도 하지 않는다. 낮은 코드의 새 쓰기는 거절하고 버전은 낮아지지 않는다', async () => {
  const w = await versions();
  const req = { requestId: 'v-1', base: w.made.revision, steps: add('0.2.0 의 쪽지') };
  const r = ok(await w.e2.apply(w.ai, req));
  assert.deepEqual(await w.e1.apply(w.ai, req), r);
  const f = fail(await w.e1.apply(w.ai, { requestId: 'v-2', base: r.revision, steps: add('0.1.0 의 쪽지') }), 'INCOMPATIBLE_VERSION', 'older_plugin');
  assert.match(f.summary, /was written with aic\.fixture 0\.2\.0 and the core now has 0\.1\.0/);
  const g = await new Generations(w.e1, new Reads(w.e1)).begin(w.ai, { requestId: 'v-3', base: r.revision, scope: null, medium: 'text' });
  fail(g as OperationFail, 'INCOMPATIBLE_VERSION', 'older_plugin');
  assert.equal((await w.instance()).version, '0.2.0');
  assert.equal((await w.upgrades()).length, 1);
});

test('서로 다른 시점의 버전: 미합침 변경이 남은 채로 0.3.0 으로 한 번 더 올라가고, 두 참여자의 변경은 부딪힘 없이 합쳐지며, 낮은 코드는 거절된다', async () => {
  const w = await versions();
  const a = ok(await w.e2.apply(w.ai, { requestId: 'a-1', base: w.made.revision, steps: add('AI 의 쪽지') }));
  // 사람은 AI 의 변경을 보지 않은 기준으로, 더 높은 코드로 쓴다. checkInstanceChange 는 쓰지 않는다
  const h = ok(await w.e3.apply(w.human, { requestId: 'h-1', base: w.made.revision, steps: add('사람의 쪽지') }));
  assert.equal((await w.instance()).version, '0.3.0');
  assert.equal((await w.instance()).digest, v3.digest);
  assert.deepEqual(
    (await w.upgrades()).map((u) => (u.cause as { upgrade: { from: string; to: string } }).upgrade),
    [
      { package: 'aic.fixture', from: '0.1.0', to: '0.2.0' },
      { package: 'aic.fixture', from: '0.2.0', to: '0.3.0' },
    ],
  );
  const m = ok(await w.e3.apply(w.ai, { requestId: 'a-2', base: h.revision, steps: add('AI 가 이어 씀') }));
  assert.deepEqual(m.merged?.revisions, [h.revision]);
  assert.deepEqual(m.conflicts, [], '버전 변경은 부딪힘이 되지 않는다');
  const hm = ok(await w.e3.apply(w.human, { requestId: 'h-2', base: m.revision, steps: [{ op: 'core.memo.add', input: { text: '합침' } }] }));
  assert.deepEqual(hm.merged?.revisions, [a.revision, m.revision]);
  assert.deepEqual(hm.conflicts, []);
  fail(await w.e2.apply(w.ai, { requestId: 'a-3', base: await w.latest(), steps: add('0.2.0') }), 'INCOMPATIBLE_VERSION', 'older_plugin');
  fail(await w.e1.apply(w.human, { requestId: 'h-3', base: await w.latest(), steps: add('0.1.0') }), 'INCOMPATIBLE_VERSION', 'older_plugin');
  assert.equal((await w.instance()).version, '0.3.0');
  assert.deepEqual(await w.tx((t) => w.e3.history.rebuild(t)), { ok: true, differences: [] });
});

test('부딪힘 풀기(take 와 철회)와 restore 뒤에도 인스턴스 record 의 버전과 digest 는 낮아지지 않는다', async () => {
  const w = await versions();
  ok(await w.e2.apply(w.ai, { requestId: 'a-1', base: w.made.revision, steps: [{ op: 'note.update', input: { note: 'k1', text: 'AI' } }] }));
  const h = ok(await w.e2.apply(w.human, { requestId: 'h-1', base: w.made.revision, steps: [{ op: 'note.update', input: { note: 'k1', text: '사람' } }] }));
  const m = ok(await w.e2.apply(w.ai, { requestId: 'a-2', base: h.revision, steps: [{ op: 'core.memo.add', input: { text: '합치기' } }] }));
  assert.equal(m.conflicts.length, 1);
  const t = ok(await w.e2.apply(w.ai, { requestId: 'a-3', base: await w.latest(), steps: [], resolves: [m.conflicts[0].id], take: 'theirs' }));
  assert.equal(t.withdrawn?.length, 1);
  assert.equal((await w.instance()).version, '0.2.0');
  assert.equal((await w.instance()).digest, v2.digest);
  const back = ok(await w.e2.restore(w.human, { requestId: 'h-2', base: await w.latest(), to: w.made.revision }));
  assert.ok((await w.tx((x) => x.changesOf(back.revision))).every((c) => c.type !== 'instance'), 'restore 는 인스턴스 record 를 건너뛴다');
  // restore 가 공통에 든 뒤에도 그대로다
  const merged = ok(await w.e2.apply(w.ai, { requestId: 'a-4', base: back.revision, steps: [{ op: 'core.memo.add', input: { text: '합침' } }] }));
  assert.deepEqual(merged.merged?.revisions, [back.revision]);
  assert.equal((await w.instance()).version, '0.2.0');
  assert.equal((await w.instance()).digest, v2.digest);
  assert.equal((await w.upgrades()).length, 1);
});

test('낮은 코드의 읽기: 개념 읽기에 older_plugin 과 안내 글이 붙고 생성은 거절된다. 메모, 결과물, 코어 조작은 된다', async () => {
  const w = await versions();
  const n = ok(
    await w.e2.apply(w.ai, {
      requestId: 'a-1',
      base: w.made.revision,
      steps: [
        { op: 'note.pin', input: { note: 'k1' } },
        { op: 'core.memo.add', input: { text: '메모' } },
      ],
    }),
  );
  const g2 = new Generations(w.e2, new Reads(w.e2));
  const g = await g2.begin(w.ai, { requestId: 'a-2', base: n.revision, scope: null, medium: 'text' });
  assert.ok(g.ok);
  const f = await g2.finish(w.ai, { generation: (g as { generation: string }).generation, body: '<<k1>>\n처음 쪽지의 글' });
  assert.ok(f.ok);

  const same = await new Reads(w.e2).readConcept(w.ai);
  assert.equal(same.incomplete, undefined);
  assert.equal((same.body as { pins: unknown[] }).pins.length, 1);

  const reads1 = new Reads(w.e1);
  const old = await reads1.readConcept(w.ai);
  assert.equal(old.incomplete, 'older_plugin');
  assert.match(old.text, /This work was written with aic\.fixture 0\.2\.0 and the core now has 0\.1\.0, so not all of its content may be shown/);
  assert.deepEqual((old.body as { pins: unknown[] }).pins, [], '0.1.0 은 핀을 모른다. 그래서 안내를 단다');
  assert.equal((await reads1.readHistory(w.ai, n.revision) as { incomplete?: string }).incomplete, 'older_plugin');
  const gens1 = new Generations(w.e1, reads1);
  fail((await gens1.begin(w.ai, { requestId: 'a-3', base: await w.latest(), scope: null, medium: 'text' })) as OperationFail, 'INCOMPATIBLE_VERSION', 'older_plugin');
  assert.deepEqual((await reads1.readMemos(w.ai)).memos.map((m) => m.display), ['메모']);
  assert.equal((await gens1.readArtifact(w.ai, (f as { artifact: string }).artifact)).text, '처음 쪽지의 글');
  ok(await w.e1.apply(w.ai, { requestId: 'a-4', base: await w.latest(), steps: [{ op: 'core.memo.add', input: { text: '낮은 코드의 메모' } }] }));
  assert.equal((await w.instance()).version, '0.2.0');
});

test('버전은 semver 로 견준다', () => {
  const order = ['0.1.0', '0.1.1', '0.2.0-beta.1', '0.2.0-beta.2', '0.2.0-beta.10', '0.2.0-rc', '0.2.0', '0.10.0', '1.0.0'];
  for (let i = 0; i < order.length; i += 1) {
    for (let j = 0; j < order.length; j += 1) assert.equal(compareVersions(order[i], order[j]), Math.sign(i - j), `${order[i]} 과 ${order[j]}`);
  }
  assert.equal(compareVersions('1.2.3+build.5', '1.2.3'), 0);
});

test('dataVersion 이 다르면 같은 버전 올리기가 아니다. 읽기도 쓰기도 INCOMPATIBLE_VERSION 이고 아무것도 올리지 않는다', async () => {
  const w = await versions();
  const other = w.core(fixtureBuild('0.2.0', 2));
  fail(await other.apply(w.ai, { requestId: 'd-1', base: w.made.revision, steps: add('x') }), 'INCOMPATIBLE_VERSION');
  await assert.rejects(() => new Reads(other).readConcept(w.ai), (e: { code?: string }) => e.code === 'INCOMPATIBLE_VERSION');
  assert.equal((await w.instance()).version, '0.1.0');
  assert.equal((await w.upgrades()).length, 0);
});
