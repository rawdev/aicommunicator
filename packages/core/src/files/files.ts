// 작업의 파일(rawdev 2026-11-25 "2번으로 하자", "그림뿐만 아니라 모든 파일에 대해서 가능해야해", "다시 설명하지만 파일을 ai가 직접 읽게
// 하지말고 플러그인을 통해서 읽게 해줘", "뺄때 삭제를 물어봐"). 사람이 화면에서 올린 파일을 코어가 맡는다. 플러그인 record 에는 파일 id
// (file-3)만 두고, 플러그인 화면은 호스트를 거쳐 줄인 모양이나 작은 원본을 읽으며, 출력 파일에는 코어가 읽을 때 원본을 합친다. AI 는 파일을
// 직접 읽지 않는다. 코어가 플러그인에 그 record 가 가리키는 파일의 사실(과 글 파일의 줄인 글)을 건네고, 플러그인이 AI 에게 보일 것을 정한다.
//
// 원본이 10MB 까지면 바이트가 작업의 blob 에 들어 history 와 함께 다닌다. 넘으면 history 밖의 큰 원본 보관소에 두고, 어느 record 도 가리키지
// 않게 되면 사람에게 완전히 지울지 묻는다(지우기 전에 되돌릴 수 없다고 알린다). 작은 파일은 history 의 일부라 묻지도 지우지도 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { WorkFileFacts } from '@aic/plugin-sdk';
import type { RecordId } from '@aic/protocol';
import { AicError, type Engine, type RequestContext } from '../engine/engine.ts';
import type { StateView } from '../history/history.ts';
import type { Reads } from '../reads/reads.ts';
import { PNG_SIDE_MAX, REDUCIBLE_RASTERS } from '../render/png.ts';
import { safeOutputName } from '../store/bundle.ts';
import type { DocTx, OutputFileAsset, WorkFileKind, WorkFileRow } from '../store/store.ts';
import { binaryMediaType, decodesAs, kindOf, looksLikeSvg, otherEncodings, RASTER_TYPES, rasterDimensions, rasterOfFile, scanFile, sniffBinary, textMediaType } from './detect.ts';
import { byFileNumber, collectFileIds, fileFacts, FILE_ID } from './facts.ts';
import { copyLocalImage } from './local.ts';
import { MAX_MERGED_HTML_BYTES, mergedBytes, type MergeSource } from './merge.ts';
import { fileCard, makeReduced, sizeText } from './reduce.ts';
import { checkSvg } from './svg.ts';

// 파일 id 의 모양과 값 안의 파일 id 모으기는 엔진의 plan 도 쓰므로 facts.ts 에 있다. 전에 부르던 곳이 그대로 쓰게 여기서도 내보낸다
export { collectFileIds, FILE_ID };

/** 화면과 목록이 보는 파일 하나. */
export interface FileView {
  id: string;
  kind: WorkFileKind;
  mediaType: string;
  encoding: string | null;
  bytes: number;
  fileName: string;
  large: boolean;
  width?: number;
  height?: number;
  /** 줄인 모양의 종류. 없으면 null 이다(작은 그림과 짧은 글은 원본이 줄인 모양이다). */
  reduced: 'image' | 'text' | null;
  /** 원본이 이 저장소에 있다. */
  original: boolean;
  originalRemovedAt: string | null;
  createdAt: string;
  /** 지금 record 가운데 이 파일 id 를 가리키는 것이 있다(목록에만 있다). */
  inUse?: boolean;
  /** 화면이 지울지 물을 파일(원본이 있는 큰 파일이고 쓰이지 않으며 남기기로 하지 않았다). 목록에만 있다. */
  ask?: boolean;
}

/** 플러그인에 건네는 파일의 사실(rawdev 2026-11-25 "플러그인을 통해서 읽게 해줘"). 모양은 plugin-sdk 의 WorkFileFacts 다. 바이트와 data: 주소는 없다. */
export type PluginFileFacts = WorkFileFacts;

/** add_file 이 AI 에게 돌려주는 파일 하나(pickFile 의 답과 같은 칸). 바이트, data: 주소, 원래 경로는 없다. */
export type LocalImageView = Pick<FileView, 'id' | 'kind' | 'mediaType' | 'bytes' | 'fileName' | 'large' | 'width' | 'height' | 'reduced'>;

/** 플러그인을 한 번 부를 때 건네는 글(text)의 글자 수 합의 한도. 넘으면 뒤의 파일은 text 없이 textOmitted 다. */
export const PLUGIN_FILE_TEXT_TOTAL = 200_000;
/** 파일이 없는 작업을 바뀐 것마다 다시 보지 않는 시간. */
const NO_FILES_RECHECK_MS = 30_000;

function view(row: WorkFileRow): FileView {
  return {
    id: row.id,
    kind: row.kind,
    mediaType: row.mediaType,
    encoding: row.encoding,
    bytes: row.bytes,
    fileName: row.fileName,
    large: row.large,
    ...(row.width !== null && row.height !== null ? { width: row.width, height: row.height } : {}),
    reduced: row.reducedKind,
    original: row.originalRemovedAt === null,
    originalRemovedAt: row.originalRemovedAt,
    createdAt: row.createdAt,
  };
}

/** 상태의 record(owner 를 주면 그 인스턴스의 것만)가 가리키는 파일 id. */
export function fileIdsInState(state: StateView, owner?: RecordId): Set<string> {
  const out = new Set<string>();
  for (const r of state.values()) if (owner === undefined || r.owner === owner) collectFileIds(r.content, out);
  return out;
}

/** 원본 blob 의 글. 글 파일을 읽은 인코딩으로 푼다. */
function decodeText(bytes: Buffer, encoding: string | null): string {
  return new TextDecoder(encoding ?? 'utf-8').decode(bytes);
}

/**
 * 플러그인에 건넬 파일의 사실. 그 인스턴스의 record 가 가리키는 파일만이고, 하나도 가리키지 않으면 null 이다(파일 표를 읽지 않는다). 글
 * 파일에는 줄인 글을 싣되, 한 번에 PLUGIN_FILE_TEXT_TOTAL 자까지다. 원본이 없는지는 줄의 original_removed_at 으로 안다.
 */
export async function pluginFileFacts(tx: DocTx, state: StateView, owner: RecordId): Promise<Record<string, PluginFileFacts> | null> {
  const ids = fileIdsInState(state, owner);
  if (ids.size === 0) return null;
  const rows = new Map((await tx.workFiles()).map((r) => [r.id, r]));
  const out: Record<string, PluginFileFacts> = {};
  let total = 0;
  for (const id of [...ids].sort(byFileNumber)) {
    const row = rows.get(id);
    if (!row) continue;
    const facts: PluginFileFacts = fileFacts(row);
    if (row.kind === 'text') {
      const source = row.reducedKind === 'text' && row.reduced ? await tx.blobBytes(row.reduced) : !row.large && row.originalRemovedAt === null ? await tx.blobBytes(row.digest) : null;
      if (source) {
        const text = row.reducedKind === 'text' ? source.toString('utf8') : decodeText(source, row.encoding);
        const chars = Array.from(text).length;
        if (total + chars <= PLUGIN_FILE_TEXT_TOTAL) {
          facts.text = text;
          total += chars;
        } else facts.textOmitted = true;
      }
    }
    out[id] = facts;
  }
  return Object.keys(out).length ? out : null;
}

/** 받은 파일 이름을 보이기만 하는 이름으로 고친다. 경로 부분은 떼고, 위험한 글자를 바꾸고 줄인다. */
export function safeFileName(name: unknown): string {
  const raw = typeof name === 'string' ? name.split(/[\\/]/).pop() ?? '' : '';
  const m = /^(.*?)(\.[A-Za-z0-9]{1,10})?$/.exec(raw.trim());
  return safeOutputName(m?.[1] || 'file', (m?.[2] ?? '').toLowerCase(), new Set());
}

/** 파일 하나의 내용(GET .../files/<file>). body 는 작은 것은 바이트, 큰 원본은 흘려 읽는 것이다. */
export interface FileContent {
  row: WorkFileRow;
  mediaType: string;
  /** 원본이 아니라 줄인 모양이다. 그 종류. */
  reduced: 'image' | 'text' | null;
  originalAbsent: boolean;
  bytes: number;
  body: Buffer | Readable;
}

/** 화면이 사람에게 내려받게 하는 파일 하나(GET .../files/<file>/download). body 는 작은 원본은 바이트, 큰 원본은 흘려 읽는 것이다. */
export interface FileDownload {
  row: WorkFileRow;
  /** 내려받을 이름. safeFileName 을 지났다. */
  fileName: string;
  bytes: number;
  body: Buffer | Readable;
}

/** 출력에 합칠 파일 하나. 크기는 합친 파일의 크기를 미리 셀 때 쓴다. */
export interface FileSource extends MergeSource {
  file: string;
  fileName: string;
  bytes: number;
  /**
   * drawOriginal 의 큰 원본. 그리는 쪽(drawFiles)이 파일로 쓸 때 cap 바이트를 넘으면 멈추고, 쓴 바이트에서 형식과 크기를 다시 보아 맞지 않으면
   * small(줄인 그림, 없으면 그리지 않음)을 쓴다.
   */
  check?: { cap: number; small: FileSource | null };
}

/** 코어가 그릴 그림 파일 하나(drawFiles). path 는 부르는 쪽이 만든 임시 폴더의 파일이다. reduced 면 원본 대신 줄인 그림이다. */
export interface DrawFile {
  path: string;
  mediaType: string;
  reduced: boolean;
}

/**
 * 합칠 것을 고르는 법. file 은 출력 파일(내려받기, 묶음): 원본이 있으면 원본, 없으면 그림의 줄인 그림. draw 와 drawOriginal 은 코어가 SVG 를
 * 그릴 때(read_image, read_content, PNG 저장): 그림만이고, draw 는 줄인 그림을 먼저, drawOriginal 은 원본을 먼저 쓴다. draw 는 큰 원본을
 * 그리지 않는다(AI 가 읽는 그림은 1024px 이하라 원본이 필요 없고, 그리는 프로세스가 큰 원본을 통째로 풀어야 한다). drawOriginal 은 큰 원본도
 * 가장 긴 변이 PNG_SIDE_MAX 이하이고 바이트가 reduceImageMaxBytes 이하면 그린다(drawsLargeOriginal). 4096×4096 그림은 10MB 를 넘기 쉬워,
 * 줄인 그림으로 저장하면 1024px 를 늘린 흐린 PNG 가 된다. 그리는 쪽은 sources 가 아니라 drawFiles 를 부른다.
 */
export type MergeMode = 'file' | 'draw' | 'drawOriginal';

export class WorkFiles {
  constructor(
    private readonly engine: Engine,
    private readonly reads: Reads,
  ) {}

  private tx<T>(ctx: RequestContext, work: (tx: DocTx) => Promise<T>): Promise<T> {
    return this.engine.storage.transaction(ctx.documentId, async (tx) => {
      if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
      if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
      return work(tx);
    });
  }

  /** 화면에 알리는 한도(capabilities().files). */
  capabilities(): { maxBytes: number; largeBytes: number } {
    return { maxBytes: this.engine.fileLimits.maxBytes, largeBytes: this.engine.fileLimits.largeBytes };
  }

  /**
   * 사람의 화면이 보는 상태에서 쓰이는 파일 id(rawdev 2026-11-25 "뺄때 삭제를 물어봐"). 지금 record(지운 것은 빼고)의 내용 어디든 파일 id 와
   * 똑같은 글 값이 있으면 쓰인다. 사람이 없으면 공통 상태다.
   */
  private async inUse(tx: DocTx): Promise<Set<string>> {
    const human = (await tx.participants()).find((p) => p.kind === 'human');
    const state = human && (await tx.branch(human.id)) ? await this.reads.screenState(tx, human.id) : await this.engine.history.commonState(tx);
    return fileIdsInState(state);
  }

  /** 다시 쓰이게 된 파일의 [남기기] 를 지운다. 그래야 다시 빠질 때 또 묻는다. 파일 줄과 쓰이는 id 를 돌려준다. */
  private async sync(tx: DocTx): Promise<{ rows: WorkFileRow[]; used: Set<string> }> {
    const rows = await tx.workFiles();
    if (rows.length === 0) return { rows, used: new Set() };
    const used = await this.inUse(tx);
    for (const r of rows) {
      if (r.keptUnusedAt && used.has(r.id)) {
        await tx.setWorkFileKeptUnused(r.id, null);
        r.keptUnusedAt = null;
      }
    }
    return { rows, used };
  }

  private listed(row: WorkFileRow, used: Set<string>): FileView {
    const inUse = used.has(row.id);
    return { ...view(row), inUse, ask: row.large && row.originalRemovedAt === null && !inUse && row.keptUnusedAt === null };
  }

  /**
   * 바뀐 것이 저장된 뒤(사람과 AI 의 조작 모두). 파일이 있는 작업이면 쓰이는지 보고, 다시 쓰인 파일의 [남기기] 를 지우며, 화면이 물을 파일의
   * id 를 돌려준다. 원본이 있는 큰 파일이 하나도 없으면 null 이다(화면에 알릴 것이 없다). 그런 파일이 있으면 물을 것이 없어도 빈 목록을
   * 돌려주어 화면이 띠를 다시 그리게 한다(되돌리기로 다시 쓰이게 된 파일의 띠를 닫는다). 파일이 없는 작업은 파일 표 한 번만 읽는다.
   */
  async afterCommit(documentId: string): Promise<string[] | null> {
    // 파일이 없다고 본 작업은 잠시 다시 보지 않는다. 이 코어로 파일을 더하면 바로 다시 본다. 다른 코어가 같은 DB 에 더한 것은 늦게 안다
    if ((this.noFilesUntil.get(documentId) ?? 0) > Date.now()) return null;
    return this.engine.storage.transaction(documentId, async (tx) => {
      const { rows, used } = await this.sync(tx);
      if (rows.length === 0) this.noFilesUntil.set(documentId, Date.now() + NO_FILES_RECHECK_MS);
      if (!rows.some((r) => r.large && r.originalRemovedAt === null)) return null;
      return rows.filter((r) => this.listed(r, used).ask).map((r) => r.id);
    });
  }

  /** 파일이 없다고 본 작업과 다시 볼 때. afterCommit 이 바뀐 것마다 파일 표를 읽지 않게 한다. */
  private readonly noFilesUntil = new Map<string, number>();

  /** 작업의 파일 목록(넣은 차례). 쓰이는지와 물을지를 함께 싣는다. */
  async list(ctx: RequestContext): Promise<FileView[]> {
    const rows = await this.tx(ctx, async (tx) => {
      const { rows: all, used } = await this.sync(tx);
      return all.map((r) => ({ digest: r.digest, view: this.listed(r, used) }));
    });
    // 큰 원본이 보관소에서 없어졌으면(사람이 폴더에서 지운 것) 원본이 없는 것으로 보인다
    for (const r of rows) if (r.view.large && r.view.original && !(await this.engine.storage.hasLargeFile(ctx.documentId, r.digest))) Object.assign(r.view, { original: false, ask: false });
    return rows.map((r) => r.view);
  }

  /**
   * 사람이 올린 파일을 받는다. file 은 코어가 정한 임시 파일이고 부르는 쪽이 지운다. 형식은 내용으로 가리고(detect.ts), 내용이 SVG 면 SVG
   * 검사를 지나야 받는다. 같은 작업에 같은 바이트가 이미 있으면 그 파일을 돌려준다(원본을 지운 큰 파일이면 원본을 되살린다). 줄인 모양과 큰
   * 원본은 저장 작업 밖에서 만들고 넣은 뒤, 저장 작업 하나로 줄과 blob 을 넣는다.
   */
  async add(ctx: RequestContext, file: string, name: unknown): Promise<{ file: FileView; existed: boolean; summary: string; note?: string }> {
    const limits = this.engine.fileLimits;
    const size = fs.statSync(file).size;
    if (size > limits.maxBytes) throw new AicError('RESOURCE_LIMIT', `The file is ${sizeText(size)}, over the limit (${sizeText(limits.maxBytes)})`, 'file_too_large');
    const fileName = safeFileName(name);
    const scan = await scanFile(file);
    let mediaType = sniffBinary(scan.head);
    let encoding: string | null = null;
    let textChars: number | null = null;
    let dims: { width: number; height: number } | null = null;
    if (mediaType && RASTER_TYPES.has(mediaType)) {
      dims = rasterDimensions(file, mediaType, scan.head);
      // 그림의 머리로 보이지만 크기를 읽지 못하면 그림으로 보이지 않는다. 모르는 파일로 받는다
      if (!dims) mediaType = 'application/octet-stream';
    } else if (!mediaType) {
      if (scan.utf8Chars !== null) [encoding, textChars] = ['utf-8', scan.utf8Chars];
      else {
        for (const enc of otherEncodings(scan)) {
          const chars = await decodesAs(file, enc);
          if (chars !== null) {
            [encoding, textChars] = [enc, chars];
            break;
          }
        }
      }
      // SVG 는 내용으로만 가린다. UTF-8 글의 맨 위 요소가 <svg 면 이름과 상관없이 SVG 검사를 지나야 받는다
      if (encoding === 'utf-8' && looksLikeSvg(new TextDecoder().decode(scan.head))) {
        if (size > limits.svgMaxBytes) throw new AicError('RESOURCE_LIMIT', `SVG is accepted up to ${sizeText(limits.svgMaxBytes)} (this file is ${sizeText(size)})`, 'svg_too_large');
        dims = checkSvg(fs.readFileSync(file, 'utf8'));
        [mediaType, encoding, textChars] = ['image/svg+xml', null, null];
      } else mediaType = encoding ? textMediaType(fileName, encoding) : binaryMediaType(fileName);
    }
    const kind = kindOf(mediaType!, encoding !== null);
    const large = size > limits.largeBytes && mediaType !== 'image/svg+xml';
    const digest = scan.digest;
    this.noFilesUntil.delete(ctx.documentId);

    // 같은 바이트가 이미 있으면 그것이다. 원본을 지운 큰 파일이면 원본을 다시 넣는다
    const existing = await this.tx(ctx, (tx) => tx.workFileByDigest(digest));
    if (existing) {
      if (existing.large && existing.originalRemovedAt !== null) {
        await this.engine.storage.putLargeFile(ctx.documentId, digest, existing.mediaType, file);
        // 되살린 원본도 새 파일처럼 쓰였다가 빠질 때 묻는다
        existing.keptUnusedAt ??= new Date().toISOString();
        await this.tx(ctx, async (tx) => {
          await tx.setWorkFileOriginalRemoved(existing.id, null);
          await tx.setWorkFileKeptUnused(existing.id, existing.keptUnusedAt);
        });
        existing.originalRemovedAt = null;
      }
      return { file: view(existing), existed: true, summary: `The same file already exists: ${existing.id} (${existing.fileName})` };
    }

    const { reduced, note } = await makeReduced({ file, mediaType: mediaType!, kind, encoding, bytes: size, width: dims?.width ?? null, height: dims?.height ?? null, large, head: scan.head, textChars, limits });
    if (large) await this.engine.storage.putLargeFile(ctx.documentId, digest, mediaType!, file);
    const row = await this.tx(ctx, async (tx) => {
      const again = await tx.workFileByDigest(digest);
      if (again) return { row: again, existed: true };
      const id = await tx.nextId('file-');
      const now = new Date().toISOString();
      if (!large) await tx.putBlobBytes(fs.readFileSync(file));
      const reducedDigest = reduced ? await tx.putBlobBytes(reduced.bytes) : null;
      const r: WorkFileRow = {
        id,
        digest,
        mediaType: mediaType!,
        kind,
        encoding,
        bytes: size,
        fileName,
        width: dims?.width ?? null,
        height: dims?.height ?? null,
        reducedKind: reduced?.kind ?? null,
        reduced: reducedDigest,
        large,
        originalRemovedAt: null,
        // 새 파일은 아직 어느 record 도 쓰지 않는다. 쓰였다가 빠질 때 묻도록 처음에는 남기기로 둔다(쓰이면 sync 가 지운다)
        keptUnusedAt: now,
        createdBy: ctx.participant,
        createdAt: now,
      };
      await tx.insertWorkFile(r);
      return { row: r, existed: false };
    });
    // 넣는 사이 다른 작업이 같은 원본을 지웠으면(그 작업의 마지막 줄을 지운 때) 다시 넣는다
    if (large && !(await this.engine.storage.hasLargeFile(ctx.documentId, digest))) await this.engine.storage.putLargeFile(ctx.documentId, digest, mediaType!, file);
    const r = row.row;
    const what = `${r.id}: ${r.fileName} (${r.kind}, ${r.mediaType}, ${sizeText(r.bytes)}${r.large ? ', a large file, so the original is kept outside the change history' : ''})`;
    return { file: view(r), existed: row.existed, summary: row.existed ? `The same file already exists: ${what}` : `Added a file: ${what}`, ...(note ? { note } : {}) };
  }

  /**
   * 이 컴퓨터의 그림 파일을 경로로 받는다(MCP add_file, rawdev 2026-11-29). 경로의 검사와 복사는 local.ts 의 copyLocalImage 가 하고, 그림이면
   * 코어의 임시 폴더에 둔 복사본을 add 로 받는다. 그림이 아니면 add 를 부르지 않으므로 파일 줄이 생기지 않는다. 임시 폴더는 끝나면 지운다. 답에는
   * 바이트, data: 주소, 원래 경로를 넣지 않는다. 이름은 name, 없으면 경로의 마지막 이름이고 보이기만 한다.
   */
  async addLocalImage(ctx: RequestContext, given: unknown, name: unknown): Promise<{ file: LocalImageView; existed: boolean; summary: string }> {
    // 없는 작업이나 참여자가 아닌 쪽이면 큰 파일을 복사하기 전에 거절한다
    await this.tx(ctx, async () => undefined);
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aic-add-file-'));
    try {
      const copy = await copyLocalImage(given, this.engine.fileLimits.maxBytes, dir);
      const r = await this.add(ctx, copy, typeof name === 'string' && name.trim() ? name : path.basename(given as string));
      const f = r.file;
      return {
        file: { id: f.id, kind: f.kind, mediaType: f.mediaType, bytes: f.bytes, fileName: f.fileName, large: f.large, ...(f.width !== undefined ? { width: f.width, height: f.height } : {}), reduced: f.reduced },
        existed: r.existed,
        summary: r.summary,
      };
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  }

  /** 원본이 지금 있는가. 작은 파일은 blob 에 함께 들었다. 큰 파일은 지우지 않았고 보관소에 있어야 한다. */
  private async originalPresent(ctx: RequestContext, row: WorkFileRow): Promise<boolean> {
    if (row.originalRemovedAt !== null) return false;
    return !row.large || this.engine.storage.hasLargeFile(ctx.documentId, row.digest);
  }

  /**
   * 파일의 내용. reduced 면 줄인 모양(줄인 그림은 PNG, 줄인 글은 UTF-8 글)이고, 줄인 모양이 없으면 작은 원본이다(짧은 글은 UTF-8 로 풀어 준다).
   * reduced 가 아니면 원본이고, 원본이 없으면 그림의 줄인 그림이다. 줄 것이 없으면 null 이다.
   */
  async content(ctx: RequestContext, id: string, reduced: boolean): Promise<FileContent | null> {
    if (!FILE_ID.test(id)) return null;
    // 줄과 아래에서 쓸 blob 을 저장 작업 하나에서 읽는다. 원격 DB 에서는 저장 작업마다 왕복이 더 들기 때문이다. 작은 파일은 원본이 있는지가
    // 줄 하나로 정해지므로 쓸 blob 을 미리 안다. 큰 파일은 원본이 있는지를 보관소에 물어야 하므로 지금처럼 쓸 때 읽는다
    const read = await this.tx(ctx, async (tx) => {
      const row = await tx.workFile(id);
      if (!row) return null;
      const bytes = new Map<string, Buffer | null>();
      const get = async (digest: string) => {
        if (!bytes.has(digest)) bytes.set(digest, await tx.blobBytes(digest));
        return bytes.get(digest)!;
      };
      if (!row.large) {
        const small = row.originalRemovedAt === null;
        const image = row.reducedKind === 'image' && row.reduced !== null;
        if (reduced) {
          const r = row.reduced ? await get(row.reduced) : null;
          if ((!r || !row.reducedKind) && small) await get(row.digest);
        } else if (small) {
          if (!(await get(row.digest)) && image) await get(row.reduced!);
        } else if (image) await get(row.reduced!);
      }
      return { row, bytes };
    });
    if (!read) return null;
    const { row, bytes } = read;
    const present = await this.originalPresent(ctx, row);
    const blob = async (digest: string) => (bytes.has(digest) ? bytes.get(digest)! : this.tx(ctx, (tx) => tx.blobBytes(digest)));
    const reducedOut = async (): Promise<FileContent | null> => {
      const bytes = row.reduced ? await blob(row.reduced) : null;
      if (!bytes || !row.reducedKind) return null;
      return { row, mediaType: row.reducedKind === 'image' ? 'image/png' : 'text/plain; charset=utf-8', reduced: row.reducedKind, originalAbsent: !present, bytes: bytes.length, body: bytes };
    };
    const originalOut = async (): Promise<FileContent | null> => {
      if (!present) return null;
      if (!row.large) {
        const bytes = await blob(row.digest);
        return bytes ? { row, mediaType: row.mediaType, reduced: null, originalAbsent: false, bytes: bytes.length, body: bytes } : null;
      }
      const opened = await this.engine.storage.readLargeFile(ctx.documentId, row.digest);
      return opened ? { row, mediaType: row.mediaType, reduced: null, originalAbsent: false, bytes: opened.bytes, body: opened.stream } : null;
    };
    if (reduced) {
      const r = await reducedOut();
      if (r) return r;
      if (row.large) return null;
      const o = await originalOut();
      // 짧은 글은 원본이 줄인 모양이다. 화면이 풀 수 있게 UTF-8 로 준다
      if (o && row.kind === 'text' && Buffer.isBuffer(o.body)) {
        const text = Buffer.from(decodeText(o.body, row.encoding), 'utf8');
        return { ...o, mediaType: 'text/plain; charset=utf-8', bytes: text.length, body: text };
      }
      return o;
    }
    return (await originalOut()) ?? (row.reducedKind === 'image' ? reducedOut() : null);
  }

  /**
   * 화면이 사람에게 원본 그대로 내려받게 하는 파일 하나(호스트의 downloadFile, rawdev 2026-12-01 "모든 파일에 대해"). 내려받은 파일은 플러그인
   * 화면 밖으로 나가므로 결과물(fileAssetRows)과 같이 그 화면(instance, 빼면 편집 인스턴스)의 지금 record 가 가리키는 파일만 준다. 사람의 화면이
   * 그리는 상태(다른 참여자의 아직 합쳐지지 않은 변경을 얹은 것)에서 본다. 다른 인스턴스의 파일과 아무도 가리키지 않는 파일은 거절한다. 원본만
   * 주고 줄인 모양으로 대신하지 않으며, 원본을 지웠거나 이 컴퓨터에 없으면 거절한다. 큰 원본은 보관소에서 흘려 읽는다. 이름은 name, 없으면
   * 파일의 이름이고 둘 다 safeFileName 을 지난다(가져온 작업의 줄은 무엇이든 적을 수 있다).
   */
  async download(ctx: RequestContext, id: string, instance: RecordId | null, name: unknown): Promise<FileDownload> {
    if (!FILE_ID.test(id)) throw new AicError('INVALID_INPUT', `${id} is not a file id of the work (such as file-3)`);
    const { row, small } = await this.tx(ctx, async (tx) => {
      const inst = await this.engine.conceptInstance(tx, instance);
      if (!fileIdsInState(await this.reads.screenState(tx, ctx.participant), inst).has(id)) {
        throw new AicError('PERMISSION_DENIED', `No record of screen ${inst} points to ${id}, so it was not downloaded. A screen downloads only the files its records use`, 'file_not_used', undefined, { file: id });
      }
      const found = await tx.workFile(id);
      if (!found) throw new AicError('TARGET_NOT_FOUND', `File ${id} is not in this work`);
      // 작은 원본은 줄과 같은 저장 작업에서 읽는다
      return { row: found, small: !found.large && found.originalRemovedAt === null ? await tx.blobBytes(found.digest) : null };
    });
    const fileName = safeFileName(typeof name === 'string' && name.trim() ? name : row.fileName);
    const deleted = row.originalRemovedAt !== null;
    const gone = () =>
      new AicError('INVALID_STATE', `The original of ${row.id} (${row.fileName}) ${deleted ? 'was deleted' : 'is not on this computer'}, so it cannot be downloaded`, 'original_removed', undefined, { file: row.id, fileName: row.fileName, deleted });
    if (deleted) throw gone();
    if (!row.large) {
      if (!small) throw gone();
      return { row, fileName, bytes: small.length, body: small };
    }
    const opened = await this.engine.storage.readLargeFile(ctx.documentId, row.digest);
    if (!opened) throw gone();
    return { row, fileName, bytes: opened.bytes, body: opened.stream };
  }

  /** 그 파일의 카드(SVG). 없는 파일이면 null 이다. */
  async card(ctx: RequestContext, id: string): Promise<string | null> {
    if (!FILE_ID.test(id)) return null;
    const row = await this.tx(ctx, (tx) => tx.workFile(id));
    return row ? fileCard(row) : null;
  }

  /**
   * 큰 파일의 원본을 완전히 지운다. 지금 record 가 그 파일을 가리키면 지우지 않는다(INVALID_STATE). 되돌리기로 다시 쓰이게 된 파일을 늦게 온
   * 물음으로 지우지 않게 한다. 작은 파일은 history 의 일부라 지우지 않는다(removed: false). 줄과 줄인 그림은 남는다. 같은 저장소의 다른 작업이
   * 같은 원본을 쓰면 그 작업을 위해 보관소의 파일은 남긴다(이 작업에서는 원본이 없는 것이 된다). 두 번 불러도 된다.
   */
  async remove(ctx: RequestContext, id: string): Promise<{ removed: boolean; already?: true; file: FileView; summary: string }> {
    const out = await this.tx(ctx, async (tx) => {
      const row = FILE_ID.test(id) ? await tx.workFile(id) : null;
      if (!row) throw new AicError('TARGET_NOT_FOUND', `File ${id} is not in this work`);
      if ((await this.inUse(tx)).has(row.id)) throw new AicError('INVALID_STATE', `${row.id} (${row.fileName}) is not deleted because a record points to it now. Delete it after it is no longer used`, 'file_in_use');
      if (!row.large) return { row, removed: false, already: false };
      const already = row.originalRemovedAt !== null;
      if (!already) {
        row.originalRemovedAt = new Date().toISOString();
        await tx.setWorkFileOriginalRemoved(row.id, row.originalRemovedAt);
      }
      if (row.keptUnusedAt) await tx.setWorkFileKeptUnused(row.id, null);
      return { row, removed: true, already };
    });
    if (!out.removed) return { removed: false, file: view(out.row), summary: `${out.row.id} is a small file, so its bytes are part of the change history. It was not deleted` };
    const gone = await this.engine.storage.deleteLargeFile(ctx.documentId, out.row.digest);
    return {
      removed: true,
      ...(out.already ? { already: true as const } : {}),
      file: view(out.row),
      summary: `Deleted the original of ${out.row.id} (${out.row.fileName})${gone ? '' : '. Another work in the same storage uses the same original, so the file in the store was kept for that work'}${out.row.reducedKind === 'image' ? '. The reduced picture was kept' : ''}`,
    };
  }

  /** 쓰이지 않게 된 큰 파일을 남긴다. 다시 쓰였다 빠질 때까지 묻지 않는다. */
  async keep(ctx: RequestContext, id: string): Promise<{ file: FileView }> {
    return this.tx(ctx, async (tx) => {
      const row = FILE_ID.test(id) ? await tx.workFile(id) : null;
      if (!row) throw new AicError('TARGET_NOT_FOUND', `File ${id} is not in this work`);
      if (!row.keptUnusedAt) {
        row.keptUnusedAt = new Date().toISOString();
        await tx.setWorkFileKeptUnused(row.id, row.keptUnusedAt);
      }
      return { file: view(row) };
    });
  }

  /**
   * 출력의 asset:<키> 에 합칠 파일들. 줄이 없는 파일과 합칠 것이 없는 파일은 null 이다. 원본은 읽을 때 연다. 줄인 그림은 크기를 알려고 미리
   * 읽는다(작다). drawOriginal 의 큰 원본에는 check 가 붙는다. 그리는 쪽(drawFiles)이 파일로 쓴 뒤 바이트에서 형식과 크기를 다시 본다.
   */
  async sources(ctx: RequestContext, assets: OutputFileAsset[], mode: MergeMode): Promise<Map<string, FileSource | null>> {
    const rows = await this.tx(ctx, async (tx) => {
      const out = new Map<string, { row: WorkFileRow | null; reduced: Buffer | null }>();
      for (const a of assets) {
        const row = await tx.workFile(a.file);
        out.set(a.key, { row, reduced: row?.reducedKind === 'image' && row.reduced ? await tx.blobBytes(row.reduced) : null });
      }
      return out;
    });
    const result = new Map<string, FileSource | null>();
    for (const [key, { row, reduced }] of rows) {
      if (!row) {
        result.set(key, null);
        continue;
      }
      const present = await this.originalPresent(ctx, row);
      const base = { file: row.id, fileName: row.fileName };
      const original = (): FileSource => ({
        ...base,
        mediaType: row.mediaType,
        bytes: row.bytes,
        reduced: false,
        read: async () => {
          if (!row.large) return (await this.tx(ctx, (tx) => tx.blobBytes(row.digest))) ?? Buffer.alloc(0);
          const opened = await this.engine.storage.readLargeFile(ctx.documentId, row.digest);
          if (!opened) throw new AicError('INVALID_STATE', `The original of ${row.id} disappeared while reading it`);
          return opened.stream;
        },
      });
      const small: FileSource | null = reduced ? { ...base, mediaType: 'image/png', bytes: reduced.length, reduced: true, read: async () => reduced } : null;
      if (mode === 'file') result.set(key, present ? original() : small);
      else if (row.kind !== 'image') result.set(key, null);
      else if (mode === 'draw') result.set(key, small ?? (present && !row.large ? original() : null));
      else if (present && !row.large) result.set(key, original());
      else if (present && this.drawsLargeOriginal(row)) {
        // 큰 원본은 그릴 수 있는 크기일 때만 쓴다. 파일로 쓴 바이트가 그리기에 맞지 않으면 줄인 그림이다(reduced 로 셈한다)
        result.set(key, { ...original(), check: { cap: Math.min(row.bytes, this.engine.fileLimits.reduceImageMaxBytes), small } });
      } else result.set(key, small);
    }
    return result;
  }

  /**
   * 코어가 SVG 를 그릴 때(read_image, read_content, PNG 저장) asset:<키> 에 넣을 그림을 dir 의 파일로 쓴다(032 37절 9번, rawdev 2026-11-29).
   * dir 은 부르는 쪽이 그 요청을 위해 만든 임시 폴더이고 다 그린 뒤 지운다. 코어는 그림을 메모리에 통째로 모으지 않는다. 작은 파일은 blob 의
   * 바이트를 그대로 쓰고, 큰 원본은 보관소(SQLite 옆의 파일이든 PostgreSQL 의 조각이든)의 흐름을 파일로 흘려 쓴다. 파일 이름은 코어가 정한
   * 차례 번호다(키, 파일 이름, digest 는 쓰지 않는다). 큰 원본(check)은 줄에 적힌 바이트 수를 넘게 읽으면 멈추고, 쓴 파일의 첫 바이트로
   * 형식을, 머리로 가로와 세로를 다시 읽어 줄의 형식과 다르거나, 읽지 못하거나, 가장 긴 변이 PNG_SIDE_MAX 를 넘으면 줄인 그림을 쓴다.
   * 쓸 것이 없는 키는 null 이다.
   */
  async drawFiles(ctx: RequestContext, assets: OutputFileAsset[], mode: 'draw' | 'drawOriginal', dir: string): Promise<Map<string, DrawFile | null>> {
    const result = new Map<string, DrawFile | null>();
    let n = 0;
    for (const [key, s] of await this.sources(ctx, assets, mode)) {
      if (!s) {
        result.set(key, null);
        continue;
      }
      n += 1;
      const file = path.join(dir, String(n));
      if (!s.check) {
        await writeSource(s, file, Infinity);
        result.set(key, { path: file, mediaType: s.mediaType, reduced: s.reduced });
        continue;
      }
      // 원본이 읽는 사이 없어졌으면(INVALID_STATE) 줄인 그림이다
      const wrote = await writeSource(s, file, s.check.cap).catch((e: unknown) => {
        if (e instanceof AicError) return false;
        throw e;
      });
      const found = wrote ? rasterOfFile(file) : null;
      if (found && found.mediaType === s.mediaType && Math.max(found.width, found.height) <= PNG_SIDE_MAX) {
        result.set(key, { path: file, mediaType: s.mediaType, reduced: false });
      } else if (s.check.small) {
        await writeSource(s.check.small, file, Infinity);
        result.set(key, { path: file, mediaType: s.check.small.mediaType, reduced: true });
      } else result.set(key, null);
    }
    return result;
  }

  /**
   * 큰 원본을 PNG 저장에서 그릴지 줄의 값으로 먼저 본다. 그리는 프로그램이 읽는 그림(REDUCIBLE_RASTERS. WebP 는 빈 그림이 된다)이고, 가장
   * 긴 변이 PNG_SIDE_MAX 이하이며(PNG 의 가장 긴 변 한도라 그보다 큰 원본은 어차피 줄여 그린다), 바이트가 reduceImageMaxBytes 이하여야 한다
   * (줄인 그림을 만드는 원본의 한도와 같다. 그리는 프로세스가 원본을 통째로 풀기 때문이다). 줄은 가져온 작업의 것일 수 있으므로 파일로 쓴
   * 뒤 drawFiles 가 바이트에서 다시 본다.
   */
  private drawsLargeOriginal(row: WorkFileRow): boolean {
    return (
      row.kind === 'image' &&
      (REDUCIBLE_RASTERS as readonly string[]).includes(row.mediaType) &&
      row.width !== null &&
      row.height !== null &&
      Math.max(row.width, row.height) <= PNG_SIDE_MAX &&
      row.bytes <= this.engine.fileLimits.reduceImageMaxBytes
    );
  }

}

/**
 * 합칠 것 하나를 file 에 쓴다. 바이트는 그대로 쓰고, 흘려 읽는 것(큰 원본)은 흘려 쓴다. cap 바이트를 넘게 읽으면 그 자리에서 흐름을 멈추고
 * false 다(쓰다 만 파일이 남으면 부르는 쪽이 덮어쓰거나 임시 폴더와 함께 지운다).
 */
async function writeSource(s: MergeSource, file: string, cap: number): Promise<boolean> {
  const body = await s.read();
  if (Buffer.isBuffer(body)) {
    if (body.length > cap) return false;
    await fs.promises.writeFile(file, body);
    return true;
  }
  let over = false;
  let total = 0;
  async function* capped(): AsyncGenerator<Buffer> {
    for await (const chunk of body as AsyncIterable<Buffer>) {
      total += chunk.length;
      if (total > cap) {
        over = true;
        // 여기서 끝내면 for await 가 흐름을 닫는다(PostgreSQL 이면 남은 조각을 읽지 않는다)
        return;
      }
      yield chunk;
    }
  }
  await pipeline(capped(), fs.createWriteStream(file));
  return !over;
}

/**
 * 합친 출력 파일의 크기를 쓰기 전에 셈한다(rawdev 2026-11-25 "html은 최대 크기 제약을 둬"). 한도(MAX_MERGED_HTML_BYTES)를 넘으면 크기, 한도,
 * 가장 큰 파일들을 적어 거절한다. 브라우저가 그보다 큰 쪽을 제대로 열지 못하기 때문에 둔 한도다. HTML 과 SVG 모두 같다.
 */
export function checkMergedSize(text: string, sources: ReadonlyMap<string, FileSource | null>): number {
  const size = mergedBytes(text, sources);
  if (size <= MAX_MERGED_HTML_BYTES) return size;
  const biggest = [...new Map([...sources.values()].flatMap((s) => (s ? [[s.file, s] as const] : []))).values()].sort((a, b) => b.bytes - a.bytes).slice(0, 3);
  throw new AicError(
    'RESOURCE_LIMIT',
    `The output with merged files is ${sizeText(size)} (${size} bytes), over the limit of ${sizeText(MAX_MERGED_HTML_BYTES)}, so it was not made. The limit exists because browsers do not open a page larger than this reliably. Large files: ${biggest.map((s) => `${s.file} ${s.fileName} (${sizeText(s.bytes)})`).join(', ')}`,
    'merged_too_large',
    undefined,
    { bytes: size, limit: MAX_MERGED_HTML_BYTES, largest: biggest.map((s) => ({ file: s.file, fileName: s.fileName, bytes: s.bytes })) },
  );
}
