// 사용 보고(rawdev 2026-12-03, registry.md 6절)를 켠 코어로 본다. 가짜 등록 사이트가 POST /api/usage 의 보고와 플러그인 묶음 받기를 받아 적는다.
// 함께 든 폴더에는 aic.tree 와 다른 앞부분의 other.tree 가 있고, 데이터 폴더에는 그 사이트에서 받아 설치한 것(rawdev.tree), 손으로 넣은 것
// (rawdev.hand), 다른 사이트에서 받은 것(rawdev.away)이 있다. 사람 키의 GET, POST /api/usage-stats 로 켜고 끄며 AI 키는 403 이다. 처음에는
// 꺼져 있고, 켠 동안에만 사람의 화면이 올린 플러그인 화면(GET .../screen)을 적으며, 날짜가 끝난 날만 보낸다. 때는 진짜 시계라 UTC 자정에
// 걸쳐 돌면 날짜가 어긋날 수 있다. 날짜를 정해 두는 시험은 packages/core/src/registry/usage-stats.test.ts 에 있다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { packBundle, readBundle } from '../../packages/manifest/src/index.ts';
import { computerId } from '../../packages/core/src/files/folder.ts';
import { usageStatsFile, utcDay, type VersionInfo } from '../../packages/core/src/index.ts';
import { startCore, type RunningCore } from '../../packages/core/src/start.ts';

// 사람이 껐을 수 있으므로 이 시험에서는 지운다. 끄는 시험은 따로 둔다
delete process.env.AIC_NO_STATS;

const here = path.dirname(fileURLToPath(import.meta.url));
const packages = path.resolve(here, '../../packages');
const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-usage-e2e-'));
  temps.push(d);
  return d;
};
const AIC = '1.2.0';
const OS = process.platform;
const DAY = 24 * 60 * 60 * 1000;
const day = (n: number) => utcDay(Date.now() - n * DAY);

// ---- 가짜 등록 사이트 ----
const tree = JSON.parse(fs.readFileSync(path.join(packages, 'plugin-tree', 'manifest.json'), 'utf8'));
function bundleOf(id: string, ver: string): Buffer {
  return packBundle({
    'manifest.json': JSON.stringify({ ...tree, id, version: ver, manual: undefined, samples: undefined, icon: undefined, protocol: '0.1' }),
    [tree.logic]: fs.readFileSync(path.join(packages, 'plugin-tree', tree.logic)),
    'ui/index.html': fs.readFileSync(path.join(packages, 'plugin-tree', 'ui', 'index.html')),
    LICENSE: fs.readFileSync(path.join(packages, 'plugin-tree', 'LICENSE')),
  });
}
const site = {
  usageAnswer: 200,
  usage: [] as Array<{ body: Record<string, unknown>; headers: http.IncomingHttpHeaders }>,
  downloads: [] as Array<{ path: string; client: string | null }>,
  versions: new Map<string, VersionInfo>(),
  files: new Map<string, Buffer>(),
};
function publish(id: string, ver: string) {
  const buffer = bundleOf(id, ver);
  const b = readBundle(buffer);
  const file = `/files/${id}-${ver}.tgz`;
  site.files.set(file, buffer);
  site.versions.set(id, { id, version: ver, manifest: b.manifest, file, sha256: b.sha256, size: b.size, publishedAt: '2026-12-03T00:00:00.000Z', readme: null, deprecated: null, removed: null });
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.method === 'GET' && url.pathname === '/api/advisories') return send(200, { serial: 0, advisories: [] });
  if (req.method === 'POST' && url.pathname === '/api/usage') {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      site.usage.push({ body: JSON.parse(Buffer.concat(chunks).toString('utf8')), headers: req.headers });
      send(site.usageAnswer, site.usageAnswer === 200 ? { ok: true, counted: 0 } : { error: { code: 'internal', message: '점검 중' } });
    });
    return;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/files/')) {
    site.downloads.push({ path: url.pathname, client: (req.headers['x-aic-client'] as string | undefined) ?? null });
    const f = site.files.get(url.pathname);
    if (!f) return send(404, { error: { code: 'not_found', message: 'no' } });
    res.writeHead(200, { 'content-type': 'application/gzip' });
    return void res.end(f);
  }
  const m = /^\/api\/plugins\/([^/]+)(?:\/([^/]+))?$/.exec(url.pathname);
  const v = m ? site.versions.get(decodeURIComponent(m[1])) : undefined;
  if (req.method === 'GET' && m && v) return send(200, m[2] ? v : { id: v.id, owner: v.id.split('.')[0], createdAt: '', latest: v.version, versions: [v] });
  send(404, { error: { code: 'not_found', message: `${req.method} ${url.pathname}` } });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const siteUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  server.close();
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

// ---- 플러그인 폴더(plugin-maker.test.ts 와 같은 모양) ----
function copyTree(to: string, id: string): string {
  fs.mkdirSync(path.join(to, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(to, 'ui'), { recursive: true });
  fs.copyFileSync(path.join(packages, 'plugin-tree', tree.logic), path.join(to, tree.logic));
  for (const f of ['index.html', 'icon.svg']) fs.copyFileSync(path.join(packages, 'plugin-tree', 'ui', f), path.join(to, 'ui', f));
  fs.writeFileSync(path.join(to, 'manifest.json'), JSON.stringify({ ...tree, id, manual: undefined, samples: undefined }));
  return fs.readFileSync(path.join(to, tree.logic), 'utf8');
}

function prepare() {
  const bundled = tmp();
  copyTree(path.join(bundled, 'plugin-tree'), 'aic.tree');
  copyTree(path.join(bundled, 'plugin-other.tree'), 'other.tree');
  const data = tmp();
  const plugins = path.join(data, 'plugins');
  const logic = copyTree(path.join(plugins, 'plugin-rawdev.tree'), 'rawdev.tree');
  copyTree(path.join(plugins, 'plugin-rawdev.hand'), 'rawdev.hand');
  copyTree(path.join(plugins, 'plugin-rawdev.away'), 'rawdev.away');
  const digest = createHash('sha256').update(logic).digest('hex');
  const rec = (id: string, registry: string) => ({ id, version: tree.version, sha256: 'c'.repeat(64), digest, direct: true, installedAt: '2026-12-01T00:00:00.000Z', source: `${registry}/files/${id}.tgz`, registry });
  fs.writeFileSync(path.join(plugins, 'installed.json'), JSON.stringify({ plugins: { 'rawdev.away': rec('rawdev.away', 'https://registry.away.test'), 'rawdev.tree': rec('rawdev.tree', siteUrl) } }));
  fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify({ url: siteUrl, logins: {} }));
  return { data, pluginDirs: [bundled, plugins] };
}

async function boot(p: { data: string; pluginDirs: string[] }) {
  const lines: string[] = [];
  return startCore({ port: 0, data: p.data, language: 'ko', pluginDirs: p.pluginDirs, registry: siteUrl, currentVersion: AIC, log: (l) => lines.push(l), error: (l) => lines.push(l) });
}

function clients(core: RunningCore) {
  const call = async (key: string, p: string, body?: unknown) => {
    const res = await fetch(`${core.url}${p}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  return {
    human: (p: string, body?: unknown) => call(core.keys.human, p, body),
    ai: (p: string, body?: unknown) => call(core.keys.ai, p, body),
    /** AI 앱처럼 MCP 로 연결해 도구 하나를 부른다. */
    async mcp(name: string) {
      const c = new Client({ name, version: '1.0' });
      await c.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}` } } }));
      await c.callTool({ name: 'list_plugins', arguments: {} });
      return c;
    },
  };
}

/** 사람이 그 플러그인으로 작업을 만든다. */
async function makeWork(c: ReturnType<typeof clients>, plugin: string) {
  const made = await c.human('/api/documents', { title: `${plugin} 작업`, plugin });
  assert.ok(made.body.documentId, JSON.stringify(made.body));
  return made.body as { documentId: string; instance: string };
}

const readFile = (data: string) => (fs.existsSync(usageStatsFile(data)) ? JSON.parse(fs.readFileSync(usageStatsFile(data), 'utf8')) : null);

test('처음에는 꺼져 있다. 읽기와 켜고 끄기는 사람 키만 받고 AI 키는 403 이다. 꺼진 동안에는 화면을 열어도 적지 않고 보내지 않는다', { timeout: 60_000 }, async () => {
  const p = prepare();
  site.usage = [];
  const core = await boot(p);
  const c = clients(core);
  try {
    const view = await c.human('/api/usage-stats');
    assert.equal(view.status, 200);
    assert.deepEqual(view.body, {
      ok: true,
      on: false,
      forcedOff: false,
      file: path.join(p.data, 'usage-stats.json'),
      url: `${siteUrl}/api/usage`,
      onAt: null,
      lastSent: null,
      next: { day: day(0), aic: AIC, os: OS, ai: [], plugins: [] },
      sendAfter: null,
      ask: true,
    });
    for (const r of [await c.ai('/api/usage-stats'), await c.ai('/api/usage-stats', { on: true })]) {
      assert.equal(r.status, 403);
      assert.equal(JSON.stringify(r.body).includes('usage-stats.json'), false, 'AI 키에는 파일의 경로를 주지 않는다');
    }
    assert.equal(readFile(p.data), null, 'AI 키로는 켜지지 않고 파일도 생기지 않는다');
    const bad = await c.human('/api/usage-stats', { on: 'yes' });
    assert.equal(bad.body.ok, false);
    assert.equal(bad.body.error, 'INVALID_INPUT');

    // 꺼진 동안 화면을 열고 AI 가 연결해도 적지 않는다
    const work = await makeWork(c, 'aic.tree');
    assert.ok((await c.human(`/api/documents/${work.documentId}/screen`)).body.ui);
    const mcp = await c.mcp('Test-AI');
    await mcp.close();
    assert.equal(readFile(p.data), null);
    await core.usage.check();
    assert.deepEqual(site.usage, [], '꺼져 있으면 보내지 않는다');
  } finally {
    await core.close();
  }
});

test('처음 화면의 사용 통계 안내: 코어를 켠 뒤 처음 화면에 보이고, 닫으면 그 코어가 켜진 동안 다시 보이지 않으며, 다시 켜면 다시 보인다. [다시 보지 않기] 와 켜기 뒤에는 보이지 않는다', { timeout: 60_000 }, async () => {
  const p = prepare();
  const ask = async (c: ReturnType<typeof clients>) => (await c.human('/api/usage-stats')).body.ask;
  let core = await boot(p);
  let c = clients(core);
  try {
    assert.equal(await ask(c), true, '코어를 켠 뒤 처음 화면에 보인다');
    assert.equal(await ask(c), true, '닫기 전에는 화면을 다시 열어도 보인다');
    // AI 키로는 닫지도 켜지도 못한다
    assert.equal((await c.ai('/api/usage-stats', { prompt: 'never' })).status, 403);
    assert.equal((await c.human('/api/usage-stats', { prompt: 'yes' })).body.error, 'INVALID_INPUT');
    assert.equal((await c.human('/api/usage-stats', { prompt: 'later', on: true })).body.error, 'INVALID_INPUT', '닫으며 켜지 못한다');
    // [나중에]. 켜지 않고 파일에도 적지 않는다
    const later = await c.human('/api/usage-stats', { prompt: 'later' });
    assert.equal(later.body.ok, true);
    assert.equal(later.body.ask, false);
    assert.equal(later.body.on, false);
    assert.equal(readFile(p.data), null);
    assert.equal(await ask(c), false, '같은 코어에서는 다시 보이지 않는다');
    await core.close();

    core = await boot(p);
    c = clients(core);
    assert.equal(await ask(c), true, '다시 켜면 다시 보인다');
    // [다시 보지 않기]. 켜지 않고 파일에 적는다. 위쪽 줄의 버튼으로는 켤 수 있다
    const never = await c.human('/api/usage-stats', { prompt: 'never' });
    assert.equal(never.body.ask, false);
    assert.equal(never.body.on, false);
    assert.deepEqual(readFile(p.data), { on: false, dontAsk: true, pending: [] });
    await core.close();

    core = await boot(p);
    c = clients(core);
    assert.equal(await ask(c), false, '[다시 보지 않기] 뒤에는 다시 켜도 보이지 않는다');
    assert.equal((await c.human('/api/usage-stats', { on: true })).body.on, true, '위쪽 줄의 버튼은 그대로 쓴다');
    await core.close();

    // 켜 둔 데이터 폴더에서는 보이지 않는다
    const q = prepare();
    fs.writeFileSync(usageStatsFile(q.data), JSON.stringify({ on: true, pending: [] }));
    core = await boot(q);
    c = clients(core);
    assert.equal(await ask(c), false, '켜져 있으면 보이지 않는다');
  } finally {
    await core.close();
  }
});

test('켠 동안에만 사람의 화면이 올린 플러그인 화면을 적는다. 사이트에서 받은 것과 함께 든 aic. 만이고, 보고에는 정해진 칸만 있다', { timeout: 60_000 }, async () => {
  const p = prepare();
  site.usage = [];
  const core = await boot(p);
  const c = clients(core);
  try {
    const works = Object.fromEntries(await Promise.all(['aic.tree', 'other.tree', 'rawdev.tree', 'rawdev.hand', 'rawdev.away'].map(async (id) => [id, await makeWork(c, id)] as const)));
    const open = (id: string, key: 'human' | 'ai' = 'human', instance?: string) => c[key](`/api/documents/${works[id].documentId}/screen${instance ? `?instance=${instance}` : ''}`);
    // 켜기 전에 연 것은 적지 않는다
    await open('aic.tree');

    const on = await c.human('/api/usage-stats', { on: true });
    assert.equal(on.body.ok, true);
    assert.equal(on.body.on, true);
    assert.ok(on.body.onAt);
    assert.deepEqual(on.body.next, { day: day(0), aic: AIC, os: OS, ai: [], plugins: [] }, '켤 때 본 다음 보고는 아직 비어 있다');

    await open('aic.tree');
    await open('aic.tree');
    await open('rawdev.tree');
    // [보기] 로 연 화면도 적는다
    assert.ok((await open('rawdev.tree', 'human', works['rawdev.tree'].instance)).body.ui);
    for (const id of ['other.tree', 'rawdev.hand', 'rawdev.away']) assert.ok((await open(id)).body.ui, `${id} 화면은 올라오지만 적지 않는다`);
    // AI 키로 읽은 화면은 사람이 연 것이 아니다
    await open('aic.tree', 'ai');
    // AI 앱이 연결한다. 이름은 작은 글자로 적는다
    const mcp = await c.mcp('Test-AI');

    const expected = {
      day: day(0),
      aic: AIC,
      os: OS,
      ai: ['test-ai'],
      plugins: [
        { id: 'aic.tree', version: tree.version, opens: 2 },
        { id: 'rawdev.tree', version: tree.version, opens: 2 },
      ],
    };
    const view = (await c.human('/api/usage-stats')).body;
    assert.deepEqual(view.next, expected);
    assert.deepEqual(readFile(p.data).pending, [{ day: day(0), registry: siteUrl, ai: ['test-ai'], plugins: expected.plugins }], '파일에 모아 둔다');

    // 보고의 칸은 day, aic, os, ai, plugins 뿐이고 플러그인마다 id, version, opens 뿐이다
    assert.deepEqual(Object.keys(view.next), ['day', 'aic', 'os', 'ai', 'plugins']);
    for (const row of view.next.plugins) assert.deepEqual(Object.keys(row), ['id', 'version', 'opens']);
    const text = JSON.stringify(view.next);
    const forbidden = [
      p.data,
      JSON.stringify(p.data).slice(1, -1),
      os.hostname(),
      computerId(p.data),
      core.keys.human,
      core.keys.ai,
      ...Object.values(works).flatMap((w) => [w.documentId, w.instance]),
      '작업',
      'other.tree',
      'rawdev.hand',
      'rawdev.away',
    ];
    for (const f of forbidden) assert.equal(text.includes(f), false, `보고에 ${f} 가 없다`);

    // 끄면 모은 숫자를 지우고, 끈 뒤에 연 것은 적지 않는다
    const off = await c.human('/api/usage-stats', { on: false });
    assert.equal(off.body.on, false);
    assert.deepEqual(off.body.next.plugins, []);
    await open('aic.tree');
    assert.deepEqual(readFile(p.data), { on: false, dontAsk: true, pending: [] }, '켰다가 껐으므로 처음 화면의 안내도 다시 보이지 않는다');
    await mcp.close();
  } finally {
    await core.close();
  }
});

test('날짜가 끝난 날만 가짜 사이트로 보낸다. 보내지 못하면 남겨 다음에 보내고, 7일보다 오래된 날짜와 다른 사이트에서 모은 날짜는 버린다', { timeout: 60_000 }, async () => {
  const p = prepare();
  const plugins = (opens: number) => [{ id: 'aic.tree', version: tree.version, opens }];
  fs.writeFileSync(
    usageStatsFile(p.data),
    JSON.stringify({
      on: true,
      onAt: new Date(Date.now() - 10 * DAY).toISOString(),
      pending: [
        { day: day(9), registry: siteUrl, ai: [], plugins: plugins(9) },
        { day: day(2), registry: 'https://registry.away.test', ai: [], plugins: [{ id: 'rawdev.away', version: tree.version, opens: 1 }] },
        { day: day(1), registry: siteUrl, ai: ['claude-code'], plugins: plugins(3) },
        { day: day(0), registry: siteUrl, ai: [], plugins: plugins(1) },
      ],
    }),
  );
  site.usage = [];
  site.usageAnswer = 500;
  const core = await boot(p);
  const c = clients(core);
  try {
    // 켜질 때 보낸다. 사이트가 500 으로 답했으므로 남긴다. 켜질 때의 보내기가 이미 끝났으면 check 가 한 번 더 보내 볼 수 있다
    const failed = await core.usage.check();
    assert.deepEqual(failed.sent, []);
    assert.ok(site.usage.length >= 1);
    assert.deepEqual([...new Set(site.usage.map((u) => u.body.day))], [day(1)], '어제 것만 보내 보았다');
    assert.deepEqual(readFile(p.data).pending.map((d: { day: string }) => d.day), [day(1), day(0)], '9일 전 것과 다른 사이트의 것은 버리고 어제 것은 남긴다');
    assert.equal(readFile(p.data).lastSent, undefined);

    site.usageAnswer = 200;
    const r = await core.usage.check();
    assert.deepEqual(r.sent.map((x) => x.day), [day(1)]);
    const sent = site.usage.at(-1)!;
    // 사이트가 받은 보고 그대로다
    assert.deepEqual(sent.body, { day: day(1), aic: AIC, os: OS, ai: ['claude-code'], plugins: plugins(3) });
    assert.equal(sent.headers['content-type'], 'application/json');
    for (const h of ['authorization', 'cookie', 'x-aic-client']) assert.equal(sent.headers[h], undefined, `${h} 를 붙이지 않는다`);
    assert.equal(JSON.stringify(site.usage).includes('rawdev.away'), false);

    const file = readFile(p.data);
    assert.deepEqual(file.pending.map((d: { day: string }) => d.day), [day(0)], '오늘 것은 남는다');
    assert.deepEqual(file.lastSent.report, sent.body);
    const view = (await c.human('/api/usage-stats')).body;
    assert.deepEqual(view.lastSent, file.lastSent, '화면은 마지막으로 보낸 보고를 그대로 보인다');
    assert.deepEqual(view.next, { day: day(0), aic: AIC, os: OS, ai: [], plugins: plugins(1) });

    // 하루가 지나기 전에는 다시 보내지 않는다
    const count = site.usage.length;
    await core.usage.check();
    assert.equal(site.usage.length, count);
  } finally {
    await core.close();
    site.usageAnswer = 200;
  }
});

test('AIC_NO_STATS 가 있으면 켜 둔 파일이어도 모으지도 보내지도 않고, 화면에서 켜지 않으며, 묶음 받기에 머리글이 없다', { timeout: 60_000 }, async () => {
  const p = prepare();
  fs.writeFileSync(usageStatsFile(p.data), JSON.stringify({ on: true, pending: [{ day: day(1), registry: siteUrl, ai: [], plugins: [{ id: 'aic.tree', version: tree.version, opens: 1 }] }] }));
  const before = fs.readFileSync(usageStatsFile(p.data), 'utf8');
  site.usage = [];
  site.downloads = [];
  publish('rawdev.nostats', '1.0.0');
  process.env.AIC_NO_STATS = '1';
  const core = await boot(p);
  const c = clients(core);
  try {
    await core.usage.check();
    assert.deepEqual(site.usage, []);
    const view = (await c.human('/api/usage-stats')).body;
    assert.equal(view.forcedOff, true);
    assert.equal(view.on, false);
    const refused = await c.human('/api/usage-stats', { on: true });
    assert.equal(refused.body.ok, false);
    assert.equal(refused.body.reason, 'stats_forced_off');
    const work = await makeWork(c, 'aic.tree');
    await c.human(`/api/documents/${work.documentId}/screen`);
    const mcp = await c.mcp('Test-AI');
    await mcp.close();
    assert.equal(fs.readFileSync(usageStatsFile(p.data), 'utf8'), before, '파일이 그대로다');
    const installed = await c.human('/api/plugins/install', { id: 'rawdev.nostats', confirm: true });
    assert.equal(installed.body.installed?.length, 1, JSON.stringify(installed.body));
    assert.deepEqual(site.downloads.map((d) => d.client), [null]);
  } finally {
    delete process.env.AIC_NO_STATS;
    await core.close();
  }
});

test('묶음 받기의 X-AIC-Client 머리글은 화면의 켜고 끄기를 따른다', { timeout: 60_000 }, async () => {
  const p = prepare();
  site.downloads = [];
  for (const id of ['rawdev.alpha', 'rawdev.beta', 'rawdev.gamma']) publish(id, '1.0.0');
  const core = await boot(p);
  const c = clients(core);
  const mcp = await c.mcp('Test-AI');
  try {
    const install = async (id: string) => {
      const r = await c.human('/api/plugins/install', { id, confirm: true });
      assert.equal(r.body.installed?.length, 1, JSON.stringify(r.body));
      return site.downloads.at(-1)!.client;
    };
    assert.equal(await install('rawdev.alpha'), null, '처음에는 꺼져 있어 머리글이 없다');
    await c.human('/api/usage-stats', { on: true });
    assert.equal(await install('rawdev.beta'), `aic=${AIC}; os=${OS}; ai=test-ai; via=screen`);
    await c.human('/api/usage-stats', { on: false });
    assert.equal(await install('rawdev.gamma'), null, '끄면 다시 보내지 않는다');
  } finally {
    await mcp.close();
    await core.close();
  }
});
