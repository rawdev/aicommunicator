// 034 플러그인 소개와 권하기. manifest 의 소개, 예, 실행 환경의 검사, 코어가 모은 목록, 작업 만들기, 패키지 찾기(7절).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_ID, checkManifest, currentOs, Engine, firstSentence, loadPluginPackages, makePlugin, OS_NOTE, runsOnThisOs, type LoadedPlugin, type Manifest } from '../../packages/core/src/index.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';
import { runner, story, world } from './helpers.ts';

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures');
const temps: string[] = [];
/** tests/fixtures 아래의 임시 폴더. 시험이 끝나면 지운다. 시험 파일은 따로 프로세스에서 함께 돌므로 이름이 겹치지 않게 한다. */
const tempDir = (name: string) => {
  const dir = fs.mkdtempSync(path.join(fixturesDir, `tmp-${name}-`));
  temps.push(dir);
  return dir;
};
after(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const base = { id: 'test.xx', version: '0.1.0', dataVersion: 1, logic: 'logic.js' };
/** 지금 운영체제가 아닌 운영체제 하나. */
const otherOs = currentOs() === 'linux' ? 'macos' : 'linux';

/** 쪽지 시험 플러그인의 논리에 다른 manifest 를 붙인다. */
const withManifest = (m: Partial<Manifest> & { id: string }): LoadedPlugin => makePlugin({ ...fixture.manifest, ...m } as Manifest, fixture.code);

test('소개, 예, 실행 환경은 없어도 되고, 맞는 모양이면 받는다', () => {
  assert.equal(checkManifest(base), null);
  assert.equal(
    checkManifest({
      ...base,
      about: '가'.repeat(1000),
      examples: Array.from({ length: 5 }, () => ({ ask: '나'.repeat(300), does: '다'.repeat(300) })),
      requires: {
        os: ['windows', 'linux'],
        external: Array.from({ length: 10 }, (_, i) => ({ name: '라'.repeat(100), kind: (['program', 'web', 'mcp'] as const)[i % 3], account: (['none', 'free', 'paid'] as const)[i % 3], install: i % 2 === 0, note: '마'.repeat(200) })),
      },
    }),
    null,
  );
  assert.equal(checkManifest({ ...base, requires: { os: 'any', external: [] } }), null);
  assert.equal(checkManifest({ ...base, requires: {} }), null, 'requires 의 빠진 칸은 any 와 빈 목록으로 본다');
  assert.equal(checkManifest({ ...base, requires: { os: 'any', external: [{ name: 'Figma', kind: 'web', account: 'free', install: false }] } }), null, 'note 는 없어도 된다');
});

test('틀린 모양은 까닭을 알린다: 길이를 넘음, 글이 아님, ask 나 does 가 없음, 모르는 값', () => {
  const cases: Array<[string, object, RegExp]> = [
    ['about 1,001자', { about: '가'.repeat(1001) }, /about is over 1,000 characters \(1001 characters\)/],
    ['about 이 글이 아님', { about: 3 }, /about must be non-empty text/],
    ['about 이 빈 글', { about: '  ' }, /about must be non-empty text/],
    ['examples 가 목록이 아님', { examples: { ask: 'a', does: 'b' } }, /examples must be a list of \{ ask, does \}/],
    ['examples 여섯 개', { examples: Array.from({ length: 6 }, () => ({ ask: 'a', does: 'b' })) }, /up to 5 entries \(6 given\)/],
    ['ask 가 없음', { examples: [{ does: 'b' }] }, /examples\[0\]\.ask must be non-empty text/],
    ['does 가 없음', { examples: [{ ask: 'a' }, { ask: 'a' }] }, /examples\[0\]\.does must be non-empty text/],
    ['ask 301자', { examples: [{ ask: '가'.repeat(301), does: 'b' }] }, /examples\[0\]\.ask is over 300 characters/],
    ['예에 모르는 칸', { examples: [{ ask: 'a', does: 'b', why: 'c' }] }, /examples\[0\] has unknown fields: why/],
    ['requires 가 객체가 아님', { requires: 'any' }, /requires must be an object/],
    ['requires 에 모르는 칸', { requires: { os: 'any', extrenal: [] } }, /requires has unknown fields: extrenal/],
    ['os 가 모르는 값', { requires: { os: ['android'] } }, /requires\.os has an unknown operating system: "android"/],
    ['os 가 빈 목록', { requires: { os: [] } }, /requires\.os must be "any" or a list/],
    ['os 가 글이지만 any 가 아님', { requires: { os: 'windows' } }, /requires\.os must be "any" or a list/],
    ['os 반복', { requires: { os: ['linux', 'linux'] } }, /repeats the same operating system/],
    ['external 이 목록이 아님', { requires: { external: {} } }, /requires\.external must be a list of external tools/],
    ['external 열한 개', { requires: { external: Array.from({ length: 11 }, () => ({ name: 'a', kind: 'web', account: 'none', install: false })) } }, /up to 10 entries \(11 given\)/],
    ['kind 가 모르는 값', { requires: { external: [{ name: 'a', kind: 'app', account: 'none', install: false }] } }, /requires\.external\[0\]\.kind must be one of program, web, mcp/],
    ['account 가 모르는 값', { requires: { external: [{ name: 'a', kind: 'web', account: 'trial', install: false }] } }, /requires\.external\[0\]\.account must be one of none, free, paid/],
    ['install 이 참거짓이 아님', { requires: { external: [{ name: 'a', kind: 'web', account: 'none', install: 'yes' }] } }, /install must be true or false/],
    ['name 이 없음', { requires: { external: [{ kind: 'web', account: 'none', install: false }] } }, /requires\.external\[0\]\.name must be non-empty text/],
    ['name 101자', { requires: { external: [{ name: '가'.repeat(101), kind: 'web', account: 'none', install: false }] } }, /name is over 100 characters/],
    ['note 201자', { requires: { external: [{ name: 'a', kind: 'web', account: 'none', install: false, note: '가'.repeat(201) }] } }, /note is over 200 characters/],
    ['도구에 모르는 칸', { requires: { external: [{ name: 'a', kind: 'web', account: 'none', install: false, url: 'x' }] } }, /requires\.external\[0\] has unknown fields: url/],
  ];
  for (const [what, extra, reason] of cases) assert.match(checkManifest({ ...base, ...extra }) ?? '받아들임', reason, what);
  assert.match(checkManifest({ version: '1', logic: 'x' }) ?? '', /manifest has no id/);
});

test('PluginRunner.load 는 모양이 틀린 manifest 의 패키지를 올리지 않고 까닭과 폴더를 알린다', () => {
  const dir = tempDir('load');
  fs.copyFileSync(path.join(fixturesDir, 'plugin-fixture/logic.js'), path.join(dir, 'logic.js'));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...base, requires: { os: 'any', external: [{ name: 'Figma', kind: 'site', account: 'free', install: false }] } }));
  assert.throws(() => runner.load(dir), (e: Error) => /kind must be one of program, web, mcp/.test(e.message) && e.message.includes(dir));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...base, about: '쪽지를 적는다', examples: [{ ask: '적고 싶다', does: '쪽지를 더한다' }] }));
  assert.equal(runner.load(dir).manifest.about, '쪽지를 적는다');
});

test('코어의 목록: 소개가 있으면 함께, 없으면 이름만, 실행 환경이 없으면 any 와 빈 목록, 운영체제가 맞지 않으면 알림이 붙는다', async () => {
  const about = withManifest({
    id: 'aic.about',
    title: '소개 쪽지',
    about: '쪽지를 적는 화면이다',
    examples: [
      { ask: '하나', does: '일' },
      { ask: '둘', does: '이' },
      { ask: '셋', does: '삼' },
    ],
    requires: { os: [otherOs], external: [{ name: 'Figma', kind: 'web', account: 'free', install: false, note: '그림을 그린다' }] },
  });
  const w = await world('sqlite::memory:', [story, fixture, about]);
  const list = w.engine.availablePlugins();
  assert.deepEqual(
    list.map((p) => p.package),
    ['aic.about', 'aic.fixture', 'aic.story'],
    '패키지 id 차례다',
  );
  assert.deepEqual(list[0], {
    package: 'aic.about',
    title: '소개 쪽지',
    version: '0.1.0',
    about: '쪽지를 적는 화면이다',
    examples: about.manifest.examples,
    requires: about.manifest.requires,
    osNote: OS_NOTE,
    license: fixture.manifest.license,
    maker: { kind: 'official' },
  });
  assert.deepEqual(list[1], { package: 'aic.fixture', title: '쪽지', version: '0.1.0', requires: { os: 'any', external: [] }, license: fixture.manifest.license, maker: { kind: 'official' } }, '소개가 없으면 이름만 나오고 오류가 아니다');
  assert.equal(list[2].about, story.manifest.about);
  assert.equal(OS_NOTE, 'does not run on the operating system of this computer');

  // 운영체제 이름은 process.platform 에서 온다
  assert.equal(currentOs('win32'), 'windows');
  assert.equal(currentOs('darwin'), 'macos');
  assert.equal(currentOs('linux'), 'linux');
  assert.equal(currentOs('freebsd'), null);
  assert.equal(runsOnThisOs({ os: ['windows'], external: [] }, 'win32'), true);
  assert.equal(runsOnThisOs({ os: ['macos', 'linux'], external: [] }, 'win32'), false);
  assert.equal(runsOnThisOs({ os: 'any', external: [] }, 'freebsd'), true);
  assert.equal(runsOnThisOs({ os: ['linux'], external: [] }, 'freebsd'), false);
});

test('list_plugins 는 설치된 전체이고 작업을 주면 이미 있는 인스턴스 id 를 함께 적는다. describe_document 는 전체를 싣지 않는다(037 2절)', async () => {
  const w = await world('sqlite::memory:', [story, fixture]);
  const first = await w.reads.listPlugins(w.ai);
  const pick = (d: { plugins: Array<{ package: string; about?: string; instances?: string[] }> }, pkg: string) => d.plugins.find((p) => p.package === pkg)!;
  assert.deepEqual(pick(first, 'aic.story').instances, ['p1']);
  assert.deepEqual(pick(first, 'aic.fixture').instances, []);
  // 목록은 짧은 모양이다(rawdev 2026-12-10). 소개 전체는 full 로 고른 패키지만이다
  assert.equal(pick(first, 'aic.story').about, undefined);
  assert.equal((pick(first, 'aic.story') as { purpose?: string }).purpose, firstSentence(story.manifest.about!));
  const full = await w.reads.listPlugins(w.ai, { full: ['aic.story'] });
  assert.deepEqual(full.plugins.map((p) => p.package), ['aic.story']);
  assert.equal(pick(full, 'aic.story').about, story.manifest.about);
  assert.deepEqual(pick(full, 'aic.story').instances, ['p1']);
  assert.equal('availablePlugins' in (await w.reads.describeDocument(w.ai)), false);
  const added = await w.engine.addInstance(w.ai, { requestId: 'add-1', base: await w.latest(), package: 'aic.fixture' });
  assert.equal(added.ok, true, JSON.stringify(added));
  const again = await w.reads.listPlugins(w.ai);
  const fixtureIds = (await w.reads.describeDocument(w.ai)).instances.filter((i) => i.package === 'aic.fixture').map((i) => i.id);
  assert.equal(fixtureIds.length, 1);
  assert.deepEqual(pick(again, 'aic.fixture').instances, fixtureIds);
  assert.deepEqual(pick(again, 'aic.story').instances, ['p1']);
});

test('작업을 만들 때 플러그인을 고르지 않으면 올린 패키지가 하나일 때만 그것이고, 둘 이상이면 INVALID_INPUT 과 목록이다', async () => {
  const one = await world('sqlite::memory:', [fixture]);
  const made = await one.engine.createDocument({ participant: AI_ID }, { title: '하나' });
  assert.equal((await one.reads.describeDocument({ documentId: made.documentId, participant: AI_ID })).id, 'aic.fixture', '스토리가 아니라 올린 하나로 만든다');

  const two = await world('sqlite::memory:', [story, fixture]);
  await assert.rejects(
    () => two.engine.createDocument({ participant: AI_ID }, { title: '둘' }),
    (e: { code: string; message: string; details: { availablePlugins: Array<{ package: string }> } }) =>
      e.code === 'INVALID_INPUT' && /aic\.fixture, aic\.story/.test(e.message) && e.details.availablePlugins.map((p) => p.package).join() === 'aic.fixture,aic.story',
  );
  const chosen = await two.engine.createDocument({ participant: AI_ID }, { title: '고름', plugin: 'aic.story' });
  assert.equal((await two.reads.describeDocument({ documentId: chosen.documentId, participant: AI_ID })).id, 'aic.story');
  await assert.rejects(
    () => two.engine.createDocument({ participant: AI_ID }, { title: '없음', plugin: 'aic.none' }),
    (e: { code: string; details: { availablePlugins: unknown[] } }) => e.code === 'TARGET_NOT_FOUND' && e.details.availablePlugins.length === 2,
  );

  const storage = one.storage;
  const bare = new Engine(storage, runner, new Map());
  await assert.rejects(() => bare.createDocument({ participant: AI_ID }, { title: '빈 코어' }), (e: { code: string }) => e.code === 'TARGET_NOT_FOUND');
});

test('패키지 찾기: plugin-* 가운데 manifest 와 빌드가 있는 것만 올리고, 빌드가 없거나 틀린 것은 건너뛴 줄이 나온다', () => {
  const dir = tempDir('packages');
  const logic = fs.readFileSync(path.join(fixturesDir, 'plugin-fixture/logic.js'), 'utf8');
  const pkg = (name: string, manifest: object | null, files: Record<string, string> = {}) => {
    fs.mkdirSync(path.join(dir, name, 'dist'), { recursive: true });
    if (manifest) fs.writeFileSync(path.join(dir, name, 'manifest.json'), JSON.stringify(manifest));
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name, f), text);
  };
  pkg('plugin-alpha', { ...base, id: 'test.alpha', logic: 'dist/logic.js' }, { 'dist/logic.js': logic });
  pkg('plugin-beta', { ...base, id: 'test.beta', logic: 'dist/logic.js' });
  pkg('plugin-sdk', null, { 'index.ts': '' });
  pkg('plugin-gamma', { ...base, id: 'test.gamma', about: '가'.repeat(1001) }, { 'logic.js': logic });
  pkg('plugin-delta', null, { 'manifest.json': '{ 깨진 json' });
  pkg('other-epsilon', { ...base, id: 'test.epsilon' }, { 'logic.js': logic });
  fs.writeFileSync(path.join(dir, 'plugin-file.txt'), '폴더가 아님');

  const found = loadPluginPackages(runner, dir);
  assert.deepEqual([...found.plugins.keys()], ['test.alpha']);
  assert.equal(found.plugins.get('test.alpha')!.dir, path.join(dir, 'plugin-alpha'));
  assert.equal(found.skipped.length, 3, found.skipped.join('\n'));
  assert.match(found.skipped.find((l) => l.includes('plugin-beta'))!, /there is no build \(dist\/logic\.js\)/);
  assert.match(found.skipped.find((l) => l.includes('plugin-gamma'))!, /about is over 1,000 characters/);
  assert.match(found.skipped.find((l) => l.includes('plugin-delta'))!, /could not read the manifest/);
  assert.equal(found.skipped.some((l) => l.includes('plugin-sdk') || l.includes('epsilon')), false, 'manifest 가 없는 폴더와 plugin- 가 아닌 폴더는 말없이 지나간다');
});

test('패키지 찾기: 같은 패키지 id 가 둘이면 던져서 코어를 켜지 않는다', () => {
  const dir = tempDir('same');
  const logic = fs.readFileSync(path.join(fixturesDir, 'plugin-fixture/logic.js'), 'utf8');
  for (const name of ['plugin-one', 'plugin-two']) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, 'manifest.json'), JSON.stringify({ ...base, id: 'test.same' }));
    fs.writeFileSync(path.join(dir, name, 'logic.js'), logic);
  }
  assert.throws(() => loadPluginPackages(runner, dir), /Package id test\.same appears twice: plugin-one, plugin-two/);
});

test('열리지 않는 인스턴스와 같은 버전인데 코드가 바뀐 인스턴스를 알린다(036 9절, 14.4절)', async () => {
  const w = await world('sqlite::memory:', [story]);
  const reopen = (plugins: LoadedPlugin[]) => new Engine(w.storage, runner, new Map(plugins.map((p) => [p.manifest.id, p])));
  const notice = async (engine: Engine) => (await w.storage.transaction(w.documentId, (tx) => engine.instanceInfos(tx)))[0];

  assert.equal((await notice(w.engine)).notice, undefined);
  assert.deepEqual(await w.engine.unopenableInstances(), []);

  // 같은 버전인데 코드가 다르면 알리기만 한다
  const changed = makePlugin(story.manifest, `${story.code}\n// 고침`, story.dir);
  const n1 = await notice(reopen([changed]));
  assert.match(n1.notice ?? '', /is the same version as when this instance was written, but its code changed/);
  assert.equal(n1.unopenable, undefined);
  assert.deepEqual(await reopen([changed]).unopenableInstances(), []);

  // 플러그인이 없거나, 낮거나, 데이터 버전이 다르면 열리지 않는다
  const cases: [LoadedPlugin[], RegExp][] = [
    [[], /is not on this computer, so it does not open/],
    [[makePlugin({ ...story.manifest, version: '0.0.1' }, story.code)], /this computer has 0\.0\.1, so it cannot be edited/],
    [[makePlugin({ ...story.manifest, dataVersion: 99 }, story.code)], /has data version 99, so it does not open/],
  ];
  for (const [plugins, reason] of cases) {
    const engine = plugins.length === 0 ? new Engine(w.storage, runner, new Map()) : reopen(plugins);
    const n = await notice(engine);
    assert.equal(n.unopenable, true);
    assert.match(n.notice ?? '', reason);
    const list = await engine.unopenableInstances();
    assert.equal(list.length, 1);
    assert.equal(list[0].document, w.documentId);
    assert.match(list[0].notice, reason);
  }
});
