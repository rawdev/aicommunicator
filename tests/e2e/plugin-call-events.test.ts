// 화면의 요청이 부른 플러그인 호출의 알림(rawdev 2026-12-15). 플러그인 호출은 코어의 주 스레드에서 돌아 그동안 코어가 다른 요청에 답하지 못한다.
// 호스트 화면은 요청마다 x-aic-request 머리글에 표를 붙이고, 코어는 그 요청이 플러그인을 부르면 그 사람의 작업에 매이지 않는 화면 알림 연결
// (/api/events)에 plugin-call start 와 end 를 보낸다. 코어의 HTTP 서버를 켜고 실제 HTTP 로, 표를 단 사람의 요청에만 알리는지, AI 의 연결과
// 작업의 알림 연결에는 가지 않는지, 표가 없거나 모양이 틀리면 알리지 않는지 본다. 마지막 시험은 다른 프로세스의 클라이언트로 start 가 호출이
// 끝나기 전에 닿는지 본다(http 는 쓴 것을 다음 차례까지 묶어 두므로 풀지 않으면 호출이 끝난 뒤에야 나간다). 화면 쪽은 host-busy-note.test.ts 다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { AI_ID, Auth, HUMAN_ID, makePlugin, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { world } from '../conformance/helpers.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';

const closers: Array<() => Promise<void>> = [];
after(async () => {
  for (const c of closers.reverse()) await c().catch(() => {});
});

/** 쪽지 플러그인에 input.spin 만큼 도는 고리를 더한 것. 시각을 읽을 수 없는 플러그인 안에서 호출을 오래 걸리게 한다. */
const slow: LoadedPlugin = makePlugin(
  { ...fixture.manifest },
  `${fixture.code}
var fixturePlan = globalThis.__aicPlugin.plan;
globalThis.__aicPlugin.plan = function (s, op, ctx) {
  var spin = op.input && op.input.spin;
  if (typeof spin === 'number') { var x = 0; for (var i = 0; i < spin; i += 1) x += i % 7; }
  return fixturePlan(s, op, ctx);
};`,
);

interface Stream {
  text: string;
  close: () => Promise<void>;
}

async function until(cond: () => boolean, what: string, ms = 10_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`기다리다 끝남: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function openStream(url: string, key: string): Promise<Stream> {
  const res = await fetch(url, { headers: { authorization: `Bearer ${key}` } });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const s: Stream = { text: '', close: async () => {} };
  const pump = (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      s.text += dec.decode(value, { stream: true });
    }
  })();
  s.close = async () => {
    await reader.cancel().catch(() => {});
    await pump.catch(() => {});
  };
  await until(() => s.text.includes(': connected'), '알림 연결');
  return s;
}

type PluginCall = { phase: 'start' | 'end'; request: string; plugin?: string };
const pluginCalls = (text: string): PluginCall[] => [...text.matchAll(/^event: plugin-call\ndata: (.*)$/gm)].map((m) => JSON.parse(m[1]) as PluginCall);

async function callWorld() {
  const w = await world(undefined, [slow]);
  const auth = new Auth(w.storage);
  const aiKey = await auth.issue(AI_ID);
  const humanKey = await auth.issue(HUMAN_ID);
  const core: CoreServer = await startCoreServer({ engine: w.engine, auth, plugins: new Map([[slow.manifest.id, slow]]), port: 0 });
  closers.push(async () => {
    await core.close();
    await w.storage.close();
  });
  let n = 0;
  /** 쪽지 하나를 더하는 사람(또는 AI)의 요청. tag 가 있으면 머리글에 단다. */
  const addNote = async (opts: { key?: string; tag?: string; spin?: number } = {}) => {
    const res = await fetch(`${core.url}/api/documents/${w.documentId}/operations`, {
      method: 'POST',
      headers: { authorization: `Bearer ${opts.key ?? humanKey}`, 'content-type': 'application/json', ...(opts.tag !== undefined ? { 'x-aic-request': opts.tag } : {}) },
      body: JSON.stringify({ requestId: `pc-${(n += 1)}`, base: await w.latest(), steps: [{ op: 'note.add', input: { text: `쪽지 ${n}`, ...(opts.spin ? { spin: opts.spin } : {}) } }] }),
    });
    const body = (await res.json()) as { ok: boolean };
    assert.equal(body.ok, true, JSON.stringify(body));
    return body;
  };
  const stream = async (key: string, doc: string | null = null) => {
    const s = await openStream(doc === null ? `${core.url}/api/events` : `${core.url}/api/documents/${doc}/events`, key);
    closers.push(s.close);
    return s;
  };
  return { ...w, core, aiKey, humanKey, addNote, stream };
}

test('표를 단 사람의 요청이 플러그인을 부르면 그 사람의 작업 밖 알림 연결에만 plugin-call start 와 end 가 간다. 표가 없거나 틀린 요청, AI 의 요청은 알리지 않는다', async (ctx) => {
  const t = await callWorld();
  const person = await t.stream(t.humanKey);
  const personDoc = await t.stream(t.humanKey, t.documentId);
  const ai = await t.stream(t.aiKey);
  const aiDoc = await t.stream(t.aiKey, t.documentId);

  const tag = 'screen-req-0001';
  await t.addNote({ tag });
  await until(() => pluginCalls(person.text).some((e) => e.phase === 'end'), 'end 알림');
  const got = pluginCalls(person.text);
  assert.deepEqual(got[0], { phase: 'start', request: tag, plugin: 'aic.fixture' });
  // 쉬지 않고 잇달아 부른 호출은 묶이지만, 저장을 기다리는 사이에 끝을 보냈으면 다시 시작한다. 어느 쪽이든 start 와 end 가 번갈아 온다
  got.forEach((e, i) => {
    assert.equal(e.phase, i % 2 === 0 ? 'start' : 'end', JSON.stringify(got));
    assert.equal(e.request, tag);
    assert.deepEqual(Object.keys(e).sort(), e.phase === 'start' ? ['phase', 'plugin', 'request'] : ['phase', 'request']);
  });
  ctx.diagnostic(`plugin-call ${got.length}: ${got.map((e) => e.phase).join(' ')}`);
  const settled = person.text.length;

  // 표가 없는 요청, 모양이 틀린 표(짧다, 허용하지 않는 글자, 너무 길다), AI 키의 요청은 알리지 않는다
  await t.addNote();
  await t.addNote({ tag: 'short' });
  await t.addNote({ tag: 'has space 0001' });
  await t.addNote({ tag: 'x'.repeat(65) });
  await t.addNote({ key: t.aiKey, tag: 'ai-req-00000001' });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(pluginCalls(person.text.slice(settled)).length, 0, person.text.slice(settled));
  for (const [name, s] of [['사람의 작업 알림 연결', personDoc], ['AI 의 작업 밖 알림 연결', ai], ['AI 의 작업 알림 연결', aiDoc]] as const) {
    assert.ok(!s.text.includes('plugin-call'), `${name}에 plugin-call 이 갔다: ${s.text}`);
  }

  // 플러그인을 부르지 않는 요청은 표가 있어도 알리지 않는다
  await fetch(`${t.core.url}/api/documents`, { headers: { authorization: `Bearer ${t.humanKey}`, 'x-aic-request': 'screen-req-0002' } });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pluginCalls(person.text.slice(settled)).length, 0);
});

test('start 는 플러그인 호출이 주 스레드를 막는 동안 다른 프로세스의 화면에 닿는다', { timeout: 60_000 }, async (ctx) => {
  const t = await callWorld();
  // 이 컴퓨터에서 고리 하나가 얼마나 걸리는지 잰다. 호출 하나가 0.9초쯤 걸리게 한다(플러그인 호출의 시간 제한은 10초다)
  const probe = 2_000_000;
  const began = Date.now();
  await t.apply(t.ai, await t.latest(), [{ op: 'note.add', input: { text: '잰다', spin: probe } }]);
  const spin = Math.max(probe, Math.round((probe * 900) / Math.max(1, Date.now() - began)));

  // 클라이언트는 다른 프로세스다. 같은 프로세스면 서버가 막힌 동안 클라이언트도 읽지 못한다
  const client = `
const c = JSON.parse(process.env.AIC_PLUGIN_CALL_CHECK);
const auth = { authorization: 'Bearer ' + c.key };
const res = await fetch(c.url + '/api/events', { headers: auth });
const reader = res.body.getReader();
const dec = new TextDecoder();
let text = '';
let eventAt = null;
const pump = (async () => {
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    text += dec.decode(value, { stream: true });
    if (eventAt === null && text.includes('"phase":"start","request":"' + c.tag + '"')) eventAt = Date.now();
  }
})();
while (!text.includes(': connected')) await new Promise((r) => setTimeout(r, 5));
const sent = Date.now();
const r = await fetch(c.url + '/api/documents/' + c.doc + '/operations', {
  method: 'POST',
  headers: { ...auth, 'content-type': 'application/json', 'x-aic-request': c.tag },
  body: JSON.stringify({ requestId: 'pc-slow', base: c.base, steps: [{ op: 'note.add', input: { text: '느린 쪽지', spin: c.spin } }] }),
});
const body = await r.json();
const answerAt = Date.now();
await reader.cancel().catch(() => {});
console.log(JSON.stringify({ ok: body.ok, eventAfter: eventAt === null ? null : eventAt - sent, answerAfter: answerAt - sent }));
process.exit(0);
`;
  const env = { ...process.env, AIC_PLUGIN_CALL_CHECK: JSON.stringify({ url: t.core.url, key: t.humanKey, doc: t.documentId, base: await t.latest(), spin, tag: 'screen-req-slow1' }) };
  const out = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', client], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(stdout) : reject(new Error(`클라이언트가 ${code} 로 끝났다: ${stderr}`))));
  });
  const r = JSON.parse(out.trim().split('\n').pop()!) as { ok: boolean; eventAfter: number | null; answerAfter: number };
  // 보낸 뒤 start 가 닿은 ms 와 답이 온 ms
  ctx.diagnostic(`spin ${spin}: ${out.trim()}`);
  assert.equal(r.ok, true, out);
  assert.notEqual(r.eventAfter, null, `start 가 오지 않았다: ${out}`);
  // 호출이 0.9초쯤 막는다. start 가 호출이 끝난 뒤에 나갔다면 답과 거의 같은 때에 닿는다
  assert.ok(r.answerAfter - r.eventAfter! >= 400, `start 가 답보다 충분히 먼저 닿지 않았다: ${out}`);
});

test('플러그인 호출이 주 스레드를 5초 넘게 막아도, 그동안 쉬던 연결로 보낸 요청이 끊기지 않는다(keepAliveTimeout)', { timeout: 90_000 }, async (ctx) => {
  const t = await callWorld();
  // 호출 하나가 6.5초쯤 걸리게 한다. Node 의 기본값(5초)이면 막힘이 풀릴 때 쉬던 연결이 닫혀 그 위의 요청이 ECONNRESET 으로 끊긴다
  // 두 번 재어 뒤의 값을 쓴다(첫 호출은 실행기를 데우느라 느리다)
  const probe = 4_000_000;
  let took = 1;
  for (let k = 0; k < 2; k += 1) {
    const began = Date.now();
    await t.apply(t.ai, await t.latest(), [{ op: 'note.add', input: { text: '잰다', spin: probe } }]);
    took = Math.max(1, Date.now() - began);
  }
  const spin = Math.max(probe, Math.round((probe * 7000) / took));

  // 클라이언트는 다른 프로세스다. 첫 요청으로 연결을 열고, 서버가 막힌 사이(1.5초 뒤)에 같은 연결로 둘째 요청을 보낸다
  const client = `
const c = JSON.parse(process.env.AIC_KEEP_ALIVE_CHECK);
const auth = { authorization: 'Bearer ' + c.key };
const first = await fetch(c.url + '/api/documents', { headers: auth });
await first.text();
console.log('ready');
await new Promise((r) => setTimeout(r, 1500));
try {
  const second = await fetch(c.url + '/api/documents', { headers: auth });
  await second.text();
  console.log(JSON.stringify({ status: second.status }));
} catch (e) {
  console.log(JSON.stringify({ error: String(e && e.cause && e.cause.code || e) }));
}
process.exit(0);
`;
  const env = { ...process.env, AIC_KEEP_ALIVE_CHECK: JSON.stringify({ url: t.core.url, key: t.humanKey }) };
  const child = spawn(process.execPath, ['--input-type=module', '-e', client], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`클라이언트가 ${code} 로 끝났다: ${stderr}`))));
  });
  const ready = new Promise<void>((resolve) => {
    child.stdout.on('data', (d) => {
      stdout += d;
      if (stdout.includes('ready')) resolve();
    });
  });
  await ready;
  const blockStart = Date.now();
  await t.apply(t.ai, await t.latest(), [{ op: 'note.add', input: { text: '막는다', spin } }]);
  const blocked = Date.now() - blockStart;
  await done;
  ctx.diagnostic(`막힌 ms ${blocked}: ${stdout.trim()}`);
  assert.ok(blocked > 5500, `호출이 5초 넘게 막지 않아 이 시험이 보는 경우가 아니다: ${blocked}ms`);
  const r = JSON.parse(stdout.trim().split('\n').pop()!) as { status?: number; error?: string };
  assert.equal(r.status, 200, stdout);
});
