// 플러그인 화면에서 외부 연결 시작(032 44절). 코어의 HTTP 입구(GET/POST /api/documents/:doc/external)를 실제 HTTP 로 부른다. 연결 주소는 시험용
// 플러그인(스토리에 requires.external[].connect 를 더한 것)의 manifest 에만 있고, 가짜 승인 서버와 Bearer 를 요구하는 가짜 MCP 서버를 서로 다른
// 포트에 띄운다(link-oauth.test.ts 와 같다). 연결 정의 파일과 인증 정보 파일은 임시 폴더에 쓴다. 호스트의 세 부름(host.js 조각)은 vm 으로
// 돌려 승인 주소가 플러그인 화면에 가지 않는지, 확인 창과 빈 창, 로그인 창, 목록 창의 흐름을 본다.
import { koreanHost } from './host-lang.ts';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import type { OperationOk } from '@aic/protocol';
import {
  AI_ID,
  Auth,
  FileConnectionBook,
  FileSecretStore,
  HUMAN_ID,
  Links,
  type InstanceContent,
  type LoadedPlugin,
} from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { MESSAGE_TABLE_FORMAT } from '../../packages/manifest/src/index.ts';
import { fail, ok, story, world } from '../conformance/helpers.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';
import { FakeAuthServer, OAuthMcpServer } from '../fixtures/oauth-servers.ts';

let n = 0;
const rid = () => `ext-${(n += 1)}`;
const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

/** 사람이 고르는 칸 하나(032 32절). 이름은 제조사의 글이다. */
const OPTIONS = {
  type: 'object',
  properties: {
    project: { type: 'string', enum: ['p-1', 'p-2'], 'x-aic-chosenBy': 'person', 'x-aic-labels': { 'p-1': '<b>첫 프로젝트</b>' }, description: '저장할 곳' },
  },
};
const TABLE = JSON.stringify({ format: MESSAGE_TABLE_FORMAT, version: '1.0.0', messages: { busy: { text: 'The server is busy. Try again later.' } } });
/** 사람이 먼저 써 둔 연결. 연결을 더해도 값이 그대로여야 한다. */
const OTHER = { transport: 'stdio', command: 'node', args: ['F:/tools/other.js'], title: '사람의 연결' };

interface Setup {
  /** 연결 정의 파일의 처음 글. 빼면 other 하나다. */
  file?: (url: string) => string | null;
  /** 메시지 표 자리에 미리 둘 파일. */
  messagesFile?: string;
  /** 메시지 표를 manifest 에 적지 않는다. */
  noMessages?: boolean;
}

/**
 * 시험용 플러그인(스토리 + connect), 가짜 승인 서버와 MCP 서버, 파일에 쓰는 연결 정의와 인증 정보, 코어의 HTTP 서버. 작업의 p1 은 스토리이고,
 * AI 가 그룹 "자료" 에 스토리 화면 p2 를 더한다. 화면 p2 가 연결을 부른다.
 */
async function externalWorld(o: Setup = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-external-'));
  dirs.push(dir);
  const as = new FakeAuthServer();
  await as.listen();
  const tool = new LinkTestServer({ description: { options: OPTIONS } });
  const mcp = new OAuthMcpServer(tool, as);
  await mcp.listen();
  const url = `${mcp.base}/mcp?project=p1`;
  // 플러그인 폴더에는 메시지 표만 둔다. 논리와 화면은 스토리의 것이다
  const pluginDir = path.join(dir, 'plugin');
  fs.mkdirSync(path.join(pluginDir, 'link'), { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'link', 'messages.json'), TABLE);
  const connect = { connection: 'vendor-x', url, title: '기록 도구', ...(o.noMessages ? {} : { messages: 'link/messages.json' }) };
  const plugin: LoadedPlugin = {
    ...story,
    dir: pluginDir,
    manifest: { ...story.manifest, requires: { os: 'any', external: [{ name: 'Recorder', kind: 'mcp', account: 'free', install: false, connect }, { name: 'Plain', kind: 'web', account: 'none', install: false }] } },
  };
  const w = await world(undefined, [plugin]);
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  const connectionsFile = path.join(dataDir, 'connections.json');
  const first = o.file ? o.file(url) : `${JSON.stringify({ other: OTHER }, null, 2)}\n`;
  if (first !== null) fs.writeFileSync(connectionsFile, first);
  if (o.messagesFile !== undefined) {
    fs.mkdirSync(path.join(dataDir, 'messages'));
    fs.writeFileSync(path.join(dataDir, 'messages', 'vendor-x.json'), o.messagesFile);
  }
  w.engine.connections = new FileConnectionBook(connectionsFile);
  const secretsFile = path.join(dataDir, 'secrets.json');
  const links = new Links(w.engine, { secrets: new FileSecretStore(secretsFile), timeoutMs: 5000 });
  const auth = new Auth(w.storage);
  const aiKey = await auth.issue(AI_ID);
  const humanKey = await auth.issue(HUMAN_ID);
  const core: CoreServer = await startCoreServer({ engine: w.engine, auth, plugins: new Map([[plugin.manifest.id, plugin]]), port: 0, links });
  const notices: Array<{ kind: string; id: string }> = [];
  const shown = w.engine.onNotice;
  w.engine.onNotice = (doc, kind, id) => {
    notices.push({ kind, id });
    shown(doc, kind, id);
  };
  const screen = (ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: plugin.manifest.id, group: '자료' })) as OperationOk & { instance: string }).instance;

  const call = async (key: string, method: 'GET' | 'POST', body?: Record<string, unknown>, query?: Record<string, string>) => {
    const q = query ? `?${new URLSearchParams(query)}` : '';
    const res = await fetch(`${core.url}/api/documents/${w.documentId}/external${q}`, {
      method,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  const state = (key = humanKey, name = 'Recorder', instance = screen) => call(key, 'GET', undefined, { instance, name });
  const connectCall = async (extra: Record<string, unknown> = {}, key = humanKey) => call(key, 'POST', { requestId: rid(), base: await w.latest(), instance: screen, name: 'Recorder', ...extra });
  const linkScreen = async (instance: string, key = humanKey) => (await fetch(`${core.url}/api/documents/${w.documentId}/link/${instance}`, { headers: { authorization: `Bearer ${key}` } })).json();
  const instanceOf = (id: string) => w.tx(async (t) => (await w.engine.history.commonState(t)).get(id)!.content as InstanceContent);
  const fileText = () => (fs.existsSync(connectionsFile) ? fs.readFileSync(connectionsFile, 'utf8') : null);
  const close = async () => {
    await core.close();
    await links.close();
    await mcp.close();
    await as.close();
    await w.storage.close();
  };
  return { ...w, dir, dataDir, as, mcp, tool, url, plugin, links, core, aiKey, humanKey, notices, screen, state, connectCall, call, linkScreen, instanceOf, fileText, connectionsFile, secretsFile, close };
}

/** 조건이 맞을 때까지 기다린다. 승인 뒤의 설명 읽기는 돌아오는 주소의 응답을 기다리게 하지 않는다. */
async function until(check: () => Promise<boolean>, what: string, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`기다리다 끝남: ${what}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}

test('처음 연결: 상태와 확인 창의 것, 확인 없는 요청 거절, [연결] 뒤 파일 쓰기(다른 항목 유지, 메시지 표 복사), 같은 그룹의 인스턴스, 커서와 편집 인스턴스 그대로, 401 의 승인 주소는 호스트에만, 돌아온 뒤 다시 읽어 고르는 칸, 고르기', async () => {
  const t = await externalWorld();
  try {
    // AI 가 커서를 쥔다. 사람의 연결과 설명 읽기는 커서를 옮기지 않는다
    t.engine.cursorOn = true;
    ok(await t.apply(t.ai, await t.latest(), [{ op: 'row.add', input: { list: 'scene', lines: ['장면 1'] } }]));
    const cursor = t.engine.cursors.view(t.documentId);
    assert.equal(cursor.holder, 'ai');
    const editing = await t.tx((x) => t.engine.editing(x));
    const fileBefore = t.fileText()!;

    const read = await t.state();
    assert.equal(read.ok, true, JSON.stringify(read));
    assert.deepEqual(read.state, { connection: 'vendor-x', storage: 'Default', defined: false, instance: null, approval: 'none', signedIn: false, described: false, choices: [] });
    assert.deepEqual(read.connect, {
      plugin: { id: 'aic.story', title: t.plugin.manifest.title, maker: { kind: 'official' } },
      name: 'Recorder',
      connection: 'vendor-x',
      url: t.url,
      host: new URL(t.mcp.base).host,
      title: '기록 도구',
    });

    // 확인 창을 거치지 않은 요청은 쓰지 않는다
    fail(await t.connectCall(), 'INVALID_STATE', 'confirm_required');
    assert.equal(t.fileText(), fileBefore);

    // [연결]. 몸에 주소를 넣어도 읽지 않는다
    const done = await t.connectCall({ confirmed: true, url: 'https://evil.example.test/mcp', connection: 'evil' });
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal(done.written, true);
    const link = done.added as string;
    assert.match(link, /^p\d+$/);
    assert.deepEqual(done.state, { connection: 'vendor-x', storage: 'Default', defined: true, instance: link, approval: 'needed', signedIn: false, described: false, choices: [] });
    assert.ok(done.approval.url.startsWith(`${t.as.base}/authorize?`), done.approval.url);
    assert.equal(done.approval.host, new URL(t.as.base).host);
    assert.ok(!JSON.stringify(done.state).includes(t.as.base), '상태에 승인 주소가 없다');

    // 연결 정의 파일: 사람의 항목은 그대로이고 manifest 의 주소로 더했다. 메시지 표는 messages/<연결>.json 으로 바이트 그대로 복사했다
    const file = JSON.parse(t.fileText()!);
    assert.deepEqual(file, { other: OTHER, 'vendor-x': { transport: 'http', url: t.url, title: '기록 도구', messages: 'messages/vendor-x.json' } });
    assert.equal(fs.readFileSync(path.join(t.dataDir, 'messages', 'vendor-x.json'), 'utf8'), TABLE);
    assert.ok(!t.fileText()!.includes('evil'));
    assert.equal(fs.readdirSync(t.dataDir).filter((f) => f.endsWith('.tmp')).length, 0, '임시 파일이 남지 않는다');
    const table = (await t.linkScreen(link)).link.messages;
    assert.deepEqual(table, { state: 'ok', version: '1.0.0', count: 1 }, '복사한 메시지 표를 읽는다');

    // 인스턴스: 부른 화면과 같은 그룹, 이름은 연결의 title, 사람의 변경
    const callerGroup = (await t.instanceOf(t.screen)).group;
    assert.ok(callerGroup);
    const content = await t.instanceOf(link);
    assert.deepEqual([content.package, content.connection, content.title, content.group, content.active], ['aic.link', 'vendor-x', '기록 도구', callerGroup, true]);
    const added = await t.tx(async (x) => (await x.latestRevision())!);
    const info = await t.tx((x) => x.revisionInfo(added));
    assert.equal(info?.participant, HUMAN_ID, '사람의 변경으로 더한다');

    // 편집 인스턴스와 커서는 그대로다
    assert.equal(await t.tx((x) => t.engine.editing(x)), editing);
    assert.deepEqual(t.engine.cursors.view(t.documentId), cursor);

    // 상태 읽기도 승인을 기다린다고만 알리고 승인 주소와 토큰은 없다
    const waiting = await t.state();
    assert.equal(waiting.state.approval, 'needed');
    assert.ok(!JSON.stringify(waiting).includes(t.as.base));

    // 사람이 승인한다. 코어가 설명을 한 번 더 읽어 고르는 칸이 보인다
    const before = t.notices.length;
    const back = await fetch(await t.as.approve(done.approval.url), { redirect: 'manual' });
    assert.equal(back.status, 200);
    await until(async () => (await t.state()).state.described === true, '승인 뒤 설명 읽기');
    const ready = await t.state();
    assert.deepEqual(ready.state, {
      connection: 'vendor-x',
      storage: 'Default',
      defined: true,
      instance: link,
      approval: 'none',
      signedIn: true,
      described: true,
      choices: [{ field: 'project', note: '저장할 곳', chosen: null, chosenLabel: null }],
    });
    assert.ok(t.notices.slice(before).some((x) => x.kind === 'link' && x.id === link), '다시 읽은 뒤 link 알림을 보낸다');
    assert.equal(t.tool.callsOf('aic_describe').length >= 1, true);
    // 다시 읽어도 편집 인스턴스와 커서는 그대로다
    assert.equal(await t.tx((x) => t.engine.editing(x)), editing);
    assert.deepEqual(t.engine.cursors.view(t.documentId), cursor);

    // 사람이 고르면(외부 연결 화면과 같은 link-option) 상태에 고른 값과 그 이름이 보이고 link 알림이 간다
    const beforeChoose = t.notices.length;
    const chosen = await (
      await fetch(`${t.core.url}/api/documents/${t.documentId}/link-option`, {
        method: 'POST',
        headers: { authorization: `Bearer ${t.humanKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ base: await t.latest(), instance: link, field: 'project', value: 'p-1' }),
      })
    ).json();
    assert.equal(chosen.ok, true, JSON.stringify(chosen));
    assert.ok(t.notices.slice(beforeChoose).some((x) => x.kind === 'link' && x.id === link), '고르면 link 알림을 보낸다');
    assert.deepEqual((await t.state()).state.choices, [{ field: 'project', note: '저장할 곳', chosen: 'p-1', chosenLabel: '<b>첫 프로젝트</b>' }]);

    // 이미 있는 연결: 확인 없이 그것을 쓰고, 승인이 끝났으니 바로 설명을 읽는다. 인스턴스는 첫 것을 쓴다
    const again = await t.connectCall();
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.deepEqual([again.written, again.added, again.approval, again.state.instance, again.state.described], [false, null, null, link, true]);

    // 토큰은 어느 응답에도 없다
    const secrets = JSON.parse(fs.readFileSync(t.secretsFile, 'utf8'))['vendor-x'].oauthByStorage.Default.tokens;
    const all = JSON.stringify([read, done, waiting, ready, again, await t.state()]);
    for (const s of [secrets.access_token, secrets.refresh_token]) assert.ok(!all.includes(s), '응답에 토큰이 있다');
  } finally {
    await t.close();
  }
});

test('AI 키는 상태 읽기도 연결도 person_only 로 거절하고 아무것도 쓰지 않는다. MCP 에도 이 길이 없다', async () => {
  const t = await externalWorld();
  try {
    const fileBefore = t.fileText();
    const read = await t.state(t.aiKey);
    assert.deepEqual([read.ok, read.error, read.reason], [false, 'PERMISSION_DENIED', 'person_only']);
    const before = await t.latest();
    const refused = await t.connectCall({ confirmed: true }, t.aiKey);
    assert.deepEqual([refused.ok, refused.error, refused.reason], [false, 'PERMISSION_DENIED', 'person_only']);
    assert.equal(t.fileText(), fileBefore);
    assert.equal(await t.latest(), before, '인스턴스도 더하지 않는다');
    assert.equal(t.as.registrations.length, 0, '바깥도 부르지 않는다');
    // 코어 쪽에서도 사람만 사람의 설명 읽기를 한다
    const link = (ok(await t.engine.addInstance(t.ai, { requestId: rid(), base: await t.latest(), connection: 'other' })) as OperationOk & { instance: string }).instance;
    await assert.rejects(t.links.describeByPerson(t.ai, link), (e: unknown) => (e as { reason?: string }).reason === 'person_only');
  } finally {
    await t.close();
  }
});

test('같은 이름의 다른 연결, 잘못된 연결 정의 파일, 메시지 표 자리의 다른 파일, manifest 에 없는 이름은 거절하고 파일을 바꾸지 않는다', async () => {
  // 같은 이름에 다른 주소(사람이 쓴 연결)
  const other = await externalWorld({ file: () => JSON.stringify({ 'vendor-x': { transport: 'http', url: 'https://elsewhere.example.test/mcp' } }) });
  try {
    const text = other.fileText();
    fail(await other.state(), 'INVALID_STATE', 'connection_name_taken');
    const r = fail(await other.connectCall({ confirmed: true }), 'INVALID_STATE', 'connection_name_taken');
    assert.deepEqual(r.details, { connection: 'vendor-x' });
    assert.equal(other.fileText(), text);
  } finally {
    await other.close();
  }
  // 같은 이름의 표준 입출력 연결. 주소가 같아도 받지 않는다
  const stdio = await externalWorld({ file: (url) => JSON.stringify({ 'vendor-x': { transport: 'stdio', command: url } }) });
  try {
    fail(await stdio.connectCall({ confirmed: true }), 'INVALID_STATE', 'connection_name_taken');
  } finally {
    await stdio.close();
  }
  // 잘못된 파일: 읽지 못하면 쓰지 않는다
  const broken = await externalWorld({ file: () => '{ "other": ' });
  try {
    fail(await broken.state(), 'INVALID_STATE', 'connections_file_invalid');
    fail(await broken.connectCall({ confirmed: true }), 'INVALID_STATE', 'connections_file_invalid');
    assert.equal(broken.fileText(), '{ "other": ');
    const badShape = JSON.stringify({ other: { transport: 'ftp' } });
    fs.writeFileSync(broken.connectionsFile, badShape);
    fail(await broken.connectCall({ confirmed: true }), 'INVALID_STATE', 'connections_file_invalid');
    assert.equal(broken.fileText(), badShape);
  } finally {
    await broken.close();
  }
  // 메시지 표 자리에 다른 내용의 파일이 있으면 덮지 않는다. 같은 내용이면 그대로 쓴다
  const clash = await externalWorld({ messagesFile: '{"mine":true}' });
  try {
    const text = clash.fileText();
    fail(await clash.connectCall({ confirmed: true }), 'INVALID_STATE', 'connection_name_taken');
    assert.equal(clash.fileText(), text);
    assert.equal(fs.readFileSync(path.join(clash.dataDir, 'messages', 'vendor-x.json'), 'utf8'), '{"mine":true}');
  } finally {
    await clash.close();
  }
  const same = await externalWorld({ messagesFile: TABLE });
  try {
    assert.equal((await same.connectCall({ confirmed: true })).written, true);
  } finally {
    await same.close();
  }
  // 파일이 아직 없으면 만든다. 메시지 표가 없는 connect 는 messages 칸이 없다
  const empty = await externalWorld({ file: () => null, noMessages: true });
  try {
    assert.equal(empty.fileText(), null);
    const done = await empty.connectCall({ confirmed: true });
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.deepEqual(JSON.parse(empty.fileText()!), { 'vendor-x': { transport: 'http', url: empty.url, title: '기록 도구' } });
    assert.equal(fs.existsSync(path.join(empty.dataDir, 'messages')), false);
  } finally {
    await empty.close();
  }
  // manifest 에 없는 이름, connect 가 없는 항목, 외부 연결 화면에서 부른 것
  const t = await externalWorld();
  try {
    fail(await t.state(t.humanKey, 'Nope'), 'INVALID_INPUT', 'no_connect');
    fail(await t.state(t.humanKey, 'Plain'), 'INVALID_INPUT', 'no_connect');
    const link = (ok(await t.engine.addInstance(t.ai, { requestId: rid(), base: await t.latest(), connection: 'other' })) as OperationOk & { instance: string }).instance;
    fail(await t.state(t.humanKey, 'Recorder', link), 'INVALID_INPUT', 'no_connect');
    fail(await t.state(t.humanKey, 'Recorder', 'p99'), 'TARGET_NOT_FOUND');
  } finally {
    await t.close();
  }
});

test('인스턴스: 그 연결의 활성 인스턴스가 있으면 첫 것을 쓰고 더하지 않는다. 지운 인스턴스는 쓰지 않는다', async () => {
  const t = await externalWorld({ file: (url) => JSON.stringify({ 'vendor-x': { transport: 'http', url } }) });
  try {
    const add = async () => (ok(await t.engine.addInstance(t.ai, { requestId: rid(), base: await t.latest(), connection: 'vendor-x' })) as OperationOk & { instance: string }).instance;
    const a = await add();
    const b = await add();
    // 앞의 것을 지우면 다음 활성 인스턴스를 쓴다
    const removed = await t.engine.setInstanceActive(t.human, { requestId: rid(), base: await t.latest(), instance: a, active: false });
    assert.equal(removed.ok, true, JSON.stringify(removed));
    const read = await t.state();
    assert.deepEqual([read.state.defined, read.state.instance], [true, b]);
    const done = await t.connectCall();
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.deepEqual([done.written, done.added, done.state.instance], [false, null, b]);
    assert.ok(done.approval?.url, '토큰이 없어 승인이 필요하다');
  } finally {
    await t.close();
  }
});

// ---- 호스트의 세 부름(host.js 조각을 vm 으로) ----

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

/** vm 에서 만든 값을 이 쪽의 값으로 바꾼다. deepEqual 이 프로토타입까지 보기 때문이다. */
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x));

interface FakeNode {
  tag: string;
  props: Record<string, unknown>;
  children: Array<FakeNode | string>;
  value?: string;
}

test('호스트 화면: connectExternal 은 확인 창의 [연결] 클릭 안에서 빈 창을 열고 승인 주소로 보낸다. 화면에는 상태만 준다. [취소], 이미 있는 연결의 로그인 창, 목록 창, 보기의 capabilities', async () => {
  const t = await externalWorld();
  try {
    const code = [
      slice('async function api(path, init = {}) {', '\nfunction post(msg)'),
      slice('function refusalText(res) {', '\n/** 저장소의 알림(StorageView'),
      slice('/** 승인 주소로 여는 것.', '\n/**\n * 연결 승인(032 31.6절)'),
      slice('function makerLabel(m) {', '\n/** 소개 화면의 만든 곳 한 줄. */'),
      slice('let externalBusy = false;', '\nconst METHODS = {'),
      `const METHODS = {${slice('  /** 외부 연결의 지금 상태(032 44.3절 2번).', '  /**\n   * 작업의 파일을 하나 더한다')}};`,
      `const VIEW_METHODS = {${slice('  /** 보기도 외부 연결의 상태는 읽는다', "};\n\nwindow.addEventListener('message', async (e) => {\n  if (!viewFrameEl")}};`,
    ].join('\n');
    const dialogs: Array<{ text: string; lines: string[]; opts: Record<string, unknown> }> = [];
    const answers: Array<'ok' | 'cancel'> = [];
    const opened: Array<{ url: string; target: string; features?: string; win: { opener: unknown; closed: boolean; replaced: string | null; close(): void } }> = [];
    const statuses: Array<[string, boolean]> = [];
    const env = vm.createContext({
      // api 의 다른 작업을 기다리는 표시(host-busy-note.test.ts 에서 본다)
      busyStart: () => null,
      busyEnd: () => undefined,
      ...koreanHost(),
      URL,
      URLSearchParams,
      fetch: (p: string, init: RequestInit) => fetch(`${t.core.url}${p}`, init),
      key: t.humanKey,
      documentId: t.documentId,
      shownInstance: t.screen,
      viewInstance: null,
      latestRev: await t.latest(),
      currentBase: () => null,
      newRequestId: () => rid(),
      setStatus: (text: string, bad = false) => statuses.push([text, bad]),
      STORAGE_REFUSALS: () => ({}),
      TRANSFER_REFUSALS: () => ({}),
      storageLabelOf: (x: string) => x,
      window: {
        open(url: string, target: string, features?: string) {
          const win = { opener: 'host', closed: false, replaced: null as string | null, close() { this.closed = true; }, location: { replace: (u: string) => (win.replaced = u) } };
          opened.push({ url, target, features, win });
          return win;
        },
      },
      h: (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): FakeNode => {
        const kids = (children.flat(Infinity) as Array<FakeNode | string | null | undefined | false>).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'object' ? c : String(c)));
        const node: FakeNode = { tag, props: props ?? {}, children: kids };
        // 목록 상자의 value 는 고른 항목의 값이다
        if (tag === 'select') node.value = String((kids.find((k) => typeof k === 'object' && k.props.selected) as FakeNode | undefined)?.props.value ?? '');
        return node;
      },
      /** 호스트의 묻는 창. 시험이 정한 답을 하고, [ok] 면 클릭 안의 일(onOk)을 먼저 한다. 목록 상자는 시험이 고른 값으로 바꾼다. */
      confirmDialog: async (text: string, lines: string[], opts: Record<string, unknown>) => {
        dialogs.push({ text, lines, opts });
        const answer = answers.shift() ?? 'cancel';
        if (answer === 'ok') {
          if (opts.extra && pick !== undefined) (opts.extra as FakeNode).value = pick;
          (opts.onOk as (() => void) | undefined)?.();
        }
        return answer === 'ok';
      },
    });
    let pick: string | undefined;
    vm.runInContext(code, env);
    const run = async (expr: string) => JSON.parse(JSON.stringify(await (vm.runInContext(expr, env) as Promise<unknown>)));

    // [취소]: 쓰지 않고, 창도 열지 않는다
    answers.push('cancel');
    assert.deepEqual(await run(`METHODS.connectExternal({ name: 'Recorder' })`), { ok: false, error: 'INVALID_STATE', reason: 'cancelled', summary: '사람이 취소했습니다' });
    assert.equal(opened.length, 0);
    assert.equal(JSON.parse(t.fileText()!)['vendor-x'], undefined);
    // 확인 창의 글: 플러그인과 만든 곳, 연결 이름, 호스트, 전체 주소, 결과물을 보낼 수 있다는 것
    const confirm = dialogs[0];
    assert.match(confirm.text, /이 외부 연결을 만들려고 합니다\. 연결하면 이 주소로 작업의 결과물을 보낼 수 있게 됩니다/);
    assert.deepEqual(plain(confirm.lines), [
      `플러그인: ${t.plugin.manifest.title} (aic.story), 만든 곳: 공식`,
      '연결 이름: vendor-x',
      `주소의 호스트: ${new URL(t.mcp.base).host}`,
      `전체 주소: ${t.url}`,
      '이 로그인은 저장소 Default 에만 쓰입니다',
    ]);
    assert.equal(confirm.opts.ok, '연결');

    // [연결]: 클릭 안에서 빈 창을 열고, 승인 주소가 오면 opener 를 끊고 그 창을 보낸다. 화면에는 상태만 간다
    answers.push('ok');
    const done = await run(`METHODS.connectExternal({ name: 'Recorder' })`);
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.deepEqual(Object.keys(done).sort(), ['ok', 'state']);
    assert.equal(done.state.approval, 'needed');
    assert.ok(!JSON.stringify(done).includes(t.as.base), '화면에 승인 주소가 가지 않는다');
    assert.ok(!JSON.stringify(done).includes(t.mcp.base), '화면에 연결 주소가 가지 않는다');
    assert.equal(opened.length, 1);
    assert.deepEqual([opened[0].url, opened[0].target], ['about:blank', '_blank']);
    assert.ok(opened[0].win.replaced?.startsWith(`${t.as.base}/authorize?`), String(opened[0].win.replaced));
    assert.equal(opened[0].win.opener, null, '승인 화면이 호스트 창을 되짚지 못한다');
    assert.equal(opened[0].win.closed, false);
    assert.equal(dialogs.length, 2, '확인 창은 한 번이다');

    // 상태 읽기도 화면에는 상태만 준다
    const st = await run(`METHODS.externalState({ name: 'Recorder' })`);
    assert.deepEqual(Object.keys(st).sort(), ['approval', 'choices', 'connection', 'defined', 'described', 'instance', 'ok', 'signedIn', 'storage']);

    // 이미 있는 연결: 확인 창 없이 쓰고, 승인이 필요하면 "로그인 [열기]" 작은 창의 클릭으로 연다
    answers.push('ok');
    const again = await run(`METHODS.connectExternal({ name: 'Recorder' })`);
    assert.equal(again.ok, true, JSON.stringify(again));
    const login = dialogs.at(-1)!;
    assert.equal(login.text, '기록 도구 로그인');
    assert.deepEqual(plain(login.lines), [`로그인 화면의 호스트: ${new URL(t.as.base).host}`, '이 로그인은 저장소 Default 에만 쓰입니다']);
    assert.equal(login.opts.ok, '열기');
    const last = opened.at(-1)!;
    assert.ok(last.url.startsWith(`${t.as.base}/authorize?`));
    assert.deepEqual([last.target, last.features], ['_blank', 'noopener,noreferrer']);

    // 승인을 끝내고 설명을 다시 읽은 뒤 목록 창에서 고른다
    const back = await fetch(await t.as.approve(last.url), { redirect: 'manual' });
    assert.equal(back.status, 200);
    await until(async () => (await t.state()).state.described === true, '승인 뒤 설명 읽기');
    vm.runInContext(`latestRev = ${JSON.stringify(await t.latest())}`, env);
    pick = 'p-1';
    answers.push('ok');
    const chosen = await run(`METHODS.chooseExternalOption({ name: 'Recorder', field: 'project' })`);
    assert.deepEqual(chosen, { ok: true, chosen: 'p-1', chosenLabel: '<b>첫 프로젝트</b>' });
    const picker = dialogs.at(-1)!;
    assert.equal(picker.text, '기록 도구 의 project 를 고릅니다');
    assert.deepEqual(plain(picker.lines), ['저장할 곳']);
    const select = picker.opts.extra as FakeNode;
    assert.deepEqual(select.children.map((o) => [(o as FakeNode).props.value, ((o as FakeNode).children as string[]).join('')]), [['', '고르지 않음'], ['p-1', '<b>첫 프로젝트</b> (p-1)'], ['p-2', 'p-2']]);
    assert.equal((await t.instanceOf(st.instance)).chosen?.project, 'p-1', '외부 연결 화면과 같은 곳에 남는다');
    assert.deepEqual((await t.linkScreen(st.instance)).link.personOptions[0].chosen, 'p-1', '외부 연결 화면에도 보인다');
    // [취소] 와 "고르지 않음"
    answers.push('cancel');
    assert.equal((await run(`METHODS.chooseExternalOption({ name: 'Recorder', field: 'project' })`)).reason, 'cancelled');
    vm.runInContext(`latestRev = ${JSON.stringify(await t.latest())}`, env);
    pick = '';
    answers.push('ok');
    assert.deepEqual(await run(`METHODS.chooseExternalOption({ name: 'Recorder', field: 'project' })`), { ok: true, chosen: null, chosenLabel: null });
    assert.equal((await t.instanceOf(st.instance)).chosen, undefined);
    // 없는 칸은 거절이다
    assert.equal((await run(`METHODS.chooseExternalOption({ name: 'Recorder', field: 'nope' })`)).reason, 'person_option_unknown');
    // 모양이 틀린 부름은 던진다
    await assert.rejects(async () => vm.runInContext(`METHODS.connectExternal({})`, env), /name 은 manifest 의 requires\.external 에 있는 이름이어야 합니다/);
    await assert.rejects(async () => vm.runInContext(`METHODS.chooseExternalOption({ name: 'Recorder' })`, env), /field 는 사람이 고르는 칸의 이름이어야 합니다/);
    // manifest 에 없는 이름은 화면의 언어로 거절한다
    assert.deepEqual(await run(`METHODS.externalState({ name: 'Nope' })`), { ok: false, error: 'INVALID_INPUT', reason: 'no_connect', summary: '이 플러그인의 manifest 에 그 이름으로 만들 연결이 없습니다' });

    // 보기: 상태는 읽고 연결과 고르기는 던진다. capabilities 의 external.connect 는 false 다
    vm.runInContext(`viewInstance = { id: ${JSON.stringify(t.screen)}, kind: 'concept' }`, env);
    assert.equal((await run(`VIEW_METHODS.externalState({ name: 'Recorder' })`)).ok, true);
    await assert.rejects(async () => vm.runInContext(`VIEW_METHODS.connectExternal({ name: 'Recorder' })`, env), /읽기만 하는 보기입니다/);
    await assert.rejects(async () => vm.runInContext(`VIEW_METHODS.chooseExternalOption({ name: 'Recorder', field: 'project' })`, env), /읽기만 하는 보기입니다/);
  } finally {
    await t.close();
  }
});

/**
 * 호스트의 외부 연결 부름(host.js 조각)을 vm 으로 돌리는 틀. 시험이 answers 에 묻는 창의 답('ok' 나 'cancel')을 넣고, 창이 열리면 dialogs 에 남는다.
 * 답이 없으면 창은 닫히지 않은 채 기다린다(사람이 아직 누르지 않음).
 */
async function hostHarness(t: Awaited<ReturnType<typeof externalWorld>>) {
  const code = [
    slice('async function api(path, init = {}) {', '\nfunction post(msg)'),
    slice('function refusalText(res) {', '\n/** 저장소의 알림(StorageView'),
    slice('/** 승인 주소로 여는 것.', '\n/**\n * 연결 승인(032 31.6절)'),
    slice('function makerLabel(m) {', '\n/** 소개 화면의 만든 곳 한 줄. */'),
    slice('let externalBusy = false;', '\nconst METHODS = {'),
    `const METHODS = {${slice('  /** 외부 연결의 지금 상태(032 44.3절 2번).', '  /**\n   * 작업의 파일을 하나 더한다')}};`,
    `const VIEW_METHODS = {${slice('  /** 보기도 외부 연결의 상태는 읽는다', "};\n\nwindow.addEventListener('message', async (e) => {\n  if (!viewFrameEl")}};`,
  ].join('\n');
  const dialogs: Array<{ text: string; lines: string[]; opts: Record<string, unknown> }> = [];
  const answers: Array<'ok' | 'cancel'> = [];
  const waiting: Array<(v: boolean) => void> = [];
  const statuses: Array<[string, boolean]> = [];
  const env = vm.createContext({
    // api 의 다른 작업을 기다리는 표시(host-busy-note.test.ts 에서 본다)
    busyStart: () => null,
    busyEnd: () => undefined,
    ...koreanHost(),
    URL,
    URLSearchParams,
    fetch: (p: string, init: RequestInit) => fetch(`${t.core.url}${p}`, init),
    key: t.humanKey,
    documentId: t.documentId,
    shownInstance: t.screen,
    viewInstance: null,
    latestRev: await t.latest(),
    currentBase: () => null,
    newRequestId: () => rid(),
    setStatus: (text: string, bad = false) => statuses.push([text, bad]),
    STORAGE_REFUSALS: () => ({}),
    TRANSFER_REFUSALS: () => ({}),
    storageLabelOf: (x: string) => x,
    refreshLinkViews: () => {},
    window: { open: () => ({ opener: null, closed: false, close() {}, location: { replace() {} } }) },
    h: (tag: string, props: Record<string, unknown> | null, ...children: unknown[]) => ({ tag, props: props ?? {}, children }),
    confirmDialog: (text: string, lines: string[], opts: Record<string, unknown>) => {
      dialogs.push({ text, lines, opts });
      const answer = answers.shift();
      if (answer) return Promise.resolve(answer === 'ok');
      return new Promise<boolean>((resolve) => waiting.push(resolve));
    },
  });
  vm.runInContext(code, env);
  const run = async (expr: string) => JSON.parse(JSON.stringify(await (vm.runInContext(expr, env) as Promise<unknown>)));
  return { env, dialogs, answers, waiting, statuses, run };
}

test('호스트 화면: disconnectExternal 은 호스트의 로그아웃 확인 창에서 사람이 [로그아웃] 을 누를 때만 지운다. 창에는 저장소 한 줄이 있고, 화면에는 토큰과 주소가 가지 않는다. 보기에서는 던진다(032 46.5절, 46.6절)', async () => {
  const t = await externalWorld();
  try {
    // 연결하고 승인을 끝낸다
    const done = await t.connectCall({ confirmed: true });
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal((await fetch(await t.as.approve(done.approval.url), { redirect: 'manual' })).status, 200);
    await until(async () => (await t.state()).state.described === true, '승인 뒤 설명 읽기');
    const login = () => JSON.parse(fs.readFileSync(t.secretsFile, 'utf8'))['vendor-x'].oauthByStorage?.Default;
    assert.ok(login()?.tokens, '로그인했다');
    assert.equal((await t.state()).state.signedIn, true);
    const host = await hostHarness(t);

    // 사람이 아직 누르지 않았으면 코어에 보내지 않는다. 같은 때 다른 부름은 external_busy 다
    const pending = host.run(`METHODS.disconnectExternal({ name: 'Recorder' })`);
    await until(async () => host.dialogs.length === 1, '로그아웃 확인 창');
    const dialog = host.dialogs[0];
    assert.equal(dialog.text, '저장소 Default 에서 기록 도구 로그아웃');
    assert.deepEqual(plain(dialog.lines), ['이 로그인은 저장소 Default 에만 쓰입니다', '연결과 고른 설정은 그대로 둡니다. 다시 쓰려면 로그인합니다']);
    assert.equal(dialog.opts.ok, '로그아웃');
    assert.equal((await host.run(`METHODS.disconnectExternal({ name: 'Recorder' })`)).reason, 'external_busy');
    assert.ok(login()?.tokens, '누르기 전에는 지우지 않는다');
    // [취소]
    host.waiting.shift()!(false);
    assert.deepEqual(await pending, { ok: false, error: 'INVALID_STATE', reason: 'cancelled', summary: '사람이 취소했습니다' });
    assert.ok(login()?.tokens, '취소하면 지우지 않는다');

    // [로그아웃]: 코어가 지우고 답에는 토큰과 주소가 없다
    host.answers.push('ok');
    const out = await host.run(`METHODS.disconnectExternal({ name: 'Recorder' })`);
    assert.deepEqual(out, { ok: true, connection: 'vendor-x', storage: 'Default', revoked: false });
    assert.equal(login(), undefined);
    assert.equal((await t.state()).state.signedIn, false);
    assert.ok(t.notices.some((x) => x.kind === 'link' && x.id === 'vendor-x'), 'link 알림을 보낸다');
    assert.ok(!JSON.stringify(out).includes(t.as.base) && !JSON.stringify(out).includes(t.mcp.base));
    assert.deepEqual(host.statuses.at(-1), ['저장소 Default 에서 기록 도구 로그아웃했습니다', false]);
    // 다시 눌러도 같은 모양이다
    host.answers.push('ok');
    assert.deepEqual(await host.run(`METHODS.disconnectExternal({ name: 'Recorder' })`), { ok: true, connection: 'vendor-x', storage: 'Default', revoked: false });
    // 모양이 틀린 부름은 던지고, manifest 에 없는 이름은 창을 띄우지 않고 거절한다
    await assert.rejects(async () => vm.runInContext(`METHODS.disconnectExternal({})`, host.env), /name 은 manifest 의 requires\.external 에 있는 이름이어야 합니다/);
    const before = host.dialogs.length;
    assert.equal((await host.run(`METHODS.disconnectExternal({ name: 'Nope' })`)).reason, 'no_connect');
    assert.equal(host.dialogs.length, before);
    // 보기는 던진다
    vm.runInContext(`viewInstance = { id: ${JSON.stringify(t.screen)}, kind: 'concept' }`, host.env);
    await assert.rejects(async () => vm.runInContext(`VIEW_METHODS.disconnectExternal({ name: 'Recorder' })`, host.env), /읽기만 하는 보기입니다\. 로그아웃하려면/);
  } finally {
    await t.close();
  }
});

test('호스트 화면: capabilities 의 external 은 주 화면에서 connect, disconnect 가 true, 보기에서 둘 다 false 다', () => {
  assert.match(slice('  async capabilities() {\n    if (!documentId)', '  /** 외부 연결의 지금 상태'), /external: \{ connect: true, disconnect: true \}/);
  assert.match(slice('  async capabilities() {\n    const inst = viewInstance', '\n};'), /external: \{ connect: false, disconnect: false \}/);
  // link 알림은 플러그인 화면에 external 로도 간다(032 44.4절)
  assert.match(slice("else if (kind === 'link') {", "else if (kind === 'activity')"), /post\(\{ event: 'external' \}\);\s*postView\(\{ event: 'external' \}\);/);
  // 맨 위의 function open 은 window.open 을 덮어 승인 창을 열지 못하게 한다(브라우저 점검에서 찾은 것)
  assert.doesNotMatch(HOST, /^(async )?function open\(/m);
});
