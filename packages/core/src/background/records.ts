// 기록 단계가 허락받은 폴더에만 마크다운을 쓴다. 이어 쓰기 이력은 작업이나 플러그인에 넘기지 않는다.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AicError } from '../engine/engine.ts';
import { folderSafeName } from '../files/folder.ts';
import { secretName } from '../files/secret-names.ts';
import { permissionFolder, type BackgroundGrant } from './permissions.ts';

const denied = () => new AicError('PERMISSION_DENIED', 'Cannot save here. Check the approved folder and the recording role.', 'background_save_denied');
const hash = (content: Buffer | string) => createHash('sha256').update(content).digest('hex');
const valid = (name: string) => name.length <= 200 && !secretName(name) && name === folderSafeName(name) && name.endsWith('.md');
const mark = (s: fs.BigIntStats) => [s.dev, s.ino, s.birthtimeNs].join('.');
const stamp = (now: Date) => {
  const two = (v: number) => String(v).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}${two(now.getMinutes())}`;
};

function titleOf(input: string) {
  const name = folderSafeName([...input.trim().replace(/\.md$/i, '').replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, '_')].slice(0, 72).join(''));
  return secretName(name + '.md') ? '_' + name : name;
}

/** 링크는 남기되 문서를 여는 것만으로 외부 자료를 불러오지 않도록 한다. HTML도 글로 표시한다. */
const markdown = (s: string) => s.replace(/!\[/g, '[').replace(/<(?=[a-z!/?])/gi, '&lt;');

interface Last {
  name: string;
  file: string;
  identity: string;
  text: Buffer;
}

function checkOpened(fd: number, file: string, root: string, dataDir: string): fs.BigIntStats {
  permissionFolder(root, dataDir);
  const opened = fs.fstatSync(fd, { bigint: true });
  const now = fs.lstatSync(file, { bigint: true });
  if (!opened.isFile() || opened.nlink !== 1n || !now.isFile() || mark(opened) !== mark(now) || fs.realpathSync.native(file) !== file) throw denied();
  return opened;
}

/** 단계 한 번에 하나만 만든다. active는 코어에서 관리하는 현재 단계와 허락을 매번 다시 본다. */
export function recording(grant: BackgroundGrant, dataDir: string, active: () => boolean) {
  const { document, owner, role, kind } = grant.scope;
  if (kind !== 'record' || !grant.allow.save || !dataDir) throw denied();
  const { folder, how } = grant.allow.save;
  const saved: string[] = [];
  const index = (title: string) => path.join(dataDir, 'background-record-' + hash(JSON.stringify([document, owner, role, folder, title])) + '.json');
  const last = (title: string): Last | null => {
    if (how !== 'append') return null;
    try {
      const row = JSON.parse(fs.readFileSync(index(title), 'utf8'));
      if (typeof row?.name !== 'string' || !valid(row.name)) return null;
      const file = path.join(folder, row.name);
      const s = fs.lstatSync(file, { bigint: true });
      if (!s.isFile() || s.nlink !== 1n || mark(s) !== row.identity || s.size > 8n * 1024n * 1024n) return null;
      const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try {
        const current = checkOpened(fd, file, folder, dataDir);
        if (mark(current) !== row.identity || current.size !== s.size) return null;
        const text = Buffer.alloc(Number(current.size));
        if (fs.readSync(fd, text, 0, text.length, 0) !== text.length || hash(text) !== row.digest) return null;
        return { file, name: row.name, text, identity: row.identity };
      } finally { fs.closeSync(fd); }
    } catch { return null; }
  };

  const save = (input: string, content: string, now = new Date()) => {
    if (!active() || saved.length >= 5 || !input.trim() || !content.trim() || Buffer.byteLength(content) > 1024 * 1024 || content.includes('\0')) throw denied();
    permissionFolder(folder, dataDir);
    const title = titleOf(input);
    const date = stamp(now);
    const append = how === 'append';
    const previous = last(title);
    const bytes = Buffer.from((append ? (previous ? '\n' : '') + '## ' + date + '\n\n' : '') + markdown(content) + '\n');
    const base = append ? title : title + ' ' + date;
    for (let i = 1; i <= 1000; i++) {
      const name = previous?.name ?? base + (i > 1 ? ' (' + i + ')' : '') + '.md';
      if (!valid(name)) throw denied();
      const file = path.join(folder, name);
      let fd: number;
      try {
        fd = previous ? fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW ?? 0))
          : fs.openSync(file, 'wx', 0o600);
      } catch (e) {
        if (!previous && (e as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw e;
      }
      try {
        const s = checkOpened(fd, file, folder, dataDir);
        if (previous && (mark(s) !== previous.identity || Number(s.size) !== previous.text.length)) throw denied();
        fs.writeFileSync(fd, bytes);
        saved.push(name);
        if (append) {
          const row = { name, identity: mark(s), digest: hash(previous ? Buffer.concat([previous.text, bytes]) : bytes) };
          const target = index(title);
          const tmp = target + '.' + randomUUID();
          fs.writeFileSync(tmp, JSON.stringify(row), { flag: 'wx', mode: 0o600 });
          fs.renameSync(tmp, target);
        }
        return { name, appended: !!previous };
      } finally { fs.closeSync(fd); }
    }
    throw denied();
  };

  return {
    get saved() { return [...saved]; },
    previous(title: string) {
      if (!active()) throw denied();
      return last(titleOf(title))?.text.toString('utf8').slice(-2000) ?? null;
    },
    save(title: string, content: string, now?: Date) {
      try { return save(title, content, now); } catch { throw denied(); }
    },
  };
}
