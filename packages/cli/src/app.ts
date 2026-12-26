// aic 의 켜기와 등록 논리(035 4절, 6절). 명령 해석(aic.ts)과 떨어져 있어서, 나중에 Node 단일 실행 파일이나 트레이 앱이
// 같은 함수를 그대로 부를 수 있다(999 4.1절, 035 12절). 여기서는 인자를 읽지 않고, 프로세스를 끝내지 않고, 글은 log 로만 낸다.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { titleFolders } from '../../core/src/activity/chat-titles.ts';
import { assertDataWritable } from '../../core/src/data-folder.ts';
import { openInBrowser } from '../../core/src/host/open-browser.ts';
import { folderPicker } from '../../core/src/host/pick-folder.ts';
import { codexServerDownText, codexWatchNextStep, newAiConnection, START_LINE, type CodexWatchState } from '../../core/src/host/start-guide.ts';
import { readPluginFolders } from '../../core/src/registry/installed.ts';
import { checkUpdates, plannedPlugins, type UpdateCheckOptions, type UpdateResult } from '../../core/src/registry/updates.ts';
import { prepareData, startCore, type RunningCore } from '../../core/src/start.ts';
import type { BackgroundRunner } from '../../core/src/turns/background.ts';
import { backgroundRunner } from './background-ai.ts';
import { noteExitReason } from './core-log.ts';
import { checkDataFolder, dataFolderNote, dataFolderWarning, storageFolderNotes } from './appdata.ts';
import { DEFAULT_PORT, defaultDataDir, isNpxCache, version, type Layout } from './paths.ts';
import { alive, takeStartLock } from './start-lock.ts';
import { KeyRefusedError, network, readKeys, removeRun, staleRun, startOrJoin, status, updateRun, writeRun, type Network, type RunInfo, type Status } from './run.ts';
import { runCommand, setup, which, type Client, type SetupEnv, type SetupResult } from './setup.ts';
import { watchCommand } from './watch.ts';
import { dropInboxEnv } from './claude-inbox.ts';
import { manageCodexServer } from './codex-server.ts';
import { launchHooks } from './launch-apps.ts';

export interface AppOptions {
  layout: Layout;
  port: number;
  /** 절대 경로. */
  data: string;
  log?: (line: string) => void;
  /** POST /api/stop(aic stop)을 받았을 때 부른다. 부르는 쪽이 stop() 뒤에 프로세스를 끝낸다. 빼면 그 요청을 받지 않는다. */
  onStopRequest?: () => void;
  /** aic start에서만 Codex 공유 서버를 함께 관리한다. Codex가 없어도 코어는 켜진다. */
  codexServer?: boolean;
  /** 시험이 바꿔 넣는 WATCHER_SETTLED_MS. */
  watcherSettledMs?: number;
  /** 이 프로세스의 출력이 가는 기록 파일(core.log). 뒤에서 켠 코어만 준다. AI 의 start_work 가 core_log 로 알린다(rawdev 2026-12-04). */
  coreLog?: string;
}

export interface StartExtra {
  db?: string;
  connections?: string;
  secrets?: string;
  /** 내부망 연결을 켠 채로 켠다(aic start --lan, install-and-cli.md 12절). 뒤에서 켜는 코어에도 넘긴다. aic bridge 가 켜는 코어는 주지 않는다. */
  lan?: boolean;
}

export function screenUrl(url: string, humanKey: string): string {
  return `${url}/#key=${humanKey}`;
}

/** 내부망 연결을 켰는데 받지 못하는 까닭(install-and-cli.md 12절 9번). 192.168 주소가 없거나 그 주소의 포트를 열지 못했다. 다 받고 있으면 빈 목록이다. */
export function lanTrouble({ port, addresses, problems }: Omit<Network, 'lan'>): string[] {
  const lines = problems.map(({ address, code }) =>
    code === 'EADDRINUSE'
      ? `Could not open ${address}:${port}, because another program is using port ${port} on that address. AIC tries again every few seconds.`
      : `Could not open ${address}:${port} (${code}). AIC tries again every few seconds.`,
  );
  if (addresses.length === 0 && lines.length === 0) lines.push('No 192.168 address was found on this computer. Other computers can connect when this computer joins a network with a 192.168 address.');
  return lines;
}

/**
 * 내부망 연결을 켠 코어를 알리는 글(install-and-cli.md 12절 4번). 연결을 받는 192.168 주소마다 화면 주소, 받지 못하는 까닭, 암호화되지 않고 키를 본 사람은
 * 작업을 읽고 고칠 수 있다는 경고 한 줄, 끄는 방법, 다른 컴퓨터의 AI 를 붙이는 방법이다. AI 키 값은 적지 않고 keys.json 의 위치만 적는다.
 */
export function lanLines(net: Omit<Network, 'lan'>, data: string, humanKey: string): string[] {
  const { port, addresses } = net;
  const lines = ['Network: this computer and 192.168.x.x'];
  for (const a of addresses) lines.push(`Screen on this network: ${screenUrl(`http://${a}:${port}`, humanKey)}`);
  lines.push(...lanTrouble(net));
  lines.push('Warning: this connection is not encrypted. Anyone on this network who sees the connection ID can read and change your works. Use it only on a network you trust.');
  lines.push('To turn it off while AIC keeps running, run aic lan off. It is also off after you stop AIC and start it again, unless you start it with --lan.');
  // aic bridge 는 AIC_URL 을 MCP 주소로 그대로 쓰므로 /mcp 를 붙여 적는다. aic watch 와 export-sample 은 끝의 /mcp 를 떼고 쓴다
  const url = `http://${addresses[0] ?? '<192.168 address of this computer>'}:${port}/mcp`;
  lines.push(
    `To connect an AI on another computer, run aic bridge there with AIC_URL=${url}${addresses.length > 1 ? ' (or another address above)' : ''} and AIC_KEY set to the AI's connection ID ("ai") in ${path.join(data, 'keys.json')} of this computer.`,
  );
  return lines;
}

/**
 * 켜진 코어의 내부망 연결을 켜거나 끈다(aic lan on, aic lan off, install-and-cli.md 12절 1번). 사람에게 보일 글과 끝내는 번호를 돌려준다. 꺼진 코어는 켜지
 * 않는다. 켰지만 포트를 열지 못해 아무 주소에서도 받지 못하면 까닭을 적고 1 로 끝낸다.
 * 플러그인 호출이 코어를 20초 가까이 막을 수 있다. run.json 의 프로세스가 살아 있는데 답이 없으면 꺼진 것으로 보지 않고 waitMs 까지 다시 묻고, 그래도
 * 답이 없으면 확인하지 못했다고 알리고 1 로 끝낸다.
 */
export async function switchLan(data: string, on: boolean, waitMs = 25_000): Promise<{ lines: string[]; code: number }> {
  const until = Date.now() + waitMs;
  const silent = (s: Status) => !s.running && !s.refused && s.answered === null && s.info !== null && alive(s.info.pid);
  let st = await status(data);
  while (silent(st) && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 200));
    st = await status(data);
  }
  const unsure = (pid: number) => ({
    lines: [`AIC (process ${pid}) did not answer in time, so it is not known whether local network connections were turned ${on ? 'on' : 'off'}. Run aic lan ${on ? 'on' : 'off'} again, or run aic stop to close every connection.`],
    code: 1,
  });
  if (silent(st)) return unsure(st.info!.pid);
  if (st.refused && st.info) throw new KeyRefusedError(st.info.url, data);
  if (staleRun(st)) return { lines: [`The core that answered at ${st.info!.url} is process ${st.answered!}, not process ${st.info!.pid} from run.json, so nothing was changed.`], code: 1 };
  const keys = readKeys(data);
  if (!st.running || !st.info || !keys) {
    return on
      ? { lines: ['AIC is not running. To start it with local network connections on, run aic start --lan.'], code: 1 }
      : { lines: ['AIC is not running, so there is nothing to turn off. Local network connections are off when it starts.'], code: 0 };
  }
  let net: Awaited<ReturnType<typeof network>>;
  try {
    net = await network(st.info.url, keys.human, on);
  } catch (e) {
    if ((e as Error).name === 'TimeoutError') return unsure(st.info.pid);
    throw e;
  }
  if (!net) {
    // 옛 코어도 지금 상태는 알 수 있다
    const now = (await network(st.info.url, keys.human).catch(() => null))?.lan ?? st.info.lan === true;
    if (now === on) return { lines: [`Local network connections are already ${on ? 'on' : 'off'}.`], code: 0 };
    return {
      lines: [`The running AIC is an older version that cannot turn local network connections ${on ? 'on' : 'off'} while it runs. Run aic stop and then ${on ? 'aic start --lan' : 'aic start'}.`],
      code: 1,
    };
  }
  // 동시에 다른 창에서 반대로 눌렀으면 나중 것이 남는다
  if (net.lan !== on) return { lines: [`Local network connections were turned ${net.lan ? 'on' : 'off'} somewhere else at the same time, so they are ${net.lan ? 'on' : 'off'} now.`], code: 1 };
  if (!on) return { lines: [net.changed ? 'Turned off local network connections. Phones and other computers on this network were disconnected.' : 'Local network connections are already off.'], code: 0 };
  return {
    lines: [net.changed ? 'Turned on local network connections.' : 'Local network connections are already on.', ...lanLines(net, data, keys.human)],
    code: net.addresses.length === 0 && net.problems.length > 0 ? 1 : 0,
  };
}

/** 같은 데이터 폴더로 이미 켜진 코어. 없으면 null. */
export async function runningCore(data: string): Promise<{ info: RunInfo; screen: string } | null> {
  const st = await status(data);
  const keys = readKeys(data);
  if (!st.running || !st.info || !keys) return null;
  return { info: st.info, screen: screenUrl(st.info.url, keys.human) };
}

export class PortInUseError extends Error {
  constructor(readonly port: number) {
    super(`Another program is already using port ${port}. Choose a different port with --port.`);
  }
}

export interface StartedCore {
  core: RunningCore;
  info: RunInfo;
  screen: string;
  /** 플러그인을 바꾼 뒤처럼 이 프로세스에서 닫고 같은 포트로 다시 켠다(036 8절). 화면의 설치가 부르는 것과 같다. */
  restart(): Promise<void>;
  /** 코어를 닫고 run.json 을 지운다. */
  stop(): Promise<void>;
}

/** watcher 가 이만큼 붙어 있었으면 다음 실패에 다시 한 번 켜 본다. */
const WATCHER_SETTLED_MS = 60_000;

/** Codex 를 깨우지 못하는 watcher 의 상태. 이 상태의 글에는 다음 할 일을 붙인다. */
const WATCH_TROUBLE: readonly CodexWatchState['status'][] = ['failed', 'uncertain', 'stopped'];

/** 이 프로세스 안에서 코어를 켜고 run.json 을 쓴다. 이미 켜져 있는지는 부르는 쪽이 runningCore 로 먼저 본다. */
export async function startHere(o: AppOptions & StartExtra): Promise<StartedCore> {
  // 자기 대화를 깨우는 aic watch 는 대화창이 따로 켜므로 편지함을 그대로 가진다
  dropInboxEnv();
  // 다른 일(Codex 공유 서버, 표시 파일)보다 먼저 데이터 폴더에 쓸 수 있는지 본다. Codex 의 샌드박스 안이면 밖에서 켜는 방법을 적은 글로 멈춘다(2026-12-08)
  assertDataWritable(o.data);
  let core!: RunningCore;
  let info!: RunInfo;
  let stopped: Promise<void> | null = null;
  let restarting: Promise<void> | null = null;
  const sharedServer = o.codexServer && !process.env.AIC_NO_CODEX_SERVER ? manageCodexServer({ log: o.log }) : undefined;
  // 화면의 "AI 에게 처음 할 말" 칸(032 25.1절)이 다시 켠 뒤에도 다시 열리지 않게 이 프로세스에서 하나만 쓴다
  const aiConnection = newAiConnection();
  // 처음 화면의 사용 통계 안내(registry.md 6절)도 플러그인을 설치해 다시 켠 뒤 다시 나오지 않게 이 프로세스에서 하나만 쓴다
  const usagePrompt = { closed: false };
  // Codex 대화를 깨우는 aic watch --thread(032 35절). AI 의 start_work 가 대화 번호를 넘기면 이 코어의 자식으로 켠다. 대화마다 하나다
  const watchers = new Map<string, ChildProcess>();
  const watchStates = new Map<string, CodexWatchState>();
  // 데이터 폴더가 Store 판 앱의 사본으로 갈라졌거나 옛 기본 폴더(AppData 아래)를 쓰는 중이면 켤 때 한 줄을 적는다(2026-12-08, appdata.ts).
  // 뒤에서 켠 코어는 그 줄이 시각과 함께 core.log 에 남는다. AI 의 start_work 에는 사본이 있을 때만 사람에게 전할 글을 싣는다
  const dataFolder = checkDataFolder(o.data);
  const dataNote = dataFolderNote(dataFolder);
  if (dataNote) o.log?.(`Warning: ${dataNote}`);
  // 그 전에 AppData 아래로 등록한 SQLite 저장소와 --db 로 준 AppData 아래 파일은 막지 않고 열되 같은 까닭을 한 줄씩 적는다(rawdev 2026-12-08)
  for (const note of storageFolderNotes(o.data, { db: o.db })) o.log?.(`Warning: ${note}`);
  const dataWarning = dataFolderWarning(dataFolder);
  // 공유 서버를 다시 켜고 watcher 를 다시 켜려는 대화. 그동안 start_work 가 watcher 를 또 켜지 않는다
  const recovering = new Set<string>();
  const watchState = (thread: string, status: CodexWatchState['status'], note: string, next = true) => {
    // 실패, 확인되지 않음, 멈춤에는 다음에 할 일을 붙인다(rawdev 2026-12-08). AI 가 실패만 전하고 멈춘 일이 있었다. 다음 할 일을 이미 담은 글은 next 가 false 다
    const full = next && WATCH_TROUBLE.includes(status) ? `${note} ${codexWatchNextStep(thread)}` : note;
    watchStates.set(thread, { thread, status, note: full });
    aiConnection.codexWatches = [...watchStates.values()];
    o.log?.(`Codex watch ${thread}: ${status}: ${full}`);
    core?.server.notifyAiConnection();
  };
  /**
   * aic watch --thread 를 이 코어의 자식으로 켠다. Codex 에 닿지 못한 실패(failed, 아무것도 보내지 않은 실패)는 알리기 전에 공유 서버를 한 번
   * 확인하고(없으면 켠다) watcher 를 다시 켠다(rawdev 2026-12-08). 코어가 켠 공유 서버가 멈추면 aic start 를 다시 하기 전에는 돌아오지 않았다.
   * 다시 켠 watcher 가 또 실패하면 그대로 알린다. 한동안 붙어 있던 watcher 의 실패는 다시 한 번 그렇게 한다. 붙자마자 되돌리면, 붙기는
   * 하지만 알림을 늘 넣지 못하는 watcher 를 끝없이 다시 켠다.
   */
  const spawnWatcher = (thread: string, port: number, retry: boolean) => {
    watchState(thread, 'connecting', 'Checking the Codex connection. Automatic notification delivery is not ready yet. Call start_work again to check; until then, tell the AI to read_selection in chat.');
    const out = fs.openSync(path.join(o.data, 'watch-codex.log'), 'a');
    const child = spawn(process.execPath, [...o.layout.nodeArgs, 'watch', '--thread', thread, '--port', String(port), '--data', o.data], { stdio: ['ignore', out, out, 'ipc'], windowsHide: true });
    fs.closeSync(out);
    let canRetry = retry && sharedServer !== undefined;
    let retrying = false;
    let connectedAt: number | null = null;
    child.on('message', (message) => {
      const m = message as { type?: string; status?: CodexWatchState['status']; note?: string };
      if (watchers.get(thread) !== child || m?.type !== 'aic-codex-watch' || !['connecting', 'ready', 'waiting', 'failed', 'uncertain'].includes(m.status ?? '') || typeof m.note !== 'string') return;
      if (connectedAt !== null && Date.now() - connectedAt >= (o.watcherSettledMs ?? WATCHER_SETTLED_MS)) canRetry = sharedServer !== undefined;
      if (m.status === 'ready' || m.status === 'waiting') connectedAt ??= Date.now();
      if (m.status === 'failed' && canRetry) {
        retrying = true;
        watchState(thread, 'connecting', 'The Codex connection failed. AIC is checking the Codex shared server and will try once more.');
        return;
      }
      watchState(thread, m.status!, m.note);
    });
    child.on('error', (e) => {
      if (watchers.get(thread) === child) watchState(thread, 'failed', `Could not start aic watch --thread: ${e.message}. Check watch-codex.log.`);
    });
    child.on('exit', () => {
      if (watchers.get(thread) !== child) return;
      watchers.delete(thread);
      if (retrying) return recover(thread, port);
      if (['connecting', 'ready', 'waiting'].includes(watchStates.get(thread)?.status ?? '')) {
        watchState(thread, 'stopped', 'Codex notification delivery stopped. Check watch-codex.log and run start_work again after restoring the connection.');
      }
    });
    watchers.set(thread, child);
  };
  /** 공유 서버를 확인하고(없으면 켠다) watcher 를 한 번 더 켠다. 공유 서버를 켜지 못하면 그 까닭과 AIC 를 다시 켜는 방법을 알린다. */
  const recover = (thread: string, port: number) => {
    recovering.add(thread);
    const done = (server: { status: string; note: string }) => {
      recovering.delete(thread);
      if (stopped) return;
      if (server.status !== 'ready') return watchState(thread, 'failed', codexServerDownText(server.note), false);
      try {
        spawnWatcher(thread, port, false);
      } catch (e) {
        watchState(thread, 'failed', (e as Error).message);
      }
    };
    sharedServer!.ensure().then(done, (e: Error) => done({ status: 'failed', note: e.message }));
  };
  const codexWatch = (thread: string, port: number) => {
    const running = watchers.get(thread);
    if (recovering.has(thread) || (running && running.exitCode === null && running.signalCode === null)) {
      const state = watchStates.get(thread);
      return { started: false, already: true, ready: state?.status === 'ready', note: state?.note };
    }
    // 앞의 watcher 가 실패했거나 멈췄으면 다시 켜면서 그 까닭을 함께 돌려준다. 다시 켜면 상태가 connecting 으로 바뀌어 AI 가 실패를 보지 못한다
    const before = watchStates.get(thread);
    const previous = before && WATCH_TROUBLE.includes(before.status) ? ` The previous watcher ended (${before.status}): ${before.note}` : '';
    try {
      spawnWatcher(thread, port, true);
      return { started: true, ready: false, note: `${watchStates.get(thread)!.note}${previous}` };
    } catch (e) {
      watchState(thread, 'failed', (e as Error).message);
      return { started: false, ready: false, note: watchStates.get(thread)!.note };
    }
  };
  // 토론의 백그라운드 참가자를 켜는 것(background-ai.ts). 코어를 닫을 때 멈추면 다시 쓰지 않으므로 켤 때마다 새로 만든다. AIC_NO_BACKGROUND 가 있으면 주지 않는다(시험)
  let background: BackgroundRunner | null = null;
  const boot = async (port: number, lan: boolean) => {
    let booted = false;
    background = process.env.AIC_NO_BACKGROUND ? null : backgroundRunner({ layout: o.layout });
    try {
      core = await startCore({
        port,
        data: o.data,
        pluginDirs: [o.layout.pluginsDir, path.join(o.data, 'plugins')],
        // AIC_HOST_UI_DIR 는 화면 파일을 고칠 때 쓴다. 사본 폴더를 다른 포트의 코어로 확인한 뒤 원래 폴더에 옮기면, 고치는 동안 쓰고 있는
        // 코어의 화면이 깨지지 않는다(코어는 화면 파일을 요청마다 디스크에서 읽는다)
        hostUiDir: process.env.AIC_HOST_UI_DIR || o.layout.hostUiDir,
        // 포트 0 으로 켜면 실제 포트를 아직 모르므로 명령에 포트를 붙이지 않는다. 0 이 아니면 켠 포트가 실제 포트다.
        watchCommand: watchCommand(o.layout, port, o.data),
        setupCommand: (client, actual) => setupCommand(o.layout, client as Client, actual, o.data),
        pluginMcpCommand: (plugin, client) => pluginMcpCommand(o.layout, plugin, client, o.data),
        aiConnection,
        usagePrompt,
        // AIC_NO_BROWSER 가 있으면 화면을 열지 않는다(시험, 화면이 없는 컴퓨터). 폴더 고르는 창도 같고, 창을 띄울 도구가 없는 컴퓨터면 folderPicker 가
        // undefined 다(work-folder.md 12절 30번)
        ...(process.env.AIC_NO_BROWSER ? {} : { openScreen: (url: string) => openInBrowser(url), openFolder: (folder: string) => openInBrowser(folder), pickFolder: folderPicker() }),
        titleFolders: titleFolders(),
        // AIC_NO_CODEX_WATCH 가 있으면 Codex 대화를 깨우는 명령을 켜지 않는다(시험이 같은 일을 이 프로세스 안에서 한다)
        ...(process.env.AIC_NO_CODEX_WATCH ? {} : { codexWatch }),
        ...(background ? { background } : {}),
        ...(o.onStopRequest ? { requestStop: o.onStopRequest } : {}),
        // AI 앱의 새 대화 열기(new-chat.md). 화면을 열지 않는 코어는 AI 앱도 열지 않는다
        launch: launchHooks({ layout: o.layout, data: o.data, port: () => core.server.port, ...(process.env.AIC_NO_BROWSER ? {} : { open: (address: string) => openInBrowser(address) }) }),
        ...(sharedServer ? { ensureCodexServer: () => sharedServer.ensure() } : {}),
        ...(o.coreLog ? { coreLog: o.coreLog } : {}),
        ...(dataWarning ? { dataFolderWarning: dataWarning } : {}),
        db: o.db,
        connections: o.connections,
        secrets: o.secrets,
        // 새 버전 알림(035 14절). 소스로 켠 aic 는 설치 패키지의 버전을 모르므로 npm 에 묻지 않는다
        currentVersion: packageVersion(o.layout),
        lan,
        // 켜는 동안의 것은 아래에서 run.json 을 쓸 때 들어간다
        onLanChange: async () => {
          if (!booted) return;
          info = withLan(info, core.server.lan().on);
          await updateRun(info);
        },
        log: o.log,
        error: o.log,
        requestRestart: () => void restart(),
      });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') throw new PortInUseError(port);
      throw e;
    }
    info = {
      pid: process.pid,
      port: core.server.port,
      url: core.url,
      data: o.data,
      version: version(o.layout),
      startedAt: new Date().toISOString(),
      plugins: [...core.plugins.values()].map((p) => ({ id: p.manifest.id, version: p.manifest.version, title: p.manifest.title, origin: p.origin })),
      // 저장소의 플러그인 알림(plugin-source-updates 4절). aic status 가 보인다
      ...(core.pluginNotes().length > 0 ? { pluginNotes: core.pluginNotes() } : {}),
    };
    // url 은 이 컴퓨터의 도구가 쓰는 주소라 내부망 연결을 켜도 127.0.0.1 이다
    info = withLan(info, core.server.lan().on);
    booted = true;
    writeRun(info);
  };
  /**
   * 호스트 화면에서 플러그인을 설치한 뒤 같은 프로세스에서 코어를 닫고 같은 포트로 다시 켠다(036 8절). 코어는 켤 때만 플러그인을
   * 읽는다. 다시 켜지 못하면 프로세스를 끝내 run.json 이 낡은 채로 남지 않게 한다.
   */
  const restart = () => {
    if (stopped) return Promise.resolve();
    restarting ??= (async () => {
      const port = core.server.port;
      // 플러그인 설치처럼 코어가 스스로 다시 시작할 때는 내부망 연결을 그대로 둔다(install-and-cli.md 12절 1번, rawdev 2026-12-25). 사람이 AIC 를 끄고 시작할 때만 꺼진 채다
      const lan = core.server.lan().on;
      o.log?.('Plugins changed. Restarting the core');
      // 닫고 다시 켜는 사이에 대화창의 bridge 가 다른 코어를 켜지 않고 기다리게 한다(start-lock.ts)
      const lock = takeStartLock(o.data);
      try {
        // 코어보다 먼저 끈다. 5초까지만 기다린다
        await background?.stopAll();
        await core.close();
        await boot(port, lan);
      } finally {
        lock?.release();
      }
      o.log?.(`Restarted. Plugins: ${info.plugins.map((p) => `${p.id} ${p.version}`).join(', ') || 'none'}`);
    })()
      .catch((e: Error) => {
        o.log?.(`Could not restart the core: ${e.message}`);
        removeRun(o.data);
        noteExitReason('could not restart the core');
        process.exit(1);
      })
      .finally(() => {
        restarting = null;
      });
    return restarting;
  };
  try {
    await sharedServer?.ensure();
    await boot(o.port, o.lan === true);
  } catch (e) {
    await sharedServer?.close();
    throw e;
  }
  return {
    get core() {
      return core;
    },
    get info() {
      return info;
    },
    get screen() {
      return screenUrl(core.url, core.keys.human);
    },
    restart,
    stop: () => {
      stopped ??= (async () => {
        await restarting;
        for (const child of watchers.values()) child.kill();
        await sharedServer?.close();
        await background?.stopAll();
        removeRun(o.data);
        await core.close();
      })();
      return stopped;
    },
  };
}

/** run.json 의 lan 은 켜져 있을 때만 적는다. */
function withLan({ lan: _lan, ...rest }: RunInfo, on: boolean): RunInfo {
  return on ? { ...rest, lan: true } : rest;
}

/** 뒤에서 켜는 코어에 넘길 인자. */
function extraArgs(o: StartExtra): string[] {
  return [
    ...(o.db ? ['--db', o.db] : []),
    ...(o.connections ? ['--connections', o.connections] : []),
    ...(o.secrets ? ['--secrets', o.secrets] : []),
    ...(o.lan ? ['--lan'] : []),
  ];
}

/** 코어를 다른 프로세스로 뒤에서 켜고 답할 때까지 기다린다. 이미 켜져 있거나 다른 프로세스가 켜는 중이면 그 코어를 돌려준다(already). */
export async function startDetached(o: AppOptions & StartExtra): Promise<{ info: RunInfo; screen: string; already: boolean }> {
  const running = await runningCore(o.data);
  if (running) return { ...running, already: true };
  const { info, started } = await startOrJoin(o.layout, o.data, o.port, extraArgs(o));
  const keys = readKeys(o.data);
  return { info, screen: keys ? screenUrl(info.url, keys.human) : info.url, already: !started };
}

/** 셸에 그대로 넣을 낱말. 경로의 역슬래시는 슬래시로 바꾸고, 공백이나 셸이 읽는 글자가 있으면 큰따옴표로 감싼다. */
function shellWord(a: string): string {
  const s = a.replace(/\\/g, '/');
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `"${s}"`;
}

/**
 * 사람이 터미널에 넣을 aic setup 명령(032 25.1절). bridgeCommand 처럼 기본값과 다른 포트와 데이터 폴더만 붙인다. 포트 0 은 실제 포트를
 * 모르므로 붙이지 않는다. npm 으로 설치한 aic 는 이름만 쓰고, 저장소에서 켰거나 npx 로 부른 aic 는 PATH 에 없으므로 node 와 파일
 * 경로를 그대로 적는다.
 */
export function setupCommand(l: Layout, client: Client, port: number, data: string): string {
  const head = l.mode === 'installed' && !isNpxCache(l) ? ['aic'] : [process.execPath, ...l.nodeArgs];
  const args = [...head, 'setup', client];
  if (port !== DEFAULT_PORT && port !== 0) args.push('--port', String(port));
  if (path.resolve(data) !== path.resolve(defaultDataDir())) args.push('--data', data);
  return args.map(shellWord).join(' ');
}

/**
 * 플러그인의 AI 쪽 MCP 서버를 그 대화창에 등록하는 aic plugin mcp 명령(rawdev 2026-12-08, AK evt_4aeadcbe). AI 가 사람에게 알리는 명령이고 AI 는
 * 돌리지 않는다. setupCommand 처럼 기본값과 다른 데이터 폴더만 붙이고, npm 으로 설치한 aic 가 아니면 node 와 파일 경로를 그대로 적는다. client 가
 * other(목록에 없는 대화창)면 --client 를 붙이지 않는다. 그러면 네 대화창의 명령을 모두 보인다. 키는 들지 않는다.
 */
export function pluginMcpCommand(l: Layout, plugin: string, client: string, data: string): string {
  const head = l.mode === 'installed' && !isNpxCache(l) ? ['aic'] : [process.execPath, ...l.nodeArgs];
  const args = [...head, 'plugin', 'mcp', plugin];
  if (client !== 'other') args.push('--client', client);
  if (path.resolve(data) !== path.resolve(defaultDataDir())) args.push('--data', data);
  return args.map(shellWord).join(' ');
}

/**
 * aic start 가 터미널에 적는 안내(032 35절). 등록한 AI 대화창에서 AIC 로 일하자고 말하면 AI 가 start_work 로 화면을 열고 시작한다. AI 가
 * 그러지 않을 때 보낼 한 줄을 함께 적는다. 지켜보기 명령은 start_work 의 응답이 주므로 여기에 적지 않는다.
 */
export function startGuideLines(_l: Layout, _port: number, _data: string): string[] {
  return ['In the AI chat you registered with aic setup, ask the AI to work with AIC. The AI opens the screen and starts. If the AI does not start, send the line below.', `  ${START_LINE}`];
}

/** 설치 패키지 aicommunicator 의 버전. 소스로 켠 aic 는 저장소의 package.json 이라 설치 패키지의 버전이 아니므로 null 이다(035 14절 8번). */
export function packageVersion(l: Layout): string | null {
  return l.mode === 'installed' ? version(l) : null;
}

/**
 * aic start 의 새 버전 확인(035 14절). 켜진 코어가 있으면 그 코어의 버전과 올린 플러그인(run.json)을 견주고, 없으면 이 aic 의 버전과 켜면
 * 올라올 플러그인을 견준다. 결과는 데이터 폴더의 update-check.json 에 남아 곧 켜지는 코어가 다시 묻지 않고 쓴다. 던지지 않는다.
 * check 는 시험이 주소와 때를 바꿔 넣을 때 쓴다.
 */
export function checkStartUpdates(l: Layout, data: string, running: RunInfo | null, check: Partial<UpdateCheckOptions> = {}): Promise<UpdateResult> {
  if (running) {
    return checkUpdates({ dataDir: data, currentVersion: l.mode === 'installed' ? running.version : null, plugins: running.plugins, ...check });
  }
  return checkUpdates({ dataDir: data, currentVersion: packageVersion(l), plugins: plannedPlugins(data, readPluginFolders(l.pluginsDir)), ...check });
}

/** 대화창 설정에 넣을 bridge 명령. 기본값과 다른 포트와 데이터 폴더만 인자로 붙인다. */
export function bridgeCommand(l: Layout, port: number, data: string): { command: string; args: string[] } {
  const args = [...l.nodeArgs, 'bridge'];
  if (port !== DEFAULT_PORT) args.push('--port', String(port));
  if (path.resolve(data) !== path.resolve(defaultDataDir())) args.push('--data', data);
  return { command: process.execPath, args };
}

export interface RegisterOptions extends AppOptions {
  client: Client;
  scope?: 'user' | 'local' | 'project';
  config?: string;
  /** 대화창 명령을 찾고 부르는 방법. 빼면 이 컴퓨터의 PATH 와 실제 명령이다. */
  env?: Partial<SetupEnv>;
}

/** AI 대화창에 MCP 서버 aic 를 등록한다. 키가 없으면 저장소를 열어 만든다(bridge 가 그 키를 읽는다). 켜진 코어가 있으면 그 포트를 쓴다. */
export async function register(o: RegisterOptions): Promise<SetupResult & { running: boolean }> {
  const log = o.log ?? (() => undefined);
  await prepareData(o.data);
  const running = await runningCore(o.data);
  const port = running ? running.info.port : o.port;
  if (isNpxCache(o.layout)) log('aic run through npx lives in a temporary npm folder and may be removed later. To keep using it, install it with npm i -g and register again.');
  const result = setup(
    { client: o.client, bridge: bridgeCommand(o.layout, port, o.data), scope: o.scope, config: o.config },
    {
      platform: process.platform,
      env: process.env,
      home: os.homedir(),
      cwd: process.cwd(),
      which: (c) => which(c),
      run: runCommand,
      log,
      ...o.env,
    },
  );
  return { ...result, running: running !== null };
}
