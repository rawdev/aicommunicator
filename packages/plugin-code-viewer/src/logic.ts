// Code Viewer 의 논리(docs/ko/plugins/code-viewer.md). QuickJS 안에서 돌아가는 순수 함수들이다.
// 다른 PC 에서 만든 logic.js(aic.code-viewer 0.1.0)를 그대로 옮겨 타입만 붙였다. 동작은 같다.
// 조각(snippet) 하나가 record 하나이고, 내용은 { title, language, source } 이다. 글은 실행하지 않는 글로만 다룬다.
import type { CallContext, Description, PlanResult, PluginLogic, ProjectFail, ProjectResult, StateSnapshot, Violation } from '@aic/plugin-sdk';
import type { Change, RecordValue, Scope } from '@aic/protocol';

const PACKAGE_ID = 'aic.code-viewer';
const VERSION = '0.2.2';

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

const fail = (error: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'UNSUPPORTED_CAPABILITY', summary: string) => ({ error, summary });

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

const logic: PluginLogic = {
  describe(): Description {
    return {
      id: PACKAGE_ID,
      version: VERSION,
      title: 'Code Viewer',
      markGuide: 'Snippet titles and source are plain text. A core memo can refer to a snippet by its record id.',
      aiGuide:
        'Use one snippet for each stored procedure, file or source excerpt, in any language. Give language as a short name (see snippet.add); a name the screen does not color is shown as plain text, so never refuse a language. Preserve the supplied source exactly. Add code with snippet.add and replace only requested fields with snippet.update. Read the list first, then use a snippet id in read_concept scope to read its full text. Source is inert text and is never run.',
      operations: [
        {
          op: 'snippet.add',
          input: FIELDS,
          summary: 'Adds a named source snippet.',
          example: [{ op: 'snippet.add', input: { title: 'dbo.usp_demo', language: 'sql', source: 'SELECT 1;' } }],
        },
        { op: 'snippet.update', input: { snippet: 'Existing snippet id.', ...FIELDS }, summary: 'Changes supplied fields of a snippet.' },
      ],
    };
  },

  initialize: () => [],

  plan(state: StateSnapshot, step, ctx: CallContext): PlanResult {
    const input = step.input ?? {};
    const update = step.op === 'snippet.update';
    if (!update && step.op !== 'snippet.add') return fail('INVALID_INPUT', 'Use snippet.add or snippet.update.');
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
  },

  validate(candidate: StateSnapshot, changed: string[]): Violation[] {
    return changed.flatMap((id) => {
      const record = find(candidate, id);
      const issue = record && problem(record.content as Record<string, unknown>);
      return issue ? [{ level: 'error' as const, code: 'invalid_snippet', record: id, message: issue }] : [];
    });
  },

  project(state: StateSnapshot, scope: Scope | null): ProjectResult | ProjectFail {
    const targets = scope?.targets ?? (scope?.target ? [scope.target] : []);
    const found = targets.length ? targets.map((id) => find(state, id)) : Object.values(state.records).filter((r) => r.type === 'snippet');
    if (found.includes(null)) return fail('TARGET_NOT_FOUND', 'Choose a snippet from the code list.');
    const records = (found as RecordValue[]).sort(byNumber);
    const snippets = records.map((record) => ({ id: record.id, ...(record.content as SnippetContent) }));
    const text = snippets
      .map((item) => {
        const heading = `(${item.id}) ${item.title} [${item.language}]`;
        return targets.length ? `${heading}\n--- source ---\n${item.source}\n--- end source ---` : heading;
      })
      .join('\n\n');
    return {
      text: text || 'No code snippets yet. Add a snippet or paste source in the screen.',
      json: { snippets },
      scopeLabel: targets.length ? 'Read selected snippets' : 'Read snippet index',
      ...(targets.length ? { records: snippets.map((item) => item.id) } : {}),
    };
  },

  extractRefs: () => [],
  resolveTarget(state: StateSnapshot, target) {
    const record = find(state, target.id);
    return record ? { found: true, label: (record.content as SnippetContent).title } : { found: false };
  },
  prepareGeneration: () => fail('UNSUPPORTED_CAPABILITY', 'Code Viewer does not generate output.'),
  interpretSelection: () => ({ candidates: [] }),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
