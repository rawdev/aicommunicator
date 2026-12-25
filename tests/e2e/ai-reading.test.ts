// AI 가 큰 작업을 읽을 때의 고침(032 26절). 메모 칸과 read_memos, 다른 참여자의 미반영 변경 알림, 범위 거절의 힌트,
// 조작 없이 합치기만 하기, read_changes 의 새 record id, watch 꺼짐 알림. 소설 AI 가 메모 498개 작업에서 막힌 보고에서 나왔다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { MEMO_FOUND_NOTE, MEMO_FULL_MAX, MEMO_PAGE_DEFAULT, sentences } from '../../packages/core/src/reads/reads.ts';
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

async function connect() {
  const client = new Client({ name: 'reading-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));
const api = async (p: string, body?: unknown) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
const memoSteps = (n: number, from = 1) => Array.from({ length: n }, (_, i) => ({ op: 'core.memo.add', input: { text: `분류할 메모 ${from + i}${(from + i) % 7 === 0 ? ' 바다' : ''}` } }));

test('read_concept 의 메모 칸: 50개까지는 전부, 넘으면 개수만. memos 로 고르고, json 의 memos 와 memoCount 도 같다', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '메모 많음', plugin: 'aic.story' }));
  const doc = made.documentId;
  const few = await call(ai, 'apply_operation', { document: doc, request_id: 'few', base_revision: made.revision, steps: memoSteps(MEMO_FULL_MAX) });
  assert.equal(few.ok, true, JSON.stringify(few));
  const allText = await callText(ai, 'read_concept', { document: doc });
  assert.match(allText, new RegExp(`Memo box \\(${MEMO_FULL_MAX} memos\\)`));
  assert.ok(allText.includes('분류할 메모 50'));

  const more = await call(ai, 'apply_operation', { document: doc, request_id: 'more', base_revision: few.revision, steps: memoSteps(1, 51) });
  assert.equal(more.ok, true, JSON.stringify(more));
  const countText = await callText(ai, 'read_concept', { document: doc });
  assert.match(countText, /Memo box \(51 memos\. The text is not included\. Read it page by page or search with read_memos/);
  // 메모함 칸에 메모 줄이 없다(아래 '아직 공통에 반영되지 않은 내 변경' 칸은 따로다)
  const memoSection = countText.slice(countText.indexOf('메모함 ('), countText.indexOf('아직 공통 history 에 반영되지 않은 내 변경'));
  assert.ok(!/^- \(memo/m.test(memoSection), memoSection);
  const json = await call(ai, 'read_concept', { document: doc, form: 'json' });
  assert.equal(json.memos.length, 0);
  assert.equal(json.memoCount, 51);

  const forced = await callText(ai, 'read_concept', { document: doc, memos: 'all' });
  assert.ok(forced.includes('분류할 메모 51'));
  const forcedJson = await call(ai, 'read_concept', { document: doc, form: 'json', memos: 'all' });
  assert.equal(forcedJson.memos.length, 51);
  const fewText = await callText(ai, 'read_concept', { document: doc, memos: 'count' });
  assert.match(fewText, /51 memos\. The text is not included/);
  await ai.close();
});

test('read_memos: 쪽 나누기, 단어로 찾기, id 로 고르기, 없는 id 거절', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '메모 쪽', plugin: 'aic.story' }));
  const doc = made.documentId;
  const added = await call(ai, 'apply_operation', { document: doc, request_id: 'm', base_revision: made.revision, steps: memoSteps(120) });
  assert.equal(added.ok, true, JSON.stringify(added));

  const first = await callText(ai, 'read_memos', { document: doc });
  assert.match(first, new RegExp(`^Memo box: 120 memos, number 1 to ${MEMO_PAGE_DEFAULT}`));
  assert.equal(first.split('\n').filter((l) => l.startsWith('- (')).length, MEMO_PAGE_DEFAULT);
  assert.match(first, new RegExp(`Next page: offset ${MEMO_PAGE_DEFAULT}$`));
  const last = await callText(ai, 'read_memos', { document: doc, offset: 100, limit: 50 });
  assert.match(last, /number 101 to 120/);
  assert.ok(!last.includes('Next page'));

  const sea = await callText(ai, 'read_memos', { document: doc, query: '바다 메모' });
  assert.match(sea, /of the 17 picked, number 1 to 17/);
  assert.equal(sea.split('\n').filter((l) => l.includes('바다')).length, 17);
  // 찾기는 글자 수와 맞은 곳의 짧은 글이다(rawdev 2026-12-09). 짧은 글을 그대로 core.memo.edit 의 find 에 쓴다
  assert.equal(sea.split('\n')[1], MEMO_FOUND_NOTE);
  const [, hit, piece] = /^- \((memo\d+), 11 chars\) "(분류할 메모 7 바다)"$/m.exec(sea)!;
  const edited = await call(ai, 'apply_operation', { document: doc, request_id: 'edit', base_revision: added.revision, steps: [{ op: 'core.memo.edit', input: { memo: hit, edits: [{ find: piece, replace: `${piece}와 하늘` }] } }] });
  assert.equal(edited.ok, true, JSON.stringify(edited));
  assert.equal(await callText(ai, 'read_memos', { document: doc, ids: [hit] }), `Memo box: 120 memos, of the 1 picked, number 1 to 1\n- (${hit}) 분류할 메모 7 바다와 하늘`);

  const ids = (await call(ai, 'read_concept', { document: doc, form: 'json', memos: 'all' })).memos.slice(0, 2).map((m: { id: string }) => m.id);
  const picked = await callText(ai, 'read_memos', { document: doc, ids });
  assert.match(picked, /of the 2 picked, /);
  const missing = await call(ai, 'read_memos', { document: doc, ids: ['memo9999'] });
  assert.equal(missing.error, 'TARGET_NOT_FOUND');
  await ai.close();
});

test('다른 참여자의 미반영 변경: 글 맨 위에 알리고, 범위 거절에 힌트, steps 를 비우면 합치기만 하고, read_changes 에 새 id', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '사람이 만든 장면', plugin: 'aic.story' }));
  const doc = made.documentId;

  // 사람이 화면에서 장면을 만든다. AI 의 상태에는 아직 없다
  const human = await api(`/api/documents/${doc}/operations`, { requestId: 'h-scene', base: made.revision, steps: [{ op: 'row.add', input: { list: 'scene', text: '사람의 장면' } }] });
  assert.equal(human.ok, true, JSON.stringify(human));
  const scene = human.created[0] as string;
  assert.ok(scene, JSON.stringify(human.created));

  const text = await callText(ai, 'read_concept', { document: doc });
  const head = text.split('\n').slice(0, 3).join('\n');
  assert.match(head, /Note: there are changes by other participants not yet in the shared history \(Person 1\)/);

  const refused = await call(ai, 'read_concept', { document: doc, scope: scene });
  assert.equal(refused.error, 'TARGET_NOT_FOUND');
  assert.match(refused.summary, new RegExp(`${scene} exist only in other participants' changes not yet in the shared history\\. Merge with an apply_operation whose steps are empty, then`));
  const plainMiss = await call(ai, 'read_concept', { document: doc, scope: 'r999' });
  assert.equal(plainMiss.error, 'TARGET_NOT_FOUND');
  assert.ok(!plainMiss.summary.includes('not yet in the shared history'), '정말 없는 id 에는 힌트를 붙이지 않는다');

  const changes = await callText(ai, 'read_changes', { document: doc });
  assert.match(changes, new RegExp(`New records: ${scene}\\(`));
  assert.doesNotMatch(changes, /\.\. /, '요약 끝의 마침표와 코어가 잇는 마침표가 겹치지 않는다');

  const badMerge = await call(ai, 'apply_operation', { document: doc, request_id: 'merge-bad', base_revision: await latestOf(doc), steps: [], human_words: '합쳐' });
  assert.equal(badMerge.error, 'INVALID_INPUT');
  const merged = await call(ai, 'apply_operation', { document: doc, request_id: 'merge', base_revision: await latestOf(doc), steps: [] });
  assert.equal(merged.ok, true, JSON.stringify(merged));
  assert.match(merged.summary, /^Merge only: put 1 change by other participants up to base h\d+ into the shared history/);
  const after1 = await callText(ai, 'read_concept', { document: doc, scope: scene });
  assert.ok(!after1.includes('Note: there are changes by other participants not yet in the shared history'), after1.slice(0, 200));
  assert.ok(after1.includes(scene), '합친 뒤에는 사람이 만든 장면을 범위로 읽는다');

  const nothing = await call(ai, 'apply_operation', { document: doc, request_id: 'merge-2', base_revision: merged.revision, steps: [] });
  assert.equal(nothing.ok, true);
  assert.match(nothing.summary, /^No changes to merge/);
  assert.equal(nothing.revision, merged.revision);
  await ai.close();
});

test('watch 꺼짐 알림: 켠 적이 없으면 붙이지 않고, 켰다가 꺼지면 글 응답 끝과 객체의 watch_off 에 붙인다. 켜져 있으면 없다', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '지켜보기', plugin: 'aic.story' }));
  const doc = made.documentId;
  assert.ok(!(await callText(ai, 'read_changes', { document: doc })).includes('watch is off'));

  const ctl = new AbortController();
  const res = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${aiKey}` }, signal: ctl.signal });
  const reader = res.body!.getReader();
  const pump = (async () => {
    for (;;) if ((await reader.read()).done) return;
  })().catch(() => undefined);
  const watching = async () => (await api(`/api/documents/${doc}/activity`)).ai[0].watching as boolean;
  for (let i = 0; i < 100 && !(await watching()); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(!(await callText(ai, 'read_changes', { document: doc })).includes('watch is off'), '켜져 있으면 없다');
  ctl.abort();
  await pump;
  for (let i = 0; i < 100 && (await watching()); i++) await new Promise((r) => setTimeout(r, 20));

  const text = await callText(ai, 'read_changes', { document: doc });
  assert.match(text, new RegExp(`\\n\\nNotice: watch is off \\(the last connection closed at .+\\)\\. When you finish what you are doing now, start this command in the background again \\(in PowerShell, put & at the very front\\): aic watch --document ${doc}\\nWhile it is off`));
  const obj = await call(ai, 'apply_operation', { document: doc, request_id: 'w', base_revision: made.revision, steps: [{ op: 'node.add', input: { name: '철수' } }] });
  assert.equal(obj.ok, true);
  assert.match(obj.watch_off, /^watch is off/);
  // 작업을 받지 않는 도구에는 붙이지 않는다
  assert.ok(!(await callText(ai, 'list_plugins', {})).includes('watch_off'));
  await ai.close();
});

test('watch 를 한 번도 켜지 않았으면, 지침에 명령을 넣은 코어는 연결과 작업마다 첫 작업 도구 응답에 한 번 알린다(rawdev 2026-11-18, 작업마다는 2026-12-07)', async () => {
  const st = await openStorage('sqlite::memory:');
  const auth = new Auth(st);
  await auth.ensureDefaults();
  const key = await auth.issue(AI_ID);
  const human = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  const command = 'aic watch --port 4999';
  const srv = await startCoreServer({ engine: new Engine(st, runner, plugins), auth, plugins, port: 0, watchCommand: command });
  const open = async () => {
    const c = new Client({ name: 'never-watched', version: '1.0' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${srv.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    return c;
  };
  try {
    const ai = await open();
    // 작업을 받지 않는 도구에는 붙이지 않고, 그래서 알림을 쓰지도 않는다
    assert.ok(!(await callText(ai, 'list_plugins', {})).includes('watch is not running yet'));
    const made = await choose(srv.url, human, await call(ai, 'create_document', { title: '처음', plugin: 'aic.story' }));
    const doc = made.documentId;
    const first = await callText(ai, 'read_changes', { document: doc });
    assert.match(first, new RegExp(`\\n\\nNotice: watch is not running yet for work ${doc}\\. .+ start ${command} --document ${doc} in the background`));
    // 끝날 때마다 같은 작업을 --document 로 붙여 다시 켠다(rawdev 2026-12-09). 작업마다 하나씩이라는 것은 안내문의 watch 글에 있어 짧게 줄였다(2026-12-10)
    assert.match(first, new RegExp(`--document ${doc} in the background after this step and again each time it ends`));
    assert.ok(first.slice(first.indexOf('Notice: ')).length - command.length < 320, first);
    assert.ok(!(await callText(ai, 'read_changes', { document: doc })).includes('watch is not running yet'), '같은 연결의 같은 작업에서는 한 번만');
    const obj = await call(ai, 'apply_operation', { document: doc, request_id: 'n1', base_revision: made.revision, steps: [{ op: 'node.add', input: { name: '철수' } }] });
    assert.equal(obj.watch_off, undefined);

    // 같은 연결이라도 다른 작업으로 옮기면 그 작업에서 한 번 더 알린다(rawdev 2026-12-07). aic watch 는 작업 하나를 지켜본다
    const other = (await choose(srv.url, human, await call(ai, 'create_document', { title: '둘째', plugin: 'aic.story' }))).documentId;
    const second = await callText(ai, 'read_changes', { document: other });
    assert.match(second, new RegExp(`Notice: watch is not running yet for work ${other}\\. .+ start ${command} --document ${other} in the background`));
    assert.ok(!(await callText(ai, 'read_changes', { document: other })).includes('watch is not running yet'), '둘째 작업에서도 한 번만');
    assert.ok(!(await callText(ai, 'read_changes', { document: doc })).includes('watch is not running yet'), '첫 작업으로 돌아가도 다시 알리지 않는다');
    await ai.close();

    // start_work 로 대화 번호를 알린 Codex 대화는 코어가 켠 watch 가 작업을 따라가므로 알리지 않는다
    const codex = await open();
    await call(codex, 'start_work', { client: 'codex', codex_thread: '019a0000-0000-7000-8000-000000000001' });
    assert.ok(!(await callText(codex, 'read_changes', { document: doc })).includes('watch is not running yet'), 'Codex 대화에는 없다');
    await codex.close();

    // 새 연결이면 다시 한 번. 객체 응답이면 watch_off 칸이다
    const again = await open();
    const obj2 = await call(again, 'apply_operation', { document: doc, request_id: 'n2', base_revision: obj.revision, steps: [{ op: 'node.add', input: { name: '영희' } }] });
    assert.equal(obj2.ok, true, JSON.stringify(obj2));
    assert.match(obj2.watch_off, /^watch is not running yet/);
    await again.close();
  } finally {
    await srv.close();
    await st.close();
  }
});

test('read_changes 한 줄의 조각은 마침표를 겹치지 않고 잇는다(플러그인 요약이 마침표로 끝나는 경우)', () => {
  assert.equal(sentences('대안 더함(q1): 생새우만 넣는다.', null, '새 record: o3(option)'), '대안 더함(q1): 생새우만 넣는다. 새 record: o3(option)');
  assert.equal(sentences('쪽지 더함: 글', '결과물 a1 의 b1 을 건네 조작함', ''), '쪽지 더함: 글. 결과물 a1 의 b1 을 건네 조작함');
  assert.equal(sentences('요약만 있다.'), '요약만 있다.');
});
