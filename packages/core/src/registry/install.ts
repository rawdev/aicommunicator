// 플러그인 설치, 바꾸기, 지우기(036 6절, 14.3절). aic 명령과 호스트 화면의 [설치], [맞추기] 가 같은 함수를 부른다. 코어는 켤 때만
// 플러그인을 읽으므로 여기서 바꾼 것은 다시 켠 뒤에 올라온다.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  compareVersions,
  isFileName,
  isPluginId,
  isPluginPath,
  isPrerelease,
  isVersion,
  packBundle,
  protocolAccepts,
  PROTOCOL_VERSION,
  readBundle,
  satisfies,
  sha256Hex,
  type Bundle,
  type Manifest,
} from '../../../manifest/src/index.ts';
import { AIC_UPDATE_HINT, AIC_VERSION, aicNeeded, aicNeedText } from '../aic-version.ts';
import { checkPluginDescription, pluginMaker, type PluginMaker } from '../engine/engine.ts';
import { pluginRequires, runsOnThisOs, type PluginRunner } from '../runner/runner.ts';
import { currentPlugin } from '../store/store.ts';
import type { RegistryClient, VersionInfo } from './client.ts';
import {
  pluginFolderName,
  pluginsDir,
  readInstalled,
  readPluginFolders,
  writeInstalled,
  type InstalledRecord,
  type PluginFolder,
} from './installed.ts';
import { downloadClientHeader, type DownloadStats, type DownloadVia } from './usage-stats.ts';

export interface PluginEnv {
  /** 데이터 폴더. 설치는 그 안의 plugins/ 에 한다. */
  data: string;
  /** 설치 패키지에 든 플러그인(소스로 켤 때는 저장소의 packages/). */
  bundled: PluginFolder[];
  /** 주면 설치 전에 논리를 격리 실행기에 올려 describe() 가 답하는지 본다. */
  runner?: PluginRunner;
  /** 사용 통계를 켠 동안 묶음 받기의 X-AIC-Client 머리글에 넣는 aic 버전과 AI 앱 이름(usage-stats.ts). 받는 까닭(via)은 applyPlan 이 받는다. */
  stats?: Omit<DownloadStats, 'via'>;
}

/** 사람이 고른 것. version 을 주면 바로 그 버전이다. */
export interface Wanted {
  id: string;
  version?: string;
}

export interface PlanItem {
  id: string;
  /** 지금 설치된 버전. 없으면 새로 설치한다. */
  from?: string;
  to: VersionInfo & { manifest: Manifest };
  /** 사람이 고른 것이면 true, 의존으로 들어오면 false. */
  direct: boolean;
  /**
   * 만든 곳(engine.ts 의 pluginMaker). 사이트에서 받으므로 aic. 이면 official, 아니면 id 의 앞부분이 올린 계정인 account 다. 설치 전
   * 확인 안내(registry.md 6절)를 호스트 화면과 aic 명령이 이것으로 정한다.
   */
  maker: PluginMaker;
}

export interface Plan {
  items: PlanItem[];
  /** 하나라도 있으면 설치하지 않는다. */
  problems: string[];
  /** 설치하기 전에 사람에게 보이고 묻는다. */
  warnings: string[];
  /** 할 일이 없는 까닭(이미 최신 같은 것). */
  notes: string[];
}

export interface PlanOptions {
  /** 이미 설치된 것도 새 버전으로 바꾼다(aic plugin update). */
  update?: boolean;
  /** 낮은 버전으로 바꾸기를 허락한다(036 6절). */
  force?: boolean;
  /** 의존이 아니라 사람이 고른 것으로 적는다. 빼면 wanted 에 든 것이 그렇다. */
  direct?: Set<string>;
  /**
   * 곳을 이 사이트로 바꾸는 것(aic plugin update <id> --registry, plugin-source-updates). 같은 버전이어도 이 사이트의 묶음으로 다시 받아 설치 기록에
   * 이 사이트를 적는다.
   */
  move?: Set<string>;
}

/** 지금 이 데이터 폴더에서 쓰이는 버전들. 설치된 것과 설치 패키지에 든 것 가운데 높은 쪽을 코어가 올린다(036 7절 1번). */
function currentVersions(env: PluginEnv) {
  const installed = new Map(readPluginFolders(pluginsDir(env.data)).map((f) => [f.manifest.id, f.manifest]));
  const bundled = new Map(env.bundled.map((f) => [f.manifest.id, f.manifest]));
  const effective = (id: string): string | undefined => {
    const a = installed.get(id)?.version;
    const b = bundled.get(id)?.version;
    if (!a) return b;
    if (!b) return a;
    return compareVersions(a, b) >= 0 ? a : b;
  };
  return { installed, bundled, effective };
}

/**
 * 고를 수 있는 버전 가운데 하나(API.md 5절 순서). 내려진 것, 계약이 맞지 않는 것, requires.aic 가 이 AIC 보다 높은 것은 빼고, 정식 버전,
 * 미리보기, "쓰지 말라" 표시 차례다. checkAic 가 false 면 AIC 버전은 보지 않는다. AIC 를 업데이트하면 고를 수 있는 버전을 알리는 데 쓴다.
 */
function pick(versions: VersionInfo[], ranges: string[], allowDeprecated: boolean, checkAic = true): (VersionInfo & { manifest: Manifest }) | null {
  const fits = versions.filter(
    (v): v is VersionInfo & { manifest: Manifest } =>
      v.removed === null &&
      v.manifest !== null &&
      (v.manifest.protocol === undefined || protocolAccepts(v.manifest.protocol, PROTOCOL_VERSION)) &&
      (!checkAic || aicNeeded(v.manifest.requires) === null) &&
      ranges.every((r) => satisfies(v.version, r)),
  );
  const best = (list: typeof fits) => list.sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
  const live = fits.filter((v) => v.deprecated === null);
  return best(live.filter((v) => !isPrerelease(v.version))) ?? best(live.filter((v) => isPrerelease(v.version))) ?? (allowDeprecated ? best(fits) : null);
}

/**
 * AIC 가 낮아 고르지 못한 버전의 한 문장. AIC 버전을 보지 않고 고른 버전(above 를 주면 그보다 높은 것만)의 requires.aic 가 이 AIC 보다 높으면 그
 * 버전, 필요한 AIC 버전, 업데이트하는 방법이고, 아니면 null 이다. 맞는 버전이 없을 때와 이미 최신이라고 알릴 때 붙인다.
 */
function aicBlocked(id: string, versions: VersionInfo[], ranges: string[], above?: string): string | null {
  const v = pick(versions, ranges, false, false);
  if (!v || (above !== undefined && compareVersions(v.version, above) <= 0)) return null;
  const need = aicNeeded(v.manifest.requires);
  return need === null ? null : `${id} ${v.version} ${aicNeedText(need)}. ${AIC_UPDATE_HINT}`;
}

/**
 * 설치할 것을 정한다(036 6절 "의존", "호환", "낮은 버전으로 바꾸기"). 사이트에서 버전 정보만 읽고 파일은 받지 않는다. 의존은
 * 이미 쓰이는 버전이 범위에 맞으면 그대로 두고, 맞지 않으면 모든 범위에 맞는 가장 높은 버전을 고른다. 두 플러그인이 같은
 * 플러그인의 겹치지 않는 범위를 요구하면 어느 것이 부딪히는지 problems 에 적는다.
 */
export async function planInstall(client: RegistryClient, env: PluginEnv, wanted: Wanted[], opts: PlanOptions = {}): Promise<Plan> {
  const plan: Plan = { items: [], problems: [], warnings: [], notes: [] };
  const cur = currentVersions(env);
  const details = new Map<string, VersionInfo[]>();
  const versionsOf = async (id: string) => {
    let v = details.get(id);
    if (!v) {
      v = (await client.plugin(id)).versions;
      details.set(id, v);
    }
    return v;
  };
  const explicit = new Map(wanted.filter((w) => w.version).map((w) => [w.id, w.version!]));
  const direct = opts.direct ?? new Set(wanted.map((w) => w.id));
  /** id 마다 누가 어떤 범위를 요구하는지. */
  const constraints = new Map<string, Array<{ range: string; by: string }>>();
  const chosen = new Map<string, VersionInfo & { manifest: Manifest }>();
  const queue = wanted.map((w) => w.id);

  for (let guard = 0; queue.length > 0; guard += 1) {
    if (guard > 1000) {
      plan.problems.push('Stopped while resolving dependencies. Some ranges keep changing each other');
      break;
    }
    const id = queue.shift()!;
    if (currentPlugin(id) !== id) {
      plan.notes.push(`${id} is now ${currentPlugin(id)}, which comes with AIC, so it is not installed`);
      continue;
    }
    const ranges = constraints.get(id) ?? [];
    const need = ranges.map((c) => c.range);
    const now = cur.effective(id);
    const isWanted = wanted.some((w) => w.id === id);
    let pickV: (VersionInfo & { manifest: Manifest }) | null;
    if (explicit.has(id)) {
      const version = explicit.get(id)!;
      const v = (await versionsOf(id)).find((x) => x.version === version);
      if (!v) {
        plan.problems.push(`${id} ${version} is not on the site`);
        continue;
      }
      if (v.removed) {
        plan.problems.push(`${id} ${version} is a version the site took down: ${v.removed.reason}`);
        continue;
      }
      if (v.manifest?.protocol !== undefined && !protocolAccepts(v.manifest.protocol, PROTOCOL_VERSION)) {
        plan.problems.push(`${id} ${version} was made for core contract version ${v.manifest.protocol}, and this core is ${PROTOCOL_VERSION}`);
        continue;
      }
      const needAic = aicNeeded(v.manifest?.requires);
      if (needAic !== null) {
        plan.problems.push(`${id} ${version} ${aicNeedText(needAic)}. ${AIC_UPDATE_HINT}`);
        continue;
      }
      const bad = ranges.filter((c) => !satisfies(version, c.range));
      if (bad.length > 0) {
        plan.problems.push(`${id} ${version} does not match ${bad.map((c) => `${c.range} required by ${c.by}`).join(', ')}`);
        continue;
      }
      pickV = v as VersionInfo & { manifest: Manifest };
    } else {
      // 이미 쓰이는 버전이 모든 범위에 맞고, 새 버전으로 바꾸라는 것이 아니면 그대로 둔다
      const keep = now !== undefined && need.every((r) => satisfies(now, r)) && !(isWanted && opts.update);
      if (keep && !chosen.has(id)) {
        if (isWanted) plan.notes.push(`${id} ${now} is already installed`);
        continue;
      }
      const versions = await versionsOf(id);
      pickV = pick(versions, need, false);
      if (!pickV) {
        // AIC 가 낮아 고르지 못했으면 필요한 AIC 버전과 업데이트하는 방법을 붙인다
        const blocked = aicBlocked(id, versions, need);
        plan.problems.push(
          (ranges.length > 0
            ? `No version of ${id} matches all of ${ranges.map((c) => `${c.range} required by ${c.by}`).join(', ')} and this core (contract version ${PROTOCOL_VERSION}, AIC ${AIC_VERSION})`
            : `No version of ${id} matches this core (contract version ${PROTOCOL_VERSION}, AIC ${AIC_VERSION})`) + (blocked ? `. ${blocked}` : ''),
        );
        continue;
      }
      const again = opts.move?.has(id) && now !== undefined && compareVersions(pickV.version, now) === 0;
      if (now !== undefined && compareVersions(pickV.version, now) <= 0 && need.every((r) => satisfies(now, r)) && !again) {
        // 더 높은 버전이 있지만 이 AIC 가 낮아 고르지 못했으면 그것도 알린다. 새 버전 알림(updates.ts)은 사이트의 최신 버전을 그대로 알리기 때문이다
        const blocked = isWanted ? aicBlocked(id, versions, need, now) : null;
        if (isWanted) plan.notes.push(`${id} ${now} is already the latest${blocked ? ` this AIC can use. ${blocked}` : ''}`);
        chosen.delete(id);
        continue;
      }
    }
    chosen.set(id, pickV);
    for (const [dep, range] of Object.entries(pickV.manifest.dependencies ?? {})) {
      const list = constraints.get(dep) ?? [];
      const by = `${id} ${pickV.version}`;
      // 같은 플러그인의 옛 버전이 남긴 범위는 지운다
      const rest = list.filter((c) => !c.by.startsWith(`${id} `));
      rest.push({ range, by });
      constraints.set(dep, rest);
      const got = chosen.get(dep);
      if (!got || !satisfies(got.version, range)) queue.push(dep);
    }
  }

  for (const [id, to] of chosen) {
    // 사이트의 답은 믿지 않는 입력이다. id 나 버전의 모양이 틀리면 받아도 묶음 검사(verifyBundle 과 버전 확인)에서 맞지 않아 설치되지 않으므로
    // 먼저 거절한다. 화면과 aic 명령이 이 둘로 사람이 복사하는 aic plugin inspect 명령을 만들기 때문이기도 하다(registry.md 6절)
    if (!isPluginId(id) || !isVersion(to.version)) {
      plan.problems.push(`The site gave a plugin id or version that is not in a valid shape: ${JSON.stringify(id)} ${JSON.stringify(to.version)}`);
      continue;
    }
    const from = cur.installed.get(id)?.version;
    const fromManifest = cur.installed.get(id);
    if (from !== undefined && compareVersions(to.version, from) < 0) {
      if (!opts.force) {
        plan.problems.push(`${id} is not lowered from ${from} to ${to.version}, because works made with this plugin could no longer be edited. If you must, give --force`);
        continue;
      }
      plan.warnings.push(`Lowering ${id} from ${from} to ${to.version}. Works written with ${from} can no longer be edited with this plugin`);
    }
    if (fromManifest && fromManifest.dataVersion !== to.manifest.dataVersion) {
      plan.warnings.push(`${id} ${to.version} changes the data version from ${fromManifest.dataVersion} to ${to.manifest.dataVersion}. Works made with this plugin will no longer open`);
    }
    if (!runsOnThisOs(pluginRequires(to.manifest))) plan.warnings.push(`${id} ${to.version} does not list the operating system of this computer in its run environments`);
    const b = cur.bundled.get(id);
    if (b && compareVersions(b.version, to.version) > 0) plan.warnings.push(`${id} ${b.version} in the install package is higher, so the installed ${to.version} is not used`);
    // 사이트에서 받아 설치한 것과 같은 규칙으로 만든 곳을 정한다. 사이트는 올린 계정의 이름으로 시작하는 id 만 받는다(036 5.2절)
    const maker = pluginMaker({ manifest: to.manifest, origin: 'installed' }, client.url);
    plan.items.push({ id, ...(from !== undefined ? { from } : {}), to, direct: direct.has(id), maker });
  }
  plan.items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return plan;
}

export interface SyncPlan {
  stateId: string;
  plan: Plan;
  /** exact 일 때 지울 설치한 플러그인. */
  removals: string[];
}

/**
 * 상태 id 의 목록과 이 컴퓨터의 구성을 견주어 할 일을 정한다(036 14.3절). 없는 것은 설치하고, 버전이 다른 것은 바꾸며, 낮은 버전으로
 * 바꿔야 하는 것과 사이트가 내린 버전은 하지 않고 problems 에 적는다. exact 면 목록에 없는 설치한 플러그인을 지운다.
 */
export async function planSync(client: RegistryClient, env: PluginEnv, id: string, exact = false): Promise<SyncPlan> {
  if (!/^[0-9a-f]{16}$/.test(id)) throw new Error(`A state id is 16 lowercase hexadecimal characters: ${id}`);
  let state;
  try {
    state = await client.getState(id);
  } catch (e) {
    if ((e as { code?: string }).code === 'not_found') {
      throw new Error(`State ${id} is not on site ${client.url} yet. Call aic plugin state on the computer with that setup to upload it`);
    }
    throw e;
  }
  const records = readInstalled(env.data);
  const installed = new Map(readPluginFolders(pluginsDir(env.data)).map((f) => [f.manifest.id, f.manifest.version]));
  const wanted: Wanted[] = [];
  const problems: string[] = [];
  for (const p of state.plugins) {
    if (p.removed) problems.push(`${p.id} ${p.version} is a version the site took down: ${p.removed.reason}`);
    const have = installed.get(p.id);
    if (have === p.version && records.get(p.id)?.sha256 === p.sha256) continue;
    if (have !== undefined && compareVersions(p.version, have) < 0) {
      problems.push(`This computer has ${p.id} ${have} and the state has ${p.version}. It is not changed to a lower version`);
      continue;
    }
    wanted.push({ id: p.id, version: p.version });
  }
  const listed = new Set(state.plugins.map((p) => p.id));
  const removals = exact ? [...records.values()].filter((r) => !listed.has(r.id)).map((r) => r.id) : [];
  const plan: Plan = wanted.length > 0 ? await planInstall(client, env, wanted, { direct: new Set(wanted.map((w) => w.id)) }) : { items: [], problems: [], warnings: [], notes: [] };
  plan.problems.unshift(...problems);
  // 상태의 sha256 과 사이트가 알린 묶음의 sha256 이 같아야 한다
  for (const item of plan.items) {
    const p = state.plugins.find((x) => x.id === item.id);
    if (p && p.sha256 !== item.to.sha256) plan.problems.push(`The sha256 of ${item.id} ${item.to.version} differs from the value in the state`);
  }
  return { stateId: id, plan, removals };
}

/** 풀어 놓았지만 아직 plugins/ 에 넣지 않은 묶음. */
interface Staged {
  bundle: Bundle;
  tmp: string;
  record: InstalledRecord;
}

/**
 * 받은 묶음을 확인한다. 사이트가 알린 sha256 과 같은지, 묶음의 규칙(readBundle: 크기, 파일 수, 경로, manifest)에 맞는지, 기대한 id 와
 * 버전인지 본다. 틀리면 던진다. 설치(stage)와 aic plugin inspect 가 함께 쓴다.
 */
export function verifyBundle(buffer: Buffer, expect?: { id?: string; sha256?: string; version?: string }): Bundle {
  if (expect?.sha256 && sha256Hex(buffer) !== expect.sha256) throw new Error(`The sha256 of the downloaded package differs from the value the site gave (${expect.id ?? ''})`);
  const bundle = readBundle(buffer);
  const m = bundle.manifest;
  if (expect?.id && m.id !== expect.id) throw new Error(`The id of the downloaded package is ${m.id}. Expected ${expect.id}`);
  if (expect?.version && m.version !== expect.version) throw new Error(`The version of the downloaded ${m.id} is ${m.version}`);
  return bundle;
}

/**
 * 묶음 안 경로 p 가 폴더 root 안에서 가리키는 파일. 플러그인 폴더 안의 상대 경로(isPluginPath: 절대 경로, `..`, `\`, 드라이브 글자를 받지
 * 않는다)가 아니거나 고른 경로가 root 밖이면 던진다. readBundle 이 이미 거른 경로지만 쓰기 바로 앞에서 한 번 더 본다.
 */
export function bundleFileTarget(root: string, p: string): string {
  if (!isPluginPath(p)) throw new Error(`A path in the package is not a relative path inside the plugin folder: ${JSON.stringify(p)}`);
  const base = path.resolve(root);
  const to = path.resolve(base, ...p.split('/'));
  const rel = path.relative(base, to);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error(`A path in the package points outside the folder: ${JSON.stringify(p)}`);
  return to;
}

/**
 * 묶음의 파일을 모두 root 아래에 쓴다. 모든 경로를 bundleFileTarget 으로 먼저 보므로 하나라도 틀리면 아무것도 쓰지 않는다. exclusive 면
 * 있는 파일을 덮어쓰지 않고 던진다(aic plugin inspect). 설치(stage)와 aic plugin inspect 가 함께 쓴다.
 */
export function writeBundleFiles(root: string, files: ReadonlyMap<string, Uint8Array>, o: { exclusive?: boolean } = {}): void {
  const targets = [...files].map(([p, data]) => [bundleFileTarget(root, p), data] as const);
  for (const [to, data] of targets) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, data, o.exclusive ? { flag: 'wx' } : undefined);
  }
}

/** 묶음을 plugins/ 안의 임시 폴더에 푼다. 코어는 plugin-* 폴더만 읽으므로 임시 폴더는 올라가지 않는다. */
function stage(env: PluginEnv, buffer: Buffer, record: Omit<InstalledRecord, 'id' | 'version' | 'sha256' | 'digest' | 'installedAt'>, expect?: { id?: string; sha256?: string }): Staged {
  const bundle = verifyBundle(buffer, expect);
  const m = bundle.manifest;
  const tmp = path.join(pluginsDir(env.data), `.tmp-${randomBytes(6).toString('hex')}`);
  try {
    writeBundleFiles(tmp, bundle.files);
    if (env.runner) checkPluginDescription(env.runner, env.runner.load(tmp));
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw new Error(`Could not try loading ${m.id} ${m.version}: ${(e as Error).message}`);
  }
  return {
    bundle,
    tmp,
    record: {
      id: m.id,
      version: m.version,
      sha256: bundle.sha256,
      digest: sha256Hex(bundle.files.get(m.logic)!.toString('utf8')),
      ...record,
      installedAt: new Date().toISOString(),
    },
  };
}

/** 같은 id 의 폴더(손으로 복사한 이름이 다른 폴더 포함)를 plugins/.old/ 로 옮긴다. 한 폴더 안에 같은 id 가 둘이면 코어가 켜지지 않기 때문이다. */
function retire(data: string, id: string): void {
  const old = path.join(pluginsDir(data), '.old');
  for (const f of readPluginFolders(pluginsDir(data))) {
    if (f.manifest.id !== id) continue;
    fs.mkdirSync(old, { recursive: true });
    const to = path.join(old, path.basename(f.dir));
    fs.rmSync(to, { recursive: true, force: true });
    fs.renameSync(f.dir, to);
  }
}

/** 풀어 둔 것을 모두 넣고 설치 기록을 쓴다. 넣기 전 단계에서 실패하면 임시 폴더만 지우므로 plugins/ 에는 아무것도 남지 않는다. */
function commit(env: PluginEnv, staged: Staged[]): InstalledRecord[] {
  const records = readInstalled(env.data);
  for (const s of staged) {
    retire(env.data, s.record.id);
    fs.renameSync(s.tmp, path.join(pluginsDir(env.data), pluginFolderName(s.record.id)));
    const before = records.get(s.record.id);
    // 의존으로 들어왔던 것을 사람이 직접 설치하면 직접 설치한 것이 된다. 그 반대로는 바꾸지 않는다
    records.set(s.record.id, { ...s.record, direct: s.record.direct || (before?.direct ?? false) });
  }
  writeInstalled(env.data, records);
  return staged.map((s) => records.get(s.record.id)!);
}

function cleanup(staged: Staged[]): void {
  for (const s of staged) fs.rmSync(s.tmp, { recursive: true, force: true });
}

/**
 * 정한 것을 받아 설치한다. 모두 받고 풀어 확인한 뒤에 한꺼번에 넣는다. via 는 받는 까닭이다. 사용 통계를 켠 동안에만 env.stats 와 함께
 * X-AIC-Client 머리글로 보낸다(usage-stats.ts).
 */
export async function applyPlan(client: RegistryClient, env: PluginEnv, plan: Plan, via?: DownloadVia, o: { updateRegistry?: boolean } = {}): Promise<InstalledRecord[]> {
  if (plan.problems.length > 0) throw new Error(plan.problems.join('\n'));
  fs.mkdirSync(pluginsDir(env.data), { recursive: true });
  const header = downloadClientHeader(env.data, { ...env.stats, ...(via ? { via } : {}) });
  const staged: Staged[] = [];
  try {
    for (const item of plan.items) {
      const buffer = await client.download(item.to.file, header);
      // manifest 의 updates.registry 로 찾은 사이트에서 받으면 updateRegistry 에 적는다(installed.ts). 사람이 고른 사이트처럼 믿지 않는다
      const place = o.updateRegistry ? { updateRegistry: client.url } : { registry: client.url };
      staged.push(stage(env, buffer, { source: `${client.url}${item.to.file}`, ...place, direct: item.direct }, { id: item.id, sha256: item.to.sha256 }));
    }
    for (const s of staged) {
      if (s.record.version !== plan.items.find((i) => i.id === s.record.id)!.to.version) throw new Error(`The version of the downloaded ${s.record.id} is ${s.record.version}`);
    }
  } catch (e) {
    cleanup(staged);
    throw e;
  }
  return commit(env, staged);
}

/**
 * 사이트 없이 묶음 파일 하나를 설치한다(036 6절). 의존은 받지 않고, 쓰이는 버전이 범위에 맞지 않으면 알리기만 한다. 새 버전을 찾는 곳은
 * opts.index(목록 파일에서 받았으면 그 주소)이고, 없으면 묶음의 manifest 의 updates 다(plugin-source-updates 3절). 사람이 받은 목록 파일이
 * manifest 에 적힌 것보다 앞선다. 실제로 받은 곳이기 때문이다.
 */
export function installBundleFile(env: PluginEnv, buffer: Buffer, source: string, opts: { force?: boolean; index?: string } = {}): { record: InstalledRecord; warnings: string[] } {
  const cur = currentVersions(env);
  const bundle = readBundle(buffer);
  const m = bundle.manifest;
  const from = cur.installed.get(m.id)?.version;
  if (from !== undefined && compareVersions(m.version, from) < 0 && !opts.force) {
    throw new Error(`${m.id} is not lowered from ${from} to ${m.version}. If you must, give --force`);
  }
  if (m.protocol !== undefined && !protocolAccepts(m.protocol, PROTOCOL_VERSION)) {
    throw new Error(`${m.id} ${m.version} was made for core contract version ${m.protocol}, and this core is ${PROTOCOL_VERSION}`);
  }
  const needAic = aicNeeded(m.requires);
  if (needAic !== null) throw new Error(`${m.id} ${m.version} ${aicNeedText(needAic)}. ${AIC_UPDATE_HINT}`);
  const warnings: string[] = [];
  for (const [dep, range] of Object.entries(m.dependencies ?? {})) {
    const have = cur.effective(dep);
    if (!have || !satisfies(have, range)) warnings.push(`${m.id} needs ${dep} ${range}, but ${have ? `${have} is installed` : 'it is not installed'}. The core does not load this plugin`);
  }
  fs.mkdirSync(pluginsDir(env.data), { recursive: true });
  const place = opts.index ? { index: opts.index } : m.updates?.index ? { index: m.updates.index } : m.updates?.registry ? { updateRegistry: m.updates.registry.replace(/\/+$/, '') } : {};
  const staged = stage(env, buffer, { source, ...place, direct: true });
  return { record: commit(env, [staged])[0], warnings };
}

/**
 * 플러그인 폴더에서 묶음에 넣을 파일(036 3절): manifest.json, logic 파일, ui/ 의 파일, LICENSE, README.md, manifest 의 manual 과
 * samples 가 가리키는 파일(037 5.1절), requires.external[].connect.messages 가 가리키는 메시지 표(032 44.2절). ui/ 안에 폴더가 있거나 파일 이름이 코어가 내보낼 수 없는 모양이면 던진다. 그 밖의 파일(소스,
 * node_modules)은 넣지 않는다. 설명서와 예제 파일이 없으면 넣지 않고 두어 묶음 검사가 까닭을 알리게 한다. aic plugin pack 과 install <폴더>가
 * 함께 쓴다.
 */
export function collectPluginFiles(dir: string): Map<string, Buffer> {
  const manifestFile = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) throw new Error(`${dir} has no manifest.json`);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as { logic?: unknown; ui?: unknown; manual?: unknown; samples?: unknown; requires?: { external?: unknown } };
  const files = new Map<string, Buffer>([['manifest.json', fs.readFileSync(manifestFile)]]);
  if (typeof manifest.logic === 'string') {
    const logic = path.join(dir, ...manifest.logic.split('/'));
    if (!fs.existsSync(logic)) throw new Error(`The logic file ${manifest.logic} does not exist. Build the plugin first`);
    files.set(manifest.logic, fs.readFileSync(logic));
  }
  // 폴더 밖을 가리키는 경로는 읽지 않는다. 모양이 틀린 경로는 묶음 검사가 manifest 의 까닭으로 거절한다. 외부 연결의 메시지 표(032 44.2절)도 넣는다
  const external = Array.isArray(manifest.requires?.external) ? (manifest.requires.external as unknown[]) : [];
  const docs = [
    manifest.manual,
    ...(Array.isArray(manifest.samples) ? manifest.samples.map((s) => (s as { file?: unknown } | null)?.file) : []),
    ...external.map((t) => (t as { connect?: { messages?: unknown } } | null)?.connect?.messages),
  ];
  for (const rel of docs) {
    if (!isPluginPath(rel)) continue;
    const file = path.join(dir, ...rel.split('/'));
    if (fs.existsSync(file) && fs.statSync(file).isFile()) files.set(rel, fs.readFileSync(file));
  }
  const ui = path.join(dir, 'ui');
  if (fs.existsSync(ui)) {
    for (const e of fs.readdirSync(ui, { withFileTypes: true })) {
      if (!e.isFile() || !isFileName(e.name)) throw new Error(`ui/${e.name} cannot go into the package. Put only files in ui/, with no folders, named with English letters, digits, _, . and -`);
      files.set(`ui/${e.name}`, fs.readFileSync(path.join(ui, e.name)));
    }
  }
  for (const name of ['LICENSE', 'README.md']) {
    if (fs.existsSync(path.join(dir, name))) files.set(name, fs.readFileSync(path.join(dir, name)));
  }
  return files;
}

/**
 * 플러그인 폴더를 묶어 설치한다. 묶음 파일 설치(installBundleFile)와 같은 검사를 지나고, env.runner 가 있으면 논리를 올려 describe() 가
 * 답하는지 본다. aic plugin install <폴더>(cli 의 installFolder)가 쓴다.
 */
export function installPluginFolder(env: PluginEnv, dir: string, source: string, opts: { force?: boolean } = {}): { record: InstalledRecord; warnings: string[] } {
  return installBundleFile(env, packBundle(collectPluginFiles(dir)), source, opts);
}

/**
 * 설치한 플러그인을 지운다(036 6절). 폴더는 plugins/.old/ 로 옮긴다. 다른 플러그인이 의존하면 지우지 않는다. 설치 패키지에 같은
 * id 의 버전이 있고 그것이 범위에 맞으면 의존은 지켜진다. 작업 데이터는 그대로 남는다.
 */
export function removePlugin(env: PluginEnv, id: string): { removed: string; fallback?: string } {
  const cur = currentVersions(env);
  const mine = cur.installed.get(id);
  if (!mine) throw new Error(`${id} is not installed in ${pluginsDir(env.data)}${cur.bundled.has(id) ? '. Plugins in the install package are not removed' : ''}`);
  const fallback = cur.bundled.get(id)?.version;
  const users: string[] = [];
  for (const m of [...cur.installed.values(), ...cur.bundled.values()]) {
    if (m.id === id) continue;
    const range = m.dependencies?.[id];
    if (range && !(fallback && satisfies(fallback, range))) users.push(`${m.id} ${m.version}(${range})`);
  }
  if (users.length > 0) throw new Error(`${id} is not removed because ${users.join(', ')} ${users.length === 1 ? 'depends' : 'depend'} on it`);
  retire(env.data, id);
  const records = readInstalled(env.data);
  if (records.delete(id)) writeInstalled(env.data, records);
  return { removed: mine.version, ...(fallback ? { fallback } : {}) };
}
