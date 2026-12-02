// 작업 파일의 내보내기와 가져오기(rawdev 2026-11-25). 작업 파일(work.sqlite)에는 파일 줄과 작은 원본과 줄인 모양이 들고, 큰 원본은 들지 않는다.
// zip 묶음은 사람이 고르면 큰 원본을 originals/<sha256>.<확장자> 로 담는다. 가져오기는 가져오는 작업의 큰 파일 줄이 가리키는 원본만 풀고(sha256 이
// 이름과 같아야 한다), 원본이 오지 않은 큰 파일은 원본이 없는 것으로 적는다. 묶음의 outputs/ 는 원본(빼면 줄인 그림)을 합친 파일이다. 큰 원본
// 보관소는 SQLite 로 늘 보고, 서버 DB(줄로 나눈 large_files)는 AIC_TEST_DSN, AIC_TEST_MYSQL_DSN, AIC_TEST_MSSQL_DSN 이 있을 때 이 시험만의 schema 나 데이터베이스에서 본다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { AI_ID, Auth, Engine, exportStorage, exportWork, exportWorkBundle, HUMAN_ID, importStorage, openStorage, Reads, TransferError, type Storage } from '../../packages/core/src/index.ts';
import { ConceptScreens } from '../../packages/core/src/concept/concept.ts';
import { WorkFiles } from '../../packages/core/src/files/files.ts';
import { listZip, readZipEntry, writeZip } from '../../packages/core/src/store/bundle.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';
import { encodePng } from '../fixtures/image-encode.ts';
import { decodePng } from '../fixtures/png-decode.ts';
import { type TestSchema } from './pg-schema.ts';
import { SERVER_DBS } from './server-dbs.ts';

const LARGE = 32 * 1024;
const plugins = new Map([[fileFixture.manifest.id, fileFixture]]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-files-transfer-'));
let n = 0;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const fresh = (name: string) => {
  const d = path.join(dir, `${(n += 1)}-${name}`);
  fs.mkdirSync(d);
  return d;
};

interface Side {
  storage: Storage;
  engine: Engine;
  files: WorkFiles;
  screens: ConceptScreens;
}
async function side(folder: string): Promise<Side> {
  const storage = await openStorage(`sqlite:${path.join(folder, 'aic.sqlite')}`);
  await new Auth(storage).ensureDefaults();
  const engine = new Engine(storage, runner, plugins);
  engine.fileLimits = { ...engine.fileLimits, largeBytes: LARGE };
  const reads = new Reads(engine);
  return { storage, engine, files: new WorkFiles(engine, reads), screens: new ConceptScreens(engine, reads) };
}
const human = (documentId: string) => ({ documentId, participant: HUMAN_ID, tool: { name: 'host' } });
const ai = (documentId: string) => ({ documentId, participant: AI_ID, tool: { name: 'test' } });

const BIG = encodePng(200, 200, { color: [0, 160, 0, 255], noise: true, level: 0 });
const SMALL = encodePng(20, 20, { color: [255, 0, 0, 255] });
let A: Side;
let doc: string;
let output: string;

/** 큰 그림 하나와 작은 그림 하나를 가리키는 쪽지와, 그 둘을 합친 출력이 있는 작업. */
before(async () => {
  A = await side(fresh('a'));
  doc = (await A.engine.createDocument(human('doc-0'), { title: '파일 작업', plugin: fileFixture.manifest.id })).documentId;
  const put = async (name: string, bytes: Buffer) => {
    const f = path.join(fresh('upload'), 'u.bin');
    fs.writeFileSync(f, bytes);
    return (await A.files.add(human(doc), f, name)).file;
  };
  const big = await put('큰 그림.png', BIG);
  const small = await put('작은 그림.png', SMALL);
  assert.deepEqual([big.large, small.large], [true, false]);
  const latest = () => A.storage.transaction(doc, async (t) => (await t.latestRevision())!);
  const r = await A.engine.apply(ai(doc), { requestId: 'r1', base: await latest(), steps: [{ op: 'note.add', input: { text: big.id } }, { op: 'note.add', input: { text: small.id } }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  // 사람의 화면에서 저장한다. 사람의 상태에 AI 의 변경을 합친다
  const merged = await A.engine.apply(human(doc), { requestId: 'r2', base: await latest(), steps: [] });
  assert.equal(merged.ok, true);
  const saved = await A.screens.saveOutput(human(doc), null, { base: await latest(), format: 'html' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  output = (saved as { output: string }).output;
});

after(async () => {
  await A.storage.close();
  stopPngRenderer();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 합친 출력을 내려받아 글로 읽는다. */
async function download(s: Side, documentId: string, id: string) {
  const f = (await s.screens.outputFile(human(documentId), id))!;
  const chunks: Buffer[] = [];
  if (Buffer.isBuffer(f.body)) chunks.push(f.body);
  else for await (const c of f.body) chunks.push(c as Buffer);
  return { ...f, text: Buffer.concat(chunks).toString('utf8') };
}
const pictureOf = (html: string, i: number) => Buffer.from([...html.matchAll(/src="data:image\/png;base64,([^"]+)"/g)][i][1], 'base64');

test('작업 파일 하나(.sqlite)와 저장소 전체 내보내기는 큰 원본을 넣지 않고 그 수를 알린다. 줄과 작은 원본과 줄인 그림은 든다', async () => {
  const out = path.join(fresh('sqlite'), 'work.sqlite');
  const r = await exportWork(A.storage, doc, out);
  assert.deepEqual(r.largeOriginals, { files: 1, bytes: BIG.length });
  const copy = await openStorage(`sqlite:${out}`);
  try {
    const rows = await copy.transaction(doc, (t) => t.workFiles());
    assert.equal(rows.length, 2);
    await copy.transaction(doc, async (t) => {
      assert.ok((await t.blobBytes(sha(SMALL)))?.equals(SMALL));
      assert.equal(await t.blobBytes(sha(BIG)), null);
      assert.ok(await t.blobBytes(rows[0].reduced!), '큰 그림의 줄인 그림은 든다');
    });
  } finally {
    await copy.close();
  }
  const whole = await exportStorage(A.storage, path.join(fresh('whole'), 'all.sqlite'));
  assert.deepEqual(whole.largeOriginals, { files: 1, bytes: BIG.length });
});

test('묶음, 원본 빼기: originals/ 가 없고 outputs/ 는 줄인 그림을 합친다. 가져온 곳은 원본이 없는 것으로 적고 줄인 그림을 합친다', async () => {
  const tmp = fresh('tmp-a');
  const zip = path.join(fresh('zip'), 'w.zip');
  const r = await exportWorkBundle(A.storage, doc, zip, { tmpDir: tmp });
  assert.deepEqual(r.originals, { included: 0, left: 1, bytes: 0 });
  assert.equal(r.reduced, 1);
  const names = (await listZip(zip)).map((e) => e.name);
  assert.ok(!names.some((x) => x.startsWith('originals/')), names.join(','));
  const page = (await readZipEntry(zip, 'outputs/page.html')).toString('utf8');
  assert.doesNotMatch(page, /asset:/);
  assert.deepEqual([decodePng(pictureOf(page, 0)).width, decodePng(pictureOf(page, 1)).width], [200, 20], '큰 그림은 줄인 그림(같은 크기의 PNG), 작은 그림은 원본');
  assert.ok(pictureOf(page, 1).equals(SMALL));
  assert.ok(!pictureOf(page, 0).equals(BIG));
  const guide = (await readZipEntry(zip, 'README.txt')).toString('utf8');
  assert.match(guide, /- Large file originals left out: 1\./);
  assert.match(guide, /- Files in outputs\/ that use a reduced picture because the original was deleted or left out: 1/);
  assert.match(guide, /- 넣지 않은 큰 파일 원본: 1개/);
  assert.deepEqual(fs.readdirSync(tmp), [], '임시 파일이 남지 않는다');

  const B = await side(fresh('b'));
  try {
    const imported = await importStorage(B.storage, zip, { tmpDir: fresh('tmp-b') });
    assert.deepEqual(imported.originals, { stored: 0, missing: 1 });
    const id = imported.works[0].id;
    const rows = await B.storage.transaction(id, (t) => t.workFiles());
    assert.notEqual(rows[0].originalRemovedAt, null, '원본이 오지 않은 큰 파일은 원본이 없는 것으로 적는다');
    assert.equal(rows[1].originalRemovedAt, null);
    const got = await download(B, id, output);
    assert.equal(got.reduced, 1);
    assert.ok(!pictureOf(got.text, 0).equals(BIG));
    assert.ok(pictureOf(got.text, 1).equals(SMALL));
  } finally {
    await B.storage.close();
  }
});

test('묶음, 원본 넣기: originals/<sha256>.png 가 들고 outputs/ 는 원본을 합친다. 가져온 곳의 보관소에 원본이 들고 내려받기도 원본이다', async () => {
  const zip = path.join(fresh('zip'), 'w.zip');
  const r = await exportWorkBundle(A.storage, doc, zip, { tmpDir: fresh('tmp'), originals: true });
  assert.deepEqual(r.originals, { included: 1, left: 0, bytes: BIG.length });
  assert.equal(r.reduced, 0);
  assert.ok((await readZipEntry(zip, `originals/${sha(BIG)}.png`)).equals(BIG));
  assert.ok(pictureOf((await readZipEntry(zip, 'outputs/page.html')).toString('utf8'), 0).equals(BIG));
  assert.match((await readZipEntry(zip, 'README.txt')).toString('utf8'), /- Large file originals included: 1/);

  const B = await side(fresh('b'));
  try {
    const checked = await importStorage(B.storage, zip, { check: true });
    assert.deepEqual(checked.originals, { stored: 1, missing: 0 });
    assert.equal(await B.storage.hasLargeFile('', sha(BIG)), false, '살펴보기는 아무것도 넣지 않는다');
    const imported = await importStorage(B.storage, zip, { tmpDir: fresh('tmp-b') });
    assert.deepEqual(imported.originals, { stored: 1, missing: 0 });
    const id = imported.works[0].id;
    assert.equal(await B.storage.hasLargeFile(id, sha(BIG)), true);
    assert.equal((await B.storage.transaction(id, (t) => t.workFiles()))[0].originalRemovedAt, null);
    assert.ok(pictureOf((await download(B, id, output)).text, 0).equals(BIG));
  } finally {
    await B.storage.close();
  }
});

/** 원본 넣기 묶음에서 work.sqlite 를 꺼내 originals/ 항목을 바꾼 zip 을 만든다. */
async function craft(originals: Array<{ name: string; data: Buffer }>): Promise<string> {
  const zip = path.join(fresh('zip'), 'w.zip');
  await exportWorkBundle(A.storage, doc, zip, { originals: true });
  const sqlite = await readZipEntry(zip, 'work.sqlite');
  const out = path.join(fresh('crafted'), 'c.zip');
  await writeZip(out, [{ name: 'README.txt', data: Buffer.from('x') }, { name: 'work.sqlite', data: sqlite }, ...originals], new Date('2026-11-25T00:00:00Z'));
  return out;
}

test('가져오기의 지킴: sha256 이 이름과 다르면 거절하고 아무것도 넣지 않는다. 줄이 가리키지 않는 원본과 이름 모양이 다른 항목은 읽지 않는다. 한도를 넘으면 거절한다', async () => {
  const B = await side(fresh('b'));
  try {
    const wrong = Buffer.from(BIG);
    wrong[wrong.length - 20] ^= 0xff;
    const mismatch = await craft([{ name: `originals/${sha(BIG)}.png`, data: wrong }]);
    const tmp = fresh('tmp');
    await assert.rejects(importStorage(B.storage, mismatch, { tmpDir: tmp }), (e: unknown) => e instanceof TransferError && e.code === 'INVALID_INPUT' && /sha256/.test(e.message));
    assert.equal(await B.storage.documentCount(), 0);
    assert.equal(await B.storage.hasLargeFile('', sha(BIG)), false);
    assert.deepEqual(fs.readdirSync(tmp), [], '임시 파일이 남지 않는다');

    // 줄이 가리키지 않는 원본, 폴더 안의 것, 대문자, 위로 올라가는 이름은 읽지 않는다. 진짜 원본은 없으므로 원본이 없는 것으로 적는다
    const other = encodePng(30, 30, { noise: true, level: 0 });
    const ignored = await craft([
      { name: `originals/${sha(other)}.png`, data: other },
      { name: `x/originals/${sha(BIG)}.png`, data: BIG },
      { name: `originals/${sha(BIG).toUpperCase()}.png`, data: BIG },
      { name: `originals/sub/${sha(BIG)}.png`, data: BIG },
    ]);
    const imported = await importStorage(B.storage, ignored);
    assert.deepEqual(imported.originals, { stored: 0, missing: 1 });
    assert.equal(await B.storage.hasLargeFile('', sha(other)), false);
    assert.equal(await B.storage.hasLargeFile('', sha(BIG)), false);

    // 원본 하나의 한도
    const capped = await craft([{ name: `originals/${sha(BIG)}.png`, data: BIG }]);
    await assert.rejects(importStorage(B.storage, capped, { limits: { originalBytes: 1000 } }), (e: unknown) => e instanceof TransferError && e.code === 'RESOURCE_LIMIT');
    await assert.rejects(importStorage(B.storage, capped, { limits: { originalsBytes: 1000 } }), (e: unknown) => e instanceof TransferError && e.code === 'RESOURCE_LIMIT');
    assert.equal(await B.storage.documentCount(), 1, '거절한 가져오기는 작업을 더하지 않았다');
  } finally {
    await B.storage.close();
  }
});

test('SQLite 파일마다 큰 원본 폴더가 따로다: aic.sqlite 는 large-files, 다른 이름은 <이름>.large-files 이고 같은 폴더의 두 파일이 서로의 원본을 보거나 지우지 않는다', async () => {
  const folder = fresh('two-files');
  const one = await openStorage(`sqlite:${path.join(folder, 'aic.sqlite')}`);
  const two = await openStorage(`sqlite:${path.join(folder, 'work.sqlite')}`);
  try {
    const f = path.join(fresh('src'), 'big.bin');
    fs.writeFileSync(f, BIG);
    const d = sha(BIG);
    await one.putLargeFile('', d, 'image/png', f);
    assert.ok(fs.existsSync(path.join(folder, 'large-files', `${d}.png`)));
    assert.equal(await two.hasLargeFile('', d), false, '다른 파일의 원본은 보지 않는다');
    assert.deepEqual(await two.largeFileStats(), { files: 0, bytes: 0 });
    await two.putLargeFile('', d, 'image/png', f);
    assert.ok(fs.existsSync(path.join(folder, 'work.sqlite.large-files', `${d}.png`)));
    // two 에는 이 원본을 쓰는 줄이 없으므로 지운다. one 의 원본은 그대로다
    assert.equal(await two.deleteLargeFile('', d), true);
    assert.equal(await two.hasLargeFile('', d), false);
    assert.equal(await one.hasLargeFile('', d), true);
    assert.deepEqual(await one.largeFileStats(), { files: 1, bytes: BIG.length });
  } finally {
    await one.close();
    await two.close();
  }
});

test('가져오기의 지킴: 원본 항목의 크기가 작업 파일 줄의 바이트 수와 다르면 sha256 이 맞아도 거절하고 아무것도 넣지 않는다', async () => {
  // 원본 넣기 묶음의 work.sqlite 에서 큰 파일 줄의 bytes 만 바꾼다. digest 는 항목의 내용 그대로라 sha256 견주기로는 걸리지 않는다
  const zip = path.join(fresh('zip'), 'w.zip');
  await exportWorkBundle(A.storage, doc, zip, { originals: true });
  const sqliteFile = path.join(fresh('sqlite'), 'work.sqlite');
  fs.writeFileSync(sqliteFile, await readZipEntry(zip, 'work.sqlite'));
  const db = new Database(sqliteFile);
  assert.equal(db.prepare('UPDATE files SET bytes = bytes + 1 WHERE large = 1 AND digest = ?').run(sha(BIG)).changes, 1);
  db.close();
  const crafted = path.join(fresh('crafted'), 'c.zip');
  await writeZip(crafted, [{ name: 'README.txt', data: Buffer.from('x') }, { name: 'work.sqlite', file: sqliteFile }, { name: `originals/${sha(BIG)}.png`, data: BIG }], new Date('2026-11-25T00:00:00Z'));
  const B = await side(fresh('b'));
  try {
    const tmp = fresh('tmp');
    await assert.rejects(importStorage(B.storage, crafted, { tmpDir: tmp }), (e: unknown) => e instanceof TransferError && e.code === 'INVALID_INPUT' && /size/.test(e.message));
    assert.equal(await B.storage.documentCount(), 0);
    assert.equal(await B.storage.hasLargeFile('', sha(BIG)), false);
    assert.deepEqual(fs.readdirSync(tmp), [], '임시 파일이 남지 않는다');
  } finally {
    await B.storage.close();
  }
});

test('큰 원본 보관소의 지킴: sha256 이 digest 와 다른 파일은 넣지 않고 던지며, 원본도 쓰던 임시 파일(.part)도 남지 않는다', async () => {
  const folder = fresh('put-mismatch');
  const s = await openStorage(`sqlite:${path.join(folder, 'aic.sqlite')}`);
  try {
    const f = path.join(fresh('src'), 'big.bin');
    fs.writeFileSync(f, BIG);
    const wrong = sha(SMALL);
    await assert.rejects(s.putLargeFile('', wrong, 'image/png', f), /sha256/);
    assert.equal(await s.hasLargeFile('', wrong), false);
    assert.equal(await s.hasLargeFile('', sha(BIG)), false);
    const left = fs.existsSync(path.join(folder, 'large-files')) ? fs.readdirSync(path.join(folder, 'large-files')) : [];
    assert.deepEqual(left, [], '폴더에 남은 파일이 없다');
  } finally {
    await s.close();
  }
});

for (const db of SERVER_DBS) describe(`${db.name} 의 큰 원본 보관소(줄로 나눔)`, { skip: db.skip }, () => {
  let schema: TestSchema;
  let pg: Storage;
  before(async () => {
    schema = await db.fresh();
    pg = await openStorage(schema.dsn);
  });
  after(async () => {
    await pg?.close();
    await schema?.drop();
  });

  test('넣고 읽고 지운다. 줄은 몇 MB 씩이고, sha256 이 다르면 아무 줄도 남지 않는다. 쓰이는 원본은 지우지 않는다', async () => {
    const bytes = Buffer.alloc(9 * 1024 * 1024 + 123);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 31) % 251;
    const f = path.join(fresh('pg'), 'big.bin');
    fs.writeFileSync(f, bytes);
    const digest = sha(bytes);
    await assert.rejects(pg.putLargeFile('', 'f'.repeat(64), 'application/octet-stream', f));
    assert.equal(await pg.hasLargeFile('', 'f'.repeat(64)), false);
    await pg.putLargeFile('', digest, 'application/octet-stream', f);
    await pg.putLargeFile('', digest, 'application/octet-stream', f);
    assert.equal(await pg.hasLargeFile('', digest), true);
    const opened = (await pg.readLargeFile('', digest))!;
    assert.equal(opened.bytes, bytes.length);
    const chunks: Buffer[] = [];
    for await (const c of opened.stream) chunks.push(c as Buffer);
    assert.equal(chunks.length, 3, '4MB 씩 세 줄이다');
    assert.ok(Buffer.concat(chunks).equals(bytes));
    assert.deepEqual(await pg.largeFileStats(), { files: 1, bytes: bytes.length });
    // 쓰는 줄이 있으면 지우지 않는다
    await new Auth(pg).ensureDefaults();
    const engine = new Engine(pg, runner, plugins);
    const d = (await engine.createDocument(human('doc-0'), { title: 'pg', plugin: fileFixture.manifest.id })).documentId;
    await pg.transaction(d, (t) =>
      t.insertWorkFile({ id: 'file-1', digest, mediaType: 'application/octet-stream', kind: 'other', encoding: null, bytes: bytes.length, fileName: 'b.bin', width: null, height: null, reducedKind: null, reduced: null, large: true, originalRemovedAt: null, keptUnusedAt: null, createdBy: HUMAN_ID, createdAt: '2026-11-25T00:00:00Z' }),
    );
    assert.equal(await pg.deleteLargeFile(d, digest), false);
    await pg.transaction(d, (t) => t.setWorkFileOriginalRemoved('file-1', '2026-11-25T00:00:01Z'));
    assert.equal(await pg.deleteLargeFile(d, digest), true);
    assert.equal(await pg.hasLargeFile(d, digest), false);
  });
});
