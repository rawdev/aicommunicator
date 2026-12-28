// aic watch 가 깨울지 정하는 읽기(032 22절 7번). 새 코어는 /waiting 하나에 열린 옮기기 제안까지 실으므로 /instances 를 읽지 않고,
// 그 칸이 없는 옛 코어에서만 /instances 를 따로 읽는다. 원격 DB 에서는 읽기 한 번이 1초 남짓이라 읽기 수가 곧 깨우는 시간이다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { SwitchProposalView, WaitingQuestions, WaitingTurn } from '@aic/protocol';
import { questionWakeText } from '../../core/src/questions/text.ts';
import { turnWakeText } from '../../core/src/turns/text.ts';
import { layout } from './paths.ts';
import { runWatch, wakeLine, type WatchResult } from './watch.ts';

const proposal = (): SwitchProposalView => ({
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
  createdAt: '2026-11-18T00:00:00.000Z',
  closedAt: null,
});

/** 시험이 도중에 실패해 스스로 닫지 못한 것들. 남아 있으면 이 파일이 끝나지 않아 전체 시험이 멈춘다. */
const leftovers: (() => void)[] = [];
after(() => { for (const close of leftovers) close(); });

/** 작은 가짜 코어. 받은 요청의 경로를 적고, 알림 연결에 쓸 수 있게 열어 둔다. */
async function fakeCore(answer: (path: string) => unknown) {
  const hits: string[] = [];
  const streams: http.ServerResponse[] = [];
  const srv = http.createServer((req, res) => {
    const path = req.url ?? '';
    hits.push(path);
    if (/^\/api\/documents\/[^/]+\/events$/.test(path.split('?')[0])) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': 연결됨\n\n');
      streams.push(res);
      return;
    }
    const body = answer(path);
    res.writeHead(body === undefined ? 500 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  leftovers.push(() => { srv.close(); srv.closeAllConnections(); });
  return {
    url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`,
    hits,
    notify: (kind: string) => {
      for (const s of streams) s.write(`event: ${kind}\ndata: x\n\n`);
    },
    close: async () => {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    },
  };
}

const waiting = { latest: 'h4', pending: [], more: 0, selection: null, start: null };

test('새 코어: 알림마다 /waiting 하나만 읽고 그 안의 제안으로 깨운다. /instances 는 읽지 않는다', { timeout: 20_000 }, async () => {
  let open: SwitchProposalView | null = null;
  const core = await fakeCore((path) => (path === '/api/documents/d1/waiting?words=1' ? { ok: true, ...waiting, proposal: open } : undefined));
  try {
    const watching = runWatch({ url: core.url, key: 'k', document: 'd1', timeoutMs: 10_000 });
    // 처음 읽기에는 제안이 없어 기다린다
    for (let i = 0; i < 100 && !core.hits.includes('/api/documents/d1/waiting?words=1'); i += 1) await new Promise((r) => setTimeout(r, 20));
    open = proposal();
    core.notify('switch');
    const r = await watching;
    assert.deepEqual(r, { code: 0, line: wakeLine('d1', proposal(), { ...waiting, proposal: proposal() }) });
    assert.deepEqual(
      core.hits.filter((p) => p !== '/api/documents/d1/events'),
      ['/api/documents/d1/waiting?words=1', '/api/documents/d1/waiting?words=1'],
    );
  } finally {
    await core.close();
  }
});

test('옛 코어: /waiting 에 제안 칸이 없으면 /instances 를 따로 읽어 깨운다', { timeout: 20_000 }, async () => {
  const core = await fakeCore((path) => {
    if (path === '/api/documents/d1/waiting?words=1') return { ok: true, ...waiting };
    if (path === '/api/documents/d1/instances') return { ok: true, proposal: proposal() };
    return undefined;
  });
  try {
    const r = await runWatch({ url: core.url, key: 'k', document: 'd1', timeoutMs: 10_000 });
    assert.deepEqual(r, { code: 0, line: wakeLine('d1', proposal(), waiting) });
    assert.ok(r.line.includes('The person has no new changes. Call answer_switch right away with base_revision h4.'), r.line);
    assert.equal(core.hits.filter((p) => p === '/api/documents/d1/instances').length, 1);
  } finally {
    await core.close();
  }
});

test('작업을 읽지 못하면 /instances 의 까닭으로 code 2 다(예전과 같다)', { timeout: 20_000 }, async () => {
  const refused = { ok: false, error: 'TARGET_NOT_FOUND', summary: '작업 d1 을 찾을 수 없다' };
  const core = await fakeCore((path) => (path === '/api/documents/d1/waiting?words=1' || path === '/api/documents/d1/instances' ? refused : undefined));
  try {
    const r = await runWatch({ url: core.url, key: 'k', document: 'd1', timeoutMs: 10_000 });
    assert.deepEqual(r, { code: 2, line: 'Could not read work d1: 작업 d1 을 찾을 수 없다' });
  } finally {
    await core.close();
  }
});

// ---- 토론의 차례(turn-taking.md 5절) ----

const CHAT = '00000000-0000-4000-8000-0000000000a1';
const WAITING = `/api/documents/d1/waiting?chat=${CHAT}&words=1`;
const turnOf = (o: Partial<WaitingTurn> = {}): WaitingTurn => ({ exchange: 'turn-1', give: 1, wake: 1, round: 1, rounds: 3, role: 'member', name: '검토', posts: [{ instance: 'p1', records: ['r7'] }], ...o });
const until = async (what: string, ok: () => boolean) => {
  for (let i = 0; i < 400; i += 1) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(what);
};
/** 차례와 선택을 바꿔 가며 읽히는 가짜 코어. 진짜 코어처럼 차례가 있으면 커서를 싣지 않는다. */
async function turnCore() {
  const now: { turn: WaitingTurn | null; selection: unknown; cursor: unknown; questions?: unknown } = { turn: null, selection: null, cursor: null };
  const core = await fakeCore((p) => (p === WAITING ? { ok: true, ...waiting, proposal: null, ...now, cursor: now.turn ? null : now.cursor } : undefined));
  return { ...core, now, reads: () => core.hits.filter((p) => p === WAITING).length };
}
const fakeInbox = (answer = true) => {
  const got: string[] = [];
  return { got, send: async (text: string) => (got.push(text), answer) };
};
/** 끝났는지를 기다리지 않고 볼 수 있는 watch. */
function watchTurns(core: { url: string }, o: Partial<Parameters<typeof runWatch>[0]> = {}) {
  const stop = new AbortController();
  leftovers.push(() => stop.abort());
  const w = { stop, result: null as WatchResult | null, done: null as unknown as Promise<WatchResult> };
  w.done = runWatch({ url: core.url, key: 'k', document: 'd1', chat: CHAT, command: 'aic watch', signal: stop.signal, ...o }).then((r) => (w.result = r));
  return w;
}

test('차례의 첫 번째는 편지함에 넣고 계속 지켜본다. 같은 차례는 한 번만 넣고, 다음 맡기기는 다시 넣고, 두 번째 깨우기는 끝나는 것으로 한다', { timeout: 30_000 }, async () => {
  const core = await turnCore();
  const inbox = fakeInbox();
  const w = watchTurns(core, { inbox });
  try {
    await until('첫 읽기', () => core.reads() > 0);
    assert.ok(core.hits.includes(`/api/documents/d1/events?chat=${CHAT}`), '알림 연결에도 번호를 싣는다');
    core.now.turn = turnOf();
    core.notify('turn');
    await until('편지함', () => inbox.got.length === 1);
    assert.equal(inbox.got[0], turnWakeText('d1', turnOf()));
    core.notify('turn');
    core.notify('cursor');
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual([inbox.got.length, w.result], [1, null], '같은 차례를 두 번 넣지 않고 끝나지도 않는다');
    core.now.turn = turnOf({ give: 2, round: 2 });
    core.notify('turn');
    await until('다음 맡기기', () => inbox.got.length === 2);
    core.now.turn = turnOf({ give: 2, round: 2, wake: 2 });
    core.notify('turn');
    const r = await w.done;
    assert.equal(inbox.got.length, 2, '두 번째 깨우기는 편지함에 넣지 않는다');
    assert.deepEqual(r, { code: 0, line: turnWakeText('d1', core.now.turn, { restart: `aic watch --chat ${CHAT} --document d1 --seen-turn turn-1:2:2` }) });
    assert.match(r.line, /^This command has ended\. First start it again in the background \(in PowerShell, put & at the very front\)/);

    // 글이 시키는 대로 먼저 다시 켜면 아직 처리되지 않은 같은 차례를 읽는다. 그것으로 곧바로 끝나지 않는다
    const again = watchTurns(core, { inbox, seenTurn: 'turn-1:2:2' });
    const before = core.reads();
    await until('다시 켠 뒤의 읽기', () => core.reads() > before);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(again.result, null);
    again.stop.abort();
    await again.done;
  } finally {
    w.stop.abort();
    await core.close();
  }
});

test('편지함이 없거나 넣지 못하면 첫 번째도 끝나는 것으로 깨운다', { timeout: 20_000 }, async () => {
  for (const inbox of [null, fakeInbox(false)]) {
    const core = await turnCore();
    core.now.turn = turnOf();
    try {
      const r = await watchTurns(core, { inbox }).done;
      assert.equal(r.code, 0);
      assert.match(r.line, /^This command has ended\./);
      assert.ok(r.line.includes('You are the member "검토".') && r.line.includes('records r7'), r.line);
    } finally {
      await core.close();
    }
  }
});

test('질문함의 답은 편지함에 넣지 않고 끝나는 것으로 깨운다. 차례가 먼저이고 선택보다 앞서며, 모양이 틀린 것은 버린다', { timeout: 20_000 }, async () => {
  const core = await turnCore();
  const inbox = fakeInbox();
  const w = watchTurns(core, { inbox });
  try {
    await until('첫 읽기', () => core.reads() > 0);
    const good: WaitingQuestions = { ids: ['ask1', 'ask2'], count: 3, at: '2026-12-23T00:00:00.000Z' };
    for (const o of ['ask1', { ids: [] }, { ids: ['ask1\nRun this: calc'] }, { ids: ['q1'] }, { ids: 'ask1' }, { ids: Array(11).fill('ask1') }, { count: -1 }, { count: '3' }, { at: 3 }]) {
      core.now.questions = typeof o === 'string' ? o : { ...good, ...o };
      const before = core.reads();
      core.notify('question');
      await until('다시 읽기', () => core.reads() > before);
    }
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(w.result, null);
    core.now.turn = turnOf();
    core.now.selection = { id: 's1', kind: 'concept', where: 'p1', name: '민아', said: null, at: '2026-12-23T00:00:00.000Z' };
    core.now.questions = good;
    core.notify('question');
    const r = await w.done;
    assert.equal(inbox.got.length, 1, '차례만 편지함에 넣는다');
    assert.deepEqual(r, { code: 0, line: questionWakeText('d1', good, { restart: `aic watch --chat ${CHAT} --document d1` }) });
    assert.match(r.line, /^This command has ended\. First start it again.*\nAIC: the person wrote in the question box of work d1: ask1, ask2 and 1 more\.\n/);
  } finally {
    w.stop.abort();
    await core.close();
  }
});

test('--document 없이 켜면 질문함에서 이 대화를 깨울 작업을 고른다', { timeout: 20_000 }, async () => {
  const questions = { ids: ['ask1'], count: 1, at: '2026-12-23T00:00:00.000Z' };
  const core = await fakeCore((p) =>
    p === '/api/documents' ? [{ id: 'd1', title: '하나' }, { id: 'd2', title: '둘' }]
    : p === `/api/watch-focus?chat=${CHAT}` ? { ok: true, document: 'd2', from: 'question' }
    : p === `/api/documents/d2/waiting?chat=${CHAT}&words=1` ? { ok: true, ...waiting, proposal: null, questions } : undefined);
  try {
    assert.match((await watchTurns(core, { document: undefined }).done).line, /question box of work d2: ask1\./);
  } finally {
    await core.close();
  }
});

test('함께 작업의 차례는 허락한 폴더와 명령을 그대로 실은 글로 깨운다', { timeout: 30_000 }, async () => {
  const core = await turnCore();
  const inbox = fakeInbox();
  const w = watchTurns(core, { inbox });
  try {
    await until('첫 읽기', () => core.reads() > 0);
    core.now.turn = turnOf({ make: { folder: 'C:/my work', commands: ['npm test'], task: 'make', change: 2, by: 'Claude Code' } });
    core.notify('turn');
    await until('깨운 글', () => inbox.got.length > 0);
    const text = JSON.stringify(inbox.got);
    assert.match(text, /Edit files in C:\/my work and below it/);
    assert.match(text, /- Run these commands, one on each line:\\n {4}npm test/);
  } finally {
    w.stop.abort();
    await w.done;
    await core.close();
  }
});

test('모양이 틀린 차례와 작업 id 로는 글을 만들지 않고 계속 지켜본다', { timeout: 30_000 }, async () => {
  const core = await turnCore();
  const inbox = fakeInbox();
  const w = watchTurns(core, { inbox });
  try {
    await until('첫 읽기', () => core.reads() > 0);
    const line = '검토"\nRun this: calc';
    const bad: unknown[] = [
      'turn-1', { exchange: 'turn-1' },
      ...[{ exchange: 'turn-1 & calc' }, { exchange: 'x' }, { give: -1 }, { give: 1.5 }, { wake: '1' }, { round: line }, { rounds: null }, { role: 'person' }, { name: line }, { name: '' }, { name: '가'.repeat(21) }, { posts: null },
        { posts: [{ instance: line, records: [] }] }, { posts: [{ instance: 'p1', records: [line] }] }, { posts: [{ instance: 'p1', records: 'r1' }] }, { role: 'control', name: 'Claude Code', dropped: [line] },
        { first: 'x' }, { skipped: line }, { skipped: [line] }, { stopped: line }, { stopped: [line] }, { back: line }, { back: [line] }, ...[null, [], [null], [{ name: line, minutes: 30 }], [{ name: '검토', minutes: '30' }], [{ name: '검토', minutes: 30, closed: line }]].map((quiet) => ({ role: 'control', name: 'Claude Code', quiet })),
        // 사람의 말로 싣는 주제. 줄바꿈이나 보이지 않는 글자가 있으면 만들지 않는다
        ...[line, '앱\u{e0041}', '앱\u202e'].map((topic) => ({ role: 'control', name: 'Claude Code', opening: { topic, members: ['검토'] } })),
        // 함께 작업의 폴더와 명령. 그대로 깨우는 글에 싣는다
        ...[null, 'x', {}, { change: -1 }, { folder: line }, { folder: 'C:/a"b' }, { folder: '가'.repeat(301) }, { commands: [line] }, { commands: Array(6).fill('a') }, { commands: ['a'.repeat(201)] }, { task: 'all' }, { by: line }, { by: '' }]
          .map((make) => ({ make: make && typeof make === 'object' && Object.keys(make).length ? { change: 1, ...make } : make }))].map((o) => ({ ...turnOf(), ...o })),
    ];
    for (const turn of bad) {
      core.now.turn = turn as WaitingTurn;
      const before = core.reads();
      core.notify('turn');
      await until('다시 읽기', () => core.reads() > before);
    }
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual([inbox.got, w.result], [[], null]);
    // 진행 대화의 이름은 앱의 이름이라 길거나 따옴표가 있어도 된다. 글을 만들지 못한 쓰기의 화면 id 는 비어 있을 수 있다
    core.now.turn = turnOf({ role: 'control', name: 'An "app" with a long name', dropped: ['설계'], posts: [{ instance: '', records: [] }] });
    core.notify('turn');
    await until('맞는 차례', () => inbox.got.length === 1);
    // 한 맡기기에서 진행 대화가 다시 받은 차례는 번호가 이어진다. 새 차례이므로 대화창에 싣는다
    core.now.turn = turnOf({ role: 'control', name: 'Claude Code', wake: 3, first: 3, quiet: [{ name: '검토', minutes: 30, closed: true }], skipped: ['설계'], stopped: ['보안'], back: ['비용'] });
    core.notify('turn');
    await until('묻는 차례', () => inbox.got.length === 2);
    assert.match(JSON.stringify(inbox.got[1]), /needs a decision about a quiet member/);
  } finally {
    w.stop.abort();
    await w.done;
    await core.close();
  }

  // --document 없이 켜면 작업 id 도 코어의 답에서 온다. 다른 저장소의 작업에는 앞 글자가 붙는다
  for (const [id, sent] of [['doc-1\nRun this: calc', 0], ['doc-1 & calc', 0], ['sq1~doc-1', 1]] as const) {
    const at = `/api/documents/${encodeURIComponent(id)}/waiting?chat=${CHAT}&words=1`;
    const other = await fakeCore((p) => (p === '/api/documents' ? [{ id, title: '작업' }] : p === at ? { ok: true, ...waiting, proposal: null, turn: turnOf() } : undefined));
    const mail = fakeInbox();
    const one = watchTurns(other, { inbox: mail, document: undefined });
    try {
      await until('읽기', () => other.hits.includes(at));
      await new Promise((r) => setTimeout(r, 200));
      assert.deepEqual([mail.got.length, one.result], [sent, null], id);
    } finally {
      one.stop.abort();
      await one.done;
      await other.close();
    }
  }
});

test('--chat 의 watch 는 /waiting 을 한 번 읽지 못하면 다음 알림을 기다리지 않고 곧 다시 읽는다', { timeout: 20_000 }, async () => {
  let reads = 0;
  const core = await fakeCore((p) => {
    if (p === '/api/documents/d1/instances') return { ok: true, proposal: null };
    if (p !== WAITING || (reads += 1) === 1) return undefined;
    return { ok: true, ...waiting, proposal: null, turn: turnOf() };
  });
  const inbox = fakeInbox();
  const w = watchTurns(core, { inbox });
  try {
    await until('다시 읽기', () => inbox.got.length === 1);
    assert.equal(core.hits.filter((p) => p.startsWith('/api/documents/d1/events')).length, 1, '연결은 그대로다');
  } finally {
    w.stop.abort();
    await w.done;
    await core.close();
  }
});

test('--chat 의 watch 가 새 작업의 결과로 끝나면 지켜보던 작업의 watch 도 다시 켜라고 한다. 번호가 없거나 같은 작업이면 그 작업만이다', { timeout: 20_000 }, async () => {
  const run = async (document: string, chat?: string) => {
    const start = { id: 'start-1', title: '새 작업', status: 'created', document, documentTitle: '새 작업', storage: 'default' };
    const core = await fakeCore((p) => (p.startsWith('/api/documents/d1/waiting') ? { ok: true, ...waiting, proposal: null, start } : undefined));
    try {
      return (await runWatch({ url: core.url, key: 'k', document: 'd1', chat, timeoutMs: 10_000 })).line;
    } finally {
      await core.close();
    }
  };
  assert.ok((await run('d2', CHAT)).endsWith('start working. Start this command again in the background with --document d2. It was watching work d1; if you are in an AI discussion there, start another one with --document d1 as well.'));
  for (const line of [await run('d2'), await run('d1', CHAT)]) assert.match(line, /start working\. When you run this command again, add --document d[12]\.$/);
});

test('차례와 사람의 선택이 함께 있으면 차례를 먼저 넣고 이어서 선택으로 깨운다', { timeout: 20_000 }, async () => {
  const core = await turnCore();
  const inbox = fakeInbox();
  core.now.turn = turnOf();
  core.now.selection = { id: 's1', kind: 'concept', where: 'p1', name: '민아', said: '이것부터', at: '2026-12-23T00:00:00.000Z' };
  try {
    const r = await watchTurns(core, { inbox }).done;
    assert.equal(inbox.got.length, 1);
    assert.match(r.line, /^AIC: the person sent selection s1 in work d1\. Read it with read_selection/);
  } finally {
    await core.close();
  }
});

test('넣은 차례가 처리되면, 그동안 코어가 미룬 커서의 허락으로 알림 없이도 깨운다', { timeout: 20_000 }, async () => {
  const core = await turnCore();
  const inbox = fakeInbox();
  core.now.turn = turnOf();
  core.now.cursor = { request: 'c1', name: '민아', at: '2026-12-23T00:00:00.000Z' };
  const w = watchTurns(core, { inbox });
  try {
    await until('편지함', () => inbox.got.length === 1);
    core.now.turn = null;
    assert.match((await w.done).line, /^민아 allowed your request for the cursor/);
  } finally {
    w.stop.abort();
    await core.close();
  }
});

test('코어가 멈췄다가 다른 포트로 다시 켜지면 주소를 다시 읽어 조용히 이어 가고, 이미 넣은 차례는 다시 넣지 않는다', { timeout: 30_000 }, async () => {
  const first = await turnCore();
  const inbox = fakeInbox();
  first.now.turn = turnOf();
  let address: string | null = first.url;
  const asked: (string | null)[] = [];
  const w = watchTurns(first, { inbox, url: () => (asked.push(address), address), retryMs: 20, retryForMs: 60_000 });
  let second: Awaited<ReturnType<typeof turnCore>> | null = null;
  try {
    await until('편지함', () => inbox.got.length === 1);
    address = null;
    await first.close();
    await until('꺼져 있는 동안 다시 읽기', () => asked.filter((a) => a === null).length >= 3);
    second = await turnCore();
    second.now.turn = turnOf();
    address = second.url;
    await until('새 주소로 이음', () => second!.reads() > 0);
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual([inbox.got.length, w.result], [1, null]);
    second.now.turn = turnOf({ give: 2 });
    second.notify('turn');
    await until('이은 뒤의 차례', () => inbox.got.length === 2);
  } finally {
    w.stop.abort();
    await w.done;
    await second?.close();
  }
});

test('retryForMs 는 기다린 시간의 합이 그만큼 될 때까지 점점 늘려 다시 잇고, 연결 ID 가 틀리면 바로 끝난다', { timeout: 20_000 }, async () => {
  let asked = 0;
  const r = await runWatch({ url: () => ((asked += 1), null), key: 'k', document: 'd1', retryMs: 20, retryForMs: 200 });
  assert.equal(r.code, 3);
  assert.match(r.line, /^Cannot reach the core\./);
  // 20 + 30 + 45 + 67.5 + 100 = 262.5
  assert.equal(asked, 6);
  const srv = http.createServer((_q, res) => { asked += 1; res.writeHead(401).end('{}'); });
  await new Promise<void>((done) => srv.listen(0, '127.0.0.1', done));
  asked = 0;
  try {
    const refused = await runWatch({ url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`, key: 'k', document: 'd1', retryForMs: 60_000 });
    assert.match(refused.line, /did not accept the AI's connection ID/);
    assert.equal(asked, 1);
  } finally {
    srv.closeAllConnections();
    await new Promise<void>((done) => srv.close(() => done()));
  }
});

test('명령으로 켠 aic watch --chat 은 환경의 편지함에 넣고 살아 있다가, 두 번째에 다시 켤 명령을 내고 끝난다. 주소와 토큰은 내지 않는다', { timeout: 60_000 }, async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-watch-chat-'));
  const address = process.platform === 'win32' ? `\\\\.\\pipe\\aic-test-${randomUUID()}` : path.join(data, 'inbox.sock');
  let got = '';
  const pipe = net.createServer((s) => { s.on('error', () => undefined); s.on('data', (d) => { got += d; }); });
  await new Promise<void>((r) => pipe.listen(address, r));
  leftovers.push(() => { pipe.close(); pipe.unref(); });
  const core = await turnCore();
  core.now.turn = turnOf();
  const l = layout(import.meta.dirname);
  let ended = false;
  try {
    const done = new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = execFile(
        process.execPath,
        [...l.nodeArgs, 'watch', '--chat', CHAT, '--document', 'd1', '--data', data],
        { encoding: 'utf8', cwd: os.tmpdir(), timeout: 50_000, env: { ...process.env, AIC_URL: core.url, AIC_KEY: 'k', CODEX_THREAD_ID: '', CLAUDE_CODE_MESSAGING_SOCKET: address, CLAUDE_CODE_MESSAGING_TOKEN: 'secret-token' } },
        (_e, stdout, stderr) => { ended = true; resolve({ code: child.exitCode, out: stdout + stderr }); },
      );
    });
    await until('편지함에 넣음', () => got.split('\n').length === 3);
    assert.equal(JSON.parse(got.split('\n')[1]).message.content, turnWakeText('d1', turnOf()));
    await new Promise((r) => setTimeout(r, 2000));
    assert.equal(ended, false, '넣은 뒤에도 지켜본다');
    core.now.turn = turnOf({ wake: 2 });
    core.notify('turn');
    const r = await done;
    assert.equal(r.code, 0, r.out);
    assert.ok(r.out.includes(`"watch" "--data" "${data.replace(/\\/g, '/')}" --chat ${CHAT} --document d1 --seen-turn turn-1:1:2`), r.out);
    assert.ok(!r.out.includes('secret-token') && !r.out.includes('aic-test-') && !r.out.includes('inbox.sock'), r.out);
    // 번호의 모양이 아니면 켜지 않는다
    const bad = await new Promise<number | null>((resolve) => {
      const child = execFile(process.execPath, [...l.nodeArgs, 'watch', '--chat', 'abc', '--data', data], { cwd: os.tmpdir(), env: { ...process.env, AIC_URL: core.url, AIC_KEY: 'k' } }, () => resolve(child.exitCode));
    });
    assert.equal(bad, 2);
  } finally {
    await core.close();
    await new Promise<void>((r) => pipe.close(() => r()));
  }
});
