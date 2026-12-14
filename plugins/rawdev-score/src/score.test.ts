// 글 나누기와 이어 붙이기, 조옮김(docs/ko/history/draft_plugin_score.md 3절). abcjs 가 읽은 음이 처음과 같은지로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { abcjs, parse, useAbcjs } from './abc.ts';
import { barLength, compose, measure, notesOf, readAbc, soundOf, splitBars, warningsOf, type Doc } from './score.js';
import { signature, transposeText } from './transpose.ts';
import { long, ode, rich } from './tunes.ts';

useAbcjs(() => { const x = createRequire(import.meta.url)('abcjs/dist/abcjs-basic-min.js'); return { ...x, getMidiFile: x.synth.getMidiFile }; });
const A = abcjs();
const sounds = (abc: string) => A.parseOnly(abc)[0].setUpAudio({ chordsOff: true }).tracks.map((t: any[]) => t.filter((e) => e.cmd === 'note').map((e) => [e.pitch, e.start, e.duration]));
const load = (abc: string): Doc & { left: string[] } => { const d = readAbc(A, abc); return { ...d, bars: d.bars.map((b, i) => ({ ...b, id: `b${i + 1}` })) }; };

test('곡을 마디로 나누고 다시 이어 붙이면 소리가 같다', () => {
  for (const abc of [rich, ode, long(40, 3)]) {
    const d = load(abc);
    assert.deepEqual(d.left, []);
    const c = compose(d);
    assert.deepEqual(sounds(c.abc), sounds(abc), c.abc);
    assert.deepEqual(warningsOf(parse(c), c), []);
  }
});

test('마디줄, 마침, 조바꿈은 칸으로 가고 따옴표 안의 세로줄은 그대로다', () => {
  const d = load(rich);
  assert.equal(d.bars.length, 6);
  assert.deepEqual(d.bars.map((b) => [b.start, b.end, b.ending, b.key]), [[false, '|', null, null], [true, '|', null, null], [false, '|', null, null], [false, '|', null, 'D'], [false, ':|', '1', null], [false, '|]', '2', null]]);
  assert.equal(d.bars[1].parts[0].text, '"G"G2 [GBd]2 (3ABc d2');
  assert.deepEqual(d.score.layout, ['{', 'RH', 'LH', '}']);
  assert.deepEqual(splitBars('"a|b"C4 | !f!D4 |1 E4 :|2 F4 |]').map((b) => [b.text, b.end, b.ending]), [['"a|b"C4', '|', null], ['!f!D4', '|', null], ['E4', ':|', '1'], ['F4', '|]', '2']]);
  assert.deepEqual(splitBars('|: C4 :|: D4 :|').map((b) => [b.text, b.start, b.end]), [['C4', true, ':|'], ['D4', true, ':|']]);
  assert.deepEqual(splitBars('C4 :: D4').map((b) => [b.text, b.start, b.end]), [['C4', false, ':|'], ['D4', true, null]]);
  assert.deepEqual(splitBars('C2 [CE]2 | [K:D] D4 | E2 [M:3/4] F').map((b) => [b.text, b.key]), [['C2 [CE]2', undefined], ['D4', 'D'], ['E2 [M:3/4] F', undefined]]);
});

test('가사는 노래하는 음 아래에 그대로 붙는다', () => {
  const words = (abc: string) => A.parseOnly(abc)[0].lines.flatMap((l: any) => l.staff[0].voices[0].filter((e: any) => e.el_type === 'note' && !e.rest).map((e: any) => e.lyric?.[0]?.syllable ?? ''));
  assert.deepEqual(words(compose(load(rich)).abc), words(rich));
  const two = 'X:1\nM:4/4\nL:1/4\nK:C\nC D E F | G4 |\nw: one two three four | five\nw: il-i-sam-sa | o\n';
  const d = load(two);
  assert.equal(d.bars[0].parts[0].lyrics, 'one two three four\nil-i-sam-sa');
  assert.equal(d.bars[1].parts[0].lyrics, 'five\no');
});

test('위치 표로 음마다 마디와 성부를 찾고, 일부만 내도 그곳의 조와 박자를 쓴다', () => {
  const d = load(rich);
  const c = compose(d, { from: 4, to: 6 });
  assert.match(c.abc, /\nK:D\n/);
  const all = notesOf(parse(compose(d)), compose(d));
  assert.deepEqual([...new Set(all.map((n) => n.cell.bar))].sort(), ['b1', 'b2', 'b3', 'b4', 'b5', 'b6']);
  for (const n of all) assert.equal(d.bars.find((b) => b.id === n.cell.bar)!.parts.find((p) => p.voice === n.cell.voice)!.text.slice(n.from, n.to), n.text);
  const size = measure(all);
  for (const b of d.bars.slice(1)) for (const p of b.parts) assert.ok(Math.abs(size.get(`${b.id} ${p.voice}`)!.length - 1) < 1e-9, `${b.id} ${p.voice}`);
  assert.equal(size.get('b1 RH')!.length, 0.25);
  const only = compose(d, { voices: ['LH'] });
  assert.ok(!only.abc.includes('GBd'));
});

test('소리의 시각은 빠르기를 따르고, 되풀이는 다시 나온다', () => {
  const d = load(ode);
  const c = compose(d);
  const s = soundOf(parse(c), c);
  assert.ok(Math.abs(s.length - 16 * 60 / 110) < 0.1, String(s.length));
  const fast = compose(d, { tempo: '1/4=220' });
  assert.ok(Math.abs(soundOf(parse(fast), fast).length - s.length / 2) < 0.1);
  const r = compose(load(rich));
  const heard = soundOf(parse(r), r);
  assert.equal(heard.notes.filter((n) => n.bar === 'b2' && n.voice === 'LH').length, 4);
  const plain = compose(load(rich), { plain: true });
  assert.equal(soundOf(parse(plain), plain).notes.filter((n) => n.bar === 'b2' && n.voice === 'LH').length, 2);
});

test('도중에 빠르기가 바뀌면 소리도 바뀐다', () => {
  const d = load('X:1\nM:4/4\nL:1/4\nQ:1/4=60\nK:C\nC D E F | [Q:1/4=120] C D E F |\n');
  assert.equal(d.bars[1].tempo, '1/4=120');
  const c = compose(d);
  const s = soundOf(parse(c), c);
  assert.deepEqual(s.notes.map((n) => Math.round(n.t * 100) / 100), [0, 1, 2, 3, 4, 4.5, 5, 5.5]);
});

test('조옮김은 abcjs 가 내는 소리로 정확히 반음 n 만큼이다', () => {
  for (const n of [-12, -7, -3, -1, 1, 2, 5, 12]) for (const key of ['C', 'G', 'Ebm', 'F#m', 'D dorian']) {
    const text = '^F G =F _B | B ^c c d | [CEG] ^F, F, c\'';
    const wrap = (k: string, t: string) => `X:1\nM:4/4\nL:1/4\nK:${k}\n${t} |]\n`;
    for (const to of [key, 'Bb', 'A']) {
      const out = text.split('|').map((b) => transposeText(b.trim(), n, signature(key)!, signature(to)!)).join(' | ');
      const p = (abc: string) => sounds(abc)[0].map((x: number[]) => x[0]);
      assert.deepEqual(p(wrap(to, out)), p(wrap(key, text)).map((x: number) => x + n), `${key} ${n} ${to}: ${out}`);
    }
  }
  assert.equal(transposeText('"Am/C"A !f!(3CDE "text"z', 2, signature('C')!, signature('D')!), '"Bm/D"B !f!(3DEF "text"z');
});

test('박자의 길이', () => {
  assert.deepEqual(['4/4', '6/8', 'C', 'C|', '(2+3)/8', 'none'].map(barLength), [1, 0.75, 1, 1, 0.625, 0]);
});
