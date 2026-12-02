// 큰 파일의 원본을 두는 폴더(SQLite 저장소, 마이그레이션 9, rawdev 2026-11-25 "파일의 덩치가 크면 별도로 취급하고 원본을 따로 놔두라고 하자").
// 저장소의 SQLite 파일 옆의 폴더(largeFilesFolder)에 원본 하나를 파일 하나(<digest>.<확장자>)로 둔다. 폴더는 SQLite 파일마다 따로다. 같은 폴더의
// 다른 SQLite 파일(두 번째 --db 파일, 옆에 쓴 내보내기 파일)이 서로의 원본을 보거나 지우지 않게 한다. 파일 이름은 코어가 정하고 올린 파일의 이름은
// 쓰지 않는다. 확장자는 media type 에서 정하고 모르면 .bin 이다. 쓸 때는 같은 폴더의 임시 이름에 흘려 쓰며 sha256 을 견준 뒤 이름을 바꾼다.
// 이 폴더는 SQLite 파일에 들지 않으므로 저장소 전체 내보내기에 실리지 않는다. 저장소 옮기기(aic copy-db)는 표와 따로 원본을 하나씩 옮긴다
// (copy.ts 의 copyLargeFiles). 메모리 DB(시험)는 처음 넣을 때 임시 폴더를 만들고 닫을 때 지운다.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { extensionFor } from './bundle.ts';
import { STORE_FILE } from './folders.ts';

/** 저장소 파일(aic.sqlite) 옆에 둘 폴더의 이름. */
export const LARGE_FILES_FOLDER = 'large-files';

/**
 * 그 SQLite 파일의 큰 원본 폴더. 폴더의 저장소 파일(aic.sqlite, folders.ts 의 STORE_FILE)이면 그 옆의 large-files 이고, 다른 이름의 파일이면
 * <파일 이름>.large-files 다(예: work.sqlite.large-files).
 */
export function largeFilesFolder(sqliteFile: string): string {
  const abs = path.resolve(sqliteFile);
  const name = path.basename(abs);
  return path.join(path.dirname(abs), name.toLowerCase() === STORE_FILE ? LARGE_FILES_FOLDER : `${name}.${LARGE_FILES_FOLDER}`);
}
const DIGEST = /^[0-9a-f]{64}$/;
const FILE = /^([0-9a-f]{64})\.[a-z0-9]{1,8}$/;

/** 그 media type 의 원본 확장자. 모르는 것은 .bin 이다. */
export function largeFileExtension(mediaType: string): string {
  const ext = extensionFor(mediaType);
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '.bin';
}

function checkDigest(digest: string): void {
  if (!DIGEST.test(digest)) throw new Error('The name of an original is the 64 hexadecimal characters of its sha256');
}

export class LargeFileFolder {
  private dir: string | null;
  private readonly temporary: boolean;

  /** dir 는 원본을 둘 폴더다. null 이면(메모리 DB) 처음 넣을 때 이 컴퓨터의 임시 폴더 안에 만들고 close 가 지운다. */
  constructor(dir: string | null) {
    this.dir = dir;
    this.temporary = dir === null;
  }

  /** 원본이 있는 파일의 경로. 없으면 null 이다. 폴더를 만들지 않는다. */
  private find(digest: string): string | null {
    checkDigest(digest);
    if (!this.dir || !fs.existsSync(this.dir)) return null;
    const name = fs.readdirSync(this.dir).find((n) => n.startsWith(`${digest}.`) && FILE.test(n));
    return name ? path.join(this.dir, name) : null;
  }

  private folder(): string {
    this.dir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'aic-large-files-'));
    fs.mkdirSync(this.dir, { recursive: true });
    return this.dir;
  }

  /** file 을 흘려 읽으며 sha256 을 내고 임시 이름에 쓴 뒤, digest 와 같으면 <digest>.<확장자> 로 이름을 바꾼다. 이미 있으면 그대로 둔다. */
  async put(digest: string, mediaType: string, file: string): Promise<void> {
    if (this.find(digest)) return;
    const dir = this.folder();
    const part = path.join(dir, `.${digest}.${randomBytes(6).toString('hex')}.part`);
    const hash = createHash('sha256');
    try {
      await pipeline(
        fs.createReadStream(file),
        new Transform({
          transform(chunk: Buffer, _enc, cb) {
            hash.update(chunk);
            cb(null, chunk);
          },
        }),
        fs.createWriteStream(part, { flags: 'wx' }),
      );
      if (hash.digest('hex') !== digest) throw new Error('The sha256 of the original differs from its name. It was not put in');
      if (this.find(digest)) fs.rmSync(part, { force: true });
      else fs.renameSync(part, path.join(dir, `${digest}${largeFileExtension(mediaType)}`));
    } catch (e) {
      fs.rmSync(part, { force: true });
      throw e;
    }
  }

  open(digest: string): { bytes: number; stream: Readable } | null {
    const file = this.find(digest);
    if (!file) return null;
    return { bytes: fs.statSync(file).size, stream: fs.createReadStream(file) };
  }

  has(digest: string): boolean {
    return this.find(digest) !== null;
  }

  remove(digest: string): void {
    const file = this.find(digest);
    if (file) fs.rmSync(file, { force: true });
  }

  stats(): { files: number; bytes: number } {
    const out = { files: 0, bytes: 0 };
    if (!this.dir || !fs.existsSync(this.dir)) return out;
    for (const name of fs.readdirSync(this.dir)) {
      if (!FILE.test(name)) continue;
      out.files += 1;
      out.bytes += fs.statSync(path.join(this.dir, name)).size;
    }
    return out;
  }

  /** 메모리 DB 의 임시 폴더를 지운다. 파일 옆의 폴더는 그대로 둔다. */
  close(): void {
    if (this.temporary && this.dir) fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
