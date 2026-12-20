import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { exportWorkViaCore, importViaCore } from '../../../packages/cli/src/transfer.ts';
import { choose } from '../../../tests/e2e/start-helper.ts';
import { chromium, until, type Any } from './browser.mts';
import { makeFixture, shots as sample } from './fixture.mts';

process.env.AIC_NO_BROWSER = '1';
process.env.AIC_NO_UPDATE_CHECK = '1';
process.env.AIC_NO_STATS = '1';
const plugin = 'rawdev.2d-storyboard';
const { startCore } = await import('../../../packages/core/src/start.ts');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(root, '../..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-2d-check-'));
const outputRoot = path.resolve(process.env.AIC_2D_CHECK_OUT || work);
fs.mkdirSync(outputRoot, { recursive: true });
const out = fs.mkdtempSync(path.join(outputRoot, 'verified-'));
const data = path.join(work, 'data');
const local = path.join(data, 'plugins', `plugin-${plugin}`);
fs.mkdirSync(local, { recursive: true });
for (const f of ['manifest.json', 'dist', 'ui', 'docs', 'LICENSE']) {
  if (fs.existsSync(path.join(root, f))) fs.cpSync(path.join(root, f), path.join(local, f), { recursive: true });
}

const core = await startCore({ data, port: 0, language: 'en', pluginDirs: [path.join(repo, 'packages'), path.join(data, 'plugins')], log: () => {}, error: console.error });
const url = core.url as string;
assert.match(url, /^http:\/\/127\.0\.0\.1:/);
assert.notEqual(new URL(url).port, '4320');
const human = core.keys.human;
const agent = new Client({ name: '2d-storyboard-check', version: '1' });
await agent.connect(new StreamableHTTPClientTransport(new URL('/mcp', url), { requestInit: { headers: { authorization: `Bearer ${core.keys.ai}` } } }));
const mcp = async (name: string, args: Any = {}) => {
  const answer = await agent.callTool({ name, arguments: args }) as Any;
  if (answer.structuredContent) return answer.structuredContent;
  const message = answer.content?.find((item: Any) => item.type === 'text')?.text ?? '';
  try { return JSON.parse(message); } catch { return message; }
};
const headers = { authorization: `Bearer ${human}` };
async function get(route: string, params?: Any): Promise<Response> {
  const response = await fetch(new URL(route, url), params ? { ...params, headers: { ...params.headers, ...headers } } : { headers });
  if (!response.ok) {
    const message = await response.json().catch(() => ({})) as Any;
    throw new Error(`${route} ${response.status}: ${message.summary ?? message.error ?? response.statusText}`);
  }
  return response;
}
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const report: Any = {};
let browser: Awaited<ReturnType<typeof chromium>> | undefined;
try {
  console.log('Preparing storyboard test media locally');
  browser = await chromium(work);
  const media = await makeFixture(browser, path.join(out, 'fixtures'));
  const made = await choose(url, human, await mcp('create_document', { plugin, title: '2D storyboard verification' }));
  assert.ok(made.ok && made.documentId && made.instance, 'Create an independent storyboard work');
  const { documentId, instance } = made;
  const route = `/api/documents/${documentId}`;
  const directory = await (await get(`${route}/folder/default`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json() as Any;
  assert.ok(directory.ok && directory.folder && !path.relative(work, directory.folder).startsWith('..'), 'The throwaway work folder belongs to the isolated core');
  const concept = async (doc = documentId) => await (await get(`/api/documents/${doc}/concept?instance=${instance}`)).json() as Any;
  function screen(response: Any) { return response.withOthers ?? response.body; }
  let sequence = 0;
  const apply = async (steps: Any[], screenId = instance) => {
    const body = await (await get(`${route}/operations`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: `check-${++sequence}`, base: (await concept()).base, instance: screenId, steps }) })).json() as Any;
    assert.ok(body.ok, JSON.stringify(body).slice(0, 1000));
    return body.ids ?? {};
  };
  const upload = async (file: string) => {
    const q = new URLSearchParams({ name: path.basename(file), instance });
    const bytes = fs.readFileSync(file);
    const response = await (await get(`${route}/files?${q}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes })).json() as Any;
    assert.ok(response.file?.id, 'The local file API returned a file id');
    const copy = Buffer.from(await (await get(`${route}/files/${response.file.id}`)).arrayBuffer());
    assert.equal(digest(copy), digest(bytes), `${path.basename(file)} retains its original bytes`);
    return response.file.id as string;
  };
  const fileIds = [];
  for (const images of media.images) fileIds.push(await Promise.all(images.map(upload)));
  const video = await upload(media.video);
  const seed = await apply([
    { op: 'asset.add', as: '$look', input: { name: '백악기 지구 기준 이미지', kind: 'image', file: fileIds[0][0] } },
    { op: 'asset.add', as: '$orbit', input: { name: '3D 동작 참고', kind: 'motion', file: video } },
    { op: 'project.set', input: { name: 'Approach', ratio: '16:9', refs: ['$look'], fields: {
      continuity: '은백색 개척선과 백악기 지구의 재질, 광원 방향, 이동 방향을 유지한다.',
      avoid: '화면에 텍스트를 삽입하지 않고 이동 방향을 갑자기 뒤집지 않는다.',
    } } },
    { op: 'scene.add', as: '$scene', input: { name: '장면 1 · 개척선의 도착', fields: { lighting: '은백색 태양광, 푸른 대기와 청록빛 숲', connection: '이전 샷의 끝 방향을 따라 끊김 없이 접근한다.' } } },
    ...sample.map((s, index) => ({ op: 'shot.add', as: `$shot${index}`, input: {
      scene: '$scene', name: `${s.letter} · ${s.name}`, duration: s.duration,
      fields: { composition: s.name, camera: s.camera, action: s.action },
      transition: index % 2 ? 'dissolve' : 'hold',
      motion: { from: { x: 0, y: 0, zoom: 1 }, to: { x: -.045, y: -.035, zoom: 1.17 }, ease: 'smooth' },
      ...(index === 0 ? { refs: ['$orbit'] } : {}),
    } })),
  ]);
  const shotIds = sample.map((_, index) => seed[`$shot${index}`]);
  assert.ok(shotIds.every(Boolean));
  const frames = await apply(sample.flatMap((shot, index) => [
    { op: 'frame.add', input: { shot: shotIds[index], role: 'start', time: 0, file: fileIds[index][0] }, as: `$begin${index}` },
    { op: 'frame.add', input: { shot: shotIds[index], role: 'end', time: shot.duration, file: fileIds[index][1] }, as: `$end${index}` },
  ]));
  await apply([
    { op: 'frame.set', input: { id: frames.$begin2, source: frames.$end1 } },
    { op: 'frame.add', input: { shot: shotIds[2], role: 'middle', time: .65, file: fileIds[2][0] } },
    { op: 'note.add', input: { shot: shotIds[0], time: .5, text: '빛이 선체를 타고 들어오는 방향', arrow: { from: [.2, .65], to: [.58, .43] } } },
  ]);
  const reference = await (await get(`${route}/instance-add`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId: 'add-work-reference', base: (await concept()).base, package: 'aic.mindmap', title: 'Approach directing notes' }) })).json() as Any;
  assert.ok(reference.ok && reference.instance, JSON.stringify(reference).slice(0, 700));
  const ref = await apply([{ op: 'node.add', input: { title: '16초 연속 접근 · 카메라 방향 유지' }, as: '$premise' }], reference.instance);
  const link = await apply([{ op: 'core.link.add', input: { from: shotIds[2], targets: [shotIds[1], ref.$premise], label: '칸 사이 접속 연출 참고' }, as: '$continuity' }]);
  const committed = await (await get(`${route}/cursor`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'done' }) })).json() as Any;
  assert.ok(committed.ok, JSON.stringify(committed).slice(0, 700));
  const merged = await mcp('apply_operation', { document: documentId, instance, request_id: 'check-read-scope',
    base_revision: (await concept()).base, steps: [{ op: 'core.memo.add', input: { text: 'Isolated end-to-end check of the storyboard scope and native record links.' } }], done: true });
  assert.ok(merged.ok, JSON.stringify(merged).slice(0, 700));
  const linked = await mcp('read_concept', { document: documentId, link: link.$continuity });
  assert.match(JSON.stringify(linked), /16초 연속 접근/);
  const detail = await mcp('read_concept', { document: documentId, instance, scope: shotIds[0] });
  assert.match(JSON.stringify(detail), /백악기 지구와 개척선/);
  assert.match(JSON.stringify(detail), /태양광|공통|Lighting/);
  report.nativeLinks = { id: link.$continuity, crossScreenTarget: ref.$premise };
  const seeded = screen(await concept());
  assert.equal(seeded.duration, 16);
  assert.deepEqual(seeded.shots.map((s: Any) => s.start), [0, 3, 5, 7, 9, 11, 13.5]);
  report.fixture = { originalStillFiles: 14, originalMediaStream: true, shots: seeded.shots.map((s: Any) => ({ id: s.id, name: s.name, start: s.start, duration: s.duration })), duration: seeded.duration };

  console.log('Checking the real storyboard frame and timeline');
  await browser.open(url, human, documentId);
  await until(() => browser!.frame(`document.querySelectorAll('#shots [data-shot]').length===7`), 'seven shot cards');
  await until(() => browser!.frame(`document.querySelectorAll('#timeline [data-timeline-shot]').length===7`), 'seven timeline segments');
  const at = (time: number) => browser!.frame(`(()=>{const e=document.getElementById('scrub');e.value=${time};e.dispatchEvent(new Event('input',{bubbles:true}));return Number(e.value)})()`);
  const preview = () => browser!.frame(`(()=>{ const p=document.querySelector('#preview');const i=document.querySelector('#still-a');const v=document.querySelector('#preview-video');return {shot:p.dataset.shot,file:p.dataset.file,take:p.dataset.take,picture:Boolean(i?.complete&&i?.naturalWidth),video:v&&{ready:v.readyState,time:v.currentTime,visible:!v.hidden&&getComputedStyle(v).display!=='none'}};})()`);
  await at(.5);
  await until(async () => { const p = await preview(); return p.shot === shotIds[0] && p.picture; }, 'first shot image pixels');
  await browser.click('#play');
  await until(async () => (await preview()).shot === shotIds[1], 'real animatic playback crosses a cut');
  await browser.click('#play');
  await at(7.5);
  await until(async () => (await preview()).shot === shotIds[3], 'timeline scrub selects the fourth shot');
  report.playback = { consecutiveCut: true, scrub: true };

  // Verify atomic replacement on the first frame, using the UI upload control rather than writing the record directly.
  await browser.click(`#shots [data-shot="${shotIds[0]}"]`);
  await browser.click('[data-panel="frames"]');
  const thumbState = () => browser!.frame(`(()=>{const img=document.querySelector('#shots [data-shot="${shotIds[0]}"] img');const src=img?.currentSrc;return img?.naturalWidth&&src?src.slice(-80):null})()`);
  const oldThumb = await until(thumbState, 'original first thumbnail');
  await browser.click(`[data-frame="${frames.$begin0}"]`);
  await browser.click(`[data-replace-frame="${frames.$begin0}"]`);
  await browser.upload('#image-input', [media.images[1][0]]);
  await until(async () => screen(await concept()).frames.find((f: Any) => f.id === frames.$begin0)?.file === fileIds[1][0], 'the selected frame file is replaced');
  await at(.4);
  await until(async () => { const p = await preview(); return p.file === fileIds[1][0] && p.picture; }, 'replacement image loaded, including the preview');
  await until(async () => { const thumb = await thumbState(); return thumb && thumb !== oldThumb; }, 'the visible thumbnail refreshed along with the preview');
  report.replacedFrame = frames.$begin0;

  // A distinct take is uploaded to the same shot and accepted in the editor.
  await browser.click('[data-panel="takes"]');
  await browser.click('#add-take');
  await browser.upload('#video-input', [media.video]);
  const take = await until(async () => screen(await concept()).takes.find((t: Any) => t.shot === shotIds[0]), 'the shot has a video version');
  const decision = `[data-accept-take="${take.id}"]`;
  const ready = (selector: string) => browser!.frame(`(()=>{const b=document.querySelector(${JSON.stringify(selector)});return Boolean(b&&!b.disabled&&document.body.dataset.busy!=='true');})()`);
  await until(() => ready(decision), 'video version controls are ready');
  await browser.click(decision);
  await until(async () => screen(await concept()).shots[0].accepted === take.id, 'the video version is accepted');
  await until(() => browser!.frame(`document.querySelector(${JSON.stringify(decision)})?.textContent.includes('Revert to stills') && document.body.dataset.busy!=='true'`), 'the accepted version is visible and idle');
  const trim = `[data-take="${take.id}"] details`;
  const ranges = process.env.AIC_CHECK_RANGES !== '0';
  if (ranges) {
    await until(() => ready(`${trim} [data-save]`), 'the source range form is ready');
    await browser.click(`${trim} summary`);
    const valid = await browser.frame(`(()=>{const form=document.querySelector(${JSON.stringify(trim + ' form')});form.elements.namedItem('in').value='0.1';form.elements.namedItem('out').value='2';return form.checkValidity() || Array.from(form.elements).filter(e=>e.validationMessage).map(e=>e.validationMessage).join(', ');})()`);
    assert.equal(valid, true);
    await browser.pointerClick(`${trim} [data-save]`);
    await until(async () => {
      const current = screen(await concept()).takes.find((x: Any) => x.id === take.id);
      if (current?.in === .1 && current?.out === 2) return true;
      const diagnostic = await browser!.frame(`(()=>{const d=document.querySelector(${JSON.stringify(trim)});return {status:document.querySelector('#status')?.textContent,busy:document.body.dataset.busy,preview:document.querySelector('#preview').dataset.take,fields:Array.from(d?.querySelectorAll('input')??[]).map(i=>[i.name,i.value]),open:d?.open}})()`);
      throw new Error(JSON.stringify(diagnostic));
    }, 'the artist-selected video trim is saved', 8000);
  }
  await at(.9);
  await until(async () => { const p = await preview(); return p.shot === shotIds[0] && p.video?.visible && p.video.ready >= 2; }, 'decoded video from the accepted version');
  if (ranges) {
    await at(2.5);
    await until(async () => { const p = await preview(); return p.shot === shotIds[0] && p.picture && !p.video?.visible; }, 'still image fallback fills the short version remainder');
    await until(() => ready(decision), 'the accepted version can be toggled');
    await browser.click(decision);
    await until(async () => screen(await concept()).shots[0].accepted === null, 'the accepted take can revert to the animatic');
    await until(() => ready(decision), 'the reverted version can be toggled');
    await browser.click(decision);
    await until(async () => screen(await concept()).shots[0].accepted === take.id, 'the same version can be accepted again');
  }
  await at(3.35);
  await until(async () => { const p = await preview(); return p.shot === shotIds[1] && p.picture && !p.video?.visible; }, 'the next shot still uses its image');
  report.take = { id: take.id, videoDecoded: true, ...(ranges ? { trimmed: [.1, 2], reversible: true, shortTakeFallback: true } : {}), nextShotImage: true };
  await browser.click(`#shots [data-shot="${shotIds[1]}"]`);
  await at(3.35);
  await until(() => browser!.frame(`!document.getElementById('ai-form').hidden`), 'the in-context AI selection form');
  await browser.frame(`(()=>{const input=document.getElementById('ai-message');input.value='Current storyboard timing';input.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await browser.click('#ai-send');
  const selection = await until(async () => {
    const reply = await mcp('read_selection', { document: documentId });
    return JSON.stringify(reply).includes('Current storyboard timing') && reply;
  }, 'MCP receives the picked shot and playback time');
  assert.match(JSON.stringify(selection), new RegExp(shotIds[1]));
  report.selection = { shot: shotIds[1], read: true };

  console.log('Checking shot package, saved work and native import');
  await browser.click(`#shots [data-shot="${shotIds[0]}"]`);
  await browser.click('[data-panel="shot"]');
  const manual = '백악기 지구 왼쪽으로 은백색 개척선이 천천히 접근한다. 화면에 글자를 넣지 않는다.';
  await apply([
    { op: 'shot.set', input: { id: shotIds[0], prompt: manual } },
    { op: 'scene.set', input: { id: seed.$scene, fields: { lighting: '대기권의 푸른 가장자리와 차분한 그림자' } } },
  ]);
  await until(() => browser!.frame(`document.getElementById('prompt-output')?.value===${JSON.stringify(manual)}`), 'manual prompt persists when a shared field changes');
  await browser.click('#export-open');
  await browser.click('input[data-package="end"]');
  await browser.click('input[data-package="reference-2"]');
  const before = new Set(((await (await get(`${route}/files`)).json()) as Any).files.map((file: Any) => file.id));
  await browser.click('#bundle-export');
  const bundle = await until(async () => ((await (await get(`${route}/files`)).json()) as Any).files.find((file: Any) =>
    !before.has(file.id) && String(file.fileName).endsWith('.zip')), 'the locally generated shot input ZIP');
  const zip = Buffer.from(await (await get(`${route}/files/${bundle.id}`)).arrayBuffer());
  const saved = path.join(directory.folder, 'aic-screens', plugin, instance, bundle.fileName);
  await until(() => fs.existsSync(saved) && fs.statSync(saved).size === zip.length, 'AIC saves the shot ZIP to the local work folder');
  assert.equal(digest(fs.readFileSync(saved)), digest(zip));
  const entries = unzip(zip);
  const metadata = [...entries].find(([name]) => name.endsWith('.json'));
  assert.ok(metadata && metadata[1].toString().includes('16:9'), 'shot package has aspect ratio metadata');
  const inputs = JSON.parse(metadata[1].toString()).inputs;
  assert.deepEqual(inputs.map((item: Any) => item.role), ['start', 'design-reference', 'motion-reference']);
  const promptFile = [...entries].find(([name]) => /prompt.*\.txt/i.test(name));
  assert.ok(promptFile, 'shot package has the editable prompt');
  assert.equal(promptFile[1].toString().trim(), manual);
  report.manualPromptPreserved = true;
  assert.ok([...entries.values()].some((bytes) => digest(bytes) === digest(fs.readFileSync(media.images[1][0]))), 'package contains the chosen image bytes');
  const packageFile = path.join(out, 'Storyboard-A-shot-inputs.zip');
  fs.writeFileSync(packageFile, zip);
  report.shotPackage = { entries: [...entries.keys()], file: packageFile };

  await browser.open(url, human, documentId);
  await until(() => browser!.frame(`document.querySelectorAll('#shots [data-shot]').length===7`), 'the same shots after reopening');
  assert.equal(screen(await concept()).shots[0].accepted, take.id);
  assert.equal(screen(await concept()).frames.find((f: Any) => f.id === frames.$begin0).file, fileIds[1][0]);
  await at(.75);
  await until(async () => { const p = await preview(); return p.video?.visible && p.video.ready >= 2; }, 'persisted video reopens through AIC file reference');
  await at(8);
  await until(async () => { const p = await preview(); return p.shot === shotIds[3] && p.picture; }, 'the image visible in the demonstration screenshot');
  const screenshot = path.join(out, '2D-storyboard.png');
  await browser.photo(screenshot);
  report.screenshot = screenshot;
  const done = await (await get(`${route}/cursor`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'done' }) })).json() as Any;
  assert.ok(done.ok, JSON.stringify(done).slice(0, 700));
  const snapshot = path.join(out, '2D-storyboard-work.zip');
  const exported = await exportWorkViaCore(url, human, documentId, snapshot, { originals: true });
  assert.equal(exported.missing, 0);
  const imported = await importViaCore(url, human, 'Default', snapshot, false);
  assert.equal(imported.works.length, 1);
  assert.notEqual(imported.works[0].id, documentId);
  const copy = screen(await concept(imported.works[0].id));
  assert.equal(copy.duration, 16);
  assert.deepEqual(copy.shots.map((s: Any) => s.id), shotIds);
  assert.equal(copy.shots[0].accepted, take.id);
  assert.equal(copy.frames.find((f: Any) => f.id === frames.$begin0).file, fileIds[1][0]);
  const replay = Buffer.from(await (await get(`/api/documents/${imported.works[0].id}/files/${video}`)).arrayBuffer());
  assert.equal(digest(replay), digest(fs.readFileSync(media.video)));
  report.persistence = { browserReopened: true, nativeWorkExport: snapshot, reimportedWork: imported.works[0].id, importedMediaDigestVerified: true };

  console.log('Checking video removal from the editor and AIC MCP');
  const alternate = (await apply([{ op: 'take.add', as: '$alternate', input: {
    shot: shotIds[0], name: 'Alternate video for the removal check', file: video, duration: 3,
  } }])).$alternate;
  await browser.click(`#shots [data-shot="${shotIds[0]}"]`);
  await browser.click('[data-panel="takes"]');
  const alternateRow = `[data-take="${alternate}"]`;
  await until(() => ready(`${alternateRow} button`), 'the alternate version is in the editor');
  await browser.click(`${alternateRow} .buttons button:first-child`);
  await until(async () => (await preview()).take === alternate, 'the alternate version is being viewed');
  await browser.frame(`(()=>{document.getElementById('ai-message').value='Current video version';return true})()`);
  await browser.click('#ai-send');
  await until(async () => {
    const result = JSON.stringify(await mcp('read_selection', { document: documentId }));
    return result.includes('Current video version') && result.includes(`Viewing video version [${alternate}]`);
  }, 'AIC MCP identifies the video version currently being viewed');
  const release = await (await get(`${route}/cursor`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'done' }) })).json() as Any;
  assert.ok(release.ok, JSON.stringify(release).slice(0, 700));
  const removed = await mcp('apply_operation', { document: documentId, instance, request_id: 'check-remove-take',
    base_revision: (await concept()).base, steps: [{ op: 'take.remove', input: { id: alternate } }], done: true });
  assert.ok(removed.ok, JSON.stringify(removed).slice(0, 700));
  await until(() => browser!.frame(`!document.querySelector(${JSON.stringify(alternateRow)})`), 'the editor refreshes after MCP removal');
  await at(.75);
  await until(async () => { const p = await preview(); return p.take === take.id && p.video?.visible; }, 'the accepted version continues playing');
  const removeButton = `[data-remove-take="${take.id}"]`;
  await until(() => ready(removeButton), 'the accepted version has a Remove video button');
  await browser.click(removeButton);
  await until(async () => {
    const current = screen(await concept());
    return current.shots[0].accepted === null && !current.takes.some((item: Any) => item.id === take.id);
  }, 'the accepted version is removed and its shot reverts');
  await until(async () => { const p = await preview(); return p.picture && !p.video?.visible && p.shot === shotIds[0]; }, 'the image plays again after button removal');
  const kept = Buffer.from(await (await get(`${route}/files/${take.file}`)).arrayBuffer());
  assert.equal(digest(kept), digest(fs.readFileSync(media.video)));
  report.videoRemoval = { ui: true, mcp: true, viewedVersionSelection: true, stillsRestored: true, originalMediaDigestVerified: true };

  report.browserErrors = browser.exceptions;
  assert.deepEqual(browser.exceptions, [], 'No uncaught browser errors');
  fs.writeFileSync(path.join(out, 'verification.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close().catch(() => undefined);
  await agent.close();
  await core.close();
}

function unzip(bytes: Buffer) {
  const entries = new Map<string, Buffer>();
  const marker = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(marker >= 0, 'The exported ZIP has a central directory');
  const count = bytes.readUInt16LE(marker + 10);
  for (let i = 0, at = bytes.readUInt32LE(marker + 16); i < count; i += 1) {
    assert.equal(bytes.readUInt32LE(at), 0x02014b50);
    const method = bytes.readUInt16LE(at + 10), packed = bytes.readUInt32LE(at + 20);
    const nameSize = bytes.readUInt16LE(at + 28), extra = bytes.readUInt16LE(at + 30), comment = bytes.readUInt16LE(at + 32);
    const where = bytes.readUInt32LE(at + 42), name = bytes.toString('utf8', at + 46, at + 46 + nameSize);
    const start = where + 30 + bytes.readUInt16LE(where + 26) + bytes.readUInt16LE(where + 28);
    const value = bytes.subarray(start, start + packed);
    assert.ok(method === 0 || method === 8, 'ZIP uses a supported storage format');
    entries.set(name, method === 0 ? value : inflateRawSync(value));
    at += 46 + nameSize + extra + comment;
  }
  return entries;
}
