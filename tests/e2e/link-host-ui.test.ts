// 외부 연결 화면의 버튼이 갈 곳(032 31.2절 1번, 31.6절). [결제 화면 열기], 승인의 [열기], 표현과 보고의 링크 옆에 그 주소의 호스트를
// 글로 적는다. 실제 host.js 의 그리는 함수를 vm 으로 돌리고 DOM 대신 만든 노드를 들여다본다. 호스트는 글 노드(문자열 자식)로 들어간다.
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

/** DOM 대신 쓰는 노드. h 가 만든 것을 그대로 남긴다. innerHTML 은 없다. */
interface FakeNode {
  tag: string;
  props: Record<string, unknown>;
  children: Array<FakeNode | string>;
}

const env = vm.createContext({
  ...koreanHost(),
  URL,
  PAYMENT_TEXT: () => ({ credits_exhausted: '크레딧을 다 씀' }),
  when: (iso: string) => iso,
  h: (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): FakeNode => ({
    tag,
    props: props ?? {},
    children: (children.flat(Infinity) as Array<FakeNode | string | null | undefined | false>).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'object' ? c : String(c))),
  }),
});
vm.runInContext(`${slice('/** http(s) 주소만 링크로 연다', '/** 실행 기록이 없는 호출(설명 읽기, 관찰)의 마지막 안내')}\nthis.api = { webLink, paymentView, approvalView, hostOf };`, env);
const api = (env as unknown as { api: Record<string, (...a: unknown[]) => unknown> }).api;

/** 노드 안에서 data-host 가 붙은 노드들. */
function hosts(node: unknown): FakeNode[] {
  const out: FakeNode[] = [];
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    const f = n as FakeNode;
    if ('data-host' in f.props) out.push(f);
    f.children.forEach(walk);
  };
  walk(node);
  return out;
}

test('외부 연결 화면: 승인의 [열기] 옆에 승인 화면의 호스트를 글로 적는다', () => {
  const view = api.approvalView({ connection: 'vendor', since: '2026-11-17T00:00:00Z', url: 'https://login.vendor.example.test:8443/authorize?client_id=x&state=y' });
  const shown = hosts(view);
  assert.equal(shown.length, 1);
  assert.deepEqual(shown[0].children, ['(login.vendor.example.test:8443)'], '호스트는 글 노드 하나다');
  assert.equal(hosts(api.approvalView({ connection: 'vendor', since: 'x' })).length, 0, '주소가 없으면 적지 않는다');
  assert.equal(hosts(api.approvalView({ connection: 'vendor', since: 'x', url: 'http://evil.example.test/authorize' })).length, 0, '열지 않는 주소는 적지 않는다');
});

test('외부 연결 화면: [결제 화면 열기] 옆에 결제 화면의 호스트를 적는다. https 가 아니면 버튼도 호스트도 없다', () => {
  const shown = hosts(api.paymentView({ reason: 'credits_exhausted', url: 'https://pay.vendor.example.test/top-up?account=a1' }));
  assert.deepEqual(shown.map((n) => n.children), [['(pay.vendor.example.test)']]);
  assert.equal(hosts(api.paymentView({ reason: 'credits_exhausted', url: 'http://pay.vendor.example.test/' })).length, 0);
  assert.equal(hosts(api.paymentView({ reason: 'credits_exhausted' })).length, 0);
});

test('외부 연결 화면: 표현과 보고의 링크 옆에 그 주소의 호스트를 적는다. http(s) 가 아닌 주소는 링크도 호스트도 없다', () => {
  const rep = api.webLink('https://files.vendor.example.test/r/1', '열기');
  assert.deepEqual(hosts(rep).map((n) => n.children), [['(files.vendor.example.test)']]);
  const report = api.webLink('https://xn--e1afmkfd.example.test/c/1');
  assert.deepEqual(hosts(report).map((n) => n.children), [['(xn--e1afmkfd.example.test)']]);
  const bad = api.webLink('javascript:alert(1)', '열기') as FakeNode;
  assert.equal(bad.tag, 'span');
  assert.equal(hosts(bad).length, 0);
  assert.equal(api.hostOf('not a url'), null);
});
