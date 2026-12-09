// read_memos 의 찾기(query)는 메모 전체가 아니라 글자 수와 단어가 맞은 곳의 짧은 글만 돌려준다(rawdev 2026-12-09). 찾아서 어디 있는지
// 알고, core.memo.edit 로 고치고, 고친 답의 짧은 글로 확인하면 메모 전체를 읽지 않아도 된다. 짧은 글은 read_memos 가 보이는 글(표시 포함)
// 에서 잘라 find 에 그대로 쓸 수 있다. ids 를 주면 전처럼 글 전체다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SNIPPET_MAX } from '@aic/plugin-sdk';
import { MEMO_FOUND_NOTE, MEMO_FOUND_SNIPPETS } from '../../packages/core/src/reads/reads.ts';
import { ok, sample, world, type World } from './helpers.ts';

const contentOf = (w: World, id: string) => w.tx(async (t) => (await w.engine.history.view(t, w.ai.participant)).get(id)?.content as any);
const addMemos = async (w: World, base: string, texts: string[]) => {
  const r = ok(await w.apply(w.ai, base, texts.map((text, i) => ({ op: 'core.memo.add', as: `$m${i}`, input: { text } }))));
  return { ids: texts.map((_, i) => r.ids[`$m${i}`]), rev: r.revision };
};
const memoLines = (text: string) => text.split('\n').filter((l) => l.startsWith('- ('));
/** 찾기의 메모 한 줄에서 따옴표 안의 짧은 글들. */
const piecesOf = (line: string) => [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
/** 짧은 글의 앞뒤 ... 을 뗀다. */
const inner = (piece: string) => piece.replace(/^\.\.\./, '').replace(/\.\.\.$/, '');

test('찾기: 긴 메모는 글 전체가 아니라 글자 수와 맞은 곳의 짧은 글만 싣고, 첫 줄 다음에 안내가 한 줄 있다', async () => {
  const w = await world();
  const s = await sample(w);
  const head = '앞부분의 긴 글이다. '.repeat(200);
  const tail = ' 뒷부분의 긴 글이다.'.repeat(200);
  const long = `${head}여기에 등대가 있다${tail}`;
  const { ids } = await addMemos(w, s.rev, [long, '등대가 없는 짧은 메모는 아니다', '상관없는 메모']);
  const found = await w.reads.readMemoPage(w.ai, { query: '등대' });
  assert.equal(found.matched, 2);
  const lines = found.text.split('\n');
  assert.equal(lines[0], 'Memo box: 3 memos, of the 2 picked, number 1 to 2');
  assert.equal(lines[1], MEMO_FOUND_NOTE);
  const [first, second] = memoLines(found.text);
  // 맞은 곳 앞뒤로 30자씩이다
  assert.equal(first, `- (${ids[0]}, ${[...long].length} chars) "...${`${head}여기에 `.slice(-30)}등대${`가 있다${tail}`.slice(0, 30)}..."`);
  assert.ok(first.length < SNIPPET_MAX + 40, first);
  assert.ok(!found.text.includes(head.slice(0, 100)), '글 전체를 싣지 않는다');
  // 짧은 메모는 잘린 곳이 없어 ... 이 없다
  assert.equal(second, `- (${ids[1]}, 17 chars) "등대가 없는 짧은 메모는 아니다"`);
  assert.ok(found.text.length < 600, `${found.text.length}`);
});

test('찾기: 짧은 글을 core.memo.edit 의 find 에 그대로 쓰면 고쳐진다. 표시와 줄바꿈도 read_memos 의 모양이다', async () => {
  const w = await world();
  const s = await sample(w);
  const filler = '이야기의 배경을 설명하는 긴 글. '.repeat(80);
  const { ids, rev } = await addMemos(w, s.rev, [`${filler}[철수](${s.$철수}) 는 등대지기가 된다.\n다음 날 아침이다.${filler}`]);
  const found = await w.reads.readMemoPage(w.ai, { query: '등대지기' });
  const [line] = memoLines(found.text);
  const [piece] = piecesOf(line);
  assert.ok(piece.includes(`[철수](${s.$철수}) 는 등대지기가 된다.⏎다음 날 아침이다.`), piece);
  // ⏎ 앞까지를 그대로 찾는다. 표시 [철수](n1) 도 보이는 모양 그대로다
  const find = inner(piece).split('⏎')[0].slice(-30);
  assert.ok(find.includes(`[철수](${s.$철수})`), find);
  const r = ok(await w.apply(w.ai, rev, [{ op: 'core.memo.edit', input: { memo: ids[0], edits: [{ find, replace: find.replace('등대지기가', '등대 관리인이') }] } }]));
  assert.match(r.summary, /등대 관리인/);
  const text = (await contentOf(w, ids[0])).text;
  assert.deepEqual(text.slice(0, 2), [filler, { ref: s.$철수, text: '철수' }]);
  assert.equal(text[2], ` 는 등대 관리인이 된다.\n다음 날 아침이다.${filler}`);
  // 고친 뒤 다시 찾으면 바뀐 글이 보인다
  assert.match((await w.reads.readMemoPage(w.ai, { query: '관리인' })).text, /등대 관리인이 된다\.⏎다음/);
  assert.equal((await w.reads.readMemoPage(w.ai, { query: '등대지기' })).matched, 0);
});

test('찾기: 여러 메모의 같은 낱말은 찾은 뒤 core.memo.edit 의 all 로 바꾼다. 메모 전체를 읽지 않는다', async () => {
  const w = await world();
  const s = await sample(w);
  const { ids, rev } = await addMemos(w, s.rev, ['바람이 분다. 김선장이 배를 탄다. 김선장은 웃는다', '항구에서 김선장을 만났다', '다른 메모']);
  const found = await w.reads.readMemoPage(w.ai, { query: '김선장' });
  const picked = memoLines(found.text).map((l) => /^- \(([^,]+),/.exec(l)![1]);
  assert.deepEqual(picked, ids.slice(0, 2));
  const r = ok(await w.apply(w.ai, rev, picked.map((memo) => ({ op: 'core.memo.edit', input: { memo, edits: [{ find: '김선장', replace: '박선장', all: true }] } }))));
  assert.equal(r.summary.split('박선장').length - 1 >= 2, true, r.summary);
  assert.deepEqual((await contentOf(w, ids[0])).text, ['바람이 분다. 박선장이 배를 탄다. 박선장은 웃는다']);
  assert.deepEqual((await contentOf(w, ids[1])).text, ['항구에서 박선장을 만났다']);
});

test('찾기: 맞은 곳이 많으면 짧은 글은 정한 수까지이고 나머지는 수만 적는다. 단어마다 처음 맞은 곳이 먼저 든다', async () => {
  const w = await world();
  const s = await sample(w);
  const gap = ' 사이를 채우는 아주 긴 글입니다 사이를 채우는 아주 긴 글입니다 ';
  const text = `${Array.from({ length: 6 }, (_, i) => `고래${i}`).join(gap)}${gap}마지막에 한 번 나오는 상어`;
  const { ids } = await addMemos(w, s.rev, [text]);
  const many = await w.reads.readMemoPage(w.ai, { query: '고래' });
  const [line] = memoLines(many.text);
  const pieces = piecesOf(line);
  assert.equal(pieces.length, MEMO_FOUND_SNIPPETS);
  assert.deepEqual(pieces.map((p) => /고래\d/.exec(p)![0]), ['고래0', '고래1', '고래2'], '앞에서부터');
  assert.match(line, new RegExp(`^- \\(${ids[0]}, ${[...text].length} chars\\) ".*" \\(3 more matches\\)$`));
  // 두 단어면 뒤의 단어가 처음 맞은 곳도 싣는다
  const two = memoLines((await w.reads.readMemoPage(w.ai, { query: '상어 고래' })).text)[0];
  const twoPieces = piecesOf(two);
  assert.equal(twoPieces.length, MEMO_FOUND_SNIPPETS);
  assert.ok(twoPieces.at(-1)!.includes('상어'), two);
  assert.ok(twoPieces[0].includes('고래0') && twoPieces[1].includes('고래1'), two);
  assert.match(two, /\(4 more matches\)$/);
  // 한 번만 맞으면 수를 적지 않는다
  assert.doesNotMatch(memoLines((await w.reads.readMemoPage(w.ai, { query: '상어' })).text)[0], /more match/);
});

test('찾기: 가까운 맞은 곳은 짧은 글 하나로 묶고, 대소문자를 무시하고, 한국어 여러 단어도 찾는다', async () => {
  const w = await world();
  const s = await sample(w);
  const texts = ['서울의 Coffee 가게와 부산의 coffee 가게', 'COFFEE 는 없고 차만 있다', '부산 바다'];
  const { ids } = await addMemos(w, s.rev, texts);
  const found = await w.reads.readMemoPage(w.ai, { query: 'coffee' });
  assert.deepEqual(memoLines(found.text), [`- (${ids[0]}, 28 chars) "${texts[0]}"`, `- (${ids[1]}, 17 chars) "${texts[1]}"`], '두 곳이 가까워 하나로 묶었다');
  const both = await w.reads.readMemoPage(w.ai, { query: '부산 가게' });
  assert.deepEqual(memoLines(both.text), [`- (${ids[0]}, 28 chars) "${texts[0]}"`]);
});

test('ids 를 주면 글 전체다. query 를 함께 주면 그중 맞는 것만이고 여전히 글 전체다', async () => {
  const w = await world();
  const s = await sample(w);
  const long = `${'긴 글. '.repeat(100)}등대${' 긴 글.'.repeat(100)}`;
  const { ids } = await addMemos(w, s.rev, [long, '등대가 아닌 메모']);
  const full = await w.reads.readMemoPage(w.ai, { ids: [ids[0]] });
  assert.equal(full.text, `Memo box: 2 memos, of the 1 picked, number 1 to 1\n- (${ids[0]}) ${long}`);
  const both = await w.reads.readMemoPage(w.ai, { ids, query: '등대' });
  assert.equal(both.text, `Memo box: 2 memos, of the 2 picked, number 1 to 2\n- (${ids[0]}) ${long}\n- (${ids[1]}) 등대가 아닌 메모`);
  const one = await w.reads.readMemoPage(w.ai, { ids, query: '아닌' });
  assert.equal(one.text, `Memo box: 2 memos, of the 1 picked, number 1 to 1\n- (${ids[1]}) 등대가 아닌 메모`);
  // query 가 없으면 쪽 읽기도 전처럼 글 전체다
  assert.ok((await w.reads.readMemoPage(w.ai, {})).text.includes(`- (${ids[0]}) ${long}`));
});

test('찾기: 단어가 id 나 스티커 칸에만 맞으면 글의 처음을 보이고, 스티커 칸은 전처럼 붙는다', async () => {
  const w = await world();
  const s = await sample(w);
  const text = '스티커를 붙인 메모의 글은 이렇게 길게 이어지고 끝은 보이지 않는다';
  const { ids, rev } = await addMemos(w, s.rev, [text]);
  ok(await w.apply(w.ai, rev, [{ op: 'sticker.add', input: { memo: ids[0], target: s.$장면1 } }]));
  const shown = (await w.reads.readMemoPage(w.ai, { ids })).text;
  const where = / \[stickers [^\]]+\]$/.exec(shown)![0];
  const byId = memoLines((await w.reads.readMemoPage(w.ai, { query: ids[0] })).text);
  assert.deepEqual(byId, [`- (${ids[0]}, ${[...text].length} chars) no match in the text, it starts "${text.slice(0, 30)}..."${where}`]);
  const bySticker = memoLines((await w.reads.readMemoPage(w.ai, { query: '스티커를 stickers' })).text);
  assert.deepEqual(bySticker, [`- (${ids[0]}, ${[...text].length} chars) "${text.slice(0, '스티커를'.length + 30)}..."${where}`]);
});
