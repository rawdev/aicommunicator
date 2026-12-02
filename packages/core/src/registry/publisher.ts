// 등록 사이트가 아는 제작자의 소개(rawdev 2026-11-25 "호스트에도 넣기"). 사이트는 플러그인 상세(GET /api/plugins/<id>)에 올린 계정이
// 스스로 쓴 한 줄 소개(200자까지)와 링크 하나(https 만)를 publisher 로 싣는다. 사이트가 아직 싣지 않으면 칸이 없다. 코어는 사람이
// 화면에서 [소개] 를 열 때만, 등록 사이트에서 받아 설치한 플러그인(만든 곳이 account)에 대해서만 묻는다. 목록에서는 묻지 않는다.
// 사이트의 응답은 믿지 않는 입력으로 본다(advisories.ts 와 같다). 칸마다 검사하고 틀리면 null 로 둔다. AI 에게는 건네지 않는다.

/** 화면에 건네는 제작자의 소개. */
export interface Publisher {
  /** 올린 계정. 플러그인 id 의 앞부분과 같다. */
  name: string;
  /** 제작자가 쓴 한 줄 소개. 한 줄로 고르고 PUBLISHER_LIMITS.bio 자까지 자른다. */
  bio: string | null;
  /** https 주소. 화면은 링크로 만들지 않고 글로만 보인다. */
  link: string | null;
}

/** 소개의 글자(코드 포인트) 수, 링크의 길이, 사이트를 기다리는 시간의 한도. 사이트가 받는 한도와 같다(둘 다 200). */
export const PUBLISHER_LIMITS = { bio: 200, link: 200, timeoutMs: 5_000 } as const;

/** 제어 글자와 보이지 않는 형식 글자(폭 없는 글자, 방향을 바꾸는 글자, 태그 글자), 짝이 없는 서로게이트. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f]|\p{Cf}|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/gu;

/** 한 줄 소개. 줄바꿈과 탭은 빈칸으로, 제어 글자와 보이지 않는 형식 글자는 지우고, 빈칸을 하나로 줄인 뒤 자른다. 남는 것이 없으면 null. */
export function publisherBio(x: unknown): string | null {
  if (typeof x !== 'string') return null;
  const line = x
    .replace(/[\r\n\t\u0085\u2028\u2029]/g, ' ')
    .replace(HIDDEN, '')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = [...line].slice(0, PUBLISHER_LIMITS.bio).join('').trim();
  return cut ? cut : null;
}

/**
 * 링크. https 주소로 읽히고, 사용자 이름과 비밀번호가 없고, 제어 글자나 빈칸이 없고, 고른 주소가 PUBLISHER_LIMITS.link 자를 넘지 않을 때만
 * 남긴다. 고른 주소(URL 의 href)를 돌려주어 화면에 보이는 글이 실제 주소와 같게 한다.
 */
export function publisherLink(x: unknown): string | null {
  if (typeof x !== 'string' || x.length > PUBLISHER_LIMITS.link || x.length === 0) return null;
  if (/[\s\u0000-\u001f\u007f-\u009f]|\p{Cf}/u.test(x)) return null;
  let u: URL;
  try {
    u = new URL(x);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || !u.hostname) return null;
  return u.href.length <= PUBLISHER_LIMITS.link ? u.href : null;
}

/** 플러그인 상세 응답에서 publisher 를 고른다. name 이 그 플러그인 id 의 앞부분(account)과 다르거나 모양이 틀리면 전체가 null 이다. */
export function publisherOf(detail: unknown, account: string): Publisher | null {
  if (typeof detail !== 'object' || detail === null || Array.isArray(detail)) return null;
  const p = (detail as { publisher?: unknown }).publisher;
  if (typeof p !== 'object' || p === null || Array.isArray(p)) return null;
  const o = p as Record<string, unknown>;
  if (typeof o.name !== 'string' || o.name !== account) return null;
  return { name: o.name, bio: publisherBio(o.bio), link: publisherLink(o.link) };
}
