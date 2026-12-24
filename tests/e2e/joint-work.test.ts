// 함께 작업(joint-work.md)을 실제 코어와 MCP 연결과 HTTP 로 지난다. 만들고 확인하고 끝내기, 화면을 바꾸는 모든 도구의 거절, 커서, 다시 켜기, 플러그인이 받는 사실을 본다.
// 차례와 시간과 경로의 규칙은 packages/core/src/turns/joint.test.ts 가 가짜 시계로 본다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallContext } from '@aic/plugin-sdk';
import { AI_ID, AicError, Auth, Engine, fixedConnections, HUMAN_ID, Links, openStorage } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { PluginRunner } from '../../packages/core/src/runner/runner.ts';
import { CursorSetting } from '../../packages/core/src/settings/cursor.ts';
import { startCore, type RunningCore } from '../../packages/core/src/start.ts';
import type { JointWant } from '../../packages/core/src/turns/joint.ts';
import { runner, story } from '../conformance/helpers.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';
import { choose } from './start-helper.ts';

process.env.AIC_NO_BROWSER = '1';
const packages = path.resolve(import.meta.dirname, '../../packages');
const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const RUN = 'npm test';

type Call = (tool: string, args: Record<string, unknown>) => Promise<any>;

/** 시험의 코어 하나와, 화면 셋(p1 토론, p2 다른 기록, p3 마크다운)이 있는 작업. work 는 고칠 폴더다. */
async function stage(t: TestContext) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-joint-e2e-')));
  const data = path.join(root, 'data');
  const work = path.join(root, 'work');
  for (const d of [data, work]) fs.mkdirSync(d);
  new CursorSetting({ data }).set(false);
  let core: RunningCore;
  const clients = new Set<Client>();
  const watches = new Set<AbortController>();
  const boot = async () => {
    core = await startCore({
      port: 0, data, language: 'ko', pluginDirs: [packages], watchCommand: 'aic-test watch', openScreen: () => true, log: () => {}, error: () => {},
      titleFolders: { claude: path.join(data, 'apps', 'claude'), codex: path.join(data, 'apps', 'codex') },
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
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const http = async (p: string, body?: unknown, key = core.keys.human) => {
    const res = await fetch(core.url + p, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, ...((await res.json()) as any) };
  };
  const claude = async (n: number): Promise<Call> => {
    const client = new Client({ name: 'claude-code', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}`, 'x-aic-chat': uuid(n) } } }));
    clients.add(client);
    return async (tool, args) => {
      const r = (await client.callTool({ name: tool, arguments: args })) as { content: Array<{ text?: string }> };
      const text = r.content.map((c) => c.text ?? '').join('\n');
      return text.startsWith('{') ? JSON.parse(text) : { text };
    };
  };
  const watch = async (doc: string, n: number) => {
    const stop = new AbortController();
    watches.add(stop);
    const res = await fetch(`${core.url}/api/documents/${doc}/events?chat=${uuid(n)}`, { headers: { authorization: `Bearer ${core.keys.ai}` }, signal: stop.signal });
    const reader = res.body!.getReader();
    void (async () => { while (!(await reader.read()).done); })().catch(() => undefined);
  };
  const latest = async (doc: string) => (await http(`/api/documents/${doc}/instances`)).latest as string;
  const holder = async (doc: string) => (await http(`/api/documents/${doc}/instances`)).cursor?.holder ?? null;
  const turns = async (doc: string) => (await http(`/api/documents/${doc}/turns`)).turns;
  const act = async (doc: string, action: string, more: Record<string, unknown> = {}) => {
    const v = await turns(doc);
    return http(`/api/documents/${doc}/turns`, { action, id: v.id, seen: v.seen, ...more });
  };
  const waiting = async (doc: string, n: number) => (await http(`/api/documents/${doc}/waiting?chat=${uuid(n)}`, undefined, core.keys.ai)).turn;
  return { root, data, work, boot, down, http, claude, watch, latest, holder, turns, act, waiting, get core() { return core; } };
}
type Stage = Awaited<ReturnType<typeof stage>>;

let seq = 0;
const rid = () => `j-${(seq += 1)}`;
const text = (title = '글') => [{ op: 'log.add', input: { title, decided: '정한 것' } }];
const ok = (r: any) => (assert.equal(r.ok, true, JSON.stringify(r)), r);
const no = (r: any, reason: string) => (assert.deepEqual([r.ok, r.reason], [false, reason], JSON.stringify(r)), r.summary as string);
/** 토론 화면에 turn 과 함께 쓴다. */
const say = async (s: Stage, who: Call, doc: string, turn: unknown, o: { steps?: unknown[]; base?: string; instance?: string } = {}) =>
  who('apply_operation', { document: doc, request_id: rid(), base_revision: o.base ?? (await s.latest(doc)), steps: o.steps ?? text(), ...(o.instance ? { instance: o.instance } : {}), turn });
/** 화면 하나를 turn 없이 바꾼다. */
const edit = async (s: Stage, who: Call, doc: string, instance = 'p2') => who('apply_operation', { document: doc, request_id: rid(), base_revision: await s.latest(doc), instance, steps: text('다른 화면'), done: true });

/** 진행 대화(1)와 참가자들(2부터)이 시작한 함께 작업. 처음 차례는 첫 참가자가 받는다. */
async function running(s: Stage, make: unknown, names = ['만듦', '확인']) {
  const lead = await s.claude(1);
  const doc = (await choose(s.core.url, s.core.keys.human, await lead('create_document', { title: '함께', plugin: 'aic.process-log' }))).documentId as string;
  for (const p of ['aic.process-log', 'aic.markdown']) ok(await lead('add_instance', { document: doc, request_id: rid(), base_revision: await s.latest(doc), package: p }));
  await s.watch(doc, 1);
  const asked = ok(await say(s, lead, doc, { do: 'ask', topic: '비밀 주제', after: 'new', words: ['처음 말씀'], members: names, to: [names[0]], rounds: 5, ...(make === undefined ? {} : { make }) }));
  const members: Call[] = [];
  for (const [i, m] of ((await s.turns(doc)).members as any[]).entries()) {
    const who = await s.claude(i + 2);
    members.push(who);
    ok(await say(s, who, doc, { do: 'join', as: /as:"([^"]+)"/.exec(m.pasteLine)![1] }, { steps: [] }));
    await s.watch(doc, i + 2);
  }
  for (let i = 0; i < 100 && !(await s.turns(doc)).startable; i += 1) await new Promise((r) => setTimeout(r, 30));
  const start = async (more: Record<string, unknown> = { make: true }) => s.act(doc, 'start', more);
  return { doc, lead, members, asked, start };
}

test('한 번 끝까지: 요청, 옛 화면의 거절, 만들기, 확인, 끝. 플러그인이 받는 사실과 화면의 칸과 다음 토론의 맥락', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const seen: CallContext[] = [];
  const real = PluginRunner.prototype.call;
  PluginRunner.prototype.call = function (this: PluginRunner, ...args: Parameters<typeof real>) {
    if (args[1] === 'plan') seen.push((args[2] as unknown[]).at(-1) as CallContext);
    return real.apply(this, args);
  } as typeof real;
  t.after(() => { PluginRunner.prototype.call = real; });
  const { doc, lead, members: [maker, checker], asked, start } = await running(s, { folder: s.work, commands: [RUN] });
  assert.match(asked.turn.note, /This is a joint work: tell your user which folder/);
  assert.deepEqual((await s.turns(doc)).make, { folder: s.work, git: false, commands: [RUN], change: 0, checked: false, task: null });
  assert.equal((await start({})).reason, 'turn_make_unseen');
  assert.equal((await s.http(`/api/documents/${doc}/turns`, { action: 'start', make: true }, s.core.keys.ai)).reason, 'person_only');
  assert.equal((await start()).turns.state, 'running');

  assert.deepEqual((await s.waiting(doc, 2)).make, { folder: s.work, commands: [RUN], task: 'make', change: 0 });
  const read = (await maker('read_changes', { document: doc })).text as string;
  const at = (x: string) => (assert.ok(read.includes(x), `${x}\n${read}`), read.indexOf(x));
  assert.ok(at('Joint work, kept by AIC.') < at('What your user wants from this discussion'), '블록이 사용자의 말보다 앞이다');
  at(`- Edit files in ${s.work} and below it`);
  at('What is allowed is only what the block "Joint work" says');
  fs.mkdirSync(path.join(s.work, 'src'));
  fs.writeFileSync(path.join(s.work, 'src', 'a.ts'), '1');
  no(await say(s, maker, doc, { do: 'answer' }), 'turn_needs_changed');
  ok(await say(s, maker, doc, { do: 'answer', changed: ['src/a.ts'], ran: [{ command: RUN, exit: 0 }] }));
  assert.deepEqual(seen.at(-1)!.turn, { do: 'answer', made: { change: 1, files: ['src/a.ts'], ran: [{ command: RUN, exit: 0 }] } });
  const block = (await lead('read_changes', { document: doc })).text as string;
  assert.match(block, /Change 1 was made by "만듦": src\/a\.ts/);
  assert.match(block, /Not done yet, before you can finish:\n- No other chat has checked change 1/);
  const summary = no(await say(s, lead, doc, { do: 'finish', changed: [], result: { answer: '결론' } }), 'turn_unchecked');
  assert.match(summary, /No other chat has checked change 1/);
  ok(await say(s, lead, doc, { do: 'give', to: ['확인'], task: 'check', changed: [] }));
  ok(await say(s, checker, doc, { do: 'answer', check: 'ok' }));
  assert.deepEqual(seen.at(-1)!.turn, { do: 'answer', made: { check: 'ok', of: 1 } });
  ok(await say(s, lead, doc, { do: 'finish', changed: [], result: { answer: '결론', unchecked: '윈도우만 보았다' } }));
  const v = await s.turns(doc);
  assert.deepEqual([v.make.change, v.make.outcome], [1, 'open']);
  for (let i = 1; i <= 3; i += 1) assert.ok(!JSON.stringify(v).includes(uuid(i)));
  // 이어 가는 다음 토론은 확인하지 못한 것을 안다
  const memos = (await lead('read_memos', { document: doc, ids: [(await s.http(`/api/documents/${doc}/turns?talks=1`)).talks[0].id] })).text as string;
  assert.match(memos, /It was a joint work: 1 change, not everything checked/);
  assert.match(memos, /Not checked, in the words of the leading chat: 윈도우만 보았다/);
  assert.match((await lead('read_tool_guide', { tools: ['joint_work'] })).text, /A joint work is a discussion in which the chats also make something/);
});

for (const cursorOn of [true, false]) {
  test(`화면을 바꾸는 도구: 확인하는 차례와 차례가 없는 대화는 어느 것으로도 바꾸지 못한다(커서 ${cursorOn ? '켬' : '끔'})`, { timeout: 120_000 }, async (t) => {
    const setting = process.env.AIC_CURSOR;
    if (!cursorOn) process.env.AIC_CURSOR = 'off';
    t.after(() => { if (setting === undefined) delete process.env.AIC_CURSOR; else process.env.AIC_CURSOR = setting; });
    const s = await stage(t);
    const { doc, lead, members: [maker, checker], start } = await running(s, {});
    ok(await s.http(`/api/documents/${doc}/folder`, { path: s.work }));
    // 파일에 이어진 화면 p3 과 뺀 화면 p4
    fs.writeFileSync(path.join(s.work, 'n.md'), '# A\n');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(s.work, 'n.md'), past, past);
    ok(await lead('sync_file', { document: doc, instance: 'p3', path: 'n.md', done: true }));
    ok(await lead('add_instance', { document: doc, request_id: rid(), base_revision: await s.latest(doc), package: 'aic.process-log', done: true }));
    ok(await lead('remove_instance', { document: doc, request_id: rid(), base_revision: await s.latest(doc), instances: ['p4'], done: true }));
    ok(await edit(s, lead, doc));
    const old = await s.latest(doc);
    ok(await edit(s, lead, doc));
    const out = await lead('export_data', { document: doc, instance: 'p2' });
    assert.ok(out.data, JSON.stringify(out));
    assert.equal((await start()).turns.state, 'running');

    const ways = async (who: Call): Promise<Record<string, any>> => {
      const base = { document: doc, base_revision: await s.latest(doc) };
      const r: Record<string, any> = {};
      const file = fs.readFileSync(path.join(s.work, 'n.md'), 'utf8');
      r.apply = await edit(s, who, doc);
      r.import = await who('import_data', { ...base, request_id: rid(), instance: 'p2', data: out.data });
      r.restore = await who('restore', { ...base, request_id: rid(), to_revision: old });
      r.add = await who('add_instance', { ...base, request_id: rid(), package: 'aic.process-log' });
      r.rename = await who('rename_instance', { ...base, request_id: rid(), instance: 'p2', title: '새 이름' });
      r.remove = await who('remove_instance', { ...base, request_id: rid(), instances: ['p2'] });
      r.back = await who('restore_instance', { ...base, request_id: rid(), instance: 'p4' });
      // 파일에서 화면으로, 화면에서 파일로
      fs.writeFileSync(path.join(s.work, 'n.md'), `${file}\n더`);
      fs.utimesSync(path.join(s.work, 'n.md'), past, past);
      r.syncIn = await who('sync_file', { document: doc, instance: 'p3' });
      fs.writeFileSync(path.join(s.work, 'n.md'), file);
      return r;
    };
    const before = await s.latest(doc);
    for (const [who, reason] of [[checker, 'turn_not_yours'], [lead, 'turn_not_yours']] as const) {
      for (const [name, r] of Object.entries(await ways(who))) assert.deepEqual([name, r.ok, r.reason], [name, false, reason], JSON.stringify(r));
      assert.equal(no(await who('propose_switch', { document: doc, request_id: rid(), base_revision: before, to: 'p2' }), 'turn_outside').includes('no screen switch'), true);
    }
    assert.equal(await s.latest(doc), before);
    // 메모는 화면이 아니다. 들지 않은 대화와 사람은 막지 않는다
    ok(await checker('apply_operation', { document: doc, request_id: rid(), base_revision: before, steps: [{ op: 'core.memo.add', input: { text: '메모' } }] }));

    // 만드는 차례는 화면을 바꾸고, 답하면 커서를 돌려준다. 진행 대화는 read_changes 의 기준으로 쓴다
    ok(await edit(s, maker, doc));
    const changed = await maker('apply_operation', { document: doc, request_id: rid(), base_revision: await s.latest(doc), instance: 'p2', steps: text() });
    ok(changed);
    if (cursorOn) assert.equal(await s.holder(doc), 'ai');
    no(await say(s, maker, doc, { do: 'answer' }, { instance: 'p2' }), 'turn_wrong_screen');
    ok(await say(s, maker, doc, { do: 'answer' }));
    if (cursorOn) assert.equal(await s.holder(doc), null);
    assert.equal((await s.turns(doc)).make.change, 1);
    const base = /"?(?:latest|base|revision)"?:? ?"?(h\d+)/.exec((await lead('read_changes', { document: doc })).text)?.[1];
    assert.ok(base);
    ok(await say(s, lead, doc, { do: 'give', to: ['확인'], task: 'check' }));
    for (const [name, r] of Object.entries(await ways(checker))) assert.deepEqual([name, r.reason], [name, 'turn_check_only'], JSON.stringify(r));
    no(await say(s, checker, doc, { do: 'answer', check: 'ok' }, { instance: 'p2' }), 'turn_wrong_screen');
    ok(await say(s, checker, doc, { do: 'answer', check: 'ok' }));

    // 진행 대화는 자기 차례에 모두 할 수 있다. 밖의 대화가 바꾸면 확인은 옛것이다
    for (const [name, r] of Object.entries(await ways(lead))) assert.ok(!String(r.reason ?? '').startsWith('turn_'), `${name} ${JSON.stringify(r)}`);
    ok(await say(s, lead, doc, { do: 'give', to: ['확인'], task: 'check' }));
    ok(await say(s, checker, doc, { do: 'answer', check: 'ok' }));
    assert.equal((await s.turns(doc)).make.checked, true);
    const outside = await s.claude(9);
    ok(await outside('rename_instance', { document: doc, request_id: rid(), base_revision: await s.latest(doc), instance: 'p2', title: '밖에서 고친 이름' }));
    no(await say(s, lead, doc, { do: 'finish', result: { answer: '결론' } }), 'turn_unchecked');
  });
}

test('화면에서 파일로 쓰기는 고칠 차례에 허락한 폴더 안에만 되고, 부딪힘 풀기도 고칠 차례에만 된다', { timeout: 120_000 }, async (t) => {
  let engine: Engine | null = null;
  const real = Engine.prototype.requireJoint;
  Engine.prototype.requireJoint = function (this: Engine, ...args: Parameters<typeof real>) {
    engine = this;
    return real.apply(this, args);
  };
  t.after(() => { Engine.prototype.requireJoint = real; });
  /** n.md 에 이어지고 화면만 고친 p3 이 있는, 시작한 함께 작업. */
  const linked = async (make: (work: string) => unknown) => {
    const s = await stage(t);
    const r = await running(s, make(s.work));
    ok(await s.http(`/api/documents/${r.doc}/folder`, { path: s.work }));
    const file = path.join(s.work, 'n.md');
    fs.writeFileSync(file, '# A\n');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(file, past, past);
    ok(await r.lead('sync_file', { document: r.doc, instance: 'p3', path: 'n.md', done: true }));
    ok(await r.lead('apply_operation', { document: r.doc, request_id: rid(), base_revision: await s.latest(r.doc), instance: 'p3', steps: [{ op: 'doc.set', input: { text: '# B\n' } }], done: true }));
    assert.equal((await r.start()).turns.state, 'running');
    return { s, file, ...r };
  };
  // 폴더가 없는 함께 작업은 파일을 하나도 바꾸지 않는다. 창이 사람에게 그렇게 말한다
  const none = await linked(() => ({}));
  assert.match(no(await none.members[0]('sync_file', { document: none.doc, instance: 'p3' }), 'turn_file_outside'), /may not change .*n\.md/);
  assert.equal(fs.readFileSync(none.file, 'utf8'), '# A\n');
  const { s, file, doc, members: [maker, checker] } = await linked((work) => ({ folder: work }));
  no(await checker('sync_file', { document: doc, instance: 'p3' }), 'turn_not_yours');
  assert.equal(fs.readFileSync(file, 'utf8'), '# A\n');
  ok(await maker('sync_file', { document: doc, instance: 'p3' }));
  assert.equal(fs.readFileSync(file, 'utf8'), '# B\n');

  // 부딪힘 하나를 다른 화면의 record 로 만들어 푼다. 조작이 없어 커서는 보지 않는 요청이다
  const core = engine! as Engine;
  const record = await core.storage.transaction(doc, async (tx) => [...(await core.history.view(tx, AI_ID)).values()].find((r) => r.owner === 'p3')!.id);
  const side = (participant: string) => ({ participant, revision: 'h1', record, content: null });
  await core.storage.transaction(doc, (tx) => tx.insertConflict({ id: 'c1', record, reason: 'same_record', sides: [side(AI_ID), side(HUMAN_ID)] } as never));
  no(await checker('apply_operation', { document: doc, request_id: rid(), base_revision: await s.latest(doc), instance: 'p1', steps: [], resolves: ['c1'] }), 'turn_not_yours');
});

test('사람이 커서를 쥐면 만드는 대화가 기다렸다가 풀리면 다시 깬다. 사람의 화면 변경에도 번호가 붙는다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { doc, members: [maker], start } = await running(s, {});
  assert.equal((await start()).turns.state, 'running');
  await maker('read_changes', { document: doc });
  assert.equal(await s.waiting(doc, 2), null);
  assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action: 'edit' })).ok, true);
  no(await edit(s, maker, doc), 'cursor_with_person');
  ok(await s.http(`/api/documents/${doc}/operations`, { requestId: rid(), base: await s.latest(doc), instance: 'p2', steps: text('사람의 글') }));
  assert.equal((await s.http(`/api/documents/${doc}/cursor`, { action: 'done' })).ok, true);
  assert.ok((await s.waiting(doc, 2)).wake >= 2);
  ok(await say(s, maker, doc, { do: 'answer' }));
  const v = await s.turns(doc);
  assert.equal(v.make.change, 1);
});

test('멈추면 만들던 대화가 함께 보낸 화면 쓰기를 모두 거절하고, 잠시 뒤에 다시 보낸 것은 받는다. 다시 켠 코어는 차례와 번호를 이어 간다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const { doc, start } = await running(s, { folder: s.work });
  assert.equal((await start()).turns.state, 'running');
  await s.down();
  await s.boot();
  const maker = await s.claude(2);
  assert.deepEqual([(await s.turns(doc)).make.task, (await s.waiting(doc, 2)).make.folder], ['make', s.work]);
  ok(await edit(s, maker, doc));
  assert.equal((await s.act(doc, 'stop')).turns.make.outcome, 'open');
  assert.match((await maker('read_changes', { document: doc })).text, /What was already changed stays/);
  for (const r of await Promise.all([edit(s, maker, doc), edit(s, maker, doc)])) no(r, 'turn_halted');
  await new Promise((r) => setTimeout(r, 5200));
  ok(await edit(s, maker, doc));
});

test('토론에서는 참가자가 다른 화면을 전처럼 바꾸고, 답에 함께 작업의 것이 없다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { doc, asked, members: [member, other], start } = await running(s, undefined);
  assert.doesNotMatch(JSON.stringify(asked), /joint/i);
  assert.equal((await start({})).turns.state, 'running');
  const v = await s.turns(doc);
  assert.deepEqual([v.make, v.quiet], [undefined, undefined]);
  assert.equal((await s.waiting(doc, 2)).make, undefined);
  assert.doesNotMatch((await member('read_changes', { document: doc })).text, /joint/i);
  ok(await edit(s, other, doc));
  ok(await edit(s, member, doc));
  no(await say(s, member, doc, { do: 'answer', changed: [] }), 'turn_not_joint');
  ok(await say(s, member, doc, { do: 'answer' }));
});

test('외부 연결: 보내기, 갱신, 관찰은 모두 막는 자리를 지난다. 다른 화면으로 옮기라는 거절보다 먼저다', { timeout: 60_000 }, async (t) => {
  const tool = new LinkTestServer({ support: { update: true, observe: true, conditionalUpdate: true } });
  const storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  const [aiKey, humanKey] = [await auth.issue(AI_ID), await auth.issue(HUMAN_ID)];
  const plugins = new Map([[story.manifest.id, story]]);
  const engine = new Engine(storage, runner, plugins);
  engine.connections = fixedConnections({ 'md-folder': { transport: 'stdio', command: 'node', args: ['x.js'], title: 'md' } });
  const links = new Links(engine, { transports: () => tool.connect() });
  const server = await startCoreServer({ engine, auth, plugins, port: 0, links });
  const client = new Client({ name: 'joint-link', version: '1' });
  t.after(async () => { await client.close(); await server.close(); await links.close(); await storage.close(); });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  const raw = async (name: string, args: Record<string, unknown>) => ((await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
  const call = async (name: string, args: Record<string, unknown>) => JSON.parse(await raw(name, args));
  const made = await choose(server.url, humanKey, await call('create_document', { title: '외부' }));
  const doc = made.documentId;
  const rows = ok(await call('apply_operation', { document: doc, request_id: rid(), base_revision: made.revision, steps: [{ op: 'row.add', as: '$a', input: { list: 'scene', lines: ['영희가 도착한다'] } }] }));
  const begun = JSON.parse((await raw('begin_generation', { document: doc, request_id: rid(), base_revision: rows.revision })).split('\n\nMaterial text\n')[0]);
  const artifact = ok(await call('finish_generation', { document: doc, generation: begun.generation, body: `<<${rows.ids.$a}>>\n영희가 역에 닿았다` })).artifact;
  const added = ok(await call('add_instance', { document: doc, request_id: rid(), base_revision: begun.revision, connection: 'md-folder' }));
  const api = async (p: string, body?: unknown) => (await fetch(`${server.url}${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).json() as Promise<any>;
  const wants: JointWant[] = [];
  const open = engine.jointGate;
  const shut = () => { engine.jointGate = (_d, _s, want) => { wants.push(want); return want.kind === 'outside' ? new AicError('INVALID_STATE', 'no', 'turn_outside') : null; }; };
  shut();
  no(await call('send_artifact', { document: doc, request_id: rid(), artifact }), 'turn_outside');
  engine.jointGate = open;
  const move = async (base: string, to: string) => {
    const proposal = await call('propose_switch', { document: doc, request_id: rid(), base_revision: base, to });
    assert.equal((await api(`/api/documents/${doc}/switch`, { proposal: proposal.proposal.id, action: 'agree', base: (await api(`/api/documents/${doc}/instances`)).latest, requestId: rid() })).switched, true);
  };
  await move(added.revision, 'p2');
  shut();
  no(await call('send_artifact', { document: doc, request_id: rid(), artifact }), 'turn_outside');
  assert.equal(tool.callsOf('aic_create').length, 0, '아무것도 나가지 않았다');
  engine.jointGate = open;
  const sent = await call('send_artifact', { document: doc, request_id: rid(), artifact });
  assert.equal(sent.transmission.status, 'done', JSON.stringify(sent));
  const representation = sent.transmission.representation.id;
  shut();
  no(await call('update_representation', { document: doc, request_id: rid(), representation, artifact, unguarded: true }), 'turn_outside');
  engine.jointGate = open;
  await move(sent.revision, 'p1');
  shut();
  no(await call('update_representation', { document: doc, request_id: rid(), representation, artifact, unguarded: true }), 'turn_outside');
  no(await call('observe_representation', { document: doc, representation }), 'turn_outside');
  assert.equal(tool.callsOf('aic_update').length, 0);
  assert.ok(wants.every((w) => w.turn === false));
});

test('토론의 화면을 지워도 확인하는 대화가 되살려 답하고, 진행 대화가 끝낸다', { timeout: 60_000 }, async (t) => {
  const s = await stage(t);
  const { doc, lead, members: [maker, checker], start } = await running(s, {});
  assert.equal((await start()).turns.state, 'running');
  ok(await say(s, maker, doc, { do: 'answer' }));
  ok(await say(s, lead, doc, { do: 'give', to: ['확인'], task: 'check' }));
  const remove = async (instance: string) => s.http(`/api/documents/${doc}/instance-active`, { requestId: rid(), base: await s.latest(doc), instance, active: false });
  await s.http(`/api/documents/${doc}/switch`, { to: 'p2', base: await s.latest(doc), requestId: rid() });
  const gone = await remove('p1');
  assert.equal(gone.ok, true, JSON.stringify(gone));
  const restore = async (who: Call, instance: string) => who('restore_instance', { document: doc, request_id: rid(), base_revision: await s.latest(doc), instance });
  no(await restore(lead, 'p1'), 'turn_not_yours');
  assert.match(no(await say(s, checker, doc, { do: 'answer', check: 'ok' }, { instance: 'p2' }), 'turn_wrong_screen'), /bring it back with restore_instance first/);
  ok(await restore(checker, 'p1'));
  ok(await say(s, checker, doc, { do: 'answer', check: 'ok' }, { instance: 'p1' }));
  ok(await say(s, lead, doc, { do: 'finish', result: { answer: '결론' } }, { instance: 'p1' }));
});
