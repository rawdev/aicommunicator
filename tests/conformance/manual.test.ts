// 037 플러그인 설명서 두 단계. 예제 내보내기(5.2절)가 참여자 이름, 도구, 연결 정의, 인증 값, 사람이 고른 연결 설정, 실행 기록의 원문을
// 빼는지, 코어의 읽기(5.3절)가 설명서와 예제를 파일에서만 읽고 설치되지 않은 플러그인을 알리는지, describe_document 의 화면 사용법(4절)을 본다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OperationOk, RecordId } from '@aic/protocol';
import { checkSample, sampleNarrative, type SampleFile } from '../../packages/manifest/src/index.ts';
import {
  AI_ID,
  Auth,
  Engine,
  exportSample,
  firstSentence,
  fixedConnections,
  Generations,
  HUMAN_ID,
  LINK_GUIDE,
  LINK_PURPOSE,
  Links,
  Manuals,
  MemorySecretStore,
  openStorage,
  pluginDocs,
  Reads,
  Switches,
  type InstanceContent,
  type LoadedPlugin,
} from '../../packages/core/src/index.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';
import { ok, runner, story } from './helpers.ts';

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures');
const temps: string[] = [];
/** tests/fixtures 아래의 임시 폴더. 시험이 끝나면 지운다. */
const tempDir = (name: string) => {
  const dir = fs.mkdtempSync(path.join(fixturesDir, `tmp-${name}-`));
  temps.push(dir);
  return dir;
};
after(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

let n = 0;
const rid = () => `m-${(n += 1)}`;
const SECRET = 'Bearer SECRET-TOKEN-0451';
const URL = 'http://md-folder.test/mcp';

/**
 * 실제 이름이 붙은 참여자 셋(사람 둘, AI 하나)과 스토리 작업 하나. AI 와 두 사람이 고치고, 사람이 결과물에서 골라 AI 가 고치며,
 * 외부 연결을 더해 옮긴 뒤 보낸다. 사람이 고른 연결 설정은 links.ts 가 쓰는 것과 같은 모양의 revision 으로 넣는다.
 */
async function namedWork() {
  const storage = await openStorage('sqlite::memory:');
  await storage.ensureParticipants([
    { id: HUMAN_ID, kind: 'human', name: '김철수' },
    { id: AI_ID, kind: 'ai', name: '클로드 비서' },
    { id: 'human-2', kind: 'human', name: '이영희' },
  ]);
  await new Auth(storage).ensureDefaults();
  const engine = new Engine(storage, runner, new Map([[story.manifest.id, story]]));
  engine.connections = fixedConnections({ 'md-folder': { transport: 'http', url: URL, title: 'md 폴더' } });
  const reads = new Reads(engine);
  const tool = { name: 'claude-code', version: '9.9.9' };
  const made = await engine.createDocument({ participant: AI_ID, tool }, { title: '예제 작업', plugin: 'aic.story' });
  const doc = made.documentId;
  const ai = { documentId: doc, participant: AI_ID, tool };
  const human = { documentId: doc, participant: HUMAN_ID };
  const other = { documentId: doc, participant: 'human-2' };
  const latest = () => storage.transaction(doc, async (t) => (await t.latestRevision())!);

  const r1 = ok(
    await engine.apply(ai, {
      requestId: rid(),
      base: made.revision,
      humanWords: '철수와 장면 하나를 적어 줘',
      steps: [
        { op: 'node.add', as: '$철수', input: { name: '철수', kind: '인물' } },
        { op: 'row.add', as: '$장면', input: { list: 'scene', lines: ['[철수]($철수)가 역에 닿는다'] } },
      ],
    }),
  );
  ok(await engine.apply(human, { requestId: rid(), base: r1.revision, steps: [{ op: 'node.add', input: { name: '영희', kind: '인물' } }] }));
  ok(await engine.apply(other, { requestId: rid(), base: await latest(), steps: [{ op: 'node.add', input: { name: '냇가', kind: '장소' } }] }));

  // 결과물에서 사람이 고르고 말한 것을 원인으로 AI 가 고친다
  const gens = new Generations(engine, reads);
  const g = await gens.begin(ai, { requestId: rid(), base: await latest(), scope: null, medium: 'text' });
  assert.ok(g.ok, JSON.stringify(g));
  const scene = r1.ids.$장면;
  const f = await gens.finish(ai, { generation: g.generation, body: `<<${scene}>>\n철수가 역에 닿았다.` });
  assert.ok(f.ok, JSON.stringify(f));
  const a = await gens.readArtifact(human, f.artifact);
  const start = a.text.indexOf('역에');
  const sel = await gens.select(human, { artifact: f.artifact, start, end: start + 2, text: '역에', words: '역이 아니라 냇가야' });
  assert.equal(sel.ok, true, JSON.stringify(sel));
  ok(await engine.apply(ai, { requestId: rid(), base: await latest(), selection: (sel as { selection: string }).selection, steps: [{ op: 'node.add', input: { name: '돌다리', kind: '장소' } }] }));

  // 외부 연결을 더하고 옮긴 뒤 보낸다. 인증 값은 연결의 비밀값에만 있다
  const server = new LinkTestServer();
  const links = new Links(engine, { transports: () => server.connect(), secrets: new MemorySecretStore({ 'md-folder': { headers: { Authorization: SECRET } } }) });
  const added = ok(await engine.addInstance(ai, { requestId: rid(), base: await latest(), connection: 'md-folder' })) as OperationOk & { instance: RecordId };
  const sw = new Switches(engine);
  const p = await sw.propose(ai, { requestId: rid(), base: await latest(), to: added.instance });
  assert.ok(p.ok, JSON.stringify(p));
  const c = await sw.act(human, { requestId: rid(), base: await latest(), proposal: p.proposal.id, action: 'agree' });
  assert.ok(c.ok && c.switched, JSON.stringify(c));
  const sent = await links.send(ai, { requestId: rid(), artifact: f.artifact, label: '수채화', instructions: '수채화로 그려 줘' });
  assert.equal(sent.ok, true, JSON.stringify(sent));

  // 사람이 고른 연결 설정(032 32절). Links.chooseOption 이 쓰는 revision 과 같은 모양이다
  await storage.transaction(doc, async (tx) => {
    const rec = (await engine.history.commonState(tx)).get(added.instance)!;
    const before = rec.content as InstanceContent;
    await engine.history.appendCommonRevision(
      tx,
      {
        kind: 'instance',
        participant: HUMAN_ID,
        requestId: 'opt-1',
        cause: { chooseOption: { instance: added.instance, field: 'project', from: null, to: 'proj-secret-42' } },
        summary: `연결 설정 바꿈: ${added.instance} 의 project 를 고르지 않음 에서 proj-secret-42 으로(사람이 고름)`,
        changes: [{ record: added.instance, type: 'instance', owner: null, before, after: { ...before, chosen: { project: 'proj-secret-42' } } }],
      },
      [],
    );
  });
  await links.close();
  return { storage, engine, reads, doc, ai, human, link: added.instance, artifact: f.artifact };
}

test('예제 내보내기: 참여자 이름은 사람, AI 와 번호로 바꾸고 도구, 시각, 요청 id, 연결 정의, 인증 값, 고른 설정 값, 실행 기록의 원문은 넣지 않는다(037 5.2절)', async () => {
  const w = await namedWork();
  const sample = await exportSample(w.engine, w.human);
  assert.equal(checkSample(sample), null, '내보낸 것은 예제 검사를 지난다');
  const text = JSON.stringify(sample);
  for (const hidden of ['김철수', '이영희', '클로드 비서', 'claude-code', '9.9.9', SECRET, 'SECRET-TOKEN', URL, 'md-folder.test', 'proj-secret-42', '수채화로 그려 줘', 'createdAt', 'requestId', 'human-1', 'ai-1', 'human-2']) {
    assert.ok(!text.includes(hidden), `${hidden} 이 들어 있다`);
  }
  assert.equal(sample.format, 'aic-sample/1');
  assert.equal(sample.title, '예제 작업');
  assert.deepEqual(sample.plugins, [{ package: 'aic.story', version: story.manifest.version, title: story.manifest.title }], '외부 연결은 플러그인 목록에 넣지 않는다');
  assert.deepEqual(
    sample.instances.map((i) => [i.id, i.package, i.connection ?? null]),
    [
      ['p1', 'aic.story', null],
      [w.link, 'aic.link', 'md-folder'],
    ],
  );

  const who = sample.revisions.map((r) => r.who);
  // 새로 내보내는 예제의 참여자 값은 영어다(999 4.2절). 옛 "사람", "코어" 는 manifest 의 검사가 받는다
  assert.deepEqual([...new Set(who)].sort(), ['AI', 'Person', 'Person 2']);
  assert.equal(sample.revisions[0].kind, 'init');
  assert.equal(sample.revisions[0].who, 'AI');
  assert.ok(sample.revisions.every((r) => r.kind !== 'merge'), '합치기는 원래 변경과 겹치므로 넣지 않는다');
  // 사람의 말은 시각 없이, 조작은 원문 그대로 남는다
  const first = sample.revisions.find((r) => r.cause?.humanWords)!;
  assert.deepEqual(first.cause!.humanWords, [{ text: '철수와 장면 하나를 적어 줘', source: 'relayed_by_ai' }]);
  assert.deepEqual(first.operations!.map((o) => o.op), ['node.add', 'row.add']);
  // 결과물에서 고른 선택은 고른 글과 사람의 말로 펼친다
  const selected = sample.revisions.find((r) => r.cause?.selection)!;
  assert.deepEqual(selected.cause!.selection, { kind: 'artifact', artifact: w.artifact, text: '역에', said: '역이 아니라 냇가야', records: selected.cause!.selection!.records });
  // 옮기기와 인스턴스 더하기
  assert.ok(sample.revisions.some((r) => r.kind === 'switch' && r.cause?.switch?.to === w.link));
  assert.ok(sample.revisions.some((r) => r.cause?.instance?.action === 'add' && r.cause.instance.connection === 'md-folder'));
  // 사람이 고른 연결 설정은 칸 이름만 남고 값은 감춘다
  const option = sample.revisions.find((r) => r.cause?.instance?.action === 'option')!;
  assert.equal(option.who, 'Person');
  assert.deepEqual(option.cause!.instance, { action: 'option', instance: w.link, field: 'project' });
  assert.equal(option.summary, `Connection setting changed: the person chose project of ${w.link}`);
  assert.deepEqual((option.changes[0].after as InstanceContent).chosen, { project: '(value chosen by the person)' });
  // 실행 기록은 종류와 상태와 이름만이다
  assert.deepEqual(sample.transmissions, [{ instance: w.link, kind: 'send', status: 'done', label: '수채화' }]);
  // 생성은 revision 이 아니므로 따로 남는다. 범위와 구간 이름만이고 결과물 본문은 넣지 않는다(037 8절)
  assert.equal(sample.generations?.length, 1);
  const made = sample.generations![0];
  assert.equal(made.artifact, w.artifact);
  assert.equal(made.who, 'AI');
  assert.equal(made.instance, 'p1');
  assert.equal(made.sections.length, 1);
  assert.ok(sample.revisions.some((r) => r.revision === made.after), '만든 상태의 revision 이 예제에 있다');
  assert.ok(!text.includes('철수가 역에 닿았다'), '결과물 본문은 넣지 않는다');
  const story_ = sampleNarrative(sample);
  assert.match(story_, new RegExp(`AI: made artifact ${w.artifact} \\(text\\) from this state \\(screen p1, whole scope, sections `));

  // 그 작업의 참여자만, 있는 작업만 내보낸다. 엔진의 내보내기는 AI 도 할 수 있고 사람 키로만 받는 것은 호스트 API 다
  assert.equal((await exportSample(w.engine, w.ai)).revisions.length, sample.revisions.length);
  await assert.rejects(() => exportSample(w.engine, { documentId: w.doc, participant: 'nobody' }), (e: { code: string }) => e.code === 'PERMISSION_DENIED');
  await assert.rejects(() => exportSample(w.engine, { documentId: 'doc-none', participant: HUMAN_ID }), (e: { code: string }) => e.code === 'TARGET_NOT_FOUND');
  await w.storage.close();
});

test('describe_document 의 guides: 활성 인스턴스가 있는 패키지마다 한 번, 편집 인스턴스의 것이 먼저, 외부 연결은 LINK_GUIDE, 코어에 없는 패키지는 note(037 4절)', async () => {
  const storage = await openStorage('sqlite::memory:');
  await new Auth(storage).ensureDefaults();
  const engine = new Engine(storage, runner, new Map([story, fixture].map((p) => [p.manifest.id, p])));
  engine.connections = fixedConnections({ vendor: { transport: 'http', url: 'http://vendor.test/mcp' } });
  const reads = new Reads(engine);
  const made = await engine.createDocument({ participant: AI_ID }, { title: '화면 셋', plugin: 'aic.fixture' });
  const ai = { documentId: made.documentId, participant: AI_ID };
  const latest = () => storage.transaction(made.documentId, async (t) => (await t.latestRevision())!);
  const describe = runner.call(fixture, 'describe', []);
  const first = await reads.describeDocument(ai);
  assert.deepEqual(first.guides, [{ package: 'aic.fixture', title: '쪽지', aiGuide: describe.aiGuide }]);
  assert.equal('aiGuide' in first, false);
  assert.equal('availablePlugins' in first, false);
  assert.ok(first.operations.length > 0, '편집 인스턴스의 조작은 그대로다');

  for (const req of [{ package: 'aic.story' }, { package: 'aic.story' }, { connection: 'vendor' }]) ok(await engine.addInstance(ai, { requestId: rid(), base: await latest(), ...req }));
  const again = await reads.describeDocument(ai);
  assert.deepEqual(
    again.guides!.map((g) => g.package),
    ['aic.fixture', 'aic.link', 'aic.story'],
  );
  // 편집 화면이 아닌 화면은 이름, 한 줄 소개, 전체를 읽는 방법만이다(rawdev 2026-12-09). 전체는 describeForms 로 읽는다
  assert.deepEqual(again.guides![1], { package: 'aic.link', title: 'External connection', purpose: LINK_PURPOSE, fullGuide: 'describe_document guides: ["aic.link"]' });
  assert.deepEqual(again.guides![2], { package: 'aic.story', title: story.manifest.title, purpose: firstSentence(story.manifest.about!), fullGuide: 'describe_document guides: ["aic.story"]' });
  const full = (await reads.describeForms(ai, { guides: ['aic.link', 'aic.story'] })).guides as Array<{ aiGuide?: string }>;
  assert.equal(full[0].aiGuide, LINK_GUIDE);
  assert.equal(full[1].aiGuide, runner.call(story, 'describe', []).aiGuide);
  assert.equal('guides' in (await reads.describeDocument(ai, { guides: false })), false, 'list_documents 처럼 이름만 필요하면 만들지 않는다');
  assert.deepEqual(reads.packageGuide('aic.link'), { package: 'aic.link', title: 'External connection', aiGuide: LINK_GUIDE });
  assert.equal(reads.packageGuide('aic.none'), null);

  // 스토리가 없는 코어로 다시 열면 그 패키지의 사용법 대신 알림이 있다
  const without = new Reads(new Engine(storage, runner, new Map([[fixture.manifest.id, fixture]])));
  const missing = (await without.describeDocument(ai)).guides!.find((g) => g.package === 'aic.story')!;
  assert.deepEqual(missing, { package: 'aic.story', title: 'aic.story', note: 'This plugin is not in the core on this computer, so its usage could not be included' });
  await storage.close();
});

/** 쪽지 시험 플러그인을 임시 폴더로 복사하고 설명서와 예제를 붙인다. 예제 하나는 스토리와 설치되지 않은 플러그인도 쓴다. */
function fixtureWithDocs(sample: SampleFile, extra: Record<string, unknown> = {}): LoadedPlugin {
  const dir = tempDir('manual');
  fs.copyFileSync(path.join(fixturesDir, 'plugin-fixture', 'logic.js'), path.join(dir, 'logic.js'));
  const manifest = {
    ...fixture.manifest,
    manual: 'docs/manual.md',
    samples: [
      { id: 'first', title: '쪽지 두 장', about: '쪽지를 적고 지운다', file: 'samples/first.json' },
      { id: 'broken', title: '깨진 예제', about: '손으로 쓴 이야기', file: 'samples/broken.json' },
    ],
    ...extra,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.mkdirSync(path.join(dir, 'samples'));
  fs.writeFileSync(path.join(dir, 'docs', 'manual.md'), '# 쪽지 설명서\n\n쪽지는 note.add 로 더한다.\n');
  fs.writeFileSync(path.join(dir, 'samples', 'first.json'), JSON.stringify(sample));
  fs.writeFileSync(path.join(dir, 'samples', 'broken.json'), '사람: 쪽지를 적어 줘\nAI: 적었다');
  return runner.load(dir);
}

test('설명서와 예제 읽기: 파일만 읽고, 예제는 사람의 말과 AI 가 한 일의 차례 글이며 설치되지 않은 플러그인과 깨진 예제를 알린다(037 5.3절)', async () => {
  // 쪽지와 스토리를 함께 쓴 작업을 내보내 예제로 쓴다. 설치되지 않은 플러그인 하나를 더 적는다
  const storage = await openStorage('sqlite::memory:');
  await new Auth(storage).ensureDefaults();
  const engine0 = new Engine(storage, runner, new Map([fixture, story].map((p) => [p.manifest.id, p])));
  const made = await engine0.createDocument({ participant: AI_ID }, { title: '쪽지 예제', plugin: 'aic.fixture' });
  const ai = { documentId: made.documentId, participant: AI_ID };
  ok(await engine0.apply(ai, { requestId: rid(), base: made.revision, humanWords: '쪽지 두 장을 적어 줘', steps: [{ op: 'note.add', input: { text: '우유' } }, { op: 'note.add', input: { text: '빵' } }] }));
  ok(await engine0.addInstance(ai, { requestId: rid(), base: await storage.transaction(made.documentId, async (t) => (await t.latestRevision())!), package: 'aic.story' }));
  const exported = await exportSample(engine0, ai);
  const sample: SampleFile = { ...exported, plugins: [...exported.plugins, { package: 'rawdev.board', version: '1.0.0' }] };
  await storage.close();

  const withDocs = fixtureWithDocs(sample);
  assert.deepEqual(pluginDocs(withDocs), { manual: true, samples: [{ id: 'first', title: '쪽지 두 장' }, { id: 'broken', title: '깨진 예제' }] });
  assert.deepEqual(pluginDocs(fixture), { manual: false, samples: [] }, '설명서가 없는 플러그인');
  assert.deepEqual(pluginDocs({ ...withDocs, dir: undefined }), { manual: false, samples: [] }, '폴더가 없으면 읽지 못한다');

  const engine = new Engine(await openStorage('sqlite::memory:'), runner, new Map([withDocs, story].map((p) => [p.manifest.id, p])));
  const listed = engine.availablePlugins().find((p) => p.package === 'aic.fixture')!;
  assert.equal(listed.manual, true);
  assert.deepEqual(listed.samples, [{ id: 'first', title: '쪽지 두 장' }, { id: 'broken', title: '깨진 예제' }]);
  assert.equal('manual' in engine.availablePlugins().find((p) => p.package === 'aic.story')!, Boolean(story.manifest.manual), '설명서가 없으면 칸이 없다');

  const manuals = new Manuals(engine);
  const m = manuals.manual('aic.fixture');
  assert.equal(m.manual, '# 쪽지 설명서\n\n쪽지는 note.add 로 더한다.\n');
  assert.deepEqual(m.samples[0].missing, ['rawdev.board']);
  assert.match(m.samples[1].problem ?? '', /Sample broken \(samples\/broken\.json\): The sample file is not JSON/);

  const text = manuals.manualText('aic.fixture');
  assert.ok(text.startsWith(`Manual of aic.fixture 쪽지 ${fixture.manifest.version} (written by the plugin maker)\n\n# 쪽지 설명서`), text);
  assert.match(text, /2 samples\. Read one by putting its sample id in sample of read_plugin_manual\./);
  assert.match(text, /- first: 쪽지 두 장\. 쪽지를 적고 지운다\n {2}Plugins used: aic\.fixture 0\.1\.0, aic\.story [^\n]+, rawdev\.board 1\.0\.0 \(not installed\)\n {2}This sample also uses rawdev\.board \(not installed\)\./);
  assert.match(text, /- broken: 깨진 예제\. 손으로 쓴 이야기\n {2}could not read: /);

  const read = manuals.sample('aic.fixture', 'first');
  assert.deepEqual(read.missing, ['rawdev.board']);
  assert.equal(read.data.revisions.length, sample.revisions.length);
  const narrative = manuals.sampleText('aic.fixture', 'first');
  assert.match(narrative, /^Sample first of aic\.fixture: 쪽지 두 장\n쪽지를 적고 지운다\n\nSample work: 쪽지 예제\n/);
  assert.match(narrative, /This sample also uses rawdev\.board \(not installed\)\./);
  assert.match(narrative, /\(h\d+\) Person \(relayed by the AI\): "쪽지 두 장을 적어 줘"\n {8}AI: 쪽지 더함: 우유[^\n]*\n {8}Screen changes: k\d+ note added, k\d+ note added/);
  assert.doesNotMatch(narrative, /"input"|note\.add/, '조작 원문은 글에 없다');
  assert.match(narrative, /Read the raw operations and change contents with form: "json"\.$/);

  assert.throws(() => manuals.sample('aic.fixture', 'none'), (e: { code: string; message: string }) => e.code === 'TARGET_NOT_FOUND' && /Available samples: first, broken/.test(e.message));
  assert.throws(() => manuals.sample('aic.fixture', 'broken'), (e: { code: string }) => e.code === 'INVALID_STATE');
  assert.throws(() => manuals.manual('aic.none'), (e: { code: string; message: string }) => e.code === 'TARGET_NOT_FOUND' && /Available plugins: aic\.fixture, aic\.story/.test(e.message));

  // 설명서가 없는 플러그인과 한도를 넘는 설명서(손으로 복사한 폴더)
  assert.match(new Manuals(new Engine(engine.storage, runner, new Map([[fixture.manifest.id, fixture]]))).manualText('aic.fixture'), /This plugin has no manual\. Read how to use its screen from guides in describe_document, .*\.\n\nSamples: none$/);
  fs.writeFileSync(path.join(withDocs.dir!, 'docs', 'manual.md'), '가'.repeat(50_001));
  assert.match(manuals.manual('aic.fixture').problem ?? '', /docs\/manual\.md: The manual is over 50,000 characters/);
  fs.rmSync(path.join(withDocs.dir!, 'docs', 'manual.md'));
  assert.equal(pluginDocs(withDocs).manual, false, '파일이 없으면 목록에 설명서가 없다');
  assert.match(manuals.manual('aic.fixture').problem ?? '', /Manual file docs\/manual\.md is not in the plugin folder/);
});
