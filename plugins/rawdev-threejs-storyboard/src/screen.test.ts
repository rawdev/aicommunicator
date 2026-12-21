// 화면: 묶은 파일 하나의 규칙(바깥 주소, 저작권 표시, 모양을 만드는 코드가 없음)과 화면의 순수한 계산(시점, 고르기, 시간 막대, 작은 그림의 열쇠, 영상의 장면).
// 실제 브라우저로 눌러 보는 것은 check/screen.check.mts 다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { runner } from '../../../tests/conformance/helpers.ts';
import { TD, type Index, type MeshPart, type SceneBody, type Vec3, type World } from './draw.js';
import { pluginDir, storyboard } from './load.ts';
import { mp4Muxer, mp4Open } from './mp4.js';
import { drawSnap, harbour } from './scenes.ts';

type Any = any; // eslint-disable-line
/** 화면의 모듈은 타입 없는 JavaScript 라 이름으로 불러온다. */
const load = async (name: string): Promise<Any> => import(String(new URL(`../screen/${name}`, import.meta.url)));
const read = (file: string) => fs.readFileSync(path.join(pluginDir, file), 'utf8').replaceAll('\r\n', '\n');
const look = await load('look.js');
const pick = await load('pick.js');
const time = await load('time.js');
const thumb = await load('thumb.js');
const { buildPage } = await load('page.mjs');
const page: string = await buildPage(pluginDir);
const scripts = page.split('<script>').slice(1).map((s) => s.slice(0, s.indexOf('</script>')));

// 항구의 장면. 화면처럼 읽기의 json 과 모양 파일에서 읽은 점으로 만든다(main.js 의 readStored)
const h = await harbour(0, 12);
const { ids } = h;
const call = (method: string, args: unknown[]) => runner.call(storyboard, method as 'describe', args as []) as Any;
const snap = await drawSnap(h.w);
const body: SceneBody & Any = call('project', [snap, null, []]).json;
const meshes: Record<string, MeshPart[]> = Object.fromEntries(body.models.map((m: Any) => [m.id, TD.fileMesh((snap.files![m.file] as Any).text, m, true)!]));
const indexOf = (b: Any = body): Index & Any => Object.assign(TD.index(b, meshes), { rough: new Set() });
const ix = indexOf();
const cut3 = TD.worldAt(ix, { shot: ids.cut3, t: 0.8 });
const SIZE = { w: 1260, h: 571 };
const frame = look.fitFrame(SIZE.w, SIZE.h);
const placeIn = (camera: Any) => { const lens = look.lensFor(camera, frame); return (p: Vec3) => look.placeOn(lens, frame, p); };
const near = (a: readonly number[], b: readonly number[], eps = 1e-6) => { assert.equal(a.length, b.length); a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= eps, `${JSON.stringify(a)} 와 ${JSON.stringify(b)} 가 다르다`)); };
const order = [...ix.props.keys()];
const big = (joint: string, part: string | null = null) => ({ character: ids.big, joint, part });

test('화면 파일: 바깥 주소와 eval 이 없고, 맨 앞에 Three.js 의 저작권 표시가 있다', () => {
  const addresses = page.match(/\b(https?|wss?):\/\/[^\s"'`)]+/g) ?? [];
  // 이름 공간의 글 둘과, 화면이 만드는 HTML 파일에 넣을 Three.js 의 라이선스에 적힌 주소뿐이다. 화면은 이 주소를 열지 않는다
  assert.deepEqual([...new Set(addresses)].sort(), ['http://www.w3.org/1999/xhtml', 'http://www.w3.org/2000/svg', 'https://threejs.org']);
  assert.ok(!/\beval\s*\(|new Function|\bimport\s*\(|WebAssembly|XMLHttpRequest|\bfetch\s*\(|localStorage/.test(page), '샌드박스에서 되지 않는 것을 쓰지 않는다');
  assert.ok(!/@import|url\(|<link|<img|<iframe|\ssrc=/i.test(page.slice(0, page.indexOf('<script>'))), '다른 파일을 부르지 않는다');
  const first = /<!--([\s\S]*?)-->/.exec(page)!;
  assert.ok(first.index < 40, '파일의 첫 주석이다');
  const { version } = JSON.parse(read('node_modules/three/package.json'));
  for (const want of [`Three.js ${version}`, 'Copyright © 2010-2026 three.js authors', 'MIT License', 'THIRD_PARTY_LICENSES.txt']) assert.ok(first[1].includes(want), want);
  assert.ok(read('ui/THIRD_PARTY_LICENSES.txt').includes('Permission is hereby granted, free of charge'), '허가 글 전체가 있다');
});

test('화면 파일: 스크립트 둘이 온전하고, draw.js 는 원본과 같고, 모양을 만드는 코드는 없다', () => {
  assert.equal(scripts.length, 2);
  assert.equal(page.match(/<\/script/gi)!.length, 2);
  assert.ok(page.trimEnd().endsWith('</html>'), '끝까지 있다');
  for (const s of scripts) assert.doesNotThrow(() => new Function(s), '문법이 맞다');
  const source = read('src/draw.js');
  const own = source.slice(source.indexOf('// draw:begin'), source.indexOf('// draw:end') + '// draw:end'.length);
  assert.equal(scripts[1].split(own).length, 2, 'draw.js 의 글이 한 번 그대로 들어 있다');
  // shape.js 는 AI 의 코드를 돌리는 논리의 것이다. 화면에 들어가면 안 된다
  const shape = read('src/shape.js');
  assert.ok(shape.includes('buildShape') && shape.includes('SHAPE_LIMITS'), '찾는 이름이 아직 shape.js 에 있다');
  for (const word of ['buildShape', 'SHAPE_LIMITS', 'ShapeError', 'src/shape', 'src/logic', 'src/ops']) assert.ok(!page.includes(word), word);
});

test('화면 파일: 같은 소스면 같은 글이고, 작업의 글을 HTML 로 넣지 않으며, 기본 글은 영어다', async () => {
  assert.equal(await buildPage(pluginDir), page);
  for (const f of fs.readdirSync(path.join(pluginDir, 'screen')).filter((x) => x.endsWith('.js'))) {
    const code = read(`screen/${f}`);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser/.test(code), `${f}: 글 노드로만 넣는다`);
    // 전체 재생 버튼의 한국어 글만 언어 설정에 따라 표시한다
    const text = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{},(])\/\/.*$/gm, '$1');
    const english = f === 'bar.js'
      ? text.replaceAll("? '전체 재생' : 'Play all'", "'Play all'")
        .replaceAll("? '선택한 컷부터 마지막 컷까지 재생' : 'Play from the selected cut to the end'", "'Play from the selected cut to the end'")
      : text;
    assert.ok(!/[가-힣—·]/.test(english), `${f}: ${/.*[가-힣—·].*/.exec(english)?.[0]}`);
  }
  assert.ok(!/[가-힣—·]/.test(read('screen/page.html')), 'page.html');
  // 어두운 테마의 색은 다른 플러그인과 같은 이름이고 AI 의 강조색도 같다
  const css = read('screen/style.css');
  for (const want of ['prefers-color-scheme: dark', '--ai-show: #c2255c', '--ai-show: #f06595', '--accent: #1f6a8c', '--accent: #7cc0dd']) assert.ok(css.includes(want), want);
});

test('모양 파일 읽기(TD.fileMesh): 형식, 지문, 부분의 이름이 맞는 것만 쓰고, whole 이면 점의 지문까지 본다', () => {
  // 받은 작업의 모양 파일은 검사를 거치지 않았다. 화면과 HTML 의 보기는 whole 로 읽고, 맞지 않으면 상자로 그린다
  const m = body.models.find((x: Any) => x.id === ids.monster) as Any;
  const text = (snap.files![m.file] as Any).text as string;
  const edit = (change: (f: Any) => void) => { const f = JSON.parse(text); change(f); return f; };
  assert.deepEqual(TD.fileMesh(text, m, true), meshes[ids.monster]);
  assert.deepEqual(TD.fileMesh(JSON.parse(text), m, true), meshes[ids.monster], '풀어 둔 JSON(HTML 의 데이터 칸)도 읽는다');
  assert.equal(TD.meshFile(meshes[ids.monster], m.parts, m.digest), text, '만드는 것과 읽는 것이 맞물린다');
  for (const bad of ['{', 'null', JSON.stringify(edit((f) => { f.format = 'x'; })), JSON.stringify(edit((f) => { f.digest = '0000000000000000'; })), JSON.stringify(edit((f) => { f.parts[1].name = 'jaw'; })), JSON.stringify(edit((f) => { f.parts.pop(); })), JSON.stringify(edit((f) => { f.parts[0].v = 3; }))]) assert.equal(TD.fileMesh(bad, m, true), null, bad.slice(0, 60));
  // 점을 바꾸고 파일 안의 지문은 그대로 두면 whole 일 때만 막는다(논리의 그림은 지문을 다시 재지 않는다)
  const swapped = edit((f) => { f.parts[0].v = f.parts[1].v; });
  assert.ok(TD.fileMesh(swapped, m, false));
  assert.equal(TD.fileMesh(swapped, m, true), null);
});

test('시점: 16:9 의 틀, 점과 광선은 서로 반대, 끌기와 휠', () => {
  near([frame.w / frame.h, frame.h, frame.x], [16 / 9, SIZE.h, (SIZE.w - SIZE.h * 16 / 9) / 2], 1e-9);
  assert.deepEqual(look.fitFrame(700, 600).x, 0);
  const { camera } = cut3;
  const place = placeIn(camera);
  for (const p of [[2.9, 5.9, 0.6], [-4, 2, 3], [10, 0, 4]] as Vec3[]) {
    const v = place(p);
    const ray = look.rayAt(camera, frame, v[0], v[1]);
    near(TD.add(ray.o, TD.mulS(ray.d, TD.len(TD.sub(p, ray.o)))), p, 1e-6);
  }
  // 보는 곳은 틀의 가운데다
  near(place(camera.target as Vec3).slice(0, 2), [SIZE.w / 2, SIZE.h / 2], 1e-6);
  // 옆으로 끌면 보는 곳의 깊이에 있는 것이 손을 따라온다
  const moved = placeIn(look.pan(camera, frame, 30, -12))(camera.target);
  near(moved.slice(0, 2), [SIZE.w / 2 + 30, SIZE.h / 2 - 12], 1e-6);
  // 휠: 가리킨 곳(보는 곳의 깊이)은 그 픽셀에 머물고 거리만 준다
  const ray = look.rayAt(camera, frame, 900, 120);
  const f = TD.cameraFrame(camera);
  const at = TD.add(ray.o, TD.mulS(ray.d, camera.distance / TD.dot(ray.d, f.forward)));
  const closer = look.zoomAt(camera, frame, 0.5, 900, 120);
  near([closer.distance], [camera.distance / 2], 1e-9);
  near(placeIn(closer)(at).slice(0, 2), [900, 120], 1e-6);
  // 돌리기: 오른쪽으로 끌면 장면이 오른쪽으로 돌고, 위아래는 90도에서 멈춘다
  const turned = look.orbit(camera, 100, 0);
  assert.ok(placeIn(turned)(TD.add(camera.target, TD.mulS(f.forward, -3)))[0] > SIZE.w / 2, '앞에 있는 것이 오른쪽으로 간다');
  assert.equal(look.orbit(camera, 0, 1e6).pitch, 90);
  assert.deepEqual([turned.target, turned.distance], [camera.target, camera.distance]);
});

test('시점: 물체에 맞추기, 넓은 바다를 뺀 처음 시점, AI 에게 알리는 시점', () => {
  const inside = (camera: Any, points: Vec3[]) => points.every((p) => { const v = placeIn(camera)(p); return v && v[0] >= frame.x && v[0] <= frame.x + frame.w && v[1] >= frame.y && v[1] <= frame.y + frame.h; });
  const points = TD.hullPoints(ix, cut3, ids.big);
  for (const base of [cut3.camera, { ...TD.DEFAULT_CAMERA, roll: 0 }, { ...TD.DEFAULT_CAMERA, roll: 0, projection: 'orthographic' }]) assert.ok(inside(look.fitPoints(base, points), points), JSON.stringify(base));
  // 400m 바다에 맞추면 괴수가 점이 된다. 화면은 바다를 빼고 맞춘다
  const rest = TD.worldAt(ix, null);
  const home = look.homeCamera(ix, rest);
  assert.ok(home.distance < 80 && inside(home, TD.hullPoints(ix, rest, ids.big)), `거리 ${home.distance}`);
  assert.ok(look.presetOf(ix, rest, 'front').distance < TD.presetCamera(ix, rest, 'front').distance / 5, '바다를 뺀다');
  // AI 가 정한 시점이 있으면 그대로다
  const set = indexOf({ ...body, camera: { ...TD.DEFAULT_CAMERA, yaw: 12 } });
  near([look.homeCamera(set, rest).yaw, look.homeCamera(set, rest).distance], [12, TD.DEFAULT_CAMERA.distance]);
  // 자유 시점에서는 사람이 틀 밖까지 본다. 알리는 시야각으로 그린 16:9 의 그림에는 칸의 구석까지 들어 있다
  const seen = look.seenCamera(cut3.camera, frame, SIZE.w, SIZE.h, true);
  assert.equal(look.seenCamera(cut3.camera, frame, SIZE.w, SIZE.h, false).fov, cut3.camera.fov);
  const lens = TD.lensOf(seen, 1600, 900);
  for (const [x, y] of [[0, 0], [SIZE.w, 0], [0, SIZE.h], [SIZE.w, SIZE.h]]) {
    const ray = look.rayAt(cut3.camera, frame, x, y);
    const v = TD.project(lens, TD.add(ray.o, TD.mulS(ray.d, 20)))!;
    assert.ok(v[0] >= -2 && v[0] <= 1602 && v[1] >= -2 && v[1] <= 902, JSON.stringify(v));
  }
});

test('고르기: 누른 점의 면에서 관절과 부분과 소품을 찾는다', () => {
  const places = pick.newPlaces();
  const place = placeIn(cut3.camera);
  const hits = (p: Vec3) => { const v = place(p); return pick.hitsAt(ix, cut3, places, look.rayAt(cut3.camera, frame, v[0], v[1])); };
  // 왼쪽 앞발의 발톱: 그 부분의 삼각형 하나의 가운데를 누른다
  const claws = TD.bodyParts(ix, ids.big).find((p) => p.name === 'leftClaws')!;
  const pos = TD.placePoints(claws, cut3.characters.get(ids.big)!.S, cut3.characters.get(ids.big)!.base);
  const tip = [0, 1, 2].map((k) => (pos[claws.idx[60] * 3 + k] + pos[claws.idx[61] * 3 + k] + pos[claws.idx[62] * 3 + k]) / 3) as Vec3;
  const got = hits(tip);
  const mine = got.find((x: Any) => pick.keyOf(x.item) === `${ids.big}/leftHand`);
  assert.ok(mine, JSON.stringify(got.map((x: Any) => x.item)));
  // 가까운 차례이고, 하나는 한 번만 나온다. 점은 광선 위에 있다
  assert.deepEqual(got.map((x: Any) => x.t), got.map((x: Any) => x.t).sort((a: number, b: number) => a - b));
  assert.equal(new Set(got.map((x: Any) => pick.keyOf(x.item))).size, got.length);
  assert.ok(TD.len(TD.sub(mine.at, tip)) < 1.5, '누른 곳은 발톱 근처의 실제 위치다');
  // 크레인의 탑은 소품이고 부분의 이름이 함께 온다. 컨테이너는 부분이 없다
  assert.deepEqual(hits([7.6, 5.2, 3.15])[0].item, { prop: ids.tower, part: 'tower' });
  const box = order.find((id) => ix.props.get(id)!.name === 'Green container')!;
  assert.deepEqual(hits([13.2, 1.2, 4.4])[0].item, { prop: box, part: null });
  // 누른 곳은 그 물체의 앞면이다(뒷면이 아니다). 컨테이너마다 가운데를 향해 누르면 가운데보다 앞에서 만난다
  const { eye } = TD.cameraFrame(cut3.camera);
  for (const id of order.filter((x) => ix.props.get(x)!.name.endsWith('container'))) {
    const b = TD.boundsOf(ix, cut3, id)!;
    const center: Vec3 = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
    const front = pick.hitsAt(ix, cut3, places, { o: eye, d: TD.unit(TD.sub(center, eye)) }).find((x: Any) => x.item.prop === id);
    assert.ok(TD.len(TD.sub(front.at, eye)) < TD.len(TD.sub(center, eye)) - 0.5, `${id} 의 앞면`);
  }
  // 사람 모양에는 부분의 이름이 없다
  const head = TD.jointPos(ix, cut3, ids.man, 'head')!;
  assert.deepEqual(hits([head[0], head[1] + 0.1, head[2]])[0].item, { character: ids.man, joint: 'head', part: null });
  // 감춘 것은 누르지 못한다
  const gone = { ...cut3, hidden: new Set([ids.big]) } as World;
  const v = place(tip);
  assert.ok(pick.hitsAt(ix, gone, pick.newPlaces(), look.rayAt(cut3.camera, frame, v[0], v[1])).every((x: Any) => x.item.character !== ids.big), '감춘 괴수는 나오지 않는다');
  // 하늘을 누르면 아무것도 없다
  assert.deepEqual(pick.hitsAt(ix, cut3, places, look.rayAt(cut3.camera, frame, 200, 20)), []);
});

test('고르기: Alt 는 지금 고른 것 바로 뒤의 것이고, 끝에서 맨 앞으로 돌아온다', () => {
  const list = ['a', 'b', 'c'].map((prop, t) => ({ item: { prop, part: null }, t }));
  assert.equal(pick.behind(list, null).item.prop, 'b');
  assert.equal(pick.behind(list, { prop: 'a' }).item.prop, 'b');
  assert.equal(pick.behind(list, { prop: 'c' }).item.prop, 'a');
  assert.equal(pick.behind(list, { prop: 'z' }).item.prop, 'b');
  assert.equal(pick.behind(list.slice(0, 1), { prop: 'a' }).item.prop, 'a');
  assert.equal(pick.behind([], null), null);
});

test('고르는 규칙: 그냥, Ctrl, 뼈를 따라가는 Shift, 소품의 차례, 기준', () => {
  const run = (from: Any, steps: Array<[Any, string]>) => steps.reduce((p, [item, how]) => pick.pickOne(ix, p, item, how, order), from);
  const names = (p: Any) => p.items.map(pick.keyOf).map((k: string) => k.replace(`${ids.big}/`, ''));
  const none = pick.emptyPick();
  // 그냥 누르면 그것 하나만 남고, 다시 눌러도 꺼지지 않는다
  assert.deepEqual(names(run(none, [[big('head'), 'one'], [big('tail1'), 'one'], [big('tail1'), 'one']])), ['tail1']);
  // Ctrl 은 더하거나 뺀다. 더한 것이 기준이 된다
  const two = run(none, [[big('head'), 'one'], [big('leftShoulder'), 'toggle']]);
  assert.deepEqual([names(two), two.base.joint], [['head', 'leftShoulder'], 'leftShoulder']);
  assert.deepEqual(names(run(two, [[big('head'), 'toggle']])), ['leftShoulder']);
  // Shift: 어깨에서 손까지 뼈를 따라 모두. 거꾸로 눌러도 같다
  const arm = run(two, [[big('leftHand', 'leftClaws'), 'span']]);
  assert.deepEqual(names(arm), ['head', 'leftShoulder', 'leftElbow', 'leftHand']);
  assert.equal(arm.items[3].part, 'leftClaws');
  assert.deepEqual(names(run(none, [[big('leftHand'), 'one'], [big('body'), 'span']])).sort(), ['body', 'leftElbow', 'leftHand', 'leftShoulder']);
  // 같은 기준에서 다시 Shift 를 누르면 사이가 새로 바뀌고, Ctrl 로 고른 head 는 남는다
  assert.deepEqual(names(run(arm, [[big('leftElbow'), 'span']])), ['head', 'leftShoulder', 'leftElbow']);
  // 다른 갈래면 그 관절 하나만 더한다
  assert.deepEqual(names(run(none, [[big('leftHand'), 'one'], [big('rightHand'), 'span']])), ['leftHand', 'rightHand']);
  // 다른 캐릭터나 소품으로 건너도 그것 하나만 더한다
  assert.deepEqual(names(run(none, [[big('leftHand'), 'one'], [{ prop: order[0], part: null }, 'span']])), ['leftHand', order[0]]);
  // 소품은 목록의 차례다
  const props = run(none, [[{ prop: order[5], part: null }, 'one'], [{ prop: order[2], part: null }, 'span']]);
  assert.deepEqual(names(props).sort(), order.slice(2, 6).sort());
  // 기준이 없으면 그냥 누른 것과 같다
  assert.deepEqual(names(run(none, [[big('head'), 'span']])), ['head']);
  // 다시 읽은 뒤에는 있는 것만 남는다
  const less = indexOf({ ...body, characters: body.characters.filter((c: Any) => c.id !== ids.man) });
  const kept = pick.keepPick(less, run(none, [[{ character: ids.man, joint: 'head', part: null }, 'one'], [big('head'), 'toggle'], [{ prop: ids.tower, part: 'old' }, 'toggle']]));
  assert.deepEqual([names(kept.pick), kept.gone, kept.pick.items[1].part], [['head', ids.tower], 1, null]);
});

test('보내는 내용: 논리의 describeSelection 이 그대로 읽는다', () => {
  const items = [big('leftHand', 'leftClaws'), { prop: ids.tower, part: 'tower' }];
  const { payload, records } = pick.payloadOf({
    pick: { items, base: null, span: [] }, watch: { shot: ids.cut3 }, now: 0.8, playing: false, range: [0.5, 1.2], keys: time.keysToSend(ix, { shot: ids.cut3 }, items, [{ row: 'motion', t: 1.2 }, { row: 'camera', t: 0 }, { row: 'motion', t: 0 }]),
    view: { camera: look.seenCamera(cut3.camera, frame, SIZE.w, SIZE.h, false) }, point: { character: ids.big, joint: 'leftHand', at: [1.23456, 2, 3] },
  });
  assert.deepEqual(payload.joints, [{ character: ids.big, joint: 'leftHand' }]);
  assert.deepEqual(payload.parts, [{ record: ids.big, part: 'leftClaws' }, { record: ids.tower, part: 'tower' }]);
  assert.deepEqual([payload.shot, payload.clip, payload.pose, payload.at, payload.playing, payload.range], [ids.cut3, null, null, 0.8, false, [0.5, 1.2]]);
  assert.deepEqual(records, [ids.big, ids.tower, ids.cut3]);
  const told = call('describeSelection', [snap, { selection: JSON.parse(JSON.stringify(payload)), redrawn: null, current: 'h1' }]);
  for (const want of [/leftHand/, /leftClaws/, /at cut s3 .* t 0\.8 of 2 s \(paused\), range 0\.5\.\.1\.2, keys 0,? ?1\.2/, /Last click: on c1 leftHand/]) assert.match(told.text, want);
  // 그 글이 적어 준 보기로 AI 가 그림을 그린다. 컷의 카메라로 본 것이면 화면과 같은 시점이다
  const view = JSON.parse(/with the view (\{.*\})/.exec(told.text)![1]);
  assert.equal(call('renderOutput', [snap, { format: 'svg', revision: 'h1', view }]).ok, true);
  // 부분과 이름: 관절 하나를 따르는 부분은 부분의 이름만, 여럿을 따르면 관절도 적는다
  assert.deepEqual([pick.fullName(ix, items[0]), pick.fullName(ix, big('leftElbow', 'leftArm')), pick.fullName(ix, big('rightHip')), pick.fullName(ix, items[1])], ['Monster, left claws', 'Monster, left arm at the left elbow', 'Monster, right hip', 'Crane, tower']);
  // 200개가 넘는 관절을 골라도 논리가 받는 만큼만 보낸다
  const many = pick.payloadOf({ pick: { items: Array.from({ length: 300 }, (_, i) => ({ character: 'c1', joint: `j${i}`, part: null })) }, watch: null, now: 0, playing: false, range: null, keys: [], view: payload.view, point: null });
  assert.equal(many.payload.joints.length, 200);
});

test('시간 막대: 줄과 키, 프레임, 키 고르기', () => {
  const watch = { shot: ids.cut3 };
  const rows = time.rowsOf(ix, watch, [big('leftShoulder')]);
  assert.deepEqual(rows.map((r: Any) => [r.id, r.name, r.picked, r.keys]), [['camera', 'Camera', false, [0]], ['motion', 'Monster, left shoulder', true, [0, 1.2, 2]]]);
  assert.deepEqual(time.rowsOf(ix, { shot: ids.cut7 }, []).map((r: Any) => r.keys), [[0, 1.5], [0, 1.5]]);
  assert.deepEqual(time.rowsOf(ix, watch, [big('jaw'), big('head')])[1].name, '2 picked');
  assert.deepEqual(time.rowsOf(ix, { pose: ids.grab }, []), []);
  assert.equal(time.rowsOf(ix, { clip: ids.attack }, []).length, 1);
  // 클립을 중간부터 보이는 컷의 키는 그만큼 당겨지고, 앞의 것은 없다
  const later = indexOf({ ...body, shots: body.shots.map((s: Any) => (s.id === ids.cut3 ? { ...s, play: [{ clip: ids.attack, from: 1 }] } : s)) });
  assert.deepEqual(time.rowsOf(later, watch, [])[1].keys, [0.2, 1]);
  // 프레임에 맞추고, 끝은 프레임이 아니어도 닿는다
  assert.deepEqual([time.snap(0.81, 30, 2), time.snap(1.234, 30, 1.2345), time.step(0.8, 1, 30, 2), time.step(0.8, -1, 30, 2), time.step(2, 1, 30, 2), time.step(0, -1, 30, 2), time.step(1.2345, -1, 30, 1.2345)], [0.8, 1.2345, 0.8333, 0.7667, 2, 0, 1.2333]);
  // 키 고르기: 그냥, Ctrl, 시간 차례의 Shift
  const k = (row: string, t: number) => ({ row, t });
  const run = (steps: Array<[Any, string]>) => steps.reduce((p, [key, how]) => time.pickKey(p, key, how, rows), time.emptyKeys());
  assert.deepEqual(run([[k('motion', 0), 'one'], [k('motion', 2), 'span']]).list.map((x: Any) => x.t), [0, 1.2, 2]);
  assert.deepEqual(run([[k('motion', 0), 'one'], [k('motion', 2), 'span'], [k('motion', 1.2), 'span']]).list.map((x: Any) => x.t), [0, 1.2]);
  assert.deepEqual(run([[k('camera', 0), 'one'], [k('motion', 2), 'toggle'], [k('camera', 0), 'toggle']]).list, [k('motion', 2)]);
  assert.deepEqual(time.keepKeys(ix, watch, { list: [k('camera', 0), k('motion', 1.3)], base: k('motion', 1.3), span: [] }), { list: [k('camera', 0)], base: null, span: [] });
});

/** 화면이 보내는 그대로 논리에 주어 AI 가 읽을 글을 받는다. */
const tellOf = (what: Any) => call('describeSelection', [snap, { selection: JSON.parse(JSON.stringify(pick.payloadOf({ pick: pick.emptyPick(), now: 0, playing: false, range: null, keys: [], view: { camera: look.seenCamera(cut3.camera, frame, SIZE.w, SIZE.h, false) }, point: null, ...what }).payload)), redrawn: null, current: 'h1' }]).text as string;
/** 글에 적힌 조작들 [{ op, input }]. */
const stepsIn = (text: string): Array<{ op: string; input: Any }> => [...text.matchAll(/(key\.set|shot\.set) (\{"(?:clip|id)".*\})/g)].map((m) => ({ op: m[1], input: JSON.parse(m[2]) }));
/** 조작을 한 뒤의 record. 바꾼 것만 든다. */
const planned = (op: string, input: Any) => { const r = call('plan', [snap, { op, input }, { tempNames: [], stepIndex: 0 }]); assert.equal(r.error, undefined, r.summary); return Object.fromEntries(r.changes.map((c: Any) => [c.id, c.after])) as Any; };

test('고른 키: 카메라인지 누구의 어느 클립인지가 함께 가고, 글에 적힌 조작이 그 키 하나를 그대로 쓴다', () => {
  const watch = { shot: ids.cut3 };
  const [shoulder, hip] = [big('leftShoulder'), big('leftHip')];
  const k = (row: string, t: number, more: Any = {}): Any => ({ row, t, ...more });
  // 고른 것의 키는 picked, 고른 것이 없으면 그 시각의 모두다
  assert.deepEqual(time.keysToSend(ix, watch, [shoulder], [k('motion', 1.2), k('camera', 0), k('motion', 0)]), [{ camera: true, at: [0] }, { clip: ids.attack, who: 'picked', at: [0, 1.2], t: [0, 1.2] }]);
  assert.deepEqual(time.keysToSend(ix, watch, [], [k('motion', 2)]), [{ clip: ids.attack, who: 'all', at: [2], t: [2] }]);
  // 키를 고른 뒤 장면에서 다른 것을 고르면, 새 줄에도 그 시각의 키가 보이면 새것의 키이고 보이지 않으면 앞의 것의 키로 남는다
  const held = time.ownKeys(ix, watch, [shoulder], [k('motion', 1.2)]);
  assert.deepEqual(held, [k('motion', 1.2, { of: [{ character: ids.big, joint: 'leftShoulder' }] })]);
  assert.deepEqual(time.keysToSend(ix, watch, [hip], held)[0].who, time.rowsOf(ix, watch, [hip])[1].keys.includes(1.2) ? 'picked' : held[0].of);
  assert.deepEqual(time.keysToSend(ix, watch, [{ prop: ids.tower, part: null }], held), [{ clip: ids.attack, who: [{ character: ids.big, joint: 'leftShoulder' }], at: [1.2], t: [1.2] }]);
  // 클립을 중간부터 보이는 컷: 막대의 시각과 클립의 시각이 다르다
  const later = indexOf({ ...body, shots: body.shots.map((s: Any) => (s.id === ids.cut3 ? { ...s, play: [{ clip: ids.attack, from: 1 }] } : s)) });
  assert.deepEqual(time.keysToSend(later, watch, [shoulder], [k('motion', 0.2)]), [{ clip: ids.attack, who: 'picked', at: [0.2], t: [1.2] }]);

  // 관절의 키: 글에서 꺼낸 조작의 값만 바꾸면 그 트랙의 그 키만 바뀐다
  const text = tellOf({ pick: { items: [shoulder], base: null, span: [] }, watch, now: 1.2, keys: time.keysToSend(ix, watch, [shoulder], [k('motion', 1.2)]) });
  const [step] = stepsIn(text);
  const track = ix.clips.get(ids.attack)!.tracks.find((t: Any) => t.target.joint === 'leftShoulder')!;
  assert.deepEqual(step, { op: 'key.set', input: { clip: ids.attack, t: 1.2, character: ids.big, joints: { leftShoulder: track.keys[1].slice(1, 4) } } });
  const changed = planned(step.op, { ...step.input, joints: { leftShoulder: [1, 2, 3] } });
  assert.deepEqual(Object.keys(changed), [track.id]);
  assert.deepEqual(changed[track.id].keys, [track.keys[0], [1.2, 1, 2, 3, ...track.keys[1].slice(4)], track.keys[2]]);
  assert.match(text, /key\.move \{ clip, t, to \}/);
  assert.equal(Object.keys(planned('key.move', { clip: ids.attack, t: 1.2, to: 1.5, character: ids.big, joints: ['leftShoulder'] })).length, 1);
  // 몸 전체를 옮기는 키와 두 사람의 키: 캐릭터마다 조작 하나이고, 많으면 나머지의 수를 적는다
  const all = tellOf({ watch: { clip: ids.run }, keys: time.keysToSend(ix, { clip: ids.run }, [], [k('all', 1.5)]) });
  assert.deepEqual(stepsIn(all)[0].input.character, ids.man);
  assert.match(all, /more keys of k2 at 1\.5\. Read the scope k2/);
  const root = tellOf({ watch: { clip: ids.run }, pick: { items: [{ character: ids.man, joint: 'hips', part: null }], base: null, span: [] }, keys: time.keysToSend(ix, { clip: ids.run }, [{ character: ids.man, joint: 'hips', part: null }], [k('motion', 1.5)]) });
  assert.deepEqual(stepsIn(root)[0].input.root, { position: [0, 0, -5] });
  for (const s of [...stepsIn(all), ...stepsIn(root)]) planned(s.op, { ...s.input, ease: 'step' });
  // 카메라의 키
  const camera = stepsIn(tellOf({ watch, keys: time.keysToSend(ix, watch, [], [k('camera', 0)]) }))[0];
  const was = ix.shots.get(ids.cut3)!.camera[0];
  assert.deepEqual(camera, { op: 'shot.set', input: { id: ids.cut3, camera: { t: 0, target: was.target, yaw: was.yaw, pitch: was.pitch, distance: was.distance, fov: was.fov, roll: was.roll } } });
  assert.deepEqual(planned('shot.set', { ...camera.input, camera: { ...camera.input.camera, yaw: 12 } })[ids.cut3].camera, [{ ...was, yaw: 12 }]);
});

test('사람이 돌린 시점: 글에 적힌 shot.set 을 그대로 하면 컷의 카메라로 본 구도가 사람이 보던 것과 같다', () => {
  // 컷의 카메라에서 돌리고 옆으로 옮기고 다가간다. 기울어진 카메라에서 시작해 정면으로 되돌린 것도 본다
  const turned = look.zoomAt(look.pan(look.orbit(cut3.camera, 130, -40), frame, 60, 25), frame, 0.8, 500, 300);
  for (const [free, t, id] of [[turned, 0.8, ids.cut3], [{ ...turned, roll: 0 }, 0, ids.cut3]] as const) {
    const text = tellOf({ watch: { shot: id }, now: t, view: { camera: look.seenCamera(free, frame, SIZE.w, SIZE.h, true), cutFov: TD.rnd(free.fov, 2) } });
    const [step] = stepsIn(text);
    assert.equal(step.op, 'shot.set');
    assert.equal(step.input.camera.roll, 0, '기울임은 0 이어도 적는다. 적지 않으면 컷의 옛 값이 남는다');
    const shots = body.shots.map((s: Any) => (s.id === id ? { ...s, ...planned(step.op, step.input)[id] } : s));
    const camera = TD.worldAt(indexOf({ ...body, shots }), { shot: id, t }).camera;
    // 화면의 같은 틀에 놓은 점들의 자리가 1픽셀 안에서 같다
    const [a, b] = [placeIn(free), placeIn(camera)];
    for (const p of [[2.9, 5.9, 0.6], [0, 0, 0], [8, 2, 4], [-4, 9, -3]] as Vec3[]) near(a(p).slice(0, 2), b(p).slice(0, 2), 1);
    // 그림을 다시 그리는 시야각은 화면 전체를 담게 더 넓다. 컷에 넣는 값과 섞이면 구도가 달라진다
    assert.ok(look.seenCamera(free, frame, SIZE.w, SIZE.h, true).fov >= step.input.camera.fov);
  }
  // 움직이는 카메라면 그 순간의 키 하나만 바꾸고, 그렇다고 알린다
  const two = structuredClone(snap) as Any;
  two.records[ids.cut3].content.camera.push({ ...two.records[ids.cut3].content.camera[0], t: 2, yaw: 80 });
  const said = call('describeSelection', [two, { selection: { shot: ids.cut3, at: 1.5, view: { camera: look.seenCamera(turned, frame, SIZE.w, SIZE.h, true), cutFov: 40 } } }]).text;
  assert.equal(stepsIn(said)[0].input.camera.t, 1.5);
  assert.match(said, /The camera of this cut moves \(keys at 0, 2\), so this changes or adds only the key at that t/);
  // 컷을 보지 않았거나 컷의 카메라로 보고 있었으면 다르다
  assert.match(tellOf({ watch: { clip: ids.attack }, view: { camera: look.seenCamera(turned, frame, SIZE.w, SIZE.h, true), cutFov: 40 } }), /give shot\.set or shot\.add "camera":\{"target"/);
  assert.doesNotMatch(tellOf({ watch: { shot: ids.cut3 } }), /turned this view by hand/);
});

test('BVH 로 만들 것: 고른 캐릭터와 지금 보는 클립에서 정하고, 못 정하면 할 일을 알린다', () => {
  const m = (watch: Any, items: Any[] = []) => time.motionOf(ix, watch, items);
  const man = { character: ids.man, joint: 'head', part: null };
  assert.deepEqual(m({ shot: ids.cut3 }), { character: ids.big, clip: ids.attack });
  assert.deepEqual(m({ clip: ids.run }, [man]), { character: ids.man, clip: ids.run });
  // 지금 보는 것이 그 캐릭터를 움직이지 않아도 움직이는 클립이 하나뿐이면 그것이다
  assert.deepEqual(m({ shot: ids.cut3 }, [man]), { character: ids.man, clip: ids.run });
  assert.match(m({ shot: ids.cut7 }).why, /Pick one of the characters that move here/);
  assert.match(m({ shot: ids.cut1 }).why, /Open a cut or a clip that moves a character/);
  assert.match(m({ shot: ids.cut7 }, [man, big('head')]).why, /holds one character/);
  const twice = indexOf({ ...body, clips: [...body.clips, { ...body.clips.find((c: Any) => c.id === ids.run), id: 'k9', name: 'Again' }] });
  assert.match(time.motionOf(twice, { shot: ids.cut3 }, [man]).why, /moves in 2 clips\. Open a cut or a clip that moves it/);
  assert.match(time.motionOf(indexOf({ ...body, clips: [], shots: [] }), null, [man]).why, /No clip moves Orange worker yet/);
});

test('재생과 영상: 컷의 끝에서 멈추거나 다음 컷으로 넘어가고, 전체 길이가 어긋나지 않는다', () => {
  assert.deepEqual(time.advance(ix, { shot: ids.cut2 }, 1.4, 0.2, false), { watch: { shot: ids.cut2 }, now: 1.5, playing: false });
  const on = time.advance(ix, { shot: ids.cut2 }, 1.4, 0.2, true);
  assert.deepEqual([on.watch, on.playing], [{ shot: ids.cut3 }, true]);
  near([on.now], [0.1]);
  assert.deepEqual(time.advance(ix, { shot: ids.cut12 }, 2.9, 5, true).playing, false);
  near([time.advance(ix, { clip: ids.run }, 1.4, 0.2, false).now], [0.1]);
  const shots = [...ix.shots.values()];
  const frames = time.movieFrames(shots);
  assert.equal(frames.length, Math.round(shots.reduce((n, s) => n + s.length, 0) * 30));
  assert.equal(frames.filter((f: Any) => f.first).length, 12);
  assert.ok(frames.every((f: Any) => f.t >= 0 && f.t <= ix.shots.get(f.shot)!.length), '컷 안의 시각이다');
  // 프레임에 맞지 않는 길이 셋을 이어도 반올림이 쌓이지 않는다
  assert.equal(time.movieFrames([1, 2, 3].map((i) => ({ id: `x${i}`, length: 1.01 }))).length, 91);
});

test('작은 그림: 그 컷에 보이는 것이 바뀔 때만 열쇠가 바뀐다', () => {
  const key = (b: Any, id: string) => thumb.firstMoment(indexOf(b), id).key;
  const change = (list: string, id: string, v: object) => ({ ...body, [list]: body[list].map((r: Any) => (r.id === id ? { ...r, ...v } : r)) });
  const before = key(body, ids.cut4);
  assert.equal(key(structuredClone(body), ids.cut4), before);
  // 네 번째 컷은 괴수의 얼굴 가까이라 부두의 사람은 보이지 않는다
  assert.equal(key(change('characters', ids.man, { color: '#000000' }), ids.cut4), before);
  assert.notEqual(key(change('characters', ids.man, { color: '#000000' }), ids.cut2), key(body, ids.cut2));
  assert.notEqual(key(change('characters', ids.big, { color: '#000000' }), ids.cut4), before);
  assert.notEqual(key(change('poses', ids.roar, { root: [0, 0.2, 0] }), ids.cut4), before);
  assert.notEqual(key({ ...body, light: { ...body.light, yaw: body.light.yaw + 5 } }, ids.cut4), before);
  // 이름과 글은 그림과 상관없다
  assert.equal(key(change('shots', ids.cut4, { name: 'Other', action: 'Other words' }), ids.cut4), before);
  assert.deepEqual([thumb.isTextOnly({ play: [], camera: [] }), thumb.isTextOnly(ix.shots.get(ids.cut1))], [true, false]);
});

test('thumbnail keys follow the visible linked GLB files, transforms and loading fallback', () => {
  const prop = { id: 'pr710', name: 'Test prop', shape: 'box', size: [2, 2, 2], position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#eeeeee', parent: null, attach: null, hidden: false };
  const shot = (id: string, x: number, hide: string[] = []) => ({ id, name: id, length: 1, play: [], hide, camera: [{ t: 0, target: [x, 0, 0], distance: 12, yaw: 0, pitch: 0, fov: 45, roll: 0 }] });
  const shots = [shot('near', 0), shot('far', 80), shot('hidden', 0, [prop.id])];
  const ids = ['file-1', 'file-2', 'file-3'];
  const [first, second, replacement] = ids;
  type Link = { file: string; offset?: number[]; scale?: number };
  const keys = (glb?: Link[], loaded = ids) => {
    const state = indexOf({ ...body, characters: [], props: [{ ...prop, ...(glb ? { glb } : {}) }], shots, scene: { ...body.scene, shots: shots.map((s) => s.id) } });
    state.linkedGlb = new Map(loaded.map((file) => [file, { bounds: [-1, -1, -1, 1, 1, 1] }]));
    return shots.map((s) => thumb.firstMoment(state, s.id).key);
  };
  const base = keys();
  const files = [{ file: first }, { file: second }];
  assert.deepEqual(keys(files, [first]), base);
  const linked = keys(files);
  assert.notEqual(linked[0], base[0]);
  assert.deepEqual(linked.slice(1), base.slice(1));
  assert.deepEqual(keys(files, [first]), base, 'losing a file returns to the old prop');
  for (const change of [[{ file: replacement }, files[1]], [{ ...files[0], scale: .5 }, files[1]], [{ ...files[0], offset: [1, 0, 0] }, files[1]]]) {
    const changed = keys(change);
    assert.notEqual(changed[0], linked[0]);
    assert.deepEqual(changed.slice(1), linked.slice(1));
  }
  assert.deepEqual(keys(files.map((link) => ({ ...link, scale: 1, offset: [0, 0, 0] }))), linked);
  const moved = keys(files.map((link) => ({ ...link, offset: [80, 0, 0] })));
  assert.notEqual(moved[0], linked[0]);
  assert.notEqual(moved[1], base[1], 'the GLB can enter a cut even when its proxy is out of frame');
  assert.equal(moved[2], base[2]);
  assert.deepEqual(keys(), base, 'unlinking restores the original thumbnail');
});

test('mp4 를 묶는 코드: 비디오 플러그인의 것을 옮긴 사본이 만든 파일을 다시 연다', async () => {
  const mux = mp4Muxer({ video: { width: 1280, height: 720, fps: 30 }, audio: null });
  mux.setVideoConfig(Uint8Array.from([1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x1f, 1, 0, 2, 0x68, 0xee]));
  for (let k = 0; k < 3; k += 1) mux.addVideo(Uint8Array.from([0, 0, 0, 2, k === 0 ? 0x65 : 0x41, k]), k === 0, k);
  const f = await mp4Open(mux.finish());
  assert.deepEqual([f.tracks.length, f.tracks[0].width, f.tracks[0].height, f.tracks[0].count, f.tracks[0].codec], [1, 1280, 720, 3, 'avc1.64001f']);
  near([f.duration], [0.1], 1e-3);
});
