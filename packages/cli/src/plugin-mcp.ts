// 플러그인의 AI 쪽 MCP 서버(manifest 의 requires.external[].ai)를 AI 대화창에 등록하는 일(rawdev 2026-12-08, AK evt_4aeadcbe). 대화창마다
// MCP 목록이 따로라서 한 대화창에 등록한 서버가 다른 대화창에는 없다. AIC 는 manifest 의 선언으로 대화창마다 등록 명령을 만들어 보이고, 사람이
// aic plugin mcp 를 --client 와 함께 돌릴 때만 setup.ts 가 aic 를 등록하는 방식대로 등록한다. AI 도 코어도 스스로 등록하지 않는다.
// 키는 다루지 않는다. manifest 는 공개되므로 키가 들지 않고, 키는 사람이 대화창 설정이나 환경 변수에 넣는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareVersions, type ExternalAi, type Manifest } from '../../manifest/src/index.ts';
import { plainReason } from '../../core/src/registry/advisories.ts';
import { pluginsDir, readPluginFolders } from '../../core/src/registry/installed.ts';
import { CLIENTS, desktopConfigPath, mergeDesktopConfig, quoteForDisplay, runCommand, runOrThrow, tomlString, which, type Client, type SetupEnv } from './setup.ts';

/** 플러그인 하나의 AI 쪽 MCP 서버 하나. */
export interface AiServer {
  plugin: string;
  version: string;
  /** 그 항목의 requires.external[].name. */
  name: string;
  note?: string;
  ai: ExternalAi;
}

export const CLIENT_TITLES: Record<Client, string> = { 'claude-code': 'Claude Code', 'claude-desktop': 'Claude Desktop', codex: 'Codex', 'gemini-cli': 'Gemini CLI' };

/** manifest 의 AI 쪽 MCP 서버들. manifest 차례다. */
export function aiServersOf(m: Manifest): AiServer[] {
  return (m.requires?.external ?? [])
    .filter((t) => t.ai !== undefined)
    .map((t) => ({ plugin: m.id, version: m.version, name: t.name, ...(t.note !== undefined ? { note: t.note } : {}), ai: t.ai! }));
}

/**
 * 이 컴퓨터의 그 플러그인과 그 AI 쪽 MCP 서버. 코어처럼 함께 든 플러그인(bundledDir)과 데이터 폴더에 설치한 것을 함께 보고 높은 버전을 쓴다
 * (start.ts 의 loadPluginDirs). 검사를 지나지 못하는 manifest 는 읽지 않는다(readPluginFolders). 플러그인이 없으면 null 이다.
 */
export function findAiServers(bundledDir: string, data: string, id: string): { version: string; servers: AiServer[] } | null {
  const found = [...readPluginFolders(bundledDir), ...readPluginFolders(pluginsDir(data))].filter((f) => f.manifest.id === id);
  if (found.length === 0) return null;
  const m = found.reduce((a, b) => (compareVersions(b.manifest.version, a.manifest.version) > 0 ? b : a)).manifest;
  return { version: m.version, servers: aiServersOf(m) };
}

/**
 * 대화창이 켤 프로그램과 인자. url 의 서버면 null 이다. Windows 의 npx 는 npx.cmd 라는 배치 파일이라 대화창이 프로그램으로 바로 켜지 못해
 * cmd /c 로 감싼다(Claude Code 의 안내와 같다). 다른 프로그램(uvx, node, python, python3, docker)은 .exe 라 그대로다. manifest 가 args 에
 * cmd 가 따로 읽는 글자(" % ^ & | < > 같은 것)를 받지 않으므로 cmd /c 뒤의 글이 나뉘거나 바뀌지 않는다(manifest.ts 의 AI_SERVER_SHELL_CHARS).
 */
export function launchFor(ai: ExternalAi, platform: NodeJS.Platform): { command: string; args: string[] } | null {
  if (ai.command === undefined) return null;
  const args = ai.args ?? [];
  if (platform === 'win32' && ai.command === 'npx') return { command: 'cmd', args: ['/c', 'npx', ...args] };
  return { command: ai.command, args };
}

/**
 * 한 대화창에 등록하는 방법. command 는 대화창의 명령을 remove 다음 add 로 돌린다(setup.ts 와 같다). config 는 Claude Desktop 설정 파일에
 * 항목을 넣는다. manual 은 사람이 할 일의 글뿐이다(Claude Desktop 은 설정 파일에 HTTP 서버를 받지 않는다).
 */
export type ClientPlan =
  | { kind: 'command'; file: 'claude' | 'codex' | 'gemini'; add: string[]; remove: string[] }
  | { kind: 'config'; entry: { command: string; args: string[] } }
  | { kind: 'manual'; lines: string[] };

export function clientPlan(ai: ExternalAi, client: Client, platform: NodeJS.Platform): ClientPlan {
  const launch = launchFor(ai, platform);
  const url = ai.url ?? '';
  switch (client) {
    case 'claude-code':
      // 옵션은 이름 앞에 두고 -- 뒤는 대화창이 켤 명령이다. HTTP 서버는 --transport http 와 주소다(claude mcp add --help, 2026-12-08 이 PC 에서 확인)
      return {
        kind: 'command',
        file: 'claude',
        add: launch ? ['mcp', 'add', '--scope', 'user', ai.server, '--', launch.command, ...launch.args] : ['mcp', 'add', '--scope', 'user', '--transport', 'http', ai.server, url],
        remove: ['mcp', 'remove', '--scope', 'user', ai.server],
      };
    case 'codex':
      // HTTP 서버는 --url 이다(codex mcp add --help, 2026-12-08 이 PC 에서 확인)
      return { kind: 'command', file: 'codex', add: launch ? ['mcp', 'add', ai.server, '--', launch.command, ...launch.args] : ['mcp', 'add', ai.server, '--url', url], remove: ['mcp', 'remove', ai.server] };
    case 'gemini-cli':
      // 명령 뒤의 -- 다음이 그 명령의 인자다. 줄표로 시작하는 인자(-y)가 gemini 의 옵션으로 읽히지 않는다(setup.ts 와 같다)
      return {
        kind: 'command',
        file: 'gemini',
        add: launch
          ? ['mcp', 'add', '--scope', 'user', ai.server, launch.command, ...(launch.args.length > 0 ? ['--', ...launch.args] : [])]
          : ['mcp', 'add', '--scope', 'user', '--transport', 'http', ai.server, url],
        remove: ['mcp', 'remove', '--scope', 'user', ai.server],
      };
    case 'claude-desktop':
      if (launch) return { kind: 'config', entry: launch };
      return { kind: 'manual', lines: [`Claude Desktop does not take an HTTP server in its settings file. In Claude Desktop, add a custom connector in Settings, Connectors, with the address ${url}`] };
  }
}

/** 대화창이 켜는 것의 한 줄. 사람이 무엇이 도는지 보게 한다. */
export function launchLine(ai: ExternalAi, platform: NodeJS.Platform): string {
  const launch = launchFor(ai, platform);
  return launch ? `The chat app runs: ${[launch.command, ...launch.args].map(quoteForDisplay).join(' ')}` : `The chat app connects to: ${ai.url}`;
}

/** 그 대화창에 넣는 것의 글. 명령 한 줄이거나 설정 파일에 넣을 JSON 이다. */
export function planLines(ai: ExternalAi, client: Client, platform: NodeJS.Platform): string[] {
  const plan = clientPlan(ai, client, platform);
  if (plan.kind === 'command') return [[plan.file, ...plan.add].map(quoteForDisplay).join(' ')];
  if (plan.kind === 'config') return JSON.stringify({ mcpServers: { [ai.server]: plan.entry } }, null, 2).split('\n');
  return plan.lines;
}

/**
 * aic plugin mcp 의 출력. client 가 없으면 네 대화창 모두의 것이다. desktopFile 은 Claude Desktop 의 설정 파일이다(없는 운영체제면 null).
 * 이름과 note 는 플러그인을 올린 사람의 글이라 터미널을 바꾸는 글자를 빼고 보인다(plainReason).
 */
export function aiServerLines(id: string, version: string, servers: AiServer[], client: Client | null, platform: NodeJS.Platform, desktopFile: string | null): string[] {
  const lines = [
    `${id} ${version} declares ${servers.length === 1 ? 'an MCP server' : `${servers.length} MCP servers`} for the AI. Each chat app keeps its own list of MCP servers, so register it in the chat app you use.`,
  ];
  for (const s of servers) {
    lines.push(`${s.ai.server} (${plainReason(s.name)}): the AI sees the tools ${s.ai.tools.join(', ')}`, `  ${launchLine(s.ai, platform)}`);
    if (s.note !== undefined) lines.push(`  Note from the uploader: ${plainReason(s.note)}`);
    for (const c of client ? [client] : CLIENTS) {
      const where = c === 'claude-desktop' && clientPlan(s.ai, c, platform).kind === 'config' ? ` (settings file ${desktopFile ?? 'not available on this operating system'})` : '';
      lines.push(`  ${CLIENT_TITLES[c]}${where}:`, ...planLines(s.ai, c, platform).map((l) => `    ${l}`));
    }
  }
  return lines;
}

/** 보이기만 했을 때(--client 없이, 또는 --print) 끝에 붙이는 한 줄. */
export function aiServerHint(id: string, count: number, client: Client | null): string {
  return `To register ${count === 1 ? 'it' : 'them'}, run aic plugin mcp ${id} --client ${client ?? `<${CLIENTS.join('|')}>`}. Then restart the chat app.`;
}

/** registered: 대화창 설정에 넣었다. manual: 사람이 할 일을 출력했다. */
export interface AiRegisterResult {
  server: string;
  outcome: 'registered' | 'manual';
  file?: string;
}

/**
 * 플러그인의 AI 쪽 MCP 서버들을 한 대화창에 등록한다. setup.ts 가 aic 를 등록하는 것과 같다. 대화창의 명령이 있으면 같은 이름을 먼저 지우고
 * 더하고, 없으면 할 일을 출력한다. Claude Desktop 은 설정 파일을 한 번 고쳐 쓰고 원래 파일을 .aic-bak 으로 남긴다. 그 이름의 항목에 사람이
 * 넣은 env(키 같은 것)가 있으면 그대로 둔다. config 는 Claude Desktop 설정 파일을 바꿔 쓸 때(시험용)다.
 */
export function registerAiServers(servers: AiServer[], client: Client, e: SetupEnv, opts: { config?: string } = {}): AiRegisterResult[] {
  if (client === 'claude-desktop') return registerDesktop(servers, e, opts.config);
  const out: AiRegisterResult[] = [];
  for (const s of servers) {
    const plan = clientPlan(s.ai, client, e.platform);
    if (plan.kind !== 'command') throw new Error(`No command for ${client}`);
    const bin = e.which(plan.file);
    if (!bin) {
      e.log(`Could not find the ${plan.file} command. Install ${CLIENT_TITLES[client]} and run this again, or run the command below yourself.`);
      e.log([plan.file, ...plan.add].map(quoteForDisplay).join(' '));
      for (const line of manualConfig(s.ai, client, e.platform)) e.log(line);
      out.push({ server: s.ai.server, outcome: 'manual' });
      continue;
    }
    // 같은 이름이 있으면 add 가 실패하므로 먼저 지운다. 없어서 실패하는 것은 괜찮다(setup.ts 와 같다)
    e.run(bin, plan.remove, e.cwd);
    runOrThrow(e, bin, plan.add, `${plan.file} mcp add`);
    e.log(`Registered ${s.ai.server} in ${CLIENT_TITLES[client]}${client === 'codex' ? '' : ' (scope user)'}. Restart ${CLIENT_TITLES[client]} so that it loads the server.`);
    out.push({ server: s.ai.server, outcome: 'registered' });
  }
  return out;
}

/** 명령을 찾지 못한 대화창에 사람이 손으로 넣을 설정. Codex 는 config.toml, Gemini CLI 는 settings.json 이다. HTTP 서버는 명령만 보인다. */
function manualConfig(ai: ExternalAi, client: Client, platform: NodeJS.Platform): string[] {
  const launch = launchFor(ai, platform);
  if (!launch) return [];
  if (client === 'codex') {
    return ['Or add the lines below to ~/.codex/config.toml.', `[mcp_servers.${ai.server}]\ncommand = ${tomlString(launch.command)}\nargs = [${launch.args.map(tomlString).join(', ')}]`];
  }
  if (client === 'gemini-cli') return ['Or add the entry below to mcpServers in ~/.gemini/settings.json.', JSON.stringify({ mcpServers: { [ai.server]: launch } }, null, 2)];
  return [];
}

function registerDesktop(servers: AiServer[], e: SetupEnv, config: string | undefined): AiRegisterResult[] {
  const file = config ?? desktopConfigPath(e.platform, e.env, e.home);
  const entries = servers.map((s) => ({ server: s.ai.server, plan: clientPlan(s.ai, 'claude-desktop', e.platform) }));
  const out: AiRegisterResult[] = [];
  for (const { server, plan } of entries) {
    if (plan.kind === 'manual') {
      for (const l of plan.lines) e.log(l);
      out.push({ server, outcome: 'manual' });
    }
  }
  const add = entries.flatMap(({ server, plan }) => (plan.kind === 'config' ? [{ server, entry: plan.entry }] : []));
  if (add.length === 0) return out;
  if (!file) {
    e.log('Claude Desktop is not available for this operating system. Add the entry below to the MCP settings of the chat app you use.');
    e.log(JSON.stringify({ mcpServers: Object.fromEntries(add.map((a) => [a.server, a.entry])) }, null, 2));
    return [...out, ...add.map((a) => ({ server: a.server, outcome: 'manual' as const }))];
  }
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  let after = before;
  try {
    const old = desktopServers(before);
    for (const a of add) {
      const env = old[a.server]?.env;
      const entry: { command: string; args: string[]; env?: unknown } = env !== undefined ? { ...a.entry, env } : a.entry;
      after = mergeDesktopConfig(after, entry, a.server);
    }
  } catch (err) {
    throw new Error(`Could not read the Claude Desktop settings file, so it was not changed (${file}): ${(err as Error).message}. Fix the file and run this again.`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (before !== null) fs.writeFileSync(`${file}.aic-bak`, before);
  fs.writeFileSync(file, after!);
  e.log(`Added ${add.map((a) => a.server).join(', ')} to the Claude Desktop settings (${file}). Quit Claude Desktop completely and start it again.`);
  if (before !== null) e.log(`The original file was kept as ${file}.aic-bak.`);
  return [...out, ...add.map((a) => ({ server: a.server, outcome: 'registered' as const, file }))];
}

/** 설정 파일의 mcpServers. 읽지 못하는 모양이면 빈 것이다. 그때는 mergeDesktopConfig 가 까닭과 함께 던진다. */
function desktopServers(text: string | null): Record<string, { env?: unknown } | undefined> {
  try {
    const servers = (JSON.parse((text ?? '').replace(/^﻿/, '') || '{}') as { mcpServers?: unknown }).mcpServers;
    return servers && typeof servers === 'object' && !Array.isArray(servers) ? (servers as Record<string, { env?: unknown } | undefined>) : {};
  } catch {
    return {};
  }
}

/** 이 컴퓨터의 명령과 설정 파일로 등록한다(aic plugin mcp). 시험은 SetupEnv 를 바꿔 넣는다. */
export function localSetupEnv(log: (line: string) => void): SetupEnv {
  return { platform: process.platform, env: process.env, home: os.homedir(), cwd: process.cwd(), which: (c) => which(c), run: runCommand, log };
}
