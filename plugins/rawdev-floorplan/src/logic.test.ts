// 읽기, 고른 것, 그림과 파일, 다른 도구로 넘기는 글, record 의 검사, 글자의 안전, 격리 실행기의 시간(설계 6절, 7절).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ok } from '../../../tests/conformance/helpers.ts';
import { openPlan3D, stage } from './export.ts';
import { PACKAGE_ID, TITLE, VERSION } from './logic.ts';
import { reader } from './plan.ts';
import { full, HOUSE, office } from './samples.ts';
import { arrivals, solids } from './things.ts';
import { call, drawn, houseOf, no, one, planOf, read, send, snap, start, type Any } from './tools.ts';
import manifest from '../manifest.json' with { type: 'json' };

const KIND = 'rawdev.floorplan/selection-1';
const pick = (items: Any[], more: Any = {}) => ({ kind: KIND, floor: 'f1', items, view: '2d', ...more });
const ctx = { tempNames: [], stepIndex: 0 };

test('이름과 버전이 manifest 와 같고, 안내는 영어이며 줄표가 없다', () => {
  const d = call('describe', []);
  assert.deepEqual([d.id, d.version, d.title], [manifest.id, manifest.version, manifest.title]);
  assert.deepEqual([PACKAGE_ID, VERSION, TITLE], [manifest.id, manifest.version, manifest.title]);
  assert.doesNotMatch(JSON.stringify(d) + JSON.stringify(manifest), /[가-힣—–·]/);
  assert.match(d.aiGuide, /not a review of building codes/);
});

test('건물을 읽으면 방마다 크기와 벽과 건너편, 문, 가구, 알림이 나온다', async () => {
  const w = await start(HOUSE);
  const p = await read(w);
  assert.match(p.text, /f1 Ground floor \(floor 1 of 2\): 5 rooms, 62\.0 m², ceiling 240/);
  assert.match(p.text, /r1 Living: 19\.8 m², inside 490 x 404 cm, x 0 to 500, y 360 to 780\. Walls: north w1 \(r3\), w8 \(r5\); south w3 \(out\); west w4 \(out\); east w2 no wall \(r2\)/);
  assert.match(p.text, /r5 Hall: .*Corners 540,0 860,0/);
  assert.match(p.text, /d1 entrance 100 on w17, 240 from its north end \(opens into r5, hinge at its start\)/);
  assert.match(p.text, /To look at \(1\): Ground floor: The way to i7 Toilet in r4 Bathroom is only 55 cm wide, between i8 Sink and i9 Shower/);
  assert.equal(p.scopeLabel, 'The whole building');
  const room = await read(w, { target: 'r4' });
  assert.equal(room.scopeLabel, 'r4 Bathroom');
  assert.ok(room.records.includes('d3') && room.records.includes('i7') && !room.records.includes('i1'));
  assert.doesNotMatch(room.text, /Living:/);
  const floor = await read(w, { target: 'f2' });
  assert.match(floor.text, /Main bedroom/);
  assert.doesNotMatch(floor.text, /Coffee table/);
  assert.equal((await read(w, { target: 'zz' })).error, 'TARGET_NOT_FOUND');
  assert.equal((await read(w, { target: 'constructor' })).error, 'TARGET_NOT_FOUND');
  assert.match(call('project', [{ records: {} }, null, []]).text, /Nothing is drawn yet/);
});

test('큰 건물은 짧게 읽고 층마다 읽게 한다', async () => {
  const w = await start([full()]);
  const p = await read(w);
  assert.match(p.text, /This is a short list, because the plan is large/);
  assert.ok(p.text.length < 12_000, String(p.text.length));
  assert.match((await read(w, { target: 'f1' })).text, /i300 Plant/);
});

test('대상의 이름과 가리키는 것', async () => {
  const w = await start(HOUSE);
  const s = await snap(w);
  const label = (id: string) => call('resolveTarget', [s, { id }]);
  assert.deepEqual([label('f1').label, label('r3').label, label('d2').label, label('i2').label, label('w1').label], ['floor Ground floor', 'r3 Bedroom', 'd2 Door between Bedroom and Hall', 'i2 Sofa', 'w1 Wall between Living and Bedroom']);
  assert.deepEqual([label('r99').found, label('toString').found], [false, false]);
  const refs = call('extractRefs', [s.records.i2]) as Any[];
  assert.deepEqual(refs.map((r) => [r.to, r.kind]), [['f1', 'floor'], ['w4', 'wall']]);
});

test('고른 것: 벽은 양쪽 방과 함께 움직일 벽과 붙은 것, 방의 빈 곳은 위치까지', async () => {
  const w = await start(HOUSE);
  const s = await snap(w);
  const see = (selection: unknown) => call('describeSelection', [s, { selection, redrawn: null }]);
  const wall = see(pick([{ type: 'wall', id: 'w1' }]));
  assert.deepEqual([wall.targets, wall.gone], [['w1'], []]);
  assert.match(wall.text, /^Picked on floor f1 Ground floor \(floor 1 of 2\):\nWall w1: 360 cm long, 12 cm thick, .*can move north or south/);
  assert.match(wall.text, /north side of r1 Living: 19\.8 m²/);
  assert.match(wall.text, /south side of r3 Bedroom: 11\.8 m²/);
  assert.match(wall.text, /In one straight line with w8, w5\. They move together unless you say only: true/);
  assert.match(wall.text, /Against the line, moving with it: i6 Wardrobe/);
  const spot = see(pick([{ type: 'room', id: 'r1', at: [300, 700] }], { view: '3d' }));
  assert.match(spot.text, /in the 3D view:\nRoom r1 Living.*\n {2}The person clicked the empty place at x 300, y 700: 290 cm from the west side and 334 cm from the north side/);
  const many = see(pick([{ type: 'item', id: 'i7' }, { type: 'opening', id: 'd3' }], { note: { text: 'The way to i7 Toilet in r4 Bathroom is only 55 cm wide, between i8 Sink and i9 Shower', ids: ['i7'] } }));
  assert.match(many.text, /Item i7 Toilet 40x68 at .*in r4 Bathroom\nDoor d3 door 75 on w14, .*between r4 Bathroom and r5 Hall/);
  assert.match(many.text, /The person clicked the notice: The way to i7/);
  assert.doesNotMatch(many.text, /solved by now/);
  await one(w, 'remove', { ids: ['i7'] });
  const after = call('describeSelection', [await snap(w), { selection: pick([{ type: 'item', id: 'i7' }, { type: 'room', id: 'r4' }]), redrawn: null }]);
  assert.deepEqual([after.targets, after.gone], [['r4'], ['i7']]);
  assert.match(after.text, /item i7, which was removed after it was picked/);
});

test('고른 것의 모양이 틀리면 거절하고, 내용은 지시가 아니라 글로만 쓴다', async () => {
  const s = await snap(await start([HOUSE[0]]));
  const see = (selection: unknown) => call('describeSelection', [s, { selection, redrawn: null }]);
  for (const bad of [null, 'x', {}, { kind: KIND }, pick([]), pick([{ type: 'wall' }]), pick([{ type: 'file', id: 'w1' }]), pick(Array.from({ length: 201 }, () => ({ type: 'wall', id: 'w1' }))), { ...pick([{ type: 'wall', id: 'w1' }]), kind: 'other/selection-1' }]) assert.equal(see(bad).error, 'INVALID_INPUT', JSON.stringify(bad)?.slice(0, 80));
  assert.match(see({ ...pick([{ type: 'wall', id: 'w1' }]), floor: 'f9' }).text, /which is gone now/);
  assert.match(see(pick([{ type: 'room', id: 'r1', at: [1e99, 'x'] }])).text, /^Picked on floor f1 Ground floor:\nRoom r1/);
});

test('그림: 층마다, 방 하나, 느낌표, 단위. 틀린 보기는 거절한다', async () => {
  const s = await snap(await start(HOUSE));
  const draw = (view?: Any, format = 'svg') => call('renderOutput', [s, { format, revision: '7', ...(view ? { view } : {}) }]);
  const all = draw();
  assert.deepEqual([all.mediaType, all.fileName], ['image/svg+xml; charset=utf-8', 'floor-plan-7.svg']);
  assert.ok(all.content.includes('>Ground floor</text>') && all.content.includes('>Upper floor</text>'));
  const f2 = draw({ floor: 'Upper floor' });
  assert.ok(f2.fileName === 'floor-plan-f2-7.svg' && !f2.content.includes('Living') && f2.content.includes('class="below"'));
  const room = draw({ room: 'Bathroom', marks: true });
  assert.ok(room.fileName === 'floor-plan-r4-7.svg' && room.content.includes('#d9480f'));
  assert.ok(room.content.length < all.content.length);
  assert.ok(draw({ floor: 'f1', units: 'pyeong' }).content.includes('19.8 m² (6.0 py)'));
  assert.ok(draw({ floor: 'f1', units: 'ft' }).content.includes('213 ft²'));
  assert.equal(draw({ floor: 'f9' }).error, 'TARGET_NOT_FOUND');
  assert.equal(draw({ room: 'Cellar' }).error, 'TARGET_NOT_FOUND');
  assert.equal(draw({ marks: 'yes' }).error, 'INVALID_INPUT');
  assert.equal(draw({ as: 'storyboard' }).error, 'INVALID_INPUT');
  assert.equal(draw(undefined, 'pdf').error, 'UNSUPPORTED_CAPABILITY');
  assert.equal(call('renderOutput', [{ records: {} }, { format: 'svg', revision: '1' }]).error, 'INVALID_STATE');
  const html = draw(undefined, 'html');
  assert.deepEqual([html.mediaType, html.fileName], ['text/html; charset=utf-8', 'floor-plan-7.html']);
  assert.equal(html.content.split('data-aic-part="').length - 1, 2);
  assert.match(html.content, /Content-Security-Policy/);
});

test('이름은 어디서나 글자로만 들어간다: 태그, 따옴표, 한글', async () => {
  const evil = `<script>alert(1)</script>"'&`;
  const ko = '거실 "큰 방"';
  const w = await start([{ op: 'plan.draw', input: { name: evil, rooms: [{ name: evil, use: evil, x: 0, y: 0, w: 900, d: 500 }, { name: ko, x: 900, y: 0, w: 500, d: 500 }], doors: [{ between: [evil, ko] }, { room: evil, side: 'west', entry: true }], items: [{ name: evil, x: 200, y: 200, w: 60, d: 60 }, { name: "');process.exit();('", x: 600, y: 200, w: 60, d: 60 }] } }, { op: 'plan.draw', input: { name: ko, rooms: [{ name: ko, x: 0, y: 0, w: 500, d: 500 }] } }]);
  const s = await snap(w);
  for (const view of [undefined, { floor: 'f1', marks: true }, { room: 'r2' }]) {
    const svg = call('renderOutput', [s, { format: 'svg', revision: '1', ...(view ? { view } : {}) }]).content as string;
    assert.doesNotMatch(svg, /<script/i);
    assert.ok(svg.includes('거실 &quot;큰 방&quot;'));
    if (view?.room) continue;
    assert.ok(svg.includes('&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;&amp;'), 'the name is shown as text');
  }
  const html = call('renderOutput', [s, { format: 'html', revision: '1' }]).content as string;
  assert.equal(html.split(/<script/i).length - 1, 1, 'only the fixed viewer script');
  for (const view of [undefined, { floor: 'f1' }]) assert.match(call('renderOutput', [s, { format: 'html', revision: '1', ...(view ? { view } : {}) }]).content, /\[data-aic-stage\] \{ top: 46px; \}/, '확대하는 버튼이 치수를 가리지 않는다');
  assert.doesNotMatch(html, /alert\(1\)<\/script>/);
  // storyboard 의 코드에서는 이름이 글 하나(JSON)다. 코드로 읽어 보면 그 이름의 부품이 나온다
  const code = call('readContent', [s, { revision: '1', view: { as: 'storyboard', floor: 'f1' } }]).parts[1].text as string;
  const named: string[] = [];
  new Function('part', 'box', code)((n: string) => named.push(n), () => {});
  assert.ok(named.includes(`${evil} i1`) && named.includes("');process.exit();(' i2"), String(named));
  const json = JSON.parse(call('readContent', [s, { revision: '1', view: { as: 'openplan3d' } }]).parts[1].text);
  assert.equal(json.floors[0].rooms[0].name, evil);
  // 이름을 그대로 지닌다
  assert.equal((await houseOf(w)).floors.f1.rooms.r1.name, evil);
});

test('openPlan3D 파일: 좌표와 문의 방향, 이어진 방은 하나, 아는 가구 id 만', () => {
  const h = drawn(...HOUSE);
  const p = openPlan3D(h) as Any;
  const [f, g] = p.floors as Any[];
  assert.deepEqual([f.level, g.level, f.name], [0, 1, 'Ground floor']);
  const walls = new Set(f.walls.map((x: Any) => x.id));
  for (const o of [...f.doors, ...f.windows]) { assert.ok(walls.has(o.wallId), o.id); assert.ok(o.position >= 0 && o.position <= 1 && o.width > 0 && o.height > 0); }
  assert.ok(!walls.has('w2'), 'an open line is not a wall');
  assert.deepEqual(f.rooms.map((r: Any) => r.name), ['Living / Kitchen', 'Bedroom', 'Bathroom', 'Hall']);
  assert.ok([...f.furniture, ...g.furniture].every((i: Any) => ['bed_queen', 'bed_twin', 'sofa', 'coffee_table', 'dining_table', 'dining_chair', 'toilet', 'bathtub', 'shower', 'sink_b', 'stove', 'fridge', 'desk', 'wardrobe', 'tv_stand', 'rug', 'potted_plant', 'counter', 'storage'].includes(i.catalogId)));
  assert.equal(g.furniture.find((i: Any) => i.id === 'i19').catalogId, 'bed_queen');
  assert.deepEqual([f.stairs.length, f.furniture.some((i: Any) => i.id === 'i17')], [1, false]);
  // 같은 층에서 id 가 겹치지 않는다
  const ids = [...f.walls, ...f.doors, ...f.windows, ...f.furniture, ...f.rooms, ...f.stairs].map((x: Any) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  // 문의 경첩: 벽의 끝 쪽이면 left
  const m = h.floors.f1;
  for (const d of f.doors) assert.equal(d.swingDirection, m.openings[d.id].hinge === 'end' ? 'left' : 'right');
});

/** storyboard 의 모양 코드를 돌려 부분마다의 상자([가운데, 크기])를 얻는다 */
function boxesOf(code: string): Record<string, number[][]> {
  const boxes: Record<string, number[][]> = {};
  let now = '';
  new Function('part', 'box', code)((n: string) => { now = n; boxes[n] = []; }, (c: number[], s: number[]) => boxes[now].push([...c, ...s]));
  return boxes;
}
test('storyboard 코드: 미터이고 남쪽이 앞이며, 기울어진 벽을 빼고 알리고, 길면 방을 고르게 한다', async () => {
  const w = await start([{ op: 'plan.draw', input: { rooms: [{ name: 'Wedge', points: [[0, 0], [400, 0], [600, 300], [0, 300]] }, { name: 'Next', points: [[400, 0], [900, 0], [900, 300], [600, 300]] }], items: [{ name: 'Desk', x: 100, y: 250, w: 100, d: 50 }, { name: 'Crate', x: 200, y: 100, w: 50, d: 50, turn: 30 }] } }]);
  const r = call('readContent', [await snap(w), { revision: '1', view: { as: 'storyboard' } }]);
  assert.match(r.parts[0].text, /Its 0, 0 is x 450, y 150 of this plan/);
  assert.match(r.parts[0].text, /Left out, because the code has only square boxes: slanted walls w\d+ and items that do not stand square i2 Crate\. Tell the person/);
  const boxes = boxesOf(r.parts[1].text);
  // 책상은 원점에서 서쪽으로 3.5m, 앞(남쪽)으로 1m
  const desk = boxes['Desk i1'];
  assert.ok(desk.every((b) => Math.abs(b[0] + 3.5) < 0.6 && Math.abs(b[2] - 1) < 0.3 && b[1] > 0 && b[1] < 0.8), JSON.stringify(desk));
  assert.ok(boxes.walls.length >= 5 && !boxes['Crate i2']);
  const big = drawn(office()).floors.f1;
  assert.throws(() => stage(big), /model\.add takes 20000\. Read it in parts/);
  const part = stage(big, ['r3', 'r4']);
  assert.ok(part.code.length < 20_000 && !part.code.includes('Meeting'));
  const s = await snap(await start([office()]));
  const ask = (view: Any) => call('readContent', [s, { revision: '1', view }]);
  assert.equal(ask({ as: 'storyboard' }).error, 'RESOURCE_LIMIT');
  assert.match(ask({ as: 'storyboard', rooms: ['Office 1', 'r4'] }).parts[0].text, /for Office 1, Office 2\. Meters/);
  assert.equal(ask({ as: 'dwg' }).error, 'INVALID_INPUT');
  assert.equal(ask({ rooms: ['r1'] }).error, 'INVALID_INPUT');
});

test('아래층에서 올라온 계단은 그 층에서 단이 아니라 바닥의 판이다', async () => {
  const h = drawn(...HOUSE);
  assert.deepEqual([[...arrivals(h, 'f1')], [...arrivals(h, 'f2')]], [[], ['i18']]);
  const of = (f: string, id: string) => solids(reader(h.floors[f]), arrivals(h, f)).filter((s) => s.id === id);
  const up = of('f1', 'i17');
  assert.ok(up.length > 5 && Math.max(...up.map((s) => s.z + s.h)) > 240, '아래층은 위층의 바닥까지 오른다');
  assert.deepEqual(of('f2', 'i18').map((s) => [s.part, s.h]), [['hole', 2]]);
  // 층이 더 있어 다시 오르면 단이다
  const more = { order: ['f1', 'f2', 'f3'], floors: { ...h.floors, f3: h.floors.f2 } };
  assert.deepEqual([[...arrivals(more, 'f2')], [...arrivals(more, 'f3')]], [[], ['i18']]);
  // storyboard 의 코드도 같다
  const s = await snap(await start(HOUSE));
  const code = (floor: string) => call('readContent', [s, { revision: '1', view: { as: 'storyboard', floor } }]).parts[1].text as string;
  const boxes = (text: string) => boxesOf(text)[Object.keys(boxesOf(text)).find((n) => n.startsWith('Stairs'))!].length;
  assert.deepEqual([boxes(code('f1')) > 5, boxes(code('f2'))], [true, 1]);
});

test('저장한 파일은 이 작업의 파일만 적고, 뺄 수 있다', async () => {
  const s: Any = { records: {}, files: { 'file-1': { kind: 'text', mediaType: 'application/json', bytes: 10, fileName: 'home.json', large: false, originalRemoved: false } } };
  const add = (input: Any) => call('plan', [s, { op: 'output.add', input }, ctx]);
  assert.deepEqual(add({ file: 'file-1', format: 'openplan3d', name: 'Home' }).changes, [{ id: '$~0.0', type: 'output', after: { file: 'file-1', format: 'openplan3d', name: 'Home' }, prefix: 'ex' }]);
  assert.equal(add({ file: 'file-2', format: 'openplan3d' }).error, 'TARGET_NOT_FOUND');
  assert.equal(add({ file: '../x', format: 'openplan3d' }).error, 'INVALID_INPUT');
  assert.equal(add({ file: 'file-1', format: 'exe' }).error, 'INVALID_INPUT');
  await no(await start([HOUSE[0]]), 'output.remove', { id: 'r1' }, /no saved file/, 'TARGET_NOT_FOUND');
});

test('record 검사: 모양이 틀린 것, 없는 벽을 가리키는 것, 겹친 방을 잡는다', async () => {
  const s = await snap(await start([HOUSE[0]]));
  const all = Object.keys(s.records);
  assert.deepEqual(call('validate', [s, all]), []);
  const broken = (id: string, content: Any | null, changed = [id]) => { const records: Any = { ...s.records }; if (content) records[id] = { ...records[id], content: { ...records[id].content, ...content } }; else delete records[id]; return (call('validate', [{ records }, changed]) as Any[]).map((v) => v.code); };
  assert.deepEqual(broken('w1', { a: [0, 'x'] }), ['bad_record']);
  assert.deepEqual(broken('i1', { w: -3 }), ['bad_record']);
  assert.deepEqual(broken('i1', { script: 1 }), ['bad_record']);
  assert.deepEqual(broken('r1', { color: 'red"/>' }), ['bad_record']);
  assert.ok(broken('w1', null).includes('dangling_ref'));
  assert.deepEqual(broken('d2', { wall: 'r1' }), ['dangling_ref']);
  assert.deepEqual(broken('w1', { a: [0, 100], b: [360, 360] }), ['bad_shape']);
});

test('격리 실행기에서 사무실과 한도 크기의 층도 호출 하나가 2초의 한도를 넘지 않는다', async () => {
  for (const step of [office(), full()]) {
    const w = await start([]);
    let t = performance.now();
    ok(await send(w, [step]));
    const s = await snap(w);
    const spend: Record<string, number> = {};
    const time = (name: string, method: string, args: unknown[]) => { t = performance.now(); const r = call(method, args); spend[name] = Math.round(performance.now() - t); assert.ok(!String(r?.summary ?? '').includes('interrupted')); return r; };
    time('draw', 'plan', [{ records: {} }, step, ctx]);
    time('move', 'plan', [s, { op: 'wall.move', input: { room: 'r3', side: 'south', by: 20 } }, ctx]);
    assert.match(time('refuse', 'plan', [s, { op: 'wall.move', input: { room: 'r3', side: 'east', by: 2500 } }, ctx]).summary, /It can move \d+ cm before it is blocked/);
    time('project', 'project', [s, null, []]);
    time('floor', 'project', [s, { target: 'f1' }, []]);
    time('picture', 'renderOutput', [s, { format: 'svg', revision: '1', view: { marks: true } }]);
    // 이 PC 에서는 모두 0.7초 안이다. 느린 컴퓨터에서도 시험이 되게 한도만 본다
    for (const [k, ms] of Object.entries(spend)) assert.ok(ms < 2000, `${k} ${ms} ms`);
  }
});

test('방의 넓이는 벽의 안쪽 면으로 구한다', async () => {
  const m = await planOf(await start([{ op: 'plan.draw', input: { outer: 20, inner: 10, rooms: [{ name: 'A', x: 0, y: 0, w: 500, d: 400 }, { name: 'B', x: 500, y: 0, w: 300, d: 400 }] } }]));
  assert.equal(reader(m).size('r1'), (500 - 10 - 5) * (400 - 20));
});
