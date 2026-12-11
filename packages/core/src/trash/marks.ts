// 휴지통의 작업과 영구 삭제한 작업을 메모리에 둔 것(rawdev 2026-12-11 "작업 지우기는 휴지통으로"). 작업에 매인 요청마다 휴지통인지 DB 에 물으면
// 원격 DB 에서 요청마다 왕복이 하나 늘어나므로(tests/storage/round-trips.test.ts) 저장소마다 처음 물을 때 한 번 읽고 기억한다. 이 코어가 휴지통으로
// 옮기거나 되살리거나 영구 삭제하면 바로 고치고, 처음 화면이 휴지통을 읽을 때(server.ts 의 readHome), AI 가 작업 목록을 읽을 때(list_documents),
// 저장소가 바뀔 때 다시 맞춘다. 같은 서버 DB 를 쓰는 다른 컴퓨터의 코어가 옮긴 것은 그때까지 모른다(영구 삭제한 작업은 그래도 DocTx.documentExists 가
// 없다고 해 "찾지 못함" 으로 거절된다). 엔진이 하나를 쥐고(Engine.trashMarks) 서버와 MCP 가 함께 쓴다.
import type { DocumentRow } from '../store/store.ts';

/** 작업 하나의 표시. 휴지통의 작업이면 deletedAt 이, 영구 삭제한 작업이면 purgedAt 이 있다. */
export interface TrashMark {
  deletedAt?: string;
  purgedAt?: string;
}

export class TrashMarks {
  /** 저장소마다 휴지통의 작업과 영구 삭제한 작업의 id 와 표시. 아직 읽지 않았거나 잊은 저장소는 없다. */
  private readonly byStorage = new Map<string, Map<string, TrashMark>>();
  /** 저장소마다 읽는 중인 것. 그 사이 이 코어가 휴지통을 바꾸면 지워서, 끝난 읽기가 옛 상태를 넣지 않게 한다. */
  private readonly loading = new Map<string, Promise<Map<string, TrashMark>>>();
  /** 이 코어가 휴지통을 바꾼 차례. note 가 읽기 전에 받은 차례와 견준다. */
  private changes = 0;

  constructor(
    /** 저장소 하나의 휴지통의 작업과 영구 삭제한 작업을 DB 에서 읽는다(removedDocuments). */
    private readonly load: (storage: string) => Promise<DocumentRow[]>,
    /** 작업이 있는 저장소의 이름. */
    private readonly storageOf: (documentId: string) => string,
  ) {}

  /**
   * 작업의 표시. 휴지통에도 없고 영구 삭제하지도 않았으면 null 이다. 그 저장소를 읽지 못하면(저장소가 닫혔거나 DB 오류) 기억하지 않고 null 을
   * 돌려준다. 그 요청은 그 저장소를 읽다가 제 오류로 거절된다.
   */
  async mark(documentId: string): Promise<TrashMark | null> {
    const marks = await this.marks(this.storageOf(documentId)).catch(() => null);
    return marks?.get(documentId) ?? null;
  }

  /**
   * 이 코어가 휴지통으로 옮겼거나({ deletedAt }) 되살렸거나(null) 영구 삭제했다({ purgedAt }). 읽어 둔 저장소면 고치고, 읽는 중이면 그 읽기를
   * 버린다.
   */
  set(documentId: string, mark: TrashMark | null): void {
    this.changes += 1;
    const storage = this.storageOf(documentId);
    this.loading.delete(storage);
    const marks = this.byStorage.get(storage);
    if (!marks) return;
    if (mark === null) marks.delete(documentId);
    else marks.set(documentId, mark);
  }

  /** 읽기 전에 받아 두는 차례. note 에 넘긴다. */
  version(): number {
    return this.changes;
  }

  /**
   * 저장소 하나의 휴지통을 새로 읽은 것(removedDocuments 의 줄)으로 바꾼다. 읽는 사이 이 코어가 휴지통을 바꿨으면(version 이 다르면) 옛 상태이므로
   * 넣지 않는다.
   */
  note(storage: string, rows: DocumentRow[], version: number): void {
    if (version !== this.changes) return;
    this.loading.delete(storage);
    this.byStorage.set(storage, marksOf(rows));
  }

  /** 모두 잊는다. 다음에 물을 때 저장소마다 다시 읽는다. 저장소를 더하거나 빼거나 다시 열었을 때, 작업을 가져왔을 때, AI 가 작업 목록을 읽을 때 부른다. */
  forget(): void {
    this.changes += 1;
    this.byStorage.clear();
    this.loading.clear();
  }

  private marks(storage: string): Promise<Map<string, TrashMark>> {
    const have = this.byStorage.get(storage);
    if (have) return Promise.resolve(have);
    const running = this.loading.get(storage);
    if (running) return running;
    const p: Promise<Map<string, TrashMark>> = this.load(storage).then(
      (rows) => {
        const marks = marksOf(rows);
        if (this.loading.get(storage) === p) {
          this.loading.delete(storage);
          this.byStorage.set(storage, marks);
        }
        return marks;
      },
      (e: unknown) => {
        if (this.loading.get(storage) === p) this.loading.delete(storage);
        throw e;
      },
    );
    this.loading.set(storage, p);
    return p;
  }
}

function marksOf(rows: DocumentRow[]): Map<string, TrashMark> {
  const out = new Map<string, TrashMark>();
  for (const r of rows) {
    if (r.purgedAt) out.set(r.id, { purgedAt: r.purgedAt });
    else if (r.deletedAt) out.set(r.id, { deletedAt: r.deletedAt });
  }
  return out;
}
