// AI 가 받는 글 줄이기(rawdev 2026-12-10 "가능한 줄일 수 있는 것은 모두 줄여"). 같은 연결(AI 대화 하나)에서 이미 목록으로 보인 내 변경은 다음 읽기가
// 수만 적고(read_changes 의 새 변경 줄과 "My changes left from before", read_concept 의 내 변경 칸), 새로 생긴 것만 목록으로 싣는다. since: "h1" 과 새
// 연결은 모두 싣는다. 쓰기의 답은 들여 쓰지 않은 한 줄이고 빈 칸을 싣지 않는다. 엔진과 읽기의 작업 개요 규칙은 tests/conformance/brief.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { OperationStep } from '@aic/protocol';
import { AI_ID, Auth, Engine, Generations, HUMAN_ID, Links, openStorage, Reads, Switches, type Storage } from '../../packages/core/src/index.ts';
import { buildMcpServer, withoutEmpty } from '../../packages/core/src/mcp/mcp.ts';
import { NOTES } from '../../packages/core/src/mcp/notes.ts';
import { runner, story } from '../conformance/helpers.ts';

type Json = Record<string, unknown>;
let n = 0;
const rid = () => `as-${(n += 1)}`;

async function core(): Promise<{ storage: Storage; engine: Engine; reads: Reads }> {
  const storage = await openStorage('sqlite::memory:');
  await new Auth(storage).ensureDefaults();
  const engine = new Engine(storage, runner, new Map([[story.manifest.id, story]]));
  return { storage, engine, reads: new Reads(engine) };
}

/** 메모리 안의 MCP 연결 하나. 연결마다 MCP 서버를 새로 만든다(AI 대화 하나). */
async function connect(c: { engine: Engine; reads: Reads }) {
  const links = new Links(c.engine);
  const server = buildMcpServer(c.engine, c.reads, new Generations(c.engine, c.reads), new Switches(c.engine), links, AI_ID);
  const client = new Client({ name: 'answer-size-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const text = async (name: string, args: Json = {}) => ((await client.callTool({ name, arguments: args })) as { content: Array<{ type: string; text?: string }> }).content.find((x) => x.type === 'text')?.text ?? '';
  return {
    text,
    json: async (name: string, args: Json = {}) => JSON.parse(await text(name, args)) as Json,
    close: async () => {
      await client.close();
      await server.close();
      await links.close();
    },
  };
}

const latest = (c: { storage: Storage }, doc: string) => c.storage.transaction(doc, async (t) => (await t.latestRevision())!);
async function apply(c: { engine: Engine; storage: Storage }, doc: string, who: string, steps: OperationStep[]) {
  const r = await c.engine.apply({ documentId: doc, participant: who }, { requestId: rid(), base: await latest(c, doc), steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as Extract<typeof r, { ok: true }>;
}
const node = (name: string): OperationStep[] => [{ op: 'node.add', input: { name, kind: '인물' } }];
/** read_concept 의 내 변경 목록에 오른 revision. 칸 머리 뒤의 "- hN: " 줄이다. */
const conceptListed = (text: string) => {
  const at = text.search(/\nMy (other )?changes not yet in the shared history\n/);
  if (at < 0) return [];
  const rest = text.slice(at + 1).split('\n').slice(1);
  const out: string[] = [];
  for (const line of rest) {
    const m = /^- (h\d+): /.exec(line);
    if (!m) break;
    out.push(m[1]);
  }
  return out;
};
/** read_changes 의 "My changes left from before" 목록에 오른 revision. */
const leftListed = (text: string) => {
  const at = text.search(/\nMy (other )?changes left from before\n/);
  if (at < 0) return [];
  const out: string[] = [];
  for (const line of text.slice(at + 1).split('\n').slice(1)) {
    const m = /^- (h\d+): /.exec(line);
    if (!m) break;
    out.push(m[1]);
  }
  return out;
};

test('read_changes 가 새 변경으로 보인 내 변경은 같은 연결의 read_concept 가 수만 적고, 새로 생긴 것만 목록이다. * 표시는 그대로다', async () => {
  const c = await core();
  const doc = (await c.engine.createDocument({ participant: AI_ID }, { title: '줄이기', plugin: story.manifest.id })).documentId;
  const a = await apply(c, doc, AI_ID, node('철수'));
  const b = await apply(c, doc, AI_ID, node('영희'));
  const m = await connect(c);
  try {
    // 처음 read_changes 는 모든 변경을 새 변경으로 싣는다. 내 것은 me, 아직 공통에 들지 않은 것은 * 이고 뜻은 한 줄로 적는다
    const changes = await m.text('read_changes', { document: doc });
    assert.ok(changes.includes('\n(* marks changes not in the shared history yet; me is you)\n'), changes);
    assert.match(changes, new RegExp(`\\n- ${a.revision} me \\*: [^\\n]*철수`));
    assert.match(changes, new RegExp(`\\n- ${b.revision} me \\*: [^\\n]*영희`));
    assert.doesNotMatch(changes, /Do not use this response as a base/, '기준으로 쓰지 말라는 말은 도구 설명에 있다');

    // 같은 연결의 read_concept 는 그 둘을 목록으로 다시 싣지 않고 수만 적는다. 내용의 * 표시는 그대로다
    const first = await m.text('read_concept', { document: doc });
    assert.deepEqual(conceptListed(first), []);
    assert.match(first, /\nMy changes not yet in the shared history: \d+ changes shown or counted earlier in this conversation are not listed\. They are already part of the work you read and edit, and \* marks the ones shown in this screen's content\. Do not send them again\./);
    assert.match(first, /\[철수\]\(n\d+\) \*/);
    // 빈 칸(다른 참여자의 변경, 알림, 부딪힘)은 싣지 않는다
    for (const none of ['Changes by other participants not yet in the shared history: none', 'Notices: none', 'Conflicts the person must choose: none']) assert.ok(!first.includes(none), none);
    assert.ok(first.includes('A missing section means none'));

    // 그 뒤에 생긴 내 변경만 목록에 오른다
    const c3 = await apply(c, doc, AI_ID, node('민수'));
    const second = await m.text('read_concept', { document: doc });
    assert.deepEqual(conceptListed(second), [c3.revision]);
    assert.match(second, /\nMy other changes not yet in the shared history\n/);
    // 한 번 보였으니 다음에는 그것도 수만이다
    const third = await m.text('read_concept', { document: doc });
    assert.deepEqual(conceptListed(third), []);
    const json = await m.json('read_concept', { document: doc, form: 'json' });
    assert.deepEqual([json.myPending, typeof json.pendingListed], [[], 'number']);

    // since: "h1" 은 모두 다시 보려는 것이므로 새 변경으로 모두 싣는다
    const all = await m.text('read_changes', { document: doc, since: 'h1' });
    for (const r of [a.revision, b.revision, c3.revision]) assert.match(all, new RegExp(`\\n- ${r} me \\*: `), r);
    assert.doesNotMatch(all, /shown or counted earlier in this conversation/);
  } finally {
    await m.close();
  }
  // 새 연결(새 대화)은 모두 목록으로 싣는다
  const m2 = await connect(c);
  try {
    const fresh = await m2.text('read_concept', { document: doc });
    assert.ok(conceptListed(fresh).length >= 3, fresh.slice(-800));
    assert.doesNotMatch(fresh, /shown or counted earlier in this conversation/);
  } finally {
    await m2.close();
    await c.storage.close();
  }
});

test('since 를 준 read_changes: 같은 연결의 처음에는 남은 내 변경을 목록으로, 그 뒤에는 수만 적고 그 사이에 생긴 것만 목록이다. 다시 보내지 말라는 말은 그대로다', async () => {
  const c = await core();
  const doc = (await c.engine.createDocument({ participant: AI_ID }, { title: '남은 변경', plugin: story.manifest.id })).documentId;
  const a = await apply(c, doc, AI_ID, node('철수'));
  const b = await apply(c, doc, AI_ID, node('영희'));
  const m = await connect(c);
  try {
    const at = await latest(c, doc);
    const first = await m.text('read_changes', { document: doc, since: at });
    assert.deepEqual(leftListed(first), [a.revision, b.revision].filter((r) => Number(r.slice(1)) > 1));
    assert.match(first, /\nMy changes left from before\n/);
    assert.doesNotMatch(first, /shown or counted earlier in this conversation/);

    // 같은 since 로 다시 부르면 같은 목록을 싣지 않고 수만 적는다
    const again = await m.text('read_changes', { document: doc, since: at });
    assert.deepEqual(leftListed(again), []);
    assert.match(again, /\nMy changes left from before: \d+ changes shown or counted earlier in this conversation, not in the shared history yet\. read_concept already shows the content with them, so do not make them again\. Give since: "h1" to list them\./);

    // 그 사이에 생긴 내 변경은 since 뒤의 새 변경이다. 그것도 한 번 보인 뒤에는 남은 변경의 수에 든다
    const c3 = await apply(c, doc, AI_ID, node('민수'));
    const withNew = await m.text('read_changes', { document: doc, since: at });
    assert.match(withNew, new RegExp(`\\n- ${c3.revision} me \\*: `));
    const after = await latest(c, doc);
    const later = await m.text('read_changes', { document: doc, since: after });
    assert.deepEqual(leftListed(later), []);
    assert.match(later, /My changes left from before: \d+ changes shown or counted earlier in this conversation/);
  } finally {
    await m.close();
  }
  // 다른 연결은 그 연결에서 처음이므로 목록으로 싣는다
  const m2 = await connect(c);
  try {
    const other = await m2.text('read_changes', { document: doc, since: await latest(c, doc) });
    assert.ok(leftListed(other).length >= 3, other);
  } finally {
    await m2.close();
    await c.storage.close();
  }
});

test('쓰기의 답: 들여 쓰지 않은 한 줄이고 빈 ids, merged, others_pending, notices, conflicts 를 싣지 않는다. 다른 참여자의 변경이 있으면 싣는다', async () => {
  const c = await core();
  const doc = (await c.engine.createDocument({ participant: AI_ID }, { title: '쓰기', plugin: story.manifest.id })).documentId;
  const m = await connect(c);
  try {
    const plain = await m.text('apply_operation', { document: doc, request_id: rid(), base_revision: await latest(c, doc), steps: node('철수') });
    assert.ok(!plain.includes('\n'), '한 줄이다');
    const r = JSON.parse(plain) as Json;
    assert.equal(r.ok, true, plain);
    for (const k of ['ids', 'merged', 'others_pending', 'notices', 'conflicts']) assert.equal(k in r, false, k);
    assert.ok(Array.isArray(r.created) && typeof r.revision === 'string');
    // 새 이름을 주면 ids 가 있다
    const named = (await m.json('apply_operation', { document: doc, request_id: rid(), base_revision: r.revision, steps: [{ op: 'node.add', as: '$y', input: { name: '영희' } }] })) as { ids?: Json };
    assert.equal(typeof named.ids?.$y, 'string');
    // 사람의 변경을 합친 답에는 merged 가 그대로 있다
    await apply(c, doc, HUMAN_ID, node('사람의 인물'));
    const merging = (await m.json('apply_operation', { document: doc, request_id: rid(), base_revision: await latest(c, doc), steps: node('민수') })) as Json;
    assert.equal(typeof merging.merged, 'object', JSON.stringify(merging));
    assert.notEqual(merging.merged, null);
  } finally {
    await m.close();
    await c.storage.close();
  }
  // 빈 것만 뺀다. 든 것이 있는 칸은 그대로다
  const full = { ok: true, ids: { $a: 'n1' }, merged: { revision: 'h3' }, others_pending: [{ revision: 'h4' }], notices: [{ kind: 'x' }], conflicts: [{ id: 'c1' }], created: [] };
  assert.deepEqual(withoutEmpty(full), full);
  assert.deepEqual(withoutEmpty({ ok: true, ids: {}, merged: null, others_pending: [], notices: [], conflicts: [], created: [] }), { ok: true, created: [] });
  // 응답 맥락(others_pending)이 없는 답은 그대로다
  const listing = { ok: true, notices: [], conflicts: [] };
  assert.equal(withoutEmpty(listing), listing);
});

test('작업 개요 때문에 수로 적은 내 변경도 그 연결에서 보인 것이다. since 를 준 다음 read_changes 는 그것을 다시 목록으로 싣지 않고, since: "h1" 은 모두 싣는다', async () => {
  const c = await core();
  const doc = (await c.engine.createDocument({ participant: AI_ID }, { title: '개요', plugin: story.manifest.id })).documentId;
  const a = await apply(c, doc, AI_ID, node('철수'));
  const b = await apply(c, doc, AI_ID, node('영희'));
  const brief = await apply(c, doc, AI_ID, [{ op: 'core.brief.set', input: { text: '인물 둘을 더한 작업이다. 다음에는 장면을 쓴다.' } }]);
  const d = await apply(c, doc, AI_ID, node('민수'));
  const early = [a.revision, b.revision].filter((r) => Number(r.slice(1)) > 1);
  // read_changes(since 없음)가 작업 개요를 싣고 그 앞의 내 변경은 수만 적는다
  const m = await connect(c);
  try {
    const first = await m.text('read_changes', { document: doc });
    assert.match(first, new RegExp(`My changes left from before: ${early.length} changes? up to ${brief.revision}, not in the shared history yet`));
    assert.match(first, new RegExp(`\\n- ${d.revision} me \\*: `));
    // since 를 준 다음 읽기는 그것을 목록에 다시 싣지 않는다. 작업 개요를 쓴 revision 은 수에 들지 않았으므로 한 번 목록에 오른다
    const next = await m.text('read_changes', { document: doc, since: await latest(c, doc) });
    for (const r of early) assert.ok(!leftListed(next).includes(r), `${r}: ${next}`);
    assert.deepEqual(leftListed(next), [brief.revision]);
    assert.match(next, new RegExp(`My changes left from before: ${early.length + 1} changes shown or counted earlier in this conversation`));
    // since: "h1" 은 모두 싣는다
    const all = await m.text('read_changes', { document: doc, since: 'h1' });
    for (const r of [...early, brief.revision, d.revision]) assert.match(all, new RegExp(`\\n- ${r} me \\*: `), r);
  } finally {
    await m.close();
  }
  // read_concept 가 작업 개요로 수만 적은 것도 같다
  const m2 = await connect(c);
  try {
    const concept = await m2.text('read_concept', { document: doc });
    assert.match(concept, new RegExp(`My changes not yet in the shared history: ${early.length} changes? up to ${brief.revision} are not listed`));
    const json = await m2.json('read_concept', { document: doc, form: 'json' });
    assert.equal('countedPending' in json, false, 'AI 에게 주는 JSON 에는 수로 적은 revision 목록을 싣지 않는다');
    const next = await m2.text('read_changes', { document: doc, since: await latest(c, doc) });
    for (const r of early) assert.ok(!leftListed(next).includes(r), `${r}: ${next}`);
  } finally {
    await m2.close();
    await c.storage.close();
  }
});

test('read_changes: 다른 참여자의 이름은 따옴표 안이다. 이름이 me 인 사람의 아직 공통에 들지 않은 변경도 내 변경(me)과 섞이지 않고 다른 참여자의 변경 안내가 붙는다', async () => {
  const storage = await openStorage('sqlite::memory:');
  // 이 컴퓨터의 사람 이름을 me 로 둔다. 이름은 제어 문자만 빼고 무엇이든 될 수 있다
  await storage.ensureParticipants([{ id: HUMAN_ID, kind: 'human', name: 'me' }]);
  await new Auth(storage).ensureDefaults();
  assert.equal((await storage.participant(HUMAN_ID))?.name, 'me');
  const engine = new Engine(storage, runner, new Map([[story.manifest.id, story]]));
  const c = { storage, engine, reads: new Reads(engine) };
  const doc = (await engine.createDocument({ participant: AI_ID }, { title: '이름', plugin: story.manifest.id })).documentId;
  const mine = await apply(c, doc, AI_ID, node('철수'));
  const theirs = await apply(c, doc, HUMAN_ID, node('사람의 인물'));
  const m = await connect(c);
  try {
    const text = await m.text('read_changes', { document: doc });
    // 사람이 조작했으므로 그 사람이 본 내 변경은 공통에 들었다
    assert.match(text, new RegExp(`\\n- ${mine.revision} me: `));
    assert.match(text, new RegExp(`\\n- ${theirs.revision} "me" \\*: `));
    assert.ok(text.includes(NOTES.othersPending), text.slice(-1500));
  } finally {
    await m.close();
    await storage.close();
  }
});
