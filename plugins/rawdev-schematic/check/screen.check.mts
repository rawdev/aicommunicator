// 사람의 화면을 실제 코어와 실제 Edge(또는 Chrome)로 눌러 본다. npm test 에는 넣지 않는다. 앞서 node build.mjs 를 한다.
//   AIC_CHECK_OUT=<AppData 밖의 빈 폴더> node --import tsx plugins/rawdev-schematic/check/screen.check.mts
//   AIC_CHECK_FINAL=<폴더> 를 주면 보기 회로의 사진(ldo.png, blinker.png 들)을 그 폴더에도 둔다.
// 누를 곳은 화면의 계산을 쓰지 않고 그림의 좌표 변환(getScreenCTM)으로 찾는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { kicad } from '../src/export.ts';
import type { Circuit } from '../src/model.ts';
import { BLINKER, LDO } from '../src/samples.ts';
import { openBrowser, openCore, out, sleep, type Any, type Browser } from './open.mts';

const core = await openCore('check');
const folder = path.join(core.work, 'folder');
assert.equal((await core.tool('set_work_folder', { document: core.doc, path: folder })).ok, true);
const ai = (steps: Any[], more: Any = { done: true }) => core.apply(steps, { instance: core.instance, ...more });
await ai([LDO]);
await core.settle();

const b = await openBrowser(core);
let bad = 0;
async function check(name: string, fn: () => Promise<string | void>) {
  // 앞의 시험이 남긴 것(연 칸, 고른 것, 옮긴 보기)을 치우고 시작한다
  // 그림의 왼쪽 위 구석(빈 곳)을 눌러 그림에 초점을 두고 0 으로 전체를 본다. 스크립트로 focus() 를 부르면 샌드박스가 막는다
  if (b.isOpen()) { for (let i = 0; i < 3; i += 1) await b.key('Escape', 'Escape'); await b.click(await b.frame(`(() => { const r = document.getElementById('scene').getBoundingClientRect(); return { x: r.left + 4, y: r.top + 4 }; })()`)).catch(() => undefined); await b.key('0', 'Digit0'); await sleep(450); }
  try { const n = await fn(); console.log(`ok   ${name}${n ? `: ${n}` : ''}`); } catch (e) { bad += 1; console.log(`FAIL ${name}: ${(e as Error).stack?.split('\n').slice(0, 6).join('\n     ')}`); await b.photo(`fail-${bad}.png`).catch(() => undefined); }
}
const W = { SHIFT: 8, CTRL: 2 };
const text = (selector: string) => b.frame(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`) as Promise<string>;
const count = (selector: string) => b.frame(`document.querySelectorAll(${JSON.stringify(selector)}).length`) as Promise<number>;
/** 그림의 점(px)이 화면의 어디인지 */
const spot = (x: number, y: number) => b.frame(`(() => { const p = new DOMPoint(${x}, ${y}).matrixTransform(document.querySelector('#paper > svg').getScreenCTM()); return { x: p.x, y: p.y }; })()`) as Promise<{ x: number; y: number }>;
/** 그림 안 요소의 가운데(화면 px). 선은 그 첫 선분의 가운데다 */
const centre = (selector: string) => b.waitFor(() => b.frame(`(() => {
  const n = document.querySelector(${JSON.stringify(selector)});
  if (!n) return null;
  if (n.tagName === 'path') { const len = n.getTotalLength(); const p = n.getPointAtLength(Math.min(len / 2, 15)).matrixTransform(n.getScreenCTM()); return { x: p.x, y: p.y }; }
  const r = n.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`), selector) as Promise<{ x: number; y: number }>;
const last = async () => { await sleep(150); return ((await b.calls('setPick')).at(-1)?.params ?? null) as Any | null; };
/** 지금 고른 것: "part pt3, pin pt3.2, net n2" */
const picked = async () => ((await last())?.payload?.items as Any[] | undefined)?.map((t) => `${t.type} ${t.id}${t.pin ? `.${t.pin}` : ''}`).join(', ') ?? '';
/** 부품 번호로 부품의 record id, 넷 이름으로 넷의 id */
const circuit = async () => { const r = await core.tool('read_concept', { document: core.doc, instance: core.instance, form: 'json' }); return (r.json ?? r.body ?? JSON.parse(r.text ?? '{}')).circuit as Any; };
let c = await circuit();
const part = (ref: string) => Object.keys(c.parts).find((id) => c.parts[id].ref === ref)!;
const net = (name: string) => Object.keys(c.nets).find((id) => c.nets[id].name === name)!;
/** 마지막 toast. 앞의 것과 헷갈리지 않게 먼저 지운다 */
const told = async (go: () => Promise<unknown>, ms = 20000) => { await b.frame(`(document.getElementById('toast').hidden = true)`); await go(); return b.waitFor(() => b.frame(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`), '알리는 글', ms) as Promise<string>; };
/** 겹친 글: 부품의 글끼리, 느낌표와 아이콘, 칸을 벗어난 것 */
const crowded = () => b.frame(`(() => {
  const box = (n) => n.getBoundingClientRect();
  const hits = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  const out = [];
  // 글의 네모는 줄 높이를 담아 위아래로 넉넉하다. 글자가 실제로 있는 가운데만 본다
  const tight = (r) => ({ left: r.left, right: r.right, top: r.top + r.height * 0.22, bottom: r.bottom - r.height * 0.22, width: r.width });
  const texts = [...document.querySelectorAll('#paper text')].map((n) => ['text ' + n.textContent, tight(box(n))]);
  const marks = [...document.querySelectorAll('#over button')].filter((n) => n.style.visibility !== 'hidden').map((n) => [n.className, box(n)]);
  const all = [...texts, ...marks].filter((x) => x[1].width > 0);
  for (let i = 0; i < all.length; i += 1) for (let j = i + 1; j < all.length; j += 1) if (hits(all[i][1], all[j][1])) out.push(all[i][0] + ' / ' + all[j][0]);
  if (document.documentElement.scrollWidth > innerWidth) out.push('the page is wider than the window');
  return out;
})()`) as Promise<string[]>;
const csp = () => b.frame(`(() => { if (!window.__csp) { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); } return window.__csp; })()`) as Promise<string[]>;
const FINAL = process.env.AIC_CHECK_FINAL;
/** 사진. 앞의 시험이 남긴 알림 글(toast)은 가린다 */
const photo = async (name: string) => { await b.frame(`(document.getElementById('toast').hidden = true)`); await b.photo(name); if (FINAL) { fs.mkdirSync(FINAL, { recursive: true }); fs.copyFileSync(path.join(out, name), path.join(FINAL, name)); } };

await b.open();
await b.alone(1200, 760);
await csp();

await check('첫 그림: LDO 의 부품 일곱, 알림 없음, 아이콘 셋, 겹친 글 없음', async () => {
  assert.equal(await count('#paper [data-part].part'), 7);
  assert.equal(await count('#over .mk'), 0);
  assert.equal(await count('#tools button'), 3);
  assert.match(await text('#talk p'), /^Click a part, a pin or a wire/);
  assert.equal(await b.frame(`document.querySelector('[data-tool=notices]').getAttribute('aria-label')`), 'Nothing to look at');
  assert.deepEqual(await crowded(), []);
  await photo('ldo.png');
});

await check('넷에 마우스를 올리면 그 넷의 선과 핀이 밝아진다', async () => {
  const p = await centre(`#paper .net[data-net="${net('VOUT')}"] path.wire`);
  const o = await b.at();
  await b.move({ x: p.x + o.x, y: p.y + o.y });
  await b.waitFor(() => count('.over .hov.net'), '밝아진 넷');
  const pins = await count('.over .hov.net circle');
  assert.equal(pins, c.nets[net('VOUT')].pins.length);
  await photo('ldo-hover-vout.png');
  await b.move({ x: o.x + 5, y: o.y + 300 });
  return `${pins} pins`;
});

await check('부품, 핀, 선을 누르고 Shift 로 더한다', async () => {
  await b.click(await centre(`#paper [data-part="${part('R1')}"] > rect.hit`));
  assert.equal(await picked(), `part ${part('R1')}`);
  assert.match(await text('#talk p'), /^R1 \(resistor 1k\)/);
  await b.click(await centre(`#paper [data-part="${part('U1')}"] circle.pin[data-pin="2"]`));
  assert.equal(await picked(), `pin ${part('U1')}.2`);
  assert.match(await text('#talk p'), /U1 pin 2 \(VOUT\) on VOUT/);
  await b.click(await centre(`#paper .net[data-net="${net('VIN')}"] path.wire`), W.SHIFT);
  assert.equal(await picked(), `pin ${part('U1')}.2, net ${net('VIN')}`);
  await b.click(await centre(`#paper .pwr[data-net="${net('GND')}"]`), W.SHIFT);
  assert.equal(await picked(), `pin ${part('U1')}.2, net ${net('VIN')}, net ${net('GND')}`);
  await photo('ldo-picked.png');
  await b.key('Escape', 'Escape');
  assert.equal(await last(), null);
});

await check('빈 곳을 끌어 여럿을 고르고, 휠로 키우고, 빈 곳을 두 번 눌러 전체를 본다', async () => {
  const box = await b.frame(`(() => { const r = document.querySelector('#paper > svg').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`) as Any;
  await b.drag({ x: box.x + 6, y: box.y + 6 }, { x: box.x + box.w - 6, y: box.y + box.h - 6 });
  const all = (await picked()).split(', ');
  assert.equal(all.length, 7, all.join(', '));
  const before = await b.frame(`document.querySelector('#paper > svg').getAttribute('viewBox')`);
  await b.wheel({ x: box.x + box.w / 2, y: box.y + box.h / 2 }, -400);
  const zoomed = await b.frame(`document.querySelector('#paper > svg').getAttribute('viewBox')`);
  assert.notEqual(zoomed, before);
  await b.drag({ x: box.x + box.w / 2, y: box.y + box.h / 2 }, { x: box.x + box.w / 2 + 120, y: box.y + box.h / 2 }, { button: 'right' });
  assert.notEqual(await b.frame(`document.querySelector('#paper > svg').getAttribute('viewBox')`), zoomed);
  const empty = { x: box.x + 8, y: box.y + 8 };
  await b.click(empty);
  await b.click(empty);
  assert.equal(await b.frame(`document.querySelector('#paper > svg').getAttribute('viewBox')`), before);
});

await check('고른 핀을 말과 함께 보내면 AI 가 그 핀의 넷을 읽는다', async () => {
  await b.click(await centre(`#paper [data-part="${part('R1')}"] circle.pin[data-pin="2"]`));
  await b.press('#talk input');
  await b.send('Input.insertText', { text: 'Make this LED brighter' });
  const said = await told(() => b.key('Enter', 'Enter'));
  assert.match(said, /^Sent selection \S+ and your words to the AI/);
  const r = await core.tool('read_selection', { document: core.doc });
  const all = JSON.stringify(r);
  assert.match(all, new RegExp(`R1 \\(resistor 1k, ${part('R1')}\\), pin 2 on net LED \\(R1\\.2, D1\\.A\\)`));
  assert.match(all, /Make this LED brighter/);
  return said;
});

await check('알림: AI 가 핀을 빼면 느낌표와 목록이 나오고, 누르면 그것을 고른다', async () => {
  await ai([{ op: 'pin.disconnect', input: { pins: ['C1.1'] } }]);
  await b.waitFor(async () => (await count('#over .mk')) === 1, '느낌표');
  assert.equal(await b.frame(`document.querySelector('[data-tool=notices]').getAttribute('aria-label')`), '1 to look at');
  assert.equal(await count('#paper .mark'), 1);
  await b.press('[data-tool=notices]');
  assert.match(await text('#panel'), /To look at \(1\)C1 pin 1 is not connected/);
  await photo('ldo-notice.png');
  await b.press('#panel button.note');
  assert.equal(await picked(), `part ${part('C1')}`);
  assert.equal((await last())?.payload.note.text, 'C1 pin 1 is not connected');
  await b.key('Escape', 'Escape');
  await b.press('#over .mk');
  assert.equal(await picked(), `part ${part('C1')}`);
  await ai([{ op: 'pin.connect', input: { pins: ['C1.1'], net: 'VIN' } }]);
  await b.waitFor(async () => (await count('#over .mk')) === 0, '느낌표가 없어짐');
});

await check('쓰는 방법 칸', async () => {
  await b.press('[data-tool=manual]');
  assert.match(await text('#panel'), /^How to use/);
  assert.match(await text('#panel'), /These checks only look at the connections/);
  await b.key('Escape', 'Escape');
  assert.equal(await b.frame(`document.getElementById('panel').hidden`), true);
});

await check('내보내기: 그림(SVG, PNG), HTML, SPICE 넷리스트, 부품 목록, KiCad 회로도가 작업 폴더에 저장되고, 화면이 만든 셋은 결과물로 적힌다', async () => {
  const saved: string[] = [];
  for (const [kind, want] of [['svg', /\.svg/], ['png', /\.png/], ['html', /\.html/], ['spice', /circuit\.cir/], ['bom', /parts\.csv/], ['kicad', /circuit\.kicad_sch/]] as const) {
    await b.press('[data-tool=export]');
    const said = await told(() => b.press(`#panel [data-save=${kind}]`));
    assert.match(said, /^Saved .* to the work folder/, said);
    assert.match(said, want);
    saved.push(said.replace(/^Saved (\S+).*/, '$1'));
    // 화면이 결과물을 적으면 커서가 사람에게 온다. 놓아야 AI 가 이어서 고친다
    await core.letGo().catch(() => undefined);
  }
  const files = fs.readdirSync(folder, { recursive: true }).map(String);
  const png = files.find((f) => f.endsWith('.png'));
  assert.ok(png && fs.readFileSync(path.join(folder, png)).subarray(1, 4).toString() === 'PNG', files.join(', '));
  assert.match(fs.readFileSync(path.join(folder, files.find((f) => f.endsWith('.html'))!), 'utf8'), /<svg|data:image\/svg\+xml/);
  const cir = files.find((f) => f.endsWith('circuit.cir'));
  assert.ok(cir, files.join(', '));
  const text_ = fs.readFileSync(path.join(folder, cir), 'utf8');
  assert.match(text_, /^XU1 0 VOUT VIN AMS1117_3_3$/m);
  assert.match(text_, /^\.end$/m);
  const csv = fs.readFileSync(path.join(folder, files.find((f) => f.endsWith('parts.csv'))!), 'utf8');
  assert.match(csv, /^References,Quantity,Value,Kind,Footprint\r\n/);
  // 화면(브라우저)이 만든 KiCad 회로도는 Node 에서 같은 코드로 만든 것과 한 글자도 다르지 않다
  const sch = fs.readFileSync(path.join(folder, files.find((f) => f.endsWith('circuit.kicad_sch'))!), 'utf8');
  assert.match(sch, /^\(kicad_sch\n\t\(version 20260306\)/);
  assert.equal(sch, kicad((await circuit()) as Circuit));
  // 화면이 만든 파일 셋은 결과물(output record)로도 적힌다. 사람의 변경이라 AI 에게는 아직 합치지 않은 변경으로 보인다(그림은 코어가 결과물로 둔다)
  const read = (await core.tool('read_concept', { document: core.doc, instance: core.instance })).text as string;
  assert.match(read, /ex\d+ output added: \{"file":"file-\d+","format":"spice","name":"circuit\.cir"\}/);
  assert.match(read, /ex\d+ output added: \{"file":"file-\d+","format":"bom","name":"parts\.csv"\}/);
  assert.match(read, /ex\d+ output added: \{"file":"file-\d+","format":"kicad","name":"circuit\.kicad_sch"\}/);
  return saved.join(', ');
});

await check('555 깜박이로 다시 그린다', async () => {
  await ai([{ op: 'circuit.draw', input: { ...BLINKER.input, replace: true } }]);
  await b.waitFor(async () => (await count('#paper [data-part].part')) === 8, '부품 여덟');
  c = await circuit();
  assert.equal(await count('#over .mk'), 0);
  assert.deepEqual(await crowded(), []);
  await photo('blinker.png');
  const p = await centre(`#paper .net[data-net="${net('THR')}"] path.wire`);
  const o = await b.at();
  await b.move({ x: p.x + o.x, y: p.y + o.y });
  await b.waitFor(() => count('.over .hov.net'), '밝아진 넷');
  await photo('blinker-hover-thr.png');
  await b.move({ x: o.x + 5, y: o.y + 300 });
});

await check('좁은 화면에서도 그림과 아이콘이 들어온다', async () => {
  await b.alone(420, 760);
  await b.key('0', 'Digit0');
  assert.equal(await b.frame(`document.documentElement.scrollWidth <= innerWidth`), true);
  assert.equal(await count('#tools button'), 3);
  await photo('blinker-narrow.png');
  await b.alone(1200, 760);
});

await check('브라우저 오류와 CSP 위반이 없다', async () => {
  assert.deepEqual(await csp(), []);
  assert.deepEqual(b.problems, [], b.problems.join('\n'));
});

await b.close();
await core.close();
console.log(bad ? `${bad} failed. Pictures are in ${out}` : `all passed. Pictures are in ${out}`);
process.exit(bad ? 1 : 0);
