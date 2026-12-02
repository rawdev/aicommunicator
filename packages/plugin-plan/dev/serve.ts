// 작업 트리 화면을 손으로 볼 때 쓰는 코어(9.7절). 실제 코어 프로그램과 달리 임시 폴더에 작업 트리 작업 하나를 만들어 두고 띄운다.
//   node --import tsx packages/plugin-plan/dev/serve.ts --port 4330 --data <폴더>
// 키는 data 폴더의 keys.json 에, 작업 id 는 첫 줄에 나온다. AI 의 조작은 같은 HTTP API 에 AI 키로 보낸다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner } from '../../core/src/index.ts';
import { startCoreServer } from '../../core/src/host/server.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const { values } = parseArgs({ options: { port: { type: 'string', default: '4330' }, data: { type: 'string' } } });
const data = values.data ?? fs.mkdtempSync(path.join(os.tmpdir(), 'aic-plan-'));
fs.mkdirSync(data, { recursive: true });

await import(new URL('../build.mjs', import.meta.url).href);
await build({ entryPoints: [path.join(root, 'packages/plugin-story/logic/index.ts')], outfile: path.join(root, 'packages/plugin-story/dist/logic.js'), bundle: true, format: 'iife', target: 'es2022', platform: 'neutral', legalComments: 'none', logLevel: 'warning' });

const storage = await openStorage(`sqlite:${path.join(data, 'aic.sqlite')}`);
const auth = new Auth(storage);
await auth.ensureDefaults();
const keysFile = path.join(data, 'keys.json');
const keys: { human: string; ai: string } = fs.existsSync(keysFile)
  ? JSON.parse(fs.readFileSync(keysFile, 'utf8'))
  : { human: await auth.issue(HUMAN_ID), ai: await auth.issue(AI_ID) };
fs.writeFileSync(keysFile, JSON.stringify(keys, null, 2));

const runner = await PluginRunner.create();
const plan = runner.load(path.join(root, 'packages/plugin-plan'));
const story = runner.load(path.join(root, 'packages/plugin-story'));
const plugins = new Map([[plan.manifest.id, plan], [story.manifest.id, story]]);
const engine = new Engine(storage, runner, plugins);
const docs = await storage.listDocuments();
const doc = docs[0]?.id ?? (await engine.createDocument({ participant: AI_ID, tool: { name: 'dev' } }, { title: '작업 트리 시험', plugin: 'aic.plan' })).documentId;
const server = await startCoreServer({ engine, auth, plugins, port: Number(values.port) });
console.log(`작업 ${doc}, 데이터 ${data}`);
console.log(`화면: ${server.url}/#key=${keys.human}`);
