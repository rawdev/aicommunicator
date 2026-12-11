// 외부 연결의 보내기와 관찰(032 C 단계, 13.2절과 13.3절 가운데 보내기만, 보내기와 관찰에 걸린 것). AIC 의 클라이언트와 시험용 서버는
// 실제 MCP SDK 의 Client 와 Server 로 붙는다. 메모리 안 연결이 기본이고, 인증 값과 연결 거부는 로컬 HTTP 로, 프로세스 시작 실패는
// 표준 입출력으로 본다. 코어가 멈추는 것은 저장 작업 사이의 hook 과, 같은 저장소 위에 새 Links 를 만드는 것(다시 켬)으로 흉내 낸다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { LinkObserveOk, LinkSendOk, OperationFail, OperationOk, RecordId } from '@aic/protocol';
import { PROTOCOL, type Bundle } from '@aic/link-protocol';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import {
  basisIdOf,
  bundleIdOf,
  Engine,
  fixedConnections,
  Generations,
  keyStates,
  Links,
  MemorySecretStore,
  outsideMark,
  Switches,
  type ConnectionDef,
  type InstanceContent,
  type LinkRead,
  type LinksOptions,
} from '../../packages/core/src/index.ts';
import { LinkTestServer, type LinkServerOptions, type Rep } from '../fixtures/link-server.ts';
import { fail, ok, runner, sample, story, world } from './helpers.ts';

let n = 0;
const rid = (p = 'lk') => `${p}-${(n += 1)}`;
// 바깥 글의 표식은 부를 때마다 새로 정한다. 같은 요청 id 의 저장한 응답을 견주는 시험이라 표식을 고정한다.
outsideMark.make = () => 'a1b2c3d4';

function sent(r: LinkSendOk | OperationFail): LinkSendOk {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as LinkSendOk;
}

function seen(r: LinkObserveOk | OperationFail): LinkObserveOk {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as LinkObserveOk;
}

function read(r: LinkRead | OperationFail): LinkRead {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as LinkRead;
}

/**
 * cond 가 맞을 때까지 기다린다. 맞으면 바로 돌아오므로 메모리 안의 SQLite 에서는 빠르다. 원격 서버 DB(AIC_TEST_PG_WORLD)에서는 외부 호출에
 * 닿기 전의 저장 작업마다 왕복이 있어 3초로는 모자랐다. 그래서 넉넉히 기다린다(link-update.test.ts 와 같다).
 */
const UNTIL_MS = 30_000;

async function until(cond: () => boolean, ms = UNTIL_MS) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('기다리던 일이 일어나지 않았다');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** 시험용 서버의 관찰 응답 모양. 보고를 정해서 낸다. */
function observed(rep: Rep, reports: unknown[]) {
  return { content: [], structuredContent: { version: rep.version, checkedAt: new Date().toISOString(), coverage: { complete: true }, pieces: rep.pieces, mapping: rep.mapping, reports } };
}

interface Setup {
  server?: LinkServerOptions;
  links?: Omit<LinksOptions, 'transports'>;
  dsn?: string;
  /** 외부 연결 인스턴스를 더하고 옮긴다. 빼면 한다. */
  move?: boolean;
}

/**
 * 스토리 p1 에 장면 둘을 두고 결과물 하나를 만든다. 사람이 AI 의 변경을 합쳐 확정 안 된 변경은 없다. 연결 md-folder 로
 * 외부 연결 인스턴스 p2 를 더하고 옮긴다.
 */
async function linkWorld(opts: Setup = {}) {
  const w = await world(opts.dsn);
  const server = new LinkTestServer(opts.server);
  const servers = new Map<string, LinkTestServer>([['md-folder', server]]);
  const defs: Record<string, ConnectionDef> = { 'md-folder': { transport: 'http', url: 'http://md-folder.test/mcp', title: 'md 폴더' } };
  w.engine.connections = fixedConnections(defs);
  const transports = (name: string) => servers.get(name)!.connect();
  const makeLinks = (engine: Engine = w.engine, more: Partial<LinksOptions> = {}) => new Links(engine, { transports, ...opts.links, ...more });
  const links = makeLinks();
  const sw = new Switches(w.engine);
  const gens = new Generations(w.engine, w.reads);
  const s = await sample(w);
  const scenes = [s.$장면1, s.$장면2];
  const base = ok(await w.apply(w.human, s.rev, [{ op: 'node.add', input: { name: '사람' } }])).revision;
  const g = await gens.begin(w.ai, { requestId: rid(), base, scope: null, medium: 'text' });
  assert.ok(g.ok, JSON.stringify(g));
  const f = await gens.finish(w.ai, { generation: g.generation, body: `<<${scenes[0]}>>\n영희가 도착한다\n\n<<${scenes[1]}>>\n떠올린다` });
  assert.ok(f.ok, JSON.stringify(f));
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
  const send = (extra: Record<string, unknown> = {}, by = links) => by.send(w.ai, { requestId: rid('send'), artifact: f.artifact, ...extra });
  const tr = (id: string) => w.tx(async (t) => (await t.transmission(id))!);
  const events = (id: string) => w.tx((t) => t.transmissionEvents(id));
  return { ...w, server, servers, defs, links, makeLinks, sw, gens, scenes, sections: g.sections, artifact: f.artifact, generation: g.generation, move, addLink, link, send, tr, events };
}

test('외부 연결 인스턴스 더하기: record 에 주소와 인증 정보가 없고 옮기지 않는다. 없는 연결 이름은 TARGET_NOT_FOUND, 저장한 요청의 재전송은 정의가 없어져도 같은 응답이다', async () => {
  const w = await linkWorld({ move: false });
  const req = { requestId: 'add-link', base: await w.latest(), connection: 'md-folder' };
  const added = ok(await w.engine.addInstance(w.ai, req)) as ReturnType<typeof ok> & { instance: string };
  assert.equal(added.instance, 'p2');
  assert.equal(added.editing?.id, 'p1', '더한다고 옮겨지지 않는다');
  const rec = await w.tx(async (t) => (await w.engine.history.commonState(t)).get('p2')!);
  assert.deepEqual(rec.content, { package: 'aic.link', version: '0.2.0', dataVersion: 1, active: true, connection: 'md-folder', title: 'md 폴더' });
  assert.equal((await w.tx((t) => t.revision(added.revision)))?.kind, 'instance');
  assert.match((await w.reads.readChanges(w.human)).text, /Instance added: p2 md 폴더 \(aic\.link 0\.2\.0, connection md-folder\)/);

  w.engine.connections = fixedConnections({});
  assert.deepEqual(await w.engine.addInstance(w.ai, req), added, '이미 저장한 요청은 검사보다 먼저 원래 응답을 돌려준다');
  const base = await w.latest();
  fail(await w.engine.addInstance(w.ai, { requestId: rid(), base, connection: 'md-folder' }), 'TARGET_NOT_FOUND', 'connection_undefined');
  w.engine.connections = fixedConnections(w.defs);
  fail(await w.engine.addInstance(w.ai, { requestId: rid(), base, connection: 'figma-a' }), 'TARGET_NOT_FOUND', 'connection_undefined');
  fail(await w.engine.addInstance(w.ai, { requestId: rid(), base, connection: '../etc' }), 'INVALID_INPUT');
  fail(await w.engine.addInstance(w.ai, { requestId: rid(), base, connection: 'md-folder', package: 'aic.story' }), 'INVALID_INPUT');
  fail(await w.engine.addInstance(w.ai, { requestId: rid(), base, package: 'aic.link' }), 'INVALID_INPUT');
  assert.equal(await w.latest(), base, '거절은 아무것도 남기지 않는다');

  const titled = (ok(await w.engine.addInstance(w.ai, { requestId: rid(), base, connection: 'md-folder', title: '수채화 폴더' })) as OperationOk & { instance: string }).instance;
  const described = await w.reads.describeDocument(w.ai);
  assert.deepEqual(
    described.instances.filter((i) => i.kind === 'link').map((i) => [i.id, i.title, i.connection]),
    [
      ['p2', 'md 폴더', 'md-folder'],
      [titled, '수채화 폴더', 'md-folder'],
    ],
  );
  assert.deepEqual(described.connections, [{ name: 'md-folder', title: 'md 폴더', transport: 'http' }], '연결 이름 목록에 주소와 인증 정보가 없다');
  assert.doesNotMatch(JSON.stringify(described), /md-folder\.test/);
  assert.deepEqual(described.links.map((l) => [l.instance, l.connectionDefined, l.supportLevel]), [
    ['p2', true, null],
    [titled, true, null],
  ]);
});

test('외부 연결 인스턴스를 편집하는 동안: 개념 조작은 not_editing_instance, 메모와 생성은 된다. describe_document 는 코어 조작만 낸다', async () => {
  const w = await linkWorld();
  const refused = fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '안 됨' } }]), 'INVALID_STATE', 'not_editing_instance');
  assert.equal(refused.editing?.kind, 'link');
  assert.match(refused.summary, /give its instance id in instance/);
  // 외부 연결 화면(p2)을 instance 로 주어도 개념이 없어 거절한다. 개념 화면(p1)은 옮기지 않고 instance 로 고친다(rawdev 2026-12-11)
  const linkTarget = fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '안 됨' } }], { instance: 'p2' }), 'INVALID_STATE', 'not_editing_instance');
  assert.equal(linkTarget.editing?.id, 'p2');
  const direct = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '연결을 편집하는 동안 더한 인물' } }], { instance: 'p1' }));
  assert.equal(direct.editing?.id, 'p2');
  assert.deepEqual(direct.edited?.map((s) => s.id), ['p1']);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.memo.add', input: { text: '외부 연결에서도 메모는 된다' } }]));
  // 개념 화면을 편집하는 동안 외부 연결 화면을 instance 로 주면 INVALID_INPUT 이다. 편집 인스턴스는 그대로다
  await w.move('p1');
  const toLink = fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '안 됨' } }], { instance: 'p2' }), 'INVALID_INPUT');
  assert.match(toLink.summary, /p2 is an external connection instance, so it has no concept to edit/);
  await w.move('p2');
  const g = await w.gens.begin(w.ai, { requestId: rid(), base: await w.latest(), scope: null, medium: 'text' });
  assert.ok(g.ok && g.instance === 'p1', JSON.stringify(g));
  const d = await w.reads.describeDocument(w.ai);
  assert.equal(d.editing.kind, 'link');
  assert.ok(d.operations.every((o) => o.op.startsWith('core.')), JSON.stringify(d.operations.map((o) => o.op)));
  assert.match(d.editingText, /^Editing now: p2 md 폴더 \(connection md-folder\)/);
  assert.match((await w.reads.readConcept(w.ai)).text, /^Editing now: p2 md 폴더 \(connection md-folder\)/);
  // history 읽기는 외부 연결을 편집하던 때도 개념 인스턴스로 그린다
  assert.equal((await w.reads.readHistory(w.ai, await w.latest()) as { instance: string }).instance, 'p1');
});

test('보내기만: 처음 보낼 때 설명을 읽고, 저장 작업 A 의 requested 뒤 응답으로 done 이 된다. 꾸러미와 고정한 요청, 표현, 대응과 조각, 키마다의 결과가 남고 관찰은 UNSUPPORTED_CAPABILITY 다', async () => {
  const w = await linkWorld();
  const r = sent(await w.send({ label: '수채화', instructions: '수채화로', includeMaterial: true }));
  const t = r.transmission;
  assert.equal(t.status, 'done');
  assert.deepEqual(t.events.map((e) => e.status), ['requested', 'done']);
  assert.equal(w.server.callsOf('aic_describe').length, 1);
  assert.deepEqual(w.server.callsOf('aic_describe')[0].args, { protocols: [PROTOCOL] });
  const call = w.server.callsOf('aic_send')[0].args as { protocol: string; requestId: string; bundle: Bundle; instructions: string };
  assert.equal(call.protocol, PROTOCOL);
  assert.equal(call.instructions, '수채화로');
  // 꾸러미는 결과물만 담는다. 실행 요청(instructions)은 꾸러미 밖이다
  assert.equal(call.bundle.format, 'aic-text/1');
  // 꾸러미 번호와 basis.id 는 작업, 결과물, 생성의 id 를 그대로 싣지 않고 연결의 지문과 섞은 번호다(032 31.10절)
  const binding = (await w.tr(t.id)).binding!;
  assert.equal(call.bundle.bundleId, bundleIdOf(binding, w.documentId, w.artifact));
  assert.equal(call.bundle.title, '시험');
  assert.equal(call.bundle.lang, 'ko');
  assert.deepEqual(call.bundle.basis, { id: basisIdOf(binding, w.documentId, w.generation), unconfirmed: false });
  assert.deepEqual(call.bundle.sections, [
    { key: w.scenes[0], label: w.sections[0].label, text: '영희가 도착한다' },
    { key: w.scenes[1], label: w.sections[1].label, text: '떠올린다' },
  ]);
  assert.match(call.bundle.material ?? '', /Reference memos \(not binding\)/);
  assert.doesNotMatch(JSON.stringify(call.bundle), /수채화로/);

  const row = await w.tr(t.id);
  assert.equal(row.vendorRequestId, call.requestId);
  await w.tx(async (x) => {
    assert.deepEqual(JSON.parse((await x.blob(row.vendorRequest))!), call, '보낸 것은 A 에서 고정한 요청 그대로다');
    assert.deepEqual(JSON.parse((await x.blob(row.bundle))!), call.bundle);
    const rep = (await x.representation(t.representation!.id))!;
    const ext = w.server.applied[0].externalId;
    assert.deepEqual([rep.instance, rep.externalId, rep.link, rep.label, rep.transmission], ['p2', ext, `https://example.test/r/${ext}`, '수채화', t.id]);
    assert.deepEqual((await x.linkMappings(t.id)).map((m) => [m.keys, m.kind]), [
      [[w.scenes[0]], 'whole'],
      [[w.scenes[1]], 'whole'],
    ]);
    assert.equal((await x.linkPieces(t.id)).length, 2);
    assert.equal((await x.linkDescriptions('p2')).length, 1);
  });
  assert.deepEqual(t.keys, [
    { key: w.scenes[0], result: 'applied' },
    { key: w.scenes[1], result: 'applied' },
  ]);
  assert.equal(r.revision, await w.latest(), '외부 연결 도구는 base 를 받지 않고 지금의 기준 revision 을 적는다');
  assert.match(r.summary, /Getting a link does not mean that screen was checked/);

  const link = read(await w.links.readLink(w.ai));
  assert.equal(link.description?.supportLevel, 'send_only');
  assert.equal(link.description?.supportText, 'Send only. No update and no reports');
  assert.deepEqual(link.representations.map((x) => x.id), [t.representation!.id]);
  const refused = await w.links.observe(w.ai, { representation: t.representation!.id });
  fail(refused, 'UNSUPPORTED_CAPABILITY');
  assert.equal(w.server.callsOf('aic_observe').length, 0);
  assert.match((await w.reads.describeDocument(w.ai)).links[0].supportText ?? '', /Send only/);
});

test('같은 AI 요청 id: 끝난 실행은 저장한 결과를 돌려주고 다시 보내지 않는다. 인자가 다르면 request_id_reused 다. 같은 결과물을 두 번 보내면 bundleId 는 같고 표현과 requestId 가 다르다', async () => {
  const w = await linkWorld();
  const req = { requestId: 'same-1', artifact: w.artifact, label: '수채화' };
  const first = sent(await w.links.send(w.ai, req));
  const again = sent(await w.links.send(w.ai, req));
  assert.deepEqual(again.transmission, first.transmission);
  assert.match(again.summary, /This is the saved record of the same request id/);
  assert.equal(w.server.callsOf('aic_send').length, 1);
  fail(await w.links.send(w.ai, { ...req, label: '유화' }), 'REQUEST_ID_REUSED', 'request_id_reused');
  fail(await w.links.send(w.ai, { requestId: rid(), artifact: 'art99' }), 'TARGET_NOT_FOUND');
  fail(await w.links.send(w.ai, { requestId: rid(), artifact: w.artifact, label: '' }), 'INVALID_INPUT');
  // 같은 범위를 두 스타일로
  const second = sent(await w.send({ label: '유화', instructions: '유화로' }));
  assert.notEqual(second.transmission.representation!.id, first.transmission.representation!.id);
  const [a, b] = w.server.callsOf('aic_send').map((c) => c.args as { requestId: string; bundle: Bundle });
  assert.equal(a.bundle.bundleId, b.bundle.bundleId);
  assert.notEqual(a.requestId, b.requestId);
  assert.equal(JSON.stringify(a.bundle), JSON.stringify(b.bundle), '재료 포함 여부가 같으면 꾸러미의 바이트도 같다');
  // 사람은 보내지 못한다
  fail(await w.links.send(w.human, { requestId: rid(), artifact: w.artifact }), 'PERMISSION_DENIED');
});

test('include_material: 빼면 꾸러미에 재료가 없고(032 31.2절 6번) false 도 같으며 실행 기록에 남는다. 일부 적용, 나눈 조각, 대응 없는 조각, 표현되지 않은 키가 키마다 저장되고 읽힌다', async () => {
  const w = await linkWorld();
  const [s1, s2] = w.scenes;
  const plain = sent(await w.send());
  assert.equal(plain.transmission.includeMaterial, false, '빼면 재료를 넣지 않는다');
  assert.equal((w.server.callsOf('aic_send')[0].args as { bundle: Bundle }).bundle.material, undefined);
  const lean = sent(await w.send({ includeMaterial: false }));
  assert.equal(lean.transmission.includeMaterial, false);
  assert.equal((w.server.callsOf('aic_send')[1].args as { bundle: Bundle }).bundle.material, undefined);

  w.server.nextSend({ kind: 'partial', fail: [s2] });
  const part = sent(await w.send());
  assert.equal(part.transmission.status, 'partial');
  assert.deepEqual(part.transmission.keys, [
    { key: s1, result: 'applied' },
    { key: s2, result: 'failed' },
  ]);
  const states = await w.tx((t) => keyStates(t, part.transmission.representation!.id));
  assert.deepEqual(states, [
    { key: s1, appliedBy: part.transmission.id, last: { transmission: part.transmission.id, result: 'applied' } },
    { key: s2, appliedBy: null, last: { transmission: part.transmission.id, result: 'failed' } },
  ]);

  w.server.nextSend({ kind: 'done', split: { [s1]: 2 }, missing: [s2], unmapped: 1 });
  const split = sent(await w.send());
  assert.deepEqual(split.transmission.keys, [
    { key: s1, result: 'applied' },
    { key: s2, result: 'missing' },
  ]);
  await w.tx(async (t) => {
    assert.deepEqual((await t.linkMappings(split.transmission.id)).map((m) => [m.keys, m.pieces.length, m.kind]), [[[s1], 2, 'split']]);
    assert.deepEqual((await t.linkPieces(split.transmission.id)).map((p) => p.kind), ['piece', 'piece', 'unmapped', 'missing_key']);
    assert.equal((await t.linkPieces(split.transmission.id))[3].key, s2);
  });
  assert.match(split.summary, new RegExp(`not represented ${s2}`));
});

test('제조사의 거절: RATE_LIMITED 는 failed 이고 retryAfter 를 그대로 담으며 코어가 스스로 다시 보내지 않는다. TOOL_FAILURE 는 결과 불명이다', async () => {
  const w = await linkWorld();
  w.server.nextSend({ kind: 'error', error: 'RATE_LIMITED', retryAfter: 30 });
  const req = { requestId: 'rate-1', artifact: w.artifact };
  const r = sent(await w.links.send(w.ai, req));
  assert.equal(r.transmission.status, 'failed');
  assert.equal(r.transmission.reason, 'RATE_LIMITED');
  assert.equal(r.retryAfter, 30);
  // 제조사의 자유 글은 AI 에게 가지 않는다(032 31.2절 3번). 코드와 retryAfter 만 간다.
  assert.deepEqual(r.vendorError, { code: 'RATE_LIMITED', retryAfter: 30 });
  assert.doesNotMatch(JSON.stringify(r), /RATE_LIMITED 시험/);
  assert.equal(r.transmission.representation, null);
  const again = sent(await w.links.send(w.ai, req));
  assert.equal(again.transmission.status, 'failed');
  assert.equal(again.retryAfter, 30, '저장한 응답은 제조사 오류까지 그대로다');
  assert.equal(w.server.callsOf('aic_send').length, 1);

  w.server.nextSend({ kind: 'error', error: 'TOOL_FAILURE', apply: true });
  const broken = sent(await w.send());
  assert.equal(broken.transmission.status, 'unknown');
  assert.equal(broken.transmission.reason, 'TOOL_FAILURE');
  assert.deepEqual(broken.transmission.keys?.map((k) => k.result), ['unknown', 'unknown']);
});

test('어긋난 응답은 결과 불명이다: 스키마에 맞지 않음, isError 와 오류 모양이 맞지 않음, 보내지 않은 키의 대응, 도구 결과 대신 MCP 오류. 원문은 남고, 외부에 적용된 것은 사람이 찾은 외부 id 의 관찰로 확인한다', async () => {
  const w = await linkWorld({ server: { support: { observe: true } } });
  const cases: Array<[string, Parameters<LinkTestServer['nextSend']>[0]]> = [
    ['schema', { kind: 'raw', apply: true, result: (ext) => ({ content: [], structuredContent: { status: 'done', representation: { externalId: ext } } }) }],
    ['isError', { kind: 'raw', apply: true, result: (ext) => ({ content: [], structuredContent: { status: 'accepted', job: 'j', representation: { externalId: ext } }, isError: true }) }],
    ['rules', { kind: 'raw', apply: true, result: (ext) => ({ content: [], structuredContent: { status: 'done', representation: { externalId: ext }, version: 'v9', pieces: [{ id: 'a' }], mapping: [{ keys: ['없는 키'], pieces: ['a'], kind: 'whole' }] } }) }],
    ['rpc', { kind: 'throw', apply: true }],
  ];
  for (const [name, script] of cases) {
    w.server.nextSend(script);
    const r = sent(await w.send());
    assert.equal(r.transmission.status, 'unknown', name);
    assert.equal(r.transmission.reason, 'invalid_response', name);
    assert.ok(r.problems?.length, name);
    const row = await w.tr(r.transmission.id);
    assert.ok(row.response, `${name}: 받은 원문을 blob 으로 남긴다`);
  }
  const schemaCase = sent(await w.links.send(w.ai, { requestId: (await w.tx((t) => t.transmissions()))[0].aiRequestId, artifact: w.artifact }));
  assert.ok(schemaCase.externalIdHint, '어긋난 응답의 외부 id 는 알리기만 한다');
  assert.equal(schemaCase.transmission.representation, null, '어긋난 응답으로는 표현을 만들지 않는다');
  assert.match(schemaCase.summary, /transmission/);
  // 사람이 도구에서 찾은 외부 id 로 관찰하면 표현이 붙고 대조로 상태가 정해진다
  const o = seen(await w.links.observe(w.ai, { transmission: schemaCase.transmission.id, externalId: schemaCase.externalIdHint! }));
  assert.equal(o.transmission?.status, 'done');
  assert.equal(o.transmission?.representation?.externalId, schemaCase.externalIdHint);
  assert.deepEqual(o.keys.map((k) => k.appliedBy), [schemaCase.transmission.id, schemaCase.transmission.id]);
  // 이미 쓴 외부 id 는 다른 실행 기록에 붙이지 않는다
  const other = (await w.tx((t) => t.transmissions({ status: 'unknown' })))[0];
  fail(await w.links.observe(w.ai, { transmission: other.id, externalId: schemaCase.externalIdHint! }), 'INVALID_INPUT', 'external_id_taken');
  fail(await w.links.observe(w.ai, { transmission: schemaCase.transmission.id, externalId: 'r-x' }), 'INVALID_STATE');
});

test('응답 유실: 같은 요청을 가려 주지 않는 서버는 다시 보내지 않고 관찰하라고 하며, 시험용 서버에 적용이 두 번 일어나지 않는다. 외부 id 도 모르는 첫 보내기는 사람이 찾은 표현을 붙인다', async () => {
  const w = await linkWorld({ server: { support: { observe: true } }, links: { timeoutMs: 1000 } });
  w.server.nextSend({ kind: 'hang', apply: true });
  const req = { requestId: 'lost-1', artifact: w.artifact };
  const r = sent(await w.links.send(w.ai, req));
  assert.equal(r.transmission.status, 'unknown');
  assert.equal(r.transmission.reason, 'no_response');
  assert.match(r.summary, /it is not sent again/);
  const again = sent(await w.links.send(w.ai, req));
  assert.equal(again.transmission.id, r.transmission.id);
  assert.equal(w.server.callsOf('aic_send').length, 1);
  assert.equal(w.server.applied.length, 1);
  const ext = w.server.applied[0].externalId;
  const o = seen(await w.links.observe(w.ai, { transmission: r.transmission.id, externalId: ext }));
  assert.equal(o.representation.externalId, ext);
  assert.equal(o.transmission?.status, 'done');
  assert.equal(w.server.applied.length, 1);
  // 붙은 뒤에는 표현으로 관찰한다
  fail(await w.links.observe(w.ai, { transmission: r.transmission.id, externalId: ext }), 'INVALID_STATE');
  seen(await w.links.observe(w.ai, { representation: o.representation.id }));
});

test('응답 유실과 재시도: 같은 요청을 가려 주는 서버에는 같은 제조사 requestId 와 고정한 요청을 바이트까지 그대로 다시 보내고, 적용은 한 번이다', async () => {
  const w = await linkWorld({ server: { support: { idempotentRequests: true } }, links: { timeoutMs: 1000 } });
  w.server.nextSend({ kind: 'hang', apply: true });
  const req = { requestId: 'lost-2', artifact: w.artifact };
  const r = sent(await w.links.send(w.ai, req));
  assert.equal(r.transmission.status, 'unknown');
  assert.match(r.summary, /Calling again with the same request_id/);
  const again = sent(await w.links.send(w.ai, req));
  assert.equal(again.transmission.status, 'done');
  const calls = w.server.callsOf('aic_send');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].raw, calls[0].raw, '다시 보내기는 고정한 요청과 바이트까지 같다');
  assert.equal(w.server.applied.length, 1);
  assert.deepEqual(again.transmission.events.map((e) => [e.status, e.reason]), [
    ['requested', null],
    ['unknown', 'no_response'],
    ['done', null],
  ]);
  // 24시간이 지나면 다시 보내지 않는다
  let now = Date.now();
  const later = w.makeLinks(w.engine, { clock: () => now, timeoutMs: 1000 });
  w.server.nextSend({ kind: 'hang', apply: true });
  const old = sent(await later.send(w.ai, { requestId: 'lost-3', artifact: w.artifact }));
  now += 24 * 60 * 60 * 1000 + 1;
  const stale = sent(await later.send(w.ai, { requestId: 'lost-3', artifact: w.artifact }));
  assert.equal(stale.transmission.status, 'unknown');
  assert.match(stale.summary, /24 hours have passed/);
  assert.equal(w.server.callsOf('aic_send').length, 3, old.transmission.id);
});

test('진행 중인 실행에 같은 요청이 다시 와도 다시 실행하지 않는다. 외부 호출 중에도 같은 작업의 다른 요청이 처리된다(transaction 안에서 외부를 부르지 않는다)', async () => {
  const w = await linkWorld();
  // 시험이 풀 때까지 서버가 응답하지 않는다
  let release = () => {};
  w.server.nextSend({ kind: 'done', gate: new Promise<void>((r) => (release = r)) });
  const req = { requestId: 'slow-1', artifact: w.artifact };
  const pending = w.links.send(w.ai, req);
  await until(() => w.server.callsOf('aic_send').length === 1);
  const during = sent(await w.links.send(w.ai, req));
  assert.equal(during.transmission.status, 'requested');
  assert.match(during.summary, /It is not run again/);
  const memo = ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.memo.add', input: { text: '보내는 동안 쓴 메모' } }]));
  assert.ok(memo.revision, '외부 호출이 끝나기 전에 같은 작업의 다른 요청이 처리됐다');
  assert.equal(w.server.callsOf('aic_send').length, 1);
  release();
  const done = sent(await pending);
  assert.equal(done.transmission.status, 'done');
  assert.equal(w.server.applied.length, 1);
});

test('코어가 멈춤: A 직후, 외부 적용 직후, B 직전에 멈추면 다시 켤 때 interrupted 의 unknown 이 된다. 같은 요청을 가려 주는 서버에는 다시 보내도 적용이 한 번이다', async () => {
  const w = await linkWorld({ server: { support: { idempotentRequests: true, observe: true } } });
  const crash = () => {
    throw new Error('코어가 멈췄다');
  };
  // A 직후
  const a = { requestId: 'crash-a', artifact: w.artifact };
  await assert.rejects(w.send(a, w.makeLinks(w.engine, { hooks: { afterRequested: crash } })), /코어가 멈췄다/);
  const [ta] = await w.tx((t) => t.transmissions());
  assert.equal(ta.status, 'requested');
  assert.equal(w.server.callsOf('aic_send').length, 0);
  // B 직전
  const b = { requestId: 'crash-b', artifact: w.artifact };
  const crashing = w.makeLinks(w.engine, { hooks: { beforeRecord: crash } });
  await assert.rejects(crashing.send(w.ai, b), /코어가 멈췄다/);
  assert.equal(w.server.applied.length, 1, '외부는 적용하고 응답했다');
  // 다시 켠다
  const restarted = w.makeLinks();
  const moved = await restarted.recover();
  assert.deepEqual(moved.map((m) => m.transmission).sort(), [ta.id, (await w.tx((t) => t.transmissionByRequest('ai-1', 'crash-b')))!.id].sort());
  for (const m of moved) {
    const row = await w.tr(m.transmission);
    assert.deepEqual([row.status, row.reason], ['unknown', 'interrupted']);
  }
  // A 직후에 멈춘 것은 외부에 닿지 않았다. 다시 보내면 처음 적용된다
  assert.equal(sent(await restarted.send(w.ai, a)).transmission.status, 'done');
  assert.equal(w.server.applied.length, 2);
  // B 직전에 멈춘 것은 같은 requestId 로 다시 보내도 서버가 처음 결과를 돌려준다
  const rb = sent(await restarted.send(w.ai, b));
  assert.equal(rb.transmission.status, 'done');
  assert.equal(w.server.applied.length, 2, '적용이 두 번 일어나지 않는다');
  await crashing.close();
});

test('코어가 멈춤: 외부가 적용한 직후 응답을 기다리다 멈추면, 다시 켤 때 unknown 이고 늦게 끊긴 옛 호출은 상태를 되돌리지 않는다. 관찰로 표현을 붙인다', async () => {
  const w = await linkWorld({ server: { support: { observe: true } } });
  const old = w.makeLinks();
  w.server.nextSend({ kind: 'hang', apply: true });
  const pending = w.send({}, old);
  await until(() => w.server.applied.length === 1);
  const restarted = w.makeLinks();
  const [moved] = await restarted.recover();
  assert.deepEqual([(await w.tr(moved.transmission)).status, (await w.tr(moved.transmission)).reason], ['unknown', 'interrupted']);
  await old.close();
  const late = sent(await pending);
  assert.equal(late.transmission.status, 'unknown', '끊긴 옛 호출은 결과 불명 그대로다');
  const o = seen(await restarted.observe(w.ai, { transmission: moved.transmission, externalId: w.server.applied[0].externalId }));
  assert.equal(o.transmission?.status, 'done');
});

test('시간 한도의 두 배가 지난 requested 는 읽을 때 interrupted 의 unknown 이 된다. 이 프로세스가 부르는 중인 것은 바꾸지 않는다', async () => {
  const w = await linkWorld();
  let now = Date.now();
  const crashing = w.makeLinks(w.engine, { clock: () => now, hooks: { afterRequested: () => Promise.reject(new Error('멈춤')) } });
  await assert.rejects(w.send({}, crashing));
  const [t] = await w.tx((x) => x.transmissions());
  const reader = w.makeLinks(w.engine, { clock: () => now });
  read(await reader.readLink(w.ai));
  assert.equal((await w.tr(t.id)).status, 'requested', '아직 120초가 지나지 않았다');
  now += 120_001;
  const link = read(await reader.readLink(w.ai));
  assert.equal((await w.tr(t.id)).status, 'unknown');
  assert.equal((await w.tr(t.id)).reason, 'interrupted');
  assert.deepEqual(link.open.map((o) => [o.id, o.status]), [[t.id, 'unknown']]);
  // 이 프로세스가 부르는 중인 실행은 시간이 지나도 바꾸지 않는다
  let release = () => {};
  w.server.nextSend({ kind: 'done', gate: new Promise<void>((r) => (release = r)) });
  const pending = w.send({}, reader);
  await until(() => w.server.callsOf('aic_send').length === 1);
  const [, inFlight] = await w.tx((x) => x.transmissions());
  now += 10 * 120_001;
  read(await reader.readLink(w.ai));
  assert.equal((await w.tr(inFlight.id)).status, 'requested');
  release();
  assert.equal(sent(await pending).transmission.status, 'done');
});

test('보내기 응답의 외부 id 가 이미 다른 표현의 것이면 어긋난 응답이다. 표현을 만들지 않는다', async () => {
  const w = await linkWorld();
  const first = sent(await w.send());
  const taken = first.transmission.representation!.externalId;
  w.server.nextSend({ kind: 'raw', result: () => ({ content: [], structuredContent: { status: 'done', representation: { externalId: taken }, version: 'v9', pieces: [], mapping: [] } }) });
  const second = sent(await w.send());
  assert.deepEqual([second.transmission.status, second.transmission.reason, second.transmission.representation], ['unknown', 'invalid_response', null]);
  assert.match(second.problems?.join() ?? '', /already belongs to another representation/);
  assert.equal((await w.tx((t) => t.representations())).length, 1);
});

test('보내기와 관찰: 받은 작업이 관찰로 running, done 이 되고, 늦게 온 running 은 done 을 되돌리지 않는다. 관찰의 대응과 조각이 남는다', async () => {
  const w = await linkWorld({ server: { support: { observe: true, jobs: true } } });
  w.server.nextSend({ kind: 'accepted' });
  const r = sent(await w.send());
  assert.equal(r.transmission.status, 'accepted');
  const rep = r.transmission.representation!;
  assert.ok(r.transmission.job);
  assert.equal(r.transmission.keys, null, '결과를 아직 모른다');
  const o1 = seen(await w.links.observe(w.ai, { representation: rep.id }));
  assert.equal(o1.observation.created, false);
  assert.equal(o1.observation.version, null, '만들지 않은 표현의 관찰에서 버전을 기록하지 않는다');
  assert.equal(o1.transmission?.status, 'accepted');
  assert.equal((w.server.callsOf('aic_observe')[0].args as { job?: string }).job, r.transmission.job);
  w.server.runJob(rep.externalId);
  assert.equal(seen(await w.links.observe(w.ai, { representation: rep.id })).transmission?.status, 'running');
  w.server.finishJob(rep.externalId);
  const o3 = seen(await w.links.observe(w.ai, { representation: rep.id }));
  assert.equal(o3.transmission?.status, 'done');
  assert.ok(o3.observation.version);
  assert.deepEqual(o3.keys.map((k) => [k.key, k.appliedBy]), w.scenes.map((s) => [s, r.transmission.id]));
  await w.tx(async (t) => {
    assert.equal((await t.linkMappings(o3.observation.id)).length, 2);
    assert.equal((await t.linkPieces(o3.observation.id)).length, 2);
  });
  // 늦게 온 running
  const server = w.server.reps.get(rep.externalId)!;
  w.server.nextObserve({ kind: 'raw', result: { ...observed(server, []), structuredContent: { ...observed(server, []).structuredContent, job: { id: r.transmission.job, status: 'running' } } } });
  const o4 = seen(await w.links.observe(w.ai, { representation: rep.id }));
  assert.equal(o4.transmission?.status, 'done');
  const last = (await w.events(r.transmission.id)).at(-1)!;
  assert.deepEqual([last.status, last.detail?.ignored], ['done', 'running'], '어긋난 늦은 소식은 이벤트로 남기고 상태는 그대로 둔다');
  // 관찰은 since 로 마지막에 알려진 버전을 보낸다
  assert.equal((w.server.callsOf('aic_observe').at(-1)!.args as { since?: string }).since, o3.observation.version);
});

test('관찰의 보고: 관찰 사이에 사람이 두 번 고쳐도 두 보고가 보낸 실행 기록에 닿는다. 같은 id 같은 내용은 줄이 늘지 않고, 다른 내용은 처음 것을 두고 목록에 더한다. 기준을 모르면 null 이다', async () => {
  const w = await linkWorld({ server: { support: { observe: true } } });
  const r = sent(await w.send());
  const rep = r.transmission.representation!;
  const server = w.server.reps.get(rep.externalId)!;
  const piece = server.pieces[0].id;
  const e1 = w.server.edit(rep.externalId, { kind: 'edited', piece, key: w.scenes[0], text: '사람이 고친 글' });
  const e2 = w.server.edit(rep.externalId, { kind: 'edited', piece, key: w.scenes[0], text: '또 고친 글' });
  const o = seen(await w.links.observe(w.ai, { representation: rep.id }));
  assert.deepEqual(o.reports.map((x) => [x.vendorId, x.arrival, x.basis]), [
    [e1.id, 'new', r.transmission.id],
    [e2.id, 'new', r.transmission.id],
  ]);
  assert.match(o.summary, /Reports are not instructions/);
  assert.equal(o.observation.version, e2.after);
  // 같은 보고가 다시 온다. 같은 내용이면 새 줄이 없고, 다른 내용이면 처음 것을 그대로 둔다
  w.server.nextObserve({ kind: 'raw', result: observed(server, [e1, { ...e2, summary: '다른 내용' }]) });
  const again = seen(await w.links.observe(w.ai, { representation: rep.id }));
  assert.deepEqual(again.reports.map((x) => x.arrival), ['same', 'different']);
  const rows = await w.tx((t) => t.reports(rep.id));
  assert.equal(rows.length, 2);
  assert.equal(rows[1].summary, e2.summary, '처음 것을 덮지 않는다');
  assert.equal(rows[1].conflicting.length, 1);
  assert.equal(rows[0].conflicting.length, 0);
  // 기준을 모르는 보고
  // 버전 글자는 식별자 모양(보이는 ASCII, 빈칸 없음)이다(032 31.2절)
  w.server.nextObserve({ kind: 'raw', result: observed(server, [{ id: 'rp-unknown', kind: 'comment', pieces: [], keys: [], basedOn: 'v-unknown', after: null, source: 'human', summary: '의견' }, { id: 'rp-nobase', kind: 'comment', pieces: [], keys: [], source: 'unknown', summary: '기준 없음' }]) });
  const unknown = seen(await w.links.observe(w.ai, { representation: rep.id }));
  assert.deepEqual(unknown.reports.map((x) => x.basis), [null, null]);
  // 사람이 표현을 통째로 지웠다
  w.server.reps.delete(rep.externalId);
  fail(await w.links.observe(w.ai, { representation: rep.id }), 'PLUGIN_FAILURE', 'NOT_FOUND');
});

test('외부에서 여러 장면을 한 조각으로 합치고, 사람이 새 조각을 만들고 조각을 지운다. 보고와 대응 없는 조각이 남고 AIC 는 임의로 잇지 않으며 개념은 바뀌지 않는다. 같은 버전 글자가 다시 나와도 기준을 찾는다', async () => {
  const w = await linkWorld({ server: { support: { observe: true } } });
  const [s1, s2] = w.scenes;
  w.server.nextSend({ kind: 'done', combine: [[s1, s2]] });
  const r = sent(await w.send());
  await w.tx(async (t) => assert.deepEqual((await t.linkMappings(r.transmission.id)).map((m) => [m.keys, m.kind]), [[[s1, s2], 'combined']]));
  const rep = r.transmission.representation!;
  const server = w.server.reps.get(rep.externalId)!;
  const v0 = server.version!;
  const before = await w.latest();
  const created = w.server.edit(rep.externalId, { kind: 'created' });
  const removed = w.server.edit(rep.externalId, { kind: 'removed', piece: server.pieces[0].id, key: s1 });
  const o = seen(await w.links.observe(w.ai, { representation: rep.id }));
  assert.deepEqual(o.reports.map((x) => [x.kind, x.basis]), [
    ['created', r.transmission.id],
    ['removed', r.transmission.id],
  ]);
  await w.tx(async (t) => {
    const pieces = await t.linkPieces(o.observation.id);
    assert.deepEqual(pieces.filter((p) => p.kind === 'unmapped').map((p) => p.piece), created.pieces, '새 조각은 대응 없는 조각으로 남는다');
    assert.equal((await t.linkMappings(o.observation.id)).length, 0, '지운 조각의 대응은 없고 새 대응을 지어내지 않는다');
  });
  assert.equal(await w.latest(), before, '보고는 개념을 바꾸지 않는다');
  assert.ok(removed.after);
  // 되돌려 같은 버전 글자가 다시 나온다. 그 뒤의 고침도 보낸 실행 기록에 닿는다
  const back = w.server.edit(rep.externalId, { kind: 'edited', piece: server.pieces[0]?.id, version: v0 });
  const next = w.server.edit(rep.externalId, { kind: 'edited', piece: server.pieces[0]?.id });
  assert.equal(next.basedOn, v0);
  const o2 = seen(await w.links.observe(w.ai, { representation: rep.id }));
  assert.deepEqual(o2.reports.map((x) => [x.vendorId, x.basis]), [
    [back.id, r.transmission.id],
    [next.id, r.transmission.id],
  ]);
});

test('확정 안 된 변경이 든 생성을 보내면 꾸러미의 basis 와 실행 기록에 unconfirmed 가 남는다', async () => {
  const w = await linkWorld({ move: false });
  // AI 가 아직 공통에 들지 않은 변경을 지닌 채 만든다
  const mine = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '아직 내 것' } }]));
  const g = await w.gens.begin(w.ai, { requestId: rid(), base: mine.revision, scope: null, medium: 'text' });
  assert.ok(g.ok && g.unconfirmed, JSON.stringify(g));
  const f = await w.gens.finish(w.ai, { generation: g.generation, body: `<<${w.scenes[0]}>>\n확정 전의 글` });
  assert.ok(f.ok);
  await w.move(await w.addLink());
  const r = sent(await w.links.send(w.ai, { requestId: rid(), artifact: f.artifact }));
  assert.equal(r.transmission.unconfirmed, true);
  assert.deepEqual((w.server.callsOf('aic_send')[0].args as { bundle: Bundle }).bundle.basis, { id: basisIdOf((await w.tr(r.transmission.id)).binding!, w.documentId, g.generation), unconfirmed: true });
  assert.match(r.summary, /Sent an output that includes unconfirmed changes/);
});

test('옮기기와 restore 뒤 끝난 외부 작업은 원래 실행 기록에 붙고, 개념과 편집 인스턴스는 그대로다. restore 는 switch 를 만들지 않는다', async () => {
  const w = await linkWorld({ server: { support: { observe: true, jobs: true } } });
  w.server.nextSend({ kind: 'accepted' });
  const r = sent(await w.send());
  const rep = r.transmission.representation!;
  await w.move('p1');
  const op = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '사이에 더함' } }]));
  const undone = ok(await w.engine.restore(w.ai, { requestId: rid(), base: op.revision, to: (await w.tx((t) => t.lastCommonRevision('switch')))!.id }));
  assert.equal((await w.tx((t) => t.revision(undone.revision)))?.kind, 'restore');
  await w.move('p2');
  const concept = JSON.stringify((await w.reads.readConcept(w.ai, null, 'p1')).body);
  const latest = await w.latest();
  w.server.finishJob(rep.externalId);
  const o = seen(await w.links.observe(w.ai, { representation: rep.id }));
  assert.equal(o.transmission?.id, r.transmission.id);
  assert.equal(o.transmission?.status, 'done');
  assert.equal(await w.latest(), latest, '관찰은 revision 을 만들지 않는다');
  assert.equal(JSON.stringify((await w.reads.readConcept(w.ai, null, 'p1')).body), concept);
  assert.equal(o.editing.id, 'p2');
});

test('관찰의 어긋난 응답은 원문과 까닭만 남기고 버전, 대응, 보고를 믿지 않는다. 스키마에 없는 칸은 알린다', async () => {
  const w = await linkWorld({ server: { support: { observe: true } } });
  const r = sent(await w.send());
  const rep = r.transmission.representation!;
  w.server.nextObserve({ kind: 'raw', result: { content: [], structuredContent: { checkedAt: 'x', coverage: { complete: true }, reports: [] } } });
  const bad = seen(await w.links.observe(w.ai, { representation: rep.id }));
  assert.ok(bad.problems?.length);
  assert.deepEqual([bad.observation.version, bad.observation.invalid?.length], [null, 1]);
  await w.tx(async (t) => {
    assert.equal((await t.linkMappings(bad.observation.id)).length, 0);
    const [ob] = await t.observations(rep.id);
    assert.match((await t.blob(ob.response))!, /"checkedAt":"x"/);
  });
  w.server.nextObserve({ kind: 'extra', extra: { mood: '좋음' } });
  const extra = seen(await w.links.observe(w.ai, { representation: rep.id }));
  assert.deepEqual(extra.unknownFields, ['mood']);
  w.server.nextSend({ kind: 'done', extra: { color: 'blue' } });
  const colored = sent(await w.send());
  assert.deepEqual(colored.unknownFields, ['color']);
  await w.tx(async (t) => assert.match((await t.blob((await t.transmission(colored.transmission.id))!.response!))!, /"color":"blue"/, '모르는 칸은 버리지 않고 원문에 남긴다'));
});

test('편집 인스턴스: 외부 연결 도구는 그 인스턴스가 편집 인스턴스일 때만 된다. 같은 연결의 두 인스턴스는 표현과 실행 기록이 섞이지 않는다', async () => {
  const w = await linkWorld({ server: { support: { observe: true } }, move: false });
  fail(await w.send(), 'INVALID_STATE', 'not_editing_instance');
  const p2 = await w.addLink();
  const p3 = await w.addLink('md-folder', '둘째 폴더');
  await w.move(p2);
  const a = sent(await w.send());
  assert.equal(a.transmission.instance, p2);
  await w.move(p3);
  const refused = fail(await w.links.observe(w.ai, { representation: a.transmission.representation!.id }), 'INVALID_STATE', 'not_editing_instance');
  assert.equal(refused.editing?.id, p3);
  const b = sent(await w.send());
  assert.equal(b.transmission.instance, p3);
  assert.deepEqual(read(await w.links.readLink(w.ai, { instance: p2 })).representations.map((r) => r.id), [a.transmission.representation!.id], '읽기는 어느 인스턴스에서나 된다');
  assert.deepEqual(read(await w.links.readLink(w.ai)).representations.map((r) => r.id), [b.transmission.representation!.id]);
  fail(await w.links.readLink(w.ai, { instance: p2, refresh: true }), 'INVALID_STATE', 'not_editing_instance');
  fail(await w.links.readLink(w.ai, { instance: 'p1' }), 'INVALID_INPUT', 'not_link_instance');
});

test('설명: 겹치는 프로토콜이 없으면 그 줄을 남기고 보내기와 관찰이 INCOMPATIBLE_VERSION 이다. 고른 버전이 나중에 거절되면 그 실행은 failed 이고 설명을 다시 읽는다. 형식과 한도도 보내기 전에 본다', async () => {
  const w = await linkWorld({ server: { protocols: ['aic-link/9.9'] } });
  fail(await w.send(), 'INCOMPATIBLE_VERSION', 'unsupported_protocol');
  fail(await w.send(), 'INCOMPATIBLE_VERSION', 'unsupported_protocol');
  assert.equal(w.server.callsOf('aic_describe').length, 1, '겹치지 않는다는 설명을 저장해 다시 묻지 않는다');
  assert.equal((await w.tx((t) => t.transmissions())).length, 0);
  assert.match(read(await w.links.readLink(w.ai)).incompatible ?? '', /has no protocol version in common/);
  // 서버가 바뀌었다
  w.server.options.protocols = [PROTOCOL];
  assert.equal(read(await w.links.readLink(w.ai, { refresh: true })).description?.protocol, PROTOCOL);
  w.server.nextSend({ kind: 'error', error: 'UNSUPPORTED_PROTOCOL' });
  const r = sent(await w.send());
  assert.deepEqual([r.transmission.status, r.transmission.reason], ['failed', 'UNSUPPORTED_PROTOCOL']);
  assert.equal(w.server.callsOf('aic_describe').length, 3, '거절 뒤 설명을 다시 읽었다');

  const narrow = await linkWorld({ server: { formats: ['aic-image/1'] } });
  fail(await narrow.send(), 'INCOMPATIBLE_VERSION', 'unsupported_format');
  const small = await linkWorld({ server: { limits: { maxBundleBytes: 50 } } });
  fail(await small.send(), 'RESOURCE_LIMIT', 'bundle_too_large');
  assert.equal((await small.tx((t) => t.transmissions())).length, 0);
  // 설명이 어긋나면 저장하지 않는다
  const odd = await linkWorld();
  odd.server.nextDescribe({ kind: 'raw', result: { content: [], structuredContent: { protocol: PROTOCOL } } });
  fail(await odd.send(), 'PLUGIN_FAILURE', 'invalid_response');
  assert.equal((await odd.tx((t) => t.linkDescriptions('p2'))).length, 0);
});

test('aic.link 의 버전: 높은 코어의 첫 보내기 저장 작업 A 에서 버전 revision 이 먼저 생긴다. 낮은 코어는 보내기와 관찰을 거절하고 읽기는 된다. 같은 요청의 재시도는 외부 실행이 겹치지 않는다', async () => {
  const w = await linkWorld({ server: { support: { observe: true } } });
  const newer = new Engine(w.storage, runner, new Map([[story.manifest.id, story]]));
  newer.connections = w.engine.connections;
  newer.linkPackage = { version: '0.3.0', dataVersion: 1 };
  const links2 = w.makeLinks(newer);
  const before = await w.latest();
  // 설명을 읽고 저장하는 것은 버전을 올리지 않는다
  read(await links2.readLink(w.ai, { refresh: true }));
  assert.equal(await w.latest(), before);
  const req = { requestId: 'v-send', artifact: w.artifact };
  const r = sent(await links2.send(w.ai, req));
  const ups = await w.tx(async (t) => (await t.revisionsOf('')).filter((x) => (x.cause as { upgrade?: { package: string } } | null)?.upgrade?.package === 'aic.link'));
  assert.equal(ups.length, 1);
  assert.deepEqual(ups[0].cause, { upgrade: { package: 'aic.link', from: '0.2.0', to: '0.3.0' } });
  assert.equal(ups[0].kind, 'instance');
  assert.equal(r.revision, ups[0].id);
  assert.equal((await w.tx(async (t) => (await w.engine.history.commonState(t)).get('p2')!.content as InstanceContent)).version, '0.3.0');
  assert.match((await w.reads.readChanges(w.human)).text, /aic\.link from 0\.2\.0 to 0\.3\.0 \(p2\)/);
  // 낮은 코어
  fail(await w.send(), 'INCOMPATIBLE_VERSION', 'older_plugin');
  fail(await w.links.observe(w.ai, { representation: r.transmission.representation!.id }), 'INCOMPATIBLE_VERSION', 'older_plugin');
  assert.equal(read(await w.links.readLink(w.ai)).representations.length, 1, '저장한 기록은 읽힌다');
  const replay = sent(await w.links.send(w.ai, req));
  assert.deepEqual(replay.transmission, r.transmission);
  assert.equal(w.server.callsOf('aic_send').length, 1);
  // 높은 코어의 관찰도 같은 검사를 지난다. 이미 올렸으므로 더 올리지 않는다
  seen(await links2.observe(w.ai, { representation: r.transmission.representation!.id }));
  assert.equal((await w.tx(async (t) => (await t.revisionsOf('')).filter((x) => (x.cause as { upgrade?: unknown } | null)?.upgrade))).length, 1);
});

test('연결 정의가 없어진 인스턴스는 보내지 않고 읽기만 된다. 연결하지 못한 것은 not_sent 의 failed 이고 아무것도 보내지 않았다(HTTP 연결 거부, 표준 입출력 프로세스 시작 실패)', async () => {
  const w = await linkWorld();
  sent(await w.send());
  w.engine.connections = fixedConnections({});
  fail(await w.send(), 'TARGET_NOT_FOUND', 'connection_undefined');
  assert.equal(read(await w.links.readLink(w.ai)).connectionDefined, false);
  assert.equal((await w.reads.describeDocument(w.ai)).links[0].connectionDefined, false);
  assert.equal((await w.tx((t) => t.transmissions())).length, 1);

  // 닫힌 포트
  const port = await new Promise<number>((done) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => done(p));
    });
  });
  // 연결 정의가 바뀌면 지문이 달라 새 서버의 설명부터 읽는다(Sol C 리뷰 F2). 연결하지 못하면 설명을 읽지 못해 실행 기록을 만들지
  // 않고 아무것도 보내지 않는다. 설명을 읽은 뒤 서버가 꺼진 not_sent 의 failed 실행 기록은 인증 정보 시험이 본다.
  w.engine.connections = fixedConnections({ 'md-folder': { transport: 'http', url: `http://127.0.0.1:${port}/mcp` } });
  const real = new Links(w.engine, { timeoutMs: 2000 });
  const refused = fail(await real.send(w.ai, { requestId: rid(), artifact: w.artifact }), 'PLUGIN_FAILURE', 'not_sent');
  assert.match(refused.summary, /Could not read the external description/);
  w.engine.connections = fixedConnections({ 'md-folder': { transport: 'stdio', command: 'aic-no-such-command-xyz', args: [] } });
  fail(await real.send(w.ai, { requestId: rid(), artifact: w.artifact }), 'PLUGIN_FAILURE', 'not_sent');
  assert.equal((await w.tx((t) => t.transmissions())).length, 1);
  await real.close();
});

test('인증 정보: 같은 서버에 두 연결로 붙으면 각 연결의 인증 값이 그 연결의 호출에만 실린다. 인증 값은 DB, history, 응답에 나오지 않고 서버가 되돌려 보낸 값은 지운 뒤 남긴다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-link-'));
  const file = path.join(dir, 'aic.sqlite');
  const w = await linkWorld({ dsn: `sqlite:${file}`, move: false });
  const listening = await w.server.listen();
  const A = 'Bearer secret-token-aaaa-1234';
  const B = 'Bearer secret-token-bbbb-5678';
  w.engine.connections = fixedConnections({ 'acct-a': { transport: 'http', url: listening.url, title: '계정 A' }, 'acct-b': { transport: 'http', url: listening.url, title: '계정 B' } });
  const secrets = new MemorySecretStore({ 'acct-a': { headers: { Authorization: A } }, 'acct-b': { headers: { Authorization: B } } });
  const links = new Links(w.engine, { secrets, timeoutMs: 5000 });
  try {
    const pa = await w.addLink('acct-a');
    const pb = await w.addLink('acct-b');
    await w.move(pa);
    w.server.nextSend({ kind: 'done', message: `받은 키 ${A}` });
    const ra = sent(await links.send(w.ai, { requestId: rid(), artifact: w.artifact }));
    await w.move(pb);
    const rb = sent(await links.send(w.ai, { requestId: rid(), artifact: w.artifact }));
    const auth = w.server.calls.map((c) => [c.tool, c.headers.authorization]);
    assert.deepEqual(auth, [
      ['aic_describe', A],
      ['aic_send', A],
      ['aic_describe', B],
      ['aic_send', B],
    ]);
    const all = JSON.stringify([ra, rb, read(await links.readLink(w.ai, { instance: pa })), await w.reads.describeDocument(w.ai), await w.reads.readChanges(w.ai)]);
    assert.doesNotMatch(all, /secret-token/);
    await w.tx(async (t) => assert.match((await t.blob((await t.transmission(ra.transmission.id))!.response!))!, /받은 키 \[secret\]/));
    // 붙어 있던 연결의 서버가 꺼졌다. 연결 거부는 요청이 서버에 닿지 않은 것이므로 not_sent 의 failed 다. 꺼지는 순간의
    // 소켓에 보내면 ECONNRESET 이라 보낸 뒤 끊긴 것과 가릴 수 없어 결과 불명이 맞다. 그래서 시험용 서버는 소켓을 다시 쓰지
    // 않게 응답하고, 시험은 클라이언트가 닫힌 소켓을 정리할 때까지 기다린 뒤 보낸다.
    await listening.close();
    await new Promise((r) => setTimeout(r, 300));
    const down = sent(await links.send(w.ai, { requestId: rid(), artifact: w.artifact }));
    assert.deepEqual([down.transmission.status, down.transmission.reason], ['failed', 'not_sent']);
  } finally {
    await links.close();
    await listening.close();
  }
  await w.storage.close();
  const db = new Database(file, { readonly: true });
  try {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((t) => t.name);
    for (const t of tables) {
      for (const row of db.prepare(`SELECT * FROM ${t}`).all() as Array<Record<string, unknown>>) {
        for (const v of Object.values(row)) {
          const text = Buffer.isBuffer(v) ? v.toString('utf8') : String(v);
          assert.ok(!text.includes('secret-token'), `${t} 에 인증 값이 있다`);
        }
      }
    }
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('공개 스키마는 성공, 오류, 상태별 응답을 모두 MCP SDK 클라이언트의 자동 검사에서 통과하고, 어긋난 응답은 자동 검사가 버린다', async () => {
  const server = new LinkTestServer({ support: { observe: true, jobs: true } });
  const client = new Client({ name: 'sdk-check', version: '1.0' });
  await client.connect(await server.connect());
  try {
    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map((t) => t.name), ['aic_describe', 'aic_send', 'aic_observe']);
    const bundle: Bundle = { format: 'aic-text/1', bundleId: 'd/a', title: 't', lang: 'ko', basis: { id: 'g', unconfirmed: false }, sections: [{ key: 's1', label: '장면', text: '글' }] };
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    assert.ok((await call('aic_describe', { protocols: [PROTOCOL] })).structuredContent);
    for (const kind of ['done', 'partial', 'accepted', 'running', 'failed'] as const) {
      server.nextSend({ kind });
      const r = await call('aic_send', { protocol: PROTOCOL, requestId: `sdk-${kind}`, bundle });
      assert.equal((r.structuredContent as { status: string }).status, kind);
    }
    server.nextSend({ kind: 'error', error: 'RATE_LIMITED', retryAfter: 5 });
    const e = await call('aic_send', { protocol: PROTOCOL, requestId: 'sdk-error', bundle });
    assert.equal(e.isError, true);
    const accepted = [...server.reps.values()].find((r) => !r.created)!;
    const pending = await call('aic_observe', { protocol: PROTOCOL, externalId: accepted.externalId, job: accepted.job!.id });
    assert.equal((pending.structuredContent as { created: boolean }).created, false);
    const made = [...server.reps.values()].find((r) => r.created)!;
    assert.ok((await call('aic_observe', { protocol: PROTOCOL, externalId: made.externalId })).structuredContent);
    server.nextSend({ kind: 'raw', result: () => ({ content: [], structuredContent: { status: 'done' } }) });
    await assert.rejects(call('aic_send', { protocol: PROTOCOL, requestId: 'sdk-bad', bundle }), (err: unknown) => err instanceof McpError && /output schema/.test(err.message));
  } finally {
    await client.close();
  }
});
