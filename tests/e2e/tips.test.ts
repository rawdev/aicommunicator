// 화면의 팁(rawdev 2026-11-26). AI 가 MCP 도구의 tip 칸에 적은 한 줄을 코어가 메모리에 두고, 작업에 매이지 않는 알림 연결에 event: tips 를
// 보내고, 화면이 GET /api/tips 로 읽는다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { TIP_MAX, TIPS_KEPT, Tips, tipLine } from '../../packages/core/src/activity/tips.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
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
async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, what: string, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`기다리다 끝남: ${what}`);
    await sleep(30);
  }
}

async function connect(key = aiKey) {
  const client = new Client({ name: 'tips-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));
const api = async (p: string, key = humanKey) => (await fetch(`${server.url}${p}`, { headers: { authorization: `Bearer ${key}` } })).json();
const tipsOf = async (key = humanKey) => {
  const r = (await api('/api/tips', key)) as { ok: boolean; tips: Array<{ text: string; at: string }> };
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.tips;
};

/** 작업에 매이지 않는 알림 연결을 열고 받은 글을 모은다. */
async function openGlobalEvents(key = humanKey) {
  const ctl = new AbortController();
  const res = await fetch(`${server.url}/api/events`, { headers: { authorization: `Bearer ${key}` }, signal: ctl.signal });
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
    count: () => state.text.split('event: tips\n').length - 1,
    close: async () => {
      ctl.abort();
      await pump;
    },
  };
}

test('Tips: 한 줄로 모으고 120자에서 자르며, 빈 글은 버리고, 같은 글은 시각만 새로 해 앞으로 옮기고, 20개까지 둔다', () => {
  let clock = 0;
  let changed = 0;
  const tips = new Tips(
    () => (changed += 1),
    () => `2026-11-26T00:00:${String(clock++).padStart(2, '0')}.000Z`,
  );
  assert.equal(tipLine(undefined), null);
  assert.equal(tipLine('  \n\t '), null);
  assert.equal(tipLine('  마인드맵을\n  더해 보세요\r\n '), '마인드맵을 더해 보세요');
  assert.equal([...tipLine('가'.repeat(TIP_MAX + 30))!].length, TIP_MAX);
  // 코드 포인트로 자른다(그림 문자가 반으로 갈리지 않는다)
  assert.equal(tipLine('😀'.repeat(TIP_MAX + 1)), '😀'.repeat(TIP_MAX));

  assert.equal(tips.add('   '), false);
  assert.equal(changed, 0, '빈 글은 알리지 않는다');
  assert.equal(tips.add('첫째'), true);
  assert.equal(tips.add('둘째'), true);
  assert.deepEqual(tips.view().map((t) => t.text), ['둘째', '첫째'], '최근 것이 앞');
  const before = tips.view().find((t) => t.text === '첫째')!.at;
  assert.equal(tips.add(' 첫째\n'), true, '모은 뒤 같으면 같은 글이다');
  const view = tips.view();
  assert.deepEqual(view.map((t) => t.text), ['첫째', '둘째'], '같은 글은 앞으로 옮기고 하나만 둔다');
  assert.ok(view[0].at > before, '시각을 새로 한다');
  assert.equal(changed, 3);

  for (let i = 0; i < TIPS_KEPT + 5; i++) tips.add(`팁 ${i}`);
  const all = tips.view();
  assert.equal(all.length, TIPS_KEPT);
  assert.equal(all[0].text, `팁 ${TIPS_KEPT + 4}`);
  assert.equal(all.at(-1)!.text, '팁 5', '오래된 것을 버린다');
  // 돌려준 목록을 고쳐도 코어의 목록은 그대로다
  all[0].text = '바꿈';
  assert.equal(tips.view()[0].text, `팁 ${TIPS_KEPT + 4}`);
});

test('MCP 의 tip: AI 키로 적으면 GET /api/tips 에 들고 event: tips 를 보낸다. 사람 키로는 적지 못한다. 작업이 없는 도구도 받는다', async () => {
  const screen = await openGlobalEvents();
  const ai = await connect();
  try {
    assert.deepEqual(await tipsOf(), [], '처음에는 비어 있다');
    // 작업이 없는 도구
    await callText(ai, 'list_documents', { tip: '  AI 에게 이 작업에 맞는\n플러그인을 물어보세요  ' });
    let list = await tipsOf();
    assert.deepEqual(list.map((t) => t.text), ['AI 에게 이 작업에 맞는 플러그인을 물어보세요']);
    assert.ok(!Number.isNaN(Date.parse(list[0].at)));
    await waitFor(() => screen.count() >= 1, '팁 알림');
    assert.match(screen.state.text, /event: tips\ndata: -\n\n/);

    // 작업을 받는 도구. tip 은 도구의 동작과 요청의 같음 검사, 저장에 들지 않는다
    const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '팁', tip: '이름을 바꾸려면 AI 에게 말하세요' }));
    const doc = made.documentId;
    const first = await call(ai, 'apply_operation', { document: doc, request_id: 'tip-1', base_revision: made.revision, steps: [{ op: 'node.add', input: { name: '철수' } }], tip: `마인드맵을 더해 달라고 해 보세요 ${'가'.repeat(200)}` });
    assert.equal(first.ok, true, JSON.stringify(first));
    const again = await call(ai, 'apply_operation', { document: doc, request_id: 'tip-1', base_revision: made.revision, steps: [{ op: 'node.add', input: { name: '철수' } }], tip: '다른 팁' });
    assert.equal(again.revision, first.revision, 'tip 만 다르면 같은 요청이다');
    const history = await api(`/api/documents/${doc}/history?at=${first.revision}`);
    assert.ok(!JSON.stringify(history).includes('마인드맵을 더해'), '저장된 revision 에 tip 이 없다');
    list = await tipsOf();
    assert.deepEqual(list.map((t) => t.text.slice(0, 20)), ['다른 팁', '마인드맵을 더해 달라고 해 보세요 가가', '이름을 바꾸려면 AI 에게 말하세요', 'AI 에게 이 작업에 맞는 플러그인을'].map((s) => s.slice(0, 20)));
    assert.equal([...list[1].text].length, TIP_MAX, '120자에서 자른다');

    // 빈 팁은 버리고 알리지 않는다
    const count = screen.count();
    await callText(ai, 'read_concept', { document: doc, tip: ' \n ' });
    await sleep(100);
    assert.equal((await tipsOf()).length, 4);
    assert.equal(screen.count(), count);

    // 같은 글이 다시 오면 앞으로 옮긴다
    await callText(ai, 'read_changes', { document: doc, tip: 'AI 에게 이 작업에 맞는 플러그인을 물어보세요' });
    list = await tipsOf();
    assert.equal(list.length, 4);
    assert.equal(list[0].text, 'AI 에게 이 작업에 맞는 플러그인을 물어보세요');
    await waitFor(() => screen.count() > count, '같은 글의 알림');

    // 사람은 팁을 적지 못한다. 사람 키로는 MCP 세션을 열지 못하므로(rawdev 2026-12-09, person-key-mcp.test.ts) tip 칸에 닿지 않고, 팁 목록도
    // 알림도 그대로다
    const before = await tipsOf();
    const heard = screen.count();
    await assert.rejects(connect(humanKey), /This is a person's connection ID/);
    await sleep(100);
    assert.deepEqual(await tipsOf(), before);
    assert.equal(screen.count(), heard);
    // AI 키로 읽어도 된다
    assert.deepEqual(await tipsOf(aiKey), await tipsOf());
  } finally {
    await ai.close();
    await screen.close();
  }
});

test('MCP: 모든 도구에 tip 칸이 있다(새 도구가 생겨도 빠지지 않는다). GUIDE 에 tip 의 한 줄이 있다', async () => {
  const ai = await connect();
  try {
    const tools = (await ai.listTools()).tools;
    assert.ok(tools.length >= 29, String(tools.length));
    const props = (t: (typeof tools)[number]) => (t.inputSchema.properties ?? {}) as Record<string, { type?: string; description?: string }>;
    assert.deepEqual(tools.filter((t) => !props(t).tip).map((t) => t.name), []);
    for (const t of tools) {
      assert.equal(props(t).tip.type, 'string', t.name);
      assert.match(props(t).tip.description ?? '', /It appears on the person's AIC screen while they wait\. Plain text, no links\. Put one in your first request that changes the work in each turn, and in start_work/, t.name);
      assert.ok(!(t.inputSchema.required ?? []).includes('tip'), `${t.name} 의 tip 은 선택 칸이다`);
    }
    // 실제로 써 보니 "가끔" 이라는 안내로는 AI 가 팁을 넣지 않았다(2026-11-26). 언제 넣는지 정해 둔다
    const guide = ai.getInstructions() ?? '';
    // 안내문을 늘 필요한 것만 남기며 짧게 줄였다(draft_guide_split.md 부록 A)
    assert.match(guide, /In each turn where you change the work, put one tip in the tip field of your first request that changes it, and one in start_work: one line in the person's language on something they could ask you next, without links or commands, not repeated in this conversation\./);
    // AI 가 처음 읽는 start_work 의 next 에도 한 줄 있다
    const started = JSON.parse(((await ai.callTool({ name: 'start_work', arguments: { client: 'other' } })) as { content: Array<{ text: string }> }).content[0].text) as { next: string };
    assert.match(started.next, /put one line of tip for the person in the tip field of the first change request of that turn \(apply_operation and the like\)/);
  } finally {
    await ai.close();
  }
});
