// 받는 대화의 저장과 이름, 화면이 보는 모양(chat-receiver.md 3절, 4절, 5절). 누가 닿는지는 바꿔 끼운다. 실제 코어를 지나는 흐름은
// packages/cli/src/bridge-wake.test.ts 가 본다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ReceiverChat } from '@aic/protocol';
import { AicError } from '../engine/engine.ts';
import { FileReceiverStore, MemoryReceiverStore, RECEIVER_CHATS_MAX, RECEIVER_NAME_MAX, RECEIVER_WORKS_MAX, Receivers, type ReceiverStore, type StartedTalk } from './receivers.ts';

const DOC = 'doc-1';
const CREATED = '2026-12-23T00:00:00.000Z';
const [A, B, X] = ['claude:a', 'claude:b', 'codex:x'];
const NONE = { chat: null, why: null, first: null };

function stage(store: ReceiverStore = new MemoryReceiverStore()) {
  const world = { t: 1_000_000, reach: new Map<string, ReceiverChat['reach']>() };
  const logs: string[] = [];
  const r = new Receivers({ store, log: (l) => logs.push(l), now: () => (world.t += 1000) });
  r.reach = (_doc, chat) => world.reach.get(chat) ?? 'ready';
  const view = (auto: Parameters<Receivers['view']>[1]['auto'] = NONE, unknown: Parameters<Receivers['view']>[1]['unknown'] = []) => r.view(DOC, { callers: [], unknown, auto });
  const key = (chat: string) => view().chats.find((c) => c.id !== null && r.chatOf(DOC, c.id) === chat)?.id ?? null;
  return { r, world, logs, view, key, store };
}
const refused = (fn: () => unknown, reason: string) =>
  assert.throws(fn, (e: unknown) => e instanceof AicError && e.reason === reason, reason);
function folder(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-receivers-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'receivers.json');
}

test('이름: 1자부터 30자 한 줄이고, 붙어 있는 다른 대화의 이름은 거절한다. 닫힌 대화의 이름은 다시 쓴다', () => {
  const s = stage();
  for (const bad of ['', '  ', 'a'.repeat(RECEIVER_NAME_MAX + 1), '가\n나', '가\u0007', '가\u2028나', '가\u202e나']) refused(() => s.r.join(DOC, 'Default', A, bad), 'join_name');
  assert.equal(s.r.named(DOC, A), false);
  s.r.join(DOC, 'Default', A, ' 문서 정리 ');
  s.r.join(DOC, 'Default', A, 'Docs');
  assert.deepEqual(s.view().chats.map((c) => [c.name, c.app, c.number]), [['Docs', 'Claude Code', null]], '다시 부르면 이름을 바꾼다');
  assert.throws(() => s.r.join(DOC, 'Default', B, 'docs'), /Names in use: "Docs"/);
  assert.equal(s.r.named(DOC, B), false, '거절하면 아무것도 바뀌지 않는다');
  s.r.join('doc-2', 'Default', B, 'Docs');
  s.world.reach.set(A, 'unreachable');
  refused(() => s.r.join(DOC, 'Default', B, 'Docs'), 'join_name_taken');
  s.world.reach.set(A, 'closed');
  s.r.join(DOC, 'Default', B, 'Docs');
  assert.deepEqual([s.r.named(DOC, A), s.r.named(DOC, B)], [false, true]);
});

test('번호를 되찾은 창: 자기 번호로 등록한 이름과 사람이 고른 것을 잇는다. 다시 켜도 같다', () => {
  const s = stage();
  s.r.join(DOC, 'Default', B, 'Docs');
  s.r.choose(DOC, B);
  assert.deepEqual([s.r.holds(A), s.r.holds(B)], [false, true]);
  s.r.adopt(B, A);
  for (const r of [s.r, stage(s.store).r]) assert.deepEqual([r.holds(A), r.holds(B), r.named(DOC, A), r.chosen(DOC)], [true, false, true, A]);
});

test('이름: 보이는 글자가 없으면 거절하고, 눈으로 같은 이름은 같은 이름으로 본다. 그림 글자는 받는다', () => {
  const s = stage();
  for (const bad of ['\u3164', '\u115f\u1160', '\uffa0', '\u2800', '\ufe0f', '\u0301']) refused(() => s.r.join(DOC, 'Default', A, bad), 'join_name');
  assert.equal(s.r.join(DOC, 'Default', A, '문서 정리'.normalize('NFD')), '문서 정리'.normalize('NFC'));
  assert.equal(s.view().chats[0].name, '문서 정리'.normalize('NFC'));
  for (const alike of ['문서 정리'.normalize('NFD'), '문서 정리\u3164', '문서  정리', '문서\u00a0정리']) refused(() => s.r.join(DOC, 'Default', B, alike), 'join_name_taken');
  s.r.join(DOC, 'Default', B, '✏️ 정리');
  assert.equal(s.r.named(DOC, B), true);
});

test('받겠다고 한 것은 나중 것이 앞이고, 빼면 그대로, false 면 거둔다. 사람이 고른 것은 등록이 바꾸지 않는다', () => {
  const s = stage();
  s.r.join(DOC, 'Default', A, '가', true);
  s.r.join(DOC, 'Default', B, '나', true);
  assert.deepEqual(s.r.asked(DOC), [B, A]);
  s.r.join(DOC, 'Default', A, '가2');
  assert.deepEqual(s.r.asked(DOC), [B, A], '이름만 바꾸면 차례가 그대로다');
  s.r.join(DOC, 'Default', A, '가2', true);
  assert.deepEqual(s.r.asked(DOC), [A, B]);
  s.r.choose(DOC, B);
  s.r.join(DOC, 'Default', X, '다', true);
  assert.equal(s.r.chosen(DOC), B);
  s.r.join(DOC, 'Default', A, '가2', false);
  assert.deepEqual(s.r.asked(DOC), [X, B]);
  assert.deepEqual(s.r.worksOf(B), { chosen: [DOC], asked: [DOC] });
});

test('화면의 모양: 대화의 번호가 없고 열쇠는 작업마다 다르다. 닫힌 대화는 고른 것만 보이고, 같은 앱이 둘 이상일 때만 바뀌지 않는 번호를 보인다', () => {
  const s = stage();
  const long = 'claude:00000000-0000-4000-8000-00000000abcd';
  assert.equal(s.r.called(DOC, 'Default', long), true, '작업을 만든 때를 아직 모른다');
  assert.deepEqual(s.view().chats.map((c) => c.number), [null]);
  s.r.called(DOC, 'Default', B);
  s.r.called(DOC, 'Default', X);
  s.r.called('doc-2', 'Default', B);
  assert.deepEqual(s.view().chats.map((c) => [c.app, c.number]), [['Codex', null], ['Claude Code', 2], ['Claude Code', 1]], '나중에 쓴 것이 위다');
  assert.ok(!JSON.stringify(s.view()).includes('0000-4000'));
  const one = s.key(B)!;
  assert.match(one, /^[0-9a-f]{16}$/);
  assert.equal(s.r.chatOf('doc-2', one), null, '다른 작업의 열쇠는 받지 않는다');
  s.r.choose(DOC, long);
  s.world.reach.set(long, 'closed');
  assert.deepEqual([s.view().chosen, s.view().receiver, s.view().why], [s.key(long), s.key(long), null]);
  assert.equal(s.view().chats.length, 3);
  s.r.choose(DOC, null);
  assert.equal(s.view().chats.length, 2);
  assert.equal(s.view().chats[1].number, null, '보이는 것이 하나면 번호를 뺀다');
  // 자동: 먼저 받을 차례였던 대화를 지나쳤으면 그것을 보인다
  const v = s.view({ chat: B, why: 'latest', first: long });
  assert.deepEqual([v.chosen, v.receiver, v.why, v.passed?.reach, v.passed?.app], [null, s.key(B), 'latest', 'closed', 'Claude Code']);
  // 번호를 모르는 대화는 고를 수 없는 줄이다
  const u = s.view({ chat: 'session:q', why: 'latest', first: 'session:q' }, [{ app: 'Claude Code', reach: 'ready', lastAt: 9 }]);
  assert.deepEqual([u.receiver, u.passed, u.chats.filter((c) => c.id === null).length], [null, null, 1]);
  assert.ok(!JSON.stringify(u).includes('session:'));
});

test('까닭: 깨울 수 없는 대화에만 붙이고, 없으면 칸도 없다', () => {
  const s = stage();
  for (const chat of [A, B, X]) s.r.called(DOC, 'Default', chat);
  s.world.reach.set(X, 'unreachable');
  s.world.reach.set(B, 'unreachable');
  s.r.note = (chat) => (chat === B ? null : 'not verified');
  assert.deepEqual(s.view().chats.map((c) => ('note' in c ? c.note : 'none')), ['not verified', 'none', 'none']);
});

test('한도: 닫힌 오래된 대화와 작업부터 버리고, 사람이 고른 것은 남긴다', () => {
  const s = stage();
  s.r.called(DOC, 'Default', A);
  s.r.choose(DOC, A);
  s.world.reach.set(A, 'closed');
  s.r.called(DOC, 'Default', B);
  for (let i = 0; i < RECEIVER_CHATS_MAX + 5; i += 1) {
    s.world.reach.set(`claude:n${i}`, 'closed');
    s.r.called(DOC, 'Default', `claude:n${i}`);
  }
  const chats = (s.store.read()[0]).chats;
  assert.equal(chats.length, RECEIVER_CHATS_MAX);
  assert.ok([A, B].every((c) => chats.some((x) => x.chat === c)), '고른 것과 아직 붙어 있는 것은 남는다');
  for (let i = 0; i < RECEIVER_WORKS_MAX + 5; i += 1) s.r.called(`w-${i}`, 'Default', B);
  assert.equal(s.store.read().length, RECEIVER_WORKS_MAX);
  assert.equal(s.r.chosen(DOC), A);
});

test('receivers.json: 다시 켜도 고른 것, 이름, 번호, 열쇠가 남는다. 깨진 파일과 쓰지 못하는 파일에도 이어 간다', (t) => {
  const file = folder(t);
  const s = stage(new FileReceiverStore(file));
  s.r.join(DOC, 'Default', A, '문서', true);
  s.r.called(DOC, 'Default', B);
  s.r.choose(DOC, B);
  const key = s.key(B);
  s.r.close();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).format, 'aic-receivers/1');
  const again = stage(new FileReceiverStore(file));
  assert.deepEqual([again.r.chosen(DOC), again.r.asked(DOC), again.r.named(DOC, A), again.key(B)], [B, [A], true, key]);

  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...raw, works: [...raw.works, { ...raw.works[0], document: 'doc-9', chosen: 'claude:not-in-list' }] }));
  const logs: string[] = [];
  assert.deepEqual(new FileReceiverStore(file, (l) => logs.push(l)).read().map((w) => w.document), [DOC]);
  assert.match(logs[0], /ignored 1 damaged row/);
  fs.writeFileSync(file, '{"format":');
  const broken = new Receivers({ store: new FileReceiverStore(file, (l) => logs.push(l)) });
  assert.equal(broken.chosen(DOC), null);
  assert.match(logs[1], /could not be read/);

  const noWrite = stage({ read: () => [], write: () => { throw new Error('disk full'); } });
  noWrite.r.join(DOC, 'Default', A, '문서');
  noWrite.r.choose(DOC, A);
  assert.equal(noWrite.r.chosen(DOC), A);
  assert.match(noWrite.logs[0], /could not be written: disk full/);
});

test('같은 id 의 다른 작업, 휴지통, 뺀 저장소의 것은 지운다. 열지 못한 저장소의 것은 둔다', async () => {
  const s = stage();
  for (const doc of ['same', 'other', 'trash', 'gone', 'moved', 'closed']) {
    s.r.called(doc, 'Default', A);
    s.r.created(doc, CREATED);
    s.r.choose(doc, A);
  }
  const row = { storage: 'Default', createdAt: CREATED, trashed: false };
  await s.r.resume(async (doc) => ({ same: row, other: { ...row, createdAt: '2027-01-01' }, trash: { ...row, trashed: true }, gone: null, moved: { ...row, storage: 'extra' }, closed: 'unknown' as const })[doc]!);
  assert.deepEqual(s.store.read().map((w) => w.document), ['same', 'closed']);
  s.r.created('same', '2027-01-01');
  assert.equal(s.r.chosen('same'), null, '다른 작업이 된 것을 나중에 알아도 버린다');
  s.r.workGone('closed');
  s.r.called('x', 'extra', A);
  s.r.forgetStorage('extra');
  assert.deepEqual(s.store.read(), []);
});

const talk = (at: number, parts: Record<string, string | null>, createdAt = CREATED): StartedTalk => ({ document: DOC, storage: 'Default', documentCreatedAt: createdAt, at, parts: Object.entries(parts).map(([chat, role]) => ({ chat, leads: role === null, role })) });

test('토론을 시작하면 대화마다 맡은 몫을 적는다. 한 역할은 한 대화의 것이고, 들지 않은 대화의 것은 남는다', () => {
  const s = stage();
  s.r.called(DOC, 'Default', A);
  s.r.started(talk(1, { [A]: null, [B]: '검토', [X]: 'Sol' }));
  assert.deepEqual([s.r.withRole(DOC, '검토'), s.r.withRole(DOC, ' sol '), s.r.withRole(DOC, 'fable'), s.r.withRole('doc-2', '검토')], [B, X, null, null]);
  assert.deepEqual(s.r.lastTalk(DOC), [{ chat: A, leads: true, role: null }, { chat: B, leads: false, role: '검토' }, { chat: X, leads: false, role: 'Sol' }]);
  s.r.started(talk(2, { [B]: null, 'claude:c': '검토' }));
  assert.deepEqual([s.r.withRole(DOC, '검토'), s.r.withRole(DOC, 'sol')], ['claude:c', X], '새 대화가 역할을 이어받고 옛 토론의 것은 남는다');
  assert.deepEqual(s.r.lastTalk(DOC).map((p) => p.chat), [B, 'claude:c']);
  // 역할을 서로 바꿔도 둘 다 남는다
  s.r.started(talk(3, { [X]: '검토', 'claude:c': 'sol' }));
  assert.deepEqual([s.r.withRole(DOC, '검토'), s.r.withRole(DOC, 'sol')], [X, 'claude:c']);
  // 같은 id 의 다른 작업이면 앞의 것을 버린다
  s.r.started(talk(4, { [A]: 'fable' }, '2026-12-24T00:00:00.000Z'));
  assert.deepEqual([s.r.withRole(DOC, '검토'), s.r.withRole(DOC, 'fable')], [null, A]);
  assert.deepEqual(new Receivers().lastTalk(DOC), []);
});

test('화면에 주는 앞 토론의 몫은 마지막으로 시작한 토론의 것뿐이다. 더 앞의 토론을 이끈 대화를 앞 토론의 진행이라고 하지 않는다', () => {
  const s = stage();
  s.r.started(talk(1, { [A]: null, [X]: 'fable' }));
  s.r.started(talk(2, { [B]: null }));
  assert.deepEqual(Object.fromEntries(s.view().chats.map((c) => [s.r.chatOf(DOC, c.id!)!, c.last])), { [A]: null, [X]: null, [B]: { leads: true, role: null } });
});

test('이 칸이 생기기 전에 시작한 토론의 몫은 적어 둔 것이 없는 작업에만 옮긴다', () => {
  const s = stage();
  s.r.join(DOC, 'Default', A, '정리');
  s.r.seed(talk(1, { [A]: '검토' }));
  assert.equal(s.r.withRole(DOC, '검토'), A);
  s.r.seed(talk(2, { [B]: '검토' }));
  assert.equal(s.r.withRole(DOC, '검토'), A);
});

test('부르는 이름: 앱의 이름뿐이면 앞 토론의 역할로 부른다. 다른 대화가 적은 이름과 같으면 쓰지 않는다. 적은 이름은 그대로다', () => {
  const s = stage();
  const names = () => Object.fromEntries(s.view().chats.map((c) => [s.r.chatOf(DOC, c.id!)!, c.name ?? `#${c.number}`]));
  s.r.join(DOC, 'Default', A, 'Claude 2');
  s.r.called(DOC, 'Default', B);
  s.r.join(DOC, 'Default', X, '문서 정리');
  assert.deepEqual(names(), { [A]: 'Claude 2', [B]: '#2', [X]: '문서 정리' });
  s.r.started(talk(1, { [A]: 'fable', [B]: 'sol', [X]: 'astra' }));
  assert.deepEqual(names(), { [A]: 'fable', [B]: 'sol', [X]: '문서 정리' });
  assert.deepEqual(s.view().chats.find((c) => c.name === '문서 정리')!.last, { leads: false, role: 'astra' });
  assert.throws(() => s.r.join(DOC, 'Default', 'claude:n', 'claude 2'), /already uses the name/, '저장한 이름은 그대로다');
  s.r.join(DOC, 'Default', X, 'SOL');
  assert.deepEqual(names(), { [A]: 'fable', [B]: '#2', [X]: 'SOL' });
  // 지금 토론에서 다른 대화가 맡은 역할로도 부르지 않는다
  s.r.holder = (_doc, role) => (role === 'fable' ? 'claude:new' : null);
  assert.deepEqual(names(), { [A]: 'Claude 2', [B]: '#2', [X]: 'SOL' });
  s.r.holder = (_doc, role) => (role === 'fable' ? A : null);
  assert.equal(names()[A], 'fable');
  s.r.holder = () => null;
  // 앱의 이름과 번호뿐인 역할은 대화를 알려 주지 못한다
  for (const app of ['Claude', 'claude code', 'Codex 3', 'ChatGPT', 'Claude Code 12']) {
    s.r.started(talk(2, { [A]: app }));
    assert.equal(names()[A], 'Claude 2', app);
  }
  // 진행하던 대화는 역할의 이름이 없다
  s.r.started(talk(3, { [B]: null }));
  assert.deepEqual([names()[B], s.view().chats.find((c) => c.last?.leads)?.number], ['#2', 2]);
});

test('receivers.json: 몫이 없는 옛 파일을 읽고, 틀린 몫은 그것만 버린다. 대화창의 제목은 적지 않는다', (t) => {
  const file = folder(t);
  const s = stage(new FileReceiverStore(file));
  s.r.title = () => '비밀 제목';
  s.r.join(DOC, 'Default', A, '정리');
  s.r.join(DOC, 'Default', B, '표');
  s.r.choose(DOC, A);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /"part"/);
  s.r.started(talk(5, { [A]: 'fable', [B]: null }));
  assert.equal(s.view().chats[0].title, '비밀 제목');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /비밀 제목|title/);
  const again = () => stage(new FileReceiverStore(file));
  assert.deepEqual([again().r.withRole(DOC, 'fable'), again().r.lastTalk(DOC).length], [A, 2]);
  const good = fs.readFileSync(file, 'utf8');
  for (const part of [null, 3, {}, { leads: false, role: null, at: 1 }, { leads: true, role: 'x', at: 1 }, { leads: false, role: 'x', at: 'y' }]) {
    const raw = JSON.parse(good);
    raw.works[0].chats[0].part = part;
    fs.writeFileSync(file, JSON.stringify(raw));
    const r = again().r;
    assert.deepEqual([r.withRole(DOC, 'fable'), r.named(DOC, A), r.chosen(DOC), r.lastTalk(DOC).map((p) => p.chat)], [null, true, A, [B]], JSON.stringify(part));
  }
});

test('맡은 일과 공통 규칙은 몫과 함께 적고, 틀린 것은 그것만 버린다. 받는 대화의 목록에는 싣지 않는다', (t) => {
  const file = folder(t);
  const s = stage(new FileReceiverStore(file));
  const job = { text: '사실인지 본다', by: 'ai' as const };
  const rules = { text: '근거를 적는다', by: 'person' as const };
  const parts = [{ chat: A, leads: true, role: null, rules }, { chat: B, leads: false, role: '조사', job }];
  s.r.started({ ...talk(1, {}), parts });
  assert.deepEqual(s.r.lastTalk(DOC), parts);
  assert.ok(!/사실인지|근거를/.test(JSON.stringify(s.view())));
  const good = fs.readFileSync(file, 'utf8');
  const again = () => stage(new FileReceiverStore(file)).r;
  assert.deepEqual(again().lastTalk(DOC), parts);
  for (const x of [null, 3, {}, { text: ' ', by: 'ai' }, { text: '본다', by: 'x' }, { text: '가\u200b', by: 'ai' }, { text: '가'.repeat(601), by: 'person' }]) {
    const raw = JSON.parse(good);
    for (const c of raw.works[0].chats) c.part[c.part.leads ? 'rules' : 'job'] = x;
    fs.writeFileSync(file, JSON.stringify(raw));
    assert.deepEqual(again().lastTalk(DOC), [{ chat: A, leads: true, role: null }, { chat: B, leads: false, role: '조사' }], JSON.stringify(x));
  }
  // 다음 토론에 일이 없으면 남지 않는다
  s.r.started(talk(2, { [A]: null, [B]: '조사' }));
  assert.deepEqual(s.r.lastTalk(DOC)[1], { chat: B, leads: false, role: '조사' });
});

test('다른 작업에서 그 역할을 맡은 대화는 나중에 맡은 것이 앞이다. 이 작업의 것은 들지 않는다', () => {
  const s = stage();
  s.r.started({ ...talk(1, { [A]: '조사' }), document: 'doc-2' });
  s.r.started({ ...talk(3, { [X]: '조사' }), document: 'doc-3' });
  s.r.started({ ...talk(4, { [A]: null }), document: 'doc-4' });
  s.r.started(talk(5, { [B]: '조사' }));
  assert.deepEqual([s.r.withRoleElsewhere(DOC, ' 조사 '), s.r.withRoleElsewhere('doc-3', '조사'), s.r.withRoleElsewhere(DOC, '없음')], [[X, A], [B, A], []]);
});
