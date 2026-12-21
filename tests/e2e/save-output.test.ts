// AI 가 화면의 출력 파일을 저장한다(MCP save_output, rawdev 2026-12-02 "svg 파일 저장도 ai가 할수 있게 하면 좋겠어", "녹화기능 있는 것들 모두").
// 사람의 저장(호스트의 POST .../outputs)과 같은 outputs 표에 새 줄로 두고, 기준은 받지 않고 지금 기준으로 낸다. 이 컴퓨터의 경로에는 쓰지 않고,
// 커서를 쥐지도 요구하지도 않는다. 화면은 output 알림에 저장한 파일 목록만 다시 읽고 내려받지 않는다.
// 사람은 실제 호스트 API 로, AI 는 MCP 로 부른다. 움직이는 SVG 는 마인드맵, 트리, 작업 트리의 재생 순서로 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { AI_SAVED_LINE } from '../../packages/core/src/concept/concept.ts';
import { GUIDE } from '../../packages/core/src/mcp/mcp.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { runner, story } from '../conformance/helpers.ts';
import { decodePng, PNG_SIGNATURE } from '../fixtures/png-decode.ts';
import { viewFixture } from '../fixtures/view-fixture.ts';
import { choose } from './start-helper.ts';

const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages');
const mindmap = runner.load(path.join(packages, 'plugin-mindmap'));
const tree = runner.load(path.join(packages, 'plugin-tree'));
const plan = runner.load(path.join(packages, 'plugin-plan'));

let storage: Storage;
let server: CoreServer;
let aiKey: string;
let humanKey: string;
let ai: Client;
let n = 0;
const rid = () => `save-output-${(n += 1)}`;

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([story, viewFixture, mindmap, tree, plan].map((p) => [p.manifest.id, p]));
  const engine = new Engine(storage, runner, plugins);
  // 커서를 켠 코어다. save_output 이 커서를 쥐지도 요구하지도 않는지 본다
  engine.cursorOn = true;
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
  ai = new Client({ name: 'save-output-ai', version: '1.0' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
});

after(async () => {
  await ai.close();
  await server.close();
  await storage.close();
  stopPngRenderer();
});

type Content = Array<{ type: string; text?: string }>;
const callRaw = async (tool: string, args: Record<string, unknown>) => (await ai.callTool({ name: tool, arguments: args })) as { content: Content; isError?: boolean };
const call = async (tool: string, args: Record<string, unknown>) => JSON.parse((await callRaw(tool, args)).content[0].text!);
const api = async (p: string, body?: unknown, key = humanKey) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
const outputsOf = async (doc: string) => (await api(`/api/documents/${doc}/outputs`)).outputs as Array<{ id: string; instance: string; base: string; format: string; fileName: string; bytes: number; createdBy: string }>;
const cursorOf = async (doc: string) => (await api(`/api/documents/${doc}/instances`)).cursor as { holder: string };
async function fileOf(doc: string, id: string): Promise<Buffer> {
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${id}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(res.status, 200);
  return Buffer.from(await res.arrayBuffer());
}
/** 사람의 화면이 저장한 것(호스트의 saveOutput 이 보내는 것과 같다). */
const personSave = async (doc: string, body: Record<string, unknown>) => api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'svg', ...body });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => T | null | undefined | false, what: string, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`기다리다 끝남: ${what}`);
    await sleep(20);
  }
}

/** 화면이 듣는 알림 연결. 받은 글을 모은다. */
async function listen(doc: string) {
  const ctl = new AbortController();
  const res = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${humanKey}` }, signal: ctl.signal });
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
    of: (kind: string) => [...state.text.matchAll(new RegExp(`event: ${kind}\\ndata: (\\S+)`, 'g'))].map((m) => m[1]),
    close: async () => {
      ctl.abort();
      await pump;
    },
  };
}

/** AI 가 새 작업을 만들고 조작을 보낸 뒤 커서를 돌려준다. */
async function work(plugin: string, title: string, steps: unknown[]) {
  const made = await choose(server.url, humanKey, await call('create_document', { title, plugin }));
  assert.equal(made.ok, true, JSON.stringify(made));
  const r = await call('apply_operation', { document: made.documentId, request_id: rid(), base_revision: made.revision, steps, done: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  return { doc: made.documentId, ids: r.ids as Record<string, string>, rev: r.revision as string };
}

/** 가운데(뿌리) 아래 가지 둘과 잎 하나, 그리고 가지 A 를 펴는 재생 순서 sq1. 마인드맵과 트리는 node.add, 작업 트리는 task.add 다. */
async function sequenceWork(plugin: string, op: 'node.add' | 'task.add', title: string) {
  const w = await work(plugin, title, [
    { op, as: '$c', input: { title: '가운데' } },
    { op, as: '$a', input: { parent: '$c', title: '가지 A' } },
    { op, as: '$b', input: { parent: '$c', title: '가지 B' } },
    { op, as: '$a1', input: { parent: '$a', title: 'A 의 잎' } },
  ]);
  const a = w.ids.$a;
  const steps = [
    { do: 'wait', seconds: 0.5 },
    { do: 'view', target: { node: a } },
    { do: 'unfold', node: a, together: true },
    { do: 'view', target: 'all', seconds: 1 },
  ];
  const r = await call('apply_operation', { document: w.doc, request_id: rid(), base_revision: w.rev, steps: [{ op: 'sequence.add', as: '$sq', input: { name: '가지 A 펴기', start: { folded: [a] }, steps } }], done: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.ids.$sq, 'sq1');
  return { doc: w.doc, a, c: w.ids.$c };
}

test('save_output 은 도구 목록에 있고 base 를 받지 않는다. 설명에 사람의 저장과 같다는 것, AIC 에 두고 사람이 파일로 원할 때만 작업 폴더 안의 그 화면의 폴더에 사본을 쓴다는 것과 덮어쓰기 규칙이 있다', async () => {
  const tool = (await ai.listTools()).tools.find((t) => t.name === 'save_output');
  assert.ok(tool, '도구가 있다');
  assert.deepEqual(Object.keys(tool.inputSchema.properties ?? {}).sort(), ['document', 'doing', 'done', 'format', 'instance', 'output', 'scale', 'size', 'tip', 'to_folder', 'view']);
  // 도구 설명은 짧고 온전한 규칙은 read_tool_guide 의 도구 절에 있다(rawdev 2026-12-19)
  assert.match(tool.description ?? '', /Only when the person wants a file; to_folder only when they want it in the work folder\./);
  const d = TOOL_GUIDE.save_output;
  // 작업 폴더(work-folder.md 15절 3번, 4번): 결과물은 AIC 에 두고, 10MB 를 넘는 것과 사람이 파일로 원한 사본만 폴더의 aic-outputs/ 에 쓰며, 코어가
  // 마지막에 쓴 그대로인 파일만 덮어쓴다
  for (const s of [
    "the same as the save button on the person's screen",
    'Each save makes a new output record',
    'AIC keeps it',
    'Only an output larger than 10MB (a large png) is written to the folder of that screen in the work folder instead (screen_folder in describe_document, aic-screens/<plugin id>/<instance id>/)',
    'Give to_folder: true only when the person wants the file in the work folder',
    'To write a copy of an output you already saved, give output with its id and nothing else',
    'overwritten only if it is still exactly what AIC wrote last',
    'Saved files list of the Outputs tab',
    'You cannot choose the path',
    'Save only when the person wants a file',
    '{ "sequence": "sq1" }',
    'views in describe_document',
    'It does not take the cursor',
  ]) {
    assert.ok(d.includes(s), `${s} / ${d}`);
  }
  // 설명이 같은 말을 하므로 안내문에서 뺐다(draft_guide_split.md 2.3절 Outputs 5번, Work folder 5번)
  assert.ok(!GUIDE.includes('save_output'), GUIDE);
});

test('AI 가 마인드맵을 svg 로 저장한다. 기본 형식은 svg 이고, 같은 기준의 사람 저장과 바이트까지 같으며, 저장한 파일 목록에 AI 가 저장한 것으로 든다', async () => {
  const { doc } = await sequenceWork('aic.mindmap', 'node.add', '마인드맵 저장');
  const saved = await call('save_output', { document: doc });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal('artifact' in saved, false, 'AI 의 답에는 글 결과물로 읽을 id 칸이 없다');
  const base = await latestOf(doc);
  assert.equal(saved.summary, `File ${saved.output}: ${saved.fileName} (${saved.bytes} bytes, base ${base}). ${AI_SAVED_LINE}`);
  assert.match(saved.fileName, /\.svg$/);
  const person = await personSave(doc, {});
  assert.equal(person.ok, true, JSON.stringify(person));
  assert.equal(person.fileName, saved.fileName);
  const mine = await fileOf(doc, saved.output);
  assert.ok(mine.equals(await fileOf(doc, person.output)), '같은 상태, 같은 기준이면 같은 바이트다');
  assert.equal(mine.length, saved.bytes);
  assert.match(mine.toString('utf8'), /^<svg /);
  // 목록(새것이 먼저)에는 둘 다 새 줄이고 누가 저장했는지 남는다. 출력의 기준은 지금 기준이다
  assert.deepEqual(
    (await outputsOf(doc)).map((o) => [o.id, o.instance, o.base, o.format, o.createdBy]),
    [
      [person.output, 'p1', base, 'svg', HUMAN_ID],
      [saved.output, 'p1', base, 'svg', AI_ID],
    ],
  );
});

for (const [plugin, op] of [
  ['aic.mindmap', 'node.add'],
  ['aic.tree', 'node.add'],
  ['aic.plan', 'task.add'],
] as const) {
  test(`${plugin}: 재생 순서의 움직이는 SVG 를 view { sequence } 로 저장한다. 같은 view 와 기준의 사람 저장과 바이트까지 같고, transparent 도 같다`, async () => {
    const { doc } = await sequenceWork(plugin, op, `${plugin} 움직이는 SVG`);
    const saved = await call('save_output', { document: doc, view: { sequence: 'sq1' } });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.ok(saved.summary.endsWith(`, view {"sequence":"sq1"}). ${AI_SAVED_LINE}`), saved.summary);
    const person = await personSave(doc, { view: { sequence: 'sq1' } });
    assert.equal(person.ok, true, JSON.stringify(person));
    assert.equal(saved.fileName, person.fileName);
    const moving = await fileOf(doc, saved.output);
    assert.ok(moving.equals(await fileOf(doc, person.output)), '사람이 [움직이는 SVG 저장] 으로 받는 것과 같다');
    assert.match(moving.toString('utf8'), /<animate/, '움직이는 SVG 다');
    // 보기 없이 저장한 그림과 다르다
    const still = await call('save_output', { document: doc });
    assert.equal(still.ok, true, JSON.stringify(still));
    assert.ok(!moving.equals(await fileOf(doc, still.output)));
    // 투명 배경도 화면과 같은 view 다
    const clear = await call('save_output', { document: doc, view: { sequence: 'sq1', transparent: true } });
    assert.equal(clear.ok, true, JSON.stringify(clear));
    const personClear = await personSave(doc, { view: { sequence: 'sq1', transparent: true } });
    const clearBytes = await fileOf(doc, clear.output);
    assert.ok(clearBytes.equals(await fileOf(doc, personClear.output)));
    assert.ok(!clearBytes.equals(moving), '흰 배경과 다르다');
    assert.equal((await outputsOf(doc)).length, 5);
  });
}

test('png 는 size 나 scale 로 저장하고, 같은 크기의 사람 저장과 바이트까지 같다. 크기의 거절은 아무것도 남기지 않는다', async () => {
  const w = await work('aic.fixture-view', '쪽지 PNG', [{ op: 'note.add', as: '$k', input: { text: '우유' } }]);
  const sized = await call('save_output', { document: w.doc, format: 'png', size: 64 });
  assert.equal(sized.ok, true, JSON.stringify(sized));
  const bytes = await fileOf(w.doc, sized.output);
  assert.ok(bytes.subarray(0, 8).equals(PNG_SIGNATURE));
  const png = decodePng(bytes);
  assert.equal(Math.max(png.width, png.height), 64);
  assert.deepEqual([sized.width, sized.height], [png.width, png.height]);
  assert.equal(sized.fileName, `notes-${png.width}x${png.height}.png`);
  assert.ok(sized.summary.endsWith(`, ${png.width}×${png.height}, base ${await latestOf(w.doc)}). ${AI_SAVED_LINE}`), sized.summary);
  const person = await personSave(w.doc, { format: 'png', size: 64 });
  assert.equal(person.ok, true, JSON.stringify(person));
  assert.ok(bytes.equals(await fileOf(w.doc, person.output)));
  // 보기와 배율을 함께: 쪽지 하나(20×20)를 2배. 이름은 플러그인이 보기에 준 이름에 픽셀 크기가 붙는다
  const one = await call('save_output', { document: w.doc, format: 'png', scale: 2, view: { note: w.ids.$k } });
  assert.equal(one.ok, true, JSON.stringify(one));
  assert.deepEqual([one.width, one.height, one.fileName], [40, 40, `notes-${w.ids.$k}-40x40.png`]);
  // 거절: 둘을 함께, 받지 않는 배율, 한도 밖, svg 의 크기
  for (const args of [{ format: 'png', scale: 2, size: 64 }, { format: 'png', scale: 3 }, { format: 'png', size: 8 }, { format: 'png', size: 5000 }, { format: 'svg', size: 64 }, { scale: 2 }]) {
    const r = await call('save_output', { document: w.doc, ...args });
    assert.deepEqual([r.ok, r.error], [false, 'INVALID_INPUT'], JSON.stringify([args, r]));
  }
  // 형식이 셋이 아니면 도구의 입력 검사가 거절한다
  assert.equal((await callRaw('save_output', { document: w.doc, format: 'gif' })).isError, true);
  assert.equal((await outputsOf(w.doc)).length, 3, '거절한 저장은 아무것도 남기지 않는다');
});

test('틀린 view 는 거절하고 아무것도 저장하지 않으며 output 알림도 없다. 저장마다 새 id 이고 앞 파일을 덮어쓰지 않는다. 저장하면 output 알림이 간다', async () => {
  const { doc } = await sequenceWork('aic.mindmap', 'node.add', '틀린 보기');
  const events = await listen(doc);
  try {
    const typo = await call('save_output', { document: doc, view: { sequnce: 'sq1' } });
    assert.deepEqual([typo.ok, typo.error, typo.reason], [false, 'INVALID_INPUT', 'view_unknown_key']);
    assert.ok(typo.summary.startsWith('view has unknown fields: sequnce. Nothing was saved. sequnce seems to mean sequence'), typo.summary);
    const gone = await call('save_output', { document: doc, view: { sequence: 'sq9' } });
    assert.deepEqual([gone.error, gone.reason], ['TARGET_NOT_FOUND', 'view_rejected']);
    assert.ok(gone.summary.split('\n')[0].endsWith('. Nothing was saved'), gone.summary);
    const notObject = await callRaw('save_output', { document: doc, view: 'sq1' });
    assert.equal(notObject.isError, true, '객체가 아닌 view 는 도구의 입력 검사가 거절한다');
    const html = await call('save_output', { document: doc, format: 'html', view: { sequence: 'sq1' } });
    assert.deepEqual([html.error, html.reason], ['UNSUPPORTED_CAPABILITY', 'view_rejected']);
    assert.deepEqual(await outputsOf(doc), []);
    await sleep(50);
    assert.deepEqual(events.of('output'), [], '거절한 저장은 알리지 않는다');

    const first = await call('save_output', { document: doc, view: { sequence: 'sq1' } });
    const second = await call('save_output', { document: doc, view: { sequence: 'sq1' } });
    assert.equal(first.ok && second.ok, true);
    assert.notEqual(first.output, second.output, '저장마다 새 id 다');
    assert.equal(first.fileName, second.fileName);
    assert.ok((await fileOf(doc, first.output)).equals(await fileOf(doc, second.output)));
    assert.deepEqual((await outputsOf(doc)).map((o) => o.id), [second.output, first.output], '앞 파일이 그대로 남는다(목록은 새것이 먼저)');
    // 화면은 output 알림을 받아 저장한 파일 목록을 다시 읽는다
    await waitFor(() => events.of('output').length === 2, 'output 알림 둘');
    assert.deepEqual(events.of('output'), [first.output, second.output]);
  } finally {
    await events.close();
  }
});

test('save_output 은 사람이 커서를 쥔 동안에도 되고 커서를 가져가지 않는다. 사람이 도로 가져온 뒤에도 거절되지 않는다', async () => {
  const { doc, c } = await sequenceWork('aic.tree', 'node.add', '커서와 저장');
  const events = await listen(doc);
  try {
    // 커서는 빈 상태로 시작한다(032 47절 2번, rawdev 2026-12-06). 예전에는 사람에게 있었으므로 이 시험은 사람이 [Edit] 으로 먼저 쥔다
    assert.equal((await cursorOf(doc)).holder, null);
    assert.equal((await api(`/api/documents/${doc}/cursor`, { action: 'edit' })).ok, true);
    assert.equal((await cursorOf(doc)).holder, 'human');
    const saved = await call('save_output', { document: doc, view: { sequence: 'sq1' } });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal((await cursorOf(doc)).holder, 'human', '커서는 사람에게 그대로 있다');
    // 사람은 곧바로 고친다(AI 가 커서를 가져갔다면 cursor_with_ai 로 거절된다)
    const human = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latestOf(doc), steps: [{ op: 'node.add', input: { parent: c, title: '사람이 더함' } }] });
    assert.equal(human.ok, true, JSON.stringify(human));
    // 사람이 쥔 동안 AI 의 고침은 수락을 기다리므로(032 47절 6번) 사람이 [Done] 으로 먼저 돌려준다. 예전에는 AI 가 바로 썼다
    assert.equal((await api(`/api/documents/${doc}/cursor`, { action: 'done' })).ok, true);

    // AI 가 고치는 중에 사람이 커서를 도로 가져왔다([Force take back]). 그 AI 의 쓰기는 다시 읽을 때까지 거절되지만 저장은 개념을 바꾸지 않으므로 된다
    const edit = await call('apply_operation', { document: doc, request_id: rid(), base_revision: await latestOf(doc), steps: [{ op: 'node.add', input: { parent: c, title: 'AI 가 더함' } }] });
    assert.equal(edit.ok, true, JSON.stringify(edit));
    assert.equal((await cursorOf(doc)).holder, 'ai');
    assert.equal((await api(`/api/documents/${doc}/cursor`, { action: 'take' })).ok, true);
    const afterTake = await call('save_output', { document: doc });
    assert.equal(afterTake.ok, true, JSON.stringify(afterTake));
    assert.equal((await cursorOf(doc)).holder, 'human');
    // 사람이 더한 노드와 AI 가 더한 노드가 모두 든 지금 기준의 그림이다
    const text = (await fileOf(doc, afterTake.output)).toString('utf8');
    assert.ok(text.includes('사람이 더함') && text.includes('AI 가 더함'), text.slice(0, 200));
    await sleep(50);
    // 커서 알림은 사람의 [Edit](human), [Done](empty), AI 의 고침(ai), 사람이 가져온 것(human) 넷뿐이다. 저장은 커서를 바꾸지 않았다
    assert.deepEqual(events.of('cursor'), ['human', 'empty', 'ai', 'human']);

    // AI 가 커서를 쥔 동안 done 을 적으면 다른 도구처럼 빈 상태로 돌려준다. 가져온 사람이 [Done] 으로 먼저 돌려준다
    await callRaw('read_changes', { document: doc });
    assert.equal((await api(`/api/documents/${doc}/cursor`, { action: 'done' })).ok, true);
    const again = await call('apply_operation', { document: doc, request_id: rid(), base_revision: await latestOf(doc), steps: [{ op: 'node.add', input: { parent: c, title: '다시 더함' } }] });
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal((await cursorOf(doc)).holder, 'ai');
    const released = await call('save_output', { document: doc, done: true });
    assert.equal(released.ok, true, JSON.stringify(released));
    assert.equal((await cursorOf(doc)).holder, null);
  } finally {
    await events.close();
  }
});

test('renderOutput 이 없는 플러그인은 UNSUPPORTED_CAPABILITY 이고 아무것도 남지 않는다. instance 로 편집 인스턴스가 아닌 화면도 저장한다', async () => {
  const made = await choose(server.url, humanKey, await call('create_document', { title: '이야기와 쪽지', plugin: 'aic.story' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  const doc = made.documentId;
  const no = await call('save_output', { document: doc });
  assert.deepEqual([no.ok, no.error], [false, 'UNSUPPORTED_CAPABILITY']);
  assert.equal(no.summary, 'aic.story does not output files');
  assert.deepEqual(await outputsOf(doc), []);
  // 쪽지 그림 화면을 더한다. 편집 인스턴스는 그대로 이야기(p1)다
  const added = await call('add_instance', { document: doc, request_id: rid(), base_revision: made.revision, package: 'aic.fixture-view', done: true });
  assert.equal(added.ok, true, JSON.stringify(added));
  const saved = await call('save_output', { document: doc, instance: added.instance });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.fileName, 'notes.svg');
  assert.deepEqual((await outputsOf(doc)).map((o) => [o.id, o.instance]), [[saved.output, added.instance]]);
  // 사람의 화면은 편집 인스턴스의 화면만 저장한다(지금까지와 같다)
  const person = await api(`/api/documents/${doc}/outputs`, { instance: added.instance, base: await latestOf(doc), format: 'svg' });
  assert.deepEqual([person.ok, person.error], [false, 'INVALID_STATE']);
  // 없는 인스턴스
  const missing = await call('save_output', { document: doc, instance: 'p99' });
  assert.deepEqual([missing.ok, missing.error], [false, 'TARGET_NOT_FOUND']);
  assert.equal((await outputsOf(doc)).length, 1);
});

test('사람의 저장은 그대로 화면이 그린 기준을 요구한다. 옛 기준은 STALE_BASE 이고 아무것도 남지 않는다. AI 의 저장은 기준이 없어 지금 기준으로 된다', async () => {
  const w = await work('aic.fixture-view', '옛 기준', [{ op: 'note.add', input: { text: '우유' } }]);
  const old = await latestOf(w.doc);
  const r = await call('apply_operation', { document: w.doc, request_id: rid(), base_revision: old, steps: [{ op: 'note.add', input: { text: '빵' } }], done: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  const now = await latestOf(w.doc);
  assert.notEqual(now, old);
  const stale = await api(`/api/documents/${w.doc}/outputs`, { base: old, format: 'svg' });
  assert.deepEqual([stale.ok, stale.error], [false, 'STALE_BASE']);
  assert.equal(stale.summary, `Something changed after base ${old} that the screen drew (now ${now}). Draw again, then save`);
  const noBase = await api(`/api/documents/${w.doc}/outputs`, { format: 'svg' });
  assert.deepEqual([noBase.ok, noBase.error, noBase.summary], [false, 'INVALID_INPUT', 'base must be the base revision the screen drew']);
  assert.deepEqual(await outputsOf(w.doc), []);
  const saved = await call('save_output', { document: w.doc });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual((await outputsOf(w.doc)).map((o) => o.base), [now]);
});

test('호스트 화면은 output 알림에 저장한 파일 목록만 다시 읽고 내려받지 않는다. 내려받기는 화면의 saveOutput 이 부른 저장 뒤와 [내려받기] 뿐이다', async () => {
  const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(host.includes("else if (kind === 'output') refreshOutputs();"), 'output 알림은 목록을 다시 읽는 것 하나다');
  const from = host.indexOf('let outputList = [];');
  const to = host.indexOf('\n/**\n * 키를 머리글로 보내 받은 바이트를', from);
  assert.ok(from > 0 && to > from);
  const downloads: unknown[] = [];
  const clicks: Array<() => unknown> = [];
  const el = { hidden: true, children: [] as unknown[], replaceChildren(...c: unknown[]) { this.children = c; } };
  const env = vm.createContext({
    t: (s: string) => s,
    documentId: 'd1',
    outputListEl: el,
    api: async () => ({ ok: true, outputs: [{ id: 'out1', fileName: 'map.svg', base: 'h3', bytes: 2048, createdBy: AI_ID }] }),
    h: (tag: string, attrs: object, ...children: unknown[]) => ({ tag, attrs, children }),
    button: (label: string, onClick: () => unknown) => {
      clicks.push(onClick);
      return { button: label };
    },
    downloadOutput: async (...args: unknown[]) => {
      downloads.push(args);
      return 0;
    },
    setStatus: () => undefined,
    reducedNote: () => '',
    // 결과물 탭 위쪽의 작업 폴더 줄(work-folder.md 12절 28번)이 읽는 상태. 이 시험은 폴더를 쓰지 않는 작업이다
    folderState: null,
    homeData: null,
  });
  vm.runInContext(host.slice(from, to), env);
  await vm.runInContext('refreshOutputs()', env);
  assert.equal(el.hidden, false);
  assert.equal(el.children.length, 2, '제목과 줄 하나');
  assert.deepEqual(downloads, [], '목록을 다시 읽기만 하고 내려받지 않는다');
  // 사람이 [내려받기] 를 누를 때만 받는다
  await clicks[0]();
  assert.deepEqual(downloads, [['out1', 'map.svg']]);
});
