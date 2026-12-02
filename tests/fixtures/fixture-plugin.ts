// 시험용 개념 패키지(tests/fixtures/plugin-fixture)를 버전만 다른 빌드로 만든다(033 6절 버전 시험).
// 같은 소스 앞에 단계 한 줄을 붙여 코드와 digest 가 다르게 한다. 0.2.0 부터 핀 record 가 있다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makePlugin, type LoadedPlugin } from '../../packages/core/src/index.ts';
import { runner } from '../conformance/helpers.ts';

export const fixtureDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'plugin-fixture');
/** 패키지 폴더를 그대로 읽은 0.1.0 빌드. */
export const fixture: LoadedPlugin = runner.load(fixtureDir);

export function fixtureBuild(version: '0.1.0' | '0.2.0' | '0.3.0', dataVersion = 1): LoadedPlugin {
  if (version === '0.1.0' && dataVersion === 1) return fixture;
  const level = Number(version.split('.')[1]);
  return makePlugin({ ...fixture.manifest, version, dataVersion }, `globalThis.__aicFixtureLevel = ${level};\n${fixture.code}`);
}
