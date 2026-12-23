// 시작 창(start-app.md)이 이 컴퓨터에서 하는 일. AI 앱 찾기, AIC 가 등록되었는지 보기, 등록하기, 전에 쓰던 Codex 대화의 목록, Codex 대화에 시작하는 말 넣기다. 코어 안에서 돌므로 명령은
// 모두 기다리지 않게 부르고, 창이 뜨지 않게 부른다. 대화창의 대화 파일은 읽지 않는다.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StartApp } from '../../core/src/launch/address.ts';
import type { CodexChat, LaunchHooks, StartAppState } from '../../core/src/launch/launch.ts';
import type { CodexSent } from '../../core/src/launch/notices.ts';
import type { Layout } from './paths.ts';
import { desktopConfigPath, SERVER_NAME, which, type Client } from './setup.ts';
import { CodexNotSentError, queueCodexWake, resolveCodex, type CodexCommand } from './watch-codex.ts';

/** 앱이 여는 주소의 이름. */
type Protocol = 'claude' | 'claude-cli' | 'codex';

export interface LaunchEnv {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  which(command: string): string | null;
  codex(): CodexCommand;
  exists(file: string): boolean;
  /** 명령을 부른다. 던지지 않는다. */
  run(file: string, args: string[], o?: { env?: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<{ code: number | null; out: string }>;
}

export function localLaunchEnv(): LaunchEnv {
  return {
    platform: process.platform,
    env: process.env,
    home: os.homedir(),
    which: (c) => which(c),
    codex: () => resolveCodex(),
    exists: (f) => fs.existsSync(f),
    run: (file, args, o = {}) =>
      new Promise((resolve) => {
        execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout: o.timeoutMs ?? 10_000, env: o.env ?? process.env }, (e, stdout, stderr) =>
          resolve({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, out: `${stdout}${stderr}`.trim() || (e?.message ?? '') }),
        );
      }),
  };
}

/** macOS 에서 그 주소를 여는 앱. */
const MAC_APPS: Record<Protocol, string[]> = { claude: ['Claude.app'], 'claude-cli': ['Claude Code URL Handler.app'], codex: ['Codex.app', 'ChatGPT.app'] };

/** 그 주소를 여는 앱이 이 컴퓨터에 있는가. */
export async function opens(protocol: Protocol, e: LaunchEnv): Promise<boolean> {
  if (e.platform === 'win32') {
    const reg = path.win32.join(e.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
    return (await e.run(reg, ['query', `HKCR\\${protocol}`, '/v', 'URL Protocol'])).code === 0;
  }
  if (e.platform === 'darwin') return MAC_APPS[protocol].some((app) => e.exists(path.posix.join('/Applications', app)) || e.exists(path.posix.join(e.home, 'Applications', app)));
  const r = await e.run('xdg-mime', ['query', 'default', `x-scheme-handler/${protocol}`]);
  return r.code === 0 && r.out !== '';
}

const readText = (file: string | null): string => {
  try {
    return file ? fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : '';
  } catch {
    return '';
  }
};

/** JSON 설정 파일의 mcpServers 에 aic 가 있는가. 다른 칸은 보지 않는다. */
function inJson(file: string | null): boolean {
  try {
    const servers = (JSON.parse(readText(file)) as { mcpServers?: unknown } | null)?.mcpServers;
    return typeof servers === 'object' && servers !== null && Object.hasOwn(servers, SERVER_NAME);
  } catch {
    return false;
  }
}

/** 사람의 설정에 aic 가 등록되어 있는가. claude mcp get 은 등록한 명령을 실제로 켜 보므로 부르지 않고 설정 파일의 그 항목만 본다. */
export function isRegistered(client: Client, e: Pick<LaunchEnv, 'platform' | 'env' | 'home'>): boolean {
  if (client === 'claude-code') return inJson(path.join(e.env.CLAUDE_CONFIG_DIR || e.home, '.claude.json'));
  if (client === 'claude-desktop') return inJson(desktopConfigPath(e.platform, e.env, e.home));
  if (client !== 'codex') return false;
  const toml = readText(path.join(e.env.CODEX_HOME || path.join(e.home, '.codex'), 'config.toml'));
  return new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*["']?${SERVER_NAME}["']?\\s*\\]`, 'm').test(toml);
}

/** 두 앱의 지금 상태. */
export async function findApps(e: LaunchEnv): Promise<Record<StartApp, StartAppState>> {
  const [claudeApp, claudeCli, codexApp] = await Promise.all([opens('claude', e), opens('claude-cli', e), opens('codex', e)]);
  const command = e.which('claude') !== null;
  const code = isRegistered('claude-code', e) && (claudeApp || command);
  const desktop = isRegistered('claude-desktop', e) && claudeApp;
  return {
    claude: {
      installed: claudeApp || command,
      registered: code || desktop,
      // Claude 앱의 Code 를 먼저 쓴다. Claude Desktop 으로만 등록했으면 앱의 대화를 연다
      route: desktop && !code ? 'claude-chat' : claudeApp ? 'claude-code' : claudeCli ? 'claude-cli' : null,
    },
    chatgpt: { installed: codexApp || hasCodex(e), registered: isRegistered('codex', e), route: codexApp ? 'codex' : null },
  };
}

function codexCommand(e: LaunchEnv): CodexCommand | null {
  try {
    const c = e.codex();
    // hint 는 찾지 못했다는 뜻이다. Windows 밖에서는 늘 PATH 의 codex 라 있는지를 따로 본다
    return c.hint || (c.command === 'codex' && !e.which('codex')) ? null : c;
  } catch {
    return null;
  }
}
const hasCodex = (e: LaunchEnv) => codexCommand(e) !== null;

/** 등록할 대화창. Claude Code 의 명령이 없으면 Claude Desktop 의 설정에 넣는다. */
export const registerClient = (app: StartApp, e: LaunchEnv): Client => (app === 'chatgpt' ? 'codex' : e.which('claude') ? 'claude-code' : 'claude-desktop');

const CHATS_LIMIT = 30;
const CHATS_WAIT_MS = 15_000;
const TITLE_MAX = 80;

/**
 * 전에 쓰던 Codex 대화. codex app-server 를 잠깐 켜서 thread/list 로 읽고 끈다(공식 문서와 codex 0.163.0 에서 2026-12-23 확인). 읽기만 한다.
 */
export function listCodexChats(codex: CodexCommand, waitMs = CHATS_WAIT_MS): Promise<CodexChat[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(codex.command, [...codex.args, 'app-server'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let rest = '';
    const finish = (error: Error | null, chats: CodexChat[] = []) => {
      clearTimeout(timer);
      child.removeAllListeners();
      child.on('error', () => undefined);
      // 표준 입력을 닫으면 스스로 끝난다. npm 의 codex 는 진짜 codex 를 자식으로 켜므로 바로 끄면 그것이 남을 수 있다
      child.stdin.end();
      setTimeout(() => child.kill(), 2000).unref();
      if (error) reject(error);
      else resolve(chats);
    };
    const timer = setTimeout(() => finish(new Error('Codex did not answer in time')), waitMs);
    const send = (value: unknown) => child.stdin.write(`${JSON.stringify(value)}\n`);
    child.stdin.on('error', () => undefined);
    child.on('error', (e) => finish(new Error(`Could not start Codex: ${e.message}`)));
    child.on('exit', (code) => finish(new Error(`Codex ended before it answered (exit code ${code})`)));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop()!;
      for (const line of lines) {
        let m: { id?: unknown; error?: { message?: unknown }; result?: { data?: unknown } };
        try {
          m = JSON.parse(line) as typeof m;
        } catch {
          continue;
        }
        if (m.id !== 0 && m.id !== 1) continue;
        if (m.error) return finish(new Error(`Codex refused the request: ${String(m.error.message ?? '')}`.slice(0, 300)));
        if (m.id === 1) return finish(null, chatRows(m.result?.data));
        send({ method: 'initialized', params: {} });
        // sourceKinds 를 빼면 다른 앱이 app-server 로 만든 대화가 빠진다
        send({ id: 1, method: 'thread/list', params: { limit: CHATS_LIMIT, sortKey: 'updated_at', sourceKinds: ['cli', 'vscode', 'appServer'] } });
      }
    });
    send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'aic-start-app', version: '1' } } });
  });
}

/** 제목이 없으면 첫 말의 앞부분을 보인다. */
function chatRows(data: unknown): CodexChat[] {
  if (!Array.isArray(data)) return [];
  return (data as Array<{ id?: unknown; name?: unknown; preview?: unknown; updatedAt?: unknown }>).flatMap((t) => {
    if (typeof t?.id !== 'string') return [];
    const text = [t.name, t.preview].map((v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')).find(Boolean) ?? '';
    const title = [...text];
    return [{ id: t.id, title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX).join('')}...` : text, updatedAt: typeof t.updatedAt === 'number' ? new Date(t.updatedAt * 1000).toISOString() : null }];
  });
}

/**
 * Codex 대화에 시작하는 말을 넣는다(start-app.md 5절). 화면의 알림을 넣는 것과 같은 방법(codex queue)이고, watcher 의 기록과 상태는 건드리지 않는다. 오류의 글에는
 * Codex 가 쓴 것(대화의 제목 같은 것)이 들 수 있어 결과만 준다.
 */
export async function sendCodexLaunch(codex: CodexCommand | null, thread: string, document?: string): Promise<CodexSent> {
  if (!codex) return 'not_sent';
  try {
    const wake = { kind: 'launch' as const, key: 'launch', id: 'launch', ...(document === undefined ? {} : { document }) };
    // 돌려주는 글은 넣었지만 대화가 이어졌는지 모른다는 것이다
    return (await queueCodexWake({ codex, thread, signal: new AbortController().signal }, wake)) ? 'queued' : 'sent';
  } catch (e) {
    return e instanceof CodexNotSentError ? 'not_sent' : 'unsure';
  }
}

/** 코어에 주는 것. port 는 코어가 연 포트이고, open 을 빼면(AIC_NO_BROWSER) 앱을 열지 않는다. codexSend 가 false 면(AIC_NO_CODEX_WATCH) Codex 대화에 넣지 않는다. */
export function launchHooks(o: { layout: Layout; data: string; port: () => number; open?: (address: string) => boolean; codexSend?: boolean; env?: LaunchEnv }): LaunchHooks {
  const e = o.env ?? localLaunchEnv();
  return {
    apps: () => findApps(e),
    register: async (app) => {
      const client = registerClient(app, e);
      // 데스크톱 앱에 든 codex 는 PATH 에 없으므로 그 폴더를 더한다
      const codex = client === 'codex' && !e.which('codex') ? codexCommand(e) : null;
      const key = Object.keys(e.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
      const env = codex ? { ...e.env, [key]: `${path.dirname(codex.command)}${path.delimiter}${e.env[key] ?? ''}` } : e.env;
      const r = await e.run(process.execPath, [...o.layout.nodeArgs, 'setup', client, '--port', String(o.port()), '--data', o.data], { env, timeoutMs: 60_000 });
      return { ok: r.code === 0, output: r.out };
    },
    ...(o.open ? { open: o.open } : {}),
    codexChats: async () => {
      const codex = codexCommand(e);
      return codex ? listCodexChats(codex) : [];
    },
    ...(o.codexSend === false ? {} : { sendCodex: (thread: string, document?: string) => sendCodexLaunch(codexCommand(e), thread, document) }),
  };
}
