// 사람이 AI 앱에서 보는 대화창의 제목(chat-receiver.md 6절). 사람이 화면에서 대화를 고를 때 어느 창인지 알아보게 한다. 이 컴퓨터의 사람의 화면에만 주고 AI,
// 파일, 기록에는 넣지 않는다. 두 앱이 자기 폴더에 두는 파일을 읽기만 한다. 둘 다 앱이 문서로 정한 것이 아니라서, 없거나 모양이 다르면 제목이 없는 것으로 본다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pidOf, START_LINE } from '../host/start-guide.ts';
import { PASTE_START } from '../turns/text.ts';

export const TITLE_MAX = 60;
/** 이보다 큰 파일은 우리가 아는 그 파일이 아닌 것으로 보고 읽지 않는다. */
const CLAUDE_FILE_MAX = 256 * 1024;
const CODEX_FILE_MAX = 8 * 1024 * 1024;
/** 프로세스 번호와 읽은 제목을 기억하는 대화의 수. 닫힌 대화의 것이 쌓이지 않게 오래된 것부터 버린다. */
const CHATS_KEPT = 200;

/** 두 앱의 폴더. */
export interface TitleFolders {
  claude: string;
  codex: string;
}

export const titleFolders = (env: NodeJS.ProcessEnv = process.env): TitleFolders => ({
  claude: env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
  codex: env.CODEX_HOME || path.join(os.homedir(), '.codex'),
});

/**
 * 새 대화에 AIC 가 채우거나 사람에게 말하라고 한 첫 글. 앱은 첫 글을 제목으로 삼으므로 이것뿐인 제목은 대화를 가르지 못한다. 뒤의 넷은 화면(host.js,
 * lang-en.js)의 글이고 시험이 견준다.
 */
const START_TEXTS = [START_LINE, PASTE_START, 'AIC 를 시작해 줘', 'Start AIC', 'Open the AIC work "'].map((s) => s.toLowerCase().replace(/\.$/, ''));
/** 작업의 이름이 앞인 한국어 글의 뒷부분. 이름이 끝나기 전에 잘린 것은 사람이 쓴 글과 가를 수 없어 그대로 보인다. */
const OPEN_KO = ' aic 작업을 열어 줘';
/** 작업의 이름이 뒤인 영어 글. 이름이 길어 닫는 따옴표까지 잘린 것도 같다. */
const OPEN_EN = /^open the aic work "(?:[^"]*|.*")$/;
/** 줄임표 없이 잘린 것도 이만큼 같으면 그 글로 본다. */
const CUT_SURE = 20;

function onlyStartText(title: string, cut: boolean): boolean {
  const whole = title.toLowerCase().replace(/(?:…|\.\.\.)$/, '');
  const short = cut || whole.length < title.length;
  const shown = whole.trimEnd().replace(/\.$/, '');
  const tail = /^".*"([^"]*)$/.exec(shown)?.[1];
  return START_TEXTS.some((s) => shown === s || ((short || shown.length >= CUT_SURE) && s.startsWith(shown))) || OPEN_EN.test(shown) || tail === OPEN_KO || (short && tail !== undefined && OPEN_KO.startsWith(tail));
}

/** 앱이 준 제목을 화면에 보일 한 줄로 다듬는다. 보일 것이 없거나 AIC 의 시작 글뿐이면 null 이다. */
export function cleanTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const letters = [...raw.slice(0, 10_000).replace(/[\s\p{Cc}]+/gu, ' ').replace(/[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu, '').replace(/\s+/g, ' ').trim()];
  const cut = letters.length > TITLE_MAX;
  const title = cut ? `${letters.slice(0, TITLE_MAX - 1).join('').trimEnd()}…` : letters.join('');
  return title === '' || onlyStartText(title, cut) ? null : title;
}

export class ChatTitles {
  /** Claude Code 대화(bridge 의 번호)를 돌리는 프로세스의 번호. 메모리에만 둔다. */
  private readonly pids = new Map<string, number>();
  /** 파일마다 마지막으로 읽은 것. 목록은 2초마다 물으므로 바뀌지 않은 파일은 다시 읽지 않는다. */
  private readonly read = new Map<string, { stamp: string; value: unknown }>();

  /** folders 를 주지 않으면 아무 제목도 모른다. */
  constructor(private readonly folders: TitleFolders | null = null) {}

  /** 그 대화의 bridge 가 보낸 프로세스 번호. 이 컴퓨터의 연결일 때만 부른다. 모양이 아니면 앞의 것을 둔다. */
  runBy(id: string, header: unknown): void {
    const pid = pidOf(header);
    if (pid === null || this.pids.get(id) === pid) return;
    this.pids.delete(id);
    keep(this.pids, id, pid);
  }

  /** chat 은 receivers.json 과 같은 모양(claude:..., codex:...)이다. */
  of(chat: string): string | null {
    if (!this.folders) return null;
    const id = chat.slice(chat.indexOf(':') + 1);
    if (chat.startsWith('codex:')) return this.file(path.join(this.folders.codex, 'session_index.jsonl'), CODEX_FILE_MAX, codexTitles)?.get(id.toLowerCase()) ?? null;
    const pid = this.pids.get(id);
    return pid === undefined ? null : this.file(path.join(this.folders.claude, 'sessions', `${pid}.json`), CLAUDE_FILE_MAX, (text) => claudeTitle(text, pid));
  }

  /** 읽지 못하는 까닭은 가리지 않고 알리지도 않는다. 제목이 없어도 고를 수 있다. 앱이 쓰는 중이라 잠깐 읽지 못한 것은 기억하지 않고 다음에 다시 읽는다. */
  private file<T>(name: string, max: number, parse: (text: string) => T): T | null {
    try {
      const { mtimeMs, size } = fs.statSync(name);
      const stamp = `${mtimeMs} ${size}`;
      const known = this.read.get(name);
      if (known?.stamp === stamp) return known.value as T | null;
      const text = size <= max ? fs.readFileSync(name, 'utf8') : null;
      let value: T | null = null;
      try {
        if (text !== null) value = parse(text);
      } catch {
        // 모양이 틀린 파일이다. 바뀔 때까지 다시 읽지 않는다
      }
      this.read.delete(name);
      keep(this.read, name, { stamp, value });
      return value;
    } catch {
      return null;
    }
  }
}

function keep<V>(map: Map<string, V>, key: string, value: V): void {
  map.set(key, value);
  if (map.size > CHATS_KEPT) map.delete(map.keys().next().value!);
}

/** sessions/<번호>.json. 안의 번호가 다르면 그 프로세스의 것이 아니다. */
function claudeTitle(text: string, pid: number): string | null {
  const s = JSON.parse(text) as { pid?: unknown; name?: unknown } | null;
  return s?.pid === pid ? cleanTitle(s.name) : null;
}

/** session_index.jsonl. 한 대화가 여러 줄이면 마지막 것이 지금의 제목이다. */
function codexTitles(text: string): Map<string, string | null> {
  const titles = new Map<string, string | null>();
  for (const line of text.split('\n')) {
    try {
      const row = JSON.parse(line) as { id?: unknown; thread_name?: unknown } | null;
      if (typeof row?.id === 'string' && typeof row.thread_name === 'string') titles.set(row.id.toLowerCase(), cleanTitle(row.thread_name));
    } catch {
      // 빈 줄이나 앱이 쓰는 중인 줄이다
    }
  }
  return titles;
}
