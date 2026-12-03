// 사용 통계를 켠 동안에만 묶음 받기에 붙이는 X-AIC-Client 머리글(rawdev 2026-12-03, packages/core/src/registry/usage-stats.ts). 사이트
// 대신 요청의 주소와 머리글을 적어 두는 가짜 fetch 를 쓴다. aic plugin install, update, sync, 화면의 설치와 맞추기, inspect 가 보내는 값과
// 다른 요청에는 붙지 않는 것을 본다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packBundle, readBundle, stateId, type StateEntry } from '../../manifest/src/index.ts';
import {
  aiClientName,
  clientHeaderValue,
  cliAiName,
  downloadClientHeader,
  PluginRunner,
  RegistryClient,
  usageStatsFile,
  usageStatsOn,
  type VersionInfo,
} from '../../core/src/index.ts';
import { PluginManager } from '../../core/src/registry/manager.ts';
import { fetchForInspect, installFromRegistry, pluginEnv, syncToState, updatePlugins } from './plugins.ts';
import { layout, version } from './paths.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const packages = path.resolve(here, '../..');
const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-stats-'));
  temps.push(d);
  return d;
};
after(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

// npm test 는 다른 시험처럼 이 값을 물려받지 않지만, 사람이 껐을 수 있으므로 이 시험에서는 지운다. 끄는 시험은 env 를 따로 준다
delete process.env.AIC_NO_STATS;

/** plugin-tree 의 빌드로 만든 다른 id 와 버전의 묶음. */
const tree = JSON.parse(fs.readFileSync(path.join(packages, 'plugin-tree', 'manifest.json'), 'utf8'));
function bundleOf(id: string, ver: string): Buffer {
  return packBundle({
    'manifest.json': JSON.stringify({ ...tree, id, version: ver, manual: undefined, samples: undefined, icon: undefined, protocol: '0.1' }),
    [tree.logic]: fs.readFileSync(path.join(packages, 'plugin-tree', tree.logic)),
    'ui/index.html': fs.readFileSync(path.join(packages, 'plugin-tree', 'ui', 'index.html')),
    LICENSE: fs.readFileSync(path.join(packages, 'plugin-tree', 'LICENSE')),
  });
}

/** 가짜 사이트. 요청마다 method, 경로, x-aic-client 머리글을 적는다. */
function fakeSite() {
  const versions = new Map<string, VersionInfo[]>();
  const files = new Map<string, Buffer>();
  const states = new Map<string, StateEntry[]>();
  const seen: Array<{ method: string; path: string; client: string | null }> = [];
  const add = (id: string, ver: string) => {
    const buffer = bundleOf(id, ver);
    const b = readBundle(buffer);
    const file = `/files/${id}-${ver}.tgz`;
    files.set(file, buffer);
    const info: VersionInfo = { id, version: ver, manifest: b.manifest, file, sha256: b.sha256, size: b.size, publishedAt: '2026-12-03T00:00:00.000Z', readme: null, deprecated: null, removed: null };
    versions.set(id, [info, ...(versions.get(id) ?? [])]);
    return info;
  };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    seen.push({ method, path: url.pathname, client: headers.get('x-aic-client') });
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] === 'files') {
      const f = files.get(url.pathname);
      return f ? new Response(new Uint8Array(f), { status: 200 }) : reply(404, { error: { code: 'not_found', message: 'no' } });
    }
    if (parts[0] === 'api' && parts[1] === 'plugins' && parts.length === 2) return reply(200, { page: 1, pageSize: 30, total: 0, plugins: [] });
    if (parts[0] === 'api' && parts[1] === 'plugins') {
      const list = versions.get(parts[2]);
      if (!list) return reply(404, { error: { code: 'not_found', message: 'no' } });
      if (method === 'PUT') return reply(201, list[0]);
      if (parts.length === 4) return reply(200, list.find((v) => v.version === parts[3]));
      return reply(200, { id: parts[2], owner: 'rawdev', createdAt: '', latest: list[0].version, versions: list });
    }
    if (parts[0] === 'api' && parts[1] === 'states') {
      if (method === 'PUT') states.set(parts[2], (JSON.parse(String(init?.body)) as { plugins: StateEntry[] }).plugins);
      const plugins = states.get(parts[2]);
      if (!plugins) return reply(404, { error: { code: 'not_found', message: 'no' } });
      return reply(200, { id: parts[2], plugins: plugins.map((p) => ({ ...p, file: `/files/${p.id}-${p.version}.tgz`, removed: null })) });
    }
    return reply(404, { error: { code: 'not_found', message: `${method} ${url.pathname}` } });
  }) as typeof fetch;
  const downloads = () => seen.filter((s) => s.path.startsWith('/files/'));
  return { add, states, seen, downloads, fetchImpl, url: 'http://site.test' };
}

/** 사용 통계를 켠 데이터 폴더. */
function dataOn(): string {
  const d = tmp();
  fs.writeFileSync(usageStatsFile(d), JSON.stringify({ on: true }));
  return d;
}

const runner = await PluginRunner.create();
const l = layout(here);
const aic = version(l);
const os_ = process.platform;
const log = () => undefined;
const yes = async () => true;

test('usageStatsOn 은 usage-stats.json 의 on 이 true 일 때만 켜지고, AIC_NO_STATS 가 있으면 늘 꺼진다', () => {
  const d = tmp();
  assert.equal(usageStatsOn(d, {}), false, '파일이 없으면 꺼짐');
  fs.writeFileSync(usageStatsFile(d), '{ broken');
  assert.equal(usageStatsOn(d, {}), false, '깨진 파일은 꺼짐');
  fs.writeFileSync(usageStatsFile(d), JSON.stringify({ on: 'true' }));
  assert.equal(usageStatsOn(d, {}), false, 'true 가 아닌 값은 꺼짐');
  fs.writeFileSync(usageStatsFile(d), 'null');
  assert.equal(usageStatsOn(d, {}), false);
  fs.writeFileSync(usageStatsFile(d), JSON.stringify({ on: true }));
  assert.equal(usageStatsOn(d, {}), true);
  assert.equal(usageStatsOn(d, { AIC_NO_STATS: '' }), true, '빈 값은 끄지 않는다');
  assert.equal(usageStatsOn(d, { AIC_NO_STATS: '0' }), true, '0 은 끄지 않는다');
  assert.equal(usageStatsOn(d, { AIC_NO_STATS: '1' }), false);
  assert.equal(usageStatsOn(d, { AIC_NO_STATS: 'yes' }), false);
  assert.equal(downloadClientHeader(d, { via: 'install' }, { AIC_NO_STATS: '1' }), null);
  assert.equal(downloadClientHeader(tmp(), { via: 'install' }, {}), null);
});

test('머리글 값은 aic, os, ai, via 차례이고 모양이 틀린 칸은 뺀다', () => {
  assert.equal(clientHeaderValue({ aic: '1.2.0', ai: 'claude-code', via: 'install' }, 'win32'), 'aic=1.2.0; os=win32; ai=claude-code; via=install');
  assert.equal(clientHeaderValue({}, 'linux'), 'os=linux');
  assert.equal(clientHeaderValue({ aic: '1.2.0; x=1', ai: 'Claude-Code' }, 'darwin'), 'os=darwin; ai=claude-code');
  assert.equal(aiClientName('Claude-Code'), 'claude-code');
  assert.equal(aiClientName(' codex-mcp-client '), 'codex-mcp-client');
  for (const bad of ['', 'claude code', '-claude', 'a'.repeat(41), 'ai; via=state', 'ai=x', 'ünï', 3, null, undefined]) assert.equal(aiClientName(bad), undefined, String(bad));
  assert.equal(aiClientName('a'.repeat(40)), 'a'.repeat(40));
  assert.equal(cliAiName({ CLAUDECODE: '1' }), 'claude-code');
  assert.equal(cliAiName({}), undefined);
  assert.equal(cliAiName({ CLAUDECODE: '0' }), undefined);
});

test('aic plugin install 은 via=install, update 는 via=update, sync 는 via=state 를 보낸다. ai 는 CLAUDECODE=1 일 때만', async () => {
  const site = fakeSite();
  site.add('rawdev.alpha', '1.0.0');
  const client = new RegistryClient({ url: site.url, fetch: site.fetchImpl });
  const data = dataOn();

  const env = pluginEnv(l, data, runner, { CLAUDECODE: '1' });
  await installFromRegistry(client, env, [{ id: 'rawdev.alpha' }], {}, log, yes);
  assert.deepEqual(site.downloads().map((s) => s.client), [`aic=${aic}; os=${os_}; ai=claude-code; via=install`]);

  site.add('rawdev.alpha', '1.1.0');
  await updatePlugins(client, pluginEnv(l, data, runner, {}), [], false, log, yes);
  assert.equal(site.downloads().at(-1)!.client, `aic=${aic}; os=${os_}; via=update`, 'AI 를 모르면 ai 를 뺀다');

  // 다른 데이터 폴더에서 상태를 맞춘다
  const other = dataOn();
  const entries = [{ id: 'rawdev.alpha', version: '1.1.0', sha256: readBundle(bundleOf('rawdev.alpha', '1.1.0')).sha256 }];
  const id = stateId(entries);
  site.states.set(id, entries);
  await syncToState(client, pluginEnv(l, other, runner, {}), id, false, log, yes);
  assert.equal(site.downloads().at(-1)!.client, `aic=${aic}; os=${os_}; via=state`);
  assert.equal(site.downloads().length, 3);
});

test('사용 통계가 꺼져 있거나 AIC_NO_STATS 가 있으면 머리글을 보내지 않는다', async () => {
  const site = fakeSite();
  site.add('rawdev.alpha', '1.0.0');
  const client = new RegistryClient({ url: site.url, fetch: site.fetchImpl });
  // 파일이 없는 데이터 폴더(처음 상태)
  await installFromRegistry(client, pluginEnv(l, tmp(), runner, { CLAUDECODE: '1' }), [{ id: 'rawdev.alpha' }], {}, log, yes);
  assert.equal(site.downloads()[0].client, null);
  // 켜 두었어도 AIC_NO_STATS 가 있으면 끈다
  process.env.AIC_NO_STATS = '1';
  try {
    await installFromRegistry(client, pluginEnv(l, dataOn(), runner, { CLAUDECODE: '1' }), [{ id: 'rawdev.alpha' }], {}, log, yes);
  } finally {
    delete process.env.AIC_NO_STATS;
  }
  assert.equal(site.downloads()[1].client, null);
  assert.equal(site.downloads().length, 2);
});

test('화면의 설치는 via=screen, 맞추기는 via=state 이고 ai 는 마지막 MCP 연결의 clientInfo.name 이다. 틀린 이름은 버린다', async () => {
  const site = fakeSite();
  site.add('rawdev.alpha', '1.0.0');
  site.add('rawdev.beta', '1.0.0');
  site.add('rawdev.gamma', '1.0.0');
  const data = dataOn();
  const manager = new PluginManager({ data, bundledDirs: [], runner, plugins: new Map(), registry: site.url, fetch: site.fetchImpl, aic: '1.2.0' });

  await manager.install([{ id: 'rawdev.alpha' }]);
  assert.equal(site.downloads().at(-1)!.client, `aic=1.2.0; os=${os_}; via=screen`, 'MCP 연결이 없으면 ai 를 뺀다');

  manager.sawAiClient('Claude-Code');
  await manager.install([{ id: 'rawdev.beta' }]);
  assert.equal(site.downloads().at(-1)!.client, `aic=1.2.0; os=${os_}; ai=claude-code; via=screen`);

  manager.sawAiClient('my app; via=state');
  await manager.install([{ id: 'rawdev.gamma' }]);
  assert.equal(site.downloads().at(-1)!.client, `aic=1.2.0; os=${os_}; via=screen`, '모양이 틀린 이름은 버리고 앞의 이름도 쓰지 않는다');

  const other = dataOn();
  const m2 = new PluginManager({ data: other, bundledDirs: [], runner, plugins: new Map(), registry: site.url, fetch: site.fetchImpl, aic: '1.2.0' });
  m2.sawAiClient('codex-mcp-client');
  const entries = [{ id: 'rawdev.alpha', version: '1.0.0', sha256: readBundle(bundleOf('rawdev.alpha', '1.0.0')).sha256 }];
  const id = stateId(entries);
  site.states.set(id, entries);
  await m2.sync(id);
  assert.equal(site.downloads().at(-1)!.client, `aic=1.2.0; os=${os_}; ai=codex-mcp-client; via=state`);
});

test('inspect 는 via 없이 보내고, 찾기, 플러그인, 버전, 올리기, 상태 요청에는 머리글이 없다', async () => {
  const site = fakeSite();
  site.add('rawdev.alpha', '1.0.0');
  const client = new RegistryClient({ url: site.url, fetch: site.fetchImpl, key: 'aicr_test' });
  const data = dataOn();
  await fetchForInspect(client, { id: 'rawdev.alpha' }, pluginEnv(l, data, undefined, {}));
  assert.equal(site.downloads().at(-1)!.client, `aic=${aic}; os=${os_}`);

  await client.search('alpha');
  await client.plugin('rawdev.alpha');
  await client.version('rawdev.alpha', '1.0.0');
  await client.publish('rawdev.alpha', '1.0.0', bundleOf('rawdev.alpha', '1.0.0'));
  const entries = [{ id: 'rawdev.alpha', version: '1.0.0', sha256: readBundle(bundleOf('rawdev.alpha', '1.0.0')).sha256 }];
  await client.putState(stateId(entries), entries);
  await client.getState(stateId(entries));
  const others = site.seen.filter((s) => !s.path.startsWith('/files/'));
  assert.equal(others.length, 7);
  assert.deepEqual(others.filter((s) => s.client !== null), []);
});
