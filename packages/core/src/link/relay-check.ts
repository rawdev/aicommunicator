// 중개기 점검(relay.md 4절 5번). 중개기를 만든 사람이 connections.json 에 중개기 연결(relay: true)로 적고 aic check-link <연결 이름> 으로 돌린다.
// tools/list 로 AIC 용 중개기인지 일반 MCP 서버인지 가르고, 중개기면 aic_relay_describe 의 답을 검사해 그대로 보인다. --call 을 주면 그 action
// 하나를 입력 모양으로 먼저 검사한 뒤 실제로 부르고, 답의 모양과 크기, sha256, 받은 데이터를 보인다. 보내기 action 이면 실제로 보낸다. 코어를 켜지
// 않고 허락과 기록을 쓰지 않는다. 출력에서 인증 값과 터미널 제어 글자는 지운다(vendor-check.ts 의 checkLines).
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from '@aic/protocol';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import type { CheckStep, VendorCaller } from './vendor-check.ts';
import { parseDescribe, RELAY_CALL_TOOL, RELAY_DESCRIBE_TOOL, RELAY_PROTOCOLS, relayErrorCode, relayPayload, resultValue, type RelayDescription } from './relay.ts';
import { RESPONSE_LIMIT_BYTES } from './limit.ts';

/** 점검의 시험 호출. input 을 빼면 빈 객체다. */
export interface RelayTestCall {
  action: string;
  input?: unknown;
}

/** 점검 결과. details 는 describe 의 내용과 시험 호출의 답처럼 단계 밖에 보일 줄이다. */
export interface RelayCheckResult {
  steps: CheckStep[];
  details: string[];
}

/** 받은 데이터를 보일 때의 길이 한도. 터미널을 덮지 않게 한다. */
const DATA_SHOWN = 2000;

const cut = (s: string, max: number) => ([...s].length > max ? `${[...s].slice(0, max).join('')}(cut)` : s);

/** 서버 하나를 점검한다. caller 는 tools/list 와 tools/call 만 한다. */
export async function relayCheck(caller: VendorCaller, call?: RelayTestCall): Promise<RelayCheckResult> {
  const steps: CheckStep[] = [];
  const details: string[] = [];
  const listed = await caller.listTools();
  if (listed.kind === 'failed') {
    steps.push({ name: 'tools/list', result: 'fail', reason: listed.message });
    return { steps, details };
  }
  const names = listed.tools.map((t) => t.name);
  steps.push({ name: 'tools/list', result: 'pass', reason: `${names.length} tools: ${names.join(', ') || 'none'}` });
  let describe: RelayDescription | null = null;
  const general = !names.includes(RELAY_DESCRIBE_TOOL);
  if (!general) {
    steps.push(
      names.includes(RELAY_CALL_TOOL)
        ? { name: RELAY_CALL_TOOL, result: 'pass', reason: 'listed' }
        : { name: RELAY_CALL_TOOL, result: 'fail', reason: `An AIC relay needs both ${RELAY_DESCRIBE_TOOL} and ${RELAY_CALL_TOOL}` },
    );
    const out = await caller.call(RELAY_DESCRIBE_TOOL, { protocols: [...RELAY_PROTOCOLS] });
    if (out.kind !== 'response') {
      steps.push({ name: RELAY_DESCRIBE_TOOL, result: 'fail', reason: `No answer: ${'message' in out ? out.message : out.kind}` });
      return { steps, details };
    }
    const { isError, value } = relayPayload(out.result);
    try {
      if (isError) throw new Error('it answered with isError');
      describe = parseDescribe(value);
      steps.push({ name: RELAY_DESCRIBE_TOOL, result: 'pass', reason: `${describe.name} ${describe.version} by ${describe.maker}, protocol ${describe.protocol}` });
    } catch (e) {
      steps.push({ name: RELAY_DESCRIBE_TOOL, result: 'fail', reason: (e as Error).message });
      return { steps, details };
    }
    details.push(
      `Relay: ${describe.name} ${describe.version}, maker ${describe.maker}, protocol ${describe.protocol}`,
      `Destinations (shown to the person on the dialog and the bar as they are): ${describe.destinations.map((d) => (d.host ? `${d.name} (${d.host})` : d.name)).join(', ')}`,
      ...describe.actions.map((a) => `Action ${a.name} (${a.direction}): ${a.title}. Input schema ${cut(canonicalJson(a.input), 300)}`),
    );
    // 입력 모양은 코어가 호출 전에 JSON Schema 로 검사한다. 읽히지 않는 모양의 action 은 부르지 못한다
    const ajv = new AjvJsonSchemaValidator();
    const broken = describe.actions.filter((a) => {
      try {
        ajv.getValidator(a.input as never);
        return false;
      } catch {
        return true;
      }
    });
    steps.push(
      broken.length
        ? { name: 'input schemas', result: 'fail', reason: `The core cannot read the input schema of ${broken.map((a) => a.name).join(', ')} as JSON Schema, so those actions cannot be called` }
        : { name: 'input schemas', result: 'pass', reason: `${describe.actions.length} actions` },
    );
  } else {
    steps.push({
      name: 'kind',
      result: 'manual',
      reason: `There is no ${RELAY_DESCRIBE_TOOL}, so this is a general MCP server. The core shows its tools on the dialog and the person picks the tools a plugin may use. It shows that the server is not an AIC relay and did not state where data goes`,
    });
    for (const t of listed.tools) {
      const a = (t as { annotations?: Record<string, unknown> }).annotations ?? {};
      const hints = ['readOnlyHint', 'destructiveHint', 'openWorldHint'].filter((k) => typeof a[k] === 'boolean').map((k) => `${k}=${a[k]}`);
      details.push(`Tool ${t.name}: ${hints.length ? hints.join(', ') : 'no hints'}${a.readOnlyHint !== true || a.destructiveHint === true ? ' (the dialog warns the person about this tool)' : ''}`);
    }
  }
  if (!call) {
    steps.push({ name: 'test call', result: 'skip', reason: 'Give --call <action> [--input <JSON>] to make a test call. A send action really sends data' });
    return { steps, details };
  }
  const input = call.input === undefined ? {} : call.input;
  const schema = describe ? describe.actions.find((a) => a.name === call.action)?.input : (listed.tools.find((t) => t.name === call.action)?.inputSchema as Record<string, unknown> | undefined);
  if (!schema) {
    steps.push({ name: `test call ${call.action}`, result: 'fail', reason: describe ? `The relay has no action ${call.action}` : `The server has no tool ${call.action}` });
    return { steps, details };
  }
  try {
    const check = new AjvJsonSchemaValidator().getValidator(schema as never)(input);
    if (!check.valid) {
      steps.push({ name: `test call ${call.action}`, result: 'fail', reason: `The input does not match the input schema, so the core would not send it: ${check.errorMessage ?? 'invalid'}` });
      return { steps, details };
    }
  } catch (e) {
    steps.push({ name: `test call ${call.action}`, result: 'fail', reason: `The input schema cannot be read: ${(e as Error).message}` });
    return { steps, details };
  }
  if (!describe && (typeof input !== 'object' || input === null || Array.isArray(input))) {
    steps.push({ name: `test call ${call.action}`, result: 'fail', reason: 'The input of a tool of a general MCP server must be an object' });
    return { steps, details };
  }
  const out = describe ? await caller.call(RELAY_CALL_TOOL, { requestId: randomUUID(), action: call.action, input }) : await caller.call(call.action, input as Record<string, unknown>);
  if (out.kind !== 'response') {
    steps.push({ name: `test call ${call.action}`, result: 'fail', reason: `No answer: ${'message' in out ? out.message : out.kind}` });
    return { steps, details };
  }
  const raw = canonicalJson(out.result ?? null);
  const size = Buffer.byteLength(raw, 'utf8');
  details.push(`Answer: ${size} bytes, sha256 ${createHash('sha256').update(raw).digest('hex')}`);
  if (size > RESPONSE_LIMIT_BYTES) {
    steps.push({ name: `test call ${call.action}`, result: 'fail', reason: `The answer is over the size limit of ${RESPONSE_LIMIT_BYTES} bytes` });
    return { steps, details };
  }
  if (describe) {
    const { isError, value } = relayPayload(out.result);
    const v = value as { ok?: unknown; data?: unknown; error?: { code?: unknown; message?: unknown } | unknown } | undefined;
    if (v?.ok === true && !isError) {
      details.push(`Data: ${cut(canonicalJson(v.data ?? null), DATA_SHOWN)}`);
      steps.push({ name: `test call ${call.action}`, result: 'pass', reason: '{ ok: true, data }' });
    } else if (v?.ok === false) {
      const err = (typeof v.error === 'object' && v.error !== null ? v.error : { code: v.error }) as { code?: unknown; message?: unknown };
      const code = relayErrorCode(err.code);
      const known = code === err.code;
      details.push(`Error: ${String(err.code)}${typeof err.message === 'string' ? `: ${cut(err.message, 500)}` : ''}`);
      steps.push({ name: `test call ${call.action}`, result: known ? 'pass' : 'fail', reason: known ? `{ ok: false, error: ${code} }` : `The error name ${String(err.code)} is not in the error list of link-tools.md. The core shows it as TOOL_FAILURE` });
    } else {
      steps.push({ name: `test call ${call.action}`, result: 'fail', reason: `${RELAY_CALL_TOOL} must answer { ok: true, data } or { ok: false, error } (in structuredContent or as JSON text)` });
    }
    return { steps, details };
  }
  const v = resultValue(out.result);
  details.push(`Data: ${cut(v.structured !== undefined ? canonicalJson(v.structured) : v.text, DATA_SHOWN)}`);
  steps.push({ name: `test call ${call.action}`, result: v.isError ? 'fail' : 'pass', reason: v.isError ? 'The tool answered with isError' : v.structured !== undefined ? 'structuredContent' : 'text content' });
  return { steps, details };
}
