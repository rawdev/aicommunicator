// 외부 연결 화면의 2026-11-17 정책 칸(032 31.10절). 비용의 "확인 전" 과 설명 번호, AIC 가 유료나 모름으로 인식한 호출의 횟수와 한도,
// 한도에 닿아 막은 보내기와 응답 크기 한도의 안내. 실제 host.js 의 그리는 함수를 vm 으로 돌리고 DOM 대신 만든 노드를 들여다본다. 글은
// 글 노드(문자열 자식)로만 들어간다.
import { koreanHost } from './host-lang.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');

function slice(from: string, to: string): string {
  const a = host.indexOf(from);
  const b = host.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return host.slice(a, b);
}

interface FakeNode {
  tag: string;
  props: Record<string, unknown>;
  children: Array<FakeNode | string>;
}

const env = vm.createContext({
  ...koreanHost(),
  URL,
  PAYMENT_TEXT: () => ({}),
  COST_TEXT: () => ({ free: '무료', paid: '유료', unknown: '모름' }),
  when: (iso: string) => iso,
  h: (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): FakeNode => ({
    tag,
    props: props ?? {},
    children: (children.flat(Infinity) as Array<FakeNode | string | null | undefined | false>).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'object' ? c : String(c))),
  }),
});
vm.runInContext(`${slice('/** http(s) 주소만 링크로 연다', 'function showLinkScreen')}\nthis.api = { noticeView, costsView, paidCallsView };`, env);
const api = (env as unknown as { api: Record<string, (...a: unknown[]) => FakeNode | null> }).api;

/** 노드 안의 글을 모두 이어 붙인다. 글은 문자열 자식으로만 있다. */
function text(n: FakeNode | string | null): string {
  if (n === null) return '';
  if (typeof n === 'string') return n;
  return n.children.map(text).join('');
}

test('외부 연결 화면: 비용 줄은 설명 번호를 함께 적고, 다른 연결에서 읽은 설명이면 옛 비용 대신 "확인 전" 이다', () => {
  const now = api.costsView({ costs: { send: 'paid', update: 'free' }, costsUnchecked: false }, { id: 'ld3' })!;
  assert.equal(text(now), '비용: 보내기 유료, 갱신 무료(설명 ld3)');
  const stale = api.costsView({ costs: null, costsUnchecked: true }, { id: 'ld1' })!;
  assert.equal(stale.props['data-costs'], 'unchecked');
  assert.match(text(stale), /^비용: 확인 전\. 지금 연결과 다른 연결에서 읽은 설명이라/);
  assert.equal(api.costsView({ costs: null, costsUnchecked: false }, null), null, '설명이 없으면 줄이 없다');
});

test('외부 연결 화면: AIC 가 유료나 모름으로 인식한 호출의 횟수와 한도를 보이고, 청구가 아니라고 적는다', () => {
  const view = api.paidCallsView({ lastHour: 2, limit: 20, total: 7 })!;
  assert.equal(view.props['data-paid-calls'], '');
  assert.equal(text(view), 'AIC 가 유료나 모름으로 인식한 호출: 지난 1시간 2번(한도 20번), 전체 7번. 도구가 밝힌 조건으로 AIC 가 계산한 횟수이며 실제 청구가 아닙니다');
  assert.equal(api.paidCallsView(null), null, '연결 정의가 없으면 줄이 없다');
});

test('외부 연결 화면: 한도에 닿아 막은 보내기와 갱신, 크기 한도를 넘은 응답을 안내한다. 거절의 조사는 호출 이름에 맞춘다', () => {
  const limit = api.noticeView({ call: 'update', at: 'T', code: null, paidLimit: { lastHour: 20, limit: 20 } })!;
  assert.equal(limit.props['data-paid-limit'], '');
  assert.match(text(limit), /^갱신 요청을 AIC 가 보내지 않았습니다\. 비용이 유료나 모름인 호출이 지난 1시간에 20번이라 한도 20번에 닿았습니다\. T/);
  assert.match(text(limit), /paidCallsPerHour 로 바꿉니다/);
  assert.match(text(api.noticeView({ call: 'observe', at: 'T', code: 'RATE_LIMITED' })), /^관찰을 제조사가 거절했습니다\(RATE_LIMITED\)/);
  assert.match(text(api.noticeView({ call: 'describe', at: 'T', code: 'RATE_LIMITED' })), /^설명 읽기를 제조사가 거절했습니다/);
  const large = api.noticeView({ call: 'describe', at: 'T', code: null, tooLarge: true, connectionText: '응답이 크기 한도 4MB 를 넘어 읽기를 멈췄다' })!;
  assert.match(text(large), /^설명 읽기의 응답이 크기 한도를 넘어 읽기를 멈췄습니다\. T/);
  assert.match(text(large), /연결의 글\(AI 에게는 보이지 않음\): 응답이 크기 한도 4MB/);
  assert.match(text(api.noticeView({ call: 'observe', at: 'T', code: null, connectionText: 'ECONNREFUSED' })), /^관찰에서 연결하지 못했습니다/);
});
