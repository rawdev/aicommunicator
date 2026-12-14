// 악보의 조작, 거절, 읽기, 고른 것, AI 의 그림(docs/ko/history/draft_plugin_score.md 4절, 6절). 실제 코어 엔진과 격리 실행기(QuickJS)에 올려 돌린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { OperationStep } from '@aic/protocol';
import { pluginSnapshot } from '../../../packages/core/src/index.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { pluginDir, score } from './load.ts';
import { long, ode, rich } from './tunes.ts';

type Any = Record<string, any>;
const send = async (w: World, steps: OperationStep[]) => w.apply(w.ai, await w.latest(), steps);
const view = async (w: World) => w.tx((t) => w.engine.history.view(t, w.ai.participant));
const snap = async (w: World): Promise<StateSnapshot> => pluginSnapshot(await view(w), 'p1');
const call = (method: string, args: unknown[]) => runner.call(score, method as 'describe', args as []) as any;
const read = async (w: World, scope: Any | null = null) => call('project', [await snap(w), scope, []]);
const one = async (w: World, op: string, input: Any, as?: string) => { const r = ok(await send(w, [{ op, input, ...(as ? { as } : {}) }])); return Object.assign(r, { text: r.summary, id: as ? r.ids[as] : '' }); };
/** 거절되고 아무것도 바뀌지 않았는지 본다. */
async function no(w: World, op: string, input: Any, want: RegExp, code = 'INVALID_INPUT') {
  const before = await w.latest();
  const f = fail(await send(w, [{ op, input }]), code);
  assert.match(f.summary, want, `${op} ${JSON.stringify(input)}`);
  assert.doesNotMatch(f.summary, /[—·]|undefined|\[object/, f.summary);
  assert.equal(await w.latest(), before);
}
const fresh = () => world('sqlite::memory:', [score]);
const start = async (abc = ode) => { const w = await fresh(); await one(w, 'score.load', { abc }); return w; };
const bars = async (w: World) => (await read(w)).json.bars as Any[];
const textOf = (b: Any, voice: string) => b.parts.find((p: Any) => p.voice === voice)?.text;

test('곡을 한 번에 쓰면 마디와 성부마다 record 가 되고, 임시 이름이 진짜 id 로 바뀐다', async () => {
  const w = await fresh();
  const r = await one(w, 'score.load', { abc: ode });
  assert.match(r.text, /Loaded 4 bars and 2 voices: v1 "Right hand", v2 "Left hand"\. The bars are b1 to b4\.$/);
  const { json, text } = await read(w);
  assert.deepEqual(json.voices.map((v: Any) => v.id), ['v1', 'v2']);
  assert.deepEqual(json.bars.map((b: Any) => b.id), ['b1', 'b2', 'b3', 'b4']);
  assert.deepEqual(json.score.layout, ['{', 'v1', 'v2', '}']);
  assert.ok(!JSON.stringify(json).includes('$'));
  assert.match(text, /bar 4 \(b4\) \[ends with \|\]\]\n {2}v1: E>D D2\n {2}v2: G,,4/);
  await no(w, 'score.load', { abc: ode }, /"replace": true/, 'INVALID_STATE');
  await one(w, 'score.load', { abc: rich, replace: true });
  assert.equal((await bars(w)).length, 6);
  await no(await fresh(), 'score.load', { abc: 'C D E F' }, /key line/);
});

test('마디 몇 개만 바꾸고 다른 마디의 record 는 그대로다', async () => {
  const w = await start();
  const before = await bars(w);
  const r = await one(w, 'bars.set', { bars: ['b2', 'b3'], voices: { v1: 'G4 | E2 C2' }, lyrics: { v1: 'Joy | to all' } });
  assert.match(r.text, /^Changed bars 2 to 3 \(b2 to b3\) in Right hand \(v1\)\.$/);
  const after = await bars(w);
  assert.deepEqual([textOf(after[1], 'v1'), textOf(after[2], 'v1'), textOf(after[1], 'v2')], ['G4', 'E2 C2', textOf(before[1], 'v2')]);
  assert.equal(after[2].parts.find((p: Any) => p.voice === 'v1').lyrics, 'to all');
  assert.deepEqual([after[0], after[3]], [before[0], before[3]]);
  // 성부의 이름으로도 부를 수 있다
  await one(w, 'bars.set', { bars: 'b1', voices: { 'Left hand': 'C,4' } });
  assert.equal(textOf((await bars(w))[0], 'v2'), 'C,4');
  await no(w, 'bars.set', { bars: ['b1', 'b2'], voices: { v1: 'C4' } }, /names 2 bars, but the text for Right hand \(v1\) has 1/);
  await no(w, 'bars.set', { bars: 3, voices: { v1: 'C4' } }, /Bar 3 is b3/, 'TARGET_NOT_FOUND');
  await no(w, 'bars.set', { bars: 'b1', voices: { v9: 'C4' } }, /there is no voice "v9"/, 'TARGET_NOT_FOUND');
  await no(w, 'bars.set', { bars: 'b1' }, /needs voices/);
  await no(w, 'bars.set', { bars: 'b1', voices: { v1: 'w: la' } }, /only notes/);
  await no(w, 'bars.set', { bars: 'b1', key: 'H' }, /is a key such as/);
});

test('박자와 맞지 않는 마디, 읽지 못한 글, 남는 가사는 요약이 알리고 거절하지 않는다', async () => {
  const w = await start();
  assert.match((await one(w, 'bars.set', { bars: 'b2', voices: { v1: 'G F E' } })).text, /Check: bar 2 \(b2\), Right hand \(v1\) is 3\/4 long and the meter is 4\/4/);
  assert.match((await one(w, 'bars.set', { bars: 'b2', voices: { v1: 'G F E ? D' } })).text, /Check: .*Unknown character/i);
  assert.match((await one(w, 'bars.set', { bars: 'b2', voices: { v1: 'G4' }, lyrics: { v1: 'too ma-ny' } })).text, /3 syllables for 1 note/);
  assert.doesNotMatch((await one(w, 'bars.set', { bars: 'b2', voices: { v1: 'G F E D' }, lyrics: { v1: 'a b c d' } })).text, /Check/);
});

test('마디를 더하고 옮기고 베끼고 지운다', async () => {
  const w = await start();
  const r = ok(await send(w, [{ op: 'bars.add', as: '$n', input: { after: 'b2', voices: { v1: '|: c4 | d2 [K:G] e2 :|' } } }]));
  assert.match(r.summary, /Added bars 3 to 4 \(b5 to b6\)\. Left hand \(v2\) rests there\./);
  assert.equal(r.ids.$n, 'b5');
  let l = await bars(w);
  assert.deepEqual(l.map((b) => b.id), ['b1', 'b2', 'b5', 'b6', 'b3', 'b4']);
  assert.deepEqual([l[2].start, l[3].end, textOf(l[3], 'v1')], [true, ':|', 'd2 [K:G] e2']);
  await one(w, 'bars.move', { bars: ['b4'], after: null });
  assert.deepEqual((await bars(w)).map((b) => b.id), ['b4', 'b1', 'b2', 'b5', 'b6', 'b3']);
  await no(w, 'bars.move', { bars: ['b4'], after: 'b4' }, /being moved/);
  await one(w, 'bars.copy', { bars: ['b1', 'b2'], times: 2 });
  l = await bars(w);
  assert.equal(l.length, 10);
  assert.equal(textOf(l[3], 'v1'), textOf(l[1], 'v1'));
  assert.match((await one(w, 'bars.remove', { bars: { from: 'b5', to: 'b6' } })).text, /The piece now has 8 bars/);
  // 같은 곳에 여러 번 끼워 넣어도 순서가 지켜진다
  for (let i = 0; i < 12; i += 1) await one(w, 'bars.add', { after: 'b1', voices: { v1: 'C4' } });
  const ids = (await bars(w)).map((b) => b.id);
  assert.equal(new Set(ids).size, 20);
  assert.equal(ids[1], 'b1');
});

test('한 요청에서 성부를 더하고 그 임시 이름으로 마디를 쓴다', async () => {
  const w = await fresh();
  ok(await send(w, [
    { op: 'score.set', input: { title: 'Evening walk', tempo: 84, unit: '1/4' } },
    { op: 'voice.add', as: '$rh', input: { name: 'Right hand' } },
    { op: 'voice.add', as: '$lh', input: { name: 'Left hand', clef: 'bass' } },
    { op: 'score.set', input: { layout: '{$rh $lh}' } },
    { op: 'bars.add', as: '$a', input: { voices: { $rh: 'C D E F | G4', $lh: 'C,4 | E,4' } } },
    { op: 'bars.add', input: { after: '$a', voices: { $rh: 'c4', $lh: 'G,4' } } },
  ]));
  const { json } = await read(w);
  assert.deepEqual(json.score.layout, ['{', 'v1', 'v2', '}']);
  assert.deepEqual(json.bars.map((b: Any) => textOf(b, 'v1')), ['C D E F', 'c4', 'G4']);
  assert.deepEqual(json.bars.map((b: Any) => textOf(b, 'v2')), ['C,4', 'G,4', 'E,4']);
  await no(w, 'score.set', { layout: '{v1}' }, /Missing: Left hand \(v2\)/);
  await one(w, 'voice.remove', { id: 'v2' });
  const now = (await read(w)).json;
  assert.deepEqual(now.score.layout, ['{', 'v1', '}']);
  assert.ok(now.bars.every((b: Any) => b.parts.length === 1));
});

test('조옮김은 조표와 코드 기호를 함께 옮긴다', async () => {
  const w = await start();
  assert.match((await one(w, 'bars.transpose', { semitones: 2, key: 'D' })).text, /Moved the whole piece up 2 semitones into D/);
  const { json } = await read(w);
  assert.equal(json.score.key, 'D');
  assert.equal(textOf(json.bars[0], 'v1'), 'F F G A');
  await one(w, 'bars.transpose', { bars: 'b1', voices: ['v2'], semitones: 12 });
  assert.equal(textOf((await bars(w))[0], 'v2'), 'D2 A2');
  await no(w, 'bars.transpose', { bars: 'b1', semitones: 1, key: 'C' }, /whole piece/);
});

test('결과물: 같은 이름으로 다시 저장하면 앞의 것을 바꾼다', async () => {
  const w = await start();
  const s = await snap(w);
  const ctx = { tempNames: [], stepIndex: 0 };
  const a = call('plan', [s, { op: 'output.add', input: { file: 'file-1', format: 'mid', name: 'a.mid' } }, ctx]);
  assert.equal(a.changes[0].type, 'output');
  s.records.ex1 = { id: 'ex1', type: 'output', owner: null, content: a.changes[0].after };
  const b = call('plan', [s, { op: 'output.add', input: { file: 'file-2', format: 'mid', name: 'a.mid' } }, ctx]);
  assert.equal(b.changes[0].id, 'ex1');
  await no(w, 'output.add', { file: 'x', format: 'mid' }, /file-3/);
});

test('좁혀 읽기', async () => {
  const w = await start();
  const r = await read(w, { targets: ['b2', 'b3'] });
  assert.match(r.text, /bar 2 \(b2\)/);
  assert.doesNotMatch(r.text, /\nbar 1 /);
  assert.deepEqual(r.json.bars.map((b: Any) => [b.id, b.n]), [['b2', 2], ['b3', 3]]);
  assert.match((await read(w, { target: 'v2' })).text, /Voice Left hand \(v2\), bar by bar: C,2 G,2 \| G,,2 B,,2/);
  assert.equal((await read(w, { target: 'zz' })).error, 'TARGET_NOT_FOUND');
});

test('고른 것을 AI 가 읽을 글로 옮기고, 그 뒤에 바뀌었으면 예전 글도 보인다', async () => {
  const w = await start();
  const pick = async (cells: Any[]) => call('describeSelection', [await snap(w), { selection: { v: 1, cells } }]);
  const two = await pick([{ bar: 'b1', voice: 'v1', text: 'E E F G', count: 4, notes: [{ i: 1, from: 2, to: 3 }, { i: 2, from: 4, to: 5 }] }]);
  assert.match(two.text, /^Picked: bar 1 \(b1\), Right hand \(v1\), notes 2 to 3 of 4: E F\n {2}The bar now \(key C, meter 4\/4\): v1: E E F G \/ v2: C,2 G,2/);
  assert.deepEqual(two.targets, ['b1']);
  const all = ['b2', 'b3'].flatMap((bar) => ['v1', 'v2'].map((voice) => ({ bar, voice, text: '', count: 0, notes: null })));
  assert.match((await pick(all)).text, /^Picked: bars 2 to 3 \(b2 to b3\), all voices/);
  await one(w, 'bars.set', { bars: 'b1', voices: { v1: 'c4' } });
  assert.match((await pick([{ bar: 'b1', voice: 'v1', text: 'E E F G', count: 4, notes: null }])).text, /changed after it was picked\. Right hand \(v1\) was: E E F G\n.*v1: c4/);
  await one(w, 'bars.remove', { bars: 'b1' });
  const gone = await pick([{ bar: 'b1', voice: 'v1', text: 'c4', count: 1, notes: null }]);
  assert.deepEqual([gone.gone, gone.targets], [['b1'], []]);
  assert.equal((await pick([{ bar: 'b2', voice: 'v1', text: 'C', count: 1, notes: [{ i: 0, from: 0, to: 9 }] }])).error, 'INVALID_INPUT');
  assert.equal(call('describeSelection', [await snap(w), { selection: { cells: 'x' } }]).error, 'INVALID_INPUT');
});

test('AI 의 그림: 마디 번호가 있고, 일부만 그릴 수 있고, 큰 곡도 한도 안이다', async () => {
  const w = await start(rich);
  const draw = async (v?: Any) => call('renderOutput', [await snap(w), { format: 'svg', revision: 'h1', ...(v ? { view: v } : {}) }]);
  const all = await draw();
  assert.equal(all.mediaType, 'image/svg+xml; charset=utf-8');
  for (let n = 1; n <= 6; n += 1) assert.match(all.content, new RegExp(`fill="#1f6a8c"[^>]*>${n}</text>`));
  const part = await draw({ from: 'b3', to: 'b4', voices: ['v2'] });
  assert.equal(part.fileName, 'score-h1-bars-3-4.svg');
  assert.ok(part.content.length < all.content.length);
  assert.doesNotMatch(all.content, /NaN|undefined/);
  assert.equal((await draw({ page: 1 })).error, 'INVALID_INPUT');
  assert.equal((await draw({ from: 1 })).error, 'TARGET_NOT_FOUND');
  assert.equal(call('renderOutput', [await snap(await fresh()), { format: 'svg', revision: 'h1' }]).error, 'INVALID_STATE');
  const huge = await start(long(600, 2));
  assert.equal((await bars(huge)).length, 600);
  const big = await start(long(100, 4));
  const t = performance.now();
  const r = call('renderOutput', [await snap(big), { format: 'svg', revision: 'h1' }]);
  const ms = performance.now() - t;
  if (r.error) assert.equal(r.error, 'RESOURCE_LIMIT'); else assert.ok(r.content.length < 1_000_000);
  assert.ok(ms < 1500, `${ms} ms`);
  console.log(`# 100 bars, 4 voices: ${Math.round(ms)} ms, ${r.error ?? r.content.length}`);
});

test('설명: 예가 모두 실제로 된다', async () => {
  const d = call('describe', []);
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
  assert.deepEqual([d.id, d.version, d.title], [manifest.id, manifest.version, manifest.title]);
  assert.doesNotMatch(JSON.stringify(d) + JSON.stringify(manifest), /[—·]|[가-힣]/);
  for (const o of d.operations) {
    if (o.op.startsWith('output.')) continue;
    const w = o.op === 'score.load' ? await fresh() : await start();
    const r = await send(w, [o.example]);
    assert.equal(r.ok, true, `${o.op}: ${r.summary}`);
    assert.doesNotMatch(r.summary, /Check:|undefined/, `${o.op}: ${r.summary}`);
  }
});

test('이상한 조작은 거절하고, 긴 곡의 한도를 지킨다', async () => {
  const w = await start();
  await no(w, 'bar.set', {}, /Unknown operation/);
  await no(w, 'score.set', { x: 1 }, /does not take x/);
  await no(w, 'score.set', { header: 'M:3/4' }, /Not taken/);
  await no(w, 'score.set', { tempo: 'fast' }, /quarter notes/);
  await no(w, 'bars.copy', { bars: 'b1', times: 33 }, /1 to 32/);
  await no(w, 'bars.add', { voices: { v1: 'C4 | D4', v2: 'C,4' } }, /same number of bars/);
  await no(w, 'bars.add', { voices: { v1: `${'C'.repeat(2001)}` } }, /longer than 2000/);
});
