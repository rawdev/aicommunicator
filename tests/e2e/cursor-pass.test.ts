// 사람이 쥔 커서를 AI 가 쓰려 할 때 바로 넘기는 설정(cursor.md 6절 8번, rawdev 2026-12-23). 꺼져 있으면 전과 같고, 켜져 있으면 거절 없이 한 번에
// 저장된다. 이 컴퓨터의 사람만 바꾸고 데이터 폴더의 settings.json 에 남는다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CursorSetting } from '../../packages/core/src/settings/cursor.ts';
import { startCore } from '../../packages/core/src/start.ts';
import { choose } from './start-helper.ts';

const packages = fileURLToPath(new URL('../../packages', import.meta.url));
const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

/** toAi 가 false 면 사람이 설정을 꺼 둔 AIC 다. null 이면 고른 적이 없다(기본). */
async function stage(t: TestContext, toAi: false | null = false) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-cursor-pass-'));
  if (toAi === false) new CursorSetting({ data }).set(false);
  const clients: Client[] = [];
  const logs: string[] = [];
  let core: Awaited<ReturnType<typeof startCore>>;
  const boot = async () => {
    core = await startCore({ port: 0, data, language: 'ko', pluginDirs: [packages], openScreen: () => true, log: (l) => void logs.push(l), error: () => {} });
  };
  const down = async () => {
    for (const c of clients.splice(0)) await c.close().catch(() => undefined);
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
  /** AI 대화 하나. 번호가 다르면 다른 대화다. */
  const claude = async (n: number) => {
    const client = new Client({ name: 'claude-code', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}`, 'x-aic-chat': uuid(n) } } }));
    clients.push(client);
    return async (tool: string, args: Record<string, unknown>): Promise<any> => {
      const r = (await client.callTool({ name: tool, arguments: args })) as { content: Array<{ text?: string }> };
      const text = r.content.map((c) => c.text ?? '').join('\n');
      return text.startsWith('{') ? JSON.parse(text) : { text };
    };
  };
  type Ai = Awaited<ReturnType<typeof claude>>;
  const work = async (who: Ai, title = '커서 넘기기') => (await choose(core.url, core.keys.human, await who('create_document', { title, plugin: 'aic.process-log' }))).documentId as string;
  const latest = async (doc: string) => (await http(`/api/documents/${doc}/instances`)).latest as string;
  const cursor = async (doc: string, key?: string) => (await http(`/api/documents/${doc}/instances`, undefined, key)).cursor;
  let seq = 0;
  const add = [{ op: 'log.add', input: { title: '글', decided: '정한 것' } }];
  const write = async (who: Ai, doc: string, o: Record<string, unknown> = {}) => who('apply_operation', { document: doc, request_id: `a-${(seq += 1)}`, base_revision: await latest(doc), steps: add, ...o });
  const person = async (doc: string, steps: unknown[] = add, key?: string) => http(`/api/documents/${doc}/operations`, { requestId: `p-${(seq += 1)}`, base: await latest(doc), steps }, key);
  const press = (doc: string, action: string, key?: string) => http(`/api/documents/${doc}/cursor`, { action }, key);
  const set = (toAi: unknown, key?: string) => http('/api/settings/cursor', { toAi }, key);
  /** 원격 사람 하나. 그 작업에 들어온다. */
  const guest = async (doc: string) => {
    const made = await http('/api/participants', { kind: 'human', name: 'Mina' });
    assert.equal((await http(`/api/documents/${doc}/participants`, { participant: made.participant.id, allowed: true })).ok, true);
    return made.key as string;
  };
  return { data, logs, boot, down, http, claude, work, latest, cursor, write, person, press, set, guest, get core() { return core; } };
}

/** a 가 요청하고 b 가 참가한 토론을 시작한다. 두 대화는 aic watch 처럼 듣고 있다. started 를 부르기 전에는 시작하지 않은 토론이다. */
async function discussion(t: TestContext, s: Awaited<ReturnType<typeof stage>>, a: (tool: string, args: Record<string, unknown>) => Promise<any>, b: typeof a, doc: string) {
  const stop = new AbortController();
  t.after(() => { stop.abort(); held.length = 0; });
  // 응답을 붙잡아 둔다. 놓으면 Node 가 메모리를 정리할 때 연결을 닫아, 듣고 있던 대화가 사라진다
  const held: Response[] = [];
  const listen = async (n: number) => held.push(await fetch(`${s.core.url}/api/documents/${doc}/events?chat=${uuid(n)}`, { headers: { authorization: `Bearer ${s.core.keys.ai}` }, signal: stop.signal }));
  await listen(1);
  assert.equal((await s.write(a, doc, { turn: { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'], rounds: 3 } })).ok, true);
  const turns = async () => (await s.http(`/api/documents/${doc}/turns`)).turns;
  const as = /as:"([^"]+)"/.exec((await turns()).members[0].pasteLine)![1];
  assert.equal((await s.write(b, doc, { turn: { do: 'join', as }, steps: [] })).ok, true);
  await listen(2);
  let v = await turns();
  for (let i = 0; i < 100 && !v.startable; i += 1) {
    await new Promise((r) => setTimeout(r, 50));
    v = await turns();
  }
  const start = async () => {
    const started = await s.http(`/api/documents/${doc}/turns`, { action: 'start', id: v.id, seen: v.seen });
    assert.equal(started.turns?.state, 'running', JSON.stringify([started, v]));
  };
  return { turns, start };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 커서를 거두는 시간을 이 시험 동안만 줄인다. 코어를 켤 때 읽는다. */
function quietAfter(t: TestContext, ms: number) {
  process.env.AIC_CURSOR_QUIET_MS = String(ms);
  t.after(() => { delete process.env.AIC_CURSOR_QUIET_MS; });
}

test('기본은 켜짐이다(rawdev 2026-12-25). 고른 적이 없으면 사람이 쥔 커서가 AI 의 쓰기로 바로 넘어가고, 끄면 다시 켜도 꺼져 있다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t, null);
  const ai = await s.claude(1);
  const doc = await s.work(ai);
  assert.equal((await s.http('/api/settings')).cursorToAi, true);
  assert.equal(fs.existsSync(path.join(s.data, 'settings.json')), false);
  await s.press(doc, 'edit');
  assert.equal((await s.write(ai, doc, { done: true })).ok, true);
  await s.set(false);
  await s.down();
  await s.boot();
  assert.equal((await s.http('/api/settings')).cursorToAi, false);
  await s.press(doc, 'edit');
  assert.equal((await s.write(await s.claude(1), doc)).reason, 'cursor_with_person');
});

test('꺼져 있으면 전과 같이 거절하고 요청을 접수한다. 켜져 있으면 같은 쓰기가 한 번에 저장되고 커서가 그 대화로 넘어가며, 안내가 그 답에 한 번 실린다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const ai = await s.claude(1);
  const doc = await s.work(ai);
  assert.equal((await s.http('/api/settings')).cursorToAi, false);
  await s.press(doc, 'edit');
  const before = await s.latest(doc);
  assert.equal((await s.write(ai, doc)).reason, 'cursor_with_person');
  assert.equal((await s.cursor(doc)).requests.length, 1);
  assert.equal(await s.latest(doc), before);
  // [지금은 안 됨] 을 누른 뒤에 켜도 거절 표시에 걸리지 않는다
  await s.http(`/api/documents/${doc}/cursor`, { action: 'decline', request: (await s.cursor(doc)).requests[0].id });
  assert.deepEqual(await s.set(true), { status: 200, ok: true, cursorToAi: true });
  assert.equal((await s.cursor(doc)).holder, 'human', '기다리는 요청이 없으면 켜는 것만으로 넘어가지 않는다');

  const saved = await s.write(ai, doc);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(await s.latest(doc), saved.revision);
  assert.deepEqual([(await s.cursor(doc)).holder, (await s.cursor(doc)).label], ['ai', 'claude-code (conversation 1)']);
  const note = /was editing this work and the cursor passed to you.*read_changes.*done: true/;
  assert.equal(saved.notes.filter((n: string) => note.test(n)).length, 1, JSON.stringify(saved.notes));
  assert.equal(s.logs.filter((l) => l.includes(`work ${doc} passed from`) && l.includes('claude-code (conversation 1)')).length, 1, s.logs.join('\n'));
  assert.doesNotMatch(JSON.stringify(await s.write(ai, doc, { done: true })), note, '넘어올 때 한 번이다');
  assert.equal((await s.cursor(doc)).holder, null);

  // 같은 요청에서 done 으로 돌려줘도 안내는 실린다
  await s.press(doc, 'edit');
  assert.match(JSON.stringify(await s.write(ai, doc, { done: true })), note);
  assert.equal((await s.cursor(doc)).holder, null);
  // 끄면 다시 거절한다
  await s.set(false);
  await s.press(doc, 'edit');
  assert.equal((await s.write(ai, doc)).reason, 'cursor_with_person');
});

test('켜져 있어도 그대로인 것: 다른 AI 대화가 쥔 커서, 강제로 가져온 뒤 다시 읽기, 사람끼리의 요청, 옛 기준으로 보낸 쓰기의 검사와 부딪힘', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const [a, b] = [await s.claude(1), await s.claude(2)];
  const doc = await s.work(a);
  await s.set(true);
  const added = await s.write(a, doc);
  const log = added.created.find((id: string) => !id.startsWith('p'));
  const old = added.revision;
  assert.equal((await s.write(b, doc)).reason, 'cursor_with_other_ai');
  assert.equal((await s.person(doc)).reason, 'cursor_with_ai', '사람의 쓰기는 AI 의 커서를 가져오지 않는다');

  await s.press(doc, 'take');
  assert.equal((await s.write(a, doc)).reason, 'cursor_taken');
  assert.equal((await s.cursor(doc)).holder, 'human');

  // 사람이 고친 record 를 옛 기준으로 고친다. 사람의 변경을 이미 받은 뒤면 STALE_BASE 로 거절하고, 기준은 커서보다 먼저 보므로 커서도 그대로다
  const rename = (title: string) => [{ op: 'log.update', input: { log, title } }];
  const title = async () => (await s.http(`/api/documents/${doc}/concept`)).body.logs.find((r: any) => r.id === log)?.title;
  assert.equal((await s.person(doc, rename('사람의 제목'))).ok, true);
  await a('read_changes', { document: doc });
  assert.equal((await s.write(a, doc, { steps: [] })).ok, true, '사람의 변경을 받는다. 조작이 없어 커서와 상관없다');
  assert.equal((await s.cursor(doc)).holder, 'human');
  const head = await s.latest(doc);
  const stale = await s.write(a, doc, { base_revision: old, steps: rename('AI 의 제목') });
  assert.deepEqual([stale.ok, stale.error], [false, 'STALE_BASE'], JSON.stringify(stale));
  assert.equal(await s.latest(doc), head);
  assert.equal((await s.cursor(doc)).holder, 'human');
  // 커서를 받은 뒤에 거절된 쓰기(없는 메모)는 빈 커서와 같이 커서를 쥔다. 거절된 답에도 넘어온 것을 알린다
  const wrong = await s.write(a, doc, { steps: [{ op: 'log.update', input: { log: 'lg999', title: '없음' } }] });
  assert.equal(wrong.ok, false);
  assert.match(JSON.stringify(wrong.notes), /the cursor passed to you/);
  assert.equal((await s.cursor(doc)).holder, 'ai');
  assert.equal((await s.write(a, doc, { done: true })).ok, true);

  // 아직 받지 않은 변경이면 전부터 거절이 아니라 부딪힘으로 남는다. 사람의 글은 덮지 않는다
  const seen = await s.latest(doc);
  assert.equal((await s.person(doc, rename('사람이 다시 고친 제목'))).ok, true);
  assert.equal((await s.write(a, doc, { base_revision: seen, steps: rename('AI 의 제목') })).ok, true);
  const clash = await s.write(a, doc, { done: true });
  assert.equal(clash.conflicts?.length, 1, JSON.stringify(clash));
  assert.equal(await title(), '사람이 다시 고친 제목');

  const mina = await s.guest(doc);
  await s.press(doc, 'edit');
  assert.equal((await s.person(doc, undefined, mina)).reason, 'cursor_with_other_person');
  assert.equal((await s.press(doc, 'edit', mina)).reason, 'cursor_with_other_person');
  assert.equal((await s.cursor(doc)).requests.length, 1);
});

test('켜는 순간 작업마다 먼저 온 AI 의 요청 하나가 넘어가고, 그 대화의 aic watch 만 깨어난다. 사람의 요청은 건너뛴다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const [a, b] = [await s.claude(1), await s.claude(2)];
  const [doc, other] = [await s.work(a), await s.work(a, '다른 작업')];
  const mina = await s.guest(doc);
  await s.press(doc, 'edit');
  await s.press(other, 'edit');
  await s.press(doc, 'edit', mina);
  assert.equal((await s.write(b, doc)).reason, 'cursor_with_person');
  assert.equal((await s.write(a, doc)).reason, 'cursor_with_person');
  const waiting = async (n: number) => (await s.http(`/api/documents/${doc}/waiting?chat=${uuid(n)}`, undefined, s.core.keys.ai)).cursor;
  assert.equal(await waiting(2), null);
  await s.set(true);
  assert.equal((await s.cursor(doc)).holder, 'ai');
  assert.equal((await s.cursor(other)).holder, 'human', '요청이 없는 작업은 그대로다');
  assert.equal(await waiting(1), null, '나중에 온 대화는 깨우지 않는다');
  assert.equal(typeof (await waiting(2)).request, 'string');
  assert.equal((await s.write(b, doc)).ok, true);
});

test('토론이 도는 동안: 사람이 [고치기] 로 쥐고 있어도 차례의 답이 한 번에 저장된다. 사람이 한 번 고친 것은 전처럼 커서를 돌려준다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const [a, b] = [await s.claude(1), await s.claude(2)];
  const doc = await s.work(a);
  await s.set(true);
  const { turns, start } = await discussion(t, s, a, b, doc);
  await start();
  assert.equal((await s.person(doc)).ok, true);
  assert.equal((await s.cursor(doc)).holder, null);
  await s.press(doc, 'edit');
  const answer = await s.write(b, doc, { turn: { do: 'answer' } });
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.match(JSON.stringify(answer), /the cursor passed to you.*because the setting .*Pass the cursor when an AI asks.* is on/);
  assert.equal((await turns()).members[0].cursor, false);
});

test('설정이 꺼진 채 토론이 도는 동안: 고치는 사람의 커서는 기다리고, 고치지 않고 정한 시간이 지나면 거두어 기다리던 AI 를 깨운다', { timeout: 60_000 }, async (t) => {
  quietAfter(t, 1500);
  const s = await stage(t);
  const [a, b] = [await s.claude(1), await s.claude(2)];
  const doc = await s.work(a);
  const { turns, start } = await discussion(t, s, a, b, doc);
  // 시작하지 않은 토론에서는 시간이 지나도 전과 같다
  await s.press(doc, 'edit');
  await wait(1700);
  const before = await s.write(a, doc);
  assert.equal(before.reason, 'cursor_with_person');
  assert.match(before.summary, /Tell your user now, in the chat/);
  assert.equal((await s.cursor(doc)).holder, 'human');
  await start();

  await s.press(doc, 'done');
  await s.press(doc, 'edit');
  const refused = await s.write(b, doc, { turn: { do: 'answer' } });
  assert.equal(refused.reason, 'cursor_with_person');
  assert.match(refused.summary, /This request changed nothing\. Do not ask for the cursor in the chat and do not send this again now.*AIC wakes you when the cursor is free/);
  assert.doesNotMatch(refused.summary, /Tell your user/);
  assert.equal((await turns()).members[0].cursor, true);
  // 저장하지 않고 쓰는 중이라고 화면이 알리는 동안에는 기다린다
  for (let i = 0; i < 6; i += 1) {
    await wait(500);
    assert.deepEqual([(await s.press(doc, 'editing')).changed, (await s.cursor(doc)).holder], [false, 'human']);
  }
  const waiting = async () => (await s.http(`/api/documents/${doc}/waiting?chat=${uuid(2)}`, undefined, s.core.keys.ai)).turn;
  assert.equal(await waiting(), null);
  for (let i = 0; i < 80 && (await s.cursor(doc)).holder; i += 1) await wait(50);
  const freed = await s.cursor(doc);
  assert.deepEqual([freed.holder, typeof freed.returned], [null, 'string']);
  assert.equal(s.logs.filter((l) => l.includes(`work ${doc} was given back for`)).length, 1, s.logs.join('\n'));
  assert.equal((await turns()).members[0].cursor, false);
  assert.equal((await waiting()).wake, 2);
  assert.equal((await s.write(b, doc, { turn: { do: 'answer' } })).ok, true);
  // 다시 쥐면 거두었다는 표시가 없어진다
  await s.press(doc, 'edit');
  assert.deepEqual([(await s.cursor(doc)).holder, (await s.cursor(doc)).returned], ['human', undefined]);
});

test('도는 토론: apply_operation 이 아닌 도구가 막혀도 커서를 거두고 깨운다. 다른 AI 를 기다리는 사이에 사람이 강제로 가져가도 같고, 사람의 말을 기다리라고 하지 않는다', { timeout: 60_000 }, async (t) => {
  quietAfter(t, 1200);
  const s = await stage(t);
  const [a, b, c] = [await s.claude(1), await s.claude(2), await s.claude(3)];
  const doc = await s.work(a);
  const { turns, start } = await discussion(t, s, a, b, doc);
  await start();
  const own = await s.write(b, doc, { done: true });
  const waiting = async () => (await s.http(`/api/documents/${doc}/waiting?chat=${uuid(2)}`, undefined, s.core.keys.ai)).turn;
  const freed = async () => {
    for (let i = 0; i < 80 && (await s.cursor(doc)).holder; i += 1) await wait(50);
    assert.equal((await s.cursor(doc)).holder, null);
  };

  await s.press(doc, 'edit');
  const refused = await b('restore', { document: doc, request_id: 'r-1', base_revision: await s.latest(doc), revision: own.revision, to_revision: own.revision });
  assert.equal(refused.reason, 'cursor_with_person', JSON.stringify(refused));
  assert.match(refused.summary, /AIC wakes you when the cursor is free/);
  assert.equal((await turns()).members[0].cursor, true);
  assert.equal(await waiting(), null);
  await freed();
  assert.equal((await waiting()).wake, 2);

  // 토론 밖의 대화 c 가 쥔 커서를 b 가 기다리는데 사람이 강제로 가져가 두고 간다
  await b('read_changes', { document: doc });
  assert.equal((await s.write(c, doc)).ok, true);
  assert.equal((await s.write(b, doc, { turn: { do: 'answer' } })).reason, 'cursor_with_other_ai');
  assert.equal((await turns()).members[0].cursor, false);
  assert.equal((await s.press(doc, 'take')).taken, true);
  assert.equal((await turns()).members[0].cursor, true);
  const taken = await s.write(b, doc, { turn: { do: 'answer' } });
  assert.equal(taken.reason, 'cursor_taken');
  assert.match(taken.summary, /pressed Force take back.*do not send this again now.*AIC wakes you when the cursor is free.*When it does, first read what the person changed with read_changes/);
  assert.doesNotMatch(taken.summary, /tell the person|tells you to continue/);
  await freed();
  assert.equal((await waiting()).wake, 3);
  // 커서가 이미 풀렸는데 읽지 않고 보냈으면 기다리지 않고 읽은 뒤 바로 보내게 한다
  const unread = await s.write(b, doc, { turn: { do: 'answer' } });
  assert.equal(unread.reason, 'cursor_taken');
  assert.match(unread.summary, /with read_changes, then send your text again/);
  assert.doesNotMatch(unread.summary, /end your reply/);
  await b('read_changes', { document: doc });
  assert.equal((await s.write(b, doc, { turn: { do: 'answer' } })).ok, true);
  // 토론 밖의 대화에는 전과 같이 말한다
  assert.match((await s.write(c, doc)).summary, /tell the person how far you got/);
});

test('설정이 꺼져 있어도 도는 토론에서 이미 오래 고치지 않은 커서는 차례의 답과 함께 넘어간다. 쥔 사람의 고침만 보고, 그 사람에게만 까닭을 알린다', { timeout: 60_000 }, async (t) => {
  quietAfter(t, 800);
  const s = await stage(t);
  const [a, b] = [await s.claude(1), await s.claude(2)];
  const doc = await s.work(a);
  const mina = await s.guest(doc);
  const { turns, start } = await discussion(t, s, a, b, doc);
  await start();
  await s.press(doc, 'edit', mina);
  await wait(500);
  await s.press(doc, 'editing'); // 쥐지 않은 사람이 알린 것은 상관없다
  await wait(500);
  // 차례가 없는 진행 대화의 쓰기는 전처럼 막힌다
  assert.equal((await s.write(a, doc)).ok, false);
  assert.equal((await s.cursor(doc)).holder, 'human');
  const answer = await s.write(b, doc, { turn: { do: 'answer' } });
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.match(JSON.stringify(answer), /the cursor passed to you with this request, because nothing was edited for a while and the discussion waited for it/);
  assert.equal(typeof (await s.cursor(doc, mina)).returned, 'string');
  assert.equal((await s.cursor(doc)).returned, undefined);
  assert.equal(s.logs.filter((l) => /passed from Mina to .*because an AI discussion was waiting/.test(l)).length, 1, s.logs.join('\n'));
  assert.equal((await turns()).members[0].cursor, false);
});

test('이 컴퓨터의 사람만 바꾼다. AI 는 person_only, 원격 사람은 local_only 다. 바꾸면 settings 알림을 보내고, 다시 켜도 남는다. 다른 칸은 그대로다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const ai = await s.claude(1);
  const doc = await s.work(ai);
  const mina = await s.guest(doc);
  const file = path.join(s.data, 'settings.json');
  const byAi = await s.set(true, s.core.keys.ai);
  assert.deepEqual([byAi.ok, byAi.reason], [false, 'person_only']);
  const remote = await s.set(true, mina);
  assert.deepEqual([remote.status, remote.reason], [403, 'local_only']);
  for (const bad of ['true', 1, null, undefined]) assert.equal((await s.set(bad)).status, 400);
  assert.equal((await s.http('/api/settings')).cursorToAi, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { cursorToAi: false }, '거절한 요청은 아무것도 쓰지 않는다');

  const stop = new AbortController();
  t.after(() => stop.abort());
  const reader = (await fetch(`${s.core.url}/api/events`, { headers: { authorization: `Bearer ${s.core.keys.human}` }, signal: stop.signal })).body!.getReader();
  await s.http('/api/settings/language', { language: 'en' });
  await s.set(true);
  let seen = '';
  while (!seen.includes('data: cursor')) seen += Buffer.from((await reader.read()).value!).toString();
  assert.match(seen, /event: settings\ndata: cursor\n/);
  stop.abort();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { cursorToAi: true, language: 'en' });
  // 원격 화면도 읽는다. 커서를 쥐고 있다는 줄이 사실과 맞아야 한다
  assert.equal((await s.http('/api/settings', undefined, mina)).cursorToAi, true);

  await s.down();
  await s.boot();
  assert.equal((await s.http('/api/settings')).cursorToAi, true);
  await s.press(doc, 'edit');
  assert.equal((await s.write(await s.claude(1), doc)).ok, true);
});

test('고른 적이 없거나 settings.json 이 깨졌거나 값의 모양이 틀리면 켜짐이고, false 만 꺼짐이다. 데이터 폴더가 없으면 메모리에만 둔다', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-cursor-setting-'));
  try {
    const setting = new CursorSetting({ data });
    assert.equal(setting.toAi, true);
    for (const text of ['{ 깨진', '[]', 'null', '{"cursorToAi":"false"}', '{"cursorToAi":0}', '{"cursorToAi":{}}']) {
      fs.writeFileSync(path.join(data, 'settings.json'), text);
      assert.equal(setting.toAi, true, text);
    }
    fs.writeFileSync(path.join(data, 'settings.json'), '{"other":1,"language":"ko"}');
    setting.set(false);
    assert.equal(new CursorSetting({ data }).toAi, false);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8')), { other: 1, language: 'ko', cursorToAi: false });
    assert.deepEqual(fs.readdirSync(data), ['settings.json']);
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
  const memory = new CursorSetting();
  assert.equal(memory.toAi, true);
  memory.set(false);
  assert.equal(memory.toAi, false);
  assert.equal(new CursorSetting().toAi, true);
});

test('화면: settings 알림을 받으면 커서 설정만 바뀐 때는 다시 열지 않고 고쳐 그린다. 언어가 바뀐 때만 다시 연다', async () => {
  const from = HOST.indexOf('async function refreshSettings() {');
  const env = vm.createContext({ reply: {}, drawn: 0, reloads: 0, lang: 'ko', cursorToAi: false });
  vm.runInContext(
    `const api = async () => reply; const renderCursorNote = () => { drawn += 1; }; const renderSettings = () => {}; const renderTurns = () => {}; const location = { reload: () => { reloads += 1; } };\n${HOST.slice(from, HOST.indexOf('\n}\n', from) + 3)}`,
    env,
  );
  const got = async (reply: unknown) => {
    env.reply = reply;
    await vm.runInContext('refreshSettings()', env);
    return [env.cursorToAi, env.drawn, env.reloads];
  };
  assert.deepEqual(await got({ language: 'ko', cursorToAi: true }), [true, 1, 0]);
  assert.deepEqual(await got({ language: 'ko', cursorToAi: true }), [true, 1, 0], '그대로면 다시 그리지 않는다');
  assert.deepEqual(await got({ language: 'ko' }), [true, 1, 0], '이 칸이 없는 옛 코어');
  assert.deepEqual(await got({ language: 'en', cursorToAi: true }), [true, 1, 1]);
});
