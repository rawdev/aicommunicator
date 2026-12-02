// 제조사 서버에서 받는 응답의 크기 한도(032 31.10절). MCP 호출의 응답, OAuth 의 metadata 와 등록과 토큰 응답은 하나에 4MB 까지만 읽는다.
// 넘으면 읽기를 멈추고 ResponseTooLargeError 로 실패시킨다. HTTP 는 fetch 를 감싸 본문을 흘려 읽으며 재고, SSE 응답은 메시지(사건) 하나마다
// 잰다. 표준 입출력은 MCP SDK 의 읽기 버퍼 한도(maxBufferSize)로 같은 한도를 둔다(client.ts).
import { AsyncLocalStorage } from 'node:async_hooks';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';

/** 응답 하나의 크기 한도. */
export const RESPONSE_LIMIT_BYTES = 4 * 1024 * 1024;

/** 한도를 사람이 읽는 말로. 1MB 의 배수면 MB 로, 아니면 바이트로 적는다. */
function limitLabel(limit: number): string {
  const mb = limit / (1024 * 1024);
  return Number.isInteger(mb) ? `${mb}MB` : `${limit} bytes`;
}

/** 크기 한도를 넘은 응답의 글. 코어가 쓴 글이라 AI 와 사람에게 보여도 된다. */
export function responseTooLargeText(limit = RESPONSE_LIMIT_BYTES): string {
  return `Stopped reading because the response went over the size limit of ${limitLabel(limit)} (one response is read up to ${limit} bytes)`;
}

/** 응답이 크기 한도를 넘었다. code 로 연결 실패의 다른 오류와 가른다. */
export class ResponseTooLargeError extends Error {
  readonly code = 'AIC_RESPONSE_TOO_LARGE';

  constructor(readonly limit = RESPONSE_LIMIT_BYTES) {
    super(responseTooLargeText(limit));
  }
}

/**
 * 지금 부르는 MCP 요청 하나. 응답이 한도를 넘으면 그 요청을 바로 그만두게 한다. SSE 응답의 읽기 오류는 MCP SDK 가 요청에 돌려주지 않아
 * 그대로 두면 시간 한도까지 기다리기 때문이다. 요청 밖의 응답(연결을 여는 initialize, 알림 줄기)에는 없다.
 */
export const responseScope = new AsyncLocalStorage<AbortController>();

/** 본문이 없어야 하는 상태. 이 응답은 감싸지 않는다. */
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

/** 본문 전체의 바이트를 잰다. */
function totalMeter(limit: number, over: () => Error): TransformStream<Uint8Array, Uint8Array> {
  let size = 0;
  return new TransformStream({
    transform(chunk, c) {
      size += chunk.byteLength;
      if (size > limit) c.error(over());
      else c.enqueue(chunk);
    },
  });
}

/**
 * SSE 의 메시지(사건) 하나마다 바이트를 잰다. 빈 줄(줄 끝 둘)에서 사건이 끝나므로 그때 다시 0 부터 잰다. 줄 끝은 CRLF, LF, CR 이다.
 * 줄 끝 글자는 재지 않는다. 작은 사건이 여럿이면 합이 한도를 넘어도 읽는다. 사건 하나씩 읽고 버리므로 쌓이지 않기 때문이다.
 */
function eventMeter(limit: number, over: () => Error): TransformStream<Uint8Array, Uint8Array> {
  let size = 0;
  let line = 0;
  let cr = false;
  return new TransformStream({
    transform(chunk, c) {
      for (const b of chunk) {
        if (b === 0x0a && cr) {
          cr = false;
          continue;
        }
        cr = b === 0x0d;
        if (b === 0x0a || b === 0x0d) {
          if (line === 0) size = 0;
          line = 0;
          continue;
        }
        line += 1;
        size += 1;
        if (size > limit) {
          c.error(over());
          return;
        }
      }
      c.enqueue(chunk);
    },
  });
}

/**
 * 응답 하나를 한도 안에서만 읽게 감싼다. Content-Length 가 한도를 넘으면 읽지 않고 바로 실패시키고, 아니면 읽으면서 잰다. 넘으면 본문이
 * ResponseTooLargeError 로 끝나 json() 과 text() 가 그 오류로 실패하고, 원래 본문은 그만 읽는다. onOver 는 넘은 때 한 번 부른다.
 */
export function limitResponse(res: Response, limit = RESPONSE_LIMIT_BYTES, onOver?: (e: ResponseTooLargeError) => void): Response {
  if (!res.body || NULL_BODY.has(res.status)) return res;
  let raised: ResponseTooLargeError | null = null;
  const over = () => {
    if (!raised) {
      raised = new ResponseTooLargeError(limit);
      onOver?.(raised);
    }
    return raised;
  };
  const declared = Number(res.headers.get('content-length') ?? '');
  let body: ReadableStream<Uint8Array>;
  if (Number.isFinite(declared) && declared > limit) {
    const e = over();
    res.body.cancel(e).catch(() => {});
    body = new ReadableStream({ start: (c) => c.error(e) });
  } else {
    const sse = /^\s*text\/event-stream/i.test(res.headers.get('content-type') ?? '');
    body = res.body.pipeThrough(sse ? eventMeter(limit, over) : totalMeter(limit, over));
  }
  const out = new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  // MCP SDK 가 돌려보냄(3xx)을 다룰 때 읽는 칸은 원래 응답의 것을 둔다.
  for (const k of ['url', 'redirected', 'type'] as const) Object.defineProperty(out, k, { value: res[k] });
  return out;
}

/**
 * 받는 응답마다 한도를 두는 fetch. 그 fetch 를 부를 때의 요청(responseScope)이 있으면 한도를 넘는 순간 그 요청을 그만두게 한다.
 */
export function limitedFetch(fetchFn: FetchLike = (url, init) => fetch(url, init), limit = RESPONSE_LIMIT_BYTES): FetchLike {
  return async (url, init) => {
    const scope = responseScope.getStore();
    return limitResponse(await fetchFn(url, init), limit, (e) => scope?.abort(e));
  };
}
