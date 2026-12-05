// 다른 화면을 넣은 HTML 출력(032 30절 15번, html-design.md 17절, rawdev 2026-12-05 "바로 구현해").
// html-design 의 쪽이 같은 작업의 다른 화면을 가리키면(renderOutput 의 screens 와 page.body 의 { screen: key }), 코어가 저장할 때 그 화면을 같은
// 기준과 같은 보기로 그려 그 자리에 넣는다. 플러그인은 다른 화면을 읽지 못하기 때문이다. 화면의 플러그인에 renderPart 가 있으면 그 부분(고정
// 스크립트로 움직인다)을, 없고 renderOutput 이 svg 를 내면 SDK 의 그림 부분(img 의 data: 주소, 확대와 옮기기)을 넣는다.
// 실행되는 것은 든 플러그인마다 하나인 고정 스크립트뿐이고, 쪽의 CSP 는 코어가 다시 잰 그 sha256 만 허락한다. 쪽은 SDK 의 htmlPage 가 엮는다.
// 서로 다른 플러그인의 고정 스크립트도 한 문서에서 돈다. 스크립트마다 감싼 즉시 실행 함수는 이름이 섞이지 않게 할 뿐 보안의 경계가 아니다.
// 그래서 넣는 스크립트는 코어에 올린 플러그인이 빌드 때 만든 것뿐이고, 작업의 글은 마크업과 JSON 데이터 칸으로만 들어간다.
// 쪽도 자기 고정 스크립트를 하나 낼 수 있다(page.script 와 page.hash, html-slides.md 22절의 이동 줄과 키). 부분의 것처럼 코어가 sha256 을 다시 재고
// CSP 가 그것만 더 허락한다. 플러그인이 빌드 때 만든 글이어야 하고 작업의 글을 담아서는 안 된다(부분의 script 와 같은 약속).
// 이 파일은 저장 작업과 플러그인 호출을 모르는 순수한 검사와 글 만들기다. 인스턴스를 찾고 플러그인을 부르는 것은 concept.ts 가 한다.
import { createHash } from 'node:crypto';
import { ERROR_CODES, type ErrorCode } from '@aic/protocol';
import { htmlPage, type HtmlPart } from '@aic/plugin-sdk/html-page';
import { HTML_PICTURE_PART, htmlPicturePart } from '@aic/plugin-sdk/html-picture';
import { AicError } from '../engine/engine.ts';
import { ASSET_KEY } from '../files/merge.ts';

/** 쪽 하나에 넣는 화면 수의 한도. 화면마다 플러그인을 부르고 글이 커진다. */
export const MAX_SCREENS = 40;
/** 화면 자리의 이름(page.body 의 { screen: key }). 플러그인이 정한다. */
const SCREEN_KEY = /^[A-Za-z0-9_-]{1,40}$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (what: string) => new AicError('PLUGIN_FAILURE', `The page the plugin produced to hold other screens ${what}`);

export interface ComposePage {
  title: string;
  lang?: string;
  meta?: string;
  css?: string;
  csp?: unknown;
  body: Array<string | { screen: string }>;
  /** 쪽 자신의 고정 스크립트와 그 sha256(base64). 둘은 함께 온다. */
  script?: string;
  hash?: string;
}

/**
 * renderOutput 의 screens 와 page 를 검사한다. 화면 자리 이름은 겹치지 않고, 밝힌 자리는 body 에 꼭 한 번 나오며, body 의 자리는 모두 밝힌
 * 것이어야 한다. 글은 고치지 않는다(htmlPage 가 스크립트가 든 글을 거절한다).
 */
export function composePlan(screens: unknown, page: unknown): { screens: Array<{ key: string; instance: string }>; page: ComposePage } {
  if (!Array.isArray(screens) || screens.length === 0) throw fail('has no screens list');
  if (screens.length > MAX_SCREENS) throw new AicError('RESOURCE_LIMIT', `The page puts ${screens.length} screens in it (limit ${MAX_SCREENS}). Nothing was saved`);
  const list: Array<{ key: string; instance: string }> = [];
  for (const s of screens) {
    if (!isObject(s) || typeof s.key !== 'string' || !SCREEN_KEY.test(s.key) || typeof s.instance !== 'string' || s.instance === '') throw fail('has a screens item that is not { key, instance }');
    if (list.some((x) => x.key === s.key)) throw fail(`names screen place ${s.key} twice`);
    list.push({ key: s.key, instance: s.instance });
  }
  if (!isObject(page) || typeof page.title !== 'string' || !Array.isArray(page.body)) throw fail('has no title or body');
  for (const k of ['lang', 'meta', 'css', 'script', 'hash'] as const) if (page[k] !== undefined && typeof page[k] !== 'string') throw fail(`has a ${k} that is not text`);
  if ((page.script === undefined) !== (page.hash === undefined)) throw fail('has a script without its sha256 or a sha256 without its script');
  if (typeof page.script === 'string' && scriptHash(page.script) !== page.hash) throw fail('has a script that does not match its sha256');
  const used = new Map<string, number>();
  for (const x of page.body) {
    if (typeof x === 'string') continue;
    if (!isObject(x) || typeof x.screen !== 'string' || Object.keys(x).length !== 1) throw fail('has a body item that is neither text nor { screen }');
    if (!list.some((s) => s.key === x.screen)) throw fail(`puts screen place ${x.screen} in the body without naming it in screens`);
    used.set(x.screen, (used.get(x.screen) ?? 0) + 1);
  }
  for (const s of list) if (used.get(s.key) !== 1) throw fail(`puts screen place ${s.key} in the body ${used.get(s.key) ?? 0} times (it must be once)`);
  return { screens: list, page: page as unknown as ComposePage };
}

/** 고정 스크립트의 sha256(base64). CSP 의 'sha256-...' 와 같은 값이다. */
export const scriptHash = (script: string) => createHash('sha256').update(script, 'utf8').digest('base64');

/**
 * 플러그인의 renderPart 답을 검사해 부분을 돌려준다. 거절이면 그 코드로(모르는 코드면 플러그인 실패로) 어느 화면인지 붙여 던진다. 부분의
 * 플러그인 id 가 그 화면의 플러그인이 아니거나 스크립트의 sha256 이 적힌 값과 다르면 플러그인 실패로 거절한다. 모양(한 section, 데이터 칸
 * 밖에 스크립트 없음)은 htmlPage 가 다시 본다.
 */
export function partOf(res: unknown, plugin: string, screen: string): HtmlPart {
  if (!isObject(res)) throw new AicError('PLUGIN_FAILURE', `${plugin} gave a part of the wrong shape for screen ${screen}`);
  if ('error' in res) throw screenFailure(res.error, String(res.summary ?? res.error), plugin, screen);
  const part = res.part;
  if (res.ok !== true || !isObject(part)) throw new AicError('PLUGIN_FAILURE', `${plugin} gave no part for screen ${screen}`);
  if (part.plugin !== plugin) throw new AicError('PLUGIN_FAILURE', `The part ${plugin} gave for screen ${screen} names another plugin (${String(part.plugin)})`);
  if (typeof part.script !== 'string' || typeof part.hash !== 'string' || scriptHash(part.script) !== part.hash) {
    throw new AicError('PLUGIN_FAILURE', `The script of the part ${plugin} gave for screen ${screen} does not match its sha256`);
  }
  return { plugin, markup: String(part.markup), css: String(part.css), script: part.script, hash: part.hash, csp: (part.csp ?? {}) as HtmlPart['csp'] };
}

/**
 * 넣는 화면의 플러그인이 거절한 것(renderPart 나 renderOutput 의 svg). 그 코드를 지키고(모르는 코드면 플러그인 실패) 어느 화면인지 붙인다.
 * 빈 지도처럼 AI 가 고칠 수 있는 거절이 플러그인 실패로 보이지 않게 한다.
 */
export function screenFailure(code: unknown, summary: string, plugin: string, screen: string): AicError {
  const known = ERROR_CODES.includes(code as ErrorCode) ? (code as ErrorCode) : 'PLUGIN_FAILURE';
  return new AicError(known, `${plugin} could not make screen ${screen} for the page: ${summary.replace(/\.$/, '')}. Nothing was saved`);
}

/** svg 글의 맨 위 요소에서 크기(CSS 픽셀)를 읽는다. width 와 height 가 있으면 그것이고, 없거나 퍼센트면 viewBox 다. 읽지 못하면 null. */
export function svgSize(svg: string): { width: number; height: number } | null {
  const root = /<svg\b((?:[^>"']|"[^"]*"|'[^']*')*)>/i.exec(svg);
  if (!root) return null;
  const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(root[1])?.slice(1).find((x) => x !== undefined) ?? null;
  const length = (v: string | null) => {
    const m = v === null ? null : /^\s*([0-9]*\.?[0-9]+)\s*(px)?\s*$/i.exec(v);
    const n = m ? Number(m[1]) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const vb = attr('viewBox')?.trim().split(/[\s,]+/).map(Number);
  const box = vb && vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0 ? { w: vb[2], h: vb[3] } : null;
  let w = length(attr('width'));
  let h = length(attr('height'));
  if (w === null && h === null && box) [w, h] = [box.w, box.h];
  else if (w === null && h !== null && box) w = (h * box.w) / box.h;
  else if (h === null && w !== null && box) h = (w * box.h) / box.w;
  return w === null || h === null ? null : { width: Math.round(w * 100) / 100, height: Math.round(h * 100) / 100 };
}

const TOKEN = /asset:([A-Za-z0-9_-]+)/g;

/**
 * 그림 부분의 img 에 넣을 svg 의 data: 주소. 파일을 가리키지 않으면 base64 다. 가리키면(renames 가 있으면) 퍼센트로 바꿔 적고, 밝힌 키의
 * asset:<키> 만 새 이름(asset:<새 키>)으로 그대로 둔다. 내려받을 때 코어가 그 자리에 파일의 data: 주소(base64)를 넣는다. base64 의 글자와
 * data:<형식>;base64, 는 퍼센트로 적은 주소 안에 그대로 들어가도 되는 글자다. 밝히지 않은 asset: 은 : 가 %3A 로 바뀌어 합쳐지지 않는다.
 */
export function pictureSrc(svg: string, renames: ReadonlyMap<string, string>): string {
  if (renames.size === 0) return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
  const pieces: string[] = [];
  let at = 0;
  try {
    for (const m of svg.matchAll(TOKEN)) {
      const to = renames.get(m[1]);
      if (to === undefined) continue;
      pieces.push(encodeURIComponent(svg.slice(at, m.index)), `asset:${to}`);
      at = m.index + m[0].length;
    }
    pieces.push(encodeURIComponent(svg.slice(at)));
  } catch {
    throw new AicError('PLUGIN_FAILURE', 'The SVG of a screen has broken text (an unpaired surrogate)');
  }
  return `data:image/svg+xml;charset=utf-8,${pieces.join('')}`;
}

/**
 * 넣는 화면의 파일 키를 쪽에서 겹치지 않는 이름으로 바꾼다. <화면 id>-<키> 이고, 이미 쓰였거나 너무 길면 <화면 id>-f<n> 이다.
 * taken 에 새 이름을 더한다.
 */
export function renameKeys(screen: string, keys: string[], taken: Set<string>): Map<string, string> {
  const out = new Map<string, string>();
  let n = 1;
  for (const k of keys) {
    let to = `${screen}-${k}`;
    while (!ASSET_KEY.test(to) || taken.has(to)) to = `${screen}-f${n++}`;
    taken.add(to);
    out.set(k, to);
  }
  return out;
}

/** 그림 부분 하나. svg 의 크기를 읽지 못하면 거절한다. */
export function picturePart(svg: string, renames: ReadonlyMap<string, string>, title: string, screen: string): HtmlPart {
  const size = svgSize(svg);
  if (!size) throw new AicError('PLUGIN_FAILURE', `Could not read the size of the SVG of screen ${screen} (width and height or viewBox on the top element)`);
  try {
    return htmlPicturePart({ src: pictureSrc(svg, renames), width: size.width, height: size.height, title });
  } catch (e) {
    if (e instanceof AicError) throw e;
    throw new AicError('PLUGIN_FAILURE', `Could not make the picture of screen ${screen}: ${(e as Error).message}`);
  }
}

/**
 * 쪽을 엮는다. parts 는 화면 자리 이름마다 넣을 부분이다. 파일 키(keys)가 고정 스크립트(부분의 것과 쪽의 것) 안에 나오면 내려받을 때 스크립트가
 * 바뀌어 CSP 의 sha256 과 맞지 않으므로 거절한다. htmlPage 의 거절(스크립트가 든 글, 같은 플러그인의 다른 스크립트)은 플러그인 실패로 바꾼다.
 */
export function composeHtml(page: ComposePage, parts: ReadonlyMap<string, HtmlPart>, keys: ReadonlySet<string>, meta: string): string {
  for (const part of parts.values()) {
    for (const m of part.script.matchAll(TOKEN)) {
      if (keys.has(m[1])) throw new AicError('PLUGIN_FAILURE', `The script of ${part.plugin === HTML_PICTURE_PART ? 'the picture part' : part.plugin} has asset:${m[1]}, a file key of this page`);
    }
  }
  for (const m of (page.script ?? '').matchAll(TOKEN)) {
    if (keys.has(m[1])) throw new AicError('PLUGIN_FAILURE', `The script of the page has asset:${m[1]}, a file key of this page`);
  }
  try {
    return htmlPage({
      title: page.title,
      ...(page.lang !== undefined ? { lang: page.lang } : {}),
      meta: [page.meta, meta].filter((x) => x).join('; '),
      ...(page.css !== undefined ? { css: page.css } : {}),
      ...(page.csp !== undefined ? { csp: page.csp as HtmlPart['csp'] } : {}),
      body: page.body.map((x) => (typeof x === 'string' ? x : parts.get(x.screen)!)),
      ...(page.script !== undefined ? { script: page.script, hash: page.hash } : {}),
    });
  } catch (e) {
    throw new AicError('PLUGIN_FAILURE', `Could not put the page together: ${(e as Error).message}. Nothing was saved`);
  }
}
