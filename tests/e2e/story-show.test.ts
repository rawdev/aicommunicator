// 스토리 화면의 AI 가 보인 곳(draft_ai_show_on_screen.md 6절과 7절, rawdev 2026-12-07). 실제 ui/index.html 의 스크립트를 통째로 돌리고 DOM 과
// 호스트만 바꿔 끼운다. 개념 읽기는 코어의 실제 Reads 가 답한다. 칠하기, 탭 옮기기, 접힌 묶음과 본문 펴기, 쪽 넘기기, 검색 풀기, 한 번만 스크롤하기,
// 다른 곳을 누르면 지우고 호스트에 알리기를 본다. 실제 브라우저의 모양은 tests/browser/show.check.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ok, sample, world } from '../conformance/helpers.ts';

const html = fs.readFileSync(new URL('../../packages/plugin-story/ui/index.html', import.meta.url), 'utf8');
const SCRIPT = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

/** 속성 하나([name] 이나 [name="value"]), 클래스(.name), 태그 이름을 쉼표로 이은 것만 아는 선택자. */
function matches(e: FakeEl, selector: string): boolean {
  return selector.split(',').map((s) => s.trim()).some((s) => {
    const attr = /^\[([\w-]+)(?:="(.*)")?\]$/.exec(s);
    if (attr) return e.attrs.has(attr[1]) && (attr[2] === undefined || e.attrs.get(attr[1]) === attr[2]);
    if (s.startsWith('.')) return e.className.split(' ').includes(s.slice(1));
    return e.tag === s;
  });
}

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
  parent: FakeEl | null = null;
  classList = {
    add: (...names: string[]) => { const s = new Set(this.className.split(' ').filter(Boolean)); for (const x of names) s.add(x); this.className = [...s].join(' '); },
    remove: (...names: string[]) => { this.className = this.className.split(' ').filter((x) => x && !names.includes(x)).join(' '); },
    toggle: () => {},
    contains: (name: string) => this.className.split(' ').includes(name),
  };
  listeners = new Map<string, (ev: unknown) => void>();
  constructor(public tag: string, private scrolls: FakeEl[] = []) { super(); }
  append(...c: unknown[]) {
    for (const x of c) if (x instanceof FakeEl) x.parent = this;
    this.children.push(...c);
  }
  replaceChildren(...c: unknown[]) {
    this.children = [];
    this.append(...c);
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_, x: string) => x.toUpperCase())] = v;
  }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string) { this.attrs.delete(k); }
  addEventListener(type: string, fn: (ev: unknown) => void) { this.listeners.set(type, fn); }
  removeEventListener() {}
  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      for (const c of n.children) {
        if (!(c instanceof FakeEl)) continue;
        if (matches(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string) { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel: string): FakeEl | null {
    for (let e: FakeEl | null = this; e; e = e.parent) if (matches(e, sel)) return e;
    return null;
  }
  contains() { return false; }
  focus() {}
  scrollIntoView() { this.scrolls.push(this); }
  setSelectionRange() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  get offsetHeight() { return 0; }
  get scrollHeight() { return 0; }
}

async function setup() {
  const w = await world();
  const s = await sample(w);
  const posted: Array<Record<string, unknown>> = [];
  const sent: unknown[] = [];
  const scrolls: FakeEl[] = [];
  let listener: ((e: unknown) => void) | null = null;
  const parent: Record<string, unknown> = {};
  const answers: Record<string, (params: any) => Promise<unknown>> = {
    readConcept: async () => ({ ok: true, ...(await w.reads.readConcept(w.human)) }),
    readChanges: async () => w.reads.readChanges(w.human),
    readMemos: async (p) => w.reads.readMemos(w.human, p?.ids ?? null),
    capabilities: async () => ({ edit: true, conceptSelection: true, language: 'en' }),
    sendOperation: async (p) => { sent.push(p); return { ok: false, error: 'not in this test' }; },
  };
  parent.postMessage = (msg: Record<string, unknown>) => {
    if (typeof msg.method !== 'string') {
      posted.push(JSON.parse(JSON.stringify(msg)));
      return;
    }
    const id = msg.id;
    const answer = answers[msg.method];
    if (!answer) return;
    answer(msg.params).then(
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
        if (!els.has(id)) els.set(id, new FakeEl('div', scrolls));
        return els.get(id);
      },
      createElement: (tag: string) => new FakeEl(tag, scrolls),
      elementFromPoint: () => null,
    },
    window: {
      addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listener = fn; },
      matchMedia: () => ({ matches: false }),
    },
  });
  vm.runInContext(SCRIPT, env);
  const run = (code: string) => vm.runInContext(code, env);
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const refresh = async () => { await (run('refresh()') as Promise<void>); await settle(); };
  const stage = () => run('stage') as FakeEl;
  const emit = (data: Record<string, unknown>) => listener!({ source: parent, data: { aic: 1, ...data } });
  const shown = () => stage().querySelectorAll('.ai-show').map((e) => e.getAttribute('data-ai-show'));
  const at = (sel: string) => stage().querySelector(sel);
  /** 실제 화면처럼 누른 요소에서 바깥으로 click 을 올리고, 마지막에 stage 의 것을 부른다. */
  const press = (target: FakeEl) => {
    let stopped = false;
    const ev = { target, currentTarget: null as FakeEl | null, stopPropagation() { stopped = true; }, preventDefault() {}, ctrlKey: false, metaKey: false, shiftKey: false };
    for (let e: FakeEl | null = target; e && e !== stage(); e = e.parent) {
      const fn = e.listeners.get('click');
      ev.currentTarget = e;
      if (fn) fn(ev);
      if (stopped) return;
    }
    stage().listeners.get('click')?.(ev);
  };
  return { w, s, posted, sent, scrolls, run, refresh, settle, stage, emit, shown, at, press };
}

const clears = (t: { posted: Array<Record<string, unknown>> }) => t.posted.filter((p) => p.event === 'show-clear');

test('ready 에 supports: ["show"] 를 밝힌다', async () => {
  const t = await setup();
  try {
    assert.deepEqual(t.posted[0], { aic: 1, event: 'ready', rendered: true, supports: ['show'] });
  } finally {
    await t.w.storage.close();
  }
});

test('장면의 글 줄: 사실 탭을 보고 있어도 장면 탭으로 옮기고, 접힌 묶음과 줄을 펴서 칠하고 한 번만 스크롤한다. 고른 것과 작업은 그대로다', async () => {
  const t = await setup();
  try {
    // 장면 2 를 묶음에 넣는다. 묶음은 처음에 접혀 있다
    const g = ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'group.add', as: '$장', input: { title: '1장', items: [t.s.$장면2] } }]));
    await t.refresh();
    const read = (await t.w.concept(t.w.human)) as any;
    const body = read.withOthers ?? read.body;
    const line = body.scenes.find((r: any) => r.id === t.s.$장면2).lines[0].id;
    t.run("storyTab = 'fact'");
    t.run(`pickOnly(${JSON.stringify(t.s.$사실)}); render()`);
    assert.equal(t.at(`[data-row="${t.s.$장면2}"]`), null, '사실 탭이라 장면이 없다');

    t.emit({ event: 'show', id: 'a1', targets: [line, 'zz'] });
    assert.equal(t.run('storyTab'), 'scene');
    assert.ok(t.run(`openGroups.has(${JSON.stringify(g.ids.$장)})`), '든 묶음을 폈다');
    assert.deepEqual(t.shown(), [line], '모르는 id 는 칠하지 않는다');
    const el = t.at(`[data-ai-show="${line}"]`)!;
    assert.match(el.className, /\bline\b.*\bai-show\b/);
    assert.deepEqual(t.scrolls, [el], '칠한 글 줄로 스크롤한다');
    assert.equal(t.run('aiShow.placed'), true);
    assert.deepEqual(JSON.parse(t.run('JSON.stringify(pickedIds())')), [t.s.$사실], '사람의 고른 것은 그대로다');
    assert.deepEqual(t.sent, [], '조작을 보내지 않는다');
    // 다시 그려도 다시 스크롤하지 않는다. 같은 id 는 무시한다
    t.run('render()');
    t.emit({ event: 'show', id: 'a1', targets: [t.s.$장면1] });
    assert.equal(t.scrolls.length, 1);
    assert.deepEqual(t.shown(), [line]);
  } finally {
    await t.w.storage.close();
  }
});

test('본문 문단은 본문을 펴서 칠하고, 인물과 관계는 왼쪽 칸을 열어 칠한다. zoom 이 와도 옮기기만 한다', async () => {
  const t = await setup();
  try {
    const a = ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'para.add', as: '$문단', input: { scene: t.s.$장면1, text: '첫 문단' } }]));
    await t.refresh();
    const read = (await t.w.concept(t.w.human)) as any;
    const rel = (read.withOthers ?? read.body).relations[0].id;
    assert.equal(t.run('sideOpen'), false);
    t.emit({ event: 'show', id: 'b1', targets: [a.ids.$문단, t.s.$철수, rel], zoom: true });
    assert.ok(t.run(`openBodies.has(${JSON.stringify(t.s.$장면1)})`), '본문을 폈다');
    assert.equal(t.run('sideOpen'), true, '왼쪽 칸을 열었다');
    assert.deepEqual(t.shown().sort(), [a.ids.$문단, t.s.$철수, rel].sort());
    assert.match(t.at(`[data-ai-show="${a.ids.$문단}"]`)!.className, /\bpara\b/);
    assert.equal(t.at(`[data-ai-show="${t.s.$철수}"]`)!.getAttribute('data-target'), t.s.$철수);
    assert.equal(t.scrolls.length, 1, '한 번만 스크롤한다');
    assert.equal(t.scrolls[0].getAttribute('data-ai-show'), a.ids.$문단, 'targets 의 첫 것으로 스크롤한다');
  } finally {
    await t.w.storage.close();
  }
});

test('목록의 다른 쪽이나 검색이 가린 사실은 그 쪽으로 넘기고 검색을 푼다', async () => {
  const t = await setup();
  try {
    const steps = Array.from({ length: 25 }, (_, i) => ({ op: 'row.add', as: `$f${i}`, input: { list: 'fact', lines: [`사실 ${i}`] } }));
    const a = ok(await t.w.apply(t.w.ai, await t.w.latest(), steps));
    await t.refresh();
    t.run("storyTab = 'fact'; render()");
    assert.equal(t.run('listPage.fact'), 0);
    const far = a.ids.$f23;
    assert.equal(t.at(`[data-row="${far}"]`), null, '둘째 쪽에 있다');
    t.emit({ event: 'show', id: 'c1', targets: [far] });
    assert.equal(t.run('listPage.fact'), 1);
    assert.ok(t.at(`[data-row="${far}"]`)?.className.split(' ').includes('ai-show'));
    // 검색어에 맞지 않는 사실은 검색을 풀고 보인다. 맞는 사실이면 검색을 그대로 둔다
    t.run("listQuery.fact = '사실 1'; listPage.fact = 0; render()");
    t.emit({ event: 'show', id: 'c2', targets: [a.ids.$f12] });
    assert.equal(t.run('listQuery.fact'), '사실 1', '맞는 사실은 검색을 두고 칠한다');
    assert.ok(t.at(`[data-row="${a.ids.$f12}"]`)?.className.split(' ').includes('ai-show'));
    t.emit({ event: 'show', id: 'c3', targets: [a.ids.$f5] });
    assert.equal(t.run('listQuery.fact'), '', '가린 검색은 푼다');
    assert.ok(t.at(`[data-row="${a.ids.$f5}"]`)?.className.split(' ').includes('ai-show'));
  } finally {
    await t.w.storage.close();
  }
});

test('사람이 다른 곳을 누르면 지우고 호스트에 알린다. 칠한 곳 안을 누르면 그대로다. 호스트의 show-clear 는 그 id 일 때만 지운다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    t.emit({ event: 'show', id: 'd1', targets: [t.s.$장면1] });
    const row = () => t.at(`[data-row="${t.s.$장면1}"]`)!;
    t.press(row());
    assert.equal(t.run('aiShow?.id'), 'd1', '칠한 장면 줄 안을 누르면 그대로다');
    assert.deepEqual(clears(t), []);
    t.press(t.at(`[data-row="${t.s.$장면2}"]`)!);
    assert.equal(t.run('aiShow'), null, '다른 장면을 누르면 지운다');
    assert.deepEqual(t.shown(), []);
    assert.deepEqual(clears(t), [{ aic: 1, event: 'show-clear', id: 'd1' }], '지운 id 를 호스트에 알려 띠도 닫게 한다');
    // 빈 곳도 같다
    t.emit({ event: 'show', id: 'd2', targets: [t.s.$장면2] });
    t.press(t.stage());
    assert.equal(t.run('aiShow'), null);
    // 호스트가 보낸 show-clear 는 그 id 일 때만 지우고, 되돌려 보내지 않는다
    t.emit({ event: 'show', id: 'd3', targets: [t.s.$장면2] });
    t.emit({ event: 'show-clear', id: 'd2' });
    assert.equal(t.run('aiShow?.id'), 'd3');
    t.emit({ event: 'show-clear', id: 'd3' });
    assert.equal(t.run('aiShow'), null);
    assert.deepEqual(clears(t).map((p) => p.id), ['d1', 'd2']);
  } finally {
    await t.w.storage.close();
  }
});

test('아직 읽지 않은 record 는 변경을 읽은 뒤에 칠하고 스크롤한다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const a = ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'row.add', as: '$새', input: { list: 'scene', lines: ['새 장면'] } }]));
    t.emit({ event: 'show', id: 'e1', targets: [a.ids.$새] });
    assert.equal(t.run('aiShow.placed'), false, '아직 모르는 장면이다');
    assert.equal(t.scrolls.length, 0);
    await t.refresh();
    assert.equal(t.run('aiShow.placed'), true);
    assert.deepEqual(t.shown(), [a.ids.$새]);
    assert.equal(t.scrolls.length, 1);
  } finally {
    await t.w.storage.close();
  }
});
