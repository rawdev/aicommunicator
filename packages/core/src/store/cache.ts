// 코어 캐시(032 2.5절, 설계의 까닭은 docs/ko/history/draft_core_cache.md). 작업마다 COMMIT 된 상태의 일부(공통 records, overlays, 갈래, revision 요약,
// 참조 색인, 변경의 짧은 모양, 작업이 있는지, revisions, changes, merges 표만 읽는 문장의 결과)와 참여자를 저장소(Storage) 하나의 프로세스 메모리에 둔다. 원격 DB 에서는 요청의 시간을 문장 수가
// 정하는데, 메모함과 화면 읽기가 요청마다 공통 records 전체와 참조 색인을 다시 받았기 때문이다.
// - 버전 표시는 그 작업의 마지막 revision(id, 차례, 만든 때)이다. 캐시하는 표는 revision 을 넣는 저장 작업에서만 바뀐다(draft 3.2절).
// - 저장 작업은 시작 묶음에서 읽은 버전 표시가 캐시와 같을 때만 캐시를 쓴다. 캐시가 뒤처졌으면 쌓이기만 하는 표의 새 줄로 따라잡고, 너무 뒤처졌거나
//   맞지 않으면 버리고 새로 읽는다.
// - 저장 작업의 쓰기는 그 저장 작업의 사본(SqlDocTx)에만 반영하고, COMMIT 이 성공한 뒤에만 새 버전 표시의 캐시로 넣는다. 일이 던지거나 COMMIT 이
//   실패하거나 됐는지 모르면 넣지 않는다. 다음 저장 작업의 버전 확인이 맞는 상태를 지킨다.
// 캐시의 보관, 따라잡기, 버리기는 이 파일에 있고, 메서드마다 캐시를 먼저 보는 것은 sql.ts 의 SqlDocTx 다.
import type { RevisionId } from '@aic/protocol';
import { COMMON, type BranchRow, type ParticipantRow, type RevisionInfo, type Storage } from './store.ts';
import { sortedIndex, type Row, type SqlConn } from './sql.ts';

/** 작업의 마지막 revision. 작업에 revision 이 없으면 버전 표시는 null 이다. */
export interface VersionMark {
  id: RevisionId;
  seq: number;
  /** 만든 때. 코어가 켜진 채 DB 를 다른 사본으로 바꾸면 같은 id 의 다른 revision 일 수 있어 함께 견준다. */
  at: string;
}

export function sameMark(a: VersionMark | null, b: VersionMark | null): boolean {
  return a === null || b === null ? a === b : a.id === b.id && a.seq === b.seq && a.at === b.at;
}

export interface CacheOptions {
  /** 캐시가 쥐는 글의 한도(바이트). 넘으면 가장 오래 쓰지 않은 작업의 캐시부터 통째로 버린다. 기본 64MB(rawdev 2026-11-18). */
  maxBytes?: number;
  /** 따라잡을 새 revision 의 한도. 이보다 많이 뒤처졌으면 따라잡지 않고 버린 뒤 새로 읽는다. 기본 200. */
  catchUpRevisions?: number;
  /** 메모리에서 답한 메서드마다 DB 에서도 읽어 견주고 다르면 던진다. 시험에서만 쓴다. 환경 변수 AIC_CACHE_CHECK=1 과 같다. */
  check?: boolean;
}

export const CACHE_MAX_BYTES = 64 * 1024 * 1024;
export const CATCH_UP_REVISIONS = 200;

/**
 * 작업 하나의 캐시. 모두 mark 의 COMMIT 된 상태이고 모르는 것은 null(overlays 는 없는 참여자)이다. 넣은 뒤에는 고치지 않는다. 저장 작업은 받은
 * 배열과 맵을 고치기 전에 베끼고, COMMIT 뒤에 새 객체로 바꿔 넣는다. 줄은 DB 가 돌려주는 글 그대로이고 읽을 때마다 새 객체로 바꾸므로, 부르는 쪽이
 * 받은 객체를 고쳐도 캐시는 바뀌지 않는다.
 */
export interface CacheEntry {
  mark: VersionMark | null;
  /** 작업의 줄이 있다. 작업은 지우지 않으므로 있음만 둔다. */
  exists: boolean;
  /** 공통 records(SELECT * 의 줄). id 의 바이트 차례다. */
  records: Row[] | null;
  /** 갈래. participant 의 바이트 차례다. */
  branches: ReadonlyMap<string, BranchRow> | null;
  /** 참여자마다의 overlay(SELECT * 의 줄). id 의 바이트 차례다. */
  overlays: ReadonlyMap<string, Row[]>;
  /** 모든 revision 의 요약. */
  infos: ReadonlyMap<RevisionId, RevisionInfo> | null;
  /** 참조 색인 전체(revision, record, target, kind, extractor_version, soft). 넣은 차례다. */
  refs: Row[] | null;
  /** 변경의 짧은 모양(revision, record, idx, type, source_revision) 전체. 넣은 차례다. */
  changes: Row[] | null;
  /**
   * 버전 표시가 정하는 읽기(revisions, changes, merges 표만 읽는 문장)의 결과. 열쇠는 SqlDocTx.byMark 가 정한다. 이 표들은 쌓이기만 하고
   * revision 을 넣는 저장 작업에서만 바뀌므로 mark 의 상태에서 같은 문장은 같은 줄이다. 따라잡으면 비운다.
   */
  markRows: ReadonlyMap<string, Row[]>;
}

/** markRows 에 두는 결과 하나의 한도(대략의 바이트). 공통 history 전체의 변경 같은 큰 결과는 두지 않는다. */
export const MARK_ROWS_ONE_MAX_BYTES = 512 * 1024;
/** 작업 하나의 markRows 전체의 한도. 넘으면 더 두지 않는다. */
export const MARK_ROWS_MAX_BYTES = 4 * 1024 * 1024;

/** 저장 작업이 시작할 때 받는 것. fill 이 false 면 그 저장 작업은 캐시를 쓰지도 채우지도 않는다. */
export interface CacheStart {
  entry: CacheEntry | null;
  fill: boolean;
}

/** 줄 하나의 대략의 메모리. 글은 글자마다 2바이트(자바스크립트의 문자열), 그 밖의 값은 8바이트, 줄마다 48바이트를 더한다. */
const ROW_OVERHEAD = 48;
const measured = new WeakMap<object, number>();

function rowBytes(r: Row): number {
  let n = ROW_OVERHEAD;
  for (const k in r) {
    const v = r[k];
    n += typeof v === 'string' ? v.length * 2 : 8;
  }
  return n;
}

/** 배열은 넣은 뒤 고치지 않으므로 배열마다 한 번만 잰다. */
export function listBytes(rows: readonly Row[] | null): number {
  if (!rows) return 0;
  let n = measured.get(rows);
  if (n === undefined) {
    n = 0;
    for (const r of rows) n += rowBytes(r);
    measured.set(rows, n);
  }
  return n;
}

/** markRows 전체의 대략의 크기. */
export function markRowsBytes(rows: ReadonlyMap<string, Row[]>): number {
  let n = 0;
  for (const list of rows.values()) n += listBytes(list);
  return n;
}

export function entryBytes(e: CacheEntry): number {
  let n = listBytes(e.records) + listBytes(e.refs) + listBytes(e.changes) + markRowsBytes(e.markRows);
  for (const rows of e.overlays.values()) n += listBytes(rows);
  for (const i of e.infos?.values() ?? []) n += rowBytes(i as unknown as Row);
  for (const b of e.branches?.values() ?? []) n += rowBytes(b as unknown as Row);
  return n;
}

const markOfRow = (r: Row): VersionMark => ({ id: r.id as string, seq: Number(r.seq), at: r.created_at as string });

const NEW_REVISIONS = 'SELECT id, seq, branch, kind, participant, created_at FROM revisions WHERE document = ? AND seq >= ? ORDER BY seq LIMIT ?';
// 공통 revision 의 변경만 after 를 받는다. records 에 얹을 것이고, 참여자 revision 의 after(AI 의 조작 전체가 들 수 있다)는 쓰지 않는다
const NEW_CHANGES = `SELECT c.revision, c.idx, c.record, c.type, c.owner, c.source_revision, CASE WHEN r.branch = ? THEN c.after END AS after
  FROM changes c JOIN revisions r ON r.document = c.document AND r.id = c.revision
  WHERE c.document = ? AND r.seq > ? AND r.seq <= ? ORDER BY c.rowid`;
const NEW_REFS = `SELECT ri.revision, ri.record, ri.target, ri.kind, ri.extractor_version, ri.soft
  FROM ref_index ri JOIN revisions r ON r.document = ri.document AND r.id = ri.revision
  WHERE ri.document = ? AND r.seq > ? AND r.seq <= ? ORDER BY ri.rowid`;

/**
 * 캐시가 뒤처졌을 때 쌓이기만 하는 표(revisions, changes, ref_index)의 새 줄만 읽어 mark 까지 따라잡는다(draft 3.5절). 문장은 셋까지다. 공통
 * revision 의 변경을 차례대로 records 에 얹는다(History.appendCommonRevision 이 쓰는 줄과 같다. 변경의 after 글과 records 의 content 글은
 * 같은 객체의 JSON.stringify 다). overlay 와 갈래는 버리고 쓸 때 다시 읽는다. 저장 작업의 잠금 안이거나 읽기 전용 저장 작업의 한 시점 안에서
 * 부르므로 mark 의 상태 그대로다. 캐시의 마지막 revision 이 DB 에 그대로 있지 않거나, 새 revision 이 한도보다 많거나, 마지막이 mark 가
 * 아니면 null 이다(부르는 쪽이 버리고 새로 읽는다).
 */
export async function catchUp(c: SqlConn, documentId: string, cur: CacheEntry, mark: VersionMark, limit: number): Promise<CacheEntry | null> {
  const from = cur.mark;
  if (!from) return null;
  const revs = await c.all(NEW_REVISIONS, documentId, from.seq, limit + 2);
  if (revs.length < 2 || revs.length > limit + 1) return null;
  if (!sameMark(markOfRow(revs[0]), from) || !sameMark(markOfRow(revs[revs.length - 1]), mark)) return null;
  const fresh = revs.slice(1);
  const changes = cur.records || cur.changes ? await c.all(NEW_CHANGES, COMMON, documentId, from.seq, mark.seq) : [];
  const refs = cur.refs ? await c.all(NEW_REFS, documentId, from.seq, mark.seq) : [];

  let infos: Map<RevisionId, RevisionInfo> | null = null;
  if (cur.infos) {
    infos = new Map(cur.infos);
    for (const r of fresh) {
      infos.set(r.id as string, { id: r.id as string, seq: Number(r.seq), branch: r.branch as string, kind: r.kind as RevisionInfo['kind'], participant: (r.participant as string | null) ?? null });
    }
  }
  let records: Row[] | null = null;
  if (cur.records) {
    records = cur.records.slice();
    const byRevision = new Map<string, Row[]>();
    for (const ch of changes) {
      const list = byRevision.get(ch.revision as string);
      if (list) list.push(ch);
      else byRevision.set(ch.revision as string, [ch]);
    }
    for (const r of fresh) {
      if (r.branch !== COMMON) continue;
      for (const ch of (byRevision.get(r.id as string) ?? []).sort((a, b) => Number(a.idx) - Number(b.idx))) {
        const id = ch.record as string;
        const at = sortedIndex(records, id);
        if (ch.after === null || ch.after === undefined) {
          if (records[at]?.id === id) records.splice(at, 1);
          continue;
        }
        const row: Row = { document: documentId, id, type: ch.type, owner: (ch.owner as string | null) ?? null, content: ch.after, rev: r.id };
        if (records[at]?.id === id) records[at] = row;
        else records.splice(at, 0, row);
      }
    }
  }
  return {
    mark,
    exists: cur.exists,
    records,
    branches: null,
    overlays: new Map(),
    infos,
    refs: cur.refs ? [...cur.refs, ...refs] : null,
    changes: cur.changes
      ? [...cur.changes, ...changes.map((ch) => ({ revision: ch.revision, record: ch.record, idx: ch.idx, type: ch.type, source_revision: ch.source_revision ?? null }))]
      : null,
    // 새 revision 이 들어 같은 문장의 결과가 달라졌을 수 있으므로 버전 표시가 정하는 읽기는 비운다
    markRows: new Map(),
  };
}

/**
 * 저장소 하나의 캐시. 작업마다 한 줄(CacheEntry)이고, Map 의 차례가 마지막으로 쓴 차례다(가장 오래 쓰지 않은 것이 앞). 저장소를 다시 열거나
 * 바꾸면 새 저장소는 빈 캐시로 시작한다.
 */
export class StorageCache {
  readonly maxBytes: number;
  readonly catchUpRevisions: number;
  readonly check: boolean;
  /** 시험과 측정이 읽는 수. */
  readonly stats = { hits: 0, misses: 0, catchUps: 0, reloads: 0, installs: 0, evictions: 0 };
  /** 참여자. 넣기만 하고 바꾸지 않는 표라 찾은 것은 버전 표시와 상관없이 맞다. 없는 참여자는 두지 않는다(다른 프로세스가 넣을 수 있다). */
  readonly participants = new Map<string, ParticipantRow>();
  private readonly docs = new Map<string, { entry: CacheEntry; bytes: number }>();
  private total = 0;

  constructor(options: CacheOptions = {}) {
    this.maxBytes = options.maxBytes ?? CACHE_MAX_BYTES;
    this.catchUpRevisions = options.catchUpRevisions ?? CATCH_UP_REVISIONS;
    this.check = options.check ?? false;
  }

  /** 지금 쥔 글의 대략의 크기와 작업 수. */
  size(): { bytes: number; documents: number } {
    return { bytes: this.total, documents: this.docs.size };
  }

  /** 그 작업의 캐시. 마지막으로 쓴 차례는 바꾸지 않는다(시험과 측정이 읽는다). */
  peek(documentId: string): CacheEntry | undefined {
    return this.docs.get(documentId)?.entry;
  }

  /**
   * 저장 작업을 시작할 때 부른다. mark 는 그 저장 작업이 보는 상태의 버전 표시다(draft 3.6절).
   * - 캐시의 버전 표시가 같으면 그 캐시를 준다.
   * - 캐시가 뒤처졌으면(다른 프로세스나 컴퓨터가 썼다) 새 줄만 읽어 따라잡고, 따라잡은 것은 COMMIT 된 상태이므로 바로 넣는다. 따라잡지 못하면
   *   버리고 빈 채로 시작한다.
   * - 읽기 전용 저장 작업이 캐시보다 앞선 시점을 보면 캐시를 쓰지도 채우지도 않는다(같은 프로세스의 쓰기가 그 사이 캐시를 바꿨다).
   * - 그 밖에(같은 차례에 다른 revision, DB 가 뒤로 감) 버리고 빈 채로 시작한다.
   */
  async begin(c: SqlConn, documentId: string, mark: VersionMark | null, readOnly: boolean): Promise<CacheStart> {
    const held = this.docs.get(documentId);
    if (!held) {
      this.stats.misses += 1;
      return { entry: null, fill: true };
    }
    const cur = held.entry;
    if (sameMark(cur.mark, mark)) {
      this.touch(documentId, held);
      this.stats.hits += 1;
      return { entry: cur, fill: true };
    }
    if (cur.mark && mark && cur.mark.seq < mark.seq) {
      const caught = await catchUp(c, documentId, cur, mark, this.catchUpRevisions);
      if (caught) {
        this.stats.catchUps += 1;
        this.store(documentId, caught, true);
        return { entry: caught, fill: true };
      }
      this.stats.reloads += 1;
      this.dropIf(documentId, cur);
      return { entry: null, fill: true };
    }
    if (readOnly && cur.mark && mark && cur.mark.seq > mark.seq) {
      this.stats.misses += 1;
      return { entry: null, fill: false };
    }
    this.stats.reloads += 1;
    this.dropIf(documentId, cur);
    return { entry: null, fill: true };
  }

  /**
   * COMMIT 이 성공한 저장 작업이 아는 것을 넣는다(draft 3.4절). 지금 캐시가 더 새로우면(앞선 시점을 읽은 읽기 전용 저장 작업) 넣지 않는다.
   * 같은 버전 표시이고 그 저장 작업이 캐시하는 표에 쓰지 않았으면, 그 저장 작업이 모르는 것은 지금 캐시의 것을 이어 받는다.
   */
  install(documentId: string, next: CacheEntry, wrote: boolean): void {
    this.stats.installs += 1;
    this.store(documentId, next, !wrote);
  }

  /** 저장 작업이 읽은 참여자를 더한다. */
  noteParticipants(rows: Iterable<ParticipantRow>): void {
    for (const p of rows) if (!this.participants.has(p.id)) this.participants.set(p.id, { id: p.id, kind: p.kind, name: p.name });
  }

  /** 모두 버린다. 저장소 전체를 옮기거나 더한 뒤에 부른다. */
  clear(): void {
    this.docs.clear();
    this.total = 0;
  }

  /** 작업 하나의 캐시를 버린다. 그 작업을 영구 삭제한 저장 작업이 COMMIT 뒤에 부른다(sql.ts 의 SqlDocTx.purgeDocument). */
  drop(documentId: string): void {
    const held = this.docs.get(documentId);
    if (!held) return;
    this.docs.delete(documentId);
    this.total -= held.bytes;
  }

  private store(documentId: string, next: CacheEntry, merge: boolean): void {
    const held = this.docs.get(documentId);
    const cur = held?.entry;
    if (cur?.mark && next.mark && cur.mark.seq > next.mark.seq) return;
    let entry = next;
    if (cur && merge && sameMark(cur.mark, next.mark)) {
      const overlays = new Map(cur.overlays);
      for (const [p, rows] of next.overlays) overlays.set(p, rows);
      entry = {
        mark: next.mark,
        exists: next.exists || cur.exists,
        records: next.records ?? cur.records,
        branches: next.branches ?? cur.branches,
        overlays,
        infos: next.infos ?? cur.infos,
        refs: next.refs ?? cur.refs,
        changes: next.changes ?? cur.changes,
        markRows: mergeMarkRows(cur.markRows, next.markRows),
      };
    }
    if (held) {
      this.total -= held.bytes;
      this.docs.delete(documentId);
    }
    const bytes = entryBytes(entry);
    this.docs.set(documentId, { entry, bytes });
    this.total += bytes;
    // 가장 오래 쓰지 않은 작업부터 버린다. 한 작업이 한도보다 크면 그것도 버린다
    for (const [doc, h] of this.docs) {
      if (this.total <= this.maxBytes) break;
      this.docs.delete(doc);
      this.total -= h.bytes;
      this.stats.evictions += 1;
    }
  }

  private touch(documentId: string, held: { entry: CacheEntry; bytes: number }): void {
    this.docs.delete(documentId);
    this.docs.set(documentId, held);
  }

  /** 그 사이 다른 저장 작업이 바꿔 넣지 않았을 때만 버린다. */
  private dropIf(documentId: string, cur: CacheEntry): void {
    const held = this.docs.get(documentId);
    if (held?.entry !== cur) return;
    this.docs.delete(documentId);
    this.total -= held.bytes;
  }
}

/** 같은 버전 표시의 두 markRows 를 합친다. 같은 열쇠는 같은 줄이므로 어느 쪽이든 된다. 한도를 넘는 것은 더하지 않는다. */
function mergeMarkRows(cur: ReadonlyMap<string, Row[]>, next: ReadonlyMap<string, Row[]>): ReadonlyMap<string, Row[]> {
  if (next.size === 0 || next === cur) return cur;
  if (cur.size === 0) return next;
  const out = new Map(cur);
  let bytes = markRowsBytes(out);
  for (const [k, rows] of next) {
    if (out.has(k)) continue;
    const n = listBytes(rows);
    if (bytes + n > MARK_ROWS_MAX_BYTES) continue;
    out.set(k, rows);
    bytes += n;
  }
  return out;
}

/**
 * 저장소를 열 때 캐시를 정한다. options.cache 가 false 면 끄고, 객체면 그 설정으로 켠다. 주지 않으면 환경 변수 AIC_CACHE=off 일 때 끄고
 * 아니면 켠다. 운영에서 이상하면 rawdev 가 이 환경 변수로 바로 끈다(draft 6.2절 8번).
 */
export function openCache(options: false | CacheOptions | undefined): StorageCache | null {
  if (options === false) return null;
  if (options === undefined && process.env.AIC_CACHE === 'off') return null;
  return new StorageCache({ ...options, check: options?.check ?? process.env.AIC_CACHE_CHECK === '1' });
}

const registry = new WeakMap<object, StorageCache>();

/** 저장 구현이 열 때 부른다. */
export function registerCache(storage: Storage, cache: StorageCache | null): void {
  if (cache) registry.set(storage, cache);
}

/** 그 저장소의 캐시. 껐으면 null 이다. 시험과 측정이 읽는다. */
export function cacheOf(storage: Storage): StorageCache | null {
  return registry.get(storage) ?? null;
}
