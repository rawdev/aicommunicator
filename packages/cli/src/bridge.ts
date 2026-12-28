// 표준 입출력만 쓰는 AI 대화창을 127.0.0.1 의 MCP HTTP 연결로 잇는다(017 2.2절, 035 4절).
// packages/stdio-bridge 와 같은 일을 한다. 내용을 해석하지 않고 메시지를 그대로 옮긴다. 하나만 더한다: 도구 호출(tools/call)에는 대화창이
// 보낸 줄의 인자 크기와 \uXXXX 의 수를 params._meta 에 싣는다(WireTap, rawdev 2026-12-09).
// 표준 출력은 MCP 메시지만 나가야 하므로 알림은 모두 표준 오류로 낸다.
// 환경에 Codex 의 대화 번호(CODEX_THREAD_ID)가 있으면 코어로 가는 요청의 머리글에 싣는다(rawdev 2026-12-11). 코어는 같은 Codex 대화가 새 MCP
// 세션으로 다시 붙은 것을 하나로 묶는다. Claude Code 의 대화면 다시 열어도 같은 번호를, 그 밖이면 켜질 때 만든 이
// bridge 의 번호를 싣는다(turn-taking.md 4절).
// aic setup 은 네 대화창을 모두 이 명령으로 등록한다(032 35절). 그래서 코어가 다시 켜져도(플러그인 설치, aic stop 뒤의 다시 켜기) 대화창이
// 다시 연결하지 않고 이어 쓰도록, 코어가 세션을 모른다고 하거나 연결을 받지 않으면 스스로 다시 붙는다.
// Claude Code 의 받은 편지함이 있으면 그 대화를 스스로 깨운다(bridge-wake.ts, turn-taking.md 5절).
import { createHash, randomUUID } from 'node:crypto';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { STDIO_DEFAULT_MAX_BUFFER_SIZE } from '@modelcontextprotocol/sdk/shared/stdio.js';
import { toolCallWires, WIRE_META_KEY, type ToolCallWire } from '../../core/src/mcp/tool-usage.ts';
import { codexThreadId } from '../../core/src/data-folder.ts';
import { CHAT_HEADER, chatOf, CODEX_THREAD_HEADER, codexThreadOf, PHONE_HEADER, PID_HEADER, pidOf, WAKE_AGAIN_HEADER, WAKE_ENDED, WAKE_HEADER, WAKE_INBOX, WINDOW_HEADER } from '../../core/src/host/start-guide.ts';
import { BridgeWake, wakesByInbox, type BridgeWakeOptions } from './bridge-wake.ts';
import { dropInboxEnv } from './claude-inbox.ts';

type Id = string | number;
const requestId = (m: JSONRPCMessage): Id | undefined => ('method' in m && 'id' in m ? (m.id as Id) : undefined);
const responseId = (m: JSONRPCMessage): Id | undefined => (!('method' in m) && 'id' in m ? (m.id as Id) : undefined);

/** 다시 붙을 때 코어가 initialize 에 답하기를 기다리는 시간. */
const REINIT_TIMEOUT_MS = 15_000;

/** WireTap 이 코어로 보내기를 기다리며 두는 잰 값의 수. 표준 입출력 전송이 읽지 못한 줄의 값이 남아도 이 수를 넘지 않는다. */
const WIRE_KEEP = 200;

/**
 * 대화창이 표준 입력으로 보낸 줄에서 도구 호출(tools/call)마다 인자의 크기와 \uXXXX 의 수를 잰다(rawdev 2026-12-09). 표준 입출력 전송은 줄을
 * JSON 으로 읽고 코어로 보낼 때 다시 쓰므로, 코어가 받는 HTTP 본문에는 대화창이 보낸 \uXXXX 가 남지 않는다. 그래서 줄을 읽기 전에 여기서 재고
 * (push), 코어로 보내는 그 요청의 params._meta 에 두 수만 싣는다(mark). 줄의 글은 두지 않는다.
 */
export class WireTap {
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  /** 줄이 표준 입출력 전송의 한도(STDIO_DEFAULT_MAX_BUFFER_SIZE)를 넘었다. 그 줄은 전송도 버리므로 재지 않는다. */
  private overflow = false;
  private readonly wires = new Map<string | number, ToolCallWire>();

  /** 표준 입력의 조각. 줄(\n)이 끝날 때마다 잰다. 여러 바이트 글자가 조각 사이에 갈려도 줄을 다 모은 뒤에 읽는다. */
  push(chunk: Buffer): void {
    let from = 0;
    for (let at = chunk.indexOf(0x0a); at >= 0; at = chunk.indexOf(0x0a, from)) {
      const line = this.pending.length ? Buffer.concat([...this.pending, chunk.subarray(from, at)]) : chunk.subarray(from, at);
      if (!this.overflow) this.measure(line.toString('utf8'));
      this.pending = [];
      this.pendingBytes = 0;
      this.overflow = false;
      from = at + 1;
    }
    if (from >= chunk.length || this.overflow) return;
    this.pendingBytes += chunk.length - from;
    if (this.pendingBytes > STDIO_DEFAULT_MAX_BUFFER_SIZE) {
      this.pending = [];
      this.overflow = true;
    } else this.pending.push(chunk.subarray(from));
  }

  private measure(line: string): void {
    // 도구 호출이 아닌 줄은 읽지 않는다
    if (!line.includes('tools/call')) return;
    for (const [id, wire] of toolCallWires(line)) {
      this.wires.delete(id);
      this.wires.set(id, wire);
      if (this.wires.size > WIRE_KEEP) this.wires.delete(this.wires.keys().next().value!);
    }
  }

  /** 잰 값이 있는 도구 호출이면 params._meta 에 실은 새 메시지를 돌려준다. 아니면 그대로다. 한 번 실은 값은 지운다. */
  mark(m: JSONRPCMessage): JSONRPCMessage {
    if (!('method' in m) || m.method !== 'tools/call' || !('id' in m)) return m;
    const wire = this.wires.get(m.id as string | number);
    if (!wire) return m;
    this.wires.delete(m.id as string | number);
    const params = (m.params ?? {}) as Record<string, unknown>;
    const meta = params._meta && typeof params._meta === 'object' ? (params._meta as Record<string, unknown>) : {};
    return { ...m, params: { ...params, _meta: { ...meta, [WIRE_META_KEY]: wire } } } as JSONRPCMessage;
  }
}

/**
 * 대화창이 닫힐 때 코어가 MCP 세션 닫기(DELETE)에 답하기를 기다리는 시간. MCP SDK 의 대화창 쪽은 표준 입력을 닫고 2초 기다린 뒤 프로세스를
 * 끄고, Windows 에서는 그때 아무것도 하지 못하고 꺼진다. 그 안에 끝나도록 2초보다 조금 짧게 둔다.
 */
export const END_SESSION_TIMEOUT_MS = 1_500;

/**
 * 대화창이 닫힐 때 코어의 MCP 세션을 닫고(DELETE) 연결을 닫는다(032 33절 12번). 코어는 세션이 닫히면 그 대화가 쥔 커서를 사람에게 돌려준다.
 * 닫지 않으면 코어는 대화가 닫힌 것을 몰라, 다른 대화가 5분이나 사람의 [가져오기] 를 기다린다. 코어가 꺼졌거나 세션을 모르면(404) 실패를
 * 무시하고, 코어가 느리면 ms 만 기다린다. 꺼진 코어나 느린 코어 때문에 bridge 프로세스가 남지 않게 하려는 것이다.
 */
export async function endSession(remote: Transport, ms = END_SESSION_TIMEOUT_MS): Promise<void> {
  const terminate = (remote as Partial<Pick<StreamableHTTPClientTransport, 'terminateSession'>>).terminateSession;
  if (typeof terminate === 'function') {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      terminate.call(remote).catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
    clearTimeout(timer);
  }
  // 아직 답을 기다리는 DELETE 도 함께 끊는다
  await remote.close().catch(() => undefined);
}

/**
 * 코어가 이 요청을 받지 않은 것이 분명한 실패인가. 코어가 다시 켜져 세션을 모르면 404 를 주고(server.ts), 꺼져 있으면 연결을 받지 않는다.
 * 이런 실패만 다시 붙어서 한 번 더 보낸다. 보내는 도중에 끊긴 것은 코어가 이미 처리했을 수 있어 다시 보내지 않는다.
 */
export function notDelivered(e: unknown): boolean {
  const err = e as { code?: unknown; cause?: { code?: unknown } } | null;
  if (err?.code === 404) return true;
  return err?.cause?.code === 'ECONNREFUSED' || err?.code === 'ECONNREFUSED';
}

/**
 * 두 연결 사이에서 메시지를 옮긴다. 두 가지를 지킨다(Codex 에서 드러남, rawdev 2026-11-18).
 * 1. initialize 의 답이 오기 전에 온 다른 메시지는 그 답을 받은 뒤에 보낸다. 코어는 세션 id 가 없는 요청을 거절하는데, Codex 처럼
 *    initialize 의 답을 기다리지 않고 바로 다음 요청을 보내는 대화창이 있다. 그대로 넘기면 그 요청들이 거절되고 답이 없어
 *    대화창이 시간 제한까지 기다린다.
 * 2. 코어로 보내지 못한 요청에는 오류 답을 돌려준다. 답이 없으면 대화창이 시간 제한까지 기다린다.
 * 보낸 차례대로 하나씩 기다리지는 않는다. 코어는 도구가 끝난 뒤에 답하므로 긴 도구가 다른 요청을 막기 때문이다.
 *
 * reopen 을 주면 코어가 요청을 받지 않았을 때(notDelivered) 새 연결을 열어 대화창이 처음에 보낸 initialize 와 initialized 알림을 다시
 * 보내고, 그 요청을 한 번 더 보낸다. 다시 보낸 initialize 의 답은 대화창에 넘기지 않는다.
 * tap 을 주면 코어로 보내는 메시지에 그 잰 값을 싣는다(WireTap.mark). seen 은 대화창의 메시지를 코어로 보내기 바로 앞에 본다. 던져도 옮기기는 그대로다.
 */
export function relay(local: Transport, first: Transport, log: (line: string) => void = (l) => console.error(l), reopen?: () => Promise<Transport>, tap?: WireTap, seen?: (m: JSONRPCMessage) => void): void {
  let remote = first;
  let initId: Id | undefined;
  let initMessage: JSONRPCMessage | undefined;
  let initializedMessage: JSONRPCMessage | undefined;
  let ready = false;
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const markReady = () => {
    if (ready) return;
    ready = true;
    open();
  };

  const fromRemote = (m: JSONRPCMessage) => {
    local.send(m).catch((e) => log(String(e)));
    // 답을 받을 때 전송 객체가 세션 id 를 이미 적었다. 그 뒤에 기다리던 메시지를 보낸다.
    if (!ready && initId !== undefined && responseId(m) === initId) markReady();
  };
  const attach = (t: Transport) => {
    t.onmessage = fromRemote;
    t.onerror = (e) => log(`Core connection error: ${e.message}`);
  };
  attach(first);

  let reopening: Promise<void> | null = null;
  let reopened = 0;
  /** failed 가 지금의 연결일 때만 새 연결로 바꾼다. 여러 요청이 함께 실패해도 한 번만 다시 붙는다. */
  const reconnect = (failed: Transport): Promise<void> => {
    if (remote !== failed) return reopening ?? Promise.resolve();
    reopening ??= (async () => {
      const next = await reopen!();
      try {
        if (initMessage) {
          const id = `aic-bridge-reinit-${(reopened += 1)}`;
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('The core did not answer initialize when reconnecting')), REINIT_TIMEOUT_MS);
            next.onerror = (e) => log(`Core connection error: ${e.message}`);
            next.onmessage = (m) => {
              if (responseId(m) !== id) return fromRemote(m);
              clearTimeout(timer);
              if ('error' in m) reject(new Error(`The core refused to reconnect: ${(m.error as { message?: string }).message ?? ''}`));
              else resolve();
            };
            next.send({ ...initMessage, id } as JSONRPCMessage).catch((e) => {
              clearTimeout(timer);
              reject(e as Error);
            });
          });
          if (initializedMessage) await next.send(initializedMessage);
        }
      } catch (e) {
        next.close().catch(() => undefined);
        throw e;
      }
      attach(next);
      const old = remote;
      remote = next;
      old.onmessage = undefined;
      old.onerror = undefined;
      old.close().catch(() => undefined);
      log('Reconnected to the core');
    })().finally(() => {
      reopening = null;
    });
    return reopening;
  };

  local.onmessage = async (received) => {
    const m = tap ? tap.mark(received) : received;
    const isInit = 'method' in m && m.method === 'initialize';
    if (isInit) {
      initId = requestId(m);
      initMessage = m;
    } else {
      if ('method' in m && m.method === 'notifications/initialized') initializedMessage = m;
      if (!ready) await gate;
    }
    try {
      seen?.(m);
    } catch {
      // 본 것이 잘못돼도 메시지는 그대로 옮긴다
    }
    const target = remote;
    try {
      await target.send(m);
    } catch (first) {
      let e = first;
      if (reopen && !isInit && notDelivered(first)) {
        try {
          await reconnect(target);
          await remote.send(m);
          return;
        } catch (again) {
          e = again;
        }
      }
      const message = (e as Error).message;
      log(`Could not send to the core: ${message}`);
      const id = requestId(m);
      if (id !== undefined) {
        local.send({ jsonrpc: '2.0', id, error: { code: -32603, message: `Could not send to the AIC core. Check that the core is running (aic status). ${message}` } }).catch(() => undefined);
      }
      // initialize 가 실패했으면 기다리던 메시지도 곧바로 보내 보고 실패를 답한다.
      if (isInit) markReady();
    }
  };
}

/** 코어의 MCP 주소와 AI 키. 다시 붙을 때마다 새로 구한다(코어가 다른 포트로 켜졌을 수 있다). */
export type BridgeTarget = () => Promise<{ url: string; key: string }>;

/**
 * 코어로 가는 요청에 더할 머리글(rawdev 2026-12-11). 이 bridge 를 띄운 대화창이 환경에 Codex 의 대화 번호(CODEX_THREAD_ID)를 넣었으면 그 번호를
 * 싣는다. 코어는 이 컴퓨터의 연결일 때만 그 번호를 이 MCP 세션의 것으로 적는다. 대화 번호의 모양이 아니면 싣지 않는다. chat 은 이 bridge 의
 * 번호이고, Codex 의 대화 번호가 없을 때만 싣는다. 코어가 그 번호로 대화를 가린다(turn-taking.md 4절). 그때는 이 bridge 를 켠 Claude Code 의 프로세스
 * 번호도 싣는다(PID_HEADER). Claude Code 가 CLAUDE_PID 로 주지 않으면 부모 프로세스다.
 */
export function bridgeHeaders(env: NodeJS.ProcessEnv = process.env, chat?: string): Record<string, string> {
  const thread = codexThreadOf(codexThreadId(env));
  if (thread) return { [CODEX_THREAD_HEADER]: thread };
  return chat ? { [CHAT_HEADER]: chat, [PID_HEADER]: String(pidOf(env.CLAUDE_PID) ?? process.ppid) } : {};
}

/**
 * 이 bridge 를 켠 Claude Code 대화의 번호. 대화창을 다시 열어도(--resume) 같은 대화면 같다(turn-taking.md 4절). Claude Code 의 세션 번호로는 그 대화의 기록
 * 파일을 찾을 수 있으므로 그대로 쓰지 않고, 되돌릴 수 없는 해시로 만든다. 세션 번호가 없거나 모양이 다르면 null 이다.
 */
export function sessionChat(env: NodeJS.ProcessEnv = process.env): string | null {
  const session = chatOf(env.CLAUDE_CODE_SESSION_ID);
  if (!session) return null;
  const hex = createHash('sha256').update(`aic-chat/1 ${session}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** initialize 의 clientInfo 가 Claude Code 인가. 다른 앱도 Claude Code 의 셸에서 켜지면 그 환경을 물려받으므로 환경만으로는 가리지 않는다. */
const isClaudeCode = (client: unknown) => (client as { name?: unknown } | null | undefined)?.name === 'claude-code';

/** 이 대화를 스스로 깨우는 데 쓰는 것. 편지함과, 코어를 켜지 않고 읽는 주소와 키다. aic bridge 만 준다. */
export type BridgeInbox = Pick<BridgeWakeOptions, 'inbox' | 'address' | 'key' | 'timing'>;

/**
 * 표준 입출력과 코어 사이를 잇고 대화창이 닫을 때까지 돈다. source 가 함수면 코어가 요청을 받지 않았을 때 그 함수로 주소를 다시 구해 다시
 * 붙는다(aic bridge 는 그 함수에서 꺼진 코어를 뒤에서 켠다). 주소와 키를 그대로 주면 다시 붙을 때 같은 주소를 쓴다. wake 를 주면 Claude Code 대화를
 * 스스로 깨운다. 편지함은 환경에서 읽지 않고, 코어를 켜는 함수를 부르기 전에 환경에 남은 것을 지운다. 그 코어가 물려받지 않게 하려는 것이다. windowless 는 토론의
 * 백그라운드 참가자의 연결이다(aic bridge --run). 대화창이 아니므로 대화의 번호를 싣지 않는다.
 */
export async function runBridge(source: string | BridgeTarget, key?: string, wake?: BridgeInbox, windowless = false): Promise<void> {
  dropInboxEnv();
  const target: BridgeTarget = typeof source === 'function' ? source : async () => ({ url: source, key: key ?? '' });
  // 번호는 한 번만 만든다. 코어가 다시 켜져 다시 붙어도 같은 대화다
  const own = randomUUID();
  const extra = windowless ? {} : bridgeHeaders(process.env, own);
  const same = extra[CHAT_HEADER] ? sessionChat() : null;
  const window = `${own}.${Date.now()}`;
  // 머리글은 요청마다 이 객체에서 새로 읽는다. 스스로 깨우지 못하게 되면 그 뒤의 요청부터 그만두었다고 싣는다
  const headers: Record<string, string> = { ...extra };
  let waker: BridgeWake | null = null;
  const wakeChat = (chat: string) => {
    headers[WAKE_HEADER] = WAKE_INBOX;
    waker = new BridgeWake({ ...wake!, chat, pid: extra[PID_HEADER], window: headers[WINDOW_HEADER], onEnd: () => (headers[WAKE_HEADER] = WAKE_ENDED), log: (l) => console.error(l) });
    return waker;
  };
  const seen = (m: JSONRPCMessage) => {
    if (!('method' in m)) return;
    // 오래 일하느라 알림에 움직이지 못해 그만둔 대화가 다시 도구를 불렀으면 새로 깨운다. 토론에서 빠졌다가 다시 들어온 대화도 다음 차례를 받는다.
    // 한 번만이다. 새로 깨워도 또 움직이지 않으면 글을 받기만 하고 전하지 않는 편지함일 수 있어, 코어가 aic watch 를 알리게 둔다
    if (m.method === 'tools/call') {
      if (waker?.unheard && !headers[WAKE_AGAIN_HEADER]) {
        headers[WAKE_AGAIN_HEADER] = String(Date.now());
        wakeChat(headers[CHAT_HEADER]);
      }
      waker?.called();
    }
    if (m.method !== 'initialize' || waker) return;
    const client = (m.params as { clientInfo?: unknown } | undefined)?.clientInfo;
    // 이 요청의 머리글부터 바뀐다. 코어는 initialize 의 번호로 대화를 가린다
    if (same && isClaudeCode(client)) Object.assign(headers, { [CHAT_HEADER]: same, [WINDOW_HEADER]: window });
    const chat = headers[CHAT_HEADER];
    if (!wake || !chat || !wakesByInbox(client)) return;
    headers[PHONE_HEADER] = '1';
    const made = wakeChat(chat);
    if (headers[WINDOW_HEADER]) void made.opened();
  };
  const connect = async (): Promise<Transport> => {
    const t = await target();
    // 전송이 요청마다 머리글을 새로 펼치므로, 지금의 값을 읽는 객체를 준다
    const requestInit = {
      get headers() {
        return { Authorization: `Bearer ${t.key}`, ...headers };
      },
    };
    const remote = new StreamableHTTPClientTransport(new URL(t.url), { requestInit });
    await remote.start();
    return remote;
  };
  const tap = new WireTap();
  const local = new StdioServerTransport();
  let current = await connect();
  relay(local, current, undefined, async () => (current = await connect()), tap, seen);
  let ending = false;
  // 코어의 MCP 세션을 닫은 뒤 끝낸다. 그래야 이 대화가 쥔 커서가 바로 사람에게 돌아간다(032 33절 12번)
  const shutdown = () => {
    if (ending) return;
    ending = true;
    waker?.stop();
    delete headers[WAKE_HEADER];
    Promise.allSettled([endSession(current), local.close()]).then(() => process.exit());
  };
  local.onclose = shutdown;
  // 대화창은 닫을 때 표준 입력을 먼저 닫는다. StdioServerTransport 는 입력이 끝난 것을 알리지 않으므로 여기서 본다. Unix 에서 끄라는
  // 신호를 받아도 같다. Windows 의 강제 종료는 받을 수 없다
  process.stdin.once('end', shutdown);
  process.stdin.once('close', shutdown);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(signal, shutdown);

  // WireTap 은 표준 입출력 전송보다 먼저 듣는다. 같은 조각을 같은 차례로 먼저 받으므로 전송이 그 줄을 메시지로 넘길 때는 이미 재어 두었다.
  // 바로 다음 줄의 start 가 전송의 듣기를 같은 차례에 붙이므로 그 사이에 오는 조각은 없다. 바이트는 바꾸지 않는다
  process.stdin.on('data', (chunk: Buffer) => {
    try {
      tap.push(chunk);
    } catch {
      // 재지 못해도 메시지는 그대로 옮긴다
    }
  });
  await local.start();
}
