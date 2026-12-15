// 작업 파일의 id 와 플러그인에 건네는 파일의 사실(032 37절 7번). 엔진의 plan 과 files.ts 가 함께 쓴다. files.ts 는 엔진의 AicError 를 쓰므로
// 엔진이 files.ts 를 부르면 두 모듈이 서로 부르는 고리가 생긴다. 그래서 둘 다 부르지 않는 이 모듈에 둔다.
import type { WorkFileFacts } from '@aic/plugin-sdk';
import type { WorkFileRow } from '../store/store.ts';

/** 파일 id 의 모양. 작업 안의 차례 번호다. */
export const FILE_ID = /^file-[1-9][0-9]*$/;

/** 값 안에서 파일 id 와 똑같은 글 값을 모은다. 더 긴 글 안의 file-3 이나 객체의 열쇠는 세지 않는다. */
export function collectFileIds(value: unknown, out: Set<string>): void {
  if (typeof value === 'string') {
    if (FILE_ID.test(value)) out.add(value);
  } else if (Array.isArray(value)) {
    for (const v of value) collectFileIds(v, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectFileIds(v, out);
  }
}

/** 파일 id 를 번호 차례로. */
export const byFileNumber = (a: string, b: string) => Number(a.slice(5)) - Number(b.slice(5));

/** 파일 줄 하나의 사실. 글(text)은 넣지 않는다. 원본이 없는지는 줄의 original_removed_at 으로 안다. */
export function fileFacts(row: WorkFileRow): WorkFileFacts {
  return {
    kind: row.kind,
    mediaType: row.mediaType,
    bytes: row.bytes,
    fileName: row.fileName,
    large: row.large,
    originalRemoved: row.originalRemovedAt !== null,
    ...(row.width !== null && row.height !== null ? { width: row.width, height: row.height } : {}),
    ...(row.plugin ? { plugin: row.plugin } : {}),
  };
}

/**
 * plan 에 건넬 파일의 사실(rawdev 2026-11-29, aic.png 가 그림을 작업의 파일로 받기로 함). ids 가운데 파일 표에 있는 것만 번호 차례로 싣고,
 * 하나도 없으면 null 이다(칸을 두지 않는다). 글 파일의 글(text, textOmitted)은 싣지 않는다. 조작을 계산하는 데는 파일의 종류와 크기면 되고,
 * plan 은 조작마다 불리므로 줄인 글(파일마다 2만 자)을 매번 실어 보내지 않는다.
 */
export function planFileFacts(rows: ReadonlyMap<string, WorkFileRow>, ids: ReadonlySet<string>): Record<string, WorkFileFacts> | null {
  const out: Record<string, WorkFileFacts> = {};
  for (const id of [...ids].sort(byFileNumber)) {
    const row = rows.get(id);
    if (row) out[id] = fileFacts(row);
  }
  return Object.keys(out).length ? out : null;
}
