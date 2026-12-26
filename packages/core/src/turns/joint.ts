// 함께 작업(joint-work.md)의 규칙. 요청의 폴더와 명령을 검사하고, 차례를 넘길 때마다 파일과 화면이 정말 바뀌었는지 견주어 변경에 번호를 매기고, 무엇이 아직 확인되지
// 않았는지를 계산한다. 명령은 실행하지 않는다. 종료 코드는 AI 의 말이다. 언제 견주고 언제 적는지는 turns.ts 가 정하고, AI 에게 가는 글은 joint-text.ts 에 있다.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { revisionSeq, type RecordId, type TurnMake, type TurnOutcome, type TurnReport, type TurnRequest, type TurnTask } from '@aic/protocol';
import type { TurnMade } from '@aic/plugin-sdk';
import { AicError } from '../engine/engine.ts';
import { relayCauses } from '../link/relay-marks.ts';
import type { DocTx, RevisionWithChanges } from '../store/store.ts';
import { JOINT_CHECKED, JOINT_FINISH, JOINT_GIVE, JOINT_MADE, JOINT_MISSING, JOINT_REFUSALS, jointForm, jointFound, type JointLast, type JointNow, type JointTurn } from './joint-text.ts';
import type { InstanceContent } from '../switch/editing.ts';
import type { JointOpen, JointState } from './store.ts';

export const JOINT_FOLDER_MAX = 300;
export const JOINT_COMMANDS_MAX = 5;
export const JOINT_COMMAND_MAX = 200;
export const JOINT_CHANGED_MAX = 100;
export const JOINT_PATH_MAX = 300;
export const JOINT_UNCHECKED_MAX = 1000;
/** 바뀌었는지 보는 파일의 수. 넘는 것은 수만 적는다. */
export const JOINT_FILES_MAX = 500;
/** 글과 화면에 이름을 적는 파일과 화면의 수. */
const LISTED_MAX = 10;
/** 내용의 해시로 견주는 파일 하나의 크기와 한 번에 읽는 합. 넘으면 크기와 고친 때로 견준다. */
const HASH_FILE_MAX = 20 * 1024 * 1024;
const HASH_TOTAL_MAX = 200 * 1024 * 1024;

const windows = process.platform === 'win32';
/** 화면에 보이지 않는 글자. turns.ts 의 주제와 같다. */
const HIDDEN = /[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u;
/** 명령을 잇거나 돌려 쓰는 글자. 앱의 권한은 명령 하나를 보고 허락한다. */
const JOINED = /[;&|<>`]|\$\(/;
const refuse = (reason: string, text: string) => new AicError('INVALID_STATE', text, reason);
const size = (text: string) => [...text].length;

// ---- 요청의 폴더와 명령 ----

/** child 가 parent 이거나 그 안에 있는가. 두 경로 모두 실제 경로다. Windows 의 path 는 크기가 다른 글자를 같게 본다. */
function within(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** 이 컴퓨터의 드라이브로 시작하는 온전한 경로인가. 네트워크와 장치의 경로(\\서버, \\?\, \\.\)와 드라이브가 없는 경로는 아니다. */
const plainAbsolute = (p: string) => (windows ? /^[A-Za-z]:[\\/]/.test(p) : p.startsWith('/') && !p.startsWith('//'));

const real = (p: string): string | null => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};

/** 고칠 수 있는 폴더의 검사. 링크를 모두 따라간 실제 경로를 답한다. 그 뒤로는 이 경로만 쓴다. */
export function jointFolder(raw: string, dataDir: string | null, text: (why: string) => string = JOINT_REFUSALS.folder): string {
  const no = (why: string) => refuse('turn_folder', text(why));
  if (!raw || size(raw) > JOINT_FOLDER_MAX) throw no(`it is a path of 1 to ${JOINT_FOLDER_MAX} characters`);
  if (raw.includes('"') || HIDDEN.test(raw)) throw no('it has a quote or a character that cannot be seen');
  if (!plainAbsolute(raw)) throw no('it is not a full path on this computer, such as C:/work/project');
  const folder = real(raw);
  if (!folder) throw no('it does not exist');
  if (!plainAbsolute(folder) || folder.includes('"') || HIDDEN.test(folder) || size(folder) > JOINT_FOLDER_MAX) throw no('it leads to a place that cannot be used');
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw no('it is not a folder');
  if (path.parse(folder).root === folder) throw no('it is a whole drive');
  const home = real(os.homedir()) ?? os.homedir();
  if (within(folder, home)) throw no('it is the home folder of your user, or a folder around it');
  const data = dataDir && (real(dataDir) ?? path.resolve(dataDir));
  if (data && (within(folder, data) || within(data, folder))) throw no('it is the data folder of AIC, or inside or around it');
  return folder;
}

/** 로그인과 키를 두는 폴더. 그 안의 파일은 이름만으로 비밀인지 가릴 수 없다. */
const KEY_FOLDERS = ['.claude', '.codex', '.ssh', '.aws', '.gnupg', '.aic'];
/** 백그라운드 참가자가 읽을 폴더. 읽은 것이 토론에 인용될 수 있으므로 로그인과 키의 폴더는 받지 않는다. */
export function backgroundFolder(raw: string, dataDir: string | null, text: (why: string) => string): string {
  const folder = jointFolder(raw, dataDir, text);
  const home = real(os.homedir()) ?? os.homedir();
  if (KEY_FOLDERS.some((name) => within(real(path.join(home, name)) ?? path.join(home, name), folder))) throw refuse('turn_folder', text('it is a folder where a program keeps its logins or keys'));
  return folder;
}

/** 그 폴더나 위의 폴더에 .git 이 있는가. git 을 실행하지 않는다. */
export function hasGit(folder: string): boolean {
  for (let at = folder; ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) return true;
    if (path.dirname(at) === at) return false;
  }
}

/** 실행할 수 있는 명령의 검사. */
function jointCommands(raw: readonly string[], folder: string | undefined): string[] {
  const no = (why: string) => refuse('turn_command', JOINT_REFUSALS.command(why));
  if (raw.length > JOINT_COMMANDS_MAX) throw no(`there are ${raw.length}`);
  if (raw.length && !folder) throw no('there is no folder to run it in');
  const list = raw.map((c) => c.trim());
  list.forEach((c, i) => {
    if (!c || size(c) > JOINT_COMMAND_MAX) throw no('one is empty or too long');
    if (HIDDEN.test(c)) throw no('one has a line break or a character that cannot be seen');
    if (JOINED.test(c)) throw no(`${JSON.stringify(c)} joins or redirects commands`);
    if (list.indexOf(c) !== i) throw no(`${JSON.stringify(c)} is there twice`);
  });
  return list;
}

/** 요청의 make 를 검사한 설정. */
export type JointSettings = Pick<JointState, 'folder' | 'git' | 'commands'>;
export function jointSettings(make: TurnMake, dataDir: string | null): JointSettings {
  const folder = make.folder === undefined ? undefined : jointFolder(make.folder, dataDir);
  const commands = jointCommands(make.commands ?? [], folder);
  return { ...(folder ? { folder, git: hasGit(folder) } : {}), ...(commands.length ? { commands } : {}) };
}

/** 아직 바뀐 것이 없는 함께 작업. seq 는 이미 본 마지막 revision 이다. */
export const newJoint = (settings: JointSettings, seq = 0): JointState => ({ ...settings, seq, n: 0, fileN: 0, by: null, start: 0, task: null, files: {}, more: 0, open: [], runs: [], last: null });

/** 창에 보이고 사람이 허락하는 설정. */
export const jointShown = (j: JointState): TurnMake => ({ ...(j.folder ? { folder: j.folder } : {}), ...(j.commands ? { commands: j.commands } : {}) });

// ---- 차례를 넘기는 요청의 칸 ----

type Handover = Extract<TurnRequest, { do: 'give' | 'answer' | 'finish' }>;
/** 검사한 칸. changed 는 폴더 안의 실제 경로를 폴더 아래의 경로로 바꾼 것이다. */
export interface CheckedReport extends TurnReport {
  changed?: string[];
}

/** 함께 작업이 아닌 토론에 온 칸인가. */
export const jointOnly = (turn: Handover) =>
  ('task' in turn && turn.task !== undefined) || turn.changed !== undefined || turn.ran !== undefined || turn.check !== undefined || (turn.do === 'finish' && turn.result?.unchecked !== undefined);

/** 거절. 이 함께 작업에서 쓸 수 없는 칸은 모양에서 빼고(j 가 없으면 그대로 둔다), 차례를 쥐지 않은 대화에는 아직 차례라고 하지 않는다. */
export function jointRefusal(reason: string, text: string, o: { j?: JointState; holds: boolean }): AicError {
  const form = o.j ? jointForm(text, o.j) : text;
  return refuse(reason, o.holds ? form : form.replaceAll(', and it is still your turn', ''));
}

/** 파일 하나의 실제 경로를 폴더 아래의 경로로. 없는 파일은 있는 가장 가까운 폴더로 본다. 던지는 글은 까닭이다. */
function insideFolder(folder: string, raw: string): string {
  if (!raw.trim() || size(raw) > JOINT_PATH_MAX) throw new Error(`a path has 1 to ${JOINT_PATH_MAX} characters`);
  if (HIDDEN.test(raw)) throw new Error('it has a character that cannot be seen');
  if (windows ? /^[\\/]/.test(raw) || (/^[A-Za-z]:/.test(raw) && !plainAbsolute(raw)) || raw.slice(2).includes(':') : false) throw new Error('it is not a plain path of a file');
  const file = path.resolve(folder, raw);
  let at = file;
  let found = real(at);
  const rest: string[] = [];
  while (found === null) {
    if (path.dirname(at) === at) throw new Error('it is not in the folder');
    rest.unshift(path.basename(at));
    at = path.dirname(at);
    found = real(at);
  }
  const whole = path.join(found, ...rest);
  if (!within(folder, found) || !within(folder, whole)) throw new Error('it is outside the folder');
  if (!rest.length && fs.statSync(found).isDirectory()) throw new Error('it is a folder');
  if (whole === folder) throw new Error('it is a folder');
  const rel = path.relative(folder, whole);
  if (HIDDEN.test(rel) || size(rel) > JOINT_PATH_MAX) throw new Error('its real path is too long or has a character that cannot be seen');
  return windows ? rel.replaceAll('\\', '/') : rel;
}

/** 실제로 폴더 안의 파일을 가리키는 온전한 경로인가. 화면을 파일에 쓰기 전에 본다. */
const inFolder = (folder: string, file: string): boolean => {
  try {
    insideFolder(folder, file);
    return true;
  } catch {
    return false;
  }
};

/**
 * 이 요청에 있어야 할 칸과 있을 수 없는 칸을 본다. 저장하기 전에 부르고 아무것도 바꾸지 않는다. making 은 참가자의 만드는 차례인가, holds 는 차례를 쥐었는가다.
 */
export function checkReport(j: JointState, turn: Handover, o: { making: boolean; holds: boolean; to: readonly string[] }): CheckedReport {
  const checking = turn.do === 'answer' && !o.making;
  const form = turn.do === 'give' ? JOINT_GIVE : turn.do === 'finish' ? JOINT_FINISH : checking ? JOINT_CHECKED : JOINT_MADE;
  const no = (reason: string, text: string) => jointRefusal(reason, text, { j, holds: o.holds });
  const report = (what: string) => no('turn_report', JOINT_REFUSALS.report(what, form));
  if (turn.do === 'give') {
    if (turn.task === undefined) throw no('turn_needs_task', JOINT_REFUSALS.task);
    if (turn.task === 'make' && o.to.length !== 1) throw no('turn_one_maker', JOINT_REFUSALS.oneMaker);
  }
  if (turn.changed !== undefined && (checking || !j.folder)) throw report('changed');
  if (turn.check !== undefined && turn.do === 'answer' && !checking) throw report('check');
  if (turn.ran?.length && !j.commands) throw report('ran');
  if (checking && turn.check === undefined) throw no('turn_needs_check', JOINT_REFUSALS.check);
  if (!checking && j.folder && turn.changed === undefined) throw no('turn_needs_changed', JOINT_REFUSALS.changed(form));
  const out: CheckedReport = { ...(turn.check !== undefined ? { check: turn.check } : {}) };
  if (turn.changed) {
    if (turn.changed.length > JOINT_CHANGED_MAX) throw report(`changed with more than ${JOINT_CHANGED_MAX} paths (list ${JOINT_CHANGED_MAX} and say the rest in your text)`);
    const paths = turn.changed.map((p) => {
      try {
        return insideFolder(j.folder!, p);
      } catch (e) {
        // 파일을 읽지 못한 까닭에는 경로 말고 다른 것이 없다. 까닭의 글은 여기서 쓴 것만 싣는다
        const code = (e as NodeJS.ErrnoException).code;
        throw no('turn_bad_path', JOINT_REFUSALS.path(p.slice(0, JOINT_PATH_MAX), code ? `AIC cannot read it (${code})` : (e as Error).message));
      }
    });
    out.changed = [...new Set(paths)];
  }
  if (turn.ran?.length) {
    out.ran = turn.ran.map(({ command, exit }) => {
      const name = command.trim();
      if (!j.commands!.includes(name)) throw no('turn_bad_command', JOINT_REFUSALS.ran(name.slice(0, JOINT_COMMAND_MAX), j.commands!));
      if (!Number.isInteger(exit) || exit < -2147483648 || exit > 4294967295) throw report('An exit code in ran');
      return { command: name, exit };
    });
    if (new Set(out.ran.map((r) => r.command)).size < out.ran.length) throw report('One command twice in ran');
  }
  return out;
}

// ---- 견주기 ----

/** 파일 하나의 지금 값(sha256:해시:크기:고친 때, 읽지 않았으면 stat:크기:고친 때). 없거나 폴더 밖으로 이어지면 null 이다. budget 은 이번에 더 읽을 수 있는 크기다. */
async function fileValue(folder: string, rel: string, budget: { left: number }): Promise<string | null> {
  try {
    const at = real(path.join(folder, ...rel.split('/')));
    if (at === null || !within(folder, at)) return null;
    const st = await fs.promises.stat(at);
    if (!st.isFile()) return null;
    const seen = `${st.size}:${Math.round(st.mtimeMs)}`;
    const stat = `stat:${seen}`;
    if (st.size > HASH_FILE_MAX || st.size > budget.left) return stat;
    budget.left -= st.size;
    return fs.promises.readFile(at).then((b) => `sha256:${createHash('sha256').update(b).digest('hex')}:${seen}`, () => stat);
  } catch {
    return null;
  }
}

/** 폴더 아래의 경로가 지금은 폴더 밖으로 이어지는가. 없는 파일은 있는 가장 가까운 폴더로 본다. 지운 파일은 밖이 아니다. */
function leadsOut(folder: string, rel: string): boolean {
  for (let at = path.join(folder, ...rel.split('/')); ; at = path.dirname(at)) {
    const found = real(at);
    if (found !== null) return !within(folder, found);
    if (path.dirname(at) === at) return true;
  }
}

/** 두 값이 같은 내용인가. 둘 다 읽은 것이면 해시로, 하나라도 잠겨 있거나 너무 커서 읽지 못했으면 크기와 고친 때로 견준다. */
function sameValue(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  const [x, y] = [a.split(':'), b.split(':')];
  return x[0] === 'sha256' && y[0] === 'sha256' ? x[1] === y[1] : x.slice(-2).join() === y.slice(-2).join();
}

/** 화면이 바뀐 것. screens 는 제목이고 ids 는 같은 차례의 화면 id 다. seq 는 본 마지막 revision 이고, person 은 바꾼 쪽이 모두 사람인가다. */
export interface ScreenChanges {
  seq: number;
  changed: boolean;
  screens: string[];
  ids: string[];
  person: boolean;
}

/** 화면의 변경으로 보지 않는 revision. 합치기는 이미 본 것을 옮긴 것이고, 나머지는 화면의 내용이 아니다. */
const NOT_SCREENS: ReadonlySet<string> = new Set(['init', 'merge', 'switch', 'question', 'talk', 'file']);

/** after 뒤에 토론의 화면(screen) 말고 다른 화면이 바뀌었는가. 메모 같은 코어의 record 와, 사람의 화면이 중개기에서 받아 적은 것은 보지 않는다. */
export async function screenChanges(tx: DocTx, after: number, screen: string, titleOf: (c: InstanceContent) => string): Promise<ScreenChanges> {
  const all = await tx.revisionsWithChanges(null, after);
  const none: ScreenChanges = { seq: Math.max(after, ...all.map((r) => r.seq)), changed: false, screens: [], ids: [], person: false };
  // 거두기와 되돌려 넣기는 바뀐 record 가 없는 표시다. 가리키는 revision 의 것을 본다
  const markOf = (r: RevisionWithChanges) => {
    const c = r.cause as { withdraw?: unknown; reinstate?: unknown } | null;
    const id = r.kind === 'withdraw' ? c?.withdraw : r.kind === 'reinstate' ? c?.reinstate : undefined;
    return typeof id === 'string' ? id : null;
  };
  const marked = await tx.changesOfRevisions(all.flatMap((r) => markOf(r) ?? []));
  const instances = new Map((await tx.commonRecordsOfType('instance')).map((r) => [r.id, r.content as InstanceContent]));
  const rows = all.filter((r) => !NOT_SCREENS.has(r.kind)).flatMap((r) => {
    const mark = markOf(r);
    const touched = new Set<RecordId>();
    for (const c of mark ? (marked.get(mark) ?? []) : r.changes) {
      const id = c.type === 'instance' && c.owner === null ? c.record : c.owner;
      if (id !== null && id !== screen && instances.has(id)) touched.add(id);
    }
    return touched.size ? [{ id: r.id, participant: r.participant, touched }] : [];
  });
  if (!rows.length) return none;
  const received = await relayCauses(tx, rows.map((r) => r.id));
  const people = new Set((await tx.participants()).filter((p) => p.kind === 'human').map((p) => p.id));
  // AI 가 중개기의 표시가 있는 것을 가져온 것은 그 AI 의 변경이다
  const left = rows.filter((r) => !(received.has(r.id) && r.participant !== null && people.has(r.participant)));
  if (!left.length) return none;
  const ids = [...new Set(left.flatMap((r) => [...r.touched]))];
  return { seq: none.seq, changed: true, screens: ids.map((id) => titleOf(instances.get(id)!)), ids, person: left.every((r) => r.participant !== null && people.has(r.participant)) };
}

/** 이번에 견준 것. 적지 않은 채 버릴 수 있다. */
export interface Measured {
  seq: number;
  files: Record<string, string | null>;
  more: number;
  changed: string[];
  /** 폴더나 그 안의 아는 파일이 시작한 뒤에 다른 곳으로 이어졌거나 폴더가 없어졌다. 그 안의 것을 볼 수 없으므로 언제나 바뀐 것으로 본다. */
  moved: boolean;
  screens: ScreenChanges;
}

/** 앞서 알린 파일과 이번에 적은 파일을 읽어 달라진 것을 찾는다. 처음 적은 파일은 바뀐 것이다. */
export async function measure(j: JointState, report: CheckedReport, screens: ScreenChanges): Promise<Measured> {
  const files = { ...j.files };
  let more = j.more;
  const budget = { left: HASH_TOTAL_MAX };
  const changed: string[] = [];
  let moved = j.folder !== undefined && real(j.folder) !== j.folder;
  const known = new Map(Object.keys(files).map((p) => [windows ? p.toLowerCase() : p, p]));
  if (j.folder) {
    for (const p of Object.keys(files)) {
      const v = await fileValue(j.folder, p, budget);
      if (v === null && leadsOut(j.folder, p)) moved = true;
      if (!sameValue(v, files[p])) changed.push(p);
      // 같은 내용이면 해시가 있는 앞의 값을 지킨다
      else if (v?.startsWith('stat:')) continue;
      files[p] = v;
    }
    for (const p of report.changed ?? []) {
      if (known.has(windows ? p.toLowerCase() : p)) continue;
      changed.push(p);
      if (Object.keys(files).length >= JOINT_FILES_MAX) more += 1;
      else files[p] = await fileValue(j.folder, p, budget);
    }
  }
  return { seq: screens.seq, files, more, changed, moved, screens };
}

/** 넘기는 쪽. making 은 이 차례에 고칠 수 있었는가, alone 은 확인하는 차례를 혼자 쥐었는가, together 는 확인하는 차례를 함께 받은 쪽 모두다. */
export interface Reporter {
  name: string;
  making: boolean;
  alone: boolean;
  together: readonly string[];
}

/** 아직 확인할 것이 남았는가. */
const isOpen = (o: JointOpen) => !o.ok || !!o.bad;
/**
 * 이 쪽들의 변경을 확인이 필요한 것으로 적는다. 쪽마다 마지막 것만 남긴다. sure 면 그 쪽이 스스로 바꾼 것이라 앞서 찾은 문제를 고친 것으로 보고, 누구의 것인지 모르면 문제를 남긴다. 아무것도 바뀌기 전에
 * 찾은 문제(n 이 0)는 누구의 변경으로도 바뀌지 않는다.
 */
function opened(open: readonly JointOpen[], names: ReadonlyArray<string | null>, n: number, sure: boolean): JointOpen[] {
  const mine = (o: JointOpen) => o.n > 0 && names.includes(o.name);
  return [
    ...open.filter((o) => !mine(o)),
    ...[...new Set(names)].map((name) => {
      const old = open.find((o) => mine(o) && o.name === name);
      return { name, n, ...(old && isOpen(old) ? { from: old.from ?? old.n } : {}), ...(!sure && old?.bad ? { bad: old.bad } : {}) };
    }),
  ];
}

/** 찾은 문제를 그때까지의 변경 모두에 적는다. 바뀐 것이 없던 때의 것은 번호 0 에 적는다. n 보다 뒤의 변경만 문제를 고친 것일 수 있다. */
function found(open: readonly JointOpen[], name: string, start: number, n: number): JointOpen[] {
  const list: readonly JointOpen[] = open.some((o) => o.n <= start) ? open : [...open, { name: null, n: 0, ok: true }];
  return list.map((o) => (o.n <= start ? { ...o, bad: [...(o.bad ?? []).filter((b) => b.name !== name), { name, n }] } : o));
}

/**
 * 문제가 없다는 확인. 그 번호까지의 다른 쪽의 변경만 확인한 것이 된다. 앞서 찾은 문제는 찾은 대화가 이제 없다고 하거나, 만들지 않은 대화가 문제를 찾은 뒤의 어느 대화의 변경까지 보고 없다고 해야 없어진다.
 * 만든 대화도, 찾은 대화가 고친 것을 보았으면 된다. 찾은 대화가 빠졌으면 만들지 않은 대화에게는 바뀐 것이 없어도 된다. JOINT_MISSING.problems 가 이 규칙을 말한다.
 */
function approved(open: readonly JointOpen[], name: string, start: number): JointOpen[] {
  const repaired = (b: { name: string; n: number }, other: boolean) => open.some((o) => o.name !== null && o.n > b.n && o.n <= start && (other || o.name === b.name));
  return open.flatMap((o): JointOpen[] => {
    if (o.n > start) return [o];
    const other = o.name !== name;
    const { bad, ...rest } = o;
    const left = (bad ?? []).filter((b) => b.name !== name && !(other && b.out) && !repaired(b, other));
    if (o.n === 0 && !left.length) return [];
    return [{ ...rest, ...(other ? { ok: true as const } : {}), ...(left.length ? { bad: left } : {}) }];
  });
}

/** 답이 없어 빠진 대화가 찾은 문제는 그 대화가 거둘 수 없다. */
export const reporterOut = (j: JointState, name: string): JointState => ({ ...j, open: j.open.map((o) => (o.bad ? { ...o, bad: o.bad.map((b) => (b.name === name ? { ...b, out: true as const } : b)) } : o)) });

/**
 * 견준 것과 칸을 적은 다음의 상태. 바뀐 것이 있으면 번호가 하나 는다. 확인은 차례를 받은 때의 번호(start)에 붙는다. 그 뒤에 바뀐 것은 보지 못했을 수 있다. 문제가 없다는 확인은 그 번호까지의
 * 다른 쪽의 변경에만 붙는다. 자기 것은 남으므로, 그 뒤에 누가 무엇을 바꾸어도 만든 쪽이 자기 것을 통과시키지 못한다.
 */
export function reported(j: JointState, p: Reporter, m: Measured, report: CheckedReport): JointState {
  const next: JointState = { ...j, seq: m.seq, files: m.files, more: m.more };
  const files = m.changed.length > 0 || m.moved;
  const any = files || m.screens.changed;
  const person = !files && m.screens.person;
  const mine = any && !person && (p.making || p.alone);
  // 고칠 차례에 자기가 적은 것만 바뀌었으면 그 대화의 것이 확실하다
  const same = (f: string) => (windows ? f.toLowerCase() : f);
  const listed = new Set((report.changed ?? []).map(same));
  const sure = mine && !p.alone && m.changed.every((f) => listed.has(same(f)));
  // 문제를 찾아 같은 차례에 고친 것이면 고치기 전에 찾은 것이다
  if (report.check === 'problems') next.open = found(j.open, p.name, j.start, j.n + (any && !sure ? 1 : 0));
  if (any) {
    next.n = j.n + 1;
    if (files) next.fileN = next.n;
    next.by = mine ? p.name : null;
    // 확실하지 않으면 차례를 받은 모두와, 앞서 무엇을 만든 모두의 것으로 본다. 만든 대화가 늦게 더 고친 것일 수 있다
    const holders = mine ? [p.name] : p.together.length ? p.together : [null];
    const makers = j.open.flatMap((o) => (o.n > 0 && o.name !== null ? [o.name] : []));
    next.open = opened(next.open, person ? [null] : sure ? [p.name] : [...holders, ...makers], next.n, sure);
    next.last = { files: m.changed.slice(0, LISTED_MAX), more: Math.max(0, m.changed.length - LISTED_MAX), screens: m.screens.screens.slice(0, LISTED_MAX), ids: m.screens.ids.slice(0, LISTED_MAX), ...(person ? { person: true as const } : {}) };
  }
  if (report.check === 'ok') next.open = approved(next.open, p.name, j.start);
  // 만든 쪽이 돌린 명령은 고친 뒤에 돌린 것이다. 누가 고쳤는지 확실하지 않으면 고치기 전에 돌린 것일 수 있다
  if (report.ran) next.runs = [...j.runs.filter((r) => !report.ran!.some((x) => x.command === r.command)), ...report.ran.map((r) => ({ ...r, name: p.name, n: sure ? next.n : j.start }))];
  return next;
}

/** 만들던 대화가 빠졌다. 고치다 만 것이 있을 수 있어 바뀐 것으로 본다. */
export function abandoned(j: JointState, name: string): JointState {
  const n = j.n + 1;
  return { ...j, n, ...(j.folder ? { fileN: n } : {}), by: name, open: opened(j.open, [name], n, false), last: null };
}

/** 차례를 넘긴다. task 는 참가자들이 받은 일이고, 진행 대화에게 가면 null 이다. */
export const passed = (j: JointState, task: TurnTask | null): JointState => ({ ...j, start: j.n, task });

// ---- 계산만 하는 것 ----

/** 아직 남은 것의 영어 줄들. making 은 만드는 차례를 쥔 참가자의 이름이고, reader 는 읽을 진행 대화의 이름이다. 바뀐 것이 없어도 찾은 문제와 실패한 명령은 남는다. */
export function missingOf(j: JointState, making: readonly string[], reader?: string): string[] {
  const out: string[] = [];
  const open = [...j.open].sort((a, b) => a.n - b.n);
  for (const o of open) if (!o.ok) out.push(JOINT_MISSING.check(o.n, plainBy(o.name ?? '')));
  // 문제는 찾은 대화마다 한 줄이다
  const bad = open.flatMap((o) => o.bad ?? []);
  for (const name of new Set(bad.map((b) => b.name))) {
    const of = open.filter((o) => o.bad?.some((b) => b.name === name));
    out.push(JOINT_MISSING.problems(name === reader ? null : plainBy(name), of.map((o) => ({ n: o.n, by: plainBy(o.name ?? '') })), { out: bad.some((b) => b.name === name && b.out), own: of.some((o) => o.name !== null && o.name !== name) }));
  }
  for (const command of j.commands ?? []) {
    const run = j.runs.find((r) => r.command === command);
    if (j.fileN > 0 && (!run || run.n < j.fileN)) out.push(JOINT_MISSING.notRun(command));
    else if (run && run.exit !== 0) out.push(JOINT_MISSING.failed(command, run.exit));
  }
  return [...out, ...making.map(JOINT_MISSING.making)];
}

/** 끝난 상태. atWork 는 고칠 수 있는 차례를 쥔 채 끝났거나 끝맺는 글 없이 끝났는가다. 마지막에 한 일은 견주지 못했으므로 확인했다고도, 바뀐 것이 없다고도 하지 않는다. */
export function outcomeOf(j: JointState, o: { atWork: boolean; unchecked: boolean }): TurnOutcome {
  if (o.atWork) return 'open';
  if (o.unchecked || missingOf(j, []).length) return 'open';
  return j.n === 0 ? 'unchanged' : 'checked';
}

/** 플러그인이 글에 함께 적을 사실(plugin-sdk 의 TurnMade). 하나도 없으면 undefined 다. */
export function madeOf(before: JointState, after: JointState, report: CheckedReport): TurnMade | undefined {
  const l = after.n > before.n ? after.last : null;
  const out: TurnMade = {
    ...(after.n > before.n ? { change: after.n } : {}),
    ...(l?.files.length ? { files: l.files } : {}),
    ...(l?.more ? { more: l.more } : {}),
    ...(l?.screens.length ? { screens: l.screens } : {}),
    ...(l?.person ? { person: true as const } : {}),
    ...(report.check ? { check: report.check, of: before.start } : {}),
    ...(report.ran?.length ? { ran: report.ran } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/** 글에 적는 이름. 진행 대화의 이름은 앱이 알린 것이라 따옴표나 보이지 않는 글자가 있을 수 있고, aic watch 는 그런 이름이 든 차례를 버린다(watch.ts 의 isWaitingMake). */
const plainBy = (name: string) => [...name.replace(/[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029"'`“”‘’]/gu, '').trim()].slice(0, 20).join('');

/** 이 대화가 확인할 수 있는, 아직 확인되지 않은 다른 쪽의 변경. 새것이 앞이다. */
const openFor = (j: JointState, reader: string) => j.open.filter((o) => o.n > 0 && isOpen(o) && o.name !== reader).sort((a, b) => b.n - a.n);

/** 깨우는 글과 블록의 재료. reader 는 읽을 대화의 이름이다. 마지막 변경이 확인할 대화의 것이면 다른 쪽의 확인되지 않은 것을 준다. */
export function jointTurn(j: JointState, task: TurnTask | null, reader: string): JointTurn {
  const other = task === 'check' && j.by === reader ? openFor(j, reader)[0] : undefined;
  const by = plainBy((other ? other.name : j.by) ?? '');
  return { ...jointShown(j), ...(task ? { task } : {}), change: other?.n ?? j.n, ...(by ? { by } : {}) };
}
/** 일의 줄에 적은 변경 하나로 넉넉하지 않을 때, 확인되지 않은 것 모두와 지금까지 바뀐 파일. */
function openLeft(j: JointState, turn: JointTurn, reader: string): JointNow['open'] {
  const list = openFor(j, reader).reverse().map((o) => ({ n: o.n, by: plainBy(o.name ?? ''), ...(o.from === undefined ? {} : { from: o.from }) }));
  return list.length > 1 || list.some((o) => o.n !== turn.change || o.from !== undefined) ? { changes: list, files: Object.keys(j.files).slice(0, LISTED_MAX) } : undefined;
}
const jointLast = (j: JointState): JointLast => ({
  change: j.n,
  files: j.last?.files ?? [],
  more: j.last?.more ?? 0,
  screens: (j.last?.screens ?? []).map((title, i) => ({ title, id: j.last!.ids?.[i] })),
  ...(j.last?.person ? { person: true as const } : {}),
});
export const jointNow = (j: JointState, turn: JointTurn, reader: string, making: readonly string[]): JointNow => ({
  ...jointLast(j),
  missing: missingOf(j, making, reader),
  open: openLeft(j, turn, reader),
  // 만들던 대화가 빠졌을 때만 바뀐 것의 목록이 없다
  ...(j.n > 0 && j.last === null && j.by ? { halfDone: j.by } : {}),
});

/** 확인이 남아 끝내지 못한다는 거절. before 는 앞의 차례까지 아는 것, now 는 이번에 견준 것이다. 새로 찾은 변경은 버려서 블록에 나오지 않으므로 여기서 말한다. 빠진 것이 없으면 null 이다. */
export function notChecked(before: JointState, now: JointState, making: readonly string[], p: { name: string; holds: boolean }): AicError | null {
  const missing = missingOf(now, making, p.name);
  if (!missing.length) return null;
  return jointRefusal('turn_unchecked', JOINT_REFUSALS.unchecked(missing, p.holds, now.n > before.n ? jointFound(jointLast(now)) : undefined), { j: now, holds: p.holds });
}

// ---- 화면 쓰기 ----

/** AI 가 하려는 쓰기. screen 은 바꿀 화면이고, 정해지지 않았으면 null 이다. outside 는 외부 연결로 보내기, switch 는 화면 옮기기 제안, file 은 화면의 내용을 파일(path)에 쓰기다. */
export interface JointWant {
  screen: string | null;
  kind: 'screen' | 'outside' | 'switch' | 'file';
  path?: string;
  turn: boolean;
}

/** 도는 함께 작업에 든 대화의 쓰기를 받을 것인가(joint-work.md). 받으면 null 이다. holds 는 차례를 쥐었는가, making 은 그 차례에 고칠 수 있는가, folder 는 고칠 수 있는 폴더다. */
export function jointGate(want: JointWant, o: { screen: string; holds: boolean; making: boolean; folder?: string }): AicError | null {
  const no = (reason: string, text: string) => jointRefusal(reason, text, { holds: o.holds });
  if (want.turn) return want.screen === o.screen ? null : no('turn_wrong_screen', JOINT_REFUSALS.wrongScreen(o.screen, o.making));
  if (want.kind !== 'screen' && want.kind !== 'file') return no('turn_outside', JOINT_REFUSALS.outside);
  if (!o.holds) return no('turn_not_yours', JOINT_REFUSALS.wait);
  if (want.kind === 'file') {
    if (!o.making) return no('turn_check_only', JOINT_REFUSALS.checkOnly);
    return o.folder && inFolder(o.folder, want.path!) ? null : no('turn_file_outside', JOINT_REFUSALS.file(want.path!));
  }
  return want.screen === o.screen || o.making ? null : no('turn_check_only', JOINT_REFUSALS.checkOnly);
}
export const jointHalted = () => refuse('turn_halted', JOINT_REFUSALS.halted);

/** latest 를 본 것으로 하고 시작한다. 폴더는 그사이 바뀌지 않았을 때만 된다. */
export function startedJoint(j: JointState, latest: string, dataDir: string | null): JointState {
  const settings: JointSettings = jointShown(j);
  if (j.folder) {
    const now = jointFolder(j.folder, dataDir);
    if (now !== j.folder) throw refuse('turn_folder', JOINT_REFUSALS.folder('it leads to another place than when it was asked for'));
    settings.git = hasGit(now);
  }
  return { ...newJoint(settings, revisionSeq(latest)), ...(j.first === undefined ? {} : { first: j.first }) };
}
