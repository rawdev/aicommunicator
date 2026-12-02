// storage.test.ts 가 띄우는 두 번째 프로세스. 첫 프로세스가 같은 SQLite 파일의 쓰기를 쥐고 있는 동안 쓴다.
// 인자: DSN, 작업 id, busy_timeout(ms). 줄 단위로 알린다: ready, trying, done <걸린 ms>, error <코드>.
import { openStorage } from '../../packages/core/src/store/store.ts';

const [dsn, documentId, timeout] = process.argv.slice(2);
const say = (line: string) => new Promise<void>((done) => process.stdout.write(`${line}\n`, () => done()));

const storage = await openStorage(dsn, { busyTimeoutMs: Number(timeout) });
await say('ready');
await new Promise((go) => process.stdin.once('data', go));
await say('trying');
const started = Date.now();
try {
  await storage.transaction(documentId, async (tx) => {
    await tx.insertDocument('둘째 프로세스', new Date().toISOString());
  });
  await say(`done ${Date.now() - started}`);
} catch (e) {
  await say(`error ${(e as { code?: string }).code ?? (e as Error).message}`);
}
await storage.close();
process.exit(0);
