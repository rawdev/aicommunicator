// 다른 화면을 넣은 HTML 출력(032 30절 15번, html-design.md 17절, rawdev 2026-12-05 "바로 구현해"). html 디자인의 쪽에
// <div data-aic-screen="p2"></div> 를 두고 AI 가 save_output 으로 html 을 저장하면, 코어가 그 화면을 같은 기준과 같은 보기로 그려 그 자리에
// 넣는다. 마인드맵, 효과음, 애니메이션은 고정 스크립트로 움직이는 부분이고, 순서도와 PNG(작업의 파일을 쓰는 그림)는 SDK 의 그림 부분이다.
// 내려받은 파일 하나를 열어 CSP 의 sha256 이 파일 안 스크립트의 것과 같은지, 플러그인마다 스크립트가 하나인지, 데이터 칸이 JSON 인지,
// 바깥 주소가 없는지, 작업의 글(</script> 가 든 제목)이 바꿔 적혔는지 본다. 넣을 수 없는 화면은 넣을 수 있는 화면의 목록과 함께 거절한다.
// html 슬라이드의 발표 자료에도 같은 방법으로 넣는다(html-slides.md 22절). 그 파일에서는 이동 줄과 키도 빌드 때 만든 고정 스크립트가 한다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { MAX_SCREENS } from '../../packages/core/src/concept/compose.ts';
import { MAX_ARTIFACT_BYTES } from '../../packages/core/src/engine/engine.ts';
import { DECK_RUNTIME } from '../../packages/plugin-html-slides/src/deck-runtime.js';
import { HTML_SCRIPT as DECK_SCRIPT, HTML_SCRIPT_SHA256 as DECK_SCRIPT_SHA256 } from '../../packages/plugin-html-slides/src/deck-source.js';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { runner } from '../conformance/helpers.ts';
import { encodePng } from '../fixtures/image-encode.ts';
import { choose } from './start-helper.ts';

const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages');
const load = (name: string) => runner.load(path.join(packages, `plugin-${name}`));
const design = load('html-design');
const mindmap = load('mindmap');
const sfx = load('sfx');
const animation = load('animation');
const flowchart = load('flowchart');
const png = load('png');
const codeViewer = load('code-viewer');
const slides = load('html-slides');

let storage: Storage;
let server: CoreServer;
let humanKey: string;
let ai: Client;
let dir: string;
let n = 0;
const rid = () => `compose-${(n += 1)}`;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-compose-test-'));
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  const aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([design, mindmap, sfx, animation, flowchart, png, codeViewer, slides].map((p) => [p.manifest.id, p]));
  const engine = new Engine(storage, runner, plugins);
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
  ai = new Client({ name: 'compose-ai', version: '1.0' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
});

after(async () => {
  await ai.close();
  await server.close();
  await storage.close();
  stopPngRenderer();
  fs.rmSync(dir, { recursive: true, force: true });
});

const call = async (tool: string, args: Record<string, unknown>) => JSON.parse(((await ai.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text);
const api = async (p: string, body?: unknown) =>
  (await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
const outputsOf = async (doc: string) => (await api(`/api/documents/${doc}/outputs`)).outputs as Array<{ id: string; instance: string; base: string; format: string; fileName: string; bytes: number }>;
async function fileOf(doc: string, id: string): Promise<string> {
  const res = await fetch(`${server.url}/api/documents/${doc}/outputs/${id}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(res.status, 200);
  const body = Buffer.from(await res.arrayBuffer());
  assert.equal(Number(res.headers.get('content-length')), body.length, '알린 길이가 받은 바이트와 같다');
  return body.toString('utf8');
}
/** 작업마다 지금의 편집 인스턴스. 조작은 편집 인스턴스에만 되므로 사람이 화면에서 바로 옮긴 뒤 보낸다. */
const editing = new Map<string, string>();
async function apply(doc: string, instance: string, steps: unknown[]) {
  if ((editing.get(doc) ?? 'p1') !== instance) {
    const moved = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latestOf(doc), to: instance });
    assert.equal(moved.switched, true, JSON.stringify(moved));
    editing.set(doc, instance);
  }
  const r = await call('apply_operation', { document: doc, request_id: rid(), base_revision: await latestOf(doc), instance, steps });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
async function add(doc: string, pkg: string, title: string, steps: unknown[]): Promise<string> {
  const added = await call('add_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), package: pkg, title });
  assert.equal(added.ok, true, JSON.stringify(added));
  if (steps.length) await apply(doc, added.instance, steps);
  return added.instance as string;
}
/** html 디자인의 쪽을 html 로 고쳐 쓴다. */
const write = (doc: string, page: string, html: string, title = 'Report') => apply(doc, page, [{ op: 'page.write', input: { html, title, lang: 'en' } }]);

/** 작업 하나: 쪽(p1), 마인드맵 둘, 효과음, 애니메이션, 순서도, 파일을 쓰는 PNG, 코드 보기, html 슬라이드. */
async function world() {
  const made = await choose(server.url, humanKey, await call('create_document', { title: `넣기 ${rid()}`, plugin: design.manifest.id }));
  assert.equal(made.ok, true, JSON.stringify(made));
  const doc = made.documentId;
  const page = made.instance;
  const map = await add(doc, mindmap.manifest.id, 'Plan map', [
    { op: 'node.add', as: '$c', input: { title: 'Plan </script><script>alert(3)</script>' } },
    { op: 'node.add', input: { parent: '$c', title: 'People' } },
    { op: 'node.add', input: { parent: '$c', title: 'Places' } },
  ]);
  const map2 = await add(doc, mindmap.manifest.id, 'Second map', [{ op: 'node.add', input: { title: 'Second' } }]);
  const sounds = await add(doc, sfx.manifest.id, 'Sounds', [{ op: 'sample.add', input: { sample: 'retro' } }]);
  const moving = await add(doc, animation.manifest.id, 'Ball', [
    { op: 'canvas.start', input: { width: 100, height: 100, reason: 'test' } },
    { op: 'part.add', as: '$b', input: { shape: 'circle', cx: 50, cy: 70, r: 8, fill: '#e53935', name: 'ball' } },
    { op: 'key.set', input: { part: '$b', at: 0, move: [0, 0] } },
    { op: 'key.set', input: { part: '$b', at: 0.5, move: [0, -40] } },
  ]);
  const flow = await add(doc, flowchart.manifest.id, 'Flow', [{ op: 'flow.mermaid', input: { text: 'flowchart TB\n  a([Start]) --> b[Check]\n  b --> c([Done])' } }]);
  const picture = await add(doc, png.manifest.id, 'Photo </script>', []);
  const file = path.join(dir, `photo-${rid()}.png`);
  fs.writeFileSync(file, encodePng(48, 32, { color: [0, 128, 255, 255] }));
  const got = await call('add_file', { document: doc, path: file });
  assert.equal(got.ok, true, JSON.stringify(got));
  await apply(doc, picture, [{ op: 'canvas.start', input: { image: { file: got.file.id } } }]);
  const code = await add(doc, codeViewer.manifest.id, 'Code', [{ op: 'snippet.add', input: { title: 'a.js', language: 'js', source: 'let a = 1' } }]);
  const deck = await add(doc, slides.manifest.id, 'Deck', [{ op: 'deck.start', input: { sample: 'light-lecture', reason: 'test' } }]);
  return { doc, page, map, map2, sounds, moving, flow, picture, code, deck };
}
type World = Awaited<ReturnType<typeof world>>;

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('base64');
const EXEC = /<script>([\s\S]*?)<\/script>/g;
const DATA = /<script type="application\/json" data-aic-data>([\s\S]*?)<\/script>/g;

test('쪽에 넣은 화면이 한 파일로 저장된다. CSP 의 sha256 은 파일 안 스크립트의 것과 같고, 플러그인마다 스크립트가 하나이며, 바깥 주소가 없다', async () => {
  const w = await world();
  const marks = [w.map, w.map2, w.sounds, w.moving, w.flow, w.picture].map((id) => `<section><h2>Screen ${id}</h2><div data-aic-screen="${id}"></div></section>`);
  // AI 가 쓴 스크립트와 on 속성은 다른 화면을 넣은 파일에서 빠진다(고정 스크립트만 돈다)
  await write(w.doc, w.page, `<header><h1>Report</h1></header>\n${marks.join('\n')}\n<p onclick="alert(1)">tail</p><script>alert(2)</script>`, 'Report </script><script>alert(9)</script>');
  const latest = await latestOf(w.doc);
  const saved = await call('save_output', { document: w.doc, instance: w.page, format: 'html' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.ok(saved.bytes <= MAX_ARTIFACT_BYTES, `저장한 글은 글의 한도 안이다 (${saved.bytes})`);
  const listed = await outputsOf(w.doc);
  assert.deepEqual(listed.map((o) => [o.id, o.instance, o.base, o.format]), [[saved.output, w.page, latest, 'html']], '출력은 쪽의 것 하나이고 기준은 저장한 때의 기준이다');
  const html = await fileOf(w.doc, saved.output);
  fs.writeFileSync(path.join(dir, 'composed.html'), html);

  // 스크립트: 고정 스크립트는 플러그인마다 하나이고(마인드맵 둘이어도 하나), 그 sha256 만 CSP 에 있다
  const scripts = [...html.matchAll(EXEC)].map((m) => m[1]);
  assert.equal(scripts.length, 4, '마인드맵, 효과음, 애니메이션, 그림 부분의 고정 스크립트 넷');
  assert.equal(new Set(scripts).size, 4, '같은 스크립트가 두 번 들지 않는다');
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1];
  assert.ok(csp, 'CSP 가 있다');
  const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src '))!.slice('script-src '.length).split(' ');
  assert.deepEqual(scriptSrc.sort(), scripts.map((s) => `'sha256-${sha(s)}'`).sort(), 'CSP 는 파일 안 스크립트의 sha256 을 꼭 그만큼 적는다');
  assert.match(csp, /^default-src 'none'; /);
  assert.match(csp, /connect-src 'none'/);
  for (const part of ['aic.mindmap', 'aic.sfx', 'aic.animation', 'aic.picture']) {
    assert.ok(html.includes(`<section data-aic-part="${part}"`), `${part} 부분이 있다`);
  }
  assert.equal(html.split('<section data-aic-part="aic.mindmap"').length - 1, 2, '마인드맵 부분은 둘');
  assert.equal(html.split('<section data-aic-part="aic.picture"').length - 1, 2, '그림 부분은 순서도와 PNG 둘');

  // 데이터 칸은 JSON 이고, 데이터 칸과 고정 스크립트 밖에는 script 가 없다
  const data = [...html.matchAll(DATA)].map((m) => JSON.parse(m[1]) as unknown);
  assert.ok(data.length >= 3, `마인드맵 둘과 효과음의 데이터 칸 (${data.length})`);
  const rest = html.replace(DATA, '').replace(EXEC, '');
  assert.doesNotMatch(rest, /<\/?script/i, '스크립트 요소는 고정 스크립트와 데이터 칸뿐이다');
  assert.ok(!html.includes('alert(2)') && !/\sonclick=/i.test(html), 'AI 가 쓴 스크립트와 on 속성은 빠졌다');
  assert.ok(!html.includes('alert(3)</script>') && !html.includes('alert(9)</script>'), '작업의 글에 든 </script> 는 바꿔 적었다');
  assert.ok(html.includes('<title>Report &lt;/script&gt;&lt;script&gt;alert(9)&lt;/script&gt;</title>'), html.slice(0, 900));
  assert.ok(JSON.stringify(data).includes('Plan </script><script>alert(3)</script>'), '마인드맵의 제목은 데이터 칸에 그대로 들어 있다(풀면 같은 글)');

  // 바깥 주소가 없다. svg 의 xmlns(www.w3.org)는 주소를 부르지 않는 이름이다
  for (const m of html.matchAll(/(?:https?|ftp)(?::|%3A)(?:\/\/|%2F%2F)([^\s"'<>%/]*)/gi)) assert.equal(m[1], 'www.w3.org', `바깥 주소: ${m[0]}`);
  for (const m of html.matchAll(/\s(src|href|action|poster|srcset|data)\s*=\s*"([^"]*)"/gi)) assert.ok(/^(data:|#)/.test(m[2]), `${m[1]}="${m[2].slice(0, 60)}"`);
  assert.doesNotMatch(html, /<(iframe|object|embed|link|base|form)\b/i);
  assert.doesNotMatch(html, /url\(\s*['"]?(?!data:|#)/i, 'CSS 의 url() 은 data: 뿐이다');

  // PNG 의 파일은 내려받을 때 그림 안에 합쳐졌다. 남은 파일 키가 없다
  assert.ok(html.includes('data:image/svg+xml;charset=utf-8,'), 'PNG 의 그림은 퍼센트로 적은 svg 다');
  assert.ok(html.includes('data:image/png;base64,iVBOR'), 'PNG 의 원본이 합쳐졌다');
  assert.doesNotMatch(html, /asset:[A-Za-z0-9_-]/, '합치지 않은 파일 키가 없다');
  assert.ok(html.includes('data:image/svg+xml;base64,'), '순서도의 그림은 base64 svg 다');

  // 기준: 쪽의 머리 주석에 저장한 때의 기준과 넣은 화면이 적혀 있다
  const comment = /<!-- ([\s\S]*?) -->/.exec(html)?.[1] ?? '';
  assert.ok(comment.includes(`revision ${latest}`), comment);
  const v = (p: { manifest: { version: string } }) => p.manifest.version;
  assert.ok(
    comment.includes(
      `screens ${w.map} aic.mindmap ${v(mindmap)}, ${w.map2} aic.mindmap ${v(mindmap)}, ${w.sounds} aic.sfx ${v(sfx)}, ${w.moving} aic.animation ${v(animation)}, ${w.flow} aic.flowchart ${v(flowchart)} picture, ${w.picture} aic.png ${v(png)} picture`,
    ),
    comment,
  );
  // 같은 상태를 다시 저장하면 같은 글이다
  const again = await call('save_output', { document: w.doc, instance: w.page, format: 'html' });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(await fileOf(w.doc, again.output), html);
  // 화면이 없는 쪽의 html 은 지금까지와 같다(넣은 화면이 없고 쪽 자신의 글이다)
  await write(w.doc, w.page, '<p>plain</p>');
  const plain = await call('save_output', { document: w.doc, instance: w.page, format: 'html' });
  assert.equal(plain.ok, true, JSON.stringify(plain));
  const plainHtml = await fileOf(w.doc, plain.output);
  assert.ok(!plainHtml.includes('data-aic-part') && !plainHtml.includes('screens '), plainHtml.slice(0, 400));
});

/** 넣을 수 없는 화면을 가리킨 쪽을 저장해 거절을 돌려준다. 출력은 늘지 않는다. */
async function refused(w: World, id: string) {
  await write(w.doc, w.page, `<p>before</p><div data-aic-screen="${id}"></div>`);
  const before = (await outputsOf(w.doc)).length;
  const r = await call('save_output', { document: w.doc, instance: w.page, format: 'html' });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal((await outputsOf(w.doc)).length, before, '아무것도 남지 않는다');
  return r as { error: string; summary: string };
}

test('코드 보기, html 슬라이드, 쪽 자신, 없는 화면, 지운 화면은 넣을 수 있는 화면의 목록과 함께 거절한다', async () => {
  const w = await world();
  const listOk = `Screens of this work that can be put in the page: ${w.map} (Plan map, aic.mindmap), ${w.map2} (Second map, aic.mindmap), ${w.sounds} (Sounds, aic.sfx), ${w.moving} (Ball, aic.animation), ${w.flow} (Flow, aic.flowchart), ${w.picture} (Photo </script>, aic.png)`;
  const place = (id: string) => `The page puts screen ${id} in it (data-aic-screen="${id}")`;

  const code = await refused(w, w.code);
  assert.equal(code.error, 'UNSUPPORTED_CAPABILITY');
  assert.equal(code.summary, `${place(w.code)}, but Code (aic.code-viewer) has no picture that can be put in a page. Nothing was saved. ${listOk}`);

  const deck = await refused(w, w.deck);
  assert.equal(deck.error, 'UNSUPPORTED_CAPABILITY');
  assert.equal(deck.summary, `${place(w.deck)}, but Deck (aic.html-slides) has no picture that can be put in a page. Nothing was saved. ${listOk}`);

  const self = await refused(w, w.page);
  assert.equal(self.error, 'INVALID_INPUT');
  assert.equal(self.summary, `${place(w.page)}, but that is this page itself. Nothing was saved. ${listOk}`);

  const unknown = await refused(w, 'p99');
  assert.equal(unknown.error, 'TARGET_NOT_FOUND');
  assert.equal(unknown.summary, `${place('p99')}, but there is no screen p99 in this work. Nothing was saved. ${listOk}`);

  // 사람이 화면을 지우면 넣지 못하고, 목록에서도 빠진다
  const off = await api(`/api/documents/${w.doc}/instance-active`, { requestId: rid(), base: await latestOf(w.doc), instance: w.flow, active: false });
  assert.equal(off.ok, true, JSON.stringify(off));
  const removed = await refused(w, w.flow);
  assert.equal(removed.error, 'TARGET_NOT_FOUND');
  assert.ok(removed.summary.startsWith(`${place(w.flow)}, but that screen was removed. Nothing was saved. `), removed.summary);
  assert.ok(!removed.summary.includes('(Flow, aic.flowchart)'), removed.summary);
  const on = await api(`/api/documents/${w.doc}/instance-active`, { requestId: rid(), base: await latestOf(w.doc), instance: w.flow, active: true });
  assert.equal(on.ok, true, JSON.stringify(on));

  // 화면 하나라도 넣을 수 없으면 쪽 전체를 저장하지 않는다
  await write(w.doc, w.page, `<div data-aic-screen="${w.map}"></div><div data-aic-screen="${w.code}"></div>`);
  const mixed = await call('save_output', { document: w.doc, instance: w.page, format: 'html' });
  assert.deepEqual([mixed.ok, mixed.error], [false, 'UNSUPPORTED_CAPABILITY']);
  assert.deepEqual(await outputsOf(w.doc), []);

  // 넣는 화면이 아직 비어 있으면 그 화면의 거절 코드를 그대로 두고 어느 화면인지 붙인다(부분으로도, svg 그림으로도)
  const emptyMap = await add(w.doc, mindmap.manifest.id, 'Empty map', []);
  const noMap = await refused(w, emptyMap);
  assert.deepEqual([noMap.error, noMap.summary], ['INVALID_STATE', `aic.mindmap could not make screen ${emptyMap} for the page: The mind map is empty. Write the center topic first. Nothing was saved`]);
  const emptyPng = await add(w.doc, png.manifest.id, 'Empty picture', []);
  const noPng = await refused(w, emptyPng);
  assert.deepEqual([noPng.error, noPng.summary], ['INVALID_STATE', `aic.png could not make screen ${emptyPng} for the page: There is no canvas. Start with canvas.start first. Nothing was saved`]);
});

test(`한 쪽에 넣는 화면은 ${MAX_SCREENS} 개까지다. 넘으면 RESOURCE_LIMIT 이고 아무것도 남지 않는다`, async () => {
  const w = await world();
  const many = Array.from({ length: MAX_SCREENS + 1 }, (_, i) => `<div data-aic-screen="q${i}"></div>`).join('');
  await write(w.doc, w.page, many);
  const r = await call('save_output', { document: w.doc, instance: w.page, format: 'html' });
  assert.deepEqual([r.ok, r.error, r.summary], [false, 'RESOURCE_LIMIT', `The page puts ${MAX_SCREENS + 1} screens in it (limit ${MAX_SCREENS}). Nothing was saved`]);
  assert.deepEqual(await outputsOf(w.doc), []);
});

/** 발표 자료(html 슬라이드)의 페이지를 고쳐 쓴다. */
const writeDeck = (doc: string, deck: string, slides: string[], title = 'Deck') =>
  apply(doc, deck, [{ op: 'deck.write', input: { slides, title, lang: 'en', css: '.aic-slide{background:#fff;font-family:system-ui}.cover h1{font-size:96px}' } }]);

test('발표 자료의 페이지에 넣은 화면이 한 파일로 저장된다(html-slides.md 22절). CSP 는 부분의 고정 스크립트와 이동 스크립트의 sha256 을 꼭 그만큼 적고, 바깥 주소가 없다', async () => {
  const w = await world();
  await writeDeck(w.doc, w.deck, [
    `<div class="cover"><h1>Deck</h1><div data-aic-screen="${w.map}" style="width:1200px;height:600px"></div><script>alert(2)</script></div>`,
    `<div class="two"><h2 onclick="alert(1)">Sounds</h2><div data-aic-screen="${w.sounds}"></div><div data-aic-screen="${w.moving}" style="width:400px"></div></div>`,
    `<div class="three"><div data-aic-screen="${w.flow}" style="height:500px"></div><div data-aic-screen="${w.picture}" style="width:480px;height:320px"></div><a href="#first">Again</a></div>`,
  ], 'Deck </script><script>alert(9)</script>');
  const latest = await latestOf(w.doc);
  const saved = await call('save_output', { document: w.doc, instance: w.deck, format: 'html' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const html = await fileOf(w.doc, saved.output);
  fs.writeFileSync(path.join(dir, 'composed-deck.html'), html);

  // 스크립트: 부분의 고정 스크립트 넷과 이동 스크립트 하나. CSP 는 그 sha256 만 적는다
  const scripts = [...html.matchAll(EXEC)].map((m) => m[1]);
  assert.equal(scripts.length, 5, '마인드맵, 효과음, 애니메이션, 그림 부분, 이동 스크립트');
  assert.equal(new Set(scripts).size, 5);
  assert.equal(scripts[4], DECK_SCRIPT, '마지막은 빌드 때 만든 이동 스크립트이고 부분의 스크립트 뒤다');
  assert.ok(scripts[4].includes(DECK_RUNTIME), '이동 스크립트를 글자 그대로 담는다');
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1];
  assert.ok(csp, 'CSP 가 있다');
  const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src '))!.slice('script-src '.length).split(' ');
  assert.deepEqual(scriptSrc.sort(), scripts.map((s) => `'sha256-${sha(s)}'`).sort(), 'CSP 는 파일 안 스크립트의 sha256 을 꼭 그만큼 적는다');
  assert.ok(scriptSrc.includes(`'sha256-${DECK_SCRIPT_SHA256}'`));
  assert.match(csp, /^default-src 'none'; /);
  assert.match(csp, /connect-src 'none'/);
  for (const part of ['aic.mindmap', 'aic.sfx', 'aic.animation']) assert.equal(html.split(`<section data-aic-part="${part}"`).length - 1, 1, part);
  assert.equal(html.split('<section data-aic-part="aic.picture"').length - 1, 2, '그림 부분은 순서도와 PNG 둘');

  // 페이지와 이동 줄은 그대로이고, 부분은 표시 요소 안에 든다
  assert.equal(html.split('<section class="aic-slide"').length - 1, 3, '페이지 셋');
  assert.equal(html.split('<nav class="aic-nav"').length - 1, 3, '이동 줄 셋');
  assert.match(html, new RegExp(`<div data-aic-screen="${w.map}" style="width:1200px;height:600px" data-aic-key="e\\d+">\\n<section data-aic-part="aic\\.mindmap"`));
  assert.ok(html.includes('/* aic.html-slides: screens */'), '부분의 크기를 맞추는 CSS');

  // 데이터 칸은 JSON 이고, 데이터 칸과 고정 스크립트 밖에는 script 가 없다. AI 가 쓴 스크립트와 on 속성은 빠졌다
  for (const m of html.matchAll(DATA)) JSON.parse(m[1]);
  assert.doesNotMatch(html.replace(DATA, '').replace(EXEC, ''), /<\/?script/i);
  assert.ok(!html.includes('alert(2)') && !/\sonclick=/i.test(html));
  assert.ok(!html.includes('alert(3)</script>') && !html.includes('alert(9)</script>'), '작업의 글에 든 </script> 는 바꿔 적었다');
  assert.ok(html.includes('<title>Deck &lt;/script&gt;&lt;script&gt;alert(9)&lt;/script&gt;</title>'), html.slice(0, 900));

  // 바깥 주소가 없다
  for (const m of html.matchAll(/(?:https?|ftp)(?::|%3A)(?:\/\/|%2F%2F)([^\s"'<>%/]*)/gi)) assert.equal(m[1], 'www.w3.org', `바깥 주소: ${m[0]}`);
  for (const m of html.matchAll(/\s(src|href|action|poster|srcset|data)\s*=\s*"([^"]*)"/gi)) assert.ok(/^(data:|#)/.test(m[2]), `${m[1]}="${m[2].slice(0, 60)}"`);
  assert.doesNotMatch(html, /<(iframe|object|embed|link|base|form)\b/i);
  assert.ok(html.includes('data:image/png;base64,iVBOR'), 'PNG 의 원본이 합쳐졌다');
  assert.doesNotMatch(html, /asset:[A-Za-z0-9_-]/);

  // 기준과 넣은 화면이 머리 주석에 있다. 같은 상태를 다시 저장하면 같은 글이다
  const comment = /<!-- ([\s\S]*?) -->/.exec(html)?.[1] ?? '';
  const v = (p: { manifest: { version: string } }) => p.manifest.version;
  assert.ok(comment.startsWith(`aic.html-slides ${v(slides)}; deck `), comment);
  assert.ok(comment.includes(`revision ${latest}; screens ${w.map} aic.mindmap ${v(mindmap)}, ${w.sounds} aic.sfx ${v(sfx)}, ${w.moving} aic.animation ${v(animation)}, ${w.flow} aic.flowchart ${v(flowchart)} picture, ${w.picture} aic.png ${v(png)} picture`), comment);
  const again = await call('save_output', { document: w.doc, instance: w.deck, format: 'html' });
  assert.equal(await fileOf(w.doc, again.output), html);

  // 화면이 없는 발표 자료는 지금까지의 파일이다(CSP 없이 이동 스크립트가 그대로 들고 AI 의 스크립트도 남는다)
  await writeDeck(w.doc, w.deck, ['<h1>plain</h1><script>window.x = 1;</script>']);
  const plain = await call('save_output', { document: w.doc, instance: w.deck, format: 'html' });
  const plainHtml = await fileOf(w.doc, plain.output);
  assert.ok(!plainHtml.includes('data-aic-part') && !plainHtml.includes('Content-Security-Policy') && !plainHtml.includes('screens '), plainHtml.slice(0, 400));
  assert.deepEqual([...plainHtml.matchAll(EXEC)].map((m) => m[1]), ['window.x = 1;', `\n${DECK_RUNTIME}\n`]);
});

/** 발표 자료에 넣을 수 없는 화면을 가리켜 저장하고 거절을 돌려준다. 출력은 늘지 않는다. */
async function refusedInDeck(w: World, deck: string, id: string) {
  await writeDeck(w.doc, deck, ['<h1>before</h1>', `<div data-aic-screen="${id}"></div>`]);
  const before = (await outputsOf(w.doc)).length;
  const r = await call('save_output', { document: w.doc, instance: deck, format: 'html' });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal((await outputsOf(w.doc)).length, before, '아무것도 남지 않는다');
  return r as { error: string; summary: string };
}

test('발표 자료에는 html 디자인의 쪽, 다른 발표 자료, 자기 자신, 코드 보기를 넣지 못한다(코어가 기능으로 거절한다)', async () => {
  const w = await world();
  const listOk = `Screens of this work that can be put in the page: ${w.map} (Plan map, aic.mindmap), ${w.map2} (Second map, aic.mindmap), ${w.sounds} (Sounds, aic.sfx), ${w.moving} (Ball, aic.animation), ${w.flow} (Flow, aic.flowchart), ${w.picture} (Photo </script>, aic.png)`;
  const place = (id: string) => `The page puts screen ${id} in it (data-aic-screen="${id}")`;

  const page = await refusedInDeck(w, w.deck, w.page);
  assert.equal(page.error, 'UNSUPPORTED_CAPABILITY');
  assert.match(page.summary, new RegExp(`^${place(w.page).replace(/[()]/g, '\\$&')}, but .* \\(aic\\.html-design\\) has no picture that can be put in a page\\. Nothing was saved\\. `));
  assert.ok(page.summary.endsWith(listOk), page.summary);

  const self = await refusedInDeck(w, w.deck, w.deck);
  assert.equal(self.error, 'INVALID_INPUT');
  assert.equal(self.summary, `${place(w.deck)}, but that is this page itself. Nothing was saved. ${listOk}`);

  const other = await add(w.doc, slides.manifest.id, 'Other deck', [{ op: 'deck.write', input: { slides: ['<h1>x</h1>'] } }]);
  const deck2 = await refusedInDeck(w, w.deck, other);
  assert.equal(deck2.error, 'UNSUPPORTED_CAPABILITY');
  assert.equal(deck2.summary, `${place(other)}, but Other deck (aic.html-slides) has no picture that can be put in a page. Nothing was saved. ${listOk}`);

  const code = await refusedInDeck(w, w.deck, w.code);
  assert.equal(code.error, 'UNSUPPORTED_CAPABILITY');
  assert.equal(code.summary, `${place(w.code)}, but Code (aic.code-viewer) has no picture that can be put in a page. Nothing was saved. ${listOk}`);
  assert.deepEqual(await outputsOf(w.doc), []);
});
