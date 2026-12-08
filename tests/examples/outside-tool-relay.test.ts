// 바깥 툴 예제의 중계기(examples/outside-tool/relay/relay.mjs)와 가짜 편집기(tool/editor.mjs)의 통로(가이드 4.10절 7번). 편집기를 빈 포트에
// 켜고 중계기를 MCP 클라이언트로 불러 describe 와 동작마다 답을 본다. 편집기는 키가 틀리거나 없거나, Origin 이 다른 곳이거나, Host 가 다르면
// 거절한다. 키는 시험마다 새로 만들고 어디에도 찍지 않는다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startEditor } from '../../examples/outside-tool/tool/editor.mjs';

const relayPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../examples/outside-tool/relay/relay.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-outside-tool-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const newKey = () => randomBytes(24).toString('base64url');

type Answer = { ok: boolean; data?: Record<string, unknown> & { boxes?: Array<Record<string, unknown>> }; error?: { code: string; message?: string } };

/** 중계기를 켜서 MCP 로 잇는다. env 는 AIC 가 connections.json 과 secrets.json 의 env 로 넘기는 것과 같다. */
async function relay(env: Record<string, string>) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [relayPath], env: { ...getDefaultEnvironment(), ...env }, stderr: 'pipe' });
  const client = new Client({ name: 'aic-test', version: '0.0.0' });
  await client.connect(transport);
  let n = 0;
  const call = async (action: string, input: unknown = {}): Promise<Answer> => {
    const r = await client.callTool({ name: 'aic_relay_call', arguments: { requestId: `q${(n += 1)}`, action, input } });
    return r.structuredContent as Answer;
  };
  return { client, call, close: () => client.close() };
}

/** 편집기에 HTTP 요청을 직접 보낸다. Host 와 Origin 을 마음대로 넣으려고 fetch 대신 http 를 쓴다. */
function raw(port: number, opts: { path?: string; method?: string; headers?: Record<string, string>; body?: string }) {
  return new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: opts.path ?? '/api/scene', method: opts.method ?? 'GET', headers: opts.headers ?? {} }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

test('중계기: describe 와 일곱 동작이 편집기에 닿고, 입력은 중계기에서도 다시 검사한다', async () => {
  const key = newKey();
  const editor = await startEditor({ key, port: 0, sceneFile: path.join(tmp, 'scene-a.json') });
  const r = await relay({ OUTSIDE_TOOL_URL: editor.url, OUTSIDE_TOOL_KEY: key });
  try {
    const tools = await r.client.listTools();
    assert.deepEqual(tools.tools.map((t) => t.name).sort(), ['aic_relay_call', 'aic_relay_describe']);
    const described = (await r.client.callTool({ name: 'aic_relay_describe', arguments: { protocols: ['aic-relay/0.1'] } })).structuredContent as {
      protocol: string;
      destinations: Array<{ name: string; host?: string }>;
      actions: Array<{ name: string; direction: string; input: { type: string } }>;
    };
    assert.equal(described.protocol, 'aic-relay/0.1');
    assert.deepEqual(described.destinations, [{ name: 'The example editor on this computer', host: '127.0.0.1' }]);
    assert.deepEqual(
      described.actions.map((a) => [a.name, a.direction, a.input.type]),
      [
        ['read_scene', 'read', 'object'],
        ['read_selection', 'read', 'object'],
        ['set_boxes', 'send', 'object'],
        ['create_boxes', 'send', 'object'],
        ['delete_boxes', 'send', 'object'],
        ['reveal', 'send', 'object'],
        ['link_scene', 'send', 'object'],
      ],
    );
    // 플러그인 manifest 의 동작 목록과 같다
    const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(relayPath), '../plugin/manifest.json'), 'utf8')) as { requires: { external: Array<{ relay: { connection: string; actions: string[] } }> } };
    assert.deepEqual(manifest.requires.external[0].relay.actions, described.actions.map((a) => a.name));

    const empty = await r.call('read_scene');
    assert.deepEqual(empty, { ok: true, data: { version: 0, selectionVersion: 0, changed: true, link: null, boxes: [], removed: [] } });
    const link = 'ab'.repeat(16);
    assert.equal((await r.call('link_scene', { link })).ok, true);

    const made = await r.call('create_boxes', { boxes: [{ aicId: 'box1', name: 'One', x: 10, y: 20, color: 'red' }, { aicId: 'box2', name: 'Two', x: 200, y: 20, color: 'blue' }] });
    assert.deepEqual(made.data?.boxes, [{ aicId: 'box1', id: 't1', created: true }, { aicId: 'box2', id: 't2', created: true }]);
    const again = await r.call('create_boxes', { boxes: [{ aicId: 'box1', name: 'One', x: 10, y: 20, color: 'red' }] });
    assert.deepEqual(again.data?.boxes, [{ aicId: 'box1', id: 't1', created: false }], '같은 record id 는 두 번 만들지 않는다');

    const one = { name: 'One', x: 10, y: 20, color: 'red' };
    const set = await r.call('set_boxes', { boxes: [{ id: 't1', expect: one, x: 500, aicId: 'box1', base: { ...one, x: 500 } }, { id: 't2', expect: one, x: 1 }] });
    assert.deepEqual([set.data?.missing, set.data?.skipped], [[], ['t2']], '기대한 값이 아니면 건너뛴다');
    assert.equal(editor.scene().boxes[0].x, 500);
    assert.equal(editor.scene().boxes[1].x, 200);

    const scene = await r.call('read_scene');
    const version = scene.data?.version as number;
    assert.deepEqual(scene.data?.boxes?.[0], { id: 't1', name: 'One', x: 500, y: 20, color: 'red', aicId: 'box1', base: { ...one, x: 500 } });
    assert.equal(scene.data?.link, link);
    assert.deepEqual(await r.call('read_scene', { since: version }), { ok: true, data: { version, selectionVersion: 0, changed: false } }, '바뀐 것이 없으면 번호만 온다');

    const shown = await r.call('reveal', { ids: ['t2'] });
    assert.deepEqual(shown.data, { selectionVersion: 1, selected: ['t2'] });
    assert.deepEqual((await r.call('read_selection')).data, { selectionVersion: 1, selected: ['t2'] });

    const del = await r.call('delete_boxes', { boxes: [{ id: 't2', expect: { name: 'Two', x: 200, y: 20, color: 'blue' } }], forget: [] });
    assert.deepEqual(del.data?.deleted, ['t2']);
    assert.deepEqual(editor.scene().boxes.map((b) => b.id), ['t1']);

    // 중계기도 입력을 검사한다(코어가 먼저 검사하지만 중계기는 따로 켤 수 있는 프로그램이다)
    const bad = await r.call('set_boxes', { boxes: [{ id: 't1', color: 'pink' }] });
    assert.equal(bad.ok, false);
    assert.equal(bad.error?.code, 'INVALID_REQUEST');
    assert.equal((await r.call('set_boxes', { boxes: [{ id: '../t1' }] })).error?.code, 'INVALID_REQUEST');
    assert.equal((await r.call('reveal', { ids: ['t1'], extra: 1 })).error?.code, 'INVALID_REQUEST');
    assert.equal((await r.call('drop_table', {})).error?.code, 'UNSUPPORTED');
    // 장면 파일에도 남는다
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'scene-a.json'), 'utf8')) as { boxes: Array<{ id: string }> };
    assert.deepEqual(saved.boxes.map((b) => b.id), ['t1']);
  } finally {
    await r.close();
    await editor.close();
  }
});

test('중계기: 키가 틀리거나 없으면 AUTH_REQUIRED, 편집기가 꺼져 있으면 TOOL_FAILURE, 127.0.0.1 이 아닌 주소는 쓰지 않는다', async () => {
  const key = newKey();
  const editor = await startEditor({ key, port: 0, sceneFile: path.join(tmp, 'scene-b.json') });
  const wrong = await relay({ OUTSIDE_TOOL_URL: editor.url, OUTSIDE_TOOL_KEY: newKey() });
  const none = await relay({ OUTSIDE_TOOL_URL: editor.url });
  const elsewhere = await relay({ OUTSIDE_TOOL_URL: 'http://example.com:4390', OUTSIDE_TOOL_KEY: key });
  try {
    const w = await wrong.call('read_scene');
    assert.equal(w.error?.code, 'AUTH_REQUIRED');
    assert.ok(!JSON.stringify(w).includes(key), '답에 키가 없다');
    assert.equal((await none.call('read_scene')).error?.code, 'AUTH_REQUIRED');
    const e = await elsewhere.call('read_scene');
    assert.deepEqual([e.error?.code, e.error?.message], ['TOOL_FAILURE', 'OUTSIDE_TOOL_URL must be http://127.0.0.1:<port>']);
    assert.equal(editor.scene().version, 0, '아무것도 바뀌지 않았다');
  } finally {
    await Promise.all([wrong.close(), none.close(), elsewhere.close()]);
    await editor.close();
  }
  // 편집기가 꺼진 뒤
  const off = await relay({ OUTSIDE_TOOL_URL: editor.url, OUTSIDE_TOOL_KEY: key });
  try {
    const r = await off.call('read_scene');
    assert.equal(r.error?.code, 'TOOL_FAILURE');
    assert.match(r.error?.message ?? '', /does not answer/);
  } finally {
    await off.close();
  }
});

test('편집기: 127.0.0.1 에만 열고, 키가 없거나 틀리면 401, 다른 곳의 Origin 이나 다른 Host 는 403 이다. 자기 쪽 화면의 Origin 만 받는다', async () => {
  const key = newKey();
  const editor = await startEditor({ key, port: 0, sceneFile: path.join(tmp, 'scene-c.json') });
  const host = `127.0.0.1:${editor.port}`;
  const auth = { authorization: `Bearer ${key}` };
  try {
    assert.equal((await raw(editor.port, { headers: { host, ...auth } })).status, 200);
    assert.equal((await raw(editor.port, { headers: { host } })).status, 401);
    assert.equal((await raw(editor.port, { headers: { host, authorization: `Bearer ${newKey()}` } })).status, 401);
    assert.equal((await raw(editor.port, { headers: { host, authorization: key } })).status, 401, 'Bearer 가 없으면 받지 않는다');
    // 웹 페이지가 보낸 요청(Origin 이 있다)은 키가 맞아도 받지 않는다
    const fromPage = await raw(editor.port, { headers: { host, ...auth, origin: 'https://evil.example' } });
    assert.equal(fromPage.status, 403);
    const post = await raw(editor.port, {
      method: 'POST',
      path: '/api/edit',
      headers: { host, ...auth, origin: 'http://localhost:3000', 'content-type': 'application/json' },
      body: JSON.stringify({ do: 'create', name: 'X', x: 1, y: 1, color: 'red' }),
    });
    assert.equal(post.status, 403);
    assert.equal(editor.scene().boxes.length, 0);
    assert.equal((await raw(editor.port, { headers: { host, ...auth, origin: 'null' } })).status, 403);
    // 다른 이름으로 이 포트에 닿는 요청(DNS rebinding)은 받지 않는다. 화면 HTML 도 같다
    assert.equal((await raw(editor.port, { headers: { host: `attacker.example:${editor.port}`, ...auth } })).status, 403);
    assert.equal((await raw(editor.port, { headers: { host: `localhost:${editor.port}`, ...auth } })).status, 403);
    assert.equal((await raw(editor.port, { path: '/', headers: { host: `attacker.example:${editor.port}` } })).status, 403);
    // 편집기 자기 화면(같은 origin)의 요청은 키와 함께 받는다
    const own = await raw(editor.port, {
      method: 'POST',
      path: '/api/edit',
      headers: { host, ...auth, origin: editor.url, 'content-type': 'application/json' },
      body: JSON.stringify({ do: 'create', name: 'Mine', x: 1, y: 1, color: 'red' }),
    });
    assert.equal(own.status, 200);
    assert.equal(editor.scene().boxes.length, 1);
    // 화면 HTML 은 키 없이 받지만 키는 들어 있지 않다(키는 주소의 # 뒤에서 읽는다). CSP 가 붙는다
    const page = await raw(editor.port, { path: '/', headers: { host } });
    assert.equal(page.status, 200);
    assert.ok(!page.body.includes(key));
    assert.match(String(page.headers['content-security-policy']), /default-src 'none'.*connect-src 'self'.*frame-ancestors 'none'/);
    // 127.0.0.1 이 아닌 주소로는 닿지 않는다
    const addresses = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a!.address);
    for (const a of addresses.slice(0, 2)) {
      await assert.rejects(
        () =>
          new Promise((resolve, reject) => {
            const req = http.request({ host: a, port: editor.port, path: '/api/scene', timeout: 2000 }, resolve);
            req.on('error', reject);
            req.on('timeout', () => req.destroy(new Error('timeout')));
            req.end();
          }),
      );
    }
  } finally {
    await editor.close();
  }
});

test('편집기: 키가 16자보다 짧으면 켜지지 않는다', async () => {
  await assert.rejects(() => startEditor({ key: 'short', port: 0, sceneFile: path.join(tmp, 'scene-d.json') }), /at least 16 characters/);
});
