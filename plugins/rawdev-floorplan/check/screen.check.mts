// 사람의 화면을 실제 코어와 실제 Edge(또는 Chrome)로 눌러 본다. npm test 에는 넣지 않는다. 앞서 npm run build 를 한다.
//   AIC_CHECK_OUT=<AppData 밖의 빈 폴더> node --import tsx plugins/rawdev-floorplan/check/screen.check.mts
// 누를 곳은 화면의 계산을 쓰지 않고 그림의 좌표 변환(getScreenCTM)과 사진의 픽셀로 찾는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HOUSE, office } from '../src/samples.ts';
import { openBrowser, openCore, out, sleep, type Any, type Browser, type Core } from './open.mts';

const core = await openCore('check');
const folder = path.join(core.work, 'folder');
assert.equal((await core.tool('set_work_folder', { document: core.doc, path: folder })).ok, true);
const tree = await core.tool('add_instance', { document: core.doc, request_id: 'tree', base_revision: await core.latest(), package: 'aic.tree', title: 'Story notes' });
assert.equal(tree.ok, true, JSON.stringify(tree));
core.setBase(tree.revision);
const note = (await core.apply([{ op: 'node.add', as: '$a', input: { title: 'The hero comes home at dusk' } }], { instance: tree.instance })).ids.$a;
const ai = (steps: Any[], more: Any = { done: true }) => core.apply(steps, { instance: core.instance, ...more });
await ai(HOUSE);
await core.apply([{ op: 'core.link.add', input: { from: 'r1', targets: [note], label: 'Last scene' } }, { op: 'core.link.add', input: { from: 'w1', targets: [note], label: 'The wall in the story' } }], { done: true });
await core.settle();

const b = await openBrowser(core);
let bad = 0;
async function check(name: string, fn: () => Promise<string | void>) {
  // 앞의 시험이 남긴 것(편 칸, 고른 것, 옮긴 보기)을 치우고 시작한다
  if (b.isOpen()) { for (let i = 0; i < 3; i += 1) await b.key('Escape', 'Escape'); await b.press('[data-tool=fit]').catch(() => undefined); }
  try { const n = await fn(); console.log(`ok   ${name}${n ? `: ${n}` : ''}`); } catch (e) { bad += 1; console.log(`FAIL ${name}: ${(e as Error).stack?.split('\n').slice(0, 6).join('\n     ')}`); await b.photo(`fail-${bad}.png`).catch(() => undefined); }
}
/** 목욕탕의 좁은 통로를 알리는 느낌표 */
const NARROW = '#over .mk[aria-label^="The way to i7"]';
const W = { SHIFT: 8, CTRL: 2 };
/** 화면 하나를 보는 도구들. 좁은 화면과 WebGL 없는 화면에서도 쓴다 */
function eye(c: Browser) {
  const text = (selector: string) => c.frame(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`) as Promise<string>;
  const count = (selector: string) => c.frame(`document.querySelectorAll(${JSON.stringify(selector)}).length`) as Promise<number>;
  /** 평면의 점이 화면의 어디인지 */
  const spot = (x: number, y: number) => c.frame(`(() => { const p = new DOMPoint(${x}, ${y}).matrixTransform(document.querySelector('#flat > svg').getScreenCTM()); return { x: p.x, y: p.y }; })()`) as Promise<{ x: number; y: number }>;
  const last = async () => { await sleep(120); return ((await c.calls('setPick')).at(-1)?.params ?? null) as Any | null; };
  /** 지금 고른 것: "wall w1, item i2" */
  const picked = async () => ((await last())?.payload.items as Any[] | undefined)?.map((t) => `${t.type} ${t.id}`).join(', ') ?? '';
  const at = async (x: number, y: number, mod = 0) => { await c.click(await spot(x, y), mod); return picked(); };
  /** 마지막 toast. 앞의 것과 헷갈리지 않게 먼저 지운다 */
  const told = async (go: () => Promise<unknown>, ms = 20000) => { await c.frame(`(document.getElementById('toast').hidden = true)`); await go(); return c.waitFor(() => c.frame(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`), '알리는 글', ms) as Promise<string>; };
  return { text, count, spot, last, picked, at, told };
}
const { text, count, spot, last, picked, at, told } = eye(b);
/** 겹치거나 칸을 벗어난 글. 이름표끼리, 이름표와 느낌표와 버튼, 위 줄의 넘침을 본다 */
const crowded = (c: Browser) => c.frame(`(() => {
  const box = (n) => n.getBoundingClientRect();
  const hits = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  const out = [];
  const labels = [...document.querySelectorAll('#flat [data-label]')].map((n) => [n.textContent, box(n)]);
  const marks = [...document.querySelectorAll('#over button')].filter((n) => n.style.visibility !== 'hidden').map((n) => [n.className, box(n)]);
  const tools = [...document.querySelectorAll('#tools button, #tools select')].map((n) => ['tool ' + (n.title || n.textContent), box(n)]);
  const dims = [...document.querySelectorAll('#flat .dim text')].map((n) => ['size ' + n.textContent, box(n)]);
  const all = [...labels, ...marks, ...tools, ...dims].filter((x) => x[1].width > 0);
  for (let i = 0; i < all.length; i += 1) for (let j = i + 1; j < all.length; j += 1) if (hits(all[i][1], all[j][1])) out.push(all[i][0] + ' / ' + all[j][0]);
  const s = box(document.getElementById('scene'));
  for (const [n, r] of all) if (r.left < s.left - 1 || r.right > s.right + 1 || r.top < s.top - 1 || r.bottom > s.bottom + 1) out.push(n + ' is cut');
  if (document.documentElement.scrollWidth > innerWidth) out.push('the page is wider than the window');
  return out;
})()`) as Promise<string[]>;
const csp = (c: Browser) => c.frame(`(() => { if (!window.__csp) { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); } return window.__csp; })()`) as Promise<string[]>;
const FINAL = process.env.AIC_CHECK_FINAL;
const photo = async (c: Browser, name: string) => { await c.photo(name); if (FINAL) { fs.mkdirSync(FINAL, { recursive: true }); fs.copyFileSync(path.join(out, name), path.join(FINAL, name)); } };

await b.open();
await b.alone(1200, 760);
await csp(b);

await check('첫 그림: 방 다섯, 치수, 느낌표, 링크, 아래 버튼이 그림을 가리지 않음', async () => {
  assert.equal(await count('#flat [data-label]'), 5);
  await b.waitFor(async () => (await count('#over .lk')) === 2, '링크 표시');
  assert.equal(await count('#over .mk'), 1);
  assert.match(await text('#talk p'), /^Click a wall, a room/);
  const [low, tools] = [(await spot(0, 790)).y, await b.frame(`document.getElementById('tools').getBoundingClientRect().top`)];
  assert.ok(low < tools, `벽의 아래 ${low}, 버튼의 위 ${tools}`);
  assert.deepEqual(await crowded(b), []);
  await photo(b, '1-house-2d.png');
});
await check('벽, 문, 창, 가구, 방, 빈 곳', async () => {
  assert.equal(await at(100, 360), 'wall w1');
  assert.match(await text('#talk p'), /^Wall between Living and Bedroom 3\.60/);
  assert.equal(await count('#flat .line.wall'), 2, '함께 움직일 벽 둘');
  await photo(b, '2-wall-picked.png');
  assert.equal(await at(360, 300), 'opening d2');
  assert.equal(await at(0, 180), 'opening d8');
  assert.match(await text('#talk p'), /^Window of Bedroom/);
  assert.equal(await at(160, 150), 'item i5');
  assert.equal(await at(300, 450), 'room r1');
  const p = (await last())!;
  assert.deepEqual(p.payload.items[0].at.map((v: number, i: number) => Math.abs(v - [300, 450][i]) <= 2), [true, true], JSON.stringify(p.payload));
  assert.deepEqual(p.records, ['r1']);
  assert.equal(await count('#flat .sizes .at'), 1);
  assert.match(await text('#talk p'), /^Living 19\.8 m², inside 4\.90 x 4\.04/);
  assert.equal(await at(920, 400), '', '집 밖을 누르면 풀린다');
});
await check('겹친 것은 다시 누르면 그 아래 것으로 바뀐다', async () => {
  assert.equal(await at(195, 600), 'item i3', '깔개 위의 탁자');
  assert.equal(await at(195, 600), 'item i1', '깔개');
  assert.equal(await at(195, 600), 'room r1');
  assert.equal(await at(195, 600), 'item i3');
});
await check('Shift 와 Ctrl 로 더하고 빼고, 끌어서 여럿, Esc 로 모두 푼다', async () => {
  await at(620, 610);
  assert.equal(await at(100, 360, W.SHIFT), 'item i12, wall w1');
  assert.equal(await at(45, 590, W.CTRL), 'item i12, wall w1, item i2');
  assert.equal(await at(100, 360, W.SHIFT), 'item i12, item i2');
  await b.drag(await spot(530, 530), await spot(720, 700));
  assert.equal(await picked(), 'item i12, item i13, item i14, item i15, item i16');
  assert.match(await text('#talk p'), /^Dining table, Chair 1 and 3 more/);
  await b.drag(await spot(80, 180), await spot(250, 350), { modifiers: W.SHIFT });
  assert.match(await picked(), /^item i12.*item i6$/);
  await photo(b, '3-several.png');
  const before = await spot(0, 0);
  await b.drag(await spot(300, 450), await spot(340, 450), { button: 'right' });
  assert.ok((await spot(0, 0)).x > before.x + 10, '오른쪽 버튼으로 끌면 그림이 옮겨진다');
  await b.key('Escape', 'Escape');
  assert.equal(await last(), null);
  await b.press('[data-tool=fit]');
  assert.ok(Math.abs((await spot(0, 0)).x - before.x) < 1);
});
await check('휠과 글쇠로 크기를 바꾸고, 크게 보아도 누른 것이 맞다', async () => {
  // 마우스의 좌표는 정수다
  const p = { x: 616, y: 258 };
  const under = () => b.frame(`(() => { const q = new DOMPoint(616, 258).matrixTransform(document.querySelector('#flat > svg').getScreenCTM().inverse()); return [q.x, q.y]; })()`) as Promise<number[]>;
  const was = await under();
  for (let i = 0; i < 5; i += 1) await b.wheel(p, -240);
  const now = await under();
  assert.ok(Math.hypot(was[0] - now[0], was[1] - now[1]) < 0.1, `마우스가 있는 곳은 그대로다: ${was} ${now}`);
  const far = Math.hypot((await spot(100, 0)).x - (await spot(0, 0)).x);
  assert.ok(far > 350, `1 m 가 ${far} px`);
  assert.equal(await at(395, 165), 'item i8');
  await b.key('Escape', 'Escape');
  await b.key('0', 'Digit0');
  const home = await spot(0, 0);
  assert.ok(Math.abs((await spot(100, 0)).x - home.x - 72) < 3, '0 은 처음 맞춤');
  await b.key('ArrowRight', 'ArrowRight');
  assert.ok((await spot(0, 0)).x < home.x - 40);
});
await check('느낌표: 올리면 글, 누르면 관련된 것이 골라지고 위에 글이 나온다', async () => {
  const m = await b.middle('#over .mk');
  const o = await b.at();
  await b.move({ x: m.x + o.x, y: m.y + o.y });
  await b.waitFor(() => b.frame(`!document.getElementById('tip').hidden`), '느낌표의 글');
  assert.match(await text('#tip'), /^The way to i7 Toilet in r4 Bathroom is only 5\d cm wide, between i8 Sink and i9 Shower$/);
  await photo(b, '4-notice.png');
  await b.click(m);
  assert.equal(await picked(), 'item i7, item i8, item i9');
  assert.match((await last())!.payload.note.text, /^The way to i7/);
  assert.match(await text('#talk p .look'), /only 5\d cm wide/);
  await b.key('Escape', 'Escape');
});
await check('말을 적어 보내면 AI 가 고른 것과 말을 읽는다', async () => {
  await at(100, 360);
  await b.press('#talk input');
  await b.send('Input.insertText', { text: 'move this 30 cm to the living room' });
  assert.match(await told(() => b.press('.send')), /^Sent selection \S+ and your words to the AI/);
  const got = JSON.stringify(await core.tool('read_selection', { document: core.doc }));
  assert.match(got, /Wall w1: 360 cm long, 12 cm thick/);
  assert.match(got, /north side of r1 Living: 19\.8 m²/);
  assert.match(got, /move this 30 cm to the living room/);
  assert.match(await text('#talk .sent'), /sent/);
  assert.equal(await b.frame(`document.querySelector('#talk input').value`), '');
});
await check('AI 가 벽을 옮기면 두 방과 문과 가구가 따라 바뀌고 잠깐 표시되며, 보던 곳과 고른 것은 그대로다', async () => {
  await at(100, 360);
  const before = await spot(0, 0);
  const r = await ai([{ op: 'wall.move', input: { wall: 'w1', toward: 'south', by: 30 } }]);
  assert.match(JSON.stringify(r), /r1 Living 19\.8 to 18\.3 m²/);
  await b.waitFor(async () => (await count('#flat .new')) >= 3, '바뀐 표시');
  await sleep(150);
  await photo(b, '5-wall-moved.png');
  assert.match(await text('#flat [data-label=r1]'), /18\.3 m²/);
  const now = await spot(0, 0);
  assert.ok(Math.hypot(before.x - now.x, before.y - now.y) < 1);
  assert.match(await text('#talk p'), /^Wall between Living and Bedroom/);
  // 옮겨진 곳에서 그 벽이 골라지고, 전에 있던 곳은 이제 침실이다
  assert.equal(await at(100, 390), 'wall w1');
  assert.equal(await at(290, 358), 'room r3');
  await b.waitFor(async () => (await count('#flat .new')) === 0, '표시가 사라짐', 8000);
});
await check('AI 가 보인 것: 다른 층이어도 그 층으로 가서 표시한다', async () => {
  const r = await core.tool('show_on_screen', { document: core.doc, instance: core.instance, records: ['i19'], said: 'This bed is new' });
  await b.waitFor(async () => (await count('#flat .ai')) === 1, `AI 표시 ${JSON.stringify(r).slice(0, 200)}`);
  assert.equal(await b.frame(`document.querySelector('[data-floor=f2]').getAttribute('aria-pressed')`), 'true');
  await b.key('Escape', 'Escape');
  assert.equal(await count('#flat .ai'), 0);
});
await check('층: 위층에서 고르면 위층의 것이고, 아래층의 벽이 옅게 보인다', async () => {
  assert.equal(await count('#flat .below'), 1);
  assert.equal(await at(250, 600), 'room r6');
  assert.equal((await last())!.payload.floor, 'f2');
  assert.deepEqual(await crowded(b), []);
  await photo(b, '6-upper-2d.png');
  await b.press('[data-floor=f1]');
  assert.equal(await last(), null, '층을 바꾸면 고른 것이 풀린다');
});
await check('다른 층이 바뀌면 그 층의 버튼에 점이 생기고, 보던 층은 그대로다', async () => {
  await ai([{ op: 'room.set', input: { room: 'r8', name: 'Small room' } }, { op: 'item.set', input: { item: 'i22', against: 'south', along: 'end' } }]);
  await b.waitFor(() => b.frame(`document.querySelector('[data-floor=f2]').classList.contains('touched')`), '바뀐 층');
  assert.equal(await b.frame(`document.querySelector('[data-floor=f1]').getAttribute('aria-pressed')`), 'true');
});
await check('단위: 제곱미터, 평, 피트', async () => {
  assert.match(await text('#flat [data-label=r5]'), /m²$/);
  await b.press('[data-tool=units]');
  assert.match(await text('#flat [data-label=r5]'), /\d\.\d m² \(\d\.\d py\)$/);
  assert.deepEqual(await crowded(b), []);
  await photo(b, '7-pyeong.png');
  await b.press('[data-tool=units]');
  assert.match(await text('#flat [data-label=r5]'), /\d+ ft²$/);
  assert.match(await text('#flat .dim'), /28' 3"/);
  await b.press('[data-tool=units]');
});

/** 지금 보이는 화면에서 한 점 둘레의 색을 읽는 함수 */
const colors = async () => {
  const { width, data } = await b.pixels({ x: 0, y: 0, w: 1200, h: 760 });
  const at = (x: number, y: number) => [0, 1, 2].map((c) => data[(y * width + x) * 4 + c]);
  /** 둘레 7x7 이 한 색인지. 모서리에 걸친 점은 누른 것과 보이는 것이 1px 어긋날 수 있다 */
  const plain = (x: number, y: number) => { const c = at(x, y); for (let i = -3; i < 4; i += 1) for (let j = -3; j < 4; j += 1) if (at(x + i, y + j).some((v, k) => Math.abs(v - c[k]) > 10)) return false; return true; };
  return { at, plain };
};
/** 3D 의 여러 점을 누르고, 골라졌다면 바로 그 점이 파랗게 되었는지 본다. 고른 것들을 돌려준다 */
async function sweep(step: number): Promise<string[]> {
  const seen: string[] = [];
  const wrong: string[] = [];
  await b.key('Escape', 'Escape');
  const clean = await colors();
  for (let x = 160; x < 1080; x += step) {
    for (let y = 110; y < 680; y += step) {
      await b.click({ x, y });
      const p = await last();
      if (!p) continue;
      const [was, now] = [clean.at(x, y), (await colors()).at(x, y)];
      seen.push(`${p.payload.items[0].type} ${p.payload.items[0].id}`);
      if (clean.plain(x, y) && now[2] - now[0] < was[2] - was[0] + 12) wrong.push(`${x},${y} ${seen.at(-1)} ${was.map(Math.round)} > ${now.map(Math.round)}`);
    }
  }
  assert.deepEqual(wrong, [], '누른 점이 고른 것의 색이 아니다');
  await b.key('Escape', 'Escape');
  return seen;
}
await check('3D: 그려지고, 누른 곳에 보이는 것이 골라진다', async () => {
  await b.press('[data-mode="3d"]');
  await b.waitFor(() => b.frame(`Boolean(document.querySelector('#solid canvas'))`), '3D');
  await sleep(400);
  await photo(b, '8-house-3d.png');
  const seen = await sweep(70);
  // 문과 창은 좁아 바둑판으로 누르면 빠질 수 있다. 그림에서 보이는 침실 문과 욕실 문, 침실 창, 거실 창을 따로 누른다
  for (const [x, y, id] of [[608, 300, 'd2'], [738, 275, 'd3'], [478, 160, ''], [335, 290, '']] as [number, number, string][]) {
    await b.click({ x, y });
    const got = (await last())?.payload.items[0];
    assert.equal(got?.type, 'opening', `${x},${y}: ${JSON.stringify(got)}`);
    if (id) assert.equal(got.id, id);
    seen.push(`opening ${got.id}`);
  }
  const kinds = new Set(seen.map((s) => s.split(' ')[0]));
  assert.deepEqual([...kinds].sort(), ['item', 'opening', 'room', 'wall'], seen.join(', '));
  assert.ok(new Set(seen).size > 14, seen.join(', '));
  assert.equal((await b.calls('setPick')).filter((c) => c.params?.payload.view === '3d').length > 10, true);
  return `${seen.length}번 골라 ${new Set(seen).size}가지`;
});
await check('3D: 돌리기, 옮기기, 크기, 느낌표, 위층은 아래층 위에', async () => {
  const shot = async () => (await b.pixels({ x: 200, y: 100, w: 800, h: 560 })).data;
  const differ = (a: Buffer, c: Buffer) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - c[i]) > 20) n += 1; return n / (a.length / 4); };
  let was = await shot();
  for (const [name, go] of [['돌리기', () => b.drag({ x: 600, y: 400 }, { x: 800, y: 360 })], ['옮기기', () => b.drag({ x: 600, y: 400 }, { x: 680, y: 430 }, { button: 'right' })], ['크기', () => b.wheel({ x: 600, y: 400 }, 400)], ['글쇠', () => b.key('ArrowLeft', 'ArrowLeft')]] as const) {
    await go();
    const now = await shot();
    assert.ok(differ(was, now) > 0.05, name);
    was = now;
  }
  assert.equal(await last(), null, '끌기는 고르기가 아니다');
  await b.press('[data-tool=fit]');
  await b.press(NARROW);
  assert.equal(await picked(), 'item i7, item i8, item i9');
  await photo(b, '9-turned-3d.png');
  await b.press('[data-floor=f2]');
  await sleep(300);
  assert.deepEqual(await crowded(b), []);
  await photo(b, '10-upper-3d.png');
  const seen = await sweep(124);
  assert.ok(seen.length && seen.every((s) => /^(room r([6-9]|10)|item i(1[89]|2\d)|wall w\d+|opening d\d+)$/.test(s)), seen.join(', '));
  await b.press('[data-floor=f1]');
  await b.press('[data-mode="2d"]');
});
await check('링크 표시를 누르면 다른 화면의 글이 펼쳐진다', async () => {
  await b.press('#over .lk[data-link-mark=r1]');
  await b.waitFor(() => b.frame(`document.getElementById('linked').textContent.includes('The hero comes home at dusk')`), '링크의 글');
  assert.match(await text('#linked h2'), /^Linked from Living$/);
  await photo(b, '11-link.png');
  await b.key('Escape', 'Escape');
  assert.equal(await b.frame(`document.getElementById('linked').hidden`), true);
});
await check('글쇠만으로 버튼, 메뉴, 칸을 쓴다', async () => {
  await b.frame(`document.querySelector('[data-mode="3d"]').focus()`);
  await b.key('Enter', 'Enter');
  assert.equal(await b.frame(`document.activeElement.getAttribute('data-mode') + ' ' + document.activeElement.getAttribute('aria-pressed')`), '3d true', '누른 뒤에도 초점이 그 버튼에 있다');
  await b.frame(`document.querySelector('[data-mode="2d"]').focus()`);
  await b.key('Enter', 'Enter');
  await b.frame(`document.querySelector('[data-tool=save]').focus()`);
  await b.key('Enter', 'Enter');
  assert.equal(await b.frame(`document.getElementById('menu').contains(document.activeElement)`), true);
  await photo(b, '12-save-menu.png');
  await b.key('Escape', 'Escape');
  assert.equal(await b.frame(`document.activeElement.getAttribute('data-tool') + document.getElementById('menu').hidden`), 'savetrue');
  await b.frame(`document.querySelector('${NARROW}').focus()`);
  await b.key('Enter', 'Enter');
  assert.equal(await picked(), 'item i7, item i8, item i9');
  await b.key('Escape', 'Escape');
});
const files = () => { const l: string[] = []; const walk = (d: string) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) if (f.isDirectory()) walk(path.join(d, f.name)); else l.push(path.join(d, f.name)); }; if (fs.existsSync(folder)) walk(folder); return l; };
await check('파일로 저장: SVG, PNG, HTML, openPlan3D JSON', async () => {
  for (const f of ['svg', 'png', 'html', 'openplan3d']) {
    await b.press('[data-tool=save]');
    const t = await told(() => b.press(`[data-save=${f}]`));
    assert.match(t, /^Saved /, `${f}: ${t}`);
    await b.waitFor(() => b.frame(`document.getElementById('making').hidden`), '끝');
  }
  // 보고 있는 층만
  await b.press('[data-tool=save]');
  await b.press('#menu input');
  assert.match(await told(() => b.press('[data-save=svg]')), /floor-plan-f1/);
  const list = files();
  const one = (end: string) => { const p = list.find((x) => x.endsWith(end)); assert.ok(p, `${end}: ${list.map((x) => path.basename(x))}`); return fs.readFileSync(p, 'utf8'); };
  const project = JSON.parse(one('.openplan3d.json'));
  assert.deepEqual(project.floors.map((x: Any) => [x.name, x.rooms.length]), [['Ground floor', 4], ['Upper floor', 5]]);
  assert.match(one('.html'), /^<!doctype html>/i);
  const svg = list.filter((x) => x.endsWith('.svg')).map((x) => fs.readFileSync(x, 'utf8'));
  assert.ok(svg.some((x) => x.includes('Living') && x.includes('Dressing')) && svg.some((x) => x.includes('Living') && !x.includes('Dressing')));
  const png = fs.readFileSync(list.find((x) => x.endsWith('.png'))!);
  assert.ok(png.readUInt32BE(16) === 2400 || png.readUInt32BE(20) === 2400, `${png.readUInt32BE(16)} x ${png.readUInt32BE(20)}`);
  // 화면이 적은 결과물이 AI 의 읽기에도 나온다
  await core.letGo();
  for (let i = 0; i < 2; i += 1) await ai([]);
  assert.match(JSON.stringify(await core.tool('read_concept', { document: core.doc, instance: core.instance })), /Saved files: ex1 Floor plan\.openplan3d\.json/);
  return list.map((x) => `${path.basename(x)} ${fs.statSync(x).size}`).join(', ');
});
await check('커서가 AI 에게 있으면 보기는 되고 보내기는 안 된다고 적힌다. 보던 층과 3D 는 그대로다', async () => {
  await b.press('[data-floor=f2]');
  await b.press('[data-mode="3d"]');
  await sleep(700);
  await ai([{ op: 'item.set', input: { item: 'i22', against: 'south', along: 'start' } }], {});
  await b.waitFor(() => b.frame(`/You cannot send yet/.test(document.querySelector('#talk p').textContent)`), '보낼 수 없다는 글', 20000);
  await b.alone(1200, 760);
  assert.equal(await b.frame(`[...document.querySelectorAll('#tools [aria-pressed=true]')].map((n) => n.textContent).join()`), 'Upper floor,3D');
  assert.equal(await b.frame(`document.querySelector('#solid canvas') !== null && !document.getElementById('solid').hidden`), true);
  const n = (await b.calls('setPick')).length;
  await b.press('[data-mode="2d"]');
  await b.click(await spot(250, 600));
  assert.match(await text('#talk p b'), /Main bedroom/);
  assert.equal((await b.calls('setPick')).length, n, '알리지 않는다');
  assert.deepEqual(await b.frame(`[document.querySelector('#talk input').disabled, document.querySelector('.send').disabled]`), [true, true]);
  // 이유가 잘리지 않는다
  const whole = () => b.frame(`(() => { const p = document.querySelector('#talk p'); return p.scrollWidth <= p.clientWidth && p.scrollHeight <= p.clientHeight + 1; })()`);
  assert.equal(await whole(), true);
  await photo(b, '13-ai-has-cursor.png');
  await b.alone(390, 760);
  assert.equal(await whole(), true);
  await photo(b, '13-ai-has-cursor-narrow.png');
  await b.alone(1200, 760);
  await ai([{ op: 'item.set', input: { item: 'i22', against: 'south', along: 'end' } }]);
  await b.waitFor(() => b.frame(`!/cannot send/.test(document.querySelector('#talk p').textContent)`), '다시 보낼 수 있음', 20000);
  await b.alone(1200, 760);
  assert.equal(await text('#tools [data-floor][aria-pressed=true]'), 'Upper floor');
  assert.match(await text('#talk p b'), /Main bedroom/, '고른 것도 이어진다');
  await csp(b);
  await b.press('[data-floor=f1]');
});
await check('이름의 태그와 따옴표는 글자로만 나온다', async () => {
  const evil = `<img src=x onerror="document.title='broken'"> '&"`;
  await ai([{ op: 'room.set', input: { room: 'r1', name: evil } }, { op: 'item.set', input: { item: 'i2', name: '<script>document.title="broken"</script>' } }, { op: 'room.set', input: { room: 'r2', name: '부엌 "큰 방"' } }, { op: 'floor.set', input: { floor: 'f1', name: '1층 <b>굵게</b>' } }]);
  await b.waitFor(async () => (await text('#flat [data-label=r2]')).includes('부엌 "큰 방"'), '한글 이름');
  await at(45, 590);
  assert.match(await text('#talk p b'), /^<script>document\.title="broken"<\/script>$/);
  assert.match(await b.frame(`document.querySelector('[data-floor=f1]').textContent`), /^1층 <b>굵게<\/b>$/);
  await b.press('#over .lk[data-link-mark=r1]');
  assert.ok((await text('#linked h2')).includes(evil));
  await b.key('Escape', 'Escape');
  assert.deepEqual(await b.frame(`[document.title, document.querySelectorAll('img, #flat script, #talk script, #tools b').length]`), ['Floor Plan', 0]);
  await photo(b, '14-names.png');
  await b.key('Escape', 'Escape');
});
await check('좁은 화면(390px): 글이 잘리지 않고, 층 목록과 고르기와 3D 가 된다', async () => {
  await ai([{ op: 'room.set', input: { room: 'r1', name: 'Living' } }, { op: 'room.set', input: { room: 'r2', name: 'Kitchen' } }, { op: 'item.set', input: { item: 'i2', name: 'Sofa' } }, { op: 'floor.set', input: { floor: 'f1', name: 'Ground floor' } }]);
  await b.waitFor(async () => (await text('#flat [data-label=r2]')).includes('Kitchen'), '이름');
  await b.alone(390, 760);
  await sleep(200);
  assert.deepEqual(await crowded(b), []);
  await photo(b, '15-narrow-2d.png');
  assert.equal(await at(100, 390), 'wall w1');
  assert.equal(await b.frame(`document.querySelector('#talk input').getBoundingClientRect().width > 200`), true);
  await photo(b, '16-narrow-picked.png');
  await b.frame(`(() => { const s = document.querySelector('#tools select'); s.value = 'f2'; s.dispatchEvent(new Event('change')); return true; })()`);
  assert.match(await text('#flat [data-label=r6]'), /Main bedroom/);
  await b.press('[data-mode="3d"]');
  await sleep(400);
  assert.deepEqual(await crowded(b), []);
  await photo(b, '17-narrow-3d.png');
  await b.press('[data-mode="2d"]');
  await b.alone(1200, 760);
});
await check('사무실(방 30, 가구 130): 다시 그려지고, 방마다 이름이 있고, 고를 수 있고, 3D 가 빠르다', async () => {
  await ai([{ op: 'floor.remove', input: { floor: 'f2' } }, { op: 'floor.remove', input: { floor: 'f1' } }]);
  await b.waitFor(() => b.frame(`!document.getElementById('none').hidden && document.getElementById('none').textContent`), '빈 작업의 글');
  assert.match(await text('#none'), /^There is no plan yet/);
  await photo(b, '18-empty.png');
  await ai([office()]);
  await b.waitFor(async () => (await count('#flat [data-label]')) === 30, '방 30');
  await b.frame(`(document.getElementById('problem').hidden || document.getElementById('problem').textContent)`);
  await b.press('[data-tool=fit]');
  assert.deepEqual(await crowded(b), []);
  await photo(b, '19-office-2d.png');
  const names: { id: string; x: number; y: number }[] = await b.frame(`[...document.querySelectorAll('#flat [data-label]')].map((n) => { const r = n.getBoundingClientRect(); return { id: n.getAttribute('data-label'), x: r.left + r.width / 2, y: r.top + r.height / 2 }; })`);
  for (const n of names) { await b.click(n); assert.equal(await picked(), `room ${n.id}`); }
  await b.key('Escape', 'Escape');
  await b.press('[data-mode="3d"]');
  await sleep(400);
  await photo(b, '20-office-3d.png');
  // 한 번 돌리는 데 드는 시간
  const t = Date.now();
  for (let i = 0; i < 4; i += 1) await b.drag({ x: 500, y: 400 }, { x: 640, y: 390 });
  const spent = Date.now() - t;
  // 다시 그려도 쓰던 것을 놓아 준다
  const held = () => b.frame(`document.getElementById('solid').dataset.held`);
  const first = await held();
  const desk = await b.frame(`document.querySelector('#flat [data-item]').getAttribute('data-item')`);
  const drawn = () => b.frame(`Number(document.getElementById('scene').dataset.drawn)`) as Promise<number>;
  for (let i = 0; i < 4; i += 1) { const n = await drawn(); await ai([{ op: 'item.set', input: { item: desk, h: 60 + i } }]); await b.waitFor(async () => (await drawn()) > n, '다시 그림'); }
  assert.equal(await held(), first);
  await b.press('[data-tool=fit]');
  const seen = await sweep(100);
  assert.ok(new Set(seen).size > 12, seen.join(', '));
  await b.press('[data-mode="2d"]');
  return `3D 로 네 번 돌리기 ${spent} ms, 다시 그려도 쥔 모양 ${first}`;
});
await check('화면의 오류와 CSP 위반이 없다', async () => { assert.deepEqual([b.problems, await csp(b)], [[], []]); });
await b.close();

await check('WebGL 이 없으면 3D 버튼이 이유를 알리고 2D 는 그대로 쓴다', async () => {
  const c = await openBrowser(core as Core, { flags: ['--disable-3d-apis'] });
  try {
    await c.open();
    await c.alone(1200, 760);
    const e = eye(c);
    if (await c.frame(`document.querySelector('[data-mode="3d"]').getAttribute('aria-pressed') === 'true'`)) throw new Error('3D 로 열렸다');
    assert.match(await e.told(() => c.press('[data-mode="3d"]')), /^This browser cannot show 3D, because WebGL is off/);
    assert.equal(await c.frame(`document.querySelector('[data-mode="3d"]').getAttribute('aria-disabled')`), 'true');
    assert.equal(await e.count('#flat [data-label]'), 30);
    await photo(c, '21-no-webgl.png');
    assert.deepEqual(c.problems, []);
  } finally { await c.close(); }
});
console.log(bad ? `${bad} failed` : 'all ok', out);
await core.close();
process.exit(bad ? 1 : 0);
