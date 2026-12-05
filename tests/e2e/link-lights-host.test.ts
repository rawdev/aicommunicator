// 위쪽 줄의 외부 연결 표시(external-links.md 11절 6번, rawdev 2026-12-05)를 그리는 host.js 조각을 vm 으로 돌린다. DOM 대신 만든 요소와 시계를
// 넣고, 등이 주고받는 동안과 마지막 끝 뒤 linkLightHoldMs 동안 녹색(data-talking true)이고 그 뒤 검은색인지, 겹친 호출, 늦게 온 시작, 이름의
// 차례, 설명(title)과 aria-label 의 글, 알림에 다른 칸이 섞여 와도 설명에 넣지 않는지, 누르면 그 연결의 외부 연결 화면을 보기로 여는지 본다.
// 실제 브라우저와 코어로 보는 것은 tests/browser/link-lights.check.mjs 다.
import { koreanHost } from './host-lang.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');

function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

/** DOM 요소 대신. innerHTML 은 없다. 글은 textContent 와 속성으로만 들어간다. */
class FakeEl {
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  hidden = false;
  title = '';
  textContent = '';
  listeners: Record<string, () => void> = {};
  constructor(readonly tag: string) {}
  get firstChild(): FakeEl {
    return this.children[0];
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = String(v);
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())] = String(v);
  }
  getAttribute(k: string): string | null {
    return this.attrs[k] ?? null;
  }
  append(...c: FakeEl[]) {
    for (const x of c) {
      x.parent = this;
      this.children.push(x);
    }
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
}

interface Lights {
  onLinkActivity: (raw: string) => void;
  refreshLinkLights: (reset?: boolean) => Promise<void>;
  setHold: (ms: number) => void;
}

/** 조각을 새로 돌린다. 시계와 타이머는 시험이 움직인다. */
function hostLights(o: { api?: (path: string) => Promise<unknown> } = {}) {
  const clock = { now: Date.parse('2026-12-05T01:00:00.000Z') };
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let timerId = 0;
  const box = new FakeEl('span');
  box.hidden = true;
  const opened: string[] = [];
  const asked: string[] = [];
  const env = vm.createContext({
    ...koreanHost(),
    document: { getElementById: (id: string) => (id === 'linkLights' ? box : null) },
    h: (tag: string, props: Record<string, unknown> | null, ...children: FakeEl[]) => {
      const n = new FakeEl(tag);
      for (const [k, v] of Object.entries(props ?? {})) {
        if (k === 'on') Object.assign(n.listeners, v);
        else n.setAttribute(k, String(v));
      }
      n.append(...children);
      return n;
    },
    whenText: (iso: string) => `때 ${iso}`,
    api: async (path: string) => {
      asked.push(path);
      return o.api ? o.api(path) : { ok: true, lights: [], instances: {} };
    },
    openView: (id: string) => opened.push(id),
    Date: { now: () => clock.now, parse: Date.parse },
    setTimeout: (fn: () => void, ms: number) => {
      timers.push({ at: clock.now + ms, fn, id: (timerId += 1) });
      return timerId;
    },
    clearTimeout: (id: number) => {
      const i = timers.findIndex((x) => x.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    documentId: 'd1',
    homeEl: { hidden: true },
    shownInstance: null,
  });
  vm.runInContext(
    `${slice("const linkLightsEl = document.getElementById('linkLights');", '\n/**\n * AI 가 답하러 올지를 사람의 말로 고른다')}\nthis.lights = { onLinkActivity, refreshLinkLights, setHold: (ms) => { linkLightHoldMs = ms; } };`,
    env,
  );
  const lights = (env as unknown as { lights: Lights }).lights;
  /** 시계를 ms 만큼 옮기고 그 사이에 닿은 타이머를 부른다. */
  const advance = (ms: number) => {
    const end = clock.now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      clock.now = next.at;
      next.fn();
    }
    clock.now = end;
  };
  const el = (connection: string) => box.children.find((c) => c.dataset.linkLight === connection) ?? null;
  const event = (call: string, phase: 'start' | 'end', more: Record<string, unknown> = {}) =>
    lights.onLinkActivity(JSON.stringify({ call, phase, connection: 'vendor-x', title: '기록 도구', plugin: null, action: 'send', by: 'ai', ok: phase === 'end' ? true : null, at: new Date(clock.now).toISOString(), ...more }));
  return { env: env as unknown as Record<string, unknown>, lights, box, el, event, advance, clock, opened, asked };
}

test('외부 연결 표시(화면): 시작을 받으면 녹색, 끝난 뒤 linkLightHoldMs 동안 녹색이고 그 뒤 검은색이다. aria-label 은 주고받는 중과 쉬는 중이다', () => {
  const t = hostLights();
  assert.equal(t.box.hidden, true, '주고받은 적이 없으면 숨긴다');
  t.event('lc1', 'start');
  const e = t.el('vendor-x')!;
  assert.equal(t.box.hidden, false);
  assert.equal(e.dataset.talking, 'true');
  assert.equal(e.firstChild.textContent, '기록 도구', '플러그인이 없으면 연결의 title 이다');
  assert.equal(e.getAttribute('aria-label'), '기록 도구: 바깥 도구와 주고받는 중');
  assert.equal(e.children[1].getAttribute('aria-hidden'), 'true', '등은 읽지 않는다. 상태는 aria-label 에 있다');
  assert.match(e.title, /지금 바깥 도구와 주고받는 중입니다/);
  t.advance(60_000);
  assert.equal(e.dataset.talking, 'true', '끝을 받기 전에는 얼마가 지나도 녹색이다');
  t.event('lc1', 'end');
  t.advance(9_900);
  assert.equal(e.dataset.talking, 'true', '끝난 뒤 10초 동안은 녹색이다');
  t.advance(200);
  assert.equal(e.dataset.talking, 'false', '10초가 지나면 타이머가 다시 그려 검은색이다');
  assert.equal(e.getAttribute('aria-label'), '기록 도구: 쉬는 중');
  assert.equal(t.el('vendor-x'), e, '있는 버튼을 그대로 두고 속성만 바꾼다(설명이 사라지지 않게)');
});

test('외부 연결 표시(화면): 겹친 호출은 마지막 끝부터 시간을 재고, 끝을 받은 호출의 늦은 시작은 녹색으로 되살리지 않는다. 시험은 시간을 줄인다', () => {
  const t = hostLights();
  t.lights.setHold(1500);
  t.event('a', 'start');
  t.event('b', 'start');
  t.event('a', 'end');
  t.advance(5_000);
  const e = t.el('vendor-x')!;
  assert.equal(e.dataset.talking, 'true', 'b 가 아직 주고받는 중이다');
  t.event('b', 'end');
  t.advance(1_400);
  assert.equal(e.dataset.talking, 'true');
  t.advance(200);
  assert.equal(e.dataset.talking, 'false');
  t.event('b', 'start');
  assert.equal(e.dataset.talking, 'false', '끝을 받은 호출의 늦은 시작');
});

test('외부 연결 표시(화면): 설명에는 이름, 연결 이름과 title, 마지막 때, 하는 일, 시작한 쪽, 결과만 있다. 실패해도 색은 같다. 알림에 섞여 온 다른 칸은 넣지 않는다', () => {
  const t = hostLights();
  t.event('lc1', 'start', { action: 'observe', by: 'person' });
  t.event('lc1', 'end', { action: 'observe', by: 'person', ok: false, url: 'https://vendor.example.test/mcp?token=URL-SECRET-1', message: 'VENDOR-TEXT-6', command: 'CMD-SECRET-7' });
  const e = t.el('vendor-x')!;
  assert.equal(e.dataset.talking, 'true', '실패해도 녹색이다');
  assert.deepEqual(e.title.split('\n'), ['기록 도구', '연결: vendor-x (기록 도구)', `마지막으로 주고받은 때: 때 ${new Date(t.clock.now).toISOString()}`, '하는 일: 관찰', '시작한 쪽: 사람', '결과: 실패']);
  for (const s of ['URL-SECRET-1', 'VENDOR-TEXT-6', 'CMD-SECRET-7', 'https']) assert.ok(!(e.title + JSON.stringify(e.attrs) + e.firstChild.textContent).includes(s), s);
  // 이름의 차례: 플러그인, title, 연결 이름. 연결 이름과 title 이 같으면 괄호를 두지 않는다
  t.lights.onLinkActivity(JSON.stringify({ call: 'p1', phase: 'start', connection: 'plain', title: null, plugin: null, action: 'login', by: null, ok: null, at: 'x' }));
  t.lights.onLinkActivity(JSON.stringify({ call: 'p2', phase: 'start', connection: 'boarded', title: 'Board', plugin: 'Linear 보드', action: 'describe', by: 'ai', ok: null, at: 'x' }));
  assert.equal(t.el('plain')!.firstChild.textContent, 'plain');
  assert.match(t.el('plain')!.title, /^plain\n연결: plain\n/);
  assert.match(t.el('plain')!.title, /시작한 쪽: -\n결과: 진행 중$/);
  assert.equal(t.el('boarded')!.firstChild.textContent, 'Linear 보드');
  assert.match(t.el('boarded')!.title, /^Linear 보드\n연결: boarded \(Board\)\n/);
  // 모양이 틀린 알림은 버린다
  for (const bad of ['', 'not json', '{"connection":"x"}', '{"call":"c","phase":"middle","connection":"x"}']) t.lights.onLinkActivity(bad);
  assert.equal(t.el('x'), null);
});

test('외부 연결 표시(화면): 작업의 읽기로 밝힌 연결과 플러그인 이름, 누르면 열 외부 연결 화면을 받는다. 누르면 보기로 열고, 이미 주 화면이거나 없으면 아무것도 하지 않는다. 처음 화면에서는 숨는다', async () => {
  const t = hostLights({
    api: async () => ({
      ok: true,
      lights: [{ connection: 'vendor-x', title: '기록 도구', plugin: '기록 보드', declared: true, instance: 'p2', running: [], last: null }],
      instances: { 'vendor-x': 'p2', 'tool-y': 'p3' },
    }),
  });
  await t.lights.refreshLinkLights();
  assert.deepEqual(t.asked, ['/api/documents/d1/link-lights']);
  const e = t.el('vendor-x')!;
  assert.equal(e.firstChild.textContent, '기록 보드', '밝힌 플러그인의 이름이다');
  assert.equal(e.dataset.talking, 'false', '주고받은 적이 없으면 검은색이다');
  assert.equal(e.getAttribute('aria-label'), '기록 보드: 쉬는 중');
  assert.deepEqual(e.title.split('\n'), ['기록 보드', '연결: vendor-x (기록 도구)', '이 창을 연 뒤 주고받은 적이 없습니다', '누르면 이 연결의 외부 연결 화면(실행 기록)을 엽니다']);
  e.listeners.click();
  assert.deepEqual(t.opened, ['p2']);
  t.env.shownInstance = 'p2';
  e.listeners.click();
  assert.deepEqual(t.opened, ['p2'], '이미 주 화면이면 열지 않는다');
  // 밝히지 않은 연결도 알림으로 더하면 읽은 instances 로 열 화면을 찾는다
  t.lights.onLinkActivity(JSON.stringify({ call: 'y1', phase: 'start', connection: 'tool-y', title: '명령 도구', plugin: null, action: 'describe', by: 'person', ok: null, at: 'x' }));
  await new Promise((r) => setImmediate(r));
  t.el('tool-y')!.listeners.click();
  assert.deepEqual(t.opened, ['p2', 'p3']);
  // 이 작업에 외부 연결 화면이 없는 연결은 눌러도 아무것도 하지 않고, 설명에 누르라고 적지 않는다
  t.lights.onLinkActivity(JSON.stringify({ call: 'z1', phase: 'start', connection: 'no-screen', title: null, plugin: null, action: 'login', by: 'person', ok: null, at: 'x' }));
  await new Promise((r) => setImmediate(r));
  t.el('no-screen')!.listeners.click();
  assert.deepEqual(t.opened, ['p2', 'p3']);
  assert.doesNotMatch(t.el('no-screen')!.title, /누르면/);
  // 처음 화면에서는 aic watch 표시처럼 숨긴다
  (t.env.homeEl as { hidden: boolean }).hidden = false;
  t.event('lc9', 'start');
  assert.equal(t.box.hidden, true);
});
