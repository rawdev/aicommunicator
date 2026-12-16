// 화면 사이에 데이터를 넘기는 두 도구(export_data, import_data)의 둘째 묶음(계획, 이야기, 과정 기록, 코드 보기, SVG 그림, 애니메이션)을 실제 코어로 해 본다.
// 11번은 AI 가 AIC 밖에서 얻은 결과를 AIC 의 데이터 모양으로 써서 들이는 것(data_json, data_file, draft_plugin_exchange.md 14절)이다.
// npm test 에는 넣지 않는다. 첫 묶음은 exchange.check.mjs 이고, 그 도우미(코어 켜기와 끄기, MCP, 들이기, 경로 검사)를 그대로 옮겨 왔다.
//   AIC_NO_BROWSER=1 node --import tsx packages/core/check/exchange2.check.mjs
// 코어는 소스의 main.ts 를 자식 프로세스로 켠다(포트는 AIC_PORT, 기본 4422). data 폴더는 새 임시 폴더이고 4320 의 코어와 저장소의 data/ 는 쓰지 않는다.
// 플러그인은 그 코어가 켤 때처럼 packages/plugin-* 의 dist 를 올린다(빌드는 하지 않는다). 키는 그 임시 코어가 임시 data 폴더에 만든 keys.json 에서
// 읽고 출력에 싣지 않는다. AI 의 일은 모두 MCP 도구로 하고, 사람의 일(작업 고르기, 원격 참여자 키 만들기, 저장한 파일 내려받기)은 사람 키로 화면의
// API 를 부른다. 확인에는 MCP 응답 말고도 임시 코어의 SQLite(읽기 전용)와 임시 data 폴더의 데이터 파일(exchange/)을 읽는다.
// 단계마다 "통과: ..." 나 "실패: ..." 한 줄을 쓰고, 하나라도 실패하면 1 로 끝난다. 끝에 코어를 끄고 임시 폴더를 지운다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PORT = Number(process.env.AIC_PORT ?? 4422);
const url = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 그림을 그리는 도구는 오래 걸릴 수 있다. MCP 클라이언트의 기본 60초 대신 쓴다. */
const LONG = { timeout: 600_000 };
/** 이 검사가 쓰는 플러그인. 둘째 묶음의 여섯과, 계획과 주고받는 마인드맵과 트리. */
const PLUGINS = ['plan', 'story', 'process-log', 'code-viewer', 'svg', 'animation', 'mindmap', 'tree'];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-exchange2-check-'));
const dataDir = path.join(tmp, 'data');
/** 작업 폴더. 11-2 에서 정하고, AI 가 쓴 JSON 파일을 그 안의 화면 폴더에 둔다. 12번의 경로 검사가 이 경로도 본다. */
const workDir = path.join(tmp, 'work');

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
  for (const id of PLUGINS) {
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
/** 거절의 글에 싣는 값. undefined 도 글로 둔다(JSON.stringify 가 undefined 를 돌려준다). */
const short = (v) => (JSON.stringify(v) ?? String(v)).slice(0, 900);
let reqNo = 0;
const rid = () => `check2-${(reqNo += 1)}`;

// ---- 사람 키로 부르는 화면의 API ----
async function human(method, p, payload) {
  const res = await fetch(`${url}${p}`, { method, headers: { authorization: `Bearer ${keys.human}`, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}) });
  return res;
}
/** 결과물 탭의 저장한 파일을 사람이 내려받는 글(GET .../outputs/<id>/file). */
async function downloadOutput(output) {
  const res = await human('GET', `/api/documents/${encodeURIComponent(doc)}/outputs/${encodeURIComponent(output)}/file`);
  assert.equal(res.status, 200, `결과물 ${output} 을 내려받지 못했다(${res.status})`);
  return res.text();
}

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

// ---- 임시 data 폴더의 데이터 파일 ----
const dataFile = (id) => JSON.parse(fs.readFileSync(path.join(dataDir, 'exchange', `${id}.json`), 'utf8'));
/** 나무의 모양: [제목, [아이 모양...]]. */
const treeShape = (nodes) => nodes.map((n) => [n.title, treeShape(n.children ?? [])]);
/** 나무를 위에서 아래로 편 노드. */
const flatTree = (nodes) => nodes.flatMap((n) => [n, ...flatTree(n.children ?? [])]);
/** 계획의 나무에서 들이는 칸만(질문과 결과는 받지 않는다). ids 를 주면 id 를 옮긴 쪽의 id 로 바꾼다. */
const planShape = (nodes, ids) =>
  nodes.map((n) => {
    const { questions: _q, results: _r, children, ...rest } = n;
    return { ...rest, id: ids ? ids[n.id] : n.id, children: planShape(children ?? [], ids) };
  });
/** 계획의 의존. ids 를 주면 양 끝을 옮긴 쪽의 id 로 바꾼다. 차례는 from, to 로 둔다. */
const depsOf = (deps, ids) => deps.map((d) => ({ ...d, from: ids ? ids[d.from] : d.from, to: ids ? ids[d.to] : d.to })).sort((a, b) => `${a.from} ${a.to}`.localeCompare(`${b.from} ${b.to}`));
/** 내보낸 항목의 id 와 parent 를 옮긴 쪽의 id 로 바꾼다(SVG 그림과 애니메이션). */
const mapItems = (items, ids) => items.map((x) => ({ ...x, id: ids[x.id], ...(x.parent ? { parent: ids[x.parent] } : {}) }));
/** 저장한 SVG 의 글에서 설명 줄(<!-- -->)을 빼고 부품 id 를 옮긴 쪽의 id 로 바꾼다(plugin-animation 의 exchange.test.ts 와 같다). */
const mapSvg = (text, ids) =>
  text
    .split('\n')
    .filter((l) => !/^\s*<!--.*-->\s*$/.test(l))
    .join('\n')
    .replace(/id="(pt\d+)"/g, (_, id) => `id="${ids[id] ?? id}"`);
/** dropped 를 [what, count] 로. */
const droppedList = (r) => (r.dropped ?? []).map((d) => [d.what, d.count]);

// ---- 시험 ----
let keys = null;
let ai = null;
let remote = null;
let doc = null;
/** 다음 쓰기 요청의 기준. 모든 쓰기 응답의 revision 으로 고친다. */
let base = null;
const inst = {};
/** 4-4 에서 메모(항목 id)로 만든 둘째 이야기의 장면. 4-5 가 다시 들여 고친다. */
let logScenes = null;

const setup = await step('준비: 임시 코어를 켜고 작업과 화면(계획 둘, 마인드맵, 트리, 이야기 둘, 과정 기록 둘, 코드 보기 둘, SVG 그림, 애니메이션 셋)을 만든다', async () => {
  await startCore();
  keys = JSON.parse(fs.readFileSync(path.join(dataDir, 'keys.json'), 'utf8'));
  ai = await mcp(keys.ai, 'exchange2-check');
  const made = await call(ai, 'local', 'create_document', { title: 'Exchange check 2', plugin: 'aic.plan' });
  assert.equal(made.ok, true, short(made));
  // 사람이 화면의 선택창에서 고른다
  const chosen = await (await human('POST', `/api/starts/${encodeURIComponent(made.start)}/choose`, { title: made.title })).json();
  assert.equal(chosen.ok, true, short(chosen));
  doc = chosen.start.document;
  base = chosen.start.revision;
  inst.plan1 = chosen.start.instance;
  for (const [k, pkg, title] of [
    ['plan2', 'aic.plan', 'Copied plan'],
    ['map', 'aic.mindmap', 'Plan as a map'],
    ['tree', 'aic.tree', 'Research tree'],
    ['story1', 'aic.story', 'Winter story'],
    ['story2', 'aic.story', 'Second story'],
    ['log1', 'aic.process-log', 'Decisions'],
    ['log2', 'aic.process-log', 'Copied decisions'],
    ['code1', 'aic.code-viewer', 'Code'],
    ['code2', 'aic.code-viewer', 'Copied code'],
    ['svg', 'aic.svg', 'Rocket'],
    ['anim1', 'aic.animation', 'Rocket moving'],
    ['anim2', 'aic.animation', 'Bounce'],
    ['anim3', 'aic.animation', 'Bounce copy'],
  ]) {
    const r = await call(ai, 'local', 'add_instance', { document: doc, request_id: rid(), base_revision: base, package: pkg, title });
    assert.equal(r.ok, true, short(r));
    base = r.revision;
    inst[k] = r.instance;
  }
  const loaded = /^Plugins: (.*)$/m.exec(coreLog)?.[1] ?? '';
  const used = loaded.split(', ').filter((p) => new RegExp(`^aic\\.(${PLUGINS.join('|')}) `).test(p));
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
/** 화면을 내보내 데이터 파일의 data 까지 읽는다. */
async function exported(instance, scope, c = ai, who = 'local') {
  const out = await exportData(c, who, { instance, ...(scope ? { scope } : {}) });
  return { out, data: dataFile(out.data).data };
}

// 원본들을 AI 의 조작으로 만든다
const plan = {};
const story = {};
const logs = {};
/** 코드 보기의 글. 줄 끝(CRLF 와 LF), 탭, 줄 끝의 빈칸, 앞뒤의 빈 줄이 그대로 가야 한다. */
const SOURCES = [
  { title: 'users.sql', language: 'sql', source: 'SELECT id,\r\n\tname  \r\nFROM users\r\nWHERE active = 1;\r\n' },
  { title: 'calc.py', source: '\n\ndef total(xs):\n\treturn sum(xs)   \n\n\n' },
  { title: 'notes.txt', language: 'text', source: 'line one\r\nline two\n\t\tmixed endings \r\n   ' },
];
const code = {};
const svgParts = {};
const built =
  setup &&
  (await step('준비: 원본 화면을 apply_operation 으로 만든다(가지 30개 계획, 이야기, 과정 기록, 코드 보기, SVG 샘플, 애니메이션 샘플, 트리)', async () => {
    // 계획: 목표 아래 세 층의 가지 30개(3, 9, 18), 의존 넷, 답한 질문과 답하지 않은 질문, 결과 하나
    const STATUS = ['todo', 'doing', 'done'];
    const steps = [{ op: 'task.add', as: '$g', input: { title: 'Open the reading club', aim: 'Twenty members meet every month', conditions: 'Budget under 500 dollars' } }];
    for (let i = 1; i <= 3; i += 1) {
      steps.push({ op: 'task.add', as: `$a${i}`, input: { parent: '$g', title: `Area ${i}`, aim: `Aim of area ${i}`, ...(i === 1 ? { method: 'Ask the library first, because its rooms are free' } : {}), status: i === 3 ? 'todo' : 'doing' } });
      for (let j = 1; j <= 3; j += 1) {
        steps.push({ op: 'task.add', as: `$a${i}_${j}`, input: { parent: `$a${i}`, title: `Area ${i} step ${j}`, ...(j === 2 ? { aim: `Step ${j} of area ${i} is settled` } : {}), status: STATUS[(i + j) % 2] } });
        for (let k = 1; k <= 2; k += 1) {
          steps.push({ op: 'task.add', as: `$a${i}_${j}_${k}`, input: { parent: `$a${i}_${j}`, title: `Area ${i} step ${j} task ${k}`, ...(k === 1 ? { method: `Method ${i}.${j}.${k}` } : {}), status: STATUS[(i + j + k) % 3] } });
        }
      }
    }
    steps.push({ op: 'dep.add', input: { from: '$a2', to: '$a1', note: 'Area 2 needs the room found in area 1' } });
    steps.push({ op: 'dep.add', input: { from: '$a1_2', to: '$a1_1' } });
    steps.push({ op: 'dep.add', input: { from: '$a3_1_1', to: '$a2_3_2', note: 'Uses the list from area 2' } });
    steps.push({ op: 'dep.add', input: { from: '$a2_1', to: '$a1_3_1' } });
    const p = await apply(steps);
    Object.assign(plan, p.ids);
    const q = await apply([
      { op: 'question.add', as: '$q1', input: { task: plan.$a1, text: 'Where should the club meet?', why: 'The place is the choice of the person', impact: 'The budget and the steps of area 1', options: [{ title: 'Library room', detail: 'Free, 20 seats' }, { title: 'Cafe', detail: 'Costs money' }], recommend: 0 } },
      { op: 'question.add', input: { task: plan.$a2, text: 'Which day of the month suits the members?', why: 'Only the person knows the members' } },
      { op: 'result.add', input: { task: plan.$a1_1, text: 'Called the library; the room is free on Saturdays', check: 'meets' } },
    ]);
    const option = q.created.find((id) => /^o\d+$/.test(id));
    await apply([{ op: 'question.answer', input: { question: q.ids.$q1, choice: option, text: 'The library is fine' } }]);

    // 트리: 3번에서 계획의 가지 아래로 넘긴다
    await switchTo(inst.tree);
    const t = await apply([
      { op: 'node.add', as: '$r', input: { title: 'Research' } },
      { op: 'node.add', as: '$read', input: { parent: '$r', title: 'Read papers' } },
      { op: 'node.add', input: { parent: '$read', title: 'Paper A' } },
      { op: 'node.add', input: { parent: '$read', title: 'Paper B' } },
      { op: 'node.add', as: '$talk', input: { parent: '$r', title: 'Interview users' } },
    ]);
    Object.assign(plan, { treeRead: t.ids.$read, treeTalk: t.ids.$talk });

    // 이야기: 인물과 장소, 사실 둘(하나는 시각이 있다), 묶음 안의 장면 둘과 그 밖의 장면 하나, 표시가 든 글 줄과 본문 문단
    await switchTo(inst.story1);
    const s = await apply([
      { op: 'node.add', as: '$mina', input: { name: 'Mina', kind: 'character' } },
      { op: 'node.add', as: '$village', input: { name: 'Village', kind: 'place' } },
      { op: 'row.add', as: '$f1', input: { list: 'fact', title: 'Mina is twelve', lines: ['In that winter [Mina]($mina) was twelve'], time: { text: '1999년 12월' } } },
      { op: 'row.add', as: '$f2', input: { list: 'fact', lines: ['[Village]($village) is on a hill'] } },
      { op: 'row.add', as: '$s1', input: { list: 'scene', title: 'Snow road', lines: ['[Mina]($mina) walks to [Village]($village)', 'It snows'] } },
      { op: 'row.add', as: '$s2', input: { list: 'scene', title: 'Night', lines: ['[she]($mina) cannot sleep'] } },
      { op: 'row.add', as: '$s3', input: { list: 'scene', title: 'Morning', lines: ['The snow stops'] } },
      { op: 'para.add', as: '$b1', input: { scene: '$s1', text: '[Mina]($mina) stood at the gate of [Village]($village).' } },
      { op: 'para.add', as: '$b2', input: { scene: '$s1', text: 'The wind was cold.' } },
      { op: 'para.add', as: '$b3', input: { scene: '$s2', text: 'The house was quiet.' } },
      { op: 'group.add', as: '$g1', input: { title: 'Part 1', items: ['$s1', '$s2'] } },
    ]);
    Object.assign(story, s.ids);

    // 과정 기록: 메모 셋
    await switchTo(inst.log1);
    const l = await apply([
      { op: 'log.add', as: '$l1', input: { title: 'Store in one SQLite file', decided: 'Work data goes in one SQLite file.', why: 'There is no server to install.' } },
      { op: 'log.add', as: '$l2', input: { title: 'Keep data files a day', decided: 'Data files are removed one day after their last use.', code: 'DATA_MAX_AGE_MS = 24 * 60 * 60 * 1000' } },
      { op: 'log.add', as: '$l3', input: { title: 'Answers stay in their plan', decided: 'Answers are not imported into another plan.', why: "An answer is the person's decision." } },
    ]);
    Object.assign(logs, l.ids);

    // 코드 보기: 조각 셋
    await switchTo(inst.code1);
    const c = await apply(SOURCES.map((x, i) => ({ op: 'snippet.add', as: `$c${i}`, input: x })));
    SOURCES.forEach((_, i) => { code[i] = c.ids[`$c${i}`]; });

    // SVG 그림: 내장 샘플 icon(로켓)
    await switchTo(inst.svg);
    await apply([{ op: 'canvas.start', input: { sample: 'icon', reason: 'To move its parts to the animation' } }]);

    // 애니메이션: 내장 샘플 bounce(키프레임 16개)
    await switchTo(inst.anim2);
    await apply([{ op: 'canvas.start', input: { sample: 'bounce', reason: 'To move its parts with their keyframes' } }]);
    return `계획 가지 ${Object.keys(plan).filter((k) => /^\$a/.test(k)).length}개와 의존 4개, 이야기 줄 5개와 문단 3개, 메모 3개, 조각 ${SOURCES.length}개`;
  }));

if (!built) {
  await finish();
}

// 1 --------------------------------------------------------------------------------------------------------------------------------
await step('1. describe_document 가 여섯 화면의 exports 와 imports 를 선언대로 알리고(svg 는 exports 만), 선언을 뺐다는 알림(dataNotice)이 없다', async () => {
  const d = await call(ai, 'local', 'describe_document', { document: doc });
  const want = {
    'aic.plan': ['tree', ['tree', 'list']],
    'aic.story': ['list', ['list']],
    'aic.process-log': ['list', ['list']],
    'aic.code-viewer': ['list', ['list']],
    'aic.svg': ['list', undefined],
    'aic.animation': ['list', ['list']],
  };
  const seen = [];
  for (const [pkg, [exports, imports]] of Object.entries(want)) {
    const rows = d.instances.filter((i) => i.package === pkg);
    assert.ok(rows.length >= 1, `${pkg} 의 화면이 instances 에 없다`);
    for (const r of rows) assert.deepEqual([r.exports, r.imports], [exports, imports], `${r.id} (${pkg}): ${short(r)}`);
    const guide = d.guides.find((g) => g.package === pkg);
    assert.ok(guide, `${pkg} 의 guides 항목이 없다`);
    assert.equal(guide.dataNotice, undefined, `${pkg}: ${guide.dataNotice}`);
    assert.equal(guide.data?.exports?.shape, exports, `${pkg} 의 guides.data.exports: ${short(guide.data)}`);
    assert.deepEqual(guide.data?.imports?.map((i) => i.shape), imports, `${pkg} 의 guides.data.imports: ${short(guide.data?.imports)}`);
    seen.push(`${pkg} ${exports}/${imports ? imports.join('+') : '없음'}`);
  }
  const notices = d.guides.filter((g) => g.dataNotice).map((g) => g.package);
  assert.deepEqual(notices, [], `dataNotice 가 있는 패키지: ${notices.join(', ')}`);
  return seen.join(', ');
});

// 2 --------------------------------------------------------------------------------------------------------------------------------
await step('2. 계획을 내보내 마인드맵(map title -> title)과 빈 계획(place append)에 들인다. 둘째 계획은 가지, aim, method, status, 의존이 같고, 미리보기의 dropped 에 질문과 결과가 있으며, 다시 들이면 같은 가지를 고친다', async () => {
  const { out, data } = await exported(inst.plan1);
  const nodes = flatTree(data.roots);
  assert.equal(nodes.length, 31, `내보낸 가지 ${nodes.length}`);
  assert.equal(data.deps.length, 4, short(data.deps));
  assert.deepEqual(out.counts.byDepth, [1, 3, 9, 18], short(out.counts));
  const q1 = nodes.find((n) => n.id === plan.$a1).questions;
  assert.deepEqual(q1?.[0]?.answer, { choice: 'Library room', text: 'The library is fine', delegated: false }, short(q1));

  // 마인드맵: 제목만 받는다
  await switchTo(inst.map);
  const mapIns = { map: { title: 'title' }, place: { mode: 'append' } };
  const mpre = await preview(ai, 'local', { data: out.data, instructions: mapIns });
  assert.deepEqual(mpre.received?.fields, ['title'], short(mpre.received));
  assert.deepEqual(mpre.create, { node: 31 }, short(mpre.create));
  const mapDropped = droppedList(mpre).map(([w]) => w);
  for (const w of ['field aim', 'field conditions', 'field method', 'field status', 'field questions', 'field results', 'deps']) assert.ok(mapDropped.includes(w), `마인드맵 미리보기의 dropped 에 ${w} 가 없다: ${short(mpre.dropped)}`);
  await importReal(ai, 'local', { data: out.data, instructions: mapIns, human_words: 'put the plan into the mind map' });
  const mm = (await exported(inst.map)).data;
  assert.deepEqual(treeShape(mm.roots), treeShape(data.roots), '마인드맵의 제목이나 차례가 계획과 다르다');

  // 빈 계획: 목표가 데이터의 뿌리가 된다
  await switchTo(inst.plan2);
  const ins = { place: { mode: 'append' } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(pre.create, { task: 31, dep: 4 }, short(pre.create));
  const dropped = droppedList(pre);
  assert.deepEqual(dropped.filter(([w]) => /questions|results/.test(w)), [['field questions', 2], ['field results', 1]], short(pre.dropped));
  const first = await importReal(ai, 'local', { data: out.data, instructions: ins });
  const copy = (await exported(inst.plan2)).data;
  assert.deepEqual(planShape(copy.roots), planShape(data.roots, first.ids), '둘째 계획의 가지(제목, aim, conditions, method, status, 차례)가 다르다');
  assert.deepEqual(depsOf(copy.deps), depsOf(data.deps, first.ids), '둘째 계획의 의존이 다르다');
  assert.equal(flatTree(copy.roots).some((n) => n.questions || n.results), false, '둘째 계획에 질문이나 결과가 생겼다');

  // 원본을 고치고 다시 들인다
  await switchTo(inst.plan1);
  await apply([
    { op: 'task.update', input: { task: plan.$a2, title: 'Area 2 renamed' } },
    { op: 'task.update', input: { task: plan.$a1_1_1, status: 'done', method: 'Done by phone' } },
  ]);
  const again = await exportData(ai, 'local', { instance: inst.plan1 });
  await switchTo(inst.plan2);
  const pre2 = await preview(ai, 'local', { data: again.data, instructions: ins });
  assert.deepEqual([pre2.create, pre2.change, pre2.remove], [{}, { task: 2 }, {}], short(pre2));
  const second = await importReal(ai, 'local', { data: again.data, instructions: ins });
  assert.deepEqual(second.ids, first.ids, '다시 들인 항목의 record 가 첫 들이기와 다르다');
  const copy2 = (await exported(inst.plan2)).data;
  const flat2 = flatTree(copy2.roots);
  assert.equal(flat2.length, 31, `다시 들인 뒤 가지 ${flat2.length}`);
  assert.equal(flat2.find((n) => n.id === first.ids[plan.$a2])?.title, 'Area 2 renamed');
  assert.deepEqual(flat2.filter((n) => n.id === first.ids[plan.$a1_1_1]).map((n) => [n.status, n.method]), [['done', 'Done by phone']]);
  assert.equal(copy2.deps.length, 4);
  return `마인드맵 노드 31개(받은 칸 title, dropped: ${mapDropped.join(', ')}), 둘째 계획 가지 31개와 의존 4개, 미리보기 dropped: ${dropped.map(([w, c]) => `${w} ${c ?? ''}`.trim()).join(', ')}. 다시 들이면 새 가지 0개, 고친 가지 2개`;
});

// 3 --------------------------------------------------------------------------------------------------------------------------------
await step('3. 트리의 가지(scope records)를 내보내 계획의 가지 아래(place under)에 들인다', async () => {
  const { out } = await exported(inst.tree, { records: [plan.treeRead, plan.treeTalk] });
  assert.deepEqual([out.counts.items, out.counts.roots], [4, 2], short(out.counts));
  await switchTo(inst.plan1);
  const ins = { place: { mode: 'under', at: plan.$a3 } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(pre.create, { task: 4 }, short(pre.create));
  const real = await importReal(ai, 'local', { data: out.data, instructions: ins });
  const after = flatTree((await exported(inst.plan1)).data.roots);
  const a3 = after.find((n) => n.id === plan.$a3);
  assert.deepEqual(treeShape(a3.children.slice(-2)), [['Read papers', [['Paper A', []], ['Paper B', []]]], ['Interview users', []]], short(treeShape(a3.children)));
  assert.deepEqual(a3.children.slice(-2).map((n) => n.status), ['todo', 'todo']);
  return `${plan.$a3} 아래에 가지 4개(Read papers 와 그 아래 둘, Interview users). dropped: ${droppedList(real).map(([w]) => w).join(', ') || '없음'}`;
});

// 4 --------------------------------------------------------------------------------------------------------------------------------
let storyWhole = null;
await step('4-1. 이야기를 내보내면 글 줄과 본문이 보이는 글자로 나오고 id 가 없다. 둘째 이야기에 덧붙이면(place append) 사실과 장면이 같은 글로 생긴다', async () => {
  const { out, data } = await exported(inst.story1);
  storyWhole = out;
  const want = [
    { id: story.$f1, kind: 'fact', title: 'Mina is twelve', time: '1999년 12월', lines: ['In that winter Mina was twelve'] },
    { id: story.$f2, kind: 'fact', lines: ['Village is on a hill'] },
    { id: story.$s1, kind: 'scene', title: 'Snow road', group: 'Part 1', lines: ['Mina walks to Village', 'It snows'], body: ['Mina stood at the gate of Village.', 'The wind was cold.'] },
    { id: story.$s2, kind: 'scene', title: 'Night', group: 'Part 1', lines: ['she cannot sleep'], body: ['The house was quiet.'] },
    { id: story.$s3, kind: 'scene', title: 'Morning', lines: ['The snow stops'], body: [] },
  ];
  assert.deepEqual(data.items, want, short(data.items));
  const texts = data.items.flatMap((x) => [...(x.lines ?? []), ...(x.body ?? [])]);
  assert.equal(texts.filter((t) => /\]\(|\(\$?[a-z]+\d*\)|\b[nsfblg]\d+\b/.test(t)).length, 0, `id 가 남은 글: ${short(texts)}`);
  // 인물과 장소 둘, 표시 일곱(글 줄에 다섯, 본문에 둘)
  assert.deepEqual(out.notIncluded.map((x) => [x.what, x.count]), [['characters and places', 2], ['marks turned into plain text', 7]], short(out.notIncluded));

  await switchTo(inst.story2);
  const ins = { place: { mode: 'append' } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(pre.create, { row: 5, line: 6, para: 3 }, short(pre.create));
  assert.deepEqual(droppedList(pre), [['field time', 1], ['field group', 2]], short(pre.dropped));
  const real = await importReal(ai, 'local', { data: out.data, instructions: ins });
  const copy = (await exported(inst.story2)).data;
  const strip = ({ time: _t, group: _g, ...x }) => x;
  assert.deepEqual(copy.items, data.items.map((x) => ({ ...strip(x), id: real.ids[x.id] })), short(copy.items));
  return `글 ${texts.length}개에 id 가 없다. notIncluded: ${out.notIncluded.map((x) => `${x.what} ${x.count}`).join(', ')}. 둘째 이야기에 줄 5개, 글 줄 6개, 문단 3개(시각과 묶음은 dropped)`;
});

await step('4-2. 같은 이야기(원본)의 장면을 그 이야기의 장면 뒤(place after)에 들이면 그 장면 바로 뒤, 같은 묶음 안에 생긴다', async () => {
  const { out } = await exported(inst.story1, { records: [story.$s3] });
  await switchTo(inst.story1);
  const ins = { place: { mode: 'after', at: story.$s1 } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(pre.create, { row: 1, line: 1 }, short(pre.create));
  const real = await importReal(ai, 'local', { data: out.data, instructions: ins });
  const after = (await exported(inst.story1)).data.items.filter((x) => x.kind === 'scene');
  assert.deepEqual(after.map((x) => [x.id, x.title, x.group ?? '']), [
    [story.$s1, 'Snow road', 'Part 1'],
    [real.ids[story.$s3], 'Morning', 'Part 1'],
    [story.$s2, 'Night', 'Part 1'],
    [story.$s3, 'Morning', ''],
  ], short(after));
  return `"${real.summary}"`;
});

await step('4-3. 문단 id 만 준 범위(scope records)는 그 문단만 내보낸다(글 줄과 다른 문단은 없다)', async () => {
  const { data } = await exported(inst.story1, { records: [story.$b2, story.$b3] });
  assert.deepEqual(data.items, [
    { id: story.$s1, kind: 'scene', title: 'Snow road', group: 'Part 1', body: ['The wind was cold.'] },
    { id: story.$s2, kind: 'scene', title: 'Night', group: 'Part 1', body: ['The house was quiet.'] },
  ], short(data.items));
  return `${story.$b2}, ${story.$b3} 만 담긴 장면 둘`;
});

await step('4-4. 과정 기록의 메모를 이야기에 들인다. 지시서의 map(title -> title, decided -> lines)은 lines 가 글의 목록(texts)이라 data_not_accepted 이고, title 만 넘기면 메모 제목의 장면이 생긴다', async () => {
  const { out, data } = await exported(inst.log1);
  await switchTo(inst.story2);
  const tried = await call(ai, 'local', 'import_data', { document: doc, data: out.data, preview: true, instructions: { map: { title: 'title', decided: 'lines' }, place: { mode: 'append' } } });
  assert.deepEqual([tried.ok, tried.reason], [false, 'data_not_accepted'], short(tried));
  assert.deepEqual([...new Set(tried.details?.problems?.map((p) => p.field))], ['lines'], short(tried.details?.problems));
  const ins = { map: { title: 'title' }, place: { mode: 'append' } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(pre.received?.fields, ['title'], short(pre.received));
  const real = await importReal(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(droppedList(real), [['field decided', 3], ['field why', 2], ['field code', 1]], short(real.dropped));
  const items = (await exported(inst.story2)).data.items;
  const made = items.filter((x) => Object.values(real.ids).includes(x.id));
  assert.deepEqual(made.map((x) => [x.kind, x.title, x.lines, x.body]), data.items.map((x) => ['scene', x.title, [], []]), short(made));
  assert.deepEqual(items.slice(-3).map((x) => x.id), data.items.map((x) => real.ids[x.id]), '메모의 장면이 이야기의 끝에 차례대로 있지 않다');
  logScenes = real.ids;
  return `decided -> lines 의 거절: "${tried.details.problems[0].problem}". title 만: 장면 ${made.length}개가 끝에 생겼다(dropped: ${droppedList(real).map(([w, c]) => `${w} ${c}`).join(', ')})`;
});

await step('4-5. 같은 메모를 map 의 as lines(decided -> { to: lines, as: lines })로 다시 들이면 4-4 의 장면을 고쳐 decided 가 글 줄의 목록으로 들어간다', async () => {
  assert.ok(logScenes, '4-4 에서 메모의 장면을 만들지 못했다');
  const { out, data } = await exported(inst.log1);
  // 4-4 가 둘째 이야기로 옮겼다
  const ins = { map: { title: 'title', decided: { to: 'lines', as: 'lines' } }, place: { mode: 'append' } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(pre.received?.fields, ['title', 'lines'], short(pre.received));
  assert.equal(pre.create?.row, undefined, `다시 들이기인데 새 장면을 만든다: ${short(pre.create)}`);
  const real = await importReal(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(real.ids, logScenes, '4-4 의 장면을 고치지 않고 새로 만들었다');
  const items = (await exported(inst.story2)).data.items;
  const made = data.items.map((x) => items.find((y) => y.id === logScenes[x.id]));
  assert.deepEqual(made.map((x) => [x.kind, x.title, x.lines]), data.items.map((x) => ['scene', x.title, x.decided.split('\n')]), short(made));
  return `미리보기 create ${short(pre.create)}, change ${short(pre.change)}. 장면 ${made.length}개의 lines: ${made.map((x) => x.lines.length).join(', ')}줄`;
});

// 5 --------------------------------------------------------------------------------------------------------------------------------
await step('5-1. 과정 기록을 둘째 과정 기록에 들이면 메모가 같은 칸으로 생기고, 다시 들이면 고친 메모만 고친다', async () => {
  const { out, data } = await exported(inst.log1);
  await switchTo(inst.log2);
  const ins = { place: { mode: 'append' } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(pre.create, { log: 3 }, short(pre.create));
  const first = await importReal(ai, 'local', { data: out.data, instructions: ins });
  const copy = (await exported(inst.log2)).data;
  assert.deepEqual(copy.items, data.items.map((x) => ({ ...x, id: first.ids[x.id] })), short(copy.items));
  await switchTo(inst.log1);
  await apply([{ op: 'log.update', input: { log: logs.$l2, decided: 'Data files are removed one day after their last use, or when the core restarts.' } }]);
  const again = await exportData(ai, 'local', { instance: inst.log1 });
  await switchTo(inst.log2);
  const pre2 = await preview(ai, 'local', { data: again.data, instructions: ins });
  assert.deepEqual([pre2.create, pre2.change], [{}, { log: 1 }], short(pre2));
  const second = await importReal(ai, 'local', { data: again.data, instructions: ins });
  assert.deepEqual(second.ids, first.ids);
  const copy2 = (await exported(inst.log2)).data;
  assert.equal(copy2.items.length, 3);
  assert.equal(copy2.items.find((x) => x.id === first.ids[logs.$l2]).decided, 'Data files are removed one day after their last use, or when the core restarts.');
  return `메모 3개, 다시 들이면 새 메모 0개와 고친 메모 1개: "${second.summary}"`;
});

await step('5-2. 코드 보기를 둘째 코드 보기에 들이면 글이 바이트 그대로(CRLF, 탭, 줄 끝 빈칸, 앞뒤 빈 줄) 가고, 다시 들이면 고친 조각만 고친다', async () => {
  const { out, data } = await exported(inst.code1);
  const same = (a, b) => Buffer.from(a, 'utf8').equals(Buffer.from(b, 'utf8'));
  data.items.forEach((x, i) => assert.ok(same(x.source, SOURCES[i].source), `원본 ${x.id} 의 글이 보낸 글과 다르다: ${JSON.stringify(x.source)}`));
  await switchTo(inst.code2);
  const ins = { place: { mode: 'append' } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(pre.create, { snippet: 3 }, short(pre.create));
  const first = await importReal(ai, 'local', { data: out.data, instructions: ins });
  const copy = (await exported(inst.code2)).data;
  assert.deepEqual(copy.items.map((x) => [x.title, x.language]), data.items.map((x) => [x.title, x.language]));
  copy.items.forEach((x, i) => assert.ok(same(x.source, SOURCES[i].source), `${x.id} 의 글이 바이트 그대로가 아니다: ${JSON.stringify(x.source)}`));
  await switchTo(inst.code1);
  await apply([{ op: 'snippet.update', input: { snippet: code[1], source: `${SOURCES[1].source}# end\r\n` } }]);
  const again = await exportData(ai, 'local', { instance: inst.code1 });
  await switchTo(inst.code2);
  const pre2 = await preview(ai, 'local', { data: again.data, instructions: ins });
  assert.deepEqual([pre2.create, pre2.change], [{}, { snippet: 1 }], short(pre2));
  const second = await importReal(ai, 'local', { data: again.data, instructions: ins });
  assert.deepEqual(second.ids, first.ids);
  const copy2 = (await exported(inst.code2)).data;
  assert.equal(copy2.items.length, 3);
  assert.ok(same(copy2.items[1].source, `${SOURCES[1].source}# end\r\n`), JSON.stringify(copy2.items[1].source));
  const crlf = SOURCES.reduce((n, x) => n + (x.source.match(/\r\n/g) ?? []).length, 0);
  return `조각 3개(언어 ${copy.items.map((x) => x.language).join(', ')}), CRLF ${crlf}개와 탭, 빈칸이 그대로. 다시 들이면 고친 조각 1개`;
});

// 6 --------------------------------------------------------------------------------------------------------------------------------
let animIds = {};
await step('6-1. SVG 그림(샘플 icon)을 통째로 빈 애니메이션에 들이면 부품과 값이 같고, 둘을 SVG 로 저장한 글이 부품 id 말고는 같다', async () => {
  const { out, data } = await exported(inst.svg);
  assert.equal(out.counts.items, 13, short(out.counts));
  for (const x of data.items) svgParts[x.id] = x;
  await switchTo(inst.anim1);
  const ins = { place: { mode: 'append' } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  assert.deepEqual(pre.create.part, 13, short(pre.create));
  const real = await importReal(ai, 'local', { data: out.data, instructions: ins });
  animIds = real.ids;
  const anim = (await exported(inst.anim1)).data;
  assert.deepEqual(anim.items.map(({ keys: _k, ...x }) => x), mapItems(data.items, animIds), '애니메이션 부품의 칸과 값이 SVG 그림과 다르다');
  assert.equal(anim.items.every((x) => JSON.stringify(x.keys) === '{}'), true, '키프레임이 생겼다');
  assert.deepEqual([anim.canvas.width, anim.canvas.height], [data.canvas.width, data.canvas.height]);
  // 두 화면을 SVG 로 저장하고(save_output) 사람이 결과물 탭에서 내려받은 글을 견준다
  const svgSaved = await call(ai, 'local', 'save_output', { document: doc, instance: inst.svg, format: 'svg' });
  assert.match(String(svgSaved.output), /^out\d+$/, short(svgSaved));
  const animSaved = await call(ai, 'local', 'save_output', { document: doc, instance: inst.anim1, format: 'svg', view: { time: 0 } });
  assert.match(String(animSaved.output), /^out\d+$/, short(animSaved));
  const svgText = await downloadOutput(svgSaved.output);
  const animText = await downloadOutput(animSaved.output);
  assert.equal(animText, mapSvg(svgText, animIds), 'SVG 그림과 애니메이션 0초의 SVG 가 부품 id 말고도 다르다');
  return `부품 13개(묶음 ${data.items.filter((x) => x.kind === 'group').length}개)의 칸과 값이 같고, 저장한 SVG ${svgSaved.output}(${svgText.length}자)와 ${animSaved.output} 이 부품 id 말고는 같다`;
});

await step('6-2. SVG 그림에서 고른 묶음(scope records)을 같은 애니메이션의 묶음 안(place group)에 들인다. 새 묶음은 그 안에 생기고, 앞서 들인 묶음은 늘지 않고 제자리에서 고친다', async () => {
  const groups = Object.values(svgParts).filter((x) => x.kind === 'group');
  assert.ok(groups.length >= 2, `샘플의 묶음이 ${groups.length}개다`);
  const target = animIds[groups[0].id];
  // SVG 그림에 새 묶음을 그린다
  await switchTo(inst.svg);
  const made = await apply([
    { op: 'part.add', as: '$p1', input: { shape: 'rect', x: 4, y: 4, w: 8, h: 8, fill: '#ff0000', name: 'badge back' } },
    { op: 'part.add', as: '$p2', input: { shape: 'circle', cx: 8, cy: 8, r: 2, fill: '#ffffff', name: 'badge dot' } },
    { op: 'part.group', as: '$badge', input: { parts: ['$p1', '$p2'], name: 'badge' } },
  ]);
  const badge = made.ids.$badge;
  const fresh = await exportData(ai, 'local', { instance: inst.svg, scope: { records: [badge] } });
  assert.equal(fresh.counts.items, 3, short(fresh.counts));
  await switchTo(inst.anim1);
  const ins = { place: { mode: 'group', at: target } };
  const pre = await preview(ai, 'local', { data: fresh.data, instructions: ins });
  assert.deepEqual(pre.create, { part: 3 }, short(pre.create));
  const real = await importReal(ai, 'local', { data: fresh.data, instructions: ins });
  const anim = (await exported(inst.anim1)).data.items;
  const byId = Object.fromEntries(anim.map((x) => [x.id, x]));
  assert.equal(byId[real.ids[badge]]?.parent, target, `새 묶음의 parent: ${short(byId[real.ids[badge]])}`);
  assert.deepEqual([made.ids.$p1, made.ids.$p2].map((p) => byId[real.ids[p]]?.parent), [real.ids[badge], real.ids[badge]]);
  // 앞서 들인 묶음을 다른 묶음 안으로 다시 들이면 새 부품이 없다(같은 원본 화면에서 앞서 들인 것은 제자리에서 고친다)
  const old = await exportData(ai, 'local', { instance: inst.svg, scope: { records: [groups[1].id] } });
  const pre2 = await preview(ai, 'local', { data: old.data, instructions: ins });
  assert.deepEqual(pre2.create, {}, short(pre2));
  return `새 묶음 ${real.ids[badge]} 과 부품 둘이 ${target} 안에 생겼다. 앞서 들인 묶음 ${groups[1].id}(${old.counts.items}개)를 다시 들이는 미리보기: create {}, change ${short(pre2.change)}, "${pre2.summary}"`;
});

// 7 --------------------------------------------------------------------------------------------------------------------------------
await step('7. 키프레임이 있는 애니메이션(샘플 bounce)을 빈 애니메이션에 들이면 부품과 키프레임이 같다', async () => {
  const { out, data } = await exported(inst.anim2);
  const keyCount = (items) => items.reduce((n, x) => n + Object.values(x.keys ?? {}).reduce((m, list) => m + list.length, 0), 0);
  assert.equal(keyCount(data.items), 16, short(data.items.map((x) => x.keys)));
  await switchTo(inst.anim3);
  const ins = { place: { mode: 'append' } };
  const pre = await preview(ai, 'local', { data: out.data, instructions: ins });
  const real = await importReal(ai, 'local', { data: out.data, instructions: ins });
  const copy = (await exported(inst.anim3)).data;
  assert.deepEqual(copy.items, mapItems(data.items, real.ids), '부품이나 키프레임이 다르다');
  assert.deepEqual(copy.canvas, data.canvas, short(copy.canvas));
  return `부품 ${data.items.length}개, 키프레임 ${keyCount(copy.items)}개, canvas ${short(copy.canvas)}. 미리보기 create ${short(pre.create)}, notIncluded: ${out.notIncluded.map((x) => `${x.what} ${x.count}`).join(', ') || '없음'}`;
});

// 8 --------------------------------------------------------------------------------------------------------------------------------
await step('8. 규정에 맞지 않는 들이기는 data_not_accepted 로 거절되고 map 을 고치면 된다(코드 조각을 과정 기록으로: decided 가 없다. 메모를 계획으로: status 가 todo, doing, done 밖이다)', async () => {
  // 코드 조각에는 과정 기록이 꼭 받는 decided 가 없다
  const snippets = await exportData(ai, 'local', { instance: inst.code1 });
  await switchTo(inst.log2);
  const ins = { place: { mode: 'append' } };
  const bad = await call(ai, 'local', 'import_data', { document: doc, data: snippets.data, instructions: ins, preview: true });
  assert.deepEqual([bad.ok, bad.reason], [false, 'data_not_accepted'], short(bad));
  assert.deepEqual([...new Set(bad.details?.problems?.map((p) => `${p.field}: ${p.problem}`))], ['decided: required but missing'], short(bad.details?.problems));
  const revs = revisionCount();
  const badReal = await call(ai, 'local', 'import_data', { document: doc, data: snippets.data, instructions: ins, request_id: rid(), base_revision: base });
  assert.deepEqual([badReal.ok, badReal.reason], [false, 'data_not_accepted'], short(badReal));
  assert.equal(revisionCount(), revs, '거절된 들이기가 revision 을 남겼다');
  const fixed = { ...ins, map: { source: 'decided' } };
  const ok1 = await importReal(ai, 'local', { data: snippets.data, instructions: fixed });
  assert.deepEqual(droppedList(ok1), [['field language', 3]], short(ok1.dropped));
  const memo = (await exported(inst.log2)).data.items.find((x) => x.id === ok1.ids[code[0]]);
  assert.equal(memo?.title, 'users.sql', short(memo));

  // 메모의 decided 를 계획의 status 로 넘기면 정해진 값이 아니다. values 와 else 로 고친다
  const notes = await exportData(ai, 'local', { instance: inst.log1 });
  await switchTo(inst.plan2);
  const asStatus = { map: { decided: 'status' }, drop: ['why', 'code'], place: { mode: 'append' } };
  const bad2 = await call(ai, 'local', 'import_data', { document: doc, data: notes.data, instructions: asStatus, preview: true });
  assert.deepEqual([bad2.ok, bad2.reason], [false, 'data_not_accepted'], short(bad2));
  assert.equal(bad2.details?.count, 3, short(bad2.details));
  assert.ok(bad2.details.problems.every((p) => p.field === 'status' && /not one of the allowed values/.test(p.problem)), short(bad2.details.problems));
  const withValues = { ...asStatus, map: { decided: { to: 'status', values: { 'Work data goes in one SQLite file.': 'done' }, else: 'todo' } } };
  const ok2 = await importReal(ai, 'local', { data: notes.data, instructions: withValues });
  const branches = flatTree((await exported(inst.plan2)).data.roots).filter((n) => Object.values(ok2.ids).includes(n.id));
  assert.deepEqual(branches.map((n) => [n.title, n.status]), [['Store in one SQLite file', 'done'], ['Keep data files a day', 'todo'], ['Answers stay in their plan', 'todo']], short(branches));
  return `처음: "${bad.summary.slice(0, 140)}..." map { source: decided } 뒤 메모 3개. 둘째: "${bad2.summary.slice(0, 140)}..." values 와 else 뒤 가지 3개(done, todo, todo)`;
});

// 9 --------------------------------------------------------------------------------------------------------------------------------
await step('9. 둘째 묶음의 미리보기(코드 조각 목록을 계획으로)는 아무것도 쓰지 않고, 실제 들이기는 revision 하나이며 restore 로 되돌아온다', async () => {
  const snippets = await exportData(ai, 'local', { instance: inst.code1 });
  // 옮기기의 revision 으로 restore 한다(exchange.check.mjs 6번과 같다)
  await switchTo(inst.plan1);
  const revBefore = base;
  const others = {};
  for (const k of ['plan2', 'map', 'story1', 'story2', 'log2', 'code2', 'anim1', 'anim3']) others[k] = await body(ai, 'local', inst[k]);
  const before = await body(ai, 'local', inst.plan1);
  const baseBefore = (await call(ai, 'local', 'read_concept', { document: doc, instance: inst.plan1, form: 'json' })).base;
  const countsBefore = dbCounts();
  const exchangeBefore = fs.readdirSync(path.join(dataDir, 'exchange')).sort();
  const ins = { place: { mode: 'append' } };
  const pre = await preview(ai, 'local', { data: snippets.data, instructions: ins });
  assert.deepEqual(pre.create, { task: 3 }, short(pre.create));
  assert.deepEqual(dbCounts(), countsBefore, '미리보기가 DB 의 줄 수를 바꾸었다');
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'exchange')).sort(), exchangeBefore, '미리보기가 데이터 폴더의 파일을 바꾸었다');
  assert.equal((await call(ai, 'local', 'read_concept', { document: doc, instance: inst.plan1, form: 'json' })).base, baseBefore, '미리보기가 마지막 revision 을 바꾸었다');
  assert.deepEqual(await body(ai, 'local', inst.plan1), before, '미리보기가 계획을 바꾸었다');

  const countBefore = revisionCount();
  const real = await importReal(ai, 'local', { data: snippets.data, instructions: ins });
  assert.equal(revisionCount(), countBefore + 1, `revision 이 ${revisionCount() - countBefore}개 늘었다`);
  const history = await call(ai, 'local', 'read_history', { document: doc, at: real.revision });
  assert.match(JSON.stringify(history), /importData/, `read_history 의 원인에 importData 가 없다: ${short(history)}`);
  const mid = flatTree((await exported(inst.plan1)).data.roots);
  assert.deepEqual(Object.values(real.ids).map((id) => mid.find((n) => n.id === id)?.title), SOURCES.map((x) => x.title));
  const restored = await call(ai, 'local', 'restore', { document: doc, request_id: rid(), base_revision: base, to_revision: revBefore, done: true });
  assert.equal(restored.ok, true, short(restored));
  base = restored.revision;
  assert.deepEqual(await body(ai, 'local', inst.plan1), before, 'restore 뒤의 계획이 들이기 앞과 다르다');
  for (const k of Object.keys(others)) assert.deepEqual(await body(ai, 'local', inst[k]), others[k], `restore 가 다른 화면 ${inst[k]} 을 바꾸었다`);
  return `미리보기 뒤 마지막 revision ${baseBefore}, 표 ${Object.keys(countsBefore).length}개의 줄 수가 그대로. 들이기 ${real.revision} 하나로 가지 3개가 늘고, ${revBefore} 로 restore 한 ${restored.revision} 에서 계획이 들이기 앞과 같고 다른 화면 ${Object.keys(others).length}개는 그대로다`;
});

// 10 -------------------------------------------------------------------------------------------------------------------------------
// 원격 참여자가 고른 장면과 그 데이터. 10-2 가 10-1 의 데이터를 다시 쓴다
let remoteId = null;
let remoteOut = null;
const remoteIns = { place: { mode: 'append' } };
/** 원격 참여자가 내보낸 계획의 목표 아래 마지막 가지 셋이 고른 장면이고 ids 의 record 인지. */
async function remoteScenesInPlan(ids) {
  const scenes = [story.$s1, story.$s2, story.$s3];
  const titles = { [story.$s1]: 'Snow road', [story.$s2]: 'Night', [story.$s3]: 'Morning' };
  const goal = (await exported(inst.plan1, undefined, remote, 'remote')).data.roots[0];
  assert.deepEqual(goal.children.slice(-3).map((n) => [n.id, n.title]), scenes.map((s) => [ids[s], titles[s]]), short(goal.children.map((n) => [n.id, n.title])));
}

await step('10-1. 원격 참여자의 키로 이야기의 장면을 내보내고, 계획에 미리보기를 한 뒤 들인다(지시서의 차례)', async () => {
  const made = await (await human('POST', '/api/participants', { kind: 'ai', name: 'Remote helper' })).json();
  assert.equal(made.ok, true, `참여자를 만들지 못했다: ${made.error ?? made.summary ?? ''}`);
  remoteId = made.participant?.id ?? '?';
  // 원격 참여자는 작업마다 켠 뒤에 들어온다(cursor.md 13절 10번). 이 컴퓨터의 사람이 작업 위의 [참여자] 에서 켜는 것과 같다
  const allowed = await (await human('POST', `/api/documents/${encodeURIComponent(doc)}/participants`, { participant: made.participant.id, allowed: true })).json();
  assert.equal(allowed.ok, true, `작업에 켜지 못했다: ${allowed.error ?? allowed.summary ?? ''}`);
  remote = await mcp(made.key, 'exchange2-remote');
  // 이 컴퓨터의 AI 가 대상 화면으로 옮기고 커서를 돌려준다. 9번의 restore(done)로 이미 계획을 편집하고 커서가 비었으면 옮기지 않는다
  // (이미 편집하는 화면으로 옮기면 propose_switch 가 "Already editing" 으로 거절한다)
  const now = await call(ai, 'local', 'describe_document', { document: doc });
  if (now.editing?.id !== inst.plan1) await switchTo(inst.plan1, true);
  const cursor = (await call(ai, 'local', 'describe_document', { document: doc })).cursor;
  assert.equal(cursor?.holder, null, `원격 참여자가 들이기 전에 커서가 비어 있지 않다: ${short(cursor)}`);
  const described = await call(remote, 'remote', 'describe_document', { document: doc });
  assert.equal(described.work_folder, undefined, '원격 참여자의 describe_document 에 작업 폴더가 있다');
  remoteOut = await exportData(remote, 'remote', { instance: inst.story1, scope: { records: [story.$s1, story.$s2, story.$s3] } });
  assert.equal(remoteOut.counts.items, 3, short(remoteOut.counts));
  const pre = await call(remote, 'remote', 'import_data', { document: doc, instance: inst.plan1, data: remoteOut.data, instructions: remoteIns, preview: true });
  if (pre.ok !== true) {
    // 거절의 까닭을 함께 싣는다: 그때 원격 참여자가 읽는 계획(read_concept)과, 아직 합쳐지지 않은 다른 참여자의 변경 수
    const seen = await call(remote, 'remote', 'read_concept', { document: doc, instance: inst.plan1, form: 'json' });
    throw new Error(
      `원격 참여자의 미리보기가 거절되었다: ${short(pre)} // 그때 원격 참여자의 read_concept: 가지 ${seen.body?.tasks?.length ?? '?'}개, othersPending ${seen.othersPending?.length ?? '?'}개. 내보내기(${remoteOut.data})는 note "${remoteOut.note ?? ''}"`,
    );
  }
  assert.deepEqual(pre.create, { task: 3 }, short(pre.create));
  const real = await importReal(remote, 'remote', { data: remoteOut.data, instructions: remoteIns, done: true });
  await remoteScenesInPlan(real.ids);
  return `원격 AI(${remoteId})가 장면 3개를 내보내고 미리보고 계획 목표 아래에 들였다(${real.revision}). dropped: ${droppedList(real).map(([w, c]) => `${w} ${c}`).join(', ')}`;
});

await step('10-2. 같은 원격 참여자가 실제로 들이면(쓰기 요청이라 코어가 먼저 다른 참여자의 변경을 합친다) 계획의 목표 아래에 장면 3개가 있고, 그 뒤의 미리보기는 새 가지가 없다고 알린다', async () => {
  assert.ok(remote && remoteOut, '10-1 에서 원격 참여자나 그 내보내기를 만들지 못했다');
  // 10-1 이 들였으면 이것은 다시 들이기라 앞서 들인 가지를 그대로 둔다
  const real = await importReal(remote, 'remote', { data: remoteOut.data, instructions: remoteIns, done: true });
  await remoteScenesInPlan(real.ids);
  const pre = await preview(remote, 'remote', { instance: inst.plan1, data: remoteOut.data, instructions: remoteIns });
  assert.deepEqual([pre.create, pre.change], [{}, {}], short(pre));
  return `원격 AI(${remoteId})의 들이기 ${real.revision}: "${real.summary}". 그 뒤의 미리보기: "${pre.summary}"`;
});

// 11 -------------------------------------------------------------------------------------------------------------------------------
/** AI 가 AIC 밖에서 얻은 결과(CI 실행 기록)를 쓴 데이터의 칸과 들이는 지시. notes 는 줄마다 글 줄이 된다. */
const CI_FIELDS = { title: 'CI run', notes: 'What the run printed, one line per check' };
const ciIns = { map: { notes: { to: 'lines', as: 'lines' } }, place: { mode: 'append' } };
/** 11-1 의 들이기 응답과 11-2 의 작업 파일 id. */
let ciFirst = null;
let ciFile = null;
/** 둘째 이야기에서 항목 id 의 장면을 [제목, 글 줄]로. */
async function ciScenes(ids, keys) {
  const items = (await exported(inst.story2)).data.items;
  return keys.map((k) => {
    const x = items.find((y) => y.id === ids[k]);
    return x ? [x.title, x.lines] : null;
  });
}
/** 임시 코어의 SQLite 에서 그 revision 의 원인(cause). */
const causeOf = (revision) => withDb((d) => JSON.parse(d.prepare('SELECT cause FROM revisions WHERE document = ? AND id = ?').get(doc, revision).cause));

await step('11-1. AI 가 AIC 밖에서 얻은 결과를 data_json 으로 둘째 이야기에 들인다. 응답에 데이터 id 와 설명이 있고, 실제 들이기는 미리보기와 같은 데이터 id 이며, 원인에는 written text 만 남는다', async () => {
  await switchTo(inst.story2);
  const data = {
    shape: 'list',
    fields: CI_FIELDS,
    items: [
      { id: 'run-101', title: 'CI run 101', notes: 'lint passed\ntests passed' },
      { id: 'run-102', title: 'CI run 102', notes: 'lint passed\r\ntests failed: 2\r\n' },
    ],
  };
  const pre = await preview(ai, 'local', { data_json: data, instructions: ciIns });
  assert.match(String(pre.data), /^data-\d+$/, short(pre));
  assert.deepEqual([pre.description?.shape, pre.description?.counts], ['list', { items: 2 }], short(pre.description));
  assert.deepEqual([pre.create?.row, pre.received?.fields], [2, ['title', 'lines']], short(pre));
  const stored = dataFile(pre.data);
  assert.deepEqual([stored.meta.written, stored.meta.instance, stored.meta.plugin], [{ written: 'text' }, null, null], short(stored.meta));
  const real = await importReal(ai, 'local', { data_json: data, instructions: ciIns });
  assert.equal(real.data, pre.data, '미리보기 뒤에 같은 데이터를 주었는데 데이터 id 가 다르다');
  assert.deepEqual(await ciScenes(real.ids, ['run-101', 'run-102']), [['CI run 101', ['lint passed', 'tests passed']], ['CI run 102', ['lint passed', 'tests failed: 2']]]);
  const cause = causeOf(real.revision).importData;
  assert.deepEqual([cause.data, cause.from, cause.ids], [pre.data, { written: 'text' }, real.ids], short(cause));
  ciFirst = real;
  return `${real.data}: "${real.summary}", 장면 ${Object.keys(real.ids).length}개`;
});

await step('11-2. 작업 폴더를 정하고 둘째 이야기의 화면 폴더에 JSON 파일을 써서 add_file 과 data_file 로 들인다. 같은 항목 id 는 11-1 의 장면을 고치고, 원인에는 파일 id 만 남는다', async () => {
  assert.ok(ciFirst, '11-1 에서 들이지 못했다');
  const set = await call(ai, 'local', 'set_work_folder', { document: doc, path: workDir });
  assert.equal(set.ok, true, short(set));
  const described = await call(ai, 'local', 'describe_document', { document: doc });
  const folder = described.instances.find((i) => i.id === inst.story2)?.screen_folder;
  assert.ok(folder?.full_path, `둘째 이야기의 screen_folder 가 없다: ${short(folder)}`);
  fs.mkdirSync(folder.full_path, { recursive: true });
  const file = path.join(folder.full_path, 'ci-runs.json');
  const items = [
    { id: 'run-102', title: 'CI run 102 (rerun)', notes: 'lint passed\ntests passed' },
    { id: 'run-103', title: 'CI run 103', notes: 'lint passed' },
  ];
  fs.writeFileSync(file, JSON.stringify({ shape: 'list', fields: CI_FIELDS, items }, null, 2));
  const added = await call(ai, 'local', 'add_file', { document: doc, path: file });
  assert.equal(added.ok, true, short(added));
  ciFile = added.file.id;
  const pre = await preview(ai, 'local', { data_file: ciFile, instructions: ciIns });
  assert.equal(pre.create?.row, 1, `새 장면은 run-103 하나다: ${short(pre.create)}`);
  const real = await importReal(ai, 'local', { data_file: ciFile, instructions: ciIns });
  assert.equal(real.data, pre.data);
  assert.equal(real.ids['run-102'], ciFirst.ids['run-102'], '같은 항목 id 인데 새 장면을 만들었다');
  assert.notEqual(real.ids['run-103'], undefined);
  assert.deepEqual(await ciScenes({ ...ciFirst.ids, ...real.ids }, ['run-101', 'run-102', 'run-103']), [
    ['CI run 101', ['lint passed', 'tests passed']],
    ['CI run 102 (rerun)', ['lint passed', 'tests passed']],
    ['CI run 103', ['lint passed']],
  ]);
  assert.deepEqual(causeOf(real.revision).importData.from, { written: 'file', file: ciFile });
  assert.deepEqual(dataFile(real.data).meta.written, { written: 'file', file: ciFile });
  return `${ciFile}(${added.file.location}) 에서 ${real.data}: "${real.summary}"`;
});

await step('11-3. 원격 참여자도 작업 파일 id 로 미리보기를 하고(경로를 주고받지 않는다), 1MB 를 넘는 data_json 은 data_json_too_large 로 작업 파일을 쓰라고 알린다. 틀린 데이터는 data_invalid 다', async () => {
  assert.ok(remote && ciFile, '10-1 의 원격 참여자나 11-2 의 작업 파일이 없다');
  const pre = await call(remote, 'remote', 'import_data', { document: doc, instance: inst.story2, data_file: ciFile, instructions: ciIns, preview: true });
  assert.equal(pre.ok, true, short(pre));
  assert.deepEqual([pre.create?.row, pre.description?.counts], [undefined, { items: 2 }], short(pre));
  const big = await call(remote, 'remote', 'import_data', { document: doc, instance: inst.story2, data_json: JSON.stringify({ shape: 'list', fields: CI_FIELDS, items: [{ id: 'huge', title: 'x'.repeat(1024 * 1024) }] }), preview: true });
  assert.deepEqual([big.ok, big.error, big.reason], [false, 'RESOURCE_LIMIT', 'data_json_too_large'], short(big));
  const twice = await call(remote, 'remote', 'import_data', { document: doc, instance: inst.story2, data_json: { shape: 'list', fields: CI_FIELDS, items: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] }, preview: true });
  assert.deepEqual([twice.ok, twice.reason], [false, 'data_invalid'], short(twice));
  return `원격 미리보기 "${pre.summary}". 한도: "${big.summary.slice(0, 120)}…". 틀린 데이터: "${twice.summary.slice(0, 120)}…"`;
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
