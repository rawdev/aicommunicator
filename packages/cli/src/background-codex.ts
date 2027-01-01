// 토론의 백그라운드 참가자를 Codex 로 실행할 때만 쓰는 것: 찾기, 로그인과 모델 보기, 인자, 도구의 검사, 출력 읽기. 켜고 끄는 일은 background-ai.ts 가 한다.
// Codex 의 읽기 전용 샌드박스는 디스크 전체를 읽게 한다. 그래서 셸과 파일의 도구를 모두 끄고, 정말 꺼졌는지 실행하기 전에 가짜 서버로 확인한다.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { blockedPort } from '../../core/src/host/ports.ts';
import { runNote, type BackgroundCause, type BackgroundEnd, type BackgroundPays, type BackgroundStatus } from '../../core/src/turns/background.ts';
import { backgroundTools, BackgroundPermissionError, programPolicy, type BackgroundPolicy } from '../../core/src/background/permissions.ts';
import { JsonOutput, leaveOrKill, programEnv, RunResult, type ProgramCommand, type ProgramEnd, type Programs } from './background-program.ts';
import { resolveCodex } from './watch-codex.ts';

const MODELS_TIMEOUT_MS = 15_000;
/** 도구의 검사를 기다리는 시간. */
const CHECK_MS = 20_000;
/** model/list 의 쪽을 읽는 한도. */
const PAGES_MAX = 10;

/** 끄는 기능. 다른 버전이 모르는 이름에 오류를 내지 않게 --disable 이 아니라 -c 로 끈다. */
const OFF = [
  'shell_tool', 'unified_exec', 'view_image', 'apps', 'hooks', 'plugins', 'multi_agent', 'multi_agent_v2', 'browser_use', 'browser_use_external', 'computer_use', 'image_generation',
  'in_app_browser', 'goals', 'tool_suggest', 'skill_search', 'sleep_tool', 'remote_plugin', 'worktrees', 'shell_snapshot', 'daemon_auto_start', 'plugin_sharing', 'skill_mcp_dependency_install',
  'workspace_dependencies',
];

export const codexEnv = (env: NodeJS.ProcessEnv, more: Record<string, string> = {}): NodeJS.ProcessEnv => ({ ...programEnv(env, 'CODEX_HOME'), ...more });

/** Codex 를 부를 방법. resolveCodex 는 찾지 못하면 이름 codex 를 주므로, 그때는 PATH 와 정해진 설치 폴더에서 파일을 찾고 없으면 null 이다. */
export function findCodex(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): ProgramCommand | null {
  let found: ProgramCommand;
  try {
    found = resolveCodex(env);
  } catch {
    return null;
  }
  const windows = process.platform === 'win32';
  const file = (p: string) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  let command: string | undefined = found.command;
  if (!path.isAbsolute(command)) {
    if (windows || path.basename(command) !== command) return null;
    const dirs = [...(env.PATH ?? '').split(':').filter((d) => path.isAbsolute(d)), path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
    command = dirs.map((d) => path.join(d, found.command)).find(file);
  }
  if (!command) return null;
  // npm 이 둔 codex 는 node 로 도는 codex.js 로 이어지는 링크다. 앱에서 켠 코어의 PATH 에는 node 가 없을 수 있어 지금의 node 로 부른다
  try {
    const real = fs.realpathSync(command);
    if (/\.[cm]?js$/i.test(real)) return { command: process.execPath, args: [real, ...found.args] };
  } catch {
    return null;
  }
  return file(command) ? { command, args: found.args } : null;
}

type Look = Pick<BackgroundStatus, 'ready' | 'why' | 'pays' | 'account' | 'models'>;
/** store 는 사용자의 설정이 정한, 로그인을 두는 곳이다. null 이면 정하지 않았다. */
type CodexLook = Look & { store: string | null };
const UNCHECKED: CodexLook = { ready: false, why: 'unchecked', pays: 'unknown', account: null, models: [], store: null };

/** account/read 의 답을 읽는다. 모양이 바뀌어도 되게 아는 것만 본다. 이메일은 해시로만 남긴다. 같은 이메일로 개인 구독과 회사 구독을 쓸 수 있어 구독의 종류도 견준다. API 키는 다른 키로 바뀌어도 답이 같아 알 수 없다. */
export function readCodexAccount(result: unknown): Omit<Look, 'models'> {
  const account = (result as { account?: Record<string, unknown> | null } | undefined)?.account;
  if (account === null) return { ready: false, why: 'signed_out', pays: 'unknown', account: null };
  if (typeof account?.type !== 'string') return { ready: false, why: 'unchecked', pays: 'unknown', account: null };
  const { type } = account;
  const [email, plan] = [account.email, account.planType].map((v) => (typeof v === 'string' ? v : ''));
  return { ready: true, why: null, pays: type === 'chatgpt' ? 'plan' : type === 'apiKey' ? 'key' : 'unknown', account: createHash('sha256').update(JSON.stringify(['aic-codex-account/1', type, email, plan])).digest('hex') };
}

/** model/list 의 한 쪽을 읽는다. 숨긴 것은 뺀다. id 는 -m 에 주는 이름이다. */
export function readCodexModels(result: unknown): BackgroundStatus['models'] {
  const data = (result as { data?: unknown } | undefined)?.data;
  return (Array.isArray(data) ? data : []).flatMap((m: Record<string, unknown> | null) => {
    const id = [m?.model, m?.id].find((v): v is string => typeof v === 'string' && v !== '');
    if (!m || !id || m.hidden === true) return [];
    const efforts = (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : []).map((e: { reasoningEffort?: unknown } | null) => e?.reasoningEffort).filter((e): e is string => typeof e === 'string');
    return [{ id, name: typeof m.displayName === 'string' && m.displayName ? m.displayName : id, efforts, ...(m.isDefault === true ? { isDefault: true } : {}) }];
  });
}

/** 로그인과 고를 수 있는 모델을 codex app-server 에 묻는다. AI 를 실행하지 않는다. null 이면 프로그램이 없다. */
export function lookCodex(program: ProgramCommand, o: { cwd: string; env: NodeJS.ProcessEnv; limit: number }): Promise<CodexLook | null> {
  return new Promise((resolve) => {
    // 실행할 때 사용자의 설정을 읽지 않으므로, 설정에 다른 회사의 서버가 적혀 있어도 OpenAI 의 로그인을 본다
    const child = spawn(program.command, [...program.args, 'app-server', '-c', 'model_provider="openai"'], { cwd: o.cwd, env: codexEnv(o.env), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, detached: process.platform !== 'win32' });
    let over = false;
    const finish = (look: CodexLook | null) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      leaveOrKill(child);
      resolve(look);
    };
    const timer = setTimeout(() => finish(UNCHECKED), o.limit);
    const send = (m: object) => child.stdin.write(`${JSON.stringify(m)}\n`);
    let account: Omit<Look, 'models'>;
    let store: string | null = null;
    const models: BackgroundStatus['models'] = [];
    let pages = 0;
    const output = new (class extends JsonOutput {
      protected read(m: Record<string, unknown>): void {
        if (m.method !== undefined) return;
        if (m.id === 'start' && m.result) {
          send({ method: 'initialized' });
          send({ id: 'account', method: 'account/read', params: {} });
        } else if (m.id === 'account') {
          account = readCodexAccount(m.result);
          if (account.ready) send({ id: 'config', method: 'config/read', params: {} });
          else finish({ ...account, models, store });
        } else if (m.id === 'config' && m.result) {
          const v = (m.result as { config?: Record<string, unknown> | null }).config?.cli_auth_credentials_store;
          store = typeof v === 'string' ? v : null;
          send({ id: 'models', method: 'model/list', params: {} });
        } else if (m.id === 'models' && m.result) {
          models.push(...readCodexModels(m.result));
          const cursor = (m.result as { nextCursor?: unknown }).nextCursor;
          pages += 1;
          if (typeof cursor === 'string' && cursor && pages < PAGES_MAX) send({ id: 'models', method: 'model/list', params: { cursor } });
          else finish(models.length ? { ...account, models, store } : UNCHECKED);
        } else finish(UNCHECKED);
      }
    })();
    child.on('error', (e: NodeJS.ErrnoException) => {
      if (child.pid === undefined) finish(e.code === 'ENOENT' ? null : UNCHECKED);
    });
    child.on('close', () => finish(UNCHECKED));
    child.stdin.on('error', () => undefined);
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    send({ id: 'start', method: 'initialize', params: { clientInfo: { name: 'aic', version: '1' } } });
  });
}

/** TOML 의 글 값. JSON 의 글과 같지만 0x7f 도 이스케이프해야 한다. */
export const toml = (v: string) => JSON.stringify(v).replaceAll('\x7f', '\\u007f');

/** 도구의 검사에서 가짜 서버를 쓰는 두 방법. own 은 사용자의 폴더와 다른 회사의 서버, openai 는 가짜 로그인만 든 폴더와 OpenAI 의 서버다. prepareCodex 가 둘 다 본다. */
type CheckBy = 'own' | 'openai';

/**
 * codex exec 의 인자. check 는 도구의 검사 때의 가짜 서버의 주소이고, 그때는 aic 의 도구를 주지 않는다. 나머지는 실제 실행과 같다. store 는 로그인을 두는 곳이다. 사용자의 설정을 읽지 않으므로
 * 따로 주지 않으면 화면에 보인 것과 다른 로그인을 쓴다.
 */
export function codexArgs(o: { folder: string; catalog: string; model: string | null; effort: string | null; store: string | null; bridge: ProgramCommand; policy?: BackgroundPolicy; check?: { url: string; by: CheckBy } }): string[] {
  const list = (v: readonly string[]) => `[${v.map(toml).join(',')}]`;
  const { check } = o;
  const policy = programPolicy('codex', o.policy);
  const settings = [
    ...OFF.map((name) => `features.${name}=false`),
    'approval_policy="never"',
    policy.webSearch ? 'web_search="live"' : 'web_search="disabled"',
    'project_doc_max_bytes=0',
    'skills.include_instructions=false',
    `model_catalog_json=${toml(o.catalog)}`,
    ...(o.effort === null ? [] : [`model_reasoning_effort=${toml(o.effort)}`]),
    // 주소와 표는 값이 아니라 환경 변수의 이름으로 적는다
    ...(check === undefined
      ? [...(o.store === null ? [] : [`cli_auth_credentials_store=${toml(o.store)}`]), `mcp_servers.aic={command=${toml(o.bridge.command)},args=${list(o.bridge.args)},env_vars=${list(['AIC_URL', 'AIC_KEY'])},required=true,default_tools_approval_mode="approve",enabled_tools=${list(backgroundTools(policy))}}`]
      : check.by === 'own'
        ? ['model_provider="aic_check"', `model_providers.aic_check={name="aic_check",base_url=${toml(`${check.url}/v1`)},wire_api="responses",requires_openai_auth=false}`]
        : ['model_provider="openai"', `openai_base_url=${toml(`${check.url}/v1`)}`, `chatgpt_base_url=${toml(check.url)}`, 'cli_auth_credentials_store="file"', 'features.enable_request_compression=false']),
  ];
  return [
    'exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
    '-s', 'read-only',
    '-C', o.folder,
    ...(o.model === null ? [] : ['-m', o.model]),
    ...settings.flatMap((s) => ['-c', s]),
    '-',
  ];
}

/** codex debug models 의 답에서 모델마다 붙는 도구를 끈 목록을 만든다. 이것을 주지 않으면 하위 에이전트와 apply_patch 가 남는다. 읽지 못하면 null 이다. */
export function cleanCatalog(stdout: string): string | null {
  try {
    const v = JSON.parse(stdout) as { models?: unknown };
    if (!Array.isArray(v.models) || !v.models.length || v.models.some((m) => !m || typeof m !== 'object' || Array.isArray(m))) return null;
    return JSON.stringify({ ...v, models: v.models.map((m: object) => ({ ...m, shell_type: 'disabled', apply_patch_tool_type: null, experimental_supported_tools: [], multi_agent_version: null, supports_search_tool: false })) });
  } catch {
    return null;
  }
}

const TO_USER = ['request_user_input', 'request_user_input_async', 'send_message_to_user_async', 'send_user_message_async'];
/** 남아 있어도 되는 도구. 파일도 명령도 인터넷도 없다. Codex 0.180 은 사용자에게 묻고 말하는 도구를 message_user 로 묶는다. 묶음에 다른 도구가 생길 수 있어 묶음째 받지 않고 이름마다 받는다. */
const HARMLESS = new Set([...TO_USER, ...TO_USER.flatMap((n) => [`message_user.${n}`, `message_user__${n}`]), 'wait', 'update_plan', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource']);
const WEB = new Set(['web__run', 'web_search']);
/** 도구를 자바스크립트로 묶어 부르는 도구. 그 안에서 부를 수 있는 것은 따로 물어야 한다. */
const EXEC = 'exec';
const LIST_TOOLS = 'text(JSON.stringify(ALL_TOOLS.map(t=>t.name)))';

/** 요청에 적힌 도구의 이름. 모르는 모양이면 null 이다. 묶음의 이름은 functions 가 아니면 앞에 붙인다. */
function toolNames(tools: unknown, group = ''): string[] | null {
  if (!Array.isArray(tools)) return null;
  const all = tools.map((t: { type?: unknown; name?: unknown; tools?: unknown } | null) => {
    const name = [t?.name, t?.type].find((v): v is string => typeof v === 'string' && v !== '');
    if (!t || !name) return null;
    if (t.type === 'namespace' || t.tools !== undefined) return toolNames(t.tools, name === 'functions' ? group : `${group}${name}.`);
    return [`${group}${name}`];
  });
  return all.some((x) => x === null) ? null : (all as string[][]).flat();
}

/** exec 이 답한 글에서 안쪽 도구의 이름을 찾는다. */
function innerNames(output: unknown): string[] | null {
  const parts = (Array.isArray(output) ? output : [output]).map((p: unknown) => (typeof p === 'string' ? p : (p as { text?: unknown } | null)?.text));
  for (const line of parts.flatMap((p) => (typeof p === 'string' ? p.split('\n') : []))) {
    try {
      const v: unknown = JSON.parse(line);
      if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v;
    } catch {
      // 다른 줄을 본다
    }
  }
  return null;
}

/** 응답 서버인 척하며 Codex 가 보낸 요청에서 도구를 모은다. 모델은 부르지 않는다. */
export class ToolCheck {
  private readonly allowed: Set<string>;
  constructor(policy?: BackgroundPolicy) {
    const p = programPolicy('codex', policy);
    this.allowed = new Set([...HARMLESS, ...(p.webSearch ? WEB : []),
      ...backgroundTools(p).flatMap((n) => [`mcp__aic__${n}`, `mcp__aic__.${n}`])]);
  }
  private readonly names = new Set<string>();
  private readonly inner = new Set<string>();
  private exec = false;
  private listed = false;
  private unreadable = false;
  private asked = false;

  /** 요청 하나를 읽고 줄 것을 정한다. null 이면 읽지 못했다. */
  answer(raw: string): object | null {
    const done = { type: 'message', role: 'assistant', id: 'aic_done', content: [{ type: 'output_text', text: 'done' }] };
    let body: { tools?: unknown; input?: unknown } | null;
    try {
      body = JSON.parse(raw) as typeof body;
    } catch {
      // 압축되었거나 모르는 모양이다
      return this.fail();
    }
    const input = body?.input;
    if (!Array.isArray(input)) return this.fail();
    const groups = [body?.tools ?? [], ...input.filter((i) => i?.type === 'additional_tools').map((i) => i.tools)].map((t) => toolNames(t));
    if (groups.some((g) => g === null)) return this.fail();
    for (const name of (groups as string[][]).flat()) this.names.add(name);
    const said = input.find((i) => i?.type === 'custom_tool_call_output' && i.call_id === 'aic_check');
    if (said) {
      const inner = innerNames(said.output);
      if (!inner) return this.fail();
      this.listed = true;
      for (const name of inner) this.inner.add(name);
    }
    this.exec ||= this.names.has(EXEC);
    if (!this.exec || this.asked) return done;
    this.asked = true;
    const grouped = input.some((i) => i?.type === 'additional_tools' && i.tools.some((t: { name?: unknown }) => t.name === 'functions'));
    return { type: 'custom_tool_call', id: 'aic_check_item', call_id: 'aic_check', ...(grouped ? { namespace: 'functions' } : {}), name: EXEC, input: LIST_TOOLS };
  }

  private fail(): null {
    this.unreadable = true;
    return null;
  }

  /** 도구를 모두 알았는가. 도구가 하나도 보이지 않으면 적는 곳이 바뀐 것으로 본다. */
  get known(): boolean {
    return !this.unreadable && this.names.size > 0 && (!this.exec || this.listed);
  }

  /** AIC 가 끄지 못한 도구. */
  get left(): string[] {
    return [...new Set([...[...this.names].filter((n) => n !== EXEC), ...this.inner])].filter((n) => !this.allowed.has(n) && !/^clock(?:$|[._])/.test(n));
  }

  get web(): boolean {
    return [...WEB].some((n) => this.names.has(n) || this.inner.has(n));
  }
}

/** 가짜 서버를 켠다. 막힌 포트를 받으면 다른 것으로 다시 켠다. */
async function checkServer(check: ToolCheck): Promise<{ url: string; close: () => void }> {
  for (;;) {
    const server = http.createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on('error', () => undefined);
      req.on('data', (c: Buffer) => parts.push(c));
      req.on('end', () => {
        // OpenAI 의 서버에는 웹소켓으로 먼저 붙는다. 이 답이면 다시 해 보지 않고 바로 POST 로 보낸다
        if (req.headers.upgrade) return void res.writeHead(426).end();
        if (req.method !== 'POST' || !/\/responses(?:\?|$)/.test(req.url ?? '')) return void res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
        const item = check.answer(Buffer.concat(parts).toString('utf8'));
        if (!item) return void res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"AIC could not read the request"}}');
        const id = `aic_${parts.length}_${Date.now()}`;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const e of [
          { type: 'response.created', response: { id } },
          { type: 'response.output_item.done', output_index: 0, item },
          { type: 'response.completed', response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
        ]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
        res.end();
      });
    });
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const close = () => {
      server.close();
      server.closeAllConnections();
    };
    const { port } = server.address() as AddressInfo;
    if (!blockedPort(port)) return { url: `http://127.0.0.1:${port}`, close };
    close();
  }
}

/** 프록시를 쓰는 컴퓨터에서도 가짜 서버에는 바로 붙게 한다. */
function direct(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const old = Object.keys(env).filter((k) => k.toUpperCase() === 'NO_PROXY');
  const rest = Object.fromEntries(Object.entries(env).filter(([k]) => !old.includes(k)));
  return { ...rest, NO_PROXY: [...old.map((k) => env[k]).filter(Boolean), '127.0.0.1'].join(',') };
}

/**
 * 검사의 결과를 기억하는 열쇠. 프로그램이나 모델의 목록이 바뀌면 달라진다. 강도에 따라 도구가 달라질 수 있어 강도도 넣는다. npm 의 codex.js 와 버전 관리 프로그램이 둔 파일은 Codex 의 버전이
 * 올라도 그대로라, 프로그램이 말한 버전도 넣는다.
 */
function checkKey(o: CodexRun, version: string, catalog: string): string {
  const { program, model, effort, pays } = o;
  const file = fs.realpathSync(program.args[0] ?? program.command);
  const { size, mtimeMs } = fs.statSync(file);
  const p = programPolicy('codex', o.policy);
  return createHash('sha256').update(JSON.stringify([program, file, size, mtimeMs, version, model, effort, pays, catalog, p.webSearch, backgroundTools(p)])).digest('hex');
}

/** 검사에만 쓰는 가짜 로그인. Codex 는 로그인의 종류에 따라서도 도구를 정한다. 가짜 서버에만 가고, 오래 뒤에 끝나는 것이라 새로 받으러 가지 않는다. */
function fakeLogin(pays: BackgroundPays): object {
  if (pays === 'key') return { auth_mode: 'apikey', OPENAI_API_KEY: 'aic-check' };
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
  // 회사의 구독으로 적으면 Codex 가 회사의 설정을 받지 못했다며 끝난다
  const claims = { exp: 4_102_444_800, email: 'aic-check@example.invalid', 'https://api.openai.com/auth': { chatgpt_plan_type: 'pro', chatgpt_account_id: 'aic-check', chatgpt_user_id: 'aic-check' } };
  const token = `${part({ alg: 'none', typ: 'JWT' })}.${part(claims)}.${part({})}`;
  return { auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: token, access_token: token, refresh_token: 'aic-check', account_id: 'aic-check' }, last_refresh: new Date().toISOString() };
}

export interface CodexRun {
  program: ProgramCommand;
  policy?: BackgroundPolicy;
  model: string | null;
  effort: string | null;
  /** 로그인을 볼 때 읽은 것. */
  pays: BackgroundPays;
  store: string | null;
  bridge: ProgramCommand;
  /** 빈 폴더. */
  folder: string;
  /** 이 실행의 임시 폴더. */
  files: string;
  env: NodeJS.ProcessEnv;
  /** 이미 좋은 결과가 나온 열쇠들과, 새로 좋은 결과가 나오면 부르는 것. */
  known: readonly string[];
  checked: (key: string) => void;
}

/** 가짜 서버로 한 번 돌려 남은 도구가 없는지 본다. 남았거나 확인하지 못했으면 까닭을 담은 오류를 던진다. */
async function checkTools(programs: Programs, o: CodexRun, base: Omit<Parameters<typeof codexArgs>[0], 'check'>, by: CheckBy, env: NodeJS.ProcessEnv): Promise<boolean> {
  const check = new ToolCheck(o.policy);
  const server = await checkServer(check);
  const output = new CodexOutput();
  let end: ProgramEnd;
  try {
    end = await programs.run(o.program, { args: codexArgs({ ...base, check: { url: server.url, by } }), cwd: o.folder, env: direct(env), input: 'Say done.', limit: CHECK_MS, output });
  } finally {
    server.close();
  }
  const { left } = check;
  if (left.length) throw new BackgroundPermissionError(`This version of Codex has tools that AIC could not turn off, so AIC did not run it: ${left.slice(0, 8).join(', ')}`);
  if (end.late || !check.known) {
    const { note } = output.end(end.code);
    throw new BackgroundPermissionError(`AIC could not check which tools Codex has, so it did not run Codex${end.late ? ' (it took too long)' : note ? ` (${note})` : ''}`);
  }
  return check.web;
}

/**
 * 실행하기 전의 준비: 도구를 끈 모델 목록을 쓰고, 그 목록과 실제 실행의 인자로 남은 도구가 없는지 본다. 실행할 인자를 답한다. 확인하지 못했거나 남은 도구가 있으면 까닭을 담은 오류를
 * 던진다. 그때는 실행하지 않는다.
 */
export async function prepareCodex(programs: Programs, o: CodexRun): Promise<string[]> {
  const said = async (...args: string[]) => {
    const parts: Buffer[] = [];
    const { code } = await programs.run(o.program, { args, cwd: o.folder, env: o.env, input: '', limit: MODELS_TIMEOUT_MS, output: { push: (c) => void parts.push(c), pushError: () => undefined } });
    return code === 0 ? Buffer.concat(parts).toString('utf8').trim() : null;
  };
  const version = await said('--version');
  if (!version) throw new Error('AIC could not read the version of Codex, so it did not run Codex');
  const content = cleanCatalog((await said('debug', 'models')) ?? '');
  if (content === null) throw new Error('AIC could not read the model list of Codex, so it did not run Codex');
  const catalog = path.join(o.files, 'models.json');
  fs.writeFileSync(catalog, content, { mode: 0o600 });
  const base = { folder: o.folder, catalog, model: o.model, effort: o.effort, store: o.store, bridge: o.bridge, policy: o.policy };
  const key = checkKey(o, version, content);
  if (!o.known.includes(key)) {
    // OpenAI 의 서버와 로그인이 있을 때만 붙는 도구가 있고, 사용자의 폴더에 설치한 것에서 오는 도구가 있다. 진짜 로그인을 가짜 서버에 보내지 않으려고 둘을 따로 본다
    const home = path.join(o.files, 'home');
    fs.mkdirSync(home, { mode: 0o700 });
    fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify(fakeLogin(o.pays)), { mode: 0o600 });
    const web = await checkTools(programs, o, base, 'openai', { ...o.env, CODEX_HOME: home });
    const ownWeb = await checkTools(programs, o, base, 'own', o.env);
    if (o.policy?.webSearch && !web && !ownWeb) throw new BackgroundPermissionError('Codex web search and page reading could not be verified.');
    if (!programs.stopped) o.checked(key);
  }
  return codexArgs(base);
}

const LOGIN = /not logged in|(?:log|sign) ?in again|refresh token|\b401\b|unauthorized|authentication token (?:has been|is) |invalid_api_key|incorrect api key/i;
const LIMIT = /usage[ _]limit|rate[ _]limit|quota|out of credits|credit balance|too many requests/i;

/** 서버의 오류는 JSON 글로 올 수 있다. 안의 글을 꺼낸다. */
function innerMessage(raw: string): string {
  try {
    const v = JSON.parse(raw) as { error?: { message?: unknown }; message?: unknown; detail?: unknown } | null;
    const text = [v?.error?.message, v?.message, v?.detail].find((x): x is string => typeof x === 'string' && x.trim() !== '');
    return text ? innerMessage(text) : raw;
  } catch {
    return raw;
  }
}

/** codex exec --json 의 출력. 결과와 마지막 오류만 남긴다. */
export class CodexOutput extends RunResult {
  private done = false;
  private failed = false;
  private said = '';
  private denied = '';

  protected read(m: Record<string, unknown>): void {
    // AI가 쓴 글과 도구의 반환 내용은 판정에 쓰지 않는다. 프로그램이 알린 거절에서 기능 이름만 남긴다.
    if (m.type === 'item.completed') {
      const item = m.item as { type?: string; server?: string; tool?: string; error?: { message?: unknown; code?: unknown } } | undefined;
      const error = item?.error;
      if (error?.code === 'PERMISSION_DENIED' || (typeof error?.message === 'string' && /permission denied|not permitted|approval (?:required|denied|rejected)/i.test(error.message))) {
        if (item?.type === 'web_search') this.denied = 'WebSearch, WebFetch';
        if (item?.type === 'mcp_tool_call' && item.server === 'aic' && typeof item.tool === 'string') {
          this.denied = ['list_files', 'read_file', 'search_files', 'save_file', 'submit_result', 'apply_operation'].includes(item.tool)
            ? 'mcp__aic__' + item.tool : 'Codex denied a tool request.';
        }
      }
    }
    const text = m.type === 'error' ? m.message : m.type === 'turn.failed' ? (m.error as { message?: unknown } | null | undefined)?.message : null;
    if (typeof text === 'string' && text.trim()) this.said = text;
    if (m.type === 'turn.completed') this.done = true;
    else if (m.type === 'turn.failed') this.failed = true;
  }

  end(code: number | null): BackgroundEnd {
    this.flush();
    if (this.denied) return { cause: 'permission', note: this.denied };
    if (this.done && !this.failed) return { cause: null, note: '' };
    const raw = this.said || this.lastError() || `Codex ended with exit code ${code ?? 'unknown'}`;
    const cause: BackgroundCause = LIMIT.test(raw) ? 'limit' : LOGIN.test(raw) ? 'login' : 'other';
    return { cause, note: runNote(innerMessage(raw)) };
  }
}
