// 휴대폰 앱이 보낸 요청과 그 답(phone-link.md 3절, rawdev 2026-12-25). 요청마다 데이터 폴더의 phone 아래에 폴더 하나를 두고, 작업의 저장소와 내보내기에는
// 넣지 않는다. 끝나면 말, 사진, 그림, 답을 지우고 id 만 한동안 두어 같은 요청을 두 번 맡지 않는다. 한 번에 하나씩, 오래된 것부터 대화에 알린다. 노트에
// 넣을 수 있는 답인지는 노트를 가진 앱이 보고, 여기서는 모양과 크기만 본다.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WaitingPhone } from '@aic/protocol';
import { AicError } from '../engine/engine.ts';
import { jpegDimensions } from '../files/detect.ts';
import type { ShowClock } from '../show/show.ts';
import { writeOwn, type PhoneAnswer } from './link.ts';
import type { PhoneHead } from './message.ts';

const MB = 1024 * 1024;
export const PHONE_PHOTO_MAX = 3 * MB;
export const PHONE_PICTURE_MAX = 3 * MB;
export const PHONE_PICTURES_MAX = 4;
const WAITING_MAX = 5;
const PHOTOS_MAX = 4;
const ALL_FILES_MAX = 200 * MB;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** 대화가 읽지 않으면 한 번 더 알리고, 다시 이만큼 지나면 늦음으로 두고 다음 것을 알린다. */
export const PHONE_TOLD_MS = 5 * MINUTE;
/** 대화가 바빠 넣지 못하는 동안 알린 때를 새로 적는 간격. */
const BUSY_SAVE_MS = MINUTE;
/** 읽고 답하지 않으면 실패로 본다. */
export const PHONE_READ_MS = 30 * MINUTE;
const PHOTO_KEEP_MS = 60 * MINUTE;
const UNREAD_KEEP_MS = DAY;
const ANSWER_KEEP_MS = 30 * DAY;
/** 끝난 id 를 두는 때. 실패한 까닭은 휴대폰이 나중에 와서 읽으므로 답만큼 둔다. */
const ENDED_KEEP_MS = DAY;

export type PhoneState = 'waiting' | 'read' | 'answered' | 'done' | 'failed' | 'cancelled';
const ENDED: readonly PhoneState[] = ['done', 'failed', 'cancelled'];
const OPEN: readonly PhoneState[] = ['waiting', 'read', 'answered'];

/** 휴대폰이 보낸 요청의 JSON. */
export interface PhoneRequest {
  id: string;
  words: string;
  noteText: string;
  noteVersion: string;
  photos: { sha: string; block: string }[];
  about?: string;
  blocks: string[];
  replyTo?: string;
}

export interface PhonePicture {
  name: string;
  sha: string;
  type: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
}
export interface PhoneReply {
  say?: string;
  steps?: { op: string; input: Record<string, unknown>; as?: string }[];
  pictures?: PhonePicture[];
}

/** 요청 하나의 상태(state.json). since 는 지금 상태가 된 때이고, read 면 마지막으로 읽은 때다. */
export interface PhoneRow {
  id: string;
  state: PhoneState;
  times: Partial<Record<PhoneState, number>>;
  since: number;
  /** 휴대폰의 aic.note 버전. */
  note: string | null;
  answerNo: number;
  answer?: PhoneReply;
  /** 답이 노트에 맞지 않아 앱이 돌려보낸 수. */
  refused: number;
  /** 실패한 까닭이나 앱이 마지막 답을 돌려보낸 까닭. */
  reason?: string;
  /** 대화에 두 번 알렸는데 읽지 않았다. */
  late?: true;
  /** 알린 수와 마지막으로 알린 때. 처음부터 다시 알리면 told 는 0 이 되고, wake 는 줄지 않는다. 깨우는 쪽이 같은 알림을 한 번만 넣는 데 쓴다. */
  told: number;
  toldAt: number;
  wake: number;
}

export type PhoneResult = { kind: 'done' } | { kind: 'refused'; reason: string } | { kind: 'failed'; reason: string } | { kind: 'cancelled' };

export interface PhoneRequestsOptions {
  /** 데이터 폴더의 phone 폴더. null 이면 임시 폴더이고 끌 때 지운다. */
  dir: string | null;
  /** 요청을 받는 대화. 없으면 null 이다. */
  chat: () => string | null;
  /** 그 대화를 지금 깨울 수 있는가. */
  reachable: (chat: string) => boolean;
  /** 그 대화의 bridge 나 watcher 에게 알릴 것을 다시 읽게 한다. */
  tell: (chat: string) => void;
  clock: ShowClock;
  log: (line: string) => void;
}

const ID = /^[0-9a-f]{24}$/;
const SHA = /^[0-9a-f]{64}$/;
const BLOCK = /^[A-Za-z0-9_-]{1,40}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const matches = (re: RegExp, v: unknown): v is string => typeof v === 'string' && re.test(v);
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max;
const refusal = (status: number, error: string): PhoneAnswer => ({ status, head: { error } });
export const shaOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export class PhoneRequests {
  private readonly dir: string;
  private readonly rows = new Map<string, PhoneRow>();
  /** 아직 요청에 붙지 않은 사진과 받은 때. */
  private readonly photos = new Map<string, number>();
  /** 휴대폰의 답을 기다리는 answer 호출. */
  private readonly waiters = new Map<string, (r: PhoneResult) => void>();
  private timer: (() => void) | null = null;
  private closed = false;
  /** 휴대폰의 aic.note 버전. 마지막 hello 가 알린다. */
  note: string | null = null;

  constructor(private readonly o: PhoneRequestsOptions) {
    this.dir = o.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'aic-phone-'));
    this.load();
  }

  private folder = (id: string) => path.join(this.dir, id);
  private photoFile = (sha: string) => path.join(this.dir, 'photos', `${sha}.jpg`);
  /** 요청의 사진 하나. AI 에게 경로를 준다. */
  photoOf = (id: string, sha: string) => path.join(this.folder(id), `${sha}.jpg`);
  private pictureOf = (id: string, sha: string) => path.join(this.folder(id), `picture-${sha}`);

  /** 켤 때 폴더를 읽는다. 상태를 읽지 못하는 폴더(쓰다 멈춘 것)는 지운다. 휴대폰이 다시 보낸다. */
  private load(): void {
    if (!fs.existsSync(this.dir)) return;
    const found: PhoneRow[] = [];
    for (const name of fs.readdirSync(this.dir)) {
      if (!ID.test(name)) continue;
      try {
        const row = JSON.parse(fs.readFileSync(path.join(this.folder(name), 'state.json'), 'utf8')) as PhoneRow;
        if (row.id !== name || ![...OPEN, ...ENDED].includes(row.state) || !isObject(row.times) || !Number.isFinite(row.since)) throw new Error('unknown format');
        if (OPEN.includes(row.state)) this.request(name);
        else this.clean(name);
        found.push(row);
      } catch (e) {
        this.o.log(`A phone request could not be read and was removed (${(e as NodeJS.ErrnoException).code ?? 'damaged'})`);
        fs.rmSync(this.folder(name), { recursive: true, force: true });
      }
    }
    for (const row of found.sort((a, b) => (a.times.waiting ?? 0) - (b.times.waiting ?? 0))) this.rows.set(row.id, row);
    const loose = path.join(this.dir, 'photos');
    if (fs.existsSync(loose)) for (const name of fs.readdirSync(loose)) {
      if (SHA.test(name.slice(0, -4))) this.photos.set(name.slice(0, -4), fs.statSync(path.join(loose, name)).mtimeMs);
      else fs.rmSync(path.join(loose, name), { force: true });
    }
  }

  close(): void {
    this.closed = true;
    this.timer?.();
    this.timer = null;
    for (const [id, done] of [...this.waiters]) if (this.waiters.delete(id)) done({ kind: 'failed', reason: 'AIC is stopping' });
    if (this.o.dir === null) fs.rmSync(this.dir, { recursive: true, force: true });
  }

  // ---- 상태 ----

  /** 파일에 적은 뒤에 바꾼다. 적지 못하면 던지고 앞의 상태 그대로다. */
  private put(row: PhoneRow, change: Partial<PhoneRow> & { state?: PhoneState } = {}): PhoneRow {
    const now = this.o.clock.now();
    const next: PhoneRow = { ...row, ...change };
    if (change.state) {
      next.since = now;
      // 답이 돌아와 다시 기다리게 되어도 처음 받은 때를 남긴다
      next.times = { ...row.times, [change.state]: change.state === 'waiting' ? row.times.waiting ?? now : now };
      if (change.state !== 'waiting') delete next.late;
      if (change.state !== 'answered') delete next.answer;
    }
    writeOwn(path.join(this.folder(row.id), 'state.json'), next);
    this.rows.set(row.id, next);
    if (change.state && ENDED.includes(change.state)) this.clean(row.id);
    return next;
  }

  /** 상태만 남기고 그 요청의 말, 사진, 그림을 지운다. 지우지 못한 것은 다음에 켤 때 다시 지운다. */
  private clean(id: string): void {
    for (const name of fs.readdirSync(this.folder(id))) {
      if (name === 'state.json') continue;
      try {
        fs.rmSync(path.join(this.folder(id), name), { force: true });
      } catch (e) {
        this.o.log(`Could not delete a file of a finished phone request: ${(e as NodeJS.ErrnoException).code ?? 'unknown'}`);
      }
    }
  }

  /** 요청을 끝내고, 답을 기다리던 호출에 알린다. */
  private end(row: PhoneRow, state: 'done' | 'failed' | 'cancelled', reason?: string): PhoneRow {
    const next = this.put(row, { state, reason });
    this.settle(row.id, state === 'failed' ? { kind: 'failed', reason: reason! } : { kind: state });
    return next;
  }

  private settle(id: string, r: PhoneResult): void {
    const done = this.waiters.get(id);
    this.waiters.delete(id);
    done?.(r);
  }

  private count = (states: readonly PhoneState[]) => [...this.rows.values()].filter((r) => states.includes(r.state)).length;

  /** 모든 요청과 사진의 크기. */
  private full(more: number): boolean {
    let size = more;
    const add = (dir: string) => {
      for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
        if (e.isDirectory()) add(path.join(dir, e.name));
        else size += fs.statSync(path.join(dir, e.name)).size;
      }
    };
    add(this.dir);
    return size > ALL_FILES_MAX;
  }

  private request(id: string): PhoneRequest {
    return JSON.parse(fs.readFileSync(path.join(this.folder(id), 'request.json'), 'utf8')) as PhoneRequest;
  }

  // ---- 휴대폰이 하는 일 ----

  photo(head: PhoneHead, bytes: Buffer): PhoneAnswer {
    if (!matches(SHA, head.sha)) return refusal(400, 'sha is the SHA-256 of the photo in hex');
    if (bytes.length === 0 || bytes.length > PHONE_PHOTO_MAX) return refusal(400, 'A photo has at most 3 MB');
    if (shaOf(bytes) !== head.sha) return refusal(400, 'sha does not match the photo');
    if (!this.photos.has(head.sha)) {
      if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return refusal(415, 'A photo is a JPEG');
      if (this.full(bytes.length)) return refusal(500, 'The phone folder of AIC on the PC is full');
      const file = this.photoFile(head.sha);
      const tmp = `${file}.tmp`;
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      try {
        fs.writeFileSync(tmp, bytes, { mode: 0o600 });
        if (!jpegDimensions(tmp)) return refusal(415, 'A photo is a JPEG');
        fs.renameSync(tmp, file);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
    this.photos.set(head.sha, this.o.clock.now());
    this.pump();
    return { status: 200 };
  }

  send(head: PhoneHead, bytes: Buffer): PhoneAnswer {
    const known = matches(ID, head.id) ? this.rows.get(head.id) : undefined;
    if (known) return { status: 200, head: { state: known.state } };
    const q = readRequest(bytes);
    if (typeof q === 'string') return refusal(400, q);
    if (q.id !== head.id) return refusal(400, 'id of the head and of the request differ');
    if (this.count(['waiting', 'read']) >= WAITING_MAX) return refusal(429, `${WAITING_MAX} requests are waiting already`);
    const shas = [...new Set(q.photos.map((p) => p.sha))];
    if (!shas.every((sha) => this.photos.has(sha))) return refusal(409, 'Send the photo first');
    if (this.full(bytes.length)) return refusal(500, 'The phone folder of AIC on the PC is full');
    const now = this.o.clock.now();
    fs.mkdirSync(this.folder(q.id), { recursive: true, mode: 0o700 });
    try {
      for (const sha of shas) fs.copyFileSync(this.photoFile(sha), this.photoOf(q.id, sha));
      writeOwn(path.join(this.folder(q.id), 'request.json'), q);
      this.put({ id: q.id, state: 'waiting', times: { waiting: now }, since: now, note: this.note, answerNo: 0, refused: 0, told: 0, toldAt: 0, wake: 0 });
    } catch (e) {
      fs.rmSync(this.folder(q.id), { recursive: true, force: true });
      throw e;
    }
    for (const sha of shas) this.dropPhoto(sha);
    this.pump();
    return { status: 200, head: { state: 'waiting' } };
  }

  private dropPhoto(sha: string): void {
    this.photos.delete(sha);
    fs.rmSync(this.photoFile(sha), { force: true });
  }

  states(head: PhoneHead): PhoneAnswer {
    if (!Array.isArray(head.ids) || head.ids.length > 20 || !head.ids.every((id) => matches(ID, id))) return refusal(400, 'ids is a list of at most 20 ids');
    return { status: 200, head: { requests: Object.fromEntries((head.ids as string[]).map((id) => [id, this.seen(id)])) } };
  }

  private seen(id: string): PhoneHead {
    const r = this.rows.get(id);
    if (!r) return { state: 'unknown' };
    return {
      state: r.state,
      times: r.times,
      ...(r.answer ? { answerNo: r.answerNo, answer: r.answer } : {}),
      ...(r.state === 'failed' ? { reason: r.reason } : {}),
      ...(r.late ? { late: true } : {}),
    };
  }

  picture(head: PhoneHead): PhoneAnswer {
    const row = matches(ID, head.id) ? this.rows.get(head.id) : undefined;
    const pic = row?.answer?.pictures?.find((p) => p.sha === head.sha);
    if (!row || !pic) return refusal(404, 'There is no such picture');
    return { status: 200, head: { type: pic.type }, bytes: fs.readFileSync(this.pictureOf(row.id, pic.sha)) };
  }

  cancel(head: PhoneHead): PhoneAnswer {
    let row = matches(ID, head.id) ? this.rows.get(head.id) : undefined;
    if (!row) return refusal(404, 'There is no such request');
    if (OPEN.includes(row.state)) {
      row = this.end(row, 'cancelled');
      this.pump();
    }
    return { status: 200, head: { state: row.state } };
  }

  result(head: PhoneHead): PhoneAnswer {
    let row = matches(ID, head.id) ? this.rows.get(head.id) : undefined;
    if (!row) return refusal(404, 'There is no such request');
    if (!Number.isInteger(head.answerNo) || (head.applied === true) === (head.refused !== undefined) || (head.refused !== undefined && !isText(head.refused, 2000))) return refusal(400, 'result needs answerNo, and applied: true or the reason in refused');
    // 앞의 답에 대한 말이 늦게 오면 아무것도 바꾸지 않는다
    if (row.state !== 'answered' || head.answerNo !== row.answerNo) return { status: 200, head: { state: row.state } };
    if (head.applied === true) row = this.end(row, 'done');
    else row = this.refuse(row, head.refused as string);
    this.pump();
    return { status: 200, head: { state: row.state } };
  }

  /** 답이 노트에 맞지 않았다. 처음이면 AI 가 한 번 더 답한다. 기다리는 answer 호출이 있으면 그 호출이 까닭을 받고, 없으면 다시 알린다. */
  private refuse(row: PhoneRow, reason: string): PhoneRow {
    if (row.refused > 0) return this.end({ ...row, refused: row.refused + 1 }, 'failed', reason);
    const heard = this.waiters.has(row.id);
    const next = this.put(row, { state: heard ? 'read' : 'waiting', refused: 1, reason, told: 0 });
    for (const p of row.answer?.pictures ?? []) fs.rmSync(this.pictureOf(row.id, p.sha), { force: true });
    this.settle(row.id, { kind: 'refused', reason });
    return next;
  }

  /** 새 QR 코드를 만들었다. 앞의 비밀 값으로 온 것을 모두 지운다. */
  dropAll(): void {
    for (const row of [...this.rows.values()]) if (OPEN.includes(row.state)) this.end(row, 'cancelled');
    for (const sha of [...this.photos.keys()]) this.dropPhoto(sha);
    this.pump();
  }

  // ---- 대화가 하는 일(phone_request) ----

  /** 대화가 맡은 요청. id 를 빼면 가장 오래 기다린 것이고, 없으면 읽다 만 것이다. 읽은 것으로 적는다. */
  read(id?: string): { row: PhoneRow; request: PhoneRequest } | null {
    this.awake();
    const open = [...this.rows.values()];
    const row = id === undefined ? open.find((r) => r.state === 'waiting') ?? open.find((r) => r.state === 'read') : this.openRow(id, ['waiting', 'read']);
    if (!row) return null;
    const request = this.request(row.id);
    const next = this.put(row, { state: 'read' });
    this.pump();
    return { row: next, request };
  }

  private openRow(id: string, states: readonly PhoneState[]): PhoneRow {
    const row = this.rows.get(id);
    if (!row) throw new AicError('TARGET_NOT_FOUND', `There is no phone request ${JSON.stringify(id.slice(0, 40))}`, 'phone_request_unknown');
    if (states.includes(row.state)) return row;
    const why = {
      cancelled: 'The person cancelled this request in the phone app. Do nothing more for it',
      done: 'The answer to this request is in the note already. Do nothing more for it',
      failed: `This request has failed (${row.reason ?? ''}). It takes no answer any more. The person can send it again`,
      answered: 'This request already has an answer that the phone has not taken yet. Do nothing more for it',
      waiting: '',
      read: '',
    }[row.state];
    throw new AicError('INVALID_STATE', why, `phone_request_${row.state}`);
  }

  /** answer 와 fail 을 부르기 전에 그 요청이 아직 답을 기다리는지 본다. */
  answerable(id: string): PhoneRow {
    this.awake();
    return this.openRow(id, ['waiting', 'read']);
  }

  /** 답을 두고, 휴대폰이 어떻게 했는지 waitMs 까지 기다린다. 그 안에 오지 않으면 null 이고 답은 남아 있다. files 는 그림마다 복사해 둔 파일이다. */
  async answer(id: string, reply: PhoneReply, files: string[], waitMs: number): Promise<PhoneResult | null> {
    const row = this.answerable(id);
    if (this.full(files.reduce((sum, f) => sum + fs.statSync(f).size, 0))) throw new AicError('RESOURCE_LIMIT', 'The phone folder of AIC is full. Answer without pictures', 'phone_folder_full');
    files.forEach((file, i) => fs.copyFileSync(file, this.pictureOf(id, reply.pictures![i].sha)));
    this.put(row, { state: 'answered', answerNo: row.answerNo + 1, answer: reply });
    const heard = new Promise<PhoneResult | null>((done) => {
      const stop = this.o.clock.later(() => {
        this.waiters.delete(id);
        done(null);
      }, waitMs);
      this.waiters.set(id, (r) => {
        stop();
        done(r);
      });
    });
    this.pump();
    return heard;
  }

  fail(id: string, reason: string): void {
    this.end(this.answerable(id), 'failed', reason);
    this.pump();
  }

  /** 받는 대화가 바뀌었거나 닫혔다. 읽던 것은 다시 기다리게 하고 모두 다시 알린다. */
  moved(): void {
    for (const row of [...this.rows.values()]) if (row.state === 'read') this.put(row, { state: 'waiting' });
    this.again();
  }

  /** 기다리는 것을 모두 처음부터 다시 알린다. */
  again(): void {
    this.awake();
    this.pump();
  }

  /** 대화가 도구를 불렀으니 듣고 있다. 두 번 알린 것도 다시 알린다. */
  private awake(): void {
    for (const row of [...this.rows.values()]) if (row.state === 'waiting' && row.told > 0) this.put(row, { told: 0, late: undefined });
  }

  /** 그 대화를 깨울 수 있게 됐다. 깨울 수 없던 동안은 기다린 시간으로 보지 않는다. */
  reached(): void {
    for (const row of [...this.rows.values()]) if (row.state === 'waiting' && row.told > 0 && !row.late) this.put(row, { toldAt: this.o.clock.now() });
    this.pump();
  }

  // ---- 알리기와 한도 ----

  /** 지금 알린 요청 하나. */
  private told(): PhoneRow | undefined {
    return [...this.rows.values()].find((r) => r.state === 'waiting' && r.told > 0 && !r.late);
  }

  /**
   * 대화가 바빠 watcher 가 알림을 아직 넣지 못했다고 한다(Codex). 그동안은 대화가 읽지 않은 시간으로 보지 않는다. 보면 긴 일을 하는 동안 온 요청이 늦음이
   * 되고, 대화가 쉬게 되어도 알리지 않는다. 기다리는 동안 되풀이해 불리므로 파일에는 이따금 적는다.
   */
  busy(): void {
    const row = this.told();
    const now = this.o.clock.now();
    if (row && now - row.toldAt >= BUSY_SAVE_MS) this.put(row, { toldAt: now });
  }

  /** bridge 나 watcher 가 읽을 알림. 지금 알린 요청 하나이고 없으면 null 이다. */
  waiting(): WaitingPhone | null {
    const row = this.told();
    return row ? { id: row.id, wake: row.wake, words: this.request(row.id).words } : null;
  }

  /** 지나간 시간을 맞추고 다음에 알릴 것을 알린다. 무엇이든 바뀔 때와 다음 때가 됐을 때 부른다. */
  pump(): void {
    if (this.closed) return;
    this.timer?.();
    this.timer = null;
    const now = this.o.clock.now();
    let next = Infinity;
    /** 그때가 됐는가. 아니면 그때 다시 본다. */
    const due = (at: number) => {
      if (now >= at) return true;
      next = Math.min(next, at);
      return false;
    };
    try {
      for (const [sha, at] of [...this.photos]) if (due(at + PHOTO_KEEP_MS)) this.dropPhoto(sha);
      for (const row of [...this.rows.values()]) {
        if (row.state === 'waiting' && due(row.since + UNREAD_KEEP_MS)) this.end(row, 'failed', 'The AI on the PC did not read this within a day');
        else if (row.state === 'read' && due(row.since + PHONE_READ_MS)) this.end(row, 'failed', 'The AI on the PC read this but did not answer within 30 minutes');
        else if (due(row.since + (row.state === 'answered' || row.state === 'failed' ? ANSWER_KEEP_MS : ENDED.includes(row.state) ? ENDED_KEEP_MS : Infinity))) {
          this.rows.delete(row.id);
          fs.rmSync(this.folder(row.id), { recursive: true, force: true });
        }
      }
      const chat = this.o.chat();
      const rows = [...this.rows.values()];
      if (chat && this.o.reachable(chat) && !rows.some((r) => r.state === 'read')) {
        for (const row of rows) {
          if (row.state !== 'waiting' || row.late) continue;
          if (row.told > 0 && !due(row.toldAt + PHONE_TOLD_MS)) break;
          if (row.told < 2) {
            this.put(row, { told: row.told + 1, toldAt: now, wake: row.wake + 1 });
            next = Math.min(next, now + PHONE_TOLD_MS);
            this.o.tell(chat);
            break;
          }
          this.put(row, { late: true });
        }
      }
    } catch (e) {
      // 디스크가 가득 찬 것처럼 잠깐인 것일 수 있다. 조금 뒤에 다시 본다
      this.o.log(`Could not update the phone requests: ${(e as NodeJS.ErrnoException).code ?? 'unknown'}`);
      next = now + MINUTE;
    }
    if (next < Infinity) this.timer = this.o.clock.later(() => this.pump(), Math.min(next - now, DAY));
  }
}

/** 요청의 JSON 을 본다. 틀리면 까닭의 글이다. 모르는 칸은 버린다. */
function readRequest(bytes: Buffer): PhoneRequest | string {
  let q: unknown;
  try {
    q = JSON.parse(bytes.toString('utf8'));
  } catch {
    return 'The request is not JSON';
  }
  if (!isObject(q)) return 'The request is not JSON';
  const { id, words, noteText, noteVersion, photos = [], about, blocks = [], replyTo } = q;
  if (!matches(ID, id)) return 'id is 24 characters of 0-9 and a-f';
  if (!isText(words, 10_000)) return 'words has 1 to 10,000 characters';
  if (typeof noteText !== 'string') return 'noteText is the note as text';
  if (!matches(/^h\d{1,9}$/, noteVersion)) return 'noteVersion looks like h12';
  if (!Array.isArray(photos) || photos.length > PHOTOS_MAX || !photos.every((p) => isObject(p) && matches(SHA, p.sha) && matches(BLOCK, p.block))) return 'photos is a list of at most 4 { sha, block }';
  if (about !== undefined && typeof about !== 'string') return 'about is text';
  if (!Array.isArray(blocks) || blocks.length > 300 || !blocks.every((b) => matches(BLOCK, b))) return 'blocks is a list of at most 300 block ids';
  if (replyTo !== undefined && !matches(ID, replyTo)) return 'replyTo is the id of an earlier request';
  return { id, words, noteText, noteVersion, photos: photos.map((p) => ({ sha: p.sha, block: p.block })), ...(about === undefined ? {} : { about }), blocks: blocks as string[], ...(replyTo === undefined ? {} : { replyTo }) };
}
