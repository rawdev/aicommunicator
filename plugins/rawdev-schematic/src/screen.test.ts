// 화면: 묶은 파일의 규칙과 고르기의 계산. 실제 브라우저로 눌러 보는 것은 check/screen.check.mts 다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { notices } from './check.ts';
import { toLayout } from './circuit.ts';
import { schLayout } from './layout.js';
import { pluginDir } from './load.ts';
import { LDO } from './samples.ts';
import { describeSelection, MOST_PICKED, SELECTION } from './say.ts';
import { drawn, type Any } from './tools.ts';

const load = async (name: string): Promise<Any> => import(String(new URL(`../screen/${name}`, import.meta.url)));
const page: string = await (await load('page.mjs')).buildPage(pluginDir);
const { emptyPick, choose, chooseMany, keepPick, noticePick, payloadOf, nameOf, moreOf, noticeSpots, partsIn, fitView } = await load('pick.js');

test('화면 파일: 바깥에서 받는 것이 없고, 스크립트 둘이 온전하고, 화면의 글이 영어다', () => {
  // 남는 것은 SVG 의 이름공간뿐이다
  const outside = [...new Set(page.match(/\b(https?|wss?):\/\/[^\s"'`)\\]+/g))].filter((u) => !u.startsWith('http://www.w3.org/'));
  assert.deepEqual(outside, []);
  assert.ok(!/\beval\s*\(|\bfetch\s*\(|localStorage|sessionStorage|XMLHttpRequest|new Worker|<a\s|download=|window\.open/.test(page));
  assert.ok(page.slice(0, 300).includes('Circuit Diagram, a personal plugin by rawdev. MIT License.'));
  const scripts = page.split('<script>').slice(1).map((s) => s.slice(0, s.indexOf('</script>')));
  assert.equal(scripts.length, 2);
  for (const s of scripts) assert.doesNotThrow(() => new Function(s));
  // 공통 파일의 글은 첫 스크립트에 이름으로 있고, 화면 코드는 그 이름을 쓴다(따로 묶어 넣지 않는다)
  assert.match(scripts[0], /^\n\/\/ symbols:begin\n/);
  assert.match(scripts[1], /module\.exports = \{ SCH_ALIASES, SCH_FIXED, SCH_GRID/);
  assert.equal(scripts[1].includes('function schLayout('), false);
  const files = fs.readdirSync(path.join(pluginDir, 'screen')).filter((f) => f !== 'page.mjs');
  assert.equal(files.length, 9, files.join());
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(pluginDir, 'screen', f), 'utf8').replace(/(^|\s)\/\/.*|\/\*[\s\S]*?\*\//g, ''), /[가-힣—·]/, f);
});

const c = drawn(LDO);
const id = (ref: string) => Object.keys(c.parts).find((k) => c.parts[k].ref === ref)!;
const netId = (name: string) => Object.keys(c.nets).find((k) => c.nets[k].name === name)!;
const r1 = { type: 'part', id: id('R1') };
const u1pin = { type: 'pin', id: id('U1'), pin: '2' };
const vout = { type: 'net', id: netId('VOUT') };
const keys = (p: Any) => p.items.map((t: Any) => (t.pin ? `${t.id}.${t.pin}` : t.id)).join(' ');

test('고르기: 하나, 더하고 빼기, 같은 부품의 다른 핀, 끌어서 여럿', () => {
  let p = choose(emptyPick(), r1, false);
  assert.equal(keys(p), id('R1'));
  p = choose(p, u1pin, true);
  p = choose(p, { type: 'pin', id: id('U1'), pin: '3' }, true);
  assert.equal(keys(p), `${id('R1')} ${id('U1')}.2 ${id('U1')}.3`, '핀은 부품과 핀 번호로 구별한다');
  p = choose(p, u1pin, true);
  assert.equal(keys(p), `${id('R1')} ${id('U1')}.3`);
  assert.equal(keys(choose(p, null, false)), '');
  assert.equal(choose(p, null, true), p);
  assert.equal(keys(chooseMany(p, [r1, vout], true)), `${id('R1')} ${id('U1')}.3 ${vout.id}`);
  const many = Array.from({ length: MOST_PICKED + 30 }, (_, n) => ({ type: 'part', id: `other${n}` }));
  assert.equal(choose(chooseMany(emptyPick(), many, false), r1, true).items.length, MOST_PICKED);
});

test('보내는 모양을 논리가 읽고, 다시 읽은 뒤에 없는 것은 빠진다', () => {
  const pick = { items: [r1, u1pin, vout], note: { text: 'C9 is not connected to anything' } };
  const sent = payloadOf(pick);
  assert.deepEqual(sent, { payload: { kind: SELECTION, items: [r1, u1pin, vout], note: { text: 'C9 is not connected to anything' } }, records: [id('R1'), id('U1'), vout.id] });
  const said = describeSelection(c, sent.payload).text;
  assert.match(said, /R1 \(resistor 1k, pt\d+\), footprint 0603: pins 1 on VOUT, 2 on LED/);
  assert.match(said, /U1 \(chip AMS1117-3\.3, pt\d+\), pin 2 \(VOUT\) on net VOUT \(U1\.VOUT, C2\.\+, R1\.1, J2\.VOUT\)/);
  assert.match(said, /net VOUT \(n\d+\) with 4 pins/);
  assert.equal(keepPick(pick, c, [{ text: 'C9 is not connected to anything' }]), pick, '바뀐 것이 없으면 같은 값');
  const { [id('R1')]: _, ...parts } = c.parts;
  const after = keepPick(pick, { ...c, parts }, []);
  assert.equal(keys(after), `${id('U1')}.2 ${vout.id}`);
  assert.equal(after.note, null);
});

test('말하는 칸의 이름', () => {
  assert.equal(nameOf(c, r1), 'R1 (resistor 1k)');
  assert.equal(nameOf(c, u1pin), 'U1 pin 2 (VOUT)');
  assert.equal(nameOf(c, vout), 'net VOUT');
  assert.equal(moreOf(c, u1pin), 'on VOUT');
  assert.equal(moreOf(c, { type: 'net', id: netId('GND') }), '6 pins, ground');
  assert.equal(moreOf(c, r1), '0603');
});

test('알림의 표시와 알림 고르기', () => {
  const broken = drawn(LDO, { op: 'pin.disconnect', input: { pins: ['C1.1', 'R1.2'] } });
  const list = notices(broken);
  const lay = toLayout(broken);
  const L = schLayout(lay);
  const spots = noticeSpots(L, list, new Map(lay.nets.map((n, i) => [n.id, i])));
  assert.deepEqual(list.map((n) => n.text), ['C1 pin 1 is not connected', 'R1 pin 2 is not connected', 'Net LED has only one pin (D1.A)']);
  assert.equal(spots.length, 3);
  const c1 = L.parts.find((p) => p.ref === 'C1')!;
  assert.deepEqual(spots[0].at, [c1.foot.x1 + 0.8, c1.foot.y0 - 0.8]);
  assert.deepEqual(noticePick(list[2]), { items: [{ type: 'part', id: id('D1') }, { type: 'net', id: netId('LED') }], note: { text: 'Net LED has only one pin (D1.A)' } });
  // 접지가 없다는 알림은 그림의 왼쪽 위에 둔다
  const none = drawn({ op: 'circuit.draw', input: { parts: [{ ref: 'R1', kind: 'resistor' }, { ref: 'R2', kind: 'resistor' }], nets: [{ name: 'A', pins: ['R1.1', 'R2.1'] }, { name: 'B', pins: ['R1.2', 'R2.2'] }] } });
  const nl = toLayout(none);
  const NL = schLayout(nl);
  assert.deepEqual(noticeSpots(NL, notices(none), new Map()), [{ at: [NL.bounds.x0, NL.bounds.y0], list: notices(none) }]);
});

test('끈 네모 안의 부품과 처음 맞춤', () => {
  const L = schLayout(toLayout(c));
  assert.equal(partsIn(L, L.bounds).length, 7);
  assert.deepEqual(partsIn(L, { x0: 1e5, y0: 0, x1: 1e5 + 1, y1: 1 }), []);
  const b = { x0: -30, y0: -30, x1: 870, y1: 400 };
  for (const [w, h] of [[1180, 700], [372, 560], [600, 200], [200, 900]]) {
    const v = fitView(b, w, h, 0);
    const px = (x: number, y: number) => [(x - v.cx) / v.k + w / 2, (y - v.cy) / v.k + h / 2];
    const [[left, top], [right, bottom]] = [px(b.x0, b.y0), px(b.x1, b.y1)];
    const told = `${w}x${h}: ${[left, top, right, bottom].map(Math.round)}`;
    assert.ok(left >= 23.9 && top >= 23.9 && right <= w - 23.9 && bottom <= h - 23.9, told);
    assert.ok(Math.min(left - 24, top - 24) < 0.1, told);
  }
  // 작은 그림은 2.5 배까지만 키운다
  assert.equal(fitView({ x0: 0, y0: 0, x1: 10, y1: 10 }, 1000, 1000, 0).k, 0.4);
});
