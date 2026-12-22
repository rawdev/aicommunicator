// 중개기(relay.md). 플러그인 화면이 코어를 거쳐 바깥과 데이터를 주고받게 한다. 플러그인의 논리와 화면은 지금처럼 바깥에 닿지 못하고, 사람이
// connections.json 에 중개기 연결(relay: true 인 표준 입출력 연결)로 적은 MCP 서버만 코어가 실행해 부른다(2절 1번, 3번). AI 는 부르지 못한다
// (2절 6번). 이 모듈은 연결 이름마다 프로세스 하나를 띄우고(3절 3번), 사람이 확인 창에서 허락한 (저장소, 플러그인, 연결) 조합만 부르며(3절 2번),
// 호출마다 내용 없이 크기와 해시만 기록에 남긴다(7절). 외부 연결(aic.link)의 MCP 클라이언트 조각(표준 입출력 실행, 4MB 읽기 한도, 비밀값
// 지우기)을 함께 쓴다. 특정 중개기의 코드는 없다.
import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { canonicalJson, type RecordId } from '@aic/protocol';
import { LINK_ERROR_CODES } from '@aic/link-protocol';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ErrorCode, McpError, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { z } from 'zod';
import { RELAY_ACTION_NAME, type ExternalRelay } from '../../../manifest/src/index.ts';
import { AicError, inactiveInstance, type Engine, type PluginMaker, type RequestContext } from '../engine/engine.ts';
import type { LoadedPlugin } from '../runner/runner.ts';
import { hasStoragePrefix } from '../store/routing.ts';
import { LINK_PACKAGE, type InstanceContent } from '../switch/editing.ts';
import { defaultTransport, stdioOverflow, stdioTransport, type TransportFactory } from './client.ts';
import {
  isRelayConnection,
  MemorySecretStore,
  redactText,
  relayCallLimit,
  secretValuesOf,
  type ConnectionSecrets,
  type SecretStore,
  type StdioConnectionDef,
} from './connections.ts';
import { RESPONSE_LIMIT_BYTES } from './limit.ts';

/** 코어가 아는 중개기 프로토콜 버전(relay.md 4절). describe 에 모두 보내고 중개기가 하나를 고른다. */
export const RELAY_PROTOCOLS: readonly string[] = ['aic-relay/0.1'];
/** 중개기의 두 도구(relay.md 4절 1번, 2번). tools/list 에 describe 가 있으면 AIC 용 중개기다(4.1절 1번). */
export const RELAY_DESCRIBE_TOOL = 'aic_relay_describe';
export const RELAY_CALL_TOOL = 'aic_relay_call';
/** 호출이 없는 채로 이만큼 지나면 프로세스를 끝낸다(relay.md 3절 3번). 다음 호출이 다시 띄운다. */
export const RELAY_IDLE_MS = 10 * 60 * 1000;
/** 호출 하나의 시간 한도(relay.md 4절 3번). 넘으면 MCP 의 취소 알림을 보내고 timeout 으로 끝낸다. */
export const RELAY_CALL_TIMEOUT_MS = 60_000;
/** 프로세스를 띄워 initialize, tools/list, describe 를 마치는 시간 한도. 호출의 시간 한도와 따로 둔다. */
export const RELAY_START_TIMEOUT_MS = 30_000;
/** 시간 한도의 기준 1시간(relay.md 4절 3번). */
const HOUR_MS = 60 * 60 * 1000;
/** tools/list 를 쪽으로 읽을 때의 한도. 넘는 서버는 받지 않는다. */
const MAX_TOOL_PAGES = 20;
const MAX_TOOLS = 500;
/** describe 의 칸 한도. 확인 창과 화면 표시에 그대로 보이는 바깥 글이라 짧게 받는다. */
const DESCRIBE_LIMITS = { name: 100, version: 50, maker: 100, destinations: 20, destination: 200, host: 253, actions: 100, title: 200 } as const;
/**
 * 화면 인스턴스가 중개기 연결을 불러 성공한 뒤 이 시간 안이면 그 화면의 relay 표시가 붙은 쓰기가 커서 없이 저장된다(relay.md 2절 12번,
 * rawdev 2026-12-09). 쓰지 않는 프로세스를 끝내는 시간과 같다.
 */
export const RELAY_SEEN_MS = RELAY_IDLE_MS;
/** 중개기 프로세스의 stderr 를 남기는 파일 하나의 한도(relay.md 13절 15번, rawdev 2026-12-09). 넘으면 새 쪽 절반만 남긴다. */
export const RELAY_STDERR_LIMIT_BYTES = 1024 * 1024;
/** 줄바꿈 없이 이만큼 쌓인 stderr 는 줄을 기다리지 않고 적는다. 줄 단위로 적는 것은 비밀값이 두 조각에 걸쳐 지워지지 않는 일을 줄이려는 것이다. */
const STDERR_PENDING_CHARS = 64 * 1024;
/** 기록을 읽을 때 파일 끝에서 읽는 바이트. 기록 파일이 커져도 화면이 기다리지 않게 한다. */
const LOG_TAIL_BYTES = 4 * 1024 * 1024;
/** 화면이 한 번에 읽는 기록 줄 수. */
export const RELAY_LOG_LINES = 200;

/** 데이터가 가는 곳 하나(relay.md 4절 1번). name 은 사람이 읽는 이름, host 는 있으면 호스트 이름이다. */
export interface RelayDestination {
  name: string;
  host?: string;
}

/** 중개기가 할 수 있는 일 하나(relay.md 4절 1번). input 은 입력의 JSON Schema 다. */
export interface RelayAction {
  name: string;
  title: string;
  direction: 'read' | 'send';
  input: Record<string, unknown>;
}

/** aic_relay_describe 의 답(relay.md 4절 1번). */
export interface RelayDescription {
  protocol: string;
  name: string;
  version: string;
  maker: string;
  destinations: RelayDestination[];
  actions: RelayAction[];
}

/** 일반 MCP 서버의 도구 하나(relay.md 4.1절 3번). annotations 는 서버가 스스로 단 표시라 믿을 근거가 아니다. */
export interface RelayGeneralTool {
  name: string;
  description: string | null;
  inputSchema: Record<string, unknown>;
  annotations: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}

/** 띄운 서버의 모습. digest 는 사람이 확인 창에서 본 것의 해시다. 바뀌면 다시 묻는다(relay.md 4.1절 3번). */
export type RelayServer = { kind: 'relay'; describe: RelayDescription } | { kind: 'mcp'; tools: RelayGeneralTool[] };

/**
 * 사람이 확인 창에서 허락한 것(relay.md 3절 2번). (저장소, 플러그인, 연결)마다 하나다. server 는 확인 창에 보인 서버 모습의 해시, definition 은
 * 실행 명령의 해시다. 둘 중 하나라도 지금과 다르면 다시 묻는다. 일반 MCP 서버면 tools 에 사람이 고른 도구가 있다.
 */
export interface RelayApproval {
  storage: string;
  plugin: string;
  connection: string;
  kind: 'relay' | 'mcp';
  server: string;
  definition: string;
  tools?: string[];
  at: string;
}

/**
 * 허락을 두는 곳. 이 컴퓨터의 데이터 폴더의 relay-approvals.json 이다. 외부 연결의 [연결] 허락이 connections.json 에 남는 것처럼 컴퓨터의
 * 파일에만 두고 DB, history, 내보내기에 넣지 않는다. 그래서 가져온 작업이 허락을 들여오지 못한다.
 */
export interface RelayApprovalStore {
  get(storage: string, plugin: string, connection: string): RelayApproval | null;
  set(a: RelayApproval): void;
  /** 조건에 맞는 것을 지우고 지운 수를 돌려준다. plugin 이나 connection 을 빼면 그 칸은 모두다. */
  remove(storage: string, plugin?: string, connection?: string): number;
}

/** 허락 파일의 모양. */
const APPROVALS_FORMAT = 'aic-relay-approvals/1';

function sameApproval(a: RelayApproval, storage: string, plugin?: string, connection?: string): boolean {
  return a.storage === storage && (plugin === undefined || a.plugin === plugin) && (connection === undefined || a.connection === connection);
}

/** 메모리 안의 허락. 시험과 데이터 폴더가 없는 코어에 쓴다. */
export class MemoryRelayApprovals implements RelayApprovalStore {
  readonly all: RelayApproval[] = [];

  get(storage: string, plugin: string, connection: string): RelayApproval | null {
    const a = this.all.find((x) => sameApproval(x, storage, plugin, connection));
    return a ? structuredClone(a) : null;
  }

  set(a: RelayApproval): void {
    this.remove(a.storage, a.plugin, a.connection);
    this.all.push(structuredClone(a));
  }

  remove(storage: string, plugin?: string, connection?: string): number {
    const before = this.all.length;
    for (let i = this.all.length - 1; i >= 0; i -= 1) if (sameApproval(this.all[i], storage, plugin, connection)) this.all.splice(i, 1);
    return before - this.all.length;
  }
}

/** 데이터 폴더의 relay-approvals.json. 부를 때마다 다시 읽고, 같은 폴더의 임시 파일에 쓴 뒤 바꿔 넣는다. 모양이 틀린 파일은 허락이 없는 것으로 본다. */
export class FileRelayApprovals implements RelayApprovalStore {
  constructor(readonly file: string) {}

  private read(): RelayApproval[] {
    if (!fs.existsSync(this.file)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { format?: unknown; approvals?: unknown };
      if (raw.format !== APPROVALS_FORMAT || !Array.isArray(raw.approvals)) return [];
      return raw.approvals.filter(isApproval);
    } catch {
      // 사람이 고쳐 망가진 파일은 허락이 없는 것으로 본다. 다음 호출에서 확인 창이 다시 묻는다
      return [];
    }
  }

  private write(all: RelayApproval[]): void {
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, `${JSON.stringify({ format: APPROVALS_FORMAT, approvals: all }, null, 2)}\n`);
      fs.renameSync(tmp, this.file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  get(storage: string, plugin: string, connection: string): RelayApproval | null {
    return this.read().find((x) => sameApproval(x, storage, plugin, connection)) ?? null;
  }

  set(a: RelayApproval): void {
    this.write([...this.read().filter((x) => !sameApproval(x, a.storage, a.plugin, a.connection)), a]);
  }

  remove(storage: string, plugin?: string, connection?: string): number {
    const all = this.read();
    const kept = all.filter((x) => !sameApproval(x, storage, plugin, connection));
    if (kept.length !== all.length) this.write(kept);
    return all.length - kept.length;
  }
}

function isApproval(v: unknown): v is RelayApproval {
  if (typeof v !== 'object' || v === null) return false;
  const a = v as Record<string, unknown>;
  return (
    typeof a.storage === 'string' &&
    typeof a.plugin === 'string' &&
    typeof a.connection === 'string' &&
    (a.kind === 'relay' || a.kind === 'mcp') &&
    typeof a.server === 'string' &&
    typeof a.definition === 'string' &&
    typeof a.at === 'string' &&
    (a.tools === undefined || (Array.isArray(a.tools) && a.tools.every((t) => typeof t === 'string')))
  );
}

/**
 * 호출 기록 한 줄(relay.md 7절 1번). 주고받은 내용은 넣지 않고 크기(UTF-8 바이트)와 sha256 만 넣는다(2절 9번). result 는 ok, error(이름은 error 칸),
 * cancelled, timeout 가운데 하나다. sent 가 false 면 중개기에 보내지 않은 것(호출 한도)이다. direction 과 destinations 는 일반 MCP 서버면 null 이다.
 */
export interface RelayLogLine {
  at: string;
  document: string;
  instance: string;
  plugin: string;
  pluginVersion: string;
  connection: string;
  kind: 'relay' | 'mcp';
  action: string;
  direction: 'read' | 'send' | null;
  destinations: string[] | null;
  sent: boolean;
  sentBytes: number;
  receivedBytes: number;
  requestSha256: string;
  responseSha256: string | null;
  result: 'ok' | 'error' | 'cancelled' | 'timeout';
  error?: string;
  ms: number;
}

/** 기록을 두는 곳. 데이터 폴더의 relay-log.jsonl 이다. AI 에게는 보이지 않는다(relay.md 7절 3번, 1단계). */
export interface RelayLogStore {
  append(line: RelayLogLine): void;
  /** 그 작업의 마지막 limit 줄(오래된 것부터). document 를 빼면 모든 작업이다. */
  read(filter: { document?: string; limit: number }): RelayLogLine[];
  /** 그 작업의 줄 수. 화면 표시를 읽을 때마다 부르므로 기록을 다시 읽지 않고 답해야 한다(rawdev 2026-12-22). */
  count(document: string): number;
}

export class MemoryRelayLog implements RelayLogStore {
  readonly lines: RelayLogLine[] = [];

  append(line: RelayLogLine): void {
    this.lines.push(structuredClone(line));
  }

  read(filter: { document?: string; limit: number }): RelayLogLine[] {
    return this.lines.filter((l) => filter.document === undefined || l.document === filter.document).slice(-filter.limit);
  }

  count(document: string): number {
    return this.lines.filter((l) => l.document === document).length;
  }
}

/** 데이터 폴더의 relay-log.jsonl. 한 줄에 JSON 하나를 덧붙인다. 읽을 때는 파일 끝의 4MB 만 읽는다. */
export class FileRelayLog implements RelayLogStore {
  /**
   * 작업마다의 줄 수. 처음 물을 때 파일을 한 번 읽어 만들고 그 뒤에는 덧붙일 때 올린다(rawdev 2026-12-22). 만들기 전에는 null 이다. 처음 값은 파일
   * 끝 4MB 안의 줄 수라, 파일이 그보다 크면 그 앞의 줄은 들지 않는다. 코어는 이 파일에 덧붙이기만 하고 자르거나 지우지 않는다. 도는 동안 코어 밖에서
   * 파일을 바꾸면 코어를 다시 켤 때 맞는다.
   */
  private counts: Map<string, number> | null = null;

  constructor(readonly file: string) {}

  append(line: RelayLogLine): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, `${JSON.stringify(line)}\n`);
    // 덧붙이지 못했으면 여기까지 오지 않는다. 수를 아직 만들지 않았으면 이 줄은 처음 읽을 때 파일에서 들어온다
    this.counts?.set(line.document, (this.counts.get(line.document) ?? 0) + 1);
  }

  count(document: string): number {
    if (!this.counts) {
      const counts = new Map<string, number>();
      for (const l of this.read({ limit: Infinity })) if (typeof l?.document === 'string') counts.set(l.document, (counts.get(l.document) ?? 0) + 1);
      this.counts = counts;
    }
    return this.counts.get(document) ?? 0;
  }

  read(filter: { document?: string; limit: number }): RelayLogLine[] {
    if (!fs.existsSync(this.file)) return [];
    const size = fs.statSync(this.file).size;
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const fd = fs.openSync(this.file, 'r');
    let text: string;
    try {
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
    // 끝에서 읽기 시작했으면 첫 줄은 잘린 줄일 수 있어 버린다
    const rows = text.split('\n').slice(start > 0 ? 1 : 0);
    const out: RelayLogLine[] = [];
    for (const row of rows) {
      if (!row.trim()) continue;
      try {
        const l = JSON.parse(row) as RelayLogLine;
        if (filter.document === undefined || l.document === filter.document) out.push(l);
      } catch {
        // 반쯤 쓴 줄은 건너뛴다
      }
    }
    return out.slice(-filter.limit);
  }
}

/**
 * 그 연결의 stderr 를 남기는 파일 이름(relay.md 13절 15번, rawdev 2026-12-09). 데이터 폴더 안의 이름이다. 파일 이름에 쓰지 못하는 글자는 _ 로
 * 바꾸고, 바꾼 것이 있으면 다른 연결과 겹치지 않게 원래 이름의 해시 앞 8자를 붙인다.
 */
export function relayStderrFile(connection: string): string {
  const safe = connection.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);
  return safe === connection ? `relay-${safe}.log` : `relay-${safe}-${sha256(connection).slice(0, 8)}.log`;
}

/**
 * 중개기 프로세스의 stderr 를 데이터 폴더의 relay-<연결>.log 에 덧붙인다(relay.md 13절 15번, rawdev 2026-12-09). 중개기가 왜 끝났는지 사람이
 * 볼 수 있게 하려는 것이다. 줄마다 앞에 ISO 시각을 붙이고 인증 정보의 값은 지운다. 파일이 한도를 넘으면 새 쪽 절반만 남긴다. 화면과 AI 에게는
 * 글을 주지 않고 파일 이름만 알린다.
 */
export class RelayStderrLog {
  constructor(
    readonly folder: string,
    readonly limitBytes = RELAY_STDERR_LIMIT_BYTES,
    private readonly clock: () => number = Date.now,
  ) {}

  /** 데이터 폴더 안의 파일 이름. 화면에 보이는 것은 이것이다. */
  name(connection: string): string {
    return relayStderrFile(connection);
  }

  /** 덩어리 하나를 덧붙인다. 줄마다 앞에 그때의 ISO 시각을 붙인다. 한도를 넘으면 새 쪽 절반만 남겨, 남은 파일도 시각으로 시작한다. */
  append(connection: string, text: string, hidden: readonly string[]): void {
    if (text === '') return;
    const file = path.join(this.folder, this.name(connection));
    const at = new Date(this.clock()).toISOString();
    const lines = redactText(text, hidden).replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
    fs.mkdirSync(this.folder, { recursive: true });
    fs.appendFileSync(file, lines.map((l) => `${at} ${l}\n`).join(''));
    if (fs.statSync(file).size > this.limitBytes) this.shrink(file);
  }

  /** 새 쪽 절반만 남긴다. 잘린 첫 줄은 버린다. */
  private shrink(file: string): void {
    const buf = fs.readFileSync(file);
    let tail = buf.subarray(Math.max(0, buf.length - Math.floor(this.limitBytes / 2)));
    const cut = tail.indexOf(0x0a);
    if (cut >= 0 && cut < tail.length - 1) tail = tail.subarray(cut + 1);
    fs.writeFileSync(file, tail);
  }
}

/** 확인 창의 플러그인(relay.md 3절 2번). maker 는 만든 곳이다. */
export interface RelayPluginView {
  id: string;
  title: string;
  version: string;
  maker: PluginMaker;
}

/**
 * 호스트의 확인 창에 보일 것(relay.md 3절 2번, 4.1절 5번). 사람 키의 응답에만 있고 호스트는 플러그인 화면에 넘기지 않는다. 중개기와 서버가 보낸 글
 * (이름, 만든 사람, 가는 곳, 도구 설명)은 바깥 글이라 호스트가 글자로만 보인다. command 는 사람이 connections.json 에 적은 실행 명령이고 env 는 싣지
 * 않는다. digest 는 이 창에 보인 서버 모습의 해시이고 허락에 그대로 돌려준다. approval 은 지금 허락의 상태다(none, changed, approved).
 */
export interface RelayView {
  ok: true;
  plugin: RelayPluginView;
  name: string;
  connection: string;
  title: string;
  command: string;
  cwd: string | null;
  storage: string;
  approval: 'none' | 'changed' | 'approved';
  digest: string;
  server:
    | {
        kind: 'relay';
        protocol: string;
        name: string;
        version: string;
        maker: string;
        destinations: RelayDestination[];
        /** manifest 와 describe 양쪽에 있어 화면이 부를 수 있는 action. */
        actions: Array<{ name: string; title: string; direction: 'read' | 'send' }>;
        /** manifest 에 있으나 describe 에 없어 부르지 못하는 action. */
        missing: string[];
      }
    | {
        kind: 'mcp';
        /** manifest 에 밝힌 도구 가운데 서버에 있는 것. picked 는 앞서 허락한 도구다. 확인 창은 처음에 아무것도 골라 두지 않는다(4.1절 5번). */
        tools: Array<RelayGeneralTool & { picked: boolean }>;
        /** manifest 에 있으나 서버에 없는 도구. */
        missing: string[];
      };
}

/** 화면 표시의 한 줄(relay.md 6절). 그 작업의 화면이 지금 프로세스에서 부른 중개기다. calling 은 그 작업의 진행 중인 호출 수다. */
export interface RelayBarItem {
  connection: string;
  kind: 'relay' | 'mcp';
  /** 중개기의 이름(AIC 용 중개기)이나 연결의 title(일반 MCP 서버). */
  title: string;
  maker: string | null;
  destinations: RelayDestination[] | null;
  /** 일반 MCP 서버면 실행 명령. 가는 곳을 서버가 밝히지 않았으므로 대신 보인다(4.1절 4번). */
  command: string | null;
  screens: Array<{ instance: RecordId; title: string; plugin: string }>;
  calling: number;
  startedAt: string;
}

export interface RelayCallRequest {
  instance?: unknown;
  name?: unknown;
  action?: unknown;
  input?: unknown;
}

/** 화면이 받는 답. data 는 중개기가 준 data(AIC 용 중개기)나 structuredContent, 없으면 글 내용(일반 MCP 서버)이다. */
export interface RelayCallOk {
  ok: true;
  data: unknown;
}

/**
 * 화면이 받는 거절. error 는 코어의 거절 코드(PERMISSION_DENIED, INVALID_INPUT, INVALID_STATE, TARGET_NOT_FOUND)이거나 외부 연결의 오류 이름
 * (RATE_LIMITED, TOO_LARGE, TOOL_FAILURE 와 중개기가 준 것), 또는 TIMEOUT, CANCELLED 다. summary 는 코어가 쓴 글이다. message 는 중개기가 준 글이라
 * 화면에만 간다.
 */
export interface RelayFail {
  ok: false;
  error: string;
  reason?: string;
  summary: string;
  details?: unknown;
  message?: string;
  retryAfter?: number;
}

/** 중개기 쪽의 결과로 끝난 호출. 코어의 거절(AicError)과 따로 둔다. */
class RelayCallError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly reason: string,
    readonly extra: { message?: string; retryAfter?: number; details?: unknown } = {},
  ) {
    super(message);
  }
}

/** 진행 중인 호출 하나. */
interface LiveCall {
  id: string;
  documentId: string;
  instance: RecordId;
  abort: AbortController;
  /** 취소한 까닭. 사람의 [끊기], 화면이 닫힘(요청이 끊김), 코어를 끔. */
  cancelled: 'disconnect' | 'screen' | 'closed' | null;
}

/** 띄운 프로세스 하나(relay.md 3절 3번). 연결 이름마다 하나다. key 는 실행 명령과 인증 정보의 해시이고, 바뀌면 다시 띄운다. */
interface Session {
  connection: string;
  key: string;
  def: StdioConnectionDef;
  secrets: ConnectionSecrets | null;
  client: Client;
  server: RelayServer;
  digestBase: string;
  startedAt: string;
  idle: ReturnType<typeof setTimeout> | null;
  calls: Map<string, LiveCall>;
  /** 지금 프로세스에서 부른 화면. 작업마다 인스턴스와 그 패키지다. 띠는 이것으로 그린다(relay.md 6절 2번). */
  users: Map<string, Map<RecordId, string>>;
  /** 서버가 도구 목록이 바뀌었다고 알렸다. 다음 호출 전에 다시 읽는다. */
  stale: boolean;
  overflowed: boolean;
  closed: boolean;
  validators: Map<string, (input: unknown) => { valid: boolean; errorMessage?: string }>;
  ajv: AjvJsonSchemaValidator;
  /** 프로세스가 끝난 모양. 끝나지 않았거나 전송이 알려 주지 않으면 null 이다(rawdev 2026-12-09). */
  exit: { code: number | null; signal: string | null } | null;
}

/** 부른 화면과 그 manifest 의 중개기 항목. */
interface RelayTarget {
  plugin: LoadedPlugin;
  instance: RecordId;
  name: string;
  relay: ExternalRelay;
  storage: string;
}

export interface RelaysOptions {
  secrets?: SecretStore;
  approvals?: RelayApprovalStore;
  log?: RelayLogStore;
  /**
   * 표준 입출력 서버를 띄우는 방법. 빼면 외부 연결과 같은 것(명령 실행, env 로 비밀 건넴, 4MB 읽기 버퍼)에 stderr 를 받아 두는 것이다
   * (relayTransport).
   */
  transports?: TransportFactory;
  /** 중개기의 stderr 를 적을 곳(relay.md 13절 15번, rawdev 2026-12-09). 빼면 받은 stderr 를 읽어 버린다. 켠 코어는 데이터 폴더를 준다. */
  stderrLog?: RelayStderrLog;
  timeoutMs?: number;
  /** 프로세스를 띄워 describe 까지 읽는 시간 한도. 빼면 30초다. */
  startTimeoutMs?: number;
  idleMs?: number;
  /** 화면에 주는 응답 하나의 한도. 빼면 4MB 다. 표준 입출력 줄 하나의 한도(4MB)는 전송이 따로 둔다. */
  responseLimitBytes?: number;
  clock?: () => number;
}

const RAW = z.unknown();

/** 사람만 부른다(relay.md 5절 2번). AI 에게는 이 일을 하는 도구가 없다. */
const PERSON_ONLY = 'Only the person\'s plugin screen calls a relay through the core. The AI cannot call relays';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const bytes = (text: string) => Buffer.byteLength(text, 'utf8');
const seenKey = (documentId: string, instance: string, connection: string) => `${documentId}\u0000${instance}\u0000${connection}`;

/** 실행 명령을 사람이 읽는 한 줄로. 빈칸이나 따옴표가 든 조각은 따옴표로 감싼다. */
export function commandLine(def: StdioConnectionDef): string {
  return [def.command, ...def.args].map((p) => (/^[^\s"'`$]+$/.test(p) ? p : JSON.stringify(p))).join(' ');
}

/** 허락에 쓰는 실행 명령의 해시. title 같은 보이는 이름은 넣지 않는다. 명령, 인자, 폴더, 비밀이 아닌 env 가 바뀌면 다시 묻는다. */
function definitionDigest(def: StdioConnectionDef): string {
  return sha256(canonicalJson({ command: def.command, args: def.args, cwd: def.cwd ?? null, env: def.env ?? {} }));
}

/** 띄운 프로세스의 키. 실행 명령과 인증 정보가 바뀌면 다른 프로세스다. 인증 정보는 해시만 넣는다. */
function sessionKey(def: StdioConnectionDef, secrets: ConnectionSecrets | null): string {
  return `${definitionDigest(def)}\n${sha256(canonicalJson(secrets?.env ?? {}))}`;
}

/** 확인 창에 보인 서버 모습의 해시(relay.md 4.1절 3번). 중개기는 이름, 만든 사람, 가는 곳, 부를 action, 일반 MCP 서버는 도구 목록 전체다. */
function serverDigest(server: RelayServer, declared: readonly string[]): string {
  if (server.kind === 'relay') {
    const d = server.describe;
    const actions = d.actions.filter((a) => declared.includes(a.name)).map((a) => ({ name: a.name, direction: a.direction }));
    return sha256(canonicalJson({ kind: 'relay', protocol: d.protocol, name: d.name, maker: d.maker, destinations: d.destinations, actions }));
  }
  // 서버의 도구 목록이 바뀌면(새 도구, 바뀐 설명과 입력 모양과 표시) 다시 고르게 한다
  const tools = [...server.tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return sha256(canonicalJson({ kind: 'mcp', tools }));
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function shortText(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.trim() !== '' && [...v].length <= max ? v : null;
}

/** 도구 결과의 값. structuredContent 가 있으면 그것, 없으면 글 내용을 이어 붙인 글이다. 점검 도구도 쓴다. */
export function resultValue(result: unknown): { isError: boolean; structured: unknown; text: string } {
  const r = isObject(result) ? result : {};
  const content = Array.isArray(r.content) ? r.content : [];
  const text = content
    .filter((c): c is { type: 'text'; text: string } => isObject(c) && c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n');
  return { isError: r.isError === true, structured: r.structuredContent, text };
}

/** 중개기 도구의 답(JSON). structuredContent 가 있으면 그것, 없으면 글 내용을 JSON 으로 읽는다. 읽지 못하면 undefined 다. 점검 도구도 쓴다. */
export function relayPayload(result: unknown): { isError: boolean; value: unknown } {
  const v = resultValue(result);
  if (v.structured !== undefined) return { isError: v.isError, value: v.structured };
  try {
    return { isError: v.isError, value: JSON.parse(v.text) };
  } catch {
    return { isError: v.isError, value: undefined };
  }
}

/** aic_relay_describe 의 답을 검사한다(relay.md 4절 1번). 틀리면 까닭을 던진다. 모르는 칸은 버린다. */
export function parseDescribe(value: unknown): RelayDescription {
  const bad = (why: string) => new Error(`aic_relay_describe answered in the wrong shape: ${why}`);
  if (!isObject(value)) throw bad('the answer must be an object');
  if (typeof value.protocol !== 'string' || !RELAY_PROTOCOLS.includes(value.protocol)) throw bad(`protocol must be one of ${RELAY_PROTOCOLS.join(', ')}`);
  const name = shortText(value.name, DESCRIBE_LIMITS.name);
  const version = shortText(value.version, DESCRIBE_LIMITS.version);
  const maker = shortText(value.maker, DESCRIBE_LIMITS.maker);
  if (!name) throw bad(`name must be text of up to ${DESCRIBE_LIMITS.name} characters`);
  if (!version) throw bad(`version must be text of up to ${DESCRIBE_LIMITS.version} characters`);
  if (!maker) throw bad(`maker must be text of up to ${DESCRIBE_LIMITS.maker} characters`);
  // 데이터가 가는 곳은 하나 이상 밝힌다. 사람이 보는 표시와 확인 창에 그대로 나온다(relay.md 4절 1번)
  if (!Array.isArray(value.destinations) || value.destinations.length === 0 || value.destinations.length > DESCRIBE_LIMITS.destinations) {
    throw bad(`destinations must be a list of 1 to ${DESCRIBE_LIMITS.destinations} places where data goes`);
  }
  const destinations: RelayDestination[] = value.destinations.map((d, i) => {
    if (!isObject(d)) throw bad(`destinations[${i}] must be an object { name, host? }`);
    const dn = shortText(d.name, DESCRIBE_LIMITS.destination);
    if (!dn) throw bad(`destinations[${i}].name must be text of up to ${DESCRIBE_LIMITS.destination} characters`);
    if (d.host !== undefined && !(typeof d.host === 'string' && /^[A-Za-z0-9.:[\]_-]{1,253}$/.test(d.host))) throw bad(`destinations[${i}].host must be a host name`);
    return { name: dn, ...(typeof d.host === 'string' ? { host: d.host } : {}) };
  });
  if (!Array.isArray(value.actions) || value.actions.length === 0 || value.actions.length > DESCRIBE_LIMITS.actions) throw bad(`actions must be a list of 1 to ${DESCRIBE_LIMITS.actions} actions`);
  const seen = new Set<string>();
  const actions: RelayAction[] = value.actions.map((a, i) => {
    if (!isObject(a)) throw bad(`actions[${i}] must be an object { name, title, direction, input }`);
    if (typeof a.name !== 'string' || !RELAY_ACTION_NAME.test(a.name)) throw bad(`actions[${i}].name must be up to 128 characters of English letters, digits, _, - and .`);
    if (seen.has(a.name)) throw bad(`actions has ${a.name} twice`);
    seen.add(a.name);
    const title = shortText(a.title, DESCRIBE_LIMITS.title);
    if (!title) throw bad(`actions[${i}].title must be text of up to ${DESCRIBE_LIMITS.title} characters`);
    if (a.direction !== 'read' && a.direction !== 'send') throw bad(`actions[${i}].direction must be read or send`);
    if (!isObject(a.input)) throw bad(`actions[${i}].input must be a JSON Schema object`);
    return { name: a.name, title, direction: a.direction, input: a.input };
  });
  return { protocol: value.protocol, name, version, maker, destinations, actions };
}

/** tools/list 의 도구 하나를 일반 MCP 서버의 도구로. 이름과 입력 모양이 없으면 버린다. */
function generalTool(t: unknown): RelayGeneralTool | null {
  if (!isObject(t) || typeof t.name !== 'string' || t.name === '' || !isObject(t.inputSchema)) return null;
  const a = isObject(t.annotations) ? t.annotations : {};
  const flag = (k: string) => (typeof a[k] === 'boolean' ? { [k]: a[k] as boolean } : {});
  return {
    name: t.name,
    description: typeof t.description === 'string' ? t.description : null,
    inputSchema: t.inputSchema,
    annotations: {
      ...(typeof a.title === 'string' ? { title: a.title } : {}),
      ...flag('readOnlyHint'),
      ...flag('destructiveHint'),
      ...flag('idempotentHint'),
      ...flag('openWorldHint'),
    },
  };
}

/** 중개기가 준 오류 이름. 외부 연결의 목록에 없는 이름은 TOOL_FAILURE 로 본다(relay.md 4절 2번). */
export function relayErrorCode(code: unknown): string {
  return typeof code === 'string' && (LINK_ERROR_CODES as readonly string[]).includes(code) ? code : 'TOOL_FAILURE';
}

/** 중개기가 준 글. 화면에만 가고 500자까지다. */
function relayMessage(m: unknown): string | undefined {
  if (typeof m !== 'string' || m === '') return undefined;
  const chars = [...m];
  return chars.length > 500 ? `${chars.slice(0, 500).join('')}(cut)` : m;
}

/**
 * 중개기 프로세스를 띄우는 방법(rawdev 2026-12-09). 외부 연결의 것(defaultTransport)과 같고 stderr 만 받아 둔다. 받은 것은 Relays 가 데이터 폴더의
 * 파일에 적거나 읽어 버린다. 중개기 연결은 늘 표준 입출력이다.
 */
export const relayTransport: TransportFactory = (name, def, secrets, http) => (def.transport === 'stdio' ? stdioTransport(def, secrets, 'pipe') : defaultTransport(name, def, secrets, http));

export class Relays {
  readonly secrets: SecretStore;
  readonly approvals: RelayApprovalStore;
  readonly log: RelayLogStore;
  readonly timeoutMs: number;
  readonly startTimeoutMs: number;
  readonly idleMs: number;
  readonly responseLimitBytes: number;
  private readonly transports: TransportFactory;
  private readonly clock: () => number;
  private readonly sessions = new Map<string, Session>();
  private readonly starting = new Map<string, Promise<Session>>();
  /** 연결마다 지난 1시간의 호출 때(relay.md 4절 3번). 메모리에만 두므로 코어를 다시 켜면 0 부터다. */
  private readonly recent = new Map<string, number[]>();
  /**
   * (작업, 화면 인스턴스, 연결)마다 마지막으로 성공한 호출의 때(relay.md 2절 12번, rawdev 2026-12-09). 그 화면이 저장하는 relay 표시의 쓰기가
   * 커서 없이 되는지를 엔진이 이것으로 본다. 메모리에만 둔다.
   */
  private readonly succeeded = new Map<string, number>();
  /** 중개기의 stderr 를 적을 곳. 없으면 읽어 버린다. */
  readonly stderrLog: RelayStderrLog | null;
  /**
   * 그 작업의 사람 화면이 열려 있는가(relay.md 5절 2번). 서버가 사람 키의 알림 연결로 정한다. 엔진만 만들어 쓰는 곳(시험)은 늘 열린 것으로 본다.
   */
  screenOpen: (documentId: string) => boolean = () => true;

  constructor(
    readonly engine: Engine,
    options: RelaysOptions = {},
  ) {
    this.secrets = options.secrets ?? new MemorySecretStore();
    this.approvals = options.approvals ?? new MemoryRelayApprovals();
    this.log = options.log ?? new MemoryRelayLog();
    this.transports = options.transports ?? relayTransport;
    this.stderrLog = options.stderrLog ?? null;
    this.timeoutMs = options.timeoutMs ?? RELAY_CALL_TIMEOUT_MS;
    this.startTimeoutMs = options.startTimeoutMs ?? RELAY_START_TIMEOUT_MS;
    this.idleMs = options.idleMs ?? RELAY_IDLE_MS;
    this.responseLimitBytes = options.responseLimitBytes ?? RESPONSE_LIMIT_BYTES;
    this.clock = options.clock ?? Date.now;
    engine.relayCallSeen = (documentId, instance, connection) => this.callSeen(documentId, instance, connection);
  }

  /**
   * 그 작업의 그 화면 인스턴스가 RELAY_SEEN_MS 안에 그 연결을 불러 성공했는가(relay.md 2절 12번, rawdev 2026-12-09). 엔진이 relay 표시의 쓰기에서
   * 묻는다.
   */
  callSeen(documentId: string, instance: string, connection: string): boolean {
    const at = this.succeeded.get(seenKey(documentId, instance, connection));
    return at !== undefined && this.clock() - at <= RELAY_SEEN_MS;
  }

  // ---- 호스트가 부르는 것. 모두 사람 참여자의 키로만 된다 ----

  /**
   * 확인 창에 보일 것(relay.md 3절 2번). 프로세스가 없으면 띄워 describe 나 tools/list 를 읽는다. 바깥으로 데이터를 보내지 않고, 띠도 그리지
   * 않는다(호출한 화면이 없다). approval 은 지금의 허락이 이 모습 그대로인지다.
   */
  async view(ctx: RequestContext, req: { instance?: unknown; name?: unknown }): Promise<RelayView | RelayFail> {
    try {
      const target = await this.target(ctx, req);
      const session = await this.session(target.relay.connection);
      return this.viewOf(target, session);
    } catch (e) {
      return this.fail(e);
    }
  }

  /**
   * 사람이 확인 창에서 [연결] 을 눌렀다(relay.md 3절 2번). digest 는 그 창에 보인 서버 모습의 해시이고, 그 사이 바뀌었으면 거절해 다시 보이게 한다.
   * 일반 MCP 서버면 tools 에 사람이 고른 도구가 하나 이상 있어야 하고(4.1절 5번), manifest 에 밝힌 도구 가운데 서버에 있는 것만 받는다.
   */
  async approve(ctx: RequestContext, req: { instance?: unknown; name?: unknown; digest?: unknown; tools?: unknown }): Promise<{ ok: true; approval: RelayApproval } | RelayFail> {
    try {
      const target = await this.target(ctx, req);
      const session = await this.session(target.relay.connection);
      const digest = serverDigest(session.server, target.relay.actions);
      if (req.digest !== digest) {
        throw new AicError('INVALID_STATE', `The relay ${target.relay.connection} changed after the dialog was shown. Look at it again and approve again`, 'approval_changed', undefined, { connection: target.relay.connection });
      }
      let tools: string[] | undefined;
      if (session.server.kind === 'mcp') {
        if (!Array.isArray(req.tools) || req.tools.length === 0 || !req.tools.every((t) => typeof t === 'string')) {
          throw new AicError('INVALID_INPUT', 'For a general MCP server, pick at least one tool the plugin screen can use', 'tools_required');
        }
        const offered = new Set(session.server.tools.map((t) => t.name).filter((n) => target.relay.actions.includes(n)));
        const unknown = (req.tools as string[]).filter((t) => !offered.has(t));
        if (unknown.length) throw new AicError('INVALID_INPUT', `These tools are not in both the manifest and the server: ${unknown.join(', ')}`, 'tool_unknown', undefined, { tools: unknown });
        tools = [...new Set(req.tools as string[])].sort();
      }
      const approval: RelayApproval = {
        storage: target.storage,
        plugin: target.plugin.manifest.id,
        connection: target.relay.connection,
        kind: session.server.kind,
        server: digest,
        definition: definitionDigest(session.def),
        ...(tools ? { tools } : {}),
        at: new Date(this.clock()).toISOString(),
      };
      this.approvals.set(approval);
      this.engine.onNotice(ctx.documentId, 'relay', target.relay.connection);
      return { ok: true, approval };
    } catch (e) {
      return this.fail(e);
    }
  }

  /**
   * relayCall(relay.md 5절 2번). 사람의 화면만, 그 화면이 열려 있는 동안만 부른다. 허락이 없거나 바뀌었으면 approval_required 나 approval_changed 로
   * 거절해 호스트가 확인 창을 띄우게 한다. 부르는 것은 AIC 용 중개기면 manifest 와 describe 양쪽에 있는 action 이고, 일반 MCP 서버면 manifest 에
   * 있고 사람이 고른 도구다(5절 1번). 입력은 그 JSON Schema 로 먼저 검사한다. signal 이 끊기면(화면이 닫혀 요청이 끊김) 호출을 취소한다.
   */
  async call(ctx: RequestContext, req: RelayCallRequest, signal?: AbortSignal): Promise<RelayCallOk | RelayFail> {
    try {
      if (typeof req?.action !== 'string' || req.action === '') throw new AicError('INVALID_INPUT', 'action is the name of an action of the relay (a tool name for a general MCP server)');
      const target = await this.target(ctx, req);
      const action = req.action;
      if (!target.relay.actions.includes(action)) {
        throw new AicError('INVALID_INPUT', `${action} is not in relay.actions of ${target.name} in the manifest of ${target.plugin.manifest.id}. The core calls only actions the manifest declares`, 'action_not_declared', undefined, { action });
      }
      if (!this.screenOpen(ctx.documentId)) throw new AicError('INVALID_STATE', 'The person\'s screen of this work is not open. A relay is called only while the screen is open', 'screen_closed');
      let session = await this.session(target.relay.connection);
      if (session.stale) session = await this.refresh(session);
      const approval = this.approvals.get(target.storage, target.plugin.manifest.id, target.relay.connection);
      const digest = serverDigest(session.server, target.relay.actions);
      if (!approval) {
        throw new AicError('INVALID_STATE', `The person has not approved ${target.plugin.manifest.id} to use the relay ${target.relay.connection} in storage ${target.storage}. The host asks the person in its own dialog`, 'approval_required', undefined, { connection: target.relay.connection });
      }
      if (approval.server !== digest || approval.definition !== definitionDigest(session.def) || approval.kind !== session.server.kind) {
        throw new AicError('INVALID_STATE', `The relay ${target.relay.connection} changed after the person approved it (its tools, destinations or command). The host asks the person again`, 'approval_changed', undefined, { connection: target.relay.connection });
      }
      let schema: Record<string, unknown>;
      let direction: 'read' | 'send' | null = null;
      if (session.server.kind === 'relay') {
        const a = session.server.describe.actions.find((x) => x.name === action);
        if (!a) throw new AicError('INVALID_INPUT', `The relay ${target.relay.connection} does not have the action ${action} in its describe`, 'action_unknown', undefined, { action });
        schema = a.input;
        direction = a.direction;
      } else {
        if (!approval.tools?.includes(action)) throw new AicError('PERMISSION_DENIED', `The person did not pick the tool ${action} for this plugin`, 'tool_not_picked', undefined, { action });
        const t = session.server.tools.find((x) => x.name === action);
        if (!t) throw new AicError('INVALID_INPUT', `The server ${target.relay.connection} does not have the tool ${action}`, 'action_unknown', undefined, { action });
        schema = t.inputSchema;
      }
      // 입력을 빼면 빈 객체다. 입력이 없는 action 은 { type: "object" } 로 밝히면 된다
      const input = req.input === undefined ? {} : req.input;
      if (session.server.kind === 'mcp' && !isObject(input)) throw new AicError('INVALID_INPUT', 'input of a tool of a general MCP server must be an object', 'input_invalid');
      const check = this.validator(session, action, schema);
      const result = check(input);
      if (!result.valid) throw new AicError('INVALID_INPUT', `input does not match the input schema of ${action}: ${result.errorMessage ?? 'invalid'}`, 'input_invalid', undefined, { action, problem: result.errorMessage ?? null });
      return await this.send(ctx, target, session, action, direction, input, signal);
    } catch (e) {
      return this.fail(e);
    }
  }

  /** 화면 표시(relay.md 6절). 그 작업의 화면이 지금 프로세스에서 부른 중개기마다 한 줄이다. logCount 는 그 작업의 기록 줄 수(최대 RELAY_LOG_LINES)다. */
  async bar(ctx: RequestContext): Promise<{ ok: true; relays: RelayBarItem[]; logCount: number } | RelayFail> {
    try {
      await this.person(ctx);
      const titles = await this.instanceTitles(ctx.documentId);
      const relays: RelayBarItem[] = [];
      for (const s of this.sessions.values()) {
        const mine = s.users.get(ctx.documentId);
        if (!mine || s.closed) continue;
        const d = s.server.kind === 'relay' ? s.server.describe : null;
        relays.push({
          connection: s.connection,
          kind: s.server.kind,
          title: d ? d.name : (s.def.title ?? s.connection),
          maker: d ? d.maker : null,
          destinations: d ? d.destinations : null,
          command: d ? null : commandLine(s.def),
          screens: [...mine].map(([instance, plugin]) => ({ instance, title: titles.get(instance) ?? instance, plugin })),
          calling: [...s.calls.values()].filter((c) => c.documentId === ctx.documentId).length,
          startedAt: s.startedAt,
        });
      }
      return { ok: true, relays, logCount: Math.min(this.log.count(ctx.documentId), RELAY_LOG_LINES) };
    } catch (e) {
      return this.fail(e);
    }
  }

  /** 그 작업의 호출 기록(relay.md 7절 3번). 사람만 읽는다. 내용은 기록에 없다. */
  async logLines(ctx: RequestContext, limit = RELAY_LOG_LINES): Promise<{ ok: true; lines: RelayLogLine[] } | RelayFail> {
    try {
      await this.person(ctx);
      return { ok: true, lines: this.log.read({ document: ctx.documentId, limit: Math.max(1, Math.min(limit, RELAY_LOG_LINES)) }) };
    } catch (e) {
      return this.fail(e);
    }
  }

  /**
   * [끊기](relay.md 6절 4번). 그 연결의 진행 중인 호출을 모두 취소하고 프로세스를 끝낸다. 그리고 이 작업의 저장소에서 그 연결을 쓰는 플러그인의
   * 허락을 지워, 사람이 확인 창에서 다시 허락할 때까지 그 조합을 막는다. revoked 는 허락을 지운 플러그인이다.
   */
  async disconnect(ctx: RequestContext, req: { connection?: unknown }): Promise<{ ok: true; connection: string; revoked: string[] } | RelayFail> {
    try {
      await this.person(ctx);
      if (typeof req?.connection !== 'string' || req.connection === '') throw new AicError('INVALID_INPUT', 'connection is the name of the relay connection to disconnect');
      const connection = req.connection;
      const storage = this.storageOf(ctx.documentId);
      const plugins = new Set<string>();
      for (const users of this.sessions.get(connection)?.users.values() ?? []) for (const p of users.values()) plugins.add(p);
      // 이 연결을 manifest 에 밝힌 플러그인도 모두 막는다. 다른 작업에서 부른 플러그인이 같은 저장소에 있어도 다시 묻게 한다
      for (const p of this.engine.availablePlugins()) {
        const loaded = this.engine.loadedPlugin(p.package);
        if ((loaded?.manifest.requires?.external ?? []).some((t) => t.kind === 'relay' && t.relay?.connection === connection)) plugins.add(p.package);
      }
      const revoked: string[] = [];
      for (const p of plugins) if (this.approvals.remove(storage, p, connection) > 0) revoked.push(p);
      await this.stop(connection, 'disconnect', [ctx.documentId]);
      return { ok: true, connection, revoked: revoked.sort() };
    } catch (e) {
      return this.fail(e);
    }
  }

  /** 저장소를 목록에서 뺐거나 그 데이터베이스가 바뀌었다. 그 저장소의 허락을 모두 지운다. 같은 이름으로 다시 더한 저장소가 옛 허락을 이어받지 않게 한다. */
  forgetStorage(storage: string): number {
    return this.approvals.remove(storage);
  }

  /** 코어를 끈다. 모든 호출을 취소하고 모든 프로세스를 끝낸다. */
  async close(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((c) => this.stop(c, 'closed')));
    for (const p of this.starting.values()) await p.then((s) => this.stopSession(s, 'closed')).catch(() => undefined);
  }

  /** 지금 띄운 프로세스의 연결 이름. 시험과 점검이 쓴다. */
  running(): string[] {
    return [...this.sessions.keys()];
  }

  // ---- 안쪽 ----

  /** 사람 참여자인가. 아니면 person_only 로 거절한다. */
  private async person(ctx: RequestContext): Promise<void> {
    await this.engine.storage.transaction(ctx.documentId, async (tx) => {
      if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
      if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
      if ((await tx.participant(ctx.participant))?.kind !== 'human') throw new AicError('PERMISSION_DENIED', PERSON_ONLY, 'person_only');
    });
  }

  /** 그 작업이 있는 저장소의 이름. 허락은 이 저장소의 것이다. 저장소를 알 수 없는 작업은 다른 저장소의 허락으로 넘어가지 않도록 거절한다. */
  private storageOf(documentId: string): string {
    const storage = this.engine.storageOf(documentId);
    if (storage !== undefined) return storage;
    if (hasStoragePrefix(documentId)) throw new AicError('TARGET_NOT_FOUND', `The storage of work ${documentId} is not open, so its relays are not used`);
    return this.engine.defaultStorage();
  }

  /**
   * 부른 화면과 그 manifest 의 중개기 항목. 화면은 지금 작업의 활성 플러그인 인스턴스여야 하고, 코어에 올린 그 패키지의 manifest 에서 kind relay 인
   * name 을 찾는다. 다른 플러그인의 manifest 나 다른 연결 이름은 고를 수 없다(relay.md 5절 1번). 알림으로 막은 플러그인은 부르지 않는다.
   */
  private async target(ctx: RequestContext, req: { instance?: unknown; name?: unknown }): Promise<RelayTarget> {
    if (typeof req?.instance !== 'string' || req.instance === '') throw new AicError('INVALID_INPUT', 'instance is the plugin screen instance that calls');
    if (typeof req.name !== 'string' || req.name === '') throw new AicError('INVALID_INPUT', 'name is the name of a relay entry in requires.external of the plugin manifest');
    const instance = req.instance;
    const name = req.name;
    const content = await this.engine.storage.transaction(ctx.documentId, async (tx) => {
      if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
      if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
      if ((await tx.participant(ctx.participant))?.kind !== 'human') throw new AicError('PERMISSION_DENIED', PERSON_ONLY, 'person_only');
      const rec = await this.engine.instanceRecord(tx, instance);
      if (!rec || rec.owner !== null) throw new AicError('TARGET_NOT_FOUND', `Instance ${instance} is not in this work`);
      return rec.content as InstanceContent;
    });
    if (content.package === LINK_PACKAGE) throw new AicError('INVALID_INPUT', `${instance} is an external connection screen, not a plugin screen`, 'no_relay');
    if (!content.active || content.movedTo) throw inactiveInstance(instance);
    const plugin = this.engine.loadedPlugin(content.package);
    if (!plugin) throw new AicError('TARGET_NOT_FOUND', `Plugin ${content.package} is not in the core`);
    this.engine.checkNotBlocked(plugin);
    const entry = (plugin.manifest.requires?.external ?? []).find((t) => t.kind === 'relay' && t.name === name && t.relay);
    if (!entry?.relay) throw new AicError('INVALID_INPUT', `The manifest of ${plugin.manifest.id} has no relay entry named ${name} in requires.external`, 'no_relay', undefined, { name });
    return { plugin, instance, name, relay: entry.relay, storage: this.storageOf(ctx.documentId) };
  }

  /** 연결 정의와 인증 정보. 중개기 연결(relay: true 인 표준 입출력)만 받는다. 파일을 읽으므로 저장 작업 밖에서만 부른다. */
  private definition(connection: string): { def: StdioConnectionDef; secrets: ConnectionSecrets | null } {
    let defs;
    try {
      defs = this.engine.connections.all();
    } catch (e) {
      throw new AicError('INVALID_STATE', `Could not read the connection definition file: ${(e as Error).message}`, 'connections_invalid');
    }
    const def = defs.get(connection);
    if (!def) {
      throw new AicError('TARGET_NOT_FOUND', `This computer has no connection ${connection}. The person installs the relay and writes it in connections.json as a stdio connection with "relay": true`, 'relay_undefined', undefined, { connection });
    }
    if (!isRelayConnection(def)) {
      throw new AicError('INVALID_STATE', `Connection ${connection} is not marked as a relay. Only a stdio connection the person marked with "relay": true in connections.json can be called by a plugin screen`, 'not_relay', undefined, { connection });
    }
    let secrets: ConnectionSecrets | null;
    try {
      secrets = this.secrets.get(connection);
    } catch (e) {
      throw new AicError('INVALID_STATE', `Could not read the credentials file: ${(e as Error).message}`, 'connections_invalid');
    }
    return { def, secrets };
  }

  /**
   * 그 연결의 프로세스(relay.md 3절 3번). 없으면 띄운다. 실행 명령이나 인증 정보가 바뀌었으면 옛 프로세스를 끝내고 새로 띄운다. 띄우는 중인
   * 것이 있으면 그것을 기다린다.
   */
  private async session(connection: string): Promise<Session> {
    const { def, secrets } = this.definition(connection);
    const key = sessionKey(def, secrets);
    const cur = this.sessions.get(connection);
    if (cur && !cur.closed && cur.key === key) return cur;
    if (cur) await this.stop(connection, 'closed');
    const pending = this.starting.get(connection);
    if (pending) {
      const s = await pending;
      if (s.key === key && !s.closed) return s;
    }
    const p = this.start(connection, def, secrets, key);
    this.starting.set(connection, p);
    try {
      const s = await p;
      this.sessions.set(connection, s);
      this.armIdle(s);
      return s;
    } finally {
      if (this.starting.get(connection) === p) this.starting.delete(connection);
    }
  }

  /** 프로세스를 띄우고 tools/list 를 읽어 AIC 용 중개기인지 가른다(relay.md 4.1절 1번). 중개기면 describe 를 읽는다. */
  private async start(connection: string, def: StdioConnectionDef, secrets: ConnectionSecrets | null, key: string): Promise<Session> {
    const hidden = secretValuesOf(secrets);
    const client = new Client({ name: 'aic-relay', version: '0.1.0' });
    const session = { connection, key, def, secrets, client, calls: new Map(), users: new Map(), stale: false, overflowed: false, closed: false, idle: null, validators: new Map(), ajv: new AjvJsonSchemaValidator(), exit: null } as unknown as Session;
    client.onerror = (e) => {
      if (stdioOverflow(e)) session.overflowed = true;
    };
    client.onclose = () => this.ended(session);
    // 서버가 도구 목록이 바뀌었다고 알리면 다음 호출 전에 다시 읽는다. 바뀌었으면 허락의 해시가 달라져 다시 묻는다(4.1절 3번)
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      session.stale = true;
    });
    try {
      const transport = await this.transports(connection, def, secrets);
      // stderr 는 프로세스를 띄우기 전에 붙인다. 띄우다 죽은 중개기의 글도 남기기 위해서다(rawdev 2026-12-09)
      const stdio = transport instanceof StdioClientTransport ? transport : null;
      if (stdio) this.keepStderr(session, stdio);
      // connect 는 첫 await 앞에서 프로세스를 띄우므로, 기다리기 전에 끝나는 것을 지켜본다
      const connecting = client.connect(transport, { timeout: this.startTimeoutMs });
      if (stdio) this.watchExit(session, stdio);
      await connecting;
      session.server = await this.readServer(client);
    } catch (e) {
      session.closed = true;
      await client.close().catch(() => undefined);
      if (e instanceof AicError) throw e;
      // 프로세스의 글에 비밀값이 섞일 수 있어 지운다
      throw new AicError('INVALID_STATE', `Could not start the relay ${connection}: ${redactText((e as Error).message ?? String(e), hidden)}`, 'relay_unreachable', undefined, { connection });
    }
    session.startedAt = new Date(this.clock()).toISOString();
    return session;
  }

  /** tools/list 를 쪽마다 읽고, describe 가 있으면 AIC 용 중개기로 읽는다. 틀린 답은 까닭과 함께 거절한다. */
  private async readServer(client: Client): Promise<RelayServer> {
    const tools: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
      const r = (await client.request({ method: 'tools/list', params: cursor ? { cursor } : {} }, RAW, { timeout: this.startTimeoutMs })) as { tools?: unknown; nextCursor?: unknown };
      if (!Array.isArray(r?.tools)) throw new AicError('INVALID_STATE', 'The relay answered tools/list without a list of tools', 'relay_invalid');
      tools.push(...r.tools);
      if (tools.length > MAX_TOOLS) throw new AicError('INVALID_STATE', `The relay has more than ${MAX_TOOLS} tools`, 'relay_invalid');
      cursor = typeof r.nextCursor === 'string' && r.nextCursor !== '' ? r.nextCursor : undefined;
      if (!cursor) break;
    }
    if (tools.some((t) => isObject(t) && t.name === RELAY_DESCRIBE_TOOL)) {
      const r = await client.request({ method: 'tools/call', params: { name: RELAY_DESCRIBE_TOOL, arguments: { protocols: [...RELAY_PROTOCOLS] } } }, RAW, { timeout: this.startTimeoutMs });
      const { isError, value } = relayPayload(r);
      if (isError) throw new AicError('INVALID_STATE', `The relay answered ${RELAY_DESCRIBE_TOOL} with an error`, 'relay_invalid');
      try {
        return { kind: 'relay', describe: parseDescribe(value) };
      } catch (e) {
        throw new AicError('INVALID_STATE', (e as Error).message, 'relay_invalid');
      }
    }
    return { kind: 'mcp', tools: tools.map(generalTool).filter((t): t is RelayGeneralTool => t !== null) };
  }

  /** 서버가 도구 목록이 바뀌었다고 알렸다. 다시 읽는다. 읽지 못하면 프로세스를 끝내고 거절한다. */
  private async refresh(session: Session): Promise<Session> {
    session.stale = false;
    try {
      session.server = await this.readServer(session.client);
      session.validators.clear();
      session.ajv = new AjvJsonSchemaValidator();
      return session;
    } catch (e) {
      await this.stop(session.connection, 'closed');
      throw e instanceof AicError ? e : new AicError('INVALID_STATE', `Could not read the relay ${session.connection} again`, 'relay_unreachable');
    }
  }

  /** 확인 창의 모양. */
  private viewOf(target: RelayTarget, session: Session): RelayView {
    const declared = target.relay.actions;
    const approval = this.approvals.get(target.storage, target.plugin.manifest.id, target.relay.connection);
    const digest = serverDigest(session.server, declared);
    const state: RelayView['approval'] = !approval ? 'none' : approval.server === digest && approval.definition === definitionDigest(session.def) && approval.kind === session.server.kind ? 'approved' : 'changed';
    const plugin: RelayPluginView = { id: target.plugin.manifest.id, title: target.plugin.manifest.title ?? target.plugin.manifest.id, version: target.plugin.manifest.version, maker: this.engine.pluginMaker(target.plugin) };
    const base = {
      ok: true as const,
      plugin,
      name: target.name,
      connection: target.relay.connection,
      title: session.def.title ?? target.relay.connection,
      command: commandLine(session.def),
      cwd: session.def.cwd ?? null,
      storage: target.storage,
      approval: state,
      digest,
    };
    if (session.server.kind === 'relay') {
      const d = session.server.describe;
      const actions = d.actions.filter((a) => declared.includes(a.name)).map((a) => ({ name: a.name, title: a.title, direction: a.direction }));
      return { ...base, server: { kind: 'relay', protocol: d.protocol, name: d.name, version: d.version, maker: d.maker, destinations: d.destinations, actions, missing: declared.filter((n) => !d.actions.some((a) => a.name === n)) } };
    }
    const picked = new Set(state === 'approved' ? (approval?.tools ?? []) : []);
    const tools = session.server.tools.filter((t) => declared.includes(t.name)).map((t) => ({ ...t, picked: picked.has(t.name) }));
    return { ...base, server: { kind: 'mcp', tools, missing: declared.filter((n) => !(session.server as { tools: RelayGeneralTool[] }).tools.some((t) => t.name === n)) } };
  }

  /** action 의 입력 검사기. 프로세스마다 한 번만 만든다. 입력 모양이 JSON Schema 로 읽히지 않으면 그 action 을 부르지 않는다. */
  private validator(session: Session, action: string, schema: Record<string, unknown>) {
    let v = session.validators.get(action);
    if (!v) {
      try {
        const check = session.ajv.getValidator(schema as never);
        v = (input: unknown) => {
          const r = check(input);
          return { valid: r.valid, ...(r.errorMessage ? { errorMessage: r.errorMessage } : {}) };
        };
      } catch (e) {
        throw new AicError('INVALID_STATE', `The input schema of ${action} cannot be read as JSON Schema: ${(e as Error).message}`, 'input_schema_invalid', undefined, { action });
      }
      session.validators.set(action, v);
    }
    return v;
  }

  /**
   * 호출 하나(relay.md 4절 2번, 4.1절 2번). 시간당 한도를 먼저 보고, 넘으면 보내지 않고 RATE_LIMITED 로 끝낸다. AIC 용 중개기는 aic_relay_call 에
   * 새 requestId 와 함께, 일반 MCP 서버는 그 도구를 tools/call 로 부른다. 60초가 넘거나 사람이 끊거나 화면이 닫히면 MCP 의 취소 알림을 보낸다.
   * 응답이 4MB 를 넘으면 TOO_LARGE 다. 끝나면 기록 한 줄을 남긴다.
   */
  private async send(ctx: RequestContext, target: RelayTarget, session: Session, action: string, direction: 'read' | 'send' | null, input: unknown, signal?: AbortSignal): Promise<RelayCallOk> {
    const connection = session.connection;
    const relay = session.server.kind === 'relay';
    const requestId = randomUUID();
    const args = relay ? { requestId, action, input } : (input as Record<string, unknown>);
    const request = canonicalJson(args);
    const started = this.clock();
    const line = (over: Partial<RelayLogLine>): RelayLogLine => ({
      at: new Date(started).toISOString(),
      document: ctx.documentId,
      instance: target.instance,
      plugin: target.plugin.manifest.id,
      pluginVersion: target.plugin.manifest.version,
      connection,
      kind: session.server.kind,
      action,
      direction,
      destinations: session.server.kind === 'relay' ? session.server.describe.destinations.map((d) => (d.host ? `${d.name} (${d.host})` : d.name)) : null,
      sent: true,
      sentBytes: bytes(request),
      receivedBytes: 0,
      requestSha256: sha256(request),
      responseSha256: null,
      result: 'ok',
      ms: Math.max(0, this.clock() - started),
      ...over,
    });
    // 시간당 호출 한도(relay.md 4절 3번). 보내지 않은 것도 기록에 남긴다
    const limit = relayCallLimit(session.def);
    const times = (this.recent.get(connection) ?? []).filter((t) => t > started - HOUR_MS);
    this.recent.set(connection, times);
    if (times.length >= limit) {
      const retryAfter = limit === 0 ? 3600 : Math.max(1, Math.ceil((times[0] + HOUR_MS - started) / 1000));
      this.log.append(line({ sent: false, sentBytes: 0, result: 'error', error: 'RATE_LIMITED' }));
      throw new RelayCallError('RATE_LIMITED', `The relay ${connection} was called ${times.length} times in the last hour, the limit of this connection (${limit}). Try again after ${retryAfter} seconds`, 'relay_rate_limited', {
        retryAfter,
        details: { limit, calls: times.length },
      });
    }
    times.push(started);
    const live: LiveCall = { id: requestId, documentId: ctx.documentId, instance: target.instance, abort: new AbortController(), cancelled: null };
    const onAbort = () => {
      if (!live.cancelled) live.cancelled = 'screen';
      live.abort.abort('cancelled');
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    session.calls.set(requestId, live);
    this.disarmIdle(session);
    const users = session.users.get(ctx.documentId) ?? new Map<RecordId, string>();
    users.set(target.instance, target.plugin.manifest.id);
    session.users.set(ctx.documentId, users);
    this.notify(session);
    try {
      let raw: unknown;
      try {
        if (live.abort.signal.aborted) throw new McpError(ErrorCode.RequestTimeout, 'cancelled');
        raw = await session.client.request({ method: 'tools/call', params: { name: relay ? RELAY_CALL_TOOL : action, arguments: args } }, RAW, { timeout: this.timeoutMs, signal: live.abort.signal });
      } catch (e) {
        // 취소와 시간 한도 모두 SDK 가 취소 알림을 보내고 같은 오류로 끝낸다. 누가 멈췄는지는 이쪽의 표시로 가른다
        if (live.cancelled) {
          this.log.append(line({ result: 'cancelled', ms: this.clock() - started }));
          throw new RelayCallError('CANCELLED', live.cancelled === 'disconnect' ? 'The person pressed [Disconnect], so the call was cancelled' : 'The call was cancelled because the screen closed', 'relay_cancelled');
        }
        if (session.overflowed) {
          this.log.append(line({ result: 'error', error: 'TOO_LARGE', ms: this.clock() - started }));
          throw new RelayCallError('TOO_LARGE', `The response of the relay went over the size limit of ${this.responseLimitBytes} bytes, so the core stopped reading it and ended the relay process`, 'response_too_large');
        }
        if (e instanceof McpError && e.code === ErrorCode.RequestTimeout) {
          this.log.append(line({ result: 'timeout', ms: this.clock() - started }));
          throw new RelayCallError('TIMEOUT', `The relay did not answer within ${this.timeoutMs}ms. The core sent a cancellation to the relay`, 'relay_timeout');
        }
        const closed = e instanceof McpError && e.code === ErrorCode.ConnectionClosed;
        this.log.append(line({ result: 'error', error: 'TOOL_FAILURE', ms: this.clock() - started }));
        if (closed) {
          // 끝난 까닭을 사람이 찾을 수 있게 stderr 를 적은 파일 이름과 종료 코드를 싣는다. stderr 의 글은 싣지 않는다(relay.md 13절 15번, rawdev 2026-12-09)
          const note = this.closedNote(session);
          throw new RelayCallError('TOOL_FAILURE', note.text, 'relay_closed', { details: note.details });
        }
        // 프로토콜 오류의 글은 중개기가 쓴 것이라 화면에만 간다
        throw new RelayCallError('TOOL_FAILURE', `The relay ${connection} answered with an error of the MCP protocol`, 'relay_protocol_error', {
          message: relayMessage(redactText((e as Error).message ?? '', secretValuesOf(session.secrets))),
        });
      }
      const response = canonicalJson(raw ?? null);
      const received = bytes(response);
      const done = (over: Partial<RelayLogLine>) => this.log.append(line({ receivedBytes: received, responseSha256: sha256(response), ms: this.clock() - started, ...over }));
      // 성공한 호출은 화면 인스턴스와 함께 적어 둔다. 그 화면이 이 결과를 relay 표시로 저장하면 커서 없이 된다(relay.md 2절 12번, rawdev 2026-12-09)
      const succeeded = () => {
        done({ result: 'ok' });
        this.noteSuccess(ctx.documentId, target.instance, connection);
      };
      if (received > this.responseLimitBytes) {
        done({ result: 'error', error: 'TOO_LARGE' });
        throw new RelayCallError('TOO_LARGE', `The response of the relay is ${received} bytes, over the size limit of ${this.responseLimitBytes} bytes`, 'response_too_large', { details: { limit: this.responseLimitBytes, bytes: received } });
      }
      if (relay) {
        const { isError, value } = relayPayload(raw);
        if (isObject(value) && value.ok === true) {
          if (isError) {
            done({ result: 'error', error: 'TOOL_FAILURE' });
            throw new RelayCallError('TOOL_FAILURE', 'The relay answered ok together with isError', 'relay_invalid');
          }
          succeeded();
          return { ok: true, data: value.data ?? null };
        }
        if (isObject(value) && value.ok === false) {
          const err = isObject(value.error) ? value.error : { code: value.error };
          const code = relayErrorCode(err.code);
          done({ result: 'error', error: code });
          const retryAfter = typeof err.retryAfter === 'number' && Number.isFinite(err.retryAfter) && err.retryAfter >= 0 ? err.retryAfter : undefined;
          throw new RelayCallError(code, `The relay ${connection} answered ${code}`, 'relay_error', { message: relayMessage(err.message), ...(retryAfter !== undefined ? { retryAfter } : {}) });
        }
        done({ result: 'error', error: 'TOOL_FAILURE' });
        throw new RelayCallError('TOOL_FAILURE', `The relay ${connection} answered ${RELAY_CALL_TOOL} in the wrong shape. The answer must be { ok: true, data } or { ok: false, error }`, 'relay_invalid');
      }
      const v = resultValue(raw);
      if (v.isError) {
        done({ result: 'error', error: 'TOOL_FAILURE' });
        throw new RelayCallError('TOOL_FAILURE', `The tool ${action} of ${connection} answered with an error`, 'relay_error', { message: relayMessage(v.text) });
      }
      succeeded();
      return { ok: true, data: v.structured !== undefined ? v.structured : v.text };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      session.calls.delete(requestId);
      if (!session.closed) this.armIdle(session);
      this.notify(session);
    }
  }

  /** 성공한 호출을 적는다. RELAY_SEEN_MS 가 지난 것은 함께 지운다. */
  private noteSuccess(documentId: string, instance: string, connection: string): void {
    const now = this.clock();
    for (const [k, at] of this.succeeded) if (now - at > RELAY_SEEN_MS) this.succeeded.delete(k);
    this.succeeded.set(seenKey(documentId, instance, connection), now);
  }

  /** 그 세션의 stderr 기록 파일에 덧붙인다. 비밀값을 지운다. 파일을 쓰지 못해도 중개기는 그대로 부른다. */
  private stderrWrite(session: Session, text: string): void {
    try {
      this.stderrLog?.append(session.connection, text, secretValuesOf(session.secrets));
    } catch {
      // 기록 파일을 쓰지 못한 것은 호출의 결과를 바꾸지 않는다
    }
  }

  /**
   * 중개기 프로세스의 stderr 를 읽는다(relay.md 13절 15번, rawdev 2026-12-09). 적을 곳이 있으면 줄 단위로 덧붙인다. 없으면 읽어 버린다. 읽지
   * 않으면 프로세스가 stderr 에 쓰다 멈춘다.
   */
  private keepStderr(session: Session, transport: StdioClientTransport): void {
    const err = transport.stderr as Readable | null;
    if (!err) return;
    if (!this.stderrLog) {
      err.resume();
      return;
    }
    let pending = '';
    err.setEncoding('utf8');
    err.on('data', (chunk: string) => {
      pending += chunk;
      const cut = pending.lastIndexOf('\n');
      if (cut >= 0) {
        this.stderrWrite(session, pending.slice(0, cut + 1));
        pending = pending.slice(cut + 1);
      }
      if (pending.length > STDERR_PENDING_CHARS) {
        this.stderrWrite(session, pending);
        pending = '';
      }
    });
    err.on('end', () => {
      if (pending) this.stderrWrite(session, pending);
      pending = '';
    });
  }

  /**
   * 프로세스가 끝나면 끝난 모양을 세션에 두고 기록에 한 줄을 적는다(rawdev 2026-12-09). 끝난 모양은 SDK 의 전송이 감춘 프로세스(_process)에서
   * 읽는다. SDK 가 바꾸어 읽지 못하면 종료 코드 없이 알린다. exit 는 연결 닫힘(close)보다 먼저 오므로 호출의 거절이 종료 코드를 싣는다.
   */
  private watchExit(session: Session, transport: StdioClientTransport): void {
    const child = (transport as unknown as { _process?: ChildProcess })._process;
    if (typeof child?.once !== 'function') return;
    child.once('exit', (code, signal) => {
      session.exit = { code: typeof code === 'number' ? code : null, signal: signal ?? null };
      // 코어가 끝낸 것(쉬는 시간, [끊기], 코어 끄기)이면 closed 가 먼저 켜져 있다. 스스로 끝난 것과 가른다
      const who = session.closed ? 'AIC ended the relay process' : 'The relay process ended';
      this.stderrWrite(session, `[aic] ${who}${typeof code === 'number' ? ` with exit code ${code}` : signal ? ` by signal ${signal}` : ''}.`);
    });
  }

  /** 프로세스가 끝났을 때 화면에 줄 곳(파일 이름)과 종료 코드. 글 자체는 주지 않는다(rawdev 2026-12-09). */
  private closedNote(session: Session): { text: string; details: { connection: string; log?: string; exitCode?: number } } {
    const name = this.stderrLog?.name(session.connection);
    const code = session.exit?.code;
    const exit = typeof code === 'number' ? ` with exit code ${code}` : '';
    return {
      text: `The relay process ${session.connection} ended${exit} before it answered${name ? `. Its error output is in ${name} in the AIC data folder` : ''}`,
      details: { connection: session.connection, ...(name ? { log: name } : {}), ...(typeof code === 'number' ? { exitCode: code } : {}) },
    };
  }

  /** 쓰지 않는 동안 끝내는 시계(relay.md 3절 3번). 진행 중인 호출이 있으면 걸지 않는다. */
  private armIdle(session: Session): void {
    this.disarmIdle(session);
    if (session.calls.size > 0 || session.closed) return;
    session.idle = setTimeout(() => void this.stop(session.connection, 'closed'), this.idleMs);
    session.idle.unref?.();
  }

  private disarmIdle(session: Session): void {
    if (session.idle) clearTimeout(session.idle);
    session.idle = null;
  }

  /**
   * 프로세스를 끝낸다. 진행 중인 호출은 그 까닭으로 취소하고(MCP 의 취소 알림을 보낸다) 프로세스를 닫는다. 그 프로세스를 부른 작업과 more 에 relay
   * 알림을 보낸다.
   */
  private async stop(connection: string, why: 'disconnect' | 'closed', more: string[] = []): Promise<void> {
    const session = this.sessions.get(connection);
    if (!session) {
      for (const doc of more) this.engine.onNotice(doc, 'relay', connection);
      return;
    }
    await this.stopSession(session, why, more);
  }

  private async stopSession(session: Session, why: 'disconnect' | 'closed', more: string[] = []): Promise<void> {
    const docs = new Set([...session.users.keys(), ...more]);
    for (const c of session.calls.values()) {
      if (!c.cancelled) c.cancelled = why;
      c.abort.abort('cancelled');
    }
    session.closed = true;
    this.disarmIdle(session);
    if (this.sessions.get(session.connection) === session) this.sessions.delete(session.connection);
    session.users.clear();
    await session.client.close().catch(() => undefined);
    for (const doc of docs) this.engine.onNotice(doc, 'relay', session.connection);
  }

  /** 프로세스가 스스로 끝났다(죽음, 4MB 넘는 줄로 닫힘). 띠를 지우도록 알린다. 진행 중인 호출은 SDK 가 연결 닫힘으로 끝낸다. */
  private ended(session: Session): void {
    if (session.closed) return;
    session.closed = true;
    this.disarmIdle(session);
    if (this.sessions.get(session.connection) === session) this.sessions.delete(session.connection);
    const docs = [...session.users.keys()];
    session.users.clear();
    for (const doc of docs) this.engine.onNotice(doc, 'relay', session.connection);
  }

  private notify(session: Session): void {
    for (const doc of session.users.keys()) this.engine.onNotice(doc, 'relay', session.connection);
  }

  /** 그 작업의 인스턴스 이름. 띠에 보인다. 이름을 붙이지 않은 화면은 화면 목록과 같이 플러그인의 이름이다. */
  private async instanceTitles(documentId: string): Promise<Map<RecordId, string>> {
    return this.engine.storage.transaction(documentId, async (tx) => new Map((await this.engine.instanceInfos(tx)).map((i) => [i.id, i.title])));
  }

  /** 거절을 화면에 주는 모양으로. 코어의 거절은 AicError, 중개기 쪽의 결과는 RelayCallError 다. 그 밖의 것은 던진다. */
  private fail(e: unknown): RelayFail {
    if (e instanceof RelayCallError) {
      return {
        ok: false,
        error: e.code,
        reason: e.reason,
        summary: e.message,
        ...(e.extra.message !== undefined ? { message: e.extra.message } : {}),
        ...(e.extra.retryAfter !== undefined ? { retryAfter: e.extra.retryAfter } : {}),
        ...(e.extra.details !== undefined ? { details: e.extra.details } : {}),
      };
    }
    if (e instanceof AicError) return { ok: false, error: e.code, ...(e.reason ? { reason: e.reason } : {}), summary: e.message, ...(e.details !== undefined ? { details: e.details } : {}) };
    throw e;
  }
}
