// id 를 바꾼 플러그인(store.ts 의 RENAMED_PLUGINS). 옛 id 로 저장된 작업이 새 id 로 열리고 이어서 써지는지 실제 코어와 SQLite 파일로 본다.
// 저장된 줄을 옛 AIC 가 적은 모양으로 바꿔 놓고 코어를 다시 켠다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { startCore } from '../../packages/core/src/start.ts';
import { currentContent, openStorage } from '../../packages/core/src/store/store.ts';
import { exportWorkBundle, importStorage } from '../../packages/core/src/store/transfer.ts';
import { readZipEntry } from '../../packages/core/src/store/bundle.ts';

process.env.AIC_NO_BROWSER = '1';
const packages = path.resolve(import.meta.dirname, '../../packages');
const [OLD, NEW] = ['aic.chat-summary', 'aic.discussion'];

test('이름을 바꾼 플러그인: 옛 id 의 화면이 새 id 로 열리고, 써지고, 파일로 옮겨지고, 설치된 옛 플러그인은 올라오지 않는다', { timeout: 120_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-renamed-'));
  const closers: Array<() => unknown> = [];
  t.after(async () => {
    for (const c of closers.reverse()) await c();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const open = async (data: string, pluginDirs = [packages]) => {
    const log: string[] = [];
    const core = await startCore({ port: 0, data, language: 'en', pluginDirs, openScreen: () => true, log: (l: string) => log.push(l) });
    let closed: Promise<unknown> | undefined;
    const close = () => (closed ??= core.close());
    closers.push(close);
    const http = async (p: string, body?: unknown) => {
      const res = await fetch(core.url + p, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${core.keys.human}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await res.text();
      return text.startsWith('{') ? JSON.parse(text) : { status: res.status, text };
    };
    return { http, log, close };
  };
  const data = path.join(root, 'data');
  let n = 0;
  const id = () => `r-${(n += 1)}`;
  const good = (r: any) => (assert.ok(r.ok !== false && !r.error && !r.text, JSON.stringify(r)), r);
  type App = Awaited<ReturnType<typeof open>>;
  const instances = async (a: App, doc: string) => good(await a.http(`/api/documents/${doc}/instances`));
  const say = async (a: App, doc: string, instance: string, text: string) =>
    good(await a.http(`/api/documents/${doc}/operations`, { requestId: id(), base: (await instances(a, doc)).latest, instance, steps: [{ op: 'topic.say', input: { topic: 'tp1', text } }] }));

  const first = await open(data);
  const doc = good(await first.http('/api/documents', { title: 'Old work', plugin: NEW })).documentId as string;
  const add = async (title: string) => good(await first.http(`/api/documents/${doc}/instance-add`, { requestId: id(), base: (await instances(first, doc)).latest, package: NEW, title }));
  await add('Chat Summary');
  await add('Our talks');
  good(await first.http(`/api/documents/${doc}/operations`, { requestId: id(), base: (await instances(first, doc)).latest, instance: 'p1', steps: [{ op: 'topic.add', input: { title: 'Mobile app' } }] }));
  await say(first, doc, 'p1', 'Before the rename');
  await first.close();

  // 옛 AIC 가 적은 모양. 코드의 지문도 옛 것이다
  const file = path.join(data, 'aic.sqlite');
  const db = new Database(file);
  closers.push(() => db.close());
  const swap = (table: string, column: string) => db.prepare(`UPDATE ${table} SET ${column} = replace(${column}, '"${NEW}"', '"${OLD}"') WHERE type = 'instance'`).run().changes;
  assert.ok(swap('records', 'content') === 3 && swap('changes', 'after') >= 3);
  swap('changes', 'before');
  db.prepare('UPDATE storage_plugins SET plugin = ? WHERE plugin = ?').run(OLD, NEW);
  const stored = () => db.prepare("SELECT content FROM records WHERE type = 'instance' ORDER BY id").all().map((r) => JSON.parse((r as { content: string }).content).package);
  assert.deepEqual(stored(), [OLD, OLD, OLD]);

  // 옛 작업의 파일. 안내 파일과 가져온 저장소의 목록에 새 id 가 적힌다
  const bundle = path.join(root, 'old.zip');
  const from = await openStorage(`sqlite:${file}`);
  await exportWorkBundle(from, doc, bundle).finally(() => from.close());
  const guide = (await readZipEntry(bundle, 'README.txt')).toString('utf8');
  assert.deepEqual([OLD, NEW].map((x) => guide.includes(x)), [false, true], guide);
  const to = await openStorage(`sqlite:${path.join(root, 'imported.sqlite')}`);
  try {
    const got = await importStorage(to, bundle);
    assert.deepEqual(got.plugins.map((p) => p.plugin), [NEW]);
    assert.deepEqual((await to.storagePlugins()).map((p) => p.plugin), [NEW]);
    assert.deepEqual(await to.screenPlugins(), [NEW]);
    // 가져온 것을 다시 내보내도 그 작업의 플러그인만 든다. 이 저장소의 다른 플러그인은 들지 않는다
    await to.transaction(got.works[0].id, (tx) => tx.notePlugin('company.private', '1.0.0'));
    await exportWorkBundle(to, got.works[0].id, path.join(root, 'again.zip'));
    // 옛 줄과 새 줄이 함께 있는 저장소에서 온 파일은 한 줄로 합친다
    const both = await openStorage(`sqlite:${path.join(root, 'both.sqlite')}`);
    try {
      assert.deepEqual((await importStorage(both, path.join(root, 'again.zip'))).plugins, [{ plugin: NEW, version: '0.1.0', action: 'added' }]);
      const copy = (await both.listDocuments())[0].id;
      await both.transaction(copy, (tx) => tx.notePlugin(OLD, '0.1.0'));
      await exportWorkBundle(both, copy, path.join(root, 'both.zip'));
      assert.deepEqual((await importStorage(to, path.join(root, 'both.zip'), { check: true })).plugins, [{ plugin: NEW, version: '0.1.0', action: 'kept' }]);
    } finally {
      await both.close();
    }
    assert.deepEqual(await to.transaction(got.works[0].id, async (tx) => (await tx.commonRecordsOfType('instance')).map((r) => (r.content as { package: string }).package)), [NEW, NEW, NEW]);
  } finally {
    await to.close();
  }

  // 사이트에서 옛 플러그인을 설치해 둔 컴퓨터
  const installed = path.join(data, 'plugins');
  fs.cpSync(path.join(packages, 'plugin-discussion'), path.join(installed, `plugin-${OLD}`), { recursive: true });
  for (const f of ['manifest.json', 'dist/logic.js']) {
    const at = path.join(installed, `plugin-${OLD}`, f);
    fs.writeFileSync(at, fs.readFileSync(at, 'utf8').replaceAll(NEW, OLD));
  }

  const next = await open(data, [installed, packages]);
  const ids = good(await next.http('/api/plugins')).plugins.map((p: any) => p.package);
  assert.deepEqual([OLD, NEW].map((x) => ids.includes(x)), [false, true]);
  assert.match(next.log.join('\n'), new RegExp(`Not using plugin ${OLD} .*it is now ${NEW}`));
  assert.doesNotMatch(next.log.join('\n'), /Could not download|not on this computer/);
  const seen = await instances(next, doc);
  assert.deepEqual(seen.instances.map((i: any) => [i.id, i.package, i.title, i.unopenable, i.notice]), [['p1', NEW, 'AI Discussion', undefined, undefined], ['p2', NEW, 'AI Discussion', undefined, undefined], ['p3', NEW, 'Our talks', undefined, undefined]]);
  const screen = good(await next.http(`/api/documents/${doc}/screen?instance=p1`));
  assert.equal(screen.ui, `/plugin/${NEW}/ui/index.html`);
  assert.match(JSON.stringify(await next.http(`/api/documents/${doc}/concept?instance=p1`)), /Before the rename/);
  await say(next, doc, 'p1', 'After the rename');
  assert.match(JSON.stringify(await next.http(`/api/documents/${doc}/concept?instance=p1`)), /Before the rename[^]*After the rename/);
  // 옛 id 로 화면을 더한 기록도 새 id 로 말한다
  const changes = JSON.stringify(await next.http(`/api/documents/${doc}/changes`));
  assert.equal(changes.includes(`"package":"${OLD}"`), false);
  // 지운 화면을 되살릴 수 있다
  const active = async (on: boolean) => good(await next.http(`/api/documents/${doc}/instance-active`, { requestId: id(), base: (await instances(next, doc)).latest, instance: 'p2', active: on }));
  await active(false);
  await active(true);
  assert.equal(JSON.parse((db.prepare("SELECT content FROM records WHERE id = 'p2'").get() as { content: string }).content).package, NEW, '화면을 바꾸면 새 id 로 적힌다');
  assert.equal(stored()[0], OLD, '바꾸지 않은 화면의 줄은 그대로다');
});

test('이름을 바꾼 플러그인: 화면 record 의 옛 id 만 바꾸고 지은 이름은 둔다', () => {
  assert.deepEqual(currentContent('instance', { package: OLD, version: '0.1.0', digest: 'x', active: true, title: 'Chat Summary' }), { package: NEW, version: '0.1.0', active: true });
  assert.deepEqual(currentContent('instance', { package: OLD, version: '0.1.0', title: '회의' }), { package: NEW, version: '0.1.0', title: '회의' });
  for (const [type, content] of [['instance', { package: 'aic.tree', digest: 'x' }], ['say', { package: OLD }], ['instance', null]] as const) assert.equal(currentContent(type, content), content);
});
