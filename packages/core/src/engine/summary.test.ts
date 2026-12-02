// 한 요청의 단계 요약 잇기(스토리 0.3.0 손 실험: 빈칸만으로 이으면 어디서 끊기는지 알 수 없었다).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinSummaries } from './engine.ts';
import { GUIDE } from '../mcp/mcp.ts';
import { lineSummary, SUMMARY_LINE_MAX } from '../reads/reads.ts';

test('목록 한 줄의 요약은 300자에서 자르고 전체를 읽을 곳을 적는다. 짧은 요약은 그대로다(스토리 소설 한 편 실험)', () => {
  assert.equal(lineSummary('짧은 요약', 'h3'), '짧은 요약');
  const long = '가'.repeat(SUMMARY_LINE_MAX + 50);
  const cut = lineSummary(long, 'h7');
  assert.ok(cut.startsWith('가'.repeat(SUMMARY_LINE_MAX) + ' ...'));
  assert.ok(!cut.startsWith('가'.repeat(SUMMARY_LINE_MAX + 1)));
  assert.match(cut, /read_history, putting h7 in at/);
  // 코드 포인트로 자른다. 이모지의 반쪽을 남기지 않는다.
  assert.ok(!lineSummary('🌙'.repeat(SUMMARY_LINE_MAX + 1), 'h1').includes('�'));
});

test('안내: 여러 구간은 한 번에 만들고, 결과물은 read_artifact 로 다시 읽으며, unconfirmed 와 human_words 의 뜻을 적는다(스토리 소설 한 편 실험)', () => {
  assert.match(GUIDE, /at once by giving them as a list in begin_generation's scope/);
  assert.match(GUIDE, /Read an output you made again with read_artifact/);
  assert.match(GUIDE, /unconfirmed: true in a generation response means the output was based on changes not yet in the shared history/);
  assert.match(GUIDE, /Write them only on the request they caused, and do not repeat them on the next request/);
});

test('단계 요약은 마침표로 나뉘고, 이미 문장 부호로 끝난 요약과 요약 하나는 그대로다', () => {
  assert.equal(joinSummaries(['달력 만듦: 제국력', '세계선 만듦: 제국, 달력 제국력']), '달력 만듦: 제국력. 세계선 만듦: 제국, 달력 제국력');
  assert.equal(joinSummaries(['한 문장.', '둘째.']), '한 문장. 둘째.');
  assert.equal(joinSummaries(['하나']), '하나');
  assert.equal(joinSummaries(['하나', '', '  ']), '하나');
  assert.equal(joinSummaries([]), '');
});
