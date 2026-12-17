// 보관 작업으로 옮기기(032 43.3절, 43.4절 1번과 2번, rawdev 2026-11-30)의 끝에서 끝까지. 사람은 실제 호스트 API(POST archive)로 옮기고, AI 는
// MCP 로 읽는다. 1번은 보관 작업에 넣는 공통 revision 하나(archiveIn), 2번은 원래 작업에서 빼는 공통 revision 하나(archiveOut)다. 옮긴 화면의 인스턴스
// record 는 표시(active false, movedTo)로 남아 그때의 이력 읽기, restore, 합치기 뒤의 플러그인 검사, 참조 목록 다시 만들기가 그대로 된다. referenced_by
// 거절, 2번이 실패한 뒤 같은 moveId 로 다시 부르기, 다른 저장소로 옮길 때 바이트를 먼저 옮기는 것도 본다. SQLite 와 PostgreSQL(AIC_TEST_DSN 이 있을 때만,
// 새 aic_test_ schema 를 만들고 끝나면 지운다)에서 같은 시험을 돈다. 옛 이력 비우기(43.4절 3번)는 처음 범위에 없다(43.9절 3번).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OperationOk, OperationStep } from '@aic/protocol';
import {
  AI_ID,
  Archives,
  Auth,
  COMMON,
  Engine,
  exportWorkBundle,
  HUMAN_ID,
  importStorage,
  openStorage,
  Reads,
  StoreBusyError,
  Switches,
  type InstanceContent,
  type Storage,
} from '../../packages/core/src/index.ts';
import { WorkFiles } from '../../packages/core/src/files/files.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { readZipEntry } from '../../packages/core/src/store/bundle.ts';
import { RoutedStorage } from '../../packages/core/src/store/routing.ts';
import { runner, story } from '../conformance/helpers.ts';
import { contentFixture } from '../fixtures/content-fixture.ts';
import { encodePng } from '../fixtures/image-encode.ts';
import { TEST_DSN, pgSchema, type TestSchema } from '../storage/pg-schema.ts';

process.env.AIC_NO_BROWSER = '1';

let dataDir: string;
let n = 0;
const rid = () => `am-${(n += 1)}`;
const ai = (doc: string) => ({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } });
const human = (doc: string) => ({ documentId: doc, participant: HUMAN_ID, tool: { name: 'host' } });
const plugins = new Map([story, contentFixture].map((p) => [p.manifest.id, p]));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

before(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-archive-move-'));
});
after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const pgSchemas: TestSchema[] = [];
const targets = [
  { name: 'SQLite', dsn: async (label: string) => `sqlite:${path.join(dataDir, `${label}.sqlite`)}` },
  {
    name: 'PostgreSQL',
    dsn: async () => {
      const s = await pgSchema();
      pgSchemas.push(s);
      return s.dsn;
    },
    ...(TEST_DSN ? {} : { skip: 'AIC_TEST_DSN 이 없다' }),
  },
];
after(async () => {
  for (const s of pgSchemas) await s.drop();
});

for (const target of targets) {
  describe(`보관 작업으로 옮기기(032 43.4절): ${target.name}`, { skip: 'skip' in target ? target.skip : undefined }, () => {
    let storage: Storage;
    let engine: Engine;
    let server: CoreServer;
    let aiKey: string;
    let humanKey: string;
    before(async () => {
      storage = await openStorage(await target.dsn('same'));
      const auth = new Auth(storage);
      await auth.ensureDefaults();
      aiKey = await auth.issue(AI_ID);
      humanKey = await auth.issue(HUMAN_ID);
      engine = new Engine(storage, runner, plugins);
      server = await startCoreServer({ engine, auth, plugins, port: 0 });
    });
    after(async () => {
      await server?.close();
      await storage?.close();
    });

    const fetchApi = (p: string, body?: unknown, key = humanKey) =>
      fetch(`${server.url}${p}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const api = async (p: string, body?: unknown, key = humanKey) => (await fetchApi(p, body, key)).json();
    const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
    const work = async (title: string) => {
      const made = await api('/api/documents', { title, plugin: 'aic.story' });
      assert.ok(made.documentId, JSON.stringify(made));
      return made.documentId as string;
    };
    const addInstance = async (doc: string, input: { package: string; title?: string }) => {
      const out = (await engine.addInstance(ai(doc), { requestId: rid(), base: await latestOf(doc), ...input })) as OperationOk & { instance: string };
      assert.equal(out.ok, true, JSON.stringify(out));
      return out.instance;
    };
    const groups = async (doc: string, body: Record<string, unknown>) => api(`/api/documents/${doc}/groups`, { requestId: rid(), base: await latestOf(doc), ...body });
    const humanSwitch = async (doc: string, to: string) => {
      const out = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latestOf(doc), to });
      assert.equal(out.switched, true, JSON.stringify(out));
    };
    const humanOp = async (doc: string, steps: unknown[]) => {
      const out = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latestOf(doc), steps });
      assert.equal(out.ok, true, JSON.stringify(out));
      return out as OperationOk;
    };
    const aiOp = async (doc: string, steps: unknown[]) => {
      const out = await engine.apply(ai(doc), { requestId: rid(), base: await latestOf(doc), steps: steps as OperationStep[] });
      assert.equal(out.ok, true, JSON.stringify(out));
      return out as OperationOk;
    };
    const aiMerge = (doc: string) => aiOp(doc, []);
    const upload = async (doc: string, name: string, bytes: Buffer) => {
      const res = await fetch(`${server.url}/api/documents/${doc}/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes) });
      const out = await res.json();
      assert.equal(out.ok, true, JSON.stringify(out));
      return out.file as { id: string };
    };
    const move = async (doc: string, instances: string[], moveId: string, extra: Record<string, unknown> = {}) =>
      api(`/api/documents/${doc}/archive`, { requestId: rid(), base: await latestOf(doc), instances, moveId, ...extra });
    const common = (doc: string) => storage.transaction(doc, async (tx) => engine.history.commonState(tx));
    const instanceOf = async (doc: string, id: string) => (await common(doc)).get(id)!.content as InstanceContent;
    /** 그 작업의 참조 목록과 history 를 다시 만들어 견준다. 옮긴 화면의 표시 record 로 플러그인을 찾는다(41.1절 1번). */
    const rebuilt = (doc: string) =>
      storage.transaction(doc, async (tx) => ({ refs: await engine.refs.rebuild(tx, runner, await engine.pluginsByInstance(tx)), history: await engine.history.rebuild(tx) }));
    async function connect() {
      const client = new Client({ name: 'archive-move', version: '1.0' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
      return client;
    }
    const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
    const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));

    test('1번과 2번: 보관 작업에 새 id 로 넣고(그룹, 메모 사본, 작업 파일 줄), 원래 작업에서는 record 를 지우고 인스턴스를 표시로 남긴다. 표시로 그때의 이력, restore, 참조 목록 다시 만들기가 된다', async () => {
      const doc = await work('보관 시험');
      const p2 = await addInstance(doc, { package: 'aic.story', title: '1화' });
      const p3 = await addInstance(doc, { package: 'aic.fixture-content', title: '쪽지' });
      const g = (await groups(doc, { action: 'add', name: '1화 묶음', instances: [p2, p3] })).group as string;
      const pic = await upload(doc, 'blue.png', encodePng(20, 10, { color: [0, 0, 255, 255] }));
      // p2 에 사람이 인물 둘과 관계를 쓰고, AI 가 인물을 가리키는 메모와 아무것도 가리키지 않는 메모를 쓴다. 사람은 둘째 메모의 스티커를 붙인다
      await humanSwitch(doc, p2);
      const nodes = await humanOp(doc, [{ op: 'node.add', as: '$a', input: { name: '철수' } }, { op: 'node.add', as: '$b', input: { name: '영희' } }]);
      const [nA, nB] = [nodes.ids.$a, nodes.ids.$b];
      const rel = await humanOp(doc, [{ op: 'relation.add', as: '$r', input: { a: nA, b: nB, name: '친구' } }]);
      const editedAt = rel.revision;
      const memos = await aiOp(doc, [{ op: 'core.memo.add', as: '$m', input: { text: `[철수](${nA}) 를 보라` } }, { op: 'core.memo.add', as: '$o', input: { text: '스티커 메모' } }, { op: 'core.memo.add', as: '$x', input: { text: '상관없는 메모' } }]);
      const [mA, mO, mX] = [memos.ids.$m, memos.ids.$o, memos.ids.$x];
      const sticker = (await humanOp(doc, [{ op: 'sticker.add', as: '$s', input: { memo: mO, target: nB } }])).ids.$s;
      await aiMerge(doc);
      await humanSwitch(doc, p3);
      await humanOp(doc, [{ op: 'note.add', input: { text: pic.id } }]);
      await aiMerge(doc);
      await humanSwitch(doc, 'p1');
      const stays = (await humanOp(doc, [{ op: 'node.add', as: '$z', input: { name: '남는 사람' } }])).ids.$z;
      await aiMerge(doc);
      const owned = async (id: string) => [...(await common(doc)).values()].filter((r) => r.owner === id);
      const before = { p2: await owned(p2), p3: await owned(p3) };
      assert.ok(before.p2.length >= 4 && before.p3.length >= 2, JSON.stringify(before));

      // AI 키는 서버가 403 으로 막고 엔진도 사람만 받는다. 지금 고치는 화면은 옮기지 않는다
      const base = await latestOf(doc);
      assert.equal((await fetchApi(`/api/documents/${doc}/archive`, { requestId: rid(), base, instances: [p2], moveId: 'x' }, aiKey)).status, 403);
      const byAi = await new Archives(engine).move(ai(doc), { requestId: rid(), base, instances: [p2], moveId: 'x' });
      assert.deepEqual([byAi.ok, !byAi.ok && byAi.reason], [false, 'person_only']);
      const editing = await move(doc, ['p1'], 'x');
      assert.deepEqual([editing.ok, editing.reason, editing.details.refused], [false, 'instances_refused', [{ instance: 'p1', reason: 'editing_instance' }]]);
      assert.deepEqual((await api(`/api/documents/${doc}/archive`)).archive, null, '거절은 보관 작업을 만들지 않았다');
      assert.equal(await latestOf(doc), base);

      // 옮긴다
      const out = await move(doc, [p2, p3], 'mv-1');
      assert.equal(out.ok, true, JSON.stringify(out));
      const archive = out.archive.document as string;
      assert.equal(out.archive.created, true);
      assert.deepEqual(out.moved, [{ instance: p2, to: 'p1' }, { instance: p3, to: 'p2' }]);
      assert.equal(out.summary, `Moved 2 screens to archive work ${archive}: ${p2} "1화" as p1, ${p3} "쪽지" as p2`);
      const docs = await storage.listDocuments();
      assert.deepEqual(docs.filter((d) => d.archiveOf).map((d) => [d.id, d.title, d.archiveOf]), [[archive, '보관 시험 (archive)', doc]]);
      assert.deepEqual((await api(`/api/documents/${doc}/archive`)).archive, { id: archive, title: '보관 시험 (archive)' });
      const home = await api('/api/home');
      assert.equal(home.documents.find((d: { id: string }) => d.id === archive).archiveOf, doc);

      // 2번: 원래 작업. 소유한 record 는 지우고 인스턴스는 표시로 남긴다. 옮긴 화면만 있던 그룹은 지운다. 메모는 그대로다
      const out2 = await storage.transaction(doc, async (tx) => ({ rev: (await tx.revision(out.revision))!, changes: await tx.changesOf(out.revision) }));
      assert.deepEqual([out2.rev.kind, out2.rev.branch], ['instance', COMMON]);
      assert.deepEqual(out2.rev.cause, { archiveOut: { to: archive, instances: [p2, p3], moveId: 'mv-1', archiveRevision: out.archive.revision } });
      const now = await common(doc);
      for (const [id, to] of [[p2, 'p1'], [p3, 'p2']]) {
        const c = now.get(id)!.content as InstanceContent;
        assert.deepEqual([c.active, c.movedTo, c.group], [false, { document: archive, instance: to }, undefined]);
        assert.equal([...now.values()].filter((r) => r.owner === id).length, 0);
      }
      assert.equal(now.has(g), false, '옮긴 화면만 있던 그룹은 보관 작업으로 갔다');
      assert.ok(now.has(mA) && now.has(mO) && now.has(mX) && now.has(stays));

      // 1번: 보관 작업. 화면, 그룹, 소유한 record, 메모의 사본을 새 id 로 넣는다. 파일 줄을 새로 만들고 바이트는 digest 로 함께 쓴다
      const there = await common(archive);
      const arc = await storage.transaction(archive, async (tx) => ({ revs: await tx.revisionsOf(COMMON), files: await tx.workFiles() }));
      assert.equal(arc.revs.length, 1);
      const inRev = arc.revs[0];
      assert.deepEqual([inRev.id, inRev.kind, inRev.parents], [out.archive.revision, 'instance', []]);
      const cause = (inRev.cause as { archiveIn: { from: string; moveId: string; instances: Record<string, string>; idMap: Record<string, string> } }).archiveIn;
      assert.deepEqual([cause.from, cause.moveId, cause.instances], [doc, 'mv-1', { [p2]: 'p1', [p3]: 'p2' }]);
      const map = cause.idMap;
      assert.equal(inRev.summary, `Moved in 2 screens from work ${doc}: p1 "1화" (was ${p2}), p2 "쪽지" (was ${p3})`);
      const ag = map[g];
      assert.deepEqual(there.get(ag)!.content, { name: '1화 묶음', order: 1, suggested: false });
      const c1 = there.get('p1')!.content as InstanceContent;
      assert.deepEqual([c1.package, c1.title, c1.active, c1.group], ['aic.story', '1화', true, ag]);
      assert.equal((there.get('p2')!.content as InstanceContent).group, ag);
      assert.deepEqual(there.get(map[nA])!.content, before.p2.find((r) => r.id === nA)!.content, '인물은 내용 그대로 새 id 다');
      assert.deepEqual(there.get(map[rel.ids.$r])!.content, { a: map[nA], b: map[nB], name: '친구' }, '관계는 새 id 를 가리킨다');
      assert.deepEqual([(there.get(map[sticker])!.content as { memo: string; target: string }).memo, (there.get(map[sticker])!.content as { target: string }).target], [map[mO], map[nB]]);
      assert.deepEqual(there.get(map[mA])!.content, { text: [{ ref: map[nA], text: '철수' }, ' 를 보라'] }, '메모의 사본은 새 id 를 가리킨다');
      assert.deepEqual(there.get(map[mO])!.content, { text: ['스티커 메모'] });
      assert.equal(map[mX], undefined, '옮긴 화면과 상관없는 메모는 사본을 만들지 않는다');
      assert.equal(map[stays], undefined);
      const note = [...there.values()].find((r) => r.owner === 'p2' && (r.content as { text: string }).text.startsWith('file-'))!;
      assert.equal((note.content as { text: string }).text, map[pic.id]);
      assert.deepEqual(arc.files.map((f) => [f.id, f.fileName]), [[map[pic.id], 'blue.png']]);
      const bytes = await (await fetchApi(`/api/documents/${archive}/files/${map[pic.id]}`)).arrayBuffer();
      assert.deepEqual(Buffer.from(bytes), encodePng(20, 10, { color: [0, 0, 255, 255] }), '같은 저장소의 바이트를 함께 쓴다');
      const archiveFiles = (await api(`/api/documents/${archive}/files`)).files as Array<{ id: string; inUse: boolean }>;
      assert.deepEqual(archiveFiles.map((f) => [f.id, f.inUse]), [[map[pic.id], true]]);

      // 두 작업 모두 참조 목록과 history 를 다시 만들어도 같다. 원래 작업은 옮긴 화면의 표시 record 로 플러그인을 찾는다
      for (const id of [doc, archive]) {
        const r = await rebuilt(id);
        assert.deepEqual([r.refs.ok, r.refs.differences, r.history.ok, r.history.differences], [true, [], true, []], id);
      }

      const client = await connect();
      try {
        // AI 의 화면 목록: 활성 화면만이고 옮긴 화면은 보관 작업과 수만 싣는다
        const described = await call(client, 'describe_document', { document: doc });
        assert.deepEqual(described.instances.map((i: { id: string }) => i.id), ['p1']);
        assert.deepEqual(described.moved, { document: archive, count: 2 });
        assert.ok(described.screensText.includes(`Moved to archive work ${archive}: 2 screens`), described.screensText);
        const all = await call(client, 'describe_document', { document: doc, archived: true });
        assert.deepEqual(all.movedScreens.map((i: { id: string; movedTo: object }) => [i.id, i.movedTo]), [[p2, { document: archive, instance: 'p1' }], [p3, { document: archive, instance: 'p2' }]]);
        // 옮긴 화면을 읽거나 쓰면 보관 작업에서 읽으라고 거절한다
        const movedText = `Screen ${p2} was moved to archive work ${archive} as p1. Read it there`;
        const read = await call(client, 'read_concept', { document: doc, instance: p2, form: 'json' });
        assert.deepEqual([read.ok, read.error, read.reason, read.summary], [false, 'INVALID_STATE', 'moved', movedText]);
        const latest = await latestOf(doc);
        const op = await call(client, 'apply_operation', { document: doc, request_id: rid(), base_revision: latest, instance: p2, steps: [{ op: 'node.add', input: { name: 'x' } }] });
        assert.deepEqual([op.ok, op.reason], [false, 'moved']);
        const sw = await call(client, 'propose_switch', { document: doc, request_id: rid(), base_revision: latest, to: p2 });
        assert.deepEqual([sw.ok, sw.reason], [false, 'moved']);
        assert.equal((await api(`/api/documents/${doc}/instance-active`, { requestId: rid(), base: latest, instance: p2, active: true })).reason, 'moved');
        assert.equal((await groups(doc, { action: 'move', instances: [p2], group: null })).reason, 'moved');
        assert.equal(await latestOf(doc), latest);
        // AI 는 read_changes 로 옮긴 것을 알고, 보관 작업은 보통의 작업으로 읽는다
        assert.ok((await callText(client, 'read_changes', { document: doc, since: base })).includes(`Moved 2 screens to archive work ${archive}`));
        const archived = await callText(client, 'read_concept', { document: archive });
        assert.ok(archived.includes('철수') && archived.includes('Editing now: p1 1화'), archived);
        assert.ok((await callText(client, 'read_changes', { document: archive })).includes(`Moved in 2 screens from work ${doc}`));

        // 그때의 이력: p2 를 고치던 때를 읽는다. 지금은 보관 작업에 있다고 적는다
        const history = await call(client, 'read_history', { document: doc, at: editedAt });
        assert.deepEqual([history.instance, history.movedTo], [p2, { document: archive, instance: 'p1' }]);
        assert.ok(history.state.startsWith(`Screen ${p2} was moved to archive work ${archive} as p1. This is its state at that time`), history.state);
        assert.ok(history.state.includes('철수'), history.state);
        const recordHistory = await call(client, 'read_history', { document: doc, at: nA });
        assert.ok(recordHistory.revisions.length >= 2, JSON.stringify(recordHistory));
      } finally {
        await client.close();
      }

      // restore: 옮긴 화면의 record 는 되살리지 않고 요약에 적는다. 남는 화면의 record 는 되돌린다
      const restored = (await engine.restore(ai(doc), { requestId: rid(), base: await latestOf(doc), to: editedAt, chosenByHuman: '사람이 되돌리라고 했다' })) as OperationOk;
      assert.equal(restored.ok, true, JSON.stringify(restored));
      assert.ok(restored.summary.includes(`The records of screens moved to an archive work ${p2} (now p1 in ${archive}), ${p3} (now p2 in ${archive}) were not restored`), restored.summary);
      const restoreChanges = await storage.transaction(doc, (tx) => tx.changesOf(restored.revision));
      assert.ok(restoreChanges.every((c) => c.owner !== p2 && c.owner !== p3), JSON.stringify(restoreChanges));
      assert.ok(restoreChanges.some((c) => c.record === stays && c.after === null), '남는 화면의 record 는 되돌렸다');
      // 합치기와 그 뒤의 플러그인 검사(checkMergedPlugins)
      await humanOp(doc, [{ op: 'node.add', input: { name: '그 뒤' } }]);
      await aiMerge(doc);
      for (const id of [doc, archive]) assert.equal((await rebuilt(id)).refs.ok, true, id);

      // 둘째 옮기기는 있는 보관 작업에 넣는다. 같은 이름의 그룹이 있으면 그 그룹이다
      const p4 = await addInstance(doc, { package: 'aic.story', title: '2화' });
      await groups(doc, { action: 'add', name: '1화 묶음', instances: [p4] });
      const second = await move(doc, [p4], 'mv-2');
      assert.equal(second.ok, true, JSON.stringify(second));
      assert.deepEqual([second.archive.document, second.archive.created, second.moved], [archive, false, [{ instance: p4, to: 'p3' }]]);
      assert.equal(((await common(archive)).get('p3')!.content as InstanceContent).group, ag);
      assert.equal(((await storage.listDocuments()).filter((d) => d.archiveOf === doc)).length, 1, '보관 작업은 작업마다 하나다');

      // 내보내기(43.3절 4번): 원래 작업을 보관 작업과 함께 담으면 묶음 안에 작업이 둘이고, 가져온 쪽에서도 보관 작업이 원래 작업을 가리킨다.
      // 보관 작업만 내보내 가져오면 원래 작업이 없으므로 보통의 작업이다. 옮긴 화면은 안내 파일의 지운 화면 수에 들지 않는다
      const res = await fetchApi(`/api/documents/${doc}/export?bundle=1&archive=1`);
      assert.equal(res.status, 200);
      assert.deepEqual([res.headers.get('x-aic-works'), res.headers.get('x-aic-archive')], ['2', 'included']);
      const both = path.join(dataDir, `with-archive-${target.name}.zip`);
      fs.writeFileSync(both, Buffer.from(await res.arrayBuffer()));
      assert.ok(!(await readZipEntry(both, 'README.txt')).toString('utf8').includes('Removed screens'), '옮긴 화면은 지운 화면이 아니다');
      const plain = await fetchApi(`/api/documents/${doc}/export?bundle=1`);
      assert.deepEqual([plain.headers.get('x-aic-works'), plain.headers.get('x-aic-archive')], ['1', 'none']);
      await plain.arrayBuffer();
      const imported = await openStorage(`sqlite:${path.join(dataDir, `imported-both-${target.name}.sqlite`)}`);
      try {
        const got = await importStorage(imported, both);
        assert.equal(got.works.length, 2);
        const [o, a] = [got.works.find((w) => w.from === doc)!.id, got.works.find((w) => w.from === archive)!.id];
        const listed = await imported.listDocuments();
        assert.deepEqual([listed.find((d) => d.id === a)!.archiveOf, listed.find((d) => d.id === o)!.archiveOf], [o, undefined]);
      } finally {
        await imported.close();
      }
      const alone = path.join(dataDir, `archive-alone-${target.name}.zip`);
      await exportWorkBundle(storage, archive, alone);
      const importedAlone = await openStorage(`sqlite:${path.join(dataDir, `imported-alone-${target.name}.sqlite`)}`);
      try {
        const got = await importStorage(importedAlone, alone);
        assert.equal((await importedAlone.listDocuments()).find((d) => d.id === got.works[0].id)!.archiveOf, undefined);
      } finally {
        await importedAlone.close();
      }

      // referenced_by: 남는 화면(p1)의 record 가 옮길 화면(p5)의 record 를 가리키면 거절하고 가리키는 곳을 싣는다. 플러그인은 다른 화면의 record 를
      // 가리키지 않으므로 참조 목록에 줄을 바로 넣는다
      const p5 = await addInstance(doc, { package: 'aic.story', title: '가리켜짐' });
      await humanSwitch(doc, p5);
      const target5 = (await humanOp(doc, [{ op: 'node.add', as: '$t', input: { name: '가리켜지는 사람' } }])).ids.$t;
      await humanSwitch(doc, 'p1');
      await aiMerge(doc);
      const state = await common(doc);
      const from = nodesOf(state, 'p1')[0];
      await storage.transaction(doc, (tx) => tx.insertRefs(state.get(from)!.rev, [{ from, to: target5, kind: 'test_ref' }], 'test@1'));
      const archiveLatest = await latestOf(archive);
      const refused = await move(doc, [p5], 'mv-3');
      assert.deepEqual([refused.ok, refused.error, refused.reason], [false, 'INVALID_STATE', 'instances_refused']);
      assert.deepEqual(refused.details.refused, [{ instance: p5, reason: 'referenced_by', referencedBy: [{ record: from, owner: 'p1', target: target5 }] }]);
      assert.equal(await latestOf(archive), archiveLatest, '거절은 보관 작업에도 아무것도 넣지 않았다');
      assert.equal((await instanceOf(doc, p5)).active, true);

      // 보관 작업의 화면은 또 다른 보관 작업으로 옮기지 않는다
      const nested = await api(`/api/documents/${archive}/archive`, { requestId: rid(), base: await latestOf(archive), instances: ['p2'], moveId: 'mv-4' });
      assert.deepEqual([nested.ok, nested.reason], [false, 'archive_work']);
    });

    test('겹친 그룹(폴더 나무, rawdev 2026-12-17): 보관 작업에 같은 경로로 다시 짓고, 원래 작업에서는 남는 화면이나 남는 안쪽 그룹이 없는 그룹만 지운다', async () => {
      const doc = await work('폴더 보관');
      const p2 = await addInstance(doc, { package: 'aic.story', title: '컷 하나' });
      const p3 = await addInstance(doc, { package: 'aic.story', title: '컷 둘' });
      const p4 = await addInstance(doc, { package: 'aic.story', title: '남는 화면' });
      // 3D > Episode 1 > cuts(p2, p3), 3D > Episode 2(p4)
      const top = (await groups(doc, { action: 'add', name: '3D' })).group as string;
      const ep1 = (await groups(doc, { action: 'add', name: 'Episode 1', parent: top })).group as string;
      const cuts = (await groups(doc, { action: 'add', name: 'cuts', parent: ep1, instances: [p2, p3] })).group as string;
      const ep2 = (await groups(doc, { action: 'add', name: 'Episode 2', parent: top, instances: [p4] })).group as string;

      const out = await move(doc, [p2, p3], 'mv-tree');
      assert.equal(out.ok, true, JSON.stringify(out));
      // 원래 작업: cuts 와 Episode 1 은 옮긴 화면만 들었으므로 지운다. 3D 는 Episode 2 가 남으므로 둔다
      const now = await common(doc);
      assert.deepEqual([now.has(cuts), now.has(ep1), now.has(top), now.has(ep2)], [false, false, true, true]);
      const removed = await storage.transaction(doc, async (tx) => (await tx.changesOf(out.revision)).filter((c) => c.type === 'group').map((c) => [c.record, c.after]));
      assert.deepEqual(removed, [[ep1, null], [cuts, null]]);
      // 보관 작업: 3D/Episode 1/cuts 를 같은 경로로 짓는다
      const archive = out.archive.document as string;
      const there = await api(`/api/documents/${archive}/instances`);
      assert.deepEqual(
        there.groups.map((g: { path: string; instances: string[] }) => [g.path, g.instances]),
        [['3D', []], ['3D/Episode 1', []], ['3D/Episode 1/cuts', ['p1', 'p2']]],
      );

      // 둘째 옮기기는 보관 작업의 같은 경로의 그룹을 쓰고 새로 짓지 않는다. 남는 것이 없으면 3D 도 지운다
      const back = await move(doc, [p4], 'mv-tree-2');
      assert.equal(back.ok, true, JSON.stringify(back));
      assert.deepEqual([(await common(doc)).has(ep2), (await common(doc)).has(top)], [false, false]);
      const again = await api(`/api/documents/${archive}/instances`);
      assert.deepEqual(
        again.groups.map((g: { path: string; instances: string[] }) => [g.path, g.instances]),
        [['3D', []], ['3D/Episode 1', []], ['3D/Episode 1/cuts', ['p1', 'p2']], ['3D/Episode 2', ['p3']]],
      );
    });

    test('2번이 실패하면 원래 작업은 그대로이고 보관 작업에 사본이 있다. 같은 moveId 로 다시 부르면 1번을 건너뛰고 2번만 한다. 끝낸 요청을 다시 보내면 같은 답이다', async () => {
      const doc = await work('다시 옮기기');
      const p2 = await addInstance(doc, { package: 'aic.story', title: '옮길 것' });
      await humanSwitch(doc, p2);
      await humanOp(doc, [{ op: 'node.add', input: { name: '민수' } }]);
      await humanSwitch(doc, 'p1');
      await aiMerge(doc);
      const archives = new Archives(engine);
      // 2번의 저장 작업이 실패한다(다른 프로세스가 DB 를 오래 쥔 것 같은 때)
      const real = engine.event.bind(engine);
      engine.event = (async () => {
        throw new StoreBusyError('busy for the test');
      }) as typeof engine.event;
      let first;
      try {
        first = await archives.move(human(doc), { requestId: rid(), base: await latestOf(doc), instances: [p2], moveId: 'retry-1' });
      } finally {
        engine.event = real;
      }
      assert.deepEqual([first.ok, !first.ok && first.error], [false, 'STORE_BUSY']);
      const archive = (await storage.listDocuments()).find((d) => d.archiveOf === doc)!.id;
      assert.ok(archive, '1번은 COMMIT 했다');
      assert.equal((await instanceOf(doc, p2)).active, true, '원래 작업은 그대로다');
      assert.ok([...(await common(doc)).values()].some((r) => r.owner === p2));

      // 같은 moveId 로 다시 부른다(화면의 [다시]). 1번은 건너뛰므로 보관 작업에 사본이 하나다
      const req = { requestId: rid(), base: await latestOf(doc), instances: [p2], moveId: 'retry-1' };
      const again = await archives.move(human(doc), req);
      assert.equal(again.ok, true, JSON.stringify(again));
      assert.ok(again.ok && again.archive.document === archive && !again.archive.created);
      const ins = await storage.transaction(archive, async (tx) => (await tx.revisionsOf(COMMON)).filter((r) => (r.cause as { archiveIn?: { moveId: string } } | null)?.archiveIn?.moveId === 'retry-1'));
      assert.equal(ins.length, 1, '1번은 한 번만 넣었다');
      assert.deepEqual([...(await common(archive)).values()].filter((r) => r.type === 'instance').map((r) => r.id), ['p1']);
      assert.deepEqual((await instanceOf(doc, p2)).movedTo, { document: archive, instance: 'p1' });
      // 끝낸 요청을 그대로 다시 보내면 저장한 답이다(옮긴 화면이라 거절되지 않는다)
      const replay = await archives.move(human(doc), req);
      assert.deepEqual(replay, again);
    });

    test('다른 저장소로 옮기면 바이트(작은 파일의 원본, 줄인 모양, 메모의 그림, 큰 원본)를 먼저 옮긴다', async () => {
      // 기본 저장소는 이 시험의 저장소이고 둘째 저장소는 이 컴퓨터의 SQLite 다(원격 DB 의 작업을 이 컴퓨터에 보관하는 경우)
      const main = await openStorage(await target.dsn('routed-main'));
      const second = await openStorage(`sqlite:${path.join(dataDir, `routed-second-${target.name}.sqlite`)}`);
      const routed = new RoutedStorage({ name: 'Default', kind: 'sqlite', prefix: '', place: '', storage: main, error: null });
      try {
        await new Auth(routed).ensureDefaults();
        await routed.add({ name: 'Local', kind: 'sqlite', prefix: 'b', place: '', storage: second, error: null });
        const eng = new Engine(routed, runner, plugins);
        eng.newDocumentId = (attempt, name) => routed.newDocumentId(name ?? routed.main.name, attempt);
        eng.storageOf = (id) => routed.route(id).slot.name;
        eng.fileLimits = { ...eng.fileLimits, largeBytes: 2000 };
        const files = new WorkFiles(eng, new Reads(eng));
        const made = await eng.createDocument({ participant: HUMAN_ID }, { title: '원격 작업', plugin: 'aic.story' });
        const doc = made.documentId;
        const latest = async () => routed.transaction(doc, async (tx) => (await tx.latestRevision())!);
        const p2 = ((await eng.addInstance(ai(doc), { requestId: rid(), base: await latest(), package: 'aic.fixture-content', title: '그림' })) as OperationOk & { instance: string }).instance;
        const tmp = (name: string, bytes: Buffer) => {
          const f = path.join(dataDir, `${target.name}-${name}`);
          fs.writeFileSync(f, bytes);
          return f;
        };
        const smallBytes = encodePng(30, 20, { color: [0, 128, 0, 255] });
        const bigBytes = encodePng(200, 200, { noise: true });
        assert.ok(bigBytes.length > 2000, String(bigBytes.length));
        const small = (await files.add(human(doc), tmp('small.png', smallBytes), 'small.png')).file;
        const big = (await files.add(human(doc), tmp('big.png', bigBytes), 'big.png')).file;
        assert.deepEqual([small.large, big.large], [false, true]);
        await new Switches(eng).propose(human(doc), { requestId: rid(), base: await latest(), to: p2 });
        const notes = (await eng.apply(human(doc), { requestId: rid(), base: await latest(), steps: [{ op: 'note.add', as: '$s', input: { text: small.id } }, { op: 'note.add', input: { text: big.id } }] })) as OperationOk;
        assert.equal(notes.ok, true, JSON.stringify(notes));
        const image = encodePng(4, 4, { color: [255, 255, 0, 255] }).toString('base64');
        const memo = (await eng.apply(ai(doc), { requestId: rid(), base: await latest(), steps: [{ op: 'core.memo.add', input: { text: `[쪽지](${notes.ids.$s})`, external: { tool: 'test', image: { mediaType: 'image/png', data: image } } } }] })) as OperationOk;
        assert.equal(memo.ok, true, JSON.stringify(memo));
        await new Switches(eng).propose(human(doc), { requestId: rid(), base: await latest(), to: 'p1' });
        assert.equal((await eng.apply(ai(doc), { requestId: rid(), base: await latest(), steps: [] })).ok, true);
        const rows = await routed.transaction(doc, (tx) => tx.workFiles());
        const reduced = rows.find((r) => r.id === small.id)!.reduced;

        const out = await new Archives(eng).move(human(doc), { requestId: rid(), base: await latest(), instances: [p2], moveId: 'other-1', storage: 'Local' });
        assert.equal(out.ok, true, JSON.stringify(out));
        const archive = out.ok ? out.archive.document : '';
        assert.ok(archive.startsWith('b~'), archive);
        assert.equal((await routed.listDocuments()).find((d) => d.id === archive)!.archiveOf, doc, '다른 저장소에서도 원래 작업을 코어 밖의 id 로 읽는다');
        assert.equal((await second.listDocuments())[0].archiveOf, `~${doc}`, '둘째 저장소에는 기본 저장소를 가리키는 모양으로 적는다');
        // 둘째 저장소에 바이트가 있다
        const inner = archive.slice(2);
        const blobs = await second.transaction(inner, async (tx) => {
          const memoDigest = (([...(await eng.history.commonState(tx)).values()].find((r) => r.type === 'memo')!.content as { external: { image: { digest: string } } }).external.image.digest);
          return { small: await tx.blobBytes(sha(smallBytes)), reduced: reduced ? await tx.blobBytes(reduced) : null, memo: await tx.blobBytes(memoDigest), files: await tx.workFiles() };
        });
        assert.deepEqual(blobs.small, smallBytes);
        if (reduced) assert.ok(blobs.reduced && blobs.reduced.length > 0);
        assert.ok(blobs.memo && blobs.memo.length > 0);
        assert.deepEqual(blobs.files.map((f) => [f.fileName, f.large, f.digest]), [['small.png', false, sha(smallBytes)], ['big.png', true, sha(bigBytes)]]);
        assert.equal(await routed.hasLargeFile(archive, sha(bigBytes)), true, '큰 원본을 둘째 저장소에 옮겼다');
        const read = await files.content(human(archive), blobs.files[1].id, false);
        assert.ok(read, '보관 작업에서 큰 원본을 읽는다');
      } finally {
        await routed.close();
      }
    });
  });
}

/** 그 인스턴스의 node record id. */
function nodesOf(state: Map<string, { id: string; owner: string | null; type: string }>, owner: string): string[] {
  return [...state.values()].filter((r) => r.owner === owner && r.type === 'node').map((r) => r.id);
}
