// 혼자 열리는 HTML 파일(html.ts, screen/viewer.js): 실행되는 것은 sha256 으로 허락한 고정 스크립트 하나뿐인지, 작업의 글이 글자로만 남는지, 한도를 넘으면 무엇을 바꾸는지, 화면이 만들면 바꾸지 않는지.
// 실제 브라우저로 여는 것은 check/screen.check.mts 다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { StateSnapshot } from '@aic/plugin-sdk';
import { pluginSnapshot } from '../../../packages/core/src/index.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { TD } from './draw.js';
import { AI_PAGE, LARGEST_PAGE, storyHtml } from './html.ts';
import { pluginDir, storyboard } from './load.ts';
import { harbour } from './scenes.ts';

type Any = any; // eslint-disable-line
const LIMIT = 1024 * 1024;
const html = (s: StateSnapshot, view?: object) => runner.call(storyboard, 'renderOutput', [s, { format: 'html', revision: 'h12', ...(view ? { view } : {}) } as never]) as Any;
const h = await harbour(0, 12);
/** 화면처럼 읽기의 json 과 범위 mesh: 로 받은 점으로 만든다(screen/export.js). */
const byScreen = (s: StateSnapshot, max = LARGEST_PAGE) => {
  const project = (scope: object | null) => (runner.call(storyboard, 'project', [s, scope, []] as never) as Any).json;
  const body = project(null);
  const meshes = Object.fromEntries(body.models.flatMap((m: Any) => project({ targets: [`mesh:${m.id}`] }).meshes).map((m: Any) => [m.id, m.mesh]));
  return storyHtml({ body, ix: TD.index(body, meshes) }, 'h12', max);
};
const snap = pluginSnapshot(await h.w.tx((t) => h.w.engine.history.view(t, h.w.ai.participant)), 'p1');
const made = html(snap);
/** 페이지의 스크립트들 [{ tag, body }]. */
const scripts = (page: string) => [...page.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].map((m) => ({ tag: m[1], body: m[2] }));
/** 스크립트와 JSON 칸의 내용을 뺀 나머지. */
const outside = (page: string) => scripts(page).reduce((t, s) => t.replace(s.body, () => ''), page);
const dataOf = (page: string) => JSON.parse(scripts(page).find((s) => /application\/json/.test(s.tag))!.body) as Any;

test('HTML: 고정 스크립트 하나만 sha256 으로 허락하고, 바깥의 것을 부르지 않으며, 라이선스 글 전체가 있다', () => {
  assert.deepEqual([made.ok, made.mediaType, made.fileName], [true, 'text/html; charset=utf-8', 'storyboard-h12.html']);
  const page: string = made.content;
  assert.ok(Buffer.byteLength(page) < LIMIT, `${Buffer.byteLength(page)}`);
  const run = scripts(page).filter((s) => !/application\/json/.test(s.tag));
  assert.equal(run.length, 1);
  const policy = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(page)![1];
  assert.ok(policy.includes(`'sha256-${createHash('sha256').update(run[0].body).digest('base64')}'`), policy);
  assert.match(policy, /default-src 'none'/);
  assert.doesNotMatch(policy.replace(/style-src[^;]*/, ''), /unsafe|https?:|\*/);
  assert.doesNotMatch(outside(page), /\son\w+=|<link|<iframe|<img|\ssrc=|@import|url\(/i);
  const addresses = new Set(page.match(/\b(https?|wss?):\/\/[^\s"'`)<]+/g));
  // 이름 공간과 라이선스의 주소뿐이다
  assert.deepEqual([...addresses].sort(), ['http://www.w3.org/1999/xhtml', 'http://www.w3.org/2000/svg', 'https://threejs.org']);
  const licenses = fs.readFileSync(path.join(pluginDir, 'ui/THIRD_PARTY_LICENSES.txt'), 'utf8').replaceAll('\r\n', '\n').trim();
  assert.ok(licenses.includes('Permission is hereby granted') && licenses.includes('THE SOFTWARE IS PROVIDED'), '허가 글 전체다');
  const comment = [...page.matchAll(/<!--([\s\S]*?)-->/g)].find((m) => m[1].includes('three.js authors'))!;
  assert.ok(comment[1].includes(licenses));
  // 모양을 만드는 코드와 논리는 들어 있지 않다
  for (const word of ['buildShape', 'SHAPE_LIMITS', 'shot.add']) assert.ok(!page.includes(word), word);
  assert.equal(html(snap).content, page, '같은 상태는 같은 글이다');
});

test('HTML: 컷에 쓰는 것만 담고, 스크립트가 없어도 첫 컷의 그림과 컷의 목록이 읽힌다', () => {
  const page: string = made.content;
  const data = dataOf(page);
  assert.deepEqual(data.body.shots.map((s: Any) => s.id), Array.from({ length: 12 }, (_, i) => `s${i + 1}`));
  assert.deepEqual(Object.keys(data.meshes).sort(), [h.ids.crane, h.ids.monster].sort());
  assert.ok(data.body.models.every((m: Any) => m.code === undefined && m.mesh === undefined));
  // 어느 컷도 쓰지 않는 자세와 모양은 빠진다
  const more = structuredClone(snap) as Any;
  more.records.ps99 = { ...more.records[h.ids.roar], id: 'ps99' };
  more.records.m99 = { ...more.records[h.ids.monster], id: 'm99' };
  assert.deepEqual(dataOf(html(more).content), data);
  const still = /<div class="still">([\s\S]*?<\/svg>)/.exec(page)![1];
  assert.ok(still.startsWith('<svg') && still.length > 50000);
  assert.match(page, /<button type="button" data-cut="s3" disabled><b>3\. Claw on the crane<\/b> <small>2 s<\/small><span>The monster reaches up and grabs the crane\.<\/span><\/button>/);
  assert.equal(outside(page).match(/data-cut="/g)!.length, 12);
});

test('HTML: 작업의 글에 든 태그와 주석은 글자로만 남는다', () => {
  const evil = structuredClone(snap) as Any;
  const bad = '</script><script>window.__bad = 1</script><img src=x onerror="window.__bad = 2"><!-- <svg onload=window.__bad=3>';
  Object.assign(evil.records[h.ids.cut1].content, { name: `Cut ${bad}`.slice(0, 120), action: bad });
  Object.assign(evil.records[h.ids.cut2].content, { name: '<!--', action: ` ]]>&amp;"'${bad}` });
  evil.records[h.ids.big].content.name = bad.slice(0, 120);
  const page: string = html(evil).content;
  assert.deepEqual(scripts(page).map((s) => s.tag), scripts(made.content).map((s) => s.tag), '스크립트의 수와 차례가 그대로다');
  const rest = outside(page);
  assert.doesNotMatch(rest, /<img|<svg onload|window\.__bad = 1<\/script|<!-- <svg/);
  assert.match(rest, /&lt;\/script&gt;&lt;script&gt;window\.__bad = 1/);
  assert.equal(page.match(/<!--/g)!.length, made.content.match(/<!--/g)!.length);
  assert.equal(dataOf(page).body.shots[0].action, bad, '읽으면 그대로다');
});

/** 괴수를 n 마리 더 놓은 장면. 열둘이면 1MB 를 넘는다. 시험의 상태는 검사를 거치지 않으므로 모양과 캐릭터의 한도를 넘게 놓을 수도 있다. */
const beasts = (n: number) => {
  const out = structuredClone(snap) as Any;
  for (let i = 0; i < n; i += 1) {
    const [model, beast] = [snap.records[h.ids.monster], snap.records[h.ids.big]] as Any[];
    out.records[`m${i + 50}`] = { ...model, id: `m${i + 50}`, content: { ...model.content, name: `Beast <${i + 1}>` } };
    out.records[`c${i + 50}`] = { ...beast, id: `c${i + 50}`, content: { ...beast.content, source: { model: `m${i + 50}` }, position: [(i % 12) * 6 - 30, 0, -14 - Math.floor(i / 12) * 6] } };
  }
  return out;
};
const large = beasts(12);

test('HTML: 화면과 논리는 한도가 같으면 같은 글을 만들고, 화면의 한도에서는 1MB 를 넘는 장면도 모양을 하나도 바꾸지 않는다', (t) => {
  const small = byScreen(snap, AI_PAGE);
  assert.deepEqual([small.html === made.content, small.boxes], [true, []]);
  const { html: page, boxes } = byScreen(large);
  t.diagnostic(`모양 14개의 장면: ${Buffer.byteLength(page)} 바이트`);
  assert.ok(Buffer.byteLength(page) > LIMIT);
  const { meshes, body } = dataOf(page);
  assert.deepEqual([boxes, body.models.length, Object.keys(meshes).length], [[], 14, 14]);
  assert.doesNotMatch(page, /class="note"/);
  // 받은 한도를 지키고, 줄이면 그 한도를 적는다
  const less = byScreen(large, 1.3 * LIMIT);
  assert.ok(Buffer.byteLength(less.html) < 1.3 * LIMIT && less.boxes.length > 0 && less.boxes.length < 12, `${less.boxes.length}`);
  assert.match(less.html, /because this file can hold only 2 MB: /);
});

test('HTML: 논리가 만들면 7MB 까지 모양을 모두 담고, 넘으면 점이 많은 모양부터 상자로 바꾸어 페이지와 파일 이름에 적는다', (t) => {
  const a = performance.now();
  const r = html(large);
  const ms = performance.now() - a;
  t.diagnostic(`모양 14개의 장면: ${r.fileName}, ${Buffer.byteLength(r.content)} 바이트, ${ms.toFixed(0)} ms`);
  assert.ok(ms < 2000);
  assert.ok(Buffer.byteLength(r.content) > LIMIT, '1MB 를 넘어도 그대로 담는다');
  assert.equal(r.fileName, 'storyboard-h12.html');
  assert.deepEqual([Object.keys(dataOf(r.content).meshes).length, /class="note"/.test(r.content)], [14, false]);
  // 괴수 이백은 점만 11MB 쯤이다(검사를 거친 작업은 모양 50개, 점 500만 자까지라 이런 장면은 없다). 한도를 넘지 않게 상자로 바꾼다
  const b = performance.now();
  const most = html(beasts(200));
  assert.ok(performance.now() - b < 2000);
  t.diagnostic(`모양 202개의 장면: ${most.fileName}, ${(performance.now() - b).toFixed(0)} ms, ${Buffer.byteLength(most.content)} 바이트, JSON ${JSON.stringify(most).length} 자`);
  assert.equal(most.ok, true, most.summary);
  assert.ok(Buffer.byteLength(most.content) <= AI_PAGE && JSON.stringify(most).length < 8 * 1024 * 1024);
  const n = Number(/^storyboard-h12-(\d+)-shapes-as-boxes\.html$/.exec(most.fileName)![1]);
  const { meshes, body } = dataOf(most.content);
  assert.ok(n > 50 && n < 150 && Object.keys(meshes).length === body.models.length - n, `${n}`);
  assert.ok(meshes[h.ids.crane], '점이 적은 모양은 남는다');
  const note = /<p class="note">([^<]*)<\/p>/.exec(most.content)![1];
  assert.match(note, /^Shown as plain boxes in 3D, because this file can hold only 7 MB: .*Beast &lt;\d+&gt;/);
  assert.equal(note.split(', ').length - 1, n);
  assert.doesNotMatch(made.content, /class="note"/, '바꾼 것이 없으면 적지 않는다');
});

test('HTML: 받은 한도는 바이트로 지키고, 모양을 모두 상자로 바꾸어도 넘으면 화면에서 내보내라고 한다', () => {
  // 한글로 쓴 글은 글자 하나가 세 바이트다. 글자 수로 재면 상자를 덜 쓰거나, 들지 않는 것을 만들려고 한다
  const korean = (n: number) => {
    const k = structuredClone(large);
    for (const x of Object.values(k.records) as Any[]) if (x.type === 'shot') x.content.action = '괴수가 크레인을 붙잡는다. '.repeat(n);
    return byScreen(k, LIMIT);
  };
  const long = korean(200);
  assert.equal(long.boxes.length, 14);
  assert.ok(Buffer.byteLength(long.html) < LIMIT, `${Buffer.byteLength(long.html)}`);
  assert.throws(() => korean(240), /even with every shape as plain boxes\. Ask the person to press Export and HTML page/);
});

test('HTML: 컷이 없거나 보기를 주면 까닭을 알리고, 첫 컷이 글뿐이면 글을 보인다', async () => {
  assert.match(html(snap, { shot: 's1' }).summary, /holds every cut.*Leave out view/);
  const w = await world('sqlite::memory:', [storyboard]);
  const now = async () => pluginSnapshot(await w.tx((t) => w.engine.history.view(t, w.ai.participant)), 'p1');
  const none = html(await now());
  assert.deepEqual([none.error, /no cuts yet\. Add them with shot\.add/.test(none.summary)], ['INVALID_STATE', true]);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'shot.add', input: { name: 'Only words', action: 'A <b>quiet</b> harbour' } }]));
  const page: string = html(await now()).content;
  assert.match(page, /<div class="still"><div class="words"><b>Only words<\/b><p>A &lt;b&gt;quiet&lt;\/b&gt; harbour<\/p><\/div><\/div>/);
});
