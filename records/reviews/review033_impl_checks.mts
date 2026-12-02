// sol(Codex), d7edca8 리뷰 반례. 정상 동작을 승인하는 시험이 아니라 현재 실패 경계를 재현한다.
// node --import tsx --test records/reviews/review033_impl_checks.mts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import type { ArtifactSectionsRead } from '@aic/protocol';
import { AI_ID, Generations, HUMAN_ID, Switches } from '../../packages/core/src/index.ts';
import { fixture } from '../../tests/fixtures/fixture-plugin.ts';
import { ok, world } from '../../tests/conformance/helpers.ts';

const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
function slice(from: string, to: string) {
  const a = host.indexOf(from);
  const b = host.indexOf(to, a);
  assert.ok(a >= 0 && b > a, from);
  return host.slice(a, b);
}

test('F1: 문서 A 의 늦은 rendered 알림이 번호가 같은 문서 B 의 읽기와 맞아, B 를 그리지 않고 전환한다', async () => {
  const w = await world('sqlite::memory:', [fixture]);
  try {
    const sw = new Switches(w.engine);
    const second = await w.engine.createDocument({ participant: AI_ID }, { title: '문서 B', plugin: fixture.manifest.id });
    const docs = [w.documentId, second.documentId];
    const data = [];
    for (const documentId of docs) {
      const ai = { documentId, participant: AI_ID };
      const human = { documentId, participant: HUMAN_ID };
      const base = await w.storage.transaction(documentId, async (t) => (await t.latestRevision())!);
      const added = ok(await w.engine.addInstance(ai, { requestId: 'add', base, package: fixture.manifest.id }));
      const p = await sw.propose(ai, { requestId: 'propose', base: added.revision, to: 'p2' });
      assert.ok(p.ok);
      const changed = ok(await w.engine.apply(ai, { requestId: 'work', base: p.revision, steps: [{ op: 'note.add', input: { text: documentId + ' 의 아직 보지 못한 내용' } }] }));
      data.push({ documentId, ai, human, proposal: p.proposal.id, base: changed.revision });
    }
    const [a, b] = data;
    assert.equal(a.base, b.base, 'revision 번호는 작업마다 시작하므로 겹친다');
    const frameWindow = {};
    let listener!: (e: unknown) => Promise<void>;
    let sent: unknown = null;
    let switched = false;
    const env = vm.createContext({
      URLSearchParams, TypeError, Set, setTimeout: () => 0,
      documentId: a.documentId, shownInstance: 'p1', latestRev: null,
      conceptOk: false, conceptConflicts: 0, switchBusy: false, statusNote: null,
      frameReady: false, frameRenders: false, drawnRev: null, readBases: new Set(),
      frame: { contentWindow: frameWindow, getAttribute: () => 'fixture.html', setAttribute: () => {} },
      window: { addEventListener: (_: unknown, fn: typeof listener) => { listener = fn; } },
      post: () => {}, setStatus: () => {}, renderBand: () => {}, refreshMemos: () => {}, refreshInstances: async () => {},
      newRequestId: () => 'human-click', currentBase: () => null,
      api: async (url: string, init?: { body: string }) => {
        const doc = decodeURIComponent(url.split('/')[3]);
        const d = data.find((x) => x.documentId === doc)!;
        if (url.endsWith('/screen')) return { instance: 'p1', ui: 'fixture.html', title: '쪽지' };
        if (url.includes('/concept')) return { ok: true, ...await w.reads.readConcept(d.human) };
        sent = JSON.parse(init!.body);
        const out = await sw.act(d.human, JSON.parse(init!.body));
        assert.ok(out.ok, JSON.stringify(out));
        switched = out.switched;
        return out;
      },
    });
    vm.runInContext([
      `const METHODS = {${slice('  async readConcept(params) {', '  /** 플러그인 화면이 스티커')}};`,
      slice('function validMessage(d) {', "\nwindow.addEventListener('message'"),
      slice("window.addEventListener('message'", '\n// EventSource'),
      slice('async function showScreen() {', '\n// 위쪽 줄'),
      slice('async function sendSwitch(body) {', '\nfunction closeMenu()'),
      slice('const seqOf = ', '\n'),
    ].join('\n'), env);
    const message = (data: object) => listener({ source: frameWindow, data: { aic: 1, ...data } });
    await message({ event: 'ready', rendered: true });
    const readA = await vm.runInContext('METHODS.readConcept()', env);
    // A 의 그리기 완료 알림이 늦는 사이 문서를 B 로 바꾼다. open 과 같은 전환, 같은 src 의 iframe 재사용이다.
    env.documentId = b.documentId;
    env.shownInstance = null;
    await vm.runInContext('showScreen()', env);
    assert.equal(vm.runInContext('drawnRev', env), null);
    const readB = await vm.runInContext('METHODS.readConcept()', env);
    assert.equal(readA.base, readB.base);
    // B 는 읽기만 했고 rendered 를 보내지 않았다. A 에서 출발한 늦은 알림은 base 만 있어 B 와 구분되지 않는다.
    await message({ event: 'rendered', base: readA.base });
    assert.equal(vm.runInContext('drawnRev', env), readB.base);
    await vm.runInContext(`sendSwitch({proposal: ${JSON.stringify(b.proposal)}, action: 'agree'})`, env);
    assert.ok(sent);
    assert.equal(switched, true, 'B 의 화면을 그린 알림 없이 B 의 AI 변경을 확인해 옮겼다');
    assert.equal(await w.storage.transaction(b.documentId, (t) => w.engine.editing(t)), 'p2');
  } finally { await w.storage.close(); }
});

test('F2: 공개 ArtifactSectionsRead 가 필수라고 한 scenes 는 실제 readArtifacts 상세 응답에 없다', async () => {
  const w = await world('sqlite::memory:', [fixture]);
  try {
    const gens = new Generations(w.engine, w.reads);
    const g = await gens.begin(w.ai, { requestId: 'gen', base: w.first, medium: 'text' });
    assert.ok(g.ok);
    const f = await gens.finish(w.ai, { generation: g.generation, body: '<<k1>>\n보존한 글' });
    assert.ok(f.ok);
    const env = vm.createContext({
      documentId: w.documentId,
      api: async () => ({ ok: true, ...await gens.readArtifact(w.human, f.artifact) }),
    });
    vm.runInContext(`const METHODS = {${slice('  async readArtifacts(params) {', '  // 사람이 화면에서 하는 일도')}};`, env);
    const read = await vm.runInContext(`METHODS.readArtifacts({artifact: ${JSON.stringify(f.artifact)}})`, env) as ArtifactSectionsRead;
    assert.equal(read.sections.length, 1);
    assert.equal(read.scenes, undefined);
    // 이 함수는 공개 타입만 사용하므로 TypeScript 에서 허용된다. 실제 응답으로는 실행할 수 없다.
    const typedConsumer = (x: ArtifactSectionsRead) => x.scenes.map((s) => s.key);
    assert.throws(() => typedConsumer(read), TypeError);
  } finally { await w.storage.close(); }
});
