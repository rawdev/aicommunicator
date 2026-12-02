import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { world, ok } from '../../tests/conformance/helpers.ts';
import { AI_ID, Auth, Engine, Store } from '../../packages/core/src/index.ts';
import { makePlugin } from '../../packages/core/src/runner/runner.ts';
import { runner } from '../../tests/conformance/helpers.ts';

// Review evidence: assertions confirm the current failure modes, not desired behavior.
{
  const w = world();
  const seed = ok(w.apply(w.ai, w.first, [{ op: 'node.add', as: '$guard', input: { name: 'guard' } }]));
  const guard = seed.ids.$guard;
  const a1 = ok(w.apply(w.ai, seed.revision, [
    { op: 'node.add', as: '$temporary', input: { name: 'temporary' } },
    { op: 'row.add', as: '$row', input: { list: 'fact', lines: ['[temporary]($temporary)'] } },
  ]));
  const a2 = ok(w.apply(w.ai, a1.revision, [
    { op: 'node.remove', input: { node: a1.ids.$temporary } },
    { op: 'node.update', input: { node: guard, name: 'AI guard' } },
  ]));
  const h = ok(w.apply(w.human, seed.revision, [{ op: 'node.update', input: { node: guard, name: 'human guard' } }]));
  const result = ok(w.apply(w.human, h.revision, [{ op: 'core.intent.set', input: { text: 'trigger merge' } }]));
  const dangling = w.tx(t => {
    const common = w.engine.history.commonState(t);
    return [...common.values()].flatMap(rec => w.engine.refs.refsFrom(t, common, rec.id)
      .filter(ref => ref.kind !== 'owner' && !ref.soft && !common.has(ref.to)));
  });
  assert.ok(result.conflicts.some(c => c.record === guard));
  assert.ok(dangling.some(ref => ref.to === a1.ids.$temporary));
  console.log('MERGE_PARTIAL', JSON.stringify({ merged: result.merged?.revisions, conflicts: result.conflicts.map(c => c.record), dangling }));
  w.store.close();
}

// Execute the actual host sendCore function against a real Engine.
async function editorCase(useOldBase: boolean) {
  const w = world();
  const seed = ok(w.apply(w.ai, w.first, [{ op: 'core.memo.add', as: '$m', input: { text: 'initial' } }]));
  const memo = seed.ids.$m;
  // The human opens the editor here, before the next AI change.
  const editorBase = w.reads.readMemos(w.human).base;
  const a = ok(w.apply(w.ai, seed.revision, [{ op: 'core.memo.update', input: { memo, text: 'new AI text' } }]));
  const current = w.reads.readMemos(w.human);
  const src = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
  const send = src.slice(src.indexOf('async function sendCore('), src.indexOf('/** 코어 메모의 글 조각'));
  let sentBase: string | undefined;
  const context = vm.createContext({
    memoState: useOldBase ? { base: editorBase } : current,
    latestRev: useOldBase ? editorBase : a.revision,
    lastOwn: null,
    seqOf: (r: string) => Number(r.slice(1)),
    setStatus() {},
    METHODS: { applyOperation(req: any) { sentBase = req.base; return w.apply(w.human, req.base, req.steps); } },
  });
  vm.runInContext(send, context);
  const res = await context.sendCore([{ op: 'core.memo.update', input: { memo, text: 'human draft based on initial' } }]);
  const next = ok(w.apply(w.ai, w.latest(), [{ op: 'core.intent.set', input: { text: 'merge human edit' } }]));
  const commonText = w.tx(t => w.engine.history.commonState(t).get(memo)?.content);
  const answer = { editorBase, sentBase, ok: res.ok, conflicts: next.conflicts.map((c: any) => c.record), commonText };
  w.store.close();
  return answer;
}
const actual = await editorCase(false);
const pinned = await editorCase(true);
assert.equal(actual.conflicts.length, 0);
assert.ok(pinned.conflicts.length > 0);
console.log('EDITOR_BASE', JSON.stringify({ actual, pinned }));

{
  const plugin = makePlugin({ id: 'prefix.test', version: '1', dataVersion: 1, logic: 'x.js' }, `
    globalThis.__aicPlugin = {
      describe: () => ({ operations: [], aiGuide: '', title: 'prefix' }),
      initialize: () => [],
      plan: () => ({ changes: [{ id: '$x', type: 'thing', prefix: 'memo1', after: { value: 'plugin' } }], summary: '' }),
      validate: () => [], extractRefs: () => [],
      project: () => ({ text: '', json: {}, scopeLabel: '', records: [] }),
      resolveTarget: () => ({ found: false })
    };
  `);
  const store = new Store();
  new Auth(store).ensureDefaults();
  const engine = new Engine(store, runner, new Map([[plugin.manifest.id, plugin]]));
  const init = engine.createDocument({ participant: AI_ID }, { title: 'prefix', plugin: plugin.manifest.id });
  const ctx = { documentId: init.documentId, participant: AI_ID };
  const ten = ok(engine.apply(ctx, { requestId: 'ten', base: init.revision, steps: Array.from({ length: 10 }, () => ({ op: 'core.memo.add', input: { text: 'memo' } })) }));
  const p = ok(engine.apply(ctx, { requestId: 'plugin', base: ten.revision, steps: [{ op: 'anything' }] }));
  assert.ok(p.created.includes('memo11'));
  const next = ok(engine.apply(ctx, { requestId: 'next', base: p.revision, steps: [{ op: 'core.memo.add', input: { text: 'overwritten' } }] }));
  const record = store.transaction(ctx.documentId, t => engine.history.view(t, AI_ID).get('memo11'));
  assert.equal(record?.owner, null);
  assert.equal(record?.type, 'memo');
  console.log('RESERVED_PREFIX', JSON.stringify({ pluginCreated: p.created, nextCreated: next.created, overwrittenRecord: record }));
  store.close();
}
