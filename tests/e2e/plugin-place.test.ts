// 저장소에 적힌 플러그인의 곳(plugin-source-updates 4절)을 두 데이터 폴더로 본다. 두 컴퓨터가 같은 SQLite 저장소를 쓴다. 첫 컴퓨터는 목록 파일에서
// 설치한 플러그인(rawdev.listed)으로 작업을 만든 저장소로 코어를 켜고, 켤 때 그 곳과 sha256 을 저장소에 채운다. 둘째 컴퓨터는 이 컴퓨터의 등록
// 사이트에 적힌 것과 곳이 적히지 않은 것만 받고(가짜 pluginSource), 목록 파일, 다른 등록 사이트(회사 안의 http 주소), 파일에 적힌 것은 받지 않고
// 곳과 명령을 알린다(코어의 출력, aic status 의 pluginNotes, 화면의 저장소 알림, AI 의 start_work 와 열리지 않는 작업의 알림). 사람이 그 명령으로
// 설치한 뒤에는 알림이 없고, 설치 기록의 sha256 이 저장소의 것과 다르면 알린다. 등록 사이트는 가짜이고 목록 파일과 회사 주소에는 닿지 않는다.
// 저장소의 목록에 있어도 작업에 남은 화면이 쓰지 않는 플러그인(지운 화면, 작업 목록에 없는 작업)은 켤 때와 나중에 연 저장소에서 받지 않고 알리지 않는다.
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
import Database from 'better-sqlite3';
import type { OperationOk } from '@aic/protocol';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { PLUGIN_NOTES_NOTE } from '../../packages/core/src/mcp/mcp.ts';
import type { PluginSource } from '../../packages/core/src/registry/source.ts';
import { startCore, type RunningCore } from '../../packages/core/src/start.ts';
import { runner } from '../conformance/helpers.ts';

// 켤 때의 새 버전 확인이 목록 파일 주소에 묻지 않게 끈다(npm test 도 끈다, tests/test-env.mjs)
process.env.AIC_NO_UPDATE_CHECK = '1';

const here = path.dirname(fileURLToPath(import.meta.url));
const packages = path.resolve(here, '../../packages');
const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-place-e2e-'));
  temps.push(d);
  return d;
};

// ---- 두 컴퓨터가 쓰는 등록 사이트(가짜). 무엇을 물어도 없다고 답하고 받은 요청을 남긴다 ----
const hits: string[] = [];
const site = http.createServer((req, res) => {
  hits.push(req.url ?? '');
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { code: 'not_found', message: 'none' } }));
});
await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
const home = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
after(() => {
  site.close();
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const treeManifest = JSON.parse(fs.readFileSync(path.join(packages, 'plugin-tree', 'manifest.json'), 'utf8'));
const V = treeManifest.version as string;
const INDEX = 'https://example.test/plugins.json';
const COMPANY = 'http://registry.example.test:8089';
const SHA = 'e'.repeat(64);

/** plugin-tree 의 빌드를 다른 id 와 버전으로 복사한다(updates.test.ts 와 같은 방법). */
function copyTree(to: string, id: string, version: string = V): string {
  fs.mkdirSync(path.join(to, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(to, 'ui'), { recursive: true });
  fs.copyFileSync(path.join(packages, 'plugin-tree', treeManifest.logic), path.join(to, treeManifest.logic));
  for (const f of ['index.html', 'icon.svg']) fs.copyFileSync(path.join(packages, 'plugin-tree', 'ui', f), path.join(to, 'ui', f));
  fs.writeFileSync(path.join(to, 'manifest.json'), JSON.stringify({ ...treeManifest, id, version, title: `${id} 화면`, manual: undefined, samples: undefined }));
  return fs.readFileSync(path.join(to, treeManifest.logic), 'utf8');
}

/** 다른 컴퓨터에 있는 플러그인들. 그 id 와 버전으로 복사해 올린다. 시험의 데이터 폴더에는 넣지 않는다. */
function otherPlugins(list: Array<[id: string, version: string]>): Map<string, LoadedPlugin> {
  const dir = tmp();
  const out = new Map<string, LoadedPlugin>();
  for (const [id, version] of list) {
    copyTree(path.join(dir, `plugin-${id}`), id, version);
    out.set(id, runner.load(path.join(dir, `plugin-${id}`)));
  }
  return out;
}

/** 작업에 그 플러그인의 화면을 더한 뒤 사람이 지운다(032 41절). 지운 화면의 id 를 돌려준다. */
async function removedScreen(engine: Engine, documentId: string, plugin: string): Promise<string> {
  const latest = async () => (await engine.storage.transaction(documentId, (tx) => tx.latestRevision()))!;
  const added = await engine.addInstance({ documentId, participant: AI_ID }, { requestId: `add-${plugin}`, base: await latest(), package: plugin });
  assert.equal(added.ok, true, JSON.stringify(added));
  const instance = (added as OperationOk & { instance: string }).instance;
  const removed = await engine.setInstanceActive({ documentId, participant: HUMAN_ID }, { requestId: `remove-${plugin}`, base: await latest(), instance, active: false });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  return instance;
}

/** 이 등록 사이트를 쓰는 데이터 폴더. */
function dataFolder(): string {
  const data = tmp();
  fs.mkdirSync(path.join(data, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify({ url: home, logins: {} }));
  return data;
}

/** 목록 파일에서 설치한 rawdev.listed 와 그 설치 기록. sha256 은 묶음 파일의 것이다. */
function installListed(data: string, sha256: string): void {
  const plugins = path.join(data, 'plugins');
  const logic = copyTree(path.join(plugins, 'plugin-rawdev.listed'), 'rawdev.listed');
  const digest = createHash('sha256').update(logic).digest('hex');
  const rec = { id: 'rawdev.listed', version: V, sha256, digest, source: `https://example.test/rawdev.listed-${V}.aicplugin`, index: INDEX, direct: true, installedAt: '2026-12-08T00:00:00.000Z' };
  fs.writeFileSync(path.join(plugins, 'installed.json'), JSON.stringify({ plugins: { 'rawdev.listed': rec } }));
}

/** 받으라는 플러그인을 남기고 받지 못한다고 답하는 곳. */
function askedSource(asked: string[]): PluginSource {
  return {
    label: 'test site',
    async install(_env, id, version) {
      asked.push(`${id} ${version}`);
      throw new Error('This test does not download');
    },
  };
}

async function boot(data: string, db: string, asked: string[], lines: string[]): Promise<RunningCore> {
  return startCore({ port: 0, data, db, registry: home, language: 'ko', pluginDirs: [path.join(data, 'plugins')], pluginSource: askedSource(asked), log: (l) => lines.push(l), error: (l) => lines.push(l) });
}

/** AI 키로 MCP 에 붙어 start_work 를 부른다. */
async function startWork(core: RunningCore): Promise<Record<string, any>> {
  const client = new Client({ name: 'plugin-place-test', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.keys.ai}` } } }));
  try {
    const r = (await client.callTool({ name: 'start_work', arguments: { client: 'other' } })) as { isError?: boolean; content: { text: string }[] };
    assert.notEqual(r.isError, true, r.content[0]?.text);
    return JSON.parse(r.content[0].text) as Record<string, any>;
  } finally {
    await client.close();
  }
}

/** 화면의 저장소 알림. name 을 빼면 기본 저장소의 것이다. */
async function storageNotes(core: RunningCore, name?: string): Promise<unknown[]> {
  const res = await fetch(`${core.url}/api/storages`, { headers: { authorization: `Bearer ${core.keys.human}` } });
  const body = (await res.json()) as { storages: Array<{ name: string; noteItems: unknown[] }> };
  const s = name === undefined ? body.storages[0] : body.storages.find((x) => x.name === name);
  assert.ok(s, `storage ${name}`);
  return s.noteItems;
}

test('다른 컴퓨터는 이 컴퓨터의 등록 사이트에 적힌 것과 곳이 없는 것만 받고, 다른 곳에 적힌 것은 곳과 명령을 알린다. 설치하면 알림이 없고 sha256 이 다르면 알린다', { timeout: 120_000 }, async () => {
  const shared = tmp();
  const db = `sqlite:${path.join(shared, 'aic.sqlite')}`;

  // 첫 컴퓨터: 목록 파일에서 설치한 rawdev.listed 로 작업을 만든다. 이 기능 앞의 코어처럼 곳 없이 적힌다
  const first = dataFolder();
  installListed(first, SHA);
  const made = await openStorage(db);
  try {
    await new Auth(made).ensureDefaults();
    const listed = runner.load(path.join(first, 'plugins', 'plugin-rawdev.listed'));
    await new Engine(made, runner, new Map([[listed.manifest.id, listed]])).createDocument({ participant: AI_ID }, { title: '목록 파일의 플러그인', plugin: 'rawdev.listed' });
    assert.deepEqual(await made.storagePlugins(), [{ plugin: 'rawdev.listed', version: V }]);
  } finally {
    await made.close();
  }
  const firstAsked: string[] = [];
  const a = await boot(first, db, firstAsked, []);
  try {
    assert.deepEqual(firstAsked, []);
    assert.deepEqual(a.pluginNotes(), [], '설치 기록과 같은 묶음이면 알림이 없다');
  } finally {
    await a.close();
  }

  // 켤 때 설치 기록으로 곳과 sha256 을 채웠다. 다른 사람들이 다른 플러그인으로 작업을 만들고 그 곳을 적는다: 이 컴퓨터들의 등록 사이트(끝의 / 는
  // 같은 사이트), 회사 안의 http 등록 사이트, 다른 컴퓨터의 파일, 곳이 적히지 않은 옛 줄. 받기와 알림은 작업에 남은 화면이 쓰는 것만이다
  const place = (kind: string, address: string, version: string) => JSON.stringify({ kind, address, sha256: SHA, version });
  const check = await openStorage(db);
  try {
    assert.deepEqual(await check.storagePlugins(), [{ plugin: 'rawdev.listed', version: V, place: { kind: 'index', address: INDEX, sha256: SHA, version: V } }]);
    const others = otherPlugins([['rawdev.home', '1.0.0'], ['acme.private', '1.2.0'], ['rawdev.filed', '0.1.0'], ['rawdev.old', '2.0.0']]);
    const engine = new Engine(check, runner, others);
    for (const id of others.keys()) await engine.createDocument({ participant: AI_ID }, { title: `${id} 의 작업`, plugin: id });
    await check.appendTables(async (t) => {
      await t.notePlugin('rawdev.home', '1.0.0', place('registry', `${home}/`, '1.0.0'));
      await t.notePlugin('acme.private', '1.2.0', place('registry', COMPANY, '1.2.0'));
      await t.notePlugin('rawdev.filed', '0.1.0', place('file', 'C:/plugins/filed.aicplugin', '0.1.0'));
      await t.notePlugin('rawdev.old', '2.0.0', null);
    });
  } finally {
    await check.close();
  }

  // 둘째 컴퓨터: 아무 플러그인도 설치하지 않았다
  const second = dataFolder();
  const listedCommand = `aic plugin install ${INDEX} --version ${V}`;
  const listedNote = `Plugin rawdev.listed ${V} comes from the index file ${INDEX}, not from the registry site this computer uses, so it was not downloaded automatically. Check that place, then install it with: ${listedCommand}`;
  const companyNote = `Plugin acme.private 1.2.0 comes from the registry site ${COMPANY}, not from the registry site this computer uses, so it was not downloaded automatically. Check that place, then install it with: aic plugin install acme.private@1.2.0 --registry ${COMPANY}`;
  const fileNote = 'Plugin rawdev.filed 0.1.0 was installed from a file on another computer (C:/plugins/filed.aicplugin), so it cannot be downloaded. To use its screens, get that package file and install it with aic plugin install <file>';
  const unavailable = (id: string, v: string) => `Could not download plugin ${id} ${v}, so its screens cannot be used`;
  const asked: string[] = [];
  const lines: string[] = [];
  const b = await boot(second, db, asked, lines);
  try {
    assert.deepEqual(asked.sort(), ['rawdev.home 1.0.0', 'rawdev.old 2.0.0'], '이 컴퓨터의 등록 사이트에 적힌 것과 곳이 없는 것만 받으려 한다');
    assert.ok(!hits.some((h) => /listed|private|filed/.test(h)), hits.join(', '));
    // aic status 가 보이는 알림(run.json)
    assert.deepEqual(b.pluginNotes(), [companyNote, fileNote, unavailable('rawdev.home', '1.0.0'), listedNote, unavailable('rawdev.old', '2.0.0')]);
    // 코어의 출력
    for (const note of [listedNote, companyNote, fileNote]) assert.ok(lines.includes(note), note);
    // 열리지 않는 작업의 알림은 등록 사이트의 id 가 아니라 적힌 곳의 명령이다(AI 의 describe_document 도 이 글이다)
    const hint = `The storage records that rawdev.listed ${V} comes from the index file ${INDEX}, which this computer does not download from automatically. Tell the person once that they can check it and install it with ${listedCommand}. Do not run the command yourself`;
    await b.worksChecked;
    assert.ok(lines.some((l) => l.startsWith('Work that does not open: ') && l.includes(hint)), lines.join('\n'));
    // 화면의 저장소 알림
    assert.deepEqual(await storageNotes(b), [
      { kind: 'plugin_elsewhere', plugin: 'acme.private', version: '1.2.0', address: COMPANY, command: `aic plugin install acme.private@1.2.0 --registry ${COMPANY}` },
      { kind: 'plugin_from_file', plugin: 'rawdev.filed', version: '0.1.0', address: 'C:/plugins/filed.aicplugin' },
      { kind: 'plugin_unavailable', plugin: 'rawdev.home', version: '1.0.0' },
      { kind: 'plugin_elsewhere', plugin: 'rawdev.listed', version: V, address: INDEX, command: listedCommand },
      { kind: 'plugin_unavailable', plugin: 'rawdev.old', version: '2.0.0' },
    ]);
    // AI 의 start_work 는 받지 않은 것의 곳과 명령만 싣는다
    const answer = await startWork(b);
    assert.deepEqual(answer.plugin_notes, { lines: [companyNote, fileNote, listedNote], note: PLUGIN_NOTES_NOTE });
  } finally {
    await b.close();
  }

  // 사람이 그 명령으로 설치했다: 알림이 없고 저장소의 곳은 그대로다
  installListed(second, SHA);
  const again: string[] = [];
  const c = await boot(second, db, again, []);
  try {
    assert.deepEqual(c.pluginNotes(), [companyNote, fileNote, unavailable('rawdev.home', '1.0.0'), unavailable('rawdev.old', '2.0.0')]);
    assert.equal((await startWork(c)).plugin_notes.lines.includes(listedNote), false);
  } finally {
    await c.close();
  }

  // 같은 버전인데 설치한 묶음의 sha256 이 저장소의 것과 다르다: 알리기만 하고 플러그인은 올라온다
  installListed(second, 'd'.repeat(64));
  const lines2: string[] = [];
  const d = await boot(second, db, [], lines2);
  try {
    const differs = `Plugin rawdev.listed ${V} on this computer is not the package recorded in the storage (the sha256 differs). The maker may have rebuilt the same version, or the package was changed. Check it before using it`;
    assert.ok(d.pluginNotes().includes(differs), d.pluginNotes().join('\n'));
    assert.ok((await startWork(d)).plugin_notes.lines.includes(differs));
    assert.ok(lines2.some((l) => l.startsWith('Plugins: ') && l.includes(`rawdev.listed ${V} (installed)`)), lines2.join('\n'));
  } finally {
    await d.close();
  }
  const last = await openStorage(db);
  try {
    assert.equal((await last.storagePlugins()).find((p) => p.plugin === 'rawdev.listed')?.place?.sha256, SHA, '다른 컴퓨터의 묶음으로 저장소의 곳을 덮지 않는다');
  } finally {
    await last.close();
  }
});

test('저장소의 목록에 있어도 작업에 남은 화면이 쓰지 않는 플러그인(지운 화면, 작업 목록에 없는 작업)은 받지 않고 알리지 않는다. 남은 화면이 쓰는 것은 그 저장소에만 알리고, 나중에 연 저장소도 같으며, 되살리면 다음에 켤 때 받는다', { timeout: 120_000 }, async () => {
  const plugins = otherPlugins([['acme.live', '1.0.0'], ['acme.private', '1.0.0'], ['test.removed', '1.0.0'], ['test.away', '1.0.0'], ['test.gone', '1.0.0'], ['test.later', '1.0.0']]);
  const indexPlace = (address: string) => JSON.stringify({ kind: 'index', address, sha256: SHA, version: '1.0.0' });
  const ai = { participant: AI_ID };
  /** 그 폴더에 저장소를 만들고 다른 컴퓨터처럼 작업을 만든다. */
  async function fill(folder: string, make: (engine: Engine) => Promise<void>): Promise<void> {
    fs.mkdirSync(folder, { recursive: true });
    const s = await openStorage(`sqlite:${path.join(folder, 'aic.sqlite')}`);
    try {
      await new Auth(s).ensureDefaults();
      await make(new Engine(s, runner, plugins));
    } finally {
      await s.close();
    }
  }

  // 기본 저장소: acme.live 의 남은 화면, 지운 화면 셋(acme.private, test.removed, test.away), 작업 목록에서 빠질 test.gone 의 작업. test.away 와
  // test.gone 의 줄에는 다른 곳(목록 파일)이 적혀 있어 남은 화면이 쓰면 곳과 명령을 알릴 것이다
  const shared = tmp();
  let restore = { doc: '', instance: '' };
  let gone = '';
  await fill(shared, async (engine) => {
    const w = await engine.createDocument(ai, { title: '남은 화면', plugin: 'acme.live' });
    await removedScreen(engine, w.documentId, 'acme.private');
    restore = { doc: w.documentId, instance: await removedScreen(engine, w.documentId, 'test.removed') };
    await removedScreen(engine, w.documentId, 'test.away');
    gone = (await engine.createDocument(ai, { title: '빠질 작업', plugin: 'test.gone' })).documentId;
    await engine.storage.appendTables(async (t) => {
      await t.notePlugin('test.away', '1.0.0', indexPlace('https://example.test/away.json'));
      await t.notePlugin('test.gone', '1.0.0', indexPlace('https://example.test/gone.json'));
    });
    assert.deepEqual((await engine.storage.storagePlugins()).map((p) => p.plugin), ['acme.live', 'acme.private', 'test.away', 'test.gone', 'test.removed']);
  });
  // 작업 목록에서 빠진 작업(AIC 밖에서 지운 것). 그 작업의 record 와 저장소의 줄은 남는다
  const raw = new Database(path.join(shared, 'aic.sqlite'));
  raw.prepare('DELETE FROM documents WHERE id = ?').run(gone);
  raw.close();
  // 둘째 저장소(extra)는 acme.private 의 남은 화면이 있다. 셋째 저장소(later)는 켤 때 폴더가 없고, 켠 뒤에 생겨 다시 연다
  const extra = tmp();
  await fill(extra, async (engine) => {
    await engine.createDocument(ai, { title: '둘째 저장소의 작업', plugin: 'acme.private' });
  });
  const later = path.join(tmp(), 'later');
  const data = dataFolder();
  fs.writeFileSync(path.join(data, 'storages.json'), JSON.stringify({ storages: [{ name: 'extra', kind: 'sqlite', folder: extra, prefix: 's1' }, { name: 'later', kind: 'sqlite', folder: later, prefix: 's2' }], prefixes: {} }));
  const db = `sqlite:${path.join(shared, 'aic.sqlite')}`;
  const unavailable = (plugin: string) => ({ kind: 'plugin_unavailable', plugin, version: '1.0.0' });
  const unavailableText = (plugin: string) => `Could not download plugin ${plugin} 1.0.0, so its screens cannot be used`;
  const triedLines = (lines: string[]) => lines.filter((l) => l.startsWith('Could not download plugin')).map((l) => l.split(',')[0]).sort();

  const asked: string[] = [];
  const lines: string[] = [];
  const a = await boot(data, db, asked, lines);
  try {
    assert.deepEqual(asked.sort(), ['acme.live 1.0.0', 'acme.private 1.0.0'], '지운 화면과 작업 목록에 없는 작업만 쓰는 플러그인은 받으려 하지 않는다');
    assert.deepEqual(triedLines(lines), ['Could not download plugin acme.live 1.0.0', 'Could not download plugin acme.private 1.0.0']);
    assert.ok(!lines.some((l) => l.includes('gone.json')), '작업 목록에 없는 작업의 플러그인은 곳과 명령도 알리지 않는다');
    // 지운 화면만 쓰는 test.away 도 곳과 명령을 알리지 않는다. 다만 그 지운 화면의 인스턴스 알림(열리지 않는 작업의 줄)은 이 컴퓨터의 등록
    // 사이트의 id 가 아니라 적힌 곳의 명령이다
    assert.ok(!lines.some((l) => l.includes('away.json') && !l.startsWith('Work that does not open: ')), lines.join('\n'));
    const awayHint = 'The storage records that test.away 1.0.0 comes from the index file https://example.test/away.json';
    await a.worksChecked;
    assert.ok(lines.some((l) => l.startsWith('Work that does not open: ') && l.includes(awayHint)), lines.join('\n'));
    // acme.private 는 둘째 저장소의 남은 화면이 쓴다. 기본 저장소에는 지운 화면만 있으므로 알리지 않는다
    assert.deepEqual(await storageNotes(a), [unavailable('acme.live')]);
    assert.deepEqual(await storageNotes(a, 'extra'), [unavailable('acme.private')]);
    assert.deepEqual(a.pluginNotes(), [unavailableText('acme.live'), unavailableText('acme.private')]);
    assert.equal((await startWork(a)).plugin_notes, undefined);

    // 셋째 저장소가 생겨 사람이 다시 연다: test.later 의 남은 화면과 test.removed 의 지운 화면이 있다
    await fill(later, async (engine) => {
      const w = await engine.createDocument(ai, { title: '나중의 작업', plugin: 'test.later' });
      await removedScreen(engine, w.documentId, 'test.removed');
    });
    asked.length = 0;
    const res = await fetch(`${a.url}/api/storages/later/reopen`, { method: 'POST', headers: { authorization: `Bearer ${a.keys.human}`, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 200, await res.text());
    assert.deepEqual(asked, ['test.later 1.0.0'], '나중에 연 저장소도 지운 화면의 플러그인은 받으려 하지 않는다');
    assert.deepEqual(await storageNotes(a, 'later'), [unavailable('test.later')]);
  } finally {
    await a.close();
  }

  // 사람이 기본 저장소의 지운 화면(test.removed)을 되살렸다. 다음에 켤 때 지금처럼 받으려 하고 알린다
  const s = await openStorage(db);
  try {
    const engine = new Engine(s, runner, plugins);
    const base = (await s.transaction(restore.doc, (tx) => tx.latestRevision()))!;
    const back = await engine.setInstanceActive({ documentId: restore.doc, participant: HUMAN_ID }, { requestId: 'restore', base, instance: restore.instance, active: true });
    assert.equal(back.ok, true, JSON.stringify(back));
  } finally {
    await s.close();
  }
  const again: string[] = [];
  const b = await boot(data, db, again, []);
  try {
    assert.deepEqual(again.sort(), ['acme.live 1.0.0', 'acme.private 1.0.0', 'test.later 1.0.0', 'test.removed 1.0.0']);
    assert.deepEqual(await storageNotes(b), [unavailable('acme.live'), unavailable('test.removed')]);
    assert.deepEqual(await storageNotes(b, 'later'), [unavailable('test.later')], '셋째 저장소에서는 test.removed 가 지운 화면이라 알리지 않는다');
  } finally {
    await b.close();
  }
});

test('게시 전에 폴더에서 설치해 적힌 곳은 같은 버전을 등록 사이트에서 설치하고 켜면 사이트의 곳으로 바뀌고 알림이 없다. 다시 폴더에서 설치하면 알리고 사이트의 곳은 남는다', { timeout: 120_000 }, async () => {
  const db = `sqlite:${path.join(tmp(), 'aic.sqlite')}`;
  const data = dataFolder();
  const DEV = 'd'.repeat(64);
  /** 설치 기록을 폴더에서 설치한 것이나 사이트에서 받은 것으로 바꾼다. */
  const installed = (from: 'folder' | 'site', sha256: string) => {
    installListed(data, sha256);
    const file = path.join(data, 'plugins', 'installed.json');
    const all = JSON.parse(fs.readFileSync(file, 'utf8')) as { plugins: Record<string, Record<string, unknown>> };
    const { index: _index, ...rec } = all.plugins['rawdev.listed'];
    all.plugins['rawdev.listed'] = from === 'site' ? { ...rec, source: `${home}/files/rawdev.listed-${V}.tgz`, registry: home } : { ...rec, source: 'C:/dev/listed' };
    fs.writeFileSync(file, JSON.stringify(all));
  };
  const placeNow = async () => {
    const s = await openStorage(db);
    try {
      return (await s.storagePlugins()).find((p) => p.plugin === 'rawdev.listed')?.place;
    } finally {
      await s.close();
    }
  };
  const notes = async () => {
    const core = await boot(data, db, [], []);
    try {
      return core.pluginNotes();
    } finally {
      await core.close();
    }
  };
  installed('folder', DEV);
  const made = await openStorage(db);
  try {
    await new Auth(made).ensureDefaults();
    const listed = runner.load(path.join(data, 'plugins', 'plugin-rawdev.listed'));
    await new Engine(made, runner, new Map([[listed.manifest.id, listed]])).createDocument({ participant: AI_ID }, { title: '게시 전의 플러그인', plugin: 'rawdev.listed' });
  } finally {
    await made.close();
  }
  assert.deepEqual(await notes(), []);
  assert.deepEqual(await placeNow(), { kind: 'file', address: 'C:/dev/listed', sha256: DEV, version: V });

  installed('site', SHA);
  assert.deepEqual(await notes(), [], '바꿔 적을 것이므로 처음 켤 때도 알리지 않는다');
  const site = { kind: 'registry', address: home.replace(/\/+$/, ''), sha256: SHA, version: V };
  assert.deepEqual(await placeNow(), site);

  installed('folder', DEV);
  assert.match((await notes()).join('\n'), /the sha256 differs/);
  assert.deepEqual(await placeNow(), site);
});
