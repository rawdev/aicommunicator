// 연결 정의 파일과 인증 정보 파일(032 4.2절). 사람이 쓴 파일만 읽고, 비밀값은 오류 글과 저장하는 글에서 지운다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  callDef,
  connectionInfos,
  ConnectionNameTakenError,
  ConnectionsFileError,
  DEFAULT_PAID_CALLS_PER_HOUR,
  FileConnectionBook,
  FileSecretStore,
  fixedConnections,
  isInnerPath,
  MemorySecretStore,
  oauthForStorage,
  paidCallLimit,
  parseConnections,
  redactText,
  redactValue,
  secretForms,
  storageLogin,
  urlSecretValues,
  withoutOAuth,
  withStorageLogin,
} from './connections.ts';
import { connectionBinding } from './links.ts';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aic-conn-'));
}

test('link: 연결 정의 파일은 stdio 와 http 만 받고, 모르는 칸과 잘못된 이름과 주소를 거절한다. 없으면 연결이 없다', () => {
  const defs = parseConnections(
    JSON.stringify({
      'md-folder': { transport: 'stdio', command: 'node', args: ['F:/tools/aic-md/server.js', 'F:/aic-out'], title: 'md 폴더' },
      'figma-a': { transport: 'http', url: 'https://mcp.example.com/mcp', title: 'Figma 계정 A' },
    }),
  );
  assert.deepEqual(defs.get('md-folder'), { transport: 'stdio', command: 'node', args: ['F:/tools/aic-md/server.js', 'F:/aic-out'], title: 'md 폴더' });
  assert.deepEqual(defs.get('figma-a'), { transport: 'http', url: 'https://mcp.example.com/mcp', title: 'Figma 계정 A' });
  const bad = (v: unknown) => assert.throws(() => parseConnections(JSON.stringify(v)));
  bad({ 'a b': { transport: 'http', url: 'https://x.test' } });
  bad({ a: { transport: 'ws', url: 'wss://x.test' } });
  bad({ a: { transport: 'http', url: 'file:///etc/passwd' } });
  bad({ a: { transport: 'http', url: 'https://x.test', headers: { Authorization: 'x' } } });
  bad({ a: { transport: 'stdio', command: '' } });
  bad({ a: { transport: 'stdio', command: 'node', args: 'x' } });
  bad([]);
  assert.throws(() => parseConnections('{'), /is not JSON/);
  const dir = tmp();
  try {
    const book = new FileConnectionBook(path.join(dir, 'connections.json'));
    assert.equal(book.all().size, 0);
    fs.writeFileSync(book.file, JSON.stringify({ x: { transport: 'http', url: 'https://x.test/mcp' } }));
    assert.deepEqual(connectionInfos(book), [{ name: 'x', title: 'x', transport: 'http' }], '부를 때마다 다시 읽는다. 주소는 보이지 않는다');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('link: 연결 정의의 messages 는 정의 파일이 있는 폴더 안의 상대 경로만 받고, 표의 경로는 연결의 지문과 붙여 둔 연결의 키에 들지 않는다(032 31.3절)', () => {
  const defs = parseConnections(
    JSON.stringify({
      a: { transport: 'http', url: 'https://x.test/mcp', messages: 'vendor/messages.json' },
      b: { transport: 'stdio', command: 'node', messages: 'b.messages.json' },
    }),
  );
  assert.deepEqual(defs.get('a'), { transport: 'http', url: 'https://x.test/mcp', messages: 'vendor/messages.json' });
  assert.equal(defs.get('b')?.messages, 'b.messages.json');
  for (const p of ['../outside.json', 'vendor/../../x.json', '/etc/passwd', 'C:/x.json', 'C:\\x.json', '\\\\server\\x.json', '', '.', 3]) {
    assert.throws(() => parseConnections(JSON.stringify({ a: { transport: 'http', url: 'https://x.test', messages: p } })), /relative path inside the folder/, String(p));
  }
  assert.ok(isInnerPath('a/b.json') && isInnerPath('./a.json') && isInnerPath('a/../b.json'));
  assert.deepEqual(callDef(defs.get('a')!), { transport: 'http', url: 'https://x.test/mcp' });
  const plain = { transport: 'http' as const, url: 'https://x.test/mcp' };
  assert.equal(connectionBinding({ ...plain, messages: 'one.json' }, null), connectionBinding(plain, null), '표를 더해도 지문은 같다');
  assert.equal(connectionBinding({ ...plain, messages: 'two.json' }, null), connectionBinding({ ...plain, messages: 'one.json' }, null));
  assert.notEqual(connectionBinding({ ...plain, url: 'https://y.test/mcp' }, null), connectionBinding(plain, null));
  const dir = tmp();
  try {
    assert.equal(new FileConnectionBook(path.join(dir, 'connections.json')).dir, dir);
    assert.equal(fixedConnections({}, dir).dir, dir);
    assert.equal(fixedConnections({}).dir, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('link: 인증 정보 파일은 연결마다 headers 와 env 를 둔다. 쓰면 소유자만 읽게 쓰고, 잘못된 파일의 오류 글에 내용이 실리지 않는다', () => {
  const dir = tmp();
  try {
    const store = new FileSecretStore(path.join(dir, 'secrets.json'));
    assert.equal(store.get('figma-a'), null);
    store.set('figma-a', { headers: { Authorization: 'Bearer abcdef123456' } });
    store.set('md-folder', { env: { MD_TOKEN: 'token-xyz-789' } });
    assert.deepEqual(store.get('figma-a'), { headers: { Authorization: 'Bearer abcdef123456' } });
    const values = store.values();
    for (const v of ['Bearer abcdef123456', 'token-xyz-789', 'abcdef123456']) assert.ok(values.includes(v), v);
    assert.deepEqual(values, [...values].sort((a, b) => b.length - a.length), '긴 것부터 지운다');
    if (process.platform !== 'win32') assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);
    fs.writeFileSync(store.file, '{"figma-a": {"headers": {"Authorization": "Bearer leaked-value-0000"');
    assert.throws(
      () => store.get('figma-a'),
      (e: Error) => !e.message.includes('leaked-value') && /is not JSON/.test(e.message),
    );
    fs.writeFileSync(store.file, JSON.stringify({ a: { headers: { Authorization: 1 } } }));
    assert.throws(() => store.values(), (e: Error) => /headers and env/.test(e.message));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('link: HTTP 연결의 clientId 와 scope(032 31.6절). 승인 주소에 실리므로 눈에 보이는 ASCII 만 받고, 표준 입출력 연결은 받지 않는다', () => {
  const defs = parseConnections(JSON.stringify({ a: { transport: 'http', url: 'https://x.test/mcp?project=p1', clientId: 'aic-client-1', scope: 'read write' } }));
  assert.deepEqual(defs.get('a'), { transport: 'http', url: 'https://x.test/mcp?project=p1', clientId: 'aic-client-1', scope: 'read write' }, '물음표 뒤도 그대로다');
  const bad = (v: Record<string, unknown>) => assert.throws(() => parseConnections(JSON.stringify({ a: { transport: 'http', url: 'https://x.test', ...v } })), JSON.stringify(v));
  bad({ clientId: '' });
  bad({ clientId: 'has space' });
  bad({ clientId: 3 });
  bad({ scope: '' });
  bad({ scope: 'read  write' });
  bad({ scope: '읽기' });
  assert.throws(() => parseConnections(JSON.stringify({ a: { transport: 'stdio', command: 'node', clientId: 'x' } })), /unknown fields/);
  // 사람이 고친 정의의 칸이라 연결의 지문에 든다(바꾸면 다른 연결)
  const plain = { transport: 'http' as const, url: 'https://x.test/mcp' };
  assert.notEqual(connectionBinding({ ...plain, clientId: 'c1' }, null), connectionBinding(plain, null));
});

test('link: 인증 정보 파일의 oauth 칸(032 31.6절). 코어가 쓰고 다른 연결과 사람이 쓴 값을 지킨다. 토큰과 client secret 은 지울 값이고, 연결의 지문에는 들지 않는다', () => {
  const dir = tmp();
  try {
    const store = new FileSecretStore(path.join(dir, 'secrets.json'));
    store.set('other', { headers: { 'X-Key': 'other-value-123456' } });
    const oauth = {
      server: 'https://x.test/mcp',
      redirectUri: 'http://127.0.0.1:7000/oauth/callback',
      client: { client_id: 'client-public-id', client_secret: 'client-secret-abcdef', issuer: 'https://as.test/' },
      tokens: { access_token: 'access-token-123456', token_type: 'Bearer', refresh_token: 'refresh-token-123456', expires_in: 3600, issuer: 'https://as.test/' },
      expiresAt: 1,
    };
    store.set('vendor', { headers: { 'X-Mine': 'mine-value-123456' }, oauth });
    assert.deepEqual(store.get('vendor'), { headers: { 'X-Mine': 'mine-value-123456' }, oauth }, 'SDK 가 준 칸(issuer, expires_in)도 그대로 둔다');
    assert.deepEqual(store.get('other'), { headers: { 'X-Key': 'other-value-123456' } });
    assert.deepEqual(fs.readdirSync(dir), ['secrets.json'], '임시 파일이 남지 않는다');
    if (process.platform !== 'win32') assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);
    const values = store.values();
    for (const v of ['access-token-123456', 'refresh-token-123456', 'client-secret-abcdef', 'mine-value-123456', 'other-value-123456']) assert.ok(values.includes(v), v);
    assert.ok(!values.includes('client-public-id'), 'client_id 는 승인 주소에 실리는 공개 값이라 지우지 않는다');
    // 토큰이 바뀌어도 지문은 같다. oauth 만 있는 연결은 인증 정보가 없는 연결과 같다
    const def = { transport: 'http' as const, url: 'https://x.test/mcp' };
    const other = { ...oauth, tokens: { ...oauth.tokens, access_token: 'access-token-999999' } };
    assert.equal(connectionBinding(def, { headers: { A: 'b' }, oauth }), connectionBinding(def, { headers: { A: 'b' }, oauth: other }));
    assert.equal(connectionBinding(def, { oauth }), connectionBinding(def, null));
    assert.equal(connectionBinding(def, { headers: { A: 'b' }, oauth }), connectionBinding(def, { headers: { A: 'b' } }));
    assert.deepEqual(withoutOAuth({ env: { K: 'v' }, oauth }), { env: { K: 'v' } });
    // 모양이 틀린 oauth 칸은 거절하되 값을 오류 글에 옮기지 않는다
    fs.writeFileSync(store.file, JSON.stringify({ vendor: { oauth: { tokens: { access_token: 'leaked-token-0000' } } } }));
    assert.throws(
      () => store.get('vendor'),
      (e: Error) => /oauth has the wrong shape/.test(e.message) && !e.message.includes('leaked-token'),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('link: 인증 정보 파일의 oauthByStorage 칸(032 46.3절). 저장소 이름마다 로그인을 두고, 모든 저장소의 토큰이 지울 값이며, 지문에는 들지 않는다. 다른 저장소의 것으로 넘어가지 않는다', () => {
  const dir = tmp();
  try {
    const store = new FileSecretStore(path.join(dir, 'secrets.json'));
    const login = (s: string) => ({ server: 'https://x.test/mcp', client: { client_id: `client-${s}` }, tokens: { access_token: `access-token-${s}-123456`, token_type: 'Bearer', refresh_token: `refresh-token-${s}-123456` } });
    // 저장소 이름은 사람이 붙인 글이다. 객체의 원형 이름(__proto__)도 보통 열쇠로 다룬다
    const byStorage = JSON.parse(JSON.stringify({ Default: login('a'), 'Team DB': login('b') }).replace('"Team DB"', '"__proto__"')) as Record<string, ReturnType<typeof login>>;
    store.set('vendor', { headers: { 'X-Mine': 'mine-value-123456' }, oauthByStorage: byStorage });
    assert.deepEqual(Object.keys(store.get('vendor')!.oauthByStorage!).sort(), ['Default', '__proto__']);
    assert.deepEqual(store.names().sort(), ['vendor']);
    const values = store.values();
    for (const v of ['access-token-a-123456', 'refresh-token-a-123456', 'access-token-b-123456', 'refresh-token-b-123456', 'mine-value-123456']) assert.ok(values.includes(v), v);
    // 다른 저장소의 로그인으로 넘어가지 않는다. 자기 칸만 읽는다
    const got = store.get('vendor')!.oauthByStorage;
    assert.equal(storageLogin(got, 'Default')?.tokens?.access_token, 'access-token-a-123456');
    assert.equal(storageLogin(got, 'Other'), undefined);
    assert.equal(storageLogin({ Default: login('a') }, '__proto__'), undefined, '물려받은 칸을 로그인으로 읽지 않는다');
    assert.equal(storageLogin({ Default: login('a') }, 'toString'), undefined);
    // 한 저장소만 바꾸고 다른 저장소는 그대로다. 빈 로그인은 지우고 남은 것이 없으면 칸이 없다
    const changed = withStorageLogin({ Default: login('a'), B: login('b') }, 'B', undefined);
    assert.deepEqual(Object.keys(changed!), ['Default']);
    assert.equal(withStorageLogin({ B: login('b') }, 'B', {}), undefined);
    assert.equal(Object.getPrototypeOf(withStorageLogin(undefined, '__proto__', login('c'))!), Object.prototype, '__proto__ 이름이 원형을 바꾸지 않는다');
    // 옛 oauth 칸은 기본 저장소의 것으로 읽는다(파일을 고치지 않는 도구). 다른 저장소의 것이 되지 않는다
    assert.equal(oauthForStorage({ oauth: login('old') }, 'Default', 'Default')?.tokens?.access_token, 'access-token-old-123456');
    assert.equal(oauthForStorage({ oauth: login('old') }, 'Other', 'Default'), undefined);
    assert.equal(oauthForStorage({ oauth: login('old'), oauthByStorage: { Default: login('new') } }, 'Default', 'Default')?.tokens?.access_token, 'access-token-new-123456');
    // 토큰은 연결의 지문과 붙여 둔 연결의 키에 들지 않는다
    const def = { transport: 'http' as const, url: 'https://x.test/mcp' };
    assert.equal(connectionBinding(def, { headers: { A: 'b' }, oauthByStorage: byStorage }), connectionBinding(def, { headers: { A: 'b' } }));
    assert.deepEqual(withoutOAuth({ env: { K: 'v' }, oauth: login('old'), oauthByStorage: { Default: login('a') } }), { env: { K: 'v' } });
    assert.equal(withoutOAuth({ oauthByStorage: { Default: login('a') } }), null);
    // 모양이 틀린 칸은 거절하되 값을 오류 글에 옮기지 않는다
    fs.writeFileSync(store.file, JSON.stringify({ vendor: { oauthByStorage: { Default: { tokens: { access_token: 'leaked-token-0000' } } } } }));
    assert.throws(
      () => store.get('vendor'),
      (e: Error) => /oauthByStorage has the wrong shape/.test(e.message) && !e.message.includes('leaked-token'),
    );
    fs.writeFileSync(store.file, JSON.stringify({ vendor: { oauthByStorage: [] } }));
    assert.throws(() => store.get('vendor'), /oauthByStorage has the wrong shape/);
    assert.deepEqual(new MemorySecretStore({ a: {}, b: { env: { K: 'v' } } }).names(), ['a', 'b']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('link: 알려진 비밀값은 글과 값 안의 모든 곳에서 지운다. 방식 뒤의 토큰도 따로 지우고, 너무 짧은 값은 지우지 않는다', () => {
  const store = new MemorySecretStore({ a: { headers: { Authorization: 'Bearer abcdef123456' } }, b: { env: { SHORT: 'abc' } } });
  const secrets = store.values();
  assert.ok(secrets.includes('Bearer abcdef123456') && secrets.includes('abcdef123456'));
  assert.ok(!secrets.some((s) => s.includes('abc') && s.length < 6) && !secrets.includes(Buffer.from('abc').toString('base64')), '6자보다 짧은 값은 보통 글을 망가뜨리므로 지우지 않고, 그 바꾼 모양도 넣지 않는다');
  assert.equal(redactText('키 Bearer abcdef123456 와 abcdef123456', secrets), '키 [secret] 와 [secret]');
  assert.deepEqual(redactValue({ message: 'x abcdef123456', list: ['abcdef123456'], abcdef123456: 1, n: 3 }, secrets), { message: 'x [secret]', list: ['[secret]'], '[secret]': 1, n: 3 });
  const copy = store.get('a')!;
  copy.headers!.Authorization = '바꿈';
  assert.deepEqual(store.get('a'), { headers: { Authorization: 'Bearer abcdef123456' } }, '돌려준 값을 고쳐도 저장한 값은 그대로다');
});

test('link: 모양이 바뀐 비밀값도 지운다. 주소용 모양, base64 와 base64url(헤더 값 전체와 Bearer 뒤의 토큰), Basic 을 푼 이름:비밀번호와 비밀번호(032 31.10절)', () => {
  const token = 'tok+en/with=sym bols';
  const basic = Buffer.from('aic-user:hunter2-pass!').toString('base64');
  const store = new MemorySecretStore({
    a: { headers: { Authorization: 'Bearer sk/live+key=123' } },
    b: { headers: { Authorization: `Basic ${basic}` } },
    c: { env: { TOKEN: token } },
  });
  const secrets = store.values();
  const b64 = (s: string) => Buffer.from(s).toString('base64');
  const leaks = [
    encodeURIComponent('sk/live+key=123'),
    b64('sk/live+key=123'),
    b64('sk/live+key=123').replace(/=+$/, ''),
    Buffer.from('sk/live+key=123').toString('base64url'),
    b64('Bearer sk/live+key=123'),
    encodeURIComponent('Bearer sk/live+key=123'),
    encodeURIComponent(b64('sk/live+key=123')),
    'aic-user:hunter2-pass!',
    'hunter2-pass!',
    encodeURIComponent('hunter2-pass!'),
    encodeURIComponent(token),
    b64(token),
  ];
  for (const leak of leaks) {
    const out = redactText(`server said: got ${leak} here`, secrets);
    assert.equal(out, 'server said: got [secret] here', `${leak} -> ${out}`);
  }
  // 이름만으로는 비밀이 아니다. 비밀번호와 함께 있을 때만 지운다
  assert.equal(redactText('user aic-user is unknown', secrets), 'user aic-user is unknown');
  // 너무 짧은 토큰은 그 글도 바꾼 모양도 넣지 않는다. 헤더 값 전체는 넣는다
  const short = secretForms('Bearer abc');
  assert.ok(short.includes('Bearer abc'));
  for (const f of ['abc', b64('abc'), Buffer.from('abc').toString('base64url'), encodeURIComponent('abc')]) assert.ok(!short.includes(f), f);
});

test('link: 연결 주소의 물음표 뒤 값은 8자 이상만, 글에서만 지운다. 짧은 값과 식별자 낱말 하나는 그대로 두어 오류 글과 기록이 쓸모없어지지 않는다(032 31.10절)', () => {
  const def = { transport: 'http' as const, url: 'https://vendor.test/mcp?project=ab&key=sk-live-12345678&space=novel+2026&enc=a%2Fb%3Dc%26d1234' };
  const words = urlSecretValues(def);
  assert.ok(words.includes('sk-live-12345678'));
  assert.ok(words.includes('novel 2026') && words.includes('novel+2026'), '푼 값과 주소에 적힌 그대로의 모양');
  assert.ok(words.includes('a/b=c&d1234') && words.includes('a%2Fb%3Dc%26d1234'));
  assert.ok(!words.includes('ab'), '8자보다 짧은 값(project=ab)은 넣지 않는다');
  assert.deepEqual(urlSecretValues({ transport: 'stdio', command: 'node', args: [] }), []);
  assert.deepEqual(urlSecretValues({ transport: 'http', url: 'https://vendor.test/mcp' }), []);

  const hidden = { secrets: [] as string[], words };
  // 오류 글: 키만 지우고 나머지 뜻은 남는다
  assert.equal(
    redactText('request to https://vendor.test/mcp?project=ab&key=sk-live-12345678 failed: project ab has no key', hidden),
    'request to https://vendor.test/mcp?project=ab&key=[secret] failed: project ab has no key',
  );
  assert.equal(redactText('space novel 2026 is read only', hidden), 'space [secret] is read only');
  // 식별자 낱말 하나(외부 id, 버전, 링크)는 그대로 둔다. 제조사의 id 가 그 값을 담아도 표현을 잃지 않는다
  assert.equal(redactText('frame-sk-live-12345678-1', hidden), 'frame-sk-live-12345678-1');
  assert.deepEqual(redactValue({ representation: { externalId: 'r-sk-live-12345678', link: 'https://vendor.test/r?key=sk-live-12345678' }, message: 'bad key sk-live-12345678' }, hidden), {
    representation: { externalId: 'r-sk-live-12345678', link: 'https://vendor.test/r?key=sk-live-12345678' },
    message: 'bad key [secret]',
  });
  // 인증 정보의 비밀값은 낱말 하나 안에서도 지운다
  assert.equal(redactText('r-secret-abcdef', { secrets: ['secret-abcdef'], words }), 'r-[secret]');
});

test('link: 연결 정의의 paidCallsPerHour(032 31.10절). 0 에서 10000 까지의 정수이고, 빼면 20 이며, 연결의 지문과 붙여 둔 연결의 키에 들지 않는다', () => {
  const defs = parseConnections(
    JSON.stringify({ a: { transport: 'http', url: 'https://x.test/mcp', paidCallsPerHour: 5 }, b: { transport: 'stdio', command: 'node', paidCallsPerHour: 0 }, c: { transport: 'http', url: 'https://x.test/mcp' } }),
  );
  assert.equal(paidCallLimit(defs.get('a')!), 5);
  assert.equal(paidCallLimit(defs.get('b')!), 0);
  assert.equal(paidCallLimit(defs.get('c')!), DEFAULT_PAID_CALLS_PER_HOUR);
  assert.equal(DEFAULT_PAID_CALLS_PER_HOUR, 20);
  for (const v of [-1, 1.5, '3', 10_001, null]) {
    assert.throws(() => parseConnections(JSON.stringify({ a: { transport: 'http', url: 'https://x.test', paidCallsPerHour: v } })), /paidCallsPerHour/, String(v));
  }
  assert.deepEqual(callDef(defs.get('a')!), { transport: 'http', url: 'https://x.test/mcp' });
  assert.equal(connectionBinding(defs.get('a')!, null), connectionBinding(defs.get('c')!, null), '한도를 바꿔도 연결이 바뀐 것이 아니다');
});

test('link: 연결 정의 파일에 HTTP 연결 더하기(032 44.3절 1번). 다른 항목의 값은 그대로이고, 같은 이름과 잘못된 파일은 쓰지 않고 던진다. 메시지 표는 messages/<이름>.json 으로 둔다', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'connections.json');
    const book = new FileConnectionBook(file);
    // 파일이 없으면 만든다
    book.add('first', { url: 'https://first.test/mcp' });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { first: { transport: 'http', url: 'https://first.test/mcp' } });
    const mine = { md: { transport: 'stdio', command: 'node', args: ['x.js'], env: { MODE: 'a' } } };
    fs.writeFileSync(file, JSON.stringify(mine));
    const table = Buffer.from('{"format":"aic-link-messages/1","version":"1.0.0","messages":{}}');
    book.add('vendor', { url: 'https://v.test/mcp?project=p1', title: '도구' }, table);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ...mine, vendor: { transport: 'http', url: 'https://v.test/mcp?project=p1', title: '도구', messages: 'messages/vendor.json' } });
    assert.ok(fs.readFileSync(path.join(dir, 'messages', 'vendor.json')).equals(table));
    assert.equal(book.all().get('vendor')?.transport, 'http');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['connections.json', 'messages'], '임시 파일이 남지 않는다');
    // 같은 이름은 덮지 않는다
    const before = fs.readFileSync(file, 'utf8');
    assert.throws(() => book.add('md', { url: 'https://other.test/mcp' }), ConnectionNameTakenError);
    // 메시지 표 자리에 다른 내용이 있으면 덮지 않는다
    fs.writeFileSync(path.join(dir, 'messages', 'third.json'), '{}');
    assert.throws(() => book.add('third', { url: 'https://third.test/mcp' }, table), ConnectionNameTakenError);
    assert.equal(fs.readFileSync(path.join(dir, 'messages', 'third.json'), 'utf8'), '{}');
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    // 잘못된 파일은 쓰지 않는다
    fs.writeFileSync(file, '{ "md": ');
    assert.throws(() => book.add('fourth', { url: 'https://fourth.test/mcp' }), ConnectionsFileError);
    assert.equal(fs.readFileSync(file, 'utf8'), '{ "md": ');
    // 이름 모양이 아니면 던진다
    assert.throws(() => new FileConnectionBook(path.join(dir, 'other.json')).add('../x', { url: 'https://x.test' }), ConnectionsFileError);
    // 정해진 정의(시험)는 더하지 못한다
    assert.equal(fixedConnections().add, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
