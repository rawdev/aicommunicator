// AI 가 사람의 화면에서 가리켜 보이는 곳(draft_ai_show_on_screen.md). 고른 것을 사람에게서 AI 로 보내는 선택의 반대쪽이다.
// 작업을 바꾸지 않는다. revision 을 만들지 않고 커서를 쓰지 않으며 이력에 남지 않는다. 작업과 AI 참여자마다 마지막 하나만 메모리에 두고,
// 코어를 다시 켜면 비어 있다(4절 1번).
import { randomBytes } from 'node:crypto';
import type { ParticipantId, RecordId, ShowNotice } from '@aic/protocol';
import { MAX_SELECTION_RECORDS } from '../concept/concept.ts';
import { AicError, type Engine, type RequestContext } from '../engine/engine.ts';
import type { Reads } from '../reads/reads.ts';

/** 사람에게 하는 한 줄의 글자 수 한도(3절). */
export const SHOW_SAID_MAX = 500;
/** 한 번에 보일 수 있는 record 수. 보내는 선택과 같다(3절). */
export const SHOW_RECORDS_MAX = MAX_SELECTION_RECORDS;
/** 그 화면의 record 가 아니라서 거절할 때 답에 적는 id 수(3절). */
export const SHOW_REFUSED_LISTED = 20;
/** 같은 AI 가 같은 작업에 이 시간 안에 다시 보이면 앞의 것을 바꾸기만 하고 알림은 그 끝에 한 번 보낸다(4절 4번). */
export const SHOW_REPLACE_MS = 1000;
/** 나중에 연 화면이 GET .../show 로 읽는 보인 것의 나이 한도(4절 3번). 더 오래된 것은 돌려주지 않는다. */
export const SHOW_RECENT_MS = 2 * 60 * 1000;

/** 보인 것을 사람의 화면에 보내는 곳. 서버가 그 작업의 사람 알림 연결(이 컴퓨터의 사람과 원격 사람)에 쓴다. 돌려주는 수는 보낸 연결 수다. */
export interface ShowScreens {
  send(documentId: string, showing: ShowNotice): number;
  /** 지금 그 작업을 연 사람 알림 연결 수. */
  count(documentId: string): number;
}

/** show_on_screen 의 입력. 검사는 Showings.show 가 한다. */
export interface ShowInput {
  instance?: string | null;
  records: unknown;
  said: unknown;
  zoom?: unknown;
}

export interface ShowAnswer {
  ok: true;
  /** 알림을 보낸(1초 제한에 걸렸으면 그 끝에 보낼) 사람 화면의 수. 0 이면 그 작업을 연 사람이 없다. */
  shown: number;
  /** 이 보인 것의 id. */
  showing: string;
  instance: RecordId;
  /** 1초 안에 다시 불러 앞의 것을 바꾸었다. 알림은 그 1초가 끝날 때 마지막 것으로 한 번 간다. */
  replaced?: true;
  note?: string;
  summary: string;
}

/** 작업을 연 사람이 없을 때의 한 줄(3절). */
export const SHOW_NOBODY_NOTE = 'The person does not have this work open. Say it in the chat.';
const REPLACED_NOTE = `You showed something in this work less than ${SHOW_REPLACE_MS / 1000} second ago, so this one replaced it. The person's screen gets only the last one, at the end of that second.`;

interface Slot {
  showing: ShowNotice;
  /** 받은 때(ms). GET 의 2분은 이것으로 잰다. */
  savedAt: number;
  /** 마지막으로 알림을 보낸 때(ms). 1초 제한을 이것으로 잰다. */
  sentAt: number | null;
  /** 1초 제한 끝에 보낼 알림. 걸려 있으면 그때 slot 의 showing(가장 나중의 것)을 보낸다. */
  pending: (() => void) | null;
}

/** 시험이 시각과 기다림을 바꿔 끼운다. later 는 기다림을 걸고, 돌려주는 함수가 그것을 거둔다. */
export interface ShowClock {
  now: () => number;
  later: (fn: () => void, ms: number) => () => void;
}

export const realClock: ShowClock = {
  now: () => Date.now(),
  later: (fn, ms) => {
    const t = setTimeout(fn, ms);
    // 이 기다림 때문에 프로그램이 끝나지 못하는 일이 없게 한다
    t.unref?.();
    return () => clearTimeout(t);
  },
};

const slotKey = (documentId: string, participant: ParticipantId) => `${documentId}\n${participant}`;

/** 보인 것들. 코어에 하나이고 서버가 만든다. MCP 연결마다 만들지 않는 것은 1초 제한과 나중에 연 화면이 읽는 마지막 것을 코어 전체에서 같이 보기 위해서다. */
export class Showings {
  private readonly slots = new Map<string, Slot>();
  /** 서버가 정한다. 정하지 않으면(엔진만 쓰는 시험) 아무 화면에도 보내지 않는다. */
  screens: ShowScreens = { send: () => 0, count: () => 0 };

  constructor(
    private readonly engine: Engine,
    private readonly reads: Reads,
    private readonly clock: ShowClock = realClock,
  ) {}

  /**
   * AI 가 한 곳을 보인다(3절). records 는 그 화면(instance, 빼면 편집 인스턴스)의 record 여야 한다. 알림은 그 작업의 사람 알림 연결에만 가고
   * aic watch(AI 키의 연결)는 깨우지 않는다(4절 5번). 부른 참여자가 AI 인지는 부르는 쪽(MCP)이 본다.
   */
  async show(ctx: RequestContext, input: ShowInput): Promise<ShowAnswer> {
    const said = typeof input.said === 'string' ? input.said.replace(/\s+/g, ' ').trim() : null;
    if (said === null || said === '') throw new AicError('INVALID_INPUT', 'said must be one line for the person');
    const saidLength = [...said].length;
    if (saidLength > SHOW_SAID_MAX) throw new AicError('RESOURCE_LIMIT', `said is too long (${saidLength} characters, limit ${SHOW_SAID_MAX}). Keep it to one short line`);
    if (input.zoom !== undefined && typeof input.zoom !== 'boolean') throw new AicError('INVALID_INPUT', 'zoom must be true or false');
    if (input.instance !== undefined && input.instance !== null && (typeof input.instance !== 'string' || input.instance === '')) throw new AicError('INVALID_INPUT', 'instance must be a screen (instance) id');
    if (!Array.isArray(input.records) || input.records.some((r) => typeof r !== 'string' || r === '')) throw new AicError('INVALID_INPUT', 'records must be a list of record ids');
    const records = [...new Set(input.records as string[])];
    if (!records.length) throw new AicError('INVALID_INPUT', `records must list 1 to ${SHOW_RECORDS_MAX} record ids of the screen`);
    if (records.length > SHOW_RECORDS_MAX) throw new AicError('RESOURCE_LIMIT', `Too many records (${records.length}, limit ${SHOW_RECORDS_MAX}). Show a smaller place`);

    const { instance, name } = await this.engine.storage.transaction(
      ctx.documentId,
      async (tx) => {
        if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
        if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
        const inst = await this.engine.conceptInstance(tx, input.instance ?? null);
        const { content } = await this.engine.instanceOf(tx, inst, 'read');
        // 지운 화면은 사람의 화면에 없다. 지금 화면의 규칙대로 거절한다(3절)
        if (!content.active) throw new AicError('INVALID_STATE', `Screen ${inst} is a removed screen, so it is not on the person's screen. Bring it back with restore_instance only if the person wants it back`, 'instance_inactive');
        // 사람의 화면은 다른 참여자의 아직 합쳐지지 않은 변경까지 얹어 그린다. 이 AI 가 방금 더한 record 도 그렇게 보이므로 같은 상태로 본다
        const view = await this.reads.screenState(tx, ctx.participant);
        const foreign = records.filter((r) => view.get(r)?.owner !== inst);
        if (foreign.length) {
          const listed = foreign.slice(0, SHOW_REFUSED_LISTED);
          throw new AicError(
            'INVALID_INPUT',
            `${foreign.length} of the records are not records of screen ${inst}: ${listed.join(', ')}${foreign.length > listed.length ? ', ...' : ''}. Show only records of that screen (read_concept with that instance lists them). Nothing was shown`,
            'not_in_instance',
            undefined,
            { records: listed, count: foreign.length },
          );
        }
        const who = await tx.participant(ctx.participant);
        return { instance: inst, name: who?.name ?? ctx.participant };
      },
      { readOnly: true },
    );

    const now = this.clock.now();
    const showing: ShowNotice = { id: `show-${randomBytes(6).toString('hex')}`, participant: ctx.participant, name, instance, records, said, zoom: input.zoom === true, at: new Date(now).toISOString() };
    const key = slotKey(ctx.documentId, ctx.participant);
    const slot = this.slots.get(key) ?? { showing, savedAt: now, sentAt: null, pending: null };
    this.slots.set(key, slot);
    slot.showing = showing;
    slot.savedAt = now;

    // 1초 제한(4절 4번). 마지막 알림 뒤 1초가 지나지 않았으면 바꾸기만 하고, 그 1초가 끝날 때 가장 나중의 것을 한 번 보낸다. 사이의 것은 보내지 않는다
    let replaced = false;
    let shown: number;
    if (slot.pending || (slot.sentAt !== null && now - slot.sentAt < SHOW_REPLACE_MS)) {
      replaced = true;
      if (!slot.pending) {
        const fire = () => {
          slot.pending = null;
          slot.sentAt = this.clock.now();
          this.screens.send(ctx.documentId, slot.showing);
        };
        const cancel = this.clock.later(fire, (slot.sentAt ?? now) + SHOW_REPLACE_MS - now);
        slot.pending = () => cancel();
      }
      shown = this.screens.count(ctx.documentId);
    } else {
      slot.sentAt = now;
      shown = this.screens.send(ctx.documentId, showing);
    }

    const notes = [...(replaced ? [REPLACED_NOTE] : []), ...(shown === 0 ? [SHOW_NOBODY_NOTE] : [])];
    return {
      ok: true,
      shown,
      showing: showing.id,
      instance,
      ...(replaced ? { replaced: true as const } : {}),
      ...(notes.length ? { note: notes.join(' ') } : {}),
      summary: `Showed ${records.length} record${records.length === 1 ? '' : 's'} of screen ${instance}${showing.zoom ? ' with zoom' : ''} on ${shown} screen${shown === 1 ? '' : 's'} of the person`,
    };
  }

  /**
   * 나중에 연 화면이 읽는 보인 것들(4절 3번). 그 작업에서 AI 참여자마다 마지막 것 가운데 2분이 지나지 않은 것이고, 나중의 것이 앞이다.
   * 사람 키로만 읽는다(서버가 본다).
   */
  recent(documentId: string): ShowNotice[] {
    const now = this.clock.now();
    const out: Array<{ showing: ShowNotice; savedAt: number }> = [];
    for (const [key, slot] of this.slots) {
      if (!key.startsWith(`${documentId}\n`)) continue;
      if (now - slot.savedAt < SHOW_RECENT_MS) out.push(slot);
    }
    return out.sort((a, b) => b.savedAt - a.savedAt).map((s) => s.showing);
  }

  /** 걸린 알림을 거둔다. 서버를 닫을 때 부른다. */
  close(): void {
    for (const slot of this.slots.values()) {
      slot.pending?.();
      slot.pending = null;
    }
  }
}
