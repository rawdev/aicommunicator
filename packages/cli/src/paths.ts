// 데이터 폴더와 설치 패키지 안 파일의 위치(035 5절, 8절).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 4320;

/** 설치해 쓸 때의 기본 데이터 폴더. AIC_HOME 이 있으면 그것이다. */
export function defaultDataDir(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (env.AIC_HOME) return p.resolve(env.AIC_HOME);
  if (platform === 'win32') return p.join(env.LOCALAPPDATA ?? p.join(home, 'AppData', 'Local'), 'aic');
  if (platform === 'linux' && env.XDG_DATA_HOME) return p.join(env.XDG_DATA_HOME, 'aic');
  return p.join(home, '.aic');
}

export interface Layout {
  /** installed: npm 으로 설치한 패키지(빌드된 bin/aic.js). source: 저장소에서 tsx 로 켠 것. */
  mode: 'installed' | 'source';
  /** 패키지의 뿌리. package.json 이 있다. */
  root: string;
  hostUiDir: string;
  /** 함께 들어간 플러그인의 폴더. plugin-* 폴더들이 있다. */
  pluginsDir: string;
  /** 이 명령을 다시 부를 때 쓰는 node 인자. 대화창 설정과 뒤에서 켜기에 쓴다. */
  nodeArgs: string[];
  /** aic plugin new 가 복사하는 플러그인 시작 틀의 폴더. */
  templateDir: string;
  /** aic plugin guide 가 보이는 플러그인 만드는 지침 파일. 아직 없을 수 있다. */
  guideFile: string;
}

/**
 * 설치 패키지는 bin/aic.js, host-ui/, plugins/, schema/, template/, plugin-guide.md 를 함께 담는다(build.mjs).
 * 소스로 켤 때(packages/cli/src/aic.ts)는 저장소의 packages 를 본다. 시작 틀과 지침 파일은 두 경우 모두 패키지 뿌리에 있다.
 */
export function layout(here = path.dirname(fileURLToPath(import.meta.url))): Layout {
  const root = path.resolve(here, '..');
  const templateDir = path.join(root, 'template', 'plugin');
  const guideFile = path.join(root, 'plugin-guide.md');
  if (fs.existsSync(path.join(root, 'host-ui', 'index.html'))) {
    return { mode: 'installed', root, hostUiDir: path.join(root, 'host-ui'), pluginsDir: path.join(root, 'plugins'), nodeArgs: [path.join(here, 'aic.js')], templateDir, guideFile };
  }
  const repo = path.resolve(root, '../..');
  return {
    mode: 'source',
    root,
    hostUiDir: path.join(repo, 'packages', 'host-ui', 'src'),
    pluginsDir: path.join(repo, 'packages'),
    nodeArgs: ['--import', import.meta.resolve('tsx'), path.join(here, 'aic.ts')],
    templateDir,
    guideFile,
  };
}

export function version(l: Layout): string {
  try {
    return (JSON.parse(fs.readFileSync(path.join(l.root, 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return '0.0.0';
  }
}

/** npx 로 부르면 패키지가 npm 의 임시 저장소(_npx)에 있다. 그 경로는 지워질 수 있다. */
export function isNpxCache(l: Layout): boolean {
  return l.root.split(/[\\/]/).includes('_npx');
}
