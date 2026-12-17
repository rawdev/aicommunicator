// Code Viewer 의 논리(docs/ko/plugins/code-viewer.md). QuickJS 안에서 돌아가는 순수 함수들이다.
// 다른 PC 에서 만든 logic.js(aic.code-viewer 0.1.0)를 그대로 옮겨 타입만 붙였다. 동작은 같다.
// 조각(snippet) 하나가 record 하나이고, 내용은 { title, language, source } 이다. 글은 실행하지 않는 글로만 다룬다.
// SDK 의 PluginLogic 에서 코어가 있으면 부르는 함수 describeSelection(state, { selection, redrawn, current }) 은 화면이 만든 선택 내용
// (aic.code-viewer/selection-1, 고른 줄)을 AI 가 읽을 글로 옮긴다.
import type {
  CallContext,
  DataDeclaration,
  Description,
  ExchangeData,
  ExchangeNote,
  ExportRequest,
  ImportContext,
  ImportOk,
  PlanResult,
  PluginLogic,
  ProjectFail,
  ProjectResult,
  StateSnapshot,
  Violation,
} from '@aic/plugin-sdk';
import { applyTextEdits, readTextEdits, textEditFailText, TEXT_EDITS_MAX, type TextEditChange } from '@aic/plugin-sdk';
import type { Change, RecordValue, Scope } from '@aic/protocol';

const PACKAGE_ID = 'aic.code-viewer';
const VERSION = '0.5.1';

export interface SnippetContent {
  title: string;
  /** 짧은 언어 이름(sql, cpp, python ...). 정해진 목록으로 막지 않는다. 화면이 아는 이름이면 색을 입히고, 모르면 일반 글로 보인다. */
  language: string;
  source: string;
}

/** 0.1.0 은 sql, cpp, text 셋만 받았다. 0.2.0 부터는 이름 모양만 본다(rawdev 2026-12-01 "다른 코드에도 적용할 수 있도록"). */
const LANGUAGE_NAME = /^[a-z0-9][a-z0-9+#._-]{0,29}$/;
/** 사람이나 AI 가 흔히 쓰는 다른 이름을 화면이 아는 이름으로 바꾼다. */
export const ALIASES: Record<string, string> = {
  tsql: 'sql', 't-sql': 'sql', mssql: 'sql', 'ms-sql': 'sql', sqlserver: 'sql', mysql: 'sql', mariadb: 'sql',
  postgres: 'sql', postgresql: 'sql', pgsql: 'sql', plsql: 'sql', 'pl/sql': 'sql', sqlite: 'sql', oracle: 'sql',
  'c++': 'cpp', cxx: 'cpp', cc: 'cpp', hpp: 'cpp', h: 'cpp',
  'c#': 'csharp', cs: 'csharp', 'c-sharp': 'csharp',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', node: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  py: 'python', python3: 'python',
  golang: 'go', rs: 'rust', kt: 'kotlin', kts: 'kotlin', rb: 'ruby',
  sh: 'shell', bash: 'shell', zsh: 'shell', ps1: 'powershell', pwsh: 'powershell', ps: 'powershell',
  yml: 'yaml', htm: 'html', xaml: 'xml', svg: 'xml', scss: 'css', less: 'css', md: 'markdown',
  plain: 'text', txt: 'text', 'plain text': 'text', plaintext: 'text', none: 'text',
};
/** 이름 끝의 확장자로 짐작하는 언어. snippet.add 에 language 가 없을 때만 쓴다. */
const EXTENSIONS: Record<string, string> = {
  sql: 'sql', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', h: 'cpp', c: 'c', cs: 'csharp', java: 'java',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', go: 'go', rs: 'rust', kt: 'kotlin', kts: 'kotlin', swift: 'swift', php: 'php', rb: 'ruby', lua: 'lua',
  sh: 'shell', bash: 'shell', zsh: 'shell', ps1: 'powershell', psm1: 'powershell', json: 'json', yaml: 'yaml', yml: 'yaml',
  xml: 'xml', xaml: 'xml', csproj: 'xml', svg: 'xml', html: 'html', htm: 'html', css: 'css', scss: 'css', less: 'css',
  md: 'markdown', txt: 'text',
};

/** 받은 언어 이름을 저장할 모양으로. 틀린 모양이면 null. */
export function normalizeLanguage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  const id = Object.hasOwn(ALIASES, key) ? ALIASES[key] : key;
  return LANGUAGE_NAME.test(id) ? id : null;
}

export function guessLanguage(title: unknown): string {
  if (typeof title !== 'string') return 'text';
  const dot = title.lastIndexOf('.');
  const ext = dot < 0 ? '' : title.slice(dot + 1).trim().toLowerCase();
  return Object.hasOwn(EXTENSIONS, ext) ? EXTENSIONS[ext] : 'text';
}

const MAX_SOURCE_LENGTH = 200000;
const MAX_LINES = 10000;
const PREFIX = 'code';

const fail = (error: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY', summary: string) => ({ error, summary });

function find(state: StateSnapshot, id: unknown): RecordValue | null {
  if (typeof id !== 'string' || !Object.hasOwn(state.records, id)) return null;
  return state.records[id].type === 'snippet' ? state.records[id] : null;
}

/** 내용이 틀렸으면 고치는 방법을 적은 문장, 맞으면 null. plan 과 validate 가 같이 쓴다. */
function problem(content: Record<string, unknown>, temporaryNames: string[] = []): string | null {
  const { title, language, source } = content;
  if (typeof title !== 'string' || !title.trim() || title.length > 120 || /[\r\n]/.test(title)) {
    return 'Use a nonempty title of at most 120 characters on one line.';
  }
  if (typeof language !== 'string' || !LANGUAGE_NAME.test(language)) {
    return 'Give language as a short name such as sql, cpp, csharp, java, javascript, python or text (lowercase letters, digits and + # . _ -, at most 30 characters).';
  }
  if (typeof source !== 'string' || !source.trim()) return 'Paste the source text.';
  if (source.length > MAX_SOURCE_LENGTH || source.split(/\r\n|\r|\n/).length > MAX_LINES) {
    return 'Split source longer than 200,000 characters or 10,000 lines into separate snippets.';
  }
  // 사람이 쓴 글이 이 요청의 임시 이름과 똑같으면 코어가 진짜 id 로 바꿔 버린다(plugin-guide 3.4절)
  if (temporaryNames.includes(title) || temporaryNames.includes(source)) {
    return 'The title or source matches a temporary record name. Send it in a separate request.';
  }
  return null;
}

/** code12 의 12. 숫자가 없는 id 는 뒤로 보낸다. 같으면 id 글자로 정해 순서가 늘 같다. */
function byNumber(a: RecordValue, b: RecordValue): number {
  const na = Number(a.id.slice(PREFIX.length));
  const nb = Number(b.id.slice(PREFIX.length));
  const ka = Number.isFinite(na) ? na : Number.MAX_SAFE_INTEGER;
  const kb = Number.isFinite(nb) ? nb : Number.MAX_SAFE_INTEGER;
  return ka - kb || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const FIELDS: Record<keyof SnippetContent, string> = {
  title: 'One-line snippet name, such as a procedure or filename.',
  language:
    'Short language name. Colored: sql (T-SQL, MS SQL and other SQL), cpp, c, csharp, java, javascript, typescript, python, go, rust, kotlin, swift, php, ruby, lua, shell, powershell, json, yaml, xml, html, css, markdown. Any other short name is kept and shown as plain text; text means plain text. Common names such as mssql, c++, c#, js, py are changed to the names above. Leave it out in snippet.add to guess it from the title extension (text if none).',
  source: 'The exact source text, including indentation and line endings.',
};

/** 조작 하나(snippet.add, snippet.update)의 변경. plan 과 들이기(importData)가 같이 쓴다. */
function planSnippet(state: StateSnapshot, step: { op: string; as?: string; input?: Record<string, unknown> }, ctx: CallContext): PlanResult {
  const input = step.input ?? {};
  const update = step.op === 'snippet.update';
  if (!update && step.op !== 'snippet.add') return fail('INVALID_INPUT', 'Use snippet.add, snippet.update or snippet.edit.');
  const existing = update ? find(state, input.snippet) : null;
  if (update && !existing) return fail('TARGET_NOT_FOUND', 'Choose an existing snippet id.');
  const before = (existing?.content ?? {}) as Record<string, unknown>;
  const content: Record<string, unknown> = {};
  for (const field of Object.keys(FIELDS)) content[field] = Object.hasOwn(input, field) ? input[field] : before[field];
  if (typeof content.title === 'string') content.title = content.title.trim();
  if (!update && (content.language === undefined || content.language === null || content.language === '')) {
    content.language = guessLanguage(content.title);
  } else {
    // 틀린 모양은 그대로 두어 problem() 이 고치는 방법을 적게 한다
    content.language = normalizeLanguage(content.language) ?? content.language;
  }
  const issue = problem(content, ctx.tempNames);
  if (issue) return fail('INVALID_INPUT', issue);
  const id = existing?.id ?? step.as ?? `$~${ctx.stepIndex}`;
  const change: Change = { id, type: 'snippet', after: content };
  if (!update) change.prefix = PREFIX;
  return { changes: [change], summary: `${update ? 'Updated ' : 'Added '}${content.title as string} (${id}).` };
}

// --- 글의 일부 고치기(snippet.edit, rawdev 2026-12-09) ---
// 긴 글의 몇 곳을 고치려고 글 전체를 다시 보내지 않게 한다. 코어의 core.memo.edit 와 같은 SDK 도우미로 찾아 바꾸고, 결과는 snippet.update 와 같은
// 길(planSnippet)로 다시 확인해 한도와 검사가 같다. 하나라도 실패하면 아무것도 바꾸지 않는다.

/** 요약에 넣는 바뀐 곳의 수(코어의 메모 고치기와 같다). 나머지는 수만 적는다. 글 전체는 넣지 않는다. */
const EDIT_SNIPPETS_SHOWN = 10;

/**
 * 글의 줄바꿈이 모두 CRLF 인가. 그러면 edits 의 줄바꿈도 CRLF 로 읽는다. AI 는 읽은 글의 \r 을 흔히 빼고 \n 만 보내는데, 그러면 줄을 걸친 find 가
 * 맞지 않고 replace 의 줄은 LF 로 섞인다. CRLF 만 쓰는 글에서는 홀로 선 \n 이 맞을 곳이 없으므로 이렇게 읽어도 다른 곳을 바꾸지 않는다.
 * 줄바꿈이 섞인 글과 LF 글은 받은 그대로 찾는다.
 */
function crlfOnly(text: string): boolean {
  return text.includes('\r\n') && text.replace(/\r\n/g, '').search(/[\r\n]/) < 0;
}
const asCrlf = (s: string) => s.replace(/\r?\n/g, '\r\n');

function planEdit(state: StateSnapshot, step: { op: string; input?: Record<string, unknown> }, ctx: CallContext): PlanResult {
  const input = step.input ?? {};
  // 다른 칸을 함께 주면 조용히 버리지 않는다. 이름과 언어는 snippet.update 로 바꾼다
  const extra = Object.keys(input).filter((k) => k !== 'snippet' && k !== 'edits');
  if (extra.length) return fail('INVALID_INPUT', `snippet.edit takes only snippet and edits, not ${extra.join(', ')}. Change the title or language with snippet.update.`);
  const existing = find(state, input.snippet);
  if (!existing) return fail('TARGET_NOT_FOUND', 'Choose an existing snippet id.');
  const read = readTextEdits(input.edits);
  if (!read.ok) return fail('INVALID_INPUT', `${read.message}.`);
  const source = (existing.content as SnippetContent).source;
  const edits = crlfOnly(source) ? read.edits.map((e) => ({ ...e, find: asCrlf(e.find), replace: asCrlf(e.replace) })) : read.edits;
  const res = applyTextEdits(source, edits);
  if (!res.ok) return fail('INVALID_INPUT', `${textEditFailText(res, `Read the snippet again with read_concept scope ${existing.id} (or ${existing.id}:from-to for some lines)`)}.`);
  if (!res.text.trim()) return fail('INVALID_INPUT', 'The edits would leave the source empty. Nothing was changed.');
  const out = planSnippet(state, { op: 'snippet.update', input: { snippet: existing.id, source: res.text } }, ctx);
  if ('error' in out) return { error: out.error, summary: `After the edits: ${out.summary} Nothing was changed.` };
  return { ...out, summary: `Edited ${(existing.content as SnippetContent).title} (${existing.id}): ${editSummary(res.changes)}.` };
}

/** "2 edits: "...바뀐 곳..."; "...바뀐 곳..." (3 places)". 바뀐 곳과 그 둘레만 적는다(코어의 메모 고치기와 같은 모양). */
function editSummary(changes: TextEditChange[]): string {
  const shown = changes.slice(0, EDIT_SNIPPETS_SHOWN).map((c) => `"${c.snippet}"${c.count > 1 ? ` (${c.count} places)` : ''}`);
  const more = changes.length > shown.length ? `; ${changes.length - shown.length} more not shown` : '';
  return `${changes.length} ${changes.length === 1 ? 'edit' : 'edits'}: ${shown.join('; ')}${more}`;
}

// --- 줄 범위 읽기 ---
// 긴 조각은 read_concept scope 에 code3:120-180 처럼 id 와 줄 범위를 주어 그 줄만 읽는다. 줄 번호는 머리 줄에 한 번만 적고 줄마다 붙이지 않는다.
// 그래야 읽은 글을 그대로 snippet.edit 의 find 에 옮길 수 있다. 줄은 화면처럼 \r\n, \r, \n 어느 것으로도 나뉘고 글은 줄바꿈까지 저장한 그대로다.

const LINE_RANGE = /^(.+):(\d+)-(\d+)$/;
const lineWord = (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`;

/** 줄의 수. problem() 의 MAX_LINES 와 화면의 줄 번호와 같은 방법(\r\n, \r, \n 으로 나눔)이다. 목록 읽기마다 부르므로 배열을 만들지 않는다. */
function lineCount(source: string): number {
  const re = /\r\n|\r|\n/g;
  let n = 1;
  while (re.exec(source)) n += 1;
  return n;
}

/** from 번째부터 to 번째 줄까지(1 부터 센다)의 글. 줄바꿈은 저장한 그대로이고 끝 줄의 줄바꿈은 넣지 않는다. */
function linesOf(source: string, [from, to]: [number, number]): string {
  const re = /\r\n|\r|\n/g;
  let line = 1;
  let start = from === 1 ? 0 : -1;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    if (line === to) return source.slice(start, m.index);
    line += 1;
    if (line === from) start = m.index + m[0].length;
  }
  return source.slice(start);
}

/** 범위의 대상 하나. lines 가 없으면 조각 전체다. */
interface ReadTarget {
  record: RecordValue;
  lines: [number, number] | null;
}

/** scope 의 글 하나를 읽을 대상으로. 있는 조각 id 면 전체, id:from-to 면 그 줄이다. to 가 끝을 넘으면 마지막 줄까지다. */
function readTarget(state: StateSnapshot, target: string): ReadTarget | ProjectFail {
  const whole = find(state, target);
  if (whole) return { record: whole, lines: null };
  const m = typeof target === 'string' ? LINE_RANGE.exec(target) : null;
  if (!m) {
    if (typeof target === 'string' && target.includes(':')) return fail('INVALID_INPUT', `Give a line range as snippet id, colon, first line, dash, last line, such as code3:120-180. "${target}" is not in that form.`);
    return fail('TARGET_NOT_FOUND', 'Choose a snippet from the code list.');
  }
  const record = find(state, m[1]);
  if (!record) return fail('TARGET_NOT_FOUND', 'Choose a snippet from the code list.');
  const total = lineCount((record.content as SnippetContent).source);
  const from = Number(m[2]);
  const to = Number(m[3]);
  if (from < 1 || from > to) return fail('INVALID_INPUT', `In ${target}, the first line must be 1 or more and not after the last line.`);
  if (from > total) return fail('INVALID_INPUT', `${record.id} has ${lineWord(total)}. Give a first line from 1 to ${total}.`);
  return { record, lines: [from, Math.min(to, total)] };
}

// --- 고른 줄(rawdev 2026-12-17) ---
// 사람은 조각의 줄을 고르고(글을 끌거나 줄 번호를 누른다) AI 에게 말을 보낸다. Ctrl 로 범위를 더 고르고, 다른 조각으로 옮겨도 고른 것이 남아 여러 조각의
// 범위가 한 선택에 든다. 화면이 만든 선택 내용은 순서도와 같은 길(shareSelection, 고르기만 한 것은 setPick)로 코어에 가고, describeSelection 이
// AI 가 읽을 글로 옮긴다. 고른 것이 없으면 그때 보던 조각(open)이나 목록 전체에 대한 말이다.

export const SELECTION_FORMAT = 'aic.code-viewer/selection-1';

/**
 * 고른 것 하나. lines 는 고른 줄 범위 [처음, 끝](1 부터 센다)이고, text 는 그 줄의 글을 저장한 그대로(줄바꿈 포함, 끝 줄의 줄바꿈은 빼고) 담는다.
 * 선택 내용의 크기 한도(64KB)를 넘지 않게 화면이 앞부분만 담으면 cut 이 true 다. title 과 language 는 그때의 이름과 언어다(그 뒤 지워졌을 때 적는다).
 * lines 가 없으면 조각 전체다(조각 고르기 옆의 버튼, rawdev 2026-12-17). 그때는 text 를 담지 않는다(조각이 아주 길 수 있다).
 */
export interface CodeSelectionItem {
  snippet: string;
  title: string;
  language: string;
  lines?: [number, number];
  text?: string;
  cut?: boolean;
}

/** 화면이 만드는 선택 내용. 호스트와 코어는 뜻을 읽지 않고 보관한다. rev 는 그때 그린 revision, open 은 그때 열려 있던 조각(없으면 null)이다. */
export interface CodeSelection {
  format: typeof SELECTION_FORMAT;
  rev: string;
  open: string | null;
  items: CodeSelectionItem[];
}

const MAX_ITEMS = 20;

export function selectionProblem(v: unknown): string | null {
  const x = v as CodeSelection;
  if (typeof x !== 'object' || x === null || x.format !== SELECTION_FORMAT) return `The format of the selection is not ${SELECTION_FORMAT}`;
  if (typeof x.rev !== 'string') return 'The selection has no revision it was drawn from (rev)';
  if (x.open !== null && typeof x.open !== 'string') return 'open of the selection must be a snippet id or null';
  if (!Array.isArray(x.items) || x.items.length > MAX_ITEMS) return `items of the selection must be a list of at most ${MAX_ITEMS} items`;
  for (const it of x.items) {
    if (typeof it !== 'object' || it === null || typeof it.snippet !== 'string' || typeof it.title !== 'string' || typeof it.language !== 'string') {
      return 'Each item of the selection must have snippet, title and language';
    }
    if (it.lines === undefined) continue;
    const [from, to] = Array.isArray(it.lines) ? it.lines : [0, 0];
    if (it.lines.length !== 2 || !Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) return 'lines of a selection item must be [first, last] with 1 <= first <= last';
    if (typeof it.text !== 'string') return 'A selection item with lines must carry their text';
  }
  return null;
}

/** AI 에게 보이는 고른 줄의 한도(모든 범위를 합해). 넘으면 앞부분만 보이고 나머지는 줄 범위 읽기로 읽게 한다. */
const MAX_DESCRIBED_LINES = 200;
const MAX_DESCRIBED_CHARS = 20000;
const MAX_LINE_CHARS = 2000;

const splitLines = (text: string) => text.split(/\r\n|\r|\n/);
const which = (from: number, to: number) => (from === to ? `line ${from}` : `lines ${from} to ${to}`);

/** "  12 | 글" 처럼 줄 번호를 붙인 줄들. 한도를 넘으면 앞부분과 몇 줄이 남았는지. */
function numbered(text: string, from: number, budget: { chars: number; lines: number }): { lines: string[]; shown: number; total: number } {
  const all = splitLines(text);
  const width = String(from + all.length - 1).length;
  const out: string[] = [];
  for (const [i, line] of all.entries()) {
    if (budget.lines <= 0 || budget.chars <= 0) break;
    // 한 줄이 아주 긴 글(줄이지 않은 스크립트 같은 것)은 그 줄의 앞만 보인다
    const part = line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)} ... (this line has ${line.length} characters; the rest is not shown)` : line;
    out.push(`${String(from + i).padStart(width)} | ${part}`);
    budget.lines -= 1;
    budget.chars -= Math.min(line.length, MAX_LINE_CHARS);
  }
  return { lines: out, shown: out.length, total: all.length };
}

/** 글이 조각 안에서 한 곳에만 있으면 그 첫 줄 번호, 아니면 null. 고른 뒤 줄이 밀렸을 때 지금 어디인지 알리는 데 쓴다. */
function onlyPlace(source: string, text: string): number | null {
  if (!text.trim()) return null;
  const at = source.indexOf(text);
  if (at < 0 || source.indexOf(text, at + 1) >= 0) return null;
  return lineCount(source.slice(0, at));
}

/** 고른 것 하나의 글. 한도(budget)는 모든 범위가 나눠 쓴다. */
function describeItem(state: StateSnapshot, it: CodeSelectionItem, budget: { chars: number; lines: number }, targets: string[], gone: string[]): string[] {
  const lines: string[] = [];
  const record = find(state, it.snippet);
  if (!record) {
    // 지워진 조각은 화면이 담아 보낸 글로 적는다
    if (!gone.includes(it.snippet)) gone.push(it.snippet);
    if (!it.lines) return [`The whole snippet (${it.snippet}) ${it.title} [${it.language}] (deleted since).`];
    lines.push(`${which(...it.lines).replace(/^l/, 'L')} of (${it.snippet}) ${it.title} [${it.language}] (deleted since), which read:`);
    const shown = numbered(it.text ?? '', it.lines[0], budget);
    lines.push(...shown.lines);
    if (shown.shown < shown.total || it.cut) lines.push('... the rest of the selected text is not shown.');
    return lines;
  }
  if (!targets.includes(record.id)) targets.push(record.id);
  const c = record.content as SnippetContent;
  const total = lineCount(c.source);
  const head = `(${record.id}) ${c.title} [${c.language}], ${lineWord(total)}`;
  if (!it.lines) {
    // 조각 전체도 같은 한도 안에서 보인다
    if (budget.lines <= 0 || budget.chars <= 0) return [`Selected the whole snippet ${head}: not shown, because the selection is long. Read it with read_concept scope ${record.id}, or a line range such as ${record.id}:1-${Math.min(total, 100)}.`];
    lines.push(`Selected the whole snippet ${head}:`);
    const shown = numbered(c.source, 1, budget);
    lines.push(...shown.lines);
    if (shown.shown < shown.total) lines.push(`... ${lineWord(shown.total - shown.shown)} more not shown. Read them with read_concept scope ${record.id}:${shown.shown + 1}-${total}.`);
    return lines;
  }
  const [from, last] = it.lines;
  const text = it.text ?? '';
  if (from > total) {
    lines.push(`Selected ${which(from, last)} of ${head}: the snippet now has only ${lineWord(total)}.`);
    const at = it.cut ? null : onlyPlace(c.source, text);
    if (at !== null) lines.push(`The selected text is now at ${which(at, at + splitLines(text).length - 1)}.`);
    return lines;
  }
  const to = Math.min(last, total);
  const nowText = linesOf(c.source, [from, to]);
  const same = it.cut ? nowText.startsWith(text) : nowText === text && to === last;
  if (budget.lines <= 0 || budget.chars <= 0) {
    return [`Selected ${which(from, last)} of ${head}${same ? '' : ' (the source changed after the selection)'}: not shown, because the selection is long. Read them with read_concept scope ${record.id}:${from}-${to}.`];
  }
  if (same) lines.push(`Selected ${which(from, last)} of ${head}:`);
  else {
    // 고른 뒤 글이 바뀌었다. 지금의 그 줄을 보이고, 고른 글이 다른 곳으로 밀렸으면 그곳을 알린다
    const at = it.cut ? null : onlyPlace(c.source, text);
    const where = at !== null ? ` The selected text is now at ${which(at, at + splitLines(text).length - 1)}.` : ' The selected text is no longer found as it was.';
    lines.push(`Selected ${which(from, last)} of ${head}, but the source changed after the selection.${where} Now ${which(from, to)} ${from === to ? 'reads' : 'read'}:`);
  }
  const shown = numbered(nowText, from, budget);
  lines.push(...shown.lines);
  if (shown.shown < shown.total) lines.push(`... ${lineWord(shown.total - shown.shown)} more not shown. Read them with read_concept scope ${record.id}:${from + shown.shown}-${to}.`);
  return lines;
}

function describeSelection(state: StateSnapshot, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | ProjectFail {
  const issue = selectionProblem(input?.selection);
  if (issue) return fail('INVALID_INPUT', issue);
  const sel = input.selection as CodeSelection;
  const now = typeof input.current === 'string' && input.current !== sel.rev ? ` Something changed after that (now ${input.current}). What follows is the current state.` : '';
  const lines = [`Revision when selected: ${sel.rev}.${now}`];
  const targets: string[] = [];
  const gone: string[] = [];
  if (!sel.items.length) {
    const open = sel.open === null ? null : find(state, sel.open);
    if (open) {
      const c = open.content as SnippetContent;
      lines.push(`No lines are selected. The person had (${open.id}) ${c.title} [${c.language}] open, ${lineWord(lineCount(c.source))}; the words may be about that snippet or about the code in general. Read it with read_concept scope ${open.id}.`);
      targets.push(open.id);
    } else {
      const n = snippetsOf(state).length;
      lines.push(n ? `No lines are selected. The words are about the code list (${n} ${n === 1 ? 'snippet' : 'snippets'}).` : 'No lines are selected. The code list is empty.');
    }
    return { text: lines.join('\n'), targets, gone };
  }
  lines.push('Line numbers before the bar are not part of the source. To change the code, copy only the text after "| " into snippet.edit.');
  const budget = { chars: MAX_DESCRIBED_CHARS, lines: MAX_DESCRIBED_LINES };
  for (const it of sel.items) lines.push(...describeItem(state, it, budget, targets, gone));
  if (sel.items.length > 1) lines.push(`${sel.items.length} ranges are selected. If it is not clear which one the person means, ask the person.`);
  return { text: lines.join('\n'), targets, gone };
}

// --- 화면 사이에 넘기는 데이터(plugin-guide 3.12절, draft_plugin_exchange.md) ---
// 조각 하나가 목록의 항목 하나이고, 글은 저장한 그대로 내보낸다. 들이기는 planSnippet(snippet.add, snippet.update)을 plan 처럼 차례로 불러 변경을
// 만든다. 그래서 이름, 언어, 글의 검사와 한도(200,000자, 10,000줄)가 조작으로 만든 것과 같다.
// 사람이 보낸 선택으로 내보내면 고른 범위마다 그 줄만 조각 하나로 낸다(항목 id 는 code3:12-30). 여러 조각의 범위가 한 선택에 들 수 있다.

/** 내보내는 칸과 그 뜻. describe().data.exports 와 exportData 가 같이 쓴다. */
const EXPORT_FIELDS: Record<keyof SnippetContent, string> = {
  title: 'One-line snippet name, such as a procedure or file name',
  language: 'Short language name, such as sql, cpp, python or text (text is plain text)',
  source: 'The source text exactly as stored, including indentation, spaces and line endings',
};

/** 목록의 차례(id 번호)로 둔 조각. */
const snippetsOf = (state: StateSnapshot) => Object.values(state.records).filter((r) => r.type === 'snippet').sort(byNumber);

/** 이름 뒤에 줄 범위를 붙인 조각 이름. 이름의 한도(120자)를 넘지 않게 앞 이름을 줄인다. */
function rangeTitle(title: string, from: number, to: number): string {
  const tail = ` (lines ${from} to ${to})`;
  return title.length + tail.length <= 120 ? `${title}${tail}` : `${title.slice(0, 120 - tail.length - 3).trimEnd()}...${tail}`;
}

/**
 * 사람이 보낸 선택의 내보내기. 고른 것의 차례대로, 줄 범위는 범위마다 조각 하나(id 는 code3:12-30, 글은 지금 그 줄을 저장한 그대로)이고 줄이 없는 것은
 * 그 조각 전체다. 그 뒤 지워진 조각은 건너뛰고 notIncluded 에 적는다. 화면이 만든 선택 내용이 아니면 선택의 records(조각 id)를 전체로 낸다(순서도와 같다).
 */
function exportSelection(state: StateSnapshot, sel: { records: string[]; payload: unknown }): ExchangeData | ProjectFail {
  const payload = selectionProblem(sel.payload) === null ? (sel.payload as CodeSelection) : null;
  if (!payload) {
    const picked = snippetsOf(state).filter((r) => sel.records.includes(r.id));
    if (!picked.length) return fail('INVALID_INPUT', 'The selection has no snippet of this screen. Give snippet ids in records, or leave scope out for all snippets');
    return { shape: 'list', fields: EXPORT_FIELDS, items: picked.map((r) => ({ id: r.id, ...(r.content as SnippetContent) })), notIncluded: [] };
  }
  if (!payload.items.length) return fail('INVALID_INPUT', 'No lines were selected; the words were about the code in general. Give snippet ids in records, or leave scope out for all snippets');
  const items: Array<{ id: string } & SnippetContent> = [];
  const gone = new Set<string>();
  const past: string[] = [];
  const covered = new Map<string, Set<number>>();
  for (const it of payload.items) {
    const record = find(state, it.snippet);
    if (!record) { gone.add(it.snippet); continue; }
    const c = record.content as SnippetContent;
    const total = lineCount(c.source);
    let item: { id: string } & SnippetContent;
    if (!it.lines) {
      item = { id: record.id, ...c };
      covered.set(record.id, new Set(Array.from({ length: total }, (_, i) => i + 1)));
    } else {
      const [from, last] = it.lines;
      if (from > total) { past.push(`${record.id}:${from}-${last}`); continue; }
      const to = Math.min(last, total);
      item = { id: `${record.id}:${from}-${to}`, title: rangeTitle(c.title, from, to), language: c.language, source: linesOf(c.source, [from, to]) };
      const set = covered.get(record.id) ?? new Set<number>();
      for (let n = from; n <= to; n += 1) set.add(n);
      covered.set(record.id, set);
    }
    if (!items.some((x) => x.id === item.id)) items.push(item);
  }
  if (!items.length) {
    if (gone.size) return fail('TARGET_NOT_FOUND', `The selected snippets were deleted since: ${[...gone].join(', ')}. Export all snippets, or give snippet ids that exist`);
    return fail('INVALID_INPUT', `The selected lines are past the end of their snippets now (${past.join(', ')}). Select the lines again, or export whole snippets with records`);
  }
  const notIncluded: ExchangeNote[] = [];
  for (const [id, set] of covered) {
    const outside = lineCount((find(state, id)!.content as SnippetContent).source) - set.size;
    if (outside) notIncluded.push({ what: `lines of ${id} outside the selection`, count: outside });
  }
  if (gone.size) notIncluded.push({ what: `selected snippets deleted since (${[...gone].join(', ')})`, count: gone.size });
  if (past.length) notIncluded.push({ what: `selected lines past the end of their snippet now (${past.join(', ')})`, count: past.length });
  return { shape: 'list', fields: EXPORT_FIELDS, items, notIncluded };
}

function exportData(state: StateSnapshot, req: ExportRequest): ExchangeData | ProjectFail {
  const scope = req?.scope ?? null;
  const all = snippetsOf(state);
  if (!all.length) return fail('INVALID_STATE', 'There are no snippets to export');
  if (scope?.selection) return exportSelection(state, scope.selection);
  let picked = all;
  if (scope?.records) {
    const want = new Set(scope.records);
    const missing = [...want].filter((id) => !find(state, id));
    if (missing.length) return fail('TARGET_NOT_FOUND', `Not snippets of this screen: ${missing.join(', ')}. Give snippet ids from the code list (such as code1), or leave scope out for all snippets`);
    picked = all.filter((r) => want.has(r.id));
  }
  const items = picked.map((r) => {
    const c = r.content as SnippetContent;
    return { id: r.id, title: c.title, language: c.language, source: c.source };
  });
  return { shape: 'list', fields: EXPORT_FIELDS, items, notIncluded: [] };
}

interface SnippetItem {
  id: string;
  title: string;
  language?: string;
  source: string;
}

/**
 * 데이터로 조각을 만든다(plugin-guide 3.12절). 항목마다 목록 끝에 조각 하나이고 글은 받은 그대로 둔다. 언어가 없으면 snippet.add 처럼 이름의
 * 확장자로 짐작한다. 같은 원본 화면에서 앞서 들인 항목(ctx.imported)은 새로 만들지 않고 바뀐 칸만 snippet.update 로 고친다. 데이터에 없는 칸(언어)은
 * 그대로 둔다. 한도를 넘거나 틀린 항목은 어느 항목인지 붙여 거절하고, 그러면 아무것도 들이지 않는다.
 */
function importData(state: StateSnapshot, input: { data: ExchangeData }, ctx: ImportContext): ImportOk | ProjectFail {
  const d = input.data;
  if (d.shape !== 'list') return fail('INVALID_INPUT', `Code Viewer takes list data, not ${d.shape}`);
  const imported = ctx?.imported ?? {};
  const records = { ...state.records };
  const changes: Change[] = [];
  const ids: Record<string, string> = {};
  const taken = new Set<string>();
  let added = 0;
  let kept = 0;
  let updated = 0;
  for (const x of d.items as SnippetItem[]) {
    const rec = imported[x.id];
    const existing = rec && !taken.has(rec) ? find({ records }, rec) : null;
    let step: { op: string; input: Record<string, unknown> };
    if (existing) {
      taken.add(existing.id);
      kept += 1;
      ids[x.id] = existing.id;
      const c = existing.content as SnippetContent;
      const change: Record<string, unknown> = {};
      if (x.title.trim() !== c.title) change.title = x.title;
      if (x.language !== undefined && (normalizeLanguage(x.language) ?? x.language) !== c.language) change.language = x.language;
      if (x.source !== c.source) change.source = x.source;
      if (!Object.keys(change).length) continue;
      step = { op: 'snippet.update', input: { snippet: existing.id, ...change } };
    } else {
      step = { op: 'snippet.add', input: { title: x.title, ...(x.language !== undefined ? { language: x.language } : {}), source: x.source } };
    }
    const out = planSnippet({ records }, step, { tempNames: [], stepIndex: changes.length });
    if ('error' in out) return { error: out.error, summary: `Item ${x.id}: ${out.summary}` };
    for (const c of out.changes) records[c.id] = { id: c.id, type: c.type, owner: state.records[c.id]?.owner ?? null, content: c.after };
    changes.push(...out.changes);
    if (existing) updated += 1;
    else {
      ids[x.id] = out.changes[0].id;
      added += 1;
    }
  }
  const items = (d.items as SnippetItem[]).length;
  const parts = [`Imported ${items} ${items === 1 ? 'item' : 'items'} into the code list: ${added} new ${added === 1 ? 'snippet' : 'snippets'}`];
  if (kept) parts.push(`${kept} ${kept === 1 ? 'snippet' : 'snippets'} imported before kept (${updated} updated)`);
  return { changes, summary: `${parts.join(', ')}.`, dropped: [], ids };
}

const DATA: DataDeclaration = {
  exports: { shape: 'list', summary: 'The snippets in list order, each with its full source as stored', fields: EXPORT_FIELDS },
  imports: [
    {
      shape: 'list',
      summary: 'Each item becomes a snippet at the end of the list, with its source kept exactly. Items imported before from the same screen are updated instead of added again; a field the data does not carry stays as it is',
      fields: {
        title: { type: 'text', required: true, about: 'One-line snippet name, up to 120 characters' },
        language: {
          type: 'text',
          about: 'Short language name of lowercase letters, digits and + # . _ - (up to 30 characters), such as sql, cpp, python or text. Common names such as mssql, c++ or js are changed. Left out: guessed from the extension at the end of the title (text if none)',
        },
        source: { type: 'text', required: true, about: 'The source text, kept exactly as given, including indentation, spaces and line endings. Up to 200,000 characters and 10,000 lines; split longer source into several items' },
      },
      place: { append: { about: 'At the end of the list' } },
      example: { place: { mode: 'append' } },
    },
  ],
};

const logic: PluginLogic = {
  describe(): Description {
    return {
      id: PACKAGE_ID,
      version: VERSION,
      title: 'Code Viewer',
      markGuide: 'Snippet titles and source are plain text. A core memo can refer to a snippet by its record id.',
      aiGuide:
        'Use one snippet for each stored procedure, file or source excerpt, in any language. Give language as a short name (see snippet.add); a name the screen does not color is shown as plain text, so never refuse a language. Preserve the supplied source exactly. Add code with snippet.add. To change part of the source, use snippet.edit with exact text copied from a read; use snippet.update only to replace a whole field (title, language or all of the source). The snippet.edit response shows the changed places, so you do not need to read the snippet again. Read the list first (it shows how many lines each snippet has), then use a snippet id in read_concept scope to read its full text, or a snippet id with a line range such as code3:120-180 to read only those lines of a long snippet. Source is inert text and is never run. The person can select several line ranges, also in different snippets, and send them with words: read them with read_selection, which shows each selected range with its line numbers (ranges selected but not sent yet show as picked on screen now); with no lines selected it names the snippet the person had open. ' +
        'Moving data to and from other screens: export_data gives a list of snippets with title, language and source exactly as stored, all of them or the snippet ids given in records. With a selection the person sent (scope selection), it gives only the selected lines as one item per range (id such as code3:12-30, title with the line range, source exactly as stored); the ranges may come from several snippets. import_data takes a list whose items have title (required), language and source (required, kept exactly, line endings and spaces included). Give map for a field with another name (such as name to title or text to source). Each item becomes a snippet at the end of the list (append); a missing language is guessed from the title. Importing again from the same screen updates the snippets made before instead of adding new ones.',
      data: DATA,
      operations: [
        {
          op: 'snippet.add',
          input: FIELDS,
          summary: 'Adds a named source snippet.',
          example: [{ op: 'snippet.add', input: { title: 'dbo.usp_demo', language: 'sql', source: 'SELECT 1;' } }],
        },
        { op: 'snippet.update', input: { snippet: 'Existing snippet id.', ...FIELDS }, summary: 'Replaces the supplied fields of a snippet. To change part of the source, use snippet.edit.' },
        {
          op: 'snippet.edit',
          input: {
            snippet: 'Existing snippet id.',
            edits: `List of { find, replace, all? }, up to ${TEXT_EDITS_MAX}. find is exact source text as read_concept shows it, spaces and line breaks included. Without all, find must match one place; all: true changes every place. Edits apply in order. In a snippet whose lines all end in CRLF, a line break in find and replace is read as CRLF.`,
          },
          summary:
            'Changes part of the source without sending all of it. If a find does not match, nothing changes. The result is checked like snippet.update (limits included). The response shows only the changed places, so you do not need to read the snippet again.',
          example: [{ op: 'snippet.edit', input: { snippet: 'code1', edits: [{ find: 'SELECT 1;', replace: 'SELECT 2;' }] } }],
        },
      ],
    };
  },

  initialize: () => [],

  plan: (state: StateSnapshot, step, ctx: CallContext): PlanResult => (step.op === 'snippet.edit' ? planEdit(state, step, ctx) : planSnippet(state, step, ctx)),

  validate(candidate: StateSnapshot, changed: string[]): Violation[] {
    return changed.flatMap((id) => {
      const record = find(candidate, id);
      const issue = record && problem(record.content as Record<string, unknown>);
      return issue ? [{ level: 'error' as const, code: 'invalid_snippet', record: id, message: issue }] : [];
    });
  },

  project(state: StateSnapshot, scope: Scope | null): ProjectResult | ProjectFail {
    const targets = scope?.targets ?? (scope?.target ? [scope.target] : []);
    const picked: ReadTarget[] = [];
    if (targets.length) {
      for (const target of targets) {
        const t = readTarget(state, target);
        if ('error' in t) return t;
        picked.push(t);
      }
    } else {
      for (const record of Object.values(state.records)) if (record.type === 'snippet') picked.push({ record, lines: null });
    }
    picked.sort((a, b) => byNumber(a.record, b.record) || (a.lines?.[0] ?? 0) - (b.lines?.[0] ?? 0));
    const read = picked.map(({ record, lines }) => {
      const c = record.content as SnippetContent;
      const total = lineCount(c.source);
      return { record, c, lines, total, heading: `(${record.id}) ${c.title} [${c.language}], ${lineWord(total)}`, part: lines ? linesOf(c.source, lines) : null };
    });
    const text = read
      .map(({ c, lines, heading, part }) => {
        if (!targets.length) return heading;
        if (!lines) return `${heading}\n--- source ---\n${c.source}\n--- end source ---`;
        return `${heading}\n--- lines ${lines[0]} to ${lines[1]} ---\n${part}\n--- end lines ${lines[0]} to ${lines[1]} ---`;
      })
      .join('\n\n');
    // 화면은 범위 없는 읽기의 json 으로 조각과 글 전체를 그린다. 그래서 범위 없는 json 에는 글이 다 들어 있다(read_concept 의 form json 도 이것이다).
    // 줄 범위로 읽은 조각은 그 줄(part)만 넣는다
    const snippets = read.map(({ record, c, lines, total, part }) =>
      lines ? { id: record.id, title: c.title, language: c.language, lines, totalLines: total, part } : { id: record.id, ...c },
    );
    const ranged = picked.some((t) => t.lines);
    return {
      text: text || 'No code snippets yet. Add a snippet or paste source in the screen.',
      json: { snippets },
      scopeLabel: !targets.length ? 'Read snippet index' : ranged ? `Read ${picked.map((t) => (t.lines ? `lines ${t.lines[0]} to ${t.lines[1]} of ${t.record.id}` : t.record.id)).join(', ')}` : 'Read selected snippets',
      ...(targets.length ? { records: [...new Set(picked.map((t) => t.record.id))] } : {}),
    };
  },

  extractRefs: () => [],
  resolveTarget(state: StateSnapshot, target) {
    const record = find(state, target.id);
    return record ? { found: true, label: (record.content as SnippetContent).title } : { found: false };
  },
  prepareGeneration: () => fail('UNSUPPORTED_CAPABILITY', 'Code Viewer does not generate output.'),
  interpretSelection: () => ({ candidates: [] }),
  describeSelection,
  exportData,
  importData,
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
