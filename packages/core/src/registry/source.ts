// 저장소를 열 때 없는 플러그인을 받는 곳(032 2.4절 10번). 받는 곳은 플러그인 관리 사이트(036)다. git 저장소에서
// 받던 임시 코드(git-source.ts)는 공식 플러그인이 모두 사이트에 올라와 지웠다(rawdev 2026-12-02).
import { applyPlan, planInstall, type PluginEnv } from './install.ts';
import type { InstalledRecord } from './installed.ts';
import type { RegistryClient } from './client.ts';

/** 플러그인 하나를 정한 버전으로 이 데이터 폴더의 plugins/ 에 설치하는 곳. 받지 못하면 까닭을 담아 던진다. */
export interface PluginSource {
  /** 알림에 쓰는 이름. */
  readonly label: string;
  install(env: PluginEnv, id: string, version: string): Promise<InstalledRecord>;
}

/** 플러그인 관리 사이트에서 그 버전을 받는다. 의존도 함께 받는다(036 6절). */
export function registrySource(client: RegistryClient): PluginSource {
  return {
    label: `plugin site (${client.url})`,
    async install(env, id, version) {
      const plan = await planInstall(client, env, [{ id, version }]);
      const done = await applyPlan(client, env, plan);
      const rec = done.find((r) => r.id === id);
      if (!rec) throw new Error(`Did not download ${id} ${version}: ${plan.notes.join(', ') || 'there was nothing to do'}`);
      return rec;
    },
  };
}

/** 앞의 곳부터 해 보고, 받지 못하면 다음 곳에서 받는다. 모두 받지 못하면 곳마다의 까닭을 이어 던진다. */
export function firstOf(sources: PluginSource[]): PluginSource {
  return {
    label: sources.map((s) => s.label).join(', '),
    async install(env, id, version) {
      const reasons: string[] = [];
      for (const s of sources) {
        try {
          return await s.install(env, id, version);
        } catch (e) {
          reasons.push(`${s.label}: ${(e as Error).message}`);
        }
      }
      throw new Error(reasons.join(' / '));
    },
  };
}
