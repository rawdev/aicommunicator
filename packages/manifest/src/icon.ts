// 플러그인의 대표 아이콘(036 16절, rawdev 2026-11-25). manifest 의 icon 은 ui/ 바로 아래의 SVG 파일 하나다. 새 작업 화면과 등록
// 사이트가 플러그인을 고르는 곳에 보인다. 올린 사람이 만든 파일이므로 그림으로만(img) 보이고, 그 전제에서도 스크립트, 바깥 주소,
// 다른 문서를 끌어오는 것은 파일에 들어 있지 못하게 검사한다. 코어, aic 명령, 등록 사이트가 같은 검사를 쓴다.
import { isUiPath } from './manifest.ts';

/** 아이콘 파일의 크기 한도. 작은 그림 하나에 넉넉하고 목록에 여러 개를 올려도 가볍다. */
export const ICON_MAX_BYTES = 32 * 1024;

/** 아이콘 경로인가. ui/ 바로 아래의 .svg 파일이다. 코어가 `/plugin/<id>/ui/<파일>` 로 내보내는 곳과 같다. */
export function isIconPath(p: unknown): p is string {
  return isUiPath(p) && p.toLowerCase().endsWith('.svg');
}

/** 주소를 받는 속성의 값이 문서 안의 것(#id)인가. */
function insideOnly(text: string, pattern: RegExp): boolean {
  for (const m of text.matchAll(pattern)) {
    const value = (m[2] ?? m[3] ?? '').trim();
    if (!value.startsWith('#')) return false;
  }
  return true;
}

/**
 * 아이콘 파일의 검사. 문제의 설명이고 없으면 null 이다. UTF-8 글이고 `<svg` 로 시작하는 SVG 여야 한다. 스크립트, 다른 문서를 넣는 요소,
 * 움직임(animate, set), 이벤트 속성, 바깥 주소(href, src, url() 은 문서 안의 #id 만), DOCTYPE 과 ENTITY, @import 는 받지 않는다. 그림으로만 보일 때는 돌지 않는
 * 것들이지만, 아이콘을 다른 방식으로 보이는 화면이 생겨도 안전하게 하려는 것이다.
 */
export function iconProblem(data: Uint8Array): string | null {
  if (data.length === 0) return 'The icon file is empty';
  if (data.length > ICON_MAX_BYTES) return `The icon file is over ${ICON_MAX_BYTES.toLocaleString('en-US')} bytes (${data.length.toLocaleString('en-US')} bytes)`;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return 'The icon file is not UTF-8 text';
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) return 'The icon must not contain DOCTYPE or ENTITY';
  const body = text
    .replace(new RegExp('^' + String.fromCharCode(0xfeff)), '')
    .replace(/^\s*<\?xml[^>]*\?>/, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  if (!/^\s*<svg[\s>]/i.test(body)) return 'The icon file is not an SVG that starts with <svg';
  if (!/<\/svg>\s*$/i.test(body)) return 'The icon file does not end with </svg>';
  const banned = /<\s*(script|foreignObject|iframe|object|embed|audio|video|link|meta|style|animate|animateTransform|animateMotion|set)\b/i.exec(body);
  if (banned) return `The icon must not contain a ${banned[1]} element`;
  if (/[\s"'/]on[a-z]+\s*=/i.test(body)) return 'The icon must not contain event attributes (on...)';
  if (/javascript\s*:|@import/i.test(body)) return 'The icon must not contain javascript: addresses or @import';
  if (!insideOnly(body, /\b(xlink:href|href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) return 'href and src in the icon may only point to a #id inside the document (outside addresses and data: addresses are not accepted)';
  for (const m of body.matchAll(/url\(\s*(["']?)([^)"']*)\1\s*\)/gi)) {
    if (!m[2].trim().startsWith('#')) return 'url() in the icon may only point to a #id inside the document';
  }
  return null;
}
