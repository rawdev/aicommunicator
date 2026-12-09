// AI 의 MCP 도구 호출마다 AI 의 맥락에 들고 난 글자 수(rawdev 2026-12-09). 토큰이 어디에 쓰이는지 보려는 것이다(core.memo.update 가 메모 전체를
// 다시 보내는 것, query 를 준 read_memos 가 여러 메모를 통째로 돌려주는 것 같은). 데이터 폴더의 tool-usage.jsonl 에 호출마다 한 줄을 덧붙이고
// aic usage 가 읽는다. 서버 안내와 도구 목록의 크기(고정 크기)는 코어가 켜질 때 한 번 재어 tool-usage-fixed.json 에 둔다.
// 이 컴퓨터에만 두고 어디에도 보내지 않는다. 내용은 적지 않는다. 도구 이름, 연산 이름, 작업 id, AI 앱 이름, 글자 수만 적는다(인자의 값, 답의 글,
// 키, 경로, 메모의 글은 없다). 데이터 폴더 없이 켠 코어(메모리의 시험)는 적지 않는다. 환경 변수 AIC_NO_TOOL_USAGE 가 끈다.
// 인자가 도착한 날 글(JSON 그대로)의 크기와 \uXXXX 의 수도 적는다(rawdev 2026-12-09). in_chars 는 MCP SDK 가 JSON 을 읽은 뒤에 재므로 한국어를
// \uXXXX 로 보낸 것과 그대로 보낸 것이 같아 보이기 때문이다. 날 글은 두지 않고 두 수만 둔다(toolCallWires).
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/** 데이터 폴더의 tool-usage.jsonl. 한 줄에 도구 호출 하나(ToolUsageRecord)다. */
export const toolUsageFile = (data: string) => path.join(data, 'tool-usage.jsonl');
/** 데이터 폴더의 tool-usage-fixed.json. 코어가 켜질 때 잰 서버 안내와 도구 목록의 크기(ToolUsageFixed)다. */
export const toolUsageFixedFile = (data: string) => path.join(data, 'tool-usage-fixed.json');
/** tool-usage.jsonl 이 이보다 커지면 새 쪽 절반만 남긴다. 한 줄이 200바이트 안팎이라 2만 번쯤의 호출이다. */
export const TOOL_USAGE_LIMIT_BYTES = 5 * 1024 * 1024;
/** 쓰지 못한 채 쌓아 두는 줄의 한도. 디스크가 막혀 넘으면 오래된 줄부터 버린다. */
const BUFFER_MAX = 1000;
/** 한 호출에 적는 연산 이름의 수. 넘는 것은 (other) 하나로 모은다. */
const OPS_MAX = 50;

/** 환경 변수 AIC_NO_TOOL_USAGE 가 비지 않았고 0 이 아니면 적지 않는다(AIC_NO_STATS 와 같은 모양). */
export function toolUsageForcedOff(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.AIC_NO_TOOL_USAGE;
  return v !== undefined && v !== '' && v !== '0';
}

/** 한 호출의 연산 이름 하나. n 은 그 이름의 연산 수, in_chars 는 그 연산들의 JSON 글자 수의 합이다. */
export interface ToolUsageOp {
  op: string;
  n: number;
  in_chars: number;
}

/** tool-usage.jsonl 의 한 줄. 이 칸들 밖의 것은 적지 않는다. */
export interface ToolUsageRecord {
  /** 호출을 받은 때(ISO, UTC). */
  at: string;
  tool: string;
  /** 작업 id. 작업을 받는 도구가 정한 것이고, 모양이 id 가 아니면 빠진다. */
  work?: string;
  /** 이 MCP 연결의 AI 앱 이름(initialize 의 clientInfo.name). 작은 글자, 숫자, . _ - 만 남긴다. */
  app?: string;
  /** 던졌거나, isError 이거나, { ok: false } 로 거절한 호출. */
  error: boolean;
  /** tip 칸을 뺀 인자의 JSON 글자 수. */
  in_chars: number;
  /** 답의 글(text 칸)의 글자 수의 합. 그림은 넣지 않는다. */
  out_chars: number;
  /** 답의 그림 수와 그 base64 의 글자 수. 그림이 있을 때만 있다. */
  out_images?: number;
  out_image_chars?: number;
  /** 인자에 연산 목록(steps)이 있으면 연산 이름마다의 수와 글자 수. 연산의 input 은 적지 않는다. */
  ops?: ToolUsageOp[];
  /**
   * 인자가 도착한 날 글(JSON 그대로)에서 tip 칸을 뺀 arguments 의 글자 수. \uXXXX 로 온 글자는 6자로 든다. 날 글을 볼 수 없었으면 없다
   * (ToolCallWire).
   */
  wire_in_chars?: number;
  /** 그 날 글의 \uXXXX 가운데 ASCII 밖의 글자(\u0080 부터)를 적은 것의 수. wire_in_chars 가 있을 때만 있다. */
  escaped_chars?: number;
}

/**
 * 도구 호출 하나의 인자가 도착한 날 글의 크기. 코어가 HTTP 본문에서 재거나(toolCallWires), 표준 입출력의 대화창이면 aic bridge 가 표준 입력의
 * 줄에서 재어 그 요청의 params._meta 에 실어 보낸다(WIRE_META_KEY). bridge 는 JSON 을 읽어 다시 쓰므로 코어가 받는 본문에는 대화창이 보낸
 * \uXXXX 가 남지 않기 때문이다.
 */
export interface ToolCallWire {
  wire_in_chars: number;
  escaped_chars: number;
}

/** 코어가 켜질 때 잰 고정 크기. 이 컴퓨터의 AI(AI 키, 이 컴퓨터에서 연결)가 받는 것이다. */
export interface ToolUsageFixed {
  at: string;
  /** initialize 의 instructions 글자 수. */
  instructions_chars: number;
  /** tools/list 의 답 전체의 JSON 글자 수. */
  tools_list_chars: number;
  /** 도구마다 tools/list 의 항목 전체(chars)와 설명(description_chars)의 글자 수. 큰 것이 앞이다. */
  tools: Array<{ name: string; chars: number; description_chars: number }>;
}

/** 기록을 받는 곳. 코어는 ToolUsageLog 를 주고 시험은 다른 것을 줄 수 있다. 던지지 않아야 한다. */
export interface ToolUsageRecorder {
  record(r: ToolUsageRecord): void;
}

const NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
const WORK = /^[A-Za-z0-9_.~:-]{1,80}$/;
/** guarded 와 engine.failure 의 거절. ok 가 첫 칸이다. */
const REFUSED = /^\{\s*"ok"\s*:\s*false\b/;

/** JSON 글자 수. 만들지 못하면 0 이다. */
function jsonLength(v: unknown): number {
  try {
    return JSON.stringify(v)?.length ?? 0;
  } catch {
    return 0;
  }
}

/** AI 앱 이름을 작은 글자, 숫자, . _ - 로 바꾼다("Claude Desktop" 은 claude-desktop). 남는 것이 없으면 빠진다. */
export function toolUsageAppName(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return clean || undefined;
}

/** 인자의 steps 에서 연산 이름마다의 수와 글자 수. 이름의 모양이 틀리면 (other) 로 적는다. 목록이 아니면 undefined. */
function opsOf(steps: unknown): ToolUsageOp[] | undefined {
  if (!Array.isArray(steps)) return undefined;
  const by = new Map<string, ToolUsageOp>();
  for (const step of steps) {
    const op = (step as { op?: unknown } | null)?.op;
    let name = typeof op === 'string' && NAME.test(op) ? op : '(other)';
    if (!by.has(name) && by.size >= OPS_MAX) name = '(other)';
    const row = by.get(name) ?? { op: name, n: 0, in_chars: 0 };
    row.n += 1;
    row.in_chars += jsonLength(step);
    by.set(name, row);
  }
  return by.size > 0 ? [...by.values()] : undefined;
}

/**
 * 도구 호출 하나의 기록. args 는 도구가 받은 인자, out 은 도구의 답({ content, isError }), thrown 은 도구가 던진 것이다. 글자 수와 이름만 꺼내고
 * 값은 담지 않는다. wire 는 인자가 도착한 날 글의 크기다(toolCallWireOf). 던지지 않는다.
 */
export function toolCallRecord(o: { at: string; tool: string; args: unknown; out?: unknown; thrown?: unknown; work?: string; app?: unknown; wire?: ToolCallWire }): ToolUsageRecord {
  const args = o.args && typeof o.args === 'object' && !Array.isArray(o.args) ? (o.args as Record<string, unknown>) : {};
  // tip 은 화면의 팁 줄에만 쓰고 도구는 받지 않는다(mcp.ts 의 tipParam)
  const { tip: _tip, ...rest } = args;
  let error = o.thrown !== undefined;
  let outChars = 0;
  let images = 0;
  let imageChars = 0;
  if (o.thrown !== undefined) {
    // MCP SDK 가 던진 것의 message 를 isError 답의 글로 보낸다
    outChars = (o.thrown instanceof Error ? o.thrown.message : String(o.thrown)).length;
  } else {
    const out = (o.out ?? {}) as { content?: unknown; isError?: unknown };
    let first: string | null = null;
    for (const c of Array.isArray(out.content) ? out.content : []) {
      const part = (c ?? {}) as { type?: unknown; text?: unknown; data?: unknown };
      if (part.type === 'text' && typeof part.text === 'string') {
        outChars += part.text.length;
        first ??= part.text;
      } else if (part.type === 'image' && typeof part.data === 'string') {
        images += 1;
        imageChars += part.data.length;
      }
    }
    if (out.isError === true || (first !== null && REFUSED.test(first.slice(0, 40)))) error = true;
  }
  const app = toolUsageAppName(o.app);
  const ops = opsOf(rest.steps);
  return {
    at: o.at,
    tool: o.tool,
    ...(o.work && WORK.test(o.work) ? { work: o.work } : {}),
    ...(app ? { app } : {}),
    error,
    in_chars: jsonLength(rest),
    out_chars: outChars,
    ...(images > 0 ? { out_images: images, out_image_chars: imageChars } : {}),
    ...(ops ? { ops } : {}),
    ...(o.wire ? { wire_in_chars: o.wire.wire_in_chars, escaped_chars: o.wire.escaped_chars } : {}),
  };
}

/** JSON 글의 \uXXXX 가운데 ASCII 밖의 글자(\u0080 부터, 16진수는 대소문자 무시)의 수. \\u 처럼 감싼 역슬래시 뒤의 u 는 세지 않는다. */
export function escapedCount(raw: string): number {
  let n = 0;
  // 역슬래시와 그 뒤의 한 글자를 한 번에 먹으므로 \\ 다음의 u 는 \u 로 읽히지 않는다
  for (const m of raw.matchAll(/\\(?:u([0-9a-fA-F]{4})|[^u])/g)) if (m[1] !== undefined && parseInt(m[1], 16) >= 0x80) n += 1;
  return n;
}

// 아래는 JSON.parse 를 통과한 글에서 값의 자리만 찾는 작은 읽기다. 날 글에서 arguments 가 어디부터 어디까지인지 알아야 하는데 JSON.parse 는
// 자리를 주지 않는다. 글이 올바른 JSON 이 아니어도 멈추거나 던지지 않고 끝까지 간다.
const SPACE = ' \t\n\r';
const skipSpace = (t: string, i: number) => {
  while (i < t.length && SPACE.includes(t[i])) i += 1;
  return i;
};
/** t[i] 가 " 인 문자열의 끝(닫는 " 다음). */
function stringEnd(t: string, i: number): number {
  for (i += 1; i < t.length; i += 1) {
    if (t[i] === '\\') i += 1;
    else if (t[i] === '"') return i + 1;
  }
  return t.length;
}
/** i 에서 시작하는 값 하나의 끝. */
function valueEnd(t: string, i: number): number {
  const c = t[i];
  if (c === '"') return stringEnd(t, i);
  if (c === '{' || c === '[') {
    let depth = 0;
    for (; i < t.length; i += 1) {
      const ch = t[i];
      if (ch === '"') i = stringEnd(t, i) - 1;
      else if (ch === '{' || ch === '[') depth += 1;
      else if (ch === '}' || ch === ']') {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
    }
    return t.length;
  }
  while (i < t.length && !`,}]${SPACE}`.includes(t[i])) i += 1;
  return i;
}
/** t[i] 가 { 인 객체의 칸. start 는 열쇠의 " 자리, value 와 end 는 값의 처음과 끝이다. */
function members(t: string, i: number): Array<{ key: string; start: number; value: number; end: number }> {
  const out: Array<{ key: string; start: number; value: number; end: number }> = [];
  i = skipSpace(t, i + 1);
  while (t[i] === '"') {
    const keyEnd = stringEnd(t, i);
    const key = JSON.parse(t.slice(i, keyEnd)) as string;
    const value = skipSpace(t, skipSpace(t, keyEnd) + 1);
    const end = valueEnd(t, value);
    out.push({ key, start: i, value, end });
    i = skipSpace(t, Math.max(end, value + 1));
    if (t[i] !== ',') break;
    i = skipSpace(t, i + 1);
  }
  return out;
}
/** JSON.parse 처럼 같은 열쇠가 둘이면 뒤의 것이다. */
const memberOf = (fields: ReturnType<typeof members>, key: string) => fields.findLast((f) => f.key === key);

/** arguments 객체(t 의 start~end)의 날 글 크기. tip 칸은 in_chars 처럼 빼고, 그 앞이나 뒤의 쉼표와 빈칸도 함께 뺀다. */
function argumentsWire(t: string, start: number, end: number): ToolCallWire {
  const fields = members(t, start);
  const cuts: Array<[number, number]> = [];
  fields.forEach((f, i) => {
    if (f.key !== 'tip') return;
    if (i > 0) cuts.push([fields[i - 1].end, f.end]);
    else cuts.push([f.start, fields[i + 1]?.start ?? f.end]);
  });
  let wire = end - start;
  let escaped = escapedCount(t.slice(start, end));
  for (const [from, to] of cuts) {
    wire -= to - from;
    escaped -= escapedCount(t.slice(from, to));
  }
  return { wire_in_chars: Math.max(0, wire), escaped_chars: Math.max(0, escaped) };
}

/**
 * MCP 요청 본문의 날 글에서 tools/call 요청마다 인자의 크기를 잰다. 열쇠는 JSON-RPC id 다. 메시지 하나와 메시지 목록(batch)을 받는다. raw 는
 * JSON.parse 를 통과한 글이어야 하고, 모양이 다르면 그 메시지는 건너뛴다. 던지지 않는다.
 */
export function toolCallWires(raw: string): Map<string | number, ToolCallWire> {
  const out = new Map<string | number, ToolCallWire>();
  try {
    const first = skipSpace(raw, 0);
    const starts: number[] = [];
    if (raw[first] === '[') {
      for (let i = skipSpace(raw, first + 1); i < raw.length && raw[i] !== ']'; ) {
        starts.push(i);
        const end = valueEnd(raw, i);
        i = skipSpace(raw, Math.max(end, i + 1));
        if (raw[i] === ',') i = skipSpace(raw, i + 1);
      }
    } else starts.push(first);
    for (const at of starts) {
      if (raw[at] !== '{') continue;
      const fields = members(raw, at);
      const method = memberOf(fields, 'method');
      const id = memberOf(fields, 'id');
      const params = memberOf(fields, 'params');
      if (!method || !id || !params || raw[params.value] !== '{') continue;
      if (JSON.parse(raw.slice(method.value, method.end)) !== 'tools/call') continue;
      const key: unknown = JSON.parse(raw.slice(id.value, id.end));
      if (typeof key !== 'string' && typeof key !== 'number') continue;
      const args = memberOf(members(raw, params.value), 'arguments');
      if (!args || raw[args.value] !== '{') continue;
      out.set(key, argumentsWire(raw, args.value, args.end));
    }
  } catch {
    // 모양이 틀린 글은 잴 수 없는 것으로 본다
  }
  return out;
}

/** aic bridge 가 tools/call 의 params._meta 에 실어 보내는 날 글 크기의 열쇠(MCP 의 _meta 열쇠 모양: 앞머리/이름). */
export const WIRE_META_KEY = 'aic/wire';

/** _meta 에 실린 날 글 크기를 고른다. 수가 아니거나 서로 맞지 않으면(\uXXXX 하나가 6자) undefined 다. */
export function readWireMeta(meta: unknown): ToolCallWire | undefined {
  const v = meta && typeof meta === 'object' ? (meta as Record<string, unknown>)[WIRE_META_KEY] : undefined;
  if (!v || typeof v !== 'object') return undefined;
  const { wire_in_chars: wire, escaped_chars: escaped } = v as Record<string, unknown>;
  if (!Number.isSafeInteger(wire) || !Number.isSafeInteger(escaped)) return undefined;
  if ((wire as number) < 0 || (escaped as number) < 0 || (escaped as number) * 6 > (wire as number)) return undefined;
  return { wire_in_chars: wire as number, escaped_chars: escaped as number };
}

/**
 * 코어가 HTTP 본문에서 잰 날 글 크기. 서버가 /mcp 요청 하나를 넘기는 동안 JSON-RPC id 마다 둔다(server.ts). 도구의 기록(registerTool)이 그 요청
 * 안에서 읽는다. 다음 요청에 남지 않는다.
 */
export const toolWireStore = new AsyncLocalStorage<Map<string | number, ToolCallWire>>();

/**
 * 도구 호출 하나의 날 글 크기. bridge 가 _meta 에 실은 것이 먼저다(대화창이 보낸 줄을 잰 것이다). 없으면 코어가 HTTP 본문에서 잰 것이고, 둘 다
 * 없으면(메모리 연결의 시험) undefined 다.
 */
export function toolCallWireOf(extra: unknown): ToolCallWire | undefined {
  const e = (extra ?? {}) as { _meta?: unknown; requestId?: unknown };
  const meta = readWireMeta(e._meta);
  if (meta) return meta;
  const id = e.requestId;
  return typeof id === 'string' || typeof id === 'number' ? toolWireStore.getStore()?.get(id) : undefined;
}

/**
 * 데이터 폴더의 tool-usage.jsonl 에 덧붙인다. record 는 줄을 메모리에 두고 곧바로 돌아가며, 쓰기는 뒤에서 차례로 한다. 도구 호출을 늦추거나
 * 깨지 않도록 쓰지 못해도 던지지 않는다. 파일이 limitBytes 를 넘으면 새 쪽 절반만 남긴다(relay.ts 의 RelayStderrLog 와 같다). 남길 때는 임시
 * 파일에 쓴 뒤 이름을 바꿔 aic usage 가 읽는 도중에도 온전한 파일을 읽게 한다.
 */
export class ToolUsageLog implements ToolUsageRecorder {
  private lines: string[] = [];
  private queued = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    readonly data: string,
    private readonly limitBytes = TOOL_USAGE_LIMIT_BYTES,
  ) {}

  get file(): string {
    return toolUsageFile(this.data);
  }

  record(r: ToolUsageRecord): void {
    try {
      this.lines.push(`${JSON.stringify(r)}\n`);
      if (this.lines.length > BUFFER_MAX) this.lines.splice(0, this.lines.length - BUFFER_MAX);
      if (this.queued) return;
      this.queued = true;
      this.chain = this.chain.then(() => this.flush());
    } catch {
      // 적지 못해도 도구 호출에 닿지 않는다
    }
  }

  /** 다른 쓰기(고정 크기)를 같은 차례에 둔다. 실패는 버린다. */
  later(task: () => Promise<void>): void {
    this.chain = this.chain.then(task).catch(() => undefined);
  }

  /** 지금까지 맡은 쓰기가 모두 끝나면 풀린다. 코어를 끌 때와 시험이 기다린다. */
  flushed(): Promise<void> {
    return this.chain;
  }

  /** 고정 크기를 tool-usage-fixed.json 에 쓴다. 임시 파일에 쓴 뒤 이름을 바꾼다. */
  writeFixed(fixed: ToolUsageFixed): Promise<void> {
    return writeAtomic(toolUsageFixedFile(this.data), `${JSON.stringify(fixed, null, 2)}\n`);
  }

  private async flush(): Promise<void> {
    this.queued = false;
    const text = this.lines.join('');
    this.lines = [];
    if (!text) return;
    try {
      await fs.promises.mkdir(this.data, { recursive: true });
      await fs.promises.appendFile(this.file, text);
      if ((await fs.promises.stat(this.file)).size > this.limitBytes) await this.shrink();
    } catch {
      // 데이터 폴더에 쓰지 못하면 그 줄은 버린다
    }
  }

  /** 새 쪽 절반만 남긴다. 잘린 첫 줄은 버린다. */
  private async shrink(): Promise<void> {
    const buf = await fs.promises.readFile(this.file);
    let tail = buf.subarray(Math.max(0, buf.length - Math.floor(this.limitBytes / 2)));
    const cut = tail.indexOf(0x0a);
    if (cut >= 0 && cut < tail.length - 1) tail = tail.subarray(cut + 1);
    await writeAtomic(this.file, tail);
  }
}

/** 임시 파일에 쓴 뒤 이름을 바꾼다. 실패하면 임시 파일을 지우고 던진다. */
async function writeAtomic(target: string, body: string | Buffer): Promise<void> {
  const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(tmp, body);
    await fs.promises.rename(tmp, target);
  } catch (e) {
    await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

/**
 * MCP 서버 하나의 고정 크기를 잰다. 메모리 연결로 initialize 와 tools/list 를 불러 AI 가 받는 것 그대로를 잰다. 잰 뒤 그 서버를 닫는다. 도구는
 * 부르지 않는다.
 */
export async function measureMcpServer(server: McpServer, now: () => number = Date.now): Promise<ToolUsageFixed> {
  const client = new Client({ name: 'aic-tool-usage', version: '0' });
  const [c, s] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(s);
    await client.connect(c);
    const listed = await client.listTools();
    const tools = listed.tools
      .map((t) => ({ name: t.name, chars: jsonLength(t), description_chars: t.description?.length ?? 0 }))
      .sort((a, b) => b.chars - a.chars || (a.name < b.name ? -1 : 1));
    return { at: new Date(now()).toISOString(), instructions_chars: client.getInstructions()?.length ?? 0, tools_list_chars: jsonLength(listed), tools };
  } finally {
    await client.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}

const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** 파일의 한 줄을 고른다. 모양이 틀린 줄은 버린다. */
function readRecord(v: unknown): ToolUsageRecord | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.at !== 'string' || !Number.isFinite(Date.parse(o.at)) || typeof o.tool !== 'string' || !count(o.in_chars) || !count(o.out_chars)) return null;
  const ops = Array.isArray(o.ops)
    ? o.ops.filter((x): x is ToolUsageOp => typeof x === 'object' && x !== null && typeof (x as ToolUsageOp).op === 'string' && count((x as ToolUsageOp).n) && count((x as ToolUsageOp).in_chars))
    : [];
  return {
    at: o.at,
    tool: o.tool,
    ...(typeof o.work === 'string' ? { work: o.work } : {}),
    ...(typeof o.app === 'string' ? { app: o.app } : {}),
    error: o.error === true,
    in_chars: o.in_chars,
    out_chars: o.out_chars,
    ...(count(o.out_images) && o.out_images > 0 ? { out_images: o.out_images, out_image_chars: count(o.out_image_chars) ? o.out_image_chars : 0 } : {}),
    ...(ops.length > 0 ? { ops: ops.map((x) => ({ op: x.op, n: x.n, in_chars: x.in_chars })) } : {}),
    ...(count(o.wire_in_chars) && count(o.escaped_chars) ? { wire_in_chars: o.wire_in_chars, escaped_chars: o.escaped_chars } : {}),
  };
}

/** 데이터 폴더의 tool-usage.jsonl 을 읽는다. 없으면 빈 목록이다. 깨진 줄(반쯤 쓴 줄)은 건너뛴다. */
export function readToolUsage(data: string): ToolUsageRecord[] {
  let text: string;
  try {
    text = fs.readFileSync(toolUsageFile(data), 'utf8');
  } catch {
    return [];
  }
  const out: ToolUsageRecord[] = [];
  for (const row of text.split('\n')) {
    if (!row.trim()) continue;
    try {
      const r = readRecord(JSON.parse(row));
      if (r) out.push(r);
    } catch {
      // 반쯤 쓴 줄은 건너뛴다
    }
  }
  return out;
}

/** 데이터 폴더의 tool-usage-fixed.json 을 읽는다. 없거나 모양이 틀리면 null 이다. */
export function readToolUsageFixed(data: string): ToolUsageFixed | null {
  try {
    const o = JSON.parse(fs.readFileSync(toolUsageFixedFile(data), 'utf8')) as Record<string, unknown>;
    if (typeof o.at !== 'string' || !count(o.instructions_chars) || !count(o.tools_list_chars) || !Array.isArray(o.tools)) return null;
    const tools = o.tools.filter(
      (t): t is ToolUsageFixed['tools'][number] => typeof t === 'object' && t !== null && typeof (t as { name?: unknown }).name === 'string' && count((t as { chars?: unknown }).chars) && count((t as { description_chars?: unknown }).description_chars),
    );
    return { at: o.at, instructions_chars: o.instructions_chars, tools_list_chars: o.tools_list_chars, tools: tools.map((t) => ({ name: t.name, chars: t.chars, description_chars: t.description_chars })) };
  } catch {
    return null;
  }
}
