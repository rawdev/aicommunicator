// AI 의 MCP 도구 호출마다 AI 의 맥락에 들고 난 글자 수(rawdev 2026-12-09). 토큰이 어디에 쓰이는지 보려는 것이다(core.memo.update 가 메모 전체를
// 다시 보내는 것, query 를 준 read_memos 가 여러 메모를 통째로 돌려주는 것 같은). 데이터 폴더의 tool-usage.jsonl 에 호출마다 한 줄을 덧붙이고
// aic usage 가 읽는다. 서버 안내와 도구 목록의 크기(고정 크기)는 코어가 켜질 때 한 번 재어 tool-usage-fixed.json 에 둔다.
// 이 컴퓨터에만 두고 어디에도 보내지 않는다. 내용은 적지 않는다. 도구 이름, 연산 이름, 작업 id, AI 앱 이름, 글자 수만 적는다(인자의 값, 답의 글,
// 키, 경로, 메모의 글은 없다). 데이터 폴더 없이 켠 코어(메모리의 시험)는 적지 않는다. 환경 변수 AIC_NO_TOOL_USAGE 가 끈다.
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
 * 값은 담지 않는다. 던지지 않는다.
 */
export function toolCallRecord(o: { at: string; tool: string; args: unknown; out?: unknown; thrown?: unknown; work?: string; app?: unknown }): ToolUsageRecord {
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
  };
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
