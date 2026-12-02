// storage.test.ts 가 띄우는 프로세스. 같은 새 SQLite 파일을 다른 프로세스와 동시에 처음 연다(마이그레이션이 한 번만 적용되는지).
// 인자: DSN. 줄 하나로 알린다: opened, 또는 error <코드나 글>.
import { openStorage } from '../../packages/core/src/store/store.ts';

const [dsn] = process.argv.slice(2);
const say = (line: string) => new Promise<void>((done) => process.stdout.write(`${line}\n`, () => done()));
try {
  const storage = await openStorage(dsn);
  await storage.transaction(`doc-${process.pid}`, async (tx) => {
    await tx.insertDocument(`프로세스 ${process.pid}`, new Date().toISOString());
  });
  await storage.close();
  await say('opened');
} catch (e) {
  await say(`error ${(e as { code?: string }).code ?? (e as Error).message}`);
}
process.exit(0);
