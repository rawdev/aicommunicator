// 휴대폰 앱 쪽의 메시지를 흉내 낸 작은 클라이언트(phone-link.md). 시험에만 쓴다. 코어의 message.ts 를 쓰지 않고 따로 써서, 두 쪽이 같은 잘못을 하지 않게 한다.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import http from 'node:http';

type Head = Record<string, any>;
export const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export function qr(code: string): { port: number; secret: Buffer; addresses: string[] } {
  const m = /^aicphone:1\/(\d+)\/([\w-]{43})\/(.+)$/.exec(code);
  if (!m) throw new Error('not a QR code of AIC');
  return { port: Number(m[1]), secret: Buffer.from(m[2], 'base64url'), addresses: m[3].split(',') };
}

const key = (secret: Buffer, label: string) => createHmac('sha256', secret).update(label).digest();

export function encode(secret: Buffer, head: Head, bytes: Buffer = Buffer.alloc(0), nonce: Buffer = randomBytes(12)): { body: Buffer; nonce: Buffer } {
  const json = Buffer.from(JSON.stringify(head), 'utf8');
  const length = Buffer.from([json.length >>> 24, (json.length >>> 16) & 255, (json.length >>> 8) & 255, json.length & 255]);
  const c = createCipheriv('aes-256-gcm', key(secret, 'aic-phone/1 up'), nonce);
  c.setAAD(Buffer.from('aic-phone/1 up'));
  const sealed = Buffer.concat([c.update(Buffer.concat([length, json, bytes])), c.final()]);
  return { body: Buffer.concat([Buffer.from([1]), nonce, sealed, c.getAuthTag()]), nonce };
}

export function decode(secret: Buffer, body: Buffer, asked: Buffer): { head: Head; bytes: Buffer } {
  if (body[0] !== 1) throw new Error('version');
  const d = createDecipheriv('aes-256-gcm', key(secret, 'aic-phone/1 down'), body.subarray(1, 13));
  d.setAAD(Buffer.concat([Buffer.from('aic-phone/1 down'), asked]));
  d.setAuthTag(body.subarray(-16));
  const plain = Buffer.concat([d.update(body.subarray(13, -16)), d.final()]);
  const end = 4 + plain.readUInt32BE(0);
  return { head: JSON.parse(plain.subarray(4, end).toString('utf8')), bytes: plain.subarray(end) };
}

export interface Raw {
  status: number;
  body: Buffer;
}
export function post(host: string, port: number, body: Buffer, o: { path?: string; method?: string; headers?: Record<string, string>; agent?: http.Agent } = {}): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, path: o.path ?? '/p', method: o.method ?? 'POST', agent: o.agent ?? false, headers: { 'content-type': 'application/octet-stream', 'content-length': String(body.length), ...o.headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (d: Buffer) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

export class TestPhone {
  run: string | null = null;
  readonly secret: Buffer;
  readonly port: number;
  constructor(code: string, readonly host: string) {
    const c = qr(code);
    this.secret = c.secret;
    this.port = c.port;
  }

  /** 메시지 하나를 보내고 답을 연다. run 이 바뀌었으면(412) 그 run 으로 한 번 다시 보낸다. */
  async send(what: string, more: Head = {}, bytes?: Buffer): Promise<{ status: number; head: Head; bytes: Buffer }> {
    for (let again = true; ; again = false) {
      const { body, nonce } = encode(this.secret, { run: this.run, do: what, ...more }, bytes);
      const r = await post(this.host, this.port, body);
      if (r.status !== 200) return { status: r.status, head: {}, bytes: r.body };
      const a = decode(this.secret, r.body, nonce);
      this.run = a.head.run;
      if (a.head.status !== 412 || !again) return { status: a.head.status, ...a };
    }
  }
}

/** 요청 하나. more 로 칸을 바꾼다. */
export function requestOf(more: Head = {}): { id: string; bytes: Buffer } {
  const q = { id: randomBytes(12).toString('hex'), words: 'Explain this page', noteText: 'bk1 text: Ice moves', noteVersion: 'h3', ...more };
  return { id: q.id, bytes: Buffer.from(JSON.stringify(q)) };
}
