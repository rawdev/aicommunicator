// 휴대폰에서 접속하기(install-and-cli.md 12절 8번). 화면이 이 컴퓨터의 내부망 주소를 읽는 GET /api/network 를 본다. 이 컴퓨터의 사람 키로만
// 읽고(AI 키는 403, 키가 없으면 401, 원격 참여자는 local_only 로 local-only.test.ts 가 본다), --lan 으로 켠 코어만 192.168 주소를 싣고, 어느
// 키도 싣지 않는다. 화면 파일 qr.js 를 host.js 와 같은 CSP 로 내주고 index.html 이 host.js 앞에 읽는지도 본다.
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
    ...(opts.addresses ? { lanAddresses: () => opts.addresses! } : {}),
  });
  const get = async (key?: string) => {
    const res = await fetch(`${server.url}/api/network`, { headers: key ? { authorization: `Bearer ${key}` } : {} });
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) as Record<string, unknown> };
  };
  return { server, human, ai, get, close: async () => { await server.close(); await w.storage.close(); } };
}

test('GET /api/network: 키가 없으면 401, AI 키는 403 이다. --lan 없이 켠 코어는 lan: false 와 빈 주소 목록이다', async () => {
  const t = await serve({ addresses: ['192.168.0.39'] });
  try {
    assert.equal((await t.get()).status, 401);
    const ai = await t.get(t.ai);
    assert.equal(ai.status, 403);
    assert.doesNotMatch(ai.text, /192\.168/);
    const human = await t.get(t.human);
    assert.equal(human.status, 200);
    assert.deepEqual(human.body, { ok: true, lan: false, port: t.server.port, addresses: [] }, '--lan 없이 켰으면 이 컴퓨터의 주소를 알리지 않는다');
  } finally {
    await t.close();
  }
});

test('GET /api/network: --lan 으로 켠 코어는 192.168 주소와 실제 포트를 주고, 키는 어느 것도 싣지 않는다', async () => {
  const t = await serve({ lan: true, addresses: ['192.168.0.39', '192.168.1.7'] });
  try {
    const human = await t.get(t.human);
    assert.equal(human.status, 200);
    assert.deepEqual(human.body, { ok: true, lan: true, port: t.server.port, addresses: ['192.168.0.39', '192.168.1.7'] });
    assert.ok(!human.text.includes(t.human) && !human.text.includes(t.ai), '사람과 AI 의 키가 답에 없다');
    assert.doesNotMatch(human.text, /key/i);
    assert.equal((await t.get(t.ai)).status, 403, 'lan 이어도 AI 키는 읽지 못한다');
  } finally {
    await t.close();
  }
  // 주소가 하나도 없으면 빈 목록이다(화면이 aic start --lan 의 안내와 같은 글을 보인다)
  const none = await serve({ lan: true, addresses: [] });
  try {
    assert.deepEqual((await none.get(none.human)).body, { ok: true, lan: true, port: none.server.port, addresses: [] });
  } finally {
    await none.close();
  }
});

test('GET /api/network: 주소를 바꿔 넣지 않으면 aic start --lan 의 안내와 같은 함수(lanAddresses)로 이 컴퓨터의 192.168 주소를 읽는다', async () => {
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

/** host.js 의 휴대폰에서 접속하기 칸을 가짜 요소로 돌린다. h 는 { tag, props, children } 을 만들고, 창의 몸통에 넣은 것을 그대로 받아 둔다. */
function phoneScreen(language: 'ko' | 'en', network: unknown) {
  const from = HOST.indexOf('// ---- 휴대폰에서 접속하기(');
  const to = HOST.indexOf('// ---- 휴대폰에서 접속하기 끝 ----');
  assert.ok(from > 0 && to > from, 'host.js 에서 휴대폰에서 접속하기 칸을 찾는다');
  type Node = { tag: string; props: Record<string, unknown>; children: unknown[] };
  const el = () => ({ hidden: true, children: [] as unknown[], addEventListener: () => undefined, replaceChildren(...c: unknown[]) { this.children = c; } });
  const svgEl = (tag: string) => ({ tag, attrs: {} as Record<string, string>, kids: [] as unknown[], setAttribute(k: string, v: string) { this.attrs[k] = v; }, append(...k: unknown[]) { this.kids.push(...k); } });
  const els: Record<string, ReturnType<typeof el>> = { phoneOpen: el(), phoneDialog: el(), phoneBody: el() };
  const l = hostLang(language);
  const env = vm.createContext({
    ...l,
    lang: language,
    TextEncoder,
    key: 'ab'.repeat(32),
    SVG_NS: 'http://www.w3.org/2000/svg',
    document: { getElementById: (id: string) => els[id], createElementNS: (_ns: string, tag: string) => svgEl(tag), addEventListener: () => undefined },
    h: (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): Node => ({ tag, props: props ?? {}, children: children.flat(Infinity) }),
    button: (label: string, _fn: unknown, _cls: string, extra: Record<string, unknown> = {}) => ({ tag: 'button', props: extra, children: [label] }),
    copyRow: (text: string, _field: unknown, label: string) => ({ tag: 'copy', props: { text, label }, children: [] }),
    closeOnBackdrop: () => undefined,
    refusalText: (r: { summary?: string }) => r.summary ?? '',
    api: async () => network,
  });
  vm.runInContext(QR_JS, env);
  vm.runInContext(`${HOST.slice(from, to)}\nthis.out = { openPhone, closePhone };`, env);
  const out = (env as unknown as { out: { openPhone: () => void; closePhone: () => void } }).out;
  const body = els.phoneBody;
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
  return { ...out, body, dialog: els.phoneDialog, text, find, qr, warnings: l.warnings };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test('화면: --lan 으로 켰으면 고른 주소의 화면 주소(사람의 접속 구분자)를 QR 코드와 글로 보이고, 닫으면 지운다. 빈 칸(null)을 몸통에 넣지 않는다', async () => {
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

test('화면: --lan 없이 켰으면 QR 코드 없이 aic stop 과 aic start --lan 을, 주소가 없으면 aic start --lan 의 안내와 같은 글을 보인다. 영어 사전에 빠진 글이 없다', async () => {
  for (const language of ['ko', 'en'] as const) {
    const local = phoneScreen(language, { ok: true, lan: false, port: 4320, addresses: [] });
    local.openPhone();
    await flush();
    assert.equal(local.qr(), undefined, 'QR 코드가 없다');
    assert.deepEqual(local.find('data-phone-text').map((n) => n.props.value), ['aic stop', 'aic start --lan']);
    assert.equal(local.find('data-phone-state')[0].props['data-phone-state'], 'local');
    assert.equal(local.find('data-phone-warning').length, 1);
    assert.doesNotMatch(local.text(), /#key=/, '주소와 키를 보이지 않는다');

    const none = phoneScreen(language, { ok: true, lan: true, port: 4320, addresses: [] });
    none.openPhone();
    await flush();
    assert.equal(none.qr(), undefined);
    assert.equal(none.find('data-phone-state')[0].props['data-phone-state'], 'no-address');
    if (language === 'en') {
      assert.match(none.text(), /No 192\.168 address was found on this computer\. Other computers can connect when this computer joins a network with a 192\.168 address\./, 'aic start --lan 의 안내(lanLines)와 같은 글');
      assert.match(local.text(), /Right now only this computer can connect/);
    }
    assert.deepEqual([...local.warnings, ...none.warnings], [], `${language}: 영어 사전에 빠진 글이 없다`);
  }
  // 옛 코어(주소 모양이 아닌 답)면 까닭을 보인다
  const old = phoneScreen('ko', { ok: true });
  old.openPhone();
  await flush();
  assert.match(old.text(), /코어가 이 기능을 알지 못합니다/);
  assert.ok(old.body.children.every((c) => c !== null && c !== undefined));
});
