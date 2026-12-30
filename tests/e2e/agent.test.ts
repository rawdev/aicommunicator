// AI Agents(aic.agent)를 실제 코어의 차례와 MCP 연결과 함께 처음부터 끝까지 돌린다. 대화는 기다림 없이 바로 답한다(설계 초안 13절 "시험에서 놓쳤던 까닭").
// 글만 쓰는 계획 하나와, 파일을 고치고 한 번 되돌아가는 공동 작업의 계획 하나다. 단계의 계산과 거절의 자세한 것은 packages/plugin-agent/src/logic.test.ts 가 본다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { newAiConnection } from '../../packages/core/src/host/start-guide.ts';
import { CursorSetting } from '../../packages/core/src/settings/cursor.ts';
import { startCore } from '../../packages/core/src/start.ts';
// @ts-expect-error 형이 없는 확인용 파일이다
import { askOf, makePlan, textPlan } from '../../packages/plugin-agent/check/plans.mjs';
import { choose } from './start-helper.ts';

process.env.AIC_NO_BROWSER = '1';
const packages = path.resolve(import.meta.dirname, '../../packages');
const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
type Call = (tool: string, args: Record<string, unknown>) => Promise<any>;
const good = (r: any) => (assert.equal(r.ok, true, JSON.stringify(r)), r);

async function stage(t: TestContext) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-agent-')));
  const data = path.join(root, 'data');
  const work = path.join(root, 'work');
  for (const d of [data, work]) fs.mkdirSync(d);
  new CursorSetting({ data }).set(false);
  const core = await startCore({ port: 0, data, language: 'en', pluginDirs: [packages], watchCommand: 'aic-test watch --port 1', aiConnection: newAiConnection(), openScreen: () => true, log: () => {}, error: () => {} });
  const clients: Client[] = [];
  const watches: AbortController[] = [];
  t.after(async () => {
    for (const w of watches) w.abort();
    for (const c of clients) await c.close().catch(() => undefined);
    await core.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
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
  const watch = async (doc: string, n: number) => {
    const stop = new AbortController();
    watches.push(stop);
    const res = await fetch(`${core.url}/api/documents/${doc}/events?chat=${uuid(n)}`, { headers: { authorization: `Bearer ${core.keys.ai}` }, signal: stop.signal });
    void (async () => { for await (const _ of res.body as any); })().catch(() => undefined);
  };
  return { core, work, http, chat, watch };
}

/** 계획을 쓰고, 읽기의 Next 가 주는 값으로 요청하고, 참가자를 앉히고, 사람이 시작한다. */
async function running(s: Awaited<ReturnType<typeof stage>>, input: Record<string, unknown>, make?: Record<string, unknown>) {
  const lead = await s.chat(1);
  const doc = (await choose(s.core.url, s.core.keys.human, await lead('create_document', { title: 'Plan', plugin: 'aic.agent' }))).documentId as string;
  await s.watch(doc, 1);
  let n = 0;
  const latest = async () => (await s.http(`/api/documents/${doc}/instances`)).latest as string;
  const send = async (who: Call, turn: unknown, steps: unknown[]) => who('apply_operation', { document: doc, request_id: `a-${(n += 1)}`, base_revision: await latest(), steps, ...(turn ? { turn } : {}) });
  const turns = async () => (await s.http(`/api/documents/${doc}/turns`)).turns;
  const say = (text: string, more: Record<string, unknown> = {}) => ({ op: 'run.say', input: { plan: 'pl1', text, ...more } });
  good(await send(lead, null, [{ op: 'plan.write', input }]));
  const read = (await lead('read_concept', { document: doc })).text as string;
  const ask = askOf(read);
  const asked = good(await send(lead, { ...ask, ...(ask.to.length ? {} : { to: undefined }), topic: input.title, words: ['Run this plan with several AIs'], ...(make ? { make } : {}) }, [say('Opening: the plan is on the screen.')]));
  assert.match(asked.turn.note, /Start/);
  const members = new Map<string, Call>();
  for (const [i, m] of ((await turns()).members as any[]).entries()) {
    const who = await s.chat(i + 2);
    members.set(m.name, who);
    good(await send(who, { do: 'join', as: /as:"([^"]+)"/.exec(m.pasteLine)![1] }, []));
    await s.watch(doc, i + 2);
  }
  for (let i = 0; i < 100 && !(await turns()).startable; i += 1) await new Promise((r) => setTimeout(r, 30));
  const v = await turns();
  assert.equal(v.hold, true, '조용해도 빼지 않는 요청이다');
  assert.equal((await s.http(`/api/documents/${doc}/turns`, { action: 'start', id: v.id, seen: v.seen, make: true })).turns?.state, 'running');
  const next = async () => /^Next: .*$/m.exec((await lead('read_concept', { document: doc })).text)![0];
  return { lead, doc, members, send, turns, say, next, latest };
}

test('글만 쓰는 계획: 요청, 시작, 함께 하는 확인, 순서가 어긋난 맡기기의 거절, 끝내기', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const r = await running(s, textPlan());
  const m = (name: string) => r.members.get(name)!;
  assert.deepEqual((await r.turns()).waiting, ['Writer']);
  // 차례인 참가자는 read_changes 로 자기 단계를 읽고 바로 답한다
  const mine = (await m('Writer')('read_changes', { document: r.doc })).text as string;
  assert.match(mine, /Working now[\s\S]*- Writer: step 1 "Write the note"/);
  good(await r.send(m('Writer'), { do: 'answer' }, [r.say('Note v1', { outcome: 'done' })]));
  assert.match(await r.next(), /"to": \["Critic","Judge"\]/);
  // 계획과 다른 맡기기는 거절되고 차례는 그대로다
  const wrong = await r.send(r.lead, { do: 'give', to: ['Judge'] }, [r.say('Judge only')]);
  assert.equal(wrong.ok, false);
  assert.match(wrong.summary, /The plan gives this turn to \["Critic","Judge"\]/);
  assert.equal((await r.turns()).state, 'running');
  good(await r.send(r.lead, { do: 'give', to: ['Critic', 'Judge'] }, [r.say('Please check')]));
  assert.deepEqual([...(await r.turns()).waiting].sort(), ['Critic', 'Judge']);
  good(await r.send(m('Critic'), { do: 'answer' }, [r.say('Clear', { outcome: 'done' })]));
  good(await r.send(m('Judge'), { do: 'answer' }, [r.say('Numbers right', { outcome: 'done' })]));
  good(await r.send(r.lead, { do: 'give', to: ['Judge'] }, [r.say('Final evaluation please')]));
  const judge = (await m('Judge')('read_changes', { document: r.doc })).text as string;
  assert.match(judge, /This is the last evaluation[\s\S]*Do not write a condition that you could not check as passed/);
  good(await r.send(m('Judge'), { do: 'answer' }, [r.say('All conditions passed', { outcome: 'done' })]));
  assert.match(await r.next(), /^Next: finish .*The last evaluation passed/);
  const end = good(await r.send(r.lead, { do: 'finish', result: { answer: 'The note is ready.' } }, [r.say('Done: the note is ready.')]));
  assert.equal(end.turn.state, 'ended');
  const seen = (await r.lead('read_concept', { document: r.doc })).text as string;
  assert.match(seen, /Plan \(pl1\) "Launch note for the Tidewater app", finished/);
  const saved = await r.lead('save_output', { document: r.doc, format: 'html' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
});

test('파일을 고치는 계획: 진행하는 AI 의 단계, 만들기, 시험, 평가가 문제를 찾아 한 번 되돌아간 뒤 통과', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const r = await running(s, makePlan(), { folder: s.work, commands: ['npm test'] });
  const m = (name: string) => r.members.get(name)!;
  // 첫 단계가 진행하는 AI 의 것이라 진행 대화가 먼저 받는다
  assert.deepEqual((await r.turns()).waiting, [], JSON.stringify(await r.turns()));
  assert.match(await r.next(), /do step 1 "Pick the cases" yourself/);
  good(await r.send(r.lead, { do: 'give', to: ['Maker'], task: 'make', changed: [] }, [r.say('Cases: 2031-1-5 and 2031-12-31', { step: 'plan', outcome: 'done' })]));
  const change = (text: string) => { fs.mkdirSync(path.join(s.work, 'src'), { recursive: true }); fs.writeFileSync(path.join(s.work, 'src', 'date.ts'), text); };
  const round = async (fixText: string, verdict: 'ok' | 'problems') => {
    change(fixText);
    good(await r.send(m('Maker'), { do: 'answer', changed: ['src/date.ts'], ran: [{ command: 'npm test', exit: 0 }] }, [r.say('Fixed the parser', { outcome: 'done' })]));
    good(await r.send(r.lead, { do: 'give', to: ['Tester'], task: 'check', changed: [] }, [r.say('Run the tests')]));
    good(await r.send(m('Tester'), { do: 'answer', check: 'ok' }, [r.say('npm test passes')]));
    good(await r.send(r.lead, { do: 'give', to: ['Review'], task: 'check', changed: [] }, [r.say('Final review')]));
    good(await r.send(m('Review'), { do: 'answer', check: verdict }, [r.say(verdict === 'ok' ? 'Every case passed' : '2031-12-31 fails')]));
  };
  await round('v1', 'problems');
  assert.match(await r.next(), /"to": \["Maker"\], "task": "make" \}.*This goes back/);
  // 순서가 어긋난 맡기기는 거절되고 차례는 그대로다
  const wrong = await r.send(r.lead, { do: 'give', to: ['Tester'], task: 'check', changed: [] }, [r.say('Test again')]);
  assert.match(wrong.summary, /The plan gives this turn to \["Maker"\]/);
  good(await r.send(r.lead, { do: 'give', to: ['Maker'], task: 'make', changed: [] }, [r.say('Fix 2031-12-31')]));
  await round('v2', 'ok');
  const end = good(await r.send(r.lead, { do: 'finish', changed: [], result: { answer: 'Fixed and reviewed.' } }, [r.say('Done')]));
  assert.equal(end.turn.state, 'ended');
  assert.match((await r.lead('read_concept', { document: r.doc })).text, /", finished, the last evaluation passed\.[\s\S]*If it finds problems: back to step 2 "Fix the parser", up to 1 time, 1 used/);
});
