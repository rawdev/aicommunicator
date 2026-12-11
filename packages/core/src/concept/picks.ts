// 사람이 화면에서 고르기만 하고 보내지 않은 것(032 30절 11번, rawdev 2026-11-18). 코어는 기록하지 않고 선택 번호도 만들지 않으며,
// 작업과 참여자와 화면마다 마지막 하나만 메모리에 둔다. 알림을 보내지 않아 aic watch 도 깨지 않는다. 깨어날 때마다 AI 가 한 차례를
// 쓰고 사람은 그림에서 자주 누르기 때문이다. AI 는 read_selection 으로 보낸 선택과 나누어 읽는다. 코어를 다시 켜면 없어진다.
import type { RecordId, RevisionId } from '@aic/protocol';
import { counted } from '../plural.ts';

/** 개념 화면(플러그인 화면)에서 고른 것. payload 와 records 는 보내는 선택(shareSelection)과 같은 모양이다. */
export interface ConceptPick {
  kind: 'concept';
  participant: string;
  instance: RecordId;
  /** 화면이 그렸다고 알린 기준. */
  base: RevisionId;
  payload: Record<string, unknown>;
  records: RecordId[];
  at: string;
}

/** 호스트 화면의 결과물 탭에서 끌어 고른 글. 보내는 결과물 선택과 같은 모양이다. */
export interface TextPick {
  kind: 'artifact';
  participant: string;
  artifact: string;
  start: number;
  end: number;
  text: string;
  targets: string[];
  at: string;
}

export type ScreenPick = ConceptPick | TextPick;

/** 화면 하나를 가리키는 이름. 개념 화면은 인스턴스마다, 결과물 탭은 하나다. */
export function pickSlot(p: { kind: 'concept'; instance: RecordId } | { kind: 'artifact' }): string {
  return p.kind === 'concept' ? `concept:${p.instance}` : 'artifact';
}

export class ScreenPicks {
  /** 작업 id -> (참여자, 화면) -> 고른 것. */
  private readonly byDocument = new Map<string, Map<string, ScreenPick>>();

  /** 같은 참여자의 같은 화면에서 고른 것은 덮어쓴다. */
  set(documentId: string, pick: ScreenPick): void {
    const doc = this.byDocument.get(documentId) ?? new Map<string, ScreenPick>();
    this.byDocument.set(documentId, doc);
    doc.set(`${pick.participant}\n${pickSlot(pick)}`, pick);
  }

  /** 그 참여자의 그 화면에서 고른 것을 지운다. slot 을 주지 않으면 그 참여자의 개념 화면 것을 모두 지운다. 지운 것이 있었는지 돌려준다. */
  clear(documentId: string, participant: string, slot?: string): boolean {
    const doc = this.byDocument.get(documentId);
    if (!doc) return false;
    let cleared = false;
    for (const key of [...doc.keys()]) {
      const [who, where] = key.split('\n');
      if (who !== participant || (slot !== undefined ? where !== slot : !where.startsWith('concept:'))) continue;
      doc.delete(key);
      cleared = true;
    }
    if (doc.size === 0) this.byDocument.delete(documentId);
    return cleared;
  }

  /** 그 작업에서 고른 것을 모두 지운다. 작업을 영구 삭제했을 때 부른다(trash/trash.ts). */
  forget(documentId: string): void {
    this.byDocument.delete(documentId);
  }

  /** 그 작업에서 지금 고른 것. 최근 것이 앞에 온다. */
  list(documentId: string): ScreenPick[] {
    return [...(this.byDocument.get(documentId)?.values() ?? [])].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }
}

/** 고른 때부터 흐른 시간. "12초 전", "3분 전", "2시간 전". */
export function pickAge(at: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  if (s < 60) return `${counted(s, 'second')} ago`;
  if (s < 3600) return `${counted(Math.floor(s / 60), 'minute')} ago`;
  return `${counted(Math.floor(s / 3600), 'hour')} ago`;
}
