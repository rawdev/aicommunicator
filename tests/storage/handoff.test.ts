// 다른 컴퓨터에서 이어 하기 묶음(store/handoff.ts, draft_work_handoff.md). 서버 없이 본다: 저장소 정보에 비밀번호와 모르는 칸이 들지 않는 것, 같은 곳의
// 키가 등록할 때의 키와 같은 것, 작업 폴더를 훑을 때 비밀 파일과 . 으로 시작하는 폴더와 링크와 aic-replaced/ 를 빼는 것, 묶음의 목록(handoff.json)을
// 믿지 않고 목록에 없는 항목, 없는 항목, 크기와 sha256 이 다른 항목, 위험한 경로를 거절하는 것, 받는 폴더와 견주어 다른 파일을 aic-replaced/ 로 옮기고
// 이 컴퓨터에만 있는 파일을 남기는 것. 모두 SQLite 로 돈다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TransferError } from '../../packages/core/src/index.ts';
import { readZipEntry, writeZip, type ZipInput } from '../../packages/core/src/store/bundle.ts';
import {
  checkManifest,
  compareFolder,
  descriptorDsn,
  exportHandoff,
  HANDOFF_JSON,
  handoffGuide,
  isHandoffBundle,
  placeFiles,
  readHandoff,
  replacedStamp,
  serverDescriptor,
  stageFiles,
  walkWorkFolder,
  type HandoffManifest,
} from '../../packages/core/src/store/handoff.ts';
import { loginDsn } from '../../packages/core/src/store/server-db.ts';
import { serverStorageKey } from '../../packages/core/src/store/storages.ts';
import { world, type World } from '../conformance/helpers.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-handoff-unit-'));
let n = 0;
const fresh = (name: string) => {
  const d = path.join(root, `${(n += 1)}-${name}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const NOW = new Date('2026-12-21T09:30:05.000Z');
const PASSWORD = 'pw:Z9@한/q?#&password=x';

after(() => fs.rmSync(root, { recursive: true, force: true }));

describe('저장소 정보', () => {
  test('PostgreSQL: 비밀번호, password= 칸, 이 컴퓨터의 경로 칸, 모르는 칸은 넣지 않고 정한 연결 설정만 넣는다', () => {
    const dsn = `postgresql://Writer%40corp:${encodeURIComponent(PASSWORD)}@DB.Example.test:6543/aic%20db?sslmode=require&password=${encodeURIComponent(PASSWORD)}&sslkey=C%3A%5Ckeys%5Cme.key&application_name=laptop-of-me&schema=work_1&connect_timeout=10`;
    const d = serverDescriptor('postgres', dsn, 'shared', 'p1');
    assert.deepEqual(d, {
      kind: 'postgres',
      name: 'shared',
      prefix: 'p1',
      host: 'DB.Example.test',
      port: 6543,
      database: 'aic db',
      user: 'Writer@corp',
      schema: 'work_1',
      params: { sslmode: 'require', connect_timeout: '10' },
    });
    const text = JSON.stringify(d);
    for (const secret of [PASSWORD, encodeURIComponent(PASSWORD), 'password', 'sslkey', 'laptop-of-me', 'keys']) assert.ok(!text.includes(secret), secret);
    // 비밀번호 없이 만든 주소와 비밀번호를 넣어 만든 주소의 키가 원래 주소의 키(등록할 때의 키)와 같다
    const key = serverStorageKey('postgres', dsn);
    assert.equal(serverStorageKey('postgres', descriptorDsn(d, '')), key);
    assert.equal(serverStorageKey('postgres', descriptorDsn(d, 'other')), key);
    assert.ok(!descriptorDsn(d, '').includes(':@'), '비밀번호가 없으면 : 도 없다');
    assert.match(descriptorDsn(d, 'p@ss/w'), /^postgresql:\/\/Writer%40corp:p%40ss%2Fw@DB\.Example\.test:6543\/aic%20db\?/);
  });

  test('PostgreSQL: 포트를 빼거나 postgres:// 로 쓰거나 IPv6 주소여도 같은 곳의 키가 같고, 다른 schema 나 사용자는 다르다', () => {
    const cases = ['postgres://u:x@host.test/db', 'postgresql://u@host.test:5432/db', 'postgresql://u@[::1]:5433/db?schema=s', 'postgresql://u@HOST.test/db?sslmode=disable'];
    for (const dsn of cases) {
      const d = serverDescriptor('postgres', dsn, 'x', 'p1');
      assert.equal(serverStorageKey('postgres', descriptorDsn(d, '')), serverStorageKey('postgres', dsn), dsn);
    }
    const base = serverStorageKey('postgres', 'postgresql://u@host.test/db');
    assert.notEqual(serverStorageKey('postgres', 'postgresql://u@host.test/db?schema=other'), base);
    assert.notEqual(serverStorageKey('postgres', 'postgresql://v@host.test/db'), base);
  });

  test('MySQL 과 SQL Server: 호스트, 포트, 데이터베이스, 사용자, 암호화 설정만 넣고 같은 곳의 키가 같다', () => {
    for (const kind of ['mysql', 'mssql'] as const) {
      const dsn = loginDsn(kind, { host: 'sql.example.test', port: kind === 'mysql' ? 3307 : 1433, user: 'writer', password: PASSWORD, database: 'aic', encrypt: true, trustCertificate: true });
      const d = serverDescriptor(kind, dsn, 'm', 'my1');
      assert.deepEqual(d, { kind, name: 'm', prefix: 'my1', host: 'sql.example.test', port: kind === 'mysql' ? 3307 : 1433, database: 'aic', user: 'writer', encrypt: true, trustServerCertificate: true });
      assert.ok(!JSON.stringify(d).includes(PASSWORD));
      assert.equal(serverStorageKey(kind, descriptorDsn(d, '')), serverStorageKey(kind, dsn));
      assert.equal(serverStorageKey(kind, descriptorDsn(d, PASSWORD)), serverStorageKey(kind, dsn));
    }
  });
});

describe('작업 폴더 훑기', () => {
  test('비밀 파일, . 으로 시작하는 폴더, 링크와 정션, 맨 위의 aic-replaced/, 쓰는 도중의 임시 파일은 빼고 표시 파일은 넣는다', async () => {
    const folder = fresh('walk');
    const outside = fresh('outside');
    fs.writeFileSync(path.join(outside, 'secret-outside.txt'), 'outside');
    const files: Record<string, string> = {
      'clip.mp4': 'mp4',
      'scenes/1.txt': '첫 장면',
      '.aic-work.json': '{"format":1,"storage":"Default","work":"doc-1","name":"x"}',
      '.env': 'TOKEN=1',
      'secrets.json': '{}',
      'keys/id_rsa': 'key',
      'cert.pem': 'pem',
      '.git/config': '[core]',
      'aic-replaced/20261220-101010/clip.mp4': 'old',
      'scenes/aic-replaced/kept.txt': '맨 위만 뺀다',
      'scenes/.clip.mp4.0123456789ab.part': 'half',
      'CON.txt': 'windows reserved',
    };
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
      fs.writeFileSync(path.join(folder, rel), text);
    }
    let links = 0;
    try {
      fs.symlinkSync(outside, path.join(folder, 'outside-link'), 'junction');
      links += 1;
    } catch {
      // 정션이나 링크를 만들 수 없는 곳
    }
    try {
      fs.symlinkSync(path.join(outside, 'secret-outside.txt'), path.join(folder, 'file-link.txt'), 'file');
      links += 1;
    } catch {
      // Windows 에서 개발자 모드가 아니면 파일 링크를 만들지 못한다
    }
    const walk = await walkWorkFolder(folder);
    assert.deepEqual(walk.files.map((f) => f.rel), ['.aic-work.json', 'clip.mp4', 'scenes/1.txt', 'scenes/aic-replaced/kept.txt']);
    assert.deepEqual(walk.skipped, { secret: 4, hiddenFolders: 1, links, names: 1 });
  });
});

describe('묶음 만들기와 읽기', () => {
  let w: World;
  let folder: string;
  let bundle: string;
  let manifest: HandoffManifest;
  before(async () => {
    w = await world(`sqlite:${path.join(fresh('src'), 'aic.sqlite')}`);
    folder = fresh('work');
    fs.mkdirSync(path.join(folder, 'scenes'));
    fs.writeFileSync(path.join(folder, 'clip.mp4'), randomBytes(50_000));
    fs.writeFileSync(path.join(folder, 'scenes', '첫 장면.txt'), '첫 장면의 글');
    fs.writeFileSync(path.join(folder, '.env'), 'TOKEN=secret-token-value');
    fs.writeFileSync(path.join(folder, '.aic-work.json'), JSON.stringify({ format: 1, storage: 'Default', work: w.documentId, name: '시험' }));
    bundle = path.join(fresh('out'), 'aic-시험-handoff-20261221.zip');
    const r = await exportHandoff(w.storage, w.documentId, bundle, { storage: { kind: 'sqlite', name: 'Default', prefix: '' }, folder, now: NOW, tmpDir: fresh('tmp') });
    assert.deepEqual([r.files, r.skipped.secret, r.sqlite], [3, 1, true]);
    manifest = await readHandoff(bundle);
  });
  after(async () => {
    await w?.storage.close();
  });

  test('목록에 작업, 저장소, 파일마다 크기와 sha256 이 있고 handoff.json 은 마지막 항목이며, 안내 파일과 목록에 이 컴퓨터의 경로와 비밀이 없다', async () => {
    assert.equal(await isHandoffBundle(bundle), true);
    assert.deepEqual(manifest.work, { id: w.documentId, title: '시험' });
    assert.equal(manifest.exportedOn, '2026-12-21');
    assert.deepEqual(manifest.files.map((f) => f.path), ['.aic-work.json', 'clip.mp4', 'scenes/첫 장면.txt']);
    assert.equal(manifest.files[1].sha256, sha(fs.readFileSync(path.join(folder, 'clip.mp4'))));
    assert.equal(manifest.sqlite?.size, (await readZipEntry(bundle, 'work.sqlite')).length);
    const raw = fs.readFileSync(bundle);
    // 중앙 디렉터리의 마지막 이름이 handoff.json 이다
    assert.equal(raw.lastIndexOf(Buffer.from(HANDOFF_JSON)) > raw.lastIndexOf(Buffer.from('folder/scenes/')), true);
    const guide = (await readZipEntry(bundle, 'README.txt')).toString('utf8');
    const list = (await readZipEntry(bundle, HANDOFF_JSON)).toString('utf8');
    for (const text of [guide, list]) {
      for (const bad of [root, folder, os.hostname(), os.userInfo().username, 'secret-token-value']) assert.ok(!text.includes(bad), `${bad} 가 들어 있다`);
    }
    assert.match(guide, /^AIC work to continue on another computer: "시험"/);
    assert.match(guide, /다른 컴퓨터에서 이어 할 AIC 작업: "시험"/);
  });

  test('서버 DB 의 안내 파일은 호스트와 사용자 이름이 handoff.json 에 있다고 알린다', () => {
    const guide = handoffGuide({ title: '영상', exportedOn: '2026-12-21', kind: 'postgres', files: 2, bytes: 10, sqlite: false });
    assert.match(guide, /handoff\.json has the host, port, database name and user name of that database, but no password/);
    assert.match(guide, /호스트, 포트, 데이터베이스 이름, 사용자 이름이 들어 있고 비밀번호는 없습니다/);
  });

  test('보통의 가져오기는 이 묶음을 거절한다(작업 폴더가 따라오지 않으므로)', async () => {
    const { importStorage } = await import('../../packages/core/src/index.ts');
    const target = await (await import('../../packages/core/src/index.ts')).openStorage('sqlite::memory:');
    try {
      await assert.rejects(importStorage(target, bundle, { check: true, tmpDir: fresh('tmp') }), (e: Error) => e instanceof TransferError && e.reason === 'handoff_bundle');
    } finally {
      await target.close();
    }
  });

  /** 목록과 항목을 손으로 만든 묶음. change 가 목록이나 항목을 바꾼다. */
  const forged = async (change: (m: Record<string, any>, entries: ZipInput[]) => void) => {
    const m = JSON.parse(JSON.stringify(manifest)) as Record<string, any>;
    const entries: ZipInput[] = [
      { name: 'README.txt', data: Buffer.from('guide') },
      { name: 'work.sqlite', data: await readZipEntry(bundle, 'work.sqlite') },
      ...manifest.files.map((f) => ({ name: `folder/${f.path}`, data: Buffer.alloc(0) })),
    ];
    for (const e of entries) if (e.name.startsWith('folder/')) (e as { data: Buffer }).data = await readZipEntry(bundle, e.name);
    change(m, entries);
    const file = path.join(fresh('forged'), 'b.zip');
    await writeZip(file, [...entries, { name: HANDOFF_JSON, data: Buffer.from(JSON.stringify(m)) }], NOW);
    return file;
  };
  const entry = (name: string, data: string): ZipInput => ({ name, data: Buffer.from(data) });
  const listed = (m: Record<string, any>, p: string, data: string) => m.files.push({ path: p, size: Buffer.byteLength(data), sha256: sha(data) });

  test('그대로 다시 만든 묶음은 받는다(아래 거절이 도우미 탓이 아니다)', async () => {
    assert.equal((await readHandoff(await forged(() => undefined))).files.length, 3);
  });

  const refusals: Array<{ what: string; change: (m: Record<string, any>, e: ZipInput[]) => void; reason?: string; message: RegExp }> = [
    { what: '목록에 없는 항목', change: (_m, e) => e.push(entry('folder/extra.txt', 'x')), message: /which its list does not have/ },
    { what: '목록에 없는 맨 위 항목', change: (_m, e) => e.push(entry('run.bat', 'x')), message: /which its list does not have/ },
    { what: '목록에 있는데 없는 항목', change: (m) => listed(m, 'gone.txt', 'gone'), message: /its list has folder\/gone\.txt, which is not in the zip/ },
    { what: '크기가 목록과 다른 항목', change: (m) => (m.files[1].size += 1), message: /size of folder\/clip\.mp4 in the zip differs from its list/ },
    { what: '목록에 없는 work.sqlite', change: (m) => (m.sqlite = null), message: /must be there exactly when the work is in a SQLite storage/ },
    { what: '.. 을 쓴 경로', change: (m, e) => (listed(m, '../x.txt', 'x'), e.push(entry('folder/../x.txt', 'x'))), message: /path "\.\.\/x\.txt" is not accepted|cannot go into the bundle/ },
    { what: '역빗금 경로', change: (m) => listed(m, 'a\\b.txt', 'x'), message: /path "a\\\\b\.txt" is not accepted/ },
    { what: '드라이브 글자', change: (m) => listed(m, 'C:/x.txt', 'x'), message: /path "C:\/x\.txt" is not accepted/ },
    { what: '절대 경로', change: (m) => listed(m, '/etc/x', 'x'), message: /path "\/etc\/x" is not accepted/ },
    { what: 'Windows 가 막는 이름', change: (m) => listed(m, 'nul.txt', 'x'), message: /path "nul\.txt" is not accepted/ },
    { what: '비밀 파일 이름', change: (m) => listed(m, 'sub/.env', 'x'), message: /path "sub\/\.env" is not accepted/ },
    { what: '. 으로 시작하는 폴더 안', change: (m) => listed(m, '.git/config', 'x'), message: /path "\.git\/config" is not accepted/ },
    { what: 'aic-replaced/ 안', change: (m) => listed(m, 'aic-replaced/1/x.txt', 'x'), message: /path "aic-replaced\/1\/x\.txt" is not accepted/ },
    { what: '대소문자만 다른 같은 경로', change: (m) => listed(m, 'CLIP.MP4', 'x'), message: /same path twice, letter case aside/ },
    { what: '파일과 같은 이름의 폴더', change: (m) => listed(m, 'clip.mp4/inner.txt', 'x'), message: /a file and a folder with the same name/ },
    { what: '모양이 틀린 sha256', change: (m) => (m.files[0].sha256 = 'zz'), message: /size or sha256 of \.aic-work\.json has the wrong shape/ },
    { what: '더 높은 형식 버전', change: (m) => (m.format = 2), reason: 'handoff_newer', message: /newer version of aic/ },
    { what: '모르는 표시', change: (m) => (m.kind = 'other'), message: /is not the list of a bundle/ },
    { what: '서버 주소에 섞은 사용자', change: (m) => (m.storage = { kind: 'postgres', name: 's', prefix: 'p1', host: 'evil@db.test', port: 5432, database: 'd', user: 'u', schema: null, params: {} }, (m.sqlite = null)), message: /server address of its storage has the wrong shape/ },
    { what: '받지 않는 연결 설정', change: (m) => (m.storage = { kind: 'postgres', name: 's', prefix: 'p1', host: 'db.test', port: 5432, database: 'd', user: 'u', schema: null, params: { password: 'x' } }, (m.sqlite = null)), message: /connection setting that is not accepted \(password\)/ },
  ];
  for (const c of refusals) {
    test(`거절: ${c.what}`, async () => {
      let file: string;
      try {
        file = await forged(c.change);
      } catch (e) {
        // 쓰기부터 거절하는 이름(..)은 손으로 만든 zip 도 만들 수 없다
        assert.match((e as Error).message, c.message);
        return;
      }
      await assert.rejects(readHandoff(file), (e: Error) => {
        assert.ok(e instanceof TransferError, `${e.constructor.name}: ${e.message}`);
        assert.equal(e.reason, c.reason ?? 'handoff_damaged');
        assert.match(e.message, c.message);
        return true;
      });
    });
  }

  test('목록 확인은 항목 수와 크기 합의 한도를 본다', () => {
    assert.throws(() => checkManifest(manifest, { entries: 4, totalBytes: 10 ** 12 }), /over the limit \(4 entries\)/);
    assert.throws(() => checkManifest(manifest, { entries: 1000, totalBytes: 100 }), /over the limit of one bundle \(100 bytes\)/);
  });

  test('받는 폴더와 견주어 새 파일, 같은 파일, 다른 파일을 나누고, 다른 파일의 원래 것은 aic-replaced/<시각>/ 로 옮기며 이 컴퓨터에만 있는 파일은 남긴다', async () => {
    const target = fresh('target');
    fs.mkdirSync(path.join(target, 'scenes'));
    fs.copyFileSync(path.join(folder, 'clip.mp4'), path.join(target, 'clip.mp4'));
    fs.writeFileSync(path.join(target, 'scenes', '첫 장면.txt'), '이 컴퓨터에서 고친 글');
    fs.writeFileSync(path.join(target, 'only-here.txt'), '이 컴퓨터에만');
    const compare = await compareFolder(target, manifest.files);
    assert.deepEqual(compare.counts, { new: 0, same: 1, different: 1 }, '표시 파일은 견주지 않는다');
    const stage = fresh('stage');
    await stageFiles(bundle, stage, compare.items);
    const stamp = replacedStamp(NOW);
    assert.match(stamp, /^\d{8}-\d{6}$/);
    const placed = await placeFiles(stage, target, compare.items, stamp);
    assert.deepEqual(placed, { placed: 1, replaced: 1, replacedTo: `aic-replaced/${stamp}` });
    assert.equal(fs.readFileSync(path.join(target, 'scenes', '첫 장면.txt'), 'utf8'), '첫 장면의 글');
    assert.equal(fs.readFileSync(path.join(target, 'aic-replaced', stamp, 'scenes', '첫 장면.txt'), 'utf8'), '이 컴퓨터에서 고친 글');
    assert.equal(fs.readFileSync(path.join(target, 'only-here.txt'), 'utf8'), '이 컴퓨터에만');
    assert.equal(fs.existsSync(path.join(target, '.aic-work.json')), false, '표시 파일은 풀지 않는다(받는 코어가 쓴다)');
    assert.deepEqual((await compareFolder(target, manifest.files)).counts, { new: 0, same: 2, different: 0 });
  });

  test('sha256 이 목록과 다른 내용은 풀지 않고 푼 파일을 지운다', async () => {
    const file = await forged((m, e) => {
      const clip = e.find((x) => x.name === 'folder/clip.mp4') as { data: Buffer };
      clip.data = Buffer.from(clip.data);
      clip.data[0] ^= 1;
      // 크기는 같으므로 목록 확인은 지나고 풀 때 걸린다
      m.files[1].size = clip.data.length;
    });
    const m = await readHandoff(file);
    const stage = fresh('stage-bad');
    const compare = await compareFolder(fresh('empty'), m.files);
    await assert.rejects(stageFiles(file, stage, compare.items), (e: Error) => e instanceof TransferError && /differs from the sha256 in the list/.test(e.message));
    const left: string[] = [];
    const walk = (d: string) => {
      for (const x of fs.readdirSync(d, { withFileTypes: true })) x.isDirectory() ? walk(path.join(d, x.name)) : left.push(x.name);
    };
    walk(stage);
    assert.deepEqual(left, []);
  });

  test('받는 폴더 안의 경로가 정션으로 폴더 밖을 가리키면 견주기에서 거절한다', async (t) => {
    const target = fresh('target-link');
    const outside = fresh('outside-target');
    try {
      fs.symlinkSync(outside, path.join(target, 'scenes'), 'junction');
    } catch {
      return t.skip('정션을 만들 수 없다');
    }
    await assert.rejects(compareFolder(target, manifest.files), (e: Error) => e instanceof TransferError && e.reason === 'folder_path_unsafe');
    assert.deepEqual(fs.readdirSync(outside), []);
  });
});
