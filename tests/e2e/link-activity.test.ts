// 외부 연결이 바깥 도구와 주고받는 동안의 표시(external-links.md 11절 6번, rawdev 2026-12-05). 코어의 HTTP 서버를 켜고 알림 연결(SSE)을 실제
// HTTP 로 연다. 작업에 묶인 호출은 그 작업을 연 사람의 화면에만, 묶이지 않은 호출은 사람의 작업 밖 알림 연결에만 가는지, AI 의 연결과 다른 작업의
// 화면에는 가지 않는지, 알림과 위쪽 줄의 표시(GET link-lights)에 주소, 명령, 경로, 키, 제조사의 글이 없는지 본다. 연결은 메모리 안 연결로 시험용
// 서버에 붙고, 연결 정의와 인증 정보에는 비밀 값처럼 생긴 글을 일부러 넣는다. OAuth 의 로그인과 로그아웃은 link-oauth.test.ts 가 본다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import type { OperationOk } from '@aic/protocol';
import {
  AI_ID,
  Auth,
  fixedConnections,
  Generations,
  HUMAN_ID,
  Links,
  MemorySecretStore,
  Switches,
  type LinkActivityEvent,
  type LoadedPlugin,
} from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { fail, ok, story, world } from '../conformance/helpers.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';

let n = 0;
const rid = () => `act-${(n += 1)}`;
const closers: Array<() => Promise<void>> = [];
after(async () => {
  for (const c of closers.reverse()) await c().catch(() => {});
});

/** 알림과 표시에 나오면 안 되는 글. 연결 정의의 주소와 명령과 인자와 env, 인증 정보의 헤더와 env, 제조사가 돌려준 오류의 글이다. */
const SECRETS = ['URL-SECRET-1', 'ARG-SECRET-2', 'ENV-SECRET-3', 'HEADER-SECRET-4', 'ENV-SECRET-5', 'VENDOR-TEXT-6', 'CMD-SECRET-7', 'vendor.link.test', 'secret-tools', 'Bearer'];
/** 알림 하나의 칸. 이것 말고는 없다. */
const EVENT_KEYS = ['action', 'at', 'by', 'call', 'connection', 'ok', 'phase', 'plugin', 'title'];

/** 열어 둔 알림 연결 하나. text 는 받은 글 전부다. */
interface Stream {
  text: string;
  close: () => Promise<void>;
}

async function openStream(url: string, key: string): Promise<Stream> {
  const res = await fetch(url, { headers: { authorization: `Bearer ${key}` } });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const s: Stream = { text: '', close: async () => {} };
  const pump = (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      s.text += dec.decode(value);
    }
  })();
  s.close = async () => {
    await reader.cancel().catch(() => {});
    await pump.catch(() => {});
  };
  // 서버가 연결을 받았다는 첫 줄을 기다린다. 그 전에 일어난 호출은 이 연결에 가지 않는다
  await until(() => s.text.includes(': connected'), '알림 연결');
  return s;
}

/** 알림 연결에서 받은 외부 연결 표시의 알림. */
function activities(text: string): LinkActivityEvent[] {
  return [...text.matchAll(/^event: link-activity\ndata: (.*)$/gm)].map((m) => JSON.parse(m[1]) as LinkActivityEvent);
}

/**
 * cond 가 맞을 때까지 기다린다. 맞으면 바로 돌아오므로 메모리 안의 SQLite 에서는 빠르다. world 는 AIC_TEST_PG_WORLD 이면 원격 서버 DB 에
 * 만들어지고, 보내기는 외부 호출에 닿기 전에 저장 작업을 거치므로 3초로는 모자랄 수 있다(link-update.test.ts 와 같다). 그래서 넉넉히 기다린다.
 */
const UNTIL_MS = 30_000;

async function until(cond: () => boolean, what: string, ms = UNTIL_MS) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`기다리다 끝남: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/**
 * 연결 vendor-x 를 manifest 에 밝힌 플러그인(스토리 + connect, 이름 "기록 보드")의 작업 p1 과 결과물 하나, 다른 작업 하나. 연결 정의에는 HTTP
 * 연결 vendor-x 와 표준 입출력 연결 tool-y 가 있고, 둘 다 메모리 안 연결로 같은 시험용 서버에 붙는다. 코어의 HTTP 서버를 켠다.
 */
async function activityWorld() {
  const tool = new LinkTestServer({ support: { observe: true } });
  const connect = { connection: 'vendor-x', url: 'https://vendor.link.test/mcp?token=URL-SECRET-1', title: '기록 도구' };
  const plugin: LoadedPlugin = {
    ...story,
    manifest: { ...story.manifest, title: '기록 보드', requires: { os: 'any', external: [{ name: 'Recorder', kind: 'mcp', account: 'free', install: false, connect }] } },
  };
  const w = await world(undefined, [plugin]);
  w.engine.connections = fixedConnections({
    'vendor-x': { transport: 'http', url: connect.url, title: '기록 도구' },
    'tool-y': { transport: 'stdio', command: 'C:/secret-tools/CMD-SECRET-7.exe', args: ['--key', 'ARG-SECRET-2'], env: { MODE: 'ENV-SECRET-3' }, title: '명령 도구' },
  });
  const secrets = new MemorySecretStore({ 'vendor-x': { headers: { authorization: 'Bearer HEADER-SECRET-4' } }, 'tool-y': { env: { TOKEN: 'ENV-SECRET-5' } } });
  const links = new Links(w.engine, { secrets, transports: () => tool.connect(), timeoutMs: 5000 });
  const auth = new Auth(w.storage);
  const aiKey = await auth.issue(AI_ID);
  const humanKey = await auth.issue(HUMAN_ID);
  const core: CoreServer = await startCoreServer({ engine: w.engine, auth, plugins: new Map([[plugin.manifest.id, plugin]]), port: 0, links });
  closers.push(async () => {
    await core.close();
    await links.close();
    await w.storage.close();
  });
  const other = await w.engine.createDocument({ participant: AI_ID }, { title: '다른 작업', plugin: plugin.manifest.id });

  const r = ok(await w.apply(w.ai, w.first, [1, 2].map((i) => ({ op: 'row.add', as: `$s${i}`, input: { list: 'scene', lines: [`장면 ${i}`] } }))));
  const gens = new Generations(w.engine, w.reads);
  const g = await gens.begin(w.ai, { requestId: rid(), base: await w.latest(), scope: null, medium: 'text' });
  assert.ok(g.ok, JSON.stringify(g));
  const f = await gens.finish(w.ai, { generation: g.generation, body: `<<${r.ids.$s1}>>\n영희가 온다\n\n<<${r.ids.$s2}>>\n철수가 간다` });
  assert.ok(f.ok, JSON.stringify(f));
  const sw = new Switches(w.engine);
  const move = async (to: string) => {
    const p = await sw.propose(w.ai, { requestId: rid(), base: await w.latest(), to });
    assert.ok(p.ok, JSON.stringify(p));
    const c = await sw.act(w.human, { requestId: rid(), base: await w.latest(), proposal: p.proposal.id, action: 'agree' });
    assert.ok(c.ok && c.switched, JSON.stringify(c));
  };
  const addLink = async (connection: string) => (ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), connection })) as OperationOk & { instance: string }).instance;
  const send = () => links.send(w.ai, { requestId: rid(), artifact: f.artifact });
  const lights = async (key = humanKey, doc = w.documentId) => (await fetch(`${core.url}/api/documents/${doc}/link-lights`, { headers: { authorization: `Bearer ${key}` } })).json();
  const stream = async (key: string, doc: string | null = w.documentId) => {
    const s = await openStream(doc === null ? `${core.url}/api/events` : `${core.url}/api/documents/${doc}/events`, key);
    closers.push(s.close);
    return s;
  };
  return { ...w, tool, plugin, links, core, aiKey, humanKey, other: other.documentId, move, addLink, send, lights, stream };
}

test('AI 의 보내기: 바깥에 닿은 호출마다 시작과 끝이 그 작업을 연 사람의 화면에만 간다. AI 의 연결, 다른 작업의 화면, 작업 밖 알림 연결에는 가지 않고, 기존 link 알림은 그대로다', async () => {
  const t = await activityWorld();
  const person = await t.stream(t.humanKey);
  const ai = await t.stream(t.aiKey);
  const otherDoc = await t.stream(t.humanKey, t.other);
  const personGlobal = await t.stream(t.humanKey, null);
  const aiGlobal = await t.stream(t.aiKey, null);

  // 외부 연결 인스턴스를 편집하지 않아 바깥에 닿기 전에 거절한 보내기는 알리지 않는다
  fail(await t.send(), 'INVALID_STATE', 'not_editing_instance');
  const link = await t.addLink('vendor-x');
  await t.move(link);
  const sent = await t.send();
  assert.equal(sent.ok, true, JSON.stringify(sent));
  const transmission = (sent as { transmission: { id: string } }).transmission.id;
  await until(() => activities(person.text).length === 4, '사람 화면의 알림 넷');
  await until(() => person.text.includes(`event: link\ndata: ${transmission}`) && ai.text.includes(`event: link\ndata: ${transmission}`), '기존 link 알림');

  const got = activities(person.text);
  assert.deepEqual(got.map((e) => [e.action, e.phase, e.ok]), [
    ['describe', 'start', null],
    ['describe', 'end', true],
    ['send', 'start', null],
    ['send', 'end', true],
  ]);
  for (const e of got) {
    assert.deepEqual(Object.keys(e).sort(), EVENT_KEYS);
    assert.deepEqual([e.connection, e.title, e.plugin, e.by], ['vendor-x', '기록 도구', '기록 보드', 'ai']);
    assert.ok(!Number.isNaN(Date.parse(e.at)));
  }
  assert.equal(got[0].call, got[1].call, '시작과 끝은 같은 호출이다');
  assert.notEqual(got[1].call, got[2].call, '설명 읽기와 보내기는 다른 호출이다');

  await new Promise((r) => setTimeout(r, 50));
  for (const [name, s] of [['AI 의 작업 알림 연결', ai], ['다른 작업의 사람 화면', otherDoc], ['사람의 작업 밖 알림 연결', personGlobal], ['AI 의 작업 밖 알림 연결', aiGlobal]] as const) {
    assert.ok(!s.text.includes('link-activity'), `${name}에 외부 연결 표시의 알림이 갔다: ${s.text}`);
  }
});

test('실패와 사람이 시작한 호출: 도구의 오류는 ok false 로 끝나고 제조사의 글은 싣지 않는다. 사람이 부른 설명 읽기는 by person 이다. 알림과 표시에 주소, 명령, 키가 없다', async () => {
  const t = await activityWorld();
  const person = await t.stream(t.humanKey);
  const link = await t.addLink('vendor-x');
  await t.move(link);
  assert.equal((await t.send()).ok, true);
  t.tool.nextSend({ kind: 'error', error: 'TOOL_FAILURE', message: 'VENDOR-TEXT-6 이 글은 제조사의 글이다' });
  await t.send();
  await until(() => activities(person.text).length === 6, '실패한 보내기의 끝');
  const failed = activities(person.text).slice(4);
  assert.deepEqual(failed.map((e) => [e.action, e.phase, e.ok, e.by]), [
    ['send', 'start', null, 'ai'],
    ['send', 'end', false, 'ai'],
  ]);

  // 플러그인이 밝히지 않은 표준 입출력 연결을 사람이 화면에서 읽는다
  const toolY = await t.addLink('tool-y');
  await t.links.describeByPerson(t.human, toolY);
  await until(() => activities(person.text).length === 8, '사람이 부른 설명 읽기');
  const byPerson = activities(person.text).slice(6);
  assert.deepEqual(byPerson.map((e) => [e.connection, e.title, e.plugin, e.action, e.phase, e.ok, e.by]), [
    ['tool-y', '명령 도구', null, 'describe', 'start', null, 'person'],
    ['tool-y', '명령 도구', null, 'describe', 'end', true, 'person'],
  ]);

  const shown = await t.lights();
  assert.equal(shown.ok, true, JSON.stringify(shown));
  // 밝힌 연결만 목록에 있다. tool-y 는 화면이 알림으로 더하고, 누르면 열 외부 연결 화면은 instances 에서 찾는다
  assert.deepEqual(shown.lights.map((l: { connection: string }) => l.connection), ['vendor-x']);
  assert.deepEqual(shown.instances, { 'vendor-x': link, 'tool-y': toolY });
  assert.equal(shown.lights[0].last.ok, false, '마지막 호출은 실패한 보내기다');
  for (const s of SECRETS) {
    assert.ok(!person.text.includes(s), `알림에 ${s} 가 있다`);
    assert.ok(!JSON.stringify(shown).includes(s), `표시에 ${s} 가 있다`);
  }
  for (const e of activities(person.text)) assert.deepEqual(Object.keys(e).sort(), EVENT_KEYS);
});

test('위쪽 줄의 표시(GET link-lights): 화면이 manifest 로 밝힌 연결과 지금 주고받는 호출, 연결마다 첫 외부 연결 인스턴스를 사람 키에만 준다', async () => {
  const t = await activityWorld();
  fail(await t.lights(t.aiKey), 'PERMISSION_DENIED', 'person_only');
  const first = await t.lights();
  assert.deepEqual(first, {
    ok: true,
    lights: [{ connection: 'vendor-x', title: '기록 도구', plugin: '기록 보드', declared: true, instance: null, running: [], last: null }],
    instances: {},
  });
  const link = await t.addLink('vendor-x');
  await t.move(link);
  assert.equal((await t.send()).ok, true);

  // 응답을 잡아 두고 그동안의 표시를 읽는다. 겹친 호출은 따로 보인다
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  t.tool.nextSend({ kind: 'done', gate }, { kind: 'done', gate });
  const a = t.send();
  const b = t.send();
  await until(() => t.links.activity.view(t.documentId).running.length === 2, '두 보내기가 바깥에 닿음');
  const busy = await t.lights();
  assert.equal(busy.lights.length, 1);
  assert.deepEqual(busy.lights[0].running.map((e: LinkActivityEvent) => [e.action, e.phase, e.by]), [
    ['send', 'start', 'ai'],
    ['send', 'start', 'ai'],
  ]);
  assert.equal(busy.lights[0].instance, link);
  release();
  assert.equal((await a).ok, true);
  assert.equal((await b).ok, true);
  const idle = await t.lights();
  assert.deepEqual(idle.lights[0].running, []);
  assert.deepEqual([idle.lights[0].last.action, idle.lights[0].last.phase, idle.lights[0].last.ok], ['send', 'end', true]);
  // 다른 작업에서는 이 작업의 호출이 보이지 않는다
  const elsewhere = await t.lights(t.humanKey, t.other);
  assert.equal(elsewhere.lights[0].last, null);
});

test('작업에 묶이지 않은 호출(돌아온 승인의 토큰 바꾸기 같은 것)은 사람의 작업 밖 알림 연결에만 가고, 모든 작업의 표시에 보인다', async () => {
  const t = await activityWorld();
  const person = await t.stream(t.humanKey);
  const personGlobal = await t.stream(t.humanKey, null);
  const aiGlobal = await t.stream(t.aiKey, null);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const call = t.links.activity.within({ document: null, by: 'person' }, () =>
    t.links.activity.track('vendor-x', 'login', async () => {
      t.links.activity.touch();
      await held;
      return true;
    }, (r) => r),
  );
  await until(() => activities(personGlobal.text).length === 1, '시작 알림');
  for (const doc of [t.documentId, t.other]) {
    const shown = await t.lights(t.humanKey, doc);
    assert.deepEqual(shown.lights[0].running.map((e: LinkActivityEvent) => e.action), ['login'], doc);
  }
  release();
  await call;
  await until(() => activities(personGlobal.text).length === 2, '끝 알림');
  assert.deepEqual(activities(personGlobal.text).map((e) => [e.connection, e.action, e.phase, e.ok, e.by]), [
    ['vendor-x', 'login', 'start', null, 'person'],
    ['vendor-x', 'login', 'end', true, 'person'],
  ]);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!person.text.includes('link-activity'), '작업의 알림 연결에는 가지 않는다(화면은 작업 밖 알림 연결로 받는다)');
  assert.ok(!aiGlobal.text.includes('link-activity'));
});
