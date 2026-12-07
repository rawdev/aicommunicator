// 데이터 파일(draft_plugin_exchange.md 3.4절, rawdev 2026-12-06 "데이터를 주고 받는데 데이터베이스를 써야할 이유를 모르겠어"). 한 화면에서 다른 화면으로
// 건네는 동안만 있는 임시 파일이다. AIC 의 data 폴더 안의 exchange/ 에만 두고 DB, 작업의 저장소, 작업 폴더에는 두지 않는다. 화면에 보이지 않고
// history 에도 들지 않는다. 코어를 켤 때와 끌 때 폴더를 비우고, 그 사이에는 마지막으로 내보내거나 들인 뒤 하루가 지난 파일을 지운다(한 시간에
// 한 번 넘지 않게 본다). 마지막으로 쓴 때는 파일의 수정 시각이고 들일 때마다 고친다. data 폴더가 없는 엔진(시험, 플러그인 개발 서버)은 처음 쓸 때
// 이 컴퓨터의 임시 폴더에 새 폴더를 만들고 끌 때(close, 프로세스가 끝날 때) 지운다. 응답과 거절의 글에는 이 폴더의 경로를 싣지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExchangeData } from '@aic/plugin-sdk';
import type { ImportWrittenFrom, ParticipantId, RecordId, RevisionId } from '@aic/protocol';
import { AicError } from '../engine/engine.ts';

/** 데이터 id 의 모양. 이 코어 안의 차례 번호다. 이 모양이 아닌 id 로는 파일 시스템에 닿지 않는다. */
export const DATA_ID = /^data-[1-9][0-9]*$/;
/** 마지막으로 쓴 뒤 이만큼 지나면 지운다(하루). */
export const DATA_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** 오래된 파일을 지우러 보는 사이(한 시간). */
export const DATA_SWEEP_MS = 60 * 60 * 1000;

/** 데이터 파일에 함께 적는 것(3.4절 2번). 화면에 보이지 않고 응답에는 설명(3.5절)만 간다. */
export interface DataMeta {
  id: string;
  /** 만든 작업. 다른 작업에서 들이려 하면 data_not_found 다. */
  document: string;
  /** 만든 참여자. */
  participant: ParticipantId;
  /** 원본 인스턴스와 그 플러그인. AI 가 쓴 데이터(written)면 null 이다. */
  instance: RecordId | null;
  plugin: string | null;
  /** 내보낸 때의 마지막 revision. AI 가 쓴 데이터면 null 이다. */
  revision: RevisionId | null;
  /** 범위. 없으면 화면 전체다. */
  scope: unknown;
  /** 그림이면 그 형식과 크기와 보기 조건. */
  picture?: unknown;
  shape: ExchangeData['shape'];
  createdAt: string;
  /** 얹은 다른 참여자의 아직 공통에 들지 않은 변경. */
  overlaid: RevisionId[];
  /** 함께 둔 파일(코어가 만든 그림)의 이름. 열쇠마다 하나다. */
  sidecars: Record<string, string>;
  /**
   * AI 가 import_data 에 쓴 데이터(draft_plugin_exchange.md 14절). 인자에 글로 주었으면 text, 작업 파일로 주었으면 file 과 그 id 다. 화면에서
   * 내보낸 데이터에는 없다.
   */
  written?: ImportWrittenFrom;
}

/** 지운 데이터, 없는 데이터, 다른 작업의 데이터(3.4절 5번). 어느 작업의 것인지는 알리지 않는다. */
export function dataNotFound(id: unknown): AicError {
  return new AicError(
    'TARGET_NOT_FOUND',
    `Data ${typeof id === 'string' ? id.slice(0, 40) : '(none)'} is not in this work. A data file is used only in the work that made it, and it is deleted one day after its last use and when the core restarts. Export it again with export_data`,
    'data_not_found',
  );
}

/** 데이터 폴더의 입출력이 실패했다. 폴더의 경로는 싣지 않는다(7절 5번). */
function folderError(what: string, e: unknown): AicError {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  return new AicError('INVALID_STATE', `Could not ${what} in the data folder of AIC${code ? ` (${code})` : ''}`, 'data_folder');
}

/** 프로세스가 끝날 때 지울 임시 폴더들. 끝날 때의 손잡이는 하나만 건다. */
const temporary = new Set<string>();
let exitHooked = false;
function removeAtExit(dir: string): void {
  temporary.add(dir);
  if (exitHooked) return;
  exitHooked = true;
  process.once('exit', () => {
    for (const d of temporary) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // 끝나는 중이라 알릴 곳이 없다
      }
    }
  });
}

export interface DataFilesOptions {
  /** 데이터 파일을 둘 폴더(<data 폴더>/exchange). 빼면 처음 쓸 때 이 컴퓨터의 임시 폴더에 새 폴더를 만든다. */
  dir?: string;
  /** 지금 시각(ms). 시험이 하루가 지난 것을 흉내 낸다. */
  now?: () => number;
  maxAgeMs?: number;
  sweepMs?: number;
}

export class DataFiles {
  private dir: string | null;
  private readonly temp: boolean;
  private counter = 0;
  private timer: NodeJS.Timeout | null = null;
  private lastSweep = 0;
  readonly now: () => number;
  readonly maxAgeMs: number;
  private readonly sweepMs: number;

  constructor(opts: DataFilesOptions = {}) {
    this.dir = opts.dir ? path.resolve(opts.dir) : null;
    this.temp = !opts.dir;
    this.now = opts.now ?? (() => Date.now());
    this.maxAgeMs = opts.maxAgeMs ?? DATA_MAX_AGE_MS;
    this.sweepMs = opts.sweepMs ?? DATA_SWEEP_MS;
  }

  /** 폴더. 없으면 만든다. 임시 폴더는 처음 쓸 때 만들고 지우는 시계도 그때 건다. */
  async folder(): Promise<string> {
    if (!this.dir) {
      this.dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aic-exchange-'));
      removeAtExit(this.dir);
      this.startSweeping();
    } else await fs.promises.mkdir(this.dir, { recursive: true });
    return this.dir;
  }

  /** 코어를 켤 때 부른다. 폴더를 비우고 오래된 파일을 지우는 시계를 건다. */
  async open(): Promise<void> {
    await this.empty();
    await this.folder();
    this.startSweeping();
  }

  /** 코어를 끌 때 부른다. 시계를 멈추고 폴더를 비운다. 임시 폴더는 통째로 지운다. */
  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.dir) return;
    if (this.temp) {
      await fs.promises.rm(this.dir, { recursive: true, force: true });
      temporary.delete(this.dir);
      this.dir = null;
      return;
    }
    await this.empty();
  }

  /** 폴더 안의 것을 모두 지운다. 폴더는 남긴다. */
  private async empty(): Promise<void> {
    if (!this.dir) return;
    let names: string[];
    try {
      names = await fs.promises.readdir(this.dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw folderError('read the data files', e);
    }
    for (const name of names) await fs.promises.rm(path.join(this.dir, name), { recursive: true, force: true });
  }

  private startSweeping(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweep().catch(() => undefined), this.sweepMs);
    this.timer.unref();
  }

  /** 다음 데이터 id. 이 코어 안의 차례 번호이고 파일이 있는 번호는 건너뛴다. */
  async nextId(): Promise<string> {
    const dir = await this.folder();
    for (;;) {
      this.counter += 1;
      const id = `data-${this.counter}`;
      if (!fs.existsSync(path.join(dir, `${id}.json`))) return id;
    }
  }

  /** 함께 둘 파일(그림)의 경로. 데이터 파일과 같은 폴더의 data-4.0.png 같은 이름이다. */
  async sidecarPath(id: string, n: number, ext: string): Promise<{ name: string; file: string }> {
    const name = `${id}.${n}.${ext}`;
    return { name, file: path.join(await this.folder(), name) };
  }

  /** 데이터 파일을 쓴다. 임시 이름에 다 쓴 뒤 이름을 바꾼다. 쓴 바이트 수를 돌려준다. */
  async write(meta: DataMeta, data: ExchangeData): Promise<number> {
    const dir = await this.folder();
    const text = JSON.stringify({ meta, data });
    const file = path.join(dir, `${meta.id}.json`);
    const tmp = `${file}.tmp`;
    try {
      await fs.promises.writeFile(tmp, text, 'utf8');
      await fs.promises.rename(tmp, file);
    } catch (e) {
      await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
      throw folderError('write the data file', e);
    }
    // 쓸 때 오래된 것을 한 번 본다(시계가 한 시간에 한 번이라 바로 지울 때를 놓치지 않게, 그래도 한 시간에 한 번을 넘지 않는다)
    if (this.now() - this.lastSweep >= this.sweepMs) void this.sweep().catch(() => undefined);
    return Buffer.byteLength(text, 'utf8');
  }

  /**
   * 데이터 파일을 읽는다. 없거나(지웠거나 다른 코어의 것) 다른 작업의 것이면 data_not_found 다. 하루가 지난 파일은 지우는 시계를 기다리지 않고
   * 없는 것으로 본다.
   */
  async read(id: unknown, documentId: string): Promise<{ meta: DataMeta; data: ExchangeData; bytes: number }> {
    if (typeof id !== 'string' || !DATA_ID.test(id) || !this.dir) throw dataNotFound(id);
    const file = path.join(this.dir, `${id}.json`);
    let text: string;
    try {
      const st = await fs.promises.stat(file);
      if (this.now() - st.mtimeMs > this.maxAgeMs) {
        await this.remove(id);
        throw dataNotFound(id);
      }
      text = await fs.promises.readFile(file, 'utf8');
    } catch (e) {
      if (e instanceof AicError) throw e;
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw dataNotFound(id);
      throw folderError('read the data file', e);
    }
    let parsed: { meta?: DataMeta; data?: ExchangeData };
    try {
      parsed = JSON.parse(text) as { meta?: DataMeta; data?: ExchangeData };
    } catch {
      throw dataNotFound(id);
    }
    if (!parsed.meta || !parsed.data || parsed.meta.document !== documentId) throw dataNotFound(id);
    return { meta: parsed.meta, data: parsed.data, bytes: Buffer.byteLength(text, 'utf8') };
  }

  /** 함께 둔 파일의 경로. 그 이름이 그 데이터의 것이 아니면 null 이다. */
  sidecarFile(meta: DataMeta, key: string): string | null {
    const name = meta.sidecars[key];
    if (!this.dir || typeof name !== 'string' || !name.startsWith(`${meta.id}.`) || name.includes('/') || name.includes('\\')) return null;
    return path.join(this.dir, name);
  }

  /** 들일 때마다 마지막으로 쓴 때를 고친다(3.4절 3번). 들인 바로 뒤에는 지우지 않는다. */
  async touch(id: string): Promise<void> {
    if (!this.dir || !DATA_ID.test(id)) return;
    const at = new Date(this.now());
    await fs.promises.utimes(path.join(this.dir, `${id}.json`), at, at).catch(() => undefined);
  }

  /** 데이터 파일과 함께 둔 파일을 지운다. */
  async remove(id: string): Promise<void> {
    if (!this.dir || !DATA_ID.test(id)) return;
    const names = await fs.promises.readdir(this.dir).catch(() => [] as string[]);
    for (const name of names) if (name === `${id}.json` || name.startsWith(`${id}.`)) await fs.promises.rm(path.join(this.dir, name), { force: true }).catch(() => undefined);
  }

  /**
   * 마지막으로 쓴 뒤 하루가 지난 데이터 파일과 그 함께 둔 파일을 지운다. 함께 둔 파일은 데이터 파일의 시각을 따른다. 데이터 파일이 없는 것(쓰는
   * 중인 그림과 임시 파일, 남은 것)은 그 자신의 시각으로 하루가 지났을 때만 지운다. 지운 데이터 id 를 돌려준다.
   */
  async sweep(): Promise<string[]> {
    this.lastSweep = this.now();
    if (!this.dir) return [];
    const dir = this.dir;
    const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
    const old = async (name: string) => {
      const st = await fs.promises.stat(path.join(dir, name)).catch(() => null);
      return !st || this.now() - st.mtimeMs > this.maxAgeMs;
    };
    const gone = new Set<string>();
    const alive = new Set<string>();
    for (const name of names) {
      const m = /^(data-[1-9][0-9]*)\.json$/.exec(name);
      if (m) (await old(name) ? gone : alive).add(m[1]);
    }
    for (const name of names) {
      const id = /^(data-[1-9][0-9]*)\./.exec(name)?.[1];
      const remove = id && gone.has(id) ? true : id && alive.has(id) ? false : await old(name);
      if (remove) await fs.promises.rm(path.join(dir, name), { recursive: true, force: true }).catch(() => undefined);
    }
    return [...gone];
  }
}
