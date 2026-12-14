// 화면: 묶은 파일의 규칙과 고르기의 계산. 실제 브라우저로 눌러 보는 것은 check/screen.check.mts 다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pluginDir } from './load.ts';

type Any = any; // eslint-disable-line
const load = async (name: string): Promise<Any> => import(String(new URL(`../screen/${name}`, import.meta.url)));
const page: string = await (await load('page.mjs')).buildPage(pluginDir);
const { choose, emptyPick, keepPick, payloadOf, pickText } = await load('pick.js');

test('화면 파일: 바깥에서 받는 것이 없고 저작권 표시가 있고 스크립트 둘이 온전하다', () => {
  assert.deepEqual([...new Set(page.match(/\b(https?|wss?):\/\/[^\s"'`)]+/g))].sort(), ['http://www.musicxml.org/dtds/partwise.dtd', 'http://www.w3.org/1999/xlink', 'http://www.w3.org/2000/svg', 'http://www.w3.org/2000/xmlns/']);
  assert.ok(!/\beval\s*\(|\bfetch\s*\(|localStorage|soundfont/i.test(page));
  for (const want of ['abcjs 6.7.3', 'Paul Rosen and Gregory Dyke', 'Makoto Tanji', 'Arjun Barrett']) assert.ok(page.slice(0, 900).includes(want), want);
  const scripts = page.split('<script>').slice(1).map((s) => s.slice(0, s.indexOf('</script>')));
  assert.equal(scripts.length, 2);
  for (const s of scripts) assert.doesNotThrow(() => new Function(s));
  for (const f of ['page.html', 'style.css', 'main.js', 'talk.js', 'save.js', 'play.js', 'links.js']) assert.doesNotMatch(fs.readFileSync(path.join(pluginDir, 'screen', f), 'utf8').replace(/\/\/.*|\/\*[\s\S]*?\*\//g, ''), /[가-힣—·]/, f);
});

const sheet = { bars: ['b1', 'b9', 'b2'], voices: ['v1', 'v2'], cells: new Map(['b1', 'b9', 'b2'].flatMap((b) => ['v1', 'v2'].map((v) => [`${b} ${v}`, { text: 'C D E F', notes: [0, 1, 2, 3].map((i) => ({ i, from: i * 2, to: i * 2 + 1, at: i / 4 })) }]))) };
const n = (bar: string, voice: string, i: number | null) => ({ bar, voice, i });
const keys = (p: Any) => p.items.map((x: Any) => `${x.bar} ${x.voice} ${x.i ?? '*'}`);

test('고르기: 하나, 더하기와 빼기, 이어 고르기', () => {
  let p = choose(sheet, emptyPick(), [n('b1', 'v1', 2)], 'one');
  p = choose(sheet, p, [n('b9', 'v1', 1)], 'span');
  assert.deepEqual(keys(p), ['b1 v1 2', 'b1 v1 3', 'b9 v1 0', 'b9 v1 1']);
  // 음표를 모두 고르면 마디 전체가 되고, 하나를 빼면 나머지가 남는다
  p = choose(sheet, emptyPick(), [0, 1, 2, 3].map((i) => n('b1', 'v1', i)), 'one');
  assert.deepEqual(keys(p), ['b1 v1 *']);
  p = choose(sheet, p, [n('b1', 'v1', 1)], 'add');
  assert.deepEqual(keys(p), ['b1 v1 0', 'b1 v1 2', 'b1 v1 3']);
  // 마디 번호에서 다른 마디 번호까지
  const bar = (b: string) => ['v1', 'v2'].map((v) => n(b, v, null));
  p = choose(sheet, choose(sheet, emptyPick(), bar('b2'), 'one'), bar('b1'), 'span');
  assert.equal(p.items.length, 6);
  assert.deepEqual(pickText(sheet, p, String), { name: 'Bars 1 to 3', more: 'all voices' });
  assert.deepEqual(keys(choose(sheet, p, [], 'one')), []);
  assert.equal(choose(sheet, p, [], 'add'), p);
});

test('보내는 모양과, 글이 바뀐 칸은 고른 것에서 빠지는 것', () => {
  const p = choose(sheet, choose(sheet, emptyPick(), [n('b1', 'v1', 1)], 'one'), [n('b2', 'v2', null)], 'add');
  assert.deepEqual(payloadOf(sheet, p), { payload: { v: 1, cells: [{ bar: 'b1', voice: 'v1', text: 'C D E F', count: 4, notes: [{ i: 1, from: 2, to: 3 }] }, { bar: 'b2', voice: 'v2', text: 'C D E F', count: 4, notes: null }] }, records: ['b1', 'b2'] });
  const after = { ...sheet, cells: new Map(sheet.cells) };
  after.cells.set('b1 v1', { text: 'G4', notes: [] });
  assert.deepEqual(keys(keepPick(sheet, after, p)), ['b2 v2 *']);
  assert.equal(keepPick(sheet, sheet, p), p);
});
