// 호스트 API 의 E 단계(032 10.3절, 21절): 외부 연결 기본 화면의 읽기(GET link/:instance), 사람의 보고 처리(POST reports/settle),
// 메모의 그림(GET blobs/:digest). 코어의 link 모듈은 메모리 안 연결로 시험용 서버에 붙고, 화면 쪽은 실제 HTTP 로 부른다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { LinkSendOk, ReportsRead, SettleReportsOk } from '@aic/protocol';
import { AI_ID, Auth, Engine, fixedConnections, Generations, HUMAN_ID, Links, openStorage, Reads, Switches, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { ok, runner, story } from '../conformance/helpers.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';

let storage: Storage;
let server: CoreServer;
let engine: Engine;
let links: Links;
let aiKey: string;
let humanKey: string;
let n = 0;
const rid = () => `e2e-ls-${(n += 1)}`;
const tool = new LinkTestServer({ support: { update: true, observe: true, conditionalUpdate: true } });

/** 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 3)]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  engine = new Engine(storage, runner, plugins);
  engine.connections = fixedConnections({ 'md-folder': { transport: 'http', url: 'http://md-folder.test/mcp', title: 'md 폴더' } });
  links = new Links(engine, { transports: () => tool.connect() });
  server = await startCoreServer({ engine, auth, plugins, port: 0, links });
});

after(async () => {
  await server.close();
  await links.close();
  await storage.close();
});

const call = (path: string, key: string | null = humanKey, body?: unknown) =>
  fetch(`${server.url}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const api = async (path: string, key: string | null = humanKey, body?: unknown) => (await call(path, key, body)).json();

/**
 * 스토리 p1 에 장면 둘과 결과물 하나를 두고, 외부 연결 p2 를 더해 옮긴 뒤 AI 가 보내고, 사람이 도구에서 고친 것을 관찰해 보고 하나를
 * 받는다. 그다음 p1 으로 돌아온다. 그래서 지금 편집 인스턴스는 p1 이다.
 */
async function setup() {
  const reads = new Reads(engine);
  const gens = new Generations(engine, reads);
  const sw = new Switches(engine);
  const made = await engine.createDocument({ participant: AI_ID }, { title: '기본 화면', plugin: 'aic.story' });
  const doc = made.documentId;
  const ai = { documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } };
  const human = { documentId: doc, participant: HUMAN_ID };
  const latest = () => storage.transaction(doc, async (t) => (await t.latestRevision())!);
  const r = ok(await engine.apply(ai, { requestId: rid(), base: made.revision, steps: [1, 2].map((i) => ({ op: 'row.add', as: `$s${i}`, input: { list: 'scene', lines: [`장면 ${i}`] } })) }));
  const scenes = [r.ids.$s1, r.ids.$s2];
  const g = await gens.begin(ai, { requestId: rid(), base: r.revision, scope: null, medium: 'text' });
  assert.ok(g.ok, JSON.stringify(g));
  const f = await gens.finish(ai, { generation: g.generation, body: `<<${scenes[0]}>>\n영희가 온다\n\n<<${scenes[1]}>>\n철수가 간다` });
  assert.ok(f.ok, JSON.stringify(f));
  const added = ok(await engine.addInstance(ai, { requestId: rid(), base: await latest(), connection: 'md-folder' })) as ReturnType<typeof ok> & { instance: string };
  const move = async (to: string) => {
    const p = await sw.propose(ai, { requestId: rid(), base: await latest(), to });
    assert.ok(p.ok, JSON.stringify(p));
    const c = await sw.act(human, { requestId: rid(), base: await latest(), proposal: p.proposal.id, action: 'agree' });
    assert.ok(c.ok && c.switched, JSON.stringify(c));
  };
  await move(added.instance);
  const sent = (await links.send(ai, { requestId: rid(), artifact: f.artifact, label: '수채화' })) as LinkSendOk;
  assert.equal(sent.ok, true, JSON.stringify(sent));
  const rep = sent.transmission.representation!;
  tool.edit(rep.externalId, { kind: 'edited', key: scenes[0], text: '사람이 도구에서 고친 글' });
  const o = await links.observe(ai, { representation: rep.id });
  assert.equal(o.ok, true, JSON.stringify(o));
  await move('p1');
  const read = (await links.readReports(ai, { instance: added.instance })) as ReportsRead;
  const report = read.representations[0].reports[0].id;
  return { doc, ai, human, latest, scenes, artifact: f.artifact, generation: g.generation, link: added.instance, rep, transmission: sent.transmission.id, report, move };
}

test('GET link/:instance 의 결제 안내와 제조사의 글(032 31.2절, 31.4절): 사람 키의 읽기에만 결제 주소와 제조사가 보낸 글이 있고, AI 키로 읽으면 없다', async () => {
  const t = await setup();
  await t.move(t.link);
  const PAY = 'https://pay.example.test/checkout';
  tool.nextSend({ kind: 'error', error: 'PAYMENT_REQUIRED', message: 'FREE-PAY-TEXT', payment: { reason: 'payment_method_required', url: PAY } });
  const sent = (await links.send(t.ai, { requestId: rid(), artifact: t.artifact })) as LinkSendOk;
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.deepEqual([sent.transmission.status, sent.transmission.reason], ['failed', 'PAYMENT_REQUIRED']);
  assert.doesNotMatch(JSON.stringify(sent), /pay\.example\.test|FREE-PAY-TEXT/);
  tool.nextObserve({ kind: 'error', error: 'PAYMENT_REQUIRED', message: 'FREE-OBSERVE-TEXT', payment: { reason: 'credits_exhausted', url: PAY } });
  const refused = await links.observe(t.ai, { representation: t.rep.id });
  assert.equal(refused.ok, false);
  assert.doesNotMatch(JSON.stringify(refused), /pay\.example\.test|FREE-OBSERVE-TEXT/);

  const forHuman = await api(`/api/documents/${t.doc}/link/${t.link}`);
  const tr = forHuman.transmissions.find((x: { id: string }) => x.id === sent.transmission.id);
  assert.deepEqual(tr.payment, { reason: 'payment_method_required', url: PAY });
  assert.equal(tr.events[tr.events.length - 1].vendorText, 'FREE-PAY-TEXT');
  assert.deepEqual(forHuman.notice.payment, { reason: 'credits_exhausted', url: PAY });
  assert.equal(forHuman.notice.vendorText, 'FREE-OBSERVE-TEXT');

  const forAi = await api(`/api/documents/${t.doc}/link/${t.link}`, aiKey);
  assert.equal(forAi.ok, true, JSON.stringify(forAi));
  assert.doesNotMatch(JSON.stringify(forAi), /pay\.example\.test|FREE-PAY-TEXT|FREE-OBSERVE-TEXT/);
  assert.deepEqual(forAi.notice.payment, { reason: 'credits_exhausted' });
});

test('GET link/:instance 는 편집 인스턴스가 아니어도 읽히고, read_link 의 읽기와 read_reports 의 표현 덩이, 실행 기록의 상태 변화를 한 시점으로 모은다', async () => {
  const t = await setup();
  const before = await t.latest();
  const out = await api(`/api/documents/${t.doc}/link/${t.link}`);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.editing.id, 'p1', '지금 편집 인스턴스는 개념 인스턴스다');
  assert.equal(out.link.isEditing, false);
  assert.equal(out.link.connection, 'md-folder');
  assert.equal(out.link.description.tool.name, 'aic-test-link');
  assert.equal(out.approval, null);
  assert.equal(out.revision, before);
  // 새 계산 없이 read_reports 와 같은 표현 덩이다
  const reports = (await links.readReports(t.human, { instance: t.link })) as ReportsRead;
  assert.deepEqual(out.representations, JSON.parse(JSON.stringify(reports.representations)));
  assert.equal(out.representations[0].representation.label, '수채화');
  assert.equal(out.representations[0].reports.length, 1);
  assert.deepEqual(out.representations[0].mapping.map((m: { keys: Array<{ key: string }> }) => m.keys.map((k) => k.key)), t.scenes.map((s) => [s]));
  assert.deepEqual(out.transmissions.map((x: { id: string }) => x.id), [t.transmission]);
  assert.deepEqual(out.transmissions[0].events.map((e: { status: string }) => e.status), ['requested', 'done']);
  assert.equal(out.names[HUMAN_ID], 'Person');
  assert.equal(await t.latest(), before, '읽기는 revision 을 만들지 않는다');
  // 개념 인스턴스는 외부 연결이 아니다
  const notLink = await api(`/api/documents/${t.doc}/link/p1`);
  assert.equal(notLink.ok, false);
  assert.equal(notLink.reason, 'not_link_instance');
  // 키가 없으면 읽지 못한다
  assert.equal((await call(`/api/documents/${t.doc}/link/${t.link}`, null)).status, 401);
});

test('POST reports/settle: 사람의 처리는 이유가 비면 거절되고, AI 의 settle_reports 와 같은 표에 쌓여 다음 읽기에 처리한 보고로 나온다', async () => {
  const t = await setup();
  const path = `/api/documents/${t.doc}/reports/settle`;
  const empty = await api(path, humanKey, { requestId: 'h-settle-0', reports: [t.report], outcome: 'ignored', reason: '   ' });
  assert.equal(empty.ok, false);
  assert.equal(empty.error, 'INVALID_INPUT');
  assert.match(empty.summary, /reason/);
  assert.equal((await storage.transaction(t.doc, (x) => x.reportSettlements(t.report))).length, 0, '거절은 줄을 남기지 않는다');
  const body = { requestId: 'h-settle-1', reports: [t.report], outcome: 'ignored', reason: '도구에서 고친 것은 개념에 옮기지 않는다' };
  const done = (await api(path, humanKey, body)) as SettleReportsOk;
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.settlements[0].participant, HUMAN_ID);
  // 같은 요청 id 는 줄을 더하지 않는다
  const again = (await api(path, humanKey, body)) as SettleReportsOk;
  assert.deepEqual(again.settlements, done.settlements);
  // AI 의 처리도 같은 표에 쌓이고 마지막 줄이 지금 처리다
  const byAi = (await links.settleReports(t.ai, { requestId: 'ai-settle-1', reports: [t.report], outcome: 'deferred', reason: '사람과 다시 정한다' })) as SettleReportsOk;
  assert.equal(byAi.ok, true, JSON.stringify(byAi));
  const rows = await storage.transaction(t.doc, (x) => x.reportSettlements(t.report));
  assert.deepEqual(rows.map((r) => [r.seq, r.participant, r.outcome]), [[1, HUMAN_ID, 'ignored'], [2, AI_ID, 'deferred']]);
  // 사람만 처리한 때 읽기에는 처리한 보고로 나온다. 화면의 읽기도 같은 표를 본다
  const t2 = await setup();
  ok(await api(`/api/documents/${t2.doc}/reports/settle`, humanKey, { requestId: 'h-settle-2', reports: [t2.report], outcome: 'applied', reason: '장면 1 에 옮겼다' }));
  const screen = await api(`/api/documents/${t2.doc}/link/${t2.link}`);
  assert.equal(screen.representations[0].reports.length, 0);
  assert.deepEqual(screen.representations[0].settled.reports.map((r: { id: string; settlement: { outcome: string; participant: string } }) => [r.id, r.settlement.outcome, r.settlement.participant]), [[t2.report, 'applied', HUMAN_ID]]);
  const forAi = (await links.readReports(t2.ai, { instance: t2.link })) as ReportsRead;
  assert.match(forAi.text, /1 settled report, last settlement .* applied \(장면 1 에 옮겼다\)/);
  // GET 은 받지 않는다
  assert.equal((await call(path)).status, 405);
});

test('GET blobs/:digest 는 그 작업의 메모가 지금이나 과거에 가리킨 그림만 저장한 형식으로 내주고, 다른 것은 404 다', async () => {
  const t = await setup();
  const add = async (doc: string, image: Buffer, mediaType: string) => {
    const base = await storage.transaction(doc, async (x) => (await x.latestRevision())!);
    const r = await api(`/api/documents/${doc}/operations`, humanKey, {
      requestId: rid(),
      base,
      steps: [{ op: 'core.memo.add', as: '$m', input: { text: '도구의 결과', external: { tool: 'Midjourney', image: { mediaType, data: image.toString('base64') } } } }],
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };
  const m = await add(t.doc, PNG, 'image/png');
  const res = await call(`/api/documents/${t.doc}/blobs/${sha(PNG)}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('content-security-policy'), "default-src 'none'");
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(PNG));
  assert.equal((await call(`/api/documents/${t.doc}/blobs/${sha(PNG)}`, aiKey)).status, 200, '그 작업의 참여자면 읽는다');
  assert.equal((await call(`/api/documents/${t.doc}/blobs/${sha(PNG)}`, null)).status, 401);

  // 다른 작업의 메모가 가리킨 digest 는 이 작업의 경로로 내주지 않는다(blobs 표는 함께 쓰지만)
  const other = await setup();
  await add(other.doc, JPEG, 'image/jpeg');
  assert.equal((await call(`/api/documents/${other.doc}/blobs/${sha(JPEG)}`)).status, 200);
  assert.equal((await call(`/api/documents/${t.doc}/blobs/${sha(JPEG)}`)).status, 404);
  const jpegRes = await call(`/api/documents/${other.doc}/blobs/${sha(JPEG)}`);
  assert.equal(jpegRes.headers.get('content-type'), 'image/jpeg');

  // 메모가 가리키지 않는 blob: 재료 글, 외부 연결의 꾸러미와 응답 원문, 설명 원문
  const digests = await storage.transaction(t.doc, async (x) => {
    const tr = (await x.transmission(t.transmission))!;
    return { material: (await x.generation(t.generation))!.material, bundle: tr.bundle, response: tr.response!, describe: (await x.linkDescriptions(t.link))[0].raw };
  });
  for (const [what, d] of Object.entries(digests)) {
    assert.ok(await storage.transaction(t.doc, (x) => x.blob(d)), `${what} 의 blob 은 있다`);
    assert.equal((await call(`/api/documents/${t.doc}/blobs/${d}`)).status, 404, what);
  }
  assert.equal((await call(`/api/documents/${t.doc}/blobs/not-a-digest`)).status, 404);
  assert.equal((await call(`/api/documents/no-such-doc/blobs/${sha(PNG)}`)).status, 404);

  // 메모를 지워도 과거 record 가 가리켰으므로 내준다
  const base = await t.latest();
  const removed = await api(`/api/documents/${t.doc}/operations`, humanKey, { requestId: rid(), base, steps: [{ op: 'core.memo.remove', input: { memo: m.ids.$m } }] });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  const memos = await api(`/api/documents/${t.doc}/memos`);
  assert.equal(memos.memos.some((x: { id: string }) => x.id === m.ids.$m), false);
  assert.equal((await call(`/api/documents/${t.doc}/blobs/${sha(PNG)}`)).status, 200);
});

test('호스트 화면의 CSP 는 메모의 그림을 blob: 주소로 보이게 한다', async () => {
  const res = await fetch(`${server.url}/`);
  assert.match(res.headers.get('content-security-policy') ?? '', /img-src 'self' data: blob:/);
  await res.text();
});
