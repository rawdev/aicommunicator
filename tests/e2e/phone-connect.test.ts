// 휴대폰에서 접속하기(install-and-cli.md 12절 8번). 화면이 이 컴퓨터의 내부망 주소를 읽는 GET /api/network 를 본다. 이 컴퓨터의 사람 키로만
// 읽고(AI 키는 403, 키가 없으면 401, 원격 참여자는 local_only 로 local-only.test.ts 가 본다), 켜져 있을 때만 192.168 주소를 싣고, 어느
// 키도 싣지 않는다. 도는 동안 켜고 끄는 POST 는 lan-switch.test.ts 가 보고, 여기서는 창의 스위치를 본다. 화면 파일 qr.js 를 host.js 와 같은 CSP 로 내주고 index.html 이 host.js 앞에 읽는지도 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { AI_ID, Auth, HUMAN_ID, lanAddresses } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { story, world } from '../conformance/helpers.ts';
import { hostLang } from './host-lang.ts';

const HTML = fs.readFileSync(new URL('../../packages/host-ui/src/index.html', import.meta.url), 'utf8');
const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
const QR_JS = fs.readFileSync(new URL('../../packages/host-ui/src/qr.js', import.meta.url), 'utf8');

/** 127.0.0.1 말고 이 컴퓨터만 닿는 주소. macOS 는 127.0.0.2 를 열지 못해 ::1 을 먼저 쓴다. */
const LOOPBACKS = ['::1', '127.0.0.2'];

async function serve(opts: { lan?: boolean; addresses?: string[] } = {}) {
  const w = await world();
  const auth = new Auth(w.storage);
  const human = await auth.issue(HUMAN_ID);
  const ai = await auth.issue(AI_ID);
  const server = await startCoreServer({
    engine: w.engine,
    auth: new Auth(w.storage),
    plugins: new Map([[story.manifest.id, story]]),
    port: 0,
    ...(opts.lan ? { lan: true } : {}),
    // 192.168 주소가 없는 컴퓨터에서도 열리게 이 컴퓨터의 loopback 주소로 바꿔 연다
    ...(opts.addresses ? { lanAddresses: () => opts.addresses!, lanTest: { host: (a: string) => LOOPBACKS[opts.addresses!.indexOf(a)] } } : {}),
  });
  const get = async (key?: string) => {
    const res = await fetch(`${server.url}/api/network`, { headers: key ? { authorization: `Bearer ${key}` } : {} });
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) as Record<string, unknown> };
  };
  return { server, human, ai, get, close: async () => { await server.close(); await w.storage.close(); } };
}

test('GET /api/network: 키가 없으면 401, AI 키는 403 이다. 꺼져 있으면 lan: false 와 빈 주소 목록이다', async () => {
  const t = await serve({ addresses: ['192.168.0.39'] });
  try {
    assert.equal((await t.get()).status, 401);
    const ai = await t.get(t.ai);
    assert.equal(ai.status, 403);
    assert.doesNotMatch(ai.text, /192\.168/);
    const human = await t.get(t.human);
    assert.equal(human.status, 200);
    assert.deepEqual(human.body, { ok: true, lan: false, port: t.server.port, addresses: [], problems: [] }, '꺼져 있으면 이 컴퓨터의 주소를 알리지 않는다');
  } finally {
    await t.close();
  }
});

test('GET /api/network: 켜져 있으면 192.168 주소와 실제 포트를 주고, 키는 어느 것도 싣지 않는다', { skip: process.platform === 'darwin' ? 'macOS opens only one extra loopback address' : false }, async () => {
  const t = await serve({ lan: true, addresses: ['192.168.0.39', '192.168.1.7'] });
  try {
    const human = await t.get(t.human);
    assert.equal(human.status, 200);
    assert.deepEqual(human.body, { ok: true, lan: true, port: t.server.port, addresses: ['192.168.0.39', '192.168.1.7'], problems: [] });
    assert.ok(!human.text.includes(t.human) && !human.text.includes(t.ai), '사람과 AI 의 키가 답에 없다');
    assert.doesNotMatch(human.text, /key/i);
    assert.equal((await t.get(t.ai)).status, 403, 'lan 이어도 AI 키는 읽지 못한다');
  } finally {
    await t.close();
  }
  // 주소가 하나도 없으면 빈 목록이다(화면이 aic lan on 의 안내와 같은 글을 보인다)
  const none = await serve({ lan: true, addresses: [] });
  try {
    assert.deepEqual((await none.get(none.human)).body, { ok: true, lan: true, port: none.server.port, addresses: [], problems: [] });
  } finally {
    await none.close();
  }
});

test('GET /api/network: 주소를 바꿔 넣지 않으면 lanAddresses 로 이 컴퓨터의 192.168 주소를 읽는다', async () => {
  const t = await serve({ lan: true });
  try {
    assert.deepEqual((await t.get(t.human)).body.addresses, lanAddresses());
  } finally {
    await t.close();
  }
});

test('화면 파일 qr.js: index.html 이 lang-en.js 뒤, host.js 앞에 읽고, 코어가 host.js 와 같은 CSP 로 내준다', async () => {
  const at = (s: string) => HTML.indexOf(s);
  assert.ok(at('<script src="/lang-en.js"></script>') < at('<script src="/qr.js"></script>') && at('<script src="/qr.js"></script>') < at('<script src="/host.js"></script>'));
  const t = await serve();
  try {
    const qr = await fetch(`${t.server.url}/qr.js`);
    const host = await fetch(`${t.server.url}/host.js`);
    assert.equal(qr.status, 200);
    assert.equal(qr.headers.get('content-security-policy'), host.headers.get('content-security-policy'));
    assert.match(qr.headers.get('content-type') ?? '', /javascript/);
    const code = await qr.text();
    assert.match(code, /globalThis\.AIC_QR = /);
    assert.doesNotMatch(code, /fetch\(|XMLHttpRequest|https?:\/\/(?!www\.nayuki\.io)/, 'QR 코드를 만들 때 바깥에 아무것도 보내지 않는다');
  } finally {
    await t.close();
  }
});

/** host.js 의 휴대폰에서 접속하기 칸을 가짜 요소로 돌린다. h 는 { tag, props, children } 을 만들고, 창의 몸통에 넣은 것을 그대로 받아 둔다. 창은 휴대폰 브라우저 칸으로 연다(app 이면 처음 열리는 휴대폰 앱 칸). */
function phoneScreen(language: 'ko' | 'en', network: unknown | ((path: string, init?: { method?: string; body?: string }) => unknown), part: 'app' | 'browser' = 'browser') {
  const from = HOST.indexOf('// ---- 휴대폰에서 접속하기(');
  const to = HOST.indexOf('// ---- 휴대폰에서 접속하기 끝 ----');
  assert.ok(from > 0 && to > from, 'host.js 에서 휴대폰에서 접속하기 칸을 찾는다');
  type Node = { tag: string; props: Record<string, unknown>; children: unknown[] };
  const el = () => ({ hidden: true, children: [] as unknown[], addEventListener: () => undefined, setAttribute: () => undefined, querySelector: () => null, replaceChildren(...c: unknown[]) { this.children = c; } });
  const svgEl = (tag: string) => ({ tag, attrs: {} as Record<string, string>, kids: [] as unknown[], setAttribute(k: string, v: string) { this.attrs[k] = v; }, append(...k: unknown[]) { this.kids.push(...k); } });
  const els: Record<string, ReturnType<typeof el>> = { phoneOpen: el(), phoneDialog: el(), phoneBody: el(), phoneApp: el(), phoneClose: el(), phoneTabApp: el(), phoneTabBrowser: el() };
  const l = hostLang(language);
  const env = vm.createContext({
    ...l,
    lang: language,
    TextEncoder,
    Date,
    key: 'ab'.repeat(32),
    SVG_NS: 'http://www.w3.org/2000/svg',
    document: { getElementById: (id: string) => els[id], createElementNS: (_ns: string, tag: string) => svgEl(tag), addEventListener: () => undefined },
    h: (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): Node => ({ tag, props: props ?? {}, children: children.flat(Infinity) }),
    button: (label: string, fn: unknown, _cls: string, extra: Record<string, unknown> = {}) => ({ tag: 'button', props: extra, children: [label], fn }),
    copyRow: (text: string, _field: unknown, label: string) => ({ tag: 'copy', props: { text, label }, children: [] }),
    closeOnBackdrop: () => undefined,
    refusalText: (r: { summary?: string }) => r.summary ?? '',
    api: async (path: string, init?: { method?: string; body?: string }) => (path === '/api/phone' && part === 'browser' ? { ok: false, summary: '' } : typeof network === 'function' ? network(path, init) : network),
  });
  vm.runInContext(QR_JS, env);
  vm.runInContext(`${HOST.slice(from, to)}\nthis.out = { openPhone, closePhone, refreshPhone, refreshPhoneApp, showPhonePart };`, env);
  const out = (env as unknown as { out: { openPhone: () => void; closePhone: () => void; refreshPhone: () => Promise<void>; refreshPhoneApp: () => Promise<void>; showPhonePart: (part: string) => void } }).out;
  const body = part === 'app' ? els.phoneApp : els.phoneBody;
  /** 몸통 안의 모든 것을 펼친다. */
  const all = () => {
    const list: unknown[] = [];
    const walk = (n: unknown) => {
      list.push(n);
      if (n && typeof n === 'object' && Array.isArray((n as Node).children)) for (const c of (n as Node).children) walk(c);
    };
    for (const c of body.children) walk(c);
    return list;
  };
  const text = () => all().filter((n) => typeof n === 'string').join(' ');
  const find = (attr: string) => all().filter((n): n is Node => Boolean(n && typeof n === 'object' && (n as Node).props && attr in (n as Node).props));
  const qr = () => all().find((n) => n && typeof n === 'object' && (n as { tag?: string }).tag === 'svg') as ReturnType<typeof svgEl> | undefined;
  /** 스위치. press 는 사람이 누른 것이다. */
  const toggle = () => {
    const box = find(part === 'app' ? 'data-phone-app-switch' : 'data-phone-switch')[0];
    return { on: 'checked' in box.props, press: () => (box.props.on as { change: (ev: unknown) => Promise<void> }).change({ target: { checked: !('checked' in box.props) } }) };
  };
  const openPhone = () => {
    out.openPhone();
    if (part === 'browser') out.showPhonePart('browser');
  };
  /** 휴대폰 앱 칸의 버튼을 누른다. */
  const click = (action: string) => {
    const b = all().find((n) => n && typeof n === 'object' && (n as Node).props?.['data-phone-action'] === action) as (Node & { fn: () => unknown }) | undefined;
    assert.ok(b, action);
    return b.fn();
  };
  return { ...out, openPhone, click, els, body, dialog: els.phoneDialog, text, find, qr, toggle, warnings: l.warnings };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test('화면: 켜져 있으면 고른 주소의 화면 주소(사람의 접속 구분자)를 QR 코드와 글로 보이고, 닫으면 지운다. 빈 칸(null)을 몸통에 넣지 않는다', async () => {
  const s = phoneScreen('ko', { ok: true, lan: true, port: 4320, addresses: ['192.168.0.39', '192.168.1.7'] });
  s.openPhone();
  assert.equal(s.dialog.hidden, false);
  assert.match(s.text(), /불러오는 중/);
  await flush();
  const url = `http://192.168.0.39:4320/#key=${'ab'.repeat(32)}`;
  assert.deepEqual(s.find('data-phone-text').map((n) => n.props.value), [url]);
  assert.equal(s.find('data-phone-address').length, 1, '주소가 둘이면 고르는 칸이 있다');
  assert.ok(s.qr(), 'QR 코드 그림이 있다');
  assert.equal(s.qr()!.attrs['data-phone-qr'], '');
  assert.match(s.text(), /휴대폰을 이 컴퓨터와 같은 와이파이에 연결하고/);
  assert.equal(s.find('data-phone-warning').length, 1, '경고가 있다');
  assert.ok(s.body.children.every((c) => c !== null && c !== undefined), '몸통에 null 을 넣지 않는다(replaceChildren 은 "null" 글로 보인다)');
  s.closePhone();
  assert.equal(s.dialog.hidden, true);
  assert.deepEqual(s.body.children, [], '닫으면 QR 코드와 주소를 지운다');

  // 주소가 하나면 고르는 칸이 없고, 그 빈 칸도 몸통에 넣지 않는다
  const one = phoneScreen('ko', { ok: true, lan: true, port: 4320, addresses: ['192.168.0.39'] });
  one.openPhone();
  await flush();
  assert.equal(one.find('data-phone-address').length, 0);
  assert.ok(one.body.children.every((c) => c !== null && c !== undefined));
});

test('화면: 꺼져 있으면 QR 코드와 주소 없이 경고와 스위치를, 받지 못하면 까닭을 보인다. 영어 사전에 빠진 글이 없다', async () => {
  for (const language of ['ko', 'en'] as const) {
    const local = phoneScreen(language, { ok: true, lan: false, port: 4320, addresses: [] });
    local.openPhone();
    await flush();
    assert.equal(local.qr(), undefined, 'QR 코드가 없다');
    assert.deepEqual(local.find('data-phone-text'), []);
    assert.equal(local.toggle().on, false);
    assert.equal(local.find('data-phone-state')[0].props['data-phone-state'], 'local');
    assert.equal(local.find('data-phone-warning').length, 1);
    assert.match(local.text(), language === 'ko' ? /암호화되지 않습니다.*믿을 수 있는 망에서만 켜세요\..*휴대폰 접속 허용/ : /not encrypted.*only on a network you trust\..*Allow connections from your phone/, '켜기 전에 읽게 경고가 스위치 앞에 있다');
    assert.doesNotMatch(local.text(), /#key=/, '주소와 키를 보이지 않는다');

    const none = phoneScreen(language, { ok: true, lan: true, port: 4320, addresses: [] });
    none.openPhone();
    await flush();
    assert.equal(none.qr(), undefined);
    assert.equal(none.find('data-phone-state')[0].props['data-phone-state'], 'no-address');
    if (language === 'en') {
      assert.match(none.text(), /No 192\.168 address was found on this computer\. Other computers can connect when this computer joins a network with a 192\.168 address\./, 'aic lan on 의 안내(lanTrouble)와 같은 글');
      assert.match(local.text(), /Right now only this computer can connect/);
    }

    // 하나는 열고 하나는 열지 못했으면 QR 코드와 까닭을 함께, 하나도 열지 못했으면 까닭만 보인다
    const problems = [{ address: '192.168.1.7', code: 'EADDRINUSE' }, { address: '192.168.2.2', code: 'EACCES' }];
    const some = phoneScreen(language, { ok: true, lan: true, port: 4320, addresses: ['192.168.0.39'], problems });
    some.openPhone();
    await flush();
    assert.ok(some.qr());
    assert.deepEqual(some.find('data-phone-problem').map((n) => n.props['data-phone-problem']), ['192.168.1.7', '192.168.2.2']);
    const shut = phoneScreen(language, { ok: true, lan: true, port: 4320, addresses: [], problems });
    shut.openPhone();
    await flush();
    assert.equal(shut.qr(), undefined);
    assert.equal(shut.find('data-phone-state')[0].props['data-phone-state'], 'not-open');
    assert.match(shut.text(), language === 'ko' ? /192\.168\.1\.7 의 4320 번 포트를 다른 프로그램이 쓰고 있어서/ : /Connections to 192\.168\.1\.7 do not work, because another program is using port 4320 there\./);
    assert.match(shut.text(), /EACCES/);
    assert.equal(shut.toggle().on, true, '켜 둔 채이므로 끌 수 있다');
    assert.deepEqual([...local.warnings, ...none.warnings, ...some.warnings, ...shut.warnings], [], `${language}: 영어 사전에 빠진 글이 없다`);
  }
  // 옛 코어(주소 모양이 아닌 답)면 까닭을 보인다
  const old = phoneScreen('ko', { ok: true });
  old.openPhone();
  await flush();
  assert.match(old.text(), /코어가 이 기능을 알지 못합니다/);
  assert.ok(old.body.children.every((c) => c !== null && c !== undefined));
});

test('화면: 스위치로 켜면 창을 다시 열지 않아도 QR 코드가 나오고, 끄면 사라진다. 실패하면 까닭을 보이고 스위치를 되돌린다', async () => {
  let lan = false;
  let fail = '';
  const asked: unknown[] = [];
  let hold: Promise<void> | null = null;
  const s = phoneScreen('ko', async (path: string, init?: { method?: string; body?: string }) => {
    assert.equal(path, '/api/network');
    if (init?.method === 'POST') {
      asked.push(JSON.parse(init.body!));
      await hold;
      if (fail) throw new Error(fail);
      lan = (JSON.parse(init.body!) as { on: boolean }).on;
    }
    return { ok: true, lan, port: 4320, addresses: lan ? ['192.168.0.39'] : [], problems: [] };
  });
  s.openPhone();
  await flush();
  assert.equal(s.toggle().on, false);
  let go = () => undefined as void;
  hold = new Promise((r) => (go = r));
  const pressed = s.toggle().press();
  assert.equal(s.find('data-phone-state')[0].props['data-phone-state'], 'busy');
  assert.equal(s.toggle().on, true, '누른 값을 바로 보인다');
  await s.toggle().press();
  assert.equal(asked.length, 1, '답을 기다리는 동안 누른 것은 보내지 않는다');
  go();
  hold = null;
  await pressed;
  assert.ok(s.qr(), '창을 다시 열지 않아도 QR 코드가 나온다');
  assert.match(String(s.find('data-phone-text')[0].props.value), /^http:\/\/192\.168\.0\.39:4320\/#key=/);
  await s.toggle().press();
  assert.deepEqual(asked, [{ on: true }, { on: false }]);
  assert.equal(s.qr(), undefined);
  assert.deepEqual(s.find('data-phone-text'), [], '끄면 주소도 사라진다');
  // 다른 창이나 aic lan 이 켠 것은 network 알림으로 다시 읽는다. 창이 닫혀 있으면 읽지 않는다
  lan = true;
  await s.refreshPhone();
  assert.ok(s.qr());
  fail = '거절한 까닭';
  await s.toggle().press();
  assert.match(s.text(), /거절한 까닭/);
  assert.equal(s.toggle().on, true, '실패하면 지금 상태로 돌아간다');
  assert.ok(s.qr());
  s.closePhone();
  await s.refreshPhone();
  assert.deepEqual(s.body.children, []);
  assert.match(HOST, /kind === 'network'\) refreshPhone\(\);/);
});

const APP = { ok: true, on: true, addresses: ['192.168.0.39'], problems: [] as unknown[], port: 4330, code: `aicphone:1/4330/${'A'.repeat(43)}/192.168.0.39`, used: null as number | null, chat: 'none' };

test('휴대폰 앱 칸: 처음 열리고, 두 칸을 함께 그리지 않는다. 아무도 쓰지 않은 QR 코드는 바로, 쓴 것은 [QR 코드 보이기] 를 눌러야 보인다. 받는 대화와 문제를 말한다', async () => {
  for (const language of ['ko', 'en'] as const) {
    const ko = language === 'ko';
    let now: Record<string, unknown> = { ...APP, on: false, addresses: [], code: null, port: null };
    const s = phoneScreen(language, (path: string) => (path === '/api/network' ? { ok: true, lan: true, port: 4320, addresses: ['192.168.0.39'], problems: [] } : now), 'app');
    const show = async (more: Record<string, unknown>) => {
      now = { ...APP, ...more };
      await s.refreshPhoneApp();
    };
    s.openPhone();
    assert.match(s.text(), ko ? /불러오는 중/ : /Loading/);
    await flush();
    assert.deepEqual([s.toggle().on, s.qr(), s.find('data-phone-chat').length, s.els.phoneBody.hidden, s.els.phoneApp.hidden], [false, undefined, 0, true, false]);

    await show({});
    assert.ok(s.qr());
    assert.match(s.text(), ko ? /아직 연결한 휴대폰이 없습니다/ : /Not connected yet/);
    assert.equal(s.find('data-phone-chat')[0].props['data-phone-chat'], 'none');
    assert.equal(s.find('data-phone-text')[0].props.value, ko ? 'AIC 휴대폰 앱에서 보내는 요청을 이 대화에서 받아 줘' : 'Take the requests from the AIC phone app in this chat');
    assert.ok(!s.text().includes('aicphone:'), 'QR 코드의 글은 글로 보이지 않는다');

    // 휴대폰이 비추면 QR 코드가 사라진다
    await show({ used: Date.now(), chat: 'ready' });
    assert.equal(s.qr(), undefined);
    assert.match(s.text(), ko ? /마지막으로 쓴 때: 방금/ : /Last used just now/);
    assert.deepEqual([s.find('data-phone-chat')[0].props['data-phone-chat'], s.find('data-phone-text').length], ['ready', 0]);
    for (const [ago, text] of [[125_000, ko ? '2분 전' : '2 minutes ago'], [3 * 3600_000, ko ? '3시간 전' : '3 hours ago'], [72 * 3600_000, ko ? '3일 전' : '3 days ago']] as const) {
      await show({ used: Date.now() - ago });
      assert.ok(s.text().includes(text), s.text());
    }
    s.click('show');
    assert.ok(s.qr());

    await show({ code: null, addresses: [], problems: [{ address: '192.168.0.39', code: 'EADDRINUSE' }], chat: 'away' });
    assert.deepEqual([s.qr(), s.find('data-phone-app-state')[0].props['data-phone-app-state'], s.find('data-phone-chat')[0].props['data-phone-chat']], [undefined, 'not-open', 'away']);
    assert.match(s.text(), /4330/);
    await show({ code: null, addresses: [] });
    assert.equal(s.find('data-phone-app-state')[0].props['data-phone-app-state'], 'no-address');

    // 다른 칸을 열면 이 칸은 비고, 그동안 온 알림으로 다시 그리지 않는다
    await show({});
    s.showPhonePart('browser');
    await flush();
    await s.refreshPhoneApp();
    assert.deepEqual([s.els.phoneApp.hidden, s.els.phoneApp.children.length, s.els.phoneBody.hidden, s.els.phoneBody.children.length > 0], [true, 0, false, true]);
    s.showPhonePart('app');
    await flush();
    assert.deepEqual([s.els.phoneBody.children.length, Boolean(s.qr())], [0, true]);
    s.closePhone();
    assert.deepEqual([s.els.phoneApp.children, s.els.phoneBody.children], [[], []]);
    assert.deepEqual(s.warnings, []);
  }
  assert.match(HOST, /kind === 'phone'\) refreshPhoneApp\(\);/);
});

test('휴대폰 앱 칸: 스위치로 켜고 끄고, 새 QR 코드는 다시 물은 뒤에만 만든다. 실패하면 까닭을 보이고 지금 상태로 돌아간다', async () => {
  const asked: unknown[] = [];
  let now = { ...APP, on: false, code: null as string | null };
  let fail = '';
  const s = phoneScreen('ko', async (path: string, init?: { method?: string; body?: string }) => {
    assert.equal(path, '/api/phone');
    if (init?.method !== 'POST') return now;
    const body = JSON.parse(init.body!) as { on?: boolean; renew?: true };
    asked.push(body);
    if (fail) return { ok: false, summary: fail };
    now = body.renew ? { ...now, used: null } : { ...APP, on: body.on!, code: body.on ? APP.code : null, used: 1 };
    return now;
  }, 'app');
  s.openPhone();
  await flush();
  const pressed = s.toggle().press();
  assert.equal(s.find('data-phone-app-state')[0].props['data-phone-app-state'], 'busy');
  await s.toggle().press();
  await pressed;
  assert.deepEqual([asked, s.toggle().on], [[{ on: true }], true]);
  s.click('renew');
  assert.match(s.text(), /연결한 휴대폰은 바로 끊기고/);
  assert.equal(asked.length, 1, '한 번 눌러서는 만들지 않는다');
  s.click('renew-no');
  assert.doesNotMatch(s.text(), /바로 끊기고/);
  s.click('renew');
  await s.click('renew-yes');
  assert.deepEqual(asked[1], { renew: true });
  assert.ok(s.qr(), '새 코드는 아직 아무도 쓰지 않아 바로 보인다');
  fail = '거절한 까닭';
  await s.toggle().press();
  assert.match(s.text(), /거절한 까닭/);
  assert.equal(s.toggle().on, true);
  s.closePhone();
  assert.deepEqual(s.body.children, []);
});
