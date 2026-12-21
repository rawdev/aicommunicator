// 편집 인스턴스(032 3.3절). 따로 저장하지 않고 공통 history 의 마지막 switch revision 에서 얻는다. 저장 인터페이스만 안다.
import { revisionSeq, type InstanceKind, type RecordId, type SwitchCause } from '@aic/protocol';
import { COMMON, type DocTx, type RevisionRow, type StoredRecord } from '../store/store.ts';

/** 인스턴스 record 의 내용(011 5.1절, 032 3.1절). title 과 connection 은 더한 인스턴스에만 있을 수 있다. */
export interface InstanceContent {
  package: string;
  version: string;
  digest?: string;
  dataVersion: number;
  active: boolean;
  title?: string;
  connection?: string;
  /**
   * 외부 연결 인스턴스에서 사람이 고른 연결 설정(032 32절). 칸 이름에서 선택 키로. 고르지 않은 칸은 없다. 하나도 고르지 않았으면 칸이 없다.
   * 연결의 지문에 들지 않는다.
   */
  chosen?: Record<string, string>;
  /** 그 화면이 든 그룹의 id(032 43.2절). 그룹 밖이면 없거나 null 이다. */
  group?: string | null;
  /**
   * 보관 작업으로 옮긴 화면의 표시(032 43.4절 2번). 이 작업에는 인스턴스 record 만 남고 active 는 false 다. 그때의 이력 읽기, restore, 합치기
   * 뒤의 플러그인 검사, 참조 목록 다시 만들기가 이 record 의 package 로 플러그인을 찾으므로 지우지 않는다(41.1절 1번).
   */
  movedTo?: { document: string; instance: RecordId };
  /**
   * 사람이 목록에서 뺀 지운 화면의 표시(instances-and-switching.md 9절, rawdev 2026-12-19). active 는 false 다. 목록에서만 빠지고 되살리지 않는다.
   * 이력 읽기와 합치기, 참조 목록이 이 record 를 찾으므로 지우지 않는다(movedTo 와 같다).
   */
  unlisted?: true;
}

/**
 * 화면 그룹 record(type group, owner 없음)의 내용(032 43.2절 1번). order 가 작은 것이 같은 부모 안에서 앞이다. parent 는 이 그룹이 든 그룹의
 * id 다(폴더 나무, instances-and-switching.md 8절 6번, rawdev 2026-12-17). 맨 위 그룹은 칸이 없다. 옛 작업의 그룹은 모두 칸이 없으므로 그대로
 * 맨 위 그룹이다. null 도 맨 위로 읽는다.
 */
export interface GroupContent {
  name: string;
  order: number;
  suggested: boolean;
  parent?: string | null;
}

/** 그룹이 들 수 있는 가장 깊은 단계(rawdev 2026-12-17 "5단계까지로"). 맨 위 그룹이 1단계다. */
export const GROUP_DEPTH_MAX = 5;

/** 그룹의 내용을 부모 p 로 바꾼 것. 맨 위(null)면 parent 칸을 두지 않는다. 인스턴스 record 의 group 칸과 같은 방법이다. */
export function withParent(c: GroupContent, p: RecordId | null): GroupContent {
  const { parent: _parent, ...rest } = c;
  return p ? { ...rest, parent: p } : rest;
}

/**
 * 화면 그룹의 나무(instances-and-switching.md 8절 6번). groupRecords 의 차례(order, 그다음 id)로 받은 그룹에서 만든다. 부모가 이 작업에 없거나,
 * 부모를 따라가다 자기에게 돌아오는 그룹은 맨 위 그룹으로 읽는다. 코어가 쓰는 그룹은 그렇게 되지 않지만(바꾸기마다 group_cycle 을 본다) 옛
 * 코어나 손으로 고친 작업 파일이 들어와도 목록이 깨지지 않게 하려는 것이다.
 */
export class GroupTree {
  private readonly byId = new Map<RecordId, StoredRecord>();
  private readonly parents = new Map<RecordId, RecordId | null>();
  private readonly kids = new Map<RecordId | null, StoredRecord[]>();

  constructor(readonly groups: readonly StoredRecord[]) {
    for (const g of groups) this.byId.set(g.id, g);
    for (const g of groups) {
      const raw = (g.content as GroupContent).parent;
      this.parents.set(g.id, typeof raw === 'string' && raw !== g.id && this.byId.has(raw) ? raw : null);
    }
    // 돌아오는 고리는 끊는다. 따라가다 자기에게 돌아오면 그 그룹을 맨 위로 둔다
    for (const g of groups) {
      const seen = new Set<RecordId>([g.id]);
      for (let p = this.parents.get(g.id) ?? null; p !== null; p = this.parents.get(p) ?? null) {
        if (seen.has(p)) {
          this.parents.set(g.id, null);
          break;
        }
        seen.add(p);
      }
    }
    for (const g of groups) {
      const p = this.parents.get(g.id) ?? null;
      const list = this.kids.get(p) ?? [];
      list.push(g);
      this.kids.set(p, list);
    }
  }

  has(id: RecordId): boolean {
    return this.byId.has(id);
  }

  get(id: RecordId): StoredRecord | undefined {
    return this.byId.get(id);
  }

  /** 그 그룹이 든 그룹. 맨 위면 null 이다. */
  parent(id: RecordId): RecordId | null {
    return this.parents.get(id) ?? null;
  }

  /** 그 그룹(null 이면 맨 위)에 바로 든 그룹. order 차례다. */
  children(id: RecordId | null): StoredRecord[] {
    return this.kids.get(id) ?? [];
  }

  /** 그 그룹의 단계. 맨 위 그룹이 1 이다. */
  depth(id: RecordId): number {
    let d = 1;
    for (let p = this.parent(id); p !== null; p = this.parent(p)) d += 1;
    return d;
  }

  /** 그 그룹 아래의 모든 그룹(자기는 빼고). 위에서 아래로의 차례다. */
  descendants(id: RecordId): RecordId[] {
    const out: RecordId[] = [];
    const walk = (p: RecordId) => {
      for (const c of this.children(p)) {
        out.push(c.id);
        walk(c.id);
      }
    };
    walk(id);
    return out;
  }

  /** 그 그룹과 그 아래 그룹이 차지하는 단계의 수. 아래 그룹이 없으면 1 이다. 그룹을 옮길 때 가장 깊은 자손으로 깊이를 본다. */
  height(id: RecordId): number {
    return 1 + Math.max(0, ...this.children(id).map((c) => this.height(c.id)));
  }

  /** 그 그룹의 경로. 맨 위 그룹부터 이름을 / 로 잇는다(예: 3D/Episode 1/cuts). */
  path(id: RecordId): string {
    const names: string[] = [];
    for (let p: RecordId | null = id; p !== null; p = this.parent(p)) names.unshift(String((this.byId.get(p)?.content as GroupContent | undefined)?.name ?? p).trim());
    return names.join('/');
  }

  /** 나무 차례(위 그룹 다음에 그 안의 그룹). 같은 부모 안에서는 order 차례다. */
  ordered(): StoredRecord[] {
    const out: StoredRecord[] = [];
    const walk = (p: RecordId | null) => {
      for (const c of this.children(p)) {
        out.push(c);
        walk(c.id);
      }
    };
    walk(null);
    return out;
  }
}

/** 화면 그룹 record 의 종류와 id 앞 글자. aic.story 도 자기 record 에 group 과 g 를 쓰지만 owner 가 그 인스턴스라 owner 로 가린다. */
export const GROUP_TYPE = 'group';
export const GROUP_PREFIX = 'g';

/** 공통 상태의 화면 그룹 record 인가. 플러그인의 같은 이름 record(owner 가 있다)는 아니다. */
export function isGroupRecord(r: { type: string; owner: RecordId | null } | undefined | null): boolean {
  return Boolean(r) && r!.type === GROUP_TYPE && r!.owner === null;
}

/** 새 그룹의 order. 있는 그룹의 가장 큰 order 다음이라 맨 뒤에 온다. */
export function nextGroupOrder(groups: readonly StoredRecord[]): number {
  return groups.reduce((m, g) => Math.max(m, Number((g.content as GroupContent).order) || 0), 0) + 1;
}

/** 화면 그룹 record. order, 그다음 id 의 번호 차례다. */
export function groupRecords(records: Iterable<StoredRecord>): StoredRecord[] {
  return [...records]
    .filter(isGroupRecord)
    .sort((a, b) => (a.content as GroupContent).order - (b.content as GroupContent).order || Number(a.id.replace(/\D/g, '')) - Number(b.id.replace(/\D/g, '')));
}

/** 외부 연결 패키지. 코어에 들어 있다(032 3.1절). */
export const LINK_PACKAGE = 'aic.link';
/**
 * 코어에 든 aic.link 의 버전과 데이터 버전. 코어와 함께 바뀐다(032 11절). 버전 규칙은 개념 플러그인과 같다(033 4.3절 끝). 0.2.0 은
 * 인스턴스 내용에 사람이 고른 연결 설정(chosen)을 더했다(032 32절). 옛 내용은 그대로 읽히고(chosen 이 없으면 고른 것이 없다), 데이터
 * 버전은 그대로다. 0.1.0 코어는 chosen 을 모르고 보내므로 0.2.0 으로 쓴 인스턴스에 보내지 못하게 버전을 올렸다.
 */
export const LINK_VERSION = '0.2.0';
export const LINK_DATA_VERSION = 1;

export function instanceKind(pkg: string): InstanceKind {
  return pkg === LINK_PACKAGE ? 'link' : 'concept';
}

/** 공통 history 의 마지막 switch revision. 이것이 구간의 경계다. */
export function lastSwitch(tx: DocTx): Promise<RevisionRow | null> {
  return tx.lastCommonRevision('switch');
}

/** 작업을 만들 때의 인스턴스. 처음 revision 이 공통에 바로 넣은 인스턴스 record 다. */
export async function creatingInstance(tx: DocTx): Promise<RecordId | null> {
  const common = await tx.branch(COMMON);
  if (!common) return null;
  return (await tx.changesOf(common.forkedFrom)).find((c) => c.type === 'instance')?.record ?? null;
}

/** 지금 편집 인스턴스. 마지막 switch 의 목적지이고, 없으면 작업을 만들 때의 인스턴스다. */
export async function editingInstance(tx: DocTx): Promise<RecordId | null> {
  const last = await lastSwitch(tx);
  if (last) return (last.cause as SwitchCause).to;
  return creatingInstance(tx);
}

/** 그 revision 의 때에 편집하던 인스턴스. history 읽기가 그때의 화면을 그릴 때 쓴다. */
export async function editingAt(tx: DocTx, rev: string): Promise<RecordId | null> {
  const seq = revisionSeq(rev);
  let at: RecordId | null = null;
  for (const r of await tx.revisionsOf(COMMON, 0, seq)) if (r.kind === 'switch') at = (r.cause as SwitchCause).to;
  return at ?? creatingInstance(tx);
}

/** 공통 상태의 인스턴스 record. p2 가 p10 보다 앞에 온다. */
export function instanceRecords(common: Map<RecordId, StoredRecord>): StoredRecord[] {
  return [...common.values()]
    .filter((r) => r.type === 'instance' && r.owner === null)
    .sort((a, b) => Number(a.id.replace(/\D/g, '')) - Number(b.id.replace(/\D/g, '')) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** semver 로 견준다(033 4.3절). 계산은 packages/manifest 에 있다. */
export { compareVersions } from '../../../manifest/src/index.ts';
