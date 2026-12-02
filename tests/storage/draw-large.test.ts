// PNG 저장이 큰 원본을 그릴 때 저장소의 흐름을 임시 파일로 흘려 쓰는지(032 37절 9번, rawdev 2026-11-29). SQLite 는 large-files 폴더의 파일이고
// PostgreSQL 은 4MB 조각(large_files 표)이다. 두 저장소에서 원본으로 그리고, 줄에 적힌 바이트 수를 넘게 읽으면 조각 가운데에서 멈추고 줄인
// 그림을 쓰며, 그리는 임시 폴더를 지우는지 본다. 서버 DB 는 AIC_TEST_DSN, AIC_TEST_MYSQL_DSN, AIC_TEST_MSSQL_DSN 이 있을 때만
// 돈다(새 aic_test_ schema 나 데이터베이스를 만들고 끝나면 지운다).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';
import { encodePng } from '../fixtures/image-encode.ts';
import { decodePng } from '../fixtures/png-decode.ts';
import { type TestSchema } from './pg-schema.ts';
import { SERVER_DBS } from './server-dbs.ts';

const LARGE = 64 * 1024;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-draw-large-'));
after(() => {
  stopPngRenderer();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 한 픽셀 폭의 검은 줄과 흰 줄. 원본 크기로 그리면 줄이 남고, 줄인 그림(1024px)을 늘려 그리면 섞여 회색이다. */
const stripes = (width: number, height: number) => encodePng(width, height, { color: [0, 0, 0, 255], stripes: [255, 255, 255, 255], level: 0 });
function sharpRatio(png: ReturnType<typeof decodePng>): number {
  const y = Math.floor(png.height / 2);
  let same = 0;
  for (let x = 0; x < png.width; x += 1) {
    const [r] = png.rgba(x, y);
    if (x % 2 === 1 ? r > 192 : r < 64) same += 1;
  }
  return same / png.width;
}

const made: TestSchema[] = [];
const targets: Array<{ name: string; dsn: () => Promise<string>; skip?: string }> = [
  { name: 'SQLite', dsn: async () => `sqlite:${path.join(dir, 'aic.sqlite')}` },
  ...SERVER_DBS.map((db) => ({
    name: db.name,
    dsn: async () => {
      const place = await db.fresh();
      made.push(place);
      return place.dsn;
    },
    ...(db.skip ? { skip: db.skip } : {}),
  })),
];

for (const target of targets) {
  describe(`큰 원본 그리기: ${target.name}`, { skip: 'skip' in target ? target.skip : undefined }, () => {
    let storage: Storage;
    let engine: Engine;
    let server: CoreServer;
    let key: string;
    before(async () => {
      storage = await openStorage(await target.dsn());
      const auth = new Auth(storage);
      await auth.ensureDefaults();
      key = await auth.issue(HUMAN_ID);
      await auth.issue(AI_ID);
      const plugins = new Map([[fileFixture.manifest.id, fileFixture]]);
      engine = new Engine(storage, runner, plugins);
      engine.fileLimits = { ...engine.fileLimits, largeBytes: LARGE };
      server = await startCoreServer({ engine, auth, plugins, port: 0 });
    });
    after(async () => {
      await server?.close();
      await storage?.close();
      for (const place of made.splice(0)) await place.drop();
    });

    const H = () => ({ authorization: `Bearer ${key}` });
    const api = async (p: string, body?: unknown) =>
      (await fetch(`${server.url}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...H(), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).json();
    let n = 0;
    const latest = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
    const op = async (doc: string, steps: unknown[]) => {
      const out = await api(`/api/documents/${doc}/operations`, { requestId: `dl-${(n += 1)}`, base: await latest(doc), steps });
      assert.equal(out.ok, true, JSON.stringify(out));
    };
    const notes = async (doc: string) => ((await api(`/api/documents/${doc}/concept`)).body as { notes: Array<{ id: string }> }).notes;
    async function savePng(doc: string, file: string) {
      for (const x of await notes(doc)) await op(doc, [{ op: 'note.remove', input: { note: x.id } }]);
      await op(doc, [{ op: 'note.add', input: { text: file } }]);
      const saved = await api(`/api/documents/${doc}/outputs`, { base: await latest(doc), format: 'png', size: 1500 });
      assert.equal(saved.ok, true, JSON.stringify(saved));
      const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${saved.output}/file`, { headers: H() });
      return { saved, png: decodePng(Buffer.from(await res.arrayBuffer())) };
    }

    test('4MB 를 넘는 큰 원본(PostgreSQL 이면 조각 둘)을 임시 파일로 흘려 써서 원본으로 그리고, 적힌 바이트 수를 넘게 읽으면 줄인 그림이며, 임시 폴더를 지운다', { timeout: 180_000 }, async () => {
      const made = await api('/api/documents', { title: '큰 원본 그리기', plugin: 'aic.fixture-files' });
      const doc = made.documentId as string;
      assert.ok(doc, JSON.stringify(made));
      const bytes = stripes(1500, 800);
      assert.ok(bytes.length > 4 * 1024 * 1024, String(bytes.length));
      const up = await (await fetch(`${server.url}/api/documents/${doc}/files?name=wide.png`, { method: 'POST', headers: { ...H(), 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes) })).json();
      assert.deepEqual([up.file.large, up.file.reduced], [true, 'image'], JSON.stringify(up));

      // 그리는 임시 폴더를 모은다(코어는 fs.promises.mkdtemp 로 만든다)
      const folders: string[] = [];
      const real = fs.promises.mkdtemp;
      fs.promises.mkdtemp = (async (prefix: string, options?: unknown) => {
        const d = await (real as (p: string, o?: unknown) => Promise<string>).call(fs.promises, prefix, options);
        if (path.basename(String(prefix)).startsWith('aic-draw-')) folders.push(d);
        return d;
      }) as typeof fs.promises.mkdtemp;
      try {
        const first = await savePng(doc, up.file.id);
        assert.deepEqual([first.png.width, first.saved.reduced], [1500, undefined]);
        assert.ok(sharpRatio(first.png) > 0.95, `원본의 줄이 남아야 한다(${sharpRatio(first.png)})`);

        // 줄에 적힌 바이트 수가 실제보다 작으면(첫 조각 4MB 는 넘고 원본보다는 작다) 읽다가 멈추고 줄인 그림을 쓴다
        const row = await storage.transaction(doc, (tx) => tx.workFile(up.file.id));
        await storage.transaction(doc, (tx) => tx.insertWorkFile({ ...row!, id: 'file-90', bytes: 4 * 1024 * 1024 + 100 }));
        const short = await savePng(doc, 'file-90');
        assert.equal(short.saved.reduced, 1);
        assert.ok(sharpRatio(short.png) < 0.5, `줄인 그림이어야 한다(${sharpRatio(short.png)})`);
      } finally {
        fs.promises.mkdtemp = real;
      }
      assert.equal(folders.length, 2);
      for (const d of folders) assert.equal(fs.existsSync(d), false, `${d} 가 남았다`);
    });
  });
}
