// 플러그인이 쓰는 가장 낮은 AIC 버전(manifest 의 requires.aic, rawdev 2026-12-15) 시험. 이 AIC 의 버전은 packages/cli/package.json 에서 오고,
// 설치할 버전 고르기, 묶음 파일 설치, 켤 때 올리기, 등록 사이트 찾기의 목록이 같은 규칙으로 막거나 알린다. 등록 사이트 대신 가짜 fetch 가 답한다.
// 버전은 이 AIC 의 버전에서 만든다(AIC_VERSION 과 그 다음 큰 버전). 그래서 AIC 의 버전을 올려도 시험은 그대로 돈다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isVersion, packBundle, PROTOCOL_VERSION, type Manifest } from '../../manifest/src/index.ts';
import { AIC_UPDATE_HINT, AIC_VERSION, aicNeeded, aicNeedText } from './aic-version.ts';
import { RegistryClient, type VersionInfo } from './registry/client.ts';
import { installBundleFile, planInstall } from './registry/install.ts';
import { PluginManager } from './registry/manager.ts';
import { pluginRequires, PluginRunner } from './runner/runner.ts';
import { loadPluginDirs } from './start.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const packages = path.resolve(here, '../..');
const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-min-aic-'));
  temps.push(d);
  return d;
};
after(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

/** 이 AIC 보다 높은 버전(다음 큰 버전). */
const ABOVE = `${Number(AIC_VERSION.split('.')[0]) + 1}.0.0`;
const SITE = 'https://registry.test';

test('이 AIC 의 버전은 packages/cli/package.json 의 version 한 곳에서 온다', () => {
  const cli = JSON.parse(fs.readFileSync(path.join(packages, 'cli', 'package.json'), 'utf8')) as { version: string };
  assert.equal(AIC_VERSION, cli.version);
  assert.ok(isVersion(AIC_VERSION), AIC_VERSION);
});

test('aicNeeded: 적지 않았거나 맞으면 null, 높으면 그 버전이다. 이 AIC 의 버전을 읽지 못하면 requires.aic 를 적은 플러그인은 모두 맞지 않는다', () => {
  assert.equal(aicNeeded(undefined), null);
  assert.equal(aicNeeded({}), null);
  assert.equal(aicNeeded({ aic: AIC_VERSION }), null);
  assert.equal(aicNeeded({ aic: '0.0.1' }), null, '낮은 버전을 적은 플러그인은 더 새로운 AIC 에서 돈다');
  assert.equal(aicNeeded({ aic: ABOVE }), ABOVE);
  assert.equal(aicNeeded({ aic: '1.20.0' }, '1.19.0'), '1.20.0');
  assert.equal(aicNeeded({ aic: '1.20.0' }, '1.20.0'), null);
  // 이 AIC 의 버전이 semver 가 아니면 모두 받지 않는다. requires.aic 를 적지 않은 플러그인은 그대로다
  assert.equal(aicNeeded({ aic: '0.0.1' }, ''), '0.0.1');
  assert.equal(aicNeeded({ aic: '0.0.1' }, 'unknown'), '0.0.1');
  assert.equal(aicNeeded({}, 'unknown'), null);
  // 사이트가 준 글이 아닌 값은 견주지 않는다(받을 때 묶음 검사가 거절한다)
  assert.equal(aicNeeded({ aic: 1.2 }), null);
  assert.equal(aicNeedText('1.20.0', '1.19.0'), 'needs AIC 1.20.0 or later, and this AIC is 1.19.0');
});

test('pluginRequires 는 requires.aic 를 적었을 때만 싣는다(list_plugins 와 플러그인 창)', () => {
  const m = (requires?: unknown) => ({ id: 'test.x', version: '1.0.0', dataVersion: 1, logic: 'dist/logic.js', ...(requires ? { requires } : {}) }) as Manifest;
  assert.deepEqual(pluginRequires(m()), { os: 'any', external: [] });
  assert.deepEqual(pluginRequires(m({ os: 'any', external: [] })), { os: 'any', external: [] });
  assert.deepEqual(pluginRequires(m({ aic: '1.20.0' })), { os: 'any', external: [], aic: '1.20.0' });
});

/** 사이트에 올라간 한 버전. */
function versionInfo(id: string, version: string, over: Partial<Manifest> = {}, extra: Partial<VersionInfo> = {}): VersionInfo {
  const manifest: Manifest = { id, version, dataVersion: 1, logic: 'dist/logic.js', protocol: PROTOCOL_VERSION, ...over };
  return { id, version, manifest, file: `/files/${id}-${version}.tgz`, sha256: 'a'.repeat(64), size: 1, publishedAt: '2026-12-15T00:00:00.000Z', readme: null, deprecated: null, removed: null, ...extra };
}

/** 버전 정보와 찾기에만 답하는 가짜 등록 사이트의 fetch. */
function fakeFetch(catalog: Record<string, VersionInfo[]>, found: unknown[] = []): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/api/plugins') return json({ page: 1, pageSize: 30, total: found.length, plugins: found });
    const id = decodeURIComponent(url.pathname.split('/')[3] ?? '');
    const versions = catalog[id];
    if (!versions) return json({ error: { code: 'not_found', message: 'not found' } }, 404);
    return json({ id, owner: id.split('.')[0], createdAt: '', latest: null, versions });
  }) as typeof fetch;
}

const fakeSite = (catalog: Record<string, VersionInfo[]>): RegistryClient => new RegistryClient({ url: SITE, fetch: fakeFetch(catalog) });

test('설치할 버전 고르기: requires.aic 를 이 AIC 가 채우는 가장 높은 버전을 고르고, 맞는 것이 없으면 필요한 AIC 버전과 업데이트하는 방법을 알린다', async () => {
  const client = fakeSite({
    'test.alpha': [versionInfo('test.alpha', '2.0.0', { requires: { os: 'any', external: [], aic: ABOVE } }), versionInfo('test.alpha', '1.1.0', { requires: { os: 'any', external: [], aic: AIC_VERSION } }), versionInfo('test.alpha', '1.0.0')],
    'test.beta': [versionInfo('test.beta', '2.0.0', { requires: { os: 'any', external: [], aic: ABOVE } }), versionInfo('test.beta', '1.0.0', { requires: { os: 'any', external: [], aic: ABOVE } })],
    'test.gamma': [versionInfo('test.gamma', '1.0.0', { dependencies: { 'test.beta': '^1.0.0' } })],
  });
  const env = { data: tmp(), bundled: [] };

  // 2.0.0 은 이 AIC 보다 높은 AIC 가 필요해 건너뛰고, 이 AIC 의 버전을 적은 1.1.0 을 고른다
  const plan = await planInstall(client, env, [{ id: 'test.alpha' }]);
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.items.map((i) => `${i.id} ${i.to.version}`), ['test.alpha 1.1.0']);

  // 버전을 골라 주면 설치하지 않고 필요한 AIC 버전을 알린다
  const exact = await planInstall(client, env, [{ id: 'test.alpha', version: '2.0.0' }]);
  assert.deepEqual(exact.items, []);
  assert.deepEqual(exact.problems, [`test.alpha 2.0.0 needs AIC ${ABOVE} or later, and this AIC is ${AIC_VERSION}. ${AIC_UPDATE_HINT}`]);
  assert.match(AIC_UPDATE_HINT, /npm i -g aicommunicator/);

  // 모든 버전이 이 AIC 보다 높은 AIC 가 필요하면 "맞는 버전이 없다" 에 가장 높은 버전과 필요한 AIC 버전을 붙인다
  const none = await planInstall(client, env, [{ id: 'test.beta' }]);
  assert.deepEqual(none.items, []);
  assert.deepEqual(none.problems, [`No version of test.beta matches this core (contract version ${PROTOCOL_VERSION}, AIC ${AIC_VERSION}). test.beta 2.0.0 needs AIC ${ABOVE} or later, and this AIC is ${AIC_VERSION}. ${AIC_UPDATE_HINT}`]);

  // 의존으로 들어올 때도 같다. 범위에 드는 버전 가운데 가장 높은 것을 알린다
  const dep = await planInstall(client, env, [{ id: 'test.gamma' }]);
  assert.deepEqual(dep.problems, [
    `No version of test.beta matches all of ^1.0.0 required by test.gamma 1.0.0 and this core (contract version ${PROTOCOL_VERSION}, AIC ${AIC_VERSION}). test.beta 1.0.0 needs AIC ${ABOVE} or later, and this AIC is ${AIC_VERSION}. ${AIC_UPDATE_HINT}`,
  ]);
});

test('바꾸기(update): 이 AIC 로 쓸 수 있는 가장 높은 버전이 이미 있으면 더 높은 버전과 필요한 AIC 버전을 알린다', async () => {
  const client = fakeSite({
    'test.alpha': [versionInfo('test.alpha', '2.0.0', { requires: { os: 'any', external: [], aic: ABOVE } }), versionInfo('test.alpha', '1.1.0')],
  });
  const data = tmp();
  const dir = path.join(data, 'plugins', 'plugin-test.alpha');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(versionInfo('test.alpha', '1.1.0').manifest));
  const plan = await planInstall(client, { data, bundled: [] }, [{ id: 'test.alpha' }], { update: true });
  assert.deepEqual(plan.items, []);
  assert.deepEqual(plan.notes, [`test.alpha 1.1.0 is already the latest this AIC can use. test.alpha 2.0.0 needs AIC ${ABOVE} or later, and this AIC is ${AIC_VERSION}. ${AIC_UPDATE_HINT}`]);
  // 더 높은 버전이 없으면 지금처럼 알린다
  const same = fakeSite({ 'test.alpha': [versionInfo('test.alpha', '1.1.0')] });
  assert.deepEqual((await planInstall(same, { data, bundled: [] }, [{ id: 'test.alpha' }], { update: true })).notes, ['test.alpha 1.1.0 is already the latest']);
});

test('묶음 파일과 폴더의 설치: requires.aic 가 이 AIC 보다 높으면 설치하지 않고 plugins/ 에 아무것도 남기지 않는다', () => {
  const pack = (aic: string) =>
    packBundle(
      new Map([
        ['manifest.json', Buffer.from(JSON.stringify({ id: 'test.local', version: '1.0.0', dataVersion: 1, logic: 'dist/logic.js', requires: { aic } }))],
        ['dist/logic.js', Buffer.from('globalThis.__aicPlugin = {};\n')],
      ]),
    );
  const data = tmp();
  assert.throws(() => installBundleFile({ data, bundled: [] }, pack(ABOVE), 'test.local-1.0.0.tgz'), (e: Error) => {
    assert.equal(e.message, `test.local 1.0.0 needs AIC ${ABOVE} or later, and this AIC is ${AIC_VERSION}. ${AIC_UPDATE_HINT}`);
    return true;
  });
  assert.equal(fs.existsSync(path.join(data, 'plugins')), false);
  // 이 AIC 의 버전을 적은 것은 지나가 설치된다(논리를 올리는 실행기는 주지 않았다)
  const { record } = installBundleFile({ data, bundled: [] }, pack(AIC_VERSION), 'test.local-1.0.0.tgz');
  assert.equal(record.version, '1.0.0');
  assert.ok(fs.existsSync(path.join(data, 'plugins', 'plugin-test.local', 'manifest.json')));
});

test('켤 때: requires.aic 가 이 AIC 보다 높은 플러그인은 건너뛰고 한 줄로 알리며, 함께 든 낮은 버전을 올린다', async () => {
  const runner = await PluginRunner.create();
  const story = JSON.parse(fs.readFileSync(path.join(packages, 'plugin-story', 'manifest.json'), 'utf8')) as Manifest;
  /** plugin-story 의 manifest 와 논리를 dir 에 복사하고 manifest 를 고친다. */
  const copy = (dir: string, change: Record<string, unknown>) => {
    const to = path.join(dir, 'plugin-story');
    fs.mkdirSync(path.join(to, 'dist'), { recursive: true });
    fs.copyFileSync(path.join(packages, 'plugin-story', story.logic), path.join(to, story.logic));
    fs.writeFileSync(path.join(to, 'manifest.json'), JSON.stringify({ ...story, ...change }));
    return to;
  };
  const bundled = tmp();
  copy(bundled, {});
  const installed = tmp();
  const tooNew = copy(installed, { version: '9.0.0', requires: { os: 'any', external: [], aic: ABOVE } });
  const r = loadPluginDirs(runner, [bundled, installed], installed);
  assert.equal(r.plugins.get('aic.story')!.manifest.version, story.version);
  assert.equal(r.plugins.get('aic.story')!.origin, 'bundled');
  assert.ok(r.skipped.includes(`Skipped plugin aic.story 9.0.0(${tooNew}): it needs AIC ${ABOVE} or later, and this AIC is ${AIC_VERSION}. ${AIC_UPDATE_HINT}`), r.skipped.join('\n'));

  // 이 AIC 의 버전을 적은 높은 버전은 올린다
  const fits = tmp();
  copy(fits, { version: '9.0.0', requires: { os: 'any', external: [], aic: AIC_VERSION } });
  const r2 = loadPluginDirs(runner, [bundled, fits], fits);
  assert.equal(r2.plugins.get('aic.story')!.manifest.version, '9.0.0');
  assert.deepEqual(pluginRequires(r2.plugins.get('aic.story')!.manifest).aic, AIC_VERSION);
});

test('등록 사이트 찾기: requires.aic 가 이 AIC 보다 높으면 compatible 이 false 이고 needsAic 가 필요한 버전이다. requires 에도 싣는다', async () => {
  const summary = (id: string, requires: unknown, protocol = PROTOCOL_VERSION) => ({ id, owner: 'test', title: id, version: '1.0.0', examples: [], requires, protocol, publishedAt: '', deprecated: null });
  const found = [
    summary('test.new', { os: 'any', external: [], aic: ABOVE }),
    summary('test.fits', { aic: AIC_VERSION }),
    summary('test.plain', { os: 'any', external: [] }),
    summary('test.contract', {}, '0.99'),
  ];
  const manager = new PluginManager({ data: tmp(), bundledDirs: [], runner: await PluginRunner.create(), plugins: new Map(), registry: SITE, fetch: fakeFetch({}, found) });
  const { plugins } = await manager.search('test');
  const by = new Map(plugins.map((p) => [p.package, p]));
  assert.equal(by.get('test.new')!.compatible, false);
  assert.equal(by.get('test.new')!.needsAic, ABOVE);
  assert.deepEqual(by.get('test.new')!.requires, { os: 'any', external: [], aic: ABOVE });
  assert.equal(by.get('test.fits')!.compatible, true);
  assert.equal('needsAic' in by.get('test.fits')!, false);
  assert.deepEqual(by.get('test.fits')!.requires, { os: 'any', external: [], aic: AIC_VERSION });
  assert.equal(by.get('test.plain')!.compatible, true);
  assert.deepEqual(by.get('test.plain')!.requires, { os: 'any', external: [] });
  // 계약 버전이 맞지 않는 것은 지금처럼 compatible 만 false 이고 needsAic 는 없다
  assert.equal(by.get('test.contract')!.compatible, false);
  assert.equal('needsAic' in by.get('test.contract')!, false);
});
