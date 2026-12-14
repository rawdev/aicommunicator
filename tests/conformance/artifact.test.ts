// 결과물을 조작에 건네기(033 4.1절)와 화면의 결과물 읽기(4.2절)의 코어 쪽 시험(033 6절의 표).
// 결과물은 스토리 인스턴스(p1)에서 생성으로 만들고, 시험용 쪽지 인스턴스(p2)로 옮겨 note.import 로 들인다.
// 쪽지 패키지는 받은 구간을 그대로 쪽지로 만들고 source 에 받은 결과물, 키, 이름, unconfirmed 를 남긴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artifactSections, revisionSeq, type ArtifactRequest, type Cause, type OperationStep, type RecordId, type RevisionId } from '@aic/protocol';
import { AI_ID, Auth, Engine, Generations, HUMAN_ID, MAX_HANDED_TEXT_BYTES, openStorage, Reads, Switches, type DocTx, type InstanceContent, type RequestContext } from '../../packages/core/src/index.ts';
import { fixture, fixtureBuild } from '../fixtures/fixture-plugin.ts';
import { fail, ok, runner, sample, story, world, type World } from './helpers.ts';

let n = 0;
const rid = () => `art-${(n += 1)}`;
const body = (parts: Array<[string, string]>) => parts.map(([k, t]) => `<<${k}>>\n${t}`).join('\n\n');

/** 한글, 그림 문자(이어 붙인 것과 국기 포함), 결합 문자, 줄바꿈이 섞인 장면 글. */
const TEXT = {
  a: '영희가 역에 닿았다 🚉.\n하늘은 맑았다.',
  b: '👨‍👩‍👧 가족이 기다렸다. 철수는 "어서 와" 라고 했다 🇰🇷.',
  c: '밤이 깊었다 🌙. 카페 간판의 é 는 결합 문자다.',
};

type Imported = { id: RecordId; text: string; artifact: string; key: string; label: string; unconfirmed: boolean };

/**
 * 스토리 p1 에 장면 넷을 두고 장면 셋(A, B, C)을 쓴 결과물 하나를 만든다. 넷째 장면(D)은 본문에 없다. 쪽지 인스턴스 p2 를
 * 더하고 옮긴다. unconfirmed 면 AI 가 아직 공통에 들지 않은 변경을 지닌 채 만든다.
 */
async function setup(opts: { unconfirmed?: boolean } = {}) {
  const w = await world('sqlite::memory:', [story, fixture]);
  const sw = new Switches(w.engine);
  const gens = new Generations(w.engine, w.reads);
  const s = await sample(w);
  const more = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'row.add', as: '$장면3', input: { list: 'scene', lines: ['밤이 된다'] } },
      { op: 'row.add', as: '$장면4', input: { list: 'scene', lines: ['아침이 온다'] } },
    ]),
  );
  const scenes = [s.$장면1, s.$장면2, more.ids.$장면3, more.ids.$장면4];
  let base = more.revision;
  if (!opts.unconfirmed) base = ok(await w.apply(w.human, base, [{ op: 'node.add', input: { name: '사람' } }])).revision;
  const made = await makeArtifact(gens, w.ai, base, scenes, [[scenes[0], TEXT.a], [scenes[1], TEXT.b], [scenes[2], TEXT.c]]);
  ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: 'aic.fixture', title: '쪽지함' }));
  const move = async (to: RecordId) => {
    const p = await sw.propose(w.ai, { requestId: rid(), base: await w.latest(), to });
    assert.ok(p.ok, JSON.stringify(p));
    const c = await sw.act(w.human, { requestId: rid(), base: await w.latest(), proposal: p.proposal.id, action: 'agree' });
    assert.ok(c.ok && c.switched, JSON.stringify(c));
  };
  await move('p2');
  return { ...w, sw, gens, scenes, artifact: made.artifact, generation: made.generation, labels: made.labels, move, ...tools(w) };
}

async function makeArtifact(gens: Generations, who: RequestContext, base: RevisionId, scope: string[], parts: Array<[string, string]>, instance?: RecordId) {
  const g = await gens.begin(who, { requestId: rid(), base, scope, medium: 'text', ...(instance ? { instance } : {}) });
  assert.ok(g.ok, JSON.stringify(g));
  const f = await gens.finish(who, { generation: g.generation, body: body(parts) });
  assert.ok(f.ok, JSON.stringify(f));
  return { artifact: f.artifact, generation: g.generation, labels: new Map(g.sections.map((x) => [x.key, x.label])) };
}

function tools(w: World) {
  const handoff = async (artifact: unknown, steps: OperationStep[] = [{ op: 'note.import' }], extra: object = {}, who: World['ai'] | World['human'] = w.ai) =>
    w.engine.apply(who, { requestId: rid(), base: await w.latest(), steps, artifact: artifact as ArtifactRequest, ...extra });
  /** 그 revision 이 만든 쪽지와, 쪽지에 남은 플러그인이 받은 구간. */
  const imported = (rev: RevisionId) =>
    w.tx(async (t) =>
      (await t.changesOf(rev))
        .filter((c) => c.type === 'note' && c.before === null)
        .map((c) => {
          const after = c.after as { text: string; source: Omit<Imported, 'id' | 'text'> };
          return { id: c.record, text: after.text, ...after.source };
        }),
    );
  const cause = (rev: RevisionId) => w.tx(async (t) => (await t.revision(rev))!.cause as Cause);
  /** 거절 뒤에 견주는 상태: 마지막 revision, 공통의 끝, 사람의 남은 변경(합치기가 버려졌는지), 인스턴스 버전. */
  const state = () =>
    w.tx(async (t) => ({
      latest: await t.latestRevision(),
      common: await w.engine.history.commonEnd(t),
      humanPending: (await w.engine.history.pendingRevisions(t, HUMAN_ID)).map((r) => r.id),
      notes: [...(await w.engine.history.view(t, AI_ID)).values()].filter((r) => r.type === 'note').length,
      versions: [...(await w.engine.history.commonState(t)).values()].filter((r) => r.type === 'instance').map((r) => (r.content as InstanceContent).version),
    }));
  return { handoff, imported, cause, state };
}

test('결과물을 건넴: 플러그인은 CallContext.artifact 의 구간을 저장된 대응 순서대로, keys 로 좁혀 받는다. 요청의 keys 순서와 상관없고, 빼면 모든 구간이다', async () => {
  const t = await setup();
  const [A, B, C] = t.scenes;
  const narrowed = ok(await t.handoff({ id: t.artifact, keys: [C, A] }));
  assert.deepEqual(
    (await t.imported(narrowed.revision)).map((x) => [x.artifact, x.key, x.label, x.text, x.unconfirmed]),
    [
      [t.artifact, A, t.labels.get(A), TEXT.a, false],
      [t.artifact, C, t.labels.get(C), TEXT.c, false],
    ],
  );
  const all = ok(await t.handoff({ id: t.artifact }));
  assert.deepEqual((await t.imported(all.revision)).map((x) => [x.key, x.text]), [
    [A, TEXT.a],
    [B, TEXT.b],
    [C, TEXT.c],
  ]);
  // 조작 입력에는 결과물이 들어가지 않는다. 원인의 조작에도 없다
  assert.deepEqual((await t.cause(all.revision)).ops, [{ op: 'note.import' }]);
});

test('구간 나누기: 조작에 건넨 구간과 화면의 결과물 읽기의 구간이 같다. 한글과 그림 문자, 결합 문자가 섞여도 위치가 맞는다', async () => {
  const t = await setup();
  const r = ok(await t.handoff({ id: t.artifact }));
  const passed = (await t.imported(r.revision)).map(({ key, label, text }) => ({ key, label, text }));
  const read = await t.gens.readArtifact(t.human, t.artifact);
  assert.deepEqual(read.sections, passed);
  assert.deepEqual(
    read.sections,
    read.mapping.map((m) => ({ key: m.key, label: m.label, text: read.text.slice(m.start, m.end) })),
  );
  assert.deepEqual(read.sections.map((x) => x.text), [TEXT.a, TEXT.b, TEXT.c]);
  // 위치는 UTF-16 코드 단위다. 그림 문자와 국기는 둘 이상, 결합 문자는 따로 센다
  const text = '가😀나\n\n🇰🇷é';
  const mapping = [
    { key: 'x', label: '엑스', start: 0, end: 4 },
    { key: 'y', label: '와이', start: 6, end: 12 },
  ];
  assert.deepEqual(artifactSections(text, mapping, ['y', 'x']), [
    { key: 'x', label: '엑스', text: '가😀나' },
    { key: 'y', label: '와이', text: '🇰🇷é' },
  ]);
  assert.deepEqual(artifactSections(text, mapping, ['y']).map((x) => x.key), ['y']);
});

test('다른 작업의 결과물은 TARGET_NOT_FOUND 이고 합치기, 번호, record, 버전 revision 이 남지 않는다', async () => {
  const t = await setup();
  // 같은 저장에 다른 작업을 만들고 결과물을 둘(art1, art2) 만든다. 이 작업에는 art1 하나뿐이다.
  const other = await t.engine.createDocument({ participant: AI_ID }, { title: '다른 작업', plugin: 'aic.story' });
  const ai2 = { documentId: other.documentId, participant: AI_ID };
  const scene = ok(await t.engine.apply(ai2, { requestId: rid(), base: other.revision, steps: [{ op: 'row.add', as: '$장면', input: { list: 'scene', lines: ['다른 장면'] } }] }));
  const id = scene.ids.$장면;
  await makeArtifact(t.gens, ai2, scene.revision, [id], [[id, '다른 작업의 첫 결과물']]);
  const second = await makeArtifact(t.gens, ai2, scene.revision, [id], [[id, '다른 작업의 둘째 결과물']]);
  assert.equal(second.artifact, 'art2');
  assert.equal(t.artifact, 'art1');
  // 사람의 변경이 남아 있으면 AI 의 요청이 합친다. 거절되면 그 합치기도 남지 않아야 한다
  ok(await t.apply(t.human, await t.latest(), [{ op: 'core.memo.add', input: { text: '사람의 메모' } }]));
  const before = await t.state();
  assert.equal(before.humanPending.length, 1);
  fail(await t.handoff({ id: 'art2' }), 'TARGET_NOT_FOUND');
  assert.deepEqual(await t.state(), before);
  // 번호도 쓰이지 않았다. 다음 성공한 요청의 합치기는 바로 다음 번호다
  const good = ok(await t.handoff({ id: 'art1' }));
  assert.equal(revisionSeq(good.merged!.revision), revisionSeq(before.latest!) + 1);
});

test('잘못된 키와 칸: 빈 keys, 반복된 키, 대응에 없는 키, 본문에 없는 장면, 모르는 칸은 INVALID_INPUT 이고 아무것도 남지 않는다', async () => {
  const t = await setup();
  const [A, , , D] = t.scenes;
  ok(await t.apply(t.human, await t.latest(), [{ op: 'core.memo.add', input: { text: '사람의 메모' } }]));
  const before = await t.state();
  fail(await t.handoff({ id: t.artifact, keys: [] }), 'INVALID_INPUT');
  fail(await t.handoff({ id: t.artifact, keys: [A, A] }), 'INVALID_INPUT');
  fail(await t.handoff({ id: t.artifact, keys: [A, ''] }), 'INVALID_INPUT');
  const unknown = fail(await t.handoff({ id: t.artifact, keys: [A, 's99'] }), 'INVALID_INPUT', 'artifact_key_unknown');
  assert.match(unknown.summary, /s99/);
  const missing = fail(await t.handoff({ id: t.artifact, keys: [D] }), 'INVALID_INPUT', 'artifact_key_missing');
  assert.match(missing.summary, new RegExp(`${D} are scenes not in the body of output ${t.artifact}`));
  // 키 이름을 잘못 적은 것(key)을 모든 구간으로 받아들이지 않는다
  fail(await t.handoff({ id: t.artifact, key: [A] }), 'INVALID_INPUT');
  fail(await t.handoff({ id: '' }), 'INVALID_INPUT');
  fail(await t.handoff({ id: 'art 1' }), 'INVALID_INPUT');
  fail(await t.handoff('art1'), 'INVALID_INPUT');
  assert.deepEqual(await t.state(), before);
});

test('부딪힘 요청과 함께: resolves 나 take 와 함께 보내면 저장 작업 밖에서 INVALID_INPUT 이다. 코어 조작만 있는 요청에도 건네지 않는다', async () => {
  const t = await setup();
  const before = await t.state();
  // c1 이라는 부딪힘은 없다. 저장 작업 안까지 갔다면 TARGET_NOT_FOUND 였을 것이다
  fail(await t.handoff({ id: t.artifact }, [{ op: 'note.import' }], { resolves: ['c1'] }), 'INVALID_INPUT');
  fail(await t.handoff({ id: t.artifact }, [], { resolves: ['c1'], take: 'theirs' }), 'INVALID_INPUT');
  fail(await t.handoff({ id: t.artifact }, [{ op: 'core.memo.add', input: { text: '메모' } }]), 'INVALID_INPUT');
  assert.deepEqual(await t.state(), before);
});

test('재전송: 같은 요청은 revision 하나와 같은 응답이고 다시 검사하지 않는다. artifact 나 keys 를 바꾸면 REQUEST_ID_REUSED, 실패한 요청의 재시도는 다시 검사한다', async () => {
  const t = await setup();
  const [A, B] = t.scenes;
  const req = { requestId: 'same', base: await t.latest(), steps: [{ op: 'note.import' }], artifact: { id: t.artifact, keys: [A] } };
  const first = ok(await t.engine.apply(t.ai, req));
  assert.deepEqual(await t.engine.apply(t.ai, req), first);
  const saved = await t.tx(async (x) => (await x.revisionsOf(AI_ID)).filter((r) => r.requestId === 'same'));
  assert.equal(saved.length, 1);
  fail(await t.engine.apply(t.ai, { ...req, artifact: { id: t.artifact, keys: [B] } }), 'REQUEST_ID_REUSED');
  fail(await t.engine.apply(t.ai, { ...req, artifact: { id: t.artifact, keys: [A, B] } }), 'REQUEST_ID_REUSED');
  fail(await t.engine.apply(t.ai, { ...req, artifact: { id: t.artifact } }), 'REQUEST_ID_REUSED');
  fail(await t.engine.apply(t.ai, { requestId: 'same', base: req.base, steps: req.steps }), 'REQUEST_ID_REUSED');
  // 옮긴 뒤에도 성공한 요청의 재전송은 편집 인스턴스나 결과물을 다시 보지 않고 저장한 응답이다
  await t.move('p1');
  assert.deepEqual(await t.engine.apply(t.ai, req), first);
  await t.move('p2');
  // 실패한 요청은 저장되지 않는다. 같은 요청 id 로 다시 보내면 다시 검사하고, 고쳐 보낼 수도 있다
  const bad = { requestId: 'retry', base: await t.latest(), steps: [{ op: 'note.import' }], artifact: { id: t.artifact, keys: ['s99'] } };
  fail(await t.engine.apply(t.ai, bad), 'INVALID_INPUT', 'artifact_key_unknown');
  fail(await t.engine.apply(t.ai, bad), 'INVALID_INPUT', 'artifact_key_unknown');
  const fixed = ok(await t.engine.apply(t.ai, { ...bad, artifact: { id: t.artifact, keys: [B] } }));
  assert.deepEqual((await t.imported(fixed.revision)).map((x) => x.key), [B]);
});

test('원인과 읽기 글: cause.artifact 에 id 와 대응 순서로 정리한 키가 남고, read_changes 는 "건네 조작함" 으로 적는다. 일부만 쓰거나 쓰지 않아도 오류가 아니다', async () => {
  const t = await setup();
  const [A, B, C] = t.scenes;
  const narrowed = ok(await t.handoff({ id: t.artifact, keys: [C, A] }));
  assert.deepEqual((await t.cause(narrowed.revision)).artifact, { id: t.artifact, keys: [A, C] });
  const all = ok(await t.handoff({ id: t.artifact }));
  assert.deepEqual((await t.cause(all.revision)).artifact, { id: t.artifact, keys: [A, B, C] }, '빼고 보냈으면 건넨 모든 키');
  // 플러그인이 일부만 쓴다. 원인은 건넨 범위 그대로다
  const part = ok(await t.handoff({ id: t.artifact, keys: [A, C] }, [{ op: 'note.import', input: { skip: [A] } }]));
  assert.deepEqual((await t.imported(part.revision)).map((x) => x.key), [C]);
  assert.deepEqual((await t.cause(part.revision)).artifact, { id: t.artifact, keys: [A, C] });
  // 결과물을 쓰지 않는 조작에 붙여도 오류가 아니고, 건넨 사실이 남는다
  const unused = ok(await t.handoff({ id: t.artifact, keys: [B] }, [{ op: 'note.add', input: { text: '결과물과 상관없는 쪽지' } }]));
  assert.deepEqual((await t.cause(unused.revision)).artifact, { id: t.artifact, keys: [B] });
  // 원인에 결과물의 글은 넣지 않는다
  assert.ok(!JSON.stringify(await t.cause(all.revision)).includes('영희가 역에'));

  const text = (await t.reads.readChanges(t.ai)).text;
  const line = (rev: RevisionId) => text.split('\n').find((l) => l.startsWith(`- ${rev} `))!;
  assert.match(line(narrowed.revision), new RegExp(`Operated with ${A}, ${C} of output ${t.artifact} handed over(\\. New records: .+)?$`));
  assert.match(line(all.revision), new RegExp(`Operated with ${A}, ${B}, ${C} of output ${t.artifact} handed over(\\. New records: .+)?$`));
  assert.match(line(unused.revision), new RegExp(`쪽지 더함: 결과물과 상관없는 쪽지\\. Operated with ${B} of output ${t.artifact} handed over(\\. New records: .+)?$`));
  assert.doesNotMatch(text, /들였|들임|an output that includes unconfirmed changes/);
});

test('확정 안 된 변경이 든 결과물이면 플러그인이 unconfirmed 를 받고 읽기 글에 그 표시가 나온다', async () => {
  const t = await setup({ unconfirmed: true });
  const [A] = t.scenes;
  const r = ok(await t.handoff({ id: t.artifact, keys: [A] }));
  assert.deepEqual((await t.imported(r.revision)).map((x) => x.unconfirmed), [true]);
  const text = (await t.reads.readChanges(t.human)).text;
  assert.match(text, new RegExp(`Operated with ${A} of output ${t.artifact} handed over \\(an output that includes unconfirmed changes\\)`));
});

test('선택과 함께: 선택이 한 문단이어도 플러그인은 keys 구간 전체를 받는다. 선택과 다른 결과물을 건네도 되고 원인에 둘 다 남는다', async () => {
  const t = await setup();
  const [A, B] = t.scenes;
  const read = await t.gens.readArtifact(t.human, t.artifact);
  const start = read.mapping[0].start;
  const sel = await t.gens.select(t.human, { artifact: t.artifact, start, end: start + '영희가 역에 닿았다 🚉.'.length, text: '영희가 역에 닿았다 🚉.', words: '이 문단만' });
  assert.ok(sel.ok, JSON.stringify(sel));
  const r = ok(await t.handoff({ id: t.artifact, keys: [A] }, [{ op: 'note.import' }], { selection: sel.selection }));
  assert.deepEqual((await t.imported(r.revision)).map((x) => x.text), [TEXT.a], '선택한 문단이 아니라 장면 구간 전체');
  const cause = await t.cause(r.revision);
  assert.equal(cause.selection, sel.selection);
  assert.deepEqual(cause.artifact, { id: t.artifact, keys: [A] });
  // 편집 인스턴스(p2)가 아닌 스토리 인스턴스에서 둘째 결과물을 만들고, 첫 결과물의 선택과 함께 건넨다
  const second = await makeArtifact(t.gens, t.ai, await t.latest(), [B], [[B, '둘째 결과물의 장면 2 🎈']], 'p1');
  const r2 = ok(await t.handoff({ id: second.artifact }, [{ op: 'note.import' }], { selection: sel.selection }));
  assert.deepEqual((await t.imported(r2.revision)).map((x) => [x.artifact, x.key, x.text]), [[second.artifact, B, '둘째 결과물의 장면 2 🎈']]);
  const cause2 = await t.cause(r2.revision);
  assert.equal(cause2.selection, sel.selection);
  assert.deepEqual(cause2.artifact, { id: second.artifact, keys: [B] });
});

test('편집 인스턴스: 들이는 플러그인이 편집 인스턴스가 아니어도 instance 로 준 화면에 들인다(rawdev 2026-12-11). 기준 검사는 결과물 찾기보다 먼저다. 사람도 같다', async () => {
  const t = await setup();
  const [A] = t.scenes;
  const before = await t.state();
  // 편집 인스턴스가 아닌 화면(p1)에 줄 때도 없는 결과물은 TARGET_NOT_FOUND 이고 아무것도 바뀌지 않는다
  fail(await t.handoff({ id: 'art99' }, [{ op: 'note.import' }], { instance: 'p1' }), 'TARGET_NOT_FOUND');
  assert.deepEqual(await t.state(), before);
  const oldBase = await t.latest();
  await t.move('p1');
  const afterMove = await t.state();
  // 옮기기 앞의 기준으로 보낸 옛 요청은 결과물을 보기 전에 switched_since_base 다
  fail(await t.engine.apply(t.ai, { requestId: rid(), base: oldBase, instance: 'p2', steps: [{ op: 'note.import' }], artifact: { id: 'art99' } }), 'INVALID_STATE', 'switched_since_base');
  assert.deepEqual(await t.state(), afterMove);
  assert.equal(before.notes, afterMove.notes);
  // p1 이 편집 인스턴스인 채로 p2 에 들인다. 옮기지 않는다
  const r = ok(await t.handoff({ id: t.artifact, keys: [A] }, [{ op: 'note.import' }], { instance: 'p2' }));
  assert.equal(r.editing?.id, 'p1');
  assert.deepEqual(r.edited?.map((s) => s.id), ['p2']);
  assert.equal((await t.state()).notes, afterMove.notes + 1);
  const h = ok(await t.handoff({ id: t.artifact, keys: [A] }, [{ op: 'note.import' }], { instance: 'p2' }, t.human));
  assert.equal(h.editing?.id, 'p1');
  assert.equal(await t.tx((x) => t.engine.editing(x)), 'p1');
});

test('크기: 건네는 구간 글의 UTF-8 바이트 합이 한도를 넘으면 플러그인을 부르기 전에 RESOURCE_LIMIT 이다. 한 구간만으로 넘으면 그렇다고 적는다', async () => {
  const t = await setup();
  const [A, B, C] = t.scenes;
  const sizes = new Map([A, B, C].map((k, i) => [k, Buffer.byteLength([TEXT.a, TEXT.b, TEXT.c][i], 'utf8')]));
  ok(await t.apply(t.human, await t.latest(), [{ op: 'core.memo.add', input: { text: '사람의 메모' } }]));
  const before = await t.state();
  // 셋의 합은 넘고 하나씩은 넘지 않는 한도. 글자 수(UTF-16)로 쟀다면 넘지 않는다
  t.engine.maxHandedTextBytes = sizes.get(A)! + sizes.get(B)! + sizes.get(C)! - 1;
  assert.ok(TEXT.a.length + TEXT.b.length + TEXT.c.length <= t.engine.maxHandedTextBytes);
  const total = fail(await t.handoff({ id: t.artifact }), 'RESOURCE_LIMIT', 'artifact_too_large');
  assert.match(total.summary, /Narrow the scope with keys/);
  assert.deepEqual(total.details, { limit: t.engine.maxHandedTextBytes, total: t.engine.maxHandedTextBytes + 1, sections: [A, B, C].map((key) => ({ key, bytes: sizes.get(key) })) });
  assert.deepEqual(await t.state(), before);
  // keys 로 좁히면 된다
  ok(await t.handoff({ id: t.artifact, keys: [A, B] }));
  // 한 구간만으로 넘는다
  t.engine.maxHandedTextBytes = sizes.get(A)! - 1;
  const after = await t.state();
  const alone = fail(await t.handoff({ id: t.artifact, keys: [A] }), 'RESOURCE_LIMIT', 'artifact_section_too_large');
  assert.match(alone.summary, new RegExp(`Sections ${A} \\(${sizes.get(A)} bytes\\) of output ${t.artifact} are over the limit of \\d+ bytes \\(UTF-8\\) for handing over one section alone`));
  assert.doesNotMatch(alone.summary, /Narrow the scope/);
  assert.deepEqual(await t.state(), after);
});

test('크기의 기본 한도는 1MB(1048576 바이트)이고 UTF-8 로 잰다. 글자 수로는 한도 안인 한글 장면 하나도 거절된다', async () => {
  assert.equal(MAX_HANDED_TEXT_BYTES, 1024 * 1024);
  const w = await world('sqlite::memory:', [story]);
  const gens = new Generations(w.engine, w.reads);
  assert.equal(w.engine.maxHandedTextBytes, MAX_HANDED_TEXT_BYTES);
  const r = ok(
    await w.apply(w.ai, w.first, [
      { op: 'row.add', as: '$큰', input: { list: 'scene', lines: ['긴 장면'] } },
      { op: 'row.add', as: '$작은', input: { list: 'scene', lines: ['짧은 장면'] } },
    ]),
  );
  const big = '가'.repeat(350_000); // UTF-16 350000, UTF-8 1050000
  assert.ok(big.length < MAX_HANDED_TEXT_BYTES && Buffer.byteLength(big, 'utf8') > MAX_HANDED_TEXT_BYTES);
  const made = await makeArtifact(gens, w.ai, r.revision, [r.ids.$큰, r.ids.$작은], [[r.ids.$큰, big], [r.ids.$작은, '짧다']]);
  // 스토리 플러그인은 결과물을 쓰지 않지만, 크기는 플러그인을 부르기 전에 본다
  const steps = [{ op: 'node.add', input: { name: '아무개' } }];
  const f = fail(await w.engine.apply(w.ai, { requestId: rid(), base: await w.latest(), steps, artifact: { id: made.artifact } }), 'RESOURCE_LIMIT', 'artifact_section_too_large');
  assert.match(f.summary, /1048576 bytes/);
  ok(await w.engine.apply(w.ai, { requestId: rid(), base: await w.latest(), steps, artifact: { id: made.artifact, keys: [r.ids.$작은] } }));
});

test('플러그인이 들일 것이 없다고 plan 에서 거절하면 합치기를 포함한 저장 작업이 버려지고 원인만 남는 빈 revision 이 생기지 않는다', async () => {
  const t = await setup();
  const [A, B, C] = t.scenes;
  ok(await t.apply(t.human, await t.latest(), [{ op: 'core.memo.add', input: { text: '사람의 메모' } }]));
  const before = await t.state();
  fail(await t.handoff({ id: t.artifact }, [{ op: 'note.import', input: { skip: [A, B, C] } }]), 'INVALID_INPUT');
  // 결과물 없이 들이는 조작을 보내면 플러그인이 거절한다
  fail(await t.engine.apply(t.ai, { requestId: rid(), base: await t.latest(), steps: [{ op: 'note.import' }] }), 'INVALID_INPUT');
  assert.deepEqual(await t.state(), before);
});

test('지워진 장면: 코어는 결과물의 대응으로만 키를 본다. 지금 record 에서 지워진 장면의 구간도 플러그인에 건네진다', async () => {
  const t = await setup();
  const [, , C] = t.scenes;
  await t.move('p1');
  ok(await t.apply(t.ai, await t.latest(), [{ op: 'row.remove', input: { row: C } }]));
  assert.equal(await t.tx(async (x) => (await t.engine.history.view(x, AI_ID)).has(C)), false);
  await t.move('p2');
  const r = ok(await t.handoff({ id: t.artifact, keys: [C] }));
  assert.deepEqual((await t.imported(r.revision)).map((x) => [x.key, x.text]), [[C, TEXT.c]]);
});

test('결과물은 바뀌지 않는다: 들인 뒤 record 를 고쳐도 결과물의 글, 대응, digest 는 그대로다', async () => {
  const t = await setup();
  const [A] = t.scenes;
  const snapshot = () => t.tx(async (x) => {
    const a = (await x.artifact(t.artifact))!;
    return { digest: a.digest, mapping: a.mapping, text: await x.blob(a.digest) };
  });
  const before = await snapshot();
  const r = ok(await t.handoff({ id: t.artifact, keys: [A] }));
  const [note] = await t.imported(r.revision);
  ok(await t.apply(t.ai, r.revision, [{ op: 'note.update', input: { note: note.id, text: '들인 뒤 고친 글' } }]));
  assert.deepEqual(await snapshot(), before);
  assert.equal((await t.gens.readArtifact(t.human, t.artifact)).sections[0].text, TEXT.a);
});

test('화면 읽기(코어): 결과물 목록에 만든 개념 인스턴스가 있고, 같은 작업의 다른 인스턴스 결과물을 읽는다. 다른 작업의 id 는 거절하고 읽기는 revision 을 만들지 않는다', async () => {
  const t = await setup();
  const [, B] = t.scenes;
  const own = await makeArtifact(t.gens, t.ai, await t.latest(), [B], [[B, '쪽지 화면에서 읽을 장면']], 'p1');
  const before = await t.state();
  const list = await t.gens.listArtifacts(t.human);
  assert.deepEqual(list.map((a) => [a.id, a.instance, a.generation]), [
    [own.artifact, 'p1', own.generation],
    [t.artifact, 'p1', t.generation],
  ]);
  const one = await t.gens.readArtifact(t.human, t.artifact);
  assert.equal(one.instance, 'p1');
  assert.deepEqual(one.missing.map((m) => m.key), [t.scenes[3]]);
  await assert.rejects(t.gens.readArtifact(t.human, 'art9'), (e: Error & { code?: string }) => e.code === 'TARGET_NOT_FOUND');
  assert.deepEqual(await t.state(), before);
});

/** 버전 시험의 세계: 같은 저장을 쪽지 0.1.0, 0.2.0, 0.3.0 을 올린 코어가 연다. 작업은 쪽지 인스턴스 하나다. */
async function versions() {
  const storage = await openStorage('sqlite::memory:');
  await new Auth(storage).ensureDefaults();
  const core = (v: '0.1.0' | '0.2.0' | '0.3.0') => new Engine(storage, runner, new Map([[fixture.manifest.id, fixtureBuild(v)]]));
  const e1 = core('0.1.0');
  const e2 = core('0.2.0');
  const e3 = core('0.3.0');
  const made = await e1.createDocument({ participant: AI_ID }, { title: '버전과 결과물', plugin: 'aic.fixture' });
  const ai = { documentId: made.documentId, participant: AI_ID };
  const human = { documentId: made.documentId, participant: HUMAN_ID };
  const tx = <T>(work: (t: DocTx) => Promise<T>) => storage.transaction(made.documentId, work);
  const latest = () => tx(async (t) => (await t.latestRevision())!);
  const version = () => tx(async (t) => ((await e1.history.commonState(t)).get('p1')!.content as InstanceContent).version);
  const upgrades = () => tx(async (t) => (await t.revisionsOf('')).filter((r) => r.kind === 'instance'));
  return { e1, e2, e3, made, ai, human, tx, latest, version, upgrades };
}

test('버전: 0.1.0 작업에 0.2.0 코어가 결과물을 건네는 첫 쓰기에서 결과물 검사가 거절되면 버전 revision 이 남지 않는다. 낮은 코드는 결과물을 보기 전에 거절된다', async () => {
  const v = await versions();
  const add = ok(await v.e1.apply(v.ai, { requestId: rid(), base: v.made.revision, steps: [{ op: 'note.add', input: { text: '둘째 쪽지 ✨' } }] }));
  const gens1 = new Generations(v.e1, new Reads(v.e1));
  const g = await gens1.begin(v.ai, { requestId: rid(), base: add.revision, scope: null, medium: 'text' });
  assert.ok(g.ok, JSON.stringify(g));
  const keys = g.sections.map((s) => s.key);
  const f = await gens1.finish(v.ai, { generation: g.generation, body: body([[keys[0], '첫 쪽지의 글'], [keys[1], '둘째 쪽지의 글 ✨']]) });
  assert.ok(f.ok, JSON.stringify(f));
  const base = await v.latest();
  const apply = (e: Engine, artifact: ArtifactRequest) => e.apply(v.ai, { requestId: rid(), base, steps: [{ op: 'note.import' }], artifact });
  fail(await apply(v.e2, { id: f.artifact, keys: ['k99'] }), 'INVALID_INPUT');
  fail(await apply(v.e2, { id: 'art9' }), 'TARGET_NOT_FOUND');
  v.e2.maxHandedTextBytes = 3;
  fail(await apply(v.e2, { id: f.artifact }), 'RESOURCE_LIMIT');
  v.e2.maxHandedTextBytes = MAX_HANDED_TEXT_BYTES;
  assert.equal(await v.latest(), base);
  assert.equal((await v.upgrades()).length, 0);
  assert.equal(await v.version(), '0.1.0');
  // 성공하면 버전을 먼저 올리고 조작이 이어진다
  const r = ok(await apply(v.e2, { id: f.artifact, keys: [keys[1]] }));
  const [up] = await v.upgrades();
  assert.ok(up && revisionSeq(up.id) < revisionSeq(r.revision));
  assert.equal(await v.version(), '0.2.0');
  // 0.1.0 코어는 없는 결과물을 찾기 전에 낮은 코드로 거절된다(033 4.1절 검사 순서 3번이 4번보다 앞)
  fail(await v.e1.apply(v.ai, { requestId: rid(), base: r.revision, steps: [{ op: 'note.import' }], artifact: { id: 'art9' } }), 'INCOMPATIBLE_VERSION', 'older_plugin');
  // 더 높은 코드의 화면 읽기는 버전을 올리지 않고 revision 도 만들지 않는다
  const gens3 = new Generations(v.e3, new Reads(v.e3));
  const latest = await v.latest();
  assert.equal((await gens3.listArtifacts(v.human))[0].instance, 'p1');
  assert.deepEqual((await gens3.readArtifact(v.human, f.artifact)).sections.map((s) => s.text), ['첫 쪽지의 글', '둘째 쪽지의 글 ✨']);
  assert.equal(await v.latest(), latest);
  assert.equal(await v.version(), '0.2.0');
});
