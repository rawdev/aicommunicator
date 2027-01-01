// aic bridge 가 Claude Code 대화를 스스로 깨운다(turn-taking.md 5절). Claude Code 는 자기가 켠 MCP 서버(이 bridge)에도 받은 편지함의 주소와 토큰을 준다.
// 그 대화가 AIC 의 도구를 처음 부르면(다시 연 대화는 기다리는 일이 있으면 열자마자) 코어의 알림을 듣기 시작하고, 이 대화에 온 것(토론의 차례, 질문함의 답, 넘어온 커서, 옮기기 제안, 사람의 선택,
// 시작할 작업의 결과, 휴대폰 앱의 요청)을 짧은 글로 편지함에 넣는다. AI 가 aic watch 를 켜고 다시 켤 일이 없다.
// 코어를 켜지 않고, 코어가 꺼지면 대화가 닫힐 때까지 다시 잇는다. 넣지 못하거나 넣어도 대화가 움직이지 않으면 그만두고, 그 뒤에는 코어가 AI 에게
// aic watch 를 알린다. 움직이지 않아 그만둔 것은 그 대화가 다시 도구를 부르면 한 번 새로 시작한다. 여기의 오류가 bridge 의 메시지 옮기기를 막지 않게 모두 안에서 잡는다. 편지함의 주소와 토큰은 어디에도 적지 않는다.
import type { ChatWatchView } from '@aic/protocol';
import { phoneWakeText, selectionWakeText } from '../../core/src/activity/wake-words.ts';
import { questionWakeText } from '../../core/src/questions/text.ts';
import { turnWakeText } from '../../core/src/turns/text.ts';
import type { ClaudeInbox } from './claude-inbox.ts';
import { followFocus, observeChat, plainId, readChatWakes, readChatWorks, routineWakeText, type BridgeNotice } from './watch.ts';

/** 도구를 부른 작업 가운데 지켜보는 수. 토론이나 받을 답이 있는 작업은 여기에 넣지 않고 늘 더한다. */
export const WATCHED_WORKS_MAX = 5;

/** 편지함의 글로 깨우는 것을 확인한 가장 옛 Claude Code. 더 옛 버전은 MCP 서버에 자기 주소를 주는지 확인하지 않았다. */
const INBOX_CLAUDE_CODE = [2, 1, 327];

/** initialize 의 clientInfo 가 편지함을 써도 되는 Claude Code 인가. */
export function wakesByInbox(client: unknown): boolean {
  const c = client as { name?: unknown; version?: unknown } | null | undefined;
  const v = c?.name === 'claude-code' && typeof c.version === 'string' ? /^(\d+)\.(\d+)\.(\d+)/.exec(c.version) : null;
  if (!v) return false;
  for (const [i, least] of INBOX_CLAUDE_CODE.entries()) if (Number(v[i + 1]) !== least) return Number(v[i + 1]) > least;
  return true;
}

export interface BridgeWakeTiming {
  /** 다시 잇기까지. 이어서 실패하면 다섯 배까지 는다. */
  retryMs: number;
  /** 넣지 못했을 때 한 번 더 넣기까지. */
  resendMs: number;
  /** 넣은 뒤 이만큼 도구 호출이 없으면 듣지 않은 것으로 본다. */
  reactMs: number;
}
const TIMING: BridgeWakeTiming = { retryMs: 2000, resendMs: 1000, reactMs: 5 * 60 * 1000 };

export interface BridgeWakeOptions {
  inbox: ClaudeInbox;
  /** 이 bridge 의 번호(CHAT_HEADER). */
  chat: string;
  /** 이 대화창의 프로세스 번호(PID_HEADER). 지켜보기 연결에도 싣는다. */
  pid?: string;
  /** 이 창의 번호와 켜진 때(WINDOW_HEADER). 다시 열어도 같은 번호를 쓰는 대화에만 있다. */
  window?: string;
  /** bridge 가 메시지를 옮기는 코어의 주소. 코어를 켜지 않고, 꺼져 있으면 null 이다. 이을 때마다 부른다. */
  address: () => string | null;
  /** 이을 때마다 다시 읽는 AI 키. */
  key: () => string | null;
  /** 스스로 그만두었다. bridge 가 머리글을 그만두었다는 것(WAKE_ENDED)으로 바꾼다. */
  onEnd: () => void;
  log: (line: string) => void;
  timing?: Partial<BridgeWakeTiming>;
}

/**
 * 편지함에 넣는 글. 글마다 혼자 읽어도 되게 쓴다. /clear 뒤에도 같은 대화로 이어지고, 일하는 중에 닿을 수 있다. 이 컴퓨터의 사람이
 * 화면에 쓴 말은 따옴표에 넣어 싣고, 이유, 제목, 이름, 다른 사람과 AI 의 글처럼 다른 곳에서 온 글은 싣지 않고 도구로 읽게 한다. id 의 모양이 다르면 null 이고, 그러면 넣지 않는다.
 */
export function bridgeWakeText(w: BridgeNotice): string | null {
  if (!plainId(w.id) || (w.document !== undefined && !plainId(w.document))) return null;
  const work = w.document;
  const open = `If you have not opened work ${work} in this conversation, call describe_document for it first.`;
  const done = 'If you already handled this, do nothing.';
  switch (w.kind) {
    case 'turn':
      return `${turnWakeText(w.document, w.turn)}\n${open}`;
    case 'routine':
      return routineWakeText(w.document, w.id);
    case 'question':
      return `${questionWakeText(w.document, w.questions)}\n${open} ${done}`;
    case 'cursor':
      return `AIC: the person allowed your request ${w.id} for the cursor on work ${work}, so you hold the cursor now. ${open} Continue the change you were asked to make. If nothing is left to do, call any tool of this work with done: true right away so that the person can edit. ${done}`;
    case 'switch':
      return `AIC: switch proposal ${w.id} in work ${work} waits for your answer. ${open} Read the person's changes with read_changes, get the base with read_concept, then answer with answer_switch. ${done}`;
    case 'selection':
      return `${selectionWakeText(work!, w.selection ?? { id: w.id, ...(w.remote ? { remote: true } : {}) }, open)} ${done}`;
    case 'phone':
      return `${phoneWakeText(w.id, w.words)} ${done}`;
    case 'start':
      if (w.status === 'created' && work) return `AIC: the person created work ${work} for the start ${w.id} you opened. Call describe_document for it and start working. ${done}`;
      if (w.status === 'resumed' && work) return `AIC: the person chose the existing work ${work} for the start ${w.id} you opened. Nothing new was created. ${open} Then call read_changes and read_concept. ${done}`;
      if (w.status === 'cancelled') return `AIC: the person cancelled the start ${w.id} you opened. Ask the person what to do. ${done}`;
      return `AIC: the start ${w.id} you opened was closed because another start request came in. Look at start in list_documents. ${done}`;
  }
}

export class BridgeWake {
  private readonly timing: BridgeWakeTiming;
  private readonly stopping = new AbortController();
  private started = false;
  /** 지켜보는 작업과 그것을 멈추는 것. */
  private readonly works = new Map<string, AbortController>();
  /** 이 대화가 쓴 작업. 나중 것이 앞이다. 코어를 다시 켜도 이어 지켜본다. */
  private used: string[] = [];
  /** 넣었거나 넣고 있는 알림의 열쇠. 작업들이 함께 쓴다. */
  private readonly taken = new Set<string>();
  /** 넣기는 하나씩 한다. */
  private line: Promise<void> = Promise.resolve();
  /** 넣은 뒤 도구 호출을 기다리는 시간. */
  private waitingCall: ReturnType<typeof setTimeout> | null = null;
  /** 그 시간 사이에 다른 알림도 넣었는가. */
  private sentMeanwhile = false;
  private quiet = 0;
  /** 넣은 알림에 도구 호출이 없어 그만두었다. 긴 일을 하느라 부르지 못했을 수 있다. 그 대화가 다시 도구를 부르면 bridge 가 한 번 새로 시작한다. */
  unheard = false;
  private startAgain: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly o: BridgeWakeOptions) {
    this.timing = { ...TIMING, ...o.timing };
  }

  /** 대화가 도구를 불렀다. 처음이면 지켜보기를 시작한다. 코어로 그 요청을 보내기 바로 앞에 부른다. */
  called(): void {
    this.quiet = 0;
    this.sentMeanwhile = false;
    if (this.waitingCall) clearTimeout(this.waitingCall);
    this.waitingCall = null;
    this.begin();
  }

  /**
   * 대화창을 열었다. 다시 연 대화에 이미 일이 있으면(도는 토론, 전할 답이나 답을 기다리는 질문, 이 대화가 연 시작, 받겠다고 고른 작업) 도구를 부르지 않아도 지켜보기를 시작해 닫힌 동안 온 것을 받는다.
   * AIC 를 쓴 적이 없거나 할 일이 없는 대화는 첫 도구 호출을 기다린다.
   */
  async opened(): Promise<void> {
    for (let wait = this.timing.retryMs; !this.started && !this.stopped; wait = Math.min(wait * 2, this.timing.retryMs * 5)) {
      try {
        const url = this.o.address();
        const key = this.o.key();
        if (url !== null && key !== null) {
          const v = await readChatWorks({ url, key, chat: this.o.chat, pid: this.o.pid, window: this.o.window, signal: this.stopping.signal });
          if (v?.due.length || v?.open) this.begin();
          return;
        }
      } catch {
        // 코어가 막 켜지는 중일 수 있다
      }
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  private begin(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    const { address, key, chat, pid, window } = this.o;
    followFocus(
      { url: address, key, chat, pid, window, signal: this.stopping.signal, retryMs: this.timing.retryMs },
      {
        works: (v) => this.watch(v),
        start: () => void this.readStart(),
        known: (yes) => {
          if (!yes) this.end('the AIC core is an older version or runs on another computer');
        },
      },
    ).catch(() => this.end('watching the core failed'));
  }

  private get stopped(): boolean {
    return this.stopping.signal.aborted;
  }

  /** 대화창이 닫혔다. */
  stop(): void {
    this.stopping.abort();
    if (this.waitingCall) clearTimeout(this.waitingCall);
    if (this.startAgain) clearTimeout(this.startAgain);
  }

  private end(why: string): void {
    if (this.stopped) return;
    this.stop();
    this.o.onEnd();
    this.o.log(`AIC does not wake this chat by itself any more: ${why}`);
  }

  // ---- 지켜볼 작업 ----

  private watch(v: ChatWatchView): void {
    if (this.stopped) return;
    this.used = [...new Set([...v.works, ...this.used])].slice(0, WATCHED_WORKS_MAX);
    const wanted = new Set([...this.used, ...v.due]);
    for (const [document, stop] of this.works) {
      if (wanted.has(document)) continue;
      this.works.delete(document);
      stop.abort();
    }
    for (const document of wanted) if (!this.works.has(document)) this.observe(document);
  }

  private observe(document: string): void {
    const stop = new AbortController();
    this.works.set(document, stop);
    const { address, key, chat, pid, window } = this.o;
    observeChat(
      { url: address, key, chat, pid, window, document, retryMs: this.timing.retryMs, signal: AbortSignal.any([this.stopping.signal, stop.signal]) },
      { wakes: (wakes) => this.take(wakes), unsent: (wakes) => wakes.some((w) => !this.taken.has(w.key)) },
    )
      .then((r) => {
        if (this.stopped || stop.signal.aborted) return;
        if (r.code === 3) return this.end('the AIC core is an older version');
        // 코어가 없는 작업이나 휴지통의 작업이라고 답했다. 다시 살아나 도구를 부르면 코어의 목록으로 돌아온다
        this.used = this.used.filter((d) => d !== document);
        if (this.works.get(document) === stop) this.works.delete(document);
      })
      .catch(() => this.end('watching the core failed'));
  }

  /** 이 대화가 연 시작할 작업의 결과와 휴대폰의 요청. 아직 쓴 작업이 없어도 기다린다. 읽지 못하면 곧 다시 읽는다. */
  private async readStart(): Promise<void> {
    if (this.startAgain) clearTimeout(this.startAgain);
    this.startAgain = null;
    try {
      const wakes = await this.read(undefined);
      this.take(wakes);
    } catch {
      if (!this.stopped) this.startAgain = setTimeout(() => void this.readStart(), this.timing.retryMs);
    }
  }

  private async read(document: string | undefined, takeStart = false): Promise<BridgeNotice[]> {
    const url = this.o.address();
    const key = this.o.key();
    if (url === null || key === null) throw new Error('The core is not up yet');
    return readChatWakes({ url, key, chat: this.o.chat, window: this.o.window, ...(document === undefined ? {} : { document }), takeStart, signal: this.stopping.signal });
  }

  // ---- 넣기 ----

  private take(wakes: BridgeNotice[]): void {
    for (const w of wakes) {
      if (this.stopped || this.taken.has(w.key)) continue;
      this.taken.add(w.key);
      this.line = this.line.then(() => this.put(w)).catch(() => this.end('a notice could not be put into the chat'));
    }
  }

  private async put(w: BridgeNotice): Promise<void> {
    if (this.stopped) return;
    // 줄에서 기다리는 사이에 처리됐거나 바뀌었을 수 있다. 맞지 않거나 읽지 못했으면 놓는다. 아직 온 것이면 다시 읽을 때 새로 넣는다
    const now = await this.read(w.kind === 'start' ? undefined : w.document).then(
      (wakes) => wakes.find((x) => x.key === w.key),
      () => {
        if ((w.kind === 'start' || w.kind === 'phone') && !this.stopped) this.startAgain ??= setTimeout(() => void this.readStart(), this.timing.retryMs);
        return undefined;
      },
    );
    if (this.stopped) return;
    if (!now) return void this.taken.delete(w.key);
    const text = bridgeWakeText(now);
    // 모양이 다른 id 는 글로 만들지 않는다. 열쇠는 그대로 두어 되풀이하지 않는다
    if (text === null) return;
    if (!(await this.o.inbox.send(text))) {
      await new Promise((r) => setTimeout(r, this.timing.resendMs));
      if (this.stopped) return;
      if (!(await this.o.inbox.send(text))) {
        this.taken.delete(w.key);
        return this.end('the inbox of this chat did not take a notice');
      }
    }
    // 작업이 없는 결과(취소)는 그 작업을 열어 받았다고 알 수 없다. 여기서 가져가지 않으면 대화를 다시 열 때마다 같은 글이 온다
    if (now.kind === 'start' && !now.document) await this.read(undefined, true).catch(() => undefined);
    if (this.stopped) return;
    // 휴대폰의 요청은 코어가 따로 두 번까지 알리고 늦음으로 둔다. 그것으로 이 대화가 듣지 않는다고 보면 토론과 작업의 알림까지 끊긴다
    if (w.kind === 'phone') return;
    if (this.waitingCall) this.sentMeanwhile = true;
    else this.awaitCall();
  }

  /**
   * 넣은 뒤 도구 호출을 기다린다. 기다리는 사이에 넣은 알림은 몇 개든 한 번으로 보고, 이 시간이 지난 뒤 새로 기다린다. 코어가 차례를 다시 깨우는
   * 간격(TURN_REMIND_MS)이 이 시간과 같아, 그것을 빼면 듣지 않는 편지함을 놓친다.
   */
  private awaitCall(): void {
    this.sentMeanwhile = false;
    this.waitingCall = setTimeout(() => {
      this.waitingCall = null;
      this.quiet += 1;
      if (this.quiet >= 2) {
        this.unheard = true;
        this.end('the chat did not call a tool after two notices');
      } else if (this.sentMeanwhile) this.awaitCall();
    }, this.timing.reactMs);
  }
}
