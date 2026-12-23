// 질문과 답을 어느 대화에 전하는지를 두는 곳(questions.md 4절 6번). 이 컴퓨터의 데이터 폴더의 questions.json 이고 DB, history, 내보내기에는 넣지 않는다.
// 대화의 번호가 작업을 따라가지 않는다. 글은 두지 않는다. 규칙은 delivery.ts 에 있고 여기는 모양과 파일만 안다.
import fs from 'node:fs';
import path from 'node:path';
import type { RecordId } from '@aic/protocol';

/** 전할 것 하나. AI 의 질문에 온 마지막 답이거나 사람의 질문 자체다. 때는 모두 ms 다. */
export interface QuestionItem {
  /** 답(ans3)이나 질문(ask3)의 id. */
  id: RecordId;
  at: number;
  /** 깨울 때. 깨우지 않고 다음에 읽을 때만 보이는 것이면 null 이다. */
  due: number | null;
  /** aic watch 가 한 번 가져갔는가. */
  handed: boolean;
  /** 받은 대화. 토론이 도는 동안에는 물은 참가자와 진행 대화가 따로 받는다. */
  got: string[];
  /** 받을 대화가 받아 더 전할 것이 없는가. */
  done: boolean;
}

/** 질문 하나. 대화의 번호는 turns.json 과 같은 모양(codex:..., claude:...)이고 모르면 null 이다. */
export interface QuestionRow {
  storage: string;
  document: string;
  /** 작업을 만든 때. 같은 id 의 다른 작업에 붙지 않게 한다. */
  documentCreatedAt: string;
  question: RecordId;
  asker: string | null;
  /** 받을 대화. 물은 대화이고, 도는 토론에서 물었으면 진행 대화다. 사람의 질문이면 고른 대화다. */
  to: string | null;
  item: QuestionItem | null;
}

/** 파일에 두는 것 모두. callers 는 작업마다 그 작업의 도구를 부른 대화이고 마지막에 부른 것이 끝이다. */
export interface QuestionFile {
  questions: QuestionRow[];
  callers: Array<[document: string, chats: string[]]>;
}

export interface QuestionStore {
  read(): QuestionFile;
  write(all: QuestionFile): void;
}

const FORMAT = 'aic-questions/1';

/** 메모리에만 둔다. 시험과 데이터 폴더가 없는 코어에 쓴다. */
export class MemoryQuestionStore implements QuestionStore {
  all: QuestionFile = { questions: [], callers: [] };

  read(): QuestionFile {
    return structuredClone(this.all);
  }

  write(all: QuestionFile): void {
    this.all = structuredClone(all);
  }
}

/** 데이터 폴더의 questions.json. 같은 폴더의 임시 파일에 쓴 뒤 바꿔 넣는다. 읽지 못하는 파일과 모양이 틀린 줄은 버리고 한 줄로 알린다. 질문과 답은 작업에 있다. */
export class FileQuestionStore implements QuestionStore {
  constructor(
    readonly file: string,
    private readonly log: (line: string) => void = () => {},
  ) {}

  read(): QuestionFile {
    if (!fs.existsSync(this.file)) return { questions: [], callers: [] };
    try {
      // callers 는 나중에 생겨 옛 파일에는 없다. 없거나 틀리면 빈 것으로 둔다. 사람의 다음 질문을 받을 대화를 모를 뿐이다
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { format?: unknown; questions?: unknown; callers?: unknown };
      if (raw.format !== FORMAT || !Array.isArray(raw.questions)) throw new Error('unknown format');
      const all = raw.questions.filter(isQuestionRow);
      if (all.length < raw.questions.length) this.log(`questions.json: ignored ${raw.questions.length - all.length} damaged row(s)`);
      return { questions: all, callers: Array.isArray(raw.callers) ? raw.callers.filter(isCaller) : [] };
    } catch (e) {
      this.log(`questions.json could not be read, so earlier answers wake no AI. They are still in the works: ${(e as Error).message}`);
      return { questions: [], callers: [] };
    }
  }

  write(all: QuestionFile): void {
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, `${JSON.stringify({ format: FORMAT, ...all }, null, 2)}\n`);
      fs.renameSync(tmp, this.file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}

const isText = (v: unknown): v is string => typeof v === 'string';
const isCaller = (v: unknown): v is [string, string[]] => Array.isArray(v) && v.length === 2 && isText(v[0]) && Array.isArray(v[1]) && v[1].every(isText);
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isQuestionRow(v: unknown): v is QuestionRow {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  if (![r.storage, r.document, r.documentCreatedAt].every(isText) || !isText(r.question) || !/^ask\d+$/.test(r.question)) return false;
  if (![r.asker, r.to].every((c) => c === null || isText(c))) return false;
  if (r.item === null) return true;
  if (typeof r.item !== 'object') return false;
  const i = r.item as Record<string, unknown>;
  return isText(i.id) && /^(ask|ans)\d+$/.test(i.id) && isTime(i.at) && (i.due === null || isTime(i.due)) && typeof i.handed === 'boolean' && typeof i.done === 'boolean' && Array.isArray(i.got) && i.got.every(isText);
}
