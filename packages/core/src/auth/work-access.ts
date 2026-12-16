// 작업마다 들어올 수 있는 원격 참여자(cursor.md 13절 10번, 032 47.2절, rawdev 2026-12-17). 작업마다 들어올 수 있는 원격 참여자(remote-<n>)의 목록을
// 그 작업의 저장소(work_access 표)에 둔다. 그래서 같은 DB 를 쓰는 다른 코어도 같은 목록을 본다.
// - 기본 참여자(human-1, ai-1)는 늘 모든 작업에 들어오고 목록에 넣지 않는다.
// - 원격 참여자는 목록에 있는 작업에만 들어온다. 갈래가 있어도 목록에 없으면 거절한다(코어는 갈래가 아니라 목록을 본다).
// - 보관 작업(archiveOf)은 줄을 두지 않고 원래 작업의 목록을 따른다.
// - 원격 참여자가 만든 작업에는 그 참여자를 넣는다(엔진의 insertNewDocument). 새로 더한 원격 참여자는 어느 작업에도 들어오지 못한다.
// 다른 코어가 바꾼 목록도 곧바로 따르도록 메모리에 두지 않고 원격 참여자의 요청마다 읽는다. 기본 참여자의 요청은 읽지 않는다.
import type { ParticipantId } from '@aic/protocol';
import type { Storage } from '../store/store.ts';
import { REMOTE_PREFIX } from './participants.ts';

/** 목록에 없어 거절한 까닭(cursor.md 13절 10번). HTTP 와 MCP 모두 PERMISSION_DENIED 의 reason 으로 준다. */
export const NOT_ON_WORK_LIST = 'not_on_work_list';

/** 보관 작업이 원래 작업을 따라가는 깊이의 한도. 보관 작업의 보관 작업은 만들지 않지만 손으로 만든 줄이 돌지 않게 막는다. */
const ARCHIVE_DEPTH = 4;

/** 작업의 목록이 정하는 참여자인가. 원격 참여자(remote-<n>)만이다. 기본 참여자와 그 밖의 참여자는 지금처럼 갈래로 본다. */
export function listedParticipant(participant: ParticipantId): boolean {
  return participant.startsWith(REMOTE_PREFIX);
}

/** 그 작업에 적용되는 목록. owner 는 목록을 가진 작업이다(보관 작업이면 원래 작업). */
export interface WorkAccessList {
  owner: string;
  participants: ParticipantId[];
}

export class WorkAccess {
  constructor(
    private readonly storage: Storage,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  /**
   * 그 작업에 적용되는 목록. 보관 작업이면 원래 작업의 목록이다. 작업이 없거나 영구 삭제했으면(원래 작업이 그렇더라도) null 이다. 휴지통의 작업은
   * 그대로 읽는다(휴지통의 거절은 따로다). 저장 작업 밖에서 부른다.
   */
  async read(documentId: string): Promise<WorkAccessList | null> {
    let id = documentId;
    for (let depth = 0; depth < ARCHIVE_DEPTH; depth++) {
      const found = await this.storage.transaction(
        id,
        async (tx): Promise<{ archiveOf: string } | { participants: string[] } | null> => {
          const d = await tx.document();
          if (!d || d.purgedAt) return null;
          return d.archiveOf ? { archiveOf: d.archiveOf } : { participants: await tx.workAccess() };
        },
        { readOnly: true },
      );
      if (!found) return null;
      if ('participants' in found) return { owner: id, participants: found.participants };
      id = found.archiveOf;
    }
    return null;
  }

  /** 그 참여자가 그 작업에 들어오는가. 기본 참여자는 늘 그렇다. 없는 작업이면 원격 참여자는 들어오지 못한다. */
  async allows(documentId: string, participant: ParticipantId): Promise<boolean> {
    if (!listedParticipant(participant)) return true;
    return (await this.read(documentId))?.participants.includes(participant) ?? false;
  }

  /**
   * 그 작업의 목록에 원격 참여자를 넣거나(allowed) 뺀다. 보관 작업이면 원래 작업의 목록을 바꾼다. 작업이 없으면 null 이다. 원격 참여자가 아니면
   * 부르는 쪽이 먼저 거절한다(던진다).
   */
  async set(documentId: string, participant: ParticipantId, allowed: boolean): Promise<{ owner: string; changed: boolean } | null> {
    if (!listedParticipant(participant)) throw new Error(`Only remote participants are put on the list of a work: ${participant}`);
    const found = await this.read(documentId);
    if (!found) return null;
    const changed = await this.storage.transaction(found.owner, async (tx) => ((await tx.document()) ? tx.setWorkAccess(participant, allowed, this.now()) : false));
    return { owner: found.owner, changed };
  }

  /**
   * 원격 참여자마다 들어올 수 있는 작업 수(설정의 참여자 줄). 휴지통 밖의 작업만 센다. 보관 작업은 원래 작업을 따르므로 세지 않는다. 읽지 못한
   * 저장소는 건너뛴다(여러 저장소를 여는 층이 열린 저장소만 읽는다).
   */
  async counts(): Promise<Map<ParticipantId, number>> {
    const live = new Set((await this.storage.listDocuments()).map((d) => d.id));
    const out = new Map<ParticipantId, number>();
    for (const r of await this.storage.workAccessRows()) if (live.has(r.document)) out.set(r.participant, (out.get(r.participant) ?? 0) + 1);
    return out;
  }
}
