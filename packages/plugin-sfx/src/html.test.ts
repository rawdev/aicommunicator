// 혼자 열리는 HTML 파일(renderOutput 의 html, docs/ko/plugins/sfx.md 8절)과 다른 쪽에 넣는 부분(renderPart, 코어 032 30절 15번)의
// 고정 스크립트, 데이터 칸, CSP. 재생 버튼 목록은 SDK 의 HTML 부분 하나이고, 파일은 그 부분 하나를 담은 쪽이다.
// 형식과 글 바꿔 적기는 실제 코어 엔진과 격리 실행기에서 보고, 재생은 파일에 든 고정 스크립트를 node:vm 의 가짜 문서와 가짜 AudioContext 로
// 그대로 돌린다. 실제 브라우저에서 여는 확인은 check/html.check.mjs 가 한다(npm test 밖).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import type { StateSnapshot } from '@aic/plugin-sdk';
import { htmlCsp, htmlJson, htmlPage } from '@aic/plugin-sdk/html-page';
import { makeHtmlScript, htmlRegion } from '@aic/plugin-sdk/html-script';
import { pluginSnapshot } from '../../core/src/index.ts';
import { ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { pluginDir, sfxPlugin, SYNTH_BLOCK } from './load.ts';
import type { ScreenJson } from './logic.ts';
import { buildModel, synthLayer, synthSound } from './model.ts';
import { HTML_SCRIPT, HTML_SCRIPT_SHA256 } from './page-script.js';
import { SFX_SCRIPT_START } from './player.js';
import { SFX_RATE, sfxQuantize, sfxRender } from './synth.js';

const snapOf = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
const callExtra = (method: string, args: unknown[]) => runner.call(sfxPlugin, method as 'describe', args as []) as any;
const screen = async (w: World) => (await w.reads.readConcept(w.ai, null, null, { forScreen: true })).body as ScreenJson;
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('base64');
// 줄 나눔 글자 둘. 도구가 바꿔 적지 않게 수로 만든다
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

/** 파일의 한 부분. 앞 글 다음부터 뒤 글 앞까지. */
function between(text: string, start: string, end: string, from = 0): string {
  const a = text.indexOf(start, from);
  assert.ok(a >= 0, `${start} 가 없다`);
  const b = text.indexOf(end, a + start.length);
  assert.ok(b >= 0, `${end} 가 없다`);
  return text.slice(a + start.length, b);
}
const DATA_OPEN = '<script type="application/json" data-aic-data>';
const dataBlock = (html: string) => between(html, DATA_OPEN, '</script>');
const scriptBlock = (html: string) => between(html, '\n<script>', '</script>\n</body>');
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;
/** build.mjs 와 같은 목록으로 다시 만든 고정 스크립트. */
const remade = () =>
  makeHtmlScript({
    parts: [
      { file: path.join(pluginDir, 'src/synth.js'), region: 'synth' },
      { file: fileURLToPath(import.meta.resolve('@aic/plugin-sdk/html-page')), region: 'htmlview' },
      { file: path.join(pluginDir, 'src/player.js'), region: 'player' },
    ],
    start: SFX_SCRIPT_START,
  });

// 스크립트를 끝내거나 HTML 의 읽기 상태를 바꾸려는 이름들
const NASTY = ['</script>', '</SCRIPT >', '<!--', '<script>alert(1)</script>', `"'&`, `a${LS}b${PS}c`];

async function nastyWork() {
  const w = await world('sqlite::memory:', [sfxPlugin]);
  ok(await w.apply(w.ai, w.first, [{ op: 'sample.add', input: { sample: 'retro' } }]));
  ok(await w.apply(w.ai, await w.latest(), NASTY.map((name, i) => ({ op: 'sound.add', input: { name, layers: [{ wave: 'square', length: 0.05 + i * 0.01, name: `${name} layer` }] } }))));
  return w;
}

// --- 고정 스크립트 ---

test('고정 스크립트(page-script.js)가 synth.js, SDK 의 htmlview, player.js 의 표시 사이 글로 만든 것과 같고, sha256 이 맞으며, 작업의 글이 들 곳이 없다', () => {
  assert.ok(SYNTH_BLOCK.startsWith('// synth:begin\n'));
  assert.equal(htmlRegion(path.join(pluginDir, 'src/synth.js'), 'synth'), SYNTH_BLOCK);
  const again = remade();
  assert.equal(HTML_SCRIPT, again.script, 'node packages/plugin-sfx/build.mjs 로 다시 만든다');
  assert.equal(HTML_SCRIPT_SHA256, again.hash, 'node packages/plugin-sfx/build.mjs 로 다시 만든다');
  assert.equal(HTML_SCRIPT_SHA256, sha256(HTML_SCRIPT));
  // 스크립트 안에서 HTML 의 읽기 상태를 바꾸는 글이 없다
  assert.doesNotMatch(HTML_SCRIPT, /<\/script|<!--|<script/i);
  assert.ok(HTML_SCRIPT.includes('function sfxRender') && HTML_SCRIPT.includes('function sfxPartStart') && HTML_SCRIPT.includes('function htmlViewParts'));
  assert.ok(HTML_SCRIPT.includes('const sounds = htmlViewData(root);'), '합성 값은 부분의 데이터 칸에서 읽는다');
  assert.ok(HTML_SCRIPT.trimEnd().endsWith(`${SFX_SCRIPT_START}\n})();`));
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
  assert.equal(script, HTML_SCRIPT);
  assert.equal(sha256(script), HTML_SCRIPT_SHA256);
  assert.ok(page.includes(`<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${htmlCsp([sha256(script)])}">\n`), 'CSP 는 charset 바로 다음이다');
  assert.match(page, /<section data-aic-part="aic\.sfx" aria-label="Sound effects">/);
  // 데이터 칸은 <, >, &, 줄 나눔 글자를 날것으로 담지 않고, 읽으면 합성 값과 같다
  const data = dataBlock(page);
  assert.doesNotMatch(data, new RegExp(`[<>&${LS}${PS}]`));
  const m = buildModel(s);
  const want = m.sounds.map((n) => ({ id: n.id, name: n.c.name, ...synthSound(n.c), layers: n.layers.map(synthLayer) }));
  assert.deepEqual(JSON.parse(data), want);
  assert.deepEqual(JSON.parse(data).slice(5).map((x: { name: string }) => x.name), NASTY);
  assert.equal(htmlJson(want), data);
  // 보이는 이름은 바꿔 적는다
  const names = [...page.matchAll(/<span class="name">([\s\S]*?)<\/span>/g)].map((x) => x[1]);
  assert.deepEqual(names.slice(5), ['&lt;/script&gt;', '&lt;/SCRIPT &gt;', '&lt;!--', '&lt;script&gt;alert(1)&lt;/script&gt;', `&quot;'&amp;`, `a${LS}b${PS}c`]);
  // 출처 주석에 -- 가 남지 않는다
  const other = callExtra('renderOutput', [s, { format: 'html', revision: 'h3--->x' }]).content as string;
  assert.ok(other.includes('<!-- aic.sfx 0.1.3; revision h3- - -&gt;x -->'), other.slice(0, 600));
  assert.equal(count(other, /-->/g), 1);
});

test('출력 html: 바깥 주소가 없다(src, href, link, @import, url(), 글꼴, CDN)', async () => {
  const page = callExtra('renderOutput', [await snapOf(await nastyWork()), { format: 'html' }]).content as string;
  assert.doesNotMatch(page, /https?:|\/\/[a-z0-9.-]+\.[a-z]{2,}\//i, 'http 주소가 하나도 없다');
  assert.doesNotMatch(page, /\s(src|href|action|formaction|srcset|poster)\s*=/i);
  assert.doesNotMatch(page, /<link\b|<iframe\b|<object\b|<embed\b|<img\b|<audio\b|<base\b|@import|@font-face|url\(/i);
  // data: 는 SDK 의 CSP(img-src data:)에만 있다. 소리 바이트(base64)는 담지 않는다
  assert.doesNotMatch(page.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''), /base64|data:/);
});

test('renderPart: 다른 쪽에 넣는 부분은 html 파일의 부분과 같고, 효과음이 없으면 거절한다', async () => {
  const w = await nastyWork();
  const s = await snapOf(w);
  const r = callExtra('renderPart', [s, { revision: 'h3', instance: 'p1' }]);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.part).sort(), ['csp', 'css', 'hash', 'markup', 'plugin', 'script']);
  assert.equal(r.part.plugin, 'aic.sfx');
  assert.equal(r.part.script, HTML_SCRIPT);
  assert.equal(r.part.hash, sha256(r.part.script));
  const page = callExtra('renderOutput', [s, { format: 'html', revision: 'h3' }]).content as string;
  assert.ok(page.includes(r.part.markup), '파일의 부분과 글자 하나 다르지 않다');
  const empty = await world('sqlite::memory:', [sfxPlugin]);
  assert.equal(callExtra('renderPart', [await snapOf(empty), { revision: 'h1', instance: 'p1' }]).error, 'INVALID_STATE');
});

// --- 재생: 고정 스크립트를 가짜 문서에서 그대로 돌린다 ---

interface FakeButton {
  dataset: { i: string };
  disabled: boolean;
  handlers: Array<() => void>;
  addEventListener(type: string, f: () => void): void;
}

/**
 * 쪽의 고정 스크립트를 node:vm 에서 돌린다. 문서에는 효과음 부분들(데이터 칸과 재생 버튼)만 있고, AudioContext 는 받은 값을 적어 둔다.
 * 부분이 여럿이면 차례대로 둔다. parts[k] 는 k 번째 부분의 버튼이다.
 */
function runPage(page: string) {
  const calls: string[] = [];
  const copied: Float32Array[] = [];
  const sections = page.split('<section data-aic-part="aic.sfx"').slice(1);
  const parts = sections.map((sec) => {
    const buttons: FakeButton[] = [...sec.matchAll(/<button type="button" data-i="(\d+)"( disabled)?>/g)].map((x) => {
      const handlers: Array<() => void> = [];
      return { dataset: { i: x[1] }, disabled: Boolean(x[2]), handlers, addEventListener: (type: string, f: () => void) => void (type === 'click' && handlers.push(f)) };
    });
    const attrs = new Map<string, string>([['data-aic-part', 'aic.sfx']]);
    const data = dataBlock(sec);
    const root = {
      getAttribute: (k: string) => attrs.get(k) ?? null,
      hasAttribute: (k: string) => attrs.has(k),
      setAttribute: (k: string, v: string) => void attrs.set(k, v),
      querySelector: (q: string) => (q === 'script[data-aic-data]' ? { textContent: data } : null),
      querySelectorAll: (q: string) => {
        assert.equal(q, 'button[data-i]');
        return buttons;
      },
    };
    return { root, buttons };
  });
  const doc = {
    querySelectorAll: (q: string) => {
      assert.equal(q, '[data-aic-part]');
      return parts.map((p) => p.root);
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
  const env = vm.createContext({ document: doc, window: { AudioContext: FakeContext, console } });
  vm.runInContext(scriptBlock(page), env);
  // 실제 브라우저처럼 꺼진 버튼은 누름을 받지 않는다
  const pressIn = (k: number, i: number) => {
    const b = parts[k].buttons[i];
    if (!b.disabled) for (const f of b.handlers) f();
  };
  return { calls, copied, buttons: parts[0]?.buttons ?? [], parts, press: (i: number) => pressIn(0, i), pressIn, env };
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

test('한 쪽에 효과음 부분 둘: 고정 스크립트는 한 번 들고, 부분마다 자기 데이터 칸의 소리를 내며, 소리 장치는 하나를 같이 쓴다', async () => {
  const a = await nastyWork();
  const b = await world('sqlite::memory:', [sfxPlugin]);
  ok(await b.apply(b.ai, b.first, [{ op: 'sound.add', input: { name: 'Other', layers: [{ wave: 'saw', length: 0.12 }] } }]));
  const partA = callExtra('renderPart', [await snapOf(a), { revision: 'h1', instance: 'p2' }]).part;
  const partB = callExtra('renderPart', [await snapOf(b), { revision: 'h1', instance: 'p3' }]).part;
  const page = htmlPage({ title: 'Two', body: ['<h1>Two sets</h1>', partA, '<p>between</p>', partB] });
  assert.equal(count(page, /<script>/g), 1, '고정 스크립트는 한 번');
  assert.ok(page.includes(`script-src 'sha256-${HTML_SCRIPT_SHA256}';`));
  const p = runPage(page);
  assert.equal(p.parts.length, 2);
  const sa = await screen(a);
  const sb = await screen(b);
  p.pressIn(1, 0);
  assert.deepEqual(Array.from(p.copied[0]), Array.from(sfxQuantize(sfxRender(sb.sounds[0], sb.sounds[0].layers as any))), '두 번째 부분은 자기 소리를 낸다');
  p.pressIn(0, 4);
  assert.deepEqual(Array.from(p.copied[1]), Array.from(sfxQuantize(sfxRender(sa.sounds[4], sa.sounds[4].layers as any))));
  assert.equal(p.calls.filter((c) => c === 'context').length, 1, 'AudioContext 는 쪽에 하나다');
  assert.ok(p.calls.includes('stop'), '다른 부분의 소리를 누르면 앞의 소리를 멈춘다');
});
