// 휴대폰 앱의 연결 하나로 묶은 것(phone-link.md): 포트와 비밀 값(link.ts), 요청(requests.ts), 요청을 받는 대화. 코어에 하나다. 받는 대화는 Claude Code 나
// Codex 의 것 하나뿐이고 새로 등록하면 앞의 것과 바뀐다. 코어를 다시 켜도 남는다. Claude Code 대화는 대화창이 닫히면 없어지고, Codex 대화는 깨울 때마다 새
// 세션으로 붙으므로 세션이 닫혀도 남는다. 대화의 번호는 claude:<번호>, codex:<번호> 로 적는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PhoneChat, PhoneView } from '@aic/protocol';
import type { Engine } from '../engine/engine.ts';
import { realClock, type ShowClock } from '../show/show.ts';
import { noteHere } from './guide.ts';
import { PhoneLink, type PhoneAnswer, type PhoneLinkTest } from './link.ts';
import type { PhoneHead } from './message.ts';
import { PhoneRequests } from './requests.ts';

export interface PhoneOptions {
  engine: Engine;
  /** 데이터 폴더. 없으면 켜고 끈 것과 등록한 대화를 메모리에만 둔다. */
  data?: string;
  version: string;
  /** 코어의 포트. */
  corePort: () => number;
  /** 그 대화를 지금 깨울 수 있는가. */
  reachable: (chat: string) => boolean;
  /** 그 대화의 bridge 나 watcher 에게 알릴 것을 다시 읽게 한다. */
  tell: (chat: string) => void;
  /** 받는 대화가 Codex 인데 닿지 않으면 그 watcher 를 다시 켜 본다. */
  revive?: () => void;
  /** 휴대폰 창에 보이는 것이 바뀌었다. */
  onChange: () => void;
  log: (line: string) => void;
  /** 시험이 바꿔 넣는다. */
  test?: PhoneLinkTest & { clock?: ShowClock; /** Codex 의 watcher 가 붙기를 기다리는 시간. */ watchMs?: number };
}

export class Phone {
  readonly requests: PhoneRequests;
  private readonly link: PhoneLink;
  /** 받는 대화를 깨울 수 있다고 마지막으로 본 것. 아직 보지 않았으면 null 이다. */
  private reach: boolean | null = null;

  constructor(private readonly o: PhoneOptions) {
    const dir = o.data === undefined ? null : path.join(o.data, 'phone');
    const clock = o.test?.clock ?? realClock;
    this.link = new PhoneLink({ dir, act: (head, bytes) => this.act(head, bytes), avoid: o.corePort, onChange: o.onChange, log: o.log, now: clock.now, test: o.test });
    this.requests = new PhoneRequests({ dir, chat: () => this.link.chat, reachable: o.reachable, tell: o.tell, clock, log: o.log });
  }

  /** 켜 둔 채로 껐던 포트를 다시 열고, 남은 요청을 이어 본다. */
  async start(): Promise<void> {
    this.requests.pump();
    await this.link.start();
  }

  close(): Promise<void> {
    this.requests.close();
    return this.link.close();
  }

  // ---- 휴대폰 ----

  private act(head: PhoneHead, bytes: Buffer): PhoneAnswer {
    const r = this.requests;
    switch (head.do) {
      case 'hello': {
        r.note = typeof head.note === 'string' && head.note.length <= 40 ? head.note : null;
        const note = noteHere(this.o.engine, r.note);
        return { status: 200, head: { name: os.hostname(), aic: this.o.version, note: note.version, ...(note.problem ? { noteProblem: note.problem } : {}), chat: this.chat() } };
      }
      case 'photo':
        return r.photo(head, bytes);
      case 'send': {
        const a = r.send(head, bytes);
        if (a.status === 200 && this.chat() === 'away') this.o.revive?.();
        return a;
      }
      case 'states': {
        const a = r.states(head);
        return a.status === 200 ? { ...a, head: { chat: this.chat(), ...a.head } } : a;
      }
      case 'picture':
        return r.picture(head);
      case 'cancel':
        return r.cancel(head);
      case 'result':
        return r.result(head);
      default:
        return { status: 404, head: { error: 'AIC on the PC does not know this action. It may be older than the app' } };
    }
  }

  // ---- 받는 대화 ----

  /** ready 는 지금 깨울 수 있음, away 는 등록했지만 닿지 않음, none 은 없음이다. */
  chat(): PhoneChat {
    const chat = this.link.chat;
    return chat === null ? 'none' : this.o.reachable(chat) ? 'ready' : 'away';
  }

  /** 받는 대화의 번호. 없으면 null 이다. */
  get receiver(): string | null {
    return this.link.chat;
  }

  private receive(chat: string | null): void {
    this.link.setChat(chat);
    this.reach = chat === null ? null : this.o.reachable(chat);
  }

  isMine(chat: string | null): boolean {
    return chat !== null && chat === this.link.chat;
  }

  register(chat: string): void {
    if (this.isMine(chat)) return this.requests.again();
    this.receive(chat);
    this.requests.moved();
  }

  /** 등록한 창이 밀린 동안 쓰던 번호(before)를 두고 원래 대화의 번호를 되찾았다(activity/windows.ts). 읽던 요청도 그대로 그 대화의 것이다. */
  adopt(before: string, chat: string): void {
    if (!this.isMine(before)) return;
    this.receive(chat);
    this.requests.again();
  }

  /** Claude Code 의 대화창이 닫혔다. 그 대화가 읽던 요청은 다음에 등록하는 대화가 받는다. */
  ended(chat: string): void {
    if (!this.isMine(chat)) return;
    this.receive(null);
    this.requests.moved();
  }

  /** 깨울 수 있는지가 바뀌었을 수 있다. 그대로면 아무것도 하지 않는다. */
  reachChanged(chat: string): void {
    if (!this.isMine(chat)) return;
    const now = this.o.reachable(chat);
    if (now === this.reach) return;
    this.reach = now;
    if (now) this.requests.reached();
    this.o.onChange();
  }

  // ---- 창 ----

  view(): PhoneView {
    return { ...this.link.view(), chat: this.chat() };
  }

  set(on: boolean): Promise<void> {
    return this.link.set(on);
  }

  renew(): Promise<void> {
    return this.link.renew(() => this.requests.dropAll());
  }
}

/** 요청의 그림을 만들 동안 쓰는 임시 폴더. 끝나면 지운다. */
export async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aic-phone-picture-'));
  try {
    return await fn(dir);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}
