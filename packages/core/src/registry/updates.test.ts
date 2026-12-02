// 시작할 때 새 버전 알리기(035 14절)의 일 시험. npm 과 등록 사이트 대신 가짜 fetch 가 답한다. 하루 동안 다시 묻지 않기, 2초 한도, 끄는 환경
// 변수, 버전 견주기, 설치 패키지에 든 플러그인 빼기, 보내는 것, 읽지 못했을 때를 본다. 켜진 코어와 화면의 시험은 tests/e2e/updates.test.ts 에
// 있다. npm test 는 AIC_NO_UPDATE_CHECK=1 로 돌므로(tests/test-env.mjs) 이 시험은 env 를 따로 준다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeInstalled, type InstalledRecord } from './installed.ts';
import { writeRegistryConfig } from './client.ts';
import {
  cachedUpdates,
  checkUpdates,
  plannedPlugins,
  siteTargets,
  UPDATE_MAX_AGE_MS,
  UPDATE_TIMEOUT_MS,
  updateCheckFile,
  updateCheckOff,
  updateLines,
  UpdateNotice,
  updateRegistryUrl,
  type UpdateCheckOptions,
  type UpdatePlugin,
} from './updates.ts';

const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-updates-'));
  temps.push(d);
  return d;
};
after(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const NPM = 'https://npm.example.test';
const SITE = 'https://registry.example.test';
const T0 = Date.parse('2026-12-01T00:00:00.000Z');

const record = (id: string, over: Partial<InstalledRecord> = {}): InstalledRecord => ({
  id,
  version: '1.0.0',
  sha256: 'a'.repeat(64),
  digest: 'b'.repeat(64),
  source: `${SITE}/files/${id}.tgz`,
  registry: SITE,
  direct: true,
  installedAt: '2026-11-30T00:00:00.000Z',
  ...over,
});

/** 데이터 폴더. 설치 기록과 사이트 주소(registry.json, 로그인 키 포함)를 쓴다. */
function dataWith(records: InstalledRecord[]): string {
  const data = tmp();
  writeInstalled(data, new Map(records.map((r) => [r.id, r])));
  // 사이트에 로그인한 키가 있어도 새 버전 확인은 키를 보내지 않는다
  writeRegistryConfig(data, { url: SITE, logins: { [SITE]: { key: 'site-secret-key', account: 'me', savedAt: '2026-11-30T00:00:00.000Z' } } });
  return data;
}

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
}

/** 가짜 npm 과 사이트. latest 를 바꾸면 다음 답이 바뀐다. mode 로 실패를 흉내 낸다. */
function fakeNet() {
  const state = {
    npm: '0.4.0' as string | null,
    site: { 'rawdev.tree': '1.2.0', 'rawdev.list': '1.0.0' } as Record<string, string | null>,
    mode: 'ok' as 'ok' | 'down' | 'hang' | 'garbage',
    calls: [] as Call[],
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    state.calls.push({ url, method: init?.method ?? 'GET', headers });
    if (state.mode === 'down') throw new TypeError('fetch failed');
    if (state.mode === 'hang') {
      // AbortSignal.timeout 의 타이머는 프로세스를 붙잡지 않는다. 실제 fetch 는 연결이 붙잡으므로 가짜도 타이머로 붙잡는다
      return new Promise<Response>((_, reject) => {
        const keep = setTimeout(() => undefined, 60_000);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(keep);
          reject(init.signal!.reason);
        });
      });
    }
    if (state.mode === 'garbage') return new Response('<html>점검 중</html>', { status: 200 });
    if (url === `${NPM}/aicommunicator/latest`) {
      return state.npm === null ? new Response('{}', { status: 404 }) : Response.json({ name: 'aicommunicator', version: state.npm });
    }
    const m = /^https:\/\/registry\.example\.test\/api\/plugins\/([^/?]+)$/.exec(url);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (!(id in state.site)) return Response.json({ error: { code: 'not_found', message: '없다' } }, { status: 404 });
      return Response.json({ id, owner: 'rawdev', createdAt: '2026-11-01T00:00:00.000Z', latest: state.site[id], versions: [] });
    }
    return new Response('not here', { status: 404 });
  };
  return { state, fetch: fetchImpl };
}

const installedTree: UpdatePlugin = { id: 'rawdev.tree', version: '1.0.0', origin: 'installed' };

function opts(data: string, net: ReturnType<typeof fakeNet>, over: Partial<UpdateCheckOptions> = {}): UpdateCheckOptions {
  return { dataDir: data, currentVersion: '0.3.0', plugins: [installedTree], now: () => T0, fetch: net.fetch, npmRegistry: NPM, registry: SITE, env: {}, ...over };
}

test('새 버전을 알린다. npm 에는 패키지 이름만, 사이트에는 플러그인 id 만 키 없이 보내고 결과를 update-check.json 에 남긴다', async () => {
  const data = dataWith([record('rawdev.tree')]);
  const net = fakeNet();
  const r = await checkUpdates(opts(data, net));
  assert.equal(r.off, false);
  assert.deepEqual(r.package, { current: '0.3.0', latest: '0.4.0' });
  assert.deepEqual(r.plugins, [{ id: 'rawdev.tree', current: '1.0.0', latest: '1.2.0' }]);
  assert.deepEqual(r.errors, []);
  assert.equal(r.checkedAt, new Date(T0).toISOString());
  assert.deepEqual(net.state.calls.map((c) => c.url).sort(), [`${NPM}/aicommunicator/latest`, `${SITE}/api/plugins/rawdev.tree`]);
  for (const c of net.state.calls) {
    assert.equal(c.method, 'GET');
    assert.equal(c.headers.authorization, undefined, `${c.url} 에 키를 보내지 않는다`);
    assert.ok(!c.url.includes('?'), '찾는 글이나 다른 값을 붙이지 않는다');
  }
  const saved = JSON.parse(fs.readFileSync(updateCheckFile(data), 'utf8'));
  assert.deepEqual(saved, {
    npm: { registry: NPM, checkedAt: new Date(T0).toISOString(), latest: '0.4.0' },
    site: { registry: SITE, checkedAt: new Date(T0).toISOString(), latest: { 'rawdev.tree': '1.2.0' } },
  });
  assert.ok(!JSON.stringify(saved).includes('0.3.0'), '지금 버전은 파일에 적지 않는다. 견주기는 읽을 때마다 한다');
  assert.deepEqual(updateLines(r), [
    'Update available: aicommunicator 0.4.0 (you have 0.3.0). To install it, run aic stop, then npm i -g aicommunicator, then aic start.',
    'Update available: plugin rawdev.tree 1.2.0 (you have 1.0.0).',
    'To update the plugins, run aic plugin update.',
  ]);
});

test('하루(24시간) 안에는 다시 묻지 않고 파일의 것을 쓴다. 하루가 지나면 다시 묻는다', async () => {
  const data = dataWith([record('rawdev.tree')]);
  const net = fakeNet();
  let now = T0;
  const o = opts(data, net, { now: () => now });
  await checkUpdates(o);
  assert.equal(net.state.calls.length, 2);
  // 그사이 npm 과 사이트에 더 새 버전이 나와도 하루 안에는 묻지 않는다
  net.state.npm = '0.5.0';
  net.state.site['rawdev.tree'] = '1.3.0';
  now = T0 + UPDATE_MAX_AGE_MS - 1;
  const cached = await checkUpdates(o);
  assert.equal(net.state.calls.length, 2, '하루 안에는 요청을 보내지 않는다');
  assert.equal(cached.package?.latest, '0.4.0');
  assert.equal(cached.plugins[0].latest, '1.2.0');
  // 사람이 새 버전을 설치하면 파일을 다시 읽지 않아도 알림이 사라진다(지금 버전과 읽을 때마다 견준다)
  const updated = await checkUpdates({ ...o, currentVersion: '0.4.0', plugins: [{ ...installedTree, version: '1.2.0' }] });
  assert.equal(updated.package, null);
  assert.deepEqual(updated.plugins, [], '설치 기록과 버전이 다른 것은 견주지 않는다');
  assert.equal(net.state.calls.length, 2);
  now = T0 + UPDATE_MAX_AGE_MS;
  const again = await checkUpdates(o);
  assert.equal(net.state.calls.length, 4, '하루가 지나면 둘 다 다시 묻는다');
  assert.equal(again.package?.latest, '0.5.0');
  assert.equal(again.plugins[0].latest, '1.3.0');
  // 시계가 뒤로 가 앞날에 읽은 것으로 적혀 있으면 낡은 것으로 보고 다시 묻는다
  now = T0;
  await checkUpdates(o);
  assert.equal(net.state.calls.length, 6);
});

test('파일에 없는 플러그인이 새로 설치되었으면 하루 안이어도 사이트에 다시 묻는다. 다른 주소에서 읽은 것은 쓰지 않는다', async () => {
  const data = dataWith([record('rawdev.tree'), record('rawdev.list')]);
  const net = fakeNet();
  await checkUpdates(opts(data, net));
  assert.equal(net.state.calls.length, 2);
  const list: UpdatePlugin = { id: 'rawdev.list', version: '0.9.0', origin: 'installed' };
  writeInstalled(data, new Map([['rawdev.tree', record('rawdev.tree')], ['rawdev.list', record('rawdev.list', { version: '0.9.0' })]]));
  const r = await checkUpdates(opts(data, net, { plugins: [installedTree, list] }));
  assert.deepEqual(net.state.calls.slice(2).map((c) => c.url).sort(), [`${SITE}/api/plugins/rawdev.list`, `${SITE}/api/plugins/rawdev.tree`], 'npm 은 묻지 않고 사이트만 다시 묻는다');
  assert.deepEqual(r.plugins.map((p) => `${p.id} ${p.latest}`), ['rawdev.list 1.0.0', 'rawdev.tree 1.2.0']);
  // npm 주소가 바뀌면(시험의 AIC_UPDATE_REGISTRY) 그 주소에 다시 묻는다
  const other = 'https://npm2.example.test';
  const before = net.state.calls.length;
  await checkUpdates(opts(data, net, { npmRegistry: other }));
  assert.deepEqual(net.state.calls.slice(before).map((c) => c.url), [`${other}/aicommunicator/latest`]);
});

test('요청마다 2초를 넘으면 그만두고 던지지 않는다. 파일은 바꾸지 않는다', { timeout: 10_000 }, async () => {
  assert.equal(UPDATE_TIMEOUT_MS, 2000);
  const data = dataWith([record('rawdev.tree')]);
  const net = fakeNet();
  net.state.mode = 'hang';
  const started = Date.now();
  const r = await checkUpdates(opts(data, net, { timeoutMs: undefined }));
  const took = Date.now() - started;
  assert.ok(took >= 1900 && took < 3500, `npm 과 사이트를 함께 묻고 2초 안팎에 끝난다(${took}ms)`);
  assert.equal(r.package, null);
  assert.deepEqual(r.plugins, []);
  assert.equal(r.errors.length, 2, r.errors.join('\n'));
  assert.ok(!fs.existsSync(updateCheckFile(data)), '읽지 못했으면 쓰지 않는다');
});

test('읽지 못하면 파일의 마지막 것을 그대로 쓴다. 닿지 않거나 답이 틀려도 던지지 않는다', async () => {
  const data = dataWith([record('rawdev.tree')]);
  const net = fakeNet();
  await checkUpdates(opts(data, net));
  const saved = fs.readFileSync(updateCheckFile(data), 'utf8');
  for (const mode of ['down', 'garbage'] as const) {
    net.state.mode = mode;
    const r = await checkUpdates(opts(data, net, { now: () => T0 + UPDATE_MAX_AGE_MS + 1 }));
    assert.equal(r.errors.length, 2, `${mode}: ${r.errors.join('\n')}`);
    assert.equal(r.package?.latest, '0.4.0', `${mode}: 마지막으로 읽은 버전을 쓴다`);
    assert.equal(r.plugins[0]?.latest, '1.2.0');
    assert.equal(fs.readFileSync(updateCheckFile(data), 'utf8'), saved, `${mode}: 파일을 바꾸지 않는다`);
  }
  // 깨진 파일은 없는 것으로 본다
  fs.writeFileSync(updateCheckFile(data), '{ 깨짐');
  net.state.mode = 'ok';
  const fresh = await checkUpdates(opts(data, net));
  assert.equal(fresh.package?.latest, '0.4.0');
  // npm 이 버전이 아닌 값을 주면 쓰지 않는다
  net.state.npm = 'latest-and-greatest';
  const bad = await checkUpdates(opts(dataWith([]), net));
  assert.equal(bad.package, null);
  assert.match(bad.errors.join(), /did not give a version/);
});

test('AIC_NO_UPDATE_CHECK=1 이면 묻지도 파일을 읽거나 쓰지도 않는다. 비었거나 0 이면 끄지 않는다', async () => {
  assert.equal(updateCheckOff({ AIC_NO_UPDATE_CHECK: '1' }), true);
  assert.equal(updateCheckOff({ AIC_NO_UPDATE_CHECK: 'yes' }), true);
  assert.equal(updateCheckOff({ AIC_NO_UPDATE_CHECK: '' }), false);
  assert.equal(updateCheckOff({ AIC_NO_UPDATE_CHECK: '0' }), false);
  assert.equal(updateCheckOff({}), false);
  const data = dataWith([record('rawdev.tree')]);
  const net = fakeNet();
  const r = await checkUpdates(opts(data, net, { env: { AIC_NO_UPDATE_CHECK: '1' } }));
  assert.deepEqual(r, { off: true, checkedAt: null, package: null, plugins: [], errors: [] });
  assert.equal(net.state.calls.length, 0);
  assert.ok(!fs.existsSync(updateCheckFile(data)));
  assert.equal(cachedUpdates(opts(data, net, { env: { AIC_NO_UPDATE_CHECK: '1' } })).off, true);
  // 켜진 코어의 알림도 끈다(aic start --no-update-check 는 enabled: false)
  const notice = new UpdateNotice({ ...opts(data, net), enabled: false });
  notice.start();
  assert.equal((await notice.view()).off, true);
  assert.equal(net.state.calls.length, 0);
  // npm 주소는 AIC_UPDATE_REGISTRY 가 바꾼다. 빈 값은 주지 않은 것이다
  assert.equal(updateRegistryUrl({}), 'https://registry.npmjs.org');
  assert.equal(updateRegistryUrl({ AIC_UPDATE_REGISTRY: 'http://127.0.0.1:9/' }), 'http://127.0.0.1:9');
  assert.equal(updateRegistryUrl({ AIC_UPDATE_REGISTRY: '' }), 'https://registry.npmjs.org');
});

test('버전은 semver 로 견준다(0.10.0 은 0.9.0 보다 높고, 미리보기는 정식보다 낮다). 같거나 낮으면 알리지 않는다', async () => {
  const cases: Array<[current: string, latest: string, newer: boolean]> = [
    ['0.9.0', '0.10.0', true],
    ['0.10.0', '0.9.0', false],
    ['1.0.0', '1.0.0', false],
    ['1.0.0-beta.2', '1.0.0', true],
    ['1.0.0', '1.0.0-beta.2', false],
    ['1.0.0-beta.2', '1.0.0-beta.10', true],
  ];
  for (const [current, latest, newer] of cases) {
    const net = fakeNet();
    net.state.npm = latest;
    net.state.site['rawdev.tree'] = latest;
    const data = dataWith([record('rawdev.tree', { version: current })]);
    const r = await checkUpdates(opts(data, net, { currentVersion: current, plugins: [{ id: 'rawdev.tree', version: current, origin: 'installed' }] }));
    assert.equal(r.package !== null, newer, `설치 패키지 ${current} 와 ${latest}`);
    assert.equal(r.plugins.length === 1, newer, `플러그인 ${current} 와 ${latest}`);
  }
});

test('설치 패키지에 든 플러그인은 견주지 않는다. 의존으로 들어온 것, 손으로 넣은 것, 파일로 설치한 것, 기록과 버전이 다른 것도 뺀다', async () => {
  const data = dataWith([
    record('rawdev.tree'),
    record('aic.plan'),
    record('rawdev.dep', { direct: false }),
    record('rawdev.file', { registry: undefined, source: 'C:/x/rawdev.file.tgz' }),
    record('rawdev.old', { version: '0.5.0' }),
  ]);
  const plugins: UpdatePlugin[] = [
    installedTree,
    // 설치 기록이 있어도 설치 패키지의 것이 올라왔으면 견주지 않는다
    { id: 'aic.plan', version: '1.0.0', origin: 'bundled' },
    { id: 'aic.story', version: '0.3.0', origin: 'bundled' },
    { id: 'rawdev.dep', version: '1.0.0', origin: 'installed' },
    { id: 'rawdev.file', version: '1.0.0', origin: 'installed' },
    { id: 'rawdev.hand', version: '1.0.0', origin: 'installed' },
    { id: 'rawdev.old', version: '0.6.0', origin: 'installed' },
    // origin 이 없는 것(옛 코어의 run.json)도 뺀다
    { id: 'rawdev.tree', version: '1.0.0' },
  ];
  assert.deepEqual(siteTargets(data, plugins), [installedTree]);
  const net = fakeNet();
  for (const id of ['aic.plan', 'aic.story', 'rawdev.dep', 'rawdev.file', 'rawdev.hand', 'rawdev.old']) net.state.site[id] = '9.0.0';
  const r = await checkUpdates(opts(data, net, { plugins }));
  assert.deepEqual(net.state.calls.filter((c) => c.url.startsWith(SITE)).map((c) => c.url), [`${SITE}/api/plugins/rawdev.tree`], '사이트에는 견줄 플러그인의 id 만 보낸다');
  assert.deepEqual(r.plugins.map((p) => p.id), ['rawdev.tree']);
  // 사이트에서 받은 플러그인이 없으면 사이트에 묻지 않는다
  const none = fakeNet();
  await checkUpdates(opts(dataWith([]), none, { plugins: [{ id: 'aic.story', version: '0.3.0', origin: 'bundled' }] }));
  assert.deepEqual(none.state.calls.map((c) => c.url), [`${NPM}/aicommunicator/latest`]);
  // 사이트에 없는 플러그인(not_found)은 알리지 않고 실패로도 보지 않는다
  const gone = fakeNet();
  delete gone.state.site['rawdev.tree'];
  const r2 = await checkUpdates(opts(dataWith([record('rawdev.tree')]), gone));
  assert.deepEqual(r2.plugins, []);
  assert.deepEqual(r2.errors, []);
});

test('설치 패키지의 버전을 모르면(소스로 켠 코어) npm 에 묻지 않는다(14절 8번)', async () => {
  const data = dataWith([record('rawdev.tree')]);
  const net = fakeNet();
  const r = await checkUpdates(opts(data, net, { currentVersion: null }));
  assert.equal(r.package, null);
  assert.deepEqual(net.state.calls.map((c) => c.url), [`${SITE}/api/plugins/rawdev.tree`]);
  assert.equal(JSON.parse(fs.readFileSync(updateCheckFile(data), 'utf8')).npm, undefined);
});

test('켜기 전에 짐작한 플러그인: 데이터 폴더의 것 가운데 설치 패키지에 같거나 높은 버전이 있는 것은 뺀다', () => {
  const data = tmp();
  const folder = (dir: string, id: string, version: string) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id, version, title: id, protocol: '0.1', dataVersion: 1, logic: 'dist/logic.js', ui: 'ui/index.html' }));
    return { dir, manifest: JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) };
  };
  folder(path.join(data, 'plugins', 'plugin-rawdev.tree'), 'rawdev.tree', '1.0.0');
  folder(path.join(data, 'plugins', 'plugin-aic.plan'), 'aic.plan', '0.2.0');
  folder(path.join(data, 'plugins', 'plugin-aic.story'), 'aic.story', '0.4.0');
  const bundledRoot = tmp();
  const bundled = [folder(path.join(bundledRoot, 'plugin-plan'), 'aic.plan', '0.2.0'), folder(path.join(bundledRoot, 'plugin-story'), 'aic.story', '0.3.0')];
  assert.deepEqual(plannedPlugins(data, bundled), [
    { id: 'aic.story', version: '0.4.0', origin: 'installed' },
    { id: 'rawdev.tree', version: '1.0.0', origin: 'installed' },
  ]);
});

test('같은 데이터 폴더의 확인은 한 번에 하나씩 돈다. 켜진 코어의 알림은 뒤에서 한 번 확인하고 결과를 기다려 준다', async () => {
  const data = dataWith([record('rawdev.tree')]);
  const net = fakeNet();
  // aic start 와 코어가 함께 불러도 뒤의 것은 앞의 것이 쓴 파일을 읽는다
  const [a, b] = await Promise.all([checkUpdates(opts(data, net)), checkUpdates(opts(data, net))]);
  assert.equal(net.state.calls.length, 2);
  assert.deepEqual(a.package, b.package);
  const fresh = dataWith([record('rawdev.tree')]);
  const net2 = fakeNet();
  const notice = new UpdateNotice(opts(fresh, net2));
  notice.start();
  notice.start();
  const v = await notice.view();
  assert.equal(net2.state.calls.length, 2, '한 번만 확인한다');
  assert.equal(v.package?.latest, '0.4.0');
  // 파일이 바뀌면(aic start 가 새로 씀) 다시 묻지 않고 그것을 따른다
  const saved = JSON.parse(fs.readFileSync(updateCheckFile(fresh), 'utf8'));
  saved.npm.latest = '0.6.0';
  fs.writeFileSync(updateCheckFile(fresh), JSON.stringify(saved));
  assert.equal((await notice.view()).package?.latest, '0.6.0');
  assert.equal(net2.state.calls.length, 2);
});
