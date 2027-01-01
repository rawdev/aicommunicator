// 이 컴퓨터의 AI 앱을 찾고, 등록하고, 새 대화를 여는 주소(new-chat.md). 앱 찾기, 등록, 주소 열기는 코어를 켠 쪽(aic)이 준다.
// 이 컴퓨터의 사람만 부른다(server.ts 가 먼저 가린다).
import { AicError } from '../engine/engine.ts';
import { isStartApp, newChatAddress, startLine, type StartApp, type StartRoute } from './address.ts';

/** 이 컴퓨터의 앱 하나. */
export interface StartAppState {
  /** 앱이나 명령이 이 컴퓨터에 있는가. */
  installed: boolean;
  /** AIC 가 등록되어 있는가. claude 는 Claude Code 에 등록된 것만 본다. */
  registered: boolean;
  /** 새 대화를 여는 방법. 앱 없이 명령만 있으면 null 이고, 사람이 대화를 직접 연다. */
  route: StartRoute | null;
}

/** 코어를 켠 쪽이 주는 것. 시험은 바꿔 넣는다. */
export interface LaunchHooks {
  apps(): Promise<Record<StartApp, StartAppState>>;
  /** aic setup 과 같은 일. output 은 그 명령의 출력이다. */
  register(app: StartApp): Promise<{ ok: boolean; output: string }>;
  /** 주소를 이 컴퓨터에서 연다. 빼면(AIC_NO_BROWSER) 아무것도 열지 않는다. */
  open?: (address: string) => boolean;
}

export interface LaunchOptions {
  hooks?: LaunchHooks;
  /** 설치 패키지의 버전. 소스로 켰으면 null 이다. */
  version: string | null;
  /** 그 작업이 있는가. */
  hasWork(document: string): Promise<boolean>;
}

export class Launch {
  constructor(private readonly o: LaunchOptions) {}

  /** 연결할 역할과 일은 주소에 넣지 않는다. 코어가 발급한 일회용 번호만 담는다. */
  async openRole(app: StartApp, document: string, link: string, current: () => boolean) {
    const line = startLine(document, link);
    const hooks = this.o.hooks;
    try {
      const state = hooks?.open && (await hooks.apps())[app];
      if (state?.registered && state.route && hooks?.open && current()) return { opened: hooks.open(newChatAddress(state.route, document, link)), line };
    } catch { /* 직접 연 창에 붙일 글을 보인다. */ }
    return { opened: false, line };
  }

  /** path 는 /api/launch 뒤의 글이다. 없는 주소면 null 이다. */
  async handle(method: string, path: string, body: () => Promise<unknown>): Promise<{ status: number; body: unknown } | null> {
    const hooks = this.o.hooks;
    const ok = (extra: object) => ({ status: 200, body: { ok: true, ...extra } });
    const route = `${method} ${path}`;
    const version = this.o.version === null ? {} : { version: this.o.version };
    if (!['GET ', 'POST /open', 'POST /register'].includes(route)) return null;
    if (!hooks) throw new AicError('INVALID_STATE', 'This core cannot open AI apps. Start it with aic start', 'launch_unavailable');
    if (route === 'GET ') return ok({ apps: await hooks.apps(), ...version });

    const b = ((await body()) ?? {}) as { app?: unknown; document?: unknown };
    if (!isStartApp(b.app)) throw new AicError('INVALID_INPUT', 'app is claude or chatgpt', 'launch_app');
    if (route === 'POST /register') {
      const r = await hooks.register(b.app);
      // 명령이 끝났어도 사람이 할 일만 적고 등록하지 않은 때가 있다. 등록되었는지는 다시 본 것으로 정한다
      const apps = await hooks.apps();
      return ok({ registered: r.ok && apps[b.app].registered, output: r.output, apps });
    }
    if (b.document !== undefined && (typeof b.document !== 'string' || !(await this.o.hasWork(b.document)))) throw new AicError('TARGET_NOT_FOUND', 'There is no such work', 'launch_work');
    const document = b.document as string | undefined;
    const how = (await hooks.apps())[b.app].route;
    // 앱을 열지 못했으면 화면이 line 을 보이고 사람이 붙여 넣는다
    return ok({ opened: how !== null && hooks.open !== undefined && hooks.open(newChatAddress(how, document)), line: startLine(document) });
  }
}
