// 사람이 고르는 연결 설정(032 32절). 제조사가 options 의 맨 위 칸에 x-aic-chosenBy: "person" 을 붙이면 그 값은 사람만 외부 연결 화면에서
// 고르고(Links.chooseOption), 코어가 보내기와 갱신 때 options 에 넣는다. AI 가 그 칸을 넣으면 person_option, 고른 값이 지금 설명의 목록에
// 없으면 person_option_stale 로 실행 기록 없이 거절한다. 고른 값은 인스턴스 내용(chosen)에 있고 연결의 지문에 들지 않는다. AIC 의
// 클라이언트와 시험용 서버는 실제 MCP SDK 의 Client 와 Server 로 메모리 안에서 붙는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LinkSendOk, LinkUpdateOk, LinkUpdatePreview, OperationFail, OperationOk, RecordId } from '@aic/protocol';
import {
  connectionBinding,
  Engine,
  fixedConnections,
  Generations,
  Links,
  LINK_VERSION,
  Switches,
  type ConnectionDef,
  type InstanceContent,
  type LinkRead,
  type LinkScreenRead,
  type LinksOptions,
} from '../../packages/core/src/index.ts';
import { LinkTestServer, type LinkServerOptions } from '../fixtures/link-server.ts';
import { fail, ok, runner, sample, story, world } from './helpers.ts';

let n = 0;
const rid = (p = 'po') => `${p}-${(n += 1)}`;

function okOf<T extends { ok: true }>(r: T | OperationFail): T {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as T;
}

/** 4.1절의 예. project 는 사람이 고르고, summary 는 AI 가 정한다. */
const OPTIONS = {
  type: 'object',
  properties: {
    project: {
      type: 'string',
      enum: ['p-3f9a1c', 'p-77b02e'],
      'x-aic-chosenBy': 'person',
      'x-aic-labels': { 'p-3f9a1c': 'AiCommunicator', 'p-77b02e': 'contents:novel:scratch' },
      description: 'Where saves go. Unset means the account Main project.',
    },
    summary: { type: 'string', maxLength: 300 },
  },
};

interface Setup {
  server?: LinkServerOptions;
  def?: Partial<Extract<ConnectionDef, { transport: 'http' }>>;
  links?: Omit<LinksOptions, 'transports'>;
  /** 외부 연결 인스턴스를 더할 때의 aic.link 버전. 빼면 지금 코어의 것이다. */
  linkVersion?: string;
}

/**
 * 스토리 p1 에 장면 둘과 결과물 하나를 두고, 연결 vendor 로 외부 연결 인스턴스를 더해 옮긴다. 시험용 서버의 설명은 OPTIONS 를 options 로
 * 밝힌다(server.description 으로 바꾼다).
 */
async function personWorld(opts: Setup = {}) {
  const w = await world();
  const server = new LinkTestServer({ support: { update: true, observe: true, conditionalUpdate: true, idempotentRequests: true }, description: { options: OPTIONS }, ...opts.server });
  let def: ConnectionDef = { transport: 'http', url: 'http://vendor.test/mcp', title: '기록 도구', ...opts.def } as ConnectionDef;
  const setDef = (d: ConnectionDef) => {
    def = d;
    w.engine.connections = fixedConnections({ vendor: def });
  };
  setDef(def);
  const transports: LinksOptions['transports'] = () => server.connect();
  const makeLinks = (engine: Engine = w.engine, more: Partial<LinksOptions> = {}) => new Links(engine, { transports, ...opts.links, ...more });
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
    return f.artifact;
  };
  const art1 = await make('영희가 도착한다', '떠올린다');
  const art2 = await make('영희가 역에 닿는다', '여름을 떠올린다');
  const saved = w.engine.linkPackage;
  if (opts.linkVersion) w.engine.linkPackage = { version: opts.linkVersion, dataVersion: saved.dataVersion };
  const added = ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), connection: 'vendor' })) as OperationOk & { instance: RecordId };
  w.engine.linkPackage = saved;
  const link = added.instance;
  const p = await sw.propose(w.ai, { requestId: rid(), base: await w.latest(), to: link });
  assert.ok(p.ok, JSON.stringify(p));
  const c = await sw.act(w.human, { requestId: rid(), base: await w.latest(), proposal: p.proposal.id, action: 'agree' });
  assert.ok(c.ok && c.switched, JSON.stringify(c));
  const send = async (extra: Record<string, unknown> = {}, by = links) => by.send(w.ai, { requestId: rid('send'), artifact: art1, ...extra });
  const read = async (refresh = false, by = links) => okOf<LinkRead>(await by.readLink(w.ai, refresh ? { refresh } : {}));
  const screen = async (by = links) => okOf<LinkScreenRead>(await by.readLinkScreen(w.human, link));
  /** 사람(기본)이나 AI 가 화면에서 고른다. value 가 null 이면 고르지 않음이다. */
  const choose = async (value: string | null, field = 'project', who: typeof w.human | typeof w.ai = w.human, by = links) =>
    by.chooseOption(who, { requestId: rid('choose'), base: await w.latest(), instance: link, field, value });
  const content = () => w.tx(async (t) => (await w.engine.history.commonState(t)).get(link)!.content as InstanceContent);
  const tr = (id: string) => w.tx(async (t) => (await t.transmission(id))!);
  return { ...w, server, links, makeLinks, setDef, def: () => def, scenes, art1, art2, link, send, read, screen, choose, content, tr };
}

const sentOk = (r: LinkSendOk | OperationFail) => okOf<LinkSendOk>(r);
const lastArgs = (w: { server: LinkTestServer }, tool: string) => {
  const calls = w.server.callsOf(tool);
  return calls[calls.length - 1].args;
};

test('화면과 저장: 사람이 고르면 인스턴스 내용의 chosen 에 두고 사람의 변경(kind instance)으로 history 에 남는다. 고르지 않음은 칸을 지운다. AI 는 바꾸지 못한다', async () => {
  const w = await personWorld();
  // 설명을 받기 전에는 고를 칸을 모른다
  fail(await w.choose('p-3f9a1c'), 'INVALID_INPUT', 'person_option_unknown');
  await w.read(true);
  const before = await w.latest();
  const r = ok(await w.choose('p-3f9a1c')) as OperationOk & { instance: string };
  assert.equal(r.instance, w.link);
  assert.deepEqual((await w.content()).chosen, { project: 'p-3f9a1c' });
  const rev = (await w.tx((t) => t.revision(r.revision)))!;
  assert.equal(rev.kind, 'instance');
  assert.equal(rev.participant, w.human.participant);
  assert.deepEqual(rev.cause, { chooseOption: { instance: w.link, field: 'project', from: null, to: 'p-3f9a1c' } });
  assert.notEqual(r.revision, before);
  // history 의 요약은 칸 이름과 선택 키만 적는다. 이름(바깥 글)은 AI 가 읽는 history 에 넣지 않는다
  const changes = (await w.reads.readChanges(w.ai)).text;
  assert.match(changes, new RegExp(`Connection setting changed: project of ${w.link} from not chosen to p-3f9a1c \\(chosen by the person\\)`));
  assert.doesNotMatch(changes, /AiCommunicator/);

  // 바꾸기와 고르지 않음
  ok(await w.choose('p-77b02e'));
  assert.deepEqual((await w.content()).chosen, { project: 'p-77b02e' });
  ok(await w.choose(null));
  assert.equal('chosen' in (await w.content()), false, '하나도 고르지 않았으면 칸이 없다');
  fail(await w.choose(null), 'INVALID_INPUT');

  // AI 는 바꾸지 못한다. 목록에 없는 값, 사람이 고르는 칸이 아닌 칸, 모양이 틀린 값도 거절한다. 거절은 아무것도 남기지 않는다
  const at = await w.latest();
  fail(await w.choose('p-3f9a1c', 'project', w.ai), 'PERMISSION_DENIED', 'person_only');
  fail(await w.choose('p-nope'), 'INVALID_INPUT', 'person_option_unknown');
  fail(await w.choose('x', 'summary'), 'INVALID_INPUT', 'person_option_unknown');
  fail(await w.choose('two words'), 'INVALID_INPUT');
  fail(await w.choose('p-3f9a1c', 'bad name'), 'INVALID_INPUT');
  fail(await w.links.chooseOption(w.human, { requestId: rid(), base: at, instance: 'p1', field: 'project', value: 'p-3f9a1c' }), 'INVALID_INPUT', 'not_link_instance');
  assert.equal(await w.latest(), at);
});

test('지문에 들지 않음: 고르기 전과 뒤의 연결 지문이 같고, 고른 뒤 설명을 다시 읽지 않으며, 그 연결로 만든 표현의 관찰과 갱신이 connection_changed 가 되지 않는다', async () => {
  const w = await personWorld();
  const first = sentOk(await w.send());
  const binding = (await w.tr(first.transmission.id)).binding;
  assert.equal(binding, connectionBinding(w.def(), null));
  const describes = w.server.callsOf('aic_describe').length;
  ok(await w.choose('p-77b02e'));
  assert.equal(w.server.callsOf('aic_describe').length, describes, '고른다고 설명을 다시 읽지 않는다');
  const second = sentOk(await w.send());
  assert.equal((await w.tr(second.transmission.id)).binding, binding);
  assert.equal(w.server.callsOf('aic_describe').length, describes, '보낼 때도 같은 지문이라 설명을 다시 읽지 않는다');
  const rep = first.transmission.representation!.id;
  okOf(await w.links.observe(w.ai, { representation: rep }));
  const dry = okOf<LinkUpdatePreview>((await w.links.update(w.ai, { representation: rep, artifact: w.art2, dryRun: true })) as LinkUpdatePreview | OperationFail);
  const u = okOf<LinkUpdateOk>((await w.links.update(w.ai, { requestId: rid(), representation: rep, artifact: w.art2, expectedVersion: dry.expectedVersion! })) as LinkUpdateOk | OperationFail);
  assert.equal(u.transmission.status, 'done');
  assert.equal(w.server.callsOf('aic_describe').length, describes);
});

test('보낼 때 넣기: 사람이 고른 값을 코어가 options 에 넣고 AI 의 options 와 합친다. 고르지 않은 칸은 넣지 않는다. 고정한 요청에도 같은 options 가 있다', async () => {
  const w = await personWorld();
  // 고르지 않으면 options 칸이 없다(앞과 같다)
  sentOk(await w.send());
  assert.equal('options' in lastArgs(w, 'aic_send'), false);
  sentOk(await w.send({ options: { summary: '요약' } }));
  assert.deepEqual(lastArgs(w, 'aic_send').options, { summary: '요약' }, '고르지 않은 칸은 보내지 않는다');

  ok(await w.choose('p-77b02e'));
  const r = sentOk(await w.send({ options: { summary: '요약' } }));
  assert.deepEqual(lastArgs(w, 'aic_send').options, { summary: '요약', project: 'p-77b02e' });
  const fixed = await w.tx(async (t) => JSON.parse((await t.blob((await t.transmission(r.transmission.id))!.vendorRequest))!));
  assert.deepEqual(fixed.options, { summary: '요약', project: 'p-77b02e' });
  sentOk(await w.send());
  assert.deepEqual(lastArgs(w, 'aic_send').options, { project: 'p-77b02e' }, 'AI 가 options 를 주지 않아도 고른 값은 간다');

  // 갱신도 같다
  const rep = r.transmission.representation!.id;
  okOf(await w.links.observe(w.ai, { representation: rep }));
  const dry = okOf<LinkUpdatePreview>((await w.links.update(w.ai, { representation: rep, artifact: w.art2, dryRun: true })) as LinkUpdatePreview | OperationFail);
  assert.match(dry.summary, /Settings the person chooses \(.*\): project is p-77b02e/);
  okOf<LinkUpdateOk>((await w.links.update(w.ai, { requestId: rid(), representation: rep, artifact: w.art2, expectedVersion: dry.expectedVersion! })) as LinkUpdateOk | OperationFail);
  assert.deepEqual(lastArgs(w, 'aic_update').options, { project: 'p-77b02e' });
});

test('AI 의 person_option: AI 가 낸 options 에 사람이 고르는 칸이 있으면 실행 기록과 제조사 호출 없이 INVALID_INPUT 이다. 보내기와 갱신 모두, 비용 확인과 유료 호출 한도보다 먼저다', async () => {
  // 유료이고 한도가 0 이라 비용 확인까지 가면 paid_call_limit 이 된다
  const w = await personWorld({ server: { costs: { send: 'paid', update: 'paid' } }, def: { paidCallsPerHour: 0 } });
  const refused = fail(await w.send({ options: { project: 'p-3f9a1c', summary: '요약' } }), 'INVALID_INPUT', 'person_option');
  assert.deepEqual(refused.details, { fields: ['project'] });
  assert.match(refused.summary, /project in options are fields the person chooses on the external connection screen\. The AI does not put them in\. Nothing was sent/);
  assert.equal(w.server.callsOf('aic_send').length, 0);
  assert.equal((await w.tx((t) => t.transmissions())).length, 0, '실행 기록이 없다');
  // 사람이 같은 값을 골랐어도 AI 는 넣지 못한다
  ok(await w.choose('p-3f9a1c'));
  fail(await w.send({ options: { project: 'p-3f9a1c' } }), 'INVALID_INPUT', 'person_option');
  // 칸을 빼면 다음 검사(유료 호출 한도)로 간다
  fail(await w.send({ options: { summary: '요약' } }), 'RESOURCE_LIMIT', 'paid_call_limit');

  const u = await personWorld();
  const r = sentOk(await u.send());
  const rep = r.transmission.representation!.id;
  okOf(await u.links.observe(u.ai, { representation: rep }));
  const dry = okOf<LinkUpdatePreview>((await u.links.update(u.ai, { representation: rep, artifact: u.art2, dryRun: true })) as LinkUpdatePreview | OperationFail);
  fail(await u.links.update(u.ai, { requestId: rid(), representation: rep, artifact: u.art2, expectedVersion: dry.expectedVersion!, options: { project: 'p-77b02e' } }), 'INVALID_INPUT', 'person_option');
  assert.equal(u.server.callsOf('aic_update').length, 0);
  assert.equal((await u.tx((t) => t.transmissions())).length, 1);
});

test('모양이 맞지 않는 표시: 화면에서 고르지 못하고 보내지 않으며, AI 가 그 칸을 넣어도 person_option 이다. 까닭은 읽기의 personProblems 에 있다', async () => {
  const options = { type: 'object', properties: { project: { type: 'string', 'x-aic-chosenBy': 'person' }, must: { type: 'string', enum: ['a'], 'x-aic-chosenBy': 'person' } }, required: ['must'] };
  const w = await personWorld({ server: { description: { options } } });
  const r = await w.read(true);
  // 저장한 설명은 정규 JSON 이라 칸은 이름 차례다
  assert.deepEqual(
    r.personOptions.map((o) => [o.field, o.declared, o.chosen]),
    [
      ['must', 'unsupported', null],
      ['project', 'unsupported', null],
    ],
  );
  assert.equal(r.personProblems.length, 2);
  assert.match(r.text, /project was stated in a shape the vendor does not support, so it is not chosen and not sent/);
  fail(await w.choose('anything'), 'INVALID_INPUT', 'person_option_unknown');
  fail(await w.choose('a', 'must'), 'INVALID_INPUT', 'person_option_unknown');
  fail(await w.send({ options: { project: 'free text' } }), 'INVALID_INPUT', 'person_option');
  fail(await w.send({ options: { must: 'a' } }), 'INVALID_INPUT', 'person_option');
  assert.equal(w.server.callsOf('aic_send').length, 0);
  // 사람의 화면에도 까닭이 있다
  assert.equal((await w.screen()).link.personProblems.length, 2);
});

test('person_option_stale: 고른 값이 다시 읽은 설명의 목록에 없으면 실행 기록 없이 INVALID_STATE 이고 조용히 빼고 보내지 않는다. 비용 확인보다 먼저다. 사람이 다시 고르면 같은 요청 id 로 보낸다', async () => {
  const w = await personWorld({ server: { costs: { send: 'unknown', update: 'unknown' } } });
  await w.read(true);
  ok(await w.choose('p-77b02e'));
  // 제조사의 목록에서 p-77b02e 가 빠졌다. AI 가 설명을 다시 읽는다
  w.server.options.description = { options: { ...OPTIONS, properties: { ...OPTIONS.properties, project: { ...OPTIONS.properties.project, enum: ['p-3f9a1c', 'p-new000'] } } } };
  const r = await w.read(true);
  assert.deepEqual(r.personOptions.map((o) => [o.field, o.chosen, o.stale]), [['project', 'p-77b02e', true]]);
  assert.match(r.text, /project is p-77b02e \(not in the vendor's list\. It is not sent until the person chooses again\)/);
  const screen = await w.screen();
  assert.equal(screen.link.personOptions[0].stale, true, '사람의 화면에도 보인다');

  // 설명 번호 없이 보내도 비용 확인(cost_unconfirmed)보다 먼저 걸린다
  const req = { requestId: 'stale-send', artifact: w.art1 };
  const refused = fail(await w.links.send(w.ai, req), 'INVALID_STATE', 'person_option_stale');
  assert.deepEqual(refused.details, { description: r.description!.id, fields: [{ field: 'project', value: 'p-77b02e' }] });
  assert.match(refused.summary, /Nothing was sent\. Sending it as not chosen would change the setting without the person knowing, so it was not sent\. Ask the person to choose again on the external connection screen/);
  assert.equal(w.server.callsOf('aic_send').length, 0);
  assert.equal((await w.tx((t) => t.transmissions())).length, 0);

  // 사람이 다시 고르면 같은 요청 id 로 보낸다. 거절은 기록을 남기지 않았고 요청의 같음에 고른 값이 들지 않는다
  ok(await w.choose('p-new000'));
  fail(await w.links.send(w.ai, req), 'INVALID_STATE', 'cost_unconfirmed');
  const done = sentOk(await w.links.send(w.ai, { ...req, descriptionId: r.description!.id }));
  assert.equal(done.transmission.status, 'done');
  assert.deepEqual(lastArgs(w, 'aic_send').options, { project: 'p-new000' });

  // 칸이 설명에서 아예 없어져도(프로젝트가 고정된 연결) 같다. 사람이 고르지 않음으로 바꾸면 보낸다
  w.server.options.description = { options: { type: 'object', properties: { summary: { type: 'string' } } } };
  const gone = await w.read(true);
  assert.deepEqual(gone.personOptions, [{ field: 'project', chosen: 'p-new000', values: [], declared: 'absent', stale: true }]);
  fail(await w.links.send(w.ai, { requestId: rid(), artifact: w.art1, descriptionId: gone.description!.id }), 'INVALID_STATE', 'person_option_stale');
  ok(await w.choose(null));
  sentOk(await w.links.send(w.ai, { requestId: rid(), artifact: w.art1, descriptionId: gone.description!.id }));
  assert.equal('options' in lastArgs(w, 'aic_send'), false);
});

test('같은 요청 id 의 다시 보내기: 결과를 모르는 보내기를 다시 보낼 때는 고정한 요청을 그대로 보낸다. 그 사이 사람이 값을 바꿔도 첫 요청의 값이다', async () => {
  const w = await personWorld({ links: { timeoutMs: 1000 } });
  await w.read(true);
  ok(await w.choose('p-3f9a1c'));
  w.server.nextSend({ kind: 'hang', apply: true });
  const req = { requestId: 'lost-person', artifact: w.art1 };
  const r = sentOk(await w.links.send(w.ai, req));
  assert.equal(r.transmission.status, 'unknown');
  ok(await w.choose('p-77b02e'));
  const again = sentOk(await w.links.send(w.ai, req));
  assert.equal(again.transmission.id, r.transmission.id);
  const calls = w.server.callsOf('aic_send');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].raw, calls[0].raw, '다시 보내기는 고정한 바이트 그대로다');
  assert.deepEqual(calls[1].args.options, { project: 'p-3f9a1c' });
  // 새 요청은 지금 고른 값이다
  sentOk(await w.send());
  assert.deepEqual(lastArgs(w, 'aic_send').options, { project: 'p-77b02e' });
});

test('AI 읽기에 보임: read_link 와 describe_document 에 칸 이름과 고른 값(고르지 않았으면 null)이 있고, AI 의 options 스키마에 사람이 고르는 칸임이 적힌다. 이름과 칸 설명은 사람의 화면에만 있다', async () => {
  const w = await personWorld();
  const before = await w.read(true);
  assert.deepEqual(before.personOptions, [{ field: 'project', chosen: null, values: ['p-3f9a1c', 'p-77b02e'], declared: 'choice', stale: false }]);
  assert.deepEqual(before.personProblems, []);
  assert.match(before.text, /Settings the person chooses \(only the person chooses them on the external connection screen\. The AI does not put these fields in options; the core puts in the chosen values when sending\): project is not chosen \(not sent\)/);
  const shown = before.description!.options as { properties: Record<string, Record<string, unknown>> };
  assert.equal(shown.properties.project['x-aic-chosenBy'], 'person');
  assert.equal(shown.properties.summary['x-aic-chosenBy'], undefined);
  assert.equal(JSON.stringify(before).includes('AiCommunicator'), false, 'AI 의 읽기에 선택 키의 이름이 없다');
  assert.equal(JSON.stringify(before).includes('x-aic-labels'), false);

  ok(await w.choose('p-77b02e'));
  const after = await w.read();
  assert.equal(after.personOptions[0].chosen, 'p-77b02e');
  assert.match(after.text, /project is p-77b02e/);
  const doc = (await w.reads.describeDocument(w.ai)).links[0];
  assert.deepEqual(doc.personOptions, [{ field: 'project', chosen: 'p-77b02e', values: ['p-3f9a1c', 'p-77b02e'], declared: 'choice', stale: false }]);

  const screen = await w.screen();
  assert.deepEqual(screen.link.personOptions[0].labels, { 'p-3f9a1c': 'AiCommunicator', 'p-77b02e': 'contents:novel:scratch' });
  assert.equal(screen.link.personOptions[0].note, 'Where saves go. Unset means the account Main project.');
  // AI 키로 화면 읽기를 불러도 AI 의 읽기다
  const aiScreen = okOf<LinkScreenRead>(await w.links.readLinkScreen(w.ai, w.link));
  assert.equal(aiScreen.link.personOptions[0].labels, undefined);
});

test('aic.link 버전: 고르기는 쓰기라 옛 인스턴스(0.1.0)의 버전을 먼저 올린다. 옛 내용은 고른 것이 없는 것으로 읽힌다. 낮은 코어는 고르지도 보내지도 못한다', async () => {
  assert.equal(LINK_VERSION, '0.2.0');
  const w = await personWorld({ linkVersion: '0.1.0' });
  assert.equal((await w.content()).version, '0.1.0');
  const old = await w.read(true);
  assert.equal(old.personOptions[0].chosen, null, '옛 내용은 chosen 이 없어 고르지 않음이다');
  const r = ok(await w.choose('p-3f9a1c'));
  const ups = await w.tx(async (t) => (await t.revisionsOf('')).filter((x) => (x.cause as { upgrade?: { package: string } } | null)?.upgrade?.package === 'aic.link'));
  assert.equal(ups.length, 1);
  assert.deepEqual(ups[0].cause, { upgrade: { package: 'aic.link', from: '0.1.0', to: '0.2.0' } });
  assert.ok(Number(ups[0].id.slice(1)) < Number(r.revision.slice(1)), '버전 revision 이 먼저다');
  assert.deepEqual(await w.content(), { package: 'aic.link', version: '0.2.0', dataVersion: 1, active: true, connection: 'vendor', title: '기록 도구', chosen: { project: 'p-3f9a1c' } });

  // 0.1.0 코어는 chosen 을 모르고 보내므로 거절된다
  const older = new Engine(w.storage, runner, new Map([[story.manifest.id, story]]));
  older.connections = w.engine.connections;
  older.linkPackage = { version: '0.1.0', dataVersion: 1 };
  const links1 = w.makeLinks(older);
  fail(await links1.send(w.ai, { requestId: rid(), artifact: w.art1 }), 'INCOMPATIBLE_VERSION', 'older_plugin');
  fail(await w.choose('p-77b02e', 'project', w.human, links1), 'INCOMPATIBLE_VERSION', 'older_plugin');
  assert.equal(w.server.callsOf('aic_send').length, 0);
});
