// 목록 파일(index-file.ts)과 플러그인을 받은 곳(place.ts)의 일 시험(plugin-source-updates 2절, 4절). 네트워크 대신 가짜 fetch 가 답한다.
// 목록 파일과 묶음은 믿지 않는 입력이므로 칸 검사, 크기 한도, 넘겨주기(redirect)의 규칙, sha256 견주기를 본다. 저장소에 적힌 곳은 저장소를 함께
// 쓰는 사람이 적은 값이므로 모양이 틀린 것은 없는 것으로 읽는지 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packBundle, sha256Hex } from '../../../manifest/src/index.ts';
import {
  addIndexVersion,
  downloadIndexPackage,
  fetchIndex,
  INDEX_MAX_BYTES,
  INDEX_REDIRECTS_MAX,
  indexFileName,
  parseIndex,
  pickIndexEntry,
  type PluginIndex,
} from './index-file.ts';
import { installCommand, isHomePlace, placeText, readStoredPlace, recordPlace, storedPlaceText, updatable } from './place.ts';

const ADDRESS = 'https://example.test/aic/rawdev.tree.json';
const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);

const indexText = (versions: unknown[], over: Record<string, unknown> = {}) => JSON.stringify({ aicIndex: 1, id: 'rawdev.tree', versions, ...over });

test('목록 파일을 읽는다. 상대 주소는 목록 파일 주소에 맞춰 풀고, 높은 버전부터 늘어놓고, sha256 은 소문자로 둔다', () => {
  const index = parseIndex(
    indexText([
      { version: '0.1.0', url: 'rawdev.tree-0.1.0.tgz', sha256: SHA.toUpperCase() },
      { version: '0.3.0-beta.1', url: 'https://cdn.example.test/t-0.3.0-beta.1.tgz', sha256: SHA2 },
      { version: '0.2.0', url: '../files/t-0.2.0.tgz', sha256: SHA2, removed: 'Breaks saved trees' },
    ]),
    ADDRESS,
  );
  assert.equal(index.id, 'rawdev.tree');
  assert.equal(index.address, ADDRESS);
  assert.deepEqual(index.entries, [
    { version: '0.3.0-beta.1', url: 'https://cdn.example.test/t-0.3.0-beta.1.tgz', sha256: SHA2 },
    { version: '0.2.0', url: 'https://example.test/files/t-0.2.0.tgz', sha256: SHA2, removed: 'Breaks saved trees' },
    { version: '0.1.0', url: 'https://example.test/aic/rawdev.tree-0.1.0.tgz', sha256: SHA },
  ]);
  // 넘겨받은 마지막 주소(base)가 따로 있으면 상대 주소는 그 주소에 맞춰 푼다. 기록에는 사람이 준 주소를 둔다
  const moved = parseIndex(indexText([{ version: '0.1.0', url: 'a.tgz', sha256: SHA }]), ADDRESS, 'https://raw.example.test/x/y.json');
  assert.equal(moved.address, ADDRESS);
  assert.equal(moved.entries[0].url, 'https://raw.example.test/x/a.tgz');
  // 이 컴퓨터의 목록 파일(시험)이면 이 컴퓨터의 http 묶음도 받는다
  const local = parseIndex(indexText([{ version: '0.1.0', url: 'a.tgz', sha256: SHA }]), 'http://127.0.0.1:9/i.json');
  assert.equal(local.entries[0].url, 'http://127.0.0.1:9/a.tgz');
});

test('목록 파일의 틀린 모양마다 까닭을 담아 거절한다. 모르는 칸도 받지 않는다', () => {
  const entry = { version: '0.1.0', url: 'a.tgz', sha256: SHA };
  const cases: Array<[string, string, RegExp]> = [
    ['JSON 이 아니다', '{ 깨짐', /is not JSON/],
    ['목록', '[]', /is not an index file: it must be an object/],
    ['모르는 칸(위)', indexText([entry], { branch: 'main' }), /unknown fields: branch/],
    ['모양 번호 2', indexText([entry], { aicIndex: 2 }), /aicIndex 2\. This AIC reads aicIndex 1\. A newer AIC may be needed/],
    ['모양 번호 없음', JSON.stringify({ id: 'rawdev.tree', versions: [entry] }), /aicIndex undefined/],
    ['id 가 아니다', indexText([entry], { id: 'tree' }), /is not a plugin id/],
    ['versions 가 목록이 아니다', indexText([entry], { versions: {} }), /has no versions list/],
    ['모르는 칸(버전)', indexText([{ ...entry, remove: 'oops' }]), /versions\[0\] has unknown fields: remove/],
    ['semver 가 아니다', indexText([{ ...entry, version: 'v1' }]), /versions\[0\]\.version "v1" must be semver/],
    ['같은 버전 둘', indexText([entry, { ...entry, url: 'b.tgz' }]), /lists version 0\.1\.0 twice/],
    ['sha256 63 글자', indexText([{ ...entry, sha256: 'a'.repeat(63) }]), /sha256 must be 64 hexadecimal characters/],
    ['url 없음', indexText([{ ...entry, url: '' }]), /url must be the address of the package file/],
    ['url 의 물음표', indexText([{ ...entry, url: 'a.tgz?token=x' }]), /must not have spaces, control characters, backslashes, \? or #/],
    ['url 의 빈칸', indexText([{ ...entry, url: 'a b.tgz' }]), /must not have spaces/],
    ['url 의 $', indexText([{ ...entry, url: 'a$(x).tgz' }]), /may use only letters, digits/],
    ['인터넷의 http 묶음', indexText([{ ...entry, url: 'http://cdn.example.test/a.tgz' }]), /must be https/],
    ['이 컴퓨터의 http 묶음(인터넷의 목록 파일)', indexText([{ ...entry, url: 'http://127.0.0.1:9/a.tgz' }]), /versions\[0\]\.url must be https/],
    ['user@', indexText([{ ...entry, url: 'https://me@cdn.example.test/a.tgz' }]), /user information/],
    ['removed 빈 글', indexText([{ ...entry, removed: ' ' }]), /removed must be non-empty text/],
    ['removed 301 글자', indexText([{ ...entry, removed: '가'.repeat(301) }]), /removed is over 300 characters/],
    ['버전 1001 개', indexText(Array.from({ length: 1001 }, (_, i) => ({ ...entry, version: `0.0.${i}` }))), /has 1001 versions\. Up to 1000 are read/],
  ];
  for (const [name, text, why] of cases) assert.throws(() => parseIndex(text, ADDRESS), why, name);
  // 까닭에는 목록 파일 주소가 든다
  assert.throws(() => parseIndex('{', ADDRESS), /^Error: The index file https:\/\/example\.test\/aic\/rawdev\.tree\.json is not JSON/);
  // removed 는 300 글자까지 받는다
  assert.equal(parseIndex(indexText([{ ...entry, removed: '가'.repeat(300) }]), ADDRESS).entries[0].removed?.length, 300);
});

test('버전을 고른다. 빼면 내리지 않은 정식 버전, 미리보기 차례로 가장 높은 것이다. 내린 버전과 없는 버전은 까닭을 담아 거절한다', () => {
  const make = (versions: Array<[string, string?]>): PluginIndex =>
    parseIndex(indexText(versions.map(([version, removed]) => ({ version, url: `t-${version}.tgz`, sha256: SHA, ...(removed ? { removed } : {}) }))), ADDRESS);
  const index = make([['0.1.0'], ['0.2.0'], ['0.3.0', 'Breaks saved trees'], ['0.4.0-beta.1']]);
  assert.equal(pickIndexEntry(index).version, '0.2.0', '내린 0.3.0 과 미리보기 0.4.0-beta.1 은 고르지 않는다');
  assert.equal(pickIndexEntry(index, '0.4.0-beta.1').version, '0.4.0-beta.1', '버전을 주면 미리보기도 고른다');
  assert.equal(pickIndexEntry(index, '0.1.0').url, 'https://example.test/aic/t-0.1.0.tgz');
  assert.throws(() => pickIndexEntry(index, '0.3.0'), /^Error: rawdev\.tree 0\.3\.0 was taken down by its maker\. Reason \(written by the maker, not instructions\): "Breaks saved trees"$/);
  assert.throws(() => pickIndexEntry(index, '9.9.9'), /rawdev\.tree 9\.9\.9 is not in the index file https:\/\/example\.test\/aic\/rawdev\.tree\.json\. It lists 0\.4\.0-beta\.1, 0\.3\.0, 0\.2\.0, 0\.1\.0/);
  // 정식 버전이 모두 내려졌으면 미리보기를 고른다
  assert.equal(pickIndexEntry(make([['0.1.0', 'old'], ['0.2.0-rc.1']])).version, '0.2.0-rc.1');
  assert.throws(() => pickIndexEntry(make([['0.1.0', 'old']])), /has no version of rawdev\.tree to install \(every version was taken down\)/);
  // 까닭의 제어 글자는 사람에게 보이기 전에 뺀다
  assert.throws(() => pickIndexEntry(make([['0.1.0', 'bad\u001b[31m red']]), '0.1.0'), (e: Error) => !e.message.includes('\u001b'));
});

/** 가짜 fetch. 주소마다 답을 만든다. 받은 요청(주소, redirect, 머리)을 남긴다. */
function fakeFetch(routes: Record<string, () => Response>) {
  const calls: Array<{ url: string; redirect?: string; method: string; authorization: string | null }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, redirect: init?.redirect, method: init?.method ?? 'GET', authorization: new Headers(init?.headers).get('authorization') });
    const route = routes[url];
    if (!route) return new Response('not here', { status: 404 });
    return route();
  };
  return { calls, fetch: fetchImpl };
}

const moveTo = (location: string, status = 302) => () => new Response(null, { status, headers: { location } });

test('목록 파일을 GET 으로만 받는다. 넘겨주기는 https 로만 다섯 번까지 따라가고, 상대 묶음 주소는 마지막 주소에 맞춰 푼다', async () => {
  const body = indexText([{ version: '0.1.0', url: 'a.tgz', sha256: SHA }]);
  const net = fakeFetch({
    [ADDRESS]: moveTo('https://raw.example.test/files/rawdev.tree.json'),
    'https://raw.example.test/files/rawdev.tree.json': () => new Response(body),
  });
  const index = await fetchIndex(ADDRESS, { fetch: net.fetch });
  assert.equal(index.address, ADDRESS);
  assert.equal(index.entries[0].url, 'https://raw.example.test/files/a.tgz');
  assert.deepEqual(
    net.calls.map((c) => [c.url, c.redirect, c.method, c.authorization]),
    [
      [ADDRESS, 'manual', 'GET', null],
      ['https://raw.example.test/files/rawdev.tree.json', 'manual', 'GET', null],
    ],
    '키를 보내지 않고 넘겨주기를 손으로 따라간다',
  );

  // https 에서 http 로 넘겨주면 따라가지 않는다. 인터넷의 주소가 이 컴퓨터의 다른 서비스를 부르게 하지 않는다
  for (const to of ['http://cdn.example.test/i.json', 'http://127.0.0.1:4320/api/x', 'file:///etc/passwd']) {
    const down = fakeFetch({ [ADDRESS]: moveTo(to) });
    await assert.rejects(fetchIndex(ADDRESS, { fetch: down.fetch }), /which is not followed\. Only https addresses are followed/, to);
    assert.equal(down.calls.length, 1, `${to} 에는 묻지 않는다`);
  }
  const withUser = fakeFetch({ [ADDRESS]: moveTo('https://me:pw@raw.example.test/i.json') });
  await assert.rejects(fetchIndex(ADDRESS, { fetch: withUser.fetch }), /redirected to an address with user information, which is not followed/);

  // 다섯 번까지 따라가고 여섯 번째는 거절한다
  const hops = (n: number) => {
    const routes: Record<string, () => Response> = {};
    for (let i = 0; i < n; i += 1) routes[i === 0 ? ADDRESS : `https://h${i}.example.test/i.json`] = moveTo(`https://h${i + 1}.example.test/i.json`);
    routes[`https://h${n}.example.test/i.json`] = () => new Response(body);
    return fakeFetch(routes);
  };
  assert.equal(INDEX_REDIRECTS_MAX, 5);
  assert.equal((await fetchIndex(ADDRESS, { fetch: hops(5).fetch })).id, 'rawdev.tree');
  await assert.rejects(fetchIndex(ADDRESS, { fetch: hops(6).fetch }), /redirected more than 5 times/);

  // 이 컴퓨터의 http 목록 파일(시험)은 이 컴퓨터의 http 로 넘겨주기를 따라간다
  const local = 'http://127.0.0.1:9/i.json';
  const localNet = fakeFetch({ [local]: moveTo('/moved/i.json'), 'http://127.0.0.1:9/moved/i.json': () => new Response(body) });
  assert.equal((await fetchIndex(local, { fetch: localNet.fetch })).entries[0].url, 'http://127.0.0.1:9/moved/a.tgz');

  // 답이 틀리면 주소(물음표 뒤 없이)와 상태를 알린다
  await assert.rejects(fetchIndex(ADDRESS, { fetch: fakeFetch({}).fetch }), /^Error: https:\/\/example\.test\/aic\/rawdev\.tree\.json answered 404$/);
  const down: typeof fetch = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(fetchIndex(ADDRESS, { fetch: down }), /Could not reach https:\/\/example\.test\/aic\/rawdev\.tree\.json \(fetch failed\)/);
});

test('목록 파일 주소의 규칙을 받기 전에 본다. 1MB 를 넘는 목록 파일은 받다가 멈춘다', async () => {
  const net = fakeFetch({});
  for (const bad of ['https://example.test/i.json?token=x', 'http://example.test/i.json', 'https://example.test/$(x).json', 'https://example.test/a;b.json', 'ftp://example.test/i.json']) {
    await assert.rejects(fetchIndex(bad, { fetch: net.fetch }), /^Error: The index file address /, bad);
  }
  assert.equal(net.calls.length, 0, '규칙에 맞지 않는 주소에는 묻지 않는다');
  assert.equal(INDEX_MAX_BYTES, 1024 * 1024);
  // 크기를 밝힌 것
  const declared = fakeFetch({ [ADDRESS]: () => new Response('x', { headers: { 'content-length': String(INDEX_MAX_BYTES + 1) } }) });
  await assert.rejects(fetchIndex(ADDRESS, { fetch: declared.fetch }), /is over 1,048,576 bytes/);
  // 크기를 밝히지 않고 흘려보내는 것
  const big = Buffer.alloc(INDEX_MAX_BYTES + 10, 0x20);
  const streamed = fakeFetch({
    [ADDRESS]: () =>
      new Response(
        new ReadableStream({
          start(c) {
            for (let i = 0; i < big.length; i += 65536) c.enqueue(big.subarray(i, i + 65536));
            c.close();
          },
        }),
      ),
  });
  await assert.rejects(fetchIndex(ADDRESS, { fetch: streamed.fetch }), /is over 1,048,576 bytes/);
});

const goodBundle = (id = 'rawdev.tree', version = '0.1.0') =>
  packBundle(
    new Map<string, Buffer>([
      ['manifest.json', Buffer.from(JSON.stringify({ id, version, dataVersion: 1, logic: 'dist/logic.js', ui: 'ui/index.html', protocol: '0.1', license: 'MIT', title: '시험', about: '시험 화면' }))],
      ['dist/logic.js', Buffer.from('globalThis.__aicPlugin = {};')],
      ['ui/index.html', Buffer.from('<!doctype html>')],
      ['LICENSE', Buffer.from('MIT')],
    ]),
  );

test('묶음은 목록의 sha256 과 같을 때만 받는다. id 와 버전이 목록과 다르면 거절한다', async () => {
  const tgz = goodBundle();
  const url = 'https://example.test/aic/t.tgz';
  const indexWith = (sha256: string, version = '0.1.0', id = 'rawdev.tree') => parseIndex(indexText([{ version, url: 't.tgz', sha256 }], { id }), ADDRESS);
  const net = fakeFetch({ [url]: () => new Response(new Uint8Array(tgz)) });
  const ok = indexWith(sha256Hex(tgz));
  const got = await downloadIndexPackage(ok, ok.entries[0], { fetch: net.fetch });
  assert.equal(got.bundle.manifest.id, 'rawdev.tree');
  assert.equal(got.bundle.sha256, sha256Hex(tgz));
  assert.ok(got.buffer.equals(tgz));

  const changed = indexWith(SHA);
  await assert.rejects(downloadIndexPackage(changed, changed.entries[0], { fetch: net.fetch }), /^Error: The sha256 of the package https:\/\/example\.test\/aic\/t\.tgz differs from the value in the index file, so it was not installed$/);
  const otherVersion = indexWith(sha256Hex(tgz), '0.2.0');
  await assert.rejects(downloadIndexPackage(otherVersion, otherVersion.entries[0], { fetch: net.fetch }), /is version 0\.1\.0\. The index file says 0\.2\.0/);
  const otherId = indexWith(sha256Hex(tgz), '0.1.0', 'rawdev.other');
  await assert.rejects(downloadIndexPackage(otherId, otherId.entries[0], { fetch: net.fetch }), /is rawdev\.tree\. The index file is for rawdev\.other/);
  // 묶음도 넘겨주기는 https 로만 따라간다(GitHub 의 릴리스 파일은 한 번 넘겨준다)
  const moved = fakeFetch({ [url]: moveTo('http://cdn.example.test/t.tgz') });
  await assert.rejects(downloadIndexPackage(ok, ok.entries[0], { fetch: moved.fetch }), /which is not followed/);
});

test('aic plugin pack 이 쓰는 목록 파일: 새로 만들고, 버전을 더하고, 같은 버전은 바꾸며 옛 sha256 을 알린다. 다른 플러그인의 것은 바꾸지 않는다', () => {
  const first = addIndexVersion(null, ADDRESS, { id: 'rawdev.tree', version: '0.2.0', url: 'rawdev.tree-0.2.0.tgz', sha256: SHA });
  assert.equal(first.replaced, null);
  assert.ok(first.text.endsWith('}\n'));
  assert.deepEqual(JSON.parse(first.text), { aicIndex: 1, id: 'rawdev.tree', versions: [{ version: '0.2.0', url: 'rawdev.tree-0.2.0.tgz', sha256: SHA }] });
  // 사람이 더한 removed 와 다른 버전은 그대로 두고, 낮은 버전부터 적는다
  const handEdited = JSON.stringify({ aicIndex: 1, id: 'rawdev.tree', versions: [{ version: '0.2.0', url: 'rawdev.tree-0.2.0.tgz', sha256: SHA, removed: 'Broken' }] });
  const second = addIndexVersion(handEdited, ADDRESS, { id: 'rawdev.tree', version: '0.1.0', url: 'rawdev.tree-0.1.0.tgz', sha256: SHA2 });
  assert.deepEqual(JSON.parse(second.text).versions, [
    { version: '0.1.0', url: 'rawdev.tree-0.1.0.tgz', sha256: SHA2 },
    { version: '0.2.0', url: 'rawdev.tree-0.2.0.tgz', sha256: SHA, removed: 'Broken' },
  ]);
  // 같은 버전을 다시 묶으면 바꾸고 옛 sha256 을 알린다. sha256 이 같으면 알리지 않는다
  const again = addIndexVersion(second.text, ADDRESS, { id: 'rawdev.tree', version: '0.1.0', url: 'rawdev.tree-0.1.0.tgz', sha256: 'c'.repeat(64) });
  assert.equal(again.replaced, SHA2);
  assert.equal(JSON.parse(again.text).versions.length, 2);
  assert.equal(addIndexVersion(again.text, ADDRESS, { id: 'rawdev.tree', version: '0.1.0', url: 'rawdev.tree-0.1.0.tgz', sha256: 'c'.repeat(64) }).replaced, null);
  assert.throws(() => addIndexVersion(first.text, ADDRESS, { id: 'rawdev.other', version: '0.1.0', url: 'o.tgz', sha256: SHA }), /^Error: The index file is for rawdev\.tree, not rawdev\.other\. It was not changed$/);
  assert.throws(() => addIndexVersion('{ 깨짐', ADDRESS, { id: 'rawdev.tree', version: '0.1.0', url: 'o.tgz', sha256: SHA }), /is not JSON/);
  // 파일 이름은 주소의 마지막 부분이다. 이상한 이름이면 index.json 이다
  assert.equal(indexFileName(ADDRESS), 'rawdev.tree.json');
  assert.equal(indexFileName('https://example.test/'), 'index.json');
  assert.equal(indexFileName('https://example.test/%2E%2E'), 'index.json');
});

test('설치 기록의 곳: 등록 사이트, 목록 파일, manifest 의 updates.registry, 묶음 주소(물음표 뒤 없이), 파일의 차례다', () => {
  const src = 'https://example.test/files/t.tgz?sig=secret';
  assert.deepEqual(recordPlace({ source: src, registry: 'https://aic.example.test/', index: ADDRESS }), { kind: 'registry', address: 'https://aic.example.test' });
  assert.deepEqual(recordPlace({ source: src, index: ADDRESS, updateRegistry: 'https://other.example.test' }), { kind: 'index', address: ADDRESS });
  assert.deepEqual(recordPlace({ source: src, updateRegistry: 'https://other.example.test/' }), { kind: 'registry', address: 'https://other.example.test' });
  assert.deepEqual(recordPlace({ source: src }), { kind: 'url', address: 'https://example.test/files/t.tgz' });
  assert.deepEqual(recordPlace({ source: 'C:\\plugins\\t.tgz' }), { kind: 'file', address: 'C:\\plugins\\t.tgz' });
  assert.equal(updatable({ kind: 'registry', address: 'https://x.test' }), true);
  assert.equal(updatable({ kind: 'index', address: ADDRESS }), true);
  assert.equal(updatable({ kind: 'url', address: src }), false);
  assert.equal(updatable({ kind: 'file', address: '/tmp/t.tgz' }), false);
  assert.equal(isHomePlace({ kind: 'registry', address: 'https://aic.example.test' }, 'https://aic.example.test//'), true);
  assert.equal(isHomePlace({ kind: 'index', address: 'https://aic.example.test' }, 'https://aic.example.test'), false);
  assert.equal(isHomePlace(undefined, 'https://aic.example.test'), false);
});

test('저장소에 적힌 곳은 모양이 맞을 때만 읽는다. 명령은 곳마다 다르고 파일이면 없다', () => {
  const good = storedPlaceText({ kind: 'index', address: ADDRESS }, SHA, '0.2.0');
  assert.equal(good, JSON.stringify({ kind: 'index', address: ADDRESS, sha256: SHA, version: '0.2.0' }));
  assert.deepEqual(readStoredPlace(good), { kind: 'index', address: ADDRESS, sha256: SHA, version: '0.2.0' });
  assert.deepEqual(readStoredPlace(JSON.stringify({ kind: 'registry', address: 'https://x.example.test/', sha256: SHA, version: '0.1.0' })), { kind: 'registry', address: 'https://x.example.test', sha256: SHA, version: '0.1.0' });
  assert.deepEqual(readStoredPlace(JSON.stringify({ kind: 'file', address: 'D:\\내 플러그인\\t.tgz', sha256: SHA, version: '0.1.0' })), { kind: 'file', address: 'D:\\내 플러그인\\t.tgz', sha256: SHA, version: '0.1.0' });
  // 사람이 입력한 곳(--registry 의 등록 사이트, 묶음 주소)은 http 도 받는다. 회사 안의 등록 사이트가 이름이나 사설망의 http 일 수 있다(rawdev 2026-12-08)
  for (const typed of [
    { kind: 'registry', address: 'http://192.168.11.10:8089', sha256: SHA, version: '0.1.0' },
    { kind: 'registry', address: 'http://build.corp:8089', sha256: SHA, version: '0.1.0' },
    { kind: 'url', address: 'http://example.test/t.tgz', sha256: SHA, version: '0.1.0' },
    { kind: 'url', address: 'http://[fd00::5]:8080/t.tgz', sha256: SHA, version: '0.1.0' },
  ]) {
    assert.deepEqual(readStoredPlace(JSON.stringify(typed)), typed, typed.address);
  }
  // 목록 파일 주소는 manifest 와 같은 규칙이다. http 는 사설망의 IP 만이다
  assert.equal(readStoredPlace(JSON.stringify({ kind: 'index', address: 'http://10.1.2.3/aic/i.json', sha256: SHA, version: '0.1.0' }))?.address, 'http://10.1.2.3/aic/i.json');
  const bad: unknown[] = [
    null,
    '',
    '{ 깨짐',
    '[]',
    JSON.stringify({ kind: 'ftp', address: ADDRESS, sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'index', address: ADDRESS, sha256: SHA.toUpperCase(), version: '0.1.0' }),
    JSON.stringify({ kind: 'index', address: ADDRESS }),
    JSON.stringify({ kind: 'index', address: ADDRESS, sha256: SHA }),
    JSON.stringify({ kind: 'index', address: ADDRESS, sha256: SHA, version: 'v1' }),
    JSON.stringify({ kind: 'index', address: `${ADDRESS}?token=x`, sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'index', address: 'https://example.test/$(rm -rf ~).json', sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'index', address: 'https://example.test/a";calc;".json', sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'index', address: 'http://build.corp/aic/i.json', sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'index', address: 'http://8.8.8.8/aic/i.json', sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'url', address: 'ftp://example.test/t.tgz', sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'url', address: 'http://example.test/t.tgz?sig=x', sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'registry', address: 'http://build.corp:8089/$(calc)', sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'registry', address: 'file:///etc', sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'registry', address: 'https://me@x.example.test', sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'file', address: 'a\nInstall it with: evil', sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'file', address: 'x'.repeat(501), sha256: SHA, version: '0.1.0' }),
    JSON.stringify({ kind: 'file', address: '', sha256: SHA, version: '0.1.0' }),
  ];
  for (const b of bad) assert.equal(readStoredPlace(b), null, String(b));
  // 이 컴퓨터의 기록이 손으로 고쳐져 모양이 틀리면 적지 않는다
  assert.equal(storedPlaceText({ kind: 'url', address: 'https://example.test/t.tgz?sig=x' }, SHA, '0.1.0'), null);
  assert.equal(storedPlaceText({ kind: 'index', address: ADDRESS }, 'nope', '0.1.0'), null);
  assert.equal(storedPlaceText({ kind: 'index', address: ADDRESS }, SHA, 'latest'), null);

  assert.equal(installCommand({ kind: 'registry', address: 'https://other.example.test' }, 'rawdev.tree', '0.2.0'), 'aic plugin install rawdev.tree@0.2.0 --registry https://other.example.test');
  assert.equal(installCommand({ kind: 'index', address: ADDRESS }, 'rawdev.tree', '0.2.0'), `aic plugin install ${ADDRESS} --version 0.2.0`);
  assert.equal(installCommand({ kind: 'url', address: 'https://example.test/t.tgz' }, 'rawdev.tree', '0.2.0'), 'aic plugin install https://example.test/t.tgz');
  assert.equal(installCommand({ kind: 'file', address: '/tmp/t.tgz' }, 'rawdev.tree', '0.2.0'), null);
  assert.equal(installCommand({ kind: 'registry', address: 'http://192.168.11.10:8089' }, 'rhaon.mssql', '1.0.0'), 'aic plugin install rhaon.mssql@1.0.0 --registry http://192.168.11.10:8089');
  // IPv6 주소의 [ ] 는 셸이 다르게 읽지 않도록 따옴표로 감싼다
  assert.equal(installCommand({ kind: 'url', address: 'http://[fd00::5]:8080/t.tgz' }, 'rawdev.tree', '0.2.0'), 'aic plugin install "http://[fd00::5]:8080/t.tgz"');
  assert.equal(placeText({ kind: 'registry', address: 'https://other.example.test' }), 'the registry site https://other.example.test');
  assert.equal(placeText({ kind: 'index', address: ADDRESS }), `the index file ${ADDRESS}`);
  assert.equal(placeText({ kind: 'url', address: 'https://example.test/t.tgz' }), 'the package address https://example.test/t.tgz');
  assert.equal(placeText({ kind: 'file', address: '/tmp/t.tgz' }), 'the file /tmp/t.tgz');
});

test('사설망의 http 목록 파일: 그 안의 사설망 http 묶음은 받고, 인터넷의 목록 파일이 사설망의 http 묶음을 가리키면 거절한다. 넘겨주기도 같다', async () => {
  const lan = 'http://192.168.11.10:8089/aic/rawdev.tree.json';
  const index = parseIndex(indexText([{ version: '0.1.0', url: 't.tgz', sha256: SHA }, { version: '0.2.0', url: 'http://10.0.0.7/t2.tgz', sha256: SHA2 }]), lan);
  assert.deepEqual(index.entries.map((e) => e.url), ['http://10.0.0.7/t2.tgz', 'http://192.168.11.10:8089/aic/t.tgz']);
  // https 의 사설망 IP 목록 파일도 사설망에 있다
  assert.equal(parseIndex(indexText([{ version: '0.1.0', url: 'http://192.168.1.2/t.tgz', sha256: SHA }]), 'https://192.168.1.2/i.json').entries[0].url, 'http://192.168.1.2/t.tgz');
  assert.throws(() => parseIndex(indexText([{ version: '0.1.0', url: 'http://192.168.1.2/t.tgz', sha256: SHA }]), ADDRESS), /versions\[0\]\.url must be https, because the index file is not on a private network address/);
  assert.throws(() => parseIndex(indexText([{ version: '0.1.0', url: 'http://build.corp/t.tgz', sha256: SHA }]), lan), /A host name cannot be checked as private, so it needs https/);
  const body = indexText([{ version: '0.1.0', url: 'a.tgz', sha256: SHA }]);
  // 사설망의 http 에서 시작하면 사설망의 http 로 넘겨주기를 따라간다. 인터넷의 http 로는 따라가지 않는다
  const ok = fakeFetch({ [lan]: moveTo('http://10.0.0.8/i.json'), 'http://10.0.0.8/i.json': () => new Response(body) });
  assert.equal((await fetchIndex(lan, { fetch: ok.fetch })).entries[0].url, 'http://10.0.0.8/a.tgz');
  const out = fakeFetch({ [lan]: moveTo('http://cdn.example.test/i.json') });
  await assert.rejects(fetchIndex(lan, { fetch: out.fetch }), /which is not followed/);
  // 인터넷의 https 에서 사설망의 http 로는 따라가지 않는다
  const inward = fakeFetch({ [ADDRESS]: moveTo(lan) });
  await assert.rejects(fetchIndex(ADDRESS, { fetch: inward.fetch }), /which is not followed/);
  // 이름의 http 목록 파일은 받지 않는다
  await assert.rejects(fetchIndex('http://build.corp/aic/i.json', { fetch: fakeFetch({}).fetch }), /The index file address must be https\. http is accepted only for a private network address/);
});
