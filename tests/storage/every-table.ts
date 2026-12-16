// 모든 표에 줄을 넣고(fillEveryTable), DocTx 와 Storage 의 모든 읽기로 다시 읽는다(readEverything). 두 저장 구현이 같은 결과를 내는지,
// 옮긴 저장소가 옮기기 전과 같은지 볼 때 쓴다(032 2.3절). 글에는 한글, 이모지, 줄바꿈(CRLF)을, JSON 칸에는 NUL 문자(JSON 글에서는
// \u0000 으로 이스케이프된다)를, blob 에는 0 바이트를 넣는다. PostgreSQL 의 글 칸은 NUL 문자를 받지 않으므로 JSON 이 아닌 글 칸에는 넣지 않는다.
// 넣은 차례로 읽는 표(artifacts, outputs, 참여자, ref_index 같은 것)는 차례가 드러나도록 id 의 글 차례와 다른 차례로 넣는다.
import { createHash } from 'node:crypto';
import { COMMON, type Storage } from '../../packages/core/src/index.ts';

const T0 = '2026-11-18T00:00:00.000Z';
const T1 = '2026-11-18T00:00:01.000Z';
const tricky = '한글 English 😀 é\r\n둘째 줄\n"따옴표" \\ 끝';
/** JSON 칸과 blob 에만 넣는다. */
const withNul = `${tricky} \u0000 NUL`;
export const BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a, 0xff, 0x00, 0xfe]);
export const KEY_HASHES = ['k'.repeat(64), 'j'.repeat(64)];
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

export async function fillEveryTable(storage: Storage, doc: string): Promise<void> {
  // 넣은 차례가 id 의 글 차례와 다르다(ai-9 가 human-x 보다 앞).
  await storage.ensureParticipants([
    { id: 'ai-9', kind: 'ai', name: `AI ${tricky}` },
    { id: 'human-x', kind: 'human', name: '사람' },
  ]);
  await storage.insertKey(KEY_HASHES[0], 'human-x', T0);
  await storage.insertKey(KEY_HASHES[1], 'ai-9', T0);
  await storage.revokeKey(KEY_HASHES[1], T1);
  await storage.transaction(doc, async (tx) => {
    await tx.insertDocument(`모든 표 ${tricky}`, T0);
    await tx.nextId('n');
    await tx.nextId('n');
    await tx.nextSeq('ord');
    await tx.nextRevisionId();
    await tx.insertBranch(COMMON, 'h1');
    await tx.insertBranch('human-x', 'h1');
    await tx.insertBranch('ai-9', 'h1');
    await tx.setBranchEnd('ai-9', 'h2');
    await tx.setLastApplied('ai-9', 'h2');
    const change = (record: string, type: string, after: unknown, extra: object = {}) => ({ record, type, owner: 'p1', before: null, after, ...extra });
    await tx.insertRevision(
      { id: 'h1', seq: 1, branch: COMMON, kind: 'init', parents: [], participant: 'ai-9', tool: { name: withNul }, requestId: null, cause: null, summary: `처음 ${tricky}`, createdAt: T0 },
      [change('n2', 'node', { name: withNul }), change('n1', 'memo', { text: '메모' }, { position: { refs: { a: 'n2' }, moved: true } })],
    );
    await tx.insertRevision(
      { id: 'h2', seq: 2, branch: 'ai-9', kind: 'op', parents: ['h1'], participant: 'ai-9', tool: null, requestId: 'r1', cause: { humanWords: [{ text: tricky }] }, summary: '둘째', createdAt: T1 },
      [change('n2', 'node', { name: '바뀜' }), change('n3', 'memo', { text: '둘째 메모' })],
    );
    await tx.insertRevision(
      { id: 'h10', seq: 10, branch: COMMON, kind: 'merge', parents: ['h1', 'h2'], participant: null, tool: null, requestId: null, cause: null, summary: '합침', createdAt: T1 },
      [change('n2', 'node', { name: '바뀜' }, { sourceRevision: 'h2' }), change('n1', 'memo', null, { before: { text: '메모' } })],
    );
    await tx.insertRevision({ id: 'h11', seq: 11, branch: COMMON, kind: 'switch', parents: ['h10'], participant: 'human-x', tool: null, requestId: null, cause: null, summary: '옮김', createdAt: T1 }, []);
    await tx.putCommonRecord({ id: 'n2', type: 'node', owner: 'p1', content: { name: withNul, list: [1.5, -2, 1e21, null, true] }, rev: 'h1' });
    await tx.putCommonRecord({ id: 'n10', type: 'node', owner: 'p1', content: { name: '열' }, rev: 'h1' });
    await tx.putCommonRecord({ id: 'n9', type: 'node', owner: null, content: {}, rev: 'h1' });
    await tx.putCommonRecord({ id: 'n2', type: 'node', owner: 'p1', content: { name: '바뀜' }, rev: 'h10' });
    await tx.putCommonRecord({ id: 'gone', type: 'node', owner: null, content: {}, rev: 'h1' });
    await tx.deleteCommonRecord('gone');
    await tx.replaceOverlay('ai-9', [
      { id: 'n9', type: 'node', owner: null, content: null, rev: 'h2' },
      { id: 'n10', type: 'node', owner: 'p1', content: { name: tricky }, rev: 'h2' },
    ]);
    await tx.insertRefs('h1', [
      { from: 'n9', to: 'T', kind: 'mention' },
      { from: 'n10', to: 'T', kind: 'memo_mark', soft: true },
      { from: 'n10', to: 'A', kind: 'mention' },
    ], 'x1');
    await tx.insertRefs('h1', [{ from: 'n9', to: 'T', kind: 'mention' }], 'x1');
    await tx.insertRefs('h2', [{ from: 'n1', to: 'T', kind: 'mention' }], 'x2');
    await tx.insertRefs('h11', [{ from: 'n1', to: 'Z', kind: 'mention' }], 'x2');
    await tx.deleteRefsOfRevision('h11');
    await tx.insertMerge('h10', 'h9', 'original');
    await tx.insertMerge('h10', 'h2', 'correction');
    await tx.insertMerge('h10', 'h12', 'original');
    await tx.insertConflict({ id: 'c2', record: 'n2', reason: 'same_record', sides: [{ by: 'ai-9', text: tricky }] as never, resolvedBy: null });
    await tx.insertConflict({ id: 'c1', record: 'n9', reason: 'same_record', sides: [] as never, resolvedBy: null });
    await tx.insertConflict({ id: 'c3', record: 'n10', reason: 'same_record', sides: [] as never, resolvedBy: null });
    await tx.resolveConflict('c1', 'h10');
    await tx.updateConflictSides('c3', [{ by: 'human-x' }] as never);
    await tx.saveRequest('ai-9', 'r1', 'hash1', { ok: true, text: withNul }, 'h2');
    await tx.saveRequest('ai-9', 'r2', 'hash2', { ok: false }, 'h10');
    await tx.insertNotice(10, 1, 'human-x', { kind: 'ref_target_removed', record: 'n1', detail: { target: withNul } } as never);
    await tx.insertNotice(10, 0, 'human-x', { kind: 'ref_target_removed', record: 'n2' } as never);
    await tx.putBlob(withNul);
    await tx.putBlob('');
    await tx.putBlob('x'.repeat(100_000));
    await tx.putBlobBytes(BYTES);
    await tx.insertGeneration({
      id: 'g1', commonRev: 'h10', participantRev: 'h2', unconfirmed: true, scope: ['n2'], status: 'open', participant: 'ai-9', requestId: 'gr1', medium: 'text',
      material: sha(tricky), materialKey: null, sections: [{ key: 'n2', label: tricky, content: tricky }], bodyDigest: null, artifact: null, createdAt: T0, instance: 'p1',
    });
    await tx.finishGeneration('g1', sha(''), 'a2');
    await tx.insertGeneration({
      id: 'g2', commonRev: 'h10', participantRev: 'h10', unconfirmed: false, scope: null, status: 'open', participant: 'human-x', requestId: 'gr2', medium: 'text',
      material: sha(''), materialKey: sha('k'), sections: [], bodyDigest: null, artifact: null, createdAt: T1, instance: null,
    });
    const artifact = (id: string) => ({ id, medium: 'text', digest: sha(tricky), generation: 'g1', scope: null, mapping: [{ key: 'n2', label: tricky, start: 0, end: 3 }], missing: [], createdBy: 'ai-9', createdAt: T0 });
    await tx.insertArtifact(artifact('a2'));
    await tx.insertArtifact({ ...artifact('a10'), scope: ['n2'], missing: [{ key: 'n9', label: '없음' }] });
    await tx.insertSelection({ id: 'sel2', participant: 'human-x', artifact: 'a2', position: { format: 'text-range/1', start: 0, end: 2 }, targets: ['n2'], words: tricky, text: '한글', createdAt: T0 });
    await tx.insertSelection({ id: 'sel1', participant: 'human-x', artifact: 'a10', position: { format: 'text-range/1', start: 1, end: 2 }, targets: [], words: null, text: '', createdAt: T1 });
    await tx.insertSelection({ id: 'sel3', participant: 'ai-9', artifact: 'a2', position: { format: 'text-range/1', start: 0, end: 1 }, targets: [], words: null, text: 'x', createdAt: T1 });
    await tx.insertConceptSelection({ id: 'sel4', participant: 'ai-9', instance: 'p1', base: 'h10', role: 'change', said: tricky, records: ['n2'], payload: { box: [1, 2], note: withNul }, createdAt: T1 });
    await tx.setConceptMeasurement('sel4', { box: [3, 4] }, T1);
    await tx.insertConceptSelection({ id: 'sel5', participant: 'human-x', instance: 'p1', base: 'h10', role: 'reference', said: null, records: [], payload: null, createdAt: T1 });
    await tx.clearCurrentSelection('human-x');
    const output = (id: string) => ({ id, instance: 'p1', base: 'h10', format: 'html', mediaType: 'text/html', fileName: `${id}.html`, digest: sha(tricky), bytes: 12, basis: { revision: 'h10' }, createdBy: 'ai-9', createdAt: T1 });
    await tx.insertOutput(output('out2'));
    // k2 는 JSON 자리(as: "json", draft_3d_shape_files.md 6.3절)다. 칸의 값이 옮겨도 남는지 본다
    await tx.insertOutput({ ...output('out10'), basis: null, assets: [{ key: 'k1', file: 'file-10', digest: sha(tricky) }, { key: 'k2', file: 'file-3', digest: sha('{}'), as: 'json' }] });
    // 작업의 파일(마이그레이션 9). 넣은 차례가 id 의 글 차례와 다르다(file-10 이 file-2 보다 앞)
    const workFile = (id: string) => ({
      id, digest: sha(tricky), mediaType: 'image/png', kind: 'image' as const, encoding: null, bytes: 1234, fileName: `${tricky}.png`, width: 30, height: 20,
      reducedKind: 'image' as const, reduced: sha(''), large: true, originalRemovedAt: null, keptUnusedAt: null, createdBy: 'human-x', createdAt: T0,
    });
    await tx.insertWorkFile(workFile('file-10'));
    await tx.insertWorkFile({ ...workFile('file-2'), digest: sha(''), mediaType: 'text/plain; charset=euc-kr', kind: 'text', encoding: 'euc-kr', width: null, height: null, reducedKind: null, reduced: null, large: false });
    // 플러그인이 만든 파일(마이그레이션 16 의 plugin 칸, draft_3d_shape_files.md 4.2절)
    await tx.insertWorkFile({
      ...workFile('file-3'), digest: sha('{}'), mediaType: 'application/json; charset=utf-8', kind: 'text', encoding: 'utf-8', fileName: `${tricky}.json`, width: null, height: null,
      reducedKind: null, reduced: null, large: false, plugin: 'aic.x',
    });
    await tx.setWorkFileOriginalRemoved('file-10', T1);
    await tx.setWorkFileKeptUnused('file-10', T1);
    const proposal = (id: string) => ({
      id, from: 'p1', to: 'p2', proposedBy: 'ai-9', reason: tricky, base: 'h10', switchRevision: null, status: 'waiting_human' as const, aiAnswer: null, humanAnswer: null,
      heldMode: null, commitRevision: null, createdAt: T0, closedAt: null,
    });
    await tx.insertSwitchProposal(proposal('sw2'), { action: 'propose', participant: 'ai-9', at: T0 });
    await tx.updateSwitchProposal({ ...proposal('sw2'), status: 'closed' as never, humanAnswer: { participant: 'human-x', base: 'h10', at: T1 }, closedAt: T1 }, { action: 'decline', participant: 'human-x', at: T1, unseen: ['h11'] });
    await tx.insertSwitchProposal(proposal('sw10'), { action: 'propose', participant: 'ai-9', at: T1 });
    await tx.insertSwitchProposal({ ...proposal('sw1'), status: 'waiting_ai' }, { action: 'propose', participant: 'human-x', at: T1 });
    await tx.insertLinkDescription({ id: 'ld2', instance: 'p2', protocol: 'aic-link/0.1', toolName: tricky, toolVersion: '1', raw: sha('d2'), receivedAt: T0, binding: 'b1' });
    await tx.insertLinkDescription({ id: 'ld1', instance: 'p2', protocol: null, toolName: null, toolVersion: null, raw: sha('d1'), receivedAt: T1, binding: null });
    await tx.insertRepresentation({ id: 'rep2', instance: 'p2', externalId: 'ext-b', link: 'https://example.test/b', label: tricky, transmission: 'tr2', createdAt: T0, binding: 'b1' });
    await tx.insertRepresentation({ id: 'rep1', instance: 'p3', externalId: 'ext-a', link: null, label: null, transmission: 'tr1', createdAt: T1, binding: null });
    const transmission = (id: string, request: string) => ({
      id, instance: 'p2', representation: null, kind: 'send' as const, artifact: 'a2', generation: 'g1', bundle: sha('bundle'), format: 'aic-text/1', includeMaterial: false,
      instructions: tricky, label: null, unconfirmed: true, participant: 'ai-9', aiRequestId: request, aiRequestHash: sha(request), vendorRequestId: `v-${request}`,
      vendorRequest: sha(`req-${request}`), protocol: 'aic-link/0.1', apply: null, remove: null, expectedVersion: null, conditional: null, status: 'requested' as const,
      reason: null, resultVersion: null, job: null, response: null, createdAt: T0, updatedAt: T0, binding: 'b1',
    });
    await tx.insertTransmission(transmission('tr2', 'q2'), { reason: null, results: null, version: null, ord: 1, at: T0, detail: { cost: { kind: 'free' } as never } });
    await tx.updateTransmission(
      { ...transmission('tr2', 'q2'), representation: 'rep2', status: 'done', resultVersion: 'v1', response: sha('resp'), updatedAt: T1 },
      { reason: null, results: [{ key: 'n2', result: 'applied' as never, message: tricky }], version: 'v1', ord: 2, at: T1, detail: { message: withNul } },
    );
    await tx.insertTransmission(
      { ...transmission('tr1', 'q1'), kind: 'update', apply: ['n2'], remove: [], expectedVersion: 'v1', conditional: true, includeMaterial: true, unconfirmed: false },
      { reason: null, results: null, version: null, ord: 3, at: T1 },
    );
    await tx.insertObservation({ id: 'ob2', representation: 'rep2', protocol: 'aic-link/0.1', version: 'v1', created: true, checkedAt: T1, coverage: { complete: false, unchecked: ['n9'] }, job: null, jobStatus: null, invalid: null, response: sha('o2'), ord: 4, observedAt: T1 });
    await tx.insertObservation({ id: 'ob1', representation: 'rep2', protocol: 'aic-link/0.1', version: null, created: null, checkedAt: null, coverage: null, job: 'j1', jobStatus: 'running', invalid: [tricky], response: sha('o1'), ord: 5, observedAt: T1 });
    await tx.insertLinkMappings('tr2', [
      { keys: ['n2'], pieces: ['p-1', 'p-2'], kind: 'split' },
      { keys: ['n9', 'n10'], pieces: ['p-3'], kind: 'combined' },
    ]);
    await tx.insertLinkPieces('ob2', [
      { kind: 'piece', piece: 'p-1', key: 'n2', label: tricky, link: null },
      { kind: 'unmapped', piece: 'p-9', key: null, label: null, link: 'https://example.test/p9' },
      { kind: 'missing_key', piece: null, key: 'n10', label: null, link: null },
    ]);
    await tx.insertReport({
      id: 'rp2', representation: 'rep2', vendorId: 'vr-1', firstSource: 'ob2', kind: 'changed', pieces: ['p-1'], keys: ['n2'], basedOn: 'v1', after: 'v2', basis: 'tr2', source: 'human',
      by: tricky, at: T1, summary: tricky, content: sha('c'), raw: sha('raw'), conflicting: [], ord: 6, receivedAt: T1,
    });
    await tx.insertReport({
      id: 'rp1', representation: 'rep2', vendorId: 'vr-2', firstSource: 'tr1', kind: 'removed', pieces: [], keys: [], basedOn: null, after: null, basis: null, source: 'vendor',
      by: null, at: null, summary: '', content: null, raw: sha('raw2'), conflicting: [], ord: 7, receivedAt: T1,
    });
    await tx.addReportConflict('rp2', sha('other'));
    await tx.addReportConflict('rp2', sha('other'));
    await tx.addReportConflict('rp2', sha('third'));
    const settle = (report: string, requestId: string, ord: number) => ({ report, outcome: 'deferred' as const, reason: tricky, revisions: [], generation: null, participant: 'ai-9', requestId, requestHash: sha(requestId), ord, at: T1 });
    await tx.insertReportSettlement(settle('rp2', 's1', 9));
    await tx.insertReportSettlement(settle('rp1', 's1', 8));
    await tx.insertReportSettlement({ ...settle('rp2', 's2', 8), outcome: 'applied', revisions: ['h10'], generation: 'g1' });
    // 저장소의 플러그인 목록(032 2.4절 10번). 낮은 버전은 바꾸지 않고, 버전은 글이 아니라 번호로 견준다(0.10.0 이 0.9.0 보다 높다)
    await tx.notePlugin('aic.story', '0.9.0');
    await tx.notePlugin('aic.story', '0.4.0');
    await tx.notePlugin('aic.story', '0.10.0');
    await tx.notePlugin('aic.tree', '0.1.0');
    // 작업마다 들어올 수 있는 원격 참여자(마이그레이션 17, cursor.md 13절 10번). 넣은 차례가 id 의 글 차례와 다르고, 켰다 끈 줄은 없다
    await tx.setWorkAccess('remote-10', true, T0);
    await tx.setWorkAccess('remote-2', true, T1);
    await tx.setWorkAccess('remote-3', true, T0);
    await tx.setWorkAccess('remote-3', false, T1);
  });
}

/** 모든 읽기의 결과. 쓰는 메서드는 부르지 않으므로 두 번 읽어도 같다. */
export async function readEverything(storage: Storage, doc: string): Promise<Record<string, unknown>> {
  const outside = {
    documents: (await storage.listDocuments()).filter((d) => d.id === doc),
    participants: (await storage.participants()).filter((p) => ['ai-9', 'human-x'].includes(p.id)),
    participant: await storage.participant('ai-9'),
    none: await storage.participant('없는 사람'),
    keys: [await storage.findKey(KEY_HASHES[0]), await storage.findKey(KEY_HASHES[1]), await storage.findKey('없음')],
    plugins: await storage.storagePlugins(),
    screenPlugins: await storage.screenPlugins(),
    changed: (await storage.lastChangedAt())[doc] ?? null,
    workAccess: (await storage.workAccessRows()).filter((r) => r.document === doc),
  };
  const inside = await storage.transaction(doc, async (tx) => ({
    document: await tx.document(),
    exists: await tx.documentExists(),
    latest: await tx.latestRevision(),
    participants: (await tx.participants()).filter((p) => ['ai-9', 'human-x'].includes(p.id)),
    participant: await tx.participant('human-x'),
    branch: await tx.branch('ai-9'),
    branches: await tx.branches(),
    revision: await tx.revision('h2'),
    common: await tx.revisionsOf(COMMON),
    aiBranch: await tx.revisionsOf('ai-9', 0, 5),
    all: await tx.allRevisions(),
    some: await tx.allRevisions(1, 10),
    lastMerge: await tx.lastCommonRevision('merge'),
    lastSwitch: await tx.lastCommonRevision('switch'),
    // 여러 개를 한 번에 읽는 것(032 2.2절). Map 은 차례가 보이도록 줄의 목록으로 견준다.
    infos: [...(await tx.revisionInfos(['h10', 'h2', '없음', 'h1', 'h2']))],
    info: await tx.revisionInfo('h11'),
    withChanges: [await tx.revisionsWithChanges(COMMON), await tx.revisionsWithChanges(null, 1, 10), await tx.revisionsWithChanges('ai-9')],
    changesOfMany: [...(await tx.changesOfRevisions(['h10', '없음', 'h1', 'h11']))],
    sources: [...(await tx.changeSources([{ revision: 'h10', record: 'n2' }, { revision: 'h10', record: 'n1' }, { revision: 'h1', record: 'n2' }, { revision: 'h9', record: 'n2' }]))],
    commonAfterRecords: await tx.commonChangesAfter(0, ['n1', '없음']),
    changes: await tx.changesOf('h1'),
    change: await tx.changeOfRecord('h10', 'n1'),
    commonAfter: await tx.commonChangesAfter(0),
    memos: await tx.changesOfType('memo'),
    records: await tx.commonRecords(),
    overlay: await tx.overlay('ai-9'),
    refs: await tx.refsOfRevision('h1'),
    refsFrom: await tx.refsFromRecordAt('h1', 'n10'),
    refsTo: await tx.refsToTarget('T'),
    refsToMany: [...(await tx.refsToTargets(['T', 'A', '없음']))],
    refsFromMany: [...(await tx.refsFromRecordsAt([{ revision: 'h1', record: 'n10' }, { revision: 'h1', record: 'n9' }, { revision: 'h11', record: 'n1' }]))],
    removedRefs: await tx.refsOfRevision('h11'),
    lastType: await tx.lastTypeOf('n2'),
    merges: await tx.mergesUpTo(10),
    openConflicts: await tx.openConflicts(),
    conflict: await tx.conflict('c1'),
    request: await tx.findRequest('ai-9', 'r1'),
    mergeBase: await tx.lastMergeBaseSeq('ai-9'),
    notices: await tx.noticesFor('human-x', 0),
    blobs: [await tx.blob(sha(withNul)), await tx.blob(sha('')), (await tx.blob(sha('x'.repeat(100_000))))?.length, await tx.blob(sha('없음'))],
    bytes: await tx.blobBytes(createHash('sha256').update(BYTES).digest('hex')),
    generation: await tx.generation('g1'),
    generation2: await tx.generation('g2'),
    artifact: await tx.artifact('a10'),
    artifacts: await tx.artifacts(),
    selection: await tx.selection('sel1'),
    currentSelection: [await tx.currentSelection('human-x'), await tx.currentSelection('ai-9')],
    conceptSelection: await tx.conceptSelection('sel4'),
    currentConcept: [await tx.currentConceptSelection('ai-9'), await tx.currentConceptSelection('human-x')],
    output: await tx.output('out2'),
    outputs: await tx.outputs(),
    workFile: await tx.workFile('file-10'),
    workFileByDigest: [await tx.workFileByDigest(sha('')), await tx.workFileByDigest('없음')],
    workFiles: await tx.workFiles(),
    proposal: await tx.switchProposal('sw2'),
    proposalEvents: await tx.switchProposalEvents('sw2'),
    openProposal: await tx.openSwitchProposal(),
    descriptions: await tx.linkDescriptions('p2'),
    representation: await tx.representation('rep1'),
    representations: [await tx.representations(), await tx.representations('p2')],
    transmission: await tx.transmission('tr1'),
    byRequest: await tx.transmissionByRequest('ai-9', 'q2'),
    transmissions: [await tx.transmissions(), await tx.transmissions({ status: 'requested' }), await tx.transmissions({ representation: 'rep2', status: 'done' })],
    transmissionEvents: await tx.transmissionEvents('tr2'),
    observations: await tx.observations('rep2'),
    mappings: await tx.linkMappings('tr2'),
    pieces: await tx.linkPieces('ob2'),
    reportByVendor: await tx.reportByVendorId('rep2', 'vr-1'),
    reports: await tx.reports('rep2'),
    report: await tx.report('rp1'),
    settlements: await tx.reportSettlements('rp2'),
    byRequestSettlements: await tx.settlementsByRequest('ai-9', 's1'),
    workAccess: await tx.workAccess(),
  }));
  return { outside, inside };
}
