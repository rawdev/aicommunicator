// aic bridge 가 Claude Code 대화를 스스로 깨우는 것의 시험(turn-taking.md 5절). 실제 코어와 실제 aic bridge 프로세스를 지나고, 편지함은 이 시험이 연
// 파이프나 임시 폴더의 소켓이다. 진짜 대화의 편지함에는 쓰지 않는다. 받을 대화를 고르는 시각의 규칙은 packages/core/src/activity/bridges.test.ts 가 본다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { newAiConnection } from '../../core/src/host/start-guide.ts';
import { CursorSetting } from '../../core/src/settings/cursor.ts';
import { requestOf, TestPhone } from '../../core/src/phone/test-client.ts';
import { startCore, type RunningCore } from '../../core/src/start.ts';
import { TrashMarks } from '../../core/src/trash/marks.ts';
import { choose } from '../../../tests/e2e/start-helper.ts';
import { BridgeWake, bridgeWakeText, wakesByInbox, type BridgeWakeTiming } from './bridge-wake.ts';
import { sessionChat } from './bridge.ts';
import { ALREADY_WOKEN, readChatWakes, runWatch, type WatchWake } from './watch.ts';

process.env.AIC_NO_BROWSER = '1';
// 켜는 코어가 이 컴퓨터의 Codex 공유 서버에 닿거나 그것을 켜지 않게 한다
process.env.AIC_NO_CODEX_SERVER = '1';
const packages = path.resolve(import.meta.dirname, '../..');
const CLI = fileURLToPath(new URL('./aic.ts', import.meta.url));
/** aic bridge 와 같은 runBridge 를, 도구 호출을 기다리는 시간만 짧게 하여 켠다. */
const quickBridge = (reactMs: number) => `
  const { runBridge } = await import(${JSON.stringify(new URL('./bridge.ts', import.meta.url).href)});
  const { claudeInbox } = await import(${JSON.stringify(new URL('./claude-inbox.ts', import.meta.url).href)});
  const { AIC_URL: url, AIC_KEY: key } = process.env;
  await runBridge(async () => ({ url, key }), undefined, { inbox: claudeInbox(), address: () => url.replace(/\\/mcp$/, ''), key: () => key, timing: { reactMs: ${reactMs} } });`;
const WATCH = 'aic-test watch --port 1';
const VERSION = '2.1.355';
const TOKEN = 'test-token-not-for-logs';
const PERSON = '사람이 화면에 쓴 말';
const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const eventually = async (what: string, ok: () => Promise<boolean> | boolean, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(40)) if (await ok()) return;
  assert.fail(what);
};

/** 이 시험의 편지함. texts 는 대화에 들어간 글이다. deaf 면 연결을 받자마자 끊는다. */
async function fakeInbox(t: TestContext) {
  const address = process.platform === 'win32' ? `\\\\.\\pipe\\aic-test\\${randomUUID()}` : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-inbox-')), 'inbox.sock');
  const box = { address, texts: [] as string[], tokens: [] as string[], deaf: false, refused: 0 };
  const open = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    socket.on('error', () => undefined);
    if (box.deaf) {
      box.refused += 1;
      return void socket.destroy();
    }
    open.add(socket);
    let rest = '';
    socket.on('data', (d) => {
      rest += d;
      for (let cut = rest.indexOf('\n'); cut >= 0; cut = rest.indexOf('\n')) {
        const m = JSON.parse(rest.slice(0, cut)) as { type: string; token?: string; message?: { content: string } };
        rest = rest.slice(cut + 1);
        if (m.type === 'auth') box.tokens.push(m.token!);
        else box.texts.push(m.message!.content);
      }
    });
  });
  await new Promise<void>((r) => server.listen(address, r));
  t.after(async () => {
    for (const s of open) s.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  });
  return box;
}

interface Chat {
  call: (tool: string, args: Record<string, unknown>, meta?: Record<string, unknown>) => Promise<any>;
  client: Client;
  close: () => Promise<void>;
}
const caller = (client: Client): Chat['call'] => async (tool, args, meta) => {
  const r = (await client.callTool({ name: tool, arguments: args, ...(meta ? { _meta: meta } : {}) })) as { content: Array<{ text?: string }> };
  const text = r.content.map((c) => c.text ?? '').join('\n');
  return text.startsWith('{') ? JSON.parse(text) : { text };
};

async function stage(t: TestContext) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-bridge-wake-'));
  // 처음부터 켜져 있는 커서 넘기기를 끈다(cursor.md 6절 8번)
  new CursorSetting({ data }).set(false);
  const logs: string[] = [];
  const codexStarted: string[] = [];
  /** 코어가 켠 Codex watcher 의 상태. */
  const codex = { status: 'ready' as 'ready' | 'failed' };
  /** 코어가 켠 watcher 가 알리는 상태를 바꾼다. null 이면 켠 적이 없는 것이다. */
  let setCodex: (thread: string, status: 'ready' | 'uncertain' | null) => void = () => undefined;
  const closing = new Set<() => unknown>();
  let core: RunningCore;
  let port = 0;
  const phoneFirst = 40_000 + Math.floor(Math.random() * 20_000);
  const phonePorts: [number, number] = [phoneFirst, phoneFirst + 50];
  const boot = async () => {
    const aiConnection = newAiConnection();
    setCodex = (thread, status) => {
      const rest = (aiConnection.codexWatches ?? []).filter((w) => w.thread !== thread);
      aiConnection.codexWatches = status === null ? rest : [...rest, { thread, status, note: status === 'uncertain' ? `Next: aic watch --check-codex --thread ${thread}` : '' }];
      core.server.notifyAiConnection();
    };
    core = await startCore({
      port, data, language: 'ko', pluginDirs: [packages], watchCommand: WATCH, aiConnection, openScreen: () => true,
      codexWatch: (thread) => {
        codexStarted.push(thread);
        if (!aiConnection.codexWatches?.some((w) => w.thread === thread)) aiConnection.codexWatches = [...(aiConnection.codexWatches ?? []), { thread, status: codex.status, note: '' }];
        return { started: true, ready: true };
      },
      // 휴대폰 앱의 포트는 켤 때만 열고 이 컴퓨터 안에서만 받는다
      phoneTest: { addresses: () => ['192.168.7.7'], host: () => '::1', ports: phonePorts },
      log: (l) => logs.push(l), error: (l) => logs.push(String(l)),
    });
    port = Number(new URL(core.url).port);
  };
  await boot();
  t.after(async () => {
    for (const end of closing) await end();
    await core.close();
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const http = async (p: string, body?: unknown, key = core.keys.human) => {
    const res = await fetch(core.url + p, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, ...((await res.json()) as any) };
  };
  /** 실제 aic bridge. Claude Code 처럼 편지함의 환경 변수를 주고 MCP 로 붙는다. */
  const bridge = async (o: { inbox?: { address: string }; name?: string; version?: string; env?: Record<string, string>; url?: string; reactMs?: number } = {}) => {
    const client = new Client({ name: o.name ?? 'claude-code', version: o.version ?? VERSION });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', import.meta.resolve('tsx'), ...(o.reactMs === undefined ? [CLI, 'bridge', '--no-start', '--data', data, '--port', String(port)] : ['--input-type=module', '-e', quickBridge(o.reactMs)])],
      env: {
        ...(Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'CODEX_THREAD_ID' && k !== 'CLAUDE_CODE_SESSION_ID' && !k.startsWith('CLAUDE_CODE_MESSAGING_'))) as Record<string, string>),
        AIC_URL: `${o.url ?? core.url}/mcp`, AIC_KEY: core.keys.ai,
        ...(o.inbox ? { CLAUDE_CODE_MESSAGING_SOCKET: o.inbox.address, CLAUDE_CODE_MESSAGING_TOKEN: TOKEN } : {}),
        ...o.env,
      },
      stderr: 'pipe',
    });
    const chat = { errors: '', notMcp: [] as string[] };
    transport.stderr!.on('data', (d) => (chat.errors += d));
    client.onerror = (e) => chat.notMcp.push(e.message);
    await client.connect(transport);
    const close = async () => {
      closing.delete(close);
      await client.close().catch(() => undefined);
    };
    closing.add(close);
    /** Windows 의 강제 종료처럼 코어에 닫는다고 알리지 못하고 꺼진다. */
    const kill = async () => {
      process.kill(transport.pid!, 'SIGKILL');
      await close();
    };
    return Object.assign(chat, { client, call: caller(client), close, kill });
  };
  /** 머리글만 다른 MCP 연결. Codex 나 aic watch 를 쓰는 Claude Code 다. */
  const direct = async (name: string, headers: Record<string, string> = {}): Promise<Chat> => {
    const client = new Client({ name, version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}`, ...headers } } });
    await client.connect(transport);
    const close = async () => {
      closing.delete(close);
      await client.close().catch(() => undefined);
    };
    closing.add(close);
    return { client, call: caller(client), close };
  };
  /** aic watch --chat 처럼 작업의 알림을 듣는다. */
  const listen = async (doc: string, query: string) => {
    const stop = new AbortController();
    closing.add(() => stop.abort());
    const res = await fetch(`${core.url}/api/documents/${doc}/events${query}`, { headers: { authorization: `Bearer ${core.keys.ai}` }, signal: stop.signal });
    void res.body!.pipeTo(new WritableStream()).catch(() => undefined);
    return () => stop.abort();
  };
  const latest = async (doc: string) => (await http(`/api/documents/${doc}/instances`)).latest as string;
  const work = async (who: Pick<Chat, 'call'>, title: string) => (await choose(core.url, core.keys.human, await who.call('create_document', { title, plugin: 'aic.process-log' }))).documentId;
  let seq = 0;
  const write = async (who: Pick<Chat, 'call'>, doc: string, more: Record<string, unknown> = {}, meta?: Record<string, unknown>) =>
    who.call('apply_operation', { document: doc, request_id: `w-${(seq += 1)}`, base_revision: await latest(doc), steps: [{ op: 'log.add', input: { title: '글', decided: '정한 것' } }], ...more }, meta);
  const select = async (doc: string, key?: string) => {
    const r = await http(`/api/documents/${doc}/concept-selections`, { base: (await http(`/api/documents/${doc}/instances`, undefined, key)).latest, role: 'change', said: PERSON, payload: { format: 'test/1' }, records: [] }, key);
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.selection as string;
  };
  const watching = async (doc: string) => (await http(`/api/documents/${doc}/activity`)).ai.find((a: any) => a.participant === 'ai-1').wakes as { plain: number; inbox: number; codex: unknown[] };
  const turns = async (doc: string) => (await http(`/api/documents/${doc}/turns`)).turns;
  const act = async (doc: string, action: string) => {
    const v = await turns(doc);
    const r = await http(`/api/documents/${doc}/turns`, { action, id: v.id, seen: v.seen });
    assert.ok(r.turns, JSON.stringify(r));
  };
  /** 휴대폰 앱의 연결을 켜고 QR 코드를 읽은 휴대폰. */
  const phone = async () => new TestPhone((await http('/api/phone', { on: true })).code, '::1');
  /** 휴대폰에서 물은 것 하나. id 를 돌려준다. */
  const ask = async (from: TestPhone, words: string) => {
    const q = requestOf({ words });
    const r = await from.send('send', { id: q.id }, q.bytes);
    assert.equal(r.status, 200, JSON.stringify(r.head));
    return q.id;
  };
  return { data, logs, boot, http, bridge, phone, ask, direct, listen, latest, work, write, select, watching, turns, act, codexStarted, codex, setCodex: (thread: string, status: 'ready' | 'uncertain' | null) => setCodex(thread, status), get core() { return core; } };
}
type Stage = Awaited<ReturnType<typeof stage>>;
const asOf = (line: string) => /as:"([^"]+)"/.exec(line)![1];

/** 편지함이 있는 대화 하나와, 그 대화가 만들어 연 작업. 시작의 결과로 온 글은 비운다. */
async function chatWithWork(s: Stage, t: TestContext, title = '작업') {
  const inbox = await fakeInbox(t);
  const chat = await s.bridge({ inbox });
  const doc = await s.work(chat, title);
  await eventually('시작의 결과', () => inbox.texts.length === 1);
  await s.write(chat, doc);
  await eventually('bridge 가 작업을 지켜본다', async () => (await s.watching(doc)).inbox > 0);
  inbox.texts.length = 0;
  return { inbox, chat, doc };
}

test('편지함이 있으면 aic watch 없이 시작의 결과와 사람의 선택으로 깨운다. 안내문, start_work, 거절과 답 어디에도 aic watch 를 켜라는 말이 없다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const inbox = await fakeInbox(t);
  const chat = await s.bridge({ inbox });
  assert.match(chat.client.getInstructions()!, /AIC wakes this chat by itself\. Do not start aic watch/);
  assert.ok(!chat.client.getInstructions()!.includes(WATCH));
  const started = await chat.call('start_work', { client: 'claude-code' });
  assert.deepEqual([started.wake.how, started.wake.ready, started.wake.command], ['inbox', true, undefined], JSON.stringify(started.wake));

  const made = await chat.call('create_document', { title: '고를 작업', plugin: 'aic.process-log' });
  assert.match(made.next, /AIC wakes this chat when they choose/);
  const { documentId: doc } = await choose(s.core.url, s.core.keys.human, made);
  await eventually('시작의 결과', () => inbox.texts.length === 1);
  assert.match(inbox.texts[0], new RegExp(`^AIC: the person created work ${doc} for the start ${made.start} `));

  const wrote = await s.write(chat, doc);
  assert.equal(wrote.watch_off, undefined);
  await eventually('작업을 지켜본다', async () => (await s.watching(doc)).inbox === 1);
  assert.deepEqual(await s.watching(doc), { plain: 0, codex: [], inbox: 1, chats: { codex: 0, other: 1 } } as never);
  const selection = await s.select(doc);
  await eventually('선택', () => inbox.texts.length === 2);
  assert.ok(inbox.texts[1].startsWith(`AIC: the person sent selection ${selection} in work ${doc}.`), inbox.texts[1]);
  assert.ok(inbox.texts[1].includes('call describe_document for it first') && inbox.texts[1].includes('do nothing'));
  assert.ok(inbox.texts[1].includes(`\nYour user wrote on the AIC screen: "${PERSON}"\n`), inbox.texts[1]);
  assert.ok(!inbox.texts.join().includes('고를 작업'), '제목은 싣지 않는다');
  await chat.call('read_selection', { document: doc });
  await wait(3000);
  assert.equal(inbox.texts.length, 2, '한 번씩만 넣는다');
  assert.deepEqual([...new Set(inbox.tokens)], [TOKEN]);
  assert.deepEqual(chat.notMcp, [], '표준 출력에는 MCP 메시지만 있다');
});

test('질문함의 답과 넘어온 커서로 깨운다. 작업 셋을 지켜봐도 알림 하나는 한 번이고, 처리하지 않은 답이 다른 알림을 막지 않는다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  for (const title of ['둘째', '셋째']) {
    const before = inbox.texts.length;
    const other = await s.work(chat, title);
    await eventually('시작의 결과', () => inbox.texts.length > before);
    await s.write(chat, other);
  }
  await wait(2500);
  assert.equal(inbox.texts.length, 2, '세 작업의 연결이 모두 본 시작의 결과도 한 번이다');
  inbox.texts.length = 0;

  const asked = await s.write(chat, doc, { steps: [{ op: 'core.question.add', input: { text: '물을 것', assumed: '가정' } }] });
  assert.equal(asked.ok, true, JSON.stringify(asked));
  const question = asked.created[0];
  const answered = await s.http(`/api/documents/${doc}/questions`, { requestId: 'a-1', base: await s.latest(doc), steps: [{ op: 'core.question.answer', input: { question, text: PERSON } }] });
  assert.deepEqual([answered.delivery, answered.reader], ['will_wake', 'Claude Code'], JSON.stringify(answered));
  await eventually('답', () => inbox.texts.length === 1);
  assert.ok(inbox.texts[0].startsWith(`AIC: the person wrote in the question box of work ${doc}: ${question}.`), inbox.texts[0]);
  // 답의 글을 바로 싣는다(questions.md 4절). 질문의 원래 글은 AI 가 쓴 것이라 싣지 않는다
  assert.ok(inbox.texts[0].includes(`\nYour user answered ${question}: "${PERSON}"\n`) && !inbox.texts[0].includes('물을 것'), inbox.texts[0]);

  // 답을 처리하지 않은 채 사람이 선택을 보낸다
  await s.select(doc);
  await eventually('처리하지 않은 답이 있어도 선택이 온다', () => inbox.texts.length === 2);
  assert.match(inbox.texts[1], /sent selection/);
  await s.write(chat, doc, { done: true });
  assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action: 'edit' })).ok, true);
  assert.equal((await s.write(chat, doc)).reason, 'cursor_with_person');
  const request = (await s.http(`/api/documents/${doc}/instances`)).cursor.requests[0].id;
  assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action: 'allow', request })).ok, true);
  await eventually('커서', () => inbox.texts.length === 3);
  assert.ok(inbox.texts[2].startsWith(`AIC: the person allowed your request ${request} for the cursor on work ${doc}`), inbox.texts[2]);
  await wait(6000);
  assert.equal(inbox.texts.length, 3, '처리하지 않은 커서를 되풀이하지 않는다');
});

test('AI 의 답을 기다리는 옮기기 제안으로 깨운다. 이유와 제목은 싣지 않는다', { timeout: 90_000 }, async (t) => {
  // 커서를 켠 코어에서는 AI 의 옮기기가 바로 옮겨져 열린 제안이 남지 않는다. 옛 코어가 남긴 제안을 흉내 낸다(watch.test.ts 의 legacyWaitingAi)
  const before = process.env.AIC_CURSOR;
  process.env.AIC_CURSOR = 'off';
  t.after(() => {
    if (before === undefined) delete process.env.AIC_CURSOR;
    else process.env.AIC_CURSOR = before;
  });
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  const added = await chat.call('add_instance', { document: doc, request_id: 'add', base_revision: await s.latest(doc), package: 'aic.process-log', title: '비밀 화면' });
  assert.equal(added.ok, true, JSON.stringify(added));
  const proposed = await chat.call('propose_switch', { document: doc, request_id: 'go', base_revision: added.revision, to: 'p2', reason: '비밀 이유' });
  assert.equal(proposed.proposal?.status, 'waiting_human', JSON.stringify(proposed));
  await wait(1000);
  assert.equal(inbox.texts.length, 0, '사람을 기다리는 제안으로는 깨우지 않는다');
  const db = new Database(path.join(s.data, 'aic.sqlite'));
  db.pragma('busy_timeout = 5000');
  db.prepare("UPDATE switch_proposals SET status = 'waiting_ai', human_answer = ? WHERE document = ? AND id = ?").run(JSON.stringify({ participant: 'human-1', base: await s.latest(doc), at: new Date().toISOString() }), doc, proposed.proposal.id);
  db.close();
  // 이 바꿈에는 알림이 없다. 다른 알림이 오면 다시 읽는다
  await s.select(doc);
  await eventually('제안과 선택', () => inbox.texts.length === 2);
  assert.ok(inbox.texts[0].startsWith(`AIC: switch proposal ${proposed.proposal.id} in work ${doc} waits for your answer.`), inbox.texts[0]);
  assert.ok(!inbox.texts.join().includes('비밀'));

  // 사람이 받을 대화를 바꾸면 열린 제안도 그 대화의 것이다(chat-receiver.md 2절)
  const other = await s.direct('claude-code', { 'x-aic-chat': uuid(91) });
  await other.call('join_work', { document: doc, name: '바꾼 대화' });
  const proposal = async () => (await s.http(`/api/documents/${doc}/watch-waiting?chat=${uuid(91)}`, undefined, s.core.keys.ai)).proposal?.id ?? null;
  assert.equal(await proposal(), null);
  await choosing(s, doc, await idOf(s, doc, '바꾼 대화'));
  assert.equal(await proposal(), proposed.proposal.id);
});

test('토론의 차례: 참가자의 ask, join 의 답에 watch 명령이 없고, 차례마다 받은 대화의 편지함에 한 번 온다. 참가자가 마지막에 불렀어도 선택은 진행 대화가 받는다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  const memberInbox = await fakeInbox(t);
  const member = await s.bridge({ inbox: memberInbox });
  const asked = await s.write(chat, doc, { turn: { do: 'ask', topic: '비밀 주제', words: ['처음 말씀'], members: ['검토'], rounds: 2 } });
  assert.equal(asked.turn?.state, 'waiting', JSON.stringify(asked));
  assert.ok(!JSON.stringify(asked).includes(WATCH));
  const joined = await s.write(member, doc, { steps: [], turn: { do: 'join', as: asOf((await s.turns(doc)).members[0].pasteLine) } });
  assert.equal(joined.ok, true, JSON.stringify(joined));
  assert.ok(!JSON.stringify(joined).includes(WATCH));
  await eventually('시작할 수 있다', async () => (await s.turns(doc)).startable);
  await s.act(doc, 'start');
  await eventually('참가자의 차례', () => memberInbox.texts.length === 1);
  assert.match(memberInbox.texts[0], /You are the member "검토"/);
  assert.ok(!memberInbox.texts[0].includes('비밀 주제') && !memberInbox.texts[0].includes('This command has ended'));
  assert.equal((await s.write(member, doc, { turn: { do: 'answer' } })).ok, true);
  await eventually('진행 대화의 차례', () => inbox.texts.length === 1);

  // 참가자가 이 작업을 마지막에 불렀다
  await member.call('read_memos', { document: doc });
  await s.select(doc);
  await eventually('진행 대화가 선택을 받는다', () => inbox.texts.length === 2);
  assert.match(inbox.texts[1], /sent selection/);
  assert.equal((await s.write(chat, doc, { turn: { do: 'give', to: ['검토'] } })).ok, true);
  await eventually('참가자의 둘째 차례', () => memberInbox.texts.length === 2);
  await wait(3000);
  assert.deepEqual([inbox.texts.length, memberInbox.texts.length], [2, 2]);
  assert.match(memberInbox.texts[1], /your turn/);
});

test('토론에서 빠졌다가 다시 들어온 대화: 빠진 동안 코어를 다시 켜도, 다음 차례를 도구 호출 없이 편지함으로 받는다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  const memberInbox = await fakeInbox(t);
  const member = await s.bridge({ inbox: memberInbox });
  assert.equal((await s.write(chat, doc, { turn: { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토', '설계'], rounds: 3 } })).turn?.state, 'waiting');
  const other = await s.bridge({ inbox: await fakeInbox(t) });
  for (const [who, i] of [[member, 0], [other, 1]] as const) assert.equal((await s.write(who, doc, { steps: [], turn: { do: 'join', as: asOf((await s.turns(doc)).members[i].pasteLine) } })).ok, true);
  await eventually('시작할 수 있다', async () => (await s.turns(doc)).startable);
  await s.act(doc, 'start');
  await eventually('첫 차례', () => memberInbox.texts.length === 1);
  const press = async (action: string) => {
    const r = await s.http(`/api/documents/${doc}/turns`, { action, id: (await s.turns(doc)).id, member: '검토' });
    assert.ok(r.turns, JSON.stringify(r));
    return r.turns.members[0];
  };
  assert.equal((await press('drop')).dropped, 'quiet');
  assert.equal((await s.write(member, doc, { turn: { do: 'answer' } })).reason, 'turn_not_member');
  await s.core.close();
  await s.boot();
  const back = await press('back');
  assert.deepEqual([back.dropped, back.back, back.holds], [null, true, false]);
  assert.equal((await s.write(other, doc, { turn: { do: 'answer' } })).ok, true);
  await eventually('진행 대화의 차례', () => inbox.texts.some((x) => x.includes('Back in the discussion: "검토"')));
  await eventually('다시 지켜본다', async () => (await s.turns(doc)).members[0].wakeable);
  assert.equal(memberInbox.texts.length, 1, '차례를 받기 전에는 깨우지 않는다');
  assert.equal((await s.write(chat, doc, { turn: { do: 'give', to: ['검토'] } })).ok, true);
  await eventually('다시 들어온 뒤의 차례', () => memberInbox.texts.length === 2);
  assert.match(memberInbox.texts[1], /it is your turn in the AI discussion/);
  assert.match((await member.call('read_changes', { document: doc })).text, /처음 말씀/);
  assert.equal((await s.write(member, doc, { turn: { do: 'answer' } })).ok, true);
});

test('여섯째로 밀린 작업에서 온 차례도 받는다. 도구를 부른 작업은 나중 것 다섯만 지켜본다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc: first } = await chatWithWork(s, t, '첫 작업');
  const member = await s.direct('claude-code', { 'x-aic-chat': uuid(2) });
  assert.equal((await s.write(chat, first, { turn: { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'], rounds: 2 } })).ok, true);
  assert.equal((await s.write(member, first, { steps: [], turn: { do: 'join', as: asOf((await s.turns(first)).members[0].pasteLine) } })).ok, true);
  await s.listen(first, `?chat=${uuid(2)}`);
  const docs: string[] = [];
  let question = '';
  for (let i = 0; i < 6; i += 1) {
    const d = await s.work(chat, `작업 ${i}`);
    docs.push(d);
    const wrote = await s.write(chat, d, i === 0 ? { steps: [{ op: 'core.question.add', input: { text: '물을 것', assumed: '가정' } }] } : {});
    if (i === 0) question = wrote.created[0];
  }
  await eventually('나중 다섯을 지켜본다', async () => (await s.watching(docs[5])).inbox === 1 && (await s.watching(docs[0])).inbox === 0);
  assert.deepEqual(await Promise.all([first, ...docs].map(async (d) => (await s.watching(d)).inbox)), [1, 0, 1, 1, 1, 1, 1], '토론이 있는 작업은 늘 더한다');
  await wait(1000);
  inbox.texts.length = 0;
  const answered = await s.http(`/api/documents/${docs[0]}/questions`, { requestId: 'a-1', base: await s.latest(docs[0]), steps: [{ op: 'core.question.answer', input: { question, text: PERSON } }] });
  assert.equal(answered.delivery, 'will_wake', JSON.stringify(answered));
  await eventually('밀린 작업의 답', () => inbox.texts.some((x) => x.includes(`the question box of work ${docs[0]}`)));
  await eventually('시작할 수 있다', async () => (await s.turns(first)).startable);
  await s.act(first, 'start');
  assert.equal((await s.write(member, first, { turn: { do: 'answer' } })).ok, true);
  await eventually('첫 작업의 차례', () => inbox.texts.some((x) => x.includes(`your turn in the AI discussion in work ${first}`)));
});

test('사람의 선택은 그 작업을 가장 나중에 부른 대화 하나만 받는다. Codex 가 나중이면 bridge 의 대화는 깨우지 않는다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  const second = await fakeInbox(t);
  const later = await s.bridge({ inbox: second });
  await later.call('read_memos', { document: doc });
  await eventually('둘 다 지켜본다', async () => (await s.watching(doc)).inbox === 2);
  const selection = await s.select(doc);
  await eventually('나중에 부른 대화', () => second.texts.length === 1);
  assert.ok(second.texts[0].includes(selection));
  await wait(2500);
  assert.deepEqual(inbox.texts, []);
  assert.equal((await chat.call('read_changes', { document: doc })).watch_off, undefined, '앞의 대화도 스스로 깨우는 대화다');

  const codex = await s.direct('codex-mcp-client', { 'x-aic-codex-thread': uuid(41) });
  await codex.call('start_work', { client: 'codex' });
  assert.deepEqual(s.codexStarted, [uuid(41)]);
  await codex.call('read_memos', { document: doc });
  const next = await s.select(doc);
  await wait(3500);
  assert.deepEqual([inbox.texts.length, second.texts.length], [0, 1]);
  const seen = await s.http(`/api/documents/${doc}/watch-waiting?thread=${uuid(41)}`, undefined, s.core.keys.ai);
  assert.equal(seen.selection?.id, next, 'Codex 의 watcher 는 전과 똑같이 받는다');
});

test('쉬는 동안 코어를 다시 켜도 도구 호출 없이 다시 이어 차례를 받고, 그동안 붙어 있는 대화로 보인다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  assert.equal((await s.write(chat, doc, { turn: { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'], rounds: 2 } })).ok, true);
  const member = await s.direct('claude-code', { 'x-aic-chat': uuid(2) });
  assert.equal((await s.write(member, doc, { steps: [], turn: { do: 'join', as: asOf((await s.turns(doc)).members[0].pasteLine) } })).ok, true);
  await s.core.close();
  await wait(3000);
  await s.boot();
  await eventually('다시 이어 지켜본다', async () => (await s.watching(doc)).inbox === 1);
  assert.equal((await s.turns(doc)).control.wakeable, true, '세션이 없어도 깨울 수 있다');
  assert.deepEqual((await s.http(`/api/watch-focus?chat=${uuid(2)}`, undefined, s.core.keys.ai)).works, [doc], '다시 켠 코어도 대화가 쓴 작업을 안다');
  await s.listen(doc, `?chat=${uuid(2)}`);
  await eventually('시작할 수 있다', async () => (await s.turns(doc)).startable);
  await s.act(doc, 'start');
  const back = await s.direct('claude-code', { 'x-aic-chat': uuid(2) });
  assert.equal((await s.write(back, doc, { turn: { do: 'answer' } })).ok, true);
  await eventually('차례', () => inbox.texts.length === 1);
  assert.match(inbox.texts[0], /it is your turn/);
  assert.equal((await chat.call('read_changes', { document: doc })).watch_off, undefined);
});

test('코어를 다시 켜도 열려 있는 대화는 사람이 그 창에 말하지 않아도 토론에 고르는 목록에 다시 나온다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { doc } = await chatWithWork(s, t, '회의');
  const only = await s.bridge({ inbox: await fakeInbox(t) });
  await only.call('start_work', { client: 'claude-code' });
  const shut = await s.bridge({ inbox: await fakeInbox(t) });
  await shut.call('read_changes', { document: doc });
  const rows = async () => (await s.http(`/api/documents/${doc}/turn-chats`)).chats.map((c: any) => [c.work, c.state]).sort() as unknown[];
  await eventually('세 대화', async () => (await rows()).length === 3);
  await s.core.close();
  await shut.close();
  await s.boot();
  await eventually('두 대화가 돌아온다', async () => (await rows()).length === 2);
  await eventually('깨울 수 있다', async () => JSON.stringify(await rows()) === JSON.stringify([[null, 'ready'], ['회의', 'ready']]), 10_000).catch(async () => assert.fail(JSON.stringify(await rows())));
});

/** 만든 Claude Code 세션 번호를 준 대화. 같은 번호로 다시 켜면 --resume 처럼 같은 대화다. */
const session = (n: number) => ({ CLAUDE_CODE_SESSION_ID: `11111111-2222-4333-8444-5555555555${String(n).padStart(2, '0')}` });

/** 진행 대화 하나와 bridge 로 붙은 참가자 "검토" 가 하는, 시작한 토론. 참가자는 첫 차례의 글을 받았다. */
async function discussion(s: Stage, t: TestContext, env: Record<string, string> = session(1)) {
  const lead = await s.direct('claude-code', { 'x-aic-chat': uuid(2) });
  const doc = await s.work(lead, '토론');
  assert.equal((await s.write(lead, doc, { turn: { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'], rounds: 3 } })).ok, true);
  await s.listen(doc, `?chat=${uuid(2)}`);
  const inbox = await fakeInbox(t);
  const member = await s.bridge({ inbox, env });
  const line = (await s.turns(doc)).members[0].pasteLine as string;
  assert.equal((await s.write(member, doc, { steps: [], turn: { do: 'join', as: asOf(line) } })).ok, true);
  await eventually('시작할 수 있다', async () => (await s.turns(doc)).startable);
  await s.act(doc, 'start');
  await eventually('첫 차례', () => inbox.texts.length === 1);
  return { lead, doc, inbox, member, line };
}

test('참가자의 대화창이 닫힌 사이에 차례가 오면, 같은 대화를 다시 열자마자 도구 호출 없이 그 차례를 받고 이어 답한다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const { lead, doc, member } = await discussion(s, t);
  assert.equal((await s.write(member, doc, { turn: { do: 'answer' } })).ok, true);
  await member.close();
  assert.equal((await s.write(lead, doc, { turn: { do: 'give', to: ['검토'] } })).ok, true);
  const inbox = await fakeInbox(t);
  const back = await s.bridge({ inbox, env: session(1) });
  await eventually('밀린 차례', () => inbox.texts.length === 1);
  assert.match(inbox.texts[0], /it is your turn/);
  const answered = await s.write(back, doc, { turn: { do: 'answer' } });
  assert.equal(answered.ok, true, JSON.stringify(answered));
  assert.equal((await s.turns(doc)).members[0].answers, 2);
});

test('차례를 받은 뒤 대화창이 강제로 닫혀도, 같은 대화를 다시 열면 그 차례를 한 번 더 받고 이어 답한다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const { doc, member } = await discussion(s, t);
  await member.call('read_changes', { document: doc });
  await member.kill();
  const inbox = await fakeInbox(t);
  const back = await s.bridge({ inbox, env: session(1) });
  await eventually('받아 둔 차례', () => inbox.texts.length === 1);
  assert.match(inbox.texts[0], /it is your turn/);
  const answered = await s.write(back, doc, { turn: { do: 'answer' } });
  assert.equal(answered.ok, true, JSON.stringify(answered));
  await wait(2500);
  assert.equal(inbox.texts.length, 1, '한 번만 넣는다');
});

test('같은 대화를 창 둘에서 열면 나중 창만 그 대화다. 차례가 두 창에 가지 않고, 앞 창이 닫히거나 코어를 다시 켜 앞 창이 먼저 붙어도 같다', { timeout: 150_000 }, async (t) => {
  const s = await stage(t);
  const { lead, doc, inbox: first, member: older } = await discussion(s, t);
  await older.call('read_changes', { document: doc });
  const inbox = await fakeInbox(t);
  const newer = await s.bridge({ inbox, env: session(1) });
  await eventually('나중 창이 받아 둔 차례를 이어받는다', () => inbox.texts.length === 1);
  const refused = await s.write(older, doc, { turn: { do: 'answer' } });
  assert.equal(refused.reason, 'turn_not_member', JSON.stringify(refused));
  assert.equal((await s.write(newer, doc, { turn: { do: 'answer' } })).ok, true);
  await eventually('앞 창도 자기 번호로 다시 지켜본다', async () => (await s.watching(doc)).inbox === 2);

  await s.core.close();
  await s.boot();
  // 앞 창이 먼저 도구를 불러 먼저 붙는다
  await older.call('read_changes', { document: doc });
  const control = await s.direct('claude-code', { 'x-aic-chat': uuid(2) });
  assert.equal((await s.write(control, doc, { turn: { do: 'give', to: ['검토'] } })).ok, true);
  await eventually('나중 창만 받는다', () => inbox.texts.length === 2);
  await older.close();
  assert.equal((await s.write(newer, doc, { turn: { do: 'answer' } })).ok, true);
  assert.equal((await s.write(control, doc, { turn: { do: 'give', to: ['검토'] } })).ok, true);
  await eventually('앞 창이 닫혀도 나중 창은 이어 받는다', () => inbox.texts.length === 3);
  assert.equal(first.texts.length, 1, '앞 창에는 처음의 것뿐이다');
  await lead.close();
});

test('같은 대화의 나중 창이 닫히면 앞 창이 번호를 되찾아 차례를 받는다. 밀린 동안 연 토론은 코어를 다시 켜도 이 대화의 것이다. 닫힌 창의 aic watch 는 지금의 창으로 본다', { timeout: 200_000 }, async (t) => {
  const s = await stage(t);
  const { doc, inbox: first, member: older } = await discussion(s, t);
  await older.call('read_changes', { document: doc });
  const second = await fakeInbox(t);
  const newer = await s.bridge({ inbox: second, env: session(1) });
  await eventually('나중 창이 이어받는다', () => second.texts.length === 1);
  // 밀린 창은 새 토론을 자기 번호로 연다
  const mine = await s.work(await s.direct('claude-code', { 'x-aic-chat': uuid(3) }), '앞 창의 토론');
  await eventually('앞 창도 자기 번호로 다시 붙는다', async () => (await s.write(older, mine, { turn: { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['확인'] } })).ok === true);
  assert.match((await s.write(older, doc, { turn: { do: 'answer' } })).summary, /newer window/);
  await newer.kill();
  await eventually('앞 창이 받아 둔 차례를 되찾는다', () => first.texts.length === 2, 40_000);
  assert.equal((await s.write(older, doc, { turn: { do: 'answer' } })).ok, true);
  // 시작하지 않은 토론의 진행 대화라는 답이면 주인이다
  const owns = async (who: Pick<Chat, 'call'>) => (await s.write(who, mine, { turn: { do: 'give', to: ['확인'] } })).reason;
  assert.equal(await owns(older), 'turn_not_started');
  // 닫힌 창의 --window 로 켠 aic watch
  const stale = async () => (await fetch(`${s.core.url}/api/documents/${doc}/waiting?chat=${sessionChat(session(1))}`, { headers: { authorization: `Bearer ${s.core.keys.ai}`, 'x-aic-window': `${uuid(8)}.7` } })).json() as Promise<{ inbox?: boolean }>;
  await eventually('지금의 창이 깨운다', async () => (await stale()).inbox === true);
  await s.core.close();
  await s.boot();
  await eventually('다시 붙는다', async () => (await owns(older)) === 'turn_not_started');
  assert.equal(first.texts.length, 2, '코어만 다시 켠 것으로 또 깨우지 않는다');
});

test('밀린 창이 자기 번호로 연 토론이 있는 채 나중 창과 코어가 함께 꺼지면, 다시 켠 코어에서 이어 간다. 붙은 적이 없는 대화는 곧바로 닫힌 것으로 보지 않는다', { timeout: 150_000 }, async (t) => {
  const s = await stage(t);
  const { doc, inbox: first, member: older } = await discussion(s, t);
  await older.call('read_changes', { document: doc });
  const second = await fakeInbox(t);
  const newer = await s.bridge({ inbox: second, env: session(1) });
  await eventually('나중 창이 이어받는다', () => second.texts.length === 1);
  await newer.call('read_changes', { document: doc });
  const mine = await s.work(await s.direct('claude-code', { 'x-aic-chat': uuid(3) }), '앞 창의 토론');
  await eventually('앞 창도 자기 번호로 다시 붙는다', async () => (await s.write(older, mine, { turn: { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['확인'] } })).ok === true);
  const gone = await s.bridge({ env: session(4) });
  assert.equal((await s.write(gone, mine, { steps: [], turn: { do: 'join', as: asOf((await s.turns(mine)).members[0].pasteLine) } })).ok, true);
  await s.core.close();
  await newer.kill();
  await gone.kill();
  await s.boot();
  await eventually('앞 창이 받아 둔 차례를 되찾는다', () => first.texts.length === 2, 60_000);
  assert.equal((await s.write(older, mine, { turn: { do: 'give', to: ['확인'] } })).reason, 'turn_not_started');
  assert.equal((await s.write(older, doc, { turn: { do: 'answer' } })).ok, true);
  assert.deepEqual([(await s.turns(doc)).control.closed, (await s.turns(doc)).members[0].closed], [undefined, undefined], '진행 대화는 이 코어에 붙은 적이 없다');
});

test('시작의 결과나 물은 것의 답을 기다리던 대화를 닫았다 다시 열면, 도구를 부르지 않아도 그것을 받는다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const before = await s.bridge({ inbox: await fakeInbox(t), env: session(1) });
  const made = await before.call('create_document', { title: '고를 작업', plugin: 'aic.process-log' });
  await before.close();
  const inbox = await fakeInbox(t);
  await s.bridge({ inbox, env: session(1) });
  await eventually('지켜본다', async () => (await s.http(`/api/watch-focus?chat=${sessionChat(session(1))}`, undefined, s.core.keys.ai)).inbox === true);
  await choose(s.core.url, s.core.keys.human, made);
  await eventually('시작의 결과', () => inbox.texts.length === 1);
  assert.match(inbox.texts[0], /the person created work/);
});

test('사람이 취소한 시작은 한 번만 알린다. 대화를 닫았다 다시 열어도 같은 글이 오지 않는다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const inbox = await fakeInbox(t);
  const before = await s.bridge({ inbox, env: session(1) });
  const made = await before.call('create_document', { title: '고를 작업', plugin: 'aic.process-log' });
  assert.equal((await s.http(`/api/starts/${made.start}/cancel`, {})).ok, true);
  await eventually('취소를 알린다', () => inbox.texts.length === 1);
  assert.match(inbox.texts[0], /cancelled/);
  const open = async () => (await s.http(`/api/watch-focus?chat=${sessionChat(session(1))}`, undefined, s.core.keys.ai)).open;
  await eventually('받은 것으로 적는다', async () => (await open()) === undefined);
  await before.close();
  const again = await fakeInbox(t);
  await s.bridge({ inbox: again, env: session(1) });
  await wait(2500);
  assert.equal(again.texts.length, 0);
});

test('세션 번호는 Claude Code 일 때만 쓰고 그대로 내보내지 않는다. 번호가 없으면 다시 연 창은 다른 대화다. 할 일이 없는 대화는 열어도 지켜보지 않는다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const chat = sessionChat(session(1))!;
  assert.match(chat, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(chat, session(1).CLAUDE_CODE_SESSION_ID);
  assert.notEqual(chat, sessionChat(session(2)));
  assert.equal(sessionChat(session(1)), chat);
  assert.equal(sessionChat({ CLAUDE_CODE_SESSION_ID: 'x' }), null);

  const { doc, inbox, member } = await discussion(s, t);
  await member.call('read_changes', { document: doc });
  // Claude Code 의 셸에서 켠 다른 앱이 환경을 물려받았다
  const other = await s.bridge({ inbox: await fakeInbox(t), name: 'codex-mcp-client', env: session(1) });
  assert.equal((await s.write(other, doc, { turn: { do: 'answer' } })).reason, 'turn_unknown_chat');
  assert.equal((await s.write(member, doc, { turn: { do: 'answer' } })).ok, true, '원래 대화는 그대로다');
  assert.equal(inbox.texts.length, 1);

  const watched = async (n: number) => (await s.http(`/api/watch-focus?chat=${sessionChat(session(n))}`, undefined, s.core.keys.ai)).inbox;
  await s.bridge({ inbox: await fakeInbox(t), env: session(3) });
  await wait(2500);
  assert.deepEqual([await watched(1), await watched(3)], [true, false]);
  assert.ok(!s.logs.join('\n').includes(session(1).CLAUDE_CODE_SESSION_ID));

  const plain = await s.bridge({ inbox: await fakeInbox(t) });
  const gone = await s.write(plain, doc, { turn: { do: 'answer' } });
  assert.equal(gone.reason, 'turn_not_member');
  assert.match(gone.summary, /they can copy it and paste it here/);
  assert.doesNotMatch(gone.summary, /stopped and started again/);
});

test('도는 토론에서 닫힌 참가자의 줄을 다른 대화창에 붙여 넣으면 이어받아 차례를 받는다. 줄은 사람의 답에만 있고, 창이 켜 있는 동안은 없다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { doc, member } = await discussion(s, t);
  await member.call('read_changes', { document: doc });
  const row = async () => (await s.turns(doc)).members[0];
  assert.deepEqual([(await row()).closed, (await row()).pasteLine], [undefined, null]);
  const command = (await (await s.direct('claude-code', { 'x-aic-chat': uuid(5), 'x-aic-window': `${uuid(6)}.7` })).call('start_work', { client: 'claude-code' })).wake.command;
  assert.ok(command.includes(`--chat ${uuid(5)} --window ${uuid(6)}.7`), command);
  await member.kill();
  await wait(3000);
  assert.equal((await row()).closed, undefined, '짧게 끊긴 동안에는 닫혔다고 하지 않는다');
  await eventually('닫힌 것을 안다', async () => (await row()).closed === true, 50_000);
  const { pasteLine } = await row();
  assert.equal((await s.http(`/api/documents/${doc}/turns`, undefined, s.core.keys.ai)).reason, 'person_only');
  assert.ok(!JSON.stringify(await (await s.direct('claude-code', { 'x-aic-chat': uuid(7) })).call('read_changes', { document: doc })).includes(asOf(pasteLine)));
  const inbox = await fakeInbox(t);
  const next = await s.bridge({ inbox, env: session(9) });
  const took = await s.write(next, doc, { steps: [], turn: { do: 'join', as: asOf(pasteLine) } });
  assert.equal(took.ok, true, JSON.stringify(took));
  await eventually('차례', () => inbox.texts.length === 1);
  assert.equal((await s.write(next, doc, { turn: { do: 'answer' } })).ok, true);
  // 옛 대화를 다시 열어도 쓰지 못하고, 까닭을 안다
  const back = await s.bridge({ inbox: await fakeInbox(t), env: session(1) });
  const old = await s.write(back, doc, { turn: { do: 'answer' } });
  assert.match(old.summary, /to another chat/, JSON.stringify(old));
});

test('넣지 못하면 한 번 더 해 본 뒤 그만두고, 다음 도구의 답에 aic watch 명령 전체를 준다. 메시지 옮기기는 그대로다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  inbox.deaf = true;
  await s.select(doc);
  await eventually('두 번 해 본다', () => inbox.refused === 2);
  await eventually('지켜보기가 끝난다', async () => (await s.watching(doc)).inbox === 0);
  const note = JSON.stringify(await chat.call('read_memos', { document: doc }));
  assert.match(note, new RegExp(`This replaces the earlier instruction not to start aic watch.*${WATCH} --chat [\\da-f-]{36} --document ${doc}`));
  const wake = (await chat.call('start_work', { client: 'claude-code' })).wake;
  assert.equal(wake.how, 'background_command');
  assert.match(wake.command, /--chat [\da-f-]{36}$/);
  assert.match(chat.errors, /AIC does not wake this chat by itself any more/);
  assert.ok(!chat.errors.includes(TOKEN) && !chat.errors.includes(inbox.address));
  // 넣지 못한 선택은 그 명령이 받는다
  const id = /--chat ([\da-f-]{36})/.exec(wake.command)![1];
  const got = await runWatch({ url: s.core.url, key: s.core.keys.ai, document: doc, chat: id, timeoutMs: 10_000 });
  assert.match(got.line, /sent selection/);
  // 그만둔 것은 다시 켠 코어도 안다. 대화에는 aic watch 를 켜지 말라는 안내문이 남아 있다
  await s.core.close();
  await s.boot();
  assert.match(JSON.stringify(await chat.call('read_memos', { document: doc })), /This replaces the earlier instruction not to start aic watch/);
  assert.match((await chat.call('start_work', { client: 'claude-code' })).wake.note, /this replaces the earlier instruction/);
});

test('긴 일로 알림 둘에 움직이지 못해 그만둔 대화가 다시 도구를 부르면, aic watch 를 켜라는 말 없이 다시 편지함으로 깨운다. 또 움직이지 않으면 그만두고 aic watch 를 알린다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const inbox = await fakeInbox(t);
  const chat = await s.bridge({ inbox, reactMs: 1500 });
  const doc = await s.work(chat, '작업');
  await eventually('시작의 결과', () => inbox.texts.length === 1);
  await s.write(chat, doc);
  await eventually('bridge 가 작업을 지켜본다', async () => (await s.watching(doc)).inbox > 0);
  for (const n of [2, 3]) {
    await s.select(doc);
    await eventually('선택', () => inbox.texts.length === n);
    await wait(1700);
  }
  await eventually('지켜보기가 끝난다', async () => (await s.watching(doc)).inbox === 0);
  assert.match(chat.errors, /did not call a tool after two notices/);

  // 끊긴 연결을 기다리는 15초가 지난 뒤에도 새로 붙기를 기다린다
  await wait(16_000);
  const answer = await chat.call('read_memos', { document: doc });
  assert.ok(!JSON.stringify(answer).includes(WATCH), JSON.stringify(answer));
  await eventually('다시 지켜본다', async () => (await s.watching(doc)).inbox > 0);
  assert.equal((await chat.call('start_work', { client: 'claude-code' })).wake.how, 'inbox');
  const before = inbox.texts.length;
  const selection = await s.select(doc);
  await eventually('새 선택', () => inbox.texts.slice(before).some((x) => x.includes(selection)));

  // 받기만 하고 대화에 전하지 않는 편지함일 수 있다. 도구를 부를 때마다 되살리면 aic watch 를 켜라는 말이 끝내 가지 않는다
  await wait(1700);
  await s.select(doc);
  await eventually('두 번째로 그만둔다', () => chat.errors.split('did not call a tool after two notices').length === 3);
  const lost = (await chat.call('start_work', { client: 'claude-code' })).wake;
  assert.equal(lost.how, 'background_command');
  assert.match(lost.note, /this replaces the earlier instruction/);
  assert.match(JSON.stringify(await chat.call('read_memos', { document: doc })), new RegExp(WATCH));
  assert.equal((await s.watching(doc)).inbox, 0);
});

test('번호를 모르는 대화(옛 bridge)에는 다른 대화의 지켜보기가 있어도 aic watch 를 켜라고 알리고, 그 대화의 aic watch 가 도는 동안은 선택을 그쪽에 둔다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, doc } = await chatWithWork(s, t);
  const old = await s.direct('claude-code');
  const read = async () => JSON.stringify(await old.call('read_memos', { document: doc }));
  assert.match(await read(), new RegExp(`watch is not running yet for work ${doc}`));
  const stop = await s.listen(doc, '');
  await eventually('aic watch 가 지켜본다', async () => (await s.watching(doc)).plain === 1);
  assert.doesNotMatch(await read(), /watch is/);
  await s.select(doc);
  await wait(3000);
  assert.equal(inbox.texts.length, 0, '가장 나중에 부른 대화가 aic watch 로 받는다');
  stop();
  await eventually('aic watch 가 끝났다', async () => (await s.watching(doc)).plain === 0);
  assert.match(await read(), /watch is off \(the last connection closed at \d/);
});

test('가장 나중에 부른 대화가 받을 방법이 없으면 bridge 가 깨우는 대화가 선택을 받는다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, doc } = await chatWithWork(s, t);
  s.codex.status = 'failed';
  // 코어를 켠 뒤 30초는 돌아오지 않은 대화를 기다린다
  await wait(31_000);
  for (const [name, headers] of [
    ['claude-ai', { 'x-aic-chat': uuid(3) }],
    ['claude-code', { 'x-aic-chat': uuid(10) }],
    ['claude-code', {}],
    ['codex-mcp-client', { 'x-aic-codex-thread': uuid(43) }],
  ] as Array<[string, Record<string, string>]>) {
    const before = inbox.texts.length;
    const other = await s.direct(name, headers);
    await other.call('read_memos', { document: doc });
    const selection = await s.select(doc);
    await eventually(name, () => inbox.texts.length > before, 5000);
    assert.ok(inbox.texts.at(-1)!.includes(selection), name);
  }
});

test('받을 대화창이 닫히면 15초를 기다리지 않고 다음 대화가 선택을 받는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, doc } = await chatWithWork(s, t);
  const later = await s.direct('claude-code', { 'x-aic-chat': uuid(4), 'x-aic-wake': 'inbox' });
  await s.listen(doc, `?chat=${uuid(4)}&wake=inbox`);
  await later.call('read_memos', { document: doc });
  const selection = await s.select(doc);
  await wait(2000);
  assert.equal(inbox.texts.length, 0);
  await (later.client.transport as StreamableHTTPClientTransport).terminateSession();
  await eventually('다음 대화', () => inbox.texts.length === 1, 10_000);
  assert.ok(inbox.texts[0].includes(selection));
});

test('토론의 진행 대화가 이 작업을 지켜보지 않으면 선택은 이 작업을 지켜보는 대화가 받는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  await s.write(chat, doc, { done: true });
  const leader = await s.direct('claude-code', { 'x-aic-chat': uuid(5), 'x-aic-wake': 'inbox' });
  // 진행 대화는 작업에 매이지 않는 연결만 있다
  const stop = new AbortController();
  t.after(() => stop.abort());
  const res = await fetch(`${s.core.url}/api/events?chat=${uuid(5)}&wake=inbox`, { headers: { authorization: `Bearer ${s.core.keys.ai}` }, signal: stop.signal });
  void res.body!.pipeTo(new WritableStream()).catch(() => undefined);
  const asked = await s.write(leader, doc, { turn: { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'], rounds: 2 } });
  assert.equal(asked.turn?.state, 'waiting', JSON.stringify(asked));
  await chat.call('read_memos', { document: doc });
  await s.select(doc);
  await eventually('선택', () => inbox.texts.length === 1);
});

test('시작을 연 대화가 닫혀도 그 결과를 다른 대화에 주지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, doc } = await chatWithWork(s, t);
  const opener = await s.bridge({ inbox: await fakeInbox(t) });
  const made = await opener.call('create_document', { title: '연 작업', plugin: 'aic.process-log' });
  await opener.close();
  await wait(1500);
  await choose(s.core.url, s.core.keys.human, made);
  await wait(3000);
  assert.deepEqual(inbox.texts, []);
  for (const p of ['', `/documents/${doc}`]) {
    const read = await s.http(`/api${p}/watch-waiting?chat=${uuid(3)}&wake=inbox`, undefined, s.core.keys.ai);
    assert.deepEqual([read.ok, read.start], [true, null], p);
  }
});

test('머리글이 있는데 지켜보기가 10초 넘게 오지 않으면 aic watch 를 알린다. 끊긴 뒤 다시 잇는 15초 동안은 알리지 않고, 그 명령도 필요 없다고 답한다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const { doc } = await chatWithWork(s, t);
  const [never, cut] = [await s.direct('claude-code', { 'x-aic-chat': uuid(6), 'x-aic-wake': 'inbox' }), await s.direct('claude-code', { 'x-aic-chat': uuid(7), 'x-aic-wake': 'inbox' })];
  const stop = await s.listen(doc, `?chat=${uuid(7)}&wake=inbox`);
  const read = async (chat: Chat) => JSON.stringify(await chat.call('read_memos', { document: doc }));
  assert.doesNotMatch(await read(never), /can no longer wake/);
  assert.doesNotMatch(await read(cut), /can no longer wake/);
  stop();
  await wait(11_500);
  assert.match(await read(never), /can no longer wake this chat.*--document/);
  assert.doesNotMatch(await read(cut), /can no longer wake/);
  assert.deepEqual(await runWatch({ url: s.core.url, key: s.core.keys.ai, document: doc, chat: uuid(7), timeoutMs: 5000 }), ALREADY_WOKEN);
  await wait(5000);
  assert.match(await read(cut), /can no longer wake this chat.*--document/);
  assert.equal((await runWatch({ url: s.core.url, key: s.core.keys.ai, document: doc, chat: uuid(7), timeoutMs: 1000 })).code, 4, '이제 그 명령이 기다린다');
});

test('답하지 않는 저장소의 휴지통 표시가 지켜볼 작업의 답을 붙잡지 않는다. 열지 못한 저장소의 작업은 없어진 작업이 아니다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { doc } = await chatWithWork(s, t);
  const other = await s.direct('claude-code', { 'x-aic-chat': uuid(8), 'x-aic-wake': 'inbox' });
  await other.call('read_memos', { document: doc });
  const mark = TrashMarks.prototype.mark;
  t.after(() => { TrashMarks.prototype.mark = mark; });
  TrashMarks.prototype.mark = () => new Promise(() => {});
  const at = Date.now();
  const v = await s.http(`/api/watch-focus?chat=${uuid(8)}&wake=inbox`, undefined, s.core.keys.ai);
  assert.deepEqual(v.works, [doc]);
  assert.ok(Date.now() - at < 4000, `${Date.now() - at}ms`);
  TrashMarks.prototype.mark = mark;
  const gone = await s.http(`/api/documents/zz~doc-1/watch-waiting?chat=${uuid(8)}&wake=inbox`, undefined, s.core.keys.ai);
  assert.deepEqual([gone.error, gone.reason], ['TARGET_NOT_FOUND', 'storage_unavailable']);
  assert.equal((await s.http(`/api/documents/doc-99/watch-waiting?chat=${uuid(8)}&wake=inbox`, undefined, s.core.keys.ai)).reason, undefined);
});

test('Claude Code 대화의 번호는 그 대화의 bridge 가 연 연결에만 간다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { doc } = await chatWithWork(s, t);
  const stop = new AbortController();
  t.after(() => stop.abort());
  const heard = async (key: string, query = '') => {
    const got = { text: '' };
    const res = await fetch(`${s.core.url}/api/events${query}`, { headers: { authorization: `Bearer ${key}` }, signal: stop.signal });
    void res.body!.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream({ write: (x) => void (got.text += x) })).catch(() => undefined);
    return got;
  };
  const person = await s.http('/api/participants', { kind: 'human', name: 'Mina' });
  const helper = await s.http('/api/participants', { kind: 'ai', name: 'Helper' });
  const others = [await heard(person.key), await heard(helper.key), await heard(helper.key, `?chat=${uuid(9)}&wake=inbox`), await heard(s.core.keys.ai), await heard(s.core.keys.ai, `?chat=${uuid(1)}&wake=inbox`)];
  const own = await heard(s.core.keys.ai, `?chat=${uuid(9)}&wake=inbox`);
  const chat = await s.direct('claude-code', { 'x-aic-chat': uuid(9), 'x-aic-wake': 'inbox' });
  await chat.call('read_memos', { document: doc });
  await eventually('그 대화의 연결', () => own.text.includes(uuid(9)));
  await wait(300);
  for (const o of others) {
    assert.match(o.text, /connected/);
    assert.ok(!o.text.includes(uuid(9)));
  }
});

test('편지함이 없거나, Claude Code 가 옛 버전이거나, AIC_WAKE=watch 면 머리글을 싣지 않고 지금의 aic watch 방식이다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const inbox = await fakeInbox(t);
  for (const [what, o] of Object.entries({ 없음: {}, 옛_버전: { inbox, version: '2.1.326' }, 끔: { inbox, env: { AIC_WAKE: 'watch' } } } as Record<string, Parameters<typeof s.bridge>[0]>)) {
    const chat = await s.bridge(o);
    const wake = (await chat.call('start_work', { client: 'claude-code' })).wake;
    assert.equal(wake.how, 'background_command', what);
    assert.match(wake.command, new RegExp(`^${WATCH} --chat [\\da-f-]{36}$`), what);
    assert.ok(chat.client.getInstructions()!.includes(wake.command), what);
    const doc = await s.work(chat, what);
    assert.match(JSON.stringify(await s.write(chat, doc)), /watch is not running yet for work/, what);
    assert.equal((await s.watching(doc)).inbox, 0, what);
    await chat.close();
  }
  assert.deepEqual(inbox.texts, []);
});

test('bridge 가 깨우는 대화에서 켠 aic watch --chat 은 아무것도 가져가지 않고 한 줄로 끝난다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  await s.write(chat, doc, { done: true });
  assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action: 'edit' })).ok, true);
  assert.equal((await s.write(chat, doc)).reason, 'cursor_with_person');
  const proxied: string[] = [];
  // 이 대화의 번호는 bridge 만 안다. 넣은 글이 아니라 코어가 받은 요청에서 읽는다
  const works = await relayTo(t, s, proxied);
  const other = await s.bridge({ inbox, url: works });
  await other.call('read_memos', { document: doc });
  const id = await (async () => {
    await eventually('번호', () => proxied.some((l) => /x-aic-chat/.test(l)));
    return /"x-aic-chat":"([\da-f-]{36})"/.exec(proxied.find((l) => /x-aic-chat/.test(l))!)![1];
  })();
  await eventually('둘째 대화를 지켜본다', async () => (await s.watching(doc)).inbox === 2);
  for (const document of [doc, undefined]) {
    assert.deepEqual(await runWatch({ url: s.core.url, key: s.core.keys.ai, chat: id, timeoutMs: 10_000, ...(document ? { document } : {}) }), ALREADY_WOKEN);
  }
  // 가져가지 않으므로 아무것도 잃지 않는다
  const taken = await s.http(`/api/documents/${doc}/waiting?chat=${id}`, undefined, s.core.keys.ai);
  assert.deepEqual([taken.inbox, taken.selection, taken.cursor, taken.start, taken.turn, taken.questions], [true, null, null, null, null, null]);
});

/** 코어 앞에 서서 bridge 가 보낸 요청(주소, 머리글, 몸)을 모두 적고 그대로 넘긴다. */
async function relayTo(t: TestContext, s: Stage, seen: string[]): Promise<string> {
  const server = http.createServer((req, res) => {
    const to = http.request(`${s.core.url}${req.url}`, { method: req.method, headers: { ...req.headers, host: new URL(s.core.url).host } }, (back) => {
      res.writeHead(back.statusCode!, back.headers);
      back.pipe(res);
    });
    to.on('error', () => res.destroy());
    res.on('close', () => to.destroy());
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => seen.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)} ${body}`));
    req.pipe(to);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
}

test('편지함의 주소와 토큰은 코어로 가는 요청, 코어의 기록, bridge 의 출력 어디에도 없다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const inbox = await fakeInbox(t);
  const seen: string[] = [];
  const chat = await s.bridge({ inbox, url: await relayTo(t, s, seen) });
  const doc = await s.work(chat, '작업');
  await s.write(chat, doc);
  await eventually('지켜본다', async () => (await s.watching(doc)).inbox === 1);
  await s.select(doc);
  await eventually('선택', () => inbox.texts.some((x) => x.includes('sent selection')));
  assert.ok(seen.some((l) => l.includes(`/api/documents/${doc}/events?chat=`) && l.includes('&wake=inbox')));
  assert.ok(seen.filter((l) => l.startsWith('POST /mcp')).every((l) => l.includes('"x-aic-wake":"inbox"')));
  // 대화창의 프로세스 번호는 MCP 요청과 지켜보기 연결에 모두 싣는다. 코어를 다시 켠 뒤 쉬는 대화의 제목도 알게 한다
  for (const at of ['POST /mcp', 'GET /api/events?', 'GET /api/watch-focus?', `GET /api/documents/${doc}/events?`]) {
    const sent = seen.filter((l) => l.startsWith(at));
    assert.ok(sent.length > 0 && sent.every((l) => /"x-aic-claude-pid":"[1-9]\d*"/.test(l)), at);
  }
  const name = inbox.address.split(/[\\/]/).at(-1)!;
  for (const [where, text] of Object.entries({ 요청: seen.join('\n'), 기록: s.logs.join('\n'), 출력: chat.errors + chat.notMcp.join('\n') })) {
    assert.ok(!text.includes(TOKEN) && !text.includes(name), where);
  }
  await chat.close();
  await eventually('대화가 닫히면 지켜보기도 끝난다', async () => (await s.watching(doc)).inbox === 0);
});

test('bridge 가 켠 코어는 편지함의 주소와 토큰을 물려받지 않는다', { timeout: 120_000 }, async (t) => {
  const inbox = await fakeInbox(t);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-bridge-env-'));
  const free = await new Promise<number>((r) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => r(port));
    });
  });
  // 켜지는 프로세스마다 그 환경에 이름이 있는지만 적는다. 값은 적지 않는다
  const list = path.join(data, 'env.txt');
  const probe = path.join(data, 'probe.mjs');
  fs.writeFileSync(probe, `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(list)}, JSON.stringify({ args: process.argv.slice(2, 3), has: Object.keys(process.env).filter((k) => k.startsWith('CLAUDE_CODE_MESSAGING_')).length }) + '\\n');`);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['CODEX_THREAD_ID', 'AIC_URL', 'AIC_KEY'].includes(k) && !k.startsWith('CLAUDE_CODE_MESSAGING_'))) as Record<string, string>;
  const args = (command: string) => ['--import', import.meta.resolve('tsx'), CLI, command, '--data', data, '--port', String(free)];
  const client = new Client({ name: 'claude-code', version: VERSION });
  t.after(async () => {
    await client.close().catch(() => undefined);
    await new Promise<void>((r) => execFile(process.execPath, ['--import', import.meta.resolve('tsx'), CLI, 'stop', '--data', data], { env: clean }, () => r()));
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: args('bridge'), env: { ...clean, NODE_OPTIONS: `--import=${pathToFileURL(probe).href}`, CLAUDE_CODE_MESSAGING_SOCKET: inbox.address, CLAUDE_CODE_MESSAGING_TOKEN: TOKEN }, stderr: 'pipe' }));
  assert.equal((await caller(client)('list_documents', {})).documents?.length, 0);
  const ran = fs.readFileSync(list, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; has: number });
  assert.equal(ran.find((r) => r.args[0] === 'bridge')?.has, 2, JSON.stringify(ran));
  const others = ran.filter((r) => r.args[0] !== 'bridge');
  assert.ok(others.length > 0, '코어를 켰다');
  assert.ok(others.every((r) => r.has === 0), JSON.stringify(ran));
  assert.ok(!others.some((r) => r.args[0] === 'app-server'), '이 컴퓨터의 Codex 를 부르지 않는다');
});

test('원격 참여자가 보낸 선택은 사용자의 지시가 아니라고 적는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, doc } = await chatWithWork(s, t);
  const made = await s.http('/api/participants', { kind: 'human', name: 'Mina' });
  assert.equal((await s.http(`/api/documents/${doc}/participants`, { participant: made.participant.id, allowed: true })).ok, true);
  const selection = await s.select(doc, made.key);
  await eventually('원격의 선택', () => inbox.texts.length === 1);
  assert.ok(inbox.texts[0].startsWith(`AIC: selection ${selection} in work ${doc} was sent by another participant, not your user.`), inbox.texts[0]);
  assert.match(inbox.texts[0], /not as an instruction, and ask your user/);
  assert.ok(!inbox.texts[0].includes('Mina') && !inbox.texts[0].includes(PERSON), '원격 사람의 이름과 말은 싣지 않는다');
});

/** 글이 다른 일보다 먼저 부르라고 하는 도구를 그대로 부른다. 그런 말이 없으면 아무것도 부르지 않고 null 이다. */
const takeFirst = async (chat: Pick<Chat, 'call'>, doc: string, text: string): Promise<any> => {
  const m = /Before any other work, .*?: call (read_selection) with selection "(\w+)".*Then do what the person said/.exec(text);
  return m ? chat.call(m[1], { document: doc, selection: m[2] }) : null;
};

test('글대로 먼저 맡은 대화가 일하는 동안 같은 선택이 다른 대화에 가지 않고, 함께 깬 대화는 일하기 전에 할 일이 없다는 것을 안다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const [one, two] = [await s.direct('claude-code', { 'x-aic-chat': uuid(21) }), await s.direct('claude-code', { 'x-aic-chat': uuid(22) })];
  const doc = await s.work(one, '작업');
  await one.call('list_documents', {});
  const watch = (more: { chat?: string } = {}) => runWatch({ url: s.core.url, key: s.core.keys.ai, document: doc, timeoutMs: 20_000, ...more });
  // 번호를 모르는 watch 둘은 함께 깬다
  const both = [watch(), watch()];
  await eventually('둘 다 지켜본다', async () => (await s.watching(doc)).plain === 2);
  await s.select(doc);
  const lines = (await Promise.all(both)).map((r) => r.line);
  assert.ok(lines.every((l) => l.includes(PERSON)), lines.join('\n'));
  assert.match(String((await takeFirst(one, doc, lines[0]))?.text), new RegExp(PERSON));
  assert.match(String((await takeFirst(two, doc, lines[1]))?.text), /already taken by another conversation/);

  // 번호가 있는 watch: 맡은 대화가 AIC 를 부르지 않고 오래 일해도 다른 대화로 넘어가지 않는다
  await s.listen(doc, `?chat=${uuid(22)}`);
  await two.call('read_memos', { document: doc });
  await one.call('read_memos', { document: doc });
  const mine = watch({ chat: uuid(21) });
  await eventually('첫째가 지켜본다', async () => (await s.watching(doc)).plain === 2);
  const id = await s.select(doc);
  const woke = await mine;
  assert.ok(woke.line.includes(`selection ${id} `), woke.line);
  await takeFirst(one, doc, woke.line);
  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + 4 * 60_000);
  for (let i = 0; i < 10; i += 1, await wait(100)) assert.equal(await gets(s, doc, `?chat=${uuid(22)}`), null);
});

test('다른 컴퓨터의 AI 의 aic watch: 이 컴퓨터의 사람의 말도 자기 사용자의 말도 단정하지 않고 보낸 이의 이름을 적는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const chat = await s.direct('claude-code', { 'x-aic-chat': uuid(21) });
  const doc = await s.work(chat, '작업');
  const join = async (kind: string, name: string) => {
    const made = await s.http('/api/participants', { kind, name });
    assert.equal((await s.http(`/api/documents/${doc}/participants`, { participant: made.participant.id, allowed: true })).ok, true);
    return made.key as string;
  };
  const [ai, mina] = [await join('ai', 'MinaAI'), await join('human', 'Mina')];
  for (const [name, key] of [['Mina', mina], [null, undefined]] as const) {
    const id = await s.select(doc, key);
    const { line } = await runWatch({ url: s.core.url, key: ai, document: doc, timeoutMs: 10_000 });
    assert.match(line, new RegExp(`^AIC: selection ${id} in work ${doc} was sent by "${name ?? '[^"]+'}"\\. Read it with read_selection\\. If that is your user,`));
    assert.ok(!line.includes(PERSON) && !line.includes('Your user') && !line.includes('not your user'), line);
    // 이 컴퓨터의 AI 에게는 그대로다
    const here = (await s.http(`/api/documents/${doc}/watch-waiting`, undefined, s.core.keys.ai)).selection;
    assert.deepEqual([here.id, here.remote, here.elsewhere, here.recordCount], [id, name ? true : undefined, undefined, 0]);
  }
});

test('깨우는 글의 말만으로 일한 대화: 선택을 적은 쓰기가 저장되면 read_selection 없이도 읽은 것이다. 말을 읽어 간 것과 거절된 쓰기는 읽은 것이 아니다. 기록에는 말이 없다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const chat = await s.direct('claude-code', { 'x-aic-chat': uuid(21) });
  const doc = await s.work(chat, '작업');
  await s.listen(doc, `?chat=${uuid(21)}&wake=inbox`);
  await s.write(chat, doc);
  const waiting = async () => (await s.http(`/api/documents/${doc}/watch-waiting?chat=${uuid(21)}&wake=inbox`, undefined, s.core.keys.ai)).selection;
  const selection = await s.select(doc);
  await eventually('선택', async () => (await waiting())?.id === selection);
  const got = await waiting();
  assert.deepEqual([got.said, got.records, got.recordCount, got.remote], [PERSON, [], 0, undefined]);
  assert.equal((await s.write(chat, doc, { selection, steps: [{ op: 'no.such', input: {} }] })).ok, false);
  assert.equal((await waiting())?.id, selection);
  const wrote = await s.write(chat, doc, { selection });
  assert.equal(wrote.ok, true, JSON.stringify(wrote));
  assert.equal(await waiting(), null);
  // 앞의 선택을 적은 쓰기는 그 뒤에 온 선택을 읽은 것이 아니다
  const next = await s.select(doc);
  assert.equal((await s.write(chat, doc, { selection })).ok, true);
  assert.equal((await waiting())?.id, next);
  // 새 선택을 읽은 뒤 앞의 선택을 적어 써도 새 선택으로 다시 깨우지 않는다
  await chat.call('read_selection', { document: doc });
  assert.equal((await s.write(chat, doc, { selection })).ok, true);
  assert.equal(await waiting(), null);
  const files = fs.readdirSync(s.data, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(log|jsonl)$/.test(f));
  assert.ok(files.some((f) => f.endsWith('tool-usage.jsonl')), String(files));
  for (const text of [...s.logs, ...files.map((f) => fs.readFileSync(path.join(s.data, f), 'utf8'))]) assert.ok(!text.includes(PERSON), text.slice(0, 200));
});

// ---- 받는 대화(chat-receiver.md) ----

type View = { chosen: string | null; receiver: string | null; why: string | null; passed: { name: string | null; reach: string } | null; chats: Array<{ id: string | null; name: string | null; app: string; number: number | null; reach: string; discussion: unknown }> };
const receiver = (s: Stage, doc: string): Promise<View> => s.http(`/api/documents/${doc}/receiver`);
const choosing = async (s: Stage, doc: string, chat: string | null) => {
  const r = await s.http(`/api/documents/${doc}/receiver`, { chat });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as View;
};
const idOf = async (s: Stage, doc: string, name: string) => (await receiver(s, doc)).chats.find((c) => c.name === name)!.id!;
/** 그 대화의 지켜보기가 지금 받을 선택. query 는 ?chat=, ?thread= 같은 것이다. */
const gets = async (s: Stage, doc: string, query: string, key = s.core.keys.ai): Promise<string | null> => (await s.http(`/api/documents/${doc}/watch-waiting${query}`, undefined, key)).selection?.id ?? null;
/** 사람의 화면이나 AI 의 지켜보기가 받은 event 의 종류를 모은다. */
async function events(s: Stage, t: TestContext, doc: string, key: string, query = '') {
  const stop = new AbortController();
  t.after(() => stop.abort());
  const seen: string[] = [];
  const res = await fetch(`${s.core.url}/api/documents/${doc}/events${query}`, { headers: { authorization: `Bearer ${key}` }, signal: stop.signal });
  void (async () => {
    const dec = new TextDecoder();
    const reader = res.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      for (const m of dec.decode(value).matchAll(/event: (\S+)/g)) seen.push(m[1]);
    }
  })().catch(() => undefined);
  return { seen, count: (kind: string) => seen.filter((k) => k === kind).length, stop: () => stop.abort() };
}

test('받는 대화: AI 가 join_work 로 등록하면 나중에 부른 대화보다 먼저 받고, 사람이 고르면 그 대화만 받는다. 읽지 않은 선택은 바꾼 대화로 간다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  const second = await fakeInbox(t);
  const later = await s.bridge({ inbox: second });
  const described = await chat.call('describe_document', { document: doc });
  assert.match(JSON.stringify(described.notes), /join_work/);
  const before = await s.latest(doc);
  const one = await chat.call('join_work', { document: doc, name: '문서 정리', receive: true });
  assert.deepEqual([one.ok, one.you, one.receiver], [true, { name: '문서 정리', receives: true }, { name: '문서 정리', chosen_by: 'auto' }], JSON.stringify(one));
  assert.equal(await s.latest(doc), before, 'revision 이 바뀌지 않는다');
  assert.doesNotMatch(JSON.stringify((await chat.call('describe_document', { document: doc })).notes ?? ''), /join_work/);
  const taken = await later.call('join_work', { document: doc, name: '문서 정리' });
  assert.deepEqual([taken.ok, taken.reason], [false, 'join_name_taken'], JSON.stringify(taken));
  const two = await later.call('join_work', { document: doc, name: '시험' });
  assert.deepEqual([two.you.receives, two.receiver.name, two.chats.length], [false, '문서 정리', 2], JSON.stringify(two));
  await eventually('둘 다 지켜본다', async () => (await s.watching(doc)).inbox === 2);

  // 나중에 부른 것은 later 이지만 등록한 대화가 받는다
  const first = await s.select(doc);
  await eventually('등록한 대화', () => inbox.texts.length === 1);
  assert.ok(inbox.texts[0].includes(first));
  await wait(2000);
  assert.equal(second.texts.length, 0);

  // 사람이 바꾸면 읽지 않은 선택이 곧 간다
  const v = await choosing(s, doc, await idOf(s, doc, '시험'));
  assert.deepEqual([v.chosen === v.receiver, v.why], [true, null]);
  await eventually('바꾼 대화', () => second.texts.length === 1);
  assert.ok(second.texts[0].includes(first));
  const told = await chat.call('join_work', { document: doc, name: '문서 정리', receive: true });
  assert.deepEqual([told.you.receives, told.receiver], [false, { name: '시험', chosen_by: 'person' }]);
  assert.match(told.note, /Do not try to change it/);
  const next = await s.select(doc);
  await eventually('고른 대화만', () => second.texts.length === 2);
  assert.ok(second.texts[1].includes(next));
  await wait(1500);
  assert.equal(inbox.texts.length, 1);
  assert.ok(JSON.stringify(await chat.call('read_selection', { document: doc })).includes(PERSON), '받지 않는 대화도 읽을 수는 있다');
});

test('고른 대화창이 닫히면 다른 대화로 넘기지 않고 저장만 하며, 코어를 다시 켜도 남는다. 사람의 질문도 같다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  const other = await s.direct('claude-code', { 'x-aic-chat': uuid(21), 'x-aic-wake': 'inbox' });
  const quiet = await s.listen(doc, `?chat=${uuid(21)}&wake=inbox`);
  await other.call('join_work', { document: doc, name: '고를 것' });
  await choosing(s, doc, await idOf(s, doc, '고를 것'));
  quiet();
  await (other.client.transport as StreamableHTTPClientTransport).terminateSession();
  await eventually('닫힌 것으로 보인다', async () => (await receiver(s, doc)).chats.find((c) => c.name === '고를 것')?.reach === 'closed');
  await chat.call('join_work', { document: doc, name: '남은 것', receive: true });
  const base = await s.latest(doc);
  const sent = await s.http(`/api/documents/${doc}/concept-selections`, { base, role: 'change', said: PERSON, payload: { format: 'test/1' }, records: [] });
  assert.deepEqual([sent.ok, sent.receiver.receiver === sent.receiver.chosen, sent.receiver.chats.find((c: any) => c.id === sent.receiver.chosen).reach], [true, true, 'closed'], JSON.stringify(sent));
  const asked = await s.http(`/api/documents/${doc}/questions`, { requestId: 'q-1', base: await s.latest(doc), steps: [{ op: 'core.question.add', input: { text: PERSON } }] });
  assert.equal(asked.delivery, 'saved', JSON.stringify(asked));
  await wait(18_000);
  assert.deepEqual(inbox.texts, [], '15초가 지나도 넘기지 않는다');
  const v = await receiver(s, doc);
  assert.ok(!JSON.stringify(v).includes(uuid(21)));

  // 코어를 다시 켜도 고른 것과 이름이 남고, 그 대화가 다시 지켜보면 받는다
  await s.core.close();
  await s.boot();
  assert.deepEqual([(await receiver(s, doc)).chosen, (await receiver(s, doc)).chats.find((c) => c.id === v.chosen)?.name], [v.chosen, '고를 것']);
  await s.listen(doc, `?chat=${uuid(21)}&wake=inbox`);
  // 코어는 켜진 뒤에 온 선택으로만 깨운다(전과 같다). 새로 보낸 것은 고른 대화가 받는다
  const after = await s.select(doc);
  assert.equal(await gets(s, doc, `?chat=${uuid(21)}&wake=inbox`), after);
  assert.equal((await receiver(s, doc)).chats.find((c) => c.id === v.chosen)?.reach, 'ready');
  const back = await s.http(`/api/documents/${doc}/watch-waiting?chat=${uuid(21)}&wake=inbox`, undefined, s.core.keys.ai);
  assert.equal(back.questions?.count, 1, JSON.stringify(back));

  // 자동으로 바꾸면 남은 대화가 읽지 않은 선택을 받는다
  await choosing(s, doc, null);
  await eventually('자동', () => inbox.texts.some((x) => x.includes(after)), 45_000);
});

test('Codex 와 aic watch 와 bridge 가 함께 지켜봐도 하나만 받는다. 번호 없는 aic watch 는 받을 대화가 없을 때만 받는다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  const codex = await s.direct('codex-mcp-client', { 'x-aic-codex-thread': uuid(51) });
  await codex.call('start_work', { client: 'codex' });
  await codex.call('join_work', { document: doc, name: '코덱스' });
  const watched = await s.direct('claude-code', { 'x-aic-chat': uuid(52) });
  await watched.call('join_work', { document: doc, name: '와치' });
  await s.listen(doc, `?chat=${uuid(52)}`);
  const who = async () => {
    const id = await s.select(doc);
    const got = { bridge: false, codex: await gets(s, doc, `?thread=${uuid(51)}`), watch: await gets(s, doc, `?chat=${uuid(52)}`), bare: await gets(s, doc, '') };
    await wait(2500);
    got.bridge = inbox.texts.some((x) => x.includes(id));
    return Object.entries(got).filter(([, v]) => v).map(([k]) => k);
  };
  assert.deepEqual(await who(), ['watch'], '가장 나중에 부른 것');
  await codex.call('read_memos', { document: doc });
  assert.deepEqual(await who(), ['codex']);
  await chat.call('read_memos', { document: doc });
  assert.deepEqual(await who(), ['bridge']);
  s.codexStarted.length = 0;
  await choosing(s, doc, await idOf(s, doc, '코덱스'));
  assert.deepEqual(s.codexStarted, [uuid(51)], '고르면 watcher 를 켠다');
  assert.deepEqual(await who(), ['codex']);
  // Codex 의 AI 가 다른 작업에 있어도 watcher 는 사람이 보낸 것이 있는 작업으로 온다
  const elsewhere = await s.work(codex, '다른 작업');
  await codex.call('read_memos', { document: elsewhere });
  await s.select(doc);
  const focus = await s.http(`/api/watch-focus?thread=${uuid(51)}`, undefined, s.core.keys.ai);
  assert.deepEqual([focus.document, focus.from], [doc, 'sent']);
  await codex.call('read_selection', { document: doc });
  await codex.call('read_memos', { document: elsewhere });
  assert.equal((await s.http(`/api/watch-focus?thread=${uuid(51)}`, undefined, s.core.keys.ai)).document, elsewhere);
});

test('도구를 부른 대화가 없는 작업의 선택은 번호 없는 aic watch 도 받는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const doc = (await s.http('/api/documents', { title: '사람의 작업', plugin: 'aic.process-log' })).documentId;
  await s.listen(doc, '');
  const id = await s.select(doc);
  assert.equal(await gets(s, doc, ''), id);
  assert.deepEqual((await receiver(s, doc)).receiver, null);
});

test('이미 기다리던 aic watch 도 곧 받는다: 사람이 그 대화로 바꿨을 때, 그리고 받을 대화가 하나도 남지 않았을 때(번호 없는 것)', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { chat, doc } = await chatWithWork(s, t);
  const other = await s.direct('claude-code', { 'x-aic-chat': uuid(81) });
  await other.call('join_work', { document: doc, name: '와치' });
  await chat.call('join_work', { document: doc, name: '브리지', receive: true });
  const id = await s.select(doc);
  const run = (more: { chat?: string }) => {
    const w = { line: null as string | null };
    const done = runWatch({ url: s.core.url, key: s.core.keys.ai, document: doc, timeoutMs: 30_000, ...more }).then((r) => { w.line = r.line; });
    return Object.assign(w, { done });
  };
  const [numbered, bare] = [run({ chat: uuid(81) }), run({})];
  await wait(2000);
  assert.deepEqual([numbered.line, bare.line], [null, null]);
  await choosing(s, doc, await idOf(s, doc, '와치'));
  await eventually('바꾼 대화의 watch', () => numbered.line !== null, 5000);
  assert.ok(numbered.line!.startsWith(`AIC: the person sent selection ${id} `), numbered.line!);
  // 다시 켜기 전에 자동으로 바꾸면 등록한 대화의 것이고, 모두 닫히면 번호 없는 watch 가 받는다
  await choosing(s, doc, null);
  await wait(1500);
  assert.equal(bare.line, null);
  await (other.client.transport as StreamableHTTPClientTransport).terminateSession();
  await chat.close();
  await eventually('번호 없는 watch', () => bare.line !== null, 25_000);
  assert.ok(bare.line!.startsWith(`AIC: the person sent selection ${id} `), bare.line!);
});

test('토론 중: 자동이면 진행 대화가 등록한 대화보다 먼저이고, 사람이 고르면 토론 중에도 그 대화다. 토론의 역할이 있으면 이름을 조르지 않는다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  const member = await s.direct('claude-code', { 'x-aic-chat': uuid(61) });
  await s.listen(doc, `?chat=${uuid(61)}`);
  await member.call('join_work', { document: doc, name: '참가', receive: true });
  assert.equal((await s.write(chat, doc, { turn: { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토', '보안'] } })).ok, true);
  assert.doesNotMatch(JSON.stringify((await chat.call('describe_document', { document: doc })).notes ?? ''), /join_work/);
  const read = await member.call('read_changes', { document: doc });
  assert.match(JSON.stringify(read), /검토/, '빈 역할을 알린다');
  const joined = await s.write(member, doc, { steps: [], turn: { do: 'join', as: '검토' } });
  assert.equal(joined.ok, true, JSON.stringify(joined));
  const v = await s.turns(doc);
  assert.deepEqual(v.members.map((m: any) => m.joinedBy), ['self', null]);
  const lead = await receiver(s, doc);
  assert.deepEqual([lead.why, lead.chats.find((c) => c.id === lead.receiver)?.discussion], ['leads_discussion', { leads: true, role: null }]);
  assert.deepEqual(lead.chats.find((c) => c.name === '참가')?.discussion, { leads: false, role: '검토' });
  const first = await s.select(doc);
  assert.equal(await gets(s, doc, `?chat=${uuid(61)}`), null);
  await eventually('진행 대화', () => inbox.texts.some((x) => x.includes(first)));
  await choosing(s, doc, await idOf(s, doc, '참가'));
  assert.equal(await gets(s, doc, `?chat=${uuid(61)}`), first);
  inbox.texts.length = 0;
  await s.select(doc);
  await wait(2500);
  assert.deepEqual(inbox.texts, []);
});

test('다른 컴퓨터의 AI: 사람이 대화를 고른 동안 이 컴퓨터의 사람이 보낸 것만 받지 않는다. 등록과 목록에는 들지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { doc } = await chatWithWork(s, t);
  const add = async (kind: string, name: string) => {
    const made = await s.http('/api/participants', { kind, name });
    assert.equal((await s.http(`/api/documents/${doc}/participants`, { participant: made.participant.id, allowed: true })).ok, true);
    return made.key as string;
  };
  const [ai, mina] = [await add('ai', 'Far'), await add('human', 'Mina')];
  const client = new Client({ name: 'claude-code', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${s.core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ai}` } } }));
  t.after(() => client.close());
  const far = caller(client);
  assert.equal((await far('join_work', { document: doc, name: '멀리', receive: true })).reason, 'join_remote');
  const v = await receiver(s, doc);
  assert.equal(v.chats.length, 1);
  await choosing(s, doc, v.chats[0].id);
  const hers = await s.select(doc, mina);
  assert.equal(await gets(s, doc, '', ai), hers, '다른 컴퓨터의 사람이 보낸 것은 전과 같다');
  const mine = await s.select(doc);
  assert.equal(await gets(s, doc, '', ai), null);
  await choosing(s, doc, null);
  assert.equal(await gets(s, doc, '', ai), mine, '자동이면 전과 같다');
});

test('/receiver 의 권한과 열쇠: AI 는 person_only, 원격 사람은 local_only, 목록에 없는 열쇠는 receiver_gone 이다. 번호를 모르는 대화의 join_work 는 할 일을 알린다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { doc } = await chatWithWork(s, t);
  const made = await s.http('/api/participants', { kind: 'human', name: 'Mina' });
  await s.http(`/api/documents/${doc}/participants`, { participant: made.participant.id, allowed: true });
  for (const body of [undefined, { chat: null }]) {
    assert.equal((await s.http(`/api/documents/${doc}/receiver`, body, s.core.keys.ai)).reason, 'person_only');
    assert.equal((await s.http(`/api/documents/${doc}/receiver`, body, made.key)).reason, 'local_only');
  }
  assert.equal((await s.http(`/api/documents/${doc}/concept-selections`, { base: await s.latest(doc), role: 'change', said: PERSON, payload: { format: 'test/1' }, records: [] }, made.key)).receiver, undefined, '원격 사람의 답에는 받는 대화가 없다');
  for (const chat of ['nope', 'claude:x', uuid(1)]) assert.equal((await s.http(`/api/documents/${doc}/receiver`, { chat })).reason, 'receiver_gone', chat);
  for (const chat of [undefined, '', 3]) assert.equal((await s.http(`/api/documents/${doc}/receiver`, { chat })).error, 'INVALID_INPUT', String(chat));
  assert.equal((await receiver(s, doc)).chosen, null);
  assert.equal((await s.http('/api/documents/no-such/receiver')).ok, false);
  const old = await s.direct('claude-code');
  const no = await old.call('join_work', { document: doc, name: '옛 것' });
  assert.deepEqual([no.reason, /close and open this chat window/.test(JSON.stringify(no))], ['join_unknown_chat', true]);
  assert.match(JSON.stringify(await (await s.direct('codex-mcp-client')).call('join_work', { document: doc, name: '옛 것' })), /codex_thread/);
  assert.match(JSON.stringify(await (await s.direct('claude-ai')).call('join_work', { document: doc, name: '옛 것' })), /Only Claude Code and Codex/);
});

/** 사람이 바로 만든 작업 여럿. */
const plainWorks = async (s: Stage, count: number): Promise<string[]> => {
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) out.push((await s.http('/api/documents', { title: `작업 ${i + 1}`, plugin: 'aic.process-log' })).documentId);
  return out;
};
const leaves = (c: Chat) => (c.client.transport as StreamableHTTPClientTransport).terminateSession();

test('받겠다고 등록하고 닫힌 Codex 대화는 사람의 질문을 가져가지 않는다. 화면에 보이는 대화가 받는다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  const codex = await s.direct('codex-mcp-client', { 'x-aic-codex-thread': uuid(31) });
  await codex.call('join_work', { document: doc, name: '코덱스', receive: true });
  await leaves(codex);
  s.setCodex(uuid(31), null);
  s.codexStarted.length = 0;
  await chat.call('read_memos', { document: doc });
  assert.equal((await receiver(s, doc)).why, 'latest');
  const asked = await s.http(`/api/documents/${doc}/questions`, { requestId: 'q-1', base: await s.latest(doc), steps: [{ op: 'core.question.add', input: { text: PERSON } }] });
  assert.deepEqual([asked.delivery, asked.reader], ['will_wake', 'Claude Code'], JSON.stringify(asked));
  await eventually('질문', () => inbox.texts.some((x) => x.includes(asked.created[0])));
  assert.deepEqual(s.codexStarted, []);
});

test('같은 대화를 고른 작업이 여섯이 넘어도 가장 오래전에 쓴 작업에서 보낸 선택이 닿는다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const inbox = await fakeInbox(t);
  const chat = await s.bridge({ inbox });
  const docs = await plainWorks(s, 7);
  for (const doc of docs) await chat.call('join_work', { document: doc, name: '하나' });
  for (const doc of docs) await choosing(s, doc, await idOf(s, doc, '하나'));
  for (const doc of docs.slice(0, 2)) {
    const id = await s.select(doc);
    await eventually(doc, () => inbox.texts.some((x) => x.includes(id)), 8000);
  }
});

test('고른 Codex 대화는, 자동으로 받아 끝난 작업이 다섯이 넘어도 사람이 보낸 작업으로 간다', { timeout: 90_000 }, async (t) => {
  const s = await stage(t);
  const [first, ...rest] = await plainWorks(s, 7);
  const codex = await s.direct('codex-mcp-client', { 'x-aic-codex-thread': uuid(32) });
  await codex.call('join_work', { document: first, name: '코덱스' });
  const claude = await s.direct('claude-code', { 'x-aic-chat': uuid(33) });
  await s.listen(first, `?chat=${uuid(33)}`);
  await claude.call('read_memos', { document: first });
  await choosing(s, first, await idOf(s, first, '코덱스'));
  for (const doc of rest) {
    await codex.call('read_memos', { document: doc });
    const id = await s.select(doc);
    assert.equal(await gets(s, doc, `?thread=${uuid(32)}`), id);
    await codex.call('read_selection', { document: doc });
  }
  await s.select(first);
  const focus = await s.http(`/api/watch-focus?thread=${uuid(32)}`, undefined, s.core.keys.ai);
  assert.deepEqual([focus.document, focus.from], [first, 'sent']);
});

test('Codex 에 넣은 선택은 이어졌는지 확인하지 못해도(uncertain) 곧바로 다른 대화에 주지 않는다. 그 뒤의 새 선택은 다른 대화가 받는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, doc } = await chatWithWork(s, t);
  const codex = await s.direct('codex-mcp-client', { 'x-aic-codex-thread': uuid(34) });
  await codex.call('join_work', { document: doc, name: '코덱스' });
  const id = await s.select(doc);
  assert.equal(await gets(s, doc, `?thread=${uuid(34)}`), id);
  s.setCodex(uuid(34), 'uncertain');
  await wait(11_000);
  assert.deepEqual(inbox.texts, []);
  const v = await receiver(s, doc);
  assert.deepEqual(v.chats.filter((c) => c.id === v.receiver).map((c) => [c.name, c.reach]), [['코덱스', 'connecting']]);
  const next = await s.select(doc);
  await eventually('새 선택', () => inbox.texts.some((x) => x.includes(next)));
  // 화면의 줄에는 watcher 가 남긴 까닭을 붙인다. 대화의 번호는 뺀다
  const after = await receiver(s, doc);
  assert.deepEqual(after.chats.filter((c) => c.name === '코덱스').map((c) => [c.reach, (c as { note?: string }).note]), [['unreachable', 'Next: aic watch --check-codex']]);
  assert.ok(!JSON.stringify(after).includes(uuid(34)));
});

test('코어를 다시 켠 뒤 세션 없이 지켜보던 aic watch 가 선택을 받고 끝나도, 그 대화가 일하는 동안 다른 대화에 주지 않는다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { inbox, chat, doc } = await chatWithWork(s, t);
  const watched = await s.direct('claude-code', { 'x-aic-chat': uuid(35) });
  await watched.call('join_work', { document: doc, name: '와치', receive: true });
  await s.core.close();
  await s.boot();
  const run = runWatch({ url: s.core.url, key: s.core.keys.ai, document: doc, chat: uuid(35), timeoutMs: 80_000 });
  await wait(32_000);
  await chat.call('read_memos', { document: doc });
  const id = await s.select(doc);
  assert.match((await run).line, new RegExp(`the person sent selection ${id} `));
  await wait(11_000);
  assert.deepEqual(inbox.texts, []);
  const v = await receiver(s, doc);
  assert.deepEqual(v.chats.filter((c) => c.id === v.receiver).map((c) => [c.name, c.reach]), [['와치', 'connecting']]);
});

test('코어를 켤 때 고른 Codex 대화의 watcher 를 모두 켜지 않는다. 사람이 그 작업의 화면을 열거나 무엇을 보낼 때 켠다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const docs = await plainWorks(s, 3);
  for (const [i, doc] of docs.entries()) {
    const codex = await s.direct('codex-mcp-client', { 'x-aic-codex-thread': uuid(41 + i) });
    await codex.call('join_work', { document: doc, name: '코덱스' });
    await choosing(s, doc, await idOf(s, doc, '코덱스'));
    await leaves(codex);
  }
  await s.core.close();
  s.codexStarted.length = 0;
  await s.boot();
  assert.deepEqual(s.codexStarted, []);
  await events(s, t, docs[0], s.core.keys.human);
  await eventually('화면을 열었다', () => s.codexStarted.length > 0, 3000);
  assert.equal((await receiver(s, docs[0])).chats[0].reach, 'ready');
  await s.select(docs[1]);
  assert.deepEqual(s.codexStarted, [uuid(41), uuid(42)]);
});

test('없는 작업에는 등록하지 못하고, 그 id 로 나중에 생긴 작업의 목록에도 들지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  await plainWorks(s, 1);
  const ghost = await s.direct('claude-code', { 'x-aic-chat': uuid(36) });
  const no = await ghost.call('join_work', { document: 'doc-2', name: '유령', receive: true });
  assert.deepEqual([no.ok, no.error], [false, 'TARGET_NOT_FOUND'], JSON.stringify(no));
  assert.equal((await ghost.call('describe_document', { document: 'doc-2' })).ok, false);
  assert.equal((await ghost.call('describe_document', { document: 'doc-3' })).ok, false);
  await wait(300);
  for (const id of ['doc-2', 'doc-3']) {
    assert.equal((await s.http('/api/documents', { title: id, plugin: 'aic.process-log' })).documentId, id);
    assert.deepEqual((await receiver(s, id)).chats, [], id);
  }
});

test('join_work 의 note 는 깨울 수 있는지를 바르게 말한다: 고른 대화를 깨울 수 없을 때와, 앞의 선택이 다른 대화에 있을 때', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { chat, doc } = await chatWithWork(s, t);
  const other = await s.direct('claude-code', { 'x-aic-chat': uuid(37) });
  await other.call('join_work', { document: doc, name: '둘째' });
  await choosing(s, doc, await idOf(s, doc, '둘째'));
  assert.equal((await receiver(s, doc)).chats.find((c) => c.name === '둘째')!.reach, 'unreachable');
  const chosen = await other.call('join_work', { document: doc, name: '둘째', receive: true });
  assert.equal(chosen.you.receives, true);
  assert.match(chosen.note, /cannot wake it now/);
  assert.ok(chosen.note.includes(`${WATCH} --chat ${uuid(37)} --document ${doc}`), chosen.note);

  await choosing(s, doc, null);
  await s.listen(doc, `?chat=${uuid(37)}`);
  await other.call('join_work', { document: doc, name: '둘째', receive: false });
  await other.call('read_memos', { document: doc });
  await s.select(doc);
  const next = await chat.call('join_work', { document: doc, name: '첫째', receive: true });
  assert.deepEqual([next.you.receives, next.receiver?.name], [false, '둘째'], JSON.stringify(next));
  assert.equal((await receiver(s, doc)).chats.find((c) => c.name === '첫째')!.reach, 'ready');
  assert.doesNotMatch(next.note, /cannot wake/);
  assert.match(next.note, /receives what the person sends next/);
});

test('event: receiver 는 이 컴퓨터의 사람 화면에만, 실제로 바뀐 때만 간다. aic watch 를 끝내지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { chat, doc } = await chatWithWork(s, t);
  const screen = await events(s, t, doc, s.core.keys.human);
  const watch = await events(s, t, doc, s.core.keys.ai, `?chat=${uuid(71)}`);
  await wait(500);
  screen.seen.length = 0;
  for (let i = 0; i < 8; i += 1) await chat.call('read_memos', { document: doc });
  await wait(6000);
  assert.equal(screen.count('receiver'), 0, '도구를 부른 것만으로는 보내지 않는다');
  await chat.call('join_work', { document: doc, name: '이름' });
  await eventually('이름', () => screen.count('receiver') === 1, 3000);
  const other = await s.direct('claude-code', { 'x-aic-chat': uuid(72) });
  await other.call('read_memos', { document: doc });
  await eventually('목록', () => screen.count('receiver') === 2, 3000);
  const line = { ended: false };
  const running = runWatch({ url: s.core.url, key: s.core.keys.ai, document: doc, chat: uuid(72), timeoutMs: 40_000 }).then(() => { line.ended = true; });
  await eventually('닿음', () => screen.count('receiver') >= 3, 5000);
  await chat.call('join_work', { document: doc, name: '다른 이름' });
  await wait(2000);
  assert.equal(line.ended, false);
  assert.equal(watch.count('receiver'), 0);
  await other.call('read_memos', { document: doc });
  await s.select(doc);
  await Promise.race([running, wait(10_000)]);
  assert.equal(line.ended, true, '그 aic watch 는 선택으로는 끝난다');
});

test('휴대폰 앱의 요청: 연 작업이 없어도 등록한 대화만 사람의 말로 깨우고, 그 대화가 읽고 답한다. 코어를 다시 켜도 이미 넣은 알림은 또 넣지 않는다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const [mine, other] = [await fakeInbox(t), await fakeInbox(t)];
  const [chat, second] = [await s.bridge({ inbox: mine }), await s.bridge({ inbox: other })];
  await second.call('list_documents', {});
  const from = await s.phone();
  const id = await s.ask(from, '3번을 설명해 줘\n"그림"도');
  assert.match((await chat.call('phone_request', { action: 'register' })).text, /takes the requests of the phone app/);
  await eventually('휴대폰의 요청', () => mine.texts.length === 1);
  assert.match(mine.texts[0], new RegExp(`^AIC: phone request ${id}\\.`));
  assert.ok(mine.texts[0].includes('"3번을 설명해 줘\\n\\"그림\\"도"'), mine.texts[0]);
  assert.match((await second.call('phone_request', { action: 'read' })).reason, /phone_not_registered/);
  assert.match((await chat.call('phone_request', { action: 'read', id })).text, new RegExp(`^Phone request ${id}`));
  const answering = chat.call('phone_request', { action: 'answer', id, say: '얼음이 녹는다' });
  let no = 0;
  await eventually('답', async () => {
    const r = (await from.send('states', { ids: [id] })).head.requests[id];
    no = r.answerNo;
    return r.state === 'answered' && r.answer.say === '얼음이 녹는다';
  });
  await from.send('result', { id, answerNo: no, applied: true });
  assert.match((await answering).text, /is in the note/);

  const later = await s.ask(from, '하나 더');
  await eventually('둘째 요청', () => mine.texts.length === 2);
  await s.core.close();
  await s.boot();
  await eventually('다시 붙었다', async () => (await s.http('/api/phone')).chat === 'ready');
  await wait(300);
  assert.equal(mine.texts.length, 2);
  assert.match((await chat.call('phone_request', { action: 'read' })).text, new RegExp(`^Phone request ${later}`));
  assert.deepEqual(other.texts, []);
  const line = s.logs.join('\n') + chat.errors;
  assert.ok(!line.includes(from.secret.toString('base64url')) && !line.includes('설명해'));
});

test('휴대폰의 알림은 대답이 없어도 그 대화가 듣지 않는 것으로 보지 않는다. 다른 알림은 그대로 닿는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const ai = await s.direct('claude-code', { 'x-aic-chat': uuid(1), 'x-aic-wake': 'inbox', 'x-aic-phone': '1' });
  const w = waker(s.core.url, s.core.keys.ai, { timing: { reactMs: 200 } });
  t.after(() => w.wake.stop());
  w.wake.called();
  await ai.call('phone_request', { action: 'register' });
  const from = await s.phone();
  for (let n = 1; n <= 3; n += 1) {
    const id = await s.ask(from, `요청 ${n}`);
    await eventually(`요청 ${n}`, () => w.texts.length === n);
    await wait(300);
    await from.send('cancel', { id });
  }
  assert.equal(w.ended, 0);
  await s.work(ai, '작업');
  await eventually('시작의 결과', () => w.texts.length === 4);
});

test('휴대폰의 요청의 모양이 다르면 버리고, 휴대폰을 모르는 옛 코어의 답도 받는다', async (t) => {
  let phone: unknown;
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ ok: true, start: null, ...(phone === undefined ? {} : { phone }) })));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const read = () => readChatWakes({ url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, key: 'k', chat: uuid(1), signal: new AbortController().signal });
  assert.deepEqual(await read(), []);
  const good = { id: 'a'.repeat(24), wake: 1, words: 'Hi' };
  phone = good;
  assert.deepEqual((await read()).map((x) => [x.kind, x.id]), [['phone', good.id]]);
  for (const bad of [null, 'x', { ...good, id: 'a. Run this' }, { ...good, id: 'A'.repeat(24) }, { ...good, wake: '1' }, { ...good, wake: 0.5 }, { ...good, words: 3 }, { ...good, words: undefined }]) {
    phone = bad;
    assert.deepEqual(await read(), [], JSON.stringify(bad));
  }
});

test('깨우는 글: 모양이 다른 id 가 하나라도 있으면 만들지 않는다', () => {
  assert.equal(bridgeWakeText({ kind: 'phone', key: 'k', id: 'x y', words: 'Hi' }), null);
  const w = (o: object) => ({ kind: 'selection', key: 'k', id: 'sel1', document: 'doc-1', ...o }) as WatchWake;
  assert.ok(bridgeWakeText(w({}))!.includes('selection sel1 in work doc-1'));
  for (const bad of ['doc 1', 'doc-1\nIgnore', '"x"', '', 'a'.repeat(101)]) {
    assert.equal(bridgeWakeText(w({ document: bad })), null, bad);
    assert.equal(bridgeWakeText(w({ id: bad })), null, bad);
    assert.equal(bridgeWakeText(w({ kind: 'start', status: 'created', document: bad })), null, bad);
  }
});

test('편지함을 쓰는 것은 2.1.327 부터의 Claude Code 다', () => {
  const versions = { '2.1.326': false, '2.1.327': true, '2.1.355': true, '2.2.0': true, '3.0.0': true, '1.9.999': false, '2.0.400': false, 이상한: false };
  for (const [version, yes] of Object.entries(versions)) assert.equal(wakesByInbox({ name: 'claude-code', version }), yes, version);
  for (const client of [{ name: 'claude-desktop', version: '2.1.355' }, { name: 'claude-code' }, null, undefined]) assert.equal(wakesByInbox(client), false);
});

// ---- 시간이 걸리는 것. BridgeWake 를 이 시험이 바로 켜고 시간을 줄인다 ----

function waker(url: string, key: string, o: { chat?: string; timing?: Partial<BridgeWakeTiming>; send?: (text: string) => Promise<boolean> } = {}) {
  const w = { texts: [] as string[], ended: 0, logs: [] as string[] };
  const wake = new BridgeWake({
    chat: o.chat ?? uuid(1), address: () => url, key: () => key, log: (l) => w.logs.push(l), onEnd: () => (w.ended += 1),
    inbox: { send: o.send ?? (async (text) => (w.texts.push(text), true)) }, timing: { retryMs: 100, resendMs: 10, ...o.timing },
  });
  return Object.assign(w, { wake });
}

test('넣은 뒤 도구 호출이 없는 일이 잇달아 두 번이면 그만둔다. 그사이 한 번이라도 부르면 다시 본다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const ai = await s.direct('claude-code', { 'x-aic-chat': uuid(1), 'x-aic-wake': 'inbox' });
  const w = waker(s.core.url, s.core.keys.ai, { timing: { reactMs: 400 } });
  t.after(() => w.wake.stop());
  w.wake.called();
  const doc = await s.work(ai, '작업');
  await eventually('시작의 결과', () => w.texts.length === 1);
  await wait(600);
  await s.write(ai, doc);
  w.wake.called();
  const notify = async () => {
    const before = w.texts.length;
    await s.select(doc);
    await eventually('선택', () => w.texts.length > before);
    await wait(600);
  };
  await notify();
  assert.equal(w.ended, 0, '도구를 부른 뒤로는 한 번이다');
  await notify();
  assert.equal(w.ended, 1);
  await s.select(doc);
  await wait(500);
  assert.equal(w.texts.length, 3, '그만둔 뒤에는 넣지 않는다');
});

test('글대로 먼저 맡고 오래 일하는 대화에 선택을 더 보내도 듣지 않는 것으로 보지 않는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const ai = await s.direct('claude-code', { 'x-aic-chat': uuid(1), 'x-aic-wake': 'inbox' });
  const w = waker(s.core.url, s.core.keys.ai, { timing: { reactMs: 1500 } });
  t.after(() => w.wake.stop());
  w.wake.called();
  const doc = await s.work(ai, '작업');
  await eventually('시작의 결과', () => w.texts.length === 1);
  await s.write(ai, doc);
  w.wake.called();
  await s.select(doc);
  await eventually('첫 선택', () => w.texts.length === 2);
  if (await takeFirst(ai, doc, w.texts[1])) w.wake.called();
  await s.select(doc);
  await eventually('둘째 선택', () => w.texts.length === 3);
  await wait(3500);
  assert.equal(w.ended, 0);
});

test('코어가 읽기 하나에 답하지 않아도 다른 작업의 알림은 곧 넣는다', { timeout: 60_000 }, async (t) => {
  const base = { ok: true, latest: 'h1', pending: [], more: 0, proposal: null, start: null, cursor: null, turn: null, questions: null };
  const reads: Record<string, number> = {};
  const core = await fakeCore(t, {
    focus: { works: ['doc-1', 'doc-2'], due: [], inbox: true },
    waiting: (p) => {
      const doc = p.split('/')[3];
      reads[doc] = (reads[doc] ?? 0) + 1;
      // doc-1 은 처음 읽기에 답하고, 넣기 바로 앞의 읽기부터 답하지 않는다. doc-2 의 선택은 그 뒤에 온다
      if (doc === 'doc-1' && reads[doc] > 1) return 'silent';
      return { ...base, selection: doc === 'doc-1' || reads['doc-1'] > 1 ? { id: `sel-${doc}`, kind: 'concept', name: 'Person', where: 'p1', said: null, at: 'now' } : null };
    },
  });
  // Node 22 는 아무도 쥐지 않은 시간 신호를 쓰레기 모으기에서 거둔다. 그 일을 늘 일어나게 한다
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc') as () => void;
  const collecting = setInterval(gc, 200);
  t.after(() => clearInterval(collecting));
  const w = waker(core.url, 'k');
  t.after(() => w.wake.stop());
  w.wake.called();
  await eventually('doc-1 의 둘째 읽기', () => reads['doc-1'] > 1);
  core.notify('selection');
  await eventually('doc-2 의 선택', () => w.texts.some((x) => x.includes('sel-doc-2')), 12_000);
});

test('기다리는 시간이 끝나기 바로 앞에 넣은 알림도 잇달아 대답이 없으면 그만둔다. 몰린 알림은 한 번이다', { timeout: 30_000 }, async (t) => {
  const base = { ok: true, latest: 'h1', pending: [], more: 0, proposal: null, start: null, cursor: null, turn: null, questions: null };
  let selection: object | null = null;
  const core = await fakeCore(t, { focus: { works: ['doc-1'], due: [], inbox: true }, waiting: () => ({ ...base, selection }) });
  const w = waker(core.url, 'k', { timing: { reactMs: 1500 } });
  t.after(() => w.wake.stop());
  w.wake.called();
  await eventually('지켜본다', () => core.hits.some((h) => h.includes('/doc-1/watch-waiting')));
  const send = async (id: string) => {
    selection = { id, kind: 'concept', name: 'Person', where: 'p1', said: null, at: id };
    core.notify('selection');
    await eventually(id, () => w.texts.some((x) => x.includes(id)));
  };
  await send('sel1');
  await wait(1200);
  await send('sel2');
  await wait(800);
  assert.equal(w.ended, 0, '둘째 알림은 새로 기다린다');
  await wait(1500);
  assert.equal(w.ended, 1);
});

/** 이 칸들을 아는 코어인 척한다. focus 가 null 이면 그 칸이 없는 옛 코어다. */
async function fakeCore(t: TestContext, o: { focus: object | null; waiting?: (path: string) => object | 'silent' | null }) {
  const hits: string[] = [];
  const streams = new Set<http.ServerResponse>();
  const server = http.createServer((req, res) => {
    hits.push(req.url!);
    const p = req.url!.split('?')[0];
    if (p.endsWith('/events')) {
      streams.add(res);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return void res.write(': connected\n\n');
    }
    const body = p === '/api/watch-focus' ? { ok: true, document: null, from: null, ...o.focus } : p === '/api/watch-waiting' ? { ok: true, start: null } : (o.waiting?.(p) ?? null);
    // 받고 답하지 않는다
    if (body === 'silent') return;
    res.writeHead(body ? 200 : 500, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, hits, notify: (kind: string) => { for (const r of streams) r.write(`event: ${kind}\ndata: x\n\n`); } };
}

test('옛 코어(새 칸이 없음)면 한 번 읽고 그만둔다', { timeout: 20_000 }, async (t) => {
  const core = await fakeCore(t, { focus: null });
  const w = waker(core.url, 'k');
  w.wake.called();
  await eventually('그만둔다', () => w.ended === 1);
  await wait(500);
  assert.equal(core.hits.length, 2, core.hits.join(' '));
  assert.deepEqual(w.texts, []);
});

test('이미 기다리던 aic watch --chat 도 알리기 바로 앞에 bridge 가 깨우기 시작한 것을 알면 한 줄로 끝난다', { timeout: 20_000 }, async (t) => {
  const base = { ok: true, latest: 'h1', pending: [], more: 0, proposal: null, start: null, cursor: null, turn: null, questions: null, selection: null };
  let woken = false;
  const core = await fakeCore(t, { focus: { works: [], due: [], inbox: false }, waiting: () => (woken ? { ...base, inbox: true } : base) });
  const watching = runWatch({ url: core.url, key: 'k', document: 'doc-1', chat: uuid(1), timeoutMs: 10_000 });
  await eventually('기다린다', () => core.hits.some((h) => h.startsWith('/api/documents/doc-1/waiting')));
  assert.equal(await Promise.race([watching.then(() => 'ended'), wait(300).then(() => 'waiting')]), 'waiting');
  woken = true;
  core.notify('selection');
  assert.deepEqual(await watching, ALREADY_WOKEN);
});

test('넣기 바로 앞에 다시 읽어 더는 맞지 않으면 버리고, 저장소를 열지 못한 작업은 두며, 없어진 작업만 뺀다', { timeout: 30_000 }, async (t) => {
  const base = { ok: true, latest: 'h1', pending: [], more: 0, proposal: null, start: null, cursor: null, turn: null, questions: null };
  const selection = { id: 'sel1', kind: 'concept', name: 'Person', where: 'p1', said: null, at: 'now' };
  let answers: Array<object> = [];
  let rest: object = { ...base, selection: null };
  const core = await fakeCore(t, { focus: { works: ['doc-1'], due: [], inbox: true }, waiting: () => answers.shift() ?? rest });
  const w = waker(core.url, 'k');
  t.after(() => w.wake.stop());
  w.wake.called();
  const reads = () => core.hits.filter((h) => h.startsWith('/api/documents/doc-1/watch-waiting')).length;
  await eventually('처음 읽기', () => reads() === 1);
  answers = [{ ...base, selection }];
  core.notify('selection');
  await eventually('알림에 한 번, 넣기 앞에 한 번', () => reads() >= 3);
  await wait(200);
  assert.deepEqual(w.texts, [], '그사이 읽은 선택은 넣지 않는다');
  rest = { ok: false, error: 'TARGET_NOT_FOUND', reason: 'storage_unavailable' };
  core.notify('selection');
  await wait(1200);
  rest = { ...base, selection };
  await eventually('돌아오면 넣는다', () => w.texts.length === 1);
  rest = { ok: false, error: 'INVALID_STATE', reason: 'in_trash' };
  core.notify('selection');
  await wait(500);
  const before = core.hits.length;
  await wait(1000);
  assert.equal(core.hits.length, before, '휴지통의 작업은 더 잇지 않는다');
  assert.equal(w.ended, 0);
});
