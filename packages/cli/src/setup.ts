// AI 대화창에 MCP 서버 aic 를 등록한다(035 6절). 네 대화창 모두 aic bridge 명령을 표준 입출력 서버로 등록한다(032 35절, rawdev 2026-11-25).
// 대화창이 켜지며 bridge 를 부르면 bridge 가 꺼진 코어를 뒤에서 켜므로 사람이 코어를 따로 켜지 않는다. 주소와 키는 대화창 설정에 적지
// 않고 bridge 가 데이터 폴더에서 읽는다. 전에는 Claude Code 와 Gemini CLI 에 주소와 키를 적었는데, 코어가 꺼져 있으면 연결이 실패했다.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const CLIENTS = ['claude-code', 'claude-desktop', 'codex', 'gemini-cli'] as const;
export type Client = (typeof CLIENTS)[number];

export const SERVER_NAME = 'aic';

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface SetupEnv {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  cwd: string;
  /** 명령을 찾는다. 없으면 null. */
  which(command: string): string | null;
  run(file: string, args: string[], cwd: string): RunResult;
  log(line: string): void;
}

export interface SetupInput {
  client: Client;
  /** 대화창이 부를 명령. 마지막 인자들이 bridge 와 그 옵션이다. */
  bridge: { command: string; args: string[] };
  /** Claude Code 의 범위. 기본 user. */
  scope?: 'user' | 'local' | 'project';
  /** Claude Desktop 설정 파일을 바꿔 쓸 때(시험용). */
  config?: string;
}

/** registered: 대화창 설정에 넣었다. manual: 사람이 할 일을 출력하고 멈췄다. */
export interface SetupResult {
  outcome: 'registered' | 'manual';
  file?: string;
}

export function setup(input: SetupInput, e: SetupEnv): SetupResult {
  switch (input.client) {
    case 'claude-code':
      return claudeCode(input, e);
    case 'claude-desktop':
      return claudeDesktop(input, e);
    case 'codex':
      return codex(input, e);
    case 'gemini-cli':
      return gemini(input, e);
  }
}

export function runOrThrow(e: SetupEnv, file: string, args: string[], what: string): void {
  const r = e.run(file, args, e.cwd);
  if (r.status !== 0) throw new Error(`${what} failed (exit code ${r.status}).\n${(r.stderr || r.stdout).trim()}`);
}

function claudeCode(input: SetupInput, e: SetupEnv): SetupResult {
  const scope = input.scope ?? 'user';
  // 옵션은 이름 앞에 두고, -- 뒤는 대화창이 부를 명령과 그 인자다(claude mcp add --help)
  const args = ['mcp', 'add', '--scope', scope, SERVER_NAME, '--', input.bridge.command, ...input.bridge.args];
  const claude = e.which('claude');
  if (!claude) {
    e.log('Could not find the claude command. Install Claude Code and run this again, or run the command below yourself.');
    e.log(`claude ${args.map(quoteForDisplay).join(' ')}`);
    return { outcome: 'manual' };
  }
  // 같은 이름이 있으면 add 가 실패하므로 같은 범위에서 먼저 지운다. 없어서 실패하는 것은 괜찮다.
  e.run(claude, ['mcp', 'remove', '--scope', scope, SERVER_NAME], e.cwd);
  runOrThrow(e, claude, args, 'claude mcp add');
  e.log(`Registered ${SERVER_NAME} in Claude Code (scope ${scope}). Check the connection with /mcp in a new conversation.`);
  return { outcome: 'registered' };
}

/** Claude Desktop 설정 파일. Linux 용 Claude Desktop 은 없다. */
export function desktopConfigPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string | null {
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (platform !== 'win32') return null;
  const p = path.win32;
  const roaming = env.APPDATA ?? p.join(home, 'AppData', 'Roaming');
  const standard = p.join(roaming, 'Claude', 'claude_desktop_config.json');
  if (fs.existsSync(standard)) return standard;
  // Microsoft Store 로 설치한 Claude 는 AppData 를 패키지 폴더 아래로 돌려 쓴다. 그쪽에 파일이 있을 때만 그쪽을 쓴다.
  const packages = p.join(env.LOCALAPPDATA ?? p.join(home, 'AppData', 'Local'), 'Packages');
  try {
    for (const name of fs.readdirSync(packages)) {
      if (!name.startsWith('Claude_')) continue;
      const file = p.join(packages, name, 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json');
      if (fs.existsSync(file)) return file;
    }
  } catch {
    // Packages 폴더가 없다.
  }
  return standard;
}

export function desktopEntry(input: SetupInput): { command: string; args: string[] } {
  return { command: input.bridge.command, args: input.bridge.args };
}

/**
 * 설정 파일에 aic 항목만 더하거나 바꾼다. 다른 서버와 다른 칸은 그대로 둔다. 파일이 JSON 이 아니면 고치지 않는다. name 은 플러그인의 AI 쪽 MCP
 * 서버(plugin-mcp.ts)를 넣을 때 준다.
 */
export function mergeDesktopConfig(text: string | null, entry: { command: string; args: string[] }, name: string = SERVER_NAME): string {
  let config: Record<string, unknown> = {};
  // 메모장 같은 편집기가 붙이는 BOM 은 JSON 이 아니므로 떼고 읽는다.
  if (text !== null) text = text.replace(/^﻿/, '');
  if (text !== null && text.trim() !== '') {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('The top level of the settings file is not a JSON object');
    config = parsed as Record<string, unknown>;
  }
  const servers = config.mcpServers;
  if (servers !== undefined && (typeof servers !== 'object' || servers === null || Array.isArray(servers))) throw new Error('mcpServers in the settings file is not an object');
  config.mcpServers = { ...(servers as Record<string, unknown> | undefined), [name]: entry };
  return `${JSON.stringify(config, null, 2)}\n`;
}

function claudeDesktop(input: SetupInput, e: SetupEnv): SetupResult {
  const entry = desktopEntry(input);
  const file = input.config ?? desktopConfigPath(e.platform, e.env, e.home);
  if (!file) {
    e.log('Claude Desktop is not available for this operating system. Add the entry below to the MCP settings of the chat app you use.');
    e.log(JSON.stringify({ mcpServers: { [SERVER_NAME]: entry } }, null, 2));
    return { outcome: 'manual' };
  }
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  let after: string;
  try {
    after = mergeDesktopConfig(before, entry);
  } catch (err) {
    throw new Error(`Could not read the Claude Desktop settings file, so it was not changed (${file}): ${(err as Error).message}. Fix the file and run this again.`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (before !== null) fs.writeFileSync(`${file}.aic-bak`, before);
  fs.writeFileSync(file, after);
  e.log(`Added ${SERVER_NAME} to the Claude Desktop settings (${file}). Quit Claude Desktop completely and start it again.`);
  if (before !== null) e.log(`The original file was kept as ${file}.aic-bak.`);
  return { outcome: 'registered', file };
}

function codex(input: SetupInput, e: SetupEnv): SetupResult {
  const args = ['mcp', 'add', SERVER_NAME, '--', input.bridge.command, ...input.bridge.args];
  const bin = e.which('codex');
  if (!bin) {
    e.log('Could not find the codex command. Add the lines below to ~/.codex/config.toml.');
    e.log(`[mcp_servers.${SERVER_NAME}]\ncommand = ${tomlString(input.bridge.command)}\nargs = [${input.bridge.args.map(tomlString).join(', ')}]`);
    return { outcome: 'manual' };
  }
  e.run(bin, ['mcp', 'remove', SERVER_NAME], e.cwd);
  runOrThrow(e, bin, args, 'codex mcp add');
  e.log(`Registered ${SERVER_NAME} in Codex.`);
  return { outcome: 'registered' };
}

function gemini(input: SetupInput, e: SetupEnv): SetupResult {
  // -- 뒤는 부를 명령의 인자다. 줄표로 시작하는 인자(--import, --port)가 gemini 의 옵션으로 읽히지 않는다(2026-11-25 에 임시 폴더에서 확인)
  const args = ['mcp', 'add', '--scope', 'user', SERVER_NAME, input.bridge.command, '--', ...input.bridge.args];
  const bin = e.which('gemini');
  if (!bin) {
    e.log('Could not find the gemini command. Add the entry below to mcpServers in ~/.gemini/settings.json.');
    e.log(JSON.stringify({ mcpServers: { [SERVER_NAME]: desktopEntry(input) } }, null, 2));
    return { outcome: 'manual' };
  }
  e.run(bin, ['mcp', 'remove', '--scope', 'user', SERVER_NAME], e.cwd);
  runOrThrow(e, bin, args, 'gemini mcp add');
  e.log(`Registered ${SERVER_NAME} in Gemini CLI (scope user).`);
  return { outcome: 'registered' };
}

export function tomlString(s: string): string {
  // 작은따옴표 글은 역슬래시를 그대로 둔다. 작은따옴표가 들어 있으면 큰따옴표 글로 쓴다.
  return s.includes("'") ? JSON.stringify(s) : `'${s}'`;
}

export function quoteForDisplay(s: string): string {
  return /^[\w./:@=-]+$/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`;
}

/** PATH 에서 명령을 찾는다. Windows 는 PATHEXT 의 확장자를 붙여 본다. */
export function which(command: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const sep = platform === 'win32' ? ';' : ':';
  const dirs = (env.PATH ?? env.Path ?? '').split(sep).filter(Boolean);
  const exts = platform === 'win32' ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').map((x) => x.toLowerCase()) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir, command + ext);
      try {
        if (fs.statSync(file).isFile()) return file;
      } catch {
        // 없다.
      }
    }
  }
  return null;
}

/** 명령을 부른다. Windows 의 .cmd 와 .bat 는 cmd.exe 를 거쳐야 하므로 인자를 직접 따옴표로 감싼다. */
export function runCommand(file: string, args: string[], cwd: string): RunResult {
  const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(file);
  const r = isBatch
    ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${[file, ...args].map(cmdQuote).join(' ')}"`], { cwd, encoding: 'utf8', windowsVerbatimArguments: true })
    : spawnSync(file, args, { cwd, encoding: 'utf8' });
  if (r.error) return { status: null, stdout: '', stderr: r.error.message };
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function cmdQuote(s: string): string {
  if (/["%]/.test(s)) throw new Error(`Contains a character that cannot be passed to cmd.exe: ${s}`);
  return /^[\w./:\\=@-]+$/.test(s) ? s : `"${s}"`;
}
