// 내용 참조의 색인(017 4.3절). merge 는 플러그인을 돌리지 않고 이 색인만으로 참조 부딪힘을 찾는다.
// 무른 참조(029 6절)는 soft 를 달고, 저장, 읽기, 복사, refsTo, rebuild 의 비교 키에서 모두 지킨다.
import type { ContentRef, Notice, RecordId, RecordValue, RevisionId } from '@aic/protocol';
import type { StateView, RebuildReport } from '../history/history.ts';
import { CORE_EXTRACTOR, coreRefs, isCoreRecord } from '../memo/memo.ts';
import type { LoadedPlugin, PluginRunner } from '../runner/runner.ts';
import { COMMON, pairKey, type DocTx } from '../store/store.ts';

export function ownerRef(id: RecordId, owner: RecordId | null): ContentRef[] {
  return owner ? [{ from: id, to: owner, kind: 'owner' }] : [];
}

const refKey = (r: ContentRef) => `${r.from}>${r.to}:${r.kind}${r.soft ? '~soft' : ''}`;

export class RefIndex {
  async record(tx: DocTx, rev: RevisionId, refs: ContentRef[], extractorVersion: string): Promise<void> {
    await tx.insertRefs(rev, refs, extractorVersion);
  }

  /** record 를 차례대로 부른 것과 같다. 원격 DB 에서 record 마다 왕복하지 않게 한 번에 넣는다. */
  async recordMany(tx: DocTx, items: Array<{ revision: RevisionId; refs: ContentRef[]; extractorVersion: string }>): Promise<void> {
    if (items.length > 0) await tx.insertRefsMany(items);
  }

  /**
   * 합치기 revision 이 끝 상태의 record 를 가리키게 하려고 색인을 옮겨 적는다. 플러그인을 부르지 않는다. 원래 revision 마다 색인을 한 번만
   * 읽는다(032 2.2절). record 마다 그 revision 에서 그 record 의 참조를 첫 줄의 추출기 버전으로 적는다.
   */
  async copy(tx: DocTx, to: RevisionId, items: Array<{ from: RevisionId; record: RecordId }>): Promise<void> {
    const bySource = new Map<RevisionId, Array<ContentRef & { extractorVersion: string }>>();
    // record 마다 넣던 것을 모아 차례 그대로 한 번에 넣는다(합치기 revision 은 record 수백 개를 옮겨 적는다)
    const out: Array<{ revision: RevisionId; refs: ContentRef[]; extractorVersion: string }> = [];
    for (const { from, record } of items) {
      let refs = bySource.get(from);
      if (!refs) {
        refs = await tx.refsOfRevision(from);
        bySource.set(from, refs);
      }
      // refsOfRevision 은 record, target, kind 차례이므로 그 record 의 줄은 refsFromRecordAt 과 같은 차례다
      const mine = refs.filter((r) => r.from === record);
      if (mine.length && mine[0].extractorVersion) out.push({ revision: to, refs: mine.map(({ extractorVersion: _version, ...ref }) => ref), extractorVersion: mine[0].extractorVersion });
    }
    await this.recordMany(tx, out);
  }

  async refsFrom(tx: DocTx, view: StateView, id: RecordId): Promise<ContentRef[]> {
    const rec = view.get(id);
    return rec ? tx.refsFromRecordAt(rec.rev, id) : [];
  }

  /** 이 record 를 가리키는 것. 그 record 의 지금 내용이 가리키는 것만 낸다. */
  async refsTo(tx: DocTx, view: StateView, id: RecordId): Promise<ContentRef[]> {
    return (await this.refsToMany(tx, view, [id])).get(id)!;
  }

  /** 여러 record 의 refsTo. 색인을 record 마다 묻지 않고 한 번에 읽는다(032 2.2절). */
  async refsToMany(tx: DocTx, view: StateView, ids: RecordId[]): Promise<Map<RecordId, ContentRef[]>> {
    const found = ids.length ? await tx.refsToTargets(ids) : new Map<RecordId, Array<ContentRef & { revision: RevisionId }>>();
    return new Map(
      ids.map((id) => [
        id,
        (found.get(id) ?? []).filter((r) => view.get(r.from)?.rev === r.revision).map(({ revision: _revision, ...ref }) => ref),
      ]),
    );
  }

  /** 여러 record 의 refsFrom. 지금 상태에 없는 record 는 빈 목록이다. */
  async refsFromMany(tx: DocTx, view: StateView, ids: RecordId[]): Promise<Map<RecordId, ContentRef[]>> {
    const present = ids.filter((id) => view.has(id));
    const found = present.length ? await tx.refsFromRecordsAt(present.map((id) => ({ revision: view.get(id)!.rev, record: id }))) : new Map<string, ContentRef[]>();
    return new Map(ids.map((id) => [id, view.has(id) ? (found.get(pairKey(view.get(id)!.rev, id)) ?? []) : []]));
  }

  /**
   * 대상이 사라진 무른 참조의 알림(029 6절). 직접 지운 요청, 합치기, restore, 보정이 모두 이 함수를 쓴다.
   * removed 는 이 revision 에서 사라진 record, written 은 이 revision 이 쓴 record 다. state 는 그 revision 을 얹은 상태다.
   */
  async softNotices(tx: DocTx, state: StateView, removed: RecordId[], written: RecordId[], by?: string): Promise<Notice[]> {
    const out: Notice[] = [];
    const seen = new Set<string>();
    const push = (ref: ContentRef) => {
      const key = `${ref.from}>${ref.to}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ kind: 'ref_target_removed', record: ref.from, ...(by ? { by } : {}), detail: { target: ref.to, kind: ref.kind } });
    };
    const gone = removed.filter((id) => !state.has(id));
    const to = await this.refsToMany(tx, state, gone);
    for (const id of gone) {
      for (const ref of to.get(id)!) if (ref.soft) push(ref);
    }
    const from = await this.refsFromMany(tx, state, written);
    for (const id of written) {
      for (const ref of from.get(id)!) if (ref.soft && !state.has(ref.to)) push(ref);
    }
    return out;
  }

  /**
   * 색인을 다시 만들어 견준다. 맞는 추출기가 없는 것은 덮어쓰지 않고 알린다(011 5.4절). 코어 record 는 코어가 뽑고,
   * 플러그인 record 는 그 인스턴스(owner)의 플러그인이 뽑는다. 플러그인 하나를 주면 모든 인스턴스에 그것을 쓴다.
   */
  async rebuild(tx: DocTx, runner: PluginRunner, plugins: LoadedPlugin | ((owner: RecordId) => LoadedPlugin | undefined)): Promise<RebuildReport> {
    const pluginOf = typeof plugins === 'function' ? plugins : () => plugins;
    const differences: string[] = [];
    const revisions = await tx.revisionsWithChanges(null);
    // revision 마다 저장된 색인을 읽고 맞는 추출기가 있는지 먼저 본다. 견줄 revision 의 플러그인 record 는 모두 모아 코드(digest)마다 한 실행
    // 문맥에서 뽑는다(runner.callEach). record 마다 부른 것과 결과가 같고, 견주어 적는 차례는 revision 차례 그대로다
    const stored = new Map<RevisionId, Awaited<ReturnType<DocTx['refsOfRevision']>>>();
    const repair = new Set<RevisionId>();
    const byCode = new Map<string, { plugin: LoadedPlugin; changes: Array<(typeof revisions)[number]['changes'][number]> }>();
    for (const r of revisions) {
      const s = await tx.refsOfRevision(r.id);
      stored.set(r.id, s);
      const known = new Set([CORE_EXTRACTOR]);
      let missing = false;
      for (const c of r.changes) {
        if (c.after === null || c.owner === null || c.type === 'instance') continue;
        const p = pluginOf(c.owner);
        if (p) known.add(p.extractorVersion);
        else missing = true;
      }
      if (missing || s.some((x) => !known.has(x.extractorVersion))) {
        repair.add(r.id);
        continue;
      }
      for (const c of r.changes) {
        if (c.after === null || isCoreRecord(c) || c.type === 'instance' || c.owner === null) continue;
        const p = pluginOf(c.owner)!;
        const group = byCode.get(p.digest);
        if (group) group.changes.push(c);
        else byCode.set(p.digest, { plugin: p, changes: [c] });
      }
    }
    const extracted = new Map<object, ContentRef[]>();
    for (const { plugin, changes } of byCode.values()) {
      const got = runner.callEach(plugin, 'extractRefs', changes.map((c): [RecordValue] => [{ id: c.record, type: c.type, owner: c.owner, content: c.after }]));
      changes.forEach((c, i) => extracted.set(c, got[i]));
    }
    for (const r of revisions) {
      if (repair.has(r.id)) {
        differences.push(`${r.id}: no matching extractor, so it needs repair`);
        continue;
      }
      const changes = r.changes;
      const expected = new Set<string>();
      for (const c of changes) {
        if (c.after === null) continue;
        const rec = { id: c.record, type: c.type, owner: c.owner, content: c.after };
        const refs = isCoreRecord(rec) ? coreRefs(rec) : c.type === 'instance' || c.owner === null ? [] : extracted.get(c)!;
        for (const ref of [...refs, ...ownerRef(c.record, c.owner)]) expected.add(refKey(ref));
      }
      const actual = new Set(stored.get(r.id)!.map(refKey));
      for (const e of expected) if (!actual.has(e)) differences.push(`${r.id}: ${e} is not in the index`);
      for (const a of actual) if (!expected.has(a)) differences.push(`${r.id}: ${a} is not in the original`);
      if (r.branch === COMMON && r.kind === 'merge') continue;
    }
    return { ok: differences.length === 0, differences };
  }
}
