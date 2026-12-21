// 다른 컴퓨터에서 이어 하기 묶음을 두 컴퓨터로 본다(draft_work_handoff.md). 컴퓨터마다 data 폴더와 코어가 따로이고, "서버 DB" 는 가짜 열기가 두 코어에
// 같은 SQLite 파일을 주는 PostgreSQL 주소다(비밀번호가 틀리면 드라이버처럼 login_failed 로 던진다). 실제 서버 DB 는 쓰지 않는다. 사람은 실제 호스트 API
// 와 aic 명령이 쓰는 함수로 쓴다. 본다: 내보내기의 수와 알림, 비밀 파일과 . 폴더와 링크 빼기, 묶음에 비밀번호가 없는 것, AI 키의 403, 비밀번호가 필요한
// 확인 단계와 틀린 비밀번호, 등록과 같은 작업 열기(revision 을 만들지 않음), 다시 가져올 때 다른 파일을 aic-replaced/ 로 옮기고 이 컴퓨터에만 있는 파일을
// 남기는 것, SQLite 작업의 새 사본, 휴지통의 작업 거절, 믿지 않는 묶음의 거절, 보통 가져오기의 거절.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AI_ID, Auth, Engine, HUMAN_ID, MemorySecretStore, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { WorkFolders } from '../../packages/core/src/files/folder.ts';
import { readZipEntry, writeZip } from '../../packages/core/src/store/bundle.ts';
import { DEFAULT_STORAGE } from '../../packages/core/src/store/routing.ts';
import { ServerOpenError } from '../../packages/core/src/store/server-db.ts';
import { isPostgresDsn, StorageCatalog } from '../../packages/core/src/store/storages.ts';
import { checkHandoffViaCore, exportHandoffViaCore, handoffExportLines, handoffImportLines, handoffPlanLines, importHandoffViaCore } from '../../packages/cli/src/transfer.ts';
import { runner, story } from '../conformance/helpers.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-handoff-'));
const plugins = new Map([[story.manifest.id, story]]);
// 주소에 넣으면 인코딩되는 글자를 넣는다
const PASSWORD = 'pw:Z9@한/q?#';
const HOST = 'db.example.test';
const DSN = `postgresql://writer:${encodeURIComponent(PASSWORD)}@db.example.test:5432/aic?sslmode=require&application_name=laptop-a`;
/** 두 코어가 함께 쓰는 "서버 DB". */
const SHARED = path.join(root, 'server-db', 'shared.sqlite');
fs.mkdirSync(path.dirname(SHARED));
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** 가짜 열기. PostgreSQL 주소면 비밀번호를 보고 함께 쓰는 SQLite 파일을 연다. 틀리면 드라이버처럼 주소와 비밀번호를 글에 담아 던진다. */
async function open(dsn: string): Promise<Storage> {
  if (!isPostgresDsn(dsn)) return openStorage(dsn);
  const u = new URL(dsn);
  if (u.hostname !== HOST) throw new Error(`connect ECONNREFUSED ${u.hostname}`);
  if (decodeURIComponent(u.password) !== PASSWORD) throw new ServerOpenError(`password authentication failed for user "${u.username}" (${dsn})`, 'login_failed');
  return openStorage(`sqlite:${SHARED}`);
}

interface Computer {
  data: string;
  secrets: MemorySecretStore;
  catalog: StorageCatalog;
  server: CoreServer;
  human: string;
  ai: string;
}

async function computer(name: string, id: string): Promise<Computer> {
  const data = path.join(root, name, 'data');
  fs.mkdirSync(data, { recursive: true });
  const secrets = new MemorySecretStore();
  const catalog = await StorageCatalog.openAll({ data, defaultDsn: `sqlite:${path.join(data, 'aic.sqlite')}`, secrets, open, log: () => undefined, probe: { env: {}, home: path.join(root, name), platform: process.platform, readFile: () => null } });
  const storage = catalog.routed;
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  const ai = await auth.issue(AI_ID);
  const human = await auth.issue(HUMAN_ID);
  const engine = new Engine(storage, runner, plugins);
  engine.newDocumentId = (attempt, storageName) => storage.newDocumentId(storageName ?? DEFAULT_STORAGE, attempt);
  engine.workFolders = new WorkFolders(engine, { data, computer: id.repeat(8), settleMs: 100, settleMaxMs: 800 });
  const server = await startCoreServer({ engine, auth, plugins, port: 0, storages: catalog });
  return { data, secrets, catalog, server, human, ai };
}

let a: Computer;
let b: Computer;

before(async () => {
  a = await computer('computer-a', 'aaaa');
  b = await computer('computer-b', 'bbbb');
});

after(async () => {
  for (const c of [a, b]) {
    await c?.server.close();
    await c?.catalog.routed.close();
  }
  fs.rmSync(root, { recursive: true, force: true });
});

const api = async (c: Computer, p: string, body?: unknown, key = c.human) => {
  const res = await fetch(`${c.server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const upload = async (c: Computer, file: string, key = c.human) => {
  const res = await fetch(`${c.server.url}/api/handoff/upload`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/octet-stream' }, body: await fs.openAsBlob(file) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const write = (folder: string, files: Record<string, string | Buffer>) => {
  for (const [rel, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
    fs.writeFileSync(path.join(folder, rel), data);
  }
};
/** 폴더의 파일(표시 파일과 aic-replaced/ 포함)을 상대 경로와 sha256 으로. */
const tree = (folder: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (dir: string, rel: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.isFile()) out[r] = sha(fs.readFileSync(path.join(dir, e.name)));
    }
  };
  walk(folder, '');
  return out;
};

describe('서버 DB 의 작업', () => {
  let doc: string;
  let folderA: string;
  let bundle: string;
  const clip = randomBytes(300_000);

  test('컴퓨터 A: 서버 DB 를 등록하고 작업을 만들어 작업 폴더를 정한 뒤 묶음으로 내보낸다. 비밀 파일과 . 폴더와 링크는 빼고 수를 알린다', async () => {
    const added = await api(a, '/api/storages', { kind: 'postgres', name: 'shared', dsn: DSN });
    assert.equal(added.body.ok, true, JSON.stringify(added.body));
    const made = await api(a, '/api/documents', { title: '영상 작업', plugin: story.manifest.id, storage: 'shared' });
    doc = made.body.documentId;
    assert.equal(doc, 'p1~doc-1', JSON.stringify(made.body));
    folderA = path.join(root, 'computer-a', 'film');
    write(folderA, { 'clip.mp4': clip, 'scenes/첫 장면.txt': '첫 장면', '.env': 'TOKEN=a-secret-token', 'secrets.json': '{"k":"v"}', '.git/config': '[core]' });
    const outside = path.join(root, 'computer-a', 'outside');
    write(outside, { 'private.txt': 'outside the folder' });
    let links = 0;
    try {
      fs.symlinkSync(outside, path.join(folderA, 'outside-link'), 'junction');
      links = 1;
    } catch {
      // 정션을 만들 수 없는 곳
    }
    const set = await api(a, `/api/documents/${encodeURIComponent(doc)}/folder`, { path: folderA });
    assert.equal(set.body.ok, true, JSON.stringify(set.body));

    bundle = path.join(root, 'computer-a', 'aic-영상 작업-handoff.zip');
    // AI 키는 내보내지 못한다(화면과 명령 모두)
    assert.equal((await api(a, `/api/documents/${encodeURIComponent(doc)}/handoff`, { out: bundle }, a.ai)).status, 403);
    assert.equal((await fetch(`${a.server.url}/api/documents/${encodeURIComponent(doc)}/export?handoff=1`, { headers: { authorization: `Bearer ${a.ai}` } })).status, 403);
    assert.equal(fs.existsSync(bundle), false);

    const r = await exportHandoffViaCore(a.server.url, a.human, doc, bundle);
    assert.deepEqual([r.files, r.skipped.secret, r.skipped.hiddenFolders, r.skipped.links, r.sqlite, r.folder], [3, 2, 1, links, false, true]);
    assert.deepEqual(r.storage, { kind: 'postgres', name: 'shared', host: HOST, port: 5432, database: 'aic', user: 'writer' });
    const lines = handoffExportLines(r).join('\n');
    assert.match(lines, /the host and user name of the database \(writer@db\.example\.test:5432\/aic\), but no password/);
    assert.match(lines, /2 file\(s\) that may hold keys or passwords, 1 folder\(s\) whose name starts with a dot/);
    // 묶음 어디에도 비밀번호, 비밀 파일의 내용, 이 컴퓨터의 경로가 없다
    const raw = fs.readFileSync(bundle);
    for (const bad of [PASSWORD, encodeURIComponent(PASSWORD), 'a-secret-token', 'laptop-a', 'outside the folder', root]) assert.equal(raw.includes(Buffer.from(bad)), false, bad);
    const list = JSON.parse((await readZipEntry(bundle, 'handoff.json')).toString('utf8'));
    assert.deepEqual(list.storage, { kind: 'postgres', name: 'shared', prefix: 'p1', host: HOST, port: 5432, database: 'aic', user: 'writer', schema: null, params: { sslmode: 'require' } });
    assert.deepEqual(list.work, { id: 'doc-1', title: '영상 작업' });
    assert.equal(list.sqlite, null);

    // 화면의 내려받기는 같은 묶음을 흘려 보내고 수와 저장소를 머리글로 알린다
    const res = await fetch(`${a.server.url}/api/documents/${encodeURIComponent(doc)}/export?handoff=1`, { headers: { authorization: `Bearer ${a.human}` } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/zip');
    assert.match(res.headers.get('content-disposition') ?? '', /-handoff-\d{8}\.zip/);
    assert.equal(res.headers.get('x-aic-handoff-files'), '3');
    assert.equal(res.headers.get('x-aic-handoff-secret'), '2');
    assert.deepEqual(JSON.parse(decodeURIComponent(res.headers.get('x-aic-handoff-storage') ?? '')), r.storage);
    const downloaded = Buffer.from(await res.arrayBuffer());
    assert.ok(downloaded.includes(Buffer.from('handoff.json')));
    // 응답을 다 보낸 뒤 지우므로 조금 기다린다
    for (let i = 0; i < 50 && fs.readdirSync(path.join(a.data, 'handoff-tmp')).length; i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(fs.readdirSync(path.join(a.data, 'handoff-tmp')), [], '보낸 뒤 임시 파일을 지운다');
  });

  test('컴퓨터 B: 비밀번호가 필요한 확인 단계, 틀린 비밀번호, 비밀번호 없는 가져오기의 거절. AI 키는 올리지도 확인하지도 못한다', async () => {
    assert.equal((await upload(b, bundle, b.ai)).status, 403);
    assert.equal((await api(b, '/api/handoff/check', { file: bundle }, b.ai)).status, 403);
    const up = await upload(b, bundle);
    assert.equal(up.body.ok, true, JSON.stringify(up.body));
    const token = up.body.token as string;
    const plan = (await api(b, '/api/handoff/check', { token })).body;
    assert.equal(plan.ok, true, JSON.stringify(plan));
    assert.deepEqual(
      [plan.plan.storage.needsPassword, plan.plan.storage.registered, plan.plan.storage.host, plan.plan.storage.user, plan.plan.ready, plan.plan.work.local],
      [true, null, HOST, 'writer', false, null],
    );
    assert.equal(plan.plan.folder.path, path.join(b.data, 'works', 'p1~doc-1'), '기본은 data 폴더의 works/ 아래 그 작업의 폴더다');
    assert.deepEqual(plan.plan.folder.counts, { new: 2, same: 0, different: 0 }, '표시 파일은 견주지 않는다');
    assert.match(handoffPlanLines(plan.plan).join('\n'), /It is not registered on this computer\. Its password is needed/);
    const wrong = (await api(b, '/api/handoff/check', { token, password: 'not-it' })).body;
    assert.deepEqual([wrong.ok, wrong.reason], [false, 'login_failed']);
    assert.ok(!JSON.stringify(wrong).includes('not-it'), '틀린 비밀번호도 글에 없다');
    const none = (await api(b, '/api/handoff/import', { token, folder: path.join(root, 'computer-b', 'film') })).body;
    assert.deepEqual([none.ok, none.reason], [false, 'handoff_password_needed']);
    assert.equal(fs.existsSync(path.join(root, 'computer-b', 'film')), false, '거절하면 폴더를 만들지 않는다');
    assert.deepEqual(b.catalog.views().map((v) => v.name), [DEFAULT_STORAGE]);
    await api(b, '/api/handoff/cancel', { token });
    assert.deepEqual(fs.readdirSync(path.join(b.data, 'handoff-uploads')), []);
  });

  test('컴퓨터 B: 비밀번호를 넣으면 열어 본 뒤 등록하고, 같은 작업을 열어 폴더를 정한다. revision 을 만들지 않고 접속 주소는 비밀 파일에만 있다', async () => {
    const folderB = path.join(root, 'computer-b', 'film');
    const shared = await openStorage(`sqlite:${SHARED}`);
    const revisionsBefore = await shared.transaction('doc-1', async (tx) => (await tx.allRevisions()).length);
    const checked = await checkHandoffViaCore(b.server.url, b.human, bundle, { folder: folderB, password: PASSWORD });
    assert.deepEqual([checked.storage.passwordChecked, checked.ready, checked.folder.exists], [true, true, false]);
    assert.deepEqual(b.catalog.views().map((v) => v.name), [DEFAULT_STORAGE], '확인 단계는 등록하지 않는다');
    const done = await importHandoffViaCore(b.server.url, b.human, bundle, { folder: folderB, password: PASSWORD });
    assert.deepEqual(done.work, { id: 'p1~doc-1', title: '영상 작업' });
    assert.deepEqual(done.storage, { name: 'shared', registered: true, newCopy: false });
    assert.match(handoffImportLines(done).join('\n'), /Registered the database as storage "shared"/);
    // 파일은 A 의 것과 같고, 비밀 파일과 . 폴더와 링크는 없으며, 표시 파일은 B 의 코어가 썼다
    const got = tree(folderB);
    assert.deepEqual(Object.keys(got).sort(), ['.aic-work.json', 'clip.mp4', 'scenes/첫 장면.txt']);
    assert.equal(got['clip.mp4'], sha(clip));
    assert.equal(JSON.parse(fs.readFileSync(path.join(folderB, '.aic-work.json'), 'utf8')).work, 'p1~doc-1');
    const view = await api(b, `/api/documents/${encodeURIComponent('p1~doc-1')}/folder`);
    assert.equal(view.body.folder, fs.realpathSync(folderB));
    // 등록: 이름과 앞 글자는 storages.json 에, 접속 주소(비밀번호 포함)는 비밀 파일에만
    const list = fs.readFileSync(path.join(b.data, 'storages.json'), 'utf8');
    assert.ok(!list.includes(PASSWORD) && !list.includes(encodeURIComponent(PASSWORD)) && !list.includes(HOST));
    const saved = b.secrets.get('storage:shared')?.env?.DSN ?? '';
    assert.equal(decodeURIComponent(new URL(saved).password), PASSWORD);
    assert.equal(new URL(saved).searchParams.get('application_name'), null, '받은 묶음에 없던 칸은 넣지 않는다');
    // 서버 DB 에는 revision 이 늘지 않고, 두 컴퓨터의 폴더 줄이 따로 있다
    assert.equal(await shared.transaction('doc-1', async (tx) => (await tx.allRevisions()).length), revisionsBefore);
    const computers = await shared.transaction('doc-1', async (tx) => [(await tx.workFolder('aaaa'.repeat(8)))?.path, (await tx.workFolder('bbbb'.repeat(8)))?.path]);
    await shared.close();
    assert.deepEqual(computers, [fs.realpathSync(folderA), fs.realpathSync(folderB)]);
  });

  test('다시 가져오면 기본 폴더가 이 컴퓨터의 그 작업 폴더이고, 다른 파일은 묶음의 것으로 바꾸며 원래 것은 aic-replaced/ 로 옮기고 이 컴퓨터에만 있는 파일은 남긴다', async () => {
    const folderB = fs.realpathSync(path.join(root, 'computer-b', 'film'));
    // A 에서 영상을 고치고 새 파일을 더해 다시 내보낸다. B 에서는 장면 글을 고치고 B 에만 있는 파일을 둔다
    const clip2 = randomBytes(310_000);
    write(folderA, { 'clip.mp4': clip2, 'music/theme.mp3': 'theme' });
    write(folderB, { 'scenes/첫 장면.txt': 'B 에서 고친 글', 'only-b.txt': 'B 에만' });
    const second = path.join(root, 'computer-a', 'second.zip');
    await exportHandoffViaCore(a.server.url, a.human, doc, second);
    const plan = await checkHandoffViaCore(b.server.url, b.human, second);
    assert.deepEqual([plan.storage.registered, plan.storage.needsPassword, plan.folder.path, plan.folder.current], ['shared', false, folderB, true]);
    assert.deepEqual(plan.folder.counts, { new: 1, same: 0, different: 2 });
    const done = await importHandoffViaCore(b.server.url, b.human, second, { folder: plan.folder.path });
    assert.deepEqual([done.storage.registered, done.folder.placed, done.folder.replaced], [false, 3, 2]);
    const stamp = done.folder.replacedTo!;
    assert.match(stamp, /^aic-replaced\/\d{8}-\d{6}$/);
    const got = tree(folderB);
    assert.equal(got['clip.mp4'], sha(clip2));
    assert.equal(got['scenes/첫 장면.txt'], sha('첫 장면'));
    assert.equal(got['music/theme.mp3'], sha('theme'));
    assert.equal(got['only-b.txt'], sha('B 에만'), '이 컴퓨터에만 있는 파일은 남는다');
    assert.equal(got[`${stamp}/clip.mp4`], sha(clip));
    assert.equal(got[`${stamp}/scenes/첫 장면.txt`], sha('B 에서 고친 글'));
    // aic-replaced/ 는 다음 묶음에 들지 않는다
    const back = path.join(root, 'computer-b', 'back.zip');
    const r = await exportHandoffViaCore(b.server.url, b.human, 'p1~doc-1', back);
    const names = JSON.parse((await readZipEntry(back, 'handoff.json')).toString('utf8')).files.map((f: { path: string }) => f.path);
    assert.deepEqual(names, ['.aic-work.json', 'clip.mp4', 'music/theme.mp3', 'only-b.txt', 'scenes/첫 장면.txt']);
    assert.equal(r.files, 5);
  });

  test('다른 작업의 폴더나 data 폴더 안으로는 풀지 않는다', async () => {
    const other = await api(b, '/api/documents', { title: '다른 작업', plugin: story.manifest.id });
    const otherFolder = path.join(root, 'computer-b', 'other');
    assert.equal((await api(b, `/api/documents/${other.body.documentId}/folder`, { path: otherFolder })).body.ok, true);
    const plan = await checkHandoffViaCore(b.server.url, b.human, bundle, { folder: otherFolder });
    assert.equal(plan.ready, false);
    assert.equal(plan.folder.problem?.reason, 'folder_nested');
    const inData = await checkHandoffViaCore(b.server.url, b.human, bundle, { folder: path.join(b.data, 'inside') });
    assert.equal(inData.folder.problem?.reason, 'folder_in_data');
    await assert.rejects(importHandoffViaCore(b.server.url, b.human, bundle, { folder: otherFolder }), /work folder of another work/);
  });

  test('작업이 휴지통에 있으면 확인 단계부터 거절한다', async () => {
    const trashed = await api(a, `/api/documents/${encodeURIComponent(doc)}/trash`, { confirm: true });
    assert.equal(trashed.body.ok, true, JSON.stringify(trashed.body));
    const refused = (await api(b, '/api/handoff/check', { file: bundle })).body;
    assert.deepEqual([refused.ok, refused.reason], [false, 'handoff_work_trashed']);
    assert.equal((await api(a, `/api/documents/${encodeURIComponent(doc)}/trash/restore`, {})).body.ok, true);
  });
});

describe('SQLite 저장소의 작업', () => {
  test('작업 파일이 함께 들고, 받는 컴퓨터의 기본 저장소에 새 사본으로 들어가 고른 폴더를 그 작업의 폴더로 정한다', async () => {
    const made = await api(a, '/api/documents', { title: '로컬 작업', plugin: story.manifest.id });
    const local = made.body.documentId as string;
    const folder = path.join(root, 'computer-a', 'local-work');
    write(folder, { 'notes.md': '# 메모', 'id_rsa': 'private key' });
    assert.equal((await api(a, `/api/documents/${local}/folder`, { path: folder })).body.ok, true);
    const file = path.join(root, 'computer-a', 'local.zip');
    const r = await exportHandoffViaCore(a.server.url, a.human, local, file);
    assert.deepEqual([r.sqlite, r.files, r.skipped.secret], [true, 2, 1]);
    assert.match(handoffExportLines(r).join('\n'), /a copy of the work \(work\.sqlite\) is in the bundle/);
    // 보통 가져오기는 이 묶음을 거절한다(작업 폴더가 따라오지 않는다)
    const res = await fetch(`${b.server.url}/api/storages/${DEFAULT_STORAGE}/import?check=1`, { method: 'POST', headers: { authorization: `Bearer ${b.human}`, 'content-type': 'application/octet-stream' }, body: await fs.openAsBlob(file) });
    const plain = (await res.json()) as Record<string, unknown>;
    assert.deepEqual([plain.ok, plain.reason], [false, 'handoff_bundle']);

    const plan = await checkHandoffViaCore(b.server.url, b.human, file);
    assert.deepEqual([plan.storage.newCopy, plan.storage.needsPassword, plan.ready], [true, false, true]);
    assert.equal(plan.folder.path, path.join(b.data, 'works', '로컬 작업'));
    const before = (await api(b, '/api/documents')).body as unknown as Array<{ id: string }>;
    const done = await importHandoffViaCore(b.server.url, b.human, file, { folder: plan.folder.path });
    assert.equal(done.storage.newCopy, true);
    const afterDocs = (await api(b, '/api/documents')).body as unknown as Array<{ id: string; title: string }>;
    assert.equal(afterDocs.length, before.length + 1);
    assert.ok(afterDocs.some((d) => d.id === done.work.id && d.title === '로컬 작업'));
    assert.deepEqual(Object.keys(tree(plan.folder.path)).sort(), ['.aic-work.json', 'notes.md']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(plan.folder.path, '.aic-work.json'), 'utf8')).work, done.work.id);
    // 같은 폴더에 또 가져오면 새 사본은 다른 작업이므로 그 폴더를 쓰지 못한다
    const again = await checkHandoffViaCore(b.server.url, b.human, file, { folder: plan.folder.path });
    assert.ok(['folder_nested', 'folder_other_work'].includes(again.folder.problem?.reason ?? ''), JSON.stringify(again.folder));
  });
});

describe('믿지 않는 묶음', () => {
  test('목록에 없는 항목이 든 묶음은 화면에서 올려도 확인 단계에서 거절하고 아무것도 쓰지 않는다', async () => {
    const good = JSON.parse((await readZipEntry(path.join(root, 'computer-a', 'local.zip'), 'handoff.json')).toString('utf8'));
    const forged = path.join(root, 'forged.zip');
    await writeZip(
      forged,
      [
        { name: 'work.sqlite', data: await readZipEntry(path.join(root, 'computer-a', 'local.zip'), 'work.sqlite') },
        { name: 'folder/notes.md', data: Buffer.from('# 메모') },
        { name: 'folder/run.bat', data: Buffer.from('echo hi') },
        { name: 'handoff.json', data: Buffer.from(JSON.stringify(good)) },
      ],
      new Date(),
    );
    const up = await upload(b, forged);
    const refused = (await api(b, '/api/handoff/check', { token: up.body.token })).body;
    assert.deepEqual([refused.ok, refused.reason], [false, 'handoff_damaged']);
    assert.match(refused.summary, /folder\/run\.bat, which its list does not have/);
    await api(b, '/api/handoff/cancel', { token: up.body.token });
    // 토큰은 코어가 정한 모양만 받는다
    assert.equal((await api(b, '/api/handoff/check', { token: '../keys' })).body.ok, false);
  });
});
