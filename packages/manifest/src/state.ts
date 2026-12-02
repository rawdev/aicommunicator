// 플러그인 구성의 상태와 상태 id(036 14절). 같은 구성이면 누가 어느 컴퓨터에서 내도 같은 id 가 나온다.
import { sha256Hex } from './bundle.ts';
import { isPluginId } from './manifest.ts';
import { isVersion } from './version.ts';

/** 상태의 항목 하나. sha256 은 묶음 파일 전체의 sha256(16진 소문자)이다. */
export interface StateEntry {
  id: string;
  version: string;
  sha256: string;
}

/** 상태 하나의 항목 수 한도(036 14.2절). */
export const STATE_MAX_PLUGINS = 200;

const SHA256 = /^[0-9a-f]{64}$/;
const STATE_ID = /^[0-9a-f]{16}$/;

export function isStateId(s: unknown): s is string {
  return typeof s === 'string' && STATE_ID.test(s);
}

/** 상태 목록의 모양 검사. 문제의 설명이고 없으면 null 이다. 같은 id 가 둘이면 받지 않는다. 한 id 는 한 버전만 설치되기 때문이다. */
export function checkState(plugins: unknown): string | null {
  if (!Array.isArray(plugins)) return 'plugins must be a list of { id, version, sha256 }';
  if (plugins.length > STATE_MAX_PLUGINS) return `plugins can have up to ${STATE_MAX_PLUGINS} entries (${plugins.length} given)`;
  const seen = new Set<string>();
  for (const [i, e] of plugins.entries()) {
    if (typeof e !== 'object' || e === null || Array.isArray(e)) return `plugins[${i}] must be an object`;
    const { id, version, sha256 } = e as Record<string, unknown>;
    if (!isPluginId(id)) return `plugins[${i}].id is not shaped like a plugin id`;
    if (!isVersion(version)) return `plugins[${i}].version is not semver`;
    if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return `plugins[${i}].sha256 must be 64 lowercase hexadecimal characters`;
    if (seen.has(id)) return `plugins has the id ${id} twice`;
    seen.add(id);
  }
  return null;
}

/**
 * 상태 id 를 내는 글(API.md 4절). id 의 글자 순서(UTF-16 코드 단위)로 늘어놓고, 항목마다 id, version, sha256 순서의 칸만 적어
 * {"plugins":[...]} 를 빈칸 없이 JSON 으로 적는다. 모양이 틀리면 던진다.
 */
export function canonicalState(plugins: readonly StateEntry[]): string {
  const problem = checkState(plugins);
  if (problem) throw new Error(problem);
  const sorted = [...plugins].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return JSON.stringify({ plugins: sorted.map((p) => ({ id: p.id, version: p.version, sha256: p.sha256 })) });
}

/** 상태 id. canonicalState 의 글을 UTF-8 로 바꾼 sha256(16진 소문자)의 앞 16자다. */
export function stateId(plugins: readonly StateEntry[]): string {
  return sha256Hex(Buffer.from(canonicalState(plugins), 'utf8')).slice(0, 16);
}
