import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { world, ok, sample, runner, story } from '../../tests/conformance/helpers.ts';
import { Engine, Reads, Generations } from '../../packages/core/src/index.ts';
import { makePlugin } from '../../packages/core/src/runner/runner.ts';

// Review evidence: assertions describe current defects, not the desired behavior.
function created(withIntent = false) {
  const w = world();
  const s = sample(w);
  if (withIntent) ok(w.apply(w.ai, s.rev, [{ op: 'core.intent.set', input: { text: 'original intent' } }]));
  const g = new Generations(w.engine, w.reads);
  const begun = g.begin(w.ai, { requestId: 'begin', base: w.latest(), scope: [s.$장면1] });
  assert.equal(begun.ok, true);
  if (!begun.ok) throw new Error('begin failed');
  const f = g.finish(w.ai, { generation: begun.generation, body: `<<${s.$장면1}>>\n영희가 도착했다.` });
  assert.equal(f.ok, true);
  if (!f.ok) throw new Error('finish failed');
  const sel = g.select(w.human, { artifact: f.artifact, start: 0, end: 2, text: '영희', words: '이 부분을 확인' });
  assert.equal(sel.ok, true);
  return { w, s, g, begun, f };
}

{
  const { w, g, f } = created(true);
  const initial = g.readArtifact(w.ai, f.artifact).changes;
  assert.equal(initial?.materialChanged, false);
  const before = w.latest();
  ok(w.apply(w.ai, before, [{ op: 'core.intent.set', input: { text: 'temporary intent' } }]));
  ok(w.engine.restore(w.ai, { requestId: 'restore-intent', base: w.latest(), to: before, records: ['intent1'] }));
  const after = g.readArtifact(w.ai, f.artifact).changes;
  assert.equal(after?.materialChanged, true);
  assert.equal(w.reads.readMemos(w.ai).intent?.text, 'original intent');
  console.log('RESTORED_INTENT', JSON.stringify({ initial, after }));
  w.store.close();
}

{
  const { w } = created();
  const bare = new Engine(w.store, runner, new Map());
  const g = new Generations(bare, new Reads(bare));
  const read = g.readSelection(w.ai);
  assert.ok(read.selection?.targets.every(t => !t.deleted));
  assert.match(read.text, /이어진 장면이 모두 지워졌다/);
  console.log('MISSING_PLUGIN', JSON.stringify({ targets: read.selection?.targets, text: read.text }));
  w.store.close();
}

{
  const { w } = created();
  // Existing plugin loads and describes normally but its project function fails at runtime.
  const broken = makePlugin(story.manifest, story.code + '\nglobalThis.__aicPlugin.project = () => { throw new Error("project failure"); };');
  const engine = new Engine(w.store, runner, new Map([[broken.manifest.id, broken]]));
  const g = new Generations(engine, new Reads(engine));
  let error: any;
  try { g.readSelection(w.ai); } catch (e) { error = e; }
  assert.equal(error?.code, 'PLUGIN_FAILURE');
  console.log('PLUGIN_RUNTIME_SELECTION', JSON.stringify({ name: error.name, code: error.code, message: error.message }));
  w.store.close();
}

{
  const src = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
  const start = src.indexOf("while ((cut = buf.indexOf('\\n\\n')) >= 0) {");
  let depth = 0, end = start;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    if (src[i] === '}' && --depth === 0) { end = i + 1; break; }
  }
  const calls = { concept: 0, artifacts: 0, selection: 0 };
  const c = vm.createContext({ buf: 'data: h99\n\n', cut: undefined, conceptOk: true,
    post() { calls.concept++; }, refreshMemos() {},
    refreshArtifacts() { calls.artifacts++; }, loadArtifact() { calls.selection++; } });
  vm.runInContext(src.slice(start, end), c);
  assert.deepEqual(calls, { concept: 1, artifacts: 0, selection: 0 });
  console.log('REVISION_EVENT', JSON.stringify(calls));
}

{
  const src = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
  const start = src.indexOf('function pointToOffset(');
  const end = src.indexOf("\ndocument.addEventListener('mouseup'", start);
  const text = { dataset: { start: '0' }, textContent: '가😀나' };
  // A valid DOM Range can selectNodeContents(sceneBlock): boundaries (block,0) and (block,2).
  // Its h3 is display-only; the complete scene-text should remain after clipping.
  const block: any = { nodeType: 1,
    closest(selector: string) { return selector === '.scene-block' ? block : null; },
    querySelector() { return text; } };
  const c = vm.createContext({ Node: { TEXT_NODE: 3 }, artifactBody: { querySelectorAll() { return [block]; } } });
  vm.runInContext(src.slice(start, end), c);
  const result = { start: c.pointToOffset(block, 0, false), end: c.pointToOffset(block, 2, true), expectedEnd: text.textContent.length };
  assert.equal(result.end, 0);
  assert.equal(result.expectedEnd, 4);
  console.log('ELEMENT_BOUNDARY', JSON.stringify(result));
}
