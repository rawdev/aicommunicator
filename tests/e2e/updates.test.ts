// 시작할 때 새 버전 알리기(035 14절)를 켠 코어로 본다. 가짜 npm(AIC_UPDATE_REGISTRY)과 가짜 등록 사이트(advisories.test.ts 와 같은
// 모양의 사이트와 데이터 폴더)가 답한다. 데이터 폴더에는 그 사이트에서 받아 설치한 플러그인(rawdev.tree), 손으로 넣은 폴더(rawdev.hand),
// 설치 기록은 있지만 설치 패키지의 것이 올라오는 플러그인(aic.tree)이 있다. 사이트에 묻는 것은 rawdev.tree 하나다. 사람 키는 GET /api/updates
// 로 마지막 결과를 읽고, AI 키는 거절된다. 코어는 켠 뒤 뒤에서 한 번 확인하고, 다시 켜면 update-check.json 의 것을 쓰고 다시 묻지 않는다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { updateCheckFile } from '../../packages/core/src/index.ts';
import { startCore, type RunningCore, type StartOptions } from '../../packages/core/src/start.ts';

// npm test 는 새 버전 확인을 끈다(tests/test-env.mjs). 이 파일은 그것을 보는 시험이라 켜고, npm 주소를 가짜로 바꾼다
delete process.env.AIC_NO_UPDATE_CHECK;

const here = path.dirname(fileURLToPath(import.meta.url));
const packages = path.resolve(here, '../../packages');
const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-updates-e2e-'));
  temps.push(d);
  return d;
};

interface Hit {
  url: string;
  headers: http.IncomingHttpHeaders;
}

// ---- 가짜 npm ----
const npm = { latest: '0.2.0', delayMs: 0, hits: [] as Hit[] };
const npmServer = http.createServer((req, res) => {
  npm.hits.push({ url: req.url ?? '', headers: req.headers });
  const answer = () => {
    if (req.method !== 'GET' || req.url !== '/aicommunicator/latest') {
      res.writeHead(404, { 'content-type': 'application/json' });
      return void res.end('{}');
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ name: 'aicommunicator', version: npm.latest }));
  };
  if (npm.delayMs > 0) setTimeout(answer, npm.delayMs);
  else answer();
});

// ---- 가짜 등록 사이트 ----
const site = { latest: { 'rawdev.tree': '9.0.0', 'rawdev.hand': '9.0.0', 'aic.tree': '9.0.0' } as Record<string, string>, hits: [] as Hit[] };
const siteServer = http.createServer((req, res) => {
  site.hits.push({ url: req.url ?? '', headers: req.headers });
  const m = /^\/api\/plugins\/([^/?]+)$/.exec(req.url ?? '');
  const id = m ? decodeURIComponent(m[1]) : null;
  if (req.method !== 'GET' || !id || !(id in site.latest)) {
    res.writeHead(404, { 'content-type': 'application/json' });
    return void res.end(JSON.stringify({ error: { code: 'not_found', message: '없다' } }));
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ id, owner: 'rawdev', createdAt: '2026-11-01T00:00:00.000Z', latest: site.latest[id], versions: [] }));
});

await new Promise<void>((r) => npmServer.listen(0, '127.0.0.1', () => r()));
await new Promise<void>((r) => siteServer.listen(0, '127.0.0.1', () => r()));
const npmUrl = `http://127.0.0.1:${(npmServer.address() as AddressInfo).port}`;
const siteUrl = `http://127.0.0.1:${(siteServer.address() as AddressInfo).port}`;
process.env.AIC_UPDATE_REGISTRY = npmUrl;
after(() => {
  npmServer.close();
  siteServer.close();
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

// ---- 플러그인 폴더(advisories.test.ts 와 같은 방법) ----
const treeManifest = JSON.parse(fs.readFileSync(path.join(packages, 'plugin-tree', 'manifest.json'), 'utf8'));
/** plugin-tree 의 빌드를 다른 id 로 복사한다. 설명서와 예제 파일은 복사하지 않으므로 뺀다. */
function copyTree(to: string, id: string): string {
  fs.mkdirSync(path.join(to, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(to, 'ui'), { recursive: true });
  fs.copyFileSync(path.join(packages, 'plugin-tree', treeManifest.logic), path.join(to, treeManifest.logic));
  for (const f of ['index.html', 'icon.svg']) fs.copyFileSync(path.join(packages, 'plugin-tree', 'ui', f), path.join(to, 'ui', f));
  fs.writeFileSync(path.join(to, 'manifest.json'), JSON.stringify({ ...treeManifest, id, title: `${id} 화면`, manual: undefined, samples: undefined }));
  return fs.readFileSync(path.join(to, treeManifest.logic), 'utf8');
}

/** 함께 든 폴더(aic.tree)와 데이터 폴더(사이트에서 받은 rawdev.tree, 손으로 넣은 rawdev.hand). */
function prepare() {
  const bundled = tmp();
  copyTree(path.join(bundled, 'plugin-tree'), 'aic.tree');
  const data = tmp();
  const plugins = path.join(data, 'plugins');
  const logic = copyTree(path.join(plugins, 'plugin-rawdev.tree'), 'rawdev.tree');
  copyTree(path.join(plugins, 'plugin-rawdev.hand'), 'rawdev.hand');
  const digest = createHash('sha256').update(logic).digest('hex');
  const rec = (id: string, extra: object) => ({ id, version: treeManifest.version, sha256: 'c'.repeat(64), digest, direct: true, installedAt: '2026-11-30T00:00:00.000Z', ...extra });
  fs.writeFileSync(
    path.join(plugins, 'installed.json'),
    JSON.stringify({
      plugins: {
        'rawdev.tree': rec('rawdev.tree', { source: `${siteUrl}/files/x.tgz`, registry: siteUrl }),
        // 설치 기록이 남아 있어도 설치 패키지의 aic.tree 가 올라오므로 견주지 않는다
        'aic.tree': rec('aic.tree', { source: `${siteUrl}/files/y.tgz`, registry: siteUrl }),
      },
    }),
  );
  fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify({ url: siteUrl, logins: { [siteUrl]: { key: 'site-secret-key', account: 'me', savedAt: '2026-11-30T00:00:00.000Z' } } }));
  return { data, pluginDirs: [bundled, plugins] };
}

async function boot(p: { data: string; pluginDirs: string[] }, extra: Partial<StartOptions> = {}) {
  return startCore({ port: 0, data: p.data, language: 'ko', pluginDirs: p.pluginDirs, log: () => undefined, error: () => undefined, ...extra });
}

async function get(core: RunningCore, key: string) {
  const res = await fetch(`${core.url}/api/updates`, { headers: { authorization: `Bearer ${key}` } });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const pluginHits = () => site.hits.filter((h) => h.url.startsWith('/api/plugins/'));

test('켠 코어가 뒤에서 한 번 확인하고 사람의 화면에만 마지막 결과를 준다. 다시 켜면 다시 묻지 않는다', { timeout: 60_000 }, async () => {
  const p = prepare();
  npm.hits.length = 0;
  site.hits.length = 0;
  // npm 이 늦게 답해도 켜기는 기다리지 않는다. 화면의 읽기는 도는 확인이 끝날 때까지 기다린다
  npm.delayMs = 400;
  const t0 = Date.now();
  const core = await boot(p, { currentVersion: '0.1.0' });
  try {
    const human = await get(core, core.keys.human);
    assert.ok(Date.now() - t0 >= 400, '도는 확인을 기다린 뒤 답한다');
    assert.equal(human.status, 200);
    assert.equal(human.body.ok, true);
    assert.equal(human.body.off, false);
    assert.deepEqual(human.body.package, { current: '0.1.0', latest: '0.2.0' });
    assert.deepEqual(human.body.plugins, [{ id: 'rawdev.tree', current: treeManifest.version, latest: '9.0.0', title: 'rawdev.tree 화면' }]);
    assert.equal(human.body.errors, undefined, '읽지 못한 까닭은 화면에 싣지 않는다');
    // AI 에게는 보이지 않는다
    const ai = await get(core, core.keys.ai);
    assert.equal(ai.status, 403);
    assert.match(ai.body.error, /person/);

    // npm 에는 패키지 이름만, 사이트에는 aic plugin list 처럼 플러그인 id 만 키 없이 보낸다. 함께 든 것과 손으로 넣은 것은 묻지 않는다
    assert.deepEqual(npm.hits.map((h) => h.url), ['/aicommunicator/latest']);
    assert.deepEqual(pluginHits().map((h) => h.url), ['/api/plugins/rawdev.tree']);
    for (const h of [...npm.hits, ...pluginHits()]) {
      assert.equal(h.headers.authorization, undefined);
      assert.equal(h.headers.cookie, undefined);
    }
    const saved = JSON.parse(fs.readFileSync(updateCheckFile(p.data), 'utf8'));
    assert.equal(saved.npm.latest, '0.2.0');
    assert.deepEqual(saved.site.latest, { 'rawdev.tree': '9.0.0' });
  } finally {
    await core.close();
    npm.delayMs = 0;
  }

  // 다시 켜면 하루 안이므로 묻지 않고 파일의 것을 준다
  const again = await boot(p, { currentVersion: '0.1.0' });
  try {
    const r = await get(again, again.keys.human);
    assert.equal(r.body.package.latest, '0.2.0');
    assert.equal(r.body.plugins.length, 1);
    assert.equal(npm.hits.length, 1);
    assert.equal(pluginHits().length, 1);
  } finally {
    await again.close();
  }

  // 사람이 새 버전을 설치하고 다시 켜면 알림이 사라진다(파일은 그대로)
  const updated = await boot(p, { currentVersion: '0.2.0' });
  try {
    const r = await get(updated, updated.keys.human);
    assert.equal(r.body.package, null);
    assert.equal(npm.hits.length, 1);
  } finally {
    await updated.close();
  }
});

test('끄면(--no-update-check 의 updateCheck: false, AIC_NO_UPDATE_CHECK=1) 묻지 않고 꺼졌다고 답한다. 소스로 켠 코어는 npm 에 묻지 않는다', { timeout: 60_000 }, async () => {
  npm.hits.length = 0;
  site.hits.length = 0;
  const p = prepare();
  const off = await boot(p, { currentVersion: '0.1.0', updateCheck: false });
  try {
    const r = await get(off, off.keys.human);
    assert.equal(r.body.off, true);
    assert.equal(r.body.package, null);
  } finally {
    await off.close();
  }
  process.env.AIC_NO_UPDATE_CHECK = '1';
  try {
    const envOff = await boot(p, { currentVersion: '0.1.0' });
    try {
      assert.equal((await get(envOff, envOff.keys.human)).body.off, true);
    } finally {
      await envOff.close();
    }
  } finally {
    delete process.env.AIC_NO_UPDATE_CHECK;
  }
  assert.equal(npm.hits.length, 0);
  assert.equal(pluginHits().length, 0);
  assert.ok(!fs.existsSync(updateCheckFile(p.data)));

  // 버전을 모르는 코어(main.ts 로 켠 것)는 사이트에서 받은 플러그인만 견준다
  const source = await boot(p);
  try {
    const r = await get(source, source.keys.human);
    assert.equal(r.body.package, null);
    assert.deepEqual(r.body.plugins.map((x: { id: string }) => x.id), ['rawdev.tree']);
    assert.equal(npm.hits.length, 0);
    assert.equal(pluginHits().length, 1);
  } finally {
    await source.close();
  }
});
