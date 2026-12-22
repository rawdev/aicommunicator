// 플러그인을 받은 곳(plugin-source-updates, rawdev 2026-12-08 "플러그인의 어디서 다운받았는지 기록하는 기능이 필요해"). 곳은 넷이다.
// registry 는 같은 API 의 등록 사이트, index 는 목록 파일(index-file.ts), url 은 묶음 주소 하나(같은 버전을 다시 받을 수 있지만 새 버전은 찾지
// 못한다), file 은 이 컴퓨터의 파일이나 폴더(다른 컴퓨터는 받지 못한다)다. 설치 기록(installed.json)에서 곳을 정하고, 저장소에는 작업이 쓰는
// 버전마다 곳과 묶음의 sha256 을 적는다(store 의 storage_plugins.place). 다른 컴퓨터는 이 컴퓨터가 쓰는 등록 사이트(registryUrl)만 저절로
// 받고, 다른 곳은 주소와 설치 명령만 보인다. 저장소를 함께 쓰는 사람이 적은 주소에서 이 컴퓨터가 코드를 받게 하지 않기 위해서다.
import { CONNECT_URL_MAX, isVersion, PLACE_URL_CHARS, placeUrlProblem } from '../../../manifest/src/index.ts';
import type { InstalledRecord } from './installed.ts';

export type PlaceKind = 'registry' | 'index' | 'url' | 'file';

export interface PluginPlace {
  kind: PlaceKind;
  /** 등록 사이트 주소, 목록 파일 주소, 묶음 주소, 파일이나 폴더의 경로. */
  address: string;
}

/**
 * 저장소에 적는 곳. 그 버전의 묶음 sha256 과 그 버전을 함께 적는다. 버전을 적는 것은 이 기능을 모르는 옛 AIC 가 버전만 올리면 곳이 옛 버전의 것으로
 * 남기 때문이다. 읽는 쪽은 줄의 버전과 같을 때만 곳을 쓴다(sql.ts 의 storagePlugins).
 */
export interface StoredPlace extends PluginPlace {
  sha256: string;
  version: string;
}

/** 파일 경로의 글자 수 한도. 저장소를 함께 쓰는 사람이 적은 값이므로 길이를 막는다. */
const PATH_MAX = 500;
const SHA256 = /^[0-9a-f]{64}$/;
const KINDS: readonly string[] = ['registry', 'index', 'url', 'file'];

/** 등록 사이트 주소를 견줄 모양. 끝의 / 를 뗀다(client.ts 의 registryUrl 과 같다). */
export function siteKey(url: string): string {
  return url.replace(/\/+$/, '');
}

/** 묶음 주소에서 물음표와 # 뒤를 뗀다. 물음표 뒤에는 토큰 같은 비밀이 들기 쉬워 기록과 저장소에 남기지 않는다. */
export function plainAddress(url: string): string {
  return url.replace(/[?#].*$/s, '');
}

/**
 * 설치 기록의 곳. 등록 사이트에서 받았으면 그 사이트, 목록 파일에서 받았거나 manifest 의 updates.index 가 있으면 그 목록 파일, updates.registry 가
 * 있으면 그 사이트다. 그 밖에 주소에서 받았으면 묶음 주소이고 파일이나 폴더면 그 경로다.
 */
export function recordPlace(r: Pick<InstalledRecord, 'source' | 'registry' | 'index' | 'updateRegistry'>): PluginPlace {
  if (r.registry) return { kind: 'registry', address: siteKey(r.registry) };
  if (r.index) return { kind: 'index', address: r.index };
  if (r.updateRegistry) return { kind: 'registry', address: siteKey(r.updateRegistry) };
  if (/^https?:\/\//i.test(r.source)) return { kind: 'url', address: plainAddress(r.source) };
  return { kind: 'file', address: r.source };
}

/** 새 버전을 찾을 수 있는 곳인가(등록 사이트와 목록 파일). */
export function updatable(place: PluginPlace): boolean {
  return place.kind === 'registry' || place.kind === 'index';
}

/** 이 컴퓨터가 쓰는 등록 사이트인가. */
export function isHomePlace(place: PluginPlace | null | undefined, home: string): boolean {
  return place?.kind === 'registry' && siteKey(place.address) === siteKey(home);
}

/**
 * 사람이 입력한 곳의 주소 모양. --registry 로 준 등록 사이트와 aic plugin install 에 준 묶음 주소다(rawdev 2026-12-08, 회사 안의 http 등록 사이트).
 * 사람이 고른 곳이므로 manifest 의 규칙(placeUrlProblem)을 쓰지 않고 어느 http 주소도 받는다. 다른 컴퓨터는 이 주소를 알림과 명령으로 보이기만 하고
 * 저절로 받지 않는다. 그래서 사용자 정보와 물음표 뒤를 받지 않고 글자를 PLACE_URL_CHARS 로 막는 것만 본다. 문제가 있으면 까닭이고 없으면 null 이다.
 */
export function typedPlaceProblem(value: string): string | null {
  if ([...value].length > CONNECT_URL_MAX) return `is over ${CONNECT_URL_MAX} characters`;
  if (!PLACE_URL_CHARS.test(value)) return 'has characters that are not safe in a command line';
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return 'is not an address';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'must be an http or https address';
  if (u.username !== '' || u.password !== '' || /^[^:/?]+:\/\/[^/?]*@/.test(value)) return 'must not have user information (user@)';
  return null;
}

/**
 * 저장소에서 읽은 곳을 검사한다. 저장소를 함께 쓰는 사람이 적은 값이므로 모양이 틀리면 null(적힌 것이 없는 것과 같다)이다. 목록 파일 주소는 설치와
 * 같은 규칙(placeUrlProblem)을, 등록 사이트와 묶음 주소는 사람이 입력한 주소의 규칙(typedPlaceProblem)을 지나야 하고, 파일 경로는 한 줄이고 한도
 * 안이어야 한다.
 */
export function readStoredPlace(text: unknown): StoredPlace | null {
  if (typeof text !== 'string' || text === '') return null;
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof o !== 'object' || o === null || Array.isArray(o)) return null;
  const p = o as Record<string, unknown>;
  if (typeof p.kind !== 'string' || !KINDS.includes(p.kind)) return null;
  if (typeof p.address !== 'string' || typeof p.sha256 !== 'string' || !SHA256.test(p.sha256) || !isVersion(p.version)) return null;
  if (p.kind === 'file') {
    if (p.address === '' || [...p.address].length > PATH_MAX || /[\x00-\x1f\x7f]/.test(p.address)) return null;
  } else if ((p.kind === 'index' ? placeUrlProblem(p.address) : typedPlaceProblem(p.address)) !== null) return null;
  return { kind: p.kind as PlaceKind, address: p.kind === 'registry' ? siteKey(p.address) : p.address, sha256: p.sha256, version: p.version };
}

/**
 * 저장소에 적힌 곳을 이 컴퓨터의 곳으로 바꿀 것인가(rawdev 2026-12-22). 같은 버전이고, 적힌 것은 파일이나 폴더에서 설치한 것이며, 이 컴퓨터의 것은 등록
 * 사이트의 것일 때만이다. 만드는 사람이 게시하기 전에 같은 버전을 폴더에서 설치해 시험하면 그 묶음이 먼저 적히는데, 그대로 두면 사이트에서 설치한 모두에게
 * sha256 이 다르다고 알리고 다른 컴퓨터는 사이트에 있는 것도 받지 못한다. 등록 사이트는 게시한 버전을 바꾸지 못하므로 그 기록이 더 믿을 만하다. 그 밖의
 * 곳은 먼저 적은 것을 덮지 않는다.
 */
export function siteReplacesFile(stored: StoredPlace | null | undefined, mine: StoredPlace | null | undefined): boolean {
  return stored?.kind === 'file' && mine?.kind === 'registry' && stored.version === mine.version;
}

/** 저장소에 적는 글. 모양이 틀리면(이 컴퓨터의 기록이 손으로 고쳐졌을 때) null 이고 적지 않는다. */
export function storedPlaceText(place: PluginPlace, sha256: string, version: string): string | null {
  const text = JSON.stringify({ kind: place.kind, address: place.address, sha256, version });
  return readStoredPlace(text) ? text : null;
}

/** 명령 한 줄에 넣는 인자. 흔한 글자 밖의 것(빈칸, 따옴표 같은 것)이 있으면 따옴표로 감싼다. */
const commandArg = (s: string) => (/^[\w.@%+=:,/\\~-]+$/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`);

/** 그 버전을 그 곳에서 설치하는 명령. 파일이면 다른 컴퓨터에서 받을 수 없으므로 null 이다. */
export function installCommand(place: PluginPlace, id: string, version: string): string | null {
  if (place.kind === 'registry') return `aic plugin install ${id}@${version} --registry ${commandArg(place.address)}`;
  if (place.kind === 'index') return `aic plugin install ${commandArg(place.address)} --version ${version}`;
  if (place.kind === 'url') return `aic plugin install ${commandArg(place.address)}`;
  return null;
}

/** 곳을 사람이 읽는 말로. 예: the index file https://example.com/a.json */
export function placeText(place: PluginPlace): string {
  if (place.kind === 'registry') return `the registry site ${place.address}`;
  if (place.kind === 'index') return `the index file ${place.address}`;
  if (place.kind === 'url') return `the package address ${place.address}`;
  return `the file ${place.address}`;
}
