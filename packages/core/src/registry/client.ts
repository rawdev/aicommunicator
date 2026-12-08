// 등록 사이트의 API 를 부르는 쪽(036 5.2절, aic-registry 저장소의 API.md). 코어가 사이트에 보내는 것은 찾는 글과 받을 플러그인의
// id 뿐이다(036 8절). 작업 내용, 코어의 키, 설치된 플러그인의 목록은 보내지 않는다. 상태 올리기(14절)는 사람이 명령으로만 한다. 사람이 사용
// 통계를 켠 동안에는 묶음 받기에 X-AIC-Client 머리글(aic 버전, 운영체제, AI 앱 이름, 받는 까닭)을 더한다(usage-stats.ts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Manifest, PluginExample, PluginRequires, StateEntry } from '../../../manifest/src/index.ts';
import { ownerOnly } from '../data-folder.ts';

/** 사이트 주소를 정하지 않았을 때 쓰는 주소. 공개 플러그인 등록 사이트다(rawdev 2026-11-18, 036 13절). 시험용 사이트는 --registry 나 AIC_REGISTRY 로 준다. */
export const DEFAULT_REGISTRY_URL = 'https://aic.aiakiv.net';

export interface PluginSummary {
  id: string;
  owner: string;
  title: string;
  version: string;
  about?: string;
  examples: PluginExample[];
  requires: Partial<PluginRequires>;
  license?: string;
  protocol?: string;
  publishedAt: string;
  deprecated: { reason: string; at: string } | null;
}

export interface VersionInfo {
  id: string;
  version: string;
  /** 내려진 버전이면 null. */
  manifest: Manifest | null;
  file: string;
  sha256: string;
  size: number;
  publishedAt: string;
  readme: string | null;
  deprecated: { reason: string; at: string } | null;
  removed: { reason: string; at: string } | null;
}

export interface PluginDetail {
  id: string;
  owner: string;
  createdAt: string;
  latest: string | null;
  /** 높은 버전부터. */
  versions: VersionInfo[];
  /** 올린 계정이 스스로 쓴 소개. 사이트가 아직 싣지 않으면 없다. 믿지 않는 입력이라 publisher.ts 의 publisherOf 로만 읽는다. */
  publisher?: unknown;
}

export interface RegistryStateView {
  id: string;
  plugins: Array<StateEntry & { file: string; removed: { reason: string; at: string } | null }>;
}

/** 사이트가 답한 오류. code 는 API.md 1절의 코드이고, 사이트에 닿지 않으면 unreachable 이다. */
export class RegistryError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 0) {
    super(message);
    this.name = 'RegistryError';
    this.code = code;
    this.status = status;
  }
}

export interface RegistryOptions {
  url: string;
  key?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class RegistryClient {
  readonly url: string;
  readonly key: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(o: RegistryOptions) {
    this.url = o.url.replace(/\/+$/, '');
    this.key = o.key;
    this.fetchImpl = o.fetch ?? fetch;
    this.timeoutMs = o.timeoutMs ?? 30_000;
  }

  private async request(method: string, p: string, body?: { json?: unknown; bytes?: Buffer }, auth = false, extra: Record<string, string> = {}): Promise<Response> {
    const headers: Record<string, string> = { accept: 'application/json', ...extra };
    if (auth) {
      if (!this.key) throw new RegistryError('unauthorized', `There is no key for ${this.url}. Get one with aic login`);
      headers.authorization = `Bearer ${this.key}`;
    }
    let payload: BodyInit | undefined;
    if (body?.json !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body.json);
    } else if (body?.bytes) {
      headers['content-type'] = 'application/gzip';
      payload = new Uint8Array(body.bytes);
    }
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.url}${p}`, { method, headers, body: payload, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) {
      throw new RegistryError('unreachable', `Could not reach registry site ${this.url} (${(e as Error).message})`);
    }
    if (res.ok) return res;
    let code = 'http_error';
    let message = `The registry site answered with ${res.status}`;
    try {
      const err = ((await res.json()) as { error?: { code?: string; message?: string } }).error;
      if (err?.code) code = err.code;
      if (err?.message) message = err.message;
    } catch {
      // 오류 모양이 아니면 상태 번호만 알린다
    }
    throw new RegistryError(code, message, res.status);
  }

  private async json<T>(method: string, p: string, body?: { json?: unknown; bytes?: Buffer }, auth = false): Promise<T> {
    return (await (await this.request(method, p, body, auth)).json()) as T;
  }

  search(q: string, page = 1): Promise<{ page: number; pageSize: number; total: number; plugins: PluginSummary[] }> {
    return this.json('GET', `/api/plugins?q=${encodeURIComponent(q)}&page=${page}`);
  }

  plugin(id: string): Promise<PluginDetail> {
    return this.json('GET', `/api/plugins/${encodeURIComponent(id)}`);
  }

  version(id: string, version: string): Promise<VersionInfo> {
    return this.json('GET', `/api/plugins/${encodeURIComponent(id)}/${encodeURIComponent(version)}`);
  }

  /**
   * 묶음 파일을 받는다. file 은 버전 정보의 file(사이트 주소에 이어 붙이는 경로)이다. client 는 X-AIC-Client 머리글의 값이다(usage-stats.ts 의
   * downloadClientHeader). 사용 통계를 켠 동안에만 주고, 없으면 머리글을 보내지 않는다. 이 머리글은 묶음 받기에만 붙는다.
   */
  async download(file: string, client?: string | null): Promise<Buffer> {
    const res = await this.request('GET', file.startsWith('/') ? file : `/${file}`, undefined, false, client ? { 'x-aic-client': client } : {});
    return Buffer.from(await res.arrayBuffer());
  }

  publish(id: string, version: string, bundle: Buffer): Promise<VersionInfo> {
    return this.json('PUT', `/api/plugins/${encodeURIComponent(id)}/${encodeURIComponent(version)}`, { bytes: bundle }, true);
  }

  putState(id: string, plugins: StateEntry[]): Promise<RegistryStateView> {
    return this.json('PUT', `/api/states/${encodeURIComponent(id)}`, { json: { plugins } });
  }

  getState(id: string): Promise<RegistryStateView> {
    return this.json('GET', `/api/states/${encodeURIComponent(id)}`);
  }

  deviceStart(): Promise<{ deviceCode: string; userCode: string; verificationUrl: string; expiresIn: number; interval: number }> {
    return this.json('POST', '/api/login/device');
  }

  deviceToken(deviceCode: string, keyName: string): Promise<{ status: 'pending' } | { status: 'ok'; key: string; account: string }> {
    return this.json('POST', '/api/login/device/token', { json: { deviceCode, keyName } });
  }

  async logout(): Promise<void> {
    await this.request('DELETE', '/api/keys/current', undefined, true);
  }
}

/** 데이터 폴더의 registry.json(036 5.1절). 사이트 주소와 사이트마다 받은 키. 키가 있으므로 소유자만 읽게 둔다. */
export interface RegistryConfig {
  url?: string;
  logins: Record<string, { key: string; account: string; savedAt: string }>;
}

export const registryFile = (data: string) => path.join(data, 'registry.json');

export function readRegistryConfig(data: string): RegistryConfig {
  try {
    const parsed = JSON.parse(fs.readFileSync(registryFile(data), 'utf8')) as Partial<RegistryConfig>;
    return { ...(typeof parsed.url === 'string' ? { url: parsed.url } : {}), logins: parsed.logins ?? {} };
  } catch {
    return { logins: {} };
  }
}

export function writeRegistryConfig(data: string, config: RegistryConfig): void {
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(registryFile(data), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  // Windows 에서는 하지 않고, 그 밖에서도 실패하면 경고만 한다(data-folder.ts)
  ownerOnly(registryFile(data));
}

/** 사이트 주소는 --registry, 환경 변수 AIC_REGISTRY, registry.json 의 url, 기본 주소 차례로 본다(036 6절). 빈 값은 주지 않은 것으로 본다. */
export function registryUrl(data: string, flag?: string, env: NodeJS.ProcessEnv = process.env): string {
  return (flag || env.AIC_REGISTRY || readRegistryConfig(data).url || DEFAULT_REGISTRY_URL).replace(/\/+$/, '');
}

/** 그 사이트의 키를 단 클라이언트. */
export function registryClient(data: string, flag?: string, fetchImpl?: typeof fetch): RegistryClient {
  const url = registryUrl(data, flag);
  return new RegistryClient({ url, key: readRegistryConfig(data).logins[url]?.key, fetch: fetchImpl });
}

/** 키 이름의 기본값. 사이트의 내 계정 화면에서 어느 컴퓨터의 키인지 알아보게 한다. */
export function defaultKeyName(): string {
  return `aic ${os.hostname()}`;
}
