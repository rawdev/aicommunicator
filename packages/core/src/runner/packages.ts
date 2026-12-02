// 코어가 올리는 플러그인 패키지 찾기(034 5절). 특별한 플러그인은 없고, 저장소의 plugin-* 패키지를 모두 같은 방법으로 올린다.
import fs from 'node:fs';
import path from 'node:path';
import { compareCodeUnits } from '@aic/protocol';
import type { LoadedPlugin, PluginRunner } from './runner.ts';

export interface FoundPlugins {
  plugins: Map<string, LoadedPlugin>;
  /** 올리지 않은 패키지마다 한 줄. 빌드가 없거나 manifest 의 모양이 틀린 것이다. */
  skipped: string[];
}

/**
 * dir 아래 plugin-* 폴더 가운데 manifest 와 그 logic 파일이 있는 것을 모두 올린다. manifest 가 없는 폴더(plugin-sdk 같은
 * 것)는 플러그인 패키지가 아니므로 말없이 지나간다. 빌드가 없거나 manifest 가 틀리면 건너뛰고 까닭을 한 줄 남긴다. 같은
 * 패키지 id 가 둘이면 어느 것을 쓸지 정할 수 없으므로 던진다. 부르는 쪽은 코어를 켜지 않는다.
 */
export function loadPluginPackages(runner: PluginRunner, dir: string): FoundPlugins {
  const plugins = new Map<string, LoadedPlugin>();
  const skipped: string[] = [];
  const names = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith('plugin-'))
    .map((e) => e.name)
    .sort(compareCodeUnits);
  for (const name of names) {
    const pkg = path.join(dir, name);
    const manifestFile = path.join(pkg, 'manifest.json');
    if (!fs.existsSync(manifestFile)) continue;
    let logic: unknown;
    try {
      logic = (JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as { logic?: unknown }).logic;
    } catch (e) {
      skipped.push(`Skipped plugin ${name}: could not read the manifest (${(e as Error).message})`);
      continue;
    }
    if (typeof logic === 'string' && !fs.existsSync(path.join(pkg, logic))) {
      skipped.push(`Skipped plugin ${name}: there is no build (${logic}). Build it with npm run build:plugin`);
      continue;
    }
    let plugin: LoadedPlugin;
    try {
      plugin = runner.load(pkg);
    } catch (e) {
      skipped.push(`Skipped plugin ${name}: ${(e as Error).message}`);
      continue;
    }
    const same = plugins.get(plugin.manifest.id);
    if (same) throw new Error(`Package id ${plugin.manifest.id} appears twice: ${path.basename(same.dir ?? '')}, ${name}. The core does not start until one is removed`);
    plugins.set(plugin.manifest.id, plugin);
  }
  return { plugins, skipped };
}
