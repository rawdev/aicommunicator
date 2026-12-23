// 시작 창(start-app.md). 사람이 쓸 AI 앱과 대화를 고르면 그 앱을 열고, AI 가 start_work 를 부른 것을 알린다. 앱 찾기, 등록, 주소 열기, Codex 의 대화
// 목록은 코어를 켠 쪽(aic)이 준다. 이 컴퓨터의 사람만 부른다(server.ts 가 먼저 가린다).
import { randomUUID } from 'node:crypto';
import { AicError } from '../engine/engine.ts';
import { readSettings, writeSettings } from '../settings/language.ts';
import { codexChatAddress, isStartApp, isStartChoice, newChatAddress, startLine, type StartApp, type StartChoice, type StartRoute } from './address.ts';
import type { CodexSent, LaunchNotices, LaunchSent } from './notices.ts';

/** 이 컴퓨터의 앱 하나. */
export interface StartAppState {
  /** 앱이나 명령이 이 컴퓨터에 있는가. */
  installed: boolean;
  /** AIC 가 그 앱에 등록되어 있는가. */
  registered: boolean;
  /** 새 대화를 여는 방법. 앱 없이 명령만 있으면 null 이고, 사람이 대화를 직접 연다. */
  route: StartRoute | null;
}

/** 전에 쓰던 Codex 대화. title 은 이 컴퓨터의 시작 창에만 보인다. */
export interface CodexChat {
  id: string;
  title: string;
  /** ISO 시각. */
  updatedAt: string | null;
}

/** 코어를 켠 쪽이 주는 것. 시험은 바꿔 넣는다. */
export interface LaunchHooks {
  apps(): Promise<Record<StartApp, StartAppState>>;
  /** aic setup 과 같은 일. output 은 그 명령의 출력이다. */
  register(app: StartApp): Promise<{ ok: boolean; output: string }>;
  /** 주소를 이 컴퓨터에서 연다. 빼면(AIC_NO_BROWSER) 아무것도 열지 않는다. */
  open?: (address: string) => boolean;
  codexChats(): Promise<CodexChat[]>;
  /** Codex 대화에 시작하는 말을 넣는다. 던지지 않고, 오류의 글은 주지 않는다. 빼면(AIC_NO_CODEX_WATCH) 넣지 못한다. */
  sendCodex?: (thread: string, document?: string) => Promise<CodexSent>;
}

/** 지금 이 컴퓨터에 열려 있고 AIC 를 쓴 대화. chat 은 대화의 번호이고 화면에 주지 않는다. */
export interface OpenChat {
  chat: string;
  /** 시작하는 말을 AIC 가 넣을 수 있는가. */
  sendable: boolean;
  app: StartApp;
  name: string | null;
  number: number | null;
  work: string;
  lastAt: string | null;
}

export interface LaunchOptions {
  hooks?: LaunchHooks;
  /** settings.json 이 있는 데이터 폴더. 빼면 고른 것을 메모리에만 둔다. */
  data?: string;
  /** 작업의 id 와 이름. */
  works(): Promise<Map<string, string>>;
  chats(works: Map<string, string>): OpenChat[];
  /** noteStart 가 받은 그 연결이 아직 붙어 있는가. */
  attached(chat: object): boolean;
  notices: LaunchNotices;
  /** 도는 토론이 있는가와 AI 가 고치고 있는 작업이 있는가. [AIC 끄기] 가 먼저 묻는다. */
  busy(): { discussion: boolean; writing: boolean };
}

/** start_work 를 부른 대화가 어느 앱인가. AI 가 적은 대화창을 먼저 보고, 없으면 앱이 알린 이름을 본다. */
export function startAppOf(client: string, app: string): StartApp | null {
  if (client === 'codex') return 'chatgpt';
  if (client === 'claude-code' || client === 'claude-desktop') return 'claude';
  if (/codex|chatgpt/i.test(app)) return 'chatgpt';
  return /claude/i.test(app) ? 'claude' : null;
}

export class Launch {
  private choice: StartChoice | null = null;
  /** 대화마다 start_work 를 부른 때와 그 뒤에 쓴 작업. 앱마다 마지막 것만 둔다. 메모리에만 있다. */
  private readonly started = new Map<StartApp, { chat: object; at: number; work: string | null }>();

  /** 작업의 id 와 이름. 화면이 자주 묻는 것은 이것만 본다. unread 면 다음에 물을 때 저장소를 다시 읽는다. */
  private titles = new Map<string, string>();
  private unread = true;

  /** 화면에 대화의 번호 대신 주는 무작위 값. 코어를 다시 켜면 바뀐다. */
  private readonly refs = new Map<string, string>();
  /** 마지막으로 준, 전에 쓰던 Codex 대화의 목록. 여기 없는 번호는 받지 않는다. */
  private listed = new Set<string>();

  constructor(private readonly o: LaunchOptions) {}

  private refOf(chat: string): string {
    const ref = this.refs.get(chat) ?? randomUUID();
    this.refs.set(chat, ref);
    return ref;
  }

  /** AI 가 start_work 를 불렀다. chat 은 그 연결을 가르는 값이다. */
  noteStart(chat: object, client: string, app: string): void {
    const which = startAppOf(client, app);
    if (which) this.started.set(which, { chat, at: Date.now(), work: null });
  }

  /** 그 대화가 작업의 도구를 불렀다. */
  noteWork(chat: object, document: string): void {
    for (const s of this.started.values()) if (s.chat === chat) s.work = document;
    if (!this.titles.has(document)) this.unread = true;
  }

  /** 저장소를 읽는다. 원격 DB 일 수 있어 창을 열 때, 사람이 누를 때, 모르는 작업이 생겼을 때만 부른다. */
  private async works(): Promise<Map<string, string>> {
    this.unread = false;
    try {
      this.titles = await this.o.works();
    } catch (e) {
      this.unread = true;
      throw e;
    }
    return this.titles;
  }

  private chosen(): StartChoice | null {
    const v = this.o.data ? readSettings(this.o.data).startApp : this.choice;
    return isStartChoice(v) ? v : null;
  }

  private choose(choice: StartChoice): void {
    if (this.o.data) writeSettings(this.o.data, { startApp: choice });
    else this.choice = choice;
  }

  /** 자주 묻는 것. 이 컴퓨터의 앱을 다시 찾지 않고, 저장소를 읽지 못해도 아는 것으로 답한다. work 의 line 은 둘째 앱이 그 작업에 들어오게 하는 한 줄이다. now 는 코어의 시각이라 화면이 "그 뒤에 연결했는가" 를 이것과 견준다. */
  private async state() {
    if (this.unread) await this.works().catch(() => undefined);
    const works = this.titles;
    const connected = (app: StartApp) => {
      const s = this.started.get(app);
      return s ? { at: s.at, open: this.o.attached(s.chat), work: s.work !== null && works.has(s.work) ? { id: s.work, title: works.get(s.work)!, line: startLine(s.work) } : null } : null;
    };
    return { now: Date.now(), connected: { claude: connected('claude'), chatgpt: connected('chatgpt') }, chats: this.o.chats(works).map(({ chat, sendable, ...c }) => ({ ...c, ref: sendable ? this.refOf(chat) : null })), busy: this.o.busy() };
  }

  /** path 는 /api/launch 뒤의 글이다. 없는 주소면 null 이다. */
  async handle(method: string, path: string, body: () => Promise<unknown>): Promise<{ status: number; body: unknown } | null> {
    const hooks = this.o.hooks;
    const ok = (extra: object) => ({ status: 200, body: { ok: true, ...extra } });
    const route = `${method} ${path}`;
    if (route === 'GET /state') return ok(await this.state());
    if (route === 'POST /choice') {
      const b = ((await body()) ?? {}) as { choice?: unknown };
      if (!isStartChoice(b.choice)) throw new AicError('INVALID_INPUT', 'choice is claude, chatgpt or both', 'launch_choice');
      this.choose(b.choice);
      return ok({ choice: b.choice });
    }
    if (!['GET ', 'GET /codex-chats', 'POST /open', 'POST /send', 'POST /register'].includes(route)) return null;
    if (!hooks) throw new AicError('INVALID_STATE', 'This core cannot open AI apps. Start it with aic app or aic start', 'launch_unavailable');
    if (route === 'GET ') this.unread = true;
    if (route === 'GET ') return ok({ choice: this.chosen(), line: startLine(), apps: await hooks.apps(), ...(await this.state()) });
    if (route === 'GET /codex-chats') {
      const chats = await hooks.codexChats();
      this.listed = new Set(chats.map((c) => c.id.toLowerCase()));
      return ok({ chats });
    }

    const b = ((await body()) ?? {}) as { app?: unknown; ref?: unknown; chat?: unknown; document?: unknown };
    if (!isStartApp(b.app)) throw new AicError('INVALID_INPUT', 'app is claude or chatgpt', 'launch_app');
    if (route === 'POST /register') {
      const r = await hooks.register(b.app);
      // 명령이 끝났어도 사람이 할 일만 적고 등록하지 않은 때가 있다. 등록되었는지는 다시 본 것으로 정한다
      const apps = await hooks.apps();
      return ok({ registered: r.ok && apps[b.app].registered, output: r.output, apps });
    }
    if (b.document !== undefined && (typeof b.document !== 'string' || !(await this.works()).has(b.document))) throw new AicError('TARGET_NOT_FOUND', 'There is no such work', 'launch_work');
    const document = b.document as string | undefined;
    const open = (address: string | null) => address !== null && hooks.open !== undefined && hooks.open(address);
    if (route === 'POST /send') return ok(await this.send(b.app, b.ref, b.chat, document, open));
    if (b.chat !== undefined || b.ref !== undefined) throw new AicError('INVALID_INPUT', 'This opens a new chat. Use /api/launch/send for a chat that already exists', 'launch_chat');
    const how = (await hooks.apps())[b.app].route;
    return ok({ opened: open(how === null ? null : newChatAddress(how, document)), line: startLine(document), now: Date.now() });
  }

  /** 고른 대화에 시작하는 말을 넣는다. ref 는 열려 있는 대화, chat 은 전에 쓰던 Codex 대화다. 전에 쓰던 대화는 넣은 뒤 앱에서도 연다. */
  private async send(app: StartApp, ref: unknown, chat: unknown, document: string | undefined, open: (address: string | null) => boolean): Promise<{ sent: LaunchSent; opened?: boolean }> {
    const codex = (thread: string) => {
      const put = this.o.hooks?.sendCodex;
      return put ? this.o.notices.send(`codex:${thread}`, document, () => put(thread, document)) : Promise.resolve<LaunchSent>('not_sent');
    };
    if (chat !== undefined) {
      const address = app === 'chatgpt' && ref === undefined ? codexChatAddress(chat) : null;
      if (address === null || !this.listed.has((chat as string).toLowerCase())) throw new AicError('INVALID_INPUT', 'chat is the number of a Codex chat in the list of earlier chats', 'launch_chat');
      const sent = await codex((chat as string).toLowerCase());
      return { sent, opened: open(address) };
    }
    const to = typeof ref === 'string' ? this.o.chats(await this.works()).find((c) => c.app === app && c.sendable && this.refs.get(c.chat) === ref) : undefined;
    if (!to) throw new AicError('TARGET_NOT_FOUND', 'That chat is not in the list of open chats any more. Nothing was sent', 'launch_chat');
    return { sent: await (to.chat.startsWith('codex:') ? codex(to.chat.slice('codex:'.length)) : this.o.notices.ask(to.chat, document)) };
  }
}
