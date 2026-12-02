// 2단계 설명서와 예제(037 5절). AI 의 read_plugin_manual 과 호스트 화면의 [설명서] 가 같은 읽기를 쓰고, aic export-sample 이 실제 작업의
// history 를 예제 파일(aic-sample/1)로 내보낸다. 코어는 플러그인 논리를 부르지 않고 패키지 폴더의 파일만 읽는다.
import type { Cause } from '@aic/protocol';
import {
  compareVersions,
  missingPlugins,
  sampleNarrative,
  samplePluginLines,
  type SampleCause,
  type SampleChange,
  type SampleFile,
  type SampleInstance,
  type SamplePlugin,
  type SampleRevision,
  type SampleSelection,
  type SampleTransmission,
  type SampleGeneration,
  type SampleWords,
} from '../../../manifest/src/index.ts';
import { AicError, type Engine, type RequestContext } from '../engine/engine.ts';
import type { LoadedPlugin } from '../runner/runner.ts';
import { COMMON, type DocTx, type RevisionRow } from '../store/store.ts';
import { LINK_PACKAGE, type InstanceContent } from '../switch/editing.ts';
import { readManualFile, readSampleFile } from './files.ts';
import { isUploaded, UPLOADER_NOTE, uploaderLine, uploaderText } from './uploader.ts';
import { counted } from '../plural.ts';

/** 예제 목록의 항목. 파일을 읽지 못하면 problem 이 붙는다. */
export interface ManualSampleInfo {
  id: string;
  title: string;
  about: string;
  plugins?: SamplePlugin[];
  /** 이 예제가 쓰는데 이 컴퓨터에 설치되지 않은 플러그인. */
  missing?: string[];
  problem?: string;
}

export interface ManualRead {
  package: string;
  title: string;
  version: string;
  /** 설명서 글(Markdown). 없으면 null 이다. */
  manual: string | null;
  /** 설명서를 manifest 에 적었는데 읽지 못한 까닭. */
  problem?: string;
  samples: ManualSampleInfo[];
}

export interface SampleRead {
  package: string;
  title: string;
  version: string;
  sample: { id: string; title: string; about: string };
  missing: string[];
  /** 읽기 좋은 글(037 5.3절). 조작 원문과 변경 내용은 없다. */
  text: string;
  data: SampleFile;
}

/** 읽기. 플러그인을 고르는 것과 파일을 읽는 것만 한다. */
export class Manuals {
  constructor(private readonly engine: Engine) {}

  /** 이 컴퓨터에 설치된 그 패키지의 버전. 외부 연결은 코어에 들어 있다. */
  readonly installed = (pkg: string): string | null => (pkg === LINK_PACKAGE ? this.engine.linkPackage.version : (this.engine.loadedPlugin(pkg)?.manifest.version ?? null));

  private plugin(pkg: string): LoadedPlugin {
    const p = this.engine.loadedPlugin(pkg);
    if (!p) {
      const have = this.engine.availablePlugins().map((a) => a.package);
      throw new AicError('TARGET_NOT_FOUND', `Plugin ${pkg} is not in the core on this computer. Available plugins: ${have.join(', ') || 'none'}. Read them with list_plugins`);
    }
    // 알림으로 막은 플러그인(036 18절)의 설명서와 예제는 내주지 않는다. 사이트가 위험하다고 본 플러그인을 올린 사람의 글이다
    this.engine.checkNotBlocked(p);
    return p;
  }

  /** 설명서 글과 예제 목록(037 5.3절). 예제마다 쓰는 플러그인과 이 컴퓨터에 없는 것을 함께 적는다. */
  manual(pkg: string): ManualRead {
    const p = this.plugin(pkg);
    const m = p.manifest;
    const read = readManualFile(p);
    const samples = (m.samples ?? []).map((s): ManualSampleInfo => {
      const r = readSampleFile(p, s);
      const base = { id: s.id, title: s.title, about: s.about };
      if ('problem' in r) return { ...base, problem: r.problem };
      return { ...base, plugins: r.sample.plugins, missing: missingPlugins(r.sample, this.installed) };
    });
    return { package: m.id, title: m.title ?? m.id, version: m.version, manual: read.text, ...(read.problem ? { problem: read.problem } : {}), samples };
  }

  /** 예제 하나. 없는 id 면 TARGET_NOT_FOUND, 파일을 읽지 못하면 INVALID_STATE 다. */
  sample(pkg: string, id: string): SampleRead {
    const p = this.plugin(pkg);
    const m = p.manifest;
    const s = (m.samples ?? []).find((x) => x.id === id);
    if (!s) throw new AicError('TARGET_NOT_FOUND', `${pkg} has no sample ${id}. Available samples: ${(m.samples ?? []).map((x) => x.id).join(', ') || 'none'}`);
    const r = readSampleFile(p, s);
    if ('problem' in r) throw new AicError('INVALID_STATE', r.problem);
    return {
      package: m.id,
      title: m.title ?? m.id,
      version: m.version,
      sample: { id: s.id, title: s.title, about: s.about },
      missing: missingPlugins(r.sample, this.installed),
      text: sampleNarrative(r.sample, { installed: this.installed, self: m.id }),
      data: r.sample,
    };
  }

  /** 사람이 설치한 플러그인인가(036 15절). 그 글은 AI 에게 줄 때 올린 사람의 글이라고 밝히고 감싼다. */
  uploaded(pkg: string): boolean {
    return isUploaded(this.engine.loadedPlugin(pkg));
  }

  /**
   * AI 에게 주는 설명서 글(read_plugin_manual, sample 없음). 사람이 설치한 플러그인이면 설명서와 예제의 이름, 소개를 감싸고 이름은
   * 머리 줄에 싣지 않는다(036 15절). 예제가 쓰는 플러그인 줄은 코어가 패키지 id 와 버전으로 만든 글이다.
   */
  manualText(pkg: string): string {
    const r = this.manual(pkg);
    const up = this.uploaded(pkg);
    const lines = up ? [`Manual of ${r.package} ${r.version}`, UPLOADER_NOTE, ''] : [`Manual of ${r.package} ${r.title} ${r.version} (written by the plugin maker)`, ''];
    if (r.manual !== null) lines.push(up ? uploaderText(r.manual) : r.manual.trimEnd());
    else if (r.problem) lines.push(`Could not read the manual: ${r.problem}`);
    else lines.push('This plugin has no manual. Read how to use its screen from guides in describe_document, in a work that has an instance of this plugin.');
    lines.push('');
    if (r.samples.length === 0) lines.push('Samples: none');
    else {
      lines.push(`${counted(r.samples.length, 'sample')}. Read one by putting its sample id in sample of read_plugin_manual.`);
      for (const s of r.samples) {
        lines.push(up ? `- ${s.id}: ${uploaderLine(`${s.title}. ${s.about}`)}` : `- ${s.id}: ${s.title}. ${s.about}`);
        if (s.problem) lines.push(`  could not read: ${s.problem}`);
        else for (const l of samplePluginLines({ plugins: s.plugins! }, this.installed, r.package)) lines.push(`  ${l}`);
      }
    }
    return lines.join('\n');
  }

  /** AI 에게 주는 예제 글(read_plugin_manual, sample 있음, form 이 text). */
  sampleText(pkg: string, id: string): string {
    const r = this.sample(pkg, id);
    // 예제의 이름, 소개, 사람의 말과 요약은 모두 올린 사람이 쓴 것이다
    if (this.uploaded(pkg)) {
      return [`Sample ${r.sample.id} of ${r.package}`, UPLOADER_NOTE, '', uploaderText([r.sample.title, r.sample.about, '', r.text].join('\n')), '', 'Read the raw operations and change contents with form: "json".'].join('\n');
    }
    return [`Sample ${r.sample.id} of ${r.package}: ${r.sample.title}`, r.sample.about, '', r.text, '', 'Read the raw operations and change contents with form: "json".'].join('\n');
  }
}

// ---- 내보내기(037 5.2절) ----

/** 사람이 고른 연결 설정의 값 대신 넣는 글. 연결 설정은 그 컴퓨터의 것이라 예제에 넣지 않는다. */
const CHOSEN_HIDDEN = '(value chosen by the person)';
/** 내보내는 revision 의 종류. 합치기는 원래 변경과 겹치므로 뺀다(032 3.6절). 참여자의 revision(조작, 되돌리기)은 모두 넣는다. */
const COMMON_KINDS: ReadonlySet<RevisionRow['kind']> = new Set(['init', 'instance', 'correction', 'switch']);

/** 외부 연결 인스턴스의 record 에서 사람이 고른 연결 설정 값을 감춘다. 칸 이름은 남긴다. */
function hideChosen(content: unknown): unknown {
  const c = content as InstanceContent | null;
  if (!c || typeof c !== 'object' || c.package !== LINK_PACKAGE || !c.chosen) return content;
  return { ...c, chosen: Object.fromEntries(Object.keys(c.chosen).map((k) => [k, CHOSEN_HIDDEN])) };
}

const words = (w: { text: string; source: SampleWords['source'] }): SampleWords => ({ text: w.text, source: w.source });

async function selectionOf(tx: DocTx, id: string | undefined): Promise<SampleSelection | undefined> {
  if (!id) return undefined;
  const s = await tx.selection(id);
  if (s) return { kind: 'artifact', artifact: s.artifact, text: s.text, ...(s.words ? { said: s.words } : {}), records: s.targets };
  const c = await tx.conceptSelection(id);
  if (c) return { kind: 'concept', instance: c.instance, role: c.role, ...(c.said ? { said: c.said } : {}), records: c.records };
  return undefined;
}

/** revision 종류마다 저장한 원인의 칸(engine.ts, links.ts, switch.ts 가 적는 것). */
interface StoredCause extends Omit<Cause, 'ops'> {
  ops?: SampleRevision['operations'];
  addInstance?: { instance: string; package: string; title: string | null; connection?: string };
  renameInstance?: { instance: string; title: string };
  chooseOption?: { instance: string; field: string };
  upgrade?: { package: string; from: string; to: string };
  restoreTo?: string;
  records?: string[] | null;
  resolves?: string[];
  take?: 'mine' | 'theirs';
  // switch revision 의 원인(SwitchCause)
  from?: string;
  to?: string;
  mode?: string;
}

/** 저장한 원인을 예제의 원인으로 옮긴다. 시각, 요청 id, 도구, 연결 설정의 값은 넣지 않는다. */
async function causeOf(tx: DocTx, r: RevisionRow): Promise<SampleCause | undefined> {
  const c = (r.cause ?? {}) as StoredCause;
  const out: SampleCause = {};
  if (Array.isArray(c.humanWords) && c.humanWords.length) out.humanWords = c.humanWords.map(words);
  const selection = await selectionOf(tx, typeof c.selection === 'string' ? c.selection : undefined);
  if (selection) out.selection = selection;
  if (c.choice) out.choice = words(c.choice);
  if (r.kind === 'switch') out.switch = { from: c.from ?? '', to: c.to ?? '', mode: c.mode ?? '' };
  if (c.artifact) out.artifact = { id: c.artifact.id, keys: [...c.artifact.keys] };
  if (Array.isArray(c.reports) && c.reports.length) out.reports = [...c.reports];
  if (c.addInstance) {
    const a = c.addInstance;
    out.instance = { action: 'add', instance: a.instance, package: a.package, ...(a.title ? { title: a.title } : {}), ...(a.connection ? { connection: a.connection } : {}) };
  }
  if (c.renameInstance) out.instance = { action: 'rename', instance: c.renameInstance.instance, title: c.renameInstance.title };
  if (c.chooseOption) out.instance = { action: 'option', instance: c.chooseOption.instance, field: c.chooseOption.field };
  if (c.upgrade) out.instance = { action: 'upgrade', package: c.upgrade.package, from: c.upgrade.from, to: c.upgrade.to };
  if (c.restoreTo) out.restore = { to: c.restoreTo, records: c.records ?? null };
  if (Array.isArray(c.resolves)) out.resolves = { conflicts: [...c.resolves], ...(c.take ? { take: c.take } : {}) };
  return Object.keys(out).length ? out : undefined;
}

/**
 * 작업의 history 를 예제 파일로 내보낸다(037 5.2절, aic export-sample). 참여자의 실제 이름은 "Person", "AI" 로 바꾸고(같은 종류가
 * 여럿이면 처음 나온 차례로 "Person 2", 참여자가 없는 revision 은 "Core"), 외부 연결은 연결 이름만 넣는다. 연결 정의, 인증 값, 비밀값, 외부 설명, 보낸 꾸러미, 제조사의
 * 응답은 넣지 않고, 실행 기록은 종류와 상태만 남긴다. 사람이 고른 연결 설정의 값도 감춘다. 시각, 요청 id, 도구 이름은 넣지 않는다.
 * 그 작업의 참여자만 내보낼 수 있다.
 */
export async function exportSample(engine: Engine, ctx: RequestContext): Promise<SampleFile> {
  return engine.storage.transaction(ctx.documentId, async (tx) => {
    if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
    if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
    const doc = await tx.document();
    const kinds = new Map((await tx.participants()).map((p) => [p.id, p.kind]));
    const labels = new Map<string, string>();
    const counts = { human: 0, ai: 0 };
    const who = (id: string | null): string => {
      if (!id) return 'Core';
      const known = labels.get(id);
      if (known) return known;
      const kind = kinds.get(id);
      if (!kind) return 'Core';
      counts[kind] += 1;
      const base = kind === 'human' ? 'Person' : 'AI';
      const label = counts[kind] === 1 ? base : `${base} ${counts[kind]}`;
      labels.set(id, label);
      return label;
    };

    const instances: SampleInstance[] = [];
    const versions = new Map<string, string>();
    for (const rec of (await engine.history.commonState(tx)).values()) {
      if (rec.type !== 'instance' || rec.owner !== null) continue;
      const c = rec.content as InstanceContent;
      const title = c.title ?? engine.loadedPlugin(c.package)?.manifest.title;
      instances.push({ id: rec.id, package: c.package, ...(title ? { title } : {}), ...(c.connection !== undefined ? { connection: c.connection } : {}) });
      if (c.package === LINK_PACKAGE) continue;
      const v = versions.get(c.package);
      if (!v || compareVersions(c.version, v) > 0) versions.set(c.package, c.version);
    }
    instances.sort((a, b) => Number(a.id.replace(/\D/g, '')) - Number(b.id.replace(/\D/g, '')) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const plugins: SamplePlugin[] = [...versions.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([pkg, version]) => {
        const title = engine.loadedPlugin(pkg)?.manifest.title;
        return { package: pkg, version, ...(title ? { title } : {}) };
      });

    const revisions: SampleRevision[] = [];
    const exported = (await tx.allRevisions()).filter((r) => r.branch !== COMMON || COMMON_KINDS.has(r.kind));
    const changesOf = await tx.changesOfRevisions(exported.map((r) => r.id));
    for (const r of exported) {
      const cause = await causeOf(tx, r);
      const ops = (r.cause as StoredCause | null)?.ops;
      const changes: SampleChange[] = changesOf.get(r.id)!.map((c) => ({
        record: c.record,
        type: c.type,
        owner: c.owner,
        before: c.type === 'instance' ? hideChosen(c.before) : c.before,
        after: c.type === 'instance' ? hideChosen(c.after) : c.after,
      }));
      // 연결 설정 바꾸기의 요약에는 사람이 고른 값이 들어 있으므로 값 없이 다시 쓴다.
      const option = cause?.instance?.action === 'option' ? cause.instance : null;
      const summary = option ? `Connection setting changed: the person chose ${option.field} of ${option.instance}` : r.summary;
      revisions.push({ revision: r.id, who: who(r.participant), kind: r.kind, ...(cause ? { cause } : {}), summary, ...(ops?.length ? { operations: ops } : {}), changes });
    }

    // 생성은 revision 이 아니어서 revisions 에 나오지 않는다. 끝난 생성(결과물)마다 범위와 구간 이름만 적고 본문과 재료 글은 넣지 않는다(037 8절).
    const generations: SampleGeneration[] = [];
    for (const a of await tx.artifacts()) {
      const g = await tx.generation(a.generation);
      if (!g) continue;
      generations.push({
        artifact: a.id,
        who: who(a.createdBy),
        medium: a.medium,
        ...(g.instance ? { instance: g.instance } : {}),
        ...(a.scope?.length ? { scope: a.scope } : {}),
        sections: a.mapping.map((m) => m.label),
        ...(a.missing.length ? { missing: a.missing.map((m) => m.label) } : {}),
        after: g.participantRev,
      });
    }
    const transmissions: SampleTransmission[] = (await tx.transmissions()).map((t) => ({ instance: t.instance, kind: t.kind, status: t.status, ...(t.label ? { label: t.label } : {}) }));
    return { format: 'aic-sample/1', title: doc?.title ?? ctx.documentId, plugins, instances, revisions, ...(generations.length ? { generations } : {}), ...(transmissions.length ? { transmissions } : {}) };
  });
}
