// 가져온 작업에서 가져오기 전에 쓴 글을 가리는 법. 작업 개요(reads.ts)와 질문함(questions/view.ts)이 함께 쓴다. 엔진이 부르는 곳에서도 들일 수 있게 따로 둔다.

/** 파일이 적은 때와 이 컴퓨터의 시계가 조금 다를 수 있어 가져온 뒤의 것으로 보는 여유(writtenBeforeImport). 서버 DB 를 여러 컴퓨터가 쓸 때다. */
const IMPORT_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * 작업 개요가 이 작업을 파일에서 가져오기 전에 쓰였는가(draft_work_reading_note.md 7절 2번). 가져온 때(documents.imported_at)는 이 저장소가 적지만
 * revision 의 때는 파일이 적은 값이라 믿을 수 없다. 그래서 가져온 때와 지금(시계 여유 포함) 사이에 쓰인 것만 가져온 뒤의 것으로 보고, 앞이거나 뒤이거나
 * 읽지 못하면 가져오기 전의 것으로 본다. 파일이 가져온 때보다 뒤로 적은 때는 가져올 때 그 앞으로 고친다(store/transfer.ts). 가져온 작업이 아니면 false 다.
 */
export function writtenBeforeImport(at: string, importedAt: string | null | undefined, now: number = Date.now()): boolean {
  if (!importedAt) return false;
  const written = Date.parse(at);
  const imported = Date.parse(importedAt);
  if (Number.isNaN(written) || Number.isNaN(imported)) return true;
  return !(written >= imported && written <= now + IMPORT_CLOCK_SKEW_MS);
}
