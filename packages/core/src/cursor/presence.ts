// 작업에 붙어 있는 사람(032 47절, rawdev 2026-12-06). 사람은 그 사람의 키로 작업의 알림(SSE)을 받는 화면이 하나 이상 있으면 붙어 있다. 한 사람이
// 화면을 여럿 열어도 하나다. 붙어 있는 AI 대화는 커서(cursor.ts)가 안다. 지금 상태일 뿐 기록이 아니므로 코어의 메모리에만 두고 주소와 키는 두지 않는다.
import type { ParticipantId } from '@aic/protocol';

export class Presence {
  /** 작업마다 사람마다 열린 화면의 수. */
  private readonly docs = new Map<string, Map<ParticipantId, number>>();

  /**
   * 붙어 있는 사람이 바뀌면(처음 화면을 엶, 마지막 화면을 닫음) 부른다. attached 는 붙었는지다. 엔진이 presence 알림으로 보내고, 커서를 쥔
   * 사람의 화면이 모두 닫혔는지를 커서에 알린다.
   */
  constructor(private readonly changed: (documentId: string, participant: ParticipantId, attached: boolean) => void = () => {}) {}

  /** 그 사람의 화면이 작업의 알림을 받기 시작했다. 돌려준 함수로 닫는다. 두 번 불러도 한 번만 닫는다. */
  attach(documentId: string, participant: ParticipantId): () => void {
    let people = this.docs.get(documentId);
    if (!people) {
      people = new Map();
      this.docs.set(documentId, people);
    }
    const n = people.get(participant) ?? 0;
    people.set(participant, n + 1);
    if (n === 0) this.changed(documentId, participant, true);
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      const now = this.docs.get(documentId);
      const left = (now?.get(participant) ?? 0) - 1;
      if (!now || left < 0) return;
      if (left > 0) {
        now.set(participant, left);
        return;
      }
      now.delete(participant);
      if (now.size === 0) this.docs.delete(documentId);
      this.changed(documentId, participant, false);
    };
  }

  /** 그 작업에 붙어 있는 사람. id 차례다. */
  people(documentId: string): ParticipantId[] {
    return [...(this.docs.get(documentId)?.keys() ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /**
   * 참여자를 뺐다(032 47절 4번). 그 사람의 화면은 서버가 닫고, 여기서는 붙어 있는 표시를 곧바로 지운다. only 를 주면 그 작업에서만 한다(원격
   * 참여자를 작업의 목록에서 뺐을 때, cursor.md 13절 10번).
   */
  dropParticipant(participant: ParticipantId, only?: string): void {
    for (const [documentId, people] of this.docs) {
      if (only !== undefined && documentId !== only) continue;
      if (!people.delete(participant)) continue;
      if (people.size === 0) this.docs.delete(documentId);
      this.changed(documentId, participant, false);
    }
  }
}
