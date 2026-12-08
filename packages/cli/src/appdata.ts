// Microsoft Store 판 앱(MSIX)이 갈라 놓은 데이터 폴더를 알린다(2026-12-08).
// 다른 PC(Windows 11)에서 Claude 데스크톱을 Store 방식(MSIX)으로 설치해 썼다. MSIX 앱과 그 앱이 띄운 프로세스(대화창이 켜는 aic bridge, 그
// bridge 가 뒤에서 켠 코어)는 %USERPROFILE%\AppData 아래에 쓰는 파일을 실제 폴더가 아니라 앱 전용 사본 %LOCALAPPDATA%\Packages\<패키지>\LocalCache\Local
// (Roaming 은 LocalCache\Roaming) 아래에 쓰고, 읽을 때는 사본에 있는 파일은 사본을, 없는 파일은 실제 폴더를 읽는다. 옛 기본 데이터 폴더
// %LOCALAPPDATA%\aic 가 그렇게 갈라져 Claude 쪽은 aic.sqlite, keys.json, core.log 를 사본에서, run.json 과 -wal, -shm 은 실제 폴더에서 읽었다.
// 사본의 aic.sqlite 가 실제 폴더의 -wal 과 섞여 손상됐고(추정), bridge 는 실제 run.json 의 코어(Codex 가 켠 것)에 사본의 키로 붙다가 401 을 받았다.
// 그래서 기본 데이터 폴더를 AppData 밖으로 옮기고(paths.ts 의 defaultDataDir), 데이터 폴더가 AppData 아래이면
// 1. 같은 상대 경로의 사본이 패키지 폴더 아래에 있는지 본다. Packages 폴더를 읽지 못하면 조용히 없음으로 본다.
// 2. 사본이 있으면 데이터 폴더에 작은 표시 파일을 써 보고 사본 쪽에 나타나는지로 이 프로세스가 사본에 쓰는지 본다. 이 PC 에는 MSIX 로 켠
//    프로세스가 없어 실제로는 확인하지 못했고, 시험은 임시 폴더로 흉내 낸다. 표시 파일을 쓰거나 지우지 못해도 아무것도 멈추지 않는다.
// 3. 사람에게 무엇이 문제인지와 옮기는 차례를 알린다(코어 시작 로그, aic status, start_work 의 data_folder_warning, bridge 가 코어를 켜지 못한 글).
// 자동으로 옮기지 않는다. MSIX 앱 안에서 옮기면 사본과 실제 폴더가 섞인 내용을 옮기게 되기 때문이다. 옮기기는 사람이 일반 터미널에서 한다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { systemProbe, underAppData } from '../../core/src/store/folders.ts';
import { legacyDataDir } from './paths.ts';

export interface DataFolderCheck {
  /** 본 데이터 폴더(절대 경로). */
  data: string;
  /** Windows 에서 데이터 폴더가 %LOCALAPPDATA% 나 %APPDATA% 아래다. 아니면 나머지 칸은 비어 있다. */
  underAppData: boolean;
  /** 옛 기본 데이터 폴더(%LOCALAPPDATA%\aic)를 쓰는 중이다. */
  legacy: boolean;
  /** 같은 상대 경로가 있는 Store 판 앱의 사본 폴더. */
  copies: string[];
  /** 이 프로세스가 쓴 표시 파일이 나타난 사본 폴더. 이 프로세스가 그 사본에 쓰고 있다는 뜻이다. 보지 않았거나 나타나지 않았으면 null 이다. */
  writingTo: string | null;
  /** 옮길 곳(%USERPROFILE%\.aic). */
  suggested: string;
}

export interface DataFolderProbe {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** 표시 파일의 이름에 붙이는 번호. 빼면 이 프로세스의 번호다. */
  pid?: number;
  /** 표시 파일을 쓰는 방법. 시험은 MSIX 가 하듯 사본 쪽에 쓰도록 바꿔 넣는다. */
  write?: (file: string) => void;
  /** false 면 사본을 찾기만 하고 표시 파일을 쓰지 않는다. 사람이 고른 저장소 폴더처럼 이 프로세스가 사본에 쓰는지까지 볼 까닭이 없는 곳이다. */
  probe?: boolean;
}

/** dir 가 root 아래이면 root 기준 상대 경로, 아니면 null. path.win32.relative 는 대소문자를 가리지 않고 견준다. */
function under(root: string, dir: string): string | null {
  const rel = path.win32.relative(path.win32.resolve(root), dir);
  if (rel === '' || path.win32.isAbsolute(rel) || rel.split('\\')[0] === '..') return null;
  return rel;
}

function isDir(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 데이터 폴더에 표시 파일을 쓰고 사본 폴더 가운데 그 파일이 나타난 곳을 돌려준다. 보고 나면 지운다. 사본에 쓰는 프로세스가 데이터 폴더의 것을
 * 지우면 사본의 것이 지워지지만, 사본 쪽 경로로도 한 번 더 지운다. 쓰지 못하면(폴더가 아직 없거나 쓸 수 없다) 모르는 채로 null 이다.
 */
function probe(dir: string, copies: string[], pid: number, write: (file: string) => void): string | null {
  const name = `.aic-virt-probe-${pid}`;
  const file = path.win32.join(dir, name);
  try {
    write(file);
  } catch {
    return null;
  }
  const found = copies.find((copy) => fs.existsSync(path.win32.join(copy, name))) ?? null;
  for (const f of found ? [file, path.win32.join(found, name)] : [file]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {
      // 지우지 못해도 그대로 둔다. 다음에 같은 번호의 프로세스가 덮어쓴다
    }
  }
  return found;
}

/**
 * 데이터 폴더가 Store 판 앱의 사본으로 갈라졌는지 본다(이 파일의 첫 주석). Windows 가 아니거나 AppData 아래가 아니면 아무것도 보지 않는다.
 * 사본이 있을 때만 표시 파일을 쓴다. 사본이 없을 때 쓰면 사본에 쓰는 프로세스가 그 쓰기로 사본 폴더를 새로 만들기 때문이다. 던지지 않는다.
 */
export function checkDataFolder(data: string, o: DataFolderProbe = {}): DataFolderCheck {
  const platform = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  const home = o.home ?? os.homedir();
  const p = path.win32;
  const none: DataFolderCheck = { data, underAppData: false, legacy: false, copies: [], writingTo: null, suggested: p.join(home, '.aic') };
  if (platform !== 'win32') return none;
  try {
    const dir = p.resolve(data);
    const local = env.LOCALAPPDATA ?? p.join(home, 'AppData', 'Local');
    const roaming = env.APPDATA ?? p.join(home, 'AppData', 'Roaming');
    const inLocal = under(local, dir);
    const inRoaming = inLocal === null ? under(roaming, dir) : null;
    const rel = inLocal ?? inRoaming;
    if (rel === null) return { ...none, data: dir };
    const check: DataFolderCheck = { ...none, data: dir, underAppData: true, legacy: p.resolve(legacyDataDir(env, home)).toLowerCase() === dir.toLowerCase() };
    // 사본 폴더 안을 데이터 폴더로 준 것이면 찾을 사본이 없다
    if (inLocal !== null && inLocal.split('\\')[0].toLowerCase() === 'packages') return check;
    const packages = p.join(local, 'Packages');
    let names: string[];
    try {
      names = fs.readdirSync(packages);
    } catch {
      // Packages 폴더가 없거나 읽지 못한다. 사본이 없는 것으로 본다
      return check;
    }
    const copies = names.map((name) => p.join(packages, name, 'LocalCache', inLocal !== null ? 'Local' : 'Roaming', rel)).filter(isDir);
    if (copies.length === 0) return check;
    if (o.probe === false) return { ...check, copies };
    const write = o.write ?? ((file: string) => fs.writeFileSync(file, ''));
    return { ...check, copies, writingTo: probe(dir, copies, o.pid ?? process.pid, write) };
  } catch {
    return none;
  }
}

function copiesText(copies: string[]): string {
  return copies.length === 1 ? `a Microsoft Store app keeps a separate copy of it at ${copies[0]}` : `Microsoft Store apps keep separate copies of it at ${copies.join(', ')}`;
}

/**
 * 사본이 있을 때 사람에게 전할 글(한 줄, 영어). 무엇이 문제인지 한 문장과 옮기는 차례다. 사본이 없으면 null 이다. 경로만 담고 키나 비밀값은
 * 담지 않는다. start_work 의 data_folder_warning, 코어 시작 로그, aic status, bridge 와 aic open 이 코어를 켜지 못한 글이 같은 글을 쓴다.
 */
export function dataFolderWarning(c: DataFolderCheck): string | null {
  if (c.copies.length === 0) return null;
  return [
    `The data folder ${c.data} is under AppData, and ${copiesText(c.copies)}, so chat apps installed from the Microsoft Store and the programs they start can read and write different files than the core, which can break the database.`,
    ...(c.writingTo ? [`This program itself is using the copy at ${c.writingTo}.`] : []),
    `To fix it: 1) open PowerShell from the Start menu, not a terminal inside a chat app, and run aic stop; 2) back up the data folder and the copy folder; 3) move the data folder to ${c.suggested}, or set the environment variable AIC_HOME to a folder outside AppData; 4) quit all chat apps and start them again.`,
  ].join(' ');
}

/**
 * 코어 시작 로그와 aic status 에 적는 글. 사본이 있으면 dataFolderWarning 이고, 사본이 없어도 옛 기본 폴더를 쓰는 중이면 옮기기를 권하는
 * 짧은 글이다(start_work 에는 사본이 있을 때만 싣는다). 둘 다 아니면 null 이다.
 */
export function dataFolderNote(c: DataFolderCheck): string | null {
  const warning = dataFolderWarning(c);
  if (warning) return warning;
  if (!c.legacy) return null;
  return `The data folder ${c.data} is under AppData, where chat apps installed from the Microsoft Store can keep a separate copy of it. Moving it to ${c.suggested} is recommended: run aic stop in PowerShell from the Start menu, move the folder, then start the chat apps again.`;
}

/**
 * 데이터 폴더의 기본 저장소가 아닌 SQLite 저장소가 AppData 아래에 있으면 알리는 글들(rawdev 2026-12-08). storages.json 에 등록된 SQLite
 * 저장소의 폴더와 --db 로 준 SQLite 파일의 폴더를 본다. 새로 더하는 폴더는 코어가 appdata_folder 로 거절하지만(core/src/store/storages.ts),
 * 그 전에 등록한 저장소는 사람이 작업을 잃은 것처럼 보이지 않게 그대로 열고, 코어 시작 로그와 aic status 에 이 글을 적는다. --db 도 거절하지
 * 않고 알리기만 한다. 사본은 찾기만 하고 표시 파일은 쓰지 않는다. 목록을 읽지 못하면 그 몫은 없다. 던지지 않는다.
 */
export function storageFolderNotes(data: string, o: DataFolderProbe & { db?: string } = {}): string[] {
  const platform = o.platform ?? process.platform;
  if (platform !== 'win32') return [];
  const probe = { ...systemProbe(), platform, env: o.env ?? process.env, home: o.home ?? os.homedir() };
  const notes: string[] = [];
  const add = (subject: string, folder: string, move: string) => {
    if (!underAppData(folder, probe)) return;
    const c = checkDataFolder(folder, { ...o, probe: false });
    notes.push(
      c.copies.length > 0
        ? `${subject} is under AppData, and ${copiesText(c.copies)}, so chat apps installed from the Microsoft Store and the programs they start can read and write different files than the core, which can break the database. To fix it: 1) open PowerShell from the Start menu, not a terminal inside a chat app, and run aic stop; 2) back up the folder and the copy folder; 3) ${move}.`
        : `${subject} is under AppData, where chat apps installed from the Microsoft Store can keep a separate copy of it. Moving it outside AppData is recommended: run aic stop in PowerShell from the Start menu, then ${move}.`,
    );
  };
  try {
    const c = JSON.parse(fs.readFileSync(path.join(data, 'storages.json'), 'utf8')) as { storages?: { name?: unknown; kind?: unknown; folder?: unknown }[] };
    for (const s of Array.isArray(c.storages) ? c.storages : []) {
      if (s?.kind !== 'sqlite' || typeof s.folder !== 'string' || typeof s.name !== 'string') continue;
      add(`The folder ${path.win32.resolve(s.folder)} of storage "${s.name}"`, s.folder, `move the folder outside AppData, start AIC, and on the storage screen remove "${s.name}" from the list and add the moved folder`);
    }
  } catch {
    // 목록이 없거나 읽지 못한다. 등록한 저장소가 없는 것으로 본다
  }
  const file = o.db?.startsWith('sqlite:') ? o.db.slice('sqlite:'.length) : '';
  if (file && file !== ':memory:') {
    const dir = path.win32.dirname(path.win32.resolve(file));
    add(`The folder ${dir} of the database file given with --db`, dir, 'move the database file and the files next to it outside AppData, and start AIC with --db pointing to the new place');
  }
  return notes;
}
