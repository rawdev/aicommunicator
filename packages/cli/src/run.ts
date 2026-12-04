// 켜진 코어를 찾고, 뒤에서 켜고, 끄는 일(035 4절). 켠 코어는 데이터 폴더에 run.json 을 쓴다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Layout } from './paths.ts';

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
  /** aic start --lan 으로 켜서 192.168.0.0/16 의 연결도 받는다(install-and-cli.md 12절). url 은 그래도 127.0.0.1 이다. 이 컴퓨터만이면 없다. */
  lan?: boolean;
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

/** 이 프로세스가 쓴 run.json 일 때만 지운다. */
export function removeRun(data: string, pid = process.pid): void {
  const info = readRun(data);
  if (info && info.pid === pid) fs.rmSync(runFile(data), { force: true });
}

/** 키를 단 요청에 코어가 답하는가. 다른 프로그램이 같은 포트를 쓰면 false 다. */
export async function reachable(url: string, key: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/capabilities`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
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

export interface Status {
  /** run.json 의 코어가 답한다. */
  running: boolean;
  info: RunInfo | null;
  /**
   * run.json 의 주소에서 이 데이터 폴더의 키로 답한 코어가 알린 자기 프로세스 번호. 답하지 않거나 번호를 알리지 않는 옛 코어면 null 이다.
   * run.json 의 pid 와 다르면 run.json 은 낡은 것이다. 그때 running 은 false 다(run.json 없이 main.ts 로 켠 코어와 같게 본다).
   */
  answered: number | null;
}

/** run.json 은 있는데 그 주소에서 다른 프로세스의 코어가 답한다(run.json 이 낡았다). */
export function staleRun(st: Status): boolean {
  return !st.running && st.info !== null && st.answered !== null && st.answered !== st.info.pid;
}

export async function status(data: string): Promise<Status> {
  const info = readRun(data);
  const keys = readKeys(data);
  if (!info || !keys || !(await reachable(info.url, keys.human))) return { running: false, info, answered: null };
  // run.json 의 프로세스가 끝난 뒤 다른 코어가 같은 주소에서 같은 키로 답할 수 있다(2026-11-30, 소스의 main.ts 로 켠 코어).
  // 그 코어가 알린 번호가 run.json 과 다르면 run.json 의 코어가 아니다. 번호를 알리지 않는 옛 코어면 전처럼 run.json 의 코어로 본다
  const answered = await corePid(info.url, keys.human);
  return { running: answered === null || answered === info.pid, info, answered };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 코어를 뒤에서 켜고 답할 때까지 기다린다. 기록은 데이터 폴더의 core.log 에 남는다. --log-file 로 그 파일을 코어에 알린다. 코어는 줄마다 시각을
 * 붙여 그 파일에 쓰고, 켤 때와 끝날 때의 줄을 남기며, AI 의 start_work 에 그 파일을 알린다(core-log.ts, rawdev 2026-12-04). 표준 출력과
 * 표준 오류도 같은 파일로 열어 두어, 코어가 감싸지 못하는 Node 의 치명적인 오류도 그 파일에 남는다.
 */
export async function startBackground(l: Layout, data: string, port: number, extra: string[] = [], waitMs = 30_000): Promise<RunInfo> {
  fs.mkdirSync(data, { recursive: true });
  const log = fs.openSync(logFile(data), 'a');
  const child = spawn(process.execPath, [...l.nodeArgs, 'start', '--port', String(port), '--data', data, '--log-file', logFile(data), ...extra], {
    detached: true,
    stdio: ['ignore', log, log],
    windowsHide: true,
  });
  fs.closeSync(log);
  let exited: number | null = null;
  child.on('exit', (code) => {
    exited = code ?? -1;
  });
  child.unref();
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    await sleep(200);
    const st = await status(data);
    if (st.running && st.info) return st.info;
    if (exited !== null) break;
  }
  const tail = fs.existsSync(logFile(data)) ? fs.readFileSync(logFile(data), 'utf8').split(/\r?\n/).slice(-8).join('\n') : '';
  throw new Error(`Could not start the core in the background (${logFile(data)}).\n${tail}`);
}

/** 켜져 있으면 그대로, 꺼져 있으면 뒤에서 켠다. */
export async function ensureRunning(l: Layout, data: string, port: number): Promise<RunInfo> {
  const st = await status(data);
  if (st.running && st.info) return st.info;
  return startBackground(l, data, port);
}

/**
 * 코어의 주소. run.json 의 코어가 답하면 그 주소다. run.json 이 없어도 이 데이터 폴더의 키로 그 포트가 답하면(소스의 main.ts 로 켠 코어)
 * 그 주소를 쓴다. 둘 다 아니면 뒤에서 켠다. aic bridge 가 붙을 곳을 구할 때 쓴다.
 */
export async function coreUrl(l: Layout, data: string, port: number): Promise<string> {
  const st = await status(data);
  if (st.running && st.info) return st.info.url;
  const keys = readKeys(data);
  const direct = `http://127.0.0.1:${port}`;
  if (keys && (await reachable(direct, keys.human))) return direct;
  return (await startBackground(l, data, port)).url;
}

export type StopResult =
  | { outcome: 'stopped' | 'not-running' }
  /** run.json 의 주소에서 다른 프로세스(pid)의 코어가 답한다. 낡은 run.json 만 지우고 그 코어는 끄지 않는다. */
  | { outcome: 'other-core'; pid: number; runPid: number; url: string }
  /** 요청으로 꺼지지 않았고, 답한 코어가 프로세스 번호를 알리지 않아 run.json 의 프로세스인지 확인하지 못했다. 신호를 보내지 않았다. */
  | { outcome: 'unconfirmed'; runPid: number; url: string };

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
  if (!st.running || !st.info) {
    fs.rmSync(runFile(data), { force: true });
    return { outcome: 'not-running' };
  }
  const keys = readKeys(data);
  const info = st.info;
  const gone = async (ms: number) => {
    const until = Date.now() + ms;
    while (Date.now() < until && keys && (await reachable(info.url, keys.human))) await sleep(200);
    return !keys || !(await reachable(info.url, keys.human));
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
    if (keys && !(await reachable(info.url, keys.human))) {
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
  while (Date.now() < until && keys && (await reachable(info.url, keys.human))) await sleep(200);
  fs.rmSync(runFile(data), { force: true });
  return { outcome: 'stopped' };
}
