// 토론의 백그라운드 참가자(turns/background.ts)를 실제 코어와 MCP 연결과 HTTP 로 지난다. AI 프로그램은 켜지 않는다. 가짜로 켜는 쪽이 받은 주소와 표로 실제 MCP 에
// 붙어 답한다. 언제 켜고 끄는지의 규칙과 시계는 packages/core/src/turns/background.test.ts 가 본다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { newAiConnection } from '../../packages/core/src/host/start-guide.ts';
import { startCore, type RunningCore } from '../../packages/core/src/start.ts';
import { CursorSetting } from '../../packages/core/src/settings/cursor.ts';
import { FileReceiverStore } from '../../packages/core/src/activity/receivers.ts';
import type { BackgroundEnd, BackgroundRunner, BackgroundStart, BackgroundStatus } from '../../packages/core/src/turns/background.ts';
import { RUN_TOOLS } from '../../packages/core/src/turns/background-text.ts';
import { choose } from './start-helper.ts';

process.env.AIC_NO_BROWSER = '1';
const packages = path.resolve(import.meta.dirname, '../../packages');
const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const DONE: BackgroundEnd = { cause: null, note: '' };
const ACCOUNT = 'account-hash-1';

interface Ai {
  client: Client;
  call: (tool: string, args?: Record<string, unknown>) => Promise<any>;
}
interface Run extends BackgroundStart {
  /** 코어가 끄라고 했다. */
  stopped: boolean;
  ended: boolean;
  /** 끝난 것으로 알린다. 한 번만 알린다. */
  end: (e: BackgroundEnd) => void;
}

const connect = async (url: string, key: string, name = 'claude-code', headers: Record<string, string> = {}): Promise<Ai> => {
  const client = new Client({ name, version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${key}`, ...headers } } }));
  return {
    client,
    call: async (tool, args = {}) => {
      const r = (await client.callTool({ name: tool, arguments: args })) as { content: Array<{ text?: string }> };
      const text = r.content.map((c) => c.text ?? '').join('\n');
      return text.startsWith('{') ? JSON.parse(text) : { text };
    },
  };
};
const until = async (what: string, ok: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 150; i += 1) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.fail(what);
};

let seq = 0;
const steps = (title = '글') => [{ op: 'log.add', input: { title, decided: '쓴 글' } }];
/** 백그라운드의 AI 가 하는 일. 읽고 답 하나를 저장한다. */
const answer = async (run: Run, more: Record<string, unknown> = {}) => {
  const ai = await connect(run.url, run.ticket);
  const read = await ai.call('read_changes');
  const base = /base_revision for your text: (\S+?)\./.exec(read.text)?.[1];
  assert.ok(base, read.text);
  const out = await ai.call('apply_operation', { request_id: `bg-${(seq += 1)}`, base_revision: base, steps: steps('답'), turn: { do: 'answer', agree: true }, ...more });
  return { ai, read: read.text as string, out };
};

async function stage(t: TestContext, o: { runner?: boolean; lan?: boolean } = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-background-'));
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-background-folder-')));
  // 사람의 커서에 막히는 것을 보려고, 처음부터 켜져 있는 커서 넘기기를 끈다
  new CursorSetting({ data }).set(false);
  const runs: Run[] = [];
  const status: BackgroundStatus = { engine: 'claude', app: 'Claude Code', ready: true, why: null, pays: 'plan', account: ACCOUNT, models: [{ id: 'opus', name: 'Opus', efforts: ['low', 'high'] }, { id: 'haiku', name: 'Haiku', efforts: ['low'] }], readsFiles: true };
  const codex: BackgroundStatus = { engine: 'codex', app: 'Codex', ready: true, why: null, pays: 'key', account: 'codex-hash-1', models: [{ id: 'gpt-6-sol', name: 'GPT-6-Sol', efforts: ['low', 'medium'], isDefault: true }], readsFiles: false };
  let behave: (run: Run) => Promise<BackgroundEnd> = async (run) => {
    const { ai, out } = await answer(run);
    assert.equal(out.turn?.state, 'running', JSON.stringify(out));
    await ai.client.close();
    return DONE;
  };
  let look: Promise<void> | null = null;
  let lookCodex: Promise<void> | null = null;
  const trouble: unknown[] = [];
  const runner: BackgroundRunner = {
    status: async (engine) => {
      await (engine === 'codex' ? lookCodex ?? look : look);
      return { ...(engine === 'claude' ? status : codex) };
    },
    start: (start, onEnd) => {
      const run: Run = { ...start, stopped: false, ended: false, end: (e) => { if (!run.ended) { run.ended = true; onEnd(e); } } };
      runs.push(run);
      behave(run).then(run.end, (e) => {
        if (!run.stopped) trouble.push(e);
        run.end({ cause: 'other', note: String((e as Error).message).replace(/\s+/g, ' ') });
      });
    },
    stop: (id) => {
      const run = runs.find((r) => r.id === id);
      if (!run) return;
      run.stopped = true;
      run.end(DONE);
    },
    stopAll: async () => {
      for (const run of runs) if (!run.ended) runner.stop(run.id);
    },
  };
  let core: RunningCore;
  const clients = new Set<Client>();
  const watches = new Set<AbortController>();
  const boot = async () => {
    core = await startCore({ port: 0, data, language: 'ko', pluginDirs: [packages], watchCommand: 'aic-test watch', aiConnection: newAiConnection(), ...(o.lan ? { lan: true } : {}), ...(o.runner === false ? {} : { background: runner }), log: () => {}, error: () => {} });
  };
  const down = async () => {
    for (const w of watches) w.abort();
    for (const c of clients) await c.close().catch(() => undefined);
    clients.clear();
    await core.close();
  };
  await boot();
  t.after(async () => {
    await down();
    for (const dir of [data, folder]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    assert.deepEqual(trouble.map(String), [], '백그라운드의 AI 가 뜻밖의 답을 받았다');
  });
  const call = async (p: string, body?: unknown, key = core.keys.human) => {
    const res = await fetch(core.url + p, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, ...((await res.json()) as any) };
  };
  const chat = async (n: number) => {
    const ai = await connect(`${core.url}/mcp`, core.keys.ai, 'claude-code', { 'x-aic-chat': uuid(n) });
    clients.add(ai.client);
    return ai;
  };
  const watch = async (doc: string, n: number) => {
    const stop = new AbortController();
    watches.add(stop);
    const res = await fetch(`${core.url}/api/documents/${doc}/events?chat=${uuid(n)}`, { headers: { authorization: `Bearer ${core.keys.ai}` }, signal: stop.signal });
    void res.text().catch(() => undefined);
  };
  const turns = async (doc: string) => (await call(`/api/documents/${doc}/turns`)).turns;
  const act = async (doc: string, action: string, more: Record<string, unknown> = {}) => {
    const v = await turns(doc);
    return call(`/api/documents/${doc}/turns`, { action, id: v.id, seen: v.seen, pays: { ...v.background?.pays, ...v.background?.now }, ...more });
  };
  const latest = async (doc: string) => (await call(`/api/documents/${doc}/instances`)).latest as string;
  const send = async (who: Ai, doc: string, turn: unknown, more: Record<string, unknown> = {}) =>
    who.call('apply_operation', { document: doc, request_id: `t-${(seq += 1)}`, base_revision: await latest(doc), steps: steps(), turn, ...more });
  const members = async (doc: string) => (await turns(doc)).members as any[];
  return {
    data, folder, runs, status, codex, boot, down, call, chat, watch, turns, act, latest, send, members,
    set behave(f: typeof behave) { behave = f; },
    /** 로그인을 보는 데 걸리는 시간. */
    set look(p: Promise<void> | null) { look = p; },
    set lookCodex(p: Promise<void> | null) { lookCodex = p; },
    get core() { return core; },
  };
}
type Stage = Awaited<ReturnType<typeof stage>>;

const row = (name: string) => ({ name, background: 'Claude Code' });
const codexRow = (name: string, more: Record<string, unknown> = {}) => ({ name, background: 'Codex', ...more });
/** 백그라운드 참가자들로 요청한 토론. */
async function asked(s: Stage, names = ['검토'], turn: Record<string, unknown> = {}) {
  const lead = await s.chat(1);
  const doc = (await choose(s.core.url, s.core.keys.human, await lead.call('create_document', { title: '토론', plugin: 'aic.process-log' }))).documentId as string;
  await s.watch(doc, 1);
  const out = await s.send(lead, doc, { do: 'ask', topic: '주제', after: 'new', words: ['처음 말씀'], members: names, rounds: 2, chats: names.map(row), ...turn });
  return { lead, doc, out };
}
async function started(s: Stage, names = ['검토'], turn: Record<string, unknown> = {}) {
  const a = await asked(s, names, turn);
  assert.equal(a.out.turn?.state, 'waiting', JSON.stringify(a.out));
  await until('시작할 수 있다', async () => (await s.turns(a.doc)).startable);
  const v = await s.act(a.doc, 'start');
  assert.equal(v.turns?.state, 'running', JSON.stringify(v));
  return a;
}
const leadsNow = (s: Stage, doc: string) => until('진행 대화의 차례', async () => (await s.turns(doc)).control.holds);

test('한 토론이 끝까지 돈다: 차례마다 새로 켜고, 폴더와 규칙과 처음 말씀을 받고, 끝난 표는 받지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const reads: string[] = [];
  s.behave = async (run) => {
    const { ai, read, out } = await answer(run);
    reads.push(read);
    assert.equal(out.turn?.state, 'running', JSON.stringify(out));
    await ai.client.close();
    return DONE;
  };
  const { lead, doc, out } = await asked(s, ['검토', '설계'], { folder: s.folder });
  assert.match(out.turn.note, /Background members without a chat window: "검토", "설계"\. They can read only this work and the files in/);
  let v = await s.turns(doc);
  assert.equal(v.folder, s.folder);
  assert.deepEqual(v.background, { runs: 0, most: 4, pays: { claude: 'plan' } });
  assert.deepEqual(v.members.map((m: any) => [m.app, m.joined, m.pasteLine, m.wakeable, m.background]), Array(2).fill(['Claude Code', true, null, true, { app: 'Claude Code', state: 'idle', since: null, runs: 0 }]));
  assert.equal(v.startable, true);
  assert.equal(s.runs.length, 0, '시작하기 전에는 켜지 않는다');
  assert.equal((await s.act(doc, 'start')).turns.state, 'running');
  await leadsNow(s, doc);
  assert.equal(s.runs.length, 2);
  assert.notEqual(s.runs[0].ticket, s.runs[1].ticket);
  for (const run of s.runs) {
    assert.match(run.ticket, /^[0-9a-f]{64}$/);
    assert.equal(run.url, `${s.core.url}/mcp`);
    assert.equal(run.folder, s.folder);
    assert.equal(run.account, ACCOUNT);
    assert.doesNotMatch(run.prompt, /aic watch|start_work|chat before|주제|처음 말씀/);
    assert.ok(run.prompt.includes(s.folder) && run.prompt.includes(doc));
  }
  assert.ok(reads.every((r) => r.includes('처음 말씀')), '맥락을 모두 준다');
  assert.match((await lead.call('read_changes', { document: doc })).text, /Background members without a chat window/);

  assert.equal((await s.send(lead, doc, { do: 'give', to: ['검토', '설계'] })).turn?.state, 'running');
  await leadsNow(s, doc);
  assert.equal(s.runs.length, 4);
  assert.ok(reads.length === 4 && reads.every((r) => r.includes('처음 말씀')), '둘째 차례에도 맥락을 모두 준다');
  v = await s.turns(doc);
  assert.deepEqual(v.background, { runs: 4, most: 4, pays: { claude: 'plan' } });
  const end = await s.send(lead, doc, { do: 'finish', result: { answer: '정했다' } });
  assert.equal(end.turn?.reason, 'agreed', JSON.stringify(end));

  // 끝난 표와 없는 표
  await until('실행이 모두 끝난다', () => s.runs.every((r) => r.ended));
  const mcp = (key: string) => s.call('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }, key);
  for (const key of [s.runs[3].ticket, 'f'.repeat(64)]) assert.equal((await mcp(key)).status, 401);

  // 받는 대화의 파일과 토론의 파일
  const saved = JSON.parse(fs.readFileSync(path.join(s.data, 'receivers.json'), 'utf8'));
  assert.doesNotMatch(JSON.stringify(saved), /run:/);
  assert.equal(new FileReceiverStore(path.join(s.data, 'receivers.json')).read().length, 1);
  for (const file of fs.readdirSync(s.data).filter((f) => f.endsWith('.json'))) for (const run of s.runs) assert.ok(!fs.readFileSync(path.join(s.data, file), 'utf8').includes(run.ticket), file);
});

test('접속과 막기: 정한 도구만 있고, 다른 작업, 다른 화면, core. 조작, 다른 칸을 거절한다. 표는 /api 와 다른 세션에 쓰지 못한다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  let ready!: (run: Run) => void;
  const first = new Promise<Run>((r) => (ready = r));
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  s.behave = async (run) => {
    ready(run);
    await gate;
    return DONE;
  };
  const { lead, doc } = await started(s);
  const run = await first;
  const other = (await choose(s.core.url, s.core.keys.human, await lead.call('create_document', { title: '다른 작업', plugin: 'aic.process-log' }))).documentId as string;
  const chatsBefore = (await s.call(`/api/documents/${doc}/turn-chats`)).chats.length;
  const connections = await s.call('/api/start-guide');
  assert.equal(connections.ok, true);

  const ai = await connect(run.url, run.ticket);
  const tools = (await ai.client.listTools()).tools;
  assert.deepEqual(tools.map((x) => x.name).sort(), [...RUN_TOOLS].sort());
  assert.ok(tools.every((x) => !('tip' in (x.inputSchema.properties ?? {}))));
  assert.doesNotMatch(ai.client.getInstructions()!, /start_work|aic watch/);
  const read = await ai.call('read_changes');
  assert.doesNotMatch(read.text, /watch is not running|start_work/);
  const base = /base_revision for your text: (\S+?)\./.exec(read.text)![1];
  const described = await ai.call('describe_document', { document: doc });
  assert.equal(described.work_folder, undefined);
  assert.equal(described.watch_off, undefined);
  for (const tool of ['read_changes', 'read_concept', 'describe_document', 'read_content', 'read_image']) {
    const out = await ai.call(tool, { document: other, ...(tool === 'read_content' ? { ref: 'x', record: 'x', id: 'x', instance: 'p1' } : {}) });
    if (tool === 'read_content') assert.notEqual(out.ok, true);
    else assert.equal(out.reason, 'run_not_allowed', `${tool}: ${JSON.stringify(out).slice(0, 200)}`);
  }
  assert.match((await ai.call('read_tool_guide', { tools: ['apply_operation'] })).text, /turn: \{ do: "answer", agree\? \}/);
  assert.doesNotMatch((await ai.call('read_tool_guide')).text, /joint_work/);

  const before = await s.latest(doc);
  const apply = (more: Record<string, unknown>) => ai.call('apply_operation', { request_id: `no-${(seq += 1)}`, base_revision: base, steps: steps(), turn: { do: 'answer' }, ...more });
  for (const more of [
    { document: other },
    { instance: 'p99' },
    { steps: [{ op: 'core.memo.add', input: { text: 'x' } }] },
    { steps: [...steps(), { op: 'core.question.add', input: { text: 'x' } }] },
    { human_words: '사람의 말' },
    { resolves: ['c1'] },
    { chosen_by_human: 'x' },
    { selection: 'sel1' },
    { artifact: { id: 'a1' } },
    { turn: undefined },
    { turn: { do: 'give', to: ['검토'] } },
    { turn: { do: 'finish', result: { answer: 'x' } } },
    { turn: { do: 'ask', topic: 'x', members: ['가'] } },
    { turn: { do: 'answer', changed: [] } },
  ]) {
    const out = await apply(more);
    assert.equal(out.reason, 'run_not_allowed', JSON.stringify([more, out]));
  }
  assert.equal(await s.latest(doc), before, '아무것도 바뀌지 않았다');

  // 표는 MCP 에만
  for (const p of ['/api/documents', `/api/documents/${doc}/turns`, '/api/start-guide']) assert.equal((await s.call(p, undefined, run.ticket)).status, 401, p);
  // 세션은 연 것으로만
  const session = (ai.client.transport as StreamableHTTPClientTransport).sessionId!;
  const borrow = await fetch(run.url, { method: 'POST', headers: { authorization: `Bearer ${s.core.keys.ai}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': session }, body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }) });
  assert.equal(borrow.status, 403);
  const mine = (lead.client.transport as StreamableHTTPClientTransport).sessionId!;
  const steal = await fetch(run.url, { method: 'POST', headers: { authorization: `Bearer ${run.ticket}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': mine }, body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }) });
  assert.equal(steal.status, 403);

  // 다른 대화의 상태를 바꾸지 않는다
  const chats = await s.call(`/api/documents/${doc}/turn-chats`);
  assert.equal(chats.chats.length, chatsBefore);
  assert.deepEqual(chats.background, [s.status, s.codex].map(({ account: _, ...c }) => c));
  assert.doesNotMatch(JSON.stringify(chats), /account/);
  const receiver = await s.call(`/api/documents/${doc}/receiver`);
  assert.equal(receiver.chats.length, 1, JSON.stringify(receiver));
  assert.deepEqual(await s.call('/api/start-guide'), connections);

  // 실행이 끝나면 세션도 닫힌다
  const ok = await apply({});
  assert.equal(ok.turn?.state, 'running', JSON.stringify(ok));
  go();
  await until('세션이 닫힌다', async () => ai.call('read_changes').then(() => false, () => true));
});

test('이 컴퓨터의 연결이 아니면 표를 받지 않는다: 내부망 주소로 붙으면 401 이다', { timeout: 60_000 }, async (t) => {
  // 이 컴퓨터의 192.168 주소로 붙으면 코어에게는 127.0.0.1 이 아닌 곳에서 온 연결이다
  const address = Object.values(os.networkInterfaces()).flat().find((a) => a?.family === 'IPv4' && !a.internal && a.address.startsWith('192.168.'))?.address;
  if (!address) return t.skip('이 컴퓨터에 192.168 주소가 없다');
  const s = await stage(t, { lan: true });
  s.behave = () => new Promise(() => {});
  await started(s);
  await until('켰다', () => s.runs.length === 1);
  const init = (host: string) => fetch(`http://${host}:${new URL(s.core.url).port}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${s.runs[0].ticket}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }),
  });
  assert.deepEqual([(await init('127.0.0.1')).status, (await init(address)).status], [200, 401]);
});

test('make 와 함께는 거절하고, folder 는 백그라운드 참가자가 있을 때만 받고, 켤 수 없으면 까닭을 말한다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const make = await asked(s, ['검토'], { make: {} });
  assert.equal(make.out.reason, 'turn_background_make', JSON.stringify(make.out));
  const { lead, doc } = make;
  const ask = (turn: Record<string, unknown>) => s.send(lead, doc, { do: 'ask', topic: '주제', after: 'new', words: ['처음 말씀'], members: ['검토', '설계'], ...turn });
  assert.equal((await ask({ folder: s.folder })).reason, 'turn_folder');
  assert.equal((await ask({ chats: [row('검토')], folder: 'relative/folder' })).reason, 'turn_folder');
  assert.equal((await ask({ chats: [row('검토')], folder: s.data })).reason, 'turn_folder', 'AIC 의 데이터 폴더');
  assert.equal((await ask({ chats: [{ name: '검토' }] })).ok, false);
  assert.equal((await ask({ chats: [{ ...row('검토'), open: true }] })).ok, false);
  assert.equal((await ask({ chats: [{ name: '검토', chat: 'Codex', background: 'Claude Code' }] })).ok, false);
  Object.assign(s.status, { ready: false, why: 'signed_out' });
  const missing = await ask({ chats: [row('검토')] });
  assert.equal(missing.reason, 'turn_background_missing');
  assert.match(missing.summary, /not signed in/);
  assert.equal(await s.turns(doc), null, '아무 요청도 남지 않았다');
  Object.assign(s.status, { ready: true, why: null });

  assert.equal((await ask({})).turn?.state, 'waiting');
  const seen = (await s.turns(doc)).seen;
  let v = await s.act(doc, 'assign', { member: '검토', background: 'claude' });
  assert.equal(v.turns.members[0].background.state, 'idle', JSON.stringify(v));
  assert.notEqual(v.turns.seen, seen);
  assert.equal(v.turns.folder, null);
  const folded = await s.send(lead, doc, { do: 'change', folder: s.folder }, { steps: [] });
  assert.match(folded.turn.note, /changed: folder/);
  v = await s.turns(doc);
  assert.equal(v.folder, s.folder);
  assert.equal(v.touched.folder, 1);
  assert.equal((await s.send(lead, doc, { do: 'change', make: {} }, { steps: [] })).reason, 'turn_background_make');
  // 파일을 읽는 참가자가 없으면 폴더도 없다
  v = await s.act(doc, 'assign', { member: '검토', background: 'codex' });
  assert.deepEqual([v.turns.members[0].app, 'folder' in v.turns], ['Codex', false]);
  const alone = await s.send(lead, doc, { do: 'change', folder: s.folder }, { steps: [] });
  assert.equal(alone.reason, 'turn_folder');
  assert.match(alone.summary, /background Codex reads no files/);
  await s.act(doc, 'assign', { member: '설계', background: 'codex' });
  await until('시작할 수 있다', async () => (await s.turns(doc)).startable);
  assert.equal((await s.act(doc, 'start', { setup: { jobs: [], folder: s.folder } })).reason, 'turn_folder');
  // 다시 부른 역할은 대화의 것이 된다
  await s.send(lead, doc, { do: 'change', chats: [{ name: '검토', chat: '없는 대화' }, row('설계')] }, { steps: [] });
  v = await s.turns(doc);
  assert.deepEqual(v.members.map((m: any) => [m.name, m.joined, m.background?.state]), [['검토', false, undefined], ['설계', true, 'idle']]);
  await s.act(doc, 'assign', { member: '검토', background: 'claude' });
  Object.assign(s.status, { ready: false, why: 'missing' });
  assert.equal((await s.act(doc, 'start')).reason, 'turn_background_missing', '누를 때 다시 본다');
  Object.assign(s.status, { ready: true, why: null });
  s.behave = () => new Promise(() => {});
  v = await s.act(doc, 'start', { setup: { jobs: [], folder: '' } });
  assert.equal(v.turns.folder, null, '사람이 폴더를 뺐다');
  await until('켠다', () => s.runs.length === 2);
  assert.ok(s.runs.every((r) => r.folder === null && /cannot read any files/.test(r.prompt)));
  // 멈추면 실행이 남지 않는다
  await s.act(doc, 'stop');
  assert.ok(s.runs.every((r) => r.stopped));

  const off = await stage(t, { runner: false });
  assert.equal((await asked(off)).out.reason, 'turn_background_missing');
});

test('창이 보인 것과 다른 요금으로는 시작하지도 다시 하지도 않는다. 그것을 보이지 못하는 옛 화면으로도 시작하지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  s.behave = async () => ({ cause: 'account', note: '' });
  const { doc } = await asked(s);
  await until('시작할 수 있다', async () => (await s.turns(doc)).startable);
  for (const pays of [undefined, 'plan', null, {}, { codex: 'plan' }]) assert.equal((await s.act(doc, 'start', { pays })).reason, 'turn_make_unseen');
  const shown = await s.turns(doc);
  assert.deepEqual(shown.background.pays, { claude: 'plan' });
  Object.assign(s.status, { pays: 'key', account: 'account-hash-2' });
  const start = (v: any) => s.call(`/api/documents/${doc}/turns`, { action: 'start', id: v.id, seen: v.seen, pays: v.background.pays });
  assert.equal((await start(shown)).reason, 'turn_changed');
  let v = await s.turns(doc);
  assert.deepEqual([v.state, v.background.pays, s.runs.length], ['waiting', { claude: 'key' }, 0]);
  Object.assign(s.status, { pays: 'plan', account: ACCOUNT });
  await s.act(doc, 'start');
  assert.equal((await s.act(doc, 'start')).turns?.state, 'running');

  await until('멈췄다', async () => (await s.members(doc))[0].background.state === 'failed');
  assert.deepEqual((await s.turns(doc)).background, { runs: 1, most: 2, pays: { claude: 'plan' } });
  Object.assign(s.status, { pays: 'key', account: 'account-hash-2' });
  assert.equal((await s.act(doc, 'retry', { member: '검토' })).reason, 'turn_changed');
  v = await s.turns(doc);
  assert.deepEqual(v.background, { runs: 1, most: 2, pays: { claude: 'plan' }, now: { claude: 'key' } }, '누르기 전에 볼 수 있다');
  assert.equal(s.runs.length, 1);
  s.behave = () => new Promise(() => {});
  assert.deepEqual((await s.act(doc, 'retry', { member: '검토' })).turns.background, { runs: 2, most: 2, pays: { claude: 'key' } });
  assert.equal(s.runs[1].account, 'account-hash-2');
});

test('로그인을 보는 동안에도 열린 대화의 목록은 바로 온다. 켤 수 있게 되면 화면에 알린다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { doc } = await asked(s);
  const chats = () => s.call(`/api/documents/${doc}/turn-chats`);
  Object.assign(s.status, { ready: false, why: 'signed_out' });
  await chats();
  await until('시작할 수 없다', async () => !(await s.turns(doc)).startable);

  let seen = '';
  const stop = new AbortController();
  t.after(() => stop.abort());
  const res = await fetch(`${s.core.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${s.core.keys.human}` }, signal: stop.signal });
  const reader = res.body!.getReader();
  void (async () => { for (let r = await reader.read(); !r.done; r = await reader.read()) seen += Buffer.from(r.value).toString('utf8'); })().catch(() => undefined);
  await new Promise((r) => setTimeout(r, 200));
  seen = '';
  let done!: () => void;
  s.look = new Promise((r) => (done = r));
  // 목록이 그것을 기다리면 멈춰 있지 않고 아래에서 틀린 것으로 나온다
  const late = setTimeout(done, 3000);
  t.after(() => clearTimeout(late));
  Object.assign(s.status, { ready: true, why: null });
  assert.equal((await chats()).background[0].why, 'signed_out', '기다리지 않고 앞에 본 것을 준다');
  assert.doesNotMatch(seen, /turn/);
  done();
  await until('알린다', () => /turn/.test(seen));
  assert.equal((await s.turns(doc)).startable, true);
});

test('커서 때문에 거절된 것은 실패가 아니다: 끝나기 앞이나 뒤에 커서가 비면 다시 켠다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  for (const freed of ['after', 'before'] as const) {
    s.runs.length = 0;
    let doc = '';
    const take = () => s.call(`/api/documents/${doc}/cursor`, { action: 'edit' });
    const free = () => s.call(`/api/documents/${doc}/cursor`, { action: 'done' });
    let ends!: () => void;
    const held = new Promise<void>((r) => (ends = r));
    s.behave = async (run) => {
      const n = s.runs.length;
      if (n === 1) {
        const taken = await take();
        assert.equal(taken.ok, true, JSON.stringify(taken));
      }
      const { ai, out } = await answer(run);
      await ai.client.close();
      if (n === 1) {
        assert.equal(out.reason, 'cursor_with_person', JSON.stringify(out));
        await held;
      } else assert.equal(out.turn?.state, 'running', JSON.stringify(out));
      return DONE;
    };
    const lead = await s.chat(1);
    doc = (await choose(s.core.url, s.core.keys.human, await lead.call('create_document', { title: `토론 ${freed}`, plugin: 'aic.process-log' }))).documentId as string;
    await s.watch(doc, 1);
    await s.send(lead, doc, { do: 'ask', topic: '주제', after: 'new', words: ['처음 말씀'], members: ['검토'], chats: [row('검토')] });
    await until('시작할 수 있다', async () => (await s.turns(doc)).startable);
    await s.act(doc, 'start');
    await until('커서를 기다린다', async () => (await s.members(doc))[0].background.state === 'waiting');
    if (freed === 'before') {
      await free();
      assert.equal((await s.members(doc))[0].background.state, 'running', '아직 도는 실행이 있어 새로 켜지 않는다');
      assert.equal(s.runs.length, 1);
      ends();
    } else {
      ends();
      await until('실행이 끝났다', () => s.runs[0].ended);
      await new Promise((r) => setTimeout(r, 100));
      assert.equal((await s.members(doc))[0].background.state, 'waiting');
      assert.equal(s.runs.length, 1, '커서가 빌 때까지 켜지 않는다');
      await free();
    }
    await leadsNow(s, doc);
    assert.equal(s.runs.length, 2);
    const [m] = await s.members(doc);
    assert.deepEqual([m.background.state, m.background.cause, m.answers], ['idle', undefined, 1]);
    await s.act(doc, 'stop');
  }
});

test('두 번 실패하면 멈추고 [다시 하기] 로 이어 간다. 한도는 한 번에 멈춘다. 원격 사람은 상태만 본다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  s.behave = async () => ({ cause: null, note: '저장하지 못했다' });
  const { doc } = await started(s);
  await until('멈췄다', async () => (await s.members(doc))[0].background.state === 'failed');
  assert.equal(s.runs.length, 2);
  assert.match(s.runs[1].prompt, /An earlier run for this same turn ended without saving/);
  assert.doesNotMatch(s.runs[0].prompt, /An earlier run/);
  assert.deepEqual((await s.members(doc))[0].background, { app: 'Claude Code', state: 'failed', since: null, runs: 2, cause: 'other', note: '저장하지 못했다' });
  // 사용자가 AI 에게 시켜도 AI 는 다시 켜지 못한다
  const v = await s.turns(doc);
  assert.equal((await s.call(`/api/documents/${doc}/turns`, { action: 'retry', id: v.id, member: '검토' }, s.core.keys.ai)).error, 'PERMISSION_DENIED');

  s.behave = async () => ({ cause: 'limit', note: '' });
  Object.assign(s.status, { account: 'account-hash-2' });
  await s.act(doc, 'retry', { member: '검토' });
  await until('한도로 멈췄다', async () => (await s.members(doc))[0].background.cause === 'limit');
  assert.equal(s.runs.length, 3);
  assert.equal(s.runs[2].account, 'account-hash-2', '[다시 하기] 는 지금의 로그인으로 이어 간다');

  s.behave = async (run) => {
    await (await answer(run)).ai.client.close();
    return DONE;
  };
  assert.equal((await s.act(doc, 'retry', { member: '검토' })).ok, true);
  await leadsNow(s, doc);
  const [m] = await s.members(doc);
  assert.deepEqual([m.background.state, m.background.cause, m.background.runs, m.answers], ['idle', undefined, 4, 1]);
  assert.equal((await s.act(doc, 'retry', { member: '검토' })).reason, 'turn_not_failed');
});

test('코어를 다시 켜면 이어지고, 앞 코어의 실행은 남지 않고, 그 끝은 실패가 아니다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  s.behave = () => new Promise(() => {});
  const { doc } = await started(s, ['검토'], { folder: s.folder });
  await until('켰다', () => s.runs.length === 1);
  const old = s.runs[0];
  await s.down();
  assert.equal(old.stopped, true);
  const kept = JSON.parse(fs.readFileSync(path.join(s.data, 'turns.json'), 'utf8')).exchanges[0].members[0];
  assert.deepEqual([kept.run.failed, kept.run.starts, kept.turn !== null], [undefined, 1, true]);
  let read = '';
  s.behave = async (run) => {
    const a = await answer(run);
    read = a.read;
    await a.ai.client.close();
    return DONE;
  };
  await s.boot();
  await leadsNow(s, doc);
  assert.equal(s.runs.length, 2);
  assert.deepEqual([s.runs[1].folder, s.runs[1].account], [s.folder, ACCOUNT]);
  assert.match(s.runs[1].prompt, /An earlier run for this same turn ended without saving/);
  assert.match(read, /처음 말씀/);
  assert.doesNotMatch(fs.readFileSync(path.join(s.data, 'receivers.json'), 'utf8'), /run:/);
  assert.equal((await s.call(`/api/documents/${doc}/receiver`)).ok, true);
  // 휴지통으로 가면 남지 않는다
  s.behave = () => new Promise(() => {});
  const lead = await s.chat(1);
  await s.send(lead, doc, { do: 'give', to: ['검토'] });
  await until('다시 켰다', () => s.runs.length === 3);
  assert.equal((await fetch(`${s.core.url}/api/documents/${doc}/trash`, { method: 'POST', headers: { authorization: `Bearer ${s.core.keys.human}`, 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) })).ok, true);
  await until('껐다', () => s.runs[2].stopped);
});

test('모델과 강도: AI 와 사람이 고른 것이 저장되고 실행기에 가고, 틀린 것은 있는 것을 모두 적어 거절하고, 시작할 때 다시 본다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  s.behave = () => new Promise(() => {});
  const wrong = await asked(s, ['검토'], { chats: [codexRow('검토', { model: 'gpt-9' })] });
  const { lead, doc } = wrong;
  assert.equal(wrong.out.reason, 'turn_background_model', JSON.stringify(wrong.out));
  assert.match(wrong.out.summary, /no model "gpt-9".*GPT-6-Sol \(gpt-6-sol\), the default: effort low, medium/);
  assert.equal(await s.turns(doc), null, '아무 요청도 남지 않았다');
  const ask = (chats: unknown[]) => s.send(lead, doc, { do: 'ask', topic: '주제', after: 'new', words: ['처음 말씀'], members: ['검토', '설계'], rounds: 2, chats });
  assert.match((await ask([{ name: '검토', chat: 'Codex', model: 'gpt-6-sol' }])).summary, /model and effort in chats go only with background/);
  const out = await ask([codexRow('검토', { model: 'GPT 6 Sol', effort: 'Medium' }), row('설계')]);
  assert.equal(out.turn?.state, 'waiting', JSON.stringify(out));
  const picked = async () => (await s.members(doc)).map((m) => [m.app, m.background.app, m.background.model, m.background.effort]);
  assert.deepEqual(await picked(), [['Codex', 'Codex', 'gpt-6-sol', 'medium'], ['Claude Code', 'Claude Code', undefined, undefined]]);

  // 사람이 고르면 통째로 바뀌고, 그 앞에 그린 창으로는 시작하지 못한다
  const before = await s.turns(doc);
  assert.equal((await s.act(doc, 'assign', { member: '설계', background: 'claude', model: 'opus', effort: 'medium' })).reason, 'turn_background_model');
  assert.equal((await s.act(doc, 'assign', { member: '설계', background: 'claude', model: 5 })).ok, false);
  assert.equal((await s.act(doc, 'assign', { member: '설계', background: 'other' })).ok, false);
  assert.equal((await s.act(doc, 'assign', { member: '설계', background: 'claude', model: 'opus', effort: 'high' })).ok, true);
  assert.equal((await s.act(doc, 'start', { seen: before.seen })).reason, 'turn_changed');
  assert.equal((await s.act(doc, 'assign', { member: '검토', background: 'codex', effort: 'low' })).ok, true);
  assert.deepEqual(await picked(), [['Codex', 'Codex', undefined, 'low'], ['Claude Code', 'Claude Code', 'opus', 'high']]);

  // 그사이 모델이 없어졌으면 다시 고르게 한다
  const { models } = s.status;
  s.status.models = models.filter((m) => m.id !== 'opus');
  assert.equal((await s.act(doc, 'start')).reason, 'turn_background_model');
  s.status.models = models;
  await until('시작할 수 있다', async () => (await s.turns(doc)).startable);
  assert.equal((await s.act(doc, 'start')).turns?.state, 'running');
  await until('켰다', () => s.runs.length === 2);
  const sent = () => s.runs.map((r) => [r.engine, r.model, r.effort, r.account]).sort();
  assert.deepEqual(sent(), [['claude', 'opus', 'high', ACCOUNT], ['codex', null, 'low', 'codex-hash-1']]);
  // 원격 사람에게는 상태만 주고 모델과 강도는 주지 않는다
  const phone = await s.call('/api/participants', { kind: 'human', name: '휴대폰' });
  assert.equal((await s.call(`/api/documents/${doc}/participants`, { participant: phone.participant.id, allowed: true })).ok, true);
  assert.deepEqual((await s.call(`/api/documents/${doc}/turns`, undefined, phone.key)).turns.background, [{ name: '검토', app: 'Codex', state: 'running' }, { name: '설계', app: 'Claude Code', state: 'running' }]);
  // 코어를 다시 켜도 그대로다
  await s.down();
  s.runs.length = 0;
  await s.boot();
  await until('다시 켰다', () => s.runs.length === 2);
  assert.deepEqual(sent(), [['claude', 'opus', 'high', ACCOUNT], ['codex', null, 'low', 'codex-hash-1']]);
  assert.deepEqual(await picked(), [['Codex', 'Codex', undefined, 'low'], ['Claude Code', 'Claude Code', 'opus', 'high']]);
});

test('AI 가 요청을 고칠 때 모델과 강도 가운데 하나만 적으면 다른 것은 남는다. 빈 글은 기본값이고, 새 모델에 없는 강도는 기본값이 된다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  s.codex.models.push({ id: 'gpt-5-luna', name: 'GPT-5-Luna', efforts: ['low'] });
  const { lead, doc, out } = await asked(s, ['검토'], { chats: [codexRow('검토', { model: 'gpt-6-sol', effort: 'medium' })] });
  assert.equal(out.turn?.state, 'waiting', JSON.stringify(out));
  const change = async (more: Record<string, unknown>, chats: unknown[] = [codexRow('검토', more)]) => {
    const r = await s.send(lead, doc, { do: 'change', chats }, { steps: [] });
    const [m] = await s.members(doc);
    return [r.reason, m.background.app, m.background.model, m.background.effort];
  };
  assert.deepEqual(await change({ effort: 'low' }), [undefined, 'Codex', 'gpt-6-sol', 'low']);
  assert.deepEqual(await change({}), [undefined, 'Codex', 'gpt-6-sol', 'low']);
  assert.deepEqual(await change({ model: 'gpt-5-luna' }), [undefined, 'Codex', 'gpt-5-luna', 'low']);
  assert.deepEqual(await change({ effort: 'medium' }), ['turn_background_model', 'Codex', 'gpt-5-luna', 'low'], '남는 모델에 없는 강도');
  assert.deepEqual(await change({ model: '', effort: 'medium' }), [undefined, 'Codex', undefined, 'medium']);
  assert.deepEqual(await change({ model: 'gpt-5-luna' }), [undefined, 'Codex', 'gpt-5-luna', undefined]);
  assert.deepEqual(await change({}, [{ ...row('검토'), effort: 'high' }]), [undefined, 'Claude Code', undefined, 'high'], '프로그램을 바꾸면 처음부터다');
  assert.deepEqual(await change({}, [{ ...row('검토'), effort: '' }]), [undefined, 'Claude Code', undefined, undefined]);
});

test('Codex 가 답하지 않아도 Claude Code 만 있는 토론은 요청하고 고르고 시작하고 다시 한다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  s.lookCodex = new Promise(() => {});
  s.behave = async () => ({ cause: 'limit', note: '' });
  const { doc, out } = await asked(s);
  assert.equal(out.turn?.state, 'waiting', JSON.stringify(out));
  assert.equal((await s.act(doc, 'assign', { member: '검토', background: 'claude', model: 'opus' })).ok, true);
  assert.deepEqual((await s.call(`/api/documents/${doc}/turn-chats`)).background.map((b: any) => b.why), [null, 'checking']);
  assert.equal((await s.act(doc, 'start')).turns?.state, 'running');
  await until('멈췄다', async () => (await s.members(doc))[0].background.state === 'failed');
  assert.equal((await s.members(doc))[0].background.modelName, 'Opus');
  s.behave = () => new Promise(() => {});
  assert.equal((await s.act(doc, 'retry', { member: '검토' })).ok, true);
  await until('다시 켰다', () => s.runs.length === 2);
});

test('한 토론에 두 프로그램: 폴더는 Claude Code 만 읽고, 값을 내는 방법과 로그인을 따로 보고, 한쪽의 로그인이 다른 쪽을 막지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  s.behave = async (run) => (run.engine === 'codex' ? { cause: 'account', note: '' } : new Promise(() => {}));
  const { doc, out } = await asked(s, ['검토', '설계'], { chats: [row('검토'), codexRow('설계')], folder: s.folder });
  assert.ok(out.turn.note.includes(`"검토" also the files in ${s.folder}, and "설계" no files`), out.turn.note);
  let v = await s.turns(doc);
  assert.deepEqual([v.folder, v.background.pays], [s.folder, { claude: 'plan', codex: 'key' }]);
  // 한쪽만 보인 화면으로도, 한쪽의 요금이 달라졌거나 로그인이 없어도 시작하지 않는다
  assert.equal((await s.act(doc, 'start', { pays: { claude: 'plan' } })).reason, 'turn_make_unseen');
  assert.equal((await s.act(doc, 'start', { pays: { claude: 'plan', codex: 'plan' } })).reason, 'turn_changed');
  Object.assign(s.codex, { ready: false, why: 'signed_out' });
  const signedOut = await s.act(doc, 'start');
  assert.equal(signedOut.reason, 'turn_background_missing');
  assert.match(JSON.stringify(signedOut), /cannot run Codex/);
  v = await s.turns(doc);
  assert.deepEqual(v.members.map((m: any) => m.note), [null, 'background_signed_out']);
  Object.assign(s.codex, { ready: true, why: null });
  await s.call(`/api/documents/${doc}/turn-chats`);
  await until('시작할 수 있다', async () => (await s.turns(doc)).startable);
  assert.equal((await s.act(doc, 'start')).turns?.state, 'running');
  await until('Codex 만 멈췄다', async () => (await s.members(doc))[1].background.state === 'failed');
  assert.deepEqual(s.runs.map((r) => [r.engine, r.folder, r.account]).sort(), [['claude', s.folder, ACCOUNT], ['codex', null, 'codex-hash-1']]);
  assert.match(s.runs.find((r) => r.engine === 'codex')!.prompt, /You cannot read any files/);

  // 다시 하기는 그 프로그램의 것만 본다. 다른 쪽의 로그인과 요금이 바뀌어도 된다
  Object.assign(s.status, { pays: 'key', ready: false, why: 'signed_out' });
  Object.assign(s.codex, { pays: 'plan', account: 'codex-hash-2' });
  const { pays } = (await s.turns(doc)).background;
  assert.equal((await s.act(doc, 'retry', { member: '설계', pays: { codex: 'key' } })).reason, 'turn_make_unseen');
  assert.equal((await s.act(doc, 'retry', { member: '설계', pays })).reason, 'turn_changed');
  v = await s.turns(doc);
  assert.deepEqual([v.background.pays, v.background.now], [{ claude: 'plan', codex: 'key' }, { codex: 'plan' }]);
  s.behave = () => new Promise(() => {});
  v = (await s.act(doc, 'retry', { member: '설계' })).turns;
  assert.deepEqual([v.background.pays, v.background.now], [{ claude: 'plan', codex: 'plan' }, undefined]);
  assert.equal(s.runs.at(-1)!.account, 'codex-hash-2');
  const kept = JSON.parse(fs.readFileSync(path.join(s.data, 'turns.json'), 'utf8')).exchanges[0].logins;
  assert.deepEqual(kept, { claude: { account: ACCOUNT, pays: 'plan' }, codex: { account: 'codex-hash-2', pays: 'plan' } });
});
