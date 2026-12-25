// 휴대폰 앱과 주고받는 암호화한 메시지(phone-link.md 2절, 4절). vector.json 은 앱의 시험도 같은 것으로 읽는다. 값은 이 시험이 만든 것이고 어느 휴대폰의 것도 아니다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { downAad, isPhoneSecret, newPhoneSecret, pack, PHONE_UP, phoneKeys, seal, unpack, unseal } from './message.ts';
import { decode, encode } from './test-client.ts';

const vector = JSON.parse(fs.readFileSync(new URL('./vector.json', import.meta.url), 'utf8'));
const hex = (s: string) => Buffer.from(s, 'hex');

test('시험 값: 요청과 답을 만들고 연 것이 vector.json 의 바이트와 같다. 따로 쓴 앱 쪽 코드도 같다', () => {
  const keys = phoneKeys(vector.secret);
  assert.deepEqual([keys.up.toString('hex'), keys.down.toString('hex')], [vector.up, vector.down]);
  const { request: q, answer: a } = vector;
  assert.equal(pack(q.head, Buffer.from(q.bytesText)).toString('hex'), q.plain);
  assert.equal(seal(keys.up, PHONE_UP, hex(q.plain), hex(q.nonce)).toString('hex'), q.sealed);
  assert.equal(pack(a.head, hex(a.bytes)).toString('hex'), a.plain);
  assert.equal(seal(keys.down, downAad(hex(q.nonce)), hex(a.plain), hex(a.nonce)).toString('hex'), a.sealed);
  const opened = unseal(keys.up, PHONE_UP, hex(q.sealed))!;
  assert.equal(opened.nonce.toString('hex'), q.nonce);
  assert.deepEqual(unpack(opened.plain)!.head, q.head);
  assert.equal(unpack(opened.plain)!.bytes.toString('utf8'), q.bytesText);
  // 앱 쪽
  const secret = Buffer.from(vector.secret, 'base64url');
  assert.equal(encode(secret, q.head, Buffer.from(q.bytesText), hex(q.nonce)).body.toString('hex'), q.sealed);
  assert.deepEqual(decode(secret, hex(a.sealed), hex(q.nonce)).head, a.head);
});

test('다른 열쇠, 바뀐 바이트 하나, 다른 버전, 짧은 것, 다른 방향의 것은 열리지 않는다', () => {
  const keys = phoneKeys(newPhoneSecret());
  const body = seal(keys.up, PHONE_UP, pack({ do: 'hello' }));
  assert.ok(unseal(keys.up, PHONE_UP, body));
  assert.equal(unseal(phoneKeys(newPhoneSecret()).up, PHONE_UP, body), null);
  assert.equal(unseal(keys.down, PHONE_UP, body), null);
  // 버전, nonce, 암호문, tag 의 어느 바이트를 바꿔도 같다
  for (let i = 0; i < body.length; i += 1) {
    const bad = Buffer.from(body);
    bad[i] ^= 1;
    assert.equal(unseal(keys.up, PHONE_UP, bad), null, `byte ${i}`);
  }
  for (const n of [0, 1, 13, 28, body.length - 1]) assert.equal(unseal(keys.up, PHONE_UP, body.subarray(0, n)), null, `length ${n}`);
});

test('답은 그 요청의 것으로만 열린다', () => {
  const keys = phoneKeys(newPhoneSecret());
  const [one, two] = [Buffer.alloc(12, 1), Buffer.alloc(12, 2)];
  const answer = seal(keys.down, downAad(one), pack({ status: 200 }));
  assert.ok(unseal(keys.down, downAad(one), answer));
  assert.equal(unseal(keys.down, downAad(two), answer), null);
});

test('암호 안의 모양이 틀리면 null 이다', () => {
  const head = (text: string, length = Buffer.byteLength(text)) => Buffer.concat([Buffer.from([0, 0, length >> 8, length & 255]), Buffer.from(text)]);
  for (const bad of [Buffer.alloc(0), Buffer.from([0, 0]), head('{}', 9), head('not json'), head('[]'), head('null'), head('"x"'), Buffer.from([255, 255, 255, 255, 1])]) assert.equal(unpack(bad), null, bad.toString('hex'));
  const good = unpack(head('{"do":"x"}'))!;
  assert.deepEqual([good.head, good.bytes.length], [{ do: 'x' }, 0]);
});

test('비밀 값은 32바이트이고 부를 때마다 다르다', () => {
  const one = newPhoneSecret();
  assert.ok(isPhoneSecret(one) && one !== newPhoneSecret());
  for (const bad of ['', one.slice(1), `${one}A`, `${one.slice(1)}=`, null, 7]) assert.equal(isPhoneSecret(bad), false);
});
