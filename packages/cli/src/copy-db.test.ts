// aic copy-db 의 시험(032 2.3절). 코어를 켜지 않고 데이터 폴더의 SQLite 파일을 빈 DB 로 옮긴다. 큰 파일의 원본도 옮긴다(032 37절). PostgreSQL
// 로 옮기는 것과 원본 옮기기의 지킴(먼저 거절하기, sha256, 바이트 수)은 tests/storage/copy.test.ts 가 본다(PostgreSQL 은 AIC_TEST_DSN 이 있을 때).
// 이 시험은 실제 PostgreSQL 서버에 붙지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Auth, HUMAN_ID, hashKey, openStorage } from '../../core/src/index.ts';
import { layout } from './paths.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-copy-db-'));
const l = layout(here);

/** 명령을 띄우고 끝나기를 기다린다. 이 프로세스의 가짜 서버가 그동안 답할 수 있게 spawnSync 를 쓰지 않는다. */
function aic(...args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [...l.nodeArgs, ...args], { cwd: os.tmpdir() });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (s: string) => (stdout += s));
    child.stderr.setEncoding('utf8').on('data', (s: string) => (stderr += s));
    child.on('exit', (status) => done({ status, stdout, stderr }));
  });
}

async function listen(server: net.Server): Promise<number> {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
}

/** 아무것도 듣지 않는 포트. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((done) => server.close(done));
  return port;
}

test('aic copy-db: 데이터 폴더의 SQLite 를 빈 DB 로 옮기고 확인한다. 옮길 곳이 비어 있지 않거나, 파일이 없거나, 그 데이터 폴더의 코어가 켜져 있으면 하지 않는다', { timeout: 120_000 }, async () => {
  const data = tmp();
  const s = await openStorage(`sqlite:${path.join(data, 'aic.sqlite')}`);
  const auth = new Auth(s);
  await auth.ensureDefaults();
  const keys = { human: await auth.issue(HUMAN_ID), ai: 'ai-key' };
  fs.writeFileSync(path.join(data, 'keys.json'), JSON.stringify(keys));
  await s.transaction('doc-1', async (tx) => {
    await tx.insertDocument('옮길 작업', '2026-11-18T00:00:00.000Z');
    await tx.putBlobBytes(Buffer.from([0, 1, 2, 255]));
  });
  await s.close();
  const port = String(await closedPort());
  const out = tmp();
  const target = path.join(out, 'copy.sqlite');

  const r = await aic('copy-db', '--data', data, '--to', `sqlite:${target}`, '--port', port);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Copied: from sqlite:.*aic\.sqlite to sqlite:.*copy\.sqlite/);
  assert.match(r.stdout, /34 table\(s\), \d+ row\(s\) \(works 1, revisions 0, blobs 1, participants 2, keys 1\)/);
  assert.match(r.stdout, /confirmed that the row count and the sha256 of the bytes match for each table/);
  assert.doesNotMatch(r.stdout, /original\(s\) of large files/, '큰 원본이 없으면 그 줄이 없다');
  const copied = await openStorage(`sqlite:${target}`);
  try {
    assert.deepEqual((await copied.listDocuments()).map((d) => d.id), ['doc-1']);
    assert.deepEqual(await copied.findKey(hashKey(keys.human)), { participant: HUMAN_ID, revokedAt: null }, '같은 키가 옮긴 DB 에서도 통한다');
  } finally {
    await copied.close();
  }

  const again = await aic('copy-db', '--data', data, '--to', `sqlite:${target}`, '--port', port);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /The destination is not empty \(/);

  // 큰 파일의 원본(history 밖의 보관소)도 표보다 먼저 옮긴다(rawdev 2026-11-25 "옮기게 하기"). 원본을 지우지 않은 큰 파일 줄이 가리키는 것만이고,
  // 옮길 것의 원본은 그대로다. 줄은 원본이 있다고 하는데 옮길 것에 원본이 없으면 건너뛰고 수를 알린다
  const { createHash } = await import('node:crypto');
  const original = Buffer.from('큰 원본 대신');
  const lost = Buffer.from('옮길 것에도 없는 원본');
  const originalFile = path.join(tmp(), 'o.bin');
  fs.writeFileSync(originalFile, original);
  const withLarge = await openStorage(`sqlite:${path.join(data, 'aic.sqlite')}`);
  const digest = createHash('sha256').update(original).digest('hex');
  await withLarge.putLargeFile('', digest, 'application/octet-stream', originalFile);
  const fileRow = (id: string, bytes: Buffer) => ({
    id,
    digest: createHash('sha256').update(bytes).digest('hex'),
    mediaType: 'application/octet-stream',
    kind: 'other' as const,
    encoding: null,
    bytes: bytes.length,
    fileName: `${id}.bin`,
    width: null,
    height: null,
    reducedKind: null,
    reduced: null,
    large: true,
    originalRemovedAt: null,
    keptUnusedAt: null,
    createdBy: HUMAN_ID,
    createdAt: '2026-11-25T00:00:00.000Z',
  });
  await withLarge.transaction('doc-1', async (tx) => {
    await tx.insertWorkFile(fileRow('file-1', original));
    await tx.insertWorkFile(fileRow('file-2', lost));
  });
  await withLarge.close();
  const target2 = path.join(tmp(), 'copy2.sqlite');
  const large = await aic('copy-db', '--data', data, '--to', `sqlite:${target2}`, '--port', port);
  assert.equal(large.status, 0, large.stderr);
  assert.match(large.stdout, /^Copying 1 original\(s\) of large files \(0\.0MB\)\.\nCopied: /, '오래 걸릴 수 있으므로 시작할 때 한 줄을 낸다');
  assert.match(large.stdout, new RegExp(`\\nAlso copied 1 original\\(s\\) of large files \\(0\\.0MB, ${original.length} bytes\\)\\. Checked the sha256 and byte count of each original\\.\\n`));
  assert.match(large.stdout, /\n1 original\(s\) of large files were not in the source and could not be copied\. At the destination, those files also show only the reduced image\.\n/);
  assert.doesNotMatch(large.stdout, /옮기지 않았다|were not copied/);
  assert.ok(fs.readFileSync(path.join(data, 'large-files', `${digest}.bin`)).equals(original), '원본은 옮길 것의 폴더에 그대로다');
  assert.ok(fs.readFileSync(path.join(path.dirname(target2), 'copy2.sqlite.large-files', `${digest}.bin`)).equals(original), '옮긴 곳의 폴더에 바이트까지 같은 원본이 있다');
  assert.deepEqual(fs.readdirSync(path.join(path.dirname(target2), 'copy2.sqlite.large-files')), [`${digest}.bin`]);

  const noTo = await aic('copy-db', '--data', data);
  assert.equal(noTo.status, 2);
  assert.match(noTo.stderr, /--to/);

  const missingFile = path.join(out, 'none.sqlite');
  const missing = await aic('copy-db', '--from', `sqlite:${missingFile}`, '--to', `sqlite:${path.join(out, 'x.sqlite')}`, '--port', port);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /The SQLite file to copy does not exist/);
  assert.equal(fs.existsSync(missingFile), false, '없는 파일을 만들지 않는다');

  const same = await aic('copy-db', '--from', `sqlite:${target}`, '--to', `sqlite:${target}`, '--port', port);
  assert.equal(same.status, 1);
  assert.match(same.stderr, /The source and the destination are the same/);

  // main.ts 로 켜 run.json 이 없는 코어처럼, --port 에서 이 데이터 폴더의 키로 답하는 서버가 있으면 하지 않는다
  const core = http.createServer((req, res) => {
    res.writeHead(req.headers.authorization === `Bearer ${keys.human}` ? 200 : 401).end('{}');
  });
  const corePort = await listen(core);
  try {
    const busy = path.join(out, 'busy.sqlite');
    const refused = await aic('copy-db', '--data', data, '--to', `sqlite:${busy}`, '--port', String(corePort));
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /accepts the connection ID of data folder /);
    assert.equal(fs.existsSync(busy), false);
  } finally {
    core.close();
  }

  // PostgreSQL 에 붙지 못하면 DSN 의 사용자와 비밀번호 없이 알린다. 실제 서버 대신 받자마자 끊는 TCP 서버에 붙인다
  const closing = net.createServer((socket) => socket.destroy());
  const pgPort = await listen(closing);
  try {
    const failed = await aic('copy-db', '--data', data, '--to', `postgres://someone:pw-secret@127.0.0.1:${pgPort}/aic`, '--port', port);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, new RegExp(`Could not open PostgreSQL \\(postgres://127\\.0\\.0\\.1:${pgPort}/aic\\): `));
    assert.ok(!`${failed.stdout}${failed.stderr}`.includes('pw-secret') && !`${failed.stdout}${failed.stderr}`.includes('someone'));
  } finally {
    closing.close();
  }
});
