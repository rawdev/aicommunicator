// aic 명령(035 4절). 코어를 켜고, 화면을 열고, AI 대화창에 MCP 서버를 등록한다. AI 와의 통신은 MCP 다(999 4.1절).
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { checkLink, copyDatabase, describeDsn, isHandoffBundle, openStorage, PluginRunner, registryClient, registryUrl } from '../../core/src/index.ts';
import { openInBrowser } from '../../core/src/host/open-browser.ts';
import { defaultStorageIn } from '../../core/src/store/storages.ts';
import { updateLines } from '../../core/src/registry/updates.ts';
import { checkStartUpdates, extraArgs, lanLines, register, runningCore, screenUrl, startDetached, startGuideLines, startHere } from './app.ts';
import { runBridge } from './bridge.ts';
import { ALREADY_STARTING_EXIT, startingPid, takeStartLock } from './start-lock.ts';
import { DEFAULT_PORT, defaultDataDir, layout, version, type Layout } from './paths.ts';
import { installCoreLog, noteExitReason } from './core-log.ts';
import { coreUrl, ensureRunning, logFile, reachable, readKeys, readRun, refuseIfKeyRejected, staleRun, startNext, status, stop, stopLines } from './run.ts';
import { checkDataFolder, dataFolderNote, dataFolderWarning, storageFolderNotes } from './appdata.ts';
import { CLIENTS, desktopConfigPath, type Client } from './setup.ts';
import { aiServerHint, aiServerLines, CLIENT_TITLES, findAiServers, localSetupEnv, registerAiServers } from './plugin-mcp.ts';
import { fetchSample, writeSample } from './sample.ts';
import {
  checkHandoffViaCore,
  DEFAULT_STORAGE_NAME,
  exportHandoffViaCore,
  exportViaCore,
  exportWorkViaCore,
  handoffExportLines,
  handoffImportLines,
  handoffPlanLines,
  importHandoffViaCore,
  importLines,
  importViaCore,
} from './transfer.ts';
import { toolUsageSummary, usageLines } from './usage.ts';
import { claudeInbox, dropInboxEnv } from './claude-inbox.ts';
import { runWatch, WATCH_RETRY_MS, watchCommand } from './watch.ts';
import { askCoreForCodexWatch, inspectCodexConnection, queueCodexWake, resolveCodex, runCodexWatch } from './watch-codex.ts';
import { codexSandboxAccount, codexShellNextSteps, codexThreadId } from '../../core/src/data-folder.ts';
import { askCoreToEnsureCodexServer } from './codex-server.ts';
import { chatOf, CODEX_THREAD } from '../../core/src/host/start-guide.ts';
import { installIcon, openManager, removeIcon, showStartError } from './start-app.ts';
import {
  advisoryNoticeLines,
  advisoryQuestionLines,
  currentState,
  fetchForInspect,
  inspectAdvisories,
  inspectDir,
  inspectLines,
  INSPECT_GUIDE_SECTION,
  installFile,
  installFolder,
  installFromIndex,
  installFromRegistry,
  isBundleSource,
  isIndexSource,
  isPluginFolder,
  listPlugins,
  login,
  logout,
  newPlugin,
  newPluginLines,
  packPlugin,
  parseWanted,
  pluginEnv,
  publishPlugin,
  readBundleSource,
  readForInspect,
  readPluginGuide,
  refreshAdvisoriesQuietly,
  removeInstalled,
  syncToState,
  unpackForInspect,
  updatePlugins,
  writePackIndex,
} from './plugins.ts';

const HELP = `aic: AiCommunicator, where an AI and a person work while looking at the same concept screen

Usage
  aic start [--background] [--lan]
                               Start the core and the screen
  aic stop                     Stop a core started in the background
  aic open [--print]           Open the screen in your browser. Starts the core in the background if it is not running
  aic app                      Open the AIC manager window, where you open the screen, restart AIC or turn it off. Starts
                               the core in the background if it is not running
  aic app install              Put an AIC icon on the desktop that runs aic app (Windows: desktop, macOS: ~/Applications,
                               Linux: the application menu). Running it again only refreshes the icon
  aic app remove               Remove that icon. It removes only an icon that aic app install made
  aic status [--json]          Show whether the core is running, its address, and the plugin list
  aic usage [--days <N>] [--work <id>] [--json]
                               Show how many characters the AI's tool calls sent and received in the last N days
                               (default 7): per tool, per operation of apply_operation and per work, next to the fixed
                               size of the server instructions and the tool list. The core records every MCP tool call
                               in tool-usage.jsonl in the data folder: only tool and operation names, work ids, the AI
                               app name and sizes, never content. It stays on this computer. AIC_NO_TOOL_USAGE=1 turns
                               recording off. Characters are a relative measure, not exact tokens. It also shows the size
                               of the arguments as they arrived (wire in) and how many characters arrived as \\uXXXX
                               escapes; escapes may come from the AI or from the chat app's own JSON encoder, so this
                               shows what arrived, not the exact token cost
  aic setup <chat app>         Register the MCP server aic in an AI chat app
                               chat apps: ${CLIENTS.join(', ')}
  aic bridge                   Connect a standard input/output chat app to the core (the chat app runs this)
  aic watch [--document <id>]  Print one line and exit when a switch proposal needs the AI's answer or a person's selection
                               has not been read by the AI (the AI runs this in the background). In a Codex shell
                               (CODEX_THREAD_ID is set), it does not wait: it asks the running core to wake that
                               conversation and exits. If the core stops, it tries again for about 3 minutes, so
                               restarting the core does not end it
                               With --chat <number> (AIC puts it in the command it gives a Claude Code conversation), it
                               also tells that conversation when it is its turn in an AI discussion
  aic watch --thread <UUID> [--document <id>]
                               Pass AIC notifications to the given Codex conversation and keep waiting (the core starts
                               Codex in the background)
  aic watch --check-codex [--thread <UUID>]
                               Check the Codex shared server and optional conversation, without watching or queueing.
                               If the server does not answer, it asks the running core to start it and checks once more
  aic check-link <connection> [--yes]
                               Check that the server of an external connection follows the aic-link rules (for makers).
                               With --yes, it really creates a test representation. For a relay connection ("relay": true),
                               it shows the describe output; with --call <action> [--input <JSON>], it makes one test call
  aic export-sample <work id> --out <file>
                               Export the history of a work as a plugin sample file (aic-sample/1). Participant names
                               become "Person" and "AI", and definitions and credentials of external connections are left
                               out. If the core at --port (or AIC_URL) accepts the connection ID in --data, it is used.
                               Otherwise a core is started in the background
  aic copy-db --to <DSN> [--from <DSN>]
                               Copy every table of the storage DB into an empty DB and check that row counts and bytes
                               match for each table. The DSN is postgres://user:password@host:5432/db,
                               mysql://user:password@host:3306/db?encrypt=true or
                               sqlserver://user:password@host:1433/db?encrypt=true (add &trustServerCertificate=true for
                               a server with a self-signed certificate). Originals of large files (over 10MB) are copied
                               before the tables, and the sha256 and byte count of each are checked.
                               Without --from, the source is aic.sqlite in the --data folder. Does nothing if the core of
                               that data folder is running
  aic export --out <file> [--storage <name>]
                               Export every work in a storage to one SQLite file (the [Export all] button on the screen).
                               Without --storage, the default storage is used. An existing file is not overwritten.
                               Connection IDs, originals of large files and files in work folders are left out
  aic export <work id> --out <file> [--originals] [--folder-files]
                               Export one work with its artifacts (text, files made by plugins, images in notes). If the
                               file name ends in .zip, you get the same zip bundle as the work export on the screen (the
                               guide file README.txt, the work file work.sqlite, and outputs/ with the artifacts as plain
                               files). Otherwise (.sqlite) you get one SQLite file of the same shape. With --originals,
                               originals of large files (over 10MB) go into originals/ in the bundle. Without it they are
                               left out. With --folder-files, the files of the work folder that the work recorded go into
                               folder/ in the bundle (never other files there or files that may hold secrets); a .sqlite
                               file never has them. You find work ids in the work list on the screen or in the AI's
                               list_documents, not in aic status
  aic export <work id> --handoff --out <file>
                               Make a bundle to continue the work on another computer (the same person, the same work):
                               the whole work folder except files that may hold keys or passwords, folders whose name
                               starts with a dot (such as .git), links and aic-replaced/, plus the storage information
                               without the password. A work in a database server keeps its host and user name in the
                               bundle, so anyone you give it to can see them. A work in a SQLite storage also carries a
                               copy of the work
  aic import <file> [--storage <name>] [--yes]
                               Add every work from a file made by aic export (.sqlite) or a work bundle (.zip) to a
                               storage (Import on the screen). A file with one work works the same way. From a bundle,
                               work.sqlite inside it is read, and the originals/ and folder/ entries the work recorded.
                               Files in folder/ go to the work folder of the new work. It first shows what it will do and
                               asks. If a work id is taken, the work gets a new id. If a name is taken, an "imported"
                               mark is added to it. A file exported by an older version of aic is upgraded in a copy and
                               imported. A file from a newer version is refused
  aic import <bundle to continue on another computer> [--folder <folder>] [--yes]
                               Continue a work from another computer with a bundle made by aic export --handoff. It
                               first shows the database, the folder and how many files are new, the same or different,
                               and asks. If the database is not registered on this computer, it asks for its password
                               (hidden). A work in a database server opens the same work; a work in a SQLite storage is
                               added as a new copy. Without --folder, the work folder of that work on this computer is
                               used, or a new folder under the data folder. Files that differ are replaced, and the old
                               ones go to aic-replaced/<date-time>/ in the folder. Files only in the folder are kept
  aic folder <work id> [<folder>] [--export-files]
                               Show or set the work folder of a work on this computer, where its material and result
                               files live (AIC writes only in aic-files/ and aic-outputs/ there). Setting it does not
                               move files: the recorded files are checked by their paths and the counts of matching,
                               missing and changed files are shown. A drive root, your user folder, a folder holding the
                               AIC data folder, or a folder of another work is refused. An archive work uses the folder
                               of its original work. Works in a database storage have no work folder. With
                               --export-files, copies of the files whose originals are in the database are written to
                               aic-files/ of the work folder. The files stay in the database, and AIC does not watch the
                               copies
  aic login | aic logout       Get or remove the key for the plugin registry site
  aic plugin new <id> [folder] Create a new plugin folder from the starter template. Without a folder, it is
                               ./plugin-<last part of id>
  aic plugin guide             Show the guide for building plugins
  aic plugin pack [folder]     Check a plugin folder and make a package file (.tgz). If the folder has build.mjs, it runs
                               first. If the manifest has updates.index, it also writes or updates that index file next to
                               the package (section 11 of aic plugin guide)
  aic plugin publish [folder]  Make a package and upload it to the registry site. Like pack, it runs build.mjs first
  aic plugin search <text>     Search the registry site
  aic plugin install <id>[@version] | <package file or URL> | <plugin folder> | <index file URL> [--version <v>]
                               Download and install. Dependencies are downloaded too. A folder is checked and packed
                               first, then installed. An address ending in .json is an index file: it installs the newest
                               version that is not taken down, or the version given with --version
  aic plugin inspect <id>[@version] | <package file or URL> [--out <folder>]
                               Download and unpack into a folder without installing (a security review before you
                               install). It checks the package like install does, does not download dependencies, and
                               needs no login. Without a folder, it is ./aic-inspect-<id>-<version>. Does nothing if an
                               existing folder is not empty. What to check is in section 10 of aic plugin guide
  aic plugin mcp <id> [--client <chat app>] [--print]
                               Show how to register the MCP server that a plugin gives the AI (requires.external[].ai) in
                               each chat app, since each chat app keeps its own list. With --client (claude-code,
                               claude-desktop, codex, gemini-cli) it shows the command, asks, and registers it in that chat
                               app the way aic setup registers aic. --print only shows it. Restart the chat app afterwards
  aic plugin update [id]       Update installed plugins to new versions, from the place each was installed from. With an
                               id and --registry, it updates from that site instead and records it as the new place
  aic plugin remove <id>       Remove an installed plugin (work data stays)
  aic plugin list              Installed plugins and the latest versions on the site or the place they came from
  aic plugin state             Show the state id of the current setup and upload it to the site
  aic plugin sync <state id>   Make the setup of this computer exactly match that state

Common options
  --port <number>              Default ${DEFAULT_PORT}
  --data <folder>              Default ${defaultDataDir()} (AIC_HOME also changes it)

start options: --db <DSN>, --connections <file>, --secrets <file>, --lan (also accept the screen and AIs from other
             computers on 192.168.x.x. The core uses plain http, so anyone on that network who sees the connection ID can read and
             change your works. Use it only on a network you trust)
setup options: --scope user|local|project (claude-code), --config <file> (claude-desktop)
watch options: --document <work id>, --timeout <seconds> (no time limit if left out), --chat <number> and --seen-turn <turn>
             (AIC writes both into the commands it gives the AI; do not make them up)
watch --thread options: --remote <Codex server address>, --remote-auth-token-env <variable name>, --retry-pending (resend
             unhandled notifications that are not in the queue)
check-link options: --yes (also runs send and update), --connections <file>, --secrets <file> (without them,
             connections.json and secrets.json in the data folder), --call <action> and --input <JSON> (relay connections:
             one test call; a send action really sends data)
plugin options: --registry <URL> (AIC_REGISTRY also changes it), --yes (do it without asking), --restart (restart a running
             core without asking), --force (allow a lower version), --exact (sync: remove installed plugins that are
             not in the state), --no-upload (state: do not upload), --out <file> (pack), <folder> (inspect),
             --version <version> (install from an index file),
             --title <name> (new: the name shown on the screen, the last part of the id if left out), --client <chat app>,
             --print and --config <file> (mcp: --config is the Claude Desktop settings file). Only while usage
             stats are on (off by default, turned on on the screen), downloads send an X-AIC-Client header with the aic
             version, OS, AI app name and why it downloads; AIC_NO_STATS=1 turns usage stats off
`;

const COMMON = {
  port: { type: 'string' },
  data: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

function common(values: { port?: string; data?: string }) {
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`The port is not valid: ${values.port}`);
  const data = path.resolve(values.data ?? defaultDataDir());
  return { port, data };
}

async function cmdStart(l: Layout, args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      ...COMMON,
      background: { type: 'boolean' },
      db: { type: 'string' },
      connections: { type: 'string' },
      secrets: { type: 'string' },
      // 없앤 옵션(rawdev 2026-12-04). 옛 시작 명령(다른 컴퓨터의 부팅 때 켜기 같은 것)이 멈추지 않게 받기만 하고 쓰지 않는다. 도움말에는 적지 않는다
      'no-update-check': { type: 'boolean' },
      lan: { type: 'boolean' },
      // 안에서만 쓴다. startBackground 가 뒤에서 켜는 코어에 기록 파일(core.log)을 알린다. 도움말에는 적지 않는다
      'log-file': { type: 'string' },
    },
  });
  const { port, data } = common(values);
  // 뒤에서 켠 코어(rawdev 2026-12-04). 줄마다 시각을 붙이고 켤 때와 끝날 때를 남긴다(core-log.ts). AI 의 start_work 에도 이 파일을 알린다
  const logPath = !values.background && values['log-file'] ? path.resolve(values['log-file']) : undefined;
  if (logPath) {
    installCoreLog(logPath, {
      version: `${version(l)}${l.mode === 'source' ? ' (source)' : ''}`,
      port,
      data,
      secrets: () => {
        const keys = readKeys(data);
        return keys ? [keys.human, keys.ai] : [];
      },
    });
  }
  // 새 버전 확인은 끌 수 없다. 옛 옵션을 주었으면 한 줄로 알리고 평소처럼 확인한다. 뒤에서 켜는 코어에는 넘기지 않는다
  if (values['no-update-check']) console.log('The --no-update-check option was removed; AIC checks for new versions.');
  // 내부망 연결(install-and-cli.md 12절). 고른 사람만 연다. 뒤에서 켜는 코어에도 넘긴다
  const lan = values.lan === true;
  const extra = { db: values.db, connections: values.connections, secrets: values.secrets, lan };
  const checkServer = async (url: string) => {
    if (process.env.AIC_NO_CODEX_SERVER) return;
    const keys = readKeys(data);
    if (!keys) return;
    try {
      const response = await fetch(`${url}/api/codex-server`, { method: 'POST', headers: { authorization: `Bearer ${keys.human}` }, signal: AbortSignal.timeout(15000) });
      if (response.status === 404) {
        console.log('This running core cannot start the Codex shared server. Stop and start AIC with the updated version to enable it.');
        return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const state = await response.json() as { status: string; note: string };
      console.log(`Codex shared server: ${state.status}. ${state.note}`);
    } catch (e) {
      console.log(`Codex shared server could not be checked: ${(e as Error).message}. AIC remains available.`);
    }
  };
  // 화면의 "AI 에게 처음 할 말" 을 짧게 함께 적는다(032 25.1절). AI 대화창은 사람이 따로 켜기 때문이다
  const guide = (actual: number) => {
    for (const line of startGuideLines(l, actual, data)) console.log(line);
  };
  // --lan 으로 켠 코어면 이 망의 화면 주소, 경고, 다른 컴퓨터의 AI 를 붙이는 방법을 적는다. AI 키 값은 적지 않는다
  const network = (info: { port: number; lan?: boolean }) => {
    const keys = readKeys(data);
    if (info.lan && keys) for (const line of lanLines(info.port, data, keys.human)) console.log(line);
  };
  const checkLan = (info: { lan?: boolean }) => {
    if (!lan || info.lan) return;
    console.log('It is running without --lan, so only this computer can connect. To open it to this network, run aic stop and then aic start --lan.');
    process.exitCode = 1;
  };
  const already = await runningCore(data);
  // 여러 대화창이 함께 켜도 코어를 켜는 프로세스는 하나다(start-lock.ts). 무거운 일(새 버전 확인, 공유 서버, 플러그인, 저장소)보다 먼저 정한다.
  // 뒤에서 켜 달라는 부름(--background)은 켜는 프로세스가 아니라 startBackground 가 기다린다
  const lock = already || values.background ? null : takeStartLock(data);
  if (!already && !values.background) {
    if (!lock) {
      if (logPath) {
        // 이 프로세스를 켠 startOrJoin 이 그 코어를 기다린다. 설치 전부터 돌던 옛 bridge 는 켠 프로세스가 끝나면 바로 실패로 보므로, 그 코어가
        // 켜지기를 기다린 뒤에 끝난다
        while (startingPid(data) !== null) await new Promise((r) => setTimeout(r, 200));
        await new Promise((r) => setTimeout(r, 1000));
        noteExitReason('another process is already starting the core for this data folder');
        process.exitCode = ALREADY_STARTING_EXIT;
        return;
      }
      console.log('Another process is already starting AIC for this data folder. Waiting for it.');
      while (startingPid(data) !== null) await new Promise((r) => setTimeout(r, 200));
      return cmdStart(l, args);
    }
    // 위에서 본 뒤 표시를 얻기 전에 다른 프로세스가 켜기를 마쳤을 수 있다
    if (await runningCore(data)) {
      lock.release();
      return cmdStart(l, args);
    }
  }
  // 새 버전 알리기(035 14절). 알리기만 하고 설치는 사람이 적힌 명령으로 한다. 요청마다 2초를 넘지 않고 실패해도 켜기는 그대로다.
  // 결과는 update-check.json 에 남아 곧 켜지는 코어가 다시 묻지 않고 화면에 보인다
  const updates = checkStartUpdates(l, data, already?.info ?? null);
  const notify = async () => {
    for (const line of updateLines(await updates)) console.log(line);
  };
  if (already) {
    if (logPath) noteExitReason('a core was already running for this data folder');
    console.log(`Already running (process ${already.info.pid}).`);
    // --lan 없이 켠 코어는 이 컴퓨터만 받는다. 켠 채로 망을 열 수 없으므로 끄고 다시 켜라고 알린다(install-and-cli.md 12절 5번)
    checkLan(already.info);
    await checkServer(already.info.url);
    console.log(`Screen: ${already.screen}`);
    network(already.info);
    await notify();
    guide(already.info.port);
    return;
  }
  // run.json 의 주소나 켤 포트에서 코어가 답하는데 이 데이터 폴더의 키를 거절하면 새로 켜지 않는다(2026-12-08). 꺼진 것이 아니라 다른 데이터
  // 폴더로 켠 코어이거나, Store 판 앱이 갈라 놓은 사본의 키다. 켜면 한 데이터 폴더에 코어가 둘이 되거나 사본의 저장소를 연다
  await refuseIfKeyRejected(data, port).catch((e: Error) => {
    if (logPath) noteExitReason('a core that does not accept the connection ID of this data folder answers');
    throw e;
  });
  if (values.background) {
    // 뒤에서 켜는 코어는 다른 프로세스라, 확인을 끝내고 켜야 그 코어가 같은 것을 다시 묻지 않는다
    await updates;
    const started = await startDetached({ layout: l, port, data, ...extra });
    await checkServer(started.info.url);
    // 그사이 다른 프로세스(대화창의 bridge)가 켠 코어면 이 명령의 옵션은 쓰이지 않았다
    console.log(started.already ? `Already running (process ${started.info.pid}).` : `Started in the background (process ${started.info.pid}). To stop it, run aic stop.`);
    checkLan(started.info);
    // 코어가 멈추면 까닭은 이 파일의 끝에 있다(rawdev 2026-12-04)
    console.log(`Log: ${logFile(data)}`);
    console.log(`Screen: ${started.screen}`);
    network(started.info);
    await notify();
    guide(started.info.port);
    return;
  }
  // 이 프로세스에서 켜는 코어는 확인과 함께 켠다. 코어의 확인은 이 확인이 끝난 뒤에 돌아 그 결과를 쓴다(updates.ts 의 oneAtATime)
  // aic stop 은 요청으로 끈다(POST /api/stop). 저장소를 닫은 뒤 끝난다(Windows 는 신호로 끄면 정리 없이 끝난다)
  let stopNow = () => undefined as void;
  // 새 프로세스로 다시 켜기(start-app.md 3절). 뒤에서 켠 코어만 받는다. 터미널에서 켠 코어는 그 창이 주인이다
  let relaunchNow = () => undefined as void;
  const started = await startHere({
    layout: l,
    port,
    data,
    ...extra,
    codexServer: true,
    ...(logPath ? { coreLog: logPath } : {}),
    log: (line) => console.log(line),
    onStopRequest: () => stopNow(),
    ...(logPath ? { onRelaunchRequest: () => relaunchNow() } : {}),
  }).catch((e: Error) => {
    // 켜지 못한 까닭(포트, 저장소)은 main 의 fail 이 바로 앞 줄에 적는다
    if (logPath) noteExitReason('could not start');
    throw e;
  });
  // run.json 을 썼으므로 이제 기다리던 프로세스가 이 코어를 찾는다
  lock?.release();
  console.log(`Data folder: ${data}`);
  console.log(`Screen: ${started.screen}`);
  network(started.info);
  console.log(`MCP settings: ${started.core.mcpFile}`);
  await notify();
  // 뒤에서 켠 코어의 기록에는 사람에게 하는 안내를 적지 않는다. 그 안내는 aic start --background 가 터미널에 적었다
  if (!logPath) {
    guide(started.info.port);
    console.log('Press Ctrl+C to stop.');
  }
  // 포트 0 으로 켰으면 실제로 연 포트다. 같은 주소로 돌아와야 열려 있는 화면이 다시 붙는다
  const runPort = started.info.port;
  // why 는 기록 파일의 끝날 때 줄(Core stopped)에 적는 까닭이고, again 은 끝나며 새 코어를 켤지다
  let ending = false;
  let relaunch = false;
  const shutdown = (why: string, again = false) => {
    // 다시 켜는 사이에 끄라고 하면 끈다. 끄는 사이에 다시 켜라고 하면 그대로 끈다
    if (ending && !again) relaunch = false;
    if (ending) return;
    ending = true;
    relaunch = again;
    noteExitReason(why);
    // 다시 켜는 동안 대화창의 bridge 가 --lan 과 --db 없이 먼저 켜지 않게, 닫기 전에 표시를 얻어 새 프로세스에 넘긴다(start-lock.ts)
    const next = again ? takeStartLock(data) : null;
    // 포트와 저장소를 놓은 뒤에 새 코어를 켠다. 닫다가 난 오류는 적어 두고 이어서 켠다. 이 프로세스가 끝나면 어차피 놓는다
    const closed = started.stop().catch((e: Error) => {
      if (!relaunch) throw e;
      console.error(`Could not close the core cleanly before the restart: ${e.message}`);
    });
    closed
      .then(async () => {
        if (relaunch) await startNext(l, data, runPort, extraArgs(extra), next).catch((e: Error) => console.error(`Could not start the new core: ${e.message}`));
      })
      .then(() => process.exit(0));
  };
  stopNow = () => shutdown('stop request (aic stop)');
  relaunchNow = () => shutdown('restart request (AIC manager window)', true);
  process.on('SIGINT', () => shutdown('signal SIGINT'));
  process.on('SIGTERM', () => shutdown('signal SIGTERM'));
  process.on('SIGHUP', () => shutdown('signal SIGHUP'));
  // 창을 닫을 때(Windows 의 SIGBREAK)도 저장소를 닫고 끈다(main.ts 와 같다)
  if (process.platform === 'win32') process.on('SIGBREAK', () => shutdown('signal SIGBREAK'));
}

async function cmdStop(args: string[]) {
  const { values } = parseArgs({ args, options: COMMON });
  const { data } = common(values);
  const result = await stop(data);
  for (const line of stopLines(result)) console.log(line);
  // 키를 거절한 까닭이 Store 판 앱의 사본이면 그 안내를 붙인다(appdata.ts)
  const warning = result.outcome === 'refused' ? dataFolderWarning(checkDataFolder(data)) : null;
  if (warning) console.log(`Warning: ${warning}`);
  // 코어가 아직 켜져 있을 수 있다
  if (result.outcome === 'unconfirmed' || result.outcome === 'refused') process.exitCode = 1;
}

function openBrowser(url: string): void {
  openInBrowser(url, () => console.error('Could not open the browser. Paste the address above into your browser.'));
}

async function cmdOpen(l: Layout, args: string[]) {
  const { values } = parseArgs({ args, options: { ...COMMON, print: { type: 'boolean' } } });
  const { port, data } = common(values);
  const info = await ensureRunning(l, data, port);
  const keys = readKeys(data);
  if (!keys) fail(`keys.json with the connection IDs is missing: ${data}`);
  const url = screenUrl(info.url, keys.human);
  console.log(`Screen: ${url}`);
  if (!values.print) openBrowser(url);
}

/** 관리 창과 그 아이콘(start-app.md). */
async function cmdApp(l: Layout, args: string[]) {
  const { values, positionals } = parseArgs({ args, options: COMMON, allowPositionals: true });
  const { port, data } = common(values);
  const icon = { layout: l, port, data, ...(process.env.AIC_APP_DIR ? { dir: path.resolve(process.env.AIC_APP_DIR) } : {}) };
  switch (positionals[0]) {
    case undefined:
      try {
        const opened = await openManager(l, port, data);
        console.log(opened ? 'Opened the AIC manager window.' : 'AIC is running. The manager window was not opened, because AIC_NO_BROWSER is set.');
      } catch (e) {
        // 아이콘으로 켜면 이 출력이 보이지 않으므로 화면으로도 알린다
        const file = showStartError((e as Error).message, data);
        fail(`${(e as Error).message}\nThe same text is in ${file}`);
      }
      return;
    case 'install':
      console.log(`The AIC icon is ready: ${await installIcon(icon)}\nDouble-click it to start AIC. If you later move or reinstall Node.js or AIC and the icon does nothing, run aic app install again.`);
      return;
    case 'remove': {
      const file = removeIcon(icon);
      console.log(file ? `Removed the AIC icon: ${file}` : 'There is no AIC icon to remove.');
      return;
    }
    default:
      fail(`Unknown command: aic app ${positionals[0]}. Use aic app, aic app install or aic app remove.`, 2);
  }
}

async function cmdStatus(args: string[]) {
  const { values } = parseArgs({ args, options: { ...COMMON, json: { type: 'boolean' } } });
  const { data } = common(values);
  const st = await status(data);
  const info = st.running ? st.info : null;
  // run.json 이 낡아 그 주소에서 다른 프로세스의 코어가 답하면 run.json 의 번호를 켜진 코어로 보이지 않는다
  const stale = staleRun(st) ? { runPid: st.info!.pid, answeredPid: st.answered!, url: st.info!.url } : null;
  // run.json 의 주소에서 코어가 답하는데 이 데이터 폴더의 키를 거절한다(2026-12-08). 켜진 코어로 보이지 않고, 새로 켜지도 않는다
  const refused = st.refused && st.info ? { runPid: st.info.pid, url: st.info.url } : null;
  // 데이터 폴더가 Store 판 앱의 사본으로 갈라졌거나 옛 기본 폴더(AppData 아래)를 쓰는 중이면 알린다(appdata.ts)
  const note = dataFolderNote(checkDataFolder(data));
  // 그 전에 AppData 아래로 등록한 SQLite 저장소도 같은 까닭으로 알린다(rawdev 2026-12-08). --db 는 run.json 에 없어 켤 때의 로그에만 적는다
  const storageNotes = storageFolderNotes(data);
  if (values.json) {
    console.log(
      JSON.stringify(
        {
          running: st.running,
          data,
          ...(info ? { pid: info.pid, port: info.port, url: info.url, mcp: `${info.url}/mcp`, lan: info.lan === true, version: info.version, startedAt: info.startedAt, plugins: info.plugins, ...(info.pluginNotes?.length ? { pluginNotes: info.pluginNotes } : {}) } : {}),
          ...(stale ? { stale } : {}),
          ...(refused ? { refused } : {}),
          ...(note ? { dataFolderWarning: note } : {}),
          ...(storageNotes.length > 0 ? { storageFolderWarnings: storageNotes } : {}),
        },
        null,
        2,
      ),
    );
    return;
  }
  console.log(`Data folder: ${data}`);
  if (note) console.log(`Warning: ${note}`);
  for (const line of storageNotes) console.log(`Warning: ${line}`);
  // 등록 사이트의 알림에 답할 것(036 18절). 화면을 닫았어도 여기서 알게 한다. 마지막으로 받은 알림 파일만 읽고 사이트에는 묻지 않는다
  const asks = advisoryQuestionLines(data);
  if (stale) {
    console.log(`run.json is stale. The core that answered at its address (${stale.url}) is process ${stale.answeredPid}, not process ${stale.runPid} from run.json. aic stop will not stop that core.`);
    for (const line of asks) console.log(line);
    return;
  }
  if (refused) {
    console.log(
      `The core at ${refused.url} (process ${refused.runPid} in run.json) answers, but it does not accept the connection ID of this data folder. It may be a core started with a different data folder, or a Microsoft Store chat app may be using its own copy of this data folder. AIC does not start a new core while it answers, and aic stop will not stop it.`,
    );
    for (const line of asks) console.log(line);
    return;
  }
  if (!info) {
    console.log('Not running. Start it with aic start or aic open.');
    for (const line of asks) console.log(line);
    return;
  }
  console.log(`Running (process ${info.pid}, since ${info.startedAt}).`);
  console.log(`Address: ${info.url}  (port ${info.port})`);
  // 다른 컴퓨터가 붙을 수 있는지(install-and-cli.md 12절 5번)
  console.log(`Network: ${info.lan ? 'this computer and 192.168.x.x (started with --lan)' : 'this computer only'}`);
  console.log(`MCP: ${info.url}/mcp`);
  console.log(`Plugins: ${info.plugins.map((p) => `${p.id} ${p.version}${p.title ? ` (${p.title})` : ''}${p.origin === 'installed' ? ' [installed]' : ''}`).join(', ') || 'none'}`);
  // 저장소의 작업이 쓰는데 이 컴퓨터에 없는 플러그인(plugin-source-updates 4절). 저장소에 적힌 곳이 이 컴퓨터의 등록 사이트가 아니면 곳과 명령을 적는다
  for (const n of info.pluginNotes ?? []) console.log(`Storage: ${n}`);
  for (const line of asks) console.log(line);
}

/** 코어가 데이터 폴더에 적은 도구 호출의 글자 수를 합쳐 보인다(rawdev 2026-12-09, usage.ts). 파일만 읽고 코어를 켜지 않는다. */
async function cmdUsage(args: string[]) {
  const { values } = parseArgs({ args, options: { ...COMMON, days: { type: 'string' }, work: { type: 'string' }, json: { type: 'boolean' } } });
  const { data } = common(values);
  const days = values.days === undefined ? 7 : Number(values.days);
  if (!Number.isFinite(days) || days <= 0) fail(`--days must be a positive number of days: ${values.days}`, 2);
  if (values.work !== undefined && values.work === '') fail('Give --work a work id', 2);
  const summary = toolUsageSummary(data, { days, ...(values.work ? { work: values.work } : {}) });
  if (values.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  for (const line of usageLines(summary)) console.log(line);
}

async function cmdSetup(l: Layout, args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { ...COMMON, scope: { type: 'string' }, config: { type: 'string' } } });
  const client = positionals[0] as Client | undefined;
  if (!client || !CLIENTS.includes(client)) fail(`Choose one chat app: ${CLIENTS.join(', ')}`, 2);
  const scope = values.scope as 'user' | 'local' | 'project' | undefined;
  if (scope && !['user', 'local', 'project'].includes(scope)) fail('--scope must be one of user, local, project', 2);
  const { port, data } = common(values);
  const result = await register({ layout: l, port, data, client, scope, config: values.config, log: (line) => console.log(line) });
  if (result.outcome === 'registered' && !result.running) console.log('The core is not running. Start it with aic start or aic open. For Claude Desktop and Codex, the core starts in the background when the chat app calls it.');
}

async function cmdBridge(l: Layout, args: string[]) {
  // 이 대화의 받은 편지함은 맨 먼저 읽고 환경에서 지운다. 아래에서 켜는 코어가 물려받지 않게 한다. AIC_WAKE=watch 면 쓰지 않는다
  const inbox = process.env.AIC_WAKE === 'watch' ? null : claudeInbox();
  dropInboxEnv();
  const { values } = parseArgs({ args, options: { ...COMMON, 'no-start': { type: 'boolean' } } });
  const { port, data } = common(values);
  // 빈 환경 변수는 주지 않은 것으로 본다. 코어가 다시 켜지면 bridge 가 이 함수로 주소를 다시 구해 다시 붙는다(032 35절). 꺼져 있으면
  // 뒤에서 켠다. 그래서 사람은 코어를 따로 켜지 않는다.
  const fixed = process.env.AIC_URL || undefined;
  const resolve = async () => {
    const url = fixed ?? `${values['no-start'] ? (readRun(data)?.url ?? `http://127.0.0.1:${port}`) : await coreUrl(l, data, port)}/mcp`;
    const key = process.env.AIC_KEY || readKeys(data)?.ai;
    if (!key) throw new Error(`Could not find the AI's connection ID. Set the AIC_KEY environment variable, or run aic start once with ${data}.`);
    return { url, key };
  };
  // 처음에 붙을 곳을 구하지 못하면 대화창이 까닭을 볼 수 있게 그 글을 내고 끝낸다
  let first: Awaited<ReturnType<typeof resolve>> | null = await resolve().catch((e: Error) => fail(e.message, /Could not find the AI's connection ID/.test(e.message) ? 2 : 1));
  await runBridge(async () => {
    const t = first ?? (await resolve());
    first = null;
    return t;
  }, undefined, inbox ? {
    inbox,
    // 메시지를 옮기는 코어와 같은 차례로 찾는다. 코어를 켜지는 않는다. 두 주소는 대화창이 도구를 부른 뒤에 읽으므로 그때는 코어가 켜져 있다
    address: () => fixed?.replace(/\/mcp\/?$/, '') ?? readRun(data)?.url ?? `http://127.0.0.1:${port}`,
    key: () => process.env.AIC_KEY || readKeys(data)?.ai || null,
  } : undefined);
}

async function cmdWatch(l: Layout, args: string[]) {
  // chat 은 코어가 이 대화에 준 명령에 든 번호이고, seen-turn 은 앞의 명령이 끝나며 알린 차례다(turn-taking.md 4절, 5절)
  const { values } = parseArgs({ args, options: { ...COMMON, document: { type: 'string' }, chat: { type: 'string' }, 'seen-turn': { type: 'string' }, timeout: { type: 'string' } } });
  const { port, data } = common(values);
  let timeoutMs: number | undefined;
  if (values.timeout !== undefined) {
    const seconds = Number(values.timeout);
    if (!Number.isFinite(seconds) || seconds <= 0) fail(`--timeout is not valid: ${values.timeout}`, 2);
    timeoutMs = seconds * 1000;
  }
  const chat = chatOf(values.chat);
  if (values.chat !== undefined && !chat) fail('--chat must be the number in the command that AIC gave this conversation.', 2);
  // 코어를 켜지 않는다. 빈 환경 변수는 주지 않은 것으로 본다. AIC_URL 은 bridge 처럼 /mcp 로 끝나도 된다.
  const fixed = process.env.AIC_URL?.replace(/\/mcp\/?$/, '') || undefined;
  const direct = `http://127.0.0.1:${port}`;
  // 코어가 다른 포트로 다시 켜질 수 있어 이을 때마다 다시 읽는다. run.json 을 한 번 보았으면, 그것이 없는 동안은 코어가 꺼진 것이다. 그때 기본 포트로
  // 붙으면 다른 데이터 폴더의 코어에 붙어 연결 ID 가 틀렸다며 끝날 수 있다
  let recorded = false;
  const address = (): string | null => {
    if (fixed) return fixed;
    const run = readRun(data)?.url;
    if (run) recorded = true;
    return run ?? (recorded ? null : direct);
  };
  const key = process.env.AIC_KEY || readKeys(data)?.ai;
  if (!key) fail(`Could not find the AI's connection ID. Set the AIC_KEY environment variable, or run aic start once with ${data}.`, 2);
  // Codex 의 셸이다(2026-12-08). 이 명령이 끝나도 Codex 는 깨지 않으므로 기다리지 않고 코어에 그 대화의 watcher 를 켜 달라고 한다
  const codexThread = codexThreadId();
  if (codexThread) return watchFromCodex(address() ?? direct, key, codexThread);
  const result = await runWatch({
    url: address,
    key,
    document: values.document,
    timeoutMs,
    retryForMs: WATCH_RETRY_MS,
    ...(chat ? { chat, inbox: claudeInbox(), seenTurn: values['seen-turn'], command: `${watchCommand(l, port, data)}${values.timeout ? ` --timeout ${Number(values.timeout)}` : ''}` } : {}),
  });
  // 출력을 다 내보낸 뒤에 끝낸다.
  process.stdout.write(`${result.line}
`, () => process.exit(result.code));
}

/**
 * Codex 의 셸에서 부른 aic watch, 또는 Codex 의 샌드박스 계정이 부른 aic watch --thread(2026-12-08). 기다리지 않고 켜진 코어에 그 대화를 깨우는
 * watcher 를 켜 달라고 한 뒤 한 줄로 알리고 끝낸다(watch-codex.ts 의 askCoreForCodexWatch). 코어에 닿지 못했거나 코어가 켜지 못했으면 1 이다.
 */
async function watchFromCodex(url: string, key: string, thread: string): Promise<void> {
  if (!CODEX_THREAD.test(thread)) fail(`This is Codex, but CODEX_THREAD_ID (${thread}) is not a conversation UUID, so nothing was asked. Call start_work of the aic MCP server with codex_thread instead.`, 2);
  const r = await askCoreForCodexWatch({ url, key, thread: thread.toLowerCase() });
  // 출력을 다 내보낸 뒤에 끝낸다
  process.stdout.write(`${r.lines.join('\n')}\n`, () => process.exit(r.code));
}

/** aic watch 에서 Codex 대화로 보내는 쪽을 고르는 옵션들. */
const CODEX_WATCH_OPTION = /^--(?:thread|remote|remote-auth-token-env|retry-pending|check-codex)(?:=|$)/;

async function cmdWatchCodex(args: string[]) {
  dropInboxEnv();
  const { values } = parseArgs({ args, options: {
    ...COMMON, thread: { type: 'string' }, document: { type: 'string' }, remote: { type: 'string' },
    'remote-auth-token-env': { type: 'string' }, 'retry-pending': { type: 'boolean' },
    'check-codex': { type: 'boolean' },
  } });
  const thread = values.thread?.toLowerCase();
  if ((!thread && !values['check-codex']) || (thread !== undefined && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(thread))) fail('Give --thread the UUID of the Codex conversation to connect.', 2);
  const remote = values.remote;
  const tokenEnv = values['remote-auth-token-env'];
  if (remote !== undefined && !/^(?:unix|wss?):\/\//.test(remote)) fail('--remote must start with unix://, ws://, or wss://.', 2);
  if (tokenEnv !== undefined && (!values.remote || !/^[a-z_][a-z_0-9]*$/i.test(tokenEnv) || !process.env[tokenEnv])) {
    fail('Give --remote-auth-token-env the name of an environment variable that has a value, and set --remote.', 2);
  }
  // Codex 의 Windows 샌드박스 계정이다(2026-12-08). 그 계정의 Codex 는 사람 계정의 공유 서버가 아니라 샌드박스 계정의 집 폴더에서 소켓을 찾다가
  // 실패한다(os error 10061). 그래서 Codex 를 부르지 않는다. 대화 번호만 준 --thread 는 사람의 계정으로 도는 코어에 맡기고, 점검과 다른 옵션은
  // 샌드박스 밖에서 돌리라는 글로 멈춘다
  const sandbox = codexSandboxAccount();
  if (sandbox) {
    if (values['check-codex'] || remote !== undefined || tokenEnv !== undefined || values['retry-pending'] || values.document !== undefined || !thread) {
      fail(
        `This ran inside Codex's sandbox (Windows account ${sandbox}), which cannot reach the Codex shared server of the person's account or write the AIC data folder, so ${values['check-codex'] ? 'nothing was checked' : 'no watcher was started'}.\n${codexShellNextSteps(thread ?? codexThreadId())}`,
      );
    }
    const { port, data } = common(values);
    const url = process.env.AIC_URL?.replace(/\/mcp\/?$/, '') || readRun(data)?.url || `http://127.0.0.1:${port}`;
    const key = process.env.AIC_KEY || readKeys(data)?.ai;
    if (!key) fail(`Could not find the AI's connection ID. Set the AIC_KEY environment variable, or run aic start once with ${data}.`, 2);
    return watchFromCodex(url, key, thread);
  }
  if (values['check-codex']) {
    const check = () => inspectCodexConnection({ codex: resolveCodex(), thread, remote, tokenEnv, signal: AbortSignal.timeout(10000) });
    let result: Awaited<ReturnType<typeof check>>;
    try {
      result = await check();
    } catch (e) {
      // 고른 서버(--remote)가 아니면, 이 데이터 폴더로 켠 코어에 공유 서버를 확인하고 없으면 켜 달라고 한 뒤 한 번 더 점검한다(rawdev 2026-12-08).
      // 코어가 켠 공유 서버가 멈추면 aic start 를 다시 하기 전에는 돌아오지 않았다. 사람 키는 aic start 가 같은 요청에 쓰는 것이다
      if (remote !== undefined) throw e;
      const { data } = common(values);
      const asked = await askCoreToEnsureCodexServer({ url: process.env.AIC_URL?.replace(/\/mcp\/?$/, '') || readRun(data)?.url, key: readKeys(data)?.human });
      // 무엇을 해 보았는지(점검의 첫 줄)와 다음에 할 일을 적는다
      if (!asked.ready) fail(`${(e as Error).message.split('\n')[0]}\n${asked.line}`);
      console.log(asked.line);
      result = await check();
    }
    console.log('Codex shared server: reachable.');
    if (result.serverAgent) console.log(`Server: ${result.serverAgent}`);
    if (result.thread) console.log(`Conversation ${result.thread}: ${result.loaded === true ? 'loaded on this server' : result.loaded === false ? 'stored, but not loaded on this server' : 'found; loaded state unavailable'}.`);
    console.log('Live notification delivery is not verified by this check. No watcher was started and no notification was queued.');
    return;
  }
  // --check-codex에서만 대화 번호를 생략한다. 아래는 원래 Codex 감시 경로다.
  if (!thread) return;

  const { port, data } = common(values);
  const url = process.env.AIC_URL?.replace(/\/mcp\/?$/, '') || readRun(data)?.url || `http://127.0.0.1:${port}`;
  const key = process.env.AIC_KEY || readKeys(data)?.ai;
  if (!key) fail(`Could not find the AI's connection ID. Set the AIC_KEY environment variable, or run aic start once with ${data}.`, 2);
  const stop = new AbortController();
  const onStop = () => stop.abort();
  process.once('SIGINT', onStop);
  process.once('SIGTERM', onStop);
  const state = (status: string, note: string) => {
    console.log(`${status}: ${note}`);
    process.send?.({ type: 'aic-codex-watch', status, note });
  };
  const connection = () => ({ codex: resolveCodex(), thread, remote, tokenEnv, signal: stop.signal });
  try {
    state('connecting', `Checking the connection for Codex conversation ${thread}. No notification has been sent.`);
    const result = await runCodexWatch({
      url, key, data, thread, document: values.document, signal: stop.signal, retryPending: values['retry-pending'], log: console.log,
      // 보낼 때마다 찾는다. 찾지 못한 실패도 보내지 않은 알림으로 다룬다
      prepare: async () => {
        const checked = await inspectCodexConnection(connection());
        if (checked.loaded !== true) return 'Shared server connected and conversation found. Desktop delivery is awaiting confirmation; watching for AIC notifications.';
      },
      status: state,
      send: (wake, delivery) => queueCodexWake(connection(), wake, console.log, delivery),
    });
    if (result.line) console.log(result.line);
    if (result.code !== 4) process.exitCode = result.code;
  } catch (e) {
    if (!stop.signal.aborted) {
      state((e as { notSent?: boolean }).notSent ? 'failed' : 'uncertain', (e as Error).message);
      // Codex 의 셸에서 AI 가 직접 켠 것이면 다음에 할 일을 붙인다(rawdev 2026-12-08). 코어가 켠 watcher(IPC 가 있다)는 코어가 붙인다
      if (!process.send && codexThreadId()) throw new Error(`${(e as Error).message}\n${codexShellNextSteps(thread)}`);
      throw e;
    }
    console.log('Stopped the connection. A notification that was being sent is checked for handling in AIC when you run this again.');
  } finally {
    process.removeListener('SIGINT', onStop);
    process.removeListener('SIGTERM', onStop);
  }
}

/** 제조사 점검(032 31.5절). 코어를 켜지 않고 연결 정의의 서버에 붙는다. 실패가 하나라도 있으면 종료 코드 1 이다. */
async function cmdCheckLink(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { ...COMMON, yes: { type: 'boolean', short: 'y' }, connections: { type: 'string' }, secrets: { type: 'string' }, call: { type: 'string' }, input: { type: 'string' } },
  });
  const name = positionals[0];
  if (!name) fail('Give the name of the connection to check (for example aic check-link figma)', 2);
  const { data } = common(values);
  // 중개기 연결의 시험 호출(relay.md 4절 5번). 입력은 JSON 글이다
  let input: unknown;
  if (values.input !== undefined) {
    if (!values.call) fail('Give --input together with --call <action>', 2);
    try {
      input = JSON.parse(values.input);
    } catch {
      fail('--input must be JSON (for example --input \'{"view":"orders"}\')', 2);
    }
  }
  const report = await checkLink({
    name,
    connections: path.resolve(values.connections ?? path.join(data, 'connections.json')),
    secrets: path.resolve(values.secrets ?? path.join(data, 'secrets.json')),
    // 점검은 작업 없이 돌므로 기본 저장소의 OAuth 로그인을 쓴다(032 46.2절 3번)
    storage: defaultStorageIn(data),
    write: values.yes ?? false,
    ...(values.call ? { relayCall: { action: values.call, ...(input !== undefined ? { input } : {}) } } : {}),
  });
  // 출력을 다 내보낸 뒤에 끝낸다. 표준 입출력 서버의 프로세스가 남아도 기다리지 않는다.
  process.stdout.write(`${report.lines.join('\n')}\n`, () => process.exit(report.code));
}

/**
 * 예제 내보내기(037 5.2절). 켜진 코어의 호스트 API 를 사람 키로 부른다. aic open 처럼 꺼져 있으면 뒤에서 켠다. 내보낸 파일은
 * 플러그인 폴더에 두고 manifest 의 samples 에 적는다.
 */
async function cmdExportSample(l: Layout, args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { ...COMMON, out: { type: 'string' } } });
  const document = positionals[0];
  if (!document) fail('Give the id of the work to export (for example aic export-sample doc-1 --out samples/first.json)', 2);
  if (!values.out) fail('Give the file to write with --out <file> (for example --out samples/first.json)', 2);
  const { port, data } = common(values);
  // aic start 가 아니라 main.ts 에 --port 와 --data 를 주고 켠 코어도 쓴다(process-log 세션 요청, 2026-11-18). 그 데이터 폴더의 사람 키로
  // AIC_URL 이나 --port 의 주소가 답하면 그 코어에서 받고, 아니면 aic open 처럼 뒤에서 켠다.
  const known = readKeys(data);
  const direct = process.env.AIC_URL?.replace(/\/mcp\/?$/, '') || `http://127.0.0.1:${port}`;
  const url = known && (await reachable(direct, known.human)) === 'ok' ? direct : (await ensureRunning(l, data, port)).url;
  const keys = known ?? readKeys(data);
  if (!keys) fail(`keys.json with the connection IDs is missing: ${data}`);
  const r = writeSample(path.resolve(values.out), await fetchSample(url, keys.human, document));
  console.log(`Exported the sample: ${r.file} (${r.revisions} revision(s), ${r.chars.toLocaleString('en-US')} characters, plugins ${r.plugins.join(', ')})`);
  for (const w of r.warnings) console.log(`Warning: ${w}`);
  console.log('Participant names were changed to "Person" and "AI", and definitions and credentials of external connections were left out. Text written in the work is kept as it is, so open the file before you upload it and check that it has no personal information.');
}

/**
 * 저장 DB 옮기기(032 2.3절). 코어를 켜지 않고 두 DB 를 열어 모든 표를 빈 DB 로 옮긴 뒤, 옮길 곳의 같은 transaction 안에서 다시 읽어
 * 표마다 줄 수와 바이트(sha256)를 견준다. 다르면 넣은 것을 모두 버린다. 큰 파일의 원본(032 37절)은 옮길 곳이 비어 있는지와 스키마를 먼저 본
 * 뒤 표보다 먼저 옮기고, 원본마다 sha256 과 바이트 수를 확인한다. 원본을 옮기다 실패하면 표는 옮기지 않으므로 같은 명령을 다시 부를 수 있다.
 * 옮길 SQLite 파일의 데이터 폴더로 코어가 켜져 있으면 하지 않는다. DSN 의 비밀번호는 출력에 적지 않는다.
 */
async function cmdCopyDb(args: string[]) {
  const { values } = parseArgs({ args, options: { ...COMMON, from: { type: 'string' }, to: { type: 'string' } } });
  if (!values.to) {
    fail(
      'Give the DSN of the destination with --to (for example --to postgres://user@127.0.0.1:5432/aic, --to mysql://user@127.0.0.1:3306/aic or --to sqlserver://user@127.0.0.1:1433/aic)',
      2,
    );
  }
  const { port, data } = common(values);
  const to = values.to;
  const from = values.from ?? `sqlite:${path.join(data, 'aic.sqlite')}`;
  const fileOf = (dsn: string) => (dsn.startsWith('sqlite:') ? path.resolve(dsn.slice('sqlite:'.length)) : null);
  const fromFile = fileOf(from);
  if (fromFile !== null && !fs.existsSync(fromFile)) fail(`The SQLite file to copy does not exist: ${fromFile}`);
  if (from === to || (fromFile !== null && fromFile === fileOf(to))) fail('The source and the destination are the same');
  if (fromFile !== null) {
    // aic start 로 켠 코어(run.json)와, main.ts 로 켜 run.json 이 없어도 --port 에서 그 데이터 폴더의 키로 답하는 코어를 본다.
    const folder = path.dirname(fromFile);
    const running = await runningCore(folder);
    if (running) fail(`The core of data folder ${folder} is running (process ${running.info.pid}). Stop it with aic stop, then copy`);
    const keys = readKeys(folder);
    const direct = `http://127.0.0.1:${port}`;
    if (keys && (await reachable(direct, keys.human)) === 'ok') fail(`The core at ${direct} accepts the connection ID of data folder ${folder}. Stop that core, then copy`);
  }
  const source = await openStorage(from);
  try {
    const target = await openStorage(to);
    try {
      // 큰 파일의 원본(history 밖의 보관소)을 표보다 먼저 옮긴다(copy.ts 의 copyDatabase). 오래 걸릴 수 있으므로 시작할 때 한 줄을 낸다
      const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
      const { tables, originals } = await copyDatabase(source, target, { onOriginals: (files, bytes) => console.log(`Copying ${files} original(s) of large files (${mb(bytes)}MB).`) });
      const rows = (name: string) => (tables.find((t) => t.table === name)?.rows ?? 0).toLocaleString('en-US');
      const total = tables.reduce((n, t) => n + t.rows, 0);
      console.log(`Copied: from ${describeDsn(from)} to ${describeDsn(to)}`);
      console.log(`${tables.length} table(s), ${total.toLocaleString('en-US')} row(s) (works ${rows('documents')}, revisions ${rows('revisions')}, blobs ${rows('blobs')}, participants ${rows('participants')}, keys ${rows('access_keys')})`);
      console.log('Read everything again inside a transaction on the destination and confirmed that the row count and the sha256 of the bytes match for each table.');
      if (originals.files > 0) console.log(`Also copied ${originals.files} original(s) of large files (${mb(originals.bytes)}MB, ${originals.bytes} bytes). Checked the sha256 and byte count of each original.`);
      if (originals.missing > 0) console.log(`${originals.missing} original(s) of large files were not in the source and could not be copied. At the destination, those files also show only the reduced image.`);
      console.log('To start with this DB, run aic start --db <DSN of the destination>. The connection IDs in keys.json of the same data folder still work.');
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
}

/** 켜진 코어의 주소와 사람 키. 그 데이터 폴더의 키로 --port(또는 AIC_URL)가 답하면 그것을 쓰고, 아니면 뒤에서 켠다(export-sample 과 같다). */
async function coreFor(l: Layout, port: number, data: string): Promise<{ url: string; human: string }> {
  const known = readKeys(data);
  const direct = process.env.AIC_URL?.replace(/\/mcp\/?$/, '') || `http://127.0.0.1:${port}`;
  const url = known && (await reachable(direct, known.human)) === 'ok' ? direct : (await ensureRunning(l, data, port)).url;
  const keys = known ?? readKeys(data);
  if (!keys) fail(`keys.json with the connection IDs is missing: ${data}`);
  return { url, human: keys.human };
}

/** 저장소 전체 내보내기(032 2.3절 6번, 화면의 [전체 내보내기])와 작업 하나 내보내기(032 35절, 작업 id 를 주었을 때). */
async function cmdExport(l: Layout, args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { ...COMMON, out: { type: 'string' }, storage: { type: 'string' }, originals: { type: 'boolean' }, 'folder-files': { type: 'boolean' }, handoff: { type: 'boolean' } },
  });
  if (positionals.length > 1) fail('Give only one work id. Export several works one at a time, or export the whole storage (aic export --out works.sqlite)', 2);
  if (!values.out) fail('Give the file to write with --out <file> (for example --out works.sqlite)', 2);
  if (values.originals && (positionals.length !== 1 || !/\.zip$/i.test(values.out))) fail('Use --originals only when you export one work as a zip bundle (for example aic export doc-1 --out work.zip --originals)', 2);
  // 작업 폴더의 파일은 묶음의 folder/ 에만 든다(work-folder.md 10절 1번, 3번)
  if (values['folder-files'] && (positionals.length !== 1 || !/\.zip$/i.test(values.out))) fail('Use --folder-files only when you export one work as a zip bundle (for example aic export doc-1 --out work.zip --folder-files)', 2);
  // 다른 컴퓨터에서 이어 하기 묶음(draft_work_handoff.md 3절). 코어가 그 파일에 바로 쓴다
  if (values.handoff) {
    if (positionals.length !== 1) fail('Give the work id to continue on another computer (for example aic export doc-1 --handoff --out film.zip)', 2);
    if (values.storage !== undefined || values.originals || values['folder-files']) fail('--handoff takes only the work id and --out. The bundle always has the whole work folder', 2);
    const { port, data } = common(values);
    const core = await coreFor(l, port, data);
    const r = await exportHandoffViaCore(core.url, core.human, positionals[0], path.resolve(values.out));
    for (const line of handoffExportLines(r)) console.log(line);
    return;
  }
  const { port, data } = common(values);
  if (positionals.length === 1) {
    if (values.storage !== undefined) fail('Do not use --storage with a work id. The work id already points to its storage', 2);
    const core = await coreFor(l, port, data);
    const r = await exportWorkViaCore(core.url, core.human, positionals[0], path.resolve(values.out), { originals: values.originals === true, folderFiles: values['folder-files'] === true });
    console.log(`Exported: work "${r.title}" (${positionals[0]}) to ${r.file} (${(r.bytes / 1024 / 1024).toFixed(1)}MB, ${r.blobs} artifact and image content item(s))`);
    if (r.bundle) console.log(`The zip bundle holds the guide file README.txt, the work file work.sqlite, and ${r.outputs} artifact file(s) (outputs/).`);
    if (r.originalsIncluded > 0) console.log(`Put ${r.originalsIncluded} original(s) of large files in originals/.`);
    if (r.originalsLeft > 0) console.log(`${r.originalsLeft} original(s) of large files were left out. The receiver sees the reduced images.${r.bundle ? ' To include them, add --originals.' : ' To include them, export to .zip and add --originals.'}`);
    // 줄은 원본이 있다고 하는데 저장소에 원본이 없는 것(원본 없이 옮긴 저장소). --originals 를 주어도 담지 못한다
    if (r.originalsMissing > 0) console.log(`${r.originalsMissing} original(s) of large files are not in this storage and could not be included. The receiver sees the reduced images.`);
    if (r.folderIncluded > 0) console.log(`Put ${r.folderIncluded} file(s) of the work folder in folder/.`);
    if (r.folderSkipped > 0) console.log(`${r.folderSkipped} file(s) of the work folder were left out because they are missing or changed in the folder, or their names cannot be used on other computers.`);
    if (r.folderLeft > 0) console.log(`${r.folderLeft} file(s) of the work folder were left out.${r.bundle ? ' To include them, add --folder-files.' : ' A .sqlite file never has them. To include them, export to .zip and add --folder-files.'}`);
    if (r.missing > 0) console.log(`Warning: ${r.missing} content item(s) that artifacts point to are not in the storage and could not be included.`);
    console.log('After copying, the core read everything again and confirmed that row counts and bytes match for each table. Connection IDs and credentials of external connections were left out. Elsewhere, bring it in with aic import or Import on the screen.');
    return;
  }
  const storage = values.storage ?? DEFAULT_STORAGE_NAME;
  const core = await coreFor(l, port, data);
  const r = await exportViaCore(core.url, core.human, storage, path.resolve(values.out));
  console.log(`Exported: ${r.works} work(s) of storage ${storage} to ${r.file} (${(r.bytes / 1024 / 1024).toFixed(1)}MB)`);
  if (r.largeOriginals > 0) console.log(`${r.largeOriginals} original(s) of large files were not put in this file. The originals stay in the storage. Exporting one work with aic export <work id> --out <name>.zip --originals includes them.`);
  if (r.folderLeft > 0) console.log(`${r.folderLeft} file(s) in work folders were not put in this file. They stay in the work folders. Exporting one work with aic export <work id> --out <name>.zip --folder-files includes them.`);
  console.log('After copying, the core read everything again and confirmed that row counts and bytes match for each table. Connection IDs were left out. Elsewhere, bring it in with aic import or [Import all] on the screen.');
}

/** 저장소 전체 가져오기(032 2.3절 6번). 무엇을 할지 먼저 보이고 물은 뒤 더한다. 화면의 [전체 가져오기] 와 같다. */
async function cmdImport(l: Layout, args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { ...COMMON, storage: { type: 'string' }, yes: { type: 'boolean', short: 'y' }, folder: { type: 'string' } } });
  const file = positionals[0];
  if (!file) fail('Give the file to import (for example aic import works.sqlite)', 2);
  const { port, data } = common(values);
  // 다른 컴퓨터에서 이어 하기 묶음은 handoff.json 으로 알아본다(draft_work_handoff.md 6절)
  if (fs.existsSync(path.resolve(file)) && (await isHandoffBundle(path.resolve(file)))) {
    if (values.storage !== undefined) fail('Do not use --storage with a bundle to continue on another computer. The bundle names its storage', 2);
    return importHandoff(l, path.resolve(file), values.folder === undefined ? undefined : path.resolve(values.folder), values.yes, port, data);
  }
  if (values.folder !== undefined) fail('--folder is only for a bundle to continue on another computer (made by aic export --handoff)', 2);
  const storage = values.storage ?? DEFAULT_STORAGE_NAME;
  const core = await coreFor(l, port, data);
  const plan = await importViaCore(core.url, core.human, storage, path.resolve(file), true);
  for (const line of importLines(plan, storage)) console.log(line);
  if (!(await confirmer(values.yes)('Import?'))) return;
  const done = await importViaCore(core.url, core.human, storage, path.resolve(file), false);
  for (const line of importLines(done, storage)) console.log(line);
  console.log('After adding, read everything again in the same transaction and confirmed that row counts and bytes match the file.');
}

/**
 * 다른 컴퓨터에서 이어 하기 묶음을 가져온다(draft_work_handoff.md 6절). 확인 단계를 보이고, 저장소가 등록되지 않았으면 비밀번호를 숨긴 입력으로 묻고,
 * 물은 뒤 가져온다. 비밀번호는 코어에 이 요청으로만 보내고 이 명령은 어디에도 남기지 않는다.
 */
async function importHandoff(l: Layout, file: string, folder: string | undefined, yes: boolean | undefined, port: number, data: string) {
  const core = await coreFor(l, port, data);
  let plan = await checkHandoffViaCore(core.url, core.human, file, folder ? { folder } : {});
  let password: string | undefined;
  if (plan.storage.needsPassword) {
    for (const line of handoffPlanLines(plan)) console.log(line);
    password = await askHidden(`Password of ${plan.storage.user}@${plan.storage.host}: `);
    if (!password) fail('No password was given, so nothing was imported');
    try {
      plan = await checkHandoffViaCore(core.url, core.human, file, { ...(folder ? { folder } : {}), password });
    } catch (e) {
      fail((e as Error).message);
    }
    console.log('The password works.');
  }
  for (const line of handoffPlanLines(plan)) console.log(line);
  if (plan.folder.problem) process.exit(1);
  if (!(await confirmer(yes)('Import?'))) return;
  const done = await importHandoffViaCore(core.url, core.human, file, { folder: plan.folder.path, ...(password ? { password } : {}) });
  for (const line of handoffImportLines(done)) console.log(line);
}

/** 숨긴 입력으로 묻는다(비밀번호). 터미널이 아니면 물을 수 없어 거절한다. 친 글자는 화면에 보이지 않는다. */
async function askHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) fail('The password is asked in a terminal. Run aic import in a terminal, or use the import button on the screen');
  process.stdout.write(question);
  const stdin = process.stdin;
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  try {
    return await new Promise<string>((resolve, reject) => {
      let text = '';
      const onData = (chunk: string) => {
        for (const ch of chunk) {
          if (ch === '\r' || ch === '\n' || ch === '\u0004') {
            stdin.off('data', onData);
            process.stdout.write('\n');
            return resolve(text);
          }
          if (ch === '\u0003') {
            stdin.off('data', onData);
            process.stdout.write('\n');
            return reject(new Error('Cancelled'));
          }
          if (ch === '\u007f' || ch === '\b') text = [...text].slice(0, -1).join('');
          else if (ch >= ' ') text += ch;
        }
      };
      stdin.on('data', onData);
    });
  } catch {
    fail('Cancelled. Nothing was imported');
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
  }
}

/**
 * 작업 폴더를 보이거나 정한다(work-folder.md 6절 2번). 켜진 코어(없으면 뒤에서 켠다)에 사람 키로 보낸다. 거절과 견주기는 코어가 한다. 파일은 옮기지
 * 않는다. --export-files 면 DB 에 있는 원본의 사본을 폴더의 aic-files/ 에 쓴다(11절 2번, 15절 11번). 파일은 DB 의 파일 그대로다.
 */
async function cmdFolder(l: Layout, args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { ...COMMON, 'export-files': { type: 'boolean' } } });
  const exportFiles = values['export-files'] === true;
  if (positionals.length < 1 || positionals.length > 2) fail('Give the work id, and the folder to set it (for example aic folder doc-1 C:\\Projects\\film)', 2);
  if (exportFiles && positionals.length !== 1) fail('Give only the work id with --export-files (for example aic folder doc-1 --export-files). Set the folder first with aic folder <work id> <folder> if you want another place', 2);
  const { port, data } = common(values);
  const core = await coreFor(l, port, data);
  const target = `${core.url}/api/documents/${encodeURIComponent(positionals[0])}/folder`;
  const headers = { authorization: `Bearer ${core.human}`, 'content-type': 'application/json' };
  const res = exportFiles
    ? await fetch(`${target}/export-files`, { method: 'POST', headers, body: '{}' })
    : positionals.length === 1
      ? await fetch(target, { headers })
      : await fetch(target, { method: 'POST', headers, body: JSON.stringify({ path: path.resolve(positionals[1]) }) });
  const out = (await res.json().catch(() => null)) as {
    ok?: boolean;
    summary?: string;
    error?: string;
    uses?: boolean;
    folder?: string | null;
    defaultFolder?: string | null;
    archiveOf?: string | null;
    mismatches?: Array<{ id: string; path: string; state: string }>;
    files?: Array<{ id: string; path: string; already?: boolean }>;
  } | null;
  if (!res.ok || !out || out.ok === false) fail(out?.summary ?? out?.error ?? `The core answered ${res.status}`);
  if (exportFiles) {
    console.log(out.summary);
    for (const f of out.files ?? []) console.log(`  ${f.id}: ${f.path}${f.already ? ' (already there)' : ''}`);
    return;
  }
  if (positionals.length === 1) {
    if (!out.uses) console.log(`Work ${positionals[0]} is in a database storage, which does not use a work folder.`);
    else if (out.folder) console.log(`Work folder of ${positionals[0]} on this computer: ${out.folder}`);
    else console.log(`No work folder is set for ${positionals[0]} on this computer yet. It is made at ${out.defaultFolder} the first time a file is written.`);
    if (out.uses && out.archiveOf) console.log(`${positionals[0]} is an archive work. It uses the work folder of its original work ${out.archiveOf}.`);
  } else console.log(out.summary);
  for (const m of out.mismatches ?? []) console.log(`  ${m.state === 'missing' ? 'Missing' : 'Changed'}: ${m.path} (${m.id})`);
}

const PLUGIN_OPTIONS = {
  ...COMMON,
  registry: { type: 'string' },
  yes: { type: 'boolean', short: 'y' },
  restart: { type: 'boolean' },
  force: { type: 'boolean' },
  exact: { type: 'boolean' },
  'no-upload': { type: 'boolean' },
  out: { type: 'string' },
  version: { type: 'string' },
  title: { type: 'string' },
  client: { type: 'string' },
  print: { type: 'boolean' },
  config: { type: 'string' },
} as const;

/** 사람에게 묻는다. --yes 면 묻지 않는다. 터미널이 아니면 물을 수 없으므로 하지 않는다. */
function confirmer(yes: boolean | undefined) {
  return async (question: string): Promise<boolean> => {
    if (yes) return true;
    if (!process.stdin.isTTY) {
      console.log(`${question} Cannot ask, so nothing was done. To do it, add --yes.`);
      return false;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      return /^(y|yes|예|네|응)$/i.test((await rl.question(`${question} (y/N) `)).trim());
    } finally {
      rl.close();
    }
  };
}

/** 플러그인을 바꾼 뒤 켜진 코어가 있으면 다시 켤지 묻는다. 코어는 켤 때만 플러그인을 읽는다(036 6절). */
async function offerRestart(l: Layout, data: string, restart: boolean | undefined, yes: boolean | undefined) {
  const running = await runningCore(data);
  if (!running) {
    console.log('No running core was found. The changed plugins load the next time the core starts.');
    return;
  }
  if (!restart && !(await confirmer(yes)('The core is running. It must restart to load the changed plugins. Restart now?'))) {
    console.log('Not restarted. The changed plugins load when the core restarts.');
    return;
  }
  const stopped = await stop(data);
  if (stopped.outcome !== 'stopped' && stopped.outcome !== 'not-running') {
    // 끄지 못한 코어 옆에 새로 켜지 않는다
    for (const line of stopLines(stopped)) console.log(line);
    return;
  }
  const started = await startDetached({ layout: l, port: running.info.port, data });
  console.log(`Restarted the core in the background (process ${started.info.pid}). If the AI chat app does not respond, reconnect the MCP server aic in the chat app.`);
}

async function cmdLogin(args: string[], out: boolean) {
  const { values } = parseArgs({ args, options: { ...COMMON, registry: { type: 'string' } } });
  const { data } = common(values);
  const client = registryClient(data, values.registry);
  if (out) return logout(client, data, (line) => console.log(line));
  await login(client, data, (line) => console.log(line), { open: openBrowser });
}

function latestText(version: string, latest: string | null | undefined, from?: string): string {
  if (latest === undefined) return '';
  // 등록 사이트 밖의 곳에서 읽은 최신 버전(plugin-source-updates 3절)
  if (from !== undefined) return latest === null ? `, no version to install in ${from}` : version === latest ? ', latest' : `, latest ${latest} in ${from}`;
  if (latest === null) return ', not on the site';
  return version === latest ? ', latest' : `, latest on the site ${latest}`;
}

async function cmdPlugin(l: Layout, args: string[]) {
  const [sub, ...rest] = args;
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: PLUGIN_OPTIONS });
  const { data } = common(values);
  const log = (line: string) => console.log(line);
  const confirm = confirmer(values.yes);
  const client = () => registryClient(data, values.registry);
  switch (sub) {
    case 'new': {
      const id = positionals[0];
      if (!id) fail('Give the id of the plugin to create (for example aic plugin new rawdev.reading-list)', 2);
      const dir = path.resolve(positionals[1] ?? `plugin-${id.split('.')[1] ?? id}`);
      for (const line of newPluginLines(newPlugin(l.templateDir, id, dir, { title: values.title }))) log(line);
      return;
    }
    case 'guide': {
      const text = readPluginGuide(l.guideFile);
      process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
      return;
    }
    case 'pack': {
      const dir = path.resolve(positionals[0] ?? '.');
      // 폴더에 build.mjs 가 있으면 먼저 돌린다. 빌드를 잊고 옛 파일을 묶지 않게 한다(rawdev 2026-11-30)
      const packed = packPlugin(dir, await PluginRunner.create(), { build: log });
      const out = path.resolve(values.out ?? packed.fileName);
      fs.writeFileSync(out, packed.buffer);
      log(`Made the package: ${out} (${packed.buffer.length} bytes, ${packed.bundle.files.size} file(s), sha256 ${packed.bundle.sha256})`);
      // manifest 의 updates.index 가 있으면 묶음 옆의 목록 파일에 이 버전을 넣는다(plugin-source-updates 2절)
      for (const line of writePackIndex(out, packed)) log(line);
      if (packed.registryProblem) log(`Fix before uploading to the site: ${packed.registryProblem}`);
      for (const n of packed.notices) log(`Notice: ${n}`);
      return;
    }
    case 'publish': {
      const c = client();
      const { packed, info } = await publishPlugin(c, path.resolve(positionals[0] ?? '.'), await PluginRunner.create(), log);
      log(`Uploaded ${info.id} ${info.version} to ${c.url} (sha256 ${packed.bundle.sha256}).`);
      for (const n of packed.notices) log(`Notice: ${n}`);
      return;
    }
    case 'search': {
      const c = client();
      const res = await c.search(positionals.join(' '));
      if (res.plugins.length === 0) log(`Nothing found on ${c.url}`);
      for (const p of res.plugins) {
        log(`${p.id} ${p.version}  ${p.title}  (uploaded by ${p.owner})${p.deprecated ? ' [marked do not use]' : ''}`);
        if (p.about) log(`    ${p.about.split(/(?<=[.!?。])\s/)[0]}`);
      }
      if (res.total > res.plugins.length) log(`Showed ${res.plugins.length} of ${res.total}`);
      return;
    }
    case 'install': {
      if (positionals.length === 0) fail('Give a plugin id, a package file, or a plugin folder to install', 2);
      // --version 은 목록 파일에서 고르는 버전이다. 사이트의 id 는 id@버전으로 쓴다
      if (values.version !== undefined && !positionals.some(isIndexSource)) fail('--version is only for the address of an index file (.json). For a plugin on the registry site, write <id>@<version>', 2);
      const runner = await PluginRunner.create();
      const env = pluginEnv(l, data, runner);
      let changed = false;
      const touched = new Set<string>();
      // 폴더는 pack 과 같은 검사를 거쳐 묶은 뒤 설치하고, 목록 파일은 그 목록에서 고른 버전을, 묶음 파일이나 주소는 그대로 설치한다. 나머지는 사이트의 id 다
      for (const source of positionals) {
        if (isPluginFolder(source)) touched.add(installFolder(env, path.resolve(source), runner, values.force ?? false, log).id);
        else if (isIndexSource(source)) {
          const r = await installFromIndex(env, source, values.version, values.force ?? false, log, confirm);
          if (!r) continue;
          touched.add(r.id);
        } else if (isBundleSource(source)) touched.add(installFile(env, await readBundleSource(source), source, values.force ?? false, log).id);
        else continue;
        changed = true;
      }
      const ids = positionals.filter((p) => !isPluginFolder(p) && !isBundleSource(p));
      if (ids.length > 0) {
        // --registry 로 이 컴퓨터가 쓰는 사이트가 아닌 곳에서 받으면 설치 전 확인 안내에 그 곳의 한 줄을 더한다(plugin-source-updates 3절)
        const done = await installFromRegistry(client(), env, ids.map(parseWanted), { force: values.force, home: registryUrl(data) }, log, confirm);
        for (const r of done) touched.add(r.id);
        changed = done.length > 0 || changed;
      }
      // 등록 사이트의 알림(036 18절). 짧게 기다리고, 받지 못해도 명령은 실패하지 않는다
      await refreshAdvisoriesQuietly(data, client().url, log);
      for (const line of advisoryNoticeLines(data, touched)) log(line);
      if (changed) await offerRestart(l, data, values.restart, values.yes);
      return;
    }
    case 'inspect': {
      // 설치하지 않고 받아 폴더에 풀기만 한다(rawdev 2026-11-27). 설치 기록, 데이터 폴더의 plugins/, 의존, 논리 실행(PluginRunner), 코어를
      // 건드리지 않고 다시 켜기를 묻지 않는다. 받기와 확인은 install 과 같다
      if (positionals.length !== 1) fail('Give one plugin id, package file, or URL to inspect (for example aic plugin inspect rawdev.reading-list)', 2);
      const source = positionals[0];
      if (isPluginFolder(source)) fail(`${source} is a plugin folder. Its files can already be read as they are, so nothing is unpacked. Read that folder directly. What to check is in ${INSPECT_GUIDE_SECTION}`, 2);
      const c = client();
      const got = isBundleSource(source) ? await readForInspect(source) : await fetchForInspect(c, parseWanted(source), pluginEnv(l, data));
      const dir = inspectDir(got.bundle.manifest, values.out);
      unpackForInspect(dir, got.bundle);
      // 등록 사이트의 알림(036 18절). install 처럼 짧게 기다리고, 받지 못해도 명령은 실패하지 않는다. 알림 파일에는 쓰지 않는다
      for (const line of inspectLines(dir, got, await inspectAdvisories(c.url, got.bundle))) log(line);
      return;
    }
    case 'mcp': {
      // 플러그인의 AI 쪽 MCP 서버를 대화창에 등록한다(rawdev 2026-12-08, AK evt_4aeadcbe). --client 를 준 사람의 실행에서만 등록하고, 대화창이
      // 켤 명령을 먼저 보이고 묻는다. 남이 올린 프로그램을 대화창이 켜게 되기 때문이다. --client 가 없거나 --print 면 보이기만 한다
      if (positionals.length !== 1) fail('Give one plugin id (for example aic plugin mcp rawdev.reading-list)', 2);
      const id = positionals[0];
      const target = values.client as Client | undefined;
      if (target !== undefined && !CLIENTS.includes(target)) fail(`--client must be one of ${CLIENTS.join(', ')}`, 2);
      const found = findAiServers(l.pluginsDir, data, id);
      if (!found) fail(`Plugin ${id} is not on this computer (data folder ${data}). Install it first with aic plugin install ${id}.`);
      if (found.servers.length === 0) fail(`${id} ${found.version} does not declare an MCP server for the AI (requires.external[].ai), so there is nothing to register.`);
      const e = localSetupEnv(log);
      const desktop = values.config ? path.resolve(values.config) : desktopConfigPath(e.platform, e.env, e.home);
      for (const line of aiServerLines(id, found.version, found.servers, target ?? null, e.platform, desktop)) log(line);
      if (!target || values.print) {
        log(aiServerHint(id, found.servers.length, target ?? null));
        return;
      }
      const names = found.servers.map((s) => s.ai.server).join(', ');
      if (!(await confirm(`Register ${names} in ${CLIENT_TITLES[target]}? A server already registered there with the same name is replaced.`))) {
        log('Nothing was registered.');
        return;
      }
      registerAiServers(found.servers, target, e, values.config ? { config: path.resolve(values.config) } : {});
      return;
    }
    case 'update': {
      const env = pluginEnv(l, data, await PluginRunner.create());
      // 기록마다 받은 곳에서 찾는다. --registry 를 주고 id 를 적으면 그 사이트로 곳을 바꾼다(rawdev 2026-12-08)
      const done = await updatePlugins(client(), env, positionals, values.force ?? false, log, confirm, { chosen: values.registry !== undefined, home: registryUrl(data) });
      await refreshAdvisoriesQuietly(data, client().url, log);
      for (const line of advisoryNoticeLines(data, new Set(done.map((r) => r.id)))) log(line);
      if (done.length > 0) await offerRestart(l, data, values.restart, values.yes);
      return;
    }
    case 'remove': {
      if (positionals.length === 0) fail('Give the id of the plugin to remove', 2);
      const env = pluginEnv(l, data);
      for (const id of positionals) removeInstalled(env, id, log);
      await offerRestart(l, data, values.restart, values.yes);
      return;
    }
    case 'list': {
      // 등록 사이트의 알림(036 18절)을 먼저 짧게 받는다. 받지 못하면 마지막으로 받은 것을 보인다
      await refreshAdvisoriesQuietly(data, client().url, log);
      const { rows, siteError } = await listPlugins(pluginEnv(l, data), client());
      const where = { installed: 'installed', bundled: 'bundled', hand: 'added by hand' } as const;
      for (const r of rows) {
        log(`${r.id} ${r.version}  ${where[r.where]}${r.direct === false ? ' (dependency)' : ''}${r.used ? '' : ', not used'}${latestText(r.version, r.latest, r.latestFrom)}`);
        for (const n of r.notes) log(`    ${n}`);
      }
      if (rows.length === 0) log('No plugins');
      if (siteError) log(`Could not show the latest versions on the site: ${siteError}`);
      for (const line of advisoryQuestionLines(data)) log(line);
      return;
    }
    case 'state': {
      const st = currentState(data);
      log(`State id: ${st.id} (${st.entries.length} plugin(s))`);
      if (st.missing.length > 0) log(`Plugins left out of the state because they were not downloaded from the site: ${st.missing.join(', ')}`);
      if (values['no-upload']) return;
      const c = client();
      await c.putState(st.id, st.entries);
      log(`Uploaded to ${c.url}. On another computer, match it with aic plugin sync ${st.id}.`);
      return;
    }
    case 'sync': {
      if (!positionals[0]) fail('Give the state id to sync to', 2);
      const env = pluginEnv(l, data, await PluginRunner.create());
      const r = await syncToState(client(), env, positionals[0], values.exact ?? false, log, confirm);
      if (r.installed.length > 0 || r.removed.length > 0) await offerRestart(l, data, values.restart, values.yes);
      return;
    }
    default:
      fail(`Unknown plugin command: ${sub ?? ''}\n\n${HELP}`, 2);
  }
}

async function main() {
  const l = layout();
  const [command, ...rest] = process.argv.slice(2);
  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(version(l));
    return;
  }
  if (!command || command === 'help' || command === '--help' || command === '-h' || rest.includes('--help') || rest.includes('-h')) {
    console.log(HELP);
    return;
  }
  switch (command) {
    case 'start':
      return cmdStart(l, rest);
    case 'stop':
      return cmdStop(rest);
    case 'open':
      return cmdOpen(l, rest);
    case 'app':
      return cmdApp(l, rest);
    case 'status':
      return cmdStatus(rest);
    case 'usage':
      return cmdUsage(rest);
    case 'setup':
      return cmdSetup(l, rest);
    case 'bridge':
      return cmdBridge(l, rest);
    case 'watch':
      // Claude Code 와 Codex 가 같은 이름을 쓴다. Codex 용 옵션이 있으면 그 대화에 알림을 넣고 계속 기다리는 쪽이다(rawdev 2026-11-29)
      return rest.some((a) => CODEX_WATCH_OPTION.test(a)) ? cmdWatchCodex(rest) : cmdWatch(l, rest);
    case 'watch-codex':
      // 옛 이름. 이미 켜져 있는 옛 코어와 적어 둔 명령이 깨지지 않게 남긴다
      return cmdWatchCodex(rest);
    case 'check-link':
      return cmdCheckLink(rest);
    case 'export-sample':
      return cmdExportSample(l, rest);
    case 'copy-db':
      return cmdCopyDb(rest);
    case 'export':
      return cmdExport(l, rest);
    case 'import':
      return cmdImport(l, rest);
    case 'folder':
      return cmdFolder(l, rest);
    case 'login':
      return cmdLogin(rest, false);
    case 'logout':
      return cmdLogin(rest, true);
    case 'plugin':
      return cmdPlugin(l, rest);
    default:
      fail(`Unknown command: ${command}\n\n${HELP}`, 2);
  }
}

// 시험은 이 파일을 가져다 쓰지 않고 명령으로 부른다.
main().catch((e: Error) => fail(e.message));
