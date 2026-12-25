// 내부망 연결을 코어가 도는 동안 켜고 끈다(install-and-cli.md 12절, rawdev 2026-12-25). 이 컴퓨터의 연결을 받는 127.0.0.1 의 서버는 그대로 두고, 켜면 이
// 컴퓨터의 192.168 주소마다 같은 포트로 서버를 하나씩 더 열고, 끄면 그 서버들과 거기로 들어온 연결만 끊는다. 끊을 연결이 내부망 서버의 것뿐이라 화면,
// AI 대화, 알림 연결처럼 이 컴퓨터에서 온 것은 켜고 끄는 동안 끊기지 않는다.
import type http from 'node:http';
import type { Socket } from 'node:net';

/** 켜져 있는 동안 이 컴퓨터의 주소가 바뀌었는지 보고, 열지 못한 주소를 다시 열어 보는 간격. */
const LAN_CHECK_MS = 5_000;

export interface LanView {
  /** 사람이 켰는가. 주소가 없거나 포트를 열지 못했어도 켠 동안은 true 다. */
  on: boolean;
  /** 지금 연결을 받는 이 컴퓨터의 192.168 주소. */
  addresses: string[];
  /** 열지 못한 주소와 그 까닭(EADDRINUSE 같은 코드). 글은 화면과 aic 가 만든다. */
  problems: { address: string; code: string }[];
}

/** http 서버 하나와 거기로 들어온 소켓. 127.0.0.1 의 서버와 내부망 서버가 함께 쓴다. */
export class Door {
  private readonly sockets = new Set<Socket>();
  // 요청을 한 번도 보내지 않은 소켓. 브라우저가 미리 붙여 두는 소켓이 그렇다. Node 는 닫을 때 이런 소켓을 쉬는 연결로 보지 않아
  // 헤더 시간 한도(60초)가 지날 때까지 닫기가 끝나지 않는다. 닫을 때 이 소켓만 끊는다.
  // 웹소켓으로 온 알림 연결(socket-events.ts)도 request 가 없어 여기 남고, 닫을 때 함께 끊긴다.
  private readonly silent = new Set<Socket>();

  constructor(
    private readonly server: http.Server,
    accepts: (socket: Socket) => boolean = () => true,
  ) {
    // socket-events.ts 는 읽던 소켓을 되돌려 connection 을 다시 알리기도 한다(오래된 Node 의 h2c)
    const met = new WeakSet<Socket>();
    server.on('connection', (socket) => {
      if (met.has(socket)) return;
      met.add(socket);
      if (!accepts(socket)) {
        socket.destroy();
        return;
      }
      this.sockets.add(socket);
      this.silent.add(socket);
      socket.once('close', () => {
        this.sockets.delete(socket);
        this.silent.delete(socket);
      });
    });
    server.on('request', (req) => this.silent.delete(req.socket));
  }

  /** 새 연결을 받지 않고, 도는 요청이 끝나기를 기다려 닫는다. 코어를 끌 때 쓴다. */
  close(): Promise<void> {
    return new Promise((done) => {
      this.server.close(() => done());
      for (const socket of this.silent) socket.destroy();
    });
  }

  /** 새 연결을 받지 않고, 들어와 있는 연결(도는 요청, 쉬는 연결, 알림 연결, 웹소켓)을 모두 바로 끊는다. 내부망을 끌 때 쓴다. */
  cut(): Promise<void> {
    return new Promise((done) => {
      this.server.close(() => done());
      for (const socket of this.sockets) socket.destroy();
    });
  }
}

export interface LanOptions {
  /** 로그에 적는 이름. 빼면 브라우저로 붙는 내부망 연결이다. */
  name?: string;
  /** 실제로 연 포트. 127.0.0.1 의 서버와 같다. */
  port: () => number;
  /** 요청을 처리하는 것까지 붙인 새 http 서버. 아직 열지 않은 것이다. */
  server: () => http.Server;
  /** 이 컴퓨터의 192.168 주소(auth.ts 의 lanAddresses). */
  addresses: () => string[];
  /** 연결을 받는 상대 주소인가(auth.ts 의 lanPeerAllowed). */
  peerAllowed: (address: string | undefined) => boolean;
  /** 켜짐, 주소, 까닭이 바뀔 때마다 부른다. 기다린 뒤 다음 차례로 간다. */
  onChange?: (view: LanView) => void | Promise<void>;
  log?: (line: string) => void;
  /** 그 주소로 받을 때 실제로 여는 주소. 192.168 주소가 없는 컴퓨터의 시험이 바꿔 넣는다. */
  host?: (address: string) => string;
  /** 시험이 바꿔 넣는 LAN_CHECK_MS. */
  checkMs?: number;
}

export class LanSwitch {
  private wanted = false;
  private closed = false;
  private readonly open = new Map<string, Door>();
  private readonly problems = new Map<string, string>();
  /** 닫고 있는 서버들. 같은 주소를 다시 열기 전에 기다린다. */
  private closing: Promise<void>[] = [];
  private line: Promise<unknown> = Promise.resolve();
  private told = JSON.stringify(this.view());
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly o: LanOptions) {}

  /** 켜져 있는가. 내부망 주소의 Host 와 Origin 을 받을지도 이것으로 정한다. */
  get on(): boolean {
    return this.wanted;
  }

  view(): LanView {
    return { on: this.wanted, addresses: [...this.open.keys()], problems: [...this.problems].map(([address, code]) => ({ address, code })) };
  }

  /**
   * 켜거나 끄고, 맞춘 뒤의 상태를 돌려준다. 던지지 않는다. 끄기는 차례를 기다리지 않고 바로 끊는다. 서버를 여는 도중이면 그 서버로 온 연결도 받지 않고(accepts),
   * 다 열린 뒤에 닫는다. 동시에 온 것은 차례로 처리하며, 마지막에 누른 것이 남는다.
   */
  set(on: boolean): Promise<LanView> {
    if (!this.closed) {
      this.wanted = on;
      if (!on) this.cutAll();
    }
    return this.match();
  }

  /** 코어를 끈다. 도는 요청은 127.0.0.1 의 것처럼 끝나기를 기다린다. 여는 도중이면 다 열린 뒤에 닫는다. 그 뒤에는 켜지지 않는다. */
  async close(): Promise<void> {
    this.closed = true;
    this.watch();
    for (const door of this.open.values()) this.closing.push(door.close());
    this.open.clear();
    await this.match();
  }

  private cutAll(): void {
    for (const door of this.open.values()) this.closing.push(door.cut());
    this.open.clear();
    this.problems.clear();
  }

  private match(): Promise<LanView> {
    const turn = this.line.then(() => this.fit());
    // fit 은 던지지 않지만, 던져도 다음 차례는 간다
    this.line = turn.catch(() => undefined);
    return turn.then(() => this.view());
  }

  /** 지금 받아야 할 주소. 망 장치를 읽지 못하면 없는 것으로 본다. */
  private targets(): string[] {
    if (!this.wanted || this.closed) return [];
    try {
      return this.o.addresses();
    } catch {
      return [];
    }
  }

  /** 열린 서버를 지금 받아야 할 주소에 맞춘다. 한 번에 하나만 돈다. */
  private async fit(): Promise<void> {
    const targets = this.targets();
    for (const [address, door] of [...this.open]) {
      if (targets.includes(address)) continue;
      this.open.delete(address);
      this.closing.push(door.cut());
    }
    for (const address of [...this.problems.keys()]) if (!targets.includes(address)) this.problems.delete(address);
    await Promise.all(this.closing.splice(0));
    for (const address of targets) {
      if (!this.wanted || this.closed) break;
      if (this.open.has(address)) continue;
      await this.openAt(address);
    }
    this.watch();
    if (!this.closed) await this.tell();
  }

  private async openAt(address: string): Promise<void> {
    const server = this.o.server();
    const door = new Door(server, (socket) => this.wanted && !this.closed && this.o.peerAllowed(socket.remoteAddress));
    const failed = await new Promise<string | null>((done) => {
      server.on('error', (e: NodeJS.ErrnoException) => {
        const code = e.code ?? e.message;
        done(code);
        // 연 뒤의 오류. 이 서버를 버리고 다음에 볼 때 다시 연다. 코어는 멈추지 않는다
        if (this.open.get(address) !== door) return;
        this.open.delete(address);
        this.closing.push(door.cut());
        this.problems.set(address, code);
      });
      server.listen(this.o.port(), this.o.host?.(address) ?? address, () => done(null));
    });
    // 여는 사이에 껐다
    if (!this.wanted || this.closed) {
      if (failed === null) await door.cut();
      return;
    }
    if (failed !== null) {
      this.problems.set(address, failed);
      return;
    }
    this.problems.delete(address);
    this.open.set(address, door);
  }

  /** 켜져 있는 동안에만 주소를 본다. 주소가 그대로이고 모두 열려 있으면 아무 일도 하지 않는다. */
  private watch(): void {
    if (!this.wanted || this.closed) {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      return;
    }
    this.timer ??= setInterval(() => {
      const targets = this.targets();
      if (this.problems.size === 0 && targets.length === this.open.size && targets.every((a) => this.open.has(a))) return;
      void this.match();
    }, this.o.checkMs ?? LAN_CHECK_MS);
    this.timer.unref();
  }

  /** 바뀐 것만 알린다. */
  private async tell(): Promise<void> {
    const view = this.view();
    const now = JSON.stringify(view);
    if (now === this.told) return;
    this.told = now;
    const port = this.o.port();
    const name = this.o.name ?? 'Local network connections';
    this.o.log?.(`${name}: ${view.on ? `on (${view.addresses.map((a) => `${a}:${port}`).join(', ') || 'no address is open'})` : 'off'}`);
    for (const p of view.problems) this.o.log?.(`${name}: could not open ${p.address}:${port} to the local network (${p.code}). Trying again every few seconds`);
    try {
      await this.o.onChange?.(view);
    } catch (e) {
      this.o.log?.(`${name}: could not record the change: ${(e as Error).message}`);
    }
  }
}
