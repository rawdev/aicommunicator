// 재생 순서 모듈(packages/plugin-sdk/src/sequence.js)이 만든 움직이는 SVG 를 실제 브라우저의 <img> 로 본다. npm test 에는 넣지 않는다.
//   node --import tsx tests/browser/sequence.check.mts
// 시험용 트리(노드 일곱 개)로 만든 SVG 둘(한 번 재생, loop)을 한 페이지의 <img> 에 넣고, 그림이 올라온 때부터 처음, 중간, 끝에 화면을 찍어
// 정해진 위치의 색을 본다. 위치는 sequenceTimeline 이 낸 그때의 보는 곳으로 계산한다. 코어와 data/ 는 쓰지 않는다.
// Edge 나 Chrome 이 필요하다. 다른 곳에 있으면 AIC_BROWSER 에 경로를 적는다. 조종 포트는 AIC_DEBUG_PORT(기본 4393)다.
// 화면 사진과 SVG 를 남기려면 AIC_SHOT_DIR 에 폴더를 적는다. Firefox 와 Safari 로는 보지 않는다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { animatedSvg, sequenceTimeline, type SequenceBox, type SequenceDraw, type SequenceWorld } from '../../packages/plugin-sdk/src/sequence.js';

const DEBUG = Number(process.env.AIC_DEBUG_PORT ?? 4393);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const shots = process.env.AIC_SHOT_DIR ?? null;

const BROWSERS = [
  process.env.AIC_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter((p): p is string => Boolean(p));
const browserPath = BROWSERS.find((p) => fs.existsSync(p));
if (!browserPath) {
  console.error('Edge 나 Chrome 을 찾지 못했다. AIC_BROWSER 에 경로를 적는다');
  process.exit(2);
}

// ---- 시험용 트리(sequence.test.ts 와 같은 모양) ----
const NODES: Array<[string, string | null]> = [['r', null], ['a', 'r'], ['b', 'r'], ['a1', 'a'], ['a2', 'a'], ['a11', 'a1'], ['b1', 'b']];
const COLORS: Record<string, [number, number, number]> = { r: [0xd0, 0x30, 0x30], a: [0x30, 0xa0, 0x30], b: [0x30, 0x50, 0xd0], a1: [0xd0, 0xa0, 0x20], a2: [0xa0, 0x30, 0xc0], a11: [0x20, 0xb0, 0xb0], b1: [0xe0, 0x70, 0x20] };
const hex = (c: [number, number, number]) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const parentOf = (id: string) => NODES.find((n) => n[0] === id)?.[1] ?? null;
const W = 640;
const H = 360;
const world: SequenceWorld = {
  viewport: { width: W, height: H },
  padding: 20,
  parentOf,
  layout(folded) {
    const hidden = new Set(folded);
    const boxes: Record<string, SequenceBox> = {};
    const edges: Array<{ id: string; from: string; to: string }> = [];
    let row = 0;
    const place = (id: string, depth: number): number => {
      const box = { x: depth * 160, y: 0, w: 100, h: 40 };
      boxes[id] = box;
      const p = parentOf(id);
      if (p !== null) edges.push({ id: `e-${id}`, from: p, to: id });
      const kids = hidden.has(id) ? [] : NODES.filter((n) => n[1] === id).map((n) => n[0]);
      if (kids.length === 0) {
        box.y = row * 60;
        row += 1;
      } else {
        const ys = kids.map((k) => place(k, depth + 1));
        box.y = (ys[0] + ys[ys.length - 1]) / 2;
      }
      return box.y;
    };
    place('r', 0);
    return { boxes, edges };
  },
};
const r2 = (v: number) => Math.round(v * 100) / 100;
const draw: SequenceDraw = {
  background: '#ffffff',
  item: (id) => `<rect width="100" height="40" rx="6" fill="${hex(COLORS[id])}"/>`,
  foldMark: () => '<circle cx="100" cy="20" r="7" fill="#222222"/>',
  edge: (a, b) => {
    const x1 = r2(a.x + a.w);
    const y1 = r2(a.y + a.h / 2);
    const x2 = r2(b.x);
    const y2 = r2(b.y + b.h / 2);
    const mx = r2((x1 + x2) / 2);
    return `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`;
  },
  edgeAttrs: () => 'fill="none" stroke="#555555" stroke-width="2"',
};

// 처음 1.2초는 그대로, a1 을 펴고(a11 이 나온다) 1.2초 쉬고, b 를 접고(b1 이 들어간다) 1초 쉬고, a11 하나로 확대한다.
// 0~1.2 처음, 1.8~3.0 편 뒤, 3.6~4.6 접은 뒤, 5.4~ 끝. 사진은 각 구간의 가운데쯤에 찍는다
const SEQUENCE = {
  start: { folded: ['a1'], view: 'all' },
  steps: [
    { do: 'wait', seconds: 1.2 },
    { do: 'unfold', node: 'a1', seconds: 0.6 },
    { do: 'wait', seconds: 1.2 },
    { do: 'fold', node: 'b', seconds: 0.6 },
    { do: 'wait', seconds: 1 },
    { do: 'view', target: { node: 'a11', with: 'node' }, seconds: 0.8 },
  ],
};
const LOOP = { ...SEQUENCE, loop: true, hold: 0.5 };

const once = animatedSvg(SEQUENCE, world, draw);
const loop = animatedSvg(LOOP, world, draw);
const tl = sequenceTimeline(SEQUENCE, world);
if (!once.ok || !loop.ok || !tl.ok) throw new Error(JSON.stringify({ once, loop, tl }).slice(0, 500));
// 그때의 보는 곳과 배치: 처음, 펴고 난 뒤, 접고 난 뒤(확대 전), 끝
const views = { start: tl.start.view, middle: tl.steps[2].view, folded: tl.steps[4].view, end: tl.end.view };
const centerOf = (L: ReturnType<SequenceWorld['layout']>, id: string) => ({ x: L.boxes[id].x + 50, y: L.boxes[id].y + 20 });
const layouts = { start: world.layout(['a1']), middle: world.layout([]), folded: world.layout(['b']), end: world.layout(['b']) };
const toScreen = (v: SequenceBox, p: { x: number; y: number }, top: number) => ({ x: Math.round((p.x - v.x) * (W / v.w)), y: top + Math.round((p.y - v.y) * (H / v.h)) });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-sequence-check-'));
fs.writeFileSync(path.join(tmp, 'once.svg'), once.svg);
fs.writeFileSync(path.join(tmp, 'loop.svg'), loop.svg);
// 두 그림을 위아래로 둔다. 그림이 올라온 때를 페이지가 적는다
const LOOP_TOP = 400;
fs.writeFileSync(
  path.join(tmp, 'page.html'),
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#ffffff}img{position:absolute;left:0;display:block}</style></head><body>
<img id="once" src="once.svg" width="${W}" height="${H}" style="top:0">
<img id="loop" src="loop.svg" width="${W}" height="${H}" style="top:${LOOP_TOP}px">
</body></html>`,
);
if (shots) {
  fs.mkdirSync(shots, { recursive: true });
  fs.writeFileSync(path.join(shots, 'sequence-once.svg'), once.svg);
  fs.writeFileSync(path.join(shots, 'sequence-loop.svg'), loop.svg);
}

/** 화면 사진(PNG, 8비트 RGB 나 RGBA, interlace 없음)을 읽는다. */
function readPng(buf: Buffer): { width: number; rgb(x: number, y: number): [number, number, number] } {
  let at = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const data = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0 || (data[9] !== 2 && data[9] !== 6)) throw new Error(`읽지 못하는 PNG(bit ${data[8]}, color ${data[9]})`);
      channels = data[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(data);
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const v = raw[y * (stride + 1) + 1 + x];
      const left = x >= channels ? px[y * stride + x - channels] : 0;
      const up = y > 0 ? px[(y - 1) * stride + x] : 0;
      const ul = x >= channels && y > 0 ? px[(y - 1) * stride + x - channels] : 0;
      const p = left + up - ul;
      const pa = Math.abs(p - left);
      const pb = Math.abs(p - up);
      const pc = Math.abs(p - ul);
      const pred = f === 0 ? 0 : f === 1 ? left : f === 2 ? up : f === 3 ? (left + up) >> 1 : pa <= pb && pa <= pc ? left : pb <= pc ? up : ul;
      px[y * stride + x] = (v + pred) & 0xff;
    }
  }
  return { width, rgb: (x, y) => [px[(y * width + x) * channels], px[(y * width + x) * channels + 1], px[(y * width + x) * channels + 2]] };
}

const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--allow-file-access-from-files', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${DEBUG}`, 'about:blank'], { stdio: 'ignore' });
let ws: WebSocket | null = null;
let seq = 0;
const waiting = new Map<number, (m: { error?: { message: string }; result?: unknown }) => void>();
function send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const i = ++seq;
    waiting.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result as T)));
    ws!.send(JSON.stringify({ id: i, method, params }));
  });
}
const evaluate = async <T,>(expression: string): Promise<T> => {
  const r = await send<{ result: { value: T }; exceptionDetails?: { text: string } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
};
const shoot = async (name: string) => {
  const r = await send<{ data: string }>('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: LOOP_TOP + H, scale: 1 } });
  const bytes = Buffer.from(r.data, 'base64');
  if (shots) fs.writeFileSync(path.join(shots, `sequence-${name}.png`), bytes);
  return readPng(bytes);
};

let exitCode = 0;
const results: string[] = [];
async function step(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push(`통과  ${name}`);
  } catch (e) {
    exitCode = 1;
    results.push(`실패  ${name}: ${(e as Error).message}`);
  }
  console.log(results.at(-1));
}
const close = (got: [number, number, number], want: [number, number, number], what: string) =>
  assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= 6), `${what}: ${JSON.stringify(got)} 이 ${JSON.stringify(want)} 가 아니다`);
const WHITE: [number, number, number] = [255, 255, 255];
/** 한 그림(top 부터 H 줄) 안에서 그 색인 픽셀의 수. */
const count = (png: ReturnType<typeof readPng>, color: [number, number, number], top: number) => {
  let n = 0;
  for (let y = top; y < top + H; y += 2) for (let x = 0; x < W; x += 2) if (png.rgb(x, y).every((v, i) => Math.abs(v - color[i]) <= 6)) n += 1;
  return n;
};

try {
  let list: Array<{ type: string; webSocketDebuggerUrl: string }> | null = null;
  for (let i = 0; i < 150 && !list; i += 1) {
    try {
      const t = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
      if (t.find((x) => x.type === 'page')) list = t;
    } catch {
      // 브라우저가 아직 뜨지 않았다
    }
    if (!list) await sleep(100);
  }
  if (!list) throw new Error('브라우저의 조종 포트에 닿지 못했다');
  ws = new WebSocket(list.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
  await new Promise((r) => {
    ws!.onopen = r;
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as { id?: number };
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)!(m as never);
      waiting.delete(m.id);
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 800, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: pathToFileURL(path.join(tmp, 'page.html')).href });
  // 두 그림이 다 올라온 때를 0으로 본다(움직임은 그림이 올라오면서 시작한다)
  const ready = await evaluate<boolean>(`new Promise((ok) => { const done = () => [...document.images].every((i) => i.complete && i.naturalWidth > 0); const tick = () => (done() ? ok(true) : setTimeout(tick, 10)); tick(); })`);
  assert.equal(ready, true);
  const t0 = Date.now();
  const at = async (seconds: number) => {
    const wait = t0 + seconds * 1000 - Date.now();
    if (wait > 0) await sleep(wait);
  };

  console.log(`그림: ${once.svg.length} 바이트(한 번), ${loop.svg.length} 바이트(loop), 길이 ${once.seconds}초 / ${loop.seconds}초`);
  await at(0.5);
  const first = await shoot('start');
  console.log(`처음 사진: ${((Date.now() - t0) / 1000).toFixed(2)}초`);
  await at(2.4);
  const middle = await shoot('middle');
  console.log(`중간 사진: ${((Date.now() - t0) / 1000).toFixed(2)}초`);
  await at(4.1);
  const folded = await shoot('folded');
  console.log(`접은 뒤 사진: ${((Date.now() - t0) / 1000).toFixed(2)}초`);
  await at(6.4);
  const last = await shoot('end');
  console.log(`끝 사진: ${((Date.now() - t0) / 1000).toFixed(2)}초`);

  const p = (when: keyof typeof views, id: string, top = 0) => toScreen(views[when], centerOf(layouts[when], id), top);
  await step('처음: 접힌 a1 아래의 a11 은 보이지 않고, 마지막에 접히는 b 아래의 b1 은 보인다(display="none" 을 <set> 이 재생 동안 푼다)', () => {
    assert.equal(count(first, COLORS.a11, 0), 0, 'a11 의 색이 그림에 없다');
    close(first.rgb(p('start', 'a1').x, p('start', 'a1').y), COLORS.a1, 'a1');
    close(first.rgb(p('start', 'b1').x, p('start', 'b1').y), COLORS.b1, 'b1');
  });
  await step('중간: a1 을 펴서 a11 이 제 자리에 보이고 b1 도 아직 보인다', () => {
    close(middle.rgb(p('middle', 'a11').x, p('middle', 'a11').y), COLORS.a11, 'a11');
    close(middle.rgb(p('middle', 'b1').x, p('middle', 'b1').y), COLORS.b1, 'b1');
  });
  await step('끝: a11 로 확대해 화면 가운데가 a11 이고, 끝난 뒤 그 모습에서 멈춘다', () => {
    close(last.rgb(W / 2, H / 2), COLORS.a11, '화면 가운데');
    close(last.rgb(W / 2 - 140, H / 2), COLORS.a11, '가운데에서 140 왼쪽(3배로 커져 폭이 300 이다)');
    close(last.rgb(100, 80), WHITE, '대상 밖');
  });
  await step('접은 뒤: b 를 접어 b1 이 b 안으로 들어가 보이지 않고, 보는 곳 "all" 이 새 배치를 따라왔다', () => {
    close(folded.rgb(p('folded', 'b').x, p('folded', 'b').y), COLORS.b, 'b 의 가운데');
    close(folded.rgb(p('folded', 'a11').x, p('folded', 'a11').y), COLORS.a11, 'a11 의 가운데');
    // b1 이 있던 곳(편 배치의 자리를 지금 보는 곳으로 옮긴 곳)은 비어 있다
    const oldB1 = toScreen(views.folded, centerOf(layouts.middle, 'b1'), 0);
    assert.ok(oldB1.x >= 0 && oldB1.x < W && oldB1.y >= 0 && oldB1.y < H, `b1 이 있던 곳이 화면 안이다 ${JSON.stringify(oldB1)}`);
    close(folded.rgb(oldB1.x, oldB1.y), WHITE, `b1 이 있던 곳 ${JSON.stringify(oldB1)}`);
  });
  await step('loop: 한 바퀴(5.4초와 쉼 0.5초)가 지나면 처음 모습으로 돌아가 다시 재생한다', () => {
    // 끝 사진(6.4초)은 loop 의 두 번째 바퀴의 0.5초쯤이다
    assert.equal(count(last, COLORS.a11, LOOP_TOP), 0, 'loop 그림에 a11 의 색이 없다');
    close(last.rgb(p('start', 'b1', LOOP_TOP).x, p('start', 'b1', LOOP_TOP).y), COLORS.b1, 'loop 의 b1');
    // 같은 때 한 번 재생하는 그림은 끝 모습이다
    close(last.rgb(W / 2, H / 2), COLORS.a11, '한 번 재생하는 그림');
  });
} catch (e) {
  exitCode = 1;
  console.log(`중단: ${(e as Error).message}`);
} finally {
  console.log(`\n${results.filter((r) => r.startsWith('통과')).length} 통과, ${results.filter((r) => r.startsWith('실패')).length} 실패`);
  if (ws) await Promise.race([send('Browser.close').catch(() => undefined), sleep(1500)]);
  browser.kill();
  setTimeout(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // 브라우저가 파일을 놓기 전이면 임시 폴더는 남는다
    }
    process.exit(exitCode);
  }, 500);
}
