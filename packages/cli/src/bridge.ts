// 표준 입출력만 쓰는 AI 대화창을 127.0.0.1 의 MCP HTTP 연결로 잇는다(017 2.2절, 035 4절).
// packages/stdio-bridge 와 같은 일을 한다. 내용을 해석하지 않고 메시지를 그대로 옮긴다.
// 표준 출력은 MCP 메시지만 나가야 하므로 알림은 모두 표준 오류로 낸다.
// aic setup 은 네 대화창을 모두 이 명령으로 등록한다(032 35절). 그래서 코어가 다시 켜져도(플러그인 설치, aic stop 뒤의 다시 켜기) 대화창이
// 다시 연결하지 않고 이어 쓰도록, 코어가 세션을 모른다고 하거나 연결을 받지 않으면 스스로 다시 붙는다.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

type Id = string | number;
const requestId = (m: JSONRPCMessage): Id | undefined => ('method' in m && 'id' in m ? (m.id as Id) : undefined);
const responseId = (m: JSONRPCMessage): Id | undefined => (!('method' in m) && 'id' in m ? (m.id as Id) : undefined);

/** 다시 붙을 때 코어가 initialize 에 답하기를 기다리는 시간. */
const REINIT_TIMEOUT_MS = 15_000;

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
 */
export function relay(local: Transport, first: Transport, log: (line: string) => void = (l) => console.error(l), reopen?: () => Promise<Transport>): void {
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

  local.onmessage = async (m) => {
    const isInit = 'method' in m && m.method === 'initialize';
    if (isInit) {
      initId = requestId(m);
      initMessage = m;
    } else {
      if ('method' in m && m.method === 'notifications/initialized') initializedMessage = m;
      if (!ready) await gate;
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
 * 표준 입출력과 코어 사이를 잇고 대화창이 닫을 때까지 돈다. source 가 함수면 코어가 요청을 받지 않았을 때 그 함수로 주소를 다시 구해 다시
 * 붙는다(aic bridge 는 그 함수에서 꺼진 코어를 뒤에서 켠다). 주소와 키를 그대로 주면 다시 붙을 때 같은 주소를 쓴다.
 */
export async function runBridge(source: string | BridgeTarget, key?: string): Promise<void> {
  const target: BridgeTarget = typeof source === 'function' ? source : async () => ({ url: source, key: key ?? '' });
  const connect = async (): Promise<Transport> => {
    const t = await target();
    const remote = new StreamableHTTPClientTransport(new URL(t.url), { requestInit: { headers: { Authorization: `Bearer ${t.key}` } } });
    await remote.start();
    return remote;
  };
  const local = new StdioServerTransport();
  let current = await connect();
  relay(local, current, undefined, async () => (current = await connect()));
  let ending = false;
  // 코어의 MCP 세션을 닫은 뒤 끝낸다. 그래야 이 대화가 쥔 커서가 바로 사람에게 돌아간다(032 33절 12번)
  const shutdown = () => {
    if (ending) return;
    ending = true;
    Promise.allSettled([endSession(current), local.close()]).then(() => process.exit());
  };
  local.onclose = shutdown;
  // 대화창은 닫을 때 표준 입력을 먼저 닫는다. StdioServerTransport 는 입력이 끝난 것을 알리지 않으므로 여기서 본다. Unix 에서 끄라는
  // 신호를 받아도 같다. Windows 의 강제 종료는 받을 수 없다
  process.stdin.once('end', shutdown);
  process.stdin.once('close', shutdown);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(signal, shutdown);

  await local.start();
}
