// 사람의 화면을 실제 코어와 실제 Edge(또는 Chrome)로 눌러 본다. npm test 에는 넣지 않는다.
//   node --import tsx plugins/rawdev-threejs-storyboard/check/screen.check.mts [--disable-gpu]
// 사진과 만든 MP4 는 AIC_CHECK_OUT 의 폴더에 둔다(없으면 임시 폴더). 누를 자리는 화면의 고르는 코드와 다른 방법으로 찾는다: 그 순간의 삼각형을 화면에 펴 놓고
// 점마다 가장 앞의 것을 본다(topAt). 끝에 숫자(처음 그림, 고친 뒤 바뀌기까지, 재생의 초당 장면, 영상을 만드는 시간)를 적는다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TD, type Index, type Vec3, type World } from '../src/draw.js';
import { mp4Open } from '../src/mp4.js';
import { openBrowser, openCore, out, readPng, sleep, type Any } from './open.mts';

const look = (await import(String(new URL('../screen/look.js', import.meta.url)))) as Any;
const flags = process.argv.slice(2).filter((x) => x.startsWith('--'));
const tag = flags.length ? `-${flags.join('').replace(/[^a-z0-9]+/g, '-').replace(/^-/, '')}` : '';
const S = { w: 1280, h: 800 };
const ALT = 1;
const CTRL = 2;
const SHIFT = 8;
const results: Array<[string, boolean, string]> = [];
const numbers: Record<string, unknown> = {};

// --- 준비: 항구와, 링크가 가리킬 나무 화면 하나 ---
const core = await openCore(`check${tag}`);
const { ids } = core;
const folder = path.join(core.work, 'folder');
assert.equal((await core.tool('set_work_folder', { document: core.doc, path: folder })).ok, true);
const tree = await core.tool('add_instance', { document: core.doc, request_id: 'tree', base_revision: await core.latest(), package: 'aic.tree', title: 'Story notes' });
assert.equal(tree.ok, true, JSON.stringify(tree));
core.setBase(tree.revision);
const notes = (await core.apply([{ op: 'node.add', as: '$a', input: { title: 'Why it grabs the crane' } }, { op: 'node.add', as: '$b', input: { parent: '$a', title: 'It takes the crane for a rival' } }, { op: 'node.add', as: '$m', input: { parent: '$a', title: 'The monster is old and slow' } }], { instance: tree.instance })).ids;
await core.apply([{ op: 'core.link.add', input: { from: ids.cut3, targets: [notes.$a], label: 'Reason' } }, { op: 'core.link.add', input: { from: ids.big, targets: [notes.$m], label: 'Character note' } }]);
await core.apply([{ op: 'light.set', input: { ambient: 0.5 } }], { done: true });
await core.settle();

/** 화면이 읽는 것과 같은 상태로 계산한다. */
async function readScene(): Promise<Index> {
  const c = await core.person(`concept?instance=${core.instance}`);
  const body = c.withOthers ?? c.body;
  const m = await core.person(`concept?instance=${core.instance}&targets=${body.models.map((x: Any) => `mesh:${x.id}`).join(',')}`);
  return TD.index(body, Object.fromEntries((m.withOthers ?? m.body).meshes.map((x: Any) => [x.id, x.mesh])));
}
let ix = await readScene();

const b = await openBrowser(core, { flags });
async function check(name: string, fn: () => Promise<string | void>) {
  const from = Date.now();
  try {
    const note = await fn();
    results.push([name, true, note ?? '']);
    console.log(`ok   ${name}${note ? `: ${note}` : ''} (${Date.now() - from} ms)`);
  } catch (e) {
    results.push([name, false, (e as Error).message]);
    console.log(`FAIL ${name}: ${(e as Error).stack?.split('\n').slice(0, 6).join('\n     ')}`);
    await Promise.race([b.photo(`fail-${results.length}${tag}.png`).catch(() => undefined), sleep(3000)]);
  }
}
const opened = Date.now();
await b.open();
numbers['브라우저가 호스트를 열고 첫 그림을 그리기까지 ms'] = Date.now() - opened;
await b.alone(S.w, S.h);
numbers['그리는 장치'] = await b.frame(`(() => { const gl = document.createElement('canvas').getContext('webgl2'); const x = gl.getExtension('WEBGL_debug_renderer_info'); const name = x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); gl.getExtension('WEBGL_lose_context')?.loseContext(); return name; })()`);

// --- 화면의 자리 ---
const text = (selector: string) => b.frame(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`) as Promise<string>;
const shown = (selector: string) => b.frame(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); return Boolean(n) && !n.hidden && n.getClientRects().length > 0; })()`) as Promise<boolean>;
const sceneBox = () => b.frame(`(() => { const r = document.getElementById('over').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`) as Promise<{ x: number; y: number; w: number; h: number }>;
const attr = (selector: string, name: string) => b.frame(`document.querySelector(${JSON.stringify(selector)})?.getAttribute(${JSON.stringify(name)}) ?? null`) as Promise<string | null>;
const ready = () => b.waitFor(() => b.frame(`document.getElementById('cuts').hasAttribute('data-ready')`), '작은 그림', 60000);
type Seen = { world: World; camera: World['camera'] };
type Top = { id: string; part: string | null; joint: string | null; z: number };
type Tri = { p: number[]; q: number[]; r: number[]; box: [number, number, number, number]; top: Omit<Top, 'z'> };
let laid: { world: World; camera: Any; w: number; h: number; tris: Tri[]; behind: Array<{ p: Vec3; q: Vec3; r: Vec3; top: Omit<Top, 'z'> }> } | null = null;
/** 그 순간의 삼각형을 모두 화면에 편다. 한 자리를 찾는 동안 여러 번 물으므로 마지막 것을 둔다. */
function lay({ world, camera }: Seen, box: { w: number; h: number }) {
  if (laid && laid.world === world && laid.camera === camera && laid.w === box.w && laid.h === box.h) return laid;
  const frame = look.fitFrame(box.w, box.h);
  const lens = look.lensFor(camera, frame);
  const tris: Tri[] = [];
  const behind: NonNullable<typeof laid>['behind'] = [];
  for (const t of TD.trianglesAt(ix, world.when)) {
    const tree = ix.characters.has(t.record) ? TD.jointTree(ix, t.record) : null;
    const flat: Array<[number, number, number] | null> = [];
    for (let i = 0; i < t.points.length; i += 3) flat.push(look.placeOn(lens, frame, t.points.slice(i, i + 3)));
    for (let n = 0; n < t.triangles.length; n += 3) {
      const [p, q, r] = [flat[t.triangles[n]], flat[t.triangles[n + 1]], flat[t.triangles[n + 2]]];
      const top = { id: t.record, part: t.part, joint: tree ? tree[TD.jointOfTriangle(t.source, n / 3)].key : null };
      const at = (k: number) => Array.from(t.points.slice(t.triangles[n + k] * 3, t.triangles[n + k] * 3 + 3)) as unknown as Vec3;
      if (!p || !q || !r) { if (p || q || r) behind.push({ p: at(0), q: at(1), r: at(2), top }); continue; }
      tris.push({ p, q, r, box: [Math.min(p[0], q[0], r[0]), Math.min(p[1], q[1], r[1]), Math.max(p[0], q[0], r[0]), Math.max(p[1], q[1], r[1])], top });
    }
  }
  laid = { world, camera, w: box.w, h: box.h, tris, behind };
  return laid;
}
/** 화면의 점에 있는 삼각형들의 record, 부분, 관절(앞에서 뒤로). */
function topAt(seen: Seen, box: { w: number; h: number }, x: number, y: number): Top[] {
  const { behind } = lay(seen, box);
  const found: Top[] = [];
  // 카메라 뒤까지 이어진 면(부두, 바다)은 화면에 펴지 못하므로 광선으로 본다
  const ray = look.rayAt(seen.camera, look.fitFrame(box.w, box.h), x, y);
  const forward = TD.cameraFrame(seen.camera).forward;
  for (const { p, q, r, top } of behind) {
    const [e1, e2, s] = [TD.sub(q, p), TD.sub(r, p), TD.sub(ray.o, p)];
    const h = TD.cross(ray.d, e2);
    const a = TD.dot(e1, h);
    if (Math.abs(a) < 1e-9) continue;
    const k = TD.cross(s, e1);
    const [u, v, t] = [TD.dot(s, h) / a, TD.dot(ray.d, k) / a, TD.dot(e2, k) / a];
    if (u >= 0 && v >= 0 && u + v <= 1 && t > 0) found.push({ ...top, z: t * TD.dot(ray.d, forward) });
  }
  for (const { p, q, r, box: [x0, y0, x1, y1], top } of lay(seen, box).tris) {
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    const area = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    if (Math.abs(area) < 1e-9) continue;
    const u = ((q[0] - x) * (r[1] - y) - (q[1] - y) * (r[0] - x)) / area;
    const v = ((r[0] - x) * (p[1] - y) - (r[1] - y) * (p[0] - x)) / area;
    if (u < 0 || v < 0 || u + v > 1) continue;
    found.push({ ...top, z: 1 / (u / p[2] + v / q[2] + (1 - u - v) / r[2]) });
  }
  return found.sort((m, n) => m.z - n.z);
}
/** around 의 둘레에서 조건에 맞는 화면의 점을 찾는다. 2픽셀 옆까지 맞아야 한다. */
async function findSpot(seen: Seen, around: Vec3, test: (list: Top[]) => boolean) {
  const box = await sceneBox();
  const frame = look.fitFrame(box.w, box.h);
  const at = look.placeOn(look.lensFor(seen.camera, frame), frame, around);
  for (let r = 0; r < 140; r += r < 24 ? 2 : 6) {
    for (let k = 0; k < Math.max(1, r); k += r < 24 ? 2 : 6) {
      const x = Math.round(at[0] + r * Math.cos((k / Math.max(1, r)) * 6.283));
      const y = Math.round(at[1] + r * Math.sin((k / Math.max(1, r)) * 6.283));
      if (x < 4 || y < 110 || x > box.w - 60 || y > box.h - 4) continue;
      if ([[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]].every(([dx, dy]) => test(topAt(seen, box, x + dx, y + dy)))) return { x: x + box.x, y: y + box.y };
    }
  }
  throw new Error('누를 자리를 찾지 못했다');
}
const front = (want: (t: Top) => boolean) => (list: Top[]) => Boolean(list[0]) && want(list[0]);
const cutAt = (id: string, t: number): Seen => { const world = TD.worldAt(ix, { shot: id, t }); return { world, camera: world.camera }; };
const jointAt = (s: Seen, c: string, j: string) => TD.jointPos(ix, s.world, c, j)!;
/** 마지막으로 호스트에 알린 고른 것. */
const lastPick = async () => { const l = await b.calls('setPick'); return (l.at(-1)?.params ?? null) as Any | null; };
const picked = async () => { const p = await lastPick(); return p ? (p.payload.joints.map((j: Any) => j.joint).concat(p.payload.props) as string[]) : null; };
const until = (fn: () => Promise<unknown>, what: string, ms = 6000) => b.waitFor(fn as () => Promise<boolean>, what, ms);
const timeSpot = async (t: number, length: number) => { const r = await b.frame(`(() => { const r = document.querySelector('#lanes > .inner').getBoundingClientRect(); return { x: r.left, w: r.width, y: r.top }; })()`); return { x: r.x + (r.w * t) / length, y: r.y + 31 }; };
const pixels = b.pixels;
/** 그림을 가리지 않게 마우스를 치운다. */
const away = async () => { await b.move({ x: 5, y: 795 }); await sleep(250); };

/** 그림만 견주려고 그림 위의 칸들을 잠시 감춘다. */
const quiet = (on: boolean) => b.frame(`(() => { for (const q of ['toast', 'tools', 'talk', 'problem']) document.getElementById(q).style.visibility = ${on ? `'hidden'` : `''`}; return true; })()`);

let claws = { x: 0, y: 0 };
const at08 = cutAt(ids.cut3, 0.8);

await check('열기: 컷 12개와 작은 그림, 첫 컷을 그 컷의 카메라로 본다', async () => {
  await ready();
  assert.equal(await b.frame(`document.querySelectorAll('.cut').length`), 12);
  assert.equal(await b.frame(`document.querySelectorAll('.cut[data-drawn="1"]').length`), 12);
  assert.equal(await attr('.cut.on', 'data-shot'), ids.cut1);
  assert.equal(await attr('[data-tool="camera"]', 'aria-pressed'), 'true');
  assert.equal(await shown('#talk'), false);
  assert.equal(await b.frame(`document.getElementById('tools').querySelectorAll('button').length`), 6);
  assert.equal(await b.frame(`[...document.querySelectorAll('#tools button')].every((x) => x.title && x.getAttribute('aria-label') === x.title)`), true);
});

await check('컷 누르기: 그 컷을 보고, 컷 하나만 고른 것도 알린다', async () => {
  await b.press(`.cut[data-shot="${ids.cut3}"] .go`);
  await until(async () => (await lastPick())?.payload.shot === ids.cut3, 'setPick');
  const p = (await lastPick())!;
  assert.deepEqual([p.payload.joints, p.payload.props, p.payload.at, p.records], [[], [], 0, [ids.cut3]]);
  assert.match(await text('#talk p'), /^Cut 3, Claw on the crane at 0\.00 s$/);
  assert.ok(Math.abs(p.payload.view.camera.fov - at08.camera.fov) < 0.01, '시점은 컷의 카메라 그대로 간다');
});

await check('시간 막대: 누르면 그 순간으로 옮긴다', async () => {
  await b.click(await timeSpot(0.8, 2));
  assert.equal(await text('#time .clock'), '0.80 / 2.00 sframe 24');
  await until(async () => (await lastPick())?.payload.at === 0.8, 'at');
});

await check('장면 누르기: 왼쪽 발톱을 누르면 그 관절 하나와 부분의 이름이 간다', async () => {
  claws = await findSpot(at08, jointAt(at08, ids.big, 'leftHand'), front((t) => t.id === ids.big && t.part === 'leftClaws'));
  await b.click(claws);
  await until(async () => (await picked())?.length === 1, '고르기');
  const p = (await lastPick())!.payload;
  assert.deepEqual([p.joints, p.parts, p.props, p.shot, p.at], [[{ character: ids.big, joint: 'leftHand' }], [{ record: ids.big, part: 'leftClaws' }], [], ids.cut3, 0.8]);
  assert.ok(TD.len(TD.sub(p.point.at, jointAt(at08, ids.big, 'leftHand'))) < 3, `누른 곳 ${p.point.at}`);
  assert.match(await text('#talk p'), /^Monster, left claws in cut 3 at 0\.80 s$/);
  assert.equal(await text('#tag'), 'left claws');
  assert.equal(await text('#time .names .on'), 'Monster, left hand');
  await b.press('#talk input');
  await b.send('Input.insertText', { text: 'Reach a little higher and grab the crane' });
  await away();
  await b.photo(`screen-cut${tag}.png`);
  return `누른 점 ${claws.x},${claws.y}`;
});

await check('보내기: Enter 로 말과 함께 가고, read_selection 이 그 관절과 순간과 말을 읽고, AI 의 그림이 화면과 같은 자세와 시점이다', async () => {
  await b.key('Enter', 'Enter');
  await until(async () => /sent \(/.test(await text('#talk p')), '보낸 표시');
  assert.match(await text('#toast'), /^Sent selection \S+ and your words to the AI$/);
  const r = (await core.tool('read_selection', { document: core.doc })).text as string;
  for (const want of [/Reach a little higher and grab the crane/, /c1 leftHand/, /leftClaws/, /t 0\.8 of 2 s \(paused\)/]) assert.match(r, want);
  numbers['read_selection 의 글자 수'] = r.length;
  fs.writeFileSync(path.join(out, `read-selection${tag}.txt`), r);
  // AI 는 그 글이 적어 준 보기 그대로 그림을 부른다
  const view = JSON.parse(/with the view (\{.*\})/.exec(r)![1]) as Any;
  delete view.highlight;
  const picture = async (v: Any) => readPng(Buffer.from((await core.raw('read_image', { document: core.doc, instance: core.instance, size: 1024, view: v })).content.find((x: Any) => x.type === 'image').data, 'base64'));
  const theirs = await picture(view);
  // 보낸 뒤의 글 칸은 비었으므로 Esc 한 번에 고른 것이 지워진다
  await b.key('Escape', 'Escape');
  await until(async () => !(await shown('#talk')), 'Esc');
  await away();
  await quiet(true);
  const box = await sceneBox();
  const frame = look.fitFrame(box.w, box.h);
  const mine = await pixels({ x: box.x + frame.x, y: box.y + frame.y, w: frame.w, h: frame.h });
  await quiet(false);
  // 밝기가 이웃과 크게 다른 곳(윤곽)을 작은 칸으로 모아 견준다. 하늘과 먼 곳의 식은 조금 달라도 윤곽은 같은 자리다
  const [W, H] = [96, 54];
  const outline = (img: Any) => {
    const cell = new Float64Array(W * H);
    const grey = (x: number, y: number) => { const o = (y * img.width + x) * 4; return img.data[o] * 0.3 + img.data[o + 1] * 0.59 + img.data[o + 2] * 0.11; };
    for (let y = 4; y < img.height - 4; y += 1) for (let x = 4; x < img.width - 4; x += 1) if (Math.abs(grey(x + 2, y) - grey(x - 2, y)) + Math.abs(grey(x, y + 2) - grey(x, y - 2)) > 40) cell[Math.floor((y / img.height) * H) * W + Math.floor((x / img.width) * W)] += 1;
    return cell.map((n) => (n > 6 ? 1 : 0));
  };
  const own = outline(mine);
  const same = (other: Float64Array) => { let both = 0; let any = 0; own.forEach((v, i) => { if (v && other[i]) both += 1; if (v || other[i]) any += 1; }); return both / any; };
  const right = same(outline(theirs));
  const otherMoment = same(outline(await picture({ ...view, time: 2 })));
  const c = at08.camera;
  const otherView = same(outline(await picture({ ...view, camera: { target: c.target, yaw: c.yaw + 4, pitch: c.pitch, distance: c.distance, fov: c.fov } })));
  assert.ok(right > 0.7 && right > otherMoment + 0.1 && right > otherView + 0.1, `같은 보기 ${right.toFixed(2)}, 다른 순간 ${otherMoment.toFixed(2)}, 4도 돌린 시점 ${otherView.toFixed(2)}`);
  return `윤곽이 겹치는 정도는 같은 보기 ${right.toFixed(2)}, 다른 순간 ${otherMoment.toFixed(2)}, 4도 돌린 시점 ${otherView.toFixed(2)}`;
});

await check('장면 누르기: Ctrl, Shift(뼈를 따라), Alt(뒤의 것), 빈 곳, Esc', async () => {
  const shoulder = await findSpot(at08, jointAt(at08, ids.big, 'leftShoulder'), front((t) => t.id === ids.big && t.joint === 'leftShoulder'));
  const head = await findSpot(at08, jointAt(at08, ids.man, 'head'), front((t) => t.id === ids.man && t.joint === 'head'));
  await b.click(shoulder);
  await until(async () => String(await picked()) === 'leftShoulder', '어깨');
  await b.click(claws, SHIFT);
  await until(async () => (await picked())?.length === 3, 'Shift');
  assert.deepEqual(await picked(), ['leftShoulder', 'leftElbow', 'leftHand']);
  await b.click(head, CTRL);
  await until(async () => (await picked())?.length === 4, 'Ctrl');
  assert.equal((await lastPick())!.payload.joints.at(-1).character, ids.man);
  await b.click(head, CTRL);
  await until(async () => (await picked())?.length === 3, 'Ctrl 로 빼기');
  // 크레인의 탑 뒤로 두 가지가 더 있는 점. Alt 로 그 뒤의 것으로 바꾸고, 다시 누르면 더 뒤로 간다
  const box = await sceneBox();
  const names = (x: number, y: number) => [...new Set(topAt(at08, box, x, y).map((t) => t.joint ?? t.id))];
  let spot = { x: 0, y: 0 };
  for (let y = 120; y < box.h - 10 && !spot.x; y += 3) for (let x = 600; x < 900 && !spot.x; x += 3) {
    const here = names(x, y).slice(0, 3);
    if (here[0] === ids.tower && here.length === 3 && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dy]) => String(names(x + dx, y + dy).slice(0, 3)) === String(here))) spot = { x: x + box.x, y: y + box.y };
  }
  assert.ok(spot.x, '세 겹인 점');
  const under = names(spot.x - box.x, spot.y - box.y);
  await b.click(spot);
  await until(async () => String(await picked()) === ids.tower, '탑');
  await b.click(spot, ALT);
  await until(async () => String(await picked()) === under[1], `Alt: ${under[1]}`);
  await b.click(spot, ALT);
  await until(async () => String(await picked()) === under[2], `Alt 두 번: ${under[2]}`);
  await b.click({ x: 250, y: 60 });
  await until(async () => (await lastPick()) === null, '빈 곳');
  assert.equal(await shown('#talk'), false);
  await b.click(claws);
  await until(async () => (await picked())?.length === 1, '다시 고르기');
  await b.key('Escape', 'Escape');
  await until(async () => (await lastPick()) === null, 'Esc');
  return `Alt 의 차례 ${under.slice(0, 3).join(', ')}`;
});

await check('가리키기: 누르기 전에 테두리가 보이고, 벗어나면 사라진다', async () => {
  const area = { x: claws.x - 40, y: claws.y - 40, w: 80, h: 80 };
  await away();
  const before = await pixels(area);
  await b.move(claws);
  await sleep(250);
  const during = await pixels(area);
  await away();
  const after = await pixels(area);
  const differ = (m: Any, n: Any) => { let c = 0; for (let i = 0; i < m.data.length; i += 4) if (Math.abs(m.data[i] - n.data[i]) + Math.abs(m.data[i + 1] - n.data[i + 1]) + Math.abs(m.data[i + 2] - n.data[i + 2]) > 24) c += 1; return c; };
  assert.ok(differ(before, during) > 30 && differ(before, after) === 0, `${differ(before, during)} ${differ(before, after)}`);
  return `테두리 ${differ(before, during)}픽셀`;
});

await check('끌기: 4픽셀을 넘으면 시점이 돌고 고른 것은 그대로다. 컷의 카메라에서 끌면 자유 시점이 된다', async () => {
  await b.click(claws);
  await until(async () => (await picked())?.length === 1, '고르기');
  const cam = (await lastPick())!.payload.view.camera;
  const count = (await b.calls('setPick')).length;
  await b.drag(claws, { x: claws.x + 3, y: claws.y });
  assert.equal(await attr('[data-tool="camera"]', 'aria-pressed'), 'true', '3픽셀은 누르기다');
  await b.drag({ x: 300, y: 300 }, { x: 420, y: 330 });
  assert.equal(await attr('[data-tool="camera"]', 'aria-pressed'), 'false');
  await until(async () => Math.abs((await lastPick())!.payload.view.camera.yaw - cam.yaw) > 20, '시점이 간다');
  const p = (await lastPick())!.payload;
  assert.deepEqual(p.joints, [{ character: ids.big, joint: 'leftHand' }]);
  assert.ok(Math.abs(p.view.camera.yaw - (cam.yaw - 120 * 0.35)) < 0.1, `${cam.yaw} 에서 ${p.view.camera.yaw}`);
  assert.ok((await b.calls('setPick')).length - count <= 3, '끄는 동안 이어서 알리지 않는다');
  await b.drag({ x: 500, y: 300 }, { x: 600, y: 300 }, { button: 'right' });
  await until(async () => TD.len(TD.sub((await lastPick())!.payload.view.camera.target, p.view.camera.target)) > 0.5, '옆으로');
  assert.equal((await lastPick())!.payload.view.camera.yaw, p.view.camera.yaw);
  await b.wheel({ x: 640, y: 300 }, -240);
  await until(async () => (await lastPick())!.payload.view.camera.distance < p.view.camera.distance * 0.8, '휠');
  await b.press('[data-tool="camera"]');
  await until(async () => Math.abs((await lastPick())!.payload.view.camera.yaw - cam.yaw) < 0.01, '아이콘으로 컷의 카메라');
});

await check('시간 막대: 키와 구간이 장면에서 고른 것과 함께 간다', async () => {
  // 왼쪽 손은 이 클립에 자기 키가 없다. 키가 있는 왼쪽 팔꿈치를 고른다
  assert.equal(await b.frame(`document.querySelectorAll('.lane[data-row="motion"] .k').length`), 0);
  const world = cutAt(ids.cut3, 0.8);
  await b.click(await findSpot(world, jointAt(world, ids.big, 'leftElbow'), front((t) => t.id === ids.big && t.joint === 'leftElbow')));
  await until(async () => String(await picked()) === 'leftElbow', '팔꿈치');
  const row = '.lane[data-row="motion"] .k';
  await b.press(`${row}[data-t="0"]`);
  await until(async () => String((await lastPick())?.payload.keys) === '0', '키 하나');
  await b.press(`${row}[data-t="2"]`, SHIFT);
  await until(async () => String((await lastPick())?.payload.keys) === '0,1.2,2', 'Shift');
  await b.press(`${row}[data-t="1.2"]`, CTRL);
  await until(async () => String((await lastPick())?.payload.keys) === '0,2', 'Ctrl');
  assert.deepEqual(await picked(), ['leftElbow']);
  await b.drag(await timeSpot(0.5, 2), await timeSpot(1.5, 2));
  await until(async () => String((await lastPick())?.payload.range) === '0.5,1.5', '구간');
  const p = (await lastPick())!.payload;
  assert.deepEqual([p.keys, p.joints.length, p.at], [[], 1, 1.5]);
  assert.match(await text('#talk p'), /from 0\.50 to 1\.50 s/);
  await b.key('ArrowLeft', 'ArrowLeft');
  assert.match(await text('#time .clock'), /^1\.47 \/ 2\.00 sframe 44$/);
  await b.key('Escape', 'Escape');
  await until(async () => (await lastPick()) === null, 'Esc');
});

await check('재생: 초당 장면 수, 끝에서 멈춤, 다음 컷으로 이어 보기', async () => {
  await b.press(`.cut[data-shot="${ids.cut3}"] .go`);
  const run = b.frame(`new Promise((resolve) => { const t = []; const step = (at) => { t.push(at); if (t.length < 100) requestAnimationFrame(step); else { const gaps = t.slice(6).map((v, i) => v - t[i + 5]).sort((x, y) => x - y); resolve({ fps: 1000 / (gaps.reduce((s, v) => s + v, 0) / gaps.length), worst: gaps.at(-1) }); } }; requestAnimationFrame(step); })`);
  await b.key(' ', 'Space');
  const speed = (await run) as { fps: number; worst: number };
  numbers['재생의 초당 장면 수(항구의 3번 컷, 1260x571)'] = Number(speed.fps.toFixed(1));
  numbers['재생하며 가장 길었던 장면 사이 ms'] = Number(speed.worst.toFixed(1));
  await until(async () => (await attr('#time .ic', 'title')) === 'Play (Space)', '끝에서 멈춤', 15000);
  assert.match(await text('#time .clock'), /^2\.00 \/ 2\.00 s/);
  // 이어 보기: 2번 컷(1.5초)의 끝에서 3번으로 넘어간다
  await b.press(`.cut[data-shot="${ids.cut2}"] .go`);
  await b.press('#time .small');
  await b.key(' ', 'Space');
  await until(async () => (await attr('.cut.on', 'data-shot')) === ids.cut3, '다음 컷', 12000);
  await b.key(' ', 'Space');
  await b.press('#time .small');
  return `초당 ${speed.fps.toFixed(1)}장, 가장 긴 사이 ${speed.worst.toFixed(1)} ms`;
});

await check('목록: 관절 나무를 펴고 같은 규칙으로 고른다. F, 정해진 시점, 자세 보기', async () => {
  await b.press(`.cut[data-shot="${ids.cut3}"] .go`);
  await b.drag({ x: 300, y: 300 }, { x: 420, y: 350 });
  await b.press('[data-tool="list"]');
  await b.press(`#side [aria-label="Unfold the joints of Monster"]`);
  await b.press(`#side [data-row="${ids.big}/leftShoulder"] .name`);
  await b.press(`#side [data-row="${ids.big}/leftHand"] .name`, SHIFT);
  await until(async () => String(await picked()) === 'leftShoulder,leftElbow,leftHand', '목록의 Shift');
  assert.equal(await b.frame(`document.querySelectorAll('#side .row.on').length`), 3);
  await away();
  await b.photo(`screen-free${tag}.png`);
  const before = (await lastPick())!.payload.view.camera;
  await b.key('f', 'KeyF');
  await until(async () => (await lastPick())!.payload.view.camera.distance < before.distance, 'F');
  await b.press('[data-tool="preset"]');
  await b.press('[data-preset="front"]');
  await until(async () => { const c = (await lastPick())!.payload.view.camera; return c.yaw === 0 && c.pitch === 0; }, 'Front');
  assert.equal(await shown('#menu'), false);
  await b.press('[data-tool="list"]');
  await b.press(`#side [data-row="${ids.roar}"] .name`);
  await until(async () => (await lastPick())?.payload.pose === ids.roar, '자세');
  assert.equal(await b.frame(`document.querySelectorAll('.lane').length`), 0);
  await b.press('[data-tool="reset"]');
  await b.press('[data-tool="joints"]');
  await b.photo(`list-joints${tag}.png`);
  await b.press('[data-tool="joints"]');
  await b.press('[data-tool="list"]');
  await b.key('Escape', 'Escape');
});

await check('링크 표시: 컷의 띠와 목록의 표시를 누르면 대상의 글이 펼쳐진다', async () => {
  await b.press(`.cut[data-shot="${ids.cut3}"] .go`);
  assert.equal(await b.frame(`document.querySelectorAll('.cut .lk').length`), 1);
  await b.press(`.cut[data-shot="${ids.cut3}"] .lk`);
  await until(async () => /Why it grabs the crane/.test(await text('#linked')), '대상의 글');
  assert.match(await text('#linked h2'), /Linked from cut 3, Claw on the crane/);
  await b.press('[data-tool="list"]');
  await b.press(`#side [data-link-mark="${ids.big}"]`);
  await until(async () => /The monster is old and slow/.test(await text('#side')), '목록의 글');
  await away();
  await b.photo(`screen-links${tag}.png`);
  await b.press('[data-tool="list"]');
  await b.press(`.cut[data-shot="${ids.cut3}"] .lk`);
  assert.equal(await shown('#linked'), false);
});

await check('AI 가 보이기: 컷으로 옮기고, 물체를 강조하고, 사람이 Esc 를 누르면 지운다', async () => {
  const show = (records: string[], zoom = false) => core.tool('show_on_screen', { document: core.doc, instance: core.instance, records, said: 'Look here', zoom });
  assert.equal((await show([ids.cut7])).ok, true);
  await until(async () => (await attr('.cut.on', 'data-shot')) === ids.cut7 && (await attr('.cut.ai', 'data-shot')) === ids.cut7, '7번 컷');
  assert.equal((await show([ids.tower], true)).ok, true);
  await until(async () => (await attr('[data-tool="camera"]', 'aria-pressed')) === 'false', '물체에 맞추기');
  await away();
  const pink = async () => { const box = await sceneBox(); const img = await pixels(box); let n = 0; for (let i = 0; i < img.data.length; i += 4) if (Math.abs(img.data[i] - 0xc2) < 12 && Math.abs(img.data[i + 1] - 0x25) < 12 && Math.abs(img.data[i + 2] - 0x5c) < 12) n += 1; return n; };
  const marked = await pink();
  assert.ok(marked > 300, `강조색 ${marked}픽셀`);
  await b.photo(`show${tag}.png`);
  await b.key('Escape', 'Escape');
  await sleep(250);
  assert.equal(await pink(), 0);
  return `강조색 ${marked}픽셀`;
});

await check('AI 가 값 하나를 고치면: 보던 곳은 그대로이고, 바뀐 컷의 작은 그림만 다시 그린다', async () => {
  await b.press(`.cut[data-shot="${ids.cut3}"] .go`);
  await b.click(await timeSpot(1.2, 2));
  await b.press('[data-tool="list"]');
  await b.press(`#side [data-row="${ids.tower}"] .name`);
  await b.press('[data-tool="list"]');
  await sleep(600);
  const change = async (steps: Any[], more: Any = {}) => { const r = await core.apply(steps, more); const t = performance.now(); await until(async () => (await attr('#scene', 'data-base')) === r.revision, '새 revision', 20000); return performance.now() - t; };
  const jaw = (z: number) => [{ op: 'pose.set', input: { id: ids.roar, joints: { jaw: [0, 0, z] } } }];
  // 사람이 쥐고 있던 커서가 AI 에게 가면 호스트가 화면을 다시 연다. 그래도 보던 컷과 순간이 이어진다
  const had = await text('#talk p');
  assert.match(had, /^Crane in cut 3 at 1\.20 s/);
  const first = await change(jaw(-50));
  await ready();
  assert.equal(await attr('.cut.on', 'data-shot'), ids.cut3);
  assert.equal(await text('#time .clock'), '1.20 / 2.00 sframe 36');
  assert.deepEqual([await shown('#talk'), await shown('[data-tool="export"]'), await shown('[data-tool="list"]')], [false, false, true], 'AI 가 커서를 쥔 동안에는 보기와 재생만 한다');
  const drawn = () => b.frame(`Object.fromEntries([...document.querySelectorAll('.cut')].map((c) => [c.dataset.shot, Number(c.dataset.drawn)]))`) as Promise<Record<string, number>>;
  const asked = (await b.calls('setPick')).length;
  await b.click(await timeSpot(0.8, 2));
  await b.click(await timeSpot(1.2, 2));
  await sleep(400);
  assert.equal((await b.calls('setPick')).length, asked, '그동안 고른 것은 알리지 않는다');
  const before = await drawn();
  const times: number[] = [];
  for (const z of [-30, -45, -20, -36]) times.push(await change(jaw(z)));
  await ready();
  const after = await drawn();
  const changed = Object.keys(after).filter((k) => after[k] > before[k]);
  // 이 자세를 첫 순간에 쓰는 컷은 4, 7, 9, 10번이다. 3번은 끝에서만 쓰고, 9번은 괴수가 카메라에 잡히지 않을 수 있다
  for (const id of [ids.cut4, ids.cut10]) assert.ok(changed.includes(id), `${id} 를 다시 그렸다`);
  for (const id of [ids.cut1, ids.cut2, ids.cut3, ids.cut5, ids.cut6, ids.cut8, ids.cut11, ids.cut12]) assert.ok(!changed.includes(id), `${id} 는 그대로다: ${JSON.stringify([before, after])}`);
  const list = times.map((t) => Math.round(t));
  numbers['AI 가 값 하나를 고친 답을 받은 뒤 화면이 바뀌기까지 ms(네 번)'] = list.join(', ');
  numbers['AI 의 첫 고침 뒤 화면이 바뀌기까지 ms(커서가 넘어가 화면이 다시 열릴 때)'] = Math.round(first);
  await core.apply(jaw(-42), { done: true });
  await until(() => shown('[data-tool="export"]'), '커서가 돌아옴', 20000);
  await until(async () => (await text('#talk p')) === had, '고른 것이 이어진다');
  ix = await readScene();
  return `다시 그린 컷 ${changed.join(', ')}, ${list.join(', ')} ms, 첫 고침 ${Math.round(first)} ms`;
});

const outputs = async () => { const c = await core.person(`concept?instance=${core.instance}`); return (c.withOthers ?? c.body).outputs as Any[]; };
const saved = () => { const l: string[] = []; const walk = (d: string) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.mp4')) l.push(p); } }; walk(folder); return l; };
async function makeMovie(which: string, frames: number) {
  const had = (await outputs()).length;
  await b.press('[data-tool="export"]');
  await b.press(`[data-export="${which}"]`);
  const from = Date.now();
  const gap = b.frame(`new Promise((resolve) => { let last = performance.now(); let worst = 0; const end = last + 2500; const step = (at) => { worst = Math.max(worst, at - last); last = at; if (at < end) requestAnimationFrame(step); else resolve(Math.round(worst)); }; requestAnimationFrame(step); })`);
  await until(async () => (await outputs()).length === had + 1, '결과물', 240000);
  await until(async () => /^Saved /.test(await text('#toast')), '저장 알림', 10000);
  const ms = Date.now() - from;
  const o = (await outputs()).at(-1)!;
  const file = saved().find((p) => path.basename(p) === o.name)!;
  assert.ok(file, `폴더에 ${o.name} 이 있다: ${saved()}`);
  const f = await mp4Open(new Blob([fs.readFileSync(file)]));
  const t = f.tracks[0];
  assert.deepEqual([f.tracks.length, t.width, t.height, t.count, Math.round(f.duration * 30)], [1, 1280, 720, frames, frames]);
  return { o, file, ms, worst: (await gap) as number, size: fs.statSync(file).size, codec: t.codec };
}
let movie = '';
await check('MP4: 컷 하나. 작업의 파일과 결과물과 폴더에 있고, 길이와 크기가 맞다', async () => {
  await b.press(`.cut[data-shot="${ids.cut3}"] .go`);
  const m = await makeMovie('mp4-cut', 60);
  assert.deepEqual([m.o.name, m.o.format, m.o.of], ['Cut 3 Claw on the crane.mp4', 'mp4', { shots: [ids.cut3] }]);
  movie = m.file;
  numbers['MP4 컷 하나(2초, 60장)를 만들어 저장하기까지 ms'] = m.ms;
  return `${m.o.name}, ${m.size} 바이트, ${m.codec}, ${m.ms} ms, 만드는 동안 화면의 가장 긴 멈춤 ${m.worst} ms`;
});

await check('MP4 의 장면이 화면과 같다: 표시가 들어가지 않고, 37번째 장면이 1.2초의 그림이다', async () => {
  const png = path.join(core.work, 'frame36.png');
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', movie, '-vf', 'select=eq(n\\,36)', '-frames:v', '1', png], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr ?? 'ffmpeg 가 없다');
  const theirs = readPng(fs.readFileSync(png));
  await b.click(await timeSpot(1.2, 2));
  await b.key('Escape', 'Escape');
  await away();
  await quiet(true);
  const box = await sceneBox();
  const frame = look.fitFrame(box.w, box.h);
  const mine = await pixels({ x: box.x + frame.x, y: box.y + frame.y, w: frame.w, h: frame.h });
  await quiet(false);
  // 작은 칸의 평균 색으로 견준다
  const mean = (img: Any, x: number, y: number, c: number) => { let s = 0; let k = 0; for (let j = Math.floor((y / 60) * img.height); j < Math.floor(((y + 1) / 60) * img.height); j += 1) for (let i = Math.floor((x / 106) * img.width); i < Math.floor(((x + 1) / 106) * img.width); i += 1) { s += img.data[(j * img.width + i) * 4 + c]; k += 1; } return s / k; };
  let sum = 0;
  let worst = 0;
  let n = 0;
  for (let y = 1; y < 59; y += 1) for (let x = 1; x < 105; x += 1) for (const c of [0, 1, 2]) { const d = Math.abs(mean(mine, x, y, c) - mean(theirs, x, y, c)); sum += d; worst = Math.max(worst, d); n += 1; }
  assert.ok(sum / n < 4, `평균 차이 ${(sum / n).toFixed(2)}`);
  return `칸의 평균 색 차이 ${(sum / n).toFixed(2)}(255 가운데), 가장 큰 칸 ${worst.toFixed(0)}`;
});

await check('MP4: 전체. 만들다 그만두면 아무것도 남지 않는다', async () => {
  const had = (await outputs()).length;
  await b.press('[data-tool="export"]');
  await b.press('[data-export="mp4-all"]');
  await until(() => shown('#making'), '진행');
  await b.photo(`making${tag}.png`);
  await b.press('#making button');
  await until(async () => /^Stopped/.test(await text('#toast')), '그만두기', 20000);
  assert.equal((await outputs()).length, had);
  const total = [...ix.shots.values()].reduce((n, s) => n + s.length, 0);
  const m = await makeMovie('mp4-all', Math.round(total * 30));
  assert.equal(m.o.of ?? null, null);
  fs.copyFileSync(m.file, path.join(out, `harbour${tag}.mp4`));
  numbers[`MP4 전체(${total}초, ${Math.round(total * 30)}장)를 만들어 저장하기까지 ms`] = m.ms;
  numbers['MP4 를 만드는 동안 화면의 가장 긴 멈춤 ms(처음 2.5초)'] = m.worst;
  return `${m.size} 바이트, ${m.ms} ms, 화면의 가장 긴 멈춤 ${m.worst} ms`;
});

await check('좁은 화면과 어두운 테마', async () => {
  await b.press(`.cut[data-shot="${ids.cut3}"] .go`);
  await b.alone(700, 640);
  const seen = cutAt(ids.cut3, 0);
  await b.click(await findSpot(seen, jointAt(seen, ids.big, 'body'), front((t) => t.id === ids.big)));
  await until(async () => (await picked())?.length === 1, '고르기');
  const over = await b.frame(`(() => { const bad = []; const w = innerWidth; for (const q of ['#scene', '#cuts', '#time', '#talk', '#tools', '#time .clock', '#lanes']) { const r = document.querySelector(q).getBoundingClientRect(); if (r.left < 0 || r.right > w + 0.5) bad.push(q + ' ' + r.left + '..' + r.right); } const t = document.getElementById('time'); if (t.scrollWidth > t.clientWidth) bad.push('time ' + t.scrollWidth); if (document.documentElement.scrollWidth > w) bad.push('page'); const c = document.querySelector('#lanes').getBoundingClientRect(); if (c.width < 200) bad.push('lanes ' + c.width); const a = document.getElementById('talk').getBoundingClientRect(); const i = document.getElementById('tools').getBoundingClientRect(); if (a.right > i.left) bad.push('talk over tools'); return bad; })()`);
  assert.deepEqual(over, []);
  await away();
  await until(async () => !(await shown('#toast')), '알림이 사라짐');
  await b.photo(`screen-narrow${tag}.png`);
  await b.alone(S.w, S.h);
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await sleep(300);
  assert.equal(await b.frame(`getComputedStyle(document.body).backgroundColor`), 'rgb(25, 27, 30)');
  await b.photo(`screen-dark${tag}.png`);
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
});

await check('WebGL 을 잃었다가 돌아오면 까닭을 보이고 다시 그린다', async () => {
  await b.key('Escape', 'Escape');
  await away();
  const box = await sceneBox();
  const area = { x: box.x, y: box.y, w: box.w - 60, h: box.h };
  const before = await pixels(area);
  await b.frame(`(() => { window.__lose = document.getElementById('gl').getContext('webgl2').getExtension('WEBGL_lose_context'); window.__lose.loseContext(); return true; })()`);
  await until(async () => /The graphics card stopped/.test(await text('#card')), '까닭');
  assert.match(await text('#card'), /The monster reaches up and grabs the crane/);
  await sleep(200);
  await b.frame(`(() => { window.__lose.restoreContext(); return true; })()`);
  await until(async () => !(await shown('#card')), '돌아옴');
  await sleep(500);
  const after = await pixels(area);
  let far = 0;
  for (let i = 0; i < before.data.length; i += 4) if (Math.abs(before.data[i] - after.data[i]) > 8) far += 1;
  assert.ok(far < 50, `${far}픽셀이 다르다`);
});

await check('AI 가 새로 만든 모양이 사람의 화면에 나온다', async () => {
  await core.letGo();
  // 그래픽을 되찾은 뒤에 물체를 새로 만든다. 잃기 전의 것이 남아 있으면 지울 때 콘솔에 경고가 난다(마지막 확인이 본다)
  const green = [...ix.props.values()].find((p) => p.name === 'Green container')!.id;
  const made = await core.apply([{ op: 'model.add', as: '$buoy', input: { name: 'Buoy', code: "part('float', '#c0392b'); ball([0, .5, 0], [.5, .5, .5], 16, 12);" } }]);
  await core.apply([{ op: 'prop.add', input: { shape: 'model', model: made.ids.$buoy, name: 'Red buoy', position: [9, 1, 7], scale: 3 } }, { op: 'prop.set', input: { id: green, size: [6, 2.5, 2.4] } }], { done: true });
  await until(() => shown('[data-tool="export"]'), '커서가 돌아옴', 20000);
  await b.press('[data-tool="list"]');
  await until(async () => /Red buoy/.test(await text('#side')), '목록', 10000);
  await b.press('[data-tool="list"]');
  await away();
  await b.photo(`new-shape${tag}.png`);
  assert.equal(await shown('#problem'), false, await text('#problem'));
});

await check('컷 100개: 작은 그림을 만드는 동안 화면이 멈추지 않는다. 글만 있는 컷은 글을 보인다', async () => {
  await core.latest();
  await core.settle();
  const more = Array.from({ length: 88 }, (_, i) => ({ op: 'shot.add', input: i % 8 === 7 ? { name: `Idea ${i + 13}`, action: `Only words for cut ${i + 13}` } : { name: `Shot ${i + 13}`, action: 'More of the harbour', length: 1, camera: { from: [30 - (i % 11) * 3, 3 + (i % 7), 18 - (i % 5) * 3], target: [3, 4, 0], fov: 40 }, play: [i % 2 ? ids.grab : ids.roar] } }));
  for (let i = 0; i < more.length; i += 30) await core.apply(more.slice(i, i + 30));
  await until(async () => (await b.frame(`document.querySelectorAll('.cut').length`)) === 100, '컷 100개', 20000);
  const r = (await b.frame(`new Promise((resolve) => { let last = performance.now(); let worst = 0; const from = last; const step = (at) => { worst = Math.max(worst, at - last); last = at; if (!document.getElementById('cuts').hasAttribute('data-ready') && at - from < 50000) requestAnimationFrame(step); else resolve({ worst: Math.round(worst), ms: Math.round(at - from) }); }; requestAnimationFrame(step); })`)) as { worst: number; ms: number };
  assert.equal(await b.frame(`[...document.querySelectorAll('.cut')].filter((c) => c.dataset.drawn).length`), 89);
  assert.match(await b.frame(`document.querySelectorAll('.cut')[19].querySelector('.words').textContent`), /Only words for cut 20/);
  numbers['컷 100개의 작은 그림을 다 만들기까지 ms'] = r.ms;
  numbers['컷 100개의 작은 그림을 만드는 동안 가장 긴 멈춤 ms'] = r.worst;
  await b.press('.cut:nth-child(20) .go');
  await until(() => shown('#card'), '글만 있는 컷');
  assert.match(await text('#card'), /Idea 20/);
  await b.photo(`cuts-100${tag}.png`);
  return `${r.ms} ms, 가장 긴 멈춤 ${r.worst} ms`;
});

await check('화면의 오류와 CSP 위반이 없다', async () => {
  assert.deepEqual(b.problems, []);
});

await b.close();

await check('빈 작업을 보고 있을 때 AI 가 처음 만들면 바로 나온다', async () => {
  const empty = await openCore(`empty${tag}`, { empty: true });
  const c = await openBrowser(empty, { flags });
  try {
    await c.open();
    await c.alone(S.w, S.h);
    const words = await c.frame(`document.getElementById('card').textContent`);
    assert.match(words, /^Nothing is in the scene yet/);
    await c.photo(`empty${tag}.png`);
    const made = await empty.apply([
      { op: 'model.add', as: '$m', input: { name: 'Lamp', code: "part('post', '#556677'); tube([[0, 0, 0], [0, 1, 0], [0, 2, 0]], .12, 10); part('head', '#e0b040'); ball([0, 2.2, 0], [.4, .3, .4], 16, 10);" } },
      { op: 'character.add', as: '$c', input: { name: 'Walker', position: [1.5, 0, 0] } },
      { op: 'prop.add', input: { shape: 'model', model: '$m', name: 'Lamp', position: [0, 0, 0] } },
      { op: 'shot.add', input: { name: 'First', length: 2, camera: { from: [4, 2, 5], target: [0.7, 1.1, 0], fov: 40 } } },
    ], { done: true });
    await c.waitFor(async () => (await c.frame(`document.getElementById('scene').dataset.base`)) === made.revision && (await c.frame(`document.getElementById('cuts').hasAttribute('data-ready')`)), '첫 장면', 20000);
    await sleep(300);
    await c.photo(`first${tag}.png`);
    assert.equal(await c.frame(`document.getElementById('card').hidden`), true);
    assert.deepEqual(c.problems, []);
    assert.equal(await c.frame(`document.getElementById('problem').hidden`), true, await c.frame(`document.getElementById('problem').textContent`));
  } finally { await c.close(); await empty.close(); }
});

await check('WebGL 이 없는 브라우저: 까닭을 한 줄로 보이고, 컷과 글과 목록과 시간 막대는 그대로 쓴다', async () => {
  await core.apply([{ op: 'light.set', input: { ambient: 0.45 } }], { done: true });
  const c = await openBrowser(core, { flags: ['--disable-3d-apis'] });
  try {
    await c.open();
    await c.alone(S.w, S.h);
    const words = await c.frame(`document.getElementById('card').textContent`);
    assert.match(words, /3D pictures are off because this browser has no WebGL 2/);
    await c.press(`.cut[data-shot="${ids.cut3}"] .go`);
    assert.match(await c.frame(`document.getElementById('card').textContent`), /The monster reaches up and grabs the crane/);
    await c.press('[data-tool="list"]');
    await c.press(`#side [data-row="${ids.tower}"] .name`);
    await c.waitFor(async () => /Crane in cut 3/.test(await c.frame(`document.querySelector('#talk p')?.textContent ?? ''`)), '고르기');
    await c.press('[data-tool="export"]');
    await c.photo(`no-webgl${tag}.png`);
    assert.equal(await c.frame(`document.querySelector('[data-export="mp4-all"]').disabled`), true);
    assert.deepEqual(c.problems, []);
    return words;
  } finally { await c.close(); }
});

console.log('\n숫자');
for (const [k, v] of Object.entries(numbers)) console.log(`  ${k}: ${v}`);
const bad = results.filter((r) => !r[1]);
console.log(`\n${results.length - bad.length}/${results.length} 통과${bad.length ? `, 실패: ${bad.map((r) => r[0]).join(' / ')}` : ''}. 사진과 MP4: ${out}`);
await core.close();
setTimeout(() => process.exit(bad.length ? 1 : 0), 300);
