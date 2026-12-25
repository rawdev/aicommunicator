// 가장 긴 토론(turn-taking.md 6절): 진행 대화와 참가자 넷이 100회를 끝까지 돈다. 실제 코어, MCP 연결, AI Discussion 플러그인을 지나며, AI 만 정해진 글을 쓰는
// 가짜다. 차례마다 읽는 글과 turns.json 이 회차와 함께 늘지 않는지 본다. AIC_LONG_SHOW=1 이면 잰 수를 보인다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startCore } from '../../packages/core/src/start.ts';
import { choose } from './start-helper.ts';

process.env.AIC_NO_BROWSER = '1';
const packages = path.resolve(import.meta.dirname, '../../packages');
const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const NAMES = ['검토', '설계', '숫자', '반대'];
const ROUNDS = 100;
/** 한국어 토론의 글 하나쯤의 길이다. */
const words = (who: string, n: number) => `${who}의 ${n}번째 글입니다. ${'지금 숫자로는 아직 정할 수 없고, 가입 화면의 칸을 먼저 줄여야 합니다. '.repeat(12)}`;

test('100회 토론: 참가자 넷이 끝까지 답하고 합의로 끝난다. 차례마다 읽는 글과 turns.json 은 회차와 함께 늘지 않는다', { timeout: 300_000 }, async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-long-'));
  const core = await startCore({ port: 0, data, language: 'ko', pluginDirs: [packages], openScreen: () => true, log: () => {}, error: () => {} });
  const clients: Client[] = [];
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    for (const c of clients) await c.close().catch(() => undefined);
    await core.close();
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const http = async (p: string, body?: unknown) =>
    (await fetch(core.url + p, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${core.keys.human}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).json() as Promise<any>;
  const chat = async (n: number) => {
    const client = new Client({ name: 'claude-code', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}`, 'x-aic-chat': uuid(n) } } }));
    clients.push(client);
    return async (tool: string, args: Record<string, unknown>) => ((await client.callTool({ name: tool, arguments: args })) as { content: Array<{ text?: string }> }).content.map((c) => c.text ?? '').join('\n');
  };
  const chats: Array<Awaited<ReturnType<typeof chat>>> = [];
  for (let i = 1; i <= NAMES.length + 1; i += 1) chats.push(await chat(i));
  const [lead, ...members] = chats;
  const made = JSON.parse(await lead('create_document', { title: '긴 토론', plugin: 'aic.chat-summary' }));
  const doc = (await choose(core.url, core.keys.human, made)).documentId as string;
  for (const [i, call] of chats.entries()) {
    await call('join_work', { document: doc, name: i === 0 ? '진행' : NAMES[i - 1] });
    const res = await fetch(`${core.url}/api/documents/${doc}/events?chat=${uuid(i + 1)}`, { headers: { authorization: `Bearer ${core.keys.ai}` }, signal: stop.signal });
    void res.body!.pipeTo(new WritableStream()).catch(() => undefined);
  }
  const rows = (await http(`/api/documents/${doc}/turn-chats`)).chats as Array<{ ref: string; name: string }>;
  const ref = (name: string) => rows.find((r) => r.name === name)!.ref;
  const instance = (await http(`/api/documents/${doc}/instances`)).editing.id as string;
  const started = await http(`/api/documents/${doc}/turns`, { action: 'open', instance, topic: '앱을 만들 것인가', lead: ref('진행'), members: NAMES.map((name) => ({ ref: ref(name), name })), rounds: ROUNDS });
  assert.deepEqual([started.turns?.state, started.turns?.rounds], ['running', ROUNDS], JSON.stringify(started));

  const file = path.join(data, 'turns.json');
  const seen: Array<{ texts: number; lead: number; member: number; file: number; ms: number }> = [];
  const fresh: number[] = [];
  let topic = '';
  let texts = 0;
  let said = Date.now();
  let n = 0;
  /** 차례를 받은 대화가 하는 것처럼 read_changes 하나로 읽고, 그 답의 기준으로 쓴다. given 을 주면 읽지 않고 그 기준으로 쓴다. */
  const turn = async (call: (typeof chats)[number], steps: unknown[], turnField: unknown, given?: string) => {
    const read = given ? '' : await call('read_changes', { document: doc });
    const base = given ?? /base_revision for your text: ([\w-]+)/.exec(read)?.[1];
    assert.ok(base, `${texts}개일 때 화면을 읽지 못했다: ${read.slice(0, 1500)}`);
    const out = JSON.parse(await call('apply_operation', { document: doc, request_id: `long-${(n += 1)}`, base_revision: base, instance, steps, turn: turnField }));
    assert.equal(out.ok, true, `${texts}개일 때: ${JSON.stringify(out).slice(0, 800)}`);
    return { read, out };
  };
  const summary = (id: string, round: number) => ({ op: 'summary.set', input: { topic: id, conclusion: `${round}회까지의 결론: 가입 화면을 먼저 고칩니다.`, agreed: ['가입 화면의 칸을 줄인다'], open: ['얼마 동안 잴지'], views: NAMES.map((who) => ({ who, view: '가입 화면이 먼저입니다.' })) } });
  for (let round = 1; round <= ROUNDS + 1; round += 1) {
    const last = round > ROUNDS;
    const id = topic || '$t';
    const steps = [...(topic ? [] : [{ op: 'topic.add', as: '$t', input: { title: '앱을 만들 것인가' } }]), { op: 'topic.say', input: { topic: id, text: words('진행', round) } }, summary(id, round)];
    const led = await turn(lead, steps, last ? { do: 'finish', result: { answer: '결론' } } : { do: 'give', to: NAMES });
    topic ||= led.out.ids.$t;
    texts += 1;
    // 깨어난 Codex 처럼 새 연결로 붙은 대화가 read_concept 부터 읽는다
    if ([20, ROUNDS].includes(round)) fresh.push((await (await chat(2))('read_concept', { document: doc })).length);
    if (last) {
      assert.deepEqual([led.out.turn.state, led.out.turn.reason], ['ended', 'agreed'], JSON.stringify(led.out.turn));
      break;
    }
    // 시험이 오래 걸리지 않게, 견주는 회차가 아니면 참가자 하나만 읽는다
    const answers = await Promise.all(members.map((call, i) => turn(call, [{ op: 'topic.say', input: { topic, text: words(NAMES[i], round) } }], { do: 'answer', ...(round === ROUNDS ? { agree: true } : {}) }, i === 0 || round === 20 || round === ROUNDS ? undefined : led.out.revision)));
    texts += NAMES.length;
    seen.push({ texts, lead: led.read.length, member: Math.max(...answers.map((a) => a.read.length)), file: fs.statSync(file).size, ms: Date.now() - said });
    said = Date.now();
  }
  const view = (await http(`/api/documents/${doc}/turns`)).turns;
  assert.deepEqual([view.state, view.reason, view.round, view.members.map((m: any) => m.answers)], ['ended', 'agreed', ROUNDS, NAMES.map(() => ROUNDS)]);
  const at = (count: number) => seen.find((s) => s.texts >= count)!;
  if (process.env.AIC_LONG_SHOW) for (const count of [10, 50, 100, 250, 500]) t.diagnostic(JSON.stringify({ ...at(count), fresh }));
  const [early, late] = [at(100), at(500)];
  assert.ok(late.lead < early.lead * 1.2 && late.member < early.member * 1.2, `읽는 글이 늘었다: ${JSON.stringify([early, late])}`);
  assert.ok(fresh[1] < fresh[0] * 1.2, `새 연결의 read_concept 가 늘었다: ${fresh}`);
  assert.ok(late.file < early.file * 1.2, `turns.json 이 늘었다: ${JSON.stringify([early, late])}`);
});
