// 데이터베이스 접속 칸의 기다리는 줄(rawdev 2026-12-09 "db 접속 화면에 waiter가 있어야겠다"). PostgreSQL 넣기, MySQL 과 SQL Server 로그인,
// 저장소 줄의 일(접속 시험, 접속 주소 바꾸기, 다시 열기, 목록에서 빼기)이 코어의 답을 기다리는 동안 [data-db-wait] 줄이 보이고, 답이 오면(거절과
// 작업물이 있어 묻는 경우도) 사라지는지를 host.js 의 조각을 가짜 화면 함수로 돌려 본다. 빨리 오는 답에 번쩍이지 않게 늦게 보이는 것은 CSS 다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { hostLang } from './host-lang.ts';

const DIR = new URL('../../packages/host-ui/src/', import.meta.url);
const HOST = fs.readFileSync(new URL('host.js', DIR), 'utf8');
const HTML = fs.readFileSync(new URL('index.html', DIR), 'utf8');

type FakeNode = { tag: string; props: Record<string, any>; children: Array<FakeNode | string> };
const fakeH = (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): FakeNode => ({
  tag,
  props: props ?? {},
  children: (children.flat(Infinity) as unknown[]).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'object' ? (c as FakeNode) : String(c))),
});
const fakeButton = (label: string, onClick: () => void, cls = 'btn', extra: Record<string, unknown> = {}) => fakeH('button', { type: 'button', class: cls, on: { click: onClick }, ...extra }, label);
const text = (n: FakeNode | string): string => (typeof n === 'string' ? n : n.children.map(text).join(''));
const all = (n: FakeNode | string, pick: (n: FakeNode) => boolean): FakeNode[] => (typeof n === 'string' ? [] : [...(pick(n) ? [n] : []), ...n.children.flatMap((c) => all(c, pick))]);
const waits = (n: FakeNode) => all(n, (x) => 'data-db-wait' in x.props);
const buttonOf = (n: FakeNode, label: string) => {
  const b = all(n, (x) => x.tag === 'button' && text(x) === label)[0];
  assert.ok(b, `[${label}] 버튼이 있다`);
  return b;
};

function slice(from: string, to: string) {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a > 0 && b > a, `host.js 에서 ${from} 을 찾는다`);
  return HOST.slice(a, b);
}

/** 손으로 풀어 주는 코어 요청. 요청마다 하나씩 쌓인다. */
function pendingApi() {
  const calls: Array<{ path: string; resolve: (v: unknown) => void }> = [];
  const api = (path: string) => new Promise((resolve) => calls.push({ path, resolve }));
  return { api, calls };
}

const tick = () => new Promise((r) => setImmediate(r));

function load(language: 'ko' | 'en', extra: Record<string, unknown>) {
  const code = [
    slice('// ---- PostgreSQL 넣기.', '/** [+ 데이터베이스] 의 칸 상태.'),
    slice('/** 저장소 줄의 일마다 기다리는 동안 보이는 글. */', '// ---- 저장소 전체 내보내기와 가져오기'),
  ].join('\n');
  const l = hostLang(language);
  const env = vm.createContext({
    ...l,
    lang: language,
    h: fakeH,
    button: fakeButton,
    refusalText: (r: { reason?: string }) => `refused ${r.reason}`,
    storageTestText: () => 'connected',
    refreshStorages: async () => undefined,
    refreshDocuments: async () => undefined,
    ...extra,
  });
  vm.runInContext(`${code}\nthis.out = { newPgForm, pgFormView, newLoginForm, loginFormView, storageAction };`, env);
  type Fn = (...a: any[]) => any;
  const out = (env as unknown as { out: Record<'newPgForm' | 'pgFormView' | 'newLoginForm' | 'loginFormView' | 'storageAction', Fn> }).out;
  return { ...out, warnings: l.warnings };
}

test('PostgreSQL 넣기: [접속 시험] 과 [더하기] 를 기다리는 동안 기다리는 줄이 보이고, 답이나 거절이 오면 사라진다', async () => {
  const { api, calls } = pendingApi();
  const m = load('ko', { api });
  const form = m.newPgForm();
  const view = () => m.pgFormView(form, () => undefined, () => undefined);
  assert.equal(waits(view()).length, 0, '처음에는 없다');

  buttonOf(view(), '접속 시험').props.on.click();
  const w = waits(view());
  assert.equal(w.length, 1);
  assert.equal(text(w[0]), '접속을 시험하는 중입니다');
  assert.equal(w[0].props.role, 'status');
  assert.equal(w[0].props['aria-live'], 'polite');
  assert.ok(all(w[0], (x) => x.props.class === 'spin').length === 1, '도는 표시가 있다');
  assert.equal(buttonOf(view(), '더하기').props.disabled, true, '버튼은 그대로 잠긴다');
  calls[0].resolve({ ok: true });
  await tick();
  assert.equal(waits(view()).length, 0);
  assert.equal(form.busy, false);

  buttonOf(view(), '더하기').props.on.click();
  assert.equal(text(waits(view())[0]), '접속해서 저장소를 더하는 중입니다');
  calls[1].resolve({ ok: false, reason: 'login_failed' });
  await tick();
  assert.equal(waits(view()).length, 0, '거절에도 사라진다');
  assert.equal(form.error, 'refused login_failed');
});

test('로그인 칸: [로그인], [더하기], 로그인 바꾸기의 [바꾸기] 를 기다리는 동안 그 일의 글이 보인다', async () => {
  const { api, calls } = pendingApi();
  const m = load('ko', { api });
  const form = m.newLoginForm('mssql');
  const view = () => m.loginFormView(form, () => undefined, {});

  buttonOf(view(), '로그인').props.on.click();
  assert.equal(text(waits(view())[0]), '로그인하는 중입니다');
  assert.equal(calls[0].path, '/api/storages/databases');
  calls[0].resolve({ ok: true, databases: ['aic'], listed: true });
  await tick();
  assert.equal(waits(view()).length, 0);

  buttonOf(view(), '더하기').props.on.click();
  assert.equal(text(waits(view())[0]), '접속해서 저장소를 더하는 중입니다');
  calls[1].resolve({ ok: true, storage: { name: 'ms1' } });
  await tick();
  assert.equal(waits(view()).length, 0);

  const change = m.newLoginForm('mysql', { host: 'db.test', port: 3306, user: 'u', database: 'aic' });
  const changeView = () => m.loginFormView(change, () => undefined, { storage: 'my1' });
  buttonOf(changeView(), '바꾸기').props.on.click();
  assert.equal(text(waits(changeView())[0]), '로그인을 바꾸는 중입니다');
  calls[2].resolve({ ok: false, reason: 'login_failed' });
  await tick();
  assert.equal(waits(changeView()).length, 0, '거절에도 사라진다');
});

test('저장소 줄의 일: 기다리는 동안 row.waiting 에 그 일의 글이 있고, 작업물이 있어 묻는 경우와 거절에도 비운다', async () => {
  const { api, calls } = pendingApi();
  const settings = { row: {} as Record<string, any> };
  const m = load('en', { api, settings, renderSettings: () => undefined });
  const s = { name: 'pg1' };
  const cases: Array<[string, string, unknown]> = [
    ['test', 'Testing the connection', { ok: true }],
    ['dsn', 'Changing the connection address', { ok: false, reason: 'login_failed' }],
    ['reopen', 'Reopening', { ok: true }],
    ['remove', 'Removing from the list', { ok: false, reason: 'has_documents', details: { documents: 3 } }],
  ];
  for (const [i, [action, waiting, answer]] of cases.entries()) {
    const done = m.storageAction(s, action);
    assert.equal(settings.row.pg1.waiting, waiting, `${action} 를 기다린다`);
    assert.equal(settings.row.pg1.busy, true);
    calls[i].resolve(answer);
    await done;
    assert.equal(settings.row.pg1.waiting, '', `${action} 뒤에는 비운다`);
    assert.equal(settings.row.pg1.busy, false);
  }
  assert.equal(settings.row.pg1.confirmRemove, 3);
  assert.deepEqual(m.warnings, [], '영어 사전에 글이 있다');
});

test('기다리는 줄의 CSS: 도는 표시, 움직임 줄이기, 0.4초 늦게 보이기', () => {
  assert.match(HTML, /\.st-wait \{[^}]*visibility: hidden;[^}]*animation: lang-show 0s \.4s forwards;/);
  assert.match(HTML, /#wait \.spin, \.st-wait \.spin \{[^}]*animation: wait-spin/);
  assert.match(HTML, /prefers-reduced-motion: reduce\) \{ #wait \.spin, \.st-wait \.spin \{ animation: none; \}/);
  // 저장소 줄은 기다리는 줄을 그린다
  assert.match(slice('function storageRowView(s) {', "{ class: 'pl-row', 'data-storage-row'"), /dbWaitLine\(row\.waiting\)/);
});
