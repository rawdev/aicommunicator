// 플러그인 설명서와 예제 파일(037 5절). 예제는 실제 작업의 history 를 `aic export-sample` 로 내보낸 `aic-sample/1` 파일이다.
// 코어, aic 명령, 등록 사이트가 같은 검사와 같은 읽기 글을 쓰도록 여기 둔다. 플러그인 논리를 부르지 않고 파일의 글만 본다.
import { isPluginId } from './manifest.ts';
import { isVersion } from './version.ts';

export const SAMPLE_FORMAT = 'aic-sample/1';
/** 설명서 글의 한도(글자, 037 7절 4번). */
export const MANUAL_MAX_CHARS = 50_000;
/** 예제 파일 하나의 한도(글자, 037 7절 4번). */
export const SAMPLE_MAX_CHARS = 200_000;

/**
 * 예제를 쓴 참여자. 실제 이름 대신 "Person", "AI" 이고, 같은 종류가 여럿이면 "Person 2" 처럼 번호를 붙인다. 참여자가 없는 revision 은 "Core" 다.
 * 새로 내보내는 파일은 영어로 쓰고, 옛 파일의 "사람", "코어" 도 읽는다(999 4.2절, rawdev 2026-11-30).
 */
export const SAMPLE_WHO = /^(Person|AI|Core|사람|코어)( [2-9]| [1-9]\d)?$/;

/** 예제가 쓴 플러그인 하나. version 은 그 작업에 적힌 가장 높은 버전이다. */
export interface SamplePlugin {
  package: string;
  version: string;
  title?: string;
}

/** 예제 작업의 인스턴스 하나. 외부 연결 인스턴스는 package 가 aic.link 이고 연결 이름만 적는다. 연결 정의와 인증 값은 넣지 않는다. */
export interface SampleInstance {
  id: string;
  package: string;
  title?: string;
  connection?: string;
}

/** 원인에 남은 사람의 말. 화면에서 사람이 쓴 것(screen)과 AI 가 옮겨 적은 것(relayed_by_ai)이 있다. */
export interface SampleWords {
  text: string;
  source: 'screen' | 'relayed_by_ai';
}

/** 원인이 된 선택. 결과물에서 고른 것(artifact)과 개념 화면에서 가리킨 것(concept)이다. */
export interface SampleSelection {
  kind: 'artifact' | 'concept';
  said?: string;
  /** 결과물에서 고른 글. */
  text?: string;
  artifact?: string;
  instance?: string;
  role?: 'change' | 'reference';
  records?: string[];
}

/** revision 의 원인(037 5.2절). 사람의 말, 선택, 옮기기와 인스턴스의 일이다. */
export interface SampleCause {
  humanWords?: SampleWords[];
  selection?: SampleSelection;
  /** 부딪힘이나 되돌리기에 사람이 답한 말. */
  choice?: SampleWords;
  switch?: { from: string; to: string; mode: string };
  artifact?: { id: string; keys: string[] };
  reports?: string[];
  /** 인스턴스 더하기, 이름 바꾸기, 연결 설정 고르기(값은 넣지 않는다), 버전 올리기. */
  instance?: { action: 'add' | 'rename' | 'option' | 'upgrade'; instance?: string; package?: string; title?: string; connection?: string; field?: string; from?: string; to?: string };
  restore?: { to: string; records: string[] | null };
  resolves?: { conflicts: string[]; take?: 'mine' | 'theirs' };
}

export interface SampleOperation {
  op: string;
  as?: string;
  input?: Record<string, unknown>;
}

export interface SampleChange {
  record: string;
  type: string;
  owner: string | null;
  before: unknown;
  after: unknown;
}

export interface SampleRevision {
  revision: string;
  who: string;
  kind: string;
  cause?: SampleCause;
  summary: string;
  operations?: SampleOperation[];
  changes: SampleChange[];
}

/** 외부 연결의 실행 기록 요약. 보낸 꾸러미, 제조사의 요청과 응답, 외부 id 와 주소는 넣지 않는다(037 5.2절). */
export interface SampleTransmission {
  instance: string;
  kind: 'send' | 'update';
  status: string;
  label?: string;
}

/**
 * 생성으로 만든 결과물 하나(037 8절, process-log 세션 요청 2026-11-18). 생성은 revision 이 아니라 revisions 에 나오지 않으므로 따로 둔다.
 * 결과물 본문과 재료 글은 넣지 않고, 어느 상태(after)에서 어느 범위와 구간으로 만들었는지만 적는다.
 */
export interface SampleGeneration {
  artifact: string;
  who: string;
  medium: string;
  /** 생성의 출발점인 개념 인스턴스. */
  instance?: string;
  /** 만든 범위의 id. 없으면 전체다. */
  scope?: string[];
  /** 결과물의 구간 이름(차례대로). */
  sections: string[];
  /** 본문이 오지 않은 구간 이름. */
  missing?: string[];
  /** 이 revision 까지의 상태로 만들었다(만든 참여자의 끝). */
  after: string;
}

export interface SampleFile {
  format: typeof SAMPLE_FORMAT;
  /** 내보낸 작업의 이름. */
  title: string;
  plugins: SamplePlugin[];
  instances: SampleInstance[];
  revisions: SampleRevision[];
  generations?: SampleGeneration[];
  transmissions?: SampleTransmission[];
}

/** 글자 수(코드 포인트). manifest 의 길이 한도와 같은 방법으로 잰다. */
export function charCount(s: string): number {
  let n = 0;
  for (const _ of s) n += 1;
  return n;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const extraKeys = (o: Record<string, unknown>, known: readonly string[]) => Object.keys(o).filter((k) => !known.includes(k));

const CAUSE_KEYS = ['humanWords', 'selection', 'choice', 'switch', 'artifact', 'reports', 'instance', 'restore', 'resolves'] as const;
const REVISION_KEYS = ['revision', 'who', 'kind', 'cause', 'summary', 'operations', 'changes'] as const;
const TOP_KEYS = ['format', 'title', 'plugins', 'instances', 'revisions', 'generations', 'transmissions'] as const;

function wordsProblem(where: string, w: unknown): string | null {
  if (!isObject(w) || !isText(w.text) || (w.source !== 'screen' && w.source !== 'relayed_by_ai')) return `${where} must be { text, source: "screen" | "relayed_by_ai" }`;
  const extra = extraKeys(w, ['text', 'source']);
  return extra.length ? `${where} has unknown fields: ${extra.join(', ')}` : null;
}

function causeProblem(where: string, c: unknown): string | null {
  if (!isObject(c)) return `${where} must be an object`;
  const extra = extraKeys(c, CAUSE_KEYS);
  if (extra.length) return `${where} has unknown fields: ${extra.join(', ')}. A sample must be a file exported with aic export-sample`;
  if (c.humanWords !== undefined) {
    if (!Array.isArray(c.humanWords)) return `${where}.humanWords must be a list`;
    for (const [i, w] of c.humanWords.entries()) {
      const p = wordsProblem(`${where}.humanWords[${i}]`, w);
      if (p) return p;
    }
  }
  if (c.choice !== undefined) {
    const p = wordsProblem(`${where}.choice`, c.choice);
    if (p) return p;
  }
  if (c.selection !== undefined && (!isObject(c.selection) || (c.selection.kind !== 'artifact' && c.selection.kind !== 'concept'))) {
    return `${where}.selection must be an object whose kind is artifact or concept`;
  }
  if (c.switch !== undefined && (!isObject(c.switch) || !isText(c.switch.from) || !isText(c.switch.to))) return `${where}.switch must be { from, to, mode }`;
  return null;
}

/**
 * 예제 파일(aic-sample/1)의 검사. 문제의 설명이고 없으면 null 이다. 맨 위 층과 revision 과 원인에 모르는 칸이 있으면 거절한다.
 * 예제는 실제 작업을 내보낸 것이어야 하고(037 7절 2번), 내보낼 때 지운 것(참여자 이름, 도구, 시각, 연결 정의)이 다시 들어가지
 * 않게 하려는 것이다. 참여자는 "Person", "AI", "Core" 로만 적는다(옛 파일의 "사람", "코어" 도 받는다).
 */
export function checkSample(value: unknown): string | null {
  if (!isObject(value)) return 'The sample file must be a JSON object';
  if (value.format !== SAMPLE_FORMAT) return `The format of the sample file must be "${SAMPLE_FORMAT}". Use a file exported with aic export-sample`;
  const extra = extraKeys(value, TOP_KEYS);
  if (extra.length) return `The sample file has unknown fields: ${extra.join(', ')}`;
  if (!isText(value.title) || value.title.trim() === '' || charCount(value.title) > 200) return 'The title of the sample file must be non-empty text of up to 200 characters';
  if (!Array.isArray(value.plugins) || value.plugins.length === 0 || value.plugins.length > 20) return 'The plugins of the sample file must be a list of 1 to 20 plugins';
  const seen = new Set<string>();
  for (const [i, p] of value.plugins.entries()) {
    if (!isObject(p) || !isPluginId(p.package) || !isVersion(p.version) || (p.title !== undefined && !isText(p.title))) return `plugins[${i}] of the sample file must be { package, version, title? }, where package is a plugin id and version is semver`;
    if (seen.has(p.package)) return `${p.package} appears twice in the plugins of the sample file`;
    seen.add(p.package);
  }
  if (!Array.isArray(value.instances)) return 'The instances of the sample file must be a list';
  for (const [i, s] of value.instances.entries()) {
    if (!isObject(s) || !isText(s.id) || !isText(s.package)) return `instances[${i}] of the sample file must be { id, package, title?, connection? }`;
    const more = extraKeys(s, ['id', 'package', 'title', 'connection']);
    if (more.length) return `instances[${i}] of the sample file has unknown fields: ${more.join(', ')}`;
  }
  if (!Array.isArray(value.revisions) || value.revisions.length === 0) return 'The revisions of the sample file must be a list of one or more revisions';
  for (const [i, r] of value.revisions.entries()) {
    const where = `revisions[${i}]`;
    if (!isObject(r)) return `${where} of the sample file must be an object`;
    const more = extraKeys(r, REVISION_KEYS);
    if (more.length) return `${where} of the sample file has unknown fields: ${more.join(', ')}`;
    if (!isText(r.revision) || !isText(r.kind) || !isText(r.summary)) return `${where} of the sample file must have revision, kind, and summary text`;
    if (!isText(r.who) || !SAMPLE_WHO.test(r.who)) return `${where}.who of the sample file must be one of "Person", "AI", "Core", with a number such as "Person 2" when there are several of the same kind. Do not put real participant names`;
    if (r.cause !== undefined) {
      const p = causeProblem(`${where}.cause of the sample file`, r.cause);
      if (p) return p;
    }
    if (r.operations !== undefined && (!Array.isArray(r.operations) || r.operations.some((o) => !isObject(o) || !isText(o.op)))) return `${where}.operations of the sample file must be a list of { op, as?, input? }`;
    if (!Array.isArray(r.changes) || r.changes.some((c) => !isObject(c) || !isText(c.record) || !isText(c.type))) return `${where}.changes of the sample file must be a list of { record, type, owner, before, after }`;
  }
  if (value.generations !== undefined) {
    if (!Array.isArray(value.generations)) return 'The generations of the sample file must be a list';
    const texts = (v: unknown) => Array.isArray(v) && v.every(isText);
    for (const [i, g] of value.generations.entries()) {
      const where = `generations[${i}] of the sample file`;
      if (!isObject(g) || !isText(g.artifact) || !isText(g.who) || !isText(g.medium) || !isText(g.after) || !texts(g.sections)) return `${where} must be { artifact, who, medium, instance?, scope?, sections, missing?, after }`;
      if (!SAMPLE_WHO.test(g.who)) return `${where}.who must be one of "Person", "AI", "Core", with a number when there are several of the same kind`;
      if ((g.instance !== undefined && !isText(g.instance)) || (g.scope !== undefined && !texts(g.scope)) || (g.missing !== undefined && !texts(g.missing))) return `instance, scope, or missing of ${where} has the wrong shape`;
      const more = extraKeys(g, ['artifact', 'who', 'medium', 'instance', 'scope', 'sections', 'missing', 'after']);
      if (more.length) return `${where} has unknown fields: ${more.join(', ')}. Do not include artifact bodies or source text`;
    }
  }
  if (value.transmissions !== undefined) {
    if (!Array.isArray(value.transmissions)) return 'The transmissions of the sample file must be a list';
    for (const [i, t] of value.transmissions.entries()) {
      if (!isObject(t) || !isText(t.instance) || (t.kind !== 'send' && t.kind !== 'update') || !isText(t.status)) return `transmissions[${i}] of the sample file must be { instance, kind, status, label? }`;
      const more = extraKeys(t, ['instance', 'kind', 'status', 'label']);
      if (more.length) return `transmissions[${i}] of the sample file has unknown fields: ${more.join(', ')}. Run records hold only a summary`;
    }
  }
  return null;
}

/** 예제 파일의 글(바이트)을 풀고 검사한다. 맞으면 { ok: true, sample }, 틀리면 까닭이다. 글자 한도도 본다. */
export function parseSample(data: Uint8Array | string): { ok: true; sample: SampleFile } | { ok: false; problem: string } {
  let text: string;
  try {
    text = typeof data === 'string' ? data : new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return { ok: false, problem: 'The sample file is not UTF-8 text' };
  }
  const n = charCount(text);
  if (n > SAMPLE_MAX_CHARS) return { ok: false, problem: `The sample file is over ${SAMPLE_MAX_CHARS.toLocaleString('en-US')} characters (${n.toLocaleString('en-US')} characters)` };
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^﻿/, ''));
  } catch (e) {
    return { ok: false, problem: `The sample file is not JSON (${(e as Error).message})` };
  }
  const problem = checkSample(value);
  return problem ? { ok: false, problem } : { ok: true, sample: value as SampleFile };
}

/** 설명서 글(바이트)을 푼다. 한도를 넘거나 UTF-8 이 아니면 까닭이다. */
export function parseManual(data: Uint8Array | string): { ok: true; text: string } | { ok: false; problem: string } {
  let text: string;
  try {
    text = typeof data === 'string' ? data : new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return { ok: false, problem: 'The manual is not UTF-8 text' };
  }
  text = text.replace(/^﻿/, '');
  const n = charCount(text);
  if (n > MANUAL_MAX_CHARS) return { ok: false, problem: `The manual is over ${MANUAL_MAX_CHARS.toLocaleString('en-US')} characters (${n.toLocaleString('en-US')} characters)` };
  return { ok: true, text };
}

/** 이 컴퓨터에 설치된 플러그인의 버전. 없으면 null. */
export type InstalledVersion = (pkg: string) => string | null;

/** 쓴 플러그인 하나의 글. 설치되지 않았거나 낮은 버전이면 괄호로 붙인다. */
function pluginWord(p: SamplePlugin, installed?: InstalledVersion): string {
  const base = `${p.package} ${p.version}`;
  if (!installed) return base;
  const have = installed(p.package);
  if (have === null) return `${base} (not installed)`;
  return have === p.version ? base : `${base} (${have} on this computer)`;
}

/** 예제가 쓴 플러그인 가운데 이 컴퓨터에 설치되지 않은 것(037 5.2절). */
export function missingPlugins(sample: Pick<SampleFile, 'plugins'>, installed: InstalledVersion): string[] {
  return sample.plugins.filter((p) => installed(p.package) === null).map((p) => p.package);
}

/** "쓰는 플러그인" 한 줄과, 설치되지 않은 것이 있으면 "이 예제는 X 도 씁니다(설치되지 않음)." 한 줄. */
export function samplePluginLines(sample: Pick<SampleFile, 'plugins'>, installed?: InstalledVersion, self?: string): string[] {
  const lines = [`Plugins used: ${sample.plugins.map((p) => pluginWord(p, installed)).join(', ')}`];
  if (installed) {
    const missing = missingPlugins(sample, installed).filter((p) => p !== self);
    if (missing.length) lines.push(`This sample also uses ${missing.join(', ')} (not installed).`);
  }
  return lines;
}

/** 화면 변화 줄에 적는 변경 수. 나머지는 수만 적는다. */
const CHANGES_SHOWN = 12;
/** 읽기 글의 요약 한 줄의 한도(글자). 전체는 파일의 summary 에 있다. */
const SUMMARY_SHOWN = 500;

function clip(s: string, max: number): string {
  const all = [...s];
  return all.length <= max ? s : `${all.slice(0, max).join('')} ...`;
}

const indentLines = (s: string, pad: string) => s.replace(/\r?\n/g, `\n${pad}`);

/** 파일의 참여자 표기("Person", "AI", "Core" 와 번호)를 읽기 글의 이름으로. 옛 파일의 "사람", "코어" 는 영어 이름으로 옮긴다. */
function whoWord(who: string): string {
  return who.replace(/^사람/, 'Person').replace(/^코어/, 'Core');
}

/** 그 표기가 사람인가. 옛 파일의 "사람" 도 사람이다. */
const isPersonWho = (who: string) => /^(Person|사람)/.test(who);

function changeWord(c: SampleChange): string {
  const action = c.before === null || c.before === undefined ? 'added' : c.after === null || c.after === undefined ? 'removed' : 'changed';
  return `${c.record} ${c.type} ${action}`;
}

/** 사람의 말과 선택을 "사람: ..." 줄로. 말한 사람은 revision 을 만든 참여자가 아니라 사람이다. */
function causeLines(c: SampleCause | undefined, who: string): string[] {
  if (!c) return [];
  const person = isPersonWho(who) ? whoWord(who) : 'Person';
  const out: string[] = [];
  for (const w of c.humanWords ?? []) out.push(`${person}${w.source === 'relayed_by_ai' ? ' (relayed by the AI)' : ''}: "${w.text}"`);
  const s = c.selection;
  if (s) {
    const said = s.said ? `: "${s.said}"` : '';
    if (s.kind === 'artifact') out.push(`${person}: picked "${clip(s.text ?? '', 200)}" in artifact${s.artifact ? ` ${s.artifact}` : ''}${said}`);
    else out.push(`${person}: pointed at ${s.records?.length ? s.records.join(', ') : 'one place'} on screen${s.instance ? ` ${s.instance}` : ''}${s.role === 'reference' ? ' as a reference' : ''}${said}`);
  }
  if (c.choice) out.push(`${person} (answer): "${c.choice.text}"`);
  return out;
}

/** 생성 한 줄. 본문은 예제에 없으므로 범위와 구간 이름만 적는다. */
function generationLine(g: SampleGeneration, withBasis: boolean): string {
  const scope = g.scope?.length ? `scope ${g.scope.join(', ')}` : 'whole scope';
  const sections = g.sections.length ? `sections ${clip(g.sections.join(', '), 300)}` : 'no sections';
  const missing = g.missing?.length ? `, sections without a body ${g.missing.join(', ')}` : '';
  return `${whoWord(g.who)}: made artifact ${g.artifact} (${g.medium}) ${withBasis ? `from the state up to ${g.after}` : 'from this state'} (${g.instance ? `screen ${g.instance}, ` : ''}${scope}, ${sections}${missing})`;
}

/**
 * 예제를 읽기 좋은 글로 옮긴다(037 5.3절). revision 마다 "사람: (말)", "AI: (한 일의 요약)", "화면 변화" 를 차례로 적는다. 조작
 * 원문과 변경의 내용은 넣지 않는다. 그것은 파일 자체(form: json)에 있다. installed 를 주면 설치되지 않은 플러그인을 알린다.
 */
export function sampleNarrative(sample: SampleFile, opts: { installed?: InstalledVersion; self?: string } = {}): string {
  const lines: string[] = [`Sample work: ${sample.title}`, ...samplePluginLines(sample, opts.installed, opts.self)];
  if (sample.instances.length) {
    const screens = sample.instances.map((i) => `${i.id} ${i.title ?? i.package}(${i.connection !== undefined ? `external connection ${i.connection}` : i.package})`);
    lines.push(`Screens: ${screens.join(', ')}`);
  }
  lines.push('');
  // 생성은 revision 이 아니므로 그 상태(after)의 revision 아래에 적는다. 그 revision 이 예제에 없으면 끝에 모은다.
  const known = new Set(sample.revisions.map((r) => r.revision));
  const made = new Map<string, SampleGeneration[]>();
  for (const g of sample.generations ?? []) made.set(known.has(g.after) ? g.after : '', [...(made.get(known.has(g.after) ? g.after : '') ?? []), g]);
  sample.revisions.forEach((r, i) => {
    const head = `${i + 1}. (${r.revision}) `;
    const pad = ' '.repeat(head.length);
    const body = [...causeLines(r.cause, r.who), `${whoWord(r.who)}: ${indentLines(clip(r.summary, SUMMARY_SHOWN), pad)}`];
    if (r.changes.length) {
      const shown = r.changes.slice(0, CHANGES_SHOWN).map(changeWord);
      body.push(`Screen changes: ${shown.join(', ')}${r.changes.length > shown.length ? ` and ${r.changes.length - shown.length} more` : ''}`);
    }
    for (const g of made.get(r.revision) ?? []) body.push(generationLine(g, false));
    lines.push(`${head}${body[0]}`, ...body.slice(1).map((b) => `${pad}${b}`));
  });
  const loose = made.get('') ?? [];
  if (loose.length) {
    lines.push('', 'Artifacts made');
    for (const g of loose) lines.push(`- ${generationLine(g, true)}`);
  }
  if (sample.transmissions?.length) {
    lines.push('', 'External connection runs (summary)');
    for (const t of sample.transmissions) lines.push(`- ${t.instance} ${t.kind === 'send' ? 'send' : 'update'} ${t.status}${t.label ? `(${t.label})` : ''}`);
  }
  return lines.join('\n');
}
