// 휴대폰 앱과 주고받는 암호화한 메시지 하나(phone-link.md 2절). 하는 일과 상태 번호까지 모두 암호 안에 있다. 열쇠는 QR 코드의 비밀 값에서 방향마다 하나씩
// 만들고, 답에는 그 요청의 nonce 를 묶어 다른 요청의 답으로 쓸 수 없게 한다. 앱도 같은 시험 값(vector.json)으로 자기 쪽을 확인한다.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
/** 암호문에 더해지는 바이트: 버전 1, nonce 12, tag 16. */
export const SEAL_BYTES = 1 + NONCE_BYTES + TAG_BYTES;

export const PHONE_UP = 'aic-phone/1 up';
export const PHONE_DOWN = 'aic-phone/1 down';

export type PhoneHead = Record<string, unknown>;
export interface PhoneKeys {
  up: Buffer;
  down: Buffer;
}

/** 비밀 값. 32바이트를 base64url 로 적은 43자다. */
export const newPhoneSecret = () => randomBytes(32).toString('base64url');
export const isPhoneSecret = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v) && Buffer.from(v, 'base64url').length === 32;

export function phoneKeys(secret: string): PhoneKeys {
  const raw = Buffer.from(secret, 'base64url');
  const key = (label: string) => createHmac('sha256', raw).update(label).digest();
  return { up: key(PHONE_UP), down: key(PHONE_DOWN) };
}

/** 답에 묶는 글: 정한 말과 그 요청의 nonce. */
export const downAad = (nonce: Buffer) => Buffer.concat([Buffer.from(PHONE_DOWN), nonce]);

export function seal(key: Buffer, aad: Buffer | string, plain: Buffer, nonce: Buffer = randomBytes(NONCE_BYTES)): Buffer {
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad));
  return Buffer.concat([Buffer.from([VERSION]), nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

/** 열지 못하면(다른 열쇠, 바뀐 바이트, 다른 버전, 너무 짧음) null 이다. */
export function unseal(key: Buffer, aad: Buffer | string, body: Buffer): { nonce: Buffer; plain: Buffer } | null {
  if (body.length < SEAL_BYTES || body[0] !== VERSION) return null;
  const nonce = Buffer.from(body.subarray(1, 1 + NONCE_BYTES));
  const cut = body.length - TAG_BYTES;
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(body.subarray(cut));
  try {
    return { nonce, plain: Buffer.concat([decipher.update(body.subarray(1 + NONCE_BYTES, cut)), decipher.final()]) };
  } catch {
    return null;
  }
}

/** 암호 안의 모양: head 의 길이(4바이트), head(JSON), 나머지 바이트. */
export function pack(head: PhoneHead, bytes: Buffer = Buffer.alloc(0)): Buffer {
  const json = Buffer.from(JSON.stringify(head));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(json.length);
  return Buffer.concat([length, json, bytes]);
}

/** 모양이 틀리면 null 이다. */
export function unpack(plain: Buffer): { head: PhoneHead; bytes: Buffer } | null {
  if (plain.length < 4) return null;
  const end = 4 + plain.readUInt32BE(0);
  if (end > plain.length) return null;
  try {
    const head = JSON.parse(plain.subarray(4, end).toString('utf8')) as unknown;
    return typeof head === 'object' && head !== null && !Array.isArray(head) ? { head: head as PhoneHead, bytes: plain.subarray(end) } : null;
  } catch {
    return null;
  }
}
