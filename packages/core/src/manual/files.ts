// 플러그인의 설명서와 예제 파일(037 5절), 출력에 넣을 고정 파일 읽기. 코어는 플러그인 논리를 부르지 않고 패키지 폴더의 파일만 읽는다. 모양과 한도의 검사는
// 등록 사이트와 같은 aicommunicator-plugin-check 의 것을 쓴다. 엔진이 플러그인 목록에 설명서와 예제가 있는지 적을 때도 쓰므로
// 엔진에 기대지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { iconProblem, parseManual, parseSample, type SampleFile } from '../../../manifest/src/index.ts';
import type { LoadedPlugin, PluginSample } from '../runner/runner.ts';

/**
 * 패키지 폴더 안의 파일 경로. manifest 검사가 상대 경로의 모양을 이미 보았고, 여기서는 링크로 폴더 밖을 가리키는 것까지 막는다.
 * 폴더가 없는 플러그인(시험에서 코드로 만든 것)이나 파일이 없으면 null 이다.
 */
function docFile(plugin: LoadedPlugin, rel: string | undefined): string | null {
  if (!plugin.dir || rel === undefined) return null;
  const file = path.join(plugin.dir, ...rel.split('/'));
  try {
    const real = fs.realpathSync(file);
    const root = fs.realpathSync(plugin.dir);
    if (!real.startsWith(root + path.sep) || !fs.statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

/**
 * 출력에 넣을 패키지의 고정 파일의 바이트(renderOutput 과 renderPart 의 assets 의 bundle, concept/bundled.ts). 폴더가 없는 플러그인이거나 파일이 없거나
 * 폴더 밖을 가리키거나 읽지 못하면 null 이다. 경로의 모양은 부르는 쪽이 이미 보았다.
 */
export function readPackageFile(plugin: LoadedPlugin, rel: string): Buffer | null {
  const file = docFile(plugin, rel);
  if (!file) return null;
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

/** 목록(list_plugins, 플러그인 창)에 싣는 2단계의 있음(037 3절). 설명서는 파일이 있을 때만 true 이고, 예제는 파일이 있는 것만 적는다. */
export function pluginDocs(plugin: LoadedPlugin): { manual: boolean; samples: Array<{ id: string; title: string }> } {
  const m = plugin.manifest;
  return {
    manual: docFile(plugin, m.manual) !== null,
    samples: (m.samples ?? []).filter((s) => docFile(plugin, s.file) !== null).map((s) => ({ id: s.id, title: s.title })),
  };
}

/**
 * 대표 아이콘의 경로(036 16절). manifest 의 icon 이 가리키는 파일이 폴더에 있고 검사를 지날 때만 그 경로(ui/<파일>)이고, 아니면 null 이다.
 * 화면은 `/plugin/<id>/<경로>` 로 읽어 그림으로만 보인다. 손으로 넣은 폴더는 묶음 검사를 거치지 않으므로 여기서 같은 검사를 한다.
 */
export function pluginIcon(plugin: LoadedPlugin): string | null {
  const rel = plugin.manifest.icon;
  const file = docFile(plugin, rel);
  if (!file || rel === undefined) return null;
  try {
    return iconProblem(fs.readFileSync(file)) === null ? rel : null;
  } catch {
    return null;
  }
}

/** 설명서 글. manifest 에 없으면 { text: null } 이고, 파일이 없거나 한도를 넘으면 problem 이다. */
export function readManualFile(plugin: LoadedPlugin): { text: string | null; problem?: string } {
  const rel = plugin.manifest.manual;
  if (rel === undefined) return { text: null };
  const file = docFile(plugin, rel);
  if (!file) return { text: null, problem: `Manual file ${rel} is not in the plugin folder` };
  const read = parseManual(fs.readFileSync(file));
  return read.ok ? { text: read.text } : { text: null, problem: `${rel}: ${read.problem}` };
}

/** 예제 하나를 읽어 검사한다. 파일이 없거나 모양이 틀리면 problem 이다. */
export function readSampleFile(plugin: LoadedPlugin, sample: PluginSample): { sample: SampleFile } | { problem: string } {
  const file = docFile(plugin, sample.file);
  if (!file) return { problem: `File ${sample.file} of sample ${sample.id} is not in the plugin folder` };
  const read = parseSample(fs.readFileSync(file));
  return read.ok ? { sample: read.sample } : { problem: `Sample ${sample.id} (${sample.file}): ${read.problem}` };
}
