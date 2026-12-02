// 제조사 점검(032 31.5절, link-tools.md 11절). 점검의 논리(vendorCheck)를 시험용 서버에 메모리 안 연결로 붙여, 바른 서버는 실패가 없고
// 틀린 행동마다 그 단계가 실패하는지 본다. 끝에는 연결 정의 파일과 인증 정보 파일로 붙는 checkLink 와 명령 입구(aic check-link,
// npm run check:link 의 스크립트)를 로컬 HTTP 로 띄운 시험용 서버에 실제로 붙여 본다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolSchemas } from '@aic/link-protocol';
import {
  CHECK_BUNDLE_TITLE,
  checkLines,
  checkLink,
  fixedConnections,
  mcpCaller,
  readMessageTable,
  schemaDifference,
  terminalSafe,
  vendorCheck,
  type CallOutcome,
  type CheckStep,
  type MessageTableState,
  type VendorCheckOptions,
} from '../../packages/core/src/index.ts';
import { defaultStorageIn } from '../../packages/core/src/store/storages.ts';
import { LinkTestServer, type LinkServerOptions } from '../fixtures/link-server.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-vendor-check-'));
  dirs.push(d);
  return d;
};
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const FULL = { update: true, observe: true, conditionalUpdate: true, remove: true, idempotentRequests: true };
/** 같은 requestId 에 같은 내용을 다시 보내는 두 단계. 진행 중에 다시 보낸 것과 끝난 뒤 다시 보낸 것을 나눈다. */
const SAME_RUNNING = 'Same request in progress (same content with the same requestId)';
const SAME_DONE = 'Same request after it ended (same content with the same requestId)';

async function run(options: LinkServerOptions, setup?: (s: LinkTestServer) => void, check: VendorCheckOptions = {}) {
  const server = new LinkTestServer(options);
  setup?.(server);
  const caller = mcpCaller(() => server.connect(), 2000);
  try {
    const steps = await vendorCheck(caller, { write: true, pollMs: 10, jobWaitMs: 3000, ...check });
    return { server, steps };
  } finally {
    await caller.close();
  }
}

function step(steps: CheckStep[], name: string): CheckStep {
  const s = steps.find((x) => x.name === name);
  assert.ok(s, `단계 ${name} 이 없다: ${steps.map((x) => x.name).join(', ')}`);
  return s;
}

const fails = (steps: CheckStep[]) => steps.filter((s) => s.result === 'fail');

/** 메시지 표를 임시 폴더에 쓰고 코어와 같은 방법으로 읽는다. */
function tableOf(content: unknown): MessageTableState {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'messages.json'), JSON.stringify(content));
  return readMessageTable(fixedConnections({}, dir), { transport: 'http', url: 'http://127.0.0.1:1/mcp', messages: 'messages.json' });
}

const TABLE = { format: 'aic-link-messages/1', version: '1.2.0', messages: { busy: { text: 'The renderer is busy. Try again later.' } } };

test('바른 서버(모든 지원)는 실패가 없고, 시험용 꾸러미 하나로 표현 하나만 만든다', async () => {
  const { server, steps } = await run({ support: FULL, costs: { send: 'free', update: 'paid' } });
  assert.deepEqual(fails(steps), []);
  for (const name of [
    'Tool list and declared schemas',
    'Description (aic_describe)',
    'Version choice and UNSUPPORTED_PROTOCOL',
    'Costs (costs)',
    'Send (aic_send) and the rules of section 3.5',
    SAME_DONE,
    'Different content with the same requestId',
    'Observe (aic_observe)',
    'Update (aic_update)',
    'conflict for a wrong expectedVersion',
    'Stated support and UNSUPPORTED (remove)',
    'Error shape and isError',
  ]) {
    assert.equal(step(steps, name).result, 'pass', `${name}: ${step(steps, name).reason}`);
  }
  // 보내기가 바로 done 이라 진행 중에 다시 보낼 요청이 없었다
  assert.equal(step(steps, SAME_RUNNING).result, 'skip');
  assert.match(step(steps, SAME_RUNNING).reason, /ended right away with status done, so there was no request in progress/);
  // 한도가 없으면 시험용 꾸러미는 구간 셋의 긴 글 그대로다
  assert.deepEqual((server.callsOf('aic_send')[0].args.bundle as { sections: Array<{ key: string }> }).sections.map((s) => s.key), ['s1', 's2', 's3']);
  assert.doesNotMatch(step(steps, 'Send (aic_send) and the rules of section 3.5').reason, /was reduced to/);
  assert.match(step(steps, 'Costs (costs)').reason, /send free, update paid/);
  assert.equal(step(steps, 'Message table').result, 'skip');
  assert.equal(step(steps, 'Same requestId after restarting the server').result, 'manual');
  assert.equal(step(steps, 'Report ids and the link between basedOn and after').result, 'manual');
  // 시험용임을 밝힌 꾸러미이고, 같은 requestId 를 다시 보내도 표현은 하나다.
  const sends = server.callsOf('aic_send');
  assert.equal((sends[0].args.bundle as { title: string }).title, CHECK_BUNDLE_TITLE);
  assert.equal(server.reps.size, 1);
  // 틀린 expectedVersion 은 적용되지 않았다.
  assert.equal(server.applied.filter((a) => a.requestId.endsWith('-conflict')).length, 0);
});

test('--yes 가 없으면 tools/list 와 aic_describe 만 부른다', async () => {
  const { server, steps } = await run({ support: FULL }, undefined, { write: false });
  assert.deepEqual(fails(steps), []);
  assert.deepEqual([...new Set(server.calls.map((c) => c.tool))], ['aic_describe']);
  assert.equal(step(steps, 'Write steps').result, 'skip');
  assert.equal(server.reps.size, 0);
});

test('보내기만 하는 서버는 밝히지 않은 단계를 건너뛰고 실패가 없다', async () => {
  // costs 칸도 밝히지 않는 서버다(시험용 서버는 빼면 free 를 밝힌다)
  const { steps } = await run({ costs: null });
  assert.deepEqual(fails(steps), []);
  for (const name of [SAME_RUNNING, SAME_DONE, 'Different content with the same requestId', 'Observe (aic_observe)', 'Update (aic_update)', 'conflict for a wrong expectedVersion', 'Stated support and UNSUPPORTED (remove)']) {
    assert.equal(step(steps, name).result, 'skip', name);
  }
  assert.equal(step(steps, 'Send (aic_send) and the rules of section 3.5').result, 'pass');
  assert.match(step(steps, 'Costs (costs)').reason, /unknown/);
});

test('remove 를 밝히지 않은 서버가 UNSUPPORTED 로 거절하면 통과한다', async () => {
  const { steps } = await run({ support: { ...FULL, remove: false } });
  assert.deepEqual(fails(steps), []);
  assert.match(step(steps, 'Stated support and UNSUPPORTED (remove)').reason, /refused with UNSUPPORTED/);
});

test('늦은 작업은 관찰로 기다린다', async () => {
  let timer: NodeJS.Timeout | undefined;
  const { steps } = await run({ support: { ...FULL, jobs: true } }, (s) => {
    s.nextSend({ kind: 'accepted' });
    timer = setInterval(() => {
      for (const r of s.reps.values()) if (r.job?.status === 'accepted' && !r.job.update) s.finishJob(r.externalId);
    }, 20);
  });
  clearInterval(timer);
  assert.deepEqual(fails(steps), []);
  assert.match(step(steps, 'Send (aic_send) and the rules of section 3.5').reason, /ended as done/);
  assert.equal(step(steps, 'Run-time check of a queued update').result, 'manual');
  // 첫 보내기가 accepted 라 기다리기 전에 같은 요청을 다시 보냈고, 같은 작업과 같은 표현을 받았다
  assert.equal(step(steps, SAME_RUNNING).result, 'pass', step(steps, SAME_RUNNING).reason);
  assert.match(step(steps, SAME_RUNNING).reason, /For the same request sent again while in progress, it returned the same job j-\d+ and the same representation r-\d+/);
  assert.equal(step(steps, SAME_DONE).result, 'pass', step(steps, SAME_DONE).reason);
});

/** aic_send 의 응답을 바꿔 끼우는 점검. change 는 몇 번째 aic_send 인지(1 부터)와 서버의 응답을 받아 새 응답을 돌려준다. */
async function runWith(options: LinkServerOptions, setup: (s: LinkTestServer) => void, change: (n: number, args: Record<string, unknown>, outcome: CallOutcome) => CallOutcome) {
  const server = new LinkTestServer(options);
  setup(server);
  const inner = mcpCaller(() => server.connect(), 2000);
  let n = 0;
  const caller = {
    ...inner,
    async call(tool: string, args: Record<string, unknown>) {
      if (tool !== 'aic_send') return inner.call(tool, args);
      n += 1;
      const count = n;
      return change(count, args, await inner.call(tool, args));
    },
  };
  try {
    const steps = await vendorCheck(caller, { write: true, pollMs: 10, jobWaitMs: 3000 });
    return { server, steps };
  } finally {
    await inner.close();
  }
}

/** 늦은 작업을 20ms 마다 끝내는 시험용 서버 준비. 돌려준 함수로 멈춘다. */
function finishJobs(s: LinkTestServer): () => void {
  const timer = setInterval(() => {
    for (const r of s.reps.values()) if (r.job?.status === 'accepted' && !r.job.update) s.finishJob(r.externalId);
  }, 20);
  return () => clearInterval(timer);
}

test('진행 중인 같은 요청: 기다리기 전에 다시 보낸 같은 요청에 다른 표현이나 다른 작업을 주면 그 단계가 실패한다', async () => {
  // 설명은 idempotentRequests 를 밝히지만 서버는 같은 요청을 다시 적용한다. 다시 보낸 것이 새 표현을 만든다
  let stop = () => {};
  const twice = await run({ support: { ...FULL, jobs: true, idempotentRequests: false }, description: { support: { ...FULL, jobs: true } } }, (s) => {
    s.nextSend({ kind: 'accepted' });
    stop = finishJobs(s);
  });
  stop();
  const a = step(twice.steps, SAME_RUNNING);
  assert.equal(a.result, 'fail', a.reason);
  assert.match(a.reason, /It returned r-\d+ instead of the first representation r-\d+ \(status done\)\. It seems to have received the same request twice and made one more representation/);
  // 다시 보낸 것은 기다리기 전이다: 첫 작업이 끝나기 전에 aic_send 가 두 번 왔다
  assert.equal(twice.server.callsOf('aic_send').length >= 2, true);

  // 같은 표현이지만 다른 작업 id 를 준다
  let stop2 = () => {};
  const job = await runWith(
    { support: { ...FULL, jobs: true } },
    (s) => {
      s.nextSend({ kind: 'accepted' });
      stop2 = finishJobs(s);
    },
    (n, _args, outcome) => {
      if (n !== 2 || outcome.kind !== 'response') return outcome;
      const result = structuredClone(outcome.result) as { structuredContent: { job?: string }; content: unknown[] };
      result.structuredContent.job = 'j-other';
      result.content = [{ type: 'text', text: JSON.stringify(result.structuredContent) }];
      return { kind: 'response', result };
    },
  );
  stop2();
  const b = step(job.steps, SAME_RUNNING);
  assert.equal(b.result, 'fail', b.reason);
  assert.match(b.reason, /It returned job j-other instead of job j-\d+ in progress \(status accepted\)/);
  // 끝난 뒤의 같은 요청은 같은 표현만 보므로 통과다
  assert.equal(step(job.steps, SAME_DONE).result, 'pass', step(job.steps, SAME_DONE).reason);
});

test('진행 중인 같은 요청: 첫 작업이 끝나지 않으면 끝난 뒤 같은 요청은 건너뛴다', async () => {
  const { steps } = await run({ support: { ...FULL, jobs: true } }, (s) => s.nextSend({ kind: 'accepted' }), { jobWaitMs: 100 });
  assert.equal(step(steps, 'Send (aic_send) and the rules of section 3.5').result, 'fail');
  assert.equal(step(steps, SAME_RUNNING).result, 'pass', step(steps, SAME_RUNNING).reason);
  const after = step(steps, SAME_DONE);
  assert.equal(after.result, 'skip');
  assert.match(after.reason, /Skipped because job j-\d+ of the first send did not end/);
});

/** 밝힌 maxBundleBytes 를 넘는 aic_send 를 공개 계약대로 TOO_LARGE 로 거절한다. 받은 꾸러미의 바이트를 남긴다. */
function tooLarge(maxBundleBytes: number, sizes: number[]) {
  return (_n: number, args: Record<string, unknown>, outcome: CallOutcome): CallOutcome => {
    const size = Buffer.byteLength(JSON.stringify(args.bundle), 'utf8');
    sizes.push(size);
    if (size <= maxBundleBytes) return outcome;
    const refused = { error: 'TOO_LARGE', message: 'Bundle exceeds the declared byte limit.' };
    return { kind: 'response', result: { content: [{ type: 'text', text: JSON.stringify(refused) }], isError: true, structuredContent: refused } };
  };
}

test('시험용 꾸러미는 서버가 밝힌 limits(maxBundleBytes, maxSections) 안에 들게 줄여 보내고, 한도를 지킨 서버는 실패가 없다', async () => {
  const sizes: number[] = [];
  const small = await runWith({ support: FULL, limits: { maxBundleBytes: 350 } }, () => {}, tooLarge(350, sizes));
  assert.deepEqual(fails(small.steps), []);
  assert.ok(sizes.length > 0 && sizes.every((x) => x <= 350), JSON.stringify(sizes));
  const sent = step(small.steps, 'Send (aic_send) and the rules of section 3.5');
  assert.equal(sent.result, 'pass', sent.reason);
  assert.match(sent.reason, /To fit the server's limits \(maxBundleBytes 350, maxSections none\), the test bundle was reduced to 3 sections, short text \(\d+ bytes\) and sent/);
  for (const name of [SAME_DONE, 'Different content with the same requestId', 'Observe (aic_observe)', 'Update (aic_update)', 'conflict for a wrong expectedVersion', 'Stated support and UNSUPPORTED (remove)']) {
    assert.equal(step(small.steps, name).result, 'pass', `${name}: ${step(small.steps, name).reason}`);
  }
  // 갱신의 꾸러미도 한도 안이다
  for (const c of small.server.callsOf('aic_update')) assert.ok(Buffer.byteLength(JSON.stringify(c.args.bundle), 'utf8') <= 350);

  // 구간 수 한도: 구간 둘로 보낸다
  const two = await run({ support: FULL, limits: { maxSections: 2 } });
  assert.deepEqual(fails(two.steps), []);
  assert.deepEqual((two.server.callsOf('aic_send')[0].args.bundle as { sections: Array<{ key: string }> }).sections.map((s) => s.key), ['s1', 's2']);
  assert.match(step(two.steps, 'Send (aic_send) and the rules of section 3.5').reason, /the test bundle was reduced to 2 sections \(\d+ bytes\) and sent/);
});

test('가장 작은 시험용 꾸러미도 limits 를 넘으면 쓰는 단계를 실패가 아니라 "이 한도로는 점검할 수 없다" 로 건너뛰고 아무것도 보내지 않는다', async () => {
  const { server, steps } = await run({ support: FULL, limits: { maxBundleBytes: 150 } });
  assert.deepEqual(fails(steps), []);
  const s = step(steps, 'Write steps');
  assert.equal(s.result, 'skip');
  assert.match(s.reason, /Cannot check with these limits\. Even the smallest test bundle \(1 section, \d+ bytes\) is over the limits the server stated \(maxBundleBytes 150, maxSections none\)/);
  assert.equal(server.callsOf('aic_send').length, 0);
  assert.equal(server.callsOf('aic_update').length, 0);
  assert.ok(!steps.some((x) => x.name.startsWith('Send (aic_send)')));
});

test('스키마에 어긋난 응답은 보내기 단계가 실패한다', async () => {
  const { steps } = await run({ support: FULL }, (s) => s.nextSend({ kind: 'raw', result: () => ({ content: [], structuredContent: { status: 'done' } }) }));
  const s = step(steps, 'Send (aic_send) and the rules of section 3.5');
  assert.equal(s.result, 'fail');
  assert.match(s.reason, /Does not match the output schema of aic_send/);
});

test('3.5절의 규칙을 어긴 응답(보내지 않은 키의 대응)은 보내기 단계가 실패한다', async () => {
  const bad = { status: 'done', representation: { externalId: 'r-x' }, version: 'v1', pieces: [{ id: 'p1' }], mapping: [{ keys: ['zz'], pieces: ['p1'], kind: 'whole' }] };
  const { steps } = await run({ support: FULL }, (s) => s.nextSend({ kind: 'raw', result: () => ({ content: [], structuredContent: bad }) }));
  const s = step(steps, 'Send (aic_send) and the rules of section 3.5');
  assert.equal(s.result, 'fail');
  // 점검의 출력은 제조사 자신이 읽으므로 까닭에 제조사가 정한 글자도 옮겨 적는다(link-tools.md 11절)
  assert.match(s.reason, /Keys in mapping\[0\] that are not a key of the sent bundle: zz/);
});

test('isError 와 오류 모양이 맞지 않으면 오류 모양 단계가 실패한다', async () => {
  const { steps } = await run({ support: FULL, faults: { errorWithoutIsError: true } });
  const s = step(steps, 'Error shape and isError');
  assert.equal(s.result, 'fail');
  assert.match(s.reason, /It has the error shape but isError is not true/);
  // 버전 고르기도 그 거절을 받지 못한다.
  assert.equal(step(steps, 'Version choice and UNSUPPORTED_PROTOCOL').result, 'fail');
  // 쓰는 단계 없이도 설명의 거절(UNSUPPORTED_PROTOCOL)로 잡는다.
  const read = await run({ support: FULL, faults: { errorWithoutIsError: true } }, undefined, { write: false });
  const r = step(read.steps, 'Error shape and isError');
  assert.equal(r.result, 'fail');
  assert.match(r.reason, /aic_describe: it returned a broken response: It has the error shape but isError is not true/);
});

test('선언한 스키마가 공개 스키마와 다르거나 없으면 도구 목록 단계가 실패하고, 선언한 스키마로도 응답을 검사한다', async () => {
  const server = new LinkTestServer({ support: FULL });
  const inner = mcpCaller(() => server.connect(), 2000);
  // 오류 갈래를 뺀 aic_send 출력 스키마와 출력 스키마가 없는 aic_observe 를 선언하는 서버를 흉내 낸다.
  const caller = {
    ...inner,
    listTools: async () => {
      const r = await inner.listTools();
      if (r.kind !== 'ok') return r;
      return {
        kind: 'ok' as const,
        tools: r.tools.map((t) => {
          if (t.name === 'aic_send') return { ...t, outputSchema: { ...(t.outputSchema as object), oneOf: [{ $ref: '#/$defs/success' }] } };
          if (t.name === 'aic_observe') return { name: t.name, inputSchema: t.inputSchema };
          return t;
        }),
      };
    },
  };
  server.nextSend({ kind: 'error', error: 'RATE_LIMITED', retryAfter: 3 });
  try {
    const steps = await vendorCheck(caller, { write: true, pollMs: 10 });
    const s = step(steps, 'Tool list and declared schemas');
    assert.equal(s.result, 'fail');
    assert.match(s.reason, /The output schema of aic_send differs from the public schema \(first difference: oneOf\)/);
    assert.match(s.reason, /aic_observe did not declare an output schema/);
    // SDK 클라이언트는 선언한 스키마로 검사하므로 오류 갈래가 없으면 거절을 받지 못한다.
    assert.match(step(steps, 'Send (aic_send) and the rules of section 3.5').reason, /Does not match the automatic check of the MCP SDK client \(the output schema the server declared\)/);
  } finally {
    await inner.close();
  }
});

test('같은 requestId 에 다른 내용을 받아들이면 그 단계가 실패한다', async () => {
  const { steps } = await run({ support: FULL, faults: { acceptChangedRequest: true } });
  const s = step(steps, 'Different content with the same requestId');
  assert.equal(s.result, 'fail');
  assert.match(s.reason, /It accepted different content with the same requestId/);
  assert.equal(step(steps, SAME_DONE).result, 'pass');
});

test('conditionalUpdate 를 밝히고 conflict 를 주지 않으면 그 단계가 실패한다', async () => {
  // 서버는 조건부 쓰기를 하지 않으면서 설명에서는 했다고 밝힌다.
  const { steps } = await run({ support: { ...FULL, conditionalUpdate: false }, description: { support: FULL } });
  const s = step(steps, 'conflict for a wrong expectedVersion');
  assert.equal(s.result, 'fail');
  assert.match(s.reason, /conditionalUpdate is true, but for a wrong expectedVersion it returned status done/);
});

test('밝힌 지원과 다른 UNSUPPORTED 는 그 단계가 실패한다', async () => {
  const { steps } = await run({ support: { ...FULL, remove: false }, description: { support: FULL } });
  const s = step(steps, 'Stated support and UNSUPPORTED (remove)');
  assert.equal(s.result, 'fail');
  assert.match(s.reason, /It stated support\.remove but refused with UNSUPPORTED/);
});

test('remove 를 밝히지 않고 받아들이면 실패한다', async () => {
  // 서버는 remove 를 하면서 설명에서는 하지 않는다고 밝힌다.
  const { steps } = await run({ support: FULL, description: { support: { ...FULL, remove: false } } });
  const s = step(steps, 'Stated support and UNSUPPORTED (remove)');
  assert.equal(s.result, 'fail', s.reason);
  assert.match(s.reason, /remove was accepted/);
});

test('메시지 표: 표에 없는 messageId 와 틀린 값은 실패하고, 표의 id 는 통과한다', async () => {
  const table = tableOf(TABLE);
  assert.equal(table.kind, 'ok');
  const good = await run({ support: FULL }, (s) => s.nextSend({ kind: 'done', messageId: 'busy' }), { table });
  assert.deepEqual(fails(good.steps), []);
  assert.equal(step(good.steps, 'Message table').result, 'pass');
  assert.equal(step(good.steps, 'messageId in responses').result, 'pass');

  const unknown = await run({ support: FULL }, (s) => s.nextSend({ kind: 'done', messageId: 'not_registered' }), { table });
  const u = step(unknown.steps, 'messageId in responses');
  assert.equal(u.result, 'fail');
  assert.match(u.reason, /not_registered is not in the message table/);

  const values = await run({ support: FULL }, (s) => s.nextSend({ kind: 'done', messageId: 'busy', messageValues: { extra: 1 } }), { table });
  assert.match(step(values.steps, 'messageId in responses').reason, /messageValues of busy do not match the values in the table/);

  // 오류 모양의 messageId 와 관찰의 job 도 본다.
  const err = await run({ support: FULL }, (s) => s.nextObserve({ kind: 'error', error: 'RATE_LIMITED', messageId: 'slow_down' }), { table });
  assert.match(step(err.steps, 'messageId in responses').reason, /aic_observe: slow_down is not in the message table/);

  const none = await run({ support: FULL }, (s) => s.nextSend({ kind: 'done', messageId: 'busy' }));
  assert.match(step(none.steps, 'messageId in responses').reason, /but there is no usable message table/);
});

test('틀린 메시지 표는 메시지 표 단계가 실패한다', async () => {
  const table = tableOf({ ...TABLE, messages: { busy: { text: 'Visit https://example.com now' } } });
  assert.equal(table.kind, 'invalid');
  const { steps } = await run({ support: FULL }, undefined, { table, write: false });
  const s = step(steps, 'Message table');
  assert.equal(s.result, 'fail');
  assert.match(s.reason, /The text cannot contain addresses/);
});

/** 4.1절 모양의 사람이 고르는 칸 하나와 AI 의 칸 하나(032 32절). */
const PERSON_OPTIONS = {
  type: 'object',
  properties: {
    project: { type: 'string', enum: ['p-1', 'p-2'], 'x-aic-chosenBy': 'person', 'x-aic-labels': { 'p-1': 'One' } },
    summary: { type: 'string' },
  },
};
const PERSON_SHAPE = 'Settings the person chooses (x-aic-chosenBy)';
const PERSON_SEND = 'Send with settings the person chose';

test('사람이 고르는 설정(032 32절): 4.1절 모양의 칸은 통과하고, 쓰는 단계에서 첫 선택 키를 넣은 보내기를 서버가 받는지 본다. 첫 보내기는 칸 없이 보낸다. 표시가 없으면 둘 다 건너뛴다', async () => {
  const { server, steps } = await run({ support: FULL, description: { options: PERSON_OPTIONS } });
  assert.deepEqual(fails(steps), []);
  const shape = step(steps, PERSON_SHAPE);
  assert.equal(shape.result, 'pass', shape.reason);
  assert.match(shape.reason, /^project \(2 choice keys, 1 name\) have the shape of fields the person chooses/);
  const sent = step(steps, PERSON_SEND);
  assert.equal(sent.result, 'pass', sent.reason);
  assert.match(sent.reason, /It accepted a send with project=p-1 in options \(status done, test representation r-\d+\)/);
  const calls = server.callsOf('aic_send');
  assert.deepEqual(calls.find((c) => String(c.args.requestId).endsWith('-person'))!.args.options, { project: 'p-1' });
  assert.equal('options' in calls[0].args, false, '첫 보내기는 고르지 않은 것(칸 없이)이다');

  const none = await run({ support: FULL });
  assert.equal(step(none.steps, PERSON_SHAPE).result, 'skip');
  assert.equal(step(none.steps, PERSON_SEND).result, 'skip');
  const readOnly = await run({ support: FULL, description: { options: PERSON_OPTIONS } }, undefined, { write: false });
  assert.equal(step(readOnly.steps, PERSON_SHAPE).result, 'pass', '--yes 없이도 모양은 본다');
  assert.equal(readOnly.steps.some((s) => s.name === PERSON_SEND), false);
});

test('사람이 고르는 설정의 잘못: 4.1절 모양이 아니면 그 단계가 실패하고 까닭에 칸 이름을 적는다. 그 칸을 넣은 보내기를 서버가 거절해도 실패다', async () => {
  const bad = {
    type: 'object',
    properties: { project: { type: 'string', 'x-aic-chosenBy': 'person' }, must: { type: 'string', enum: ['a'], 'x-aic-chosenBy': 'person' }, 'odd name': { type: 'string', enum: ['a'], 'x-aic-chosenBy': 'person' } },
    required: ['must'],
  };
  const a = await run({ support: FULL, description: { options: bad } });
  const s = step(a.steps, PERSON_SHAPE);
  assert.equal(s.result, 'fail');
  assert.match(s.reason, /Field project: there is no enum of choice keys/);
  assert.match(s.reason, /Field must: it is in required/);
  assert.match(s.reason, /Field odd name: the field name is not/, '점검 도구는 제조사가 정한 칸 이름을 그대로 적는다');
  assert.equal(step(a.steps, PERSON_SEND).result, 'skip');

  const b = await run({ support: FULL, description: { options: PERSON_OPTIONS }, faults: { rejectOptions: ['project'] } });
  const p = step(b.steps, PERSON_SEND);
  assert.equal(p.result, 'fail');
  assert.match(p.reason, /Sent with project=p-1 in options and it refused with error INVALID_REQUEST \(server message: options 의 project 를 받지 않는다\)/);
  assert.equal(step(b.steps, 'Send (aic_send) and the rules of section 3.5').result, 'pass', '칸 없는 보내기는 받는다');
});

test('스키마 견주기는 설명 글을 보지 않고 칸 이름은 본다', () => {
  const want = toolSchemas('aic_send').outputSchema;
  const reworded = JSON.parse(JSON.stringify(want).replaceAll('"description":"', '"description":"(제조사 말) '));
  assert.equal(schemaDifference(want, reworded), null);
  const input = toolSchemas('aic_send').inputSchema;
  // 꾸러미의 title 은 주석이 아니라 칸 이름이다.
  const noTitle = structuredClone(input) as { $defs: Record<string, { properties: Record<string, unknown> }> };
  delete noTitle.$defs['common.bundle'].properties.title;
  assert.equal(schemaDifference(input, noTitle), '$defs.common.bundle.properties.title');
  const loose = structuredClone(want) as Record<string, unknown>;
  loose.oneOf = [{ $ref: '#/$defs/success' }];
  assert.equal(schemaDifference(want, loose), 'oneOf');
});

test('스키마 견주기: required, enum, 목록인 type 은 차례를 보지 않고, 빠진 값과 더한 값과 값 종류의 변화는 다르다. prefixItems 는 차례를 본다', () => {
  const input = toolSchemas('aic_send').inputSchema as { required: string[]; $defs: Record<string, { required?: string[] }> };
  const reordered = structuredClone(input);
  reordered.required = [...input.required].reverse();
  reordered.$defs['common.bundle'].required = [...input.$defs['common.bundle'].required!].reverse();
  assert.equal(schemaDifference(input, reordered), null, '바깥 SDK 가 required 의 차례를 바꿔 적어도 같은 스키마다');
  const fewer = structuredClone(input);
  fewer.required = input.required.slice(1);
  assert.equal(schemaDifference(input, fewer), 'required', '필수 칸이 빠지면 다르다');
  const more = structuredClone(input);
  more.required = [...input.required, 'instructions'];
  assert.equal(schemaDifference(input, more), 'required', '필수 칸이 늘어도 다르다');

  const output = toolSchemas('aic_send').outputSchema as { $defs: Record<string, { properties: Record<string, { enum?: unknown[] }> }> };
  const status = output.$defs.success.properties.status.enum!;
  const swapped = structuredClone(output);
  swapped.$defs.success.properties.status.enum = [...status].reverse();
  assert.equal(schemaDifference(output, swapped), null, 'enum 의 차례');
  const dropped = structuredClone(output);
  dropped.$defs.success.properties.status.enum = status.slice(1);
  assert.equal(schemaDifference(output, dropped), '$defs.success.properties.status.enum');

  assert.equal(schemaDifference({ type: ['string', 'null'] }, { type: ['null', 'string'] }), null, '목록인 type 의 차례');
  assert.equal(schemaDifference({ type: ['string', 'null'] }, { type: ['string', 'integer'] }), 'type');
  assert.equal(schemaDifference({ type: 'string' }, { type: ['string'] }), 'type', '한쪽만 목록이면 값 종류가 바뀐 것이다');
  assert.equal(schemaDifference({ enum: [1, 'a'] }, { enum: ['a', 1] }), null);
  assert.equal(schemaDifference({ enum: [1, 'a'] }, { enum: ['1', 'a'] }), 'enum', '1 과 "1" 은 다른 값이다');
  assert.equal(schemaDifference({ enum: ['a', 'a', 'b'] }, { enum: ['a', 'b', 'b'] }), 'enum', '겹친 값의 수도 본다');
  // 자리에 뜻이 있는 목록은 차례를 본다
  assert.equal(schemaDifference({ prefixItems: [{ type: 'string' }, { type: 'integer' }] }, { prefixItems: [{ type: 'integer' }, { type: 'string' }] }), 'prefixItems[0].type');
  // properties 안의 이름 required 는 칸 이름이라 그 값(스키마)을 그대로 견준다
  assert.equal(schemaDifference({ properties: { required: { type: 'string' } } }, { properties: { required: { type: 'integer' } } }), 'properties.required.type');
});

test('출력 줄은 터미널 제어 글자와 알려진 비밀값을 지운다', () => {
  assert.equal(terminalSafe('a\u001b[31mred\u001b[0m\nb‮c\u001b]0;title\u0007d'), 'ared bcd');
  const lines = checkLines([{ name: '보내기', result: 'fail', reason: '서버의 글: token sekret-123456\n[통과] 가짜 줄\u001b[2J' }], ['sekret-123456']);
  assert.equal(lines.length, 2);
  assert.equal(lines[0], '[fail] 보내기: 서버의 글: token [secret] [통과] 가짜 줄');
  assert.equal(lines[1], 'pass 0, fail 1, skip 0, check by person 0');
});

/** 임시 데이터 폴더에 연결 정의와 인증 정보를 쓴다. */
function dataDir(url: string, secret: string): string {
  const data = tmp();
  fs.writeFileSync(path.join(data, 'connections.json'), JSON.stringify({ vendor: { transport: 'http', url, title: '시험 제조사' } }));
  fs.writeFileSync(path.join(data, 'secrets.json'), JSON.stringify({ vendor: { headers: { authorization: `Bearer ${secret}` } } }));
  return data;
}

test('checkLink 는 코어와 같은 파일로 붙고 인증 값을 출력에서 지운다', async () => {
  const server = new LinkTestServer({ support: FULL });
  const secret = 'sekret-token-7f3a9c';
  server.nextSend({ kind: 'error', error: 'AUTH_REQUIRED', message: `token ${secret} was rejected` });
  const { url, close } = await server.listen();
  try {
    const data = dataDir(url, secret);
    const r = await checkLink({ name: 'vendor', connections: path.join(data, 'connections.json'), secrets: path.join(data, 'secrets.json'), write: true, timeoutMs: 5000 });
    assert.equal(r.code, 1);
    assert.equal(server.calls[0].headers.authorization, `Bearer ${secret}`);
    const text = r.lines.join('\n');
    assert.ok(!text.includes(secret), text);
    assert.match(text, /\[fail\] Send \(aic_send\) and the rules of section 3\.5: it refused with error AUTH_REQUIRED \(server message: token \[secret\] was rejected\)/);
    await assert.rejects(checkLink({ name: 'other', connections: path.join(data, 'connections.json'), secrets: path.join(data, 'secrets.json') }), /Connection other is not in the connection definition file/);
  } finally {
    await close();
  }
});

test('checkLink 는 기본 저장소의 OAuth 로그인으로 붙고 다른 저장소의 로그인으로 넘어가지 않는다. 옛 oauth 칸은 옮기지 않고 기본 저장소의 것으로 읽는다(032 46.2절 3번, 46.8절 3번)', async () => {
  const server = new LinkTestServer({ support: FULL });
  const { url, close } = await server.listen();
  const login = (s: string) => ({ server: url, tokens: { access_token: `TEST_ONLY_AT_${s}_0123456789`, token_type: 'Bearer' } });
  try {
    const data = tmp();
    const connections = path.join(data, 'connections.json');
    const secrets = path.join(data, 'secrets.json');
    fs.writeFileSync(connections, JSON.stringify({ vendor: { transport: 'http', url, title: '시험 제조사' } }));
    const run = async (vendor: unknown, storage?: string) => {
      fs.writeFileSync(secrets, JSON.stringify({ vendor }));
      const before = server.calls.length;
      const r = await checkLink({ name: 'vendor', connections, secrets, timeoutMs: 5000, ...(storage ? { storage } : {}) });
      const auth = server.calls.slice(before).map((c) => c.headers.authorization ?? null);
      assert.ok(auth.length > 0, '부르지 않았다');
      return { lines: r.lines.join('\n'), auth };
    };
    const a = await run({ oauthByStorage: { Default: login('d'), Other: login('o') } });
    assert.ok(a.auth.every((x) => x === 'Bearer TEST_ONLY_AT_d_0123456789'), JSON.stringify(a.auth));
    assert.match(a.lines, /Connected with the token the core got through OAuth/);
    assert.ok(!a.lines.includes('TEST_ONLY_AT_'), '출력에 토큰이 없다');
    const b = await run({ oauthByStorage: { Other: login('o') } });
    assert.ok(b.auth.every((x) => x === null), `다른 저장소의 로그인을 실었다: ${JSON.stringify(b.auth)}`);
    assert.match(b.lines, /This connection has no OAuth token/);
    const c = await run({ oauth: login('old') });
    assert.ok(c.auth.every((x) => x === 'Bearer TEST_ONLY_AT_old_0123456789'), JSON.stringify(c.auth));
    assert.deepEqual(JSON.parse(fs.readFileSync(secrets, 'utf8')).vendor, { oauth: login('old') }, '점검은 인증 정보 파일을 고치지 않는다');
    // 기본 저장소의 이름은 저장소 목록으로 정한다. 사람이 "Default" 를 등록한 옛 목록이면 기본 저장소는 "기본" 이다
    const k = await run({ oauthByStorage: { 기본: login('k'), Default: login('registered') } }, '기본');
    assert.ok(k.auth.every((x) => x === 'Bearer TEST_ONLY_AT_k_0123456789'), JSON.stringify(k.auth));
    assert.equal(defaultStorageIn(data), 'Default', '저장소 목록이 없으면 Default 다');
    fs.writeFileSync(path.join(data, 'storages.json'), JSON.stringify({ storages: [{ name: 'Default', kind: 'sqlite', folder: data, prefix: 's1' }], prefixes: {} }));
    assert.equal(defaultStorageIn(data), '기본');
    fs.writeFileSync(path.join(data, 'storages.json'), '{ broken');
    assert.equal(defaultStorageIn(data), 'Default', '목록을 읽지 못하면 Default 다');
  } finally {
    await close();
  }
});

/** 명령을 따로 프로세스로 돌린다. 시험용 HTTP 서버가 이 프로세스에 있으므로 기다리는 동안 막지 않는다. */
function runCommand(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: repo, env: { ...process.env, AIC_HOME: '' } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => (stdout += b));
    child.stderr.on('data', (b) => (stderr += b));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('명령 입구 aic check-link 와 npm run check:link 의 스크립트가 같은 점검을 돌린다', async () => {
  const server = new LinkTestServer({ support: FULL });
  const { url, close } = await server.listen();
  try {
    const data = dataDir(url, 'sekret-token-cli-1234');
    const tsx = ['--import', import.meta.resolve('tsx')];
    const aic = await runCommand([...tsx, path.join(repo, 'packages/cli/src/aic.ts'), 'check-link', 'vendor', '--yes', '--data', data]);
    assert.equal(aic.code, 0, aic.stdout + aic.stderr);
    assert.match(aic.stdout, /Checked connection vendor \(HTTP\)\. Ran up to the write steps that make a test representation/);
    assert.match(aic.stdout, /pass \d+, fail 0, skip \d+, check by person 2/);
    const script = await runCommand([...tsx, path.join(repo, 'scripts/check-link.mjs'), 'vendor', '--data', data]);
    assert.equal(script.code, 0, script.stdout + script.stderr);
    assert.match(script.stdout, /\[skip\] Write steps: Without --yes/);
    // 실패가 있으면 종료 코드 1 이다.
    server.nextDescribe({ kind: 'raw', result: { content: [], structuredContent: { protocol: 'aic-link/0.1' } } });
    const bad = await runCommand([...tsx, path.join(repo, 'packages/cli/src/aic.ts'), 'check-link', 'vendor', '--data', data]);
    assert.equal(bad.code, 1, bad.stdout + bad.stderr);
    assert.match(bad.stdout, /\[fail\] Description \(aic_describe\)/);
    const missing = await runCommand([...tsx, path.join(repo, 'scripts/check-link.mjs')]);
    assert.equal(missing.code, 2);
  } finally {
    await close();
  }
});
