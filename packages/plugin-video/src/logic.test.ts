// 동영상의 조작, 거절, 한도, 읽기, 선택 설명, 출력(docs/ko/plugins/video.md 4절에서 8절).
// 조작과 읽기는 실제 코어 엔진과 격리 실행기(QuickJS)에 올려 돌린다. 작업의 파일은 코어의 WorkFiles 로 넣는다(화면의 addFile 과 같은 길).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDeterministic, type StateSnapshot } from '@aic/plugin-sdk';
import { AicError, pluginSnapshot } from '../../core/src/index.ts';
import { ConceptScreens, pluginViews } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { stopPngRenderer } from '../../core/src/render/png.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { encodePng } from '../../../tests/fixtures/image-encode.ts';
import { composeAt, vcRenderDigest, vcSceneDigest } from './compose.js';
import { videoPlugin } from './load.ts';
import { buildModel } from './model.ts';
import { AUTO_FRAMES, MAX_CLIPS, MAX_TRACKS } from './values.ts';

after(() => stopPngRenderer());
const snapOf = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(videoPlugin, method as 'describe', args as []) as any;
const content = async (w: World, id: string) => (await snapOf(w)).records[id]?.content as Record<string, any> | undefined;
const aiText = async (w: World, scope?: string | string[]) => (await w.reads.readConcept(w.ai, scope === undefined ? null : Array.isArray(scope) ? { targets: scope } : { target: scope })).text.replace(/ \*/g, '');
type Step = { op: string; as?: string; input?: Record<string, unknown> };
const send = async (w: World, steps: Step[]) => w.apply(w.ai, await w.latest(), steps);

const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-video-logic-'));
after(() => fs.rmSync(fileDir, { recursive: true, force: true }));
let fileCount = 0;
/** 바이트를 그 world 의 작업 파일로 넣는다. mp4 는 바이너리 바이트에 확장자로 video/mp4 가 된다. */
async function addFile(w: World, bytes: Uint8Array, name: string) {
  fileCount += 1;
  const p = path.join(fileDir, `${fileCount}.bin`);
  fs.writeFileSync(p, bytes);
  return (await new WorkFiles(w.engine, w.reads).add(w.ai, p, name)).file.id as string;
}
const MP4 = () => new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0, fileCount, 7, 9]);
const META = { duration: 10, width: 1920, height: 1080, fps: 30, hasAudio: true };

/** 원본 src1(10초 영상)과 첫 영상 줄 tk1. */
async function withVideo() {
  const w = await world('sqlite::memory:', [videoPlugin]);
  const file = await addFile(w, MP4(), 'interview.mp4');
  ok(await send(w, [{ op: 'source.add', input: { file, meta: META } }]));
  return { w, file };
}

test('처음: 완성 설정(1280x720, 30 fps)과 영상 줄 하나로 시작하고, describe 의 조작에 core. 이름이 없으며 예가 모두 보기 조건과 맞는다', async () => {
  const w = await world('sqlite::memory:', [videoPlugin]);
  const s = await snapOf(w);
  const types = Object.values(s.records).filter((r) => r.type !== 'instance').map((r) => `${r.type}:${JSON.stringify(r.content)}`);
  assert.deepEqual(types, ['project:{"name":"","width":1280,"height":720,"fps":30,"background":"#000000"}', 'track:{"kind":"video","name":"Video 1","order":"V","hidden":false,"muted":false,"volume":1}']);
  const d = callExtra('describe', []);
  assert.equal(d.id, 'aic.video');
  assert.equal(d.version, JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')).version);
  assert.ok(d.operations.every((o: { op: string }) => !o.op.startsWith('core.')));
  assert.deepEqual(d.operations.map((o: { op: string }) => o.op), ['project.set', 'source.add', 'source.probe', 'source.rename', 'source.remove', 'track.add', 'track.update', 'track.move', 'track.remove', 'clip.add', 'clip.update', 'clip.move', 'clip.split', 'clip.trim', 'clip.remove', 'text.add', 'captions.add', 'key.set', 'key.update', 'key.remove', 'effect.add', 'effect.update', 'effect.remove', 'transition.set', 'transition.remove', 'mark.add', 'mark.update', 'mark.remove', 'want.add', 'want.remove', 'want.fill', 'frame.add', 'frame.remove', 'render.set', 'render.clear']);
  assert.deepEqual(pluginViews(w.engine, videoPlugin).map((v) => Object.keys(v.input)), [['at'], ['from', 'to'], ['clip'], ['source'], ['frame']]);
  assert.match(d.aiGuide, /read_selection first/);
  assert.match(d.aiGuide, /full_path/);
  // 완성 mp4 를 얻는 두 방법: 사람이 Make MP4 를 누르거나, AI 가 ffmpeg 로 만들어 작업 폴더에 두고 add_file 과 render.set { by: "ai" }
  assert.match(d.aiGuide, /Ask the person to press Make MP4/);
  assert.match(d.aiGuide, /Anything you make yourself for this screen .* inside this screen's folder first \(screen_folder\.full_path of this screen in describe_document; read describe_document again after add_instance\), never in a temp folder/);
  assert.match(d.aiGuide, /write the \.mp4 inside this screen's folder \(screen_folder\.full_path\) so add_file accepts it, add it with add_file, send render\.set \{ "file": "<its id>", "by": "ai" \}.* tell the person the file is ready: they can save it into the work folder with the save icon, and when the add_file answer has full_path, give that path too/);
  assert.match(d.aiGuide, /matches the preview only as far as you reproduced the edit/);
});

test('원본: 파일에서 종류를 알고(영상, 그림의 크기), 글 파일과 같은 파일 두 번은 거절하며, probe 가 길이와 크기를 적는다', async () => {
  const w = await world('sqlite::memory:', [videoPlugin]);
  const vid = await addFile(w, MP4(), 'a.mp4');
  const png = await addFile(w, encodePng(200, 100), 'logo.png');
  const txt = await addFile(w, new TextEncoder().encode('hello'), 'notes.txt');
  const r = ok(await send(w, [{ op: 'source.add', as: '$v', input: { file: vid } }, { op: 'source.add', as: '$p', input: { file: png, name: 'Logo' } }]));
  assert.match(r.summary, /Added source src1 "a\.mp4" \(video, file-1\): its length and size are not known yet/);
  assert.deepEqual((await content(w, 'src2'))!.meta, { duration: null, width: 200, height: 100, fps: null, hasAudio: false });
  assert.match(fail(await send(w, [{ op: 'source.add', input: { file: txt } }]), 'INVALID_INPUT').summary, /is not a video, a picture or a sound/);
  assert.match(fail(await send(w, [{ op: 'source.add', input: { file: vid } }]), 'INVALID_STATE').summary, /already source src1/);
  assert.match(fail(await send(w, [{ op: 'source.add', input: { file: 'nope' } }]), 'INVALID_INPUT').summary, /file is the id of a work file/);
  // 길이를 모르면 out 이나 length 를 달라고 한다
  assert.match(fail(await send(w, [{ op: 'clip.add', input: { source: 'src1' } }]), 'INVALID_STATE').summary, /length of "a\.mp4" is not known yet.*Give out \(a source time\) or length/);
  const p = ok(await send(w, [{ op: 'source.probe', input: { source: 'src1', duration: 12.5, width: 1280, height: 720, fps: 29.97, hasAudio: false } }]));
  assert.match(p.summary, /Read source src1 "a\.mp4": 12\.5s, 1280x720, 29\.97 fps, no sound/);
  assert.match(fail(await send(w, [{ op: 'source.probe', input: { source: 'src1', duration: 0 } }]), 'INVALID_INPUT').summary, /duration \(seconds\) is more than 0/);
  assert.match(fail(await send(w, [{ op: 'source.probe', input: { source: 'src2', duration: 3 } }]), 'INVALID_INPUT').summary, /is a picture/);
  // 쓰이는 원본은 clips: "remove" 없이 지우지 않는다
  ok(await send(w, [{ op: 'clip.add', input: { source: 'src1' } }]));
  assert.match(fail(await send(w, [{ op: 'source.remove', input: { source: 'src1' } }]), 'INVALID_STATE').summary, /used by 1 clip \(cl1\).*clips: "remove"/);
  ok(await send(w, [{ op: 'source.remove', input: { source: 'src1', clips: 'remove' } }]));
  assert.equal(await content(w, 'cl1'), undefined);
});

test('클립: 기본값(줄 끝에 이어 붙이고 out 은 원본 끝), 겹치면 무엇과 겹치는지와 ripple 을 알리며 거절하고, ripple 이면 뒤를 민다', async () => {
  const { w } = await withVideo();
  const r = ok(await send(w, [{ op: 'clip.add', as: '$a', input: { source: 'src1', in: 2, out: 5 } }, { op: 'clip.add', as: '$b', input: { source: 'src1', in: 6, length: 2, speed: 2 } }]));
  assert.match(r.summary, /Added clip cl1 of src1 "interview\.mp4" on track tk1 video "Video 1" at 0s to 3s \(source 2s to 5s\)\. Added clip cl2 .* at 3s to 5s \(source 6s to 10s at speed 2\)/);
  const over = fail(await send(w, [{ op: 'clip.add', input: { source: 'src1', start: 2, in: 0, out: 1 } }]), 'INVALID_STATE').summary;
  assert.match(over, /would overlap cl1 \(src1 "interview\.mp4"\) at 0s to 3s on track tk1 .* Give ripple: true .* start at 5s \(the end of the track\)/);
  // 걸쳐 있는 곳에 ripple 로 넣으면 먼저 나누라고 한다
  assert.match(fail(await send(w, [{ op: 'clip.add', input: { source: 'src1', start: 2, in: 0, out: 1, ripple: true } }]), 'INVALID_STATE').summary, /2s falls inside cl1 .* clip\.split \{ "clip": "cl1", "at": 2 \}/);
  ok(await send(w, [{ op: 'clip.add', input: { source: 'src1', start: 3, in: 0, out: 1, ripple: true } }]));
  assert.equal((await content(w, 'cl2'))!.start, 4, 'cl2 가 1초 밀렸다');
  // 원본 밖과 거꾸로 된 구간
  assert.match(fail(await send(w, [{ op: 'clip.add', input: { source: 'src1', in: 3, out: 11 } }]), 'INVALID_INPUT').summary, /after the end of the source \(10s\)/);
  assert.match(fail(await send(w, [{ op: 'clip.add', input: { source: 'src1', in: 3, out: 2 } }]), 'INVALID_INPUT').summary, /must be later than in/);
  assert.match(fail(await send(w, [{ op: 'clip.add', input: { source: 'src1', in: 3, out: 4, length: 1 } }]), 'INVALID_INPUT').summary, /Give out or length, not both/);
  assert.match(fail(await send(w, [{ op: 'clip.add', input: { source: 'src1', scale: 0 } }]), 'INVALID_INPUT').summary, /scale \(1 is the fitted size\) is from 0\.01 to 20/);
  assert.match(fail(await send(w, [{ op: 'clip.add', input: { source: 'src1', colour: 1 } }]), 'INVALID_INPUT').summary, /Fields clip\.add does not know: colour\. Fields it takes: source, track/);
  // 소리 원본은 영상 줄에 두지 않는다. 글자 줄에도 두지 않는다
  ok(await send(w, [{ op: 'track.add', input: { kind: 'text' } }]));
  assert.match(fail(await send(w, [{ op: 'clip.add', input: { source: 'src1', track: 'tk2' } }]), 'INVALID_INPUT').summary, /is a text track, so it only holds text clips/);
});

test('clip.update, clip.move, clip.remove: 길이를 바꾸면 ripple 로 뒤를 옮기고, close 는 남긴 틈을 닫으며, ripple "all" 은 다른 줄과 표시도 옮긴다', async () => {
  const { w } = await withVideo();
  ok(await send(w, [
    { op: 'clip.add', input: { source: 'src1', in: 0, out: 2 } },
    { op: 'clip.add', input: { source: 'src1', in: 2, out: 4 } },
    { op: 'clip.add', input: { source: 'src1', in: 4, out: 6 } },
    { op: 'text.add', input: { text: 'Late title', start: 5, length: 1 } },
    { op: 'mark.add', input: { name: 'end', from: 5.5 } },
  ]));
  assert.match(fail(await send(w, [{ op: 'clip.update', input: { clip: 'cl1', start: 3 } }]), 'INVALID_INPUT').summary, /does not move a clip. Move it with clip\.move/);
  assert.match(fail(await send(w, [{ op: 'clip.update', input: { clip: 'cl1', out: 3 } }]), 'INVALID_STATE').summary, /would overlap cl2/);
  ok(await send(w, [{ op: 'clip.update', input: { clip: 'cl1', out: 3, ripple: true } }]));
  assert.deepEqual([(await content(w, 'cl2'))!.start, (await content(w, 'cl3'))!.start], [3, 5]);
  // 클립을 지우고 ripple "all": 다른 줄의 글자와 표시도 당긴다
  ok(await send(w, [{ op: 'clip.remove', input: { clip: 'cl2', ripple: 'all' } }]));
  assert.deepEqual([(await content(w, 'cl3'))!.start, (await content(w, 'cl4'))!.start, (await content(w, 'mk1'))!.from], [3, 3, 3.5]);
  // 옮기기: close 는 남긴 틈을 닫고 start 는 닫은 뒤의 시각이다
  ok(await send(w, [{ op: 'clip.move', input: { clip: 'cl1', start: 2, close: true } }]));
  assert.deepEqual([(await content(w, 'cl1'))!.start, (await content(w, 'cl3'))!.start], [2, 0]);
  ok(await send(w, [{ op: 'clip.move', input: { clips: ['cl1', 'cl3'], by: 1 } }]));
  assert.deepEqual([(await content(w, 'cl3'))!.start, (await content(w, 'cl1'))!.start], [1, 3]);
  assert.match(fail(await send(w, [{ op: 'clip.move', input: { clips: ['cl1'], by: -5 } }]), 'INVALID_INPUT').summary, /before 0s/);
});

test('검사: ripple "all" 이 다른 줄의 클립을 그 줄의 걸쳐 있는 클립에 겹치게 당기면, 요청 전체를 겹친 클립을 적어 거절한다', async () => {
  const { w } = await withVideo();
  ok(await send(w, [
    { op: 'clip.add', input: { source: 'src1', in: 0, out: 2 } },
    { op: 'clip.add', input: { source: 'src1', in: 2, out: 4 } },
    { op: 'clip.add', input: { source: 'src1', in: 4, out: 6 } },
    { op: 'track.add', as: '$v2', input: { kind: 'video' } },
    { op: 'clip.add', input: { source: 'src1', track: '$v2', start: 1, in: 0, out: 4 } },
    { op: 'clip.add', input: { source: 'src1', track: '$v2', start: 5, in: 0, out: 2 } },
  ]));
  const r = fail(await send(w, [{ op: 'clip.remove', input: { clip: 'cl2', ripple: 'all' } }]), 'INVALID_STATE');
  assert.match(r.summary, /Clips cl4 \(1s to 5s\) and cl5 \(3s to 5s\) overlap on track tk2/);
  assert.equal((await content(w, 'cl2'))!.start, 2, '아무것도 바뀌지 않았다');
  ok(await send(w, [{ op: 'clip.remove', input: { clip: 'cl2', ripple: true } }]));
  assert.deepEqual([(await content(w, 'cl3'))!.start, (await content(w, 'cl5'))!.start], [2, 5], '그 줄만 당긴다');
});

test('clip.split: 키프레임은 두 쪽 모두 나누기 전과 같은 값이 보이게 나뉘고, 효과는 새 클립에 복사되며, 뒤쪽 장면 전환은 새 클립으로 옮긴다', async () => {
  const { w } = await withVideo();
  ok(await send(w, [
    { op: 'clip.add', as: '$a', input: { source: 'src1', in: 0, out: 4 } },
    { op: 'clip.add', as: '$b', input: { source: 'src1', in: 5, out: 7 } },
    { op: 'key.set', input: { target: '$a', at: 0, scale: 1, ease: 'ease-in' } },
    { op: 'key.set', input: { target: '$a', at: 4, scale: 2 } },
    { op: 'effect.add', as: '$fx', input: { clip: '$a', kind: 'blur', amount: 4 } },
    { op: 'transition.set', input: { before: '$a', length: 1 } },
  ]));
  const before = buildModel(await snapOf(w));
  const scaleAt = (m: ReturnType<typeof buildModel>, t: number) => composeAt(m.cp, t, m.ix).items.find((i) => i.track === 'tk1' && i.transition === null)?.scale;
  const want = [0.5, 1, 1.5, 2.5, 3].map((t) => scaleAt(before, t));
  const r = ok(await send(w, [{ op: 'clip.split', input: { clip: 'cl1', at: 2 } }]));
  assert.match(r.summary, /Split clip cl1 .* at 2s: cl1 runs 0s to 2s, new clip cl3 runs 2s to 4s \(source 2s to 4s\)\. Copied 1 effect to cl3/);
  const after2 = buildModel(await snapOf(w));
  assert.deepEqual([0.5, 1, 1.5, 2.5, 3].map((t) => scaleAt(after2, t)), want, '나눈 뒤에도 크기가 같다');
  assert.equal(after2.transitions[0].c.before, 'cl3');
  assert.equal(after2.effectsByClip.get('cl3')![0].c.kind, 'blur');
  assert.match(fail(await send(w, [{ op: 'clip.split', input: { clip: 'cl1', at: 2 } }]), 'INVALID_INPUT').summary, /at must be inside clip cl1/);
});

test('clip.trim: 앞과 뒤를 자르고 늘이며, 원본에 남은 만큼만 늘이고, ripple 이면 시작을 두고 뒤를 옮긴다', async () => {
  const { w } = await withVideo();
  ok(await send(w, [{ op: 'clip.add', input: { source: 'src1', start: 1, in: 1, out: 5 } }, { op: 'clip.add', input: { source: 'src1', in: 6, out: 8 } }]));
  ok(await send(w, [{ op: 'clip.trim', input: { clip: 'cl1', head: 0.5 } }]));
  assert.deepEqual([(await content(w, 'cl1'))!.start, (await content(w, 'cl1'))!.in], [1.5, 1.5]);
  assert.match(fail(await send(w, [{ op: 'clip.trim', input: { clip: 'cl1', head: -2 } }]), 'INVALID_INPUT').summary, /has only 1\.5s before this clip's start. head can be down to -1\.5/);
  ok(await send(w, [{ op: 'clip.trim', input: { clip: 'cl1', tail: 1, ripple: true } }]));
  assert.deepEqual([(await content(w, 'cl1'))!.out, (await content(w, 'cl2'))!.start], [4, 4]);
});

test('글자와 자막: text.add 는 글자 줄을 만들고, captions.add 는 새 "Captions" 줄에 한 번에 넣으며 겹치는 줄은 거절한다', async () => {
  const { w } = await withVideo();
  const r = ok(await send(w, [{ op: 'text.add', input: { text: 'Chapter 1', start: 0, length: 2, size: 72, weight: 700, box: { color: '#00000099' } } }]));
  assert.match(r.summary, /Added text clip cl1 "Chapter 1" on new text track tk2 at 0s to 2s/);
  assert.deepEqual((await content(w, 'cl1'))!.text, { value: 'Chapter 1', font: 'sans-serif', size: 72, weight: 700, italic: false, color: '#ffffff', stroke: null, shadow: { color: '#000000', blur: 4, x: 0, y: 2 }, box: { color: '#00000099', padding: 8 }, align: 'center', width: null });
  const c = ok(await send(w, [{ op: 'captions.add', input: { lines: [{ from: 3, to: 4.5, text: 'Two' }, { from: 0.5, to: 2.8, text: 'One' }] } }]));
  assert.match(c.summary, /Added 2 captions \(cl2 to cl3\) on new text track tk3, 0\.5s to 4\.5s/);
  const m = buildModel(await snapOf(w));
  assert.deepEqual(m.clipsByTrack.get('tk3')!.map((x) => [x.c.start, x.c.text!.value, x.c.transform.y]), [[0.5, 'One', 634], [3, 'Two', 634]]);
  assert.equal(m.trackById.get('tk3')!.c.name, 'Captions');
  assert.match(fail(await send(w, [{ op: 'captions.add', input: { lines: [{ from: 0, to: 2, text: 'a' }, { from: 1, to: 3, text: 'b' }] } }]), 'INVALID_INPUT').summary, /lines\[0\] \(0s to 2s\) and lines\[1\] \(1s to 3s\) overlap/);
  assert.match(fail(await send(w, [{ op: 'captions.add', input: { track: 'tk3', lines: [{ from: 1, to: 2, text: 'x' }] } }]), 'INVALID_STATE').summary, /would overlap cl2/);
  assert.match(fail(await send(w, [{ op: 'text.add', input: { text: 'x', start: 9, color: 'red' } }]), 'INVALID_INPUT').summary, /color is a color like "#ffffff"/);
  assert.match(fail(await send(w, [{ op: 'text.add', input: { text: '$z', start: 9 }, as: '$z' }]), 'INVALID_INPUT').summary, /same as a temporary name/);
});

test('key.set: 한 순간의 여러 속성을 한 번에 두고 같은 시각이면 바꾸며, at 대신 완성 영상의 time 을 받고, 대상에 없는 속성은 거절한다', async () => {
  const { w } = await withVideo();
  ok(await send(w, [{ op: 'clip.add', as: '$c', input: { source: 'src1', start: 2, in: 0, out: 4 } }, { op: 'text.add', input: { text: 'T', start: 0 } }, { op: 'effect.add', input: { clip: '$c', kind: 'mosaic', region: { x: 10, y: 10, w: 50, h: 50 } } }]));
  const r = ok(await send(w, [{ op: 'key.set', input: { target: 'cl1', time: 3, x: 100, y: 200, scale: 1.5, ease: 'ease-out' } }]));
  assert.match(r.summary, /Keyframe of cl1 .* at 1s into the clip \(3s on the timeline\): x 100 \(ky1\), y 200 \(ky2\), scale 1\.5 \(ky3\), ease-out until the next keyframe/);
  const again = ok(await send(w, [{ op: 'key.set', input: { target: 'cl1', at: 1, scale: 2 } }]));
  assert.match(again.summary, /scale 2 \(changed ky3\)/);
  assert.equal((await content(w, 'ky3'))!.ease, 'ease-out', '바꿀 때 ease 를 주지 않으면 그대로다');
  assert.match(fail(await send(w, [{ op: 'key.set', input: { target: 'cl2', at: 0, crop: { left: 1 } } }]), 'INVALID_INPUT').summary, /a text clip; its keyframe properties are x, y, scale, rotate, opacity\. Not: crop/);
  assert.match(fail(await send(w, [{ op: 'key.set', input: { target: 'cl1', at: 5, x: 1 } }]), 'INVALID_INPUT').summary, /outside clip cl1 .* at is 0 to 4/);
  assert.match(fail(await send(w, [{ op: 'key.set', input: { target: 'cl1', at: 0, ease: 'bounce', x: 1 } }]), 'INVALID_INPUT').summary, /ease is one of linear, ease-in, ease-out, ease-in-out, hold/);
  ok(await send(w, [{ op: 'key.set', input: { target: 'fx1', at: 0, region: { x: 10, y: 10, w: 50, h: 50 } } }, { op: 'key.set', input: { target: 'fx1', at: 2, region: { x: 110, y: 10, w: 50, h: 50 }, amount: 30 } }]));
  const m = buildModel(await snapOf(w));
  const fx = composeAt(m.cp, 3, m.ix).items[0].effects[0];
  assert.deepEqual([fx.kind, fx.region!.x, fx.amount], ['mosaic', 60, 30], '영역도 키프레임으로 움직이고, 세기는 키프레임이 하나라 그 값이다');
  assert.match(fail(await send(w, [{ op: 'key.set', input: { target: 'fx1', at: 0, amount: 1 } }]), 'INVALID_INPUT').summary, /amount of mosaic \(block size in output pixels, 2 to 200\) is from 2 to 200/);
  ok(await send(w, [{ op: 'key.remove', input: { target: 'cl1', prop: 'scale' } }]));
  assert.equal(await content(w, 'ky3'), undefined);
});

test('장면 전환: 맞닿지 않으면 거절하고, 뒤 클립을 스스로 찾으며, 길이가 두 클립에 들어야 하고, 원본이 모자라면 멈추는 시간을 적는다', async () => {
  const { w } = await withVideo();
  ok(await send(w, [{ op: 'clip.add', input: { source: 'src1', in: 0, out: 2 } }, { op: 'clip.add', input: { source: 'src1', in: 3, out: 4 } }, { op: 'clip.add', input: { source: 'src1', start: 5, in: 8, out: 10 } }]));
  const r = ok(await send(w, [{ op: 'transition.set', input: { before: 'cl1', kind: 'fade-black', length: 0.8 } }]));
  assert.match(r.summary, /Added transition tr1: fade-black, 0\.8s centered on the cut at 2s between cl1 and cl2 \(1\.6s to 2\.4s\)\.$/);
  assert.match(fail(await send(w, [{ op: 'transition.set', input: { before: 'cl2' } }]), 'INVALID_STATE').summary, /No clip starts where cl2 .* ends \(3s\)/);
  assert.match(fail(await send(w, [{ op: 'transition.set', input: { before: 'cl2', after: 'cl3' } }]), 'INVALID_STATE').summary, /cl2 ends at 3s but cl3 starts at 5s; they must touch/);
  assert.match(fail(await send(w, [{ op: 'transition.set', input: { before: 'cl1', length: 3 } }]), 'INVALID_INPUT').summary, /too long: half of it \(1\.5s\) must fit in cl2 \(1s/);
  assert.match(fail(await send(w, [{ op: 'transition.set', input: { before: 'cl1', kind: 'spin' } }]), 'INVALID_INPUT').summary, /kind is one of crossfade, fade-black/);
  // 원본의 끝까지 쓴 클립 뒤에 장면 전환: 끝 장면이 멈춘다
  ok(await send(w, [{ op: 'clip.move', input: { clip: 'cl3', start: 3 } }]));
  const enough = ok(await send(w, [{ op: 'transition.set', input: { before: 'cl2', length: 1 } }]));
  assert.doesNotMatch(enough.summary, /Note:/, 'cl3 은 in 앞에 8초, cl2 는 out 뒤에 6초가 남아 멈추지 않는다');
  const tail = ok(await send(w, [{ op: 'clip.add', input: { source: 'src1', start: 5, in: 0, out: 1 } }, { op: 'transition.set', input: { before: 'cl3', length: 1 } }]));
  assert.match(tail.summary, /cl3 has only 0s of source after its out, so its last frame holds for 0\.5s/);
  assert.match(await aiText(w, 'tr3'), /cl3's last frame holds for 0\.5s/);
  // 앞 클립을 줄여 맞닿지 않게 되면 글에 쓰이지 않는다고 적는다
  ok(await send(w, [{ op: 'clip.trim', input: { clip: 'cl1', tail: 0.5 } }]));
  assert.match(await aiText(w, 'tr1'), /transition \(tr1\) fade-black 0\.8s between cl1 and cl2: NOT USED, its clips no longer touch \(cl1 ends at 1\.5s, cl2 starts at 2s\)/);
  ok(await send(w, [{ op: 'transition.remove', input: { transition: 'tr1' } }]));
  assert.equal(await content(w, 'tr1'), undefined);
});

test('표시, 장면 요청, 정지 장면: 같은 원본 장면을 두 번 뜨지 않고, want.fill 이 요청을 지우며, 완성 영상의 장면은 지문이 있어야 한다', async () => {
  const { w } = await withVideo();
  ok(await send(w, [{ op: 'clip.add', input: { source: 'src1', in: 0, out: 4 } }]));
  const pic = await addFile(w, encodePng(32, 18), 'f.png');
  const pic2 = await addFile(w, encodePng(32, 18, { color: [0, 0, 255, 255] }), 'g.png');
  const mk = ok(await send(w, [{ op: 'mark.add', input: { from: 1, to: 2, note: 'too dark' } }]));
  assert.match(mk.summary, /Added mark mk1 "Mark 1" at 1s to 2s/);
  ok(await send(w, [{ op: 'frame.add', input: { file: pic, source: 'src1', at: 1.0167, why: 'auto', width: 32, height: 18 } }]));
  assert.match(fail(await send(w, [{ op: 'frame.add', input: { file: pic2, source: 'src1', at: 1.02, why: 'auto', width: 32, height: 18 } }]), 'INVALID_STATE').summary, /Frame fr1 already shows source src1 at 1\.017s/);
  assert.match(fail(await send(w, [{ op: 'want.add', input: { source: 'src1', at: 1.03 } }]), 'INVALID_STATE').summary, /Frame fr1 already shows source src1.*view \{ "frame": "fr1" \}/);
  ok(await send(w, [{ op: 'want.add', input: { at: 2.5, note: 'title check' } }]));
  assert.match(fail(await send(w, [{ op: 'want.fill', input: { want: 'wt1', file: pic2, width: 32, height: 18 } }]), 'INVALID_INPUT').summary, /A timeline frame needs digest/);
  const m = buildModel(await snapOf(w));
  const digest = vcSceneDigest(composeAt(m.cp, 2.5, m.ix));
  ok(await send(w, [{ op: 'want.fill', input: { want: 'wt1', file: pic2, width: 32, height: 18, digest } }]));
  const s = await snapOf(w);
  assert.equal(s.records.wt1, undefined);
  assert.deepEqual(s.records.fr2.content, { file: pic2, source: null, at: 2.5, digest, why: 'want', region: null, width: 32, height: 18 });
  assert.match(await aiText(w), /\(fr2\) want frame of timeline at 2\.5s \(00:00:02\.15, frame 75\), matches the current edit/);
  ok(await send(w, [{ op: 'clip.update', input: { clip: 'cl1', scale: 2 } }]));
  assert.match(await aiText(w), /\(fr2\) want frame of timeline .* OUTDATED/);
  assert.match(fail(await send(w, [{ op: 'frame.add', input: { file: 'file-1', source: 'src1', at: 3, why: 'auto', width: 1, height: 1 } }]), 'INVALID_INPUT').summary, /A frame is a picture/);
  assert.equal(AUTO_FRAMES, 340);
});

test('완성 mp4(render.set, render.clear): 화면은 지문과 값을 모두 보내고, AI 는 지금 편집으로 적히며, mp4 가 아닌 파일과 원본의 파일은 거절하고, 편집을 바꾸면 낡았다고 적는다(표시, 이름, 장면 요청은 아니다)', async () => {
  const { w, file: srcFile } = await withVideo();
  ok(await send(w, [{ op: 'clip.add', input: { source: 'src1', in: 0, out: 4 } }, { op: 'text.add', input: { text: 'Hi', start: 0 } }]));
  const mp4 = await addFile(w, MP4(), 'cut.mp4');
  const png = await addFile(w, encodePng(8, 8), 'still.png');
  const all = { width: 1280, height: 720, fps: 30, duration: 4, audio: 'aac' };
  assert.match(fail(await send(w, [{ op: 'render.set', input: { file: mp4 } }]), 'INVALID_INPUT').summary, /by is "ai" \(you made the mp4 yourself, for example with ffmpeg\) or "screen"/);
  assert.match(fail(await send(w, [{ op: 'render.set', input: { file: mp4, by: 'screen', ...all } }]), 'INVALID_INPUT').summary, /digest is the render digest of the edit the screen drew/);
  assert.match(fail(await send(w, [{ op: 'render.set', input: { file: mp4, by: 'screen', digest: 'abcdef01', height: 720, fps: 30, duration: 4, audio: 'aac' } }]), 'INVALID_INPUT').summary, /width is required when by is "screen"/);
  assert.match(fail(await send(w, [{ op: 'render.set', input: { file: mp4, by: 'screen', digest: 'abcdef01', ...all, audio: 'mp3' } }]), 'INVALID_INPUT').summary, /audio is aac, opus, none \(none: no sound track\)\. Got: "mp3"/);
  assert.match(fail(await send(w, [{ op: 'render.set', input: { file: png, by: 'ai' } }]), 'INVALID_INPUT').summary, /is image\/png, not an mp4 video/);
  assert.match(fail(await send(w, [{ op: 'render.set', input: { file: srcFile, by: 'ai' } }]), 'INVALID_INPUT').summary, /is the file of source src1 "interview\.mp4", not a finished video/);
  assert.match(fail(await send(w, [{ op: 'render.set', input: { file: 'file-99', by: 'ai' } }]), 'TARGET_NOT_FOUND').summary, /not a file of this work\. Add the mp4 first \(write it inside this screen's folder, screen_folder\.full_path in describe_document, and add_file it\)/);
  assert.match(fail(await send(w, [{ op: 'render.set', input: { file: mp4, by: 'ai', digest: 'abcdef01' } }]), 'INVALID_INPUT').summary, /Leave digest out when by is "ai"/);
  assert.match(fail(await send(w, [{ op: 'render.set', input: { file: mp4, by: 'ai', codec: 'h264' } }]), 'INVALID_INPUT').summary, /Fields render\.set does not know: codec/);
  // AI 가 만든 것은 지금 편집의 지문으로 적고, 모르는 값은 완성 설정과 완성 영상의 길이로 둔다
  const r = ok(await send(w, [{ op: 'render.set', input: { file: mp4, by: 'ai', audio: 'aac' } }]));
  assert.match(r.summary, /^Recorded the finished mp4 file-\d+, made by you: 1280x720 at 30 fps, 4s, AAC sound\. It matches the current edit\. Tell the person the file is ready: they can save it into the work folder with the save icon, and give the full_path from add_file when it had one\.$/);
  const m = buildModel(await snapOf(w));
  assert.equal(m.render!.c.digest, vcRenderDigest(m.cp));
  assert.match(await aiText(w), /Finished mp4 \(rd1\): file file-\d+ \(cut\.mp4, \d+ bytes\), 1280x720 at 30 fps, 4s, AAC sound, made by you \(the AI\) with your own tools from the edit text: it matches the preview only as far as you reproduced the edit\. UP TO DATE: the edit has not changed since you recorded it\./);
  // 표시, 원본과 줄의 이름, 장면 요청은 완성 영상을 바꾸지 않는다
  ok(await send(w, [{ op: 'mark.add', input: { from: 1 } }, { op: 'source.rename', input: { source: 'src1', name: 'Renamed' } }, { op: 'track.update', input: { track: 'tk1', name: 'Main' } }, { op: 'want.add', input: { at: 1 } }]));
  assert.match(await aiText(w), /\(rd1\).* UP TO DATE/);
  // 그림을 바꾸는 편집은 낡게 한다
  ok(await send(w, [{ op: 'clip.update', input: { clip: 'cl1', opacity: 0.5 } }]));
  assert.match(await aiText(w), /\(rd1\).* OUT OF DATE: the edit changed after it was made\. Make it again, or ask the person to press Make MP4\./);
  // 화면이 지금 편집으로 다시 만들면 같은 record 를 바꾸고 앞 파일은 작업 폴더에 남는다
  const mp4b = await addFile(w, MP4(), 'cut2.mp4');
  const now = vcRenderDigest(buildModel(await snapOf(w)).cp);
  const s2 = ok(await send(w, [{ op: 'render.set', input: { file: mp4b, by: 'screen', digest: now, ...all, audio: 'none' } }]));
  assert.match(s2.summary, /made by the person's screen: 1280x720 at 30 fps, 4s, no sound\. It matches the current edit\. The previous file file-\d+ stays with the work\.$/);
  assert.deepEqual(Object.values((await snapOf(w)).records).filter((x) => x.type === 'render').map((x) => x.id), ['rd1']);
  assert.match(await aiText(w), /made by the person's screen with Make MP4: H\.264 video .* UP TO DATE: it matches the current edit\./);
  assert.match(await aiText(w, 'rd1'), /Finished mp4 \(rd1\)/, 'rd1 만 좁혀 읽는다');
  // 화면이 받는 json 의 지금 지문은 화면이 구하는 것과 같다
  const body = (await w.reads.readConcept(w.ai, null, null, { forScreen: true })).body as { render: { by: string; digest: string }; renderDigest: string; cp: Parameters<typeof vcRenderDigest>[0] };
  assert.deepEqual([body.render.by, body.renderDigest, vcRenderDigest(body.cp)], ['screen', now, now]);
  ok(await send(w, [{ op: 'render.clear', input: {} }]));
  assert.match(await aiText(w), /Finished mp4: none yet\. Ask the person to press Make MP4/);
  assert.match(fail(await send(w, [{ op: 'render.clear', input: {} }]), 'INVALID_STATE').summary, /nothing to clear/);
});

test('완성 mp4 의 지문: 객체의 열쇠 차례가 달라도 같고, 그림과 소리를 바꾸는 칸은 하나만 바뀌어도 다르다', () => {
  const clip = { id: 'cl1', track: 'tk1', source: 'src1', start: 0, in: 0, out: 2, speed: 1, reverse: false, freeze: null, transform: { x: null, y: null, scale: 1, rotate: 0, opacity: 1, crop: { left: 0, top: 0, right: 0, bottom: 0 }, fit: 'contain' as const }, volume: 1, muted: false, fadeIn: 0, fadeOut: 0, text: null };
  const cp = { width: 640, height: 360, fps: 30, background: '#000000', sources: { src1: { id: 'src1', file: 'file-1', name: 'a', kind: 'video' as const, meta: { duration: 4, width: 320, height: 240, fps: 30, hasAudio: true } } }, tracks: [{ id: 'tk1', kind: 'video' as const, name: 'V', hidden: false, muted: false, volume: 1 }], clips: [clip], keys: { cl1: { scale: [{ id: 'ky1', t: 0, value: 1, ease: 'linear' as const }] } }, effects: {}, transitions: [] };
  const base = vcRenderDigest(cp);
  const reordered = { ...cp, clips: [Object.fromEntries(Object.entries(clip).reverse()) as typeof clip], sources: { src1: { meta: { hasAudio: true, fps: 30, height: 240, width: 320, duration: 4 }, kind: 'video' as const, name: 'b', file: 'file-1', id: 'src1' } } };
  assert.equal(vcRenderDigest(reordered), base, '열쇠 차례와 원본의 이름은 지문을 바꾸지 않는다');
  const variants = [
    { ...cp, fps: 25 }, { ...cp, background: '#111111' },
    { ...cp, clips: [{ ...clip, speed: 2 }] }, { ...cp, clips: [{ ...clip, reverse: true }] }, { ...cp, clips: [{ ...clip, transform: { ...clip.transform, crop: { ...clip.transform.crop, left: 1 } } }] },
    { ...cp, keys: { cl1: { scale: [{ id: 'ky1', t: 0, value: 1.1, ease: 'linear' as const }] } } }, { ...cp, tracks: [{ ...cp.tracks[0], muted: true }] },
    { ...cp, sources: { src1: { ...cp.sources.src1, meta: { ...cp.sources.src1.meta, fps: 25 } } } },
    { ...cp, effects: { cl1: [{ id: 'fx1', kind: 'blur' as const, amount: 4, region: null }] } },
  ];
  for (const v of variants) assert.notEqual(vcRenderDigest(v), base, JSON.stringify(v).slice(0, 120));
});

test('한도: 줄은 32개, 클립은 2000개까지이고 넘으면 검사가 알려 거절한다', async () => {
  const { w } = await withVideo();
  const many = Array.from({ length: MAX_TRACKS }, () => ({ op: 'track.add', input: { kind: 'audio' } }));
  assert.match(fail(await send(w, many), 'INVALID_STATE').summary, /at most 32 tracks \(there would be 33\)/);
  assert.equal(MAX_CLIPS, 2000);
});

test('AI 가 읽는 글: 시각은 초와 시간 표기와 장면 번호, 클립마다 원본의 시각과 정지 장면이 있는지, 범위로 좁혀 읽기', async () => {
  const { w } = await withVideo();
  ok(await send(w, [
    { op: 'project.set', input: { name: 'Interview cut' } },
    { op: 'clip.add', as: '$c', input: { source: 'src1', in: 2, out: 4.5 } },
    { op: 'text.add', input: { text: 'Hello', start: 0.5 } },
    { op: 'effect.add', input: { clip: '$c', kind: 'brightness', amount: 0.2 } },
  ]));
  const text = await aiText(w);
  assert.match(text, /^Video edit: output 1280x720 at 30 fps, background #000000, named "Interview cut"\. Length 3\.5s \(00:00:03\.15, frame 105\)/m);
  assert.match(text, /- \(src1\) "interview\.mp4" video, file file-1 \(interview\.mp4, video\/mp4\): 10s long \(00:00:10\.00\); 1920x1080; 30 fps; with sound; no frames captured yet; used by cl1/);
  assert.match(text, /- \(tk2\) text track "Text 1": 1 clip, 0\.5s to 3\.5s\n  - \(cl2\) 0\.5s to 3\.5s \(00:00:00\.15 to 00:00:03\.15, 3s\): text "Hello"/);
  assert.match(text, /- \(cl1\) 0s to 2\.5s \(00:00:00\.00 to 00:00:02\.15, 2\.5s\): src1 "interview\.mp4" source 2s \(00:00:02\.00, source frame 60\) to 4\.5s .*; frames: in none, middle none, out none\n      effect \(fx1\) brightness amount 0\.2, whole clip/);
  assert.ok(text.indexOf('(tk2)') < text.indexOf('(tk1)'), '위 줄부터 적는다');
  const one = await aiText(w, 'cl1');
  const body = one.slice(one.indexOf('Video edit:'), one.indexOf('\n\nMemo box'));
  assert.match(body, /On tk1 video "Video 1":\n- \(cl1\)/);
  assert.doesNotMatch(body, /Hello/, '좁혀 읽으면 다른 클립은 없다');
  await assert.rejects(() => w.reads.readConcept(w.ai, { target: 'zz9' }), /Cannot find scope "zz9"/);
});

test('선택 설명(aic.video/selection-1): 시각과 원본 시각, 구간의 처음과 가운데와 끝, 움직임으로 그린 영역의 원본 픽셀, 소리 구간, 고른 기록, 지워진 것', async () => {
  const { w } = await withVideo();
  ok(await send(w, [{ op: 'clip.add', input: { source: 'src1', in: 2, out: 6 } }, { op: 'mark.add', input: { name: 'hello', from: 1 } }]));
  const s = await snapOf(w);
  const d = callExtra('describeSelection', [s, { selection: {
    kind: 'aic.video/selection-1', rev: 'h2', at: 1, playing: false, range: { from: 1, to: 2 },
    regions: [{ at: 1, shape: 'rect', x: 0, y: 0, w: 640, h: 360 }, { at: 1.5, shape: 'rect', x: 640, y: 360, w: 640, h: 360 }],
    audio: { from: 0.5, to: 1 }, records: ['cl1', 'mk1', 'cl9'], frames: ['fr9'], labels: { cl9: 'gone clip' },
  }, redrawn: null, current: 'h3' }]);
  const text: string = d.text;
  assert.match(text, /^Selected at h2\. The edit has changed since then \(now h3\)/);
  assert.match(text, /Paused\. The moment the person was looking at: 1s \(00:00:01\.00, frame 30\)/);
  assert.match(text, /clip cl1 on tk1: src1 "interview\.mp4" source time 3\.017s \(00:00:03\.00, source frame 90\)/);
  assert.match(text, /Selected time range: 1s to 2s \(00:00:01\.00 to 00:00:02\.00\), 1s long, frames 30 to 59\./);
  assert.match(text, /At its middle 1\.5s/);
  assert.match(text, /MOTION: the person drew the region at 2 different moments/);
  // 1920x1080 원본이 1280x720 에 꽉 차므로 완성 화면의 (320, 180) 은 원본의 (480, 270)
  assert.match(text, /Under its center: clip cl1 \(src1 "interview\.mp4" at source 3\.017s\), source pixel x 480, y 270; the shape covers source pixels x 0 to 960, y 0 to 540 \(source 1920x1080\)/);
  assert.match(text, /The center moves 640 px across and 360 px down over 0\.5s/);
  assert.match(text, /Selected sound range: 0\.5s to 1s .*\n- cl1 \(src1 "interview\.mp4"\): source 2\.5s to 3s, volume 1 to 1/);
  assert.match(text, /- \(cl9\) "gone clip": since removed/);
  assert.match(text, /- mark \(mk1\) "hello" 1s/);
  assert.deepEqual([d.targets, d.gone], [['cl1', 'mk1'], ['cl9', 'fr9']]);
  assert.match(callExtra('describeSelection', [s, { selection: { kind: 'aic.video/selection-1', regions: [{ at: 1, shape: 'blob' }] }, redrawn: null }]).summary, /shape is rect, ellipse, point or path/);
  assert.equal(callExtra('describeSelection', [s, { selection: { kind: 'other' }, redrawn: null }]).error, 'INVALID_INPUT');
});

test('read_content 과 read_image: 보기 조건마다 글과 그림, 합성 그림은 정지 장면을 asset 으로 쓰고 떨어진 정도를 적으며, 틀린 보기는 받는 값을 알려 거절한다', async () => {
  const { w } = await withVideo();
  const png = await addFile(w, encodePng(64, 36, { color: [0, 200, 0, 255] }), 'f1.png');
  const logo = await addFile(w, encodePng(40, 20), 'logo.png');
  ok(await send(w, [
    { op: 'clip.add', input: { source: 'src1', in: 2, out: 6 } },
    { op: 'source.add', as: '$logo', input: { file: logo } },
    { op: 'clip.add', input: { source: '$logo', track: 'tk1', length: 2 } },
    { op: 'frame.add', input: { file: png, source: 'src1', at: 2.5167, why: 'auto', width: 64, height: 36 } },
    { op: 'text.add', input: { text: 'Hi <b>&', start: 0 } },
  ]));
  const s = await snapOf(w);
  const at = callExtra('readContent', [s, { revision: 'h2', view: { at: 0.6 } }]);
  assert.deepEqual(at.parts.map((p: { type: string }) => p.type), ['text', 'svg', 'file']);
  assert.match(at.parts[0].text, /At 0\.6s \(00:00:00\.18, frame 18\) \(moment digest [0-9a-f]{8}\), from the top:\n- text clip cl3 on tk2: "Hi <b>&"/);
  assert.match(at.parts[0].text, /cl1: used fr1 at source 2\.517s, 0\.1s from the wanted 2\.617s/);
  assert.match(at.parts[1].svg, /<image href="asset:file-2"/);
  assert.match(at.parts[1].svg, /Hi &lt;b&gt;&amp;/, '글자는 이스케이프한다');
  assert.deepEqual(at.assets, [{ key: 'file-2', file: 'file-2' }]);
  assert.equal(at.parts[2].file, 'file-2');
  const clip = callExtra('readContent', [s, { revision: 'h2', view: { clip: 'cl1' } }]);
  assert.match(clip.parts[0].text, /captured frames of the part of the source it uses, in source time order: fr1 source 2\.517s .* \(timeline 0\.517s\)/);
  const pic = callExtra('readContent', [s, { revision: 'h2', view: { source: 'src2' } }]);
  assert.deepEqual(pic.parts.map((p: { type: string; file?: string }) => p.file ?? p.type), ['text', logo]);
  const whole = callExtra('readContent', [s, { revision: 'h2' }]);
  assert.deepEqual(whole.parts.map((p: { type: string }) => p.type), ['text', 'svg']);
  assert.match(whole.parts[1].svg, /Storyboard 0s to 6s/, '영상 4초 뒤에 그림 2초');
  assert.match(whole.parts[1].svg, /<image href="asset:file-2"[^>]*\/><\/g><text[^>]*>cl1 interview\.mp4/, '클립 띠에 정지 장면');
  assert.match(whole.parts[1].svg, /<image href="asset:file-3"/, '그림 클립 띠에는 그 그림');
  for (const [view, code, re] of [
    [{ at: 99 }, 'INVALID_INPUT', /at is 0 to 6/],
    [{ at: 1, from: 0 }, 'INVALID_INPUT', /Give one kind of view/],
    [{ clip: 'cl99' }, 'TARGET_NOT_FOUND', /There is no clip cl99 in your current state\. Clips: cl1, cl2, cl3/],
    [{ frame: 'fr7' }, 'TARGET_NOT_FOUND', /merge their changes first/],
    [{ from: 3, to: 1 }, 'INVALID_INPUT', /from earlier than to/],
  ] as const) {
    const r = callExtra('readContent', [s, { revision: 'h2', view }]);
    assert.equal(r.error, code, JSON.stringify(view));
    assert.match(r.summary, re);
  }
  // renderOutput: svg 만, 보기마다 이름, 결정적
  assert.equal(callExtra('renderOutput', [s, { format: 'html' }]).error, 'UNSUPPORTED_CAPABILITY');
  const m = callExtra('renderOutput', [s, { format: 'svg', revision: 'h2', view: { at: 0.6 } }]);
  assert.equal(m.fileName, 'moment-0.6s.svg');
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [s, { format: 'svg', revision: 'h2' }]), JSON.stringify));
  assert.doesNotMatch(callExtra('renderOutput', [s, { format: 'svg', revision: 'h2' }]).content, /<script|on\w+=|javascript:/);
  // 실제 코어의 read_content 와 read_image: 파일 파트에 줄인 그림이 붙고 SVG 가 PNG 로 그려진다
  const screens = new ConceptScreens(w.engine, w.reads);
  const items = await screens.readContent(w.ai, { view: { at: 0.6 } });
  assert.ok(items.filter((x: { type: string }) => x.type === 'image').length >= 2, JSON.stringify(items.map((x: { type: string }) => x.type)));
  const img = await screens.readImage(w.ai, { size: 400, view: { at: 1 } });
  assert.ok(img.png.width > 0);
  await assert.rejects(() => screens.readImage(w.ai, { view: { at: 1, frame: 'fr1' } }), (e: unknown) => e instanceof AicError);
});

test('무거운 작업: 클립 2000개와 키프레임 6000개에서 project, readContent, describeSelection 이 격리 실행기의 2초 안에 끝난다', () => {
  const records: StateSnapshot['records'] = {
    pj1: { id: 'pj1', type: 'project', owner: 'p1', content: { name: '', width: 1920, height: 1080, fps: 30, background: '#000000' } },
    src1: { id: 'src1', type: 'source', owner: 'p1', content: { file: 'file-1', name: 'long.mp4', kind: 'video', meta: { duration: 7200, width: 1920, height: 1080, fps: 30, hasAudio: true }, order: 'V' } },
  };
  for (let t = 0; t < 4; t += 1) records[`tk${t + 1}`] = { id: `tk${t + 1}`, type: 'track', owner: 'p1', content: { kind: t === 3 ? 'text' : 'video', name: `T${t}`, order: `${'ABCD'[t]}`, hidden: false, muted: false, volume: 1 } };
  let k = 0;
  for (let i = 0; i < MAX_CLIPS; i += 1) {
    const track = `tk${(i % 4) + 1}`;
    const text = track === 'tk4';
    records[`cl${i + 1}`] = { id: `cl${i + 1}`, type: 'clip', owner: 'p1', content: { track, source: text ? null : 'src1', start: Math.floor(i / 4) * 2, in: text ? 0 : i, out: text ? 2 : i + 2, speed: 1, reverse: false, freeze: null, transform: { x: null, y: null, scale: 1, rotate: 0, opacity: 1, crop: { left: 0, top: 0, right: 0, bottom: 0 }, fit: 'contain' }, volume: 1, muted: false, fadeIn: 0, fadeOut: 0, text: text ? { value: `Caption ${i}`, font: 'sans-serif', size: 40, weight: 600, italic: false, color: '#ffffff', stroke: null, shadow: null, box: null, align: 'center', width: null } : null } };
    for (const prop of ['x', 'scale', 'opacity']) { k += 1; records[`ky${k}`] = { id: `ky${k}`, type: 'key', owner: 'p1', content: { target: `cl${i + 1}`, prop, t: 1, value: prop === 'x' ? 500 : 1, ease: 'linear' } }; }
  }
  // 완성 mp4 가 있으면 글과 화면의 json 이 편집 전체의 지문을 구한다(그 값도 한도 안에 든다)
  records.rd1 = { id: 'rd1', type: 'render', owner: 'p1', content: { file: 'file-2', digest: '00000000', by: 'screen', width: 1920, height: 1080, fps: 30, duration: 1000, audio: 'aac' } };
  const s: StateSnapshot = { records };
  const time = (f: () => unknown) => { const a = performance.now(); const r = f(); return { r, ms: performance.now() - a }; };
  const p = time(() => runner.call(videoPlugin, 'project', [s, null, []]) as { text: string });
  const rc = time(() => callExtra('readContent', [s, { revision: 'h1', view: { from: 100, to: 200 } }]));
  const ds = time(() => callExtra('describeSelection', [s, { selection: { kind: 'aic.video/selection-1', at: 500, range: { from: 400, to: 600 }, regions: [{ at: 500, shape: 'rect', x: 1, y: 1, w: 9, h: 9 }], audio: { from: 400, to: 600 } }, redrawn: null }]));
  console.log(`  project ${Math.round(p.ms)}ms (${(p.r as { text: string }).text.length} chars), readContent ${Math.round(rc.ms)}ms, describeSelection ${Math.round(ds.ms)}ms`);
  assert.ok((p.r as { text: string }).text.length > 100000);
  assert.match((p.r as { text: string }).text, /Finished mp4 \(rd1\): .* OUT OF DATE/);
  assert.ok(!('error' in (rc.r as object)), JSON.stringify(rc.r).slice(0, 300));
  assert.ok(!('error' in (ds.r as object)), JSON.stringify(ds.r).slice(0, 300));
});
