// 작업마다 저장 장소(032 2.4절)의 저장 층 시험. 여러 저장소를 함께 여는 층(routing.ts), 저장소 목록(storages.ts), 동기화 폴더 알아보기
// (folders.ts), 저장소의 플러그인 목록(storage_plugins). PostgreSQL 저장소 시험은 AIC_TEST_DSN 이, MySQL 과 SQL Server 는
// AIC_TEST_MYSQL_DSN, AIC_TEST_MSSQL_DSN 이 있을 때만 돈다.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { AI_ID, Auth, Engine, HUMAN_ID, MemorySecretStore, describeDsn, openStorage, Reads, type Storage } from '../../packages/core/src/index.ts';
import { syncServiceOf, underAppData, type SyncProbe } from '../../packages/core/src/store/folders.ts';
import { DEFAULT_STORAGE, RoutedStorage, StorageUnavailableError } from '../../packages/core/src/store/routing.ts';
import { StorageCatalog, StorageRequestError } from '../../packages/core/src/store/storages.ts';
import { loginDsn, targetOfDsn } from '../../packages/core/src/store/server-db.ts';
import { fetchPlugins, missingPlugins } from '../../packages/core/src/start.ts';
import { firstOf, type PluginSource } from '../../packages/core/src/registry/source.ts';
import { runner, story } from '../conformance/helpers.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';
import { TEST_DSN, pgSchema } from './pg-schema.ts';
import { SERVER_DBS } from './server-dbs.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-routing-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const tmp = (name = 'd') => {
  const d = path.join(root, `${name}-${(n += 1)}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};

/** 동기화 폴더가 없는 컴퓨터. */
const noSync: SyncProbe = { env: {}, home: root, platform: process.platform, readFile: () => null };
const plugins = new Map([
  [story.manifest.id, story],
  [fixture.manifest.id, fixture],
]);

async function setup(data = tmp('data'), extra: Partial<Parameters<typeof StorageCatalog.openAll>[0]> = {}) {
  const secrets = new MemorySecretStore();
  const catalog = await StorageCatalog.openAll({ data, defaultDsn: `sqlite:${path.join(data, 'aic.sqlite')}`, secrets, probe: noSync, ...extra });
  const storage = catalog.routed;
  await new Auth(storage).ensureDefaults();
  const engine = new Engine(storage, runner, plugins);
  // start.ts 와 같이 이름이 없으면 기본 저장소다. 기본 저장소가 옛 이름일 수 있어 상수가 아니라 그 이름을 쓴다
  engine.newDocumentId = (attempt, name) => storage.newDocumentId(name ?? storage.main.name, attempt);
  return { data, secrets, catalog, storage, engine };
}

const ai = { participant: AI_ID };

describe('여러 저장소를 함께 여는 층', () => {
  test('두 SQLite 폴더: 앞 글자, 저장소마다 같은 작업 id, 합친 목록, 저장 작업의 id, 참여자와 키, 다시 부르기 거절', async () => {
    const { data, catalog, storage, engine } = await setup();
    const a = tmp('a');
    const b = tmp('b');
    try {
      const va = await catalog.addSqlite(a);
      const vb = await catalog.addSqlite(b, { name: '둘째' });
      assert.equal(va.prefix, 's1');
      assert.equal(vb.prefix, 's2');
      assert.equal(va.place, path.basename(a), '폴더는 마지막 이름만 보인다');
      assert.equal(va.name, path.basename(a));

      const d0 = await engine.createDocument(ai, { title: '기본 작업', plugin: 'aic.story' });
      const d1 = await engine.createDocument(ai, { title: 'A 작업', plugin: 'aic.story', storage: va.name });
      const d2 = await engine.createDocument(ai, { title: 'B 작업', plugin: 'aic.fixture', storage: '둘째' });
      assert.deepEqual([d0.documentId, d1.documentId, d2.documentId], ['doc-1', 's1~doc-1', 's2~doc-1'], '저장소마다 doc-1 이 있고 밖에서는 앞 글자로 가린다');

      // 저장소 안에는 원래 id 그대로다
      const raw = new Database(path.join(a, 'aic.sqlite'), { readonly: true });
      assert.deepEqual(raw.prepare('SELECT id, title FROM documents').all(), [{ id: 'doc-1', title: 'A 작업' }]);
      assert.deepEqual(raw.prepare('SELECT id FROM participants ORDER BY id').all(), [{ id: AI_ID }, { id: HUMAN_ID }], '참여자는 모든 저장소에 있다');
      assert.deepEqual(raw.prepare('SELECT count(*) AS n FROM access_keys').get(), { n: 0 }, '키의 해시는 기본 저장소에만 둔다');
      raw.close();

      const list = await storage.listDocuments();
      assert.deepEqual(
        list.map((d) => [d.id, d.title, d.storage]),
        [
          ['doc-1', '기본 작업', DEFAULT_STORAGE],
          ['s1~doc-1', 'A 작업', va.name],
          ['s2~doc-1', 'B 작업', '둘째'],
        ],
      );
      assert.equal(await storage.documentCount(), 3);

      // 저장 작업은 코어 밖 id 로 보인다. 엔진과 읽기는 저장소를 모른다
      const seen = await storage.transaction('s2~doc-1', async (tx) => ({ id: tx.documentId, title: (await tx.document())!.title }));
      assert.deepEqual(seen, { id: 's2~doc-1', title: 'B 작업' });
      const reads = new Reads(engine);
      const concept = await reads.readConcept({ documentId: 's1~doc-1', participant: AI_ID }, null);
      assert.match(concept.text, /Work s1~doc-1/);
      const op = await engine.apply({ documentId: 's2~doc-1', participant: AI_ID }, { requestId: 'r1', base: d2.revision, steps: [{ op: 'note.add', input: { text: '둘째 저장소의 쪽지' } }] });
      assert.equal(op.ok, true, JSON.stringify(op));
      const changed = await storage.lastChangedAt();
      assert.deepEqual(Object.keys(changed).sort(), ['doc-1', 's1~doc-1', 's2~doc-1']);

      // 저장소마다의 작업물 목록(선택창)
      assert.deepEqual((await storage.documentsIn('둘째')).map((d) => [d.id, d.title, d.storage, typeof d.changedAt]), [['s2~doc-1', 'B 작업', '둘째', 'string']]);

      // 모르는 앞 글자와 저장 작업 안의 다시 부르기
      await assert.rejects(storage.transaction('zz~doc-1', async () => 1), StorageUnavailableError);
      await assert.rejects(
        storage.transaction('s1~doc-1', () => storage.listDocuments()),
        /Inside a storage transaction, do not call Storage again/,
      );

      // 저장소의 플러그인 목록: 저장소마다 그 저장소의 작업이 쓰는 것만
      const bySlot = Object.fromEntries((await storage.pluginsBySlot()).map((x) => [x.slot.name, x.plugins]));
      assert.deepEqual(bySlot[DEFAULT_STORAGE], [{ plugin: 'aic.story', version: story.manifest.version }]);
      assert.deepEqual(bySlot['둘째'], [{ plugin: 'aic.fixture', version: '0.1.0' }]);

      // 같은 폴더와 기본 폴더는 다시 더하지 않는다
      await assert.rejects(catalog.addSqlite(a), (e: StorageRequestError) => /already storage/.test(e.message));
      await assert.rejects(catalog.addSqlite(data), (e: StorageRequestError) => /default storage/.test(e.message));
    } finally {
      await storage.close();
    }

    // 다시 열면 storages.json 의 앞 글자 그대로다. 지워진 폴더는 건너뛰고 까닭을 지닌다
    const file = JSON.parse(fs.readFileSync(path.join(data, 'storages.json'), 'utf8'));
    assert.deepEqual(file.storages.map((s: { name: string; prefix: string }) => [s.name, s.prefix]), [[path.basename(a), 's1'], ['둘째', 's2']]);
    fs.rmSync(b, { recursive: true, force: true });
    const again = await setup(data);
    try {
      const views = again.catalog.views();
      assert.deepEqual(views.map((v) => [v.name, v.open]), [[DEFAULT_STORAGE, true], [path.basename(a), true], ['둘째', false]]);
      assert.match(views[2].error!, /The folder does not exist/);
      assert.deepEqual((await again.storage.listDocuments()).map((d) => d.id), ['doc-1', 's1~doc-1'], '열지 못한 저장소의 작업은 목록에 없다');
      await assert.rejects(again.storage.transaction('s2~doc-1', async () => 1), /Could not open/);

      // 작업이 남은 저장소를 빼려면 확인이 필요하다. 빼도 파일은 그대로이고, 다시 더하면 같은 앞 글자로 작업이 다시 나온다
      await assert.rejects(again.catalog.remove(path.basename(a)), (e: StorageRequestError) => e.reason === 'has_documents' && (e.details as { documents: number }).documents === 1);
      await again.catalog.remove(path.basename(a), true);
      assert.deepEqual((await again.storage.listDocuments()).map((d) => d.id), ['doc-1']);
      assert.ok(fs.existsSync(path.join(a, 'aic.sqlite')));
      const back = await again.catalog.addSqlite(a);
      assert.equal(back.prefix, 's1');
      assert.deepEqual((await again.storage.listDocuments()).map((d) => d.id), ['doc-1', 's1~doc-1']);
      // 지워진 폴더의 저장소는 확인 없이 빠진다(열지 못해 작업 수를 모른다)
      await again.catalog.remove('둘째');
    } finally {
      await again.storage.close();
    }
  });

  test('영구 삭제한 작업(trash/trash.ts): 저장소 안의 번호를 다시 쓰지 않고 purged 로 거절한다. 그 줄만 남은 저장소는 작업이 없는 저장소처럼 확인 없이 뺀다', async () => {
    const { catalog, storage, engine } = await setup();
    engine.storageOf = (id) => storage.route(id).slot.name;
    const a = tmp('a');
    const [trashedAt, purgedAt] = ['2026-12-11T01:00:00.000Z', '2026-12-11T02:00:00.000Z'];
    try {
      const va = await catalog.addSqlite(a);
      const made = await engine.createDocument(ai, { title: '지울 작업', plugin: 'aic.story', storage: va.name });
      assert.equal(made.documentId, 's1~doc-1');
      await storage.transaction(made.documentId, (tx) => tx.setDocumentDeleted(trashedAt));
      await storage.transaction(made.documentId, (tx) => tx.purgeDocument(purgedAt));
      assert.deepEqual((await storage.removedIn(va.name)).map((d) => [d.id, d.storage, d.purgedAt]), [['s1~doc-1', va.name, purgedAt]]);
      assert.deepEqual((await storage.removedDocuments()).map((d) => d.id), ['s1~doc-1']);
      await assert.rejects(engine.refuseTrashed('s1~doc-1'), (e: Error & { reason?: string }) => e.reason === 'purged');
      const next = await engine.createDocument(ai, { title: '다음 작업', plugin: 'aic.story', storage: va.name });
      assert.equal(next.documentId, 's1~doc-2', '그 저장소의 다음 번호이고 지운 작업의 번호가 아니다');
      // 휴지통의 작업은 데이터가 있어 빼려면 확인이 필요하고, 영구 삭제한 줄은 세지 않는다
      await storage.transaction(next.documentId, (tx) => tx.setDocumentDeleted(trashedAt));
      await assert.rejects(catalog.remove(va.name), (e: StorageRequestError) => e.reason === 'has_documents' && (e.details as { documents: number }).documents === 1);
      await storage.transaction(next.documentId, (tx) => tx.purgeDocument(purgedAt));
      assert.deepEqual(await catalog.remove(va.name), { removed: va.name, documents: 0 });
    } finally {
      await storage.close();
    }
  });

  test('파일 동기화 폴더 안은 막지 않고, 확인을 받아야 더한다(032 2.4절 11번)', async () => {
    const drive = tmp('OneDrive');
    const inside = path.join(drive, '작업');
    fs.mkdirSync(inside);
    const { catalog, storage } = await setup(undefined, { probe: { env: { OneDrive: drive }, home: root, platform: process.platform, readFile: () => null } });
    try {
      await assert.rejects(catalog.addSqlite(inside), (e: StorageRequestError) => e.reason === 'sync_folder' && (e.details as { service: string }).service === 'OneDrive');
      assert.equal(catalog.views().length, 1, '확인 전에는 더하지 않는다');
      const added = await catalog.addSqlite(inside, { confirmSync: true });
      assert.equal(added.open, true);
    } finally {
      await storage.close();
    }
  });

  test('AppData 아래 폴더는 [그래도 쓰기] 없이 appdata_folder 로 거절하고, 동기화 폴더 검사보다 먼저 본다(rawdev 2026-12-08)', async () => {
    const home = tmp('home');
    const local = path.join(home, 'AppData', 'Local');
    const roaming = path.join(home, 'AppData', 'Roaming');
    // OneDrive 가 AppData 아래에 있으면 두 검사에 모두 걸린다. 그래도 appdata_folder 다
    const drive = path.join(local, 'OneDrive');
    const moved = tmp('moved-local');
    const folders = [path.join(local, 'Store'), path.join(roaming, 'aic-works'), path.join(home, 'AppData', 'LocalLow', 'x'), path.join(drive, 'work'), path.join(moved, 'aic')];
    for (const f of folders) fs.mkdirSync(f, { recursive: true });
    const outsideDrive = tmp('OneDrive-out');
    const syncInside = path.join(outsideDrive, 'work');
    fs.mkdirSync(syncInside);
    const probe: SyncProbe = { env: { LOCALAPPDATA: local, APPDATA: roaming, OneDrive: drive, OneDriveCommercial: outsideDrive }, home, platform: 'win32', readFile: () => null };
    const { catalog, storage } = await setup(undefined, { probe });
    // %LOCALAPPDATA% 를 사용자 폴더 밖으로 옮겨 둔 컴퓨터
    const movedCatalog = await setup(undefined, { probe: { ...probe, env: { ...probe.env, LOCALAPPDATA: moved } } });
    try {
      const refused = (folder: string) => (e: StorageRequestError) => e.reason === 'appdata_folder' && (e.details as { folder: string }).folder === path.resolve(folder) && /under AppData/.test(e.message);
      for (const f of folders.slice(0, 4)) {
        await assert.rejects(catalog.addSqlite(f), refused(f), f);
        await assert.rejects(catalog.addSqlite(f, { confirmSync: true }), refused(f), `[그래도 쓰기] 를 보내도 거절한다: ${f}`);
        assert.equal(fs.existsSync(path.join(f, 'aic.sqlite')), false, 'SQLite 파일을 만들지 않는다');
      }
      // 끝의 구분자와 .. 를 정리하고 본다. Windows 는 대소문자도 가리지 않는다
      await assert.rejects(catalog.addSqlite(`${folders[0]}${path.sep}`), refused(folders[0]));
      await assert.rejects(catalog.addSqlite(path.join(local, 'x', '..', 'Store')), refused(folders[0]));
      if (process.platform === 'win32') await assert.rejects(catalog.addSqlite(folders[1].toUpperCase()), (e: StorageRequestError) => e.reason === 'appdata_folder');
      await assert.rejects(movedCatalog.catalog.addSqlite(folders[4]), refused(folders[4]));
      assert.equal(catalog.views().length, 1, '거절한 폴더는 목록에 없다');
      // AppData 밖의 동기화 폴더는 그대로 sync_folder 이고 확인을 받으면 더한다
      await assert.rejects(catalog.addSqlite(syncInside), (e: StorageRequestError) => e.reason === 'sync_folder');
      assert.equal((await catalog.addSqlite(syncInside, { confirmSync: true })).open, true);
    } finally {
      await storage.close();
      await movedCatalog.storage.close();
    }
  });

  test('이미 AppData 아래로 등록한 SQLite 저장소는 막지 않고 연다(rawdev 2026-12-08)', async () => {
    const home = tmp('home');
    const local = path.join(home, 'AppData', 'Local');
    const old = path.join(local, 'old-works');
    fs.mkdirSync(old, { recursive: true });
    const data = tmp('data');
    const before = await openStorage(`sqlite:${path.join(old, 'aic.sqlite')}`);
    await before.close();
    fs.writeFileSync(path.join(data, 'storages.json'), JSON.stringify({ storages: [{ name: 'Old', kind: 'sqlite', folder: old, prefix: 's1' }], prefixes: {} }));
    const { catalog, storage } = await setup(data, { probe: { env: { LOCALAPPDATA: local }, home, platform: 'win32', readFile: () => null } });
    try {
      const view = catalog.views().find((v) => v.name === 'Old');
      assert.equal(view?.open, true, JSON.stringify(catalog.views()));
    } finally {
      await storage.close();
    }
  });

  test('AppData 아래인지: %USERPROFILE%\\AppData, 옮겨 둔 %LOCALAPPDATA% 와 %APPDATA%, 대소문자와 구분자와 .. 를 가리지 않는다. Windows 가 아니면 false', () => {
    const win = (env: Record<string, string> = {}): SyncProbe => ({ env, home: 'C:\\Users\\me', platform: 'win32', readFile: () => null });
    assert.equal(underAppData('C:\\Users\\me\\AppData\\Local\\aic', win()), true);
    assert.equal(underAppData('c:\\users\\ME\\appdata\\roaming\\x\\', win()), true);
    assert.equal(underAppData('C:\\Users\\me/AppData/LocalLow/x', win()), true);
    assert.equal(underAppData('C:\\Users\\me\\AppData', win()), true);
    assert.equal(underAppData('C:\\Users\\me\\AppDataX\\x', win()), false, '이름이 이어지는 다른 폴더는 아니다');
    assert.equal(underAppData('C:\\Users\\me\\AppData\\..\\Documents\\aic', win()), false);
    assert.equal(underAppData('C:\\Users\\me\\.aic', win()), false);
    assert.equal(underAppData('D:\\Profiles\\me\\Local\\aic', win({ LOCALAPPDATA: 'D:\\Profiles\\me\\Local' })), true);
    assert.equal(underAppData('E:\\Roam\\aic', win({ APPDATA: 'E:\\Roam' })), true);
    assert.equal(underAppData('/Users/me/AppData/Local/aic', { env: {}, home: '/Users/me', platform: 'darwin', readFile: () => null }), false);
  });

  test('동기화 폴더 알아보기: 구글 드라이브의 이름, OneDrive 의 환경 변수, Dropbox 의 info.json. 아니면 null', () => {
    const win = (env: Record<string, string>, files: Record<string, string> = {}): SyncProbe => ({ env, home: 'C:\\Users\\me', platform: 'win32', readFile: (f) => files[f] ?? null });
    assert.equal(syncServiceOf('G:\\내 드라이브\\AIC', win({})), 'Google Drive');
    assert.equal(syncServiceOf('G:\\My Drive\\work', win({})), 'Google Drive');
    assert.equal(syncServiceOf('/Users/me/Google Drive/My Drive/aic', { env: {}, home: '/Users/me', platform: 'darwin', readFile: () => null }), 'Google Drive');
    assert.equal(syncServiceOf('C:\\Users\\me\\onedrive\\문서', win({ OneDrive: 'C:\\Users\\me\\OneDrive' })), 'OneDrive', 'Windows 는 대소문자를 가리지 않는다');
    assert.equal(syncServiceOf('D:\\Company\\Team\\x', win({ OneDriveCommercial: 'D:\\Company' })), 'OneDrive');
    assert.equal(syncServiceOf('C:\\Users\\me\\OneDriveX\\a', win({ OneDrive: 'C:\\Users\\me\\OneDrive' })), null, '이름이 이어지는 다른 폴더는 아니다');
    const info = { 'C:\\Users\\me\\AppData\\Roaming\\Dropbox\\info.json': JSON.stringify({ personal: { path: 'E:\\Dropbox' }, business: { path: 'E:\\Dropbox (Team)' } }) };
    assert.equal(syncServiceOf('E:\\Dropbox (Team)\\aic', win({ APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, info)), 'Dropbox');
    assert.equal(syncServiceOf('/home/me/Dropbox/aic', { env: {}, home: '/home/me', platform: 'linux', readFile: (f) => (f === '/home/me/.dropbox/info.json' ? JSON.stringify({ personal: { path: '/home/me/Dropbox' } }) : null) }), 'Dropbox');
    assert.equal(syncServiceOf('C:\\Users\\me\\Documents\\AIC', win({ OneDrive: 'C:\\Users\\me\\OneDrive' }, { 'x': 'y' })), null);
    assert.equal(syncServiceOf('E:\\x', win({ APPDATA: 'C:\\A' }, { 'C:\\A\\Dropbox\\info.json': '{깨진 글' })), null, '읽지 못한 info.json 은 알아보지 못한 것이다');
  });

  test('PostgreSQL 접속 주소는 비밀 파일에만 있고, 목록과 오류와 기록에 나오지 않는다', async () => {
    const PASSWORD = 'pw-Zx91-secret';
    const DSN = `postgresql://owner:${PASSWORD}@db.example.test:5432/aic?sslmode=require`;
    const BAD = `postgresql://owner:${PASSWORD}@bad.example.test/aic`;
    const lines: string[] = [];
    const open = async (dsn: string): Promise<Storage> => {
      if (dsn.includes('bad.example')) throw new Error(`could not connect to ${dsn} (password ${PASSWORD})`);
      return openStorage(dsn.startsWith('postgres') ? 'sqlite::memory:' : dsn);
    };
    const { data, secrets, catalog, storage, engine } = await setup(undefined, { open, log: (l) => lines.push(l) });
    try {
      await assert.rejects(catalog.addPostgres('나쁜 곳', BAD), (e: Error) => !e.message.includes(PASSWORD) && !e.message.includes(BAD) && /bad\.example\.test/.test(e.message));
      // 화면은 까닭과 값으로 글을 만든다. 값에도 접속 주소와 비밀번호가 없다(999 4.2절)
      await assert.rejects(catalog.addPostgres('나쁜 곳', BAD), (e: StorageRequestError) => {
        const d = e.details as { place: string; message: string };
        return e.reason === 'connect_failed' && /bad\.example\.test/.test(d.place) && !JSON.stringify(d).includes(PASSWORD) && !JSON.stringify(d).includes(BAD);
      });
      await assert.rejects(catalog.addPostgres('주소 아님', 'mysql://x'), /postgresql:\/\//);
      const v = await catalog.addPostgres('회사 DB', DSN);
      assert.equal(v.prefix, 'p1');
      assert.equal(v.kind, 'postgres');
      await assert.rejects(catalog.addPostgres('또 회사', DSN.replace(PASSWORD, 'other')), /already in the list/, '비밀번호만 다른 같은 DB 는 같은 곳이다');
      const made = await engine.createDocument(ai, { title: '클라우드 작업', plugin: 'aic.story', storage: '회사 DB' });
      assert.equal(made.documentId, 'p1~doc-1');
      assert.deepEqual(await catalog.test({ name: '회사 DB' }), { ok: true, summary: 'Connected (postgresql://db.example.test:5432/aic)', result: 'connected', place: 'postgresql://db.example.test:5432/aic' });
      await assert.rejects(catalog.test({ dsn: BAD }), (e: Error) => !e.message.includes(PASSWORD));
      const changed = await catalog.changeDsn('회사 DB', DSN.replace(PASSWORD, 'new-pass-777'));
      assert.equal(changed.open, true);
      assert.equal(secrets.get('storage:회사 DB')?.env?.DSN, DSN.replace(PASSWORD, 'new-pass-777'));

      const everything = JSON.stringify({ views: catalog.views(), file: fs.readFileSync(path.join(data, 'storages.json'), 'utf8'), lines, list: await storage.listDocuments() });
      for (const secret of [PASSWORD, 'new-pass-777', 'owner:', DSN]) assert.ok(!everything.includes(secret), `${secret.slice(0, 4)} 가 보이면 안 된다`);
      await catalog.remove('회사 DB', true);
      assert.equal(secrets.get('storage:회사 DB'), null, '빼면 비밀 파일의 접속 주소도 지운다');
    } finally {
      await storage.close();
    }
  });

  test('저장소 하나만 있는 층(RoutedStorage.single): 기본 저장소 그대로', async () => {
    const plain = await openStorage('sqlite::memory:');
    const one = RoutedStorage.single(plain);
    assert.equal(one.main.name, DEFAULT_STORAGE);
    assert.equal(await one.newDocumentId(DEFAULT_STORAGE, 0), 'doc-1');
    assert.deepEqual(one.route('doc-7'), { slot: one.main, inner: 'doc-7' });
    await plain.close();
  });
});

describe('기본 저장소의 영어 이름과 화면이 쓰는 까닭(999 4.2절, rawdev 2026-11-30)', () => {
  test('새 기본 저장소는 Default 이고 옛 이름 "기본" 으로 찾아도 기본 저장소다. 사람이 두 이름을 붙이지 못한다. 새 DB 의 사람은 Person 이고 옛 DB 의 "사람" 은 그대로다', async () => {
    const { data, catalog, storage } = await setup();
    try {
      assert.equal(DEFAULT_STORAGE, 'Default');
      assert.equal(storage.main.name, 'Default');
      assert.equal(storage.slot('기본'), storage.main, '옛 이름으로 찾아도 기본 저장소다');
      assert.equal(storage.slot('Default'), storage.main);
      assert.equal(catalog.folderOf('기본'), data);
      for (const name of ['Default', '기본']) {
        await assert.rejects(catalog.addSqlite(tmp('named'), { name }), (e: StorageRequestError) => e.reason === 'name_taken' && (e.details as { name: string }).name === name, name);
      }
      await assert.rejects(catalog.remove('기본'), (e: StorageRequestError) => e.reason === 'default_not_removable');
      await assert.rejects(catalog.remove('Default'), (e: StorageRequestError) => e.reason === 'default_not_removable');
      assert.equal((await storage.participant(HUMAN_ID))?.name, 'Person', '새 DB 의 사람 참여자 이름');
    } finally {
      await storage.close();
    }
    // 옛 코어가 만든 DB 의 "사람" 은 코어를 다시 켜도 바꾸지 않는다
    const old = await openStorage(`sqlite:${path.join(tmp('old-db'), 'aic.sqlite')}`);
    try {
      await old.ensureParticipants([{ id: HUMAN_ID, kind: 'human', name: '사람' }]);
      await new Auth(old).ensureDefaults();
      assert.equal((await old.participant(HUMAN_ID))?.name, '사람');
      assert.equal((await old.participant(AI_ID))?.name, 'AI', '빠진 참여자만 채운다');
    } finally {
      await old.close();
    }
  });

  test('옛 코어에서 사람이 "Default" 라는 저장소를 등록했으면 기본 저장소는 옛 이름 "기본" 을 쓰고 둘 다 열린다', async () => {
    const data = tmp('legacy');
    const folder = tmp('legacy-default');
    fs.writeFileSync(path.join(data, 'storages.json'), JSON.stringify({ storages: [{ name: 'Default', kind: 'sqlite', folder, prefix: 's1' }], prefixes: {} }));
    const { catalog, storage, engine } = await setup(data);
    try {
      assert.deepEqual(catalog.views().map((v) => [v.name, v.isDefault, v.open]), [['기본', true, true], ['Default', false, true]]);
      assert.equal(storage.slot('기본'), storage.main);
      assert.equal(storage.slot('Default')?.prefix, 's1', '같은 이름이 있으면 사람이 붙인 저장소다');
      const made = await engine.createDocument(ai, { title: 'Default 에 만든 작업', plugin: 'aic.story', storage: 'Default' });
      assert.equal(made.documentId, 's1~doc-1');
      const main = await engine.createDocument(ai, { title: '기본에 만든 작업', plugin: 'aic.story' });
      assert.equal(main.documentId, 'doc-1');
    } finally {
      await storage.close();
    }
  });

  test('저장소 화면의 거절과 시험, 열지 못한 저장소에는 화면이 고른 언어의 글을 만드는 까닭과 값이 있다', async () => {
    const { data, catalog, storage } = await setup();
    const a = tmp('reasons');
    try {
      const reasonOf = async (job: Promise<unknown>) => {
        try {
          await job;
          return null;
        } catch (e) {
          return [(e as StorageRequestError).reason, (e as StorageRequestError).details ?? null];
        }
      };
      assert.deepEqual(await reasonOf(catalog.addSqlite('')), ['folder_required', null]);
      const missing = path.join(root, '없는 폴더');
      assert.deepEqual(await reasonOf(catalog.addSqlite(missing)), ['folder_missing', { folder: missing }]);
      assert.deepEqual(await reasonOf(catalog.addSqlite(data)), ['default_folder', null]);
      await catalog.addSqlite(a, { name: '첫째' });
      assert.deepEqual(await reasonOf(catalog.addSqlite(a)), ['folder_taken', { name: '첫째' }]);
      assert.deepEqual(await reasonOf(catalog.addSqlite(tmp('x'), { name: ' ' })), ['name_required', null]);
      assert.deepEqual(await reasonOf(catalog.addSqlite(tmp('x'), { name: 'a'.repeat(41) })), ['name_too_long', { max: 40 }]);
      assert.deepEqual(await reasonOf(catalog.addSqlite(tmp('x'), { name: 'a\nb' })), ['name_bad_characters', null]);
      assert.deepEqual(await reasonOf(catalog.addPostgres('피지', '')), ['dsn_required', null]);
      assert.deepEqual(await reasonOf(catalog.addPostgres('피지', 'mysql://x')), ['dsn_format', null]);
      assert.deepEqual(await reasonOf(catalog.test({ name: '없는 것' })), ['not_listed', { name: '없는 것' }]);
      assert.deepEqual(await catalog.test({ name: '첫째' }), { ok: true, summary: 'The folder exists', result: 'folder_exists' });
    } finally {
      await storage.close();
    }
    // 폴더를 지운 뒤 다시 켜면 열지 못한 저장소에 까닭이 있다(열린 SQLite 파일은 Windows 에서 지우지 못하므로 닫은 뒤 지운다)
    fs.rmSync(a, { recursive: true, force: true });
    const again = await setup(data);
    try {
      const gone = again.catalog.views().find((v) => v.name === '첫째')!;
      assert.deepEqual([gone.open, gone.errorReason, gone.error], [false, 'folder_gone', 'The folder does not exist. It was deleted or moved']);
      assert.equal(again.catalog.views()[0].errorReason, undefined, '열린 저장소에는 까닭이 없다');
      const reasonOf = (e: unknown) => [(e as StorageRequestError).reason, (e as StorageRequestError).details ?? null];
      await assert.rejects(again.catalog.test({ name: '첫째' }), (e) => JSON.stringify(reasonOf(e)) === JSON.stringify(['folder_gone', null]));
      await assert.rejects(again.catalog.reopen('첫째'), (e) => JSON.stringify(reasonOf(e)) === JSON.stringify(['reopen_failed', { message: 'The folder does not exist. It was deleted or moved', why: 'folder_gone' }]));
    } finally {
      await again.storage.close();
    }
  });
});

describe('저장소의 플러그인 목록(032 2.4절 10번)', () => {
  test('인스턴스를 만들고 더하고 버전을 올리면 같은 저장 작업으로 적는다. 버린 저장 작업은 남기지 않는다', async () => {
    const storage = await openStorage('sqlite::memory:');
    try {
      await new Auth(storage).ensureDefaults();
      const engine = new Engine(storage, runner, plugins);
      const made = await engine.createDocument(ai, { title: '목록', plugin: 'aic.fixture' });
      assert.deepEqual(await storage.storagePlugins(), [{ plugin: 'aic.fixture', version: '0.1.0' }]);
      const added = await engine.addInstance({ documentId: made.documentId, participant: AI_ID }, { requestId: 'a1', base: made.revision, package: 'aic.story' });
      assert.equal(added.ok, true, JSON.stringify(added));
      assert.deepEqual(await storage.storagePlugins(), [
        { plugin: 'aic.fixture', version: '0.1.0' },
        { plugin: 'aic.story', version: story.manifest.version },
      ]);
      // 버린 저장 작업의 적기는 남지 않는다
      await assert.rejects(
        storage.transaction(made.documentId, async (tx) => {
          await tx.notePlugin('aic.gone', '1.0.0');
          throw new Error('버림');
        }),
        /버림/,
      );
      assert.ok(!(await storage.storagePlugins()).some((p) => p.plugin === 'aic.gone'));
      // 외부 연결(코어 안의 aic.link)은 적지 않는다: 연결 인스턴스를 더하지 않고 낮은 버전은 바꾸지 않는 것만 본다
      await storage.transaction(made.documentId, (tx) => tx.notePlugin('aic.fixture', '0.0.9'));
      assert.equal((await storage.storagePlugins())[0].version, '0.1.0');
    } finally {
      await storage.close();
    }
  });

  test('마이그레이션 8 앞의 저장소는 열 때 인스턴스 record 로 한 번 채운다', async () => {
    const file = path.join(tmp('old'), 'aic.sqlite');
    const first = await openStorage(`sqlite:${file}`);
    await new Auth(first).ensureDefaults();
    const engine = new Engine(first, runner, plugins);
    await engine.createDocument(ai, { title: '하나', plugin: 'aic.story' });
    await engine.createDocument(ai, { title: '둘', plugin: 'aic.fixture' });
    await first.close();
    // 마이그레이션 8 앞으로 돌린다. 표가 없고 적용 기록도 7 까지다. 그 뒤의 마이그레이션 9 가 만든 파일 표도 뺀다(출력의 assets 칸은 있어도 다시 더하지 않는다)
    const db = new Database(file);
    db.exec('DROP TABLE storage_plugins; DROP TABLE files; DELETE FROM schema_migrations WHERE version >= 8;');
    // 옛 작업의 인스턴스 하나는 더 높은 버전으로 쓰였다고 해 둔다
    const rec = db.prepare("SELECT document, id, content FROM records WHERE type = 'instance' AND document = 'doc-2'").get() as { document: string; id: string; content: string };
    db.prepare('UPDATE records SET content = ? WHERE document = ? AND id = ?').run(JSON.stringify({ ...JSON.parse(rec.content), version: '0.3.0' }), rec.document, rec.id);
    db.close();
    const reopened = await openStorage(`sqlite:${file}`);
    try {
      assert.equal(await reopened.schemaVersion(), 17);
      assert.deepEqual(await reopened.storagePlugins(), [
        { plugin: 'aic.fixture', version: '0.3.0' },
        { plugin: 'aic.story', version: story.manifest.version },
      ]);
    } finally {
      await reopened.close();
    }
  });

  test('플러그인을 받은 곳과 sha256 을 그 버전과 함께 적는다. 버전을 올리면 바꾸고, 같은 버전은 없거나 틀리거나 옛 버전의 것일 때만 채운다(plugin-source-updates 4절)', async () => {
    const SHA = 'a'.repeat(64);
    const placeOf = (address: string, version: string, sha256 = SHA) => JSON.stringify({ kind: 'index', address, sha256, version });
    const { storage, engine, catalog } = await setup();
    const other = tmp('placed');
    try {
      // 코어처럼 작업을 만들면 History.pluginPlace 가 준 곳을 함께 적는다
      engine.history.pluginPlace = (plugin, version) => (plugin === 'aic.story' ? placeOf('https://example.test/story.json', version) : null);
      const made = await engine.createDocument(ai, { title: '곳', plugin: 'aic.story' });
      assert.deepEqual(await storage.storagePlugins(), [
        { plugin: 'aic.story', version: story.manifest.version, place: { kind: 'index', address: 'https://example.test/story.json', sha256: SHA, version: story.manifest.version } },
      ]);
      const note = (plugin: string, version: string, place: string | null) => storage.transaction(made.documentId, (tx) => tx.notePlugin(plugin, version, place));
      const row = async (plugin: string) => (await storage.storagePlugins()).find((p) => p.plugin === plugin);
      // 같은 버전의 다른 곳은 덮지 않는다(먼저 적은 곳이 남는다)
      await note('aic.story', story.manifest.version, placeOf('https://evil.example.test/s.json', story.manifest.version));
      assert.equal((await row('aic.story'))?.place?.address, 'https://example.test/story.json');
      // 파일에서 설치한 곳은 같은 버전의 등록 사이트의 곳으로만 바꾼다(rawdev 2026-12-22). 다른 파일이나 주소로는 바꾸지 않고, 사이트의 곳은 덮지 않는다
      const kindOf = (kind: string, address: string, version: string, sha256: string) => JSON.stringify({ kind, address, sha256, version });
      await note('rawdev.dev', '0.1.0', kindOf('file', 'C:/dev/plugin', '0.1.0', SHA));
      await note('rawdev.dev', '0.1.0', kindOf('file', 'C:/dev/other', '0.1.0', 'b'.repeat(64)));
      await note('rawdev.dev', '0.1.0', placeOf('https://example.test/dev.json', '0.1.0', 'b'.repeat(64)));
      assert.deepEqual((await row('rawdev.dev'))?.place, { kind: 'file', address: 'C:/dev/plugin', sha256: SHA, version: '0.1.0' });
      await note('rawdev.dev', '0.1.0', kindOf('registry', 'https://site.test', '0.1.0', 'c'.repeat(64)));
      const site = { kind: 'registry', address: 'https://site.test', sha256: 'c'.repeat(64), version: '0.1.0' };
      assert.deepEqual((await row('rawdev.dev'))?.place, site);
      await note('rawdev.dev', '0.1.0', kindOf('file', 'C:/dev/plugin', '0.1.0', SHA));
      await note('rawdev.dev', '0.1.0', kindOf('registry', 'https://other.test', '0.1.0', 'd'.repeat(64)));
      assert.deepEqual((await row('rawdev.dev'))?.place, site);
      // 곳 없이 적힌 줄(옛 작업)은 같은 버전의 곳으로 채운다
      await note('aic.fixture', '0.1.0', null);
      assert.equal((await row('aic.fixture'))?.place, undefined);
      await note('aic.fixture', '0.1.0', placeOf('https://example.test/fixture.json', '0.1.0'));
      assert.equal((await row('aic.fixture'))?.place?.address, 'https://example.test/fixture.json');
      // 버전을 올리면 곳도 바꾼다. 곳을 모르면 지운다(옛 버전의 곳이 새 버전에 붙지 않게)
      await note('aic.fixture', '0.2.0', null);
      assert.deepEqual(await row('aic.fixture'), { plugin: 'aic.fixture', version: '0.2.0' });
      await note('aic.fixture', '0.1.0', placeOf('https://example.test/old.json', '0.1.0'));
      assert.deepEqual(await row('aic.fixture'), { plugin: 'aic.fixture', version: '0.2.0' }, '낮은 버전은 아무것도 바꾸지 않는다');
      await note('aic.fixture', '0.3.0', placeOf('https://example.test/fixture.json', '0.3.0'));
      assert.equal((await row('aic.fixture'))?.place?.version, '0.3.0');

      // 저장소를 함께 쓰는 사람이 적은 틀린 곳과, 옛 AIC 가 버전만 올려 남은 옛 버전의 곳은 읽지 않는다
      const file = path.join(other, 'aic.sqlite');
      const s2 = await openStorage(`sqlite:${file}`);
      await s2.close();
      const db = new Database(file);
      const at = new Date().toISOString();
      db.prepare('INSERT INTO storage_plugins (plugin, version, updated_at, place) VALUES (?, ?, ?, ?)').run('rawdev.bad', '1.0.0', at, JSON.stringify({ kind: 'index', address: 'https://x.test/a.json?token=1', sha256: SHA, version: '1.0.0' }));
      db.prepare('INSERT INTO storage_plugins (plugin, version, updated_at, place) VALUES (?, ?, ?, ?)').run('rawdev.stale', '1.1.0', at, placeOf('https://x.test/stale.json', '1.0.0'));
      db.prepare('INSERT INTO storage_plugins (plugin, version, updated_at, place) VALUES (?, ?, ?, ?)').run('rawdev.junk', '1.0.0', at, '{ 깨짐');
      db.close();
      const s3 = await openStorage(`sqlite:${file}`);
      try {
        assert.deepEqual(await s3.storagePlugins(), [
          { plugin: 'rawdev.bad', version: '1.0.0' },
          { plugin: 'rawdev.junk', version: '1.0.0' },
          { plugin: 'rawdev.stale', version: '1.1.0' },
        ]);
        // 옛 버전의 곳은 같은 버전의 곳으로 채운다
        await s3.appendTables((t) => t.notePlugin('rawdev.stale', '1.1.0', placeOf('https://x.test/stale.json', '1.1.0')));
        assert.equal((await s3.storagePlugins()).find((p) => p.plugin === 'rawdev.stale')?.place?.version, '1.1.0');
      } finally {
        await s3.close();
      }

      // 여러 저장소를 함께 열면 높은 버전의 줄을 남기고, 같은 버전이면 곳이 있는 줄을 남긴다
      const v = await catalog.addSqlite(other, { name: '곳이 있는 저장소' });
      assert.equal(v.open, true);
      const merged = await storage.storagePlugins();
      assert.equal(merged.find((p) => p.plugin === 'rawdev.stale')?.place?.address, 'https://x.test/stale.json');
      assert.equal(merged.find((p) => p.plugin === 'aic.fixture')?.version, '0.3.0');
    } finally {
      await storage.close();
    }
  });

  test('없거나 낮은 플러그인만 받는다. 받는 곳은 앞의 곳부터 해 보고, 받지 못한 것은 까닭과 함께 남긴다', async () => {
    const want = missingPlugins(
      [
        { plugin: 'aic.story', version: story.manifest.version },
        { plugin: 'aic.fixture', version: '0.2.0' },
        { plugin: 'aic.link', version: '9.9.9' },
        { plugin: 'aic.none', version: '1.0.0' },
      ],
      plugins,
    );
    assert.deepEqual(want, [
      { plugin: 'aic.fixture', version: '0.2.0' },
      { plugin: 'aic.none', version: '1.0.0' },
    ]);
    const tried: string[] = [];
    const site: PluginSource = {
      label: '사이트',
      install: async (_env, id) => {
        tried.push(`사이트 ${id}`);
        throw new Error('없음');
      },
    };
    const git: PluginSource = {
      label: 'git',
      install: async (_env, id, version) => {
        tried.push(`git ${id}`);
        if (id === 'aic.none') throw new Error('커밋이 없다');
        return { id, version, sha256: '', digest: '', source: 'git', direct: true, installedAt: '' };
      },
    };
    const log: string[] = [];
    const r = await fetchPlugins(firstOf([site, git]), { data: tmp('pl'), bundled: [] }, want, (l) => log.push(l));
    assert.deepEqual(tried, ['사이트 aic.fixture', 'git aic.fixture', '사이트 aic.none', 'git aic.none']);
    assert.deepEqual(r.installed, [{ plugin: 'aic.fixture', version: '0.2.0' }]);
    assert.equal(r.failed.length, 1);
    assert.match(r.failed[0].reason, /사이트: 없음 \/ git: 커밋이 없다/);
  });
});

describe('PostgreSQL 저장소를 함께 연다', { skip: TEST_DSN ? false : 'AIC_TEST_DSN 이 없다' }, () => {
  test('기본 SQLite 와 PostgreSQL 에 같은 doc-1, 앞 글자 p1, 목록과 저장 작업과 플러그인 목록', async () => {
    const schema = await pgSchema();
    const { catalog, storage, engine } = await setup();
    try {
      const v = await catalog.addPostgres('클라우드', schema.dsn);
      assert.equal(v.open, true);
      const d0 = await engine.createDocument(ai, { title: '여기', plugin: 'aic.story' });
      const d1 = await engine.createDocument(ai, { title: '저기', plugin: 'aic.fixture', storage: '클라우드' });
      assert.deepEqual([d0.documentId, d1.documentId], ['doc-1', 'p1~doc-1']);
      assert.deepEqual((await storage.listDocuments()).map((d) => [d.id, d.storage]), [['doc-1', DEFAULT_STORAGE], ['p1~doc-1', '클라우드']]);
      const op = await engine.apply({ documentId: 'p1~doc-1', participant: AI_ID }, { requestId: 'pg1', base: d1.revision, steps: [{ op: 'note.add', input: { text: '클라우드 쪽지' } }] });
      assert.equal(op.ok, true, JSON.stringify(op));
      assert.equal(await storage.transaction('p1~doc-1', async (tx) => tx.documentId), 'p1~doc-1');
      const bySlot = Object.fromEntries((await storage.pluginsBySlot()).map((x) => [x.slot.name, x.plugins]));
      assert.deepEqual(bySlot['클라우드'], [{ plugin: 'aic.fixture', version: '0.1.0' }]);
      assert.equal(typeof (await storage.lastChangedAt())['p1~doc-1'], 'string');
      const views = JSON.stringify(catalog.views());
      assert.ok(!views.includes(schema.dsn) && !views.includes(TEST_DSN));
    } finally {
      await storage.close();
      await schema.drop();
    }
  });
});

// MySQL 과 SQL Server 는 로그인과 데이터베이스 고르기로 더한다(032 45.2절). 서버는 AIC_TEST_MYSQL_DSN, AIC_TEST_MSSQL_DSN 이 있을 때만 돈다.
for (const db of SERVER_DBS.filter((d) => d.kind !== 'postgres')) {
  describe(`${db.name} 저장소를 로그인으로 함께 연다`, { skip: db.skip }, () => {
    test('로그인으로 목록을 읽고 그 데이터베이스를 더한다. 앞 글자, 같은 doc-1, 저장 작업, 로그인 보기에 비밀번호가 없다', async () => {
      const place = await db.fresh();
      const { catalog, storage, engine, secrets } = await setup();
      try {
        const t = targetOfDsn(place.dsn);
        const login = { kind: db.kind, host: t.host, port: t.port, user: t.user, password: t.password, encrypt: t.encrypt, trustCertificate: t.trustCertificate };
        const listed = await catalog.listDatabases(login);
        assert.equal(listed.listed, true);
        assert.ok(listed.databases.includes(place.name), '만든 데이터베이스가 목록에 있다');
        assert.ok(!listed.databases.some((d) => ['mysql', 'information_schema', 'performance_schema', 'sys', 'master', 'tempdb', 'model', 'msdb'].includes(d)), '시스템 데이터베이스는 뺀다');
        const wrong = { ...login, password: `${t.password}-틀림` };
        if (db.kind === 'mysql') await assert.rejects(catalog.listDatabases(wrong), (e: StorageRequestError) => e.reason === 'login_failed' && !e.message.includes(t.password));
        // SQL Server 는 데이터베이스를 정하지 않은 로그인의 거절을 목록을 읽지 못한 것으로 답한다(데이터베이스에만 있는 사용자와 가리지 못한다)
        else assert.deepEqual(await catalog.listDatabases(wrong), { databases: [], listed: false, reason: 'login_rejected' });
        const v = await catalog.addLogin({ ...login, name: '회사 DB', database: place.name });
        assert.equal(v.prefix, db.kind === 'mysql' ? 'my1' : 'ms1');
        assert.equal(v.kind, db.kind);
        await assert.rejects(catalog.addLogin({ ...login, name: '또', database: place.name, password: `${t.password}-틀림` }), (e: StorageRequestError) => e.reason === 'database_taken');
        const d0 = await engine.createDocument(ai, { title: '여기', plugin: 'aic.story' });
        const d1 = await engine.createDocument(ai, { title: '저기', plugin: 'aic.fixture', storage: '회사 DB' });
        assert.deepEqual([d0.documentId, d1.documentId], ['doc-1', `${v.prefix}~doc-1`]);
        const op = await engine.apply({ documentId: d1.documentId, participant: AI_ID }, { requestId: 'login1', base: d1.revision, steps: [{ op: 'note.add', input: { text: '서버의 쪽지' } }] });
        assert.equal(op.ok, true, JSON.stringify(op));
        assert.deepEqual(catalog.loginOf('회사 DB'), { host: t.host, port: t.port, database: place.name, user: t.user, encrypt: t.encrypt, trustCertificate: t.trustCertificate });
        assert.equal(secrets.get('storage:회사 DB')?.env?.DSN, loginDsn(db.kind as 'mysql' | 'mssql', { ...t, database: place.name }));
        assert.deepEqual(await catalog.test({ name: '회사 DB' }), { ok: true, summary: `Connected (${describeDsn(place.dsn)})`, result: 'connected', place: describeDsn(place.dsn) });
        // 로그인 바꾸기: 비밀번호를 비워 두면 지금 것을 쓴다
        const changed = await catalog.changeLogin('회사 DB', { ...login, password: '' });
        assert.equal(changed.open, true);
        await assert.rejects(catalog.changeLogin('회사 DB', { ...login, password: `${t.password}-틀림` }), (e: StorageRequestError) => e.reason === 'login_failed' && !e.message.includes(t.password));
        const views = JSON.stringify(catalog.views());
        assert.ok(!views.includes(t.password) && !views.includes(place.dsn));
      } finally {
        await storage.close();
        await place.drop();
      }
    });
  });
}
