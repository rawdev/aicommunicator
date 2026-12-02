// seed 4 의 #48 을 되짚는다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world } from '../../../tests/conformance/helpers.ts';
import type { OperationResponse, OperationStep } from '@aic/protocol';

type W = ReturnType<typeof world>;
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
function snapshotOf(st: Map<string, { id: string; type: string; owner: string | null; content: unknown }>) {
  return { records: Object.fromEntries([...st.values()].map((r) => [r.id, { id: r.id, type: r.type, owner: r.owner, content: r.content }])) };
}

test('seed 4', () => {
  const r = rng(4);
  const pick = <T>(xs: T[]): T | undefined => (xs.length ? xs[Math.floor(r() * xs.length)] : undefined);
  const w = world();
  const log: string[] = [];
  const lastRev: Record<string, string> = { [w.ai.participant]: w.first, [w.human.participant]: w.first };
  const who = () => (r() < 0.5 ? w.ai : w.human);
  const ids = (p: typeof w.ai, type: string) => w.tx((t) => [...w.engine.history.view(t, p.participant).values()].filter((x) => x.type === type).map((x) => x.id));
  let n = 0;
  const text = () => `글 ${(n += 1)}`;
  const makeStep = (p: typeof w.ai): OperationStep | null => {
    const kind = Math.floor(r() * 13);
    const nodes = ids(p, 'node');
    const rows = ids(p, 'row');
    const lines = ids(p, 'line');
    const memos = ids(p, 'memo');
    const mark = () => {
      const nd = pick(nodes);
      return nd && r() < 0.5 ? `[x](${nd}) ${text()}` : text();
    };
    switch (kind) {
      case 0: return { op: 'node.add', input: { name: text(), kind: r() < 0.5 ? '인물' : '장소' } };
      case 1: return nodes.length ? { op: 'node.update', input: { node: pick(nodes), ...(r() < 0.5 ? { name: text() } : { note: text() }) } } : null;
      case 2: return nodes.length ? { op: 'node.remove', input: { node: pick(nodes) } } : null;
      case 3: return rows.length ? { op: 'line.add', input: { parent: pick(rows), text: mark(), ...(r() < 0.3 && lines.length ? { after: pick(lines) } : {}) } } : null;
      case 4: return lines.length ? { op: 'line.update', input: { line: pick(lines), text: mark() } } : null;
      case 5: return lines.length ? { op: 'line.remove', input: { line: pick(lines) } } : null;
      case 6: return { op: 'row.add', input: { list: r() < 0.5 ? 'fact' : 'scene', lines: [mark()], ...(r() < 0.3 && rows.length ? { after: pick(rows) } : {}) } };
      case 7: return rows.length ? { op: 'row.move', input: { row: pick(rows), after: r() < 0.3 ? null : pick(rows) } } : null;
      case 8: return rows.length ? { op: 'row.remove', input: { row: pick(rows) } } : null;
      case 9: return { op: 'memo.add', input: { text: mark(), ...(r() < 0.6 ? { target: pick([...rows, ...lines, ...nodes]) } : {}) } };
      case 10: return memos.length ? { op: 'memo.update', input: { memo: pick(memos), text: mark() } } : null;
      case 11: return memos.length ? { op: 'memo.remove', input: { memo: pick(memos) } } : null;
      default: return memos.length ? { op: 'memo.attach', input: { memo: pick(memos), target: r() < 0.3 ? null : pick([...rows, ...lines, ...nodes]) } } : null;
    }
  };
  for (let i = 0; i < 49; i += 1) {
    const p = who();
    const base = r() < 0.7 ? w.concept(p).base : lastRev[p.participant];
    const open = w.tx((t) => t.openConflicts());
    const kind = r();
    let res: OperationResponse;
    let label: string;
    if (open.length && kind < 0.4) {
      const resolves = r() < 0.7 ? open.map((c) => c.id) : [pick(open)!.id];
      const step = r() < 0.5 ? makeStep(p) : null;
      const extra: Record<string, unknown> = { resolves, ...(r() < 0.5 ? { humanWords: '그렇게 해' } : {}) };
      label = `#${i} ${p.participant} 보정 ${JSON.stringify(resolves)} ${JSON.stringify(step)} ${JSON.stringify(extra)} base ${base} open=${JSON.stringify(open)}`;
      res = w.apply(p, base, step ? [step] : [], extra);
    } else if (kind < 0.5) {
      const revs = w.tx((t) => t.allRevisions().map((x) => x.id));
      const to = pick(revs)!;
      const only = r() < 0.5 ? undefined : [pick(ids(p, 'line')) ?? pick(ids(p, 'node')) ?? to].filter((x) => !x.startsWith('h'));
      label = `#${i} ${p.participant} restore ${to} ${JSON.stringify(only)} base ${base}`;
      res = w.engine.restore(p, { requestId: `rs${i}`, base, to, ...(only && only.length ? { records: only } : {}) });
    } else {
      const stepsList = [makeStep(p), r() < 0.3 ? makeStep(p) : null].filter((x): x is OperationStep => x !== null);
      if (stepsList.length === 0) continue;
      label = `#${i} ${p.participant} ${JSON.stringify(stepsList)} base ${base}`;
      res = w.apply(p, base, stepsList);
    }
    if (res.ok) lastRev[p.participant] = res.revision;
    log.push(`${label} -> ${res.ok ? `${res.revision} merged=${JSON.stringify(res.merged?.revisions ?? null)} conflicts=${res.conflicts.length}` : `${res.error}/${(res as any).reason ?? ''} ${res.summary}`}`);
  }
  console.log(log.slice(-14).join('\n'));
  w.tx((t) => {
    const plugin = w.engine.pluginOf(t);
    for (const p of [w.ai.participant, w.human.participant]) {
      const view = w.engine.history.view(t, p);
      const vv = w.engine.runner.call(plugin, 'validate', [snapshotOf(view) as any, [...view.keys()]]);
      console.log(p, JSON.stringify(vv.filter((x) => x.level === 'error')));
      console.log(p, 'pending', JSON.stringify(w.engine.history.pendingRevisions(t, p).map((x) => ({ id: x.id, changes: x.changes.map((c) => `${c.record}:${c.before === null ? '+' : c.after === null ? '-' : '~'}`) }))));
      console.log(p, 'lastApplied', t.branch(p)!.lastApplied);
    }
    console.log('f1 in common', t.commonRecords().some((x) => x.id === 'f1'));
    console.log('merges', JSON.stringify(t.mergesUpTo(9999).slice(-8)));
    for (const id of ['h63', 'h64', 'h65', 'h66', 'h67', 'h68', 'h69', 'h70']) {
      const rv = t.revision(id);
      if (rv) console.log(id, rv.branch || 'COMMON', rv.kind, JSON.stringify(t.changesOf(id).map((c) => `${c.record}:${c.before === null ? '+' : c.after === null ? '-' : '~'}`)), rv.summary.slice(0, 80));
    }
  });
  assert.ok(true);
});
