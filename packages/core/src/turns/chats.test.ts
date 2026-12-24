// 사용자가 부른 말로 열린 대화를 찾는 규칙(turn-taking.md 6절). 넣을 수 있는지와 역할의 차례는 turns.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appAsked, appChats, namedChat, type OpenChat } from './chats.ts';

const chat = (id: string, more: Partial<OpenChat> = {}): OpenChat => ({ chat: id, app: 'Codex', names: [], title: null, work: null, here: false, lastAt: 0, ...more });
const found = (words: string, ...open: OpenChat[]) => namedChat(words, open)?.chat ?? null;

test('앱의 이름만 부른 말: 앱의 다른 이름과 대소문자와 빈칸을 같게 본다. 번호가 붙으면 앱의 이름만이 아니다', () => {
  for (const words of ['Claude', 'claude code', ' CLAUDE  Code ', '클로드', '클로드 코드', '클로드코드', 'Claude 대화', '클로드 대화창']) assert.equal(appAsked(words), 'Claude Code', words);
  for (const words of ['Codex', 'chatgpt', '코덱스', '챗지피티', 'Codex 창', 'Codex chat', '코덱스 대화']) assert.equal(appAsked(words), 'Codex', words);
  for (const words of ['Claude 2', '클로드 2', '홍보', '대화', '']) assert.equal(appAsked(words), null, words);
});

test('이름: 없으면 없고, 하나면 그 대화이고, 여럿이면 이 작업을 쓰는 하나뿐인 대화다', () => {
  const a = chat('a', { app: 'Claude Code', names: ['Claude Code 2'] });
  const b = chat('b', { app: 'Claude Code', names: ['Claude Code 2', '검토'] });
  for (const words of ['Claude 2', 'claude code 2', 'Claude2', '클로드 2', '클로드 코드 2', '클로드 2번', '클로드 2 대화']) assert.equal(found(words, a, chat('z', { names: ['Claude Code 3'] })), 'a', words);
  assert.equal(found('코덱스 1', chat('c', { names: ['Codex 1'] })), 'c');
  assert.equal(found('ChatGPT 1', chat('c', { names: ['Codex 1'] })), 'c');
  assert.equal(found('검 토', a, b), null, '이름은 빈칸까지 같아야 한다');
  assert.equal(found(' 검토 ', a, b), 'b');
  assert.equal(found('Claude 3', a, b), null);
  assert.equal(found('Claude 2', a, b), null);
  assert.equal(found('Claude 2', a, { ...b, here: true }), 'b');
  assert.equal(found('Claude 2', { ...a, here: true }, { ...b, here: true }), null);
  // 이름이 여럿이라 정하지 못했으면 제목으로 넘어가지 않는다
  assert.equal(found('Claude 2', a, b, chat('d', { title: 'Claude 2 비교' })), null);
});

test('제목과 작업의 이름: 빈칸과 대소문자를 보지 않고 든 것이 하나일 때만이다. 한 글자와 앱의 이름으로는 찾지 않는다', () => {
  const a = chat('a', { title: '홍보 계획 Draft', work: '블로그' });
  const b = chat('b', { title: '홍보할 곳', work: '사이트', here: true });
  assert.equal(found('계획 draft', a, b), 'a');
  assert.equal(found('홍보계획', a, b), 'a');
  assert.equal(found('사이트', a, b), 'b');
  assert.equal(found('홍보', a, b), null, '여럿이면 이 작업의 것이라도 정하지 않는다');
  assert.equal(found('영상', a, b), null);
  assert.equal(found('곳', a, b), null);
  assert.equal(found('Codex', chat('c', { names: ['Codex'], title: 'Codex 설정' })), null);
  // 제목에 맞는 것이 있으면 작업의 이름은 보지 않는다
  assert.equal(found('홍보', a, chat('w', { title: '배포', work: '홍보할 곳' })), 'a');
  assert.equal(found('홍보', chat('w', { title: '배포', work: '홍보할 곳' })), 'w');
  // 끝의 "대화" 는 말 그대로 맞는 것이 없을 때만 뺀다
  assert.equal(found('홍보 계획 대화', a, b), 'a');
  assert.equal(found('홍보 대화', a, chat('t', { title: '홍보 대화 정리' })), 't');
  assert.equal(found('대화', a, b), null);
  // 이름이 먼저다
  assert.equal(found('홍보', a, chat('n', { names: ['홍보'] })), 'n');
});

test('앱의 이름만 불렀을 때의 차례: 이 작업을 쓰는 것, 그다음 나중에 쓴 것이다', () => {
  const open = [chat('old', { lastAt: 1 }), chat('new', { lastAt: 9 }), chat('here', { here: true }), chat('claude', { app: 'Claude Code', here: true, lastAt: 99 })];
  assert.deepEqual(appChats('Codex', open).map((c) => c.chat), ['here', 'new', 'old']);
});
