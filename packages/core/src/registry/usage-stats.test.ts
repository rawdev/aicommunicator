// 사용 보고(rawdev 2026-12-03, registry.md 6절)의 일 시험. 등록 사이트 대신 가짜 fetch 가 답하고 때는 시험이 정한다. 모으는 플러그인, 날짜가 끝난
// 날만 보내기, 하루에 한 번, 보내지 못하면 남기기, 7일보다 오래된 날짜 버리기, 다른 사이트에서 모은 날짜, 한도, 끄는 환경 변수, 보내는 요청의
// 모양을 본다. 켜진 코어와 화면의 주소는 tests/e2e/usage-stats.test.ts 에 있다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LoadedPlugin } from '../runner/runner.ts';
import { countsPlugin, USAGE_KEEP_DAYS, USAGE_LIMITS, USAGE_SEND_EVERY_MS, usageStatsFile, usageStatsOn, UsageStats, utcDay, type UsageStatsOptions } from './usage-stats.ts';

const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-usage-'));
  temps.push(d);
  return d;
};
after(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const SITE = 'https://registry.example.test';
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-12-02T10:00:00.000Z');

/** 코어에 올라온 플러그인처럼 보이는 것. */
const plugin = (id: string, version = '0.1.0', origin: 'bundled' | 'installed' = 'bundled') => ({ manifest: { id, version }, origin }) as unknown as LoadedPlugin;

interface Sent {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

type Answer = number | 'down' | 'hang';

/** 가짜 사이트. answer 를 바꿔 답을 고른다. 보고마다 다르게 답하려면 함수를 준다. 받은 요청을 적는다. */
function fakeSite() {
  const site = { answer: 200 as Answer | ((body: Record<string, unknown>) => Answer), sent: [] as Sent[] };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    site.sent.push({ url, init: init ?? {}, body });
    const answer = typeof site.answer === 'function' ? site.answer(body) : site.answer;
    if (answer === 'down') throw new TypeError('fetch failed');
    if (answer === 'hang') {
      // AbortSignal.timeout 의 타이머는 프로세스를 붙잡지 않으므로, 시간 한도가 지날 때까지 시험이 끝나지 않게 붙잡아 둔다
      const hold = setTimeout(() => undefined, 10_000);
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(hold);
          reject(init.signal!.reason);
        }),
      );
    }
    return new Response(JSON.stringify({ ok: answer === 200 }), { status: answer, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { site, fetchImpl };
}

/** 때를 시험이 정하는 UsageStats. 켜진 파일로 시작하려면 on 을 준다. */
function make(over: Partial<UsageStatsOptions> & { on?: boolean } = {}) {
  const clock = { now: T0 };
  const { site, fetchImpl } = fakeSite();
  const data = over.data ?? tmp();
  const stats = new UsageStats({
    data,
    registry: SITE,
    aic: '1.2.0',
    platform: 'win32',
    countable: (p) => countsPlugin(p, null, SITE),
    now: () => clock.now,
    fetch: fetchImpl,
    env: {},
    timeoutMs: 100,
    ...over,
  });
  if (over.on) stats.setOn(true);
  return { stats, clock, site, data, file: () => JSON.parse(fs.readFileSync(usageStatsFile(data), 'utf8')) };
}

test('countsPlugin: 설치 패키지에 든 aic. 과 보고를 보내는 그 사이트에서 받은 그 버전만 적는다', () => {
  assert.equal(countsPlugin(plugin('aic.story'), null, SITE), true, '설치 패키지에 든 공식 플러그인');
  assert.equal(countsPlugin(plugin('other.tree'), null, SITE), false, '설치 패키지에 든 다른 앞부분의 것');
  assert.equal(countsPlugin(plugin('rawdev.tree', '1.0.0', 'installed'), SITE, SITE), true, '그 사이트에서 받은 것');
  assert.equal(countsPlugin(plugin('rawdev.tree', '1.0.0', 'installed'), `${SITE}/`, SITE), true, '끝의 / 는 같은 주소다');
  assert.equal(countsPlugin(plugin('aic.story', '1.0.0', 'installed'), SITE, SITE), true, '그 사이트에서 받은 aic.');
  assert.equal(countsPlugin(plugin('rawdev.tree', '1.0.0', 'installed'), null, SITE), false, '손으로 넣거나 파일로 설치한 것');
  assert.equal(countsPlugin(plugin('aic.fake', '1.0.0', 'installed'), null, SITE), false, '파일로 설치한 aic.');
  assert.equal(countsPlugin(plugin('acme.secret', '1.0.0', 'installed'), 'https://registry.acme.test', SITE), false, '다른 사이트에서 받은 것');
  assert.equal(countsPlugin({ manifest: { id: 'aic.story', version: '0.1.0' } } as unknown as LoadedPlugin, null, SITE), false, 'origin 을 모르는 것');
  assert.equal(countsPlugin(plugin('aic.story', 'x'), null, SITE), false, '버전 모양이 틀린 것');
});

test('꺼져 있으면 아무것도 적지 않고 파일도 만들지 않는다. 켜면 그날 연 횟수와 AI 앱 이름을 적는다', () => {
  const { stats, data, file } = make();
  stats.opened(plugin('aic.story'));
  stats.sawAi('Claude-Code');
  assert.equal(fs.existsSync(usageStatsFile(data)), false, '처음에는 꺼져 있고 파일이 없다');
  assert.equal(stats.view().on, false);

  stats.setOn(true);
  assert.equal(usageStatsOn(data, {}), true);
  stats.opened(plugin('aic.story'));
  stats.opened(plugin('aic.story'));
  stats.opened(plugin('aic.story', '0.2.0'));
  stats.opened(plugin('aic.tree'));
  stats.opened(plugin('other.tree'));
  stats.opened(plugin('rawdev.hand', '1.0.0', 'installed'));
  stats.opened(undefined);
  stats.sawAi('Claude-Code');
  stats.sawAi('claude-code');
  stats.sawAi('bad name; x=1');
  stats.sawAi(3);
  const f = file();
  assert.equal(f.on, true);
  assert.equal(f.onAt, new Date(T0).toISOString());
  assert.deepEqual(f.pending, [
    {
      day: '2026-12-02',
      registry: SITE,
      ai: ['claude-code'],
      plugins: [
        { id: 'aic.story', version: '0.1.0', opens: 2 },
        { id: 'aic.story', version: '0.2.0', opens: 1 },
        { id: 'aic.tree', version: '0.1.0', opens: 1 },
      ],
    },
  ]);
  // 다음 보고는 오늘의 것이다
  assert.deepEqual(stats.view().next, {
    day: '2026-12-02',
    aic: '1.2.0',
    os: 'win32',
    ai: ['claude-code'],
    plugins: [
      { id: 'aic.story', version: '0.1.0', opens: 2 },
      { id: 'aic.story', version: '0.2.0', opens: 1 },
      { id: 'aic.tree', version: '0.1.0', opens: 1 },
    ],
  });
  assert.equal(stats.view().sendAfter, '2026-12-03T00:00:00.000Z', '날짜가 끝난 뒤에 보낸다');

  // 끄면 보내지 않은 숫자를 지우고 다시 켜도 앞의 숫자가 돌아오지 않는다. 켰다가 껐으므로 처음 화면의 안내는 다시 보이지 않는다
  stats.setOn(false);
  assert.deepEqual(file(), { on: false, dontAsk: true, pending: [] });
  assert.equal(stats.view().ask, false);
  stats.opened(plugin('aic.story'));
  assert.deepEqual(file().pending, [], '끈 동안에는 적지 않는다');
  stats.setOn(true);
  assert.deepEqual(file().pending, []);
});

test('날짜가 끝난 날만 보낸다. 오늘의 것은 남기고, 보낸 뒤 하루가 지나기 전에는 다시 보내지 않는다', async () => {
  const { stats, clock, site, file } = make({ on: true });
  stats.opened(plugin('aic.story'));
  stats.sawAi('codex-mcp-client');
  // 같은 날에는 보낼 것이 없다
  assert.deepEqual(await stats.check(), { sent: [], refused: [], kept: [] });
  assert.equal(site.sent.length, 0);

  // 다음 날 01:00. 어제의 것을 보내고 오늘 연 것은 남긴다
  clock.now = Date.parse('2026-12-03T01:00:00.000Z');
  stats.opened(plugin('aic.tree'));
  const r = await stats.check();
  assert.deepEqual(r.sent.map((x) => x.day), ['2026-12-02']);
  assert.equal(site.sent.length, 1);
  assert.equal(site.sent[0].url, `${SITE}/api/usage`);
  assert.deepEqual(site.sent[0].body, { day: '2026-12-02', aic: '1.2.0', os: 'win32', ai: ['codex-mcp-client'], plugins: [{ id: 'aic.story', version: '0.1.0', opens: 1 }] });
  assert.deepEqual(Object.keys(site.sent[0].body), ['day', 'aic', 'os', 'ai', 'plugins'], '칸의 차례도 정해져 있다');
  const f = file();
  assert.deepEqual(f.pending.map((d: { day: string }) => d.day), ['2026-12-03']);
  assert.deepEqual(f.lastSent, { at: '2026-12-03T01:00:00.000Z', report: site.sent[0].body });
  assert.deepEqual(stats.view().lastSent, f.lastSent);

  // 다음 날 00:30. 어제(12-03)는 끝났지만 마지막으로 보낸 뒤 하루가 지나지 않았다
  clock.now = Date.parse('2026-12-04T00:30:00.000Z');
  assert.deepEqual((await stats.check()).sent, []);
  assert.equal(stats.view().sendAfter, '2026-12-04T01:00:00.000Z', '마지막으로 보낸 뒤 하루');
  clock.now = Date.parse('2026-12-04T01:00:00.000Z');
  assert.deepEqual((await stats.check()).sent.map((x) => x.day), ['2026-12-03']);
  assert.equal(site.sent.length, 2);
});

test('요청에는 키, 쿠키, 다른 머리글이 없고 다른 주소로 옮겨 가지 않는다. 보고에는 정해진 칸만 있다', async () => {
  const { stats, clock, site } = make({ on: true });
  stats.opened(plugin('aic.story'));
  clock.now += DAY;
  await stats.check();
  const init = site.sent[0].init;
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal, '시간 한도가 있다');
  assert.deepEqual(Object.keys(init.headers as Record<string, string>).sort(), ['accept', 'content-type']);
  assert.equal('credentials' in init, false);
  const body = site.sent[0].body as { plugins: Array<Record<string, unknown>> };
  assert.deepEqual(Object.keys(body), ['day', 'aic', 'os', 'ai', 'plugins']);
  for (const p of body.plugins) assert.deepEqual(Object.keys(p), ['id', 'version', 'opens']);
});

test('보내지 못하면(닿지 않음, 시간 초과, 404, 429, 500) 남겨 두고 다음에 보낸다. 사이트가 받지 않는다고 답하면(400) 그 날짜를 버린다', async () => {
  const { stats, clock, site, file } = make({ on: true });
  stats.opened(plugin('aic.story'));
  clock.now += DAY;
  for (const answer of ['down', 'hang', 404, 429, 500] as const) {
    site.answer = answer;
    const r = await stats.check();
    assert.deepEqual(r.sent, [], String(answer));
    assert.deepEqual(r.kept, ['2026-12-02'], String(answer));
    assert.ok(r.error, String(answer));
    assert.deepEqual(file().pending.map((d: { day: string }) => d.day), ['2026-12-02'], `${answer}: 숫자는 남는다`);
    assert.equal(file().lastSent, undefined);
  }
  site.answer = 200;
  assert.deepEqual((await stats.check()).sent.map((x) => x.day), ['2026-12-02']);
  assert.equal(site.sent.length, 6);

  // 사이트가 받지 않는다고 답한 날짜는 다시 보내지 않는다. 그 뒤의 날짜는 이어서 보낸다
  const { stats: s2, clock: c2, site: site2, file: f2 } = make({ on: true });
  s2.opened(plugin('aic.story'));
  c2.now += DAY;
  s2.opened(plugin('aic.tree'));
  c2.now += DAY;
  // 사이트는 오늘과 어제의 날짜만 받는다. 그보다 오래된 날짜는 400 이다
  site2.answer = (body) => (body.day === '2026-12-02' ? 400 : 200);
  const r2 = await s2.check();
  assert.deepEqual(r2.refused, ['2026-12-02']);
  assert.deepEqual(r2.sent.map((x) => x.day), ['2026-12-03']);
  assert.deepEqual(f2().pending, []);
});

test(`오늘에서 ${USAGE_KEEP_DAYS}일보다 오래된 날짜는 보내지 않고 버린다. 다른 사이트에서 모은 날짜는 이 사이트에 보내지 않는다`, async () => {
  const data = tmp();
  const day = (n: number) => utcDay(T0 - n * DAY);
  fs.writeFileSync(
    usageStatsFile(data),
    JSON.stringify({
      on: true,
      pending: [
        { day: day(8), registry: SITE, ai: [], plugins: [{ id: 'aic.story', version: '0.1.0', opens: 5 }] },
        { day: day(7), registry: SITE, ai: [], plugins: [{ id: 'aic.story', version: '0.1.0', opens: 4 }] },
        { day: day(2), registry: 'https://registry.acme.test', ai: [], plugins: [{ id: 'acme.secret', version: '1.0.0', opens: 1 }] },
        { day: day(0), registry: SITE, ai: [], plugins: [{ id: 'aic.story', version: '0.1.0', opens: 1 }] },
      ],
    }),
  );
  const { stats, site, file } = make({ data });
  const r = await stats.check();
  assert.deepEqual(r.sent.map((x) => x.day), [day(7)], '7일 전의 것은 남아 있어 보낸다');
  assert.equal(JSON.stringify(site.sent).includes('acme'), false, '다른 사이트에서 받은 플러그인의 id 는 보내지 않는다');
  assert.deepEqual(file().pending.map((d: { day: string }) => d.day), [day(0)]);

  // 오늘의 줄을 다른 사이트에서 모았으면 새로 시작한다
  const other = make({ data, registry: 'https://registry.acme.test' });
  other.stats.opened(plugin('aic.tree'));
  assert.deepEqual(other.file().pending, [{ day: day(0), registry: 'https://registry.acme.test', ai: [], plugins: [{ id: 'aic.tree', version: '0.1.0', opens: 1 }] }]);
});

test('한도: AI 앱 이름 10개, 플러그인 줄 200개, 한 줄 10000번까지. 손으로 고친 파일의 틀린 칸은 버린다', async () => {
  const data = tmp();
  fs.writeFileSync(
    usageStatsFile(data),
    JSON.stringify({
      on: true,
      pending: [
        {
          day: '2026-12-01',
          registry: SITE,
          ai: ['A1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10', 'a11', 'C:\\Users\\me', 'bad name'],
          plugins: [
            { id: 'aic.story', version: '0.1.0', opens: 99_999 },
            { id: 'D:/work/secret', version: '0.1.0', opens: 1 },
            { id: 'aic.tree', version: 'x', opens: 1 },
            { id: 'aic.tree', version: '0.1.0', opens: 0 },
            { id: 'aic.tree', version: '0.1.0', opens: 1.5 },
            { id: 'aic.svg', version: '0.1.0', opens: 2, path: 'C:/x', instance: 'i1' },
          ],
          document: 'doc-1',
        },
      ],
      computer: 'abc',
    }),
  );
  const { stats, site } = make({ data });
  await stats.check();
  assert.deepEqual(site.sent[0].body, {
    day: '2026-12-01',
    aic: '1.2.0',
    os: 'win32',
    ai: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10'],
    plugins: [
      { id: 'aic.story', version: '0.1.0', opens: USAGE_LIMITS.opens },
      { id: 'aic.svg', version: '0.1.0', opens: 2 },
    ],
  });

  const { stats: s2, file } = make({ on: true });
  for (let i = 0; i < USAGE_LIMITS.plugins + 5; i += 1) s2.opened(plugin(`aic.p${String(i).padStart(3, '0')}`));
  for (let i = 0; i < 15; i += 1) s2.sawAi(`ai-${i}`);
  assert.equal(file().pending[0].plugins.length, USAGE_LIMITS.plugins);
  assert.equal(file().pending[0].ai.length, USAGE_LIMITS.ai);
});

test('AIC_NO_STATS 가 있으면 켜지 못하고, 켜 둔 파일이어도 모으지도 보내지도 않는다', async () => {
  const { stats, clock, site, data, file } = make({ on: true });
  stats.opened(plugin('aic.story'));
  const before = file();
  const env: NodeJS.ProcessEnv = { AIC_NO_STATS: '1' };
  const off = make({ data, env });
  off.clock.now = clock.now + DAY;
  assert.throws(() => off.stats.setOn(true), /AIC_NO_STATS/);
  off.stats.opened(plugin('aic.story'));
  off.stats.sawAi('claude-code');
  assert.deepEqual(file(), before, '파일이 그대로다');
  assert.deepEqual(await off.stats.check(), { sent: [], refused: [], kept: [] });
  assert.equal(off.site.sent.length + site.sent.length, 0);
  const view = off.stats.view();
  assert.equal(view.forcedOff, true);
  assert.equal(view.on, false);
  assert.equal(view.sendAfter, null);
  // 끄기는 된다
  off.stats.setOn(false);
  assert.equal(file().on, false);
});

test('https 나 이 컴퓨터 안의 http 가 아닌 사이트에는 보내지 않는다. aic 를 모르면 그 칸을 뺀다', async () => {
  const { stats, clock, site } = make({ on: true, registry: 'http://registry.example.test' });
  stats.opened(plugin('aic.story'));
  clock.now += DAY;
  const r = await stats.check();
  assert.deepEqual(r.sent, []);
  assert.match(r.error ?? '', /https/);
  assert.equal(site.sent.length, 0);

  const local = make({ on: true, registry: 'http://127.0.0.1:9', aic: null });
  local.stats.opened(plugin('aic.story'));
  local.clock.now += DAY;
  await local.stats.check();
  assert.equal(local.site.sent[0].url, 'http://127.0.0.1:9/api/usage');
  assert.deepEqual(Object.keys(local.site.sent[0].body), ['day', 'os', 'ai', 'plugins'], '소스로 켠 코어는 aic 를 뺀다');
});

test('처음 화면의 안내(ask): 꺼져 있으면 보이고, 이 코어가 켜진 동안 닫으면 다시 보이지 않으며, 다시 켠 코어에서는 다시 보인다. [다시 보지 않기] 와 켜기 뒤에는 보이지 않는다', () => {
  const { stats, data, file } = make();
  assert.equal(stats.view().ask, true, '처음에는 보인다');
  stats.closePrompt('later');
  assert.equal(stats.view().ask, false, '이 코어가 켜진 동안 닫았다');
  assert.equal(fs.existsSync(usageStatsFile(data)), false, '[나중에] 는 파일에 적지 않고 켜지도 않는다');
  // 코어를 다시 켜면(새 UsageStats) 다시 보인다. 같은 프로세스에서 다시 켜며 같은 상태를 넘기면 보이지 않는다
  const prompt = { closed: false };
  const next = make({ data, prompt });
  assert.equal(next.stats.view().ask, true);
  next.stats.closePrompt('later');
  assert.equal(make({ data, prompt }).stats.view().ask, false);
  // [다시 보지 않기] 는 파일에 적고, 다시 켠 코어에서도 보이지 않는다. 켜지는 않고 위쪽 줄의 버튼으로는 켤 수 있다
  const never = make({ data });
  never.stats.closePrompt('never');
  assert.deepEqual(file(), { on: false, dontAsk: true, pending: [] });
  const after = make({ data });
  assert.equal(after.stats.view().ask, false);
  after.stats.setOn(true);
  assert.equal(after.stats.view().on, true);
  // 켜 둔 동안에는 보이지 않는다
  const fresh = make({ on: true });
  assert.equal(fresh.stats.view().ask, false);
  assert.equal(make({ data: fresh.data }).stats.view().ask, false);
  // AIC_NO_STATS 면 보이지 않는다
  assert.equal(make({ env: { AIC_NO_STATS: '1' } }).stats.view().ask, false);
});

test('보내는 동안 새로 적은 숫자와 끄기를 지우지 않는다. 한 번에 하나만 돈다', async () => {
  const { stats, clock, site, file } = make({ on: true });
  stats.opened(plugin('aic.story'));
  clock.now += DAY;
  site.answer = 'hang';
  const pending = stats.check();
  assert.equal(stats.check(), pending, '도는 것이 있으면 그것을 돌려준다');
  stats.opened(plugin('aic.tree'));
  await pending;
  site.answer = 200;
  const r = await stats.check();
  assert.deepEqual(r.sent.map((x) => x.day), ['2026-12-02']);
  assert.deepEqual(file().pending.map((d: { day: string; plugins: Array<{ id: string }> }) => [d.day, d.plugins.map((p) => p.id)]), [['2026-12-03', ['aic.tree']]]);

  // 보내는 동안 사람이 껐으면 켜지 않는다. 이미 보낸 보고는 마지막으로 보낸 보고로 남는다
  clock.now += USAGE_SEND_EVERY_MS;
  site.answer = () => {
    stats.setOn(false);
    return 200;
  };
  assert.deepEqual((await stats.check()).sent.map((x) => x.day), ['2026-12-03']);
  const f = file();
  assert.equal(f.on, false);
  assert.deepEqual(f.pending, []);
  assert.equal(f.lastSent.report.day, '2026-12-03');
});
