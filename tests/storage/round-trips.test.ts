// 원격 PostgreSQL 에서 요청 하나가 기다리는 왕복 수의 위 한도(2026-11-30). 원격 DB 는 문장 하나가 왕복 하나(약 75ms)라서 요청의 시간을 문장
// 수가 정한다. 화면이 작업을 열 때 부르는 읽기와 AI 의 읽기 도구, 많이 쌓인 변경을 합치는 쓰기가 기다리는 왕복을 세어 한도를 넘지 않는지 본다.
// 기다린 왕복은 보낸 query 수에서 답을 기다리지 않은 COMMIT(쓰기가 없는 transaction)을 뺀 것이다(postgres.ts 의 roundTripsOf).
// 한도는 이 시험의 작업에서 잰 값이다. 문장을 더해 한도를 넘으면 그 문장이 캐시나 시작 묶음으로 갈 수 있는지 먼저 본다.
// 캐시 확인(AIC_CACHE_CHECK)을 켜면 캐시에서 답한 것마다 DB 에서도 읽으므로 이 시험은 그때 건너뛴다. AIC_TEST_DSN 이 있을 때만 이 시험만의
// schema 에서 돈다(새 aic_test_ schema 를 만들고 끝나면 지운다).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, Switches, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { roundTripsOf, type RoundTrips } from '../../packages/core/src/store/postgres.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { runner, story } from '../conformance/helpers.ts';
import { encodePng } from '../fixtures/image-encode.ts';
import { TEST_DSN, pgSchema, type TestSchema } from './pg-schema.ts';

process.env.AIC_NO_BROWSER = '1';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tree = runner.load(path.join(root, 'packages/plugin-tree'));

const skip = !TEST_DSN ? 'AIC_TEST_DSN 이 없다' : process.env.AIC_CACHE_CHECK === '1' ? '캐시 확인을 켜면 DB 에서도 읽으므로 왕복을 세지 않는다' : undefined;

describe('원격 PostgreSQL 의 요청마다 기다리는 왕복 수', { skip }, () => {
  let pg: TestSchema;
  let storage: Storage;
  let engine: Engine;
  let server: CoreServer;
  let trips: RoundTrips;
  let humanKey: string;
  let aiKey: string;
  let doc: string;
  let fileId: string;
  let n = 0;
  const rid = () => `rt-${(n += 1)}`;
  const ai = () => ({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } });

  const fetchApi = (p: string, body?: unknown, key = humanKey) =>
    fetch(`${server.url}${p}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const api = async (p: string, body?: unknown) => {
    const res = await fetchApi(p, body);
    const out = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.arrayBuffer();
    assert.equal(res.status, 200, p);
    assert.notEqual((out as { ok?: boolean }).ok, false, `${p}: ${JSON.stringify(out).slice(0, 300)}`);
    return out as Record<string, unknown>;
  };
  const latest = async () => (await api(`/api/documents/${doc}/waiting`)).latest as string;
  const aiOp = async (steps: unknown[]) => {
    const out = await engine.apply(ai(), { requestId: rid(), base: await latest(), steps } as never);
    assert.equal(out.ok, true, JSON.stringify(out));
  };

  // MCP 는 AI 키로 연 세션 하나로 부른다
  let session = '';
  const mcp = async (method: string, params: unknown, notify = false) => {
    const res = await fetch(`${server.url}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${aiKey}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(notify ? {} : { id: (n += 1) }) }),
    });
    session ||= res.headers.get('mcp-session-id') ?? '';
    const text = await res.text();
    if (notify) return null;
    const out = JSON.parse(text);
    assert.ok(!out.error && !out.result?.isError, text.slice(0, 300));
    return out;
  };
  const tool = (name: string, args: Record<string, unknown> = {}) => mcp('tools/call', { name, arguments: { document: doc, ...args } });

  /** 뒤에서 도는 일(쓰기 뒤의 파일 확인, 답을 기다리지 않은 COMMIT)이 끝나 query 수가 멈출 때까지 기다린다. */
  async function settle(): Promise<void> {
    for (let last = -1; last !== trips.queries; ) {
      last = trips.queries;
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  /** job 이 기다린 왕복 수. */
  async function waited(job: () => Promise<unknown>): Promise<number> {
    await settle();
    const q = trips.queries;
    const b = trips.background;
    await job();
    return trips.queries - q - (trips.background - b);
  }

  /** job 과 그 뒤에서 도는 일(쓰기 뒤의 파일 확인)까지 보낸 query 수. 답을 기다리지 않은 COMMIT 은 뺀다. 쓰기는 뒤의 일이 언제 끝나는지가 흔들리므로 이것으로 센다. */
  async function sent(job: () => Promise<unknown>): Promise<number> {
    await settle();
    const q = trips.queries;
    const b = trips.background;
    await job();
    await settle();
    return trips.queries - q - (trips.background - b);
  }

  before(async () => {
    pg = await pgSchema();
    storage = await openStorage(pg.dsn);
    trips = roundTripsOf(storage)!;
    assert.ok(trips, 'PostgreSQL 저장소는 왕복을 잰다');
    const auth = new Auth(storage);
    await auth.ensureDefaults();
    humanKey = await auth.issue(HUMAN_ID);
    aiKey = await auth.issue(AI_ID);
    const plugins = new Map([
      [story.manifest.id, story],
      [tree.manifest.id, tree],
    ]);
    engine = new Engine(storage, runner, plugins);
    server = await startCoreServer({ engine, auth, plugins, port: 0 });

    // 스토리 화면과 트리 화면이 있고, AI 의 변경과 사람의 메모가 있으며, AI 의 변경 하나가 아직 공통에 들지 않은 작업
    const made = await api('/api/documents', { title: '왕복 수', plugin: 'aic.story' });
    doc = made.documentId as string;
    for (let i = 0; i < 4; i += 1) await aiOp([{ op: 'row.add', input: { list: 'scene', lines: [`장면 ${i}`] } }]);
    const added = await engine.addInstance(ai(), { requestId: rid(), base: await latest(), package: 'aic.tree', title: '나무' });
    assert.ok(added.ok);
    const sw = new Switches(engine);
    const p = await sw.propose(ai(), { requestId: rid(), base: await latest(), to: 'p2' });
    assert.ok(p.ok, JSON.stringify(p));
    if (!p.switched) assert.ok((await sw.act({ documentId: doc, participant: HUMAN_ID }, { requestId: rid(), base: await latest(), proposal: p.proposal.id, action: 'agree' })).ok);
    await aiOp([{ op: 'node.add', input: { title: '뿌리' } }]);
    for (let i = 0; i < 3; i += 1) await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latest(), steps: [{ op: 'core.memo.add', input: { text: `메모 ${i}` } }] });
    await aiOp([{ op: 'node.add', input: { parent: 'n1', title: '가지' } }]);
    const up = await (
      await fetch(`${server.url}/api/documents/${doc}/files?name=a.png`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array(encodePng(40, 30)) })
    ).json();
    fileId = up.file.id;
    await mcp('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'round-trips', version: '1' } });
    await mcp('notifications/initialized', {}, true);
  });
  after(async () => {
    stopPngRenderer();
    await server?.close();
    await storage?.close();
    await pg?.drop();
  });

  // 화면이 작업을 열고 화면을 바꿀 때 부르는 읽기와 AI 의 읽기 도구. 왕복 하나는 접속 키 찾기이고, 하나는 작업의 시작 묶음(BEGIN, 잠금, 버전 표시,
  // 작은 읽기들)이다. 캐시가 맞으면 나머지는 거의 묻지 않는다
  const reads: Array<[string, number, () => Promise<unknown>]> = [
    ['GET instances', 2, () => api(`/api/documents/${doc}/instances`)],
    ['GET screen', 2, () => api(`/api/documents/${doc}/screen`)],
    ['GET screen?instance=p1', 2, () => api(`/api/documents/${doc}/screen?instance=p1`)],
    ['GET memos', 2, () => api(`/api/documents/${doc}/memos`)],
    ['GET history?at=h2', 2, () => api(`/api/documents/${doc}/history?at=h2`)],
    ['GET changes?since=h3', 4, () => api(`/api/documents/${doc}/changes?since=h3`)],
    ['GET concept', 4, () => api(`/api/documents/${doc}/concept`)],
    ['GET concept?instance=p1', 4, () => api(`/api/documents/${doc}/concept?instance=p1`)],
    ['GET undo-state', 2, () => api(`/api/documents/${doc}/undo-state?instance=p2`)],
    ['GET files', 3, () => api(`/api/documents/${doc}/files`)],
    // 줄과 작은 원본의 바이트는 같은 저장 작업에서 읽는다
    ['GET files/<파일>', 4, () => api(`/api/documents/${doc}/files/${fileId}`)],
    ['GET capabilities', 2, () => api(`/api/capabilities?document=${doc}&instance=p2`)],
    ['GET waiting', 2, () => api(`/api/documents/${doc}/waiting`)],
    ['GET activity', 2, () => api(`/api/documents/${doc}/activity`)],
    ['GET /api/documents', 2, () => api('/api/documents')],
    ['MCP read_changes', 4, () => tool('read_changes')],
    ['MCP read_concept', 4, () => tool('read_concept')],
    ['MCP read_concept instance=p1', 4, () => tool('read_concept', { instance: 'p1' })],
  ];

  test('캐시가 맞을 때 읽기마다 기다리는 왕복이 한도 안이다', { timeout: 300_000 }, async () => {
    // 처음 읽기는 캐시를 채운다
    for (const [, , job] of reads) await job();
    const over: string[] = [];
    const seen: string[] = [];
    for (const [name, limit, job] of reads) {
      const got = await waited(job);
      seen.push(`${name} ${got}`);
      if (got > limit) over.push(`${name}: ${got} (한도 ${limit})`);
    }
    assert.deepEqual(over, [], seen.join(', '));
  });

  test('화면의 열린 이벤트 연결은 접속 키 찾기 하나만 기다린다', { timeout: 60_000 }, async () => {
    const ctl = new AbortController();
    const got = await waited(async () => {
      const res = await fetch(`${server.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${humanKey}` }, signal: ctl.signal });
      await res.body!.getReader().read();
    });
    ctl.abort();
    assert.ok(got <= 1, String(got));
  });

  test('쌓인 AI 의 변경을 사람의 조작이 합칠 때 왕복이 변경 수를 따라 늘지 않는다', { timeout: 300_000 }, async () => {
    // AI 의 변경 n 개가 공통에 들지 않은 채 쌓인 뒤 사람이 메모 하나를 더하면 그 변경을 모두 합친다
    const merge = async (count: number) => {
      for (let i = 0; i < count; i += 1) await aiOp([{ op: 'node.add', input: { parent: 'n1', title: `잎 ${count}.${i}` } }]);
      const base = await latest();
      return sent(() => api(`/api/documents/${doc}/operations`, { requestId: rid(), base, steps: [{ op: 'core.memo.add', input: { text: `합치기 ${count}` } }] }));
    };
    const few = await merge(2);
    const many = await merge(24);
    // 줄마다 넣던 때는 변경 하나마다 문장이 넷 이상 더 들었다(변경, record, 참조, 합친 기록, 반영 기록)
    assert.ok(many <= few + 4, `변경 2개 ${few}, 24개 ${many}`);
    assert.ok(many <= 50, `변경 2개 ${few}, 24개 ${many}`);
  });
});
