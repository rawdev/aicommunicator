// 켜진 코어를 찾고, 뒤에서 켜고, 끄는 일(035 4절). 켠 코어는 데이터 폴더에 run.json 을 쓴다.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { assertDataWritable } from '../../core/src/data-folder.ts';
import { checkDataFolder, dataFolderWarning } from './appdata.ts';
import type { Layout } from './paths.ts';
import { alive, ALREADY_STARTING_EXIT, startingPid } from './start-lock.ts';

export interface RunInfo {
  pid: number;
  port: number;
  /** http://127.0.0.1:<port> */
  url: string;
  data: string;
  version: string;
  startedAt: string;
  /** origin 은 설치 패키지에 든 것(bundled)인지 사람이 설치한 것(installed)인지다(036 7절 6번). */
  plugins: { id: string; version: string; title?: string; origin?: 'bundled' | 'installed' }[];
  /** 지금 192.168.0.0/16 의 연결도 받는다(install-and-cli.md 12절). 켜고 끌 때마다 코어가 고친다(updateRun). url 은 그래도 127.0.0.1 이다. 이 컴퓨터만이면 없다. */
  lan?: boolean;
  /**
   * 켤 때의 저장소 플러그인 알림(영어 글). 받지 못한 것, 저장소에 적힌 곳이 이 컴퓨터의 등록 사이트가 아니라 받지 않은 것(곳과 명령), sha256 이 다른
   * 것이다(plugin-source-updates 4절). aic status 가 보인다. 없으면 칸이 없다.
   */
  pluginNotes?: string[];
}

export interface Keys {
  human: string;
  ai: string;
}

export const runFile = (data: string) => path.join(data, 'run.json');
export const keysFile = (data: string) => path.join(data, 'keys.json');
export const logFile = (data: string) => path.join(data, 'core.log');

export function readKeys(data: string): Keys | null {
  try {
    return JSON.parse(fs.readFileSync(keysFile(data), 'utf8')) as Keys;
  } catch {
    return null;
  }
}

export function readRun(data: string): RunInfo | null {
  try {
    return JSON.parse(fs.readFileSync(runFile(data), 'utf8')) as RunInfo;
  } catch {
    return null;
  }
}

export function writeRun(info: RunInfo): void {
  fs.writeFileSync(runFile(info.data), JSON.stringify(info, null, 2));
}

/**
 * 도는 동안 run.json 을 고친다(내부망 연결). 다른 프로세스가 언제든 읽으므로 옆에 쓴 뒤 이름을 바꿔 넣는다. 반쯤 쓴 것을 읽으면 코어가 꺼진 줄 알고 하나 더
 * 켤 수 있다. Windows 에서는 읽는 프로세스가 있으면 바꾸지 못할 때가 있어 잠깐씩 기다려 다시 한다. 이 코어가 쓴 run.json 이 아니거나 없으면(끄는 중)
 * 건드리지 않고 false 를 돌려준다. 끝내 쓰지 못하면 던진다.
 */
export async function updateRun(info: RunInfo, tries = 20): Promise<boolean> {
  const file = runFile(info.data);
  const tmp = `${file}.${info.pid}.tmp`;
  for (let left = tries; ; left--) {
    try {
      const now = JSON.parse(fs.readFileSync(file, 'utf8')) as RunInfo;
      if (now.pid !== info.pid || now.startedAt !== info.startedAt) return false;
      fs.writeFileSync(tmp, JSON.stringify(info, null, 2));
      fs.renameSync(tmp, file);
      return true;
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      if (!fs.existsSync(file)) return false;
      if (left <= 1) throw e;
    }
    await sleep(50);
  }
}

/** 이 프로세스가 쓴 run.json 일 때만 지운다. */
export function removeRun(data: string, pid = process.pid): void {
  const info = readRun(data);
  if (info && info.pid === pid) fs.rmSync(runFile(data), { force: true });
}

/**
 * 키를 단 요청에 코어가 답하는가. ok 는 그 키로 답했다. refused 는 답했지만 그 키를 거절했다(401, 403). 다른 데이터 폴더로 켠 코어이거나 Store 판
 * 앱이 갈라 놓은 사본의 키다(2026-12-08, appdata.ts). none 은 답이 없거나 다른 프로그램이 같은 포트를 쓴다. 전에는 거절도 none 과 같게 보아서,
 * bridge 가 꺼진 줄 알고 새 코어를 켰고 그 코어가 손상된 사본을 열다가 끝났다.
 */
export type Reach = 'ok' | 'refused' | 'none';

export async function reachable(url: string, key: string): Promise<Reach> {
  try {
    const res = await fetch(`${url}/api/capabilities`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(2000) });
    if (res.ok) return 'ok';
    return res.status === 401 || res.status === 403 ? 'refused' : 'none';
  } catch {
    return 'none';
  }
}

/** 답한 코어가 알린 자기 프로세스 번호(GET /api/process). 그 주소가 없는 옛 코어이거나 답하지 않으면 null 이다. */
export async function corePid(url: string, key: string): Promise<number | null> {
  try {
    const res = await fetch(`${url}/api/process`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(2000) });
    if (!res.ok) return null;
    const pid = ((await res.json()) as { pid?: unknown }).pid;
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export interface Network {
  /** 내부망 연결을 켰는가(install-and-cli.md 12절). */
  lan: boolean;
  port: number;
  /** 지금 연결을 받는 이 컴퓨터의 192.168 주소. */
  addresses: string[];
  /** 열지 못한 주소와 까닭의 코드. 옛 코어는 주지 않는다. */
  problems: { address: string; code: string }[];
}

/**
 * 켜진 코어의 내부망 연결(GET /api/network). on 을 주면 켜거나 끄고(POST) 바뀌었는지(changed)를 함께 돌려준다. 이 주소를 모르는 옛 코어면 null 이다.
 * 옛 코어 가운데 --lan 을 아는 것은 읽기에만 답한다. 답하지 않으면 던진다.
 */
export async function network(url: string, key: string, on?: boolean): Promise<(Network & { changed?: boolean }) | null> {
  const res = await fetch(`${url}/api/network`, {
    ...(on === undefined ? {} : { method: 'POST', body: JSON.stringify({ on }) }),
    headers: { authorization: `Bearer ${key}`, ...(on === undefined ? {} : { 'content-type': 'application/json' }) },
    signal: AbortSignal.timeout(on === undefined ? 2000 : 10_000),
  });
  if (res.status === 404 || res.status === 405) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const r = (await res.json()) as { ok?: boolean; summary?: string } & Partial<Network> & { changed?: boolean };
  if (r.ok === false) throw new Error(r.summary ?? 'The core refused the request');
  return { lan: r.lan === true, port: r.port ?? 0, addresses: r.addresses ?? [], problems: r.problems ?? [], ...(r.changed === undefined ? {} : { changed: r.changed }) };
}

export interface Status {
  /** run.json 의 코어가 답한다. */
  running: boolean;
  info: RunInfo | null;
  /**
   * run.json 의 주소에서 이 데이터 폴더의 키로 답한 코어가 알린 자기 프로세스 번호. 답하지 않거나 번호를 알리지 않는 옛 코어면 null 이다.
   * run.json 의 pid 와 다르면 run.json 은 낡은 것이다. 그때 running 은 false 다(run.json 없이 main.ts 로 켠 코어와 같게 본다).
   */
  answered: number | null;
  /**
   * run.json 의 주소에서 코어가 답했지만 이 데이터 폴더의 키를 거절했다(reachable 의 refused). 그때 running 은 false 다. 그 코어는 켜져 있으므로
   * 꺼진 것으로 보고 새로 켜지 않는다(KeyRefusedError).
   */
  refused: boolean;
}

/** run.json 은 있는데 그 주소에서 다른 프로세스의 코어가 답한다(run.json 이 낡았다). */
export function staleRun(st: Status): boolean {
  return !st.running && st.info !== null && st.answered !== null && st.answered !== st.info.pid;
}

export async function status(data: string): Promise<Status> {
  const info = readRun(data);
  const keys = readKeys(data);
  if (!info || !keys) return { running: false, info, answered: null, refused: false };
  const reach = await reachable(info.url, keys.human);
  if (reach !== 'ok') return { running: false, info, answered: null, refused: reach === 'refused' };
  // run.json 의 프로세스가 끝난 뒤 다른 코어가 같은 주소에서 같은 키로 답할 수 있다(2026-11-30, 소스의 main.ts 로 켠 코어).
  // 그 코어가 알린 번호가 run.json 과 다르면 run.json 의 코어가 아니다. 번호를 알리지 않는 옛 코어면 전처럼 run.json 의 코어로 본다
  const answered = await corePid(info.url, keys.human);
  return { running: answered === null || answered === info.pid, info, answered, refused: false };
}

/**
 * 코어가 답하는데 이 데이터 폴더의 키를 거절할 때의 오류(2026-12-08). 꺼져 있으면 켜는 곳(bridge 의 coreUrl, aic open 의 ensureRunning, aic start,
 * 뒤에서 켜기)은 새 코어를 켜지 않고 이 오류를 낸다. 데이터 폴더가 Store 판 앱의 사본으로 갈라졌으면 그 안내를 붙인다(appdata.ts).
 */
export class KeyRefusedError extends Error {
  constructor(
    readonly url: string,
    readonly data: string,
  ) {
    const warning = dataFolderWarning(checkDataFolder(data));
    super(
      [
        `The core at ${url} answers, but it does not accept the connection ID of this data folder (${data}), so a new core was not started.`,
        'It may be a core started with a different data folder, or a Microsoft Store chat app may be using its own copy of this data folder. Stop that core where it was started, or make it use the same data folder.',
        ...(warning ? [warning] : []),
      ].join('\n'),
    );
    this.name = 'KeyRefusedError';
  }
}

/**
 * 새 코어를 켜기 전에 본다. run.json 의 주소나 켤 포트에서 코어가 답하는데 이 데이터 폴더의 키를 거절하면 KeyRefusedError 를 던진다. 그 코어를
 * 그대로 두고 새 코어를 켜면 한 데이터 폴더에 코어가 둘이 되거나, 사본의 키로 거절당한 Store 판 앱 쪽이 사본의 저장소를 연다(2026-12-08).
 * 포트 0 은 빈 포트를 고르라는 뜻이라 묻지 않는다.
 */
export async function refuseIfKeyRejected(data: string, port: number): Promise<void> {
  const st = await status(data);
  if (st.refused && st.info) throw new KeyRefusedError(st.info.url, data);
  const keys = readKeys(data);
  const direct = `http://127.0.0.1:${port}`;
  if (keys && port !== 0 && direct !== st.info?.url && (await reachable(direct, keys.human)) === 'refused') throw new KeyRefusedError(direct, data);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 뒤에서 도는 코어의 프로세스를 켠다. 데이터 폴더는 이미 있어야 한다. */
function spawnCore(l: Layout, data: string, port: number, extra: string[]): ChildProcess {
  const log = fs.openSync(logFile(data), 'a');
  try {
    return spawn(process.execPath, [...l.nodeArgs, 'start', '--port', String(port), '--data', data, '--log-file', logFile(data), ...extra], {
      detached: true,
      stdio: ['ignore', log, log],
      windowsHide: true,
    });
  } finally {
    fs.closeSync(log);
  }
}

/**
 * 코어를 뒤에서 켜고 답할 때까지 기다린다. 기록은 데이터 폴더의 core.log 에 남는다. --log-file 로 그 파일을 코어에 알린다. 코어는 줄마다 시각을
 * 붙여 그 파일에 쓰고, 켤 때와 끝날 때의 줄을 남기며, AI 의 start_work 에 그 파일을 알린다(core-log.ts, rawdev 2026-12-04). 표준 출력과
 * 표준 오류도 같은 파일로 열어 두어, 코어가 감싸지 못하는 Node 의 치명적인 오류도 그 파일에 남는다.
 * 이 데이터 폴더의 키를 거절하는 코어가 답하면 켜지 않는다(refuseIfKeyRejected). 켜지 못하면 데이터 폴더가 Store 판 앱의 사본으로 갈라졌을 때
 * 그 안내를 오류 글에 붙인다(appdata.ts).
 * 다른 프로세스가 이미 켜고 있으면 새로 켜지 않고 그 코어를 기다린다(start-lock.ts). 켜는 중인 동안은 waitMs 가 지나도 startingMs 까지 기다린다.
 * 그 프로세스가 켜지 못하고 끝나면 이곳에서 한 번 켜 본다. 기다리던 여럿이 차례로 켜 보며 까닭을 늦게 알리지 않게, 그것도 안 되면 그만둔다.
 * bridge 가 켜다 실패하면 이 글을 표준 오류(처음 붙을 때)나 JSON-RPC 오류(다시 붙을 때)로 대화창에 낸다.
 */
export async function startBackground(l: Layout, data: string, port: number, extra: string[] = [], waitMs = 30_000, startingMs = 180_000): Promise<RunInfo> {
  return (await startOrJoin(l, data, port, extra, waitMs, startingMs)).info;
}

/** startBackground 와 같고, 답한 코어를 이 부름이 켰는지(started)를 함께 돌려준다. 아니면 다른 프로세스가 켠 코어라 extra 가 쓰이지 않았다. */
export async function startOrJoin(l: Layout, data: string, port: number, extra: string[] = [], waitMs = 30_000, startingMs = 180_000): Promise<{ info: RunInfo; started: boolean }> {
  await refuseIfKeyRejected(data, port);
  // 이 프로세스가 데이터 폴더에 쓰지 못하면(Codex 의 샌드박스 같은 것) core.log 를 열다 EPERM 으로 끝나지 않고 무엇을 하면 되는지 적은 글로
  // 멈춘다(2026-12-08, core/src/data-folder.ts). bridge 는 이 글을 대화창에 낸다
  assertDataWritable(data);
  fs.mkdirSync(data, { recursive: true });
  let child: ChildProcess | null = null;
  let exited: number | null = null;
  let deadline = Date.now() + waitMs;
  const hardDeadline = Date.now() + startingMs;
  const launch = () => {
    exited = null;
    deadline = Date.now() + waitMs;
    child = spawnCore(l, data, port, extra);
    child.on('exit', (code) => {
      exited = code ?? -1;
    });
    child.unref();
  };
  let starting = startingPid(data) !== null;
  /** 켜지 못하고 끝난 다른 프로세스의 수. */
  let othersFailed = 0;
  if (!starting && !justStarted(data)) launch();
  for (;;) {
    await sleep(200);
    // 답하는지 묻기 전에 읽는다. 켜는 프로세스는 run.json 을 쓴 뒤에 표시를 지우므로, 표시도 막 쓴 run.json 도 없으면 켜는 프로세스가 없다
    const ended = exited as number | null;
    const before = starting;
    starting = startingPid(data) !== null;
    const st = await status(data);
    if (st.running && st.info) return { info: st.info, started: st.info.pid === (child as ChildProcess | null)?.pid };
    if (starting) {
      if (Date.now() < hardDeadline) continue;
      break;
    }
    if (before) deadline = Date.now() + waitMs;
    // 막 켜진 코어는 바빠서 답이 늦을 수 있다. 켜지지 않은 것으로 보고 또 켜지 않는다
    if (justStarted(data)) {
      if (Date.now() < deadline) continue;
      break;
    }
    if (child === null || ended === ALREADY_STARTING_EXIT) {
      // 기다리던 프로세스가 켜지 못하고 끝났다
      othersFailed += 1;
      if (othersFailed > 1) break;
      launch();
    } else if (ended !== null || Date.now() >= deadline) break;
  }
  const tail = fs.existsSync(logFile(data)) ? fs.readFileSync(logFile(data), 'utf8').split(/\r?\n/).slice(-8).join('\n') : '';
  const warning = dataFolderWarning(checkDataFolder(data));
  if (starting) throw new Error(`The core is still starting (${logFile(data)}). Try again shortly.\n${tail}${warning ? `\n${warning}` : ''}`);
  throw new Error(`Could not start the core in the background (${logFile(data)}).\n${tail}${warning ? `\n${warning}` : ''}`);
}

/** run.json 을 쓴 지 1분이 안 되었고 그 프로세스가 있다. */
function justStarted(data: string): boolean {
  const info = readRun(data);
  if (!info) return false;
  const age = Date.now() - Date.parse(info.startedAt);
  return age > -5_000 && age < 60_000 && alive(info.pid);
}

/** 켜져 있으면 그대로, 꺼져 있으면 뒤에서 켠다. 코어가 답하는데 이 데이터 폴더의 키를 거절하면 켜지 않고 KeyRefusedError 를 던진다. */
export async function ensureRunning(l: Layout, data: string, port: number): Promise<RunInfo> {
  const st = await status(data);
  if (st.running && st.info) return st.info;
  if (st.refused && st.info) throw new KeyRefusedError(st.info.url, data);
  return startBackground(l, data, port);
}

/**
 * 코어의 주소. run.json 의 코어가 답하면 그 주소다. run.json 이 없어도 이 데이터 폴더의 키로 그 포트가 답하면(소스의 main.ts 로 켠 코어)
 * 그 주소를 쓴다. 둘 다 아니면 뒤에서 켠다. aic bridge 가 붙을 곳을 구할 때 쓴다. run.json 의 주소나 그 포트에서 코어가 답하는데 이 데이터
 * 폴더의 키를 거절하면 켜지 않고 KeyRefusedError 를 던진다. bridge 는 그 글을 대화창에 돌려주고, 다시 붙을 때마다 이 함수를 부르므로 그때도
 * 새 코어를 켜지 않는다.
 */
export async function coreUrl(l: Layout, data: string, port: number): Promise<string> {
  const st = await status(data);
  if (st.running && st.info) return st.info.url;
  if (st.refused && st.info) throw new KeyRefusedError(st.info.url, data);
  const keys = readKeys(data);
  const direct = `http://127.0.0.1:${port}`;
  const reach = keys ? await reachable(direct, keys.human) : 'none';
  if (reach === 'ok') return direct;
  if (reach === 'refused') throw new KeyRefusedError(direct, data);
  return (await startBackground(l, data, port)).url;
}

export type StopResult =
  | { outcome: 'stopped' | 'not-running' }
  /** run.json 의 주소에서 다른 프로세스(pid)의 코어가 답한다. 낡은 run.json 만 지우고 그 코어는 끄지 않는다. */
  | { outcome: 'other-core'; pid: number; runPid: number; url: string }
  /** 요청으로 꺼지지 않았고, 답한 코어가 프로세스 번호를 알리지 않아 run.json 의 프로세스인지 확인하지 못했다. 신호를 보내지 않았다. */
  | { outcome: 'unconfirmed'; runPid: number; url: string }
  /**
   * run.json 의 주소에서 코어가 답했지만 이 데이터 폴더의 키를 거절했다(Status 의 refused). 이 키로는 끄는 요청을 보낼 수 없고 그 코어가 run.json 의
   * 프로세스인지도 알 수 없어 신호를 보내지 않았다. run.json 도 남긴다. Store 판 앱의 사본에서 부른 aic stop 이면 run.json 은 실제 폴더의 코어의 것이다.
   */
  | { outcome: 'refused'; runPid: number; url: string; data: string };

/** aic stop 의 결과를 사람에게 보일 글. 끄지 않았으면 왜 끄지 않았는지와 어느 프로세스가 답했는지 적는다. */
export function stopLines(r: StopResult): string[] {
  switch (r.outcome) {
    case 'stopped':
      return ['Stopped the core.'];
    case 'not-running':
      return ['The core is not running.'];
    case 'other-core':
      return [
        `The core that answered at ${r.url} is process ${r.pid}, not process ${r.runPid} from run.json. It is not the core recorded in run.json, so it was not stopped.`,
        'Removed the stale run.json. Stop that core from the window where you started it.',
      ];
    case 'unconfirmed':
      return [
        `The core at ${r.url} did not stop on request. It did not report its process number, so it could not be confirmed as process ${r.runPid} from run.json.`,
        'No signal was sent, because it could stop a different program. Stop that core from the window where you started it.',
      ];
    case 'refused':
      return [
        `The core at ${r.url} answers, but it does not accept the connection ID of this data folder (${r.data}), so it was not stopped and run.json was left as it is.`,
        `It may be a core started with a different data folder, or a Microsoft Store chat app may be using its own copy of this data folder. Stop that core where it was started (process ${r.runPid} in run.json).`,
      ];
  }
}

/**
 * 켜진 코어를 끝낸다. 먼저 요청으로 끈다(POST /api/stop, 032 35절). 코어가 저장소를 닫은 뒤 스스로 끝난다.
 * 그 요청을 받지 않는 옛 코어이거나 시간 안에 끝나지 않으면 신호로 끝낸다. Windows 에서 신호는 정리 과정 없이 끝낸다(035 11절 5번).
 * 신호는 답한 코어가 알린 프로세스 번호가 run.json 의 것과 같을 때만 보낸다. 낡은 run.json 의 번호는 이미 다른 프로그램의 것일 수 있다
 * (2026-11-30, 며칠 지난 run.json 의 번호로 신호를 보내고 run.json 을 지웠는데 그 주소의 코어는 그대로 돌았다).
 */
export async function stop(data: string, waitMs = 10_000): Promise<StopResult> {
  const st = await status(data);
  if (staleRun(st)) {
    // 그 주소의 코어는 run.json 의 것이 아니다. aic start 로 켜지 않은 코어라 끄지 않고 어느 프로세스가 답했는지 알린다
    fs.rmSync(runFile(data), { force: true });
    return { outcome: 'other-core', pid: st.answered!, runPid: st.info!.pid, url: st.info!.url };
  }
  // 그 주소의 코어가 이 데이터 폴더의 키를 거절한다. 꺼진 것이 아니므로 run.json 을 지우지 않고 끄지도 않는다
  if (st.refused && st.info) return { outcome: 'refused', runPid: st.info.pid, url: st.info.url, data };
  if (!st.running || !st.info) {
    fs.rmSync(runFile(data), { force: true });
    return { outcome: 'not-running' };
  }
  const keys = readKeys(data);
  const info = st.info;
  const answers = async () => keys !== null && (await reachable(info.url, keys.human)) === 'ok';
  const gone = async (ms: number) => {
    const until = Date.now() + ms;
    while (Date.now() < until && (await answers())) await sleep(200);
    return !(await answers());
  };
  let asked = false;
  if (keys) {
    try {
      const res = await fetch(`${info.url}/api/stop`, { method: 'POST', headers: { authorization: `Bearer ${keys.human}` }, signal: AbortSignal.timeout(3000) });
      asked = res.ok;
    } catch {
      // 받지 않으면 아래에서 신호로 끝낸다
    }
  }
  // 먼 DB 의 저장소를 닫는 데 시간이 걸릴 수 있어 넉넉히 기다린다
  if (asked && (await gone(Math.max(waitMs, 30_000)))) {
    fs.rmSync(runFile(data), { force: true });
    return { outcome: 'stopped' };
  }
  // 신호 앞에서 다시 묻는다. 그 주소의 코어가 자기 번호로 run.json 의 프로세스임을 밝혀야 보낸다
  const answered = keys ? await corePid(info.url, keys.human) : null;
  if (answered !== info.pid) {
    if (keys && !(await answers())) {
      // 그사이 스스로 끝났다
      fs.rmSync(runFile(data), { force: true });
      return { outcome: 'stopped' };
    }
    if (answered !== null) {
      fs.rmSync(runFile(data), { force: true });
      return { outcome: 'other-core', pid: answered, runPid: info.pid, url: info.url };
    }
    return { outcome: 'unconfirmed', runPid: info.pid, url: info.url };
  }
  try {
    process.kill(info.pid, 'SIGTERM');
  } catch {
    // 이미 끝났다.
  }
  const until = Date.now() + waitMs;
  while (Date.now() < until && (await answers())) await sleep(200);
  fs.rmSync(runFile(data), { force: true });
  return { outcome: 'stopped' };
}
