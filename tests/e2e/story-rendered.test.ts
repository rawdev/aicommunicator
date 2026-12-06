// 스토리 화면의 그린 기준 알림(032 10.3절 "그린 기준 알림", Sol 의 B 단계 구현 리뷰 F1).
// 실제 ui/index.html 의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다. 개념 읽기는 코어의 실제 Reads 가 답한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ok, sample, world } from '../conformance/helpers.ts';

const html = fs.readFileSync(new URL('../../packages/plugin-story/ui/index.html', import.meta.url), 'utf8');
const SCRIPT = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

/** render 가 쓰는 만큼만 흉내 낸 DOM. 그리기의 결과는 보지 않고, 언제 그렸는지만 본다. */
class FakeNode {}
class FakeEl extends FakeNode {
  children: unknown[] = [];
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  hidden = false;
  textContent = '';
  value = '';
  className = '';
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  constructor(public tag: string, private log: string[] = []) { super(); }
  append(...c: unknown[]) { this.children.push(...c); }
  replaceChildren(...c: unknown[]) { this.children = c; this.log.push('draw'); }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string) { this.attrs.delete(k); }
  // 누르기를 흉내 내려고 마지막에 단 처리만 기억해 둔다
  listeners = new Map<string, (ev: unknown) => void>();
  addEventListener(type: string, fn: (ev: unknown) => void) { this.listeners.set(type, fn); }
  removeEventListener() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  contains() { return false; }
  focus() {}
  scrollIntoView() {}
  setSelectionRange() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  get offsetHeight() { return 0; }
  get scrollHeight() { return 0; }
}

/** language 를 주면 호스트처럼 capabilities() 에 답한다(plugin-guide 4.4절). 주지 않으면 옛 호스트처럼 답하지 않고 화면은 영어다. */
async function setup(opts: { language?: string } = {}) {
  const w = await world();
  const s = await sample(w);
  const log: string[] = [];
  const posted: Array<Record<string, unknown>> = [];
  let listener: ((e: unknown) => void) | null = null;
  const parent: Record<string, unknown> = {};
  // 호스트처럼 읽기 응답마다 표(renderToken)를 붙이고, 화면이 돌려준 표로 그 읽기의 기준을 찾는다(032 10.3절)
  const tokens = new Map<string, string>();
  const answers: Record<string, (params: { ids?: string[] } | undefined) => Promise<unknown>> = {
    readConcept: async () => {
      const read = await w.reads.readConcept(w.human);
      const token = `t${tokens.size + 1}`;
      tokens.set(token, read.base);
      return { ok: true, ...read, renderToken: token };
    },
    readChanges: async () => w.reads.readChanges(w.human),
    readMemos: async (p) => w.reads.readMemos(w.human, p?.ids ?? null),
  };
  if (opts.language !== undefined) answers.capabilities = async () => ({ edit: true, conceptSelection: true, language: opts.language });
  parent.postMessage = (msg: Record<string, unknown>) => {
    if (typeof msg.method !== 'string') {
      posted.push(msg);
      if (msg.event === 'rendered') log.push(typeof msg.token === 'string' && tokens.has(msg.token) && msg.base === undefined ? `rendered ${tokens.get(msg.token)}` : `rendered 모양이 틀림 ${JSON.stringify(msg)}`);
      return;
    }
    const id = msg.id;
    answers[msg.method](msg.params as { ids?: string[] }).then(
      (result) => listener!({ source: parent, data: { aic: 1, id, result } }),
      (err: Error) => listener!({ source: parent, data: { aic: 1, id, error: err.message } }),
    );
  };
  const els = new Map<string, FakeEl>();
  const env = vm.createContext({
    parent,
    Node: FakeNode,
    CSS: { escape: (x: string) => x },
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    document: {
      activeElement: null,
      documentElement: { lang: 'en' },
      title: 'Story List',
      getElementById: (id: string) => {
        if (!els.has(id)) els.set(id, new FakeEl('div', id === 'stage' ? log : []));
        return els.get(id);
      },
      createElement: (tag: string) => new FakeEl(tag),
      elementFromPoint: () => null,
    },
    window: {
      addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listener = fn; },
      matchMedia: () => ({ matches: false }),
    },
  });
  vm.runInContext(SCRIPT, env);
  const refresh = () => vm.runInContext('refresh()', env) as Promise<void>;
  const run = (code: string) => vm.runInContext(code, env);
  return { w, s, env, log, posted, answers, refresh, run, error: () => els.get('error')! };
}

test('스토리 화면은 ready 에 rendered 를 밝히고, 개념을 다 그린 뒤에만 그 읽기의 표를 돌려준다', async () => {
  const t = await setup();
  try {
    assert.deepEqual({ ...t.posted[0] }, { aic: 1, event: 'ready', rendered: true });
    await t.refresh();
    const base = await t.w.latest();
    assert.deepEqual(t.log, ['draw', `rendered ${base}`], '그린 다음에 알린다');
    // 그리기만 다시 하는 일(인물 고르기 같은)은 새로 읽은 것이 아니므로 다시 알리지 않는다
    t.run('render()');
    assert.deepEqual(t.log, ['draw', `rendered ${base}`, 'draw']);
    // 새 AI 변경을 읽어 그리면 새 base 를 알린다
    const a = ok(await t.w.apply(t.w.ai, base, [{ op: 'node.add', input: { name: '새 인물' } }]));
    await t.refresh();
    assert.deepEqual(t.log.slice(-2), ['draw', `rendered ${a.revision}`]);
  } finally {
    await t.w.storage.close();
  }
});

test('그리기를 미루는 동안(한글 조합, 끌기, 저장 중)에는 알리지 않고, 미룬 그리기를 마칠 때 알린다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const first = await t.w.latest();
    const a = ok(await t.w.apply(t.w.ai, first, [{ op: 'node.add', input: { name: '조합 중에 온 인물' } }]));
    t.run('composing = true');
    await t.refresh();
    assert.equal(t.log.at(-1), `rendered ${first}`, '받았지만 그리지 않은 기준은 알리지 않는다');
    t.run('composing = false; render()');
    assert.deepEqual(t.log.slice(-2), ['draw', `rendered ${a.revision}`]);
  } finally {
    await t.w.storage.close();
  }
});

test('개념 읽기에 실패하거나 메모가 같은 기준으로 오지 않으면 알리지 않는다', async () => {
  const t = await setup();
  try {
    const readConcept = t.answers.readConcept;
    t.answers.readConcept = async () => { throw new Error('플러그인을 불러오지 못했습니다'); };
    await t.refresh();
    assert.equal(t.error().hidden, false);
    assert.deepEqual(t.log, []);
    t.answers.readConcept = readConcept;
    // 스티커가 붙은 메모를 만들고, 메모함이 다른 기준으로만 답하게 한다
    const b = ok(await t.w.apply(t.w.human, await t.w.latest(), [
      { op: 'core.memo.add', as: '$메모', input: { text: '사람의 메모' } },
      { op: 'sticker.add', input: { memo: '$메모' } },
    ]));
    t.answers.readMemos = async () => ({ base: t.s.rev, memos: [] });
    await t.refresh();
    assert.deepEqual(t.log, ['draw'], '스티커를 다 그리지 못한 화면은 그렸다고 알리지 않는다');
    t.answers.readMemos = async (p) => t.w.reads.readMemos(t.w.human, p?.ids ?? null);
    await t.refresh();
    assert.deepEqual(t.log, ['draw', 'draw', `rendered ${b.revision}`]);
  } finally {
    await t.w.storage.close();
  }
});

test('화면의 버튼과 안내 글은 영어다(작업의 글은 사람이 쓴 말 그대로다)', async () => {
  const t = await setup();
  try {
    await t.refresh();
    // 그린 나무에서 글과 title, placeholder 를 모은다. aria-label 은 줄의 글을 담기도 하므로 보지 않는다
    const texts: string[] = [];
    const hints: string[] = [];
    const walk = (n: unknown) => {
      if (typeof n === 'string') { texts.push(n); return; }
      if (!(n instanceof FakeEl)) return;
      for (const k of ['title', 'placeholder']) { const v = n.getAttribute(k); if (v) hints.push(v); }
      n.children.forEach(walk);
    };
    for (const tab of ['scene', 'fact']) {
      t.run(`storyTab = '${tab}'; render()`);
      walk(t.run('stage'));
    }
    const hangul = /[가-힣]/;
    assert.deepEqual(hints.filter((x) => hangul.test(x)), [], 'title 과 placeholder 에 한국어가 없다');
    for (const label of ['Facts ', 'Scenes ', '+ Memo', '+ Scene', '+ Fact', 'Reading order', 'Order of events']) {
      assert.ok(texts.includes(label), `${label} 이 보인다`);
    }
    // 작업의 글(인물 이름, 글 줄)은 그대로 보인다
    assert.ok(texts.some((x) => x.includes('도착한다')), '사람이 쓴 글은 그대로다');
    assert.equal(t.run('document.documentElement.lang'), 'en');
  } finally {
    await t.w.storage.close();
  }
});

test('호스트가 capabilities().language 로 "ko" 를 주면 버튼과 안내 글이 한국어다(plugin-guide 4.4절)', async () => {
  const t = await setup({ language: 'ko' });
  try {
    await t.refresh();
    // capabilities 의 답은 refresh 와 따로 온다. 답을 받아 다시 그릴 때까지 기다린다
    await new Promise((r) => setImmediate(r));
    assert.equal(t.run('lang'), 'ko');
    assert.equal(t.run('document.documentElement.lang'), 'ko');
    assert.equal(t.run('document.title'), '스토리 목록');
    assert.equal(t.run("document.getElementById('quickSend').textContent"), '보내기');
    const texts: string[] = [];
    const walk = (n: unknown) => {
      if (typeof n === 'string') { texts.push(n); return; }
      if (!(n instanceof FakeEl)) return;
      n.children.forEach(walk);
    };
    for (const tab of ['scene', 'fact']) {
      t.run(`storyTab = '${tab}'; render()`);
      walk(t.run('stage'));
    }
    for (const label of ['사실 ', '장면 ', '+ 메모', '+ 장면', '+ 사실', '읽는 차례', '일어난 차례']) {
      assert.ok(texts.includes(label), `${label} 이 보인다`);
    }
    assert.ok(!texts.includes('+ Memo'), '영어 버튼 글이 남지 않는다');
    // 고른 것이 있으면 위쪽 칸의 안내도 한국어다. 줄 이름표는 논리가 준 글 그대로다
    t.run(`openRow = '${t.s.$사실}'; selectedNode = '${t.s.$철수}'; render()`);
    assert.equal(t.run('quickEl.hidden'), false);
    assert.match(String(t.run('quickSaidEl.placeholder')), /, 철수 에 대해 AI 에게 말하기$/);
  } finally {
    await t.w.storage.close();
  }
});

test('capabilities().language 가 "ko" 가 아니면 영어다', async () => {
  const t = await setup({ language: 'fr' });
  try {
    await t.refresh();
    await new Promise((r) => setImmediate(r));
    assert.equal(t.run('lang'), 'en');
    assert.equal(t.run("document.getElementById('quickSend').textContent"), 'Send');
    assert.equal(t.run("t('Cancel')"), 'Cancel');
  } finally {
    await t.w.storage.close();
  }
});

test('표(renderToken)가 없는 개념 읽기 응답은 그려도 알리지 않는다', async () => {
  const t = await setup();
  try {
    const withToken = t.answers.readConcept;
    t.answers.readConcept = async () => {
      const { renderToken: _drop, ...rest } = (await withToken(undefined)) as Record<string, unknown>;
      return rest;
    };
    await t.refresh();
    assert.deepEqual(t.log, ['draw']);
    t.answers.readConcept = withToken;
    await t.refresh();
    assert.deepEqual(t.log, ['draw', 'draw', `rendered ${await t.w.latest()}`]);
  } finally {
    await t.w.storage.close();
  }
});

test('펼친 줄이나 고른 인물이 있을 때만 위쪽 칸이 뜨고, Send 는 고른 것과 말을 shareSelection 으로 보낸다(rawdev 2026-11-25)', async () => {
  const t = await setup();
  try {
    let sent: Record<string, unknown> | null = null;
    t.answers.shareSelection = async (p) => { sent = p as Record<string, unknown>; return { ok: true, selection: 'sel1' }; };
    t.run('caps = { edit: true, conceptSelection: true }');
    await t.refresh();
    assert.equal(t.run('quickEl.hidden'), true, '고른 것이 없으면 뜨지 않는다');
    t.run(`openRow = '${t.s.$사실}'; selectedNode = '${t.s.$철수}'; render()`);
    assert.equal(t.run('quickEl.hidden'), false, '펼친 줄과 고른 인물이 있으면 뜬다');
    assert.match(String(t.run('quickSaidEl.placeholder')), /Tell the AI about Fact and 철수/);
    t.run(`quickSaidEl.value = '여기를 고쳐'`);
    await t.run('shareQuick()');
    const p = sent as unknown as { base: string; role: string; said: string; records: string[]; payload: { format: string; records: string[]; labels: Record<string, string> } };
    assert.equal(p.base, await t.w.latest());
    assert.equal(p.role, 'change');
    assert.equal(p.said, '여기를 고쳐');
    assert.deepEqual([...p.records], [t.s.$사실, t.s.$철수]);
    assert.equal(p.payload.format, 'aic.story/selection-1');
    assert.equal(p.payload.labels[t.s.$철수], '철수');
    assert.equal(t.run('quickSaidEl.value'), '', '보내면 칸을 비운다');
    // 끄는 중, 보조 보기, 선택을 보낼 수 없는 화면에서는 뜨지 않는다
    t.run(`dragging = { kind: 'row', id: '${t.s.$사실}' }; updateQuick()`);
    assert.equal(t.run('quickEl.hidden'), true);
    t.run('dragging = null; caps = { edit: true }; render()');
    assert.equal(t.run('quickEl.hidden'), true);
    t.run('caps = { edit: true, conceptSelection: true }; canEdit = false; render()');
    assert.equal(t.run('quickEl.hidden'), true);
  } finally {
    await t.w.storage.close();
  }
});

test('Ctrl, Cmd, Shift 누르기로 줄과 이름을 여럿 골라 누른 차례로 보내고, 다시 누르면 빼고, Esc 로 비운다(novel.md 22절, rawdev 2026-11-26)', async () => {
  const t = await setup();
  try {
    let sent: { records: string[]; payload: { records: string[] } } | null = null;
    t.answers.shareSelection = async (p) => { sent = p as unknown as typeof sent; return { ok: true, selection: 'sel2' }; };
    t.run('caps = { edit: true, conceptSelection: true }');
    await t.refresh();
    t.run(`storyTab = 'scene'; sideOpen = true; render()`);
    // 그린 나무에서 찾는다. 누를 때마다 다시 그리므로 매번 새로 찾는다
    const find = (ok: (e: FakeEl) => boolean): FakeEl => {
      const walk = (n: unknown): FakeEl | null => {
        if (!(n instanceof FakeEl)) return null;
        if (ok(n)) return n;
        for (const c of n.children) { const f = walk(c); if (f) return f; }
        return null;
      };
      const found = walk(t.run('stage'));
      assert.ok(found, '찾는 요소가 그려져 있다');
      return found!;
    };
    const row = (id: string) => find((e) => e.getAttribute('data-row') === id);
    const name = (label: string) => find((e) => e.tag === 'button' && /^node\b/.test(e.className) && e.children[0] === label);
    const click = (e: FakeEl, keys: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {}) =>
      e.listeners.get('click')!({ ...keys, target: e, currentTarget: e, stopPropagation() {}, preventDefault() {} });
    const records = () => [...(t.run('pickedRecords()') as string[])];
    const { $장면1: s1, $장면2: s2, $철수: cs, $영희: yh } = t.s;

    // 접힌 줄 둘과 이름 하나를 Ctrl, Cmd, Shift 로 고른다. 펼치지 않고, 펼친 줄과 고른 이름도 그대로다
    click(row(s1), { ctrlKey: true });
    click(row(s2), { metaKey: true });
    click(name('철수'), { shiftKey: true });
    assert.deepEqual(records(), [s1, s2, cs], '누른 차례로 고른다');
    assert.equal(t.run('openRow'), null);
    assert.equal(t.run('selectedNode'), null);
    assert.match(row(s1).className, /\brow-closed\b/, '고른 접힌 줄은 접힌 채다');
    assert.match(row(s1).className, /\bpicked\b/);
    assert.match(name('철수').className, /\bon\b/);
    assert.equal(name('철수').getAttribute('aria-pressed'), 'true');
    assert.equal(t.run('quickEl.hidden'), false);
    const label = (id: string) => String(t.run(`names().row.get('${id}') ?? names().node.get('${id}')`));
    assert.equal(String(t.run('quickSaidEl.placeholder')), `Tell the AI about ${label(s1)} and ${label(s2)} and 철수`);

    // 보내면 셋 모두 누른 차례로 가고, 보낸 뒤에도 고른 것은 그대로다
    t.run(`quickSaidEl.value = '셋을 견줘'`);
    await t.run('shareQuick()');
    const p = sent as unknown as { records: string[]; payload: { records: string[] } };
    assert.deepEqual([...p.records], [s1, s2, cs]);
    assert.deepEqual([...p.payload.records], [s1, s2, cs]);
    assert.deepEqual(records(), [s1, s2, cs], '보낸 뒤에도 고른 것은 남는다');

    // 넷이면 안내 글은 앞의 셋과 남은 수를 적는다
    click(name('영희'), { ctrlKey: true });
    assert.deepEqual(records(), [s1, s2, cs, yh]);
    assert.equal(String(t.run('quickSaidEl.placeholder')), `Tell the AI about ${label(s1)} and ${label(s2)} and 철수 and 1 more`);

    // 다시 누르면 뺀다
    click(row(s1), { ctrlKey: true });
    assert.deepEqual(records(), [s2, cs, yh]);
    assert.doesNotMatch(row(s1).className, /\bpicked\b/);

    // 글을 적는 칸 안의 Esc 와 고치는 칸이 열려 있을 때의 Esc 는 건드리지 않는다
    t.run(`pickKeydown({ key: 'Escape', target: { closest: () => ({}) } })`);
    assert.deepEqual(records(), [s2, cs, yh]);
    t.run(`editor = { key: 'x' }; pickKeydown({ key: 'Escape', target: null }); editor = null`);
    assert.deepEqual(records(), [s2, cs, yh]);
    // Esc 는 더한 것을 모두 비운다
    t.run(`pickKeydown({ key: 'Escape', target: null })`);
    assert.deepEqual(records(), []);
    assert.equal(t.run('quickEl.hidden'), true);

    // 그냥 누르기는 지금과 같다. 펼친 줄과 고른 이름만 남는다
    click(row(s1), { ctrlKey: true });
    click(row(s2));
    assert.equal(t.run('openRow'), s2);
    assert.deepEqual(records(), [s2], '그냥 누르면 더한 것을 비우고 그 줄만 남는다');
    // 펼친 줄을 Ctrl 로 누르면 고른 것에서만 빠지고 펼친 채다
    click(row(s2), { ctrlKey: true });
    assert.deepEqual(records(), []);
    assert.equal(t.run('openRow'), s2);
    click(name('철수'));
    assert.deepEqual(records(), [s2, cs], '이름을 그냥 누르면 펼친 줄과 그 이름이다');
    // 줄이나 이름이 아닌 빈 곳을 누르면 더하고 뺀 것을 비운다
    click(name('영희'), { ctrlKey: true });
    assert.deepEqual(records(), [s2, cs, yh]);
    t.run(`pickBlankClick({ target: { closest: () => null } })`);
    assert.deepEqual(records(), [s2, cs]);
  } finally {
    await t.w.storage.close();
  }
});

test('Ctrl, Cmd, Shift 누르기로 본문 문단을 골라 줄과 함께 누른 차례로 보내고, 다시 누르면 빼고, 그냥 누르기는 고치는 칸을 연다(novel.md 24절, rawdev 2026-12-05)', async () => {
  const t = await setup();
  try {
    const { $장면1: s1, $장면2: s2, $영희: yh } = t.s;
    const r = ok(await t.w.apply(t.w.ai, t.s.rev, [
      { op: 'para.add', as: '$b1', input: { scene: s1, text: '역 앞은 눈이었다. [영희](' + yh + ')는 늦었다.' } },
      { op: 'para.add', as: '$b2', input: { scene: s1, text: '기차가 들어왔다.' } },
      { op: 'para.add', as: '$b3', input: { scene: s2, text: '그날의 눈을 떠올린다.' } },
    ]));
    const { $b1: b1, $b2: b2, $b3: b3 } = r.ids;
    type Sent = { records: string[]; payload: { format: string; records: string[]; labels: Record<string, string> } };
    let sent: Sent | null = null;
    t.answers.shareSelection = async (p) => { sent = p as unknown as Sent; return { ok: true, selection: 'sel3' }; };
    t.run('caps = { edit: true, conceptSelection: true }');
    await t.refresh();
    t.run(`storyTab = 'scene'; render()`);
    const find = (want: (e: FakeEl) => boolean): FakeEl => {
      const walk = (n: unknown): FakeEl | null => {
        if (!(n instanceof FakeEl)) return null;
        if (want(n)) return n;
        for (const c of n.children) { const f = walk(c); if (f) return f; }
        return null;
      };
      const found = walk(t.run('stage'));
      assert.ok(found, '찾는 요소가 그려져 있다');
      return found!;
    };
    const row = (id: string) => find((e) => e.getAttribute('data-row') === id);
    const para = (id: string) => find((e) => e.getAttribute('data-para') === id && /^para\b/.test(e.className));
    const paraText = (id: string) => para(id).children.find((e): e is FakeEl => e instanceof FakeEl && e.className === 'para-text')!;
    // 누르기가 줄로 올라갔는지(stopPropagation 을 불렀는지)도 본다. 실제 화면에서는 올라가면 그 줄을 고른다
    let stopped = 0;
    const click = (e: FakeEl, keys: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {}) =>
      e.listeners.get('click')!({ ...keys, target: e, currentTarget: e, stopPropagation() { stopped += 1; }, preventDefault() {} });
    const records = () => [...(t.run('pickedRecords()') as string[])];

    // 목록 보기에서 접힌 장면 2 를 Ctrl 로 고르고, 이어 읽기에서 장면 2 의 문단과 장면 1 의 문단을 Cmd, Shift 로 고른다
    click(row(s2), { ctrlKey: true });
    t.run('reading = true; render()');
    click(para(b3), { metaKey: true });
    click(para(b1), { shiftKey: true });
    assert.deepEqual(records(), [s2, b3, b1], '화면의 차례가 아니라 누른 차례로 고른다');
    assert.equal(stopped, 2, '문단 누르기는 그 문단이 든 줄로 올라가지 않는다');
    assert.equal(t.run('openRow'), null, '줄을 펼치지 않는다');
    assert.equal(t.run('editor'), null, '고치는 칸을 열지 않는다');
    assert.match(para(b1).className, /\bpicked\b/, '고른 문단은 고른 줄과 같은 테두리를 받는다');
    assert.match(para(b3).className, /\bpicked\b/);
    assert.doesNotMatch(para(b2).className, /\bpicked\b/);
    assert.equal(t.run('quickEl.hidden'), false);
    assert.equal(String(t.run('quickSaidEl.placeholder')), 'Tell the AI about Scene 2 and Scene 2, paragraph 1 and Scene 1, paragraph 1');

    // 보내면 줄과 문단이 누른 차례로 가고, 이름표는 AI 가 읽는 영어 글이다
    t.run(`quickSaidEl.value = '셋을 맞춰'`);
    await t.run('shareQuick()');
    const p = sent as unknown as Sent;
    assert.deepEqual([...p.records], [s2, b3, b1]);
    assert.equal(p.payload.format, 'aic.story/selection-1');
    assert.deepEqual([...p.payload.records], [s2, b3, b1]);
    assert.equal(p.payload.labels[b3], 'Scene 2, paragraph 1');
    assert.equal(p.payload.labels[b1], 'Scene 1, paragraph 1');
    assert.equal(p.payload.labels[s2], 'Scene 2');

    // 다시 누르면 뺀다
    click(para(b3), { ctrlKey: true });
    assert.deepEqual(records(), [s2, b1]);
    assert.doesNotMatch(para(b3).className, /\bpicked\b/);

    // 다른 참여자의 확정 전 문단($ 임시 id)은 고른 것에 있어도 보내지 않는다
    t.run(`extraPicks.push('$b9')`);
    assert.deepEqual(records(), [s2, b1]);

    // Esc 로 비운다. 목록 보기에서 펼친 줄의 문단도 Ctrl 로 고르고, 그 줄은 펼친 줄 하나로만 남는다
    t.run(`pickKeydown({ key: 'Escape', target: null })`);
    assert.deepEqual(records(), []);
    t.run('reading = false; render()');
    click(row(s1));
    t.run(`openBodies.add('${s1}'); render()`);
    click(para(b2), { ctrlKey: true });
    assert.deepEqual(records(), [s1, b2]);
    assert.equal(t.run('openRow'), s1);
    assert.equal(t.run('editor'), null);

    // 그냥 누르기는 지금처럼 그 문단의 고치는 칸을 연다. 고른 것은 그대로다
    click(paraText(b1));
    assert.equal(t.run('editor?.key'), `para-${b1}`);
    assert.deepEqual(records(), [s1, b2]);
    t.run('closeEditor()');

    // Shift 는 사이의 것을 한꺼번에 고르지 않는다. 문단 하나만 더한다
    click(para(b1), { shiftKey: true });
    assert.deepEqual(records(), [s1, b2, b1]);
  } finally {
    await t.w.storage.close();
  }
});
