// 작업 열기 목록의 저장소 탭(rawdev 2026-12-11 "목록이 길어 쓰기 어렵다"). host.js 의 탭 조각을 vm 으로 돌려, 탭에 나오는 저장소와 차례,
// 탭마다의 작업 수(보관 작업은 원래 작업을 따르고 따로 넣지 않는다), 찾는 글이 있을 때의 수, 이 브라우저에 기억한 탭과 기억한 저장소에 작업이
// 없을 때의 [전체], 탭 버튼의 role 과 aria-selected, 화살표 키, 찾기 칸이 칸을 다시 그리지 않고 탭의 수를 바꾸는지를 본다. 처음 화면의 저장
// 위치에 둔 [목록에서 빼기](전체 설정의 저장소 줄과 같은 요청과 확인)도 본다. 실제 화면은 tests/browser/work-start.check.mjs 의 마지막 두 단계가
// 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { hostLang } from './host-lang.ts';

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');

function slice(from: string, to: string) {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a > 0 && b > a, `host.js 에서 ${from} 을 찾는다`);
  return HOST.slice(a, b);
}

type FakeNode = { tag: string; props: Record<string, any>; children: Array<FakeNode | string> };
const fakeH = (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): FakeNode => ({
  tag,
  props: props ?? {},
  children: (children.flat(Infinity) as unknown[]).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'object' ? (c as FakeNode) : String(c))),
});
const text = (n: FakeNode | string): string => (typeof n === 'string' ? n : n.children.map(text).join(''));

// 저장소 셋 가운데 team_pg 에는 작업이 없다. gone_store 는 저장소 목록에 없는 이름이다(목록을 읽은 뒤 지웠다)
const STORAGES = [
  { name: 'Default', kind: 'sqlite', isDefault: true, open: true },
  { name: 'team_pg', kind: 'postgres', isDefault: false, open: true },
  { name: 'office_sql', kind: 'mssql', isDefault: false, open: true },
];
const at = (n: number) => `2026-12-${String(n).padStart(2, '0')}T00:00:00.000Z`;
const DOCS = [
  { id: 's1~doc-1', title: '여행 계획', storage: 'Default', changedAt: at(1) },
  { id: 's1~doc-2', title: '회의 메모', storage: 'Default', changedAt: at(5) },
  { id: 's1~doc-3', title: '장보기', storage: 'Default', changedAt: at(3) },
  { id: 's2~doc-1', title: '분기 계획', storage: 'office_sql', changedAt: at(4) },
  { id: 's2~doc-2', title: '설계 초안', storage: 'office_sql', changedAt: at(2) },
  // 보관 작업은 원래 작업(office_sql 의 분기 계획)을 따른다. 저장소를 일부러 다르게 두어 원래 작업을 따르는지 본다
  { id: 's1~doc-4', title: '분기 계획 (archive)', storage: 'Default', changedAt: at(6), archiveOf: 's2~doc-1' },
  { id: 's9~doc-1', title: '옛 메모', storage: 'gone_store', changedAt: at(7) },
];

function load(opts: { language?: 'ko' | 'en'; remembered?: string | null; localStorageBroken?: boolean; docs?: unknown[] } = {}) {
  const l = hostLang(opts.language ?? 'ko');
  const saved = new Map<string, string>();
  if (opts.remembered !== undefined && opts.remembered !== null) saved.set('aic.home.storageTab', opts.remembered);
  const localStorage = opts.localStorageBroken
    ? {
        getItem: () => {
          throw new Error('막힘');
        },
        setItem: () => {
          throw new Error('막힘');
        },
      }
    : { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, String(v)) };
  let renders = 0;
  const focused: string[] = [];
  const env = vm.createContext({
    ...l,
    lang: opts.language ?? 'ko',
    h: fakeH,
    localStorage,
    CSS: { escape: (s: string) => s },
    homeData: { documents: opts.docs ?? DOCS, storages: STORAGES },
    storageList: [],
    homeState: { query: '' },
    renderHome: () => {
      renders += 1;
    },
    homeRoot: () => ({ querySelector: (sel: string) => ({ focus: () => focused.push(sel) }) }),
  });
  const code = [
    slice('function storageLabel(s) {', 'const PROVIDERS = '),
    slice('const homeStorages = () =>', 'const homeRoot = () =>'),
    slice('// ---- 작업 열기 목록의 저장소 탭', '// ---- 작업 열기 목록의 저장소 탭 끝 ----'),
    slice('/**\n * 찾기 칸.', 'async function openWork(id)'),
  ].join('\n');
  vm.runInContext(`${code}\nthis.api = { homeWorks, storageTabNames, storageTabNow, storageTabCount, chooseStorageTab, storageTabsView, filterWorks, choice: () => storageTabChoice, ALL_STORAGES };`, env);
  const api = (env as unknown as { api: Record<string, any> }).api;
  return { api, env: env as unknown as Record<string, any>, saved, renders: () => renders, focused, warnings: l.warnings };
}

test('저장소 탭: 작업이 있는 저장소만 저장 위치의 차례로 나오고, 목록에 없는 저장소 이름은 뒤에 둔다. 보관 작업은 윗줄에 넣지 않는다', () => {
  const { api } = load();
  const { works, archivesOf } = api.homeWorks();
  // vm 안에서 만든 배열은 원형이 달라 펼쳐서 견준다
  assert.deepEqual(
    [...works.map((w: { id: string }) => w.id)],
    ['s9~doc-1', 's1~doc-2', 's2~doc-1', 's1~doc-3', 's2~doc-2', 's1~doc-1'],
    '최근에 고친 것이 앞이고 보관 작업은 빠진다',
  );
  assert.deepEqual([...archivesOf.keys()], ['s2~doc-1']);
  assert.deepEqual([...api.storageTabNames(works)], ['Default', 'office_sql', 'gone_store'], 'team_pg 는 작업이 없어 빠진다');
  // 탭의 수는 윗줄 작업이다. 보관 작업은 Default 에 있어도 Default 의 수에 넣지 않는다
  assert.deepEqual(
    ['', 'Default', 'office_sql', 'gone_store'].map((tab) => api.storageTabCount(works, tab, '')),
    [6, 3, 2, 1],
  );
  // 찾는 글이 있으면 그 글이 이름에 든 작업만이다
  assert.deepEqual(
    ['', 'Default', 'office_sql', 'gone_store'].map((tab) => api.storageTabCount(works, tab, '계획')),
    [2, 1, 1, 0],
  );
  assert.deepEqual(
    ['', 'Default', 'office_sql', 'gone_store'].map((tab) => api.storageTabCount(works, tab, '메모')),
    [2, 1, 0, 1],
  );
});

test('저장소 탭: 기억한 탭을 다시 쓰고, 기억한 저장소에 작업이 없거나 저장소가 하나뿐이면 [전체] 다. 기억은 그대로 둔다', () => {
  const names = ['Default', 'office_sql'];
  assert.equal(load({ remembered: 'office_sql' }).api.storageTabNow(names), 'office_sql');
  assert.equal(load().api.storageTabNow(names), '', '기억이 없으면 [전체]');
  const gone = load({ remembered: 'team_pg' });
  assert.equal(gone.api.storageTabNow(names), '', '작업이 없는 저장소');
  assert.equal(gone.api.storageTabNow(['Default', 'office_sql', 'team_pg']), 'team_pg', '그 저장소에 작업이 다시 생기면 그 탭이다');
  assert.equal(gone.saved.get('aic.home.storageTab'), 'team_pg', '[전체] 를 보였다고 기억을 지우지 않는다');
  assert.equal(load({ remembered: 'office_sql' }).api.storageTabNow(['office_sql']), '', '저장소가 하나면 탭이 없고 모두 보인다');
  assert.equal(load({ localStorageBroken: true }).api.choice(), '', 'localStorage 를 읽지 못하면 [전체]');
});

test('저장소 탭: 고르면 이 브라우저에 기억하고 다시 그린다. 기억하지 못해도 지금 화면에서는 그 탭이다', () => {
  const m = load();
  m.api.chooseStorageTab('office_sql');
  assert.equal(m.api.choice(), 'office_sql');
  assert.equal(m.saved.get('aic.home.storageTab'), 'office_sql');
  assert.equal(m.renders(), 1);
  m.api.chooseStorageTab('');
  assert.equal(m.saved.get('aic.home.storageTab'), '', '[전체] 도 기억한다');
  const broken = load({ localStorageBroken: true });
  broken.api.chooseStorageTab('office_sql');
  assert.equal(broken.api.choice(), 'office_sql');
  assert.equal(broken.renders(), 1);
});

test('저장소 탭: role="tablist" 안의 role="tab" 버튼이고, 고른 탭만 aria-selected 다. 이름은 화면의 언어로 보이고 수가 붙는다', () => {
  for (const [language, all, local] of [
    ['ko', '전체', '로컬'],
    ['en', 'All', 'Local'],
  ] as const) {
    const { api, warnings } = load({ language });
    const { works } = api.homeWorks();
    const view: FakeNode = api.storageTabsView(api.storageTabNames(works), 'office_sql', works, '');
    assert.equal(view.props.role, 'tablist');
    assert.equal(view.props['aria-label'], language === 'ko' ? '저장소별 작업' : 'Works by storage');
    const tabs = view.children as FakeNode[];
    assert.deepEqual(
      tabs.map((b) => [b.tag, b.props.type, b.props.role, b.props['data-home-storage-tab'], b.props['aria-selected'], text(b)]),
      [
        ['button', 'button', 'tab', '', 'false', `${all} 6`],
        ['button', 'button', 'tab', 'Default', 'false', `${local} 3`],
        ['button', 'button', 'tab', 'office_sql', 'true', 'office_sql 2'],
        ['button', 'button', 'tab', 'gone_store', 'false', 'gone_store 1'],
      ],
    );
    assert.deepEqual(warnings, [], '사전에 없는 글이 없다');
  }
});

test('저장소 탭: 오른쪽과 왼쪽 화살표는 옆 탭을 고르고 끝에서 돌아가며, Home 과 End 는 처음과 끝이다. 다른 키는 그대로 둔다', () => {
  const m = load();
  const { works } = m.api.homeWorks();
  const view: FakeNode = m.api.storageTabsView(m.api.storageTabNames(works), '', works, '');
  const tabs = view.children as FakeNode[];
  const press = (i: number, key: string) => {
    let prevented = false;
    tabs[i].props.on.keydown({ key, preventDefault: () => (prevented = true) });
    return prevented;
  };
  assert.equal(press(0, 'ArrowRight'), true);
  assert.equal(m.api.choice(), 'Default');
  assert.equal(m.focused.at(-1), '[data-home-storage-tab="Default"]', '고른 탭으로 초점을 옮긴다');
  press(0, 'ArrowLeft');
  assert.equal(m.api.choice(), 'gone_store', '처음에서 왼쪽은 끝이다');
  press(3, 'ArrowRight');
  assert.equal(m.api.choice(), '', '끝에서 오른쪽은 [전체] 다');
  press(1, 'End');
  assert.equal(m.api.choice(), 'gone_store');
  press(2, 'Home');
  assert.equal(m.api.choice(), '');
  const before = m.renders();
  assert.equal(press(1, 'Enter'), false, 'Enter 는 버튼의 click 이 맡는다');
  assert.equal(press(1, 'a'), false);
  assert.equal(m.renders(), before);
  tabs[2].props.on.click();
  assert.equal(m.api.choice(), 'office_sql');
});

test('찾기 칸: 칸을 다시 그리지 않고 줄을 숨기며, 탭의 수를 찾는 글이 든 작업 수로 바꾸고, 고른 탭에 없으면 "없습니다" 줄을 보인다', () => {
  const m = load();
  // 목록에는 고른 탭(office_sql)의 줄만 그려져 있다. 보관 작업은 펼쳤다
  const row = (id: string) => ({ id, hidden: false, getAttribute: () => id });
  const rows = [row('s2~doc-1'), row('s1~doc-4'), row('s2~doc-2')];
  const count = (tab: string) => ({ tab, textContent: '?', getAttribute: () => tab });
  const counts = ['', 'Default', 'office_sql', 'gone_store'].map(count);
  const nomatch = { hidden: true, toggleAttribute: (_: string, on: boolean) => (nomatch.hidden = on) };
  const root = {
    querySelectorAll: (sel: string) => (sel === '[data-work-row]' ? rows : sel === '[data-home-storage-count]' ? counts : []),
    querySelector: (sel: string) => (sel === '[data-home-nomatch]' ? nomatch : null),
  };
  m.env.homeRoot = () => root;
  const type = (q: string) => {
    m.env.homeState.query = q;
    m.api.filterWorks();
    return { shown: rows.filter((r) => !r.hidden).map((r) => r.id), counts: counts.map((c) => c.textContent), nomatch: !nomatch.hidden };
  };
  assert.deepEqual(type('설계'), { shown: ['s2~doc-2'], counts: ['1', '0', '1', '0'], nomatch: false });
  assert.deepEqual(type('메모'), { shown: [], counts: ['2', '1', '0', '1'], nomatch: true }, '다른 탭에 있는 작업은 그 탭의 수로 알 수 있다');
  assert.deepEqual(type('  '), { shown: ['s2~doc-1', 's1~doc-4', 's2~doc-2'], counts: ['6', '3', '2', '1'], nomatch: false }, '글을 지우면 처음 수로 돌아간다');
});

// ---- 처음 화면의 저장 위치에 둔 [목록에서 빼기] ----

const REMOVE_TITLE = '목록에서 빼기: 작업물은 지우지 않고 이 목록에서만 뺍니다';
const walk = (n: FakeNode | string | null): FakeNode[] => (!n || typeof n === 'string' ? [] : [n, ...n.children.flatMap(walk)]);

/** 저장 위치(storagePlaceView)와 removeHomeStorage 를 가짜 요청으로 돌린다. answers 는 차례로 돌려줄 코어의 답(Error 면 던진다)이다. */
function loadPlace(answers: unknown[], local = true) {
  const requests: Array<{ path: string; body: unknown }> = [];
  const calls: string[] = [];
  const env = vm.createContext({
    ...hostLang('ko'),
    lang: 'ko',
    h: fakeH,
    button: (label: string, onClick: () => void, cls = 'btn', extra: Record<string, unknown> = {}) => fakeH('button', { type: 'button', class: cls, on: { click: onClick }, ...extra }, label),
    iconButton: (_icon: string, title: string, onClick: () => void, extra: Record<string, unknown> = {}) => fakeH('button', { type: 'button', class: 'icon-btn', title, 'aria-label': title, on: { click: onClick }, ...extra }),
    dbWaitLine: (s: string) => (s ? fakeH('div', { 'data-db-wait': '' }, s) : null),
    storageLabel: (s: { name: string; isDefault?: boolean }) => (s.isDefault ? '로컬' : s.name),
    homeData: {
      local,
      features: { openFolder: true },
      storages: [
        { name: 'Default', kind: 'sqlite', isDefault: true, open: true, folder: 'C:\\aic\\data' },
        { name: 'office_sql', kind: 'sqlite', isDefault: false, open: true, folder: 'D:\\office' },
        { name: 'team_pg', kind: 'postgres', isDefault: false, open: true },
      ],
    },
    homeState: { copying: null, storageRemove: null },
    openStorageFolder: () => {},
    saveStorageCopy: () => {},
    refusalText: (r: { reason: string }) => `거절: ${r.reason}`,
    api: async (path: string, init: { body?: string } = {}) => {
      requests.push({ path, body: init.body ? JSON.parse(init.body) : null });
      const a = answers.shift();
      if (a instanceof Error) throw a;
      return a;
    },
    refreshStorages: async () => {
      calls.push('refreshStorages');
    },
    refreshDocuments: async () => {
      calls.push('refreshDocuments');
    },
    renderHome: () => {
      calls.push('renderHome');
    },
  });
  vm.runInContext(
    [
      slice('function localScreen() {', '\nlet homeDataKey = null;'),
      slice('function storageFilePath(folder) {', '\n/** 저장소 하나를 파일 하나로 저장한다.'),
      slice('/**\n * 저장 위치의 [목록에서 빼기].', '/** 저장소의 폴더를 이 컴퓨터의 파일 관리자로 연다. */'),
    ].join('\n'),
    env,
  );
  const e = env as unknown as Record<string, any>;
  return { view: () => vm.runInContext('storagePlaceView()', env) as FakeNode | null, remove: (name: string, confirm?: boolean) => e.removeHomeStorage(e.homeData.storages.find((s: { name: string }) => s.name === name), confirm), state: () => e.homeState.storageRemove, requests, calls };
}

test('저장 위치: 기본 저장소가 아닌 줄에만 전체 설정과 같은 [목록에서 빼기] 아이콘 버튼(위험 표시)이 있고, 원격 화면에는 저장 위치가 없다', () => {
  const m = loadPlace([]);
  const rows = walk(m.view()).filter((n) => n.props['data-home-place'] !== undefined);
  assert.deepEqual(
    rows.map((r) => [r.props['data-home-place'], walk(r).filter((b) => b.props['data-home-remove-storage'] !== undefined).map((b) => [b.props['data-home-remove-storage'], b.props.title, b.props.class])]),
    [
      ['Default', []],
      ['office_sql', [['office_sql', REMOVE_TITLE, 'icon-btn danger']]],
      ['team_pg', [['team_pg', REMOVE_TITLE, 'icon-btn danger']]],
    ],
  );
  // 전체 설정의 저장소 줄도 같은 글이다
  assert.ok(HOST.includes(`iconButton('trash', t('${REMOVE_TITLE}'), () => storageAction(s, 'remove')`));
  assert.equal(loadPlace([], false).view(), null);
});

const trashOf = (m: ReturnType<typeof loadPlace>, name: string) => walk(m.view()).find((n) => n.props['data-home-remove-storage'] === name)!;
const confirmOf = (m: ReturnType<typeof loadPlace>, name: string) => walk(m.view()).find((n) => n.props['data-home-confirm-remove'] === name);

test('저장 위치의 [목록에서 빼기]: 작업물이 있으면 코어의 has_documents 로 전체 설정과 같은 확인을 그 줄 아래에 보이고, 확인의 [목록에서 빼기] 로 confirm 을 보내면 저장소 목록과 처음 화면을 다시 읽는다', async () => {
  const m = loadPlace([{ ok: false, error: 'INVALID_INPUT', reason: 'has_documents', details: { documents: 4 } }, { ok: true, removed: 'office_sql', documents: 4 }]);
  await trashOf(m, 'office_sql').props.on.click();
  assert.deepEqual(m.requests, [{ path: '/api/storages/office_sql/remove', body: {} }], '전체 설정과 같은 주소이고, 처음에는 confirm 없이 보낸다');
  assert.deepEqual({ ...m.state() }, { name: 'office_sql', busy: false, documents: 4, error: '' });
  assert.deepEqual(m.calls.filter((c) => c !== 'renderHome'), [], '빼지 않았으니 다시 읽지 않는다');
  const confirm = confirmOf(m, 'office_sql')!;
  assert.ok(confirm, '그 줄 아래의 확인');
  assert.equal(confirmOf(m, 'team_pg'), undefined, '다른 줄에는 없다');
  assert.equal(text(confirm.children[0]), '이 저장소에는 작업물이 4개 있습니다. 목록에서 빼도 작업물은 지워지지 않고 목록에서만 사라집니다. 같은 폴더나 같은 데이터베이스를 다시 더하면 다시 나옵니다.');
  const buttons = walk(confirm).filter((n) => n.tag === 'button');
  assert.deepEqual(buttons.map((b) => [text(b), b.props.class]), [['목록에서 빼기', 'btn danger'], ['그만두기', 'btn']]);
  m.calls.length = 0;
  await buttons[0].props.on.click();
  assert.deepEqual(m.requests[1], { path: '/api/storages/office_sql/remove', body: { confirm: true } });
  assert.deepEqual(m.calls, ['renderHome', 'refreshStorages', 'refreshDocuments', 'renderHome'], '빼는 중을 그리고, 저장소 목록과 처음 화면(/api/home)을 다시 읽고 다시 그린다');
  assert.equal(m.state(), null);
  assert.equal(confirmOf(m, 'office_sql'), undefined);
});

test('저장 위치의 [목록에서 빼기]: [그만두기] 는 보내지 않고 확인만 접는다. 작업물이 없는 저장소는 전체 설정처럼 확인 없이 뺀다', async () => {
  const m = loadPlace([{ ok: false, reason: 'has_documents', details: { documents: 2 } }, { ok: true, removed: 'team_pg', documents: 0 }]);
  await trashOf(m, 'office_sql').props.on.click();
  const cancel = walk(confirmOf(m, 'office_sql')!).find((n) => n.tag === 'button' && text(n) === '그만두기')!;
  cancel.props.on.click();
  assert.equal(m.state(), null);
  assert.equal(confirmOf(m, 'office_sql'), undefined);
  assert.equal(m.requests.length, 1);
  await trashOf(m, 'team_pg').props.on.click();
  assert.deepEqual(m.requests[1], { path: '/api/storages/team_pg/remove', body: {} });
  assert.ok(m.calls.includes('refreshStorages') && m.calls.includes('refreshDocuments'));
  assert.equal(m.state(), null);
});

test('저장 위치의 [목록에서 빼기]: 기다리는 동안 그 줄에 "목록에서 빼는 중입니다" 가 보이고 버튼은 눌리지 않으며, 거절과 실패는 그 줄에 보인다', async () => {
  let answer!: (v: unknown) => void;
  const m = loadPlace([new Promise((r) => (answer = r)), new Error('코어가 500 로 답했습니다')]);
  const pending = m.remove('office_sql');
  assert.equal(m.state().busy, true);
  assert.ok(walk(m.view()).some((n) => n.props['data-db-wait'] !== undefined && text(n) === '목록에서 빼는 중입니다'));
  assert.deepEqual(['office_sql', 'team_pg'].map((name) => trashOf(m, name).props.disabled), [true, true], '빼는 동안 다른 줄의 버튼도 눌리지 않는다');
  await m.remove('team_pg');
  assert.equal(m.requests.length, 1, '빼는 동안 다시 누른 것은 보내지 않는다');
  answer({ ok: false, reason: 'not_listed', details: { name: 'office_sql' } });
  await pending;
  assert.deepEqual({ ...m.state() }, { name: 'office_sql', busy: false, documents: null, error: '거절: not_listed' });
  assert.ok(walk(m.view()).some((n) => n.props.class === 'warn-text' && text(n) === '거절: not_listed'));
  assert.equal(m.calls.includes('refreshStorages'), false);
  await m.remove('office_sql');
  assert.equal(m.state().error, '코어가 500 로 답했습니다');
});
