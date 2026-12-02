// 외부 연결의 2026-11-17 정책(032 31.10절): 전송 전 비용 확인(설명 번호), 유료 호출의 한도와 횟수, 모양이 바뀐 비밀값과 연결 주소의
// 물음표 뒤 값 지우기, 받는 응답의 크기 한도(4MB), 연결마다 다른 꾸러미 번호. AIC 의 클라이언트와 시험용 서버는 메모리 안에서 붙고, 크기
// 한도는 로컬 HTTP 서버와 표준 입출력 서버로 실제 바이트를 보낸다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { LinkSendOk, LinkUpdateOk, LinkUpdatePreview, OperationFail, OperationOk, RecordId } from '@aic/protocol';
import { isIdentifier, type Bundle } from '@aic/link-protocol';
import {
  bundleIdOf,
  defaultTransport,
  fixedConnections,
  Generations,
  LinkClient,
  Links,
  PAID_CALLS_NOTE,
  responseTooLargeText,
  Switches,
  type ConnectionDef,
  type LinkRead,
  type LinkScreenRead,
  type LinksOptions,
} from '../../packages/core/src/index.ts';
import { LinkTestServer, type LinkServerOptions } from '../fixtures/link-server.ts';
import { fail, ok, sample, world } from './helpers.ts';

let n = 0;
const rid = (p = 'p') => `${p}-${(n += 1)}`;
const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function okOf<T extends { ok: true }>(r: T | OperationFail): T {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as T;
}

const BIG = 4 * 1024 * 1024 + 1024;

interface Setup {
  server?: LinkServerOptions;
  /** 연결 정의에 더하거나 바꾸는 칸. */
  def?: Partial<Extract<ConnectionDef, { transport: 'http' }>>;
  links?: Partial<LinksOptions>;
  /** 연결 주소마다 다른 시험용 서버. 주면 server 대신 쓴다. */
  servers?: Record<string, LinkTestServer>;
  /** 실제 전송(HTTP)으로 붙는다. transports 를 바꾸지 않는다. */
  real?: boolean;
}

/**
 * 스토리 p1 에 장면 둘과 결과물 둘(art1, 두 장면의 글을 바꾼 art2)을 두고, 연결 vendor 로 외부 연결 인스턴스를 더해 옮긴다. setDef 로
 * 연결 정의를 바꾸고, breakTransport 로 그 뒤의 새 연결이 실패하게 한다.
 */
async function pWorld(opts: Setup = {}) {
  const w = await world();
  const server = new LinkTestServer(opts.server);
  let def: ConnectionDef = { transport: 'http', url: 'http://vendor.test/mcp', title: '그림 도구', ...opts.def } as ConnectionDef;
  const setDef = (d: ConnectionDef) => {
    def = d;
    w.engine.connections = fixedConnections({ vendor: def });
  };
  setDef(def);
  let broken: string | null = null;
  const transports: LinksOptions['transports'] = (_name, d) => {
    if (broken) throw new Error(broken);
    const by = d.transport === 'http' ? opts.servers?.[d.url] : undefined;
    return (by ?? server).connect();
  };
  const makeLinks = (more: Partial<LinksOptions> = {}) => new Links(w.engine, { ...(opts.real ? {} : { transports }), ...opts.links, ...more });
  const links = makeLinks();
  const sw = new Switches(w.engine);
  const gens = new Generations(w.engine, w.reads);
  const s = await sample(w);
  const scenes = [s.$장면1, s.$장면2];
  ok(await w.apply(w.human, s.rev, [{ op: 'node.add', input: { name: '사람' } }]));
  const make = async (a: string, b: string) => {
    const g = await gens.begin(w.ai, { requestId: rid('gen'), base: await w.latest(), scope: null, medium: 'text' });
    assert.ok(g.ok, JSON.stringify(g));
    const f = await gens.finish(w.ai, { generation: g.generation, body: `<<${scenes[0]}>>\n${a}\n\n<<${scenes[1]}>>\n${b}` });
    assert.ok(f.ok, JSON.stringify(f));
    return { artifact: f.artifact, generation: g.generation };
  };
  const first = await make('영희가 도착한다', '떠올린다');
  const second = await make('영희가 역에 닿는다', '여름을 떠올린다');
  const added = ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), connection: 'vendor' })) as OperationOk & { instance: RecordId };
  const link = added.instance;
  const p = await sw.propose(w.ai, { requestId: rid(), base: await w.latest(), to: link });
  assert.ok(p.ok, JSON.stringify(p));
  const c = await sw.act(w.human, { requestId: rid(), base: await w.latest(), proposal: p.proposal.id, action: 'agree' });
  assert.ok(c.ok && c.switched, JSON.stringify(c));
  const send = async (extra: Record<string, unknown> = {}, by = links) => okOf<LinkSendOk>(await by.send(w.ai, { requestId: rid('send'), artifact: first.artifact, ...extra }));
  const read = async (refresh = false, by = links) => okOf<LinkRead>(await by.readLink(w.ai, refresh ? { refresh } : {}));
  const screen = async (by = links) => okOf<LinkScreenRead>(await by.readLinkScreen(w.human, link));
  const dry = async (rep: string, artifact: string) => okOf<LinkUpdatePreview>((await links.update(w.ai, { representation: rep, artifact, dryRun: true })) as LinkUpdatePreview | OperationFail);
  const tr = (id: string) => w.tx(async (t) => (await t.transmission(id))!);
  const breakTransport = (why: string | null) => {
    broken = why;
  };
  return { ...w, server, links, makeLinks, setDef, def: () => def, scenes, art1: first.artifact, gen1: first.generation, art2: second.artifact, link, send, read, screen, dry, tr, breakTransport };
}

const bundleOf = (call: { args: Record<string, unknown> }) => call.args.bundle as Bundle;

// 1. 전송 전 비용 확인

test('비용 확인(Astra 리뷰 P1): 무료를 읽은 뒤 연결이 유료 서버로 바뀌면 read_link 는 비용을 "확인 전" 으로 보이고, 보내기는 유료 서버에 부르지 않고 지금 설명의 번호와 비용을 돌려준다. 그 번호를 넣어야 보낸다', async () => {
  const free = new LinkTestServer({ costs: { send: 'free' } });
  const paid = new LinkTestServer({ costs: { send: 'paid' } });
  const defOf = (host: string): ConnectionDef => ({ transport: 'http', url: `https://${host}.example/mcp` });
  const w = await pWorld({ def: defOf('free') as Partial<Extract<ConnectionDef, { transport: 'http' }>>, servers: { 'https://free.example/mcp': free, 'https://paid.example/mcp': paid } });
  const before = await w.read(true);
  assert.equal(before.costs?.send, 'free');
  assert.equal(before.costsUnchecked, false);
  const oldId = before.description!.id;
  assert.match(before.text, new RegExp(`description number ${oldId}`), '줄글에도 설명 번호가 보인다');

  // 사람이 같은 연결 이름을 유료 서버로 바꾼다. 지문이 달라졌다
  w.setDef({ ...w.def(), ...defOf('paid') } as ConnectionDef);
  const stale = await w.read();
  assert.equal(stale.costs, null, '옛 서버의 비용을 지금 것처럼 보이지 않는다');
  assert.equal(stale.costsUnchecked, true);
  assert.equal((stale.description as { costs?: unknown }).costs, undefined, '설명 안의 비용도 싣지 않는다');
  assert.match(stale.text, /Costs: not checked yet\. This description was read from a connection \(server or account\) different from the current one\. Before sending or updating, read again with refresh in read_link in the editing instance/);
  const doc = (await w.reads.describeDocument(w.ai)).links[0];
  assert.deepEqual([doc.costs, doc.costsUnchecked], [null, true], 'describe_document 도 확인 전이다');
  assert.equal((await w.screen()).link.costsUnchecked, true, '사람의 화면도 확인 전이다');

  // AI 가 평소대로 보낸다: 새 설명을 읽고, 유료라 부르지 않는다
  const refused = fail(await w.links.send(w.ai, { requestId: 'astra-send', artifact: w.art1 }), 'INVALID_STATE', 'cost_unconfirmed');
  const now = (refused.details as { description: string }).description;
  assert.notEqual(now, oldId);
  assert.deepEqual(refused.details, { description: now, cost: 'paid', action: 'send' });
  assert.match(refused.summary, new RegExp(`Send cost: paid \\(description ${now}\\)\\. Nothing was sent\\. Confirm this cost with the person, and if they agree, call send_artifact again with the same request and description_id set to ${now}`));
  assert.equal(paid.callsOf('aic_describe').length, 1, '보내기 전에 지금 서버의 설명을 읽었다');
  assert.equal(paid.callsOf('aic_send').length, 0, '유료 서버의 보내기 도구를 부르지 않았다');
  assert.equal(free.callsOf('aic_send').length, 0);
  assert.equal((await w.tx((t) => t.transmissions())).length, 0, '실행 기록을 남기지 않아 같은 요청 id 를 다시 쓸 수 있다');

  // 옛 번호를 내도 막고, 준 번호를 알린다
  const old = fail(await w.links.send(w.ai, { requestId: 'astra-send', artifact: w.art1, descriptionId: oldId }), 'INVALID_STATE', 'cost_unconfirmed');
  assert.deepEqual(old.details, { description: now, cost: 'paid', action: 'send', given: oldId });
  assert.match(old.summary, new RegExp(`The given description number ${oldId} is not the current description ${now}`));
  assert.equal(paid.callsOf('aic_send').length, 0);

  // 다시 읽으면 지금 비용과 번호다. 사람에게 확인한 뒤 그 번호로 보낸다
  const fresh = await w.read();
  assert.deepEqual([fresh.costs?.send, fresh.description?.id, fresh.costsUnchecked], ['paid', now, false]);
  const sent = okOf<LinkSendOk>(await w.links.send(w.ai, { requestId: 'astra-send', artifact: w.art1, descriptionId: now }));
  assert.equal(sent.transmission.cost, 'paid');
  assert.equal(paid.callsOf('aic_send').length, 1);

  // 같은 요청 id 의 재시도(이미 본 요청)는 번호가 없어도 저장한 기록을 돌려주고 다시 부르지 않는다
  const again = okOf<LinkSendOk>(await w.links.send(w.ai, { requestId: 'astra-send', artifact: w.art1 }));
  assert.match(again.summary, /This is the saved record of the same request id/);
  assert.equal(again.transmission.id, sent.transmission.id);
  assert.equal(paid.callsOf('aic_send').length, 1);
});

test('비용 확인: 설명을 한 번도 읽지 않은 첫 보내기도 유료나 모름이면 번호 없이 가지 않는다. 무료는 번호 없이 간다', async () => {
  for (const costs of [{ send: 'paid' as const }, null]) {
    const w = await pWorld({ server: { costs } });
    const refused = fail(await w.links.send(w.ai, { requestId: rid(), artifact: w.art1 }), 'INVALID_STATE', 'cost_unconfirmed');
    assert.equal((refused.details as { cost: string }).cost, costs ? 'paid' : 'unknown');
    if (!costs) assert.match(refused.summary, /Send cost: unknown \(description ld\d+, the vendor did not state it or it depends on conditions\)/);
    assert.equal(w.server.callsOf('aic_describe').length, 1);
    assert.equal(w.server.callsOf('aic_send').length, 0);
  }
  const free = await pWorld({ server: { costs: { send: 'free', update: 'paid' } } });
  assert.equal((await free.send()).transmission.cost, 'free');
  assert.equal(free.server.callsOf('aic_send').length, 1);
});

test('비용 확인: 갱신은 costs.update 를 본다. dry_run 이 갱신 비용과 설명 번호를 알리고, 번호 없이는 aic_update 를 부르지 않는다', async () => {
  const w = await pWorld({ server: { support: { update: true, observe: true, conditionalUpdate: true }, costs: { send: 'free', update: 'paid' } } });
  const s = await w.send();
  const rep = s.transmission.representation!.id;
  const d = await w.dry(rep, w.art2);
  const id = /Update cost: paid \(description (ld\d+)\)\. Confirm with the person before updating, and if they agree, put ld\d+ in description_id/.exec(d.summary)?.[1];
  assert.ok(id, d.summary);
  const req = { requestId: rid('upd'), representation: rep, artifact: w.art2, expectedVersion: d.expectedVersion! };
  const refused = fail(await w.links.update(w.ai, req), 'INVALID_STATE', 'cost_unconfirmed');
  assert.deepEqual(refused.details, { description: id, cost: 'paid', action: 'update' });
  assert.equal(w.server.callsOf('aic_update').length, 0);
  const u = okOf<LinkUpdateOk>((await w.links.update(w.ai, { ...req, descriptionId: id })) as LinkUpdateOk | OperationFail);
  assert.equal(u.transmission.cost, 'paid');
  assert.equal(w.server.callsOf('aic_update').length, 1);
  // 모양이 틀린 번호는 요청의 모양에서 거절한다
  fail(await w.links.update(w.ai, { ...req, requestId: rid(), descriptionId: 'ld 1' }), 'INVALID_INPUT');
  fail(await w.links.send(w.ai, { requestId: rid(), artifact: w.art1, descriptionId: '' }), 'INVALID_INPUT');
});

// 2. 유료 호출의 한도와 횟수

test('유료 호출 한도: 연결마다 1시간에 paidCallsPerHour 번까지 부르고, 넘으면 부르지 않고 paid_call_limit 으로 거절하며 사람의 화면에 알린다. 횟수는 저장소에서 읽어 다시 켜도 같고, 한 시간이 지나면 다시 된다', async () => {
  let now = Date.parse('2026-11-17T09:00:00Z');
  const w = await pWorld({ server: { costs: { send: 'paid' } }, def: { paidCallsPerHour: 2 }, links: { clock: () => now } });
  const id = (await w.read(true)).description!.id;
  await w.send({ descriptionId: id });
  now += 60_000;
  await w.send({ descriptionId: id });
  const counted = await w.read();
  assert.deepEqual(counted.paidCalls, { lastHour: 2, limit: 2, total: 2 });
  assert.match(counted.text, new RegExp(`Calls AIC recognized as paid or unknown: 2 in the last hour \\(limit 2\\), 2 in total\\. ${PAID_CALLS_NOTE}`));
  assert.equal(PAID_CALLS_NOTE, 'This is a count AIC made from the terms the vendor stated. It is not actual billing');

  const blocked = fail(await w.links.send(w.ai, { requestId: rid(), artifact: w.art1, descriptionId: id }), 'RESOURCE_LIMIT', 'paid_call_limit');
  assert.deepEqual((blocked.details as { paidCalls: unknown }).paidCalls, { lastHour: 2, limit: 2, total: 2 });
  assert.match(blocked.summary, /Connection vendor made 2 paid or unknown-cost calls in the last hour, which reached the limit of 2.*Nothing was sent/);
  assert.equal(w.server.callsOf('aic_send').length, 2, '제조사 도구를 부르지 않았다');
  assert.equal((await w.tx((t) => t.transmissions())).length, 2, '실행 기록을 남기지 않았다');
  const human = await w.screen();
  assert.deepEqual([human.notice?.call, human.notice?.paidLimit], ['send', { lastHour: 2, limit: 2 }], '사람의 화면에 알린다');
  assert.deepEqual(human.link.paidCalls, { lastHour: 2, limit: 2, total: 2 });

  // 다시 켜도 실행 기록에서 읽는다
  const restarted = w.makeLinks();
  fail(await restarted.send(w.ai, { requestId: rid(), artifact: w.art1, descriptionId: id }), 'RESOURCE_LIMIT', 'paid_call_limit');
  await restarted.close();

  // 한 시간이 지나면 앞의 것이 빠져 다시 된다. 막았다는 안내는 지운다
  now += 60 * 60_000;
  await w.send({ descriptionId: id });
  assert.deepEqual((await w.read()).paidCalls, { lastHour: 1, limit: 2, total: 3 });
  assert.equal((await w.screen()).notice, null);

  // 연결하지 못해 보내지 않은 것은 들지 않는다. 붙여 둔 연결이 없는 새 코어로 부른다
  w.breakTransport('연결 거부');
  const cold = w.makeLinks();
  const notSent = await w.send({ descriptionId: id }, cold);
  assert.deepEqual([notSent.transmission.status, notSent.transmission.reason], ['failed', 'not_sent']);
  await cold.close();
  w.breakTransport(null);
  assert.deepEqual((await w.read()).paidCalls, { lastHour: 1, limit: 2, total: 3 });
});

test('유료 호출 한도: 0 이면 유료나 모름인 호출을 모두 막고(설명 번호보다 먼저 본다), 무료 호출은 들지 않으며 막지 않는다. 한도를 바꿔도 연결이 바뀐 것이 아니다', async () => {
  const w = await pWorld({ server: { costs: { send: 'paid' } }, def: { paidCallsPerHour: 0 } });
  fail(await w.links.send(w.ai, { requestId: rid(), artifact: w.art1 }), 'RESOURCE_LIMIT', 'paid_call_limit');
  assert.equal(w.server.callsOf('aic_send').length, 0);
  const id = (await w.read()).description!.id;
  w.setDef({ ...w.def(), paidCallsPerHour: 5 } as ConnectionDef);
  const r = await w.read();
  assert.equal(r.costsUnchecked, false, '한도는 연결의 지문에 들지 않는다');
  assert.equal(r.paidCalls?.limit, 5);
  await w.send({ descriptionId: id });
  assert.equal(w.server.callsOf('aic_describe').length, 1, '설명을 다시 읽지 않았다');

  const free = await pWorld({ server: { costs: { send: 'free' } }, def: { paidCallsPerHour: 0 } });
  await free.send();
  await free.send();
  assert.deepEqual((await free.read()).paidCalls, { lastHour: 0, limit: 0, total: 0 });
});

test('유료 호출 한도: 0 으로 바꾸면 결과를 모르는 유료 요청의 다시 보내기도 멈춘다. 양수 한도에서는 같은 요청을 그대로 다시 보내고, 무료 요청은 한도가 0 이어도 다시 보낸다', async () => {
  const w = await pWorld({ server: { costs: { send: 'paid' }, support: { idempotentRequests: true } }, def: { paidCallsPerHour: 5 }, links: { timeoutMs: 1000 } });
  const id = (await w.read(true)).description!.id;
  w.server.nextSend({ kind: 'hang', apply: true });
  const req = { requestId: rid('lost'), artifact: w.art1, descriptionId: id };
  const first = okOf<LinkSendOk>(await w.links.send(w.ai, req));
  assert.equal(first.transmission.status, 'unknown');

  w.setDef({ ...w.def(), paidCallsPerHour: 0 } as ConnectionDef);
  const held = okOf<LinkSendOk>(await w.links.send(w.ai, req));
  assert.equal(held.transmission.status, 'unknown');
  assert.match(held.summary, /paidCallsPerHour 0\), so it is not sent again/);
  assert.equal(w.server.callsOf('aic_send').length, 1, '한도 0 에서는 다시 보내지 않았다');

  w.setDef({ ...w.def(), paidCallsPerHour: 5 } as ConnectionDef);
  const again = okOf<LinkSendOk>(await w.links.send(w.ai, req));
  assert.equal(again.transmission.status, 'done');
  assert.equal(w.server.callsOf('aic_send').length, 2);
  assert.equal(w.server.applied.length, 1);

  const free = await pWorld({ server: { costs: { send: 'free' }, support: { idempotentRequests: true } }, def: { paidCallsPerHour: 0 }, links: { timeoutMs: 1000 } });
  free.server.nextSend({ kind: 'hang', apply: true });
  const freeReq = { requestId: rid('lost'), artifact: free.art1 };
  assert.equal(okOf<LinkSendOk>(await free.links.send(free.ai, freeReq)).transmission.status, 'unknown');
  assert.equal(okOf<LinkSendOk>(await free.links.send(free.ai, freeReq)).transmission.status, 'done');
});

// 3. 비밀값 지우기(연결 주소의 물음표 뒤 값)

test('비밀값 지우기: 연결 주소의 물음표 뒤 값(8자 이상)은 제조사의 글과 기록에서 지우고, 짧은 값과 나머지 글은 남긴다', async () => {
  const url = 'http://vendor.test/mcp?project=ab&key=sk-live-12345678';
  const w = await pWorld({ def: { url }, server: { description: { guide: 'Connect with key sk-live-12345678 to project ab' } } });
  await w.read(true);
  assert.equal((await w.screen()).link.description?.guide, 'Connect with key [secret] to project ab');
  w.server.nextSend({ kind: 'error', error: 'INVALID_REQUEST', message: 'bad key sk-live-12345678 for project ab' });
  const r = await w.send();
  assert.equal(r.transmission.status, 'failed');
  const shown = (await w.screen()).transmissions.find((t) => t.id === r.transmission.id)!;
  assert.equal(shown.events[shown.events.length - 1].vendorText, 'bad key [secret] for project ab');
  const row = await w.tr(r.transmission.id);
  const raw = await w.tx((t) => t.blob(row.response!));
  assert.ok(raw && !raw.includes('sk-live-12345678'), '응답 원문에도 남지 않는다');
  assert.ok(raw.includes('project ab'));
});

// 4. 받는 응답의 크기 한도

test('응답 크기 한도: HTTP 의 보내기 응답이 4MB 를 넘으면 읽기를 멈추고 결과를 모르는 실행(response_too_large)으로 남긴다. 설명 읽기는 PLUGIN_FAILURE 다', async () => {
  const server = new LinkTestServer({ support: { observe: true } });
  const { url, close } = await server.listen();
  try {
    const w = await pWorld({ real: true, def: { url }, links: { timeoutMs: 20_000 } });
    server.nextSend({ kind: 'raw', apply: true, result: () => ({ content: [{ type: 'text', text: 'x'.repeat(BIG) }] }) });
    const started = Date.now();
    const r = await w.send();
    assert.deepEqual([r.transmission.status, r.transmission.reason], ['unknown', 'response_too_large']);
    assert.ok(Date.now() - started < 15_000, '시간 한도를 기다리지 않았다');
    assert.match(r.summary, /The result is unknown\. Stopped reading because the response went over the size limit of 4MB/);
    assert.equal(server.applied.length, 1, '서버는 적용했다. 그래서 결과를 모르는 것이다');
    const shown = (await w.screen()).transmissions.find((t) => t.id === r.transmission.id)!;
    assert.ok(shown.events.some((e) => e.connectionText === responseTooLargeText()), JSON.stringify(shown.events));

    server.nextDescribe({ kind: 'raw', result: { content: [{ type: 'text', text: 'y'.repeat(BIG) }] } });
    const refused = fail(await w.links.readLink(w.ai, { refresh: true }), 'PLUGIN_FAILURE', 'response_too_large');
    assert.match(refused.summary, /Could not read the external description\. Stopped reading because the response went over the size limit of 4MB/);
    assert.equal((await w.screen()).notice?.tooLarge, true);
    await w.links.close();
  } finally {
    await close();
  }
});

/**
 * 손으로 쓴 MCP HTTP 서버. initialize 는 JSON 으로 답하고, 알림은 202, GET 은 405 다. tools/call 은 reply 가 응답을 쓴다.
 */
async function rawHttpServer(reply: (id: number, res: http.ServerResponse) => void) {
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id?: number; method: string; params?: { protocolVersion?: string } };
    if (body.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    if (body.method === 'initialize') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: body.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'raw', version: '0' } } }));
      return;
    }
    if (body.method === 'tools/call') return reply(body.id, res);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {} }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

const result = (id: number, text: string) => JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });

test('응답 크기 한도: SSE 는 메시지 하나가 4MB 를 넘으면 시간 한도를 기다리지 않고 그만둔다. 작은 메시지가 여럿이면 합이 넘어도 받는다. Content-Length 없이 흘려 보낸 JSON 도 잰다', async () => {
  let mode: 'sse-big' | 'sse-many' | 'json-chunked' = 'sse-big';
  const srv = await rawHttpServer((id, res) => {
    if (mode === 'json-chunked') {
      res.writeHead(200, { 'content-type': 'application/json' });
      const body = result(id, 'j'.repeat(BIG));
      for (let i = 0; i < body.length; i += 256 * 1024) res.write(body.slice(i, i + 256 * 1024));
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (mode === 'sse-many') {
      const note = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: 'm'.repeat(1024 * 1024) } });
      for (let i = 0; i < 5; i += 1) res.write(`event: message\ndata: ${note}\n\n`);
      res.end(`event: message\ndata: ${result(id, 'small')}\n\n`);
      return;
    }
    const body = `event: message\ndata: ${result(id, 's'.repeat(BIG))}\n\n`;
    for (let i = 0; i < body.length; i += 256 * 1024) res.write(body.slice(i, i + 256 * 1024));
    res.end();
  });
  const client = new LinkClient(defaultTransport, 30_000);
  const def: ConnectionDef = { transport: 'http', url: srv.url };
  try {
    const started = Date.now();
    const big = await client.call('raw', def, null, 'aic_send', {});
    assert.deepEqual(big, { kind: 'lost', message: responseTooLargeText(), tooLarge: true });
    assert.ok(Date.now() - started < 10_000, `시간 한도(30초)를 기다리지 않았다: ${Date.now() - started}ms`);
    mode = 'sse-many';
    const many = await client.call('raw', def, null, 'aic_send', {});
    assert.equal(many.kind, 'response', JSON.stringify(many).slice(0, 300));
    assert.deepEqual((many as { result: unknown }).result, { content: [{ type: 'text', text: 'small' }] });
    mode = 'json-chunked';
    assert.deepEqual(await client.call('raw', def, null, 'aic_send', {}), { kind: 'lost', message: responseTooLargeText(), tooLarge: true });
  } finally {
    await client.close();
    await srv.close();
  }
});

test('응답 크기 한도: 표준 입출력 서버가 4MB 를 넘는 줄을 보내면 읽기를 멈추고 크기 한도로 알린다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-link-policy-'));
  dirs.push(dir);
  const script = path.join(dir, 'server.mjs');
  // 표준 입출력의 MCP 서버를 손으로 쓴다. tools/call 에 argv[2] 글자 수의 글을 한 줄로 돌려준다
  fs.writeFileSync(
    script,
    [
      'const size = Number(process.argv[2]);',
      "let buf = '';",
      "process.stdin.setEncoding('utf8');",
      "const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');",
      "process.stdin.on('data', (d) => {",
      '  buf += d;',
      '  let i;',
      "  while ((i = buf.indexOf('\\n')) >= 0) {",
      '    const line = buf.slice(0, i);',
      '    buf = buf.slice(i + 1);',
      '    if (!line.trim()) continue;',
      '    const m = JSON.parse(line);',
      '    if (m.id === undefined) continue;',
      "    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stdio', version: '0' } } });",
      "    else if (m.method === 'tools/call') send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'x'.repeat(size) }] } });",
      "    else send({ jsonrpc: '2.0', id: m.id, result: {} });",
      '  }',
      '});',
    ].join('\n'),
  );
  const client = new LinkClient(defaultTransport, 30_000);
  try {
    const small = await client.call('small', { transport: 'stdio', command: process.execPath, args: [script, '100'] }, null, 'aic_send', {});
    assert.deepEqual(small, { kind: 'response', result: { content: [{ type: 'text', text: 'x'.repeat(100) }] } });
    const big = await client.call('big', { transport: 'stdio', command: process.execPath, args: [script, String(BIG)] }, null, 'aic_send', {});
    assert.deepEqual(big, { kind: 'lost', message: responseTooLargeText(), tooLarge: true });
  } finally {
    await client.close();
  }
});

// 5. 꾸러미 번호

test('꾸러미 번호: bundleId 와 basis.id 는 작업, 결과물, 생성의 id 를 싣지 않는 식별자 모양의 번호다. 같은 연결의 같은 결과물은 보내기, 다시 보내기, 갱신, 다시 켠 뒤에도 같고, 연결이 바뀌면 다르다', async () => {
  const w = await pWorld({ server: { support: { update: true, observe: true, conditionalUpdate: true, idempotentRequests: true } }, links: { timeoutMs: 1500 } });
  const a = await w.send();
  await w.send({ label: '두 번째' });
  const [first, second] = w.server.callsOf('aic_send').map(bundleOf);
  assert.equal(first.bundleId, second.bundleId);
  assert.match(first.bundleId, /^b-[0-9a-f]{32}$/);
  assert.match(first.basis.id, /^g-[0-9a-f]{32}$/);
  assert.ok(isIdentifier(first.bundleId) && isIdentifier(first.basis.id));
  for (const inner of [w.documentId, w.art1, w.gen1, 'doc-', 'art']) {
    assert.ok(!first.bundleId.includes(inner) && !first.basis.id.includes(inner), `${inner} 가 실리지 않는다`);
  }
  const binding = (await w.tr(a.transmission.id)).binding!;
  assert.equal(first.bundleId, bundleIdOf(binding, w.documentId, w.art1));

  // 갱신: 같은 결과물이면 보내기와 같은 번호, 새 결과물이면 그 결과물의 번호이고 다시 갱신해도 같다
  const rep = a.transmission.representation!.id;
  const update = async (artifact: string, apply?: string[]) => {
    const d = await w.dry(rep, artifact);
    okOf<LinkUpdateOk>((await w.links.update(w.ai, { requestId: rid('upd'), representation: rep, artifact, expectedVersion: d.expectedVersion!, ...(apply ? { apply } : {}) })) as LinkUpdateOk | OperationFail);
    const calls = w.server.callsOf('aic_update');
    return bundleOf(calls[calls.length - 1]).bundleId;
  };
  assert.equal(await update(w.art1, [w.scenes[0]]), first.bundleId);
  const two = await update(w.art2);
  assert.equal(two, bundleIdOf(binding, w.documentId, w.art2));
  assert.notEqual(two, first.bundleId);
  assert.equal(await update(w.art2, [w.scenes[1]]), two);

  // 결과를 모르는 보내기를 같은 요청 id 로 다시 보내면 같은 바이트다
  w.server.nextSend({ kind: 'hang', apply: true });
  const lost = await w.send({ requestId: 'resend-1' });
  assert.equal(lost.transmission.status, 'unknown');
  await w.send({ requestId: 'resend-1' });
  const sends = w.server.callsOf('aic_send');
  assert.equal(sends[sends.length - 1].raw, sends[sends.length - 2].raw);
  assert.equal(bundleOf(sends[sends.length - 1]).bundleId, first.bundleId);

  // 다시 켜도 같은 번호다
  const restarted = w.makeLinks();
  await w.send({}, restarted);
  assert.equal(bundleOf(w.server.callsOf('aic_send').at(-1)!).bundleId, first.bundleId);
  await restarted.close();

  // 다른 연결(지문)이면 다른 번호다
  w.setDef({ ...w.def(), title: '다른 계정' } as ConnectionDef);
  await w.send();
  const other = bundleOf(w.server.callsOf('aic_send').at(-1)!);
  assert.notEqual(other.bundleId, first.bundleId);
  assert.notEqual(other.basis.id, first.basis.id);
});
