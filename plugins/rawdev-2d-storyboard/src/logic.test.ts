import assert from 'node:assert/strict';
import test from 'node:test';
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { Change, RecordValue } from '@aic/protocol';
import { plugin } from './logic.ts';
import { effectivePrompt, resolveFrameFile, sampleTimeline } from './timeline.js';

function work() {
  const state: StateSnapshot = {
    records: {},
    files: {
      'file-1': { kind: 'image', mediaType: 'image/png', bytes: 1000, fileName: 'first.png', large: false, originalRemoved: false },
      'file-2': { kind: 'image', mediaType: 'image/png', bytes: 1000, fileName: 'last.png', large: false, originalRemoved: false },
      'file-3': { kind: 'other', mediaType: 'video/mp4', bytes: 1000, fileName: 'take.mp4', large: false, originalRemoved: false },
      'file-4': { kind: 'other', mediaType: 'application/zip', bytes: 1000, fileName: 'shot.zip', large: false, originalRemoved: false },
    },
  };
  let sequence = 0;
  const apply = (changes: Change[]) => {
    const ids = Object.fromEntries(changes.filter((change) => change.prefix).map((change) => [change.id, `${change.prefix}${++sequence}`]));
    const records = { ...state.records };
    for (const change of changes) {
      const id = ids[change.id] ?? change.id;
      if (change.after === null) delete records[id];
      else records[id] = {
        id,
        type: change.type,
        owner: 'p1',
        content: JSON.parse(JSON.stringify(change.after), (_, value) => typeof value === 'string' && ids[value] ? ids[value] : value),
      } satisfies RecordValue;
    }
    const issues = plugin.validate({ ...state, records }, Object.keys(records));
    if (issues.length) return { issues };
    state.records = records;
    return { ids };
  };
  const run = (op: string, input: Record<string, unknown> = {}) => {
    const result = plugin.plan(state, { op, input, as: '$new' }, { stepIndex: 0, tempNames: ['$new'] });
    assert.ok('changes' in result, JSON.stringify(result));
    const applied = apply(result.changes);
    assert.ok('ids' in applied, JSON.stringify(applied));
    return applied.ids.$new;
  };
  const read = () => {
    const result = plugin.project(state, null, []);
    assert.ok('json' in result);
    return result.json as Parameters<typeof sampleTimeline>[0];
  };
  apply(plugin.initialize(null, { stepIndex: 0, tempNames: [] }));
  return { state, run, read, apply };
}

test('inherits prompts, links local media IDs, and fills the tail of a short accepted take with stills', () => {
  const { run, read, state } = work();
  run('project.set', { name: 'Orbit test', fields: { lighting: 'sunlight', avoid: 'blur' } });
  const scene = run('scene.add', { name: 'Earth', fields: { lighting: 'blue hour' } });
  const shot = run('shot.add', { scene, name: 'Orbit', duration: 4, fields: { camera: 'dolly' }, transition: 'dissolve' });
  run('frame.add', { shot, role: 'start', file: 'file-1' });
  const end = run('frame.add', { shot, role: 'end', file: 'file-2', time: 4 });
  const next = run('shot.add', { scene, name: 'Landing', duration: 2 });
  const shared = run('frame.add', { shot: next, role: 'start', source: end });
  let current = read();
  assert.equal(current.duration, 6);
  assert.match(effectivePrompt(current.project, current.scenes[0], current.shots[0]), /blue hour/);
  assert.equal(resolveFrameFile(current, shared), 'file-2');
  assert.ok(sampleTimeline(current, 3.8)!.mix > 0);
  run('shot.set', { id: shot, prompt: 'Keep my prompt' });
  run('scene.set', { id: scene, fields: { lighting: 'sunrise' } });
  const take = run('take.add', { shot, file: 'file-3', name: 'Version 1', duration: 3, in: .5, out: 2 });
  run('take.accept', { shot, take });
  run('export.add', { shot, file: 'file-4', name: 'Shot input package' });
  current = read();
  assert.equal(effectivePrompt(current.project, current.scenes[0], current.shots[0]), 'Keep my prompt');
  assert.equal(sampleTimeline(current, 1)!.videoTime, 1.5);
  assert.equal(sampleTimeline(current, 2)!.videoTime, null);
  assert.equal(sampleTimeline(current, 4)!.shot.id, next);
  const output = Object.values(state.records).find((record) => record.type === 'output')!;
  assert.deepEqual(plugin.extractRefs(output), [{ from: output.id, to: shot, kind: 'shot' }]);
  run('take.accept', { shot, take: null });
  assert.equal(sampleTimeline(read(), 1)!.take, null);
});

test('removes individual video versions while keeping the local file and restoring stills when needed', () => {
  const { run, read, state } = work();
  const scene = run('scene.add', { name: 'Earth' });
  const shot = run('shot.add', { scene, name: 'Orbit', duration: 4, prompt: 'Keep this prompt' });
  const start = run('frame.add', { shot, role: 'start', file: 'file-1' });
  const versions = ['Accepted', 'Alternate', 'Spare'].map((name) =>
    run('take.add', { shot, file: 'file-3', name, duration: 4 }));
  const [accepted, alternate, spare] = versions;
  run('take.accept', { shot, take: accepted });
  const describe = () => {
    const result = plugin.describeSelection!(state, { selection: { payload: { shot, take: alternate, time: 1 } }, redrawn: null });
    assert.ok('targets' in result);
    return result;
  };
  assert.deepEqual(describe().targets, [shot, alternate]);
  assert.match(describe().text ?? '', /Alternate/);

  run('take.remove', { id: alternate });
  assert.deepEqual(describe().gone, [alternate]);
  assert.equal(sampleTimeline(read(), 1)!.take?.id, accepted);

  run('take.remove', { id: accepted });
  const current = read();
  assert.deepEqual(current.takes.map((take) => take.id), [spare]);
  assert.equal(current.shots[0].accepted, null);
  assert.equal(current.shots[0].prompt, 'Keep this prompt');
  assert.equal(sampleTimeline(current, 1)!.videoTime, null);
  assert.equal(resolveFrameFile(current, start), 'file-1');
  assert.equal(state.files['file-3'].fileName, 'take.mp4');
});

test('keeps existing shot, frame and shared image links through split, reorder and replacement', () => {
  const { run, read } = work();
  const scene = run('scene.add', { name: 'Earth' });
  const shot = run('shot.add', { scene, name: 'Orbit', duration: 4 });
  const start = run('frame.add', { shot, role: 'start', file: 'file-1' });
  const end = run('frame.add', { shot, role: 'end', file: 'file-2' });
  const next = run('shot.add', { scene, name: 'Landing', duration: 2 });
  const shared = run('frame.add', { shot: next, role: 'start', source: end });
  const version = run('take.add', { shot, file: 'file-3', name: 'Orbit video', duration: 8, in: 1, out: 5 });
  run('take.accept', { shot, take: version });
  const right = run('shot.split', { id: shot, time: 1.5 });
  let current = read();
  assert.deepEqual(current.shots.map((item) => [item.id, item.start, item.duration]), [[shot, 0, 1.5], [right, 1.5, 2.5], [next, 4, 2]]);
  assert.equal(sampleTimeline(current, 2)!.videoTime, 3);
  assert.equal(resolveFrameFile(current, shared), 'file-2');
  assert.equal(current.frames.find((item) => item.id === end)!.shot, right);
  run('frame.set', { id: start, file: 'file-2', source: null });
  assert.equal(resolveFrameFile(read(), sampleTimeline(read(), 1.5)!.frame), 'file-2');
  run('shot.move', { id: next, direction: -1 });
  current = read();
  assert.deepEqual(current.shots.map((item) => item.id), [shot, next, right]);
  assert.equal(resolveFrameFile(current, shared), 'file-2');
  run('frame.remove', { id: end });
  assert.equal(resolveFrameFile(read(), shared), 'file-2');
});
