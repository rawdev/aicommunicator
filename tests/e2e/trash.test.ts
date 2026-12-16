// 작업의 휴지통(rawdev 2026-12-11 "작업 지우기는 휴지통으로")의 끝에서 끝까지. 사람은 실제 호스트 API(POST /api/documents/<id>/trash, .../restore,
// .../purge)로 옮기고 되살리고 영구 삭제하며, AI 는 MCP 로 읽는다. 휴지통의 작업은 작업 목록(/api/home, /api/documents), AI 의 list_documents,
// 저장소의 작업 수에서 빠지고, id 로 열거나 AI 도구를 부르면 in_trash 로 거절한다. 누가 그 작업의 화면을 열어 두었거나 AI 가 커서를 쥐었으면 옮기지
// 않는다. AI 키와 원격 참여자는 옮기지 못한다. 영구 삭제는 작업 폴더의 파일을 지우지 않고, 그 id 는 다시 쓰지 않으며 그 id 로 오는 요청은 purged 로
// 거절한다. 원래 작업의 옮긴 화면은 영구 삭제한 보관 작업을 purged 로 알린다. 같은 시험을 저장 구현마다 돌린다. 서버 DB 는
// AIC_TEST_DSN(PostgreSQL), AIC_TEST_MYSQL_DSN(MySQL), AIC_TEST_MSSQL_DSN(SQL Server)이 있을 때만 돈다(tests/storage/trash.test.ts 와 같다).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OperationOk } from '@aic/protocol';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { WorkFolders } from '../../packages/core/src/files/folder.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';
import { SERVER_DBS } from '../storage/server-dbs.ts';

process.env.AIC_NO_BROWSER = '1';

const COMPUTER = 'feed0123'.repeat(4);
const plugins = new Map([[story.manifest.id, story]]);
let dataDir: string;
let n = 0;
const rid = () => `tr-${(n += 1)}`;
const ai = (doc: string) => ({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } });

before(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-trash-'));
});
after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const targets: Array<{ name: string; empty(): Promise<{ dsn: string; drop(): Promise<void> }>; skip?: string }> = [
  { name: 'SQLite', empty: async () => ({ dsn: `sqlite:${path.join(dataDir, `db-${(n += 1)}.sqlite`)}`, drop: async () => undefined }) },
  ...SERVER_DBS.map((db) => ({ name: `서버 DB(${db.name})`, empty: () => db.fresh(), ...(db.skip ? { skip: db.skip } : {}) })),
];

for (const target of targets) {
  describe(`작업의 휴지통: ${target.name}`, { skip: target.skip }, () => {
    let place: { dsn: string; drop(): Promise<void> };
    let storage: Storage;
    let engine: Engine;
    let server: CoreServer;
    let humanKey: string;
    let aiKey: string;
    let remoteKey: string;
    let remoteId: string;
    let client: Client;
    const logs: string[] = [];
    before(async () => {
      place = await target.empty();
      storage = await openStorage(place.dsn);
      const auth = new Auth(storage);
      await auth.ensureDefaults();
      humanKey = await auth.issue(HUMAN_ID);
      aiKey = await auth.issue(AI_ID);
      engine = new Engine(storage, runner, plugins);
      engine.workFolders = new WorkFolders(engine, { data: path.join(dataDir, `data-${(n += 1)}`), computer: COMPUTER, settleMs: 100, settleMaxMs: 800 });
      server = await startCoreServer({ engine, auth, plugins, port: 0, log: (line) => logs.push(line) });
      const remote = await api('/api/participants', { kind: 'human', name: 'Pia' });
      assert.equal(remote.ok, true, JSON.stringify(remote));
      remoteKey = remote.key;
      remoteId = remote.participant.id;
      client = new Client({ name: 'trash-ai', version: '1.0' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
    });
    after(async () => {
      await client?.close();
      await server?.close();
      await storage?.close();
      await place?.drop();
    });

    const fetchApi = (p: string, body?: unknown, key = humanKey) =>
      fetch(`${server.url}${p}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const api = async (p: string, body?: unknown, key = humanKey) => (await fetchApi(p, body, key)).json();
    const work = async (title: string) => {
      const made = await api('/api/documents', { title, plugin: story.manifest.id });
      assert.ok(made.documentId, JSON.stringify(made));
      return made.documentId as string;
    };
    const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
    const trash = (doc: string, body: Record<string, unknown> = {}, key = humanKey) => api(`/api/documents/${doc}/trash`, body, key);
    const restore = (doc: string, key = humanKey) => api(`/api/documents/${doc}/trash/restore`, {}, key);
    const purge = (doc: string, body: Record<string, unknown> = {}, key = humanKey) => api(`/api/documents/${doc}/trash/purge`, body, key);
    const homeIds = async () => {
      const home = await api('/api/home');
      return { live: (home.documents as Array<{ id: string }>).map((d) => d.id), trash: (home.trash as Array<{ id: string }>).map((d) => d.id), home };
    };
    const call = async (tool: string, args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: tool, arguments: args })) as { content: Array<{ type: string; text?: string }> };
      const text = r.content.find((x) => x.type === 'text')?.text ?? '';
      try {
        return JSON.parse(text);
      } catch {
        // read_concept 처럼 글로 답하는 도구다
        return { text };
      }
    };

    test('휴지통으로 옮기면 작업 목록, AI 의 list_documents, 저장소의 작업 수에서 빠지고 휴지통에 나온다. 열기와 AI 도구는 in_trash 로 거절한다. 되살리면 돌아온다', async () => {
      const doc = await work('지울 작업');
      const kept = await work('남는 작업');
      const memos = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latestOf(doc), steps: [{ op: 'core.memo.add', input: { text: '메모 하나' } }, { op: 'core.memo.add', input: { text: '메모 둘' } }] });
      assert.equal(memos.ok, true, JSON.stringify(memos));
      const countBefore = (await api('/api/storages')).storages[0].documents as number;

      // 확인만: 이름, 저장소, 화면 수, 메모 수. 아무것도 옮기지 않는다
      const plan = await trash(doc);
      assert.equal(plan.ok, true, JSON.stringify(plan));
      assert.deepEqual(plan.plan, { document: { id: doc, title: '지울 작업', storage: 'Default', screens: 1, memos: 2 }, archives: [], blocked: null });
      assert.ok((await homeIds()).live.includes(doc), '확인은 옮기지 않는다');

      const done = await trash(doc, { confirm: true });
      assert.equal(done.ok, true, JSON.stringify(done));
      assert.deepEqual(done.trashed, [doc]);
      const { live, trash: inTrash, home } = await homeIds();
      assert.ok(!live.includes(doc) && live.includes(kept), JSON.stringify(live));
      assert.deepEqual(inTrash, [doc]);
      const row = home.trash[0];
      assert.deepEqual([row.title, row.storage, row.deletedAt, row.plugin], ['지울 작업', 'Default', done.deletedAt, story.manifest.id]);
      assert.ok(!((await api('/api/documents')) as Array<{ id: string }>).some((d) => d.id === doc), '/api/documents 에서도 빠진다');
      assert.equal((await api('/api/storages')).storages[0].documents, countBefore - 1, '저장소의 작업 수는 휴지통의 작업을 뺀다');
      assert.ok(logs.some((l) => l === `Moved to the trash by ${HUMAN_ID}: ${doc}`), JSON.stringify(logs));

      // AI: 목록에 없고, 도구는 거절된다
      const listed = await call('list_documents', {});
      assert.ok(!(listed.documents as Array<{ id: string }>).some((d) => d.id === doc), JSON.stringify(listed.documents));
      for (const [tool, args] of [
        ['read_concept', { document: doc }],
        ['read_changes', { document: doc }],
        ['apply_operation', { document: doc, request_id: rid(), base_revision: 'h1', steps: [{ op: 'core.memo.add', input: { text: '안 들어감' } }] }],
      ] as const) {
        const out = await call(tool, args);
        assert.deepEqual([out.ok, out.reason], [false, 'in_trash'], `${tool}: ${JSON.stringify(out)}`);
        assert.match(out.summary, /in the trash/);
      }
      // 사람의 화면도 열지 못한다. 휴지통의 길(trash, restore, purge)만 받는다
      const opened = await api(`/api/documents/${doc}/memos`);
      assert.deepEqual([opened.ok, opened.reason], [false, 'in_trash'], JSON.stringify(opened));
      assert.deepEqual([(await api(`/api/capabilities?document=${doc}`)).reason], ['in_trash']);
      assert.deepEqual([(await trash(doc, { confirm: true })).reason], ['already_in_trash']);
      assert.deepEqual([(await restore(kept)).reason], ['not_in_trash']);
      assert.deepEqual([(await purge(kept, { confirm: true })).reason], ['not_in_trash'], '휴지통 밖의 작업은 영구 삭제하지 않는다');
      assert.ok((await homeIds()).live.includes(kept));

      // 되살리기
      const back = await restore(doc);
      assert.deepEqual([back.ok, back.restored], [true, [doc]], JSON.stringify(back));
      assert.ok((await homeIds()).live.includes(doc));
      assert.deepEqual((await homeIds()).trash, []);
      assert.equal((await api(`/api/documents/${doc}/memos`)).ok !== false, true);
      const concept = await call('read_concept', { document: doc });
      assert.equal(concept.ok, undefined, JSON.stringify(concept));
      assert.doesNotMatch(concept.text, /in the trash/);
      assert.equal((await api('/api/storages')).storages[0].documents, countBefore);
      assert.ok(logs.some((l) => l === `Restored from the trash by ${HUMAN_ID}: ${doc}`));
    });

    test('AI 키와 원격 참여자는 옮기지도 되살리지도 지우지도 못한다(403). AI 에게는 휴지통 도구가 없다', async () => {
      const doc = await work('남이 못 지우는 작업');
      for (const p of [`/api/documents/${doc}/trash`, `/api/documents/${doc}/trash/restore`, `/api/documents/${doc}/trash/purge`]) {
        const byAi = await fetchApi(p, { confirm: true }, aiKey);
        assert.equal(byAi.status, 403, p);
        const byRemote = await fetchApi(p, { confirm: true }, remoteKey);
        assert.equal(byRemote.status, 403, p);
        assert.equal((await byRemote.json()).reason, 'local_only', p);
      }
      assert.ok((await homeIds()).live.includes(doc), '아무것도 옮기지 않았다');
      // 원격 참여자의 작업 목록에는 휴지통이 없다
      assert.equal((await api('/api/home', undefined, remoteKey)).trash, undefined);
      const tools = (await client.listTools()).tools.map((t) => t.name);
      assert.deepEqual(tools.filter((t) => /trash|purge|delete_document|remove_document/.test(t)), []);
    });

    test('누가 그 작업의 화면을 열어 두었거나 AI 가 커서를 쥐었으면 옮기지 않고 까닭을 준다(work_open, ai_cursor). 확인에도 같은 까닭이 실린다', async () => {
      const doc = await work('열린 작업');
      const close = engine.presence.attach(doc, HUMAN_ID);
      try {
        const plan = await trash(doc);
        assert.deepEqual(plan.plan.blocked, { reason: 'work_open', document: doc, names: ['Person'] });
        const refused = await trash(doc, { confirm: true });
        assert.deepEqual([refused.ok, refused.reason, refused.details], [false, 'work_open', { document: doc, names: ['Person'] }]);
      } finally {
        close();
      }
      engine.cursors.take(doc, AI_ID);
      try {
        assert.deepEqual((await trash(doc)).plan.blocked, { reason: 'ai_cursor', document: doc });
        assert.deepEqual([(await trash(doc, { confirm: true })).reason], ['ai_cursor']);
      } finally {
        engine.cursors.release(doc, AI_ID);
      }
      assert.ok((await homeIds()).live.includes(doc), '아무것도 옮기지 않았다');
      assert.equal((await trash(doc, { confirm: true })).ok, true, '화면을 닫고 커서를 놓으면 옮긴다');
      // 휴지통의 작업을 누가 연 채로는 영구 삭제도 하지 않는다(그 사이 화면이 붙는 일은 거의 없지만 코어가 다시 본다)
      const close2 = engine.presence.attach(doc, HUMAN_ID);
      try {
        assert.deepEqual([(await purge(doc, { confirm: true })).reason], ['work_open']);
      } finally {
        close2();
      }
      assert.equal((await purge(doc, { confirm: true })).ok, true);
    });

    test('보관 작업: 기본은 함께 옮기고 원래 작업을 되살리면 함께 되살린다. 보관 작업만 옮기고 되살릴 수 있다. 휴지통 밖에 보관 작업이 있으면 원래 작업은 영구 삭제하지 않는다', async () => {
      const doc = await work('보관 있는 작업');
      const p2 = ((await engine.addInstance(ai(doc), { requestId: rid(), base: await latestOf(doc), package: story.manifest.id, title: '2화' })) as OperationOk & { instance: string }).instance;
      const moved = await api(`/api/documents/${doc}/archive`, { requestId: rid(), base: await latestOf(doc), instances: [p2], moveId: 'mv-trash-1' });
      assert.equal(moved.ok, true, JSON.stringify(moved));
      const archive = moved.archive.document as string;

      // 확인에 보관 작업이 나온다
      const plan = await trash(doc);
      assert.deepEqual(plan.plan.archives.map((a: { id: string; screens: number }) => [a.id, a.screens]), [[archive, 1]]);
      // 함께 옮긴다(기본)
      const together = await trash(doc, { confirm: true });
      assert.deepEqual(together.trashed, [doc, archive]);
      assert.deepEqual((await homeIds()).trash.sort(), [doc, archive].sort());
      assert.deepEqual([(await call('read_concept', { document: archive })).reason], ['in_trash']);
      // 원래 작업을 되살리면 함께 옮긴 보관 작업도 돌아온다
      assert.deepEqual((await restore(doc)).restored, [doc, archive]);
      assert.deepEqual((await homeIds()).trash, []);

      // 원래 작업만 옮긴다. 보관 작업은 목록에 남고, 원래 작업은 영구 삭제하지 않는다
      assert.deepEqual((await trash(doc, { confirm: true, withArchives: false })).trashed, [doc]);
      assert.deepEqual((await homeIds()).trash, [doc]);
      const refused = await purge(doc, { confirm: true });
      assert.deepEqual([refused.reason, refused.details.archives], ['archive_live', [{ id: archive, title: moved.archive.title ?? '보관 있는 작업 (archive)' }]]);
      assert.deepEqual([(await purge(doc)).reason], ['archive_live'], '확인도 같은 까닭으로 거절한다');
      assert.equal((await restore(doc)).ok, true);

      // 보관 작업만 옮기고, 원래 작업은 그대로다. 보관 작업만 되살린다
      assert.deepEqual((await trash(archive, { confirm: true })).trashed, [archive]);
      assert.deepEqual((await homeIds()).trash, [archive]);
      assert.ok((await homeIds()).live.includes(doc));
      // 보관 작업이 휴지통에 있는 동안 원래 작업의 화면을 보관 작업으로 옮기지 않는다(새 보관 작업을 만들지 않는다)
      const p3 = ((await engine.addInstance(ai(doc), { requestId: rid(), base: await latestOf(doc), package: story.manifest.id, title: '3화' })) as OperationOk & { instance: string }).instance;
      const blocked = await api(`/api/documents/${doc}/archive`, { requestId: rid(), base: await latestOf(doc), instances: [p3], moveId: 'mv-trash-2' });
      assert.deepEqual([blocked.ok, blocked.reason, blocked.details.archive.id], [false, 'archive_in_trash', archive], JSON.stringify(blocked));
      assert.deepEqual((await restore(archive)).restored, [archive]);

      // 보관 작업만 영구 삭제한다. 원래 작업의 옮긴 화면은 [열기] 대신 영구 삭제됨으로 보이도록 purged 가 붙는다
      const movedOf = async () =>
        Object.fromEntries(
          ((await api(`/api/documents/${doc}/instances`)).instances as Array<{ id: string; movedTo?: { document: string; instance: string; purged?: boolean } }>).filter((i) => i.movedTo).map((i) => [i.id, i.movedTo]),
        );
      const before = await movedOf();
      assert.deepEqual([Object.keys(before), before[p2]!.document, 'purged' in before[p2]!], [[p2], archive, false], '보관 작업이 있으면 purged 가 없다');
      await trash(archive, { confirm: true });
      assert.deepEqual((await purge(archive, { confirm: true })).purged, [archive]);
      assert.equal((await movedOf())[p2]!.purged, true);
      // 원래 작업은 그대로 열린다. 다시 옮기면 새 보관 작업을 만들고 그 id 는 지운 보관 작업의 것이 아니다
      const again = await api(`/api/documents/${doc}/archive`, { requestId: rid(), base: await latestOf(doc), instances: [p3], moveId: 'mv-trash-3' });
      assert.equal(again.ok, true, JSON.stringify(again));
      const archive2 = again.archive.document as string;
      assert.notEqual(archive2, archive);
      const moved2 = await movedOf();
      assert.deepEqual([moved2[p2]!.purged, moved2[p3]!.document, moved2[p3]!.purged], [true, archive2, undefined]);

      // 원래 작업과 보관 작업을 함께 휴지통에 두고 원래 작업을 영구 삭제하면 보관 작업도 지운다
      await trash(doc, { confirm: true });
      const purgePlan = await purge(doc);
      assert.deepEqual(purgePlan.plan.archives.map((a: { id: string }) => a.id), [archive2]);
      const gone = await purge(doc, { confirm: true });
      assert.deepEqual(gone.purged, [doc, archive2]);
      assert.ok(gone.rows > 0);
      assert.deepEqual((await homeIds()).trash, []);
      for (const id of [doc, archive, archive2]) {
        assert.equal(await storage.transaction(id, (tx) => tx.documentExists()), false);
        assert.ok((await storage.transaction(id, (tx) => tx.document()))?.purgedAt, `${id} 의 줄은 purged_at 과 함께 남는다`);
      }
      assert.ok(logs.some((l) => l.startsWith(`Deleted permanently by ${HUMAN_ID}: ${doc}, ${archive2} (`)), JSON.stringify(logs));
    });

    test('다른 코어가 같은 저장소에서 옮기거나 되살린 것은 작업 목록(/api/home)이나 AI 의 list_documents 를 읽은 뒤부터 따른다', async () => {
      const doc = await work('다른 코어가 옮길 작업');
      assert.notEqual((await api(`/api/documents/${doc}/memos`)).reason, 'in_trash');
      // 다른 코어의 흉내: 이 코어를 거치지 않고 저장소에 옮긴 때를 적는다
      await storage.transaction(doc, (tx) => tx.setDocumentDeleted('2026-12-11T00:00:00.000Z'));
      assert.notEqual((await api(`/api/documents/${doc}/memos`)).reason, 'in_trash', '메모리의 휴지통은 요청마다 저장소에 묻지 않는다');
      assert.ok((await homeIds()).trash.includes(doc));
      assert.equal((await api(`/api/documents/${doc}/memos`)).reason, 'in_trash', '작업 목록을 읽으면 메모리의 휴지통도 맞춘다');
      await storage.transaction(doc, (tx) => tx.setDocumentDeleted(null));
      assert.equal((await call('read_concept', { document: doc })).reason, 'in_trash');
      await call('list_documents', {});
      assert.notEqual((await call('read_concept', { document: doc })).reason, 'in_trash', 'list_documents 는 메모리의 휴지통을 잊고 다시 읽는다');
    });

    test('영구 삭제는 작업 폴더의 파일을 남긴다. 그 id 로 오는 요청(화면, AI, 휴지통)은 purged 로 거절하고 목록에 나오지 않는다', async () => {
      const doc = await work('폴더 있는 작업');
      const folder = engine.workFolders!.defaultFolder(doc);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'note.txt'), '남는 파일');
      const countBefore = (await api('/api/storages')).storages[0].documents as number;
      assert.equal((await trash(doc, { confirm: true })).ok, true);
      const out = await purge(doc, { confirm: true });
      assert.deepEqual([out.ok, out.purged], [true, [doc]], JSON.stringify(out));
      assert.equal(fs.readFileSync(path.join(folder, 'note.txt'), 'utf8'), '남는 파일', '작업 폴더의 파일은 지우지 않는다');
      assert.equal(await storage.transaction(doc, (tx) => tx.documentExists()), false);
      // 화면의 요청
      const opened = await api(`/api/documents/${doc}/memos`);
      assert.deepEqual([opened.ok, opened.error, opened.reason], [false, 'TARGET_NOT_FOUND', 'purged'], JSON.stringify(opened));
      assert.match(opened.summary, /deleted permanently/);
      assert.equal(opened.details.document, doc);
      assert.deepEqual([(await api(`/api/capabilities?document=${doc}`)).reason], ['purged']);
      // 휴지통의 길도 같은 까닭이다(되살리지 못한다)
      assert.deepEqual([(await restore(doc)).reason, (await trash(doc, { confirm: true })).reason, (await purge(doc, { confirm: true })).reason], ['purged', 'purged', 'purged']);
      // AI
      for (const [tool, args] of [
        ['read_concept', { document: doc }],
        ['apply_operation', { document: doc, request_id: rid(), base_revision: 'h1', steps: [{ op: 'core.memo.add', input: { text: '안 들어감' } }] }],
      ] as const) {
        const r = await call(tool, args);
        assert.deepEqual([r.ok, r.reason], [false, 'purged'], `${tool}: ${JSON.stringify(r)}`);
      }
      assert.ok(!((await call('list_documents', {})).documents as Array<{ id: string }>).some((d) => d.id === doc));
      // list_documents 는 메모리의 휴지통을 잊는다. 다음 요청이 저장소에서 다시 읽어도(처음 화면을 거치지 않고) 같은 까닭이다
      assert.equal((await call('read_concept', { document: doc })).reason, 'purged');
      // 목록과 저장소의 작업 수
      const { live, trash: inTrash } = await homeIds();
      assert.ok(!live.includes(doc) && !inTrash.includes(doc));
      assert.equal((await api('/api/storages')).storages[0].documents, countBefore - 1, '영구 삭제한 줄은 작업 수에 들지 않는다');
    });

    test('영구 삭제한 id 는 새 작업이 받지 않는다. 그 작업의 기본 폴더가 없어도 그렇다', async () => {
      const last = await work('마지막에 만든 작업');
      assert.equal(fs.existsSync(engine.workFolders!.defaultFolder(last)), false, '이 시험은 기본 폴더가 없는 작업이어야 뜻이 있다');
      await trash(last, { confirm: true });
      assert.equal((await purge(last, { confirm: true })).ok, true);
      const next = await work('다음 작업');
      assert.notEqual(next, last);
      assert.equal((await call('read_concept', { document: last })).reason, 'purged', '옛 id 는 새 작업이 아니라 영구 삭제한 작업이다');
      assert.notEqual((await call('read_concept', { document: next })).reason, 'purged');
    });

    test('다른 코어가 영구 삭제한 작업은 이 코어가 아직 몰라도 없는 작업으로 거절되고 빈 작업에 갈래를 넣지 않는다. 작업 목록을 읽은 뒤부터 purged 다', async () => {
      const doc = await work('다른 코어가 지울 작업');
      assert.equal((await api(`/api/documents/${doc}/memos`)).ok !== false, true);
      // 원격 참여자를 이 작업에 켜 둔다(cursor.md 13절 10번). 갈래는 아직 없다
      assert.equal((await api(`/api/documents/${doc}/participants`, { participant: remoteId, allowed: true })).ok, true);
      // 다른 코어의 흉내: 이 코어를 거치지 않고 저장소에서 영구 삭제한다
      await storage.transaction(doc, (tx) => tx.setDocumentDeleted('2026-12-11T00:00:00.000Z'));
      await storage.transaction(doc, (tx) => tx.purgeDocument('2026-12-11T00:00:01.000Z'));
      // 작업의 목록도 작업과 함께 지워졌으므로 원격 참여자는 목록에 없다는 거절을 받는다. 없는 작업인지는 알리지 않는다
      const stale = await api(`/api/documents/${doc}/memos`, undefined, remoteKey);
      assert.deepEqual([stale.ok, stale.error, stale.reason], [false, 'PERMISSION_DENIED', 'not_on_work_list'], JSON.stringify(stale));
      const branches = await storage.appendTables((s) => s.select('branches', ['document'], { column: 'document', values: [doc] }));
      assert.deepEqual(branches, [], '원격 참여자의 갈래를 빈 작업에 넣지 않는다');
      await homeIds();
      assert.equal((await api(`/api/documents/${doc}/memos`)).reason, 'purged');
    });
  });
}
