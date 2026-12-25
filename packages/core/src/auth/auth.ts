// 참여자와 접속 키(017 4.8절). 요청 본문에 적힌 이름은 믿지 않는다.
import { createHash, randomBytes } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import type { ParticipantId } from '@aic/protocol';
import type { Storage } from '../store/store.ts';

export const HUMAN_ID = 'human-1';
export const AI_ID = 'ai-1';

export function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export class Auth {
  constructor(private readonly storage: Storage) {}

  /**
   * 코어를 켤 때마다 기본 참여자(사람 하나, AI 하나) 가운데 빠진 것만 한 번에 채운다. 이미 있으면 그대로 둔다. 중간에 멈춘 초기화도 다음에 켤 때 채워진다.
   * 사람의 이름은 새 DB 부터 Person 이다. 옛 DB 의 "사람" 은 바꾸지 않는다(999 4.2절, rawdev 2026-11-30).
   */
  async ensureDefaults(): Promise<{ created: boolean }> {
    const created = await this.storage.ensureParticipants([
      { id: HUMAN_ID, kind: 'human', name: 'Person' },
      { id: AI_ID, kind: 'ai', name: 'AI' },
    ]);
    return { created: created.length > 0 };
  }

  /** 새 키를 낸다. 저장하는 것은 해시뿐이다. */
  async issue(participant: ParticipantId): Promise<string> {
    if (!(await this.storage.participant(participant))) throw new Error(`Participant ${participant} does not exist`);
    const key = randomBytes(32).toString('hex');
    await this.storage.insertKey(hashKey(key), participant, new Date().toISOString());
    return key;
  }

  async revoke(key: string): Promise<void> {
    await this.storage.revokeKey(hashKey(key), new Date().toISOString());
  }

  async identify(key: string | null | undefined): Promise<ParticipantId | null> {
    if (!key) return null;
    const row = await this.storage.findKey(hashKey(key));
    return row && !row.revokedAt ? row.participant : null;
  }

  /** "Bearer 키" 모양에서 참여자를 찾는다. */
  identifyHeader(header: string | undefined): Promise<ParticipantId | null> {
    const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
    return this.identify(m?.[1]);
  }
}

/** 글자로 적은 IPv4 의 네 마디. 앞에 0 을 붙인 마디나 이름은 주소가 아니라 null 이다(net.isIPv4). */
function ipv4Parts(ip: string): number[] | null {
  return net.isIPv4(ip) ? ip.split('.').map(Number) : null;
}

/** 글자로 적은 IPv4 가 192.168.0.0/16 안인가(내부망 연결, install-and-cli.md 12절). 이름과 IPv6 는 false 다. */
export function isLanIpv4(ip: string): boolean {
  const p = ipv4Parts(ip);
  return p !== null && p[0] === 192 && p[1] === 168;
}

/**
 * 이 컴퓨터의 192.168.0.0/16 IPv4 주소(install-and-cli.md 12절 4번, 8번). 다른 컴퓨터와 휴대폰이 붙을 주소다. 내부망 연결을 켜면 이
 * 주소마다 서버를 연다(host/lan.ts). interfaces 는 시험이 바꿔 넣는다.
 */
export function lanAddresses(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): string[] {
  const found = Object.values(interfaces)
    .flatMap((list) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && isLanIpv4(a.address))
    .map((a) => a.address);
  return [...new Set(found)];
}

/**
 * 내부망 연결에서 연결을 받는 상대 주소(install-and-cli.md 12절 2번). 이 컴퓨터(127.0.0.0/8, ::1)와 192.168.0.0/16
 * 이고, IPv4 를 담은 IPv6 모양(::ffff:a.b.c.d)도 같다. 그 밖의 192.x 는 인터넷 주소이고, 10.x 와 172.16~31.x 는 열지 않는다. 주소를
 * 모르면 받지 않는다.
 */
export function lanPeerAllowed(address: string | undefined): boolean {
  if (!address) return false;
  if (address === '::1') return true;
  const v4 = /^::ffff:/i.test(address) ? address.slice('::ffff:'.length) : address;
  const p = ipv4Parts(v4);
  return p !== null && (p[0] === 127 || (p[0] === 192 && p[1] === 168));
}

/** 집 안의 망에서 쓰는 주소의 차례. 휴대폰 앱은 QR 코드에 적힌 차례로 붙어 본다. 집 안의 망이 아니면 -1 이다. */
function privateRank(ip: string): number {
  const p = ipv4Parts(ip);
  if (p === null) return -1;
  if (p[0] === 192 && p[1] === 168) return 0;
  if (p[0] === 10) return 1;
  return p[0] === 172 && p[1] >= 16 && p[1] <= 31 ? 2 : -1;
}

/** 휴대폰 앱이 붙을 이 컴퓨터의 주소(phone/link.ts). 공유기가 주는 10.x 와 172.16~31.x 도 받는다. 브라우저의 내부망 연결은 192.168.x.x 만 받는 그대로다. */
export function phoneAddresses(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): string[] {
  const found = Object.values(interfaces)
    .flatMap((list) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && privateRank(a.address) >= 0)
    .map((a) => a.address);
  return [...new Set(found)].sort((a, b) => privateRank(a) - privateRank(b));
}

/** 휴대폰 앱의 포트가 연결을 받는 상대 주소. 집 안의 망과 이 컴퓨터다. */
export function phonePeerAllowed(address: string | undefined): boolean {
  return lanPeerAllowed(address) || (!!address && privateRank(address.replace(/^::ffff:/i, '')) >= 0);
}

/** Host 나 Origin 의 host 가 192.168.0.0/16 의 IP 글자 그대로와 이 코어의 포트인가(192.168.a.b:<port>). 이름은 받지 않는다. */
function lanHost(host: string, port: number): boolean {
  const colon = host.lastIndexOf(':');
  return colon > 0 && host.slice(colon + 1) === String(port) && isLanIpv4(host.slice(0, colon));
}

/**
 * 127.0.0.1 의 연결도 다른 사이트의 요청을 막는다. 브라우저가 보내는 Origin 은 자기 주소여야 하고,
 * Host 도 자기 주소여야 한다(주소를 바꿔치기해 들어오는 요청을 막는다).
 * lan 이면(지금 내부망 연결을 켜 두었으면, install-and-cli.md 12절 3번) 192.168.0.0/16 의 IP 글자 그대로인 Host 와 Origin(192.168.a.b:<port>)도
 * 받는다. 이름(도메인)은 lan 이어도 받지 않는다.
 */
export function checkLocalRequest(headers: { origin?: string; host?: string }, port: number, lan = false): string | null {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowed = (host: string) => allowedHosts.has(host) || (lan && lanHost(host, port));
  if (headers.host !== undefined && !allowed(headers.host)) return `Host not allowed: ${headers.host}`;
  if (headers.origin !== undefined) {
    let host: string;
    try {
      const u = new URL(headers.origin);
      if (u.protocol !== 'http:') return `Origin not allowed: ${headers.origin}`;
      host = u.host;
    } catch {
      return `Origin not allowed: ${headers.origin}`;
    }
    if (!allowed(host)) return `Origin not allowed: ${headers.origin}`;
  }
  return null;
}
