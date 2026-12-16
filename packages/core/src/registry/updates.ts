// 시작할 때 새 버전 알리기(035 14절, rawdev 2026-12-01 "aic를 시작할때 업데이트 체크 가능해?", "둘 다 넣어줘", "알람만 해"). 설치 패키지
// aicommunicator 는 npm 의 최신 버전을, 등록 사이트에서 받아 설치한 플러그인은 사이트의 최신 버전을 읽어 지금 버전과 견준다. 알리기만 하고 받거나
// 바꾸지 않는다. 설치는 사람이 알린 명령으로 한다. aic start 와 켜진 코어가 이 모듈과 데이터 폴더의 update-check.json 하나를 함께 쓰고, 읽은 지
// 24시간이 지나기 전에는 다시 묻지 않는다. AI 의 start_work 만은 읽은 지 한 시간이 지났으면 다시 묻는다(rawdev 2026-12-04). 요청마다 2초를
// 넘으면 그만두고, 실패해도 던지지 않는다.
// 보내는 것은 npm 에는 패키지 이름뿐이고(GET <npm 주소>/aicommunicator/latest), 사이트에는 aic plugin list 처럼 플러그인 id 뿐이다(GET
// /api/plugins/<id>). 사이트의 키, 사용자, 작업은 보내지 않는다.
// 등록 사이트 밖에서 설치한 플러그인(plugin-source-updates 3절)은 설치 기록의 곳에 묻는다. 목록 파일은 그 파일을 GET 으로 읽기만 하고, 다른 등록
// 사이트에는 같은 GET /api/plugins/<id> 를 키 없이 보낸다. 다른 곳에 같은 id 가 있어도 그곳으로 옮기지 않는다.
// 켜진 코어의 알림(UpdateNotice)은 같은 하루 한 번의 확인에서 사이트의 처음 화면 목록(GET /api/home)도 값 없이 읽는다(사이트 소식, rawdev
// 2026-12-15, aic-registry 의 return-visits-plan 2절). 사람의 화면에만 주고 AI 에게는 주지 않는다. AIC_NO_UPDATE_CHECK 가 함께 끈다.
// 같은 응답의 news 목록(사이트의 새소식과 공지, rawdev 2026-12-16, aic-registry 의 news-plan 4절)도 요청을 늘리지 않고 함께 고른다. 규칙은 사이트
// 소식과 같다. 제목은 사람의 화면에만 주고, 링크는 응답의 주소가 아니라 코어가 사이트 주소와 글 번호로 만든다.
// 새 플러그인은 처음 올린 때(항목의 firstPublishedAt)로 고른다. 새 버전을 올린 플러그인은 새 플러그인이 아니다(rawdev 2026-12-16). 그 칸이 없는 옛
// 사이트면 최신 버전을 올린 때(publishedAt)를 쓴다.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compareVersions, isPluginId, isVersion } from '../../../manifest/src/index.ts';
import { advisoryUrlProblem, plainReason } from './advisories.ts';
import { RegistryClient, registryUrl } from './client.ts';
import { fetchIndex, INDEX_REASON_MAX, pickIndexEntry } from './index-file.ts';
import { pluginsDir, readInstalled, readPluginFolders, type InstalledRecord, type PluginFolder } from './installed.ts';
import { isHomePlace, placeText, recordPlace, siteKey, updatable, type PluginPlace } from './place.ts';

/** npm 의 설치 패키지 이름(035 3절). */
export const UPDATE_PACKAGE = 'aicommunicator';
/** npm 의 주소. 시험은 환경 변수 AIC_UPDATE_REGISTRY 로 바꾼다. */
export const DEFAULT_UPDATE_REGISTRY = 'https://registry.npmjs.org';
/** 이만큼 지나기 전에는 파일의 것을 쓰고 다시 묻지 않는다(하루). */
export const UPDATE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** 요청 하나를 기다리는 시간. npm 과 사이트의 요청은 함께 보내므로 확인 전체도 이 안팎에서 끝난다. */
export const UPDATE_TIMEOUT_MS = 2000;
/** npm 응답의 바이트 한도. latest 문서는 몇 KB 다. */
const NPM_BYTES = 1024 * 1024;
/**
 * 사이트 소식의 한도. bytes 는 GET /api/home 응답의 바이트(지금 응답은 몇십 KB 다), items 는 recent 와 popular 목록마다의 항목 수(사이트는 6개씩
 * 준다. 넘으면 사이트가 문서와 다르게 답한 것으로 보고 응답 전체를 쓰지 않는다), title 은 이름과 글 제목의 글자(코드 포인트) 수(manifest 의 title
 * 한도, 사이트의 글 제목 한도와 같다)다. posts 는 news 목록(사이트의 글)의 항목 수다. 사이트는 10개까지 준다. 넘으면 news 칸만 쓰지 않는다.
 */
export const SITE_NEWS_LIMITS = { bytes: 256 * 1024, items: 50, title: 100, posts: 20 } as const;

export const updateCheckFile = (data: string) => path.join(data, 'update-check.json');

/** 확인을 끄는 환경 변수 AIC_NO_UPDATE_CHECK. 비었거나 0 이면 끄지 않는다. */
export function updateCheckOff(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.AIC_NO_UPDATE_CHECK;
  return v !== undefined && v !== '' && v !== '0';
}

/** npm 의 주소. AIC_UPDATE_REGISTRY 가 있으면 그것이다. 빈 값은 주지 않은 것으로 본다. */
export function updateRegistryUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.AIC_UPDATE_REGISTRY || DEFAULT_UPDATE_REGISTRY).replace(/\/+$/, '');
}

/** 견줄 플러그인 하나. 코어에 올라온 것(LoadedPlugin)이나 run.json 의 항목과 같은 모양이다. */
export interface UpdatePlugin {
  id: string;
  version: string;
  /** installed 는 사람이 데이터 폴더에 설치한 것, bundled 는 설치 패키지에 든 것이다. */
  origin?: 'bundled' | 'installed';
}

export interface UpdateCheckOptions {
  dataDir: string;
  /** 설치 패키지의 지금 버전. 모르면(소스로 켠 코어) null 이고 npm 에 묻지 않는다(14절 8번). */
  currentVersion: string | null;
  /** 올라온(켜면 올라올) 플러그인. 그 가운데 사람이 사이트에서 직접 받아 설치한 것만 견준다(siteTargets). */
  plugins: UpdatePlugin[];
  /** 지금 때(밀리초). 시험이 바꾼다. */
  now?: () => number;
  /** 읽은 지 이만큼 지나기 전에는 파일의 것을 쓰고 묻지 않는다. 빼면 UPDATE_MAX_AGE_MS(하루)다. start_work 는 한 시간을 준다. */
  maxAgeMs?: number;
  fetch?: typeof fetch;
  /** 등록 사이트 주소. 빼면 aic plugin list 와 같은 registryUrl(--registry 없이)이다. */
  registry?: string;
  /** npm 의 주소. 빼면 updateRegistryUrl(env) 다. */
  npmRegistry?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  /**
   * 사이트 소식(GET /api/home)도 읽는가. checkUpdates 는 빼면 읽지 않는다(aic start 의 터미널은 소식을 보이지 않는다). 켜진 코어의 알림
   * (UpdateNotice)은 사람의 화면이 보이므로 빼면 읽는다. 읽어도 maxAgeMs 와 상관없이 하루(UPDATE_MAX_AGE_MS)에 한 번이다.
   */
  news?: boolean;
}

/** update-check.json 에 두는 사이트 소식의 항목 하나. 사이트의 항목을 검사해 고른 모양이다. */
export interface SiteNewsItem {
  id: string;
  /** 플러그인을 올린 사람이 쓴 이름. plainTitle 로 고른 것이다. */
  title: string;
  /**
   * 새 플러그인인지 정하는 때(ISO). 사이트가 처음 올린 때(firstPublishedAt)를 주면 그것이고, 주지 않거나 틀리면(옛 사이트) 최신 버전을 올린 때
   * (publishedAt)다(rawdev 2026-12-16). 칸 이름은 이 파일을 먼저 쓴 코어와 같게 둔다.
   */
  publishedAt: string;
}

/** update-check.json 에 두는 사이트의 글(새소식과 공지, aic-registry 의 news-plan 4절) 하나. 사이트의 항목을 검사해 고른 모양이다. */
export interface SitePostItem {
  /** 사이트의 글 번호(양의 정수). 링크 주소는 코어가 이것으로 만든다. */
  id: number;
  /** news 는 알리고 지나가는 새소식, notice 는 놓치면 안 되는 공지다. */
  kind: 'news' | 'notice';
  /** 사이트의 관리자가 쓴 제목. plainTitle 로 고른 것이다. */
  title: string;
  /** 올린 때(ISO). */
  publishedAt: string;
  /** 공지를 위에 고정하는 끝(ISO). 없으면 null 이다. */
  pinnedUntil: string | null;
}

/**
 * 사람의 화면이 받는 사이트 소식. 링크 주소는 사이트의 응답이 아니라 이 코어가 쓰는 등록 사이트 주소와 id 로 만든 것이다. publishedAt(ISO)은
 * 화면이 최근 14일 안의 것만 위쪽 줄에 흘리는 데 쓴다(rawdev 2026-12-16).
 */
export interface SiteNews {
  checkedAt: string;
  /** 사이트의 처음 화면. */
  home: string;
  /**
   * publishedAt 은 그 플러그인을 처음 올린 때다. 새 버전을 올려도 바뀌지 않으므로 화면은 새로 올라온 플러그인만 새 것으로 본다(rawdev 2026-12-16).
   * 처음 올린 때를 주지 않는 옛 사이트면 최신 버전을 올린 때다(SiteNewsItem.publishedAt).
   */
  items: Array<{ id: string; title: string; url: string; publishedAt: string }>;
  /** 사이트의 글 목록 쪽(<사이트>/news). */
  newsPage: string;
  /**
   * 사이트의 글. url 은 <사이트>/news/<id> 이고, pinned 는 공지이고 고정하는 끝이 화면이 읽은 때보다 뒤인 것이다. 고정된 것이 앞이고 나머지는
   * 사이트가 준 차례다. publishedAt 은 글을 올린 때다. 글을 읽은 적이 없으면 빈 목록이다.
   */
  posts: Array<{ id: number; kind: SitePostItem['kind']; title: string; url: string; pinned: boolean; publishedAt: string }>;
}

export interface UpdateResult {
  /** 확인을 껐다(환경 변수 AIC_NO_UPDATE_CHECK, 시험이 쓴다). aic start --no-update-check 는 없앴다(rawdev 2026-12-04). */
  off: boolean;
  /** 마지막으로 npm 이나 사이트에서 읽은 때 가운데 늦은 것. 읽은 적이 없으면 null. */
  checkedAt: string | null;
  /** 설치 패키지의 새 버전. 없거나 모르면 null. */
  package: { current: string; latest: string } | null;
  /** 새 버전이 있는 플러그인. id 차례다. place 는 등록 사이트 밖에서 설치한 것의 곳(사람이 읽는 말)이고, 이 컴퓨터의 등록 사이트면 없다. */
  plugins: Array<{ id: string; current: string; latest: string; place?: string }>;
  /** 등록 사이트 밖의 곳이 지금 버전을 내렸다(목록 파일의 removed, 다른 등록 사이트의 removed). 없으면 칸이 없다. */
  removed?: Array<{ id: string; version: string; reason: string; place: string; kind: PluginPlace['kind'] }>;
  /** 이번에 읽지 못한 곳의 까닭. 사람에게 알리지 않는다(알리기가 시작을 시끄럽게 하지 않게). 파일에 남은 마지막 결과를 쓴다. */
  errors: string[];
}

/**
 * 사람의 화면이 GET /api/updates 로 받는 것(UpdateNotice.screen). UpdateResult 에 이 컴퓨터의 등록 사이트에서 받은 플러그인의 사이트 쪽 주소(page)와
 * 사이트 소식(site)을 더한다. AI 의 start_work 는 UpdateResult 만 받으므로 다른 사람이 쓴 이름이 AI 에게 가지 않는다.
 */
export interface ScreenUpdates extends UpdateResult {
  plugins: Array<UpdateResult['plugins'][number] & { page?: string }>;
  /** 읽은 적이 없거나, 껐거나, 링크를 만들 수 없는 사이트 주소면 null 이다. */
  site: SiteNews | null;
}

/** update-check.json. 지금 버전은 적지 않는다. 견주기는 읽을 때마다 하므로 사람이 새 버전을 설치하면 알림이 바로 사라진다. */
interface UpdateFile {
  npm?: { registry: string; checkedAt: string; latest: string };
  /** latest 의 null 은 사이트에 없는 플러그인이다. */
  site?: { registry: string; checkedAt: string; latest: Record<string, string | null> };
  /** 사이트 소식(GET /api/home 에서 고른 것). 켜진 코어만 쓴다. */
  news?: { registry: string; checkedAt: string; items: SiteNewsItem[] };
  /** 사이트의 글(같은 응답의 news 목록에서 고른 것). news 칸이 이미 플러그인 소식의 이름이라 posts 로 둔다. news 와 함께 쓴다. */
  posts?: { registry: string; checkedAt: string; items: SitePostItem[] };
  /**
   * 등록 사이트 밖의 곳(plugin-source-updates 3절). 열쇠는 placeKey 이고, latest 의 null 은 그곳에 고를 버전이 없는 것이다. removed 는 그곳이 내린
   * 버전과 까닭이다.
   */
  places?: Record<string, { checkedAt: string; latest: string | null; removed: Record<string, string> }>;
}

/** update-check.json 의 places 열쇠. */
const placeKey = (place: PluginPlace, id: string) => `${place.kind} ${place.address} ${id}`;

const offResult = (): UpdateResult => ({ off: true, checkedAt: null, package: null, plugins: [], errors: [] });

/** 파일을 읽는다. 없거나 모양이 틀리면 그 칸을 버린다. 사람이 고친 파일에서도 던지지 않는다. */
function readUpdateFile(data: string): UpdateFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(updateCheckFile(data), 'utf8'));
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null) return {};
  const o = parsed as Record<string, unknown>;
  const out: UpdateFile = {};
  const n = o.npm as Record<string, unknown> | undefined;
  if (n && typeof n.registry === 'string' && typeof n.checkedAt === 'string' && isVersion(n.latest)) out.npm = { registry: n.registry, checkedAt: n.checkedAt, latest: n.latest };
  const s = o.site as Record<string, unknown> | undefined;
  if (s && typeof s.registry === 'string' && typeof s.checkedAt === 'string' && typeof s.latest === 'object' && s.latest !== null && !Array.isArray(s.latest)) {
    const latest: Record<string, string | null> = {};
    for (const [id, v] of Object.entries(s.latest as Record<string, unknown>)) if (v === null || isVersion(v)) latest[id] = v;
    out.site = { registry: s.registry, checkedAt: s.checkedAt, latest };
  }
  const places = o.places as Record<string, unknown> | undefined;
  if (places && typeof places === 'object' && !Array.isArray(places)) {
    out.places = {};
    for (const [key, v] of Object.entries(places)) {
      const e = v as Record<string, unknown> | null;
      if (!e || typeof e.checkedAt !== 'string' || !(e.latest === null || isVersion(e.latest)) || typeof e.removed !== 'object' || e.removed === null) continue;
      const removed: Record<string, string> = {};
      for (const [ver, why] of Object.entries(e.removed as Record<string, unknown>)) if (isVersion(ver) && typeof why === 'string') removed[ver] = why.slice(0, INDEX_REASON_MAX);
      out.places[key] = { checkedAt: e.checkedAt, latest: e.latest as string | null, removed };
    }
  }
  // 사이트 소식의 항목도 사이트의 응답과 같은 규칙으로 다시 검사한다(손으로 고친 파일)
  const news = o.news as Record<string, unknown> | undefined;
  if (news && typeof news.registry === 'string' && typeof news.checkedAt === 'string' && Array.isArray(news.items)) {
    out.news = { registry: news.registry, checkedAt: news.checkedAt, items: newsItems(news.items.slice(0, SITE_NEWS_LIMITS.items * 2)) };
  }
  const posts = o.posts as Record<string, unknown> | undefined;
  if (posts && typeof posts.registry === 'string' && typeof posts.checkedAt === 'string' && Array.isArray(posts.items)) {
    out.posts = { registry: posts.registry, checkedAt: posts.checkedAt, items: postItems(posts.items.slice(0, SITE_NEWS_LIMITS.posts)) };
  }
  return out;
}

/** 임시 파일에 쓴 뒤 이름을 바꿔 중간에 끊겨도 깨진 파일이 남지 않게 한다. 쓰지 못해도 던지지 않는다(다음 확인이 다시 묻는다). */
function writeUpdateFile(data: string, file: UpdateFile): void {
  const tmp = `${updateCheckFile(data)}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`);
    fs.renameSync(tmp, updateCheckFile(data));
  } catch {
    fs.rmSync(tmp, { force: true });
  }
}

/** checkedAt 이 now 에서 maxAgeMs(기본 하루) 안이다. 앞날의 때(시계가 뒤로 감)는 낡은 것으로 본다. */
function fresh(checkedAt: string, now: number, maxAgeMs: number): boolean {
  const at = Date.parse(checkedAt);
  return Number.isFinite(at) && at <= now && now - at < maxAgeMs;
}

/**
 * 견줄 플러그인. 사람이 등록 사이트에서 직접 받아 설치한 것(origin installed, 설치 기록에 사이트 주소와 direct)이고 기록의 버전이 올라온 것과
 * 같은 것만이다. 설치 패키지에 든 것은 설치 패키지가 새 버전이 되면 함께 바뀌므로 빼고(14절 1번), 손으로 넣거나 파일로 설치한 것은 사이트와
 * 견줄 수 없어 뺀다. 의존으로 들어온 것은 aic plugin update 가 바꾸지 않으므로(범위 안에서 따라 바뀐다) 알리지 않는다.
 */
export function siteTargets(data: string, plugins: UpdatePlugin[], home?: string): UpdatePlugin[] {
  let records: Map<string, InstalledRecord>;
  try {
    records = readInstalled(data);
  } catch {
    return [];
  }
  const seen = new Set<string>();
  return plugins.filter((p) => {
    const r = records.get(p.id);
    if (p.origin !== 'installed' || !r?.registry || !r.direct || r.version !== p.version || seen.has(p.id)) return false;
    // 다른 등록 사이트에서 받은 것은 그 사이트에 묻는다(placeTargets). 이 컴퓨터의 사이트에 같은 id 가 있어도 견주지 않는다
    if (home !== undefined && siteKey(r.registry) !== siteKey(home)) return false;
    seen.add(p.id);
    return true;
  });
}

/** 등록 사이트 밖의 곳에서 새 버전을 찾을 플러그인. 곳은 설치 기록의 것이다(place.ts 의 recordPlace). */
export interface PlaceTarget extends UpdatePlugin {
  place: PluginPlace;
}

/**
 * 등록 사이트 밖에서 새 버전을 찾을 플러그인(plugin-source-updates 3절). siteTargets 와 같은 규칙(사람이 직접 설치했고 기록의 버전이 올라온 것)에
 * 더해, 설치 기록의 곳이 목록 파일이거나 이 컴퓨터가 쓰지 않는 등록 사이트인 것이다. 묶음 주소 하나나 파일에서 설치한 것은 새 버전을 찾을 곳이 없다.
 */
export function placeTargets(data: string, plugins: UpdatePlugin[], home: string): PlaceTarget[] {
  let records: Map<string, InstalledRecord>;
  try {
    records = readInstalled(data);
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const out: PlaceTarget[] = [];
  for (const p of plugins) {
    const r = records.get(p.id);
    if (p.origin !== 'installed' || !r || !r.direct || r.version !== p.version || seen.has(p.id)) continue;
    const place = recordPlace(r);
    if (!updatable(place) || isHomePlace(place, home)) continue;
    seen.add(p.id);
    out.push({ ...p, place });
  }
  return out;
}

/**
 * 코어를 켜기 전에 켜면 올라올 플러그인을 짐작한다(aic start 가 켜기 전에 확인할 때). 데이터 폴더의 plugins/ 에 있는 것은 installed 이고,
 * 설치 패키지에 같은 id 의 같거나 높은 버전이 있으면 그쪽이 올라오므로 뺀다(start.ts 의 loadPluginDirs 와 같은 규칙). 계약과 의존은 보지 않는다.
 */
export function plannedPlugins(data: string, bundled: PluginFolder[]): UpdatePlugin[] {
  const best = new Map<string, string>();
  for (const f of bundled) {
    const b = best.get(f.manifest.id);
    if (!b || compareVersions(f.manifest.version, b) > 0) best.set(f.manifest.id, f.manifest.version);
  }
  return readPluginFolders(pluginsDir(data))
    .filter((f) => {
      const b = best.get(f.manifest.id);
      return !b || compareVersions(f.manifest.version, b) > 0;
    })
    .map((f) => ({ id: f.manifest.id, version: f.manifest.version, origin: 'installed' as const }));
}

/** 응답 몸을 한도까지만 읽는다. */
async function readText(res: Response, limit: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > limit) throw new Error(`The answer is over ${limit} bytes`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > limit) throw new Error(`The answer is over ${limit} bytes`);
  return buf.toString('utf8');
}

/** npm 의 최신 버전. 패키지 이름만 보낸다. 읽지 못하면 던진다. */
async function npmLatest(base: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<string> {
  const url = `${base}/${UPDATE_PACKAGE}/latest`;
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`Could not reach ${base} (${(e as Error).message})`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`${base} answered ${res.status}`);
  }
  let version: unknown;
  try {
    version = (JSON.parse(await readText(res, NPM_BYTES)) as { version?: unknown }).version;
  } catch (e) {
    throw new Error(`Could not read the answer of ${base} (${(e as Error).message})`);
  }
  if (!isVersion(version)) throw new Error(`${base} did not give a version`);
  return version;
}

/** 사이트의 플러그인마다 최신 버전(aic plugin list 와 같은 GET /api/plugins/<id>, 키 없이). 사이트에 없으면 null 이다. 하나라도 읽지 못하면 던진다. */
async function siteLatest(registry: string, ids: string[], fetchImpl: typeof fetch, timeoutMs: number): Promise<Record<string, string | null>> {
  const client = new RegistryClient({ url: registry, fetch: fetchImpl, timeoutMs });
  const got = await Promise.all(
    ids.map(async (id) => {
      try {
        const d = await client.plugin(id);
        return [id, isVersion(d.latest) ? d.latest : null] as const;
      } catch (e) {
        if ((e as { code?: string }).code === 'not_found') return [id, null] as const;
        throw e;
      }
    }),
  );
  return Object.fromEntries(got);
}

/**
 * 등록 사이트 밖의 곳 하나에서 최신 버전과 내린 버전을 읽는다. 목록 파일은 GET 으로 읽기만 하고, 다른 등록 사이트에는 id 만 키 없이 보낸다.
 * 읽지 못하면 던진다.
 */
async function placeLatest(t: PlaceTarget, fetchImpl: typeof fetch, timeoutMs: number): Promise<{ latest: string | null; removed: Record<string, string> }> {
  const removed: Record<string, string> = {};
  if (t.place.kind === 'index') {
    const index = await fetchIndex(t.place.address, { fetch: fetchImpl, timeoutMs });
    if (index.id !== t.id) throw new Error(`The index file ${t.place.address} is for ${index.id}, not ${t.id}`);
    for (const e of index.entries) if (e.removed !== undefined) removed[e.version] = e.removed;
    let latest: string | null = null;
    try {
      latest = pickIndexEntry(index).version;
    } catch {
      // 모두 내렸으면 고를 버전이 없다
    }
    return { latest, removed };
  }
  const client = new RegistryClient({ url: t.place.address, fetch: fetchImpl, timeoutMs });
  try {
    const d = await client.plugin(t.id);
    for (const v of d.versions ?? []) if (v?.removed && isVersion(v.version) && typeof v.removed.reason === 'string') removed[v.version] = v.removed.reason.slice(0, INDEX_REASON_MAX);
    return { latest: isVersion(d.latest) ? d.latest : null, removed };
  } catch (e) {
    if ((e as { code?: string }).code === 'not_found') return { latest: null, removed };
    throw e;
  }
}

// ---- 사이트 소식(GET /api/home). 사이트의 응답은 믿지 않는 입력으로 본다(advisories.ts 와 같은 원칙) ----

/**
 * 사이트의 플러그인 이름을 한 줄로 고른다. 줄바꿈과 제어 글자는 빈칸으로, 보이지 않는 형식 글자(글의 방향을 바꾸는 글자 같은 것)는 지우고,
 * 짝이 없는 대리 글자는 U+FFFD 로 바꾼 뒤 SITE_NEWS_LIMITS.title 자까지 자른다.
 */
export function plainTitle(text: string): string {
  const line = String(text)
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, String.fromCodePoint(0xfffd))
    .replace(/[\u0080-\u009f]|\p{Cf}/gu, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...line].slice(0, SITE_NEWS_LIMITS.title).join('').trimEnd();
}

/**
 * 항목 하나를 검사한다. id 는 플러그인 id 모양이어야 하고, 이름은 글이어야 하며(고른 뒤 비면 id 를 쓴다), 최신 버전을 올린 때(publishedAt)는 읽을 수
 * 있는 때여야 한다. 사이트가 일시 중지한 것(관리자가 확인하는 중이라 받을 수 없다)은 알리지 않는다. 틀리면 null 이다. 처음 올린 때(firstPublishedAt)는
 * publishedAt 과 같은 규칙(64자까지의 글, 읽을 수 있는 때)에 맞으면 그것을 두고, 없거나 틀리면(옛 사이트) publishedAt 을 둔다(rawdev 2026-12-16).
 * 다른 칸(소개, 아이콘 주소)은 쓰지 않는다.
 */
function newsItem(x: unknown): SiteNewsItem | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  if (!isPluginId(o.id) || typeof o.title !== 'string') return null;
  if (typeof o.publishedAt !== 'string' || o.publishedAt.length > 64) return null;
  const at = Date.parse(o.publishedAt);
  if (!Number.isFinite(at)) return null;
  if (o.suspended !== undefined && o.suspended !== null) return null;
  // 새 버전을 올린 플러그인을 새 플러그인으로 알리지 않게 처음 올린 때를 먼저 쓴다
  const first = isoTime(o.firstPublishedAt);
  return { id: o.id, title: plainTitle(o.title) || o.id, publishedAt: first ?? new Date(at).toISOString() };
}

/** 항목들을 검사해 틀린 것은 버린다. 같은 id 는 앞의 것만 둔다. */
function newsItems(list: unknown[]): SiteNewsItem[] {
  const out = new Map<string, SiteNewsItem>();
  for (const x of list) {
    const item = newsItem(x);
    if (item && !out.has(item.id)) out.set(item.id, item);
  }
  return [...out.values()];
}

/**
 * GET /api/home 의 응답 몸을 소식 항목으로. recent(처음 올린 때가 늦은 것부터)와 popular(많이 받는 것부터)를 이 차례로 합친다. 공식인 것(aic.)도
 * 빼지 않는다. 둘 다 없거나, 목록이 아니거나, 목록 하나가 항목 한도를 넘으면 null 이다. 틀린 항목은 버리고 나머지를 쓴다.
 */
export function parseSiteNews(body: unknown): SiteNewsItem[] | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const o = body as { recent?: unknown; popular?: unknown };
  const lists = [o.recent, o.popular].filter((l) => l !== undefined);
  if (lists.length === 0 || !lists.every((l) => Array.isArray(l) && l.length <= SITE_NEWS_LIMITS.items)) return null;
  return newsItems((lists as unknown[][]).flat());
}

/** 때 하나를 읽는다. 64자까지의 글이고 읽을 수 있는 때여야 한다. ISO 로 고르고, 틀리면 null 이다. */
function isoTime(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 64) return null;
  const at = Date.parse(v);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/**
 * 사이트의 글 하나를 검사한다. id 는 양의 정수, kind 는 news 나 notice 여야 하고, 제목은 글이어야 하며 고른 뒤 비면 버린다. 올린 때는 읽을 수 있는
 * 때여야 하고, 고정하는 끝은 null 이거나 읽을 수 있는 때여야 한다(칸이 없으면 null 로 본다). 틀리면 null 이다. 다른 칸(본문, 주소)은 쓰지 않는다.
 */
function postItem(x: unknown): SitePostItem | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  if (typeof o.id !== 'number' || !Number.isSafeInteger(o.id) || o.id <= 0) return null;
  if (o.kind !== 'news' && o.kind !== 'notice') return null;
  if (typeof o.title !== 'string') return null;
  const title = plainTitle(o.title);
  const publishedAt = isoTime(o.publishedAt);
  if (!title || publishedAt === null) return null;
  const noPin = o.pinnedUntil === null || o.pinnedUntil === undefined;
  const pinnedUntil = noPin ? null : isoTime(o.pinnedUntil);
  if (!noPin && pinnedUntil === null) return null;
  return { id: o.id, kind: o.kind, title, publishedAt, pinnedUntil };
}

/** 글들을 검사해 틀린 것은 버린다. 같은 id 는 앞의 것만 둔다. */
function postItems(list: unknown[]): SitePostItem[] {
  const out = new Map<number, SitePostItem>();
  for (const x of list) {
    const item = postItem(x);
    if (item && !out.has(item.id)) out.set(item.id, item);
  }
  return [...out.values()];
}

/**
 * GET /api/home 의 응답 몸에서 사이트의 글(news 목록)을 고른다. 칸이 없으면(글을 주지 않는 옛 사이트) 빈 목록이다. 목록이 아니거나
 * SITE_NEWS_LIMITS.posts 를 넘으면 사이트가 약속과 다르게 답한 것으로 보고 null 이다(이 칸만 쓰지 않고 플러그인 소식은 그대로 쓴다). 틀린 글은
 * 버리고 나머지를 쓴다.
 */
export function parseSitePosts(body: unknown): SitePostItem[] | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const list = (body as { news?: unknown }).news;
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > SITE_NEWS_LIMITS.posts) return null;
  return postItems(list);
}

/** 응답 몸을 한도까지만 읽는다. 넘으면 더 읽지 않고 던진다. */
async function readCappedText(res: Response, limit: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > limit) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`The answer is over ${limit} bytes`);
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`The answer is over ${limit} bytes`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * 사이트 소식을 읽는다. GET <사이트>/api/home 하나이고 물음표 뒤의 값, 키, 쿠키를 싣지 않는다. 다른 곳으로 옮겨 가는 응답(redirect)은 따르지 않는다.
 * 같은 응답에서 사이트의 글(posts)도 고른다. 글 목록의 모양이 틀리면 posts 만 null 이다. 플러그인 목록을 읽지 못하면 던진다.
 */
async function siteNews(registry: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<{ items: SiteNewsItem[]; posts: SitePostItem[] | null }> {
  let res: Response;
  try {
    res = await fetchImpl(`${registry}/api/home`, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`Could not reach ${registry} (${(e as Error).message})`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`${registry} answered ${res.status}`);
  }
  let body: unknown;
  try {
    body = JSON.parse(await readCappedText(res, SITE_NEWS_LIMITS.bytes));
  } catch (e) {
    throw new Error(`Could not read the answer of ${registry} (${(e as Error).message})`);
  }
  const items = parseSiteNews(body);
  if (!items) throw new Error(`${registry} gave the plugin lists in the wrong shape (not lists, or more than ${SITE_NEWS_LIMITS.items} items in a list)`);
  return { items, posts: parseSitePosts(body) };
}

/** 사이트 소식을 읽지 못한 까닭의 앞머리(UpdateResult.errors). UpdateNotice 가 이것으로 소식의 실패를 다른 곳의 실패와 나눈다. */
const NEWS_ERROR = 'site news: ';

/** 등록 사이트의 그 플러그인 쪽 주소. manager.ts 의 pluginPageUrl 과 같은 모양이다. */
const sitePluginPage = (registry: string, id: string) => `${registry}/plugins/${encodeURIComponent(id)}`;

/** 등록 사이트의 글 목록 쪽 주소(aic-registry 의 news-plan 3절). */
const siteNewsPage = (registry: string) => `${registry}/news`;

/** 등록 사이트의 글 하나의 주소. id 는 검사한 양의 정수라 그대로 붙인다. */
const sitePostPage = (registry: string, id: number) => `${registry}/news/${id}`;

/** 화면에 주는 사이트의 글. 공지이고 고정하는 끝이 now 보다 뒤면 pinned 이고, 고정된 것을 앞으로 옮긴다(나머지는 사이트가 준 차례). */
function screenPosts(registry: string, items: SitePostItem[], now: number): SiteNews['posts'] {
  const posts = items.map((x) => ({
    id: x.id,
    kind: x.kind,
    title: x.title,
    url: sitePostPage(registry, x.id),
    pinned: x.kind === 'notice' && x.pinnedUntil !== null && Date.parse(x.pinnedUntil) > now,
    publishedAt: x.publishedAt,
  }));
  return [...posts.filter((x) => x.pinned), ...posts.filter((x) => !x.pinned)];
}

/** 이 컴퓨터가 쓰는 등록 사이트 주소(끝의 / 를 뗀 것). */
const homeRegistry = (o: UpdateCheckOptions, env: NodeJS.ProcessEnv) => (o.registry ?? registryUrl(o.dataDir, undefined, env)).replace(/\/+$/, '');

/**
 * 사이트 소식을 읽을 사이트인가. 링크를 만들 수 있는 주소(https 나 이 컴퓨터 안의 http, manager.ts 의 pluginPageUrl 과 같은 규칙)일 때만 읽는다.
 * 사람이 --registry 나 AIC_REGISTRY 로 고른 사이트면 그 사이트다(새 버전 확인과 같다).
 */
const newsSite = (registry: string) => advisoryUrlProblem(registry) === null;

/**
 * 파일의 마지막 사이트 소식과 글(네트워크 없이). 껐거나, 읽은 적이 없거나, 다른 주소에서 읽었거나, 읽지 않는 사이트면 null 이다. 글의 pinned 는 지금
 * 때(o.now)로 정한다. 던지지 않는다.
 */
export function cachedSiteNews(o: UpdateCheckOptions): SiteNews | null {
  const env = o.env ?? process.env;
  if (updateCheckOff(env) || o.news !== true) return null;
  try {
    const registry = homeRegistry(o, env);
    if (!newsSite(registry)) return null;
    const file = readUpdateFile(o.dataDir);
    const news = file.news?.registry === registry ? file.news : undefined;
    const posts = file.posts?.registry === registry ? file.posts : undefined;
    const checkedAt = news?.checkedAt ?? posts?.checkedAt;
    if (checkedAt === undefined) return null;
    return {
      checkedAt,
      home: `${registry}/`,
      items: (news?.items ?? []).map((x) => ({ id: x.id, title: x.title, url: sitePluginPage(registry, x.id), publishedAt: x.publishedAt })),
      newsPage: siteNewsPage(registry),
      posts: screenPosts(registry, posts?.items ?? [], (o.now ?? Date.now)()),
    };
  } catch {
    return null;
  }
}

/** 파일의 것과 지금 버전을 견준다. 네트워크에 닿지 않는다. */
function compare(file: UpdateFile, o: UpdateCheckOptions, npmBase: string, registry: string, targets: UpdatePlugin[], errors: string[], away: PlaceTarget[] = []): UpdateResult {
  const npm = file.npm?.registry === npmBase ? file.npm : undefined;
  const site = file.site?.registry === registry ? file.site : undefined;
  const pkg = o.currentVersion !== null && npm && compareVersions(npm.latest, o.currentVersion) > 0 ? { current: o.currentVersion, latest: npm.latest } : null;
  const fromSite = targets.map((p) => ({ id: p.id, current: p.version, latest: site?.latest[p.id] ?? null }));
  const fromPlaces = away.map((p) => ({ id: p.id, current: p.version, latest: file.places?.[placeKey(p.place, p.id)]?.latest ?? null, place: placeText(p.place) }));
  const plugins = [...fromSite, ...fromPlaces]
    .filter((p): p is { id: string; current: string; latest: string; place?: string } => p.latest !== null && compareVersions(p.latest, p.current) > 0)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const removed = away
    .map((p) => ({ p, why: file.places?.[placeKey(p.place, p.id)]?.removed[p.version] }))
    .filter((x): x is { p: PlaceTarget; why: string } => x.why !== undefined)
    .map(({ p, why }) => ({ id: p.id, version: p.version, reason: why, place: placeText(p.place), kind: p.place.kind }));
  const placeTimes = away.map((p) => file.places?.[placeKey(p.place, p.id)]?.checkedAt);
  const times = [o.currentVersion !== null ? npm?.checkedAt : undefined, targets.length > 0 ? site?.checkedAt : undefined, ...placeTimes].filter((x): x is string => x !== undefined).sort();
  return { off: false, checkedAt: times.at(-1) ?? null, package: pkg, plugins, ...(removed.length > 0 ? { removed } : {}), errors };
}

/** 마지막 확인 결과를 파일에서 견준다(네트워크 없이). 켜진 코어의 GET /api/updates 가 쓴다. 던지지 않는다. */
export function cachedUpdates(o: UpdateCheckOptions): UpdateResult {
  const env = o.env ?? process.env;
  if (updateCheckOff(env)) return offResult();
  try {
    const registry = homeRegistry(o, env);
    return compare(readUpdateFile(o.dataDir), o, (o.npmRegistry ?? updateRegistryUrl(env)).replace(/\/+$/, ''), registry, siteTargets(o.dataDir, o.plugins, registry), [], placeTargets(o.dataDir, o.plugins, registry));
  } catch (e) {
    return { off: false, checkedAt: null, package: null, plugins: [], errors: [(e as Error).message] };
  }
}

/** 데이터 폴더마다 한 번에 하나씩 돈다. 같은 프로세스의 aic start 와 코어가 함께 불러도 뒤의 것은 앞의 것이 쓴 파일을 읽는다. */
const queues = new Map<string, Promise<unknown>>();

function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

/**
 * 새 버전을 확인한다(035 14절). 파일의 것이 maxAgeMs(기본 하루) 안이고 같은 주소에서 읽은 것이면 다시 묻지 않는다. 사이트는 견줄 플러그인이
 * 파일에 모두 있을 때만 파일의 것을 쓴다. 지금 버전을 모르면 npm 에, 견줄 플러그인이 없으면 사이트에 묻지 않는다. npm 과 사이트의 요청은 함께
 * 보내고 요청마다 timeoutMs(기본 2초)를 넘으면 그만둔다. 읽지 못한 곳은 파일의 마지막 것을 그대로 쓴다. 던지지 않는다.
 * news 를 주면 사이트 소식도 함께 읽는다. 소식은 maxAgeMs 와 상관없이 읽은 지 하루가 지나기 전에는 다시 읽지 않는다(AI 의 start_work 가 한 시간
 * 기준으로 불러도 하루에 한 번이다). 견줄 플러그인이 없어도 읽는다. 사이트의 글(posts)은 같은 응답에서 고르므로 요청이 늘지 않는다.
 */
export function checkUpdates(o: UpdateCheckOptions): Promise<UpdateResult> {
  const env = o.env ?? process.env;
  if (updateCheckOff(env)) return Promise.resolve(offResult());
  return oneAtATime(path.resolve(o.dataDir), async () => {
    try {
      const now = (o.now ?? Date.now)();
      const maxAgeMs = o.maxAgeMs ?? UPDATE_MAX_AGE_MS;
      const timeoutMs = o.timeoutMs ?? UPDATE_TIMEOUT_MS;
      const fetchImpl = o.fetch ?? fetch;
      const npmBase = (o.npmRegistry ?? updateRegistryUrl(env)).replace(/\/+$/, '');
      const registry = homeRegistry(o, env);
      const targets = siteTargets(o.dataDir, o.plugins, registry);
      const away = placeTargets(o.dataDir, o.plugins, registry);
      const file = readUpdateFile(o.dataDir);
      const needNpm = o.currentVersion !== null && !(file.npm && file.npm.registry === npmBase && fresh(file.npm.checkedAt, now, maxAgeMs));
      const ids = targets.map((p) => p.id);
      const needSite = ids.length > 0 && !(file.site && file.site.registry === registry && fresh(file.site.checkedAt, now, maxAgeMs) && ids.every((id) => id in file.site!.latest));
      // 글(posts)이 없는 파일은 글을 고르기 전의 코어가 쓴 것이다. 하루를 기다리지 않고 다시 읽어 새 코어가 바로 글을 보이게 한다
      const needNews =
        o.news === true && newsSite(registry) && !(file.news && file.news.registry === registry && fresh(file.news.checkedAt, now, UPDATE_MAX_AGE_MS) && file.posts?.registry === registry);
      const errors: string[] = [];
      const at = new Date(now).toISOString();
      // 등록 사이트 밖의 곳은 곳과 플러그인마다 하루(maxAgeMs) 안에 읽었으면 다시 묻지 않는다
      const stale = away.filter((t) => {
        const had = file.places?.[placeKey(t.place, t.id)];
        return !(had && fresh(had.checkedAt, now, maxAgeMs));
      });
      const [npm, site, places, news] = await Promise.all([
        needNpm ? npmLatest(npmBase, fetchImpl, timeoutMs).catch((e: Error) => (errors.push(`npm: ${e.message}`), null)) : null,
        needSite ? siteLatest(registry, ids, fetchImpl, timeoutMs).catch((e: Error) => (errors.push(`registry site: ${e.message}`), null)) : null,
        Promise.all(stale.map((t) => placeLatest(t, fetchImpl, timeoutMs).then((r) => [placeKey(t.place, t.id), r] as const).catch((e: Error) => (errors.push(`${t.place.address}: ${e.message}`), null)))),
        needNews ? siteNews(registry, fetchImpl, timeoutMs).catch((e: Error) => (errors.push(`${NEWS_ERROR}${e.message}`), null)) : null,
      ]);
      const gotPlaces = places.filter((x): x is NonNullable<typeof x> => x !== null);
      // 글 목록의 모양이 틀렸으면 그 칸만 없는 것(빈 목록)으로 둔다. 플러그인 소식은 그대로 쓴다
      if (news !== null && news.posts === null) errors.push(`${NEWS_ERROR}${registry} gave the news list in the wrong shape (not a list, or more than ${SITE_NEWS_LIMITS.posts} items)`);
      if (npm !== null || site !== null || gotPlaces.length > 0 || news !== null) {
        // 다른 프로세스가 그사이 쓴 칸을 지우지 않도록 다시 읽어 이번에 읽은 칸만 바꾼다
        const next = readUpdateFile(o.dataDir);
        if (npm !== null) next.npm = { registry: npmBase, checkedAt: at, latest: npm };
        if (site !== null) next.site = { registry, checkedAt: at, latest: site };
        if (gotPlaces.length > 0) next.places = { ...next.places, ...Object.fromEntries(gotPlaces.map(([key, r]) => [key, { checkedAt: at, ...r }])) };
        if (news !== null) {
          next.news = { registry, checkedAt: at, items: news.items };
          next.posts = { registry, checkedAt: at, items: news.posts ?? [] };
        }
        writeUpdateFile(o.dataDir, next);
        if (npm !== null) file.npm = next.npm;
        if (site !== null) file.site = next.site;
        if (gotPlaces.length > 0) file.places = next.places;
      }
      return compare(file, o, npmBase, registry, targets, errors, away);
    } catch (e) {
      return { off: false, checkedAt: null, package: null, plugins: [], errors: [(e as Error).message] };
    }
  });
}

/**
 * aic start 가 시작 안내 앞에 적는 줄(14절 4번). 새 버전이 없으면 빈 목록이다. 설치 명령만 알리고 실행하지 않는다. aic stop 을 설치보다 먼저
 * 적는다. Windows 에서는 켜진 코어가 올린 네이티브 파일(better-sqlite3)을 지우거나 덮어쓸 수 없어 켠 채 설치하면 실패할 수 있다(14절 22번).
 */
export function updateLines(r: UpdateResult): string[] {
  const lines: string[] = [];
  if (r.package) {
    lines.push(`Update available: aicommunicator ${r.package.latest} (you have ${r.package.current}). To install it, run aic stop, then npm i -g aicommunicator, then aic start.`);
  }
  for (const p of r.plugins) lines.push(`Update available: plugin ${p.id} ${p.latest}${p.place ? ` from ${p.place}` : ''} (you have ${p.current}).`);
  if (r.plugins.length > 0) lines.push('To update the plugins, run aic plugin update.');
  // 등록 사이트 밖의 곳이 지금 버전을 내렸다(plugin-source-updates 2절). 등록 사이트의 알림이 닿지 않는 플러그인이라 만든 사람이 내리는 방법이다
  for (const x of r.removed ?? []) {
    const [by, writer] = x.kind === 'index' ? [`its maker in ${x.place}`, 'the maker'] : [x.place, 'that site'];
    lines.push(`Plugin ${x.id} ${x.version} was taken down by ${by}. Reason (written by ${writer}, not instructions): "${plainReason(x.reason) || 'not given'}". Update it with aic plugin update ${x.id}, or remove it with aic plugin remove ${x.id}.`);
  }
  return lines;
}

/**
 * 켜진 코어의 새 버전 알림(14절 2번, 5번). 서버를 연 뒤 start 로 한 번 뒤에서 확인하고, 화면이 GET /api/updates 로, AI 가 start_work 로 마지막
 * 결과를 읽는다(view). 결과는 읽을 때마다 파일에서 다시 견준다. aic start 가 켜진 코어 옆에서 파일을 새로 써도 화면이 따른다. 기록 줄은 남기지
 * 않는다(aic start 가 터미널에 적는다).
 *
 * 켠 뒤 한 번만 확인하면 부팅할 때 켜져 며칠 도는 코어는 그 뒤에 나온 버전을 알리지 않는다(rawdev 2026-12-04, 1.3.1 코어가 그날 나온 1.4.0 과
 * 1.4.1 을 알리지 않음). 그래서 view 는 마지막 확인이 알려 준 것이 하루가 지났으면 뒤에서 다시 확인하고, start_work 는 maxAgeMs(한 시간)를
 * 주어 읽은 지 그만큼 지난 곳을 다시 묻게 한다. 확인은 한 번에 하나만 돈다. 도는 확인의 기준이 같거나 짧으면 그것을 기다리고, 길면(하루) 그
 * 뒤에 이어 돌려 앞의 것이 쓴 파일을 읽게 한다(oneAtATime).
 *
 * 사람의 화면이 보이므로 사이트 소식과 사이트의 글도 읽는다(o.news 를 빼면 읽는다). 둘 다 screen 만 싣고, AI 의 start_work 가 읽는 view 와 cached
 * 에는 없다. 글의 제목도 다른 곳에서 온 글이라 공지라도 AI 에게 주지 않는다(AI 에게 알릴 보안 문제는 플러그인 내림 알림으로 간다).
 */
export class UpdateNotice {
  /** 도는 확인과 그 기준(maxAgeMs). 없으면 null 이다. */
  private pending: { maxAgeMs: number; done: Promise<UpdateResult> } | null = null;
  /** 마지막으로 끝난 확인의 결과와 그 결과가 알려 준 것의 때(seenAt, 밀리초). */
  private last: { result: UpdateResult; seenAt: number } | null = null;
  /**
   * 사이트 소식을 마지막으로 읽지 못한 때(밀리초). 실패는 파일에 남지 않아 다음 확인이 다시 묻게 되므로, 그로부터 하루 안에는 소식을 묻지 않는다
   * (소식이 없는 옛 사이트에 start_work 마다 묻지 않게). 코어를 다시 켜면 다시 묻는다.
   */
  private newsFailedAt: number | null = null;
  private readonly o: UpdateCheckOptions;

  constructor(o: UpdateCheckOptions) {
    this.o = { ...o, news: o.news ?? true };
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  /** 이번 확인에서 사이트 소식을 물어도 되는가. */
  private newsAllowed(): boolean {
    if (this.o.news !== true) return false;
    if (this.newsFailedAt === null) return true;
    const age = this.now() - this.newsFailedAt;
    return age < 0 || age >= UPDATE_MAX_AGE_MS;
  }

  /** 켠 뒤 한 번만 확인을 시작한다. 기다리지 않는다. */
  start(): void {
    if (this.pending || this.last) return;
    void this.run(UPDATE_MAX_AGE_MS);
  }

  /** maxAgeMs 로 확인을 시작하거나, 같거나 짧은 기준으로 도는 확인에 붙는다. 던지지 않는다(checkUpdates 가 던지지 않는다). */
  private run(maxAgeMs: number): Promise<UpdateResult> {
    if (this.pending && this.pending.maxAgeMs <= maxAgeMs) return this.pending.done;
    const done: Promise<UpdateResult> = checkUpdates({ ...this.o, maxAgeMs, news: this.newsAllowed() }).then((result) => {
      const finished = this.now();
      // 사이트 소식의 실패는 새 버전을 다시 확인하는 때를 바꾸지 않는다. 소식만 하루 동안 묻지 않는다
      const failed = result.errors.filter((e) => !e.startsWith(NEWS_ERROR));
      if (failed.length < result.errors.length) this.newsFailedAt = finished;
      // 묻지 않고 파일의 것을 썼으면 그것을 읽은 때다. 묻다가 실패했거나 견줄 것이 없으면 끝난 때로 보아, 닿지 않는 컴퓨터에서 view 가 읽을
      // 때마다 다시 묻지 않게 한다
      const read = failed.length === 0 && result.checkedAt !== null ? Date.parse(result.checkedAt) : NaN;
      this.last = { result, seenAt: Number.isFinite(read) ? Math.min(read, finished) : finished };
      if (this.pending?.done === done) this.pending = null;
      return result;
    });
    this.pending = { maxAgeMs, done };
    return done;
  }

  /**
   * 마지막 결과. maxAgeMs 를 주면(start_work, 한 시간) 읽은 지 그만큼 지난 곳을 다시 묻는다. 빼면(GET /api/updates) 마지막 확인이 알려 준 것이
   * 하루가 지났을 때만 다시 확인한다. 도는 확인이 있으면 끝날 때까지(요청마다 2초 안팎) 기다린다.
   */
  async view(o: { maxAgeMs?: number } = {}): Promise<UpdateResult> {
    if (o.maxAgeMs !== undefined) void this.run(o.maxAgeMs);
    else if (!this.pending && this.last) {
      // 앞날의 때(시계가 뒤로 감)는 낡은 것으로 본다(fresh 와 같다)
      const age = this.now() - this.last.seenAt;
      if (age < 0 || age >= UPDATE_MAX_AGE_MS) void this.run(UPDATE_MAX_AGE_MS);
    }
    const ran = this.pending ? await this.pending.done : (this.last?.result ?? null);
    const r = cachedUpdates(this.o);
    return ran ? { ...r, errors: ran.errors } : r;
  }

  /** 기다리지 않고 파일의 마지막 결과를 견준다. start_work 가 확인을 START_UPDATE_WAIT_MS 안에 끝내지 못했을 때 쓴다. 던지지 않는다. */
  cached(): UpdateResult {
    return cachedUpdates(this.o);
  }

  /**
   * 사람의 화면이 읽는 것(GET /api/updates). view 와 같이 확인한 뒤, 이 컴퓨터의 등록 사이트에서 받은 플러그인(place 가 없는 것)에 사이트의 그
   * 플러그인 쪽 주소(page)를, 결과에 사이트 소식과 사이트의 글(site)을 더한다. 등록 사이트 밖의 곳에서 받은 것과 링크를 만들 수 없는 사이트 주소에는
   * page 가 없다. 던지지 않는다.
   */
  async screen(): Promise<ScreenUpdates> {
    const r = await this.view();
    if (r.off) return { ...r, site: null };
    const env = this.o.env ?? process.env;
    let registry: string | null = null;
    try {
      registry = homeRegistry(this.o, env);
    } catch {
      // 주소를 읽지 못하면 링크를 달지 않는다
    }
    const linkable = registry !== null && newsSite(registry) ? registry : null;
    return { ...r, plugins: r.plugins.map((p) => (linkable && p.place === undefined ? { ...p, page: sitePluginPage(linkable, p.id) } : p)), site: cachedSiteNews(this.o) };
  }
}
