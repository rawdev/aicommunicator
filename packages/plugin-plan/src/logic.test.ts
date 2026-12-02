// 작업 트리의 조작과 검사, AI 읽기(docs/ko/plugins/task-tree.md 9절). 실제 코어 엔진과 격리 실행기에 올려 돌린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDeterministic } from '@aic/plugin-sdk';
import { fail, ok, runner, story, world, type World } from '../../../tests/conformance/helpers.ts';
import { plan } from './load.ts';
import type { PlanSelection } from './logic.ts';


/** 그 참여자가 보는 내용. 사람의 변경은 AI 가 다음 요청을 보내기 전까지 AI 의 view 에 없다. */
const content = async (w: World, id: string, who: 'ai' | 'human' = 'ai') =>
  (await w.tx(async (t) => (await w.engine.history.view(t, w[who].participant)).get(id)?.content)) as Record<string, any> | undefined;
/** 읽기 글에서 플러그인이 쓴 부분. 그 뒤의 메모함과 내 변경 목록은 코어가 붙인다. */
const planText = async (w: World, who: 'ai' | 'human' = 'ai', scope?: string) =>
  (await w.reads.readConcept(w[who], scope ? { target: scope } : null)).text.split('\nMemo box')[0];
const latest = (w: World) => w.latest();

/** 2절의 예를 AI 가 펼친 상태. */
async function sample(w: World) {
  const r = ok(
    await w.apply(w.ai, w.first, [
      { op: 'task.add', as: '$목표', input: { title: '개발자들이 개념 화면을 추가하고 공유할 수 있게 한다', aim: '여러 개발자가 화면을 더함', conditions: '공개는 4단계 시험 뒤' } },
      { op: 'task.add', as: '$만들기', input: { parent: '$목표', title: '플러그인을 만들 수 있게 한다' } },
      { op: 'task.add', as: '$연결', input: { parent: '$만들기', title: '공통 연결 방식 정리', method: '032 를 따른다. 이미 정해져 있어서', status: 'doing' } },
      { op: 'task.add', as: '$예제', input: { parent: '$만들기', title: '작은 예제 플러그인 만들기' } },
      { op: 'task.add', as: '$공유', input: { parent: '$목표', title: '플러그인을 공유할 수 있게 한다' } },
      { op: 'task.add', as: '$써보기', input: { parent: '$목표', title: '다른 개발자가 실제로 써 보게 한다' } },
      {
        op: 'question.add', as: '$범위',
        input: {
          task: '$공유', text: '공유 범위는 어디까지인가?', why: '배포 공간 운영은 사업 판단이다', impact: '공유 가지의 작업 수',
          options: [{ title: '설치 파일을 공유한다', detail: '작업 둘' }, { title: '검색과 배포 공간까지 제공한다', detail: '서버가 필요' }], recommend: 0,
        },
      },
      { op: 'dep.add', input: { from: '$공유', to: '$만들기', note: '공유할 플러그인이 있어야 한다' } },
    ]),
  );
  return { ...r.ids, rev: r.revision } as Record<string, string> & { rev: string };
}

test('뿌리와 가지: id 앞 글자, 뿌리는 하나, 질문과 대안은 따로 된 record', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  assert.equal(s.$목표, 't1');
  assert.match(s.$범위, /^q\d+$/);
  const q = await content(w, s.$범위);
  assert.equal(q!.task, s.$공유);
  assert.deepEqual(q!.blocks, [s.$공유]);
  assert.match(q!.recommend, /^o\d+$/);
  assert.equal((await content(w, q!.recommend))!.title, '설치 파일을 공유한다');
  const f = fail(await w.apply(w.ai, s.rev, [{ op: 'task.add', input: { title: '둘째 목표' } }]), 'INVALID_INPUT');
  assert.match(f.summary, /only one root/);
  fail(await w.apply(w.ai, s.rev, [{ op: 'task.remove', input: { task: s.$목표 } }]), 'INVALID_INPUT');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('AI 읽기: 답을 기다리는 질문, 하는 중, 의존, 추천이 보인다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  const text = (await w.concept(w.ai)).text;
  assert.match(text, /Questions waiting for an answer: \(q\d+\) 공유 범위는 어디까지인가\? \(branch t5, waiting branches t5\)/);
  assert.match(text, /In progress: \(t3\) 공통 연결 방식 정리/);
  assert.match(text, /Goal \(t1\) \* 개발자들이/);
  assert.match(text, /- \(t5\) \* 플러그인을 공유할 수 있게 한다 \[to do, waiting for answer\]/);
  assert.match(text, /Needs first \(dp\d+\) \*: \(t2\) 플러그인을 만들 수 있게 한다/);
  assert.match(text, /Option \(o\d+\) \* 설치 파일을 공유한다 \[recommended\]: 작업 둘/);
  assert.match(text, /Method: 032 를 따른다/);
  assert.ok(checkDeterministic(() => runner.call(plan, 'project', [{ records: {} }, null, []]), JSON.stringify));
});

test('답하기: 트리에 남고, 고른 대안은 지우지 못하며, 다시 묻기는 까닭을 남긴다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  const q = await content(w, s.$범위);
  const answered = ok(await w.apply(w.human, s.rev, [{ op: 'question.answer', input: { question: s.$범위, choice: q!.recommend, text: '처음에는 작게' } }]));
  assert.match(answered.summary, /Answered \(q\d+ 공유 범위는 어디까지인가\?\): answer: \(o\d+\) 설치 파일을 공유한다, "처음에는 작게"/);
  const text = await planText(w, 'human');
  assert.doesNotMatch(text, /Questions waiting for an answer/);
  assert.match(text, /\[to do\]\n/);
  assert.match(text, /\[chosen\]|\[recommended, chosen\]/);
  // 답한 질문에는 기다리는 가지 줄을 적지 않는다(9.10절 2번). 데이터는 다시 묻기에 쓰려고 남는다
  assert.doesNotMatch(text, /  Waiting branches:/);
  assert.deepEqual((await content(w, s.$범위, 'human'))!.blocks, [s.$공유]);
  const f = fail(await w.apply(w.ai, await latest(w), [{ op: 'option.remove', input: { option: q!.recommend } }]), 'INVALID_STATE');
  assert.match(f.summary, /question\.reopen/);
  fail(await w.apply(w.ai, await latest(w), [{ op: 'question.answer', input: { question: s.$범위 } }]), 'INVALID_INPUT');
  // 다른 질문의 대안은 답이 되지 못한다
  const other = ok(await w.apply(w.ai, await latest(w), [{ op: 'question.add', as: '$딴', input: { task: s.$예제, text: '예제는 무엇?', options: ['스토리'] } }]));
  const otherOpt = other.created.find((x) => x.startsWith('o'))!;
  fail(await w.apply(w.ai, await latest(w), [{ op: 'question.answer', input: { question: s.$범위, choice: otherOpt } }]), 'INVALID_INPUT');
  const re = ok(await w.apply(w.ai, await latest(w), [{ op: 'question.reopen', input: { question: s.$범위, reason: '목표가 상용 배포로 바뀜' } }]));
  assert.match(re.summary, /Asked again.*목표가 상용 배포로 바뀜\. Old answer: /);
  const after = await planText(w);
  assert.match(after, /Asked again because: 목표가 상용 배포로 바뀜/);
  assert.match(after, /Questions waiting for an answer/);
  fail(await w.apply(w.ai, await latest(w), [{ op: 'question.reopen', input: { question: s.$범위, reason: '또' } }]), 'INVALID_INPUT');
});

test('맡긴 질문: AI 가 정할 차례로 보이고, AI 가 고르면 맡긴 표시가 남는다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  ok(await w.apply(w.human, s.rev, [{ op: 'question.answer', input: { question: s.$범위, delegated: true } }]));
  let text = await planText(w, 'human');
  assert.match(text, /AI to decide \(the person left it to AI\): \(q\d+\)/);
  assert.match(text, /\[to do, AI to decide\]/);
  const q = await content(w, s.$범위);
  const picked = ok(await w.apply(w.ai, await latest(w), [{ op: 'question.answer', input: { question: s.$범위, choice: q!.recommend, text: '서버 없이 시작할 수 있어서' } }]));
  // 맡긴 질문에 AI 가 고르면 사람의 답을 바꾼 것이 아니다(9.10절 1번)
  assert.match(picked.summary, /^AI decided a question left to it: \(q\d+\) 공유 범위는 어디까지인가\? chose \(o\d+\) 설치 파일을 공유한다, "서버 없이 시작할 수 있어서"\.$/);
  // 그 뒤에 다시 고르면 그때는 답을 바꾼 것이다
  const again = ok(await w.apply(w.ai, await latest(w), [{ op: 'question.answer', input: { question: s.$범위, text: '다시 생각함' } }]));
  assert.match(again.summary, /^Answer changed/);
  assert.equal((await content(w, s.$범위))!.answer.delegated, true);
  text = await planText(w);
  assert.match(text, /\[AI decided, the person left it to AI: "다시 생각함"\]/);
  assert.doesNotMatch(text, /AI to decide/);
});

test('옮기기와 이름 바꾸기는 id 를 지키고, 순환과 자기 아래로 옮기기를 막는다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  ok(await w.apply(w.human, s.rev, [{ op: 'task.update', input: { task: s.$예제, title: '본보기 플러그인 만들기' } }]));
  // 덧붙인 조건이 요약에 보인다. 앞부분만 자르면 바뀐 끝이 보이지 않는다(9.8절)
  const aim = ok(await w.apply(w.human, await latest(w), [{ op: 'task.update', input: { task: s.$목표, aim: '여러 개발자가 화면을 더함. 플러그인을 만드는 개발자도 여기서 시작점을 찾는다' } }]));
  assert.match(aim.summary, /aim "\.\.\. 개발자가 화면을 더함\. 플러그인을 만드는 개발자도 여기서 시작점을 찾는다"/);
  ok(await w.apply(w.human, await latest(w), [{ op: 'task.move', input: { task: s.$예제, parent: s.$써보기, after: null } }]));
  const c = await content(w, s.$예제, 'human');
  assert.equal(c!.parent, s.$써보기);
  assert.equal(c!.title, '본보기 플러그인 만들기');
  const f = fail(await w.apply(w.human, await latest(w), [{ op: 'task.move', input: { task: s.$만들기, parent: s.$연결 } }]), 'INVALID_INPUT');
  assert.match(f.summary, /a branch below it/);
  fail(await w.apply(w.human, await latest(w), [{ op: 'task.move', input: { task: s.$만들기, parent: s.$만들기 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.human, await latest(w), [{ op: 'task.move', input: { task: s.$목표, parent: s.$만들기 } }]), 'INVALID_INPUT');
  // 같은 부모 안의 순서
  ok(await w.apply(w.human, await latest(w), [{ op: 'task.move', input: { task: s.$써보기, parent: s.$목표, after: null } }]));
  const kids = (await w.concept(w.human)).body as { tasks: Array<{ id: string; parent: string | null }> };
  assert.deepEqual(kids.tasks.filter((t) => t.parent === s.$목표).map((t) => t.id), [s.$써보기, s.$만들기, s.$공유]);
});

test('의존: 순환, 자기 자신, 조상과 자손 사이를 막고, 옮겨서 생기는 것도 막는다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  fail(await w.apply(w.ai, s.rev, [{ op: 'dep.add', input: { from: s.$만들기, to: s.$공유 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, s.rev, [{ op: 'dep.add', input: { from: s.$공유, to: s.$공유 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, s.rev, [{ op: 'dep.add', input: { from: s.$연결, to: s.$만들기 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, s.rev, [{ op: 'dep.add', input: { from: s.$공유, to: s.$만들기 } }]), 'INVALID_INPUT');
  // 공유가 만들기를 기다리는데 공유를 만들기 아래로 옮기면 조상과 자손이 된다
  const f = fail(await w.apply(w.human, s.rev, [{ op: 'task.move', input: { task: s.$공유, parent: s.$만들기 } }]), 'INVALID_STATE');
  assert.match(f.summary, /ancestor and descendant/);
  // 한 요청 안에서 둘을 이어 순환을 만들어도 막는다
  fail(await w.apply(w.ai, s.rev, [
    { op: 'dep.add', input: { from: s.$써보기, to: s.$공유 } },
    { op: 'dep.add', input: { from: s.$만들기, to: s.$써보기 } },
  ]), 'INVALID_INPUT');
});

test('가지를 지우면 아래 가지와 질문, 대안, 의존을 함께 지우고 다른 질문의 기다림에서 뺀다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  const extra = ok(await w.apply(w.ai, s.rev, [
    { op: 'question.add', as: '$예제질문', input: { task: s.$써보기, text: '누구에게 써 보게 할까?', blocks: [s.$써보기, s.$예제] } },
    { op: 'result.add', as: '$결과', input: { task: s.$연결, text: '032 13절 시험 통과', check: 'meets' } },
  ]));
  const before = (await content(w, s.$범위))!.recommend as string;
  const r = ok(await w.apply(w.human, extra.revision, [{ op: 'task.remove', input: { task: s.$만들기 } }]));
  assert.match(r.summary, /Branch removed \(t2\): 플러그인을 만들 수 있게 한다, also removed: 2 branches below, 1 result, 1 dependency/);
  for (const id of [s.$만들기, s.$연결, s.$예제, extra.ids.$결과]) assert.equal(await content(w, id, 'human'), undefined, id);
  assert.deepEqual((await content(w, extra.ids.$예제질문, 'human'))!.blocks, [s.$써보기]);
  assert.ok(await content(w, before, 'human'));
  const q = ok(await w.apply(w.human, await latest(w), [{ op: 'question.remove', input: { question: s.$범위 } }]));
  assert.match(q.summary, /2 options/);
  assert.equal(await content(w, before, 'human'), undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('좁혀 읽기: 위 가지와 조건, 그 아래 전부, 걸린 질문, 의존으로 이어진 가지', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  const read = { text: await planText(w, 'ai', s.$공유) };
  assert.match(read.text, /Branches above\n- \(t1\) \* 개발자들이[^\n]*\n  Aim: 여러 개발자가 화면을 더함\n  Conditions: 공개는 4단계 시험 뒤/);
  assert.match(read.text, /Branch read \(t5\)\n- \(t5\)/);
  assert.match(read.text, /Question \(q\d+\) \* 공유 범위는/);
  assert.match(read.text, /Branches connected by dependencies\n- \(t2\) 플러그인을 만들 수 있게 한다/);
  assert.doesNotMatch(read.text, /공통 연결 방식 정리/);
  const narrowed = runner.call(plan, 'project', [{ records: Object.fromEntries((await w.tx((t) => w.engine.history.view(t, w.ai.participant))).entries()) }, { target: s.$공유 }, []]) as { records: string[] };
  assert.ok(narrowed.records.includes(s.$범위));
  assert.ok(narrowed.records.includes(s.$목표));
  fail({ ok: false, ...(runner.call(plan, 'project', [{ records: {} }, { target: 't99' }, []]) as object) } as never, 'TARGET_NOT_FOUND');
});

test('결과와 다른 화면의 대상: 결과는 확인을 남기고, 다른 화면은 id 만 가리킨다', async () => {
  const w = await world('sqlite::memory:', [plan, story]);
  const s = await sample(w);
  const added = ok(await w.engine.addInstance(w.ai, { requestId: 'add-story', base: await latest(w), package: 'aic.story' }));
  void added;
  const r = ok(await w.apply(w.ai, await latest(w), [
    { op: 'result.add', as: '$결과', input: { task: s.$예제, text: '예제가 돈다', artifact: 'art3', check: 'differs', note: '설치가 길다' } },
    { op: 'link.add', as: '$장면', input: { task: s.$예제, record: 's7', label: '장면 1: 도착', note: '긴장을 높일 장면' } },
  ]));
  const text = (await w.concept(w.ai)).text;
  assert.match(text, /Result \(rs\d+\) \* \[differs\] 예제가 돈다 \(output art3\)\n\s+Note: 설치가 길다\n/);
  assert.match(text, /Link to another screen \(lk\d+\) \*: s7 "장면 1: 도착"\n\s+Note: 긴장을 높일 장면/);
  assert.equal((await content(w, r.ids.$장면))!.record, 's7');
  fail(await w.apply(w.ai, await latest(w), [{ op: 'link.add', input: { task: s.$예제, record: s.$공유 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await latest(w), [{ op: 'link.add', input: { task: s.$예제, record: 'memo1' } }]), 'INVALID_INPUT');
  const u = ok(await w.apply(w.ai, await latest(w), [{ op: 'result.update', input: { result: r.ids.$결과, check: 'meets', note: '' } }]));
  assert.match(u.summary, /Result edited \(rs\d+\) \[meets\]: "예제가 돈다"\.$/);
  // 일부만 이룸(9.10절 5번)
  const part = ok(await w.apply(w.ai, await latest(w), [{ op: 'result.update', input: { result: r.ids.$결과, check: 'partial', note: '설치 안내만 남음.' } }]));
  assert.match(part.summary, /\[partly\]: "예제가 돈다", note "설치 안내만 남음\."\.$/, '메모의 마침표와 요약을 끝내는 마침표가 따옴표로 나뉜다');
  fail(await w.apply(w.ai, await latest(w), [{ op: 'result.update', input: { result: r.ids.$결과, check: 'half' } }]), 'INVALID_INPUT');
});

test('describe: 조작마다 입력과 설명이 있고 지침은 질문과 답의 규칙을 담는다', () => {
  const d = runner.call(plan, 'describe', []) as { id: string; operations: Array<{ op: string }>; aiGuide: string };
  assert.equal(d.id, 'aic.plan');
  for (const op of ['task.add', 'task.move', 'question.add', 'question.answer', 'question.reopen', 'dep.add', 'result.add', 'link.add']) {
    assert.ok(d.operations.some((o) => o.op === op), op);
  }
  assert.match(d.aiGuide, /put the answer into the tree with question\.answer/);
  assert.match(d.aiGuide, /Options are not sub-tasks/);
  // 화면을 읽는 방법: 글로 읽고, 그림은 재생 순서를 확인할 때만 본다
  assert.match(d.aiGuide, /read the plan with read_concept/);
  assert.match(d.aiGuide, /do not read the image after ordinary edits/);
  assert.match(d.aiGuide, /Use read_image only to check a playback sequence/);
});

test('의존 설명 고치기는 id 를 지키고, 양 끝은 고치지 않는다. 의존 요약은 조사 없이 이름으로 적는다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  const dep = (await w.concept(w.ai)).body as { deps: Array<{ id: string; note: string }> };
  const d = dep.deps[0].id;
  const u = ok(await w.apply(w.ai, s.rev, [{ op: 'dep.update', input: { dep: d, note: '설치 파일이 있어야 공유한다' } }]));
  assert.match(u.summary, /Dependency note edited \(dp\d+\): first \(t2\) 플러그인을 만들 수 있게 한다, then \(t5\) 플러그인을 공유할 수 있게 한다, note "설치 파일이 있어야 공유한다"/);
  assert.equal((await content(w, d))!.note, '설치 파일이 있어야 공유한다');
  fail(await w.apply(w.ai, await latest(w), [{ op: 'dep.update', input: { dep: d, to: s.$써보기, note: 'x' } }]), 'INVALID_INPUT');
  const text = await planText(w);
  assert.match(text, /Needs first \(dp\d+\) \*: \(t2\)[^\n]*\n\s+Note: 설치 파일이 있어야 공유한다/);
  const r = ok(await w.apply(w.ai, await latest(w), [{ op: 'dep.remove', input: { dep: d } }]));
  assert.match(r.summary, /Dependency removed \(dp\d+\): first \(t2\) 플러그인을 만들 수 있게 한다, then \(t5\)/);
});

test('recommend 는 순서와 id 둘 다 받고, 대안 없는 질문에는 추천이 없다', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  const q = await content(w, s.$범위);
  const second = ok(await w.apply(w.ai, s.rev, [{ op: 'question.update', input: { question: s.$범위, recommend: 1 } }]));
  void second;
  const after = await content(w, s.$범위);
  assert.notEqual(after!.recommend, q!.recommend);
  assert.equal((await content(w, after!.recommend))!.title, '검색과 배포 공간까지 제공한다');
  ok(await w.apply(w.ai, await latest(w), [{ op: 'question.update', input: { question: s.$범위, recommend: q!.recommend } }]));
  assert.equal((await content(w, s.$범위))!.recommend, q!.recommend);
  fail(await w.apply(w.ai, await latest(w), [{ op: 'question.update', input: { question: s.$범위, recommend: 5 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await latest(w), [{ op: 'question.add', input: { task: s.$써보기, text: '누구?', options: ['갑'], recommend: 'o1' } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, await latest(w), [{ op: 'question.add', input: { task: s.$써보기, text: '누구?', recommend: 0 } }]), 'INVALID_INPUT');
  const fact = ok(await w.apply(w.ai, await latest(w), [{ op: 'question.add', as: '$사실', input: { task: s.$써보기, text: 'IT 답에 도구 이야기도 있었나?' } }]));
  assert.equal((await content(w, fact.ids.$사실))!.recommend, null);
});

test('선택 설명: 가지의 경로와 상태와 질문, 질문의 대안과 기다리는 가지, 그 뒤 지워진 것, 고른 것이 없을 때', async () => {
  const w = await world('sqlite::memory:', [plan]);
  const s = await sample(w);
  const snap = async () => ({ records: Object.fromEntries((await w.tx((t) => w.engine.history.view(t, w.ai.participant))).entries()) });
  const sel = (x: Partial<PlanSelection>): PlanSelection => ({ format: 'aic.plan/selection-1', rev: s.rev, tasks: [], questions: [], ...x });
  const describe = async (selection: unknown, current?: string) => runner.call(plan, 'describeSelection' as 'describe', [await snap(), { selection, redrawn: null, current }] as never) as any;
  const one = await describe(sel({ tasks: [s.$공유] }), 'h9');
  assert.deepEqual([one.targets, one.gone], [[s.$공유], []]);
  assert.match(one.text, /Something changed after that \(now h9\)/);
  assert.match(one.text, /Selected branches \(1\):\n- \(t5\) 플러그인을 공유할 수 있게 한다: path 개발자들이 개념 화면을 추가하고 공유할 수 있게 한다 > 플러그인을 공유할 수 있게 한다\. Status: to do\./);
  assert.match(one.text, /Questions on it: \(q\d+\) 공유 범위는 어디까지인가\? \[no answer\]\. Waiting for the person's answer to q\d+\. Needs first: \(t2\) 플러그인을 만들 수 있게 한다\./);
  const two = await describe(sel({ tasks: [s.$목표, s.$연결], questions: [s.$범위] }));
  assert.match(two.text, /- \(t1\) 개발자들이 개념 화면을 추가하고 공유할 수 있게 한다: it is the goal at the root\. Status: to do\. Aim: 여러 개발자가 화면을 더함\. Conditions: 공개는 4단계 시험 뒤\. 5 branches under it \(3 directly under:/);
  assert.match(two.text, /- \(t3\) 공통 연결 방식 정리: path .* Status: in progress\. Method: 032 를 따른다\. 이미 정해져 있어서\. It has no branches under it\./);
  assert.match(two.text, /Selected questions \(1\):\n- \(q\d+\) 공유 범위는 어디까지인가\?: on branch \(t5\) 플러그인을 공유할 수 있게 한다\. No answer\. Why it was asked: 배포 공간 운영은 사업 판단이다\. Impact: 공유 가지의 작업 수\. Options: \(o\d+\) 설치 파일을 공유한다 \(recommended\), \(o\d+\) 검색과 배포 공간까지 제공한다\. Waiting branches: \(t5\) 플러그인을 공유할 수 있게 한다\./);
  assert.match(two.text, /More than one item is selected/);
  assert.deepEqual(two.targets, [s.$목표, s.$연결, s.$범위]);
  const none = await describe(sel({}));
  assert.match(none.text, /about the whole plan \(goal \(t1\) 개발자들이 개념 화면을 추가하고 공유할 수 있게 한다\)/);
  ok(await w.apply(w.ai, s.rev, [{ op: 'task.remove', input: { task: s.$공유 } }]));
  const after = await describe(sel({ tasks: [s.$공유], questions: [s.$범위], labels: { [s.$공유]: '플러그인을 공유할 수 있게 한다', [s.$범위]: '공유 범위' } }));
  assert.deepEqual([after.targets, after.gone], [[], [s.$공유, s.$범위]]);
  assert.match(after.text, /- \(t5\) 플러그인을 공유할 수 있게 한다 \(removed since\)/);
  for (const bad of [null, {}, { format: 'x' }, sel({ tasks: 't1' as never }), { ...sel({}), rev: 3 }, sel({ labels: [] as never })]) {
    assert.equal((await describe(bad)).error, 'INVALID_INPUT', JSON.stringify(bad));
  }
  const st = await snap();
  assert.ok(checkDeterministic(() => runner.call(plan, 'describeSelection' as 'describe', [st, { selection: sel({ tasks: [s.$목표] }), redrawn: null }] as never), (v) => JSON.stringify(v)));
});
