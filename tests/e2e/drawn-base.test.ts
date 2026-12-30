// 호스트의 옮기기는 화면이 그린 기준을 보낸다(032 10.3절 "그린 기준 알림", Sol 의 B 단계 구현 리뷰 F1).
// 실제 host.js 의 개념 읽기, 메시지 받기, 화면 띄우기, 옮기기 함수를 그대로 돌리고 DOM 과 통신만 바꿔 끼운다.
// 옮기기 요청은 코어의 실제 Switches 로 간다.
import { koreanHost } from './host-lang.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { AI_ID, HUMAN_ID, Switches } from '../../packages/core/src/index.ts';
import { ok, sample, world } from '../conformance/helpers.ts';

const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');

function slice(from: string, to: string): string {
  const a = host.indexOf(from);
  const b = host.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return host.slice(a, b);
}

const CODE = [
  slice('let frameRenders = false;', '\n// 목록과 띠는'),
  `const METHODS = {${slice('  async readConcept(params) {', '  /** 플러그인 화면이 스티커')}};`,
  slice('function validMessage(d) {', "\nwindow.addEventListener('message'"),
  slice("window.addEventListener('message'", '\n// EventSource'),
  slice('function loadFrame(src, shownFor) {', '\nfunction isSteps'),
  slice('async function showScreen() {', '\n// 위쪽 줄'),
  // 옮긴 응답을 받으면 sendSwitch 가 보기 탭을 맞추고 화면 읽기를 바로 시작한다
  slice('function editingChanged(editingId, lastSwitch) {', '\n/** 인스턴스와 열린 제안을 한 번 읽는다'),
  slice('async function sendSwitch(body) {', '\n// 왼쪽 화면 목록을 숨기고'),
  // 옮기지 않은 요청의 상태 줄은 코어의 outcome 으로 만든다(999 4.2절)
  slice('/** 옮기지 않은 옮기기 요청의 상태 글', '\n// ---- 사람의 되돌리기와 다시 하기'),
  slice('const seqOf = ', '\n'),
].join('\n');

async function setup() {
  const w = await world();
  await sample(w);
  ok(await w.engine.addInstance(w.ai, { requestId: 'add', base: await w.latest(), package: 'aic.story' }));
  const sw = new Switches(w.engine);
  const p = await sw.propose(w.ai, { requestId: 'propose', base: await w.latest(), to: 'p2' });
  assert.ok(p.ok);
  const sent: Array<{ base: string; action?: string }> = [];
  const statuses: string[] = [];
  let listener: ((e: unknown) => Promise<void>) | null = null;
  let screenInstance = 'p1';
  let conceptGate: Promise<void> | null = null;
  const frameWindow = {};
  let n = 0;
  const env = vm.createContext({
    refreshSyncBand: () => {}, // 연결된 파일의 띠(파일 동기화)는 이 시험이 보는 것이 아니다
    ...koreanHost(),
    URLSearchParams,
    TypeError,
    setTimeout: () => 0,
    documentId: w.documentId,
    shownInstance: 'p1',
    latestRev: null,
    conceptOk: false,
    conceptConflicts: 0,
    switchBusy: false,
    holdingChange: false,
    heldChange: null,
    screenLoading: null,
    statusNote: null,
    // 보기 탭은 DOM 을 쓰므로 이 시험에서는 비워 둔다
    viewInstance: null,
    closeView: () => {},
    refreshView: () => {},
    frameReady: false,
    frame: { contentWindow: frameWindow, getAttribute: () => 'story.html', setAttribute: () => {}, removeAttribute: () => {}, cloneNode() { return this; }, replaceWith() {} },
    window: { addEventListener: (_type: string, fn: (e: unknown) => Promise<void>) => { listener = fn; } },
    newRequestId: () => `click-${(n += 1)}`,
    currentBase: () => null,
    renderQuestions: () => {},
    setStatus: (t: string) => statuses.push(t),
    renderBand: () => {},
    refreshMemos: () => {},
    refreshInstances: async () => {},
    // 되돌리기 버튼(032 42.5절)은 DOM 을 쓰므로 이 시험에서는 비워 둔다
    refreshUndo: () => {},
    // 위쪽 줄의 외부 연결 표시(external-links.md 11절 6번)도 DOM 을 쓰므로 비워 둔다
    renderLinkLights: () => {},
    // AI 가 보인 곳의 띠(draft_ai_show_on_screen.md 5절)는 DOM 을 쓴다. 띠와 넘기기는 tests/e2e/host-show.test.ts 가 본다
    renderAiShowBand: () => {},
    // 고른 record 의 링크 칸도 DOM 을 쓴다. 링크 칸은 tests/e2e/record-links.test.ts 와 브라우저 확인이 본다
    showRecordLinks: () => {},
    readySupportsShow: () => false,
    resendShow: () => {},
    postTurnsNotice: () => {},
    closeAiShow: () => {},
    // 기다림 창은 DOM 을 쓰므로 이 시험에서는 비워 둔다
    startWait: () => {},
    endWait: () => {},
    endWaitAfterDraw: () => {},
    drewUpTo: () => {},
    post: () => {},
    // 작업 폴더를 꼭 써야 하는 화면의 창(work-folder.md 12절 32번)은 이 시험과 상관없다
    askRequiredFolder: async () => {},
    api: async (url: string, init?: { body: string }) => {
      if (url.endsWith('/screen')) return { instance: screenInstance, ui: 'story.html', title: '스토리' };
      if (url.includes('/concept')) {
        const read = await w.reads.readConcept(w.human);
        if (conceptGate) await conceptGate;
        return { ok: true, ...read };
      }
      const body = JSON.parse(init!.body);
      sent.push(body);
      return sw.act(w.human, body);
    },
  });
  vm.runInContext(CODE, env);
  const message = (data: object) => listener!({ source: frameWindow, data: { aic: 1, ...data } });
  const read = async () => (await vm.runInContext('METHODS.readConcept()', env)) as { base: string; renderToken?: string };
  const press = (action: string) => vm.runInContext(`sendSwitch({ proposal: ${JSON.stringify(p.proposal.id)}, action: ${JSON.stringify(action)} })`, env) as Promise<void>;
  const editing = () => w.tx((t) => w.engine.editing(t));
  return {
    w, sw, env, sent, statuses, message, read, press, editing,
    moveScreenTo: (id: string) => { screenInstance = id; return vm.runInContext('showScreen()', env) as Promise<void>; },
    holdConcept: () => { let release!: () => void; conceptGate = new Promise((r) => { release = r; }); return () => { conceptGate = null; release(); }; },
  };
}

test('그린 기준을 밝힌 화면: 받았지만 아직 그리지 않은 AI 변경이 있으면 그린 기준을 보내 stale_view 이고, 그린 뒤 누르면 옮긴다', async () => {
  const t = await setup();
  try {
    await t.message({ event: 'ready', rendered: true });
    const first = await t.read();
    await t.message({ event: 'rendered', token: first.renderToken });
    // AI 가 더 쓰고, 호스트는 새 개념 읽기를 받았지만 화면은 아직 그리지 않았다
    const a = ok(await t.w.apply(t.w.ai, first.base, [{ op: 'node.add', input: { name: '아직 그리지 않은 인물' } }]));
    const second = await t.read();
    assert.equal(second.base, a.revision);
    await t.press('agree');
    assert.equal(t.sent.at(-1)!.base, first.base, '받은 기준이 아니라 그린 기준을 보낸다');
    assert.equal(await t.editing(), 'p1', 'stale_view 로 옮기지 않는다');
    assert.match(t.statuses.at(-1)!, /새 AI 변경이 있습니다/);
    // 다 그렸다고 알린 뒤 누르면 옮긴다
    await t.message({ event: 'rendered', token: second.renderToken });
    await t.press('agree');
    assert.equal(t.sent.at(-1)!.base, a.revision);
    assert.equal(await t.editing(), 'p2');
  } finally {
    await t.w.storage.close();
  }
});

test('그린 기준은 지금 인스턴스로 받은 기준만 되고 뒤로 가지 않는다. 그린 것이 없으면 확인하는 답은 보내지 않고 취소는 보낸다', async () => {
  const t = await setup();
  try {
    await t.message({ event: 'ready', rendered: true });
    // 내준 적이 없는 표와 기준 번호만 담은 알림은 그린 기준이 되지 못한다
    await t.message({ event: 'rendered', token: '9.9' });
    await t.message({ event: 'rendered', base: (await t.w.latest()) });
    await t.press('agree');
    assert.equal(t.sent.length, 0);
    assert.match(t.statuses.at(-1)!, /화면을 다 그린 뒤 다시 누르세요/);
    // p1 으로 읽는 중에 화면이 다른 인스턴스로 바뀌면, 늦게 온 응답의 기준은 그린 기준이 되지 못한다
    const release = t.holdConcept();
    const late = t.read();
    await t.moveScreenTo('p2');
    release();
    const old = await late;
    assert.equal(old.renderToken, undefined, '옛 인스턴스의 늦은 응답에는 표가 붙지 않는다');
    await t.press('agree');
    assert.equal(t.sent.length, 0, '옛 인스턴스의 늦은 응답으로는 확인하지 않는다');
    // 지금 인스턴스로 읽고 그린 것은 받는다. 더 옛 기준의 알림은 그린 기준을 낮추지 않는다
    const now = await t.read();
    await t.message({ event: 'rendered', token: now.renderToken });
    assert.equal(vm.runInContext('drawnRev', t.env), now.base);
    // 취소는 본 것을 확인하는 답이 아니므로 그린 것이 없어도 보낸다
    await t.moveScreenTo('p1');
    await t.press('cancel');
    assert.equal(t.sent.at(-1)!.action, 'cancel');
    assert.equal((await t.w.tx((x) => x.switchProposal('sw1')))?.status, 'cancelled');
  } finally {
    await t.w.storage.close();
  }
});

test('그린 기준을 밝히지 않은 화면에는 지금처럼 받은 기준을 보낸다', async () => {
  const t = await setup();
  try {
    await t.message({ event: 'ready' });
    const r = await t.read();
    await t.press('agree');
    assert.equal(t.sent.at(-1)!.base, r.base);
    assert.equal(await t.editing(), 'p2');
  } finally {
    await t.w.storage.close();
  }
});

test('표는 화면 세대에 묶인다: 같은 작업과 인스턴스를 다시 열거나 ready 가 다시 오면, 같은 기준을 다시 읽었어도 앞 세대의 늦은 알림은 받지 않는다', async () => {
  const t = await setup();
  try {
    await t.message({ event: 'ready', rendered: true });
    const before = await t.read();
    // 같은 인스턴스로 화면을 다시 띄운다. 기준 번호는 그대로다
    await t.moveScreenTo('p1');
    const again = await t.read();
    assert.equal(again.base, before.base);
    assert.notEqual(again.renderToken, before.renderToken);
    await t.message({ event: 'rendered', token: before.renderToken });
    await t.press('agree');
    assert.equal(t.sent.length, 0, '앞 세대의 알림으로는 확인하지 않는다');
    // ready 가 다시 와도 세대가 바뀐다
    await t.message({ event: 'ready', rendered: true });
    await t.message({ event: 'rendered', token: again.renderToken });
    await t.press('agree');
    assert.equal(t.sent.length, 0, 'ready 앞의 표도 받지 않는다');
    // 지금 세대의 표면 받는다
    const now = await t.read();
    await t.message({ event: 'rendered', token: now.renderToken });
    await t.press('agree');
    assert.equal(t.sent.at(-1)!.base, now.base);
    assert.equal(await t.editing(), 'p2');
  } finally {
    await t.w.storage.close();
  }
});

test('다른 작업의 늦은 알림: revision 번호가 같은 두 작업에서, 작업 A 를 그렸다는 늦은 알림은 작업 B 의 그린 기준이 되지 않는다(Sol 033 구현 리뷰 F1)', async () => {
  const { fixture } = await import('../fixtures/fixture-plugin.ts');
  const w = await world('sqlite::memory:', [fixture]);
  try {
    const sw = new Switches(w.engine);
    const second = await w.engine.createDocument({ participant: AI_ID }, { title: '작업 B', plugin: fixture.manifest.id });
    const data: Array<{ documentId: string; human: { documentId: string; participant: string }; proposal: string; base: string }> = [];
    for (const documentId of [w.documentId, second.documentId]) {
      const ai = { documentId, participant: AI_ID };
      const base = await w.storage.transaction(documentId, async (t) => (await t.latestRevision())!);
      const added = ok(await w.engine.addInstance(ai, { requestId: 'add', base, package: fixture.manifest.id }));
      const p = await sw.propose(ai, { requestId: 'propose', base: added.revision, to: 'p2' });
      assert.ok(p.ok);
      const changed = ok(await w.engine.apply(ai, { requestId: 'work', base: p.revision, steps: [{ op: 'note.add', input: { text: `${documentId} 의 아직 보지 못한 내용` } }] }));
      data.push({ documentId, human: { documentId, participant: HUMAN_ID }, proposal: p.proposal.id, base: changed.revision });
    }
    const [a, b] = data;
    assert.equal(a.base, b.base, 'revision 번호는 작업마다 h1 부터라 겹친다');
    const frameWindow = {};
    let listener!: (e: unknown) => Promise<void>;
    const sent: unknown[] = [];
    const env = vm.createContext({
    refreshSyncBand: () => {}, // 연결된 파일의 띠(파일 동기화)는 이 시험이 보는 것이 아니다
    ...koreanHost(),
      URLSearchParams, TypeError, setTimeout: () => 0,
      documentId: a.documentId, shownInstance: 'p1', latestRev: null,
      conceptOk: false, conceptConflicts: 0, switchBusy: false, holdingChange: false, heldChange: null, screenLoading: null, statusNote: null, frameReady: false,
      viewInstance: null, closeView: () => {}, refreshView: () => {},
      frame: { contentWindow: frameWindow, getAttribute: () => 'fixture.html', setAttribute: () => {}, removeAttribute: () => {}, cloneNode() { return this; }, replaceWith() {} },
      window: { addEventListener: (_: unknown, fn: typeof listener) => { listener = fn; } },
      post: () => {}, renderQuestions: () => {}, setStatus: () => {}, renderBand: () => {}, refreshMemos: () => {}, refreshInstances: async () => {}, refreshUndo: () => {}, renderLinkLights: () => {},
      renderAiShowBand: () => {}, readySupportsShow: () => false, resendShow: () => {}, postTurnsNotice: () => {}, closeAiShow: () => {}, showRecordLinks: () => {},
      newRequestId: () => 'human-click', currentBase: () => null,
      startWait: () => {}, endWait: () => {}, endWaitAfterDraw: () => {}, drewUpTo: () => {},
      askRequiredFolder: async () => {},
      api: async (url: string, init?: { body: string }) => {
        const d = data.find((x) => x.documentId === decodeURIComponent(url.split('/')[3]))!;
        if (url.endsWith('/screen')) return { instance: 'p1', ui: 'fixture.html', title: '쪽지' };
        if (url.includes('/concept')) return { ok: true, ...(await w.reads.readConcept(d.human)) };
        sent.push(JSON.parse(init!.body));
        return sw.act(d.human, JSON.parse(init!.body));
      },
    });
    vm.runInContext(CODE, env);
    const message = (m: object) => listener({ source: frameWindow, data: { aic: 1, ...m } });
    await message({ event: 'ready', rendered: true });
    const readA = (await vm.runInContext('METHODS.readConcept()', env)) as { base: string; renderToken: string };
    // A 를 그렸다는 알림이 늦는 사이 같은 화면으로 작업 B 를 연다
    env.documentId = b.documentId;
    env.shownInstance = null;
    await vm.runInContext('showScreen()', env);
    const readB = (await vm.runInContext('METHODS.readConcept()', env)) as { base: string; renderToken: string };
    assert.equal(readA.base, readB.base);
    await message({ event: 'rendered', token: readA.renderToken });
    assert.equal(vm.runInContext('drawnRev', env), null, 'A 의 늦은 알림은 B 의 그린 기준이 되지 않는다');
    await vm.runInContext(`sendSwitch({ proposal: ${JSON.stringify(b.proposal)}, action: 'agree' })`, env);
    assert.equal(sent.length, 0);
    assert.equal(await w.storage.transaction(b.documentId, (t) => w.engine.editing(t)), 'p1');
    // B 를 그렸다고 알리면 옮긴다
    await message({ event: 'rendered', token: readB.renderToken });
    await vm.runInContext(`sendSwitch({ proposal: ${JSON.stringify(b.proposal)}, action: 'agree' })`, env);
    assert.equal(await w.storage.transaction(b.documentId, (t) => w.engine.editing(t)), 'p2');
  } finally {
    await w.storage.close();
  }
});

test('같은 플러그인의 화면이어도 작업이나 인스턴스가 바뀌면 주 화면을 다시 올리고, 같은 작업과 인스턴스면 다시 올리지 않는다', async () => {
  // 화면은 펼친 것, 고른 것 같은 자기 상태를 지닌다. 다시 올리지 않으면 그 상태가 다른 작업으로 넘어간다(2026-11-24)
  const attrs: Record<string, string> = {};
  const loads: string[] = [];
  const posts: unknown[] = [];
  let instance = 'p1';
  const env = vm.createContext({
    refreshSyncBand: () => {}, // 연결된 파일의 띠(파일 동기화)는 이 시험이 보는 것이 아니다
    ...koreanHost(),
    URLSearchParams, TypeError, setTimeout: () => 0,
    documentId: 'doc-1', shownInstance: null, latestRev: null,
    conceptOk: false, conceptConflicts: 0, switchBusy: false, holdingChange: false, heldChange: null, screenLoading: null, statusNote: null, frameReady: false,
    viewInstance: null, closeView: () => {}, refreshView: () => {},
    frame: {
      contentWindow: {},
      getAttribute: (k: string) => attrs[k] ?? null,
      setAttribute: (k: string, v: string) => { attrs[k] = v; if (k === 'src') loads.push(attrs['data-for']); },
      cloneNode() { return this; },
      replaceWith() {},
    },
    window: { addEventListener: () => {} },
    post: (m: unknown) => posts.push(m), renderQuestions: () => {}, setStatus: () => {}, renderBand: () => {}, refreshMemos: () => {}, refreshInstances: async () => {}, refreshUndo: () => {}, renderLinkLights: () => {},
    renderAiShowBand: () => {}, readySupportsShow: () => false, resendShow: () => {}, postTurnsNotice: () => {}, closeAiShow: () => {}, showRecordLinks: () => {},
    newRequestId: () => 'r', currentBase: () => null,
    startWait: () => {}, endWait: () => {}, endWaitAfterDraw: () => {}, drewUpTo: () => {},
    askRequiredFolder: async () => {},
    api: async () => ({ instance, ui: 'same-plugin.html', title: '쪽지' }),
  });
  vm.runInContext(CODE, env);
  const show = () => vm.runInContext('showScreen()', env) as Promise<void>;
  await show();
  assert.deepEqual(loads, ['doc-1 p1'], '처음에는 올린다');
  await show();
  assert.deepEqual(loads, ['doc-1 p1'], '같은 작업의 같은 인스턴스면 다시 올리지 않는다');
  assert.equal(JSON.stringify(posts), JSON.stringify([{ event: 'change', rev: null }]), '대신 다시 읽으라고 알린다');
  env.documentId = 'doc-2';
  await show();
  assert.deepEqual(loads, ['doc-1 p1', 'doc-2 p1'], '같은 화면 파일이어도 작업이 바뀌면 다시 올린다');
  instance = 'p2';
  await show();
  assert.deepEqual(loads, ['doc-1 p1', 'doc-2 p1', 'doc-2 p2'], '같은 플러그인의 다른 인스턴스로 옮겨도 다시 올린다');
  assert.equal(posts.length, 1);
});

test('AI 가 바로 옮긴 화면이면 상태 줄 앞에 옮긴 것과 이유를 적는다. 다른 옮김과 지금 화면이 아닌 옮김에는 적지 않는다(032 33절 11번)', () => {
  // 동의를 묻는 띠가 없으므로 사람은 화면이 왜 바뀌었는지를 상태 줄에서 읽는다
  const env = vm.createContext({ ...koreanHost(), statusNote: 'x', viewInstance: null, closeView: () => {}, refreshView: () => {} });
  vm.runInContext(slice('function editingChanged(editingId, lastSwitch) {', '/** 인스턴스와 열린 제안을 한 번 읽는다'), env);
  const note = (editing: string, last: unknown) => {
    (env as { last?: unknown }).last = last;
    vm.runInContext(`editingChanged(${JSON.stringify(editing)}, last)`, env);
    return vm.runInContext('statusNote', env) as string | null;
  };
  assert.equal(note('p2', { to: 'p2', mode: 'ai_direct', reason: '둘째 이야기를 고치려고' }), 'AI 가 이 화면으로 옮김(둘째 이야기를 고치려고)');
  assert.equal(note('p2', { to: 'p2', mode: 'ai_direct' }), 'AI 가 이 화면으로 옮김');
  assert.equal(note('p2', { to: 'p2', mode: 'without_ai' }), 'AI 확인 없이 옮김');
  assert.equal(note('p2', { to: 'p2', mode: 'direct' }), null);
  assert.equal(note('p1', { to: 'p2', mode: 'ai_direct', reason: '이유' }), null);
  assert.equal(note('p1', null), null);
});

test('사람이 옮기기를 누르면 기다림 표시를 띄운다. 거절되면 바로 닫고, 옮겨지면 새 화면이 그 revision 을 그릴 때까지 둔다. 취소에는 띄우지 않는다(032 34절 9번)', async () => {
  const t = await setup();
  const waits: string[] = [];
  Object.assign(t.env, {
    startWait: (text?: string) => waits.push('start ' + text),
    endWait: () => waits.push('end'),
    endWaitAfterDraw: (rev: string) => waits.push('after ' + rev),
  });
  try {
    await t.message({ event: 'ready', rendered: true });
    const first = await t.read();
    await t.message({ event: 'rendered', token: first.renderToken });
    const a = ok(await t.w.apply(t.w.ai, first.base, [{ op: 'node.add', input: { name: '아직 그리지 않은 인물' } }]));
    const second = await t.read();
    // 그리지 않은 AI 변경이 있어 거절된다. 표시는 떴다가 바로 닫힌다
    await t.press('agree');
    assert.deepEqual(waits, ['start 화면을 옮기는 중입니다. 저장소가 멀리 있거나 합칠 AI 변경이 많으면 몇 초 걸릴 수 있습니다', 'end']);
    assert.equal(await t.editing(), 'p1');
    // 다 그린 뒤 누르면 옮겨지고, 표시는 옮김의 revision 을 그릴 때까지 남는다
    waits.length = 0;
    await t.message({ event: 'rendered', token: second.renderToken });
    await t.press('agree');
    assert.equal(await t.editing(), 'p2');
    const moved = await t.w.latest();
    assert.ok(Number(moved.slice(1)) > Number(a.revision.slice(1)));
    assert.deepEqual(waits, ['start 화면을 옮기는 중입니다. 저장소가 멀리 있거나 합칠 AI 변경이 많으면 몇 초 걸릴 수 있습니다', 'after ' + moved]);
  } finally {
    await t.w.storage.close();
  }
  // 취소는 옮기는 일이 아니어서 표시를 띄우지 않는다
  const c = await setup();
  const none: string[] = [];
  Object.assign(c.env, { startWait: () => none.push('start'), endWait: () => none.push('end'), endWaitAfterDraw: () => none.push('after') });
  try {
    await c.press('cancel');
    assert.deepEqual(none, []);
  } finally {
    await c.w.storage.close();
  }
});
