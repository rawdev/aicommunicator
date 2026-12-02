// Fable 의 확인용 무작위 시험. 두 참여자가 조작, 되돌리기, 보정을 섞어 보내고 매번 rebuild 와 끝 상태 검사를 한다.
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

const KNOWN = new Set(['STALE_BASE', 'INVALID_INPUT', 'INVALID_STATE', 'CONFLICT', 'TARGET_NOT_FOUND', 'PLUGIN_FAILURE']);

function snapshotOf(st: Map<string, { id: string; type: string; owner: string | null; content: unknown }>) {
  return { records: Object.fromEntries([...st.values()].map((r) => [r.id, { id: r.id, type: r.type, owner: r.owner, content: r.content }])) };
}

function checkInvariants(w: W, label: string, log: string[]) {
  const rb = w.rebuild();
  assert.deepEqual(rb, { ok: true, differences: [] }, `${label}: rebuild`);
  w.tx((t) => {
    const plugin = w.engine.pluginOf(t);
    const ri = w.engine.refs.rebuild(t, w.engine.runner, plugin);
    assert.deepEqual(ri, { ok: true, differences: [] }, `${label}: refindex`);
    const st = w.engine.history.commonState(t);
    const v = w.engine.runner.call(plugin, 'validate', [snapshotOf(st) as any, [...st.keys()]]);
    if (v.some((x) => x.level === 'error')) log.push(`${label}: 공통 끝 상태가 validate 를 지나지 못함: ${JSON.stringify(v.filter((x) => x.level === 'error'))}`);
    for (const p of [w.ai.participant, w.human.participant]) {
      const view = w.engine.history.view(t, p);
      const vv = w.engine.runner.call(plugin, 'validate', [snapshotOf(view) as any, [...view.keys()]]);
      if (vv.some((x) => x.level === 'error')) log.push(`${label}: ${p} 의 상태가 validate 를 지나지 못함: ${JSON.stringify(vv.filter((x) => x.level === 'error'))}`);
    }
  });
}

function run(seed: number, steps: number) {
  const r = rng(seed);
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
      case 0:
        return { op: 'node.add', input: { name: text(), kind: r() < 0.5 ? '인물' : '장소' } };
      case 1:
        return nodes.length ? { op: 'node.update', input: { node: pick(nodes), ...(r() < 0.5 ? { name: text() } : { note: text() }) } } : null;
      case 2:
        return nodes.length ? { op: 'node.remove', input: { node: pick(nodes) } } : null;
      case 3:
        return rows.length ? { op: 'line.add', input: { parent: pick(rows), text: mark(), ...(r() < 0.3 && lines.length ? { after: pick(lines) } : {}) } } : null;
      case 4:
        return lines.length ? { op: 'line.update', input: { line: pick(lines), text: mark() } } : null;
      case 5:
        return lines.length ? { op: 'line.remove', input: { line: pick(lines) } } : null;
      case 6:
        return { op: 'row.add', input: { list: r() < 0.5 ? 'fact' : 'scene', lines: [mark()], ...(r() < 0.3 && rows.length ? { after: pick(rows) } : {}) } };
      case 7:
        return rows.length ? { op: 'row.move', input: { row: pick(rows), after: r() < 0.3 ? null : pick(rows) } } : null;
      case 8:
        return rows.length ? { op: 'row.remove', input: { row: pick(rows) } } : null;
      case 9:
        return { op: 'memo.add', input: { text: mark(), ...(r() < 0.6 ? { target: pick([...rows, ...lines, ...nodes]) } : {}) } };
      case 10:
        return memos.length ? { op: 'memo.update', input: { memo: pick(memos), text: mark() } } : null;
      case 11:
        return memos.length ? { op: 'memo.remove', input: { memo: pick(memos) } } : null;
      default:
        return memos.length ? { op: 'memo.attach', input: { memo: pick(memos), target: r() < 0.3 ? null : pick([...rows, ...lines, ...nodes]) } } : null;
    }
  };

  for (let i = 0; i < steps; i += 1) {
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
      label = `#${i} ${p.participant} 보정 ${JSON.stringify(resolves)} ${JSON.stringify(step)} ${JSON.stringify(extra)}`;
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
    else assert.ok(KNOWN.has(res.error), `${label}: 뜻밖의 오류 ${JSON.stringify(res)}`);
    log.push(`${label} -> ${res.ok ? res.revision : `${res.error}/${(res as any).reason ?? ''}`}`);
    checkInvariants(w, label, log);
  }
  const openEnd = w.tx((t) => t.openConflicts());
  return { log, openEnd, w };
}

test('무작위 순서에서 rebuild 와 색인과 끝 상태가 늘 맞는다', () => {
  const problems: string[] = [];
  for (let seed = 1; seed <= 40; seed += 1) {
    try {
      const { log } = run(seed, 60);
      const bad = log.filter((l) => l.includes('validate 를 지나지 못함'));
      if (bad.length) problems.push(`seed ${seed}: ${bad[0]}`);
    } catch (e) {
      problems.push(`seed ${seed}: ${(e as Error).message.slice(0, 400)}`);
    }
  }
  console.log(problems.join('\n'));
  assert.deepEqual(problems, []);
});
