// AI가 요청한 상대 경로는 매번 코어에서 검사한다. 파일 도구에 셸과 임의의 쓰기는 없다.
import fs from 'node:fs';
import path from 'node:path';
import { secretName } from '../files/secret-names.ts';
import { AicError } from '../engine/engine.ts';
import { permissionFolder } from './permissions.ts';

const deny = () => new AicError('PERMISSION_DENIED', 'This file is not available in the approved folder. Use a relative path from list_files.', 'background_file_denied');
const MAX_TEXT = 1024 * 1024;
const MAX_LIST = 200;
const MAX_RESULTS = 50;
const MAX_SCAN = 8 * MAX_TEXT;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const hidden = new Set(['auth.json', '.git', '.ssh', '.aws', '.gnupg', '.claude', '.codex', '.aic']);
const good = (s: string) => s !== '' && s !== '.' && s !== '..' && !/[<>:"/\\|?*\p{C}\p{Default_Ignorable_Code_Point}]|[. ]$/u.test(s)
  && !WINDOWS_DEVICE.test(s) && !hidden.has(s.toLowerCase()) && !secretName(s);

function inside(root: string, name: string, dir: boolean): string {
  if (!name && dir) return root;
  if (!name || name.length > 500) throw deny();
  const parts = name.split(/[\\/]/);
  let file = root;
  for (const [i, part] of parts.entries()) {
    if (!good(part)) throw deny();
    file = path.join(file, part);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || (dir || i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) throw deny();
    // Windows의 짧은 이름, 접합점과 다른 실제 경로도 받지 않는다.
    if (fs.realpathSync.native(file) !== file) throw deny();
  }
  return file;
}

function readText(root: string, name: string, max: number) {
  const file = inside(root, name, false);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    // Windows의 파일 번호는 JavaScript의 안전한 정수 범위를 넘을 수 있다.
    const s = fs.fstatSync(fd, { bigint: true });
    const after = fs.lstatSync(inside(root, name, false), { bigint: true });
    if (!s.isFile() || s.nlink !== 1n || s.ino !== after.ino || s.dev !== after.dev || s.size > max) throw deny();
    const bytes = Buffer.alloc(Number(s.size));
    const size = fs.readSync(fd, bytes, 0, bytes.length, 0);
    if (size !== bytes.length || bytes.includes(0)) throw deny();
    return { size, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } finally {
    fs.closeSync(fd);
  }
}

function guarded<T>(read: () => T): T {
  try {
    return read();
  } catch {
    // 운영체제의 오류 글에는 실제 경로가 들어갈 수 있다.
    throw deny();
  }
}

/** 한 폴더씩 열어 목록과 검색에서 같은 경로 검사를 거친다. */
function* entries(root: string, relative: string) {
  const dir = fs.opendirSync(inside(root, relative, true));
  try {
    for (let n = 0; n <= 2000; n++) {
      const item = dir.readSync();
      if (!item) return;
      if (n === 2000) { yield null; return; }
      if (!item.isFile() && !item.isDirectory()) continue;
      const name = relative ? relative + '/' + item.name : item.name;
      try {
        inside(root, name, item.isDirectory());
      } catch {
        continue;
      }
      yield { name, directory: item.isDirectory() };
    }
  } finally {
    dir.closeSync();
  }
}

/** root는 허락할 때의 실제 폴더다. dataDir는 이 컴퓨터에서만 알고 있는 AIC 데이터 경로다. */
export function backgroundFiles(root: string, dataDir: string | null) {
  return {
    list(directory = '') {
      return guarded(() => {
        permissionFolder(root, dataDir);
        const files = [];
        for (const entry of entries(root, directory)) {
          if (!entry || files.length === MAX_LIST) return { files, truncated: true };
          files.push(entry);
        }
        return { files, truncated: false };
      });
    },
    read(name: string, offset = 0) {
      return guarded(() => {
        permissionFolder(root, dataDir);
        if (!Number.isSafeInteger(offset) || offset < 0) throw deny();
        const { text } = readText(root, name, MAX_TEXT);
        // 다음 조각이 서로게이트 쌍의 뒷글자에서 시작하지 않게 한다.
        const edge = offset + 32_000;
        const part = text.slice(offset, /[\uDC00-\uDFFF]/.test(text.charAt(edge)) ? edge - 1 : edge);
        return { text: part, next: offset + part.length < text.length ? offset + part.length : null };
      });
    },
    search(query: string, directory = '') {
      return guarded(() => {
        permissionFolder(root, dataDir);
        if (!query.trim() || query.length > 200) throw deny();
        const queue = [directory];
        const matches: { name: string; line: number; text: string }[] = [];
        let left = MAX_SCAN, count = 0;
        for (const current of queue) {
          for (const entry of entries(root, current)) {
            if (!entry || ++count > 500 || left <= 0) return { matches, truncated: true };
            if (entry.directory) { queue.push(entry.name); continue; }
            let content;
            try {
              content = readText(root, entry.name, MAX_TEXT);
            } catch { continue; }
            left -= content.size;
            let line = 0;
            for (const row of content.text.split(/\r?\n/)) {
              line++;
              const pos = row.indexOf(query);
              if (pos === -1) continue;
              matches.push({ name: entry.name, line, text: row.slice(Math.max(0, pos - 100), pos + query.length + 100) });
              if (matches.length >= MAX_RESULTS) return { matches, truncated: true };
            }
          }
        }
        return { matches, truncated: false };
      });
    },
  };
}
