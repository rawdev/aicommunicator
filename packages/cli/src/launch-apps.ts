// 화면이 AI 앱의 새 대화를 열 때(start-app.md) 이 컴퓨터에서 하는 일. AI 앱 찾기, AIC 가 등록되었는지 보기, 등록하기다. 코어 안에서 돌므로 명령은
// 모두 기다리지 않게 부르고, 창이 뜨지 않게 부른다. 대화창의 대화 파일은 읽지 않는다.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StartApp } from '../../core/src/launch/address.ts';
import type { LaunchHooks, StartAppState } from '../../core/src/launch/launch.ts';
import type { Layout } from './paths.ts';
import { SERVER_NAME, which, type Client } from './setup.ts';
import { resolveCodex, type CodexCommand } from './watch-codex.ts';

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
  if (client !== 'codex') return false;
  const toml = readText(path.join(e.env.CODEX_HOME || path.join(e.home, '.codex'), 'config.toml'));
  return new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*["']?${SERVER_NAME}["']?\\s*\\]`, 'm').test(toml);
}

/** 두 앱의 지금 상태. */
export async function findApps(e: LaunchEnv): Promise<Record<StartApp, StartAppState>> {
  const [claudeApp, claudeCli, codexApp] = await Promise.all([opens('claude', e), opens('claude-cli', e), opens('codex', e)]);
  const command = e.which('claude') !== null;
  const code = isRegistered('claude-code', e) && (claudeApp || command);
  return {
    claude: {
      installed: claudeApp || command,
      // Claude Desktop 에만 등록한 것은 치지 않는다. 앱의 일반 대화는 토론에 참가하지 못한다(turn-taking.md 6절)
      registered: code,
      route: claudeApp ? 'claude-code' : claudeCli ? 'claude-cli' : null,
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

/** 등록할 대화창. claude 명령이 없으면 aic setup 이 그렇다고 알리고, 화면이 그 글을 보인다. */
export const registerClient = (app: StartApp): Client => (app === 'chatgpt' ? 'codex' : 'claude-code');

/** 코어에 주는 것. port 는 코어가 연 포트이고, open 을 빼면(AIC_NO_BROWSER) 앱을 열지 않는다. */
export function launchHooks(o: { layout: Layout; data: string; port: () => number; open?: (address: string) => boolean; env?: LaunchEnv }): LaunchHooks {
  const e = o.env ?? localLaunchEnv();
  return {
    apps: () => findApps(e),
    register: async (app) => {
      const client = registerClient(app);
      // 데스크톱 앱에 든 codex 는 PATH 에 없으므로 그 폴더를 더한다
      const codex = client === 'codex' && !e.which('codex') ? codexCommand(e) : null;
      const key = Object.keys(e.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
      const env = codex ? { ...e.env, [key]: `${path.dirname(codex.command)}${path.delimiter}${e.env[key] ?? ''}` } : e.env;
      const r = await e.run(process.execPath, [...o.layout.nodeArgs, 'setup', client, '--port', String(o.port()), '--data', o.data], { env, timeoutMs: 60_000 });
      return { ok: r.code === 0, output: r.out };
    },
    ...(o.open ? { open: o.open } : {}),
  };
}
