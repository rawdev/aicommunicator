// 휴대폰의 요청을 Codex 대화가 받는 흐름을 실제 코어와 실제 watcher(runCodexWatch, queueCodexWake)로 본다(phone-link.md). Codex 는 가짜다: 대화의 상태를
// 말하는 WebSocket 서버와, 넣은 글을 파일에 적는 codex queue. 휴대폰의 포트와 Claude Code 대화는 phone-link.test.ts, watcher 의 순서는
// packages/cli/src/watch-codex.test.ts 가 본다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, HUMAN_ID } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { newAiConnection, type CodexWatchState } from '../../packages/core/src/host/start-guide.ts';
import { requestOf, TestPhone } from '../../packages/core/src/phone/test-client.ts';
import { queueCodexWake, runCodexWatch } from '../../packages/cli/src/watch-codex.ts';
import { story, world } from '../conformance/helpers.ts';

const AT = '::1';
const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, ok: () => unknown, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(20)) if (await ok()) return;
  assert.fail(`기다리다 끝남: ${what}`);
};
const freePort = () => new Promise<number>((r) => { const s = net.createServer(); s.listen(0, AT, () => { const { port } = s.address() as net.AddressInfo; s.close(() => r(port)); }); });

async function stage(t: TestContext) {
  const w = await world(undefined, [story]);
  const auth = new Auth(w.storage);
  const human = await auth.issue(HUMAN_ID);
  const ai = await auth.issue(AI_ID);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-phone-codex-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  const logs: string[] = [];
  const port = await freePort();

  // ---- 가짜 Codex ----
  const codex = { status: 'idle' };
  const app = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => app.once('listening', () => r()));
  app.on('connection', (socket) => socket.on('message', (bytes) => {
    const m = JSON.parse(String(bytes));
    if (m.id !== undefined) socket.send(JSON.stringify({ id: m.id, result: m.method === 'thread/read' ? { thread: { id: m.params.threadId, status: { type: codex.status } } } : {} }));
  }));
  const file = path.join(tmp, 'queued.jsonl');
  const script = `const a = process.argv; require('node:fs').appendFileSync(${JSON.stringify(file)}, JSON.stringify([a[a.indexOf('--thread') + 1], a[a.indexOf('--message') + 1]]) + '\\n');`;
  const queued = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as [string, string]) : []);

  // ---- app.ts 처럼 watcher 를 켜고 상태를 코어에 알린다. fail 을 적어 두면 붙지 못한 watcher 다 ----
  const watch = { fail: null as string | null, stuck: false, started: [] as string[] };
  const running = new Map<string, { stop: AbortController; done: Promise<unknown> }>();
  const connection = newAiConnection();
  let server!: Awaited<ReturnType<typeof startCoreServer>>;
  const state = (thread: string, status: CodexWatchState['status'], text: string) => {
    logs.push(`Codex watch ${thread}: ${status}: ${text}`);
    connection.codexWatches = [...(connection.codexWatches ?? []).filter((c) => c.thread !== thread), { thread, status, note: text }];
    server?.notifyAiConnection();
  };
  const codexWatch = (thread: string, at: number) => {
    if (running.has(thread)) return { started: false, already: true, ready: true };
    watch.started.push(thread);
    state(thread, 'connecting', 'Checking the Codex connection.');
    if (watch.fail !== null) setTimeout(() => state(thread, 'failed', watch.fail!), 60);
    if (watch.fail !== null || watch.stuck) return { started: true, ready: false };
    const stop = new AbortController();
    const done = runCodexWatch({
      url: `http://127.0.0.1:${at}`, key: ai, data, thread, signal: stop.signal, log: (l) => logs.push(l), status: (s, text) => state(thread, s, text),
      send: (wake, delivery) => queueCodexWake({ codex: { command: process.execPath, args: ['-e', script, '--'], from: 'test' }, thread, remote: `ws://127.0.0.1:${(app.address() as net.AddressInfo).port}`, signal: stop.signal }, wake, (l) => logs.push(l), delivery),
    }).catch((e: Error) => logs.push(e.message)).finally(() => { running.delete(thread); state(thread, 'stopped', 'Codex notification delivery stopped.'); });
    running.set(thread, { stop, done });
    return { started: true, ready: false };
  };
  const stopWatchers = async () => {
    for (const r of [...running.values()]) { r.stop.abort(); await r.done; }
  };

  const boot = () =>
    startCoreServer({
      engine: w.engine, auth, plugins: new Map([[story.manifest.id, story]]), port: 0, version: '9.8.7', log: (l) => logs.push(l), data, aiConnection: connection, session: { codexWatch },
      phoneTest: { addresses: () => ['192.168.7.7'], host: () => AT, ports: [port, port], checkMs: 40, watchMs: 1500 },
    });
  server = await boot();
  const ends: (() => unknown)[] = [];
  t.after(async () => {
    for (const end of ends) await end();
    await stopWatchers();
    await server.close();
    for (const s of app.clients) s.terminate();
    await new Promise<void>((r) => app.close(() => r()));
    await w.storage.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const api = async (p = '/api/phone', body?: unknown, key = human) =>
    (await (await fetch(`${server.url}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${key}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).json()) as Record<string, any>;
  /** MCP 세션 하나. thread 를 주면 Codex 처럼 도구 호출마다 대화 번호를 싣는다. claude 를 주면 지켜보기 연결까지 있는 Claude Code 대화다. */
  const session = async (o: { thread?: string; claude?: string } = {}) => {
    const client = new Client({ name: o.claude ? 'claude-code' : 'codex-mcp-client', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${ai}`, ...(o.claude ? { 'x-aic-chat': o.claude, 'x-aic-wake': 'inbox', 'x-aic-phone': '1' } : {}) } } });
    await client.connect(transport);
    const stop = new AbortController();
    if (o.claude) await fetch(`${server.url}/api/events?chat=${o.claude}&wake=inbox`, { headers: { authorization: `Bearer ${ai}` }, signal: stop.signal });
    const end = async () => {
      await transport.terminateSession().catch(() => undefined);
      stop.abort();
      await client.close();
    };
    ends.push(end);
    return {
      end,
      call: async (args: Record<string, unknown>, name = 'phone_request') => {
        const r = (await client.callTool({ name, arguments: args, ...(o.thread ? { _meta: { threadId: o.thread } } : {}) })) as { content: { text?: string }[] };
        const text = r.content.map((c) => c.text ?? '').join('\n');
        return text.startsWith('{') ? (JSON.parse(text) as Record<string, any>) : { text };
      },
    };
  };
  return {
    data, logs, codex, watch, queued, api, session, stopWatchers, ai, human,
    get url() { return server.url; },
    on: async () => new TestPhone((await api('/api/phone', { on: true })).code, AT),
    /** 코어와 그 코어가 켠 watcher 를 함께 끄고 다시 켠다. 사이에 between 을 한다. */
    restart: async (between: () => void = () => undefined) => {
      await stopWatchers();
      await server.close();
      between();
      connection.codexWatches = [];
      watch.started = [];
      server = await boot();
    },
    link: path.join(data, 'phone', 'phone-link.json'),
    receiver: () => (JSON.parse(fs.readFileSync(path.join(data, 'phone', 'phone-link.json'), 'utf8')) as { chat: string | null }).chat,
    ask: async (phone: TestPhone, words: string) => {
      const q = requestOf({ words });
      const r = await phone.send('send', { id: q.id }, q.bytes);
      assert.deepEqual([r.status, r.head.state], [200, 'waiting'], JSON.stringify(r.head));
      return q.id;
    },
  };
}

test('등록: 번호를 모르거나 watcher 가 붙지 못한 Codex 는 거절하고 앞의 등록이 남는다. 붙으면 옮기고, Claude Code 로 다시 옮긴다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const phone = await s.on();
  const [mine, claude, codex] = [uuid(1), await s.session({ claude: uuid(1) }), await s.session({ thread: uuid(2) })];
  assert.ok(!(await claude.call({ action: 'register' })).text.includes('always allow'));
  assert.equal(s.receiver(), `claude:${mine}`);
  const kept = async () => {
    assert.equal(s.receiver(), `claude:${mine}`);
    assert.equal((await phone.send('hello')).head.chat, 'ready');
  };

  const unknown = await (await s.session()).call({ action: 'register' });
  assert.equal(unknown.reason, 'phone_codex_unknown');
  assert.match(unknown.summary, /start_work with codex_thread .* Nothing changed/);
  assert.deepEqual(s.watch.started, []);
  await kept();

  s.watch.fail = 'The selected server did not return this conversation.';
  const failed = await codex.call({ action: 'register' });
  assert.equal(failed.reason, 'phone_codex_watch');
  assert.ok(failed.summary.includes('The selected server did not return this conversation. Nothing changed'), failed.summary);
  await kept();
  s.watch.fail = null;
  s.watch.stuck = true;
  assert.match((await codex.call({ action: 'register' })).summary, /still checking the Codex connection/);
  await kept();
  s.watch.stuck = false;

  const done = await codex.call({ action: 'register' });
  assert.match(done.text, /takes the requests of the phone app.*always allow this tool in Codex/s);
  assert.equal(s.receiver(), `codex:${uuid(2)}`);
  assert.equal((await phone.send('hello')).head.chat, 'ready');
  assert.equal((await claude.call({ action: 'read' })).reason, 'phone_not_registered');
  const starts = s.watch.started.length;
  await codex.call({ action: 'register' });
  assert.equal(s.watch.started.length, starts, '이미 켜져 있는 watcher 는 그대로다');

  await claude.call({ action: 'register' });
  assert.equal(s.receiver(), `claude:${mine}`);
  assert.equal((await codex.call({ action: 'read' })).reason, 'phone_not_registered');
  assert.equal((await s.api(`/api/watch-waiting?thread=${uuid(2)}`, undefined, s.ai)).phone, undefined);
});

test('전하기: 등록한 Codex 대화만 사람의 말로 깨우고, 새 세션으로 붙어도 번호가 같으면 읽고 답한다. 세션이 닫혀도 등록은 남고, 다른 대화는 요청이 있는 것도 모른다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const phone = await s.on();
  const [mine, other] = [uuid(2), uuid(3)];
  const first = await s.session({ thread: mine });
  await first.call({ action: 'register' });
  await first.end();
  // 창의 상태가 바뀐 알림(처음 쓴 QR 코드)은 요청과 상관없이 모든 연결에 간다. 요청을 보내기 전에 지나가게 한다
  await phone.send('hello');
  assert.equal((await s.api()).chat, 'ready', '세션이 닫혀도 대화는 끝나지 않았다');
  let heard = '';
  const stop = new AbortController();
  t.after(() => stop.abort());
  const res = await fetch(`${s.url}/api/events?thread=${other}`, { headers: { authorization: `Bearer ${s.ai}` }, signal: stop.signal });
  void (async () => { for await (const part of res.body!.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) heard += part; })().catch(() => undefined);

  const id = await s.ask(phone, 'SECRET 3번을 설명해 줘');
  await until('Codex 에 넣음', () => s.queued().length === 1);
  assert.equal(s.queued()[0][0], mine);
  assert.match(s.queued()[0][1], new RegExp(`^AIC: phone request ${id}\\.\nYour user wrote in the phone app: "SECRET 3번을 설명해 줘"`));
  assert.equal(heard.includes('event: phone'), false);
  assert.equal('phone' in (await s.api(`/api/watch-waiting?thread=${other}&words=1`, undefined, s.ai)), false);
  assert.equal((await s.api(`/api/watch-waiting?thread=${mine}&words=1`, undefined, s.ai)).phone.id, id);
  const stranger = await s.session({ thread: other });
  for (const args of [{ action: 'read', id }, { action: 'answer', id, say: 'x' }, { action: 'fail', id, reason: 'x' }]) assert.equal((await stranger.call(args)).reason, 'phone_not_registered');
  assert.equal((await (await s.session()).call({ action: 'read', id })).reason, 'phone_codex_unknown', '번호를 알리지 않은 새 세션');

  const woken = await s.session({ thread: mine });
  assert.match((await woken.call({ action: 'read', id })).text, new RegExp(`^Phone request ${id}`));
  const answering = woken.call({ action: 'answer', id, say: '답' });
  const seen = async () => (await phone.send('states', { ids: [id] })).head.requests[id];
  await until('답', async () => (await seen()).state === 'answered');
  await phone.send('result', { id, answerNo: 1, applied: true });
  assert.match((await answering).text, /is in the note/);
  const next = await s.ask(phone, '하나 더');
  await until('다음 요청', () => s.queued().length === 2);
  assert.ok(s.queued()[1][1].includes(next));

  assert.ok(!s.logs.join('\n').includes('SECRET'));
  for (const name of fs.readdirSync(s.data).filter((f) => f.startsWith('codex-watch'))) assert.ok(!fs.readFileSync(path.join(s.data, name)).toString('utf8').includes('SECRET'), name);
});

test('코어를 다시 켜면 등록한 Codex 대화의 watcher 도 켜고, 넣은 요청은 다시 넣지 않는다. 연결이 꺼져 있거나 Claude Code 가 받으면 켜지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const phone = await s.on();
  const codex = await s.session({ thread: uuid(2) });
  await codex.call({ action: 'register' });
  const id = await s.ask(phone, '하나');
  await until('넣음', () => s.queued().length === 1);
  await s.restart();
  assert.deepEqual(s.watch.started, [uuid(2)]);
  await until('다시 붙음', async () => (await s.api()).chat === 'ready');
  await wait(500);
  assert.equal(s.queued().length, 1);
  await phone.send('hello');
  await phone.send('cancel', { id });
  await s.ask(phone, '둘');
  await until('다음 요청', () => s.queued().length === 2);

  await s.api('/api/phone', { on: false });
  await s.restart();
  assert.deepEqual(s.watch.started, []);
  await s.api('/api/phone', { on: true });
  assert.deepEqual(s.watch.started, [uuid(2)], '연결을 켜면 켠다');
  // Codex 를 받기 전의 AIC 가 적은 번호는 Claude Code 대화다
  await s.restart(() => fs.writeFileSync(s.link, JSON.stringify({ ...JSON.parse(fs.readFileSync(s.link, 'utf8')), chat: uuid(1) })));
  assert.deepEqual(s.watch.started, []);
  assert.equal((await s.api()).chat, 'away');
  const claude = await s.session({ claude: uuid(1) });
  await until('이어 받음', async () => (await s.api()).chat === 'ready');
  assert.match((await claude.call({ action: 'read' })).text, /^Phone request /);
});

test('상태: watcher 가 멈추면 닿지 않음이고 화면에 곧 알린다. 그동안 온 요청이 watcher 를 다시 켜고, 붙으면 전한다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const phone = await s.on();
  await (await s.session({ thread: uuid(2) })).call({ action: 'register' });
  let events = '';
  const stop = new AbortController();
  t.after(() => stop.abort());
  const res = await fetch(`${s.url}/api/events`, { headers: { authorization: `Bearer ${s.human}` }, signal: stop.signal });
  void (async () => { for await (const part of res.body!.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) events += part; })().catch(() => undefined);
  await s.stopWatchers();
  await until('화면에 알림', () => events.includes('event: phone'));
  assert.equal((await s.api()).chat, 'away');
  assert.equal((await phone.send('hello')).head.chat, 'away');
  await s.ask(phone, '하나');
  await until('넣음', () => s.queued().length === 1);
  assert.equal((await phone.send('hello')).head.chat, 'ready');
});
