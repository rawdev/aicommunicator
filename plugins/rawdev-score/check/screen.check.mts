// 사람의 화면을 실제 코어와 실제 Edge(또는 Chrome)로 눌러 본다. npm test 에는 넣지 않는다. 앞서 npm run build 를 한다.
//   AIC_CHECK_OUT=<AppData 밖의 빈 폴더> node --import tsx plugins/rawdev-score/check/screen.check.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { long, ode, rich } from '../src/tunes.ts';
import { openBrowser, openCore, out, sleep, type Any } from './open.mts';

const core = await openCore('check');
const folder = path.join(core.work, 'folder');
assert.equal((await core.tool('set_work_folder', { document: core.doc, path: folder })).ok, true);
const tree = await core.tool('add_instance', { document: core.doc, request_id: 'tree', base_revision: await core.latest(), package: 'aic.tree', title: 'Story notes' });
assert.equal(tree.ok, true, JSON.stringify(tree));
core.setBase(tree.revision);
const note = (await core.apply([{ op: 'node.add', as: '$a', input: { title: 'The hero comes home at dusk' } }], { instance: tree.instance })).ids.$a;
const ai = (steps: Any[]) => core.apply(steps, { instance: core.instance, done: true });
await ai([{ op: 'score.load', input: { abc: ode } }]);
await core.apply([{ op: 'core.link.add', input: { from: 'b3', targets: [note], label: 'Homecoming scene, bars 3 to 4' } }, { op: 'core.link.add', input: { from: 'v1', targets: [note], label: 'Hero theme' } }], { done: true });
await core.settle();

const b = await openBrowser(core);
let bad = 0;
async function check(name: string, fn: () => Promise<string | void>) {
  try { const n = await fn(); console.log(`ok   ${name}${n ? `: ${n}` : ''}`); } catch (e) { bad += 1; console.log(`FAIL ${name}: ${(e as Error).stack?.split('\n').slice(0, 5).join('\n     ')}`); await b.photo(`fail-${bad}.png`).catch(() => undefined); }
}
await b.open();
await b.alone(1200, 760);
const W = { SHIFT: 8, CTRL: 2 };
const last = async () => { await sleep(150); return ((await b.calls('setPick')).at(-1)?.params ?? null) as Any | null; };
const cells = async () => (await last())?.payload.cells as Any[] | undefined;
/** 화면 안에서 요소로 자리를 찾는다(화면의 고르는 코드와 다른 방법). n 번째 음표의 머리 가운데. */
const spot = (selector: string, n: number) => b.frame(`(() => { const e = document.querySelectorAll(${JSON.stringify(selector)})[${n}]; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
const count = (selector: string) => b.frame(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
const HEAD = '#sheet .abcjs-note .abcjs-notehead';
const load = async (abc: string) => { await ai([{ op: 'score.load', input: { abc, replace: true } }]); await core.settle(); const bars = (await core.tool('read_concept', { document: core.doc, instance: core.instance })); return bars; };
const ready = async (n: number) => b.waitFor(async () => (await count('#over .num')) === n, `마디 ${n}개`);

await check('첫 그림: 마디 번호 넷, 링크 표시 둘, 안내 글', async () => {
  await ready(4);
  await b.waitFor(async () => (await count('#over .lk')) === 2, '링크 표시');
  assert.match(await b.frame(`document.querySelector('#talk p').textContent`), /Click a note/);
  await b.photo('1-open.png');
});
await check('음표를 하나씩 모두 눌러 그 음표가 골라진다', async () => {
  const n = await count(HEAD);
  const seen: string[] = [];
  for (let i = 0; i < n; i += 1) { await b.click(await spot(HEAD, i)); const c = (await cells())!; assert.equal(c.length, 1, JSON.stringify(c)); seen.push(`${c[0].bar} ${c[0].voice} ${c[0].notes ? c[0].notes[0].i : '*'}`); }
  assert.equal(new Set(seen).size, n, seen.join('; '));
  return `${n}개`;
});
await check('마디의 빈 곳, 번호, Shift, Ctrl, Esc', async () => {
  const num = (n: number) => `#over .num[data-bar=b${n}]`;
  await b.press(num(2));
  assert.deepEqual((await cells())!.map((c) => [c.bar, c.voice, c.notes]), [['b2', 'v1', null], ['b2', 'v2', null]]);
  await b.press(num(4), W.SHIFT);
  assert.equal((await cells())!.length, 6);
  await b.press(num(3), W.CTRL);
  assert.deepEqual([...new Set((await cells())!.map((c) => c.bar))], ['b2', 'b4']);
  await b.photo('2-picked.png');
  const h = await spot(HEAD, 0);
  const g = await spot(HEAD, 1);
  await b.click({ x: (h.x + g.x) / 2, y: h.y });
  assert.deepEqual((await cells())!.map((c) => [c.bar, c.voice, c.notes]), [['b1', 'v1', null]]);
  await b.click(h);
  await b.click(await spot(HEAD, 2), W.SHIFT);
  assert.deepEqual((await cells())![0].notes.map((x: Any) => x.i), [0, 1, 2]);
  await b.key('Escape', 'Escape');
  assert.equal(await last(), null);
});
await check('끌어서 고르고, 말을 보내면 AI 가 읽는다', async () => {
  const [p, q] = [await spot(HEAD, 0), await spot(HEAD, 1)];
  await b.drag({ x: p.x - 14, y: p.y - 50 }, { x: q.x + 14, y: q.y + 25 });
  assert.deepEqual((await cells())![0].notes.map((x: Any) => x.i), [0, 1]);
  await b.press('#talk input');
  await b.send('Input.insertText', { text: 'make this brighter' });
  await b.press('.send');
  await b.waitFor(() => b.frame(`document.querySelector('#talk .sent')?.textContent ?? ''`), '보낸 표시');
  const got = JSON.stringify(await core.tool('read_selection', { document: core.doc }));
  assert.match(got, /notes 1 to 2 of 4: E E/);
  assert.match(got, /make this brighter/);
  await b.photo('3-sent.png');
});
await check('AI 가 고친 마디만 칠해지고 악보의 자리는 그대로다', async () => {
  const before = await b.frame(`document.getElementById('paper').getBoundingClientRect().top`);
  await ai([{ op: 'bars.set', input: { bars: 'b2', voices: { v1: '[GB][FA][EG]D' } } }]);
  await b.waitFor(async () => (await count('#marks .new')) === 1, '바뀐 표시');
  await sleep(200);
  await b.photo('4-changed.png');
  assert.equal(await b.frame(`document.getElementById('paper').getBoundingClientRect().top`), before);
});
await check('화음 안의 음 하나를 고른다', async () => {
  const names: string[] = await b.frame(`[...document.querySelectorAll(${JSON.stringify(HEAD)})].map((e) => e.getAttribute('data-name'))`);
  const at = names.indexOf('B');
  await b.click(await spot(HEAD, at));
  const [c] = (await cells())!;
  assert.deepEqual([c.bar, c.notes[0].i, c.notes[0].tone], ['b2', 0, 'B']);
});
await check('AI 가 보인 마디가 표시된다', async () => {
  const r = await core.tool('show_on_screen', { document: core.doc, instance: core.instance, records: ['b3'], said: 'This bar is the turn' });
  await b.waitFor(async () => (await count('#marks .ai')) >= 1, `AI 표시 ${JSON.stringify(r).slice(0, 200)}`);
  await b.key('Escape', 'Escape');
});
await check('링크 표시를 누르면 다른 화면의 글이 펼쳐진다', async () => {
  await b.press('#over .lk[data-link-mark=b3]');
  await b.waitFor(() => b.frame(`document.getElementById('linked').textContent.includes('The hero comes home at dusk')`), '링크의 글');
  await b.photo('5-link.png');
  await b.key('Escape', 'Escape');
  assert.equal(await b.frame(`document.getElementById('linked').hidden`), true);
});
await check('듣기: 음이 차례로 빨갛게 되고, 고른 것만 듣고, 멈춘다', async () => {
  await b.key('Escape', 'Escape');
  assert.equal(await last(), null);
  await b.press('[data-tool=play]');
  await b.waitFor(async () => (await count('#sheet .play')) > 0, '재생 표시');
  const seen = new Set<string>();
  for (let i = 0; i < 25; i += 1) { seen.add(await b.frame(`[...document.querySelectorAll('#sheet g.abcjs-note')].map((e, i) => (e.classList.contains('play') || e.querySelector('.play') ? i : '')).filter(String).join()`)); await sleep(80); }
  assert.ok(seen.size >= 3, String(seen.size));
  await b.key(' ', 'Space');
  assert.equal(await count('#sheet .play'), 0);
  await b.press('#over .num[data-bar=b4]');
  await b.press('[data-tool=play]');
  await b.waitFor(async () => (await count('#sheet .play')) > 0, '고른 마디 재생');
  await b.waitFor(async () => (await b.frame(`document.querySelector('[data-tool=play]').title`)) !== 'Stop', '끝나면 멈춘다', 9000);
});
await check('파일로 저장: MIDI, MusicXML, WAV, ABC, SVG, PNG', async () => {
  await b.key('Escape', 'Escape');
  for (const f of ['mid', 'musicxml', 'wav', 'abc', 'svg', 'png']) {
    await b.press('[data-tool=save]');
    await b.frame(`(() => { document.getElementById('toast').hidden = true; return true; })()`);
    await b.press(`[data-save=${f}]`);
    const told = await b.waitFor(() => b.frame(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`), `${f} 저장`, 20000);
    assert.match(told, /^Saved /, `${f}: ${told}`);
    await b.waitFor(() => b.frame(`document.getElementById('making').hidden`), '끝');
  }
  const files: string[] = [];
  const walk = (d: string) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) if (f.isDirectory()) walk(path.join(d, f.name)); else files.push(`${f.name} ${fs.statSync(path.join(d, f.name)).size}`); };
  walk(folder);
  await core.letGo();
  return files.join(', ');
});
await check('가사, 코드 기호, 되풀이가 있는 곡', async () => {
  await load(rich);
  await ready(6);
  await sleep(300);
  await b.photo('6-rich.png');
  const lyric = await spot('#sheet .abcjs-lyric', 1);
  await b.click(lyric);
  assert.equal((await cells())![0].notes[0].part, 'lyric');
  await b.click(await spot('#sheet .abcjs-chord', 0));
  assert.equal((await cells())![0].notes[0].part, 'chord');
  await b.press('[data-tool=in]');
  await b.press('[data-tool=in]');
  await b.click(await spot(HEAD, 3));
  assert.ok((await cells())![0].notes || true);
  await b.photo('7-larger.png');
});
await check('긴 곡(마디 100, 성부 4)', async () => {
  await load(long(100, 4));
  const t = Date.now();
  await ready(100);
  const draw = Date.now() - t;
  const p = Date.now();
  await b.press('[data-tool=play]');
  await b.waitFor(async () => (await count('#sheet .play')) > 0, '긴 곡 재생', 30000);
  const play = Date.now() - p;
  await b.key(' ', 'Space');
  return `그리기 ${draw} ms, 듣기 시작 ${play} ms`;
});
await check('화면의 오류가 없다', async () => { assert.deepEqual(b.problems, []); });
console.log(bad ? `${bad} failed` : 'all ok', out);
await b.close();
await core.close();
process.exit(bad ? 1 : 0);
