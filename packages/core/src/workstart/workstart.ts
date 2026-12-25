// 작업 시작의 흐름(032 2.4절 5번). 새 작업은 저장소가 하나뿐이어도 언제나 사람 화면의 선택창에서 시작한다. AI 의 create_document 와 화면의
// [새 작업] 은 "시작할 작업" 하나를 열고, 사람이 선택창에서 저장소와 작업물 이름을 고르면 코어가 그 저장소에 그 이름의 작업이 있으면 이어서
// 하고 없으면 만든다. 열린 시작할 작업은 하나씩이고 새 요청이 오면 앞의 것을 닫는다. 시작할 작업은 메모리에만 둔다. 코어를 다시 켜면 사라지고,
// AI 는 create_document 를 다시 부른다.
import type { ParticipantId } from '@aic/protocol';
import { listedParticipant, NOT_ON_WORK_LIST } from '../auth/work-access.ts';
import { AicError, type Engine } from '../engine/engine.ts';
import { RoutedStorage } from '../store/routing.ts';
import type { DocumentRow } from '../store/store.ts';

/** 작업물 이름(작업의 title)의 길이 한도. */
export const WORK_TITLE_MAX = 200;

export type StartStatus = 'waiting' | 'created' | 'resumed' | 'cancelled' | 'replaced';

/** 화면과 AI 가 읽는 시작할 작업. */
export interface StartView {
  id: string;
  /** 연 쪽이 정한 이름. 선택창에 미리 적힌다. */
  title: string;
  /** 새로 만들 때 쓸 처음 플러그인. 화면의 [새 작업] 은 비어 있고 선택창에서 고른다. */
  plugin: string | null;
  openedBy: ParticipantId;
  openedByKind: 'human' | 'ai';
  openedAt: string;
  status: StartStatus;
  /** 만들었거나 이어서 하는 작업의 코어 밖 id. */
  document?: string;
  /** 사람이 고른 작업물 이름. */
  documentTitle?: string;
  /** 사람이 고른 저장소 이름. */
  storage?: string;
  /** 새로 만들었으면 그 작업의 첫 revision 과 처음 인스턴스. 화면이 첫 기준으로 쓸 수 있다. */
  revision?: string;
  instance?: string;
  /**
   * 작업 폴더가 꼭 있어야 하는 작업(work-folder.md 12절 32번)을 AI 가 연 시작으로 만들거나 이어서 하면, 그 작업의 이 컴퓨터의 작업 폴더. 사람이
   * 아직 고르지 않았으면 코어가 기본 폴더로 정한 것이다. 그 밖에는 없다.
   */
  workFolder?: string;
  closedAt?: string;
}

/**
 * 시작할 작업을 연 AI 대화(rawdev 2026-12-09). MCP 세션 번호, 그때의 Codex 대화 번호, 그 대화창이 Codex 인지다. 같은 AI 키의 다른 대화(Claude Code 와
 * Codex)가 연 시작의 결과가 이 대화의 watch 를 깨우거나 그 작업을 화면에서 가져가지 않게 가른다. 화면의 [새 작업] 과 세션 번호가 없는 연결(시험의
 * 메모리 연결)에는 없다. chat 은 Claude Code 대화의 번호(turn-taking.md 4절)이고 모르면 null 이다.
 */
export interface StartOpener {
  session: string;
  thread: string | null;
  codex: boolean;
  chat: string | null;
}

/** 그 시작을 연 대화가 읽는 쪽의 대화인가. opener 가 null 이면 어느 대화가 열었는지 모르는 시작이다. */
export type StartMine = (opener: StartOpener | null) => boolean;

interface StartRecord extends StartView {
  tool?: unknown;
  /** 연 AI 대화. 없으면 null 이다. */
  opener: StartOpener | null;
  /** 연 쪽에 결과를 알렸는가(aic watch 의 /waiting 이나 list_documents). 한 번만 알린다. */
  delivered: boolean;
}

/** 저장소 하나의 작업. 선택창의 작업물 목록(032 2.4절 6번). */
export interface StorageDocument extends DocumentRow {
  changedAt: string | null;
}

const trimTitle = (t: unknown) => (typeof t === 'string' ? t.trim() : '');

export class WorkStarts {
  private seq = 0;
  private readonly records: StartRecord[] = [];
  /** 열거나 닫을 때 부른다. 서버가 화면과 aic watch 에 알린다. */
  onChange: (start: StartView) => void = () => {};

  constructor(
    private readonly engine: Engine,
    /** 저장소 목록. 저장소를 따로 고르지 않는 코어는 기본 저장소 하나다. */
    readonly places: RoutedStorage = engine.storage instanceof RoutedStorage ? engine.storage : RoutedStorage.single(engine.storage),
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  private view(r: StartRecord): StartView {
    const { tool: _tool, delivered: _delivered, opener: _opener, ...v } = r;
    return { ...v };
  }

  /** 열린 시작할 작업. 없으면 null 이다. */
  current(): StartView | null {
    const r = this.records.find((x) => x.status === 'waiting');
    return r ? this.view(r) : null;
  }

  get(id: string): StartView | null {
    const r = this.records.find((x) => x.id === id);
    return r ? this.view(r) : null;
  }

  /**
   * 시작할 작업을 연다. 플러그인은 바로 만들 때와 같은 규칙으로 먼저 본다(034 5절). 그래서 AI 는 고를 수 없는 플러그인을 사람이 고르기 전에
   * 안다. 화면의 [새 작업] 은 플러그인을 비워 두고 선택창에서 고른다. 앞에 열린 것은 replaced 로 닫는다.
   */
  async open(ctx: { participant: ParticipantId; tool?: unknown; opener?: StartOpener }, input: { title?: string; plugin?: string; fromScreen?: boolean }): Promise<StartView> {
    const kind = (await this.engine.storage.participant(ctx.participant))?.kind ?? 'ai';
    const title = trimTitle(input.title);
    if (!input.fromScreen && !title) throw new AicError('INVALID_INPUT', 'title is required');
    if (title.length > WORK_TITLE_MAX) throw new AicError('INVALID_INPUT', `A work name is up to ${WORK_TITLE_MAX} characters`);
    const plugin = input.plugin ?? null;
    if (plugin !== null || !input.fromScreen) this.checkPlugin(plugin ?? undefined);
    const at = this.now();
    for (const r of this.records) {
      if (r.status !== 'waiting') continue;
      r.status = 'replaced';
      r.closedAt = at;
      this.onChange(this.view(r));
    }
    this.seq += 1;
    const r: StartRecord = { id: `start-${this.seq}`, title, plugin, openedBy: ctx.participant, openedByKind: kind, openedAt: at, status: 'waiting', tool: ctx.tool, opener: ctx.opener ?? null, delivered: false };
    this.records.push(r);
    // 오래 켜 둔 코어에서 쌓이지 않게 끝난 것은 뒤의 50개만 둔다
    while (this.records.length > 50 && this.records[0].status !== 'waiting') this.records.shift();
    this.onChange(this.view(r));
    return this.view(r);
  }

  /** 코어에 없는 플러그인이나 고르지 않은 플러그인(둘 이상일 때)을 바로 만들 때와 같은 오류로 거절한다. */
  private checkPlugin(plugin: string | undefined): void {
    const available = this.engine.availablePlugins();
    const details = { availablePlugins: available };
    if (plugin === undefined && available.length !== 1) {
      if (available.length === 0) throw new AicError('TARGET_NOT_FOUND', 'No plugin is loaded in the core');
      throw new AicError('INVALID_INPUT', `${available.length} plugins are loaded in the core. Write a package id in plugin: ${available.map((p) => p.package).join(', ')}`, undefined, undefined, details);
    }
    if (plugin !== undefined && !available.some((p) => p.package === plugin)) throw new AicError('TARGET_NOT_FOUND', `Plugin ${plugin} does not exist`, undefined, undefined, details);
  }

  /** 저장소 하나의 작업물 목록. 이름 차례가 아니라 만든 차례다. */
  async documentsIn(storage: string): Promise<StorageDocument[]> {
    if (!this.places.slot(storage)) throw new AicError('TARGET_NOT_FOUND', `Storage ${storage} does not exist`);
    return this.places.documentsIn(storage);
  }

  private waiting(id: string): StartRecord {
    const r = this.records.find((x) => x.id === id);
    if (!r) throw new AicError('TARGET_NOT_FOUND', `The pending start ${id} does not exist`);
    if (r.status !== 'waiting') throw new AicError('INVALID_STATE', `The pending start ${id} is already closed (${r.status})`);
    return r;
  }

  /**
   * 사람이 선택창에서 고른 것(032 2.4절 5번). 고른 저장소에 그 이름의 작업이 하나 있으면 이어서 하고, 없으면 그 이름으로 만든다. 이어서 하는
   * 작업에는 연 쪽이 준 플러그인을 더하지 않는다. 같은 이름이 둘 이상이면(이 규칙 앞에 만든 작업) document 로 하나를 골라야 하고, 고르지
   * 않으면 reason duplicate_title 로 거절하며 details 에 그 작업들과 마지막 변경 시각을 싣는다.
   * by 는 선택창에서 고른 참여자다. 이어서 할 작업에 연 쪽이나 고른 쪽인 원격 참여자가 들어오지 못하면(cursor.md 13절 10번) PERMISSION_DENIED 로
   * 거절하고, 같은 이름의 작업 목록(duplicate_title)에는 둘 다 들어오는 작업만 싣는다. 새로 만든 작업에는 고른 원격 참여자도 넣는다(만든 사람이다).
   */
  async choose(id: string, input: { storage?: string; title?: string; document?: string; plugin?: string }, by?: ParticipantId): Promise<StartView> {
    const r = this.waiting(id);
    // 옛 화면이 보낸 옛 이름("기본")도 기본 저장소로 받고, 기록에는 지금 이름을 적는다
    const asked = input.storage ?? this.places.main.name;
    const storage = this.places.slot(asked)?.name ?? asked;
    const title = trimTitle(input.title);
    if (!title) throw new AicError('INVALID_INPUT', 'Write a work name');
    if (title.length > WORK_TITLE_MAX) throw new AicError('INVALID_INPUT', `A work name is up to ${WORK_TITLE_MAX} characters`);
    const docs = await this.documentsIn(storage);
    const all = docs.filter((d) => d.title.trim() === title);
    const both = async (d: StorageDocument) => (await this.engine.mayEnter(d.id, r.openedBy)) && (by === undefined || (await this.engine.mayEnter(d.id, by)));
    const same: StorageDocument[] = [];
    for (const d of all) if (await both(d)) same.push(d);
    if (all.length > 0 && same.length === 0) {
      throw new AicError(
        'PERMISSION_DENIED',
        `A work named "${title}" already exists in storage ${storage}, and a remote participant of this start cannot enter it. The person on the computer that runs the core turns works on for each participant with [Participants] at the top of the work. Or use another name`,
        NOT_ON_WORK_LIST,
      );
    }
    let picked: StorageDocument | undefined;
    if (input.document !== undefined) {
      picked = same.find((d) => d.id === input.document);
      if (!picked) throw new AicError('TARGET_NOT_FOUND', `Storage ${storage} has no work ${input.document} named "${title}"`);
    } else if (same.length > 1) {
      throw new AicError('INVALID_INPUT', `Storage ${storage} has ${same.length} works named "${title}". Pick one`, 'duplicate_title', undefined, { documents: same });
    } else picked = same[0];
    // 고르는 사이에 다른 요청이 닫았을 수 있으므로 다시 본다
    this.waiting(id);
    if (picked) {
      this.close(r, 'resumed', { document: picked.id, documentTitle: picked.title, storage, ...(await this.requiredFolder(r, picked.id)) });
      return this.view(r);
    }
    const plugin = r.plugin ?? input.plugin;
    this.checkPlugin(plugin);
    const made = await this.engine.createDocument({ participant: r.openedBy, tool: r.tool }, { title, ...(plugin !== undefined ? { plugin } : {}), storage });
    // 연 쪽이 원격 참여자면 엔진이 넣었다. 선택창에서 고른 원격 참여자도 만든 사람이라 넣는다(cursor.md 13절 10번)
    if (by !== undefined && by !== r.openedBy && listedParticipant(by) && made.documentId) await this.engine.workAccess.set(made.documentId, by, true);
    this.close(r, 'created', { document: made.documentId, documentTitle: title, storage, revision: made.revision, instance: made.instance, ...(await this.requiredFolder(r, made.documentId)) });
    return this.view(r);
  }

  /**
   * AI 가 연 시작이면, 작업 폴더가 꼭 있어야 하는 작업(work-folder.md 12절 32번)에 작업이 시작될 때 폴더를 둔다. 사람이 아직 고르지 않았으면
   * 기본 폴더로 정하므로 AI 는 늘 실제 경로를 받는다. 사람은 화면에서 작업 폴더 창으로 바꿀 수 있다. 사람이 연 시작은 화면이 그 창을 먼저 열므로
   * 여기서 정하지 않는다. 폴더를 두지 못해도 작업은 시작한다(describe_document 가 다시 해 본다).
   */
  private async requiredFolder(r: StartRecord, documentId: string): Promise<{ workFolder?: string }> {
    const folders = this.engine.workFolders;
    if (!folders || r.openedByKind !== 'ai') return {};
    const placed = await folders.ensureRequired(documentId, true).catch(() => null);
    return placed?.folder ? { workFolder: placed.folder } : {};
  }

  /** 사람이 [취소] 를 눌렀다. 연 쪽에 알린다. */
  cancel(id: string): StartView {
    const r = this.waiting(id);
    this.close(r, 'cancelled', {});
    return this.view(r);
  }

  private close(r: StartRecord, status: StartStatus, extra: Partial<StartView>): void {
    Object.assign(r, extra, { status, closedAt: this.now() });
    this.onChange(this.view(r));
  }

  /**
   * 그 참여자가 마지막으로 연 시작할 작업의 결과 가운데 아직 알리지 않은 것(032 2.4절 5번). 알리면(take) 다시 알리지 않는다. aic watch 가
   * /waiting 으로 읽고 깨운다. 마지막 것이 아직 열려 있으면 앞의 결과는 알리지 않는다. 연 쪽에는 마지막 요청만 뜻이 있기 때문이다.
   * mine 을 주면 읽는 쪽의 대화가 연 것만 본다(rawdev 2026-12-09). 같은 AI 키의 다른 대화가 연 시작의 결과로 이 대화를 깨우지 않는다.
   */
  outcomeFor(participant: ParticipantId, take: boolean, mine?: StartMine): StartView | null {
    const r = this.lastOf(participant, mine);
    if (!r || r.status === 'waiting' || r.delivered) return null;
    if (take) r.delivered = true;
    return this.view(r);
  }

  /**
   * 그 대화(aic bridge 의 번호)가 연 시작의 작업을 그 대화가 열었다. 결과를 받은 것으로 적어 다시 깨우지 않는다. aic bridge 는 결과를 미리 보기만
   * 하고 가져가지 않기 때문이다(turn-taking.md 5절).
   */
  reached(participant: ParticipantId, chat: string, documentId: string): void {
    for (const r of this.records) if (r.openedBy === participant && r.opener?.chat === chat && r.document === documentId) r.delivered = true;
  }

  /** 그 대화가 연 시작이 기다리거나, 그 결과를 아직 받지 않았는가. 다시 연 대화의 bridge 가 결과를 기다린다. */
  pending(chat: string): boolean {
    const r = [...this.records].reverse().find((x) => x.opener?.chat === chat);
    return r !== undefined && !r.delivered;
  }

  /** 그 참여자가 연 것 가운데 가장 나중 것(열려 있거나 닫힌 것). list_documents 가 싣는다. mine 은 outcomeFor 와 같다. */
  latestFor(participant: ParticipantId, mine?: StartMine): StartView | null {
    const r = this.lastOf(participant, mine);
    return r ? this.view(r) : null;
  }

  /** 그 참여자가 열어 둔 것이 있는가. aic watch 가 작업을 고르지 못해도 결과를 기다린다. mine 은 outcomeFor 와 같다. */
  waitingFor(participant: ParticipantId, mine?: StartMine): StartView | null {
    const r = this.records.find((x) => x.openedBy === participant && x.status === 'waiting' && (!mine || mine(x.opener)));
    return r ? this.view(r) : null;
  }

  /**
   * 그 작업을 만들었거나 이어서 하게 한 시작 가운데 가장 나중 것을 누가 열었는가(rawdev 2026-12-09). 아직 작업이 없는 watch 가 사람의 화면에서
   * 작업을 고를 때, 다른 AI 대화가 create_document 로 연 작업을 건너뛴다. 그런 시작이 없으면(사람이 바로 만든 작업, 코어를 다시 켠 뒤) null 이다.
   */
  openerOf(documentId: string): { participant: ParticipantId; kind: 'human' | 'ai'; opener: StartOpener | null } | null {
    const r = [...this.records].reverse().find((x) => x.document === documentId);
    return r ? { participant: r.openedBy, kind: r.openedByKind, opener: r.opener } : null;
  }

  private lastOf(participant: ParticipantId, mine?: StartMine): StartRecord | undefined {
    return [...this.records].reverse().find((x) => x.openedBy === participant && (!mine || mine(x.opener)));
  }
}
