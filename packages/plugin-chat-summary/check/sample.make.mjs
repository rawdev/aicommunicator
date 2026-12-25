// AI 토론의 예제(세 AI 대화의 토론)를 실제 코어로 만든다. npm test 에는 넣지 않는다.
//   node --import tsx packages/plugin-chat-summary/check/sample.make.mjs
// 코어는 이 프로세스 안에서 메모리 안의 SQLite 와 포트 0 으로 켠다. 글은 예제로 지은 것이고, 글쓴이와 차례는 코어가 turn 요청에 주는 모양 그대로
// Engine.apply 의 문맥에 준다. 실제 차례(깨우기, [시작])는 tests/e2e/chat-summary.test.ts 가 본다.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { fetchSample, writeSample } from '../../cli/src/sample.ts';
import { discuss } from './discussion.mjs';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runner = await PluginRunner.create();
const plugin = runner.load(pluginDir);
const plugins = new Map([[plugin.manifest.id, plugin]]);
const storage = await openStorage('sqlite::memory:');
const auth = new Auth(storage);
await auth.ensureDefaults();
const humanKey = await auth.issue(HUMAN_ID);
const engine = new Engine(storage, runner, plugins);
const server = await startCoreServer({ engine, auth, plugins, port: 0, language: 'en' });
try {
  const { documentId } = await engine.createDocument({ documentId: '', participant: AI_ID, tool: { name: 'check' } }, { title: 'Mobile app plan', plugin: 'aic.chat-summary' });
  await discuss({ engine, storage, documentId, ai: AI_ID, human: HUMAN_ID, language: 'en' });
  const out = path.join(pluginDir, 'samples', 'app-discussion.json');
  const r = writeSample(out, await fetchSample(server.url, humanKey, documentId));
  console.log(`app-discussion: ${r.chars} characters, ${r.revisions} revisions${r.warnings.length ? `, warnings: ${r.warnings.join(' / ')}` : ''}`);
  assert.deepEqual(r.warnings, []);
} catch (e) {
  console.error(`Failed: ${e.stack ?? e.message}`);
  process.exitCode = 1;
} finally {
  await server.close();
  await storage.close();
}
process.exit(process.exitCode ?? 0);
