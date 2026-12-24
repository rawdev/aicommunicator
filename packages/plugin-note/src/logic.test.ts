// 노트의 조작과 검사, AI 읽기, 첨삭의 받아들이기와 위치 잃기, 선택 설명, 표 내보내기. 실제 코어 엔진과 격리 실행기(QuickJS)에 올려 돌린다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StateSnapshot } from '@aic/plugin-sdk';
import { pluginSnapshot, Undos } from '../../core/src/index.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { exportWork, importStorage } from '../../core/src/store/transfer.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { note } from './load.ts';
import { noteInline, noteInlinePlain, noteInlineWiden } from './inline.js';
import { noteAnchorState, noteFrame, noteWidthOf } from './note.js';

type Step = { op: string; as?: string; input?: Record<string, unknown> };
const blank = () => world('sqlite::memory:', [note]);
// 참여자마다 아직 공통에 들지 않은 변경이 따로 있으므로, 마지막으로 조작한 쪽의 보기로 읽는다
const lastBy = new WeakMap<World, 'ai' | 'human'>();
const send = async (w: World, steps: Step[]) => { lastBy.set(w, 'ai'); return w.apply(w.ai, await w.latest(), steps); };
const person = async (w: World, steps: Step[]) => { lastBy.set(w, 'human'); return w.apply(w.human, await w.latest(), steps); };
const snap = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant), 'p1'));
const records = async (w: World, type: string) =>
  [...(await w.tx((t) => w.engine.history.view(t, (lastBy.get(w) === 'human' ? w.human : w.ai).participant))).values()].filter((r) => r.type === type).map((r) => ({ id: r.id, ...(r.content as Record<string, any>) }) as Record<string, any>);
const block = async (w: World, id: string) => (await records(w, 'block')).find((b) => b.id === id)!;
const mark = async (w: World, id: string) => (await records(w, 'mark')).find((b) => b.id === id)!;
/** 읽기 글에서 플러그인이 쓴 부분. 앞의 머리 줄과 뒤의 메모함은 코어가 빈 줄을 두고 붙인다. */
const read = async (w: World, scope?: string) => (await w.reads.readConcept(lastBy.get(w) === 'human' ? w.human : w.ai, scope ? { target: scope } : null)).text.split('\n\n')[1];
const callExtra = (method: string, args: unknown[]) => runner.call(note, method as 'describe', args as []) as any;

const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-note-logic-'));
after(() => fs.rmSync(fileDir, { recursive: true, force: true }));
let fileCount = 0;
async function addFile(w: World, data: string | Uint8Array, name: string) {
  fileCount += 1;
  const p = path.join(fileDir, `${fileCount}.bin`);
  fs.writeFileSync(p, data);
  return (await new WorkFiles(w.engine, w.reads).add(w.ai, p, name)).file;
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** 풀이 노트: 제목, 글, 수식, 표, 표를 그리는 차트. */
async function withSolution() {
  const w = await blank();
  ok(await send(w, [
    { op: 'note.set', input: { title: 'Quadratic' } },
    { op: 'block.add', input: { kind: 'heading', text: 'Solve x^2 - 3x + 2 = 0' } },
    { op: 'block.add', input: { kind: 'text', text: 'We need two numbers with product **2** and sum $-3$. The sum is -3.' } },
    { op: 'block.add', input: { kind: 'math', tex: 'x^2 - 3x + 2 = (x+1)(x-2)' } },
    { op: 'block.add', as: '$t', input: { kind: 'table', columns: [{ name: 'x', type: 'number' }, { name: 'f(x)', type: 'number' }], rows: [[0, 2], [1, 0], [2, 1], [3, 2]], caption: 'Values' } },
    { op: 'block.add', input: { kind: 'chart', table: '$t', chart: { kind: 'line', x: 'x', y: ['f(x)'] } } },
  ]));
  return w;
}

test('처음 상태와 describe: 노트 nt1 이 있고 비었다고 읽으며, describe 의 block.add 예는 그대로 통과한다', async () => {
  const w = await blank();
  assert.deepEqual(await records(w, 'note'), [{ id: 'nt1', title: '', width: 800 }]);
  assert.match(await read(w), /^Note nt1, no title, 0 blocks, 800 px wide\.\n.*\nThe note is empty\. Add blocks with block\.add/);
  const desc = callExtra('describe', []);
  assert.equal(desc.id, 'aic.note');
  assert.deepEqual(desc.operations.map((o: { op: string }) => o.op), ['block.add', 'block.set', 'cells.set', 'block.move', 'block.remove', 'mark.add', 'mark.update', 'mark.remove', 'mark.accept', 'mark.dismiss', 'stroke.add', 'stroke.remove', 'stroke.attach', 'stroke.clear', 'note.set', 'output.add', 'output.remove']);
  assert.match(desc.aiGuide, /read_selection/);
  assert.equal(desc.data.exports.shape, 'table');
  const r = ok(await send(w, desc.operations[0].example));
  assert.equal(r.summary.split('. ').length >= 5, true);
  const blocks = await records(w, 'block');
  assert.deepEqual(blocks.map((b) => b.kind), ['heading', 'text', 'math', 'table', 'chart']);
  assert.equal(blocks[4].table, blocks[3].id, 'the chart points at the real id of the table made with "as"');
  await w.storage.close();
});

test('block.add: 차례(after, start), 종류마다 칸 검사, 열 이름 겹침과 차트의 열과 그림 파일을 거절한다', async () => {
  const w = await withSolution();
  ok(await send(w, [{ op: 'block.add', input: { kind: 'divider', after: 'start' } }]));
  ok(await send(w, [{ op: 'block.add', input: { kind: 'text', text: 'Between.', after: 'bk2' } }]));
  const order = (await records(w, 'block')).sort((a, b) => a.order - b.order).map((b) => b.id);
  assert.deepEqual(order, ['bk6', 'bk1', 'bk2', 'bk7', 'bk3', 'bk4', 'bk5']);
  fail(await send(w, [{ op: 'block.add', input: { kind: 'poem', text: 'x' } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'block.add', input: { kind: 'text', text: '  ' } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'block.add', input: { kind: 'text', text: 'x', tex: 'y' } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'block.add', input: { kind: 'heading', text: 'x', level: 4 } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'block.add', input: { kind: 'table', columns: ['a', 'a'], rows: [] } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'block.add', input: { kind: 'table', columns: ['a', 'b'], rows: [[1]] } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'block.add', input: { kind: 'chart', table: 'bk4', chart: { kind: 'bar', x: 'x', y: ['nope'] } } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'block.add', input: { kind: 'chart', table: 'bk2', chart: { kind: 'bar', x: 'x', y: ['f(x)'] } } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'block.add', input: { kind: 'chart', table: 'bk4', columns: ['a'], rows: [], chart: { kind: 'bar', x: 'a', y: ['a'] } } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'block.add', input: { kind: 'image', file: 'file-9', alt: 'x' } }]), 'TARGET_NOT_FOUND');
  fail(await send(w, [{ op: 'block.add', input: { kind: 'image', file: 'https://example.com/a.png' } }]), 'INVALID_INPUT');
  const txt = await addFile(w, 'hello', 'a.txt');
  fail(await send(w, [{ op: 'block.add', input: { kind: 'image', file: txt.id } }]), 'INVALID_INPUT');
  const pic = await addFile(w, PNG, 'dot.png');
  const r = ok(await send(w, [{ op: 'block.add', input: { kind: 'image', file: pic.id, alt: 'A dot', width: 200 } }]));
  assert.match(r.summary, /^Added picture bk8 file-\d+ "A dot" at the end\.$/);
  assert.match(await read(w, 'bk8'), /\(bk8\) picture file-\d+ "dot\.png", picture 1 x 1, description "A dot", shown 200 px wide/);
  // 차트가 자기 데이터를 가지면 숫자 글은 수가 된다
  ok(await send(w, [{ op: 'block.add', input: { kind: 'chart', columns: ['Month', { name: 'Sales', type: 'number', unit: 'USD' }], rows: [['Jan', '10'], ['Feb', 12]], chart: { kind: 'bar', x: 'Month', y: 'Sales' } } }]));
  const own = await block(w, 'bk9');
  assert.deepEqual(own.rows, [['Jan', 10], ['Feb', 12]]);
  assert.deepEqual(own.chart, { kind: 'bar', x: 'Month', y: ['Sales'] });
  await w.storage.close();
});

test('한도: 블록 300개, 차트 20개, 내용 1MB 를 넘으면 거절한다', async () => {
  const w = await blank();
  ok(await send(w, Array.from({ length: 300 }, (_, i) => ({ op: 'block.add', input: { kind: 'text', text: `p${i}` } }))));
  fail(await send(w, [{ op: 'block.add', input: { kind: 'divider' } }]), 'INVALID_STATE');
  await w.storage.close();
  const w2 = await blank();
  ok(await send(w2, [{ op: 'block.add', as: '$t', input: { kind: 'table', columns: ['a', 'b'], rows: [[1, 2]] } }, ...Array.from({ length: 20 }, () => ({ op: 'block.add', input: { kind: 'chart', table: '$t', chart: { kind: 'bar', x: 'a', y: ['b'] } } }))]));
  const r = fail(await send(w2, [{ op: 'block.add', input: { kind: 'chart', table: 'bk1', chart: { kind: 'bar', x: 'a', y: ['b'] } } }]), 'INVALID_STATE');
  assert.match(r.summary, /up to 20 charts/);
  const big = 'x'.repeat(19000);
  const r2 = fail(await send(w2, Array.from({ length: 60 }, () => ({ op: 'block.add', input: { kind: 'text', text: big } }))), 'INVALID_STATE');
  assert.match(r2.summary, /up to 1 MB/);
  await w2.storage.close();
});

test('block.set 과 cells.set: 고친 칸만 바뀌고, 차트가 쓰는 열을 없애는 표 고치기와 차트가 그리는 표 지우기는 거절한다', async () => {
  const w = await withSolution();
  ok(await send(w, [{ op: 'block.set', input: { block: 'bk1', level: 2 } }]));
  assert.deepEqual(await block(w, 'bk1'), { id: 'bk1', kind: 'heading', order: 1, text: 'Solve x^2 - 3x + 2 = 0', level: 2 });
  fail(await send(w, [{ op: 'block.set', input: { block: 'bk1', tex: 'x' } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'block.set', input: { block: 'bk1' } }]), 'INVALID_INPUT');
  ok(await send(w, [{ op: 'cells.set', input: { block: 'bk4', cells: [{ row: 3, column: 'f(x)', value: '0' }] } }]));
  assert.deepEqual((await block(w, 'bk4')).rows, [[0, 2], [1, 0], [2, 0], [3, 2]]);
  fail(await send(w, [{ op: 'cells.set', input: { block: 'bk4', cells: [{ row: 9, column: 'x', value: 1 }] } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'cells.set', input: { block: 'bk4', cells: [{ row: 1, column: 'y', value: 1 }] } }]), 'TARGET_NOT_FOUND');
  const r = fail(await send(w, [{ op: 'block.set', input: { block: 'bk4', columns: ['a', 'b'], rows: [] } }]), 'INVALID_STATE');
  assert.match(r.summary, /Chart bk5 draws columns "x", "f\(x\)" of bk4, which the table does not have/);
  // 같은 요청에서 차트도 고치면 된다
  ok(await send(w, [{ op: 'block.set', input: { block: 'bk4', columns: ['a', 'b'], rows: [[1, 2]] } }, { op: 'block.set', input: { block: 'bk5', chart: { kind: 'bar', x: 'a', y: ['b'] } } }]));
  fail(await send(w, [{ op: 'block.remove', input: { block: 'bk4' } }]), 'INVALID_STATE');
  ok(await send(w, [{ op: 'block.remove', input: { block: 'bk5' } }, { op: 'block.remove', input: { block: 'bk4' } }]));
  // 차트를 자기 데이터로 바꾼다
  ok(await send(w, [{ op: 'block.add', as: '$c', input: { kind: 'table', columns: ['k', 'v'], rows: [['a', 1]] } }, { op: 'block.add', input: { kind: 'chart', table: '$c', chart: { kind: 'pie', x: 'k', y: ['v'] } } }]));
  ok(await send(w, [{ op: 'block.set', input: { block: 'bk7', table: null, columns: ['k', 'v'], rows: [['b', 3]] } }]));
  const c = await block(w, 'bk7');
  assert.equal(c.table, undefined);
  assert.deepEqual(c.rows, [['b', 3]]);
  await w.storage.close();
});

test('block.move: 사이의 차례가 좁아지면 모두 다시 매긴다', async () => {
  const w = await blank();
  ok(await send(w, [{ op: 'block.add', input: { kind: 'text', text: 'A' } }, { op: 'block.add', input: { kind: 'text', text: 'B' } }]));
  // B 바로 앞에 60번 넣으면 반으로 나누는 차례가 바닥나 다시 매긴다
  for (let i = 0; i < 60; i += 1) ok(await send(w, [{ op: 'block.add', input: { kind: 'text', text: `n${i}`, after: 'bk1' } }]));
  const list = (await records(w, 'block')).sort((a, b) => a.order - b.order);
  assert.equal(list[0].text, 'A');
  assert.equal(list[1].text, 'n59');
  assert.equal(list[61].text, 'B');
  assert.equal(new Set(list.map((b) => b.order)).size, 62);
  ok(await send(w, [{ op: 'block.move', input: { block: 'bk2', after: 'start' } }]));
  assert.equal((await records(w, 'block')).sort((a, b) => a.order - b.order)[0].text, 'B');
  fail(await send(w, [{ op: 'block.move', input: { block: 'bk2', after: 'bk2' } }]), 'INVALID_INPUT');
  await w.storage.close();
});

test('mark.add: 자리를 quote, occurrence, row, column 으로 정하고 종류와 맞지 않으면 거절한다', async () => {
  const w = await withSolution();
  let r = ok(await send(w, [{ op: 'mark.add', input: { block: 'bk3', kind: 'replace', quote: '(x+1)', text: '(x-1)', comment: 'Sign.' } }]));
  assert.match(r.summary, /^Added correction mk1 \(replace\) on bk3, LaTeX "\(x\+1\)" \(characters 15 to 20\)\.$/);
  assert.deepEqual((await mark(w, 'mk1')).anchor, { at: 'math', from: 15, to: 20, quote: '(x+1)' });
  const many = fail(await send(w, [{ op: 'mark.add', input: { block: 'bk2', kind: 'underline', quote: '-3' } }]), 'INVALID_INPUT');
  assert.match(many.summary, /occurs 2 times/);
  ok(await send(w, [{ op: 'mark.add', input: { block: 'bk2', kind: 'underline', quote: '-3', occurrence: 2 } }]));
  assert.deepEqual((await mark(w, 'mk2')).anchor, { at: 'text', from: 64, to: 66, quote: '-3' });
  const miss = fail(await send(w, [{ op: 'mark.add', input: { block: 'bk2', kind: 'comment', quote: 'product 2', comment: 'x' } }]), 'TARGET_NOT_FOUND');
  assert.match(miss.summary, /Copy the exact characters/);
  ok(await send(w, [{ op: 'mark.add', input: { block: 'bk4', kind: 'replace', row: 3, column: 'f(x)', text: '0' } }]));
  assert.deepEqual((await mark(w, 'mk3')).anchor, { at: 'cell', row: 3, column: 'f(x)', quote: '1' });
  ok(await send(w, [{ op: 'mark.add', input: { block: 'bk4', kind: 'delete', row: 4 } }]));
  assert.deepEqual((await mark(w, 'mk4')).anchor, { at: 'row', row: 4, quote: '3 | 2' });
  ok(await send(w, [{ op: 'mark.add', input: { block: 'bk5', kind: 'comment', row: 3, column: 'f(x)', comment: 'This point is off.' } }]));
  assert.deepEqual((await mark(w, 'mk5')).anchor, { at: 'value', row: 3, column: 'f(x)', quote: '1' });
  fail(await send(w, [{ op: 'mark.add', input: { block: 'bk5', kind: 'comment', row: 3, column: 'x', comment: 'x' } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'mark.add', input: { block: 'bk4', kind: 'replace', row: 2, text: 'x' } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'mark.add', input: { block: 'bk4', kind: 'comment', quote: 'x', comment: 'x' } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'mark.add', input: { block: 'bk2', kind: 'comment' } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'mark.add', input: { block: 'bk2', kind: 'replace', quote: 'sum' } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'mark.add', input: { block: 'bk2', kind: 'ink', strokes: [[[0, 0]]] } }]), 'INVALID_INPUT');
  ok(await send(w, [{ op: 'mark.add', input: { block: 'bk1', kind: 'ink', strokes: [[[0, 0.5], [0.5, 1.2], [1, 0]]] } }]));
  const text = await read(w);
  assert.match(text, /Corrections: 6 open, 0 accepted, 0 dismissed\./);
  assert.match(text, /\(mk1\) replace on bk3, LaTeX "\(x\+1\)" \(characters 15 to 20\): replace with "\(x-1\)"\. Comment: "Sign\."/);
  assert.match(text, /\(mk6\) ink on the whole block bk1: 1 stroke/);
  await w.storage.close();
});

test('mark.accept: 사람의 조작으로 본문을 고치고, 같은 블록의 뒤 첨삭은 자리를 옮기며, 위치를 잃은 첨삭은 받아들이지 않는다', async () => {
  const w = await withSolution();
  ok(await send(w, [
    { op: 'mark.add', input: { block: 'bk2', kind: 'replace', quote: '**2**', text: '**+2**' } },
    { op: 'mark.add', input: { block: 'bk2', kind: 'underline', quote: 'The sum is' } },
    { op: 'mark.add', input: { block: 'bk3', kind: 'replace', quote: '(x+1)', text: '(x-1)' } },
    { op: 'mark.add', input: { block: 'bk4', kind: 'replace', row: 3, column: 'f(x)', text: '0' } },
    { op: 'mark.add', input: { block: 'bk5', kind: 'comment', row: 4, column: 'f(x)', comment: 'ok' } },
    { op: 'mark.add', input: { block: 'bk4', kind: 'delete', row: 1 } },
    { op: 'mark.add', input: { block: 'bk2', kind: 'insert', text: 'Then factor.' } },
  ]));
  let r = ok(await person(w, [{ op: 'mark.accept', input: { mark: 'mk1' } }]));
  assert.match(r.summary, /^Accepted correction mk1\. Replaced "\*\*2\*\*" with "\*\*\+2\*\*" in bk2\.$/);
  assert.equal((await block(w, 'bk2')).text, 'We need two numbers with product **+2** and sum $-3$. The sum is -3.');
  assert.equal((await mark(w, 'mk1')).state, 'accepted');
  // 뒤의 밑줄은 한 글자 뒤로 옮겨져 그대로 맞는다
  const under = await mark(w, 'mk2');
  assert.deepEqual(under.anchor, { at: 'text', from: 54, to: 64, quote: 'The sum is' });
  ok(await person(w, [{ op: 'mark.accept', input: { mark: 'mk3' } }]));
  assert.equal((await block(w, 'bk3')).tex, 'x^2 - 3x + 2 = (x-1)(x-2)');
  ok(await person(w, [{ op: 'mark.accept', input: { mark: 'mk4' } }]));
  assert.deepEqual((await block(w, 'bk4')).rows[2], [2, 0]);
  // 행 1을 지우면 차트의 값 첨삭(행 4)은 행 3으로 옮겨진다
  ok(await person(w, [{ op: 'mark.accept', input: { mark: 'mk6' } }]));
  assert.deepEqual((await block(w, 'bk4')).rows, [[1, 0], [2, 0], [3, 2]]);
  assert.equal((await mark(w, 'mk5')).anchor.row, 3);
  // 받아들인 것은 다시 받지 않는다
  fail(await person(w, [{ op: 'mark.accept', input: { mark: 'mk6' } }]), 'INVALID_STATE');
  // 블록 전체의 insert 는 뒤에 새 문단을 넣는다
  r = ok(await person(w, [{ op: 'mark.accept', input: { mark: 'mk7' } }]));
  assert.match(r.summary, /Added a paragraph bk6 after bk2/);
  const order = (await records(w, 'block')).sort((a, b) => a.order - b.order).map((b) => b.id);
  assert.deepEqual(order, ['bk1', 'bk2', 'bk6', 'bk3', 'bk4', 'bk5']);
  // AI 가 글을 바꿔 밑줄의 글이 없어지면 위치를 잃는다
  ok(await send(w, [{ op: 'mark.add', input: { block: 'bk2', kind: 'delete', quote: 'two' } }]));
  ok(await send(w, [{ op: 'block.set', input: { block: 'bk2', text: 'We need numbers.' } }]));
  assert.match(await read(w), /\(mk8\) delete on bk2, text "two" .*LOST ITS PLACE: the text there changed; it is now/);
  const lost = fail(await person(w, [{ op: 'mark.accept', input: { mark: 'mk8' } }]), 'INVALID_STATE');
  assert.match(lost.summary, /lost its place/);
  ok(await person(w, [{ op: 'mark.dismiss', input: { mark: 'mk8' } }]));
  assert.equal((await mark(w, 'mk8')).state, 'dismissed');
  await w.storage.close();
});

test('mark.accept: 블록 전체 지우기는 그 블록과 첨삭을 빼고, 빈 글을 남기는 고침은 거절한다', async () => {
  const w = await withSolution();
  ok(await send(w, [
    { op: 'mark.add', input: { block: 'bk2', kind: 'delete', comment: 'Not needed.' } },
    { op: 'mark.add', input: { block: 'bk2', kind: 'comment', quote: 'sum', occurrence: 1, comment: 'x' } },
    { op: 'mark.add', input: { block: 'bk1', kind: 'delete', quote: 'Solve x^2 - 3x + 2 = 0' } },
  ]));
  fail(await person(w, [{ op: 'mark.accept', input: { mark: 'mk3' } }]), 'INVALID_STATE');
  ok(await person(w, [{ op: 'mark.accept', input: { mark: 'mk1' } }]));
  assert.equal(await block(w, 'bk2'), undefined);
  assert.deepEqual((await records(w, 'mark')).map((m) => m.id), ['mk3']);
  // 되돌리기도 검사를 지난다
  await w.storage.close();
});

test('읽기: 범위(블록, 첨삭, 행 범위)와 긴 표의 줄임', async () => {
  const w = await blank();
  ok(await send(w, [{ op: 'block.add', input: { kind: 'table', columns: ['n', 'sq'], rows: Array.from({ length: 50 }, (_, i) => [i + 1, (i + 1) ** 2]) } }]));
  const all = await read(w);
  assert.match(all, /\(bk1\) table, 2 columns, 50 rows:\n {2}columns: n \(number\) \| sq \(number\)\n {2}1 \| 1 \| 1\n/);
  assert.match(all, /\.\.\. and 30 more rows; read them with scope bk1:21-50/);
  const part = await read(w, 'bk1:40-42');
  assert.match(part, /rows 40 to 42:\n {2}columns: n \(number\) \| sq \(number\)\n {2}40 \| 40 \| 1600\n {2}41 \| 41 \| 1681\n {2}42 \| 42 \| 1764$/);
  await w.storage.close();
});

test('describeSelection: 고른 글, 수식 부분, 칸, 행, 열, 차트 값, 첨삭과 펜 표시를 적고, 바뀐 곳은 지금 모습을 적으며, 잘못된 모양은 거절한다', async () => {
  const w = await withSolution();
  ok(await send(w, [{ op: 'mark.add', input: { block: 'bk3', kind: 'comment', quote: '(x+1)', comment: 'check' } }]));
  const s = await snap(w);
  const rev = await w.latest();
  const items = [
    { kind: 'text', block: 'bk2', from: 33, to: 38, quote: '**2**' },
    { kind: 'math', block: 'bk3', from: 15, to: 20, quote: '(x+1)' },
    { kind: 'cell', block: 'bk4', row: 2, column: 'f(x)' },
    { kind: 'row', block: 'bk4', row: 3 },
    { kind: 'column', block: 'bk4', column: 'x' },
    { kind: 'value', block: 'bk5', row: 4, column: 'f(x)' },
    { kind: 'mark', mark: 'mk1' },
    { kind: 'block', block: 'bk1' },
    { kind: 'text', block: 'bk2', from: 0, to: 4, quote: 'Nope' },
  ];
  const out = callExtra('describeSelection', [s, { selection: { format: 'aic.note/selection-1', rev, items, marks: [{ n: 1, color: '#e5484d', colorName: 'red', width: 3, kind: 'pen', closed: true, points: [[1, 2], [3, 4]], bbox: [1, 2, 3, 4], over: { blocks: ['bk3'] } }] }, redrawn: null, current: rev }]);
  assert.match(out.text, /The person selected 9 places in the note\./);
  assert.match(out.text, /1\. Text:\n {3}Text "\*\*2\*\*" in text bk2 .*characters 33 to 38, after "We need two numbers with product ", before " and sum \$-3\$\. The sum is -3\."\n {3}To correct it: mark\.add with block bk2 and quote "\*\*2\*\*"/);
  assert.match(out.text, /2\. Part of a formula:\n {3}LaTeX "\(x\+1\)" in math bk3/);
  assert.match(out.text, /Open corrections on bk3: mk1/);
  assert.match(out.text, /Cell at row 2, column "f\(x\)" of table bk4 "Values" \(2 columns, 4 rows\): "0"/);
  assert.match(out.text, /Row 3 of table bk4 .*: x = "2", f\(x\) = "1"/);
  assert.match(out.text, /Column "x" \(number\) of table bk4 .*: 0, 1, 2, 3/);
  assert.match(out.text, /The drawn value at row 4, column "f\(x\)" of line chart bk5: "2" \(x "3"\); the data is in table bk4/);
  assert.match(out.text, /7\. Correction:\n {3}\(mk1\) comment on bk3/);
  assert.match(out.text, /That text is not there any more; the block is now:/);
  assert.match(out.text, /- Mark 1: red pen stroke \(closed shape\), 2 points, box \[1,2,3,4\], over bk3/);
  assert.deepEqual(out.targets.sort(), ['bk1', 'bk2', 'bk3', 'bk4', 'bk5', 'mk1']);
  const none = callExtra('describeSelection', [s, { selection: { format: 'aic.note/selection-1', rev, items: [] } }]);
  assert.match(none.text, /Nothing is selected\. The words are about the whole note nt1\./);
  for (const bad of [
    { format: 'aic.markdown/selection-1', rev, items: [] },
    { format: 'aic.note/selection-1', items: [] },
    { format: 'aic.note/selection-1', rev, items: [{ kind: 'poem', block: 'bk1' }] },
    { format: 'aic.note/selection-1', rev, items: [{ kind: 'text', block: 'bk1', from: 5, to: 2, quote: '' }] },
    { format: 'aic.note/selection-1', rev, items: [{ kind: 'cell', block: 'bk4', row: 0, column: 'x' }] },
    { format: 'aic.note/selection-1', rev, items: Array.from({ length: 101 }, () => ({ kind: 'block', block: 'bk1' })) },
  ]) assert.equal(callExtra('describeSelection', [s, { selection: bad }]).error, 'INVALID_INPUT', JSON.stringify(bad).slice(0, 120));
  await w.storage.close();
});

test('exportData: 하나뿐인 표, records 의 표와 차트, 선택의 행, 여러 표의 거절', async () => {
  const w = await withSolution();
  let s = await snap(w);
  const ex = (scope: unknown) => callExtra('exportData', [s, { scope }]);
  const whole = ex(null);
  assert.equal(whole.shape, 'table');
  assert.deepEqual(whole.columns, [{ key: 'c1', name: 'x', type: 'number' }, { key: 'c2', name: 'f(x)', type: 'number' }]);
  assert.deepEqual(whole.rows, [[0, 2], [1, 0], [2, 1], [3, 2]]);
  assert.equal(whole.tableName, 'Values');
  assert.deepEqual(whole.notIncluded, [{ what: 'charts', count: 1, note: 'Charts of the note are drawn from the table and do not go with the data' }]);
  assert.deepEqual(ex({ records: ['bk5'] }).rows, whole.rows);
  const sel = ex({ selection: { records: ['bk4'], payload: { format: 'aic.note/selection-1', rev: 'x', items: [{ kind: 'row', block: 'bk4', row: 2 }, { kind: 'value', block: 'bk5', row: 4, column: 'f(x)' }] } } });
  assert.deepEqual(sel.rows, [[1, 0], [3, 2]]);
  assert.deepEqual(sel.rowIndex, [1, 3]);
  assert.equal(ex({ records: ['bk2'] }).error, 'TARGET_NOT_FOUND');
  ok(await send(w, [{ op: 'block.add', input: { kind: 'table', columns: ['a'], rows: [[1]] } }]));
  s = await snap(w);
  assert.equal(ex(null).error, 'INVALID_INPUT');
  assert.equal(ex({ records: ['bk6'] }).rows.length, 1);
  await w.storage.close();
});

test('output.add 와 output.remove, 되돌리기 뒤에도 검사가 맞는다', async () => {
  const w = await withSolution();
  const f = await addFile(w, '<!doctype html><p>x</p>', 'Quadratic.html');
  const r = ok(await person(w, [{ op: 'output.add', input: { file: f.id, format: 'html', name: 'Quadratic.html' } }]));
  assert.match(r.summary, /Kept "Quadratic\.html"/);
  ok(await person(w, [{ op: 'output.add', input: { file: f.id, format: 'html', name: 'Quadratic.html' } }]));
  assert.equal((await records(w, 'output')).length, 1);
  fail(await person(w, [{ op: 'output.add', input: { file: f.id, format: 'pdf' } }]), 'INVALID_INPUT');
  assert.match(await read(w), /Saved files: ex1 "Quadratic\.html" \(html, file-\d+\)\./);
  ok(await person(w, [{ op: 'output.remove', input: { id: 'ex1' } }]));
  assert.deepEqual(await records(w, 'output'), []);
  await w.storage.close();
});

test('인라인 Markdown: 조각의 원문 자리, 보이는 글, 원자 조각으로 범위 넓히기', () => {
  const text = 'A **bold _x_** and `c*d` with $a_1$ \\* [link](u) $5 and $6.';
  const toks = noteInline(text);
  assert.equal(noteInlinePlain(toks), 'A bold x and c*d with $a_1$ * link $5 and $6.');
  const strong = toks.find((t) => t.t === 'strong')!;
  assert.equal(text.slice(strong.s, strong.e), '**bold _x_**');
  const math = toks.filter((t) => t.t === 'math');
  assert.equal(math.length, 1, 'money ($5 and $6) is not math');
  assert.equal(text.slice(math[0].s, math[0].e), '$a_1$');
  // 수식의 반만 고르면 수식 전체로 넓힌다
  assert.deepEqual(noteInlineWiden(toks, math[0].s + 2, math[0].e + 3), [math[0].s, math[0].e + 3]);
  // 닫히지 않은 표시는 글이다
  assert.equal(noteInlinePlain(noteInline('2 * 3 = 6 and **open')), '2 * 3 = 6 and **open');
  assert.equal(noteInlinePlain(noteInline('snake_case_name')), 'snake_case_name');
  // 링크 주소 안의 짝이 맞는 괄호는 주소에 든다
  const link = noteInline('See [sets](wiki/Set_(math)) now.').find((t) => t.t === 'link')!;
  assert.equal(link.href, 'wiki/Set_(math)');
  assert.equal(noteInlinePlain(noteInline('See [sets](wiki/Set_(math)) now.')), 'See sets now.');
});

test('위치 잃기: 글, 수식, 칸, 행, 차트 값이 바뀌거나 사라지면 잃었다고 한다', () => {
  const byId = (id: string) => (id === 't' ? { kind: 'table' as const, order: 1, columns: [{ name: 'a', type: 'number' as const }], rows: [[1], [2]] } : undefined);
  assert.equal(noteAnchorState({ kind: 'text', order: 1, text: 'abc' }, { at: 'text', from: 1, to: 2, quote: 'b' }, byId).lost, false);
  assert.equal(noteAnchorState({ kind: 'text', order: 1, text: 'axc' }, { at: 'text', from: 1, to: 2, quote: 'b' }, byId).now, 'x');
  assert.equal(noteAnchorState({ kind: 'chart', order: 1, table: 't' }, { at: 'value', row: 2, column: 'a', quote: '2' }, byId).lost, false);
  assert.equal(noteAnchorState({ kind: 'chart', order: 1, table: 't' }, { at: 'value', row: 3, column: 'a', quote: '2' }, byId).why, 'row 3 is gone');
  assert.equal(noteAnchorState({ kind: 'table', order: 1, columns: [{ name: 'a', type: 'number' }], rows: [[1]] }, { at: 'row', row: 1, quote: '2' }, byId).lost, true);
  assert.equal(noteAnchorState(undefined, { at: 'block' }, byId).lost, true);
});

// ---- 그림 층(0.2.0) ----

const strokes = (w: World) => records(w, 'stroke');
const meStroke = (block: string, points: number[][], more: Record<string, unknown> = {}) => ({ op: 'stroke.add', input: { layer: 'me', strokes: [{ block, points, color: '#1971c2', width: 4, mode: 'free', created: '2026-12-21T09:30:00.000Z', ...more }] } });

test('stroke.add: AI 는 한 요청에 선 여럿을 AI 층에 더하고, 빠진 칸은 기본값이며, 모양이 틀리면 거절한다', async () => {
  const w = await withSolution();
  const r = ok(await send(w, callExtra('describe', []).operations.find((o: { op: string }) => o.op === 'stroke.add').example));
  assert.match(r.summary, /Added 2 strokes on the AI's layer, on bk3\./);
  const list = await strokes(w);
  assert.deepEqual(list.map((x) => x.id), ['sk1', 'sk2']);
  assert.deepEqual(list[0], { id: 'sk1', layer: 'ai', block: 'bk3', color: '#e03131', width: 3, mode: 'lines', closed: true, points: [[-8, -6], [300, -6], [300, 40], [-8, 40]] });
  assert.equal(list[1].closed, false);
  // 점은 소수 한 자리로, 색은 작은 글자로
  ok(await send(w, [{ op: 'stroke.add', input: { layer: 'ai', strokes: [{ block: 'bk2', points: [[1.234, -2.06]], color: '#ABCDEF', created: '2026-12-21T09:30:00Z' }] } }]));
  assert.deepEqual((await strokes(w)).find((x) => x.id === 'sk3'), { id: 'sk3', layer: 'ai', block: 'bk2', color: '#abcdef', width: 3, mode: 'free', closed: false, points: [[1.2, -2.1]], created: '2026-12-21T09:30:00Z' });
  const bad = [
    { strokes: [{ block: 'bk2', points: [[0, 0]] }] },
    { layer: 'person', strokes: [{ block: 'bk2', points: [[0, 0]] }] },
    { layer: 'ai', strokes: [] },
    { layer: 'ai', strokes: [{ block: 'bk2', points: [] }] },
    { layer: 'ai', strokes: [{ block: 'bk2', points: [[0, 0, 1]] }] },
    { layer: 'ai', strokes: [{ block: 'bk2', points: [[5000, 0]] }] },
    { layer: 'ai', strokes: [{ block: 'bk2', points: [[0, 0]], color: 'red' }] },
    { layer: 'ai', strokes: [{ block: 'bk2', points: [[0, 0]], width: 0 }] },
    { layer: 'ai', strokes: [{ block: 'bk2', points: [[0, 0]], mode: 'curve' }] },
    { layer: 'ai', strokes: [{ block: 'bk2', points: [[0, 0]], closed: 'yes' }] },
    { layer: 'ai', strokes: [{ block: 'bk2', points: [[0, 0]], created: 'yesterday' }] },
    { layer: 'ai', strokes: [{ block: 'bk2', points: [[0, 0]], size: 3 }] },
    { layer: 'ai', strokes: [{ points: [[0, 0]] }] },
    { layer: 'ai', strokes: [{ block: 'bk2', points: [[0, 0]] }], extra: 1 },
  ];
  for (const input of bad) fail(await send(w, [{ op: 'stroke.add', input }]), 'INVALID_INPUT');
  const noLayer = fail(await send(w, [{ op: 'stroke.add', input: bad[0] }]), 'INVALID_INPUT');
  assert.match(noLayer.summary, /stroke\.add needs layer: "ai"/);
  fail(await send(w, [{ op: 'stroke.add', input: { layer: 'ai', strokes: [{ block: 'bk99', points: [[0, 0]] }] } }]), 'TARGET_NOT_FOUND');
  // 같은 요청에서 만든 블록(as)에 붙일 수 있다
  ok(await send(w, [{ op: 'block.add', as: '$p', input: { kind: 'text', text: 'New.' } }, { op: 'stroke.add', input: { layer: 'ai', strokes: [{ block: '$p', points: [[0, 0], [10, 10]] }] } }]));
  assert.equal((await strokes(w)).find((x) => x.id === 'sk4')!.block, 'bk6');
  await w.storage.close();
});

test('한도: 조작 하나에 선 100개, 선 하나에 점 500개, 노트에 선 1,000개와 점 50,000개', async () => {
  const w = await withSolution();
  const one = (n: number) => ({ block: 'bk2', points: Array.from({ length: n }, (_, i) => [i, i]) });
  fail(await send(w, [{ op: 'stroke.add', input: { layer: 'ai', strokes: Array.from({ length: 101 }, () => one(1)) } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'stroke.add', input: { layer: 'ai', strokes: [one(501)] } }]), 'INVALID_INPUT');
  ok(await send(w, Array.from({ length: 10 }, () => ({ op: 'stroke.add', input: { layer: 'ai', strokes: Array.from({ length: 100 }, () => one(2)) } }))));
  assert.equal((await strokes(w)).length, 1000);
  const many = fail(await person(w, [meStroke('bk2', [[0, 0]])]), 'INVALID_STATE');
  assert.match(many.summary, /can hold 1,000 strokes and has 1,000/);
  ok(await send(w, [{ op: 'stroke.clear', input: { layer: 'ai' } }]));
  assert.equal((await strokes(w)).length, 0);
  ok(await send(w, [{ op: 'stroke.add', input: { layer: 'ai', strokes: Array.from({ length: 100 }, () => one(500)) } }]));
  const points = fail(await send(w, [{ op: 'stroke.add', input: { layer: 'ai', strokes: [one(1)] } }]), 'INVALID_STATE');
  assert.match(points.summary, /50,000 points; these would make 50,001/);
  await w.storage.close();
});

test('층의 주인: 화면(me)과 AI(ai)는 자기 층만 지우고 옮기며, 비우기는 그 층만 비운다. 사람의 선은 되돌리기로 없어진다', async () => {
  const w = await withSolution();
  ok(await send(w, [{ op: 'stroke.add', input: { layer: 'ai', strokes: [{ block: 'bk2', points: [[0, 0], [20, 0]] }, { block: 'bk3', points: [[0, 0], [20, 0]] }] } }]));
  ok(await person(w, [meStroke('bk2', [[5, 5], [30, 8], [60, 3]])]));
  ok(await person(w, [meStroke('bk4', [[1, 1], [2, 2]], { mode: 'lines', closed: true })]));
  assert.deepEqual((await strokes(w)).map((x) => [x.id, x.layer]), [['sk1', 'ai'], ['sk2', 'ai'], ['sk3', 'me'], ['sk4', 'me']]);
  assert.equal((await strokes(w)).find((x) => x.id === 'sk4')!.closed, false, 'closed needs 3 points');
  const other = fail(await send(w, [{ op: 'stroke.remove', input: { layer: 'ai', strokes: ['sk3'] } }]), 'INVALID_STATE');
  assert.match(other.summary, /Stroke sk3 is on the person's layer, not the AI's layer/);
  fail(await send(w, [{ op: 'stroke.attach', input: { layer: 'ai', stroke: 'sk3', block: 'bk1' } }]), 'INVALID_STATE');
  fail(await person(w, [{ op: 'stroke.remove', input: { layer: 'me', strokes: ['sk1'] } }]), 'INVALID_STATE');
  fail(await send(w, [{ op: 'stroke.remove', input: { layer: 'ai', strokes: ['mk1'] } }]), 'TARGET_NOT_FOUND');
  ok(await send(w, [{ op: 'stroke.clear', input: { layer: 'ai' } }]));
  assert.deepEqual((await strokes(w)).map((x) => x.id), ['sk3', 'sk4']);
  assert.match(ok(await send(w, [{ op: 'stroke.clear', input: { layer: 'ai' } }])).summary, /The AI's layer has no strokes\. Nothing changed\./);
  ok(await person(w, [{ op: 'stroke.remove', input: { layer: 'me', strokes: ['sk4', 'sk4'] } }]));
  assert.deepEqual((await strokes(w)).map((x) => x.id), ['sk3']);
  // 사람이 그린 선 하나는 요청 하나라 되돌리기 한 번에 없어진다
  ok(await person(w, [meStroke('bk1', [[0, 0], [9, 9]])]));
  assert.deepEqual((await strokes(w)).map((x) => x.id), ['sk3', 'sk5']);
  const undone = await new Undos(w.engine).undo(w.human, { requestId: 'undo-stroke', base: await w.latest(), instance: 'p1' });
  assert.equal(undone.ok, true, JSON.stringify(undone));
  assert.deepEqual((await strokes(w)).map((x) => x.id), ['sk3']);
  await w.storage.close();
});

test('붙은 블록: 블록이 지워지면 선은 블록을 잃은 채 남아 목록에만 보이고, AI 는 자기 선을 다른 블록에 다시 붙인다. 읽기는 층과 블록마다 적는다', async () => {
  const w = await withSolution();
  ok(await send(w, [{ op: 'block.add', input: { kind: 'text', text: 'Scratch.' } }]));
  ok(await send(w, [{ op: 'stroke.add', input: { layer: 'ai', strokes: [{ block: 'bk6', points: [[0, 0], [40, 10]] }, { block: 'bk2', color: '#2f9e44', points: [[-30, 5], [-5, 5]] }] } }]));
  ok(await person(w, [meStroke('bk6', [[2, 2], [50, 20], [80, 2]])]));
  ok(await person(w, [meStroke('bk2', [[0, 30], [100, 30]], { mode: 'lines' })]));
  const text = await read(w);
  assert.match(text, /Drawings: Points of a stroke are px from the top left of the block it is on \(x to the right, y down\)\. A block is 704 px wide and its x 0 is 48 px from the left edge of the page\./);
  assert.match(text, /The AI's layer, 2 strokes:\n {2}on bk2: sk2: green drawn line, width 3, 2 points, box \[-30,5,25,0\]\n {2}on bk6: sk1: red drawn line, width 3, 2 points, box \[0,0,40,10\]/);
  assert.match(text, /The person's layer, 2 strokes \(read it; only the person changes it\):\n {2}on bk2: sk4 \(the person's drawing 2\): blue straight lines, width 4, 2 points, box \[0,30,100,0\]\n {2}on bk6: sk3 \(the person's drawing 1\): blue drawn line/);
  const removed = ok(await send(w, [{ op: 'block.remove', input: { block: 'bk6' } }]));
  assert.match(removed.summary, /2 strokes drawn on it \(sk1, sk3\) are kept as lost and not drawn/);
  assert.equal((await strokes(w)).length, 4, 'nothing is moved or removed by guessing');
  const after = await read(w);
  assert.match(after, /Lost \(their block was removed, so they are not drawn\): sk1: red drawn line.* on the AI's layer, was on bk6; sk3 \(the person's drawing 1\): .* on the person's layer, was on bk6/);
  const json = (await w.reads.readConcept(w.ai, null, null, { forScreen: true }) as any).body;
  assert.deepEqual(json.strokes.map((x: { id: string; lost: boolean }) => [x.id, x.lost]), [['sk1', true], ['sk2', false], ['sk3', true], ['sk4', false]]);
  // 다시 붙이기: 점을 주지 않으면 같은 점을 새 블록에서 잰다
  ok(await send(w, [{ op: 'stroke.attach', input: { layer: 'ai', stroke: 'sk1', block: 'bk1' } }]));
  assert.deepEqual((await strokes(w)).find((x) => x.id === 'sk1'), { id: 'sk1', layer: 'ai', block: 'bk1', color: '#e03131', width: 3, mode: 'free', closed: false, points: [[0, 0], [40, 10]] });
  ok(await send(w, [{ op: 'stroke.attach', input: { layer: 'ai', stroke: 'sk1', block: 'bk1', points: [[1, 1], [2, 2]] } }]));
  assert.deepEqual((await strokes(w)).find((x) => x.id === 'sk1')!.points, [[1, 1], [2, 2]]);
  assert.match(ok(await send(w, [{ op: 'stroke.attach', input: { layer: 'ai', stroke: 'sk1', block: 'bk1' } }])).summary, /already on bk1\. Nothing changed/);
  // 범위로 읽기: 선 하나는 모든 점을, 블록은 그 블록의 선을
  assert.match(await read(w, 'sk4'), /^Stroke on the person's layer, on text bk2 .*\nsk4 \(the person's drawing 2\): blue straight lines, .* color #1971c2, drawn 2026-12-21T09:30:00\.000Z\. Points: \[\[0,30\],\[100,30\]\]$/);
  assert.match(await read(w, 'sk3'), /^Stroke on the person's layer, lost: its block bk6 was removed, so it is not drawn\./);
  assert.match(await read(w, 'bk2'), /on bk2: sk2: green .*\n.*\n {2}on bk2: sk4/);
  // 첨삭의 받아들이기가 블록을 지워도 그 블록의 선은 남는다
  ok(await send(w, [{ op: 'mark.add', input: { block: 'bk1', kind: 'delete' } }]));
  ok(await person(w, [{ op: 'mark.accept', input: { mark: 'mk1' } }]));
  assert.equal((await strokes(w)).find((x) => x.id === 'sk1')!.block, 'bk1');
  assert.match(await read(w), /sk1: red drawn line.* on the AI's layer, was on bk1/);
  await w.storage.close();
});

test('describeSelection: 고른 선은 층과 번호, 붙은 블록과 그 아래를 지나는 블록을 적고, 고른 블록은 화면의 크기를 적는다', async () => {
  const w = await withSolution();
  ok(await send(w, [{ op: 'stroke.add', input: { layer: 'ai', strokes: [{ block: 'bk1', points: [[0, 0], [9, 9]] }] } }]));
  ok(await person(w, [meStroke('bk2', [[5, 5], [30, 80]])]));
  // AI 의 빈 요청이 사람의 선을 공통에 넣는다(snap 은 AI 의 보기다)
  ok(await send(w, []));
  const s = await snap(w);
  const rev = await w.latest();
  const items = [{ kind: 'stroke', stroke: 'sk2', over: ['bk2', 'bk3'] }, { kind: 'stroke', stroke: 'sk1' }, { kind: 'block', block: 'bk3', size: [704, 52.4] }, { kind: 'stroke', stroke: 'sk9' }];
  const out = callExtra('describeSelection', [s, { selection: { format: 'aic.note/selection-1', rev, items }, current: rev }]);
  assert.match(out.text, /1\. Drawing:\n {3}sk2 \(the person's drawing 1\): blue drawn line, width 4, 2 points, box \[5,5,25,75\], on the person's layer\n {3}It is on text bk2 .*; points are px from the top left of bk2\. Read all its points with scope sk2\n {3}On the screen it also passes over math bk3 .*\n {3}The person drew it to show you something\. It is the person's: do not change or remove it/);
  assert.match(out.text, /2\. Drawing:\n {3}sk1: red drawn line.*, on the AI's layer\n.*\n {3}You drew it on the AI's layer/);
  assert.match(out.text, /3\. Block:\n {3}\(bk3\) math: .*\n {3}On the screen it is 704 x 52 px: strokes on it go from x 0 to 704 and y 0 to 52/);
  assert.match(out.text, /4\. Drawing:\n {3}Stroke sk9, which is gone now/);
  assert.deepEqual(out.targets.sort(), ['bk3', 'sk1', 'sk2']);
  assert.deepEqual(out.gone, ['sk9']);
  for (const bad of [[{ kind: 'stroke' }], [{ kind: 'stroke', stroke: 'sk1', over: 'bk1' }], [{ kind: 'block', block: 'bk1', size: [1] }], [{ kind: 'block', block: 'bk1', size: [-1, 2] }]]) {
    assert.equal(callExtra('describeSelection', [s, { selection: { format: 'aic.note/selection-1', rev, items: bad } }]).error, 'INVALID_INPUT', JSON.stringify(bad));
  }
  await w.storage.close();
});

test('너비: note.set 의 width 는 400 이나 800 이고, 블록이 하나라도 있으면 까닭과 함께 거절한다. 제목만 고치면 너비가 남는다', async () => {
  const w = await blank();
  for (const bad of [{ width: 500 }, { width: '400' }, { width: null }, { width: 400, height: 1 }, {}]) fail(await send(w, [{ op: 'note.set', input: bad }]), 'INVALID_INPUT');
  assert.match(ok(await send(w, [{ op: 'note.set', input: { width: 400 } }])).summary, /Set the width of nt1 to 400 px\./);
  assert.match(ok(await send(w, [{ op: 'note.set', input: { title: 'For the phone' } }])).summary, /^Set the title of nt1 to "For the phone"\.$/);
  assert.deepEqual(await records(w, 'note'), [{ id: 'nt1', title: 'For the phone', width: 400 }]);
  assert.match(await read(w), /0 blocks, 400 px wide\./);
  // 한 요청에서 너비를 먼저 정하고 블록을 넣을 수 있다. 블록이 든 뒤에는 바꾸지 못한다
  ok(await send(w, [{ op: 'note.set', input: { width: 800 } }, { op: 'note.set', input: { title: 'T', width: 400 } }, { op: 'block.add', input: { kind: 'text', text: 'Step 1.' } }]));
  const no = fail(await send(w, [{ op: 'note.set', input: { width: 800 } }]), 'INVALID_STATE');
  assert.match(no.summary, /400 px wide and has 1 block, so its width cannot change: lines would break at other words and drawings would leave their places/);
  assert.match(ok(await send(w, [{ op: 'note.set', input: { width: 400 } }])).summary, /The width is already that\. Nothing changed/);
  ok(await send(w, [{ op: 'note.set', input: { title: 'New title', width: 400 } }]));
  assert.deepEqual(await records(w, 'note'), [{ id: 'nt1', title: 'New title', width: 400 }]);
  ok(await send(w, [{ op: 'block.remove', input: { block: 'bk1' } }, { op: 'note.set', input: { width: 800 } }]));
  assert.equal((await records(w, 'note'))[0].width, 800);
  await w.storage.close();
});

test('너비는 쓴 블록을 따른다: note record 만 되살리거나, 사람이 너비를 되돌리거나, 다른 참여자가 옛 기준에서 너비를 바꾸어도 이미 쓴 노트의 너비는 그대로다. 다른 너비의 옛 블록은 되살리지 못한다', async () => {
  const text = (t: string) => ({ op: 'block.add', input: { kind: 'text', text: t } });
  const set = (width: number) => ({ op: 'note.set', input: { width } });
  const shown = async (w: Awaited<ReturnType<typeof blank>>, who: { documentId: string; participant: string } = w.ai) => { const r = (await w.reads.readConcept({ ...w.ai, ...who }, null, null, { forScreen: true })) as any; const b = r.withOthers ?? r.body; assert.ok(b.blocks.every((x: object) => !('page' in x)) && b.strokes.every((x: object) => !('page' in x)), '화면에는 보내지 않는다'); return b.width; };
  let no = 0;
  const restore = async (w: Awaited<ReturnType<typeof blank>>, to: string, records: string[]) => w.engine.restore(w.ai, { requestId: `restore-${(no += 1)}`, base: await w.latest(), to: to as never, records: records as never });
  // note record 만 되살리기
  let w = await blank();
  const start = await w.latest();
  ok(await send(w, [set(400)]));
  ok(await send(w, [text('a')]));
  ok(await restore(w, start, ['nt1']));
  assert.equal(await shown(w), 400);
  assert.match(await read(w), /1 block, 400 px wide\./);
  fail(await send(w, [set(800)]), 'INVALID_STATE');
  await w.storage.close();
  // 사람이 자기가 정한 너비를 되돌리기
  w = await blank();
  ok(await person(w, [set(400)]));
  ok(await send(w, [text('a')]));
  ok(await new Undos(w.engine).undo(w.human, { requestId: 'undo-width', base: await w.latest(), instance: 'p1' }) as never);
  assert.deepEqual([await shown(w), await shown(w, w.human)], [400, 400]);
  ok(await send(w, [text('b'), { op: 'note.set', input: { title: 'T' } }]));
  assert.equal(await shown(w), 400);
  await w.storage.close();
  // 다른 참여자가 블록을 보지 못한 옛 기준에서 너비를 바꾸기
  w = await blank();
  const base = await w.latest();
  ok(await send(w, [text('a')]));
  ok(await w.apply(w.human, base, [set(400)]));
  assert.deepEqual([await shown(w), await shown(w, w.human)], [800, 800]);
  await w.storage.close();
  // 노트를 비우고 너비를 바꾼 뒤 옛 블록만 되살리기: 비었으면 그 블록의 너비이고, 다른 블록이 있으면 거절한다
  w = await blank();
  ok(await send(w, [text('a')]));
  ok(await send(w, [{ op: 'stroke.add', input: { layer: 'ai', strokes: [{ block: 'bk1', points: [[0, 0], [700, 10]] }] } }]));
  const old = await w.latest();
  ok(await send(w, [{ op: 'block.remove', input: { block: 'bk1' } }, set(400)]));
  assert.equal(await shown(w), 400);
  ok(await restore(w, old, ['bk1']));
  assert.equal(await shown(w), 800);
  ok(await send(w, [{ op: 'block.remove', input: { block: 'bk1' } }, set(400), text('b')]));
  assert.match(fail(await restore(w, old, ['bk1']) as never, 'INVALID_STATE').summary, /bk1 was written while the note was 800 px wide, and the note is now 400 px wide/);
  // 800 에서 그린 선은 400 노트의 블록에 그대로 붙지 않는다. 새 점을 주면 붙는다
  assert.match(fail(await send(w, [{ op: 'stroke.attach', input: { layer: 'ai', stroke: 'sk1', block: 'bk2' } }]), 'INVALID_STATE').summary, /drawn while the note was 800 px wide \(a block 704 px wide\).*its points do not fit\. Give new points/);
  ok(await send(w, [{ op: 'stroke.attach', input: { layer: 'ai', stroke: 'sk1', block: 'bk2', points: [[0, 0], [360, 10]] } }, text('c')]));
  ok(await send(w, [{ op: 'stroke.attach', input: { layer: 'ai', stroke: 'sk1', block: 'bk3' } }]));
  // 전체를 되살리면 너비도 함께 돌아온다
  ok(await w.engine.restore(w.ai, { requestId: 'restore-all', base: await w.latest(), to: old }));
  assert.equal(await shown(w), 800);
  await w.storage.close();
});

test('너비 400 의 읽기: 블록의 너비 368 과 여백 16 을 적고, 화면 데이터에 400 이 가며, 되돌리기와 내보내기와 가져오기 뒤에도 너비가 남는다', async () => {
  assert.deepEqual([noteFrame(400), noteFrame(800)], [{ pad: 16, block: 368 }, { pad: 48, block: 704 }]);
  const w = await blank();
  ok(await send(w, [{ op: 'note.set', input: { width: 400 } }, { op: 'block.add', input: { kind: 'text', text: 'Step 1.' } }]));
  ok(await send(w, [{ op: 'stroke.add', input: { layer: 'ai', strokes: [{ block: 'bk1', points: [[0, 0], [368, 20]] }] } }]));
  assert.match(await read(w), /A block is 368 px wide and its x 0 is 16 px from the left edge of the page\./);
  assert.match(await read(w, 'sk1'), /A block is 368 px wide/);
  const s = await snap(w);
  const out = callExtra('describeSelection', [s, { selection: { format: 'aic.note/selection-1', rev: 'r1', items: [], marks: [{ n: 1, color: '#e5484d', colorName: 'red', width: 3, kind: 'pen', closed: false, points: [[0, 0]], bbox: [0, 0, 0, 0] }] } }]);
  assert.match(out.text, /the page is 400 px wide/);
  const width = async () => ((await w.reads.readConcept(w.ai, null, null, { forScreen: true })) as any).body.width;
  assert.equal(await width(), 400);
  ok(await person(w, [{ op: 'note.set', input: { title: 'Mine' } }]));
  const undone = await new Undos(w.engine).undo(w.human, { requestId: 'undo-title', base: await w.latest(), instance: 'p1' });
  assert.equal(undone.ok, true, JSON.stringify(undone));
  assert.deepEqual((await records(w, 'note')).map((r) => [r.title, r.width]), [['', 400]]);
  // 내보낸 파일을 다른 저장소에 가져와도 400 이다
  const file = path.join(fileDir, 'note.sqlite');
  await exportWork(w.storage, w.documentId, file);
  const other = await blank();
  const got = await importStorage(other.storage, file);
  const state = await other.storage.transaction(got.works[0].id, async (t) => other.engine.history.view(t, w.ai.participant));
  assert.equal(([...state.values()].find((r) => r.type === 'note')!.content as { width: number }).width, 400);
  await other.storage.close();
  await w.storage.close();
});

test('0.2.0 의 노트: 너비가 적혀 있지 않거나 800 인 노트는 800 으로 읽히고 검사를 지난다. 다른 너비는 검사가 막는다', () => {
  assert.deepEqual([undefined, {}, { width: 800 }, { width: 400 }, { width: 640 }].map((n) => noteWidthOf(n)), [800, 800, 800, 400, 800]);
  const state = (content: object) => ({ records: { nt1: { id: 'nt1', type: 'note', content }, bk1: { id: 'bk1', type: 'block', content: { kind: 'text', order: 1, text: 'Old' } }, sk1: { id: 'sk1', type: 'stroke', content: { layer: 'ai', block: 'bk1', color: '#000000', width: 2, mode: 'free', closed: false, points: [[0, 0]] } } } });
  for (const content of [{ title: 'Old' }, { title: 'Old', width: 800 }]) {
    assert.deepEqual(callExtra('validate', [state(content), ['nt1', 'bk1']]), []);
    const p = callExtra('project', [state(content), null]);
    assert.equal(p.json.width, 800);
    assert.match(p.text, /1 block, 800 px wide\./);
    assert.match(p.text, /A block is 704 px wide and its x 0 is 48 px from the left edge of the page\./);
  }
  assert.deepEqual(callExtra('validate', [state({ title: 'New', width: 400 }), ['nt1']]), []);
  assert.match(JSON.stringify(callExtra('validate', [state({ title: 'Odd', width: 640 }), ['nt1']])), /bad_note.*width is 400 or 800/);
});

test('0.1.0 의 노트: 선 record 가 없는 노트는 그대로 읽히고, 화면 데이터의 strokes 는 빈 목록이다. 검사는 모양이 틀린 선 record 를 막는다', async () => {
  const w = await withSolution();
  ok(await send(w, [{ op: 'mark.add', input: { block: 'bk2', kind: 'ink', strokes: [[[0, 0], [1, 1]]] } }]));
  const json = (await w.reads.readConcept(w.ai, null, null, { forScreen: true }) as any).body;
  assert.deepEqual(json.strokes, []);
  assert.doesNotMatch(await read(w), /Drawings:/);
  const v = callExtra('validate', [{ records: { sk1: { id: 'sk1', type: 'stroke', content: { layer: 'ai', block: 'bk1', color: '#000000', width: 2, mode: 'free', closed: false, points: [[0, 0]], extra: 1 } } } }, ['sk1']]);
  assert.match(JSON.stringify(v), /bad_stroke.*a stroke does not have extra/);
  const v2 = callExtra('validate', [{ records: { sk1: { id: 'sk1', type: 'stroke', content: { layer: 'me', block: 'bk9', color: '#000000', width: 2, mode: 'free', closed: false, points: [[0, 0]] } } } }, ['sk1']]);
  assert.deepEqual(v2, [], 'a stroke whose block is gone is allowed (lost)');
  await w.storage.close();
});
