// AI 의 활동(032 22절 2번). 사람이 옮기기 확인을 기다리는 동안 AI 가 무엇을 하는지 화면의 기다림 상자에 보이려는 것이다.
// 지금 상태를 보이는 것이지 기록이 아니므로 저장하지 않는다. 코어를 다시 켜면 비어서 시작한다. AI 참여자의 것만 두는지는
// 부르는 쪽이 참여자의 종류를 보고 정한다.
import type { AiActivityView, ParticipantId } from '@aic/protocol';

/** doing 한 줄의 한도(코드 포인트). 넘으면 자른다. */
export const DOING_MAX = 120;

interface Entry {
  /** 그 참여자의 키로 열린 알림 연결(events)의 수. */
  watching: number;
  /** 마지막 연결이 닫힌 때. aic watch 는 깨울 제안을 찾으면 끝나므로, 제안 뒤에 닫혔으면 AI 를 깨운 것이다. */
  watchEndedAt?: string;
  lastCall?: { tool: string; at: string };
  doing?: { text: string; at: string };
  /** read_selection 으로 마지막에 읽은 선택 id. aic watch 가 같은 선택으로 다시 깨우지 않게 한다(rawdev 2026-11-18). */
  seenSelection?: string;
}

/** AI 가 적은 doing 을 한 줄로 모으고 한도에서 자른다. 빈 글은 적지 않은 것으로 본다. */
export function doingLine(text: string | undefined): string | null {
  const one = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!one) return null;
  return [...one].slice(0, DOING_MAX).join('');
}

export class Activity {
  private readonly docs = new Map<string, Map<ParticipantId, Entry>>();
  /** 이 코어가 켜진 때. 읽은 선택은 메모리에만 두므로, 코어를 다시 켜기 전의 선택으로는 깨우지 않는다. */
  readonly startedAt: string;

  /** 바뀌면 부른다. 서버가 event: activity 알림으로 보낸다. */
  constructor(
    private readonly changed: (documentId: string, participant: ParticipantId) => void,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    this.startedAt = now();
  }

  /** read_selection 으로 그 선택을 읽었다. 화면에 보이는 활동이 아니므로 알리지 않는다. */
  sawSelection(documentId: string, participant: ParticipantId, selection: string): void {
    this.entry(documentId, participant).seenSelection = selection;
  }

  /** 그 참여자가 마지막으로 읽은 선택 id. */
  seenSelection(documentId: string, participant: ParticipantId): string | null {
    return this.docs.get(documentId)?.get(participant)?.seenSelection ?? null;
  }

  private entry(documentId: string, participant: ParticipantId): Entry {
    let doc = this.docs.get(documentId);
    if (!doc) {
      doc = new Map();
      this.docs.set(documentId, doc);
    }
    let e = doc.get(participant);
    if (!e) {
      e = { watching: 0 };
      doc.set(participant, e);
    }
    return e;
  }

  /** 알림 연결을 열었다. 지켜보는지가 바뀔 때만 알린다. */
  open(documentId: string, participant: ParticipantId): void {
    const e = this.entry(documentId, participant);
    e.watching += 1;
    if (e.watching === 1) this.changed(documentId, participant);
  }

  /** 알림 연결이 닫혔다. */
  close(documentId: string, participant: ParticipantId): void {
    const e = this.entry(documentId, participant);
    if (e.watching === 0) return;
    e.watching -= 1;
    if (e.watching === 0) {
      e.watchEndedAt = this.now();
      this.changed(documentId, participant);
    }
  }

  /** MCP 도구를 불렀다. doing 이 있으면 그 글도 바꾼다. 없으면 앞의 doing 을 그대로 둔다. */
  called(documentId: string, participant: ParticipantId, tool: string, doing?: string): void {
    const e = this.entry(documentId, participant);
    const at = this.now();
    e.lastCall = { tool, at };
    const text = doingLine(doing);
    if (text) e.doing = { text, at };
    this.changed(documentId, participant);
  }

  /** 그 참여자의 지금 활동. 아무것도 없었으면 지켜보지 않고 요청도 없다. */
  view(documentId: string, participant: ParticipantId): Pick<AiActivityView, 'watching' | 'watchEndedAt' | 'lastCall' | 'doing'> {
    const e = this.docs.get(documentId)?.get(participant);
    return { watching: (e?.watching ?? 0) > 0, watchEndedAt: e?.watchEndedAt ?? null, lastCall: e?.lastCall ?? null, doing: e?.doing ?? null };
  }
}
