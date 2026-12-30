// AI 의 활동(032 22절 2번). 사람이 옮기기 확인을 기다리는 동안 AI 가 무엇을 하는지 화면의 기다림 상자에 보이려는 것이다.
// 지금 상태를 보이는 것이지 기록이 아니므로 저장하지 않는다. 코어를 다시 켜면 비어서 시작한다. AI 참여자의 것만 두는지는
// 부르는 쪽이 참여자의 종류를 보고 정한다.
import type { AiActivityView, ParticipantId } from '@aic/protocol';

/** doing 한 줄의 한도(코드 포인트). 넘으면 자른다. */
export const DOING_MAX = 120;

/** 작업과 참여자마다 기억하는, 선택을 맡은 대화의 수. 넘으면 오래된 것부터 버린다. */
export const CLAIMS_KEPT = 50;

interface Entry {
  /** 그 참여자의 키로 열린 알림 연결(events)의 수. */
  watching: number;
  /**
   * 그 가운데 Codex 대화의 watcher(aic watch --thread)가 연 것의 대화 번호마다의 수(2026-12-08). 나머지(watching 에서 뺀 것)는 끝나면서 대화창을 다시
   * 부르게 하는 aic watch 다. 화면의 눈 아이콘이 "켜져 있지만 이 대화창을 깨우지 못함" 을 가른다.
   */
  codex?: Map<string, number>;
  /** 그 가운데 Claude Code 대화의 aic bridge 가 연 것의 대화 번호마다의 수. 대화창을 스스로 깨우므로 aic watch 와 가른다(bridges.ts). */
  inbox?: Map<string, number>;
  /** 그 가운데 대화의 번호를 붙이지 않은 aic watch 가 연 것의 수와, 그 마지막 것이 닫힌 때. */
  bare?: number;
  bareEndedAt?: string;
  /** 연결의 수가 0 에서 1 이 된 때. 다른 작업을 지켜보는 연결이 여럿이면 가장 나중에 시작한 것을 보인다. */
  watchStartedAt?: string;
  /** aic bridge 의 것을 뺀 마지막 연결이 닫힌 때. */
  commandEndedAt?: string;
  /** 마지막 연결이 닫힌 때. aic watch 는 깨울 제안을 찾으면 끝나므로, 제안 뒤에 닫혔으면 AI 를 깨운 것이다. */
  watchEndedAt?: string;
  lastCall?: { tool: string; at: string };
  doing?: { text: string; at: string };
  /** read_selection 으로 마지막에 읽은 선택 id. aic watch 가 같은 선택으로 다시 깨우지 않게 한다(rawdev 2026-11-18). */
  seenSelection?: string;
  /**
   * 보낸 선택마다 그것을 먼저 읽어 맡은 대화(MCP 세션 번호, 세션이 없는 연결은 null). 같은 AI 키의 다른 대화가 같은 선택으로 함께 일하지
   * 않게 한다(rawdev 2026-12-07 "먼저 읽은 대화가 맡습니다").
   */
  claims?: Map<string, string | null>;
}

/** AI 가 적은 doing 을 한 줄로 모으고 한도에서 자른다. 빈 글은 적지 않은 것으로 본다. */
export function doingLine(text: string | undefined): string | null {
  const one = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!one) return null;
  return [...one].slice(0, DOING_MAX).join('');
}

export class Activity {
  private readonly docs = new Map<string, Map<ParticipantId, Entry>>();
  /** 작업마다 aic watch --chat 이 연 연결의 대화 번호와 수, 마지막 연결이 닫힌 때(turn-taking.md 4절). 그 대화를 이 작업에서 깨울 수 있는지 본다. */
  private readonly chats = new Map<string, Map<string, { open: number; endedAt: string | null }>>();
  /** 작업마다 이 코어로 들어온 마지막 선택 id. 같은 DB 를 쓰는 다른 코어로 보낸 선택은 여기에 없다. */
  private readonly sent = new Map<string, string>();

  /**
   * 그 참여자가 지켜보는지가 바뀌면(연결의 수가 0 에서 1 이 되거나 1 에서 0 이 됨) changed 와 함께 부른다. 서버가 그 작업 밖의 열린 화면에도
   * 알려, 다른 작업의 눈 아이콘이 "다른 작업을 지켜보는 중" 을 고친다(rawdev 2026-12-07).
   */
  onWatch: (documentId: string, participant: ParticipantId) => void = () => {};

  /** 그 MCP 세션이 아직 열려 있는가. 서버가 준다. 닫힌 대화가 맡은 선택은 다음에 읽는 대화가 맡는다. */
  connectionOpen: (session: string) => boolean = () => true;

  /** 바뀌면 부른다. 서버가 event: activity 알림으로 보낸다. */
  constructor(
    private readonly changed: (documentId: string, participant: ParticipantId) => void,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  /** 사람이 이 코어로 선택을 보냈다. */
  sentSelection(documentId: string, selection: string): void {
    this.sent.set(documentId, selection);
  }

  /**
   * 이 선택으로 aic watch 를 깨우는가. 이 코어로 보냈고 그 참여자가 아직 읽지 않은 선택만이다. 선택은 DB 에 있어 같은 DB 를 쓰는 다른 코어로 보낸
   * 것도 읽히므로, 거르지 않으면 다른 코어의 지시로 이 코어의 AI 를 깨운다(rawdev 2026-12-14). 메모리에만 두므로 코어를 다시 켜기 전의 선택으로도
   * 깨우지 않는다.
   */
  wakesFor(documentId: string, participant: ParticipantId, selection: string): boolean {
    return this.sent.get(documentId) === selection && this.seenSelection(documentId, participant) !== selection;
  }

  /** read_selection 으로 그 선택을 읽었다. 화면에 보이는 활동이 아니므로 알리지 않는다. */
  sawSelection(documentId: string, participant: ParticipantId, selection: string): void {
    this.entry(documentId, participant).seenSelection = selection;
  }

  /** 그 참여자가 마지막으로 읽은 선택 id. */
  seenSelection(documentId: string, participant: ParticipantId): string | null {
    return this.docs.get(documentId)?.get(participant)?.seenSelection ?? null;
  }

  /**
   * 그 대화(session)가 선택을 맡는다. 같은 참여자의 다른 대화가 먼저 맡았고 그 대화의 연결이 아직 열려 있으면 맡지 못하고 false 다. 맡았거나 이미
   * 이 대화의 것이면 true 다. 참여자마다 따로 두므로 다른 AI 참여자(다른 키)가 맡은 것과는 상관없다. 화면에 보이는 활동이 아니므로 알리지 않는다.
   */
  claimSelection(documentId: string, participant: ParticipantId, selection: string, session: string | null): boolean {
    const e = this.entry(documentId, participant);
    const claims = (e.claims ??= new Map());
    if (claims.has(selection)) {
      const owner = claims.get(selection) ?? null;
      if (owner === session) return true;
      // 세션이 없는 연결(시험의 메모리 연결)은 닫혔는지 알 수 없어 그대로 맡은 것으로 본다
      if (owner === null || this.connectionOpen(owner)) return false;
      claims.delete(selection);
    }
    claims.set(selection, session);
    if (claims.size > CLAIMS_KEPT) claims.delete(claims.keys().next().value!);
    return true;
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

  /**
   * 알림 연결을 열었다. 지켜보는지가 바뀔 때만 알린다. codex 는 Codex 대화의 watcher 가 연 연결의 대화 번호다. 지켜보는지는 그대로이고 종류만 바뀌면
   * 화면의 눈 아이콘이 다시 읽도록 그때도 알린다. chat 은 aic watch --chat 의 대화 번호이고, inbox 는 스스로 깨우는 aic bridge 의 대화 번호다.
   */
  open(documentId: string, participant: ParticipantId, codex?: string, chat?: string, inbox?: string): void {
    if (chat) {
      const chats = this.chats.get(documentId) ?? new Map<string, { open: number; endedAt: string | null }>();
      this.chats.set(documentId, chats);
      chats.set(chat, { open: (chats.get(chat)?.open ?? 0) + 1, endedAt: null });
    }
    const e = this.entry(documentId, participant);
    e.watching += 1;
    if (codex) {
      e.codex ??= new Map();
      e.codex.set(codex, (e.codex.get(codex) ?? 0) + 1);
    }
    if (inbox) {
      e.inbox ??= new Map();
      e.inbox.set(inbox, (e.inbox.get(inbox) ?? 0) + 1);
    }
    if (!codex && !chat && !inbox) e.bare = (e.bare ?? 0) + 1;
    if (e.watching === 1) {
      e.watchStartedAt = this.now();
      this.changed(documentId, participant);
      this.onWatch(documentId, participant);
    } else if ((codex && e.codex?.get(codex) === 1) || (inbox && e.inbox?.get(inbox) === 1)) this.changed(documentId, participant);
  }

  /** MCP 세션의 마지막 작업과 다른 작업에 대화 번호를 붙여 열린 알림 연결도 보호한다. */
  watchingConversation(participant: ParticipantId, chat: string | null, thread: string | null): boolean {
    if (chat) {
      for (const chats of this.chats.values()) if (chats.get(chat)?.open) return true;
    }
    if (thread) {
      for (const doc of this.docs.values()) if (doc.get(participant)?.codex?.get(thread)) return true;
    }
    return false;
  }

  /** 그 대화의 aic watch 가 이 작업을 지켜보는가와 마지막으로 닫힌 때. 켠 적이 없으면 둘 다 없다. */
  chatWatch(documentId: string, chat: string): { watching: boolean; watchEndedAt: string | null } {
    const c = this.chats.get(documentId)?.get(chat);
    return { watching: (c?.open ?? 0) > 0, watchEndedAt: c?.endedAt ?? null };
  }

  private commandOpen(e: Entry): boolean {
    return e.watching > [...(e.inbox?.values() ?? [])].reduce((sum, n) => sum + n, 0);
  }

  /**
   * aic bridge 의 지켜보기를 뺀 연결(aic watch 와 Codex 의 watcher)이 이 작업에 있는가와 마지막 것이 닫힌 때. 번호를 모르는 대화가 켠 watch 를
   * 본다. bridge 의 연결은 다른 대화의 것이고 끝나지 않으므로, 함께 보면 그 대화의 watch 가 늘 켜진 것이 된다.
   */
  commandWatch(documentId: string, participant: ParticipantId): { watching: boolean; watchEndedAt: string | null } {
    const e = this.docs.get(documentId)?.get(participant);
    return { watching: !!e && this.commandOpen(e), watchEndedAt: e?.commandEndedAt ?? null };
  }

  /** 대화의 번호를 붙이지 않은 aic watch 만 본 것. 사람이 보낸 것을 번호를 모르는 대화가 받을 수 있는지 본다(chat-receiver.md 2절). */
  bareWatch(documentId: string, participant: ParticipantId): { watching: boolean; watchEndedAt: string | null } {
    const e = this.docs.get(documentId)?.get(participant);
    return { watching: (e?.bare ?? 0) > 0, watchEndedAt: e?.bareEndedAt ?? null };
  }

  /** 알림 연결이 닫혔다. codex 와 chat 과 inbox 는 open 에 준 것과 같다. */
  close(documentId: string, participant: ParticipantId, codex?: string, chat?: string, inbox?: string): void {
    const c = chat ? this.chats.get(documentId)?.get(chat) : undefined;
    if (c && c.open > 0) {
      c.open -= 1;
      if (c.open === 0) c.endedAt = this.now();
    }
    const e = this.entry(documentId, participant);
    if (e.watching === 0) return;
    e.watching -= 1;
    if (!codex && !chat && !inbox && e.bare) {
      e.bare -= 1;
      if (e.bare === 0) e.bareEndedAt = this.now();
    }
    for (const [map, id] of [[e.codex, codex], [e.inbox, inbox]] as const) {
      if (!id || !map?.has(id)) continue;
      const left = map.get(id)! - 1;
      if (left > 0) map.set(id, left);
      else map.delete(id);
      if (left === 0 && e.watching > 0) this.changed(documentId, participant);
    }
    if (!inbox && !this.commandOpen(e)) e.commandEndedAt = this.now();
    if (e.watching === 0) {
      e.watchEndedAt = this.now();
      this.changed(documentId, participant);
      this.onWatch(documentId, participant);
    }
  }

  /**
   * 그 참여자가 이 작업 밖에서 지켜보는 작업 하나(rawdev 2026-12-07). 여럿이면 가장 나중에 지켜보기 시작한 것이고, 없으면 null 이다. 화면의 눈
   * 아이콘이 "watch 가 다른 작업을 지켜보는 중" 과 "watch 가 꺼짐" 을 가른다.
   */
  watchingElsewhere(documentId: string, participant: ParticipantId): string | null {
    let found: { document: string; at: string } | null = null;
    for (const [doc, entries] of this.docs) {
      const e = doc === documentId ? undefined : entries.get(participant);
      if (!e || e.watching === 0) continue;
      const at = e.watchStartedAt ?? '';
      if (!found || at > found.at) found = { document: doc, at };
    }
    return found?.document ?? null;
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

  /**
   * 이 작업에 열린 그 참여자의 알림 연결을 종류로 나눈 것(2026-12-08). plain 은 aic watch 의 연결 수, codex 는 연결을 연 Codex 대화의 watcher 의
   * 대화 번호들, inbox 는 aic bridge 가 스스로 깨우는 Claude Code 대화의 번호들이다.
   */
  watchKinds(documentId: string, participant: ParticipantId): { plain: number; codex: string[]; inbox: string[] } {
    const e = this.docs.get(documentId)?.get(participant);
    if (!e) return { plain: 0, codex: [], inbox: [] };
    const marked = [...(e.codex?.values() ?? []), ...(e.inbox?.values() ?? [])].reduce((sum, n) => sum + n, 0);
    return { plain: Math.max(0, e.watching - marked), codex: [...(e.codex?.keys() ?? [])], inbox: [...(e.inbox?.keys() ?? [])] };
  }

  /** 그 참여자의 지금 활동. 아무것도 없었으면 지켜보지 않고 요청도 없다. */
  view(documentId: string, participant: ParticipantId): Pick<AiActivityView, 'watching' | 'watchEndedAt' | 'lastCall' | 'doing'> {
    const e = this.docs.get(documentId)?.get(participant);
    return { watching: (e?.watching ?? 0) > 0, watchEndedAt: e?.watchEndedAt ?? null, lastCall: e?.lastCall ?? null, doing: e?.doing ?? null };
  }
}
