// 이 컴퓨터의 그림 파일을 경로로 받는다(MCP add_file, rawdev 2026-11-29 aic.png 가 그림을 base64 record 대신 작업의 파일로 받기로 함). 경로는
// AI 가 주므로 AI 가 비밀 파일(키, 설정)을 작업에 넣어 내보내지 않게 그림(PNG, JPEG, GIF, WebP)만 받는다. SVG 는 글 파일이라 어떤 글이든 담을
// 수 있고 PNG 화면에 필요 없어서 받지 않는다.
//
// 경로는 이 컴퓨터의 절대 경로만 받는다. UNC(\\server\share, //server)와 장치 경로(\\?\, \\.\)는 거절한다. Windows 는 그런 경로를 열 때 바깥
// 서버에 접속해 자격 증명을 보낼 수 있기 때문이다. 링크도 따라가기 전에 대상을 같은 검사로 보고, fs.realpath 한 결과도 같은 검사를 지나야 한다.
// 검사한 뒤 원본이 바뀌는 틈을 줄이려고, 연 파일 하나에서 코어의 임시 폴더로 흘려 복사하고(한도를 넘으면 멈춘다) 그 복사본으로 그림인지 본다.
// 거절 글에는 파일의 내용을 넣지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AicError } from '../engine/engine.ts';
import { HEAD_BYTES, RASTER_TYPES, rasterDimensions, sniffBinary } from './detect.ts';
import { sizeText } from './reduce.ts';

/** 경로 하나를 따라가며 링크를 따라가는 횟수의 한도. 서로 가리키는 링크에서 멈추게 한다. */
const MAX_LINKS = 40;

/** 두 구분자로 시작하는 경로(UNC, 장치 경로). 어느 OS 에서든 이 글이면 거절한다. */
const REMOTE_OR_DEVICE = /^[\\/]{2}/;

/**
 * 경로의 글만 보고 받지 않을 까닭. 받을 수 있으면 null 이다. UNC 와 장치 경로는 platform 과 상관없이 거절한다(시험이 어느 OS 에서든 같게 돈다).
 * Windows 는 드라이브 글자로 시작하는 경로(C:\ 나 C:/)만 절대 경로로 본다. 드라이브가 없는 \x 와, UNC 로 이어질 수 있는 \??\ 같은 NT 경로를
 * 받지 않기 위해서다. 그 밖의 OS 는 / 로 시작하는 경로다.
 */
export function localPathProblem(p: unknown, platform: NodeJS.Platform = process.platform): { reason: string; message: string } | null {
  if (typeof p !== 'string' || p === '') return { reason: 'path_not_string', message: 'path must be an absolute path (text) of a file on this computer' };
  if (p.includes('\u0000')) return { reason: 'path_invalid', message: 'path has a NUL character' };
  if (REMOTE_OR_DEVICE.test(p)) {
    return { reason: 'path_remote', message: 'UNC paths (\\\\server\\share, //server) and device paths (\\\\?\\, \\\\.\\) are not accepted. Give the path of a file on a drive of this computer' };
  }
  const absolute = platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(p) : p.startsWith('/');
  if (!absolute) return { reason: 'path_not_absolute', message: `path must be an absolute path (${platform === 'win32' ? 'starting with a drive letter, like C:\\' : 'starting with /'})` };
  return null;
}

/** 경로의 오류를 AI 에게 보일 오류로. 오류 글에는 경로나 내용을 넣지 않고 오류 이름만 적는다. */
function fsError(e: unknown): AicError {
  if (e instanceof AicError) return e;
  const code = (e as NodeJS.ErrnoException)?.code ?? 'unknown';
  if (code === 'ENOENT' || code === 'ENOTDIR') return new AicError('TARGET_NOT_FOUND', `The file at the path does not exist (${code})`, 'path_not_found');
  return new AicError('INVALID_INPUT', `Could not read the file at the path (${code})`, 'path_unreadable');
}

/**
 * 링크를 따라가기 전에 그 대상을 글로 본다. fs.realpath 는 링크를 만나면 대상을 열어 보므로, 이 컴퓨터의 링크가 \\server\share 를 가리키면
 * realpath 만으로 Windows 가 그 서버에 접속한다. 그래서 마디마다 lstat(링크를 따라가지 않는다)으로 링크인지 보고, 링크면 readlink 한 대상이
 * localPathProblem 을 지나야 그 대상에서 다시 본다. 마디는 path.resolve 로 먼저 정리한다(fs.realpath 와 같다).
 */
async function checkLinks(start: string): Promise<void> {
  let current = path.resolve(start);
  let follows = 0;
  for (;;) {
    const root = path.parse(current).root;
    const names = current.slice(root.length).split(/[\\/]+/).filter(Boolean);
    let base = root;
    let next: string | null = null;
    for (let i = 0; i < names.length && next === null; i += 1) {
      const at = path.join(base, names[i]);
      const st = await fs.promises.lstat(at).catch((e: unknown) => {
        throw fsError(e);
      });
      if (!st.isSymbolicLink()) {
        base = at;
        continue;
      }
      follows += 1;
      if (follows > MAX_LINKS) throw new AicError('INVALID_INPUT', `A link in the path has to be followed more than ${MAX_LINKS} times`, 'path_links');
      const target = await fs.promises.readlink(at).catch((e: unknown) => {
        throw fsError(e);
      });
      if (REMOTE_OR_DEVICE.test(target)) throw new AicError('INVALID_INPUT', 'A link in the path points to a UNC path or a device path. Give the path of a file on a drive of this computer', 'path_remote');
      next = path.resolve(base, target, ...names.slice(i + 1));
      const problem = localPathProblem(next);
      if (problem) throw new AicError('INVALID_INPUT', `A link in the path points to a place that is not accepted: ${problem.message}`, problem.reason);
    }
    if (next === null) return;
    current = next;
  }
}

/** 파일의 앞부분(HEAD_BYTES 까지). */
async function readHead(file: string): Promise<Buffer> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * 경로의 파일의 실제 경로와 그 파일의 lstat. 경로의 글(localPathProblem), 링크의 대상(checkLinks), realpath 한 결과를 보고, 일반 파일이 아니면
 * (폴더, 장치) 거절한다. copyLocalImage 와 작업 폴더 안의 파일을 그 자리에서 넣는 add_file(files.ts)이 함께 쓴다.
 */
export async function realLocalFile(given: unknown): Promise<{ real: string; st: fs.Stats }> {
  const problem = localPathProblem(given);
  if (problem) throw new AicError('INVALID_INPUT', problem.message, problem.reason);
  await checkLinks(given as string);
  const real = await fs.promises.realpath(given as string).catch((e: unknown) => {
    throw fsError(e);
  });
  const again = localPathProblem(real);
  if (again) throw new AicError('INVALID_INPUT', `The place the path points to is not accepted: ${again.message}`, again.reason);
  const st = await fs.promises.lstat(real).catch((e: unknown) => {
    throw fsError(e);
  });
  if (!st.isFile()) throw new AicError('INVALID_INPUT', 'The path is not an ordinary file (folders and devices are not accepted)', 'not_a_file');
  return { real, st };
}

/**
 * 경로의 그림 파일을 dir 안의 새 파일로 복사하고 그 경로를 돌려준다. 받지 않으면 AicError 다: 경로의 글(localPathProblem), 링크의 대상,
 * realpath 한 결과, 일반 파일이 아님(폴더, 장치), 한도(maxBytes), 그림이 아님(크기를 읽지 못하는 그림 포함). 그림인지는 복사본으로 본다.
 */
export async function copyLocalImage(given: unknown, maxBytes: number, dir: string): Promise<string> {
  const { real, st } = await realLocalFile(given);
  const tooLarge = () => new AicError('RESOURCE_LIMIT', `The file is over the limit for one file (${sizeText(maxBytes)})`, 'file_too_large');
  if (st.size > maxBytes) throw tooLarge();

  const copy = path.join(dir, 'copy.bin');
  const handle = await fs.promises.open(real, 'r').catch((e: unknown) => {
    throw fsError(e);
  });
  try {
    // 검사한 뒤 그 자리의 파일이 다른 것으로 바뀌었으면 받지 않는다
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== st.ino || opened.dev !== st.dev) throw new AicError('INVALID_INPUT', 'The file at the path changed during the check. Call again', 'path_changed');
    let copied = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _enc, done) {
        copied += chunk.length;
        // 검사한 뒤 파일이 커졌어도 한도를 넘으면 더 쓰지 않고 멈춘다
        if (copied > maxBytes) done(tooLarge());
        else done(null, chunk);
      },
    });
    await pipeline(handle.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024 }), limit, fs.createWriteStream(copy, { flags: 'wx' }));
  } finally {
    await handle.close();
  }

  const head = await readHead(copy);
  const mediaType = sniffBinary(head);
  if (!mediaType || !RASTER_TYPES.has(mediaType) || !rasterDimensions(copy, mediaType, head)) {
    throw new AicError('INVALID_INPUT', 'Only picture files (PNG, JPEG, GIF, WebP whose picture size can be read) are accepted. SVG, text files and other files are not accepted', 'not_an_image');
  }
  return copy;
}
