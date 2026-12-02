// 받는 응답의 크기 한도(032 31.10절). 한도를 작게 주어 본문 전체, SSE 의 메시지 하나, Content-Length 를 보고, 요청을 그만두게 하는지 본다.
// 실제 HTTP 와 표준 입출력 서버로 4MB 를 넘기는 것은 tests/conformance/link-policy.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { limitedFetch, limitResponse, RESPONSE_LIMIT_BYTES, ResponseTooLargeError, responseScope, responseTooLargeText } from './limit.ts';

/** 조각마다 따로 흘려보내는 본문. Content-Length 가 없다. */
function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const s of chunks) c.enqueue(enc.encode(s));
      c.close();
    },
  });
}

test('limit: 한도는 4MB 이고, 넘은 글은 코어가 쓴 말로 한도를 적는다', () => {
  assert.equal(RESPONSE_LIMIT_BYTES, 4 * 1024 * 1024);
  assert.equal(new ResponseTooLargeError().message, responseTooLargeText());
  assert.match(responseTooLargeText(), /Stopped reading because the response went over the size limit of 4MB \(one response is read up to 4194304 bytes\)/);
  assert.match(responseTooLargeText(100), /size limit of 100 bytes/);
});

test('limit: JSON 본문은 전체를 재고, 한도 안이면 그대로 읽고 넘으면 그 오류로 실패한다', async () => {
  const fine = limitResponse(new Response(streamOf(['{"a":', '"12345"}']), { headers: { 'content-type': 'application/json' } }), 100);
  assert.deepEqual(await fine.json(), { a: '12345' });
  const seen: Error[] = [];
  const big = limitResponse(new Response(streamOf(['{"a":"', 'x'.repeat(60), 'x'.repeat(60), '"}']), { headers: { 'content-type': 'application/json' } }), 100, (e) => seen.push(e));
  await assert.rejects(big.json(), (e: Error) => e instanceof ResponseTooLargeError && /100 bytes/.test(e.message));
  assert.equal(seen.length, 1, '넘은 때 한 번 알린다');
  assert.ok(seen[0] instanceof ResponseTooLargeError);
  // 오류 응답의 글(text)도 같은 한도다
  const error = limitResponse(new Response(streamOf(['y'.repeat(200)]), { status: 500 }), 100);
  await assert.rejects(error.text(), ResponseTooLargeError);
});

test('limit: Content-Length 가 한도를 넘으면 읽지 않고 바로 실패한다', async () => {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      pulled += 1;
      c.enqueue(new Uint8Array(10));
    },
  });
  let over = 0;
  const res = limitResponse(new Response(body, { headers: { 'content-length': '5000' } }), 100, () => (over += 1));
  assert.equal(over, 1, '응답을 받자마자 알린다');
  await assert.rejects(res.arrayBuffer(), ResponseTooLargeError);
  assert.ok(pulled <= 1, `본문을 읽지 않았다(${pulled})`);
});

test('limit: SSE 는 메시지(사건) 하나마다 잰다. 작은 사건이 여럿이면 합이 넘어도 읽고, 사건 하나가 넘으면 실패한다', async () => {
  const event = (n: number) => `event: message\ndata: ${'z'.repeat(n)}\n\n`;
  const many = limitResponse(new Response(streamOf([event(60), event(60), event(60), 'data: end\r\n\r\n']), { headers: { 'content-type': 'text/event-stream' } }), 100);
  const text = await many.text();
  assert.equal(text.length, 3 * event(60).length + 'data: end\r\n\r\n'.length, '합은 한도를 넘어도 사건마다 한도 안이면 그대로 읽는다');
  // 사건 하나가 조각 여럿에 걸쳐 한도를 넘는다
  const one = limitResponse(new Response(streamOf(['data: ', 'w'.repeat(50), 'w'.repeat(50), '\n\n']), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }), 100);
  await assert.rejects(one.text(), ResponseTooLargeError);
  // 줄바꿈 하나(빈 줄이 아님)로는 사건이 끝나지 않는다
  const lines = limitResponse(new Response(streamOf([`data: ${'a'.repeat(40)}\n`, `data: ${'b'.repeat(40)}\r\n`, `data: ${'c'.repeat(40)}\n\n`]), { headers: { 'content-type': 'text/event-stream' } }), 100);
  await assert.rejects(lines.text(), ResponseTooLargeError);
});

test('limit: 본문이 없는 응답과 돌려보냄(3xx)의 칸은 그대로다', async () => {
  const empty = new Response(null, { status: 204 });
  assert.equal(limitResponse(empty, 10), empty);
  const moved = new Response('x', { status: 307, headers: { location: 'https://a.test/next' } });
  Object.defineProperty(moved, 'url', { value: 'https://a.test/mcp' });
  const out = limitResponse(moved, 10);
  assert.equal(out.status, 307);
  assert.equal(out.headers.get('location'), 'https://a.test/next');
  assert.equal(out.url, 'https://a.test/mcp', 'MCP SDK 가 읽는 원래 응답의 주소를 둔다');
});

test('limit: 한도를 둔 fetch 는 부르는 요청(responseScope)이 있으면 넘는 순간 그 요청을 그만두게 한다', async () => {
  const fetchFn = limitedFetch(async () => new Response(streamOf(['q'.repeat(80), 'q'.repeat(80)]), { headers: { 'content-type': 'text/event-stream' } }), 100);
  const scope = new AbortController();
  const res = await responseScope.run(scope, () => fetchFn('https://a.test/mcp'));
  assert.equal(scope.signal.aborted, false, '아직 읽지 않았다');
  await assert.rejects(res.text(), ResponseTooLargeError);
  assert.ok(scope.signal.reason instanceof ResponseTooLargeError, '요청을 그만두게 했다');
  // 요청 밖의 응답은 본문만 실패한다
  const outside = await fetchFn('https://a.test/mcp');
  await assert.rejects(outside.text(), ResponseTooLargeError);
});
