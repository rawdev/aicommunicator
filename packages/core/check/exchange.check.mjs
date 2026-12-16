// 화면 사이에 데이터를 넘기는 두 도구(export_data, import_data)를 실제 코어로 해 본다(draft_plugin_exchange.md 11절 2번의 시험). npm test 에는 넣지 않는다.
//   AIC_NO_BROWSER=1 node --import tsx packages/core/check/exchange.check.mjs
// 코어는 소스의 main.ts 를 자식 프로세스로 켠다(포트는 AIC_PORT, 기본 4421). data 폴더는 새 임시 폴더이고 4320 의 코어와 저장소의 data/ 는 쓰지 않는다.
// 플러그인은 그 코어가 켤 때처럼 packages/plugin-* 의 dist 를 올린다(빌드는 하지 않는다). 키는 그 임시 코어가 임시 data 폴더에 만든 keys.json 에서
// 읽고 출력에 싣지 않는다. AI 의 일은 모두 MCP 도구로 하고, 사람의 일(작업 고르기, 원격 참여자 키 만들기)은 사람 키로 화면의 API 를 부른다.
// 확인에는 MCP 응답 말고도 임시 코어의 SQLite(읽기 전용), 임시 data 폴더의 데이터 파일(exchange/), 작업 폴더의 파일을 읽는다.
// 단계마다 "통과: ..." 나 "실패: ..." 한 줄을 쓰고, 하나라도 실패하면 1 로 끝난다. 끝에 코어를 끄고 임시 폴더를 지운다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PORT = Number(process.env.AIC_PORT ?? 4421);
const url = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MB = 1024 * 1024;
/** 코어가 그림을 DB 에 넣는 한도(engine.ts 의 largeBytes). */
const LARGE = 10 * MB;
/** 그림을 그리는 도구는 오래 걸릴 수 있다. MCP 클라이언트의 기본 60초 대신 쓴다. */
const LONG = { timeout: 600_000 };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-exchange-check-'));
const dataDir = path.join(tmp, 'data');
const workDir = path.join(tmp, 'work');
const inputs = path.join(tmp, 'inputs');
fs.mkdirSync(inputs);

// ---- 결과 ----
let failed = false;
async function step(name, fn) {
  try {
    const note = await fn();
    console.log(`통과: ${name}${note ? ` (${note})` : ''}`);
    return true;
  } catch (e) {
    failed = true;
    console.log(`실패: ${name}: ${String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 1500)}`);
    return false;
  }
}

// ---- 코어 ----
let coreLog = '';
let core = null;
/** 코어의 출력. 사람 키가 든 화면 주소는 가린다. */
const maskedLog = () => coreLog.replace(/#key=[^\s]+/g, '#key=(hidden)').replace(/Bearer\s+[^\s"]+/g, 'Bearer (hidden)');

async function startCore() {
  const busy = await fetch(url).then(() => true).catch(() => false);
  if (busy) throw new Error(`포트 ${PORT} 에 이미 무엇인가 답한다. AIC_PORT 로 다른 포트를 준다`);
  for (const id of ['mindmap', 'tree', 'table', 'flowchart', 'html-slides', 'html-design', 'png']) {
    if (!fs.existsSync(path.join(root, 'packages', `plugin-${id}`, 'dist', 'logic.js'))) throw new Error(`packages/plugin-${id}/dist/logic.js 가 없다. 그 플러그인을 먼저 빌드한다`);
  }
  core = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'packages/core/src/main.ts'), '--port', String(PORT), '--data', dataDir], {
    cwd: root,
    // 화면을 열지 않고, 새 버전 확인과 등록 사이트에 닿지 않는다(닿지 않는 주소)
    env: { ...process.env, AIC_NO_BROWSER: '1', AIC_NO_UPDATE_CHECK: '1', AIC_REGISTRY: 'http://127.0.0.1:9' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  core.stdout.on('data', (b) => { coreLog += b; });
  core.stderr.on('data', (b) => { coreLog += b; });
  const end = Date.now() + 90_000;
  while (!/^Screen: /m.test(coreLog)) {
    if (core.exitCode !== null) throw new Error(`코어가 켜지지 않고 끝났다(${core.exitCode}): ${maskedLog().slice(-1500)}`);
    if (Date.now() > end) throw new Error(`90초 안에 코어가 켜지지 않았다: ${maskedLog().slice(-1500)}`);
    await sleep(100);
  }
}

async function stopCore(humanKey) {
  if (!core || core.exitCode !== null) return;
  if (humanKey) await fetch(`${url}/api/stop`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}` } }).catch(() => undefined);
  for (let i = 0; i < 200 && core.exitCode === null; i += 1) await sleep(100);
  if (core.exitCode === null) {
    core.kill();
    for (let i = 0; i < 50 && core.exitCode === null; i += 1) await sleep(100);
  }
}

// ---- MCP ----
/** 모든 MCP 응답(누가, 어느 도구, 글 전체). 12번이 경로가 없는지 본다. */
const answers = [];
async function mcp(key, name) {
  const c = new Client({ name, version: '1.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return c;
}
/** 도구를 부르고 첫 글을 읽는다. JSON 객체면 풀어서, 아니면 글 그대로 돌려준다. */
async function call(c, who, tool, args) {
  const r = await c.callTool({ name: tool, arguments: args }, undefined, LONG);
  const text = r.content.map((x) => x.text ?? '').join('\n');
  answers.push({ who, tool, text });
  const first = r.content.find((x) => x.type === 'text')?.text ?? '';
  if (first.startsWith('{')) {
    try {
      return JSON.parse(first);
    } catch {
      // 글이다
    }
  }
  return first;
}
const short = (v) => JSON.stringify(v).slice(0, 900);
let reqNo = 0;
const rid = () => `check-${(reqNo += 1)}`;

// ---- 임시 코어의 SQLite(읽기 전용) ----
function withDb(fn) {
  const d = new Database(path.join(dataDir, 'aic.sqlite'), { readonly: true, fileMustExist: true });
  try {
    return fn(d);
  } finally {
    d.close();
  }
}
/** 모든 표의 줄 수. */
const dbCounts = () =>
  withDb((d) => {
    const names = d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    return Object.fromEntries(names.map((n) => [n, d.prepare(`SELECT count(*) AS c FROM "${n}"`).get().c]));
  });
const revisionCount = () => withDb((d) => d.prepare('SELECT count(*) AS c FROM revisions').get().c);
const fileRow = (id) => withDb((d) => d.prepare('SELECT id, location, path, bytes, width, height, media_type AS mediaType, reduced_kind AS reducedKind FROM files WHERE id = ?').get(id));
const blobsOfSize = (bytes) => withDb((d) => d.prepare('SELECT count(*) AS c FROM blobs WHERE length(content) = ?').get(bytes).c);

// ---- 임시 data 폴더의 데이터 파일 ----
const dataFile = (id) => JSON.parse(fs.readFileSync(path.join(dataDir, 'exchange', `${id}.json`), 'utf8'));
/** 나무의 모양: [제목, [아이 모양...]]. 칸 이름은 두 플러그인 모두 title 이다. */
const treeShape = (nodes) => nodes.map((n) => [n.title, treeShape(n.children ?? [])]);

/** 폴더 아래의 모든 파일(상대 경로와 크기). */
function walk(dir, skip = []) {
  const out = [];
  const go = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (skip.some((s) => path.resolve(p) === path.resolve(s))) continue;
      if (e.isDirectory()) go(p);
      else out.push({ file: p, bytes: fs.statSync(p).size });
    }
  };
  if (fs.existsSync(dir)) go(dir);
  return out;
}

/** 무작위 픽셀의 PNG(RGB, 압축하지 않은 것과 거의 같은 크기). 플러그인이 그리는 그림을 10MB 넘게 하려고 쓴다. */
function noisePng(width, height) {
  const line = width * 3 + 1;
  const raw = Buffer.alloc(line * height);
  for (let y = 0; y < height; y += 1) crypto.randomFillSync(raw, y * line + 1, width * 3);
  const chunk = (type, body) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const head = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head, body])) >>> 0);
    return Buffer.concat([len, head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}
/** PNG 파일 머리의 가로와 세로. */
function pngDims(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(24);
    fs.readSync(fd, head, 0, 24, 0);
    return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
  } finally {
    fs.closeSync(fd);
  }
}

// ---- 시험 ----
let keys = null;
let ai = null;
let remote = null;
let remoteKey = null;
let doc = null;
/** 다음 쓰기 요청의 기준. 모든 쓰기 응답의 revision 으로 고친다. */
let base = null;
const inst = {};

const setup = await step('준비: 임시 코어를 켜고 작업과 화면을 만든다', async () => {
  await startCore();
  keys = JSON.parse(fs.readFileSync(path.join(dataDir, 'keys.json'), 'utf8'));
  ai = await mcp(keys.ai, 'exchange-check');
  const made = await call(ai, 'local', 'create_document', { title: 'Exchange check', plugin: 'aic.mindmap' });
  assert.equal(made.ok, true, short(made));
  // 사람이 화면의 선택창에서 고른다
  const chosen = await (await fetch(`${url}/api/starts/${encodeURIComponent(made.start)}/choose`, { method: 'POST', headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' }, body: JSON.stringify({ title: made.title }) })).json();
  assert.equal(chosen.ok, true, short(chosen));
  doc = chosen.start.document;
  base = chosen.start.revision;
  inst.map = chosen.start.instance;
  for (const [k, pkg, title] of [
    ['tree1', 'aic.tree', 'Tree from the map'],
    ['tree2', 'aic.tree', 'Plan tree'],
    ['tableA', 'aic.table', 'Sales'],
    ['tableB', 'aic.table', 'Ledger'],
    ['flowA', 'aic.flowchart', 'Order flow'],
    ['flowB', 'aic.flowchart', 'Order flow in parts'],
    ['flowC', 'aic.flowchart', 'Flow from others'],
    ['slides', 'aic.html-slides', 'Deck'],
    ['design', 'aic.html-design', 'Page'],
    ['png', 'aic.png', 'Noise picture'],
  ]) {
    const r = await call(ai, 'local', 'add_instance', { document: doc, request_id: rid(), base_revision: base, package: pkg, title });
    assert.equal(r.ok, true, short(r));
    base = r.revision;
    inst[k] = r.instance;
  }
  const loaded = /^Plugins: (.*)$/m.exec(coreLog)?.[1] ?? '';
  const used = loaded.split(', ').filter((p) => /^aic\.(mindmap|tree|table|flowchart|html-slides|html-design|png) /.test(p));
  return `포트 ${PORT}, 작업 ${doc}, 올린 플러그인 ${used.join(', ')}`;
});

/** AI 가 화면을 옮긴다(propose_switch). done 이면 커서를 사람에게 돌려준다. */
async function switchTo(instance, done = false) {
  const r = await call(ai, 'local', 'propose_switch', { document: doc, request_id: rid(), base_revision: base, to: instance, ...(done ? { done: true } : {}) });
  assert.equal(r.ok === true && r.switched === true, true, `propose_switch ${instance}: ${short(r)}`);
  base = r.revision;
  return r;
}
async function apply(steps, extra = {}) {
  const r = await call(ai, 'local', 'apply_operation', { document: doc, request_id: rid(), base_revision: base, steps, ...extra });
  assert.equal(r.ok, true, `apply_operation: ${short(r)}`);
  base = r.revision;
  return r;
}
async function exportData(c, who, args) {
  const r = await call(c, who, 'export_data', { document: doc, ...args });
  assert.match(String(r.data), /^data-\d+$/, `export_data: ${short(r)}`);
  return r;
}
async function preview(c, who, args) {
  const r = await call(c, who, 'import_data', { document: doc, preview: true, ...args });
  assert.equal(r.ok, true, `import_data preview: ${short(r)}`);
  return r;
}
async function importReal(c, who, args) {
  const r = await call(c, who, 'import_data', { document: doc, request_id: rid(), base_revision: base, ...args });
  assert.equal(r.ok, true, `import_data: ${short(r)}`);
  base = r.revision;
  return r;
}
/** 화면의 상태(read_concept json 의 body). */
const body = async (c, who, instance) => (await call(c, who, 'read_concept', { document: doc, instance, form: 'json' })).body;

// 원본들을 AI 의 조작으로 만든다
const map = {};
const flowKeys = {};
let tableB = null;
let pages = [];
const built =
  setup &&
  (await step('준비: 원본 화면을 apply_operation 으로 만든다(가지 200개 마인드맵, 500행 표, 순서도, 슬라이드)', async () => {
    // 마인드맵: 가운데 주제 아래 가지 200개(10, 50, 140 의 세 층)와 연결선 둘
    const COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'gray'];
    const steps = [{ op: 'node.add', as: '$c', input: { title: 'Launch plan' } }];
    for (let i = 1; i <= 10; i += 1) {
      steps.push({ op: 'node.add', as: `$a${i}`, input: { parent: '$c', title: `Area ${i}`, ...(i <= 8 ? { color: COLORS[i - 1] } : {}) } });
      for (let j = 1; j <= 5; j += 1) steps.push({ op: 'node.add', as: `$a${i}_${j}`, input: { parent: `$a${i}`, title: `Area ${i} topic ${j}` } });
    }
    let k = 0;
    for (let i = 1; i <= 10; i += 1) {
      for (let j = 1; j <= 5; j += 1) {
        const n = k < 40 ? 3 : 2;
        k += 1;
        for (let m = 1; m <= n; m += 1) steps.push({ op: 'node.add', input: { parent: `$a${i}_${j}`, title: `Area ${i} topic ${j} item ${m}` } });
      }
    }
    steps.push({ op: 'link.add', input: { from: '$a1_1', to: '$a2_1', label: 'depends on' } });
    steps.push({ op: 'link.add', input: { from: '$a3', to: '$a7', label: 'shares budget' } });
    const m = await apply(steps);
    Object.assign(map, m.ids);
    const mm = await body(ai, 'local', inst.map);
    assert.equal(mm.nodes.length, 201, `마인드맵 노드 ${mm.nodes.length}`);

    // 순서도: 상자 12개와 화살표 13개
    await switchTo(inst.flowA);
    const mermaid = [
      'flowchart TB',
      '  start([Start]) --> read[Read order]',
      '  read --> stock{In stock?}',
      '  stock -->|yes| pack[Pack]',
      '  stock -->|no| back[Back order]',
      '  back --> notify[/Notify customer/]',
      '  notify --> wait[Wait for stock]',
      '  wait -.-> stock',
      '  pack --> ship[Ship]',
      '  ship --> rec[(Update records)]',
      '  rec --> paid{Paid?}',
      '  paid -->|yes| done([Done])',
      '  paid -->|no| invoice[Send invoice]',
      '  invoice ==> paid',
    ].join('\n');
    await apply([{ op: 'flow.mermaid', input: { text: mermaid } }]);
    const fa = await body(ai, 'local', inst.flowA);
    assert.deepEqual([fa.nodes.length, fa.edges.length], [12, 13]);
    for (const n of fa.nodes) flowKeys[n.key] = n.id;

    // 표 둘: 500행의 원본과, 열 열쇠가 다르고 행 둘이 있는 대상
    await switchTo(inst.tableA);
    const REGIONS = ['North', 'South', 'East', 'West', 'Central'];
    const rows = Array.from({ length: 500 }, (_, i) => [REGIONS[i % 5], `2026-${String(1 + (i % 12)).padStart(2, '0')}`, 100 + ((i * 37) % 900) + (i % 4) / 4, 1 + ((i * 13) % 50)]);
    await apply([{ op: 'table.add', input: { name: 'Sales 2026', columns: [{ key: 'region', name: 'Region', type: 'text' }, { key: 'month', name: 'Month', type: 'date' }, { key: 'sales', name: 'Sales', type: 'number', unit: 'USD' }, { key: 'units', name: 'Units', type: 'number' }], rows } }]);
    await switchTo(inst.tableB);
    const tb = await apply([
      { op: 'table.add', as: '$t', input: { name: 'Ledger', columns: [{ key: 'area', name: 'Area', type: 'text' }, { key: 'period', name: 'Period', type: 'date' }, { key: 'revenue', name: 'Revenue', type: 'number', unit: 'USD' }, { key: 'qty', name: 'Quantity', type: 'number' }], rows: [['Head office', '2025-12', 10, 1], ['Branch', '2025-12', 20, 2]] } },
    ]);
    tableB = tb.ids.$t;

    // 슬라이드: 페이지 셋
    await switchTo(inst.slides);
    const deck = await apply([{ op: 'deck.write', input: { slides: ['<div><h1>Exchange check</h1></div>', '<div><h2>Order flow</h2></div>', '<div><h2>Noise</h2></div>'], title: 'Exchange check', lang: 'en' } }]);
    pages = deck.created.filter((id) => /^sl\d+$/.test(id));
    assert.equal(pages.length, 3, short(deck));
    return `마인드맵 노드 201개(가지 200개), 순서도 상자 12개와 화살표 13개, 표 ${rows.length}행, 슬라이드 페이지 ${pages.join(', ')}`;
  }));

if (!built) {
  await finish();
}

// 1 --------------------------------------------------------------------------------------------------------------------------------
let mapData = null;
await step('1. 가지 200개 마인드맵 전체를 빈 트리로 넘기면 트리에 같은 모양의 노드가 생긴다', async () => {
  const empty = await body(ai, 'local', inst.tree1);
  assert.equal(empty.nodes.length, 0, '트리가 비어 있지 않다');
  const out = await exportData(ai, 'local', { instance: inst.map });
  mapData = out.data;
  assert.deepEqual(out.counts, { items: 201, roots: 1, depth: 4, byDepth: [1, 10, 50, 140] }, short(out.counts));
  const pre = await preview(ai, 'local', { instance: inst.tree1, data: out.data, instructions: { place: { mode: 'append' } } });
  assert.deepEqual(pre.create, { node: 201 }, short(pre));
  await switchTo(inst.tree1);
  const real = await importReal(ai, 'local', { data: out.data, instructions: { place: { mode: 'append' } }, human_words: 'put the whole mind map into the tree' });
  const tree = await body(ai, 'local', inst.tree1);
  assert.equal(tree.nodes.length, 201, `트리 노드 ${tree.nodes.length}`);
  const back = await exportData(ai, 'local', { instance: inst.tree1 });
  assert.deepEqual(back.counts, out.counts, `트리를 다시 내보낸 수 ${short(back.counts)}`);
  // 데이터 파일로 제목과 차례까지 견준다
  assert.deepEqual(treeShape(dataFile(back.data).data.roots), treeShape(dataFile(out.data).data.roots), '제목이나 차례가 다르다');
  const dropped = (real.dropped ?? []).map((d) => `${d.what}${d.count !== undefined ? ` ${d.count}` : ''}`).join(', ');
  return `노드 201개, 깊이별 [1, 10, 50, 140], 제목과 차례가 같다. dropped: ${dropped || '없음'}`;
});

// 2 --------------------------------------------------------------------------------------------------------------------------------
await step('2. 마인드맵에서 고른 가지(scope records)를 트리의 노드 아래(place under)로 넘기고, 다시 넘기면 같은 노드를 고치고 늘리지 않는다', async () => {
  await switchTo(inst.tree2);
  const t = await apply([
    { op: 'node.add', as: '$r', input: { title: 'Plan' } },
    { op: 'node.add', as: '$k', input: { parent: '$r', title: 'Risks' } },
    { op: 'node.add', input: { parent: '$r', title: 'Budget' } },
  ]);
  const risks = t.ids.$k;
  const picked = [map.$a2, map.$a5];
  const out = await exportData(ai, 'local', { instance: inst.map, scope: { records: picked } });
  assert.deepEqual([out.counts.items, out.counts.roots], [42, 2], short(out.counts));
  const ins = { place: { mode: 'under', at: risks } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(pre.create, { node: 42 }, short(pre));
  const first = await importReal(ai, 'local', { data: out.data, instructions: ins });
  const after1 = await body(ai, 'local', inst.tree2);
  assert.equal(after1.nodes.length, 45, `첫 들이기 뒤 노드 ${after1.nodes.length}`);
  const under = after1.nodes.filter((n) => n.parent === risks).map((n) => n.title);
  assert.deepEqual(under, ['Area 2', 'Area 5'], short(under));
  // 원본에서 이름을 바꾸고 같은 범위를 다시 내보내 다시 들인다
  await switchTo(inst.map);
  await apply([{ op: 'node.update', input: { node: map.$a2, title: 'Area 2 renamed' } }]);
  const again = await exportData(ai, 'local', { instance: inst.map, scope: { records: picked } });
  await switchTo(inst.tree2);
  const pre2 = await preview(ai, 'local', { data: again.data, instructions: ins });
  assert.deepEqual([pre2.create, pre2.change], [{}, { node: 1 }], short(pre2));
  const second = await importReal(ai, 'local', { data: again.data, instructions: ins });
  const after2 = await body(ai, 'local', inst.tree2);
  assert.equal(after2.nodes.length, 45, `다시 들인 뒤 노드 ${after2.nodes.length}`);
  assert.deepEqual(second.ids, first.ids, '항목마다의 record 가 첫 들이기와 다르다');
  assert.equal(after2.nodes.find((n) => n.id === first.ids[map.$a2])?.title, 'Area 2 renamed');
  return `처음 42개를 ${risks} 아래에 만들고, 다시 들이면 새 노드 0개와 고친 노드 1개, 노드 수 45 그대로`;
});

// 3 --------------------------------------------------------------------------------------------------------------------------------
let tableData = null;
await step('3. 500행 표를 열 열쇠가 다른 표에 map 으로 열 이름을 바꿔 덧붙이면(place append) 행과 값이 그대로 들어간다', async () => {
  const out = await exportData(ai, 'local', { instance: inst.tableA });
  tableData = out.data;
  assert.equal(out.counts.rows, 500, short(out.counts));
  const ins = { map: { region: 'area', month: 'period', sales: 'revenue', units: 'qty' }, place: { mode: 'append', at: tableB } };
  // 대상이 tableB 를 편집하고 있다(준비의 마지막 표)
  await switchTo(inst.tableB);
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(pre.received?.fields, ['area', 'period', 'revenue', 'qty'], short(pre.received));
  const real = await importReal(ai, 'local', { data: out.data, instructions: ins, human_words: 'add the sales rows to the ledger' });
  const back = await exportData(ai, 'local', { instance: inst.tableB });
  assert.equal(back.counts.rows, 502, short(back.counts));
  const src = dataFile(out.data).data;
  const dst = dataFile(back.data).data;
  assert.deepEqual(dst.columns.map((c) => c.key), ['area', 'period', 'revenue', 'qty']);
  assert.deepEqual(dst.rows.slice(0, 2), [['Head office', '2025-12', 10, 1], ['Branch', '2025-12', 20, 2]], '앞의 두 행이 바뀌었다');
  assert.deepEqual(dst.rows.slice(2), src.rows, '덧붙인 행의 값이 원본과 다르다');
  return `대상 표 ${tableB} 의 행 2개 뒤에 500행이 원본 값 그대로 들어갔다. dropped: ${(real.dropped ?? []).length}`;
});

// 4 --------------------------------------------------------------------------------------------------------------------------------
let smallPicture = null;
await step('4. 순서도 그림(export_data 의 picture png)을 HTML 슬라이드의 페이지에 넣는다(place slide)', async () => {
  const out = await exportData(ai, 'local', { instance: inst.flowA, picture: { format: 'png' } });
  assert.equal(out.shape, 'file');
  const pic = out.samples?.[0] ?? {};
  await switchTo(inst.slides);
  const ins = { place: { mode: 'slide', at: pages[1] }, options: { alt: 'Order flow chart' } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.equal(pre.files?.[0]?.to, 'database', short(pre.files));
  // 다음 단계(미리보기)가 커서를 보도록 커서를 사람에게 돌려준다
  const real = await importReal(ai, 'local', { data: out.data, instructions: ins, done: true });
  smallPicture = { file: real.files?.picture, bytes: pic.bytes };
  assert.match(String(smallPicture.file), /^file-\d+$/, short(real));
  const page = String(await call(ai, 'local', 'read_concept', { document: doc, instance: inst.slides, scope: pages[1] }));
  assert.match(page, /<img[^>]*asset:/, '페이지에 asset: 그림이 없다');
  return `그림 ${pic.name} ${pic.bytes} 바이트가 ${smallPicture.file} 로 ${pages[1]} 에 들어갔다`;
});

// 5 --------------------------------------------------------------------------------------------------------------------------------
await step('5. 미리보기는 아무것도 쓰지 않는다(마지막 revision, DB 의 모든 표의 줄 수, 대상의 record 수, 커서가 그대로다)', async () => {
  const cursorBefore = (await call(ai, 'local', 'describe_document', { document: doc })).cursor;
  assert.equal(cursorBefore.holder, null, `미리보기 앞에 커서가 비어 있지 않다: ${short(cursorBefore)}`);
  const recBefore = await body(ai, 'local', inst.tableB);
  const baseBefore = (await call(ai, 'local', 'read_concept', { document: doc, instance: inst.tableB, form: 'json' })).base;
  const countsBefore = dbCounts();
  const exchangeBefore = fs.readdirSync(path.join(dataDir, 'exchange')).sort();
  const pre = await preview(ai, 'local', { instance: inst.tableB, data: tableData, instructions: { map: { region: 'area', month: 'period', sales: 'revenue', units: 'qty' }, place: { mode: 'replace', at: tableB } } });
  const countsAfter = dbCounts();
  const exchangeAfter = fs.readdirSync(path.join(dataDir, 'exchange')).sort();
  assert.ok(pre.onTarget?.changed >= 1, `미리보기가 바뀔 것을 알리지 않았다: ${short(pre)}`);
  assert.deepEqual(countsAfter, countsBefore, 'DB 의 줄 수가 바뀌었다');
  assert.deepEqual(exchangeAfter, exchangeBefore, '데이터 폴더의 파일이 바뀌었다');
  const baseAfter = (await call(ai, 'local', 'read_concept', { document: doc, instance: inst.tableB, form: 'json' })).base;
  assert.equal(baseAfter, baseBefore, '마지막 revision 이 바뀌었다');
  assert.deepEqual(await body(ai, 'local', inst.tableB), recBefore, '대상 화면의 상태가 바뀌었다');
  const cursorAfter = (await call(ai, 'local', 'describe_document', { document: doc })).cursor;
  assert.equal(cursorAfter.holder, null, `미리보기 뒤에 커서를 누가 쥐었다: ${short(cursorAfter)}`);
  return `마지막 revision ${baseAfter}, 표 ${Object.keys(countsAfter).length}개의 줄 수, 커서(비어 있음)가 그대로다. 미리보기가 알린 것: 바뀔 record ${pre.onTarget.changed}개`;
});

// 6 --------------------------------------------------------------------------------------------------------------------------------
await step('6. 실제 들이기는 revision 하나이고, 그 앞 revision 으로 restore 하면 대상이 돌아온다', async () => {
  // 옮기기의 revision(공통의 revision)으로 restore 한다. 사람의 화면이 없는 이 검사에서는 AI 의 변경이 공통에 들지 않는다. restore 는 그때 이 AI 가
  // 보던 상태로 돌아가므로 앞 단계에서 다른 화면에 쓴 것이 그대로 남아야 한다(2026-12-06 에 고침. 그 앞에는 그때의 공통 상태로 돌아가 모두 지워졌다)
  await switchTo(inst.tableB);
  const others = {};
  for (const k of ['map', 'tree1', 'tree2', 'tableA', 'flowA', 'slides']) others[k] = await body(ai, 'local', inst[k]);
  const before = await body(ai, 'local', inst.tableB);
  const revBefore = base;
  const countBefore = revisionCount();
  const real = await importReal(ai, 'local', { data: tableData, instructions: { select: { rows: [0, 9] }, map: { region: 'area', month: 'period', sales: 'revenue', units: 'qty' }, place: { mode: 'append', at: tableB } } });
  assert.equal(revisionCount(), countBefore + 1, `revision 이 ${revisionCount() - countBefore}개 늘었다`);
  const history = await call(ai, 'local', 'read_history', { document: doc, at: real.revision });
  assert.match(JSON.stringify(history), /importData/, `read_history 의 원인에 importData 가 없다: ${short(history)}`);
  const mid = await body(ai, 'local', inst.tableB);
  assert.equal(mid.tables[0].rows.length, before.tables[0].rows.length + 10);
  const restored = await call(ai, 'local', 'restore', { document: doc, request_id: rid(), base_revision: base, to_revision: revBefore, done: true });
  assert.equal(restored.ok, true, short(restored));
  base = restored.revision;
  assert.deepEqual(await body(ai, 'local', inst.tableB), before, 'restore 뒤의 표가 들이기 앞과 다르다');
  for (const k of Object.keys(others)) assert.deepEqual(await body(ai, 'local', inst[k]), others[k], `restore 가 다른 화면 ${inst[k]} 을 바꾸었다`);
  return `들이기 ${real.revision} 하나로 행 10개가 늘고, ${revBefore} 로 restore 한 ${restored.revision} 에서 표가 들이기 앞과 같고 다른 화면은 그대로다`;
});

// 7 --------------------------------------------------------------------------------------------------------------------------------
await step('7. 순서도 그래프를 두 부분(select nodes)으로 나눠 들이면 둘째 부분의 선이 첫째 부분이 만든 노드를 가리킨다', async () => {
  const out = await exportData(ai, 'local', { instance: inst.flowA });
  assert.deepEqual([out.counts.nodes, out.counts.edges], [12, 13], short(out.counts));
  const fa = await body(ai, 'local', inst.flowA);
  const part1 = ['start', 'read', 'stock', 'pack', 'back', 'notify'].map((k) => flowKeys[k]);
  const part2 = ['wait', 'ship', 'rec', 'paid', 'done', 'invoice'].map((k) => flowKeys[k]);
  await switchTo(inst.flowB);
  const p1 = await importReal(ai, 'local', { data: out.data, instructions: { select: { nodes: part1 }, place: { mode: 'append' } } });
  const p2 = await importReal(ai, 'local', { data: out.data, instructions: { select: { nodes: part2 }, place: { mode: 'append' } } });
  const fb = await body(ai, 'local', inst.flowB);
  assert.deepEqual([fb.nodes.length, fb.edges.length], [12, 13], `나눠 들인 뒤 상자 ${fb.nodes.length}, 화살표 ${fb.edges.length}`);
  const ids = { ...p1.ids, ...p2.ids };
  const inFirst = new Set(part1);
  const cross = fa.edges.filter((e) => inFirst.has(e.from) !== inFirst.has(e.to));
  assert.equal(cross.length, 3);
  for (const e of cross) {
    const made = p2.ids[e.id];
    assert.ok(made, `두 부분을 잇는 화살표 ${e.id} 가 둘째 부분에서 만들어지지 않았다`);
    const got = fb.edges.find((x) => x.id === made);
    assert.deepEqual([got?.from, got?.to], [ids[e.from], ids[e.to]], `화살표 ${e.id}: ${short(got)}`);
    const firstEnd = inFirst.has(e.from) ? e.from : e.to;
    assert.equal(p1.ids[firstEnd], ids[firstEnd], `화살표 ${e.id} 의 한 끝이 첫째 부분이 만든 노드가 아니다`);
  }
  // 모든 화살표가 같은 상자 사이에 같은 이름으로 있다
  for (const e of fa.edges) {
    const got = fb.edges.find((x) => x.id === ids[e.id]);
    assert.deepEqual([got?.from, got?.to, got?.label, got?.line], [ids[e.from], ids[e.to], e.label, e.line], `화살표 ${e.id}`);
  }
  return `첫째 부분 상자 6개와 화살표 5개, 둘째 부분 상자 6개와 화살표 8개(두 부분을 잇는 3개는 첫째 부분의 상자를 가리킨다)`;
});

// 8 --------------------------------------------------------------------------------------------------------------------------------
await step('8. 원격 참여자의 키(이 코어가 다른 컴퓨터의 AI 에게 만드는 키)로 export_data 와 import_data 를 부른다', async () => {
  const made = await (await fetch(`${url}/api/participants`, { method: 'POST', headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'ai', name: 'Remote helper' }) })).json();
  assert.equal(made.ok, true, `참여자를 만들지 못했다: ${made.error ?? made.summary ?? ''}`);
  remoteKey = made.key;
  // 원격 참여자는 작업마다 켠 뒤에 들어온다(cursor.md 13절 10번). 이 컴퓨터의 사람이 작업 위의 [참여자] 에서 켜는 것과 같다
  const allowed = await (await fetch(`${url}/api/documents/${encodeURIComponent(doc)}/participants`, { method: 'POST', headers: { authorization: `Bearer ${keys.human}`, 'content-type': 'application/json' }, body: JSON.stringify({ participant: made.participant.id, allowed: true }) })).json();
  assert.equal(allowed.ok, true, `작업에 켜지 못했다: ${allowed.error ?? allowed.summary ?? ''}`);
  remote = await mcp(remoteKey, 'exchange-remote');
  // 이 컴퓨터의 AI 가 대상 화면으로 옮기고 커서를 돌려준다
  await switchTo(inst.flowC, true);
  const described = await call(remote, 'remote', 'describe_document', { document: doc });
  assert.equal(described.work_folder, undefined, '원격 참여자의 describe_document 에 작업 폴더가 있다');
  const out = await exportData(remote, 'remote', { instance: inst.flowA });
  const pre = await preview(remote, 'remote', { instance: inst.flowC, data: out.data, instructions: { place: { mode: 'append' } } });
  assert.deepEqual(pre.create, { node: 12, edge: 13 }, short(pre.create));
  const real = await importReal(remote, 'remote', { data: out.data, instructions: { place: { mode: 'append' } }, done: true });
  const fc = await body(remote, 'remote', inst.flowC);
  assert.deepEqual([fc.nodes.length, fc.edges.length], [12, 13]);
  return `원격 AI(${made.participant?.id ?? '?'})가 내보내고 미리보고 들였다(${real.revision})`;
});

// 9 --------------------------------------------------------------------------------------------------------------------------------
let bigPicture = null;
await step('9. 10MB 까지의 그림은 DB 에 들고, 10MB 를 넘는 그림은 줄지 않고 작업 폴더의 그 화면 폴더(aic-screens/<플러그인 id>/<인스턴스 id>/)에만 쓰인다', async () => {
  const set = await call(ai, 'local', 'set_work_folder', { document: doc, path: workDir });
  assert.equal(set.ok, true, `set_work_folder: ${set.reason ?? set.error ?? ''}`);
  // 4번의 작은 그림은 DB 에 원본이 있다
  const small = fileRow(smallPicture.file);
  assert.deepEqual([small?.location, small?.path, small?.bytes], ['db', null, smallPicture.bytes], `4번 그림의 줄: ${short(small)}`);
  assert.ok(blobsOfSize(small.bytes) >= 1, '4번 그림의 원본이 DB 에 없다');
  // 무작위 픽셀의 그림(10MB 밑)을 PNG 그림 화면에 두고, 그 화면의 그림을 4096 으로 내보내면 10MB 를 넘는다
  const noise = path.join(inputs, 'noise.png');
  fs.writeFileSync(noise, noisePng(1800, 1800));
  assert.ok(fs.statSync(noise).size < LARGE, '무작위 그림이 10MB 를 넘었다');
  const added = await call(ai, 'local', 'add_file', { document: doc, path: noise });
  assert.equal(added.ok, true, `add_file: ${added.reason ?? added.error ?? ''}`);
  await switchTo(inst.png);
  await apply([{ op: 'canvas.start', input: { image: { file: added.file.id } } }]);
  const out = await exportData(ai, 'local', { instance: inst.png, picture: { format: 'png', size: 4096 } });
  const pic = out.samples?.[0] ?? {};
  assert.ok(pic.bytes > LARGE, `내보낸 그림이 ${pic.bytes} 바이트로 10MB 를 넘지 않는다`);
  await switchTo(inst.slides);
  const ins = { place: { mode: 'slide', at: pages[2] }, options: { alt: 'Noise' } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.equal(pre.files?.[0]?.to, 'screen folder', short(pre.files));
  const counts = dbCounts();
  const real = await importReal(ai, 'local', { data: out.data, instructions: ins, done: true });
  const row = fileRow(real.files?.picture);
  const rel = `aic-screens/aic.html-slides/${inst.slides}/${pic.name}`;
  assert.deepEqual([row?.location, row?.path, row?.bytes], ['folder', rel, pic.bytes], `그림의 줄: ${short(row)}`);
  const onDisk = path.join(workDir, ...rel.split('/'));
  assert.equal(fs.statSync(onDisk).size, pic.bytes, '화면 폴더의 파일 크기가 내보낸 그림과 다르다');
  assert.deepEqual(pngDims(onDisk), { width: 4096, height: 4096 }, '화면 폴더의 그림이 줄었다');
  // 원본은 DB 의 blobs 에도, 큰 원본 보관소(large_files, data/large-files)에도 없고, 임시 data 폴더의 데이터 파일 밖에는 화면 폴더의 그 파일 하나뿐이다
  assert.equal(blobsOfSize(pic.bytes), 0, 'DB 에 원본 크기의 blob 이 있다');
  assert.equal(dbCounts().large_files, counts.large_files, 'large_files 의 줄이 늘었다');
  const same = walk(tmp, [path.join(dataDir, 'exchange')]).filter((f) => f.bytes === pic.bytes).map((f) => path.relative(tmp, f.file).split(path.sep).join('/'));
  assert.deepEqual(same, [`work/${rel}`], `같은 크기의 파일: ${short(same)}`);
  bigPicture = { bytes: pic.bytes, file: real.files.picture };
  return `${pic.name} ${pic.bytes} 바이트(4096×4096)가 ${rel} 에만 있다(DB 에는 작업 파일 규칙대로 줄인 그림 ${row.reducedKind ?? '없음'}). 4번 그림 ${smallPicture.bytes} 바이트는 DB 에 있다`;
});

// 10 -------------------------------------------------------------------------------------------------------------------------------
await step('10. 작업 폴더가 없어지면 10MB 를 넘는 그림의 들이기는 folder_missing 으로 거절되고, 원격 참여자의 글에 경로가 없다', async () => {
  fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5 });
  // 같은 바이트의 그림은 이미 작업 파일이라 폴더에 쓰지 않으므로 크기를 바꿔 새 그림을 내보낸다
  const out = await exportData(ai, 'local', { instance: inst.png, picture: { format: 'png', size: 4000 } });
  const pic = out.samples?.[0] ?? {};
  assert.ok(pic.bytes > LARGE, `내보낸 그림이 ${pic.bytes} 바이트로 10MB 를 넘지 않는다`);
  const ins = { place: { mode: 'slide', at: pages[2] } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.equal(pre.files?.[0]?.refused, 'folder_missing', short(pre.files));
  const revs = revisionCount();
  const files = dbCounts().files;
  const fromRemote = await call(remote, 'remote', 'import_data', { document: doc, data: out.data, instructions: ins, request_id: rid(), base_revision: base });
  const remoteText = answers.at(-1).text;
  const fromLocal = await call(ai, 'local', 'import_data', { document: doc, data: out.data, instructions: ins, request_id: rid(), base_revision: base });
  const localText = answers.at(-1).text;
  for (const [who, r, text] of [['원격', fromRemote, remoteText], ['이 컴퓨터', fromLocal, localText]]) {
    assert.deepEqual([r.ok, r.reason], [false, 'folder_missing'], `${who}: ${short(r)}`);
    assert.equal(pathsIn(text).length, 0, `${who}의 글에 경로가 있다: ${pathsIn(text).join(', ')}`);
  }
  assert.equal(revisionCount(), revs, '거절된 들이기가 revision 을 남겼다');
  assert.equal(dbCounts().files, files, '거절된 들이기가 파일 줄을 남겼다');
  assert.equal(fs.existsSync(workDir), false, '거절된 들이기가 작업 폴더를 다시 만들었다');
  return `원격과 이 컴퓨터의 AI 모두 folder_missing, 글: "${fromRemote.summary}"`;
});

// 11 -------------------------------------------------------------------------------------------------------------------------------
await step('11. 대상의 규정에 맞지 않는 들이기(마인드맵 가지를 순서도로, 순서도에 꼭 있어야 하는 label 이 없다)는 data_not_accepted 로 거절되고, map 을 고치면 같은 들이기가 된다', async () => {
  const out = await exportData(ai, 'local', { instance: inst.map, scope: { records: [map.$a4] } });
  await switchTo(inst.flowC);
  const before = await body(ai, 'local', inst.flowC);
  const ins = { place: { mode: 'append' } };
  const pre = await call(ai, 'local', 'import_data', { document: doc, data: out.data, instructions: ins, preview: true });
  assert.deepEqual([pre.ok, pre.reason], [false, 'data_not_accepted'], short(pre));
  assert.ok(pre.details?.problems?.some((p) => p.field === 'label'), short(pre.details?.problems));
  const revs = revisionCount();
  const real = await call(ai, 'local', 'import_data', { document: doc, data: out.data, instructions: ins, request_id: rid(), base_revision: base });
  assert.deepEqual([real.ok, real.reason], [false, 'data_not_accepted'], short(real));
  assert.equal(revisionCount(), revs, '거절된 들이기가 revision 을 남겼다');
  const fixed = { ...ins, map: { title: 'label' } };
  const pre2 = await preview(ai, 'local', { data: out.data, instructions: fixed });
  assert.deepEqual(pre2.received?.fields, ['label'], short(pre2.received));
  const ok = await importReal(ai, 'local', { data: out.data, instructions: fixed, done: true });
  const after = await body(ai, 'local', inst.flowC);
  assert.equal(after.nodes.length, before.nodes.length + out.counts.items, `상자 ${before.nodes.length} 에서 ${after.nodes.length}`);
  const dropped = (ok.dropped ?? []).map((d) => d.what).join(', ');
  return `처음: "${pre.summary.slice(0, 160)}..." map { title: label } 뒤: 상자 ${out.counts.items}개를 들였고 dropped: ${dropped || '없음'}`;
});

await step('11-2. 순서도 그래프를 HTML 디자인에 들이면 shape_not_accepted 로 거절된다(지시서는 이 예를 data_not_accepted 로 들었다)', async () => {
  const out = await exportData(ai, 'local', { instance: inst.flowA });
  const pre = await call(ai, 'local', 'import_data', { document: doc, instance: inst.design, data: out.data, preview: true });
  assert.deepEqual([pre.ok, pre.reason], [false, 'shape_not_accepted'], short(pre));
  return `"${pre.summary}"`;
});

// 12 -------------------------------------------------------------------------------------------------------------------------------
/** 글 안의 이 컴퓨터의 경로: 임시 폴더(그 안의 data 와 작업 폴더도), 그리고 드라이브 문자로 시작하는 경로. JSON 의 겹친 \ 도 본다. */
function pathsIn(text) {
  const found = [];
  const lower = text.toLowerCase();
  for (const p of [tmp, dataDir, workDir]) {
    for (const form of [p, p.split(path.sep).join('/'), p.split(path.sep).join('\\\\')]) if (lower.includes(form.toLowerCase())) found.push(form);
  }
  for (const m of text.matchAll(/(?<![A-Za-z])[A-Za-z]:(?:\\\\|\\|\/)[^\s"']{0,60}/g)) found.push(m[0]);
  return [...new Set(found)];
}

await step('12. 1번에서 11번까지의 모든 MCP 응답에 임시 폴더, data 폴더, 드라이브 문자 경로가 없다(이 컴퓨터의 AI 에게 경로를 주도록 정한 set_work_folder, add_file, describe_document 는 뺀다)', async () => {
  const byDesign = (a) => a.who === 'local' && ['set_work_folder', 'add_file', 'describe_document'].includes(a.tool);
  const checked = answers.filter((a) => !byDesign(a));
  const bad = checked.map((a) => ({ who: a.who, tool: a.tool, paths: pathsIn(a.text) })).filter((a) => a.paths.length);
  assert.deepEqual(bad, [], short(bad));
  const tools = [...new Set(checked.map((a) => a.tool))].sort();
  const skipped = answers.filter(byDesign);
  const remoteCount = checked.filter((a) => a.who === 'remote').length;
  return `응답 ${checked.length}개(원격 ${remoteCount}개)를 보았다: ${tools.join(', ')}. 뺀 응답 ${skipped.length}개(${[...new Set(skipped.map((a) => a.tool))].join(', ')})`;
});

await finish();

async function finish() {
  await ai?.close().catch(() => undefined);
  await remote?.close().catch(() => undefined);
  await stopCore(keys?.human);
  if (core && core.exitCode === null) console.log('알림: 코어가 끝나지 않았다');
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (e) {
    console.log(`알림: 임시 폴더를 지우지 못했다: ${e.code ?? e.message}`);
  }
  if (failed) console.log(`코어의 마지막 출력:\n${maskedLog().split('\n').slice(-30).join('\n')}`);
  process.exit(failed ? 1 : 0);
}
