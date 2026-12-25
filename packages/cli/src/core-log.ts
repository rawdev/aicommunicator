// 뒤에서 켠 코어의 기록 파일(core.log, rawdev 2026-12-04). 다른 컴퓨터에서 ChatGPT/Codex 가 쓰던 중 코어가 멈췄는데, core.log 의 끝에는 MSSQL
// ETIMEOUT 이 되풀이되다가 Codex 공유 서버와 플러그인을 다시 올린 줄만 있었다. 줄에 시각이 없어 차례도 멈춘 까닭도 읽을 수 없었다. 그래서
// startBackground 가 --log-file 로 켠 코어는
// 1. 이 프로세스가 표준 출력과 표준 오류로 쓰는 모든 줄 앞에 이 컴퓨터의 시각(ISO 8601, 시간대 차이 포함)을 붙인다. console.log, console.error,
//    app.ts 의 o.log, console 로 나오는 드라이버의 오류가 모두 이곳을 지난다. 줄마다 고치지 않고 process.stdout.write 와 process.stderr.write 를
//    한 번 바꿔 끼운다. 바꾼 write 는 파일에 바로(동기로) 쓴다.
// 2. 켤 때 한 줄(Core started: 프로세스 번호, 버전, 포트, 데이터 폴더)과 끝날 때 한 줄(Core stopped: 까닭, 종료 코드)을 남긴다. 끝날 때의 줄은
//    process.on('exit') 에서 동기로 쓴다.
// 3. 잡히지 않은 예외와 처리되지 않은 promise 거부는 시각과 stack 을 남기고 Node 처럼 종료 코드 1 로 끝낸다. 바꾸기 전에도 둘 다 stack 을 표준 오류에
//    내고 종료 코드 1 로 끝났다(Node 22 의 --unhandled-rejections=throw). 끝나는 것은 그대로 두고 기록만 더한다.
// 4. 접속 키, 비밀번호, 접속 주소(DSN)의 비밀번호는 적지 않는다(redact).
// 밖에서 끝낸 프로세스(Windows 의 TerminateProcess, 작업 관리자, aic stop 이 요청으로 끄지 못해 보낸 신호, POSIX 의 SIGKILL)는 아무것도 쓰지
// 못한다. 그래서 마지막 Core started 뒤에 Core stopped 줄이 없으면, 마지막 시각 뒤에 밖에서 끝냈다는 표시다. 부모(startBackground)가 표준 출력과
// 표준 오류를 같은 파일로 열어 두므로, 이 감싸기를 지나지 않는 Node 의 치명적인 오류(메모리 부족 같은 것)도 시각 없이 그 파일에 남는다.
import fs from 'node:fs';

/** 이 컴퓨터의 시각. 2026-12-04T15:46:58.123+09:00 처럼 시간대 차이를 붙인다. */
export function localTime(d: Date = new Date()): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const offset = -d.getTimezoneOffset();
  const abs = Math.abs(offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${offset < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/**
 * 줄의 처음마다 시각을 붙이는 함수. 한 줄이 여러 번에 나뉘어 와도 줄의 처음에만 붙인다. atLineStart 는 다음 글이 줄의 처음에서 시작하는가다.
 * now 는 시험이 바꿔 넣는다.
 */
export function lineStamper(now: () => Date = () => new Date()): { stamp: (text: string) => string; atLineStart: () => boolean } {
  let atStart = true;
  return {
    stamp: (text) => {
      let out = '';
      for (const part of text.split(/(?<=\n)/)) {
        if (part === '') continue;
        if (atStart) out += `${localTime(now())} `;
        out += part;
        atStart = part.endsWith('\n');
      }
      return out;
    },
    atLineStart: () => atStart,
  };
}

/**
 * 기록에 남기지 않을 것을 가린다. 알려 준 값(접속 키), 화면 주소의 #key=, Bearer 머리글의 값, 접속 주소의 비밀번호(scheme://user:password@),
 * password= 와 pwd= 꼴의 값이다. 8글자보다 짧은 값은 다른 글을 잘못 가릴 수 있어 알려 주어도 가리지 않는다.
 */
export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join('<key>');
  return out
    .replace(/([#?&]key=)[^\s&#"']+/gi, '$1<key>')
    .replace(/(\bBearer\s+)[^\s"',]+/gi, '$1<key>')
    // 비밀번호에 @ 가 그대로 들어 있어도 주소 앞의 마지막 @ 까지 가린다
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s/]+@/gi, '$1***@')
    .replace(/(\b(?:password|pwd)\s*=\s*)[^;\s&"']+/gi, '$1***');
}

let exitReason: string | null = null;

/**
 * 코어가 끝나는 까닭을 적어 둔다. 끝날 때의 줄(Core stopped)에 쓴다. 처음 적은 것을 쓴다. 기록 파일 없이 켠 코어에서는 적어 두기만 하고 쓰이지 않는다.
 * 예: stop request (aic stop), signal SIGTERM, could not restart the core.
 */
export function noteExitReason(why: string): void {
  exitReason ??= why;
}

export interface CoreLogStart {
  /** aicommunicator 의 버전. */
  version: string;
  /** 켜라고 한 포트. 0 이면 빈 포트를 고른다. */
  port: number;
  data: string;
  /** 기록에서 가릴 값(접속 키, 휴대폰 앱의 비밀 값). 쓸 때마다 묻는다. */
  secrets?: () => string[];
}

let installed = false;

/**
 * 이 프로세스의 출력을 file 에 시각을 붙여 쓰고, 켤 때와 끝날 때의 줄, 잡히지 않은 예외의 기록을 더한다(이 파일의 첫 주석). 한 프로세스에 한 번만
 * 한다. now 는 시험이 바꿔 넣는다.
 */
export function installCoreLog(file: string, o: CoreLogStart, now: () => Date = () => new Date()): void {
  if (installed) return;
  installed = true;
  const fd = fs.openSync(file, 'a');
  const stamper = lineStamper(now);
  let secrets: string[] = [];
  const known = () => {
    // 휴대폰 앱의 비밀 값은 코어가 도는 동안 생기고 바뀐다. 그래서 쓸 때마다 묻고, 읽지 못한 때에는 앞에서 안 값을 쓴다
    if (o.secrets) {
      try {
        const got = o.secrets();
        if (got.length > 0) secrets = got;
      } catch {
        // 키를 아직 읽지 못하면 다음에 다시 묻는다. 그동안은 #key= 와 Bearer 꼴로 가린다
      }
    }
    return secrets;
  };
  /** 기록 파일에 바로 쓴다. ownLine 이면 앞의 글이 줄 가운데서 끝났어도 새 줄에서 시작한다. 쓰지 못해도 코어는 그대로 돈다. */
  const write = (text: string, ownLine = false) => {
    try {
      const head = ownLine && !stamper.atLineStart() ? '\n' : '';
      fs.writeSync(fd, stamper.stamp(`${head}${redact(text, known())}`));
    } catch {
      // 디스크가 꽉 찼거나 파일을 지웠다
    }
  };
  for (const stream of [process.stdout, process.stderr]) {
    stream.write = ((chunk: unknown, encoding?: unknown, cb?: unknown) => {
      write(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'));
      const done = typeof encoding === 'function' ? encoding : typeof cb === 'function' ? cb : null;
      if (done) process.nextTick(done as () => void);
      return true;
    }) as typeof stream.write;
  }
  write(`Core started: process ${process.pid}, aicommunicator ${o.version}, port ${o.port}, data folder ${o.data}\n`, true);
  process.on('uncaughtException', (e, origin) => {
    const kind = origin === 'unhandledRejection' ? 'unhandled promise rejection' : 'uncaught exception';
    const detail = e instanceof Error ? (e.stack ?? `${e.name}: ${e.message}`) : String(e);
    write(`${kind === 'uncaught exception' ? 'Uncaught exception' : 'Unhandled promise rejection'}: ${detail}\n`, true);
    exitReason = exitReason ? `${exitReason}, then ${kind}` : kind;
    // 잡히지 않은 예외 뒤에 조용히 계속 돌지 않는다. 듣는 함수가 없을 때의 Node 처럼 1 로 끝낸다
    process.exit(1);
  });
  process.on('exit', (code) => {
    write(`Core stopped: ${exitReason ? `${exitReason}, ` : ''}exit code ${code}\n`, true);
  });
}
