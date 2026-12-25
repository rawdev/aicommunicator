// 원격 참여자(032 47절, rawdev 2026-12-06). 이 컴퓨터의 사람(human-1)이 화면의 설정에서 사람이나 AI 를 더하고 키를 낸다. 다른 컴퓨터의 사람과 AI 는
// 그 키로 이 코어에 붙는다. 키는 낼 때 한 번만 보이고 저장하는 것은 해시뿐이다(Auth.issue). 파일과 기록에 쓰지 않는다.
// - id 는 코어가 remote-1, remote-2 차례로 고르고 다시 쓰지 않는다. 뺀 참여자의 줄은 남기므로 그 번호를 다시 고르지 않는다.
// - 참여자의 줄은 모든 저장소에 넣고(RoutedStorage.ensureParticipants) 키의 해시는 기본 저장소에만 둔다(032 2.4절 4번). 그래서 어느 저장소의
//   작업이든 같은 키가 같은 참여자다.
// - [새 키] 는 그 참여자의 옛 키를 모두 거두고 새 키를 낸다. [빼기] 는 키를 모두 거두고 참여자의 줄은 남긴다. 키는 요청마다 다시 읽으므로
//   거둔 키의 다음 요청부터 거절된다. 열려 있던 연결은 서버가 끊는다.
import net from 'node:net';
import type { ParticipantId } from '@aic/protocol';
import type { ParticipantRow, Storage } from '../store/store.ts';
import { AI_ID, Auth, checkLocalRequest, HUMAN_ID } from './auth.ts';

/** 원격 참여자 id 의 앞부분. 뒤는 1 부터 차례로 붙는 번호다. */
export const REMOTE_PREFIX = 'remote-';
/** 보이는 이름의 한도(코드 포인트). */
export const PARTICIPANT_NAME_MAX = 40;

/** 참여자 화면의 한 줄. 키와 주소는 싣지 않는다. */
export interface ParticipantView {
  id: ParticipantId;
  kind: 'human' | 'ai';
  name: string;
  /** 이 컴퓨터의 기본 참여자(human-1, ai-1)인가. 기본 참여자는 화면에서 빼거나 새 키를 내지 않는다. */
  local: boolean;
  /** 거두지 않은 키가 있는가. 뺀 원격 참여자는 false 다. */
  active: boolean;
}

/** 원격 참여자 일의 거절. 서버가 INVALID_INPUT 이나 TARGET_NOT_FOUND 로 답한다. */
export class ParticipantError extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND',
    message: string,
  ) {
    super(message);
  }
}

/** 보이는 이름. 줄바꿈 같은 제어 문자를 빼고 앞뒤 빈칸을 지운다. 비었거나 한도를 넘으면 null 이다. */
export function participantName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || [...clean].length > PARTICIPANT_NAME_MAX) return null;
  return clean;
}

/** 연결한 상대가 이 컴퓨터(127.0.0.0/8, ::1, IPv4 를 담은 IPv6 모양 포함)인가. 주소를 모르면 아니다. */
export function loopbackPeer(address: string | undefined): boolean {
  if (!address) return false;
  if (address === '::1') return true;
  const v4 = /^::ffff:/i.test(address) ? address.slice('::ffff:'.length) : address;
  return net.isIPv4(v4) && v4.split('.')[0] === '127';
}

/** 원격 참여자에게 막은 일의 거절 까닭(draft_participant_cursor.md 2.3절 4번). MCP 도구는 거절의 reason 으로, HTTP 는 403 의 reason 으로 준다. */
export const LOCAL_ONLY = 'local_only';
/** local_only 거절의 글. 화면은 reason 으로 고른 언어의 글을 보인다. */
export const LOCAL_ONLY_TEXT =
  'Only participants on the computer that runs the core can do this, because it touches the paths, folders, storages or installed code of that computer';
/** 원격 참여자에게 가는 folder_missing 거절의 글. 이 컴퓨터의 폴더 경로를 싣지 않는다. */
export const REMOTE_FOLDER_MISSING_TEXT =
  'The work folder of this work is not on the computer that runs the core (it was moved or deleted, or its drive is not connected). The person on that computer sets it again or puts the folder back';

/**
 * 원격 참여자에게 가는 거절(JSON 모양, { reason, summary, details })에서 이 컴퓨터의 폴더 경로를 뺀다(draft_participant_cursor.md 2.3절). 작업 폴더가
 * 이 컴퓨터에 없다는 거절(folder_missing)만 글과 details 에 경로를 싣는다. 그 밖의 값은 그대로 돌려준다.
 */
export function withoutFolderPath<T>(o: T): T {
  if (!o || typeof o !== 'object' || (o as { reason?: unknown }).reason !== 'folder_missing') return o;
  const { details: _details, ...rest } = o as Record<string, unknown>;
  return { ...rest, summary: REMOTE_FOLDER_MISSING_TEXT } as T;
}

/**
 * 이 컴퓨터의 참여자인가(draft_participant_cursor.md 2.3절 1번). 기본 참여자(human-1, ai-1)이고 연결이 이 컴퓨터에서 온 것(loopback)이다. 둘 중
 * 하나라도 아니면 원격이다. 내부망 연결로 다른 컴퓨터에서 사람의 키로 연 화면도 원격이다. 주소를 모르면 원격으로 본다.
 */
export function onThisComputer(participant: ParticipantId, peer: string | undefined): boolean {
  return (participant === HUMAN_ID || participant === AI_ID) && loopbackPeer(peer);
}

/**
 * 참여자 화면의 요청(목록, 더하기, 새 키, 빼기)을 받는가(032 47절 4번). 이 컴퓨터의 사람(human-1)의 키로, 이 컴퓨터에서 연결해, 이 컴퓨터의
 * 주소(Host 와 Origin)로 보낸 것만 받는다. 내부망 연결을 켰어도 192.168.x 의 Host 는 받지 않는다. 원격 사람과 AI 의 키, 다른 컴퓨터의
 * 연결은 거절한다. 받으면 null 이고, 아니면 거절 글이다.
 */
export function participantsRefusal(participant: ParticipantId, peer: string | undefined, headers: { origin?: string; host?: string }, port: number): string | null {
  if (participant !== HUMAN_ID) return 'Only the person on the computer that runs the core adds participants and issues keys';
  if (!loopbackPeer(peer)) return 'Participants are managed only on the computer that runs the core';
  return checkLocalRequest(headers, port, false);
}

/**
 * 내부망 연결을 켜고 끄는 요청(POST /api/network)을 받는가(install-and-cli.md 12절 1번, rawdev 2026-12-25). 참여자 화면의 요청과 같은 조건이다. 켜져 있는
 * 동안에도 192.168.x 의 Host 로 온 것은 받지 않는다. 받으면 null 이고, 아니면 거절 글이다.
 */
export function lanSwitchRefusal(participant: ParticipantId, peer: string | undefined, headers: { origin?: string; host?: string }, port: number): string | null {
  if (participant !== HUMAN_ID) return 'Only the person on the computer that runs the core turns local network connections on or off';
  if (!loopbackPeer(peer)) return 'Local network connections are turned on and off only on the computer that runs the core';
  return checkLocalRequest(headers, port, false);
}

function remoteNumber(id: string): number {
  if (!id.startsWith(REMOTE_PREFIX)) return 0;
  const n = Number(id.slice(REMOTE_PREFIX.length));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

export class Participants {
  /** 기본 저장소의 참여자. */
  private rows = new Map<ParticipantId, ParticipantRow>();
  /** 거두지 않은 키가 있는 참여자. */
  private keyed = new Set<ParticipantId>();

  constructor(
    private readonly storage: Storage & { allParticipants?: () => Promise<ParticipantRow[]> },
    private readonly auth: Auth,
  ) {}

  /** 저장소에서 참여자와 키가 있는 참여자를 다시 읽는다. 코어를 켤 때 한 번 부른다. */
  async load(): Promise<void> {
    this.rows = new Map((await this.storage.participants()).map((p) => [p.id, p]));
    this.keyed = new Set(await this.storage.keyedParticipants());
  }

  /** 기본 참여자가 먼저이고, 원격 참여자는 번호 차례다. */
  list(): ParticipantView[] {
    const order = (id: string) => (id === HUMAN_ID ? -2 : id === AI_ID ? -1 : remoteNumber(id) || Number.MAX_SAFE_INTEGER);
    return [...this.rows.values()]
      .sort((a, b) => order(a.id) - order(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((p) => ({ id: p.id, kind: p.kind, name: p.name, local: p.id === HUMAN_ID || p.id === AI_ID, active: this.isActive(p.id) }));
  }

  /** 그 참여자의 보이는 이름. 모르면 id 다. */
  name(id: ParticipantId): string {
    return this.rows.get(id)?.name ?? id;
  }

  /** 기본 참여자는 늘 쓸 수 있고, 원격 참여자는 거두지 않은 키가 있을 때만이다. */
  isActive(id: ParticipantId): boolean {
    return id === HUMAN_ID || id === AI_ID || this.keyed.has(id);
  }

  /**
   * 원격 참여자를 더하고 첫 키를 낸다. id 는 열린 모든 저장소에서 쓰지 않은 다음 번호다. 키는 돌려주기만 하고 어디에도 남기지 않는다.
   */
  async add(kind: unknown, name: unknown): Promise<{ participant: ParticipantView; key: string }> {
    if (kind !== 'human' && kind !== 'ai') throw new ParticipantError('INVALID_INPUT', 'kind is human or ai');
    const clean = participantName(name);
    if (!clean) throw new ParticipantError('INVALID_INPUT', `Write a name of 1 to ${PARTICIPANT_NAME_MAX} characters`);
    const all = this.storage.allParticipants ? await this.storage.allParticipants() : await this.storage.participants();
    const next = Math.max(0, ...all.map((p) => remoteNumber(p.id)), ...[...this.rows.keys()].map(remoteNumber)) + 1;
    const row: ParticipantRow = { id: `${REMOTE_PREFIX}${next}`, kind, name: clean };
    await this.storage.ensureParticipants([row]);
    this.rows.set(row.id, row);
    const key = await this.auth.issue(row.id);
    this.keyed.add(row.id);
    return { participant: { id: row.id, kind, name: clean, local: false, active: true }, key };
  }

  /** 원격 참여자의 옛 키를 모두 거두고 새 키를 낸다. 뺀 참여자에게도 낼 수 있고, 그러면 다시 쓸 수 있다. */
  async newKey(id: ParticipantId): Promise<string> {
    this.remote(id);
    await this.storage.revokeKeysOf(id, new Date().toISOString());
    const key = await this.auth.issue(id);
    this.keyed.add(id);
    return key;
  }

  /** 원격 참여자의 키를 모두 거둔다. 참여자의 줄은 남긴다(그 사람이 쓴 기록이 이 id 를 가리킨다). */
  async remove(id: ParticipantId): Promise<void> {
    this.remote(id);
    await this.storage.revokeKeysOf(id, new Date().toISOString());
    this.keyed.delete(id);
  }

  /** 원격 참여자만 바꾼다. 기본 참여자의 키는 데이터 폴더의 keys.json 이 갖는다. */
  private remote(id: ParticipantId): ParticipantRow {
    const row = this.rows.get(id);
    if (!row) throw new ParticipantError('TARGET_NOT_FOUND', `Cannot find participant ${id}`);
    if (!id.startsWith(REMOTE_PREFIX)) throw new ParticipantError('INVALID_INPUT', 'Only participants added on this screen can get a new key or be removed');
    return row;
  }
}
