// 토론의 백그라운드 참가자의 차례마다 이 컴퓨터의 Claude Code 를 창 없이 한 번 실행한다(packages/core/src/turns/background.ts 의 BackgroundRunner).
// 코어는 AI 프로그램을 바로 켜지 않고 감독 프로세스(aic background-run)를 켠다. 감독이 프로그램을 켜고, 코어와 끊기거나 멈추라는 말을 받으면 그 아래의
// 프로세스까지 모두 끈다. 그래서 코어가 갑자기 죽어도 AI 가 남지 않는다. 할 일은 ipc 로 준다.
// 표(ticket)는 프로그램의 환경으로만 준다. 명령줄, 파일, 기록, 오류의 글에 넣지 않는다.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { secretGlobs } from '../../core/src/files/secret-names.ts';
import { BACKGROUND_APP, RUN_CLOSE_MS, runNote, type BackgroundCause, type BackgroundEnd, type BackgroundRunner, type BackgroundStart, type BackgroundStatus } from '../../core/src/turns/background.ts';
import { RUN_TOOLS } from '../../core/src/turns/background-text.ts';
import type { Layout } from './paths.ts';

/** 로그인을 확인한 것을 기억하는 시간. */
const STATUS_MS = 60_000;
const STATUS_TIMEOUT_MS = 15_000;
/** 끄라고 한 프로그램이 끝나기를 감독이 기다리는 시간. */
const KILL_MS = 5_000;
/** 멈추라고 한 감독이 이만큼 지나도 끝나지 않으면 감독째 끈다. */
const HELPER_MS = 8_000;
/** 프로그램이 끝난 뒤 남은 출력을 기다리는 시간. 그 아래의 프로세스가 관을 쥐고 있어도 이만큼만 기다린다. */
const DRAIN_MS = 2_000;
/** 출력의 한 줄에서 읽는 크기. 넘는 줄은 버린다. */
const LINE_MAX = 4 * 1024 * 1024;
const ERROR_TAIL = 8 * 1024;
const MAX_TURNS = 60;

const DONE: BackgroundEnd = { cause: null, note: '' };

export interface ClaudeCommand {
  command: string;
  args: string[];
}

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
): ClaudeCommand | null {
  const windows = platform === 'win32';
  const p = windows ? path.win32 : path.posix;
  const node = o.node ?? process.execPath;
  const home = o.home ?? os.homedir();
  const exists = o.exists ?? runnable;
  const value = (name: string) => env[Object.keys(env).find((k) => (windows ? k.toUpperCase() : k) === name) ?? name];
  /** npm 이 둔 claude.cmd 의 옆에서 그것이 부르는 파일을 찾는다. 요즘 것은 실행 파일이고 옛 것은 cli.js 다. */
  const byNpm = (dir: string): ClaudeCommand | null => {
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

/**
 * Claude Code 에 주는 환경. 다른 계정이나 API 키, 다른 대화의 편지함, AIC 의 접속 구분자가 넘어가지 않게 뺀다. 로그인을 확인할 때와 실행할 때가 같아야 화면에 보인 계정과
 * 실제로 쓰는 계정이 같다.
 */
export function claudeEnv(env: NodeJS.ProcessEnv, more: Record<string, string> = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    const upper = name.toUpperCase();
    if (upper === 'CLAUDE_CONFIG_DIR') out.CLAUDE_CONFIG_DIR = value;
    else if (upper !== 'AI_AGENT' && !/^(ANTHROPIC|CLAUDE|OPENAI|CODEX|AIC_)/.test(upper)) out[name] = value;
  }
  return { ...out, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ...more };
}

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

/** 읽을 폴더가 없을 때 프로그램을 켜는 빈 폴더. 늘 같은 것을 쓰고, 비어 있지 않거나 내 것이 아니면 새로 만들어 쓰고 지운다. */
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

/** 실행마다 새로 쓰는 두 파일. 주소와 표는 값이 아니라 환경 변수의 이름으로 적는다. */
export function runFiles(l: Layout): { mcp: unknown; settings: unknown } {
  return {
    mcp: { mcpServers: { aic: { type: 'stdio', command: process.execPath, args: [...l.nodeArgs, 'bridge', '--run'], env: { AIC_URL: '${AIC_URL}', AIC_KEY: '${AIC_KEY}' } } } },
    // auth.json 은 Codex 의 로그인이다. 다른 뜻으로도 흔한 이름이라 작업에 넣는 것까지 막는 목록에는 두지 않는다
    settings: { permissions: { deny: [...secretGlobs(), 'auth.json'].map((g) => `Read(**/${g})`) } },
  };
}

export function claudeArgs(o: { folder: string | null; mcp: string; settings: string }): string[] {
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
    '--tools', o.folder ? 'Read,Grep,Glob' : '',
    '--allowedTools', RUN_TOOLS.map((t) => `mcp__aic__${t}`).join(','),
    '--permission-mode', 'dontAsk',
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
export class RunOutput {
  private pending: Buffer[] = [];
  private bytes = 0;
  private result: Record<string, unknown> | null = null;
  /** 마지막 답에 붙은 API 오류의 종류. */
  private kind = '';
  private noTools = false;
  private errors = '';

  push(chunk: Buffer): void {
    let from = 0;
    for (let at = chunk.indexOf(0x0a); at >= 0; at = chunk.indexOf(0x0a, from)) {
      this.keep(chunk.subarray(from, at));
      this.line();
      from = at + 1;
    }
    this.keep(chunk.subarray(from));
  }

  pushError(chunk: Buffer): void {
    this.errors = (this.errors + chunk.toString('utf8')).slice(-ERROR_TAIL);
  }

  private keep(part: Buffer): void {
    this.bytes += part.length;
    if (this.bytes > LINE_MAX) this.pending = [];
    else if (part.length > 0) this.pending.push(part);
  }

  private line(): void {
    const text = this.bytes > LINE_MAX ? '' : Buffer.concat(this.pending).toString('utf8');
    this.pending = [];
    this.bytes = 0;
    let m: Record<string, unknown> | null;
    try {
      m = JSON.parse(text) as Record<string, unknown> | null;
    } catch {
      return;
    }
    if (m?.type === 'result') this.result = m;
    else if (m?.type === 'assistant') this.kind = typeof m.error === 'string' ? m.error : '';
    else if (m?.type === 'system' && m.subtype === 'init' && Array.isArray(m.mcp_servers)) {
      this.noTools = m.mcp_servers.some((s: { name?: unknown; status?: unknown } | null) => s?.name === 'aic' && s.status === 'failed');
    }
  }

  /** 프로그램이 끝난 뒤의 결과. code 는 종료 코드이고 신호로 끝났으면 null 이다. */
  end(code: number | null): BackgroundEnd {
    if (this.bytes > 0) this.line();
    if (this.result ? this.result.is_error === true : code !== 0) {
      const list = Array.isArray(this.result?.errors) ? this.result.errors : [];
      const said = this.result ? [this.result.result, list.at(-1), this.result.subtype] : [this.errors.trim().split(/[\r\n]+/).at(-1)];
      const text = said.find((x): x is string => typeof x === 'string' && x.trim() !== '') ?? `Claude Code ended with exit code ${code ?? 'unknown'}`;
      return { cause: causeOf(text, this.kind), note: runNote(text) };
    }
    return this.noTools ? { cause: 'other', note: 'Claude Code could not start the AIC tools' } : DONE;
  }
}

/** 프로세스와 그 아래를 모두 끈다. Windows 밖에서는 detached 로 켠 것이라 그 번호가 프로세스 그룹의 번호다. */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    if (child.exitCode !== null) return;
    const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // 이미 모두 끝났다
  }
}

/** 감독에게 주는 할 일. */
interface Job {
  start: BackgroundStart;
  claude: ClaudeCommand;
}
type ToHelper = { type: 'aic-background-start'; job: Job } | { type: 'aic-background-stop' };

/** 시작할 때 확인한 폴더가 지금도 그곳인가. 없어졌거나, 그 뒤에 다른 곳으로 이어지는 링크가 되었으면 아니다. */
function sameFolder(folder: string): boolean {
  try {
    return path.relative(folder, fs.realpathSync.native(folder)) === '';
  } catch {
    return false;
  }
}

/** 프로그램을 한 번 실행하고 끝난 까닭을 답한다. stop 이 부르는 함수를 cancel 로 받는다. */
async function runClaude(l: Layout, { start, claude }: Job, cancel: (stop: () => void) => void): Promise<BackgroundEnd> {
  if (start.folder !== null && !sameFolder(start.folder)) return { cause: 'other', note: 'The folder for the background members no longer exists, or it leads to another place now' };
  const files = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-background-run-'));
  const empty = start.folder === null ? emptyFolder() : null;
  return new Promise<BackgroundEnd>((resolve) => {
    const [mcp, settings] = [path.join(files, 'mcp.json'), path.join(files, 'settings.json')];
    const content = runFiles(l);
    fs.writeFileSync(mcp, JSON.stringify(content.mcp), { mode: 0o600 });
    fs.writeFileSync(settings, JSON.stringify(content.settings), { mode: 0o600 });
    const child = spawn(claude.command, [...claude.args, ...claudeArgs({ folder: start.folder, mcp, settings })], {
      cwd: start.folder ?? empty!.dir,
      env: claudeEnv(process.env, { AIC_URL: start.url, AIC_KEY: start.ticket }),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    const output = new RunOutput();
    let stopped = false;
    child.on('error', (e: NodeJS.ErrnoException) => {
      if (child.pid === undefined) resolve({ cause: e.code === 'ENOENT' ? 'missing' : 'other', note: runNote(`Claude Code could not be started (${e.code ?? 'unknown'})`) });
    });
    // 프로그램이 먼저 끝나면 관이 끊긴다. 까닭은 끝난 뒤에 본다
    for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe.on('error', () => undefined);
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => output.pushError(chunk));
    child.stdin.end(start.prompt);
    const over = (code: number | null) => {
      killTree(child);
      resolve(stopped ? DONE : output.end(code));
    };
    child.on('exit', (code) => setTimeout(() => over(code), DRAIN_MS));
    child.on('close', over);
    cancel(() => {
      if (stopped) return;
      stopped = true;
      killTree(child);
      setTimeout(() => resolve({ cause: 'other', note: 'Claude Code did not stop in time' }), KILL_MS);
    });
  })
    .catch((e: Error): BackgroundEnd => ({ cause: 'other', note: runNote(e.message) }))
    .then((end) => {
      removeFolder(files);
      empty?.remove();
      return { ...end, note: end.note.replaceAll(start.ticket, '') };
    });
}

/** aic background-run. 코어가 ipc 로 준 실행 하나를 맡고, 끝을 알리고 끝난다. */
export function superviseRun(l: Layout): Promise<void> {
  if (!process.send) return Promise.reject(new Error('aic background-run is started by AIC itself'));
  return new Promise(() => {
    let running = false;
    let stopping = false;
    let cancel: () => void = () => undefined;
    const stop = () => {
      stopping = true;
      if (running) cancel();
      else process.exit();
    };
    const finish = (end: BackgroundEnd) => {
      if (!process.connected) process.exit();
      process.send!({ type: 'aic-background-end', end }, () => process.exit());
    };
    process.on('message', (m: ToHelper) => {
      if (m.type === 'aic-background-stop') return stop();
      if (m.type !== 'aic-background-start' || running) return;
      running = true;
      void runClaude(l, m.job, (f) => {
        cancel = f;
        if (stopping) f();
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
  claude: ClaudeCommand | null;
  status: BackgroundStatus;
}

/** 코어에 주는 실행기. stopAll 뒤에는 쓰지 않으므로 코어를 다시 켤 때마다 새로 만든다. env 와 now 는 시험이 바꿔 넣는다. */
export function backgroundRunner(o: { layout: Layout; env?: NodeJS.ProcessEnv; now?: () => number }): BackgroundRunner {
  const env = o.env ?? process.env;
  const now = o.now ?? Date.now;
  const runs = new Map<string, Running>();
  let last: Checked | null = null;
  let looking: Promise<Checked> | null = null;
  let closing: Promise<void> | null = null;

  const look = async (): Promise<Checked> => {
    const claude = resolveClaude(env);
    const head = { engine: 'claude', app: BACKGROUND_APP } as const;
    const missing: BackgroundStatus = { ...head, ready: false, why: 'missing', pays: 'unknown', account: null };
    if (!claude) return { at: now(), claude, status: missing };
    const empty = emptyFolder();
    try {
      const status = await new Promise<BackgroundStatus>((resolve) => {
        const child = execFile(claude.command, [...claude.args, 'auth', 'status'], { cwd: empty.dir, env: claudeEnv(env), timeout: STATUS_TIMEOUT_MS, windowsHide: true }, (e, stdout) =>
          resolve((e as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? missing : { ...head, ...readAuth(stdout) }),
        );
        child.stdin?.on('error', () => undefined).end();
      });
      return { at: now(), claude, status };
    } finally {
      empty.remove();
    }
  };
  const check = async (fresh: boolean): Promise<Checked> => {
    if (!fresh && last && now() - last.at < STATUS_MS) return last;
    looking ??= look().finally(() => (looking = null));
    return (last = await looking);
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
    const { claude, status } = await check(true);
    if (run.over) return;
    if (!claude || status.why === 'missing') return finish(run, { cause: 'missing', note: 'The claude program was not found' });
    if (status.why === 'signed_out') return finish(run, { cause: 'login', note: 'Claude Code is not signed in' });
    if (!status.ready) return finish(run, { cause: 'other', note: 'Could not check whether Claude Code is signed in' });
    if (status.account !== run.start.account) return finish(run, { cause: 'account', note: 'The account of Claude Code changed after the discussion started' });
    // detached 로 켠다. Windows 는 코어가 죽으면 그냥 켠 자식을 함께 끄고, 그러면 감독이 AI 를 끄고 임시 폴더를 지우지 못한다
    const child = spawn(process.execPath, [...o.layout.nodeArgs, 'background-run'], { env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true, detached: true });
    run.child = child;
    child.on('message', (m: { type?: string; end?: BackgroundEnd }) => {
      if (m?.type === 'aic-background-end' && m.end) run.end = m.end;
    });
    child.on('error', (e: NodeJS.ErrnoException) => {
      if (child.pid === undefined) finish(run, { cause: 'other', note: runNote(`The background process of AIC could not be started (${e.code ?? 'unknown'})`) });
    });
    child.on('exit', (code) => finish(run, run.end ?? { cause: 'other', note: `The background process of AIC ended unexpectedly (exit code ${code ?? 'unknown'})` }));
    child.send({ type: 'aic-background-start', job: { start: run.start, claude } } satisfies ToHelper, () => undefined);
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
    status: async (fresh = false) => [(await check(fresh)).status],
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
