// 사람이 고르는 연결 설정의 화면 쪽(032 32절). 호스트 API(POST link-option)는 실제 HTTP 로 부르고 사람 키로만 바꾼다. 그리는 함수
// (host.js 의 personOptionsView)는 vm 으로 돌리고 DOM 대신 만든 노드를 들여다본다. 글은 글 노드(문자열 자식)로만 들어간다.
import { koreanHost } from './host-lang.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import type { LinkSendOk, OperationOk } from '@aic/protocol';
import { AI_ID, Auth, Engine, fixedConnections, Generations, HUMAN_ID, Links, openStorage, Reads, Switches, type InstanceContent, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { ok, runner, story } from '../conformance/helpers.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';

const OPTIONS = {
  type: 'object',
  properties: {
    project: { type: 'string', enum: ['p-1', 'p-2'], 'x-aic-chosenBy': 'person', 'x-aic-labels': { 'p-1': '<b>첫 프로젝트</b>' }, description: '저장할 곳' },
  },
};

let storage: Storage;
let server: CoreServer;
let engine: Engine;
let links: Links;
let aiKey: string;
let humanKey: string;
let n = 0;
const rid = () => `e2e-po-${(n += 1)}`;
const tool = new LinkTestServer({ description: { options: OPTIONS } });

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  engine = new Engine(storage, runner, plugins);
  engine.connections = fixedConnections({ vendor: { transport: 'http', url: 'http://vendor.test/mcp', title: '기록 도구' } });
  links = new Links(engine, { transports: () => tool.connect() });
  server = await startCoreServer({ engine, auth, plugins, port: 0, links });
});

after(async () => {
  await server.close();
  await links.close();
  await storage.close();
});

const api = async (path: string, key: string, body?: unknown) =>
  (
    await fetch(`${server.url}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  ).json();

test('POST link-option: 사람 키로 고르면 인스턴스의 chosen 이 바뀌고 다음 보내기에 들어간다. AI 키는 PERMISSION_DENIED 이고 아무것도 바뀌지 않는다. 화면 읽기의 이름은 사람 키에만 있다', async () => {
  const reads = new Reads(engine);
  const gens = new Generations(engine, reads);
  const sw = new Switches(engine);
  const made = await engine.createDocument({ participant: AI_ID }, { title: '고르기', plugin: 'aic.story' });
  const doc = made.documentId;
  const ai = { documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } };
  const human = { documentId: doc, participant: HUMAN_ID };
  const latest = () => storage.transaction(doc, async (t) => (await t.latestRevision())!);
  const r = ok(await engine.apply(ai, { requestId: rid(), base: made.revision, steps: [{ op: 'row.add', as: '$s1', input: { list: 'scene', lines: ['장면 1'] } }] }));
  const g = await gens.begin(ai, { requestId: rid(), base: r.revision, scope: null, medium: 'text' });
  assert.ok(g.ok, JSON.stringify(g));
  const f = await gens.finish(ai, { generation: g.generation, body: `<<${r.ids.$s1}>>\n영희가 온다` });
  assert.ok(f.ok, JSON.stringify(f));
  const added = ok(await engine.addInstance(ai, { requestId: rid(), base: await latest(), connection: 'vendor' })) as OperationOk & { instance: string };
  const p = await sw.propose(ai, { requestId: rid(), base: await latest(), to: added.instance });
  assert.ok(p.ok, JSON.stringify(p));
  const c = await sw.act(human, { requestId: rid(), base: await latest(), proposal: p.proposal.id, action: 'agree' });
  assert.ok(c.ok && c.switched, JSON.stringify(c));
  assert.equal((await links.readLink(ai, { refresh: true })).ok, true);

  const path = `/api/documents/${doc}/link-option`;
  const before = await latest();
  const refused = await api(path, aiKey, { base: before, instance: added.instance, field: 'project', value: 'p-1' });
  assert.deepEqual([refused.ok, refused.error, refused.reason], [false, 'PERMISSION_DENIED', 'person_only']);
  assert.equal(await latest(), before);
  const done = await api(path, humanKey, { base: before, instance: added.instance, field: 'project', value: 'p-1' });
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.match(done.summary, /Connection setting changed: project of p\d+ from not chosen to p-1 \(chosen by the person\)/);
  const content = await storage.transaction(doc, async (t) => (await engine.history.commonState(t)).get(added.instance)!.content as InstanceContent);
  assert.deepEqual(content.chosen, { project: 'p-1' });
  // value 를 빼면 고르지 않음이 아니라 거절이다
  const missing = await api(path, humanKey, { base: await latest(), instance: added.instance, field: 'project' });
  assert.deepEqual([missing.ok, missing.error], [false, 'INVALID_INPUT']);

  const forHuman = await api(`/api/documents/${doc}/link/${added.instance}`, humanKey);
  assert.deepEqual(forHuman.link.personOptions, [{ field: 'project', chosen: 'p-1', values: ['p-1', 'p-2'], declared: 'choice', stale: false, labels: { 'p-1': '<b>첫 프로젝트</b>' }, note: '저장할 곳' }]);
  const forAi = await api(`/api/documents/${doc}/link/${added.instance}`, aiKey);
  assert.deepEqual(forAi.link.personOptions, [{ field: 'project', chosen: 'p-1', values: ['p-1', 'p-2'], declared: 'choice', stale: false }]);

  const sent = (await links.send(ai, { requestId: rid(), artifact: f.artifact })) as LinkSendOk;
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.deepEqual(tool.callsOf('aic_send').at(-1)!.args.options, { project: 'p-1' });
});

// host.js 의 그리는 함수를 vm 으로 돌린다(link-host-ui-policy.test.ts 와 같은 방법).
const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');

function slice(from: string, to: string): string {
  const a = host.indexOf(from);
  const b = host.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return host.slice(a, b);
}

interface FakeNode {
  tag: string;
  props: Record<string, unknown>;
  children: Array<FakeNode | string>;
}

const env = vm.createContext({
  ...koreanHost(),
  URL,
  PAYMENT_TEXT: () => ({}),
  COST_TEXT: () => ({}),
  when: (iso: string) => iso,
  h: (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): FakeNode => ({
    tag,
    props: props ?? {},
    children: (children.flat(Infinity) as Array<FakeNode | string | null | undefined | false>).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'object' ? c : String(c))),
  }),
});
vm.runInContext(`${slice('/** http(s) 주소만 링크로 연다', 'function showLinkScreen')}\nthis.api = { personOptionsView };`, env);
const view = (env as unknown as { api: { personOptionsView: (L: unknown, edit: boolean, onPick: (...a: unknown[]) => void) => FakeNode | null } }).api.personOptionsView;

function text(x: FakeNode | string | null): string {
  if (x === null) return '';
  if (typeof x === 'string') return x;
  return x.children.map(text).join('');
}

function all(x: FakeNode, tag: string): FakeNode[] {
  return [...(x.tag === tag ? [x] : []), ...x.children.flatMap((c) => (typeof c === 'string' ? [] : all(c, tag)))];
}

test('화면: 사람이 고르는 칸마다 목록 상자가 있고 첫 항목은 "고르지 않음" 이다. 이름은 글자로만 보이고 고르면 선택 키나 null 을 보낸다. 보기 탭에서는 바꾸지 못한다', () => {
  const picked: unknown[] = [];
  const L = {
    instance: 'p2',
    personOptions: [{ field: 'project', chosen: 'p-2', values: ['p-1', 'p-2'], declared: 'choice', stale: false, labels: { 'p-1': '<b>첫 프로젝트</b>' }, note: '저장할 곳' }],
    personProblems: [],
  };
  const v = view(L, true, (...a) => picked.push(a))!;
  assert.equal(v.props['data-person-options'], '');
  const select = all(v, 'select')[0];
  assert.equal(select.props['data-person-select'], 'project');
  assert.equal(select.props.disabled, undefined);
  const options = all(select, 'option');
  assert.deepEqual(options.map((o) => [o.props.value, text(o), o.props.selected ?? false]), [
    ['', '고르지 않음', false],
    ['p-1', '<b>첫 프로젝트</b> (p-1)', false],
    ['p-2', 'p-2', true],
  ]);
  assert.match(text(v), /저장할 곳/);
  const change = (select.props.on as { change: (ev: unknown) => void }).change;
  change({ target: { value: 'p-1' } });
  change({ target: { value: '' } });
  assert.deepEqual(picked, [
    ['p2', 'project', 'p-1'],
    ['p2', 'project', null],
  ]);
  // 보기 탭
  assert.equal(all(view(L, false, () => {})!, 'select')[0].props.disabled, true);
  // 칸이 없으면 그리지 않는다
  assert.equal(view({ instance: 'p2', personOptions: [], personProblems: [] }, true, () => {}), null);
});

test('화면: 고른 값이 도구의 목록에 없으면 그 값을 고를 수 없는 항목으로 보이고 다시 골라야 한다고 알린다. 지원하지 않는 모양과 까닭도 보인다', () => {
  const L = {
    instance: 'p2',
    personOptions: [
      { field: 'project', chosen: 'p-gone', values: ['p-1'], declared: 'choice', stale: true, labels: {} },
      { field: 'broken', chosen: null, values: [], declared: 'unsupported', stale: false },
    ],
    personProblems: ['칸 broken: 선택 키의 enum 이 없다'],
  };
  const v = view(L, true, () => {})!;
  const options = all(all(v, 'select')[0], 'option');
  const last = options[options.length - 1];
  assert.deepEqual([last.props.value, text(last), last.props.selected, last.props.disabled], ['p-gone', 'p-gone (도구의 목록에 없음)', true, true]);
  assert.match(text(v), /고른 값이 도구의 목록에 없습니다\. 다시 골라야 AI 가 보낼 수 있습니다\./);
  assert.match(text(v), /broken: 도구가 지원하지 않는 모양으로 밝혀 고를 수 없고 보내지 않습니다/);
  assert.match(text(v), /도구가 지원하지 않는 모양의 설정을 밝혔습니다: 칸 broken: 선택 키의 enum 이 없다/);
  assert.equal(all(v, 'select').length, 1);
  // 새 코어는 영어 글(personProblems)과 함께 까닭과 값(personIssues)을 준다. 화면은 까닭으로 화면의 언어의 글을 만든다(999 4.2절)
  const issues = view({
    ...L,
    personProblems: ['Field broken: there is no enum of choice keys. It is not chosen on the screen and not sent. The AI cannot put it in either'],
    personIssues: [
      { kind: 'bad_field', field: 'broken', why: ['no_enum', 'required'] },
      { kind: 'bad_field', field: '(a field that does not have the shape of a field name)', why: ['name'] },
      { kind: 'bad_mark_value', field: 'other' },
      { kind: 'elsewhere', count: 2 },
    ],
  }, true, () => {})!;
  const shown = text(issues);
  assert.match(shown, /칸 broken: 선택 키의 enum 이 없습니다\. required 에 있습니다\./);
  assert.match(shown, /칸 \(칸 이름 모양이 아닌 칸\): 칸 이름이 영어 글자로 시작하는 64자까지의 이름이 아닙니다/);
  assert.match(shown, /칸 other 의 x-aic-chosenBy 는 "person" 만 뜻이 있습니다/);
  assert.match(shown, /그 밖의 표시 2곳은 무시합니다/);
  assert.doesNotMatch(shown, /there is no enum|It is not chosen/, '코어의 영어 글을 보이지 않는다');
});
