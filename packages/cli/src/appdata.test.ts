// appdata.ts 의 시험: Store 판 앱(MSIX)이 갈라 놓은 데이터 폴더의 사본 찾기, 이 프로세스가 사본에 쓰는지 보는 표시 파일, 사람에게 전할 글(2026-12-08).
// 이 PC 에는 MSIX 로 켠 프로세스가 없어 실제 사본 쓰기는 확인하지 못한다. 임시 폴더에 LOCALAPPDATA, APPDATA, Packages\<패키지>\LocalCache\Local\aic
// 를 만들어 흉내 내고, MSIX 가 하듯 사본 쪽에 쓰는 것은 write 를 바꿔 넣어 흉내 낸다. 경로가 Windows 의 것이라 Windows 에서만 돈다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDataFolder, dataFolderNote, dataFolderWarning, storageFolderNotes } from './appdata.ts';

const windowsOnly = { skip: process.platform !== 'win32' ? 'Windows 경로의 시험' : false };
const homes: string[] = [];
after(() => {
  for (const home of homes) fs.rmSync(home, { recursive: true, force: true });
});

/** 임시 폴더에 사용자 폴더, LOCALAPPDATA, APPDATA 를 만든다. */
function fakeUser() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-appdata-'));
  homes.push(home);
  const local = path.join(home, 'AppData', 'Local');
  const roaming = path.join(home, 'AppData', 'Roaming');
  fs.mkdirSync(local, { recursive: true });
  fs.mkdirSync(roaming, { recursive: true });
  return { home, local, roaming, env: { LOCALAPPDATA: local, APPDATA: roaming } as NodeJS.ProcessEnv };
}

const probes = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith('.aic-virt-probe-')) : []);

test('사본 찾기: %LOCALAPPDATA% 아래 데이터 폴더와 같은 상대 경로가 Packages\\<패키지>\\LocalCache\\Local 아래에 있으면 사본이다', windowsOnly, () => {
  const u = fakeUser();
  const data = path.join(u.local, 'aic');
  fs.mkdirSync(data);
  const copy = path.join(u.local, 'Packages', 'X_abc', 'LocalCache', 'Local', 'aic');
  fs.mkdirSync(copy, { recursive: true });
  // 같은 이름이라도 Roaming 쪽 사본이나 다른 폴더는 아니다
  fs.mkdirSync(path.join(u.local, 'Packages', 'Y_def', 'LocalCache', 'Roaming', 'aic'), { recursive: true });
  fs.mkdirSync(path.join(u.local, 'Packages', 'Z_ghi', 'LocalCache', 'Local', 'other'), { recursive: true });
  // 패키지 폴더 아래의 파일(폴더가 아님)은 사본이 아니다
  fs.mkdirSync(path.join(u.local, 'Packages', 'W_jkl', 'LocalCache', 'Local'), { recursive: true });
  fs.writeFileSync(path.join(u.local, 'Packages', 'W_jkl', 'LocalCache', 'Local', 'aic'), '');

  const c = checkDataFolder(data, { platform: 'win32', env: u.env, home: u.home, pid: 4242 });
  assert.deepEqual(c, { data, underAppData: true, legacy: true, copies: [copy], writingTo: null, suggested: path.join(u.home, '.aic') });
  assert.deepEqual(probes(data), [], '이 프로세스는 실제 폴더에 썼고 표시 파일은 지웠다');
  assert.deepEqual(probes(copy), []);

  // 대소문자와 끝의 구분 문자가 달라도 같은 폴더다
  const shouted = `${data.toUpperCase()}\\`;
  const again = checkDataFolder(shouted, { platform: 'win32', env: u.env, home: u.home });
  assert.deepEqual([again.underAppData, again.legacy, again.copies.map((c) => c.toLowerCase())], [true, true, [copy.toLowerCase()]]);
});

test('표시 파일: 이 프로세스가 쓴 파일이 사본 쪽에 나타나면 사본에 쓰는 프로세스다. 보고 나면 지운다', windowsOnly, () => {
  const u = fakeUser();
  const data = path.join(u.local, 'aic');
  fs.mkdirSync(data);
  const copy = path.join(u.local, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Local', 'aic');
  fs.mkdirSync(copy, { recursive: true });
  const written: string[] = [];
  // MSIX 가 하듯 데이터 폴더에 쓴 파일을 사본 쪽에 둔다
  const msixWrite = (file: string) => {
    written.push(file);
    fs.writeFileSync(path.join(copy, path.basename(file)), '');
  };
  const c = checkDataFolder(data, { platform: 'win32', env: u.env, home: u.home, pid: 77, write: msixWrite });
  assert.deepEqual(written, [path.join(data, '.aic-virt-probe-77')], '데이터 폴더에 이 프로세스 번호를 붙인 표시 파일을 쓴다');
  assert.equal(c.writingTo, copy);
  assert.deepEqual(probes(copy), [], '사본 쪽의 표시 파일도 지운다');
  assert.deepEqual(probes(data), []);
  assert.match(dataFolderWarning(c)!, new RegExp(`This program itself is using the copy at ${copy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`));

  // 표시 파일을 쓰지 못해도(데이터 폴더가 없거나 쓸 수 없다) 던지지 않고 모르는 채로 둔다
  const failing = checkDataFolder(data, { platform: 'win32', env: u.env, home: u.home, write: () => { throw new Error('EPERM'); } });
  assert.deepEqual([failing.copies, failing.writingTo], [[copy], null]);
  const missing = path.join(u.local, 'not-yet');
  fs.mkdirSync(path.join(u.local, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Local', 'not-yet'), { recursive: true });
  const noFolder = checkDataFolder(missing, { platform: 'win32', env: u.env, home: u.home });
  assert.equal(noFolder.writingTo, null);
  assert.equal(fs.existsSync(missing), false, '데이터 폴더를 만들지 않는다');
});

test('사본이 없으면 표시 파일을 쓰지 않는다. 사본에 쓰는 프로세스가 그 쓰기로 사본 폴더를 새로 만들기 때문이다', windowsOnly, () => {
  const u = fakeUser();
  const data = path.join(u.local, 'aic');
  fs.mkdirSync(data);
  fs.mkdirSync(path.join(u.local, 'Packages', 'X_abc', 'LocalCache', 'Local'), { recursive: true });
  const written: string[] = [];
  const c = checkDataFolder(data, { platform: 'win32', env: u.env, home: u.home, write: (f) => written.push(f) });
  assert.deepEqual([c.underAppData, c.legacy, c.copies, c.writingTo], [true, true, [], null]);
  assert.deepEqual(written, []);
});

test('%APPDATA% 아래 데이터 폴더는 LocalCache\\Roaming 아래의 사본을 찾는다', windowsOnly, () => {
  const u = fakeUser();
  const data = path.join(u.roaming, 'aic-roam');
  fs.mkdirSync(data);
  const copy = path.join(u.local, 'Packages', 'Y_def', 'LocalCache', 'Roaming', 'aic-roam');
  fs.mkdirSync(copy, { recursive: true });
  fs.mkdirSync(path.join(u.local, 'Packages', 'Z_ghi', 'LocalCache', 'Local', 'aic-roam'), { recursive: true });
  const c = checkDataFolder(data, { platform: 'win32', env: u.env, home: u.home });
  assert.deepEqual([c.underAppData, c.legacy, c.copies], [true, false, [copy]]);
});

test('Packages 를 읽지 못하거나 없으면 조용히 사본이 없는 것으로 본다', windowsOnly, () => {
  const u = fakeUser();
  const data = path.join(u.local, 'aic');
  fs.mkdirSync(data);
  // 없다
  assert.deepEqual(checkDataFolder(data, { platform: 'win32', env: u.env, home: u.home }).copies, []);
  // 폴더가 아니라 읽을 수 없다(readdir 가 ENOTDIR 로 실패한다)
  fs.writeFileSync(path.join(u.local, 'Packages'), '');
  const c = checkDataFolder(data, { platform: 'win32', env: u.env, home: u.home });
  assert.deepEqual([c.underAppData, c.legacy, c.copies, c.writingTo], [true, true, [], null]);
  assert.equal(dataFolderWarning(c), null);
});

test('AppData 밖이거나 Windows 가 아니면 아무것도 보지 않는다', () => {
  const written: string[] = [];
  const write = (f: string) => written.push(f);
  const outside = checkDataFolder('D:\\aic-data', { platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, home: 'C:\\Users\\a', write });
  assert.deepEqual([outside.underAppData, outside.legacy, outside.copies, outside.writingTo], [false, false, [], null]);
  // %USERPROFILE%\.aic 는 AppData 밖이다
  assert.equal(checkDataFolder('C:\\Users\\a\\.aic', { platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, home: 'C:\\Users\\a', write }).underAppData, false);
  // 이름이 AppData\Local 로 시작하기만 하는 다른 폴더도 아니다
  assert.equal(checkDataFolder('C:\\Users\\a\\AppData\\LocalLow\\aic', { platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, home: 'C:\\Users\\a', write }).underAppData, false);
  assert.equal(checkDataFolder('/home/a/.aic', { platform: 'linux', env: {}, home: '/home/a', write }).underAppData, false);
  assert.deepEqual(written, []);
  assert.equal(dataFolderNote(outside), null);
});

test('사람에게 전할 글: 사본이 있으면 문제 한 문장과 옮기는 차례, 옛 폴더만이면 짧은 권유, 둘 다 아니면 없다', () => {
  const base = { data: 'C:\\Users\\a\\AppData\\Local\\aic', underAppData: true, legacy: true, copies: [] as string[], writingTo: null, suggested: 'C:\\Users\\a\\.aic' };
  const copy = 'C:\\Users\\a\\AppData\\Local\\Packages\\Claude_pzs8sxrjxfjjc\\LocalCache\\Local\\aic';
  const warning = dataFolderWarning({ ...base, copies: [copy] })!;
  assert.ok(warning.startsWith(`The data folder ${base.data} is under AppData, and a Microsoft Store app keeps a separate copy of it at ${copy}, so `), warning);
  for (const step of ['open PowerShell from the Start menu, not a terminal inside a chat app, and run aic stop', 'back up the data folder and the copy folder', `move the data folder to ${base.suggested}`, 'set the environment variable AIC_HOME to a folder outside AppData', 'quit all chat apps and start them again']) {
    assert.ok(warning.includes(step), step);
  }
  assert.doesNotMatch(warning, /This program itself/, '이 프로세스가 사본에 쓰는지 모르면 적지 않는다');
  assert.ok(!warning.includes('\n'), '로그에 한 줄로 남는다');
  assert.doesNotMatch(warning, /[—·]/);
  assert.match(dataFolderWarning({ ...base, copies: [copy, `${copy}2`] })!, /Microsoft Store apps keep separate copies of it at .+aic, .+aic2, so /);
  // 로그와 aic status 에 적는 글은 사본이 있으면 같은 글이다
  assert.equal(dataFolderNote({ ...base, copies: [copy] }), warning);

  // 사본이 없으면 start_work 에 싣지 않는다. 옛 폴더를 쓰는 중이면 로그와 aic status 에만 짧게 권한다
  assert.equal(dataFolderWarning(base), null);
  const note = dataFolderNote(base)!;
  assert.equal(note, `The data folder ${base.data} is under AppData, where chat apps installed from the Microsoft Store can keep a separate copy of it. Moving it to ${base.suggested} is recommended: run aic stop in PowerShell from the Start menu, move the folder, then start the chat apps again.`);
  assert.doesNotMatch(note, /[—·]/);
  // AppData 아래라도 옛 폴더가 아니고 사본이 없으면(시험의 임시 폴더 같은 것) 아무것도 적지 않는다
  assert.equal(dataFolderNote({ ...base, data: 'C:\\Users\\a\\AppData\\Local\\Temp\\aic-x', legacy: false }), null);
});

test('등록한 SQLite 저장소와 --db 의 파일이 AppData 아래면 막지 않고 알린다. 사본이 있으면 그것까지 적고, 표시 파일은 쓰지 않는다(rawdev 2026-12-08)', windowsOnly, () => {
  const u = fakeUser();
  const data = path.join(u.home, '.aic');
  fs.mkdirSync(data);
  const written: string[] = [];
  const o = { platform: 'win32' as const, env: u.env, home: u.home, write: (file: string) => void written.push(file) };
  // 목록이 없으면 알릴 것이 없다
  assert.deepEqual(storageFolderNotes(data, o), []);

  const plain = path.join(u.roaming, 'my-works');
  const split = path.join(u.local, 'Team');
  const low = path.join(u.home, 'AppData', 'LocalLow', 'aic-low');
  const outside = path.join(u.home, 'Documents', 'aic-works');
  for (const dir of [plain, split, low, outside]) fs.mkdirSync(dir, { recursive: true });
  const copy = path.join(u.local, 'Packages', 'Claude_x', 'LocalCache', 'Local', 'Team');
  fs.mkdirSync(copy, { recursive: true });
  fs.writeFileSync(
    path.join(data, 'storages.json'),
    JSON.stringify({
      storages: [
        { name: 'Plain', kind: 'sqlite', folder: plain, prefix: 's1' },
        { name: 'Split', kind: 'sqlite', folder: split.toUpperCase(), prefix: 's2' },
        { name: 'Low', kind: 'sqlite', folder: low, prefix: 's3' },
        { name: 'Outside', kind: 'sqlite', folder: outside, prefix: 's4' },
        { name: 'Company', kind: 'postgres', prefix: 'p1' },
        { name: 'Broken', kind: 'sqlite', prefix: 's5' },
      ],
      prefixes: {},
    }),
  );
  const notes = storageFolderNotes(data, o);
  assert.equal(notes.length, 3, notes.join('\n'));
  assert.equal(
    notes[0],
    `The folder ${plain} of storage "Plain" is under AppData, where chat apps installed from the Microsoft Store can keep a separate copy of it. Moving it outside AppData is recommended: run aic stop in PowerShell from the Start menu, then move the folder outside AppData, start AIC, and on the storage screen remove "Plain" from the list and add the moved folder.`,
  );
  // 대소문자가 달라도 AppData 아래이고, 같은 상대 경로의 사본이 있으면 2.2 와 같은 글이다
  assert.ok(notes[1].startsWith(`The folder ${split.toUpperCase()} of storage "Split" is under AppData, and a Microsoft Store app keeps a separate copy of it at `), notes[1]);
  assert.ok(notes[1].toLowerCase().includes(copy.toLowerCase()), notes[1]);
  for (const step of ['run aic stop', 'back up the folder and the copy folder', 'remove "Split" from the list and add the moved folder']) assert.ok(notes[1].includes(step), step);
  // %LOCALAPPDATA%, %APPDATA% 가 아닌 AppData 아래(LocalLow)도 알린다
  assert.ok(notes[2].startsWith(`The folder ${low} of storage "Low" is under AppData, where`), notes[2]);
  for (const note of notes) {
    assert.ok(!note.includes('\n'));
    assert.doesNotMatch(note, /[—·]/);
  }
  assert.deepEqual(written, [], '저장소 폴더에는 표시 파일을 쓰지 않는다');

  // --db 로 준 SQLite 파일의 폴더도 본다. AppData 밖, 서버 DB, 메모리는 알리지 않는다
  const db = storageFolderNotes(data, { ...o, db: `sqlite:${path.join(u.local, 'db', 'aic.sqlite')}` });
  assert.equal(db.length, 4);
  assert.ok(db[3].startsWith(`The folder ${path.join(u.local, 'db')} of the database file given with --db is under AppData, where`), db[3]);
  assert.ok(db[3].includes('start AIC with --db pointing to the new place'), db[3]);
  for (const other of [`sqlite:${path.join(outside, 'aic.sqlite')}`, 'sqlite::memory:', 'postgres://u@h/db']) assert.equal(storageFolderNotes(data, { ...o, db: other }).length, 3, other);

  // 목록이 깨졌으면 그 몫은 없다. Windows 가 아니면 보지 않는다
  fs.writeFileSync(path.join(data, 'storages.json'), '{broken');
  assert.deepEqual(storageFolderNotes(data, o), []);
  assert.deepEqual(storageFolderNotes(data, { ...o, platform: 'linux', db: `sqlite:${path.join(u.local, 'aic.sqlite')}` }), []);
});
