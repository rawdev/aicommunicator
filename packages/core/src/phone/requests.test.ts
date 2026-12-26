// 휴대폰의 요청의 상태와 한도(phone-link.md 3절). 시각과 대화를 바꿔 끼우고 파일은 임시 폴더에 둔다. 포트와 도구를 지나는 흐름은 tests/e2e/phone-link.test.ts 가 본다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ShowClock } from '../show/show.ts';
import { PHONE_READ_MS, PHONE_TOLD_MS, PhoneRequests, type PhoneReply } from './requests.ts';
import { requestOf, sha256 } from './test-client.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SAY: PhoneReply = { say: 'Here it is' };
/** 머리만 있는 JPEG. 크기만 읽힌다. */
const jpeg = (n: number, bytes = 40) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 30, 0, 40, 1, 1, 0x11, 0]), Buffer.alloc(bytes, n)]);

function stage(t: TestContext) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-phone-test-')), 'phone');
  let now = 1_700_000_000_000;
  const waits: { at: number; fn: () => void; live: boolean }[] = [];
  const clock: ShowClock = {
    now: () => now,
    later: (fn, ms) => {
      const w = { at: now + ms, fn, live: true };
      waits.push(w);
      return () => void (w.live = false);
    },
  };
  const world = { chat: 'one' as string | null, reachable: true };
  const told: string[] = [];
  const logs: string[] = [];
  const boot = () => {
    const r = new PhoneRequests({ dir, chat: () => world.chat, reachable: () => world.reachable, tell: (chat) => told.push(`${chat} ${r.waiting()?.id} ${r.waiting()?.wake}`), clock, log: (l) => logs.push(l) });
    return r;
  };
  let r = boot();
  t.after(() => {
    r.close();
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  });
  return {
    dir, world, told, logs,
    get r() { return r; },
    /** 코어를 끄고 다시 켠다. */
    restart: () => {
      r.close();
      r = boot();
      r.pump();
    },
    advance: (ms: number) => {
      const end = now + ms;
      for (;;) {
        const next = waits.filter((w) => w.live && w.at <= end).sort((p, q) => p.at - q.at)[0];
        if (!next) break;
        next.live = false;
        now = Math.max(now, next.at);
        next.fn();
      }
      now = end;
    },
    send: (more = {}) => {
      const q = requestOf(more);
      const a = r.send({ id: q.id }, q.bytes);
      assert.equal(a.status, 200, JSON.stringify(a.head));
      return q.id;
    },
    state: (id: string): Record<string, any> => (r.states({ ids: [id] }).head!.requests as Record<string, any>)[id],
    files: (id: string) => (fs.existsSync(path.join(dir, id)) ? fs.readdirSync(path.join(dir, id)).sort() : null),
  };
}

test('대화가 바빠 아직 넣지 못한 동안은 읽지 않은 시간으로 보지 않는다. 파일에는 이따금 적고, 쉬게 된 뒤부터 다시 5분을 기다린다', async (t) => {
  const s = stage(t);
  const id = s.send();
  const saved = () => fs.readFileSync(path.join(s.dir, id, 'state.json'), 'utf8');
  const first = saved();
  s.advance(MINUTE - 1);
  s.r.busy();
  assert.equal(saved(), first, '1분에 한 번만 적는다');
  for (let i = 0; i < 30; i += 1) {
    s.advance(MINUTE);
    s.r.busy();
  }
  assert.deepEqual([s.told.length, s.r.waiting()?.wake, s.state(id).late], [1, 1, undefined]);
  s.advance(PHONE_TOLD_MS);
  assert.deepEqual([s.told.length, s.r.waiting()?.wake], [2, 2]);
  s.advance(PHONE_TOLD_MS);
  assert.equal(s.state(id).late, true);
  s.r.busy();
  assert.equal(s.r.waiting(), null);
});

test('보내고, 알리고, 읽고, 답하고, 노트에 들어간다. 끝나면 id 와 상태만 남고 하루 뒤에 지운다', async (t) => {
  const s = stage(t);
  const photo = jpeg(1);
  const sha = sha256(photo);
  const q = requestOf({ photos: [{ sha, block: 'bk7' }], blocks: ['bk1'], about: 'picked' });
  assert.equal(s.r.send({ id: q.id }, q.bytes).status, 409, '사진이 먼저다');
  assert.equal(s.files(q.id), null, '받지 않은 것은 남지 않는다');
  for (let i = 0; i < 2; i += 1) assert.equal(s.r.photo({ sha }, photo).status, 200);
  for (let i = 0; i < 2; i += 1) assert.deepEqual(s.r.send({ id: q.id }, q.bytes), { status: 200, head: { state: 'waiting' } });
  assert.deepEqual(s.told, [`one ${q.id} 1`]);
  assert.deepEqual(s.files(q.id), [`${sha}.jpg`, 'request.json', 'state.json']);
  assert.deepEqual(fs.readdirSync(path.join(s.dir, 'photos')), [], '사진은 요청으로 옮긴다');

  assert.equal(s.r.read()!.request.words, 'Explain this page');
  assert.equal(s.state(q.id).state, 'read');
  assert.equal(s.r.waiting(), null);
  const picture = path.join(s.dir, 'made.png');
  fs.writeFileSync(picture, 'picture');
  const reply: PhoneReply = { say: 'x', steps: [], pictures: [{ name: '$picture1', sha: sha256(Buffer.from('picture')), type: 'image/png', width: 1, height: 1 }] };
  const heard = s.r.answer(q.id, reply, [picture], 20_000);
  const seen = s.state(q.id);
  assert.deepEqual([seen.state, seen.answerNo, seen.answer], ['answered', 1, reply]);
  for (let i = 0; i < 2; i += 1) assert.equal(s.r.picture({ id: q.id, sha: reply.pictures![0].sha }).bytes!.toString(), 'picture');
  assert.equal(s.r.picture({ id: q.id, sha }).status, 404, '사진은 그림이 아니다');
  assert.equal(s.r.result({ id: q.id, answerNo: 9, applied: true }).head!.state, 'answered', '다른 답의 것은 바꾸지 않는다');
  for (let i = 0; i < 2; i += 1) assert.equal(s.r.result({ id: q.id, answerNo: 1, applied: true }).head!.state, 'done');
  assert.deepEqual(await heard, { kind: 'done' });

  assert.deepEqual(s.files(q.id), ['state.json']);
  assert.ok(!fs.readFileSync(path.join(s.dir, q.id, 'state.json'), 'utf8').includes('"say"'), '답도 지운다');
  assert.deepEqual(Object.keys(s.state(q.id)), ['state', 'times']);
  assert.equal(s.r.send({ id: q.id }, q.bytes).head!.state, 'done', '같은 요청을 다시 맡지 않는다');
  assert.equal(s.r.cancel({ id: q.id }).head!.state, 'done');
  assert.equal(s.r.picture({ id: q.id, sha: reply.pictures![0].sha }).status, 404);
  s.advance(DAY - 1);
  assert.equal(s.state(q.id).state, 'done');
  s.advance(2);
  assert.deepEqual([s.state(q.id), s.files(q.id)], [{ state: 'unknown' }, null]);
});

test('한 번에 하나씩, 오래된 것부터 알린다. 5분 동안 읽지 않으면 한 번 더 알리고, 다시 5분이면 늦음이고 다음 것을 알린다', (t) => {
  const s = stage(t);
  const [a, b] = [s.send(), s.send()];
  assert.deepEqual(s.told, [`one ${a} 1`]);
  s.advance(PHONE_TOLD_MS - 1);
  assert.equal(s.told.length, 1);
  s.advance(1);
  assert.deepEqual(s.told.slice(1), [`one ${a} 2`]);
  assert.equal(s.state(a).late, undefined);
  s.advance(PHONE_TOLD_MS);
  assert.equal(s.state(a).late, true);
  assert.deepEqual(s.told.slice(2), [`one ${b} 1`]);
  s.advance(3 * PHONE_TOLD_MS);
  assert.deepEqual([s.state(b).late, s.told.length], [true, 4], '둘 다 늦으면 더 알리지 않는다');
  // 대화가 도구를 부르면 듣고 있는 것이다. 읽은 것이 끝나면 늦은 것도 처음부터 다시 알린다
  assert.equal(s.r.read()!.row.id, a);
  assert.deepEqual([s.state(a).late, s.state(b).late, s.told.length], [undefined, undefined, 4]);
  s.r.fail(a, 'too dark');
  assert.deepEqual([s.state(a).state, s.state(a).reason, s.told[4]], ['failed', 'too dark', `one ${b} 3`]);
});

test('읽고 30분 동안 답하지 않으면 실패이고 다음 것이 간다. 다시 읽으면 시간이 새로 흐른다. 늦은 답은 받지 않는다', async (t) => {
  const s = stage(t);
  const [a, b] = [s.send(), s.send()];
  s.r.read(a);
  s.advance(PHONE_READ_MS - 1);
  s.r.read(a);
  s.advance(PHONE_READ_MS - 1);
  assert.deepEqual([s.state(a).state, s.told.length], ['read', 1], '읽는 동안 다음 것을 알리지 않는다');
  s.advance(1);
  assert.equal(s.state(a).state, 'failed');
  assert.match(s.state(a).reason, /30 minutes/);
  assert.equal(s.told[1], `one ${b} 1`);
  await assert.rejects(s.r.answer(a, SAY, [], 1000), { reason: 'phone_request_failed' });
  s.advance(30 * DAY + 1);
  assert.equal(s.state(a).state, 'unknown');
});

test('하루 동안 읽지 않은 요청은 실패, 30일 동안 가져가지 않은 답은 삭제, 한 시간 동안 요청이 없는 사진은 삭제다', async (t) => {
  const s = stage(t);
  s.world.chat = null;
  const [a, b] = [s.send(), s.send()];
  s.r.photo({ sha: sha256(jpeg(2)) }, jpeg(2));
  s.advance(59 * MINUTE);
  assert.equal(fs.readdirSync(path.join(s.dir, 'photos')).length, 1);
  s.advance(MINUTE);
  assert.equal(fs.readdirSync(path.join(s.dir, 'photos')).length, 0);
  assert.deepEqual(s.told, []);
  s.r.read(b);
  const heard = s.r.answer(b, SAY, [], 20_000);
  s.advance(20_000);
  assert.equal(await heard, null, '휴대폰이 없으면 20초 뒤에 답을 둔 채 돌아온다');
  s.advance(DAY);
  assert.deepEqual([s.state(a).state, s.state(b).state], ['failed', 'answered']);
  assert.match(s.state(a).reason, /within a day/);
  s.advance(29 * DAY);
  assert.deepEqual(s.state(b), { state: 'unknown' });
  assert.equal(s.files(b), null);
});

test('답이 노트에 맞지 않으면 한 번 더 답하고, 두 번째도 맞지 않으면 실패다. 기다리던 호출이 까닭을 받고, 기다리지 않으면 다시 알린다', async (t) => {
  const s = stage(t);
  const [a, b] = [s.send(), s.send()];
  s.r.read(a);
  const first = s.r.answer(a, SAY, [], 20_000);
  assert.equal(s.r.result({ id: a, answerNo: 1, refused: 'Step 2 has no block' }).head!.state, 'read');
  assert.deepEqual(await first, { kind: 'refused', reason: 'Step 2 has no block' });
  assert.deepEqual([s.state(a).answer, s.state(a).reason], [undefined, undefined], '돌려보낸 답은 다시 주지 않는다');
  const second = s.r.answer(a, SAY, [], 20_000);
  assert.equal(s.state(a).answerNo, 2);
  assert.equal(s.r.result({ id: a, answerNo: 1, refused: 'late' }).head!.state, 'answered', '앞의 답에 대한 말은 새 답을 바꾸지 않는다');
  s.r.result({ id: a, answerNo: 2, refused: 'Still wrong' });
  assert.deepEqual(await second, { kind: 'failed', reason: 'Still wrong' });
  assert.deepEqual([s.state(a).state, s.state(a).reason], ['failed', 'Still wrong']);

  s.r.read(b);
  const gone = s.r.answer(b, SAY, [], 20_000);
  s.advance(20_000);
  await gone;
  const before = s.told.length;
  assert.equal(s.r.result({ id: b, answerNo: 1, refused: 'No block bk9' }).head!.state, 'waiting');
  assert.equal(s.told.length, before + 1, '다시 알린다');
  const again = s.r.read(b)!.row;
  assert.deepEqual([again.refused, again.reason], [1, 'No block bk9']);
});

test('취소: AI 가 일하는 동안이나 답을 기다리는 동안 취소하면 모두 지우고, 그 뒤의 답은 받지 않는다', async (t) => {
  const s = stage(t);
  const [a, b] = [s.send(), s.send()];
  s.r.read(a);
  for (let i = 0; i < 2; i += 1) assert.equal(s.r.cancel({ id: a }).head!.state, 'cancelled');
  assert.deepEqual(s.files(a), ['state.json']);
  await assert.rejects(s.r.answer(a, SAY, [], 1000), { reason: 'phone_request_cancelled' });
  assert.equal(s.r.result({ id: a, answerNo: 1, applied: true }).head!.state, 'cancelled');
  s.r.read(b);
  const heard = s.r.answer(b, SAY, [], 20_000);
  s.r.cancel({ id: b });
  assert.deepEqual(await heard, { kind: 'cancelled' });
  assert.equal(s.r.cancel({ id: 'f'.repeat(24) }).status, 404);
});

test('코어를 다시 켜도 요청, 답, 상태가 그대로다. 이미 알린 것의 번호가 같고, 번호는 줄지 않는다. 쓰다 멈춘 폴더와 끝난 요청의 남은 파일은 지운다', async (t) => {
  const s = stage(t);
  const [a, b, c] = [s.send({ words: 'first' }), s.send(), s.send()];
  s.r.read(b);
  void s.r.answer(b, SAY, [], 20_000);
  s.r.cancel({ id: c });
  const before = s.r.waiting();
  fs.writeFileSync(path.join(s.dir, c, 'request.json'), '{}');
  fs.mkdirSync(path.join(s.dir, 'a'.repeat(24)));
  fs.writeFileSync(path.join(s.dir, 'a'.repeat(24), 'request.json'), '{}');
  s.restart();
  assert.deepEqual(s.r.waiting(), before);
  assert.deepEqual([before!.id, before!.words], [a, 'first']);
  assert.deepEqual([s.state(b).state, s.state(b).answer, s.state(b).answerNo], ['answered', SAY, 1]);
  assert.deepEqual([s.files(c), s.files('a'.repeat(24))], [['state.json'], null]);
  assert.equal(s.r.result({ id: b, answerNo: 1, applied: true }).head!.state, 'done');
  // 깨울 수 없던 동안은 기다린 시간이 아니다
  s.world.reachable = false;
  s.advance(3 * PHONE_TOLD_MS);
  s.world.reachable = true;
  s.r.reached();
  s.advance(PHONE_TOLD_MS - 1);
  assert.equal(s.r.waiting()!.wake, before!.wake);
  s.advance(1);
  assert.equal(s.r.waiting()!.wake, before!.wake + 1);
});

test('받는 대화가 없거나 깨울 수 없으면 기다리고, 대화가 바뀌면 읽던 것도 새 대화에 알린다', (t) => {
  const s = stage(t);
  s.world.chat = null;
  const a = s.send();
  s.advance(60 * MINUTE);
  assert.deepEqual([s.told, s.state(a).late], [[], undefined]);
  s.world.chat = 'one';
  s.r.moved();
  s.r.read();
  s.world.chat = 'two';
  s.r.moved();
  assert.deepEqual(s.told, [`one ${a} 1`, `two ${a} 2`]);
  assert.equal(s.state(a).state, 'waiting');
});

test('새 QR 코드: 앞의 열린 요청과 사진을 모두 지운다', async (t) => {
  const s = stage(t);
  const [a, b] = [s.send(), s.send()];
  s.r.read(a);
  const heard = s.r.answer(a, SAY, [], 20_000);
  s.r.photo({ sha: sha256(jpeg(3)) }, jpeg(3));
  s.r.dropAll();
  assert.deepEqual(await heard, { kind: 'cancelled' });
  assert.deepEqual([s.files(a), s.files(b), fs.readdirSync(path.join(s.dir, 'photos'))], [['state.json'], ['state.json'], []]);
  assert.equal(s.r.waiting(), null);
});

test('한도와 틀린 모양: 기다리는 것 5개, 사진의 형식과 크기와 sha, 요청의 칸마다', (t) => {
  const s = stage(t);
  const photo = (sha: unknown, bytes: Buffer) => s.r.photo({ sha }, bytes).status;
  assert.equal(photo(sha256(jpeg(1)), jpeg(2)), 400, 'sha 가 다르다');
  assert.equal(photo('x', jpeg(1)), 400);
  assert.equal(photo(sha256(Buffer.alloc(0)), Buffer.alloc(0)), 400);
  const png = Buffer.from('\x89PNG\r\n\x1a\n and more', 'latin1');
  assert.equal(photo(sha256(png), png), 415);
  const broken = Buffer.from([0xff, 0xd8, 1, 2, 3]);
  assert.equal(photo(sha256(broken), broken), 415, '크기를 읽지 못하는 JPEG');
  const big = jpeg(1, 3 * 1024 * 1024);
  assert.equal(photo(sha256(big), big), 400);
  assert.deepEqual(fs.existsSync(path.join(s.dir, 'photos')) ? fs.readdirSync(path.join(s.dir, 'photos')) : [], []);

  const bad = (more: object, id?: string) => {
    const q = requestOf(more);
    return s.r.send({ id: id ?? q.id }, q.bytes).status;
  };
  for (const more of [{ words: '' }, { words: '  ' }, { words: 'x'.repeat(10_001) }, { words: 3 }, { noteText: undefined }, { noteVersion: '12' }, { photos: {} }, { photos: [{ sha: '../x', block: 'bk1' }] }, { photos: Array(5).fill({ sha: 'a'.repeat(64), block: 'bk1' }) }, { photos: [{ sha: 'a'.repeat(64), block: '../../x' }] }, { about: 1 }, { blocks: ['bk1', '<x>'] }, { blocks: Array(301).fill('bk1') }, { replyTo: 'x' }, { id: '..' }, { id: 'A'.repeat(24) }]) assert.equal(bad(more), 400, JSON.stringify(more).slice(0, 60));
  assert.equal(bad({}, 'b'.repeat(24)), 400, '머리와 몸의 id 가 다르다');
  assert.equal(s.r.send({ id: 'b'.repeat(24) }, Buffer.from('not json')).status, 400);
  assert.equal(s.r.states({ ids: ['../..'] }).status, 400);
  assert.equal(s.r.states({ ids: Array(21).fill('a'.repeat(24)) }).status, 400);
  assert.equal(s.r.picture({ id: '..', sha: '..' }).status, 404);
  assert.equal(s.r.result({ id: '..' }).status, 404);
  const ids = Array.from({ length: 5 }, () => s.send({ words: 'x'.repeat(10_000) }));
  assert.equal(bad({}), 429);
  s.r.cancel({ id: ids[2] });
  assert.equal(bad({}), 200);
  for (const wrong of [{}, { answerNo: 1 }, { answerNo: 1, applied: true, refused: 'x' }, { answerNo: 1, refused: '' }, { answerNo: '1', applied: true }]) assert.equal(s.r.result({ id: ids[0], ...wrong }).status, 400);
});

test('파일이 모두 200MB 를 넘으면 받지 않고, 비면 다시 받는다', (t) => {
  const s = stage(t);
  const id = s.send();
  const filler = path.join(s.dir, id, 'filler');
  fs.writeFileSync(filler, '');
  fs.truncateSync(filler, 200 * 1024 * 1024);
  assert.equal(s.r.photo({ sha: sha256(jpeg(1)) }, jpeg(1)).status, 500);
  const q = requestOf();
  assert.equal(s.r.send({ id: q.id }, q.bytes).status, 500);
  s.r.cancel({ id });
  assert.equal(s.r.send({ id: q.id }, q.bytes).status, 200);
});
