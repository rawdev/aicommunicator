import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { backgroundFiles } from './files.ts';
import { approveBackground, backgroundPolicy, backgroundTools, checkApprovals, checkGrant, noPermissions, permissionFolder, permissionRequest, programPolicy, storedGrant, type PermissionScope } from './permissions.ts';
import { openBackgroundStep, type BackgroundStep } from './tools.ts';

function fixture(t: TestContext) {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-permissions-')));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const [data, folder, other] = ['data', 'work', 'other'].map((name) => path.join(parent, name));
  for (const dir of [data, folder, other]) fs.mkdirSync(dir);
  return { data, folder, other, parent };
}
const target = (o: Partial<PermissionScope> = {}): PermissionScope => ({
  document: 'doc-1', owner: 'routine-1.v2', role: 'role-1', kind: 'task',
  engine: 'codex', account: 'account1', pays: 'plan', effort: 'low', model: 'model', ...o,
});

test('제안에는 이유만 있다. 역할 수와 배정을 대조하고 프로그램이 나누지 못하는 허락은 받지 않는다', () => {
  const why = { reason: '확인' };
  assert.deepEqual(permissionRequest('discussion', { webFetch: why }), { webFetch: why });
  for (const request of [{ readFolder: true }, { save: { ...why, how: 'new' } }, { webFetch: { ...why, allow: true } }, { webSearch: { reason: 'a\nb' } }, { run: why }]) {
    assert.throws(() => permissionRequest('discussion', request));
  }
  assert.throws(() => permissionRequest('record', { webSearch: why }));
  assert.throws(() => permissionRequest('task', { save: { ...why, how: 'append' } }));
  const a = { role: 'x', allow: noPermissions() };
  const b = { role: 'y', allow: { ...noPermissions(), webFetch: true } };
  for (const input of [undefined, [a], [a, a], [a, b, a], [a, { ...b, role: 'z' }], [a, { ...b, allow: { ...b.allow, write: true } }]]) {
    assert.throws(() => checkApprovals(input, ['x', 'y']));
  }
  assert.deepEqual(checkApprovals([b, a], ['x', 'y']), [a, b]);
  for (const key of ['webFetch', 'webSearch']) {
    const allow = { ...noPermissions(), [key]: true };
    assert.throws(() => approveBackground(target(), allow, null));
    assert.throws(() => programPolicy('codex', backgroundPolicy('task', allow)));
    assert.deepEqual(approveBackground(target({ engine: 'claude' }), allow, null).allow, allow);
  }
  assert.deepEqual(backgroundTools(backgroundPolicy('task', noPermissions())), ['submit_result']);
  assert.throws(() => programPolicy('claude', { kind: 'record', webSearch: true, webFetch: false, files: false }));
});

test('저장한 허락은 같은 역할, 작업, 버전, 프로그램, 모델, 계정, 요금, 실제 폴더에서만 유효하다', (t) => {
  const { folder, data, other, parent } = fixture(t);
  const scope = target();
  const allow = { webSearch: true, webFetch: true, readFolder: folder };
  const grant = approveBackground(scope, allow, data);
  assert.deepEqual(checkGrant(grant, scope, data), allow);
  assert.equal(storedGrant({ ...grant, allow: { ...grant.allow, shell: true } }), null);
  for (const change of [{ document: 'doc-2' }, { owner: 'routine-1.v3' }, { role: 'role-2' }, { kind: 'discussion' }, { engine: 'claude' }, { model: 'z' }, { effort: null }, { account: null }, { pays: 'key' }] as Partial<PermissionScope>[]) {
    assert.throws(() => checkGrant(grant, { ...scope, ...change }, data));
  }
  for (const bad of [data, parent, os.homedir(), path.parse(folder).root, 'relative']) assert.throws(() => permissionFolder(bad, data));
  fs.renameSync(folder, path.join(other, 'old'));
  fs.mkdirSync(folder);
  assert.throws(() => checkGrant(grant, scope, data), '같은 경로의 새 폴더에는 새 허락이 필요하다');
  fs.rmdirSync(folder);
  fs.symlinkSync(other, folder, 'junction');
  assert.throws(() => checkGrant(grant, scope, data));
  assert.throws(() => approveBackground(scope, allow, data));
});

test('목록, 검색, 읽기 모두 폴더 밖, 비밀 파일과 링크를 제외하고 텍스트만 제한해 반환한다', (t) => {
  const { data, folder, other } = fixture(t);
  const files = backgroundFiles(folder, data);
  const write = (name: string, value = 'needle') => fs.writeFileSync(path.join(folder, name), value);
  const secret = ['.ENV', '.env.local', 'id_ed25519', 'MCP.json', 'auth.json', '.credentials.json', 'another.pem', 'keys.json'];
  for (const name of secret) write(name);
  fs.mkdirSync(path.join(folder, 'sub'));
  write('sub/보고서.md', '첫째\nneedle\n' + 'a'.repeat(33_000));
  write('large.txt', 'x'.repeat(1024 * 1024 + 1));
  write('bytes', '\0needle');
  fs.writeFileSync(path.join(other, 'out'), 'needle');
  fs.linkSync(path.join(other, 'out'), path.join(folder, 'linked'));
  fs.symlinkSync(other, path.join(folder, 'link'), 'junction');
  assert.deepEqual(files.list().files.map((r) => r.name).sort(), ['bytes', 'large.txt', 'sub']);
  assert.equal(files.list('sub').files[0].name, 'sub/보고서.md');
  assert.deepEqual(files.search('needle'), { truncated: false, matches: [{ name: 'sub/보고서.md', line: 2, text: 'needle' }] });
  const text = files.read('sub/보고서.md');
  assert.equal(text.next, 32000);
  assert.equal(files.read('sub/보고서.md', text.next!).next, null);
  write('emoji.txt', '가'.repeat(31_999) + '🗞️ 소식');
  const first = files.read('emoji.txt');
  assert.equal(first.next, 31_999);
  assert.equal(files.read('emoji.txt', first.next!).text, '🗞️ 소식');
  for (const file of [...secret, 'link/out', 'linked', '../other/out', '..\\other\\out', 'bytes', 'large.txt', 'sub/../auth.json', 'sub/보고서.md:secret', path.join(other, 'out')]) {
    assert.throws(() => files.read(file), (e: Error) => !e.message.includes(folder) && !e.message.includes(other));
  }
  assert.throws(() => files.list('link'));
  assert.throws(() => files.search('needle', '../other'));
  assert.throws(() => files.search(''));
});

async function step(t: TestContext, data: string, scope: PermissionScope, allow: unknown, submit?: () => Promise<void>) {
  let current: BackgroundStep | null = { grant: approveBackground(scope, allow, data), scope, id: 'step' };
  const results: unknown[] = [];
  const access = openBackgroundStep({ dataDir: data, current: () => current, submit: (...r) => { results.push(r); return submit?.(); } });
  const [c, s] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'aic-test', version: '1' });
  await access.server.connect(s);
  await client.connect(c);
  t.after(async () => { await client.close(); await access.close(); });
  const names = (await client.listTools()).tools.map((r) => r.name).sort();
  assert.deepEqual(names, backgroundTools(access.policy).sort());
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  return { access, results, names, call, revoke: () => { current = null; }, replace: () => { current = { ...current!, id: 'next' }; } };
}

test('같은 모델의 두 역할은 도구를 공유하지 않는다. 교체, 취소, 제출 직후에는 기존 연결도 닫힌다', async (t) => {
  const { data, folder } = fixture(t);
  fs.writeFileSync(path.join(folder, 'news.txt'), 'article');
  const first = await step(t, data, target(), { ...noPermissions(), readFolder: folder });
  const other = await step(t, data, target({ role: 'role-2' }), noPermissions());
  assert.deepEqual(other.names, ['submit_result']);
  assert.equal((await other.call('read_file', { path: 'news.txt' })).isError, true);
  assert.match(JSON.stringify(await first.call('read_file', { path: 'news.txt' })), /article/);
  assert.equal((await first.call('apply_operation')).isError, true);
  assert.equal((await first.call('save_file')).isError, true);
  first.replace();
  assert.equal((await first.call('read_file', { path: 'news.txt' })).isError, true);
  assert.equal((await first.call('submit_result', { result: 'late' })).isError, true);
  await other.call('submit_result', { result: 'fine' });
  assert.deepEqual(other.results, [['step', 'fine', []]]);
  assert.equal((await other.call('submit_result', { result: 'again' })).isError, true);
  const third = await step(t, data, target(), { ...noPermissions(), readFolder: folder });
  third.revoke();
  assert.equal((await third.call('list_files')).isError, true);
  assert.deepEqual(third.results, []);
});

test('결과 저장 실패를 성공으로 알리지 않으며 중복 제출과 내부 오류 노출을 막는다', async (t) => {
  const { data } = fixture(t);
  const worker = await step(t, data, target(), noPermissions(), async () => { throw new Error('private path'); });
  const out = await worker.call('submit_result', { result: 'one' });
  assert.equal(out.isError, true);
  assert.match(JSON.stringify(out), /SUBMIT_FAILED/);
  assert.doesNotMatch(JSON.stringify(out), /private path/);
  assert.equal((await worker.call('submit_result', { result: 'two' })).isError, true);
  assert.equal(worker.results.length, 1);
});

test('기록 전용 허락은 필수다. 지정한 폴더에 새 마크다운만 저장하고 외부 그림과 경로를 막는다', async (t) => {
  const { folder, data } = fixture(t);
  const allow = { ...noPermissions(), save: { how: 'new', folder } };
  const scope = target({ kind: 'record' });
  for (const kind of ['discussion', 'task'] as const) assert.throws(() => approveBackground(target({ kind }), allow, data));
  for (const bad of [noPermissions(), { ...allow, readFolder: folder }, { ...allow, webSearch: true, webFetch: true }]) {
    assert.throws(() => approveBackground(scope, bad, data));
  }
  const r = await step(t, data, scope, allow);
  assert.deepEqual(r.names, ['save_file', 'submit_result']);
  assert.equal((await r.call('submit_result', { result: 'done' })).isError, true);
  assert.equal((await r.call('read_file', { path: 'news.md' })).isError, true);
  const save = () => r.call('save_file', { title: '../news.md', text: '![link](https://example.invalid/x) <img src="x">' });
  for (let i = 0; i < 5; i++) assert.ok(!(await save()).isError);
  assert.equal((await save()).isError, true);
  const names = fs.readdirSync(folder);
  assert.equal(names.length, 5);
  for (const name of names) {
    assert.match(name, /\.md$/);
    assert.equal(fs.readFileSync(path.join(folder, name), 'utf8'), '[link](https://example.invalid/x) &lt;img src="x">\n');
  }
  await r.call('submit_result', { result: 'done' });
  assert.equal(r.results.length, 1);
  assert.equal((await save()).isError, true);
});

test('이어 쓰기는 이 루틴에서 직접 만든 파일만 사용한다. 같은 이름과 교체된 파일은 보존한다', async (t) => {
  const { folder, data } = fixture(t);
  const allow = { ...noPermissions(), save: { how: 'append', folder } };
  const scope = target({ kind: 'record' });
  const pathOf = (n: string) => path.join(folder, n + '.md');
  fs.writeFileSync(pathOf('news'), 'user');
  const a = await step(t, data, scope, allow);
  assert.equal(a.access.previous('news'), null);
  await a.call('save_file', { title: 'news', text: 'one' });
  assert.equal(fs.readFileSync(pathOf('news'), 'utf8'), 'user');
  const b = await step(t, data, scope, allow);
  assert.match(b.access.previous('news')!, /one/);
  await b.call('save_file', { title: 'news', text: 'two' });
  assert.match(fs.readFileSync(pathOf('news (2)'), 'utf8'), /one[\s\S]*two/);
  const c = await step(t, data, { ...scope, owner: 'routine-2.v2' }, allow);
  assert.equal(c.access.previous('news'), null);
  fs.writeFileSync(pathOf('news (2)'), 'changed');
  assert.equal(b.access.previous('news'), null);
  await b.call('save_file', { title: 'news', text: 'three' });
  assert.equal(fs.readFileSync(pathOf('news (2)'), 'utf8'), 'changed');
  assert.match(fs.readFileSync(pathOf('news (3)'), 'utf8'), /three/);
  b.revoke();
  assert.equal((await b.call('save_file', { title: 'news', text: 'four' })).isError, true);
  assert.throws(() => b.access.previous('news'));
});
