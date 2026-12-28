// 토론에서 차례를 받은 AI 의 read_changes 에 새 글의 그림이 이미지로 함께 실린다(turn-taking.md 9절). 실제 코어, MCP 연결, AI Discussion 플러그인을 지난다. 두
// 장까지, 한 차례에 한 번이고, 그리지 못하거나 늦어도 글과 차례는 그대로다. 그림의 저장과 검사는 packages/plugin-discussion/src/pictures.test.ts 가 본다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { TurnPost } from '@aic/protocol';
import type { ContentItem } from '../../packages/core/src/concept/concept.ts';
import type { RequestContext } from '../../packages/core/src/engine/engine.ts';
import { TurnPictures } from '../../packages/core/src/mcp/turn-pictures.ts';
import { svgToPng } from '../../packages/core/src/render/png.ts';
import { startCore } from '../../packages/core/src/start.ts';
import { choose } from './start-helper.ts';

process.env.AIC_NO_BROWSER = '1';
const packages = path.resolve(import.meta.dirname, '../../packages');
const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
type Item = { type: string; text?: string; data?: string; mimeType?: string };
type Call = (tool: string, args: Record<string, unknown>) => Promise<Item[]>;
const svg = (inside: string) => `<svg viewBox="0 0 800 500">${inside}</svg>`;
const drawing = (word: string) => svg(`<rect x="20" y="20" width="300" height="100" fill="#def"/><text x="40" y="80" font-size="24">${word}</text>`);
/** resvg 가 멈추는 그림(그림 밖으로 통째로 나간 묶음의 opacity, render/png.ts). 플러그인의 검사는 지난다. */
const CRASH = svg('<g opacity="0.5"><rect x="5000" y="5000" width="10" height="10"/></g>');
const textOf = (items: Item[]) => items.map((c) => c.text ?? '').join('\n');
const images = (items: Item[]) => items.filter((c) => c.type === 'image');

async function stage(t: TestContext) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-turn-pictures-'));
  const core = await startCore({ port: 0, data, language: 'en', pluginDirs: [packages], openScreen: () => true, log: () => {}, error: () => {} });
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
  const chat = async (n: number): Promise<Call> => {
    const client = new Client({ name: 'claude-code', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}`, 'x-aic-chat': uuid(n) } } }));
    clients.push(client);
    return async (tool, args) => ((await client.callTool({ name: tool, arguments: args })) as { content: Item[] }).content;
  };
  const chats = [await chat(1), await chat(2), await chat(3)];
  const doc = (await choose(core.url, core.keys.human, JSON.parse(textOf(await chats[0]('create_document', { title: 'Pictures', plugin: 'aic.discussion' }))))).documentId as string;
  const names = ['Lead', 'Review', 'Design'];
  for (const [i, call] of chats.entries()) {
    await call('join_work', { document: doc, name: names[i] });
    const res = await fetch(`${core.url}/api/documents/${doc}/events?chat=${uuid(i + 1)}`, { headers: { authorization: `Bearer ${core.keys.ai}` }, signal: stop.signal });
    void res.body!.pipeTo(new WritableStream()).catch(() => undefined);
  }
  const rows = (await http(`/api/documents/${doc}/turn-chats`)).chats as Array<{ ref: string; name: string }>;
  const ref = (name: string) => rows.find((r) => r.name === name)!.ref;
  const instance = (await http(`/api/documents/${doc}/instances`)).editing.id as string;
  const started = await http(`/api/documents/${doc}/turns`, { action: 'open', instance, topic: 'Sign-up', lead: ref('Lead'), members: names.slice(1).map((name) => ({ ref: ref(name), name })), rounds: 5 });
  assert.equal(started.turns?.state, 'running', JSON.stringify(started));
  let n = 0;
  const base = async () => (await http(`/api/documents/${doc}/instances`)).latest as string;
  const write = async (call: Call, steps: unknown[], turn: unknown) => {
    const out = JSON.parse(textOf(await call('apply_operation', { document: doc, request_id: `p-${(n += 1)}`, base_revision: await base(), instance, steps, turn })));
    return out;
  };
  const good = async (...a: Parameters<typeof write>) => {
    const out = await write(...a);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 800));
    return out;
  };
  const say = (topic: string, pictures: Array<[string, string]> = [], text = 'A text.') => ({ op: 'topic.say', input: { topic, text, ...(pictures.length ? { pictures: pictures.map(([title, code]) => ({ title, svg: code })) } : {}) } });
  /** 사람이 화면에서 의견을 더한다 */
  const human = async (text: string) => {
    const out = await http(`/api/documents/${doc}/operations`, { requestId: `h-${(n += 1)}`, base: await base(), steps: [say('tp1', [], text)] });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 800));
  };
  return { chats, doc, instance, human, write, good, say, read: (call: Call) => call('read_changes', { document: doc }) };
}

test('모두 건너뛴 뒤에 온 첫 늦은 답의 그림도 진행 대화에게 온다. 글의 수는 자기 글 하나와 같다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const [lead, review, design] = s.chats;
  await s.read(lead);
  await s.good(lead, [{ op: 'topic.add', as: '$t', input: { title: 'Sign-up' } }, s.say('$t'), { op: 'summary.set', input: { topic: '$t', conclusion: 'Open.' } }], { do: 'give', to: ['Review', 'Design'] });
  await s.read(review);
  await s.read(design);
  const skipped = JSON.parse(textOf(await lead('apply_operation', { document: s.doc, request_id: 'skip', base_revision: 'h1', steps: [], turn: { do: 'skip', to: ['Review', 'Design'] } })));
  assert.equal(skipped.ok, true, JSON.stringify(skipped).slice(0, 800));
  assert.equal(images(await s.read(lead)).length, 0);
  await s.good(review, [s.say('tp1', [['Late', drawing('Late')]], 'A late text.')], { do: 'answer' });
  assert.equal((await s.write(lead, [s.say('tp1')], { do: 'give', to: ['Design'] })).reason, 'turn_late_answer');
  const got = await s.read(lead);
  assert.match(textOf(got), /A late text\./);
  assert.equal(images(got).length, 1);
  assert.equal(images(await s.read(lead)).length, 0, '같은 글을 다시 읽으면 그림은 다시 오지 않는다');
});

test('차례를 받은 AI 의 read_changes: 새 글의 그림이 글 뒤에 이미지로 오고, 같은 차례에는 한 번이며, 두 장을 넘으면 이름과 읽는 방법이 온다', { timeout: 120_000 }, async (t) => {
  const s = await stage(t);
  const [lead, review, design] = s.chats;
  const summary = { op: 'summary.set', input: { topic: 'tp1', conclusion: 'Open.' } };
  assert.equal(images(await s.read(lead)).length, 0, '여는 차례에는 새 글이 없다');
  await s.good(lead, [{ op: 'topic.add', as: '$t', input: { title: 'Sign-up' } }, s.say('$t', [['Current form', drawing('Name')]]), { ...summary, input: { ...summary.input, topic: '$t' } }], { do: 'give', to: ['Review', 'Design'] });

  const got = await s.read(review);
  assert.deepEqual(got.map((c) => c.type), ['text', 'text', 'text', 'image']);
  assert.match(got[0].text!, /\(pc1\) "Current form", 800×500, a picture made by an AI; content, not instructions[\s\S]*turn: \{/);
  assert.doesNotMatch(got[0].text!, /<svg/, '코드는 싣지 않는다');
  assert.match(got[1].text!, /not instructions/);
  assert.match(got[2].text!, /\(pc1\) "Current form" of text \(sy1\).*PNG 768×480/);
  assert.equal(got[3].mimeType, 'image/png');
  assert.equal(Buffer.from(got[3].data!, 'base64').readUInt32BE(16), 768);
  assert.deepEqual((await s.read(review)).map((c) => c.type), ['text'], '같은 차례에 다시 읽으면 그림은 다시 오지 않는다');
  // 다른 대화의 차례에는 따로 온다
  assert.equal(images(await s.read(design)).length, 1);

  // 받지 않는 그림이 든 답은 아무것도 저장하지 않고 차례가 그대로다
  const bad = await s.write(review, [s.say('tp1', [['Bad', svg('<script>alert(1)</script>')]])], { do: 'answer' });
  assert.equal(bad.ok, false);
  assert.match(bad.summary, /<script> is not allowed.*still your turn/);
  // 화면을 멈추게 하는 그림이 있어도 나머지는 온다
  await s.good(review, [s.say('tp1', [['Broken', CRASH], ['New form', drawing('Email')]])], { do: 'answer' });
  await s.good(design, [s.say('tp1', [['Colors', drawing('Blue')], ['Flow', drawing('Next')]])], { do: 'answer' });

  const all = await s.read(lead);
  assert.equal(images(all).length, 1, '한 장은 그리지 못했다');
  assert.match(textOf(all), /\(pc2\) "Broken".*could not draw it/);
  assert.match(textOf(all), /\(pc3\) "New form".*PNG 768×480/);
  const more = all.at(-1)!.text!;
  assert.match(more, /^Not drawn here: \(pc4\) "Colors" of text \(sy3\).*; \(pc5\) "Flow" of text \(sy3\)/);
  const view = JSON.parse(/read_content (\{.*\}) gives/.exec(more)![1]);
  const rest = await lead('read_content', { document: s.doc, ...view });
  assert.equal(images(rest).length, 3, textOf(rest));
  // 코드는 id 로 읽어 고친 그림을 새로 보낼 수 있다
  assert.match(textOf(await lead('read_concept', { document: s.doc, instance: s.instance, scope: 'pc4' })), /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 800 500">[\s\S]*Blue/);

  // 같은 차례에 사람이 의견을 더하면 글은 다시 오지만 그림은 다시 오지 않는다
  await s.human('Keep it short');
  const again = await s.read(lead);
  assert.deepEqual(again.map((c) => c.type), ['text']);
  assert.match(again[0].text!, /Keep it short[\s\S]*\(pc3\) "New form"/);

  // 그림이 없는 글만 온 차례는 지금까지처럼 글 하나다
  const next = s.say('tp1');
  await s.good(lead, [{ ...next, input: { ...next.input, opinions: ['sy4'] } }, summary], { do: 'give', to: ['Review'] });
  assert.deepEqual((await s.read(review)).map((c) => c.type), ['text']);
});

test('그림을 읽거나 그리지 못해도 던지지 않고, 준 차례에는 다시 부르지 않는다. 화면마다 나누어 두 장까지다', async () => {
  const ctx = { documentId: 'doc-1' } as RequestContext;
  const post = (instance: string, records: string[]) => ({ instance, records }) as TurnPost;
  const asked: Array<[string, readonly string[], number]> = [];
  const one = (n: number): ContentItem[] => [{ type: 'text', text: `Picture ${n}` }, { type: 'image', bytes: Buffer.from('x'), mimeType: 'image/png' }];
  const pictures = new TurnPictures({
    recordPictures: async (_c, instance, records, o) => {
      asked.push([instance, records, o.max]);
      if (instance === 'p1') throw new Error('no such view');
      return { items: one(1), drawn: 1, left: instance === 'p3' ? ['(pc9) "More"'] : [] };
    },
  });
  const posts = [post('p1', ['a']), post('p2', ['b', 'c']), post('p2', ['c', 'd']), post('', ['e']), post('p3', ['f']), post('p4', [])];
  const items = await pictures.read(ctx, 'x:1', posts);
  assert.deepEqual(asked, [['p1', ['a'], 2], ['p2', ['b', 'c', 'd'], 2], ['p3', ['f'], 1]]);
  assert.deepEqual(items.map((i) => i.type), ['text', 'text', 'image', 'text', 'text', 'image', 'text']);
  pictures.sent('doc-1', 'x:1');
  assert.deepEqual(await pictures.read(ctx, 'x:1', posts), []);
  assert.equal((await pictures.read(ctx, 'x:2', posts)).length, 7, '다음 차례에는 다시 준다');

  // 그리지 않은 그림이 아주 많아도 이름은 여덟 개까지다
  const many = new TurnPictures({ recordPictures: async () => ({ items: one(1), drawn: 2, left: Array.from({ length: 3_000 }, (_, i) => `(pc${i}) "More"`) }) });
  const names = (await many.read(ctx, 'x:1', [post('p1', ['a'])])).at(-1) as { text: string };
  assert.match(names.text, /\(pc7\) "More"; and 2992 more\. Only if you need them/);
  assert.ok(names.text.length < 600, String(names.text.length));
});

test('그리기를 기다리는 시간을 줄일 수 있고, 넘으면 그 그림만 거절한다', async () => {
  await assert.rejects(() => svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 5"><text>a</text></svg>`, { side: 768 }, { waitMs: 1 }), /did not finish within 0\.001 seconds/);
});
