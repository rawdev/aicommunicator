// 로그의 예제(037 5.2절) 둘을 실제 코어로 만든다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-log/check/sample.make.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 로 켠다(4320 서버와 data/ 는 쓰지 않는다). AI 의 조작은 MCP 의 apply_operation 과 같은
// Engine.apply 를 부르고, 사람의 말은 AI 가 옮겨 적은 human_words 로 남긴다. 사람의 일은 화면이 보내는 것과 같은 것을 코어에 바로 보낸다:
// 파일 열기는 작업 파일 더하기와 log.load 하나, 줄 고르기는 shareSelection 이다(화면이 그렇게 보내는지는 src/screen.test.ts 와 check/core.check.mjs 가 본다).
// 끝나면 aic export-sample 과 같은 호스트 API(GET /api/documents/<작업 id>/sample, 사람 키)로 예제를 받아 쓴다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, Reads } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { fetchSample, writeSample } from '../../cli/src/sample.ts';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AIC_PORT ?? 4575);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-log-sample-'));

const runner = await PluginRunner.create();
const plugin = runner.load(pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const reads = new Reads(engine);
const concepts = new ConceptScreens(engine, reads);
const files = new WorkFiles(engine, reads);
const server = await startCoreServer({ engine, auth, plugins, port: PORT, language: 'en' });
let reqNo = 0;

/** 작업 하나를 만들고 AI 와 사람이 그 작업에 하는 일을 돌려준다. */
async function work(title) {
  const made = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title, plugin: 'aic.log' });
  const doc = made.documentId;
  const ai = { documentId: doc, participant: AI_ID, tool: { name: 'check' } };
  const human = { documentId: doc, participant: HUMAN_ID, tool: { name: 'check' } };
  const latest = () => storage.transaction(doc, async (tx) => tx.latestRevision());
  const apply = async (ctx, steps, extra = {}) => {
    const r = await engine.apply(ctx, { requestId: `r-${(reqNo += 1)}`, base: await latest(), steps, ...extra });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };
  return {
    doc,
    /** AI 의 조작. words 는 AI 가 옮겨 적는 사람의 말, selection 은 원인이 된 선택 id 다. */
    ai: (steps, words = null, selection = null) => apply(ai, steps, { ...(words ? { humanWords: words } : {}), ...(selection ? { selection } : {}) }),
    /** 사람이 화면에서 파일을 연다. 화면은 파일을 작업에 더하고, 읽어서 센 줄 수와 끝 줄을 log.load 하나로 보낸다. */
    open: async (name, text) => {
      const p = path.join(tmp, `${reqNo += 1}.log`);
      fs.writeFileSync(p, text);
      const f = (await files.add(human, p, name)).file;
      const lines = text.split('\n').filter((x, i, all) => !(i === all.length - 1 && x === ''));
      await apply(human, [{ op: 'log.load', input: { file: f.id, lines: lines.length, tail: lines.slice(-50) } }]);
      return f.id;
    },
    /** 사람이 줄을 골라 말과 함께 보낸다(화면의 shareSelection). */
    select: async (payload, said) => {
      const records = [...new Set(payload.lines.map((x) => x.rec))];
      const r = await concepts.shareSelection(human, null, { base: await latest(), role: 'change', said, payload: { format: 'aic.log/selection-1', rev: await latest(), ...payload }, records });
      assert.equal(r.ok, true, JSON.stringify(r));
      return r.selection;
    },
    read: async () => (await reads.readConcept(ai)).text,
  };
}

async function save(doc, name) {
  const out = path.join(pluginDir, 'samples', `${name}.json`);
  const r = writeSample(out, await fetchSample(server.url, humanKey, doc));
  console.log(`${name}: ${r.chars} characters, ${r.revisions} revisions${r.warnings.length ? `, warnings: ${r.warnings.join(' / ')}` : ''}`);
  if (r.warnings.length) process.exitCode = 1;
}

const SERVER_LOG = `2026-12-08 23:58:01,102 [INFO] Starting order-service 2.4.1
2026-12-08 23:58:01,340 [INFO] Loaded configuration from config/production.yaml
2026-12-08 23:58:02,015 [INFO] Connected to the database (pool size 50)
2026-12-08 23:58:02,210 [INFO] Listening on port 8080
2026-12-09 00:10:14,551 [INFO] GET /api/orders 200 (38 ms)
2026-12-09 00:12:40,003 [WARN] Slow query: open orders report (1,812 ms)
2026-12-09 00:15:00,000 [INFO] Nightly cleanup started
2026-12-09 00:15:03,420 [INFO] Removed 1,204 expired sessions
2026-12-09 00:15:03,421 [INFO] Nightly cleanup finished
2026-12-09 01:02:11,876 [WARN] Connection pool is 90% used (45 of 50)
2026-12-09 01:02:19,005 [WARN] Connection pool is 100% used (50 of 50)
2026-12-09 01:02:29,006 [ERROR] Could not get a database connection within 10 s
com.example.db.PoolTimeoutException: order-pool: no connection was free for 10000 ms
    at com.example.db.Pool.borrow(Pool.java:212)
    at com.example.orders.OrderRepository.findOpen(OrderRepository.java:88)
    at com.example.orders.ReportJob.run(ReportJob.java:41)
2026-12-09 01:02:29,010 [ERROR] GET /api/orders 500 (10,004 ms)
2026-12-09 01:02:31,442 [ERROR] Health check failed: database
2026-12-09 01:02:31,450 [INFO] Shutting down
2026-12-09 01:02:32,001 [INFO] Stopped
`;

try {
  // 1. 저장한 서버 로그를 사람이 열고, AI 가 형식을 정하고, 사람이 고른 줄로 이어 붙이기를 더한다
  {
    const w = await work('Order service log');
    const file = await w.open('order-service.log', SERVER_LOG);
    const raw = await w.read();
    assert.match(raw, /Format: not set/);
    await w.ai([{ op: 'format.set', input: { preset: 'space-date' } }], 'I opened the order service log from last night. Why did the service stop?');
    const lines = SERVER_LOG.split('\n');
    const sel = await w.select(
      { file, lines: [13, 14, 15, 16].map((n) => ({ ref: `f${n}`, raw: lines[n - 1], rec: 'lg1' })) },
      'These lines are part of the error above. Keep them with it.',
    );
    await w.ai([{ op: 'format.set', input: { preset: 'space-date', join: true } }], null, sel);
    assert.match(await w.read(), /\nf13 \| \(joins the line above\) \| com\.example\.db\.PoolTimeoutException/);
    await save(w.doc, 'server-log');
  }

  // 2. AI 가 긴 일의 단계를 로그에 적고, 자기 형식을 정규식으로 정한다. 사람이 고른 경고와 오류 줄만 다시 한다
  {
    const w = await work('Database migration');
    await w.ai(
      [
        {
          op: 'line.append',
          input: {
            lines: [
              '[10:00:00] I Starting the migration of 3 tables',
              '[10:00:02] I customers: 1,200 rows copied',
              '[10:00:05] W orders: 3 rows skipped (no customer with that id)',
              '[10:00:06] I orders: 8,411 rows copied',
            ],
          },
        },
        { op: 'format.set', input: { pattern: '^\\[(?<time>\\d{2}:\\d{2}:\\d{2})\\] (?<level>[IWE]) (?<text>.*)$', levels: { I: 'info', W: 'warn', E: 'error' }, name: 'Migration steps' } },
      ],
      'Copy the three tables to the new database and show me the steps in the log.',
    );
    await w.ai([{ op: 'line.append', input: { lines: ['[10:00:09] E payments: foreign key check failed for 2 rows', '[10:00:09] I payments: rolled back', '[10:00:10] W Finished with 1 table not copied'] } }]);
    const sel = await w.select(
      {
        file: null,
        lines: [
          { ref: 'a3', raw: '[10:00:05] W orders: 3 rows skipped (no customer with that id)', rec: 'lc1' },
          { ref: 'a5', raw: '[10:00:09] E payments: foreign key check failed for 2 rows', rec: 'lc1' },
        ],
      },
      'I fixed the missing customers. Retry only these two.',
    );
    await w.ai(
      [{ op: 'line.append', input: { lines: ['[10:20:00] I Retrying orders and payments', '[10:20:01] I orders: 3 rows copied', '[10:20:03] I payments: 540 rows copied', '[10:20:03] I Migration finished: 3 of 3 tables'] } }],
      null,
      sel,
    );
    assert.match(await w.read(), /\na11 \| 10:20:03 \| info \| Migration finished: 3 of 3 tables/);
    await save(w.doc, 'migration-steps');
  }
} catch (e) {
  console.error(`Failed: ${e.stack ?? e.message}`);
  process.exitCode = 1;
} finally {
  await server.close();
  await storage.close();
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
process.exit(process.exitCode ?? 0);
