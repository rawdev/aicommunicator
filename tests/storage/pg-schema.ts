// PostgreSQL 시험의 도우미(032 2.3절 2번). AIC_TEST_DSN 의 DB 에 이름이 겹치지 않는 schema 를 만들고, 그 schema 를 쓰는 DSN(AIC 의
// schema 칸)을 준다. 시험이 끝나면 그 schema 만 통째로 지운다. 사용자의 DB 에 있는 다른 표는 건드리지 않는다. 연결 풀 서버는 연결을 열 때의
// options(search_path)를 받지 않으므로 schema 칸을 쓴다. DSN 에는 비밀번호가 있으므로 글(시험 이름, 오류, 로그)에 적지 않는다.
import { randomUUID } from 'node:crypto';

export const TEST_DSN = process.env.AIC_TEST_DSN ?? '';

export interface TestSchema {
  name: string;
  /** 이 schema 를 쓰는 DSN. */
  dsn: string;
  drop(): Promise<void>;
}

async function run(sql: string): Promise<void> {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: TEST_DSN });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

export async function pgSchema(): Promise<TestSchema> {
  if (!TEST_DSN) throw new Error('AIC_TEST_DSN 이 없다');
  const name = `aic_test_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  await run(`CREATE SCHEMA ${name}`);
  const dsn = `${TEST_DSN}${TEST_DSN.includes('?') ? '&' : '?'}schema=${name}`;
  let dropped = false;
  return {
    name,
    dsn,
    drop: async () => {
      if (dropped) return;
      dropped = true;
      await run(`DROP SCHEMA ${name} CASCADE`);
    },
  };
}
