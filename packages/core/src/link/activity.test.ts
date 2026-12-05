// 외부 연결이 바깥 도구와 주고받는 동안의 알림(external-links.md 11절 6번, rawdev 2026-12-05). 바깥에 처음 닿을 때 시작을, 끝나면 성공 여부와
// 함께 끝을 알리는지, 겹친 호출과 안에 든 호출, 작업에 묶인 호출과 아닌 호출을 가르는지 본다. Links 와 코어 HTTP 서버를 거친 것은
// tests/e2e/link-activity.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LinkActivity, UNKNOWN_CONNECTION, type LinkActivityEvent } from './activity.ts';

/** 알림을 모으는 추적기. 시계는 부를 때마다 1초씩 간다. */
function tracker(): { a: LinkActivity; seen: { document: string | null; event: LinkActivityEvent }[] } {
  let now = Date.parse('2026-12-05T00:00:00.000Z');
  const a = new LinkActivity(() => (now += 1000));
  const seen: { document: string | null; event: LinkActivityEvent }[] = [];
  a.onEvent = (document, event) => seen.push({ document, event });
  a.names = (connection) => ({ title: `${connection} 제목`, plugin: connection === 'linear' ? 'Linear 보드' : null });
  return { a, seen };
}

test('activity: 바깥에 닿은 호출은 시작과 끝을 알리고, 끝에는 성공 여부가 있다', async () => {
  const { a, seen } = tracker();
  const out = await a.within({ document: 'doc1', by: 'ai' }, () =>
    a.track('linear', 'send', async () => {
      a.touch();
      a.touch(); // 두 번 닿아도 시작은 한 번이다
      return 'done';
    }, (r) => r === 'done'),
  );
  assert.equal(out, 'done');
  assert.equal(seen.length, 2);
  const [start, end] = seen.map((s) => s.event);
  assert.deepEqual(seen.map((s) => s.document), ['doc1', 'doc1']);
  assert.equal(start.phase, 'start');
  assert.equal(start.ok, null);
  assert.equal(end.phase, 'end');
  assert.equal(end.ok, true);
  assert.equal(start.call, end.call, '시작과 끝은 같은 호출 번호다');
  for (const e of [start, end]) {
    assert.equal(e.connection, 'linear');
    assert.equal(e.title, 'linear 제목');
    assert.equal(e.plugin, 'Linear 보드');
    assert.equal(e.action, 'send');
    assert.equal(e.by, 'ai');
  }
  assert.ok(start.at < end.at, '시작한 때가 끝난 때보다 앞이다');
  // 알림에는 정해진 칸만 있다
  assert.deepEqual(Object.keys(end).sort(), ['action', 'at', 'by', 'call', 'connection', 'ok', 'phase', 'plugin', 'title']);
});

test('activity: 바깥에 닿지 않고 끝난 호출(기다리는 승인으로 바로 거절)은 알리지 않는다', async () => {
  const { a, seen } = tracker();
  await a.track('linear', 'send', async () => 'refused', () => false);
  await assert.rejects(a.track('linear', 'send', async () => { throw new Error('before network'); }, () => true));
  assert.equal(seen.length, 0);
  assert.deepEqual(a.view('doc1'), { running: [], last: [] });
});

test('activity: 응답이 오류이거나 던지면 끝의 ok 는 false 이고, 던진 것은 그대로 올라간다', async () => {
  const { a, seen } = tracker();
  await a.track('linear', 'send', async () => { a.touch(); return { isError: true }; }, (r) => r.isError !== true);
  await assert.rejects(a.track('linear', 'observe', async () => { a.touch(); throw new Error('boom'); }, () => true), /boom/);
  // ok 를 가리는 함수가 던져도 실패로 본다
  await a.track('linear', 'update', async () => { a.touch(); return 1; }, () => { throw new Error('bad'); });
  const ends = seen.filter((s) => s.event.phase === 'end').map((s) => [s.event.action, s.event.ok]);
  assert.deepEqual(ends, [['send', false], ['observe', false], ['update', false]]);
});

test('activity: 겹친 호출은 따로 시작하고 따로 끝나며, 지금 상태는 끝나지 않은 것과 연결마다 마지막 끝을 준다', async () => {
  const { a, seen } = tracker();
  let releaseA!: () => void;
  let releaseB!: () => void;
  const first = a.within({ document: 'doc1', by: 'ai' }, () =>
    a.track('linear', 'send', async () => { a.touch(); await new Promise<void>((r) => (releaseA = r)); return true; }, (r) => r),
  );
  const second = a.within({ document: 'doc1', by: 'person' }, () =>
    a.track('linear', 'observe', async () => { a.touch(); await new Promise<void>((r) => (releaseB = r)); return true; }, (r) => r),
  );
  await new Promise((r) => setImmediate(r));
  const both = a.view('doc1');
  assert.equal(both.running.length, 2, '둘이 함께 주고받는 중이다');
  assert.notEqual(both.running[0].call, both.running[1].call);
  releaseA();
  await first;
  const one = a.view('doc1');
  assert.equal(one.running.length, 1, '하나가 끝나도 다른 하나는 아직 주고받는 중이다');
  assert.equal(one.running[0].action, 'observe');
  assert.equal(one.last.length, 1);
  assert.equal(one.last[0].action, 'send');
  releaseB();
  await second;
  const none = a.view('doc1');
  assert.equal(none.running.length, 0);
  assert.equal(none.last.length, 1, '연결마다 마지막 끝 하나다');
  assert.equal(none.last[0].action, 'observe');
  assert.equal(none.last[0].by, 'person');
  assert.deepEqual(seen.map((s) => s.event.phase), ['start', 'start', 'end', 'end']);
});

test('activity: 호출 안에서 다시 부른 호출과 OAuth 요청은 따로 알리지 않고 바깥 호출에 든다', async () => {
  const { a, seen } = tracker();
  await a.track('linear', 'send', async () => {
    assert.equal(a.inCall(), true);
    await a.request(async () => ({ status: 200 }), (r) => r.status < 400); // 토큰 다시 받기
    await a.track('linear', 'login', async () => { a.touch(); return true; }, (r) => r);
    return true;
  }, (r) => r);
  assert.equal(a.inCall(), false);
  assert.deepEqual(seen.map((s) => [s.event.phase, s.event.action]), [['start', 'send'], ['end', 'send']]);
});

test('activity: 호출 밖의 OAuth 요청은 그 요청 하나를 로그인으로 알리고, 연결을 모르면 (unknown) 으로 적는다', async () => {
  const { a, seen } = tracker();
  await a.within({ document: null, by: 'person' }, () =>
    a.forConnection('linear', () => a.request(async () => ({ status: 401 }), (r) => r.status < 400)),
  );
  await a.request(async () => ({ status: 200 }), (r) => r.status < 400);
  const ends = seen.filter((s) => s.event.phase === 'end').map((s) => s.event);
  assert.deepEqual(ends.map((e) => [e.connection, e.action, e.ok, e.by]), [['linear', 'login', false, 'person'], [UNKNOWN_CONNECTION, 'login', true, null]]);
  assert.deepEqual(seen.map((s) => s.document), [null, null, null, null], '작업에 묶이지 않은 호출이다');
});

test('activity: 지금 상태는 그 작업의 호출과 작업에 묶이지 않은 호출만 준다', async () => {
  const { a } = tracker();
  await a.within({ document: 'doc1', by: 'ai' }, () => a.track('one', 'send', async () => { a.touch(); return true; }, (r) => r));
  await a.within({ document: 'doc2', by: 'ai' }, () => a.track('two', 'send', async () => { a.touch(); return true; }, (r) => r));
  await a.within({ document: null, by: 'person' }, () => a.track('three', 'login', async () => { a.touch(); return true; }, (r) => r));
  assert.deepEqual(a.view('doc1').last.map((e) => e.connection).sort(), ['one', 'three']);
  assert.deepEqual(a.view('doc2').last.map((e) => e.connection).sort(), ['three', 'two']);
  // 같은 연결을 두 작업이 썼으면 그 작업 것과 묶이지 않은 것 중 늦은 것이다
  await a.within({ document: 'doc2', by: 'ai' }, () => a.track('one', 'observe', async () => { a.touch(); return true; }, (r) => r));
  assert.equal(a.view('doc1').last.find((e) => e.connection === 'one')?.action, 'send', '다른 작업의 호출은 보이지 않는다');
  assert.equal(a.view('doc2').last.find((e) => e.connection === 'one')?.action, 'observe');
});

test('activity: 알림을 보내다 던지거나 이름을 읽다 던져도 호출은 그대로 간다', async () => {
  const a = new LinkActivity();
  a.onEvent = () => { throw new Error('screen gone'); };
  a.names = () => { throw new Error('file broken'); };
  const out = await a.track('linear', 'send', async () => { a.touch(); return 7; }, () => true);
  assert.equal(out, 7);
  const seen: LinkActivityEvent[] = [];
  a.onEvent = (_d, e) => seen.push(e);
  await a.track('linear', 'send', async () => { a.touch(); return 7; }, () => true);
  assert.equal(seen[0].title, null);
  assert.equal(seen[0].plugin, null);
});
