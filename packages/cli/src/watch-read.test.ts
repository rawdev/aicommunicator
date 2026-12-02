// aic watch 가 깨울지 정하는 읽기(032 22절 7번). 새 코어는 /waiting 하나에 열린 옮기기 제안까지 실으므로 /instances 를 읽지 않고,
// 그 칸이 없는 옛 코어에서만 /instances 를 따로 읽는다. 원격 DB 에서는 읽기 한 번이 1초 남짓이라 읽기 수가 곧 깨우는 시간이다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { SwitchProposalView } from '@aic/protocol';
import { runWatch, wakeLine } from './watch.ts';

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

/** 작은 가짜 코어. 받은 요청의 경로를 적고, 알림 연결에 쓸 수 있게 열어 둔다. */
async function fakeCore(answer: (path: string) => unknown) {
  const hits: string[] = [];
  const streams: http.ServerResponse[] = [];
  const srv = http.createServer((req, res) => {
    const path = req.url ?? '';
    hits.push(path);
    if (path === '/api/documents/d1/events') {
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
  const core = await fakeCore((path) => (path === '/api/documents/d1/waiting' ? { ok: true, ...waiting, proposal: open } : undefined));
  try {
    const watching = runWatch({ url: core.url, key: 'k', document: 'd1', timeoutMs: 10_000 });
    // 처음 읽기에는 제안이 없어 기다린다
    for (let i = 0; i < 100 && !core.hits.includes('/api/documents/d1/waiting'); i += 1) await new Promise((r) => setTimeout(r, 20));
    open = proposal();
    core.notify('switch');
    const r = await watching;
    assert.deepEqual(r, { code: 0, line: wakeLine('d1', proposal(), { ...waiting, proposal: proposal() }) });
    assert.deepEqual(
      core.hits.filter((p) => p !== '/api/documents/d1/events'),
      ['/api/documents/d1/waiting', '/api/documents/d1/waiting'],
    );
  } finally {
    await core.close();
  }
});

test('옛 코어: /waiting 에 제안 칸이 없으면 /instances 를 따로 읽어 깨운다', { timeout: 20_000 }, async () => {
  const core = await fakeCore((path) => {
    if (path === '/api/documents/d1/waiting') return { ok: true, ...waiting };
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
  const core = await fakeCore((path) => (path === '/api/documents/d1/waiting' || path === '/api/documents/d1/instances' ? refused : undefined));
  try {
    const r = await runWatch({ url: core.url, key: 'k', document: 'd1', timeoutMs: 10_000 });
    assert.deepEqual(r, { code: 2, line: 'Could not read work d1: 작업 d1 을 찾을 수 없다' });
  } finally {
    await core.close();
  }
});
