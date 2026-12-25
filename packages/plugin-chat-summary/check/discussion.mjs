// 예제와 화면 확인에 쓰는 지어낸 토론. 참가자 셋(묻는 대화와 두 참가자), 사람의 의견 하나, 합의 하나다. 말마다 같은 흐름을 영어와 한국어로 갖는다.
import assert from 'node:assert/strict';

const TEXT = {
  en: {
    names: ['Review', 'Numbers'],
    words: 'Discuss with two other AI chats whether we should build a mobile app this year.',
    topic: 'Should we build a mobile app this year',
    open: 'We want to decide whether to build a mobile app this year. What I know: about 60 of 100 visits come from phones, and most people leave at the sign-up form. My first idea is to build a small app with sign-up and orders only. Please say where this is wrong.',
    first: {
      conclusion: 'No conclusion yet. The first idea is a small app with sign-up and orders.',
      open: ['Is an app the right answer to people leaving at sign-up'],
      views: [['Claude Code', 'A small app could make sign-up and orders easier.']],
    },
    review: 'I do not agree yet. People leave at the sign-up form on the mobile web, and an app asks them to install something before they even see that form. The form has eleven fields, and only four are needed for an order. I would fix the form first and measure again.',
    second: {
      conclusion: 'Fixing the sign-up form comes before an app. Whether an app is worth it depends on the numbers after that.',
      agreed: ['Cut the sign-up form from eleven fields to four'],
      open: ['How long to measure', 'Whether push messages need an app'],
      views: [['Claude Code', 'The form is the cheaper first step.'], ['Review', 'An app does not solve the form. Fix the form and measure again.']],
    },
    second_say: 'Review is right about the form: it is cheaper and we can check it soon. I changed my view. Numbers, how long do we need to measure before we can decide?',
    numbers: 'With the present number of visits, three months are enough to see a change of two points in finished orders. One month is not. I also checked push messages: the mobile web can send them on both systems, so they are not a reason for an app.',
    opinion: 'There is no budget for an app this year. Please keep that in mind.',
    last: 'Conclusion to confirm: 1. No app this year. 2. Cut the sign-up form from eleven fields to four now. 3. Measure finished orders on the mobile web for three months. 4. Decide on an app again with those numbers. The person wrote that there is no budget, which fits this.',
    yes: ['I agree. Point 2 is the one that matters most.', 'I agree. Three months is the shortest time that gives a clear answer.'],
    end: 'All three of us agree on the four points above. Whether to do it is your decision.',
    final: {
      conclusion: 'No app this year. Make the mobile sign-up form shorter now, measure for three months, and then decide on an app again.',
      agreed: ['No app this year', 'Cut the sign-up form from eleven fields to four now', 'Measure finished orders on the mobile web for three months', 'Decide on an app again with those numbers'],
      open: ['Who looks at the numbers after three months'],
      views: [['Claude Code', 'First wanted a small app. Changed that view because the form is the real problem.'], ['Review', 'An app does not solve the sign-up form. The form comes first.'], ['Numbers', 'Three months are needed to see a clear change. Push messages do not need an app.']],
    },
  },
  ko: {
    names: ['검토', '숫자'],
    words: '올해 모바일 앱을 만들지 다른 AI 대화 둘과 토론해 줘.',
    topic: '올해 모바일 앱을 만들까',
    open: '올해 모바일 앱을 만들지 정하려고 합니다. 아는 것: 방문 100번 가운데 60번쯤이 휴대폰이고, 대부분 가입 화면에서 나갑니다. 제 첫 생각은 가입과 주문만 되는 작은 앱입니다. 틀린 곳을 말해 주세요.',
    first: { conclusion: '아직 결론이 없습니다. 첫 생각은 가입과 주문만 되는 작은 앱입니다.', open: ['가입 화면에서 나가는 문제에 앱이 맞는 답인지'], views: [['Claude Code', '작은 앱이면 가입과 주문이 쉬워질 수 있습니다.']] },
    review: '아직 동의하지 않습니다. 사람들은 모바일 웹의 가입 화면에서 나가는데, 앱은 그 화면을 보기도 전에 설치부터 하라고 합니다. 가입 화면의 칸이 열한 개인데 주문에 필요한 것은 네 개입니다. 가입 화면부터 고치고 다시 재 보는 것이 낫습니다.',
    second: { conclusion: '앱보다 가입 화면을 고치는 것이 먼저입니다. 앱이 필요한지는 그 뒤의 숫자에 달려 있습니다.', agreed: ['가입 화면의 칸을 열한 개에서 네 개로 줄인다'], open: ['얼마 동안 잴지', '알림을 보내려면 앱이 필요한지'], views: [['Claude Code', '가입 화면이 더 싼 첫걸음입니다.'], ['검토', '앱은 가입 화면 문제를 풀지 못합니다. 고치고 다시 재야 합니다.']] },
    second_say: '가입 화면에 대해서는 검토의 말이 맞습니다. 더 싸고 곧 확인할 수 있어 생각을 바꿨습니다. 숫자는 결정하려면 얼마 동안 재야 하는지 말해 주세요.',
    numbers: '지금 방문 수라면 세 달이면 끝낸 주문이 2포인트 바뀐 것을 알아볼 수 있습니다. 한 달로는 모자랍니다. 알림도 확인했는데, 모바일 웹도 두 운영체제에서 알림을 보낼 수 있어 앱을 만들 까닭이 되지 않습니다.',
    opinion: '올해는 앱에 쓸 예산이 없습니다. 이 점을 생각해 주세요.',
    last: '확인할 결론입니다. 1. 올해는 앱을 만들지 않는다. 2. 가입 화면의 칸을 지금 네 개로 줄인다. 3. 모바일 웹에서 끝낸 주문을 세 달 동안 잰다. 4. 그 숫자로 앱을 다시 정한다. 사용자가 예산이 없다고 쓴 것과도 맞습니다.',
    yes: ['동의합니다. 2번이 가장 중요합니다.', '동의합니다. 세 달이 뚜렷한 답이 나오는 가장 짧은 때입니다.'],
    end: '셋이 위의 네 가지에 합의했습니다. 할지는 사용자가 정합니다.',
    final: { conclusion: '올해는 앱을 만들지 않습니다. 모바일 가입 화면을 지금 짧게 고치고, 세 달 동안 재고, 그 뒤에 앱을 다시 정합니다.', agreed: ['올해는 앱을 만들지 않는다', '가입 화면의 칸을 열한 개에서 네 개로 지금 줄인다', '모바일 웹에서 끝낸 주문을 세 달 동안 잰다', '그 숫자로 앱을 다시 정한다'], open: ['세 달 뒤에 누가 숫자를 볼지'], views: [['Claude Code', '처음에는 작은 앱을 바랐습니다. 진짜 문제가 가입 화면이라 생각을 바꿨습니다.'], ['검토', '앱은 가입 화면 문제를 풀지 못합니다. 가입 화면이 먼저입니다.'], ['숫자', '뚜렷한 변화를 보려면 세 달이 필요합니다. 알림에는 앱이 필요하지 않습니다.']] },
  },
};

/** 토론 하나를 코어의 엔진에 쓴다. extra 를 주면 요약 뒤의 글과 다른 주제 하나를 더해 화면의 다른 모양도 보인다. */
export async function discuss({ engine, storage, documentId, ai, human, language = 'en', extra = false }) {
  const x = TEXT[language];
  let n = 0;
  const apply = async (participant, writer, steps, more = {}, words) => {
    const base = await storage.transaction(documentId, async (tx) => tx.latestRevision());
    const r = await engine.apply({ documentId, participant, tool: { name: 'check' }, writer, ...more }, { requestId: `d-${(n += 1)}`, base, steps, ...(words ? { humanWords: words } : {}) });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };
  const control = { kind: 'ai', name: 'Claude Code', app: 'Claude Code' };
  const [review, numbers] = [{ kind: 'ai', name: x.names[0], app: 'Codex' }, { kind: 'ai', name: x.names[1], app: 'Claude Code' }];
  const summary = (topic, s) => ({ op: 'summary.set', input: { topic, conclusion: s.conclusion, ...(s.agreed ? { agreed: s.agreed } : {}), open: s.open, views: s.views.map(([who, view]) => ({ who, view })) } });
  const say = (topic, text, opinions) => ({ op: 'topic.say', input: { topic, text, ...(opinions ? { opinions } : {}) } });
  const started = await apply(ai, control, [{ op: 'topic.add', as: '$t', input: { title: x.topic } }, say('$t', x.open), summary('$t', x.first)], { turn: { do: 'ask' } }, x.words);
  const t = started.ids.$t;
  await apply(ai, review, [say(t, x.review)], { turn: { do: 'answer' } });
  await apply(ai, control, [say(t, x.second_say), summary(t, x.second)], { turn: { do: 'give' } });
  await apply(ai, numbers, [say(t, x.numbers)], { turn: { do: 'answer' } });
  const wrote = await apply(human, { kind: 'human', name: language === 'ko' ? '사용자' : 'Person' }, [{ ...say(t, x.opinion), as: '$o' }]);
  await apply(ai, control, [say(t, x.last, [wrote.ids.$o]), summary(t, x.final)], { turn: { do: 'give' } });
  await apply(ai, review, [say(t, x.yes[0])], { turn: { do: 'answer', agree: true } });
  await apply(ai, numbers, [say(t, x.yes[1])], { turn: { do: 'answer', agree: true } });
  if (extra) return { topic: t };
  await apply(ai, control, [say(t, x.end), summary(t, x.final)], { turn: { do: 'finish', agreed: true } });
  return { topic: t };
}

/**
 * 글이 많은 토론. 100회 토론처럼 진행 대화와 참가자 넷이 번갈아 쓰고, 진행 대화가 쓸 때마다 요약을 고친다. 빨리 만들려고 한 요청에 글 다섯을 넣고 글쓴이는
 * 요청마다 바꾼다. topic 과 from 을 주면 그 주제에 이어 쓴다.
 */
export async function long({ engine, storage, documentId, ai, texts, topic = null, from = 1 }) {
  let at = topic;
  for (let k = from; k < from + texts; k += 5) {
    const i = (k - 1) / 5;
    const ids = [0, 1, 2, 3, 4].map((d) => k + d);
    const says = ids.map((n) => ({ op: 'topic.say', input: { topic: at ?? '$t', text: `${n}번째 글입니다. ${'지금 숫자로는 아직 정할 수 없고, 가입 화면의 칸을 먼저 줄여야 합니다. '.repeat(12)}` } }));
    const last = ids.at(-1);
    const summary = { op: 'summary.set', input: { topic: at ?? '$t', conclusion: `${last}번째 글까지의 결론: 가입 화면을 먼저 고칩니다.`, agreed: ['가입 화면의 칸을 줄인다'], open: ['얼마 동안 잴지'], views: ['가', '나', '다', '라'].map((who) => ({ who, view: '가입 화면이 먼저입니다.' })) } };
    const base = await storage.transaction(documentId, async (tx) => tx.latestRevision());
    const lead = i % 5 === 0 || last === from + texts - 1;
    const writer = lead ? { kind: 'ai', name: 'Claude Code', app: 'Claude Code' } : { kind: 'ai', name: ['가', '나', '다', '라'][(i % 5) - 1], app: 'Codex' };
    const r = await engine.apply(
      { documentId, participant: ai, tool: { name: 'check' }, writer, turn: { do: at ? (lead ? 'give' : 'answer') : 'ask' } },
      { requestId: `long-${k}`, base, steps: [...(at ? [] : [{ op: 'topic.add', as: '$t', input: { title: '긴 토론' } }]), ...says, ...(lead ? [summary] : [])] },
    );
    assert.equal(r.ok, true, JSON.stringify(r));
    at ??= r.ids.$t;
  }
  return { topic: at };
}

const box = (x, y, w, h, words, fill = '#eef4ff') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="#4a6fa5"/><text x="${x + w / 2}" y="${y + h / 2 + 6}" text-anchor="middle" font-size="18">${words}</text>`;
/** 화면 확인에 쓰는 그림: 나란히 견주는 두 장(배경이 없다), 아주 넓은 것, 아주 긴 것. */
export const PICTURES = [
  { title: '지금의 가입 화면과 칸 열한 개', svg: `<svg viewBox="0 0 800 500" font-family="sans-serif"><text x="40" y="50" font-size="26" font-weight="bold">지금의 가입 화면</text>${[0, 1, 2, 3, 4, 5].map((i) => box(40 + (i % 2) * 370, 80 + Math.floor(i / 2) * 90, 350, 70, `칸 ${i + 1}`)).join('')}<text x="40" y="400" font-size="18">아래로 다섯 칸이 더 있다</text></svg>` },
  { title: '줄인 가입 화면', svg: `<svg viewBox="0 0 800 500" font-family="sans-serif"><defs><marker id="m" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0 0L10 5L0 10z"/></marker></defs><text x="40" y="50" font-size="26" font-weight="bold">줄인 가입 화면</text>${['이름', '전화번호', '주소', '비밀번호'].map((w, i) => box(40, 80 + i * 90, 350, 70, w, '#eaf7ea')).join('')}<path d="M400 250H520" stroke="#333" stroke-width="3" marker-end="url(#m)"/>${box(540, 215, 200, 70, '주문하기', '#fff3d6')}</svg>` },
  { title: '아주 넓은 흐름', svg: `<svg viewBox="0 0 6000 200" font-family="sans-serif">${Array.from({ length: 20 }, (_, i) => box(20 + i * 300, 60, 240, 80, `${i + 1}번째 단계`)).join('')}</svg>` },
  { title: '아주 긴 목록', svg: `<svg viewBox="0 0 400 6000" font-family="sans-serif">${Array.from({ length: 50 }, (_, i) => box(20, 20 + i * 119, 360, 90, `${i + 1}번째 항목`)).join('')}</svg>` },
];
/** 함께 작업(joint-work.md). 코어가 글에 붙이는 사실(made)을 지어낸다: 만들기, 문제 있음, 고침, 사람이 고친 화면, 옛것이 된 확인, 끝맺음. */
export async function joint({ engine, storage, documentId, ai, next = [] }) {
  let n = 0;
  const control = { kind: 'ai', name: 'Claude Code', app: 'Claude Code' };
  const [maker, checker] = [{ kind: 'ai', name: '구현', app: 'Claude Code' }, { kind: 'ai', name: '검토', app: 'Codex' }];
  const say = async (writer, turn, text, made, more = []) => {
    const base = await storage.transaction(documentId, async (tx) => tx.latestRevision());
    const steps = [...more, { op: 'topic.say', input: { topic: more.length ? '$t' : 'tp1', text } }];
    const r = await engine.apply({ documentId, participant: ai, tool: { name: 'check' }, writer, turn: { ...turn, ...(made ? { made } : {}) } }, { requestId: `joint-${(n += 1)}`, base, steps });
    assert.equal(r.ok, true, JSON.stringify(r));
  };
  await say(control, { do: 'ask' }, '가입 화면의 칸을 네 개로 줄입니다. 구현이 고치고 검토가 확인해 주세요.', undefined, [{ op: 'topic.add', as: '$t', input: { title: '가입 화면 고치기' } }]);
  await say(maker, { do: 'answer' }, '칸을 줄이고 검사를 고쳤습니다.\nRecorded by AIC: check of change 1: ok', { change: 1, files: ['src/signup/form.ts', 'src/signup/form.test.ts', `src/${'아주-긴-폴더-이름/'.repeat(12)}index.ts`], more: 4, screens: ['화면 그림'], ran: [{ command: 'npm test', exit: 1 }] });
  await say(checker, { do: 'answer' }, '전화번호 칸이 비어도 넘어갑니다. form.ts 의 검사를 고쳐야 합니다.', { check: 'problems', of: 1, ran: [{ command: 'npm test', exit: 1 }] });
  await say(control, { do: 'give' }, '검토가 말한 곳을 고쳐 주세요.', { change: 2, screens: ['화면 그림'], person: true });
  await say(maker, { do: 'answer' }, '고쳤습니다.', { change: 3, files: ['src/signup/form.ts'], ran: [{ command: 'npm test', exit: 0 }] });
  await say(checker, { do: 'answer' }, '문제를 찾지 못했습니다.', { check: 'ok', of: 3, ran: [{ command: 'npm test', exit: 0 }] });
  await say(control, { do: 'finish' }, '가입 화면의 칸을 네 개로 줄였습니다.');
  // 같은 주제에 이어진 글의 사실
  for (const made of next) await say(checker, { do: 'answer' }, '이어서 했습니다.', made);
}
/** 그림이 든 토론. 배경이 없는 그림도 어두운 화면에서 읽히는지, 넓고 긴 그림이 화면을 밀지 않는지 본다. */
export async function pictured({ engine, storage, documentId, ai }) {
  let n = 0;
  const apply = async (writer, turn, steps) => {
    const base = await storage.transaction(documentId, async (tx) => tx.latestRevision());
    const r = await engine.apply({ documentId, participant: ai, tool: { name: 'check' }, writer, turn }, { requestId: `pic-${(n += 1)}`, base, steps });
    assert.equal(r.ok, true, JSON.stringify(r));
  };
  const control = { kind: 'ai', name: 'Claude Code', app: 'Claude Code' };
  await apply(control, { do: 'ask' }, [
    { op: 'topic.add', as: '$t', input: { title: '가입 화면을 어떻게 줄일까' } },
    { op: 'topic.say', input: { topic: '$t', text: '지금 화면과 줄인 화면을 나란히 그렸습니다. 두 번째 그림에서 빠진 칸이 있으면 말해 주세요.', pictures: PICTURES.slice(0, 2) } },
    { op: 'summary.set', input: { topic: '$t', conclusion: '아직 결론이 없습니다.' } },
  ]);
  await apply({ kind: 'ai', name: '검토', app: 'Codex' }, { do: 'answer' }, [{ op: 'topic.say', input: { topic: 'tp1', text: '전체 흐름과 항목을 모두 그리면 이렇습니다.', pictures: PICTURES.slice(2) } }]);
}
