// 임시 데이터 폴더에서 실제 코어, MCP와 HTTP를 사용한다. 단위 시험에서는 항상 모의 실행기를 쓴다.
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startCore, type RunningCore } from '../../packages/core/src/start.ts';
import { newAiConnection } from '../../packages/core/src/host/start-guide.ts';
import { CursorSetting } from '../../packages/core/src/settings/cursor.ts';
import type { BackgroundEnd, BackgroundRunner, BackgroundStart } from '../../packages/core/src/turns/background.ts';
import { makeRoutine } from '../agent-fixture.ts';
import type { Routine, Worker } from '@aic/protocol/routine';
import { choose } from './start-helper.ts';
import { readChatWakes } from '../../packages/cli/src/watch.ts';

process.env.AIC_NO_BROWSER = '1';
const packages = path.resolve(import.meta.dirname, '../../packages');
export const sample = () => {
  const design = makeRoutine('news', 'ko');
  (design.roles[2] as Worker).ai.engine = 'claude';
  return design;
};
export async function setup(t: TestContext, plan = sample(), execute: boolean | (() => BackgroundRunner) = false) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-routine-'));
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-role-')));
  new CursorSetting({ data }).set(false);
  let core: RunningCore;
  const clients = new Set<Client>(),
    watches = new Set<AbortController>();
  const opens: string[] = [];
  const jobs: (BackgroundStart & { end: (end: BackgroundEnd) => void; stopped: boolean })[] = [];
  const status = { account: 'demo-account', pays: 'plan' as 'plan' | 'key', model: 'alpha', ready: true };
  const background: BackgroundRunner = {
    status: async (engine) => ({
      engine,
      app: engine === 'codex' ? 'Codex' : 'Claude Code',
      account: status.account,
      pays: status.pays,
      ready: status.ready,
      why: status.ready ? null : 'signed_out',
      readsFiles: true,
      models: [{ id: status.model, name: 'Alpha', isDefault: true, efforts: ['low', 'high'] }],
    }),
    start(o, end) {
      if (!execute) assert.fail('The designer never runs an AI.');
      jobs.push({ ...o, end, stopped: false });
    },
    stop(id) {
      const item = jobs.find(j => j.id === id);
      if (item) item.stopped = true;
    },
    async stopAll() {},
  };
  async function boot() {
    core = await startCore({
      port: 0,
      data,
      language: 'ko',
      pluginDirs: [packages],
      watchCommand: 'aic-test watch',
      aiConnection: newAiConnection(),
      background: typeof execute === 'function' ? execute() : background,
      log: () => {},
      error: () => {},
      launch: {
        apps: async () => ({
          claude: { registered: true, installed: true, route: 'claude-code' },
          chatgpt: { registered: true, installed: true, route: 'codex' },
        }),
        register: async () => ({ ok: false, output: '' }),
        open: (address) => {
          opens.push(address);
          return true;
        },
      },
    });
  }
  async function down() {
    for (const s of watches) s.abort();
    for (const c of clients) await c.close().catch(() => {});
    clients.clear();
    watches.clear();
    await core.close();
  }
  await boot();
  t.after(async () => {
    await down();
    for (const dir of [folder, data]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  async function chat(id = randomUUID()) {
    const c = new Client({ name: 'claude-code', version: '1' });
    clients.add(c);
    await c.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', core.url), {
        requestInit: { headers: { Authorization: 'Bearer ' + core.keys.ai, 'x-aic-chat': id } },
      }),
    );
    const call = async (tool: string, args: Record<string, unknown>) => {
      const res = (await c.callTool({ name: tool, arguments: args })) as { content: { text?: string }[] };
      const body = res.content.map((e) => e.text ?? '').join('\n');
      return body.startsWith('{') ? JSON.parse(body) : { text: body };
    };
    return { id, call, close: () => c.close() };
  }
  const who = await chat();
  const made = await choose(
    core!.url,
    core!.keys.human,
    await who.call('create_document', { title: '루틴 시험', plugin: 'aic.agent' }),
  );
  assert.ok(made.documentId, JSON.stringify(made));
  const document = made.documentId;
  const base = '/api/documents/' + document;
  const get = async (p: string, body?: unknown, ai = false) => {
    const res = await fetch(core.url + base + p, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + (ai ? core.keys.ai : core.keys.human), 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return (await res.json()) as any;
  };
  const watch = async (id: string) => {
    const controller = new AbortController();
    watches.add(controller);
    const r = await fetch(core.url + base + '/events?chat=' + id, {
      headers: { authorization: 'Bearer ' + core.keys.ai },
      signal: controller.signal,
    });
    void r.text().catch(() => {});
    return () => controller.abort();
  };
  const inbox = (id: string) => readChatWakes({
    url: core.url, key: core.keys.ai, chat: id, document, signal: AbortSignal.timeout(5000),
  });
  const bridgeEnv = () => ({ AIC_URL: core.url + '/mcp', AIC_KEY: core.keys.ai });
  const send = async (op: string, input: Record<string, unknown>) =>
    who.call('apply_operation', {
      document,
      request_id: randomUUID(),
      base_revision: (await get('/instances')).latest,
      steps: [{ op, input }],
    });
  const result = await send('routine.add', { routine: plan });
  assert.equal(result.ok, true, JSON.stringify(result));
  const read = () => get('/concept');
  const concept = await read();
  const row = (concept.withOthers ?? concept.body).routines[0];
  assert.deepEqual(row.routine, plan);
  const rolePath = '/routine-roles?instance=' + concept.instance + '&record=' + row.id;
  const role = (k = '', body?: unknown, ai = false) => get(rolePath + (k ? '&role=' + k : ''), body, ai);
  const act = async (k: string, action: string, more: Record<string, unknown> = {}) =>
    role(k, { action, seen: (await role(k)).seen, ...more });
  const link = async (k: string) => {
    const out = await act(k, 'open');
    assert.equal(out.opened, true, JSON.stringify(out));
    const waiting = await role(k);
    assert.equal(waiting.assigned, false);
    assert.equal(waiting.states[0].state, 'waiting');
    const code = /routine_link "([^"]+)"/.exec(waiting.line)?.[1];
    assert.ok(code);
    return code;
  };
  const run = (body?: unknown, ai = false, query = '') => get(rolePath.replace('routine-roles', 'routine-run') + query, body, ai);
  const review = (more = {}) => run({ action: 'review', ...more });
  const go = async (more: Record<string, any> = {}, approvals: Record<string, unknown> = {}) => {
    const out = await review(more);
    assert.ok(out.ok, JSON.stringify(out));
    const permissions = out.roles.filter((r: any) => r.ai.mode === 'background' || plan.roles.find(p => p.key === r.role)?.part === 'record')
      .map((r: any) => ({ role: r.role, allow: approvals[r.role] ?? { webSearch: false, webFetch: false } }));
    return run({ action: more.run ? 'retry' : 'start', ...more, permissions, seen: out.seen, confirmHigh: out.high });
  };
  const job = async (index: number) => {
    await until(() => !!jobs[index], 'background ' + index);
    const info = jobs[index];
    const c = new Client({ name: 'claude-code', version: '1' });
    clients.add(c);
    await c.connect(new StreamableHTTPClientTransport(new URL(info.url), {
      requestInit: { headers: { Authorization: 'Bearer ' + info.ticket } },
    }));
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await c.callTool({ name, arguments: args }) as { content: { text: string }[] };
      return JSON.parse(res.content[0].text);
    };
    const submit = (ans: unknown) => call('submit_result', { result: JSON.stringify(ans) });
    const finish = async (ans: unknown) => {
      const v = await submit(ans);
      assert.ok(v.ok, JSON.stringify(v));
      info.end({ cause: null, note: '' });
    };
    return { info, call, submit, finish, tools: (await c.listTools()).tools.map(t => t.name).sort() };
  };
  const state = async (name: string) => {
    await until(async () => (await run()).view?.state === name, name);
    return (await run()).view;
  };
  return { role, act, link, who, chat, watch, inbox, bridgeEnv, document, opens, status, plan, read, id: row.id, send, folder, data, down, boot, run, go, job, jobs, get, review, state };
}

export async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 160; i++) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 30));
  }
  assert.fail('Timed out: ' + what);
}
