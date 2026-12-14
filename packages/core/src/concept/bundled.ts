// HTML 출력에 넣는 플러그인 패키지의 고정 파일(rawdev 2026-12-15 "플러그인끼리의 데이터교환과 플러그인의 데이터를 분리하자", memos-and-files.md 8절 11번).
// 3D 엔진처럼 큰 고정 스크립트를 논리 파일에 담으면 부를 때마다 실행기가 그것을 읽고 돌려주는 값의 한도(8MB)도 쓴다. 그래서 플러그인은 파일을
// 패키지의 ui/ 에 두고 assets 에 { key, bundle: "ui/viewer.js" } 와 글에 <script>asset:<key></script> 만 내고, 코어가 저장하기 전에 그 자리를 파일의
// 글로 바꾼다. 작업 파일(asset:<키>, files/merge.ts)과 달리 읽을 때가 아니라 저장할 때 넣는다. 플러그인을 올리거나 지운 뒤에도 저장한 파일이
// 그대로여야 하기 때문이다.
// 쪽의 CSP 는 스크립트의 sha256 만 허락하고 그 값은 플러그인이 빌드 때 잰 것이다. 코어는 파일의 sha256 을 스스로 재어 맞지 않으면 거절한다. 그대로
// 저장하면 브라우저가 아무 말 없이 실행하지 않는 파일이 남기 때문이다.
// 이 파일은 저장 작업, 플러그인 호출, 파일 시스템을 모르는 순수한 검사와 글 만들기다. 파일은 manual/files.ts 의 readPackageFile 이 읽고 부르는 것은
// concept.ts 다.
import { isUiPath } from '../../../manifest/src/index.ts';
import { AicError } from '../engine/engine.ts';
import { scriptHash } from './compose.ts';

/** 플러그인 답의 assets 가운데 패키지의 파일을 가리키는 것. */
export interface BundleAsset {
  key: string;
  bundle: string;
}

/** 넣을 파일의 글과 그 sha256(base64). name 은 거절의 글에 쓰는 이름이다(플러그인 id 와 파일). */
export interface BundledScript {
  name: string;
  text: string;
  hash: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (what: string) => new AicError('PLUGIN_FAILURE', `${what}. Nothing was saved`);
const TOKEN = /asset:([A-Za-z0-9_-]+)/g;
/** 스크립트 요소를 끝내거나 새로 여는 글. SDK 의 htmlPage 가 스크립트에서 거절하는 것(html-page.js 의 HV_SCRIPT_BAD)과 같다. */
const SCRIPT_BAD = /<\/script|<script|<!--/i;

/** bundle 로 줄 수 있는 경로인가. 코어가 내보내는 ui/ 바로 아래의 .js 파일 하나다. */
export function isBundlePath(p: unknown): p is string {
  return isUiPath(p) && p.endsWith('.js');
}

/**
 * 파일의 바이트를 스크립트 요소에 넣을 글로 읽는다. UTF-8 이 아니면 거절하고, 줄바꿈의 CR 과 NUL 도 거절한다. 브라우저가 HTML 을 읽으며 CR 을 LF 로,
 * NUL 을 다른 글자로 바꿔 sha256 이 달라지기 때문이다. keys 는 같은 출력의 작업 파일 키다. 글에 asset:<그 키> 가 있으면 내려받을 때 바뀌어
 * 역시 맞지 않게 된다(compose.ts 의 composeHtml 과 같은 규칙).
 */
export function bundledScript(name: string, bytes: Uint8Array, keys: ReadonlySet<string>): BundledScript {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw fail(`${name} is not UTF-8 text, so it cannot be put in the output`);
  }
  const bad = SCRIPT_BAD.exec(text);
  if (bad) throw fail(`${name} contains ${bad[0]}, which would end its script element or open another, so it cannot be put in the output`);
  if (/[\r\u0000]/.test(text)) throw fail(`${name} has a CR line ending or a NUL character. A browser changes those while it reads the page, so the sha256 would not match and the script would not run. Write the file with LF line endings`);
  for (const m of text.matchAll(TOKEN)) if (keys.has(m[1])) throw fail(`${name} contains asset:${m[1]}, a file key of this output`);
  return { name, text, hash: scriptHash(text) };
}

/** 파일이 논리 파일에 적힌 sha256 과 맞지 않을 때. 둘을 따로 빌드했거나 파일만 바꾼 것이다. */
const otherBuild = (s: BundledScript, where: string) =>
  fail(`The sha256 of ${s.name} is not ${where}. The file in the package and the sha256 in the logic are from different builds, so a browser would not run the script. Build the plugin again`);

const META = /<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;

/**
 * 혼자 열리는 HTML 글의 <script>asset:<키></script> 를 파일의 글로 바꾼다. 바꾸는 것은 꼭 이 글이고 꼭 한 번 나와야 한다. 작업의 글에 든
 * asset:viewer 는 건드리지 않는다. 글을 자르고 이어 붙이므로 파일의 글에 든 $& 같은 것도 그대로다. 쪽의 CSP meta 가 그 파일의 sha256 을
 * 허락하지 않으면 거절한다.
 */
export function placeBundles(content: string, scripts: ReadonlyMap<string, BundledScript>): string {
  const policies = [...content.matchAll(META)].map((m) => m[0]).filter((m) => /\bhttp-equiv\s*=\s*["']?Content-Security-Policy\b/i.test(m));
  const places: Array<{ at: number; end: number; text: string }> = [];
  for (const [key, s] of scripts) {
    const tag = `<script>asset:${key}</script>`;
    const at = content.indexOf(tag);
    if (at === -1) throw fail(`The output names ${s.name} as asset ${key}, but has no ${tag} for it`);
    if (content.indexOf(tag, at + tag.length) !== -1) throw fail(`The output has ${tag} more than once (it must be once)`);
    if (!policies.length) throw fail(`The output has no Content-Security-Policy meta, so ${s.name} cannot be put in it. Make the page with htmlPage of the SDK`);
    if (!policies.every((p) => p.includes(`'sha256-${s.hash}'`))) throw otherBuild(s, 'in the Content-Security-Policy of the output');
    places.push({ at, end: at + tag.length, text: `<script>${s.text}</script>` });
  }
  places.sort((a, b) => a.at - b.at);
  const pieces: string[] = [];
  let at = 0;
  for (const p of places) {
    pieces.push(content.slice(at, p.at), p.text);
    at = p.end;
  }
  pieces.push(content.slice(at));
  return pieces.join('');
}

/**
 * 다른 화면을 넣는 쪽(renderOutput 의 page)이나 부분(renderPart 의 part)의 script 가 asset:<키> 이면 그 파일의 글로 바꾼다. script 는 하나뿐이므로
 * 밝힌 파일도 하나여야 한다. 적힌 hash 와 파일의 sha256 을 여기서 먼저 견주어 까닭을 알린다(compose.ts 가 바꾼 글로 다시 본다). 쪽이나 부분의
 * 모양이 틀렸으면 그대로 돌려주고 compose.ts 가 거절한다.
 */
export function withBundledScript(holder: unknown, scripts: ReadonlyMap<string, BundledScript>, where: string): unknown {
  if (scripts.size === 0 || !isObject(holder)) return holder;
  for (const [key, s] of scripts) if (holder.script !== `asset:${key}`) throw fail(`${where} names ${s.name} as asset ${key}, but its script is not asset:${key}`);
  const [s] = scripts.values();
  if (holder.hash !== s.hash) throw otherBuild(s, `the hash of ${where.charAt(0).toLowerCase()}${where.slice(1)}`);
  return { ...holder, script: s.text };
}
