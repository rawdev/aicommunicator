// 작업 열기 목록의 휴지통(rawdev 2026-12-11 "작업 지우기는 휴지통으로"). host.js 의 조각을 vm 으로 돌려, 작업 줄의 휴지통 버튼이 이 컴퓨터의
// 사람 화면에만 있는지, 작업 목록 아래의 접힌 칸 "휴지통 (n)" 이 휴지통이 비면 없고 저장소 탭과 찾기를 따르는지, [휴지통으로 옮기기] 의 확인(이름,
// 저장소, 화면 수, 메모 수, 보관 작업을 함께 옮길지)과 막힌 까닭, 이 탭에 열린 작업, [되살리기], [영구 삭제] 의 되돌릴 수 없다는 확인을 본다. 실제
// 화면은 tests/browser/work-start.check.mjs 의 휴지통 단계가 본다. 영구 삭제한 작업(purged)의 거절 글과, 원래 작업의 옮긴 화면 칸이 영구 삭제한
// 보관 작업을 [열기] 대신 "영구 삭제됨" 으로 보이는지도 본다.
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

type FakeNode = { tag: string; props: Record<string, any>; children: Array<FakeNode | string>; checked?: boolean };
const fakeH = (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): FakeNode => ({
  tag,
  props: props ?? {},
  children: (children.flat(Infinity) as unknown[]).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'object' ? (c as FakeNode) : String(c))),
  // 실제 화면의 checkbox 는 checked 속성으로 처음 값이 정해진다
  ...(tag === 'input' && (props as Record<string, unknown> | null)?.type === 'checkbox' ? { checked: Boolean((props as Record<string, unknown>).checked) } : {}),
});
const text = (n: FakeNode | string): string => (typeof n === 'string' ? n : n.children.map(text).join(''));
const walk = (n: FakeNode | string | null): FakeNode[] => (!n || typeof n === 'string' ? [] : [n, ...n.children.flatMap(walk)]);
const find = (n: FakeNode | null, attr: string, value?: string) => walk(n).filter((x) => x.props[attr] !== undefined && (value === undefined || x.props[attr] === value));

const STORAGES = [
  { name: 'Default', kind: 'sqlite', isDefault: true, open: true },
  { name: 'office_sql', kind: 'mssql', isDefault: false, open: true },
];
const at = (n: number) => `2026-12-${String(n).padStart(2, '0')}T00:00:00.000Z`;
const DOCS = [
  { id: 's1~doc-1', title: '여행 계획', storage: 'Default', changedAt: at(1), plugin: 'aic.story' },
  { id: 's2~doc-1', title: '분기 계획', storage: 'office_sql', changedAt: at(4), plugin: 'aic.story' },
];
// 휴지통: 회의 메모(Default), 설계 초안(office_sql)과 그 보관 작업(Default 에 있지만 원래 작업을 따라 office_sql 탭), 분기 계획의 보관 작업(원래 작업은 목록에 있다)
const TRASH = [
  { id: 's1~doc-2', title: '회의 메모', storage: 'Default', createdAt: at(1), deletedAt: at(9), plugin: 'aic.story' },
  { id: 's2~doc-2', title: '설계 초안', storage: 'office_sql', createdAt: at(1), deletedAt: at(8), plugin: 'aic.story' },
  { id: 's1~doc-3', title: '설계 초안 (archive)', storage: 'Default', createdAt: at(2), deletedAt: at(8), plugin: 'aic.story', archiveOf: 's2~doc-2' },
  { id: 's1~doc-4', title: '분기 계획 (archive)', storage: 'Default', createdAt: at(2), deletedAt: at(7), plugin: 'aic.story', archiveOf: 's2~doc-1' },
];

interface Opts {
  language?: 'ko' | 'en';
  local?: boolean;
  trash?: unknown[] | undefined;
  open?: string | null;
  answers?: unknown[];
  confirms?: Array<boolean | ((extra: FakeNode | undefined) => boolean)>;
}

function load(opts: Opts = {}) {
  const l = hostLang(opts.language ?? 'ko');
  const requests: Array<{ path: string; body: unknown }> = [];
  const dialogs: Array<{ text: string; lines: string[]; opts: Record<string, any> }> = [];
  const statuses: Array<[string, boolean]> = [];
  const calls: string[] = [];
  const answers = [...(opts.answers ?? [])];
  const confirms = [...(opts.confirms ?? [])];
  const moved = { hidden: true, head: '', rows: [] as FakeNode[] };
  const env = vm.createContext({
    ...l,
    lang: opts.language ?? 'ko',
    h: fakeH,
    localStorage: { getItem: () => null, setItem: () => undefined },
    documentId: opts.open ?? null,
    homeData: { local: opts.local ?? true, documents: DOCS, storages: STORAGES, plugins: [], features: { workExport: true }, ...('trash' in opts ? (opts.trash === undefined ? {} : { trash: opts.trash }) : { trash: TRASH }) },
    storageList: [],
    workDocs: [],
    movedScreens: {
      set hidden(v: boolean) {
        moved.hidden = v;
      },
    },
    movedHead: {
      set textContent(v: string) {
        moved.head = v;
      },
    },
    movedList: {
      replaceChildren: (...rows: FakeNode[]) => {
        moved.rows = rows;
      },
    },
    homeState: { query: '', trashOpen: false, trashBusy: null },
    DEFAULT_STORAGE_NAMES: ['Default'],
    iconButton: (icon: string, title: string, onClick: () => void, extra: Record<string, unknown> = {}) => fakeH('button', { type: 'button', class: 'icon-btn', title, 'aria-label': title, 'data-icon': icon, on: { click: onClick }, ...extra }),
    kindIcon: () => null,
    storageLabelOf: (n: string) => (n === 'Default' ? l.t('로컬') : n),
    whenText: (iso: string) => iso,
    workWhen: (iso: string) => iso.slice(5, 10),
    exportWork: () => undefined,
    chooseWorkFolder: () => undefined,
    toggleArchives: () => undefined,
    openWork: (id: string) => {
      calls.push(`openWork ${id}`);
    },
    STORAGE_REFUSALS: () => ({}),
    TRANSFER_REFUSALS: () => ({}),
    renderHome: () => {
      calls.push('renderHome');
    },
    refreshDocuments: async () => {
      calls.push('refreshDocuments');
    },
    setStatus: (s: string, error = false) => {
      statuses.push([s, error]);
    },
    confirmDialog: async (txt: string, lines: string[], o: Record<string, any> = {}) => {
      dialogs.push({ text: txt, lines: [...lines], opts: o });
      const next = confirms.shift() ?? false;
      return typeof next === 'function' ? next(o.extra) : next;
    },
    api: async (path: string, init: { body?: string } = {}) => {
      requests.push({ path, body: init.body ? JSON.parse(init.body) : null });
      const a = answers.shift();
      if (a instanceof Error) throw a;
      return a;
    },
  });
  const code = [
    slice('function localScreen() {', '\n/**\n * 원격 화면에서'),
    slice('const homeStorages = () =>', 'const homeRoot = () =>'),
    slice('// ---- 작업 열기 목록의 저장소 탭', '// ---- 작업 열기 목록의 저장소 탭 끝 ----'),
    slice('// ---- 작업 열기 목록의 휴지통', '// ---- 작업 열기 목록의 휴지통 끝 ----'),
    slice('/** 작업 한 줄.', 'async function openWork(id)'),
    slice('function refusalText(res) {', '\n/**\n * 저장소 화면의 거절'),
    slice('/**\n * 보관 작업으로 옮긴 화면 칸', '/** 작업의 이름.'),
    slice('function workTitleOf(id) {', '// ---- 화면 그룹, 고르기'),
  ].join('\n');
  vm.runInContext(code, env);
  const e = env as unknown as Record<string, any>;
  return { e, requests, dialogs, statuses, calls, moved, warnings: l.warnings };
}

test('작업 줄의 휴지통 버튼: 이 컴퓨터의 사람 화면에만 있고(위험 표시), 원격 화면과 휴지통을 주지 않는 옛 코어에는 없다', () => {
  const rowButtons = (m: ReturnType<typeof load>) => find(m.e.workRowView(DOCS[0], ''), 'data-work-trash');
  const local = load();
  const [b] = rowButtons(local);
  assert.deepEqual([b.props['data-work-trash'], b.props.class, b.props.title, b.props['aria-label'], b.props['data-icon']], [
    's1~doc-1',
    'icon-btn danger',
    '휴지통으로 옮기기(휴지통에서 되살릴 수 있습니다)',
    '여행 계획 휴지통으로 옮기기',
    'trash',
  ]);
  assert.deepEqual(rowButtons(load({ local: false })), [], '원격 화면');
  assert.deepEqual(rowButtons(load({ trash: undefined })), [], '휴지통을 주지 않는 코어');
  assert.equal(load({ local: false }).e.trashView('', ''), null, '원격 화면에는 휴지통 칸도 없다');
});

test('휴지통 칸: 휴지통이 비면 없고, 처음에는 접힌 "휴지통 (n)" 이며 펼치면 최근에 옮긴 것이 앞이고 줄마다 [되살리기] 와 [영구 삭제] 가 있다', () => {
  assert.equal(load({ trash: [] }).e.trashView('', ''), null, '빈 휴지통');
  const m = load();
  const closed: FakeNode = m.e.trashView('', '');
  const toggle = find(closed, 'data-home-trash-toggle')[0];
  assert.deepEqual([toggle.props['aria-expanded'], text(toggle)], ['false', '▸ 휴지통 (4)']);
  assert.deepEqual(find(closed, 'data-trash-row'), [], '접혀 있으면 줄을 그리지 않는다');
  toggle.props.on.click();
  assert.equal(m.e.homeState.trashOpen, true);
  assert.deepEqual(m.calls, ['renderHome']);
  const opened: FakeNode = m.e.trashView('', '');
  assert.equal(find(opened, 'data-home-trash-toggle')[0].props['aria-expanded'], 'true');
  const rows = find(opened, 'data-trash-row');
  assert.deepEqual(
    rows.map((r) => r.props['data-trash-row']),
    ['s1~doc-2', 's2~doc-2', 's1~doc-3', 's1~doc-4'],
  );
  assert.deepEqual(
    rows.map((r) => walk(r).filter((n) => n.tag === 'button').map((b) => [text(b), b.props.class])),
    rows.map(() => [
      ['되살리기', 'btn'],
      ['영구 삭제', 'btn danger'],
    ]),
  );
  assert.ok(text(rows[2]).includes('보관 작업'), '보관 작업은 표시가 붙는다');
  assert.deepEqual(find(opened, 'data-work'), [], '휴지통의 줄은 여는 버튼이 없다');
});

test('휴지통 칸: 저장소 탭을 따른다. 보관 작업은 원래 작업(휴지통이나 작업 목록에 있는 것)의 탭을 따르고, 찾는 글이 있으면 그 글이 든 수다', () => {
  const m = load();
  m.e.homeState.trashOpen = true;
  const ids = (tab: string, q = '') => find(m.e.trashView(tab, q), 'data-trash-row').filter((r) => !r.props.hidden).map((r) => r.props['data-trash-row']);
  assert.deepEqual(ids('Default'), ['s1~doc-2']);
  assert.deepEqual(ids('office_sql'), ['s2~doc-2', 's1~doc-3', 's1~doc-4'], 'Default 에 있는 두 보관 작업은 원래 작업의 저장소(office_sql) 탭이다');
  assert.equal(text(find(m.e.trashView('office_sql', '설계'), 'data-home-trash-toggle')[0]), '▾ 휴지통 (2)');
  assert.deepEqual(ids('office_sql', '설계'), ['s2~doc-2', 's1~doc-3']);
  // 그 탭에 휴지통의 작업이 없으면 칸이 없다
  const one = load({ trash: [TRASH[0]] });
  assert.equal(one.e.trashView('office_sql', ''), null);
  assert.ok(one.e.trashView('Default', ''));
});

test('찾기 칸: 휴지통의 줄도 숨기고 휴지통 칸의 수를 바꾼다', () => {
  const m = load();
  const row = (id: string) => ({ hidden: false, getAttribute: () => id });
  const trashRows = TRASH.map((w) => row(w.id));
  const label = { textContent: '?' };
  m.e.homeRoot = () => ({
    querySelectorAll: (sel: string) => (sel === '[data-trash-row]' ? trashRows : []),
    querySelector: (sel: string) => (sel === '[data-home-trash-label]' ? label : null),
  });
  m.e.homeState.query = '설계';
  m.e.filterWorks();
  assert.deepEqual(trashRows.filter((r) => !r.hidden).length, 2);
  assert.equal(label.textContent, '휴지통 (2)');
  m.e.homeState.query = '';
  m.e.filterWorks();
  assert.equal(label.textContent, '휴지통 (4)');
});

const PLAN = { document: { id: 's1~doc-1', title: '여행 계획', storage: 'Default', screens: 3, memos: 5 }, archives: [], blocked: null };

test('[휴지통으로 옮기기]: 코어의 확인(이름, 저장소, 화면 수, 메모 수)을 보이고, 고르면 confirm 을 보낸 뒤 목록을 다시 읽는다. 취소하면 보내지 않는다', async () => {
  const m = load({ answers: [{ ok: true, plan: PLAN }, { ok: true, trashed: ['s1~doc-1'], deletedAt: at(10) }], confirms: [true] });
  await m.e.trashWork(DOCS[0]);
  assert.deepEqual(m.requests, [
    { path: '/api/documents/s1~doc-1/trash', body: {} },
    { path: '/api/documents/s1~doc-1/trash', body: { confirm: true, withArchives: true } },
  ]);
  assert.equal(m.dialogs.length, 1);
  const d = m.dialogs[0];
  assert.equal(d.text, '"여행 계획" 작업을 휴지통으로 옮깁니다. 휴지통에서 되살릴 수 있습니다.');
  assert.deepEqual(d.lines, ['저장소: 로컬', '화면 3개, 메모 5개', '휴지통으로 옮기기 전에 파일로 남기려면 취소하고 이 줄의 내보내기 버튼을 누릅니다']);
  assert.equal(d.opts.ok, '휴지통으로 옮기기');
  assert.equal(d.opts.extra, undefined, '보관 작업이 없으면 고르는 칸이 없다');
  assert.deepEqual(m.statuses, [['휴지통으로 옮겼습니다: 여행 계획', false]]);
  assert.ok(m.calls.includes('refreshDocuments'));
  assert.equal(m.e.homeState.trashBusy, null);

  const cancel = load({ answers: [{ ok: true, plan: PLAN }], confirms: [false] });
  await cancel.e.trashWork(DOCS[0]);
  assert.equal(cancel.requests.length, 1, '취소하면 옮기지 않는다');
  assert.deepEqual(cancel.statuses, []);
});

test('[휴지통으로 옮기기]: 보관 작업이 있으면 "보관 작업도 함께 휴지통으로" 칸이 켜진 채로 나오고, 끄면 withArchives false 를 보낸다', async () => {
  const plan = { ...PLAN, archives: [{ id: 's1~doc-9', title: '여행 계획 (archive)', storage: 'Default', screens: 2, memos: 1 }] };
  const uncheck = (extra: FakeNode | undefined) => {
    const box = find(extra ?? null, 'data-trash-with-archives')[0];
    assert.equal(box.checked, true, '기본은 함께');
    assert.equal(text(extra!), ' 보관 작업도 함께 휴지통으로');
    box.checked = false;
    return true;
  };
  const m = load({ answers: [{ ok: true, plan }, { ok: true, trashed: ['s1~doc-1'], deletedAt: at(10) }], confirms: [uncheck] });
  await m.e.trashWork(DOCS[0]);
  assert.ok(m.dialogs[0].lines.includes('보관 작업: 여행 계획 (archive)(화면 2개, 메모 1개)'));
  assert.deepEqual(m.requests[1].body, { confirm: true, withArchives: false });

  const both = load({ answers: [{ ok: true, plan }, { ok: true, trashed: ['s1~doc-1', 's1~doc-9'], deletedAt: at(10) }], confirms: [true] });
  await both.e.trashWork(DOCS[0]);
  assert.deepEqual(both.requests[1].body, { confirm: true, withArchives: true });
  assert.deepEqual(both.statuses, [['휴지통으로 옮겼습니다: 여행 계획(보관 작업 1개와 함께)', false]]);
});

test('[휴지통으로 옮기기]: 누가 열어 두었거나 AI 가 커서를 쥐었으면 묻지 않고 까닭을 보인다. 이 탭에 열린 작업은 코어에 묻지 않고 알린다', async () => {
  const open = load({ answers: [{ ok: true, plan: { ...PLAN, blocked: { reason: 'work_open', document: 's1~doc-1', names: ['Pia'] } } }] });
  await open.e.trashWork(DOCS[0]);
  assert.equal(open.dialogs.length, 0);
  assert.equal(open.requests.length, 1);
  assert.deepEqual(open.statuses, [['휴지통으로 옮기지 못했습니다: 지금 이 작업을 연 화면이 있어 하지 않았습니다(Pia). 그 화면에서 다른 작업을 열거나 화면을 닫은 뒤 다시 합니다', true]]);
  const cursor = load({ answers: [{ ok: true, plan: { ...PLAN, blocked: { reason: 'ai_cursor', document: 's1~doc-1' } } }] });
  await cursor.e.trashWork(DOCS[0]);
  assert.match(cursor.statuses[0][0], /AI 가 이 작업을 고치는 중이라/);
  // 확인 뒤 그 사이 막힌 것도(코어의 거절) 까닭을 보인다
  const late = load({ answers: [{ ok: true, plan: PLAN }, { ok: false, error: 'INVALID_STATE', reason: 'ai_cursor', details: { document: 's1~doc-1' } }], confirms: [true] });
  await late.e.trashWork(DOCS[0]);
  assert.match(late.statuses[0][0], /^휴지통으로 옮기지 못했습니다: AI 가 이 작업을 고치는 중이라/);
  assert.equal(late.statuses[0][1], true);

  const mine = load({ open: 's1~doc-1', confirms: [true] });
  await mine.e.trashWork(DOCS[0]);
  assert.deepEqual(mine.requests, [], '이 탭에 열린 작업은 코어에 묻지 않는다');
  assert.equal(mine.dialogs[0].text, '이 탭에 열려 있는 작업이라 휴지통으로 옮기지 않습니다. 다른 작업을 연 뒤 다시 합니다.');
  assert.deepEqual([mine.dialogs[0].opts.noCancel, mine.dialogs[0].opts.danger], [true, false]);
});

test('[되살리기] 는 묻지 않고 되살린 뒤 목록을 다시 읽는다. [영구 삭제] 는 되돌릴 수 없다고 한 번 더 묻고 작업 폴더의 파일은 지우지 않는다고 알린다', async () => {
  const back = load({ answers: [{ ok: true, restored: ['s2~doc-2', 's1~doc-3'] }] });
  await back.e.restoreWork(TRASH[1]);
  assert.deepEqual(back.requests, [{ path: '/api/documents/s2~doc-2/trash/restore', body: {} }]);
  assert.deepEqual(back.statuses, [['되살렸습니다: 설계 초안(보관 작업 1개와 함께)', false]]);
  assert.ok(back.calls.includes('refreshDocuments'));

  const purgePlan = { document: { id: 's2~doc-2', title: '설계 초안', storage: 'office_sql', screens: 1, memos: 0 }, archives: [{ id: 's1~doc-3', title: '설계 초안 (archive)' }] };
  const gone = load({ answers: [{ ok: true, plan: purgePlan }, { ok: true, purged: ['s2~doc-2', 's1~doc-3'], rows: 40, largeFiles: 0 }], confirms: [true] });
  await gone.e.purgeWork(TRASH[1]);
  assert.deepEqual(gone.requests, [
    { path: '/api/documents/s2~doc-2/trash/purge', body: {} },
    { path: '/api/documents/s2~doc-2/trash/purge', body: { confirm: true } },
  ]);
  const d = gone.dialogs[0];
  assert.equal(d.text, '"설계 초안" 작업을 영구 삭제합니다. 되돌릴 수 없습니다.');
  assert.deepEqual(d.lines, ['저장소: office_sql', '화면 1개, 메모 0개', '함께 지울 보관 작업: 설계 초안 (archive)', '작업 폴더의 파일은 지우지 않습니다']);
  assert.equal(d.opts.ok, '영구 삭제');
  assert.notEqual(d.opts.danger, false, '위험 표시의 버튼이다');
  assert.deepEqual(gone.statuses, [['영구 삭제했습니다: 설계 초안', false]]);

  const kept = load({ answers: [{ ok: true, plan: purgePlan }], confirms: [false] });
  await kept.e.purgeWork(TRASH[1]);
  assert.equal(kept.requests.length, 1, '취소하면 지우지 않는다');
  const refused = load({ answers: [{ ok: false, reason: 'archive_live', details: { archives: [] } }] });
  await refused.e.purgeWork(TRASH[1]);
  assert.match(refused.statuses[0][0], /^영구 삭제하지 못했습니다: 휴지통 밖에 이 작업의 보관 작업이 있어/);
});

test('휴지통의 거절과 버튼의 글은 영어 화면에서 영어다', async () => {
  const m = load({ language: 'en', answers: [{ ok: true, plan: { ...PLAN, blocked: { reason: 'work_open', document: 's1~doc-1', names: ['Pia'] } } }] });
  m.e.homeState.trashOpen = true;
  const view: FakeNode = m.e.trashView('', '');
  assert.equal(text(find(view, 'data-home-trash-toggle')[0]), '▾ Trash (4)');
  assert.deepEqual(walk(find(view, 'data-trash-row')[0]).filter((n) => n.tag === 'button').map(text), ['Restore', 'Delete permanently']);
  await m.e.trashWork(DOCS[0]);
  assert.equal(m.statuses[0][0], 'Could not move it to the trash: A screen has this work open now (Pia), so nothing was done. Open another work there or close that screen, then try again');
  for (const reason of ['in_trash', 'already_in_trash', 'not_in_trash', 'purged', 'ai_cursor', 'archive_live', 'archive_in_trash']) {
    assert.doesNotMatch(m.e.refusalText({ reason, details: {} }), /[가-힣]/, reason);
  }
  assert.deepEqual(m.warnings, [], '사전에 없는 글이 없다');
});

test('영구 삭제한 작업(purged)의 거절: 되살리기와 영구 삭제가 그 까닭을 보이고 목록을 다시 읽는다', async () => {
  const purged = { ok: false, error: 'TARGET_NOT_FOUND', reason: 'purged', summary: 'Work s1~doc-2 was deleted permanently', details: { document: 's1~doc-2', purgedAt: at(10) } };
  const back = load({ answers: [purged] });
  await back.e.restoreWork(TRASH[0]);
  assert.deepEqual(back.statuses, [['되살리지 못했습니다: 영구 삭제된 작업입니다. 열거나 되살릴 수 없습니다. 화면을 다시 읽습니다', true]]);
  assert.ok(back.calls.includes('refreshDocuments'), '다른 화면이나 다른 컴퓨터가 지웠으므로 목록을 다시 읽는다');
  const gone = load({ answers: [purged] });
  await gone.e.purgeWork(TRASH[0]);
  assert.deepEqual(gone.statuses, [['영구 삭제하지 못했습니다: 영구 삭제된 작업입니다. 열거나 되살릴 수 없습니다. 화면을 다시 읽습니다', true]]);
  assert.ok(gone.calls.includes('refreshDocuments'));
  assert.equal(gone.dialogs.length, 0, '묻지 않는다');
  const moving = load({ answers: [purged] });
  await moving.e.trashWork(DOCS[0]);
  assert.ok(moving.calls.includes('refreshDocuments'));
  assert.equal(load({ language: 'en' }).e.refusalText(purged), 'This work was deleted permanently. It cannot be opened or restored. Reading the screen again');
});

test('보관 작업으로 옮긴 화면 칸: 보관 작업을 영구 삭제했으면(movedTo.purged) [열기] 대신 "영구 삭제됨" 이다', () => {
  const m = load();
  const instances = [
    { id: 'p1', title: '1화', active: true },
    { id: 'p2', title: '2화', active: false, movedTo: { document: 's1~doc-4', instance: 'p1' } },
    { id: 'p3', title: '3화', active: false, movedTo: { document: 's1~doc-9', instance: 'p1', purged: true } },
  ];
  m.e.renderMovedScreens(instances, [null, null, null]);
  assert.equal(m.moved.hidden, false);
  assert.equal(m.moved.head, '보관 작업으로 옮긴 화면 (2)');
  const [live, gone] = m.moved.rows;
  const open = find(live, 'data-moved-open');
  assert.deepEqual([open.length, text(open[0])], [1, '열기']);
  open[0].props.on.click();
  assert.deepEqual(m.calls, ['openWork s1~doc-4']);
  assert.deepEqual(find(gone, 'data-moved-open'), [], '영구 삭제한 보관 작업은 열지 않는다');
  const mark = find(gone, 'data-moved-purged', 's1~doc-9');
  assert.deepEqual([mark.length, mark[0].tag, text(mark[0])], [1, 'span', '영구 삭제됨']);
  assert.match(text(gone), /보관 작업 s1~doc-9 의 p1/, '이름을 모르는 보관 작업은 id 로 보인다');
  const en = load({ language: 'en' });
  en.e.renderMovedScreens(instances, [null, null, null]);
  assert.equal(text(find(en.moved.rows[1], 'data-moved-purged')[0]), 'Deleted permanently');
  assert.deepEqual(en.warnings, []);
});
