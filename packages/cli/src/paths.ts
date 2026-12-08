// 데이터 폴더와 설치 패키지 안 파일의 위치(035 5절, 8절).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 4320;

/** Windows 의 옛 기본 데이터 폴더(%LOCALAPPDATA%\aic). 2026-12-08 전에는 언제나 이것이었다. */
export function legacyDataDir(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  return path.win32.join(env.LOCALAPPDATA ?? path.win32.join(home, 'AppData', 'Local'), 'aic');
}

/**
 * 설치해 쓸 때의 기본 데이터 폴더. AIC_HOME 이 있으면 그것이다.
 * Windows 는 %USERPROFILE%\.aic 다(home 은 os.homedir() 이고 Windows 에서는 %USERPROFILE% 다). Microsoft Store 판 앱(MSIX)과 그 앱이 띄운
 * 프로세스는 %USERPROFILE%\AppData 아래에 쓰는 파일을 앱 전용 사본에 써서, 옛 기본 폴더 %LOCALAPPDATA%\aic 가 두 벌로 갈라졌다(2026-12-08,
 * appdata.ts). 그래서 AppData 밖으로 옮겼다. 차례는 AIC_HOME, 있는 %USERPROFILE%\.aic, 있는 옛 폴더, 둘 다 없으면 %USERPROFILE%\.aic 다.
 * 옛 폴더를 이미 쓰는 사람의 작업이 말없이 사라진 것처럼 보이지 않게 옛 폴더가 있으면 그것을 쓰고, 옮기기는 사람이 한다(appdata.ts 의 안내).
 * MSIX 앱 안에서 옮기면 사본과 실제 폴더가 섞인 내용을 옮기게 되기 때문이다. exists 는 시험이 바꿔 넣는다.
 */
export function defaultDataDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
  exists: (dir: string) => boolean = fs.existsSync,
): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (env.AIC_HOME) return p.resolve(env.AIC_HOME);
  if (platform === 'win32') {
    const dot = p.join(home, '.aic');
    if (exists(dot)) return dot;
    const legacy = legacyDataDir(env, home);
    return exists(legacy) ? legacy : dot;
  }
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
