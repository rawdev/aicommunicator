// 논리를 실제 코어와 격리 실행기(QuickJS)에 올려 본다: 설명, 읽기, 고른 것, 그림, 내용, 저장 파일, 검사, 시간.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ok } from '../../../tests/conformance/helpers.ts';
import { kicad } from './export.ts';
import { DESCRIBED, KNOWN, PACKAGE_ID, TITLE, VERSION } from './logic.ts';
import { pluginDir } from './load.ts';
import { BLINKER, LDO, synthetic } from './samples.ts';
import { SELECTION } from './say.ts';
import { call, circuitOf, netId, no, partId, read, send, snap, start, type Any } from './tools.ts';

const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
const ctx = { tempNames: [], stepIndex: 0 };

test('설명과 manifest 가 맞고, 사람과 AI 가 읽는 글이 영어이며 줄표가 없다', () => {
  const d = call('describe', []);
  assert.equal(d.id, PACKAGE_ID);
  assert.equal(manifest.id, PACKAGE_ID);
  assert.equal(d.version, VERSION);
  assert.equal(manifest.version, VERSION);
  assert.equal(manifest.title, TITLE);
  assert.equal(JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8')).version, VERSION);
  assert.deepEqual([...DESCRIBED].sort(), [...KNOWN].sort());
  assert.match(manifest.about, /not a simulator and not a PCB tool/);
  assert.match(manifest.about, /A personal plugin by rawdev\. It is not one of the official AIC plugins\./);
  const all = JSON.stringify([d, manifest]);
  assert.doesNotMatch(all, /[ㄱ-힣]/, 'Korean in the text the AI or the person reads');
  assert.doesNotMatch(all, /[—·]/);
  // 설명의 예는 모두 조작으로 받힌다
  for (const o of d.operations) {
    if (o.op.startsWith('output.')) continue;
    const base = o.op === 'circuit.draw' ? { records: {} } : null;
    if (!base) continue;
    const r = call('plan', [base, o.example, ctx]);
    assert.ok(r.changes, `${o.op}: ${r.summary}`);
  }
});

test('보기 회로 둘을 그리고 읽는다', async () => {
  const w = await start([LDO]);
  const c = await circuitOf(w);
  assert.equal(Object.keys(c.parts).length, 7);
  assert.equal(Object.keys(c.nets).length, 4);
  // 부품 번호는 content 의 ref 이고 record id 는 코어가 정한다
  assert.match(partId(c, 'U1'), /^pt\d+$/);
  assert.deepEqual(c.nets[netId(c, 'VOUT')].pins, ['U1.2', 'C2.1', 'R1.1', 'J2.1']);
  const r = await read(w);
  assert.match(r.text, /U1 \(pt\d+\) chip AMS1117-3\.3, footprint SOT-223: pins 3 VIN left, 2 VOUT right, 1 GND bottom/);
  assert.match(r.text, /VOUT \(n\d+\): U1\.VOUT, C2\.\+, R1\.1, J2\.VOUT/);
  assert.match(r.text, /GND \(n\d+\) supply 0V \(ground\)/);
  assert.doesNotMatch(r.text, /To look at/, 'the LDO has nothing to look at');
  const one_ = await read(w, { target: partId(c, 'R1') });
  assert.match(one_.text, /pin 2: net LED \(n\d+\) with D1\.A/);
  const w2 = await start([BLINKER]);
  const r2 = await read(w2);
  assert.match(r2.text, /U1 \(pt\d+\) chip NE555/);
  assert.match(r2.text, /THR \(n\d+\): U1\.THR, U1\.TRIG, R2\.2, C1\.\+/);
  assert.doesNotMatch(r2.text, /To look at/);
});

test('고른 것을 AI 가 읽는 글로 옮긴다', async () => {
  const w = await start([BLINKER]);
  const s = await snap(w);
  const c = await circuitOf(w);
  const r3 = partId(c, 'R3');
  const said = call('describeSelection', [s, { selection: { kind: SELECTION, items: [{ type: 'pin', id: r3, pin: '1' }] } }]);
  assert.equal(said.text.split('\n')[1], `R3 (resistor 470, ${r3}), pin 1 on net OUT (U1.OUT, R3.1)`);
  assert.deepEqual(said.targets, [r3]);
  const net = call('describeSelection', [s, { selection: { kind: SELECTION, items: [{ type: 'net', id: netId(c, 'THR') }, { type: 'part', id: partId(c, 'U1') }] } }]);
  assert.match(net.text, /net THR \(n\d+\) with 4 pins: U1\.THR, U1\.TRIG, R2\.2, C1\.\+/);
  assert.match(net.text, /U1 \(chip NE555, pt\d+\), footprint DIP-8: pins 8 \(VCC\) on VCC, 4 \(RESET\) on VCC, 7 \(DIS\) on DIS/);
  const gone = call('describeSelection', [s, { selection: { kind: SELECTION, items: [{ type: 'part', id: 'pt999' }] } }]);
  assert.deepEqual(gone.gone, ['pt999']);
  assert.match(gone.text, /removed after it was picked/);
  const note = call('describeSelection', [s, { selection: { kind: SELECTION, items: [], note: { text: 'R9 is not connected to anything' } } }]);
  assert.match(note.text, /The person clicked the notice: R9 is not connected to anything \(it may be solved by now\)/);
  for (const wrong of [null, { kind: 'x', items: [] }, { kind: SELECTION, items: [{ type: 'wire', id: 'n1' }] }, { kind: SELECTION, items: [{ type: 'pin', id: r3 }] }]) {
    assert.equal(call('describeSelection', [s, { selection: wrong }]).error, 'INVALID_INPUT');
  }
});

test('그림(svg, html)과 내용(text, spice, bom, kicad)', async () => {
  const w = await start([BLINKER]);
  const s = await snap(w);
  const svg = call('renderOutput', [s, { format: 'svg', revision: '7', view: { marks: true } }]);
  assert.equal(svg.ok, true);
  assert.equal(svg.fileName, 'circuit-7.svg');
  assert.match(svg.content, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg.content, /data-part="pt\d+"/);
  assert.doesNotMatch(svg.content, /<script|href=|https?:\/\/(?!www\.w3\.org)/);
  const html = call('renderOutput', [s, { format: 'html', revision: '7' }]);
  assert.equal(html.fileName, 'circuit-7.html');
  assert.match(html.content, /<!doctype html>/i);
  assert.equal(call('renderOutput', [s, { format: 'png', revision: '7' }]).error, 'UNSUPPORTED_CAPABILITY');
  assert.equal(call('renderOutput', [s, { format: 'svg', revision: '7', view: { floor: 1 } }]).error, 'INVALID_INPUT');
  const sp = call('readContent', [s, { view: { as: 'spice' } }]);
  assert.match(sp.parts[1].text, /^R1 VCC DIS 10k$/m);
  assert.match(sp.parts[1].text, /^\.end$/m);
  const b = call('readContent', [s, { view: { as: 'bom' } }]);
  assert.match(b.parts[1].text, /^References,Quantity,Value,Kind,Footprint\r\n/);
  const t = call('readContent', [s, { view: { part: 'U1' } }]);
  assert.match(t.parts[0].text, /pin 7 \(DIS\): net DIS/);
  // KiCad 회로도는 격리 실행기(QuickJS)에서 만든 것과 화면(브라우저)이 같은 코드로 만드는 것이 같아야 한다. 여기서는 Node 에서 만든 것과 견준다
  const k = call('readContent', [s, { view: { as: 'kicad' } }]);
  assert.match(k.parts[0].text, /KiCad 10 schematic/);
  assert.match(k.parts[1].text, /^\(kicad_sch\n\t\(version 20260306\)/);
  assert.equal(k.parts[1].text, kicad(await circuitOf(w)));
  assert.equal(call('readContent', [s, { view: { as: 'kicad', part: 'U1' } }]).error, 'INVALID_INPUT');
  assert.equal(call('readContent', [s, { view: { as: 'gerber' } }]).error, 'INVALID_INPUT');
  // 한 번에 싣는 한도(200,000자)를 넘는 회로는 화면의 내보내기로 저장하라고 거절한다
  const big = call('readContent', [await snap(await start([synthetic(100)])), { view: { as: 'kicad' } }]);
  assert.equal(big.error, 'RESOURCE_LIMIT');
  assert.match(big.summary, /KiCad file of this circuit is \d{3},\d{3} characters, more than read_content carries at once \(200,000\)\. The person can save it from the export menu/);
  const empty = call('renderOutput', [{ records: {} }, { format: 'svg', revision: '1' }]);
  assert.equal(empty.error, 'INVALID_STATE');
});

test('사람이 적은 글은 그림에 글자로만 들어간다', async () => {
  const w = await start([{ op: 'circuit.draw', input: { parts: [{ ref: 'U1', kind: 'chip', value: '<script>alert(1)</script>', pins: [{ n: '1', name: '<b>&"' }, { n: '2', name: 'B' }] }, { ref: 'R1', kind: 'resistor', value: "x'\"<y" }], nets: [{ name: '<i>', pins: ['U1.1', 'R1.1'] }] } }]);
  const s = await snap(w);
  const svg = call('renderOutput', [s, { format: 'svg', revision: '1' }]).content as string;
  assert.doesNotMatch(svg, /<script|<b>|<i>|<y/);
  assert.match(svg, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  const html = call('renderOutput', [s, { format: 'html', revision: '1' }]).content as string;
  assert.doesNotMatch(html, /<script>alert/);
});

test('저장 파일(output)은 이 작업의 파일만 적고, 뺄 수 있다', async () => {
  const s: Any = { records: {}, files: { 'file-1': { kind: 'text', mediaType: 'text/plain', bytes: 10, fileName: 'circuit.cir', large: false, originalRemoved: false } } };
  const add = (input: Any) => call('plan', [s, { op: 'output.add', input }, ctx]);
  assert.deepEqual(add({ file: 'file-1', format: 'spice', name: 'circuit.cir' }).changes, [{ id: '$~0.0', type: 'output', after: { file: 'file-1', format: 'spice', name: 'circuit.cir' }, prefix: 'ex' }]);
  assert.deepEqual(add({ file: 'file-1', format: 'bom' }).changes[0].after, { file: 'file-1', format: 'bom', name: 'circuit.cir' });
  assert.equal(add({ file: 'file-2', format: 'spice' }).error, 'TARGET_NOT_FOUND');
  assert.equal(add({ file: '../x', format: 'spice' }).error, 'INVALID_INPUT');
  assert.deepEqual(add({ file: 'file-1', format: 'kicad', name: 'circuit.kicad_sch' }).changes[0].after, { file: 'file-1', format: 'kicad', name: 'circuit.kicad_sch' });
  assert.equal(add({ file: 'file-1', format: 'gerber' }).error, 'INVALID_INPUT');
  await no(await start([LDO]), 'output.remove', { id: 'pt1' }, /no saved file/, 'TARGET_NOT_FOUND');
});

test('validate 는 합치기나 되돌리기로 온 틀린 회로를 막는다', async () => {
  const w = await start([LDO]);
  const s = await snap(w);
  const all = Object.keys(s.records);
  assert.deepEqual(call('validate', [s, all]), []);
  const broken = (id: string, content: Any | null) => { const records: Any = { ...s.records }; if (content) records[id] = { ...records[id], content: { ...records[id].content, ...content } }; else delete records[id]; return [...new Set((call('validate', [{ records }, [id]]) as Any[]).map((v) => v.code))]; };
  const c = await circuitOf(w);
  const vout = netId(c, 'VOUT');
  assert.deepEqual(broken(vout, { pins: ['U1.9'] }), ['no_pin']);
  assert.deepEqual(broken(vout, { pins: ['Q7.1'] }), ['no_part']);
  assert.deepEqual(broken(vout, { name: 'VIN' }), ['same_net_name']);
  assert.deepEqual(broken(vout, { pins: ['U1.2', 'J1.1'] }), ['pin_in_two_nets']);
  assert.deepEqual(broken(partId(c, 'R1'), { ref: 'C1' }), ['same_ref', 'no_part']);
  assert.deepEqual(broken(partId(c, 'R1'), { kind: 'Resistor' }), ['bad_record']);
  assert.deepEqual(broken(partId(c, 'R1'), { pins: [{ n: '1' }] }), ['bad_record']);
  assert.deepEqual(broken(vout, { power: 'five' }), ['bad_record']);
  assert.ok(broken(partId(c, 'R1'), null).includes('no_part'));
});

test('격리 실행기에서 100, 200, 300 부품의 그림도 호출 하나가 2초의 한도 안이다', async () => {
  const spend: Record<string, number> = {};
  for (const n of [100, 200, 300]) {
    const step = synthetic(n);
    let t = performance.now();
    const planned = call('plan', [{ records: {} }, step, ctx]);
    spend[`plan ${n}`] = Math.round(performance.now() - t);
    assert.ok(planned.changes, planned.summary);
    const w = await start([step]);
    const s = await snap(w);
    t = performance.now();
    const svg = call('renderOutput', [s, { format: 'svg', revision: '1', view: { marks: true } }]);
    spend[`svg ${n}`] = Math.round(performance.now() - t);
    assert.equal(svg.ok, true);
    t = performance.now();
    call('project', [s, null, []]);
    spend[`read ${n}`] = Math.round(performance.now() - t);
    // KiCad 회로도는 200,000자를 넘으면 거절하지만 그 전에 끝까지 만든다
    t = performance.now();
    assert.equal(call('readContent', [s, { view: { as: 'kicad' } }]).error, 'RESOURCE_LIMIT');
    spend[`kicad ${n}`] = Math.round(performance.now() - t);
    const c = await circuitOf(w);
    t = performance.now();
    ok(await send(w, [{ op: 'part.move', input: { part: partId(c, 'C3'), beside: 'U1.VCC' } }]));
    spend[`move ${n}`] = Math.round(performance.now() - t);
  }
  console.log(`QuickJS ms: ${JSON.stringify(spend)}`);
  // 이 PC 에서는 300 부품의 그림이 0.5초쯤이다. 느린 컴퓨터에서도 시험이 되게 한도만 본다
  for (const [k, ms] of Object.entries(spend)) assert.ok(ms < 2000, `${k} ${ms} ms`);
});
