// 옮기기 한 번이 저장소에 문장을 몇 번 보내는지 잰다. 데이터 폴더의 SQLite 사본에서만 돈다(원래 파일은 읽기만 한다).
// 원격 DB(PostgreSQL)는 문장마다 왕복하므로, 문장 수가 요청의 시간을 정한다(032 2.2절). PostgreSQL 에서는 여기에 시작 묶음 1번과 COMMIT 1번이 더 든다.
//   node --import tsx scripts/measure-switch.mjs <aic.sqlite 사본> <작업 id> [--detail]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { AI_ID, Engine, Generations, HUMAN_ID, openStorage, PluginRunner, Reads, Switches } from '../packages/core/src/index.ts';

const [file, documentId] = process.argv.slice(2);
const detail = process.argv.includes('--detail');
if (!file || !documentId) throw new Error('쓰는 법: measure-switch.mjs <aic.sqlite 사본> <작업 id> [--detail]');
if (/[\\/]data[\\/]aic\.sqlite$/.test(path.resolve(file)) && !/scratch|tmp|temp/i.test(path.resolve(file))) throw new Error('데이터 폴더의 원래 파일이 아니라 사본을 준다');

const statement = Object.getPrototypeOf(new Database(':memory:').prepare('SELECT 1'));
let log = null;
for (const m of ['get', 'all', 'run']) {
  const original = statement[m];
  statement[m] = function (...a) {
    if (!log) return original.apply(this, a);
    const t = performance.now();
    const out = original.apply(this, a);
    log.push({ sql: this.source.replace(/\s+/g, ' ').slice(0, 110), ms: performance.now() - t, write: m === 'run' });
    return out;
  };
}
const rows = [];
async function measure(name, job) {
  log = [];
  const t = performance.now();
  let out;
  try {
    out = await job();
  } finally {
    var taken = log;
    log = null;
  }
  const ms = performance.now() - t;
  const tx = taken.filter((s) => /^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/i.test(s.sql)).length;
  const n = taken.length - tx;
  rows.push({ 요청: name, 문장: n, 쓰기: taken.filter((s) => s.write && !/^(BEGIN|COMMIT)/i.test(s.sql)).length, 'SQLite ms': Math.round(ms) });
  if (detail) {
    console.log(`\n== ${name}: ${n}문장`);
    for (const s of taken) console.log(`  ${s.ms.toFixed(1).padStart(6)}ms ${s.sql}`);
  }
  return out;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runner = await PluginRunner.create();
const plugins = ['plugin-story', 'plugin-plan', 'plugin-tree', 'plugin-mindmap', 'plugin-svg', 'plugin-png', 'plugin-animation', 'plugin-process-log', 'plugin-sfx', 'plugin-code-viewer', 'plugin-flowchart', 'plugin-html-design', 'plugin-html-slides', 'plugin-video', 'plugin-table'].flatMap((d) => {
  try {
    return [runner.load(path.join(root, 'packages', d))];
  } catch {
    return [];
  }
});
const storage = await openStorage(`sqlite:${path.resolve(file)}`);
const engine = new Engine(storage, runner, new Map(plugins.map((p) => [p.manifest.id, p])));
const reads = new Reads(engine);
const gens = new Generations(engine, reads);
const sw = new Switches(engine);
const ai = { documentId, participant: AI_ID, tool: { name: 'measure' } };
const human = { documentId, participant: HUMAN_ID, tool: { name: 'host' } };
const latest = () => storage.transaction(documentId, async (t) => await t.latestRevision());
const must = (r) => {
  if (!r.ok) throw new Error(JSON.stringify(r).slice(0, 600));
  return r;
};

// 캐시를 채운다(코어가 켜져 있던 상태와 같게)
await reads.readConcept(human, null, null, { forScreen: true });
await reads.readMemos(human, null);
const inst = await reads.readInstances(human);
const editing = inst.editing.id;
const other = inst.instances.find((i) => i.active && i.id !== editing && i.kind === 'concept');
if (!other) throw new Error('옮길 다른 인스턴스가 없다');

let seq = Date.now();
const id = () => `measure-${(seq += 1)}`;
async function round(label, to) {
  const base = await latest();
  const p = must(await measure(`${label} 사람의 옮기기(/switch)`, async () => sw.propose(human, { requestId: id(), base, to })));
  if (!p.switched) throw new Error(`옮겨지지 않았다: ${p.summary}`);
  await measure(`${label} 옮긴 뒤 /instances`, () => reads.readInstances(human));
  await measure(`${label} 옮긴 뒤 /screen`, () => reads.screenOf(human, null));
  await measure(`${label} 옮긴 뒤 /concept`, () => reads.readConcept(human, null, null, { forScreen: true }));
  await measure(`${label} 옮긴 뒤 /memos`, () => reads.readMemos(human, null));
}
await round('1.', other.id);
await round('2.', editing);
// AI 가 제안하고 사람이 동의하는 옮기기(바뀌지 않은 흐름)
{
  const p = must(await measure('3. AI 의 propose_switch', async () => sw.propose(ai, { requestId: id(), base: await latest(), to: other.id })));
  const s = must(await measure('3. 사람의 동의(/switch agree)', async () => sw.act(human, { requestId: id(), base: await latest(), proposal: p.proposal.id, action: 'agree' })));
  if (!s.switched) throw new Error(`옮겨지지 않았다: ${s.summary}`);
}
console.table(rows);

// 끝에서 끝까지: 같은 프로세스에 코어 서버를 켜고(빈 포트) 사람은 호스트 API 로, AI 는 MCP 로 부른다. --rtt <ms> 를 주면 문장마다, 저장 작업의
// 시작과 끝마다, 작업 밖의 읽기(키 확인 같은 것)마다 그만큼 기다려 원격 DB 의 왕복을 흉내 낸다.
const rttAt = process.argv.indexOf('--rtt');
const rtt = rttAt > 0 ? Number(process.argv[rttAt + 1]) : 0;
const sleep = () => (rtt > 0 ? new Promise((r) => setTimeout(r, rtt)) : Promise.resolve());
let trips = 0;
if (rttAt > 0) {
  const { SqlDocTx } = await import('../packages/core/src/store/sql.ts');
  for (const m of ['get', 'all', 'run']) {
    const original = SqlDocTx.prototype[m];
    SqlDocTx.prototype[m] = async function (...a) {
      trips += 1;
      await sleep();
      return original.apply(this, a);
    };
  }
  const tx = storage.transaction.bind(storage);
  storage.transaction = async (...a) => {
    trips += 2;
    await sleep();
    const out = await tx(...a);
    await sleep();
    return out;
  };
  for (const m of ['findKey', 'participant', 'participants', 'listDocuments', 'lastChangedAt']) {
    const original = storage[m].bind(storage);
    storage[m] = async (...a) => {
      trips += 1;
      await sleep();
      return original(...a);
    };
  }
  const { Auth } = await import('../packages/core/src/index.ts');
  const { startCoreServer } = await import('../packages/core/src/host/server.ts');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const auth = new Auth(storage);
  const aiKey = await auth.issue(AI_ID);
  const humanKey = await auth.issue(HUMAN_ID);
  const pluginMap = new Map(plugins.map((p) => [p.manifest.id, p]));
  const server = await startCoreServer({ engine: new Engine(storage, runner, pluginMap), auth, plugins: pluginMap, port: 0 });
  const mcp = new Client({ name: 'measure', version: '1.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  const doc = `/api/documents/${encodeURIComponent(documentId)}`;
  const api = async (p, body, key = humanKey) =>
    (await fetch(`${server.url}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).json();
  const e2e = [];
  const timed = async (name, job) => {
    const t = performance.now();
    const before = trips;
    const out = await job();
    e2e.push({ 단계: name, 왕복: trips - before, ms: Math.round(performance.now() - t) });
    return out;
  };
  // 캐시를 채운다
  await api(`${doc}/concept`);
  await api(`${doc}/memos`);
  let state = await api(`${doc}/instances`);
  const pick = () => state.instances.find((i) => i.active && i.id !== state.editing.id && i.kind === 'concept').id;
  const after = async (label) => {
    state = await timed(`${label} 화면: /instances`, () => api(`${doc}/instances`));
    await timed(`${label} 화면: /screen`, () => api(`${doc}/screen`));
    await timed(`${label} 화면: /concept`, () => api(`${doc}/concept`));
  };
  for (const n of [1, 2, 3]) {
    const label = `${n}.`;
    const s = must(await timed(`${label} 사람의 옮기기 POST /switch`, () => api(`${doc}/switch`, { to: pick(), base: state.latest, requestId: id() })));
    if (!s.switched) throw new Error(`옮겨지지 않았다: ${s.summary}`);
    await after(label);
  }
  console.log(`
끝에서 끝까지(왕복 하나에 ${rtt}ms 를 더함)`);
  console.table(e2e);
  await mcp.close();
  await server.close();
}
await storage.close();
