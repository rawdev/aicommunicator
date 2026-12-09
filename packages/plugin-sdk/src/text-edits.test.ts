// 글 찾아 바꾸기 도우미(text-edits.ts)의 시험. 차례대로 적용, 한 곳과 모든 곳, 실패의 까닭, 짧은 글의 길이와 한국어와 표시가 든 글을 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PluginRunner, makePlugin, type Manifest } from '../../core/src/runner/runner.ts';
import { applyTextEdits, readTextEdits, textEditFailText, textSnippet, SNIPPET_AROUND, SNIPPET_MAX, TEXT_EDITS_MAX, type TextEditsFail } from './index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

const ok = (r: ReturnType<typeof applyTextEdits>) => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as Extract<typeof r, { ok: true }>;
};
const len = (s: string) => Array.from(s).length;

test('applyTextEdits: 한 곳을 바꾸고 바뀐 곳의 짧은 글을 준다', () => {
  const r = ok(applyTextEdits('월요일에 만난다. 장소는 카페.', [{ find: '월요일', replace: '화요일' }]));
  assert.equal(r.text, '화요일에 만난다. 장소는 카페.');
  assert.deepEqual(r.changes, [{ index: 0, count: 1, snippet: '화요일에 만난다. 장소는 카페.' }]);
});

test('applyTextEdits: all 이면 모든 곳을 바꾸고 수를 준다. all 없이 여러 곳이면 not_unique 와 그 수다', () => {
  const r = ok(applyTextEdits('사과, 배, 사과, 사과', [{ find: '사과', replace: '감', all: true }]));
  assert.equal(r.text, '감, 배, 감, 감');
  assert.equal(r.changes[0].count, 3);
  assert.deepEqual(applyTextEdits('사과, 배, 사과', [{ find: '사과', replace: '감' }]), { ok: false, edit: 0, reason: 'not_unique', count: 2 });
  // 겹쳐 맞는 곳도 모호하므로 센다. all 은 왼쪽부터 겹치지 않게 바꾼다
  assert.deepEqual(applyTextEdits('aaa', [{ find: 'aa', replace: 'b' }]), { ok: false, edit: 0, reason: 'not_unique', count: 2 });
  assert.equal(ok(applyTextEdits('aaa', [{ find: 'aa', replace: 'b', all: true }])).text, 'ba');
  // all 이 false 면 없는 것과 같다
  assert.equal(applyTextEdits('x x', [{ find: 'x', replace: 'y', all: false }]).ok, false);
});

test('applyTextEdits: 없는 글은 not_found, 빈 find 는 empty_find 이고 all 이어도 같다', () => {
  assert.deepEqual(applyTextEdits('가나다', [{ find: '라', replace: '마' }]), { ok: false, edit: 0, reason: 'not_found', count: 0 });
  assert.deepEqual(applyTextEdits('가나다', [{ find: '라', replace: '마', all: true }]), { ok: false, edit: 0, reason: 'not_found', count: 0 });
  assert.deepEqual(applyTextEdits('가나다', [{ find: '', replace: '마' }]), { ok: false, edit: 0, reason: 'empty_find', count: 0 });
  assert.deepEqual(applyTextEdits('', [{ find: '', replace: '마', all: true }]), { ok: false, edit: 0, reason: 'empty_find', count: 0 });
});

test('applyTextEdits: 차례대로 앞의 결과에 적용하고, 뒤에서 실패하면 그 차례를 준다', () => {
  const r = ok(applyTextEdits('하나 둘', [{ find: '하나', replace: '셋' }, { find: '셋 둘', replace: '넷' }]));
  assert.equal(r.text, '넷');
  assert.deepEqual(r.changes.map((c) => c.index), [0, 1]);
  // 둘째는 첫째가 바꾼 뒤의 글에서 찾으므로 옛 글 "하나" 는 없다
  assert.deepEqual(applyTextEdits('하나 둘', [{ find: '하나', replace: '셋' }, { find: '하나', replace: '넷' }]), { ok: false, edit: 1, reason: 'not_found', count: 0 });
  // 지우기(replace "")와 빈 글이 되기도 된다
  assert.equal(ok(applyTextEdits('하나 둘', [{ find: ' 둘', replace: '' }])).text, '하나');
  assert.equal(ok(applyTextEdits('하나', [{ find: '하나', replace: '' }])).text, '');
});

test('applyTextEdits: 바꿀 글의 $& 와 $1 은 글자 그대로다. 찾기는 정규식이 아니다', () => {
  assert.equal(ok(applyTextEdits('값은 x 다', [{ find: 'x', replace: '$& 와 $1 와 $$' }])).text, '값은 $& 와 $1 와 $$ 다');
  assert.equal(ok(applyTextEdits('a.b a*b', [{ find: 'a*b', replace: 'c' }])).text, 'a.b c');
  assert.equal(ok(applyTextEdits('x x', [{ find: 'x', replace: '$&$&', all: true }])).text, '$&$& $&$&');
});

test('applyTextEdits: 표시가 든 글도 글자 그대로 찾고 바꾼다', () => {
  const text = '[철수](n1) 는 [영희](n2) 를 만난다. \\[괄호\\] 도 있다';
  const r = ok(applyTextEdits(text, [{ find: '[영희](n2) 를', replace: '[민수](n3) 를' }, { find: '\\[괄호\\]', replace: '괄호' }]));
  assert.equal(r.text, '[철수](n1) 는 [민수](n3) 를 만난다. 괄호 도 있다');
  assert.match(r.changes[0].snippet, /\[민수\]\(n3\) 를/);
});

test('textSnippet: 앞뒤 SNIPPET_AROUND 자와 ... 을 붙이고, 줄바꿈은 ⏎ 로, 전체는 SNIPPET_MAX 자를 넘지 않는다', () => {
  const pre = '가'.repeat(100);
  const post = '나'.repeat(100);
  const s = textSnippet(`${pre}바뀜${post}`, 100, 102);
  assert.equal(s, `...${'가'.repeat(SNIPPET_AROUND)}바뀜${'나'.repeat(SNIPPET_AROUND)}...`);
  // 가운데가 길면 앞뒤만 남긴다
  const long = `${pre}${'다'.repeat(500)}${post}`;
  const cut = textSnippet(long, 100, 600);
  assert.equal(len(cut), SNIPPET_MAX);
  assert.ok(cut.startsWith(`...${'가'.repeat(SNIPPET_AROUND)}다`));
  assert.ok(cut.endsWith(`다${'나'.repeat(SNIPPET_AROUND)}...`));
  assert.match(cut, /다\.\.\.다/);
  // 줄바꿈과 한 곳 지우기
  assert.equal(textSnippet('첫 줄\r\n둘째 줄\n셋째', 4, 4), '첫 줄⏎둘째 줄⏎셋째');
  // 짧은 글은 그대로다
  assert.equal(textSnippet('abc', 1, 2), 'abc');
  // 글자는 코드 포인트로 다룬다. 이모지가 반으로 잘리지 않는다
  const emoji = `${'😀'.repeat(40)}x${'😀'.repeat(40)}`;
  const e = textSnippet(emoji, 80, 81);
  assert.equal(e, `...${'😀'.repeat(SNIPPET_AROUND)}x${'😀'.repeat(SNIPPET_AROUND)}...`);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(e), '짝 없는 앞 대리 문자가 없다');
});

test('applyTextEdits: 긴 글을 고쳐도 짧은 글은 한도 안이고 글 전체를 담지 않는다', () => {
  const body = `${'긴 메모 글입니다. '.repeat(200)}여기를 고친다${' 뒤의 글.'.repeat(200)}`;
  const r = ok(applyTextEdits(body, [{ find: '여기를 고친다', replace: '여기를 고쳤다\n둘째 줄' }]));
  const snip = r.changes[0].snippet;
  assert.ok(len(snip) <= SNIPPET_MAX, snip);
  assert.match(snip, /여기를 고쳤다⏎둘째 줄/);
  assert.ok(snip.length < body.length / 10);
  // all 은 첫 곳의 짧은 글이다
  const many = ok(applyTextEdits(`${'가'.repeat(50)}X${'나'.repeat(50)}X`, [{ find: 'X', replace: 'Y', all: true }]));
  assert.equal(many.changes[0].count, 2);
  assert.equal(many.changes[0].snippet, `...${'가'.repeat(SNIPPET_AROUND)}Y${'나'.repeat(SNIPPET_AROUND)}...`);
});

test('readTextEdits: 모양을 검사하고 모르는 칸과 너무 많은 수를 거절한다', () => {
  assert.deepEqual(readTextEdits([{ find: 'a', replace: 'b' }, { find: 'c', replace: '', all: true }, { find: 'd', replace: 'e', all: false }]), {
    ok: true,
    edits: [{ find: 'a', replace: 'b' }, { find: 'c', replace: '', all: true }, { find: 'd', replace: 'e' }],
  });
  const bad: Array<[unknown, RegExp]> = [
    [undefined, /non-empty list/],
    [[], /non-empty list/],
    ['a', /non-empty list/],
    [Array.from({ length: TEXT_EDITS_MAX + 1 }, () => ({ find: 'a', replace: 'b' })), new RegExp(`up to ${TEXT_EDITS_MAX}`)],
    [[null], /edits\[0\] is not an object/],
    [[{ find: 'a', replace: 'b' }, { old_string: 'a', new_string: 'b' }], /edits\[1\] has unknown fields: old_string, new_string/],
    [[{ find: 1, replace: 'b' }], /edits\[0\]\.find must be text/],
    [[{ find: 'a' }], /edits\[0\]\.replace must be text/],
    [[{ find: 'a', replace: 'b', all: 'yes' }], /edits\[0\]\.all must be true or false/],
  ];
  for (const [value, want] of bad) {
    const r = readTextEdits(value);
    assert.equal(r.ok, false, JSON.stringify(value));
    assert.match((r as { message: string }).message, want);
  }
  assert.equal(readTextEdits([{ find: 'a', replace: 'b' }, { find: 'a', replace: 'b' }], 1).ok, false, 'max 를 줄 수 있다');
});

test('textEditFailText: 차례, 까닭, 맞은 수, 다시 읽는 방법을 적는다', () => {
  const f = (edit: number, reason: TextEditsFail['reason'], count: number): TextEditsFail => ({ ok: false, edit, reason, count });
  const reread = 'Read the memo again with read_memos (ids: ["memo3"])';
  const notFound = textEditFailText(f(0, 'not_found', 0), reread);
  assert.match(notFound, /^edits\[0\]: find matches no place \(0 matches\)\./);
  assert.ok(notFound.includes(reread));
  assert.doesNotMatch(notFound, /in order/);
  assert.match(textEditFailText(f(2, 'not_found', 0), reread), /Edits apply in order, so it was searched in the text after edits\[0\] to edits\[1\]\./);
  assert.match(textEditFailText(f(1, 'not_found', 0), reread), /Edits apply in order, so it was searched in the text after edits\[0\]\./);
  const many = textEditFailText(f(1, 'not_unique', 3), reread);
  assert.match(many, /^edits\[1\]: find matches 3 places\. Add more of the text around it/);
  assert.match(many, /all: true/);
  assert.match(textEditFailText(f(0, 'empty_find', 0), reread), /^edits\[0\]: find is empty/);
  for (const r of ['not_found', 'not_unique', 'empty_find'] as const) assert.match(textEditFailText(f(0, r, 0), reread), /Nothing was changed$/);
});

test('QuickJS(코어의 플러그인 실행기)에서도 V8 과 같은 결과를 낸다(esbuild 로 묶은 논리)', async () => {
  const { build } = await import('esbuild');
  const contents = [
    "import { applyTextEdits, readTextEdits, textEditFailText } from './index.ts';",
    'globalThis.__aicPlugin = { renderOutput(state, req) {',
    '  const v = req.view;',
    '  const read = readTextEdits(v.edits);',
    '  const res = read.ok ? applyTextEdits(v.text, read.edits) : read;',
    "  return { ok: true, content: JSON.stringify(res.ok === false && 'reason' in res ? { res, text: textEditFailText(res, 'Read again') } : res) };",
    '} };',
  ].join('\n');
  const made = await build({ stdin: { contents, resolveDir: here, loader: 'ts' }, bundle: true, format: 'iife', target: 'es2022', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['import'], legalComments: 'none', logLevel: 'warning', write: false });
  const runner = await PluginRunner.create();
  const plugin = makePlugin({ id: 'test.text-edits', version: '0.0.1', logic: 'logic.js' } as Manifest, made.outputFiles[0].text);
  const run = (text: string, edits: unknown) =>
    JSON.parse((runner.call(plugin, 'renderOutput', [{ records: {} }, { format: 'html', revision: 'r1', view: { text, edits } }]) as unknown as { content: string }).content);
  const long = `${'😀 한글 '.repeat(30)}[철수](n1) 는\r\n월요일에 $& 간다${' 끝'.repeat(40)}`;
  const cases: Array<[string, unknown]> = [
    [long, [{ find: '월요일', replace: '화요일\n둘째' }, { find: '끝', replace: '$1', all: true }]],
    [long, [{ find: '한글', replace: 'x' }]],
    ['abc', [{ find: 'z', replace: 'y' }]],
    ['abc', [{ old_string: 'a' }]],
  ];
  for (const [text, edits] of cases) {
    const read = readTextEdits(edits);
    const res = read.ok ? applyTextEdits(text, read.edits) : read;
    const want = res.ok === false && 'reason' in res ? { res, text: textEditFailText(res, 'Read again') } : res;
    assert.deepEqual(run(text, edits), JSON.parse(JSON.stringify(want)), JSON.stringify(edits));
  }
});
