import assert from 'node:assert/strict';
import { after } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OperationFail, OperationOk, OperationResponse, OperationStep, RevisionId } from '@aic/protocol';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, PluginRunner, Reads, type DocTx, type LoadedPlugin, type StorageOptions } from '../../packages/core/src/index.ts';
import { TEST_DSN, pgSchema } from '../storage/pg-schema.ts';

export const storyDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/plugin-story');
export const runner = await PluginRunner.create();
export const story: LoadedPlugin = runner.load(storyDir);

let counter = 0;

/**
 * AIC_TEST_PG_WORLD=1 이고 AIC_TEST_DSN 이 있으면, 저장을 따로 주지 않은 world 를 PostgreSQL 의 새 schema 에 만든다(032 2.3절).
 * 적합성 시험을 서버 DB 로 돌려 볼 때 쓴다. 만든 schema 는 그 시험 파일이 끝날 때 지운다.
 */
const PG_WORLD = process.env.AIC_TEST_PG_WORLD === '1' && TEST_DSN !== '';
const pgDrops: Array<() => Promise<void>> = [];
if (PG_WORLD) {
  after(async () => {
    for (const drop of pgDrops) await drop().catch(() => undefined);
  });
}

async function defaultDsn(): Promise<string> {
  if (!PG_WORLD) return 'sqlite::memory:';
  const schema = await pgSchema();
  pgDrops.push(schema.drop);
  return schema.dsn;
}

/**
 * 코어 하나와 작업 하나, 사람과 AI. 저장은 따로 주지 않으면 메모리 안의 SQLite 다(위의 AIC_TEST_PG_WORLD 이면 PostgreSQL). 플러그인은
 * 따로 주지 않으면 스토리 하나이고, 작업은 첫 플러그인으로 만든다. options 는 저장을 열 때의 설정이다(캐시를 끄거나 한도를 바꾸는 시험).
 */
export async function world(dsn?: string, plugins: LoadedPlugin[] = [story], options: StorageOptions = {}) {
  const storage = await openStorage(dsn ?? (await defaultDsn()), options);
  await new Auth(storage).ensureDefaults();
  const engine = new Engine(storage, runner, new Map(plugins.map((p) => [p.manifest.id, p])));
  const reads = new Reads(engine);
  const { documentId, revision } = await engine.createDocument({ participant: AI_ID }, { title: '시험', plugin: plugins[0].manifest.id });
  const ai = { documentId, participant: AI_ID, tool: { name: 'test-ai' } };
  const human = { documentId, participant: HUMAN_ID };

  const apply = (who: typeof ai | typeof human, base: RevisionId, steps: OperationStep[], extra: object = {}) =>
    engine.apply(who, { requestId: `r${(counter += 1)}`, base, steps, ...extra });
  const tx = <T>(work: (t: DocTx) => Promise<T>) => storage.transaction(documentId, work);
  const concept = (who: typeof ai | typeof human, scene?: string) => reads.readConcept(who, scene ? { target: scene } : null);
  const rebuild = () => tx((t) => engine.history.rebuild(t));
  const latest = () => tx(async (t) => (await t.latestRevision())!);

  return { storage, engine, reads, documentId, first: revision, ai, human, apply, tx, concept, rebuild, latest };
}

export type World = Awaited<ReturnType<typeof world>>;

export function ok(r: OperationResponse): OperationOk {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as OperationOk;
}

export function fail(r: OperationResponse | { ok: boolean }, code: string, reason?: string): OperationFail {
  assert.equal(r.ok, false, JSON.stringify(r));
  const f = r as OperationFail;
  assert.equal(f.error, code, JSON.stringify(r));
  if (reason) assert.equal(f.reason, reason, JSON.stringify(r));
  return f;
}

/** 007 4.1절의 예를 AI 가 만든 상태. */
export async function sample(w: World) {
  const r = ok(
    await w.apply(w.ai, w.first, [
      { op: 'node.add', as: '$철수', input: { name: '철수', kind: '인물' } },
      { op: 'node.add', as: '$냇가', input: { name: '냇가', kind: '장소' } },
      { op: 'node.add', as: '$영희', input: { name: '영희', kind: '인물' } },
      { op: 'relation.add', input: { a: '$철수', b: '$영희', name: '연관 있다' } },
      { op: 'row.add', as: '$사실', input: { list: 'fact', lines: ['열 살 여름, [철수]($철수)는 [냇가]($냇가)에서 혼자 놀았다'] } },
      { op: 'row.add', as: '$장면1', input: { list: 'scene', lines: ['[영희]($영희)가 도착한다'] } },
      { op: 'row.add', as: '$장면2', input: { list: 'scene', lines: ['[장면 1]($장면1) 에서 떠올린다'] } },
    ]),
  );
  return { ...r.ids, rev: r.revision, result: r } as Record<string, string> & { rev: string; result: OperationOk };
}
