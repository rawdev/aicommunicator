// sol(Codex), 8ea4c32 구현의 실패 경계. 정상 회귀 시험이 아니라 현재 문제를 재현하는 assertion이다.
// node --import tsx --test records/reviews/review032_b_checks.mts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { Engine, makePlugin, Switches } from '../../packages/core/src/index.ts';
import { fixture, fixtureBuild } from '../../tests/fixtures/fixture-plugin.ts';
import { ok, runner, sample, story, world } from '../../tests/conformance/helpers.ts';

test('F1: 호스트가 readConcept 를 받았지만 iframe 은 아직 그리지 않은 사이, 새 기준으로 옮기기가 성공한다', async () => {
  const w = await world();
  try {
    await sample(w);
    const added = ok(await w.engine.addInstance(w.ai, { requestId: 'add', base: await w.latest(), package: 'aic.story' }));
    const sw = new Switches(w.engine);
    const p = await sw.propose(w.ai, { requestId: 'propose', base: added.revision, to: 'p2' });
    assert.ok(p.ok);
    const visible = await w.latest();
    const a = ok(await w.apply(w.ai, visible, [{ op: 'node.add', input: { name: '화면이 아직 그리지 않은 인물' } }]));
    const next = await w.reads.readConcept(w.human);
    assert.equal(next.base, a.revision);

    // 실제 host.js 의 두 함수를 그대로 실행한다. DOM/네트워크 대신 명시적 어댑터만 둔다.
    const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
    const readStart = host.indexOf('  async readConcept(params) {');
    const readEnd = host.indexOf('  /** 플러그인 화면이 스티커', readStart);
    const sendStart = host.indexOf('async function sendSwitch(body) {');
    const sendEnd = host.indexOf('\nfunction closeMenu()', sendStart);
    assert.ok(readStart >= 0 && readEnd > readStart && sendStart >= 0 && sendEnd > sendStart);
    let sent: { base: string } | null = null;
    let switched = false;
    const env = vm.createContext({
      URLSearchParams, TypeError,
      documentId: w.documentId, shownInstance: 'p1', latestRev: visible,
      conceptOk: true, conceptConflicts: 0, switchBusy: false, statusNote: null,
      newRequestId: () => 'human-click', currentBase: () => visible,
      setStatus: () => {}, renderBand: () => {}, refreshMemos: () => {}, refreshInstances: async () => {}, post: () => {},
      api: async (url: string, init?: { body: string }) => {
        if (url.includes('/concept')) return { ok: true, ...next };
        sent = JSON.parse(init!.body);
        const r = await sw.act(w.human, JSON.parse(init!.body));
        assert.ok(r.ok, JSON.stringify(r));
        switched = r.switched;
        return r;
      },
    });
    vm.runInContext(`const METHODS = {${host.slice(readStart, readEnd)}};\n${host.slice(sendStart, sendEnd)}`, env);
    // 실제 플러그인의 refresh 도 실행한다. readChanges 응답만 지연시키면 Promise.all 에서 그리기를 기다린다.
    const html = fs.readFileSync(new URL('../../packages/plugin-story/ui/index.html', import.meta.url), 'utf8');
    const refreshStart = html.indexOf('function refresh() {');
    const refreshEnd = html.indexOf('\nlet toastTimer', refreshStart);
    let releaseChanges!: (x: unknown) => void;
    const changesGate = new Promise((resolve) => { releaseChanges = resolve; });
    let gotConcept!: () => void;
    const conceptArrived = new Promise<void>((resolve) => { gotConcept = resolve; });
    let visibleBase = visible;
    let renders = 0;
    const iframe = vm.createContext({
      inflight: null, queued: null, errorEl: { hidden: true }, Map,
      concept: null, memoById: null, feed: null,
      call: async (method: string) => {
        if (method === 'readChanges') return changesGate;
        if (method === 'readConcept') {
          const r = await vm.runInContext('METHODS.readConcept()', env);
          gotConcept();
          return r;
        }
        throw new Error(`예상하지 못한 호출 ${method}`);
      },
      render: () => { visibleBase = next.base; renders += 1; },
    });
    assert.ok(refreshStart >= 0 && refreshEnd > refreshStart);
    vm.runInContext(html.slice(refreshStart, refreshEnd), iframe);
    const refresh = vm.runInContext('refresh()', iframe);
    await conceptArrived;
    assert.equal(visibleBase, visible);
    assert.equal(renders, 0, '실제 refresh 가 readChanges 를 기다리며 아직 새 내용을 그리지 않았다');
    await vm.runInContext(`sendSwitch({proposal: ${JSON.stringify(p.proposal.id)}, action: 'agree'})`, env);
    assert.equal((sent as { base: string } | null)?.base, next.base, '수신한 기준을 그린 기준으로 보낸다');
    assert.equal(switched, true, 'stale_view 대신 commit 한다');
    assert.equal(await w.tx((t) => w.engine.editing(t)), 'p2');
    releaseChanges({ newChanges: [] });
    await refresh;
    assert.equal(renders, 1);
  } finally { await w.storage.close(); }
});

test('F2: p2 의 project 는 자기 snapshot 밖의 p1 record 를 pending 인자로 받는다', async () => {
  const observer = makePlugin(fixture.manifest, `${fixture.code}
var projectBefore = globalThis.__aicPlugin.project;
globalThis.__aicPlugin.project = function(s, scope, pending) {
  var r = projectBefore(s, scope, pending);
  r.json.snapshotOwners = Object.values(s.records).map(function(x) { return x.owner; });
  r.json.receivedPending = pending;
  return r;
};`);
  const w = await world('sqlite::memory:', [story, observer]);
  try {
    const a = ok(await w.apply(w.ai, w.first, [{ op: 'node.add', input: { name: 'P1_ONLY_SENTINEL' } }]));
    ok(await w.engine.addInstance(w.ai, { requestId: 'add', base: a.revision, package: 'aic.fixture' }));
    const read = await w.reads.readConcept(w.ai, null, 'p2');
    const body = read.body as { snapshotOwners: string[]; receivedPending: unknown };
    assert.ok(body.snapshotOwners.every((x) => x === 'p2'));
    assert.match(JSON.stringify(body.receivedPending), /P1_ONLY_SENTINEL/);
    assert.match(JSON.stringify(body.receivedPending), /"owner":"p1"/);
  } finally { await w.storage.close(); }
});

test('F3: 공통 instance revision 으로 만든 p2 는 record history 에서 찾을 수 없다', async () => {
  const w = await world('sqlite::memory:', [story, fixture]);
  try {
    const added = ok(await w.engine.addInstance(w.ai, { requestId: 'add', base: w.first, package: 'aic.fixture' }));
    assert.ok((await w.tx((t) => t.changesOf(added.revision))).some((c) => c.record === 'p2'));
    await assert.rejects(() => w.reads.readHistory(w.ai, 'p2'), (e: { code?: string }) => e.code === 'TARGET_NOT_FOUND');
    await assert.rejects(() => w.reads.readHistory(w.ai, 'k1'), (e: { code?: string }) => e.code === 'TARGET_NOT_FOUND');
    // 같은 revision 으로 읽으면 변경은 있다. record 조회의 필터만 이를 버린다.
    assert.ok(((await w.reads.readHistory(w.ai, added.revision)) as { changes: { record: string }[] }).changes.some((c) => c.record === 'p2'));
  } finally { await w.storage.close(); }
});

test('F3b: p1 의 record history 는 최초 생성만 돌려주고 공통 버전 상승을 누락한다', async () => {
  const w = await world('sqlite::memory:', [fixture]);
  try {
    const v2 = fixtureBuild('0.2.0');
    const e2 = new Engine(w.storage, runner, new Map([[v2.manifest.id, v2]]));
    ok(await e2.apply(w.ai, { requestId: 'upgrade', base: w.first, steps: [{ op: 'note.add', input: { text: '새 버전' } }] }));
    const hist = await w.reads.readHistory(w.ai, 'p1') as { revisions: { after: { version: string } }[] };
    assert.deepEqual(hist.revisions.map((r) => r.after.version), ['0.1.0']);
    assert.equal((await w.tx(async (t) => (await e2.history.commonState(t)).get('p1')!.content as { version: string })).version, '0.2.0');
  } finally { await w.storage.close(); }
});
