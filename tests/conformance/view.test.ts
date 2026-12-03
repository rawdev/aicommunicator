// 그림 읽기의 보기 조건(view, 032 30절 13번, rawdev 2026-11-25). AI 가 무엇을 어떻게 볼지를 JSON 객체로 적으면 코어는 모양과 칸
// 이름만 보고 플러그인의 renderOutput 에 그대로 넘긴다. 칸의 뜻은 플러그인이 정하고 describe().views 에 밝힌다. 모르는 칸은 조용히
// 버리지 않고 이유와 받는 칸 목록을 담아 거절한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { AI_ID, AicError, Auth, Engine, exportWorkBundle, openStorage, Reads, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { checkView, ConceptScreens, MAX_VIEW_BYTES, pluginViews, viewLines, type PluginView } from '../../packages/core/src/concept/concept.ts';
import { listZip, readZipEntry } from '../../packages/core/src/store/bundle.ts';
import { decodePng } from '../fixtures/png-decode.ts';
import { svgFixture } from '../fixtures/svg-fixture.ts';
import { viewFixture } from '../fixtures/view-fixture.ts';
import { ok, runner } from './helpers.ts';

async function open(plugin: LoadedPlugin, notes: string[]) {
  const storage = await openStorage('sqlite::memory:');
  await new Auth(storage).ensureDefaults();
  const engine = new Engine(storage, runner, new Map([[plugin.manifest.id, plugin]]));
  const reads = new Reads(engine);
  const screens = new ConceptScreens(engine, reads);
  const made = await engine.createDocument({ participant: AI_ID }, { title: '쪽지', plugin: plugin.manifest.id });
  const ai = { documentId: made.documentId, participant: AI_ID };
  let base = made.revision;
  const ids: string[] = [];
  for (const [i, text] of notes.entries()) {
    const r = ok(await engine.apply(ai, { requestId: `n${i}`, base, steps: [{ op: 'note.add', as: '$n', input: { text } }] }));
    base = r.revision;
    ids.push(r.ids.$n);
  }
  // 그림의 칸은 record id 차례다. 작업에 있는 쪽지 전체의 차례를 함께 돌려준다
  const order = await storage.transaction(made.documentId, async (t) => [...(await engine.history.view(t, AI_ID)).values()].filter((r) => r.type === 'note').map((r) => r.id).sort());
  return { storage, engine, screens, ai, ids, order };
}

/** 거절을 받아 코드, 이유, 글, 자세한 것을 돌려준다. */
async function refused(job: () => Promise<unknown>): Promise<AicError> {
  try {
    await job();
  } catch (e) {
    assert.ok(e instanceof AicError, String(e));
    return e;
  }
  throw new Error('거절되지 않았다');
}

const VIEWS: PluginView[] = [
  { summary: '쪽지 하나만 본다', input: { note: '쪽지의 record id' }, example: { note: 'k1' } },
  { summary: '차례로 몇 칸을 본다', input: { from: '첫 칸의 차례(0 부터)', count: '칸 수(1 이상)' }, example: { from: 0, count: 2 } },
];

test('플러그인이 밝힌 보기: describe().views 를 읽고, 밝히지 않은 플러그인은 빈 목록이다', async () => {
  const w = await open(viewFixture, []);
  assert.deepEqual(pluginViews(w.engine, viewFixture), VIEWS);
  assert.deepEqual(pluginViews(w.engine, svgFixture), []);
  assert.deepEqual(viewLines(VIEWS), [
    '- 쪽지 하나만 본다: note(쪽지의 record id). Example {"note":"k1"}',
    '- 차례로 몇 칸을 본다: from(첫 칸의 차례(0 부터)), count(칸 수(1 이상)). Example {"from":0,"count":2}',
  ]);
  await w.storage.close();
});

test('보기 조건으로 한 부분만 읽는다. 같은 크기로 그 부분이 더 크게 보이고, 응답의 글에 어떤 보기인지 적힌다. 조건이 없으면 지금까지와 같다', async () => {
  const w = await open(viewFixture, ['우유', '빵', '달걀', '사과']);
  const cells = w.order.length;
  const whole = await w.screens.readImage(w.ai, { size: 80 });
  const all = decodePng(whole.png.bytes);
  assert.deepEqual([all.width, whole.png.svgWidth, whole.png.svgHeight], [80, cells * 20, 20]);
  assert.equal(whole.text.includes('view '), false);

  // 쪽지 하나: 20×20 칸 하나가 80 픽셀로 그려진다
  const one = await w.screens.readImage(w.ai, { size: 80, view: { note: w.ids[2] } });
  const cell = decodePng(one.png.bytes);
  assert.deepEqual([cell.width, cell.height, one.png.svgWidth, one.png.svgHeight], [80, 80, 20, 20]);
  assert.ok(one.text.includes(`view {"note":"${w.ids[2]}"} (this is the picture of this view, not the whole)`), one.text);
  // 칸 가운데의 빨간 네모가 그 칸의 가운데에 있다(셋째 칸을 그렸다는 뜻이다. 첫 칸을 그렸다면 viewBox 밖이라 비어 있다)
  assert.deepEqual(cell.rgba(40, 40).slice(0, 3), [221, 0, 0]);
  assert.equal(cell.alpha(4, 4), 0, '네모 밖은 투명하다');

  // 차례로 두 칸
  const two = await w.screens.readImage(w.ai, { size: 80, view: { from: 1, count: 2 } });
  assert.deepEqual([two.png.svgWidth, two.png.svgHeight, two.png.width, two.png.height], [40, 20, 80, 40]);
  // 빈 객체와 null 은 조건이 없는 것이다
  for (const view of [{}, null, undefined]) assert.equal((await w.screens.readImage(w.ai, { size: 80, view })).png.svgWidth, cells * 20);
  await w.storage.close();
});

test('모르는 칸은 버리지 않고 거절한다. 이유는 view_unknown_key 이고 모르는 칸, 받는 칸, 가까운 이름을 함께 준다', async () => {
  const w = await open(viewFixture, ['우유', '빵']);
  // 잘못 적은 이름: 가까운 이름을 권한다
  const typo = await refused(() => w.screens.readImage(w.ai, { view: { nota: w.ids[0] } }));
  assert.deepEqual([typo.code, typo.reason], ['INVALID_INPUT', 'view_unknown_key']);
  assert.deepEqual(typo.details, { unknown: ['nota'], accepted: ['note', 'from', 'count'], suggestions: { nota: 'note' } });
  const lines = typo.message.split(String.fromCharCode(10));
  assert.equal(lines[0], 'view has unknown fields: nota. Nothing was read. nota seems to mean note');
  assert.equal(lines[1], 'Views screen p1 (aic.fixture-view) accepts:');
  assert.deepEqual(lines.slice(2), viewLines(VIEWS));
  // 아는 칸과 모르는 칸이 섞여도 거절한다. 가까운 이름이 없으면 권하지 않는다
  const mixed = await refused(() => w.screens.readImage(w.ai, { view: { note: w.ids[0], zoom: 3, piece: 'q.1' } }));
  assert.equal(mixed.reason, 'view_unknown_key');
  assert.deepEqual(mixed.details, { unknown: ['zoom', 'piece'], accepted: ['note', 'from', 'count'], suggestions: {} });
  // 대소문자만 다른 이름
  assert.deepEqual(((await refused(() => w.screens.readImage(w.ai, { view: { Count: 1, from: 0 } }))).details as { suggestions: object }).suggestions, { Count: 'count' });
  await w.storage.close();
});

test('모양이 틀린 보기 조건: 객체가 아니면 view_not_object, 한도를 넘으면 view_too_large, 보기를 받지 않는 플러그인이면 view_unsupported 다', async () => {
  const w = await open(viewFixture, ['우유']);
  for (const view of ['q.1', 3, ['note'], true]) {
    const e = await refused(() => w.screens.readImage(w.ai, { view }));
    assert.deepEqual([e.code, e.reason], ['INVALID_INPUT', 'view_not_object'], JSON.stringify(view));
  }
  const big = await refused(() => w.screens.readImage(w.ai, { view: { note: 'k'.repeat(MAX_VIEW_BYTES) } }));
  assert.deepEqual([big.code, big.reason], ['RESOURCE_LIMIT', 'view_too_large']);
  await w.storage.close();

  // 보기를 밝히지 않은 플러그인: 조건을 주면 거절하고, 주지 않으면 지금까지처럼 읽는다
  const plain = await open(svgFixture, ['우유']);
  const e = await refused(() => plain.screens.readImage(plain.ai, { view: { note: plain.ids[0] } }));
  assert.deepEqual([e.code, e.reason], ['UNSUPPORTED_CAPABILITY', 'view_unsupported']);
  assert.ok(e.message.endsWith(' does not accept a view. Leave out view and read it whole'), e.message);
  assert.equal((await plain.screens.readImage(plain.ai, {})).png.svgWidth, plain.order.length * 20);
  await plain.storage.close();
});

test('플러그인이 값을 거절하면 그 코드와 글을 살리고, 이유 view_rejected 와 받는 보기를 붙인다', async () => {
  const w = await open(viewFixture, ['우유', '빵']);
  const gone = await refused(() => w.screens.readImage(w.ai, { view: { note: 'k999' } }));
  assert.deepEqual([gone.code, gone.reason], ['TARGET_NOT_FOUND', 'view_rejected']);
  const lines = gone.message.split(String.fromCharCode(10));
  assert.equal(lines[0], '쪽지 k999 가 없다. Nothing was read');
  assert.equal(lines[1], 'Views screen p1 (aic.fixture-view) accepts:');
  assert.deepEqual(gone.details, { view: { note: 'k999' }, accepted: ['note', 'from', 'count'] });
  const range = await refused(() => w.screens.readImage(w.ai, { view: { from: 1, count: 5 } }));
  assert.deepEqual([range.code, range.reason], ['TARGET_NOT_FOUND', 'view_rejected']);
  assert.ok(range.message.startsWith(`쪽지는 ${w.order.length}칸이다. 1 부터 5칸은 범위 밖이다. Nothing was read`), range.message);
  const kind = await refused(() => w.screens.readImage(w.ai, { view: { note: 7 } }));
  assert.deepEqual([kind.code, kind.reason], ['INVALID_INPUT', 'view_rejected']);
  await w.storage.close();
});

// 화면의 출력 저장(saveOutput)도 같은 보기 조건을 받는다(032 39절). 마인드맵의 재생 순서마다 움직이는 SVG 같은 것이다.
// 같은 검사를 거쳐 renderOutput 에 넘기고, 틀리면 아무것도 저장하지 않는다. 파일 이름은 플러그인이 준 그대로이고 코어는 붙이는 것이 없다.

async function latestOf(w: Awaited<ReturnType<typeof open>>): Promise<string> {
  return w.storage.transaction(w.ai.documentId, async (t) => (await t.latestRevision())!);
}

async function savedText(w: Awaited<ReturnType<typeof open>>, id: string): Promise<string> {
  const f = await w.screens.outputFile(w.ai, id);
  assert.ok(f && Buffer.isBuffer(f.body));
  return (f.body as Buffer).toString('utf8');
}

type Saved = { ok: true; output: string; fileName: string; summary: string; width?: number; height?: number };
type Failed = { ok: false; error: string; reason?: string; summary: string; details?: unknown };

test('saveOutput 의 view: 그대로 renderOutput 에 닿아 그 보기의 SVG 를 저장하고, 이름은 플러그인이 준 그대로다. png 도 같다', async () => {
  const w = await open(viewFixture, ['우유', '빵', '달걀']);
  const base = await latestOf(w);
  const one = (await w.screens.saveOutput(w.ai, null, { base, format: 'svg', view: { note: w.ids[1] } })) as Saved;
  assert.equal(one.ok, true, JSON.stringify(one));
  assert.equal(one.fileName, `notes-${w.ids[1]}.svg`);
  assert.ok(one.summary.endsWith(`, view {"note":"${w.ids[1]}"})`), one.summary);
  // 플러그인이 note 를 받아 그 칸 하나만 그렸다(viewBox 가 그 칸에서 시작하고 너비가 20)
  const i = w.order.indexOf(w.ids[1]);
  assert.equal(await savedText(w, one.output), `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="${i * 20} 0 20 20"><rect x="${i * 20 + 5}" y="5" width="10" height="10" fill="#d00"/></svg>`);
  // 플러그인이 전체와 같은 이름을 주면 코어도 그 이름 그대로 둔다
  const two = (await w.screens.saveOutput(w.ai, null, { base, format: 'svg', view: { from: 1, count: 2 } })) as Saved;
  assert.equal(two.fileName, 'notes.svg');
  assert.ok((await savedText(w, two.output)).includes('viewBox="20 0 40 20"'));
  // png 는 보기의 SVG 를 그린다. 칸 하나를 2배라 40×40 이고, 이름은 플러그인의 svg 이름에 픽셀 크기만 붙는다
  const png = (await w.screens.saveOutput(w.ai, null, { base, format: 'png', view: { note: w.ids[1] }, scale: 2 })) as Saved;
  assert.equal(png.ok, true, JSON.stringify(png));
  assert.deepEqual([png.width, png.height, png.fileName], [40, 40, `notes-${w.ids[1]}-40x40.png`]);
  await w.storage.close();
});

test('saveOutput 의 view 가 없으면 지금까지와 바이트까지 같다. 빈 객체와 null 도 없는 것이다', async () => {
  const plain = await open(svgFixture, ['우유', '빵']);
  const before = (await plain.screens.saveOutput(plain.ai, null, { base: await latestOf(plain), format: 'svg' })) as Saved;
  const beforePng = (await plain.screens.saveOutput(plain.ai, null, { base: await latestOf(plain), format: 'png' })) as Saved;
  const w = await open(viewFixture, ['우유', '빵']);
  const base = await latestOf(w);
  for (const view of [undefined, {}, null]) {
    const now = (await w.screens.saveOutput(w.ai, null, { base, format: 'svg', ...(view === undefined ? {} : { view: view as Record<string, unknown> }) })) as Saved;
    assert.equal(now.fileName, before.fileName);
    assert.equal(await savedText(w, now.output), await savedText(plain, before.output));
    assert.ok(!now.summary.includes('view'), now.summary);
  }
  const png = (await w.screens.saveOutput(w.ai, null, { base, format: 'png' })) as Saved;
  assert.equal(png.fileName, beforePng.fileName);
  const a = await w.screens.outputFile(w.ai, png.output);
  const b = await plain.screens.outputFile(plain.ai, beforePng.output);
  assert.ok((a!.body as Buffer).equals(b!.body as Buffer));
  await w.storage.close();
  await plain.storage.close();
});

test('saveOutput 의 틀린 view: 모르는 칸, 한도, 객체가 아닌 것, 보기를 받지 않는 플러그인, 플러그인의 거절은 아무것도 저장하지 않는다', async () => {
  const w = await open(viewFixture, ['우유', '빵']);
  const base = await latestOf(w);
  const save = async (view: unknown) => (await w.screens.saveOutput(w.ai, null, { base, format: 'svg', view: view as Record<string, unknown> })) as unknown as Failed;
  const typo = await save({ nota: w.ids[0] });
  assert.deepEqual([typo.ok, typo.error, typo.reason], [false, 'INVALID_INPUT', 'view_unknown_key']);
  const lines = typo.summary.split(String.fromCharCode(10));
  assert.equal(lines[0], 'view has unknown fields: nota. Nothing was saved. nota seems to mean note');
  assert.equal(lines[1], 'Views screen p1 (aic.fixture-view) accepts:');
  assert.deepEqual(lines.slice(2), viewLines(VIEWS));
  assert.deepEqual(typo.details, { unknown: ['nota'], accepted: ['note', 'from', 'count'], suggestions: { nota: 'note' } });
  const big = await save({ note: 'k'.repeat(MAX_VIEW_BYTES) });
  assert.deepEqual([big.error, big.reason], ['RESOURCE_LIMIT', 'view_too_large']);
  const str = await save('q.1');
  assert.deepEqual([str.error, str.reason], ['INVALID_INPUT', 'view_not_object']);
  // 플러그인이 값을 거절했다. 그 코드와 글을 살리고 저장하지 않았다고 적는다
  const gone = await save({ note: 'k999' });
  assert.deepEqual([gone.error, gone.reason], ['TARGET_NOT_FOUND', 'view_rejected']);
  assert.equal(gone.summary.split(String.fromCharCode(10))[0], '쪽지 k999 가 없다. Nothing was saved');
  const pngGone = (await w.screens.saveOutput(w.ai, null, { base, format: 'png', view: { from: 0, count: 9 } })) as unknown as Failed;
  assert.deepEqual([pngGone.error, pngGone.reason], ['TARGET_NOT_FOUND', 'view_rejected']);
  assert.deepEqual(await w.screens.listOutputs(w.ai), [], '거절한 저장은 아무것도 남기지 않는다');
  await w.storage.close();

  const plain = await open(svgFixture, ['우유']);
  const no = (await plain.screens.saveOutput(plain.ai, null, { base: await latestOf(plain), format: 'svg', view: { note: plain.ids[0] } })) as unknown as Failed;
  assert.deepEqual([no.error, no.reason], ['UNSUPPORTED_CAPABILITY', 'view_unsupported']);
  assert.ok(no.summary.endsWith(' does not accept a view. Leave out view and save it whole'), no.summary);
  assert.deepEqual(await plain.screens.listOutputs(plain.ai), []);
  await plain.storage.close();
});

test('saveOutput 의 view 가 다른 저장은 서로와 view 없는 저장을 덮어쓰지 않고, 이름이 같아도 작업 묶음의 outputs/ 에 모두 든다', async () => {
  const w = await open(viewFixture, ['우유', '빵', '달걀']);
  const base = await latestOf(w);
  const whole = (await w.screens.saveOutput(w.ai, null, { base, format: 'svg' })) as Saved;
  const a = (await w.screens.saveOutput(w.ai, null, { base, format: 'svg', view: { note: w.ids[0] } })) as Saved;
  const b = (await w.screens.saveOutput(w.ai, null, { base, format: 'svg', view: { note: w.ids[1] } })) as Saved;
  // 차례의 보기는 플러그인이 전체와 같은 이름(notes.svg)을 준다
  const c = (await w.screens.saveOutput(w.ai, null, { base, format: 'svg', view: { from: 1, count: 2 } })) as Saved;
  const saves = [whole, a, b, c];
  assert.deepEqual(saves.map((s) => s.fileName), ['notes.svg', `notes-${w.ids[0]}.svg`, `notes-${w.ids[1]}.svg`, 'notes.svg']);
  assert.equal(new Set(saves.map((s) => s.output)).size, 4, '저장마다 새 출력이다');
  // 앞의 저장은 그대로다. 내용이 저장마다 다르다
  const texts = await Promise.all(saves.map((s) => savedText(w, s.output)));
  assert.ok(texts[0].includes(`width="${w.order.length * 20}"`));
  assert.ok(texts[1].includes(`viewBox="${w.order.indexOf(w.ids[0]) * 20} 0 20 20"`));
  assert.ok(texts[2].includes(`viewBox="${w.order.indexOf(w.ids[1]) * 20} 0 20 20"`));
  assert.ok(texts[3].includes('viewBox="20 0 40 20"'));
  assert.equal(new Set(texts).size, 4);
  assert.equal((await w.screens.listOutputs(w.ai)).length, 4);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-view-'));
  try {
    const zip = path.join(dir, 'work.zip');
    await exportWorkBundle(w.storage, w.ai.documentId, zip, { tmpDir: dir });
    const inZip = (await listZip(zip)).map((e) => e.name).filter((n) => n.startsWith('outputs/'));
    assert.equal(inZip.length, 4, inZip.join(', '));
    const zipped = await Promise.all(inZip.map(async (n) => (await readZipEntry(zip, n)).toString('utf8')));
    assert.deepEqual([...zipped].sort(), [...texts].sort(), '같은 이름의 둘도 이름을 피해 모두 든다');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await w.storage.close();
});

test('capabilities 에 outputView 가 있다. 화면은 이것이 참일 때만 view 를 저장한다', async () => {
  const w = await open(viewFixture, ['우유']);
  assert.equal((await w.screens.capabilities(w.ai, null)).outputView, true);
  assert.equal((await w.screens.capabilities(w.ai, 'p999')).outputView, true);
  await w.storage.close();
});

test('호스트 화면의 saveOutput 은 params 의 view 를 그대로 코어로 보내고, 없으면 보내지 않는다', async () => {
  const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const from = host.indexOf('  async saveOutput(params) {');
  const to = host.indexOf('\n  },\n', from);
  assert.ok(from > 0 && to > from);
  const sent: unknown[] = [];
  const env = vm.createContext({
    t: (s: string) => s,
    renderedRevs: new Set(['h3']),
    shownInstance: 'p1',
    documentId: 'd1',
    // 작업 폴더를 쓰지 않는 코어(브라우저로 내려받는다). 작업 폴더에 저장하는 흐름은 tests/e2e/work-folder-save.test.ts 가 본다
    saveTarget: async () => 'download',
    api: async (_p: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return { ok: false, error: 'INVALID_INPUT', summary: '시험' };
    },
  });
  vm.runInContext(`const METHODS = {${host.slice(from, to)}\n  },\n};`, env);
  await vm.runInContext(`METHODS.saveOutput({ base: 'h3', format: 'svg', view: { sequence: 'sq1' } })`, env);
  await vm.runInContext(`METHODS.saveOutput({ base: 'h3', format: 'png', scale: 2 })`, env);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
    { instance: 'p1', base: 'h3', format: 'svg', view: { sequence: 'sq1' } },
    { instance: 'p1', base: 'h3', format: 'png', scale: 2 },
  ]);
});

test('checkView: 뜻은 보지 않고 모양과 칸 이름만 본다', () => {
  assert.equal(checkView(undefined, VIEWS, '화면'), null);
  assert.equal(checkView(null, [], '화면'), null);
  assert.equal(checkView({}, [], '화면'), null, '빈 객체는 조건이 없는 것이라 보기를 받지 않는 플러그인에서도 된다');
  // 값이 무엇이든(없는 쪽지, 틀린 종류) 코어는 넘긴다. 그것은 플러그인이 본다
  assert.deepEqual(checkView({ note: 7, from: 'x' }, VIEWS, '화면'), { note: 7, from: 'x' });
});
