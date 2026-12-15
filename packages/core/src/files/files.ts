// 작업의 파일(rawdev 2026-11-25 "2번으로 하자", "그림뿐만 아니라 모든 파일에 대해서 가능해야해", "다시 설명하지만 파일을 ai가 직접 읽게
// 하지말고 플러그인을 통해서 읽게 해줘", "뺄때 삭제를 물어봐"). 사람이 화면에서 올린 파일을 코어가 맡는다. 플러그인 record 에는 파일 id
// (file-3)만 두고, 플러그인 화면은 호스트를 거쳐 줄인 모양이나 작은 원본을 읽으며, 출력 파일에는 코어가 읽을 때 원본을 합친다. AI 는 파일을
// 직접 읽지 않는다. 코어가 플러그인에 그 record 가 가리키는 파일의 사실(과 글 파일의 줄인 글)을 건네고, 플러그인이 AI 에게 보일 것을 정한다.
//
// 원본이 10MB 까지면 어디에서 왔든 바이트가 작업의 blob 에 들어 history 와 함께 다닌다(work-folder.md 2절 12번, 15절 1번). 넘으면 원본을 DB 에
// 두지 않고 작업 폴더에만 둔다(2절 14번, 15절 2번). 폴더 기능이 없는 코어(엔진만 쓰는 곳)는 지금처럼 history 밖의 큰 원본 보관소에 두고, 어느
// record 도 가리키지 않게 되면 사람에게 완전히 지울지 묻는다(지우기 전에 되돌릴 수 없다고 알린다). 작은 파일은 history 의 일부라 묻지도 지우지도 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { WorkFileFacts } from '@aic/plugin-sdk';
import type { RecordId } from '@aic/protocol';
import { AicError, type Engine, type RequestContext } from '../engine/engine.ts';
import type { StateView } from '../history/history.ts';
import { counted } from '../plural.ts';
import type { Reads } from '../reads/reads.ts';
import { PNG_SIDE_MAX, REDUCIBLE_RASTERS } from '../render/png.ts';
import { safeOutputName } from '../store/bundle.ts';
import type { DocTx, OutputCopy, OutputFileAsset, OutputRow, RevisionRow, WorkFileKind, WorkFileLocation, WorkFileRow } from '../store/store.ts';
import { binaryMediaType, decodesAs, kindOf, looksLikeSvg, otherEncodings, RASTER_TYPES, rasterDimensions, rasterOfFile, scanFile, sniffBinary, textMediaType } from './detect.ts';
import { byFileNumber, collectFileIds, fileFacts, FILE_ID } from './facts.ts';
import {
  commitOf,
  FILES_DIR,
  freeName,
  isInside,
  mismatchError,
  OUTPUTS_DIR,
  relativeOf,
  SCREENS_DIR,
  secretFileError,
  secretName,
  secretPathProblem,
  writeAtomic,
  writtenByCore,
  type FolderMismatch,
  type WatchedFile,
  type WorkFolders,
} from './folder.ts';
import { copyLocalImage, realLocalFile } from './local.ts';
import { dataMediaType, jsonMergeText, MAX_MERGED_HTML_BYTES, mergedBytes, type MergeSource } from './merge.ts';
import { fileCard, makeReduced, sizeText, type Reduced } from './reduce.ts';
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
  /** 원본이 이 저장소에 있다. 작업 폴더의 파일은 늘 참이다(폴더와 견주는 것은 원본을 읽을 때다). */
  original: boolean;
  originalRemovedAt: string | null;
  createdAt: string;
  /** 원본이 있는 곳(work-folder.md 4절 2번). folder 면 path 가 작업 폴더 안의 상대 경로다. */
  location: WorkFileLocation;
  path?: string;
  /** 플러그인이 plan 의 답으로 만든 파일이면 그 플러그인의 패키지 id(draft_3d_shape_files.md 4.2절). */
  plugin?: string;
  /** 지금 record 가운데 이 파일 id 를 가리키는 것이 있다(목록에만 있다). */
  inUse?: boolean;
  /** 화면이 지울지 물을 파일(원본이 있는 큰 파일이고 쓰이지 않으며 남기기로 하지 않았다). 목록에만 있다. */
  ask?: boolean;
}

/** 플러그인에 건네는 파일의 사실(rawdev 2026-11-25 "플러그인을 통해서 읽게 해줘"). 모양은 plugin-sdk 의 WorkFileFacts 다. 바이트와 data: 주소는 없다. */
export type PluginFileFacts = WorkFileFacts;

/**
 * add_file 이 AI 에게 돌려주는 파일 하나(pickFile 의 답과 같은 칸). 바이트, data: 주소, 원래 경로는 없다. 작업 폴더의 파일이면 폴더 안의 상대 경로
 * (path)와 이 컴퓨터의 절대 경로(full_path)가 있다. AI 가 사람에게 파일이 어디 있는지 말하게 하려는 것이다(work-folder.md 12절 26번).
 */
export type LocalImageView = Pick<FileView, 'id' | 'kind' | 'mediaType' | 'bytes' | 'fileName' | 'large' | 'width' | 'height' | 'reduced' | 'location' | 'path'> & { full_path?: string };

/** 받은 파일에서 내용으로 알아낸 것(WorkFiles.detect). */
interface Detected {
  size: number;
  digest: string;
  head: Buffer;
  mediaType: string;
  kind: WorkFileKind;
  encoding: string | null;
  textChars: number | null;
  dims: { width: number; height: number } | null;
  large: boolean;
}

/** 플러그인을 한 번 부를 때 건네는 글(text)의 글자 수 합의 한도. 넘으면 뒤의 파일은 text 없이 textOmitted 다. */
export const PLUGIN_FILE_TEXT_TOTAL = 200_000;
/**
 * 그림을 그리는 부름(renderOutput 의 svg)에 건네는 플러그인이 만든 파일의 글 전체의 글자 수 합의 한도(draft_3d_shape_files.md 6.2절 2번, 10절 9번).
 * 넘으면 뒤의 파일은 text 없이 textOmitted 다. 지금 3D 모양을 모두 합친 한도와 같다.
 */
export const PLUGIN_DRAW_TEXT_TOTAL = 5_000_000;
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
    location: row.location ?? 'db',
    ...(row.path ? { path: row.path } : {}),
    ...(row.plugin ? { plugin: row.plugin } : {}),
  };
}

/** 작업 폴더의 파일 줄을 지켜보는 파일로. */
export function watchedFile(row: WorkFileRow): WatchedFile {
  return { kind: 'file', id: row.id, fileName: row.fileName, path: row.path ?? '', digest: row.digest, bytes: row.bytes, commit: row.vcsCommit ?? null };
}

/**
 * 작업 폴더에 있는 결과 파일 하나. output 은 폴더에만 둔 결과 파일(바이트가 10MB 를 넘는 결과물과 1.0.0, 1.1.0 이 폴더에 쓴 것, work-folder.md 15절
 * 3번, 10번)이고, copy 는 DB 의 결과물을 이 컴퓨터의 폴더에 쓴 사본(15절 4번)이다. at 은 폴더에 쓴 때다.
 */
export interface FolderOutput {
  kind: 'output' | 'copy';
  row: OutputRow;
  path: string;
  digest: string;
  bytes: number;
  at: string;
  commit: string | null;
}

/** 폴더에 있는 결과 파일을 지켜보는 파일로. 사본의 이름은 폴더에 쓴 이름이다(" (2)" 가 붙었을 수 있다). */
export function watchedOutput(e: FolderOutput): WatchedFile {
  return { kind: e.kind, id: e.row.id, fileName: e.kind === 'copy' ? path.posix.basename(e.path) : e.row.fileName, path: e.path, digest: e.digest, bytes: e.bytes, commit: e.commit };
}

/** 폴더에만 둔 결과 파일의 줄 하나를 FolderOutput 으로. path 가 있는 줄에만 쓴다. */
export function folderOnlyOutput(o: OutputRow): FolderOutput {
  return { kind: 'output', row: o, path: o.path ?? '', digest: o.digest, bytes: o.bytes, at: o.createdAt, commit: o.vcsCommit ?? null };
}

/** 결과물의 사본 하나를 FolderOutput 으로. */
export function copyOutput(o: OutputRow, c: OutputCopy): FolderOutput {
  return { kind: 'copy', row: o, path: c.path, digest: c.digest, bytes: c.bytes, at: c.at, commit: c.commit ?? null };
}

/**
 * 지켜보는 결과 파일(2절 10번, 15절 5번). 폴더에만 둔 결과 파일과 이 컴퓨터(computer)의 사본 가운데 경로마다 가장 나중에 쓴 것 하나다. 같은 이름에 다시
 * 저장해 코어가 덮어쓴 앞의 것은 지켜보지 않는다(폴더에만 둔 결과 파일은 기록으로 다시 만들고, 사본은 원본이 DB 에 있다). 다른 컴퓨터의 사본은 그
 * 컴퓨터의 폴더에 있으므로 보지 않는다. outputs 는 새것이 앞에 온다(DocTx.outputs). 쓴 때가 같으면 그 차례를 따른다.
 */
export function latestFolderOutputs(outputs: OutputRow[], computer: string | null): FolderOutput[] {
  const all: FolderOutput[] = [];
  for (const o of outputs) {
    if (o.path) all.push(folderOnlyOutput(o));
    const c = computer ? o.copies?.find((x) => x.computer === computer) : undefined;
    if (c) all.push(copyOutput(o, c));
  }
  const ordered = all.map((e, i) => ({ e, i })).sort((a, b) => (a.e.at === b.e.at ? a.i - b.i : a.e.at < b.e.at ? 1 : -1));
  const seen = new Set<string>();
  const out: FolderOutput[] = [];
  for (const { e } of ordered) {
    const key = e.path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

/** 줄이 비밀 파일이면 그 까닭(7절). 폴더의 파일은 경로 전체를, DB 의 파일은 이름을 본다. */
function secretRow(row: WorkFileRow): string | null {
  if (row.location === 'folder' && row.path) return secretPathProblem(row.path);
  return secretName(row.fileName) ? `its name (${row.fileName}) is the name of a file that may hold keys or passwords` : null;
}

/**
 * [AIC 의 내용으로 되돌리기] 로 다시 쓸 수 있는 폴더 안의 경로인가(5절 4번). 코어가 재료 파일을 쓰는 곳, 곧 aic-files/ 와 화면의 폴더(aic-screens/,
 * 12절 33번) 안이다. 그 밖에 있던 파일은 사람이 되돌린다.
 */
function restorable(rel: string): boolean {
  return writtenByCore(rel) && !rel.startsWith(`${OUTPUTS_DIR}/`);
}

/** 작업 폴더에서 바뀐 파일을 받아들인 revision 의 원인(work-folder.md 5절 3번). */
export interface FolderChangedCause {
  folderChanged: { file: string; path: string; from: { digest: string; bytes: number }; to: { digest: string; bytes: number; reduced: 'image' | 'text' | null }; commit?: string };
}

/** 폴더 띠의 어긋남 하나. 사람이 고를 수 있는 것을 함께 싣는다(5절 3번, 4번). */
export interface FolderMismatchView extends FolderMismatch {
  /** [AIC 에 반영]. 바뀐 파일만 된다. */
  canAccept: boolean;
  /** [AIC 의 내용으로 되돌리기]. 같은 digest 의 원본이 AIC 안에 있고 코어가 쓰는 곳(aic-files/)의 파일일 때만 된다. */
  canRestore: boolean;
  /** [다시 만들기]. 지켜보는 결과 파일만 된다. */
  canRemake: boolean;
  /** [DB 에서 다시 쓰기]. 결과물의 사본만 된다(work-folder.md 15절 5번). 원본이 DB 에 있다. */
  canRewrite: boolean;
  /** [그대로 두기]. 결과물의 사본만 된다. 그 사본을 더 지켜보지 않는다. */
  canLeave: boolean;
}

/** 화면 위쪽 띠가 읽는 작업 폴더의 상태(GET .../folder). */
export interface FolderView {
  /** 이 작업이 작업 폴더를 쓰는가. 이 코어가 폴더를 다루면 저장소 종류와 상관없이 참이다(work-folder.md 2절 17번). */
  uses: boolean;
  /** 이 컴퓨터에 정한 폴더. 없으면 null 이다. */
  folder: string | null;
  /** 정하지 않았을 때 처음 파일을 쓰면 만들 기본 폴더. */
  defaultFolder: string | null;
  /** 폴더의 파일이나 결과 파일이 있는데 이 컴퓨터에 폴더가 없다(6절 5번). */
  needsFolder: boolean;
  /** 보관 작업이면 그 원래 작업. 보관 작업은 원래 작업의 폴더를 쓰고, 폴더를 정하면 원래 작업의 폴더가 정해진다(work-folder.md 12절). */
  archiveOf: string | null;
  /**
   * 이 작업에서 작업 폴더가 꼭 있어야 하는 플러그인의 패키지 id(manifest 의 workFolder: "required", work-folder.md 12절 32번). 없으면 빈 목록이다.
   * 하나라도 있고 폴더가 없거나 unchosen 이면 화면이 플러그인 화면을 올리기 전에 작업 폴더 창을 연다.
   */
  required: string[];
  /** 코어가 AI 를 위해 기본 폴더로 정했고 사람이 아직 고르지 않았다(12절 32번). */
  unchosen: boolean;
  mismatches: FolderMismatchView[];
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

/** 글의 글자(code point) 수. Array.from 은 500만 자에 배열을 만들므로 쓰지 않는다. */
function codePoints(text: string): number {
  let n = text.length;
  for (let i = 0; i < text.length - 1; i += 1) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n -= 1;
        i += 1;
      }
    }
  }
  return n;
}

/**
 * 플러그인에 건넬 파일의 사실. 그 인스턴스의 record 가 가리키는 파일만이고, 하나도 가리키지 않으면 null 이다(파일 표를 읽지 않는다). 글
 * 파일에는 줄인 글을 싣되, 한 번에 PLUGIN_FILE_TEXT_TOTAL 자까지다. 원본이 없는지는 줄의 original_removed_at 으로 안다.
 * 플러그인이 만든 파일(줄의 plugin)에는 글을 싣지 않는다(draft_3d_shape_files.md 6.4절). draw 면(renderOutput 의 svg, 그림을 그리는 부름) 그
 * 파일의 원본 글 전체를 싣되 한 번에 PLUGIN_DRAW_TEXT_TOTAL 자까지다(6.2절 2번). 넘으면 뒤의 파일은 textOmitted 다.
 */
export async function pluginFileFacts(tx: DocTx, state: StateView, owner: RecordId, opts: { draw?: boolean } = {}): Promise<Record<string, PluginFileFacts> | null> {
  const ids = fileIdsInState(state, owner);
  if (ids.size === 0) return null;
  const rows = new Map((await tx.workFiles()).map((r) => [r.id, r]));
  const out: Record<string, PluginFileFacts> = {};
  let total = 0;
  let drawn = 0;
  for (const id of [...ids].sort(byFileNumber)) {
    const row = rows.get(id);
    if (!row) continue;
    const facts: PluginFileFacts = fileFacts(row);
    if (row.plugin) {
      // 플러그인이 만든 파일은 늘 DB 의 작은 UTF-8 JSON 이다. 가져온 작업의 줄은 무엇이든 적을 수 있으므로 원본이 DB 에 있을 때만 읽는다
      const source = opts.draw && row.location !== 'folder' && !row.large && row.originalRemovedAt === null ? await tx.blobBytes(row.digest) : null;
      if (source) {
        const text = source.toString('utf8');
        const chars = codePoints(text);
        if (drawn + chars <= PLUGIN_DRAW_TEXT_TOTAL) {
          facts.text = text;
          drawn += chars;
        } else facts.textOmitted = true;
      }
    } else if (row.kind === 'text') {
      // 작업 폴더의 글 파일은 늘 줄인 글이 있다(reduce.ts). 원본은 DB 에 없으므로 읽지 않는다
      const source =
        row.reducedKind === 'text' && row.reduced ? await tx.blobBytes(row.reduced) : row.location !== 'folder' && !row.large && row.originalRemovedAt === null ? await tx.blobBytes(row.digest) : null;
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
  /** 내려받는 화면(빼면 편집 인스턴스). 작업 폴더에 쓸 때 그 화면의 폴더다(work-folder.md 12절 33번). */
  instance: RecordId;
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

/**
 * 데이터 들이기가 넣을 작업 파일(WorkFiles.stage). 저장 작업 밖의 일(형식 가리기, 줄인 모양, 큰 파일을 폴더에 쓰기)은 끝났고, insert 가 부르는 쪽의
 * 저장 작업 안에서 줄을 넣고 파일 id 를 돌려준다. 요청이 거절되면 discard 가 이번에 폴더에 쓴 파일을 지운다.
 */
export interface StagedFile {
  bytes: number;
  location: WorkFileLocation;
  insert(tx: DocTx): Promise<string>;
  discard(): Promise<void>;
}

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
    // 작업 폴더의 파일은 묻지 않는다. 폴더의 파일을 지우는 것은 사람이 한다
    return { ...view(row), inUse, ask: row.location !== 'folder' && row.large && row.originalRemovedAt === null && !inUse && row.keptUnusedAt === null };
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
      if (!rows.some((r) => r.location !== 'folder' && r.large && r.originalRemovedAt === null)) return null;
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
    for (const r of rows) if (r.view.location === 'db' && r.view.large && r.view.original && !(await this.engine.storage.hasLargeFile(ctx.documentId, r.digest))) Object.assign(r.view, { original: false, ask: false });
    return rows.map((r) => r.view);
  }

  /**
   * 받은 파일의 사실. 형식은 내용으로 가리고(detect.ts), 내용이 SVG 면 SVG 검사를 지나야 받는다. 한도를 넘으면 거절한다. 줄인 모양은 만들지
   * 않는다(같은 바이트가 이미 있으면 만들 필요가 없다).
   */
  private async detect(file: string, fileName: string): Promise<Detected> {
    const limits = this.engine.fileLimits;
    const size = fs.statSync(file).size;
    if (size > limits.maxBytes) throw new AicError('RESOURCE_LIMIT', `The file is ${sizeText(size)}, over the limit (${sizeText(limits.maxBytes)})`, 'file_too_large');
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
    return { size, digest: scan.digest, head: scan.head, mediaType: mediaType!, kind, encoding, textChars, dims, large: size > limits.largeBytes && mediaType !== 'image/svg+xml' };
  }

  /** 받은 파일의 줄인 모양(reduce.ts). folder 면 작업 폴더의 파일이라 작은 그림과 짧은 글도 만든다. */
  private reduce(file: string, d: Detected, folder: boolean): Promise<{ reduced: Reduced | null; note: string | null }> {
    return makeReduced({
      file,
      mediaType: d.mediaType,
      kind: d.kind,
      encoding: d.encoding,
      bytes: d.size,
      width: d.dims?.width ?? null,
      height: d.dims?.height ?? null,
      large: d.large,
      head: d.head,
      textChars: d.textChars,
      limits: this.engine.fileLimits,
      folder,
    });
  }

  /**
   * 사람이 올린 파일을 받는다. file 은 코어가 정한 임시 파일이고 부르는 쪽이 지운다. 형식은 내용으로 가리고(detect.ts), 내용이 SVG 면 SVG
   * 검사를 지나야 받는다. 같은 작업에 같은 바이트가 이미 있으면 그 파일을 돌려준다(원본을 지운 큰 파일이면 원본을 되살린다). 줄인 모양과 큰
   * 원본은 저장 작업 밖에서 만들고 넣은 뒤, 저장 작업 하나로 줄과 blob 을 넣는다. 10MB(largeBytes) 까지는 원본을 blob 에 넣는다(work-folder.md 15절
   * 1번). 넘으면 폴더에 쓰고 사실과 줄인 모양만 DB 에 적는다(15절 2번). 쓰는 곳은 instance(파일을 더한 화면)가 있으면 그 화면의 폴더(aic-screens/<플러그인
   * id>/<인스턴스 id>/, 12절 33번)이고 없으면(AI 의 add_file 이 복사하는 그림) aic-files/ 다. 폴더가 아직 없으면 기본 폴더를 이때 만든다. 폴더 기능이
   * 없는 코어는 큰 원본 보관소에 둔다. 이름이 비밀 파일의 이름이면 거절한다(7절. 화면은 이름만 주므로 이름으로만 가린다).
   */
  async add(ctx: RequestContext, file: string, name: unknown, instance: RecordId | null = null): Promise<{ file: FileView; existed: boolean; summary: string; note?: string }> {
    // 고치기 전의 이름으로 본다. safeFileName 은 앞의 . 을 떼므로 .env 가 env 가 된다
    const raw = typeof name === 'string' ? (name.split(/[\\/]/).pop() ?? '').trim() : '';
    const fileName = safeFileName(name);
    if ((raw && secretName(raw)) || secretName(fileName)) throw secretFileError(`Adding ${raw || fileName}`, `its name (${raw || fileName}) is the name of a file that may hold keys or passwords`);
    const limits = this.engine.fileLimits;
    const folders = this.engine.workFolders;
    if (folders && fs.statSync(file).size > limits.largeBytes) return this.addToFolder(ctx, folders, file, fileName, null, instance);
    const d = await this.detect(file, fileName);
    const { size, digest, mediaType, kind, encoding, dims, large } = d;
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

    const { reduced, note } = await this.reduce(file, d, false);
    if (large) await this.engine.storage.putLargeFile(ctx.documentId, digest, mediaType, file);
    const row = await this.tx(ctx, (tx) => this.insertInDb(tx, ctx, d, fileName, large ? null : fs.readFileSync(file), reduced));
    // 넣는 사이 다른 작업이 같은 원본을 지웠으면(그 작업의 마지막 줄을 지운 때) 다시 넣는다
    if (large && !(await this.engine.storage.hasLargeFile(ctx.documentId, digest))) await this.engine.storage.putLargeFile(ctx.documentId, digest, mediaType, file);
    const r = row.row;
    const what = `${r.id}: ${r.fileName} (${r.kind}, ${r.mediaType}, ${sizeText(r.bytes)}${r.large ? ', a large file, so the original is kept outside the change history' : ''})`;
    return { file: view(r), existed: row.existed, summary: row.existed ? `The same file already exists: ${what}` : `Added a file: ${what}`, ...(note ? { note } : {}) };
  }

  /**
   * DB 에 두는 파일의 줄을 넣는다(add 와 stage). 같은 바이트의 파일이 이미 있으면 그 줄이다. original 은 원본의 바이트이고, 큰 원본 보관소에 둔
   * 파일이면 null 이다. 저장 작업 안에서 부른다.
   */
  private async insertInDb(tx: DocTx, ctx: RequestContext, d: Detected, fileName: string, original: Buffer | null, reduced: Reduced | null): Promise<{ row: WorkFileRow; existed: boolean }> {
    const again = await tx.workFileByDigest(d.digest);
    if (again) return { row: again, existed: true };
    const id = await tx.nextId('file-');
    const now = new Date().toISOString();
    if (original) await tx.putBlobBytes(original);
    const reducedDigest = reduced ? await tx.putBlobBytes(reduced.bytes) : null;
    const r: WorkFileRow = {
      id,
      digest: d.digest,
      mediaType: d.mediaType,
      kind: d.kind,
      encoding: d.encoding,
      bytes: d.size,
      fileName,
      width: d.dims?.width ?? null,
      height: d.dims?.height ?? null,
      reducedKind: reduced?.kind ?? null,
      reduced: reducedDigest,
      large: d.large,
      originalRemovedAt: null,
      // 새 파일은 아직 어느 record 도 쓰지 않는다. 쓰였다가 빠질 때 묻도록 처음에는 남기기로 둔다(쓰이면 sync 가 지운다)
      keptUnusedAt: now,
      createdBy: ctx.participant,
      createdAt: now,
      location: 'db',
      path: null,
      vcsCommit: null,
    };
    await tx.insertWorkFile(r);
    return { row: r, existed: false };
  }

  /**
   * 데이터 들이기가 넣는 작업 파일(draft_plugin_exchange.md 3.3절, 5.4절, rawdev 2026-12-06 "파일인데 줄일 필요 있어?"). add 와 같은 규칙이고 줄이지
   * 않는다. 10MB(largeBytes)까지는 원본을 DB 에 넣고, 넘으면 저장 작업 밖에서 그 화면의 폴더(aic-screens/<플러그인 id>/<인스턴스 id>/)에 쓴다. 폴더
   * 기능이 없는 코어면 folder_unavailable, 정한 폴더가 이 컴퓨터에 없으면 folder_missing 이다. 줄은 부르는 쪽의 저장 작업 안에서 넣는다(insert).
   * 그래서 그 요청이 거절되면 줄과 blob 이 함께 버려지고, 이번에 폴더에 쓴 파일은 discard 가 지운다. file 은 코어의 파일이고 부르는 쪽이 지운다.
   */
  async stage(ctx: RequestContext, file: string, name: string, instance: RecordId): Promise<StagedFile> {
    const fileName = safeFileName(name);
    if (secretName(fileName)) throw secretFileError(`Adding ${fileName}`, `its name (${fileName}) is the name of a file that may hold keys or passwords`);
    const size = (await fs.promises.stat(file)).size;
    const folders = this.engine.workFolders;
    const nothing = async () => undefined;
    if (size <= this.engine.fileLimits.largeBytes) {
      const d = await this.detect(file, fileName);
      const { reduced } = await this.reduce(file, d, false);
      const original = await fs.promises.readFile(file);
      this.noFilesUntil.delete(ctx.documentId);
      return { bytes: d.size, location: 'db', insert: async (tx) => (await this.insertInDb(tx, ctx, d, fileName, original, reduced)).row.id, discard: nothing };
    }
    if (!folders) throw new AicError('UNSUPPORTED_CAPABILITY', `The file is ${sizeText(size)}, over ${sizeText(this.engine.fileLimits.largeBytes)}, and this core does not use work folders, so it cannot be added`, 'folder_unavailable');
    const d = await this.detect(file, fileName);
    this.noFilesUntil.delete(ctx.documentId);
    const existing = await this.tx(ctx, (tx) => tx.workFileByDigest(d.digest));
    const same = async (tx: DocTx) => {
      const again = await tx.workFileByDigest(d.digest);
      if (!again) throw new AicError('INVALID_STATE', 'The work file changed while the data was imported. Import again');
      return again.id;
    };
    if (existing) return { bytes: d.size, location: existing.location ?? 'db', insert: same, discard: nothing };
    const { reduced } = await this.reduce(file, d, true);
    const placed = await this.writeIntoFolder(ctx, folders, file, fileName, d, instance);
    const commit = commitOf(placed.folder);
    return {
      bytes: d.size,
      location: 'folder',
      insert: async (tx) => (await this.insertInFolder(tx, ctx, d, fileName, reduced, placed.rel, commit)).row.id,
      discard: async () => {
        if (placed.wrote) await fs.promises.rm(placed.target, { force: true }).catch(() => undefined);
      },
    };
  }

  /**
   * 파일의 바이트를 작업 폴더에 쓴다(addToFolder 와 stage). 쓰는 곳은 instance 가 있으면 그 화면의 폴더(12절 33번)이고 없으면 aic-files/ 다. 폴더가 정해지지
   * 않았으면 기본 폴더를 이때 만든다(2절 11번). 같은 이름의 다른 파일이 있으면 " (2)" 를 붙인 이름에 쓰고, 같은 바이트의 파일이 그 이름에 있으면 다시 쓰지
   * 않는다(wrote 가 거짓이다).
   */
  private async writeIntoFolder(ctx: RequestContext, folders: WorkFolders, file: string, fileName: string, d: Detected, instance: RecordId | null): Promise<{ folder: string; rel: string; target: string; wrote: boolean }> {
    // 화면이 더한 파일은 그 화면의 폴더에 쓴다. id 를 경로로 쓸 수 없으면 폴더를 만들기 전에 거절한다
    const sub = (await folders.screenFolder(ctx.documentId, instance)) ?? FILES_DIR;
    const folder = await folders.ensure(ctx.documentId);
    const dir = await folders.place(folder, sub);
    const free = await freeName(dir, fileName, async (f) => (await folders.digestOf(f).catch(() => null))?.digest === d.digest);
    const target = path.join(dir, free.name);
    if (!free.exists) {
      const w = await writeAtomic(target, { file });
      if (w.digest !== d.digest) throw new AicError('INVALID_STATE', 'The file changed while it was written to the work folder. Add it again');
      await folders.remember(target, w.digest);
    }
    return { folder, rel: relativeOf(folder, target), target, wrote: !free.exists };
  }

  /** 작업 폴더에 둔 파일의 줄을 넣는다(addToFolder 와 stage). 같은 바이트의 파일이 이미 있으면 그 줄이다. 저장 작업 안에서 부른다. */
  private async insertInFolder(tx: DocTx, ctx: RequestContext, d: Detected, fileName: string, reduced: Reduced | null, rel: string, commit: string | null): Promise<{ row: WorkFileRow; existed: boolean }> {
    const again = await tx.workFileByDigest(d.digest);
    if (again) return { row: again, existed: true };
    const id = await tx.nextId('file-');
    const now = new Date().toISOString();
    const r: WorkFileRow = {
      id,
      digest: d.digest,
      mediaType: d.mediaType,
      kind: d.kind,
      encoding: d.encoding,
      bytes: d.size,
      fileName,
      width: d.dims?.width ?? null,
      height: d.dims?.height ?? null,
      reducedKind: reduced?.kind ?? null,
      reduced: reduced ? await tx.putBlobBytes(reduced.bytes) : null,
      large: d.large,
      originalRemovedAt: null,
      // 작업 폴더의 파일은 쓰이지 않게 되어도 지울지 묻지 않는다. 폴더의 파일을 지우는 것은 사람이 한다
      keptUnusedAt: null,
      createdBy: ctx.participant,
      createdAt: now,
      location: 'folder',
      path: rel,
      vcsCommit: commit,
    };
    await tx.insertWorkFile(r);
    return { row: r, existed: false };
  }

  /**
   * 10MB 를 넘는 파일을 작업 폴더의 파일로 받는다(work-folder.md 15절 2번). inPlace 가 null 이면 file(코어의 임시 파일)의 바이트를 폴더에 쓴다. 쓰는 곳은
   * instance 가 있으면 그 화면의 폴더(12절 33번)이고 없으면 aic-files/ 다. 폴더가 정해지지 않았으면 기본 폴더를 이때 만든다(2절 11번). 같은 이름의 다른
   * 파일이 있으면 " (2)" 를 붙인 이름에 쓰고, 같은 바이트의 파일이 그 이름에 있으면 다시 쓰지 않는다. inPlace 면 이미 폴더 안에 있는 그 파일을 복사
   * 없이 그 경로로 넣는다. 원본은 DB 에 넣지 않고(2절 5번) 사실과 줄인 모양만 적는다. 폴더가 git 저장소면 그때의 커밋 id 를 적는다(8절 2번). 같은
   * 작업에 같은 바이트가 이미 있으면 그 파일을 돌려준다.
   */
  private async addToFolder(
    ctx: RequestContext,
    folders: WorkFolders,
    file: string,
    fileName: string,
    inPlace: { folder: string; rel: string } | null,
    instance: RecordId | null = null,
  ): Promise<{ file: FileView; existed: boolean; summary: string; note?: string }> {
    // 다른 프로그램이 쓰는 도중인 파일은 다 쓸 때까지 기다린다(5절 7번)
    const before = inPlace ? await folders.waitSettled(file) : null;
    const d = await this.detect(file, fileName);
    this.noFilesUntil.delete(ctx.documentId);
    const existing = await this.tx(ctx, (tx) => tx.workFileByDigest(d.digest));
    if (existing) return { file: view(existing), existed: true, summary: `The same file already exists: ${existing.id} (${existing.fileName})` };
    const { reduced, note } = await this.reduce(file, d, true);
    let rel: string;
    let folder: string;
    if (inPlace) {
      // 넣는 사이 파일이 바뀌었으면 적은 digest 가 맞지 않으므로 받지 않는다
      const after = await fs.promises.stat(file).catch(() => null);
      if (!after || !before || after.size !== d.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
        throw new AicError('INVALID_INPUT', 'The file at the path changed while it was being added. Call again', 'path_changed');
      }
      ({ folder, rel } = inPlace);
      await folders.remember(file, d.digest);
    } else ({ folder, rel } = await this.writeIntoFolder(ctx, folders, file, fileName, d, instance));
    const commit = commitOf(folder);
    const row = await this.tx(ctx, (tx) => this.insertInFolder(tx, ctx, d, fileName, reduced, rel, commit));
    const r = row.row;
    const what = `${r.id}: ${r.fileName} (${r.kind}, ${r.mediaType}, ${sizeText(r.bytes)}), in the work folder at ${r.path ?? rel}`;
    return { file: view(r), existed: row.existed, summary: row.existed ? `The same file already exists: ${what}` : `Added a file: ${what}`, ...(note ? { note } : {}) };
  }

  /**
   * 이 컴퓨터의 파일을 경로로 받는다(MCP add_file, rawdev 2026-11-29, work-folder.md 9절 2번, 15절 1번, 2번). 그 작업에 이 컴퓨터의 작업 폴더가 정해져
   * 있고 경로의 실제 경로가 그 폴더 안이면 형식을 가리지 않고 받는다(비밀 파일은 거절한다, 7절). 10MB 를 넘는 파일은 그 자리의 파일을 복사 없이 넣고,
   * 10MB 까지는 바이트를 코어의 임시 폴더로 복사한 뒤 add 로 DB 에 넣는다. 그 밖의 경로는 지금처럼 그림만 받는다. 경로의 검사와 복사는 local.ts 의
   * copyLocalImage 가 하고, 그림이면 코어의 임시 폴더에 둔 복사본을 add 로 받는다(10MB 까지는 DB 에, 넘으면 aic-files/ 로 복사되고 폴더가 없으면 기본
   * 폴더를 이때 만든다). 그림이 아니면 add 를 부르지 않으므로 파일 줄이 생기지 않는다. 임시 폴더는 끝나면 지운다. 답에는 바이트, data: 주소, 원래
   * 경로를 넣지 않고, 폴더의 파일이면 폴더 안의 상대 경로를 넣는다. 이름은 name, 없으면 경로의 마지막 이름이고 보이기만 한다.
   */
  async addLocal(ctx: RequestContext, given: unknown, name: unknown): Promise<{ file: LocalImageView; existed: boolean; summary: string }> {
    // 없는 작업이나 참여자가 아닌 쪽이면 큰 파일을 복사하기 전에 거절한다
    await this.tx(ctx, async () => undefined);
    const shown = (fallback: string) => (typeof name === 'string' && name.trim() ? name : fallback);
    const answer = async (r: { file: FileView; existed: boolean; summary: string }) => {
      const f = r.file;
      // 작업 폴더의 파일이면 이 컴퓨터의 절대 경로도 준다(work-folder.md 12절 26번). DB 에 둔 파일에는 없다
      const full = f.location === 'folder' && f.path ? ((await this.engine.workFolders?.fullPath(ctx.documentId, f.path)) ?? null) : null;
      return {
        file: {
          id: f.id,
          kind: f.kind,
          mediaType: f.mediaType,
          bytes: f.bytes,
          fileName: f.fileName,
          large: f.large,
          ...(f.width !== undefined ? { width: f.width, height: f.height } : {}),
          reduced: f.reduced,
          location: f.location,
          ...(f.path ? { path: f.path } : {}),
          ...(full ? { full_path: full } : {}),
        },
        existed: r.existed,
        summary: r.summary,
      };
    };
    const folders = this.engine.workFolders;
    const set = folders ? await folders.folderOf(ctx.documentId) : null;
    if (folders && set) {
      const { real, st } = await realLocalFile(given);
      const folder = await folders.realFolder(set).catch(() => null);
      if (folder && isInside(folder, real)) {
        const rel = relativeOf(folder, real);
        const why = secretPathProblem(rel);
        if (why) throw secretFileError(`Adding ${rel}`, why);
        if (st.size > this.engine.fileLimits.maxBytes) throw new AicError('RESOURCE_LIMIT', `The file is over the limit for one file (${sizeText(this.engine.fileLimits.maxBytes)})`, 'file_too_large');
        // 큰 파일은 DB 에 들어갈 수 없으므로 그 자리에서 넣는다(15절 2번)
        if (st.size > this.engine.fileLimits.largeBytes) return answer(await this.addToFolder(ctx, folders, real, safeFileName(shown(path.basename(real))), { folder, rel }));
        // 작은 파일은 폴더 안에 있어도 바이트를 DB 로 가져온다(15절 1번). 다 쓴 파일을 임시 폴더로 복사하고, 복사하는 사이 바뀌었으면 받지 않는다
        const before = await folders.waitSettled(real);
        const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aic-add-file-'));
        try {
          const copy = path.join(dir, 'copy.bin');
          await fs.promises.copyFile(real, copy);
          const after = await fs.promises.stat(real).catch(() => null);
          const copied = await fs.promises.stat(copy);
          if (!after || after.size !== before.size || after.mtimeMs !== before.mtimeMs || copied.size !== before.size) {
            throw new AicError('INVALID_INPUT', 'The file at the path changed while it was being added. Call again', 'path_changed');
          }
          return answer(await this.add(ctx, copy, shown(path.basename(real))));
        } finally {
          await fs.promises.rm(dir, { recursive: true, force: true });
        }
      }
    }
    // 폴더 밖의 경로는 이름으로 비밀 파일을 거절하고, 지금처럼 그림만 받는다
    if (typeof given === 'string' && secretName(path.basename(given))) throw secretFileError(`Adding ${path.basename(given)}`, `its name (${path.basename(given)}) is the name of a file that may hold keys or passwords`);
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aic-add-file-'));
    try {
      const copy = await copyLocalImage(given, this.engine.fileLimits.maxBytes, dir);
      return answer(await this.add(ctx, copy, shown(path.basename(given as string))));
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * 작업 폴더의 파일의 원본을 읽을 곳. 폴더와 견주어 어긋났으면 던지고 화면에 알린다(folder.ts 의 original). 폴더를 쓰지 않는 코어(엔진만 쓰는
   * 곳)에서는 folder_unavailable 이다.
   */
  private async folderOriginal(ctx: RequestContext, row: WorkFileRow): Promise<{ file: string; bytes: number }> {
    const folders = this.engine.workFolders;
    if (!folders) throw new AicError('INVALID_STATE', `${row.id} (${row.path ?? row.fileName}) is a file in a work folder, but this core does not use work folders, so its original was not read`, 'folder_unavailable');
    return folders.original(ctx.documentId, watchedFile(row));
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
      // 작업 폴더의 파일은 줄인 모양만 DB 에 있다
      if (row.location === 'folder') {
        if (reduced && row.reduced) await get(row.reduced);
      } else if (!row.large) {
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
    // 비밀 파일은 화면이 읽지 못한다(work-folder.md 7절). 넣을 때 거절하지만 옛 줄과 가져온 줄이 있을 수 있다
    const secret = secretRow(row);
    if (secret) throw secretFileError(`Reading ${row.id}`, secret);
    if (row.location === 'folder') {
      // 줄인 모양이 있으면 그것이다. 없는 작은 파일(WebP 그림 같은 것)과 원본을 청한 것은 폴더에서 견준 뒤 흘려 준다. 어긋났으면 던진다(5절 2번)
      const small = row.reduced ? (bytes.get(row.reduced) ?? null) : null;
      if (reduced && small && row.reducedKind) return { row, mediaType: row.reducedKind === 'image' ? 'image/png' : 'text/plain; charset=utf-8', reduced: row.reducedKind, originalAbsent: false, bytes: small.length, body: small };
      if (reduced && row.bytes > this.engine.fileLimits.largeBytes) return null;
      const o = await this.folderOriginal(ctx, row);
      return { row, mediaType: row.mediaType, reduced: null, originalAbsent: false, bytes: o.bytes, body: fs.createReadStream(o.file) };
    }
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
    const { row, small, inst } = await this.tx(ctx, async (tx) => {
      const inst = await this.engine.conceptInstance(tx, instance);
      if (!fileIdsInState(await this.reads.screenState(tx, ctx.participant), inst).has(id)) {
        throw new AicError('PERMISSION_DENIED', `No record of screen ${inst} points to ${id}, so it was not downloaded. A screen downloads only the files its records use`, 'file_not_used', undefined, { file: id });
      }
      const found = await tx.workFile(id);
      if (!found) throw new AicError('TARGET_NOT_FOUND', `File ${id} is not in this work`);
      // 작은 원본은 줄과 같은 저장 작업에서 읽는다
      return { row: found, inst, small: found.location !== 'folder' && !found.large && found.originalRemovedAt === null ? await tx.blobBytes(found.digest) : null };
    });
    const secret = secretRow(row);
    if (secret) throw secretFileError(`Downloading ${row.id}`, secret);
    const fileName = safeFileName(typeof name === 'string' && name.trim() ? name : row.fileName);
    // 작업 폴더의 파일은 폴더와 견준 뒤 흘려 준다. 어긋났으면 던진다
    if (row.location === 'folder') {
      const o = await this.folderOriginal(ctx, row);
      return { row, instance: inst, fileName, bytes: o.bytes, body: fs.createReadStream(o.file) };
    }
    const deleted = row.originalRemovedAt !== null;
    const gone = () =>
      new AicError('INVALID_STATE', `The original of ${row.id} (${row.fileName}) ${deleted ? 'was deleted' : 'is not on this computer'}, so it cannot be downloaded`, 'original_removed', undefined, { file: row.id, fileName: row.fileName, deleted });
    if (deleted) throw gone();
    if (!row.large) {
      if (!small) throw gone();
      return { row, instance: inst, fileName, bytes: small.length, body: small };
    }
    const opened = await this.engine.storage.readLargeFile(ctx.documentId, row.digest);
    if (!opened) throw gone();
    return { row, instance: inst, fileName, bytes: opened.bytes, body: opened.stream };
  }

  /**
   * 화면의 downloadFile 이 사람의 작업 폴더에 쓰는 작업의 파일 하나(work-folder.md 12절 31번, 15절 12번, rawdev 2026-12-03 "그냥 지정된 폴더에
   * 넣어줘"). 사람의 키로만 받는다(server.ts 의 POST .../folder/save { file }). 거절은 download 와 같다(그 화면의 record 가 가리키는 파일만, 비밀
   * 파일, 지운 원본). 이 컴퓨터에 정한 작업 폴더가 없으면 기본 폴더를 만들지 않고 folder_not_set 으로 거절한다. 화면이 사람에게 폴더를 먼저 고르게
   * 한다. 이미 작업 폴더에 있는 파일(location 이 folder)은 폴더와 견주기만 하고 다시 쓰지 않으며 그 경로를 준다(already). DB 의 파일은 원본의 사본을
   * 그 화면의 폴더(aic-screens/<플러그인 id>/<인스턴스 id>/, 12절 33번)에 쓴다. 화면의 폴더를 지을 수 없는 화면(외부 연결)이면 aic-outputs/ 다. 이름은
   * name, 없으면 파일의 이름이다. 같은 이름에 같은 바이트의 파일이 있으면 다시 쓰지 않고(already), 다른 파일이면 " (2)" 를 붙인다. 쓴 바이트의
   * digest 가 줄과 다르면 지우고 거절한다. 사본은 지켜보지 않는다(--export-files 의 사본과 같다).
   */
  async saveToFolder(
    ctx: RequestContext,
    id: string,
    instance: RecordId | null,
    name: unknown,
  ): Promise<{ file: string; fileName: string; bytes: number; mediaType: string; path: string; full_path: string | null; renamed: boolean; already?: true; summary: string }> {
    const folders = this.needFolders();
    const got = await this.download(ctx, id, instance, name);
    const mediaType = dataMediaType(got.row.mediaType);
    const drop = () => {
      if (!Buffer.isBuffer(got.body)) got.body.destroy();
    };
    if (got.row.location === 'folder' && got.row.path) {
      drop();
      return {
        file: got.row.id,
        fileName: path.posix.basename(got.row.path),
        bytes: got.bytes,
        mediaType,
        path: got.row.path,
        full_path: await folders.fullPath(ctx.documentId, got.row.path),
        renamed: false,
        already: true,
        summary: `${got.row.id} (${got.row.fileName}) is already a file in the work folder at ${got.row.path}, so it was not copied`,
      };
    }
    let folder: string;
    let dir: string;
    let sub: string;
    try {
      const set = await folders.folderOf(ctx.documentId);
      if (!set) {
        throw new AicError(
          'INVALID_STATE',
          `No work folder is set for work ${ctx.documentId} on this computer, so ${got.row.id} was not saved and no folder was made. The person sets the folder first`,
          'folder_not_set',
          undefined,
          { file: got.row.id },
        );
      }
      // 그 화면의 폴더에 쓴다(work-folder.md 12절 33번)
      sub = (await folders.screenFolder(ctx.documentId, got.instance)) ?? OUTPUTS_DIR;
      folder = await folders.realFolder(set);
      dir = await folders.place(folder, sub);
    } catch (e) {
      drop();
      throw e;
    }
    const free = await freeName(dir, got.fileName, async (f) => (await folders.digestOf(f).catch(() => null))?.digest === got.row.digest).catch((e: unknown) => {
      drop();
      throw e;
    });
    const target = path.join(dir, free.name);
    const rel = relativeOf(folder, target);
    const full = await folders.fullPath(ctx.documentId, rel);
    if (free.exists) {
      drop();
      return { file: got.row.id, fileName: free.name, bytes: got.bytes, mediaType, path: rel, full_path: full, renamed: free.renamed, already: true, summary: `${rel} in the work folder already has the same bytes as ${got.row.id}, so it was not written again` };
    }
    const w = await writeAtomic(target, got.body);
    if (w.digest !== got.row.digest) {
      // AIC 의 원본이 줄과 맞지 않으면 남기지 않는다
      await fs.promises.rm(target, { force: true });
      throw new AicError('INVALID_STATE', `The original of ${got.row.id} does not match its record, so it was not saved to the work folder`, 'original_removed', undefined, { file: got.row.id, fileName: got.row.fileName, deleted: false });
    }
    // 다음에 같은 바이트인지 볼 때 digest 를 다시 구하지 않게 적어 둘 뿐이고 지켜보지는 않는다
    await folders.remember(target, w.digest);
    const renamed = free.renamed ? `. A different file named ${got.fileName} was already in ${sub}/, so it was not overwritten and the copy was written as ${free.name}` : '';
    return { file: got.row.id, fileName: free.name, bytes: w.bytes, mediaType, path: rel, full_path: full, renamed: free.renamed, summary: `Wrote a copy of ${got.row.id} (${got.row.fileName}) to ${rel} in the work folder${renamed}. The original stays in AIC` };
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
      if (row.location === 'folder') return { row, removed: false, already: false };
      if (!row.large) return { row, removed: false, already: false };
      const already = row.originalRemovedAt !== null;
      if (!already) {
        row.originalRemovedAt = new Date().toISOString();
        await tx.setWorkFileOriginalRemoved(row.id, row.originalRemovedAt);
      }
      if (row.keptUnusedAt) await tx.setWorkFileKeptUnused(row.id, null);
      return { row, removed: true, already };
    });
    if (!out.removed && out.row.location === 'folder') return { removed: false, file: view(out.row), summary: `${out.row.id} is a file in the work folder (${out.row.path}). AIC does not delete files in the work folder. It was not deleted` };
    if (!out.removed) return { removed: false, file: view(out.row), summary: `${out.row.id} is a small file, so its bytes are part of the change history. It was not deleted` };
    const gone = await this.engine.storage.deleteLargeFile(ctx.documentId, out.row.digest);
    return {
      removed: true,
      ...(out.already ? { already: true as const } : {}),
      file: view(out.row),
      summary: `Deleted the original of ${out.row.id} (${out.row.fileName})${gone ? '' : '. Another work in the same storage uses the same original, so the file in the store was kept for that work'}${out.row.reducedKind === 'image' ? '. The reduced picture was kept' : ''}`,
    };
  }

  /** 작업 폴더를 다루는 것. 폴더를 쓰지 않는 코어면 folder_unavailable 로 던진다. 저장소 종류는 보지 않는다(work-folder.md 2절 17번). */
  private needFolders(): WorkFolders {
    const folders = this.engine.workFolders;
    if (!folders) throw new AicError('UNSUPPORTED_CAPABILITY', 'This core does not use work folders', 'folder_unavailable');
    return folders;
  }

  /** 폴더의 파일 줄, 지켜보는 결과 파일(폴더에만 둔 결과 파일과 이 컴퓨터의 사본), 지금 record 가 가리키는 파일 id(저장 작업 하나). */
  private async folderRows(tx: DocTx): Promise<{ rows: WorkFileRow[]; outputs: FolderOutput[]; used: Set<string> }> {
    const rows = (await tx.workFiles()).filter((r) => r.location === 'folder');
    return { rows, outputs: latestFolderOutputs(await tx.outputs(), this.engine.workFolders?.computer ?? null), used: rows.length ? await this.inUse(tx) : new Set() };
  }

  /**
   * 작업 폴더를 정한다(work-folder.md 6절 2번, 3번, aic folder, MCP set_work_folder, 화면의 폴더 칸). 거절은 folder.ts 의 setFolder 가 한다(6절 4번).
   * 정한 뒤 기록된 폴더의 파일(작업의 폴더 파일과 지켜보는 결과 파일)을 상대 경로로 찾아 견주고, 맞는 것, 없는 것, 바뀐 것의 수를 돌려준다. 파일은
   * 옮기지 않는다(옮기는 것은 사람이 한다). 지금 record 가 가리키는 파일과 지켜보는 결과 파일의 어긋남은 화면 위쪽 띠에 남는다(5절).
   */
  async setFolder(
    ctx: RequestContext,
    given: unknown,
  ): Promise<{ folder: string; created: boolean; owner: string; matched: number; missing: number; changed: number; mismatches: FolderMismatch[]; summary: string }> {
    const folders = this.needFolders();
    await this.tx(ctx, async () => undefined);
    // 바뀌면 다른 참여자(AI)가 read_changes 에서 읽는다(work-folder.md 12절 34번)
    const placed = await folders.setFolder(ctx.documentId, given, ctx.participant);
    // 폴더를 함께 쓰는 작업(원래 작업과 그 보관 작업)마다 그 작업이 기록한 파일을 견준다. 어긋남은 작업마다 남는다(work-folder.md 12절)
    const family = [placed.owner, ...(await this.engine.storage.listDocuments()).filter((d) => d.archiveOf === placed.owner).map((d) => d.id)];
    let [matched, missing, changed] = [0, 0, 0];
    let any = false;
    for (const doc of family) {
      const { rows, outputs, used } = await this.engine.storage.transaction(doc, (tx) => this.folderRows(tx)).catch(() => ({ rows: [], outputs: [] as FolderOutput[], used: new Set<string>() }));
      folders.forgetAll(doc);
      const watched = [...rows.map((r) => ({ w: watchedFile(r), watch: used.has(r.id) })), ...outputs.map((o) => ({ w: watchedOutput(o), watch: true }))];
      any ||= watched.length > 0;
      for (const { w, watch } of watched) {
        // 경로가 폴더 밖을 가리키거나(링크) 쓰는 중이라 견주지 못한 것은 없는 것으로 센다
        const r = await folders.check(doc, placed.folder, w, watch).catch((e: unknown) => {
          if (!(e instanceof AicError)) throw e;
          if (watch) folders.note(doc, w, 'missing');
          return { state: 'missing' as const };
        });
        if (r.state === 'ok') matched += 1;
        else if (r.state === 'missing') missing += 1;
        else changed += 1;
      }
      this.engine.onNotice(doc, 'file', 'folder');
    }
    const counts = any ? ` Recorded files: ${matched} match, ${missing} missing, ${changed} changed.` : '';
    const whose =
      placed.owner === ctx.documentId
        ? `The work folder of ${ctx.documentId}`
        : `${ctx.documentId} is an archive work of ${placed.owner} and uses its work folder. The work folder of ${placed.owner}`;
    return {
      folder: placed.folder,
      created: placed.created,
      owner: placed.owner,
      matched,
      missing,
      changed,
      mismatches: folders.mismatches(ctx.documentId),
      summary: `${whose} on this computer is now ${placed.folder}${placed.created ? ' (it was created)' : ''}.${counts} Files were not moved`,
    };
  }

  /** 같은 digest 의 원본이 AIC 안(blobs 나 큰 원본 보관소)에 있는가(5절 4번). 같은 저장소의 다른 작업의 것도 된다. */
  private async originalInAic(ctx: RequestContext, digest: string): Promise<boolean> {
    if (await this.engine.storage.transaction(ctx.documentId, async (tx) => (await tx.blobBytes(digest)) !== null, { readOnly: true })) return true;
    return this.engine.storage.hasLargeFile(ctx.documentId, digest);
  }

  /**
   * 화면 위쪽 띠가 읽는 작업 폴더의 상태(GET .../folder). 알고 있는 어긋남은 다시 견주어, 같은 내용을 폴더에 되돌려 두었으면 digest 로 알아보고
   * 지운다(5절 3번). 지금 record 가 쓰지 않게 된 파일의 어긋남도 지운다(2절 10번). 이 컴퓨터가 지켜보는 결과물의 사본은 여기서 모두 견준다(15절 5번).
   * 어긋남마다 사람이 고를 수 있는 것을 싣는다.
   */
  async folderView(ctx: RequestContext): Promise<FolderView & { folderMissing: boolean }> {
    const folders = this.engine.workFolders;
    const none = { uses: false, folder: null, defaultFolder: null, needsFolder: false, folderMissing: false, archiveOf: null, required: [], unchosen: false, mismatches: [] };
    if (!folders) {
      await this.tx(ctx, async () => undefined);
      return none;
    }
    const { rows, outputs, used, required } = await this.tx(ctx, async (tx) => ({ ...(await this.folderRows(tx)), required: await folders.requiredIn(tx) }));
    // 보관 작업은 원래 작업의 폴더를 쓴다(work-folder.md 12절)
    const owner = await folders.ownerOf(ctx.documentId);
    const set = await folders.folderOf(ctx.documentId);
    const real = set ? await folders.realFolder(set).catch(() => null) : null;
    const outputOf = (m: FolderMismatch) => (m.kind === 'file' ? undefined : outputs.find((o) => o.kind === m.kind && o.row.id === m.id));
    for (const m of folders.mismatches(ctx.documentId)) {
      const row = m.kind === 'file' ? rows.find((r) => r.id === m.id) : undefined;
      const out = outputOf(m);
      if ((!row && !out) || (row && !used.has(row.id))) {
        folders.note(ctx.documentId, m, null);
        continue;
      }
      if (!real) continue;
      await folders.check(ctx.documentId, real, row ? watchedFile(row) : watchedOutput(out!)).catch(() => undefined);
    }
    // 결과물의 사본은 코어가 읽는 일이 없으므로(내려받기는 DB 의 원본을 준다) 띠의 상태를 읽을 때 견준다(15절 5번). 크기와 수정 시각이 지난번과 같으면
    // digest 를 다시 구하지 않는다
    if (real) for (const o of outputs) if (o.kind === 'copy') await folders.check(ctx.documentId, real, watchedOutput(o)).catch(() => undefined);
    const mismatches: FolderMismatchView[] = [];
    for (const m of folders.mismatches(ctx.documentId)) {
      const row = m.kind === 'file' ? rows.find((r) => r.id === m.id) : undefined;
      const out = outputOf(m);
      // 코어가 재료 파일을 쓰는 곳은 aic-files/ 와 화면의 폴더(aic-screens/)다(3절 1번). 그 밖에 있던 파일은 사람이 되돌린다
      const canRestore = Boolean(row) && restorable(m.path) && real !== null && (await this.originalInAic(ctx, row!.digest));
      // 사본은 원본이 DB 에 있으므로 받아들이지 않고 DB 에서 다시 쓰거나 그대로 둔다(15절 5번)
      const copy = out?.kind === 'copy';
      mismatches.push({
        ...m,
        canAccept: !copy && m.state === 'changed' && real !== null,
        canRestore,
        canRemake: out?.kind === 'output' && Boolean(out.row.remake) && real !== null,
        canRewrite: copy && real !== null,
        canLeave: copy,
      });
    }
    const has = rows.length > 0 || outputs.length > 0;
    return {
      uses: true,
      folder: real ?? set,
      defaultFolder: set ? null : folders.defaultFolder(owner),
      needsFolder: has && !set,
      folderMissing: has && set !== null && real === null,
      archiveOf: owner === ctx.documentId ? null : owner,
      required,
      unchosen: required.length > 0 && set !== null && (await folders.unchosenFor(ctx.documentId)),
      mismatches,
    };
  }

  /**
   * 작업 폴더를 꼭 써야 하는 화면의 작업 폴더 창을 사람이 닫았다(work-folder.md 12절 32번, rawdev 2026-12-03 "기본 폴더로 정하기", POST
   * .../folder/default). 이 컴퓨터에 폴더가 없으면 처음 파일을 쓸 때처럼 기본 폴더(<data 폴더>/works/<작업 id>)를 만들어 정하고, 코어가 AI 를 위해
   * 이미 정한 기본 폴더면 그대로 쓴다. 사람의 키로만 받는다(server.ts). 보관 작업은 원래 작업의 폴더다.
   */
  async chooseDefaultFolder(ctx: RequestContext): Promise<{ folder: string; created: boolean; owner: string; summary: string }> {
    const folders = this.needFolders();
    await this.tx(ctx, async () => undefined);
    const r = await folders.chooseDefault(ctx.documentId, ctx.participant);
    const whose = r.owner === ctx.documentId ? `The work folder of ${ctx.documentId}` : `${ctx.documentId} is an archive work of ${r.owner} and uses its work folder. The work folder of ${r.owner}`;
    return { ...r, summary: `${whose} on this computer is ${r.folder}${r.created ? ' (the default folder was created)' : ''}` };
  }

  /**
   * 파일 관리자로 열 작업 폴더(work-folder.md 12절 27번, POST .../folder/open). 사람의 키로만 받는다(server.ts). 폴더를 만들지 않는다. 이 컴퓨터에 폴더가
   * 정해지지 않았으면 folder_not_set, 정한 폴더가 이 컴퓨터에 없으면 folder_missing 이다. 보관 작업이면 원래 작업의 폴더다. sub 는 aic-files 나
   * aic-outputs 만 받고 요청의 경로는 받지 않는다. instance 를 주면 그 화면의 폴더(12절 33번)를 연다. 그 폴더의 경로는 코어가 인스턴스로 짓는다. 그
   * 폴더가 작업 폴더 안에 실제로 있으면 그것을, 없거나 링크로 밖을 가리키면 작업 폴더를 연다. 답의 screen 은 연 화면의 폴더(폴더 안의 상대 경로)다.
   */
  async folderToOpen(ctx: RequestContext, sub: unknown, instance?: unknown): Promise<{ folder: string; sub: typeof FILES_DIR | typeof OUTPUTS_DIR | null; screen?: string }> {
    if (sub !== undefined && sub !== null && sub !== FILES_DIR && sub !== OUTPUTS_DIR) throw new AicError('INVALID_INPUT', `sub is ${FILES_DIR} or ${OUTPUTS_DIR}. Leave it out to open the work folder`);
    if (instance !== undefined && instance !== null && (typeof instance !== 'string' || (sub !== undefined && sub !== null))) {
      throw new AicError('INVALID_INPUT', 'instance is the id of a screen instance, and is given without sub');
    }
    const folders = this.needFolders();
    await this.tx(ctx, async () => undefined);
    const set = await folders.folderOf(ctx.documentId);
    if (!set) {
      throw new AicError('INVALID_STATE', `No work folder is set for this work on this computer yet. The default folder ${await folders.defaultFolderOf(ctx.documentId)} is made the first time a file is written`, 'folder_not_set');
    }
    const folder = await folders.realFolder(set);
    // 그 폴더가 작업 폴더 안에 실제로 있는 폴더면 그 실제 경로다
    const inside = async (rel: string) => {
      const inner = await fs.promises.realpath(path.join(folder, ...rel.split('/'))).catch(() => null);
      const dir = inner && isInside(folder, inner) ? await fs.promises.stat(inner).catch(() => null) : null;
      return inner && dir?.isDirectory() ? inner : null;
    };
    if (typeof instance === 'string' && instance) {
      const screen = await folders.screenFolder(ctx.documentId, instance);
      const inner = screen ? await inside(screen) : null;
      if (screen && inner) return { folder: inner, sub: null, screen };
    }
    if (sub) {
      const inner = await inside(sub);
      if (inner) return { folder: inner, sub };
    }
    return { folder, sub: null };
  }

  /**
   * 폴더 고르는 창이 처음 보일 폴더(work-folder.md 12절 30번, POST .../folder/pick). 사람의 키로만 받는다(server.ts). 이 컴퓨터에 정한 폴더가 있으면 그
   * 폴더이고, 없으면 기본 폴더의 위 폴더(<data 폴더>/works)다. 보관 작업이면 원래 작업의 것이다. 그 폴더가 이 컴퓨터에 없으면 있는 가장 가까운 위
   * 폴더이고, 하나도 없으면 null 이다. 폴더를 만들지 않는다.
   */
  async folderToPickFrom(ctx: RequestContext): Promise<string | null> {
    const folders = this.needFolders();
    await this.tx(ctx, async () => undefined);
    let dir = (await folders.folderOf(ctx.documentId)) ?? path.dirname(await folders.defaultFolderOf(ctx.documentId));
    for (;;) {
      if ((await fs.promises.stat(dir).catch(() => null))?.isDirectory()) return dir;
      const up = path.dirname(dir);
      if (up === dir) return null;
      dir = up;
    }
  }

  /** 지켜보는 작업 폴더 파일 하나(줄과 폴더의 실제 경로). 폴더 파일이 아니거나 폴더가 없으면 던진다. */
  private async folderFile(ctx: RequestContext, folders: WorkFolders, id: string): Promise<{ row: WorkFileRow; folder: string }> {
    const row = await this.tx(ctx, async (tx) => (FILE_ID.test(id) ? tx.workFile(id) : null));
    if (!row) throw new AicError('TARGET_NOT_FOUND', `File ${id} is not in this work`);
    if (row.location !== 'folder' || !row.path) throw new AicError('INVALID_INPUT', `${id} is not a file in the work folder`, 'not_folder_file');
    // 보관 작업이면 원래 작업의 폴더다
    const set = await folders.folderOf(ctx.documentId);
    if (!set) throw new AicError('INVALID_STATE', `No work folder is set for this work on this computer`, 'folder_not_set');
    return { row, folder: await folders.realFolder(set) };
  }

  /**
   * [AIC 에 반영](work-folder.md 5절 3번). 사람의 키로만 받는다(server.ts). 폴더의 지금 내용을 그 파일의 새 버전으로 받아들인다. 새 사실과 줄인
   * 모양을 적고, 원인에 "폴더에서 바뀜" 을 적은 revision(kind file, 바뀐 record 는 없다)을 남긴다. 그 파일을 쓰는 record 를 새 내용에 맞게 고치는
   * 것은 사람과 AI 가 이어서 한다. 폴더에 파일이 없으면 받아들일 것이 없어 거절한다.
   */
  async acceptFile(ctx: RequestContext, id: string): Promise<{ revision: RevisionRow['id'] | null; file: FileView; summary: string }> {
    const folders = this.needFolders();
    const { row, folder } = await this.folderFile(ctx, folders, id);
    const abs = await folders.resolve(folder, row.path!);
    if (!abs) throw mismatchError({ ...watchedFile(row), state: 'missing' });
    const before = await folders.waitSettled(abs);
    const d = await this.detect(abs, row.fileName);
    if (d.digest === row.digest) {
      await folders.remember(abs, d.digest);
      folders.note(ctx.documentId, watchedFile(row), null);
      return { revision: null, file: view(row), summary: `${id} (${row.path}) in the work folder matches the record. Nothing was changed` };
    }
    const { reduced } = await this.reduce(abs, d, true);
    const after = await fs.promises.stat(abs).catch(() => null);
    if (!after || after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new AicError('INVALID_STATE', `${row.path} changed while it was being read. Try again`, 'folder_file_busy');
    const commit = commitOf(folder);
    const out = await this.tx(ctx, async (tx) => {
      const cur = await tx.workFile(id);
      if (!cur || cur.digest !== row.digest) throw new AicError('INVALID_STATE', `${id} was changed by another request in the meantime. Look at the folder bar again`);
      const next: WorkFileRow = {
        ...cur,
        digest: d.digest,
        mediaType: d.mediaType,
        kind: d.kind,
        encoding: d.encoding,
        bytes: d.size,
        width: d.dims?.width ?? null,
        height: d.dims?.height ?? null,
        reducedKind: reduced?.kind ?? null,
        reduced: reduced ? await tx.putBlobBytes(reduced.bytes) : null,
        large: d.large,
        vcsCommit: commit,
      };
      await tx.updateWorkFileContent(next);
      const cause: FolderChangedCause = {
        folderChanged: { file: id, path: row.path!, from: { digest: row.digest, bytes: row.bytes }, to: { digest: d.digest, bytes: d.size, reduced: next.reducedKind }, ...(commit ? { commit } : {}) },
      };
      const summary = `${id} (${row.path}) was changed in the work folder, and the person accepted the folder's content as its new version (${sizeText(row.bytes)} to ${sizeText(d.size)}). Records that use it may need to be fixed to match`;
      const revision = await this.engine.history.appendCommonRevision(tx, { kind: 'file', participant: ctx.participant, tool: ctx.tool ?? null, cause, summary, changes: [] }, []);
      return { revision, row: next, summary };
    });
    await folders.remember(abs, d.digest);
    folders.note(ctx.documentId, watchedFile(out.row), null);
    this.engine.onCommit(ctx.documentId, out.revision);
    this.engine.onNotice(ctx.documentId, 'file', id);
    return { revision: out.revision, file: view(out.row), summary: out.summary };
  }

  /**
   * [AIC 의 내용으로 되돌리기](5절 4번). 사람의 키로만 받는다. 같은 digest 의 원본이 AIC 안에 있으면(예전 방식으로 넣은 파일, 같은 저장소의 다른 작업의
   * 파일) 그 바이트를 폴더의 그 경로에 다시 쓴다. 코어가 재료 파일을 쓰는 곳(aic-files/ 와 화면의 폴더 aic-screens/)의 파일만 된다(3절 1번, 12절
   * 33번). 되돌릴 책임은 지지 않으므로 원본이 없으면 거절한다(2절 5번).
   */
  async restoreFile(ctx: RequestContext, id: string): Promise<{ file: FileView; summary: string }> {
    const folders = this.needFolders();
    const { row, folder } = await this.folderFile(ctx, folders, id);
    if (!restorable(row.path!)) {
      throw new AicError('INVALID_STATE', `${id} (${row.path}) is not in ${FILES_DIR}/ or ${SCREENS_DIR}/, and AIC writes only in ${FILES_DIR}/, ${OUTPUTS_DIR}/ and ${SCREENS_DIR}/ of the work folder. Put the file back yourself`, 'restore_outside');
    }
    const small = await this.engine.storage.transaction(ctx.documentId, (tx) => tx.blobBytes(row.digest), { readOnly: true });
    const large = small ? null : await this.engine.storage.readLargeFile(ctx.documentId, row.digest);
    if (!small && !large) throw new AicError('INVALID_STATE', `AIC does not hold the original of ${id} (${row.path}), so it cannot be restored. Put the file back yourself, or accept the folder's content`, 'original_not_in_aic');
    // 경로의 모양과, 있는 파일이면 그 실제 경로가 폴더 안인지 본다(가져온 줄은 무엇이든 적을 수 있다)
    await folders.resolve(folder, row.path!);
    const dir = await folders.place(folder, path.posix.dirname(row.path!));
    const target = path.join(dir, path.posix.basename(row.path!));
    // 아래 폴더가 링크로 바깥을 가리키면 쓰지 않는다
    if (!isInside(folder, path.join(await fs.promises.realpath(path.dirname(target)), path.basename(target)))) {
      throw new AicError('INVALID_INPUT', `The path ${row.path} leads outside the work folder`, 'folder_path_unsafe');
    }
    const w = await writeAtomic(target, small ?? large!.stream);
    if (w.digest !== row.digest) throw new AicError('INVALID_STATE', `The original of ${id} in AIC does not match its record, so it was not restored`);
    await folders.remember(target, w.digest);
    folders.note(ctx.documentId, watchedFile(row), null);
    this.engine.onNotice(ctx.documentId, 'file', id);
    return { file: view(row), summary: `Restored ${id} (${row.path}) in the work folder from the original held in AIC` };
  }

  /**
   * DB 에 있는 원본의 사본을 작업 폴더의 aic-files/ 에 쓴다(work-folder.md 11절 2번, 15절 11번, aic folder <작업 id> --export-files). rawdev 가
   * 2026-12-03 에 "사본으로 꺼내기" 를 골랐다. 줄은 그대로 DB 의 파일이고(location 은 db, path 와 커밋 id 도 그대로) 사본은 지켜보지 않는다. 원본이
   * DB 에 있기 때문이다. 사람의 키로만 받는다(server.ts). 작은 원본(blobs)과 옛 큰 원본(보관소) 모두이다. 원본을 지웠거나 보관소에 없는 파일
   * (removed, missing)과 비밀 파일의 이름(secret)은 건너뛰고 수를 알린다. 메모에 붙인 그림은 작업 기록의 일부라 files 표에 없고 쓰지 않는다(처음
   * 설계 3.2절). 폴더가 정해지지 않았으면 기본 폴더를 이때 만든다(보관 작업은 원래 작업의 폴더다). 같은 이름의 다른 파일이 있으면 " (2)" 를 붙이고,
   * 같은 바이트의 파일이 그 이름에 있으면 다시 쓰지 않는다(already). 답의 files 는 사본이 있는 폴더 안의 경로이고, 이번에 쓰지 않고 이미 있던
   * 사본에는 already 를 붙인다.
   */
  async exportFiles(ctx: RequestContext): Promise<{ folder: string | null; exported: number; already: number; removed: number; missing: number; secret: number; files: Array<{ id: string; path: string; already?: true }>; summary: string }> {
    const folders = this.needFolders();
    const rows = await this.tx(ctx, async (tx) => (await tx.workFiles()).filter((r) => (r.location ?? 'db') === 'db'));
    const out = { exported: 0, already: 0, removed: 0, missing: 0, secret: 0, files: [] as Array<{ id: string; path: string; already?: true }> };
    if (rows.length === 0) return { folder: await folders.folderOf(ctx.documentId), ...out, summary: `Work ${ctx.documentId} has no files whose originals are in the database. Nothing was written` };
    const folder = await folders.ensure(ctx.documentId);
    const dir = await folders.place(folder, FILES_DIR);
    for (const row of rows) {
      if (secretRow(row)) {
        out.secret += 1;
        continue;
      }
      if (row.originalRemovedAt !== null) {
        out.removed += 1;
        continue;
      }
      const body = row.large
        ? ((await this.engine.storage.readLargeFile(ctx.documentId, row.digest))?.stream ?? null)
        : await this.engine.storage.transaction(ctx.documentId, (tx) => tx.blobBytes(row.digest), { readOnly: true });
      if (!body) {
        out.missing += 1;
        continue;
      }
      const free = await freeName(dir, row.fileName, async (f) => (await folders.digestOf(f).catch(() => null))?.digest === row.digest);
      const target = path.join(dir, free.name);
      const rel = relativeOf(folder, target);
      if (free.exists) {
        if (!Buffer.isBuffer(body)) body.destroy();
        out.already += 1;
        out.files.push({ id: row.id, path: rel, already: true });
        continue;
      }
      const w = await writeAtomic(target, body);
      if (w.digest !== row.digest) {
        // AIC 의 원본이 줄과 맞지 않으면 쓰지 않는다
        await fs.promises.rm(target, { force: true });
        out.missing += 1;
        continue;
      }
      // 다음에 같은 바이트인지 볼 때 digest 를 다시 구하지 않게 적어 둘 뿐이고 지켜보지는 않는다
      await folders.remember(target, w.digest);
      out.exported += 1;
      out.files.push({ id: row.id, path: rel });
    }
    // 기본 폴더를 이때 만들었을 수 있으므로 화면이 작업 폴더 줄을 다시 읽게 한다
    this.engine.onNotice(ctx.documentId, 'file', 'folder');
    const skipped = [
      out.already ? `${counted(out.already, 'file')} already in the folder with the same bytes` : '',
      out.removed ? `${counted(out.removed, 'file')} whose originals were deleted` : '',
      out.missing ? `${counted(out.missing, 'file')} whose originals are not in this storage` : '',
      out.secret ? `${counted(out.secret, 'file')} whose names are the names of files that may hold keys or passwords` : '',
    ].filter(Boolean);
    return {
      folder,
      ...out,
      summary: `Wrote copies of ${counted(out.exported, 'file')} of work ${ctx.documentId} from the database to ${FILES_DIR}/ of the work folder ${folder}. The files stay in the database, and AIC does not watch the copies${skipped.length ? `. Skipped: ${skipped.join(', ')}` : ''}. Pictures attached to memos are not written`,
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
      const out = new Map<string, { row: WorkFileRow | null; reduced: Buffer | null; json: Buffer | null; asJson: boolean }>();
      for (const a of assets) {
        const row = await tx.workFile(a.file);
        // JSON 자리는 원본 전체를 미리 읽는다. 풀리는지와 바꿔 적은 뒤의 크기를 합치기 전에 알아야 하기 때문이다(jsonSource)
        const asJson = a.as === 'json';
        const json = asJson && mode === 'file' && row && row.location !== 'folder' && !row.large && row.originalRemovedAt === null ? await tx.blobBytes(row.digest) : null;
        out.set(a.key, { row, reduced: row?.reducedKind === 'image' && row.reduced ? await tx.blobBytes(row.reduced) : null, json, asJson });
      }
      return out;
    });
    const result = new Map<string, FileSource | null>();
    for (const [key, { row, reduced, json, asJson }] of rows) {
      if (!row) {
        result.set(key, null);
        continue;
      }
      if (asJson) {
        // JSON 자리는 HTML 의 합치기에만 쓴다. 그리는 일(SVG)에는 넣을 그림이 아니다
        result.set(key, mode === 'file' ? await this.jsonSource(ctx, key, row, json) : null);
        continue;
      }
      const base = { file: row.id, fileName: row.fileName };
      const small: FileSource | null = reduced ? { ...base, mediaType: 'image/png', bytes: reduced.length, reduced: true, read: async () => reduced } : null;
      if (row.location === 'folder') {
        result.set(key, await this.folderSource(ctx, row, small, mode));
        continue;
      }
      const present = await this.originalPresent(ctx, row);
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
   * JSON 자리(as: "json", draft_3d_shape_files.md 6.3절)의 합칠 것. 크지 않은 파일(largeBytes 이하)만 받고, 원본이 UTF-8 JSON 으로 풀려야 한다.
   * 넣을 글은 바꿔 적은 것(jsonMergeText)이고 bytes 는 그 글의 바이트 수라 합친 크기의 셈에 바꿔 적어 늘어난 몫이 든다. bytes 는 미리 읽은 DB 의
   * 원본이고, 작업 폴더의 파일이면 여기서 폴더와 견주어 읽는다. 지키지 않으면 던진다(저장과 내려받기 모두 멈춘다).
   */
  private async jsonSource(ctx: RequestContext, key: string, row: WorkFileRow, bytes: Buffer | null): Promise<FileSource> {
    const what = `Asset ${key} puts ${row.id} (${row.fileName}) into the page as JSON`;
    if (row.large) {
      throw new AicError('PLUGIN_FAILURE', `${what}, but it is a large file (${sizeText(row.bytes)}). A JSON asset takes a file up to ${sizeText(this.engine.fileLimits.largeBytes)}. The page was not made`);
    }
    const raw = bytes ?? (row.location === 'folder' ? await fs.promises.readFile((await this.folderOriginal(ctx, row)).file) : null);
    if (!raw) throw new AicError('INVALID_STATE', `${what}, but the original is not in this storage. The page was not made`);
    const text = jsonMergeText(raw);
    if (typeof text === 'string') throw new AicError('PLUGIN_FAILURE', `${what}, but the file ${text}. The page was not made`);
    return { file: row.id, fileName: row.fileName, mediaType: 'application/json', bytes: text.length, reduced: false, json: true, read: async () => text };
  }

  /**
   * 작업 폴더의 파일의 합칠 것(sources). file 은 폴더의 원본이고, draw 는 줄인 그림(없으면 작은 원본), drawOriginal 은 그릴 수 있는 크기면 원본이고
   * 아니면 줄인 그림이다. 원본을 쓰면 여기서 폴더와 견주어 어긋났으면 던진다(그 파일이 필요한 일만 멈춘다, 5절 2번). 흘려 쓰는 도중에 멈추지 않게
   * 하려는 것이다.
   */
  private async folderSource(ctx: RequestContext, row: WorkFileRow, small: FileSource | null, mode: MergeMode): Promise<FileSource | null> {
    const base = { file: row.id, fileName: row.fileName };
    const original = async (): Promise<FileSource> => {
      const o = await this.folderOriginal(ctx, row);
      return { ...base, mediaType: row.mediaType, bytes: row.bytes, reduced: false, read: async () => fs.createReadStream(o.file) };
    };
    if (mode === 'file') return original();
    if (row.kind !== 'image') return null;
    if (mode === 'draw') return small ?? (row.bytes <= this.engine.fileLimits.largeBytes ? original() : null);
    if (this.drawsLargeOriginal(row)) return { ...(await original()), check: { cap: Math.min(row.bytes, this.engine.fileLimits.reduceImageMaxBytes), small } };
    return small;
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
 * 가장 큰 파일들을 적어 거절한다. 브라우저가 그보다 큰 쪽을 제대로 열지 못하기 때문에 둔 한도다. HTML 과 SVG 모두 같다. 합칠 파일이 없는 출력도
 * 빈 sources 로 이 함수를 지난다. 저장하는 출력 글의 한도는 이것뿐이다(rawdev 2026-12-15).
 */
export function checkMergedSize(text: string, sources: ReadonlyMap<string, FileSource | null>): number {
  const size = mergedBytes(text, sources);
  if (size <= MAX_MERGED_HTML_BYTES) return size;
  const biggest = [...new Map([...sources.values()].flatMap((s) => (s ? [[s.file, s] as const] : []))).values()].sort((a, b) => b.bytes - a.bytes).slice(0, 3);
  throw new AicError(
    'RESOURCE_LIMIT',
    `The output ${biggest.length ? 'with merged files ' : ''}is ${sizeText(size)} (${size} bytes), over the limit of ${sizeText(MAX_MERGED_HTML_BYTES)}, so it was not made. The limit exists because browsers do not open a page larger than this reliably${biggest.length ? `. Large files: ${biggest.map((s) => `${s.file} ${s.fileName} (${sizeText(s.bytes)})`).join(', ')}` : ''}`,
    'merged_too_large',
    undefined,
    { bytes: size, limit: MAX_MERGED_HTML_BYTES, largest: biggest.map((s) => ({ file: s.file, fileName: s.fileName, bytes: s.bytes })) },
  );
}
