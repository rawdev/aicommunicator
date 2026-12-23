// Claude Code 대화창의 받은 편지함(turn-taking.md 5절 5번). Claude Code 는 자기 셸에서 켠 명령에 편지함의 주소와 토큰을 환경 변수로 준다(공식 기능).
// 거기에 글을 넣으면 쉬고 있는 대화에 새 턴이 시작된다. 이 컴퓨터의 소켓에만 붙고, 주소와 토큰은 코어에 보내거나 글, 오류, 기록에 적지 않는다.
import net from 'node:net';
import path from 'node:path';

export interface ClaudeInbox {
  /** 글 하나를 넣는다. 넣지 못했으면 false 다. 던지지 않는다. */
  send(text: string): Promise<boolean>;
}

/** 붙고 쓰기까지 기다리는 시간. */
const CONNECT_MS = 5000;
/** 다 쓴 뒤 거절을 기다리는 시간. 받았다는 답은 없고, 받지 않으면 연결을 끊는다. */
const SETTLE_MS = 1500;

/**
 * 붙어도 되는 주소면 그대로, 아니면 null 이다. Windows 에서는 이 컴퓨터의 이름 있는 파이프만, 그 밖에서는 절대 경로의 소켓만 받는다. 다른 컴퓨터나
 * 파일을 가리키는 값에 토큰을 보내지 않게 한다. 파이프의 이름은 여러 단계일 수 있다(Claude Code 2.1.355 는 두 단계다). Windows 는 경로의 .. 를 풀어
 * 파이프가 아닌 곳을 열므로 점과 빈칸만 있는 단계는 받지 않는다.
 */
export function inboxPath(address: string, platform: NodeJS.Platform = process.platform): string | null {
  const p = address.replace(/^uds:/, '');
  if (platform === 'win32') return /^\\\\\.\\pipe(\\(?![. ]+(\\|$))[^\\/]+)+$/.test(p) ? p : null;
  return path.posix.isAbsolute(p) ? p : null;
}

/**
 * 이 명령을 켠 대화의 편지함 주소와 토큰을 이 프로세스에서 지운다(turn-taking.md 9절 7번). 이 뒤에 켜는 Codex 서버, watcher, 중개기, 바깥 MCP 서버가
 * 환경을 물려받으면 그 프로그램이 그 대화에 글을 넣을 수 있다.
 */
export function dropInboxEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of Object.keys(env)) if (name.startsWith('CLAUDE_CODE_MESSAGING_')) delete env[name];
}

/** 이 명령을 켠 대화의 편지함. Claude Code 의 셸이 아니거나 주소의 모양이 다르면 null 이다. settleMs 는 시험이 바꿔 넣는다. */
export function claudeInbox(env: NodeJS.ProcessEnv = process.env, settleMs = SETTLE_MS): ClaudeInbox | null {
  const address = env.CLAUDE_CODE_MESSAGING_SOCKET;
  const token = env.CLAUDE_CODE_MESSAGING_TOKEN;
  const target = address && token ? inboxPath(address) : null;
  if (!target) return null;
  return {
    send: (text) =>
      new Promise<boolean>((resolve) => {
        const socket = net.connect(target);
        const finish = (sent: boolean) => {
          clearTimeout(timer);
          resolve(sent);
          if (sent) socket.end(() => socket.destroy());
          else socket.destroy();
        };
        let timer = setTimeout(() => finish(false), CONNECT_MS);
        socket.on('error', () => finish(false));
        socket.on('close', () => finish(false));
        socket.resume();
        socket.on('connect', () => {
          socket.write(`${JSON.stringify({ type: 'auth', token })}\n`);
          socket.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`, (error) => {
            if (error) return;
            clearTimeout(timer);
            timer = setTimeout(() => finish(true), settleMs);
          });
        });
      }),
  };
}
