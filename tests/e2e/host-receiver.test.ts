// 받는 대화 버튼의 글(chat-receiver.md 6절, rawdev 2026-12-24 "합치기"). 눈과 버튼을 하나로 합쳤으므로, 눈이 알리던 상태(켜짐, 다른 작업, 잠시 꺼짐, 깨우지
// 못함, 꺼짐)가 버튼의 글, title, 목록에 모두 남아 있는지와, 화면에서 보냈는데 받을 AI 가 없을 때의 글을 본다. 실제 host.js 의 조각을 vm 으로 돌린다. 실제
// 브라우저에서 보이는 모양은 tests/browser/receiver.check.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import type { AiActivityView, ReceiverChat, ReceiverView } from '@aic/protocol';
import { hostLang } from './host-lang.ts';

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

interface Label { lead: string; name: string; how: string; title: string; warn: boolean }
interface Said { text: string; action: { label: string } | null }
interface Row { lines: Array<string | null> }

function host(language: 'ko' | 'en' = 'ko') {
  const lang = hostLang(language);
  const said: string[] = [];
  const env = vm.createContext({ ...lang, lang: language, setStatus: (text: string) => said.push(text), renderReceiver: () => undefined, documentId: 'doc-1', activityState: null, local: true, localScreen: () => vm.runInContext('local', env), openReceiver: () => undefined, receiverRow: (r: Row) => r });
  vm.runInContext(
    [
      slice('const RECENT_CALL_MS', '\n\nfunction waitingProposal()'),
      slice('/** 여러 AI 의 것 가운데 가장 나중의 것. */', '\n\nfunction openWaitBox()'),
      slice('/** 이 컴퓨터의 AI 의 참여자 id', '\nconst WATCH_TEXT'),
      slice('/** 앞 토론에서의 몫을 적는 글. */', '\n/** 고르는 목록에 적는 대화의 일과'),
      slice('/** 깨울 수 없는 까닭과 할 일. note 는', '\n/** 새 요청이면 확인 창을'),
      'let receiverNow = null;',
      slice('/**\n * 대화를 사람에게 적는 이름.', '\n/** 받는 대화를 다시 읽는다.'),
      slice('/**\n * 화면에서 보낸 것을 지금 누가 받는지.', '\n/**\n * 버튼과 열린 목록을 다시 그린다.'),
      slice('/** 깨울 수 없는 대화의 할 일.', '\n/**\n * 이 작업을 연 이 컴퓨터의 대화가 없을 때'),
      slice('/**\n * 화면에서 보냈지만 지금', '\n/** 선택을 보낸 답의 receiver'),
      slice('/** 보낸 것이 간 곳.', '\nreceiverBtn.addEventListener'),
      'let receiverSent = null;',
      `this.follow = (before, after, ai) => {
        activityState = { doc: documentId, ai };
        receiverSent = { doc: documentId, view: before, until: Date.now() + 1000 };
        receiverNow = after;
        followSent();
      };`,
      `this.look = (v, ai) => {
        receiverNow = v;
        activityState = ai ? { doc: documentId, ai } : null;
        const s = receivingState(v);
        return { kind: s.kind, label: receiverLabel(v), auto: receiverAutoRow(v, s).lines.filter(Boolean).join(' '), rows: v.chats.map((c) => receiverChatRow(c, v).lines.filter(Boolean).join(' ')), sent: sentMessage(v), question: lostMessage('question'), proposal: lostMessage('switch') };
      };`,
    ].join('\n'),
    env,
  );
  const look = (env as unknown as { look: (v: ReceiverView, ai: AiActivityView[] | null) => { kind: string; label: Label; auto: string; rows: string[]; sent: Said | null; question: Said | null; proposal: Said | null } }).look;
  const follow = (before: ReceiverView, after: ReceiverView, now: AiActivityView[] = [ai()]): string[] => {
    said.length = 0;
    (env as unknown as { follow: (b: ReceiverView, a: ReceiverView, n: AiActivityView[]) => void }).follow(before, after, now);
    return [...said];
  };
  return { look, lang, follow, run: (code: string) => vm.runInContext(code, env) };
}

const ai = (over: Partial<AiActivityView> = {}): AiActivityView => ({ participant: 'ai-1', name: 'AI', watching: false, watchEndedAt: null, lastCall: null, doing: null, watchingOther: null, wakes: { plain: 0, codex: [], inbox: 0, chats: { codex: 0, other: 0 } }, ...over });
const wakes = (over: Partial<NonNullable<AiActivityView['wakes']>>) => ({ plain: 0, codex: [], inbox: 0, chats: { codex: 0, other: 0 }, ...over });
const chat = (over: Partial<ReceiverChat> = {}): ReceiverChat => ({ id: 'k1', name: null, app: 'Claude Code', number: null, reach: 'ready', title: null, last: null, lastAt: null, discussion: null, ...over });
const view = (over: Partial<ReceiverView> = {}): ReceiverView => ({ chosen: null, receiver: null, why: null, passed: null, chats: [], ...over });
const NOW = new Date().toISOString();

test('이 작업을 연 AI 가 없으면 "받는 대화: 없음" 이고 여느 때의 색이다. 보내면 저장했다는 것, 받을 대화가 없다는 것, 할 일을 알린다', () => {
  const { look } = host();
  const r = look(view(), [ai()]);
  assert.equal(r.kind, 'none');
  assert.deepEqual([r.label.lead, r.label.name, r.label.how, r.label.warn], ['', '받는 대화: 없음', '', false]);
  assert.match(r.label.title, /^받는 대화: 없음\. 지금 이 작업을 연 AI 대화가 없습니다\./);
  assert.equal(r.sent!.text, '선택을 저장했습니다. 지금 받을 AI 대화가 없습니다. 대화창에서 AI 에게 이 작업을 열어 달라고 하세요');
  assert.equal(r.sent!.action!.label, '방법 보기');
  assert.equal(r.question!.text, '질문을 저장했습니다. 지금 받을 AI 대화가 없습니다. 대화창에서 AI 에게 이 작업을 열어 달라고 하세요');
  assert.equal(r.proposal!.text, '지금 받을 AI 대화가 없습니다. 대화창에서 AI 에게 이 작업을 열어 달라고 하세요');
  assert.doesNotMatch(JSON.stringify(r), /aic watch/);
  // 방금 닫은 이 컴퓨터의 대화는 일하는 중이 아니다
  assert.equal(look(view(), [ai({ watchEndedAt: NOW, lastCall: { tool: 'read_memos', at: NOW } })]).kind, 'none');
});

test('AI 가 다른 작업에 있으면 어느 작업인지 title 과 목록에 적는다', () => {
  const r = host().look(view(), [ai({ watchingOther: { id: 'doc-2', title: '여름 행사' } })]);
  assert.equal(r.label.name, '받는 대화: 없음');
  assert.match(r.label.title, /AI 는 지금 다른 작업\(여름 행사\)에 있습니다\./);
  assert.equal(r.auto, '지금 이 작업을 연 AI 대화가 없습니다. AI 는 지금 다른 작업(여름 행사)에 있습니다.');
});

test('목록에 없는 AI 가 지켜보면 "없음" 이라고 하지 않는다. 다른 컴퓨터의 AI 는 이름으로 적고, 보낸 뒤에도 받는다고 적는다', () => {
  const { look } = host();
  const far = look(view(), [ai(), ai({ participant: 'ai-2', name: '민수 AI', watching: true, wakes: wakes({ plain: 1, chats: { codex: 0, other: 1 } }) })]);
  assert.deepEqual([far.kind, far.label.lead, far.label.name, far.label.warn], ['unlisted', '받는 대화:', '민수 AI', false]);
  assert.match(far.auto, /다른 컴퓨터의 AI\(민수 AI\)가 이 작업을 지켜보고 있어 화면에서 보낸 선택과 옮기기 제안을 받습니다\. 질문은 받지 않습니다\./);
  assert.deepEqual([far.sent!.text, far.sent!.action, far.proposal], ['민수 AI 가 받습니다', null, null]);
  // 코어는 질문을 목록의 대화에만 준다
  assert.equal(far.question!.text, '질문을 저장했습니다. 다른 컴퓨터의 AI 는 질문을 받지 않습니다. 이 컴퓨터의 대화창에서 AI 에게 이 작업을 열어 달라고 하세요');
  const near = look(view(), [ai({ watching: true, wakes: wakes({ plain: 1 }) })]);
  assert.deepEqual([near.label.name, near.sent!.text], ['목록에 없는 AI', '목록에 없는 AI 가 받습니다']);
  assert.equal(near.question!.text, '질문을 저장했습니다. 목록에 없는 AI 는 질문을 받지 않습니다. 대화창에서 AI 에게 읽어 달라고 말하세요');
  // 다른 컴퓨터의 AI 가 깨어나 일하는 동안
  const busy = look(view(), [ai({ participant: 'ai-2', name: '민수 AI', watchEndedAt: NOW })]);
  assert.deepEqual([busy.kind, busy.label.name, busy.label.warn], ['working', 'AI 가 일하는 중', false]);
  assert.match(busy.sent!.text, /^선택을 저장했습니다\. 다른 컴퓨터의 AI 가 일하는 중이라 지금 바로 받지 못합니다\. 바로 받게 하려면 이 컴퓨터의 대화창에서/);
  assert.equal(busy.sent!.action!.label, '방법 보기', '목록에 고를 대화가 없다');
  // 사람이 고른 대화가 닫혔으면 지켜보는 다른 AI 도 받지 않는다
  assert.equal(look(view({ chosen: 'k1', receiver: 'k1', chats: [chat({ reach: 'closed' })] }), [ai({ participant: 'ai-2', watching: true })]).kind, 'chosen_stuck');
});

test('받는 대화가 있으면 그 이름이고, 받을 AI 가 없다는 글은 어디에도 없다', () => {
  const r = host().look(view({ receiver: 'k1', why: 'latest', chats: [chat({ name: '문서 정리' })] }), [ai({ watching: true, wakes: wakes({ inbox: 1 }) })]);
  assert.deepEqual([r.label.lead, r.label.name, r.label.how, r.label.warn], ['받는 대화:', '문서 정리', '(자동)', false]);
  assert.deepEqual([r.sent!.text, r.question, r.proposal], ['문서 정리(Claude Code) 가 받습니다', null, null]);
});

test('연결을 확인하는 동안은 경고색이 아니다. 활동과 목록을 읽은 때가 어긋나 bridge 만 보여도 같다', () => {
  const { look } = host();
  for (const r of [look(view({ chats: [chat({ reach: 'connecting' })] }), [ai()]), look(view(), [ai({ watching: true, wakes: wakes({ inbox: 1 }) })])]) {
    assert.deepEqual([r.kind, r.label.name, r.label.warn], ['connecting', '연결 확인 중', false]);
    assert.equal(r.question, null);
  }
});

test('자동이 정한 대화라도 깨울 수 없으면 받는다고 하지 않는다. 코어를 켠 뒤 30초 동안 그렇다', () => {
  const { look, follow } = host();
  const stuck = chat({ reach: 'unreachable' });
  const alone = view({ receiver: 'k1', why: 'latest', chats: [stuck] });
  const r = look(alone, [ai()]);
  assert.deepEqual([r.kind, r.label.name, r.label.warn], ['unreachable', '깨울 수 없음', true]);
  assert.doesNotMatch(JSON.stringify([r.label, r.auto, r.sent]), /가 받습니다/);
  assert.match(r.sent!.text, /^선택은 저장했지만 지금 바로 받을 대화가 없습니다/);
  assert.ok(r.question && r.proposal);
  assert.deepEqual(follow(alone, view({ chats: [stuck] })), [], '30초가 지나도 같은 글이라 다시 알리지 않는다');
  // 다른 대화가 받을 수 있으면 곧 그 대화로 넘어간다. 넘어가면 알린다
  const other = chat({ id: 'k2', app: 'Codex' });
  const two = view({ receiver: 'k1', why: 'latest', chats: [stuck, other] });
  assert.deepEqual([look(two, [ai()]).kind, look(two, [ai()]).label.warn], ['connecting', false]);
  assert.deepEqual(follow(two, view({ receiver: 'k2', why: 'latest', chats: [stuck, other] })), ['Codex 가 받습니다']);
  // 연결을 기다리던 대화가 끝내 돌아오지 않은 것도 알린다
  assert.match(follow(view({ receiver: 'k1', chats: [chat({ reach: 'connecting' })] }), view({ chats: [stuck] }))[0], /^선택은 저장했지만/);
  // 번호 없는 aic watch 는 코어가 30초 뒤에 준다. 다른 컴퓨터의 AI 는 지금 받는다
  assert.equal(look(alone, [ai({ watching: true, wakes: wakes({ plain: 1 }) })]).kind, 'connecting');
  assert.equal(look(alone, [ai({ participant: 'ai-2', name: '민수 AI', watching: true })]).kind, 'unlisted');
});

test('토론을 이끄는 대화가 이 작업을 아직 쓰지 않아 목록에 없어도 받는다고 적는다', () => {
  const leads = view({ why: 'leads_discussion' });
  const r = host().look(leads, [ai({ watching: true, wakes: wakes({ inbox: 2 }) })]);
  assert.deepEqual([r.kind, r.label.lead, r.label.name, r.label.warn], ['leader', '받는 대화:', '진행하는 대화', false]);
  assert.equal(r.auto, '토론을 진행하는 대화가 받습니다. 이 작업을 아직 쓰지 않아 목록에는 없습니다.');
  assert.deepEqual([r.sent!.text, r.question, r.proposal], ['진행하는 대화 가 받습니다', null, null]);
  // 이끄는 대화가 닫히면 남은 bridge 는 참가자의 것이라 받지 않는다
  const { id, name, app, number } = chat({ id: null });
  const left = host().look(view({ passed: { id, name, app, number, reach: 'closed' } }), [ai({ watching: true, wakes: wakes({ inbox: 1 }) })]);
  assert.deepEqual([left.kind, left.auto], ['none', '지금 이 작업을 연 AI 대화가 없습니다. 먼저 받을 차례였던 Claude Code 가 닫혀 있습니다.']);
});

test('이 작업의 대화를 하나도 깨울 수 없으면 경고색이고 줄마다 할 일을 적는다. aic watch 는 Claude Code 에만 말하고 Codex 는 watcher 가 남긴 글을 붙인다', () => {
  const { look } = host();
  const r = look(view({ chats: [chat({ reach: 'unreachable' }), chat({ id: 'k2', app: 'Codex', reach: 'unreachable', note: 'Codex connection failed' }), chat({ id: null, app: 'Other App', reach: 'unreachable' })] }), [ai()]);
  assert.deepEqual([r.kind, r.label.lead, r.label.name, r.label.warn], ['unreachable', '받는 대화:', '깨울 수 없음', true]);
  assert.match(r.rows[0], /aic watch 를 켜 줘/);
  assert.match(r.rows[1], /Codex 에 알림을 보내는 연결이 없거나 끊겼습니다.*\(Codex connection failed\)/);
  assert.match(r.rows[2], /화면에서 보낸 것 읽어 줘/);
  for (const text of [r.rows[1], r.rows[2], r.label.title, r.auto]) assert.doesNotMatch(text, /aic watch/);
  assert.match(r.sent!.text, /^선택은 저장했지만 지금 바로 받을 대화가 없습니다/);
  // 목록에 없는 Codex 대화의 watcher 가 깨우지 못하면 그 글을 버튼과 목록에 붙인다
  const stuck = look(view(), [ai({ watching: true, wakes: wakes({ codex: [{ thread: 't', status: 'failed', note: 'not verified' }], chats: { codex: 1, other: 0 } }) })]);
  assert.deepEqual([stuck.kind, stuck.label.warn], ['unreachable', true]);
  assert.match(stuck.label.title, /\(not verified\)/);
  assert.match(stuck.auto, /\(not verified\)/);
});

test('고른 대화를 깨울 수 없으면 경고색이다. 활동이나 받는 대화를 모르면 받을 AI 가 없다고 하지 않는다', () => {
  const { look, run } = host();
  const r = look(view({ chosen: 'k1', receiver: 'k1', chats: [chat({ reach: 'closed' })] }), [ai()]);
  assert.deepEqual([r.label.name, r.label.warn], ['고른 대화를 깨울 수 없습니다', true]);
  assert.match(r.rows[0], /닫힌 대화창입니다/);
  assert.equal(r.question!.text, '질문을 저장했습니다. 고른 대화를 깨울 수 없습니다. 받는 대화를 바꾸세요');
  const unknown = look(view(), null);
  assert.deepEqual([unknown.sent, unknown.question, unknown.proposal], [null, null, null]);
  look(view(), [ai()]);
  run('local = false');
  assert.equal(run(`lostMessage('question')`), null, '원격 화면은 모른다');
});

test('목록의 줄에 앞 토론의 역할과 대화창의 제목을 적는다. 역할이 곧 부르는 이름이면 되풀이하지 않는다', () => {
  const { look } = host();
  const rows = look(view({ chats: [chat({ name: '문서 정리', title: '표 다듬기', last: { leads: false, role: 'fable' } }), chat({ id: 'k2', name: 'sol', title: '설계', last: { leads: false, role: 'sol' } }), chat({ id: 'k3', last: { leads: true, role: null } })] }), [ai()]).rows;
  assert.deepEqual(rows, ['앞 토론의 역할: fable 대화창 제목: 표 다듬기', '대화창 제목: 설계', '앞 토론의 진행']);
  // 도는 토론을 앞 토론이라고 하지 않는다
  const now = { leads: true, role: null };
  assert.deepEqual(look(view({ chats: [chat({ last: now, discussion: now }), chat({ id: 'k2', name: '문서 정리', last: { leads: false, role: 'fable' }, discussion: { leads: false, role: 'sol' } })] }), [ai()]).rows, ['토론을 이끄는 대화', '앞 토론의 역할: fable 토론에서 맡은 역할: sol']);
});

test('영어 화면의 글', () => {
  const { look, lang } = host('en');
  const r = look(view(), [ai({ watchingOther: { id: 'doc-2', title: 'Summer' } })]);
  assert.equal(r.label.name, 'Goes to: no one');
  assert.equal(r.sent!.text, 'The selection is saved. No AI chat gets it now. In a chat, ask the AI to open this work');
  for (const x of [r, look(view({ chats: [chat({ reach: 'unreachable' })] }), [ai()]), look(view(), [ai({ participant: 'ai-2', name: 'Min', watchEndedAt: NOW })])]) assert.doesNotMatch(JSON.stringify(x), /[ㄱ-ㆎ가-힣]/);
  // 상태를 대화의 이름처럼 적지 않는다
  assert.match(look(view({ chats: [chat({ reach: 'unreachable' })] }), [ai()]).label.title, /^Goes to: no one \(asleep\)\. An AI chat has this work open/);
  assert.match(look(view(), [ai({ participant: 'ai-2', name: 'Min', watchEndedAt: NOW })]).label.title, /^Goes to: no one \(AI is busy\)\. An AI on another computer \(Min\)/);
  assert.match(look(view({ chats: [chat({ reach: 'connecting' })] }), [ai()]).label.title, /^Goes to: no one \(connecting\)\. /);
  look(view({ why: 'leads_discussion' }), [ai()]);
  look(view(), [ai({ participant: 'ai-2', name: 'Min', watching: true })]);
  look(view(), [ai({ watching: true })]);
  assert.deepEqual(lang.warnings, []);
});
