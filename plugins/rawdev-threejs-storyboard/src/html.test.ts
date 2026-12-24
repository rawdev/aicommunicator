// 혼자 열리는 HTML 파일(html.ts, screen/viewer.js): 실행되는 것은 sha256 으로 허락한 고정 스크립트 하나뿐인지, 작업의 글이 글자로만 남는지, 한도를 넘으면 무엇을 바꾸는지, 화면이 만들면 바꾸지 않는지.
// 실제 브라우저로 여는 것은 check/screen.check.mts 다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { StateSnapshot } from '@aic/plugin-sdk';
import { DEFAULT_LIMITS, pluginSnapshot } from '../../../packages/core/src/index.ts';
import { pluginFileFacts } from '../../../packages/core/src/files/files.ts';
import { jsonAssetProblem, jsonMergeText, mergedStream, type MergeSource } from '../../../packages/core/src/files/merge.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { TD } from './draw.js';
import { AI_PAGE, LARGEST_PAGE, storyHtml } from './html.ts';
import { pluginDir, storyboard } from './load.ts';
import { drawSnap, harbour } from './scenes.ts';

type Any = any; // eslint-disable-line
const LIMIT = 1024 * 1024;
/** 실행기는 호출 하나를 10초에 끊는다. 바쁜 컴퓨터에서도 그 절반 안에 끝나야 한다. */
const SLOW = DEFAULT_LIMITS.timeoutMs / 2;
const html = (s: StateSnapshot, view?: object) => runner.call(storyboard, 'renderOutput', [s, { format: 'html', revision: 'h12', ...(view ? { view } : {}) } as never]) as Any;
const h = await harbour(0, 12);
/** 모양 파일의 글(파일 id 마다). 화면은 readFile 로 읽는다. */
const TEXT: Record<string, string> = Object.fromEntries(Object.entries((await drawSnap(h.w)).files ?? {}).map(([id, f]) => [id, (f as Any).text]));
/**
 * 화면처럼 만든다(screen/export.js): 읽기의 json 에서 시작해, 파일에 둔 모양은 그 파일을 읽고(main.js 의 readStored), 옛 모양은 범위 mesh: 로 받은 점을
 * 쓴다.
 */
const byScreen = (s: StateSnapshot, max = LARGEST_PAGE) => {
  const project = (scope: object | null) => (runner.call(storyboard, 'project', [s, scope, []] as never) as Any).json;
  const body = project(null);
  const meshes = Object.fromEntries(body.models.map((m: Any) => [m.id, m.file ? TD.fileMesh(TEXT[m.file], m, true) : project({ targets: [`mesh:${m.id}`] }).meshes[0].mesh]));
  return storyHtml({ body, ix: TD.index(body, meshes) }, 'h12', max);
};
/** html 을 저장할 때 코어가 주는 상태: 파일의 사실만 있고 글은 없다(코어의 pluginFileFacts, draw 가 아님). */
const snap = await h.w.tx(async (t) => { const v = await h.w.engine.history.view(t, h.w.ai.participant); return pluginSnapshot(v, 'p1', await pluginFileFacts(t, v, 'p1')); });
/** 코어가 내려받을 때처럼 JSON 자리를 파일의 JSON 으로 바꾼다(merge.ts). 저장할 때의 검사(jsonAssetProblem)도 지나야 한다. */
async function merged(page: string, assets: Array<{ key: string; file: string; as: string }>): Promise<string> {
  assert.equal(jsonAssetProblem(page, new Set(assets.map((a) => a.key))), null, 'asset: 은 JSON 칸의 글 값으로만 있다');
  const sources = new Map<string, MergeSource>(assets.map((a) => {
    const json = jsonMergeText(Buffer.from(TEXT[a.file], 'utf8')) as Buffer;
    return [a.key, { mediaType: 'application/json', reduced: false, bytes: json.length, json: true, read: async () => json }];
  }));
  const chunks: Buffer[] = [];
  for await (const c of mergedStream(page, sources)) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
/** 모양 record 를 0.1.4 까지의 모양(점이 record 안에 있음)으로 바꾼다. */
const inline = (r: Any) => { const { file, size: _size, ...rest } = r.content; return { ...r, content: { ...rest, mesh: TD.fileMesh(TEXT[file], rest, true) } }; };
const made = html(snap);
/** 페이지의 스크립트들 [{ tag, body }]. */
const scripts = (page: string) => [...page.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].map((m) => ({ tag: m[1], body: m[2] }));
/** 스크립트와 JSON 칸의 내용을 뺀 나머지. */
const outside = (page: string) => scripts(page).reduce((t, s) => t.replace(s.body, () => ''), page);
const dataOf = (page: string) => JSON.parse(scripts(page).find((s) => /application\/json/.test(s.tag))!.body) as Any;

test('HTML: 고정 스크립트 하나만 sha256 으로 허락하고, 바깥의 것을 부르지 않으며, 라이선스 글 전체가 있다', () => {
  assert.deepEqual([made.ok, made.mediaType, made.fileName], [true, 'text/html; charset=utf-8', 'storyboard-h12.html']);
  const page: string = made.content;
  // 모양의 점은 JSON 자리로만 있다. 실행하는 스크립트에는 asset: 이 없다
  assert.deepEqual(made.assets, [h.ids.monster, h.ids.crane].map((id) => ({ key: `shape-${id}`, file: (snap.records[id].content as Any).file, as: 'json' })));
  assert.ok(!scripts(page).filter((x) => !/application\/json/.test(x.tag)).some((x) => x.body.includes('asset:')));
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
  assert.deepEqual(data.meshes, { [h.ids.monster]: `asset:shape-${h.ids.monster}`, [h.ids.crane]: `asset:shape-${h.ids.crane}` });
  assert.ok(data.body.models.every((m: Any) => m.code === undefined && m.mesh === undefined && m.file === undefined));
  // 어느 컷도 쓰지 않는 자세와 모양은 빠진다
  const more = structuredClone(snap) as Any;
  more.records.ps99 = { ...more.records[h.ids.roar], id: 'ps99' };
  more.records.m99 = { ...more.records[h.ids.monster], id: 'm99' };
  assert.deepEqual(dataOf(html(more).content), data);
  // 멈춘 그림은 html 에 파일의 글이 오지 않으므로 파일에 둔 모양을 부분의 상자로 그린다
  const still = /<div class="still">([\s\S]*?<\/svg>)/.exec(page)![1];
  assert.ok(still.startsWith('<svg') && still.length > 5000, `${still.length}`);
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
const beasts = (n: number, from: StateSnapshot = snap) => {
  const out = structuredClone(from) as Any;
  for (let i = 0; i < n; i += 1) {
    const [model, beast] = [from.records[h.ids.monster], from.records[h.ids.big]] as Any[];
    out.records[`m${i + 50}`] = { ...model, id: `m${i + 50}`, content: { ...model.content, name: `Beast <${i + 1}>` } };
    out.records[`c${i + 50}`] = { ...beast, id: `c${i + 50}`, content: { ...beast.content, source: { model: `m${i + 50}` }, position: [(i % 12) * 6 - 30, 0, -14 - Math.floor(i / 12) * 6] } };
  }
  return out;
};
const large = beasts(12);
/** 0.1.4 까지의 모양(점이 record 안에 있음)인 같은 장면. */
const old: StateSnapshot = { ...snap, records: { ...snap.records, [h.ids.monster]: inline(snap.records[h.ids.monster]), [h.ids.crane]: inline(snap.records[h.ids.crane]) } };

test('HTML: 화면과 논리는 한도가 같으면 같은 장면을 담고, 화면의 한도에서는 1MB 를 넘는 장면도 모양을 하나도 바꾸지 않는다', async (t) => {
  // 옛 모양은 화면과 논리가 같은 글을 만든다
  const small = byScreen(old, AI_PAGE);
  assert.deepEqual([small.html === html(old).content, small.boxes, html(old).assets], [true, [], undefined]);
  // 파일에 둔 모양은 논리가 JSON 자리를 두고, 코어가 합친 뒤의 장면이 화면이 넣은 것과 같다. 멈춘 그림만 상자로 다르다
  const screen = byScreen(snap, AI_PAGE);
  const data = dataOf(await merged(made.content, made.assets));
  assert.deepEqual(data.body, dataOf(screen.html).body);
  assert.deepEqual(Object.fromEntries(data.body.models.map((m: Any) => [m.id, TD.fileMesh(data.meshes[m.id], m, true)])), dataOf(screen.html).meshes);
  assert.deepEqual(byScreen(old, AI_PAGE).html, screen.html, '옛 모양과 파일의 모양은 화면에서 같은 글이다');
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

test('HTML: 파일에 둔 모양은 논리가 점을 넣지 않아 모양이 많아도 상자로 바꾸지 않고, 코어가 합치면 모양이 모두 든다', async (t) => {
  const a = performance.now();
  const most = html(beasts(200));
  const ms = performance.now() - a;
  assert.deepEqual([most.ok, most.fileName, /class="note"/.test(most.content)], [true, 'storyboard-h12.html', false], most.summary);
  // 남는 것은 캐릭터 202개의 글과 멈춘 그림(상자)이다. 점은 들지 않는다
  assert.ok(Buffer.byteLength(most.content) < 2 * LIMIT, `${Buffer.byteLength(most.content)}`);
  assert.equal(most.assets.length, 202);
  const page = await merged(most.content, most.assets);
  t.diagnostic(`모양 202개의 장면: 논리의 글 ${Buffer.byteLength(most.content)} 바이트, ${ms.toFixed(0)} ms, 합친 뒤 ${Buffer.byteLength(page)} 바이트`);
  const data = dataOf(page);
  assert.ok(Buffer.byteLength(page) > 10 * LIMIT && data.body.models.every((m: Any) => TD.fileMesh(data.meshes[m.id], m, true)));
  // 사실이 없는 파일(받은 작업에서 빠진 것)은 JSON 자리를 두지 않고 상자로 그린다고 적는다
  const lost = html({ ...snap, files: undefined } as StateSnapshot);
  assert.deepEqual([lost.ok, lost.assets, Object.keys(dataOf(lost.content).meshes)], [true, undefined, []]);
  assert.match(lost.content, /<p class="note">Shown as plain boxes in 3D, because their points could not be read: Monster, Crane\.<\/p>/);
});

test('HTML: 옛 모양은 논리가 7MB 까지 모두 담고, 넘으면 점이 많은 모양부터 상자로 바꾸어 페이지와 파일 이름에 적는다', (t) => {
  const a = performance.now();
  const r = html(beasts(12, old));
  const ms = performance.now() - a;
  t.diagnostic(`모양 14개의 장면: ${r.fileName}, ${Buffer.byteLength(r.content)} 바이트, ${ms.toFixed(0)} ms`);
  assert.ok(ms < SLOW, `${ms.toFixed(0)} ms`);
  assert.ok(Buffer.byteLength(r.content) > LIMIT, '1MB 를 넘어도 그대로 담는다');
  assert.equal(r.fileName, 'storyboard-h12.html');
  assert.deepEqual([Object.keys(dataOf(r.content).meshes).length, /class="note"/.test(r.content)], [14, false]);
  // 괴수 이백은 점만 11MB 쯤이다(검사를 거친 작업은 모양 50개, 점 500만 자까지라 이런 장면은 없다). 한도를 넘지 않게 상자로 바꾼다
  const b = performance.now();
  const most = html(beasts(200, old));
  const ms2 = performance.now() - b;
  assert.ok(ms2 < SLOW, `${ms2.toFixed(0)} ms`);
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
    const k = structuredClone(beasts(12, old));
    for (const x of Object.values(k.records) as Any[]) if (x.type === 'shot') x.content.action = '괴수가 크레인을 붙잡는다. '.repeat(n);
    return byScreen(k, LIMIT);
  };
  const long = korean(180);
  assert.ok(long.boxes.length > 0);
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
