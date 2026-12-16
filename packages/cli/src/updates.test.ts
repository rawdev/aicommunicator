// aic start 의 새 버전 알리기(035 14절). 소스로 켠 aic 의 start 가 가짜 등록 사이트에서 받은 플러그인의 새 버전을 시작 안내 앞에 적고,
// 이미 켜져 있을 때(Already running)도 같은 줄을 적는지 본다. 없앤 --no-update-check(rawdev 2026-12-04)는 받기만 하고 한 줄로 알린 뒤 평소처럼
// 확인하며, 뒤에서 켠 코어에는 넘기지 않는지 본다.
// 소스로 켠 aic 는 설치 패키지의 버전을 모르므로 npm 줄은 설치 패키지 모양의 Layout 으로 함수(checkStartUpdates)를 불러 본다.
// npm test 는 새 버전 확인을 끄므로(tests/test-env.mjs) 이 시험은 env 를 따로 준다. 알리기만 하고 아무것도 설치하지 않는다.
// 사이트 소식(GET /api/home)은 켜진 코어만 읽어 사람의 화면에 주고, aic start 의 터미널은 읽지도 적지도 않는 것을 본다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { updateCheckFile, updateLines } from '../../core/src/registry/updates.ts';
import { checkStartUpdates } from './app.ts';
import { layout, type Layout } from './paths.ts';
import { logFile, readRun, type RunInfo } from './run.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const packages = path.resolve(here, '../..');
const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-cli-updates-'));
  temps.push(d);
  return d;
};

// ---- 가짜 등록 사이트(aic plugin list 가 묻는 GET /api/plugins/<id>, 켜진 코어가 읽는 사이트 소식 GET /api/home) ----
const NEWS_TITLE = 'Site news only for the screen';
/** 사이트의 글(새소식과 공지, rawdev 2026-12-16)의 제목. 사람의 화면에만 가고 터미널에는 적지 않는다. */
const POST_TITLE = 'Site notice only for the screen';
const site = { hits: [] as string[] };
const server = http.createServer((req, res) => {
  site.hits.push(req.url ?? '');
  if (req.method === 'GET' && req.url === '/api/home') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return void res.end(
      JSON.stringify({
        popular: [],
        official: [],
        recent: [{ id: 'maker.news', title: NEWS_TITLE, publishedAt: '2026-12-01T00:00:00.000Z', suspended: null }],
        news: [{ id: 3, kind: 'notice', title: POST_TITLE, publishedAt: '2026-12-01T00:00:00.000Z', pinnedUntil: '2099-01-01T00:00:00.000Z' }],
      }),
    );
  }
  const m = /^\/api\/plugins\/([^/?]+)$/.exec(req.url ?? '');
  if (req.method === 'GET' && m && decodeURIComponent(m[1]) === 'rawdev.tree') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return void res.end(JSON.stringify({ id: 'rawdev.tree', owner: 'rawdev', createdAt: '2026-11-01T00:00:00.000Z', latest: '9.0.0', versions: [] }));
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { code: 'not_found', message: '없다' } }));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const siteUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  server.close();
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});
const pluginHits = () => site.hits.filter((u) => u.startsWith('/api/plugins/'));

const treeManifest = JSON.parse(fs.readFileSync(path.join(packages, 'plugin-tree', 'manifest.json'), 'utf8'));

/** 데이터 폴더에 가짜 사이트에서 받아 설치한 rawdev.tree(plugin-tree 의 빌드를 다른 id 로 복사한 것)를 둔다. */
function dataWithSitePlugin(): string {
  const data = tmp();
  const dir = path.join(data, 'plugins', 'plugin-rawdev.tree');
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });
  fs.copyFileSync(path.join(packages, 'plugin-tree', treeManifest.logic), path.join(dir, treeManifest.logic));
  for (const f of ['index.html', 'icon.svg']) fs.copyFileSync(path.join(packages, 'plugin-tree', 'ui', f), path.join(dir, 'ui', f));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...treeManifest, id: 'rawdev.tree', manual: undefined, samples: undefined }));
  const digest = createHash('sha256').update(fs.readFileSync(path.join(dir, treeManifest.logic), 'utf8')).digest('hex');
  const record = { id: 'rawdev.tree', version: treeManifest.version, sha256: 'c'.repeat(64), digest, source: `${siteUrl}/files/x.tgz`, registry: siteUrl, direct: true, installedAt: '2026-11-30T00:00:00.000Z' };
  fs.writeFileSync(path.join(data, 'plugins', 'installed.json'), JSON.stringify({ plugins: { 'rawdev.tree': record } }));
  fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify({ url: siteUrl, logins: {} }));
  return data;
}

/** 소스로 켠 aic 를 부른다. 가짜 사이트가 이 프로세스에 있으므로 spawnSync 가 아니라 spawn 으로 부른다. 새 버전 확인은 켠다. */
function aic(l: Layout, ...args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const env = { ...process.env, AIC_NO_UPDATE_CHECK: '', AIC_NO_BROWSER: '1', AIC_NO_CODEX_SERVER: '1', AIC_REGISTRY: '' };
    const child = spawn(process.execPath, [...l.nodeArgs, ...args], { cwd: os.tmpdir(), env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const PLUGIN_LINES = [`Update available: plugin rawdev.tree 9.0.0 (you have ${treeManifest.version}).`, 'To update the plugins, run aic plugin update.'];
const GUIDE = 'In the AI chat you registered with aic setup, ask the AI to work with AIC.';
const REMOVED = 'The --no-update-check option was removed; AIC checks for new versions.';

test('aic start 는 새 버전을 시작 안내 앞에 적고, 이미 켜져 있어도 같은 줄을 적는다. 없앤 --no-update-check 는 한 줄로 알리고 평소처럼 확인한다', { timeout: 180_000 }, async () => {
  const l = layout(here);
  assert.equal(l.mode, 'source');
  const data = dataWithSitePlugin();
  site.hits.length = 0;
  const started = await aic(l, 'start', '--background', '--port', '0', '--data', data);
  assert.equal(started.status, 0, started.stderr);
  try {
    const out = started.stdout;
    for (const line of PLUGIN_LINES) assert.ok(out.includes(`${line}\n`) || out.includes(`${line}\r\n`), `${line}\n${out}`);
    assert.ok(out.indexOf(PLUGIN_LINES[0]) > out.indexOf('Screen: '), out);
    assert.ok(out.indexOf(PLUGIN_LINES[1]) < out.indexOf(GUIDE), `시작 안내 앞에 적는다\n${out}`);
    assert.ok(!out.includes('aicommunicator'), '소스로 켠 aic 는 설치 패키지의 버전을 모르므로 npm 줄이 없다');
    assert.ok(!out.includes(REMOVED), out);
    assert.deepEqual(pluginHits(), ['/api/plugins/rawdev.tree'], '함께 든 플러그인은 묻지 않는다');
    assert.ok(fs.existsSync(updateCheckFile(data)));

    // 뒤에서 켠 코어는 aic start 가 남긴 파일을 쓰고 다시 묻지 않는다. 사람의 화면이 같은 결과를 읽는다
    const run = readRun(data)!;
    const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8')) as { human: string };
    const screen = (await (await fetch(`${run.url}/api/updates`, { headers: { authorization: `Bearer ${keys.human}` } })).json()) as {
      plugins: Array<{ id: string; latest: string }>;
      site: { items: Array<{ id: string; title: string; url: string; publishedAt: string }>; posts: Array<{ id: number; kind: string; title: string; url: string; pinned: boolean; publishedAt: string }> } | null;
    };
    assert.deepEqual(screen.plugins.map((p) => `${p.id} ${p.latest}`), ['rawdev.tree 9.0.0']);
    // 사이트 소식과 글은 켜진 코어가 읽어 사람의 화면에만 준다. 터미널(aic start)은 읽지도 적지도 않는다
    // 올린 때(publishedAt)는 화면이 14일 안의 것만 흐르게 하려고 싣는다(rawdev 2026-12-16)
    assert.deepEqual(screen.site?.items, [{ id: 'maker.news', title: NEWS_TITLE, url: `${siteUrl}/plugins/maker.news`, publishedAt: '2026-12-01T00:00:00.000Z' }]);
    assert.deepEqual(screen.site?.posts, [{ id: 3, kind: 'notice', title: POST_TITLE, url: `${siteUrl}/news/3`, pinned: true, publishedAt: '2026-12-01T00:00:00.000Z' }]);
    // 처음 화면은 코어의 버전을 싣는다. 소스로 켠 코어는 설치 패키지의 버전을 모르므로 null 이다(전체 설정에 "소스에서 실행 중")
    const home = (await (await fetch(`${run.url}/api/home`, { headers: { authorization: `Bearer ${keys.human}` } })).json()) as { version?: unknown };
    assert.equal(home.version, null);
    assert.ok(!out.includes(NEWS_TITLE) && !out.includes('maker.news'), out);
    assert.ok(!out.includes(POST_TITLE) && !out.includes('/news/'), out);
    assert.equal(site.hits.filter((u) => u === '/api/home').length, 1, '켜진 코어가 한 번 읽었다');

    const again = await aic(l, 'start', '--data', data);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /^Already running/m);
    assert.ok(!again.stdout.includes(NEWS_TITLE), again.stdout);
    assert.ok(!again.stdout.includes(POST_TITLE), again.stdout);
    assert.equal(site.hits.filter((u) => u === '/api/home').length, 1, 'aic start 의 확인은 소식을 읽지 않는다');
    assert.ok(again.stdout.indexOf(PLUGIN_LINES[0]) > again.stdout.indexOf('Screen: ') && again.stdout.indexOf(PLUGIN_LINES[1]) < again.stdout.indexOf(GUIDE), again.stdout);

    // 옛 시작 명령의 --no-update-check 는 받기만 하고 쓰지 않는다. 한 줄로 알리고 같은 줄을 적는다
    const old = await aic(l, 'start', '--data', data, '--no-update-check');
    assert.equal(old.status, 0, old.stderr);
    assert.match(old.stdout, /^Already running/m);
    assert.ok(old.stdout.includes(REMOVED), old.stdout);
    for (const line of PLUGIN_LINES) assert.ok(old.stdout.includes(line), `${line}\n${old.stdout}`);
    assert.deepEqual(pluginHits(), ['/api/plugins/rawdev.tree'], '하루 안에는 다시 묻지 않는다');
  } finally {
    const stopped = await aic(l, 'stop', '--data', data);
    assert.equal(stopped.status, 0, stopped.stderr);
  }

  // --background 와 함께 주어도 평소처럼 확인하고, 뒤에서 켜는 코어에는 넘기지 않는다(core.log 에 그 줄이 없다). 화면도 결과를 읽는다
  const other = dataWithSitePlugin();
  site.hits.length = 0;
  const bg = await aic(l, 'start', '--background', '--port', '0', '--data', other, '--no-update-check');
  assert.equal(bg.status, 0, bg.stderr);
  try {
    assert.ok(bg.stdout.includes(REMOVED), bg.stdout);
    for (const line of PLUGIN_LINES) assert.ok(bg.stdout.includes(line), `${line}\n${bg.stdout}`);
    const run = readRun(other)!;
    const keys = JSON.parse(fs.readFileSync(path.join(other, 'keys.json'), 'utf8')) as { human: string };
    const screen = (await (await fetch(`${run.url}/api/updates`, { headers: { authorization: `Bearer ${keys.human}` } })).json()) as { off: boolean; plugins: Array<{ id: string; latest: string }> };
    assert.equal(screen.off, false);
    assert.deepEqual(screen.plugins.map((p) => `${p.id} ${p.latest}`), ['rawdev.tree 9.0.0']);
    assert.deepEqual(pluginHits(), ['/api/plugins/rawdev.tree']);
    assert.ok(fs.existsSync(updateCheckFile(other)));
    const log = fs.readFileSync(logFile(other), 'utf8');
    assert.ok(log.includes('Core started'), log);
    assert.ok(!log.includes('no-update-check'), log);
  } finally {
    await aic(l, 'stop', '--data', other);
  }
});

test('설치 패키지의 aic 는 자기 버전(켜진 코어가 있으면 그 코어의 버전)을 npm 의 최신 버전과 견주어 설치 명령을 적는다', async () => {
  // build.mjs 가 만드는 설치 패키지의 모양: 뿌리의 package.json 에 버전이 있다
  const root = tmp();
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'aicommunicator', version: '0.1.0' }));
  const installed: Layout = { mode: 'installed', root, hostUiDir: path.join(root, 'host-ui'), pluginsDir: path.join(root, 'plugins'), nodeArgs: [path.join(root, 'bin', 'aic.js')], templateDir: path.join(root, 'template', 'plugin'), guideFile: path.join(root, 'plugin-guide.md') };
  const urls: string[] = [];
  const fakeNpm: typeof fetch = async (input) => {
    urls.push(String(input));
    return Response.json({ name: 'aicommunicator', version: '0.2.0' });
  };
  const check = { fetch: fakeNpm, npmRegistry: 'https://npm.example.test', env: {} };
  const data = tmp();
  const r = await checkStartUpdates(installed, data, null, check);
  assert.deepEqual(updateLines(r), ['Update available: aicommunicator 0.2.0 (you have 0.1.0). To install it, run aic stop, then npm i -g aicommunicator, then aic start.']);
  assert.deepEqual(urls, ['https://npm.example.test/aicommunicator/latest']);

  // 이미 켜져 있으면 그 코어(run.json)의 버전과 견준다. 하루 안이라 다시 묻지 않는다
  const running: RunInfo = { pid: 1, port: 1, url: 'http://127.0.0.1:1', data, version: '0.0.9', startedAt: '2026-12-01T00:00:00.000Z', plugins: [] };
  const again = await checkStartUpdates(installed, data, running, check);
  assert.deepEqual(again.package, { current: '0.0.9', latest: '0.2.0' });
  assert.equal(urls.length, 1);

  // 소스로 켠 aic 는 버전을 모르므로 npm 에 묻지 않는다(14절 8번)
  const fresh = tmp();
  const source = await checkStartUpdates(layout(here), fresh, null, check);
  assert.equal(source.package, null);
  assert.equal(urls.length, 1);
  assert.deepEqual(updateLines(source), []);
});
