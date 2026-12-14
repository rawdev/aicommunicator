// 저장하는 파일(draft_plugin_score.md 2.6절): MIDI, MusicXML, WAV 의 음이 화면에서 들리는 음과 같은지 본다.
// 실제 편집기에서 열리는지는 여기서 보지 못한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { abcjs, parse, useAbcjs } from './abc.ts';
import { midiOf, musicXmlOf } from './files.js';
import { compose, readAbc, soundOf, type Doc } from './score.js';
import { level, render, soundLength, wavOf } from './synth.js';
import { long, ode, rich } from './tunes.ts';

useAbcjs(() => { const x = createRequire(import.meta.url)('abcjs/dist/abcjs-basic-min.js'); return { ...x, getMidiFile: x.synth.getMidiFile }; });
const A = abcjs();
const load = (abc: string): Doc => { const d = readAbc(A, abc); return { ...d, bars: d.bars.map((b, i) => ({ ...b, id: `b${i + 1}` })) }; };
const keys = `X:1\nT:Keys\nM:3/4\nL:1/8\nQ:1/4=90\nK:Eb\nE2 F>G ^F2 | [EGB]4 z2 | =B2 _c2 (3BAG | [K:A] c2 f2 g2 | [M:4/4] A4- A2 ^e2 |: f8 :|\n`;

const STEP: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** MusicXML 의 음: 부분마다 [시작(온음표가 1), 높이]. 붙임줄로 이어진 음은 처음만 본다. */
function xmlNotes(xml: string): string[][] {
  return [...xml.matchAll(/<part id="[^"]*">([\s\S]*?)<\/part>/g)].map(([, part]) => {
    const out: string[] = [];
    let start = 0;
    let div = 1;
    for (const [, m] of part.matchAll(/<measure [^>]*>([\s\S]*?)<\/measure>/g)) {
      let at = 0; let last = 0; let end = 0;
      for (const [x] of m.matchAll(/<(note|backup|forward)\b[\s\S]*?<\/\1>|<divisions>\d+<\/divisions>/g)) {
        const n = (t: string) => Number(new RegExp(`<${t}>(-?\\d+)</${t}>`).exec(x)?.[1] ?? 0);
        if (x.startsWith('<div')) { div = n('divisions'); continue; }
        const d = n('duration') / (div * 4);
        if (x.startsWith('<backup')) { at -= d; continue; }
        if (x.startsWith('<forward')) { at += d; continue; }
        if (x.includes('<grace')) continue;
        if (!x.includes('<chord/>')) { last = at; at += d; end = Math.max(end, at); }
        if (x.includes('<rest') || /<tie type="stop"/.test(x)) continue;
        out.push(`${(start + last).toFixed(3)} ${12 * (n('octave') + 1) + STEP[/<step>(.)/.exec(x)![1]] + n('alter')}`);
      }
      start += end;
    }
    return out.sort();
  });
}

test('MusicXML 의 음과 시각이 화면의 소리와 같다', () => {
  for (const abc of [ode, keys, long(24, 4)]) {
    const d = load(abc);
    const c = compose(d, { plain: true });
    const tracks = parse(c).setUpAudio({ chordsOff: true }).tracks.map((t: any[]) => t.filter((e) => e.cmd === 'note').map((e) => `${e.start.toFixed(3)} ${e.pitch}`).sort());
    const xml = musicXmlOf(d, { plain: true });
    assert.deepEqual(xmlNotes(xml), tracks);
    assert.doesNotMatch(xml, /miscellaneous| id="i/);
    assert.equal(xml, musicXmlOf(d, { plain: true }), '같은 곡이면 같은 글이다');
  }
  const xml = musicXmlOf(load(rich));
  assert.equal(xml.match(/<measure /g)!.length, 12);
  for (const want of ['<repeat direction="forward"/>', '<repeat direction="backward"/>', '<ending number="1"', '<ending number="2"', '<fifths>2</fifths>', '<grace', '<trill-mark', '<staccato', '<text>ve</text>', '<root-step>G</root-step>']) assert.ok(xml.includes(want), want);
});

/** MIDI 의 트랙마다 켜지는 음의 높이와 악기. */
function midiTracks(m: Buffer) {
  assert.equal(m.toString('latin1', 0, 4), 'MThd');
  const out: Array<{ program: number | null; notes: number[] }> = [];
  for (let p = 14; p < m.length; p += 8 + m.readUInt32BE(p + 4)) {
    assert.equal(m.toString('latin1', p, p + 4), 'MTrk');
    const t = m.subarray(p + 8, p + 8 + m.readUInt32BE(p + 4));
    const track = { program: null as number | null, notes: [] as number[] };
    let run = 0;
    for (let i = 0; i < t.length;) {
      while (t[i] & 128) i += 1;
      i += 1;
      if (t[i] & 128) { run = t[i]; i += 1; }
      if (run === 255) { i += 1; let l = 0; do { l = (l << 7) | (t[i] & 127); i += 1; } while (t[i - 1] & 128); i += l; } else if ((run & 0xf0) === 0xc0) { track.program = t[i]; i += 1; } else if ((run & 0xf0) === 0xd0) i += 1; else { if ((run & 0xf0) === 0x90 && t[i + 1]) track.notes.push(t[i]); i += 2; }
    }
    out.push(track);
  }
  return out.filter((t) => t.notes.length);
}

test('MIDI 는 성부마다 악기가 따로 있고 들리는 음과 같다', () => {
  const d = load(rich);
  d.voices[0].program = 73;
  d.voices[1].program = 42;
  const tracks = midiTracks(Buffer.from(midiOf(A, d)));
  assert.deepEqual(tracks.map((t) => t.program), [73, 42]);
  const c = compose(d);
  const heard = soundOf(parse(c), c).notes;
  assert.deepEqual(tracks.map((t) => t.notes.sort()), ['RH', 'LH'].map((v) => heard.filter((n) => n.voice === v).map((n) => n.pitch).sort()));
});

test('소리: 크기가 한도 안이고, 음 높이가 맞고, WAV 로 된다', async () => {
  const c = compose(load(ode));
  const { notes } = soundOf(parse(c), c);
  const x = (await render(notes, 22050))!;
  assert.equal(x.length, Math.ceil(soundLength(notes) * 22050));
  const top = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(top > 0.1 && top <= 0.951, String(top));
  assert.ok(x.every(Number.isFinite));
  // 라(A4) 하나는 1초에 440번 떨린다
  const a = (await render([{ t: 0, d: 1, pitch: 69, velocity: 0.8 }], 44100))!;
  let turns = 0;
  for (let i = 4411; i < 40000; i += 1) if (a[i - 1] < 0 && a[i] >= 0) turns += 1;
  assert.ok(Math.abs(turns / ((40000 - 4410) / 44100) - 440) < 3, String(turns));
  assert.equal(await render(Array.from({ length: 400 }, (_, i) => ({ t: i, d: 0.1, pitch: 60, velocity: 0.5 })), 8000, () => false), null);
  const w = Buffer.from(wavOf(x, 22050));
  assert.equal(w.toString('latin1', 0, 4) + w.toString('latin1', 8, 12), 'RIFFWAVE');
  assert.equal(w.length, 44 + x.length * 2);
  assert.deepEqual(level(new Float32Array([2, -1])), new Float32Array([0.95, -0.475]));
});
