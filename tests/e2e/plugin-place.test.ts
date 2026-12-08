// 저장소에 적힌 플러그인의 곳(plugin-source-updates 4절)을 두 데이터 폴더로 본다. 두 컴퓨터가 같은 SQLite 저장소를 쓴다. 첫 컴퓨터는 목록 파일에서
// 설치한 플러그인(rawdev.listed)으로 작업을 만든 저장소로 코어를 켜고, 켤 때 그 곳과 sha256 을 저장소에 채운다. 둘째 컴퓨터는 이 컴퓨터의 등록
// 사이트에 적힌 것과 곳이 적히지 않은 것만 받고(가짜 pluginSource), 목록 파일, 다른 등록 사이트(회사 안의 http 주소), 파일에 적힌 것은 받지 않고
// 곳과 명령을 알린다(코어의 출력, aic status 의 pluginNotes, 화면의 저장소 알림, AI 의 start_work 와 열리지 않는 작업의 알림). 사람이 그 명령으로
// 설치한 뒤에는 알림이 없고, 설치 기록의 sha256 이 저장소의 것과 다르면 알린다. 등록 사이트는 가짜이고 목록 파일과 회사 주소에는 닿지 않는다.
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
import { AI_ID, Auth, Engine, openStorage } from '../../packages/core/src/index.ts';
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
const COMPANY = 'http://192.168.11.10:8089';
const SHA = 'e'.repeat(64);

/** plugin-tree 의 빌드를 다른 id 로 복사한다(updates.test.ts 와 같은 방법). */
function copyTree(to: string, id: string): string {
  fs.mkdirSync(path.join(to, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(to, 'ui'), { recursive: true });
  fs.copyFileSync(path.join(packages, 'plugin-tree', treeManifest.logic), path.join(to, treeManifest.logic));
  for (const f of ['index.html', 'icon.svg']) fs.copyFileSync(path.join(packages, 'plugin-tree', 'ui', f), path.join(to, 'ui', f));
  fs.writeFileSync(path.join(to, 'manifest.json'), JSON.stringify({ ...treeManifest, id, title: `${id} 화면`, manual: undefined, samples: undefined }));
  return fs.readFileSync(path.join(to, treeManifest.logic), 'utf8');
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

async function storageNotes(core: RunningCore): Promise<unknown[]> {
  const res = await fetch(`${core.url}/api/storages`, { headers: { authorization: `Bearer ${core.keys.human}` } });
  const body = (await res.json()) as { storages: Array<{ noteItems: unknown[] }> };
  return body.storages[0].noteItems;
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

  // 켤 때 설치 기록으로 곳과 sha256 을 채웠다. 다른 사람들이 쓴 플러그인도 적는다: 이 컴퓨터들의 등록 사이트(끝의 / 는 같은 사이트),
  // 회사 안의 http 등록 사이트, 다른 컴퓨터의 파일, 곳이 적히지 않은 옛 줄
  const place = (kind: string, address: string, version: string) => JSON.stringify({ kind, address, sha256: SHA, version });
  const check = await openStorage(db);
  try {
    assert.deepEqual(await check.storagePlugins(), [{ plugin: 'rawdev.listed', version: V, place: { kind: 'index', address: INDEX, sha256: SHA, version: V } }]);
    await check.appendTables(async (t) => {
      await t.notePlugin('rawdev.home', '1.0.0', place('registry', `${home}/`, '1.0.0'));
      await t.notePlugin('rhaon.mssql', '1.2.0', place('registry', COMPANY, '1.2.0'));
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
  const companyNote = `Plugin rhaon.mssql 1.2.0 comes from the registry site ${COMPANY}, not from the registry site this computer uses, so it was not downloaded automatically. Check that place, then install it with: aic plugin install rhaon.mssql@1.2.0 --registry ${COMPANY}`;
  const fileNote = 'Plugin rawdev.filed 0.1.0 was installed from a file on another computer (C:/plugins/filed.aicplugin), so it cannot be downloaded. To use its screens, get that package file and install it with aic plugin install <file>';
  const unavailable = (id: string, v: string) => `Could not download plugin ${id} ${v}, so its screens cannot be used`;
  const asked: string[] = [];
  const lines: string[] = [];
  const b = await boot(second, db, asked, lines);
  try {
    assert.deepEqual(asked.sort(), ['rawdev.home 1.0.0', 'rawdev.old 2.0.0'], '이 컴퓨터의 등록 사이트에 적힌 것과 곳이 없는 것만 받으려 한다');
    assert.ok(!hits.some((h) => /listed|mssql|filed/.test(h)), hits.join(', '));
    // aic status 가 보이는 알림(run.json)
    assert.deepEqual(b.pluginNotes(), [fileNote, unavailable('rawdev.home', '1.0.0'), listedNote, unavailable('rawdev.old', '2.0.0'), companyNote]);
    // 코어의 출력
    for (const note of [listedNote, companyNote, fileNote]) assert.ok(lines.includes(note), note);
    // 열리지 않는 작업의 알림은 등록 사이트의 id 가 아니라 적힌 곳의 명령이다(AI 의 describe_document 도 이 글이다)
    const hint = `The storage records that rawdev.listed ${V} comes from the index file ${INDEX}, which this computer does not download from automatically. Tell the person once that they can check it and install it with ${listedCommand}. Do not run the command yourself`;
    assert.ok(lines.some((l) => l.startsWith('Work that does not open: ') && l.includes(hint)), lines.join('\n'));
    // 화면의 저장소 알림
    assert.deepEqual(await storageNotes(b), [
      { kind: 'plugin_from_file', plugin: 'rawdev.filed', version: '0.1.0', address: 'C:/plugins/filed.aicplugin' },
      { kind: 'plugin_unavailable', plugin: 'rawdev.home', version: '1.0.0' },
      { kind: 'plugin_elsewhere', plugin: 'rawdev.listed', version: V, address: INDEX, command: listedCommand },
      { kind: 'plugin_unavailable', plugin: 'rawdev.old', version: '2.0.0' },
      { kind: 'plugin_elsewhere', plugin: 'rhaon.mssql', version: '1.2.0', address: COMPANY, command: `aic plugin install rhaon.mssql@1.2.0 --registry ${COMPANY}` },
    ]);
    // AI 의 start_work 는 받지 않은 것의 곳과 명령만 싣는다
    const answer = await startWork(b);
    assert.deepEqual(answer.plugin_notes, { lines: [fileNote, listedNote, companyNote], note: PLUGIN_NOTES_NOTE });
  } finally {
    await b.close();
  }

  // 사람이 그 명령으로 설치했다: 알림이 없고 저장소의 곳은 그대로다
  installListed(second, SHA);
  const again: string[] = [];
  const c = await boot(second, db, again, []);
  try {
    assert.deepEqual(c.pluginNotes(), [fileNote, unavailable('rawdev.home', '1.0.0'), unavailable('rawdev.old', '2.0.0'), companyNote]);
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
