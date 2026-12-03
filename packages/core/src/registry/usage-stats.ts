// 사용 통계 켜기와 묶음 받기에 붙이는 X-AIC-Client 머리글(rawdev 2026-12-03). 사용 통계는 처음에 꺼져 있고 사람만 화면에서 켠다. 켜 둔
// 동안에만 플러그인 묶음을 받을 때 aicommunicator 의 버전, 운영체제, AI 앱 이름, 받는 까닭을 머리글 하나로 보낸다. 키, 사용자 이름, 작업 id,
// 경로, 컴퓨터 이름은 보내지 않는다. 환경 변수 AIC_NO_STATS 는 파일과 상관없이 끈다.
// 켜 둔 동안에는 UTC 날짜마다 플러그인 화면을 연 횟수(플러그인 id 와 버전마다)와 그날 연결한 AI 앱 이름을 usage-stats.json 에 모으고, 날짜가
// 끝난 날의 보고를 하루에 한 번 등록 사이트의 POST /api/usage 로 보낸다(UsageStats). 등록 사이트에서 받았거나 설치 패키지에 든 플러그인만
// 적는다. 손으로 넣거나 파일로 설치한 플러그인의 id 는 남에게 알리지 않은 이름일 수 있기 때문이다.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isPluginId, isVersion } from '../../../manifest/src/index.ts';
import type { LoadedPlugin } from '../runner/runner.ts';
import { advisoryUrlProblem } from './advisories.ts';

/**
 * 데이터 폴더의 usage-stats.json. `{ "on": true }` 일 때만 켜진 것이다. 화면의 사용 통계 버튼이 쓴다. 켠 때(onAt), 아직 보내지 않은 날짜의
 * 숫자(pending), 마지막으로 보낸 보고(lastSent)도 이 파일에 두어 사람이 열어 볼 수 있다(UsageStats).
 */
export const usageStatsFile = (data: string) => path.join(data, 'usage-stats.json');

/** 환경 변수 AIC_NO_STATS 가 비지 않았고 0 이 아니면 사용 통계를 끈다(AIC_NO_UPDATE_CHECK 와 같은 모양). */
export function usageStatsForcedOff(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.AIC_NO_STATS;
  return v !== undefined && v !== '' && v !== '0';
}

/** 사용 통계가 켜져 있는가. 파일이 없거나 읽지 못하거나 on 이 true 가 아니면 꺼진 것이다. AIC_NO_STATS 가 있으면 늘 꺼진 것이다. */
export function usageStatsOn(data: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (usageStatsForcedOff(env)) return false;
  try {
    return (JSON.parse(fs.readFileSync(usageStatsFile(data), 'utf8')) as { on?: unknown } | null)?.on === true;
  } catch {
    return false;
  }
}

/** 묶음을 받는 까닭. install 은 aic plugin install, update 는 aic plugin update, state 는 상태 맞추기, screen 은 화면의 플러그인 창이다. */
export type DownloadVia = 'install' | 'update' | 'state' | 'screen';

/** 머리글에 넣을 것. 모두 빠질 수 있다. */
export interface DownloadStats {
  /** 받는 aicommunicator 의 버전. */
  aic?: string | null;
  /** AI 앱 이름. aiClientName 으로 거른 뒤에 넣는다. */
  ai?: string | null;
  via?: DownloadVia;
}

const AI_NAME = /^[a-z0-9][a-z0-9.-]{0,39}$/;
const AIC_VERSION = /^[0-9A-Za-z.+-]{1,40}$/;
const OS_NAME = /^[a-z0-9]{1,20}$/;

/** AI 앱 이름을 작은 글자로 바꾸고 모양([a-z0-9][a-z0-9.-]{0,39})이 맞지 않으면 버린다. MCP initialize 의 clientInfo.name 같은 앱이 스스로 알리는 값이다. */
export function aiClientName(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  const lower = name.trim().toLowerCase();
  return AI_NAME.test(lower) ? lower : undefined;
}

/**
 * aic 명령을 부른 AI 앱. AI 앱이 스스로 두는 환경 변수만 본다. Claude Code 는 CLAUDECODE=1 을 둔다. 다른 앱은 두는 변수를 확인하지 못해
 * 넣지 않았다.
 */
export function cliAiName(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.CLAUDECODE === '1') return 'claude-code';
  return undefined;
}

/** 머리글 값 `aic=1.2.0; os=win32; ai=claude-code; via=install`. 모양이 틀린 칸은 뺀다. */
export function clientHeaderValue(s: DownloadStats, platform: string = process.platform): string {
  const parts: string[] = [];
  if (s.aic && AIC_VERSION.test(s.aic)) parts.push(`aic=${s.aic}`);
  if (OS_NAME.test(platform)) parts.push(`os=${platform}`);
  const ai = aiClientName(s.ai);
  if (ai) parts.push(`ai=${ai}`);
  if (s.via) parts.push(`via=${s.via}`);
  return parts.join('; ');
}

/** 묶음 받기에 붙일 X-AIC-Client 값. 사용 통계가 꺼져 있으면(usageStatsOn) null 이고 머리글을 보내지 않는다. */
export function downloadClientHeader(data: string, s: DownloadStats, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string | null {
  if (!usageStatsOn(data, env)) return null;
  const v = clientHeaderValue(s, platform);
  return v || null;
}

// ---- 사용 보고(rawdev 2026-12-03, registry.md 6절) ----

/** 보고를 받는 사이트의 경로. 주소는 이 코어가 쓰는 등록 사이트(registryUrl)에 이어 붙인다. */
export const USAGE_PATH = '/api/usage';
/** 마지막으로 보낸 뒤 이만큼 지나야 다시 보낸다(하루). 한 시간마다 깨는 타이머가 몇 밀리초 일찍 깨도 한 시간을 미루지 않도록 1분은 봐준다. */
export const USAGE_SEND_EVERY_MS = 24 * 60 * 60 * 1000;
const USAGE_SEND_SLACK_MS = 60 * 1000;
/** 보내지 못한 날짜를 남겨 두는 날 수. 오늘에서 이보다 오래된 날짜는 버린다. */
export const USAGE_KEEP_DAYS = 7;
/** 하루에 적는 AI 앱 이름의 수, 플러그인 줄의 수, 한 줄의 연 횟수의 한도. 사이트가 받는 한도와 같다. */
export const USAGE_LIMITS = { ai: 10, plugins: 200, opens: 10_000 } as const;
/** 보고 하나를 보내며 기다리는 시간. 넘으면 그만두고 다음에 다시 보낸다. */
export const USAGE_TIMEOUT_MS = 5000;
/** 켜진 코어가 보낼 것이 있는지 다시 보는 사이(한 시간). 마지막으로 보낸 뒤 하루가 지나야 보내므로 보내는 것은 하루에 한 번이다. */
export const USAGE_CHECK_EVERY_MS = 60 * 60 * 1000;

/** 사이트에 보내는 보고 하나. 이 칸들 밖의 것은 싣지 않는다. 작업, 문서와 파일의 이름, 경로, 작업 id, 컴퓨터 id, 설치 id, 계정은 없다. */
export interface UsageReport {
  /** 숫자가 속한 UTC 날짜(YYYY-MM-DD). */
  day: string;
  /** aicommunicator 의 버전. 소스로 켠 코어는 모르므로 빠진다. */
  aic?: string;
  /** 운영체제(process.platform). */
  os?: string;
  /** 그날 연결한 AI 앱 이름(MCP clientInfo.name 을 aiClientName 으로 거름). 10개까지, 비어 있을 수 있다. */
  ai: string[];
  /** 그날 화면을 연 플러그인. opens 는 그 플러그인 버전의 화면을 연 횟수다. */
  plugins: Array<{ id: string; version: string; opens: number }>;
}

/** 아직 보내지 않은 날짜 하나. registry 는 그 숫자를 모은 때 보고를 보낼 사이트이고, 다른 사이트에는 보내지 않는다. */
interface PendingDay {
  day: string;
  registry: string;
  ai: string[];
  plugins: Array<{ id: string; version: string; opens: number }>;
}

/** usage-stats.json 의 모양. 사람이 고쳐도 읽을 수 있는 것만 남긴다(readUsageFile). */
interface UsageFile {
  on: boolean;
  onAt?: string;
  /** 사람이 처음 화면의 사용 통계 안내에서 [다시 보지 않기] 를 눌렀거나, 켰다가 껐다. 안내를 다시 보이지 않는다. */
  dontAsk?: true;
  pending: PendingDay[];
  lastSent?: { at: string; report: UsageReport };
}

/**
 * 처음 화면의 사용 통계 안내를 이 코어가 켜진 동안 닫았는가(rawdev 2026-12-03). 켤 때마다 새로 만든다. 같은 프로세스에서 코어를 다시 켤 때(화면에서
 * 플러그인을 설치한 뒤) 같은 것을 넘기면 방금 닫은 안내가 다시 나오지 않는다(start.ts 의 usagePrompt).
 */
export interface UsagePromptState {
  closed: boolean;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 그때의 UTC 날짜(YYYY-MM-DD). */
export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** 파일의 한 날짜를 고른다. 모양이 틀린 칸과 줄은 버린다. */
function readPending(v: unknown): PendingDay | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.day !== 'string' || !DAY.test(o.day) || typeof o.registry !== 'string') return null;
  const ai = [...new Set((Array.isArray(o.ai) ? o.ai : []).map(aiClientName).filter((x): x is string => x !== undefined))].slice(0, USAGE_LIMITS.ai);
  const plugins: PendingDay['plugins'] = [];
  for (const p of Array.isArray(o.plugins) ? o.plugins : []) {
    const { id, version, opens } = (p ?? {}) as Record<string, unknown>;
    if (!isPluginId(id) || !isVersion(version) || typeof opens !== 'number' || !Number.isInteger(opens) || opens < 1) continue;
    if (plugins.some((x) => x.id === id && x.version === version) || plugins.length >= USAGE_LIMITS.plugins) continue;
    plugins.push({ id, version, opens: Math.min(opens, USAGE_LIMITS.opens) });
  }
  return { day: o.day, registry: o.registry, ai, plugins };
}

/** usage-stats.json 을 읽는다. 없거나 깨졌으면 꺼진 빈 파일이다. 던지지 않는다. */
function readUsageFile(data: string): UsageFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(usageStatsFile(data), 'utf8'));
  } catch {
    return { on: false, pending: [] };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { on: false, pending: [] };
  const o = parsed as Record<string, unknown>;
  const pending: PendingDay[] = [];
  for (const p of Array.isArray(o.pending) ? o.pending : []) {
    const d = readPending(p);
    if (d && !pending.some((x) => x.day === d.day)) pending.push(d);
  }
  const sent = o.lastSent as { at?: unknown; report?: unknown } | undefined;
  return {
    on: o.on === true,
    ...(typeof o.onAt === 'string' ? { onAt: o.onAt } : {}),
    ...(o.dontAsk === true ? { dontAsk: true as const } : {}),
    pending,
    ...(sent && typeof sent.at === 'string' && typeof sent.report === 'object' && sent.report !== null ? { lastSent: { at: sent.at, report: sent.report as UsageReport } } : {}),
  };
}

/** 임시 파일에 쓴 뒤 이름을 바꿔 중간에 끊겨도 깨진 파일이 남지 않게 한다. 쓰지 못하면 false 이고 던지지 않는다. */
function writeUsageFile(data: string, file: UsageFile): boolean {
  const target = usageStatsFile(data);
  const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(data, { recursive: true });
    const pending = [...file.pending].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    const out = { on: file.on, ...(file.onAt ? { onAt: file.onAt } : {}), ...(file.dontAsk ? { dontAsk: true } : {}), pending, ...(file.lastSent ? { lastSent: file.lastSent } : {}) };
    fs.writeFileSync(tmp, `${JSON.stringify(out, null, 2)}\n`);
    fs.renameSync(tmp, target);
    return true;
  } catch {
    fs.rmSync(tmp, { force: true });
    return false;
  }
}

/** 오늘에서 USAGE_KEEP_DAYS 보다 오래된 날짜와 앞날의 날짜(시계가 뒤로 감)를 버린다. 버린 것이 있으면 true. */
function prune(file: UsageFile, today: string): boolean {
  const before = file.pending.length;
  const oldest = utcDay(Date.parse(`${today}T00:00:00.000Z`) - USAGE_KEEP_DAYS * DAY_MS);
  file.pending = file.pending.filter((d) => d.day >= oldest && d.day <= today);
  return file.pending.length !== before;
}

/**
 * 화면을 연 횟수를 적는 플러그인인가. 설치 패키지에 든 aic. 플러그인과, 보고를 보내는 그 등록 사이트에서 받아 설치한 그 버전(installedFrom,
 * start.ts 가 설치 기록으로 정한다)만이다. 손으로 넣은 것, 파일로 설치한 것, 다른 사이트에서 받은 것, 설치 패키지에 든 다른 앞부분의 것은
 * 적지 않는다. 그 id 는 남에게 알리지 않은 이름일 수 있다.
 */
export function countsPlugin(plugin: Pick<LoadedPlugin, 'manifest' | 'origin'>, installedFrom: string | null, registry: string): boolean {
  const { id, version } = plugin.manifest;
  if (!isPluginId(id) || !isVersion(version)) return false;
  if (plugin.origin === 'installed') return installedFrom !== null && installedFrom.replace(/\/+$/, '') === registry.replace(/\/+$/, '');
  return plugin.origin === 'bundled' && id.startsWith('aic.');
}

export interface UsageStatsOptions {
  data: string;
  /** 보고를 보내는 등록 사이트(registryUrl). */
  registry: string;
  /** 이 코어의 aicommunicator 버전. 모르면(소스로 켠 코어) 보고에서 aic 칸이 빠진다. */
  aic?: string | null;
  /** 그 플러그인의 화면을 연 것을 적는가(countsPlugin). 켠 코어(start.ts)가 설치 기록으로 정한다. */
  countable: (plugin: LoadedPlugin) => boolean;
  platform?: string;
  /** 지금 때(밀리초). 시험이 바꾼다. */
  now?: () => number;
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** 켜진 동안 보낼 것을 다시 보는 사이. 빼면 USAGE_CHECK_EVERY_MS 다. */
  checkEveryMs?: number;
  /** 처음 화면의 안내를 이 코어가 켜진 동안 닫았는가. 빼면 새로 만든다(UsagePromptState). */
  prompt?: UsagePromptState;
}

/** 사람의 화면(GET /api/usage-stats)이 보이는 것. 파일의 경로는 사람 키에만 준다. */
export interface UsageStatsView {
  on: boolean;
  /** 환경 변수 AIC_NO_STATS 로 꺼 두어 켤 수 없다. */
  forcedOff: boolean;
  /** usage-stats.json 의 전체 경로. */
  file: string;
  /** 보고를 보내는 주소. */
  url: string;
  onAt: string | null;
  lastSent: { at: string; report: UsageReport } | null;
  /** 다음에 보낼 보고. 꺼져 있으면 지금 켜면 모일 오늘의 보고(아직 빈 것)다. */
  next: UsageReport;
  /** 켜져 있으면 다음 보고를 가장 이르게 보내는 때(그 날짜가 끝난 때와 마지막으로 보낸 뒤 하루 가운데 늦은 것). */
  sendAfter: string | null;
  /**
   * 처음 화면에 사용 통계 안내를 보이는가. 꺼져 있고, 강제로 끄지 않았고, [다시 보지 않기] 를 누르지 않았고, 이 코어가 켜진 동안 안내를
   * 닫지 않았을 때만 true 다.
   */
  ask: boolean;
}

/** 한 번 보내 본 결과. 시험과 기록이 쓴다. */
export interface UsageCheck {
  sent: UsageReport[];
  /** 사이트가 보고를 받지 않는다고 답해(400, 413, 422) 버린 날짜. 다시 보내도 받지 않는다. */
  refused: string[];
  /** 보내지 못해 남긴 날짜. 다음에 다시 보낸다. */
  kept: string[];
  error?: string;
}

/**
 * 사용 보고(rawdev 2026-12-03). 사람이 화면에서 켠 동안에만 모으고 보낸다. 숫자는 usage-stats.json 에 두어 사람이 열어 볼 수 있다.
 * - 모으기: 사람의 화면이 플러그인 화면을 올릴 때(opened)와 AI 앱이 MCP 로 부를 때(sawAi). countable 이 아닌 플러그인은 적지 않는다.
 * - 보내기: 코어가 켜질 때와 켜진 동안 한 시간마다 본다. 마지막으로 보낸 뒤 하루가 지났으면 날짜가 끝난 날(오늘이 아닌 날)의 보고를 날짜마다
 *   하나씩 POST 로 보낸다. 키와 쿠키는 붙이지 않는다. 보내지 못하면 남겨 두고 다음에 보낸다. 오늘에서 7일보다 오래된 날짜는 버린다.
 * - 던지지 않고 코어 켜기를 기다리게 하지 않는다. 환경 변수 AIC_NO_STATS 가 있으면 모으지도 보내지도 않는다.
 */
export class UsageStats {
  /** 보고를 받는 주소. */
  readonly url: string;
  private readonly registry: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private running: Promise<UsageCheck> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** aiSeenDay 에 이미 적은 AI 앱 이름. MCP 요청마다 파일을 읽지 않게 한다. 켜고 끌 때와 날짜가 바뀔 때 비운다. */
  private aiSeen = new Set<string>();
  private aiSeenDay = '';
  private readonly prompt: UsagePromptState;

  constructor(private readonly o: UsageStatsOptions) {
    this.registry = o.registry.replace(/\/+$/, '');
    this.url = `${this.registry}${USAGE_PATH}`;
    this.env = o.env ?? process.env;
    this.now = o.now ?? Date.now;
    this.prompt = o.prompt ?? { closed: false };
  }

  get file(): string {
    return usageStatsFile(this.o.data);
  }

  forcedOff(): boolean {
    return usageStatsForcedOff(this.env);
  }

  /** 지금 켜져 있는가. 파일만 읽는다. 꺼져 있으면 화면 읽기가 사람인지 묻는 DB 조회를 하지 않게 하려는 것이다. */
  isOn(): boolean {
    try {
      return !this.forcedOff() && readUsageFile(this.o.data).on === true;
    } catch {
      return false;
    }
  }

  /**
   * 사람이 화면에서 켜고 끈다(POST /api/usage-stats, 사람 키만). 켜면 모으기를 새로 시작하고, 끄면 아직 보내지 않은 숫자를 지운다. 켰다가 끄면
   * 사람이 이미 정한 것이므로 처음 화면의 안내를 다시 보이지 않는다(dontAsk).
   */
  setOn(on: boolean): void {
    if (on && this.forcedOff()) throw new Error('Usage stats are turned off by the environment variable AIC_NO_STATS, so they cannot be turned on');
    const file = readUsageFile(this.o.data);
    if (on && file.on) return;
    if (!on && file.on) file.dontAsk = true;
    file.on = on;
    file.pending = [];
    if (on) file.onAt = new Date(this.now()).toISOString();
    else delete file.onAt;
    this.aiSeen.clear();
    if (!writeUsageFile(this.o.data, file)) throw new Error(`Could not write ${this.file}`);
  }

  /**
   * 사람이 처음 화면의 안내를 닫았다(POST /api/usage-stats { prompt }, 사람 키만). later 는 [나중에] 와 [켜기] 이고 이 코어가 켜진 동안만 다시
   * 보이지 않는다. 다음에 코어를 켜면 다시 보인다. never 는 [다시 보지 않기] 이고 파일에 dontAsk 를 적는다. 사용 통계를 켜지는 않는다.
   */
  closePrompt(answer: 'later' | 'never'): void {
    this.prompt.closed = true;
    if (answer !== 'never') return;
    const file = readUsageFile(this.o.data);
    if (file.dontAsk) return;
    file.dontAsk = true;
    if (!writeUsageFile(this.o.data, file)) throw new Error(`Could not write ${this.file}`);
  }

  /** 사람의 화면이 그 플러그인의 화면을 올렸다. 켜져 있고 적는 플러그인일 때만 그날의 연 횟수를 하나 더한다. */
  opened(plugin: LoadedPlugin | undefined): void {
    try {
      if (!plugin || this.forcedOff() || !this.o.countable(plugin)) return;
      const { id, version } = plugin.manifest;
      this.change((entry) => {
        const row = entry.plugins.find((p) => p.id === id && p.version === version);
        if (row) row.opens = Math.min(row.opens + 1, USAGE_LIMITS.opens);
        else if (entry.plugins.length < USAGE_LIMITS.plugins) entry.plugins.push({ id, version, opens: 1 });
      });
    } catch {
      // 적지 못해도 화면을 여는 일에 닿지 않는다
    }
  }

  /** AI 앱이 MCP 로 부른다. 켜져 있으면 그날의 AI 앱 이름에 넣는다. 모양이 틀린 이름은 버린다. */
  sawAi(name: unknown): void {
    try {
      const ai = aiClientName(name);
      if (!ai || this.forcedOff()) return;
      const today = utcDay(this.now());
      if (today !== this.aiSeenDay) {
        this.aiSeen.clear();
        this.aiSeenDay = today;
      }
      if (this.aiSeen.has(ai)) return;
      const done = this.change((entry) => {
        if (!entry.ai.includes(ai) && entry.ai.length < USAGE_LIMITS.ai) entry.ai.push(ai);
      });
      if (done) this.aiSeen.add(ai);
    } catch {
      // 적지 못해도 MCP 요청에 닿지 않는다
    }
  }

  /** 켜져 있으면 오늘의 줄을 고쳐 쓴다. 다른 사이트에서 모은 오늘의 줄이면 새로 시작한다. 켜져 있어 고쳤으면 true. */
  private change(fn: (entry: PendingDay) => void): boolean {
    const file = readUsageFile(this.o.data);
    if (!file.on) return false;
    const today = utcDay(this.now());
    prune(file, today);
    let entry = file.pending.find((d) => d.day === today);
    if (entry && entry.registry !== this.registry) {
      file.pending = file.pending.filter((d) => d !== entry);
      entry = undefined;
    }
    if (!entry) {
      entry = { day: today, registry: this.registry, ai: [], plugins: [] };
      file.pending.push(entry);
    }
    fn(entry);
    return writeUsageFile(this.o.data, file);
  }

  /** 파일의 한 날짜로 만든 보고. 칸의 차례는 day, aic, os, ai, plugins 이고 플러그인은 id 와 버전 차례다. */
  report(d: Pick<PendingDay, 'day' | 'ai' | 'plugins'>): UsageReport {
    const aic = this.o.aic && AIC_VERSION.test(this.o.aic) ? this.o.aic : undefined;
    const platform = this.o.platform ?? process.platform;
    const plugins = d.plugins
      .map((p) => ({ id: p.id, version: p.version, opens: p.opens }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.version < b.version ? -1 : a.version > b.version ? 1 : 0));
    return { day: d.day, ...(aic ? { aic } : {}), ...(OS_NAME.test(platform) ? { os: platform } : {}), ai: [...d.ai].slice(0, USAGE_LIMITS.ai), plugins };
  }

  /** 사람의 화면이 보이는 것(GET /api/usage-stats). 파일을 고치지 않는다. */
  view(): UsageStatsView {
    const forcedOff = this.forcedOff();
    const file = readUsageFile(this.o.data);
    const now = this.now();
    const today = utcDay(now);
    prune(file, today);
    const on = file.on && !forcedOff;
    const mine = on ? file.pending.filter((d) => d.registry === this.registry).sort((a, b) => (a.day < b.day ? -1 : 1)) : [];
    const next = this.report(mine[0] ?? { day: today, ai: [], plugins: [] });
    const sentAt = file.lastSent ? Date.parse(file.lastSent.at) : NaN;
    const after = Math.max(Date.parse(`${next.day}T00:00:00.000Z`) + DAY_MS, Number.isFinite(sentAt) && sentAt <= now ? sentAt + USAGE_SEND_EVERY_MS : 0);
    return {
      on,
      forcedOff,
      file: this.file,
      url: this.url,
      onAt: on ? (file.onAt ?? null) : null,
      lastSent: file.lastSent ?? null,
      next,
      sendAfter: on ? new Date(after).toISOString() : null,
      ask: !forcedOff && !file.on && !file.dontAsk && !this.prompt.closed,
    };
  }

  /** 보낼 것이 있으면 보낸다. 도는 것이 있으면 그것을 기다린다. 던지지 않는다. */
  check(): Promise<UsageCheck> {
    this.running ??= this.send().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** 코어가 켜진 뒤 한 번 보고, 켜진 동안 한 시간마다 다시 본다. 기다리지 않는다. */
  start(): void {
    if (this.timer) return;
    void this.check();
    this.timer = setInterval(() => void this.check(), this.o.checkEveryMs ?? USAGE_CHECK_EVERY_MS);
    this.timer.unref?.();
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async send(): Promise<UsageCheck> {
    const out: UsageCheck = { sent: [], refused: [], kept: [] };
    try {
      if (this.forcedOff()) return out;
      const now = this.now();
      const today = utcDay(now);
      let file = readUsageFile(this.o.data);
      if (!file.on) return out;
      // 오래된 날짜와 다른 사이트에서 모은 끝난 날짜는 버린다. 다른 사이트에서 받은 플러그인의 id 를 이 사이트에 알리지 않는다
      const others = file.pending.filter((d) => d.day < today && d.registry !== this.registry);
      if (prune(file, today) || others.length > 0) {
        file.pending = file.pending.filter((d) => !others.includes(d));
        writeUsageFile(this.o.data, file);
      }
      const problem = advisoryUrlProblem(this.registry);
      if (problem) return { ...out, error: `Usage reports are sent only to an https address (${this.registry})` };
      const sentAt = file.lastSent ? Date.parse(file.lastSent.at) : NaN;
      if (Number.isFinite(sentAt) && sentAt <= now && now - sentAt < USAGE_SEND_EVERY_MS - USAGE_SEND_SLACK_MS) return out;
      const due = file.pending.filter((d) => d.day < today).sort((a, b) => (a.day < b.day ? -1 : 1));
      // 보낸 때는 보내기 시작한 때로 적는다. 응답을 기다린 시간만큼 다음 날의 보내기가 늦어지지 않게 한다
      const at = new Date(now).toISOString();
      for (const [i, d] of due.entries()) {
        const report = this.report(d);
        const r = await this.post(report);
        if (typeof r === 'object') {
          out.kept = due.slice(i).map((x) => x.day);
          out.error = r.error;
          break;
        }
        // 보내는 동안 바뀐 것(새로 적은 숫자, 끄기)을 지우지 않도록 다시 읽고 그 날짜만 고친다
        file = readUsageFile(this.o.data);
        file.pending = file.pending.filter((x) => x.day !== d.day);
        if (r === 'sent') {
          file.lastSent = { at, report };
          out.sent.push(report);
        } else out.refused.push(d.day);
        writeUsageFile(this.o.data, file);
      }
    } catch (e) {
      out.error = (e as Error).message;
    }
    return out;
  }

  /** 보고 하나를 보낸다. 키, 쿠키, 다른 머리글은 싣지 않고 다른 주소로 옮겨 가지 않는다. 보내지 못하면 까닭을 돌려준다. */
  private async post(report: UsageReport): Promise<'sent' | 'refused' | { error: string }> {
    let res: Response;
    try {
      res = await (this.o.fetch ?? fetch)(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(report),
        redirect: 'error',
        signal: AbortSignal.timeout(this.o.timeoutMs ?? USAGE_TIMEOUT_MS),
      });
    } catch (e) {
      return { error: `Could not reach ${this.url} (${(e as Error).message})` };
    }
    await res.body?.cancel().catch(() => undefined);
    if (res.ok) return 'sent';
    // 사이트가 보고의 모양이나 날짜를 받지 않는다고 답했다(사이트는 오늘과 어제의 날짜만 받는다). 다시 보내도 받지 않으므로 그 날짜를 버린다.
    // 없는 주소(404), 너무 많이 보냄(429), 사이트의 오류(5xx)는 남겨 두고 다음에 다시 보낸다
    if (res.status === 400 || res.status === 413 || res.status === 422) return 'refused';
    return { error: `${this.url} answered ${res.status}` };
  }
}
