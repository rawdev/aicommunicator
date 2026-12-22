// 화면과 작업 폴더의 파일 맞추기(draft_file_sync.md, rawdev 2026-12-18, 기준 해시 둘은 2026-12-21). AI 는 MCP 의 sync_file 로, 사람은 실제 호스트 API
// (GET, POST .../sync)로 쓴다. 처음 지원하는 플러그인은 aic.markdown 이다. 시험의 엔진은 켠 코어(start.ts)처럼 작업 폴더를 쓰고(engine.workFolders),
// data 폴더와 기다림은 시험의 것이다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { WorkFolders } from '../../packages/core/src/files/folder.ts';
import { GUIDE } from '../../packages/core/src/mcp/mcp.ts';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import { markdown } from '../../packages/plugin-markdown/src/load.ts';
import { runner } from '../conformance/helpers.ts';

const COMPUTER = 'aaaabbbbccccddddeeeeffff00002222';
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
let storage: Storage;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
/** 작업 폴더들을 두는 시험 폴더. 폴더 하나에 작업 하나라 작업마다 그 안에 새 폴더를 만든다. */
let base: string;
/** 마지막으로 만든 작업의 작업 폴더(사람의 프로젝트 폴더 흉내). */
let project: string;
/** 작업 폴더 밖의 폴더. 접합점과 절대 경로의 거절을 본다. */
let outside: string;
let ai: Client;
let n = 0;
const rid = () => `fs-${(n += 1)}`;
const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-file-sync-data-'));
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-file-sync-project-')));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-file-sync-out-')));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([markdown].map((p) => [p.manifest.id, p]));
  engine = new Engine(storage, runner, plugins);
  // 기다림은 줄인다. 시험이 쓰는 파일은 수정 시각을 앞으로 돌려 기다리지 않게 한다(writeOld)
  engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: COMPUTER, settleMs: 150, settleMaxMs: 1200 });
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
  ai = new Client({ name: 'file-sync-ai', version: '1.0' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
});

after(async () => {
  await ai.close();
  await server.close();
  await storage.close();
  for (const d of [dataDir, base, outside]) fs.rmSync(d, { recursive: true, force: true });
});

const api = async (p: string, body?: unknown, key = humanKey) => {
  const res = await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, ...(await res.json()) };
};
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
/** AI 의 MCP 도구를 부르고 답의 JSON 을 돌려준다. JSON 이 아니면 raw 에 글이 든다. */
async function call(tool: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  const r = (await ai.callTool({ name: tool, arguments: args })) as { content: Array<{ type: string; text?: string }> };
  const text = r.content.map((c) => c.text ?? '').join('\n');
  try {
    return JSON.parse(text) as Record<string, any>;
  } catch {
    return { raw: text };
  }
}
/** 파일을 쓴 뒤 수정 시각을 settleMs 보다 앞으로 돌린다. 기다리지 않고 바로 견주게 한다. 같은 크기로 바꾼 파일도 다른 수정 시각이 되게 step 을 준다. */
let step = 0;
function writeOld(file: string, bytes: Buffer | string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  const past = new Date(Date.now() - 60_000 - (step += 1000));
  fs.utimesSync(file, past, past);
}
async function work(title: string): Promise<string> {
  const made = await api('/api/documents', { title, plugin: 'aic.markdown' });
  assert.ok(made.documentId, JSON.stringify(made));
  const doc = made.documentId as string;
  project = fs.mkdtempSync(path.join(base, 'w-'));
  const set = await api(`/api/documents/${doc}/folder`, { path: project });
  assert.equal(set.ok, true, JSON.stringify(set));
  return doc;
}
/** 작업의 문서 글(공통과 AI 의 아직 공통에 들지 않은 변경을 얹은 것). */
async function docText(doc: string): Promise<string> {
  const read = await call('read_concept', { document: doc, form: 'json' });
  const text = JSON.stringify(read);
  const rec = await storage.transaction(doc, async (tx) => [...(await engine.history.view(tx, AI_ID)).values()].find((r) => r.type === 'doc'));
  assert.ok(rec, text.slice(0, 200));
  return (rec!.content as { text: string }).text;
}
const links = (doc: string, who = AI_ID) =>
  storage.transaction(doc, async (tx) => [...(await engine.history.view(tx, who)).values()].filter((r) => r.type === 'sync' && r.owner === null).map((r): Record<string, any> => ({ id: r.id, ...(r.content as Record<string, any>) })));
const sync = (doc: string, args: Record<string, unknown> = {}) => call('sync_file', { document: doc, done: true, ...args });
async function setDoc(doc: string, text: string) {
  const out = await call('apply_operation', { document: doc, request_id: rid(), base_revision: await latestOf(doc), steps: [{ op: 'doc.set', input: { text } }], done: true });
  assert.equal(out.ok, true, JSON.stringify(out));
}

test('안내문과 도구 설명: GUIDE 에 sync_file 의 한 줄이 있고, read_tool_guide 의 절이 있으며, 도구는 원격이 아닌 AI 에게 보인다', async () => {
  assert.match(GUIDE, /- After you edit a file linked to a screen, call sync_file to bring it in\./);
  // 파일의 글을 조작으로 보내지 말라는 것은 안내문의 한도(7,200자) 때문에 도구 설명과 read_tool_guide 에 둔다
  assert.match(TOOL_GUIDE.sync_file, /you never send the file's text/);
  assert.match(TOOL_GUIDE.sync_file, /^Keeps one screen and one file in the work folder the same/);
  const tools = (await ai.listTools()).tools;
  const t = tools.find((x) => x.name === 'sync_file');
  assert.ok(t);
  assert.ok((t!.description ?? '').length <= 300);
  assert.deepEqual(Object.keys((t!.inputSchema as { properties: object }).properties).sort(), ['doing', 'document', 'done', 'human_words', 'instance', 'path', 'prefer', 'tip', 'unlink'].sort());
});

test('처음 연결: 빈 화면은 파일을 가져온다. CRLF 와 BOM 을 남기고, 두 기준이 달라도(마지막 줄바꿈 없음) 다음 맞추기는 이미 맞다고 답한다', async () => {
  const doc = await work('readme');
  const file = path.join(project, 'docs', 'README.md');
  writeOld(file, Buffer.concat([BOM, Buffer.from('# Title\r\n\r\nHello')]));
  const first = await sync(doc, { path: 'docs/README.md' });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.sync.action, 'imported');
  assert.equal(first.sync.path, 'docs/README.md');
  assert.equal(first.sync.instance, 'p1');
  assert.match(first.summary, /^Imported from file: docs\/README\.md\. Brought the file into the document md1/);
  // 마크다운은 마지막 줄바꿈을 하나로 맞추므로 화면의 글이 파일과 다르다고 알린다(5.2절)
  assert.match(first.sync.note, /differs from docs\/README\.md in 1 lines/);
  assert.equal(await docText(doc), '# Title\n\nHello\n');
  const [link] = await links(doc);
  assert.deepEqual(link, { id: first.sync.link, instance: 'p1', path: 'docs/README.md', fileBase: sha('# Title\n\nHello'), screenBase: sha('# Title\n\nHello\n'), eol: 'crlf', bom: true });
  assert.match(link.id, /^sync\d+$/);
  // 원인은 파일에서 가져온 것이고 AI 의 revision 이다(4.4절)
  const rev = await storage.transaction(doc, (tx) => tx.revision(first.revision));
  assert.equal(rev?.branch, AI_ID);
  assert.deepEqual((rev?.cause as { syncFile: unknown }).syncFile, { link: link.id, instance: 'p1', path: 'docs/README.md', action: 'import' });
  // 두 기준을 따로 두므로 되풀이해 가져오지 않는다(9절 7번)
  const again = await sync(doc);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.sync.action, 'none');
  assert.equal(again.revision, undefined);
  assert.match(again.summary, /already match/);
});

test('파일만 바뀌면 가져오고, 화면만 바뀌면 원래 줄바꿈과 BOM 으로 파일에 쓰고, 읽기는 바뀐 파일을 알리기만 한다', async () => {
  const doc = await work('round trip');
  const file = path.join(project, 'round.md');
  writeOld(file, Buffer.concat([BOM, Buffer.from('# A\r\n\r\none\r\n')]));
  assert.equal((await sync(doc, { path: 'round.md' })).sync.action, 'imported');
  // AI 가 자기 도구로 파일을 고쳤다. 읽기는 알리지만 가져오지 않는다(6절 2번)
  writeOld(file, Buffer.concat([BOM, Buffer.from('# A\r\n\r\none\r\ntwo\r\n')]));
  const changes = await call('read_changes', { document: doc });
  assert.match(changes.raw, /The file round\.md linked to screen p1 changed outside AIC and was not brought in/);
  const concept = await call('read_concept', { document: doc });
  assert.match(concept.raw, /The file round\.md linked to screen p1 changed outside AIC/);
  assert.equal(await docText(doc), '# A\n\none\n');
  const view = await api(`/api/documents/${doc}/sync`);
  assert.deepEqual(view.links.map((l: { file: string; path: string }) => [l.path, l.file]), [['round.md', 'changed']]);
  const imported = await sync(doc);
  assert.equal(imported.sync.action, 'imported', JSON.stringify(imported));
  assert.equal(await docText(doc), '# A\n\none\ntwo\n');
  assert.equal(imported.sync.note, undefined);
  assert.doesNotMatch((await call('read_changes', { document: doc })).raw, /changed outside AIC/);
  // 화면만 바뀌었다(AI 의 doc.set). 파일에 CRLF 와 BOM 으로 쓴다
  await setDoc(doc, '# A\n\none\ntwo\nthree\n');
  const wrote = await sync(doc);
  assert.equal(wrote.ok, true, JSON.stringify(wrote));
  assert.equal(wrote.sync.action, 'wrote');
  assert.match(wrote.summary, /^Wrote screen p1 to file: round\.md/);
  assert.deepEqual(fs.readFileSync(file), Buffer.concat([BOM, Buffer.from('# A\r\n\r\none\r\ntwo\r\nthree\r\n')]));
  const [link] = await links(doc);
  assert.equal(link.fileBase, sha('# A\n\none\ntwo\nthree\n'));
  assert.equal(link.screenBase, link.fileBase);
  // 쓰기는 화면을 바꾸지 않고 연결 record 만 바꾸는 revision 이다(4.4절)
  const changed = await storage.transaction(doc, (tx) => tx.changesOf(wrote.revision));
  assert.deepEqual(changed.map((c) => c.record), [link.id]);
  // 임시 이름의 파일이 남지 않는다(writeAtomic)
  assert.deepEqual(fs.readdirSync(project).filter((f) => f.includes('round')), ['round.md']);
  assert.equal((await sync(doc)).sync.action, 'none');
});

test('끝에 빈 줄이 여럿인 파일: 가져온 뒤에도 다시 가져오지 않고, 화면을 바꾸면 화면의 모양으로 쓴다', async () => {
  const doc = await work('blank lines');
  const file = path.join(project, 'blank.md');
  writeOld(file, 'text\n\n\n\n');
  const first = await sync(doc, { path: 'blank.md' });
  assert.equal(first.sync.action, 'imported');
  assert.match(first.sync.note, /in 3 lines from line 2/);
  assert.equal(await docText(doc), 'text\n');
  assert.equal((await sync(doc)).sync.action, 'none');
  await setDoc(doc, 'text\nmore\n');
  assert.equal((await sync(doc)).sync.action, 'wrote');
  assert.equal(fs.readFileSync(file, 'utf8'), 'text\nmore\n');
});

test('둘 다 바뀌면 아무것도 하지 않고 sync_conflict 로 거절하며 각 쪽의 바뀐 줄을 싣는다. 사람이 고르면 prefer 로 맞춘다', async () => {
  const doc = await work('conflict');
  const file = path.join(project, 'both.md');
  writeOld(file, 'a\nb\nc\n');
  assert.equal((await sync(doc, { path: 'both.md' })).sync.action, 'imported');
  writeOld(file, 'a\nB\nc\n');
  await setDoc(doc, 'a\nb\nc\nd\ne\n');
  const latest = await latestOf(doc);
  const refused = await sync(doc);
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'CONFLICT');
  assert.equal(refused.reason, 'sync_conflict');
  assert.match(refused.summary, /Both both\.md and screen p1 changed since the last sync \(the file in 1 lines from line 2, the screen in 2 lines from line 4\)/);
  assert.deepEqual(refused.details.file, { changedLines: 1, from: 2, lines: ['B'] });
  assert.deepEqual(refused.details.screen, { changedLines: 2, from: 4, lines: ['d', 'e'] });
  // 아무것도 바뀌지 않았다
  assert.equal(await latestOf(doc), latest);
  assert.equal(fs.readFileSync(file, 'utf8'), 'a\nB\nc\n');
  assert.equal(await docText(doc), 'a\nb\nc\nd\ne\n');
  // AI 는 사람의 말이 있을 때만 prefer 를 쓴다
  const noWords = await sync(doc, { prefer: 'screen' });
  assert.equal(noWords.reason, 'human_words_required');
  const kept = await sync(doc, { prefer: 'file', human_words: '파일 쪽으로 해 줘' });
  assert.equal(kept.ok, true, JSON.stringify(kept));
  assert.equal(kept.sync.action, 'imported');
  assert.equal(await docText(doc), 'a\nB\nc\n');
  const rev = await storage.transaction(doc, (tx) => tx.revision(kept.revision));
  const cause = rev?.cause as { syncFile: { prefer: string }; humanWords: Array<{ text: string }> };
  assert.equal(cause.syncFile.prefer, 'file');
  assert.equal(cause.humanWords[0].text, '파일 쪽으로 해 줘');
  // 화면 쪽을 고르면 파일에 쓴다
  writeOld(file, 'x\n');
  await setDoc(doc, 'y\n');
  const screen = await sync(doc, { prefer: 'screen', human_words: '화면 것으로' });
  assert.equal(screen.sync.action, 'wrote', JSON.stringify(screen));
  assert.equal(fs.readFileSync(file, 'utf8'), 'y\n');
});

test('처음 연결에 두 쪽 모두 내용이 다르면 사람이 정한다. 같으면 연결만 만든다', async () => {
  const doc = await work('first link');
  await setDoc(doc, '# Screen\n');
  writeOld(path.join(project, 'other.md'), '# File\n');
  const refused = await sync(doc, { path: 'other.md' });
  assert.equal(refused.reason, 'sync_conflict');
  assert.equal(refused.details.firstLink, true);
  assert.deepEqual(await links(doc), []);
  writeOld(path.join(project, 'same.md'), '# Screen\r\n');
  const linked = await sync(doc, { path: 'same.md' });
  assert.equal(linked.sync.action, 'linked', JSON.stringify(linked));
  const [link] = await links(doc);
  assert.equal(link.eol, 'crlf');
  const changed = await storage.transaction(doc, (tx) => tx.changesOf(linked.revision));
  assert.deepEqual(changed.map((c) => c.record), [link.id]);
});

test('받지 않는 파일: 비밀 파일, 작업 폴더 밖(절대 경로, 접합점), aic- 폴더, 확장자, 다른 화면에 연결된 파일, UTF-8 이 아닌 것, 한도를 넘는 것', async () => {
  const doc = await work('refusals');
  writeOld(path.join(project, '.git', 'notes.md'), '# x\n');
  assert.equal((await sync(doc, { path: '.git/notes.md' })).reason, 'secret_file');
  writeOld(path.join(outside, 'far.md'), '# far\n');
  assert.equal((await sync(doc, { path: path.join(outside, 'far.md') })).reason, 'sync_outside_folder');
  fs.symlinkSync(outside, path.join(project, 'jump'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await sync(doc, { path: 'jump/far.md' })).reason, 'folder_path_unsafe');
  assert.equal((await sync(doc, { path: '../far.md' })).reason, 'folder_path_unsafe');
  writeOld(path.join(project, 'aic-screens', 'x', 'y.md'), '# y\n');
  assert.equal((await sync(doc, { path: 'aic-screens/x/y.md' })).reason, 'sync_core_folder');
  writeOld(path.join(project, 'notes.txt'), 'x\n');
  assert.equal((await sync(doc, { path: 'notes.txt' })).reason, 'sync_extension');
  writeOld(path.join(project, 'latin1.md'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  assert.equal((await sync(doc, { path: 'latin1.md' })).reason, 'sync_not_utf8');
  writeOld(path.join(project, 'huge.md'), 'a'.repeat(1024 * 1024 + 1));
  assert.equal((await sync(doc, { path: 'huge.md' })).reason, 'sync_too_large');
  assert.equal((await sync(doc, { path: 'missing.md' })).reason, 'path_not_found');
  assert.equal((await sync(doc)).reason, 'sync_not_linked');
  // 한 파일에 연결 하나(3절 5번). 같은 작업의 다른 화면이 연결하려 하면 거절한다. 절대 경로로 주어도 같은 파일이다
  writeOld(path.join(project, 'shared.md'), '# shared\n');
  assert.equal((await sync(doc, { path: 'shared.md' })).sync.action, 'imported');
  const added = await call('add_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), package: 'aic.markdown', title: 'Second' });
  assert.equal(added.ok, true, JSON.stringify(added));
  const second = added.instance as string;
  const taken = await sync(doc, { instance: second, path: path.join(project, 'shared.md') });
  assert.equal(taken.reason, 'sync_path_taken', JSON.stringify(taken));
  // 이미 연결된 화면에 다른 경로를 주면 먼저 끊으라고 한다
  assert.equal((await sync(doc, { path: 'other-name.md' })).reason, 'sync_already_linked');
  // 원격이 아니어도 사람 키의 호스트 API 에 AI 키는 받지 않는다
  assert.equal((await api(`/api/documents/${doc}/sync`, {}, aiKey)).status, 403);
});

test('끊기와 되돌리기: 연결을 끊는 것도 revision 이라 restore 로 되살아난다. 파일이 없어지면 사람이 고를 때까지 쓰지 않는다', async () => {
  const doc = await work('unlink');
  const file = path.join(project, 'gone.md');
  writeOld(file, '# gone\n');
  assert.equal((await sync(doc, { path: 'gone.md' })).sync.action, 'imported');
  const beforeUnlink = await latestOf(doc);
  const cut = await sync(doc, { unlink: true });
  assert.equal(cut.sync.action, 'unlinked', JSON.stringify(cut));
  assert.deepEqual(await links(doc), []);
  assert.ok(fs.existsSync(file));
  const restored = await call('restore', { document: doc, request_id: rid(), base_revision: await latestOf(doc), to_revision: beforeUnlink, done: true });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal((await links(doc)).length, 1);
  // 파일이 없어졌다
  fs.rmSync(file);
  assert.equal((await sync(doc)).reason, 'sync_file_missing');
  const view = await api(`/api/documents/${doc}/sync`);
  assert.equal(view.links[0].file, 'missing');
  assert.match((await call('read_changes', { document: doc })).raw, /The file gone\.md linked to screen p1 is not in the work folder/);
  const remade = await sync(doc, { prefer: 'screen', human_words: '다시 만들어 줘' });
  assert.equal(remade.sync.action, 'wrote', JSON.stringify(remade));
  assert.equal(fs.readFileSync(file, 'utf8'), '# gone\n');
});

test('사람의 [맞추기]: 호스트 API 로 연결하고 맞추며 그 revision 은 사람의 것이다. 원격이 아닌 사람만 쓴다', async () => {
  const doc = await work('person');
  const file = path.join(project, 'person.md');
  writeOld(file, '# by person\n');
  const linked = await api(`/api/documents/${doc}/sync`, { instance: 'p1', path: 'person.md' });
  assert.equal(linked.ok, true, JSON.stringify(linked));
  assert.equal(linked.sync.action, 'imported');
  const rev = await storage.transaction(doc, (tx) => tx.revision(linked.revision));
  assert.equal(rev?.branch, HUMAN_ID);
  writeOld(file, '# by person\n\nmore\n');
  const view = await api(`/api/documents/${doc}/sync`);
  assert.equal(view.uses, true);
  // 작업 폴더 창이 연결할 화면을 고르는 목록
  assert.deepEqual(view.screens, [{ instance: 'p1', title: null, package: 'aic.markdown', extensions: ['.md', '.markdown'], write: true }]);
  assert.deepEqual(view.links.map((l: { instance: string; file: string }) => [l.instance, l.file]), [['p1', 'changed']]);
  // 사람은 human_words 없이 prefer 를 쓴다(사람이 고른 것이다)
  const again = await api(`/api/documents/${doc}/sync`, { prefer: 'file' });
  assert.equal(again.sync.action, 'imported', JSON.stringify(again));
  assert.equal((await api(`/api/documents/${doc}/sync`)).links[0].file, 'same');
  const unlinked = await api(`/api/documents/${doc}/sync`, { unlink: true });
  assert.equal(unlinked.sync.action, 'unlinked');
});

test('AI 가 연결한 화면을 사람이 [맞추기]: 사람의 화면에도 연결이 보이고, 사람이 누르면 그 가져오기는 사람의 revision 이다', async () => {
  const doc = await work('shared link');
  const file = path.join(project, 'plan.md');
  writeOld(file, '# Plan\n');
  assert.equal((await sync(doc, { path: 'plan.md' })).sync.action, 'imported');
  // AI 의 연결은 아직 공통에 들지 않았어도 사람의 화면과 같은 상태에서 보인다
  assert.deepEqual((await api(`/api/documents/${doc}/sync`)).links.map((l: { path: string; file: string }) => [l.path, l.file]), [['plan.md', 'same']]);
  writeOld(file, '# Plan\n\nStep 1\n');
  assert.equal((await api(`/api/documents/${doc}/sync`)).links[0].file, 'changed');
  const pressed = await api(`/api/documents/${doc}/sync`, { instance: 'p1' });
  assert.equal(pressed.ok, true, JSON.stringify(pressed));
  assert.equal(pressed.sync.action, 'imported');
  assert.equal((await storage.transaction(doc, (tx) => tx.revision(pressed.revision)))?.branch, HUMAN_ID);
  assert.equal((await api(`/api/documents/${doc}/sync`)).links[0].file, 'same');
  // AI 도 다시 부르면 이미 맞다
  assert.equal((await sync(doc)).sync.action, 'none');
});

test('호스트 화면: 노란 띠는 할 일이 있을 때만 보이고, [맞추기] 는 위쪽 줄의 아이콘이다. 결과는 잠깐 보였다가 사라지고 실패는 닫을 때까지 남는다', async () => {
  const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const from = host.indexOf('let syncState = null;');
  const to = host.indexOf('/** 둘 다 바뀌었거나 파일이 없을 때', from);
  assert.ok(from > 0 && to > from);
  type Node = { attrs: Record<string, unknown>; text?: string; run?: () => Promise<unknown> };
  let shown: Node[] = [];
  const during: string[] = [];
  let file = 'same';
  let answer: () => unknown = () => ({ ok: true, sync: { path: 'docs/a.md', action: 'none' } });
  const timers: Array<() => void> = [];
  const band = { hidden: true, quiet: false, replaceChildren: (...c: Node[]) => (shown = c), classList: { toggle: (_c: string, on: boolean) => (band.quiet = on) } };
  const runBtn = { hidden: true, title: '' };
  const env = vm.createContext({
    documentId: 'd1',
    shownInstance: 'p1',
    homeData: { features: { workFolder: true } },
    window: { addEventListener: () => {} },
    syncBand: band,
    syncRunBtn: runBtn,
    setTimeout: (f: () => void) => timers.push(f),
    t: (x: string, v: Record<string, unknown> = {}) => x.replace(/\{(\w+)\}/g, (_m, k: string) => String(v[k])),
    h: (_tag: string, attrs: Record<string, unknown>, text: string) => ({ attrs, text }),
    button: (label: string, run: () => Promise<unknown>, _c: string, attrs: Record<string, unknown>) => ({ text: label, run, attrs }),
    setStatus: () => {},
    refusalText: (r: { summary?: string }) => r.summary,
    chooseSyncSide: () => {},
    api: async (_url: string, init?: { method?: string }) => {
      if (init?.method !== 'POST') return { ok: true, uses: true, links: [{ instance: 'p1', path: 'docs/a.md', file }], screens: [] };
      during.push(note());
      return answer();
    },
  });
  const find = (key: string) => shown.find((c) => key in c.attrs);
  const note = () => find('data-sync-note')?.text ?? '';
  const refresh = () => vm.runInContext('refreshSyncBand()', env) as Promise<void>;
  vm.runInContext(host.slice(from, to), env);

  const press = () => vm.runInContext("runSync('d1', { instance: 'p1' })", env) as Promise<unknown>;
  const later = () => timers.splice(0).forEach((f) => f());

  await refresh();
  assert.deepEqual([band.hidden, runBtn.hidden, runBtn.title], [true, false, '작업 폴더의 docs/a.md 와 맞추기'], '할 일이 없으면 아이콘만 있다');
  await press();
  assert.deepEqual(during, ['맞추는 중입니다']);
  assert.deepEqual([band.hidden, band.quiet, note()], [false, true, 'docs/a.md 와 이 화면이 이미 같습니다']);
  await refresh();
  assert.equal(note(), 'docs/a.md 와 이 화면이 이미 같습니다', '같은 상태로 다시 읽어도 시간이 될 때까지 남는다');
  later();
  assert.equal(band.hidden, true, '시간이 되면 띠가 사라진다');

  answer = () => ({ ok: false, error: 'INVALID_INPUT', summary: '읽지 못했습니다' });
  await press();
  later();
  assert.deepEqual([band.hidden, note(), find('data-sync-note')!.attrs.class], [false, '읽지 못했습니다', 'sync-note bad'], '실패는 저절로 사라지지 않는다');
  await find('data-sync-close')!.run!();
  assert.equal(band.hidden, true);

  file = 'changed';
  await refresh();
  assert.deepEqual([band.hidden, band.quiet, note()], [false, false, ''], '파일이 바뀌면 노란 띠가 나온다');
  await find('data-sync-recheck')!.run!();
  assert.equal(note(), '다시 확인했습니다');
  later();
  assert.deepEqual([band.hidden, note()], [false, ''], '할 일이 있는 띠는 남고 결과만 사라진다');
  file = 'same';
  await find('data-sync-recheck')!.run!();
  assert.deepEqual([band.quiet, note()], [true, '파일이 그대로입니다. 하실 일이 없습니다']);
  file = 'changed';
  await refresh();
  answer = () => {
    file = 'same';
    return { ok: true, sync: { path: 'docs/a.md', action: 'imported' } };
  };
  await find('data-sync-run')!.run!();
  assert.deepEqual([band.quiet, note()], [true, 'docs/a.md 를 이 화면으로 가져왔습니다']);
  later();
  assert.equal(band.hidden, true);

  answer = () => ({ ok: false, reason: 'sync_conflict', details: { path: 'docs/a.md' } });
  await press();
  assert.deepEqual([band.hidden, band.quiet, note()], [false, false, ''], '둘 다 바뀐 것은 띠의 글과 버튼이 알린다');
  assert.equal(find('data-sync-band')!.attrs['data-sync-file'], 'conflict');

  vm.runInContext("shownInstance = 'p2'; renderSyncBand()", env);
  assert.deepEqual([band.hidden, runBtn.hidden], [true, true], '연결되지 않은 화면에는 아이콘도 없다');
});
