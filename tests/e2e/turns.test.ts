// 여러 AI 대화가 번갈아 쓰기(turn-taking.md)를 실제 코어와 MCP 연결과 HTTP 로 지난다. 대화를 가리는 번호, 사람만 누르는 시작, 함께 답하기, 커서 돌려주기,
// 깨우는 글의 재료(/waiting), Codex 의 watcher 켜기, 다시 켜기를 본다. 차례와 시간의 규칙은 packages/core/src/turns/turns.test.ts 가 가짜 시계로 본다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallContext } from '@aic/plugin-sdk';
import type { AiConnection } from '../../packages/core/src/host/start-guide.ts';
import { newAiConnection } from '../../packages/core/src/host/start-guide.ts';
import { Reads } from '../../packages/core/src/reads/reads.ts';
import { PluginRunner } from '../../packages/core/src/runner/runner.ts';
import { startCore, type RunningCore } from '../../packages/core/src/start.ts';
import { turnWakeText } from '../../packages/core/src/turns/text.ts';
import { CursorSetting } from '../../packages/core/src/settings/cursor.ts';
import { choose } from './start-helper.ts';

process.env.AIC_NO_BROWSER = '1';
const packages = path.resolve(import.meta.dirname, '../../packages');
const WATCH = 'aic-test watch --port 1';
const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const CONTROL = uuid(1);
const TEXT = '다른 AI 가 쓴 글';
const TOPIC = '모바일 앱을 만들 것인가';

interface Ai {
  client: Client;
  call: (tool: string, args: Record<string, unknown>, meta?: Record<string, unknown>) => Promise<any>;
}

/** 시험의 코어 하나. 데이터 폴더를 지니고 다시 켤 수 있다. 여는 것은 모두 시험이 끝날 때 닫는다. */
async function stage(t: TestContext) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-turns-'));
  // 사람의 커서에 막히는 것을 보는 시험이라, 처음부터 켜져 있는 커서 넘기기를 끈다(cursor.md 6절 8번)
  new CursorSetting({ data }).set(false);
  const opened: string[] = [];
  const watched: string[] = [];
  let connection: AiConnection;
  let core: RunningCore;
  const clients = new Set<Client>();
  const watches = new Set<AbortController>();
  const boot = async () => {
    connection = newAiConnection();
    core = await startCore({
      port: 0,
      data,
      language: 'ko',
      pluginDirs: [packages],
      watchCommand: WATCH,
      titleFolders: { claude: path.join(data, 'apps', 'claude'), codex: path.join(data, 'apps', 'codex') },
      aiConnection: connection,
      openScreen: (url) => (opened.push(url), true),
      codexWatch: (thread) => {
        const already = connection.codexWatches?.some((w) => w.thread === thread) ?? false;
        watched.push(thread);
        if (!already) connection.codexWatches = [...(connection.codexWatches ?? []), { thread, status: 'ready', note: '' }];
        return { started: !already, already, ready: true };
      },
      log: () => {},
      error: () => {},
    });
  };
  const down = async () => {
    for (const w of watches) w.abort();
    watches.clear();
    for (const c of clients) await c.close().catch(() => undefined);
    clients.clear();
    await core.close();
  };
  await boot();
  t.after(async () => {
    await down();
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const http = async (p: string, body?: unknown, key = core.keys.human) => {
    const res = await fetch(core.url + p, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, ...((await res.json()) as any) };
  };
  const ai = async (name: string, headers: Record<string, string> = {}, key = core.keys.ai): Promise<Ai> => {
    const client = new Client({ name, version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}`, ...headers } } }));
    clients.add(client);
    return {
      client,
      call: async (tool, args, meta) => {
        const r = (await client.callTool({ name: tool, arguments: args, ...(meta ? { _meta: meta } : {}) })) as { content: Array<{ text?: string }> };
        const text = r.content.map((c) => c.text ?? '').join('\n');
        return text.startsWith('{') ? JSON.parse(text) : { text };
      },
    };
  };
  const claude = (n: number) => ai('claude-code', { 'x-aic-chat': uuid(n) });
  const work = async (who: Ai, title = '토론') => (await choose(core.url, core.keys.human, await who.call('create_document', { title, plugin: 'aic.process-log' }))).documentId;
  /** 그 대화의 aic watch 처럼 알림을 듣는다. 온 알림의 종류를 모은다. */
  const watch = async (doc: string, query: string, key = core.keys.ai) => {
    const stop = new AbortController();
    watches.add(stop);
    const heard: string[] = [];
    const res = await fetch(`${core.url}/api/documents/${doc}/events${query}`, { headers: { authorization: `Bearer ${key}` }, signal: stop.signal });
    const reader = res.body!.getReader();
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        for (const m of Buffer.from(value).toString().matchAll(/^event: (\S+)/gm)) heard.push(m[1]);
      }
    })().catch(() => undefined);
    return { heard, stop: () => stop.abort() };
  };
  const waiting = (doc: string, query: string) => http(`/api/documents/${doc}/waiting${query}`, undefined, core.keys.ai);
  const latest = async (doc: string) => (await http(`/api/documents/${doc}/instances`)).latest as string;
  const holder = async (doc: string) => (await http(`/api/documents/${doc}/instances`)).cursor?.holder ?? null;
  const turns = async (doc: string) => (await http(`/api/documents/${doc}/turns`)).turns;
  const act = async (doc: string, action: string, more: Record<string, unknown> = {}) => {
    const v = await turns(doc);
    return http(`/api/documents/${doc}/turns`, { action, id: v.id, seen: v.seen, ...more });
  };
  /** 두 앱이 두는 제목의 파일. 시험의 폴더에만 쓴다. */
  const title = (app: 'claude' | 'codex', id: number, name: string) => {
    const file = app === 'claude' ? path.join(data, 'apps', 'claude', 'sessions', `${id}.json`) : path.join(data, 'apps', 'codex', 'session_index.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (app === 'claude') fs.writeFileSync(file, JSON.stringify({ pid: id, sessionId: 'x', name }));
    else fs.appendFileSync(file, `${JSON.stringify({ id: uuid(id), thread_name: name, updated_at: '2026-12-24T00:00:00Z' })}\n`);
  };
  return { data, title, boot, down, http, ai, claude, work, watch, waiting, latest, holder, turns, act, opened, watched, get core() { return core; }, get connection() { return connection; } };
}
type Stage = Awaited<ReturnType<typeof stage>>;

let seq = 0;
const text = (title = '글') => [{ op: 'log.add', input: { title, decided: TEXT } }];
/** turn 요청 하나. base 를 빼면 지금의 끝이다. */
async function send(s: Stage, who: Ai, doc: string, turn: unknown, o: { steps?: unknown[]; base?: string; id?: string; meta?: Record<string, unknown> } = {}) {
  return who.call('apply_operation', { document: doc, request_id: o.id ?? `t-${(seq += 1)}`, base_revision: o.base ?? (await s.latest(doc)), steps: o.steps ?? text(), ...(turn ? { turn } : {}) }, o.meta);
}
const asOf = (line: string) => /as:"([^"]+)"/.exec(line)![1];
const eventually = async (what: string, ok: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 100; i += 1) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.fail(what);
};

/** Claude Code 진행 대화와 참가자들이 모두 들어와 시작한 토론. */
async function running(s: Stage, names = ['검토', '설계'], rounds = 3) {
  const control = await s.claude(1);
  const doc = await s.work(control);
  await s.watch(doc, `?chat=${CONTROL}`);
  assert.equal((await send(s, control, doc, { do: 'ask', topic: TOPIC, after: 'new', words: ['처음 말씀'], members: names, rounds })).turn?.state, 'waiting');
  const members: Ai[] = [];
  for (const [i, m] of ((await s.turns(doc)).members as any[]).entries()) {
    const who = await s.claude(i + 2);
    members.push(who);
    const joined = await send(s, who, doc, { do: 'join', as: asOf(m.pasteLine) }, { steps: [] });
    assert.equal(joined.ok, true, JSON.stringify(joined));
    await s.watch(doc, `?chat=${uuid(i + 2)}`);
  }
  await eventually('시작할 수 있다', async () => (await s.turns(doc)).startable);
  const started = await s.act(doc, 'start');
  assert.equal(started.turns?.state, 'running', JSON.stringify(started));
  return { control, members, doc };
}

test('대화의 번호: 이 컴퓨터의 Claude Code 연결에만 그 대화의 aic watch 명령(--chat)을 준다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const command = async (who: Ai, client = 'claude-code') => (await who.call('start_work', { client })).wake.command;
  const [a, b] = [await s.claude(1), await s.claude(2)];
  assert.equal(await command(a), `${WATCH} --chat ${uuid(1)}`);
  assert.equal(await command(b), `${WATCH} --chat ${uuid(2)}`);
  assert.ok(a.client.getInstructions()!.includes(`${WATCH} --chat ${uuid(1)}`), '안내문의 명령도 같다');
  assert.equal(await command(await s.ai('claude-code')), WATCH, '번호가 없는 옛 bridge');
  assert.equal(await command(await s.ai('claude-code', { 'x-aic-chat': 'abc' })), WATCH, '번호의 모양이 아니다');
  assert.equal(await command(await s.ai('codex-mcp-client', { 'x-aic-chat': uuid(3) })), WATCH, 'Codex 는 자기 대화 번호를 쓴다');
  assert.equal(await command(await s.ai('claude-desktop', { 'x-aic-chat': uuid(3) })), WATCH, '깨울 수 없는 대화창은 start_work 에 다른 이름을 적어도 그대로다');
});

test('실제 bridge: 프로세스마다 다른 번호를 싣고, Codex 가 도구 호출의 _meta 에 실은 대화 번호를 그대로 옮긴다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const bridge = async (name: string) => {
    const client = new Client({ name, version: '1' });
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'CODEX_THREAD_ID')) as Record<string, string>;
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../../packages/stdio-bridge/src/index.ts', import.meta.url))],
      env: { ...env, AIC_URL: `${s.core.url}/mcp`, AIC_KEY: s.core.keys.ai },
      stderr: 'pipe',
    }));
    t.after(() => client.close().catch(() => undefined));
    return async (tool: string, args: Record<string, unknown>, meta?: Record<string, unknown>) =>
      JSON.parse(((await client.callTool({ name: tool, arguments: args, ...(meta ? { _meta: meta } : {}) })) as { content: Array<{ text: string }> }).content[0].text);
  };
  const ids: string[] = [];
  for (const call of [await bridge('claude-code'), await bridge('claude-code')]) {
    const command = (await call('start_work', { client: 'claude-code' })).wake.command as string;
    ids.push(/^aic-test watch --port 1 --chat ([\da-f-]{36})$/.exec(command)![1]);
  }
  assert.notEqual(ids[0], ids[1]);
  const doc = await s.work(await s.claude(1));
  const codex = await bridge('codex-mcp-client');
  const join = (meta?: Record<string, unknown>) => codex('apply_operation', { document: doc, request_id: 'b-1', base_revision: 'h1', steps: [], turn: { do: 'join', as: '검토-abc234' } }, meta);
  assert.equal((await join()).reason, 'turn_unknown_chat');
  assert.equal((await join({ threadId: uuid(41) })).reason, 'turn_not_started', '번호를 알았으므로 토론이 없다는 까닭으로 거절된다');
});

test('watch 꺼짐 알림: 번호가 있는 대화는 그 대화의 watch 만 본다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const a = await s.claude(1);
  const doc = await s.work(a);
  const mine = await s.watch(doc, `?chat=${uuid(1)}`);
  assert.equal((await send(s, a, doc, null)).watch_off, undefined);
  // 같은 AI 키의 다른 대화가 이 작업을 지켜봐도 이 대화는 깨어나지 않는다
  const b = await s.claude(2);
  assert.match((await send(s, b, doc, null)).watch_off, new RegExp(`--chat ${uuid(2)} --document ${doc}`));
  mine.stop();
  await s.watch(doc, `?chat=${uuid(2)}`);
  await eventually('닫힌 뒤에는 이 대화에 알린다', async () => /watch is off/.test((await send(s, a, doc, null)).watch_off ?? ''));
});

test('처음부터 끝까지: 사람만 읽고 시작하고, 참가자들이 같은 기준으로 함께 답하고, 합의로 끝난다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const seen: CallContext[] = [];
  const real = PluginRunner.prototype.call;
  PluginRunner.prototype.call = function (this: PluginRunner, ...args: Parameters<typeof real>) {
    if (args[1] === 'plan') seen.push((args[2] as unknown[]).at(-1) as CallContext);
    return real.apply(this, args);
  } as typeof real;
  t.after(() => { PluginRunner.prototype.call = real; });

  const control = await s.claude(1);
  const doc = await s.work(control);
  await s.watch(doc, `?chat=${CONTROL}`);
  assert.equal(await s.turns(doc), null);
  const screen = await s.watch(doc, '', s.core.keys.human);
  const names = ['검토', '설계', '반대', '비용'];
  const asked = await send(s, control, doc, { do: 'ask', topic: TOPIC, words: ['처음 말씀'], members: names, rounds: 3 });
  assert.equal(asked.turn.state, 'waiting');
  assert.deepEqual(asked.turn.left, { 검토: 3, 설계: 3, 반대: 3, 비용: 3 });
  await eventually('화면이 알림을 받는다', () => screen.heard.includes('turn'));
  let v = await s.turns(doc);
  assert.equal(v.topic, TOPIC);
  assert.equal(v.startable, false);
  // 붙여 넣는 줄과 코드는 사람만 본다. AI 의 답에는 없다
  const codes = v.members.map((m: any) => asOf(m.pasteLine).split('-').at(-1));
  for (const code of codes) assert.ok(!JSON.stringify(asked).includes(code));
  // 줄은 영어라, 주제의 언어로 말하라고 덧붙인다. 실제 Codex 가 이 줄만 보고 영어로 답했다. 화면의 언어와는 상관없다
  for (const language of ['en', 'ko']) {
    assert.equal((await s.http('/api/settings/language', { language })).ok, true);
    assert.match((await s.turns(doc)).members[0].pasteLine, /in the language its topic is written in/);
  }
  for (const body of [undefined, ...['start', 'decline', 'stop', 'drop', 'back'].map((action) => ({ action, id: v.id, seen: v.seen, member: '검토' }))]) {
    const r = await s.http(`/api/documents/${doc}/turns`, body, s.core.keys.ai);
    assert.equal(r.reason, 'person_only', JSON.stringify(body));
  }
  assert.equal((await s.act(doc, 'start')).reason, 'turn_not_ready');

  const members: Ai[] = [];
  for (const [i, m] of v.members.entries()) {
    const who = await s.claude(i + 2);
    members.push(who);
    assert.equal((await send(s, who, doc, { do: 'join', as: `${m.name}-wrong1` }, { steps: [] })).reason, 'turn_name');
    const joined = await send(s, who, doc, { do: 'join', as: asOf(m.pasteLine) }, { steps: [] });
    assert.equal(joined.turn.topic, TOPIC);
    assert.ok(joined.turn.note.includes(`${WATCH} --chat ${uuid(i + 2)} --document ${doc}`), joined.turn.note);
  }
  v = await s.turns(doc);
  assert.deepEqual(v.members.map((m: any) => [m.joined, m.wakeable, m.note]), names.map(() => [true, false, 'watch_missing']));
  assert.equal((await s.act(doc, 'start')).reason, 'turn_not_ready', '지켜보기가 없다');
  for (let i = 0; i < 4; i += 1) await s.watch(doc, `?chat=${uuid(i + 2)}`);
  await eventually('모두 깨울 수 있다', async () => (await s.turns(doc)).startable);
  assert.equal((await s.http(`/api/documents/${doc}/turns`, { action: 'start', id: v.id, seen: 'old' })).reason, 'turn_changed');
  for (const rounds of [0, 11, 1.5]) assert.equal((await s.act(doc, 'start', { rounds })).error, 'INVALID_INPUT');
  assert.equal((await s.act(doc, 'dance')).error, 'INVALID_INPUT');
  assert.equal((await send(s, members[0], doc, { do: 'answer' })).reason, 'turn_not_started');
  const base = await s.latest(doc);
  v = (await s.act(doc, 'start', { rounds: 2 })).turns;
  assert.deepEqual([v.state, v.rounds, v.round, v.waiting], ['running', 2, 1, names]);

  // 깨우는 글의 재료. 그 대화의 것만이고 주제와 글은 없다
  const w = await s.waiting(doc, `?chat=${uuid(2)}`);
  assert.deepEqual({ ...w.turn, exchange: '', posts: [] }, { exchange: '', give: 1, wake: 1, round: 1, rounds: 2, role: 'member', name: '검토', posts: [] });
  assert.equal(w.turn.posts[0].records.length, 1);
  assert.ok(!JSON.stringify(w).includes(TOPIC) && !JSON.stringify(w.turn).includes(TEXT));
  assert.equal((await s.waiting(doc, `?chat=${CONTROL}`)).turn, null);
  assert.equal((await s.waiting(doc, '')).turn, undefined);

  // 넷이 같은 기준으로 함께 답한다. 모두 저장되고 커서는 남지 않는다
  const answers = await Promise.all(members.map((m) => send(s, m, doc, { do: 'answer', agree: false }, { base })));
  assert.deepEqual(answers.map((a) => a.ok), [true, true, true, true], JSON.stringify(answers));
  assert.equal(new Set(answers.map((a) => a.revision)).size, 4);
  assert.equal(await s.holder(doc), null);
  assert.equal((await s.waiting(doc, `?chat=${uuid(2)}`)).turn, null);
  const back = (await s.waiting(doc, `?chat=${CONTROL}`)).turn;
  assert.deepEqual([back.role, back.name, back.posts.length], ['control', 'Claude Code', 4]);
  assert.deepEqual(seen.slice(-4).map((c) => [c.writer?.name, c.writer?.app, c.turn]).sort(), names.map((n) => [n, 'Claude Code', { do: 'answer', agree: false }]).sort());

  // read_changes 의 turn 줄과, 차례가 온 뒤 처음 부른 도구의 안내 한 번
  const read = (await control.call('read_changes', { document: doc })).text as string;
  assert.match(read.split('\n').findLast((l) => l.startsWith('turn: '))!, /^turn: \{"state":"running","rounds":2,.*your turn/);
  assert.equal((await s.waiting(doc, `?chat=${CONTROL}`)).turn, null, '도구를 불렀으면 받은 것이다');
  assert.equal((await send(s, control, doc, { do: 'give', to: ['없음'] })).reason, 'turn_name');
  assert.equal((await send(s, control, doc, { do: 'give', to: names }, { steps: [] })).reason, 'turn_needs_write');
  assert.equal((await send(s, control, doc, { do: 'give' })).error, 'INVALID_INPUT');
  assert.equal((await send(s, control, doc, { do: 'give', to: names })).turn.waiting.length, 4);
  const first = await members[0].call('read_memos', { document: doc });
  assert.match(first.text, /it is your turn now \(round 2 of 2\).*You are "검토"/s);
  assert.doesNotMatch((await members[0].call('read_memos', { document: doc })).text, /it is your turn now/);
  for (const m of members) assert.equal((await send(s, m, doc, { do: 'answer', agree: true })).ok, true);
  assert.equal((await send(s, control, doc, { do: 'give', to: ['검토'] })).reason, 'turn_no_rounds');
  const done = await send(s, control, doc, { do: 'finish', result: { answer: '결론' } });
  assert.deepEqual([done.turn.state, done.turn.reason], ['ended', 'agreed']);
  assert.deepEqual(seen.at(-1)!.turn, { do: 'finish', agreed: true });
  assert.equal(seen.at(-1)!.writer!.name, 'Claude Code');
  // 끝난 것은 참가자마다 한 번 알린다
  const told = (await members[1].call('read_changes', { document: doc })).text;
  assert.match(told, /turn: \{"state":"ended".*agreed/);
  assert.doesNotMatch((await members[1].call('read_changes', { document: doc })).text, /turn: \{/);
  assert.match((await send(s, members[2], doc, null)).notes?.join(' ') ?? '', /has ended/);
  v = await s.turns(doc);
  assert.deepEqual([v.state, v.reason], ['ended', 'agreed']);
  for (let i = 1; i <= 5; i += 1) assert.ok(!JSON.stringify(v).includes(uuid(i)), '대화의 번호는 화면에도 없다');
});

test('거절된 turn 요청은 아무것도 바꾸지 않고 커서를 돌려주며, 다시 보낸 요청은 같은 답이다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { control, members: [a, b], doc } = await running(s);
  const before = await s.latest(doc);
  // 쓰기가 틀려 엔진이 거절한 답도, 검사에서 거절한 답도 커서를 쥔 채 두지 않는다
  const bad = await send(s, a, doc, { do: 'answer' }, { steps: [{ op: 'log.nothing', input: {} }] });
  assert.equal(bad.ok, false);
  assert.equal(await s.holder(doc), null);
  // 전에 쥔 커서도 돌려준다
  assert.equal((await send(s, a, doc, null)).ok, true);
  assert.equal(await s.holder(doc), 'ai');
  assert.equal((await send(s, a, doc, { do: 'finish', result: { answer: '결론' } })).reason, 'turn_not_yours');
  assert.equal(await s.holder(doc), null);
  assert.equal((await send(s, a, doc, null)).ok, true);
  assert.equal((await send(s, a, doc, { do: 'answer', topic: 'x' })).error, 'INVALID_INPUT');
  assert.equal(await s.holder(doc), null);
  assert.notEqual(await s.latest(doc), before);

  const ok = await send(s, a, doc, { do: 'answer' }, { id: 'same', base: before });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const again = await send(s, a, doc, { do: 'answer' }, { id: 'same', base: before });
  assert.deepEqual([again.revision, again.turn], [ok.revision, ok.turn]);
  // 두 대화가 같은 번호와 글을 보냈다. AI 들은 참여자 하나라서, 짝을 보지 않으면 둘째 대화의 글이 저장된 것처럼 읽힌다
  const stolen = await send(s, b, doc, { do: 'answer' }, { id: 'same', base: before });
  assert.equal(stolen.error, 'REQUEST_ID_REUSED');
  assert.deepEqual((await s.turns(doc)).waiting, ['설계']);
  assert.equal((await send(s, a, doc, { do: 'answer' })).reason, 'turn_not_yours', '한 번 받은 차례에 두 번 답하지 못한다');
  // turn 없는 참가자의 글은 저장된다. 토론에 없는 대화는 turn 을 쓰지 못한다
  assert.equal((await send(s, await s.claude(9), doc, { do: 'answer' })).reason, 'turn_not_member');
  assert.equal((await send(s, control, doc, { do: 'ask', topic: 'x', words: ['처음 말씀'], members: ['가'] })).reason, 'turn_waiting');
});

test('진행 대화의 기준 뒤에 사람이 그 화면에 쓴 것이 있으면 give 와 finish 를 거절하고, 새 기준이면 지나간다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { control, members, doc } = await running(s, ['검토'], 1);
  let n = 0;
  const human = async (steps: unknown[], more: Record<string, unknown> = {}) => {
    const r = await s.http(`/api/documents/${doc}/operations`, { requestId: `p-${(n += 1)}`, base: await s.latest(doc), steps, ...more });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.revision as string;
  };
  // 참가자의 answer 는 전과 같다. 놓친 의견은 진행 대화가 받는다
  const start = await s.latest(doc);
  await human(text('사람의 의견 하나'));
  assert.equal((await send(s, members[0], doc, { do: 'answer' }, { base: start })).ok, true);

  const read = await s.latest(doc);
  const wrote = await human(text('비밀스러운 의견'));
  const blind = await send(s, control, doc, { do: 'finish', result: { answer: '결론' } }, { base: read, id: 'end-1' });
  assert.deepEqual([blind.ok, blind.error, blind.reason], [false, 'INVALID_STATE', 'person_wrote_after_base']);
  assert.ok(blind.summary.includes(wrote) && blind.summary.includes('read_changes') && !blind.summary.includes('비밀스러운'), blind.summary);
  assert.equal(await s.latest(doc), wrote, '아무것도 저장하지 않는다');
  assert.equal((await s.turns(doc)).control.holds, true, '차례는 남는다');

  // 이 화면의 record 가 아닌 사람의 일(메모)과 사람의 요청이 한 합치기는 막지 않는다. 횟수를 다 써 finish 만 되어도 새 기준이면 끝난다
  const again = await s.latest(doc);
  await human([{ op: 'core.memo.add', input: { text: '메모' } }]);
  const end = await send(s, control, doc, { do: 'finish', result: { answer: '결론' } }, { base: again, id: 'end-2' });
  assert.equal(end.ok, true, JSON.stringify(end));
  // 받아들인 요청을 다시 보내면 그 뒤에 사람이 썼어도 같은 답이다
  await human(text('끝난 뒤의 글'));
  const replay = await send(s, control, doc, { do: 'finish', result: { answer: '결론' } }, { base: again, id: 'end-2' });
  assert.deepEqual([replay.ok, replay.revision, replay.turn], [true, end.revision, end.turn]);
});

test('사람이 쓴 뒤의 give 도 거절하고, 다른 AI 의 저장과 다른 화면에 쓴 사람의 글은 막지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { control, members, doc } = await running(s, ['검토'], 3);
  const other = await control.call('add_instance', { document: doc, request_id: 'add-1', base_revision: await s.latest(doc), package: 'aic.process-log' });
  assert.equal(other.ok, true, JSON.stringify(other));
  assert.equal((await send(s, members[0], doc, { do: 'answer' })).ok, true);
  const human = async (instance: string) =>
    assert.equal((await s.http(`/api/documents/${doc}/operations`, { requestId: `p-${instance}`, base: await s.latest(doc), instance, steps: text() })).ok, true);
  const read = await s.latest(doc);
  await human('p1');
  assert.equal((await send(s, control, doc, { do: 'give', to: ['검토'] }, { base: read })).reason, 'person_wrote_after_base');
  const next = await s.latest(doc);
  await human('p2');
  assert.equal((await send(s, control, doc, { do: 'give', to: ['검토'] }, { base: next })).ok, true);
});

test('사람의 커서 때문에 답하지 못하면 표시하고, 커서가 풀리면 다시 깨운다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { members: [a], doc } = await running(s, ['검토']);
  await a.call('read_changes', { document: doc });
  assert.equal((await s.waiting(doc, `?chat=${uuid(2)}`)).turn, null);
  const screen = await s.watch(doc, '', s.core.keys.human);
  assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action: 'edit' })).ok, true);
  const refused = await send(s, a, doc, { do: 'answer' });
  assert.equal(refused.reason, 'cursor_with_person', JSON.stringify(refused));
  assert.equal((await s.turns(doc)).members[0].cursor, true);
  assert.equal(await s.holder(doc), 'human');
  assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action: 'done' })).ok, true);
  assert.equal((await s.waiting(doc, `?chat=${uuid(2)}`)).turn.wake, 2);
  assert.equal((await s.turns(doc)).members[0].cursor, false);
  await a.call('read_changes', { document: doc });
  assert.equal((await send(s, a, doc, { do: 'answer' })).ok, true);
  screen.stop();
});

test('토론이 도는 동안 사람이 화면에서 고친 것은 커서를 쥐지 않는다. [Edit] 으로 쥔 커서와 토론이 없는 작업은 전과 같다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { members: [a], doc } = await running(s, ['검토']);
  const screen = await s.watch(doc, '', s.core.keys.human);
  let n = 0;
  const human = async () => s.http(`/api/documents/${doc}/operations`, { requestId: `person-${(n += 1)}`, base: await s.latest(doc), steps: text() });
  assert.equal((await human()).ok, true);
  assert.equal(await s.holder(doc), null);
  // 거절된 쓰기도 커서를 남기지 않는다
  assert.equal((await s.http(`/api/documents/${doc}/operations`, { requestId: 'person-bad', base: await s.latest(doc), steps: [{ op: 'no.such', input: {} }] })).ok, false);
  assert.equal(await s.holder(doc), null);
  assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action: 'edit' })).ok, true);
  assert.equal((await human()).ok, true);
  assert.equal(await s.holder(doc), 'human', '[Edit] 으로 쥔 것은 [Done] 까지다');
  assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action: 'done' })).ok, true);
  assert.equal((await send(s, a, doc, { do: 'answer' })).ok, true);
  assert.equal((await s.act(doc, 'stop')).turns.reason, 'stopped');
  assert.equal((await human()).ok, true);
  assert.equal(await s.holder(doc), 'human', '토론이 끝난 뒤에는 전과 같다');
  screen.stop();
});

test('사람이 화면에서 한 번 쓴 것은 토론이 기다리거나 도는 동안 커서를 쥐지 않는다. 시작 전에 써도 첫 답이 막히지 않고, [고치기] 로 쥔 것은 그대로다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const [control, a] = [await s.claude(1), await s.claude(2)];
  const doc = await s.work(control);
  await s.watch(doc, '', s.core.keys.human);
  await s.watch(doc, `?chat=${CONTROL}`);
  let n = 0;
  const person = async (what: string, body: Record<string, unknown>) => {
    const r = await s.http(`/api/documents/${doc}/${what}`, { requestId: `h-${(n += 1)}`, base: await s.latest(doc), ...body });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };
  const cursor = async (action: string) => assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action })).ok, true);
  const free = (what: string) => eventually(what, async () => (await s.holder(doc)) === null);
  assert.equal((await send(s, control, doc, { do: 'ask', topic: TOPIC, words: ['처음 말씀'], members: ['검토'], rounds: 2 })).ok, true);
  await person('operations', { steps: text('사람의 답') });
  await free('쓰기');
  await person('undo', { instance: 'p1' });
  await free('되돌리기');
  await person('redo', { instance: 'p1' });
  await free('다시 하기');
  const p2 = (await control.call('add_instance', { document: doc, request_id: 'p2', base_revision: await s.latest(doc), package: 'aic.process-log' })).instance as string;
  await person('switch', { to: p2 });
  await free('화면 옮기기');
  await person('switch', { to: 'p1' });
  await free('돌아오기');
  await cursor('edit');
  await person('operations', { steps: text('쥐고 쓰기') });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await s.holder(doc), 'human');
  await cursor('done');
  assert.equal((await send(s, a, doc, { do: 'join', as: asOf((await s.turns(doc)).members[0].pasteLine) }, { steps: [] })).ok, true);
  await s.watch(doc, `?chat=${uuid(2)}`);
  await eventually('시작할 수 있다', async () => (await s.turns(doc)).startable);
  await person('operations', { steps: text('시작 바로 앞의 답') });
  assert.equal((await s.act(doc, 'start')).turns.state, 'running');
  const answered = await send(s, a, doc, { do: 'answer' });
  assert.equal(answered.ok, true, JSON.stringify(answered));
  await person('undo', { instance: 'p1' });
  await free('도는 동안의 되돌리기');
  // 토론이 없으면 전처럼 [Done] 을 누를 때까지 쥔다
  assert.equal((await s.act(doc, 'stop')).ok, true);
  await person('operations', { steps: text('끝난 뒤') });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await s.holder(doc), 'human');
});

test('부딪힘을 풀며 함께 보낸 조작의 plan 에도 글쓴이와 차례와 때를 준다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const control = await s.claude(1);
  const doc = await s.work(control);
  const log = (await send(s, control, doc, null)).created[0] as string;
  await control.call('read_changes', { document: doc, done: true });
  const base = await s.latest(doc);
  const update = (decided: string) => [{ op: 'log.update', input: { log, decided } }];
  assert.equal((await control.call('apply_operation', { document: doc, request_id: 'c-1', base_revision: base, steps: update('AI 의 말'), done: true })).ok, true);
  assert.equal((await s.http(`/api/documents/${doc}/operations`, { requestId: 'c-2', base, steps: update('사람의 말') })).ok, true);
  assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action: 'done' })).ok, true);
  const merged = await send(s, control, doc, null, { steps: [] });
  assert.equal(merged.conflicts.length, 1, JSON.stringify(merged));
  const seen: CallContext[] = [];
  const real = PluginRunner.prototype.call;
  PluginRunner.prototype.call = function (this: PluginRunner, ...args: Parameters<typeof real>) {
    if (args[1] === 'plan') seen.push((args[2] as unknown[]).at(-1) as CallContext);
    return real.apply(this, args);
  } as typeof real;
  t.after(() => { PluginRunner.prototype.call = real; });
  const fixed = await control.call('apply_operation', { document: doc, request_id: 'c-3', base_revision: await s.latest(doc), steps: update('둘을 합친 말'), resolves: [merged.conflicts[0].id], chosen_by_human: '합쳐 줘' });
  assert.equal(fixed.ok, true, JSON.stringify(fixed));
  assert.deepEqual(seen.map((c) => [c.writer, typeof c.at]), [[{ kind: 'ai', name: 'Claude Code', app: 'Claude Code' }, 'string']]);
});

test('토론의 화면이 편집 화면이 아니면 깨우는 글이 그 화면을 말하고, 글 없이 다시 요청할 때는 준 화면을 적는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const [control, a] = [await s.claude(1), await s.claude(2)];
  const doc = await s.work(control);
  await s.watch(doc, `?chat=${CONTROL}`);
  await s.watch(doc, `?chat=${uuid(2)}`);
  const p2 = (await control.call('add_instance', { document: doc, request_id: 'p2', base_revision: await s.latest(doc), package: 'aic.process-log' })).instance as string;
  const ask = async (more: Record<string, unknown>) =>
    control.call('apply_operation', { document: doc, request_id: `a-${(seq += 1)}`, base_revision: await s.latest(doc), steps: [], turn: { do: 'ask', topic: TOPIC, after: 'new', words: ['처음 말씀'], members: ['검토'], rounds: 1 }, ...more });
  assert.equal((await ask({ instance: p2, steps: text() })).ok, true);
  assert.equal((await s.act(doc, 'decline')).ok, true);
  const missing = await ask({ instance: 'p9' });
  assert.equal(missing.error, 'TARGET_NOT_FOUND', JSON.stringify(missing));
  assert.equal((await s.turns(doc)).state, 'ended', '거절된 요청은 토론을 만들지 않는다');
  const run = async (more: Record<string, unknown>) => {
    assert.equal((await ask(more)).ok, true);
    assert.equal((await send(s, a, doc, { do: 'join', as: asOf((await s.turns(doc)).members[0].pasteLine) }, { steps: [] })).ok, true);
    assert.equal((await s.act(doc, 'start')).ok, true);
    return (await s.waiting(doc, `?chat=${uuid(2)}`)).turn;
  };
  const turn = await run({ instance: p2 });
  assert.deepEqual(turn.posts, [{ instance: p2, records: [] }]);
  assert.match(turnWakeText(doc, turn), new RegExp(`apply_operation on work ${doc}, instance "${p2}", and turn`));
  const answered = await a.call('apply_operation', { document: doc, request_id: 'ans', base_revision: await s.latest(doc), instance: p2, steps: text(), turn: { do: 'answer' } });
  assert.equal(answered.ok, true, JSON.stringify(answered));
  assert.equal((await s.waiting(doc, `?chat=${CONTROL}`)).turn.posts[0].instance, p2);
  assert.equal((await s.act(doc, 'stop')).ok, true);
  assert.equal((await run({})).posts[0].instance, 'p1', '화면을 주지 않으면 편집 화면이다');
});

test('토론이 도는 동안 사람의 선택은 진행 대화의 watch 에만 주고, 참가자의 start_work 는 화면을 열지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { members: [a], doc } = await running(s, ['검토']);
  const before = s.opened.length;
  const start = await a.call('start_work', { client: 'claude-code' });
  assert.equal(start.screen, 'not_opened');
  assert.match(start.screen_note, /running AI discussion/);
  assert.equal(s.opened.length, before);
  // 깨어날 때마다 사람을 맞이하고 이어 할지 묻게 하지 않는다. 토론에 없는 대화는 전과 같다
  assert.match(start.next, /do not greet the person, ask them anything or pass on notices/);
  const greets = async (who: typeof a) => JSON.stringify((await who.call('list_documents', {})).notes);
  assert.match(await greets(a), /^\["Now this conversation takes part in a running AI discussion, so do not greet the person/);
  assert.match(await greets(await s.claude(8)), /The person has come back\. Welcome them/);
  await (await s.claude(9)).call('start_work', { client: 'claude-code' });
  assert.equal(s.opened.length, before + 1, '토론에 없는 대화면 연다');
  const sent = await s.http(`/api/documents/${doc}/concept-selections`, { base: await s.latest(doc), role: 'change', said: '이것을 고쳐 줘', payload: { format: 'test/1' }, records: [] });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  const got = async (n: number) => (await s.waiting(doc, `?chat=${uuid(n)}`)).selection?.id ?? null;
  assert.equal(await got(2), null);
  assert.equal(await got(1), sent.selection, '진행 대화는 받는다');
  // 한 번 보낸 것은 대화 하나만 받는다. 전에는 토론에 없는 대화의 aic watch 도 함께 받았다(chat-receiver.md 2절)
  assert.equal(await got(9), null, '토론에 없는 대화도 받지 않는다');
});

test('조용한 참가자: 사람의 [건너뛰기]와 [빼기], 진행 대화의 wait, skip, drop, 늦은 답을 read_changes 로 읽기까지 실제 도구로 지난다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { control, members: [review, design, extra], doc } = await running(s, ['검토', '설계', '보안']);
  // 사람이 하나를 건너뛰고 하나를 뺀다. AI 의 키로는 하지 못한다
  const { id } = await s.turns(doc);
  assert.equal((await s.http(`/api/documents/${doc}/turns`, { action: 'skip', id, member: '설계' }, s.core.keys.ai)).ok, false);
  assert.equal((await s.act(doc, 'skip')).error, 'INVALID_INPUT');
  const skipped = (await s.act(doc, 'skip', { member: '설계' })).turns;
  const row = (v: any, name: string) => v.members.find((m: any) => m.name === name);
  assert.deepEqual([row(skipped, '설계').skipped, row(skipped, '설계').holds, skipped.waiting], [true, false, ['검토', '보안']]);
  assert.equal((await s.act(doc, 'skip', { member: '설계' })).reason, 'turn_not_waiting');
  const out = (await s.act(doc, 'drop', { member: '보안' })).turns;
  assert.deepEqual([row(out, '보안').dropped, row(out, '보안').out, out.waiting], ['quiet', 'person', ['검토']]);
  assert.equal((await send(s, extra, doc, { do: 'answer' })).reason, 'turn_not_member');

  // 사람이 뺀 것은 진행 대화가 다시 넣지 못하고, 사람은 넣는다. 차례는 다음 맡기기부터다
  assert.equal((await s.act(doc, 'back')).error, 'INVALID_INPUT');
  assert.equal((await send(s, control, doc, { do: 'back', to: ['보안'] }, { steps: [] })).reason, 'turn_person_out');
  const again = (await s.act(doc, 'back', { member: '보안' })).turns;
  assert.deepEqual([row(again, '보안').dropped, row(again, '보안').out, row(again, '보안').back, again.waiting], [null, undefined, true, ['검토']]);
  assert.equal((await s.act(doc, 'back', { member: '보안' })).reason, 'turn_not_out');

  // 조용해서 묻는 것이 아니면 wait 는 거절한다. skip 은 사용자가 말로 시킬 수 있어 된다
  assert.equal((await send(s, control, doc, { do: 'wait', to: ['검토'] }, { steps: [] })).reason, 'turn_not_waiting');
  assert.equal((await send(s, control, doc, { do: 'skip' }, { steps: [] })).ok, false);
  assert.equal((await send(s, control, doc, { do: 'skip', to: ['검토'], agree: true }, { steps: [] })).ok, false);
  const base = await s.latest(doc);
  const went = await send(s, control, doc, { do: 'skip', to: ['검토'] }, { steps: [] });
  assert.match(went.turn.note, /it is your turn: call read_changes/);
  assert.equal(await s.latest(doc), base, '글도 revision 도 남기지 않는다');
  assert.equal((await send(s, control, doc, { do: 'drop', to: ['검토', '설계', '보안'] }, { steps: [] })).reason, 'turn_last_member');

  // 사람이 다시 넣은 것을 read_changes 가 알리기 전에는 finish 를 받지 않는다. 읽으면 받는 것은 다음 시험에서 본다
  assert.equal((await send(s, control, doc, { do: 'finish', result: { answer: '결론' } }, { steps: text('결론') })).reason, 'turn_member_back');
  assert.match((await control.call('read_changes', { document: doc })).text, /Back in the discussion: \\"보안\\"/);
  // 자기가 뺀 것은 스스로 다시 넣는다
  assert.equal((await send(s, control, doc, { do: 'drop', to: ['보안'] }, { steps: [] })).ok, true);
  assert.match((await send(s, control, doc, { do: 'back', to: ['보안'] }, { steps: [] })).turn.note, /^Back in the discussion: "보안"/);

  // 읽은 뒤에 온 늦은 답은 읽기 전에 넘기지 못한다
  assert.match((await control.call('read_changes', { document: doc })).text, /Skipped for now, may still be working: \\"검토\\", \\"설계\\"/);
  assert.match((await review.call('read_changes', { document: doc })).text, /your turn was skipped/);
  const late = await send(s, review, doc, { do: 'answer' }, { steps: text('늦은 검토의 글') });
  assert.equal(late.ok, true, JSON.stringify(late));
  const give = (steps = text('다음 글')) => send(s, control, doc, { do: 'give', to: ['검토'] }, { steps });
  assert.equal((await give()).reason, 'turn_late_answer');
  assert.match((await control.call('read_changes', { document: doc })).text, /늦은 검토의 글/);
  assert.equal((await give()).ok, true);
  // 그 뒤에 온 다른 늦은 답은 새 맡기기의 답과 함께 간다
  assert.equal((await send(s, design, doc, { do: 'answer' }, { steps: text('늦은 설계의 글') })).ok, true);
  assert.equal((await send(s, review, doc, { do: 'answer' }, { steps: text('둘째 답') })).ok, true);
  const both = (await control.call('read_changes', { document: doc })).text;
  for (const x of ['늦은 설계의 글', '둘째 답']) assert.ok(both.includes(x), x);
  const end = await send(s, control, doc, { do: 'finish', result: { answer: '결론' } }, { steps: text('결론') });
  assert.equal(end.turn.reason, 'finished', JSON.stringify(end));
});

test('도는 동안 횟수 늘리기: 사람의 버튼과 진행 대화의 more, 두 번 누르기, 읽기 전의 finish 까지 실제 도구로 지난다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { control, members: [review], doc } = await running(s, ['검토']);
  const { id, rounds } = await s.turns(doc);
  assert.equal((await s.http(`/api/documents/${doc}/turns`, { action: 'more', id, rounds: 5, from: rounds }, s.core.keys.ai)).ok, false, 'AI 의 키로는 하지 못한다');
  assert.equal((await s.act(doc, 'more', { rounds: 11, from: rounds })).error, 'INVALID_INPUT');
  const up = await s.act(doc, 'more', { rounds: 5, from: rounds });
  assert.deepEqual([up.turns.rounds, up.turns.startRounds, up.turns.added], [rounds + 5, rounds, { by: 'person', rounds: 5 }]);
  assert.equal((await s.act(doc, 'more', { rounds: 5, from: rounds })).reason, 'turn_rounds_changed');

  // 진행 대화의 요청은 글과 revision 을 남기지 않는다. 참가자와 단계가 든 요청은 거절한다
  const base = await s.latest(doc);
  assert.equal((await send(s, control, doc, { do: 'more', rounds: 2 })).ok, false);
  assert.equal((await send(s, review, doc, { do: 'more', rounds: 2 }, { steps: [] })).reason, 'turn_not_yours');
  const more = await send(s, control, doc, { do: 'more', rounds: 2 }, { steps: [] });
  assert.match(more.turn.note, new RegExp(`up to ${rounds + 7} times in all \\(2 more\\)`));
  assert.equal(await s.latest(doc), base);
  assert.equal((await send(s, control, doc, { do: 'more', rounds: 100 }, { steps: [] })).ok, false);

  // 사람이 늘린 것을 모른 채 보낸 finish 는 거절하고, read_changes 로 읽으면 받는다
  assert.equal((await send(s, review, doc, { do: 'answer', agree: true })).ok, true);
  const finish = () => send(s, control, doc, { do: 'finish', result: { answer: '결론' } }, { steps: text('결론') });
  assert.equal((await finish()).reason, 'turn_more_rounds');
  assert.equal((await s.act(doc, 'more', { rounds: 1, from: rounds + 7 })).ok, true);
  assert.match((await control.call('read_changes', { document: doc })).text, /gave 6 more rounds on the AIC screen/);
  assert.equal((await finish()).turn.reason, 'agreed');
  assert.equal((await s.act(doc, 'more', { rounds: 1, from: rounds + 8 })).ok, false);
});

test('다시 들어온 참가자: 진행 대화가 read_changes 나 다른 도구의 답으로 읽었으면 첫 finish 를 받고, 빠질 때 하던 일의 글은 새 글의 합의가 되지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const finish = (control: any, doc: string) => send(s, control, doc, { do: 'finish', result: { answer: '결론' } }, { steps: text('결론') });
  // 차례가 온 뒤 처음 부른 도구가 read_changes 면 그 답의 turn 줄이, 다른 도구면 그 답에 붙은 안내가 알린다
  for (const tool of ['read_changes', 'read_concept']) {
    const { control, members: [review], doc } = await running(s, ['검토', '설계']);
    await s.act(doc, 'drop', { member: '설계' });
    await s.act(doc, 'back', { member: '설계' });
    assert.equal((await send(s, review, doc, { do: 'answer', agree: true })).ok, true);
    assert.match(JSON.stringify(await control.call(tool, { document: doc })), /Back in the discussion/);
    const end = await finish(control, doc);
    assert.equal(end.turn?.reason, 'finished', `${tool}: ${JSON.stringify(end)}`);
  }

  const { control, members: [review, design], doc } = await running(s, ['검토', '설계']);
  await review.call('read_changes', { document: doc });
  const old = await s.latest(doc);
  assert.equal((await send(s, control, doc, { do: 'drop', to: ['검토'] }, { steps: [] })).ok, true);
  assert.equal((await send(s, design, doc, { do: 'answer', agree: true })).ok, true);
  assert.equal((await send(s, control, doc, { do: 'back', to: ['검토'] }, { steps: [] })).ok, true);
  assert.equal((await send(s, control, doc, { do: 'give', to: ['검토', '설계'] }, { steps: text('새 글') })).ok, true);
  const late = await review.call('apply_operation', { document: doc, request_id: 'old-text', base_revision: old, steps: text('옛 글의 답'), turn: { do: 'answer', agree: true } });
  assert.equal(late.ok, true, JSON.stringify(late));
  assert.match(late.turn.note, /answers the text you were given before/);
  assert.equal((await send(s, design, doc, { do: 'answer', agree: true })).ok, true);
  assert.match((await control.call('read_changes', { document: doc })).text, /Not agreed yet, with rounds left: \\"검토\\"/);
  assert.equal((await finish(control, doc)).turn.reason, 'finished');
});

test('멈추기와 휴지통: 그 뒤의 답은 저장 전에 거절하고 다시 깨우지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { members: [a], doc } = await running(s, ['검토']);
  assert.equal((await s.act(doc, 'stop')).turns.reason, 'stopped');
  // 끝난 토론의 기록이 저장된 뒤의 끝과 견준다
  await eventually('기록이 남는다', async () => (await s.http(`/api/documents/${doc}/turns?talks=1`)).talks.length === 1);
  const before = await s.latest(doc);
  assert.equal((await s.waiting(doc, `?chat=${uuid(2)}`)).turn, null);
  assert.equal((await send(s, a, doc, { do: 'answer' })).reason, 'turn_ended');
  assert.equal(await s.latest(doc), before);
  const again = await running(s, ['검토']);
  assert.equal((await s.http(`/api/documents/${again.doc}/trash`, { confirm: true })).ok, true);
  assert.equal((await s.http(`/api/documents/${again.doc}/trash/restore`, {})).ok, true);
  assert.deepEqual([(await s.turns(again.doc)).state, (await s.turns(again.doc)).reason], ['ended', 'work_gone']);
  // 휴지통에 있는 작업의 역할은 코어를 켤 때 turns.json 에서 되살리지 않는다
  assert.equal((await s.http(`/api/documents/${again.doc}/trash`, { confirm: true })).ok, true);
  await s.down();
  await s.boot();
  const read = (file: string) => JSON.parse(fs.readFileSync(path.join(s.data, file), 'utf8'));
  assert.ok(read('turns.json').exchanges.some((e: any) => e.document === again.doc && e.startedAt !== null), '시작한 토론은 남아 있다');
  assert.deepEqual(read('receivers.json').works, []);
});

test('저장소를 목록에서 빼면 그 저장소의 토론을 지운다. 같은 이름으로 더한 다른 저장소에 앞의 허락이 붙지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-turns-extra-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  // 화면의 저장소 더하기는 시험의 임시 폴더(AppData 아래)를 받지 않아 목록 파일에 적고 다시 켠다
  const file = path.join(path.dirname(s.core.mcpFile), 'turns.json');
  await s.down();
  fs.writeFileSync(path.join(path.dirname(file), 'storages.json'), JSON.stringify({ storages: [{ name: 'extra', kind: 'sqlite', folder, prefix: 's1' }], prefixes: {} }));
  await s.boot();
  const control = await s.claude(1);
  const doc = (await choose(s.core.url, s.core.keys.human, await control.call('create_document', { title: '밖', plugin: 'aic.process-log' }), { storage: 'extra' })).documentId;
  const asked = await send(s, control, doc, { do: 'ask', topic: TOPIC, words: ['처음 말씀'], members: ['검토'] });
  assert.equal(asked.ok, true, JSON.stringify(asked));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).exchanges[0].storage, 'extra');
  const removed = await s.http('/api/storages/extra/remove', { confirm: true });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).exchanges, []);
});

test('Codex: 대화 번호를 모르면 거절하고, 도구 호출의 _meta.threadId 나 start_work 로 알면 된다. 차례가 오면 그 작업을 먼저 본다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const control = await s.claude(1);
  const doc = await s.work(control);
  await s.watch(doc, `?chat=${CONTROL}`);
  const elsewhere = await s.work(control, '다른 작업');
  await send(s, control, doc, { do: 'ask', topic: TOPIC, words: ['처음 말씀'], members: ['검토', '설계'], rounds: 2 });
  const [m1, m2] = (await s.turns(doc)).members;
  const codex = await s.ai('codex-mcp-client');
  const unknown = await send(s, codex, doc, { do: 'join', as: asOf(m1.pasteLine) }, { steps: [], id: 'join-1' });
  assert.equal(unknown.reason, 'turn_unknown_chat');
  assert.match(unknown.summary, /start_work with codex_thread/);
  // Codex 가 아닌 연결의 _meta 는 믿지 않는다
  assert.equal((await send(s, await s.ai('claude-desktop'), doc, { do: 'join', as: asOf(m1.pasteLine) }, { steps: [], meta: { threadId: uuid(41) } })).reason, 'turn_unknown_chat');
  assert.equal((await s.http(`/api/watch-focus?thread=${uuid(41)}`, undefined, s.core.keys.ai)).from, null);
  assert.equal((await send(s, codex, doc, { do: 'join', as: asOf(m1.pasteLine) }, { steps: [], meta: { threadId: 'nope' } })).reason, 'turn_unknown_chat');
  assert.equal((await send(s, codex, doc, { do: 'join', as: asOf(m1.pasteLine) }, { steps: [], id: 'join-1', meta: { threadId: uuid(41) } })).ok, true);
  assert.ok(s.watched.includes(uuid(41)), '들어온 Codex 대화의 watcher 를 코어가 켠다');
  const other = await s.ai('codex-mcp-client');
  assert.equal((await other.call('start_work', { client: 'codex', codex_thread: uuid(42) })).ok, true);
  assert.equal((await send(s, other, doc, { do: 'join', as: asOf(m2.pasteLine) }, { steps: [] })).ok, true);
  assert.equal((await s.turns(doc)).members[0].app, 'Codex');
  // 41 은 그사이 다른 작업에서 일했다. 차례가 오면 그 작업이 먼저이고, 받은 뒤에는 도구를 부른 작업으로 돌아온다
  await codex.call('read_memos', { document: elsewhere });
  const focus = async (n: number) => {
    const r = await s.http(`/api/watch-focus?thread=${uuid(n)}`, undefined, s.core.keys.ai);
    return [r.document, r.from];
  };
  assert.deepEqual(await focus(41), [elsewhere, 'ai']);
  assert.equal((await s.act(doc, 'start')).turns.state, 'running');
  assert.deepEqual(await focus(41), [doc, 'turn']);
  assert.equal((await s.http(`/api/documents/${doc}/watch-waiting?thread=${uuid(41)}`, undefined, s.core.keys.ai)).turn.name, '검토');
  await codex.call('read_changes', { document: doc });
  await codex.call('read_memos', { document: elsewhere });
  assert.deepEqual(await focus(41), [elsewhere, 'ai']);
  // 깨어난 Codex 는 번호를 모르는 새 연결로 붙는다. 호출마다 싣는 번호로 같은 대화가 된다
  const woken = await s.ai('codex-mcp-client');
  assert.equal((await send(s, woken, doc, { do: 'answer' }, { meta: { threadId: uuid(41) } })).ok, true);
  assert.deepEqual((await s.turns(doc)).waiting, ['설계']);
  // watcher 가 끊기면 화면이 그렇게 본다
  s.connection.codexWatches = s.connection.codexWatches!.map((w) => (w.thread === uuid(42) ? { ...w, status: 'failed' } : w));
  assert.deepEqual([(await s.turns(doc)).members[1].wakeable, (await s.turns(doc)).members[1].note], [false, 'codex_failed']);
});

test('[Allow] 로 넘긴 커서와 시작의 결과: Claude Code 대화가 여럿이어도 번호가 같은 watch 만 깨운다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const [a, b] = [await s.claude(1), await s.claude(2)];
  const doc = await s.work(a);
  await s.watch(doc, '', s.core.keys.human);
  assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action: 'edit' })).ok, true);
  assert.equal((await send(s, a, doc, null)).reason, 'cursor_with_person');
  const request = (await s.http(`/api/documents/${doc}/instances`)).cursor.requests[0].id;
  assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action: 'allow', request })).ok, true);
  assert.equal((await s.waiting(doc, '')).cursor, null, '번호가 없는 watch 는 전처럼 누구인지 몰라 깨우지 않는다');
  assert.equal((await s.waiting(doc, `?chat=${uuid(2)}`)).cursor, null);
  assert.ok((await s.waiting(doc, `?chat=${uuid(1)}`)).cursor);
  await choose(s.core.url, s.core.keys.human, await b.call('create_document', { title: '둘째', plugin: 'aic.process-log' }));
  const start = async (n: number) => (await s.http(`/api/waiting?chat=${uuid(n)}`, undefined, s.core.keys.ai)).start?.documentTitle;
  assert.notEqual(await start(1), '둘째');
  assert.equal(await start(2), '둘째');
});

test('대화창을 다시 열면 앞의 번호로 연 작업과 시작의 결과를 이어받는다. 연 대화가 아직 붙어 있으면 다른 대화의 것이다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const [a, b] = [await s.claude(1), await s.claude(2)];
  const doc = await s.work(a, '첫째가 연 작업');
  await s.watch(doc, '', s.core.keys.human);
  // 더한 칸(aic bridge 가 지켜볼 작업, bridge 가 깨우는가)은 앞의 칸을 바꾸지 않는다. bridge 의 연결이 없으면 inbox 는 false 다
  const focus = async (n: number) => {
    const { works, due, inbox, ...rest } = await s.http(`/api/watch-focus?chat=${uuid(n)}`, undefined, s.core.keys.ai);
    assert.deepEqual([works, due, inbox], [[], [], false]);
    return rest;
  };
  // 사람이 화면에 연 작업은 그것을 연 대화의 watch 만 고른다
  assert.deepEqual(await focus(1), { status: 200, ok: true, document: doc, from: 'screen', open: true });
  assert.deepEqual(await focus(2), { status: 200, ok: true, document: null, from: null, skipped: [doc] });
  // 같은 번호의 대화가 하나 더 붙어 있으면(bridge 가 다시 이었다) 앞의 연결이 닫혀도 아직 그 대화의 것이다
  const again = await s.claude(1);
  const end = async (who: Ai) => {
    await (who.client.transport as StreamableHTTPClientTransport).terminateSession();
    await who.client.close();
  };
  const made = await a.call('create_document', { title: '고르기 전에 닫힘', plugin: 'aic.process-log' });
  assert.equal(made.ok, true, JSON.stringify(made));
  await end(a);
  await choose(s.core.url, s.core.keys.human, made);
  const start = async (n: number) => (await s.http(`/api/watch-waiting?chat=${uuid(n)}`, undefined, s.core.keys.ai)).start?.documentTitle ?? null;
  assert.equal((await focus(2)).document, null);
  assert.equal(await start(2), null);
  assert.equal((await b.call('list_documents', {})).start, undefined);
  await end(again);
  assert.deepEqual(await focus(2), { status: 200, ok: true, document: doc, from: 'screen' });
  assert.equal(await start(2), '고르기 전에 닫힘');
  assert.equal((await b.call('list_documents', {})).start?.documentTitle, '고르기 전에 닫힘');
});

test('read_changes 를 읽는 사이에 차례가 오거나 토론이 끝나면 그 답이 그것을 말한다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { control, members: [a, b], doc } = await running(s);
  assert.equal((await send(s, a, doc, { do: 'answer' })).ok, true);
  // 다음 읽기 한 번의 사이에 일을 끼운다
  const real = Reads.prototype.readChanges;
  t.after(() => { Reads.prototype.readChanges = real; });
  const during = (fn: () => Promise<unknown>) => {
    Reads.prototype.readChanges = async function (this: Reads, ...args: Parameters<typeof real>) {
      Reads.prototype.readChanges = real;
      await fn();
      return real.apply(this, args);
    } as typeof real;
  };
  const line = async (who: Ai) => JSON.parse(/turn: (\{.*\})$/m.exec((await who.call('read_changes', { document: doc })).text)![1]);
  during(async () => {
    assert.equal((await send(s, b, doc, { do: 'answer' })).ok, true);
    assert.equal((await send(s, control, doc, { do: 'give', to: ['검토'] })).ok, true);
  });
  const mine = await line(a);
  assert.deepEqual(mine.waiting, ['검토']);
  assert.match(mine.note, /your turn/i);
  assert.equal((await s.waiting(doc, `?chat=${uuid(2)}`)).turn, null, '알렸으므로 받은 것이다');
  during(() => s.act(doc, 'stop'));
  const ended = await line(a);
  assert.deepEqual([ended.state, ended.reason], ['ended', 'stopped']);
});

test('차례인 대화의 read_changes 가 토론의 글을 읽지 못하거나 화면이 한도를 넘어도 turn 줄은 그대로 주고, 기준 대신 read_concept 를 말한다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { members: [a, b], doc } = await running(s);
  const real = Reads.prototype.readTurn;
  t.after(() => { Reads.prototype.readTurn = real; });
  Reads.prototype.readTurn = () => Promise.reject(new Error('gone'));
  const failed = (await a.call('read_changes', { document: doc })).text as string;
  assert.match(failed, /its texts could not be included here\. Read the discussion screen and the base revision with read_concept\.\n\nturn: \{.*Read the whole screen with read_concept/);
  Reads.prototype.readTurn = real;
  // 실패한 읽기는 실은 것이 아니다
  const read = (await a.call('read_changes', { document: doc })).text as string;
  assert.ok(read.includes('base_revision for your text') && read.includes(TEXT));

  // 읽는 사이에 토론이 끝나면 싣지 않는다
  let reads!: Reads;
  Reads.prototype.readTurn = async function (this: Reads, ...args: Parameters<typeof real>) {
    reads = this;
    const got = await real.apply(this, args);
    await s.act(doc, 'stop');
    return got;
  } as typeof real;
  const ended = (await b.call('read_changes', { document: doc })).text as string;
  assert.match(ended, /turn: \{"state":"ended"/);
  assert.ok(!ended.includes('base_revision for your text'));
  Reads.prototype.readTurn = real;

  // 화면 전체가 한도를 넘으면 읽지 않은 기준을 주지 않는다. 화면을 주는 읽기는 그대로 된다
  const ctx = { documentId: doc, participant: 'ai-1', tool: { name: 'test' } };
  const long = await reads.readTurn(ctx, [{ instance: 'p1', records: [] }], 100);
  assert.equal(long.whole, false);
  assert.match(long.text, /too many to include here\. Read it with read_concept \{ instance: "p1" \} and use the base revision of that answer/);
  assert.ok(!long.text.includes('base_revision for your text') && !long.text.includes(TEXT));
  await assert.rejects(reads.readTurn(ctx, [{ instance: 'p9', records: ['x1'] }], 24_000));
  // 그사이 지운 record 는 빼고 나머지를 싣는다
  assert.match((await reads.readTurn(ctx, [{ instance: 'p1', records: ['zz9'] }], 24_000)).text, /Not included here: zz9\./);
});

test('답을 다시 보내도 그 뒤에 받은 차례의 알림은 남는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { control, members: [a], doc } = await running(s, ['검토']);
  const first = { id: 'lost', base: await s.latest(doc) };
  const answered = await send(s, a, doc, { do: 'answer' }, first);
  assert.equal((await send(s, control, doc, { do: 'give', to: ['검토'] })).ok, true);
  assert.deepEqual((await send(s, a, doc, { do: 'answer' }, first)).turn, answered.turn);
  assert.equal((await s.waiting(doc, `?chat=${uuid(2)}`)).turn?.give, 2);
});

test('Codex: start_work 를 부르지 않아도 대화 번호를 알면 작업 도구를 부를 때 그 대화의 watcher 를 연결마다 한 번 켠다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const doc = await s.work(await s.claude(1));
  const read = (who: Ai, meta?: Record<string, unknown>) => who.call('read_memos', { document: doc }, meta);
  const codex = await s.ai('codex-mcp-client');
  await read(codex);
  assert.deepEqual(s.watched, [], '번호를 모르면 켜지 못한다');
  await read(codex, { threadId: uuid(41) });
  await read(codex, { threadId: uuid(41) });
  assert.deepEqual(s.watched, [uuid(41)]);
  // bridge 의 머리글로 안 번호도 같다. Claude Code 의 대화로는 켜지 않는다
  await read(await s.ai('codex-mcp-client', { 'x-aic-codex-thread': uuid(42) }));
  await read(await s.claude(2));
  assert.deepEqual(s.watched, [uuid(41), uuid(42)]);
  // 코어를 다시 켜면 watcher 가 없다. 대화는 start_work 없이 이어 간다
  await s.down();
  s.watched.length = 0;
  await s.boot();
  assert.equal((await send(s, await s.ai('codex-mcp-client'), doc, null, { meta: { threadId: uuid(41) } })).watch_off, undefined);
  assert.deepEqual(s.watched, [uuid(41)]);
});

test('원격: AI 는 turn 을 쓰지 못하고 번호도 믿지 않는다. 사람은 줄인 상태를 읽고 멈추기만 한다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { doc } = await running(s, ['검토']);
  const add = async (kind: string) => {
    const r = await s.http('/api/participants', { kind, name: `먼 ${kind}` });
    assert.equal((await s.http(`/api/documents/${doc}/participants`, { participant: r.participant.id, allowed: true })).ok, true);
    return r.key as string;
  };
  const [aiKey, humanKey] = [await add('ai'), await add('human')];
  const remote = await s.ai('claude-code', { 'x-aic-chat': uuid(2) }, aiKey);
  assert.equal((await send(s, remote, doc, { do: 'answer' })).reason, 'turn_remote');
  assert.equal((await s.http(`/api/documents/${doc}/waiting?chat=${uuid(2)}`, undefined, aiKey)).turn, undefined);
  const id = (await s.turns(doc)).id;
  // 휴대폰의 띠와 [멈추기] 에 드는 것만 준다. 줄의 코드, 화면의 표, 주제와 대화창은 없다
  const small = { id, state: 'running', screen: 'p1', round: 1, rounds: 3, reason: null, waiting: ['검토'] };
  assert.deepEqual(await s.http(`/api/documents/${doc}/turns`, undefined, humanKey), { status: 200, ok: true, turns: small, limited: true });
  for (const action of ['start', 'decline', 'drop', 'back']) assert.equal((await s.http(`/api/documents/${doc}/turns`, { action, id, seen: '', member: '검토' }, humanKey)).reason, 'local_only', action);
  // 들이지 않은 작업이면 다른 작업 API 처럼 거절한다
  const closed = await s.work(await s.claude(7), '들이지 않은 작업');
  assert.deepEqual(await s.http(`/api/documents/${closed}/turns`, undefined, humanKey), await s.http(`/api/documents/${closed}/instances`, undefined, humanKey));
  assert.notEqual((await s.http(`/api/documents/${closed}/turns`, undefined, humanKey)).ok, true);
  const stopped = await s.http(`/api/documents/${doc}/turns`, { action: 'stop', id }, humanKey);
  assert.deepEqual(stopped, { status: 200, ok: true, turns: { ...small, state: 'ended', reason: 'stopped', round: 0, waiting: [] }, limited: true });
  assert.equal((await s.turns(doc)).reason, 'stopped');
  // 원격 AI 가 이 컴퓨터의 대화 번호로 알림을 들어도 그 대화를 깨울 수 있는 것으로 보지 않는다
  const control = await s.claude(1);
  const alone = await s.work(control, '원격의 지켜보기');
  await send(s, control, alone, { do: 'ask', topic: TOPIC, words: ['처음 말씀'], members: ['검토'] });
  const list = (await s.http('/api/participants')).participants as Array<{ id: string; kind: string; name: string }>;
  const ai = list.find((p) => p.name === '먼 ai')!;
  assert.equal((await s.http(`/api/documents/${alone}/participants`, { participant: ai.id, allowed: true })).ok, true);
  await s.watch(alone, `?chat=${CONTROL}`, aiKey);
  assert.equal((await s.turns(alone)).control.note, 'watch_missing');
  await s.watch(alone, `?chat=${CONTROL}`);
  await eventually('이 컴퓨터의 것이면 깨울 수 있다', async () => (await s.turns(alone)).control.wakeable);
});

test('다시 켜기: 새 포트와 새 연결에서 같은 토론이 이어지고, Codex 의 watcher 를 다시 켜며, 저장만 된 답은 다시 보내면 차례가 옮겨 간다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const control = await s.claude(1);
  const doc = await s.work(control);
  await s.watch(doc, `?chat=${CONTROL}`);
  await send(s, control, doc, { do: 'ask', topic: TOPIC, words: ['처음 말씀'], members: ['검토'], rounds: 2 });
  const file = path.join(path.dirname(s.core.mcpFile), 'turns.json');
  const codex = await s.ai('codex-mcp-client', { 'x-aic-codex-thread': uuid(41) });
  assert.equal((await send(s, codex, doc, { do: 'join', as: asOf((await s.turns(doc)).members[0].pasteLine) }, { steps: [] })).ok, true);
  assert.equal((await s.act(doc, 'start')).turns.state, 'running');
  const base = await s.latest(doc);
  const held = fs.readFileSync(file, 'utf8');
  const answer = { id: 'crash', base };
  const saved = await send(s, codex, doc, { do: 'answer' }, answer);
  assert.equal(saved.ok, true);
  await s.down();
  // 저장한 뒤 차례를 적기 전에 코어가 꺼진 것처럼 파일을 되돌린다
  fs.writeFileSync(file, held);
  s.watched.length = 0;
  await s.boot();
  assert.deepEqual(s.watched, [uuid(41)]);
  assert.deepEqual((await s.turns(doc)).waiting, ['검토']);
  assert.equal((await s.http(`/api/documents/${doc}/watch-waiting?thread=${uuid(41)}`, undefined, s.core.keys.ai)).turn.role, 'member');
  const back = await s.ai('codex-mcp-client', { 'x-aic-codex-thread': uuid(41) });
  const resent = await send(s, back, doc, { do: 'answer' }, answer);
  assert.deepEqual([resent.revision, resent.turn?.state], [saved.revision, 'running'], JSON.stringify(resent));
  assert.equal(await s.latest(doc), saved.revision, '글은 하나다');
  assert.deepEqual((await s.turns(doc)).waiting, []);
  assert.equal((await s.waiting(doc, `?chat=${CONTROL}`)).turn.role, 'control');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), new RegExp(TEXT), '글은 파일에 없다');
  // 끝난 토론의 Codex 는 다시 켜도 watcher 를 켜지 않는다
  assert.equal((await s.act(doc, 'stop')).ok, true);
  await s.down();
  s.watched.length = 0;
  await s.boot();
  assert.deepEqual(s.watched, []);
  assert.equal((await s.turns(doc)).reason, 'stopped');
});

test('사람이 화면에서 대화를 골라 시작한다: 목록에 대화의 번호가 없고, 고른 진행 대화만 깨우고, 그 대화가 한 요청으로 여는 글을 쓴다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const lead = await s.claude(1);
  const doc = await s.work(lead, '회의');
  await lead.call('read_changes', { document: doc });
  const other = await s.claude(2);
  const second = await s.work(other, '다른 일');
  await other.call('read_changes', { document: second });
  const codex = await s.ai('codex-mcp-client');
  await codex.call('start_work', { client: 'codex', codex_thread: uuid(3) });
  await s.claude(4); // 연결만 하고 AIC 를 쓰지 않은 대화
  const watched = await s.watch(doc, `?chat=${CONTROL}`);
  type Row = { ref: string; app: string; name: string | null; number: number | null; work: string | null; here: boolean; state: string; note: string | null; lastAt: string; discussion: unknown };
  const chats = async (id = doc) => {
    const r = await s.http(`/api/documents/${id}/turn-chats`);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(![1, 2, 3, 4].some((n) => JSON.stringify(r).includes(uuid(n))), '대화의 번호를 주지 않는다');
    return r.chats as Row[];
  };
  const listed = await chats();
  assert.equal(listed.length, 3, JSON.stringify(listed));
  assert.deepEqual(listed.map((c) => c.lastAt), [...listed].map((c) => c.lastAt).sort().reverse(), '나중에 쓴 것이 앞이다');
  const by = (rows: Row[], work: string | null) => rows.find((c) => c.work === work)!;
  assert.deepEqual([by(listed, '회의').state, by(listed, '회의').here, by(listed, '회의').app], ['ready', true, 'Claude Code']);
  assert.deepEqual([by(listed, '다른 일').state, by(listed, '다른 일').note, by(listed, '다른 일').here], ['stuck', 'watch_missing', false]);
  assert.deepEqual([by(listed, null).state, by(listed, null).app], ['ready', 'Codex'], 'watcher 는 시작한 뒤 코어가 켠다');
  assert.deepEqual((await chats()).map((c) => c.ref).sort(), listed.map((c) => c.ref).sort(), '같은 대화는 같은 값이다');

  const instance = (await s.http(`/api/documents/${doc}/instances`)).instances.find((i: any) => i.kind === 'concept').id;
  const post = (body: object, key?: string, id = doc) => s.http(`/api/documents/${id}/turns`, body, key);
  const ask = { action: 'open', instance, topic: TOPIC, lead: by(listed, '회의').ref, members: [{ ref: by(listed, null).ref, name: '검토' }], rounds: 2 };
  // AI 와 다른 컴퓨터의 사람은 목록도 보지 못한다
  const pia = await s.http('/api/participants', { kind: 'human', name: 'Pia' });
  await s.http(`/api/documents/${doc}/participants`, { participant: pia.participant.id, allowed: true });
  const remote = pia.key as string;
  for (const [key, reason] of [[s.core.keys.ai, 'person_only'], [remote, 'local_only']] as const) {
    assert.equal((await s.http(`/api/documents/${doc}/turn-chats`, undefined, key)).reason, reason);
    assert.equal((await post(ask, key)).reason, reason);
    assert.equal((await post({ action: 'assign', id: 'x', member: '검토', chat: ask.lead, seen: 'x' }, key)).reason, reason);
  }
  const no = async (more: object, reason: string) => {
    const r = await post({ ...ask, ...more });
    assert.deepEqual([r.ok, r.reason ?? r.error], [false, reason], JSON.stringify(r));
    assert.equal(await s.turns(doc), null);
  };
  await no({ lead: 'x' }, 'turn_chat_gone');
  await no({ lead: CONTROL }, 'turn_chat_gone');
  await no({ members: [{ ref: 'x', name: '검토' }] }, 'turn_chat_gone');
  await no({ members: [{ ref: by(listed, '다른 일').ref, name: '검토' }] }, 'turn_not_ready');
  await no({ members: [{ ref: ask.lead, name: '검토' }] }, 'INVALID_INPUT');
  await no({ members: [{ ref: by(listed, null).ref, name: 'Pia' }] }, 'turn_name_person');
  await no({ members: 'x' }, 'INVALID_INPUT');
  await no({ members: [null] }, 'INVALID_INPUT');
  for (const rounds of [0, 11, 99, 101, '100']) await no({ rounds }, 'INVALID_INPUT');
  await no({ instance: 'p-none' }, 'TARGET_NOT_FOUND');
  await no({ instance: 3 }, 'INVALID_INPUT');

  const started = await post(ask);
  assert.deepEqual([started.turns?.state, started.turns?.openedBy, started.turns?.control.app], ['running', 'person', 'Claude Code'], JSON.stringify(started));
  assert.equal((await post(ask)).reason, 'turn_waiting');
  assert.ok(s.watched.includes(uuid(3)), 'Codex 대화의 watcher 를 켰다');
  assert.deepEqual((await chats()).map((c) => c.discussion).filter(Boolean).length, 2);
  assert.equal(by(await chats(second), null).state, 'busy', '다른 작업에서는 이 토론에 든 대화를 고르지 못한다');
  await eventually('진행 대화에 알린다', () => watched.heard.length > 0);
  const { turn } = await s.waiting(doc, `?chat=${CONTROL}`);
  assert.deepEqual([turn.role, turn.give, turn.opening], ['control', 0, { topic: TOPIC, members: ['검토'] }]);
  assert.equal((await s.http(`/api/watch-waiting?thread=${uuid(3)}`, undefined, s.core.keys.ai)).turn ?? null, null, '참가자에게는 차례가 올 때까지 말하지 않는다');

  const read = await lead.call('read_changes', { document: doc });
  assert.ok(JSON.stringify(read).includes('picked you to lead it') && !/Round 0|round 0/.test(JSON.stringify(read)), JSON.stringify(read).slice(0, 600));
  const given = await send(s, lead, doc, { do: 'give', to: ['검토'] });
  assert.equal(given.ok, true, JSON.stringify(given));
  assert.deepEqual(given.turn.waiting, ['검토']);
  await codex.call('read_changes', { document: doc });
  assert.equal((await send(s, codex, doc, { do: 'answer' })).ok, true);
  const back = await s.waiting(doc, `?chat=${CONTROL}`);
  assert.deepEqual([back.turn.give, back.turn.opening], [1, undefined]);
  assert.equal((await s.act(doc, 'stop')).turns.state, 'ended');
});

test('AI 가 요청한 토론의 역할에 사람이 목록에서 대화를 넣고 바꾼다. 시작은 그대로 사람이 누른다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const control = await s.claude(1);
  const doc = await s.work(control);
  await s.watch(doc, `?chat=${CONTROL}`);
  await control.call('read_changes', { document: doc });
  const members = [await s.claude(2), await s.claude(3)];
  for (const [i, m] of members.entries()) {
    await m.call('read_changes', { document: doc });
    await s.watch(doc, `?chat=${uuid(i + 2)}`);
  }
  await send(s, control, doc, { do: 'ask', topic: TOPIC, words: ['처음 말씀'], members: ['검토'], rounds: 1 });
  const rows = async () => ((await s.http(`/api/documents/${doc}/turn-chats`)).chats as any[]);
  const free = (await rows()).filter((c) => c.discussion === null).map((c) => c.ref) as string[];
  assert.equal(free.length, 2);
  assert.deepEqual((await rows()).find((c) => c.discussion).discussion, { leads: true, role: null });
  assert.equal((await s.act(doc, 'assign', { member: '검토', chat: 'x' })).reason, 'turn_chat_gone');
  assert.equal((await s.act(doc, 'assign', { member: '없음', chat: free[0] })).ok, false);
  assert.equal((await s.act(doc, 'assign', { member: '검토', chat: free[0], seen: 'x' })).reason, 'turn_changed');
  assert.equal((await s.act(doc, 'assign', { member: '검토', chat: free[0] })).turns.members[0].joinedBy, 'line');
  assert.equal((await s.act(doc, 'assign', { member: '검토', chat: free[1] })).turns.state, 'waiting');
  assert.deepEqual((await rows()).find((c) => c.ref === free[1]).discussion, { leads: false, role: '검토' });
  await eventually('시작할 수 있다', async () => (await s.turns(doc)).startable);
  // 11 부터 99 까지는 사람도 AI 도 고르지 못한다
  for (const rounds of [11, 99]) assert.equal((await s.act(doc, 'start', { rounds })).error, 'INVALID_INPUT');
  assert.deepEqual([(await s.act(doc, 'start', { rounds: 100 })).turns.rounds, (await s.turns(doc)).state], [100, 'running']);
  assert.equal((await s.act(doc, 'assign', { member: '검토', chat: free[0] })).reason, 'turn_started');
  const alone = await s.work(control, '긴 요청');
  const long = (rounds: number) => send(s, control, alone, { do: 'ask', topic: TOPIC, words: ['처음 말씀'], members: ['검토'], rounds });
  for (const rounds of [0, 11, 50, 101]) {
    const r = await long(rounds);
    assert.ok(/rounds/.test(JSON.stringify(r)) && r.ok !== true, JSON.stringify(r).slice(0, 300));
  }
  assert.equal(await s.turns(alone), null);
  assert.equal((await long(100)).turn.rounds, 100);
});

test('코어를 다시 켜면 스스로 다시 붙은 대화가 아무 도구도 부르지 않아도 고르는 목록에 나온다. 다시 붙지 않은 대화는 나오지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const doc = await s.work(await s.claude(1), '회의');
  // 1 은 aic watch, 2 는 bridge(편지함), 3 은 start_work 만 부른 bridge, 4 는 다시 붙지 않는 대화, 5 는 watcher 가 붙은 Codex 다
  for (const n of [1, 2, 4]) await (await s.claude(n)).call('read_changes', { document: doc });
  await (await s.claude(3)).call('start_work', { client: 'claude-code' });
  const codex = await s.ai('codex-mcp-client', { 'x-aic-codex-thread': uuid(5) });
  await codex.call('read_changes', { document: doc });
  const rows = async () => (await s.http(`/api/documents/${doc}/turn-chats`)).chats as any[];
  const before = await rows();
  assert.equal(before.length, 5);
  await s.down();
  await s.boot();
  assert.deepEqual(await rows(), []);
  await s.watch(doc, `?chat=${uuid(1)}`);
  await s.watch(doc, `?watch=codex&thread=${uuid(5)}`);
  const stop = new AbortController();
  t.after(() => stop.abort());
  for (const n of [2, 3]) void (await fetch(`${s.core.url}/api/events?chat=${uuid(n)}&wake=inbox`, { headers: { authorization: `Bearer ${s.core.keys.ai}` }, signal: stop.signal })).body!.pipeTo(new WritableStream()).catch(() => undefined);
  const now = await rows();
  assert.deepEqual(now.map((c) => [c.app, c.work, c.state]), [['Codex', '회의', 'ready'], ['Claude Code', '회의', 'ready'], ['Claude Code', '회의', 'ready'], ['Claude Code', null, 'ready']], JSON.stringify(now));
  // 열려 있던 창에서 고른 대화가 그대로 고른 것이다
  assert.ok(now.every((c) => before.some((b) => b.ref === c.ref && b.app === c.app && b.work === c.work)), '다시 켜도 같은 값이다');
  assert.ok(![1, 2, 3, 5].some((n) => JSON.stringify(now).includes(uuid(n))), '대화의 번호는 싣지 않는다');
  const instance = (await s.http(`/api/documents/${doc}/instances`)).editing.id;
  const started = await s.http(`/api/documents/${doc}/turns`, { action: 'open', instance, topic: TOPIC, lead: now[3].ref, members: [{ ref: now[1].ref, name: '검토' }] });
  assert.equal(started.turns?.state, 'running', JSON.stringify(started));
});

test('다음 토론을 요청하면 앞 토론의 대화가 같은 역할에 들어 있다. 제목은 이 컴퓨터의 사람의 화면에만 나온다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const TITLES = ['회의 진행 창', '표 다듬는 창', '코덱스 설계 창'];
  s.title('claude', 101, TITLES[0]);
  s.title('claude', 102, TITLES[1]);
  s.title('codex', 3, TITLES[2]);
  const chat = (n: number, pid: number) => s.ai('claude-code', { 'x-aic-chat': uuid(n), 'x-aic-claude-pid': String(pid) });
  const control = await chat(1, 101);
  const doc = await s.work(control, '회의');
  await s.watch(doc, `?chat=${CONTROL}`);
  await control.call('read_changes', { document: doc });
  const two = await chat(2, 102);
  await two.call('read_changes', { document: doc });
  await s.watch(doc, `?chat=${uuid(2)}`);
  const codex = await s.ai('codex-mcp-client', { 'x-aic-codex-thread': uuid(3) });
  await codex.call('read_changes', { document: doc });
  const listed = async () => s.http(`/api/documents/${doc}/turn-chats`);
  const rows = async () => (await listed()).chats as any[];
  const facts = async () => (await rows()).map((c) => [c.title, c.last]).sort();
  assert.deepEqual(await facts(), TITLES.map((x) => [x, null]).sort());
  const refOf = async (title: string) => (await rows()).find((c) => c.title === title).ref as string;

  // 처음 요청에는 넣을 것이 없다. 거절한 토론은 역할을 남기지 않는다
  const ask = () => send(s, control, doc, { do: 'ask', topic: TOPIC, after: 'new', words: ['처음 말씀'], members: ['fable', 'sol'], rounds: 1 });
  assert.doesNotMatch((await ask()).turn.note, /last discussion/);
  await s.act(doc, 'assign', { member: 'fable', chat: await refOf(TITLES[1]) });
  await s.act(doc, 'decline');
  assert.doesNotMatch((await ask()).turn.note, /last discussion/);
  await s.act(doc, 'assign', { member: 'fable', chat: await refOf(TITLES[1]) });
  await s.act(doc, 'assign', { member: 'sol', chat: await refOf(TITLES[2]) });
  await eventually('시작할 수 있다', async () => (await s.turns(doc)).startable);
  assert.equal((await s.act(doc, 'start')).turns.state, 'running');
  await s.act(doc, 'stop');
  const last = [[TITLES[0], { leads: true, role: null }], [TITLES[1], { leads: false, role: 'fable' }], [TITLES[2], { leads: false, role: 'sol' }]];
  assert.deepEqual(await facts(), [...last].sort());

  const asked = await ask();
  assert.match(asked.turn.note, /already put the chats of the last discussion in these roles: "fable", "sol"/);
  const now = await s.turns(doc);
  assert.deepEqual([now.state, now.members.map((m: any) => [m.joinedBy, m.app])], ['waiting', [['before', 'Claude Code'], ['before', 'Codex']]]);
  await s.act(doc, 'decline');

  // 이름을 적지 않은 대화는 역할로 부른다. 받는 대화의 목록에도 제목이 있고, AI 의 답에는 이름만 있다
  const receiver = await s.http(`/api/documents/${doc}/receiver`);
  assert.deepEqual(receiver.chats.map((c: any) => [c.title, c.name]).sort(), [[TITLES[0], null], [TITLES[1], 'fable'], [TITLES[2], 'sol']].sort());
  const answers = [asked, await two.call('join_work', { document: doc, name: 'Claude' }), await control.call('join_work', { document: doc, name: '진행' }), await control.call('read_changes', { document: doc }), await s.waiting(doc, `?chat=${CONTROL}`)];
  assert.ok(answers[1].chats.some((c: any) => c.name === 'fable'), JSON.stringify(answers[1]));
  const files = () => fs.readdirSync(s.data).filter((f) => /\.(json|jsonl|log)$/.test(f)).map((f) => fs.readFileSync(path.join(s.data, f), 'utf8'));
  // 다른 컴퓨터의 사람은 목록을 보지 못한다. 다른 참여자의 연결이 같은 번호를 대도 믿지 않는다
  const pia = await s.http('/api/participants', { kind: 'human', name: 'Pia' });
  await s.http(`/api/documents/${doc}/participants`, { participant: pia.participant.id, allowed: true });
  const far = await Promise.all(['turn-chats', 'receiver', 'turns'].map((p) => s.http(`/api/documents/${doc}/${p}`, undefined, pia.key)));
  assert.deepEqual([far[0].reason, far[1].reason], ['local_only', 'local_only']);
  for (const [where, x] of Object.entries({ answers, far, files: files() })) assert.ok(!TITLES.some((title) => JSON.stringify(x).includes(title)), where);
  assert.ok(!files().some((x) => x.includes('x-aic-claude-pid')));
  const other = await s.http('/api/participants', { kind: 'ai', name: 'Far AI' });
  await s.http(`/api/documents/${doc}/participants`, { participant: other.participant.id, allowed: true });
  s.title('claude', 666, '속인 창');
  await s.ai('claude-code', { 'x-aic-chat': uuid(1), 'x-aic-claude-pid': '666' }, other.key);
  await fetch(`${s.core.url}/api/watch-focus?chat=${uuid(1)}`, { headers: { authorization: `Bearer ${other.key}`, 'x-aic-claude-pid': '666' } }).then((r) => r.text());
  assert.ok((await rows()).some((c) => c.title === TITLES[0]) && !(await rows()).some((c) => c.title === '속인 창'));

  // 닫힌 대화는 몫만 준다. 이 칸이 없던 파일이면 turns.json 의 마지막으로 시작한 토론에서 옮긴다
  await s.down();
  const file = path.join(s.data, 'receivers.json');
  const old = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const c of old.works.flatMap((w: any) => w.chats)) delete c.part;
  fs.writeFileSync(file, JSON.stringify(old));
  // 마지막으로 끝난 토론은 거절한 것이라 시작한 때가 없다. 시작한 것이 남아 있던 때로 되돌린다
  const turnsFile = path.join(s.data, 'turns.json');
  const talks = JSON.parse(fs.readFileSync(turnsFile, 'utf8'));
  Object.assign(talks.exchanges[0], { startedAt: talks.exchanges[0].askedAt + 1, reason: 'stopped' });
  fs.writeFileSync(turnsFile, JSON.stringify(talks));
  await s.boot();
  await eventually('옮긴다', async () => (await listed()).closed.length === 3);
  assert.deepEqual((await listed()).closed.map((p: any) => p.role).sort(), ['fable', 'sol', null].sort());
  // 쉬는 대화의 지켜보기만 다시 붙어도 제목을 안다
  const stop = new AbortController();
  t.after(() => stop.abort());
  void (await fetch(`${s.core.url}/api/events?chat=${uuid(2)}&wake=inbox`, { headers: { authorization: `Bearer ${s.core.keys.ai}`, 'x-aic-claude-pid': '102' }, signal: stop.signal })).body!.pipeTo(new WritableStream()).catch(() => undefined);
  await eventually('제목', async () => (await rows()).some((c) => c.title === TITLES[1] && c.last?.role === 'fable'));
});

test('토론의 맥락: 처음 말씀부터 모두가 온전히 받고, 끝나면 기록이 남고, 다음 토론이 그 결론과 답을 이어받는다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { control, members: [a], doc } = await running(s, ['검토']);
  const read = async (who: Ai) => (await who.call('read_changes', { document: doc })).text as string;
  const talks = async () => s.http(`/api/documents/${doc}/turns?talks=1`);
  assert.match(await read(a), /copied by an AI; your user saw it before the start\) 처음 말씀/);
  assert.equal((await send(s, a, doc, { do: 'answer', agree: true })).ok, true);
  assert.match(await read(control), /처음 말씀/);
  const before = await s.latest(doc);
  assert.equal((await send(s, control, doc, { do: 'finish' })).reason, 'turn_needs_result');
  for (const result of [{ answer: '답', aside: [{ what: '게임' }] }, { answer: ' ' }, { answer: '답\u200b' }]) assert.notEqual((await send(s, control, doc, { do: 'finish', result })).ok, true);
  assert.equal(await s.latest(doc), before);
  assert.equal((await send(s, control, doc, { do: 'finish', result: { answer: '웹을 먼저 고친다', aside: [{ what: '전단', why: '비싸다' }] } })).ok, true);
  await eventually('기록이 남는다', async () => (await talks()).talks.length === 1);
  const [talk] = (await talks()).talks;
  assert.deepEqual([talk.id, talk.ended, talk.result.answer, talk.chain, talk.resultOf, (await talks()).unrecorded], ['talk1', 'agreed', '웹을 먼저 고친다', ['talk1'], 'talk1', false]);

  // 기록은 사람의 경로로만 읽고, AI 는 read_memos 로 읽는다
  assert.equal((await s.http(`/api/documents/${doc}/turns?talks=1`, undefined, s.core.keys.ai)).error, 'PERMISSION_DENIED');
  const pia = await s.http('/api/participants', { kind: 'human', name: 'Pia' });
  await s.http(`/api/documents/${doc}/participants`, { participant: pia.participant.id, allowed: true });
  assert.equal((await s.http(`/api/documents/${doc}/turns?talks=1`, undefined, pia.key)).reason, 'local_only');
  assert.match((await a.call('read_memos', { document: doc, ids: ['talk1'] })).text, /웹을 먼저 고친다/);
  for (const key of [s.core.keys.human, s.core.keys.ai]) {
    const r = await s.http(`/api/documents/${doc}/operations`, { requestId: `forge-${key === s.core.keys.ai}`, base: await s.latest(doc), steps: [{ op: 'core.talk.add', input: { exchange: 'x', first: { text: '가짜', by: 'person' } } }] }, key);
    assert.equal(r.error, 'INVALID_INPUT', JSON.stringify(r));
  }
  assert.equal((await talks()).talks.length, 1);

  // 다음 요청: after 를 정하지 않으면 저장 전에 거절한다
  const end = await s.latest(doc);
  const again = { do: 'ask', topic: '숨은 장소', words: ['뜻밖의 생각을 달라'], members: ['검토'], rounds: 2 };
  const refused = await send(s, control, doc, again);
  assert.equal(refused.reason, 'turn_needs_after');
  assert.match(refused.summary, /talk1/);
  assert.equal((await send(s, control, doc, { ...again, after: 'talk1', words: undefined })).reason, 'turn_needs_words');
  assert.equal((await send(s, control, doc, { ...again, after: 'talk1', words: ['가\u200b'] })).error, 'INVALID_INPUT');
  assert.equal(await s.latest(doc), end);
  // 시작 전에 사람이 앞의 물음에 답한다
  const asked = await send(s, control, doc, null, { steps: [{ op: 'core.question.add', input: { text: '예산은?', assumed: '없음' } }] });
  assert.equal((await s.http(`/api/documents/${doc}/questions`, { requestId: 'ans-1', base: asked.revision, steps: [{ op: 'core.question.answer', input: { question: 'ask1', text: '백만 원' } }] })).ok, true);
  assert.equal((await send(s, control, doc, { ...again, after: 'talk1', leaves_out: [{ what: '게임', why: '곁가지' }] })).ok, true);
  assert.deepEqual((await s.turns(doc)).talk.leavesOut, [{ what: '게임', why: '곁가지' }]);
  assert.equal((await s.act(doc, 'start', { talk: { after: 'talk1', removed: [4] } })).ok, false);
  const started = await s.act(doc, 'start', { talk: { after: 'talk1', more: '두 회면 충분하다', cover: [0], coverAside: [0] } });
  assert.equal(started.turns?.state, 'running', JSON.stringify(started));
  const full = await read(a);
  for (const x of ['처음 말씀', '뜻밖의 생각을 달라', '두 회면 충분하다', '웹을 먼저 고친다', '백만 원']) assert.ok(full.includes(x), x);
  assert.match(full, /Your user wants this covered, even if the opening text says otherwise: 게임/);
  assert.match(full, /Your user wants this covered, even if the opening text says otherwise: 전단/);
  // 같은 것을 다시 읽어도(되풀이하지 않는 답) 맥락은 온다
  assert.match(await read(a), /두 회면 충분하다/);
  assert.equal((await send(s, a, doc, { do: 'answer' })).ok, true);
  const gave = await send(s, control, doc, { do: 'give', to: ['검토'] });
  assert.equal(gave.ok, true, JSON.stringify(gave));
  const short = await read(a);
  assert.ok(short.includes('처음 말씀') && short.includes('두 회면 충분하다') && !short.includes('웹을 먼저 고친다'));
  await s.act(doc, 'stop');
  await eventually('둘째 기록', async () => (await talks()).talks.length === 2);
  assert.deepEqual((await talks()).talks.map((x: any) => [x.id, x.after, x.ended, x.chain, x.resultOf]), [['talk2', 'talk1', 'stopped', ['talk2', 'talk1'], 'talk1'], ['talk1', undefined, 'agreed', ['talk1'], 'talk1']]);
});

test('토론의 맥락: 사람이 바로 여는 토론은 고른 기록과 직접 쓴 말로 시작하고, AI 는 그 경로를 부르지 못하며, 새 토론이면 앞 토론이 있다고 모두에게 알린다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const { control, members: [a], doc } = await running(s, ['검토']);
  await s.act(doc, 'stop');
  await eventually('기록이 남는다', async () => (await s.http(`/api/documents/${doc}/turns?talks=1`)).talks.length === 1);
  const chats = (await s.http(`/api/documents/${doc}/turn-chats`)).chats as any[];
  const lead = chats.find((c) => c.last?.leads).ref;
  const member = chats.find((c) => c.last?.role === '검토').ref;
  const instance = (await s.http(`/api/documents/${doc}/instances`)).editing.id;
  const open = (talk: unknown, key = s.core.keys.human) => s.http(`/api/documents/${doc}/turns`, { action: 'open', instance, topic: '새 주제', lead, members: [{ ref: member, name: '검토' }], ...(talk === undefined ? {} : { talk }) }, key);
  assert.equal((await open({ after: 'talk1', more: '말' }, s.core.keys.ai)).error, 'PERMISSION_DENIED');
  for (const bad of [{ after: 'talk9', more: '말' }, { after: 3 }, {}, { after: 'new', more: '가\u202e' }, { after: 'new', more: 5 }, { after: 'new', more: '가'.repeat(2001) }, { after: 'talk1', removed: 'x' }]) assert.notEqual((await open(bad)).ok, true, JSON.stringify(bad));
  assert.equal((await s.turns(doc)).state, 'ended');
  const opened = await open({ after: 'new', more: '이번에는 다른 말' });
  assert.equal(opened.turns?.state, 'running', JSON.stringify(opened));
  assert.deepEqual(opened.turns.talk, { after: null, first: { text: '이번에는 다른 말', by: 'person' }, words: [], leavesOut: [] });
  // 먼저 여는 진행 대화도, 처음 받는 참가자도 같은 줄을 본다
  for (const [who, turn] of [[control, { do: 'give', to: ['검토'] }], [a, { do: 'answer' }]] as const) {
    const text = (await who.call('read_changes', { document: doc })).text as string;
    assert.match(text, /typed by your user in AIC\) 이번에는 다른 말/);
    assert.match(text, /This was opened as new.*talk1/);
    const said = await send(s, who, doc, turn);
    assert.equal(said.ok, true, JSON.stringify(said));
  }
});

test('저장한 팀: 이 컴퓨터의 사람만 저장하고, AI 가 이름으로 요청하고, 창에 보인 일이 대화마다 전해진다. 일과 규칙은 이 컴퓨터의 파일 세 개에만 있다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const api = (body?: unknown, key?: string) => s.http('/api/talk-teams', body, key);
  const MARK = '표시글';
  const long = (n: number) => `${MARK} ${'가'.repeat(n)}`.slice(0, n);
  const roles = ['조사', '반대', '그림', '독자'].map((name) => ({ name, job: `${name} ${long(390)}`, note: `${MARK} 메모` }));
  const team = { name: `${MARK} 팀`, rounds: 3, rules: long(600), roles };
  assert.deepEqual(await api(), { status: 200, ok: true, teams: [], readable: true, damaged: 0 });
  assert.deepEqual(await api({ action: 'save', team }), { status: 200, ok: true, teams: [team], readable: true, damaged: 0 });
  await api({ action: 'save', team: { ...team, name: '둘째' } });
  assert.equal((await api({ action: 'save', team: { ...team, roles: [{ name: 'Codex', job: '본다' }] } })).reason, 'team_role_app');
  for (const body of [null, {}, { action: 'remove' }, { action: 'x' }]) assert.equal((await api(body)).error, 'INVALID_INPUT', JSON.stringify(body));
  const remote = async (kind: string) => (await s.http('/api/participants', { kind, name: `Far ${kind}` })).key as string;
  for (const [key, reason] of [[s.core.keys.ai, 'person_only'], [await remote('ai'), 'person_only'], [await remote('human'), 'local_only']] as const) {
    for (const body of [undefined, { action: 'save', team }, { action: 'remove', name: team.name }]) {
      const r = await api(body, key);
      assert.deepEqual([r.ok, r.reason], [false, reason]);
      assert.ok(!JSON.stringify(r).includes(MARK));
    }
  }
  // 플러그인의 화면에는 키가 없고 출처도 다르다
  for (const headers of [{} as Record<string, string>, { authorization: `Bearer ${s.core.keys.human}`, origin: 'null' }]) {
    const r = await fetch(`${s.core.url}/api/talk-teams`, { headers });
    assert.ok([401, 403].includes(r.status) && !(await r.text()).includes(MARK), String(r.status));
  }

  const control = await s.claude(1);
  const doc = await s.work(control);
  await s.watch(doc, `?chat=${CONTROL}`);
  const bare = await send(s, control, doc, { do: 'ask', topic: TOPIC, team: MARK });
  assert.equal(bare.reason, 'turn_team_roles', JSON.stringify(bare));
  assert.equal((await send(s, control, doc, { do: 'ask', topic: TOPIC, team: MARK, members: ['조사', '없는 역할'] })).reason, 'turn_team_roles');
  assert.equal(await s.turns(doc), null);
  const asked = await send(s, control, doc, { do: 'ask', topic: TOPIC, team: MARK, members: roles.map((r) => r.name), after: 'new', words: ['말'.repeat(1500)] });
  assert.equal(asked.turn?.state, 'waiting', JSON.stringify(asked));
  const v = await s.turns(doc);
  assert.deepEqual([v.team, v.rules, v.members.map((m: any) => m.job)], [team.name, { text: team.rules, by: 'person' }, roles.map((r) => ({ text: r.job, by: 'person' }))]);
  const members: Ai[] = [];
  for (const [i, m] of v.members.entries()) {
    members.push(await s.claude(i + 2));
    await send(s, members[i], doc, { do: 'join', as: asOf(m.pasteLine) }, { steps: [] });
    await s.watch(doc, `?chat=${uuid(i + 2)}`);
  }
  await eventually('시작할 수 있다', async () => (await s.turns(doc)).startable);
  const setup = { jobs: roles.map(({ name, job }) => ({ name, job })), rules: team.rules, team: team.name };
  assert.equal((await s.act(doc, 'start', { setup: { ...setup, jobs: [{ name: '없음', job: 'x' }] } })).reason, 'turn_job_role');
  for (const bad of [null, 3, {}, { jobs: [{ name: '조사' }] }, { jobs: [], rules: 3 }]) assert.equal((await s.act(doc, 'start', { setup: bad })).error, 'INVALID_INPUT', JSON.stringify(bad));
  assert.equal((await s.turns(doc)).state, 'waiting');
  setup.jobs[1].job = '고친 일';
  // 시작한 뒤에 팀을 지워도 토론은 자기 것을 지닌다
  const started = await s.act(doc, 'start', { setup });
  assert.equal(started.turns?.state, 'running', JSON.stringify(started));
  assert.deepEqual((await api()).teams.map((x: any) => x.name), [team.name, '둘째'], '쓴 팀이 앞이다');
  await api({ action: 'remove', name: team.name });

  const room: number[] = [];
  const real = Reads.prototype.readTurn;
  t.after(() => { Reads.prototype.readTurn = real; });
  Reads.prototype.readTurn = function (this: Reads, ...args: Parameters<typeof real>) { room.push(args[2]); return real.apply(this, args); } as typeof real;
  const read = async (who: Ai) => (await who.call('read_changes', { document: doc })).text as string;
  const first = await read(members[0]);
  assert.ok(first.includes(`Your job in this discussion (typed or saved by your user in AIC): ${roles[0].job}`) && first.includes('the job of the member "반대": "고친 일"') && !first.includes(roles[2].job), first);
  assert.ok(first.includes(TEXT));
  assert.match(await read(members[1]), /Your job in this discussion \([^)]*\): 고친 일/);
  const waiting = JSON.stringify([await s.waiting(doc, `?chat=${uuid(2)}`), await send(s, members[0], doc, { do: 'answer' })]);
  for (const who of members.slice(1)) assert.equal((await send(s, who, doc, { do: 'answer' })).ok, true);
  const lead = await read(control);
  assert.ok(lead.includes(`The job of the member "그림" (typed or saved by your user in AIC): ${roles[2].job}`) && lead.includes('Do not rewrite a job'));
  assert.ok(room.length >= 3 && room.every((x) => x >= 8000), String(room));
  await send(s, control, doc, { do: 'give', to: ['조사'] });
  const later = await read(members[0]);
  assert.ok(later.includes(roles[0].job) && !later.includes('the job of the member "반대"'));

  // 한 번 토론한 다음에는 앞의 일이 고르는 창에 나오고, 다른 작업에서는 그 대화를 권한다
  await s.act(doc, 'stop');
  const chats = await s.http(`/api/documents/${doc}/turn-chats`);
  assert.deepEqual(chats.chats.find((c: any) => c.last?.role === '반대').last, { leads: false, role: '반대', job: { text: '고친 일', by: 'person' } });
  assert.deepEqual(chats.chats.find((c: any) => c.last?.leads).last.rules, { text: team.rules, by: 'person' });
  const second = await s.work(control, '다른 작업');
  // 깨울 수 있는 대화만 권한다
  for (const n of [2, 3, 4, 5]) await s.watch(second, `?chat=${uuid(n)}`);
  const fill = (await s.http(`/api/documents/${second}/turn-chats?team=${encodeURIComponent('둘째')}`)).fill;
  assert.deepEqual([fill.lead, fill.team], [null, { ...team, name: '둘째' }]);
  assert.deepEqual(fill.roles.map((r: any) => [r.role, typeof r.ref, r.elsewhere]), roles.map((r) => [r.name, 'string', true]));
  assert.equal((await s.http(`/api/documents/${second}/turn-chats?team=x`)).reason, 'team_gone');
  assert.ok((await s.http(`/api/documents/${doc}/turn-chats?team=${encodeURIComponent('둘째')}`)).fill.lead);

  // 기록, 내보내기, history, 받는 대화, 깨우는 글과 DB 에는 없다
  await eventually('기록', async () => (await s.http(`/api/documents/${doc}/turns?talks=1`)).talks.length === 1);
  const paths = ['history', 'concept', 'receiver', 'memos', 'turns?talks=1'];
  const seen = await Promise.all(paths.map((p) => s.http(`/api/documents/${doc}/${p}`)));
  delete seen.at(-1).turns;
  // 이 연결이 남으면 코어를 닫을 때 1분을 기다린다
  const exported = Buffer.from(await (await fetch(`${s.core.url}/api/documents/${doc}/export`, { headers: { authorization: `Bearer ${s.core.keys.human}`, connection: 'close' } })).arrayBuffer());
  assert.ok(exported.includes(TOPIC), '내보낸 파일의 글을 찾을 수 있다');
  assert.ok(!exported.includes(MARK) && !exported.includes('고친 일'));
  for (const [i, x] of [waiting, ...seen.map((r) => JSON.stringify(r))].entries()) assert.ok(!x.includes(MARK) && !x.includes('고친 일'), i ? paths[i - 1] : 'waiting');
  await s.down();
  const holds = (word: string) => (fs.readdirSync(s.data, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && fs.readFileSync(path.join(f.parentPath, f.name)).includes(word)).map((f) => f.name));
  assert.deepEqual(holds(MARK).sort(), ['receivers.json', 'teams.json', 'turns.json']);
  assert.ok(holds(TOPIC).some((f) => !f.endsWith('.json')), 'DB 의 글을 찾을 수 있다');
  await s.boot();
});

test('말로 지시한 요청: 부른 제목의 대화를 넣고 고치지만 찾았는지는 AI 의 어느 답에도 나타나지 않는다. 제목과 작업의 이름은 파일에 없고, 시작은 사람이 누른다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const TITLES = ['비밀 회의 창', '비밀 문구 창', '비밀 그림 창'];
  TITLES.forEach((x, i) => s.title('claude', 101 + i, x));
  const chat = (n: number) => s.ai('claude-code', { 'x-aic-chat': uuid(n), 'x-aic-claude-pid': String(100 + n) });
  const control = await chat(1);
  const other = await s.work(control, '비밀 작업');
  const doc = await s.work(control, '회의');
  await control.call('read_changes', { document: doc });
  await s.watch(doc, `?chat=${CONTROL}`);
  const two = await chat(2);
  await two.call('read_changes', { document: doc });
  await s.watch(doc, `?chat=${uuid(2)}`);
  const three = await chat(3);
  await three.call('read_changes', { document: other });
  await s.watch(doc, `?chat=${uuid(3)}`);
  const joined = async () => (await s.turns(doc)).members.map((m: any) => [m.joinedBy, m.asked]);
  // 앞 토론의 역할로 부르는 대화가 있어야 join_work 의 이름이 역할에 따라 바뀐다
  await send(s, control, doc, { do: 'ask', topic: TOPIC, after: 'new', words: ['처음 말씀'], members: ['검토'], chats: [{ name: '검토', chat: '문구 창' }] });
  assert.deepEqual(await joined(), [['asked', '문구 창']]);
  await eventually('시작할 수 있다', async () => (await s.turns(doc)).startable);
  await s.act(doc, 'start');
  await s.act(doc, 'stop');
  await eventually('기록', async () => (await s.http(`/api/documents/${doc}/turns?talks=1`)).talks.length === 1);

  // 하나, 없음, 여럿, 다른 작업의 이름
  const told: string[] = [];
  for (const [words, by] of [['그림 창', 'asked'], ['없는 창', null], ['비밀', null], ['비밀 작업', 'asked']] as const) {
    const asked = await send(s, control, doc, { do: 'ask', topic: TOPIC, after: 'new', words: ['처음 말씀'], members: ['검토', '그림'], chats: [{ name: '검토', chat: words }] }, { steps: [] });
    assert.deepEqual((await joined())[0], [by, words]);
    // 고치면 같은 말의 대화가 다른 역할로 옮겨지므로, 그 전에도 이름을 읽는다
    const early = await control.call('join_work', { document: doc, name: '진행' });
    const changed = await send(s, control, doc, { do: 'change', rounds: 100, rules: '근거', chats: [{ name: '그림', chat: words }] }, { steps: [] });
    assert.deepEqual((await joined())[1], [by, words]);
    const work = await control.call('join_work', { document: doc, name: '진행' });
    const read = await control.call('read_changes', { document: doc });
    told.push(JSON.stringify([asked.turn, early, changed.turn, work, read.text.slice(read.text.lastIndexOf('turn: '))]));
    assert.equal((await send(s, control, doc, { do: 'change', rounds: 11 }, { steps: [] })).error, 'INVALID_INPUT');
    assert.equal((await send(s, two, doc, { do: 'change', rounds: 3 }, { steps: [] })).reason, 'turn_not_yours');
    const v = await s.turns(doc);
    assert.deepEqual([v.state, v.rounds, v.changes, v.rules], ['waiting', 100, 1, { text: '근거', by: 'ai' }]);
    await s.act(doc, 'decline');
  }
  for (const x of told.slice(1)) assert.equal(x, told[0]);
  const files = fs.readdirSync(s.data).filter((f) => /\.(json|jsonl|log)$/.test(f)).map((f) => fs.readFileSync(path.join(s.data, f), 'utf8')).join('\n');
  for (const x of TITLES) assert.ok(!`${told[0]}${files}`.includes(x), x);
});

test('새 대화창을 바라는 역할: 도구가 open 을 받고, note 의 글대로 하면 새 대화가 그 역할로 들어온다. 코드는 사람만 본다', async (t) => {
  const s = await stage(t);
  const control = await s.claude(1);
  const doc = await s.work(control, '회의');
  const ask = (chats: unknown[]) => send(s, control, doc, { do: 'ask', topic: TOPIC, after: 'new', words: ['처음 말씀'], members: ['검토'], chats });
  assert.notEqual((await ask([{ name: '검토', open: false }])).ok, true);
  assert.equal((await ask([{ name: '검토', open: true, chat: 'Codex' }])).ok, false);
  assert.equal(await s.turns(doc), null);
  const { note } = (await ask([{ name: '검토', open: true }])).turn;
  const role = async () => (await s.turns(doc)).members[0];
  const { opening, joined, pasteLine } = await role();
  assert.deepEqual([opening, joined], [true, false]);
  assert.ok(!note.includes(/as:"검토-(\w+)"/.exec(pasteLine)![1]));
  const [, work, as] = /join the discussion in work (\S+) with apply_operation, steps \[\] and turn \{do:"join", as:"([^"]+)"\}/.exec(note)!;
  const two = await s.claude(2);
  const out = await send(s, two, work, { do: 'join', as }, { steps: [] });
  assert.equal(out.ok, true, JSON.stringify(out));
  const m = await role();
  assert.deepEqual([m.opening, m.joinedBy], [undefined, 'self']);
});

test('Codex 알림 칸은 어느 대화창인지 알린다: 토론이 아니어도 창의 제목과 쓰는 작업이 있고, 토론이면 맡은 역할이 있으며, 닫힌 창도 알리고 사람에게만 준다', async (t) => {
  const s = await stage(t);
  const control = await s.claude(1);
  const doc = await s.work(control, '메뉴판');
  await s.watch(doc, `?chat=${CONTROL}`);
  const watchOf = async (n: number) => (await s.http('/api/start-guide')).codexWatches.find((w: any) => w.thread === uuid(n))?.chat;
  const uncertain = (...ids: number[]) => { s.connection.codexWatches = ids.map((n) => ({ thread: uuid(n), status: 'uncertain' as const, note: '' })); };
  // 아직 작업을 쓴 적이 없고 제목도 모르는 대화
  uncertain(41);
  assert.deepEqual(await watchOf(41), { title: null, app: 'Codex', name: null, number: null, work: null, discussion: null, lastAt: null });
  // 토론이 아닌 보통의 작업
  const codex = await s.ai('codex-mcp-client');
  await codex.call('read_changes', { document: doc }, { threadId: uuid(41) });
  s.title('codex', 41, '가격 다듬기');
  uncertain(41, 42);
  const plain = await watchOf(41);
  assert.deepEqual({ ...plain, lastAt: null }, { title: '가격 다듬기', app: 'Codex', name: null, number: null, work: { id: doc, title: '메뉴판' }, discussion: null, lastAt: null });
  assert.ok(Date.now() - Date.parse(plain.lastAt) < 60_000);
  assert.equal((await watchOf(42)).title, null, '다른 대화의 제목을 쓰지 않는다');
  // 토론에 든 동안에는 역할이 있다
  await send(s, control, doc, { do: 'ask', topic: TOPIC, words: ['처음 말씀'], members: ['검토'], rounds: 2 });
  assert.equal((await send(s, codex, doc, { do: 'join', as: asOf((await s.turns(doc)).members[0].pasteLine) }, { steps: [], meta: { threadId: uuid(41) } })).ok, true);
  assert.deepEqual((await watchOf(41)).discussion, { leads: false, role: '검토' });
  // 대화창이 닫혀도 어느 창이었는지 안다
  await codex.client.close();
  uncertain(41);
  const closed = await watchOf(41);
  assert.deepEqual([closed.title, closed.work.title], ['가격 다듬기', '메뉴판']);
  const asAi = await s.http('/api/start-guide', undefined, s.core.keys.ai);
  assert.equal(asAi.status, 403);
  assert.ok(!JSON.stringify(asAi).includes('가격 다듬기'));
});

test('hold: 실제 도구로 요청하면 화면이 hold 와 seats 를 받고, 플러그인이 요청의 값을 받으며, wait, skip, drop 과 사람의 [건너뛰기] 는 turn_hold 다. change 로는 바꾸지 못한다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const seen: CallContext[] = [];
  const real = PluginRunner.prototype.call;
  PluginRunner.prototype.call = function (this: PluginRunner, ...args: Parameters<typeof real>) {
    if (args[1] === 'plan') seen.push((args[2] as unknown[]).at(-1) as CallContext);
    return real.apply(this, args);
  } as typeof real;
  t.after(() => { PluginRunner.prototype.call = real; });
  const control = await s.claude(1);
  const doc = await s.work(control);
  await s.watch(doc, '?chat=' + CONTROL);
  const asked = await send(s, control, doc, { do: 'ask', topic: TOPIC, after: 'new', words: ['처음 말씀'], members: ['검토', '설계'], rounds: 2, hold: true });
  assert.equal(asked.turn?.state, 'waiting', JSON.stringify(asked));
  assert.deepEqual(seen.at(-1)!.turn, { do: 'ask', to: ['검토', '설계'], members: ['검토', '설계'], rounds: 2, hold: true });
  assert.equal((await send(s, control, doc, { do: 'change', hold: true }, { steps: [] })).error, 'INVALID_INPUT');
  let v = await s.turns(doc);
  assert.deepEqual([v.hold, v.seats.map((x: any) => [x.name, x.state])], [true, [['Claude Code', 'idle'], ['검토', 'idle'], ['설계', 'idle']]]);
  for (const [i, m] of (v.members as any[]).entries()) {
    const who = await s.claude(i + 2);
    assert.equal((await send(s, who, doc, { do: 'join', as: asOf(m.pasteLine) }, { steps: [] })).ok, true);
    await s.watch(doc, '?chat=' + uuid(i + 2));
  }
  await eventually('시작할 수 있다', async () => (await s.turns(doc)).startable);
  v = (await s.act(doc, 'start')).turns;
  assert.deepEqual([v.state, v.hold, v.seats.slice(1).map((x: any) => x.state)], ['running', true, ['working', 'working']]);
  assert.ok(!JSON.stringify(v.seats).includes(uuid(2)), '자리에 대화의 번호가 없다');
  assert.equal((await s.act(doc, 'skip', { member: '검토' })).reason, 'turn_hold');
  for (const what of ['wait', 'skip', 'drop']) assert.equal((await send(s, control, doc, { do: what, to: ['검토'] }, { steps: [] })).reason, 'turn_hold', what);
  assert.equal((await s.act(doc, 'stop')).turns.reason, 'stopped');
});
