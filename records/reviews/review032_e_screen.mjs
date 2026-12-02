// sol E 리뷰의 실제 브라우저 반례. 기존 57단계를 그대로 돌리고 마지막에 반례 3개를 덧붙인다.
// 통과는 현재 결함을 재현했다는 뜻이다. 시험용 데이터만 사용하며 구현 파일은 바꾸지 않는다.
// node records/reviews/review032_e_screen.mjs (AIC_BROWSER, AIC_PORT, AIC_SHOTS는 기존 화면 시험과 같다.)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const original = fs.readFileSync(path.join(root, 'tests/browser/screen.check.mjs'), 'utf8');
const marker = "  await step('화면 코드에 오류가 나지 않았다'";
if (!original.includes(marker)) throw new Error('화면 시험의 삽입 위치를 찾지 못했다');

const extra = String.raw`
  const solMainSession = frameSession;
  // 원래 시험은 개념 p1으로 돌아온 상태다. 외부 연결 기본 화면으로 다시 옮긴다.
  const reviewMove = JSON.parse(await mcp('propose_switch', { document: doc, request_id: 'sol-e-move', base_revision: await lastRev(), to: linkState.inst }));
  assert.equal(reviewMove.ok, true, JSON.stringify(reviewMove));
  await waitFor(async () => hostEval('drawnRev === ' + JSON.stringify(await lastRev())), 'sol 다시 그리기');
  await hostClick('#band button', '옮기기');
  await waitFor(() => hostEval('screenKind === "link" && !!document.querySelector("#linkView .link-screen")'), 'sol 기본 화면');

  await step('sol F1 반례: 조각으로 장면을 아는 보고도 결과물 탭에서는 장면 모름으로 나온다', async () => {
    const before = await linkOf(linkState.inst);
    const mapping = before.representations[0].mapping.find(m => m.keys.some(k => k.key === linkState.scenes[0]));
    const edited = await linkCmd({ edit: { externalId: linkState.rep.externalId, change: { kind: 'comment', piece: mapping.pieces[0] } } });
    const observed = JSON.parse(await mcp('observe_representation', { document: doc, representation: linkState.rep.id }));
    assert.equal(observed.ok, true, JSON.stringify(observed));
    const read = await linkOf(linkState.inst);
    const report = read.representations[0].reports.find(p => p.vendorId === edited.report.id);
    assert.deepEqual(report.keys, []);
    assert.deepEqual(report.pieces, [mapping.pieces[0]]);
    assert.equal(read.transmissions.find(t => t.id === report.basis).artifact, linkState.artifact);
    // 코어의 장면 범위 읽기는 이 보고가 장면에 닿는다는 것을 이미 안다.
    const scoped = JSON.parse(await mcp('read_reports', { document: doc, scene: linkState.scenes[0] }));
    assert.ok(scoped.representations[0].reports.some(p => p.id === report.id));
    await hostClick('#tabArtifact');
    await hostEval('(() => { const s = document.querySelector("#artifactHead select"); s.value = ' + JSON.stringify(linkState.artifact) + '; s.dispatchEvent(new Event("change")); return true; })()');
    await waitFor(() => hostEval('document.getElementById("artifactLinkNote").textContent.includes("장면을 모르는 것 1개")'), 'sol 잘못된 장면 모름 표시');
    const badge = await hostEval('document.querySelector(' + JSON.stringify('.scene-links[data-key="' + linkState.scenes[0] + '"]') + ').textContent');
    assert.ok(!badge.includes('처리하지 않은 보고'), badge);
    await shot('sol-e-F1-piece-report');
    await hostClick('#tabMemo');
  });

  await step('sol F2 반례: 작업 A의 보고 처리 이유가 같은 rr id의 작업 B 보고에 들어간다', async () => {
    const current = await linkOf(linkState.inst);
    const report = current.representations[0].reports.find(p => p.keys.length > 0);
    assert.ok(report);
    if (!(await hostEval('!!document.querySelector(' + JSON.stringify('#linkView [data-reason="' + report.id + '"]') + ')'))) await hostClick('#linkView [data-toggle="' + linkState.rep.id + '"]');
    const reason = 'A 작업에만 해당하는 처리 이유';
    await hostEval('(() => { const e = document.querySelector(' + JSON.stringify('#linkView [data-reason="' + report.id + '"]') + '); e.value = ' + JSON.stringify(reason) + '; e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()');
    const made = JSON.parse(await mcp('create_document', { title: 'sol E 독립 작업 B', plugin: 'aic.story' }));
    const d = made.documentId;
    assert.ok(d, JSON.stringify(made));
    const apiB = async (suffix, body) => (await fetch(U + '/api/documents/' + d + suffix, { method: body ? 'POST' : 'GET', headers: H(keys.human), ...(body ? { body: JSON.stringify(body) } : {}) })).json();
    const row = JSON.parse(await mcp('apply_operation', { document: d, request_id: 'sol-e-b-row', base_revision: made.revision, steps: [{ op: 'row.add', as: '$s', input: { list: 'scene', lines: ['B만의 장면'] } }] }));
    assert.equal(row.ok, true, JSON.stringify(row));
    const begun = await mcp('begin_generation', { document: d, request_id: 'sol-e-b-gen', base_revision: row.revision, scope: [row.ids.$s] });
    const generation = JSON.parse(begun.slice(0, begun.indexOf('\n\n재료 글\n'))).generation;
    const artifact = JSON.parse(await mcp('finish_generation', { document: d, generation, body: '<<' + row.ids.$s + '>>\nB의 글' }));
    assert.equal(artifact.ok, true, JSON.stringify(artifact));
    const add = JSON.parse(await mcp('add_instance', { document: d, request_id: 'sol-e-b-link', base_revision: (await apiB('/instances')).latest, connection: 'picture-tool' }));
    assert.equal(add.ok, true, JSON.stringify(add));
    const p = JSON.parse(await mcp('propose_switch', { document: d, request_id: 'sol-e-b-switch', base_revision: add.revision, to: add.instance }));
    assert.equal(p.ok, true, JSON.stringify(p));
    const switched = await apiB('/switch', { requestId: 'sol-e-b-agree', base: (await apiB('/instances')).latest, proposal: p.proposal.id, action: 'agree' });
    assert.equal(switched.ok, true, JSON.stringify(switched));
    const sent = JSON.parse(await mcp('send_artifact', { document: d, request_id: 'sol-e-b-send', artifact: artifact.artifact }));
    assert.equal(sent.ok, true, JSON.stringify(sent));
    for (let i = 0; i < Number(report.id.slice(2)); i++) await linkCmd({ edit: { externalId: sent.transmission.representation.externalId, change: { kind: 'comment', key: row.ids.$s } } });
    const observed = JSON.parse(await mcp('observe_representation', { document: d, representation: sent.transmission.representation.id }));
    assert.equal(observed.ok, true, JSON.stringify(observed));
    await hostEval('refreshDocuments()');
    await hostEval('(() => { const s = document.getElementById("documents"); s.value = ' + JSON.stringify(d) + '; s.dispatchEvent(new Event("change")); return true; })()');
    await waitFor(() => hostEval('documentId === ' + JSON.stringify(d) + ' && !!document.querySelector("#linkView .link-screen")'), 'sol B 기본 화면');
    if (!(await hostEval('!!document.querySelector(' + JSON.stringify('#linkView [data-reason="' + report.id + '"]') + ')'))) await hostClick('#linkView [data-toggle="' + sent.transmission.representation.id + '"]');
    const value = await hostEval('document.querySelector(' + JSON.stringify('#linkView [data-reason="' + report.id + '"]') + ').value');
    assert.equal(value, reason, '독립된 작업 B의 칸에 A의 이유가 자동으로 채워졌다');
    await hostClick('#linkView [data-report="' + report.id + '"] [data-outcome="ignored"]');
    await waitFor(async () => (await apiB('/link/' + add.instance)).representations[0].settled.reports.some(p => p.id === report.id), 'sol B 처리 저장');
    const stored = (await apiB('/link/' + add.instance)).representations[0].settled.reports.find(p => p.id === report.id);
    assert.equal(stored.settlement.reason, reason, 'A의 이유로 B의 보고가 실제 처리됐다');
    await shot('sol-e-F2-cross-document-reason');
    await hostEval('(() => { const s = document.getElementById("documents"); s.value = ' + JSON.stringify(doc) + '; s.dispatchEvent(new Event("change")); return true; })()');
    await waitFor(() => hostEval('documentId === ' + JSON.stringify(doc) + ' && !!document.querySelector("#linkView .link-screen")'), 'sol A 복귀');
  });

  await step('sol F3 반례: 보기를 닫아도 앞서 요청한 느린 보기 응답이 다시 연다', async () => {
    const concepts = (await instancesOf()).instances.filter(i => i.kind === 'concept');
    assert.ok(concepts.length >= 2);
    await hostEval('openView(' + JSON.stringify(concepts[0].id) + ')');
    await waitFor(() => hostEval('viewFrameReady'), 'sol 첫 보기');
    const target = concepts[1].id;
    await hostEval('(() => { globalThis.solFetch = window.fetch; globalThis.solReady = false; globalThis.solGate = new Promise(r => globalThis.solRelease = r); window.fetch = async (...a) => { const response = await solFetch(...a); if (String(a[0]).includes("/screen?instance=' + target + '")) { solReady = true; await solGate; } return response; }; globalThis.solPending = openView(' + JSON.stringify(target) + '); return true; })()');
    await waitFor(() => hostEval('solReady'), 'sol 늦출 보기 응답');
    await hostClick('#viewHead button', '닫기');
    assert.equal(await hostEval('viewInstance'), null);
    await hostEval('solRelease(); true');
    await hostEval('solPending');
    assert.equal(await hostEval('viewInstance.id'), target, '닫기 뒤 도착한 옛 요청이 보기를 다시 열었다');
    await shot('sol-e-F3-view-reopens');
    await hostEval('window.fetch = solFetch; closeView(); true');
    frameSession = solMainSession;
  });

`;

const transient = path.join(root, 'tests/browser', '.sol-review-e-' + randomUUID() + '.mjs');
try {
  fs.writeFileSync(transient, original.replace(marker, extra + marker));
  const child = spawn(process.execPath, [transient], { cwd: root, env: process.env, stdio: 'inherit', windowsHide: true });
  process.exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code ?? 1)); });
} finally {
  fs.unlinkSync(transient);
}
