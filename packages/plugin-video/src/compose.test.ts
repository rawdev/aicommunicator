// 장면을 합성하는 계산(src/compose.js, video.md 3절)을 node 에서 바로 부른다. 키프레임 값, 시간 표기와 장면 번호, 빠르기와 거꾸로와 멈춤,
// 장면 전환(이음매를 가운데로, 원본이 모자라면 끝 장면에 멈춤), 서서히 나타남, 소리, 가리킨 곳의 원본 픽셀, 지문, 캔버스에 그리는 부름을 본다.
// 화면 파일에 같은 글이 들었는지도 본다(build.mjs 가 넣는다).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  audioAt, composeAt, drawFrame, vcClipLength, vcEase, vcFrameOf, vcFrameTime, vcItemAt, vcMix, vcPrepare, vcSceneDigest, vcSnap, vcSourceTime, vcTimecode, vcTimelineLength, vcToSource, vcValueAt, vcWrap,
  type ComposeProject, type CpClip,
} from './compose.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const TF = { x: null, y: null, scale: 1, rotate: 0, opacity: 1, crop: { left: 0, top: 0, right: 0, bottom: 0 }, fit: 'contain' as const };
function clip(id: string, extra: Partial<CpClip> = {}): CpClip {
  return { id, track: 'tk1', source: 's1', start: 0, in: 0, out: 2, speed: 1, reverse: false, freeze: null, transform: { ...TF }, volume: 1, muted: false, fadeIn: 0, fadeOut: 0, text: null, ...extra };
}
function cp(extra: Partial<ComposeProject> = {}): ComposeProject {
  return {
    width: 1280, height: 720, fps: 30, background: '#000000',
    sources: {
      s1: { id: 's1', file: 'file-1', name: 'a.mp4', kind: 'video', meta: { duration: 10, width: 640, height: 480, fps: 30, hasAudio: true } },
      s2: { id: 's2', file: 'file-2', name: 'b.mp4', kind: 'video', meta: { duration: 3, width: 1920, height: 1080, fps: 25, hasAudio: false } },
      p1: { id: 'p1', file: 'file-3', name: 'logo.png', kind: 'image', meta: { duration: null, width: 200, height: 100, fps: null, hasAudio: false } },
    },
    tracks: [{ id: 'tk1', kind: 'video', name: 'V1', hidden: false, muted: false, volume: 1 }, { id: 'tk2', kind: 'video', name: 'V2', hidden: false, muted: false, volume: 1 }, { id: 'tk3', kind: 'text', name: 'T', hidden: false, muted: false, volume: 1 }],
    clips: [],
    keys: {},
    effects: {},
    transitions: [],
    ...extra,
  };
}

test('compose.js 의 compose:begin 과 compose:end 사이가 화면 파일의 같은 표시 사이와 글자 그대로 같다', () => {
  const cut = (s: string) => {
    const t = s.replace(/\r\n/g, '\n');
    const a = t.indexOf('// compose:begin');
    const b = t.indexOf('// compose:end');
    assert.ok(a >= 0 && b > a, '표시 둘이 있다');
    return t.slice(a, b);
  };
  const html = fs.readFileSync(path.join(here, '../ui/index.html'), 'utf8');
  assert.equal(cut(html), cut(fs.readFileSync(path.join(here, 'compose.js'), 'utf8')), 'node packages/plugin-video/build.mjs 로 화면 파일에 다시 넣는다');
  assert.equal(html.split('// compose:begin').length, 2, '표시는 한 번만 있다');
  // 계산은 시각, 난수, 전역을 쓰지 않는다
  assert.doesNotMatch(cut(html), /Date\.|Math\.random|globalThis|window\.|document\./);
});

test('키프레임 값: 첫 키프레임 앞과 마지막 뒤는 그 값, 사이는 앞 키프레임의 ease, hold 는 끝까지 그대로, 잘라 내기와 영역은 칸마다 잇는다', () => {
  const keys = [{ t: 1, value: 10, ease: 'linear' }, { t: 3, value: 30, ease: 'hold' }, { t: 4, value: 0, ease: 'ease-in-out' }, { t: 6, value: 100, ease: 'linear' }];
  assert.equal(vcValueAt('x', keys, 0), 10);
  assert.equal(vcValueAt('x', keys, 2), 20);
  assert.equal(vcValueAt('x', keys, 3.9), 30, 'hold');
  assert.equal(vcValueAt('x', keys, 4), 0);
  assert.ok(Math.abs(vcValueAt('x', keys, 5) - 50) < 1e-6, 'ease-in-out 은 가운데에서 반이다');
  assert.ok(vcValueAt('x', keys, 4.5) < 25, 'ease-in-out 은 천천히 시작한다');
  assert.equal(vcValueAt('x', keys, 9), 100);
  assert.equal(vcValueAt('x', undefined, 1), undefined);
  assert.ok(vcEase('ease-in', 0.5) < 0.5 && vcEase('ease-out', 0.5) > 0.5 && vcEase('linear', 0.25) === 0.25 && vcEase('hold', 0.99) === 0);
  assert.deepEqual(vcMix('crop', { left: 0, top: 0, right: 10, bottom: 20 }, { left: 10, top: 20, right: 30, bottom: 0 }, 0.5), { left: 5, top: 10, right: 20, bottom: 10 });
  assert.deepEqual(vcMix('region', { shape: 'ellipse', x: 0, y: 0, w: 10, h: 10 }, { shape: 'rect', x: 10, y: 20, w: 30, h: 50 }, 0.5), { shape: 'ellipse', x: 5, y: 10, w: 20, h: 30 });
  assert.equal(vcMix('region', null, { shape: 'rect', x: 1, y: 1, w: 1, h: 1 }, 0.5), null, '영역이 없는 쪽과는 잇지 않는다');
});

test('시간 표기와 장면 번호: 1ms 로 반올림한 장면의 시작도 그 장면이고, 마지막 두 자리는 그 초 안의 장면 번호다', () => {
  assert.equal(vcTimecode(62.5, 30), '00:01:02.15');
  assert.equal(vcTimecode(3661.0, 25), '01:01:01.00');
  assert.equal(vcTimecode(0.999, 30), '00:00:00.29');
  // 30 fps 의 장면 31 은 1.0333..초이고 1ms 로 적으면 1.033 이다. 그 시각을 장면 30 으로 보면 장면 넘기기가 멈춘다(실제로 있던 잘못)
  assert.equal(vcFrameTime(31, 30), 1.033);
  assert.equal(vcFrameOf(1.033, 30), 31);
  assert.equal(vcFrameOf(1.0329, 30), 30);
  for (const fps of [24, 25, 29.97, 30, 59.94, 60]) for (let k = 0; k < 400; k += 7) assert.equal(vcFrameOf(vcFrameTime(k, fps), fps), k, `${fps} fps 장면 ${k}`);
  assert.equal(vcSnap(1.05, 30), 1.033);
  // 29.97: 초마다 0 부터 센다
  assert.equal(vcTimecode(vcFrameTime(30, 29.97), 29.97), '00:00:01.00');
  assert.equal(vcTimecode(vcFrameTime(29, 29.97), 29.97), '00:00:00.29');
});

test('원본의 시각: 장면의 한가운데를 고르고, 빠르기와 거꾸로와 멈춤을 따르며, 원본 밖은 끝 장면에 멈춘다(held)', () => {
  const p = cp();
  const c = clip('c1', { in: 2, out: 6, speed: 2 });
  assert.equal(vcClipLength(c), 2);
  assert.deepEqual(vcSourceTime(p, c, 0), { time: 2.0167, raw: 2, held: false });
  assert.equal(vcSourceTime(p, c, 1).time, 4.0167, '빠르기 2 면 1초에 원본 2초');
  const rev = clip('c2', { in: 2, out: 6, reverse: true });
  assert.equal(vcSourceTime(p, rev, 0).time, 5.9833, '거꾸로는 out 바로 앞 장면에서 시작한다');
  assert.equal(vcSourceTime(p, rev, 3.9).time, 2.0833, '거꾸로 3.9초는 원본 2.1초 바로 앞 장면');
  const fr = clip('c3', { in: 2, out: 6, freeze: 4.5 });
  assert.equal(vcSourceTime(p, fr, 0).time, vcSourceTime(p, fr, 3).time);
  assert.equal(vcSourceTime(p, fr, 0).held, false);
  // 원본 앞은 첫 장면, 뒤는 마지막 장면(원본은 10초)
  assert.deepEqual(vcSourceTime(p, clip('c4', { in: 0, out: 2 }), -0.5), { time: 0.0167, raw: 0, held: true });
  assert.deepEqual(vcSourceTime(p, clip('c5', { in: 8, out: 10 }), 2.5), { time: 9.9833, raw: 10, held: true });
  // 원본의 길이를 모르면 in 과 out 밖은 멈춘다
  const unknown = cp({ sources: { s1: { id: 's1', file: 'file-1', name: 'x', kind: 'video', meta: null } } });
  assert.equal(vcSourceTime(unknown, clip('c6', { in: 1, out: 3 }), 2.5).held, true);
  assert.equal(vcSourceTime(p, clip('c7', { source: 'p1' }), 1).time, null, '그림은 시각이 없다');
});

test('한 순간의 장면: 아래 줄부터 위 줄 차례, 맞춰 넣기(contain, cover, none), 잘라 내기, 키프레임, 서서히 나타남, 숨긴 줄', () => {
  const p = cp({
    clips: [
      clip('base', { start: 0, in: 0, out: 4, fadeIn: 1 }),
      clip('pip', { track: 'tk2', source: 's2', start: 1, in: 0, out: 2, transform: { ...TF, x: 1000, y: 150, scale: 0.25, fit: 'cover', crop: { left: 160, top: 0, right: 160, bottom: 0 } } }),
      clip('title', { track: 'tk3', source: null, start: 0, in: 0, out: 3, text: { value: 'Hi', font: 'sans-serif', size: 40, weight: 700, italic: false, color: '#fff', stroke: null, shadow: null, box: null, align: 'center', width: null } }),
    ],
    keys: { base: { scale: [{ id: 'k1', t: 0, value: 1, ease: 'linear' }, { id: 'k2', t: 2, value: 2, ease: 'linear' }] } },
  });
  const s = composeAt(p, 1.5);
  assert.deepEqual(s.items.map((i) => i.clip), ['base', 'pip', 'title']);
  const base = s.items[0];
  // 640x480 를 1280x720 에 contain: 960x720, 키프레임 크기 1.75
  assert.equal(base.scale, 1.75);
  assert.deepEqual([base.w, base.h], [1680, 1260]);
  assert.equal(base.opacity, 1);
  assert.equal(composeAt(p, 0.5).items[0].opacity, 0.5, '1초에 걸쳐 나타난다');
  const pip = s.items[1];
  // 1920x1080 에서 좌우 160 을 잘라 1600x1080, cover 로 1280 폭에 맞춰(0.8) 크기 0.25
  assert.deepEqual([pip.w, pip.h, pip.x, pip.y], [320, 216, 1000, 150]);
  assert.deepEqual(pip.crop, { left: 160, top: 0, right: 160, bottom: 0 });
  assert.equal(pip.time, 0.5, '25 fps 원본의 장면 12(0.48초부터 0.52초)의 한가운데');
  assert.equal(s.items[2].text!.width, 1152, '글자 폭이 없으면 완성 화면의 90%');
  assert.equal(vcTimelineLength(p), 4);
  const hidden = { ...p, tracks: p.tracks.map((t) => (t.id === 'tk2' ? { ...t, hidden: true } : t)) };
  assert.deepEqual(composeAt(hidden, 1.5).items.map((i) => i.clip), ['base', 'title']);
});

test('장면 전환: 이음매를 가운데로 반씩 겹치고, 종류마다 섞는 정도와 밀림과 닦아 내기와 물들임이 다르며, 원본이 모자라면 held', () => {
  const two = (kind: string, after: Partial<CpClip> = {}) => cp({
    clips: [clip('a', { start: 0, in: 0, out: 2 }), clip('b', { start: 2, in: 5, out: 7, ...after })],
    transitions: [{ id: 'tr', before: 'a', after: 'b', kind: kind as never, length: 1 }],
  });
  const at = (p: ComposeProject, t: number) => composeAt(p, t).items;
  // crossfade: 1.5 에서 2.5 까지
  let p = two('crossfade');
  assert.deepEqual(at(p, 1.4).map((i) => i.clip), ['a']);
  const mid = at(p, 2);
  assert.deepEqual(mid.map((i) => [i.clip, i.transition?.role, i.opacity]), [['a', 'out', 1], ['b', 'in', 0.5]]);
  assert.equal(mid[1].time, 5.0167, '이음매에서 뒤 클립은 in 이다');
  assert.equal(at(p, 1.6)[1].time, 4.6167, '이음매 앞에서 뒤 클립은 in 앞의 원본을 쓴다');
  assert.equal(at(p, 2.4)[0].time, 2.4167, '이음매 뒤에서 앞 클립은 out 뒤의 원본을 쓴다');
  assert.deepEqual(at(p, 2.6).map((i) => i.clip), ['b']);
  // 원본의 처음(in 0)이라 앞이 모자라면 첫 장면에 멈춘다
  p = two('crossfade', { in: 0, out: 2 });
  assert.equal(at(p, 1.6)[1].held, true);
  // fade-black: 앞 절반은 앞 클립이 검게, 뒤 절반은 뒤 클립이 검은 데서 나온다
  p = two('fade-black');
  assert.deepEqual(at(p, 1.75).map((i) => [i.clip, i.tint]), [['a', { color: '#000000', amount: 0.5 }]]);
  assert.deepEqual(at(p, 2.25).map((i) => [i.clip, i.tint]), [['b', { color: '#000000', amount: 0.5 }]]);
  // slide-left: 앞은 왼쪽으로 밀려 나가고 뒤는 오른쪽에서 들어온다
  p = two('slide-left');
  assert.deepEqual(at(p, 2).map((i) => i.offset), [{ x: -640, y: 0 }, { x: 640, y: 0 }]);
  // wipe-right: 뒤 클립이 왼쪽부터 보인다
  p = two('wipe-right');
  assert.deepEqual(at(p, 2.25)[1].wipe, { x: 0, y: 0, w: 960, h: 720 });
  // 맞닿지 않으면 쓰이지 않는다
  const apart = cp({ clips: [clip('a', { out: 2 }), clip('b', { start: 2.5, in: 5, out: 7 })], transitions: [{ id: 'tr', before: 'a', after: 'b', kind: 'crossfade', length: 1 }] });
  assert.match(vcPrepare(apart).inactive[0].why, /no longer touch/);
  assert.deepEqual(composeAt(apart, 2.2).items, []);
});

test('소리: 줄 크기 x 클립 크기(키프레임) x 서서히, 장면 전환은 앞이 줄고 뒤가 커지며, 끈 것과 거꾸로와 멈춤과 소리 없는 원본은 빠진다', () => {
  const p = cp({
    tracks: [{ id: 'tk1', kind: 'video', name: 'V1', hidden: false, muted: false, volume: 0.5 }, { id: 'tk2', kind: 'audio', name: 'A', hidden: false, muted: false, volume: 1 }],
    clips: [
      clip('a', { start: 0, in: 0, out: 2, fadeOut: 0.5 }),
      clip('b', { start: 2, in: 5, out: 7 }),
      clip('silent', { track: 'tk2', source: 's2', start: 0, in: 0, out: 3 }),
      clip('rev', { track: 'tk2', start: 3, in: 0, out: 1, reverse: true }),
      clip('music', { track: 'tk2', start: 4, in: 0, out: 4, speed: 2, volume: 0.8 }),
    ],
    keys: { music: { volume: [{ id: 'k', t: 0, value: 0, ease: 'linear' }, { id: 'k2', t: 1, value: 1, ease: 'linear' }] } },
    transitions: [{ id: 'tr', before: 'a', after: 'b', kind: 'crossfade', length: 1 }],
  });
  assert.deepEqual(audioAt(p, 1), [{ clip: 'a', track: 'tk1', source: 's1', time: 1, speed: 1, volume: 0.5 }]);
  // 1.75: a 는 fadeOut(0.25/0.5=0.5) x 전환(1-0.25) x 줄 0.5, b 는 전환 0.25 x 0.5
  assert.deepEqual(audioAt(p, 1.75).map((x) => [x.clip, x.volume]), [['a', 0.1875], ['b', 0.125]]);
  assert.deepEqual(audioAt(p, 3.5).map((x) => x.clip), ['b'], '거꾸로 가는 클립과 소리 없는 원본은 빠진다');
  assert.deepEqual(audioAt(p, 4.5).map((x) => [x.clip, x.time, x.volume]), [['music', 1, 0.5]], '빠르기 2, 키프레임 크기 0.5');
  const muted = { ...p, tracks: p.tracks.map((x) => ({ ...x, muted: true })) };
  assert.deepEqual(audioAt(muted, 1), []);
});

test('가리킨 곳: 완성 화면의 점에서 그 아래 맨 위 클립과 원본의 픽셀(잘라 내기와 돌림을 따른다)', () => {
  const p = cp({ clips: [clip('base', { out: 4 }), clip('pip', { track: 'tk2', source: 's2', out: 2, transform: { ...TF, x: 1000, y: 200, scale: 0.25, rotate: 90 } })] });
  const s = composeAt(p, 1);
  assert.equal(vcItemAt(s, 640, 360)!.clip, 'base');
  const c = vcToSource(s.items[0], 640, 360);
  assert.deepEqual([c.sx, c.sy, c.inside], [320, 240, true], '가운데는 원본의 가운데');
  assert.deepEqual([vcToSource(s.items[0], 160, 0).sx, vcToSource(s.items[0], 160, 0).sy], [0, 0], '왼쪽 위 모서리');
  // 1920x1080 을 contain 으로 1280x720, 크기 0.25 로 320x180, 90도 돌림
  assert.equal(vcItemAt(s, 1000, 200)!.clip, 'pip');
  assert.equal(vcItemAt(s, 1000 + 80, 200)!.clip, 'pip', '돌린 상자는 세로로 길다(높이 320)');
  assert.equal(vcItemAt(s, 1000 + 100, 200)!.clip, 'base');
  assert.equal(vcItemAt(s, 1150, 200), null, '바탕 클립(160 에서 1120)의 밖');
});

test('한 순간의 지문: 그 순간과 상관없는 편집은 지문을 바꾸지 않고, 그 순간의 편집은 바꾼다', () => {
  const p = cp({ clips: [clip('a', { out: 2 }), clip('b', { start: 2, in: 3, out: 5 })] });
  const d = vcSceneDigest(composeAt(p, 1));
  assert.match(d, /^[0-9a-f]{8}$/);
  const later = { ...p, clips: [p.clips[0], { ...p.clips[1], in: 4, out: 6 }] };
  assert.equal(vcSceneDigest(composeAt(later, 1)), d);
  const moved = { ...p, clips: [{ ...p.clips[0], transform: { ...TF, x: 100 } }, p.clips[1]] };
  assert.notEqual(vcSceneDigest(composeAt(moved, 1)), d);
});

test('캔버스에 그리기: 바탕, 잘라 낸 원본을 drawImage 로, 효과는 filter 로, 영역 효과는 잘라 한 번 더, 없는 원본은 알림을 그린다', () => {
  const calls: string[] = [];
  const ctx: any = new Proxy<Record<string, unknown>>({ filter: 'none', globalAlpha: 1, imageSmoothingEnabled: true }, {
    get(target, k) {
      if (k in target) return target[k as string];
      return (...a: unknown[]) => { calls.push(`${String(k)}(${a.map((x) => (typeof x === 'number' ? Math.round(x * 10) / 10 : typeof x === 'string' ? x : typeof x)).join(',')})`); return { width: 10 }; };
    },
    set(target, k, v) { target[k as string] = v; calls.push(`${String(k)}=${v}`); return true; },
  });
  const p = cp({ clips: [clip('a', { out: 2, transform: { ...TF, crop: { left: 10, top: 20, right: 30, bottom: 40 } } }), clip('b', { track: 'tk2', source: 's2', out: 2, transform: { ...TF, scale: 0.5 } })], effects: { a: [{ id: 'fx1', kind: 'grayscale', amount: 1, region: null }, { id: 'fx2', kind: 'blur', amount: 4, region: { shape: 'ellipse', x: 0, y: 0, w: 100, h: 50 } }] } });
  drawFrame(ctx, composeAt(p, 1), { a: { tag: 'video' } }, { scale: 0.5, label: () => 'missing file' });
  const text = calls.join('\n');
  assert.match(text, /fillStyle=#000000\nfillRect\(0,0,1280,720\)/);
  assert.match(text, /filter=grayscale\(1\)\ndrawImage\(object,10,20,600,420,/, '잘라 낸 원본을 그린다');
  assert.match(text, /ellipse\(50,25,50,25,0,0,6\.3\)\nclip\(\)/, '영역 효과는 그 영역만 잘라');
  assert.match(text, /filter=grayscale\(1\) blur\(2px\)/, '흐림의 반지름은 캔버스 픽셀이다(scale 0.5)');
  assert.match(text, /fillText\(missing file,0,0\)/, '원본이 없는 클립 b 는 알림');
});

test('글자 줄 나누기: 빈칸에서 나누고, 줄 바꿈 글자를 따르며, 빈칸 없이 긴 말은 글자 단위로 나눈다', () => {
  const measure = (s: string) => s.length * 10;
  assert.deepEqual(vcWrap(measure, 'one two three four', 100), ['one two', 'three four']);
  assert.deepEqual(vcWrap(measure, 'a\nb', 100), ['a', 'b']);
  assert.deepEqual(vcWrap(measure, '가나다라마바사아자차카타파하', 50), ['가나다라마', '바사아자차', '카타파하']);
});
