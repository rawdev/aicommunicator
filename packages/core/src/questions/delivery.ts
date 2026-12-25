// 질문과 답을 어느 대화가 언제 알게 되는가(questions.md 4절). 답마다 받을 대화가 하나이고, 그 대화의 다음 도구 답에 실리거나 aic watch 가 깨운다. 깨우는 것은
// 이 컴퓨터의 사람이 화면에 쓴 답과 질문뿐이다. 도는 토론에 든 대화는 깨우지 않는다. 토론의 차례가 할 일을 정하기 때문이다.
import type { QuestionDelivery, QuestionView, RecordId, WaitingQuestions, WaitingWords } from '@aic/protocol';
import { realClock, type ShowClock } from '../show/show.ts';
import type { QuestionEffect } from './questions.ts';
import { MemoryQuestionStore, type QuestionItem, type QuestionRow, type QuestionStore } from './store.ts';

/** 답한 뒤 깨우기까지. 그사이 같은 대화가 받을 것이 더 오면 다시 이만큼 기다려 한 번에 깨운다. */
export const QUESTION_WAIT_MS = 10_000;
/** 코어를 켠 뒤 이만큼은 붙지 않은 대화도 없어졌다고 보지 않는다. 대화의 연결과 watch 가 다시 붙는 데 걸리는 때다. */
export const QUESTION_RETURN_MS = 3 * 60 * 1000;
/** 깨우는 답에 싣는 질문의 수. 나머지는 수만 적는다. */
const WAITING_IDS_MAX = 10;
/** 도구를 부른 대화를 적어 두는 수. 작업마다 마지막 몇, 작업은 마지막에 부른 몇 개다. */
const CALLERS_MAX = 50;
const CALLER_WORKS_MAX = 50;

/** 저장한 요청의 사정. chat 은 그 요청을 보낸 AI 대화이고 사람이면 null 이다. */
export interface QuestionSource {
  storage: string;
  createdAt: string;
  chat: string | null;
}

/** 토론에 대해 묻는 것(turns.ts). */
export interface QuestionTurns {
  running(chat: string): boolean;
  controlOf(documentId: string, chat?: string): string | null;
}

export class QuestionDeliveries {
  private rows: QuestionRow[];
  private readonly store: QuestionStore;
  private readonly clock: ShowClock;
  private readonly log: (line: string) => void;
  private readonly startedAt: number;
  /** 이미 때를 알린 것. 다시 켜면 비므로 아직 전하지 않은 것을 다시 알린다. */
  private readonly fired = new WeakSet<QuestionItem>();
  /** 작업마다 도구를 부른 대화. 마지막에 부른 것이 끝이다. 사람의 질문을 받을 대화를 고른다. 코어를 다시 켜도 지켜보는 대화가 받도록 파일에도 둔다. */
  private readonly callers: Map<string, string[]>;
  /** 대화마다 마지막에 알린 workFor 의 결과. */
  private readonly works = new Map<string, string | null>();
  private timer: (() => void) | null = null;
  private closed = false;

  /** 전할 때가 됐다. 서버가 watch 와 Codex 의 watcher 에 알린다. */
  onDue: (documentId: string, question: RecordId, chat: string) => void = () => {};
  /** 그 대화가 볼 작업(workFor)이 바뀌었다. 서버가 Codex 의 watcher 와 aic bridge 에 다시 읽게 한다. 알리지 않으면 앞의 작업에 머물러 다른 작업의 선택을 놓친다. */
  onWork: (chat: string) => void = () => {};
  /** 그 대화를 이 작업에서 지금 깨울 수 있는가. 서버가 정한다. */
  reachable: (documentId: string, chat: string) => boolean = () => false;
  /** 그 대화의 연결이 지금 있는가. 서버가 정한다. */
  present: (chat: string) => boolean = () => false;
  /** 때가 되면 코어가 그 대화의 watcher 를 켜서 깨울 수 있는가. 쉬는 Codex 대화는 코어를 다시 켠 뒤 연결도 watcher 도 없다. 서버가 정한다. */
  startable: (chat: string) => boolean = () => false;
  /** 사람이 이 작업에서 보낸 것을 받을 대화로 고른 것(chat-receiver.md 2절). 자동이면 null 이다. 서버가 정한다. */
  chosen: (documentId: string) => string | null = () => null;
  /** 자동일 때 도구를 부른 대화보다 먼저 볼 대화. 이 작업을 지켜보는 진행 대화와 받겠다고 등록한 대화다. 서버가 정한다. */
  before: (documentId: string) => string[] = () => [];
  turns: QuestionTurns = { running: () => false, controlOf: () => null };

  constructor(o: { store?: QuestionStore; clock?: ShowClock; log?: (line: string) => void } = {}) {
    this.store = o.store ?? new MemoryQuestionStore();
    this.clock = o.clock ?? realClock;
    this.log = o.log ?? (() => {});
    this.startedAt = this.clock.now();
    const saved = this.store.read();
    this.rows = saved.questions;
    this.callers = new Map(saved.callers);
  }

  // ---- 저장된 것 ----

  /** AI 대화가 이 작업의 도구를 불렀다. */
  called(documentId: string, chat: string): void {
    const list = this.callers.get(documentId) ?? [];
    if (list.at(-1) === chat) return;
    this.callers.delete(documentId);
    this.callers.set(documentId, [...list.filter((c) => c !== chat), chat].slice(-CALLERS_MAX));
    if (this.callers.size > CALLER_WORKS_MAX) this.callers.delete(this.callers.keys().next().value!);
    this.save();
  }

  /** 이 작업의 도구를 부른 대화. 가장 나중 것이 앞이다. 사람의 선택을 받을 대화를 고른다(activity/bridges.ts). */
  callersOf(documentId: string): string[] {
    return [...(this.callers.get(documentId) ?? [])].reverse();
  }

  /** 이 대화가 도구를 부른 작업. 마지막에 부른 대화가 바뀐 차례로 두므로 나중 것이 앞이다. aic bridge 가 코어를 다시 켠 뒤 지켜볼 작업을 안다. */
  worksOf(chat: string): string[] {
    return [...this.callers].filter(([, list]) => list.includes(chat)).map(([document]) => document).reverse();
  }

  /** 이 대화가 물은 것이나 받을 것에 아직 전하지 않은 답이 있는가. 답이 오지 않은 질문도 든다. */
  asking(chat: string): boolean {
    return this.rows.some((r) => r.to === chat && (r.item === null || !r.item.done) && !r.item?.got.includes(chat));
  }

  /** 끝나지 않은 질문에 이 대화의 번호가 있는가. */
  holds(chat: string): boolean {
    return this.rows.some((r) => (r.to === chat || r.asker === chat) && !r.item?.done);
  }

  /** from 의 것을 모두 to 의 것으로 한다. 같은 대화의 창이 번호를 되찾았다(turn-taking.md 4절). */
  adopt(from: string, to: string): void {
    const now = (c: string) => (c === from ? to : c);
    const mine = this.rows.filter((r) => r.asker === from || r.to === from || r.item?.got.includes(from));
    const lists = [...this.callers].filter(([, list]) => list.includes(from));
    if (mine.length === 0 && lists.length === 0) return;
    for (const r of mine) {
      r.asker = r.asker && now(r.asker);
      r.to = r.to && now(r.to);
      if (r.item) r.item.got = [...new Set(r.item.got.map(now))];
    }
    // 마지막에 부른 것이 끝이다
    for (const [document, list] of lists) this.callers.set(document, [...new Set(list.map(now).reverse())].reverse());
    this.save();
  }

  /** 질문함이 바뀌었다. */
  saved(documentId: string, source: QuestionSource, effects: readonly QuestionEffect[]): void {
    for (const e of effects) {
      const row = this.rows.find((r) => r.document === documentId && r.question === e.question);
      if (e.do === 'removed') {
        this.rows = this.rows.filter((r) => r !== row);
        continue;
      }
      const make = (asker: string | null, to: string | null): QuestionRow => {
        const made = { storage: source.storage, document: documentId, documentCreatedAt: source.createdAt, question: e.question, asker, to, item: null };
        this.rows.push(made);
        return made;
      };
      if (e.do === 'asked') {
        if (e.by === 'ai') make(source.chat, source.chat && (this.turns.controlOf(documentId, source.chat) ?? source.chat));
        else {
          const mine = e.by === 'person';
          this.put(make(null, mine ? this.receiverOf(documentId) : (this.turns.controlOf(documentId) ?? this.lastCaller(documentId))), e.question, mine, null);
        }
        continue;
      }
      if (e.askedBy === 'human') {
        // 사람의 질문은 AI 만 답하고(question_from_person), AI 가 답하면 더 전할 것이 없다
        if (row?.item) row.item.done = true;
        continue;
      }
      // 쓰는 답이 바뀔 때만 새로 전한다. 사람이 화면에서 한 답 뒤에 다른 AI 나 원격 사람이 답해도, 전할 것은 그대로 사람의 답이다
      if (!e.inUse) continue;
      this.put(row ?? make(null, null), e.answer, e.by === 'person' && e.how === 'screen', source.chat);
    }
    this.save();
  }

  /** 사람이 방금 쓴 것(ids 는 답이나 질문의 id)이 언제 닿는가. 화면의 상태 줄이 쓴다. 여럿이면 가장 빠른 것이고, reader 는 읽을 대화의 앱이다. */
  deliveryOf(documentId: string, ids: readonly RecordId[]): { delivery: QuestionDelivery; reader?: 'Codex' | 'Claude Code' } {
    const rows = this.rows.filter((r) => r.document === documentId && r.item && ids.includes(r.item.id));
    for (const delivery of ['will_wake', 'next_turn'] as const) {
      const row = rows.find((r) => this.when(r) === delivery);
      if (row) return { delivery, reader: row.to!.startsWith('codex:') ? 'Codex' : 'Claude Code' };
    }
    return { delivery: 'saved' };
  }

  private put(row: QuestionRow, id: RecordId, wake: boolean, writer: string | null): void {
    const now = this.clock.now();
    row.item = { id, at: now, due: wake ? now + QUESTION_WAIT_MS : null, handed: false, got: writer ? [writer] : [], done: false };
    row.item.done = this.taken(row);
    if (!wake || row.to === null) return;
    // 같은 대화가 받을, 아직 때가 되지 않은 것도 함께 미뤄 한 번에 깨운다
    for (const r of this.rows) if (r.document === row.document && r.to === row.to && r.item && !r.item.done && r.item.due !== null && r.item.due > now) r.item.due = now + QUESTION_WAIT_MS;
  }

  private when(row: QuestionRow): QuestionDelivery {
    if (!row.item || row.item.done || row.item.due === null || row.to === null) return 'saved';
    if (this.turns.running(row.to)) return 'next_turn';
    return this.wakeable(row, row.to) ? 'will_wake' : 'saved';
  }

  /** 지금 깨울 수 있거나 때가 되면 watcher 를 켜서 깨울 수 있는가. 깨울 때가 없는 것은 watcher 를 켜지 않으므로 켤 수 있는지를 보지 않는다. */
  private wakeable(row: QuestionRow, chat: string): boolean {
    return this.reachable(row.document, chat) || (row.item !== null && row.item.due !== null && this.startable(chat));
  }

  private lastCaller(documentId: string): string | null {
    return (this.callers.get(documentId) ?? []).filter((c) => this.reachable(documentId, c)).at(-1) ?? null;
  }

  /** 이 컴퓨터의 사람이 물은 것을 받을 대화. 사람의 선택과 같은 차례다(chat-receiver.md 2절). 고른 것은 닿지 않아도 그것이다. */
  private receiverOf(documentId: string): string | null {
    return this.chosen(documentId) ?? this.turns.controlOf(documentId) ?? this.before(documentId).find((c) => this.reachable(documentId, c) || this.startable(c)) ?? this.lastCaller(documentId);
  }

  /** 이 컴퓨터의 사람이 물은 것인가. 원격 사람의 질문은 깨울 때가 없다. */
  private fromPerson(row: QuestionRow): boolean {
    return row.item !== null && row.item.id === row.question && row.item.due !== null;
  }

  /** 사람이 받을 대화를 고르거나 바꿨다. 아직 아무도 받지 않은 사람의 질문을 새 대화로 옮긴다. 앞의 대화를 깨웠어도 받지 않았으면 옮긴다. */
  receiverChanged(documentId: string): void {
    const to = this.receiverOf(documentId);
    const moved = this.rows.filter((r) => r.document === documentId && this.fromPerson(r) && !r.item!.done && r.item!.got.length === 0 && r.to !== to);
    if (moved.length === 0) return;
    for (const r of moved) {
      r.to = to;
      r.item!.handed = false;
    }
    this.save();
    for (const r of moved) if (this.fired.has(r.item!)) this.tell(r);
  }

  // ---- 읽는 대화 ----

  /** 받을 대화를 모르거나 그 대화가 없어졌는가. 그러면 이 작업을 먼저 읽는 대화가 받는다. */
  private lost(row: QuestionRow): boolean {
    if (row.to === null) return true;
    // 사람이 고른 대화는 닿지 않아도 다른 대화로 넘기지 않는다. 다시 닿으면 그 대화가 받는다
    if (this.fromPerson(row) && this.chosen(row.document) === row.to) return false;
    return !this.present(row.to) && !this.wakeable(row, row.to) && this.clock.now() >= this.startedAt + QUESTION_RETURN_MS;
  }

  /** 받을 대화가 이미 받았는가. 그래도 끝나지 않은 것은 토론 중에 물은 참가자가 아직 받지 않은 것이다. */
  private led(row: QuestionRow): boolean {
    return row.to !== null && row.item!.got.includes(row.to);
  }

  /** 받을 대화가 모두 받았는가. 도는 토론에서는 물은 참가자도 받아야 한다. 진행 대화가 먼저 읽어도 참가자는 자기 답을 받는다. */
  private taken(row: QuestionRow): boolean {
    return this.led(row) && (row.asker === null || row.item!.got.includes(row.asker) || !this.turns.running(row.to!));
  }

  /** 이 대화가 지금 받을 것인가. 깨우지 않는 것과 받을 대화가 없는 것은 작업을 읽는 도구(reading)의 답에만 싣는다. */
  private isFor(row: QuestionRow, chat: string | null, reading: boolean): boolean {
    const item = row.item;
    if (!item || item.done || (chat !== null && item.got.includes(chat))) return false;
    const led = this.led(row);
    if (!led && this.lost(row)) return reading;
    const mine = chat !== null && (chat === row.to || (chat === row.asker && (led || this.turns.running(row.to!))));
    return mine && (reading || item.due !== null);
  }

  /** 이 대화의 이번 도구 답에 실을 것. 질문의 id 에서 전할 것의 id 로. 실은 뒤 received 로 돌려준다. */
  pendingFor(documentId: string, chat: string | null, reading: boolean): Map<RecordId, RecordId> {
    return new Map(this.rows.filter((r) => r.document === documentId && this.isFor(r, chat, reading)).map((r) => [r.question, r.item!.id]));
  }

  /** 다른 대화가 받을, 아직 전하지 않은 것. */
  othersFor(documentId: string, chat: string | null): Set<RecordId> {
    return new Set(this.rows.filter((r) => r.document === documentId && r.item && !r.item.done && !this.led(r) && !this.isFor(r, chat, true)).map((r) => r.question));
  }

  /** 답에 실었다. 그사이 새 답이 온 질문은 그대로 두어 다시 전한다. */
  received(documentId: string, chat: string | null, given: ReadonlyMap<RecordId, RecordId>): void {
    let changed = false;
    for (const r of this.rows) {
      if (r.document !== documentId || !r.item || r.item.done || given.get(r.question) !== r.item.id) continue;
      const lost = !this.led(r) && this.lost(r);
      if (chat !== null) r.item.got.push(chat);
      r.item.done = lost || this.taken(r);
      changed = true;
    }
    if (changed) this.save();
  }

  // ---- 깨우기 ----

  private ready(r: QuestionRow, chat: string): boolean {
    return r.to === chat && r.item !== null && !r.item.done && r.item.due !== null && r.item.due <= this.clock.now() && !r.item.got.includes(chat) && !this.turns.running(chat);
  }

  /** 이 watch 의 대화를 깨울 것. take 면 한 번만 가져가는 aic watch 이고, 아니면 그 대화가 받을 때까지 보는 Codex 의 watcher 다. */
  waitingFor(documentId: string, chat: string, take: boolean): WaitingQuestions | null {
    const list = this.rows.filter((r) => r.document === documentId && this.ready(r, chat) && !(take && r.item!.handed));
    if (list.length === 0) return null;
    if (take) {
      for (const r of list) r.item!.handed = true;
      this.save();
    }
    return { ids: list.slice(0, WAITING_IDS_MAX).map((r) => r.question), count: list.length, at: new Date(Math.max(...list.map((r) => r.item!.due!))).toISOString() };
  }

  /**
   * 깨우는 글에 싣는 말(questions.md 4절). 깨우는 바로 그 답이나 질문이고 이 컴퓨터의 사람이 화면에 쓴 것만이다. 그사이 바뀌었거나 다른 사람의 것이면 빼고, 그러면
   * id 만으로 깨운다. 실었다고 받은 것으로 적지 않는다.
   */
  wordsFor(documentId: string, ids: readonly RecordId[], views: readonly QuestionView[]): WaitingWords[] {
    return ids.flatMap((id): WaitingWords[] => {
      const item = this.rows.find((r) => r.document === documentId && r.question === id)?.item;
      const q = views.find((v) => v.id === id);
      if (!item || item.due === null || !q) return [];
      if (item.id === id) return q.by === 'person' && !q.imported ? [{ id, kind: 'question', text: q.text }] : [];
      const a = q.answers.find((x) => x.id === item.id);
      return a && a.id === q.answer && a.by === 'person' && a.how === 'screen' && !a.imported && a.text ? [{ id, kind: 'answer', text: a.text }] : [];
    });
  }

  /** 그 대화를 깨울 것이 있는 작업. 여럿이면 먼저 때가 된 것이다. Codex 의 watcher 가 이 작업으로 옮겨 온다. */
  workFor(chat: string): string | null {
    return this.dueWorks(chat)[0] ?? null;
  }

  /** 그 대화를 깨울 것이 있는 작업 모두. 먼저 때가 된 것이 앞이다. aic bridge 는 이 작업들을 함께 지켜본다. */
  dueWorks(chat: string): string[] {
    return [...new Set(this.rows.filter((r) => this.ready(r, chat)).sort((a, b) => a.item!.due! - b.item!.due!).map((r) => r.document))];
  }

  /** 어느 작업의 토론이 바뀌었다. 끝났으면 도는 동안 깨우지 않은 것을 전한다. 도는 토론에 든 대화는 다른 작업의 답으로도 깨우지 않았으므로 작업을 가리지 않는다. */
  turnsChanged(): void {
    for (const r of this.rows) if (r.item && this.fired.has(r.item)) this.tell(r);
    this.tellWorks();
  }

  /** 볼 작업이 바뀐 대화를 알린다. Codex 의 watcher 와 aic bridge 가 그 작업을 지켜본다. */
  private tellWorks(): void {
    for (const chat of new Set([...this.works.keys(), ...this.rows.flatMap((r) => (r.to ? [r.to] : []))])) {
      const work = this.workFor(chat);
      if (work === (this.works.get(chat) ?? null)) continue;
      if (work === null) this.works.delete(chat);
      else this.works.set(chat, work);
      this.onWork(chat);
    }
  }

  private tell(r: QuestionRow): void {
    if (r.to !== null && this.ready(r, r.to) && !r.item!.handed) this.onDue(r.document, r.question, r.to);
  }

  private schedule(): void {
    this.timer?.();
    this.timer = null;
    if (this.closed) return;
    const next = Math.min(Infinity, ...this.rows.flatMap((r) => (r.item && !r.item.done && r.item.due !== null && !this.fired.has(r.item) ? [r.item.due] : [])));
    if (next !== Infinity) this.timer = this.clock.later(() => this.tick(), Math.max(0, next - this.clock.now()));
  }

  private tick(): void {
    const now = this.clock.now();
    const due = this.rows.filter((r) => r.item && r.item.due !== null && r.item.due <= now && !this.fired.has(r.item));
    for (const r of due) this.fired.add(r.item!);
    for (const r of due) this.tell(r);
    this.tellWorks();
    this.schedule();
  }

  // ---- 작업과 코어의 수명 ----

  workGone(documentId: string): void {
    this.remove((r) => r.document === documentId, documentId);
  }

  /** 저장소를 목록에서 뺐다. 같은 이름의 새 저장소에 붙지 않게 한다. */
  forgetStorage(storage: string): void {
    this.remove((r) => r.storage === storage);
  }

  /** document 를 주면 그 작업의 도구를 부른 대화도 지운다. */
  private remove(gone: (r: QuestionRow) => boolean, document?: string): void {
    const kept = this.rows.filter((r) => !gone(r));
    const forgot = document !== undefined && this.callers.delete(document);
    if (kept.length === this.rows.length && !forgot) return;
    this.rows = kept;
    this.save();
  }

  /** 코어를 켠 뒤 이어 간다. 없어졌거나 다른 작업이 된 것은 지우고, 아직 전하지 않은 것의 때를 다시 잡는다. 저장소를 아직 열지 못했으면 그대로 둔다. */
  async resume(find: (documentId: string) => Promise<{ storage: string; createdAt: string; trashed: boolean } | null | 'unknown'>): Promise<void> {
    for (const document of new Set(this.rows.map((r) => r.document))) {
      const work = await find(document);
      if (this.closed) return;
      if (work === 'unknown') continue;
      this.remove((r) => r.document === document && (!work || work.trashed || work.createdAt !== r.documentCreatedAt || work.storage !== r.storage), !work || work.trashed ? document : undefined);
    }
    this.schedule();
  }

  /** 쓰지 못해도 메모리로 이어 가고 다음 바뀜에 다시 쓴다. 잃어도 답은 작업에 있다. */
  private save(): void {
    try {
      this.store.write({ questions: this.rows, callers: [...this.callers] });
    } catch (e) {
      this.log(`questions.json could not be written: ${(e as Error).message}`);
    }
    this.tellWorks();
    this.schedule();
  }

  close(): void {
    this.closed = true;
    this.schedule();
  }
}
