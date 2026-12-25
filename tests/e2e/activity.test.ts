// 기다림 상자의 재료(032 22절 1~3번). aic watch 가 읽는 /waiting, 화면이 읽는 /activity, MCP 도구의 doing 칸.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { DOING_MAX } from '../../packages/core/src/activity/activity.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { WAITING_MAX } from '../../packages/core/src/reads/reads.ts';
import { runner, story } from '../conformance/helpers.ts';
import { choose } from './start-helper.ts';

let storage: Storage;
let server: CoreServer;
let aiKey: string;
let humanKey: string;

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  server = await startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, what: string, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`기다리다 끝남: ${what}`);
    await sleep(30);
  }
}

async function connect(key = aiKey) {
  const client = new Client({ name: 'activity-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));
const api = async (p: string, body?: unknown, key = humanKey) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();

/** 알림 연결을 열고 받은 글을 모은다. */
async function openEvents(doc: string, key: string) {
  const ctl = new AbortController();
  const res = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${key}` }, signal: ctl.signal });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const state = { text: '' };
  const pump = (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      state.text += dec.decode(value);
    }
  })().catch(() => undefined);
  return {
    state,
    close: async () => {
      ctl.abort();
      await pump;
    },
  };
}

type ActivityRow = {
  participant: string;
  name: string;
  watching: boolean;
  watchEndedAt: string | null;
  lastCall: { tool: string; at: string } | null;
  doing: { text: string; at: string } | null;
  watchingOther: { id: string; title: string } | null;
  wakes: { plain: number; codex: Array<{ thread: string; status: string | null; note: string | null }>; chats: { codex: number; other: number } };
};
const activityOf = async (doc: string, key = humanKey) => {
  const r = (await api(`/api/documents/${doc}/activity`, undefined, key)) as { ok: boolean; ai: ActivityRow[] };
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.ai;
};

test('/waiting: 요청한 참여자의 몫을 빼고 다른 참여자의 아직 공통에 들지 않은 변경을 시간 순으로 열 개까지, 나머지는 개수로 준다', async () => {
  const ai = await connect();
  try {
    const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '기다림 재료' }));
    const doc = made.documentId;
    // AI 의 변경 하나는 사람의 몫에서만 보인다
    const mine = await call(ai, 'apply_operation', { document: doc, request_id: 'w-ai', base_revision: made.revision, steps: [{ op: 'node.add', input: { name: '철수' } }] });
    assert.equal(mine.ok, true, JSON.stringify(mine));
    // 처음 읽을 때는 AI 가 연 시작할 작업의 결과(사람이 선택창에서 만듦)가 한 번 실린다(032 2.4절 5번)
    const first = await api(`/api/documents/${doc}/waiting`, undefined, aiKey);
    assert.equal(first.start.status, 'created');
    assert.equal(first.start.document, doc);
    // 열린 옮기기 제안도 싣는다. aic watch 가 /instances 를 따로 읽지 않는다(032 22절 7번). [Allow] 로 넘어온 커서가 없으면 cursor 는 null 이다(rawdev 2026-12-09)
    let empty = await api(`/api/documents/${doc}/waiting`, undefined, aiKey);
    assert.deepEqual(empty, { ok: true, latest: mine.revision, pending: [], more: 0, proposal: null, selection: null, start: null, cursor: null });

    // 사람이 열두 번 바꾼다
    const humanRevs: string[] = [];
    for (let i = 0; i < WAITING_MAX + 2; i++) {
      const base = (await api(`/api/documents/${doc}/instances`)).latest;
      const r = await api(`/api/documents/${doc}/operations`, { requestId: `w-h${i}`, base, steps: [{ op: 'core.memo.add', input: { text: `사람의 메모 ${i}` } }] });
      assert.equal(r.ok, true, JSON.stringify(r));
      humanRevs.push(r.revision);
    }
    const forAi = await api(`/api/documents/${doc}/waiting`, undefined, aiKey);
    assert.equal(forAi.ok, true, JSON.stringify(forAi));
    assert.equal(forAi.latest, (await api(`/api/documents/${doc}/instances`)).latest);
    // read_concept 의 기준과 같다
    assert.equal(forAi.latest, JSON.parse(await callText(ai, 'read_concept', { document: doc, form: 'json' })).base);
    assert.deepEqual(
      forAi.pending.map((p: { revision: string }) => p.revision),
      humanRevs.slice(0, WAITING_MAX),
      '시간 순으로 앞의 열 개',
    );
    assert.equal(forAi.more, 2);
    assert.ok(forAi.pending.every((p: { participant: string; name: string; summary: string }) => p.participant === HUMAN_ID && p.name === 'Person' && p.summary.length > 0), JSON.stringify(forAi.pending[0]));
    assert.ok(!forAi.pending.some((p: { participant: string }) => p.participant === AI_ID), 'AI 자신의 변경은 없다');

    // 사람이 읽으면 사람 자신의 몫은 빠진다. 사람의 조작으로 AI 의 변경은 공통에 들었으므로 남은 것이 없다
    empty = await api(`/api/documents/${doc}/waiting`);
    assert.deepEqual(empty, { ok: true, latest: forAi.latest, pending: [], more: 0, proposal: null, selection: null, start: null, cursor: null });

    // AI 가 다시 요청하면 사람의 변경이 공통에 든다. 그 뒤 AI 의 새 변경은 사람의 몫에만 보인다
    const merged = await call(ai, 'apply_operation', { document: doc, request_id: 'w-ai2', base_revision: forAi.latest, steps: [{ op: 'node.add', input: { name: '영희' } }] });
    assert.equal(merged.ok, true, JSON.stringify(merged));
    assert.deepEqual((await api(`/api/documents/${doc}/waiting`, undefined, aiKey)).pending, []);
    const forHuman = await api(`/api/documents/${doc}/waiting`);
    assert.deepEqual(forHuman.pending.map((p: { revision: string; name: string }) => [p.revision, p.name]), [[merged.revision, 'AI']]);

    // 참여자가 아니거나 없는 작업
    assert.equal((await api('/api/documents/doc-404/waiting')).error, 'TARGET_NOT_FOUND');
  } finally {
    await ai.close();
  }
});

test('/activity: AI 키의 알림 연결만 지켜보기로 보고, 바뀌면 event: activity 를 보낸다. 사람 키의 연결은 넣지 않는다', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '활동' }));
  const doc = made.documentId;
  await ai.close();

  // wakes 는 이 컴퓨터의 화면에만 가는 깨우기 연결의 종류다(2026-12-08). 닫은 MCP 세션도 코어에 남아 대화창 수는 앞의 시험에 따라 다르다
  const [{ wakes, ...row }] = await activityOf(doc);
  assert.deepEqual(row, { participant: AI_ID, name: 'AI', watching: false, watchEndedAt: null, lastCall: null, doing: null, watchingOther: null });
  assert.deepEqual([wakes.plain, wakes.codex], [0, []]);
  const screen = await openEvents(doc, humanKey);
  const second = await openEvents(doc, humanKey);
  await sleep(100);
  assert.equal((await activityOf(doc))[0].watching, false, '사람 키의 연결로는 바뀌지 않는다');
  assert.ok(!screen.state.text.includes('event: activity'), screen.state.text);

  const watcher = await openEvents(doc, aiKey);
  await waitFor(async () => (await activityOf(doc))[0].watching, 'AI 가 지켜봄');
  await waitFor(async () => screen.state.text.includes(`event: activity\ndata: ${AI_ID}\n\n`), '활동 알림');
  // 같은 AI 의 연결이 둘이면 하나를 닫아도 지켜보는 중이다
  const watcher2 = await openEvents(doc, aiKey);
  await sleep(50);
  await watcher2.close();
  await sleep(100);
  assert.equal((await activityOf(doc))[0].watching, true);
  assert.equal((await activityOf(doc))[0].watchEndedAt, null, '아직 다 닫히지 않았으면 닫힌 때가 없다');
  const closing = Date.now();
  const before = screen.state.text.split('event: activity').length;
  await watcher.close();
  await waitFor(async () => !(await activityOf(doc))[0].watching, '연결을 닫으면 지켜보지 않음');
  // 마지막 연결이 닫힌 때를 둔다. 화면은 이것을 제안을 만든 때와 견주어 "AI 를 깨웠습니다" 를 고른다(032 22절 4번)
  const ended = (await activityOf(doc))[0].watchEndedAt;
  assert.ok(ended && Date.parse(ended) >= closing - 1000, String(ended));
  await waitFor(async () => screen.state.text.split('event: activity').length > before, '닫힐 때도 활동 알림');
  // 사람의 연결을 닫아도 활동 알림은 없다
  const count = screen.state.text.split('event: activity').length;
  await second.close();
  await sleep(100);
  assert.equal(screen.state.text.split('event: activity').length, count);
  await screen.close();
});

test('/activity: 그 AI 의 watch 가 다른 작업을 지켜보면 watchingOther 에 그 작업의 id 와 이름이 있고, 이 작업의 화면에도 활동 알림이 간다(rawdev 2026-12-07)', async () => {
  const ai = await connect();
  const a = (await choose(server.url, humanKey, await call(ai, 'create_document', { title: '지켜보는 작업' }))).documentId;
  const b = (await choose(server.url, humanKey, await call(ai, 'create_document', { title: '사람이 보는 작업' }))).documentId;
  await ai.close();
  const screen = await openEvents(b, humanKey);
  try {
    assert.equal((await activityOf(b))[0].watchingOther, null, '어디서도 지켜보지 않으면 없다(화면은 꺼짐)');
    const before = screen.state.text.split('event: activity').length;
    const watcherA = await openEvents(a, aiKey);
    await waitFor(async () => (await activityOf(b))[0].watchingOther?.id === a, '다른 작업을 지켜봄');
    assert.deepEqual((await activityOf(b))[0].watchingOther, { id: a, title: '지켜보는 작업' });
    assert.equal((await activityOf(b))[0].watching, false);
    await waitFor(async () => screen.state.text.split('event: activity').length > before, '다른 작업의 지켜보기도 이 화면에 알린다');
    // 그 작업 자신에서는 다른 작업이 아니다
    assert.equal((await activityOf(a))[0].watchingOther, null);
    assert.equal((await activityOf(a))[0].watching, true);
    // 이 작업도 지켜보면 켜짐이다. 화면은 켜짐을 먼저 본다
    const watcherB = await openEvents(b, aiKey);
    await waitFor(async () => (await activityOf(b))[0].watching, '이 작업도 지켜봄');
    await watcherB.close();
    await waitFor(async () => !(await activityOf(b))[0].watching, '이 작업의 연결을 닫음');
    assert.equal((await activityOf(b))[0].watchingOther?.id, a);
    // 다른 작업의 연결도 닫히면 없다. 이 화면에 다시 알린다
    const closing = screen.state.text.split('event: activity').length;
    await watcherA.close();
    await waitFor(async () => (await activityOf(b))[0].watchingOther === null, '다른 작업의 연결을 닫음');
    await waitFor(async () => screen.state.text.split('event: activity').length > closing, '닫힐 때도 이 화면에 알린다');
  } finally {
    await screen.close();
  }
});

test('MCP 도구를 부르면 lastCall 과 doing 이 남는다. doing 은 한 줄로 모으고 120자에서 자르며, 요청의 같음 검사와 저장에 들지 않는다', async () => {
  const ai = await connect();
  const screen = { close: async () => {} };
  try {
    const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '도구 활동' }));
    const doc = made.documentId;
    // 작업 id 를 모르는 도구는 적지 않는다
    assert.equal((await activityOf(doc))[0].lastCall, null, 'create_document 는 적지 않는다');
    await call(ai, 'list_documents', {});
    assert.equal((await activityOf(doc))[0].lastCall, null, 'list_documents 는 적지 않는다');

    const events = await openEvents(doc, humanKey);
    screen.close = events.close;
    const long = `사람이 고친 장면을\n  읽는 중입니다. ${'가'.repeat(200)}`;
    const t0 = new Date().toISOString();
    await callText(ai, 'read_changes', { document: doc, doing: long });
    let row = (await activityOf(doc))[0];
    assert.equal(row.lastCall?.tool, 'read_changes');
    assert.ok(row.lastCall!.at >= t0);
    assert.equal([...row.doing!.text].length, DOING_MAX);
    assert.ok(row.doing!.text.startsWith('사람이 고친 장면을 읽는 중입니다. 가가'), row.doing!.text);
    assert.ok(!row.doing!.text.includes('\n'));
    await waitFor(async () => events.state.text.includes(`event: activity\ndata: ${AI_ID}\n\n`), '도구 호출의 활동 알림');

    // doing 없이 부르면 lastCall 만 바뀌고 앞의 doing 은 남는다
    const first = await call(ai, 'apply_operation', { document: doc, request_id: 'act-1', base_revision: made.revision, steps: [{ op: 'node.add', input: { name: '철수' } }], doing: '인물을 더합니다' });
    assert.equal(first.ok, true, JSON.stringify(first));
    row = (await activityOf(doc))[0];
    assert.deepEqual([row.lastCall?.tool, row.doing?.text], ['apply_operation', '인물을 더합니다']);
    await callText(ai, 'read_concept', { document: doc });
    row = (await activityOf(doc))[0];
    assert.deepEqual([row.lastCall?.tool, row.doing?.text], ['read_concept', '인물을 더합니다']);
    // 빈 doing 도 적지 않은 것이다
    await callText(ai, 'read_concept', { document: doc, doing: '   ' });
    assert.equal((await activityOf(doc))[0].doing?.text, '인물을 더합니다');

    // 같은 request_id 를 doing 만 바꿔 다시 보내면 같은 요청으로 보고 같은 응답을 돌려준다. 새 revision 이 없다
    const again = await call(ai, 'apply_operation', { document: doc, request_id: 'act-1', base_revision: made.revision, steps: [{ op: 'node.add', input: { name: '철수' } }], doing: '다른 글' });
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal(again.revision, first.revision);
    assert.equal((await activityOf(doc))[0].doing?.text, '다른 글', '활동에는 남는다');
    const history = await api(`/api/documents/${doc}/history?at=${first.revision}`);
    assert.ok(!JSON.stringify(history).includes('인물을 더합니다'), '저장된 revision 에 doing 이 없다');

    // 사람의 요청은 활동에 적지 않는다(AI 참여자만). 사람 키로는 MCP 세션을 열지 못하고(rawdev 2026-12-09, person-key-mcp.test.ts), 사람이 호스트
    // API 로 읽어도 활동은 그대로다
    await assert.rejects(connect(humanKey), /This is a person's connection ID/);
    assert.equal((await api(`/api/documents/${doc}/concept`)).ok, true);
    const rows = await activityOf(doc);
    assert.deepEqual(rows.map((r) => r.participant), [AI_ID]);
    assert.equal(rows[0].doing?.text, '다른 글');
    assert.equal(rows[0].lastCall?.tool, 'apply_operation', 'AI 의 마지막 요청은 그대로다');
  } finally {
    await screen.close();
    await ai.close();
  }
});

test('MCP: 작업을 받는 도구마다 doing 칸이 있고, 작업을 받지 않는 도구에는 없다. doing 의 쓰는 법은 칸의 설명에 있다', async () => {
  const ai = await connect();
  try {
    const tools = (await ai.listTools()).tools;
    const props = (t: (typeof tools)[number]) => Object.keys((t.inputSchema.properties ?? {}) as Record<string, unknown>);
    const withDocument = tools.filter((t) => props(t).includes('document'));
    assert.ok(withDocument.length >= 19, String(withDocument.length));
    assert.deepEqual(withDocument.filter((t) => !props(t).includes('doing')).map((t) => t.name), []);
    assert.deepEqual(tools.filter((t) => !props(t).includes('document')).map((t) => t.name).sort(), ['create_document', 'list_documents', 'phone_request', 'read_plugin_manual', 'read_tool_guide', 'search_registry', 'start_work']);
    assert.ok(tools.every((t) => !props(t).includes('doing') || props(t).includes('document')));
    const doing = (withDocument[0].inputSchema.properties as Record<string, { description?: string }>).doing;
    // 모든 도구에 붙는 칸이라 짧게 줄였다(2026-12-10). 온전한 말은 안내문의 Common arguments 에 한 번 있다(rawdev 2026-12-19)
    assert.equal(doing.description, 'What you are doing now, one line');
    assert.ok((ai.getInstructions() ?? '').includes("doing is one line on what you are doing now, shown in the person's waiting box"));
    // 칸의 설명과 같은 말이라 안내문에서 뺐다(draft_guide_split.md 2.3절 Work order 9번)
    assert.ok(!(ai.getInstructions() ?? '').includes("write in the request's doing field"));
  } finally {
    await ai.close();
  }
});

test('/activity 의 wakes: 코어가 켠 Codex watcher 의 연결(?watch=codex&thread=)과 aic watch 의 연결을 나누고, 그 AI 의 대화창이 Codex 인지 센다(2026-12-08)', async () => {
  const store = await openStorage('sqlite::memory:');
  const auth = new Auth(store);
  await auth.ensureDefaults();
  const ai = await auth.issue(AI_ID);
  const human = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  const thread = '00000000-0000-4000-8000-00000000000a';
  // packages/cli/src/app.ts 가 적는 Codex watcher 의 상태
  const aiConnection = { since: new Date().toISOString(), at: null, codexWatches: [{ thread, status: 'failed' as const, note: 'Codex connection was not verified.' }] };
  const own = await startCoreServer({ engine: new Engine(store, runner, plugins), auth, plugins, port: 0, aiConnection });
  const chat = async (name: string) => {
    const client = new Client({ name, version: '1.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${own.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ai}` } } });
    await client.connect(transport);
    return { client, end: async () => { await transport.terminateSession(); await client.close(); } };
  };
  const events = async (doc: string, query = '') => {
    const ctl = new AbortController();
    const res = await fetch(`${own.url}/api/documents/${doc}/events${query}`, { headers: { authorization: `Bearer ${ai}` }, signal: ctl.signal });
    assert.equal(res.status, 200);
    void res.body!.getReader().read().catch(() => undefined);
    return () => ctl.abort();
  };
  const codex = await chat('codex-mcp-client');
  const other = await chat('generic-chat');
  try {
    const doc = (await choose(own.url, human, await call(codex.client, 'create_document', { title: '깨우기' }))).documentId;
    const wakes = async () => {
      const r = (await (await fetch(`${own.url}/api/documents/${doc}/activity`, { headers: { authorization: `Bearer ${human}` } })).json()) as { ai: ActivityRow[] };
      return r.ai[0].wakes;
    };
    // 대화창: 연결할 때의 이름이 Codex 이면 Codex 다. start_work 가 받은 client 가 그보다 먼저다
    assert.deepEqual((await wakes()).chats, { codex: 1, other: 1 });
    await call(other.client, 'start_work', { client: 'codex' });
    assert.deepEqual((await wakes()).chats, { codex: 2, other: 0 });
    await call(other.client, 'start_work', { client: 'claude-code' });
    assert.deepEqual((await wakes()).chats, { codex: 1, other: 1 });

    // 표시 없는 연결은 aic watch 이고, 표시한 연결은 그 대화의 watcher 이며 코어가 아는 상태와 글을 함께 준다
    const plain = await events(doc);
    await waitFor(async () => (await wakes()).plain === 1, 'aic watch 의 연결');
    assert.deepEqual((await wakes()).codex, []);
    const marked = await events(doc, `?watch=codex&thread=${thread}`);
    await waitFor(async () => (await wakes()).codex.length === 1, 'watcher 의 연결');
    assert.deepEqual(await wakes(), { plain: 1, codex: [{ thread, status: 'failed', note: 'Codex connection was not verified.' }], inbox: 0, chats: { codex: 1, other: 1 } });
    // 대화 번호의 모양이 아니면 표시로 보지 않는다
    const odd = await events(doc, '?watch=codex&thread=abc');
    await waitFor(async () => (await wakes()).plain === 2, '모양이 틀린 표시는 aic watch 로 본다');
    odd();
    plain();
    await waitFor(async () => (await wakes()).plain === 0, '닫힘');
    marked();
    await waitFor(async () => (await wakes()).codex.length === 0, 'watcher 의 연결 닫힘');
    // 대화를 닫으면(DELETE) 세지 않는다
    await other.end();
    assert.deepEqual((await wakes()).chats, { codex: 1, other: 0 });
  } finally {
    await codex.end();
    await other.end().catch(() => undefined);
    await own.close();
    await store.close();
  }
});
