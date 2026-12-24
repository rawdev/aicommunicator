// 개념 화면에서 가리킨 곳과 플러그인 출력 파일(032 30절, html-design.md 3, 5, 8절). 실제 HTML 디자인 플러그인으로
// 호스트 API 와 MCP 를 끝까지 지난다. 화면 쪽(그린 기준 검사, 내려받기)은 호스트 화면 시험이 따로 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { ConceptScreens, MAX_SELECTION_PAYLOAD, safeFileName } from '../../packages/core/src/concept/concept.ts';
import { MAX_HANDED_TEXT_BYTES } from '../../packages/core/src/engine/engine.ts';
import { Generations } from '../../packages/core/src/generation/generation.ts';
import { Reads } from '../../packages/core/src/reads/reads.ts';
import { DEFAULT_LIMITS, makePlugin } from '../../packages/core/src/runner/runner.ts';
import { runner, story } from '../conformance/helpers.ts';
import { choose } from './start-helper.ts';

const htmlDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/plugin-html-design');
const html = runner.load(htmlDir);

let storage: Storage;
let server: CoreServer;
let aiKey: string;
let humanKey: string;

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([
    [story.manifest.id, story],
    [html.manifest.id, html],
  ]);
  server = await startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
});

async function connect() {
  const client = new Client({ name: 'design-ai', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));
const api = async (p: string, body?: unknown, key = humanKey, method?: string) =>
  (await fetch(`${server.url}${p}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })).json();
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;

/** HTML 디자인 작업을 만들고 샘플에서 작업본을 시작한다. 요소 번호와, 그 요소가 든 덩어리의 record id 를 찾는 함수를 돌려준다. */
async function started(ai: Client, title: string) {
  const made = await choose(server.url, humanKey, await call(ai, 'create_document', { title, plugin: 'aic.html-design' }));
  const doc = made.documentId as string;
  const r = await call(ai, 'apply_operation', { document: doc, request_id: `start-${title}`, base_revision: made.revision, steps: [{ op: 'page.start', input: { sample: 'photo-first', reason: '사진이 먼저 보인다' } }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  // html-design 0.3.0: 요소는 번호(data-aic-key)로 가리키고, 선택이 걸친 record 는 그 요소가 든 덩어리(block)다
  const keys = new Map<string, string>();
  await storage.transaction(doc, async (tx) => {
    for (const c of await tx.changesOfType('block')) if (c.after) for (const m of (c.after as { html: string }).html.matchAll(/data-aic-key="([^"]+)"/g)) keys.set(m[1], c.record);
  });
  const idOf = (k: string) => {
    assert.ok(keys.has(k), `요소 ${k} 가 없다`);
    return k;
  };
  const recordOf = (k: string) => keys.get(idOf(k))!;
  return { doc, idOf, recordOf };
}

const selection = (rev: string, cta: string) => ({
  format: 'aic.html-design/selection-1',
  page: 'pg1',
  sample: { id: 'photo-first', version: '1' },
  plugin: '0.1.0',
  renderer: 'srcdoc iframe',
  rev,
  viewport: { width: 390, height: 760, innerWidth: 390, innerHeight: 760, clientWidth: 375 },
  state: { open: [] },
  kind: 'element',
  element: cta,
  path: [cta],
  labels: { [cta]: '첫 구역의 See more 버튼' },
  texts: { [cta]: 'See more' },
  measured: { [cta]: { x: 16, y: 600, width: 130, height: 48, lines: 1 } },
});

test('capabilities: 출력하는 플러그인(HTML 디자인)의 편집 화면은 선택과 코어가 저장하는 출력 형식(html, svg)을, 스토리 작업은 선택만 쓸 수 있다', async () => {
  const ai = await connect();
  const { doc } = await started(ai, '능력');
  const caps = await api(`/api/capabilities?document=${doc}`);
  assert.equal(caps.edit, true);
  assert.equal(caps.conceptSelection, true);
  assert.deepEqual(caps.output, ['html', 'svg']);
  // 편집 인스턴스가 아닌 인스턴스의 화면은 선택을 받지 않는다
  const other = await api(`/api/capabilities?document=${doc}&instance=p99`);
  assert.equal(other.conceptSelection, false);
  assert.deepEqual(other.output, []);
  const s = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '스토리', plugin: 'aic.story' }));
  const sc = await api(`/api/capabilities?document=${s.documentId}`);
  assert.equal(sc.conceptSelection, true);
  assert.deepEqual(sc.output, [], '스토리 플러그인은 renderOutput 이 없다');
  // 작업을 주지 않으면 전과 같다
  assert.deepEqual(await api('/api/capabilities'), { edit: true, selection: true, language: 'ko' });
});

test('선택 보내기: 지금 선택이 되어 read_concept 에 나오고, read_selection 이 플러그인 설명과 말을 돌려주며, 조작의 원인이 된다', async () => {
  const ai = await connect();
  const { doc, idOf, recordOf } = await started(ai, '선택');
  const cta = idOf('cta');
  const base = await latestOf(doc);
  const shared = await api(`/api/documents/${doc}/concept-selections`, { base, role: 'change', said: '이 버튼 문구만 바꿔', payload: selection(base, cta), records: [recordOf('cta')] });
  assert.equal(shared.ok, true, JSON.stringify(shared));
  assert.match(shared.selection, /^sel\d+$/);

  const concept = await callText(ai, 'read_concept', { document: doc });
  assert.match(concept, new RegExp(`Current selection: ${shared.selection}, place to change pointed at on screen p1, ${recordOf('cta')}, words "이 버튼 문구만 바꿔"\\. Read it with read_selection`));

  const read = await callText(ai, 'read_selection', { document: doc });
  assert.match(read, new RegExp(`^Selection ${shared.selection} \\(current selection\\), place to change that .+ pointed at on screen p1 \\(aic\\.html-design\\), base at the time of selection ${base}`));
  assert.match(read, /Words the person wrote on the screen \(.+\): "이 버튼 문구만 바꿔"\. Do not copy them again into human_words/);
  assert.match(read, new RegExp(`Covered records: ${recordOf('cta')}\\n`));
  assert.match(read, /Measured values: none yet/);
  assert.match(read, new RegExp(`Base revision ${base}\\.`));
  // 플러그인이 쓴 설명: 당시 문구와 같은 문구의 다른 버튼
  assert.match(read, new RegExp(`Pointed element: \\[${cta}\\] .+ text at that time "See more"`));
  assert.match(read, /Other elements with the same text: /);
  assert.equal(await callText(ai, 'read_selection', { document: doc, selection: shared.selection }), read);

  // 선택 id 를 원인으로 조작한다. 글 결과물의 선택과 같은 칸이다
  const changed = await call(ai, 'apply_operation', { document: doc, request_id: 'cta-text', base_revision: base, selection: shared.selection, steps: [{ op: 'text.set', input: { element: cta, text: '작품 보러 가기' } }] });
  assert.equal(changed.ok, true, JSON.stringify(changed));
  const history = await api(`/api/documents/${doc}/history?at=${changed.revision}`);
  assert.match(JSON.stringify(history), new RegExp(`"selection":\\{"id":"${shared.selection}","instance":"p1","role":"change"`));
  // 없는 선택 id 는 거절한다
  const missing = await call(ai, 'apply_operation', { document: doc, request_id: 'bad-sel', base_revision: changed.revision, selection: 'sel999', steps: [{ op: 'text.set', input: { element: cta, text: '다시' } }] });
  assert.equal(missing.error, 'TARGET_NOT_FOUND');

  // 지금 선택을 지우면 두 종류 모두 지워진다
  const cleared = await api(`/api/documents/${doc}/selections/current`, undefined, humanKey, 'DELETE');
  assert.deepEqual(cleared, { ok: true, cleared: true });
  assert.match(await callText(ai, 'read_concept', { document: doc }), /Current selection: none/);
  // id 로는 여전히 읽는다
  assert.match(await callText(ai, 'read_selection', { document: doc, selection: shared.selection }), new RegExp(`^Selection ${shared.selection}, `));
});

test('사람이 방금 바꾼 곳을 가리키면 read_selection 은 AI 가 합치기 전이라도 사람 화면과 같은 상태로 설명한다(rawdev 2026-11-18)', async () => {
  const ai = await connect();
  const { doc, idOf, recordOf } = await started(ai, '방금 바꾼 곳');
  const cta = idOf('cta');
  // 사람이 화면에서 문구를 고친다. AI 는 아직 조작을 보내지 않아 자기 상태에는 옛 문구가 있다
  const edited = await api(`/api/documents/${doc}/operations`, { requestId: 'h-cta', base: await latestOf(doc), steps: [{ op: 'text.set', input: { element: cta, text: '사람이 고친 문구' } }] });
  assert.equal(edited.ok, true, JSON.stringify(edited));
  assert.match(await callText(ai, 'read_concept', { document: doc }), /See more/);
  // 사람은 고친 화면을 보고 그 버튼을 가리킨다
  const base = await latestOf(doc);
  const sel = { ...selection(base, cta), texts: { [cta]: '사람이 고친 문구' } };
  const shared = await api(`/api/documents/${doc}/concept-selections`, { base, role: 'change', said: '이 문구를 더 짧게', payload: sel, records: [recordOf('cta')] });
  assert.equal(shared.ok, true, JSON.stringify(shared));

  const read = await callText(ai, 'read_selection', { document: doc });
  assert.match(read, new RegExp(`Pointed element: \\[${cta}\\] .+ text at that time "사람이 고친 문구"`));
  // AI 자기 상태로 설명하면 지금 문구가 옛 것("See more")이라 다르다고 나온다
  assert.doesNotMatch(read, /Text now: "See more"/);
  assert.match(read, new RegExp(`Described state: same as the person's screen\\. Changes by other participants not yet in the shared history \\(${edited.revision}\\) were laid on top`));

  // 응답의 기준으로 조작하면 사람의 변경이 합쳐지고, 그 뒤의 설명에는 얹은 변경이 없다
  const latest = read.match(/Base revision (h\d+)\./)![1];
  const changed = await call(ai, 'apply_operation', { document: doc, request_id: 'shorter', base_revision: latest, selection: shared.selection, steps: [{ op: 'text.set', input: { element: cta, text: '짧은 문구' } }] });
  assert.equal(changed.ok, true, JSON.stringify(changed));
  const after = await callText(ai, 'read_selection', { document: doc, selection: shared.selection });
  assert.doesNotMatch(after, /Described state:/);
  assert.match(after, /Text now: "짧은 문구"/);
});

test('선택 보내기의 거절: 이 화면의 record 가 아닌 것, 없는 기준, 모양, 크기, 편집 인스턴스가 아닌 화면', async () => {
  const ai = await connect();
  const { doc, idOf, recordOf } = await started(ai, '거절');
  const cta = idOf('cta');
  const base = await latestOf(doc);
  const memo = await call(ai, 'apply_operation', { document: doc, request_id: 'memo', base_revision: base, steps: [{ op: 'core.memo.add', as: '$m', input: { text: '메모' } }] });
  assert.equal(memo.ok, true, JSON.stringify(memo));
  const rev = memo.revision as string;
  const post = (b: Record<string, unknown>) => api(`/api/documents/${doc}/concept-selections`, { base: rev, role: 'change', payload: selection(rev, cta), records: [recordOf('cta')], ...b });
  assert.equal((await post({ records: [memo.ids.$m] })).error, 'TARGET_NOT_FOUND', '코어 메모는 이 화면의 record 가 아니다');
  assert.equal((await post({ records: ['we999'] })).error, 'TARGET_NOT_FOUND');
  assert.equal((await post({ base: 'r999' })).error, 'INVALID_INPUT');
  assert.equal((await post({ role: 'edit' })).error, 'INVALID_INPUT');
  assert.equal((await post({ payload: 'x' })).error, 'INVALID_INPUT');
  assert.equal((await post({ payload: { big: 'a'.repeat(MAX_SELECTION_PAYLOAD) } })).error, 'RESOURCE_LIMIT');
  assert.equal((await post({ instance: 'p99' })).error, 'INVALID_STATE');
  // 빈 곳을 가리킨 선택은 record 가 없어도 된다
  const empty = await post({ records: [] });
  assert.equal(empty.ok, true, JSON.stringify(empty));
  assert.match(await callText(ai, 'read_selection', { document: doc }), /Covered records: none \(pointed at an empty place\)/);
});

test('다시 잰 값: 선택한 사람이 보내면 가장 최근 것 하나가 남고, read_selection 에 당시 값과 나란히 나온다', async () => {
  const ai = await connect();
  const { doc, idOf, recordOf } = await started(ai, '다시 재기');
  const cta = idOf('cta');
  const base = await latestOf(doc);
  const shared = await api(`/api/documents/${doc}/concept-selections`, { base, role: 'change', payload: selection(base, cta), records: [recordOf('cta')] });
  const changed = await call(ai, 'apply_operation', { document: doc, request_id: 'pad', base_revision: base, selection: shared.selection, steps: [{ op: 'style.set', input: { element: cta, property: 'padding', value: '20px', media: 'mobile' } }] });
  assert.equal(changed.ok, true, JSON.stringify(changed));
  const remeasure = (rev: string, h: number) => ({ rev, viewport: { width: 390, height: 760 }, state: { open: [] }, renderer: 'srcdoc iframe', measured: { [cta]: { x: 16, y: 600, width: 150, height: h, lines: 1 } } });
  const path = `/api/documents/${doc}/concept-selections/${shared.selection}/measurement`;
  assert.deepEqual(await api(path, { payload: remeasure(changed.revision, 60) }), { ok: true });
  assert.deepEqual(await api(path, { payload: remeasure(changed.revision, 72) }), { ok: true });
  const read = await callText(ai, 'read_selection', { document: doc });
  assert.match(read, /Measured values: received at .+/);
  assert.match(read, new RegExp(`Redrawn values: base ${changed.revision}`));
  assert.match(read, /150×72/, '가장 최근 값이다');
  assert.doesNotMatch(read, /150×60/);
  assert.doesNotMatch(read, /The screen has not redrawn/, '다시 잰 값이 지금 기준의 것이다');
  // 화면이 다시 그리기 전에 AI 가 또 고치면, 다시 잰 값이 지금 모양이 아니라고 플러그인이 적는다(코어가 지금 기준을 넘긴다)
  const later = await call(ai, 'apply_operation', { document: doc, request_id: 'pad2', base_revision: changed.revision, steps: [{ op: 'style.set', input: { element: cta, property: 'padding', value: '24px', media: 'mobile' } }] });
  assert.equal(later.ok, true, JSON.stringify(later));
  const stale = await callText(ai, 'read_selection', { document: doc });
  assert.match(stale, new RegExp(`These values are for base ${changed.revision}\\. The screen has not redrawn the current base ${later.revision} yet`));
  // 다른 참여자, 없는 revision, 모양
  assert.equal((await api(path, { payload: remeasure(changed.revision, 80) }, aiKey)).error, 'PERMISSION_DENIED');
  assert.equal((await api(path, { payload: remeasure('r999', 80) })).error, 'INVALID_INPUT');
  assert.equal((await api(path, { payload: { measured: {} } })).error, 'INVALID_INPUT');
  assert.equal((await api(`/api/documents/${doc}/concept-selections/sel999/measurement`, { payload: remeasure(changed.revision, 80) })).error, 'TARGET_NOT_FOUND');
});

test('출력 저장: 그린 기준의 HTML 을 바이트 그대로 보관하고 내려받는다. 뒤에 고쳐도 앞서 저장한 파일은 그대로다', async () => {
  const ai = await connect();
  const { doc, idOf } = await started(ai, '저장');
  const base = await latestOf(doc);
  const saved = await api(`/api/documents/${doc}/outputs`, { base, format: 'html' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.match(saved.output, /^out\d+$/);
  assert.equal(saved.artifact, saved.output);
  assert.equal(saved.fileName, 'photo-first.html');

  const list = await api(`/api/documents/${doc}/outputs`);
  assert.equal(list.outputs.length, 1);
  assert.equal(list.outputs[0].base, base);
  assert.equal(list.outputs[0].mediaType, 'text/html; charset=utf-8');

  const fileUrl = `${server.url}/api/documents/${doc}/outputs/${saved.output}/file`;
  const res = await fetch(fileUrl, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(res.headers.get('content-disposition'), `attachment; filename="photo-first.html"; filename*=UTF-8''photo-first.html`);
  assert.match(res.headers.get('content-security-policy') ?? '', /sandbox/);
  const first = await res.text();
  assert.match(first, /^<!doctype html>/);
  assert.match(first, /data-aic-key="cta">See more</);
  assert.equal(Number(res.headers.get('content-length')), Buffer.byteLength(first, 'utf8'));

  // 고친 뒤 새로 저장하면 새 파일이고, 앞의 파일은 그대로다(html-design.md 7절 4)
  const changed = await call(ai, 'apply_operation', { document: doc, request_id: 'cta', base_revision: base, steps: [{ op: 'text.set', input: { element: idOf('cta'), text: '작품 보러 가기' } }] });
  assert.equal(changed.ok, true, JSON.stringify(changed));
  // 화면이 그린 기준이 지금 기준이 아니면 저장하지 않는다. 저장한 파일이 사람이 본 화면과 같아야 한다
  assert.equal((await api(`/api/documents/${doc}/outputs`, { base, format: 'html' })).error, 'STALE_BASE');
  const second = await api(`/api/documents/${doc}/outputs`, { base: changed.revision, format: 'html' });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.notEqual(second.output, saved.output);
  const again = await (await fetch(fileUrl, { headers: { authorization: `Bearer ${humanKey}` } })).text();
  assert.equal(again, first);
  const newer = await (await fetch(`${server.url}/api/documents/${doc}/outputs/${second.output}/file`, { headers: { authorization: `Bearer ${humanKey}` } })).text();
  assert.match(newer, /data-aic-key="cta">작품 보러 가기</);

  // 형식, 플러그인, 다른 작업
  assert.equal((await api(`/api/documents/${doc}/outputs`, { base: changed.revision, format: 'pdf' })).error, 'UNSUPPORTED_CAPABILITY');
  const s = await choose(server.url, humanKey, await call(ai, 'create_document', { title: '스토리 저장', plugin: 'aic.story' }));
  assert.equal((await api(`/api/documents/${s.documentId}/outputs`, { base: s.revision, format: 'html' })).error, 'UNSUPPORTED_CAPABILITY');
  const foreign = await fetch(`${server.url}/api/documents/${s.documentId}/outputs/${saved.output}/file`, { headers: { authorization: `Bearer ${humanKey}` } });
  assert.equal(foreign.status, 404, '다른 작업의 출력 id 로는 받지 못한다');
  const nokey = await fetch(fileUrl);
  assert.equal(nokey.status, 401);
});

/** 출력과 선택 설명만 바꾼 HTML 디자인 플러그인으로 코어를 바로 부른다. 플러그인이 잘못 낸 출력을 코어가 거르는지 본다. */
async function variant(extra: string) {
  const plugin = makePlugin(html.manifest, `${html.code}\n${extra}`, html.dir);
  const st = await openStorage('sqlite::memory:');
  await new Auth(st).ensureDefaults();
  const engine = new Engine(st, runner, new Map([[plugin.manifest.id, plugin]]));
  const concepts = new ConceptScreens(engine, new Reads(engine));
  const aiCtx = { documentId: '', participant: AI_ID, tool: { name: 'test' } };
  const made = await engine.createDocument(aiCtx, { title: '변형', plugin: 'aic.html-design' });
  const doc = made.documentId;
  const started = await engine.apply({ ...aiCtx, documentId: doc }, { requestId: 'start', base: made.revision, steps: [{ op: 'page.start', input: { sample: 'photo-first', reason: '시험' } }] });
  assert.equal(started.ok, true, JSON.stringify(started));
  const human = { documentId: doc, participant: HUMAN_ID, tool: { name: 'host' } };
  const latest = async () => st.transaction(doc, async (tx) => (await tx.latestRevision())!);
  return { st, concepts, human, latest };
}

test('출력 저장의 검사: 빠진 자료, 다른 형식, 돌려주는 값의 한도를 넘는 글, 플러그인 오류는 저장하지 않고, 파일 이름은 안전하게 고친다', async () => {
  const cases: Array<[string, string, string]> = [
    ['빠진 자료', `globalThis.__aicPlugin.renderOutput = () => ({ ok: true, mediaType: 'text/html; charset=utf-8', fileName: 'a.html', content: '<p>x</p>', assets: [{ key: 'artwork', present: false }] });`, 'INVALID_STATE'],
    ['다른 형식', `globalThis.__aicPlugin.renderOutput = () => ({ ok: true, mediaType: 'application/pdf', fileName: 'a.pdf', content: 'x' });`, 'PLUGIN_FAILURE'],
    ['너무 큼', `globalThis.__aicPlugin.renderOutput = () => ({ ok: true, mediaType: 'text/html; charset=utf-8', fileName: 'a.html', content: 'x'.repeat(${DEFAULT_LIMITS.maxResultBytes}) });`, 'RESOURCE_LIMIT'],
    ['플러그인 거절', `globalThis.__aicPlugin.renderOutput = () => ({ error: 'INVALID_STATE', summary: '작업본이 없다' });`, 'INVALID_STATE'],
    ['모르는 오류 코드', `globalThis.__aicPlugin.renderOutput = () => ({ error: 'WHATEVER', summary: '?' });`, 'PLUGIN_FAILURE'],
    ['글 없음', `globalThis.__aicPlugin.renderOutput = () => ({ ok: true, mediaType: 'text/html; charset=utf-8', fileName: 'a.html' });`, 'PLUGIN_FAILURE'],
  ];
  for (const [name, code, error] of cases) {
    const v = await variant(code);
    const out = await v.concepts.saveOutput(v.human, null, { base: await v.latest(), format: 'html' });
    assert.equal(out.ok, false, name);
    assert.equal((out as { error: string }).error, error, name);
    assert.deepEqual(await v.concepts.listOutputs(v.human), [], `${name}: 아무것도 남지 않는다`);
    await v.st.close();
  }
  const named = await variant(`globalThis.__aicPlugin.renderOutput = () => ({ ok: true, mediaType: 'text/html;charset=UTF-8', fileName: '../시안: 1/2?.HTML', content: '<p>x</p>' });`);
  const ok = await named.concepts.saveOutput(named.human, null, { base: await named.latest(), format: 'html' });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal((ok as { fileName: string }).fileName, '_시안_ 1_2_.html');
  await named.st.close();
  // 저장하는 글에는 조작에 건네는 글의 1MB 한도가 없다(rawdev 2026-12-15). 더 큰 글과 경계는 output-bundle.test.ts 가 본다
  const over = await variant(`globalThis.__aicPlugin.renderOutput = () => ({ ok: true, mediaType: 'text/html; charset=utf-8', fileName: 'a.html', content: 'x'.repeat(${MAX_HANDED_TEXT_BYTES + 1}) });`);
  const large = await over.concepts.saveOutput(over.human, null, { base: await over.latest(), format: 'html' });
  assert.deepEqual([large.ok, (large as { bytes: number }).bytes], [true, MAX_HANDED_TEXT_BYTES + 1], JSON.stringify(large));
  await over.st.close();
  assert.equal(safeFileName('   ', 'html'), 'output.html');
  assert.equal(safeFileName('...hidden.html', 'html'), 'hidden.html');
});

test('선택 설명이 없는 플러그인: 외피와 화면이 보낸 내용을 그대로 돌려주고, 플러그인 오류여도 외피는 남는다', async () => {
  for (const [extra, want] of [
    ['delete globalThis.__aicPlugin.describeSelection;', /The plugin of this screen does not describe the pointed place\. What the screen sent: \{"format":"aic\.html-design\/selection-1"/],
    [`globalThis.__aicPlugin.describeSelection = () => { throw new Error('터짐'); };`, /Plugin error PLUGIN_FAILURE: .*터짐.*\n[\s\S]*Description of the pointed place: could not be read because of a plugin error \(PLUGIN_FAILURE\)/],
  ] as const) {
    const v = await variant(extra);
    const base = await v.latest();
    const shared = await v.concepts.shareSelection(v.human, null, { base, role: 'reference', said: '여기 참고', payload: selection(base, 'we1'), records: [] });
    assert.equal(shared.ok, true, JSON.stringify(shared));
    const gens = new Generations(v.concepts['engine'], v.concepts['reads']);
    const read = await gens.readAnySelection({ ...v.human, participant: AI_ID });
    assert.match(read.text, /place to refer to that .+ pointed at on screen/);
    assert.match(read.text, /Words the person wrote on the screen \(.+\): "여기 참고"/);
    assert.match(read.text, want);
    await v.st.close();
  }
});

test('role 을 빼면 바꿀 곳(change)으로 받고, 모르는 값은 거절한다(rawdev 2026-11-25, 화면에 역할 메뉴를 두지 않는다)', async () => {
  const v = await variant('');
  const base = await v.latest();
  const shared = await v.concepts.shareSelection(v.human, null, { base, said: '옆 버튼처럼 해 줘', payload: selection(base, 'we1'), records: [] });
  assert.equal(shared.ok, true, JSON.stringify(shared));
  assert.match((shared as { summary: string }).summary, /place to change/);
  const gens = new Generations(v.concepts['engine'], v.concepts['reads']);
  const read = await gens.readAnySelection({ ...v.human, participant: AI_ID });
  assert.match(read.text, /place to change that .+ pointed at on screen/);
  const bad = await v.concepts.shareSelection(v.human, null, { base, role: 'other' as never, payload: selection(base, 'we1'), records: [] });
  assert.deepEqual([bad.ok, (bad as { error?: string }).error], [false, 'INVALID_INPUT'], JSON.stringify(bad));
  await v.st.close();
});
