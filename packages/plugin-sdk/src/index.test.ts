import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, checkOperationRequest } from '@aic/protocol';
import { orderBetween, sortKey, boundAfterOrder, parseMarks, formatMarks, mapFields, isExchangeShape, EXCHANGE_SHAPES, type Segment } from './index.ts';

// 어떤 새 id 를 붙여도 사이에 드는지 본다. 긴 id, 앞이 같은 id, 작은 글자와 큰 글자를 모두 넣는다.
const IDS = ['s1', 's9', 's99', 's100', 'f1', 'l1', 'mp1', 'A1', 'z9', 'a0', '0a', 'ZZ9', 'zzzzzz999'];

function assertSafe(L: string | undefined, U: string | undefined, P: string) {
  assert.ok(!P.endsWith(' '), `공백으로 끝남: ${JSON.stringify(P)}`);
  assert.ok(P.length > 0);
  for (const id of IDS) {
    const k = sortKey(P, id);
    if (L !== undefined) assert.ok(L < k, `${JSON.stringify(L)} < ${JSON.stringify(k)}`);
    if (U !== undefined) assert.ok(k < U, `${JSON.stringify(k)} < ${JSON.stringify(U)}`);
  }
}

test('protocol: canonicalJson 은 키 순서와 상관없이 같다', () => {
  assert.equal(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] }), canonicalJson({ a: [{ c: 2, d: 1 }], b: 1 }));
  assert.notEqual(canonicalJson({ a: 1 }), canonicalJson({ a: 2 }));
  assert.equal(canonicalJson({ a: undefined, b: null }), '{"b":null}');
});

test('protocol: 형식 검사가 잘못된 요청을 거른다', () => {
  const ok = { requestId: 'r', base: 'h1', steps: [{ op: 'node.add' }] };
  assert.equal(checkOperationRequest(ok), null);
  assert.ok(checkOperationRequest({ ...ok, requestId: '' }));
  assert.ok(checkOperationRequest({ ...ok, base: '17' }));
  // 조작 없는 요청은 합치기만 하는 요청이다(032 26절). 원인을 남기는 칸과는 함께 받지 않는다
  assert.equal(checkOperationRequest({ ...ok, steps: [] }), null, '합치기만 하는 요청');
  assert.ok(checkOperationRequest({ ...ok, steps: [], humanWords: '합쳐' }), '합치기만 하는 요청에 사람의 말');
  assert.equal(checkOperationRequest({ ...ok, steps: [], resolves: ['c1'] }), null);
  assert.ok(checkOperationRequest({ ...ok, steps: [{ op: 'x', as: '마을' }] }));
  assert.ok(checkOperationRequest({ ...ok, steps: [{ op: 'x', as: '$~1' }] }), '플러그인 몫의 임시 이름');
  assert.ok(checkOperationRequest({ ...ok, steps: [{ op: 'x', input: [] }] }));
});

test('orderBetween: 문서의 예', () => {
  assertSafe('a0 s5', 'a0 s6', orderBetween('a0 s5', 'a0 s6'));
  assertSafe('a0 s5', 'a0 s50', orderBetween('a0 s5', 'a0 s50'));
  assertSafe('a0 s5', 'a0 s5V s6', orderBetween('a0 s5', 'a0 s5V s6'));
  assert.equal(orderBetween(), 'V');
  assertSafe(undefined, 'a0 s5', orderBetween(undefined, 'a0 s5'));
  assertSafe('a0 s5', undefined, orderBetween('a0 s5', undefined));
  // 접두사와 공백이 이어지는 경우, 작은 글자로 시작하는 경우
  assertSafe('a0 s5', 'a0 s5 V s6', orderBetween('a0 s5', 'a0 s5 V s6'));
  assertSafe('a0 s5', 'a0 s5 0x s6', orderBetween('a0 s5', 'a0 s5 0x s6'));
  assertSafe(undefined, '0 s5', orderBetween(undefined, '0 s5'));
  assertSafe(undefined, '00 s5', orderBetween(undefined, '00 s5'));
  assertSafe('a0 s5', 'a00 s6', orderBetween('a0 s5', 'a00 s6'));
  assertSafe('z s9', undefined, orderBetween('z s9', undefined));
});

test('orderBetween: 임시 이름의 이웃은 경계로 다룬다', () => {
  const P = orderBetween(boundAfterOrder('aV'), 'b s1');
  for (const id of IDS) assert.ok(sortKey('aV', id) < sortKey(P, 's1'), `aV ${id} 뒤여야 한다`);
  assertSafe(undefined, 'b s1', P);
});

test('orderBetween: 무작위 경계 쌍과 경계 없는 경우', () => {
  let seed = 12345;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const chars = '0Vaz19AZ';
  const word = (max: number) => {
    const n = 1 + rnd(max);
    let s = '';
    for (let i = 0; i < n; i += 1) s += chars[rnd(chars.length)];
    return s;
  };
  const orderValue = () => {
    let s = word(3);
    if (rnd(4) === 0) s += ` ${word(3)}`;
    return s;
  };
  const key = () => sortKey(orderValue(), `${'sflmn'[rnd(5)]}${1 + rnd(120)}`);
  for (let i = 0; i < 20000; i += 1) {
    const a = key();
    const b = key();
    if (a === b) continue;
    const [L, U] = a < b ? [a, b] : [b, a];
    if (U === `${L}`) continue;
    assertSafe(L, U, orderBetween(L, U));
    assertSafe(L, undefined, orderBetween(L, undefined));
    assertSafe(undefined, U, orderBetween(undefined, U));
  }
});

test('orderBetween: 연속 삽입에도 키가 지나치게 길어지지 않는다', () => {
  const lengths: Record<string, number> = {};
  // 맨 뒤에 잇달아
  let last = sortKey(orderBetween(), 's1');
  let order = '';
  for (let i = 2; i <= 1000; i += 1) {
    order = orderBetween(last, undefined);
    last = sortKey(order, `s${i}`);
  }
  lengths.append = order.length;
  // 맨 앞에 잇달아
  let first = sortKey(orderBetween(), 's1');
  for (let i = 2; i <= 1000; i += 1) {
    order = orderBetween(undefined, first);
    assertSafe(undefined, first, order);
    first = sortKey(order, `s${i}`);
  }
  lengths.prepend = order.length;
  // 같은 틈에 잇달아
  const left = sortKey('a', 's1');
  let right = sortKey('b', 's2');
  for (let i = 3; i <= 1000; i += 1) {
    order = orderBetween(left, right);
    assertSafe(left, right, order);
    right = sortKey(order, `s${i}`);
  }
  lengths.sameGap = order.length;
  console.log('순서 값 길이, 1000번 삽입:', lengths);
  assert.ok(lengths.append < 40, `뒤: ${lengths.append}`);
  assert.ok(lengths.sameGap < 400, `같은 틈: ${lengths.sameGap}`);
  assert.ok(lengths.prepend < 1100, `앞: ${lengths.prepend}`);
});

test('parseMarks 와 formatMarks 를 오가도 내용이 같다', () => {
  const text = '스무 살 봄, [철수](n1)는 [서울역]($역)에서 [그](n3)를 다시 만났다 [장면 9](s1) 끝 [표시 아님] (n1)';
  const parsed = parseMarks(text);
  assert.deepEqual(parsed[1], { mark: { id: 'n1', text: '철수' } });
  assert.deepEqual(parsed[3], { mark: { id: '$역', text: '서울역' } });
  const segs: Segment[] = parsed.map((p) => {
    if (typeof p === 'string') return p;
    if (p.mark.id === 's1') return { row: 's1' };
    return p.mark.text === '그' ? { node: p.mark.id, text: '그' } : { node: p.mark.id };
  });
  const names = {
    node: (id: string) => (id === 'n1' ? '철수' : id === '$역' ? '서울역' : '영희'),
    row: () => '장면 9',
  };
  assert.equal(formatMarks(segs, names), text);
});

test('데이터 넘기기: mapFields 는 drop 의 칸을 빼고 map 대로 이름을 바꾸며 뼈대 칸(id, children, from, to)은 그대로 둔다', () => {
  const item = { id: 'n1', name: 'Risks', color: 'red', side: 'left', children: [{ id: 'n2' }] };
  const out = mapFields(item, { map: { name: 'title', id: 'other', side: 'children' }, drop: ['color', 'id'] });
  assert.deepEqual(out, { id: 'n1', title: 'Risks', side: 'left', children: [{ id: 'n2' }] });
  assert.deepEqual(item.name, 'Risks', '받은 항목은 고치지 않는다');
  assert.deepEqual(mapFields({ id: 'e', from: 'a', to: 'b', label: 'x' }), { id: 'e', from: 'a', to: 'b', label: 'x' });
  assert.deepEqual(EXCHANGE_SHAPES, ['tree', 'table', 'graph', 'list', 'file']);
  assert.equal(isExchangeShape('graph'), true);
  assert.equal(isExchangeShape('blob'), false);
});
