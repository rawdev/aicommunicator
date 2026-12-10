// 플러그인을 만든 곳(maker)과 소개(rawdev 2026-11-25 "플러그인 제작자 정보와 소개 표시 기능도 추가해"). 켠 코어로 본다. 가짜 등록 사이트가
// 플러그인 상세(GET /api/plugins/<id>)를 publisher 와 함께, 또는 없이 답한다. 데이터 폴더에는 advisories.test.ts 와 같이 그 사이트에서
// 받아 설치한 것(rawdev.tree), 손으로 넣은 것(rawdev.hand), 파일로 설치한 것(rawdev.file), 기록과 다른 버전이 올라온 것(rawdev.old)이
// 있고, 함께 든 폴더에는 aic.tree 와 다른 앞부분의 other.tree 가 있다. 화면(host.js)의 [소개] 는 vm 으로 돌려 만든 노드를 본다.
import { englishDictionary, hostLang, koreanHost } from './host-lang.ts';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { pluginMaker } from '../../packages/core/src/index.ts';
import { PUBLISHER_LIMITS, publisherBio, publisherLink, publisherOf } from '../../packages/core/src/registry/publisher.ts';
import { startCore, type RunningCore } from '../../packages/core/src/start.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const packages = path.resolve(here, '../../packages');
const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-maker-e2e-'));
  temps.push(d);
  return d;
};
const ch = (code: number) => String.fromCharCode(code);

// ---- 가짜 등록 사이트 ----
type Mode = 'none' | 'ok' | 'badName' | 'scriptLink' | 'httpLink' | 'long' | 'notObject' | 'garbage' | 'down' | 'missing';
const LONG_BIO = `첫 줄${ch(7)}입니다${ch(0x200b)}\n둘째 줄${ch(0x202e)} ${'가'.repeat(300)}`;
const site = { mode: 'none' as Mode, hits: [] as string[], advisories: [] as unknown[] };
const detail = (id: string, publisher?: unknown) => ({ id, owner: id.split('.')[0], createdAt: AT, latest: '0.1.0', versions: [], ...(publisher === undefined ? {} : { publisher }) });
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (req.method === 'GET' && url.pathname === '/api/advisories') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ serial: 0, advisories: site.advisories }));
    return;
  }
  const m = /^\/api\/plugins\/([^/]+)$/.exec(url.pathname);
  if (req.method !== 'GET' || !m) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'not_found', message: '없다' } }));
    return;
  }
  const id = decodeURIComponent(m[1]);
  site.hits.push(id);
  if (site.mode === 'down') return void req.socket.destroy();
  if (site.mode === 'missing') {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'not_found', message: '없다' } }));
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  const account = id.split('.')[0];
  const good = { name: account, bio: '나무 화면을 만드는 사람입니다.', link: 'https://example.com/rawdev' };
  const bodies: Record<Exclude<Mode, 'down' | 'missing' | 'garbage'>, unknown> = {
    none: detail(id),
    ok: detail(id, good),
    badName: detail(id, { ...good, name: 'someone' }),
    scriptLink: detail(id, { ...good, link: 'javascript:alert(1)' }),
    httpLink: detail(id, { ...good, link: 'http://example.com/rawdev' }),
    long: detail(id, { ...good, bio: LONG_BIO }),
    notObject: detail(id, '나는 publisher'),
  };
  if (site.mode === 'garbage') return void res.end('<html>점검 중</html>');
  res.end(JSON.stringify(bodies[site.mode]));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const siteUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  server.close();
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const AT = '2026-11-25T00:00:00.000Z';
const SHA = 'c'.repeat(64);

// ---- 플러그인 폴더(advisories.test.ts 의 준비와 같은 모양) ----
const treeManifest = JSON.parse(fs.readFileSync(path.join(packages, 'plugin-tree', 'manifest.json'), 'utf8'));
function copyTree(to: string, id: string): string {
  fs.mkdirSync(path.join(to, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(to, 'ui'), { recursive: true });
  fs.copyFileSync(path.join(packages, 'plugin-tree', treeManifest.logic), path.join(to, treeManifest.logic));
  for (const f of ['index.html', 'icon.svg']) fs.copyFileSync(path.join(packages, 'plugin-tree', 'ui', f), path.join(to, 'ui', f));
  fs.writeFileSync(path.join(to, 'manifest.json'), JSON.stringify({ ...treeManifest, id, manual: undefined, samples: undefined }));
  return fs.readFileSync(path.join(to, treeManifest.logic), 'utf8');
}

function prepare() {
  const bundled = tmp();
  copyTree(path.join(bundled, 'plugin-tree'), 'aic.tree');
  copyTree(path.join(bundled, 'plugin-other.tree'), 'other.tree');
  const data = tmp();
  const plugins = path.join(data, 'plugins');
  const logic = copyTree(path.join(plugins, 'plugin-rawdev.tree'), 'rawdev.tree');
  copyTree(path.join(plugins, 'plugin-rawdev.hand'), 'rawdev.hand');
  copyTree(path.join(plugins, 'plugin-rawdev.file'), 'rawdev.file');
  copyTree(path.join(plugins, 'plugin-rawdev.old'), 'rawdev.old');
  copyTree(path.join(plugins, 'plugin-aic.site'), 'aic.site');
  const digest = createHash('sha256').update(logic).digest('hex');
  const rec = (id: string, extra: object) => ({ id, version: treeManifest.version, sha256: SHA, digest, direct: true, installedAt: AT, ...extra });
  fs.writeFileSync(
    path.join(plugins, 'installed.json'),
    JSON.stringify({
      plugins: {
        'aic.site': rec('aic.site', { source: `${siteUrl}/files/site.tgz`, registry: siteUrl }),
        'rawdev.file': rec('rawdev.file', { source: 'C:/x/rawdev.file.tgz' }),
        'rawdev.old': rec('rawdev.old', { version: '0.0.1', source: `${siteUrl}/files/old.tgz`, registry: siteUrl }),
        'rawdev.tree': rec('rawdev.tree', { source: `${siteUrl}/files/x.tgz`, registry: siteUrl }),
      },
    }),
  );
  fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify({ url: siteUrl, logins: {} }));
  return { data, pluginDirs: [bundled, plugins] };
}

async function boot(p: { data: string; pluginDirs: string[] }) {
  const lines: string[] = [];
  return startCore({ port: 0, data: p.data, language: 'ko', pluginDirs: p.pluginDirs, log: (l) => lines.push(l), error: (l) => lines.push(l) });
}

function clients(core: RunningCore) {
  const call = async (key: string, p: string) => {
    const res = await fetch(`${core.url}${p}`, { headers: { authorization: `Bearer ${key}` } });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  return {
    human: (p: string) => call(core.keys.human, p),
    ai: (p: string) => call(core.keys.ai, p),
    async listPlugins(args: Record<string, unknown> = {}) {
      const c = new Client({ name: 'test-ai', version: '1.0' });
      await c.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}` } } }));
      try {
        const r = (await c.callTool({ name: 'list_plugins', arguments: args })) as { content: Array<{ text: string }> };
        return JSON.parse(r.content[0].text) as { plugins: Array<Record<string, any>> };
      } finally {
        await c.close();
      }
    },
  };
}

test('pluginMaker: 함께 든 aic. 은 공식, 사이트에서 받은 그 버전은 올린 계정, 그 밖은 확인 안 됨. 설치한 것은 aic. 이어도 공식이 아니다', () => {
  const p = (id: string, origin?: 'bundled' | 'installed') => ({ manifest: { id } as never, ...(origin ? { origin } : {}) });
  assert.deepEqual(pluginMaker(p('aic.tree', 'bundled'), null), { kind: 'official' });
  assert.deepEqual(pluginMaker(p('aic.tree'), null), { kind: 'official' }, 'origin 을 모르는 엔진(시험, 개발 서버)은 id 로만 정한다');
  assert.deepEqual(pluginMaker(p('rawdev.tree', 'installed'), 'https://aic.aiakiv.net'), { kind: 'account', account: 'rawdev', registry: 'https://aic.aiakiv.net' });
  assert.deepEqual(pluginMaker(p('rawdev.tree', 'installed'), null), { kind: 'unverified', account: 'rawdev' });
  assert.deepEqual(pluginMaker(p('aic.fake', 'installed'), null), { kind: 'unverified', account: 'aic' }, '파일로 설치한 aic. 은 공식이 아니다');
  assert.deepEqual(pluginMaker(p('aic.mindmap', 'installed'), 'https://aic.aiakiv.net'), { kind: 'official' }, '사이트에서 받은 aic. 은 공식이다(사이트의 이름은 운영자 계정)');
  assert.deepEqual(pluginMaker(p('other.tree', 'bundled'), null), { kind: 'unverified', account: 'other' });
  assert.deepEqual(pluginMaker(p('other.tree', 'bundled'), 'https://aic.aiakiv.net'), { kind: 'unverified', account: 'other' }, '함께 든 것은 사이트 주소가 와도 계정으로 보지 않는다');
});

test('publisherOf: name 이 id 의 앞부분과 같아야 하고, bio 는 한 줄로 고르고 200자까지, link 는 https 이고 200자까지만 남는다', () => {
  const good = { name: 'rawdev', bio: '소개', link: 'https://example.com/a' };
  assert.deepEqual(publisherOf({ publisher: good }, 'rawdev'), good);
  assert.equal(publisherOf({}, 'rawdev'), null, '칸이 없으면(사이트가 아직 싣지 않음) null');
  assert.equal(publisherOf({ publisher: null }, 'rawdev'), null);
  assert.equal(publisherOf({ publisher: [good] }, 'rawdev'), null);
  assert.equal(publisherOf({ publisher: 'x' }, 'rawdev'), null);
  assert.equal(publisherOf(null, 'rawdev'), null);
  assert.equal(publisherOf({ publisher: { ...good, name: 'other' } }, 'rawdev'), null, '다른 계정의 이름이면 전체를 버린다');
  assert.equal(publisherOf({ publisher: { ...good, name: 'RAWDEV' } }, 'rawdev'), null);
  assert.deepEqual(publisherOf({ publisher: { name: 'rawdev' } }, 'rawdev'), { name: 'rawdev', bio: null, link: null });
  assert.deepEqual(publisherOf({ publisher: { name: 'rawdev', bio: 3, link: {} } }, 'rawdev'), { name: 'rawdev', bio: null, link: null });

  const bio = publisherBio(LONG_BIO)!;
  assert.ok(bio.startsWith('첫 줄입니다 둘째 줄 가가'), bio.slice(0, 20));
  assert.equal([...bio].length, PUBLISHER_LIMITS.bio, '200자로 자른다');
  assert.doesNotMatch(bio, /[\n\r\t]/);
  for (const c of [7, 0x200b, 0x202e]) assert.equal(bio.includes(ch(c)), false, `글자 ${c.toString(16)} 를 지운다`);
  assert.equal(publisherBio(`  ${ch(0x200b)}\n `), null, '남는 것이 없으면 null');
  assert.equal(publisherBio(null), null);

  assert.equal(publisherLink('https://example.com/a'), 'https://example.com/a');
  const longest = `https://example.com/${'a'.repeat(PUBLISHER_LIMITS.link - 20)}`;
  assert.equal(longest.length, 200);
  assert.equal(publisherLink(longest), longest, '200자까지는 남긴다');
  assert.equal(publisherLink('https://EXAMPLE.com'), 'https://example.com/', '고른 주소를 돌려준다');
  for (const bad of ['javascript:alert(1)', 'http://example.com', 'data:text/html,x', 'ftp://example.com', '//example.com', 'example.com', 'https://user:pw@example.com', 'https://example.com/a b', `https://example.com/${ch(0x202e)}`, `https://example.com/${'a'.repeat(300)}`, `https://example.com/${'a'.repeat(PUBLISHER_LIMITS.link - 19)}`, '', 3, null]) {
    assert.equal(publisherLink(bad), null, `버린다: ${String(bad).slice(0, 40)}`);
  }
});

test('켠 코어: /api/plugins 와 list_plugins 의 maker 와 license. 제작자의 소개는 사람 키로만, 사이트에서 받은 플러그인만, 칸이 있든 없든 답한다', { timeout: 60_000 }, async () => {
  const p = prepare();
  site.mode = 'none';
  site.advisories = [];
  site.hits = [];
  const core = await boot(p);
  const c = clients(core);
  try {
    const overview = await c.human('/api/plugins');
    const maker = (id: string) => overview.body.plugins.find((x: { package: string }) => x.package === id)?.maker;
    assert.deepEqual(maker('aic.tree'), { kind: 'official' });
    assert.deepEqual(maker('rawdev.tree'), { kind: 'account', account: 'rawdev', registry: siteUrl });
    assert.deepEqual(maker('rawdev.hand'), { kind: 'unverified', account: 'rawdev' }, '손으로 넣은 것');
    assert.deepEqual(maker('rawdev.file'), { kind: 'unverified', account: 'rawdev' }, '파일로 설치한 것');
    assert.deepEqual(maker('rawdev.old'), { kind: 'unverified', account: 'rawdev' }, '설치 기록과 다른 버전이 올라온 것');
    assert.deepEqual(maker('other.tree'), { kind: 'unverified', account: 'other' }, '다른 앞부분의 함께 든 것');
    assert.deepEqual(maker('aic.site'), { kind: 'official' }, '사이트에서 받은 aic.');
    assert.equal(overview.body.plugins.find((x: { package: string }) => x.package === 'aic.tree').license, treeManifest.license);
    // 등록 사이트의 그 플러그인 쪽 주소(rawdev 2026-12-03). 사이트에서 받은 것은 그 사이트, 공식인 것은 기본 사이트이고 확인되지 않은 것에는 없다
    const page = (id: string) => overview.body.plugins.find((x: { package: string }) => x.package === id)?.page;
    assert.equal(page('rawdev.tree'), `${siteUrl}/plugins/rawdev.tree`);
    assert.equal(page('aic.tree'), 'https://aic.aiakiv.net/plugins/aic.tree');
    assert.equal(page('aic.site'), 'https://aic.aiakiv.net/plugins/aic.site', '사이트에서 받은 aic. 도 공식이라 기본 사이트다');
    for (const id of ['rawdev.hand', 'rawdev.file', 'rawdev.old', 'other.tree']) assert.equal(page(id), undefined, `${id} 에는 없다`);

    // AI 의 list_plugins 에도 같은 maker 가 있고, 제작자의 소개와 링크는 없다. 짧은 모양은 공식이 아닌 maker 만 싣고 license 는 고를 때만이다(2026-12-10)
    const listed = await c.listPlugins();
    const row = listed.plugins.find((x) => x.package === 'rawdev.tree')!;
    assert.deepEqual(row.maker, { kind: 'account', account: 'rawdev', registry: siteUrl });
    assert.equal('license' in row, false);
    assert.equal(listed.plugins.find((x) => x.package === 'aic.tree')!.maker, undefined, '공식 플러그인의 maker 는 짧은 모양에 없다');
    assert.equal(JSON.stringify(listed).includes('publisher'), false);
    const full = await c.listPlugins({ plugins: ['rawdev.tree', 'aic.tree'] });
    const fullRow = full.plugins.find((x) => x.package === 'rawdev.tree')!;
    assert.deepEqual(fullRow.maker, { kind: 'account', account: 'rawdev', registry: siteUrl });
    assert.equal(fullRow.license, treeManifest.license);
    assert.deepEqual(full.plugins.find((x) => x.package === 'aic.tree')!.maker, { kind: 'official' });
    assert.equal(JSON.stringify(full).includes('publisher'), false);

    const pub = (id: string) => c.human(`/api/plugins/publisher?id=${encodeURIComponent(id)}`);
    // 사이트가 아직 publisher 를 싣지 않는다
    assert.deepEqual((await pub('rawdev.tree')).body, { ok: true, publisher: null });
    assert.deepEqual(site.hits, ['rawdev.tree']);
    site.mode = 'ok';
    assert.deepEqual((await pub('rawdev.tree')).body, { ok: true, publisher: { name: 'rawdev', bio: '나무 화면을 만드는 사람입니다.', link: 'https://example.com/rawdev' } });
    site.mode = 'badName';
    assert.deepEqual((await pub('rawdev.tree')).body.publisher, null, '다른 계정의 이름');
    site.mode = 'scriptLink';
    assert.deepEqual((await pub('rawdev.tree')).body.publisher, { name: 'rawdev', bio: '나무 화면을 만드는 사람입니다.', link: null }, 'javascript: 링크는 버린다');
    site.mode = 'httpLink';
    assert.equal((await pub('rawdev.tree')).body.publisher.link, null, 'http 링크는 버린다');
    site.mode = 'long';
    const long = (await pub('rawdev.tree')).body.publisher;
    assert.equal([...long.bio].length, PUBLISHER_LIMITS.bio);
    assert.ok(long.bio.startsWith('첫 줄입니다 둘째 줄 '));
    for (const mode of ['notObject', 'garbage', 'down', 'missing'] as const) {
      site.mode = mode;
      const r = await pub('rawdev.tree');
      assert.equal(r.status, 200, mode);
      assert.deepEqual(r.body, { ok: true, publisher: null }, mode);
    }

    // 함께 든 것, 확인되지 않은 것, 없는 것은 사이트에 묻지 않는다
    site.mode = 'ok';
    site.hits = [];
    for (const id of ['aic.tree', 'aic.site', 'other.tree', 'rawdev.hand', 'rawdev.file', 'rawdev.old', 'rawdev.none']) assert.deepEqual((await pub(id)).body, { ok: true, publisher: null }, id);
    assert.deepEqual(site.hits, []);

    // AI 키는 읽지 못한다
    const refused = await c.ai('/api/plugins/publisher?id=rawdev.tree');
    assert.equal(refused.status, 403);
    assert.deepEqual(site.hits, [], 'AI 키로는 사이트에 닿지 않는다');
    const noId = await c.human('/api/plugins/publisher');
    assert.equal(noId.body.ok, false, 'id 가 없으면 거절한다');
    assert.equal(noId.body.error, 'INVALID_INPUT');

    // 알림으로 막으면 플러그인 창의 줄에서 소개와 예를 빼고, 제작자의 소개도 묻지 않는다
    site.advisories = [{ serial: 1, id: 'rawdev.tree', version: null, state: 'removed', level: 'emergency', reason: '위험', at: AT }];
    assert.equal((await core.advisories.refresh()).ok, true);
    const blockedRow = (await c.human('/api/plugins')).body.plugins.find((x: { package: string }) => x.package === 'rawdev.tree');
    assert.equal(blockedRow.blocked, true);
    assert.equal('about' in blockedRow, false);
    assert.equal('examples' in blockedRow, false);
    assert.equal('page' in blockedRow, false, '사이트 쪽 주소도 싣지 않는다');
    assert.deepEqual(blockedRow.maker, { kind: 'account', account: 'rawdev', registry: siteUrl }, '만든 곳은 남는다');
    assert.deepEqual((await pub('rawdev.tree')).body, { ok: true, publisher: null });
    assert.deepEqual(site.hits, []);
  } finally {
    await core.close();
    site.advisories = [];
  }
});

// ---- 화면(host.js) ----
const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function slice(from: string, to: string): string {
  const a = host.indexOf(from);
  const b = host.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return host.slice(a, b);
}
interface FakeNode {
  tag: string;
  props: Record<string, any>;
  children: Array<FakeNode | string>;
}
const fakeH = (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): FakeNode => ({
  tag,
  props: props ?? {},
  children: (children.flat(Infinity) as unknown[]).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'object' ? (c as FakeNode) : String(c))),
});
const fakeButton = (label: string, onClick: () => void, cls = 'btn', extra: Record<string, unknown> = {}) => fakeH('button', { type: 'button', class: cls, on: { click: onClick }, ...extra }, label);
function walk(n: unknown, out: FakeNode[] = []): FakeNode[] {
  if (Array.isArray(n)) n.forEach((x) => walk(x, out));
  else if (n && typeof n === 'object') {
    out.push(n as FakeNode);
    (n as FakeNode).children.forEach((x) => walk(x, out));
  }
  return out;
}
const textOf = (n: FakeNode | FakeNode[]): string => (Array.isArray(n) ? n.map(textOf).join('\n') : n.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join(''));
/** 노드 가운데 그 글을 그대로 글 노드 하나로 가진 것이 있는가. */
const hasTextNode = (nodes: FakeNode[], text: string) => walk(nodes).some((n) => n.children.includes(text));

const INTRO = slice('const ORIGIN_TEXT = ()', '// ---- 플러그인 소개: 그리는 함수 끝 ----');
function introApi(language: 'ko' | 'en' = 'ko') {
  const base = language === 'ko' ? koreanHost() : (() => {
    const { t, tIn, fillText, dateLocale, LANGUAGE_NAMES } = hostLang('en');
    return { t, tIn, fillText, dateLocale, LANGUAGE_NAMES, lang: 'en' };
  })();
  const env = vm.createContext({
    ...base,
    h: fakeH,
    button: fakeButton,
    kindIcon: (p: { title: string }) => fakeH('span', { class: 'kind-icon letter' }, p.title[0]),
    advisoryStateText: () => '긴급 제거: 알림 한 줄',
  });
  vm.runInContext(`${INTRO}\nthis.api = { introView, makerLabel, makerText, aboutLine };`, env);
  return (env as unknown as { api: Record<string, (...a: unknown[]) => any> }).api;
}

const HTML_ABOUT = '<img src=x onerror="alert(1)"> 나무 화면입니다. 둘째 문장.\n같은 문단의 둘째 줄\n\n<b>둘째 문단</b>';
const PAGE = 'https://aic.aiakiv.net/plugins/rawdev.tree';
const row = (over: Record<string, unknown> = {}) => ({
  package: 'rawdev.tree',
  title: 'Tree <script>',
  version: '0.1.5',
  about: HTML_ABOUT,
  examples: [{ ask: '<i>나무를 그려 줘</i>', does: '뿌리와 가지를 만든다' }],
  requires: { os: 'any', external: [] },
  license: 'MIT <a href="x">',
  maker: { kind: 'account', account: 'rawdev', registry: 'https://aic.aiakiv.net' },
  page: PAGE,
  ...over,
});
/** 링크(a) 요소. [소개] 에는 등록 사이트의 그 플러그인 쪽 하나만 있을 수 있다. */
const linksOf = (nodes: FakeNode[]) => walk(nodes).filter((n) => n.tag === 'a');

test('화면: [소개] 는 만든 곳, 라이선스, 소개 문단, 예를 글 노드로만 그린다. HTML 처럼 보이는 글도 글이고, 링크(a)는 등록 사이트의 그 플러그인 쪽 하나뿐이다', () => {
  const api = introApi();
  const back = () => undefined;

  // 사이트 계정이 올린 것. 제작자의 소개를 읽는 중
  const loading = api.introView(row(), undefined, { publisher: undefined }, back, false) as FakeNode[];
  const lt = textOf(loading);
  assert.match(lt, /등록 사이트 계정 rawdev 이 올림 \(https:\/\/aic\.aiakiv\.net\)/);
  assert.match(lt, /제작자의 소개를 등록 사이트에서 읽는 중입니다/);
  assert.match(lt, /아래 소개와 예는 플러그인을 올린 사람이 쓴 글입니다/);
  assert.ok(hasTextNode(loading, '<img src=x onerror="alert(1)"> 나무 화면입니다. 둘째 문장.\n같은 문단의 둘째 줄'), '첫 문단은 글 노드 하나이고 줄바꿈을 지킨다');
  assert.ok(hasTextNode(loading, '<b>둘째 문단</b>'), '둘째 문단은 따로다');
  assert.ok(hasTextNode(loading, 'Tree <script>'));
  assert.ok(hasTextNode(loading, '<i>나무를 그려 줘</i>'));
  assert.ok(hasTextNode(loading, '뿌리와 가지를 만든다'));
  assert.ok(hasTextNode(loading, 'MIT <a href="x">'), '라이선스도 글 노드다');
  assert.match(lt, /필요한 것: 운영체제 가리지 않음/);
  const tags = new Set(walk(loading).map((n) => n.tag));
  for (const bad of ['img', 'b', 'i', 'script']) assert.equal(tags.has(bad), false, `${bad} 요소를 만들지 않는다`);
  assert.equal(walk(loading).filter((n) => n.tag === 'button').length, 1, '[돌아가기] 하나');
  assert.doesNotMatch(lt, /[—·]/);
  assert.doesNotMatch(lt, /단추/);

  // 등록 사이트의 그 플러그인 쪽은 새 탭으로 열리는 링크 하나다(rawdev 2026-12-03)
  const site = linksOf(loading);
  assert.equal(site.length, 1);
  assert.equal(site[0].props.href, PAGE);
  assert.equal(site[0].props.target, '_blank');
  assert.match(site[0].props.rel, /(^| )noopener( |$)/);
  assert.equal(site[0].props['data-plugin-page'], 'rawdev.tree');
  assert.equal(textOf(site[0]), '등록 사이트에서 이 플러그인 보기');

  // 제작자의 소개와 링크. 제작자의 링크는 글로만 보이고 누르는 요소가 없다
  const pub = { name: 'rawdev', bio: '<u>나무</u>를 좋아합니다', link: 'https://example.com/rawdev' };
  const shown = api.introView(row(), undefined, { publisher: pub }, back, false) as FakeNode[];
  assert.ok(hasTextNode(shown, '<u>나무</u>를 좋아합니다'));
  assert.ok(hasTextNode(shown, 'https://example.com/rawdev'));
  assert.match(textOf(shown), /제작자의 소개: <u>나무<\/u>를 좋아합니다/);
  assert.match(textOf(shown), /제작자의 링크: https:\/\/example\.com\/rawdev/);
  assert.deepEqual(linksOf(shown).map((n) => n.props.href), [PAGE], '제작자의 링크는 링크 요소가 아니다');
  for (const n of walk(shown)) {
    if (n.tag === 'a' || n.tag === 'button') continue;
    for (const k of ['href', 'target', 'rel', 'on']) assert.equal(n.props[k], undefined, `${n.tag} 에 ${k} 가 없다`);
  }
  assert.doesNotMatch(textOf(api.introView(row(), undefined, { publisher: null }, back, false)), /제작자의 (소개|링크)|읽는 중/, '사이트가 주지 않으면 계정 줄만 남는다');

  // 공식과 확인 안 됨
  const officialNodes = api.introView(row({ package: 'aic.tree', maker: { kind: 'official' }, page: 'https://aic.aiakiv.net/plugins/aic.tree' }), undefined, { publisher: null }, back, false) as FakeNode[];
  const official = textOf(officialNodes);
  assert.match(official, /AIC 공식 플러그인/);
  assert.doesNotMatch(official, /올린 사람이 쓴 글/);
  assert.deepEqual(linksOf(officialNodes).map((n) => n.props.href), ['https://aic.aiakiv.net/plugins/aic.tree'], '공식 플러그인도 사이트 링크가 있다');
  const unverifiedNodes = api.introView(row({ maker: { kind: 'unverified', account: 'rawdev' } }), undefined, { publisher: null }, back, false) as FakeNode[];
  const unverified = textOf(unverifiedNodes);
  assert.match(unverified, /만든 곳을 확인할 수 없음 \(id 의 앞부분: rawdev\)/);
  assert.match(unverified, /올린 사람이 쓴 글/);
  assert.deepEqual(linksOf(unverifiedNodes), [], '만든 곳을 확인할 수 없는 것은 page 가 와도 링크를 달지 않는다');
  for (const page of [undefined, 'javascript:alert(1)', 'data:text/html,x', '//aic.aiakiv.net/plugins/x']) {
    assert.deepEqual(linksOf(api.introView(row({ page }), undefined, { publisher: null }, back, false) as FakeNode[]), [], `page 가 ${String(page)} 면 링크가 없다`);
  }
  assert.match(textOf(api.introView(row({ about: undefined, examples: undefined, license: undefined }), undefined, { publisher: null }, back, false)), /라이선스를 적지 않았습니다[\s\S]*소개 글이 없습니다/);

  // 목록의 짧은 글
  assert.equal(api.makerLabel({ kind: 'official' }), '공식');
  assert.equal(api.makerLabel({ kind: 'account', account: 'rawdev', registry: 'x' }), 'rawdev 올림');
  assert.equal(api.makerLabel({ kind: 'unverified', account: 'rawdev' }), '확인 안 됨');
  assert.equal(api.aboutLine('첫 문장입니다. 둘째 문장입니다.'), '첫 문장입니다.');
  const cut = api.aboutLine('가'.repeat(120));
  assert.equal([...cut].length, 81, '80자와 줄임표');
  assert.ok(cut.endsWith('…'));
});

test('화면: 알림으로 막은 플러그인의 [소개] 는 만든 곳과 알림만 보이고 올린 사람의 소개, 예, 제작자의 소개를 보이지 않는다', () => {
  const api = introApi();
  const pub = { name: 'rawdev', bio: '제작자 소개', link: 'https://example.com/rawdev' };
  for (const [p, a] of [
    [row({ blocked: true, about: undefined, examples: undefined }), { id: 'rawdev.tree', blocked: true }],
    [row(), { id: 'rawdev.tree', blocked: true }],
    [row({ blocked: true }), undefined],
  ] as const) {
    const nodes = api.introView(p, a, { publisher: pub }, () => undefined, false) as FakeNode[];
    const text = textOf(nodes);
    assert.match(text, /등록 사이트 계정 rawdev 이 올림/);
    assert.match(text, /올린 사람이 쓴 소개와 예를 보이지 않습니다/);
    assert.deepEqual(linksOf(nodes), [], '알림으로 막은 플러그인에는 사이트 링크가 없다');
    assert.match(text, a ? /긴급 제거: 알림 한 줄/ : /등록 사이트의 알림으로 막은 플러그인입니다/);
    for (const hidden of ['나무 화면입니다', '나무를 그려 줘', '제작자 소개', 'example.com']) assert.equal(text.includes(hidden), false, `${hidden} 를 보이지 않는다`);
  }
});

test('화면: 영어 화면의 [소개] 는 새 글이 모두 사전에 있고 플러그인의 글은 그대로다', () => {
  const dict = englishDictionary();
  assert.ok(dict['소개']);
  const api = introApi('en');
  const pub = { name: 'rawdev', bio: '나무를 좋아합니다', link: 'https://example.com/rawdev' };
  const text = [
    textOf(api.introView(row(), undefined, { publisher: undefined }, () => undefined, false)),
    textOf(api.introView(row(), undefined, { publisher: pub }, () => undefined, false)),
    textOf(api.introView(row({ maker: { kind: 'official' } }), undefined, { publisher: null }, () => undefined, false)),
    textOf(api.introView(row({ maker: { kind: 'unverified', account: 'rawdev' }, license: undefined, about: undefined }), undefined, { publisher: null }, () => undefined, false)),
    textOf(api.introView(row({ blocked: true }), undefined, { publisher: null }, () => undefined, false)),
    api.makerLabel({ kind: 'official' }),
    api.makerLabel({ kind: 'account', account: 'rawdev' }),
    api.makerLabel({ kind: 'unverified', account: 'rawdev' }),
  ].join('\n');
  assert.match(text, /Published by the registry site account rawdev \(https:\/\/aic\.aiakiv\.net\)/);
  assert.match(text, /Official AIC plugin/);
  assert.match(text, /Maker cannot be verified \(first part of the id: rawdev\)/);
  assert.match(text, /About the maker: 나무를 좋아합니다/);
  assert.match(text, /Maker's link: https:\/\/example\.com\/rawdev/);
  assert.match(text, /View this plugin on the registry site/);
  assert.match(text, /나무 화면입니다/, '플러그인의 글은 그대로다');
  // 사전에 없어 한국어로 남은 화면 글이 없다(플러그인과 제작자의 글은 한국어 그대로다)
  const leftover = text
    .split('\n')
    .filter((l) => /[가-힣]/.test(l))
    .filter((l) => !/나무|둘째|같은 문단|뿌리와|가리지/.test(l));
  assert.deepEqual(leftover, []);
});

// ---- 화면: 설치 전 확인 안내(registry.md 6절, rawdev 2026-12-02) ----
// 플러그인 창의 설치 확인 화면(renderPlugins 의 pending)을 vm 으로 그린다. 복사 버튼은 실제 copyRow 를 쓴다.
const PLUGIN_WINDOW = slice('function planView(plan)', "document.getElementById('pluginsOpen')");
const COPY_ROW = slice('/** 글을 복사한다.', 'function renderGuide()');
function installApi(language: 'ko' | 'en' = 'ko') {
  const base = language === 'ko' ? koreanHost() : (() => {
    const { t, tIn, fillText, dateLocale, LANGUAGE_NAMES } = hostLang('en');
    return { t, tIn, fillText, dateLocale, LANGUAGE_NAMES, lang: 'en' };
  })();
  const body = {
    children: [] as unknown[],
    replaceChildren(...nodes: unknown[]) {
      this.children = nodes;
    },
  };
  const env = vm.createContext({ ...base, h: fakeH, button: fakeButton, pluginBody: body, pluginState: null, confirmPlugin: () => undefined });
  vm.runInContext(`${COPY_ROW}\n${PLUGIN_WINDOW}\nthis.render = (s) => { pluginState = s; renderPlugins(); return pluginBody.children; };`, env);
  return (env as unknown as { render: (s: unknown) => FakeNode[] }).render;
}
const SITE = 'https://aic.aiakiv.net';
const planItem = (id: string, maker: unknown, over: Record<string, unknown> = {}) => ({ id, to: { version: '1.0.0' }, direct: true, maker, ...over });
const planOf = (items: unknown[], problems: string[] = []) => ({ items, problems, warnings: [], notes: [] });
const pending = (plan: unknown, kind = 'install', target = 'rawdev.window') => ({ pending: { kind, target, plan }, busy: '', error: '' });
const noticeOf = (nodes: FakeNode[]) => nodes.find((n) => n.props['data-install-notice'] !== undefined);
const buttonLabels = (n: FakeNode | FakeNode[]) => walk(n).filter((x) => x.tag === 'button').map((x) => textOf(x));

test('화면: 설치 확인 화면은 공식이 아닌 플러그인(의존 포함)을 새로 들이면 [설치하기] 위에 만든 곳, 안내, 검토 명령과 [복사] 를 보인다. 공식인 것은 넣지 않는다', () => {
  const render = installApi();
  const plan = planOf([
    planItem('aic.base', { kind: 'official' }, { direct: false }),
    planItem('other.dep', { kind: 'account', account: 'other', registry: SITE }, { direct: false, to: { version: '1.2.0' } }),
    planItem('rawdev.window', { kind: 'account', account: 'rawdev', registry: SITE }),
  ]);
  const nodes = render(pending(plan));
  assert.deepEqual(nodes.map((n) => n.tag), ['h2', 'ul', 'section', 'div'], '제목, 할 일, 안내, 버튼 차례다');
  const notice = noticeOf(nodes)!;
  assert.equal(nodes.indexOf(notice), 2, '안내는 [설치하기] 위에 있다');
  assert.deepEqual(buttonLabels(nodes[3]), ['설치하기', '돌아가기']);
  const text = textOf(notice);
  assert.match(text, /설치하기 전에 확인해 주세요/);
  assert.ok(hasTextNode([notice], 'other.dep: AIC 가 아니라 등록 사이트 계정 other 이 만든 플러그인입니다.'), '의존으로 들어오는 것도 안내한다');
  assert.ok(hasTextNode([notice], 'rawdev.window: AIC 가 아니라 등록 사이트 계정 rawdev 이 만든 플러그인입니다.'));
  assert.match(text, /플러그인의 코드는 인터넷에 닿지 못하지만, 플러그인이 AI 에게 주는 글은 AI 에게 무엇을 하라고 할 수 있습니다\./);
  assert.match(text, /aic plugin guide 의 10절/);
  assert.match(text, /브라우저 확장이나 다른 프로그램을 설치하라고 하거나, AI 에게 파일을 보내거나 주소를 열거나 다른 도구를 쓰라고 하면 설치하지 마세요\./);
  assert.equal(text.includes('aic.base'), false, '공식인 의존은 넣지 않는다');
  // 플러그인마다 고칠 수 없는 칸의 검토 명령과 [복사]. 명령은 계획이 고른 그 버전이다
  const fields = walk(notice).filter((n) => n.tag === 'input');
  assert.deepEqual(fields.map((f) => [f.props.value, f.props.readonly, f.props['data-install-inspect']]), [
    ['aic plugin inspect other.dep@1.2.0', true, 'other.dep'],
    ['aic plugin inspect rawdev.window@1.0.0', true, 'rawdev.window'],
  ]);
  const copies = walk(notice).filter((n) => n.tag === 'button');
  assert.deepEqual(copies.map((b) => [textOf(b), b.props['aria-label']]), [
    ['복사', 'other.dep 검토 명령 복사'],
    ['복사', 'rawdev.window 검토 명령 복사'],
  ]);
  assert.doesNotMatch(textOf(nodes), /[—·]|단추/);

  // [맞추기] 도 같다
  const sync = render(pending(plan, 'sync', '0123456789abcdef'));
  assert.ok(noticeOf(sync));
  assert.deepEqual(buttonLabels(sync[sync.length - 1]), ['맞추기', '돌아가기']);
});

test('화면: 공식만 들이거나, 이미 있는 것을 바꾸거나, 하지 않는 계획이면 안내가 없다. 확인되지 않은 것은 그렇다고 적는다', () => {
  const render = installApi();
  const official = render(pending(planOf([planItem('aic.tree', { kind: 'official' })]), 'install', 'aic.tree'));
  assert.deepEqual(official.map((n) => n.tag), ['h2', 'ul', 'div']);
  assert.equal(noticeOf(official), undefined);
  assert.deepEqual(buttonLabels(official), ['설치하기', '돌아가기']);
  assert.equal(walk(official).some((n) => n.tag === 'input'), false, '검토 명령과 [복사] 가 없다');

  const update = render(pending(planOf([planItem('rawdev.window', { kind: 'account', account: 'rawdev', registry: SITE }, { from: '0.9.0' })])));
  assert.equal(noticeOf(update), undefined, '이미 있는 것을 바꾸는 항목은 안내하지 않는다');

  const refused = render(pending(planOf([planItem('rawdev.window', { kind: 'account', account: 'rawdev', registry: SITE })], ['문제'])));
  assert.equal(noticeOf(refused), undefined, '하지 않는 계획에는 안내가 없다');
  assert.deepEqual(buttonLabels(refused), ['돌아가기']);

  const unverified = noticeOf(render(pending(planOf([planItem('other.x', { kind: 'unverified', account: 'other' }), planItem('aic.fake', { kind: 'unverified', account: 'aic' })]))))!;
  assert.ok(hasTextNode([unverified], 'other.x: AIC 가 아니라 확인되지 않은 사람이 만든 플러그인입니다.'));
  assert.ok(hasTextNode([unverified], 'aic.fake: 등록 사이트에서 받지 않아 AIC 가 만들었는지 확인할 수 없습니다.'));
});

test('화면: 영어 화면의 설치 전 확인 안내는 모두 사전에 있다', () => {
  const render = installApi('en');
  const nodes = render(pending(planOf([
    planItem('rawdev.window', { kind: 'account', account: 'rawdev', registry: SITE }),
    planItem('other.x', { kind: 'unverified', account: 'other' }, { direct: false }),
    planItem('aic.fake', { kind: 'unverified', account: 'aic' }, { direct: false }),
  ])));
  const text = textOf(nodes) + walk(nodes).map((n) => String(n.props['aria-label'] ?? '')).join('\n');
  assert.match(text, /Check before installing/);
  assert.match(text, /rawdev\.window is made by the registry site account rawdev, not by AIC\./);
  assert.match(text, /other\.x is made by an unverified maker, not by AIC\./);
  assert.match(text, /aic\.fake was not downloaded from the registry site, so it cannot be confirmed as made by AIC\./);
  assert.match(text, /Copy Review command for rawdev\.window/);
  assert.doesNotMatch(text, /[가-힣]/, '사전에 없어 한국어로 남은 글이 없다');
});
