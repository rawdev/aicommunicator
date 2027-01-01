// 8.4절의 끝에서 끝까지. 시험용 AI 클라이언트가 MCP 로 0단계의 한 바퀴를 돈다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { GUIDE, PLUGINS_LINE } from '../../packages/core/src/mcp/mcp.ts';
import { runner, story } from '../conformance/helpers.ts';
import { choose } from './start-helper.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let storage: Storage;
let server: CoreServer;
let aiKey: string;
let humanKey: string;
const plugins = new Map([[story.manifest.id, story]]);

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const engine = new Engine(storage, runner, plugins);
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
});

async function connect(name = 'test-ai') {
  const client = new Client({ name, version: '1.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${aiKey}` } },
  });
  await client.connect(transport);
  return client;
}

const callText = async (c: Client, tool: string, args: Record<string, unknown>) => {
  const r = (await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> };
  return r.content[0].text;
};
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));

const api = (p: string, init: RequestInit = {}, key = humanKey) =>
  fetch(`${server.url}${p}`, { ...init, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...init.headers } });

test('MCP 로 한 바퀴를 돈다. 새 연결이 앞 연결의 변경을 이어 받고, 화면에는 알림이 간다', async () => {
  const ai = await connect();
  const tools = (await ai.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(tools, [
    'add_file',
    'add_instance',
    'answer_switch',
    'apply_operation',
    'begin_generation',
    'create_document',
    'describe_document',
    'export_data',
    'finish_generation',
    'import_data',
    'join_work',
    'list_documents',
    'list_plugins',
    'observe_representation',
    'phone_request',
    'propose_switch',
    'read_artifact',
    'read_changes',
    'read_concept',
    'read_content',
    'read_history',
    'read_image',
    'read_link',
    'read_memos',
    'read_plugin_manual',
    'read_reports',
    'read_routine_task',
    'read_selection',
    'read_tool_guide',
    'remove_instance',
    'rename_instance',
    'restore',
    'restore_instance',
    'save_file',
    'save_output',
    'search_registry',
    'send_artifact',
    'set_work_folder',
    'settle_reports',
    'show_on_screen',
    'start_work',
    'submit_result',
    'sync_file',
    'update_representation',
  ]);

  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '철수와 영희' }));
  const doc = made.documentId;
  const described = await call(ai, 'describe_document', { document: doc });
  // AI 가 받는 조작 목록은 조작마다 한 줄이다(2026-12-10)
  assert.match(described.operations, /(^|\n)- sticker\.attach[ :]/);
  assert.match(described.operations, /(^|\n)- core\.memo\.add[ :]/, '코어 조작도 함께 낸다');
  assert.match(described.markGuide, /\[Mina\]\(n1\)/);

  // 화면은 SSE 를 듣는다
  const events = await api(`/api/documents/${doc}/events`);
  const reader = events.body!.getReader();
  const seen: string[] = [];
  const pump = (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      for (const m of dec.decode(value).matchAll(/data: (\S+)/g)) seen.push(m[1]);
    }
  })();

  const first = await call(ai, 'apply_operation', {
    document: doc,
    request_id: 'a1',
    base_revision: made.revision,
    human_words: '철수와 영희의 이야기야',
    steps: [
      { op: 'node.add', as: '$철수', input: { name: '철수', kind: '인물' } },
      { op: 'node.add', as: '$영희', input: { name: '영희', kind: '인물' } },
      { op: 'node.add', as: '$냇가', input: { name: '냇가', kind: '장소' } },
      { op: 'row.add', as: '$사실', input: { list: 'fact', lines: ['열 살 여름, [철수]($철수)는 [냇가]($냇가)에서 혼자 놀았다'] } },
      { op: 'row.add', as: '$장면', input: { list: 'scene', lines: ['[영희]($영희)가 도착한다'] } },
      { op: 'row.add', as: '$장면2', input: { list: 'scene', lines: ['[철수]($철수)가 기다린다'] } },
      { op: 'core.memo.add', as: '$메모', input: { text: '늦는 이유를 못 정했다' } },
      { op: 'sticker.add', input: { memo: '$메모', target: '$장면' } },
    ],
  });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.ids.$철수, 'n1');
  assert.ok(first.created.some((id: string) => id.startsWith('st')));
  assert.equal(first.ids.$메모, 'memo1');

  const renamed = await call(ai, 'apply_operation', {
    document: doc,
    request_id: 'a2',
    base_revision: first.revision,
    steps: [{ op: 'node.update', input: { node: 'n1', name: '철호' } }],
  });
  const moved = await call(ai, 'apply_operation', {
    document: doc,
    request_id: 'a3',
    base_revision: renamed.revision,
    steps: [{ op: 'row.move', input: { row: first.ids.$장면2, after: null } }],
  });
  assert.equal(moved.ok, true);

  const text = await callText(ai, 'read_concept', { document: doc });
  assert.match(text, /\[철호\]\(n1\) \* 인물/);
  assert.match(text, /base revision/);
  assert.ok(text.indexOf('철호](n1)가 기다린다') < text.indexOf('영희](n2)가 도착한다'), text);
  assert.match(text, /Stickers\n- \(st1\) \* memo memo1, attached to \[Scene 2\]\(s1\)/);
  // 메모 칸을 고르지 않았으므로 메모는 글자 수와 글의 처음이다(rawdev 2026-12-09). 짧은 메모라 글 전체가 다 보인다
  assert.match(text, /Memo box \(1 memo\)\nEach memo shows its length and the start of its text .*\n- \(memo1, 12 chars\) "늦는 이유를 못 정했다" \[stickers st1: s1\]/);

  // 재전송은 원래 응답을 돌려준다
  const again = await call(ai, 'apply_operation', {
    document: doc,
    request_id: 'a3',
    base_revision: renamed.revision,
    steps: [{ op: 'row.move', input: { row: first.ids.$장면2, after: null } }],
  });
  assert.deepEqual(again, moved);

  // 되돌리기
  const restored = await call(ai, 'restore', { document: doc, request_id: 'a4', base_revision: moved.revision, to_revision: first.revision });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.match(await callText(ai, 'read_concept', { document: doc }), /\[철수\]\(n1\) \* 인물/);
  const hist = await call(ai, 'read_history', { document: doc, at: renamed.revision });
  assert.match(hist.state, /철호/);
  assert.deepEqual(hist.cause.ops[0].op, 'node.update');
  assert.deepEqual(hist.tool, { name: 'test-ai', version: '1.0' });
  await ai.close();

  // 사람의 변경은 AI 와 같은 경로로 간다
  const concept = (await (await api(`/api/documents/${doc}/concept`)).json()) as { base: string; othersPending: unknown[]; withOthers: { nodes: unknown[] }; body: { nodes: unknown[] } };
  assert.equal(concept.othersPending.length, 4);
  assert.equal(concept.body.nodes.length, 0, '사람의 상태에는 아직 없다');
  assert.equal(concept.withOthers.nodes.length, 3, '화면은 표시를 달아 함께 보여 준다');
  const op = (await (
    await api(`/api/documents/${doc}/operations`, {
      method: 'POST',
      body: JSON.stringify({ requestId: 'h1', base: concept.base, steps: [{ op: 'node.add', as: '$민수', input: { name: '민수' } }] }),
    })
  ).json()) as { ok: boolean; merged: { revisions: string[] }; revision: string };
  assert.equal(op.ok, true);
  assert.equal(op.merged.revisions.length, 4);

  // 새 연결은 같은 참여자다. 앞 연결의 변경과 사람의 변경을 이어 받는다
  const ai2 = await connect('other-tool');
  const changes = await callText(ai2, 'read_changes', { document: doc, since: restored.revision });
  // read_changes 의 다른 참여자 이름은 따옴표 안이다(2026-12-10)
  assert.match(changes, new RegExp(`${op.revision} "Person"`));
  assert.match(changes, /민수/);
  const next = await call(ai2, 'apply_operation', {
    document: doc,
    request_id: 'a5',
    base_revision: op.revision,
    steps: [{ op: 'node.update', input: { node: 'n1', note: '이어 받음' } }],
  });
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.deepEqual(next.merged.revisions, [op.revision]);
  assert.equal((await call(ai2, 'read_history', { document: doc, at: next.revision })).tool.name, 'other-tool');
  await ai2.close();

  // 저장이 끝난 revision 만 차례로 알린다
  await new Promise((r) => setTimeout(r, 50));
  for (const rev of [first.revision, renamed.revision, moved.revision, restored.revision, op.revision, next.revision]) {
    assert.ok(seen.includes(rev), `${rev} 알림: ${seen.join(',')}`);
  }
  await reader.cancel();
  await pump.catch(() => {});
});

test('MCP 로 결과물을 만들고, 사람이 고르고, AI 가 선택을 읽어 개념을 고친 뒤 다시 만든다. 화면에는 종류를 단 알림이 간다', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '결과물' }));
  const doc = made.documentId;
  const events = await api(`/api/documents/${doc}/events`);
  const reader = events.body!.getReader();
  let sse = '';
  const pump = (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      sse += dec.decode(value);
    }
  })();

  const first = await call(ai, 'apply_operation', {
    document: doc,
    request_id: 'g1',
    base_revision: made.revision,
    steps: [
      { op: 'node.add', as: '$철수', input: { name: '철수' } },
      { op: 'node.add', as: '$영희', input: { name: '영희' } },
      { op: 'row.add', as: '$장면1', input: { list: 'scene', lines: ['[영희]($영희)가 도착한다'] } },
      { op: 'row.add', as: '$장면2', input: { list: 'scene', lines: ['[철수]($철수)가 기다린다'] } },
    ],
  });
  assert.equal(first.ok, true, JSON.stringify(first));
  const s1 = first.ids.$장면1;
  const s2 = first.ids.$장면2;

  const begun = await callText(ai, 'begin_generation', { document: doc, request_id: 'g2', base_revision: first.revision });
  const cut = begun.indexOf('\n\nMaterial text\n');
  assert.ok(cut > 0, begun);
  const head = JSON.parse(begun.slice(0, cut));
  assert.equal(head.unconfirmed, true, 'AI 의 변경은 아직 사람이 확정하지 않았다');
  assert.match(begun, /Writing format/);
  const fin = await call(ai, 'finish_generation', { document: doc, generation: head.generation, body: `<<${s1}>>\n영희가 역에 닿았다.\n\n<<${s2}>>\n철수는 기다린다.` });
  assert.equal(fin.ok, true, JSON.stringify(fin));

  // 사람이 결과물 탭에서 읽고 고른다
  const list = (await (await api(`/api/documents/${doc}/artifacts`)).json()) as { artifacts: Array<{ id: string }> };
  assert.equal(list.artifacts[0].id, fin.artifact);
  const art = (await (await api(`/api/documents/${doc}/artifacts/${fin.artifact}`)).json()) as { text: string };
  const sel = (await (
    await api(`/api/documents/${doc}/selections`, { method: 'POST', body: JSON.stringify({ artifact: fin.artifact, start: 0, end: 2, text: art.text.slice(0, 2), words: '영희는 늦게 와' }) })
  ).json()) as { ok: boolean; selection: string };
  assert.equal(sel.ok, true, JSON.stringify(sel));

  // AI 가 선택을 읽고, 그 선택을 원인으로 개념을 고친 뒤 다시 만든다
  const read = await callText(ai, 'read_selection', { document: doc });
  assert.match(read, /영희는 늦게 와/);
  assert.match(read, /Candidates: \[영희\]/);
  const base = /Base revision (h\d+)/.exec(read)![1];
  const fix = await call(ai, 'apply_operation', {
    document: doc,
    request_id: 'g3',
    base_revision: base,
    selection: sel.selection,
    steps: [{ op: 'line.add', input: { parent: s1, text: '[영희](n2)는 늦게 도착한다' } }],
  });
  assert.equal(fix.ok, true, JSON.stringify(fix));
  const hist = await call(ai, 'read_history', { document: doc, at: fix.revision });
  assert.equal(hist.selection.words, '영희는 늦게 와');
  const again = await callText(ai, 'begin_generation', { document: doc, request_id: 'g4', base_revision: fix.revision, scope: [s1] });
  assert.match(again, /늦게 도착한다/);
  await ai.close();

  await new Promise((r) => setTimeout(r, 50));
  assert.ok(sse.includes(`event: artifact\ndata: ${fin.artifact}`), sse);
  assert.ok(sse.includes(`event: selection\ndata: ${sel.selection}`), sse);
  await reader.cancel();
  await pump.catch(() => {});
});

test('거절된 요청은 공통을 앞으로 보내지 않고 응답에 그 사실을 적는다', async () => {
  const ai = await connect();
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '거절' }));
  const r = await call(ai, 'apply_operation', {
    document: made.documentId,
    request_id: 'b1',
    base_revision: made.revision,
    steps: [{ op: 'line.update', input: { line: 'l9', text: '없음' } }],
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'TARGET_NOT_FOUND');
  assert.equal(r.latest, made.revision);
  assert.equal((await call(ai, 'read_concept', { document: made.documentId, form: 'json' })).base, made.revision);
  const empty = await call(ai, 'apply_operation', { document: made.documentId, request_id: 'b2', base_revision: made.revision, steps: [], human_words: '합쳐' });
  assert.equal(empty.error, 'INVALID_INPUT');
  await ai.close();
});

test('키 없이, 또는 다른 Origin 에서 온 요청을 거절한다', async () => {
  const init = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } });
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  assert.equal((await fetch(`${server.url}/mcp`, { method: 'POST', headers, body: init })).status, 401);
  assert.equal((await fetch(`${server.url}/mcp`, { method: 'POST', headers: { ...headers, authorization: 'Bearer 틀림'.replace('틀림', 'wrong') }, body: init })).status, 401);
  assert.equal((await fetch(`${server.url}/api/documents`)).status, 401);
  assert.equal((await api('/api/documents', { headers: { origin: 'http://evil.example' } })).status, 403);
  assert.equal((await api('/api/documents', { headers: { origin: server.url } })).status, 200);
});

test('M26 다른 참여자의 MCP 세션 id 는 쓰지 못한다', async () => {
  const init = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } });
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  // 사람 키로는 MCP 세션을 열지 못하므로(rawdev 2026-12-09, person-key-mcp.test.ts) AI 키로 연 세션을 다른 참여자의 키로 쓰려 한다
  const opened = await fetch(`${server.url}/mcp`, { method: 'POST', headers: { ...headers, authorization: `Bearer ${aiKey}` }, body: init });
  assert.equal(opened.status, 200);
  const session = opened.headers.get('mcp-session-id')!;
  assert.ok(session);
  const helper = (await (await api('/api/participants', { method: 'POST', body: JSON.stringify({ kind: 'ai', name: 'Helper' }) })).json()) as { key: string };
  const list = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  for (const key of [helper.key, humanKey]) {
    const stolen = await fetch(`${server.url}/mcp`, { method: 'POST', headers: { ...headers, authorization: `Bearer ${key}`, 'mcp-session-id': session }, body: list });
    assert.equal(stolen.status, 403);
    assert.deepEqual(await stolen.json(), { error: 'This is another participant\'s session' });
  }
});

test('AI 의 도구 설명에는 코어의 지침이 나가고 플러그인의 지침은 작업의 describe_document 에서 읽는다(037 4절). 화면 주소는 작업에서 얻는다', async () => {
  const ai = await connect();
  // 안내 전체는 서버 안내에만 나가고 어느 도구 설명에도 되풀이하지 않는다. 서버 안내를 넘기지 않는 대화창은 read_tool_guide 의 instructions 절로 읽는다(rawdev 2026-12-19)
  const tools = (await ai.listTools()).tools;
  const tool = tools.find((t) => t.name === 'read_changes')!;
  // 안내문은 늘 필요한 것만 남았고(draft_guide_split.md 4.4절), 충돌을 푸는 법은 충돌이 있는 응답의 안내와 apply_operation 의 칸 설명에 있다
  assert.deepEqual(tools.filter((t) => t.description!.includes('Only one side edits the concept at a time.')).map((t) => t.name), []);
  assert.ok(GUIDE.includes('Only one side edits the concept at a time.') && !tool.description!.includes(PLUGINS_LINE), tool.description!);
  assert.doesNotMatch(tool.description!, /take: "theirs"/);
  const chosen = TOOL_GUIDE.apply_operation.split('\n').find((l) => l.startsWith('- chosen_by_human: '))!;
  assert.match(chosen, /Write it only when the person answered about this matter, not words they said about something else/);
  assert.doesNotMatch(tool.description!, /A fact row applies to the whole story/, '스토리의 쓰는 법은 안내에 없다');
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '화면 주소' }));
  const described = await call(ai, 'describe_document', { document: made.documentId });
  assert.match(described.guides[0].aiGuide, /A fact row applies to the whole story/, '스토리 작업을 열면 스토리의 쓰는 법이 온다');
  assert.match(made.documentId, /^doc-\d+$/, '자동으로 고른 작업 id 는 특정 플러그인의 이름을 쓰지 않는다');
  const screen = (await (await api(`/api/documents/${made.documentId}/screen`)).json()) as { ui: string };
  assert.equal(screen.ui, '/plugin/aic.story/ui/index.html');
  const missing = await call(ai, 'read_concept', { document: made.documentId, scope: 'n99', form: 'json' });
  assert.equal(missing.error, 'TARGET_NOT_FOUND');
  await ai.close();
});

test('화면 파일에 통신 제한이 걸리고, 플러그인 폴더 밖의 파일을 내주지 않는다', async () => {
  const page = await fetch(`${server.url}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  const ui = await fetch(`${server.url}/plugin/aic.story/ui/index.html`);
  assert.equal(ui.status, 200);
  assert.match(ui.headers.get('content-security-policy') ?? '', /connect-src 'none'/);
  // 미리 연결하기와 WebRTC 는 CSP 가 막지 못해 빈 연결 목록을 함께 준다. 실제 브라우저로는 tests/browser/plugin-isolation.check.mts 가 본다
  assert.equal(ui.headers.get('connection-allowlist'), '()');
  assert.equal(page.headers.get('connection-allowlist'), null);
  assert.equal((await fetch(`${server.url}/plugin/aic.story/ui/..%2Fmanifest.json`)).status, 404);
  assert.equal((await fetch(`${server.url}/plugin/없음/ui/index.html`)).status, 404);
  assert.equal((await fetch(`${server.url}/data/keys.json`)).status, 404);
});

test('stdio-bridge 로 이어도 같은 도구가 돈다', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', path.join(root, 'packages/stdio-bridge/src/index.ts')],
    env: { ...(process.env as Record<string, string>), AIC_URL: `${server.url}/mcp`, AIC_KEY: aiKey },
    cwd: root,
  });
  const client = new Client({ name: 'stdio-ai', version: '1.0' });
  await client.connect(transport);
  const made = await choose(server.url, humanKey, await call(client, 'create_document', { title: '표준 입출력' }));
  const r = await call(client, 'apply_operation', {
    document: made.documentId,
    request_id: 's1',
    base_revision: made.revision,
    steps: [{ op: 'node.add', input: { name: '철수' } }],
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  await client.close();
});

/** bridge 를 띄우고 줄 단위 JSON-RPC 를 그대로 쓴다. 답을 id 로 모은다. */
function rawBridge(url: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'packages/stdio-bridge/src/index.ts')], {
    env: { ...process.env, AIC_URL: url, AIC_KEY: aiKey },
    cwd: root,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const answers = new Map<number, { result?: unknown; error?: { message: string } }>();
  const waiters = new Map<number, () => void>();
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const m = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (typeof m.id === 'number') {
        answers.set(m.id, m);
        waiters.get(m.id)?.();
      }
    }
  });
  const write = (...ms: unknown[]) => child.stdin.write(ms.map((m) => JSON.stringify(m)).join('\n') + '\n');
  const answer = (id: number, ms = 8000) =>
    answers.has(id)
      ? Promise.resolve(answers.get(id)!)
      : new Promise<{ result?: unknown; error?: { message: string } }>((resolve, reject) => {
          const t = setTimeout(() => reject(new Error(`id ${id} 의 답이 ${ms}ms 안에 오지 않았다`)), ms);
          waiters.set(id, () => {
            clearTimeout(t);
            resolve(answers.get(id)!);
          });
        });
  return { child, write, answer };
}
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'eager', version: '1' } } };

test('bridge: initialize 의 답을 기다리지 않고 몰아 보낸 요청도 모두 답한다(Codex 처럼, rawdev 2026-11-18)', async () => {
  const b = rawBridge(`${server.url}/mcp`);
  try {
    b.write(INIT, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { jsonrpc: '2.0', id: 3, method: 'ping' });
    assert.ok((await b.answer(1)).result);
    const tools = await b.answer(2);
    assert.equal(tools.error, undefined, JSON.stringify(tools.error));
    assert.ok(((tools.result as { tools: unknown[] }).tools).length > 0);
    assert.equal((await b.answer(3)).error, undefined);
  } finally {
    b.child.kill();
  }
});

test('bridge: 코어에 닿지 않으면 요청마다 오류 답을 곧바로 돌려준다(대화창이 시간 제한까지 기다리지 않는다)', async () => {
  const b = rawBridge('http://127.0.0.1:9/mcp');
  try {
    b.write(INIT, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.match((await b.answer(1)).error!.message, /Could not send to the AIC core\. Check that the core is running/);
    assert.match((await b.answer(2)).error!.message, /Could not send to the AIC core\. Check that the core is running/);
  } finally {
    b.child.kill();
  }
});
