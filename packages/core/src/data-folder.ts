// 데이터 폴더를 쓸 수 있는지와 비밀 파일의 권한(2026-12-08, 다른 PC 의 Windows 에서 rawdev). Codex 의 Windows 샌드박스 안에서 aic start 를 돌리자
// 코어가 `EPERM: operation not permitted, chmod '...\.aic\secrets.json'` 으로 켜지지 않았다. Codex 의 샌드박스는 명령을 따로 만든 이 컴퓨터의 계정
// (CodexSandboxOffline, CodexSandboxOnline, 그룹 CodexSandboxUsers)으로 돌리고, 그 계정은 사람의 사용자 폴더를 읽기만 한다. 그래서
// 1. Windows 에서는 비밀 파일에 chmod 를 하지 않는다. Windows 의 fs.chmod 는 읽기 전용 표시만 바꾸고 누가 읽는지는 막지 않는다. 그 밖에서도 chmod 가
//    실패하면 경고 한 줄만 남기고 켜기와 쓰기를 멈추지 않는다. 파일을 만들 때의 mode 0o600 은 그대로다.
// 2. 코어가 저장소를 열기 전에 이 프로세스가 데이터 폴더에 작은 파일을 만들고 지울 수 있는지 본다. 못 하면 뒤의 EPERM, EACCES 대신 무엇을 하면
//    되는지 적은 글 하나로 멈춘다. Codex 의 샌드박스로 보이면 그 글이 샌드박스 밖에서 켜는 방법을 적는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface OwnerOnlyOptions {
  /** 빼면 이 프로세스의 것이다. 시험이 바꿔 넣는다. */
  platform?: NodeJS.Platform;
  /** 빼면 fs.chmodSync 다. 시험이 던지는 것을 넣는다. */
  chmod?: (file: string, mode: number) => void;
  /** 실패를 알리는 곳. 빼면 표준 오류다. */
  warn?: (line: string) => void;
}

/** 경고를 이미 남긴 파일. 인증 정보 파일은 OAuth 토큰을 적을 때마다 다시 쓰므로 파일마다 한 번만 남긴다. */
const warned = new Set<string>();

/**
 * 파일을 소유자만 읽고 쓰게 한다(0o600). Windows 에서는 아무것도 하지 않는다(이 파일의 첫 주석 1번). 실패해도 던지지 않고 그 파일에 대해 한 번만
 * 경고한다.
 */
export function ownerOnly(file: string, o: OwnerOnlyOptions = {}): void {
  if ((o.platform ?? process.platform) === 'win32') return;
  try {
    (o.chmod ?? fs.chmodSync)(file, 0o600);
  } catch (e) {
    const key = path.resolve(file);
    if (warned.has(key)) return;
    warned.add(key);
    (o.warn ?? ((line: string) => console.error(line)))(`Warning: could not limit ${file} to its owner (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}). AIC goes on.`);
  }
}

/** 시험이 같은 파일로 경고를 다시 보게 한다. */
export function forgetOwnerOnlyWarnings(): void {
  warned.clear();
}

export interface CodexProbe {
  env?: NodeJS.ProcessEnv;
  /** 이 프로세스의 계정 이름. 빼면 os.userInfo().username 이다. 시험이 바꿔 넣는다. */
  username?: string;
}

/** 계정 이름이 Codex 의 Windows 샌드박스 계정(CodexSandboxOffline, CodexSandboxOnline)인가. 대소문자를 가리지 않는다. */
const SANDBOX_ACCOUNT = /^codexsandbox/i;

/**
 * 이 프로세스가 Codex 의 Windows 샌드박스 계정으로 도는가. 그렇다면 그 계정 이름, 아니면 null 이다. os.userInfo() 의 계정 이름과 USERPROFILE 의
 * 마지막 이름을 본다. os.userInfo() 는 계정 정보를 읽지 못하면 던지므로 그때는 USERPROFILE 만 본다.
 */
export function codexSandboxAccount(o: CodexProbe = {}): string | null {
  const env = o.env ?? process.env;
  let username = o.username;
  if (username === undefined) {
    try {
      username = os.userInfo().username;
    } catch {
      username = '';
    }
  }
  if (SANDBOX_ACCOUNT.test(username)) return username;
  const profile = env.USERPROFILE ? path.win32.basename(env.USERPROFILE) : '';
  return SANDBOX_ACCOUNT.test(profile) ? profile : null;
}

/** Codex 의 셸에서 도는가. Codex 는 셸에 대화 번호 CODEX_THREAD_ID 를 둔다. 빈 값은 없는 것으로 본다. */
export function codexThreadId(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.CODEX_THREAD_ID?.trim();
  return v ? v : null;
}

/** Codex 밖에서 사람이 명령을 돌리는 곳. Windows 는 시작 메뉴에서 연 PowerShell 이다. */
export function outsideCodex(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'in PowerShell from the Start menu' : 'in a terminal outside Codex';
}

/** 샌드박스를 돌아가는 방법으로 쓰지 말라는 한 문장(rawdev 2026-12-08, 다른 AI 의 리뷰를 코어 세션이 받아들임). */
export const NO_SANDBOX_WORKAROUND =
  "Do not work around the sandbox by copying files into another user's folder or by pointing USERPROFILE, HOME or CODEX_HOME at the person's folder.";

/**
 * Codex 의 셸(샌드박스일 수 있다)에서 aic watch 가 Codex 의 공유 서버나 코어에 닿지 못했을 때 AI 가 차례로 할 일(rawdev 2026-12-08). Codex 가 실패만
 * 전하고 멈춘 일이 있었다. 먼저 start_work 의 codex_thread 이고(코어가 사람의 계정으로 watcher 를 켠다), 코어에 닿지 못하면 사람에게 aic open 을,
 * watcher 가 실패했다고 하면 점검 명령을 샌드박스 밖에서 돌리게 한다. thread 가 없으면 CODEX_THREAD_ID 를 가리킨다.
 */
export function codexShellNextSteps(thread: string | null, platform: NodeJS.Platform = process.platform): string {
  const where = outsideCodex(platform);
  return [
    `Do not run aic watch yourself in this chat. First call start_work of the aic MCP server with codex_thread set to the value of CODEX_THREAD_ID${thread ? ` (${thread})` : ''}; the core runs as the person's account and starts the watcher.`,
    `If start_work cannot reach the core, ask the person to run aic open ${where}, then call start_work again.`,
    `If start_work says the watcher failed, ask the person to run aic watch --check-codex --thread ${thread ?? '<CODEX_THREAD_ID>'} ${where}, or run it yourself outside the sandbox through Codex's approval (the person approves it), so that it runs as the person's account.`,
    NO_SANDBOX_WORKAROUND,
  ].join(' ');
}

export interface WritableProbe extends CodexProbe {
  platform?: NodeJS.Platform;
  /** 표시 파일의 이름에 붙이는 번호. 빼면 이 프로세스의 번호다. */
  pid?: number;
  /** 폴더를 만드는 방법. 빼면 fs.mkdirSync(recursive) 다. 시험이 던지는 것을 넣어 읽기만 되는 폴더를 흉내 낸다. */
  mkdir?: (dir: string) => void;
  /** 표시 파일을 쓰는 방법. 빼면 빈 파일을 쓴다. */
  write?: (file: string) => void;
  /** 표시 파일을 지우는 방법. 빼면 fs.rmSync 다. */
  remove?: (file: string) => void;
}

/** 데이터 폴더에 쓰지 못해 코어를 켜지 않았다. message 가 사람과 AI 에게 그대로 가는 글이다. */
export class DataFolderNotWritableError extends Error {
  readonly code = 'AIC_DATA_NOT_WRITABLE';
  constructor(
    readonly data: string,
    readonly reason: unknown,
    readonly sandbox: { account: string | null } | null,
    platform: NodeJS.Platform = process.platform,
  ) {
    super(notWritableText(data, reason, sandbox, platform));
    this.name = 'DataFolderNotWritableError';
  }
}

function reasonOf(e: unknown): string {
  return (e as NodeJS.ErrnoException)?.code ?? (e as Error)?.message ?? String(e);
}

/**
 * 쓰지 못할 때의 글(한 문단, 영어). Codex 의 샌드박스로 보이면 그 까닭과 샌드박스 밖에서 켜는 방법, 그 뒤에 할 일이고(이 글은 bridge 의 실패로
 * AI 에게 간다), 아니면 폴더와 고치는 방법이다. 경로만 담고 키는 담지 않는다.
 */
export function notWritableText(data: string, reason: unknown, sandbox: { account: string | null } | null, platform: NodeJS.Platform = process.platform): string {
  if (sandbox) {
    const who = sandbox.account ? ` (it runs commands as the Windows account ${sandbox.account})` : '';
    return `AIC did not start: this runs inside Codex's sandbox${who}, which can only read the AIC data folder ${data} (${reasonOf(reason)}). Ask the person to run aic open (or aic start --background) ${outsideCodex(platform)}, or run it outside the sandbox through Codex's approval (the person approves it), then call start_work again. ${NO_SANDBOX_WORKAROUND}`;
  }
  return `AIC did not start: this program cannot create files in the data folder ${data} (${reasonOf(reason)}). Make sure your account can write to that folder, or use another folder with --data or the environment variable AIC_HOME, then start AIC again.`;
}

/**
 * 이 프로세스가 데이터 폴더를 만들고 그 안에 작은 파일을 만들고 지울 수 있는지 본다(packages/cli/src/appdata.ts 의 표시 파일과 같은 방법). 되면 null,
 * 못 하면 DataFolderNotWritableError 다. 던지지 않는다. 쓰지 못하면 Codex 의 샌드박스 계정이거나 Codex 의 셸(CODEX_THREAD_ID)일 때 샌드박스의 글이다.
 * Codex 의 셸에서 데이터 폴더에 쓰지 못하는 것은 거의 언제나 샌드박스 때문이다(macOS 와 Linux 의 샌드박스는 같은 계정으로 돌며 쓰기만 막는다).
 */
export function dataFolderProblem(data: string, o: WritableProbe = {}): DataFolderNotWritableError | null {
  const file = path.join(data, `.aic-write-check-${o.pid ?? process.pid}`);
  try {
    (o.mkdir ?? ((dir: string) => fs.mkdirSync(dir, { recursive: true })))(data);
    (o.write ?? ((f: string) => fs.writeFileSync(f, '')))(file);
    (o.remove ?? ((f: string) => fs.rmSync(f, { force: true })))(file);
    return null;
  } catch (e) {
    const account = codexSandboxAccount(o);
    const sandbox = account || codexThreadId(o.env ?? process.env) ? { account } : null;
    return new DataFolderNotWritableError(data, e, sandbox, o.platform ?? process.platform);
  }
}

/** 쓰지 못하면 DataFolderNotWritableError 를 던진다. 코어를 켜는 곳(startCore, aic start, 뒤에서 켜기)이 저장소를 열기 전에 부른다. */
export function assertDataWritable(data: string, o: WritableProbe = {}): void {
  const problem = dataFolderProblem(data, o);
  if (problem) throw problem;
}
