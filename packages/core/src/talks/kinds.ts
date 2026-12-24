// 토론의 기록(record talk)과 질문함을 가리는 것. 엔진과 읽기가 함께 쓰므로 다른 코어 코드를 들이지 않는다.
import type { RecordId } from '@aic/protocol';

/** 작업의 내용이 아니라 곁에 쌓이는 공통 revision 의 종류인가. 질문함의 것과 토론의 기록이다. */
export const isSideKind = (kind: string): boolean => kind === 'question' || kind === 'talk';

/** 토론의 기록인가. 되돌리기가 건너뛴다. */
export const isTalkRecord = (r: { type: string; owner: RecordId | null }): boolean => r.owner === null && r.type === 'talk';
