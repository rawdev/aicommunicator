// 사람이 화면에서 보낸 것을 받을 대화(chat-receiver.md). 작업마다 사람이 고른 대화, AI 가 스스로 등록한 이름과 받겠다고 한 때, 이름 없는 대화의 번호,
// 앞 토론에서 맡은 역할을 안다. 이 컴퓨터의 데이터 폴더의 receivers.json 이고 DB, history, 내보내기에는 넣지 않는다. 지금 누가 받는지는 서버가 bridges.ts, turns.ts 와 함께 정하고,
// 대화의 번호는 화면에 내지 않고 작업마다 다른 열쇠로 바꾼다.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatPart, ReceiverChat, ReceiverView, TurnPart } from '@aic/protocol';
import { AicError } from '../engine/engine.ts';
import { isRunChat } from '../turns/background.ts';
import { JOB_MAX, keepGood, readError, savedText, TEAM_RULES_MAX } from '../turns/roles.ts';

export const RECEIVER_NAME_MAX = 30;
/** 작업마다 두는 대화의 수와 작업의 수. 닫힌 대화가 끝없이 쌓이지 않게 오래된 것부터 버린다. 사람이 고른 것은 남긴다. */
export const RECEIVER_CHATS_MAX = 50;
export const RECEIVER_WORKS_MAX = 200;
/** 도구를 부른 때를 파일에 적는 간격. 부를 때마다 파일을 다시 쓰지 않게 한다. */
const CALL_SAVE_MS = 60 * 1000;

/** 대화 하나. chat 은 turns.json 과 같은 모양(codex:..., claude:...)이고 코어 밖으로 내지 않는다. 때는 모두 ms 다. */
export interface ReceiverRow {
  chat: string;
  /** AI 가 join_work 로 적은 이름. */
  name: string | null;
  /** 받겠다고 한 때. 하지 않았거나 거뒀으면 null 이다. */
  askedAt: number | null;
  /** 같은 앱의 대화를 가르는 번호. 처음 본 차례이고 바뀌지 않는다. */
  number: number;
  lastAt: number | null;
  /** 이 작업에서 마지막으로 든 토론에서의 몫과 그 토론을 시작한 때. 나중에 생겨 옛 파일에는 없다. 맡은 일은 역할에, 공통 규칙은 진행 대화의 몫에 적는다. */
  part?: TurnPart & { at: number };
}

/** 시작한 토론 하나의 대화와 몫(turns.ts 가 준다). */
export interface StartedTalk {
  document: string;
  storage: string;
  documentCreatedAt: string;
  at: number;
  parts: Array<TurnPart & { chat: string }>;
}

export interface ReceiverWork {
  storage: string;
  document: string;
  /** 작업을 만든 때. 같은 id 의 다른 작업에 붙지 않게 한다. 아직 읽지 못했으면 null 이다. */
  documentCreatedAt: string | null;
  /** 화면에 주는 열쇠를 만드는 임의의 글. */
  salt: string;
  chosen: string | null;
  chats: ReceiverRow[];
}

export interface ReceiverStore {
  read(): ReceiverWork[];
  write(all: ReceiverWork[]): void;
}

const FORMAT = 'aic-receivers/1';

/** 메모리에만 둔다. 시험과 데이터 폴더가 없는 코어에 쓴다. */
export class MemoryReceiverStore implements ReceiverStore {
  all: ReceiverWork[] = [];

  read(): ReceiverWork[] {
    return structuredClone(this.all);
  }

  write(all: ReceiverWork[]): void {
    this.all = structuredClone(all);
  }
}

/** 데이터 폴더의 receivers.json. 같은 폴더의 임시 파일에 쓴 뒤 바꿔 넣는다. 읽지 못하는 파일과 모양이 틀린 줄은 버리고 한 줄로 알린다. 그러면 자동이다. */
export class FileReceiverStore implements ReceiverStore {
  constructor(
    readonly file: string,
    private readonly log: (line: string) => void = () => {},
  ) {}

  read(): ReceiverWork[] {
    if (!fs.existsSync(this.file)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { format?: unknown; works?: unknown };
      if (raw.format !== FORMAT || !Array.isArray(raw.works)) throw new Error('unknown format');
      const all = raw.works.filter(isWork);
      // 앞 토론의 몫만 틀렸으면 그것만 버린다. 이름과 고른 것까지 잃지 않게 한다
      for (const c of all.flatMap((w) => w.chats)) {
        if (c.part !== undefined && !isPart(c.part)) delete c.part;
        if (c.part) keepGood(c.part, { job: (v) => savedText(v, JOB_MAX), rules: (v) => savedText(v, TEAM_RULES_MAX) });
      }
      if (all.length < raw.works.length) this.log(`receivers.json: ignored ${raw.works.length - all.length} damaged row(s)`);
      return all;
    } catch (e) {
      this.log(`receivers.json could not be read, so AIC chooses the receiving chats by itself: ${readError(e)}`);
      return [];
    }
  }

  write(all: ReceiverWork[]): void {
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, `${JSON.stringify({ format: FORMAT, works: all }, null, 2)}\n`);
      fs.renameSync(tmp, this.file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}

const isText = (v: unknown): v is string => typeof v === 'string';
const isTime = (v: unknown): boolean => v === null || (typeof v === 'number' && Number.isFinite(v));
const isPart = (v: unknown): boolean => {
  const p = v as Partial<NonNullable<ReceiverRow['part']>> | null;
  return typeof p === 'object' && p !== null && typeof p.at === 'number' && Number.isFinite(p.at) && (p.leads === true ? p.role === null : p.leads === false && isText(p.role) && p.role !== '');
};
const isRow = (v: unknown): v is ReceiverRow => {
  const r = v as ReceiverRow | null;
  return typeof r === 'object' && r !== null && isText(r.chat) && /^(claude|codex):./.test(r.chat) && (r.name === null || isText(r.name)) && isTime(r.askedAt) && isTime(r.lastAt) && Number.isInteger(r.number);
};
const isWork = (v: unknown): v is ReceiverWork => {
  const w = v as ReceiverWork | null;
  return (
    typeof w === 'object' && w !== null && [w.storage, w.document, w.salt].every(isText) && (w.documentCreatedAt === null || isText(w.documentCreatedAt)) &&
    (w.chosen === null || isText(w.chosen)) && Array.isArray(w.chats) && w.chats.every(isRow) && (w.chosen === null || w.chats.some((c) => c.chat === w.chosen))
  );
};

/** 대화창의 이름. 앱의 종류는 AI 가 아니라 코어가 정한다. */
export const receiverApp = (chat: string): 'Claude Code' | 'Codex' => (chat.startsWith('codex:') ? 'Codex' : 'Claude Code');
/** 눈에 보이는 글자만 남긴 이름. 풀어 쓴 한글과 합친 한글, 보이지 않는 글자, 빈칸의 수, 대소문자가 다른 것을 같은 이름으로 본다. */
const seen = (name: string) => name.normalize('NFKC').replace(/[\p{Default_Ignorable_Code_Point}\u2800]/gu, '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
const same = (a: string, b: string) => seen(a) === seen(b);
export { seen as seenName, same as sameName, onlyApp as onlyAppName };
/** 앱의 이름에 번호만 붙인 이름. 어느 대화인지 알려 주지 못한다. */
const onlyApp = (name: string) => /^(?:claude|claude code|codex|chatgpt)(?: ?\d+)?$/.test(seen(name));
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** join_work 의 이름. 사람의 화면과 다른 AI 의 답에 나오므로 줄바꿈과 제어 문자를 받지 않는다. */
export function receiverName(raw: string): string {
  const name = raw.normalize('NFC').trim();
  const length = [...name].length;
  if (length < 1 || length > RECEIVER_NAME_MAX) throw new AicError('INVALID_INPUT', `name is 1 to ${RECEIVER_NAME_MAX} characters`, 'join_name');
  if (/[\p{C}\u2028\u2029]/u.test(name)) throw new AicError('INVALID_INPUT', 'name is one line without control characters', 'join_name');
  if (!/[^\p{M}\s]/u.test(seen(name))) throw new AicError('INVALID_INPUT', 'name has no visible character', 'join_name');
  return name;
}

/** 자동이 정한 것. chat 은 받을 대화이고, 번호를 모르는 대화면 session:<세션> 이다. first 는 먼저 받을 차례였던 대화다. */
export interface AutoReceiver {
  chat: string | null;
  why: NonNullable<ReceiverView['why']> | null;
  first: string | null;
}

export class Receivers {
  private readonly works: Map<string, ReceiverWork>;
  private readonly store: ReceiverStore;
  private readonly log: (line: string) => void;
  private readonly now: () => number;
  private savedAt = 0;
  private unsaved = false;
  private closed = false;

  /** 그 대화가 이 작업에서 보낸 것을 받을 수 있는가. 서버가 정한다. */
  reach: (documentId: string, chat: string) => ReceiverChat['reach'] = () => 'closed';
  /** 깨울 수 없는 Codex 대화의 watcher 가 남긴 글. 없으면 null 이다. 서버가 정한다. */
  note: (chat: string) => string | null = () => null;
  /** 기다리거나 도는 토론에서의 몫. 서버가 정한다. */
  discussion: (documentId: string, chat: string) => ReceiverChat['discussion'] = () => null;
  /** 기다리거나 도는 토론에서 지금 그 역할을 맡은 대화. 없으면 null 이다. 서버가 정한다. */
  holder: (documentId: string, role: string) => string | null = () => null;
  /** 사람이 앱에서 보는 그 대화창의 제목. 모르면 null 이다. 서버가 정한다. */
  title: (chat: string) => string | null = () => null;

  constructor(o: { store?: ReceiverStore; log?: (line: string) => void; now?: () => number } = {}) {
    this.store = o.store ?? new MemoryReceiverStore();
    this.log = o.log ?? (() => {});
    this.now = o.now ?? Date.now;
    this.works = new Map(this.store.read().map((w) => [w.document, w]));
  }

  // ---- 읽기 ----

  /** 사람이 고른 대화. 자동이면 null 이다. */
  chosen(documentId: string): string | null {
    return this.works.get(documentId)?.chosen ?? null;
  }

  /** 받겠다고 등록한 대화. 나중에 등록한 것이 앞이다. */
  asked(documentId: string): string[] {
    return (this.works.get(documentId)?.chats ?? []).filter((c) => c.askedAt !== null).sort((a, b) => b.askedAt! - a.askedAt!).map((c) => c.chat);
  }

  /** 사람이 이 대화를 골랐거나 이 대화가 스스로 등록한 작업이 있는가. */
  holds(chat: string): boolean {
    return [...this.works.values()].some((w) => w.chosen === chat || w.chats.some((c) => c.chat === chat && (c.name !== null || c.askedAt !== null)));
  }

  /** 이 대화를 고른 작업이 앞이고, 받겠다고 등록한 작업이 그다음이다. aic bridge 가 지켜볼 작업에 더한다. */
  worksOf(chat: string): { chosen: string[]; asked: string[] } {
    const all = [...this.works.values()].reverse();
    return { chosen: all.filter((w) => w.chosen === chat).map((w) => w.document), asked: all.filter((w) => w.chats.some((c) => c.chat === chat && c.askedAt !== null)).map((w) => w.document) };
  }

  /** 대화마다 쓴 작업. 나중에 쓴 것이 앞이다. 토론에 넣을 대화의 목록이 쓴다(turn-taking.md 6절). 토론에 들었을 뿐 아직 도구를 부르지 않은 작업은 뺀다. */
  uses(): Array<{ chat: string; document: string; lastAt: number }> {
    return [...this.works.values()].flatMap((w) => w.chats.filter((c) => c.lastAt !== null || !c.part).map((c) => ({ chat: c.chat, document: w.document, lastAt: c.lastAt ?? 0 }))).sort((a, b) => b.lastAt - a.lastAt);
  }

  /** 그 대화가 join_work 로 이름을 적었는가. */
  named(documentId: string, chat: string): boolean {
    return this.row(documentId, chat)?.name != null;
  }

  /** 앞 토론에서 그 역할을 맡은 대화. 없으면 null 이다. 토론을 요청할 때 그 역할에 미리 넣는다(turn-taking.md 6절). */
  withRole(documentId: string, role: string): string | null {
    return this.works.get(documentId)?.chats.find((c) => c.part?.role != null && same(c.part.role, role))?.chat ?? null;
  }

  /** 다른 작업의 토론에서 그 역할을 맡은 대화. 나중에 맡은 것이 앞이다. 저장한 팀의 역할에 미리 넣는다. */
  withRoleElsewhere(documentId: string, role: string): string[] {
    const rows = [...this.works.values()].filter((w) => w.document !== documentId).flatMap((w) => w.chats.filter((c) => c.part?.role != null && same(c.part.role, role)));
    return [...new Set(rows.sort((a, b) => b.part!.at - a.part!.at).map((c) => c.chat))];
  }

  /** 이 작업에서 마지막으로 시작한 토론의 대화와 몫. 역할을 다른 대화가 이어받은 옛 토론의 것은 넣지 않는다. */
  lastTalk(documentId: string): Array<TurnPart & { chat: string }> {
    const rows = (this.works.get(documentId)?.chats ?? []).flatMap((c) => (c.part ? [{ chat: c.chat, ...c.part }] : []));
    const at = Math.max(...rows.map((r) => r.at));
    return rows.filter((r) => r.at === at).map(({ at: _, ...part }) => part);
  }

  private row(documentId: string, chat: string): ReceiverRow | undefined {
    return this.works.get(documentId)?.chats.find((c) => c.chat === chat);
  }

  /** 화면에 주는 열쇠. 작업마다 다르고, 대화의 번호를 되짚을 수 없다. */
  private keyOf(w: ReceiverWork, chat: string): string {
    return createHash('sha256').update(`${w.salt} ${chat}`).digest('hex').slice(0, 16);
  }

  /** 사람의 화면이 대화를 부르는 이름. shown 은 함께 보이는 대화, unknown 은 번호를 모르는 대화의 앱이다. */
  private label(documentId: string, chat: string, shown: string[], unknown: string[]): { id: string | null; name: string | null; app: string; number: number | null } {
    const w = this.works.get(documentId);
    const app = receiverApp(chat);
    const row = this.row(documentId, chat);
    const wrote = row?.name ?? null;
    const role = row?.part?.role ?? null;
    // 보이는 다른 대화가 적은 이름과 같거나 지금 토론에서 다른 대화가 맡은 역할은 쓰지 않는다. 두 대화를 같은 이름으로 부르지 않게 한다
    const usable = role !== null && !onlyApp(role) && [null, chat].includes(this.holder(documentId, role)) && !shown.some((c) => c !== chat && same(this.row(documentId, c)?.name ?? '', role));
    const name = usable && (wrote === null || onlyApp(wrote)) ? role : wrote;
    const several = shown.filter((c) => receiverApp(c) === app).length + unknown.filter((u) => u === app).length > 1;
    return { id: w && row ? this.keyOf(w, chat) : null, name, app, number: name === null && several ? (row?.number ?? null) : null };
  }

  /**
   * 사람의 화면이 보는 모양. callers 는 도구를 부른 대화(나중 것이 앞), unknown 은 번호를 모르는 대화다. 닫힌 대화는 고른 것일 때만 싣는다. 이름 없는
   * 대화의 번호는 같은 앱의 것이 둘 이상 보일 때만 싣는다. AI 가 적은 이름이 없거나 앱의 이름뿐이면 앞 토론에서 맡은 역할로 부른다.
   */
  view(documentId: string, o: { callers: string[]; unknown: Array<{ app: string; reach: ReceiverChat['reach']; lastAt: number | null }>; auto: AutoReceiver }): ReceiverView {
    const w = this.works.get(documentId);
    const chosen = w?.chosen ?? null;
    const order = [...o.callers, ...(w?.chats ?? []).map((c) => c.chat)];
    const rows = (w?.chats ?? [])
      .map((c) => ({ ...c, reach: this.reach(documentId, c.chat) }))
      .filter((c) => c.reach !== 'closed' || c.chat === chosen)
      .sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0) || order.indexOf(a.chat) - order.indexOf(b.chat));
    const first = !chosen && o.auto.first !== null && o.auto.first !== o.auto.chat ? o.auto.first : null;
    const shown = [...new Set([...rows.map((c) => c.chat), ...(first && !first.startsWith('session:') ? [first] : [])])];
    const before = this.lastTalk(documentId);
    const last = (chat: string): ChatPart | null => {
      const p = before.find((x) => x.chat === chat);
      return p ? { leads: p.leads, role: p.role } : null;
    };
    const label = (chat: string) => this.label(documentId, chat, shown, o.unknown.map((u) => u.app));
    const known = o.auto.chat !== null && !o.auto.chat.startsWith('session:');
    const chats: ReceiverChat[] = [
      ...rows.map((c) => {
        const note = c.reach === 'unreachable' ? this.note(c.chat) : null;
        return { ...label(c.chat), reach: c.reach, ...(note ? { note } : {}), title: this.title(c.chat), last: last(c.chat), lastAt: iso(c.lastAt), discussion: this.discussion(documentId, c.chat) };
      }),
      ...o.unknown.map((u) => ({ id: null, name: null, app: u.app, number: null, reach: u.reach, title: null, last: null, lastAt: iso(u.lastAt), discussion: null })),
    ].sort((a, b) => (a.lastAt === b.lastAt ? 0 : (a.lastAt ?? '') < (b.lastAt ?? '') ? 1 : -1));
    return {
      chosen: w && chosen ? this.keyOf(w, chosen) : null,
      receiver: chosen ? this.keyOf(w!, chosen) : known ? label(o.auto.chat!).id : null,
      why: chosen || o.auto.chat === null ? null : o.auto.why,
      passed: first && !first.startsWith('session:') ? { ...label(first), reach: this.reach(documentId, first) } : null,
      chats,
    };
  }

  /**
   * 목록에 없는 대화(닫혔거나 아직 붙지 않은 것)까지 부르는 이름. view 의 이름과 같은 규칙이고, 이름이 없으면 같은 앱의 다른 대화가 있을 때 번호를 준다.
   */
  nameOf(documentId: string, chat: string): { name: string | null; app: string; number: number | null } {
    const shown = (this.works.get(documentId)?.chats ?? []).map((c) => c.chat).filter((c) => c === chat || this.reach(documentId, c) !== 'closed');
    const { id: _id, ...label } = this.label(documentId, chat, shown, []);
    return label;
  }

  /** 화면이 준 열쇠의 대화. 그 작업의 목록에 없으면 null 이다. */
  chatOf(documentId: string, key: string): string | null {
    const w = this.works.get(documentId);
    return w?.chats.find((c) => this.keyOf(w, c.chat) === key)?.chat ?? null;
  }

  /** 토론에 넣을 대화를 화면에 가리키는 값(turn-taking.md 6절). 이 작업을 쓴 적이 없는 대화에도 준다. 코어를 다시 켜도 같아, 열려 있던 창이 고른 대화를 잃지 않는다. */
  refOf(documentId: string, storage: string, chat: string): string {
    const known = this.works.get(documentId);
    const w = known ?? this.work(documentId, storage);
    if (!known) this.save();
    return this.keyOf(w, chat);
  }

  // ---- 바꾸기 ----

  private work(documentId: string, storage: string): ReceiverWork {
    const known = this.works.get(documentId);
    const w = known ?? { storage, document: documentId, documentCreatedAt: null, salt: randomBytes(16).toString('hex'), chosen: null, chats: [] };
    // 나중에 쓴 작업이 끝이다
    this.works.delete(documentId);
    this.works.set(documentId, w);
    while (this.works.size > RECEIVER_WORKS_MAX) {
      const old = [...this.works.values()].find((x) => x.chosen === null && x !== w) ?? this.works.values().next().value!;
      this.works.delete(old.document);
    }
    return w;
  }

  private add(w: ReceiverWork, chat: string): ReceiverRow {
    const known = w.chats.find((c) => c.chat === chat);
    if (known) return known;
    const number = Math.max(0, ...w.chats.filter((c) => receiverApp(c.chat) === receiverApp(chat)).map((c) => c.number)) + 1;
    const row: ReceiverRow = { chat, name: null, askedAt: null, number, lastAt: null };
    w.chats.push(row);
    while (w.chats.length > RECEIVER_CHATS_MAX) {
      const old = w.chats.filter((c) => c !== row && c.chat !== w.chosen).sort((a, b) => Number(this.reach(w.document, a.chat) !== 'closed') - Number(this.reach(w.document, b.chat) !== 'closed') || (a.lastAt ?? 0) - (b.lastAt ?? 0))[0];
      w.chats = w.chats.filter((c) => c !== old);
    }
    return row;
  }

  /** 그 대화가 이 작업의 도구를 불렀다. 작업을 만든 때를 아직 모르면 true 다. 서버가 읽어 created 로 알린다. */
  called(documentId: string, storage: string, chat: string): boolean {
    if (isRunChat(chat)) return false;
    const known = this.row(documentId, chat);
    const w = this.work(documentId, storage);
    this.add(w, chat).lastAt = this.now();
    if (!known || this.now() - this.savedAt >= CALL_SAVE_MS) this.save();
    else this.unsaved = true;
    return w.documentCreatedAt === null;
  }

  /** 이 기능이 생기기 전에 도구를 부른, 아직 붙어 있는 대화를 목록에 넣는다. 먼저 부른 것부터 준다. */
  know(documentId: string, storage: string, chats: string[]): void {
    const fresh = chats.filter((c) => !isRunChat(c) && !this.row(documentId, c));
    if (fresh.length === 0) return;
    const w = this.work(documentId, storage);
    for (const chat of fresh) this.add(w, chat);
    this.save();
  }

  /** 작업을 만든 때를 알았다. 다른 작업이면 앞의 것을 버린다. */
  created(documentId: string, createdAt: string): void {
    const w = this.works.get(documentId);
    if (!w || w.documentCreatedAt === createdAt) return;
    if (w.documentCreatedAt !== null) this.works.delete(documentId);
    else w.documentCreatedAt = createdAt;
    this.save();
  }

  /** from 의 것을 모두 to 의 것으로 한다. 같은 대화의 창이 번호를 되찾았다(turn-taking.md 4절). 둘 다 있으면 나중 것을 남긴다. */
  adopt(from: string, to: string): void {
    let changed = false;
    for (const w of this.works.values()) {
      const mine = w.chats.find((c) => c.chat === from);
      if (!mine) continue;
      changed = true;
      if (w.chosen === from) w.chosen = to;
      const known = w.chats.find((c) => c.chat === to);
      if (!known) {
        mine.chat = to;
        continue;
      }
      const latest = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
      known.name ??= mine.name;
      known.askedAt = latest(known.askedAt, mine.askedAt);
      known.lastAt = latest(known.lastAt, mine.lastAt);
      if (mine.part && mine.part.at > (known.part?.at ?? 0)) known.part = mine.part;
      w.chats = w.chats.filter((c) => c !== mine);
    }
    if (changed) this.save();
  }

  /** 사람이 고르거나(null 이면 자동) 바꿨다. chat 은 chatOf 가 준 것이다. */
  choose(documentId: string, chat: string | null): void {
    const w = this.works.get(documentId);
    if (!w || w.chosen === chat) return;
    w.chosen = chat;
    this.save();
  }

  /** AI 가 스스로 등록했다(chat-receiver.md 3절). 붙어 있는 다른 대화가 쓰는 이름은 거절한다. 사람이 고른 것은 바꾸지 않는다. 적은 이름을 준다. */
  join(documentId: string, storage: string, chat: string, raw: string, receive?: boolean): string {
    const name = receiverName(raw);
    const taken = (this.works.get(documentId)?.chats ?? []).filter((c) => c.chat !== chat && c.name !== null);
    const used = taken.filter((c) => this.reach(documentId, c.chat) !== 'closed');
    if (used.some((c) => same(c.name!, name))) {
      throw new AicError('INVALID_STATE', `Another chat of this work already uses the name "${name}". Nothing changed. Use another name. Names in use: ${used.map((c) => `"${c.name}"`).join(', ')}`, 'join_name_taken');
    }
    const w = this.work(documentId, storage);
    // 닫힌 대화의 이름은 거둔다. 사람이 고른 것은 사람이 무엇을 골랐는지 알아보게 그대로 둔다
    for (const c of taken) if (same(c.name!, name) && c.chat !== w.chosen) c.name = null;
    const row = this.add(w, chat);
    row.name = name;
    // 같은 때에 둘이 등록해도 나중 것이 먼저다
    if (receive === true) row.askedAt = Math.max(this.now(), ...w.chats.map((c) => (c.askedAt ?? 0) + 1));
    if (receive === false) row.askedAt = null;
    this.save();
    return name;
  }

  /** 토론을 시작했다. 그 대화들의 몫을 적는다. 한 역할은 한 대화의 것이라 앞서 맡은 대화의 것은 지운다. 이번에 들지 않은 대화의 것은 남긴다. 백그라운드 참가자는 적지 않는다. 적으면 이 칸을 모르는 코어가 이 작업의 줄을 모두 버린다. */
  started(talk: StartedTalk): void {
    this.created(talk.document, talk.documentCreatedAt);
    const w = this.work(talk.document, talk.storage);
    w.documentCreatedAt = talk.documentCreatedAt;
    for (const p of talk.parts) {
      for (const c of w.chats) if (c.part?.role != null && p.role !== null && same(c.part.role, p.role)) delete c.part;
      if (isRunChat(p.chat)) continue;
      this.add(w, p.chat).part = { leads: p.leads, role: p.role, at: talk.at, ...(p.job ? { job: p.job } : {}), ...(p.rules ? { rules: p.rules } : {}) };
    }
    this.save();
  }

  /** 이 칸이 생기기 전에 시작한 토론의 몫을 한 번 옮긴다. 적어 둔 몫이 하나라도 있으면 그대로 둔다. */
  seed(talk: StartedTalk): void {
    if (!this.closed && !this.works.get(talk.document)?.chats.some((c) => c.part)) this.started(talk);
  }

  // ---- 작업과 코어의 수명 ----

  workGone(documentId: string): void {
    if (this.works.delete(documentId)) this.save();
  }

  /** 저장소를 목록에서 뺐다. 같은 이름의 새 저장소에 붙지 않게 한다. */
  forgetStorage(storage: string): void {
    const gone = [...this.works.values()].filter((w) => w.storage === storage);
    for (const w of gone) this.works.delete(w.document);
    if (gone.length) this.save();
  }

  /** 코어를 켠 뒤 없어졌거나 다른 작업이 된 것을 지운다. 저장소를 아직 열지 못했으면 그대로 둔다. */
  async resume(find: (documentId: string) => Promise<{ storage: string; createdAt: string; trashed: boolean } | null | 'unknown'>): Promise<void> {
    let changed = false;
    for (const w of [...this.works.values()]) {
      const work = await find(w.document);
      if (this.closed) return;
      if (work === 'unknown') continue;
      if (!work || work.trashed || work.storage !== w.storage || (w.documentCreatedAt !== null && w.documentCreatedAt !== work.createdAt)) this.works.delete(w.document);
      else if (w.documentCreatedAt === null) w.documentCreatedAt = work.createdAt;
      else continue;
      changed = true;
    }
    if (changed) this.save();
  }

  /** 쓰지 못해도 메모리로 이어 가고 다음 바뀜에 다시 쓴다. */
  private save(): void {
    this.savedAt = this.now();
    try {
      this.store.write([...this.works.values()]);
      this.unsaved = false;
    } catch (e) {
      this.unsaved = true;
      this.log(`receivers.json could not be written: ${(e as Error).message}`);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.unsaved) this.save();
  }
}
