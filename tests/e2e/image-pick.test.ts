// 코어가 그리는 PNG(032 30절 10번), AI 의 그림 읽기 read_image(12번), 화면에서 고르기만 한 것(11번)의 끝에서 끝까지.
// 사람은 실제 호스트 API 로, AI 는 MCP 로 부른다. 그림은 SVG 를 내는 시험용 패키지(tests/fixtures/svg-fixture.ts)로 만든다.
import { koreanHost } from './host-lang.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, Generations, HUMAN_ID, openStorage, Reads, Switches, type Storage } from '../../packages/core/src/index.ts';
import { GUIDE } from '../../packages/core/src/mcp/mcp.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';
import { decodePng, PNG_SIGNATURE } from '../fixtures/png-decode.ts';
import { svgFixture } from '../fixtures/svg-fixture.ts';
import { viewFixture } from '../fixtures/view-fixture.ts';
import { choose } from './start-helper.ts';

const html = runner.load(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/plugin-html-design'));

let storage: Storage;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let n = 0;
const rid = () => `img-pick-${(n += 1)}`;

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([story, html, fixture, svgFixture, viewFixture].map((p) => [p.manifest.id, p]));
  engine = new Engine(storage, runner, plugins);
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
});

async function connect() {
  const client = new Client({ name: 'image-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
type Content = Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
const callRaw = async (c: Client, tool: string, args: Record<string, unknown>) => (await c.callTool({ name: tool, arguments: args })) as { content: Content; isError?: boolean };
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => (await callRaw(c, tool, args)).content[0].text!;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));
const api = async (p: string, body?: unknown, key = humanKey) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;

/** 시험용 그림 작업. 쪽지 하나(20×20 그림)로 시작한다. */
async function drawing(ai: Client, title: string) {
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title, plugin: 'aic.fixture-svg' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  const doc = made.documentId;
  const body = (await call(ai, 'read_concept', { document: doc, form: 'json' })).body as { notes: Array<{ id: string }> };
  return { doc, first: body.notes[0].id };
}

test('capabilities: renderOutput 이 svg 를 내는 플러그인에만 png 가 있고, 고른 것 알리기(conceptPick)는 선택과 같은 때 참이다', async () => {
  const ai = await connect();
  const { doc } = await drawing(ai, '능력');
  const caps = await api(`/api/capabilities?document=${doc}`);
  assert.deepEqual(caps.output, ['html', 'svg', 'png']);
  assert.equal(caps.conceptSelection, true);
  assert.equal(caps.conceptPick, true);
  const other = await api(`/api/capabilities?document=${doc}&instance=p99`);
  assert.equal(other.conceptPick, false);
  assert.deepEqual(other.output, []);
  // HTML 디자인은 renderOutput 이 html 만 낸다
  const h = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '페이지', plugin: 'aic.html-design' }));
  assert.deepEqual((await api(`/api/capabilities?document=${h.documentId}`)).output, ['html', 'svg']);
  const s = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '이야기', plugin: 'aic.story' }));
  assert.deepEqual((await api(`/api/capabilities?document=${s.documentId}`)).output, []);
  await ai.close();
});

test('PNG 저장: 코어가 svg 를 그려 PNG 바이트 그대로 보관하고 내려받는다. 크기는 scale 이나 size 이고 배경은 투명하다', async () => {
  const ai = await connect();
  const { doc } = await drawing(ai, 'PNG 저장');
  const base = await latestOf(doc);
  const saved = await api(`/api/documents/${doc}/outputs`, { base, format: 'png', scale: 2 });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.fileName, 'notes-40x40.png');
  assert.deepEqual([saved.width, saved.height], [40, 40]);
  assert.match(saved.summary, /40×40/);

  const list = await api(`/api/documents/${doc}/outputs`);
  assert.equal(list.outputs[0].mediaType, 'image/png');
  assert.equal(list.outputs[0].format, 'png');
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${saved.output}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('content-disposition'), `attachment; filename="notes-40x40.png"; filename*=UTF-8''notes-40x40.png`);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.ok(bytes.subarray(0, 8).equals(PNG_SIGNATURE), '글로 바꾸지 않은 PNG 바이트다');
  assert.equal(bytes.length, saved.bytes);
  assert.equal(Number(res.headers.get('content-length')), bytes.length);
  const png = decodePng(bytes);
  assert.deepEqual([png.width, png.height], [40, 40]);
  assert.equal(png.alpha(0, 0), 0, '모서리는 투명하다');
  assert.deepEqual(png.rgba(20, 20), [221, 0, 0, 255], '가운데는 그린 네모다');

  // 가장 긴 변으로 정하면 그 크기다. 크기를 빼면 SVG 의 원래 크기다
  const sized = await api(`/api/documents/${doc}/outputs`, { base, format: 'png', size: 64 });
  assert.equal(sized.fileName, 'notes-64x64.png');
  const natural = await api(`/api/documents/${doc}/outputs`, { base, format: 'png' });
  assert.equal(natural.fileName, 'notes-20x20.png');
  // svg 는 전처럼 글 그대로다
  const svg = await api(`/api/documents/${doc}/outputs`, { base, format: 'svg' });
  assert.equal(svg.fileName, 'notes.svg');
  const svgText = await (await fetch(`${server.url}/api/documents/${doc}/outputs/${svg.output}/file`, { headers: { authorization: `Bearer ${humanKey}` } })).text();
  assert.match(svgText, /^<svg /);

  // 거절: 배율, 둘을 함께, png 가 아닌 형식의 크기, 너무 큰 그림, svg 를 내지 않는 플러그인
  const post = (b: Record<string, unknown>, d = doc) => api(`/api/documents/${d}/outputs`, { base, format: 'png', ...b });
  assert.equal((await post({ scale: 3 })).error, 'INVALID_INPUT');
  assert.equal((await post({ scale: 2, size: 64 })).error, 'INVALID_INPUT');
  assert.equal((await post({ size: 8 })).error, 'INVALID_INPUT');
  assert.equal((await post({ size: 5000 })).error, 'INVALID_INPUT');
  assert.equal((await post({ format: 'svg', scale: 2 })).error, 'INVALID_INPUT');
  const h = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '페이지 PNG', plugin: 'aic.html-design' }));
  const started = await call(ai, 'apply_operation', { document: h.documentId, request_id: rid(), base_revision: h.revision, steps: [{ op: 'page.start', input: { sample: 'photo-first', reason: '시험' } }] });
  assert.equal(started.ok, true, JSON.stringify(started));
  const refused = await api(`/api/documents/${h.documentId}/outputs`, { base: started.revision, format: 'png' });
  assert.equal(refused.error, 'UNSUPPORTED_CAPABILITY');
  assert.match(refused.summary, /does not produce SVG, so it cannot be saved as PNG/);
  assert.equal((await api(`/api/documents/${doc}/outputs`)).outputs.length, 4, '거절한 것은 남지 않는다');
  await ai.close();
});

test('read_image: 그림 내용(image/png)과 한 줄을 돌려주고, 크기와 revision 을 지킨다. SVG 를 내지 않는 플러그인은 거절한다', async () => {
  const ai = await connect();
  const { doc } = await drawing(ai, '그림 읽기');
  const first = await latestOf(doc);
  const out = await callRaw(ai, 'read_image', { document: doc, doing: '그린 것을 확인한다' });
  assert.equal(out.isError, undefined);
  assert.equal(out.content[0].type, 'image');
  assert.equal(out.content[0].mimeType, 'image/png');
  const png = decodePng(Buffer.from(out.content[0].data!, 'base64'));
  assert.deepEqual([png.width, png.height], [512, 512], '빼면 가장 긴 변이 512 다');
  assert.equal(png.alpha(0, 0), 0);
  assert.equal(out.content[1].type, 'text');
  assert.match(out.content[1].text!, new RegExp(`^Picture: work ${doc}, screen p1 \\(aic\\.fixture-svg\\), my current state \\(base revision ${first}\\), PNG 512×512 pixels \\(SVG original size 20×20\\)`));

  // 작은 크기로 받는다
  const small = await callRaw(ai, 'read_image', { document: doc, size: 32 });
  assert.deepEqual([decodePng(Buffer.from(small.content[0].data!, 'base64')).width], [32]);
  // 쪽지를 더하면 그림이 넓어진다. 앞 revision 을 주면 그때의 그림이다
  const added = await call(ai, 'apply_operation', { document: doc, request_id: rid(), base_revision: first, steps: [{ op: 'note.add', input: { text: '둘째' } }] });
  assert.equal(added.ok, true, JSON.stringify(added));
  const now = decodePng(Buffer.from((await callRaw(ai, 'read_image', { document: doc, size: 64 })).content[0].data!, 'base64'));
  assert.deepEqual([now.width, now.height], [64, 32]);
  const then = await callRaw(ai, 'read_image', { document: doc, size: 64, revision: first });
  assert.deepEqual([decodePng(Buffer.from(then.content[0].data!, 'base64')).height], [64]);
  assert.match(then.content[1].text!, new RegExp(`state at revision ${first}`));

  // 사람이 바꾼 것은 AI 의 지금 상태에 아직 없다고 적는다(read_concept 와 같은 규칙)
  const human = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: added.revision, steps: [{ op: 'note.add', input: { text: '사람' } }] });
  assert.equal(human.ok, true, JSON.stringify(human));
  const mine = await callRaw(ai, 'read_image', { document: doc, size: 64 });
  assert.deepEqual([decodePng(Buffer.from(mine.content[0].data!, 'base64')).height], [32], '아직 합치지 않은 사람의 쪽지는 그리지 않는다');
  assert.match(mine.content[1].text!, new RegExp(`The person's screen also has changes by other participants not yet in the shared history \\(${human.revision}\\), and they are not in this picture`));

  // 활동에는 작업 도구로 적힌다
  const activity = await api(`/api/documents/${doc}/activity`);
  assert.equal(activity.ai[0].lastCall.tool, 'read_image');

  // 거절: 범위 밖의 크기, 없는 revision, SVG 를 내지 않는 플러그인
  assert.equal((await callRaw(ai, 'read_image', { document: doc, size: 8 })).isError, true);
  assert.equal((await callRaw(ai, 'read_image', { document: doc, size: 2048 })).isError, true);
  assert.equal(JSON.parse((await callRaw(ai, 'read_image', { document: doc, revision: 'h999' })).content[0].text!).error, 'TARGET_NOT_FOUND');
  const s = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '이야기 그림', plugin: 'aic.story' }));
  const refused = JSON.parse((await callRaw(ai, 'read_image', { document: s.documentId })).content[0].text!);
  assert.equal(refused.error, 'UNSUPPORTED_CAPABILITY');
  assert.match(refused.summary, /does not produce SVG pictures, so it cannot be read as a picture\. Read it as text with read_concept/);
  await ai.close();
});

test('read_image 의 view: describe_document 에 받는 보기가 실리고, 보기 조건으로 한 부분을 받으며, 모르는 칸과 받지 않는 값은 이유와 받는 칸 목록과 함께 거절된다(032 30절 13번)', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '보기 조건', plugin: 'aic.fixture-view' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  const doc = made.documentId;
  const note = ((await call(ai, 'read_concept', { document: doc, form: 'json' })).body as { notes: Array<{ id: string }> }).notes[0].id;

  // AI 는 받는 보기를 describe_document 에서 읽는다
  const described = await call(ai, 'describe_document', { document: doc });
  assert.deepEqual(
    (described.views as Array<{ summary: string; input: object; example: object }>).map((v) => [v.summary, Object.keys(v.input), v.example]),
    [
      ['쪽지 하나만 본다', ['note'], { note: 'k1' }],
      ['차례로 몇 칸을 본다', ['from', 'count'], { from: 0, count: 2 }],
    ],
  );

  const out = await callRaw(ai, 'read_image', { document: doc, size: 64, view: { note } });
  assert.equal(out.content[0].type, 'image');
  const png = decodePng(Buffer.from(out.content[0].data!, 'base64'));
  assert.deepEqual([png.width, png.height], [64, 64]);
  assert.ok(out.content[1].text!.includes(`view {"note":"${note}"} (this is the picture of this view, not the whole)`), out.content[1].text);

  const unknown = JSON.parse((await callRaw(ai, 'read_image', { document: doc, view: { nota: note } })).content[0].text!);
  assert.deepEqual([unknown.ok, unknown.error, unknown.reason], [false, 'INVALID_INPUT', 'view_unknown_key']);
  assert.deepEqual(unknown.details, { unknown: ['nota'], accepted: ['note', 'from', 'count'], suggestions: { nota: 'note' } });
  assert.ok(unknown.summary.startsWith('view has unknown fields: nota. Nothing was read. nota seems to mean note'), unknown.summary);
  assert.ok(unknown.summary.includes('- 쪽지 하나만 본다: note(쪽지의 record id). Example {"note":"k1"}'), unknown.summary);

  const rejected = JSON.parse((await callRaw(ai, 'read_image', { document: doc, view: { note: 'k999' } })).content[0].text!);
  assert.deepEqual([rejected.error, rejected.reason], ['TARGET_NOT_FOUND', 'view_rejected']);
  assert.ok(rejected.summary.startsWith('쪽지 k999 가 없다. Nothing was read'), rejected.summary);

  // 보기를 밝히지 않은 플러그인
  const plain = await drawing(ai, '보기 없는 그림');
  const unsupported = JSON.parse((await callRaw(ai, 'read_image', { document: plain.doc, view: { note: plain.first } })).content[0].text!);
  assert.deepEqual([unsupported.error, unsupported.reason], ['UNSUPPORTED_CAPABILITY', 'view_unsupported']);
  // 객체가 아닌 view 는 도구의 입력 검사에서 걸린다
  assert.equal((await callRaw(ai, 'read_image', { document: doc, view: 'q.1' })).isError, true);
  await ai.close();
});

/** 화면에서 고른 것. 쪽지 그림의 선택 내용은 { format, note } 이다. */
const pick = (base: string, note: string) => ({ base, payload: { format: 'aic.fixture-svg/selection-1', note }, records: [note] });

test('고르기만 한 것: 사람 키로 알리면 read_selection 이 보낸 선택과 나누어 플러그인의 설명과 함께 보이고, null 이나 선택 보내기로 지워진다', async () => {
  const ai = await connect();
  const { doc, first } = await drawing(ai, '고른 것');
  const base = await latestOf(doc);
  // 아무것도 없을 때는 전과 같다
  assert.match(await callText(ai, 'read_selection', { document: doc }), /^Current selection: none\n/);

  assert.deepEqual(await api(`/api/documents/${doc}/picks`, { pick: pick(base, first) }), { ok: true });
  const read = await callText(ai, 'read_selection', { document: doc });
  const lines = read.split('\n');
  assert.match(lines[0], /^Sent selection: none\. Below is what the person only picked on the screen and did not send with \[Send to AI\]$/);
  assert.match(lines[1], new RegExp(`^Base revision ${base}\\.`));
  assert.match(read, new RegExp(`\\n\\nPicked on screen now \\(not sent\\): picked by .+ on screen p1 \\(aic\\.fixture-svg\\) \\d+ seconds ago \\(.+\\), base the screen drew ${base}\\n`));
  assert.match(read, /It was not sent, so it has no selection id\. For operations you make because of it, leave apply_operation's selection empty/);
  assert.match(read, new RegExp(`Covered records: ${first}\\n`));
  assert.match(read, new RegExp(`가리킨 쪽지: \\(${first}\\) 지금 글 "처음 쪽지"`), '플러그인의 describeSelection 이 설명한다');
  assert.match(await callText(ai, 'read_concept', { document: doc }), /\nPicked on screen now \(not sent\): screen p1, \d+ seconds ago\. Read it with read_selection/);

  // 같은 화면에서 다시 고르면 덮어쓴다. 지운 쪽지를 고르면 거절한다(보내는 선택과 같은 검사)
  const second = await call(ai, 'apply_operation', { document: doc, request_id: rid(), base_revision: base, steps: [{ op: 'note.add', as: '$n', input: { text: '둘째 쪽지' } }] });
  const again = await api(`/api/documents/${doc}/picks`, { instance: 'p1', pick: pick(second.revision, second.ids.$n) });
  assert.equal(again.ok, true, JSON.stringify(again));
  const read2 = await callText(ai, 'read_selection', { document: doc });
  assert.match(read2, /둘째 쪽지/);
  assert.doesNotMatch(read2, /처음 쪽지/);
  assert.equal((await api(`/api/documents/${doc}/picks`, { pick: { ...pick(base, first), records: ['k999'] } })).error, 'TARGET_NOT_FOUND');
  assert.equal((await api(`/api/documents/${doc}/picks`, { pick: pick('h999', first) })).error, 'INVALID_INPUT');
  assert.equal((await api(`/api/documents/${doc}/picks`, { pick: { ...pick(base, first), payload: 'x' } })).error, 'INVALID_INPUT');
  assert.equal((await api(`/api/documents/${doc}/picks`, { instance: 'p99', pick: pick(base, first) })).error, 'INVALID_STATE');
  assert.equal((await api(`/api/documents/${doc}/picks`, {})).error, 'INVALID_INPUT', 'pick 이 없으면 거절한다');

  // AI 키는 알리지 못한다
  const byAi = await api(`/api/documents/${doc}/picks`, { pick: pick(base, first) }, aiKey);
  assert.equal(byAi.error, 'PERMISSION_DENIED');
  assert.equal((await api(`/api/documents/${doc}/picks`, { pick: null }, aiKey)).error, 'PERMISSION_DENIED');

  // null 이면 지운다
  assert.deepEqual(await api(`/api/documents/${doc}/picks`, { instance: 'p1', pick: null }), { ok: true, cleared: true });
  assert.match(await callText(ai, 'read_selection', { document: doc }), /^Current selection: none\n/);
  assert.doesNotMatch(await callText(ai, 'read_selection', { document: doc }), /Picked on screen now/);

  // 같은 화면에서 선택을 보내면 보낸 선택이 대신한다
  const latest = await latestOf(doc);
  assert.equal((await api(`/api/documents/${doc}/picks`, { pick: pick(latest, first) })).ok, true);
  assert.match(await callText(ai, 'read_selection', { document: doc }), /Picked on screen now/);
  const shared = await api(`/api/documents/${doc}/concept-selections`, { role: 'change', said: '이 쪽지', ...pick(latest, first) });
  assert.equal(shared.ok, true, JSON.stringify(shared));
  const after = await callText(ai, 'read_selection', { document: doc });
  assert.match(after, new RegExp(`^Selection ${shared.selection} \\(current selection\\)`));
  assert.doesNotMatch(after, /Picked on screen now/);

  // 보낸 선택이 있는데 다시 고르면 둘이 나뉘어 나온다. 선택 id 를 주어 읽으면 고른 것은 붙지 않는다
  assert.equal((await api(`/api/documents/${doc}/picks`, { pick: pick(latest, second.ids.$n) })).ok, true);
  const both = await callText(ai, 'read_selection', { document: doc });
  assert.match(both, new RegExp(`^Selection ${shared.selection} \\(current selection\\)[\\s\\S]+\\n\\nPicked on screen now \\(not sent\\): `));
  assert.doesNotMatch(await callText(ai, 'read_selection', { document: doc, selection: shared.selection }), /Picked on screen now/);
  await ai.close();
});

test('고르기만 한 것은 알림을 보내지 않고 aic watch 가 읽는 /waiting 의 선택에도 들지 않는다', async () => {
  const ai = await connect();
  const { doc, first } = await drawing(ai, '깨우지 않음');
  const base = await latestOf(doc);
  const ctl = new AbortController();
  const res = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${aiKey}` }, signal: ctl.signal });
  const reader = res.body!.getReader();
  const seen: string[] = [];
  const reading = (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (done) return;
      seen.push(dec.decode(value));
    }
  })();
  assert.equal((await api(`/api/documents/${doc}/picks`, { pick: pick(base, first) })).ok, true);
  assert.equal((await api(`/api/documents/${doc}/picks`, { pick: null })).ok, true);
  assert.equal((await api(`/api/documents/${doc}/picks`, { pick: pick(base, first) })).ok, true);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await api(`/api/documents/${doc}/waiting`, undefined, aiKey)).selection, null);
  // 보낸 선택은 알린다. 듣는 연결이 살아 있었다는 것을 함께 본다
  const shared = await api(`/api/documents/${doc}/concept-selections`, { role: 'reference', ...pick(base, first) });
  assert.equal(shared.ok, true, JSON.stringify(shared));
  await new Promise((r) => setTimeout(r, 300));
  ctl.abort();
  await reading;
  // aic watch 가 깨는 알림(switch, selection, start)만 본다. AI 키로 연결을 열면 activity 알림은 나간다
  const events = seen
    .join('')
    .split('\n\n')
    .filter((b) => /^event: (switch|selection|start)\n/.test(b));
  assert.deepEqual(events, [`event: selection\ndata: ${shared.selection}`], '고른 것으로는 알림이 없고 보낸 선택 하나만 있다');
  await ai.close();
});

test('고르기만 한 것: 편집 인스턴스를 옮기면 앞 화면의 것은 AI 에게 보이지 않고 지워진다', async () => {
  const ai = await connect();
  const { doc, first } = await drawing(ai, '옮김');
  const added = await call(ai, 'add_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), package: 'aic.fixture', title: '쪽지함' });
  assert.equal(added.ok, true, JSON.stringify(added));
  const base = await latestOf(doc);
  assert.equal((await api(`/api/documents/${doc}/picks`, { pick: pick(base, first) })).ok, true);
  const sw = new Switches(engine);
  const p = await sw.propose({ documentId: doc, participant: AI_ID }, { requestId: rid(), base, to: 'p2' });
  assert.ok(p.ok, JSON.stringify(p));
  const c = await sw.act({ documentId: doc, participant: HUMAN_ID }, { requestId: rid(), base: await latestOf(doc), proposal: p.proposal.id, action: 'agree' });
  assert.ok(c.ok && c.switched, JSON.stringify(c));
  assert.doesNotMatch(await callText(ai, 'read_selection', { document: doc }), /Picked on screen now/);
  assert.doesNotMatch(await callText(ai, 'read_concept', { document: doc }), /Picked on screen now/);
  assert.deepEqual(engine.picks.list(doc), [], '읽을 때 지운다');
  await ai.close();
});

test('결과물 탭에서 끌어 고르기만 한 글도 read_selection 이 고른 글과 장면으로 읽고, 남기면(선택 저장) 지워진다', async () => {
  const ai = await connect();
  const reads = new Reads(engine);
  const gens = new Generations(engine, reads);
  const made = await engine.createDocument({ participant: AI_ID }, { title: '결과물 고르기', plugin: 'aic.story' });
  const doc = made.documentId;
  const aiCtx = { documentId: doc, participant: AI_ID };
  const r = await engine.apply(aiCtx, { requestId: rid(), base: made.revision, steps: [{ op: 'row.add', as: '$장면', input: { list: 'scene', lines: ['장면 줄'] } }] });
  assert.ok(r.ok, JSON.stringify(r));
  const g = await gens.begin(aiCtx, { requestId: rid(), base: r.revision, scope: [r.ids.$장면], medium: 'text' });
  assert.ok(g.ok, JSON.stringify(g));
  const text = '영희가 역에 닿았다.';
  const f = await gens.finish(aiCtx, { generation: g.generation, body: `<<${r.ids.$장면}>>\n${text}` });
  assert.ok(f.ok, JSON.stringify(f));
  const range = { artifact: f.artifact, start: 0, end: 2, text: '영희' };
  assert.deepEqual(await api(`/api/documents/${doc}/picks`, { kind: 'artifact', pick: range }), { ok: true });
  const read = await callText(ai, 'read_selection', { document: doc });
  assert.match(read, /^Sent selection: none\./);
  assert.match(read, new RegExp(`Picked on screen now \\(not sent\\): text of output ${f.artifact} picked by .+ \\d+ seconds ago \\(.+\\)\\nIt was not sent, so it has no selection id`));
  assert.match(read, /Picked text: "영희"/);
  assert.match(read, new RegExp(`Linked scenes: ${r.ids.$장면}`));
  assert.match(await callText(ai, 'read_concept', { document: doc }), new RegExp(`Picked on screen now \\(not sent\\): text of output ${f.artifact}, \\d+ seconds ago`));
  // 범위가 맞지 않으면 거절한다. AI 키는 알리지 못한다
  assert.equal((await api(`/api/documents/${doc}/picks`, { kind: 'artifact', pick: { ...range, text: '철수' } })).error, 'INVALID_INPUT');
  assert.equal((await api(`/api/documents/${doc}/picks`, { kind: 'artifact', pick: range }, aiKey)).error, 'PERMISSION_DENIED');
  assert.equal((await api(`/api/documents/${doc}/picks`, { kind: 'other', pick: range })).error, 'INVALID_INPUT');
  // 남기면 보낸 선택이 대신한다
  const saved = await api(`/api/documents/${doc}/selections`, { ...range, words: '이 이름' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const after = await callText(ai, 'read_selection', { document: doc });
  assert.match(after, new RegExp(`^Selection ${saved.selection} \\(current selection\\)`));
  assert.doesNotMatch(after, /Picked on screen now/);
  // null 로 지운다
  assert.equal((await api(`/api/documents/${doc}/picks`, { kind: 'artifact', pick: range })).ok, true);
  assert.deepEqual(await api(`/api/documents/${doc}/picks`, { kind: 'artifact', pick: null }), { ok: true, cleared: true });
  assert.doesNotMatch(await callText(ai, 'read_selection', { document: doc }), /Picked on screen now/);
  await ai.close();
});

// Windows 에서 git 이 줄바꿈을 CRLF 로 꺼내도 아래의 빈 줄 찾기가 맞도록 LF 로 맞춘다
const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function slice(from: string, to: string): string {
  const a = host.indexOf(from);
  const b = host.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return host.slice(a, b);
}

test('호스트 화면: setPick 은 화면이 그렸다고 알린 기준만 받아 코어로 보내고, null 이면 지우며, 화면이 바뀌면 호스트가 지운다', async () => {
  const ai = await connect();
  const { doc, first } = await drawing(ai, '호스트');
  const base = await latestOf(doc);
  const code = [
    slice('async function api(path, init = {}) {', '\nfunction post(msg)'),
    slice('let screenPickAt = null;', '\n// 목록과 띠는'),
    `const METHODS = {${slice('  async capabilities() {', '  /** 화면에서 가리킨 곳과 사람의 말을')}};`,
    // capabilities 는 커서가 AI 에게 있는지 묻는다(032 33절 7번)
    slice('function aiHoldsCursor() {', '\n\nlet cursorBusy'),
  ].join('\n');
  const env = vm.createContext({
    // api 의 다른 작업을 기다리는 표시(host-busy-note.test.ts 에서 본다)
    busyStart: () => null,
    busyEnd: () => undefined,
    ...koreanHost(),
    URLSearchParams,
    fetch: (p: string, init: RequestInit) => fetch(`${server.url}${p}`, init),
    key: humanKey,
    documentId: doc,
    shownInstance: 'p1',
    instancesState: null,
    frameEdit: null,
    frameRenders: true,
    localScreen: () => true,
    routineScreen: () => false,
    renderedRevs: new Set([base]),
    pendingSelection: null,
    // 고른 record 의 링크 칸은 DOM 을 쓴다. 링크 칸은 tests/e2e/record-links.test.ts 와 브라우저 확인이 본다
    showRecordLinks: () => {},
  });
  vm.runInContext(code, env);
  const run = async (expr: string) => JSON.parse(JSON.stringify(await (vm.runInContext(expr, env) as Promise<unknown>)));
  assert.equal((await run('METHODS.capabilities()')).conceptPick, true);
  await assert.rejects(vm.runInContext(`METHODS.setPick(${JSON.stringify(pick('h999', first))})`, env) as Promise<unknown>, /그렸다고 알린 revision 이 아닙니다/);
  assert.deepEqual(await run(`METHODS.setPick(${JSON.stringify(pick(base, first))})`), { ok: true });
  assert.match(await callText(ai, 'read_selection', { document: doc }), /Picked on screen now \(not sent\): picked by .+ on screen p1/);
  assert.deepEqual(await run('METHODS.setPick(null)'), { ok: true, cleared: true });
  assert.doesNotMatch(await callText(ai, 'read_selection', { document: doc }), /Picked on screen now/);
  // 화면이 바뀌면(dropScreenPick) 알린 것을 지운다
  assert.deepEqual(await run(`METHODS.setPick(${JSON.stringify(pick(base, first))})`), { ok: true });
  vm.runInContext('dropScreenPick()', env);
  for (let i = 0; i < 50 && engine.picks.list(doc).length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(engine.picks.list(doc), []);
  // 커서가 AI 에게 있으면 고치기와 고르기를 끈다
  vm.runInContext("instancesState = { cursor: { holder: 'ai' } }", env);
  const held = await run('METHODS.capabilities()');
  assert.deepEqual([held.edit, held.conceptPick, held.conceptSelection], [false, false, false]);
  vm.runInContext('instancesState = null', env);
  // 그린 기준을 알리지 않는 화면은 쓰지 못한다
  vm.runInContext('frameRenders = false', env);
  assert.equal((await run('METHODS.capabilities()')).conceptPick, false);
  await ai.close();
});

test('지침: 사람이 결과를 만들어 달라고 하면 맞는 플러그인이 있을 때 대화창의 다른 방법이 아니라 AIC 작업으로 만든다(rawdev 2026-11-18)', async () => {
  // 뜻은 그대로 두고 짧게 줄였다(2026-12-10)
  assert.ok(
    GUIDE.includes(
      "When the person asks for a result such as slides, a web page, an image or writing and list_plugins has a fitting plugin, make it as an AIC work, not with your chat app's own method (such as an Artifact or a file), unless the person asks for that.",
    ),
  );
  assert.ok(GUIDE.includes('If a work of the same kind exists, first ask whether to use it.'));
  // 그림 읽기와 고르기만 한 것은 그 도구의 설명에 있다(draft_guide_split.md 2.3절 In the conversation 4번, 6번)
  const ai = await connect();
  try {
    const tools = (await ai.listTools()).tools;
    assert.ok(tools.some((t) => t.name === 'read_tool_guide'));
    // 도구 설명은 짧고 온전한 규칙은 read_tool_guide 의 도구 절에 있다(rawdev 2026-12-19)
    const said = (name: string) => TOOL_GUIDE[name] ?? '';
    assert.match(said('read_image'), /Use it after a drawing operation to check overlaps, proportions and empty space with your eyes/);
    assert.match(said('read_selection'), /\(picked on screen now, not sent\) also appears below the sent selection\. It is something the person only picked on the screen and did not send/);
    assert.match(said('read_selection'), /If it was picked long ago or does not seem to match the person's words, ask\./);
  } finally {
    await ai.close();
  }
});
