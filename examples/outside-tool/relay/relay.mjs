// The relay of the example editor: an AIC relay (aic-relay/0.1). AIC starts it as a standard input and output MCP server and calls it
// only for the plugin screen example.outside-tool, after the person approves it. It passes each action on to the example editor's HTTP API
// on this computer. Logs go to standard error only; standard output carries the MCP messages.
//
// Environment (AIC passes it from connections.json "env" and secrets.json "env"):
//   OUTSIDE_TOOL_URL  default http://127.0.0.1:4390. Only http://127.0.0.1:<port> is accepted, so the data cannot go anywhere else
//   OUTSIDE_TOOL_KEY  required. The pairing key the editor checks. Keep it in secrets.json, never in connections.json
//
// Every action is narrow: it takes ids and values of a fixed shape and builds no address, path or query from text. AIC checks the input
// against the schema below before it calls; the relay checks it again, because it is a separate program that anyone could start.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const VERSION = '0.1.0';
const COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'];
const TOOL_ID = '^t[1-9][0-9]{0,8}$';
const RECORD_ID = '^[a-z][a-z0-9]{0,63}$';
const CALL_TIMEOUT_MS = 15000;

const values = {
  name: { type: 'string', minLength: 1, maxLength: 80 },
  x: { type: 'integer', minimum: 0, maximum: 1000 },
  y: { type: 'integer', minimum: 0, maximum: 600 },
  color: { type: 'string', enum: COLORS },
};
const fullValues = { type: 'object', properties: values, required: ['name', 'x', 'y', 'color'], additionalProperties: false };

const ACTIONS = [
  {
    name: 'read_scene',
    title: 'Read the boxes of the editor scene',
    direction: 'read',
    input: { type: 'object', properties: { since: { type: 'integer', minimum: 0 } }, additionalProperties: false },
  },
  {
    name: 'read_selection',
    title: 'Read which boxes are selected in the editor',
    direction: 'read',
    input: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_boxes',
    title: 'Set values of boxes in the editor',
    direction: 'send',
    input: {
      type: 'object',
      properties: {
        boxes: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: {
            type: 'object',
            properties: { id: { type: 'string', pattern: TOOL_ID }, ...values, expect: fullValues, aicId: { type: 'string', pattern: RECORD_ID }, base: fullValues },
            required: ['id'],
            additionalProperties: false,
          },
        },
      },
      required: ['boxes'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_boxes',
    title: 'Create boxes in the editor',
    direction: 'send',
    input: {
      type: 'object',
      properties: {
        boxes: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: { type: 'object', properties: { aicId: { type: 'string', pattern: RECORD_ID }, ...values }, required: ['aicId', 'name', 'x', 'y', 'color'], additionalProperties: false },
        },
      },
      required: ['boxes'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_boxes',
    title: 'Delete boxes in the editor, and forget removals already taken in',
    direction: 'send',
    input: {
      type: 'object',
      properties: {
        boxes: { type: 'array', maxItems: 200, items: { type: 'object', properties: { id: { type: 'string', pattern: TOOL_ID }, expect: fullValues }, required: ['id'], additionalProperties: false } },
        forget: { type: 'array', maxItems: 500, items: { type: 'string', pattern: TOOL_ID } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'reveal',
    title: 'Select boxes in the editor and bring them into view',
    direction: 'send',
    input: { type: 'object', properties: { ids: { type: 'array', maxItems: 200, items: { type: 'string', pattern: TOOL_ID } } }, required: ['ids'], additionalProperties: false },
  },
  {
    name: 'link_scene',
    title: 'Link the editor scene to this AIC work',
    direction: 'send',
    input: { type: 'object', properties: { link: { type: 'string', pattern: '^[0-9a-f]{32}$' } }, required: ['link'], additionalProperties: false },
  },
];

const DESCRIBE = {
  protocol: 'aic-relay/0.1',
  name: 'Example editor relay',
  version: VERSION,
  maker: 'AIC examples',
  destinations: [{ name: 'The example editor on this computer', host: '127.0.0.1' }],
  actions: ACTIONS,
};

// ---- A small check of the same shapes. It covers only the keywords used above ----

function shapeProblem(schema, v, where) {
  if (schema.type === 'object') {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return `${where} is an object`;
    for (const k of schema.required ?? []) if (v[k] === undefined) return `${where}.${k} is missing`;
    for (const [k, x] of Object.entries(v)) {
      const sub = schema.properties?.[k];
      if (!sub) return `${where}.${k} is not accepted`;
      const p = shapeProblem(sub, x, `${where}.${k}`);
      if (p) return p;
    }
    return null;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(v)) return `${where} is a list`;
    if (v.length < (schema.minItems ?? 0) || v.length > (schema.maxItems ?? Infinity)) return `${where} has a wrong number of items`;
    for (const [i, x] of v.entries()) {
      const p = shapeProblem(schema.items, x, `${where}[${i}]`);
      if (p) return p;
    }
    return null;
  }
  if (schema.type === 'integer') {
    if (!Number.isInteger(v) || v < (schema.minimum ?? -Infinity) || v > (schema.maximum ?? Infinity)) return `${where} is out of range`;
    return null;
  }
  if (schema.type === 'string') {
    if (typeof v !== 'string') return `${where} is text`;
    if (schema.enum && !schema.enum.includes(v)) return `${where} is one of ${schema.enum.join(', ')}`;
    if (schema.pattern && !new RegExp(schema.pattern).test(v)) return `${where} has a wrong shape`;
    if (v.length < (schema.minLength ?? 0) || [...v].length > (schema.maxLength ?? Infinity)) return `${where} has a wrong length`;
    return null;
  }
  return `${where} has an unknown shape`;
}

// ---- The editor ----

/** The editor's address, or a reason it cannot be used. Only http://127.0.0.1:<port> is accepted. */
function editorAddress() {
  const raw = process.env.OUTSIDE_TOOL_URL || 'http://127.0.0.1:4390';
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { problem: 'OUTSIDE_TOOL_URL is not an address' };
  }
  if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) {
    return { problem: 'OUTSIDE_TOOL_URL must be http://127.0.0.1:<port>' };
  }
  return { base: `http://127.0.0.1:${u.port || 80}` };
}

class CallFailure extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function editor(method, path, body, signal) {
  const where = editorAddress();
  if (where.problem) throw new CallFailure('TOOL_FAILURE', where.problem);
  const key = process.env.OUTSIDE_TOOL_KEY ?? '';
  if (key === '') throw new CallFailure('AUTH_REQUIRED', 'OUTSIDE_TOOL_KEY is not set. Put the editor key in secrets.json under the env of this relay connection');
  const timeout = AbortSignal.timeout(CALL_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`${where.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (e) {
    if (signal?.aborted) throw new CallFailure('TOOL_FAILURE', 'cancelled');
    throw new CallFailure('TOOL_FAILURE', `The example editor does not answer at ${where.base}. Start it with node editor.mjs (${e.cause?.code ?? e.name})`);
  }
  const out = await res.json().catch(() => ({}));
  if (res.status === 401) throw new CallFailure('AUTH_REQUIRED', 'The editor refused the key. Use the same OUTSIDE_TOOL_KEY for the editor and in secrets.json');
  if (res.status === 404) throw new CallFailure('NOT_FOUND', String(out.error ?? 'not found'));
  if (res.status === 413) throw new CallFailure('TOO_LARGE', String(out.error ?? 'too large'));
  if (!res.ok) throw new CallFailure(res.status === 400 ? 'INVALID_REQUEST' : 'TOOL_FAILURE', String(out.error ?? `HTTP ${res.status}`));
  return out;
}

const RUN = {
  read_scene: (input, signal) => editor('GET', `/api/scene${input.since !== undefined ? `?since=${input.since}` : ''}`, null, signal),
  read_selection: (_input, signal) => editor('GET', '/api/selection', null, signal),
  set_boxes: (input, signal) => editor('POST', '/api/set', { boxes: input.boxes }, signal),
  create_boxes: (input, signal) => editor('POST', '/api/create', { boxes: input.boxes }, signal),
  delete_boxes: (input, signal) => editor('POST', '/api/delete', { boxes: input.boxes ?? [], forget: input.forget ?? [] }, signal),
  reveal: (input, signal) => editor('POST', '/api/reveal', { ids: input.ids }, signal),
  link_scene: (input, signal) => editor('POST', '/api/link', { link: input.link }, signal),
};

// ---- MCP ----

const server = new Server({ name: 'outside-tool-example-relay', version: VERSION }, { capabilities: { tools: {} } });
const answer = (o) => ({ content: [{ type: 'text', text: JSON.stringify(o) }], structuredContent: o });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: 'aic_relay_describe', description: 'AIC relay describe', inputSchema: { type: 'object', properties: { protocols: { type: 'array', items: { type: 'string' } } } } },
    {
      name: 'aic_relay_call',
      description: 'AIC relay call',
      inputSchema: { type: 'object', properties: { requestId: { type: 'string' }, action: { type: 'string' }, input: {} }, required: ['requestId', 'action'] },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
  const args = req.params.arguments ?? {};
  if (req.params.name === 'aic_relay_describe') return answer(DESCRIBE);
  if (req.params.name !== 'aic_relay_call') return { isError: true, content: [{ type: 'text', text: 'unknown tool' }] };
  const action = ACTIONS.find((a) => a.name === args.action);
  if (!action) return answer({ ok: false, error: { code: 'UNSUPPORTED', message: `unknown action ${String(args.action).slice(0, 64)}` } });
  const input = args.input ?? {};
  const problem = shapeProblem(action.input, input, 'input');
  if (problem) return answer({ ok: false, error: { code: 'INVALID_REQUEST', message: problem } });
  try {
    return answer({ ok: true, data: await RUN[action.name](input, extra.signal) });
  } catch (e) {
    if (e instanceof CallFailure) return answer({ ok: false, error: { code: e.code, message: e.message } });
    console.error(e);
    return answer({ ok: false, error: { code: 'TOOL_FAILURE', message: 'the relay failed' } });
  }
});

await server.connect(new StdioServerTransport());
