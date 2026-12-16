// 효과음의 계산, 샘플, 조작, 거절, 한도, 읽기, 선택 설명, 출력(docs/ko/plugins/sfx.md 3절에서 11절).
// 조작과 읽기는 실제 코어 엔진과 격리 실행기(QuickJS)에 올려 돌린다. 계산만 보는 것은 같은 코드를 node 에서 바로 부른다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDeterministic, orderBetween, type StateSnapshot } from '@aic/plugin-sdk';
import type { RecordValue } from '@aic/protocol';
import { AicError, pluginSnapshot } from '../../core/src/index.ts';
import { ConceptScreens, pluginViews } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { decodePng } from '../../../tests/fixtures/png-decode.ts';
import { pluginDir, sfxPlugin, SYNTH_BLOCK, synthBlock } from './load.ts';
import { HTML_SCRIPT } from './page-script.js';
import type { ScreenJson, SfxSelection } from './logic.ts';
import { buildModel, synthLayer, synthSound } from './model.ts';
import { MIN_RATE, planRenders, SAMPLE_BUDGET, WORK_BUDGET } from './render.ts';
import { SAMPLES } from './samples.ts';
import { SFX_LIMITS, SFX_RATE, sfxDigest, sfxLength, sfxPeak, sfxQuantize, sfxReadWav, sfxRender, sfxWav } from './synth.js';
import { MAX_LAYERS, MAX_MARKS, MAX_POINTS, MAX_SOUNDS, noteName } from './values.ts';

const snapOf = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
// SDK 의 PluginLogic 밖 함수라 이름을 바꿔 부른다
const callExtra = (method: string, args: unknown[]) => runner.call(sfxPlugin, method as 'describe', args as []) as any;
const content = async (w: World, id: string) => (await snapOf(w)).records[id]?.content as Record<string, any> | undefined;
const aiText = async (w: World, scope?: string | string[]) =>
  (await w.reads.readConcept(w.ai, scope === undefined ? null : Array.isArray(scope) ? { targets: scope } : { target: scope })).text.replace(/ \*/g, '');
const screen = async (w: World) => (await w.reads.readConcept(w.ai, null, null, { forScreen: true })).body as ScreenJson;
type Step = { op: string; as?: string; input?: Record<string, unknown> };
const send = async (w: World, steps: Step[]) => w.apply(w.ai, await w.latest(), steps);

async function blank() {
  return world('sqlite::memory:', [sfxPlugin]);
}

/** 내장 샘플 retro 로 시작한다. sd1 Jump(ly1, mk1), sd2 Coin(ly2, mk2, mk3), sd3 Hit(ly3, ly4, mk4), sd4 Laser(ly5, mk5), sd5 Explosion(ly6, ly7, mk6, mk7). */
async function retro() {
  const w = await blank();
  const r = ok(await w.apply(w.ai, w.first, [{ op: 'sample.add', input: { sample: 'retro' } }]));
  return { w, r };
}

const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-sfx-logic-'));
after(() => fs.rmSync(fileDir, { recursive: true, force: true }));
let fileCount = 0;
/** 바이트를 그 world 의 작업의 파일로 넣는다(화면의 addFile 과 같은 코어 경로). */
async function addFile(w: World, bytes: Uint8Array, name: string) {
  fileCount += 1;
  const p = path.join(fileDir, `${fileCount}.bin`);
  fs.writeFileSync(p, bytes);
  return (await new WorkFiles(w.engine, w.reads).add(w.ai, p, name)).file;
}

const describe = async (w: World, sel: Partial<SfxSelection> & Record<string, unknown>, current?: string) =>
  callExtra('describeSelection', [await snapOf(w), { selection: { kind: 'aic.sfx/selection-1', ...sel }, redrawn: null, ...(current ? { current } : {}) }]) as { text: string; targets: string[]; gone: string[]; error?: string; summary?: string };

// --- 계산(synth.js) ---

test('화면 파일에 든 계산이 src/synth.js 의 것과 같은 글이다', (t) => {
  const ui = path.join(pluginDir, 'ui/index.html');
  assert.ok(SYNTH_BLOCK.startsWith('// synth:begin\n') && SYNTH_BLOCK.includes('function sfxRender'));
  if (!fs.existsSync(ui) || synthBlock(fs.readFileSync(ui, 'utf8')) === null) {
    t.skip('ui/index.html 이나 그 안의 synth:begin, synth:end 표시가 아직 없다');
    return;
  }
  assert.equal(synthBlock(fs.readFileSync(ui, 'utf8')), SYNTH_BLOCK, 'node packages/plugin-sfx/build.mjs 로 화면 파일에 다시 넣는다');
});

test('계산: 같은 값이면 같은 표본이고, WAV 를 다시 읽으면 재생 값(sfxQuantize)과 표본 하나까지 같다', () => {
  const sound = { gain: 1.3, echo: { delay: 0.05, feedback: 0.5, mix: 0.6 } };
  const layers = [
    { id: 'a', wave: 'noise' as const, start: 0, length: 0.3, pitch: [[0, 5000], [0.3, 300]] as any, volume: [[0, 0], [0.002, 1, 'exp'], [0.3, 0]] as any, filter: { type: 'lowpass' as const, cutoff: [[0, 6000], [0.3, 200]] as any, q: 4 }, seed: 9 },
    { id: 'b', wave: 'square' as const, start: 0.05, length: 0.2, pitch: [[0, 220, 'hold'], [0.1, 330]] as any, volume: [[0, 1]] as any, duty: 0.3, vibrato: { rate: 9, depth: 1 } },
    { id: 'c', wave: 'harmonics' as const, start: 0.1, length: 0.25, pitch: [[0, 110]] as any, volume: [[0, 0.8, 'smooth'], [0.25, 0]] as any, harmonics: [1, 0.5, 0, 0.25] },
  ];
  const a = sfxRender(sound, layers);
  const b = sfxRender(sound, layers);
  assert.equal(a.length, Math.round(sfxLength(sound, layers) * SFX_RATE));
  assert.deepEqual(Array.from(a), Array.from(b), '같은 값이면 표본이 같다(시각과 난수를 쓰지 않는다)');
  assert.ok(sfxPeak(a) > 1, '이 소리는 1 을 넘어 잘리는 곳이 있다(잘린 값도 왕복을 본다)');
  const wav = sfxWav(a);
  const back = sfxReadWav(wav)!;
  assert.equal(back.rate, SFX_RATE);
  const q = sfxQuantize(a);
  assert.equal(back.samples.length, q.length);
  for (let i = 0; i < q.length; i += 1) if (back.samples[i] !== q[i]) assert.fail(`표본 ${i}: WAV ${back.samples[i]}, 재생 ${q[i]}`);
  assert.ok(q.every((v) => v >= -1 && v <= 1));
  // 지문: 소리를 바꾸는 값만 본다
  assert.match(sfxDigest(sound, layers), /^[0-9a-f]{8}$/);
  assert.notEqual(sfxDigest(sound, layers), sfxDigest({ ...sound, gain: 1.2 }, layers));
  assert.equal(sfxDigest(sound, layers), sfxDigest(sound, layers.map((l) => ({ ...l, name: '다른 이름' }))), '이름은 소리를 바꾸지 않는다');
  // 음 이름
  assert.deepEqual([noteName(440), noteName(261.626), noteName(880), noteName(180), noteName(10)], ['A4', 'C4', 'A5', 'F#3 -47 cents', null]);
});

test('내장 샘플: 다섯 효과음이 모두 1 을 넘지 않고(잘리지 않고), 이름에 맞는 모양이다', async () => {
  assert.deepEqual(SAMPLES.map((s) => s.id), ['retro']);
  const { w, r } = await retro();
  assert.equal(r.summary, 'Added the built-in sample retro (Retro game sounds) version 1: sd1 "Jump", sd2 "Coin", sd3 "Hit", sd4 "Laser", sd5 "Explosion".');
  const s = await snapOf(w);
  const types = Object.values(s.records).filter((x) => x.type !== 'instance').reduce<Record<string, number>>((n, x) => ({ ...n, [x.type]: (n[x.type] ?? 0) + 1 }), {});
  assert.deepEqual(types, { sound: 5, layer: 7, mark: 7 });
  const m = buildModel(s);
  assert.deepEqual(m.sounds.map((n) => n.c.name), ['Jump', 'Coin', 'Hit', 'Laser', 'Explosion']);
  for (const n of m.sounds) {
    const samples = sfxRender(synthSound(n.c), n.layers.map(synthLayer));
    const peak = sfxPeak(samples);
    assert.ok(peak <= 1 && peak > 0.2, `${n.c.name} 의 가장 큰 크기 ${peak} 는 0.2 에서 1 사이다`);
    // 소리는 처음 0.01초 안에 크게 시작하고 끝에서 조용하다(짧은 attack, 줄어드는 끝)
    const early = sfxPeak(samples.subarray(0, Math.round(0.02 * SFX_RATE)));
    const tail = sfxPeak(samples.subarray(samples.length - Math.round(0.01 * SFX_RATE)));
    assert.ok(early > 0.15, `${n.c.name} 는 빠르게 시작한다(${early})`);
    assert.ok(tail < 0.05, `${n.c.name} 는 끝에서 조용하다(${tail})`);
  }
  const layer = (name: string) => m.sounds.flatMap((n) => n.layers).find((l) => l.c.name === name)!.c;
  // 점프: 네모파의 높이가 위로 미끄러진다. 동전: hold 로 두 음. 폭발: 잡음과 내려가는 lowpass, exp 로 줄어듦
  assert.deepEqual([layer('tone').wave, layer('tone').pitch[0][1] < layer('tone').pitch[1][1]], ['square', true]);
  assert.deepEqual(layer('chime').pitch, [[0, 987.767, 'hold'], [0.07, 1318.51]]);
  const blast = layer('blast');
  assert.equal(blast.wave, 'noise');
  assert.equal(blast.filter!.type, 'lowpass');
  assert.ok(blast.filter!.cutoff[0][1] > blast.filter!.cutoff[1][1] * 10, 'lowpass 의 기준이 크게 내려간다');
  assert.ok(blast.volume.some((p) => p[2] === 'exp'));
  assert.equal(layer('zap').pitch[0][1] > layer('zap').pitch[1][1], true, '레이저는 높이가 내려간다');
  assert.ok(m.sounds[3].c.echo, '레이저에는 메아리가 있다');
  // 시작할 때 샘플로 시작하기({ sample: "retro" })도 같은 record 를 만든다. 코어는 지금 언제나 {} 를 넘긴다
  assert.deepEqual(runner.call(sfxPlugin, 'initialize', [{}, { tempNames: [], stepIndex: 0 }]), []);
  const init = runner.call(sfxPlugin, 'initialize', [{ sample: 'retro' }, { tempNames: [], stepIndex: 0 }]);
  assert.equal(init.length, 19);
  assert.ok(init.every((c) => c.id.startsWith('$') && typeof c.prefix === 'string'));
  assert.deepEqual(init.map((c) => c.type).filter((x, i, a) => a.indexOf(x) === i), ['sound', 'layer', 'mark']);
  assert.throws(() => runner.call(sfxPlugin, 'initialize', [{ sample: 'nope' }, { tempNames: [], stepIndex: 0 }]), /sample is one of/);
});

// --- manifest 와 describe ---

test('manifest, describe, 계약의 나머지 함수', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
  const d = runner.call(sfxPlugin, 'describe', []);
  assert.deepEqual([manifest.id, manifest.version, manifest.title, manifest.dataVersion, manifest.protocol, manifest.icon, manifest.manual, manifest.logic, manifest.ui], ['aic.sfx', '0.2.3', 'Sound Effects', 1, '0.1', 'ui/icon.svg', 'docs/manual.md', 'dist/logic.js', 'ui/index.html']);
  assert.deepEqual([d.id, d.version, d.title], [manifest.id, manifest.version, manifest.title]);
  assert.equal(manifest.examples.length, 3);
  assert.ok(fs.existsSync(path.join(pluginDir, manifest.manual)) && fs.existsSync(path.join(pluginDir, 'LICENSE')) && fs.existsSync(path.join(pluginDir, 'README.md')));
  assert.deepEqual(d.operations.map((o) => o.op), [
    'sound.add', 'sound.set', 'sound.copy', 'sound.move', 'sound.remove', 'sample.add',
    'layer.add', 'layer.set', 'layer.move', 'layer.remove', 'curve.set', 'mark.add', 'mark.set', 'mark.remove', 'wav.set',
  ]);
  assert.ok(d.operations.every((o) => !o.op.startsWith('core.')));
  // 사람과 AI 가 읽는 글은 영어이고 줄표와 가운뎃점을 쓰지 않는다
  const prose = JSON.stringify({ d, about: manifest.about, examples: manifest.examples });
  assert.doesNotMatch(prose, /[—·]|[가-힣]/);
  assert.doesNotMatch(manifest.about, /\b(sound|layer|curve|mark|wav|sample)\.[a-z]|\b(sd|ly|mk)\d/, 'about 에는 조작 이름과 id 모양을 적지 않는다');
  // 읽는 법, 들을 수 없다는 것, WAV 는 사람이 만든다는 것, 효과음 요령
  for (const re of [/read_concept is the main way/, /read_image with a view like \{ "sound": "sd1" \}/, /Do not read a picture after every change/, /You cannot hear/, /ask the person to play it/, /You cannot make the WAV file\. The person presses Save WAV/, /exp/, /noise with a lowpass filter/, /sum stays under 1/, /read_selection/]) {
    assert.match(d.aiGuide, re);
  }
  const w = await blank();
  const s = await snapOf(w);
  assert.equal((runner.call(sfxPlugin, 'prepareGeneration', [s, { targets: null }, 'text']) as { error?: string }).error, 'UNSUPPORTED_CAPABILITY');
  assert.deepEqual(runner.call(sfxPlugin, 'interpretSelection', [s, { text: '점프', targets: [] }]), { candidates: [] });
  assert.match(await aiText(w), /There are no sounds yet[\s\S]*sample\.add[\s\S]*- retro \(Retro game sounds\) version 1/);
  assert.deepEqual(await screen(w), { sounds: [] });
});

test('describe 의 예는 그대로 보내면 성공한다', async () => {
  const d = runner.call(sfxPlugin, 'describe', []);
  const { w } = await retro();
  for (const o of d.operations) {
    if (!o.example) {
      assert.equal(o.op, 'wav.set', '예가 없는 것은 화면이 쓰는 wav.set 하나다');
      continue;
    }
    const r = await send(w, o.example as Step[]);
    assert.equal(r.ok, true, `${o.op} 의 예: ${JSON.stringify(r)}`);
  }
});

// --- 조작 ---

test('sound.add: 층까지 한 번에 만들고, 기본값을 적고, 차례를 정한다', async () => {
  const w = await blank();
  const r = ok(await send(w, [
    { op: 'sound.add', as: '$a', input: { name: 'Pickup', layers: [{ wave: 'square', length: 0.1 }, { wave: 'noise', start: 0.05, length: 0.2, name: 'hiss', filter: { type: 'highpass' } }] } },
    { op: 'sound.add', as: '$b', input: { name: 'First', after: null, gain: 1.5, echo: { delay: 0.2 } } },
    { op: 'sound.add', as: '$c', input: { name: 'Middle', after: '$a' } },
  ]));
  assert.deepEqual([r.ids.$a, r.ids.$b, r.ids.$c], ['sd1', 'sd2', 'sd3']);
  assert.match(r.summary, /^Added sound sd1 "Pickup" at the end with 2 layers \(ly1, ly2\)\. It is 0\.25s long\. Added sound sd2 "First" first with no layers yet\. It is silent \(no layer plays\)\. Added sound sd3 "Middle" after sd1 "Pickup"/);
  assert.deepEqual((await screen(w)).sounds.map((x) => x.name), ['First', 'Pickup', 'Middle']);
  assert.deepEqual(await content(w, 'sd2'), { name: 'First', order: (await content(w, 'sd2'))!.order, gain: 1.5, echo: { delay: 0.2, feedback: 0.3, mix: 0.3 }, wav: null });
  const l1 = await content(w, 'ly1');
  assert.deepEqual({ ...l1, order: undefined }, { sound: 'sd1', order: undefined, name: '', wave: 'square', start: 0, length: 0.1, pitch: [], volume: [], duty: 0.5, harmonics: null, vibrato: null, filter: null, seed: 1, mute: false });
  assert.deepEqual((await content(w, 'ly2'))!.filter, { type: 'highpass', cutoff: [[0, 1000]], q: 0.707 });
  // 거절: 무엇이 틀렸고 무엇을 받는지 적는다
  for (const [input, code, re] of [
    [{}, 'INVALID_INPUT', /name is required: one line of text, 1 to 80 characters/],
    [{ name: 'x'.repeat(81) }, 'INVALID_INPUT', /longer than 80 characters/],
    [{ name: 'a\nb' }, 'INVALID_INPUT', /one line of text/],
    [{ name: 'x', gain: 3 }, 'INVALID_INPUT', /gain \(overall volume of the sound\) is from 0 to 2\. Got: 3/],
    [{ name: 'x', gain: '1' }, 'INVALID_INPUT', /is a number \(write it without quotes\)/],
    [{ name: 'x', echo: { feedback: 0.2 } }, 'INVALID_INPUT', /echo needs delay/],
    [{ name: 'x', echo: { delay: 2 } }, 'INVALID_INPUT', /echo\.delay \(seconds between repeats\) is from 0\.01 to 1/],
    [{ name: 'x', echo: { delay: 0.1, decay: 1 } }, 'INVALID_INPUT', /Fields echo does not know: decay\. Fields it takes: delay, feedback, mix/],
    [{ name: 'x', volume: 1 }, 'INVALID_INPUT', /Fields sound\.add does not know: volume/],
    [{ name: 'x', after: 'sd99' }, 'TARGET_NOT_FOUND', /Cannot find sound sd99 given in after/],
    [{ name: 'x', after: 'ly1' }, 'INVALID_INPUT', /ly1 given in after is a layer, not a sound/],
    [{ name: 'x', layers: [{ wave: 'square' }] }, 'INVALID_INPUT', /^layers\[0\]: length is required/],
    [{ name: 'x', layers: [{ wave: 'square', length: 1, sound: 'sd1' }] }, 'INVALID_INPUT', /layers\[0\] has sound or after/],
    [{ name: 'x', layers: [{ wave: 'organ', length: 1 }] }, 'INVALID_INPUT', /layers\[0\]: wave is one of sine, square, saw, triangle, noise, harmonics\. Got: "organ"/],
    [{ name: 'x', layers: 'square' }, 'INVALID_INPUT', /layers is a list of up to 32 layers/],
  ] as Array<[Record<string, unknown>, string, RegExp]>) {
    assert.match(fail(await send(w, [{ op: 'sound.add', input }]), code).summary, re, JSON.stringify(input));
  }
  // 임시 이름과 같은 글은 이름으로 받지 않는다
  assert.match(fail(await send(w, [{ op: 'sound.add', as: '$z', input: { name: '$z' } }]), 'INVALID_INPUT').summary, /same as a temporary name/);
  assert.match(fail(await send(w, [{ op: 'sound.jump', input: {} }]), 'INVALID_INPUT').summary, /Unknown operation sound\.jump\. Operations: sound\.add/);
});

test('sound.set, sound.copy, sound.move, sound.remove', async () => {
  const { w } = await retro();
  // set: 준 칸만, echo 는 준 칸만 바꾸고 null 은 없앤다
  let r = ok(await send(w, [{ op: 'sound.set', input: { sound: 'sd4', echo: { mix: 0.5 } } }]));
  assert.match(r.summary, /^Changed sound sd4 "Laser": echo\. It is 0\.55s long\.$/);
  assert.deepEqual((await content(w, 'sd4'))!.echo, { delay: 0.07, feedback: 0.25, mix: 0.5 });
  ok(await send(w, [{ op: 'sound.set', input: { sound: 'sd4', echo: null, name: 'Zap' } }]));
  assert.deepEqual([(await content(w, 'sd4'))!.echo, (await content(w, 'sd4'))!.name], [null, 'Zap']);
  assert.match(fail(await send(w, [{ op: 'sound.set', input: { sound: 'sd4' } }]), 'INVALID_INPUT').summary, /Give at least one of name, gain and echo/);
  assert.match(fail(await send(w, [{ op: 'sound.set', input: { sound: 'ly1', gain: 1 } }]), 'INVALID_INPUT').summary, /ly1 given in sound is a layer, not a sound/);
  // copy: 층과 이름 붙은 시간까지, 원래 것 바로 뒤에. WAV 는 복사하지 않는다
  r = ok(await send(w, [{ op: 'sound.copy', as: '$v', input: { sound: 'sd5' } }]));
  assert.match(r.summary, /^Copied sound sd5 "Explosion" to sd6 "Explosion copy" with 2 layers and 2 marks\. The WAV is not copied\.$/);
  const sj = await screen(w);
  assert.deepEqual(sj.sounds.map((x) => x.id), ['sd1', 'sd2', 'sd3', 'sd4', 'sd5', 'sd6']);
  const [orig, copy] = [sj.sounds[4], sj.sounds[5]];
  assert.deepEqual(copy.layers.map((l) => ({ ...l, id: '' })), orig.layers.map((l) => ({ ...l, id: '' })), '층의 값이 같다');
  assert.equal(copy.digest, orig.digest, '같은 소리다');
  assert.deepEqual(copy.marks.map((x) => x.name), ['blast', 'rumble']);
  assert.equal(copy.wav, null);
  ok(await send(w, [{ op: 'sound.copy', input: { sound: 'sd1', name: 'Jump 2' } }]));
  assert.equal((await content(w, 'sd7'))!.name, 'Jump 2');
  // move: after 를 빼면 맨 앞, 아니면 그 뒤
  ok(await send(w, [{ op: 'sound.move', input: { sound: 'sd5' } }]));
  ok(await send(w, [{ op: 'sound.move', input: { sound: 'sd2', after: 'sd3' } }]));
  assert.deepEqual((await screen(w)).sounds.map((x) => x.id), ['sd5', 'sd1', 'sd7', 'sd3', 'sd2', 'sd4', 'sd6']);
  assert.match(fail(await send(w, [{ op: 'sound.move', input: { sound: 'sd2', after: 'sd2' } }]), 'INVALID_INPUT').summary, /cannot be sd2 itself/);
  // remove: 층과 이름 붙은 시간도 지운다
  r = ok(await send(w, [{ op: 'sound.remove', input: { sound: 'sd3' } }]));
  assert.match(r.summary, /^Removed sound sd3 "Hit" with its 2 layers and 1 mark\.$/);
  const s = await snapOf(w);
  assert.deepEqual(['sd3', 'ly3', 'ly4', 'mk4'].map((id) => s.records[id]), [undefined, undefined, undefined, undefined]);
  assert.equal(fail(await send(w, [{ op: 'sound.remove', input: { sound: 'sd3' } }]), 'TARGET_NOT_FOUND').error, 'TARGET_NOT_FOUND');
});

test('layer.add, layer.set, layer.move, layer.remove 와 그 거절', async () => {
  const { w } = await retro();
  let r = ok(await send(w, [{ op: 'layer.add', as: '$n', input: { sound: 'sd1', name: 'click', wave: 'noise', length: 0.02, seed: 5, after: null, volume: [[0.02, 0], [0, 0.3, 'exp']] } }]));
  assert.match(r.summary, /^Added layer ly8 "click" \(noise, 0s to 0\.02s\) to sound sd1 "Jump" first\. The sound is 0\.26s long\.$/);
  assert.deepEqual((await content(w, 'ly8'))!.volume, [[0, 0.3, 'exp'], [0.02, 0]], '점은 시각 차례로 정리한다');
  assert.deepEqual((await screen(w)).sounds[0].layers.map((l) => l.id), ['ly8', 'ly1']);
  // set: 준 칸만 바꾼다. 떨림과 필터는 준 칸만 바꾸고 null 은 없앤다
  r = ok(await send(w, [{ op: 'layer.set', input: { layer: 'ly1', length: 0.5, duty: 0.125, vibrato: { rate: 6, depth: 0.5 } } }]));
  assert.match(r.summary, /^Changed layer ly1 "tone" of sound sd1 "Jump": length, duty, vibrato\. The sound is 0\.5s long\.$/);
  ok(await send(w, [{ op: 'layer.set', input: { layer: 'ly1', vibrato: { depth: 2 } } }]));
  assert.deepEqual((await content(w, 'ly1'))!.vibrato, { rate: 6, depth: 2 });
  ok(await send(w, [{ op: 'layer.set', input: { layer: 'ly3', filter: { q: 3 } } }]));
  assert.deepEqual((await content(w, 'ly3'))!.filter, { type: 'lowpass', cutoff: [[0, 7000], [0.12, 1200]], q: 3 });
  ok(await send(w, [{ op: 'layer.set', input: { layer: 'ly3', filter: null, vibrato: null, mute: true } }]));
  assert.deepEqual([(await content(w, 'ly3'))!.filter, (await content(w, 'ly3'))!.mute], [null, true]);
  assert.match(await aiText(w, 'ly3'), /MUTED \(silent, not counted in the length\)/);
  ok(await send(w, [{ op: 'layer.set', input: { layer: 'ly2', wave: 'harmonics', harmonics: [1, 0, 0.3] } }]));
  assert.match(await aiText(w, 'ly2'), /harmonics wave, harmonics \[1, 0, 0\.3\]/);
  // move: 같은 효과음 안에서만
  ok(await send(w, [{ op: 'layer.move', input: { layer: 'ly8', after: 'ly1' } }]));
  assert.deepEqual((await screen(w)).sounds[0].layers.map((l) => l.id), ['ly1', 'ly8']);
  assert.match(fail(await send(w, [{ op: 'layer.move', input: { layer: 'ly8', after: 'ly6' } }]), 'INVALID_INPUT').summary, /ly6 given in after is a layer of sound sd5, not of this sound/);
  // remove
  r = ok(await send(w, [{ op: 'layer.remove', input: { layer: 'ly8' } }]));
  assert.match(r.summary, /^Removed layer ly8 "click" from sound sd1 "Jump"\. The sound is 0\.5s long\.$/);
  // 거절
  for (const [op, input, code, re] of [
    ['layer.add', { sound: 'sd1', wave: 'square', length: 0 }, 'INVALID_INPUT', /length \(seconds\) is more than 0 and up to 10\. Got: 0/],
    ['layer.add', { sound: 'sd1', wave: 'square', length: 3, start: 8 }, 'INVALID_INPUT', /start 8s \+ length 3s = 11s\. A layer must end by 10s/],
    ['layer.add', { sound: 'sd1', length: 1 }, 'INVALID_INPUT', /wave is required: one of sine, square/],
    ['layer.add', { sound: 'sd9', wave: 'sine', length: 1 }, 'TARGET_NOT_FOUND', /Cannot find sound sd9 given in sound/],
    ['layer.add', { sound: 'sd1', wave: 'sine', length: 1, gain: 1 }, 'INVALID_INPUT', /Fields layer\.add does not know: gain/],
    ['layer.add', { sound: 'sd1', wave: 'square', length: 1, duty: 1 }, 'INVALID_INPUT', /duty .* is from 0\.05 to 0\.95/],
    ['layer.add', { sound: 'sd1', wave: 'harmonics', length: 1, harmonics: [0, 0] }, 'INVALID_INPUT', /At least one of harmonics must be more than 0/],
    ['layer.add', { sound: 'sd1', wave: 'harmonics', length: 1, harmonics: Array(33).fill(0.1) }, 'INVALID_INPUT', /harmonics is a list of 1 to 32 numbers/],
    ['layer.add', { sound: 'sd1', wave: 'noise', length: 1, seed: 1.5 }, 'INVALID_INPUT', /seed is a whole number from 0 to 2147483647/],
    ['layer.add', { sound: 'sd1', wave: 'sine', length: 1, mute: 'yes' }, 'INVALID_INPUT', /mute is true/],
    ['layer.add', { sound: 'sd1', wave: 'sine', length: 1, vibrato: { rate: 5 } }, 'INVALID_INPUT', /A new vibrato needs rate .* and depth/],
    ['layer.add', { sound: 'sd1', wave: 'sine', length: 1, filter: { cutoff: [[0, 100]] } }, 'INVALID_INPUT', /A new filter needs type: lowpass, highpass, bandpass/],
    ['layer.add', { sound: 'sd1', wave: 'sine', length: 1, filter: { type: 'notch' } }, 'INVALID_INPUT', /filter\.type is one of lowpass, highpass, bandpass\. Got: "notch"/],
    ['layer.add', { sound: 'sd1', wave: 'sine', length: 1, filter: { type: 'lowpass', q: 50 } }, 'INVALID_INPUT', /filter\.q \(resonance\) is from 0\.1 to 20/],
    ['layer.set', { layer: 'ly1' }, 'INVALID_INPUT', /Give at least one field to change: wave, length/],
    ['layer.set', { layer: 'ly1', sound: 'sd2' }, 'INVALID_INPUT', /layer\.set does not move a layer\. Change its place in the sound with layer\.move/],
    ['layer.set', { layer: 'ly1', start: 9.8 }, 'INVALID_INPUT', /A layer must end by 10s/],
    ['layer.set', { layer: 'mk1', wave: 'sine' }, 'INVALID_INPUT', /mk1 given in layer is a mark, not a layer/],
    ['layer.move', { layer: 'ly1', after: 'ly1' }, 'INVALID_INPUT', /cannot be ly1 itself/],
    ['layer.remove', { layer: 'ly99' }, 'TARGET_NOT_FOUND', /Cannot find layer ly99/],
  ] as Array<[string, Record<string, unknown>, string, RegExp]>) {
    assert.match(fail(await send(w, [{ op, input }]), code).summary, re, `${op} ${JSON.stringify(input)}`);
  }
});

test('curve.set: 곡선 하나를 통째로 바꾸고, 점을 시각 차례로 정리하며, 틀린 점은 까닭과 함께 거절한다', async () => {
  const { w } = await retro();
  const r = ok(await send(w, [{ op: 'curve.set', input: { layer: 'ly1', curve: 'pitch', points: [[0.2, 900, 'linear'], [0, 200, 'smooth'], [0.1, 440, 'hold']] } }]));
  assert.deepEqual((await content(w, 'ly1'))!.pitch, [[0, 200, 'smooth'], [0.1, 440, 'hold'], [0.2, 900]], 'linear 는 빼고 적는다');
  assert.match(r.summary, /^Set the pitch curve of layer ly1 "tone": 0s 200 Hz \(G3 \+35 cents\) \[smooth\], 0\.1s 440 Hz \(A4\) \[hold\], 0\.2s 900 Hz \(A5 \+39 cents\)\. The sound is 0\.26s long\.$/);
  ok(await send(w, [{ op: 'curve.set', input: { layer: 'ly3', curve: 'cutoff', points: [[0, 9000], [0.05, 400, 'exp']] } }]));
  assert.deepEqual((await content(w, 'ly3'))!.filter.cutoff, [[0, 9000], [0.05, 400, 'exp']]);
  ok(await send(w, [{ op: 'curve.set', input: { layer: 'ly1', curve: 'volume', points: [] } }]));
  assert.match(await aiText(w, 'ly1'), /volume: no points \(1 all the way\)/);
  // 같은 시각의 점은 준 차례를 지킨다(곧바로 뛰는 값)
  ok(await send(w, [{ op: 'curve.set', input: { layer: 'ly2', curve: 'pitch', points: [[0.1, 900], [0, 500], [0.1, 300]] } }]));
  assert.deepEqual((await content(w, 'ly2'))!.pitch, [[0, 500], [0.1, 900], [0.1, 300]]);
  for (const [input, code, re] of [
    [{ layer: 'ly1', curve: 'cutoff', points: [[0, 100]] }, 'INVALID_STATE', /Layer ly1 has no filter, so it has no cutoff curve\. Add a filter first with layer\.set/],
    [{ layer: 'ly1', curve: 'speed', points: [] }, 'INVALID_INPUT', /curve is one of pitch, volume, cutoff\. Got: "speed"/],
    [{ layer: 'ly1', curve: 'pitch' }, 'INVALID_INPUT', /points is required: the whole new curve/],
    [{ layer: 'ly1', curve: 'pitch', points: { 0: 440 } }, 'INVALID_INPUT', /pitch is a list of points, like \[\[0, 440\], \[0\.2, 880\]\]/],
    [{ layer: 'ly1', curve: 'pitch', points: [[0, 30000]] }, 'INVALID_INPUT', /hz of pitch\[0\] is from 1 to 22050\. Got: 30000/],
    [{ layer: 'ly1', curve: 'volume', points: [[0, 5]] }, 'INVALID_INPUT', /v of volume\[0\] \(volume\) is from 0 to 4/],
    [{ layer: 'ly1', curve: 'volume', points: [[-1, 1]] }, 'INVALID_INPUT', /t of volume\[0\] \(seconds from the layer start\) is from 0 to 10/],
    [{ layer: 'ly1', curve: 'volume', points: [[0, 1, 'cubic']] }, 'INVALID_INPUT', /The third value of volume\[0\] is a shape: shape is one of linear, exp, smooth, hold/],
    [{ layer: 'ly1', curve: 'volume', points: [[0]] }, 'INVALID_INPUT', /volume\[0\] is not a point: volume points are \[t, v\] or \[t, v, shape\]/],
    [{ layer: 'ly1', curve: 'volume', points: Array.from({ length: 257 }, (_, i) => [i / 100, 1]) }, 'INVALID_INPUT', /volume has 257 points\. A curve has at most 256/],
  ] as Array<[Record<string, unknown>, string, RegExp]>) {
    assert.match(fail(await send(w, [{ op: 'curve.set', input }]), code).summary, re, JSON.stringify(input));
  }
});

test('이름 붙은 시간: 한 순간과 구간, to: null 로 한 순간이 되고, 차례는 시각이다', async () => {
  const { w } = await retro();
  let r = ok(await send(w, [{ op: 'mark.add', input: { sound: 'sd1', name: 'land', from: 0.24 } }, { op: 'mark.add', input: { sound: 'sd1', name: 'takeoff', from: 0, to: 0.05 } }]));
  assert.match(r.summary, /^Added mark \(mk8\) "land" 0\.24s to sound sd1 "Jump"\. Added mark \(mk9\) "takeoff" 0s~0\.05s to sound sd1 "Jump"\.$/);
  assert.deepEqual((await screen(w)).sounds[0].marks, [
    { id: 'mk9', name: 'takeoff', from: 0, to: 0.05 },
    { id: 'mk1', name: 'rise', from: 0, to: 0.22 },
    { id: 'mk8', name: 'land', from: 0.24, to: null },
  ], '시작 시각, 끝 시각의 차례다');
  r = ok(await send(w, [{ op: 'mark.set', input: { mark: 'mk1', to: null, name: 'start' } }]));
  assert.match(r.summary, /^Changed mark \(mk1\) "rise" 0s~0\.22s to \(mk1\) "start" 0s\.$/);
  ok(await send(w, [{ op: 'mark.set', input: { mark: 'mk8', to: 0.24 } }]));
  assert.equal((await content(w, 'mk8'))!.to, null, 'from 과 같은 to 는 한 순간이다');
  assert.match(fail(await send(w, [{ op: 'mark.set', input: { mark: 'mk9', from: 0.1 } }]), 'INVALID_INPUT').summary, /^to \(0\.05s\) is earlier than from \(0\.1s\)\. For a time range give to later than from; for one moment leave to out or give null/);
  assert.match(fail(await send(w, [{ op: 'mark.add', input: { sound: 'sd1', name: 'x', from: 0.2, to: 0.1 } }]), 'INVALID_INPUT').summary, /^to \(0\.1s\) is earlier than from \(0\.2s\)/);
  ok(await send(w, [{ op: 'mark.set', input: { mark: 'mk9', to: 0 } }]));
  assert.equal((await content(w, 'mk9'))!.to, null, 'to 가 from 과 같으면 한 순간이다');
  assert.match(fail(await send(w, [{ op: 'mark.add', input: { sound: 'sd1', name: 'x' } }]), 'INVALID_INPUT').summary, /from is required/);
  assert.match(fail(await send(w, [{ op: 'mark.add', input: { sound: 'sd1', from: 0 } }]), 'INVALID_INPUT').summary, /name is required/);
  assert.match(fail(await send(w, [{ op: 'mark.add', input: { sound: 'sd1', name: 'x', from: 11 } }]), 'INVALID_INPUT').summary, /from \(seconds\) is from 0 to 10/);
  r = ok(await send(w, [{ op: 'mark.remove', input: { mark: 'mk8' } }]));
  assert.match(r.summary, /^Removed mark \(mk8\) "land" 0\.24s of sound sd1 "Jump"\.$/);
});

test('wav.set: 화면이 올린 WAV 작업 파일만 받고, 지문으로 최신인지 옛 것인지 적는다', async () => {
  const { w } = await retro();
  const sj = await screen(w);
  const jump = sj.sounds[0];
  const bytes = sfxWav(sfxRender(jump, jump.layers as any));
  const wav = await addFile(w, bytes, 'Jump.wav');
  assert.deepEqual([wav.mediaType, wav.kind], ['audio/wav', 'other'], '코어는 .wav 를 audio/wav 로 적는다');
  let r = ok(await send(w, [{ op: 'wav.set', input: { sound: 'sd1', file: wav.id, digest: jump.digest } }]));
  assert.match(r.summary, new RegExp(`^Linked WAV ${wav.id} to sound sd1 "Jump"\\. It matches the current sound\\.$`));
  assert.deepEqual((await screen(w)).sounds[0].wav, { file: wav.id, digest: jump.digest });
  assert.match(await aiText(w, 'sd1'), new RegExp(`WAV up to date \\(file ${wav.id}, ${bytes.length} bytes\\)`));
  // 이름은 소리를 바꾸지 않는다. gain 은 바꾼다
  ok(await send(w, [{ op: 'sound.set', input: { sound: 'sd1', name: 'Jump!' } }]));
  assert.match(await aiText(w, 'sd1'), /WAV up to date/);
  ok(await send(w, [{ op: 'sound.set', input: { sound: 'sd1', gain: 0.5 } }]));
  assert.match(await aiText(w, 'sd1'), /WAV out of date \(the sound changed after the WAV was made; ask the person to press Save WAV\)/);
  assert.notEqual((await screen(w)).sounds[0].digest, jump.digest);
  // 옛 지문으로 다는 것도 받고 옛 것이라 알린다
  r = ok(await send(w, [{ op: 'wav.set', input: { sound: 'sd2', file: wav.id, digest: jump.digest } }]));
  assert.match(r.summary, /It was made from an older version of the sound, so it is out of date/);
  // 거절: 작업에 없는 파일, WAV 가 아닌 파일, 틀린 지문
  const text = await addFile(w, new TextEncoder().encode('just some notes'), 'notes.txt');
  const bin = await addFile(w, bytes.slice(0, 200), 'jump.bin');
  for (const [input, code, re] of [
    [{ sound: 'sd1', file: 'file-99', digest: jump.digest }, 'TARGET_NOT_FOUND', /file-99 is not a file of this work/],
    [{ sound: 'sd1', file: text.id, digest: jump.digest }, 'INVALID_INPUT', new RegExp(`${text.id} \\("notes\\.txt"\\) is text/plain; charset=utf-8, not a WAV file\\. Accepted media types: audio/wav, audio/x-wav, audio/wave, audio/vnd\\.wave`)],
    [{ sound: 'sd1', file: bin.id, digest: jump.digest }, 'INVALID_INPUT', /is application\/octet-stream, not a WAV file[\s\S]*name that ends in \.wav/],
    [{ sound: 'sd1', file: wav.id, digest: 'XYZ' }, 'INVALID_INPUT', /digest is the sfxDigest of the sound when the WAV was made: 8 lowercase hex digits/],
    [{ sound: 'sd1', file: 'wav' }, 'INVALID_INPUT', /file is the id of a work file such as file-7/],
    [{ sound: 'sd1', file: null, digest: 'aaaaaaaa' }, 'INVALID_INPUT', /To remove the WAV link give file: null and no digest/],
  ] as Array<[Record<string, unknown>, string, RegExp]>) {
    assert.match(fail(await send(w, [{ op: 'wav.set', input }]), code).summary, re, JSON.stringify(input));
  }
  // file: null 은 연결만 없앤다
  r = ok(await send(w, [{ op: 'wav.set', input: { sound: 'sd1', file: null } }]));
  assert.match(r.summary, new RegExp(`Removed the WAV link of sound sd1 "Jump!"\\. File ${wav.id} stays in the work`));
  assert.match(await aiText(w, 'sd1'), /WAV none/);
});

// --- 검사 ---

test('validate: 한도와 어긋난 내용을 까닭과 함께 막는다', async () => {
  const { w } = await retro();
  // 효과음 하나의 층 32개
  const many = Array.from({ length: 31 }, () => ({ wave: 'sine', length: 0.1 }));
  ok(await send(w, [{ op: 'sound.add', input: { name: 'Big', layers: many.slice(0, 31) } }]));
  ok(await send(w, [{ op: 'layer.add', input: { sound: 'sd6', wave: 'sine', length: 0.1 } }]));
  const over = fail(await send(w, [{ op: 'layer.add', input: { sound: 'sd6', wave: 'sine', length: 0.1 } }]), 'INVALID_STATE');
  assert.match(over.summary, /Sound sd6 has 33 layers\. A sound has at most 32/);
  // 이름 붙은 시간 32개
  ok(await send(w, Array.from({ length: MAX_MARKS }, (_, i) => ({ op: 'mark.add', input: { sound: 'sd6', name: `m${i}`, from: i / 100 } }))));
  assert.match(fail(await send(w, [{ op: 'mark.add', input: { sound: 'sd6', name: 'one more', from: 0 } }]), 'INVALID_STATE').summary, /Sound sd6 has 33 marks\. A sound has at most 32/);
  // 직접 만든 상태로 나머지 한도와 어긋난 내용
  const s = await snapOf(w);
  const v = (records: Record<string, RecordValue>, changed: string[]) => runner.call(sfxPlugin, 'validate', [{ records }, changed]) as Array<{ code: string; record: string; message: string }>;
  const sound = (i: number): RecordValue => ({ id: `sd${i}`, type: 'sound', owner: 'p1', content: { name: `s${i}`, order: `V${i}`, gain: 0.8, echo: null, wav: null } });
  const sixtyFive = Object.fromEntries(Array.from({ length: MAX_SOUNDS + 1 }, (_, i) => [`sd${i + 1}`, sound(i + 1)]));
  assert.deepEqual(v(sixtyFive, ['sd65']).map((x) => x.code), ['too_many_sounds']);
  const layer = (i: number, sound: string, points = 1): RecordValue => ({ id: `ly${i}`, type: 'layer', owner: 'p1', content: { sound, name: '', order: 'V', wave: 'sine', start: 0, length: 1, pitch: Array.from({ length: points }, (_, k) => [k / 1000, 440]), volume: [], duty: 0.5, harmonics: null, vibrato: null, filter: null, seed: 1, mute: false } });
  const wide: Record<string, RecordValue> = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`sd${i + 1}`, sound(i + 1)]));
  for (let i = 1; i <= MAX_LAYERS + 1; i += 1) wide[`ly${i}`] = layer(i, `sd${(i % 9) + 1}`);
  assert.deepEqual(v(wide, ['ly1']).map((x) => [x.code, x.message]), [['too_many_layers', 'There can be at most 256 layers on this screen in all (there are 257). Remove layers or sounds first']]);
  // 점 256개의 층 80개(20,480점)는 효과음마다의 층 한도(32) 안이지만 화면 전체의 점 한도를 넘는다
  const dense: Record<string, RecordValue> = { sd1: sound(1), sd2: sound(2), sd3: sound(3) };
  for (let i = 1; i <= 80; i += 1) dense[`ly${i}`] = layer(i, `sd${(i % 3) + 1}`, 256);
  assert.ok(80 * 256 > MAX_POINTS);
  assert.deepEqual(v(dense, ['ly80']).map((x) => [x.code, x.record]), [['too_many_points', 'ly80']]);
  assert.match(v(dense, ['ly80'])[0].message, /at most 20000 curve points on this screen in all \(there are 20480\)/);
  // 어긋난 내용과 없는 효과음을 가리키는 것
  const bad = { ...s.records, ly1: { ...s.records.ly1, content: { ...(s.records.ly1.content as object), wave: 'organ' } } };
  assert.deepEqual(v(bad, ['ly1']).map((x) => [x.code, x.message]), [['bad_layer', 'ly1: the wave is unknown']]);
  const orphan = { ...s.records, ly1: { ...s.records.ly1, content: { ...(s.records.ly1.content as object), sound: 'sd99' } } };
  assert.deepEqual(v(orphan, ['ly1']).map((x) => x.code), ['dangling_ref']);
  const unsorted = { ...s.records, ly1: { ...s.records.ly1, content: { ...(s.records.ly1.content as object), pitch: [[0.2, 400], [0, 300]] } } };
  assert.match(v(unsorted, ['ly1'])[0].message, /not in time order/);
  const { sd1: _gone, ...noSound } = s.records;
  assert.deepEqual(v(noSound, ['sd1']).map((x) => [x.code, x.record]).sort(), [['dangling_ref', 'ly1'], ['dangling_ref', 'mk1']]);
  const badSound = { ...s.records, sd1: { ...s.records.sd1, content: { ...(s.records.sd1.content as object), wav: { file: 'x', digest: 'y' } } } };
  assert.deepEqual(v(badSound, ['sd1']).map((x) => x.message), ['sd1: wav is not null or { file, digest }']);
  assert.deepEqual(v(s.records, Object.keys(s.records)), []);
  // 참조
  assert.deepEqual(runner.call(sfxPlugin, 'extractRefs', [s.records.ly1]), [{ from: 'ly1', to: 'sd1', kind: 'sound' }]);
  assert.deepEqual(runner.call(sfxPlugin, 'extractRefs', [s.records.mk1]), [{ from: 'mk1', to: 'sd1', kind: 'sound' }]);
  assert.deepEqual(runner.call(sfxPlugin, 'extractRefs', [s.records.sd1]), []);
  assert.deepEqual(runner.call(sfxPlugin, 'resolveTarget', [s, { id: 'ly2' }]), { found: true, label: 'layer ly2 "chime" of sound sd2 "Coin"' });
  assert.deepEqual(runner.call(sfxPlugin, 'resolveTarget', [s, { id: 'mk4' }]), { found: true, label: 'mark (mk4) "impact" 0s of sound sd3 "Hit"' });
  assert.deepEqual(runner.call(sfxPlugin, 'resolveTarget', [s, { id: 'sd9' }]), { found: false });
});

// --- 읽기 ---

test('읽기: 글과 화면 데이터(합성 값 전부, 지문, 길이), 범위', async () => {
  const { w } = await retro();
  const text = await aiText(w);
  assert.match(text, /Sound Effects: 5 sounds\. Times are in seconds\. A curve point is "time value" and t is counted from the start of its layer/);
  assert.match(text, /\(sd1\) "Jump": length 0\.26s, gain 0\.8, no echo, 1 layer, WAV none\n- \(ly1\) "tone": square wave, duty 0\.5, plays 0s to 0\.26s \(0\.26s long\)\n {2}pitch: 0s 180 Hz \(F#3 -47 cents\), 0\.22s 640 Hz \(D#5 \+49 cents\)\n {2}volume: 0s 0, 0\.006s 0\.45, 0\.06s 0\.45 \[exp\], 0\.26s 0\nmarks: \(mk1\) "rise" 0s~0\.22s/);
  assert.match(text, /\(sd2\) "Coin"[^\n]*\n- \(ly2\) "chime": square wave, duty 0\.25, [^\n]*\n {2}pitch: 0s 987\.767 Hz \(B5\) \[hold\], 0\.07s 1318\.51 Hz \(E6\)/);
  assert.match(text, /- \(ly3\) "crack": noise, seed 7, plays 0s to 0\.13s \(0\.13s long\)\n {2}pitch \(noise rate: how often the noise value changes\): 0s 8000 Hz, 0\.12s 2000 Hz\n {2}volume: 0s 0, 0\.002s 0\.5 \[exp\], 0\.13s 0\n {2}filter: lowpass, q 0\.8, cutoff: 0s 7000 Hz/);
  assert.match(text, /\(sd4\) "Laser": length 0\.55s, gain 0\.7, echo delay 0\.07s, feedback 0\.25, mix 0\.25, 1 layer, WAV none\n- \(ly5\) "zap": square wave, duty 0\.25, plays 0s to 0\.2s \(0\.2s long\), vibrato 28 per second, 0\.6 semitones/);
  assert.doesNotMatch(text, /may clip/, '샘플은 잘릴 염려가 없다');
  // 화면 데이터: 6절의 모양 그대로이고 화면이 그대로 sfxRender 에 넣을 수 있다
  const sj = await screen(w);
  const m = buildModel(await snapOf(w));
  assert.deepEqual(Object.keys(sj), ['sounds']);
  assert.deepEqual(Object.keys(sj.sounds[0]), ['id', 'name', 'gain', 'echo', 'wav', 'digest', 'length', 'layers', 'marks']);
  assert.deepEqual(Object.keys(sj.sounds[0].layers[0]), ['id', 'name', 'wave', 'start', 'length', 'pitch', 'volume', 'duty', 'harmonics', 'vibrato', 'filter', 'seed', 'mute']);
  assert.deepEqual(sj.sounds[0], {
    id: 'sd1', name: 'Jump', gain: 0.8, echo: null, wav: null, digest: m.sounds[0].digest, length: 0.26,
    layers: [{ id: 'ly1', name: 'tone', wave: 'square', start: 0, length: 0.26, pitch: [[0, 180], [0.22, 640]], volume: [[0, 0], [0.006, 0.45], [0.06, 0.45, 'exp'], [0.26, 0]], duty: 0.5, harmonics: null, vibrato: null, filter: null, seed: 1, mute: false }],
    marks: [{ id: 'mk1', name: 'rise', from: 0, to: 0.22 }],
  });
  for (const x of sj.sounds) {
    assert.equal(x.digest, sfxDigest(x, x.layers as any), '화면이 같은 값으로 같은 지문을 구한다');
    assert.equal(x.length, sfxLength(x, x.layers as any));
    const samples = sfxRender(x, x.layers as any);
    assert.equal(samples.length, Math.round(x.length * SFX_RATE));
  }
  // 범위: 효과음, 층, 이름 붙은 시간. 화면 데이터도 고른 것만이다
  const one = await w.reads.readConcept(w.ai, { target: 'ly4' });
  // 코어가 붙이는 앞뒤 글(메모, 내 변경)을 빼고 이 플러그인의 글만 본다
  const own = (t: string) => t.replace(/ \*/g, '').split('Times are in seconds.')[1].split('\nMemo box')[0];
  one.text = own(one.text);
  assert.match(one.text, /\(sd3\) "Hit": length 0\.16s[^\n]*\n- \(ly4\) "thump"/);
  assert.doesNotMatch(one.text, /ly3|mk4/);
  assert.equal(one.scope, 'Read layer ly4');
  const many = await w.reads.readConcept(w.ai, { targets: ['mk6', 'sd1'] });
  many.text = own(many.text);
  assert.match(many.text, /\(sd1\) "Jump"[\s\S]*\(sd5\) "Explosion"[^\n]*\nmarks: \(mk6\) "blast" 0s~0\.05s$/m);
  assert.doesNotMatch(many.text, /ly6|mk7/);
  const scoped = runner.call(sfxPlugin, 'project', [await snapOf(w), { targets: ['mk6', 'sd1'] }, []]) as { json: ScreenJson; records: string[] };
  assert.deepEqual(scoped.json.sounds.map((x) => [x.id, x.layers.map((l) => l.id), x.marks.map((k) => k.id)]), [['sd1', ['ly1'], ['mk1']], ['sd5', [], ['mk6']]]);
  assert.deepEqual(scoped.records, ['sd1', 'ly1', 'mk1', 'sd5', 'mk6']);
  const missing = runner.call(sfxPlugin, 'project', [await snapOf(w), { target: 'zz1' }, []]) as { error?: string; summary?: string };
  assert.deepEqual([missing.error, missing.summary], ['TARGET_NOT_FOUND', 'Cannot find scope "zz1". A scope is a sound id (sd1), a layer id (ly2) or a mark id (mk1)']);
  const tooMany = runner.call(sfxPlugin, 'project', [await snapOf(w), { targets: Array(21).fill('sd1') }, []]) as { error?: string };
  assert.equal(tooMany.error, 'INVALID_INPUT');
  // 잘릴 수 있는 효과음은 글이 알린다(소리를 만들지 않고 구한 위 끝)
  ok(await send(w, [{ op: 'sound.add', input: { name: 'Loud', gain: 1, layers: [{ wave: 'square', length: 0.2 }, { wave: 'square', length: 0.2, pitch: [[0, 660]] }, { wave: 'saw', length: 0.2 }] } }]));
  assert.match(await aiText(w, 'sd6'), /The layers can add up to about 3, so it may clip above 1: read_content measures the real peak/);
});

// --- 선택 설명 ---

test('선택 설명: 효과음, 구간에서 층마다 처음과 끝의 높이와 크기, 곡선의 점, 이름 붙은 시간, 재생 위치', async () => {
  const { w } = await retro();
  // 효과음만
  let d = await describe(w, { sound: 'sd1', at: 0.1 });
  assert.deepEqual([d.targets, d.gone], [['sd1'], []]);
  assert.match(d.text, /^Selected sound: \(sd1\) "Jump": length 0\.26s, gain 0\.8, no echo, 1 layer, WAV none\nThe play position the person was looking at: 0\.1s \(paused\)\.\nThe person selected the whole sound/);
  // 구간: 층마다 구간의 처음과 끝의 값(높이는 음 이름도)
  d = await describe(w, { sound: 'sd3', range: { from: 0.05, to: 0.15 }, at: 0.12, playing: true, rev: 'h2' }, 'h2');
  assert.match(d.text, /The sound was playing when the person sent this\. The play position was 0\.12s\./);
  assert.match(d.text, /Selected time: from 0\.05s to 0\.15s \(0\.1s long\) of the sound\. Marks in it: \(mk4\) "impact" 0s\.|Selected time: from 0\.05s to 0\.15s \(0\.1s long\) of the sound\./);
  assert.match(d.text, /Each layer at the start and the end of the range:\n- \(ly3\) "crack" noise: at 0\.05s pitch [\d.]+ Hz noise rate, volume [\d.]+; at 0\.15s not playing \(the layer plays 0s to 0\.13s\)\n- \(ly4\) "thump" triangle wave: at 0\.05s pitch [\d.]+ Hz \([A-G]#?\d[^)]*\), volume [\d.]+; at 0\.15s pitch [\d.]+ Hz \([A-G]#?\d[^)]*\), volume [\d.]+/);
  assert.match(d.text, /To change only this range, change the curve points inside it/);
  assert.deepEqual(d.targets, ['sd3', 'ly3', 'ly4']);
  // 높이와 크기의 값: thump 는 220 Hz 에서 0.14초에 55 Hz 로 음의 높이로 고르게 내려간다. 0.07초는 그 가운데(110 Hz, A2)
  d = await describe(w, { sound: 'sd3', layers: ['ly4'], range: { from: 0.07, to: 0.14 } });
  assert.match(d.text, /The selected layers at the start and the end of the range:\n- \(ly4\) "thump" triangle wave: at 0\.07s pitch 110 Hz \(A2\), volume [\d.]+; at 0\.14s pitch 55 Hz \(A1\), volume [\d.]+/);
  assert.match(d.text, /1 selected layer:\n- \(ly4\) "thump": triangle wave/);
  // 곡선의 점과 이름 붙은 시간
  d = await describe(w, { sound: 'sd2', points: [{ layer: 'ly2', curve: 'pitch', index: 1 }, { layer: 'ly2', curve: 'volume', index: 9 }], mark: 'mk3' });
  assert.match(d.text, /Selected mark: \(mk3\) "second note" 0\.07s~0\.42s\./);
  assert.match(d.text, /- point 1 of the pitch curve of \(ly2\) "chime" square wave: \[0\.07, 1318\.51\], that is 1318\.51 Hz \(E6\) at 0\.07s from the layer start \(0\.07s of the sound\)\. The whole curve: 0s 987\.767 Hz \(B5\) \[hold\], 0\.07s 1318\.51 Hz \(E6\)/);
  assert.match(d.text, /- point 9 of the volume curve of \(ly2\) "chime" square wave: no longer exists \(the curve has 4 points now\)/);
  assert.match(d.text, /To change these points, send curve\.set with the whole curve/);
  assert.deepEqual(d.targets, ['sd2', 'mk3', 'ly2']);
  // 지워진 것
  ok(await send(w, [{ op: 'layer.remove', input: { layer: 'ly3' } }, { op: 'mark.remove', input: { mark: 'mk4' } }]));
  d = await describe(w, { sound: 'sd3', layers: ['ly3', 'ly4'], mark: 'mk4', points: [{ layer: 'ly3', curve: 'cutoff', index: 0 }], labels: { ly3: 'crack', mk4: 'impact' } });
  assert.deepEqual(d.gone, ['mk4', 'ly3']);
  assert.match(d.text, /The selected mark \(mk4\) "impact" has since been removed\./);
  assert.match(d.text, /- \(ly3\) "crack" \(since removed, or not in this sound\)/);
  assert.match(d.text, /- point 0 of the cutoff curve of layer ly3: the layer has since been removed/);
  ok(await send(w, [{ op: 'sound.remove', input: { sound: 'sd3' } }]));
  d = await describe(w, { sound: 'sd3', layers: ['ly4'], labels: { sd3: 'Hit' } });
  assert.deepEqual([d.targets, d.gone], [[], ['sd3', 'ly4']]);
  assert.match(d.text, /The selected sound \(sd3\) "Hit" has since been removed/);
  // 다른 플러그인처럼 format 칸으로 와도 받는다. 틀린 내용은 거절한다
  const s = await snapOf(w);
  const call = (selection: unknown) => callExtra('describeSelection', [s, { selection, redrawn: null }]);
  assert.deepEqual(call({ format: 'aic.sfx/selection-1', sound: 'sd1' }).targets, ['sd1']);
  for (const [selection, re] of [
    [{ kind: 'aic.png/selection-1', sound: 'sd1' }, /The selection kind is not aic\.sfx\/selection-1/],
    [{ kind: 'aic.sfx/selection-1' }, /needs sound/],
    [{ kind: 'aic.sfx/selection-1', sound: 'sd1', range: { from: 0.3, to: 0.1 } }, /range of a selection is \{ from, to \}/],
    [{ kind: 'aic.sfx/selection-1', sound: 'sd1', points: [{ layer: 'ly1', curve: 'pitch', index: -1 }] }, /Each item of points is \{ layer, curve/],
    [{ kind: 'aic.sfx/selection-1', sound: 'sd1', at: -1 }, /at of a selection is the play position/],
    [{ kind: 'aic.sfx/selection-1', sound: 'sd1', playing: 'yes' }, /playing of a selection is true or false/],
  ] as Array<[unknown, RegExp]>) {
    const r = call(selection);
    assert.equal(r.error, 'INVALID_INPUT', JSON.stringify(selection));
    assert.match(r.summary, re);
  }
});

// --- 출력 ---

test('그림의 표본 수: 길면 낮추고 8,000 아래로는 내리지 않으며, 넘치는 효과음은 그림 대신 글을 적는다(3.1절)', async () => {
  const sound = (id: string, seconds: number, layers = 1, wave = 'square', harmonics: number[] | null = null) => ({
    id,
    c: { name: id, order: 'V', gain: 0.8, echo: null, wav: null },
    layers: Array.from({ length: layers }, (_, i) => ({ id: `${id}-${i}`, c: { sound: id, name: '', order: 'V', wave, start: 0, length: seconds, pitch: [], volume: [], duty: 0.5, harmonics, vibrato: null, filter: null, seed: 1, mute: false } })),
    marks: [],
    length: seconds,
    digest: '',
  });
  const plan = (...sounds: any[]) => planRenders(sounds.map((s) => ({ sound: s })));
  assert.deepEqual(plan(sound('a', 1)), { rate: SFX_RATE, fits: [true], heavy: [false] });
  assert.equal(plan(sound('a', 2.72)).rate, 44100, '120,000 / 2.72 은 44,100 을 조금 넘는다');
  assert.equal(plan(sound('a', 10)).rate, 12000, '10초 한 층: 표본 120,000 / 10 = 12,000 이 일 200,000 / 12.5 = 16,000 보다 낮다');
  assert.deepEqual(plan(sound('a', 10, 4)).fits, [false], '10초 네 층은 8,000 으로도 넘친다');
  assert.deepEqual(plan(sound('a', 10, 4)).heavy, [true]);
  // 무거운 것은 셈에서 빼서 다른 효과음을 거칠게 하지 않는다. 함께라서 넘치는 것은 뒤의 것이다
  const mixed = plan(sound('heavy', 10, 8), sound('b', 0.5), sound('c', 0.5));
  assert.deepEqual([mixed.rate, mixed.fits, mixed.heavy], [44100, [false, true, true], [true, false, false]]);
  const crowd = plan(...Array.from({ length: 20 }, (_, i) => sound(`s${i}`, 1)));
  assert.equal(crowd.rate, MIN_RATE);
  assert.ok(crowd.fits.slice(0, 4).every(Boolean) && !crowd.fits[19]);
  const used = crowd.fits.filter(Boolean).length;
  assert.ok(used * MIN_RATE * 1 <= SAMPLE_BUDGET && used * MIN_RATE * 1.25 <= WORK_BUDGET, `${used} 개`);
  // 배음이 많은 층은 무겁다
  assert.deepEqual([plan(sound('h', 2, 1, 'harmonics', Array(32).fill(0.5))).rate, plan(sound('q', 2)).rate], [25100, 44100]);
});

test('출력 svg: 효과음 모두를 위아래로, 보기 조건(효과음, 층, 구간, 이름 붙은 시간)이면 그것만. 틀린 값은 전체를 내지 않고 거절한다', async () => {
  const { w } = await retro();
  const s = await snapOf(w);
  const all = callExtra('renderOutput', [s, { format: 'svg', revision: 'h2' }]);
  assert.equal(all.ok, true);
  assert.deepEqual([all.mediaType, all.fileName], ['image/svg+xml; charset=utf-8', 'sound-effects.svg']);
  assert.deepEqual(all.basis, { revision: 'h2', sounds: 5, layers: 7, rate: 44100, drawn: ['sd1', 'sd2', 'sd3', 'sd4', 'sd5'] });
  const svg: string = all.content;
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="800" height="\d+" viewBox="0 0 800 \d+" font-family="sans-serif">\n<!-- aic.sfx 0.2.3; revision h2; drawn at 44100 samples per second -->\n<rect width="800" height="\d+" fill="#ffffff"\/>/);
  assert.doesNotMatch(svg, /<script|href|on[a-z]+=|url\(/i, '스크립트와 바깥 주소가 없다');
  for (const name of ['Jump \\(sd1\\)', 'Coin \\(sd2\\)', 'Hit \\(sd3\\)', 'Laser \\(sd4\\)', 'Explosion \\(sd5\\)', 'tone square wave', 'crack noise', 'rumble triangle wave']) assert.match(svg, new RegExp(name));
  assert.ok(svg.length < 1024 * 1024);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [s, { format: 'svg', revision: 'h2' }]), JSON.stringify));
  // 효과음 하나: 크게 그리고 표본 수는 44,100 이다
  const one = callExtra('renderOutput', [s, { format: 'svg', view: { sound: 'sd5' } }]);
  assert.deepEqual([one.fileName, one.basis], ['explosion.svg', { revision: null, sound: 'sd5', layer: null, from: 0, to: 1.1, mark: null, rate: 44100, drawn: true }]);
  assert.match(one.content, /Explosion \(sd5\) {2}1\.1s {2}peak 0\.865/);
  assert.match(one.content, /blast noise {2}500~3000 Hz {2}lowpass/);
  // 층 하나만(끈 층이어도 켜고 그린다)
  ok(await send(w, [{ op: 'layer.set', input: { layer: 'ly7', mute: true } }]));
  const s2 = await snapOf(w);
  const layer = callExtra('renderOutput', [s2, { format: 'svg', view: { sound: 'sd5', layer: 'ly7' } }]);
  assert.equal(layer.fileName, 'explosion-rumble.svg');
  assert.match(layer.content, /layer ly7 only \(muted in the sound, drawn as if on\)/);
  assert.doesNotMatch(layer.content, /blast noise/);
  // 구간과 이름 붙은 시간
  const range = callExtra('renderOutput', [s2, { format: 'svg', view: { sound: 'sd1', from: 0.05, to: 0.1 } }]);
  assert.deepEqual([range.fileName, range.basis.from, range.basis.to], ['jump-0.05s-0.1s.svg', 0.05, 0.1]);
  assert.match(range.content, /0\.05s to 0\.1s/);
  const mark = callExtra('renderOutput', [s2, { format: 'svg', view: { sound: 'sd3', mark: 'mk4' } }]);
  assert.deepEqual([mark.fileName, mark.basis.from, mark.basis.to, mark.basis.mark], ['hit-impact.svg', 0, 0.05, 'mk4'], '한 순간이면 앞뒤 0.05초');
  const rangeMark = callExtra('renderOutput', [s2, { format: 'svg', view: { sound: 'sd2', mark: 'mk3' } }]);
  assert.deepEqual([rangeMark.basis.from, rangeMark.basis.to], [0.07, 0.42]);
  // 틀린 값
  for (const [view, code, re] of [
    [{ layer: 'ly1' }, 'INVALID_INPUT', /A view needs sound, a sound id such as sd1/],
    [{ sound: 'sd9' }, 'TARGET_NOT_FOUND', /There is no sound sd9\. Sounds: sd1 "Jump", sd2 "Coin"/],
    [{ sound: 3 }, 'INVALID_INPUT', /sound is a sound id such as sd1/],
    [{ sound: 'sd1', layer: 'ly2' }, 'TARGET_NOT_FOUND', /ly2 is a layer of sound sd2, not of sd1\. Give sound sd2/],
    [{ sound: 'sd1', layer: 'ly99' }, 'TARGET_NOT_FOUND', /Sound sd1 has no layer ly99\. Its layers: ly1/],
    [{ sound: 'sd1', mark: 'mk2' }, 'TARGET_NOT_FOUND', /mk2 is a mark of sound sd2, not of sd1/],
    [{ sound: 'sd1', mark: 'mk1', from: 0 }, 'INVALID_INPUT', /Give mark or from and to, not both/],
    [{ sound: 'sd1', from: 0.2, to: 0.1 }, 'INVALID_INPUT', /from \(0\.2\) must be earlier than to \(0\.1\)/],
    [{ sound: 'sd1', to: 3 }, 'INVALID_INPUT', /to is seconds from 0 to 0\.26 \(the end of sound sd1\)\. Got: 3/],
    [{ sound: 'sd1', from: '0' }, 'INVALID_INPUT', /from is a number of seconds/],
    [{ sound: 'sd1', size: 3 }, 'INVALID_INPUT', /The view does not know: size\. It takes: sound, layer, from, to, mark/],
    ['sd1', 'INVALID_INPUT', /The view is an object like \{ "sound": "sd1" \}/],
  ] as Array<[unknown, string, RegExp]>) {
    const r = callExtra('renderOutput', [s2, { format: 'svg', view }]);
    assert.equal(r.error, code, JSON.stringify(view));
    assert.match(r.summary, re);
  }
  // 형식부터 본다. 빈 상태의 svg 는 형식은 받고 효과음이 없다고 거절한다(코어가 이것으로 png 를 낼 수 있는지 안다)
  assert.equal(callExtra('renderOutput', [s, { format: 'png' }]).error, 'UNSUPPORTED_CAPABILITY');
  assert.equal(callExtra('renderOutput', [s, { format: 'wav' }]).error, 'UNSUPPORTED_CAPABILITY');
  assert.equal(callExtra('renderOutput', [{ records: {} }, { format: 'svg' }]).error, 'INVALID_STATE');
  assert.equal(callExtra('renderOutput', [s, { format: 'html', view: { sound: 'sd1' } }]).error, 'UNSUPPORTED_CAPABILITY');

  // 실제 코어의 그림 읽기: 보기 조건을 describe().views 에서 읽고, 바탕을 칠한 PNG 를 낸다
  const views = pluginViews(w.engine, sfxPlugin);
  assert.deepEqual(views.map((x) => Object.keys(x.input)), [['sound'], ['sound', 'layer'], ['sound', 'from', 'to'], ['sound', 'mark']]);
  const screens = new ConceptScreens(w.engine, w.reads);
  const seen = await screens.readImage(w.ai, { size: 400, view: { sound: 'sd1' } });
  assert.ok(seen.text.includes('view {"sound":"sd1"}'), seen.text);
  assert.equal(seen.png.width, 400);
  assert.deepEqual(decodePng(seen.png.bytes).rgba(1, 1), [255, 255, 255, 255]);
  const refused = async (view: unknown) => {
    try {
      await screens.readImage(w.ai, { view });
    } catch (e) {
      assert.ok(e instanceof AicError, String(e));
      return e;
    }
    throw new Error('거절되지 않았다');
  };
  const typo = await refused({ Sound: 'sd1' });
  assert.deepEqual([typo.code, typo.reason], ['INVALID_INPUT', 'view_unknown_key']);
  const gone = await refused({ sound: 'sd9' });
  assert.deepEqual([gone.code, gone.reason], ['TARGET_NOT_FOUND', 'view_rejected']);
});

test('출력 html: 재생 버튼이 있는 한 장짜리 페이지에 화면과 같은 계산 글과 합성 값을 담는다. base64 는 없다', async () => {
  const { w } = await retro();
  ok(await send(w, [{ op: 'sound.add', input: { name: '</script><b>"Boom" & co' } }]));
  const s = await snapOf(w);
  const html = callExtra('renderOutput', [s, { format: 'html', revision: 'h3' }]);
  assert.deepEqual([html.ok, html.mediaType, html.fileName], [true, 'text/html; charset=utf-8', 'sound-effects.html']);
  const page: string = html.content;
  assert.match(page, /^<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">[\s\S]*<title>Sound Effects<\/title>\n<!-- aic.sfx 0.2.3; revision h3 -->/);
  assert.ok(page.includes(`<script>${HTML_SCRIPT}</script>`) && HTML_SCRIPT.includes(SYNTH_BLOCK), '화면과 같은 계산 글을 고정 스크립트에 그대로 담는다');
  assert.match(page, /<button type="button" data-i="0">Play<\/button> <span class="name">Jump<\/span> <span class="meta">0\.26s<\/span>/);
  assert.match(page, /<button type="button" data-i="5" disabled>Play<\/button> <span class="name">&lt;\/script&gt;&lt;b&gt;&quot;Boom&quot; &amp; co<\/span> <span class="meta">silent<\/span>/);
  assert.equal(page.split('</script>').length, 3, '이름에 든 </script> 는 페이지를 끊지 않는다(데이터 칸과 고정 스크립트의 닫는 태그 둘뿐이다)');
  assert.match(page, /sfxQuantize\(sfxRender\(s, s\.layers\)\)/);
  assert.match(page, /createBuffer\(1, data\.length, SFX_RATE\)/);
  // data: 는 SDK 의 CSP(img-src data:)에만 있다. 소리 바이트(base64)는 없다
  assert.doesNotMatch(page.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''), /base64|data:/);
  assert.ok(page.length < 1024 * 1024);
  // 페이지의 합성 값으로 페이지의 계산을 돌리면 화면의 소리와 표본 하나까지 같다
  const data = JSON.parse(/<script type="application\/json" data-aic-data>(.*)<\/script>\n/.exec(page)![1]);
  const run = new Function(`${SYNTH_BLOCK}\nreturn (s) => sfxQuantize(sfxRender(s, s.layers));`)() as (x: unknown) => Float32Array;
  const sj = await screen(w);
  assert.deepEqual(Array.from(run(data[0])), Array.from(sfxQuantize(sfxRender(sj.sounds[0], sj.sounds[0].layers as any))));
  assert.equal(data[5].name, '</script><b>"Boom" & co');
  // 효과음이 하나면 그 이름이다
  const solo = await blank();
  ok(await send(solo, [{ op: 'sound.add', input: { name: 'Power Up!', layers: [{ wave: 'triangle', length: 0.3 }] } }]));
  const soloSnap = await snapOf(solo);
  assert.equal(callExtra('renderOutput', [soloSnap, { format: 'html' }]).fileName, 'power-up.html');
  assert.equal(callExtra('renderOutput', [soloSnap, { format: 'svg' }]).fileName, 'power-up.svg');
});

test('내용 읽기(read_content): 글 한 조각과 효과음마다 파형 그림, 가장 큰 크기와 잘림', async () => {
  const { w } = await retro();
  ok(await send(w, [{ op: 'sound.add', input: { name: 'Loud', gain: 1, layers: [{ wave: 'square', length: 0.2 }, { wave: 'square', length: 0.2, pitch: [[0, 660]] }, { wave: 'saw', length: 0.2 }] } }]));
  const s = await snapOf(w);
  const all = callExtra('readContent', [s, { revision: 'h3' }]);
  assert.deepEqual(all.parts.map((p: { type: string }) => p.type), ['text', 'svg', 'svg', 'svg', 'svg', 'svg', 'svg']);
  assert.deepEqual(all.parts.slice(1).map((p: { label: string }) => p.label), ['(sd1) "Jump"', '(sd2) "Coin"', '(sd3) "Hit"', '(sd4) "Laser"', '(sd5) "Explosion"', '(sd6) "Loud"']);
  const text: string = all.parts[0].text;
  assert.match(text, /^Sound Effects: 6 sounds\./);
  assert.match(text, /\n\(sd1\) "Jump": length 0\.26s[\s\S]*\n\(sd6\) "Loud"/);
  assert.match(text, /Measured on a render at \d+ samples per second \(the WAV uses 44100, so the peak can differ a little and high details can differ\):\n- \(sd1\) "Jump": peak 0\.\d+, no clipping/);
  assert.match(text, /- \(sd6\) "Loud": peak [\d.]+\. CLIPS: the WAV cuts everything above 1, which sounds harsh\. Lower gain or the layer volumes/);
  assert.match(all.parts[6].svg, /CLIPS/);
  assert.match(all.parts[6].svg, /stroke="#d32f2f" stroke-dasharray="4 3"/, '1 의 줄을 빨갛게 그린다');
  // 보기 조건: 그 효과음(그 층)만
  const one = callExtra('readContent', [s, { revision: 'h3', view: { sound: 'sd3', layer: 'ly4' } }]);
  assert.equal(one.parts.length, 2);
  assert.match(one.parts[0].text, /^\(sd3\) "Hit"[^\n]*\n- \(ly4\) "thump"[\s\S]*The picture shows layer ly4 only\.[\s\S]*Measured on a render at 44100 samples per second:\n- \(sd3\) "Hit" layer ly4: peak/);
  assert.doesNotMatch(one.parts[0].text, /ly3/);
  assert.equal(one.parts[1].label, '(sd3) "Hit" layer ly4 only');
  assert.equal(callExtra('readContent', [s, { view: { sound: 'sd9' } }]).error, 'TARGET_NOT_FOUND');
  assert.equal(callExtra('readContent', [s, { view: { sound: 'sd1', to: 9 } }]).error, 'INVALID_INPUT');
  assert.deepEqual(callExtra('readContent', [{ records: {} }, { revision: 'h1' }]).parts.length, 1);
  // 그림은 여덟 장까지다
  ok(await send(w, Array.from({ length: 4 }, (_, i) => ({ op: 'sound.copy', input: { sound: 'sd1', name: `Jump ${i}` } }))));
  const more = callExtra('readContent', [await snapOf(w), { revision: 'h4' }]);
  assert.equal(more.parts.filter((p: { type: string }) => p.type === 'svg').length, 8);
  assert.match(more.parts[0].text, /Only the first 8 sounds have pictures\. See another with view \{ "sound": "sd\d+" \}\./);
  // 실제 코어의 read_content: 글 다음에 PNG
  const screens = new ConceptScreens(w.engine, w.reads);
  const items = await screens.readContent(w.ai, { size: 200, view: { sound: 'sd2' } });
  assert.equal(items.filter((x) => x.type === 'image').length, 1);
  assert.match(items.filter((x) => x.type === 'text').map((x) => (x as { text: string }).text).join('\n'), /\(sd2\) "Coin"[\s\S]*peak 0\.\d+, no clipping/);
});

// --- 한도 안의 시간 ---

/** 가장 무거운 화면: 효과음 64개, 층 모두 256개(효과음마다 넷, 배음 32개와 필터와 떨림), 곡선의 점 모두 19,968개, 이름 붙은 시간 2,048개. */
function heaviest(seconds: number): Record<string, RecordValue> {
  const records: Record<string, RecordValue> = {};
  const n = 26;
  const curve = (lo: number, hi: number, len: number) => Array.from({ length: n }, (_, k) => [Math.round(((k * len) / (n - 1)) * 10000) / 10000, Math.round((lo + ((hi - lo) * ((k * 7) % n)) / n) * 1000) / 1000, ...(k % 3 ? [] : ['exp'])]);
  let so: string | undefined;
  let li = 0;
  let mi = 0;
  for (let i = 1; i <= MAX_SOUNDS; i += 1) {
    so = orderBetween(so, undefined);
    records[`sd${i}`] = { id: `sd${i}`, type: 'sound', owner: 'p1', content: { name: `Long sound ${i}`, order: so, gain: 0.8, echo: { delay: 0.3, feedback: 0.9, mix: 0.5 }, wav: null } };
    let lo: string | undefined;
    for (let k = 0; k < MAX_LAYERS / MAX_SOUNDS; k += 1) {
      li += 1;
      lo = orderBetween(lo, undefined);
      records[`ly${li}`] = {
        id: `ly${li}`,
        type: 'layer',
        owner: 'p1',
        content: { sound: `sd${i}`, name: `layer ${k}`, order: lo, wave: 'harmonics', start: 0, length: seconds, pitch: curve(50, 5000, seconds), volume: curve(0, 0.05, seconds), duty: 0.5, harmonics: Array.from({ length: SFX_LIMITS.harmonics }, (_, h) => 1 / (h + 1)), vibrato: { rate: 6, depth: 0.5 }, filter: { type: 'bandpass', cutoff: curve(100, 8000, seconds), q: 2 }, seed: 1, mute: false },
      };
    }
    for (let k = 0; k < MAX_MARKS; k += 1) {
      mi += 1;
      records[`mk${mi}`] = { id: `mk${mi}`, type: 'mark', owner: 'p1', content: { sound: `sd${i}`, name: `mark ${k}`, from: Math.round(k * 0.3 * 1000) / 1000, to: k % 2 ? Math.round((k * 0.3 + 0.2) * 1000) / 1000 : null } };
    }
  }
  return records;
}

test('가장 무거운 화면도 실제 격리 실행기에서 한 번 부름에 2초 안에 그리고 읽는다', () => {
  for (const seconds of [10, 0.3]) {
    const records = heaviest(seconds);
    const state = { records };
    assert.deepEqual(runner.call(sfxPlugin, 'validate', [state, Object.keys(records)]), [], '한도 안의 화면이다');
    const took: Record<string, number> = {};
    const timed = <T>(name: string, f: () => T): T => {
      const t0 = performance.now();
      const r = f();
      took[name] = Math.round(performance.now() - t0);
      return r;
    };
    // runner.call 은 10초를 넘으면 RESOURCE_LIMIT 으로 던진다. 부름마다 2초 안인지는 아래에서 따로 본다
    const project = timed('project', () => runner.call(sfxPlugin, 'project', [state, null, []]) as { text: string });
    const svg = timed('svg', () => callExtra('renderOutput', [state, { format: 'svg', revision: 'h1' }]));
    const one = timed('svg one', () => callExtra('renderOutput', [state, { format: 'svg', view: { sound: 'sd1' } }]));
    const layer = timed('svg layer', () => callExtra('renderOutput', [state, { format: 'svg', view: { sound: 'sd2', layer: 'ly5' } }]));
    const html = timed('html', () => callExtra('renderOutput', [state, { format: 'html' }]));
    const read = timed('readContent', () => callExtra('readContent', [state, { revision: 'h1' }]));
    timed('describeSelection', () => callExtra('describeSelection', [state, { selection: { kind: 'aic.sfx/selection-1', sound: 'sd1', range: { from: 0.1, to: 0.2 }, points: [{ layer: 'ly1', curve: 'pitch', index: 3 }] }, redrawn: null }]));
    for (const [name, ms] of Object.entries(took)) assert.ok(ms < 2000, `${seconds}초 화면의 ${name}: ${ms}ms`);
    assert.match(project.text, /^Sound Effects: 64 sounds\./);
    assert.equal(svg.ok, true);
    assert.equal(html.ok, true);
    assert.equal(read.parts.filter((p: { type: string }) => p.type === 'svg').length, 8);
    // 저장하는 파일(코어의 출력 한도 1MB) 안이다
    assert.ok(svg.content.length < 1024 * 1024, `svg ${svg.content.length}`);
    assert.ok(html.content.length < 1024 * 1024, `html ${html.content.length}`);
    if (seconds === 10) {
      // 10초짜리 배음 층 넷은 혼자서도 그릴 수 없다. 그림 대신 글을 적는다
      assert.deepEqual(svg.basis.drawn, []);
      assert.match(one.content, /Too heavy to draw in one call with all 4 playing layers\. View one layer at a time: \{ &quot;sound&quot;: &quot;sd1&quot;, &quot;layer&quot;: &quot;ly1&quot; \}/);
      assert.match(layer.content, /Too heavy to draw in one call \(a long layer with many harmonics\)/);
      assert.match(read.parts[0].text, /- \(sd1\) "Long sound 1": not measured\. Too heavy to draw/);
    } else {
      // 짧은 효과음 64개: 표본 수를 8,000 까지 낮추고, 한도에 드는 앞의 것만 그린다
      assert.equal(svg.basis.rate, MIN_RATE);
      assert.ok(svg.basis.drawn.length > 0 && svg.basis.drawn.length < 64, JSON.stringify(svg.basis.drawn));
      assert.match(svg.content, /Too long to draw in one call together with the other sounds, view it alone: \{ &quot;sound&quot;: &quot;sd64&quot; \}/);
      assert.equal(one.basis.drawn, true);
      assert.equal(layer.basis.drawn, true);
    }
    console.log(`${seconds}초 화면: ${JSON.stringify(took)}`);
  }
  // 층이 많은 효과음 하나: 2초짜리 배음 32개 층 32개는 8,000 으로도 한도를 넘어 그림 대신 글이고, 층 하나씩은 그린다
  const records: Record<string, RecordValue> = { sd1: { id: 'sd1', type: 'sound', owner: 'p1', content: { name: 'Choir', order: 'V', gain: 0.1, echo: null, wav: null } } };
  let order: string | undefined;
  for (let i = 1; i <= SFX_LIMITS.layers; i += 1) {
    order = orderBetween(order, undefined);
    records[`ly${i}`] = {
      id: `ly${i}`,
      type: 'layer',
      owner: 'p1',
      content: { sound: 'sd1', name: '', order, wave: 'harmonics', start: 0, length: 2, pitch: [[0, 110 * i]], volume: [[0, 0.05]], duty: 0.5, harmonics: Array(SFX_LIMITS.harmonics).fill(0.5), vibrato: null, filter: { type: 'lowpass', cutoff: [[0, 3000]], q: 1 }, seed: 1, mute: false },
    };
  }
  const state = { records };
  const t0 = performance.now();
  const whole = callExtra('renderOutput', [state, { format: 'svg', view: { sound: 'sd1' } }]);
  const t1 = performance.now();
  const alone = callExtra('renderOutput', [state, { format: 'svg', view: { sound: 'sd1', layer: 'ly1' } }]);
  const t2 = performance.now();
  assert.equal(whole.basis.drawn, false);
  assert.match(whole.content, /Too heavy to draw in one call with all 32 playing layers/);
  assert.equal(alone.basis.drawn, true);
  assert.ok(alone.basis.rate >= MIN_RATE && alone.basis.rate < SFX_RATE, String(alone.basis.rate));
  assert.ok(t1 - t0 < 2000 && t2 - t1 < 2000);
  console.log(`층 32개 효과음: 전체 ${Math.round(t1 - t0)}ms, 층 하나 ${Math.round(t2 - t1)}ms (${alone.basis.rate}/s)`);
});
