// 여러 저장소를 함께 여는 층(032 2.4절 3번). 저장 인터페이스(Storage)를 그대로 구현해 엔진과 읽기는 저장소가 여럿인지 모른다.
// 작업 id 마다 어느 저장소에 있는지 알고 transaction(documentId) 을 그 저장소로 보낸다. 기본 저장소가 아닌 저장소의 작업은 코어 밖(화면 API,
// MCP, 주소)에 저장소 앞 글자를 붙인 id(<앞 글자>~doc-1)로 보이고, 저장소 안에는 원래 id 그대로 둔다. 접속 키의 해시는 기본 저장소에만
// 두고, 참여자는 모든 저장소에 넣는다(4번). 열지 못한 저장소는 건너뛰고 그 까닭을 지닌다(1번).
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Readable } from 'node:stream';
import type { DocTx, DocumentRow, ParticipantRow, Storage, StoragePluginRow, TableAppend, TableBatch, TableSet, TransactionOptions } from './store.ts';
import { compareVersions } from '../../../manifest/src/index.ts';

/**
 * 기본 저장소의 이름. 사람이 등록하는 저장소는 이 이름도 옛 이름도 쓰지 못한다. 새 코어부터 영어로 쓰고(999 4.2절, rawdev 2026-11-30), 옛 이름
 * "기본" 으로 찾아도 기본 저장소가 나온다(slot). 옛 목록에 사람이 붙인 "Default" 가 있으면 기본 저장소는 옛 이름을 그대로 쓴다(defaultStorageName).
 */
export const DEFAULT_STORAGE = 'Default';
/** 옛 코어의 기본 저장소 이름. */
export const LEGACY_DEFAULT_STORAGE = '기본';

/** 기본 저장소의 이름이거나 옛 이름인가. */
export function isDefaultStorageName(name: string): boolean {
  return name === DEFAULT_STORAGE || name === LEGACY_DEFAULT_STORAGE;
}

/** 기본 저장소에 붙일 이름. 사람이 등록한 저장소가 이미 "Default" 를 쓰면(옛 코어에서는 쓸 수 있었다) 옛 이름을 쓴다. */
export function defaultStorageName(registered: readonly string[]): string {
  return registered.includes(DEFAULT_STORAGE) ? LEGACY_DEFAULT_STORAGE : DEFAULT_STORAGE;
}

/** 앞 글자와 원래 id 를 잇는 글자. 주소에 그대로 쓸 수 있다(encodeURIComponent 가 바꾸지 않는다). */
export const PREFIX_MARK = '~';

/** 앞 글자의 모양. 영어 소문자로 시작하고 영어 소문자와 숫자만 쓴다. */
export const PREFIX_PATTERN = /^[a-z][a-z0-9]{0,15}$/;

const OUTER_ID = /^([a-z][a-z0-9]{0,15})~(.+)$/s;

/** 기본 저장소가 아닌 저장소의 작업 id(앞 글자가 붙은 모양)인가. */
export function hasStoragePrefix(documentId: string): boolean {
  return OUTER_ID.test(documentId);
}

/** 저장소의 종류. MySQL 과 SQL Server 는 로그인과 데이터베이스 고르기로 더한다(032 45절). */
export type StorageKind = 'sqlite' | 'postgres' | 'mysql' | 'mssql';

/** 저장소 하나. storage 가 null 이면 열지 못한 저장소이고 error 에 까닭이 있다. */
export interface StorageSlot {
  name: string;
  kind: StorageKind;
  /** 코어 밖 id 의 앞 글자. 기본 저장소는 빈 글이다. */
  prefix: string;
  /** 사람과 AI 에게 보이는 곳. SQLite 는 폴더의 마지막 이름이고 PostgreSQL 은 비어 있다. 전체 경로와 접속 주소는 넣지 않는다. */
  place: string;
  storage: Storage | null;
  error: string | null;
  /** 열지 못한 까닭의 이름(storages.ts 의 StorageView.errorReason). */
  errorReason?: string | null;
}

/** 열지 못했거나 목록에 없는 저장소의 작업을 찾았다. 화면과 AI 에게는 TARGET_NOT_FOUND 로 간다. */
export class StorageUnavailableError extends Error {
  readonly code = 'TARGET_NOT_FOUND' as const;
}

/**
 * 다른 저장소의 저장 작업. 작업 id 만 코어 밖의 id 로 보이고, 나머지는 그 저장소의 저장 작업 그대로다. 보관 작업의 원래 작업(archiveOf, 032 43.3절)은
 * 넣을 때 그 저장소에 적을 모양으로, 읽을 때 코어 밖의 id 로 바꾼다(RoutedStorage 의 storedArchiveRef, outerArchiveRef).
 */
function outerTx(tx: DocTx, outer: string, archive: { stored: (outer: string) => string; outer: (stored: string) => string }): DocTx {
  return new Proxy(tx, {
    get(target, prop) {
      if (prop === 'documentId') return outer;
      if (prop === 'insertDocument') {
        return (title: string, createdAt: string, opts?: { archiveOf?: string }) =>
          target.insertDocument(title, createdAt, opts?.archiveOf ? { ...opts, archiveOf: archive.stored(opts.archiveOf) } : opts);
      }
      if (prop === 'document') {
        return async () => {
          const d = await target.document();
          return d?.archiveOf ? { ...d, archiveOf: archive.outer(d.archiveOf) } : d;
        };
      }
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/**
 * 저장소마다의 플러그인 목록을 합친다. 플러그인마다 가장 높은 버전의 줄이고, 같은 버전이면 처음 곳이 적힌 저장소의 줄이다. 플러그인 id 차례다.
 * RoutedStorage.storagePlugins 와 켤 때 작업에 남은 화면이 쓰는 줄만 합치는 것(start.ts)이 함께 쓴다.
 */
export function highestPlugins(lists: StoragePluginRow[][]): StoragePluginRow[] {
  const best = new Map<string, StoragePluginRow>();
  for (const plugins of lists) {
    for (const p of plugins) {
      const have = best.get(p.plugin);
      if (!have || compareVersions(p.version, have.version) > 0) best.set(p.plugin, p);
      else if (p.version === have.version && !have.place && p.place) best.set(p.plugin, p);
    }
  }
  return [...best.values()].sort((a, b) => (a.plugin < b.plugin ? -1 : a.plugin > b.plugin ? 1 : 0)).map((p) => ({ plugin: p.plugin, version: p.version, ...(p.place ? { place: p.place } : {}) }));
}

export class RoutedStorage implements Storage {
  private readonly slots: StorageSlot[] = [];
  // 저장 작업 안에서 이 층을 다시 부르면 다른 저장소라도 거절한다. 저장 구현마다의 약속(032 2.2절)을 저장소 사이에서도 지킨다.
  private readonly inside = new AsyncLocalStorage<{ active: boolean }>();

  /** main 은 기본 저장소다. 열린 저장소여야 한다. */
  constructor(readonly main: StorageSlot & { storage: Storage }) {
    this.slots.push(main);
  }

  /** 저장소 하나만 있는 층. 저장소를 따로 고르지 않는 코어(시험)에서 선택창이 기본 저장소 하나를 보이게 한다. */
  static single(storage: Storage, kind: StorageSlot['kind'] = 'sqlite'): RoutedStorage {
    return new RoutedStorage({ name: DEFAULT_STORAGE, kind, prefix: '', place: '', storage, error: null });
  }

  /** 기본 저장소가 먼저이고 나머지는 등록한 차례다. */
  list(): StorageSlot[] {
    return [...this.slots];
  }

  /** 이름의 저장소. 같은 이름이 없고 기본 저장소의 이름이나 옛 이름("기본")이면 기본 저장소다. 옛 화면과 명령이 보낸 이름도 받는다. */
  slot(name: string): StorageSlot | undefined {
    return this.slots.find((s) => s.name === name) ?? (isDefaultStorageName(name) && isDefaultStorageName(this.main.name) ? this.main : undefined);
  }

  /** 저장소를 더한다. 이름과 앞 글자가 겹치면 던진다. 열린 저장소면 기본 저장소의 참여자를 넣는다(032 2.4절 4번). */
  async add(slot: StorageSlot): Promise<void> {
    // 옛 이름으로 찾기(slot)는 보지 않는다. 옛 목록의 "Default" 는 기본 저장소가 옛 이름일 때 그대로 더한다
    if (this.slots.some((s) => s.name === slot.name)) throw new Error(`Storage name ${slot.name} already exists`);
    if (!PREFIX_PATTERN.test(slot.prefix) || this.slots.some((s) => s.prefix === slot.prefix)) throw new Error(`Storage prefix ${slot.prefix} cannot be used`);
    if (slot.storage) await slot.storage.ensureParticipants(await this.main.storage.participants());
    this.slots.push(slot);
  }

  /** 열린 저장소로 바꾼다(접속 주소를 바꾸거나 다시 열 때). 앞의 저장소는 부르는 쪽이 닫는다. */
  async replace(name: string, storage: Storage): Promise<Storage | null> {
    const slot = this.slot(name);
    if (!slot || slot === this.main) throw new Error(`Storage ${name} cannot be changed`);
    await storage.ensureParticipants(await this.main.storage.participants());
    const before = slot.storage;
    slot.storage = storage;
    slot.error = null;
    slot.errorReason = null;
    return before;
  }

  /** 목록에서 뺀다. 저장소는 부르는 쪽이 닫는다. 기본 저장소는 빼지 않는다. */
  remove(name: string): StorageSlot {
    const i = this.slots.findIndex((s) => s.name === name);
    if (i <= 0) throw new Error(i === 0 ? 'The default storage is not removed from the list' : `Storage ${name} does not exist`);
    return this.slots.splice(i, 1)[0];
  }

  /** 코어 밖 id 에서 저장소와 그 안의 id 를 찾는다. 앞 글자가 없으면 기본 저장소다. */
  route(documentId: string): { slot: StorageSlot; inner: string } {
    const m = OUTER_ID.exec(documentId);
    if (!m) return { slot: this.main, inner: documentId };
    const slot = this.slots.find((s) => s.prefix === m[1]);
    if (!slot) throw new StorageUnavailableError(`The storage of work ${documentId} (prefix ${m[1]}) is not in the list`);
    if (!slot.storage) throw new StorageUnavailableError(`Could not open storage ${slot.name} of work ${documentId}: ${slot.error ?? 'reason unknown'}`);
    return { slot, inner: m[2] };
  }

  /** 그 저장소 안의 id 를 코어 밖 id 로. */
  outerId(slot: StorageSlot, inner: string): string {
    return slot.prefix ? `${slot.prefix}${PREFIX_MARK}${inner}` : inner;
  }

  /**
   * 보관 작업의 원래 작업(코어 밖 id)을 보관 작업이 있는 저장소 slot 에 적을 모양으로(032 43.3절). 같은 저장소면 그 안의 id 라 저장소를 통째로
   * 옮기거나 내보내도 맞다. 다른 저장소면 그 저장소의 앞 글자를 붙인 id 이고, 기본 저장소는 앞 글자가 없으므로 ~ 를 앞에 붙인다.
   */
  storedArchiveRef(slot: StorageSlot, outer: string): string {
    const { slot: at, inner } = this.route(outer);
    if (at === slot) return inner;
    return at.prefix ? outer : `${PREFIX_MARK}${inner}`;
  }

  /** storedArchiveRef 의 반대. 저장소 slot 에 적힌 원래 작업을 코어 밖 id 로. */
  outerArchiveRef(slot: StorageSlot, stored: string): string {
    if (stored.startsWith(PREFIX_MARK)) return stored.slice(PREFIX_MARK.length);
    if (OUTER_ID.test(stored)) return stored;
    return this.outerId(slot, stored);
  }

  /** 저장소 slot 의 작업 줄을 코어 밖 id 로. 보관 작업의 원래 작업도 바꾼다. */
  private outerRow<T extends DocumentRow>(slot: StorageSlot, d: T): T {
    return { ...d, id: this.outerId(slot, d.id), ...(d.archiveOf ? { archiveOf: this.outerArchiveRef(slot, d.archiveOf) } : {}) };
  }

  /** 그 저장소에 새로 만들 작업의 코어 밖 id. 자동으로 고른 id 가 이미 있으면 엔진이 다음 attempt 로 다시 부른다. */
  async newDocumentId(name: string, attempt: number): Promise<string> {
    const slot = this.slot(name);
    if (!slot?.storage) throw new StorageUnavailableError(`Storage ${name} cannot be used`);
    const count = await this.guard(() => slot.storage!.documentCount());
    return this.outerId(slot, `doc-${count + 1 + attempt}`);
  }

  /** 저장소 하나의 작업 목록(코어 밖 id)과 작업마다 마지막 변경 시각. 선택창이 쓴다(032 2.4절 6번). */
  async documentsIn(name: string): Promise<Array<DocumentRow & { changedAt: string | null }>> {
    const slot = this.slot(name);
    if (!slot?.storage) throw new StorageUnavailableError(`Storage ${name} cannot be used`);
    const s = slot.storage;
    return this.guard(async () => {
      const changed = await s.lastChangedAt();
      return (await s.listDocuments()).map((d) => ({ ...this.outerRow(slot, d), storage: slot.name, changedAt: changed[d.id] ?? null }));
    });
  }

  /**
   * 저장소 하나의 휴지통의 작업과 영구 삭제한 작업(코어 밖 id). 작업 열기 목록 아래의 휴지통 칸과 메모리의 휴지통(trash/marks.ts)이 쓴다. 영구 삭제한
   * 줄에는 purgedAt 이 있다.
   */
  async removedIn(name: string): Promise<DocumentRow[]> {
    const slot = this.slot(name);
    if (!slot?.storage) throw new StorageUnavailableError(`Storage ${name} cannot be used`);
    const s = slot.storage;
    return this.guard(async () => (await s.removedDocuments()).map((d) => ({ ...this.outerRow(slot, d), storage: slot.name })));
  }

  /** 저장소마다 그 저장소의 플러그인 목록. 열린 저장소만이다(032 2.4절 10번). */
  async pluginsBySlot(): Promise<Array<{ slot: StorageSlot; plugins: StoragePluginRow[] }>> {
    const out: Array<{ slot: StorageSlot; plugins: StoragePluginRow[] }> = [];
    for (const slot of this.open()) out.push({ slot, plugins: await this.guard(() => slot.storage.storagePlugins()) });
    return out;
  }

  private open(): Array<StorageSlot & { storage: Storage }> {
    return this.slots.filter((s): s is StorageSlot & { storage: Storage } => s.storage !== null);
  }

  /** 저장 작업 안에서 다시 부르면 바로 거절한다. */
  private guard<T>(job: () => Promise<T>): Promise<T> {
    if (this.inside.getStore()?.active) return Promise.reject(new Error('Inside a storage transaction, do not call Storage again. Use the methods of tx'));
    // 저장소를 찾지 못한 것(route)도 던지지 않고 거절로 돌려준다
    try {
      return job();
    } catch (e) {
      return Promise.reject(e);
    }
  }

  transaction<T>(documentId: string, work: (tx: DocTx) => Promise<T>, options?: TransactionOptions): Promise<T> {
    return this.guard(() => {
      const { slot, inner } = this.route(documentId);
      const mark = { active: true };
      return this.inside.run(mark, async () => {
        try {
          // 기본 저장소의 작업은 id 를 바꾸지 않는다. 그 작업에 적힌 원래 작업도 코어 밖 id 와 같은 모양이다(storedArchiveRef)
          const archive = { stored: (outer: string) => this.storedArchiveRef(slot, outer), outer: (stored: string) => this.outerArchiveRef(slot, stored) };
          return await slot.storage!.transaction(inner, (tx) => work(inner === documentId ? tx : outerTx(tx, documentId, archive)), options);
        } finally {
          mark.active = false;
        }
      });
    });
  }

  /** 모든 열린 저장소의 작업. id 는 코어 밖 id 이고 만든 차례다. */
  listDocuments(): Promise<DocumentRow[]> {
    return this.guard(async () => {
      const all: DocumentRow[] = [];
      for (const slot of this.open()) for (const d of await slot.storage.listDocuments()) all.push({ ...this.outerRow(slot, d), storage: slot.name });
      // 만든 시각이 같으면 저장소 차례 그대로다(sort 는 흔들리지 않는다)
      return all.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    });
  }

  /** 모든 열린 저장소의 휴지통. id 는 코어 밖 id 이고 휴지통으로 옮긴 차례다. */
  trashedDocuments(): Promise<DocumentRow[]> {
    return this.guard(async () => {
      const all: DocumentRow[] = [];
      for (const slot of this.open()) for (const d of await slot.storage.trashedDocuments()) all.push({ ...this.outerRow(slot, d), storage: slot.name });
      const at = (d: DocumentRow) => d.deletedAt ?? '';
      return all.sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0));
    });
  }

  /** 모든 열린 저장소의 휴지통의 작업과 영구 삭제한 작업. id 는 코어 밖 id 이고 휴지통으로 옮긴 차례다. */
  removedDocuments(): Promise<DocumentRow[]> {
    return this.guard(async () => {
      const all: DocumentRow[] = [];
      for (const slot of this.open()) for (const d of await slot.storage.removedDocuments()) all.push({ ...this.outerRow(slot, d), storage: slot.name });
      const at = (d: DocumentRow) => d.deletedAt ?? '';
      return all.sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0));
    });
  }

  documentCount(): Promise<number> {
    return this.guard(async () => {
      let n = 0;
      for (const slot of this.open()) n += await slot.storage.documentCount();
      return n;
    });
  }

  /**
   * 참여자는 모든 저장소에 넣는다. 작업 안에서 참여자를 읽기 때문이다(032 2.4절 4번). 돌려주는 것은 기본 저장소에 새로 넣은 것이다. 다른
   * 저장소에 넣지 못하면 건너뛴다. 그 저장소를 다시 열거나 다시 더할 때 넣는다.
   */
  ensureParticipants(rows: ParticipantRow[]): Promise<ParticipantRow[]> {
    return this.guard(async () => {
      const added = await this.main.storage.ensureParticipants(rows);
      for (const slot of this.open()) {
        if (slot === this.main) continue;
        await slot.storage.ensureParticipants(rows).catch(() => undefined);
      }
      return added;
    });
  }

  // 참여자 읽기와 접속 키의 해시는 기본 저장소의 것이다(032 2.4절 4번).
  participants(): Promise<ParticipantRow[]> {
    return this.guard(() => this.main.storage.participants());
  }

  participant(id: string): Promise<ParticipantRow | null> {
    return this.guard(() => this.main.storage.participant(id));
  }

  insertKey(hash: string, participant: string, createdAt: string): Promise<void> {
    return this.guard(() => this.main.storage.insertKey(hash, participant, createdAt));
  }

  findKey(hash: string): Promise<{ participant: string; revokedAt: string | null } | null> {
    return this.guard(() => this.main.storage.findKey(hash));
  }

  revokeKey(hash: string, at: string): Promise<void> {
    return this.guard(() => this.main.storage.revokeKey(hash, at));
  }

  revokeKeysOf(participant: string, at: string): Promise<number> {
    return this.guard(() => this.main.storage.revokeKeysOf(participant, at));
  }

  keyedParticipants(): Promise<string[]> {
    return this.guard(() => this.main.storage.keyedParticipants());
  }

  /** 열린 모든 저장소의 작업마다 들어올 수 있는 원격 참여자(cursor.md 13절 10번). 작업 id 는 코어 밖 id 이고 저장소 차례다. */
  workAccessRows(): Promise<Array<{ document: string; participant: string }>> {
    return this.guard(async () => {
      const out: Array<{ document: string; participant: string }> = [];
      for (const slot of this.open()) for (const r of await slot.storage.workAccessRows()) out.push({ document: this.outerId(slot, r.document), participant: r.participant });
      return out;
    });
  }

  /**
   * 열린 모든 저장소의 참여자(032 47절). 원격 참여자의 id 를 고를 때 어느 저장소에서도 쓰지 않은 번호를 고르려고 읽는다. 다른 코어에서 가져온
   * 작업의 참여자는 그 저장소에만 있을 수 있다. 같은 id 는 기본 저장소의 줄이 먼저다.
   */
  allParticipants(): Promise<ParticipantRow[]> {
    return this.guard(async () => {
      const out = new Map<string, ParticipantRow>();
      for (const slot of this.open()) for (const p of await slot.storage.participants()) if (!out.has(p.id)) out.set(p.id, p);
      return [...out.values()];
    });
  }

  /** 열린 저장소 전체에서 플러그인마다 가장 높은 버전. 받은 곳은 그 버전에 처음 곳이 적힌 저장소의 것이다. */
  storagePlugins(): Promise<StoragePluginRow[]> {
    return this.guard(async () => highestPlugins((await this.pluginsBySlot()).map((x) => x.plugins)));
  }

  /** 열린 저장소 전체에서 작업에 남은 화면이 쓰는 플러그인 id(id 차례). */
  screenPlugins(): Promise<string[]> {
    return this.guard(async () => {
      const ids = new Set<string>();
      for (const slot of this.open()) for (const id of await slot.storage.screenPlugins()) ids.add(id);
      return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    });
  }

  lastChangedAt(): Promise<Record<string, string>> {
    return this.guard(async () => {
      const out: Record<string, string> = {};
      for (const slot of this.open()) for (const [id, at] of Object.entries(await slot.storage.lastChangedAt())) out[this.outerId(slot, id)] = at;
      return out;
    });
  }

  /** 모든 저장소를 닫는다. 하나가 실패해도 나머지를 닫고 첫 오류를 던진다. */
  close(): Promise<void> {
    return this.guard(async () => {
      let first: unknown = null;
      for (const slot of this.open()) {
        try {
          await slot.storage.close();
        } catch (e) {
          first ??= e;
        }
      }
      if (first) throw first;
    });
  }

  // 저장소를 통째로 옮기는 일은 저장소 하나씩 한다(aic copy-db). 이 층에서는 기본 저장소의 것이다.
  schemaVersion(): Promise<number> {
    return this.guard(() => this.main.storage.schemaVersion());
  }

  tables(): Promise<Array<{ name: string; columns: string[] }>> {
    return this.guard(() => this.main.storage.tables());
  }

  tableRowCounts(): Promise<Array<{ table: string; rows: number }>> {
    return this.guard(() => this.main.storage.tableRowCounts());
  }

  exportTables(each: (batch: TableBatch) => Promise<void>): Promise<void> {
    return this.guard(() => this.main.storage.exportTables(each));
  }

  importTables(fill: (target: TableSet) => Promise<void>): Promise<void> {
    return this.guard(() => this.main.storage.importTables(fill));
  }

  // 전체 가져오기는 저장소를 골라 그 저장소에 한다(transfer.ts). 이 층에서는 기본 저장소의 것이다.
  appendTables<T>(work: (target: TableAppend) => Promise<T>): Promise<T> {
    return this.guard(() => this.main.storage.appendTables(work));
  }

  // 큰 파일의 원본은 그 작업이 있는 저장소의 것이다. 작업 id 로 저장소를 고르고 그 안의 id 로 부른다
  putLargeFile(work: string, digest: string, mediaType: string, file: string): Promise<void> {
    return this.guard(() => {
      const { slot, inner } = this.route(work);
      return slot.storage!.putLargeFile(inner, digest, mediaType, file);
    });
  }

  readLargeFile(work: string, digest: string): Promise<{ bytes: number; stream: Readable } | null> {
    return this.guard(() => {
      const { slot, inner } = this.route(work);
      return slot.storage!.readLargeFile(inner, digest);
    });
  }

  hasLargeFile(work: string, digest: string): Promise<boolean> {
    return this.guard(() => {
      const { slot, inner } = this.route(work);
      return slot.storage!.hasLargeFile(inner, digest);
    });
  }

  deleteLargeFile(work: string, digest: string): Promise<boolean> {
    return this.guard(() => {
      const { slot, inner } = this.route(work);
      return slot.storage!.deleteLargeFile(inner, digest);
    });
  }

  /** 이 층에서는 기본 저장소의 것이다(저장소 옮기기와 같다). */
  largeFileStats(): Promise<{ files: number; bytes: number }> {
    return this.guard(() => this.main.storage.largeFileStats());
  }

  /** 이 층에서는 기본 저장소의 것이다(저장소 옮기기와 같다). */
  largeFileRows(): Promise<Array<{ digest: string; mediaType: string; bytes: number }>> {
    return this.guard(() => this.main.storage.largeFileRows());
  }
}
