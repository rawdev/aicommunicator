// 작업 폴더는 저장소 종류와 상관이 없다(work-folder.md 2절 17번, 15절 8번, rawdev 2026-12-03 "그래서 작업 폴더 설정은 코어의 영역이야"). PostgreSQL, MySQL,
// SQL Server 저장소의 작업도 그 사람의 코어가 도는 컴퓨터에 작업 폴더를 두고, work_folders 의 컴퓨터마다의 줄과 결과물의 사본(outputs.copies)을 그 DB 에
// 적는다. 서버 DB 는 AIC_TEST_DSN, AIC_TEST_MYSQL_DSN, AIC_TEST_MSSQL_DSN 이 있을 때만 돈다(tests/storage/server-dbs.ts). 없으면 건너뛴다. 사람은 실제
// 호스트 API 로, AI 는 MCP 로 쓴다. 큰 파일의 기준은 낮춰(64KB) 본다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { WorkFolders } from '../../packages/core/src/files/folder.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';
import { encodePng } from '../fixtures/image-encode.ts';
import type { TestSchema } from '../storage/pg-schema.ts';
import { queryRows, SERVER_DBS } from '../storage/server-dbs.ts';

const LARGE = 64 * 1024;
const COMPUTER = '5555aaaa'.repeat(4);
const plugins = new Map([fileFixture].map((p) => [p.manifest.id, p]));

after(() => stopPngRenderer());

for (const db of SERVER_DBS) {
  describe(`작업 폴더: ${db.name} 저장소의 작업`, { skip: db.skip }, () => {
    let schema: TestSchema;
    let storage: Storage;
    let server: CoreServer;
    let ai: Client;
    let humanKey: string;
    let dataDir: string;
    let outDir: string;
    let n = 0;
    before(async () => {
      schema = await db.fresh();
      dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `aic-work-folder-${db.kind}-`));
      // 정하는 폴더는 data 폴더 밖이어야 한다(folder_in_data)
      outDir = fs.mkdtempSync(path.join(os.tmpdir(), `aic-work-folder-${db.kind}-out-`));
      storage = await openStorage(schema.dsn);
      const auth = new Auth(storage);
      await auth.ensureDefaults();
      const aiKey = await auth.issue(AI_ID);
      humanKey = await auth.issue(HUMAN_ID);
      const engine = new Engine(storage, runner, plugins);
      engine.fileLimits = { ...engine.fileLimits, largeBytes: LARGE };
      engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: COMPUTER, settleMs: 150, settleMaxMs: 1200 });
      server = await startCoreServer({ engine, auth, plugins, port: 0 });
      ai = new Client({ name: `work-folder-${db.kind}`, version: '1.0' });
      await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
    });
    after(async () => {
      await ai?.close();
      await server?.close();
      await storage?.close();
      await schema?.drop();
      if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
      if (outDir) fs.rmSync(outDir, { recursive: true, force: true });
    });

    const api = async (p: string, body?: unknown) => {
      const res = await fetch(`${server.url}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, ...(await res.json()) };
    };
    const upload = async (doc: string, name: string, bytes: Buffer) => {
      const res = await fetch(`${server.url}/api/documents/${doc}/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes) });
      const out = await res.json();
      assert.equal(out.ok, true, JSON.stringify(out));
      return out as { file: { id: string; location: string; path?: string } };
    };

    test('작은 파일은 DB 에, 큰 파일은 작업 폴더에 둔다. 폴더를 정하고 결과물을 폴더에 저장하면 그 DB 에 컴퓨터마다의 줄과 사본을 적고, 없어진 사본은 DB 에서 다시 쓴다', async () => {
      const made = await api('/api/documents', { title: `${db.name} 작업 폴더`, plugin: 'aic.fixture-files' });
      const doc = made.documentId as string;
      assert.ok(doc, JSON.stringify(made));
      const view = await api(`/api/documents/${doc}/folder`);
      assert.deepEqual([view.ok, view.uses, view.folder], [true, true, null], JSON.stringify(view));
      const small = await upload(doc, 'small.png', encodePng(8, 8));
      assert.equal(small.file.location, 'db');
      const bigBytes = encodePng(200, 200, { color: [9, 9, 9, 255], level: 0 });
      const big = await upload(doc, 'big.png', bigBytes);
      assert.deepEqual([big.file.location, big.file.path], ['folder', 'aic-files/big.png']);
      const folder = fs.realpathSync(path.join(dataDir, 'works', doc));
      assert.ok(fs.readFileSync(path.join(folder, 'aic-files', 'big.png')).equals(bigBytes));
      // 폴더를 정한다(사람과 AI). 그 DB 의 work_folders 에 이 컴퓨터의 줄이 하나 있다
      const chosen = path.join(outDir, `chosen-${(n += 1)}`);
      fs.cpSync(folder, chosen, { recursive: true });
      const set = await api(`/api/documents/${doc}/folder`, { path: chosen });
      assert.deepEqual([set.ok, set.matched, set.missing], [true, 1, 0], JSON.stringify(set));
      const r = (await ai.callTool({ name: 'describe_document', arguments: { document: doc } })) as { content: Array<{ text?: string }> };
      assert.equal(JSON.parse(r.content[0].text ?? '{}').work_folder?.path, fs.realpathSync(chosen));
      const rows = await queryRows(db.kind, schema, `SELECT computer, path FROM work_folders WHERE document = '${doc}'`);
      assert.deepEqual(rows.map((x) => [String(x.computer), String(x.path)]), [[COMPUTER, fs.realpathSync(chosen)]]);
      // 결과물은 DB 에 두고, 폴더에 저장하면 사본을 쓰고 그 줄에 적는다
      const latest = (await api(`/api/documents/${doc}/waiting`)).latest as string;
      const saved = await api(`/api/documents/${doc}/outputs`, { base: latest, format: 'svg' });
      assert.deepEqual([saved.ok, saved.path], [true, undefined], JSON.stringify(saved));
      const copied = await api(`/api/documents/${doc}/folder/save`, { output: saved.output });
      assert.deepEqual([copied.ok, copied.path], [true, 'aic-outputs/files.svg'], JSON.stringify(copied));
      const out = await queryRows(db.kind, schema, `SELECT copies FROM outputs WHERE document = '${doc}' AND id = '${saved.output}'`);
      assert.match(String(out[0].copies), new RegExp(`"computer":"${COMPUTER}"`));
      // 없어진 사본은 띠에 알리고 DB 에서 다시 쓴다
      const file = path.join(fs.realpathSync(chosen), 'aic-outputs', 'files.svg');
      const bytes = fs.readFileSync(file);
      fs.rmSync(file);
      const band = await api(`/api/documents/${doc}/folder`);
      assert.deepEqual(band.mismatches.map((m: Record<string, unknown>) => [m.kind, m.state, m.canRewrite]), [['copy', 'missing', true]]);
      assert.equal((await api(`/api/documents/${doc}/folder/resolve`, { kind: 'copy', id: saved.output, action: 'rewrite' })).ok, true);
      assert.ok(fs.readFileSync(file).equals(bytes));
    });
  });
}
