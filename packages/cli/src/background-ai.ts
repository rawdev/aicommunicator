// 토론의 백그라운드 참가자의 차례마다 이 컴퓨터의 Claude Code 나 Codex 를 창 없이 한 번 실행한다(packages/core/src/turns/background.ts 의 BackgroundRunner).
// 코어는 AI 프로그램을 바로 켜지 않고 감독 프로세스(aic background-run)를 켠다. 감독이 프로그램을 켜고, 코어와 끊기거나 멈추라는 말을 받으면 그 아래의
// 프로세스까지 모두 끈다. 그래서 코어가 갑자기 죽어도 AI 가 남지 않는다. 할 일은 ipc 로 준다.
// 표(ticket)는 프로그램의 환경으로만 준다. 명령줄, 파일, 기록, 오류의 글에 넣지 않는다. Codex 에만 있는 일은 background-codex.ts 에 있다.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { secretGlobs } from '../../core/src/files/secret-names.ts';
import { BACKGROUND_AIS, RUN_CLOSE_MS, runNote, type BackgroundCause, type BackgroundEnd, type BackgroundEngine, type BackgroundPays, type BackgroundRunner, type BackgroundStart, type BackgroundStatus } from '../../core/src/turns/background.ts';
import { backgroundTools, BackgroundPermissionError, programPolicy, type BackgroundPolicy } from '../../core/src/background/permissions.ts';
import { codexEnv, CodexOutput, findCodex, lookCodex, prepareCodex } from './background-codex.ts';
import { killTree, programEnv, Programs, RunResult, type ProgramCommand } from './background-program.ts';
import type { Layout } from './paths.ts';

/** 로그인을 확인한 것을 기억하는 시간. */
const STATUS_MS = 60_000;
const STATUS_TIMEOUT_MS = 15_000;
/** 멈추라고 한 감독이 이만큼 지나도 끝나지 않으면 감독째 끈다. */
const HELPER_MS = 8_000;
/** 감독이 오류로 죽을 때 남긴 글에서 기억하는 크기. */
const ERRORS_KEPT = 8 * 1024;
const MAX_TURNS = 60;

/** Claude Code 는 모델의 목록을 주지 않는다. 늘 그 이름의 최신 것을 가리키는 별명과, 받는 강도다. */
const CLAUDE_MODELS: BackgroundStatus['models'] = ['Fable', 'Opus', 'Sonnet', 'Haiku'].map((name) => ({ id: name.toLowerCase(), name, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }));

const DONE: BackgroundEnd = { cause: null, note: '' };

/** 켤 수 있는 파일인가. Windows 밖에서는 실행 권한도 본다. */
function runnable(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Claude Code 를 부를 방법을 찾는다. 셸은 쓰지 않는다(watch-codex.ts 의 resolveCodex 와 같은 까닭). 차례는 AIC_CLAUDE_BIN, PATH, ~/.local/bin, 그 밖의 정해진 설치
 * 폴더다. Windows 에서 npm 의 claude.cmd 만 있으면 그것이 부르는 파일을 쓴다. 없으면 null 이다. 부를 때마다 다시 찾으므로 AIC 를 켠 뒤 설치한 것도 찾는다.
 */
export function resolveClaude(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  o: { node?: string; home?: string; exists?: (p: string) => boolean } = {},
): ProgramCommand | null {
  const windows = platform === 'win32';
  const p = windows ? path.win32 : path.posix;
  const node = o.node ?? process.execPath;
  const home = o.home ?? os.homedir();
  const exists = o.exists ?? runnable;
  const value = (name: string) => env[Object.keys(env).find((k) => (windows ? k.toUpperCase() : k) === name) ?? name];
  /** npm 이 둔 claude.cmd 의 옆에서 그것이 부르는 파일을 찾는다. 요즘 것은 실행 파일이고 옛 것은 cli.js 다. */
  const byNpm = (dir: string): ProgramCommand | null => {
    const root = p.join(dir, 'node_modules', '@anthropic-ai', 'claude-code');
    const exe = p.join(root, 'bin', 'claude.exe');
    if (exists(exe)) return { command: exe, args: [] };
    const js = p.join(root, 'cli.js');
    return exists(js) ? { command: node, args: [js] } : null;
  };

  const bin = value('AIC_CLAUDE_BIN');
  if (bin) {
    if (windows && /\.(?:cmd|bat)$/i.test(bin)) return byNpm(p.dirname(bin));
    if (/\.[cm]?js$/i.test(bin)) return fs.existsSync(bin) ? { command: node, args: [bin] } : null;
    return exists(bin) ? { command: bin, args: [] } : null;
  }
  // WindowsApps 의 claude.exe 는 Claude 데스크톱 앱을 여는 별명이다. 부르면 앱의 창이 뜬다
  const dirs = (value('PATH') ?? '')
    .split(windows ? ';' : ':')
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter((d) => p.isAbsolute(d) && !(windows && /\\Microsoft\\WindowsApps\\?$/i.test(p.normalize(d))));
  dirs.push(p.join(home, '.local', 'bin'));
  if (!windows) dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  for (const dir of dirs) {
    const file = p.join(dir, windows ? 'claude.exe' : 'claude');
    if (exists(file)) return { command: file, args: [] };
  }
  if (!windows) return null;
  dirs.push(p.join(value('APPDATA') || p.join(home, 'AppData', 'Roaming'), 'npm'));
  for (const dir of dirs) {
    const found = exists(p.join(dir, 'claude.cmd')) ? byNpm(dir) : null;
    if (found) return found;
  }
  return null;
}

export const claudeEnv = (env: NodeJS.ProcessEnv, more: Record<string, string> = {}): NodeJS.ProcessEnv => ({ ...programEnv(env, 'CLAUDE_CONFIG_DIR'), CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ...more });

/** claude auth status 의 답을 읽는다. 모양이 바뀌어도 되게 아는 것만 본다. 이메일은 해시로만 남긴다. */
export function readAuth(stdout: string): Pick<BackgroundStatus, 'ready' | 'why' | 'pays' | 'account'> {
  const unchecked = { ready: false, why: 'unchecked', pays: 'unknown', account: null } as const;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(stdout.slice(stdout.indexOf('{'), stdout.lastIndexOf('}') + 1)) as Record<string, unknown>;
  } catch {
    return unchecked;
  }
  if (v.loggedIn === false) return { ready: false, why: 'signed_out', pays: 'unknown', account: null };
  if (v.loggedIn !== true) return unchecked;
  const text = (name: string) => (typeof v[name] === 'string' ? (v[name] as string) : '');
  const method = text('authMethod');
  const source = text('apiKeySource');
  // 키를 쓴다는 말이 하나라도 있으면 요금이 청구되는 것으로 알린다
  const pays = /api.?key|console/i.test(method) || (source && source !== 'none') ? 'key' : /claude\.?ai|oauth/i.test(method) || text('subscriptionType') ? 'plan' : 'unknown';
  // 이메일과 조직이 없는 답이어도, 값을 내는 방법이 바뀐 것은 알아야 한다
  return { ready: true, why: null, pays, account: createHash('sha256').update(JSON.stringify(['aic-claude-account/1', text('email'), text('orgId'), method, pays])).digest('hex') };
}

/** 프로그램은 항상 빈 폴더에서 켠다. 비어 있지 않거나 내 것이 아니면 새로 만들어 쓰고 지운다. */
export function emptyFolder(root = os.tmpdir()): { dir: string; remove: () => void } {
  const dir = path.join(root, `aic-background-empty-${createHash('sha256').update(os.homedir()).digest('hex').slice(0, 12)}`);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const s = fs.lstatSync(dir);
    if (s.isDirectory() && (!process.getuid || s.uid === process.getuid()) && fs.readdirSync(dir).length === 0) return { dir, remove: () => undefined };
  } catch {
    // 아래에서 새로 만든다
  }
  const own = fs.mkdtempSync(path.join(root, 'aic-background-empty-'));
  return { dir: own, remove: () => removeFolder(own) };
}

function removeFolder(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // 표가 든 파일은 없다. 남아도 임시 폴더다
  }
}

/** AIC 의 도구를 주는 MCP 서버를 켜는 명령. */
const bridge = (l: Layout): ProgramCommand => ({ command: process.execPath, args: [...l.nodeArgs, 'bridge', '--run'] });

/** 실행마다 새로 쓰는 두 파일. 주소와 표는 값이 아니라 환경 변수의 이름으로 적는다. */
export function runFiles(l: Layout): { mcp: unknown; settings: unknown } {
  return {
    mcp: { mcpServers: { aic: { type: 'stdio', ...bridge(l), env: { AIC_URL: '${AIC_URL}', AIC_KEY: '${AIC_KEY}' } } } },
    // auth.json 은 Codex 의 로그인이다. 다른 뜻으로도 흔한 이름이라 작업에 넣는 것까지 막는 목록에는 두지 않는다
    settings: { permissions: { deny: [...secretGlobs(), 'auth.json'].map((g) => `Read(**/${g})`) } },
  };
}

export function claudeArgs(o: { policy?: BackgroundPolicy; mcp: string; settings: string; model: string | null; effort: string | null }): string[] {
  const policy = programPolicy('claude', o.policy);
  const web = [...(policy.webSearch ? ['WebSearch'] : []), ...(policy.webFetch ? ['WebFetch'] : [])];
  return [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--no-session-persistence',
    '--max-turns', String(MAX_TURNS),
    '--mcp-config', o.mcp,
    '--strict-mcp-config',
    '--setting-sources', '',
    '--settings', o.settings,
    '--tools', web.join(','),
    '--allowedTools', [...backgroundTools(policy).map((t) => `mcp__aic__${t}`), ...web].join(','),
    '--permission-mode', 'dontAsk',
    ...(o.model === null ? [] : ['--model', o.model]),
    ...(o.effort === null ? [] : ['--effort', o.effort]),
  ];
}

const LOGIN = /not logged in|run \/login|invalid api key|authentication[_ ]error|failed to authenticate|oauth token (?:has )?(?:been )?(?:expired|revoked)/i;
const LIMIT = /(?:hit|reached) your .{0,40}limit|(?:usage|session|weekly) limit|limit reached|out of (?:extra )?usage|credit balance is too low/i;

/** Claude Code 가 오류라고 한 글과 종류에서 까닭을 가린다. 가리지 못하면 other 다. */
function causeOf(text: string, kind: string): BackgroundCause {
  if (['authentication_failed', 'oauth_org_not_allowed'].includes(kind) || LOGIN.test(text)) return 'login';
  if (['rate_limit', 'billing_error'].includes(kind) || LIMIT.test(text)) return 'limit';
  return 'other';
}

/** 프로그램의 출력(stream-json)을 끝까지 읽으며 결과만 남긴다. 토론의 글과 도구의 답은 두지 않는다. */
export class RunOutput extends RunResult {
  private result: Record<string, unknown> | null = null;
  /** 마지막 답에 붙은 API 오류의 종류. */
  private kind = '';
  private noTools = false;

  protected read(m: Record<string, unknown>): void {
    if (m.type === 'result') this.result = m;
    else if (m.type === 'assistant') this.kind = typeof m.error === 'string' ? m.error : '';
    else if (m.type === 'system' && m.subtype === 'init' && Array.isArray(m.mcp_servers)) {
      this.noTools = m.mcp_servers.some((s: { name?: unknown; status?: unknown } | null) => s?.name === 'aic' && s.status === 'failed');
    }
  }

  end(code: number | null): BackgroundEnd {
    this.flush();
    // 정상 종료에도 이 칸이 올 수 있다. 요청 내용, 주소와 경로는 화면이나 기록에 남기지 않는다.
    const denied = this.result?.permission_denials;
    if (Array.isArray(denied) && denied.length) {
      const names = new Set(denied.map((d) => d?.tool_name));
      const tools = ['WebSearch', 'WebFetch', 'mcp__aic__list_files', 'mcp__aic__read_file', 'mcp__aic__search_files', 'mcp__aic__save_file', 'mcp__aic__submit_result', 'mcp__aic__apply_operation'].filter((name) => names.has(name));
      return { cause: 'permission', note: tools.join(', ') || 'Claude Code denied a tool request.' };
    }
    if (this.result ? this.result.is_error === true : code !== 0) {
      const list = Array.isArray(this.result?.errors) ? this.result.errors : [];
      const said = this.result ? [this.result.result, list.at(-1), this.result.subtype] : [this.lastError()];
      const text = said.find((x): x is string => typeof x === 'string' && x.trim() !== '') ?? `Claude Code ended with exit code ${code ?? 'unknown'}`;
      return { cause: causeOf(text, this.kind), note: runNote(text) };
    }
    return this.noTools ? { cause: 'other', note: 'Claude Code could not start the AIC tools' } : DONE;
  }
}

/** 감독에게 주는 할 일. */
interface Job {
  start: BackgroundStart;
  program: ProgramCommand;
  /** 방금 본 로그인. */
  pays: BackgroundPays;
  store: string | null;
  /** 도구의 검사를 이미 통과한 열쇠(background-codex.ts). 감독은 실행마다 새 프로세스라 코어가 기억한다. */
  known: string[];
}
type ToHelper = { type: 'aic-background-start'; job: Job } | { type: 'aic-background-stop' };
type FromHelper = { type: 'aic-background-end'; end: BackgroundEnd } | { type: 'aic-background-checked'; key: string };

/** 시작할 때 확인한 폴더가 지금도 그곳인가. 없어졌거나, 그 뒤에 다른 곳으로 이어지는 링크가 되었으면 아니다. */
function sameFolder(folder: string): boolean {
  try {
    return path.relative(folder, fs.realpathSync.native(folder)) === '';
  } catch {
    return false;
  }
}

interface Prepared {
  args: string[];
  env: NodeJS.ProcessEnv;
  output: RunResult;
}

function prepareClaude(l: Layout, start: BackgroundStart, files: string): Prepared {
  const [mcp, settings] = [path.join(files, 'mcp.json'), path.join(files, 'settings.json')];
  const content = runFiles(l);
  fs.writeFileSync(mcp, JSON.stringify(content.mcp), { mode: 0o600 });
  fs.writeFileSync(settings, JSON.stringify(content.settings), { mode: 0o600 });
  const { policy, model, effort } = start;
  return { args: claudeArgs({ policy, mcp, settings, model, effort }), env: claudeEnv(process.env, { AIC_URL: start.url, AIC_KEY: start.ticket }), output: new RunOutput() };
}

/** 프로그램을 한 번 실행하고 끝난 까닭을 답한다. checked 는 도구의 검사를 새로 통과했을 때 부른다. */
async function runProgram(l: Layout, { start, program, pays, store, known }: Job, programs: Programs, checked: (key: string) => void): Promise<BackgroundEnd> {
  const { app } = BACKGROUND_AIS[start.engine];
  // 허락한 폴더는 AIC 도구에서만 읽는다. AI 프로그램은 항상 빈 폴더에서 켠다.
  if (start.policy?.files && (!start.folder || !sameFolder(start.folder))) return { cause: 'permission', note: 'The approved folder no longer exists or leads to another place.' };
  const files = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-background-run-'));
  const empty = emptyFolder();
  const cwd = empty.dir;
  let end: BackgroundEnd;
  try {
    const ready: Prepared =
      start.engine === 'codex'
        ? {
            // 준비하는 동안에는 주소와 표를 주지 않는다
            args: await prepareCodex(programs, { program, policy: start.policy, model: start.model, effort: start.effort, pays, store, bridge: bridge(l), folder: cwd, files, env: codexEnv(process.env), known, checked }),
            env: codexEnv(process.env, { AIC_URL: start.url, AIC_KEY: start.ticket }),
            output: new CodexOutput(),
          }
        : prepareClaude(l, start, files);
    const { code, error } = await programs.run(program, { args: ready.args, cwd, env: ready.env, input: start.prompt, output: ready.output });
    end = error === null ? ready.output.end(code) : { cause: error === 'ENOENT' ? 'missing' : 'other', note: runNote(`${app} could not be started (${error})`) };
  } catch (e) {
    end = { cause: e instanceof BackgroundPermissionError ? 'permission' : 'other', note: runNote((e as Error).message) };
  }
  // 멈추라고 해서 끝난 것은 실패가 아니다
  if (programs.stopped) end = programs.stuck ? { cause: 'other', note: `${app} did not stop in time` } : DONE;
  removeFolder(files);
  empty.remove();
  return { ...end, note: end.note.replaceAll(start.ticket, '') };
}

/** aic background-run. 코어가 ipc 로 준 실행 하나를 맡고, 끝을 알리고 끝난다. */
export function superviseRun(l: Layout): Promise<void> {
  if (!process.send) return Promise.reject(new Error('aic background-run is started by AIC itself'));
  return new Promise(() => {
    let running = false;
    const programs = new Programs();
    const stop = () => {
      programs.stop();
      if (!running) process.exit();
    };
    const finish = (end: BackgroundEnd) => {
      if (!process.connected) process.exit();
      process.send!({ type: 'aic-background-end', end } satisfies FromHelper, () => process.exit());
    };
    process.on('message', (m: ToHelper) => {
      if (m.type === 'aic-background-stop') return stop();
      if (m.type !== 'aic-background-start' || running) return;
      running = true;
      void runProgram(l, m.job, programs, (key) => {
        if (process.connected) process.send!({ type: 'aic-background-checked', key } satisfies FromHelper);
      }).then(finish, () => finish({ cause: 'other', note: 'The run could not be prepared' }));
    });
    process.on('disconnect', stop);
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, stop);
    if (!process.connected) stop();
  });
}

interface Running {
  start: BackgroundStart;
  onEnd: (e: BackgroundEnd) => void;
  child: ChildProcess | null;
  end: BackgroundEnd | null;
  over: boolean;
  gone: Promise<void>;
  leave: () => void;
}

/** 한 번 찾아보고 로그인을 확인한 것. */
interface Checked {
  at: number;
  program: ProgramCommand | null;
  status: BackgroundStatus;
  /** Codex 의 로그인을 두는 곳(background-codex.ts). */
  store: string | null;
}

/** 코어에 주는 실행기. stopAll 뒤에는 쓰지 않으므로 코어를 다시 켤 때마다 새로 만든다. env 와 now 는 시험이 바꿔 넣는다. */
export function backgroundRunner(o: { layout: Layout; env?: NodeJS.ProcessEnv; now?: () => number }): BackgroundRunner {
  const env = o.env ?? process.env;
  const now = o.now ?? Date.now;
  const runs = new Map<string, Running>();
  /** 프로그램마다 따로 기억한다. 한쪽이 느려도 다른 쪽을 켜는 일이 기다리지 않는다. */
  const last: Partial<Record<BackgroundEngine, Checked>> = {};
  const looking: Partial<Record<BackgroundEngine, Promise<Checked>>> = {};
  /** 도구의 검사를 통과한 열쇠. 좋은 결과만 있다. */
  const passed = new Set<string>();
  let closing: Promise<void> | null = null;

  const look = async (engine: BackgroundEngine): Promise<Checked> => {
    const program = engine === 'claude' ? resolveClaude(env) : findCodex(env);
    const head = { engine, ...BACKGROUND_AIS[engine], models: engine === 'claude' ? CLAUDE_MODELS : [] };
    const missing: BackgroundStatus = { ...head, ready: false, why: 'missing', pays: 'unknown', account: null };
    if (!program) return { at: now(), program, status: missing, store: null };
    const empty = emptyFolder();
    try {
      if (engine === 'codex') {
        const found = await lookCodex(program, { cwd: empty.dir, env, limit: STATUS_TIMEOUT_MS });
        if (!found) return { at: now(), program, status: missing, store: null };
        const { store, ...login } = found;
        return { at: now(), program, status: { ...head, ...login }, store };
      }
      const status = await new Promise<BackgroundStatus>((resolve) => {
        const child = execFile(program.command, [...program.args, 'auth', 'status'], { cwd: empty.dir, env: claudeEnv(env), timeout: STATUS_TIMEOUT_MS, windowsHide: true }, (e, stdout) =>
          resolve((e as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? missing : { ...head, ...readAuth(stdout) }),
        );
        child.stdin?.on('error', () => undefined).end();
      });
      return { at: now(), program, status, store: null };
    } catch {
      // 한쪽을 켜지 못해도 다른 쪽은 쓸 수 있어야 한다
      return { at: now(), program, status: { ...missing, why: 'unchecked' }, store: null };
    } finally {
      empty.remove();
    }
  };
  const check = async (engine: BackgroundEngine, fresh: boolean): Promise<Checked> => {
    const old = last[engine];
    if (!fresh && old && now() - old.at < STATUS_MS) return old;
    return (last[engine] = await (looking[engine] ??= look(engine).finally(() => delete looking[engine])));
  };

  const finish = (run: Running, end: BackgroundEnd) => {
    if (run.over) return;
    run.over = true;
    runs.delete(run.start.id);
    run.leave();
    if (!closing) run.onEnd(end);
  };

  const launch = async (run: Running) => {
    // 실행마다 로그인을 다시 본다. 토론을 시작한 뒤 계정이 바뀌었으면 다른 사람의 사용량을 쓰게 된다
    const { engine } = run.start;
    const { app } = BACKGROUND_AIS[engine];
    const { program, status, store } = await check(engine, true);
    if (run.over) return;
    if (!program || status.why === 'missing') return finish(run, { cause: 'missing', note: `The ${engine} program was not found` });
    if (status.why === 'signed_out') return finish(run, { cause: 'login', note: `${app} is not signed in` });
    if (!status.ready) return finish(run, { cause: 'other', note: `Could not check whether ${app} is signed in` });
    if (status.account !== run.start.account || (run.start.pays !== undefined && status.pays !== run.start.pays)) return finish(run, { cause: 'account', note: `The account of ${app} changed after the discussion started` });
    if (run.start.model && !status.models.some((m) => m.id === run.start.model && (!run.start.effort || m.efforts.includes(run.start.effort)))) {
      return finish(run, { cause: 'permission', note: 'The approved model or effort is no longer available.' });
    }
    // detached 로 켠다. Windows 는 코어가 죽으면 그냥 켠 자식을 함께 끄고, 그러면 감독이 AI 를 끄고 임시 폴더를 지우지 못한다
    const child = spawn(process.execPath, [...o.layout.nodeArgs, 'background-run'], { env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true, detached: true });
    run.child = child;
    child.on('message', (m: FromHelper) => {
      if (m.type === 'aic-background-end') run.end = m.end;
      else if (m.type === 'aic-background-checked') passed.add(m.key);
    });
    child.on('error', (e: NodeJS.ErrnoException) => {
      if (child.pid === undefined) finish(run, { cause: 'other', note: runNote(`The background process of AIC could not be started (${e.code ?? 'unknown'})`) });
    });
    // 끝을 알리지 않고 끝났으면 오류로 죽었는지 밖에서 꺼졌는지 가릴 수 있게 오류의 줄을 싣는다. 없으면 꺼진 것이다. 남은 글은 close 때 모두 와 있다
    let errors = '';
    child.stderr?.on('error', () => undefined).on('data', (c: Buffer) => (errors = (errors + c.toString('utf8')).slice(-ERRORS_KEPT)));
    child.on('exit', () => run.end && finish(run, run.end));
    child.on('close', (code) => {
      const lines = errors.split(/[\r\n]+/).filter((x) => x.trim() !== '');
      const said = (lines.find((x) => /^\w*Error\b/.test(x)) ?? lines.at(-1))?.replaceAll(run.start.ticket, '');
      finish(run, run.end ?? { cause: 'other', note: runNote(`The background process of AIC ended unexpectedly (exit code ${code ?? 'unknown'}${said ? `, ${said}` : ''})`) });
    });
    // 모델을 고르지 않은 Codex 에는 화면에 기본값이라고 보인 모델을 준다. 프로그램이 정하게 두면 도구를 검사한 모델과 실제로 쓰는 모델이 로그인에 따라 다를 수 있다
    const model = run.start.model ?? status.models.find((m) => m.isDefault)?.id ?? null;
    child.send({ type: 'aic-background-start', job: { start: { ...run.start, model }, program, pays: status.pays, store, known: [...passed] } } satisfies ToHelper, () => undefined);
  };

  const stop = (run: Running) => {
    const { child } = run;
    // 아직 로그인을 보는 중이다. 켜지 않는다
    if (!child) return finish(run, DONE);
    run.end ??= DONE;
    if (child.connected) child.send({ type: 'aic-background-stop' } satisfies ToHelper, () => undefined);
    setTimeout(() => {
      if (!run.over) killTree(child);
    }, HELPER_MS).unref();
  };

  return {
    status: async (engine, fresh = false) => (await check(engine, fresh)).status,
    start: (start, onEnd) => {
      if (closing) return;
      let leave!: () => void;
      const gone = new Promise<void>((r) => (leave = r));
      const run: Running = { start, onEnd, child: null, end: null, over: false, gone, leave };
      runs.set(start.id, run);
      launch(run).catch(() => finish(run, { cause: 'other', note: 'The background process of AIC could not be started' }));
    },
    stop: (id) => {
      const run = runs.get(id);
      if (run) stop(run);
    },
    stopAll: () =>
      (closing ??= (async () => {
        const all = [...runs.values()];
        // closing 이 정해진 뒤에 끈다. 그래야 이 끝을 코어가 실패로 보지 않는다
        await null;
        for (const run of all) stop(run);
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([Promise.all(all.map((r) => r.gone)), new Promise<void>((r) => (timer = setTimeout(r, RUN_CLOSE_MS)))]);
        clearTimeout(timer);
      })()),
  };
}
