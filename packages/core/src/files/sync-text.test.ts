// 화면과 연결된 파일 맞추기(draft_file_sync.md)의 글 다루기: 파일 글 읽기(BOM, 줄바꿈, UTF-8), 다시 쓰기, 해시, 판단 표(4.1절), 바뀐 줄(4.2절),
// 플러그인의 sync 선언 검사(5.1절).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedLinesOf, fileBytes, readFileText, syncDecision, syncDeclarationProblem, syncLimit, SYNC_MAX_BYTES, textHash } from './sync-text.ts';

const both = { syncText: true, syncFrom: true };
const decl = { extensions: ['.md', '.markdown'], maxBytes: 1024, write: true, summary: 'The whole document goes to the file.' };

test('파일 글 읽기: BOM 을 떼고 줄바꿈을 \\n 으로 맞추며 원래 모양(eol, bom)을 남긴다. UTF-8 이 아니면 null 이다', () => {
  assert.deepEqual(readFileText(Buffer.from('a\nb\n')), { text: 'a\nb\n', eol: 'lf', bom: false });
  assert.deepEqual(readFileText(Buffer.from('\uFEFFa\r\nb')), { text: 'a\nb', eol: 'crlf', bom: true });
  // 섞였으면 많은 쪽이다. 홀로 있는 \r 도 \n 으로 맞춘다
  assert.deepEqual(readFileText(Buffer.from('a\r\nb\r\nc\nd\re')), { text: 'a\nb\nc\nd\ne', eol: 'crlf', bom: false });
  assert.deepEqual(readFileText(Buffer.from('a\r\nb\nc\nd')), { text: 'a\nb\nc\nd', eol: 'lf', bom: false });
  assert.deepEqual(readFileText(Buffer.from('')), { text: '', eol: 'lf', bom: false });
  assert.equal(readFileText(Buffer.from([0x61, 0xff, 0xfe, 0x62])), null);
  assert.equal(readFileText(Buffer.from([0xc3])), null);
});

test('파일에 쓸 바이트: eol 과 bom 대로 되살리고, 다시 읽으면 같은 글과 같은 해시다', () => {
  const text = '# 제목\n\n본문 한 줄\n';
  for (const [eol, bom] of [['lf', false], ['crlf', false], ['lf', true], ['crlf', true]] as const) {
    const bytes = fileBytes(text, eol, bom);
    assert.equal(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), bom);
    assert.equal(bytes.includes(Buffer.from('\r\n')), eol === 'crlf');
    const back = readFileText(bytes)!;
    assert.deepEqual(back, { text, eol, bom });
    assert.equal(textHash(back.text), textHash(text));
  }
  assert.equal(fileBytes('a\nb', 'crlf', false).toString('utf8'), 'a\r\nb');
});

test('해시는 글의 sha256 이고 줄바꿈 하나만 달라도 다르다', () => {
  assert.equal(textHash(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.notEqual(textHash('a'), textHash('a\n'));
});

test('판단 표(4.1절): 같음/같음은 none, 파일만은 import, 화면만은 write, 둘 다는 conflict. 사람이 고른 prefer 가 있으면 그쪽이다', () => {
  assert.equal(syncDecision(false, false), 'none');
  assert.equal(syncDecision(true, false), 'import');
  assert.equal(syncDecision(false, true), 'write');
  assert.equal(syncDecision(true, true), 'conflict');
  assert.equal(syncDecision(true, true, 'file'), 'import');
  assert.equal(syncDecision(true, true, 'screen'), 'write');
  assert.equal(syncDecision(true, false, 'screen'), 'write');
  // 아무것도 바뀌지 않았으면 prefer 가 있어도 하지 않는다
  assert.equal(syncDecision(false, false, 'screen'), 'none');
});

test('바뀐 줄(4.2절): 앞뒤의 같은 줄을 빼고 가운데의 줄 수, 처음 바뀐 줄 번호, 그 줄들의 앞 몇 줄', () => {
  assert.equal(changedLinesOf('a\nb\nc\n', 'a\nb\nc\n').changedLines, 0);
  assert.deepEqual(changedLinesOf('a\nb\nc\n', 'a\nB\nc\n'), { changedLines: 1, from: 2, lines: ['B'] });
  assert.deepEqual(changedLinesOf('a\nb\nc\n', 'a\nx\ny\nz\nw\nc\n'), { changedLines: 4, from: 2, lines: ['x', 'y', 'z'] });
  // 지우기만 했으면 새 줄이 없다
  assert.deepEqual(changedLinesOf('a\nb\nc\nd\n', 'a\nd\n'), { changedLines: 2, from: 2, lines: [] });
  // 끝의 줄바꿈만 다르면 한 줄로 친다
  assert.equal(changedLinesOf('a\nb', 'a\nb\n').changedLines, 1);
  assert.equal(changedLinesOf('', 'x'.repeat(200)).lines[0].length, 123);
});

test('sync 선언 검사(5.1절): 없으면 받고, 모양이 틀리거나 syncText 와 syncFrom 이 없으면 까닭을 준다. 한도는 코어의 한도를 넘지 않는다', () => {
  assert.equal(syncDeclarationProblem(undefined, { syncText: false, syncFrom: false }), null);
  assert.equal(syncDeclarationProblem(decl, both), null);
  assert.match(syncDeclarationProblem(decl, { syncText: true, syncFrom: false })!, /syncText and syncFrom/);
  assert.match(syncDeclarationProblem('md', both)!, /must be an object/);
  assert.match(syncDeclarationProblem({ ...decl, extensions: [] }, both)!, /extensions/);
  assert.match(syncDeclarationProblem({ ...decl, extensions: ['md'] }, both)!, /with its dot/);
  assert.match(syncDeclarationProblem({ ...decl, extensions: ['.MD'] }, both)!, /lower case/);
  assert.match(syncDeclarationProblem({ ...decl, maxBytes: 0 }, both)!, /maxBytes/);
  assert.match(syncDeclarationProblem({ ...decl, maxBytes: 1.5 }, both)!, /maxBytes/);
  assert.match(syncDeclarationProblem({ ...decl, write: 'yes' }, both)!, /write/);
  assert.match(syncDeclarationProblem({ ...decl, summary: '' }, both)!, /summary/);
  assert.equal(syncLimit(1024), 1024);
  assert.equal(syncLimit(SYNC_MAX_BYTES * 4), SYNC_MAX_BYTES);
});

test('불러올 때의 검사(checkPluginDescription): sync 를 밝혔는데 모양이 틀렸거나 syncText 나 syncFrom 이 없으면 플러그인을 거절한다', async () => {
  const { checkPluginDescription } = await import('../engine/engine.ts');
  const plugin = { manifest: { id: 'x.sync' } } as unknown as Parameters<typeof checkPluginDescription>[1];
  const runnerOf = (sync: unknown, has: string[]) =>
    ({ call: () => ({ operations: [], ...(sync === undefined ? {} : { sync }) }), has: (_p: unknown, name: string) => has.includes(name) }) as unknown as Parameters<typeof checkPluginDescription>[0];
  assert.doesNotThrow(() => checkPluginDescription(runnerOf(undefined, []), plugin));
  assert.doesNotThrow(() => checkPluginDescription(runnerOf(decl, ['syncText', 'syncFrom']), plugin));
  assert.throws(() => checkPluginDescription(runnerOf(decl, ['syncText']), plugin), /Plugin x\.sync declares file sync wrongly: .*syncText and syncFrom/);
  assert.throws(() => checkPluginDescription(runnerOf({ ...decl, maxBytes: -1 }, ['syncText', 'syncFrom']), plugin), /declares file sync wrongly: .*maxBytes/);
});
