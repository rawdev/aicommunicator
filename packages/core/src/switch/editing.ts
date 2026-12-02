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
}

/** 화면 그룹 record(type group, owner 없음)의 내용(032 43.2절 1번). order 가 작은 것이 앞이다. */
export interface GroupContent {
  name: string;
  order: number;
  suggested: boolean;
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
