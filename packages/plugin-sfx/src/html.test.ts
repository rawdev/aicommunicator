// 혼자 열리는 HTML 파일(renderOutput 의 html, docs/ko/plugins/sfx.md 8절)의 고정 스크립트, 데이터 칸, CSP.
// 형식과 글 바꿔 적기는 실제 코어 엔진과 격리 실행기에서 보고, 재생은 파일에 든 고정 스크립트를 node:vm 의 가짜 문서와 가짜 AudioContext 로
// 그대로 돌린다. 실제 브라우저에서 여는 확인은 check/html.check.mjs 가 한다(npm test 밖).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import type { StateSnapshot } from '@aic/plugin-sdk';
import { pluginSnapshot } from '../../core/src/index.ts';
import { ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { pageJson, PAGE_CSP } from './html.ts';
import { pluginDir, sfxPlugin, SYNTH_BLOCK } from './load.ts';
import type { ScreenJson } from './logic.ts';
import { buildModel, synthLayer, synthSound } from './model.ts';
import { PAGE_SCRIPT, PAGE_SCRIPT_SHA256 } from './page-script.js';
import { sfxPageScript } from './player.js';
import { SFX_RATE, sfxQuantize, sfxRender } from './synth.js';

const snapOf = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(sfxPlugin, method as 'describe', args as []) as any;
const screen = async (w: World) => (await w.reads.readConcept(w.ai, null, null, { forScreen: true })).body as ScreenJson;
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('base64');
// 줄 나눔 글자 둘. 도구가 바꿔 적지 않게 수로 만든다
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const cspFor = (hash: string) => `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'`;

/** 파일의 한 부분. 앞 글 다음부터 뒤 글 앞까지. */
function between(text: string, start: string, end: string): string {
  const a = text.indexOf(start);
  assert.ok(a >= 0, `${start} 가 없다`);
  const b = text.indexOf(end, a + start.length);
  assert.ok(b >= 0, `${end} 가 없다`);
  return text.slice(a + start.length, b);
}
const dataBlock = (html: string) => between(html, '<script type="application/json" id="sfx-data">', '</script>');
const scriptBlock = (html: string) => between(html, '\n<script>', '</script>\n</body>');
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;
/** 파일 하나의 "// name:begin" 부터 "// name:end" 바로 앞까지. 줄 끝은 LF 로 맞춘다. */
function region(file: string, name: string): string {
  const t = fs.readFileSync(path.join(pluginDir, file), 'utf8').replace(/\r\n/g, '\n');
  const a = t.indexOf(`// ${name}:begin`);
  const b = t.indexOf(`// ${name}:end`);
  assert.ok(a >= 0 && b > a, `${file} 에 ${name}:begin 과 ${name}:end 표시가 있다`);
  return t.slice(a, b);
}

// 스크립트를 끝내거나 HTML 의 읽기 상태를 바꾸려는 이름들
const NASTY = ['</script>', '</SCRIPT >', '<!--', '<script>alert(1)</script>', `"'&`, `a${LS}b${PS}c`];

async function nastyWork() {
  const w = await world('sqlite::memory:', [sfxPlugin]);
  ok(await w.apply(w.ai, w.first, [{ op: 'sample.add', input: { sample: 'retro' } }]));
  ok(await w.apply(w.ai, await w.latest(), NASTY.map((name, i) => ({ op: 'sound.add', input: { name, layers: [{ wave: 'square', length: 0.05 + i * 0.01, name: `${name} layer` }] } }))));
  return w;
}

// --- 고정 스크립트 ---

test('고정 스크립트(page-script.js)가 synth.js 와 player.js 의 표시 사이 글로 만든 것과 같고, sha256 이 맞으며, 작업의 글이 들 곳이 없다', () => {
  assert.ok(SYNTH_BLOCK.startsWith('// synth:begin\n'));
  assert.equal(region('src/synth.js', 'synth'), SYNTH_BLOCK);
  assert.equal(PAGE_SCRIPT, sfxPageScript(SYNTH_BLOCK, region('src/player.js', 'player')), 'node packages/plugin-sfx/build.mjs 로 다시 만든다');
  assert.equal(PAGE_SCRIPT_SHA256, sha256(PAGE_SCRIPT), 'node packages/plugin-sfx/build.mjs 로 다시 만든다');
  assert.equal(PAGE_CSP, cspFor(PAGE_SCRIPT_SHA256));
  // 스크립트 안에서 HTML 의 읽기 상태를 바꾸는 글이 없다
  assert.doesNotMatch(PAGE_SCRIPT, /<\/script|<!--|<script/i);
  assert.ok(PAGE_SCRIPT.includes('function sfxRender') && PAGE_SCRIPT.includes('function sfxPlayerStart'));
  assert.ok(PAGE_SCRIPT.includes("JSON.parse(doc.getElementById('sfx-data').textContent)"), '합성 값은 데이터 칸에서 읽는다');
});

// --- 글 바꿔 적기와 CSP ---

test('출력 html: 이름의 </script>, <!--, 따옴표, 줄 나눔 글자가 스크립트를 끝내지 못하고, 실행되는 글은 고정 스크립트뿐이며 CSP 가 그 hash 만 허락한다', async () => {
  const w = await nastyWork();
  const s = await snapOf(w);
  const out = callExtra('renderOutput', [s, { format: 'html', revision: 'h3' }]);
  assert.equal(out.ok, true);
  const page: string = out.content;
  // script 는 데이터 칸과 고정 스크립트 둘뿐이고, 닫는 태그도 둘이다
  assert.equal(count(page, /<script/gi), 2);
  assert.equal(count(page, /<\/script/gi), 2);
  assert.equal(count(page, /<!--/g), 1, '주석은 출처 한 줄뿐이다');
  // 실행되는 글은 고정 스크립트와 바이트까지 같고 CSP 의 hash 가 그 글의 sha256 이다
  const script = scriptBlock(page);
  assert.equal(script, PAGE_SCRIPT);
  assert.equal(sha256(script), PAGE_SCRIPT_SHA256);
  assert.ok(page.includes(`<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${cspFor(sha256(script))}">\n`), 'CSP 는 charset 바로 다음이다');
  // 데이터 칸은 <, >, &, 줄 나눔 글자를 날것으로 담지 않고, 읽으면 합성 값과 같다
  const data = dataBlock(page);
  assert.doesNotMatch(data, new RegExp(`[<>&${LS}${PS}]`));
  const m = buildModel(s);
  const want = m.sounds.map((n) => ({ id: n.id, name: n.c.name, ...synthSound(n.c), layers: n.layers.map(synthLayer) }));
  assert.deepEqual(JSON.parse(data), want);
  assert.deepEqual(JSON.parse(data).slice(5).map((x: { name: string }) => x.name), NASTY);
  assert.equal(pageJson(want), data);
  // 보이는 이름은 바꿔 적는다
  const names = [...page.matchAll(/<span class="name">([\s\S]*?)<\/span>/g)].map((x) => x[1]);
  assert.deepEqual(names.slice(5), ['&lt;/script&gt;', '&lt;/SCRIPT &gt;', '&lt;!--', '&lt;script&gt;alert(1)&lt;/script&gt;', `&quot;'&amp;`, `a${LS}b${PS}c`]);
  // 출처 주석에 -- 가 남지 않는다
  const other = callExtra('renderOutput', [s, { format: 'html', revision: 'h3--->x' }]).content as string;
  assert.ok(other.includes('<!-- aic.sfx 0.1.3; revision h3- - ->x -->'));
  assert.equal(count(other, /-->/g), 1);
});

test('출력 html: 바깥 주소가 없다(src, href, link, @import, url(), 글꼴, CDN)', async () => {
  const page = callExtra('renderOutput', [await snapOf(await nastyWork()), { format: 'html' }]).content as string;
  assert.doesNotMatch(page, /https?:|\/\/[a-z0-9.-]+\.[a-z]{2,}\//i, 'http 주소가 하나도 없다');
  assert.doesNotMatch(page, /\s(src|href|action|formaction|srcset|poster)\s*=/i);
  assert.doesNotMatch(page, /<link\b|<iframe\b|<object\b|<embed\b|<img\b|<audio\b|<base\b|@import|@font-face|url\(/i);
  assert.doesNotMatch(page, /base64|data:/, '소리 바이트를 담지 않는다');
});

// --- 재생: 고정 스크립트를 가짜 문서에서 그대로 돌린다 ---

/** 페이지의 고정 스크립트를 node:vm 에서 돌린다. 문서에는 데이터 칸과 재생 버튼만 있고, AudioContext 는 받은 값을 적어 둔다. */
function runPage(page: string) {
  const calls: string[] = [];
  const copied: Float32Array[] = [];
  const buttons = [...page.matchAll(/<button type="button" data-i="(\d+)"( disabled)?>/g)].map((x) => {
    const handlers: Array<() => void> = [];
    return { dataset: { i: x[1] }, disabled: Boolean(x[2]), handlers, addEventListener: (type: string, f: () => void) => type === 'click' && handlers.push(f) };
  });
  const data = dataBlock(page);
  const doc = {
    getElementById: (id: string) => (id === 'sfx-data' ? { textContent: data } : null),
    querySelectorAll: (q: string) => {
      assert.equal(q, 'button[data-i]');
      return buttons;
    },
  };
  class FakeContext {
    state = 'suspended';
    destination = { kind: 'destination' };
    constructor() {
      calls.push('context');
    }
    resume() {
      calls.push('resume');
      this.state = 'running';
    }
    createBuffer(channels: number, length: number, rate: number) {
      calls.push(`buffer ${channels} ${length} ${rate}`);
      return { copyToChannel: (src: Float32Array, ch: number) => { calls.push(`copy ${ch}`); copied.push(new Float32Array(src)); } };
    }
    createBufferSource() {
      const n = { buffer: null as unknown, connect: (to: unknown) => calls.push(`connect ${to === this.destination}`), start: () => calls.push('start'), stop: () => calls.push('stop') };
      return n;
    }
  }
  const env = vm.createContext({ document: doc, window: { AudioContext: FakeContext } });
  vm.runInContext(scriptBlock(page), env);
  // 실제 브라우저처럼 꺼진 버튼은 누름을 받지 않는다
  const press = (i: number) => {
    if (!buttons[i].disabled) for (const f of buttons[i].handlers) f();
  };
  return { calls, copied, buttons, press, env };
}

test('출력 html 의 재생: 고정 스크립트가 데이터 칸을 읽어, 누른 효과음의 sfxQuantize(sfxRender(...)) 를 표본 하나까지 같게 Web Audio 에 넣는다', async () => {
  const w = await nastyWork();
  const page = callExtra('renderOutput', [await snapOf(w), { format: 'html' }]).content as string;
  const p = runPage(page);
  assert.equal(p.buttons.length, 11);
  assert.ok(p.buttons.every((b) => b.handlers.length === 1), '버튼마다 누름을 받는다');
  assert.deepEqual(p.calls, [], '누르기 전에는 소리를 만들지 않는다');
  assert.equal(Object.keys(p.env).filter((k) => k !== 'document' && k !== 'window').length, 0, '고정 스크립트는 전역에 이름을 남기지 않는다');
  const sj = await screen(w);
  const want = (i: number) => sfxQuantize(sfxRender(sj.sounds[i], sj.sounds[i].layers as any));
  // 첫 누름: AudioContext 를 만들고 깨운 뒤 재생한다
  p.press(4);
  assert.deepEqual(p.calls, ['context', 'resume', `buffer 1 ${want(4).length} ${SFX_RATE}`, 'copy 0', 'connect true', 'start']);
  assert.deepEqual(Array.from(p.copied[0]), Array.from(want(4)), 'Explosion 이 화면의 소리와 표본 하나까지 같다');
  // 다른 효과음을 누르면 재생 중인 것을 멈추고 같은 AudioContext 로 낸다. 이름이 </script> 인 효과음도 같다
  p.calls.length = 0;
  p.press(5);
  assert.deepEqual(p.calls, ['stop', `buffer 1 ${want(5).length} ${SFX_RATE}`, 'copy 0', 'connect true', 'start']);
  assert.deepEqual(Array.from(p.copied[1]), Array.from(want(5)));
  for (const i of [0, 1, 2, 3, 6, 7, 8, 9, 10]) {
    p.press(i);
    assert.deepEqual(Array.from(p.copied.at(-1)!), Array.from(want(i)), `${sj.sounds[i].name} 의 표본`);
  }
  assert.equal(p.calls.filter((c) => c === 'context').length, 0, 'AudioContext 는 하나다');
});

test('출력 html 의 재생: 소리가 없는 효과음은 버튼이 꺼져 있고, 눌러도 AudioContext 를 만들지 않는다', async () => {
  const w = await world('sqlite::memory:', [sfxPlugin]);
  ok(await w.apply(w.ai, w.first, [{ op: 'sound.add', input: { name: 'Empty' } }]));
  const page = callExtra('renderOutput', [await snapOf(w), { format: 'html' }]).content as string;
  assert.match(page, /<button type="button" data-i="0" disabled>Play<\/button>/);
  const p = runPage(page);
  p.buttons[0].handlers[0]();
  assert.deepEqual(p.calls, []);
});
