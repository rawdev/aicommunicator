// 데이터 폴더의 plugins/ 와 설치 기록 plugins/installed.json(036 6절, 14절). aic 명령과 호스트 화면의 [설치], 켤 때의 상태 id 가 함께 쓴다.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkManifest, stateId, type Manifest, type StateEntry } from '../../../manifest/src/index.ts';

/** 설치 기록의 항목 하나. */
export interface InstalledRecord {
  id: string;
  version: string;
  /** 묶음 파일 전체의 sha256. */
  sha256: string;
  /** 논리 파일의 sha256. 코어가 인스턴스에 적는 지문과 같다(runner.ts 의 makePlugin). 설치 뒤 파일이 바뀌었는지 견준다(036 9절). */
  digest: string;
  /** 받은 주소나 파일 경로. */
  source: string;
  /** 사이트에서 받았으면 그 사이트 주소. 파일로 설치했으면 없다. 상태(14절)에는 이것이 있는 것만 넣는다. */
  registry?: string;
  /**
   * 새 버전을 찾는 목록 파일 주소(plugin-source-updates 3절). 목록 파일에서 설치했거나, 파일, 주소, 폴더로 설치한 묶음의 manifest 에
   * updates.index 가 있으면 적는다. 옛 기록에는 없다.
   */
  index?: string;
  /**
   * 새 버전을 찾는 등록 사이트(파일, 주소, 폴더로 설치한 묶음의 manifest 의 updates.registry, 또는 그 사이트에서 바꾼 것). registry 와 따로 두는
   * 것은 registry 가 만든 곳(engine.ts 의 pluginMaker), 사이트의 알림, 상태에 쓰이기 때문이다. 만든 사람이 manifest 에 적은 사이트를 사람이
   * 고른 사이트처럼 믿지 않는다.
   */
  updateRegistry?: string;
  /** 사람이 직접 설치했으면 true, 의존으로 들어왔으면 false. */
  direct: boolean;
  installedAt: string;
}

/** 폴더에서 읽은 플러그인 하나. */
export interface PluginFolder {
  /** plugin-* 폴더의 절대 경로. */
  dir: string;
  manifest: Manifest;
}

export const pluginsDir = (data: string) => path.join(data, 'plugins');
export const installedFile = (data: string) => path.join(pluginsDir(data), 'installed.json');
/** 설치한 플러그인의 폴더 이름. */
export const pluginFolderName = (id: string) => `plugin-${id}`;

/** 설치 기록. 파일이 없으면 빈 기록이다. 모양이 틀리면 던진다. 사람이 고친 파일을 조용히 버리지 않기 위해서다. */
export function readInstalled(data: string): Map<string, InstalledRecord> {
  const file = installedFile(data);
  if (!fs.existsSync(file)) return new Map();
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`Could not read the install record ${file}: ${(e as Error).message}`);
  }
  const plugins = (parsed as { plugins?: unknown }).plugins;
  if (typeof plugins !== 'object' || plugins === null || Array.isArray(plugins)) throw new Error(`The install record ${file} has the wrong shape: there is no plugins object`);
  return new Map(Object.entries(plugins as Record<string, InstalledRecord>));
}

/** 설치 기록을 쓴다. 임시 파일에 쓴 뒤 이름을 바꿔 중간에 끊겨도 깨진 파일이 남지 않게 한다. */
export function writeInstalled(data: string, records: Map<string, InstalledRecord>): void {
  fs.mkdirSync(pluginsDir(data), { recursive: true });
  const sorted = Object.fromEntries([...records].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const tmp = `${installedFile(data)}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ plugins: sorted }, null, 2)}\n`);
  fs.renameSync(tmp, installedFile(data));
}

/** 폴더 아래 plugin-* 가운데 manifest 가 검사를 지나는 것. 읽지 못하는 것은 건너뛴다. */
export function readPluginFolders(dir: string): PluginFolder[] {
  if (!fs.existsSync(dir)) return [];
  const out: PluginFolder[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.startsWith('plugin-')) continue;
    const file = path.join(dir, e.name, 'manifest.json');
    try {
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (checkManifest(manifest) === null) out.push({ dir: path.join(dir, e.name), manifest: manifest as Manifest });
    } catch {
      // manifest 가 없거나 JSON 이 아닌 폴더는 플러그인이 아니다
    }
  }
  return out.sort((a, b) => (a.manifest.id < b.manifest.id ? -1 : a.manifest.id > b.manifest.id ? 1 : 0));
}

/** 논리 파일의 sha256. 없으면 null. */
export function logicDigest(folder: PluginFolder): string | null {
  const file = path.join(folder.dir, folder.manifest.logic);
  return fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file, 'utf8')).digest('hex') : null;
}

/** 상태(036 14.1절)의 항목. 사이트에서 받아 설치한 것만 넣는다. 설치 기록과 폴더가 맞지 않는 항목은 넣지 않는다. */
export function stateEntries(data: string): StateEntry[] {
  const folders = new Map(readPluginFolders(pluginsDir(data)).map((f) => [f.manifest.id, f]));
  return [...readInstalled(data).values()]
    .filter((r) => r.registry && folders.get(r.id)?.manifest.version === r.version)
    .map((r) => ({ id: r.id, version: r.version, sha256: r.sha256 }));
}

/** 이 데이터 폴더의 상태 id(036 14.1절). 사이트에 닿지 않고 낸다. 설치 기록을 읽지 못하면 null 이다. */
export function localStateId(data: string): string | null {
  try {
    return stateId(stateEntries(data));
  } catch {
    return null;
  }
}
