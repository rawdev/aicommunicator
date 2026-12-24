// 대화창의 제목 읽기(chat-receiver.md 6절). 두 앱의 폴더는 늘 임시 폴더다. 이 컴퓨터의 ~/.claude 와 ~/.codex 는 읽지 않는다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newChatAddress, startLine } from '../launch/address.ts';
import { pasteLine } from '../turns/text.ts';
import { ChatTitles, cleanTitle, TITLE_MAX, titleFolders } from './chat-titles.ts';

const T1 = '00000000-0000-4000-8000-0000000000ab';
const T2 = '00000000-0000-4000-8000-0000000000ac';

function stage(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-titles-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folders = titleFolders({ CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex') });
  fs.mkdirSync(path.join(folders.claude, 'sessions'), { recursive: true });
  fs.mkdirSync(folders.codex);
  let at = 1_000_000;
  /** 바뀐 때가 늘 다르게 쓴다. */
  const put = (file: string, text: string) => {
    fs.writeFileSync(file, text);
    fs.utimesSync(file, (at += 10), at);
  };
  const index = path.join(folders.codex, 'session_index.jsonl');
  return {
    folders,
    index,
    titles: new ChatTitles(folders),
    claude: (pid: number, value: unknown) => put(path.join(folders.claude, 'sessions', `${pid}.json`), typeof value === 'string' ? value : JSON.stringify(value)),
    codex: (rows: unknown[]) => put(index, rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')),
  };
}

test('Claude Code: bridge 가 보낸 프로세스 번호의 파일에서 이름을 읽고, 바뀌면 다시 읽는다. 모르거나 모양이 다르면 null 이다', (t) => {
  const s = stage(t);
  s.claude(41, { pid: 41, sessionId: 'x', name: '표 다듬기' });
  assert.equal(s.titles.of('claude:a'), null, '번호를 모른다');
  for (const bad of [undefined, '', '0', '-1', '4.1', '41abc', '../41', '99999999999', ['41']]) s.titles.runBy('a', bad);
  assert.equal(s.titles.of('claude:a'), null);
  s.titles.runBy('a', '41');
  assert.equal(s.titles.of('claude:a'), '표 다듬기');
  assert.equal(s.titles.of('claude:b'), null);
  s.titles.runBy('a', 'x');
  s.claude(41, { pid: 41, name: '새 이름' });
  assert.equal(s.titles.of('claude:a'), '새 이름');
  for (const bad of ['{', 'null', '[]', '"x"', { pid: 42, name: '남의 것' }, { pid: 41 }, { pid: 41, name: 3 }, { pid: 41, name: ' \u200b ' }, { pid: 41, name: 'x', more: 'y'.repeat(300 * 1024) }]) {
    s.claude(41, bad);
    assert.equal(s.titles.of('claude:a'), null, JSON.stringify(bad).slice(0, 60));
  }
  fs.rmSync(path.join(s.folders.claude, 'sessions'), { recursive: true });
  assert.equal(s.titles.of('claude:a'), null);
  assert.equal(new ChatTitles().of('claude:a'), null, '폴더를 주지 않은 코어');
});

test('Codex: 대화 번호 전체가 같은 마지막 줄의 이름이다. 틀린 줄은 건너뛰고, 너무 큰 파일은 읽지 않는다', (t) => {
  const s = stage(t);
  assert.equal(s.titles.of(`codex:${T1}`), null, '파일이 없다');
  s.codex([{ id: T1, thread_name: '처음', updated_at: 'x' }, { id: T1.slice(0, 20), thread_name: '앞부분만 같다' }, '{', 'null', '3', { id: 5, thread_name: 'x' }, { id: T1.toUpperCase(), thread_name: '나중' }, { id: T2, thread_name: '다른 대화' }, { id: T1 }, '']);
  assert.deepEqual([T1, T2, T1.slice(0, 20), T1.slice(0, 8)].map((id) => s.titles.of(`codex:${id}`)), ['나중', '다른 대화', '앞부분만 같다', null]);
  s.codex([{ id: T1, thread_name: '바뀐 이름' }]);
  assert.deepEqual([s.titles.of(`codex:${T1}`), s.titles.of(`codex:${T2}`)], ['바뀐 이름', null]);
  s.codex([{ id: T1, thread_name: '크다' }, 'x'.repeat(9 * 1024 * 1024)]);
  assert.equal(s.titles.of(`codex:${T1}`), null);
  fs.rmSync(s.index);
  fs.mkdirSync(s.index);
  assert.equal(s.titles.of(`codex:${T1}`), null, '폴더여도 던지지 않는다');
});

test('잠깐 읽지 못한 것은 기억하지 않는다. 파일이 그대로여도 다음에 다시 읽는다', (t) => {
  const s = stage(t);
  s.codex([{ id: T1, thread_name: 'aaa' }]);
  const read = t.mock.method(fs, 'readFileSync', () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
  assert.equal(s.titles.of(`codex:${T1}`), null);
  read.mock.restore();
  assert.equal(s.titles.of(`codex:${T1}`), 'aaa');
});

test('바뀌지 않은 파일은 다시 읽지 않는다', (t) => {
  const s = stage(t);
  s.codex([{ id: T1, thread_name: 'aaa' }]);
  assert.equal(s.titles.of(`codex:${T1}`), 'aaa');
  const { atime, mtime } = fs.statSync(s.index);
  fs.writeFileSync(s.index, fs.readFileSync(s.index, 'utf8').replace('aaa', 'bbb'));
  fs.utimesSync(s.index, atime, mtime);
  assert.equal(s.titles.of(`codex:${T1}`), 'aaa');
});

test('제목은 보이는 글자의 한 줄이고 60자까지다', () => {
  assert.equal(cleanTitle('  가\n나\t\u0007다\u202e\u200b 라 '), '가 나 다 라');
  assert.equal(cleanTitle('가'.repeat(TITLE_MAX)), '가'.repeat(TITLE_MAX));
  const long = cleanTitle('😀'.repeat(TITLE_MAX + 1))!;
  assert.deepEqual([[...long].length, long.endsWith('…')], [TITLE_MAX, true]);
  for (const bad of [null, 3, {}, '', '\u3164']) assert.equal(cleanTitle(bad), null);
});

test('AIC 가 채운 첫 글뿐인 제목은 쓰지 않는다. 앱이 줄인 것도 같다. 화면의 글이 바뀌면 이 시험이 알린다', () => {
  const lines = [startLine(), startLine('doc-3'), pasteLine('doc-3', '검토', 'abc234', 'ko'), pasteLine('doc-3', '검토', 'abc234')];
  assert.ok(newChatAddress('codex').includes(encodeURIComponent(startLine())));
  for (const line of lines) for (const title of [line, `${line.slice(0, 30)}…`, `${line.slice(0, 12)}...`, line.slice(0, 40)]) assert.equal(cleanTitle(title), null, title);
  const ui = (f: string) => fs.readFileSync(new URL(`../../../host-ui/src/${f}`, import.meta.url), 'utf8');
  assert.ok(ui('host.js').includes('"AIC 를 시작해 줘"') && ui('host.js').includes(`'"{title}" AIC 작업을 열어 줘'`));
  assert.ok(ui('lang-en.js').includes('say "Start AIC"') && ui('lang-en.js').includes(`'Open the AIC work "{title}"'`));
  for (const title of ['AIC 를 시작해 줘', 'Start AIC', '"회의" AIC 작업을 열어 줘', 'Open the AIC work "Meeting"', 'Start AIC.', 'AIC 를 시작해 줘.', 'Open the AIC work "Meeting".', 'Open the AIC work "Promotion places…', 'Open the AIC w…', `Open the AIC work "${'Promotion places '.repeat(4)}"`, '"회의" AIC 작업을 열…', '"회의"…', `"${'긴 이름 '.repeat(10)}" AIC 작업을 열어 줘`]) assert.equal(cleanTitle(title), null, title);
  for (const title of ['AIC', 'Use AIC', 'Start AIC and write the plan', 'AIC 를 시작해 줘. 표를 다듬자', '"회의" 표를 다듬자', '"회의" AIC 작업을 열어 줘. 표를 다듬자', 'Open the AIC work "Meeting" and write', '"회의', 'Please start']) assert.equal(cleanTitle(title), title);
});
