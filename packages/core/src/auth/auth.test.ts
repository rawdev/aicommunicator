import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openStorage } from '../store/store.ts';
import { AI_ID, Auth, checkLocalRequest, HUMAN_ID, isLanIpv4, lanPeerAllowed } from './auth.ts';

test('키로 참여자를 찾고, 키를 바꿔도 참여자가 그대로다', async () => {
  // 저장된 값을 저장 인터페이스 밖에서 직접 보려고 파일 DB 를 쓴다.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-auth-'));
  const file = path.join(dir, 'aic.sqlite');
  const storage = await openStorage(`sqlite:${file}`);
  const auth = new Auth(storage);
  assert.deepEqual(await auth.ensureDefaults(), { created: true });
  assert.deepEqual(await auth.ensureDefaults(), { created: false });
  const k1 = await auth.issue(AI_ID);
  const k2 = await auth.issue(AI_ID);
  const h = await auth.issue(HUMAN_ID);
  assert.equal(await auth.identify(k1), AI_ID);
  assert.equal(await auth.identify(k2), AI_ID);
  assert.equal(await auth.identify(h), HUMAN_ID);
  await auth.revoke(k1);
  assert.equal(await auth.identify(k1), null);
  assert.equal(await auth.identify(k2), AI_ID);
  assert.equal(await auth.identify('없는 키'), null);
  assert.equal(await auth.identify(undefined), null);
  assert.equal(await auth.identifyHeader(`Bearer ${k2}`), AI_ID);
  assert.equal(await auth.identifyHeader(k2), null);
  await storage.close();
  const db = new Database(file, { readonly: true });
  const raw = db.prepare('SELECT hash FROM access_keys').all() as Array<{ hash: string }>;
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(raw.length, 3);
  assert.ok(raw.every((r) => r.hash !== k2), '키 자체를 저장하지 않는다');
});

test('다른 곳에서 온 요청을 거절한다', () => {
  assert.equal(checkLocalRequest({ host: '127.0.0.1:4320' }, 4320), null);
  assert.equal(checkLocalRequest({ host: 'localhost:4320', origin: 'http://localhost:4320' }, 4320), null);
  assert.equal(checkLocalRequest({ host: '127.0.0.1:4320', origin: 'http://127.0.0.1:4320' }, 4320), null);
  assert.ok(checkLocalRequest({ host: '127.0.0.1:4320', origin: 'http://evil.example' }, 4320));
  assert.ok(checkLocalRequest({ host: '127.0.0.1:4320', origin: 'http://127.0.0.1:9999' }, 4320));
  assert.ok(checkLocalRequest({ host: '127.0.0.1:4320', origin: 'https://127.0.0.1:4320' }, 4320));
  assert.ok(checkLocalRequest({ host: '127.0.0.1:4320', origin: 'null' }, 4320));
  assert.ok(checkLocalRequest({ host: 'evil.example:4320' }, 4320), '주소를 바꿔치기한 요청');
  // lan 을 주지 않으면 192.168 주소도 받지 않는다
  assert.ok(checkLocalRequest({ host: '192.168.1.10:4320' }, 4320));
  assert.ok(checkLocalRequest({ host: '127.0.0.1:4320', origin: 'http://192.168.1.10:4320' }, 4320));
  assert.ok(checkLocalRequest({ host: '192.168.1.10:4320' }, 4320, false));
});

test('내부망 연결(install-and-cli.md 12절 2번): 받는 상대 주소는 이 컴퓨터와 192.168.0.0/16 뿐이다', () => {
  for (const ok of ['127.0.0.1', '127.5.0.1', '127.255.255.254', '::1', '::ffff:127.0.0.1', '::FFFF:127.0.0.1', '192.168.0.5', '192.168.255.255', '::ffff:192.168.1.2']) {
    assert.equal(lanPeerAllowed(ok), true, ok);
  }
  for (const no of ['10.0.0.1', '172.16.0.1', '172.31.255.1', '192.169.0.1', '192.167.255.255', '191.168.0.1', '192.0.2.1', '8.8.8.8', '::ffff:8.8.8.8', '::ffff:10.0.0.1', 'fe80::1', '::', '0.0.0.0', '192.168.01.5', '192.168.1', '192.168.1.256', 'localhost', '', undefined]) {
    assert.equal(lanPeerAllowed(no), false, String(no));
  }
  assert.equal(isLanIpv4('192.168.0.39'), true);
  assert.equal(isLanIpv4('127.0.0.1'), false, '이 컴퓨터는 화면 주소로 알리지 않는다');
  assert.equal(isLanIpv4('::ffff:192.168.0.39'), false, '알리는 주소는 IPv4 글자 그대로만');
  assert.equal(isLanIpv4('192.168.0.39.evil.example'), false);
});

test('내부망 연결(install-and-cli.md 12절 3번): lan 이면 192.168 의 IP 글자 그대로인 Host 와 Origin 을 더 받고, 이름은 받지 않는다', () => {
  const lan = (headers: { origin?: string; host?: string }) => checkLocalRequest(headers, 4320, true);
  assert.equal(lan({ host: '192.168.1.10:4320' }), null);
  assert.equal(lan({ host: '192.168.1.10:4320', origin: 'http://192.168.1.10:4320' }), null);
  assert.equal(lan({ host: '192.168.0.39:4320', origin: 'http://192.168.0.39:4320' }), null);
  // 이 컴퓨터의 주소는 그대로 받는다
  assert.equal(lan({ host: '127.0.0.1:4320', origin: 'http://127.0.0.1:4320' }), null);
  assert.equal(lan({ host: 'localhost:4320', origin: 'http://localhost:4320' }), null);
  // 이름, 다른 포트, 다른 망, https, 앞에 0 을 붙인 마디, IPv6 모양은 받지 않는다
  assert.ok(lan({ host: 'evil.example:4320' }), '이름');
  assert.ok(lan({ host: '192.168.1.10.evil.example:4320' }), '192.168 로 시작하는 이름');
  assert.ok(lan({ host: '192.168.1.10.nip.io:4320' }), '주소를 담은 이름');
  assert.ok(lan({ host: '192.168.1.10:9999' }), '다른 포트');
  assert.ok(lan({ host: '192.168.1.10' }), '포트가 없다');
  assert.ok(lan({ host: '10.0.0.1:4320' }));
  assert.ok(lan({ host: '172.16.0.1:4320' }));
  assert.ok(lan({ host: '192.169.0.1:4320' }));
  assert.ok(lan({ host: '192.168.01.10:4320' }), '앞에 0 을 붙인 마디');
  assert.ok(lan({ host: '[::ffff:192.168.1.10]:4320' }), 'IPv6 모양');
  assert.ok(lan({ host: '192.168.1.10:4320', origin: 'http://evil.example' }));
  assert.ok(lan({ host: '192.168.1.10:4320', origin: 'http://evil.example:4320' }));
  assert.ok(lan({ host: '192.168.1.10:4320', origin: 'https://192.168.1.10:4320' }), 'Origin 은 http: 여야 한다');
  assert.ok(lan({ host: '192.168.1.10:4320', origin: 'http://192.168.1.10:9999' }));
  assert.ok(lan({ host: '192.168.1.10:4320', origin: 'http://10.0.0.1:4320' }));
  assert.ok(lan({ host: '192.168.1.10:4320', origin: 'null' }));
});
