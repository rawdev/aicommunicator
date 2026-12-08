// How the screen keeps the boxes of the AIC work and the boxes of the example editor the same (section 4.10 of aic plugin guide).
// This file is plain JavaScript without types. build.mjs copies the part between "reconcile:begin" and "reconcile:end" into the same marks
// in ui/index.html, because the screen cannot load other files. The tests of the AIC source import this file and check that both are equal.
// It uses no time, no random numbers and no global state: the same input always gives the same plan.
//
// The rule is a comparison of three values for each box, never a replay of single changes:
//   record (what the AIC work holds), tool (what the editor holds now), base (what the two last had in common).
// The base lives on the editor's box, next to the record id, and only the screen's sends change it. It does not live in the record:
// a write from the screen takes the cursor (so writing only to note a base would leave the person holding the cursor after every change of
// the AI), and undo and restore rewind records (so a base in the record would rewind with the value, and an undo would look like a change
// made in the editor). It does not live in the screen's memory either: that is lost when the window closes or the host reloads the screen.

// reconcile:begin
const OT_FIELDS = ['name', 'x', 'y', 'color'];

/** The four values the work and the editor keep the same. */
function otValues(o) {
  return { name: o.name, x: o.x, y: o.y, color: o.color };
}

function otSame(a, b) {
  return !!a && !!b && OT_FIELDS.every((k) => a[k] === b[k]);
}

/** Order of record ids: box2 before box10. */
function otById(a, b) {
  const m = /^([a-z]+)(\d+)$/.exec(a.id);
  const n = /^([a-z]+)(\d+)$/.exec(b.id);
  if (m && n && m[1] === n[1]) return Number(m[2]) - Number(n[2]);
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Whether a box from the editor has the shape this screen understands. A box that does not is left alone and shown as a problem. */
function otGoodBox(b) {
  return (
    !!b && typeof b.id === 'string' && typeof b.name === 'string' && Number.isInteger(b.x) && Number.isInteger(b.y) && typeof b.color === 'string' &&
    (b.aicId === null || typeof b.aicId === 'string') && (b.base === null || (typeof b.base === 'object' && typeof b.base.name === 'string'))
  );
}

function otEmptySend() {
  return { create: [], set: [], remove: [], forget: [] };
}

/**
 * The plan of one comparison.
 *   work   { link, boxes: [{ id, name, x, y, color, toolId }] }  the json of the plugin's project (the records as the person sees them)
 *   scene  { link, boxes: [{ id, name, x, y, color, aicId, base }], removed: [{ id, aicId, base }] }  what read_scene gave
 *   opts   { canWrite }  false while another side holds the cursor or the screen is read-only
 * The answer:
 *   link       'none' (the work has no link yet), 'elsewhere' (the scene is not linked to this work) or 'linked'
 *   send       relay sends to the editor: create (create_boxes), set (set_boxes), remove and forget (delete_boxes)
 *   steps      operations that put what the person did in the editor into the work. Empty when canWrite is false
 *   waiting    how many of those wait for the cursor. Nothing is lost while they wait: the editor keeps its values and the base stays
 *   conflicts  boxes changed on both sides. The person chooses with otChoose
 *   problems   boxes this screen cannot tell apart, left alone
 *   toolOf, recordOf   the box pairs found: record id to editor id and back
 */
function otReconcile(work, scene, opts) {
  const out = { link: 'none', send: otEmptySend(), steps: [], waiting: 0, conflicts: [], problems: [], toolOf: {}, recordOf: {} };
  if (!work || !work.link) return out;
  if (!scene || scene.link !== work.link) {
    out.link = 'elsewhere';
    return out;
  }
  out.link = 'linked';
  const canWrite = !!(opts && opts.canWrite);
  const write = (step) => {
    if (canWrite) out.steps.push(step);
    else out.waiting += 1;
  };

  const records = [...work.boxes].sort(otById);
  const recordById = new Map(records.map((r) => [r.id, r]));

  // Two boxes with the same editor id cannot be told apart. Leave both alone until the editor gives one of them a new id
  const seen = new Map();
  for (const b of scene.boxes) if (b && typeof b.id === 'string') seen.set(b.id, (seen.get(b.id) || 0) + 1);
  const boxes = [];
  const unclear = [];
  for (const b of scene.boxes) {
    if (!otGoodBox(b)) {
      out.problems.push({ kind: 'bad_box', toolId: b && typeof b.id === 'string' ? b.id : null });
      unclear.push(b);
    } else if (seen.get(b.id) > 1) {
      if (!out.problems.some((p) => p.kind === 'same_tool_id' && p.toolId === b.id)) out.problems.push({ kind: 'same_tool_id', toolId: b.id, count: seen.get(b.id) });
      unclear.push(b);
    } else boxes.push(b);
  }
  const boxById = new Map(boxes.map((b) => [b.id, b]));
  // A record that may belong to a box left alone is left alone too. Sending it as a new box would make a second box in the editor
  const unclearTool = new Set(unclear.map((b) => b && b.id).filter((x) => typeof x === 'string'));
  const unclearRecord = new Set(unclear.map((b) => b && b.aicId).filter((x) => typeof x === 'string'));
  const leftAlone = (r) => (!!r.toolId && unclearTool.has(r.toolId)) || unclearRecord.has(r.id);

  // Find the pairs. First a record that keeps the editor id of its box (a box the person made in the editor, before its record id was written
  // on it). Then the record id written on a box. When two boxes carry the same record id, the person copied one in the editor: the first one
  // in the editor's order is the original, and the others are new boxes.
  const boxOf = new Map();
  const claimed = new Set();
  for (const r of records) {
    const b = r.toolId ? boxById.get(r.toolId) : undefined;
    if (b && !claimed.has(b.id)) {
      boxOf.set(r.id, b);
      claimed.add(b.id);
    }
  }
  for (const b of boxes) {
    if (claimed.has(b.id) || !b.aicId) continue;
    const r = recordById.get(b.aicId);
    if (r && !boxOf.has(r.id)) {
      boxOf.set(r.id, b);
      claimed.add(b.id);
    }
  }

  // 1. Boxes on both sides
  for (const r of records) {
    const b = boxOf.get(r.id);
    if (!b) continue;
    out.toolOf[r.id] = b.id;
    out.recordOf[b.id] = r.id;
    const here = otValues(r);
    const there = otValues(b);
    // The base on a box belongs to the record whose id is written there
    const base = b.aicId === r.id ? b.base : null;
    if (otSame(here, there)) {
      // Nothing to change. Write the record id and the base if they are not there yet. This is a send, not a write
      if (b.aicId !== r.id || !otSame(base, here)) out.send.set.push({ id: b.id, expect: there, aicId: r.id, base: here });
    } else if (base && otSame(there, base)) {
      // The work changed it (the AI, an undo, a restore). The new values and the new base go together, so a second send does nothing more
      out.send.set.push({ id: b.id, expect: there, ...here, aicId: r.id, base: here });
    } else if (base && otSame(here, base)) {
      // The person changed it in the editor
      write({ op: 'tool.take', input: { box: r.id, from: here, to: there, toolId: b.id } });
    } else {
      out.conflicts.push({ kind: 'both_changed', box: r.id, toolId: b.id, here, there, base: base || null });
    }
  }

  // 2. Records with no box in the editor
  const used = new Set();
  const removalOf = (r) => scene.removed.find((e) => e.aicId === r.id || (!!r.toolId && e.id === r.toolId));
  for (const r of records) {
    if (boxOf.has(r.id) || leftAlone(r)) continue;
    const here = otValues(r);
    const e = removalOf(r);
    if (!e) {
      // Never in the editor: the AI made it, it was made while the screen was closed, or an undo brought it back
      out.send.create.push({ aicId: r.id, ...here });
      continue;
    }
    used.add(e);
    if (otSame(here, e.base)) write({ op: 'tool.removed', input: { box: r.id, from: here } });
    else out.conflicts.push({ kind: 'changed_here_removed_there', box: r.id, toolId: e.id, here, there: null, base: e.base || null });
  }
  // Removals the work has taken in, or that no record needs
  for (const e of scene.removed) if (!used.has(e)) out.send.forget.push(e.id);

  // 3. Boxes with no record
  for (const b of boxes) {
    if (claimed.has(b.id)) continue;
    const there = otValues(b);
    if (b.aicId && !recordById.has(b.aicId)) {
      // The work removed its record (the AI, an undo, the person on the screen)
      if (b.base && otSame(there, b.base)) out.send.remove.push({ id: b.id, expect: there });
      else out.conflicts.push({ kind: 'removed_here_changed_there', box: b.aicId, toolId: b.id, here: null, there, base: b.base || null });
      continue;
    }
    // The person made it in the editor, or copied a box that already has a record
    write({ op: 'tool.add', input: { toolId: b.id, ...there } });
  }
  return out;
}

/**
 * What to do when the person chooses a side of a conflict. side is 'tool' (use the editor's value) or 'work' (use the work's value).
 * Choosing the editor's value is a write, so it needs the cursor. Choosing the work's value is only a send.
 */
function otChoose(c, side) {
  const out = { send: otEmptySend(), steps: [] };
  if (c.kind === 'both_changed') {
    if (side === 'tool') out.steps.push({ op: 'tool.take', input: { box: c.box, from: c.here, to: c.there, toolId: c.toolId } });
    else out.send.set.push({ id: c.toolId, expect: c.there, ...c.here, aicId: c.box, base: c.here });
  } else if (c.kind === 'changed_here_removed_there') {
    if (side === 'tool') out.steps.push({ op: 'tool.removed', input: { box: c.box, from: c.here } });
    else out.send.create.push({ aicId: c.box, ...c.here });
  } else if (c.kind === 'removed_here_changed_there') {
    if (side === 'tool') out.steps.push({ op: 'tool.add', input: { toolId: c.toolId, ...c.there } });
    else out.send.remove.push({ id: c.toolId, expect: c.there });
  }
  return out;
}

/** The relay calls of a send, in the order the screen makes them. Each list is cut into calls of at most 200 items. */
function otCalls(send) {
  const calls = [];
  const cut = (items, make) => {
    for (let i = 0; i < items.length; i += 200) calls.push(make(items.slice(i, i + 200)));
  };
  cut(send.create, (boxes) => ({ action: 'create_boxes', input: { boxes } }));
  cut(send.set, (boxes) => ({ action: 'set_boxes', input: { boxes } }));
  cut(send.remove, (boxes) => ({ action: 'delete_boxes', input: { boxes } }));
  cut(send.forget, (forget) => ({ action: 'delete_boxes', input: { forget } }));
  return calls;
}
// reconcile:end

export { otCalls, otChoose, otReconcile, otSame, otValues };
