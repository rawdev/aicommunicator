// 외부 연결이 바깥 도구와 주고받는 동안의 표시(external-links.md 11절 6번, rawdev 2026-12-05 "난 외부도구와 내 pc가 무엇인가 소통하고 있다는
// 것을 aic에 표시해서 사람이 알게 하고 싶은거야"). 코어가 연결의 주소나 명령으로 나가는 호출마다 시작과 끝을 알린다. 도구 넷은 LinkClient.call 이,
// OAuth 의 나가는 요청(승인 서버 찾기, 등록, 토큰 받기와 다시 받기, 철회)은 LinkOAuth 의 fetch 가 이것을 거친다. 알림에는 연결 이름과 title, 그
// 연결을 manifest 에 밝힌 플러그인의 이름, 하는 일, 누가 시작했는지, 성공 여부, 때만 싣는다. 주소, 명령, 경로, 키, 토큰, 제조사의 글은 싣지
// 않는다. 메모리에만 두고 사람의 화면에만 보낸다. AI 에게는 주지 않는다.
import { AsyncLocalStorage } from 'node:async_hooks';

/** 하는 일. 도구 넷과 OAuth 의 로그인, 로그아웃(토큰 철회)이다. */
export type LinkActivityAction = 'describe' | 'send' | 'update' | 'observe' | 'login' | 'logout';

/** 누가 시작했는가. 부른 참여자의 종류다. 모르면 null 이다. */
export type LinkActivityBy = 'ai' | 'person';

/** 도구 이름에서 하는 일로. */
export const TOOL_ACTIONS: Readonly<Record<string, LinkActivityAction>> = { aic_describe: 'describe', aic_send: 'send', aic_update: 'update', aic_observe: 'observe' };

/**
 * 호출 하나의 시작이나 끝의 알림. call 은 이 코어 프로세스 안에서 호출을 가르는 번호이고 겹친 호출의 끝을 맞춘다. title 은 연결 정의의 title,
 * plugin 은 그 연결을 manifest(requires.external 의 connect)에 밝힌 플러그인의 이름이고 없으면 null 이다. ok 는 끝에만 있다. 바깥에서 응답을
 * 받았고 그 응답이 오류가 아니면 true 다. at 은 시작이면 시작한 때, 끝이면 끝난 때다.
 */
export interface LinkActivityEvent {
  call: string;
  phase: 'start' | 'end';
  connection: string;
  title: string | null;
  plugin: string | null;
  action: LinkActivityAction;
  by: LinkActivityBy | null;
  ok: boolean | null;
  at: string;
}

/**
 * 누가 어느 작업에서 시작했는가. document 가 null 이면 작업에 묶이지 않은 호출이다(돌아온 승인의 토큰 바꾸기 같은 것). by 는 부른 참여자를
 * 읽지 못했으면 null 이다.
 */
export interface LinkActivityScope {
  document: string | null;
  by: LinkActivityBy | null;
}

/** 한 호출. 바깥에 처음 닿을 때(touch) 시작을 알린다. 바깥에 닿지 않고 끝난 호출(기다리는 승인이 있어 바로 거절한 것)은 알리지 않는다. */
interface Call {
  id: string;
  connection: string;
  action: LinkActivityAction;
  document: string | null;
  by: LinkActivityBy | null;
  started: LinkActivityEvent | null;
}

/** 비동기 흐름을 따라 가는 것. scope 는 Links 가, connection 은 OAuth 를 부르는 곳이 정하고, call 은 지금 알리는 호출이다. */
interface Frame {
  scope?: LinkActivityScope;
  connection?: string;
  call?: Call;
}

/** 작업마다의 창이 볼 지금 상태. running 은 끝나지 않은 호출의 시작 알림, last 는 연결마다 마지막으로 끝난 호출의 끝 알림이다. */
export interface LinkActivityView {
  running: LinkActivityEvent[];
  last: LinkActivityEvent[];
}

export class LinkActivity {
  private readonly frames = new AsyncLocalStorage<Frame>();
  /** 시작을 알리고 아직 끝나지 않은 호출. */
  private readonly running = new Map<string, Call>();
  /** (작업, 연결)마다 마지막으로 끝난 호출. 작업에 묶이지 않은 것은 작업 칸이 빈 글이다. */
  private readonly last = new Map<string, { document: string | null; event: LinkActivityEvent }>();
  private seq = 0;
  /**
   * 알림을 보낸다. document 가 null 이면 작업에 묶이지 않은 호출이라 열린 모든 화면에, 아니면 그 작업을 연 화면에 보낸다. 코어의 HTTP 서버가 정한다.
   * 던져도 호출은 그대로 간다.
   */
  onEvent: (document: string | null, event: LinkActivityEvent) => void = () => {};
  /** 연결의 title 과 그 연결을 manifest 에 밝힌 플러그인의 이름. Links 가 정한다. 연결 정의 파일을 읽지 못하면 title 이 null 이다. */
  names: (connection: string) => { title: string | null; plugin: string | null } = () => ({ title: null, plugin: null });

  constructor(private readonly clock: () => number = Date.now) {}

  /** 그 안에서 나가는 호출을 누가 어느 작업에서 시작했는지 정한다. */
  within<T>(scope: LinkActivityScope, work: () => Promise<T>): Promise<T> {
    return this.frames.run({ ...this.frames.getStore(), scope }, work);
  }

  /** 그 안의 OAuth 요청이 어느 연결의 것인지 정한다. 이미 알리는 호출 안이면 그 호출의 것으로 본다. */
  forConnection<T>(connection: string, work: () => Promise<T>): Promise<T> {
    return this.frames.run({ ...this.frames.getStore(), connection }, work);
  }

  /** 지금 알리는 호출 안인가. 시험이 OAuth 요청마다 본다. */
  inCall(): boolean {
    return this.frames.getStore()?.call !== undefined;
  }

  /**
   * 바깥으로 나갈 수 있는 호출 하나. 이미 알리는 호출 안이면(도구를 부르는 동안 토큰을 다시 받는 것) 따로 알리지 않고 그 호출에 든다. 시작은
   * 그 안에서 처음 바깥에 닿을 때(touch) 알리고, 끝은 던져도 알린다. ok 는 결과가 성공인지 가린다.
   */
  async track<T>(connection: string, action: LinkActivityAction, work: () => Promise<T>, ok: (out: T) => boolean): Promise<T> {
    const outer = this.frames.getStore();
    if (outer?.call) return work();
    this.seq += 1;
    const call: Call = { id: `lc${this.seq}`, connection, action, document: outer?.scope?.document ?? null, by: outer?.scope?.by ?? null, started: null };
    let out: T;
    try {
      out = await this.frames.run({ ...outer, connection, call }, work);
    } catch (e) {
      this.finish(call, false);
      throw e;
    }
    let good = false;
    try {
      good = ok(out);
    } catch {
      good = false;
    }
    this.finish(call, good);
    return out;
  }

  /** 지금 호출이 바깥에 닿는다. 그 호출에서 처음이면 시작을 알린다. 알리는 호출 밖이면 아무것도 하지 않는다. */
  touch(): void {
    const call = this.frames.getStore()?.call;
    if (!call || call.started) return;
    call.started = this.event(call, 'start', null);
    this.running.set(call.id, call);
    this.emit(call.document, call.started);
  }

  /**
   * OAuth 의 fetch 하나. 알리는 호출 안이면 그 호출이 바깥에 닿는 것으로 본다. 밖이면 그 요청 하나를 로그인 호출로 알린다. 연결 이름은
   * forConnection 이 정한 것이고, 정하지 않은 길이 있으면 이름을 알 수 없다고 적는다. 그래도 나가는 요청은 빠짐없이 화면에 보인다.
   */
  request<T>(work: () => Promise<T>, ok: (out: T) => boolean): Promise<T> {
    if (this.inCall()) {
      this.touch();
      return work();
    }
    return this.track(
      this.frames.getStore()?.connection ?? UNKNOWN_CONNECTION,
      'login',
      () => {
        this.touch();
        return work();
      },
      ok,
    );
  }

  /** 그 작업을 연 창이 볼 지금 상태. 그 작업의 호출과 작업에 묶이지 않은 호출이다. */
  view(document: string): LinkActivityView {
    const mine = (d: string | null) => d === null || d === document;
    const running = [...this.running.values()].filter((c) => mine(c.document) && c.started).map((c) => c.started!);
    const latest = new Map<string, LinkActivityEvent>();
    for (const { document: d, event } of this.last.values()) {
      if (!mine(d)) continue;
      const before = latest.get(event.connection);
      if (!before || before.at <= event.at) latest.set(event.connection, event);
    }
    return { running, last: [...latest.values()] };
  }

  private finish(call: Call, ok: boolean): void {
    if (!call.started) return;
    this.running.delete(call.id);
    const end = this.event(call, 'end', ok);
    this.last.set(`${call.document ?? ''}\n${call.connection}`, { document: call.document, event: end });
    this.emit(call.document, end);
  }

  private event(call: Call, phase: 'start' | 'end', ok: boolean | null): LinkActivityEvent {
    let names: { title: string | null; plugin: string | null };
    try {
      names = this.names(call.connection);
    } catch {
      names = { title: null, plugin: null };
    }
    return { call: call.id, phase, connection: call.connection, title: names.title, plugin: names.plugin, action: call.action, by: call.by, ok, at: new Date(this.clock()).toISOString() };
  }

  private emit(document: string | null, event: LinkActivityEvent): void {
    try {
      this.onEvent(document, event);
    } catch {
      // 화면에 알리지 못해도 호출은 그대로 간다
    }
  }
}

/** forConnection 이 정하지 않은 OAuth 요청의 연결 이름. 연결 이름의 모양(^[A-Za-z0-9]...)이 아니라 실제 연결과 겹치지 않는다. */
export const UNKNOWN_CONNECTION = '(unknown)';
