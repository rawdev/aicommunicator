// mp4 를 읽고 쓰는 도구(src/mp4.js, docs/ko/plugins/video.md 13절). 화면이 완성 mp4 를 만들 때 쓰는 것을 node 에서 바로 부른다(node 22 의 Blob).
// - 묶기와 읽기의 왕복: 만든 표본 목록을 묶고 다시 읽어 길이, 표본 수, 자리(바이트가 같은지), 설정 상자, 열쇠 장면, moov 가 앞인지, 1초씩 번갈아 두는지를 본다.
// - ffmpeg 가 만든 mp4 읽기(B 장면, 편집 목록, AAC)와 그 표본을 다시 묶은 파일을 ffprobe 와 ffmpeg 로 확인한다. ffmpeg 나 ffprobe 가 없으면 건너뛴다.
// - 화면 파일의 mp4:begin 과 mp4:end 사이가 이 파일과 같은지(build.mjs 가 넣는다).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mp4AacConfig, mp4AnnexB, mp4ColorInit, mp4IsAnnexB, mp4KeyBefore, mp4Kids, mp4Muxer, mp4Open, mp4Presentation, mp4ReadSamples, mp4SampleAt, mp4SpsColor, type Mp4File } from './mp4.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-video-mp4-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const has = (cmd: string) => spawnSync(cmd, ['-version'], { encoding: 'utf8' }).status === 0;
const FFMPEG = has('ffmpeg');
const FFPROBE = has('ffprobe');
const ffmpeg = (args: string[]) => {
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};
const probe = (file: string) => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-count_packets', '-show_entries', 'stream=codec_type,codec_name,nb_read_frames,nb_read_packets,r_frame_rate,duration,sample_rate,channels,width,height,color_space,color_range:format=duration', '-of', 'json', file], { encoding: 'utf8' }).stdout);
const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
/** 맨 위 상자의 종류 차례. */
const topTypes = (u: Uint8Array) => mp4Kids(u, 0, u.length).map((b) => b.type);

/** 가짜 H.264 표본: 4바이트 길이 + NAL(머리 바이트와 채움). 열쇠 장면은 IDR(5), 아니면 1. */
function fakeNal(i: number, key: boolean, size: number) {
  const out = new Uint8Array(size);
  const n = size - 4;
  out.set([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, key ? 0x65 : 0x41]);
  for (let k = 5; k < size; k += 1) out[k] = (i * 31 + k) & 255;
  return out;
}
// SPS(High, 320x240 정도)와 PPS 의 바이트. avcC 의 내용만 보므로 풀 수 있는 값일 필요는 없다
const SPS = Uint8Array.from([0x67, 0x64, 0x00, 0x1f, 0xac, 0xd9, 0x40, 0x50, 0x05, 0xbb, 0x01, 0x10]);
const PPS = Uint8Array.from([0x68, 0xeb, 0xe3, 0xcb, 0x22, 0xc0]);
const AVCC = Uint8Array.from([1, 0x64, 0x00, 0x1f, 0xff, 0xe1, 0, SPS.length, ...SPS, 1, 0, PPS.length, ...PPS]);

test('묶기와 읽기의 왕복(H.264 + AAC): 길이, 표본 수, 바이트와 자리, 열쇠 장면, 설정 상자, moov 가 mdat 앞, 1초씩 번갈아 둔다', async () => {
  const fps = 30;
  const mux = mp4Muxer({ video: { width: 640, height: 360, fps }, audio: { codec: 'aac', sampleRate: 48000, channels: 2, bitrate: 128000 } });
  mux.setVideoConfig(AVCC, { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'bt709', fullRange: true });
  mux.setAudioConfig(mp4AacConfig(48000, 2));
  const video: Uint8Array[] = [];
  const audio: Uint8Array[] = [];
  // 2.5초: 장면 75개(2초마다 열쇠 장면), 소리 묶음 1024 표본씩(2.5초면 118개 남짓)
  for (let k = 0; k < 75; k += 1) { const b = fakeNal(k, k % 60 === 0, 200 + ((k * 37) % 300)); video.push(b); mux.addVideo(b, k % 60 === 0, k); }
  for (let i = 0; i * 1024 < 2.5 * 48000; i += 1) { const b = Uint8Array.from({ length: 100 + (i % 50) }, (_, j) => (i + j) & 255); audio.push(b); mux.addAudio(b, 1024); }
  assert.equal(mux.videoCount, 75);
  assert.equal(mux.bytes, [...video, ...audio].reduce((a, b) => a + b.length, 0));
  const blob = mux.finish();
  assert.equal(blob.type, 'video/mp4');
  const u = await bytesOf(blob);
  assert.deepEqual(topTypes(u), ['ftyp', 'moov', 'mdat'], 'moov 를 mdat 앞에 둔다');
  const file: Mp4File = await mp4Open(blob);
  assert.equal(file.tracks.length, 2);
  const [v, a] = file.tracks;
  assert.deepEqual([v.kind, v.codec, v.width, v.height, v.count, v.timescale], ['video', 'avc1.64001f', 640, 360, 75, 30000]);
  assert.deepEqual([...v.description!], [...AVCC], 'avcC 를 그대로 둔다');
  assert.deepEqual(v.color, { primaries: 1, transfer: 13, matrix: 1, fullRange: true }, 'colr 상자');
  assert.deepEqual(mp4ColorInit(v.color), { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'bt709', fullRange: true });
  assert.deepEqual([...v.keys], [0, 60], '열쇠 장면(stss)');
  assert.ok(Math.abs(v.duration - 2.5) < 1e-9, `영상 길이 ${v.duration}`);
  assert.ok([...v.pts].every((t, k) => Math.abs(t - k / fps) < 1e-9), '장면 k 는 k/fps 초');
  assert.deepEqual([a.kind, a.codec, a.sampleRate, a.channels, a.count], ['audio', 'mp4a.40.2', 48000, 2, audio.length]);
  assert.deepEqual([...a.description!], [...mp4AacConfig(48000, 2)]);
  assert.ok(Math.abs(a.duration - (audio.length * 1024) / 48000) < 1e-9);
  const vs = await mp4ReadSamples(blob, v, 0, v.count);
  const as = await mp4ReadSamples(blob, a, 0, a.count);
  assert.ok(vs.every((b, k) => Buffer.compare(Buffer.from(b), Buffer.from(video[k])) === 0), '영상 표본의 바이트와 자리');
  assert.ok(as.every((b, k) => Buffer.compare(Buffer.from(b), Buffer.from(audio[k])) === 0), '소리 표본의 바이트와 자리');
  // 1초씩 번갈아 둔다: 영상 조각(30장면) 다음에 소리 조각이 오고, 모든 자리가 mdat 안이다
  const mdat = mp4Kids(u, 0, u.length).find((b) => b.type === 'mdat')!;
  assert.ok(v.offset[0] >= mdat.body && a.offset[a.count - 1] + a.size[a.count - 1] <= mdat.end);
  assert.ok(v.offset[0] < a.offset[0] && a.offset[0] < v.offset[30] && v.offset[30] < a.offset[47], `영상 0, 소리 0, 영상 30, 소리 47 의 자리 ${v.offset[0]} ${a.offset[0]} ${v.offset[30]} ${a.offset[47]}`);
});

test('묶기: Opus 소리는 dOps 로 두고 다시 읽으면 OpusHead 가 된다. 소리가 없는 파일, Annex B 로 낸 영상(avcC 를 만든다), 차례가 틀린 장면은 거절', async () => {
  // OpusHead: 두 채널, 미리 건너뛰기 312, 48000Hz
  const head = Uint8Array.from([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, 2, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0]);
  const mux = mp4Muxer({ video: { width: 320, height: 240, fps: 25 }, audio: { codec: 'opus', sampleRate: 48000, channels: 2 } });
  mux.setVideoConfig(AVCC, null);
  mux.setAudioConfig(head);
  for (let k = 0; k < 10; k += 1) mux.addVideo(fakeNal(k, k === 0, 120), k === 0, k);
  for (let i = 0; i < 20; i += 1) mux.addAudio(Uint8Array.from([i, 1, 2, 3]), 960);
  const f = await mp4Open(mux.finish());
  const a = f.tracks.find((t) => t.kind === 'audio')!;
  assert.deepEqual([a.codec, a.type, a.count, a.timescale], ['opus', 'Opus', 20, 48000]);
  assert.deepEqual([...a.description!], [...head], 'dOps 를 OpusHead 로 되돌린다');
  assert.equal(f.tracks[0].timescale, 25000);
  // 소리가 없는 파일
  const silent = mp4Muxer({ video: { width: 320, height: 240, fps: 29.97 }, audio: null });
  silent.setVideoConfig(AVCC, null);
  for (let k = 0; k < 3; k += 1) silent.addVideo(fakeNal(k, true, 50), true, k);
  const s = await mp4Open(silent.finish());
  assert.deepEqual(s.tracks.map((t) => t.kind), ['video']);
  assert.equal(s.tracks[0].timescale, 29970, '29.97 fps 는 timescale 29970, 장면 하나 1000');
  assert.ok(Math.abs(s.tracks[0].pts[2] - 2 / 29.97) < 1e-9);
  assert.throws(() => silent.addAudio(new Uint8Array(1), 1), /no audio track/);
  // Annex B: 시작 표시로 낸 장면을 길이를 붙인 모양으로 바꾸고, SPS 와 PPS 로 avcC 를 만든다
  const ab = mp4Muxer({ video: { width: 320, height: 240, fps: 30 }, audio: null });
  const idr = Uint8Array.from([0x65, 9, 9, 9]);
  const annexB = Uint8Array.from([0, 0, 0, 1, ...SPS, 0, 0, 0, 1, ...PPS, 0, 0, 1, ...idr]);
  assert.equal(mp4IsAnnexB(annexB), true);
  assert.deepEqual(mp4AnnexB(annexB).map((n) => n[0]), [0x67, 0x68, 0x65]);
  ab.addVideo(annexB, true, 0);
  const abf = await mp4Open(ab.finish());
  assert.deepEqual([...abf.tracks[0].description!], [...AVCC]);
  const [sample] = await mp4ReadSamples(ab.finish(), abf.tracks[0], 0, 1);
  assert.deepEqual([...sample], [0, 0, 0, 4, ...idr], 'SPS 와 PPS 는 avcC 에 두고 표본에서 뺀다');
  // 길이 292 의 NAL 은 길이 칸이 00 00 01 24 라 시작 표시처럼 보이지만 Annex B 가 아니다
  assert.equal(mp4IsAnnexB(fakeNal(1, false, 296)), false);
  // 장면 번호는 늘기만 하고, 첫 장면은 열쇠 장면이다
  const bad = mp4Muxer({ video: { width: 16, height: 16, fps: 30 }, audio: null });
  assert.throws(() => bad.addVideo(fakeNal(0, false, 20), false, 0), /first video frame must be a key frame/);
  bad.addVideo(fakeNal(0, true, 20), true, 0);
  assert.throws(() => bad.addVideo(fakeNal(1, false, 20), false, 0), /came after frame 0/);
  assert.throws(() => mp4Muxer({ video: { width: 16, height: 16, fps: 30 }, audio: null }).finish(), /no video frames/);
});

test('보이는 시각의 표본 찾기: 그 시각과 같거나 앞인 마지막 표본, 첫 표본 앞은 첫 표본이고, 열쇠 장면은 풀기 차례로 앞의 것', () => {
  // 풀기 차례 I0 P3 B1 B2 P6 B4 B5(보이는 시각은 숫자 / 30)
  const pts = Float64Array.from([0, 3, 1, 2, 6, 4, 5].map((k) => k / 30));
  const track = { count: 7, pts, keys: Int32Array.from([0, 4]) } as unknown as Parameters<typeof mp4Presentation>[0];
  const pres = mp4Presentation(track);
  assert.deepEqual([...pres.order], [0, 2, 3, 1, 5, 6, 4]);
  assert.equal(mp4SampleAt(pres, 2.5 / 30), 3, '보이는 시각 2 의 표본(풀기 차례 3)');
  assert.equal(mp4SampleAt(pres, 3 / 30), 1, '경계는 그 표본');
  assert.equal(mp4SampleAt(pres, -1), 0);
  assert.equal(mp4SampleAt(pres, 99), 4);
  assert.deepEqual([0, 1, 3, 4, 6].map((i) => mp4KeyBefore(track, i)), [0, 0, 0, 4, 4]);
});

test('SPS 의 색 설명: 적힌 행렬과 범위를 읽고, 적지 않은 SPS 는 null 이다', () => {
  // 비트를 적어 SPS(Baseline, 320x240)를 만든다: 처음 24비트는 profile 66, 제약 0, level 10 이고 그 뒤는 exp-Golomb 칸이다
  const sps = (bits: string) => { const s = bits.replace(/ /g, ''); const out = [0x67]; for (let i = 0; i < s.length; i += 8) out.push(parseInt(s.slice(i, i + 8).padEnd(8, '0'), 2)); return Uint8Array.from(out); };
  const head = '01000010 00000000 00001010 1 1 1 1 010 0 000010100 0001111 1 1 0';
  assert.equal(mp4SpsColor(sps(`${head} 0 1`)), null, 'VUI 가 없는 SPS');
  assert.equal(mp4SpsColor(sps(`${head} 1 0 0 0 1`)), null, 'VUI 에 video_signal_type 이 없다');
  assert.deepEqual(mp4SpsColor(sps(`${head} 1 0 0 1 101 1 0 1`)), { primaries: 2, transfer: 2, matrix: 2, fullRange: true }, '범위만 적었다');
  assert.deepEqual(mp4SpsColor(sps(`${head} 1 0 0 1 101 0 1 00000001 00000110 00000110 1`)), { primaries: 1, transfer: 6, matrix: 6, fullRange: false });
  assert.deepEqual(mp4ColorInit({ primaries: 1, transfer: 6, matrix: 6, fullRange: false }), { primaries: 'bt709', transfer: 'smpte170m', matrix: 'smpte170m', fullRange: false });
  assert.deepEqual(mp4ColorInit({ primaries: 2, transfer: 2, matrix: 1, fullRange: false }), { matrix: 'bt709', fullRange: false }, '정하지 않은 값(2)은 뺀다');
  assert.equal(mp4ColorInit(null), null);
});

test('ffmpeg 가 만든 mp4 읽기: B 장면과 편집 목록(elst)을 따른 보이는 시각, 열쇠 장면, AAC 의 앞 묶음, 그리고 다시 묶은 파일을 ffprobe 와 ffmpeg 로 확인한다', { skip: !FFMPEG || !FFPROBE ? 'ffmpeg 나 ffprobe 가 없어 건너뛴다' : false }, async () => {
  const withB = path.join(tmp, 'b-frames.mp4');
  const noB = path.join(tmp, 'no-b.mp4');
  const tagged = path.join(tmp, 'tagged.mp4');
  const src = ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2'];
  ffmpeg([...src, '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', withB]);
  ffmpeg([...src, '-c:v', 'libx264', '-bf', '0', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', noB]);
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_range', 'tv', tagged]);
  // B 장면이 있는 파일: 보이는 시각은 0 부터 1/30 간격이고(편집 목록이 앞의 지연을 당긴다), 풀기 차례와 다르다
  const blob = await fs.openAsBlob(withB);
  const f = await mp4Open(blob);
  const v = f.tracks.find((t) => t.kind === 'video')!;
  const a = f.tracks.find((t) => t.kind === 'audio')!;
  const p = probe(withB);
  const pv = p.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
  const pa = p.streams.find((s: { codec_type: string }) => s.codec_type === 'audio');
  assert.equal(v.count, Number(pv.nb_read_frames));
  assert.equal(a.count, Number(pa.nb_read_packets), 'AAC 의 묶음 수(풀린 소리 장면은 앞 묶음을 빼서 하나 적다)');
  assert.match(v.codec!, /^avc1\.64/);
  assert.deepEqual([v.width, v.height, a.sampleRate, a.channels, a.codec], [320, 240, Number(pa.sample_rate), pa.channels, 'mp4a.40.2']);
  const shown = [...mp4Presentation(v).times];
  assert.ok(shown.every((t, k) => Math.abs(t - k / 30) < 1e-6), `보이는 시각: ${shown.slice(0, 5).map((t) => t.toFixed(4))}`);
  assert.ok([...v.pts].some((t, i) => i > 0 && t < v.pts[i - 1]), 'B 장면이 있어 풀기 차례와 보이는 차례가 다르다');
  assert.ok(v.shift < 0, `편집 목록이 당긴다(${v.shift})`);
  assert.deepEqual([...v.keys], [0, 30], '-g 30 의 열쇠 장면');
  assert.ok(a.pts[0] < 0 && a.pts[1] >= -1e-9, `AAC 의 앞 묶음은 0 앞이다(${a.pts[0]})`);
  assert.equal(v.color, null, '색 설명이 없는 원본');
  assert.equal((await mp4Open(await fs.openAsBlob(tagged))).tracks[0].color!.matrix, 1, 'SPS 의 행렬(bt709)');
  // B 장면이 없는 파일의 표본을 그대로 다시 묶는다(WebCodecs 인코더가 낸 것처럼 장면 차례)
  const nb = await fs.openAsBlob(noB);
  const g = await mp4Open(nb);
  const gv = g.tracks.find((t) => t.kind === 'video')!;
  const ga = g.tracks.find((t) => t.kind === 'audio')!;
  const mux = mp4Muxer({ video: { width: gv.width, height: gv.height, fps: 30 }, audio: { codec: 'aac', sampleRate: ga.sampleRate, channels: ga.channels, bitrate: 128000 } });
  mux.setVideoConfig(gv.description, null);
  mux.setAudioConfig(ga.description);
  (await mp4ReadSamples(nb, gv, 0, gv.count)).forEach((b, k) => mux.addVideo(b, gv.key[k] === 1, k));
  (await mp4ReadSamples(nb, ga, 0, ga.count)).forEach((b, i) => mux.addAudio(b, ga.dur[i]));
  const out = path.join(tmp, 'remuxed.mp4');
  fs.writeFileSync(out, await bytesOf(mux.finish()));
  const q = probe(out);
  const qv = q.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
  const qa = q.streams.find((s: { codec_type: string }) => s.codec_type === 'audio');
  assert.deepEqual([qv.codec_name, qv.width, qv.height, qv.r_frame_rate, Number(qv.nb_read_frames)], ['h264', 320, 240, '30/1', gv.count]);
  assert.ok(Math.abs(Number(qv.duration) - 2) < 1e-6, `영상 길이 ${qv.duration}`);
  assert.deepEqual([qa.codec_name, Number(qa.nb_read_packets)], ['aac', ga.count]);
  const dec = spawnSync('ffmpeg', ['-v', 'error', '-i', out, '-f', 'null', '-'], { encoding: 'utf8' });
  assert.equal(dec.status, 0);
  assert.equal(dec.stderr.trim(), '', '다시 묶은 파일을 풀 때 오류가 없다');
  // 같은 표본: 원본과 다시 묶은 파일의 장면마다 지문(ffmpeg framemd5)이 같다
  const md5 = (file: string) => spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v', '-f', 'framemd5', '-'], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop()!.trim());
  assert.deepEqual(md5(out), md5(noB), '풀린 장면이 원본과 같다');
});

test('화면 파일의 mp4:begin 과 mp4:end 사이가 src/mp4.js 와 글자 그대로 같다', () => {
  const cut = (text: string) => {
    const t = text.replace(/\r\n/g, '\n');
    const a = t.indexOf('// mp4:begin');
    const b = t.indexOf('// mp4:end');
    return a < 0 || b < a ? null : t.slice(a, b);
  };
  const html = fs.readFileSync(path.join(here, '../ui/index.html'), 'utf8');
  assert.ok(cut(html), '화면 파일에 표시가 있다');
  assert.equal(cut(html), cut(fs.readFileSync(path.join(here, 'mp4.js'), 'utf8')), 'node packages/plugin-video/build.mjs 로 화면 파일에 다시 넣는다');
  assert.equal(html.split('// mp4:begin').length, 2, '표시는 한 번만 있다');
});
