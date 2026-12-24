// AI 앱의 새 대화 열기(new-chat.md)의 코어 쪽. 여는 주소의 모양, 이 컴퓨터의 사람만 부르는 것을 본다. 앱을 열고 찾는 함수는 바꿔 넣는다. 실제 앱을 열지 않는다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { START_LINE } from '../../packages/core/src/host/start-guide.ts';
import { newChatAddress, startLine, type StartApp } from '../../packages/core/src/launch/address.ts';
import { type StartAppState } from '../../packages/core/src/launch/launch.ts';
import { runner, story } from '../conformance/helpers.ts';

let data: string;
let storage: Storage;
let server: CoreServer;
let humanKey: string;
let aiKey: string;
let apps: Record<StartApp, StartAppState>;
const opened: string[] = [];
const registered: StartApp[] = [];

before(async () => {
  data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-launch-'));
  storage = await openStorage(`sqlite:${path.join(data, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  humanKey = await auth.issue(HUMAN_ID);
  aiKey = await auth.issue(AI_ID);
  apps = { claude: { installed: true, registered: true, route: 'claude-code' }, chatgpt: { installed: true, registered: false, route: 'codex' } };
  server = await startCoreServer({
    engine: new Engine(storage, runner, new Map([[story.manifest.id, story]])),
    auth,
    plugins: new Map([[story.manifest.id, story]]),
    port: 0,
    data,
    version: '9.9.9',
    launch: {
      apps: async () => structuredClone(apps),
      register: async (app) => {
        registered.push(app);
        apps[app].registered = true;
        return { ok: true, output: 'done' };
      },
      open: (address) => (opened.push(address), true),
    },
  });
});

after(async () => {
  await server.close();
  await storage.close();
  fs.rmSync(data, { recursive: true, force: true });
});

async function call(p: string, body?: unknown, key = humanKey): Promise<{ status: number; body: any }> {
  const res = await fetch(`${server.url}/api/launch${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json() };
}

test('여는 주소는 정해 둔 모양뿐이고, 글의 특수 글자는 모두 바뀐 글자로 들어간다', () => {
  const text = encodeURIComponent(START_LINE);
  assert.equal(newChatAddress('claude-code'), `claude://code/new?q=${text}`);
  assert.equal(newChatAddress('claude-cli'), `claude-cli://open?q=${text}`);
  assert.equal(newChatAddress('codex'), `codex://new?prompt=${text}`);
  // 저장소 이름이 앞에 붙은 작업 id 에 셸이 읽는 글자가 있어도 주소에는 그대로 나오지 않는다
  const odd = newChatAddress('codex', `a'b" & %PATH% | 가/doc-1`);
  assert.match(odd, /^codex:\/\/new\?prompt=[A-Za-z0-9%._-]+$/);
  assert.equal(decodeURIComponent(odd.split('prompt=')[1]), startLine(`a'b" & %PATH% | 가/doc-1`));
});

test('AI 키는 어느 주소도 부르지 못한다', async () => {
  const before = opened.length;
  for (const [p, body] of [['', undefined], ['/open', { app: 'claude' }], ['/register', { app: 'chatgpt' }]] as const) {
    const r = await call(p, body, aiKey);
    assert.equal(r.body.reason, 'person_only', p);
    assert.equal(r.body.ok, false, p);
  }
  assert.equal(opened.length, before);
  assert.deepEqual(registered, []);
});

test('다른 컴퓨터의 사람 키는 local_only 로 거절한다', async () => {
  const res = await fetch(`${server.url}/api/participants`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'human', name: 'Pia' }) });
  const remote = ((await res.json()) as { key: string }).key;
  for (const [p, body] of [['', undefined], ['/open', { app: 'claude' }], ['/register', { app: 'chatgpt' }]] as const) {
    const r = await call(p, body, remote);
    assert.equal(r.status, 403, p);
    assert.equal(r.body.reason, 'local_only', p);
  }
});

test('새 대화를 연다. 화면이 준 주소와 없는 작업은 받지 않고, 앱이 없으면 열지 않는다', async () => {
  opened.length = 0;
  assert.equal((await call('/open', { app: 'claude' })).body.opened, true);
  assert.deepEqual(opened, [newChatAddress('claude-code')]);
  opened.length = 0;
  assert.equal((await call('/open', { app: 'file:///x' })).body.reason, 'launch_app');
  assert.equal((await call('/open', { app: 'claude', document: 'doc-999' })).body.reason, 'launch_work');
  apps.claude.route = null;
  assert.equal((await call('/open', { app: 'claude' })).body.opened, false);
  apps.claude.route = 'claude-code';
  assert.deepEqual(opened, []);
});

test('앱의 상태와 버전을 준다. 없앤 주소는 없다', async () => {
  assert.deepEqual(Object.keys((await call('')).body).sort(), ['apps', 'ok', 'version']);
  for (const [p, body] of [['/state', undefined], ['/codex-chats', undefined], ['/send', {}], ['/choice', {}]] as const) assert.equal((await call(p, body)).status, 404, p);
});

test('등록은 사람이 누를 때만 하고, 되었는지는 다시 본 것으로 답한다', async () => {
  assert.deepEqual(registered, []);
  const r = await call('/register', { app: 'chatgpt' });
  assert.equal(r.body.registered, true);
  assert.equal(r.body.apps.chatgpt.registered, true);
  assert.deepEqual(registered, ['chatgpt']);
});

test('없앤 관리 창의 파일과 다시 켜기 주소는 사람에게도 없다', async () => {
  const headers = { authorization: `Bearer ${humanKey}` };
  for (const f of ['start.html', 'start.js', 'start-lang-en.js']) assert.equal((await fetch(`${server.url}/${f}`, { headers })).status, 404, f);
  for (const method of ['GET', 'POST']) assert.equal((await fetch(`${server.url}/api/restart`, { method, headers })).status, 404, method);
});
