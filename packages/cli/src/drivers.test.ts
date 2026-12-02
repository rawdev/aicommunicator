// 설치 패키지의 MySQL 과 SQL Server 드라이버(032 45.1절 2번, 45.4절 1번). build.mjs 로 임시 폴더에 만들고, 묶은 드라이버 파일이 있고 불러지며,
// Azure 꾸러미(@azure/identity, @azure/keyvault-keys, @azure/core-auth)가 묶음에 없고, 묶은 꾸러미의 사용권 글을 모았고, 설치 패키지의 의존과
// bin/aic.js 에는 두 드라이버가 없는지 본다. 코어는 설치 패키지에서 drivers/ 의 파일을 부른다(core 의 store/server-db.ts 의 loadDriver).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadDriver } from '../../core/src/store/server-db.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

test('설치 패키지는 두 드라이버를 drivers/ 에 한 파일씩 묶어 싣고, 의존과 aic.js 에는 넣지 않으며, Azure 꾸러미는 묶지 않는다', { timeout: 180_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-drivers-'));
  try {
    const out = path.join(dir, 'pkg');
    const r = spawnSync(process.execPath, [path.resolve(here, '..', 'build.mjs'), '--out', out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const files = { mysql2: path.join(out, 'drivers', 'mysql2.cjs'), mssql: path.join(out, 'drivers', 'mssql.cjs') };
    for (const f of Object.values(files)) {
      const bytes = fs.statSync(f).size;
      assert.ok(bytes > 200_000 && bytes < 3_000_000, `${path.basename(f)} 은 ${bytes} 바이트다`);
    }
    const req = createRequire(import.meta.url);
    const mysql = req(files.mysql2) as { createPool?: unknown; createConnection?: unknown };
    assert.equal(typeof mysql.createPool, 'function');
    assert.equal(typeof mysql.createConnection, 'function');
    const mssql = req(files.mssql) as { ConnectionPool?: unknown; Transaction?: unknown; Request?: unknown; ISOLATION_LEVEL?: { READ_COMMITTED?: unknown } };
    assert.equal(typeof mssql.ConnectionPool, 'function');
    assert.equal(typeof mssql.Transaction, 'function');
    assert.equal(typeof mssql.ISOLATION_LEVEL?.READ_COMMITTED, 'number');
    // 코어는 설치 패키지의 bin/aic.js 자리에서 drivers/ 의 그 파일을 부른다
    const base = pathToFileURL(path.join(out, 'bin', 'aic.js')).href;
    assert.equal(await loadDriver('mysql2', base), mysql);
    assert.equal(await loadDriver('mssql', base), mssql);

    const mssqlText = fs.readFileSync(files.mssql, 'utf8');
    assert.equal(mssqlText.includes('login.microsoftonline.com'), false, '@azure/identity 를 묶지 않는다');
    assert.equal(mssqlText.includes('Azure sign-in is not supported'), true, '대신 모듈을 묶는다');
    const notices = fs.readFileSync(path.join(out, 'drivers', 'THIRD_PARTY_NOTICES.txt'), 'utf8');
    for (const name of ['mysql2', 'mssql', 'tedious', 'iconv-lite']) assert.match(notices, new RegExp(`^${name} \\d+\\.\\d+\\.\\d+ \\(`, 'm'), name);
    assert.doesNotMatch(notices, /^@azure\//m);
    assert.match(notices, /MIT License|Permission is hereby granted/);

    const pkg = JSON.parse(fs.readFileSync(path.join(out, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
    assert.equal('mysql2' in pkg.dependencies || 'mssql' in pkg.dependencies, false, '두 드라이버는 설치 패키지의 의존이 아니다');
    assert.ok('pg' in pkg.dependencies);
    const aic = fs.readFileSync(path.join(out, 'bin', 'aic.js'), 'utf8');
    assert.equal(aic.includes('caching_sha2_password'), false, 'aic.js 에 MySQL 드라이버를 묶지 않는다');
    assert.ok(aic.includes('import("mysql2/promise")') && aic.includes('import("mssql")'), '소스로 돌 때 부르는 이름만 남는다');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
