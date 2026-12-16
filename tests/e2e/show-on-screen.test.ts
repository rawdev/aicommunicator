// AI 가 사람의 화면에서 가리켜 보이는 곳의 끝에서 끝까지(draft_ai_show_on_screen.md 1단계). AI 가 MCP 의 show_on_screen 으로 보이고, 코어가
// 그 작업의 사람 알림 연결(이 컴퓨터의 사람과 원격 사람)에 event: show 를 보낸다. 작업을 바꾸지 않으므로 revision 이 생기지 않고 커서도 그대로다.
// 화면 쪽(띠, [View], 강조)은 호스트 화면과 플러그인 화면의 시험이 따로 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ShowNotice } from '../../packages/protocol/src/index.ts';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { SHOW_NOBODY_NOTE, SHOW_REPLACE_MS } from '../../packages/core/src/show/show.ts';
import { runner, story } from '../conformance/helpers.ts';

let storage: Storage;
let server: CoreServer;
let humanKey: string;
let aiKey: string;

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  humanKey = await auth.issue(HUMAN_ID);
  aiKey = await auth.issue(AI_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  const engine = new Engine(storage, runner, plugins);
  engine.cursorOn = true;
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api(p: string, body?: unknown, key = humanKey): Promise<{ status: number; body: any }> {
  const res = await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function connect(key = aiKey) {
  const client = new Client({ name: 'show-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}
const call = async (c: Client, tool: string, args: Record<string, unknown>) => {
  const text = ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
  return text.startsWith('{') ? JSON.parse(text) : { text };
};

/** 작업의 알림(SSE)을 연다. shows 는 지금까지 온 show 알림의 data 다. */
async function listen(doc: string, key = humanKey) {
  const res = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${key}` } });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const state = { text: '' };
  void (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const r = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (r.done) return;
      state.text += dec.decode(r.value);
    }
  })();
  return {
    state,
    shows: () => [...state.text.matchAll(/event: show\ndata: ([^\n]+)\n\n/g)].map((m) => JSON.parse(m[1]) as ShowNotice),
    close: () => reader.cancel().catch(() => undefined),
  };
}

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(10);
  }
  assert.fail(`기다렸지만 오지 않았다: ${what}`);
}

const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/instances`)).body.latest as string;
const cursorOf = async (doc: string) => (await api(`/api/documents/${doc}/instances`)).body.cursor;

/** 스토리 작업을 만들고 AI 가 노드 둘을 더한다. 커서는 done 으로 사람에게 돌려준다. */
async function work(ai: Client, title: string) {
  const made = await api('/api/documents', { title, plugin: story.manifest.id });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const doc = made.body.documentId as string;
  const r = await call(ai, 'apply_operation', {
    document: doc,
    request_id: `${title}-nodes`,
    base_revision: await latestOf(doc),
    steps: [
      { op: 'node.add', as: '$a', input: { name: '철수', kind: '인물' } },
      { op: 'node.add', as: '$b', input: { name: '영희', kind: '인물' } },
    ],
    done: true,
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  return { doc, a: r.ids.$a as string, b: r.ids.$b as string };
}

test('show_on_screen: 그 화면의 record 만 받는다(not_in_instance 와 처음 20개), 지운 화면과 없는 화면, 글과 record 수의 한도, 사람 키는 거절한다', async () => {
  const ai = await connect();
  try {
    const { doc, a, b } = await work(ai, '거절');
    // 같은 플러그인의 둘째 화면. 첫 화면의 record 를 둘째 화면으로 보이면 거절한다
    const added = await call(ai, 'add_instance', { document: doc, request_id: 'p2', base_revision: await latestOf(doc), package: story.manifest.id, title: '둘째', done: true });
    assert.equal(added.ok, true, JSON.stringify(added));
    const p2 = added.instance as string;
    assert.notEqual(p2, 'p1');
    let r = await call(ai, 'show_on_screen', { document: doc, instance: p2, records: [a, b], said: '여기' });
    assert.deepEqual({ ok: r.ok, error: r.error, reason: r.reason, details: r.details }, { ok: false, error: 'INVALID_INPUT', reason: 'not_in_instance', details: { records: [a, b], count: 2 } });
    assert.match(r.summary, new RegExp(`are not records of screen ${p2}`));
    // 처음 20개만 적고 모두 몇 개인지 함께 준다
    const bogus = Array.from({ length: 25 }, (_, i) => `x${i + 1}`);
    r = await call(ai, 'show_on_screen', { document: doc, records: [a, ...bogus], said: '여기' });
    assert.equal(r.reason, 'not_in_instance');
    assert.deepEqual(r.details, { records: bogus.slice(0, 20), count: 25 });
    assert.match(r.summary, /x20, \.\.\./);
    // 코어 메모는 화면의 record 가 아니다
    const memo = await call(ai, 'apply_operation', { document: doc, request_id: 'memo', base_revision: await latestOf(doc), steps: [{ op: 'core.memo.add', as: '$m', input: { text: '메모' } }], done: true });
    r = await call(ai, 'show_on_screen', { document: doc, records: [memo.ids.$m], said: '여기' });
    assert.equal(r.reason, 'not_in_instance');
    // 없는 화면, 글과 record 수
    assert.equal((await call(ai, 'show_on_screen', { document: doc, instance: 'p99', records: [a], said: '여기' })).error, 'TARGET_NOT_FOUND');
    assert.equal((await call(ai, 'show_on_screen', { document: doc, records: [], said: '여기' })).error, 'INVALID_INPUT');
    assert.equal((await call(ai, 'show_on_screen', { document: doc, records: Array.from({ length: 201 }, (_, i) => `n${i}`), said: '여기' })).error, 'RESOURCE_LIMIT');
    assert.equal((await call(ai, 'show_on_screen', { document: doc, records: [a], said: '   ' })).error, 'INVALID_INPUT');
    assert.equal((await call(ai, 'show_on_screen', { document: doc, records: [a], said: '가'.repeat(501) })).error, 'RESOURCE_LIMIT');
    // 500자는 받는다(글자 수로 잰다)
    assert.equal((await call(ai, 'show_on_screen', { document: doc, records: [a], said: '가'.repeat(500) })).ok, true);
    // 사람이 지운 화면은 보이지 않는다
    const off = await api(`/api/documents/${doc}/instance-active`, { requestId: 'off-p2', base: await latestOf(doc), instance: p2, active: false });
    assert.equal(off.body.ok, true, JSON.stringify(off.body));
    r = await call(ai, 'show_on_screen', { document: doc, instance: p2, records: [a], said: '여기' });
    assert.deepEqual({ error: r.error, reason: r.reason }, { error: 'INVALID_STATE', reason: 'instance_inactive' });
  } finally {
    await ai.close();
  }
  // 사람은 쓰지 못한다. 사람은 화면에서 고른다. 사람 키로는 MCP 세션을 열지 못하고(rawdev 2026-12-09, person-key-mcp.test.ts), 호스트 API 의
  // .../show 는 읽기만 받는다
  await assert.rejects(connect(humanKey), /This is a person's connection ID/);
  const doc = ((await api('/api/documents')).body as Array<{ id: string }>)[0].id;
  assert.equal((await api(`/api/documents/${doc}/show`, { records: ['n1'], said: '여기' })).status, 405);
});

test('show_on_screen: 작업을 연 사람이 없으면 shown 0 과 대화에서 말하라는 note 다', async () => {
  const ai = await connect();
  try {
    const { doc, a } = await work(ai, '빈 화면');
    // AI 키의 알림 연결(aic watch)은 사람의 화면이 아니다
    const watch = await listen(doc, aiKey);
    const r = await call(ai, 'show_on_screen', { document: doc, records: [a], said: '여기 보세요' });
    assert.deepEqual({ ok: r.ok, shown: r.shown, note: r.note, instance: r.instance }, { ok: true, shown: 0, note: SHOW_NOBODY_NOTE, instance: 'p1' });
    await sleep(50);
    assert.deepEqual(watch.shows(), []);
    await watch.close();
  } finally {
    await ai.close();
  }
});

test('show_on_screen: 사람의 화면에 event: show 가 가고, revision 을 만들지 않으며 커서를 바꾸지 않는다. 사람이 커서를 쥐어도 된다. 나중에 연 화면은 GET .../show 로 읽는다', async () => {
  const ai = await connect();
  try {
    const { doc, a, b } = await work(ai, '보이기');
    const screen = await listen(doc);
    const watch = await listen(doc, aiKey);
    const before = await latestOf(doc);
    assert.equal((await cursorOf(doc)).holder, null);

    const r = await call(ai, 'show_on_screen', { document: doc, records: [b, a, b], said: '  이 두 인물이\n같은 장면에 나와요  ', zoom: true });
    assert.deepEqual({ ok: r.ok, shown: r.shown, replaced: r.replaced, note: r.note }, { ok: true, shown: 1, replaced: undefined, note: undefined }, JSON.stringify(r));
    await until(() => screen.shows().length === 1, '사람의 화면에 show 알림');
    const [shown] = screen.shows();
    assert.equal(shown.id, r.showing);
    assert.match(shown.id, /^show-[0-9a-f]{12}$/);
    // 같은 record 는 한 번만, 말은 한 줄로 고친다
    assert.deepEqual({ ...shown, id: '', at: '' }, { id: '', participant: AI_ID, name: 'AI', instance: 'p1', records: [b, a], said: '이 두 인물이 같은 장면에 나와요', zoom: true, at: '' });
    assert.ok(!Number.isNaN(Date.parse(shown.at)));
    await sleep(50);
    assert.deepEqual(watch.shows(), [], 'aic watch 는 깨우지 않는다');
    // 작업은 그대로다
    assert.equal(await latestOf(doc), before, 'revision 을 만들지 않는다');
    assert.equal((await cursorOf(doc)).holder, null, '커서를 쥐지 않는다');
    // 활동에는 다른 도구처럼 적힌다
    const activity = (await api(`/api/documents/${doc}/activity`)).body.ai.find((x: { participant: string }) => x.participant === AI_ID);
    assert.equal(activity.lastCall.tool, 'show_on_screen');

    // 나중에 연 화면은 2분 안의 것을 읽는다. AI 키는 읽지 못한다
    const late = await api(`/api/documents/${doc}/show`);
    assert.deepEqual(late.body.showings.map((s: ShowNotice) => s.id), [r.showing]);
    assert.equal((await api(`/api/documents/${doc}/show`, undefined, aiKey)).status, 403);
    assert.equal((await api('/api/documents/nope/show')).body.error, 'TARGET_NOT_FOUND');

    // 사람이 [Edit] 으로 커서를 쥔 동안에도 보인다. 커서는 사람에게 그대로 있다
    assert.equal((await api(`/api/documents/${doc}/cursor`, { action: 'edit' })).body.changed, true);
    await sleep(SHOW_REPLACE_MS + 50);
    const again = await call(ai, 'show_on_screen', { document: doc, records: [a], said: '철수' });
    assert.equal(again.ok, true, JSON.stringify(again));
    await until(() => screen.shows().length === 2, '둘째 show 알림');
    assert.equal(screen.shows()[1].zoom, false, 'zoom 을 빼면 false');
    const held = await cursorOf(doc);
    assert.deepEqual({ holder: held.holder, participant: held.participant }, { holder: 'human', participant: HUMAN_ID });
    assert.equal(await latestOf(doc), before);
    await screen.close();
    await watch.close();
  } finally {
    await ai.close();
  }
});

test('show_on_screen: 1초 안에 다시 부르면 앞의 것을 바꾸기만 하고, 그 1초가 끝날 때 마지막 것 하나만 보낸다', async () => {
  const ai = await connect();
  try {
    const { doc, a, b } = await work(ai, '1초');
    const screen = await listen(doc);
    const first = await call(ai, 'show_on_screen', { document: doc, records: [a], said: 'A' });
    const second = await call(ai, 'show_on_screen', { document: doc, records: [b], said: 'B' });
    const third = await call(ai, 'show_on_screen', { document: doc, records: [a, b], said: 'C', zoom: true });
    assert.equal(first.replaced, undefined);
    assert.deepEqual([second.replaced, third.replaced, second.shown, third.shown], [true, true, 1, 1]);
    assert.match(third.note, /replaced it/);
    await until(() => screen.shows().length === 2, '1초 끝의 알림', 3000);
    await sleep(SHOW_REPLACE_MS + 200);
    assert.deepEqual(screen.shows().map((s) => s.said), ['A', 'C'], 'B 는 보내지 않는다');
    assert.equal(screen.shows()[1].id, third.showing);
    // 나중에 연 화면은 그 AI 의 마지막 것 하나만 읽는다
    assert.deepEqual((await api(`/api/documents/${doc}/show`)).body.showings.map((s: ShowNotice) => s.said), ['C']);
    await screen.close();
  } finally {
    await ai.close();
  }
});

test('show_on_screen: 원격 AI 도 쓰고, 원격 사람의 화면에도 간다. 띠에 보일 이름은 그 AI 의 이름이다', async () => {
  const local = await connect();
  try {
    const { doc, a } = await work(local, '원격');
    const mina = await api('/api/participants', { kind: 'human', name: 'Mina' });
    const helper = await api('/api/participants', { kind: 'ai', name: 'Helper' });
    const helperId = helper.body.participant.id as string;
    // 원격 참여자는 작업마다 켠 뒤에 들어온다(cursor.md 13절 10번)
    for (const id of [mina.body.participant.id, helperId]) assert.equal((await api(`/api/documents/${doc}/participants`, { participant: id, allowed: true })).body.ok, true);
    const own = await listen(doc);
    const remote = await listen(doc, mina.body.key);
    const watch = await listen(doc, aiKey);
    const ai = await connect(helper.body.key);
    try {
      const r = await call(ai, 'show_on_screen', { document: doc, records: [a], said: 'Look here' });
      assert.deepEqual({ ok: r.ok, shown: r.shown }, { ok: true, shown: 2 }, JSON.stringify(r));
      await until(() => own.shows().length === 1 && remote.shows().length === 1, '두 사람의 화면에 show 알림');
      for (const s of [own.shows()[0], remote.shows()[0]]) assert.deepEqual({ participant: s.participant, name: s.name, records: s.records, said: s.said }, { participant: helperId, name: 'Helper', records: [a], said: 'Look here' });
      await sleep(50);
      assert.deepEqual(watch.shows(), []);
      // 원격 사람도 나중에 읽는다. 원격 AI 는 읽지 못한다
      assert.deepEqual((await api(`/api/documents/${doc}/show`, undefined, mina.body.key)).body.showings.map((s: ShowNotice) => s.participant), [helperId]);
      assert.equal((await api(`/api/documents/${doc}/show`, undefined, helper.body.key)).status, 403);
      // 두 AI 의 것은 따로 둔다. 1초 제한도 AI 마다다
      const mine = await call(local, 'show_on_screen', { document: doc, records: [a], said: '여기' });
      assert.equal(mine.replaced, undefined);
      await until(() => own.shows().length === 2, '이 컴퓨터의 AI 의 show 알림');
      assert.deepEqual((await api(`/api/documents/${doc}/show`)).body.showings.map((s: ShowNotice) => s.participant), [AI_ID, helperId], '나중의 것이 앞이다');
    } finally {
      await ai.close();
      await own.close();
      await remote.close();
      await watch.close();
    }
  } finally {
    await local.close();
  }
});
