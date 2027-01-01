// aicommunicator-plugin-check 시험(036 11절 ㄱ, ㄴ). 지금의 manifest 넷이 지나가고, 틀린 모양마다 까닭이 나오며, 묶음을 만들고 풀어 같은 파일이 나온다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  aicAccepts,
  AI_SERVER_ARG_CHARS,
  AI_SERVER_ARGS_MAX,
  AI_SERVER_COMMANDS,
  AI_SERVER_TOOLS_MAX,
  BUNDLE_MAX_BYTES,
  BUNDLE_MAX_FILES,
  BundleError,
  bundleNotices,
  bundlePathAllowed,
  canonicalState,
  checkBundleForRegistry,
  checkForRegistry,
  checkManifest,
  checkSample,
  checkState,
  CONNECT_URL_MAX,
  connectFilesProblem,
  connectMessageFiles,
  connectUrlProblem,
  placeUrlProblem,
  ICON_MAX_BYTES,
  MESSAGE_TABLE_FORMAT,
  iconFileProblem,
  iconProblem,
  isIconPath,
  compareVersions,
  isRange,
  MANUAL_MAX_CHARS,
  MAX_SAMPLES,
  packBundle,
  parseManual,
  parseSample,
  protocolAccepts,
  PROTOCOL_VERSION,
  readBundle,
  SAMPLE_MAX_CHARS,
  sampleNarrative,
  samplePluginLines,
  satisfies,
  stateId,
  WORK_FOLDER_REQUIRED,
  type SampleFile,
} from './index.ts';

const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PLUGINS = ['plugin-story', 'plugin-plan', 'plugin-tree', 'plugin-html-design', 'plugin-svg', 'plugin-process-log', 'plugin-discussion', 'plugin-agent'];
const readManifest = (name: string) => JSON.parse(fs.readFileSync(path.join(packages, name, 'manifest.json'), 'utf8'));

const base = { id: 'test.plugin', version: '0.1.0', dataVersion: 1, logic: 'dist/logic.js' };

test('지금의 manifest 넷은 검사를 지난다', () => {
  for (const name of PLUGINS) assert.equal(checkManifest(readManifest(name)), null, name);
});

test('id, version, dataVersion, logic, ui, protocol, dependencies 의 틀린 모양마다 까닭이 나온다', () => {
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['id 가 한 부분', { id: 'novel' }, /account\.plugin-name/],
    ['id 가 세 부분', { id: 'a1.b2.c3' }, /account\.plugin-name/],
    ['id 에 대문자', { id: 'Rawdev.novel' }, /lowercase English letters/],
    ['id 부분이 1자', { id: 'r.novel' }, /2 to 40 characters/],
    ['id 부분이 41자', { id: `rawdev.${'n'.repeat(41)}` }, /2 to 40 characters/],
    ['aic.link', { id: 'aic.link' }, /a name built into the core/],
    ['version 이 두 숫자', { version: '1.0' }, /semver/],
    ['version 앞에 v', { version: 'v1.0.0' }, /semver/],
    ['version 에 빌드 꼬리', { version: '1.0.0+abc' }, /semver/],
    ['version 앞자리 0', { version: '01.0.0' }, /semver/],
    ['dataVersion 없음', { dataVersion: undefined }, /dataVersion/],
    ['dataVersion 0', { dataVersion: 0 }, /dataVersion/],
    ['dataVersion 소수', { dataVersion: 1.5 }, /dataVersion/],
    ['logic 이 밖', { logic: '../logic.js' }, /relative path/],
    ['logic 이 절대 경로', { logic: '/etc/logic.js' }, /relative path/],
    ['logic 에 역슬래시', { logic: 'dist\\logic.js' }, /relative path/],
    ['logic 에 ./', { logic: './logic.js' }, /relative path/],
    ['ui 가 ui 밖', { ui: 'index.html' }, /directly under ui\//],
    ['ui 가 폴더 안의 폴더', { ui: 'ui/a/index.html' }, /directly under ui\//],
    ['ui 가 ..', { ui: 'ui/..' }, /directly under ui\//],
    ['title 이 빈 글', { title: ' ' }, /title/],
    ['license 가 숫자', { license: 2 }, /license/],
    ['protocol 이 0.x', { protocol: '0.x' }, /0\.<number>/],
    ['protocol 이 1.0', { protocol: '1.0' }, /0\.<number>/],
    ['protocol 이 숫자', { protocol: 0.1 }, /0\.<number>/],
    ['dependencies 가 목록', { dependencies: ['a.b'] }, /must be an object/],
    ['dependencies 의 id 모양', { dependencies: { novel: '1.0.0' } }, /not shaped like a plugin id/],
    ['dependencies 에 자기', { dependencies: { 'test.plugin': '1.0.0' } }, /the plugin itself/],
    ['dependencies 에 aic.link', { dependencies: { 'aic.link': '1.0.0' } }, /built into the core/],
    ['dependencies 의 범위', { dependencies: { 'rawdev.novel': '1.x' } }, /one of the shapes/],
    ['dependencies 의 범위 둘', { dependencies: { 'rawdev.novel': '>=1.0.0 <2.0.0' } }, /one of the shapes/],
    ['dependencies 21개', { dependencies: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`dep.p${i + 10}`, '1.0.0'])) }, /up to 20 entries/],
  ];
  for (const [what, extra, reason] of cases) assert.match(checkManifest({ ...base, ...extra }) ?? '받아들임', reason, what);
  assert.equal(checkManifest({ ...base, protocol: '0.1', dependencies: { 'rawdev.novel': '^0.3.0', 'aic.story': '>=0.4.0' } }), null);
  assert.equal(checkManifest({ ...base, ui: 'ui/index.html', title: '소설', license: 'MIT', unknownTop: 1 }), null, '맨 위 층의 모르는 칸은 거절하지 않는다');
});

test('사이트에 올릴 때는 protocol, license, title, about 을 더 요구한다', () => {
  assert.match(checkForRegistry(base) ?? '', /protocol, license, title, about/);
  assert.match(checkForRegistry({ ...base, id: 'x' }) ?? '', /account\.plugin-name/, 'checkManifest 를 먼저 본다');
  assert.equal(checkForRegistry({ ...base, protocol: '0.1', license: 'MIT', title: '시험', about: '시험 화면' }), null);
});

test('버전 견주기와 네 가지 범위', () => {
  assert.equal(compareVersions('1.2.10', '1.2.9'), 1);
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0-beta.10'), -1);
  assert.equal(compareVersions('1.0.0-beta', '1.0.0'), -1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  const yes: [string, string][] = [
    ['1.2.3', '1.2.3'],
    ['1.2.4', '^1.2.3'],
    ['1.9.0', '^1.2.3'],
    ['0.2.9', '^0.2.3'],
    ['0.0.3', '^0.0.3'],
    ['1.2.9', '~1.2.3'],
    ['5.0.0', '>=1.2.3'],
    ['1.2.3-beta.2', '^1.2.3-beta.1'],
    ['1.2.3', '^1.2.3-beta.1'],
  ];
  const no: [string, string][] = [
    ['1.2.4', '1.2.3'],
    ['2.0.0', '^1.2.3'],
    ['1.2.2', '^1.2.3'],
    ['0.3.0', '^0.2.3'],
    ['0.0.4', '^0.0.3'],
    ['1.3.0', '~1.2.3'],
    ['1.2.2', '>=1.2.3'],
    ['2.0.0-beta.1', '>=1.2.3'],
    ['1.2.4-beta.1', '^1.2.3'],
    ['1.2.3', '1.x'],
    ['nope', '1.2.3'],
  ];
  for (const [v, r] of yes) assert.equal(satisfies(v, r), true, `${v} 는 ${r} 에 든다`);
  for (const [v, r] of no) assert.equal(satisfies(v, r), false, `${v} 는 ${r} 에 들지 않는다`);
  assert.equal(isRange('^1.2.3'), true);
  assert.equal(isRange('<2.0.0'), false);
});

test('protocol 은 0 으로 시작하는 동안 가운데 숫자가 같아야 받는다', () => {
  assert.equal(PROTOCOL_VERSION, '0.1');
  assert.equal(protocolAccepts('0.1'), true);
  assert.equal(protocolAccepts('0.1', '0.2'), false);
  assert.equal(protocolAccepts('0.2', '0.1'), false);
  assert.equal(protocolAccepts('1.2', '1.3'), true);
  assert.equal(protocolAccepts('1.3', '1.2'), false);
  assert.equal(protocolAccepts('1.0', '2.0'), false);
  assert.equal(protocolAccepts('0.x'), false);
});

test('requires.aic: 가장 낮은 AIC 버전 하나만 받고, semver 가 아닌 글, 범위, 숫자, null 은 까닭과 함께 거절한다(rawdev 2026-12-15)', () => {
  const withAic = (aic: unknown) => ({ ...base, requires: { os: 'any', external: [], aic } });
  for (const ok of ['1.20.0', '1.19.0', '2.0.0-beta.1']) assert.equal(checkManifest(withAic(ok)), null, ok);
  // os 와 external 없이 aic 만 적어도 된다
  assert.equal(checkManifest({ ...base, requires: { aic: '1.20.0' } }), null);
  const bad: Array<[unknown, string]> = [
    ['1.20', 'semver 가 아님'],
    ['v1.20.0', '앞에 v'],
    ['>=1.20.0', '범위'],
    ['^1.20.0', '범위'],
    ['1.20.0 - 2.0.0', '위 한도가 있는 범위'],
    ['', '빈 글'],
    [1.2, '숫자'],
    [null, 'null'],
  ];
  for (const [aic, why] of bad) {
    const problem = checkManifest(withAic(aic));
    assert.match(problem ?? '', /^requires\.aic .* must be one AIC version in semver, for example "1\.20\.0"/, why);
    assert.match(problem ?? '', /ranges such as ">=1\.20\.0" are not accepted/, why);
  }
  // requires 의 다른 모르는 칸은 지금처럼 거절한다. 그래서 이 칸을 모르는 옛 AIC 는 aic 를 적은 플러그인을 거절한다
  assert.equal(checkManifest({ ...base, requires: { aicVersion: '1.20.0' } }), 'requires has unknown fields: aicVersion');
});

test('aicAccepts: 그 AIC 버전이 requires.aic 이상이면 받고 위 한도는 없다. 미리보기 AIC 는 같은 숫자의 정식 버전을 채우지 않는다', () => {
  assert.equal(aicAccepts('1.20.0', '1.20.0'), true);
  assert.equal(aicAccepts('1.20.0', '1.20.1'), true);
  assert.equal(aicAccepts('1.20.0', '9.0.0'), true, '더 새로운 AIC 를 거절하지 않는다');
  assert.equal(aicAccepts('1.20.0', '1.19.9'), false);
  assert.equal(aicAccepts('1.20.0', '1.20.0-beta.1'), false);
  assert.equal(aicAccepts('1.20.0-beta.1', '1.20.0-beta.2'), true);
  // 둘 가운데 하나라도 semver 가 아니면 받지 않는다
  assert.equal(aicAccepts('>=1.0.0', '1.20.0'), false);
  assert.equal(aicAccepts('1.0.0', 'unknown'), false);
  assert.equal(aicAccepts('1.0.0', ''), false);
});

/** 플러그인 폴더에서 묶음에 넣는 파일(manifest, 논리, ui/, LICENSE, README.md, 설명서와 예제 파일, 037 5.1절). */
function pluginFiles(name: string): Map<string, Buffer> {
  const dir = path.join(packages, name);
  const manifest = readManifest(name) as ReturnType<typeof readManifest> & { manual?: string; samples?: Array<{ file: string }> };
  const files = new Map<string, Buffer>();
  // 설명서, 예제, 외부 연결의 메시지 표(032 44.2절). 실제 묶기(collectPluginFiles)와 같은 파일이다
  const messages = (manifest.requires?.external ?? []).flatMap((t: { connect?: { messages?: string } }) => (t.connect?.messages ? [t.connect.messages] : []));
  const docs = [...(manifest.manual ? [manifest.manual] : []), ...(manifest.samples ?? []).map((s: { file: string }) => s.file), ...messages];
  for (const p of ['manifest.json', manifest.logic, 'LICENSE', 'README.md', ...docs]) {
    if (fs.existsSync(path.join(dir, p))) files.set(p, fs.readFileSync(path.join(dir, p)));
  }
  for (const f of fs.readdirSync(path.join(dir, 'ui'))) files.set(`ui/${f}`, fs.readFileSync(path.join(dir, 'ui', f)));
  return files;
}

test('지금의 플러그인 넷을 묶고 풀면 같은 파일이 나오고, 같은 입력은 같은 바이트다', (t) => {
  for (const name of PLUGINS) {
    const logic = path.join(packages, name, readManifest(name).logic);
    if (!fs.existsSync(logic)) {
      t.diagnostic(`${name} 은 빌드가 없어 건너뜀`);
      continue;
    }
    const files = pluginFiles(name);
    const tgz = packBundle(files);
    assert.deepEqual(packBundle(new Map([...files].reverse())), tgz, `${name}: 넣는 순서와 상관없이 같은 바이트`);
    const bundle = readBundle(tgz);
    assert.deepEqual(new Map([...bundle.files].sort()), new Map([...files].sort()), name);
    assert.equal(bundle.manifest.id, readManifest(name).id);
    assert.equal(bundle.sha256, createHash('sha256').update(tgz).digest('hex'));
    assert.equal(bundle.size, tgz.length);
    t.diagnostic(`${name}: 묶음 ${tgz.length} 바이트, 파일 ${files.size}개`);
  }
});

const goodFiles = () =>
  new Map<string, Buffer>([
    ['manifest.json', Buffer.from(JSON.stringify({ ...base, ui: 'ui/index.html', protocol: '0.1', license: 'MIT', title: '시험', about: '시험 화면' }))],
    ['dist/logic.js', Buffer.from('globalThis.__aicPlugin = {};')],
    ['ui/index.html', Buffer.from('<!doctype html>')],
    ['LICENSE', Buffer.from('MIT')],
  ]);

/** 손으로 만든 tar 항목. packBundle 이 막는 모양(묶음 밖 경로, 링크)을 시험하려고 쓴다. */
function rawEntry(name: string, data: Buffer, type = '0'): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, 'utf8');
  h.write('0000644\0', 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136);
  h.fill(0x20, 148, 156);
  h.write(type, 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([h, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}
const rawTgz = (entries: Buffer[]) => zlib.gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));

test('규칙에 맞지 않는 묶음은 까닭과 함께 거절한다', () => {
  const ok = readBundle(packBundle(goodFiles()));
  assert.equal(checkBundleForRegistry(ok), null);
  const noLicense = goodFiles();
  noLicense.delete('LICENSE');
  assert.deepEqual(checkBundleForRegistry(readBundle(packBundle(noLicense))), { code: 'bad_bundle', message: 'To upload to the site, the package needs a LICENSE file' });
  const noProtocol = goodFiles();
  noProtocol.set('manifest.json', Buffer.from(JSON.stringify({ ...base, ui: 'ui/index.html', license: 'MIT', title: '시험', about: '시험 화면' })));
  assert.deepEqual(checkBundleForRegistry(readBundle(packBundle(noProtocol))), { code: 'bad_manifest', message: 'To upload to the site, the manifest needs the field(s) protocol' });

  const rejects = (what: string, tgz: Buffer, code: string, reason: RegExp) =>
    assert.throws(() => readBundle(tgz), (e: unknown) => e instanceof BundleError && e.code === code && reason.test(e.message), what);

  const m = goodFiles().get('manifest.json')!;
  const logic = Buffer.from('x');
  rejects('묶음 밖 경로', rawTgz([rawEntry('manifest.json', m), rawEntry('dist/logic.js', logic), rawEntry('../evil.js', logic)]), 'bad_bundle', /relative path/);
  rejects('절대 경로', rawTgz([rawEntry('/etc/passwd', logic)]), 'bad_bundle', /relative path/);
  rejects('링크', rawTgz([rawEntry('manifest.json', m), rawEntry('dist/logic.js', Buffer.alloc(0), '2')]), 'bad_bundle', /not a regular file/);
  rejects('같은 경로 둘', rawTgz([rawEntry('manifest.json', m), rawEntry('./manifest.json', m)]), 'bad_bundle', /same path twice/);
  rejects('gzip 이 아님', Buffer.from('not gzip'), 'bad_bundle', /gzip/);
  rejects('끝 표시 없음', zlib.gzipSync(rawEntry('manifest.json', m)), 'bad_bundle', /no end marker/);

  const extra = goodFiles();
  extra.set('src/logic.ts', Buffer.from('source'));
  rejects('들어갈 수 없는 파일', packBundle(extra), 'bad_bundle', /src\/logic\.ts/);
  const noLogic = goodFiles();
  noLogic.delete('dist/logic.js');
  rejects('논리 파일 없음', packBundle(noLogic), 'bad_bundle', /no logic file/);
  const noUi = goodFiles();
  noUi.delete('ui/index.html');
  rejects('화면 파일 없음', packBundle(noUi), 'bad_bundle', /no screen file/);
  const noManifest = goodFiles();
  noManifest.delete('manifest.json');
  rejects('manifest 없음', packBundle(noManifest), 'bad_bundle', /has no manifest\.json/);
  const badManifest = goodFiles();
  badManifest.set('manifest.json', Buffer.from(JSON.stringify({ ...base, logic: '../x.js' })));
  rejects('manifest 검사', packBundle(badManifest), 'bad_manifest', /relative path/);

  const many = goodFiles();
  for (let i = 0; i < BUNDLE_MAX_FILES; i += 1) many.set(`ui/f${i}.txt`, Buffer.from('x'));
  rejects('파일 수 한도', packBundle(many), 'too_large', /more than \d+ files/);
  const big = goodFiles();
  big.set('ui/big.bin', Buffer.alloc(BUNDLE_MAX_BYTES + 1));
  rejects('풀린 크기 한도(작게 줄여도 풀면 큰 묶음)', packBundle(big), 'too_large', /over the limit|total file size/);
  rejects('묶음 크기 한도', Buffer.alloc(BUNDLE_MAX_BYTES + 1), 'too_large', /is over \d+ bytes/);

  assert.throws(() => packBundle({ '../x': 'y' }), /cannot go into a package/);
});

test('상태 id 는 순서와 상관없이 같은 구성이면 같고, 정해진 글의 sha256 앞 16자다', () => {
  const a = { id: 'rawdev.novel', version: '0.3.0', sha256: 'a'.repeat(64) };
  const b = { id: 'aic.story', version: '0.4.0', sha256: 'b'.repeat(64) };
  const text = canonicalState([a, b]);
  assert.equal(text, `{"plugins":[{"id":"aic.story","version":"0.4.0","sha256":"${'b'.repeat(64)}"},{"id":"rawdev.novel","version":"0.3.0","sha256":"${'a'.repeat(64)}"}]}`);
  assert.equal(stateId([a, b]), createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16));
  assert.equal(stateId([b, a]), stateId([a, b]));
  assert.equal(stateId([{ ...a, extra: 1 } as typeof a, b]), stateId([a, b]), '다른 칸은 넣지 않는다');
  assert.notEqual(stateId([a]), stateId([a, b]));
  assert.equal(stateId([]).length, 16);
  assert.match(checkState([a, a]) ?? '', /has the id .* twice/);
  assert.match(checkState([{ ...a, sha256: 'A'.repeat(64) }]) ?? '', /64 lowercase hexadecimal/);
  assert.throws(() => stateId([{ ...a, version: '1' }]), /semver/);
});

// ---- 설명서와 예제(037 5절) ----

/** aic export-sample 이 내보내는 모양의 작은 예제. */
const sampleFile = (over: Record<string, unknown> = {}) => ({
  format: 'aic-sample/1',
  title: '장보기 목록',
  plugins: [
    { package: 'test.plugin', version: '0.1.0', title: '목록' },
    { package: 'other.board', version: '1.2.0' },
  ],
  instances: [
    { id: 'p1', package: 'test.plugin', title: '목록' },
    { id: 'p2', package: 'aic.link', title: '그림 도구', connection: 'figma' },
  ],
  revisions: [
    { revision: 'h1', who: 'AI', kind: 'init', summary: '작업을 만들었다: 장보기 목록', changes: [{ record: 'p1', type: 'instance', owner: null, before: null, after: { package: 'test.plugin' } }] },
    {
      revision: 'h2',
      who: 'AI',
      kind: 'op',
      cause: { humanWords: [{ text: '우유를 적어 줘', source: 'relayed_by_ai' }] },
      summary: '줄 더함(item1): 우유',
      operations: [{ op: 'item.add', input: { title: '우유' } }],
      changes: [{ record: 'item1', type: 'item', owner: 'p1', before: null, after: { title: '우유' } }],
    },
    {
      revision: 'h3',
      who: '사람',
      kind: 'op',
      cause: { selection: { kind: 'concept', instance: 'p1', role: 'change', said: '이건 빼', records: ['item1'] } },
      summary: '줄 지움(item1): 우유',
      changes: [{ record: 'item1', type: 'item', owner: 'p1', before: { title: '우유' }, after: null }],
    },
    { revision: 'h4', who: '사람 2', kind: 'switch', cause: { switch: { from: 'p1', to: 'p2', mode: 'agreed' } }, summary: '옮김: p1 에서 p2 로', changes: [] },
  ],
  transmissions: [{ instance: 'p2', kind: 'send', status: 'done', label: '수채화' }],
  ...over,
});

test('manifest 의 manual 과 samples: 맞는 모양은 받고, 틀린 모양마다 까닭이 나온다', () => {
  const ok = { ...base, manual: 'docs/manual.md', samples: [{ id: 'first', title: '처음 써 보기', about: '줄을 적고 지운다', file: 'samples/first.json' }] };
  assert.equal(checkManifest(ok), null);
  assert.equal(checkManifest({ ...base, samples: Array.from({ length: MAX_SAMPLES }, (_, i) => ({ id: `s${i}`, title: 't', about: 'a', file: `samples/s${i}.json` })) }), null);
  const s = ok.samples[0];
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['manual 이 밖', { manual: '../manual.md' }, /relative path to a Markdown file \(\.md\)/],
    ['manual 이 절대 경로', { manual: '/docs/manual.md' }, /Markdown file/],
    ['manual 이 md 가 아님', { manual: 'docs/manual.html' }, /Markdown file/],
    ['manual 이 글이 아님', { manual: true }, /Markdown file/],
    ['samples 가 목록이 아님', { samples: s }, /a list of \{ id, title, about, file \}/],
    ['samples 여섯 개', { samples: Array.from({ length: 6 }, (_, i) => ({ ...s, id: `s${i}`, file: `samples/s${i}.json` })) }, /up to 5 entries \(6 given\)/],
    ['예제에 모르는 칸', { samples: [{ ...s, url: 'x' }] }, /samples\[0\] has unknown fields: url/],
    ['예제 id 대문자', { samples: [{ ...s, id: 'First' }] }, /samples\[0\]\.id must be 1 to 40 characters of lowercase English letters/],
    ['예제 id 41자', { samples: [{ ...s, id: 'a'.repeat(41) }] }, /samples\[0\]\.id/],
    ['예제 제목 없음', { samples: [{ ...s, title: '' }] }, /samples\[0\]\.title must be non-empty text/],
    ['예제 제목 101자', { samples: [{ ...s, title: '가'.repeat(101) }] }, /samples\[0\]\.title is over 100 characters/],
    ['예제 소개 301자', { samples: [{ ...s, about: '가'.repeat(301) }] }, /samples\[0\]\.about is over 300 characters/],
    ['예제 파일이 밖', { samples: [{ ...s, file: '../x.json' }] }, /samples\[0\]\.file .* sample file \(\.json\)/],
    ['예제 파일이 json 이 아님', { samples: [{ ...s, file: 'samples/first.txt' }] }, /sample file \(\.json\)/],
    ['같은 예제 id', { samples: [s, { ...s, file: 'samples/b.json' }] }, /has the id first twice/],
    ['같은 예제 파일', { samples: [s, { ...s, id: 'second' }] }, /has the file samples\/first\.json twice/],
  ];
  for (const [what, extra, reason] of cases) assert.match(checkManifest({ ...base, ...extra }) ?? '받아들임', reason, what);
});

test('예제 파일(aic-sample/1)의 검사: 내보낸 모양은 받고, 실제 이름, 모르는 칸, 손으로 쓴 이야기는 거절한다', () => {
  // 옛 파일의 참여자 값("사람", "사람 2")도, 새로 내보내는 영어 값(Person, Person 2, Core)도 받는다(999 4.2절, rawdev 2026-11-30)
  assert.equal(checkSample(sampleFile()), null);
  const english = sampleFile({ revisions: sampleFile().revisions.map((r: Record<string, unknown>, i: number) => ({ ...r, who: ['Core', 'AI', 'Person', 'Person 2'][i] ?? 'AI' })) });
  assert.equal(checkSample(english), null);
  assert.equal(checkSample(sampleFile({ revisions: [{ ...sampleFile().revisions[0], who: '코어' }] })), null, '옛 "코어" 도 받는다');
  const revision = (over: Record<string, unknown>) => sampleFile({ revisions: [{ ...sampleFile().revisions[1], ...over }] });
  const cases: [string, unknown, RegExp][] = [
    ['객체가 아님', [], /JSON object/],
    ['format 이 다름', sampleFile({ format: 'story/1' }), /format of the sample file must be "aic-sample\/1"/],
    ['맨 위 모르는 칸', sampleFile({ exportedBy: 'rawdev' }), /has unknown fields: exportedBy/],
    ['plugins 없음', sampleFile({ plugins: [] }), /must be a list of 1 to 20 plugins/],
    ['plugins 의 id 모양', sampleFile({ plugins: [{ package: 'story', version: '1.0.0' }] }), /plugins\[0\]/],
    ['plugins 의 버전', sampleFile({ plugins: [{ package: 'ab.cd', version: '1' }] }), /semver/],
    ['같은 플러그인 둘', sampleFile({ plugins: [{ package: 'ab.cd', version: '1.0.0' }, { package: 'ab.cd', version: '1.0.0' }] }), /ab\.cd appears twice/],
    ['인스턴스의 모르는 칸', sampleFile({ instances: [{ id: 'p1', package: 'ab.cd', url: 'http://x' }] }), /instances\[0\] of the sample file has unknown fields: url/],
    ['revision 없음', sampleFile({ revisions: [] }), /one or more revisions/],
    ['참여자의 실제 이름', revision({ who: '김철수' }), /"Person", "AI", "Core", with a number such as "Person 2".* Do not put real participant names/],
    ['참여자 번호가 1', revision({ who: '사람 1' }), /who/],
    ['참여자 번호가 1(영어)', revision({ who: 'Person 1' }), /who/],
    ['참여자의 대소문자', revision({ who: 'person' }), /who/],
    ['revision 의 모르는 칸(도구)', revision({ tool: { name: 'claude-code' } }), /has unknown fields: tool/],
    ['revision 의 시각', revision({ createdAt: '2026-11-18T00:00:00Z' }), /has unknown fields: createdAt/],
    ['원인의 모르는 칸', revision({ cause: { secret: 'x' } }), /cause of the sample file has unknown fields: secret/],
    ['사람의 말 모양', revision({ cause: { humanWords: ['우유'] } }), /humanWords\[0\]/],
    ['사람의 말의 시각', revision({ cause: { humanWords: [{ text: '우유', source: 'screen', at: 'x' }] } }), /humanWords\[0\] has unknown fields: at/],
    ['조작 모양', revision({ operations: [{ input: {} }] }), /operations of the sample file must be a list/],
    ['변경 모양', revision({ changes: [{ type: 'item' }] }), /changes of the sample file must be a list/],
    ['실행 기록에 요청 원문', sampleFile({ transmissions: [{ instance: 'p2', kind: 'send', status: 'done', vendorRequest: '...' }] }), /transmissions\[0\] of the sample file has unknown fields: vendorRequest/],
  ];
  for (const [what, value, reason] of cases) assert.match(checkSample(value) ?? '받아들임', reason, what);

  // 글자 한도와 JSON 이 아닌 파일
  assert.equal(parseSample(JSON.stringify(sampleFile())).ok, true);
  const tooLong = JSON.stringify(sampleFile({ title: '가' })) + ' '.repeat(SAMPLE_MAX_CHARS);
  assert.match((parseSample(tooLong) as { problem: string }).problem, /over 200,000 characters/);
  assert.match((parseSample('# 이야기\n사람이 말했다') as { problem: string }).problem, /is not JSON/);
  assert.match((parseSample(Buffer.from([0xff, 0xfe, 0x00])) as { problem: string }).problem, /UTF-8/);
  assert.equal(parseManual('가'.repeat(MANUAL_MAX_CHARS)).ok, true, '설명서 한도는 글자로 잰다');
  assert.match((parseManual('가'.repeat(MANUAL_MAX_CHARS + 1)) as { problem: string }).problem, /over 50,000 characters \(50,001 characters\)/);
});

test('예제의 읽기 글: revision 마다 사람의 말, 한 일, 화면 변화이고 설치되지 않은 플러그인을 알린다. 조작 원문은 없다', () => {
  const installed = (pkg: string) => (pkg === 'test.plugin' ? '0.1.0' : null);
  const text = sampleNarrative(sampleFile() as SampleFile, { installed, self: 'test.plugin' });
  assert.equal(
    text,
    [
      'Sample work: 장보기 목록',
      'Plugins used: test.plugin 0.1.0, other.board 1.2.0 (not installed)',
      'This sample also uses other.board (not installed).',
      'Screens: p1 목록(test.plugin), p2 그림 도구(external connection figma)',
      '',
      '1. (h1) AI: 작업을 만들었다: 장보기 목록',
      '        Screen changes: p1 instance added',
      '2. (h2) Person (relayed by the AI): "우유를 적어 줘"',
      '        AI: 줄 더함(item1): 우유',
      '        Screen changes: item1 item added',
      '3. (h3) Person: pointed at item1 on screen p1: "이건 빼"',
      '        Person: 줄 지움(item1): 우유',
      '        Screen changes: item1 item removed',
      '4. (h4) Person 2: 옮김: p1 에서 p2 로',
      '',
      'External connection runs (summary)',
      '- p2 send done(수채화)',
    ].join('\n'),
  );
  assert.doesNotMatch(text, /item\.add/, '조작 원문은 없다');
  // 새로 내보낸 영어 값(Person, Person 2, Core)도 옛 값과 같은 글이 된다(999 4.2절)
  const english = sampleFile({ revisions: sampleFile().revisions.map((r: Record<string, unknown>) => ({ ...r, who: String(r.who).replace('사람', 'Person') })) }) as SampleFile;
  assert.equal(sampleNarrative(english, { installed, self: 'test.plugin' }), text);
  const core = sampleFile({ revisions: [{ ...sampleFile().revisions[0], who: 'Core' }, { ...sampleFile().revisions[0], revision: 'h9', who: '코어' }] }) as SampleFile;
  assert.match(sampleNarrative(core), /1\. \(h1\) Core: 작업을 만들었다: 장보기 목록[\s\S]*2\. \(h9\) Core: /);
  // installed 를 주지 않으면 설치 여부를 적지 않는다. 낮은 버전이 설치되어 있으면 그 버전을 적는다
  assert.match(sampleNarrative(sampleFile() as SampleFile), /^Sample work: 장보기 목록\nPlugins used: test\.plugin 0\.1\.0, other\.board 1\.2\.0\nScreens:/);
  assert.match(samplePluginLines(sampleFile() as SampleFile, (p) => (p === 'other.board' ? '1.0.0' : '0.1.0'))[0], /other\.board 1\.2\.0 \(1\.0\.0 on this computer\)/);
});

test('묶음의 설명서와 예제: manifest 가 가리키는 파일만 들어가고, 없거나 한도를 넘거나 모양이 틀리면 거절한다. 설명서가 없으면 알리기만 한다', () => {
  const manifest = { ...base, ui: 'ui/index.html', protocol: '0.1', license: 'MIT', title: '시험', about: '시험 화면', manual: 'docs/manual.md', samples: [{ id: 'first', title: '처음', about: '써 본다', file: 'samples/first.json' }] };
  const files = () =>
    new Map<string, Buffer>([
      ...goodFiles(),
      ['manifest.json', Buffer.from(JSON.stringify(manifest))],
      ['docs/manual.md', Buffer.from('# 시험 설명서\n\n줄을 적는다.')],
      ['samples/first.json', Buffer.from(JSON.stringify(sampleFile()))],
    ]);
  const bundle = readBundle(packBundle(files()));
  assert.deepEqual([...bundle.files.keys()].sort(), ['LICENSE', 'dist/logic.js', 'docs/manual.md', 'manifest.json', 'samples/first.json', 'ui/index.html']);
  assert.equal(checkBundleForRegistry(bundle), null);
  assert.deepEqual(bundleNotices(bundle.manifest), ['There is no icon (icon in the manifest). The screen for choosing plugins shows the first letter of the name instead. The plugin can be uploaded without one'], '설명서는 있고 아이콘은 없다');
  // 설명서가 없어도 사이트에 올라간다(037 7절 3번). 알림만 있다
  const plain = readBundle(packBundle(goodFiles()));
  assert.equal(checkBundleForRegistry(plain), null);
  assert.deepEqual(bundleNotices(plain.manifest), ['There is no manual (manual in the manifest). The registry site recommends a manual. The plugin can be uploaded without one', 'There is no icon (icon in the manifest). The screen for choosing plugins shows the first letter of the name instead. The plugin can be uploaded without one']);

  const rejects = (what: string, change: (f: Map<string, Buffer>) => void, reason: RegExp) => {
    const f = files();
    change(f);
    assert.throws(() => readBundle(packBundle(f)), (e: unknown) => e instanceof BundleError && e.code === 'bad_bundle' && reason.test(e.message), what);
  };
  rejects('설명서 파일 없음', (f) => f.delete('docs/manual.md'), /The manual file docs\/manual\.md is missing/);
  rejects('설명서 50,001자', (f) => f.set('docs/manual.md', Buffer.from('가'.repeat(MANUAL_MAX_CHARS + 1))), /over 50,000 characters/);
  rejects('예제 파일 없음', (f) => f.delete('samples/first.json'), /The file samples\/first\.json of sample first is missing/);
  rejects('예제가 JSON 이 아님', (f) => f.set('samples/first.json', Buffer.from('사람: 우유')), /Sample first \(samples\/first\.json\): The sample file is not JSON/);
  rejects('예제의 실제 이름', (f) => f.set('samples/first.json', Buffer.from(JSON.stringify(sampleFile({ revisions: [{ ...sampleFile().revisions[0], who: 'rawdev' }] })))), /Do not put real participant names/);
  rejects('예제에 이 플러그인이 없음', (f) => f.set('samples/first.json', Buffer.from(JSON.stringify(sampleFile({ plugins: [{ package: 'other.board', version: '1.0.0' }] })))), /do not include this plugin test\.plugin/);
  rejects('manifest 가 가리키지 않는 파일', (f) => f.set('docs/other.md', Buffer.from('x')), /has files that cannot go into it: docs\/other\.md/);
  assert.equal(bundlePathAllowed('docs/manual.md', manifest), true);
  assert.equal(bundlePathAllowed('samples/first.json', manifest), true);
  assert.equal(bundlePathAllowed('docs/manual.md', base), false);
});

test('manifest 의 workFolder: "required" 만 받고 다른 값은 까닭과 함께 거절한다(work-folder.md 12절 32번)', () => {
  assert.equal(checkManifest({ ...base, workFolder: 'required' }), null);
  assert.equal(WORK_FOLDER_REQUIRED, 'required');
  assert.equal(checkManifest(base), null, '없어도 된다');
  for (const workFolder of ['optional', 'Required', 'required ', '', true, 1, null, ['required'], { required: true }]) {
    assert.match(checkManifest({ ...base, workFolder }) ?? '받아들임', /workFolder .* must be "required"\. Leave it out if the screen does not need a work folder/, JSON.stringify(workFolder));
  }
  // 사이트에 올릴 때도 같은 검사를 지난다
  const site = { ...base, protocol: '0.1', license: 'MIT', title: '시험', about: '시험 화면' };
  assert.equal(checkForRegistry({ ...site, workFolder: 'required' }), null);
  assert.match(checkForRegistry({ ...site, workFolder: 'always' }) ?? '', /workFolder "always" must be "required"/);
  // 묶음(aic plugin pack, 등록 사이트, 설치)도 같은 검사다
  const withField = (workFolder: unknown) => {
    const f = goodFiles();
    f.set('manifest.json', Buffer.from(JSON.stringify({ ...site, ui: 'ui/index.html', workFolder })));
    return packBundle(f);
  };
  const bundle = readBundle(withField('required'));
  assert.equal(bundle.manifest.workFolder, 'required');
  assert.equal(checkBundleForRegistry(bundle), null);
  assert.throws(() => readBundle(withField('yes')), (e: unknown) => e instanceof BundleError && e.code === 'bad_manifest' && /workFolder "yes" must be "required"/.test(e.message));
});

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="g"><stop offset="0" stop-color="#36c"/></linearGradient></defs><rect width="24" height="24" rx="5" fill="url(#g)"/><use href="#g"/></svg>';

test('manifest 의 icon: ui/ 바로 아래의 SVG 파일만 받는다(036 16절)', () => {
  assert.equal(checkManifest({ ...base, icon: 'ui/icon.svg' }), null);
  assert.equal(checkManifest({ ...base, icon: 'ui/Mark-2.SVG' }), null);
  assert.equal(isIconPath('ui/icon.svg'), true);
  for (const icon of ['icon.svg', 'ui/icon.png', 'ui/img/icon.svg', '../ui/icon.svg', '/ui/icon.svg', 'ui/', 7, null]) {
    assert.match(checkManifest({ ...base, icon }) ?? '', /icon .* must be an SVG file \(\.svg\) directly under ui\//, JSON.stringify(icon));
    assert.equal(isIconPath(icon), false);
  }
});

test('아이콘 파일의 검사: SVG 글이어야 하고 스크립트, 바깥 주소, 다른 문서를 넣는 것은 받지 않는다', () => {
  const problem = (text: string) => iconProblem(Buffer.from(text));
  assert.equal(problem(ICON), null);
  assert.equal(problem(`<?xml version="1.0" encoding="UTF-8"?>\n<!-- 그림 -->\n${ICON}\n`), null, 'xml 선언과 주석은 된다');
  assert.equal(iconProblem(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(ICON)])), null, 'BOM 이 있어도 된다');
  const inside = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${body}</svg>`;
  const cases: Array<[string, string, RegExp]> = [
    ['빈 파일', '', /is empty/],
    ['SVG 가 아님', '<html><body>x</body></html>', /not an SVG that starts with <svg/],
    ['PNG 바이트를 글로', 'PNG 그림', /not an SVG that starts with <svg/],
    ['끝이 없음', '<svg xmlns="http://www.w3.org/2000/svg"><rect/>', /does not end with <\/svg>/],
    ['script', inside('<script>alert(1)</script>'), /must not contain a script element/],
    ['대문자 SCRIPT', inside('<SCRIPT>alert(1)</SCRIPT>'), /must not contain a SCRIPT element/],
    ['style', inside('<style>rect{fill:red}</style>'), /must not contain a style element/],
    ['foreignObject', inside('<foreignObject><div>x</div></foreignObject>'), /must not contain a foreignObject element/],
    ['움직임', inside('<rect width="4" height="4"><animate attributeName="x" to="9" dur="1s"/></rect>'), /must not contain a animate element/],
    ['이벤트 속성', inside('<rect width="1" height="1" onload="x()"/>'), /event attributes/],
    ['작은따옴표 뒤의 이벤트 속성', inside("<rect fill='red'onclick='x()'/>"), /event attributes/],
    ['javascript 주소', inside('<a href="#a"><rect/></a><rect fill="javascript:x"/>'), /javascript: addresses or @import/],
    ['바깥 href', inside('<image href="https://example.com/a.png"/>'), /href and src in the icon may only point to a #id/],
    ['data 주소', inside('<image xlink:href="data:image/png;base64,AAAA"/>'), /href and src in the icon may only point to a #id/],
    ['바깥 url()', inside('<rect fill="url(https://example.com/a.svg#g)"/>'), /url\(\) in the icon may only point to a #id/],
    ['DOCTYPE', `<!DOCTYPE svg [<!ENTITY x "y">]>${ICON}`, /DOCTYPE or ENTITY/],
  ];
  for (const [what, text, reason] of cases) assert.match(problem(text) ?? '', reason, what);
  assert.match(iconProblem(Buffer.from(inside('<path d="' + 'M0 0'.repeat(ICON_MAX_BYTES) + '"/>'))) ?? '', /over 32,768 bytes/);
  assert.match(iconProblem(Buffer.from([0x3c, 0x73, 0x76, 0x67, 0xff, 0xfe])) ?? '', /not UTF-8 text/);
});

test('묶음의 아이콘: manifest 가 가리키는 파일이 있어야 하고 검사를 지나야 한다. 아이콘이 없으면 알리기만 한다', () => {
  const manifest = { ...base, ui: 'ui/index.html', protocol: '0.1', license: 'MIT', title: '시험', about: '시험 화면', icon: 'ui/icon.svg' };
  const files = () => new Map<string, Buffer>([...goodFiles(), ['manifest.json', Buffer.from(JSON.stringify(manifest))], ['ui/icon.svg', Buffer.from(ICON)]]);
  const bundle = readBundle(packBundle(files()));
  assert.equal(bundle.manifest.icon, 'ui/icon.svg');
  assert.ok(bundle.files.has('ui/icon.svg'));
  assert.equal(checkBundleForRegistry(bundle), null);
  assert.deepEqual(bundleNotices(bundle.manifest), ['There is no manual (manual in the manifest). The registry site recommends a manual. The plugin can be uploaded without one']);
  assert.equal(iconFileProblem(bundle.manifest, bundle.files), null);
  assert.equal(iconFileProblem({}, new Map()), null, 'icon 을 적지 않았으면 볼 것이 없다');

  const missing = files();
  missing.delete('ui/icon.svg');
  assert.throws(() => readBundle(packBundle(missing)), (e: unknown) => e instanceof BundleError && e.code === 'bad_bundle' && /The icon file ui\/icon\.svg is missing/.test(e.message));
  const bad = files();
  bad.set('ui/icon.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>'));
  assert.throws(() => readBundle(packBundle(bad)), (e: unknown) => e instanceof BundleError && e.code === 'bad_bundle' && /ui\/icon\.svg: The icon must not contain a script element/.test(e.message));
  // icon 을 적지 않은 묶음의 ui/ 에 있는 svg 는 화면의 파일일 뿐이라 검사하지 않는다
  const plain = goodFiles();
  plain.set('ui/shape.svg', Buffer.from('<svg><script>x</script></svg>'));
  assert.equal(readBundle(packBundle(plain)).manifest.icon, undefined);
});

// ---- 플러그인 화면에서 만드는 외부 연결(032 44.2절) ----

const MCP_TOOL = { name: 'AiAkiv', kind: 'mcp', account: 'free', install: false };
const CONNECT = { connection: 'aiakiv', url: 'https://mcp.example.test/aic?project=p1', title: 'AiAkiv', messages: 'link/messages.json' };
const withConnect = (tool: Record<string, unknown>, more: Array<Record<string, unknown>> = []) => ({ ...base, requires: { os: 'any', external: [tool, ...more] } });
const TABLE = JSON.stringify({ format: MESSAGE_TABLE_FORMAT, version: '1.0.0', messages: { busy: { text: 'The server is busy. Try again later.' } } });

test('requires.external[].connect: 맞는 모양은 받고, https 아닌 주소, 사용자 정보, #, mcp 아닌 kind, 폴더 밖 messages 경로마다 까닭이 나온다', () => {
  assert.equal(checkManifest(withConnect({ ...MCP_TOOL, connect: CONNECT })), null);
  assert.equal(checkManifest(withConnect({ ...MCP_TOOL, connect: { connection: 'a.b_c-1', url: 'https://x.test/mcp' } })), null, 'title 과 messages 는 없어도 된다');
  // 시험을 위해 loopback 의 http 는 받는다(032 31.6절과 같다)
  assert.equal(checkManifest(withConnect({ ...MCP_TOOL, connect: { ...CONNECT, url: 'http://127.0.0.1:4555/mcp' } })), null);
  assert.equal(checkManifest(withConnect({ ...MCP_TOOL, connect: { ...CONNECT, url: 'http://localhost/mcp' } })), null);
  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ['mcp 아닌 kind', { ...MCP_TOOL, kind: 'web', connect: CONNECT }, /connect is only for kind "mcp"/],
    ['connect 가 객체가 아님', { ...MCP_TOOL, connect: 'https://x.test' }, /connect must be an object/],
    ['모르는 칸', { ...MCP_TOOL, connect: { ...CONNECT, headers: {} } }, /connect has unknown fields: headers/],
    ['connection 없음', { ...MCP_TOOL, connect: { url: CONNECT.url } }, /connect\.connection must be up to 64 characters/],
    ['connection 이 . 으로 시작', { ...MCP_TOOL, connect: { ...CONNECT, connection: '.hidden' } }, /connect\.connection must be/],
    ['connection 에 빗금', { ...MCP_TOOL, connect: { ...CONNECT, connection: 'a/b' } }, /connect\.connection must be/],
    ['connection 65자', { ...MCP_TOOL, connect: { ...CONNECT, connection: 'a'.repeat(65) } }, /connect\.connection must be/],
    ['Windows 장치 이름', { ...MCP_TOOL, connect: { ...CONNECT, connection: 'CON' } }, /a name Windows keeps for a device/],
    ['Windows 장치 이름과 점', { ...MCP_TOOL, connect: { ...CONNECT, connection: 'lpt1.x' } }, /a name Windows keeps for a device/],
    ['http 주소', { ...MCP_TOOL, connect: { ...CONNECT, url: 'http://mcp.example.test/aic' } }, /connect\.url must be https/],
    ['ftp 주소', { ...MCP_TOOL, connect: { ...CONNECT, url: 'ftp://mcp.example.test/aic' } }, /connect\.url must be https/],
    ['주소가 아님', { ...MCP_TOOL, connect: { ...CONNECT, url: 'mcp.example.test' } }, /connect\.url is not an address/],
    ['사용자 정보', { ...MCP_TOOL, connect: { ...CONNECT, url: 'https://user:pw@mcp.example.test/aic' } }, /connect\.url must not have user information/],
    ['빈 사용자 정보', { ...MCP_TOOL, connect: { ...CONNECT, url: 'https://@mcp.example.test/aic' } }, /connect\.url must not have user information/],
    ['# 뒤', { ...MCP_TOOL, connect: { ...CONNECT, url: 'https://mcp.example.test/aic#x' } }, /connect\.url must not have #/],
    ['끝의 # 하나', { ...MCP_TOOL, connect: { ...CONNECT, url: 'https://mcp.example.test/aic#' } }, /connect\.url must not have #/],
    ['빈칸', { ...MCP_TOOL, connect: { ...CONNECT, url: 'https://mcp.example.test/a c' } }, /connect\.url must not have spaces/],
    ['역빗금', { ...MCP_TOOL, connect: { ...CONNECT, url: 'https:\\\\user@mcp.example.test/aic' } }, /connect\.url must not have spaces, control characters or backslashes/],
    ['500자 넘음', { ...MCP_TOOL, connect: { ...CONNECT, url: `https://x.test/${'a'.repeat(CONNECT_URL_MAX)}` } }, /connect\.url is over 500 characters/],
    ['loopback 이 아닌 http', { ...MCP_TOOL, connect: { ...CONNECT, url: 'http://127.0.0.2/mcp' } }, /connect\.url must be https/],
    ['title 이 빈 글', { ...MCP_TOOL, connect: { ...CONNECT, title: ' ' } }, /connect\.title must be non-empty text/],
    ['title 101자', { ...MCP_TOOL, connect: { ...CONNECT, title: 'a'.repeat(101) } }, /connect\.title is over 100 characters/],
    ['messages 가 폴더 밖', { ...MCP_TOOL, connect: { ...CONNECT, messages: '../messages.json' } }, /connect\.messages .* must be a relative path to a message table file/],
    ['messages 가 절대 경로', { ...MCP_TOOL, connect: { ...CONNECT, messages: '/etc/messages.json' } }, /connect\.messages/],
    ['messages 에 역빗금', { ...MCP_TOOL, connect: { ...CONNECT, messages: 'link\\messages.json' } }, /connect\.messages/],
    ['messages 가 .json 이 아님', { ...MCP_TOOL, connect: { ...CONNECT, messages: 'link/messages.txt' } }, /connect\.messages/],
  ];
  for (const [what, tool, reason] of cases) assert.match(checkManifest(withConnect(tool)) ?? '받아들임', reason, what);
  // 화면이 고르는 name 과 코어가 만드는 연결 이름은 겹치지 않는다
  assert.match(checkManifest(withConnect({ ...MCP_TOOL, connect: CONNECT }, [{ ...MCP_TOOL, connect: { ...CONNECT, connection: 'other' } }])) ?? '', /two entries with connect named AiAkiv/);
  assert.match(checkManifest(withConnect({ ...MCP_TOOL, connect: CONNECT }, [{ ...MCP_TOOL, name: 'Other', connect: CONNECT }])) ?? '', /two entries that make the connection aiakiv/);
  assert.equal(checkManifest(withConnect({ ...MCP_TOOL, connect: CONNECT }, [{ ...MCP_TOOL, name: 'Other', connect: { ...CONNECT, connection: 'other' } }, MCP_TOOL])), null, 'connect 가 없는 같은 이름은 상관없다');
  assert.equal(connectUrlProblem('https://mcp.example.test/aic?project=p1&x=%20'), null, '물음표 뒤는 받는다');
  assert.deepEqual(connectMessageFiles(withConnect({ ...MCP_TOOL, connect: CONNECT }) as never), ['link/messages.json']);
});

// ---- 플러그인 화면이 코어를 거쳐 부르는 중개기(relay.md 5절 1번) ----

const RELAY_TOOL = { name: 'Company DB', kind: 'relay', account: 'none', install: true };
const RELAY = { connection: 'company-db', actions: ['read_view', 'list.views', 'Tool-2'] };

test('requires.external[].relay: kind relay 와 relay 칸이 짝이고, connection 과 actions 의 모양, 겹치는 이름과 연결마다 까닭이 나온다', () => {
  assert.equal(checkManifest(withConnect({ ...RELAY_TOOL, relay: RELAY })), null);
  assert.equal(checkManifest(withConnect({ ...RELAY_TOOL, relay: { connection: 'a.b_c-1', actions: ['x'] } })), null);
  // 중개기 항목과 connect 항목은 함께 둘 수 있다
  assert.equal(checkManifest(withConnect({ ...RELAY_TOOL, relay: RELAY }, [{ ...MCP_TOOL, connect: CONNECT }])), null);
  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ['relay 없는 kind relay', { ...RELAY_TOOL }, /of kind "relay" needs relay: \{ connection, actions \}/],
    ['relay 아닌 kind', { ...RELAY_TOOL, kind: 'mcp', relay: RELAY }, /relay is only for kind "relay"/],
    ['kind relay 에 connect', { ...RELAY_TOOL, relay: RELAY, connect: CONNECT }, /connect is only for kind "mcp"/],
    ['relay 가 객체가 아님', { ...RELAY_TOOL, relay: 'company-db' }, /relay must be an object/],
    ['모르는 칸', { ...RELAY_TOOL, relay: { ...RELAY, command: 'node' } }, /relay has unknown fields: command/],
    ['connection 없음', { ...RELAY_TOOL, relay: { actions: ['x'] } }, /relay\.connection must be up to 64 characters/],
    ['connection 에 빗금', { ...RELAY_TOOL, relay: { ...RELAY, connection: 'a/b' } }, /relay\.connection must be/],
    ['actions 없음', { ...RELAY_TOOL, relay: { connection: 'x' } }, /relay\.actions must be a non-empty list/],
    ['actions 가 빈 목록', { ...RELAY_TOOL, relay: { ...RELAY, actions: [] } }, /relay\.actions must be a non-empty list/],
    ['action 이 글이 아님', { ...RELAY_TOOL, relay: { ...RELAY, actions: [1] } }, /relay\.actions has 1, but an action name is/],
    ['action 에 빈칸', { ...RELAY_TOOL, relay: { ...RELAY, actions: ['read view'] } }, /relay\.actions has "read view"/],
    ['action 129자', { ...RELAY_TOOL, relay: { ...RELAY, actions: ['a'.repeat(129)] } }, /relay\.actions has/],
    ['계약의 도구 이름', { ...RELAY_TOOL, relay: { ...RELAY, actions: ['aic_relay_call'] } }, /must not have aic_relay_call/],
    ['같은 action 두 번', { ...RELAY_TOOL, relay: { ...RELAY, actions: ['x', 'y', 'x'] } }, /relay\.actions repeats the same action: x/],
    ['action 51개', { ...RELAY_TOOL, relay: { ...RELAY, actions: Array.from({ length: 51 }, (_, i) => `a${i}`) } }, /relay\.actions can have up to 50 entries \(51 given\)/],
  ];
  for (const [what, tool, reason] of cases) assert.match(checkManifest(withConnect(tool)) ?? '받아들임', reason, what);
  // 화면이 고르는 name 과 코어가 부르는 연결은 겹치지 않는다
  assert.match(checkManifest(withConnect({ ...RELAY_TOOL, relay: RELAY }, [{ ...RELAY_TOOL, relay: { ...RELAY, connection: 'other' } }])) ?? '', /two relay entries named Company DB/);
  assert.match(checkManifest(withConnect({ ...RELAY_TOOL, relay: RELAY }, [{ ...RELAY_TOOL, name: 'Other', relay: RELAY }])) ?? '', /two relay entries for the connection company-db/);
  // 모르는 kind 의 글에 relay 가 든다
  assert.match(checkManifest(withConnect({ ...RELAY_TOOL, kind: 'cli', relay: RELAY })) ?? '', /kind must be one of program, web, mcp, relay/);
});

// ---- AI 가 자기 대화창에서 부르는 MCP 서버(rawdev 2026-12-08, AK evt_4aeadcbe) ----

const AI_TOOL = { name: 'Acme Tools', kind: 'mcp', account: 'none', install: true, note: 'Gives the AI the Acme tools.' };
const AI = { server: 'acme-tools', command: 'npx', args: ['-y', '@acme/mcp@1.4.2'], tools: ['acme_read', 'acme_write'] };

test('requires.external[].ai: command 모양과 url 모양은 받고, 이름, 프로그램, args, url, tools, kind, 겹치는 서버마다 까닭이 나온다', () => {
  assert.equal(checkManifest(withConnect({ ...AI_TOOL, ai: AI })), null);
  assert.equal(checkManifest(withConnect({ ...AI_TOOL, ai: { server: 'A_1', command: 'uvx', tools: ['x'] } })), null, 'args 는 없어도 된다');
  for (const command of AI_SERVER_COMMANDS) assert.equal(checkManifest(withConnect({ ...AI_TOOL, ai: { ...AI, command } })), null, command);
  assert.equal(checkManifest(withConnect({ ...AI_TOOL, ai: { server: 'acme-http', url: 'https://mcp.acme.test/mcp?team=a', tools: ['acme_read'] } })), null, 'HTTP 서버');
  assert.equal(checkManifest(withConnect({ ...AI_TOOL, ai: { server: 'acme-local', url: 'http://127.0.0.1:4555/mcp', tools: ['acme_read'] } })), null, '시험용 loopback http');
  // 한 서버를 화면(connect)과 AI(ai) 둘 다 쓸 수 있고, 따로 둔 항목도 된다
  assert.equal(checkManifest(withConnect({ ...AI_TOOL, connect: CONNECT, ai: AI })), null);
  assert.equal(checkManifest(withConnect({ ...AI_TOOL, ai: AI }, [{ ...MCP_TOOL, connect: CONNECT }, { ...RELAY_TOOL, relay: RELAY }])), null);
  assert.equal(checkManifest(withConnect({ ...AI_TOOL, ai: { ...AI, args: Array.from({ length: AI_SERVER_ARGS_MAX }, () => 'a'.repeat(AI_SERVER_ARG_CHARS)) } })), null, '한도까지는 받는다');
  assert.equal(checkManifest(withConnect({ ...AI_TOOL, ai: { ...AI, tools: Array.from({ length: AI_SERVER_TOOLS_MAX }, (_, i) => `t${i}`) } })), null);
  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ['mcp 아닌 kind', { ...AI_TOOL, kind: 'program', ai: AI }, /ai is only for kind "mcp"/],
    ['relay 항목', { ...RELAY_TOOL, relay: RELAY, ai: AI }, /ai is only for kind "mcp"/],
    ['ai 가 객체가 아님', { ...AI_TOOL, ai: 'acme-tools' }, /ai must be an object/],
    ['모르는 칸', { ...AI_TOOL, ai: { ...AI, env: { KEY: 'x' } } }, /ai has unknown fields: env/],
    ['server 없음', { ...AI_TOOL, ai: { command: 'npx', tools: ['x'] } }, /ai\.server must be up to 64 characters/],
    ['server 에 점', { ...AI_TOOL, ai: { ...AI, server: 'acme.tools' } }, /ai\.server must be/],
    ['server 가 - 로 시작', { ...AI_TOOL, ai: { ...AI, server: '-acme' } }, /ai\.server must be/],
    ['server 에 빈칸', { ...AI_TOOL, ai: { ...AI, server: 'acme tools' } }, /ai\.server must be/],
    ['server 65자', { ...AI_TOOL, ai: { ...AI, server: 'a'.repeat(65) } }, /ai\.server must be/],
    ['server 가 aic', { ...AI_TOOL, ai: { ...AI, server: 'aic' } }, /ai\.server must not be aic/],
    ['server 가 대문자 AIC', { ...AI_TOOL, ai: { ...AI, server: 'AIC' } }, /ai\.server must not be aic/],
    ['Windows 장치 이름', { ...AI_TOOL, ai: { ...AI, server: 'nul' } }, /a name Windows keeps for a device/],
    ['command 와 url 둘 다', { ...AI_TOOL, ai: { ...AI, url: 'https://mcp.acme.test/mcp' } }, /has both command and url/],
    ['command 도 url 도 없음', { ...AI_TOOL, ai: { server: 'acme-tools', tools: ['x'] } }, /needs command \(with args\) .* or url/],
    ['url 이 null', { ...AI_TOOL, ai: { ...AI, url: null } }, /ai\.url must be the address as text/],
    ['command 가 null', { ...AI_TOOL, ai: { server: 'acme-tools', command: null, url: 'https://mcp.acme.test/mcp', tools: ['x'] } }, /ai\.command must be the program name as text/],
    ['목록에 없는 command', { ...AI_TOOL, ai: { ...AI, command: 'bash' } }, /ai\.command must be one of npx, uvx, node, python, python3, docker/],
    ['경로가 든 command', { ...AI_TOOL, ai: { ...AI, command: '/usr/bin/npx' } }, /ai\.command must be one of/],
    ['Windows 경로 command', { ...AI_TOOL, ai: { ...AI, command: 'C:\\tools\\npx.cmd' } }, /ai\.command must be one of/],
    ['빈칸이 든 command', { ...AI_TOOL, ai: { ...AI, command: 'npx -y' } }, /ai\.command must be one of/],
    ['args 가 목록이 아님', { ...AI_TOOL, ai: { ...AI, args: '-y @acme/mcp' } }, /ai\.args must be a list of text/],
    ['args 31개', { ...AI_TOOL, ai: { ...AI, args: Array.from({ length: AI_SERVER_ARGS_MAX + 1 }, () => 'a') } }, /ai\.args can have up to 30 entries \(31 given\)/],
    ['args 301자', { ...AI_TOOL, ai: { ...AI, args: ['a'.repeat(AI_SERVER_ARG_CHARS + 1)] } }, /ai\.args\[0\] is over 300 characters/],
    ['args 에 빈 글', { ...AI_TOOL, ai: { ...AI, args: ['-y', ''] } }, /ai\.args\[1\] must be non-empty text/],
    ['args 에 숫자', { ...AI_TOOL, ai: { ...AI, args: [1] } }, /ai\.args\[0\] must be non-empty text/],
    ['args 에 줄바꿈', { ...AI_TOOL, ai: { ...AI, args: ['-y\n@acme/mcp'] } }, /ai\.args\[0\] must not have control characters/],
    ['args 에 탭', { ...AI_TOOL, ai: { ...AI, args: ['\t'] } }, /must not have control characters/],
    ['args 에 &', { ...AI_TOOL, ai: { ...AI, args: ['-y', '@acme/mcp&calc'] } }, /ai\.args\[1\] must not have any of/],
    ['args 에 $', { ...AI_TOOL, ai: { ...AI, args: ['$HOME'] } }, /must not have any of/],
    ['args 에 %', { ...AI_TOOL, ai: { ...AI, args: ['%APPDATA%'] } }, /must not have any of/],
    ['args 에 큰따옴표', { ...AI_TOOL, ai: { ...AI, args: ['a"b'] } }, /must not have any of/],
    ['args 에 역빗금', { ...AI_TOOL, ai: { ...AI, args: ['C:\\x'] } }, /must not have any of/],
    ['args 에 |', { ...AI_TOOL, ai: { ...AI, args: ['a|b'] } }, /must not have any of/],
    ['url 에 args', { ...AI_TOOL, ai: { server: 'acme-http', url: 'https://mcp.acme.test/mcp', args: ['-y'], tools: ['x'] } }, /ai\.args goes with command/],
    ['http 주소', { ...AI_TOOL, ai: { server: 'acme-http', url: 'http://mcp.acme.test/mcp', tools: ['x'] } }, /ai\.url must be https/],
    ['사용자 정보가 든 주소', { ...AI_TOOL, ai: { server: 'acme-http', url: 'https://user:key@mcp.acme.test/mcp', tools: ['x'] } }, /ai\.url must not have user information/],
    ['주소에 &', { ...AI_TOOL, ai: { server: 'acme-http', url: 'https://mcp.acme.test/mcp?a=1&b=2', tools: ['x'] } }, /ai\.url must not have any of/],
    ['주소에 %', { ...AI_TOOL, ai: { server: 'acme-http', url: 'https://mcp.acme.test/a%20b', tools: ['x'] } }, /ai\.url must not have any of/],
    ['tools 없음', { ...AI_TOOL, ai: { server: 'acme-tools', command: 'npx' } }, /ai\.tools must be a non-empty list/],
    ['tools 가 빈 목록', { ...AI_TOOL, ai: { ...AI, tools: [] } }, /ai\.tools must be a non-empty list/],
    ['tools 51개', { ...AI_TOOL, ai: { ...AI, tools: Array.from({ length: AI_SERVER_TOOLS_MAX + 1 }, (_, i) => `t${i}`) } }, /ai\.tools can have up to 50 entries \(51 given\)/],
    ['tool 에 빈칸', { ...AI_TOOL, ai: { ...AI, tools: ['acme read'] } }, /ai\.tools has "acme read", but a tool name is/],
    ['tool 이 글이 아님', { ...AI_TOOL, ai: { ...AI, tools: [1] } }, /ai\.tools has 1/],
    ['같은 tool 두 번', { ...AI_TOOL, ai: { ...AI, tools: ['a', 'b', 'a'] } }, /ai\.tools repeats the same tool: a/],
  ];
  for (const [what, tool, reason] of cases) assert.match(checkManifest(withConnect(tool)) ?? '받아들임', reason, what);
  // 대화창에 같은 이름으로 둘을 등록할 수 없다. 대소문자만 다른 것도 겹친 것으로 본다
  assert.match(checkManifest(withConnect({ ...AI_TOOL, ai: AI }, [{ ...AI_TOOL, name: 'Other', ai: { ...AI, server: 'Acme-Tools' } }])) ?? '', /two entries with the AI server Acme-Tools/);
  assert.equal(checkManifest(withConnect({ ...AI_TOOL, ai: AI }, [{ ...AI_TOOL, name: 'Other', ai: { ...AI, server: 'acme-other' } }])), null);
});

test('묶음의 외부 연결 메시지 표: connect.messages 가 가리키는 파일만 들어가고, 없거나 표 검사를 지나지 못하면 거절한다', () => {
  const manifest = { ...base, ui: 'ui/index.html', protocol: '0.1', license: 'MIT', title: '시험', about: '시험 화면', requires: { os: 'any', external: [{ ...MCP_TOOL, connect: CONNECT }] } };
  const files = () => new Map<string, Buffer>([...goodFiles(), ['manifest.json', Buffer.from(JSON.stringify(manifest))], ['link/messages.json', Buffer.from(TABLE)]]);
  const bundle = readBundle(packBundle(files()));
  assert.ok(bundle.files.has('link/messages.json'));
  assert.equal(connectFilesProblem(bundle.manifest, bundle.files), null);
  assert.equal(bundlePathAllowed('link/messages.json', manifest as never), true);
  assert.equal(bundlePathAllowed('link/messages.json', base), false);
  const rejects = (what: string, change: (f: Map<string, Buffer>) => void, reason: RegExp) => {
    const f = files();
    change(f);
    assert.throws(() => readBundle(packBundle(f)), (e: unknown) => e instanceof BundleError && e.code === 'bad_bundle' && reason.test(e.message), what);
  };
  rejects('표 파일 없음', (f) => f.delete('link/messages.json'), /The message table file link\/messages\.json is missing/);
  rejects('표 검사를 지나지 못함', (f) => f.set('link/messages.json', Buffer.from('{"format":"x"}')), /link\/messages\.json: .*format must be aic-link-messages\/1/);
  rejects('가리키지 않는 파일', (f) => f.set('link/other.json', Buffer.from(TABLE)), /has files that cannot go into it: link\/other\.json/);
});

test('manifest 의 updates: index 나 registry 하나만 받고, 둘, 없음, 틀린 주소, 물음표, 안의 모르는 칸마다 까닭이 나온다(plugin-source-updates 1절)', () => {
  assert.equal(checkManifest({ ...base, updates: { index: 'https://example.com/aic/test.plugin.json' } }), null);
  assert.equal(checkManifest({ ...base, updates: { registry: 'https://plugins.example.com' } }), null);
  assert.equal(checkManifest({ ...base, updates: { index: 'http://127.0.0.1:8080/test.plugin.json' } }), null, '시험용으로 이 컴퓨터의 http 는 받는다');
  const cases: [string, unknown, RegExp][] = [
    ['둘 다', { index: 'https://example.com/a.json', registry: 'https://plugins.example.com' }, /updates must have exactly one of index .* or registry/],
    ['둘 다 없음', {}, /updates must have exactly one of index/],
    ['글', 'https://example.com/a.json', /updates must be an object/],
    ['목록', ['https://example.com/a.json'], /updates must be an object/],
    ['null', null, /updates must be an object/],
    ['안의 모르는 칸', { index: 'https://example.com/a.json', branch: 'main' }, /updates has unknown fields: branch/],
    ['http 인터넷 주소', { index: 'http://example.com/a.json' }, /updates\.index must be https/],
    ['사용자 정보', { registry: 'https://user:pw@plugins.example.com' }, /updates\.registry must not have user information/],
    ['#', { index: 'https://example.com/a.json#v2' }, /updates\.index must not have #/],
    ['물음표', { index: 'https://example.com/a.json?token=abc' }, /updates\.index must not have \? \(the part after \? often holds a key/],
    ['빈칸', { index: 'https://example.com/a b.json' }, /updates\.index must not have spaces/],
    ['주소 아님', { registry: 'plugins.example.com' }, /updates\.registry is not an address/],
    ['숫자', { index: 7 }, /updates\.index must be an https address/],
    ['너무 긺', { index: `https://example.com/${'a'.repeat(CONNECT_URL_MAX)}` }, /updates\.index is over 500 characters/],
    // 다른 컴퓨터의 알림에 이 주소를 넣은 설치 명령이 보인다. 셸이 다른 뜻으로 읽는 글자는 받지 않는다
    ['$( )', { index: 'https://example.com/$(calc).json' }, /updates\.index may use only letters, digits/],
    ['따옴표와 ;', { index: 'https://example.com/a";calc;".json' }, /updates\.index may use only letters, digits/],
    ['&', { registry: 'https://example.com/a&calc' }, /updates\.registry may use only letters, digits/],
    ['백틱', { index: 'https://example.com/`calc`.json' }, /updates\.index may use only letters, digits/],
    ['% 뒤가 16진이 아님', { index: 'https://example.com/%USERPROFILE%.json' }, /updates\.index may use only letters, digits/],
  ];
  for (const [what, updates, reason] of cases) assert.match(checkManifest({ ...base, updates }) ?? '받아들임', reason, what);
  assert.equal(placeUrlProblem('https://example.com/a.json'), null);
  assert.equal(placeUrlProblem('https://raw.githubusercontent.com/me/repo/main/aic/me.tool-1.0.0+build.json'), null);
  assert.equal(placeUrlProblem('https://example.com/%EA%B0%80/~me/a_b=c@d.json'), null, '%XX 와 ~ _ = @ 는 받는다');
  assert.match(placeUrlProblem('https://example.com/a.json?x=1') ?? '', /must not have \?/);
  assert.equal(connectUrlProblem('https://example.com/a.json?x=1'), null, 'connect.url 은 물음표 뒤를 그대로 받는다');
  // http 는 사설망의 IP 와 localhost 만 받는다(rawdev 2026-12-08). 범위의 처음과 끝, 바로 바깥을 본다
  const privateHttp = [
    'http://10.0.0.1/a.json',
    'http://10.255.255.254:8089/a.json',
    'http://172.16.0.1/a.json',
    'http://172.31.255.1/a.json',
    'http://192.168.0.1/a.json',
    'http://192.168.0.20:8089',
    'http://127.0.0.1:8080/a.json',
    'http://127.8.9.10/a.json',
    'http://localhost:8080/a.json',
    'http://[::1]:8080/a.json',
    'http://[fc00::1]/a.json',
    'http://[fd12:3456::7]/a.json',
  ];
  for (const url of privateHttp) assert.equal(placeUrlProblem(url), null, url);
  const publicHttp = [
    'http://8.8.8.8/a.json',
    'http://11.0.0.1/a.json',
    'http://172.15.0.1/a.json',
    'http://172.32.0.1/a.json',
    'http://192.169.0.1/a.json',
    'http://169.254.1.1/a.json',
    'http://0.0.0.0/a.json',
    'http://[fe80::1]/a.json',
    'http://[2001:db8::1]/a.json',
    'http://[::ffff:192.168.0.1]/a.json',
    'http://build.corp/a.json',
    'http://intranet/a.json',
    'http://192.168.0.1.nip.io/a.json',
  ];
  for (const url of publicHttp) assert.match(placeUrlProblem(url) ?? '받아들임', /^must be https\. http is accepted only for a private network address .* A host name cannot be checked as private, so it needs https$/, url);
  for (const url of ['https://8.8.8.8/a.json', 'https://build.corp/a.json', 'https://192.168.0.1/a.json', 'https://[2001:db8::1]/a.json']) assert.equal(placeUrlProblem(url), null, url);
  assert.equal(checkManifest({ ...base, updates: { registry: 'http://192.168.0.20:8089' } }), null);
  assert.equal(checkManifest({ ...base, updates: { index: 'http://10.0.0.5/aic/test.plugin.json' } }), null);
  // connect.url 의 규칙은 바꾸지 않았다. 사설망의 http 도 받지 않는다
  assert.match(connectUrlProblem('http://192.168.0.20:8089') ?? '', /must be https \(http is accepted only for 127\.0\.0\.1 and localhost/);

  // 사이트에 올릴 수 있고(사이트에서 받은 것은 사이트에서 새 버전을 찾는다), 묶음과 pack 은 칸을 그대로 둔다. 알림이 한 줄 붙는다
  const site = { ...base, ui: 'ui/index.html', protocol: '0.1', license: 'MIT', title: '시험', about: '시험 화면', manual: undefined, icon: undefined };
  const f = goodFiles();
  f.set('manifest.json', Buffer.from(JSON.stringify({ ...JSON.parse(f.get('manifest.json')!.toString('utf8')), updates: { index: 'https://example.com/test.plugin.json' } })));
  const bundle = readBundle(packBundle(f));
  assert.deepEqual(bundle.manifest.updates, { index: 'https://example.com/test.plugin.json' });
  assert.equal(checkBundleForRegistry(bundle), null);
  assert.equal(checkForRegistry({ ...site, updates: { registry: 'https://plugins.example.com' } }), null);
  assert.ok(bundleNotices(bundle.manifest).includes('The manifest has updates. Copies installed from a registry site get updates from that site, so updates is used only when the package is installed from a file, an address or a folder'));
  assert.equal(bundleNotices({ manual: 'docs/manual.md', icon: 'ui/icon.svg' }).length, 0);
  const bad = goodFiles();
  bad.set('manifest.json', Buffer.from(JSON.stringify({ ...JSON.parse(bad.get('manifest.json')!.toString('utf8')), updates: { index: 'http://example.com/x.json' } })));
  assert.throws(() => readBundle(packBundle(bad)), (e: unknown) => e instanceof BundleError && e.code === 'bad_manifest' && /updates\.index must be https/.test(e.message));
});
