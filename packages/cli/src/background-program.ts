// 토론의 백그라운드 참가자의 AI 프로그램을 켜고 끄고 읽는 데 함께 쓰는 것. 프로그램마다 다른 것은 background-ai.ts(Claude Code 와 감독)와 background-codex.ts 에 있다.
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { BackgroundEnd } from '../../core/src/turns/background.ts';

/** 끄라고 한 프로그램이 끝나기를 감독이 기다리는 시간. */
const KILL_MS = 5_000;
/** 프로그램이 끝난 뒤 남은 출력을 기다리는 시간. 그 아래의 프로세스가 관을 쥐고 있어도 이만큼만 기다린다. */
const DRAIN_MS = 2_000;
/** 입력을 닫은 프로그램이 스스로 끝나기를 기다리는 시간. 실제 codex app-server 는 0.1초 안에 끝난다. */
const LEAVE_MS = 5_000;
/** 출력의 한 줄에서 읽는 크기. 넘는 줄은 버린다. */
const LINE_MAX = 4 * 1024 * 1024;
const ERROR_TAIL = 8 * 1024;

/** 셸 없이 프로그램을 부르는 방법. args 는 늘 앞에 붙인다. */
export interface ProgramCommand {
  command: string;
  args: string[];
}

/**
 * AI 프로그램에 주는 환경. 다른 계정이나 API 키, 다른 대화의 편지함, AIC 의 접속 구분자가 넘어가지 않게 뺀다. home 은 되돌리는 하나로, 그 프로그램의 로그인이 있는 폴더의 이름이다.
 * 로그인을 확인할 때와 실행할 때가 같아야 화면에 보인 계정과 실제로 쓰는 계정이 같다.
 */
export function programEnv(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    const upper = name.toUpperCase();
    if (upper === home) out[home] = value;
    else if (upper !== 'AI_AGENT' && !/^(ANTHROPIC|CLAUDE|OPENAI|CODEX|AIC_)/.test(upper)) out[name] = value;
  }
  return out;
}

/** 줄마다 JSON 하나인 출력을 끝까지 읽는다. 무엇을 남기는지는 read 가 정한다. */
export abstract class JsonOutput {
  private pending: Buffer[] = [];
  private bytes = 0;
  private errors = '';

  protected abstract read(m: Record<string, unknown>): void;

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

  /** 줄바꿈 없이 끝난 마지막 줄까지 읽는다. */
  protected flush(): void {
    if (this.bytes > 0) this.line();
  }

  protected lastError(): string | undefined {
    return this.errors.trim().split(/[\r\n]+/).at(-1);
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
    let m: unknown;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (m && typeof m === 'object') this.read(m as Record<string, unknown>);
  }
}

/** 실행 하나의 출력. code 는 종료 코드이고 신호로 끝났으면 null 이다. */
export abstract class RunResult extends JsonOutput {
  abstract end(code: number | null): BackgroundEnd;
}

/** 프로세스와 그 아래를 모두 끈다. Windows 밖에서는 detached 로 켠 것이라 그 번호가 프로세스 그룹의 번호다. */
export function killTree(child: ChildProcess): void {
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

/**
 * 입력을 닫아 스스로 끝나게 하고, 끝나지 않을 때만 끈다. 곧 끝날 것에 바로 killTree 를 부르면 안 된다. Windows 의 taskkill 은 PC 가 바쁘면 몇 초 뒤에 돌고, 그사이 끝난 프로세스의 번호를 다른
 * 프로세스가 받았으면 그것을 끈다(2026-12-28 확인: 113번 가운데 108번이 대상이 끝난 뒤에 돌았다). 그 밖에서는 바로 신호를 보내므로 기다리지 않는다.
 */
export function leaveOrKill(child: ChildProcess, o: { wait?: number; kill?: (child: ChildProcess) => void; platform?: NodeJS.Platform } = {}): void {
  const { wait = LEAVE_MS, kill = killTree, platform = process.platform } = o;
  child.stdin?.end();
  if (platform !== 'win32') return kill(child);
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const timer = setTimeout(() => kill(child), wait);
  child.once('exit', () => clearTimeout(timer));
}

export interface ProgramEnd {
  /** 신호로 끝났으면 null 이다. */
  code: number | null;
  /** 켜지 못했을 때의 오류 코드. */
  error: string | null;
  /** 정한 시간이 지나 껐는가. */
  late: boolean;
}

/** 감독이 차례로 켜는 프로그램들. stop 은 지금 도는 것을 그 아래까지 끄고 다음 것을 켜지 않게 한다. */
export class Programs {
  stopped = false;
  /** 끄라고 했지만 끝나지 않았다. */
  stuck = false;
  private kill: (() => void) | null = null;

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.kill?.();
  }

  run(program: ProgramCommand, o: { args: string[]; cwd: string; env: NodeJS.ProcessEnv; input: string; output: { push(c: Buffer): void; pushError(c: Buffer): void }; limit?: number }): Promise<ProgramEnd> {
    if (this.stopped) return Promise.resolve({ code: null, error: null, late: false });
    let late = false;
    let timer: NodeJS.Timeout | undefined;
    return new Promise<ProgramEnd>((resolve) => {
      const child = spawn(program.command, [...program.args, ...o.args], { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
      child.on('error', (e: NodeJS.ErrnoException) => {
        if (child.pid === undefined) resolve({ code: null, error: e.code ?? 'unknown', late });
      });
      // 프로그램이 먼저 끝나면 관이 끊긴다. 까닭은 끝난 뒤에 본다
      for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe.on('error', () => undefined);
      child.stdout.on('data', (chunk: Buffer) => o.output.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => o.output.pushError(chunk));
      child.stdin.end(o.input);
      const over = (code: number | null) => {
        killTree(child);
        resolve({ code, error: null, late });
      };
      child.on('exit', (code) => setTimeout(() => over(code), DRAIN_MS));
      child.on('close', over);
      this.kill = () => {
        killTree(child);
        setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) this.stuck = true;
          resolve({ code: null, error: null, late });
        }, KILL_MS);
      };
      if (o.limit !== undefined) {
        timer = setTimeout(() => {
          late = true;
          this.kill?.();
        }, o.limit);
      }
    }).finally(() => {
      clearTimeout(timer);
      this.kill = null;
    });
  }
}
