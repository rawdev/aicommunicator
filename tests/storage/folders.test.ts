// 폴더 고르기의 폴더 목록(folders.ts, 032 2.4절 2번) 시험. 디스크 읽기(SyncProbe.io)를 바꿔 넣어 늦게 답하는 드라이브와 파일, 답하지 않는
// 폴더를 흉내 낸다. 실제 느린 드라이브에 기대지 않는다. 한도는 100 밀리초로 줄이고 늦은 답은 그 두세 배로 둔다.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DRIVE_REST_MS,
  DRIVE_SLOTS,
  listFolders,
  ProbeState,
  SQLITE_CHECKS,
  systemIo,
  type FolderIo,
  type FolderListing,
  type SyncProbe,
} from '../../packages/core/src/store/folders.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-folders-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const tmp = () => {
  const d = path.join(root, `d-${(n += 1)}`);
  fs.mkdirSync(d);
  return d;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** 끝내 답하지 않는 읽기. */
const never = <T>() => new Promise<T>(() => {});
const SQLITE = Buffer.from('SQLite format 3\0', 'latin1');
const LIMIT = 100;

/** 드라이브가 없는 컴퓨터(맨 위 자리는 홈 폴더와 /). */
const plain = (extra: Partial<SyncProbe> = {}): SyncProbe => ({ env: {}, home: root, platform: 'linux', readFile: () => null, state: new ProbeState(), ...extra });

/**
 * Windows 의 드라이브 확인을 흉내 낸다. drives 는 맨 위마다의 답이고 나머지 글자는 바로 없다고 답한다. asked 는 물은 드라이브의 차례다.
 * 시계는 shift 만큼 앞당길 수 있다(쉬는 동안을 건너뛴다).
 */
function windows(drives: Record<string, () => Promise<boolean>>) {
  const asked: string[] = [];
  const clock = { shift: 0 };
  const io: Partial<FolderIo> = {
    exists: (p) => {
      if (!/^[A-Z]:\\$/.test(p)) return systemIo.exists(p);
      asked.push(p);
      return drives[p]?.() ?? Promise.resolve(false);
    },
  };
  const probe: SyncProbe = { env: {}, home: root, platform: 'win32', readFile: () => null, io, limits: { drive: LIMIT }, state: new ProbeState(() => Date.now() + clock.shift) };
  const count = (d: string) => asked.filter((x) => x === d).length;
  return { probe, asked, count, clock };
}

const drivesOf = (L: FolderListing) => L.roots.slice(1).map((r) => r.name);

async function timed<T>(work: Promise<T>): Promise<{ value: T; ms: number }> {
  const t0 = Date.now();
  const value = await work;
  return { value, ms: Date.now() - t0 };
}

describe('폴더 목록(032 2.4절 2번)', () => {
  test('아래 폴더는 숨긴 것을 빼고 이름 차례, 저장소 파일, SQLite 머리를 가진 파일, 위 폴더. 없는 폴더와 파일은 던진다', async () => {
    const dir = tmp();
    for (const d of ['나', 'b', 'a', '.숨김', '$Recycle.Bin']) fs.mkdirSync(path.join(dir, d));
    fs.writeFileSync(path.join(dir, 'aic.sqlite'), SQLITE);
    fs.writeFileSync(path.join(dir, '내보낸 것.sqlite'), Buffer.concat([SQLITE, Buffer.alloc(100)]));
    fs.writeFileSync(path.join(dir, '가짜.db'), 'SQLite 가 아니다');
    fs.writeFileSync(path.join(dir, '짧은.db'), 'SQLite');
    fs.writeFileSync(path.join(dir, '메모.txt'), '글');
    const L = await listFolders(dir, plain());
    assert.deepEqual(L.folders.map((f) => f.name), ['나', 'a', 'b'], '한국어 차례(한글이 먼저)');
    assert.equal(L.folders[1].path, path.join(dir, 'a'));
    assert.equal(L.hasStore, true);
    assert.deepEqual(L.sqliteFiles.map((f) => f.name), ['내보낸 것.sqlite']);
    assert.equal(L.parent, root);
    assert.equal(L.syncService, null);
    // 홈 폴더는 kind 로 알려 화면이 고른 언어의 이름을 보인다(999 4.2절)
    assert.deepEqual(L.roots, [{ name: 'Home folder', path: root, kind: 'home' }, { name: '/', path: '/' }]);
    assert.equal((await listFolders(null, plain())).path, path.resolve(root), '경로를 빼면 홈 폴더다');
    await assert.rejects(listFolders(path.join(dir, '없는 폴더'), plain()), (e: Error & { reason?: string; details?: { folder?: string } }) => /Could not open folder/.test(e.message) && e.reason === 'folder_unreadable' && e.details?.folder === path.join(dir, '없는 폴더'));
    await assert.rejects(listFolders(path.join(dir, '메모.txt'), plain()), /Could not open folder/);
  });

  test('Windows 드라이브: 한도 안에 답한 것만 보이고, 답하지 않는 드라이브는 빼고 다음 목록은 그것을 기다리지도 다시 묻지도 않는다', async () => {
    const { probe, count } = windows({
      'C:\\': async () => true,
      'D:\\': async () => {
        await sleep(20);
        return true;
      },
      'V:\\': never,
      'X:\\': never,
    });
    let ticked = false;
    setTimeout(() => (ticked = true), 10);
    const first = await timed(listFolders(root, probe));
    assert.equal(ticked, true, '목록을 기다리는 동안에도 코어의 이벤트 루프는 돈다');
    assert.deepEqual(drivesOf(first.value), ['C:\\', 'D:\\']);
    assert.ok(first.ms >= LIMIT - 10 && first.ms < 1000, `답하지 않는 드라이브는 한도까지만 기다린다(${first.ms}ms)`);
    const second = await timed(listFolders(root, probe));
    assert.deepEqual(drivesOf(second.value), ['C:\\', 'D:\\']);
    assert.ok(second.ms < LIMIT - 10, `한도를 넘긴 확인은 다시 기다리지 않는다(${second.ms}ms)`);
    assert.equal(count('V:\\'), 1, '끝나지 않은 확인은 다시 시작하지 않는다');
    assert.equal(count('C:\\'), 2, '빨리 답하는 드라이브는 목록마다 새로 묻는다');
  });

  test('처음 묻는 드라이브는 둘씩만 함께 묻는다. 늦게 답한 드라이브는 한동안 다시 묻지 않고 마지막 답을 쓴다', async () => {
    let inFlight = 0;
    let most = 0;
    const late = (ms: number, exists: boolean) => async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await sleep(ms);
      inFlight -= 1;
      return exists;
    };
    // B 와 E 는 끊긴 네트워크 드라이브, H 는 늦게 답하는 NAS, K 는 빨리 답하는 USB 드라이브
    const { probe, asked, count, clock } = windows({ 'B:\\': late(250, false), 'E:\\': late(250, false), 'H:\\': late(250, true), 'K:\\': async () => true });
    const first = await timed(listFolders(root, probe));
    assert.equal(most, DRIVE_SLOTS, '답하지 않는 확인이 스레드 풀을 다 잡지 않는다');
    assert.ok(!asked.includes('K:\\'), 'B 와 E 가 자리를 잡은 동안 뒤 글자는 줄에서 기다린다');
    assert.deepEqual(drivesOf(first.value), [], '한도 안에 답하지 않고 답한 적도 없는 드라이브는 빠진다');
    assert.ok(first.ms < 1000, `${first.ms}ms`);

    await sleep(700); // 줄에 선 확인이 뒤에서 모두 끝난다
    const second = await timed(listFolders(root, probe));
    assert.deepEqual(drivesOf(second.value), ['H:\\', 'K:\\'], '늦게라도 답한 드라이브는 다음 목록에 보인다');
    assert.ok(second.ms < LIMIT - 10, `${second.ms}ms`);
    assert.deepEqual([count('B:\\'), count('H:\\'), count('K:\\')], [1, 1, 2], '늦었던 드라이브는 쉬는 동안 묻지 않는다');

    clock.shift = DRIVE_REST_MS + 1;
    const third = await timed(listFolders(root, probe));
    assert.deepEqual([count('B:\\'), count('E:\\')], [2, 2], '쉬는 동안이 지나면 다시 묻는다');
    assert.deepEqual(drivesOf(third.value), ['H:\\', 'K:\\'], '한도 안에 답하지 않으면 마지막 답을 쓴다');
    assert.ok(third.ms < 1000, `${third.ms}ms`);
  });

  test('보려는 폴더가 한도 안에 답하지 않으면 던지고, 같은 폴더를 다시 열어도 새로 읽지 않는다', async () => {
    const dir = tmp();
    let reads = 0;
    const probe = plain({
      io: {
        readDir: () => {
          reads += 1;
          return never();
        },
      },
      limits: { folder: LIMIT },
    });
    const first = Date.now();
    await assert.rejects(listFolders(dir, probe), (e: Error & { reason?: string; details?: { seconds?: number } }) => /did not answer within 0\.1 seconds/.test(e.message) && e.reason === 'folder_slow' && e.details?.seconds === 0.1);
    const ms = Date.now() - first;
    assert.ok(ms >= LIMIT - 10 && ms < 1000, `${ms}ms`);
    await assert.rejects(listFolders(dir, probe), /did not answer within/);
    assert.equal(reads, 1, '끝나지 않은 읽기를 기다리고 스레드를 하나 더 잡지 않는다');
  });

  test('SQLite 알아보기: 열 개를 찾으면 멈추고, 머리를 읽는 후보는 서른 개까지, 한도를 넘으면 그때까지 찾은 것만', async () => {
    const many = tmp();
    for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(many, `f${String(i).padStart(2, '0')}.db`), 'x');
    let reads = 0;
    const headOf = (head: (file: string) => Promise<Buffer | null>): Partial<FolderIo> => ({
      readHead: (file) => {
        reads += 1;
        return head(file);
      },
    });
    const notSqlite = await listFolders(many, plain({ io: headOf(async () => Buffer.from('x'.repeat(16))) }));
    assert.deepEqual(notSqlite.sqliteFiles, []);
    assert.equal(reads, SQLITE_CHECKS, '후보가 많아도 모두 열지 않는다');

    reads = 0;
    const allSqlite = await listFolders(many, plain({ io: headOf(async () => SQLITE) }));
    assert.deepEqual(allSqlite.sqliteFiles.map((f) => f.name), ['f00.db', 'f01.db', 'f02.db', 'f03.db', 'f04.db', 'f05.db', 'f06.db', 'f07.db', 'f08.db', 'f09.db']);
    assert.equal(reads, 10, '열 개를 찾으면 더 읽지 않는다');

    // b.sqlite 는 클라우드에만 있어 머리를 읽는 데 오래 걸리는 파일
    const cloud = tmp();
    for (const name of ['a.sqlite', 'b.sqlite', 'c.sqlite']) fs.writeFileSync(path.join(cloud, name), SQLITE);
    const slow = await timed(
      listFolders(cloud, plain({ io: { readHead: (file) => (file.endsWith('b.sqlite') ? never() : systemIo.readHead(file, 16)) }, limits: { sqlite: LIMIT } })),
    );
    assert.deepEqual(slow.value.sqliteFiles.map((f) => f.name), ['a.sqlite'], '한도 안에 알아본 파일만 알린다');
    assert.ok(slow.ms >= LIMIT - 10 && slow.ms < 1000, `${slow.ms}ms`);
  });
});
