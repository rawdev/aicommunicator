// 외부 연결의 갱신, 견주기, 보고 읽기와 처리(032 D 단계, 13.2절과 13.3절 가운데 갱신, 견주기, 외부 기준, 보고의 기준, 실행 기록에 걸린 것).
// C 단계의 시험(link.test.ts)과 같이 AIC 의 클라이언트와 시험용 서버는 실제 MCP SDK 의 Client 와 Server 로 메모리 안에서 붙는다.
// 사람이 외부 도구에서 손보는 것은 시험용 서버의 edit 로, 큐에서 기다리는 작업은 runJob 과 finishJob 으로 흉내 낸다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LinkSendOk, LinkUpdateOk, LinkUpdatePreview, OperationFail, OperationOk, RecordId, ReportsRead, SettleReportsOk } from '@aic/protocol';
import type { Bundle, UpdateInput } from '@aic/link-protocol';
import { basisIdOf, fixedConnections, Generations, keyStates, Links, outsideMark, outsideText, Switches, type LinksOptions } from '../../packages/core/src/index.ts';
import { LinkTestServer, type LinkServerOptions, type Rep } from '../fixtures/link-server.ts';
import { fail, ok, sample, world } from './helpers.ts';

let n = 0;
const rid = (p = 'lu') => `${p}-${(n += 1)}`;
// 바깥 글의 표식은 부를 때마다 새로 정한다. 감싼 글을 견주는 시험이라 표식을 고정한다.
outsideMark.make = () => 'a1b2c3d4';

function sent(r: LinkSendOk | OperationFail): LinkSendOk {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as LinkSendOk;
}

function updated(r: LinkUpdateOk | LinkUpdatePreview | OperationFail): LinkUpdateOk {
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(!('dryRun' in r), '실제 갱신의 응답이다');
  return r as LinkUpdateOk;
}

function previewed(r: LinkUpdateOk | LinkUpdatePreview | OperationFail): LinkUpdatePreview {
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((r as LinkUpdatePreview).dryRun, true);
  return r as LinkUpdatePreview;
}

function reports(r: ReportsRead | OperationFail): ReportsRead {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as ReportsRead;
}

function settled(r: SettleReportsOk | OperationFail): SettleReportsOk {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as SettleReportsOk;
}

/** 키마다의 견주기를 [키, 결과] 로. */
const compared = (p: LinkUpdatePreview) => p.keys.map((k) => [k.key, k.result]);

/** 시험용 서버의 관찰 응답 모양. 보고를 정해서 낸다. */
function observed(rep: Rep, list: unknown[]) {
  return { content: [], structuredContent: { version: rep.version, checkedAt: new Date().toISOString(), coverage: { complete: true }, pieces: rep.pieces, mapping: rep.mapping, reports: list } };
}

/**
 * cond 가 맞을 때까지 기다린다. 맞으면 바로 돌아오므로 메모리 안의 SQLite 에서는 빠르다. 원격 서버 DB(AIC_TEST_PG_WORLD)에서는 외부 호출에
 * 닿기 전의 저장 작업마다 왕복이 있어 3초로는 모자랐다. 그래서 넉넉히 기다린다.
 */
const UNTIL_MS = 30_000;

async function until(cond: () => boolean, ms = UNTIL_MS) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('기다리던 일이 일어나지 않았다');
    await new Promise((r) => setTimeout(r, 5));
  }
}

interface Setup {
  server?: LinkServerOptions;
  links?: Omit<LinksOptions, 'transports'>;
  /** 외부 연결 인스턴스를 더하고 옮긴다. 빼면 한다. */
  move?: boolean;
}

/**
 * 스토리 p1 에 장면 셋을 두고, 장면 1 과 2 만 쓴 결과물 art1 을 만든다. 사람이 AI 의 변경을 합쳐 확정 안 된 변경은 없다. 연결 md-folder
 * 로 외부 연결 인스턴스 p2 를 더하고 옮긴다. 시험용 서버는 따로 주지 않으면 왕복(갱신, 관찰, 조건부 쓰기, remove)을 지원한다.
 */
async function linkWorld(opts: Setup = {}) {
  const w = await world();
  const server = new LinkTestServer({ ...opts.server, support: { update: true, observe: true, conditionalUpdate: true, remove: true, ...opts.server?.support } });
  w.engine.connections = fixedConnections({ 'md-folder': { transport: 'http', url: 'http://md-folder.test/mcp', title: 'md 폴더' } });
  const makeLinks = (more: Partial<LinksOptions> = {}) => new Links(w.engine, { transports: () => server.connect(), ...opts.links, ...more });
  const links = makeLinks();
  const sw = new Switches(w.engine);
  const gens = new Generations(w.engine, w.reads);
  const s = await sample(w);
  const third = ok(await w.apply(w.ai, s.rev, [{ op: 'row.add', as: '$장면3', input: { list: 'scene', lines: ['셋째 장면'] } }]));
  const scenes = [s.$장면1, s.$장면2, third.ids.$장면3];
  ok(await w.apply(w.human, third.revision, [{ op: 'node.add', input: { name: '사람' } }]));
  /** 장면마다의 글로 결과물을 만든다. null 인 장면은 본문에 넣지 않는다(빠진 장면). */
  const make = async (texts: Array<string | null>) => {
    const g = await gens.begin(w.ai, { requestId: rid('gen'), base: await w.latest(), scope: null, medium: 'text' });
    assert.ok(g.ok, JSON.stringify(g));
    const body = texts.flatMap((t, i) => (t === null ? [] : [`<<${scenes[i]}>>\n${t}`])).join('\n\n');
    const f = await gens.finish(w.ai, { generation: g.generation, body });
    assert.ok(f.ok, JSON.stringify(f));
    return f.artifact;
  };
  const art1 = await make(['영희가 도착한다', '떠올린다', null]);
  const move = async (to: RecordId) => {
    const p = await sw.propose(w.ai, { requestId: rid(), base: await w.latest(), to });
    assert.ok(p.ok, JSON.stringify(p));
    const c = await sw.act(w.human, { requestId: rid(), base: await w.latest(), proposal: p.proposal.id, action: 'agree' });
    assert.ok(c.ok && c.switched, JSON.stringify(c));
  };
  const addLink = async (connection = 'md-folder', title?: string) =>
    (ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), connection, ...(title ? { title } : {}) })) as OperationOk & { instance: RecordId }).instance;
  let link: RecordId = '';
  if (opts.move !== false) {
    link = await addLink();
    await move(link);
  }
  const send = async (extra: Record<string, unknown> = {}, by = links) => sent(await by.send(w.ai, { requestId: rid('send'), artifact: art1, ...extra }));
  const dry = async (representation: string, artifact: string, extra: Record<string, unknown> = {}, by = links) =>
    previewed(await by.update(w.ai, { representation, artifact, dryRun: true, ...extra }));
  const update = (representation: string, artifact: string, extra: Record<string, unknown> = {}, by = links) => by.update(w.ai, { requestId: rid('upd'), representation, artifact, ...extra });
  /** dry_run 이 준 expectedVersion 을 그대로 넣어 갱신한다(032 6.2절). */
  const guardedUpdate = async (representation: string, artifact: string, extra: Record<string, unknown> = {}) =>
    update(representation, artifact, { expectedVersion: (await dry(representation, artifact)).expectedVersion!, ...extra });
  const tr = (id: string) => w.tx(async (t) => (await t.transmission(id))!);
  const repOf = (r: LinkSendOk): Rep => server.reps.get(r.transmission.representation!.externalId)!;
  return { ...w, server, links, makeLinks, sw, gens, scenes, art1, make, move, addLink, link, send, dry, update, guardedUpdate, tr, repOf };
}

test('견주기와 기본 apply: 같은 개념에서 다른 글로 재생성하면 그 장면이 바뀜, 새 장면은 새것, 같은 글은 같음이다. dry_run 은 보내지 않고 기록도 남기지 않는다. 갱신은 apply 의 키만 보낸다', async () => {
  const w = await linkWorld();
  const [s1, s2, s3] = w.scenes;
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const art2 = await w.make(['영희가 역에 닿는다', '떠올린다', '여름이 끝난다']);
  const before = await w.tx((t) => t.transmissions());
  const p = await w.dry(rep, art2);
  assert.deepEqual(compared(p), [
    [s1, 'changed'],
    [s2, 'same'],
    [s3, 'new'],
  ]);
  assert.deepEqual(p.apply, [s1, s3], '기본 apply 는 바뀜과 새것이다');
  assert.deepEqual(p.remove, [], 'remove 는 기본값이 없다');
  assert.equal(p.expectedVersion, first.transmission.version, '지금 알려진 버전을 돌려준다');
  assert.equal(p.conditionalUpdate, true);
  assert.equal(p.keys[0].appliedBy, first.transmission.id);
  assert.match(p.summary, /For the update, put in expectedVersion .* as it is/);
  assert.equal(w.server.callsOf('aic_update').length, 0, 'dry_run 은 보내지 않는다');
  assert.deepEqual(await w.tx((t) => t.transmissions()), before, 'dry_run 은 실행 기록을 만들지 않는다');

  const r = updated(await w.update(rep, art2, { expectedVersion: p.expectedVersion! }));
  const t = r.transmission;
  assert.deepEqual([t.kind, t.status, t.representation?.id], ['update', 'done', rep]);
  assert.deepEqual([t.apply, t.remove, t.expectedVersion, t.conditional], [[s1, s3], [], p.expectedVersion, true]);
  assert.deepEqual(t.events.map((e) => e.status), ['requested', 'done']);
  const call = w.server.callsOf('aic_update')[0].args as unknown as UpdateInput;
  assert.deepEqual([call.externalId, call.expectedVersion, call.apply, call.remove], [first.transmission.representation!.externalId, p.expectedVersion, [s1, s3], []]);
  assert.deepEqual(call.bundle.sections.map((x) => x.key), [s1, s2, s3], '꾸러미는 결과물 전체이고 적용 범위는 apply 다');
  assert.deepEqual(w.repOf(first).texts, { [s1]: '영희가 역에 닿는다', [s2]: '떠올린다', [s3]: '여름이 끝난다' });
  assert.match(r.summary, new RegExp(`Updated\. representation ${rep}\. applied ${s1}, ${s3}`));
  await w.tx(async (x) => {
    assert.deepEqual(JSON.parse((await x.blob((await x.transmission(t.id))!.vendorRequest))!), call, '보낸 것은 A 에서 고정한 요청 그대로다');
    assert.deepEqual(
      (await keyStates(x, rep)).map((k) => [k.key, k.appliedBy]),
      [
        [s1, t.id],
        [s2, first.transmission.id],
        [s3, t.id],
      ],
    );
  });
  // 다시 견주면 모두 같음이고 보낼 것이 없다
  const again = await w.dry(rep, art2);
  assert.deepEqual(again.keys.map((k) => k.result), ['same', 'same', 'same']);
  assert.equal(again.expectedVersion, t.version, '갱신의 결과 버전이 지금 알려진 버전이다');
  fail(await w.update(rep, art2, { expectedVersion: again.expectedVersion! }), 'INVALID_INPUT', 'nothing_to_update');
  // 앞 결과물로 견주면 장면 3 은 새 결과물에 없음이다
  assert.deepEqual(compared(await w.dry(rep, w.art1)), [
    [s1, 'changed'],
    [s2, 'same'],
    [s3, 'not_in_artifact'],
  ]);
});

test('같은 범위를 두 스타일로 보낸 두 표현: 갱신 대상은 표현 id 로 정해지고 다른 표현은 그대로다. 같은 연결의 두 인스턴스는 편집 인스턴스가 아닌 쪽 표현의 갱신을 거절하고, dry_run 과 read_reports 는 어디서나 된다', async () => {
  const w = await linkWorld({ move: false });
  const [s1] = w.scenes;
  const p2 = await w.addLink();
  const p3 = await w.addLink('md-folder', '둘째 폴더');
  await w.move(p2);
  const a = await w.send({ label: '수채화' });
  const b = await w.send({ label: '유화' });
  const art2 = await w.make(['영희가 역에 닿는다', '떠올린다', null]);
  updated(await w.guardedUpdate(a.transmission.representation!.id, art2));
  assert.equal(w.repOf(a).texts[s1], '영희가 역에 닿는다');
  assert.equal(w.repOf(b).texts[s1], '영희가 도착한다', '다른 표현은 그대로다');
  assert.deepEqual((await w.tx((t) => t.transmissions({ representation: b.transmission.representation!.id }))).map((t) => t.kind), ['send']);

  await w.move(p3);
  const refused = fail(await w.update(a.transmission.representation!.id, art2, { expectedVersion: 'v1' }), 'INVALID_STATE', 'not_editing_instance');
  assert.equal(refused.editing?.id, p3);
  assert.equal(w.server.callsOf('aic_update').length, 1);
  assert.deepEqual(compared(await w.dry(b.transmission.representation!.id, art2)).map(([, r]) => r), ['changed', 'same']);
  const fromP3 = reports(await w.links.readReports(w.ai, { instance: p2 }));
  assert.deepEqual(fromP3.representations.map((x) => x.representation.label), ['수채화', '유화']);
  assert.deepEqual(reports(await w.links.readReports(w.ai, { instance: p3 })).representations, []);
  // 다른 플러그인에 관련된 보고: 외부 연결 인스턴스에서 스토리 조작은 거절되고 보고 읽기는 된다
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '안 됨' } }]), 'INVALID_STATE', 'not_editing_instance');
  await w.move('p1');
  assert.equal(reports(await w.links.readReports(w.ai)).representations.length, 2);
  fail(await w.links.readReports(w.ai, { instance: 'p1' }), 'INVALID_INPUT', 'not_link_instance');
  fail(await w.links.readReports(w.ai, { instance: p2, scene: s1 }), 'INVALID_INPUT');
});

test('한 장면이 여러 조각으로: split 대응이 저장되고 읽히며, 그 장면을 갱신하면 모든 조각에 적용한 결과를 받는다', async () => {
  const w = await linkWorld();
  const [s1, s2] = w.scenes;
  w.server.nextSend({ kind: 'done', split: { [s1]: 2 } });
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const pieces = w.repOf(first).mapping.find((m) => m.keys.includes(s1))!.pieces;
  assert.equal(pieces.length, 2);
  const art2 = await w.make(['영희가 역에 닿는다', '떠올린다', null]);
  const r = updated(await w.guardedUpdate(rep, art2));
  assert.deepEqual(r.transmission.keys, [{ key: s1, result: 'applied' }]);
  await w.tx(async (t) => {
    const maps = await t.linkMappings(r.transmission.id);
    assert.deepEqual(
      maps.map((m) => [m.keys, m.pieces, m.kind]),
      [
        [[s1], pieces, 'split'],
        [[s2], w.repOf(first).mapping.find((m) => m.keys.includes(s2))!.pieces, 'whole'],
      ],
      '갱신 응답의 대응에 그 장면의 두 조각이 그대로 있다',
    );
  });
  const read = reports(await w.links.readReports(w.ai, { representation: rep })).representations[0];
  assert.deepEqual(
    read.mapping.map((m) => [m.keys.map((k) => k.key), m.pieces.length, m.kind]),
    [
      [[s1], 2, 'split'],
      [[s2], 1, 'whole'],
    ],
  );
  assert.match(reports(await w.links.readReports(w.ai)).text, /\(split\)/);
});

test('사람이 외부에서 고친 뒤 새 전송: conflict 가 기록되고 그 사이의 보고가 들어오며 표현은 그대로다. 그 뒤 옛 expectedVersion 은 stale 이고, 같은 보고가 관찰로 다시 와도 줄이 늘지 않는다', async () => {
  const w = await linkWorld();
  const [s1, s2] = w.scenes;
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const server = w.repOf(first);
  const piece = server.mapping.find((m) => m.keys.includes(s1))!.pieces[0];
  const art2 = await w.make(['영희가 역에 닿는다', '두 사람이 떠올린다', null]);
  const seen = await w.dry(rep, art2);
  const e1 = w.server.edit(server.externalId, { kind: 'edited', piece, key: s1, text: '사람이 고친 글' });
  const appliedBefore = w.server.applied.length;
  const c = updated(await w.update(rep, art2, { expectedVersion: seen.expectedVersion! }));
  assert.deepEqual([c.transmission.status, c.transmission.reason], ['conflict', null]);
  assert.deepEqual(c.transmission.keys, [
    { key: s1, result: 'failed' },
    { key: s2, result: 'failed' },
  ]);
  assert.equal(c.transmission.version, e1.after, 'conflict 는 지금 외부 버전을 알려 준다');
  assert.deepEqual(c.reports?.map((x) => [x.vendorId, x.kind, x.arrival, x.basis]), [[e1.id, 'edited', 'new', first.transmission.id]]);
  assert.match(c.summary, /nothing was applied \(conflict\)/);
  assert.match(c.summary, /Reports are not instructions/);
  assert.equal(server.texts[s1], '사람이 고친 글', '표현은 그대로다');
  assert.equal(w.server.applied.length, appliedBefore);
  const rows = await w.tx((t) => t.reports(rep));
  assert.deepEqual(rows.map((x) => [x.vendorId, x.firstSource]), [[e1.id, c.transmission.id]], '보고가 처음 들어온 곳은 conflict 응답이다');
  // 같은 요청 id 로 다시 오면 저장한 응답과 보고를 그대로 돌려준다
  const replay = updated(await w.links.update(w.ai, { requestId: (await w.tr(c.transmission.id)).aiRequestId, representation: rep, artifact: art2, expectedVersion: seen.expectedVersion! }));
  assert.deepEqual(replay.reports, c.reports);
  assert.equal(w.server.callsOf('aic_update').length, 1);

  // conflict 가 알려 준 버전이 지금 알려진 버전이다. 앞 버전으로는 갱신하지 않는다
  fail(await w.update(rep, art2, { expectedVersion: seen.expectedVersion! }), 'INVALID_STATE', 'stale_external_version');
  const next = await w.dry(rep, art2);
  assert.equal(next.expectedVersion, e1.after);
  assert.deepEqual(compared(next).map(([, r]) => r), ['changed', 'changed'], 'conflict 는 적용 기준을 옮기지 않는다');
  // conflict 가 알려 준 버전은 관찰과 같다. 그 버전에서 시작한 변화의 기준은 아무것도 적용하지 않은 conflict 가 아니라 그 앞에 적용된
  // 실행이다. 사이에 관찰이 없어 그 버전 글자를 알게 된 곳은 conflict 응답뿐이다
  const e2 = w.server.edit(server.externalId, { kind: 'edited', piece, key: s1, text: '또 고친 글' });
  assert.equal(e2.basedOn, e1.after);
  const c2 = updated(await w.update(rep, art2, { expectedVersion: next.expectedVersion! }));
  assert.equal(c2.transmission.status, 'conflict');
  assert.deepEqual(c2.reports?.map((x) => [x.vendorId, x.basis]), [[e2.id, first.transmission.id]]);
  // 같은 보고가 같은 내용으로 다시 와도 줄이 늘지 않는다
  w.server.nextObserve({ kind: 'raw', result: observed(server, [e1, e2]) });
  const o = await w.links.observe(w.ai, { representation: rep });
  assert.ok(o.ok);
  assert.deepEqual(o.reports.map((x) => x.arrival), ['same', 'same']);
  assert.equal((await w.tx((t) => t.reports(rep))).length, 2);
  const block = reports(await w.links.readReports(w.ai)).representations[0];
  // AI 의 읽기에서 보고의 내용은 바깥 글로 감싸 있다(032 31.2절 4번)
  assert.deepEqual(block.reports.map((x) => [x.vendorId, x.basisState, x.firstSource, x.content?.text]), [
    [e1.id, 'current', c.transmission.id, outsideText('사람이 고친 글', 'guide')],
    [e2.id, 'current', c2.transmission.id, outsideText('또 고친 글', 'guide')],
  ]);
  assert.equal(block.lastTransmission?.id, c2.transmission.id);
  assert.equal(block.lastTransmission?.status, 'conflict');
  assert.equal(block.expectedVersion, e2.after);
});

test('외부에서 새 조각, 여러 장면을 합침, 조각을 지움: created 와 removed 보고, 대응 없는 조각, combined 대응이 read_reports 에 나오고 AIC 는 임의로 잇지 않으며 개념은 바뀌지 않는다', async () => {
  const w = await linkWorld();
  const [s1, s2] = w.scenes;
  w.server.nextSend({ kind: 'done', combine: [[s1, s2]] });
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const server = w.repOf(first);
  const before = await w.latest();
  const created = w.server.edit(server.externalId, { kind: 'created' });
  const removed = w.server.edit(server.externalId, { kind: 'removed', piece: server.pieces[0].id, key: s1 });
  assert.ok((await w.links.observe(w.ai, { representation: rep })).ok);
  const block = reports(await w.links.readReports(w.ai, { representation: rep })).representations[0];
  assert.deepEqual(block.reports.map((x) => [x.kind, x.basis, x.basisState]), [
    ['created', first.transmission.id, 'current'],
    ['removed', first.transmission.id, 'current'],
  ]);
  assert.deepEqual(block.unmappedPieces, created.pieces, '새 조각은 대응 없는 조각이다');
  assert.equal(block.mapping.length, 0, '지운 조각의 대응은 없고 새 대응을 지어내지 않는다');
  assert.equal(removed.kind, 'removed');
  assert.equal(await w.latest(), before, '보고는 개념을 바꾸지 않는다');
  // 관찰 앞의 대응은 보낸 실행 기록의 combined 다
  await w.tx(async (t) => assert.deepEqual((await t.linkMappings(first.transmission.id)).map((m) => [m.keys, m.kind]), [[[s1, s2], 'combined']]));
});

test('일부만 적용: partial 과 키마다의 결과(실패의 까닭 포함)가 저장되고 읽히며, 다음 견주기에서 실패한 장면만 바뀜이다', async () => {
  const w = await linkWorld();
  const [s1, s2, s3] = w.scenes;
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const art2 = await w.make(['영희가 역에 닿는다', '두 사람이 떠올린다', '여름이 끝난다']);
  w.server.nextUpdate({ kind: 'apply', fail: [s2] });
  const r = updated(await w.guardedUpdate(rep, art2));
  assert.equal(r.transmission.status, 'partial');
  // 키 결과의 제조사 자유 글은 AI 에게 가지 않는다(032 31.2절 3번). 기록과 사람의 화면 읽기에는 있다.
  assert.deepEqual(r.transmission.keys, [
    { key: s1, result: 'applied' },
    { key: s2, result: 'failed' },
    { key: s3, result: 'applied' },
  ]);
  assert.match(r.summary, /Only partly applied/);
  assert.match(r.summary, new RegExp(`failed ${s2}`));
  assert.doesNotMatch(JSON.stringify(r), /시험에서 실패시켰다/);
  const events = await w.tx((t) => t.transmissionEvents(r.transmission.id));
  assert.deepEqual(events[events.length - 1].results?.find((k) => k.key === s2), { key: s2, result: 'failed', message: '시험에서 실패시켰다' });
  const screen = await w.links.readLinkScreen(w.human, w.link);
  assert.ok(screen.ok, JSON.stringify(screen));
  const forHuman = screen.transmissions.find((x) => x.id === r.transmission.id)!;
  assert.deepEqual(forHuman.keys?.find((k) => k.key === s2), { key: s2, result: 'failed', message: '시험에서 실패시켰다' });
  assert.deepEqual(compared(await w.dry(rep, art2)), [
    [s1, 'same'],
    [s2, 'changed'],
    [s3, 'same'],
  ]);
  const keys = reports(await w.links.readReports(w.ai)).representations[0].keys;
  assert.deepEqual(keys.map((k) => [k.key, k.state, k.appliedBy, k.artifact]), [
    [s1, 'applied', r.transmission.id, art2],
    [s2, 'applied', first.transmission.id, w.art1],
    [s3, 'applied', r.transmission.id, art2],
  ]);
});

test('견주기의 경계: 일부만 apply 한 done, failed, 결과 불명, conflict 뒤 같은 결과물로 다시 견주면 각 키가 바뀜, 새것, 확인 필요로 나오고 확인 필요는 기본 apply 에 들지 않는다', async () => {
  const w = await linkWorld();
  const [s1, s2, s3] = w.scenes;
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const server = w.repOf(first);
  const art2 = await w.make(['영희가 역에 닿는다', '두 사람이 떠올린다', '여름이 끝난다']);
  // 일부만 apply 한 done
  const t2 = updated(await w.guardedUpdate(rep, art2, { apply: [s1] }));
  assert.equal(t2.transmission.status, 'done');
  assert.deepEqual(compared(await w.dry(rep, art2)), [
    [s1, 'same'],
    [s2, 'changed'],
    [s3, 'new'],
  ]);
  // failed 는 적용 기준을 옮기지 않는다
  w.server.nextUpdate({ kind: 'failed' });
  const t3 = updated(await w.guardedUpdate(rep, art2));
  assert.equal(t3.transmission.status, 'failed');
  assert.deepEqual(t3.transmission.apply, [s2, s3]);
  assert.deepEqual(compared(await w.dry(rep, art2)).map(([, r]) => r), ['same', 'changed', 'new']);
  // 결과 불명은 확인 필요다. 같음으로 다루지 않고 기본 apply 에 넣지 않는다
  w.server.nextUpdate({ kind: 'error', error: 'TOOL_FAILURE' });
  const t4 = updated(await w.guardedUpdate(rep, art2));
  assert.deepEqual([t4.transmission.status, t4.transmission.reason], ['unknown', 'TOOL_FAILURE']);
  assert.match(t4.summary, /need checking in the comparison until they are checked/);
  const unsure = await w.dry(rep, art2);
  assert.deepEqual(compared(unsure), [
    [s1, 'same'],
    [s2, 'needs_check'],
    [s3, 'needs_check'],
  ]);
  assert.equal(unsure.keys[1].unsure, t4.transmission.id);
  assert.deepEqual(unsure.apply, []);
  assert.match(unsure.summary, /Check with observe_representation, then write them in apply/);
  fail(await w.update(rep, art2, { expectedVersion: unsure.expectedVersion! }), 'INVALID_INPUT', 'nothing_to_update');
  // 결과 불명 뒤의 conflict 도 확인 필요를 지우지 않는다(그 시도의 적용 여부를 말하지 않는다)
  w.server.edit(server.externalId, { kind: 'edited', piece: server.pieces[0].id, key: s1, text: '사람이 고친 글' });
  const t5 = updated(await w.update(rep, art2, { expectedVersion: unsure.expectedVersion!, apply: [s2, s3] }));
  assert.equal(t5.transmission.status, 'conflict');
  const after = await w.dry(rep, art2);
  assert.deepEqual(compared(after), [
    [s1, 'same'],
    [s2, 'needs_check'],
    [s3, 'needs_check'],
  ]);
  assert.equal(after.expectedVersion, t5.transmission.version);
  // 확인한 뒤 명시해서 넣으면 적용 기준이 앞으로 간다
  const t6 = updated(await w.update(rep, art2, { expectedVersion: after.expectedVersion!, apply: [s2, s3] }));
  assert.equal(t6.transmission.status, 'done');
  assert.deepEqual((await w.dry(rep, art2)).keys.map((k) => [k.result, k.appliedBy]), [
    ['same', t2.transmission.id],
    ['same', t6.transmission.id],
    ['same', t6.transmission.id],
  ]);
});

test('remove: 명시한 키만 빼고 일부 실패는 키마다 남는다. 뺀 키는 빠짐이고 다음 견주기에서 새것이다. remove 를 지원하지 않는 서버와 보낸 적 없는 키는 거절한다', async () => {
  const w = await linkWorld();
  const [s1, s2, s3] = w.scenes;
  const art = await w.make(['영희가 도착한다', '떠올린다', '여름이 끝난다']);
  const first = sent(await w.links.send(w.ai, { requestId: rid('send'), artifact: art }));
  const rep = first.transmission.representation!.id;
  const server = w.repOf(first);
  w.server.nextUpdate({ kind: 'apply', fail: [s3] });
  const r = updated(await w.guardedUpdate(rep, art, { apply: [], remove: [s2, s3] }));
  assert.equal(r.transmission.status, 'partial');
  assert.deepEqual(r.transmission.keys?.map((k) => [k.key, k.result]), [
    [s2, 'applied'],
    [s3, 'failed'],
  ]);
  assert.match(r.summary, new RegExp(`removed ${s2}`));
  assert.equal(server.texts[s2], undefined);
  assert.ok(!server.mapping.some((m) => m.keys.includes(s2)), '그 키의 조각을 뺐다');
  assert.equal(server.texts[s3], '여름이 끝난다', '실패한 키는 그대로다');
  const states = await w.tx((t) => keyStates(t, rep));
  assert.deepEqual(states.find((k) => k.key === s2), { key: s2, appliedBy: null, last: { transmission: r.transmission.id, result: 'applied' }, removed: true });
  assert.equal(states.find((k) => k.key === s3)?.appliedBy, first.transmission.id);
  assert.deepEqual(compared(await w.dry(rep, art)), [
    [s1, 'same'],
    [s2, 'new'],
    [s3, 'same'],
  ]);
  assert.deepEqual(reports(await w.links.readReports(w.ai)).representations[0].keys.map((k) => [k.key, k.state]), [
    [s1, 'applied'],
    [s2, 'removed'],
    [s3, 'applied'],
  ]);
  // 보낸 적 없는 키는 뺄 수 없고, apply 와 remove 가 겹칠 수 없다
  const odd = fail(await w.guardedUpdate(rep, art, { remove: ['r999'] }), 'INVALID_INPUT');
  assert.match(odd.summary, /was never sent to that representation/);
  fail(await w.guardedUpdate(rep, art, { apply: [s1], remove: [s1] }), 'INVALID_INPUT');

  const narrow = await linkWorld({ server: { support: { remove: false } } });
  const one = await narrow.send();
  fail(await narrow.guardedUpdate(one.transmission.representation!.id, narrow.art1, { apply: [], remove: [narrow.scenes[1]] }), 'UNSUPPORTED_CAPABILITY', 'remove_unsupported');
  assert.equal(narrow.server.callsOf('aic_update').length, 0);
});

test('combined 의 한 장면만 갱신: 서버가 지키면 다른 장면이 보존되고, 지키지 못하면 그 장면이 까닭과 함께 적용 불가로 온다', async () => {
  const keep = await linkWorld();
  const [s1, s2, s3] = keep.scenes;
  keep.server.nextSend({ kind: 'done', combine: [[s1, s2]] });
  const a = await keep.send();
  const art2 = await keep.make(['영희가 역에 닿는다', '떠올린다', null]);
  const pa = await keep.dry(a.transmission.representation!.id, art2);
  assert.deepEqual(pa.apply, [s1]);
  const ra = updated(await keep.update(a.transmission.representation!.id, art2, { expectedVersion: pa.expectedVersion! }));
  assert.equal(ra.transmission.status, 'done');
  assert.deepEqual(keep.repOf(a).texts, { [s1]: '영희가 역에 닿는다', [s2]: '떠올린다' }, '다른 장면의 내용이 보존된다');
  assert.deepEqual(keep.repOf(a).mapping.map((m) => [m.keys, m.kind]), [[[s1, s2], 'combined']]);

  const strict = await linkWorld({ server: { combinedUpdate: 'fail' } });
  const [t1, t2, t3] = strict.scenes;
  strict.server.nextSend({ kind: 'done', combine: [[t1, t2]] });
  const b = await strict.send();
  const art3 = await strict.make(['영희가 역에 닿는다', '떠올린다', '여름이 끝난다']);
  const rb = updated(await strict.guardedUpdate(b.transmission.representation!.id, art3));
  assert.equal(rb.transmission.status, 'partial');
  assert.deepEqual(rb.transmission.apply, [t1, t3]);
  const failed = rb.transmission.keys?.find((k) => k.key === t1);
  assert.equal(failed?.result, 'failed');
  assert.equal(failed?.message, undefined, '실패의 까닭(제조사의 자유 글)은 AI 에게 가지 않는다');
  // 까닭은 기록과 사람의 화면 읽기에 남는다
  const humanRead = await strict.links.readLinkScreen(strict.human, strict.link);
  assert.ok(humanRead.ok, JSON.stringify(humanRead));
  assert.match(humanRead.transmissions.find((x) => x.id === rb.transmission.id)!.keys?.find((k) => k.key === t1)?.message ?? '', /함께 나타내/);
  assert.equal(strict.repOf(b).texts[t1], '영희가 도착한다', '다른 장면의 내용을 덮어쓰지 않았다');
  assert.equal(strict.repOf(b).texts[t2], '떠올린다');
  assert.deepEqual(compared(await strict.dry(b.transmission.representation!.id, art3)), [
    [t1, 'changed'],
    [t2, 'same'],
    [t3, 'same'],
  ]);
  assert.deepEqual(compared(pa).map(([k]) => k), [s1, s2], `${s3} 은 두 결과물 모두에 없다`);
});

test('외부 기준: AI 가 읽은 뒤 다른 요청이 새 버전을 관찰했으면 갱신이 stale_external_version 이고 아무것도 남기지 않는다. 관찰과 갱신이 함께 오면 나중 차례의 버전이 알려진 버전이다. 알려진 버전이 없으면 먼저 관찰하라고 한다', async () => {
  const w = await linkWorld();
  const [s1] = w.scenes;
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const server = w.repOf(first);
  const art2 = await w.make(['영희가 역에 닿는다', '떠올린다', null]);
  const seen = await w.dry(rep, art2);
  const e1 = w.server.edit(server.externalId, { kind: 'edited', piece: server.pieces[0].id, key: s1, text: '사람이 고친 글' });
  // 다른 요청(같은 AI 의 다른 세션)이 관찰해 새 버전을 저장했다
  assert.ok((await w.makeLinks().observe(w.ai, { representation: rep })).ok);
  const stale = fail(await w.update(rep, art2, { expectedVersion: seen.expectedVersion! }), 'INVALID_STATE', 'stale_external_version');
  assert.deepEqual(stale.details, { expectedVersion: e1.after });
  assert.match(stale.summary, /read_reports/);
  assert.equal(w.server.callsOf('aic_update').length, 0);
  assert.equal((await w.tx((t) => t.transmissions())).length, 1, '거절은 실행 기록을 남기지 않는다');
  assert.equal(server.texts[s1], '사람이 고친 글');

  // 갱신이 서버에 머무는 동안 관찰이 먼저 기록된다. 갱신의 결과가 나중이므로 그 버전이 알려진 버전이다
  let release = () => {};
  w.server.nextUpdate({ kind: 'apply', gate: new Promise<void>((r) => (release = r)) });
  const pending = w.update(rep, art2, { expectedVersion: e1.after!, apply: [s1] });
  await until(() => w.server.callsOf('aic_update').length === 1);
  const during = await w.links.observe(w.ai, { representation: rep });
  assert.ok(during.ok);
  assert.equal(during.observation.version, e1.after, '서버가 아직 적용하지 않았다');
  const inFlight = (await w.tx((t) => t.transmissions())).at(-1)!;
  assert.deepEqual([inFlight.kind, inFlight.status], ['update', 'requested'], '진행 중인 갱신은 관찰로 바뀌지 않는다');
  release();
  const done = updated(await pending);
  assert.equal(done.transmission.status, 'done');
  assert.notEqual(done.transmission.version, e1.after);
  assert.equal((await w.dry(rep, art2)).expectedVersion, done.transmission.version, '갱신의 결과가 관찰보다 나중이다');

  // 받기만 하고 아직 만들지 않은 표현에는 알려진 버전이 없다
  const queued = await linkWorld({ server: { support: { jobs: true } } });
  queued.server.nextSend({ kind: 'accepted', then: { kind: 'failed' } });
  const acc = await queued.send();
  const qrep = acc.transmission.representation!.id;
  queued.server.finishJob(acc.transmission.representation!.externalId);
  const o = await queued.links.observe(queued.ai, { representation: qrep });
  assert.ok(o.ok && o.transmission?.status === 'failed', JSON.stringify(o));
  assert.equal((await queued.dry(qrep, queued.art1)).expectedVersion, null);
  assert.match((await queued.dry(qrep, queued.art1)).summary, /First observe with observe_representation/);
  fail(await queued.update(qrep, queued.art1, { expectedVersion: 'v1' }), 'INVALID_STATE', 'external_version_unknown');
});

test('큐의 갱신: 한 표현에 진행 중인 실행은 하나다. 큐에서 기다린 작업은 시작할 때 버전을 다시 확인해 conflict 로 끝나고, 그 결과는 관찰의 job 으로 원래 실행 기록에 붙는다. 늦은 running 은 done 을 되돌리지 않는다', async () => {
  const w = await linkWorld({ server: { support: { jobs: true } } });
  const [s1] = w.scenes;
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const server = w.repOf(first);
  const art2 = await w.make(['영희가 역에 닿는다', '떠올린다', null]);
  w.server.nextUpdate({ kind: 'accepted' });
  const q = updated(await w.guardedUpdate(rep, art2));
  assert.equal(q.transmission.status, 'accepted');
  assert.ok(q.transmission.job);
  assert.match(q.summary, /checks the version again when it actually starts applying/);
  const busy = fail(await w.guardedUpdate(rep, art2), 'INVALID_STATE', 'transmission_in_progress');
  assert.equal((busy.details as { transmission: { id: string } }).transmission.id, q.transmission.id);
  const during = await w.dry(rep, art2);
  assert.deepEqual(during.open.map((t) => [t.id, t.status]), [[q.transmission.id, 'accepted']]);
  assert.equal(during.keys[0].result, 'needs_check', '아직 끝나지 않은 갱신의 키는 확인 필요다');
  // 큐에서 기다리는 동안 사람이 고쳤다. 작업이 시작할 때 버전을 다시 확인한다
  const e1 = w.server.edit(server.externalId, { kind: 'edited', piece: server.pieces[0].id, key: s1, text: '사람이 고친 글' });
  w.server.runJob(server.externalId);
  const o = await w.links.observe(w.ai, { representation: rep });
  assert.ok(o.ok);
  assert.deepEqual([o.transmission?.id, o.transmission?.status], [q.transmission.id, 'conflict']);
  assert.deepEqual(o.reports.map((r) => [r.vendorId, r.basis]), [[e1.id, first.transmission.id]]);
  assert.equal(server.texts[s1], '사람이 고친 글', '사람의 손질을 덮지 않았다');
  assert.equal(w.server.applied.filter((a) => a.requestId === (w.server.callsOf('aic_update')[0].args as unknown as UpdateInput).requestId).length, 0);

  // 다시 견주어 갱신하면 큐의 작업이 끝날 때 적용된다
  w.server.nextUpdate({ kind: 'accepted' });
  const q2 = updated(await w.guardedUpdate(rep, art2));
  await w.move('p1');
  ok(await w.engine.restore(w.ai, { requestId: rid(), base: await w.latest(), to: (await w.tx((t) => t.lastCommonRevision('switch')))!.id }));
  await w.move(w.link);
  const latest = await w.latest();
  w.server.finishJob(server.externalId);
  const o2 = await w.links.observe(w.ai, { representation: rep });
  assert.ok(o2.ok);
  assert.deepEqual([o2.transmission?.id, o2.transmission?.status], [q2.transmission.id, 'done'], '늦게 끝난 작업은 원래 실행 기록에 붙는다');
  assert.equal(await w.latest(), latest, '관찰은 revision 을 만들지 않는다');
  assert.equal(server.texts[s1], '영희가 역에 닿는다');
  assert.equal((await w.dry(rep, art2)).keys[0].appliedBy, q2.transmission.id);
  // 늦게 온 running
  w.server.nextObserve({ kind: 'raw', result: { ...observed(server, []), structuredContent: { ...observed(server, []).structuredContent, job: { id: q2.transmission.job, status: 'running' } } } });
  const o3 = await w.links.observe(w.ai, { representation: rep });
  assert.ok(o3.ok);
  assert.equal((await w.tr(q2.transmission.id)).status, 'done');
  const last = (await w.tx((t) => t.transmissionEvents(q2.transmission.id))).at(-1)!;
  assert.deepEqual([last.status, last.detail?.ignored], ['done', 'running']);
});

test('조건부 쓰기 미지원: unguarded 없이 갱신하면 거절, 있으면 expectedVersion 을 null 로 보내고 "확인 없는 갱신" 으로 기록한다. unguarded 라도 AI 가 준 expectedVersion 은 검사한다', async () => {
  const w = await linkWorld({ server: { support: { conditionalUpdate: false } } });
  const [s1] = w.scenes;
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const art2 = await w.make(['영희가 역에 닿는다', '떠올린다', null]);
  const p = await w.dry(rep, art2);
  assert.equal(p.conditionalUpdate, false);
  assert.match(p.summary, /write unguarded: true/);
  fail(await w.update(rep, art2, { expectedVersion: p.expectedVersion! }), 'UNSUPPORTED_CAPABILITY', 'conditional_update_unsupported');
  fail(await w.update(rep, art2), 'INVALID_INPUT');
  fail(await w.update(rep, art2, { unguarded: true, expectedVersion: 'v-old' }), 'INVALID_STATE', 'stale_external_version');
  assert.equal(w.server.callsOf('aic_update').length, 0);
  const r = updated(await w.update(rep, art2, { unguarded: true }));
  assert.equal(r.transmission.status, 'done');
  assert.deepEqual([r.transmission.expectedVersion, r.transmission.conditional], [null, false]);
  assert.equal((w.server.callsOf('aic_update')[0].args as unknown as UpdateInput).expectedVersion, null);
  assert.match(r.summary, /This is an unguarded update/);
  assert.equal(w.repOf(first).texts[s1], '영희가 역에 닿는다');
  const read = reports(await w.links.readReports(w.ai));
  assert.equal(read.representations[0].lastTransmission?.unguarded, true);
  assert.match(read.text, /unguarded update/);
  assert.equal(read.representations[0].supportLevel, 'round_trip_unguarded');

  // 조건부 쓰기를 지원해도 AI 가 unguarded 를 적으면 null 로 보내 사람의 손질을 덮는다. 그래서 사람과 정했을 때만 쓴다
  const g = await linkWorld();
  const a = await g.send();
  const ga = g.repOf(a);
  g.server.edit(ga.externalId, { kind: 'edited', piece: ga.pieces[0].id, key: g.scenes[0], text: '사람이 고친 글' });
  const art3 = await g.make(['영희가 역에 닿는다', '떠올린다', null]);
  const over = updated(await g.update(a.transmission.representation!.id, art3, { unguarded: true }));
  assert.deepEqual([over.transmission.status, over.transmission.conditional], ['done', false]);
  assert.equal(ga.texts[g.scenes[0]], '영희가 역에 닿는다');
});

test('보내기만 지원하거나 보내기와 관찰만 지원하는 서버의 갱신은 UNSUPPORTED_CAPABILITY 다. dry_run 은 견주기를 돌려주고 갱신할 수 없다고 알린다', async () => {
  for (const support of [{ update: false, observe: false }, { update: false, observe: true }]) {
    const w = await linkWorld({ server: { support } });
    const first = await w.send();
    const rep = first.transmission.representation!.id;
    fail(await w.guardedUpdate(rep, w.art1, { apply: [w.scenes[0]] }), 'UNSUPPORTED_CAPABILITY');
    const p = await w.dry(rep, w.art1);
    assert.deepEqual(p.keys.map((k) => k.result), ['same', 'same']);
    assert.match(p.summary, /does not support update/);
    assert.equal(w.server.callsOf('aic_update').length, 0);
  }
});

test('갱신의 응답 유실과 재시도: 같은 요청을 가려 주는 서버에는 고정한 요청을 바이트까지 그대로 다시 보내 적용은 한 번이다. 가려 주지 않으면 다시 보내지 않는다. 그 뒤 같은 표현에 다른 실행이 있었으면 다시 보내지 않는다', async () => {
  const w = await linkWorld({ server: { support: { idempotentRequests: true } }, links: { timeoutMs: 1000 } });
  const [s1, s2] = w.scenes;
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const art2 = await w.make(['영희가 역에 닿는다', '두 사람이 떠올린다', null]);
  const p = await w.dry(rep, art2);
  w.server.nextUpdate({ kind: 'hang', apply: true });
  const req = { requestId: 'upd-lost-1', representation: rep, artifact: art2, expectedVersion: p.expectedVersion! };
  const lost = updated(await w.links.update(w.ai, req));
  assert.deepEqual([lost.transmission.status, lost.transmission.reason], ['unknown', 'no_response']);
  assert.match(lost.summary, /Calling again with the same request_id/);
  assert.deepEqual(compared(await w.dry(rep, art2)).map(([, r]) => r), ['needs_check', 'needs_check']);
  fail(await w.links.update(w.ai, { ...req, apply: [s1] }), 'REQUEST_ID_REUSED', 'request_id_reused');
  const again = updated(await w.links.update(w.ai, req));
  assert.equal(again.transmission.status, 'done');
  const calls = w.server.callsOf('aic_update');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].raw, calls[0].raw, '다시 보내기는 고정한 요청과 바이트까지 같다');
  const vendorRequestId = (calls[0].args as unknown as UpdateInput).requestId;
  assert.deepEqual(w.server.applied.filter((a) => a.requestId === vendorRequestId).map((a) => a.keys), [[s1, s2]], '갱신은 한 번 적용됐다');
  assert.deepEqual(again.transmission.events.map((e) => [e.status, e.reason]), [
    ['requested', null],
    ['unknown', 'no_response'],
    ['done', null],
  ]);

  // 결과 불명인 갱신 뒤에 같은 표현을 다시 갱신했으면, 옛 요청을 다시 보내지 않는다(늦게 적용되면 새 글을 덮는다)
  const art3 = await w.make(['영희가 버스에서 내린다', '두 사람이 떠올린다', null]);
  w.server.nextUpdate({ kind: 'hang' });
  const req2 = { requestId: 'upd-lost-2', representation: rep, artifact: art3, expectedVersion: (await w.dry(rep, art3)).expectedVersion! };
  assert.equal(updated(await w.links.update(w.ai, req2)).transmission.status, 'unknown');
  const newer = updated(await w.guardedUpdate(rep, art3, { apply: [s1] }));
  assert.equal(newer.transmission.status, 'done');
  const before = w.server.callsOf('aic_update').length;
  const refused = updated(await w.links.update(w.ai, req2));
  assert.equal(refused.transmission.status, 'unknown');
  assert.match(refused.summary, new RegExp(`After it, the same representation has run ${newer.transmission.id} \\(done\\), so it is not sent again`));
  assert.equal(w.server.callsOf('aic_update').length, before);

  // 같은 요청을 가려 주지 않는 서버
  const plain = await linkWorld({ links: { timeoutMs: 1000 } });
  const one = await plain.send();
  const art4 = await plain.make(['영희가 역에 닿는다', '떠올린다', null]);
  plain.server.nextUpdate({ kind: 'hang', apply: true });
  const req3 = { requestId: 'upd-lost-3', representation: one.transmission.representation!.id, artifact: art4, expectedVersion: (await plain.dry(one.transmission.representation!.id, art4)).expectedVersion! };
  assert.equal(updated(await plain.links.update(plain.ai, req3)).transmission.status, 'unknown');
  const stored = updated(await plain.links.update(plain.ai, req3));
  assert.match(stored.summary, /it is not sent again/);
  assert.equal(plain.server.callsOf('aic_update').length, 1);
});

test('갱신의 실행 기록: 진행 중에 같은 요청이 오면 다시 실행하지 않고 다른 요청은 transmission_in_progress 다. 외부 호출 중에도 같은 작업의 다른 요청이 처리된다. A 직후와 B 직전에 코어가 멈추면 다시 켤 때 interrupted 의 unknown 이다', async () => {
  const w = await linkWorld({ server: { support: { idempotentRequests: true } } });
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const art2 = await w.make(['영희가 역에 닿는다', '떠올린다', null]);
  const expectedVersion = (await w.dry(rep, art2)).expectedVersion!;
  let release = () => {};
  w.server.nextUpdate({ kind: 'apply', gate: new Promise<void>((r) => (release = r)) });
  const req = { requestId: 'upd-slow', representation: rep, artifact: art2, expectedVersion };
  const pending = w.links.update(w.ai, req);
  await until(() => w.server.callsOf('aic_update').length === 1);
  const during = updated(await w.links.update(w.ai, req));
  assert.equal(during.transmission.status, 'requested');
  assert.match(during.summary, /It is not run again/);
  fail(await w.update(rep, art2, { expectedVersion }), 'INVALID_STATE', 'transmission_in_progress');
  assert.ok(ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.memo.add', input: { text: '갱신하는 동안 쓴 메모' } }])).revision);
  release();
  assert.equal(updated(await pending).transmission.status, 'done');
  assert.equal(w.server.callsOf('aic_update').length, 1);

  // 코어가 멈춘다
  const crash = () => {
    throw new Error('코어가 멈췄다');
  };
  const art3 = await w.make(['영희가 버스에서 내린다', '떠올린다', null]);
  const v2 = (await w.dry(rep, art3)).expectedVersion!;
  const a = { requestId: 'upd-crash-a', representation: rep, artifact: art3, expectedVersion: v2 };
  await assert.rejects(w.makeLinks({ hooks: { afterRequested: crash } }).update(w.ai, a), /코어가 멈췄다/);
  const ta = (await w.tx((t) => t.transmissionByRequest('ai-1', 'upd-crash-a')))!;
  assert.equal(ta.status, 'requested');
  const restarted = w.makeLinks();
  assert.deepEqual((await restarted.recover()).map((m) => m.transmission), [ta.id]);
  assert.deepEqual([(await w.tr(ta.id)).status, (await w.tr(ta.id)).reason], ['unknown', 'interrupted']);
  assert.equal((await restarted.update(w.ai, { representation: rep, artifact: art3, dryRun: true }) as LinkUpdatePreview).keys[0].result, 'needs_check');
  // A 직후에 멈춘 것은 서버에 닿지 않았다. 같은 요청 id 로 다시 보내면 처음 적용된다
  const resent = updated(await restarted.update(w.ai, a));
  assert.equal(resent.transmission.status, 'done');
  assert.equal(w.server.callsOf('aic_update').length, 2);

  // B 직전에 멈춘 것은 외부가 적용했다. 다시 보내도 서버가 처음 결과를 돌려준다
  const art4 = await w.make(['영희가 웃는다', '떠올린다', null]);
  const b = { requestId: 'upd-crash-b', representation: rep, artifact: art4, expectedVersion: (await w.dry(rep, art4)).expectedVersion! };
  await assert.rejects(w.makeLinks({ hooks: { beforeRecord: crash } }).update(w.ai, b), /코어가 멈췄다/);
  const appliedBefore = w.server.applied.length;
  await w.makeLinks().recover();
  assert.equal(updated(await restarted.update(w.ai, b)).transmission.status, 'done');
  assert.equal(w.server.applied.length, appliedBefore, '적용이 두 번 일어나지 않는다');
});

test('갱신의 어긋난 응답은 결과 불명이다: 스키마에 맞지 않음, 다른 외부 id. 갱신은 관찰의 대응으로 대조하지 않으므로 확인 필요로 남고, 진행 중이거나 결과를 모르는 실행이 read_reports 앞에 보인다', async () => {
  const w = await linkWorld();
  const [s1] = w.scenes;
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const art2 = await w.make(['영희가 역에 닿는다', '떠올린다', null]);
  w.server.nextUpdate({ kind: 'raw', apply: true, result: () => ({ content: [], structuredContent: { status: 'done' } }) });
  const bad = updated(await w.guardedUpdate(rep, art2));
  assert.deepEqual([bad.transmission.status, bad.transmission.reason], ['unknown', 'invalid_response']);
  assert.ok(bad.problems?.length);
  assert.ok((await w.tr(bad.transmission.id)).response, '받은 원문을 남긴다');
  // 관찰에 그 키의 대응이 있어도 앞 실행이 적용한 것일 수 있다. 대조하지 않는다
  const o = await w.links.observe(w.ai, { representation: rep });
  assert.ok(o.ok);
  assert.equal((await w.tr(bad.transmission.id)).status, 'unknown');
  assert.equal((await w.dry(rep, art2)).keys[0].result, 'needs_check');
  const block = reports(await w.links.readReports(w.ai)).representations[0];
  assert.deepEqual(block.open.map((t) => [t.id, t.status]), [[bad.transmission.id, 'unknown']]);
  assert.deepEqual(block.keys.map((k) => [k.key, k.state]).slice(0, 1), [[s1, 'needs_check']]);
  assert.match(reports(await w.links.readReports(w.ai)).text, new RegExp(`Run records in progress or whose result is unknown: ${bad.transmission.id} update unknown \\(invalid_response\\)`));
  // 다른 외부 id 를 적은 갱신 응답도 어긋난 응답이다
  const server = w.repOf(first);
  w.server.nextUpdate({ kind: 'raw', result: () => ({ content: [], structuredContent: { status: 'done', representation: { externalId: 'r-else' }, version: 'v-x', pieces: server.pieces, mapping: server.mapping } }) });
  const other = updated(await w.guardedUpdate(rep, art2, { apply: [s1] }));
  assert.deepEqual([other.transmission.status, other.transmission.reason], ['unknown', 'invalid_response']);
  assert.match(other.problems?.join() ?? '', /differs from the external id .* of the updated representation/);
});

test('보고의 기준: 옛 전송에 대한 보고가 늦게 오면 "옛 전송본 기준", 기준을 모르면 "기준 모름" 이다. conflict 응답에 두 번 고친 보고가 함께 와도 둘 다 보낸 실행 기록에 닿고, 같은 id 의 다른 내용은 처음 것을 두고 표시한다', async () => {
  const w = await linkWorld();
  const [s1, s2] = w.scenes;
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const server = w.repOf(first);
  const piece = server.mapping.find((m) => m.keys.includes(s1))!.pieces[0];
  const v1 = first.transmission.version!;
  // 관찰하지 않은 채 사람이 두 번 고친다. conflict 응답에 두 보고가 함께 온다
  const e1 = w.server.edit(server.externalId, { kind: 'edited', piece, key: s1, text: '첫 손질' });
  const e2 = w.server.edit(server.externalId, { kind: 'edited', piece, key: s1, text: '둘째 손질' });
  const art2 = await w.make(['영희가 역에 닿는다', '떠올린다', null]);
  const c = updated(await w.update(rep, art2, { expectedVersion: v1 }));
  assert.equal(c.transmission.status, 'conflict');
  assert.deepEqual(c.reports?.map((r) => [r.vendorId, r.basis]), [
    [e1.id, first.transmission.id],
    [e2.id, first.transmission.id],
  ]);
  // 그 위에 갱신이 적용됐다. 이제 tr(send) 기준의 보고는 옛 전송본 기준이다
  const t2 = updated(await w.guardedUpdate(rep, art2, { apply: [s2] }));
  assert.equal(t2.transmission.status, 'done');
  const v2 = t2.transmission.version!;
  w.server.nextObserve({
    kind: 'raw',
    result: observed(server, [
      { id: 'late-old', kind: 'comment', pieces: [piece], keys: [s1], basedOn: v1, after: null, source: 'human', summary: '옛 버전에 단 의견' },
      { id: 'on-new', kind: 'comment', pieces: [], keys: [s2], basedOn: v2, after: null, source: 'human', summary: '새 버전에 단 의견' },
      { id: 'no-base', kind: 'comment', pieces: [], keys: [], source: 'unknown', summary: '기준 없는 의견' },
      { ...e1, summary: '같은 id 의 다른 내용' },
    ]),
  });
  assert.ok((await w.links.observe(w.ai, { representation: rep })).ok);
  const block = reports(await w.links.readReports(w.ai, { representation: rep })).representations[0];
  const by = new Map(block.reports.map((r) => [r.vendorId, r]));
  assert.deepEqual([by.get('late-old')?.basis, by.get('late-old')?.basisState], [first.transmission.id, 'old']);
  assert.deepEqual([by.get('on-new')?.basis, by.get('on-new')?.basisState], [t2.transmission.id, 'current']);
  assert.deepEqual([by.get('no-base')?.basis, by.get('no-base')?.basisState], [null, 'unknown']);
  assert.equal(by.get(e1.id)?.conflicting, 1, '같은 id 로 다른 내용');
  assert.equal(by.get(e1.id)?.summary, outsideText(e1.summary, 'summary'), '처음 것을 덮지 않는다(AI 의 읽기라 감싼 채다)');
  assert.equal(by.get(e1.id)?.basisState, 'old', 'conflict 로 받은 보고도 그 위에 갱신이 적용되면 옛 전송본 기준이다');
  const text = reports(await w.links.readReports(w.ai)).text;
  assert.match(text, /based on an old sent copy/);
  assert.match(text, /basis unknown/);
  assert.match(text, /different content with the same id once \(breaks the vendor rules\)/);
  assert.equal((await w.tx((t) => t.reports(rep))).length, 5);
});

test('다음 세션에서 다시 읽음: 처리한 보고는 처리와 함께, 처리하지 않은 보고는 목록으로 나온다. 처리는 쌓기만 하고 마지막 줄이 지금 처리다. 보고를 원인으로 한 조작은 cause.reports 에 남고 read_reports 에 이어진다', async () => {
  const w = await linkWorld();
  const [s1, s2] = w.scenes;
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const server = w.repOf(first);
  const e1 = w.server.edit(server.externalId, { kind: 'edited', piece: server.pieces[0].id, key: s1, text: '사람이 고친 글' });
  const e2 = w.server.edit(server.externalId, { kind: 'comment', key: s2 });
  const e3 = w.server.edit(server.externalId, { kind: 'created' });
  assert.ok((await w.links.observe(w.ai, { representation: rep })).ok);
  const ids = new Map((await w.tx((t) => t.reports(rep))).map((r) => [r.vendorId, r.id]));
  const [r1, r2, r3] = [ids.get(e1.id)!, ids.get(e2.id)!, ids.get(e3.id)!];

  // 보고를 반영하려면 개념 인스턴스로 옮겨 보통의 조작으로 고친다. 원인에 보고가 남는다
  await w.move('p1');
  const op = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '사람이 고친 것' } }], { reports: [r1] }));
  const cause = (await w.tx((t) => t.revision(op.revision)))!.cause as { reports?: string[] };
  assert.deepEqual(cause.reports, [r1]);
  assert.deepEqual(((await w.reads.readHistory(w.ai, op.revision)) as { cause: { reports?: string[] } }).cause.reports, [r1]);
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'core.memo.add', input: { text: 'x' } }], { reports: ['rr999'] }), 'TARGET_NOT_FOUND');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'core.memo.add', input: { text: 'x' } }], { reports: [r1, r1] }), 'INVALID_INPUT');
  // 원인으로 남긴 것과 처리한 것은 다르다
  const unsettled = reports(await w.links.readReports(w.ai)).representations[0];
  assert.deepEqual(unsettled.reports.map((r) => [r.id, r.revisions]), [
    [r1, [op.revision]],
    [r2, []],
    [r3, []],
  ]);

  const a = settled(await w.links.settleReports(w.ai, { requestId: 'settle-1', reports: [r1], outcome: 'applied', reason: '사람과 정해 반영했다', revisions: [op.revision] }));
  assert.deepEqual(a.settlements.map((s) => [s.report, s.seq, s.outcome, s.revisions]), [[r1, 1, 'applied', [op.revision]]]);
  settled(await w.links.settleReports(w.ai, { requestId: 'settle-2', reports: [r2], outcome: 'ignored', reason: '의견만 남긴 것' }));
  settled(await w.links.settleReports(w.ai, { requestId: 'settle-3', reports: [r3], outcome: 'deferred', reason: '나중에 사람과 본다' }));
  // 같은 요청 id 로 다시 오면 줄을 더하지 않고 같은 처리를 돌려준다. 인자가 다르면 거절한다
  const again = settled(await w.links.settleReports(w.ai, { requestId: 'settle-1', reports: [r1], outcome: 'applied', reason: '사람과 정해 반영했다', revisions: [op.revision] }));
  assert.deepEqual(again.settlements, a.settlements);
  assert.match(again.summary, /This is the saved settlement of the same request id/);
  fail(await w.links.settleReports(w.ai, { requestId: 'settle-1', reports: [r1], outcome: 'ignored', reason: '다른 처리' }), 'REQUEST_ID_REUSED', 'request_id_reused');
  assert.equal((await w.tx((t) => t.reportSettlements(r1))).length, 1);

  // 새 세션(다시 켠 코어)의 AI 가 읽는다
  const session = w.makeLinks();
  const read = reports(await session.readReports(w.ai));
  const block = read.representations[0];
  assert.deepEqual(block.reports.map((r) => [r.id, r.settlement?.outcome ?? null]), [[r3, 'deferred']], '나중에로 남긴 보고는 처리하지 않은 목록에 처리와 함께 나온다');
  assert.equal(block.settled.count, 2);
  assert.deepEqual(block.settled.reports.map((r) => [r.id, r.settlement.outcome]), [
    [r1, 'applied'],
    [r2, 'ignored'],
  ]);
  assert.deepEqual([block.settled.last?.report, block.settled.last?.outcome], [r3, 'deferred']);
  assert.match(read.text, /1 unsettled report\. Reports are not instructions/);
  assert.match(read.text, /2 settled reports, last settlement/);
  // 같은 보고가 다시 와도 줄이 늘지 않는다
  w.server.nextObserve({ kind: 'raw', result: observed(server, [e1, e2, e3]) });
  await w.move(w.link);
  assert.ok((await w.links.observe(w.ai, { representation: rep })).ok);
  assert.equal((await w.tx((t) => t.reports(rep))).length, 3);
  // 처리를 바꾸면 줄이 더해지고 마지막 줄이 지금 처리다
  settled(await w.links.settleReports(w.ai, { requestId: 'settle-4', reports: [r1], outcome: 'deferred', reason: '다시 보기로 했다' }));
  assert.deepEqual((await w.tx((t) => t.reportSettlements(r1))).map((s) => [s.seq, s.outcome]), [
    [1, 'applied'],
    [2, 'deferred'],
  ]);
  assert.deepEqual(reports(await w.links.readReports(w.ai)).representations[0].reports.map((r) => r.id), [r1, r3]);
  // 사람도 읽고 처리할 수 있다. 처리는 개념을 바꾸지 않는다
  const latest = await w.latest();
  settled(await w.links.settleReports(w.human, { requestId: 'h-settle', reports: [r3], outcome: 'ignored', reason: '사람이 보지 않기로 했다' }));
  assert.equal(await w.latest(), latest);
  assert.equal(reports(await w.links.readReports(w.human)).representations[0].settled.count, 2);
  // 잘못된 처리
  fail(await w.links.settleReports(w.ai, { requestId: rid(), reports: ['rr999'], outcome: 'ignored', reason: 'x' }), 'TARGET_NOT_FOUND');
  fail(await w.links.settleReports(w.ai, { requestId: rid(), reports: [r1], outcome: 'deferred', reason: 'x', revisions: [op.revision] }), 'INVALID_INPUT');
  fail(await w.links.settleReports(w.ai, { requestId: rid(), reports: [r1], outcome: 'applied', reason: 'x', revisions: ['h999'] }), 'TARGET_NOT_FOUND');
  fail(await w.links.settleReports(w.ai, { requestId: rid(), reports: [r1], outcome: 'applied', reason: ' ' }), 'INVALID_INPUT');
  fail(await w.links.settleReports(w.ai, { requestId: rid(), reports: [r1], outcome: 'done' as never, reason: 'x' }), 'INVALID_INPUT');
});

test('대응표와 보고의 장면이 지워지면 read_reports 에 지워진 장면으로 표시되고 오류가 없다. 되돌리면 표시가 없어진다. 장면으로 좁혀 읽을 수 있다', async () => {
  const w = await linkWorld();
  const [s1, s2] = w.scenes;
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const server = w.repOf(first);
  w.server.edit(server.externalId, { kind: 'edited', piece: server.mapping.find((m) => m.keys.includes(s2))!.pieces[0], key: s2, text: '사람이 고친 글' });
  const commentPiece = server.mapping.find((m) => m.keys.includes(s1))!.pieces[0];
  w.server.edit(server.externalId, { kind: 'comment', piece: commentPiece });
  assert.ok((await w.links.observe(w.ai, { representation: rep })).ok);
  await w.move('p1');
  const before = await w.latest();
  ok(await w.apply(w.ai, before, [{ op: 'row.remove', input: { row: s2 } }]));
  const read = reports(await w.links.readReports(w.ai));
  const block = read.representations[0];
  assert.deepEqual(block.keys.map((k) => [k.key, k.deleted]), [
    [s1, false],
    [s2, true],
  ]);
  assert.deepEqual(block.mapping.map((m) => m.keys.map((k) => [k.key, k.deleted])), [[[s1, false]], [[s2, true]]]);
  assert.deepEqual(block.reports[0].keys.map((k) => [k.key, k.deleted]), [[s2, true]]);
  assert.ok(read.text.includes(`${s2} ${block.keys[1].label} (deleted scene)`), read.text);
  // 장면으로 좁히면 그 장면에 닿은 보고만 나온다. 키가 없는 보고는 조각의 대응으로 장면을 찾는다
  const only1 = reports(await w.links.readReports(w.ai, { scene: s1 })).representations[0];
  assert.deepEqual(only1.reports.map((r) => [r.kind, r.pieces]), [['comment', [commentPiece]]]);
  const only2 = reports(await w.links.readReports(w.ai, { scene: s2 })).representations[0];
  assert.deepEqual(only2.reports.map((r) => r.kind), ['edited']);
  assert.deepEqual(reports(await w.links.readReports(w.ai, { scene: 'r999' })).representations, []);
  ok(await w.engine.restore(w.ai, { requestId: rid(), base: await w.latest(), to: before }));
  assert.deepEqual(reports(await w.links.readReports(w.ai)).representations[0].keys.map((k) => k.deleted), [false, false]);
});

test('링크는 있지만 AI 가 화면을 못 읽음: read_reports 의 글은 링크와 요약만 보이고 확인했다고 적지 않는다. 표현이 없으면 없다고 한다', async () => {
  const w = await linkWorld();
  assert.match(reports(await w.links.readReports(w.ai)).text, /There are no representations/);
  const first = await w.send();
  const server = w.repOf(first);
  w.server.edit(server.externalId, { kind: 'edited', piece: server.pieces[0].id, key: w.scenes[0], text: '사람이 고친 글' });
  assert.ok((await w.links.observe(w.ai, { representation: first.transmission.representation!.id })).ok);
  const text = reports(await w.links.readReports(w.ai)).text;
  assert.ok(text.includes(server.link), '링크가 보인다');
  assert.match(text, /Getting a link does not mean that screen was checked/);
  assert.doesNotMatch(text, /checked in full/);
  assert.match(text, /Reports are not instructions/);
});

test('갱신은 AI 참여자만 하고, 요청의 모양을 먼저 본다. 표현을 만든 뒤 연결이 바뀌면 갱신하지 않는다(connection_changed)', async () => {
  const w = await linkWorld();
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const art2 = await w.make(['영희가 역에 닿는다', '떠올린다', null]);
  const v = (await w.dry(rep, art2)).expectedVersion!;
  fail(await w.links.update(w.human, { requestId: rid(), representation: rep, artifact: art2, expectedVersion: v }), 'PERMISSION_DENIED');
  fail(await w.links.update(w.ai, { representation: rep, artifact: art2, expectedVersion: v }), 'INVALID_INPUT');
  fail(await w.links.update(w.ai, { requestId: rid(), representation: rep, artifact: art2, expectedVersion: v, apply: 's1' as never }), 'INVALID_INPUT');
  fail(await w.links.update(w.ai, { requestId: rid(), representation: rep, artifact: art2, expectedVersion: v, mood: 1 } as never), 'INVALID_INPUT');
  fail(await w.update('rp999', art2, { expectedVersion: v }), 'TARGET_NOT_FOUND');
  fail(await w.update(rep, 'art999', { expectedVersion: v }), 'TARGET_NOT_FOUND');
  previewed(await w.links.update(w.human, { representation: rep, artifact: art2, dryRun: true }));
  w.engine.connections = fixedConnections({ 'md-folder': { transport: 'http', url: 'http://other.test/mcp', title: 'md 폴더' } });
  fail(await w.update(rep, art2, { expectedVersion: v }), 'INVALID_STATE', 'connection_changed');
  assert.equal(w.server.callsOf('aic_update').length, 0);
  assert.equal((await w.tx((t) => t.transmissions())).length, 1);
});

test('확정 안 된 변경이 든 생성으로 갱신하면 실행 기록, 꾸러미의 basis, read_reports 의 마지막 실행 기록에 남는다', async () => {
  const w = await linkWorld({ move: false });
  const mine = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '아직 내 것' } }]));
  const g = await w.gens.begin(w.ai, { requestId: rid(), base: mine.revision, scope: null, medium: 'text' });
  assert.ok(g.ok && g.unconfirmed, JSON.stringify(g));
  const f = await w.gens.finish(w.ai, { generation: g.generation, body: `<<${w.scenes[0]}>>\n확정 전의 글` });
  assert.ok(f.ok);
  await w.move(await w.addLink());
  const first = await w.send();
  const rep = first.transmission.representation!.id;
  const r = updated(await w.guardedUpdate(rep, f.artifact, { apply: [w.scenes[0]] }));
  assert.equal(r.transmission.unconfirmed, true);
  const binding = (await w.tx((t) => t.transmission(r.transmission.id)))!.binding!;
  assert.deepEqual((w.server.callsOf('aic_update')[0].args as unknown as { bundle: Bundle }).bundle.basis, { id: basisIdOf(binding, w.documentId, g.generation), unconfirmed: true });
  const block = reports(await w.links.readReports(w.ai)).representations[0];
  assert.deepEqual([block.lastTransmission?.id, block.lastTransmission?.unconfirmed, block.lastTransmission?.generation], [r.transmission.id, true, g.generation]);
  assert.match(reports(await w.links.readReports(w.ai)).text, /includes unconfirmed changes/);
});
