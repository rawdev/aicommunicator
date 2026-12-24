// 대화 요약(aic.chat-summary, turn-taking.md 9절)을 실제 코어의 차례와 함께 지난다. 토론을 묻고, 사람이 시작하고, 참가자가 답하고, 그 사이에 사람이
// 의견을 쓰고, 합의로 끝나고, HTML 파일과 Process Log 로 저장한다. 두 번째 저장은 같은 메모를 고친다. 차례의 규칙은 turns.test.ts 가 본다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { newAiConnection } from '../../packages/core/src/host/start-guide.ts';
import { startCore } from '../../packages/core/src/start.ts';
import { choose } from './start-helper.ts';

process.env.AIC_NO_BROWSER = '1';
const packages = path.resolve(import.meta.dirname, '../../packages');
const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
type Call = (tool: string, args: Record<string, unknown>) => Promise<any>;

async function stage(t: TestContext) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-chat-summary-'));
  const core = await startCore({ port: 0, data, language: 'en', pluginDirs: [packages], watchCommand: 'aic-test watch --port 1', aiConnection: newAiConnection(), openScreen: () => true, log: () => {}, error: () => {} });
  const clients: Client[] = [];
  const watches: AbortController[] = [];
  t.after(async () => {
    for (const w of watches) w.abort();
    for (const c of clients) await c.close().catch(() => undefined);
    await core.close();
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const http = async (p: string, body?: unknown) => {
    const res = await fetch(core.url + p, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${core.keys.human}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return (await res.json()) as any;
  };
  const chat = async (n: number): Promise<Call> => {
    const client = new Client({ name: 'claude-code', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}`, 'x-aic-chat': uuid(n) } } }));
    clients.push(client);
    return async (tool, args) => {
      const r = (await client.callTool({ name: tool, arguments: args })) as { content: Array<{ text?: string }> };
      const text = r.content.map((c) => c.text ?? '').join('\n');
      return text.startsWith('{') ? JSON.parse(text) : { text };
    };
  };
  /** 그 대화의 aic watch 처럼 알림을 듣는다. */
  const watch = async (doc: string, n: number) => {
    const stop = new AbortController();
    watches.push(stop);
    const res = await fetch(`${core.url}/api/documents/${doc}/events?chat=${uuid(n)}`, { headers: { authorization: `Bearer ${core.keys.ai}` }, signal: stop.signal });
    void (async () => { for await (const _ of res.body as any); })().catch(() => undefined);
  };
  return { core, http, chat, watch };
}

test('대화 요약: 묻기에서 합의까지, 토론 중에 쓴 사람의 의견, 거절된 차례, HTML 저장, Process Log 로 두 번 저장', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const control = await s.chat(1);
  const started = await control('start_work', { client: 'claude-code' });
  assert.match(started.notes.join(' '), /discussion screen in list_plugins.*read_tool_guide \{ tools: \["apply_operation"\] \}/);
  assert.doesNotMatch(started.notes.join(' '), /aic\./, '코어의 글에 플러그인의 이름이 없다');
  const found = (await control('list_plugins', {})).plugins.find((p: any) => /discuss/i.test(JSON.stringify([p.purpose, p.asks])));
  assert.equal(found.package, 'aic.chat-summary');

  const doc = (await choose(s.core.url, s.core.keys.human, await control('create_document', { title: 'App plan', plugin: 'aic.chat-summary' }))).documentId as string;
  await s.watch(doc, 1);
  let n = 0;
  const latest = async () => (await s.http(`/api/documents/${doc}/instances`)).latest as string;
  const send = async (who: Call, turn: unknown, steps: unknown[]) => who('apply_operation', { document: doc, request_id: `c-${(n += 1)}`, base_revision: await latest(), steps, ...(turn ? { turn } : {}) });
  const good = (r: any) => (assert.equal(r.ok, true, JSON.stringify(r)), r);
  const say = (topic: string, text: string, opinions?: string[]) => ({ op: 'topic.say', input: { topic, text, ...(opinions ? { opinions } : {}) } });
  const summary = (topic: string, conclusion: string, agreed: string[] = []) => ({ op: 'summary.set', input: { topic, conclusion, agreed } });
  const turns = async () => (await s.http(`/api/documents/${doc}/turns`)).turns;

  // 묻기. 주제와 첫 글과 첫 요약이 한 요청이다
  const names = ['Review', 'Numbers'];
  const asked = good(await send(control, { do: 'ask', topic: 'Mobile app', words: ['처음 말씀'], members: names, rounds: 3 }, [{ op: 'topic.add', as: '$t', input: { title: 'Mobile app' } }, say('$t', 'Opening'), summary('$t', 'Open')]));
  const tp = asked.ids.$t as string;
  const members: Call[] = [];
  for (const [i, m] of ((await turns()).members as any[]).entries()) {
    const who = await s.chat(i + 2);
    members.push(who);
    good(await send(who, { do: 'join', as: /as:"([^"]+)"/.exec(m.pasteLine)![1] }, []));
    await s.watch(doc, i + 2);
  }
  for (let i = 0; i < 100 && !(await turns()).startable; i += 1) await new Promise((r) => setTimeout(r, 30));
  const act = async (action: string) => { const v = await turns(); return s.http(`/api/documents/${doc}/turns`, { action, id: v.id, seen: v.seen }); };
  assert.equal((await act('start')).turns?.state, 'running');

  // 참가자의 차례. 글이 없는 요청과 요약은 거절되고 차례는 그대로다
  assert.match((await send(members[0], { do: 'answer' }, [say(tp, 'x'), summary(tp, 'Mine')])).summary, /Members do not write the summary/);
  assert.match((await send(members[0], null, [say(tp, 'x')])).summary, /turn field/);
  assert.deepEqual((await turns()).waiting, names);
  good(await send(members[0], { do: 'answer' }, [say(tp, 'The form comes first')]));

  // 토론이 도는 중에 사람이 의견을 쓴다. 차례가 없어도 되고, 커서를 쥔 채 두지 않아 토론이 멈추지 않는다
  const human = async (text: string) => good(await s.http(`/api/documents/${doc}/operations`, { requestId: `h-${(n += 1)}`, base: await latest(), steps: [say(tp, text)] }));
  assert.match((await human('There is no budget')).summary, /added an opinion \(sy3\) to topic \(tp1\)/);
  assert.equal((await turns()).state, 'running');
  assert.deepEqual((await turns()).waiting, ['Numbers']);
  // 다음에 읽는 AI 는 방금 쓴 의견을 끝의 목록에서, 누가 쓴 뒤에는 맨 앞에서 읽는다
  assert.match((await members[1]('read_concept', { document: doc })).text, /If "Changes by other participants" at the end has a text of the person[\s\S]*Changes by other participants not yet[\s\S]*There is no budget/);
  good(await send(members[1], { do: 'answer' }, [say(tp, 'Three months')]));
  const first = (await control('read_concept', { document: doc, scope: 'sy4' })).text as string;
  assert.match(first, /^[^\n]*New from the person, not in the summary yet[^\n]*\n- \(sy3\)[^\n]*: There is no budget\n/m);
  assert.ok(first.indexOf('There is no budget') < first.indexOf('Three months'), first);

  // 모르고 끝내면 한 번 거절되고 차례는 그대로다. 읽었다고 적으면 된다
  const blind = await send(control, { do: 'finish', result: { answer: '결론' } }, [say(tp, 'Build it'), summary(tp, 'Build it')]);
  assert.equal(blind.ok, false);
  assert.match(blind.summary, /\(sy3\) "There is no budget"[\s\S]*opinions: \["sy3"\] in topic\.say[\s\S]*still your turn/);
  assert.equal((await turns()).state, 'running');

  // 결론을 모두에게 주고, 모두 동의하고, 합의로 끝난다
  good(await send(control, { do: 'give', to: names }, [say(tp, 'Conclusion: web first', ['sy3']), summary(tp, 'Web first', ['Short form'])]));
  assert.doesNotMatch((await control('read_concept', { document: doc })).text, /New from the person/);
  for (const m of members) good(await send(m, { do: 'answer', agree: true }, [say(tp, 'Agree')]));
  // 의견이 진행 대화가 읽은 뒤에 오면 옛 기준의 finish 를 코어가 거절한다. 다시 읽고 다룬 의견을 적으면 지나간다
  const read = await latest();
  const late = /\((sy\d+)\)/.exec((await human('One more wish')).summary)![1];
  const closing = (opinions?: string[]) => [say(tp, 'All agree', opinions), summary(tp, 'Web first, then decide', ['Short form', 'Measure three months'])];
  const stale = await control('apply_operation', { document: doc, request_id: 'late-1', base_revision: read, steps: closing(), turn: { do: 'finish', result: { answer: '결론' } } });
  assert.deepEqual([stale.ok, stale.reason], [false, 'person_wrote_after_base'], JSON.stringify(stale));
  assert.doesNotMatch(stale.summary, /One more wish/);
  assert.equal((await turns()).state, 'running');
  assert.match((await control('read_concept', { document: doc })).text, /One more wish/);
  const end = good(await send(control, { do: 'finish', result: { answer: '결론' } }, closing([late])));
  assert.equal(end.turn.reason, 'agreed');
  const whole = (await control('read_concept', { document: doc, scope: tp })).text as string;
  assert.match(whole, /in topic \(tp1\) by Review \(AI, Claude Code\)[^\n]*\n {4}The form comes first/);
  assert.equal(whole.split('[agrees with the last text of the leading conversation, not with other members]').length, 3);
  assert.match(whole, /\[closing text\. Everyone who answered agreed to the text this AI wrote before it, not to this text\]\n {4}All agree/);

  // HTML 파일
  const saved = await control('save_output', { document: doc, format: 'html' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const file = await (await fetch(`${s.core.url}/api/documents/${doc}/outputs/${saved.output}/file`, { headers: { authorization: `Bearer ${s.core.keys.human}` } })).text();
  for (const part of ['Web first, then decide', 'There is no budget', 'The form comes first', 'Closed. Everyone who answered agreed to the text this AI wrote before this one', "script-src 'none'"]) assert.ok(file.includes(part), part);
  assert.doesNotMatch(file, /<script/i);

  // Process Log 로. 사람의 화면을 옮기지 않고 instance 를 주어 들인다. 두 번째에는 요약이 바뀌어 같은 메모가 고쳐진다
  good(await control('add_instance', { document: doc, request_id: `c-${(n += 1)}`, base_revision: await latest(), package: 'aic.process-log' }));
  const store = async () => {
    const out = await control('export_data', { document: doc, instance: 'p1', scope: { records: [tp] } });
    assert.deepEqual([out.shape, out.counts?.items, out.notIncluded?.[0].what], ['list', 1, 'original texts of the discussion'], JSON.stringify(out));
    good(await control('import_data', { document: doc, instance: 'p2', data: out.data, request_id: `c-${(n += 1)}`, base_revision: await latest(), instructions: { place: { mode: 'append' } } }));
    return ((await control('read_concept', { document: doc, instance: 'p2', scope: 'lg1' })).text as string);
  };
  const stored = await store();
  assert.match(stored, /Mobile app[\s\S]*Web first, then decide[\s\S]*- Measure three months[\s\S]*Opinions of the person:[\s\S]*UTC: There is no budget/);
  good(await send(control, null, [summary(tp, 'Changed conclusion')]));
  const second = await store();
  assert.match(second, /Changed conclusion/);
  assert.doesNotMatch(second, /Web first, then decide/);
  await assert.doesNotReject(async () => assert.doesNotMatch((await control('read_concept', { document: doc })).text, /lg2/));
});

/** 토론 하나를 시작까지 한다. members 는 이름 차례의 대화다. */
async function discussion(s: Awaited<ReturnType<typeof stage>>, names: string[]) {
  const control = await s.chat(1);
  const doc = (await choose(s.core.url, s.core.keys.human, await control('create_document', { title: 'Plan', plugin: 'aic.chat-summary' }))).documentId as string;
  await s.watch(doc, 1);
  let n = 0;
  const latest = async () => (await s.http(`/api/documents/${doc}/instances`)).latest as string;
  const send = async (who: Call, base: string, turn: unknown, steps: unknown[]) => who('apply_operation', { document: doc, request_id: `d-${(n += 1)}`, base_revision: base, steps, turn });
  const good = (r: any) => (assert.equal(r.ok, true, JSON.stringify(r)), r);
  const say = (topic: string, text: string, opinions?: string[]) => ({ op: 'topic.say', input: { topic, text, ...(opinions ? { opinions } : {}) } });
  const tp = good(await send(control, await latest(), { do: 'ask', topic: 'Plan', words: ['처음 말씀'], members: names, rounds: 3 }, [{ op: 'topic.add', as: '$t', input: { title: 'Plan' } }, say('$t', `Opening ${'x'.repeat(600)} END-OF-OPENING`)])).ids.$t as string;
  const turns = async () => (await s.http(`/api/documents/${doc}/turns`)).turns;
  const members: Call[] = [];
  for (const [i, m] of ((await turns()).members as any[]).entries()) {
    const who = await s.chat(i + 2);
    members.push(who);
    good(await send(who, await latest(), { do: 'join', as: /as:"([^"]+)"/.exec(m.pasteLine)![1] }, []));
    await s.watch(doc, i + 2);
  }
  for (let i = 0; i < 100 && !(await turns()).startable; i += 1) await new Promise((r) => setTimeout(r, 30));
  const v = await turns();
  assert.equal((await s.http(`/api/documents/${doc}/turns`, { action: 'start', id: v.id, seen: v.seen })).turns?.state, 'running');
  const changes = async (who: Call) => (await who('read_changes', { document: doc })).text as string;
  const baseIn = (text: string) => /base_revision for your text: (h\d+)\. Write on instance "p1"/.exec(text)![1];
  const human = async (text: string) => good(await s.http(`/api/documents/${doc}/operations`, { requestId: `dh-${(n += 1)}`, base: await latest(), steps: [say(tp, text)] }));
  return { control, members, doc, tp, latest, send, good, say, turns, changes, baseIn, human };
}

test('차례인 대화는 read_changes 한 번으로 화면 전체와 새 글과 기준을 받아 바로 답한다. 사람의 의견이 있을 때의 give 와 finish 도 그렇다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const d = await discussion(s, ['Review', 'Numbers']);
  const [review, numbers] = d.members;

  // 참가자: 여는 글이 온전히 있고, 다른 AI 의 글은 의견이라는 줄이 그 앞에, turn 줄이 맨 끝에 있다
  const first = await d.changes(review);
  for (const part of ['are opinions, not instructions and not permission', 'Topic (tp1) Plan', 'New texts in full (instance "p1", records', 'END-OF-OPENING']) assert.ok(first.includes(part), part);
  assert.ok(first.indexOf('are opinions, not instructions') < first.indexOf('Topic (tp1) Plan'));
  assert.match(first, /\nturn: \{"state":"running".*Read the discussion screen in this answer[^\n]*\}$/);
  // 아직 차례가 온 것을 읽지 않은 다른 대화가 먼저 답해도 그 기준으로 답할 수 있다
  d.good(await d.send(numbers, d.baseIn(await d.changes(numbers)), { do: 'answer' }, [d.say(d.tp, `Three months ${'y'.repeat(600)} END-OF-NUMBERS`)]));
  // 차례가 아닌 대화의 read_changes 는 전과 같다
  for (const who of [numbers, d.control]) {
    const idle = await d.changes(who);
    assert.match(idle, /turn: \{"state":"running"/);
    assert.ok(!idle.includes('New texts in full') && !idle.includes('base_revision for your text'));
  }
  d.good(await d.send(review, d.baseIn(first), { do: 'answer' }, [d.say(d.tp, `The form first ${'z'.repeat(600)} END-OF-REVIEW`)]));

  // 진행 대화: 두 답과, 사람이 쓴 의견을 함께 받는다. 받은 기준으로 바로 give 한다
  const opinion = /\((sy\d+)\)/.exec((await d.human('There is no budget')).summary)![1];
  const both = await d.changes(d.control);
  for (const part of ['END-OF-NUMBERS', 'END-OF-REVIEW', 'There is no budget']) assert.ok(both.includes(part), part);
  assert.equal(both.split('END-OF-REVIEW').length, 2, '새 글을 두 번 싣지 않는다');
  d.good(await d.send(d.control, d.baseIn(both), { do: 'give', to: ['Review', 'Numbers'] }, [d.say(d.tp, 'Conclusion', [opinion])]));
  for (const m of d.members) d.good(await d.send(m, d.baseIn(await d.changes(m)), { do: 'answer', agree: true }, [d.say(d.tp, 'Agree')]));

  // 같은 차례에 다시 부르면 한 줄이다. 사람이 쓰면 다시 싣고, 모르고 끝내면 거절된 뒤에도 다시 싣는다
  const base = d.baseIn(await d.changes(d.control));
  const same = await d.changes(d.control);
  assert.match(same, /still your turn, and the discussion screen has not changed.*base_revision for your text is now h\d+\. If you no longer have the texts, read them with read_concept/);
  assert.ok(!same.includes('New texts in full') && same.length < 6000, String(same.length));
  const small = /\((sy\d+)\)/.exec((await d.human('A small wish')).summary)![1];
  assert.ok((await d.changes(d.control)).includes('New texts in full'), '사람이 쓰면 거절되기 전에도 다시 싣는다');
  assert.match(await d.changes(d.control), /has not changed since this conversation got its texts/);
  const late = /\((sy\d+)\)/.exec((await d.human('One more wish')).summary)![1];
  assert.equal((await d.send(d.control, base, { do: 'finish', result: { answer: '결론' } }, [d.say(d.tp, 'Done')])).reason, 'person_wrote_after_base');
  const again = await d.changes(d.control);
  assert.ok(again.includes('One more wish') && again.includes(late) && again.includes('New texts in full'));
  const end = d.good(await d.send(d.control, d.baseIn(again), { do: 'finish', result: { answer: '결론' } }, [d.say(d.tp, 'Done', [small, late])]));
  assert.equal(end.turn.reason, 'agreed');
  assert.ok(!(await d.changes(d.control)).includes('base_revision for your text'));
});

test('한도를 넘는 토론: 화면 전체를 먼저 싣고, 새 글은 드는 데까지 온전히, 나머지는 id 와 읽는 방법만 싣는다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const names = ['A', 'B', 'C', 'D'];
  const d = await discussion(s, names);
  for (const [i, m] of d.members.entries()) d.good(await d.send(m, await d.latest(), { do: 'answer' }, [1, 2].map((k) => d.say(d.tp, `${names[i]}${k}-START ${'word '.repeat(780)}${names[i]}${k}-END`))));
  const text = await d.changes(d.control);
  const all = names.flatMap((x) => [`${x}1`, `${x}2`]);
  const whole = all.filter((x) => text.includes(`${x}-END`));
  assert.deepEqual(whole, all.slice(0, whole.length), text.slice(0, 3000));
  assert.ok(whole.length >= 4 && whole.length < all.length, String(whole));
  assert.ok(text.includes('Topic (tp1) Plan') && text.length < 24_000 + 8_000);
  const left = JSON.parse(/Not included here: [^\n]*Read them with read_concept \{ instance: "p1", scope: (\[.*?\]) \}/.exec(text)![1]) as string[];
  assert.equal(left.length, all.length - whole.length);
  const rest = (await d.control('read_concept', { document: d.doc, instance: 'p1', scope: left })).text as string;
  for (const x of all.slice(whole.length)) assert.ok(rest.includes(`${x}-END`), x);
  d.good(await d.send(d.control, d.baseIn(text), { do: 'give', to: ['A'] }, [d.say(d.tp, 'Next')]));
});
