// aic watch 의 시험(032 3.4절). 깨울 제안 고르기, 실제 코어와 SSE 로 듣기, MCP 안내의 옮기기와 선택 지켜보기, 명령으로 부르기.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import Database from 'better-sqlite3';
import { createRequire } from 'node:module';
import { WebSocketServer } from 'ws';
import type { SwitchProposalView } from '@aic/protocol';
import { Generations, Links, Switches } from '../../core/src/index.ts';
import { buildMcpServer, PLUGINS_LINE } from '../../core/src/mcp/mcp.ts';
import { world } from '../../../tests/conformance/helpers.ts';
import { startHere } from './app.ts';
import { layout } from './paths.ts';
import { needsAiAnswer, runWatch, wakeLine, watchCommand } from './watch.ts';
import { CodexNotSentError, codexWakeMessage, queueCodexWake, QUEUED_OPEN_LINE, runCodexWatch } from './watch-codex.ts';
import type { BridgeNotice, WatchWake } from './watch.ts';
import { choose } from '../../../tests/e2e/start-helper.ts';

// 이 시험이 켜는 코어는 AI 의 start_work 에 사람의 화면을 실제 브라우저로 열지 않는다. 열면 시험을 돌릴 때마다 사람의 브라우저에 임시 코어의 화면이 뜬다(rawdev 2026-11-29)
process.env.AIC_NO_BROWSER = '1';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-watch-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('Codex 자동 시작은 연결 전에 ready가 아니며, 연결 복구 뒤 단일 전달과 재시작의 pending을 보존한다', { timeout: 60_000 }, async () => {
  const data = tmp();
  const thread = '00000000-0000-4000-8000-0000000000c1';
  const fake = path.join(data, 'codex');
  const dir = path.join(fake, 'node_modules', '@openai', 'codex', 'bin');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(fake, 'codex.cmd'), '@ECHO off\r\n');
  fs.writeFileSync(path.join(dir, '..', 'package.json'), '{"type":"commonjs"}');
  const online = path.join(data, 'online');
  const queued = path.join(data, 'queued.jsonl');
  fs.writeFileSync(path.join(dir, 'codex.js'), `
    const fs = require('fs');
    if(process.argv[2] === 'app-server') {
      if(!fs.existsSync(${JSON.stringify(online)})) { process.stderr.write('connection refused (os error 10061)'); process.exit(1); }
      const server = require('http').createServer();
      const wss = new (require(${JSON.stringify(createRequire(import.meta.url).resolve('ws'))}).WebSocketServer)({server});
      wss.on('connection', ws => ws.on('message', l => {
        const m=JSON.parse(String(l)); if(m.id===undefined) return;
        ws.send(JSON.stringify({id:m.id,result:m.id===0?{}:{data:[${JSON.stringify(thread)}]}}));
      }));
      server.listen(0, '127.0.0.1', () => {
        const socket = require('net').connect(server.address().port, '127.0.0.1');
        process.stdin.pipe(socket); socket.pipe(process.stdout);
        process.stdin.on('end', () => { for(const ws of wss.clients) ws.terminate(); socket.destroy(); server.close(); });
      });
    } else { fs.appendFileSync(${JSON.stringify(queued)}, JSON.stringify(process.argv.slice(2))+'\\n'); }
  `);
  const before = process.env.AIC_CODEX_BIN;
  process.env.AIC_CODEX_BIN = path.join(fake, 'codex.cmd');
  const started = await startHere({ layout: layout(here), port: 0, data, log: () => undefined });
  const ai = await connectAi(started);
  const until = async (fn: () => Promise<boolean> | boolean) => {
    for (let i = 0; i < 200; i++) { if (await fn()) return; await sleep(50); }
    assert.fail('Codex 감시 상태를 기다리다 끝났다');
  };
  const state = async () => (await human(started, '/api/start-guide')).codexWatches[0];
  const count = () => fs.existsSync(queued) ? fs.readFileSync(queued, 'utf8').trim().split('\n').length : 0;
  try {
    const opened = await call(ai, 'create_document', { title: '연결 복구 알림', plugin: 'aic.story' });
    assert.equal((await choose(started.core.url, started.core.keys.human, opened)).ok, true);
    const first = await call(ai, 'start_work', { client: 'codex', codex_thread: thread });
    assert.equal(first.wake.ready, false);
    await until(async () => (await state())?.status === 'failed');
    assert.match((await state()).note, /no notification was sent/);
    assert.match(fs.readFileSync(path.join(data, 'watch-codex.log'), 'utf8'), /10061/);
    assert.equal(count(), 0);
    assert.equal(fs.existsSync(path.join(data, 'codex-watch.sqlite')), false, '연결 전 실패는 pending을 만들지 않는다');
    fs.writeFileSync(online, '');
    // 실패한 자식이 실제로 끝날 때까지 기다린다(아직 끝나지 않았으면 start_work는 같은 상태를 돌려준다).
    await until(async () => { await call(ai, 'start_work', { client: 'codex', codex_thread: thread }); return count() === 1; });
    await until(async () => (await state())?.status === 'ready');
    const db = new Database(path.join(data, 'codex-watch.sqlite'), { readonly: true });
    const row = db.prepare('SELECT pid, state FROM binding WHERE thread = ?').get(thread) as { pid: number; state: string };
    db.close();
    assert.equal(JSON.parse(row.state).pending.id, opened.start);
    process.kill(row.pid);
    await until(async () => (await state())?.status === 'stopped');
    await call(ai, 'start_work', { client: 'codex', codex_thread: thread });
    await until(async () => (await state())?.status === 'uncertain');
    await sleep(300);
    assert.equal(count(), 1, '이미 보냈을 수 있는 알림을 다시 보내지 않는다');
    await call(ai, 'list_documents', {});
    await until(async () => (await state())?.status === 'ready');
    assert.equal(count(), 1);
  } finally {
    await ai.close();
    await started.stop();
    if (before === undefined) delete process.env.AIC_CODEX_BIN; else process.env.AIC_CODEX_BIN = before;
  }
});

test('Codex 가 재개하지 못했다고 해도 넣은 뒤 대화가 열려 있으면 코어가 켠 감시는 ready 로 남고 한 줄만 적는다. 열려 있지 않고 가져가지도 않으면 uncertain 이다', { timeout: 90_000 }, async (t) => {
  // 가져가기를 기다리는 시간. 코어가 켠 watcher 가 환경 변수를 물려받는다
  const pickup = process.env.AIC_CODEX_PICKUP_MS;
  process.env.AIC_CODEX_PICKUP_MS = '300';
  t.after(() => { if (pickup === undefined) delete process.env.AIC_CODEX_PICKUP_MS; else process.env.AIC_CODEX_PICKUP_MS = pickup; });
  // rawdev 2026-12-09: 대화가 앱에 열려 있어 Codex 가 선택 알림을 처리했는데 눈 아이콘이 멈춤으로 보였다
  const thread = '00000000-0000-4000-8000-0000000000c2';
  for (const open of [true, false]) {
    const data = tmp();
    const fake = path.join(data, 'codex');
    const dir = path.join(fake, 'node_modules', '@openai', 'codex', 'bin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(fake, 'codex.cmd'), '@ECHO off\r\n');
    fs.writeFileSync(path.join(dir, '..', 'package.json'), '{"type":"commonjs"}');
    const queued = path.join(data, 'queued.jsonl');
    // 공유 서버는 대화가 열려 있는지(open)를 그대로 알리고, queue 는 넣은 뒤 재개하지 못했다고 쓴다
    fs.writeFileSync(path.join(dir, 'codex.js'), `
      const fs = require('fs');
      if(process.argv[2] === 'app-server') {
        const server = require('http').createServer();
        const wss = new (require(${JSON.stringify(createRequire(import.meta.url).resolve('ws'))}).WebSocketServer)({server});
        wss.on('connection', ws => ws.on('message', l => {
          const m=JSON.parse(String(l)); if(m.id===undefined) return;
          const result = m.id===0 ? {} : m.method==='thread/read' ? {thread:{id:${JSON.stringify(thread)},status:{type:${JSON.stringify(open ? 'idle' : 'notLoaded')}}}} : {data:${JSON.stringify(open ? [thread] : [])}};
          ws.send(JSON.stringify({id:m.id,result}));
        }));
        server.listen(0, '127.0.0.1', () => {
          const socket = require('net').connect(server.address().port, '127.0.0.1');
          process.stdin.pipe(socket); socket.pipe(process.stdout);
          process.stdin.on('end', () => { for(const ws of wss.clients) ws.terminate(); socket.destroy(); server.close(); });
        });
      } else { fs.appendFileSync(${JSON.stringify(queued)}, JSON.stringify(process.argv.slice(2))+'\\n'); process.stderr.write('warning: could not resume thread'); }
    `);
    const before = process.env.AIC_CODEX_BIN;
    process.env.AIC_CODEX_BIN = path.join(fake, 'codex.cmd');
    const started = await startHere({ layout: layout(here), port: 0, data, log: () => undefined });
    const ai = await connectAi(started);
    const until = async (fn: () => Promise<boolean> | boolean) => {
      for (let i = 0; i < 200; i++) { if (await fn()) return; await sleep(50); }
      assert.fail('Codex 감시 상태를 기다리다 끝났다');
    };
    const state = async () => (await human(started, '/api/start-guide')).codexWatches[0];
    const count = () => fs.existsSync(queued) ? fs.readFileSync(queued, 'utf8').trim().split('\n').length : 0;
    const log = () => { const f = path.join(data, 'watch-codex.log'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
    try {
      const opened = await call(ai, 'create_document', { title: '열린 대화의 재개 경고', plugin: 'aic.story' });
      assert.equal((await choose(started.core.url, started.core.keys.human, opened)).ok, true);
      await call(ai, 'start_work', { client: 'codex', codex_thread: thread });
      // 넣은 뒤 다시 확인하고 그 결과를 적은 다음에 이 줄을 적는다
      await until(() => log().includes(`Queued the start ${opened.start} notification in Codex.`));
      if (open) {
        // 경고였다면 이 줄보다 먼저 uncertain 을 코어에 알린다. 그 알림이 닿을 틈을 두고 본다
        await sleep(500);
        const s = await state();
        assert.equal(s.status, 'ready', s.note);
        assert.equal(s.note, 'Connected to the Codex conversation. Waiting for AIC notifications.');
        assert.ok(log().includes(QUEUED_OPEN_LINE), log());
        assert.doesNotMatch(log(), /could not confirm that the conversation resumed/);
      } else {
        await until(async () => (await state())?.status === 'uncertain');
        const s = await state();
        assert.ok(s.note.startsWith('Queued in Codex, but could not confirm that the conversation resumed. If you do not see the notification, open the same conversation yourself. Next: run aic watch --check-codex'), s.note);
        assert.ok(!log().includes(QUEUED_OPEN_LINE), log());
      }
      await sleep(300);
      assert.equal(count(), 1, '한 번만 넣는다');
    } finally {
      await ai.close();
      await started.stop();
      if (before === undefined) delete process.env.AIC_CODEX_BIN; else process.env.AIC_CODEX_BIN = before;
    }
  }
});

test('이어졌는지 확인하지 못한 알림도 Codex 가 곧 가져가면 경고하지 않는다. 시간이 지나도 가져가지 않으면 그때 경고하고, 가져가면 사라진다', { timeout: 60_000 }, async (t) => {
  // rawdev 2026-12-24: 토론 차례마다 "Codex 알림 전송 여부 확인 필요" 가 떴다. Codex 는 7초에서 18초 뒤에 모두 가져갔다
  const pickup = process.env.AIC_CODEX_PICKUP_MS;
  t.after(() => { if (pickup === undefined) delete process.env.AIC_CODEX_PICKUP_MS; else process.env.AIC_CODEX_PICKUP_MS = pickup; });
  for (const quick of [true, false]) {
    // 처리된 것은 2초쯤 뒤에 안다. 가져가는 쪽은 그보다 넉넉히 기다린다
    process.env.AIC_CODEX_PICKUP_MS = quick ? '6000' : '300';
    const data = tmp();
    const started = await startWithoutCursor({ layout: layout(here), port: 0, data, log: () => undefined });
    const ai = await connectAi(started, 'codex-mcp-client');
    const states: string[] = [];
    const stop = new AbortController();
    let watching: Promise<unknown> = Promise.resolve();
    const until = async (state: string) => {
      for (let i = 0; i < 200; i++) { if (states.at(-1) === state) return; await sleep(50); }
      assert.fail(`${state} 를 기다리다 끝났다: ${states.join(', ')}`);
    };
    try {
      watching = runCodexWatch({
        url: started.core.url, key: started.core.keys.ai, data, thread: '00000000-0000-4000-8000-0000000000c4', signal: stop.signal, log: () => undefined,
        status: (state) => { states.push(state); },
        send: async (_wake, delivery) => { delivery.markPending(); return 'not confirmed'; },
      });
      const opened = await call(ai, 'create_document', { title: '늦게 가져가는 알림', plugin: 'aic.story' });
      assert.equal((await choose(started.core.url, started.core.keys.human, opened)).ok, true);
      await until('waiting');
      if (!quick) await until('uncertain');
      await call(ai, 'list_documents', {});
      await until('ready');
      await sleep(quick ? 6500 : 500);
      assert.deepEqual(states, quick ? ['ready', 'waiting', 'ready'] : ['ready', 'waiting', 'uncertain', 'ready']);
    } finally {
      stop.abort();
      await watching;
      await ai.close();
      await started.stop();
    }
  }
});

const proposal = (over: Partial<SwitchProposalView> = {}): SwitchProposalView => ({
  id: 'sw3',
  from: 'p1',
  to: 'p2',
  toTitle: '스토리 목록',
  proposedBy: 'human',
  proposedByKind: 'human',
  reason: null,
  base: 'h4',
  status: 'waiting_ai',
  aiAnswer: null,
  humanBase: 'h4',
  commitRevision: null,
  createdAt: '2026-11-12T00:00:00.000Z',
  closedAt: null,
  ...over,
});

test('needsAiAnswer: waiting_ai 가운데 AI 가 반대하지 않은 제안만 깨운다', () => {
  assert.equal(needsAiAnswer(proposal()), true);
  // AI 가 받아들인 뒤 사람이 바꿔서 다시 확인을 기다리는 제안
  assert.equal(needsAiAnswer(proposal({ aiAnswer: { accept: true, reason: null, base: 'h3' } })), true);
  // AI 가 시작한 제안도 waiting_ai 로 돌아오면 깨운다
  assert.equal(needsAiAnswer(proposal({ proposedBy: 'ai', proposedByKind: 'ai', aiAnswer: { accept: true, reason: null, base: 'h2' } })), true);
  assert.equal(needsAiAnswer(proposal({ aiAnswer: { accept: false, reason: '아직 쓰는 중', base: 'h4' } })), false);
  assert.equal(needsAiAnswer(proposal({ status: 'waiting_human' })), false);
  assert.equal(needsAiAnswer(proposal({ status: 'needs_resolution' })), false);
  assert.equal(needsAiAnswer(null), false);
  assert.equal(needsAiAnswer(undefined), false);
});

test('wakeLine 은 제안 id, 작업, 목적지, 누가 시작했는지, 이유를 한 줄로 적는다. 다시 켤 때는 그 작업을 --document 로 붙이라고 한다(rawdev 2026-12-09)', () => {
  assert.equal(
    wakeLine('d1', proposal()),
    'Switch proposal sw3 is waiting for the AI to confirm (work d1, from p1 to p2 스토리 목록, started by a person). Read the person\'s changes with read_changes, get the base with read_concept, answer with answer_switch, then run this command again with --document d1.',
  );
  const line = wakeLine('d1', proposal({ reason: '장면을 고친다' }));
  assert.ok(line.includes('started by a person, reason: 장면을 고친다)'), line);
  assert.ok(!line.includes('\n'));
  // /waiting 을 읽지 못했으면(null) 예전 한 줄이다
  assert.equal(wakeLine('d1', proposal(), null), wakeLine('d1', proposal()));
});

test('wakeLine 에 답의 재료가 있으면 기준 hN 과 아직 보지 않은 변경의 요약을 싣는다(032 22절 1번)', () => {
  const head = 'Switch proposal sw3 is waiting for the AI to confirm (work d1, from p1 to p2 스토리 목록, started by a person).';
  // 사람의 변경이 없으면 그 기준으로 바로 답하게 한다
  assert.equal(
    wakeLine('d1', proposal(), { latest: 'h9', pending: [], more: 0 }),
    `${head} The person has no new changes. Call answer_switch right away with base_revision h9. After you answer, run this command again with --document d1.`,
  );
  // 있으면 줄마다 revision, 이름, 요약이다. 요약 속 줄바꿈은 한 줄로 모은다
  const two = wakeLine('d1', proposal(), {
    latest: 'h14',
    pending: [
      { revision: 'h12', participant: 'human-1', name: '사람', summary: '장면 s2 를 고쳤다' },
      { revision: 'h13', participant: 'human-1', name: '사람', summary: '메모를 더했다\n둘째 줄' },
    ],
    more: 0,
  });
  assert.equal(
    two,
    [
      `${head} 2 change(s) you have not seen yet:`,
      '- h12 사람: 장면 s2 를 고쳤다',
      '- h13 사람: 메모를 더했다 둘째 줄',
      'If this summary is enough to decide, call answer_switch with base_revision h14. If you need more, call read_changes. After you answer, run this command again with --document d1.',
    ].join('\n'),
  );
  // 열 개를 넘으면 나머지는 개수만 적고, 앞의 수는 전체다
  const pending = Array.from({ length: 10 }, (_, i) => ({ revision: `h${i + 10}`, participant: 'human-1', name: '사람', summary: `고침 ${i}` }));
  const many = wakeLine('d1', proposal(), { latest: 'h30', pending, more: 3 }).split('\n');
  assert.equal(many[0], `${head} 13 change(s) you have not seen yet:`);
  assert.equal(many.filter((l) => l.startsWith('- h')).length, 10);
  assert.equal(many[11], '- Read the other 3 with read_changes.');
  assert.ok(many[12].includes('call answer_switch with base_revision h30.'), many[12]);
  assert.ok(many[12].endsWith('After you answer, run this command again with --document d1.'));
});

test('runWatch: /waiting 을 읽지 못하면 예전 한 줄로 깨운다', { timeout: 20_000 }, async () => {
  // 제안은 돌려주고 /waiting 만 실패하는 작은 서버
  const srv = http.createServer((req, res) => {
    if (req.url === '/api/documents/d1/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': 연결됨\n\n');
      return;
    }
    if (req.url === '/api/documents/d1/instances') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, proposal: proposal() }));
      return;
    }
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  try {
    const port = (srv.address() as { port: number }).port;
    const r = await runWatch({ url: `http://127.0.0.1:${port}`, key: 'k', document: 'd1', timeoutMs: 10_000 });
    assert.deepEqual(r, { code: 0, line: wakeLine('d1', proposal()) });
    assert.ok(r.line.includes('Read the person\'s changes with read_changes, get the base with read_concept'), r.line);
  } finally {
    srv.closeAllConnections();
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

test('watchCommand 는 인자마다 큰따옴표로 감싸고 역슬래시를 슬래시로 바꾼다. 포트 0 과 기본 포트는 붙이지 않는다', () => {
  const l = { mode: 'installed' as const, root: 'C:\\aic', hostUiDir: 'C:\\aic\\host-ui', pluginsDir: 'C:\\aic\\plugins', nodeArgs: ['C:\\aic\\bin\\aic.js'], templateDir: 'C:\\aic\\template\\plugin', guideFile: 'C:\\aic\\plugin-guide.md' };
  const node = process.execPath.replace(/\\/g, '/');
  assert.equal(watchCommand(l, 4320, 'C:\\Users\\a b\\data'), `"${node}" "C:/aic/bin/aic.js" "watch" "--data" "${path.resolve('C:\\Users\\a b\\data').replace(/\\/g, '/')}"`);
  assert.ok(!watchCommand(l, 0, 'C:\\d').includes('--port'));
  assert.ok(watchCommand(l, 4400, 'C:\\d').includes('"--port" "4400"'));
  assert.ok(!watchCommand(l, 4320, 'C:\\d').includes('\\'));
});

type Started = Awaited<ReturnType<typeof startHere>>;

/** name 은 initialize 의 앱 이름이다. Codex 의 대화로 보이려면 codex 가 든 이름(Codex 는 codex-mcp-client)을 준다. chat 은 aic bridge 가 싣는 대화 번호다. */
async function connectAi(started: Started, name = 'watch-test', chat?: string) {
  const client = new Client({ name, version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${started.core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${started.core.keys.ai}`, ...(chat ? { 'x-aic-chat': chat } : {}) } } }));
  return client;
}
const call = async (c: Client, tool: string, args: Record<string, unknown>) => {
  const r = (await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> };
  return JSON.parse(r.content[0].text);
};
const human = async (started: Started, p: string, body?: unknown) =>
  (await fetch(`${started.core.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${started.core.keys.human}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();

/** 인스턴스가 둘(p1, p2)인 작업을 만든다. create_document 는 시작할 작업을 열고, 사람이 선택창에서 고른 것처럼 고른다(032 2.4절 5번). */
async function twoInstances(started: Started, ai: Client, title: string): Promise<string> {
  const made = await choose(started.core.url, started.core.keys.human, await call(ai, 'create_document', { title, plugin: 'aic.story' }));
  // AI 가 list_documents 로 결과를 읽은 것으로 한다. 읽지 않은 결과가 있으면 aic watch 가 그것으로 먼저 깨운다
  assert.equal((await call(ai, 'list_documents', {})).start.document, made.documentId);
  assert.ok(made.documentId, JSON.stringify(made));
  const added = await call(ai, 'add_instance', { document: made.documentId, request_id: `${title}-add`, base_revision: made.revision, package: 'aic.story', title: '둘째 이야기' });
  assert.equal(added.ok, true, JSON.stringify(added));
  return made.documentId;
}

/**
 * 커서를 끄고 코어를 켠다(AIC_CURSOR=off). 커서를 켠 코어에서는 AI 의 옮기기가 사람의 동의를 기다리지 않고 바로 옮겨지므로(032 33절 11번,
 * rawdev 2026-11-25), AI 의 제안이 열린 채 남는 것은 커서를 끈 코어와 옛 코어가 남긴 제안뿐이다. 열린 제안의 깨우기는 이렇게 켠 코어로 본다.
 */
async function startWithoutCursor(o: Parameters<typeof startHere>[0]): Promise<Started> {
  const before = process.env.AIC_CURSOR;
  process.env.AIC_CURSOR = 'off';
  try {
    return await startHere(o);
  } finally {
    if (before === undefined) delete process.env.AIC_CURSOR;
    else process.env.AIC_CURSOR = before;
  }
}

/**
 * 옛 코어가 남긴, AI 의 확인을 기다리는 제안을 흉내 낸다. 지금 코어는 AI 의 제안에 사람이 동의하면 바로 옮기므로(rawdev 2026-11-22)
 * aic watch 가 옮기기로 깨우는 것은 옛 코어가 남긴 열린 제안뿐이다. 켠 코어의 기본 저장소(data 의 aic.sqlite)를 따로 열어 그 제안을
 * 옛 코어의 동의처럼 waiting_ai 로 바꾼다. 이 바꿈에는 알림이 없으므로 aic watch 는 켤 때 읽는 /waiting 으로 깨운다.
 */
function legacyWaitingAi(data: string, doc: string, proposal: string, base: string): void {
  const db = new Database(path.join(data, 'aic.sqlite'));
  try {
    db.pragma('busy_timeout = 5000');
    const person = (db.prepare("SELECT id FROM participants WHERE kind = 'human' ORDER BY id LIMIT 1").get() as { id: string }).id;
    const changed = db
      .prepare("UPDATE switch_proposals SET status = 'waiting_ai', human_answer = ? WHERE document = ? AND id = ?")
      .run(JSON.stringify({ participant: person, base, at: new Date().toISOString() }), doc, proposal);
    assert.equal(changed.changes, 1, `제안 ${proposal} 을 aic.sqlite 에서 찾지 못했다`);
  } finally {
    db.close();
  }
}

test('runWatch 와 실제 코어: 옛 코어가 남긴 AI 의 확인을 기다리는 제안에 깨우고, 사람이 동의해 바로 옮긴 제안, 사람의 동의를 기다리는 제안, 반대한 제안, 사람의 바로 옮기기에는 깨우지 않는다', { timeout: 60_000 }, async () => {
  const data = tmp();
  const l = layout(here);
  const started = await startWithoutCursor({ layout: l, port: 0, data, log: () => undefined });
  const ai = await connectAi(started);
  try {
    const url = started.core.url;
    const key = started.core.keys.ai;
    const doc = await twoInstances(started, ai, '지켜보기');

    // 작업이 하나면 document 없이 그것을 고른다. 먼저 켜 두고, 듣는 동안에는 끝나지 않는 것을 본 뒤 AI 가 제안한다.
    const watching = runWatch({ url, key, timeoutMs: 2_500 });
    const early = await Promise.race([watching.then(() => 'ended'), sleep(500).then(() => 'waiting')]);
    assert.equal(early, 'waiting');
    const inst = await human(started, `/api/documents/${doc}/instances`);
    const first = await call(ai, 'propose_switch', { document: doc, request_id: 'ai-prop-0', base_revision: inst.latest, to: 'p2' });
    assert.equal(first.proposal.status, 'waiting_human', JSON.stringify(first));
    // AI 의 제안에 사람이 메모를 쓰고 동의하면 AI 의 확인을 기다리지 않고 바로 옮긴다. 깨울 것이 없다(rawdev 2026-11-22)
    const early1 = await human(started, `/api/documents/${doc}/operations`, { requestId: 'h-early', base: first.revision, steps: [{ op: 'core.memo.add', input: { text: '동의 전의 메모' } }] });
    assert.equal(early1.ok, true, JSON.stringify(early1));
    const direct = await human(started, `/api/documents/${doc}/switch`, { proposal: first.proposal.id, action: 'agree', base: (await human(started, `/api/documents/${doc}/instances`)).latest });
    assert.equal(direct.switched, true, JSON.stringify(direct));
    assert.deepEqual(direct.switch.pendingHuman, [early1.revision]);
    assert.equal((await watching).code, 4, '바로 옮긴 제안으로는 깨우지 않는다');

    // 옛 코어가 남긴 제안. AI 가 돌아가자고 제안하고, 사람이 메모를 쓰고, AI 는 하던 일을 이어 가며 그 메모를 합친 뒤 옛 코어가 동의를 받았다
    const proposed = await call(ai, 'propose_switch', { document: doc, request_id: 'ai-prop-1', base_revision: direct.revision, to: 'p1', reason: '첫 이야기로' });
    assert.equal(proposed.ok, true, JSON.stringify(proposed));
    assert.equal(proposed.proposal.status, 'waiting_human');
    const memo1 = await human(started, `/api/documents/${doc}/operations`, { requestId: 'h-first', base: proposed.revision, steps: [{ op: 'core.memo.add', input: { text: '사람의 첫 메모' } }] });
    assert.equal(memo1.ok, true, JSON.stringify(memo1));
    const work = await call(ai, 'apply_operation', { document: doc, request_id: 'ai-work', base_revision: memo1.revision, steps: [{ op: 'core.memo.add', input: { text: 'AI 의 메모' } }] });
    assert.ok(work.revision, JSON.stringify(work));
    // 사람의 동의를 기다리는 제안으로는 깨우지 않는다
    assert.equal((await runWatch({ url, key, document: doc, timeoutMs: 800 })).code, 4);
    legacyWaitingAi(data, doc, proposed.proposal.id, (await human(started, `/api/documents/${doc}/instances`)).latest);
    const woke = await runWatch({ url, key, document: doc, timeoutMs: 5_000 });
    assert.equal(woke.code, 0, woke.line);
    assert.ok(woke.line.includes(proposed.proposal.id), woke.line);
    assert.ok(woke.line.includes(`work ${doc}`), woke.line);
    assert.ok(woke.line.includes('started by an AI, reason: 첫 이야기로'), woke.line);
    // AI 가 그 메모를 이미 합쳐 사람의 새 변경이 없으니 read_concept 와 같은 기준으로 바로 답하게 한다(032 22절 1번)
    const conceptBase = JSON.parse(((await ai.callTool({ name: 'read_concept', arguments: { document: doc, form: 'json' } })) as { content: Array<{ text: string }> }).content[0].text).base;
    assert.ok(woke.line.includes(`The person has no new changes. Call answer_switch right away with base_revision ${conceptBase}.`), `${woke.line}\n기준 ${conceptBase}`);

    // 사람이 그 뒤 바꾸면 다시 켤 때 그 변경의 요약이 실린다. 제안이 이미 열려 있으면 켜자마자 깨운다
    const memo = await human(started, `/api/documents/${doc}/operations`, { requestId: 'h-memo', base: (await human(started, `/api/documents/${doc}/instances`)).latest, steps: [{ op: 'core.memo.add', input: { text: '사람의 메모' } }] });
    assert.equal(memo.ok, true, JSON.stringify(memo));
    const t0 = Date.now();
    const again = await runWatch({ url, key, document: doc, timeoutMs: 20_000 });
    assert.equal(again.code, 0, again.line);
    assert.ok(Date.now() - t0 < 5_000);
    const lines = again.line.split('\n');
    assert.ok(lines[0].endsWith('1 change(s) you have not seen yet:'), again.line);
    assert.match(lines[1], new RegExp(`^- ${memo.revision} Person: `));
    assert.ok(lines[2].includes(`call answer_switch with base_revision ${memo.revision}.`), again.line);

    // AI 가 반대하면 제안은 waiting_ai 로 열려 있지만 깨우지 않는다
    const now = (await human(started, `/api/documents/${doc}/instances`)).latest;
    const declined = await call(ai, 'answer_switch', { document: doc, request_id: 'ans-1', base_revision: now, proposal: proposed.proposal.id, accept: false, reason: '아직 쓰는 중' });
    assert.equal(declined.ok, true, JSON.stringify(declined));
    assert.equal(declined.proposal.status, 'waiting_ai');
    const quiet = await runWatch({ url, key, document: doc, timeoutMs: 800 });
    // 끝날 때 지켜본 작업을 적어, 다시 켤 때 --document 로 붙이게 한다(rawdev 2026-12-09)
    assert.deepEqual(quiet, { code: 4, line: `While waiting, there was no switch proposal to answer, no new selection, and no result for a work to start. It was watching work ${doc}; when you run it again, add --document ${doc}.` });

    // AI 가 연 제안(waiting_human)에도 깨우지 않는다
    const cancelled = await human(started, `/api/documents/${doc}/switch`, { proposal: proposed.proposal.id, action: 'cancel', base: (await human(started, `/api/documents/${doc}/instances`)).latest });
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
    const latest = (await human(started, `/api/documents/${doc}/instances`)).latest;
    // 편집 인스턴스는 처음의 바로 옮김으로 p2 다
    const byAi = await call(ai, 'propose_switch', { document: doc, request_id: 'ai-prop', base_revision: latest, to: 'p1' });
    assert.equal(byAi.ok, true, JSON.stringify(byAi));
    assert.equal(byAi.proposal.status, 'waiting_human');
    const stillQuiet = await runWatch({ url, key, document: doc, timeoutMs: 800 });
    assert.equal(stillQuiet.code, 4, stillQuiet.line);

    // 사람이 화면에서 바로 옮기면 AI 의 확인이 필요 없어 깨우지 않는다
    const moved = await human(started, `/api/documents/${doc}/switch`, { to: 'p1', base: (await human(started, `/api/documents/${doc}/instances`)).latest });
    assert.equal(moved.switched, true, JSON.stringify(moved));
    assert.equal((await runWatch({ url, key, document: doc, timeoutMs: 800 })).code, 4);

    // 작업이 여럿인데 고르지 않으면 code 2 와 고를 목록이다
    const second = await twoInstances(started, ai, '둘째 작업');
    const many = await runWatch({ url, key, timeoutMs: 5_000 });
    assert.equal(many.code, 2, many.line);
    assert.ok(many.line.includes(doc) && many.line.includes(second) && many.line.includes('--document'), many.line);

    // 키가 맞지 않으면 다시 잇지 않고 code 3 이다
    const badKey = await runWatch({ url, key: 'x'.repeat(64), document: doc, timeoutMs: 5_000 });
    assert.equal(badKey.code, 3);
    assert.match(badKey.line, /did not accept the AI's connection ID/);

    // 바깥에서 멈추면 그 자리에서 끝난다
    const stop = new AbortController();
    const stopping = runWatch({ url, key, document: second, signal: stop.signal });
    await sleep(200);
    stop.abort();
    assert.equal((await stopping).code, 4);
  } finally {
    await ai.close();
    await started.stop();
  }
});

test('커서를 켠 코어에서 AI 의 propose_switch 는 사람의 동의 없이 바로 옮기고, 열린 제안이 없어 aic watch 는 깨우지 않는다(032 33절 11번, rawdev 2026-11-25)', { timeout: 60_000 }, async () => {
  const data = tmp();
  const started = await startHere({ layout: layout(here), port: 0, data, log: () => undefined });
  const ai = await connectAi(started);
  try {
    const doc = await twoInstances(started, ai, '바로 옮기기');
    const before = await human(started, `/api/documents/${doc}/instances`);
    assert.equal(before.editing.id, 'p1');
    const moved = await call(ai, 'propose_switch', { document: doc, request_id: 'ai-move', base_revision: before.latest, to: 'p2', reason: '둘째 이야기를 고치려고' });
    assert.equal(moved.switched, true, JSON.stringify(moved));
    assert.equal(moved.proposal.status, 'committed');
    assert.equal(moved.switch.mode, 'ai_direct');
    assert.equal(moved.switch.reason, '둘째 이야기를 고치려고');
    // 사람의 화면은 옮겨진 화면과 옮긴 이유를 읽고, 열린 제안은 없다. 커서는 AI 에게 있어 사람의 옮기기는 거절된다
    const after = await human(started, `/api/documents/${doc}/instances`);
    assert.equal(after.editing.id, 'p2');
    assert.equal(after.proposal, null);
    assert.deepEqual({ mode: after.lastSwitch.mode, reason: after.lastSwitch.reason }, { mode: 'ai_direct', reason: '둘째 이야기를 고치려고' });
    const refused = await human(started, `/api/documents/${doc}/switch`, { to: 'p1', base: after.latest });
    assert.equal(refused.reason, 'cursor_with_ai', JSON.stringify(refused));
    const quiet = await runWatch({ url: started.core.url, key: started.core.keys.ai, document: doc, timeoutMs: 800 });
    assert.equal(quiet.code, 4, quiet.line);
    // AI 가 끝났다고 적으면 커서가 돌아와 사람이 다시 옮긴다
    // read_changes 는 글로 답한다. 어느 도구든 done: true 로 부르면 돌려준다
    await ai.callTool({ name: 'read_changes', arguments: { document: doc, done: true } });
    assert.equal((await human(started, `/api/documents/${doc}/instances`)).cursor?.holder ?? 'human', 'human');
    const back = await human(started, `/api/documents/${doc}/switch`, { to: 'p1', base: (await human(started, `/api/documents/${doc}/instances`)).latest });
    assert.equal(back.switched, true, JSON.stringify(back));
    assert.equal(back.switch.mode, 'direct');
  } finally {
    await ai.close();
    await started.stop();
  }
});

test('같은 DB 를 쓰는 다른 코어로 보낸 선택으로는 깨우지 않고, 이 코어로 보낸 선택으로만 깨운다(rawdev 2026-12-14)', { timeout: 60_000 }, async () => {
  const shared = `sqlite:${path.join(tmp(), 'shared.sqlite')}`;
  const start = () => startHere({ layout: layout(here), port: 0, data: tmp(), db: shared, log: () => undefined });
  const a = await start();
  const b = await start();
  const ai = await connectAi(a);
  try {
    const doc = await twoInstances(a, ai, '한 DB 두 코어');
    const watch = (s: Started) => runWatch({ url: s.core.url, key: s.core.keys.ai, document: doc, timeoutMs: 1500 });
    const first = await sendSelection(a, doc, 'A 로 보냄');
    assert.equal((await watch(b)).code, 4, '다른 코어로 보낸 선택으로 깨웠다');
    const woke = await watch(a);
    assert.ok(woke.line.startsWith(`AIC: the person sent selection ${first} in work ${doc}.`), woke.line);
    const second = await sendSelection(b, doc, 'B 로 보냄');
    assert.equal((await watch(a)).code, 4, '다른 코어로 보낸 선택으로 깨웠다');
    const other = await watch(b);
    assert.ok(other.line.startsWith(`AIC: the person sent selection ${second} in work ${doc}.`), other.line);
  } finally {
    await ai.close();
    await a.stop();
    await b.stop();
  }
});

test('runWatch 와 실제 코어: 사람이 선택과 말을 보내면 깨우고, AI 가 read_selection 으로 읽은 선택으로는 다시 깨우지 않는다(rawdev 2026-11-18)', { timeout: 60_000 }, async () => {
  const data = tmp();
  const l = layout(here);
  const started = await startWithoutCursor({ layout: l, port: 0, data, log: () => undefined });
  const ai = await connectAi(started);
  try {
    const url = started.core.url;
    const key = started.core.keys.ai;
    const doc = await twoInstances(started, ai, '선택 지켜보기');
    const latest = async () => (await human(started, `/api/documents/${doc}/instances`)).latest as string;
    const point = async (said: string) => {
      const base = await latest();
      const r = await human(started, `/api/documents/${doc}/concept-selections`, { base, role: 'change', said, payload: { format: 'test/1' }, records: [] });
      assert.equal(r.ok, true, JSON.stringify(r));
      return r.selection as string;
    };

    // 듣는 동안 사람이 화면을 가리켜 말을 보내면 깨운다
    const watching = runWatch({ url, key, document: doc, timeoutMs: 20_000 });
    assert.equal(await Promise.race([watching.then(() => 'ended'), sleep(500).then(() => 'waiting')]), 'waiting');
    const first = await point('여기를 고쳐');
    const woke = await watching;
    assert.equal(woke.code, 0, woke.line);
    // 사람의 말을 따옴표에 넣어 바로 싣는다(turn-taking.md 5절 10번)
    assert.deepEqual(woke.line.split('\n').slice(0, 3), [`AIC: the person sent selection ${first} in work ${doc}.`, 'Your user wrote on the AIC screen: "여기를 고쳐"', 'They pointed at screen p1.']);
    assert.ok(woke.line.endsWith(`\nWhen you are done, run this command again with --document ${doc}.`), woke.line);

    // 읽기 전에 다시 켜면 바로 깨운다. read_selection 으로 읽은 뒤에는 깨우지 않는다
    assert.equal((await runWatch({ url, key, document: doc, timeoutMs: 5_000 })).code, 0);
    const read = (await ai.callTool({ name: 'read_selection', arguments: { document: doc } })) as { content: Array<{ text: string }> };
    assert.match(read.content[0].text, new RegExp(`^Selection ${first} \\(current selection\\), `));
    assert.deepEqual(await runWatch({ url, key, document: doc, timeoutMs: 800 }), { code: 4, line: `While waiting, there was no switch proposal to answer, no new selection, and no result for a work to start. It was watching work ${doc}; when you run it again, add --document ${doc}.` });

    // 사람이 바꾼 뒤 새 선택을 보내면 그 변경의 수를 함께 싣는다. 요약은 플러그인이 만든 글이라 싣지 않는다
    const memo = await human(started, `/api/documents/${doc}/operations`, { requestId: 'h-memo', base: await latest(), steps: [{ op: 'core.memo.add', input: { text: '사람의 메모' } }] });
    assert.equal(memo.ok, true, JSON.stringify(memo));
    const second = await point('이것도');
    const again = await runWatch({ url, key, document: doc, timeoutMs: 5_000 });
    assert.equal(again.code, 0, again.line);
    assert.ok(again.line.startsWith(`AIC: the person sent selection ${second} `) && again.line.includes('There are 1 change(s) you have not seen yet. Read them with read_changes'), again.line);
    assert.ok(!again.line.includes('사람의 메모') && !again.line.includes('Person:'), again.line);

    // AI 의 확인을 기다리는 옮기기 제안이 함께 열려 있으면 제안이 먼저다. 그런 제안은 옛 코어가 남긴 것뿐이라 저장소에서 흉내 낸다
    const proposed = await call(ai, 'propose_switch', { document: doc, request_id: 'ai-prop', base_revision: await latest(), to: 'p2' });
    assert.equal(proposed.ok, true, JSON.stringify(proposed));
    legacyWaitingAi(data, doc, proposed.proposal.id, await latest());
    const both = await runWatch({ url, key, document: doc, timeoutMs: 5_000 });
    assert.ok(both.line.startsWith(`Switch proposal ${proposed.proposal.id} is`), both.line);

    // 사람이 선택을 지우면 깨울 것이 없다(제안은 취소한다)
    const cancelled = await human(started, `/api/documents/${doc}/switch`, { proposal: proposed.proposal.id, action: 'cancel', base: await latest() });
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
    await fetch(`${url}/api/documents/${doc}/selections/current`, { method: 'DELETE', headers: { authorization: `Bearer ${started.core.keys.human}` } });
    assert.equal((await runWatch({ url, key, document: doc, timeoutMs: 800 })).code, 4);
  } finally {
    await ai.close();
    await started.stop();
  }
});

test('runWatch 와 실제 코어: 사람이 화면에서 고르기만 한 것으로는 깨우지 않는다. 보내면 깨운다(032 30절 11번, rawdev 2026-11-18)', { timeout: 60_000 }, async () => {
  const data = tmp();
  const l = layout(here);
  const started = await startHere({ layout: l, port: 0, data, log: () => undefined });
  const ai = await connectAi(started);
  try {
    const url = started.core.url;
    const key = started.core.keys.ai;
    const doc = await twoInstances(started, ai, '고른 것 지켜보기');
    const base = (await human(started, `/api/documents/${doc}/instances`)).latest as string;
    const picked = { base, payload: { format: 'aic.story/selection-1', rev: base, records: [] as string[] }, records: [] };

    // 듣는 동안 사람이 고르고, 다시 고르고, 지워도 깨우지 않는다
    const watching = runWatch({ url, key, document: doc, timeoutMs: 1_500 });
    await sleep(300);
    for (const pick of [picked, { ...picked, payload: { ...picked.payload, labels: { other: '다른 곳' } } }, null, picked]) {
      const r = await human(started, `/api/documents/${doc}/picks`, { pick });
      assert.equal(r.ok, true, JSON.stringify(r));
    }
    assert.deepEqual(await watching, { code: 4, line: `While waiting, there was no switch proposal to answer, no new selection, and no result for a work to start. It was watching work ${doc}; when you run it again, add --document ${doc}.` });
    // 켜자마자 읽는 /waiting 에도 들지 않는다
    assert.equal((await runWatch({ url, key, document: doc, timeoutMs: 800 })).code, 4);
    // AI 는 read_selection 으로 읽는다
    const read = (await ai.callTool({ name: 'read_selection', arguments: { document: doc } })) as { content: Array<{ text: string }> };
    assert.match(read.content[0].text, /Picked on screen now \(not sent\): picked by Person on screen p1 \(aic\.story\) /);
    assert.ok(read.content[0].text.includes(`Revision when selected: ${base}.`), read.content[0].text);

    // 같은 화면에서 선택을 보내면 깨운다
    const shared = await human(started, `/api/documents/${doc}/concept-selections`, { ...picked, role: 'change', said: '여기' });
    assert.equal(shared.ok, true, JSON.stringify(shared));
    const woke = await runWatch({ url, key, document: doc, timeoutMs: 5_000 });
    assert.equal(woke.code, 0, woke.line);
    assert.ok(woke.line.startsWith(`AIC: the person sent selection ${shared.selection} `), woke.line);
  } finally {
    await ai.close();
    await started.stop();
  }
});

test('watch-codex 는 다시 켜도 같은 알림을 한 번만 보내고 AIC 응답 뒤 다음 알림을 보낸다', { timeout: 30_000 }, async (t) => {
  const pickup = process.env.AIC_CODEX_PICKUP_MS;
  process.env.AIC_CODEX_PICKUP_MS = '0';
  t.after(() => { if (pickup === undefined) delete process.env.AIC_CODEX_PICKUP_MS; else process.env.AIC_CODEX_PICKUP_MS = pickup; });
  const data = tmp();
  const started = await startWithoutCursor({ layout: layout(here), port: 0, data, log: () => undefined });
  // 시작할 작업을 여는 것은 그 Codex 대화다. Codex 가 아닌 대화(Claude Code 같은 것)가 연 시작의 결과는 Codex 의 watcher 에 오지 않는다(rawdev 2026-12-09)
  const ai = await connectAi(started, 'codex-mcp-client');
  const sent: BridgeNotice[] = [];
  const logs: string[] = [];
  const resumeWarning = 'Codex 재개 경고';
  const states: string[] = [];
  const options: Parameters<typeof runCodexWatch>[0] = {
    url: started.core.url, key: started.core.keys.ai, data, thread: '00000000-0000-4000-8000-000000000001',
    log: (line: string) => { logs.push(line); },
    prepare: async () => 'Desktop delivery is awaiting confirmation.',
    status: (state: string) => { states.push(state); },
    send: async (wake, delivery) => {
      delivery.markPending();
      sent.push(wake);
      return wake.kind === 'switch' ? resumeWarning : undefined;
    },
  };
  let stop = new AbortController();
  let watching = runCodexWatch({ ...options, signal: stop.signal });
  const delivered = async (count: number) => {
    for (let i = 0; i < 120 && sent.length < count; i++) await sleep(50);
    assert.equal(sent.length, count);
    return sent[count - 1];
  };

  try {
    const opened = await call(ai, 'create_document', { title: 'Codex 알림 시험', plugin: 'aic.story' });
    const made = await choose(started.core.url, started.core.keys.human, opened);
    assert.equal(made.ok, true);
    const doc = made.documentId;
    assert.equal((await delivered(1)).kind, 'start');
    assert.deepEqual(states, ['waiting'], '미로딩 대화도 감시하되 수신 확인 전에는 준비 완료로 표시하지 않는다');

    await assert.rejects(runCodexWatch(options), /is already being watched/);
    stop.abort();
    assert.equal((await watching).code, 4);
    // 이 Codex 대화의 watcher 가 읽는 것처럼 대화 번호를 붙인다. 번호 없이 읽는 것(--document 없이 켠 aic watch)에는 Codex 대화가 연 시작이 오지 않는다(rawdev 2026-12-09)
    const peek = async () => (await fetch(`${options.url}/api/watch-waiting?thread=${options.thread}`, { headers: { authorization: `Bearer ${options.key}` } })).json();
    assert.equal((await peek()).start.id, opened.start, 'Codex 에 넣는 것만으로 시작 결과를 소비하지 않는다');
    assert.equal((await peek()).start.id, opened.start);
    stop = new AbortController();
    watching = runCodexWatch({ ...options, signal: stop.signal });

    const added = await call(ai, 'add_instance', { document: doc, request_id: 'codex-add', base_revision: made.revision, package: 'aic.story', title: '둘째 이야기' });
    assert.equal(added.ok, true, JSON.stringify(added));
    const base = (await human(started, `/api/documents/${doc}/instances`)).latest;
    const selected = await human(started, `/api/documents/${doc}/concept-selections`, { base, role: 'change', said: '문자 그대로 $(echo test) & "여기"', payload: { format: 'test/1' }, records: [] });
    assert.equal(selected.ok, true, JSON.stringify(selected));
    // AI 의 확인을 기다리는 제안은 옛 코어가 남긴 것뿐이라 저장소에서 흉내 낸다. AI 가 제안하고, 사람이 메모를 쓰고, 옛 코어가 동의를 받았다
    const proposed = await call(ai, 'propose_switch', { document: doc, request_id: 'codex-prop', base_revision: base, to: 'p2' });
    assert.equal(proposed.ok, true, JSON.stringify(proposed));
    const memo = await human(started, `/api/documents/${doc}/operations`, { requestId: 'codex-memo', base: proposed.revision, steps: [{ op: 'core.memo.add', input: { text: '사람의 메모' } }] });
    assert.equal(memo.ok, true, JSON.stringify(memo));
    legacyWaitingAi(data, doc, proposed.proposal.id, memo.revision);
    await sleep(2700);
    assert.deepEqual(sent.map((w) => w.kind), ['start'], '아직 읽지 않은 시작 결과가 같은 대화에 반복해서 들어가지 않는다');

    assert.equal((await call(ai, 'list_documents', {})).start.document, doc);
    const switchWake = await delivered(2);
    assert.equal(switchWake.id, proposed.proposal.id);
    assert.ok(states.includes('ready'), 'AIC에서 이전 알림을 처리한 뒤 준비 완료로 표시한다');
    assert.match(codexWakeMessage(switchWake), /answer_switch/);
    // AIC 도구가 목록에 없는 차례의 대처(rawdev 2026-12-11): 브리지를 한 번 열어 계속 쓰고, 끝나면 done 뒤에 닫는다
    assert.match(codexWakeMessage(switchWake), /not in your tool list, reuse an aic bridge session .* keep it open while you wait for cursor approval\. When finished, release any cursor you hold with done: true, then close the bridge cleanly\./);
    const answer = await call(ai, 'answer_switch', { document: doc, request_id: 'codex-no-switch', proposal: switchWake.id, base_revision: base, accept: false, reason: '지금 화면을 계속 쓴다' });
    assert.equal(answer.ok, true, JSON.stringify(answer));

    const selectionWake = await delivered(3);
    assert.ok(logs.includes(resumeWarning), '재개 경고를 보인 뒤에도 다음 알림을 보낸다');
    assert.equal(selectionWake.id, selected.selection);
    // 사람의 말은 셸을 거치지 않고 따옴표 안에 그대로 들어가며, 다시 켤 때 쓰는 파일에는 남지 않는다
    assert.ok(codexWakeMessage(selectionWake).includes(`\nYour user wrote on the AIC screen: ${JSON.stringify('문자 그대로 $(echo test) & "여기"')}\n`));
    for (const f of fs.readdirSync(data).filter((x) => x.startsWith('codex-watch'))) assert.ok(!fs.readFileSync(path.join(data, f)).includes('echo test'), f);
    assert.ok(!JSON.stringify([logs, states]).includes('echo test'));
    const read = (await ai.callTool({ name: 'read_selection', arguments: { document: doc, selection: selectionWake.id } })) as { content: Array<{ text: string }> };
    assert.match(read.content[0].text, /\$\(echo test\) & "여기"/);
    const next = await call(ai, 'create_document', { title: '취소 시험', plugin: 'aic.story' });
    await human(started, `/api/starts/${next.start}/cancel`, {});
    assert.equal((await delivered(4)).id, next.start, '선택을 읽은 뒤 다음 알림을 받는다');
  } finally {
    stop.abort();
    await watching;
    await ai.close();
    await started.stop();
  }
});

test('watch-codex: Codex 를 실행하지 못해 보내지 못한 알림은 기다리지 않고 다시 켜면 다시 보낸다. 보냈는지 모르는 실패의 알림은 기다린다', { timeout: 60_000 }, async () => {
  // rawdev 2026-11-29: Windows 에서 codex 를 실행하지 못해(ENOENT) watch 가 끝난 뒤 다시 켜면 보내지도 않은 알림의 처리를 기다려 선택이 끝내 가지 않았다
  const thread = '00000000-0000-4000-8000-00000000000a';
  const pendingOf = (data: string) => {
    const db = new Database(path.join(data, 'codex-watch.sqlite'), { readonly: true });
    try {
      return (JSON.parse((db.prepare('SELECT state FROM binding WHERE thread = ?').get(thread) as { state: string }).state) as { pending?: WatchWake }).pending;
    } finally {
      db.close();
    }
  };
  for (const notSent of [true, false]) {
    const data = tmp();
    const started = await startWithoutCursor({ layout: layout(here), port: 0, data, log: () => undefined });
    const ai = await connectAi(started, 'codex-mcp-client');
    const logs: string[] = [];
    const base = { url: started.core.url, key: started.core.keys.ai, data, thread, log: (line: string) => { logs.push(line); } };
    const tried: BridgeNotice[] = [];
    const sent: BridgeNotice[] = [];
    const stop = new AbortController();
    let again: Promise<unknown> = Promise.resolve();
    try {
      const first = runCodexWatch({
        ...base,
        send: async (wake, delivery) => {
          delivery.markPending();
          tried.push(wake);
          throw notSent ? new CodexNotSentError('Codex 를 실행하지 못했다 (ENOENT)') : new Error('Codex 전송을 확인하지 못했다 (시간 초과)');
        },
      }).then(() => null, (e: Error) => e);
      const opened = await call(ai, 'create_document', { title: '보내지 못한 알림', plugin: 'aic.story' });
      assert.equal((await choose(started.core.url, started.core.keys.human, opened)).ok, true);
      const failed = await first;
      assert.ok(failed instanceof Error, '보내지 못하면 watch 가 오류로 끝난다');
      assert.match(failed.message, notSent ? /ENOENT/ : /시간 초과/);
      assert.deepEqual(tried.map((w) => [w.kind, w.id]), [['start', opened.start]]);
      assert.equal(pendingOf(data)?.id, notSent ? undefined : opened.start, notSent ? '보내지 않은 알림을 기다리는 것으로 남겼다' : '보냈는지 모르는 알림을 지웠다');

      // 다시 켠다. 보내지 않은 알림은 다시 보내고, 보냈는지 모르는 알림은 AIC 처리를 기다린다
      again = runCodexWatch({ ...base, signal: stop.signal, send: async (wake, delivery) => { delivery.markPending(); sent.push(wake); } });
      if (notSent) {
        for (let i = 0; i < 120 && sent.length === 0; i++) await sleep(50);
        assert.deepEqual(sent.map((w) => [w.kind, w.id]), [['start', opened.start]]);
      } else {
        await sleep(1500);
        assert.equal(sent.length, 0, '보냈는지 모르는 알림을 다시 보냈다');
        assert.ok(logs.includes(`Waiting for AIC to handle the previous start ${opened.start} notification.`), JSON.stringify(logs));
      }
    } finally {
      stop.abort();
      await again;
      await ai.close();
      await started.stop();
    }
  }
});

test('Codex 의 aic watch 는 그 대화의 AI 가 일하는 작업을 따라가고, 대화마다 자기 작업의 알림만 받는다', { timeout: 60_000 }, async () => {
  // rawdev 2026-11-29: 작업이 여럿일 때 코어가 켠 watch 가 작업을 몰라 선택 알림이 오지 않았다. 같은 대화에서 다른 작업으로 옮기면
  // 다시 켜지 않고 따라가야 하고, 다른 대화의 알림과 섞이지 않아야 한다
  const data = tmp();
  const before = process.env.AIC_NO_CODEX_WATCH;
  process.env.AIC_NO_CODEX_WATCH = '1';
  let started: Started;
  try {
    started = await startWithoutCursor({ layout: layout(here), port: 0, data, log: () => undefined });
  } finally {
    if (before === undefined) delete process.env.AIC_NO_CODEX_WATCH;
    else process.env.AIC_NO_CODEX_WATCH = before;
  }
  const T1 = '11111111-1111-4111-8111-111111111111';
  const T2 = '22222222-2222-4222-8222-222222222222';
  const T3 = '33333333-3333-4333-8333-333333333333';
  const helper = await connectAi(started);
  const [ai1, ai2, ai3] = [await connectAi(started), await connectAi(started), await connectAi(started)];
  const make = async (title: string) => {
    const made = await choose(started.core.url, started.core.keys.human, await call(helper, 'create_document', { title, plugin: 'aic.story' }));
    assert.equal(made.ok, true, JSON.stringify(made));
    await call(helper, 'list_documents', {});
    return made.documentId as string;
  };
  const select = async (doc: string, said: string) => {
    const base = (await human(started, `/api/documents/${doc}/instances`)).latest;
    const r = await human(started, `/api/documents/${doc}/concept-selections`, { base, role: 'change', said, payload: { format: 'test/1' }, records: [] });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.selection as string;
  };
  const watchers: { stop: AbortController; done: Promise<unknown>; sent: BridgeNotice[]; logs: string[] }[] = [];
  const watchThread = (thread: string) => {
    const w = { stop: new AbortController(), done: Promise.resolve() as Promise<unknown>, sent: [] as BridgeNotice[], logs: [] as string[] };
    w.done = runCodexWatch({
      url: started.core.url, key: started.core.keys.ai, data, thread, signal: w.stop.signal,
      log: (line: string) => { w.logs.push(line); },
      send: async (wake, delivery) => { delivery.markPending(); w.sent.push(wake); },
    });
    watchers.push(w);
    return w;
  };
  const arrives = async (w: { sent: BridgeNotice[] }, pred: (x: BridgeNotice) => boolean, what: string) => {
    for (let i = 0; i < 200; i++) {
      const found = w.sent.find(pred);
      if (found) return found;
      await sleep(50);
    }
    assert.fail(`${what} 이 오지 않았다`);
  };
  const watchingOf = async (doc: string) => ((await human(started, `/api/documents/${doc}/activity`)).ai as { watching: boolean }[]).some((a) => a.watching);

  try {
    const A = await make('Promo contents');
    const B = await make('Novel');
    // 두 Codex 대화가 각자 start_work 로 대화 번호를 알리고 서로 다른 작업에서 일한다
    for (const [c, thread] of [[ai1, T1], [ai2, T2]] as const) assert.equal((await call(c, 'start_work', { client: 'codex', codex_thread: thread })).ok, true);
    await ai1.callTool({ name: 'read_concept', arguments: { document: A } });
    await ai2.callTool({ name: 'read_concept', arguments: { document: B } });
    assert.equal((await (await fetch(`${started.core.url}/api/watch-focus?thread=${T1}`, { headers: { authorization: `Bearer ${started.core.keys.ai}` } })).json()).document, A);
    const w1 = watchThread(T1);
    const w2 = watchThread(T2);

    // 작업이 여럿이어도 이미 연 작업의 선택이 그 대화에만 온다
    const sa = await select(A, 'A 의 이 부분');
    assert.equal((await arrives(w1, (x) => x.document === A && x.id === sa, 'A 의 선택')).document, A);
    const sb = await select(B, 'B 의 이 부분');
    assert.equal((await arrives(w2, (x) => x.document === B && x.id === sb, 'B 의 선택')).document, B);
    await sleep(600);
    assert.ok(!w1.sent.some((x) => x.document === B), '대화 1 에 B 의 선택이 섞였다');
    assert.ok(!w2.sent.some((x) => x.document === A), '대화 2 에 A 의 선택이 섞였다');
    assert.equal(await watchingOf(A), true);

    // 같은 대화 1 이 B 로 옮기면 다시 켜지 않고 B 를 지켜본다. B 의 새 선택이 대화 1 에도 온다(대화 2 도 B 에 있다)
    await ai1.callTool({ name: 'read_concept', arguments: { document: B } });
    for (let i = 0; i < 200 && !w1.logs.some((l) => l.includes(`is working in work ${B}.`)); i++) await sleep(50);
    assert.ok(w1.logs.some((l) => l.includes(`is working in work ${B}.`)), JSON.stringify(w1.logs));
    for (let i = 0; i < 100 && (await watchingOf(A)); i++) await sleep(50);
    assert.equal(await watchingOf(A), false, '아무도 A 를 지켜보지 않는데 눈 아이콘이 켜짐이다');
    const sb2 = await select(B, 'B 의 다른 부분');
    assert.equal((await arrives(w1, (x) => x.document === B && x.id === sb2, '옮긴 뒤 B 의 선택')).document, B);
    assert.equal(w1.sent.filter((x) => x.document === A).length, 1, 'A 의 선택을 다시 보냈다');

    // 작업이 여럿이고 아직 작업을 모르는 대화의 watch 는 끝나지 않고 기다리다가, 그 대화의 AI 가 작업을 정하면 그 작업의 알림을 받는다
    const w3 = watchThread(T3);
    await sleep(800);
    assert.equal(w3.sent.length, 0);
    assert.equal(await Promise.race([w3.done.then(() => 'ended'), sleep(200).then(() => 'running')]), 'running');
    assert.equal((await call(ai3, 'start_work', { client: 'codex', codex_thread: T3 })).ok, true);
    await ai3.callTool({ name: 'read_concept', arguments: { document: A } });
    // 대화 1 이 읽지 않고 떠난 A 의 선택이 그 작업으로 온 대화 3 에 온다
    assert.equal((await arrives(w3, (x) => x.document === A && x.id === sa, 'A 에 온 대화 3 의 선택')).document, A);
  } finally {
    for (const w of watchers) w.stop.abort();
    for (const w of watchers) await w.done.catch(() => undefined);
    for (const c of [helper, ai1, ai2, ai3]) await c.close();
    await started.stop();
  }
});

/** 사람의 화면이 그 작업을 연 것처럼 사람 키로 작업의 알림 연결을 연다. 돌려준 함수로 닫는다. */
async function openScreen(started: Started, doc: string): Promise<() => Promise<void>> {
  const ctl = new AbortController();
  const res = await fetch(`${started.core.url}/api/documents/${encodeURIComponent(doc)}/events`, { headers: { authorization: `Bearer ${started.core.keys.human}` }, signal: ctl.signal });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  await reader.read();
  void (async () => {
    for (;;) if ((await reader.read()).done) return;
  })().catch(() => undefined);
  return async () => {
    ctl.abort();
    await sleep(100);
  };
}

/** 사람이 화면을 가리켜 말을 보낸 것처럼 개념 화면 선택을 보낸다. */
async function sendSelection(started: Started, doc: string, said: string): Promise<string> {
  const base = (await human(started, `/api/documents/${doc}/instances`)).latest;
  const r = await human(started, `/api/documents/${doc}/concept-selections`, { base, role: 'change', said, payload: { format: 'test/1' }, records: [] });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.selection as string;
}

test('--document 없이 켠 aic watch 는 작업이 여럿이면 사람이 화면에서 마지막으로 연 작업을 고르고(rawdev 2026-12-07), 고른 뒤에는 다른 작업을 열어도 옮기지 않는다(rawdev 2026-12-09). 연 작업이 없을 때만 code 2 다', { timeout: 60_000 }, async () => {
  const data = tmp();
  const started = await startHere({ layout: layout(here), port: 0, data, log: () => undefined });
  const ai = await connectAi(started);
  const closing: Array<() => Promise<void>> = [];
  const url = started.core.url;
  const key = started.core.keys.ai;
  const make = async (title: string) => {
    const made = await choose(url, started.core.keys.human, await call(ai, 'create_document', { title, plugin: 'aic.story' }));
    assert.equal(made.ok, true, JSON.stringify(made));
    // 시작할 작업의 결과를 읽어 둔다. 읽지 않은 결과가 있으면 aic watch 가 그것으로 먼저 깨운다
    await call(ai, 'list_documents', {});
    return made.documentId as string;
  };
  const watchingOf = async (doc: string) => ((await human(started, `/api/documents/${doc}/activity`)).ai as { watching: boolean }[]).some((a) => a.watching);
  const until = async (fn: () => Promise<boolean>, what: string) => {
    for (let i = 0; i < 200; i++) {
      if (await fn()) return;
      await sleep(50);
    }
    assert.fail(`${what} 을 기다리다 끝났다`);
  };
  try {
    const A = await make('화면 작업 A');
    const B = await make('화면 작업 B');

    // 사람이 화면에서 연 작업이 없으면 지금처럼 code 2 와 고를 목록이다
    const none = await runWatch({ url, key, timeoutMs: 5_000 });
    assert.equal(none.code, 2, none.line);
    assert.ok(none.line.includes(A) && none.line.includes(B) && none.line.includes('--document'), none.line);
    assert.match(none.line, /none of them is open on the person's screen/);

    // 사람이 B 를 열면 B 를 지켜보고, B 에서 보낸 선택으로 깨운다
    closing.push(await openScreen(started, B));
    const watching = runWatch({ url, key, timeoutMs: 20_000 });
    await until(() => watchingOf(B), 'B 를 지켜봄');
    assert.equal(await watchingOf(A), false);
    assert.equal(await Promise.race([watching.then(() => 'ended'), sleep(300).then(() => 'waiting')]), 'waiting');
    const sb = await sendSelection(started, B, 'B 의 여기');
    const woke = await watching;
    assert.equal(woke.code, 0, woke.line);
    assert.ok(woke.line.startsWith(`AIC: the person sent selection ${sb} in work ${B}.`), woke.line);
    await ai.callTool({ name: 'read_selection', arguments: { document: B } });

    // 깨우는 글은 다시 켤 때 그 작업을 --document 로 붙이라고 한다(rawdev 2026-12-09)
    assert.ok(woke.line.endsWith(`When you are done, run this command again with --document ${B}.`), woke.line);

    // 지켜보는 동안 사람이 A 를 열어도 B 에 머문다(rawdev 2026-12-09). 같은 코어의 다른 AI 대화가 화면에 연 작업으로 가지 않게 하려는 것이다.
    // A 에서 보낸 선택으로는 깨우지 않고 B 에서 보낸 선택으로 깨운다
    const staying = runWatch({ url, key, timeoutMs: 20_000 });
    await until(() => watchingOf(B), '다시 B 를 지켜봄');
    closing.push(await openScreen(started, A));
    await sleep(600);
    assert.equal(await watchingOf(A), false, '사람이 A 를 열자 A 로 옮겼다');
    assert.equal(await watchingOf(B), true);
    const sa = await sendSelection(started, A, 'A 의 여기');
    assert.equal(await Promise.race([staying.then(() => 'ended'), sleep(600).then(() => 'waiting')]), 'waiting', 'A 의 선택으로 깨웠다');
    const sb2 = await sendSelection(started, B, 'B 의 다른 곳');
    const stayedWoke = await staying;
    assert.equal(stayedWoke.code, 0, stayedWoke.line);
    assert.ok(stayedWoke.line.startsWith(`AIC: the person sent selection ${sb2} in work ${B}.`), stayedWoke.line);
    await ai.callTool({ name: 'read_selection', arguments: { document: B } });
    // 새로 켠 watch 는 그때 화면에서 마지막으로 연 A 를 고르고 아직 읽지 않은 A 의 선택으로 깨운다
    const fresh = await runWatch({ url, key, timeoutMs: 5_000 });
    assert.ok(fresh.line.startsWith(`AIC: the person sent selection ${sa} in work ${A}.`), fresh.line);
    await ai.callTool({ name: 'read_selection', arguments: { document: A } });

    // --document 로 정한 watch 는 사람이 다른 작업을 열어도 옮기지 않는다
    const stop = new AbortController();
    const fixed = runWatch({ url, key, document: B, timeoutMs: 20_000, signal: stop.signal });
    await until(() => watchingOf(B), '--document 의 B 를 지켜봄');
    closing.push(await openScreen(started, A));
    await sleep(500);
    assert.equal(await watchingOf(A), false, '--document 로 정한 watch 가 옮겼다');
    assert.equal(await watchingOf(B), true);
    stop.abort();
    assert.equal((await fixed).code, 4);
  } finally {
    for (const close of closing) await close();
    await ai.close();
    await started.stop();
  }
});

test('Codex 의 aic watch 는 그 대화의 AI 가 아직 작업 도구를 부르지 않았으면 사람이 화면에서 연 작업을 따라가고, AI 가 작업을 정하면 그것이 먼저다(rawdev 2026-12-07)', { timeout: 60_000 }, async () => {
  const data = tmp();
  const before = process.env.AIC_NO_CODEX_WATCH;
  process.env.AIC_NO_CODEX_WATCH = '1';
  let started: Started;
  try {
    started = await startHere({ layout: layout(here), port: 0, data, log: () => undefined });
  } finally {
    if (before === undefined) delete process.env.AIC_NO_CODEX_WATCH;
    else process.env.AIC_NO_CODEX_WATCH = before;
  }
  const T = '44444444-4444-4444-8444-444444444444';
  const helper = await connectAi(started);
  const ai = await connectAi(started);
  const closing: Array<() => Promise<void>> = [];
  // 사람이 만든 작업이다. 다른 AI 대화가 create_document 로 연 작업은 이 대화의 watcher 가 화면에서 고르지 않는다(rawdev 2026-12-09, 아래 시험)
  const make = async (title: string) => {
    const made = await human(started, '/api/documents', { title, plugin: 'aic.story' });
    assert.ok(made.documentId, JSON.stringify(made));
    return made.documentId as string;
  };
  const focusOf = async (thread?: string) =>
    (await (await fetch(`${started.core.url}/api/watch-focus${thread ? `?thread=${thread}` : ''}`, { headers: { authorization: `Bearer ${started.core.keys.ai}` } })).json()) as { document: string | null; from: string | null };
  const w = { stop: new AbortController(), sent: [] as BridgeNotice[], logs: [] as string[] };
  let done: Promise<unknown> = Promise.resolve();
  const logged = async (pred: (l: string) => boolean, what: string) => {
    for (let i = 0; i < 200 && !w.logs.some(pred); i++) await sleep(50);
    assert.ok(w.logs.some(pred), `${what}: ${JSON.stringify(w.logs)}`);
  };
  const arrives = async (pred: (x: BridgeNotice) => boolean, what: string) => {
    for (let i = 0; i < 200; i++) {
      if (w.sent.some(pred)) return;
      await sleep(50);
    }
    assert.fail(`${what} 이 오지 않았다`);
  };
  try {
    const A = await make('Codex 화면 A');
    const B = await make('Codex 화면 B');
    assert.equal((await call(ai, 'start_work', { client: 'codex', codex_thread: T })).ok, true);
    assert.deepEqual(await focusOf(T), { ok: true, document: null, from: null });
    done = runCodexWatch({
      url: started.core.url, key: started.core.keys.ai, data, thread: T, signal: w.stop.signal,
      log: (line: string) => { w.logs.push(line); },
      send: async (wake, delivery) => { delivery.markPending(); w.sent.push(wake); },
    });
    // 아직 따라갈 작업이 없다. 끝나지 않고 기다린다
    assert.equal(await Promise.race([done.then(() => 'ended'), sleep(800).then(() => 'running')]), 'running');
    assert.deepEqual([w.sent.length, w.logs.filter((l) => l.includes('Watching that work.'))], [0, []]);

    // 사람이 B 를 열면 그 작업을 지켜보고 B 의 선택이 이 대화에 온다
    closing.push(await openScreen(started, B));
    assert.deepEqual(await focusOf(T), { ok: true, document: B, from: 'screen' });
    await logged((l) => l.includes(`the person opened work ${B} on the screen last. Watching that work.`), '화면을 따라간 줄');
    const sb = await sendSelection(started, B, 'B 를 고쳐');
    await arrives((x) => x.document === B && x.id === sb, 'B 의 선택');
    await ai.callTool({ name: 'read_selection', arguments: { document: B, selection: sb } });

    // AI 가 A 의 도구를 부르면 A 가 먼저다
    await ai.callTool({ name: 'read_concept', arguments: { document: A } });
    await logged((l) => l.includes(`is working in work ${A}. Watching that work.`), 'AI 의 작업을 따라간 줄');
    assert.deepEqual(await focusOf(T), { ok: true, document: A, from: 'ai' });

    // 그 뒤 사람이 화면에서 B 를 다시 열어도 옮기지 않는다. 대화 번호가 없는 읽기(--document 없이 켠 watch)는 화면의 B 다
    const lines = w.logs.length;
    closing.push(await openScreen(started, B));
    await sleep(600);
    assert.deepEqual(await focusOf(T), { ok: true, document: A, from: 'ai' });
    assert.deepEqual(await focusOf(), { ok: true, document: B, from: 'screen' });
    assert.ok(!w.logs.slice(lines).some((l) => l.includes('Watching that work.')), JSON.stringify(w.logs.slice(lines)));
    const sb2 = await sendSelection(started, B, 'B 의 다른 곳');
    const sa = await sendSelection(started, A, 'A 를 고쳐');
    await arrives((x) => x.document === A && x.id === sa, 'A 의 선택');
    assert.ok(!w.sent.some((x) => x.id === sb2), 'AI 가 A 에 있는데 B 의 선택이 왔다');
  } finally {
    w.stop.abort();
    await done.catch(() => undefined);
    for (const close of closing) await close();
    for (const c of [helper, ai]) await c.close();
    await started.stop();
  }
});

/** AIC_NO_CODEX_WATCH 로 켠 코어. start_work 의 codex_thread 가 Codex 를 깨우는 명령을 켜지 않고, 시험이 runCodexWatch 를 이 프로세스 안에서 돌린다. */
async function startWithoutCodexWatch(data: string): Promise<Started> {
  const before = process.env.AIC_NO_CODEX_WATCH;
  process.env.AIC_NO_CODEX_WATCH = '1';
  try {
    return await startHere({ layout: layout(here), port: 0, data, log: () => undefined });
  } finally {
    if (before === undefined) delete process.env.AIC_NO_CODEX_WATCH;
    else process.env.AIC_NO_CODEX_WATCH = before;
  }
}

/** 이 프로세스 안에서 돈 Codex 대화의 watcher. 보낸 알림과 남긴 줄을 모은다. */
function codexWatcher(started: Started, data: string, thread: string) {
  const w = { stop: new AbortController(), sent: [] as BridgeNotice[], logs: [] as string[], done: Promise.resolve() as Promise<unknown> };
  w.done = runCodexWatch({
    url: started.core.url, key: started.core.keys.ai, data, thread, signal: w.stop.signal,
    log: (line: string) => { w.logs.push(line); },
    send: async (wake, delivery) => { delivery.markPending(); w.sent.push(wake); },
  });
  return w;
}
const waitFor = async (fn: () => boolean | Promise<boolean>, what: string) => {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return;
    await sleep(50);
  }
  assert.fail(`${what} 을 기다리다 끝났다`);
};

test('Codex 가 시작 결과를 읽고 새 작업을 열면 감시가 다시 준비되고 그 작업에서 보낸 선택을 한 번 받는다', { timeout: 60_000 }, async (t) => {
  const pickup = process.env.AIC_CODEX_PICKUP_MS;
  process.env.AIC_CODEX_PICKUP_MS = '25';
  t.after(() => { if (pickup === undefined) delete process.env.AIC_CODEX_PICKUP_MS; else process.env.AIC_CODEX_PICKUP_MS = pickup; });
  const data = tmp();
  const started = await startWithoutCodexWatch(data);
  const ai = await connectAi(started, 'codex-mcp-client');
  const thread = '00000000-0000-4000-8000-0000000000c5';
  const stop = new AbortController();
  const states: string[] = [];
  const sent: BridgeNotice[] = [];
  let watching: Promise<unknown> = Promise.resolve();
  try {
    await call(ai, 'start_work', { client: 'codex', codex_thread: thread });
    const first = await twoInstances(started, ai, '첫 작업');
    watching = runCodexWatch({
      url: started.core.url, key: started.core.keys.ai, data, thread, signal: stop.signal,
      log: () => undefined,
      status: (state) => { states.push(state); },
      send: async (wake, delivery) => {
        delivery.markPending();
        sent.push(wake);
        return 'not confirmed';
      },
    });
    const watchingWork = async (doc: string) => (await human(started, `/api/documents/${doc}/activity`)).ai.some((a: { watching: boolean }) => a.watching);
    await waitFor(() => watchingWork(first), '첫 작업 감시');
    const opened = await call(ai, 'create_document', { title: '새 작업', plugin: 'aic.story' });
    const made = await choose(started.core.url, started.core.keys.human, opened);
    assert.equal(made.ok, true);
    const doc = made.documentId;
    await waitFor(() => states.at(-1) === 'uncertain', '시작 알림 지연');
    assert.equal((await call(ai, 'list_documents', {})).start.document, doc);
    await call(ai, 'describe_document', { document: doc });
    await waitFor(() => watchingWork(doc), '새 작업 감시');
    await waitFor(() => states.at(-1) === 'ready', '시작 결과 처리 뒤 준비 완료');
    const selected = await human(started, `/api/documents/${doc}/concept-selections`, {
      base: made.revision, role: 'change', said: '다음 선택', payload: { format: 'test/1' }, records: [],
    });
    assert.equal(selected.ok, true);
    await waitFor(() => sent.some((wake) => wake.kind === 'selection'), '새 작업의 선택 전달');
    const read = await ai.callTool({ name: 'read_selection', arguments: { document: doc, selection: selected.selection } });
    assert.match(JSON.stringify(read.content), /다음 선택/);
    await waitFor(() => states.at(-1) === 'ready', '선택 처리 뒤 준비 완료');
    assert.deepEqual(sent.map(({ kind, id, document }) => [kind, id, document]), [
      ['start', opened.start, doc], ['selection', selected.selection, doc],
    ]);
  } finally {
    stop.abort();
    await watching;
    await ai.close();
    await started.stop();
  }
});

test('한 코어에 Codex 와 Claude Code: Claude 가 새 작업을 만들고 화면이 그 작업을 열어도 Codex 의 watcher 는 Codex 의 작업에 머물고, Claude 의 시작 결과와 그 작업의 선택으로 깨지 않는다. Codex 가 그 작업의 도구를 부르면 옮긴다(rawdev 2026-12-09)', { timeout: 90_000 }, async () => {
  const data = tmp();
  const started = await startWithoutCodexWatch(data);
  const T = '55555555-5555-4555-8555-555555555555';
  const codex = await connectAi(started, 'codex-mcp-client');
  const claude = await connectAi(started, 'claude-code');
  const closing: Array<() => Promise<void>> = [];
  const focusOf = async (thread?: string) =>
    (await (await fetch(`${started.core.url}/api/watch-focus${thread ? `?thread=${thread}` : ''}`, { headers: { authorization: `Bearer ${started.core.keys.ai}` } })).json()) as { document: string | null; from: string | null; skipped?: string[] };
  let w: ReturnType<typeof codexWatcher> | null = null;
  try {
    // Codex 가 codex_thread 로 start_work 를 부르고 작업 A 를 만들어 일한다. 화면은 A 를 연다
    assert.equal((await call(codex, 'start_work', { client: 'codex', codex_thread: T })).ok, true);
    const madeA = await choose(started.core.url, started.core.keys.human, await call(codex, 'create_document', { title: 'Codex 의 작업', plugin: 'aic.story' }));
    const A = madeA.documentId;
    assert.equal((await call(codex, 'list_documents', {})).start.document, A);
    closing.push(await openScreen(started, A));
    await codex.callTool({ name: 'read_concept', arguments: { document: A } });
    w = codexWatcher(started, data, T);
    const watcher = w;
    await waitFor(() => watcher.logs.some((l) => l.includes(`is working in work ${A}. Watching that work.`)), 'A 를 지켜봄');

    // Claude Code 가 같은 코어에서 start_work 를 부르고 작업 B 를 만든다. 사람이 선택창에서 고르고 화면이 B 를 연다
    assert.equal((await call(claude, 'start_work', { client: 'claude-code' })).ok, true);
    const opened = await call(claude, 'create_document', { title: 'Claude 의 작업', plugin: 'aic.story' });
    const B = (await choose(started.core.url, started.core.keys.human, opened)).documentId;
    closing.push(await openScreen(started, B));
    await sleep(1500);
    assert.ok(!watcher.logs.some((l) => l.includes(B)), `Codex 의 watcher 가 B 로 옮겼다: ${JSON.stringify(watcher.logs)}`);
    assert.ok(!watcher.sent.some((x) => x.kind === 'start' && x.id === opened.start), 'Claude 의 시작 결과로 Codex 를 깨웠다');
    assert.deepEqual(await focusOf(T), { ok: true, document: A, from: 'ai' });
    // Claude 의 시작 결과는 Claude 에게 간다. --document 없이 켠 Claude 의 aic watch 는 화면의 B 를 고른다
    assert.equal((await call(claude, 'list_documents', {})).start.document, B);
    assert.deepEqual(await focusOf(), { ok: true, document: B, from: 'screen' });
    // Codex 의 list_documents 는 Claude 의 시작을 싣지 않고 자기가 연 A 의 시작을 싣는다
    assert.equal((await call(codex, 'list_documents', {})).start?.document, A);

    // B 에서 보낸 선택은 Codex 를 깨우지 않고, A 에서 보낸 선택은 깨운다
    const sb = await sendSelection(started, B, 'B 를 고쳐');
    const sa = await sendSelection(started, A, 'A 를 고쳐');
    await waitFor(() => watcher.sent.some((x) => x.kind === 'selection' && x.document === A && x.id === sa), 'A 의 선택');
    assert.ok(!watcher.sent.some((x) => x.document === B), 'B 의 선택이 Codex 에 왔다');
    await codex.callTool({ name: 'read_selection', arguments: { document: A, selection: sa } });

    // Codex 가 B 의 도구를 부르면 그때 B 로 옮기고, 아직 읽지 않은 B 의 선택이 온다
    await codex.callTool({ name: 'read_concept', arguments: { document: B } });
    await waitFor(() => watcher.logs.some((l) => l.includes(`is working in work ${B}. Watching that work.`)), 'B 로 옮김');
    await waitFor(() => watcher.sent.some((x) => x.kind === 'selection' && x.document === B && x.id === sb), '옮긴 뒤 B 의 선택');
  } finally {
    w?.stop.abort();
    await w?.done.catch(() => undefined);
    for (const close of closing) await close();
    for (const c of [codex, claude]) await c.close();
    await started.stop();
  }
});

test('아직 작업이 없는 Codex 의 watcher 는 화면에서 처음 작업을 고르고 그 뒤 화면을 따라 옮기지 않는다. 다른 AI 대화가 create_document 로 연 작업은 고르지 않고 다음 작업을 고른다(rawdev 2026-12-09)', { timeout: 90_000 }, async () => {
  const data = tmp();
  const started = await startWithoutCodexWatch(data);
  const T = '66666666-6666-4666-8666-666666666666';
  const claude = await connectAi(started, 'claude-code');
  const codex = await connectAi(started, 'codex-mcp-client');
  const closing: Array<() => Promise<void>> = [];
  const focusOf = async (thread?: string) =>
    (await (await fetch(`${started.core.url}/api/watch-focus${thread ? `?thread=${thread}` : ''}`, { headers: { authorization: `Bearer ${started.core.keys.ai}` } })).json()) as { document: string | null; from: string | null; skipped?: string[] };
  const byPerson = async (title: string) => (await human(started, '/api/documents', { title, plugin: 'aic.story' })).documentId as string;
  let w: ReturnType<typeof codexWatcher> | null = null;
  try {
    const A = await byPerson('사람의 작업 A');
    const C = await byPerson('사람의 작업 C');
    // Claude 가 만든 작업 B 를 화면이 연다. 대화 번호가 T 인 watcher 는 그 작업을 건너뛰고, 화면에 다른 작업이 없으니 기다린다
    assert.equal((await call(claude, 'start_work', { client: 'claude-code' })).ok, true);
    const B = (await choose(started.core.url, started.core.keys.human, await call(claude, 'create_document', { title: 'Claude 의 작업', plugin: 'aic.story' }))).documentId;
    await call(claude, 'list_documents', {});
    closing.push(await openScreen(started, B));
    assert.deepEqual(await focusOf(T), { ok: true, document: null, from: null, skipped: [B] });
    w = codexWatcher(started, data, T);
    const watcher = w;
    await sleep(1000);
    assert.ok(!watcher.logs.some((l) => l.includes('Watching that work.')), JSON.stringify(watcher.logs));
    assert.equal(await Promise.race([watcher.done.then(() => 'ended'), sleep(100).then(() => 'running')]), 'running');
    // --document 없이 켠 aic watch(Claude 의 것)는 B 를 고른다. 자기 대화가 연 작업이다
    assert.deepEqual(await focusOf(), { ok: true, document: B, from: 'screen' });

    // 사람이 A 를 열면 그 작업을 고른다
    closing.push(await openScreen(started, A));
    await waitFor(() => watcher.logs.some((l) => l.includes(`the person opened work ${A} on the screen last. Watching that work.`)), '화면의 A 를 고름');
    // 그 뒤 사람이 C 를 열어도 A 에 머문다. C 의 선택은 오지 않고 A 의 선택이 온다
    closing.push(await openScreen(started, C));
    await sleep(800);
    assert.ok(!watcher.logs.some((l) => l.includes(C)), `화면을 따라 C 로 옮겼다: ${JSON.stringify(watcher.logs)}`);
    const sc = await sendSelection(started, C, 'C 를 고쳐');
    const sa = await sendSelection(started, A, 'A 를 고쳐');
    await waitFor(() => watcher.sent.some((x) => x.document === A && x.id === sa), 'A 의 선택');
    assert.ok(!watcher.sent.some((x) => x.document === C), 'C 의 선택이 왔다');

    // 이 대화의 AI 가 C 의 도구를 부르면 C 로 옮긴다
    assert.equal((await call(codex, 'start_work', { client: 'codex', codex_thread: T })).ok, true);
    await codex.callTool({ name: 'read_concept', arguments: { document: C } });
    await waitFor(() => watcher.logs.some((l) => l.includes(`is working in work ${C}. Watching that work.`)), 'C 로 옮김');
    await waitFor(() => watcher.sent.some((x) => x.document === C && x.id === sc), '옮긴 뒤 C 의 선택');
  } finally {
    w?.stop.abort();
    await w?.done.catch(() => undefined);
    for (const close of closing) await close();
    for (const c of [codex, claude]) await c.close();
    await started.stop();
  }
});

test('Codex 의 watcher 가 지켜보던 작업을 읽지 못하게 되면(저장소를 목록에서 뺌) 그 작업을 놓고 화면에서 다시 고른다(rawdev 2026-12-09)', { timeout: 30_000 }, async () => {
  // 작업을 읽지 못하는 코어를 흉내 낸 작은 서버. 지금 코어에는 작업을 지우는 요청이 없고, 저장소를 빼는 시험은 AppData 밖의 폴더가 있어야 한다.
  // 읽지 못한 작업은 지금 코어처럼 200 과 ok: false 로 답한다
  const state = { focus: { document: 'G', from: 'screen' } as { document: string | null; from: string | null }, gone: new Set<string>() };
  const globals = new Set<http.ServerResponse>();
  const streams = new Map<string, Set<http.ServerResponse>>();
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://core');
    const json = (b: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(b));
    };
    const sse = (set: Set<http.ServerResponse>) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': connected\n\n');
      set.add(res);
      req.on('close', () => set.delete(res));
    };
    if (u.pathname === '/api/events') return sse(globals);
    if (u.pathname === '/api/watch-focus') return json({ ok: true, ...state.focus });
    if (u.pathname === '/api/watch-waiting') return json({ ok: true, start: null, waiting: null });
    if (u.pathname === '/api/documents') return json([{ id: 'A', title: '남는 작업' }, { id: 'G', title: '뺄 작업' }].filter((d) => !state.gone.has(d.id)));
    const m = /^\/api\/documents\/([^/]+)\/(events|watch-waiting|instances)$/.exec(u.pathname);
    if (m && m[2] === 'events') {
      const set = streams.get(m[1]) ?? new Set<http.ServerResponse>();
      streams.set(m[1], set);
      return sse(set);
    }
    if (m && state.gone.has(m[1])) return json({ ok: false, error: 'NOT_FOUND', summary: `There is no work ${m[1]}` });
    if (m) return json({ ok: true, latest: 'h1', pending: [], more: 0, proposal: null, selection: null, start: null });
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const data = tmp();
  const stop = new AbortController();
  const logs: string[] = [];
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const done = runCodexWatch({ url, key: 'k', data, thread: '77777777-7777-4777-8777-777777777777', signal: stop.signal, log: (l) => { logs.push(l); }, send: async (_wake, delivery) => { delivery.markPending(); } });
  const push = (set: Set<http.ServerResponse> | undefined, kind: string, d: string) => {
    for (const res of set ?? []) res.write(`event: ${kind}\ndata: ${d}\n\n`);
  };
  try {
    await waitFor(() => logs.some((l) => l.includes('opened work G on the screen last. Watching that work.')) && (streams.get('G')?.size ?? 0) > 0, '화면의 G 를 고름');
    // G 를 읽지 못하게 된 뒤 그 작업의 알림 연결에 알림이 오면 다시 읽다가 읽지 못한다. watcher 는 끝나지 않고 G 를 놓는다
    state.gone.add('G');
    push(streams.get('G'), 'start', 'start-1');
    await waitFor(() => logs.some((l) => l.includes('Stopped watching work G.')), 'G 를 놓음');
    assert.equal(logs.find((l) => l.includes('Stopped watching work G.')), 'Could not read work G: There is no work G. Stopped watching work G.');
    assert.equal(await Promise.race([done.then(() => 'ended'), sleep(200).then(() => 'running')]), 'running');
    // 사람이 화면에서 A 를 열면 그 작업을 고른다
    state.focus = { document: 'A', from: 'screen' };
    push(globals, 'focus', 'screen');
    await waitFor(() => logs.some((l) => l.includes('opened work A on the screen last. Watching that work.')), '화면의 A 를 고름');
  } finally {
    stop.abort();
    await done.catch(() => undefined);
    srv.closeAllConnections();
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

test('runWatch: 닿지 않는 주소는 정한 횟수만큼 다시 이어 본 뒤 code 3 이다', async () => {
  const t0 = Date.now();
  const r = await runWatch({ url: 'http://127.0.0.1:1', key: 'k', document: 'd1', retryMs: 20, maxRetries: 2 });
  // 지켜보던 작업을 적어, 다시 켤 때 --document 로 붙이게 한다(rawdev 2026-12-09)
  assert.deepEqual(r, { code: 3, line: 'Cannot reach the core. Run this again after the core starts. It was watching work d1; when you run it again, add --document d1.' });
  assert.ok(Date.now() - t0 < 10_000);
  // 작업을 고르는 읽기도 같은 규칙이다
  assert.equal((await runWatch({ url: 'http://127.0.0.1:1', key: 'k', retryMs: 20, maxRetries: 1 })).code, 3);
});

test('MCP 안내: aic 로 켠 코어는 옮기기와 선택 지켜보기와 watch 명령을 GUIDE 뒤에 싣고, watchCommand 없이 만든 서버는 싣지 않는다', async () => {
  const data = tmp();
  const l = layout(here);
  const started = await startHere({ layout: l, port: 0, data, log: () => undefined });
  const ai = await connectAi(started);
  try {
    const text = ai.getInstructions() ?? '';
    assert.ok(text.includes('Watching for switches and selections'), text.slice(0, 200));
    // 명령 줄에는 Codex 의 것이 아니라고 적는다(2026-12-08, Codex 의 AI 가 이 명령을 그대로 돌렸다)
    const commandLine = `- Command (not for Codex): ${watchCommand(l, 0, data)}`;
    assert.ok(text.includes(commandLine), `${text.slice(text.indexOf('- Command'), text.indexOf('- Command') + 400)}\n기대: ${commandLine}`);
    assert.ok(text.includes('"watch" "--data"'));
    assert.ok(text.includes(`${commandLine}\n  In PowerShell, put & at the very front.`));
    // Codex 의 AI 는 이 명령을 스스로 켜거나 끄지 않는다. 코어가 켠 watch 가 작업을 따라간다(rawdev 2026-11-29). 그 줄이 맨 앞이다(2026-12-08)
    assert.ok(text.includes('Watching for switches and selections\n- Codex: do not start or stop this command yourself. Call start_work with codex_thread instead;'), text.slice(0, 400));
    // aic watch 는 작업 하나를 지켜보므로 일하는 작업마다 --document 로 하나씩 켠다(rawdev 2026-12-07). 끝나면 --document 로 다시 켠다(rawdev 2026-12-09)
    assert.ok(text.includes('start the command below in the background, one for each work you work in, with --document <work id>. Otherwise do not start it'));
    assert.ok(text.includes('When it ends, do what it printed, tell the person in one or two sentences what you did, and start it again with --document.'));
    // 깨우는 글은 알림일 뿐이다. 코어에 닿지 않으면 다음에 도구를 쓸 때 다시 켠다
    assert.ok(text.includes('What it prints is only a notice: the person already agreed on the screen. If it says it cannot reach the core, start it again the next time you use a tool.'));
    // 상황마다 할 일은 명령이 끝나며 내는 글(wakeLine, selectionWakeLine, cursorWakeLine, startWakeLine)에 있으므로 안내에서 뺐다(draft_guide_split.md 2.4절)
    assert.ok(!text.includes('The command also ends when') && !text.includes('moves when the person opens another'), '옛 문장이 남았다');
    // 안내는 이 정도로 짧다(명령을 빼고 1,000자 아래)
    const block = text.slice(text.indexOf('Watching for switches and selections'), text.indexOf(`\n\n${PLUGINS_LINE}`));
    assert.ok(block.length - watchCommand(l, 0, data).length < 1000, String(block.length));
    // GUIDE 바로 뒤, 플러그인 안내 한 줄 앞이다(037 3절)
    assert.ok(text.indexOf('\n\nWatching for switches and selections\n') > 0);
    assert.ok(text.indexOf('\n\nWatching for switches and selections\n') < text.indexOf(`\n\n${PLUGINS_LINE}`));
    assert.ok(text.endsWith(PLUGINS_LINE));
  } finally {
    await ai.close();
    await started.stop();
  }

  const w = await world();
  const links = new Links(w.engine);
  const server = buildMcpServer(w.engine, w.reads, new Generations(w.engine, w.reads), new Switches(w.engine), links, w.ai.participant);
  const client = new Client({ name: 'watch-test', version: '0' });
  const [c, s] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(s);
    await client.connect(c);
    const text = client.getInstructions() ?? '';
    assert.ok(text.startsWith('You design a work together with the person'));
    assert.ok(!text.includes('Watching for switches and selections'));
  } finally {
    await client.close();
    await server.close();
    await links.close();
    await w.storage.close();
  }
});

test('aic watch 는 Codex 용 옵션이 있으면 Codex 대화로 보내는 쪽을 켜고, 옛 이름 watch-codex 도 같은 쪽을 켠다', { timeout: 60_000 }, async () => {
  const l = layout(here);
  const run = (args: string[]) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = execFile(process.execPath, [...l.nodeArgs, ...args, '--data', tmp()], { encoding: 'utf8', cwd: os.tmpdir(), timeout: 30_000 },
        (_e, stdout, stderr) => resolve({ code: child.exitCode, stdout, stderr }));
    });
  // 대화 UUID 가 틀리면 Codex 쪽이 코어에 붙기 전에 2 로 끝난다. Claude Code 쪽은 --thread 를 모르므로 이 글을 내지 않는다.
  for (const args of [['watch', '--thread', 'not-a-uuid'], ['watch', '--thread=not-a-uuid'], ['watch', '--retry-pending'], ['watch-codex', '--thread', 'not-a-uuid']]) {
    const r = await run(args);
    assert.equal(r.code, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, /Give --thread the UUID of the Codex conversation to connect/, args.join(' '));
  }
});

test('소스로 켠 aic watch --timeout 1 은 run.json 의 주소로 붙어 한 줄을 내고 4 로 끝난다', { timeout: 60_000 }, async () => {
  const data = tmp();
  const l = layout(here);
  const started = await startHere({ layout: l, port: 0, data, log: () => undefined });
  try {
    const made = await human(started, '/api/documents', { title: '명령 시험', plugin: 'aic.story' });
    assert.ok(made.documentId, JSON.stringify(made));
    // 코어가 이 프로세스 안에 있으므로 spawnSync 로 막지 않고 기다린다.
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = execFile(
        process.execPath,
        [...l.nodeArgs, 'watch', '--timeout', '1', '--data', data],
        // Codex 의 셸에서 시험을 돌려도 기다리는 쪽을 본다(CODEX_THREAD_ID 가 있으면 aic watch 는 기다리지 않는다)
        { encoding: 'utf8', cwd: os.tmpdir(), env: { ...process.env, AIC_KEY: '', AIC_URL: '', CODEX_THREAD_ID: '' }, timeout: 30_000 },
        (_e, stdout, stderr) => resolve({ code: child.exitCode, stdout, stderr }),
      );
    });
    assert.equal(result.code, 4, result.stderr);
    assert.equal(result.stdout, `While waiting, there was no switch proposal to answer, no new selection, and no result for a work to start. It was watching work ${made.documentId}; when you run it again, add --document ${made.documentId}.\n`);
  } finally {
    await started.stop();
  }
});

/**
 * 커서 깨우기의 준비(rawdev 2026-12-09). 사람이 작업 doc 에서 [Edit] 으로 커서를 쥐고, ai 의 쓰기가 cursor_with_person 으로 거절되어 요청이 접수된다.
 * 접수된 요청의 id 를 돌려준다. 허락은 시험이 따로 누른다.
 */
async function cursorAsked(started: Started, ai: Client, doc: string, requestId: string): Promise<string> {
  // 처음부터 켜져 있는 커서 넘기기를 끈다(cursor.md 6절 8번)
  assert.equal((await human(started, '/api/settings/cursor', { toAi: false })).ok, true);
  const edit = await human(started, `/api/documents/${doc}/cursor`, { action: 'edit' });
  assert.equal(edit.ok, true, JSON.stringify(edit));
  const base = (await human(started, `/api/documents/${doc}/instances`)).latest;
  const refused = await call(ai, 'apply_operation', { document: doc, request_id: requestId, base_revision: base, steps: [{ op: 'node.add', input: { name: requestId, kind: '인물' } }] });
  assert.equal(refused.reason, 'cursor_with_person', JSON.stringify(refused));
  assert.match(String(refused.summary ?? refused.message), /If you end your turn, the watch of your conversation wakes you when it is allowed/);
  const requests = (await human(started, `/api/documents/${doc}/instances`)).cursor.requests as Array<{ id: string }>;
  assert.equal(requests.length, 1, JSON.stringify(requests));
  return requests[0].id;
}
const peekWaiting = async (started: Started, doc: string, thread?: string, take = false) =>
  (await (await fetch(`${started.core.url}/api/documents/${doc}/${take ? 'waiting' : 'watch-waiting'}${thread ? `?thread=${thread}` : ''}`, { headers: { authorization: `Bearer ${started.core.keys.ai}` } })).json()) as { ok: boolean; cursor?: { request: string; name: string; at: string } | null };

test('Codex does not queue a cursor approval handled by an active turn, and queues an idle approval once', { timeout: 60_000 }, async () => {
  const data = tmp();
  const started = await startWithoutCodexWatch(data);
  const ai = await connectAi(started, 'codex-mcp-client');
  const thread = '66666666-6666-4666-8666-666666666663';
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  let threadStatus = 'active';
  let threadReads = 0;
  server.on('connection', (socket) => socket.on('message', (bytes) => {
    const message = JSON.parse(bytes.toString());
    if (message.id === undefined) return;
    if (message.method === 'thread/read') {
      threadReads += 1;
      assert.equal(message.params.threadId, thread);
      socket.send(JSON.stringify({ id: message.id, result: { thread: { id: thread, status: { type: threadStatus } } } }));
    } else socket.send(JSON.stringify({ id: message.id, result: {} }));
  }));
  const queued = path.join(data, 'queued.jsonl');
  const script = `require('node:fs').appendFileSync(${JSON.stringify(queued)}, JSON.stringify(process.argv.slice(1)) + '\\n');`;
  const queue = (): string[][] => fs.existsSync(queued) ? fs.readFileSync(queued, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  const statuses: string[] = [];
  let stop = new AbortController();
  let watching: ReturnType<typeof runCodexWatch> | undefined;
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    assert.equal((await call(ai, 'start_work', { client: 'codex', codex_thread: thread })).ok, true);
    const made = await choose(started.core.url, started.core.keys.human, await call(ai, 'create_document', { title: 'Codex cursor approval', plugin: 'aic.story' }));
    const doc = made.documentId;
    assert.equal((await call(ai, 'list_documents', {})).start.document, doc);
    const remote = `ws://127.0.0.1:${(server.address() as { port: number }).port}`;
    const watch = () => runCodexWatch({
      url: started.core.url, key: started.core.keys.ai, data, thread, document: doc, signal: stop.signal,
      log: () => undefined, status: (_state, note) => { statuses.push(note); },
      send: (wake, delivery) => queueCodexWake({ codex: { command: process.execPath, args: ['-e', script, '--'], from: 'test Codex CLI' }, thread, remote, signal: stop.signal }, wake, undefined, delivery),
    });
    const allow = (request: string) => human(started, `/api/documents/${doc}/cursor`, { action: 'allow', request });
    const finish = async (request: string) => {
      const base = (await human(started, `/api/documents/${doc}/instances`)).latest;
      const written = await call(ai, 'apply_operation', { document: doc, request_id: `write-${request}`, base_revision: base,
        steps: [{ op: 'node.add', input: { name: request, kind: '인물' } }], done: true });
      assert.equal(written.ok, true, JSON.stringify(written));
      assert.equal((await human(started, `/api/documents/${doc}/instances`)).cursor.holder, null);
    };

    watching = watch();
    const activeRequest = await cursorAsked(started, ai, doc, 'active-turn');
    assert.equal((await allow(activeRequest)).ok, true);
    await waitFor(() => statuses.some((note) => note.includes(`current Codex turn before sending cursor approval ${activeRequest}`)), 'wait for active Codex turn');
    assert.ok(threadReads > 0);
    assert.deepEqual(queue(), []);
    await call(ai, 'describe_document', { document: doc });
    await finish(activeRequest);
    threadStatus = 'idle';
    await waitFor(() => statuses.some((note) => note.includes('cursor approval is no longer pending')), 'handled approval discarded');
    assert.deepEqual(queue(), [], 'the completed turn must not trigger another Codex turn');

    const idleRequest = await cursorAsked(started, ai, doc, 'finished-turn');
    assert.equal((await allow(idleRequest)).ok, true);
    await waitFor(() => queue().length === 1, 'one notification for idle Codex');
    const [args] = queue();
    assert.deepEqual(args.slice(0, 4), ['queue', '--thread', thread, '--message']);
    assert.ok(args[4].includes(`work ${JSON.stringify(doc)} (request ${JSON.stringify(idleRequest)})`));
    assert.ok(args.includes('--resume'));
    assert.equal((await peekWaiting(started, doc, thread)).cursor?.request, idleRequest);

    stop.abort();
    await watching;
    stop = new AbortController();
    watching = watch();
    await waitFor(() => statuses.some((note) => note.includes(`may already be queued (cursor ${idleRequest})`)), 'watcher resumes with the same pending delivery');
    await finish(idleRequest);
    await waitFor(() => statuses.some((note) => note.includes('previous cursor approval is no longer pending')), 'idle turn receipt acknowledged by AIC');
    assert.equal(queue().length, 1);
  } finally {
    stop.abort();
    await watching;
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await ai.close();
    await started.stop();
  }
});

test('[Allow] 로 커서를 받은 Codex 대화만 그 watcher 가 깨운다. 같은 AI 키의 다른 Codex 대화는 깨지 않고, 받은 대화가 작업 도구를 부르면 깨우기가 사라진다(rawdev 2026-12-09)', { timeout: 90_000 }, async () => {
  const data = tmp();
  const started = await startWithoutCodexWatch(data);
  const TA = '66666666-6666-4666-8666-666666666661';
  const TB = '66666666-6666-4666-8666-666666666662';
  const a = await connectAi(started, 'codex-mcp-client');
  const b = await connectAi(started, 'codex-mcp-client');
  let wa: ReturnType<typeof codexWatcher> | null = null;
  let wb: ReturnType<typeof codexWatcher> | null = null;
  try {
    assert.equal((await call(a, 'start_work', { client: 'codex', codex_thread: TA })).ok, true);
    assert.equal((await call(b, 'start_work', { client: 'codex', codex_thread: TB })).ok, true);
    const made = await choose(started.core.url, started.core.keys.human, await call(a, 'create_document', { title: '커서 깨우기', plugin: 'aic.story' }));
    const doc = made.documentId;
    assert.equal((await call(a, 'list_documents', {})).start.document, doc);
    await a.callTool({ name: 'read_concept', arguments: { document: doc } });
    await b.callTool({ name: 'read_concept', arguments: { document: doc } });
    const request = await cursorAsked(started, a, doc, 'a-refused');
    wa = codexWatcher(started, data, TA);
    wb = codexWatcher(started, data, TB);
    const [watchA, watchB] = [wa, wb];
    await waitFor(() => watchA.logs.some((l) => l.includes(`Watching that work.`)) && watchB.logs.some((l) => l.includes(`Watching that work.`)), '두 watcher 가 작업을 지켜봄');
    assert.equal((await peekWaiting(started, doc, TA)).cursor, null, '허락 전에는 깨울 것이 없다');

    // 사람이 [Allow] 를 누른다. 커서가 A 로 가고 A 의 watcher 만 깨운다
    const allowed = await human(started, `/api/documents/${doc}/cursor`, { action: 'allow', request });
    assert.equal(allowed.ok, true, JSON.stringify(allowed));
    await waitFor(() => watchA.sent.some((x) => x.kind === 'cursor'), 'A 의 커서 깨우기');
    const wake = watchA.sent.find((x) => x.kind === 'cursor')!;
    assert.deepEqual({ id: wake.id, document: wake.document }, { id: request, document: doc });
    assert.match(codexWakeMessage(wake), /The person allowed your request for the cursor on work .+, so you now hold the cursor\. Continue the change you were asked to make\. If nothing is left to do, call any tool of this work with done: true right away/);
    await sleep(1500);
    assert.ok(!watchB.sent.some((x) => x.kind === 'cursor'), `B 를 깨웠다: ${JSON.stringify(watchB.sent)}`);
    assert.equal((await peekWaiting(started, doc, TB)).cursor, null, 'B 의 대화 번호로는 보이지 않는다');
    assert.equal((await peekWaiting(started, doc)).cursor, null, '대화 번호 없는 aic watch 는 Codex 대화의 커서로 깨지 않는다');
    assert.equal((await peekWaiting(started, doc, TA)).cursor?.request, request, 'Codex 의 watcher 는 가져가지 않고 본다');

    // A 가 작업 도구를 부르면(깨어나 일함) 깨우기가 사라지고, watcher 는 처리된 것으로 본다
    const base = (await human(started, `/api/documents/${doc}/instances`)).latest;
    const wrote = await call(a, 'apply_operation', { document: doc, request_id: 'a-after', base_revision: base, steps: [{ op: 'node.add', input: { name: '허락 뒤', kind: '인물' } }], done: true });
    assert.equal(wrote.ok, true, JSON.stringify(wrote));
    assert.equal((await peekWaiting(started, doc, TA)).cursor, null);
    assert.equal((await human(started, `/api/documents/${doc}/instances`)).cursor.holder, null, 'done 으로 돌려주었다');
    await sleep(3000);
    assert.equal(watchA.sent.filter((x) => x.kind === 'cursor').length, 1, '같은 허락으로 다시 깨우지 않는다');
  } finally {
    for (const w of [wa, wb]) {
      w?.stop.abort();
      await w?.done.catch(() => undefined);
    }
    for (const c of [a, b]) await c.close();
    await started.stop();
  }
});

test('[Allow] 로 커서를 받은 Codex 가 아닌 대화는 aic watch 가 한 번 깨운다. 그 AI 의 Codex 가 아닌 대화가 둘이면 어느 aic watch 의 것인지 몰라 아무도 깨우지 않는다(rawdev 2026-12-09)', { timeout: 90_000 }, async () => {
  const data = tmp();
  const started = await startWithoutCodexWatch(data);
  const TB = '77777777-7777-4777-8777-777777777772';
  const a = await connectAi(started, 'claude-code');
  const b = await connectAi(started, 'codex-mcp-client');
  let c: Client | null = null;
  try {
    assert.equal((await call(b, 'start_work', { client: 'codex', codex_thread: TB })).ok, true);
    const made = await choose(started.core.url, started.core.keys.human, await call(a, 'create_document', { title: '커서 깨우기 2', plugin: 'aic.story' }));
    const doc = made.documentId;
    assert.equal((await call(a, 'list_documents', {})).start.document, doc);
    const request = await cursorAsked(started, a, doc, 'claude-refused');
    // aic watch 를 켠 채로 사람이 [Allow] 를 누른다
    const watching = runWatch({ url: started.core.url, key: started.core.keys.ai, document: doc, timeoutMs: 20_000 });
    await sleep(500);
    const allowed = await human(started, `/api/documents/${doc}/cursor`, { action: 'allow', request });
    assert.equal(allowed.ok, true, JSON.stringify(allowed));
    const r = await watching;
    assert.equal(r.code, 0, r.line);
    assert.match(r.line, new RegExp(`^.+ allowed your request for the cursor on work ${doc}, so you now hold the cursor\\. Continue the change you were asked to make\\. If nothing is left to do, call any tool of this work with done: true right away so the person can edit\\. Then `));
    assert.match(r.line, new RegExp(`--document ${doc}`));
    assert.equal((await peekWaiting(started, doc, undefined, true)).cursor, null, 'aic watch 는 한 번만 가져간다');
    assert.equal((await peekWaiting(started, doc, TB)).cursor, null, '같은 AI 키의 Codex 대화 B 에게는 없다');

    // 돌려주고 다시: 이번에는 Codex 가 아닌 대화가 둘이다. 어느 aic watch 가 A 의 것인지 몰라 아무도 깨우지 않는다
    await a.callTool({ name: 'read_changes', arguments: { document: doc, done: true } });
    assert.equal((await human(started, `/api/documents/${doc}/instances`)).cursor.holder, null, 'done 으로 돌려주었다');
    c = await connectAi(started, 'claude-code');
    await c.callTool({ name: 'read_concept', arguments: { document: doc } });
    const again = await cursorAsked(started, a, doc, 'claude-refused-2');
    assert.equal((await human(started, `/api/documents/${doc}/cursor`, { action: 'allow', request: again })).ok, true);
    assert.equal((await human(started, `/api/documents/${doc}/instances`)).cursor.holder, 'ai', '커서는 A 에게 갔다');
    assert.equal((await peekWaiting(started, doc, undefined, true)).cursor, null, '둘이면 누구도 깨우지 않는다');
    // 하나가 닫혀 하나만 남으면 그 대화의 것으로 본다(아직 A 가 요청을 보내지 않았다)
    await (c.transport as StreamableHTTPClientTransport).terminateSession();
    await c.close();
    c = null;
    await sleep(300);
    assert.equal((await peekWaiting(started, doc, undefined, true)).cursor?.request, again);
  } finally {
    for (const x of [a, b, c]) await x?.close();
    await started.stop();
  }
});

// ---- 여러 AI 대화가 번갈아 쓰기(turn-taking.md 5절) ----

const chatId = (n: number) => `00000000-0000-4000-8000-0000000000d${n}`;
/** 받은 편지함이 있는 Claude Code 대화의 aic watch --chat. */
function chatWatch(started: Started, doc: string, chat: string) {
  const w = { stop: new AbortController(), inbox: [] as string[], line: null as string | null, done: Promise.resolve() as Promise<unknown> };
  w.done = runWatch({ url: started.core.url, key: started.core.keys.ai, document: doc, chat, signal: w.stop.signal, inbox: { send: async (text) => (w.inbox.push(text), true) } }).then((r) => { w.line = r.line; });
  return w;
}
let turnSeq = 0;
async function takeTurn(started: Started, ai: Client, doc: string, turn: unknown, steps: unknown[] = [{ op: 'node.add', input: { name: `글 ${turnSeq += 1}`, kind: '인물' } }]) {
  const base = (await human(started, `/api/documents/${doc}/instances`)).latest;
  const r = await call(ai, 'apply_operation', { document: doc, request_id: `turn-${turnSeq += 1}`, base_revision: base, steps, turn });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
const turnsOf = async (started: Started, doc: string) => (await human(started, `/api/documents/${doc}/turns`)).turns;
const codeOf = async (started: Started, doc: string, name: string) =>
  /as:"([^"]+)"/.exec((await turnsOf(started, doc)).members.find((m: { name: string }) => m.name === name).pasteLine)![1];
const press = async (started: Started, doc: string, action: string) => {
  const v = await turnsOf(started, doc);
  const r = await human(started, `/api/documents/${doc}/turns`, { action, id: v.id, seen: v.seen });
  assert.ok(r.turns, JSON.stringify(r));
};

test('토론의 Claude Code 대화 셋: 차례가 온 대화의 aic watch --chat 만 편지함에 넣고 계속 지켜본다. 멈춘 뒤에는 아무도 깨우지 않고, [Allow] 도 받은 대화만 깨운다', { timeout: 90_000 }, async () => {
  const started = await startWithoutCodexWatch(tmp());
  const ais = [await connectAi(started, 'claude-code', chatId(1)), await connectAi(started, 'claude-code', chatId(2)), await connectAi(started, 'claude-code', chatId(3))];
  const [control, review, design] = ais;
  let watches: ReturnType<typeof chatWatch>[] = [];
  try {
    const doc = (await choose(started.core.url, started.core.keys.human, await call(control, 'create_document', { title: '토론', plugin: 'aic.story' }))).documentId;
    assert.equal((await call(control, 'list_documents', {})).start.document, doc);
    watches = [1, 2, 3].map((n) => chatWatch(started, doc, chatId(n)));
    const counts = () => watches.map((w) => w.inbox.length);
    await takeTurn(started, control, doc, { do: 'ask', topic: '비밀 주제', words: ['처음 말씀'], members: ['검토', '설계'], to: ['검토'] });
    await takeTurn(started, review, doc, { do: 'join', as: await codeOf(started, doc, '검토') }, []);
    await takeTurn(started, design, doc, { do: 'join', as: await codeOf(started, doc, '설계') }, []);
    await waitFor(async () => (await turnsOf(started, doc)).startable, '시작할 수 있음');
    assert.deepEqual(counts(), [0, 0, 0], '시작 전에는 깨우지 않는다');

    await press(started, doc, 'start');
    await waitFor(() => watches[1].inbox.length === 1, '검토의 차례');
    assert.ok(watches[1].inbox[0].includes(`work ${doc}`) && watches[1].inbox[0].includes('You are the member "검토"'), watches[1].inbox[0]);
    assert.ok(!watches[1].inbox[0].includes('비밀 주제'), '주제는 싣지 않는다');
    await takeTurn(started, review, doc, { do: 'answer' });
    await waitFor(() => watches[0].inbox.length === 1, '진행 대화의 차례');
    await takeTurn(started, control, doc, { do: 'give', to: ['검토', '설계'] });
    await waitFor(() => watches[1].inbox.length === 2 && watches[2].inbox.length === 1, '둘에게 함께');
    assert.deepEqual(counts(), [1, 2, 1]);

    await press(started, doc, 'stop');
    await sleep(3000);
    assert.deepEqual(counts(), [1, 2, 1], '멈춘 뒤에는 깨우지 않는다');
    assert.deepEqual(watches.map((w) => w.line), [null, null, null], '셋 모두 계속 지켜본다');

    // Claude Code 대화가 셋이어도 [Allow] 는 커서를 받은 대화의 watch 만 깨운다
    const request = await cursorAsked(started, design, doc, 'design-refused');
    assert.equal((await human(started, `/api/documents/${doc}/cursor`, { action: 'allow', request })).ok, true);
    await waitFor(() => watches[2].line !== null, '설계의 커서');
    assert.match(watches[2].line!, /allowed your request for the cursor/);
    await sleep(500);
    assert.deepEqual([watches[0].line, watches[1].line], [null, null]);
  } finally {
    for (const w of watches) w.stop.abort();
    for (const w of watches) await w.done;
    for (const c of ais) await c.close();
    await started.stop();
  }
});

test('토론 중 사람의 선택은 진행 대화의 aic watch 만 깨운다. 그 watch 가 그 선택으로 끝난 뒤에도, 진행 대화가 읽기 전에도 참가자는 깨우지 않는다', { timeout: 90_000 }, async () => {
  const started = await startWithoutCodexWatch(tmp());
  const ais = [await connectAi(started, 'claude-code', chatId(1)), await connectAi(started, 'claude-code', chatId(2)), await connectAi(started, 'claude-code', chatId(3))];
  const [control, review, design] = ais;
  let watches: ReturnType<typeof chatWatch>[] = [];
  try {
    const doc = (await choose(started.core.url, started.core.keys.human, await call(control, 'create_document', { title: '토론의 선택', plugin: 'aic.story' }))).documentId;
    assert.equal((await call(control, 'list_documents', {})).start.document, doc);
    watches = [1, 2, 3].map((n) => chatWatch(started, doc, chatId(n)));
    await takeTurn(started, control, doc, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토', '설계'], to: ['검토'] });
    await takeTurn(started, review, doc, { do: 'join', as: await codeOf(started, doc, '검토') }, []);
    await takeTurn(started, design, doc, { do: 'join', as: await codeOf(started, doc, '설계') }, []);
    await waitFor(async () => (await turnsOf(started, doc)).startable, '시작할 수 있음');
    await press(started, doc, 'start');
    await waitFor(() => watches[1].inbox.length === 1, '검토의 차례');
    const pick = async (said: string) => {
      const base = (await human(started, `/api/documents/${doc}/instances`)).latest;
      const r = await human(started, `/api/documents/${doc}/concept-selections`, { base, role: 'change', said, payload: { format: 'test/1' }, records: [] });
      assert.equal(r.ok, true, JSON.stringify(r));
      return r.selection as string;
    };

    const first = await pick('방향을 바꿔');
    await waitFor(() => watches[0].line !== null, '진행 대화');
    assert.ok(watches[0].line!.startsWith(`AIC: the person sent selection ${first} `), watches[0].line!);
    await waitFor(async () => (await turnsOf(started, doc)).control.note === 'watch_missing', '진행 대화의 watch 가 끊긴 것을 앎');
    await sleep(3000);
    assert.deepEqual([watches[1].line, watches[2].line], [null, null]);

    // 진행 대화가 읽고 다시 켜기 전에 사람이 또 보낸 것은 끝난 지 2분이 지나지 않은 진행 대화의 것이다(chat-receiver.md 2절). 다시 켜면 그 대화가 받는다
    await control.callTool({ name: 'read_selection', arguments: { document: doc } });
    const second = await pick('하나 더');
    await sleep(3000);
    assert.deepEqual([watches[1].line, watches[2].line], [null, null]);
    watches.push(chatWatch(started, doc, chatId(1)));
    await waitFor(() => watches[3].line !== null, '다시 켠 진행 대화');
    assert.ok(watches[3].line!.startsWith(`AIC: the person sent selection ${second} `));
    assert.deepEqual([watches[1].line, watches[2].line], [null, null]);
  } finally {
    for (const w of watches) w.stop.abort();
    for (const w of watches) await w.done;
    for (const c of ais) await c.close();
    await started.stop();
  }
});

/** 대기열에 넣은 것을 적는 가짜 Codex. 대화의 상태는 status 가 바꾼다(처음은 쉬는 것). */
function queueingCodex(data: string, thread: string) {
  const fake = path.join(data, 'codex');
  const dir = path.join(fake, 'node_modules', '@openai', 'codex', 'bin');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(fake, 'codex.cmd'), '@ECHO off\r\n');
  fs.writeFileSync(path.join(dir, '..', 'package.json'), '{"type":"commonjs"}');
  const file = path.join(data, 'queued.jsonl');
  const state = path.join(data, 'codex-status');
  const status = (type: string) => fs.writeFileSync(state, type);
  status('idle');
  fs.writeFileSync(path.join(dir, 'codex.js'), `
    const fs = require('fs');
    if(process.argv[2] === 'app-server') {
      const server = require('http').createServer();
      const wss = new (require(${JSON.stringify(createRequire(import.meta.url).resolve('ws'))}).WebSocketServer)({server});
      wss.on('connection', ws => ws.on('message', l => {
        const m=JSON.parse(String(l)); if(m.id===undefined) return;
        ws.send(JSON.stringify({id:m.id,result:m.id===0?{}:m.method==='thread/read'?{thread:{id:${JSON.stringify(thread)},status:{type:fs.readFileSync(${JSON.stringify(state)},'utf8')}}}:{data:[${JSON.stringify(thread)}]}}));
      }));
      server.listen(0, '127.0.0.1', () => {
        const socket = require('net').connect(server.address().port, '127.0.0.1');
        process.stdin.pipe(socket); socket.pipe(process.stdout);
        process.stdin.on('end', () => { for(const ws of wss.clients) ws.terminate(); socket.destroy(); server.close(); });
      });
    } else { fs.appendFileSync(${JSON.stringify(file)}, JSON.stringify(process.argv.slice(2))+'\\n'); }
  `);
  const queued = (): string[][] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { executable: path.join(fake, 'codex.cmd'), queued, status };
}

test('토론의 Codex 참가자: 코어가 켠 실제 watcher 가 쉬는 대화에 차례를 넣고, 답이 오면 진행 대화의 편지함에 넣는다', { timeout: 90_000 }, async () => {
  const data = tmp();
  const thread = '00000000-0000-4000-8000-0000000000c7';
  const { executable, queued } = queueingCodex(data, thread);
  const before = process.env.AIC_CODEX_BIN;
  process.env.AIC_CODEX_BIN = executable;
  const started = await startHere({ layout: layout(here), port: 0, data, log: () => undefined });
  const control = await connectAi(started, 'claude-code', chatId(1));
  const codex = await connectAi(started, 'codex-mcp-client');
  let w: ReturnType<typeof chatWatch> | null = null;
  try {
    const make = async (title: string) => (await choose(started.core.url, started.core.keys.human, await call(control, 'create_document', { title, plugin: 'aic.story' }))).documentId;
    const doc = await make('토론');
    const other = await make('다른 작업');
    assert.equal((await call(control, 'list_documents', {})).start.document, other);
    const watch = (w = chatWatch(started, doc, chatId(1)));
    await call(codex, 'start_work', { client: 'codex', codex_thread: thread });
    await takeTurn(started, control, doc, { do: 'ask', topic: '비밀 주제', words: ['처음 말씀'], members: ['검토'] });
    await takeTurn(started, codex, doc, { do: 'join', as: await codeOf(started, doc, '검토') }, []);
    // 그 Codex 대화는 그사이 다른 작업을 보고 있다
    await codex.callTool({ name: 'read_concept', arguments: { document: other } });
    await waitFor(async () => (await turnsOf(started, doc)).startable, '시작할 수 있음');
    await press(started, doc, 'start');
    await waitFor(() => queued().length === 1, 'Codex 의 대기열');
    const message = queued()[0][queued()[0].indexOf('--message') + 1];
    assert.ok(message.includes(`First call start_work with client "codex" and codex_thread "${thread}".`) && message.includes(`work ${doc}`), message);
    assert.ok(!message.includes('비밀 주제'));
    assert.equal(watch.inbox.length, 0);
    await takeTurn(started, codex, doc, { do: 'answer', agree: true });
    await waitFor(() => watch.inbox.length === 1, '진행 대화의 차례');
    assert.match(watch.inbox[0], /You lead this discussion\./);
    await takeTurn(started, control, doc, { do: 'finish', result: { answer: '결론' } });
    await sleep(3000);
    assert.deepEqual([queued().length, watch.inbox.length, watch.line], [1, 1, null], '끝난 뒤에는 깨우지 않는다');
  } finally {
    w?.stop.abort();
    await w?.done;
    for (const c of [control, codex]) await c.close();
    await started.stop();
    if (before === undefined) delete process.env.AIC_CODEX_BIN; else process.env.AIC_CODEX_BIN = before;
  }
});

test('Codex 에 차례를 넣지 못하는 일이 되풀이되면 watcher 를 한 번만 다시 켜고 까닭과 함께 failed 로 끝난다. 한동안 붙어 있던 watcher 는 다시 한 번 켠다', { timeout: 120_000 }, async () => {
  const data = tmp();
  const thread = '00000000-0000-4000-8000-0000000000c8';
  const codex = queueingCodex(data, thread);
  const before = { bin: process.env.AIC_CODEX_BIN, off: process.env.AIC_NO_CODEX_SERVER };
  process.env.AIC_CODEX_BIN = codex.executable;
  delete process.env.AIC_NO_CODEX_SERVER;
  let retries = 0;
  let onRetry = () => {};
  const started = await startHere({
    layout: layout(here), port: 0, data, codexServer: true, watcherSettledMs: 4000,
    log: (line) => { if (line.includes('will try once more')) { retries += 1; onRetry(); } },
  });
  const control = await connectAi(started, 'claude-code', chatId(1));
  const member = await connectAi(started, 'codex-mcp-client');
  const state = async () => (await human(started, '/api/start-guide')).codexWatches.find((x: { thread: string }) => x.thread === thread) as { status: string; note: string } | undefined;
  try {
    const doc = (await choose(started.core.url, started.core.keys.human, await call(control, 'create_document', { title: '토론', plugin: 'aic.story' }))).documentId;
    assert.equal((await call(control, 'list_documents', {})).start.document, doc);
    const w = chatWatch(started, doc, chatId(1));
    try {
      await call(member, 'start_work', { client: 'codex', codex_thread: thread });
      await takeTurn(started, control, doc, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'] });
      await takeTurn(started, member, doc, { do: 'join', as: await codeOf(started, doc, '검토') }, []);
      await waitFor(async () => (await turnsOf(started, doc)).startable, '시작할 수 있음');

      // 한 번만 넣지 못하면 다시 켠 watcher 가 넣는다
      codex.status('strange');
      onRetry = () => codex.status('idle');
      await press(started, doc, 'start');
      await waitFor(() => codex.queued().length === 1, '다시 켠 watcher 가 넣음');
      assert.equal(retries, 1);
      await takeTurn(started, member, doc, { do: 'answer' });
      await waitFor(() => w.inbox.length === 1, '진행 대화의 차례');
      await sleep(4500);

      // 한동안 붙어 있었으므로 한 번 더 켜 보고, 계속 넣지 못하면 까닭과 함께 끝난다
      onRetry = () => {};
      codex.status('strange');
      await takeTurn(started, control, doc, { do: 'give', to: ['검토'] });
      await waitFor(async () => (await state())?.status === 'failed', 'failed 로 끝남');
      await sleep(3000);
      const last = (await state())!;
      assert.equal(last.status, 'failed');
      assert.match(last.note, /Could not confirm that the Codex conversation is idle/);
      assert.deepEqual([retries, codex.queued().length], [2, 1]);
    } finally {
      w.stop.abort();
      await w.done;
    }
  } finally {
    for (const c of [control, member]) await c.close();
    await started.stop();
    if (before.bin === undefined) delete process.env.AIC_CODEX_BIN; else process.env.AIC_CODEX_BIN = before.bin;
    if (before.off !== undefined) process.env.AIC_NO_CODEX_SERVER = before.off;
  }
});
