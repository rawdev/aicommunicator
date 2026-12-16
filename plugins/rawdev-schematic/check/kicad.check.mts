// 내보낸 KiCad 회로도를 실제 KiCad 10(kicad-cli)으로 열어 본다. npm test 에는 넣지 않는다. kicad-cli 가 없으면 건너뛴다.
//   node --import tsx plugins/rawdev-schematic/check/kicad.check.mts
//   KICAD_CLI=<kicad-cli 의 경로> 를 주면 그것을 쓴다. 없으면 winget 이 까는 곳들과 PATH 를 본다.
//   AIC_CHECK_OUT=<폴더> 에 만든 파일(.kicad_sch, 넷리스트, ERC 보고)을 둔다. 없으면 임시 폴더다.
//   AIC_CHECK_SHOTS=<폴더> 를 주면 LDO 와 555 를 KiCad 가 그린 그림(kicad-ldo.svg, kicad-555.svg)과, Edge 나 Chrome 이 있으면 그 PNG 를 둔다.
// kicad-cli 는 KICAD_DOCUMENTS_HOME 이 있는 폴더를 가리키지 않으면 멈추므로(문서 폴더를 만들지 못할 때) 없으면 출력 폴더 안에 만들어 준다.
//
// 회로마다 하는 것:
//   1) sch export netlist 의 넷마다 핀의 모임이 회로의 넷과 같은지(전원 기호 #PWR 는 빼고, 넷에 없는 핀은 홀로 있는지).
//   2) sch upgrade 로 KiCad 가 다시 저장한 파일의 넷도 같은지(KiCad 가 읽다가 버리는 것이 없는지).
//   3) sch erc 의 결과를 종류별로 적는다. 아래 EXPLAINED 밖의 종류가 나오면 실패다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { kicad } from '../src/export.ts';
import type { Circuit } from '../src/model.ts';
import { ATTINY, BLINKER, KINDS, LDO, synthetic } from '../src/samples.ts';
import { drawn, kids, sexpr, value } from '../src/tools.ts';

/** ERC 가 내는 것 가운데 까닭을 아는 것. 내보내기의 잘못이 아니라 회로나 KiCad 설정에서 오는 것이다 */
const EXPLAINED: Record<string, string> = {
  power_pin_not_driven: 'Every pin is passive (the circuit does not say which pin drives a supply), so KiCad finds nothing that drives a supply net. Add a PWR_FLAG in KiCad, or set the pin types',
  lib_symbol_issues: 'The symbols are inside the file, not in a symbol library that this KiCad knows',
  footprint_link_issues: 'The footprint is not a Library:Name that this KiCad knows (such as 0805, or a library missing from the table)',
  isolated_pin_label: 'A net with one pin (the one_pin notice of the plugin)',
  pin_not_connected: 'A pin on no net that is not marked nc (the unconnected notice of the plugin)',
};

const CLI = [process.env.KICAD_CLI, path.join(os.homedir(), 'AppData/Local/Programs/KiCad/10.0/bin/kicad-cli.exe'), 'C:/Program Files/KiCad/10.0/bin/kicad-cli.exe', '/usr/bin/kicad-cli', '/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli']
  .filter((p): p is string => !!p).find((p) => fs.existsSync(p)) ?? 'kicad-cli';
const out = process.env.AIC_CHECK_OUT ?? fs.mkdtempSync(path.join(os.tmpdir(), 'aic-schematic-kicad-'));
fs.mkdirSync(out, { recursive: true });
const env = { ...process.env, KICAD_DOCUMENTS_HOME: process.env.KICAD_DOCUMENTS_HOME ?? path.join(out, 'kicad-documents') };
fs.mkdirSync(env.KICAD_DOCUMENTS_HOME, { recursive: true });
const cli = (...args: string[]) => execFileSync(CLI, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let version = '';
try { version = cli('version').trim(); } catch { console.log(`kicad-cli is not here (${CLI}), so the KiCad check is skipped. Set KICAD_CLI to its path`); process.exit(0); }
console.log(`KiCad ${version}, files in ${out}`);

/** 넷리스트의 넷: 이름과 핀(부품 번호.핀 번호). 전원 기호(#PWR)는 뺀다 */
function netlist(file: string): { name: string; pins: string[] }[] {
  const top = sexpr(fs.readFileSync(file, 'utf8'));
  return kids(kids(top, 'nets')[0], 'net').map((n) => ({
    name: value(n, 'name') ?? '',
    pins: kids(n, 'node').map((d) => `${value(d, 'ref')}.${value(d, 'pin')}`).filter((p) => !p.startsWith('#')).sort(),
  }));
}
/** KiCad 의 넷이 회로의 넷과 같은지. 다른 곳을 글로 돌려준다 */
function compare(c: Circuit, got: { name: string; pins: string[] }[]): string[] {
  const problems: string[] = [];
  const byPin = new Map<string, { name: string; pins: string[] }>();
  for (const k of got) for (const p of k.pins) byPin.set(p, k);
  for (const n of Object.values(c.nets)) {
    const want = [...n.pins].sort();
    const k = byPin.get(want[0]);
    if (!k) problems.push(`${n.name}: ${want[0]} is in no KiCad net`);
    else if (JSON.stringify(k.pins) !== JSON.stringify(want)) problems.push(`${n.name}: ${want.join(' ')}, but KiCad ${k.name} has ${k.pins.join(' ')}`);
  }
  const onNet = new Set(Object.values(c.nets).flatMap((n) => n.pins));
  for (const k of got) if (k.pins.length > 1 && !k.pins.some((p) => onNet.has(p))) problems.push(`KiCad ${k.name} joins pins that are on no net: ${k.pins.join(' ')}`);
  return problems;
}

// attiny-fixed 는 U1, U2 를 고정하고 C1 의 5V 핀을 U1.VIN 과 2 칸 떨어져 마주 보게 둔다(돌린 전원 기호, 0.1.1)
const facing = [{ op: 'part.move', input: { part: 'U1', at: [34, 8] } }, { op: 'part.move', input: { part: 'U2', at: [30, 34] } }, { op: 'part.move', input: { part: 'C1', at: [23, 7], turn: 180 } }];
const circuits: [string, { op: string; input: unknown }[]][] = [['ldo', [LDO]], ['555', [BLINKER]], ['300-parts', [synthetic(300)]], ['every-kind', [KINDS]], ['attiny', [ATTINY]], ['attiny-fixed', [ATTINY, ...facing]]];
let bad = 0;
for (const [name, steps] of circuits) {
  const c = drawn(...steps);
  const sch = path.join(out, `${name}.kicad_sch`);
  fs.writeFileSync(sch, kicad(c, name, name));
  const lines: string[] = [];
  try {
    cli('sch', 'export', 'netlist', '-o', path.join(out, `${name}.net`), sch);
    const got = netlist(path.join(out, `${name}.net`));
    const problems = compare(c, got);
    assert.deepEqual(problems, [], `${name}: ${problems.slice(0, 10).join('\n')}`);
    lines.push(`${Object.keys(c.nets).length} nets match (KiCad has ${got.length}, the rest are single pins left open)`);

    const again = path.join(out, `${name}-saved-by-kicad.kicad_sch`);
    fs.copyFileSync(sch, again);
    cli('sch', 'upgrade', '--force', again);
    cli('sch', 'export', 'netlist', '-o', path.join(out, `${name}-saved-by-kicad.net`), again);
    assert.deepEqual(compare(c, netlist(path.join(out, `${name}-saved-by-kicad.net`))), [], `${name} after KiCad saves it again`);
    lines.push('the same after KiCad saves it again');

    cli('sch', 'erc', '--format', 'json', '--severity-all', '-o', path.join(out, `${name}.erc.json`), sch);
    const erc = JSON.parse(fs.readFileSync(path.join(out, `${name}.erc.json`), 'utf8')) as { sheets: { violations: { type: string; severity: string }[] }[] };
    const counts = new Map<string, number>();
    for (const v of erc.sheets.flatMap((s) => s.violations)) counts.set(`${v.type} (${v.severity})`, (counts.get(`${v.type} (${v.severity})`) ?? 0) + 1);
    const odd = [...counts.keys()].filter((k) => !EXPLAINED[k.replace(/ \(.*/, '')]);
    lines.push(`ERC: ${[...counts].map(([k, n]) => `${k} ${n}`).join(', ') || 'nothing'}`);
    assert.deepEqual(odd, [], `${name}: ERC found something not explained`);
    console.log(`ok   ${name}: ${lines.join('; ')}`);
  } catch (e) {
    bad += 1;
    console.log(`FAIL ${name}: ${lines.join('; ')}\n     ${(e as Error).message.split('\n').slice(0, 12).join('\n     ')}`);
  }
}
console.log('ERC kinds and why they are expected:');
for (const [k, why] of Object.entries(EXPLAINED)) console.log(`  ${k}: ${why}`);

// KiCad 이 그린 그림. 종이 전체의 SVG 와, 그림 부분만 자른 PNG
const shots = process.env.AIC_CHECK_SHOTS;
if (shots) {
  fs.mkdirSync(shots, { recursive: true });
  const browser = [process.env.AIC_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium']
    .filter((p): p is string => !!p).find((p) => fs.existsSync(p));
  for (const name of ['ldo', '555']) {
    const svgDir = path.join(out, 'svg');
    cli('sch', 'export', 'svg', '-o', svgDir, path.join(out, `${name}.kicad_sch`));
    const svg = fs.readFileSync(path.join(svgDir, `${name}.svg`), 'utf8');
    fs.writeFileSync(path.join(shots, `kicad-${name}.svg`), svg);
    if (!browser) { console.log(`kicad-${name}.svg saved; no Edge or Chrome for the PNG`); continue; }
    // 그림 부분: lib_symbols 밖의 모든 좌표(at, xy)를 둘러싼 네모에 8mm 를 더한다
    const body = fs.readFileSync(path.join(out, `${name}.kicad_sch`), 'utf8').split('\n\t)\n').slice(1).join('\n');
    const xs: number[] = [];
    const ys: number[] = [];
    for (const m of body.matchAll(/\((?:at|xy) (-?[\d.]+) (-?[\d.]+)/g)) { xs.push(Number(m[1])); ys.push(Number(m[2])); }
    const box = [Math.min(...xs) - 8, Math.min(...ys) - 8, Math.max(...xs) - Math.min(...xs) + 16, Math.max(...ys) - Math.min(...ys) + 16];
    const [w, h] = [Math.round(box[2] * 16), Math.round(box[3] * 16)];
    const cropped = svg.replace(/width="[\d.]+mm" height="[\d.]+mm" viewBox="[^"]+"/, `width="${w}" height="${h}" viewBox="${box.join(' ')}"`);
    fs.writeFileSync(path.join(out, `crop-${name}.svg`), cropped);
    const page = path.join(out, `crop-${name}.html`);
    fs.writeFileSync(page, `<!doctype html><html><body style="margin:0;background:#fff"><img src="crop-${name}.svg" width="${w}" height="${h}" style="display:block"></body></html>`);
    const png = path.join(shots, `kicad-${name}.png`);
    execFileSync(browser, ['--headless', '--disable-gpu', '--hide-scrollbars', `--screenshot=${png}`, `--window-size=${w},${h}`, `file:///${page.replace(/\\/g, '/')}`], { stdio: 'ignore' });
    console.log(`saved kicad-${name}.svg and kicad-${name}.png (${w}x${h}) in ${shots}`);
  }
}
if (bad) { console.log(`${bad} failed`); process.exitCode = 1; } else console.log('all ok');
