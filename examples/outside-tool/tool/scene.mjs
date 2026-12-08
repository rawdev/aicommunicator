// The scene of the example editor: boxes on a 2D board. These functions change the scene in memory. editor.mjs keeps the scene in a JSON
// file and serves these functions over HTTP. The tests of the AIC source call them directly.
//
// Each box has the editor's own lasting id (t1, t2 ...), its values (name, x, y, color), and two fields the AIC screen writes through the
// relay and the person never sees: aicId (the AIC record id) and base (the values AIC and the editor last had in common). The editor keeps
// them on the box, the way a real editor extension keeps data on an object. A copy made in the editor carries them along, like metadata.
//
// Changes come from two sides:
// - The person, in the editor's own page (edit*). Removing a box writes it to `removed`, so the AIC screen learns that the person removed it.
// - The AIC screen, through the relay (setBoxes, createBoxes, deleteBoxes, linkScene). Every one of them can be sent twice with the same
//   result. A change that expects a value the box no longer has is skipped, so a change the person just made is never overwritten.
// `version` grows with every change of the boxes, the link or `removed`. `selectionVersion` grows when the selection changes.

export const SCENE_FORMAT = 'outside-tool-scene/1';
export const COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'];
export const LIMITS = { name: 80, x: 1000, y: 600, boxes: 500, removed: 500 };
export const TOOL_ID = /^t[1-9][0-9]{0,8}$/;
export const RECORD_ID = /^[a-z][a-z0-9]{0,63}$/;
export const LINK_KEY = /^[0-9a-f]{32}$/;

const FIELDS = ['name', 'x', 'y', 'color'];

export function newScene() {
  return { format: SCENE_FORMAT, link: null, next: 1, version: 0, selectionVersion: 0, selected: [], boxes: [], removed: [] };
}

/** The four values of a box. */
export function valuesOf(o) {
  return { name: o.name, x: o.x, y: o.y, color: o.color };
}

export function sameValues(a, b) {
  return !!a && !!b && FIELDS.every((k) => a[k] === b[k]);
}

/** Why one value is wrong, or null. */
function valueProblem(key, v) {
  if (key === 'name') return typeof v === 'string' && v.trim() !== '' && [...v].length <= LIMITS.name ? null : `name is text of 1 to ${LIMITS.name} characters`;
  if (key === 'x') return Number.isInteger(v) && v >= 0 && v <= LIMITS.x ? null : `x is a whole number from 0 to ${LIMITS.x}`;
  if (key === 'y') return Number.isInteger(v) && v >= 0 && v <= LIMITS.y ? null : `y is a whole number from 0 to ${LIMITS.y}`;
  if (key === 'color') return COLORS.includes(v) ? null : `color is one of ${COLORS.join(', ')}`;
  return `unknown field ${key}`;
}

/** Why a full set of values is wrong, or null. */
export function valuesProblem(v) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return 'values are an object { name, x, y, color }';
  for (const k of Object.keys(v)) if (!FIELDS.includes(k)) return `unknown field ${k}`;
  for (const k of FIELDS) {
    const p = valueProblem(k, v[k]);
    if (p) return p;
  }
  return null;
}

/** Why some values are wrong, or null. Fields that are left out are not checked. */
export function someValuesProblem(v) {
  for (const k of FIELDS) {
    if (v[k] === undefined) continue;
    const p = valueProblem(k, v[k]);
    if (p) return p;
  }
  return null;
}

/** A loaded scene file, checked. Throws with the reason when the file is not a scene. */
export function checkScene(s) {
  if (typeof s !== 'object' || s === null || s.format !== SCENE_FORMAT) throw new Error(`not a scene file (format ${SCENE_FORMAT})`);
  if (!Array.isArray(s.boxes) || !Array.isArray(s.removed) || !Number.isInteger(s.next) || !Number.isInteger(s.version)) throw new Error('the scene file is damaged');
  for (const b of s.boxes) {
    if (!TOOL_ID.test(b.id) || valuesProblem(valuesOf(b))) throw new Error(`box ${b.id} is damaged`);
  }
  return { ...newScene(), ...s, selected: [], selectionVersion: 0 };
}

const changed = (scene) => {
  scene.version += 1;
};

function newId(scene) {
  const id = `t${scene.next}`;
  scene.next += 1;
  return id;
}

const find = (scene, id) => scene.boxes.find((b) => b.id === id);

/** What read_scene answers. With since equal to the current version, only the version numbers come back. */
export function sceneView(scene, since) {
  if (since === scene.version) return { version: scene.version, selectionVersion: scene.selectionVersion, changed: false };
  return {
    version: scene.version,
    selectionVersion: scene.selectionVersion,
    changed: true,
    link: scene.link,
    boxes: scene.boxes.map((b) => ({ id: b.id, ...valuesOf(b), aicId: b.aicId ?? null, base: b.base ? valuesOf(b.base) : null })),
    removed: scene.removed.map((r) => ({ id: r.id, aicId: r.aicId ?? null, base: valuesOf(r.base) })),
  };
}

export function selectionView(scene) {
  return { selectionVersion: scene.selectionVersion, selected: scene.selected.filter((id) => find(scene, id)) };
}

// ---- Changes from the AIC screen (through the relay) ----

/**
 * Link the scene to one AIC work. A different link takes the scene over: the record ids and baselines on the boxes belong to the other
 * work, so they are cleared, and so is the list of removed boxes. The same link changes nothing.
 */
export function linkScene(scene, link) {
  if (scene.link === link) return { changed: false };
  scene.link = link;
  for (const b of scene.boxes) {
    b.aicId = null;
    b.base = null;
  }
  scene.removed = [];
  changed(scene);
  return { changed: true };
}

/**
 * Set values, the record id and the baseline of boxes. Each item is { id, expect?, name?, x?, y?, color?, aicId?, base? }.
 * - If the box already has the new values, record id and baseline, nothing changes (the same item sent twice).
 * - If expect is given and the box's values are not expect, the item is skipped: the person changed the box after the screen read it.
 */
export function setBoxes(scene, items) {
  const missing = [];
  const skipped = [];
  let touched = false;
  for (const it of items) {
    const b = find(scene, it.id);
    if (!b) {
      missing.push(it.id);
      continue;
    }
    const next = { ...valuesOf(b) };
    for (const k of FIELDS) if (it[k] !== undefined) next[k] = it[k];
    const aicId = it.aicId !== undefined ? it.aicId : (b.aicId ?? null);
    const base = it.base !== undefined ? valuesOf(it.base) : (b.base ?? null);
    const already = sameValues(next, b) && aicId === (b.aicId ?? null) && (base === null ? !b.base : sameValues(base, b.base));
    if (already) continue;
    if (it.expect && !sameValues(it.expect, b)) {
      skipped.push(it.id);
      continue;
    }
    Object.assign(b, next, { aicId, base });
    touched = true;
  }
  if (touched) changed(scene);
  return { missing, skipped };
}

/**
 * Create boxes for AIC records. Each item is { aicId, name, x, y, color }. If a box already holds that record id, no second box is made:
 * the screen may send the same creation again after it was closed before it saw the answer. The baseline of a new box is its values.
 */
export function createBoxes(scene, items) {
  const out = [];
  let touched = false;
  for (const it of items) {
    const had = scene.boxes.find((b) => b.aicId === it.aicId);
    if (had) {
      out.push({ aicId: it.aicId, id: had.id, created: false });
      continue;
    }
    if (scene.boxes.length >= LIMITS.boxes) throw new Error(`the scene holds at most ${LIMITS.boxes} boxes`);
    const v = valuesOf(it);
    const id = newId(scene);
    scene.boxes.push({ id, ...v, aicId: it.aicId, base: { ...v } });
    // The record is in the editor again, so an old removal of it no longer counts
    scene.removed = scene.removed.filter((r) => r.aicId !== it.aicId);
    out.push({ aicId: it.aicId, id, created: true });
    touched = true;
  }
  if (touched) changed(scene);
  return { boxes: out };
}

/**
 * Delete boxes the AIC work removed, and forget removals the screen has taken in. boxes is [{ id, expect? }]; a box that is already gone
 * is fine. A box whose values are not expect is skipped. forget is a list of ids in `removed`.
 */
export function deleteBoxes(scene, boxes, forget) {
  const deleted = [];
  const skipped = [];
  let touched = false;
  for (const it of boxes) {
    const b = find(scene, it.id);
    if (!b) continue;
    if (it.expect && !sameValues(it.expect, b)) {
      skipped.push(it.id);
      continue;
    }
    scene.boxes = scene.boxes.filter((x) => x !== b);
    scene.selected = scene.selected.filter((x) => x !== b.id);
    deleted.push(b.id);
    touched = true;
  }
  const before = scene.removed.length;
  scene.removed = scene.removed.filter((r) => !forget.includes(r.id));
  if (scene.removed.length !== before) touched = true;
  if (touched) changed(scene);
  return { deleted, skipped, forgotten: before - scene.removed.length };
}

/** Select boxes and bring them into view (the AI's show_on_screen, or a pick on the AIC screen). */
export function reveal(scene, ids) {
  return select(scene, ids, true);
}

// ---- Changes the person makes in the editor's page ----

export function select(scene, ids, frame = false) {
  const next = ids.filter((id, i) => find(scene, id) && ids.indexOf(id) === i);
  if (next.length !== scene.selected.length || next.some((id, i) => id !== scene.selected[i])) {
    scene.selected = next;
    scene.selectionVersion += 1;
  }
  if (frame) scene.frame = (scene.frame ?? 0) + 1;
  return selectionView(scene);
}

export function editCreate(scene, v) {
  if (scene.boxes.length >= LIMITS.boxes) throw new Error(`the scene holds at most ${LIMITS.boxes} boxes`);
  const id = newId(scene);
  scene.boxes.push({ id, ...valuesOf(v), aicId: null, base: null });
  changed(scene);
  return id;
}

/** Change some values of one box. The record id and the baseline stay: AIC compares them later. */
export function editSet(scene, id, v) {
  const b = find(scene, id);
  if (!b) return false;
  const next = { ...valuesOf(b) };
  for (const k of FIELDS) if (v[k] !== undefined) next[k] = v[k];
  if (sameValues(next, b)) return true;
  Object.assign(b, next);
  changed(scene);
  return true;
}

/**
 * Remove boxes. Each removed box goes to `removed` with its record id and its baseline (its values, if it never had one), so that the AIC
 * screen can tell a box the person removed from a box that was never in the editor. The list keeps the last LIMITS.removed entries.
 */
export function editDelete(scene, ids) {
  let touched = false;
  for (const id of ids) {
    const b = find(scene, id);
    if (!b) continue;
    scene.boxes = scene.boxes.filter((x) => x !== b);
    scene.removed.push({ id: b.id, aicId: b.aicId ?? null, base: valuesOf(b.base ?? b) });
    touched = true;
  }
  if (scene.removed.length > LIMITS.removed) scene.removed = scene.removed.slice(-LIMITS.removed);
  const kept = scene.selected.filter((id) => find(scene, id));
  if (kept.length !== scene.selected.length) {
    scene.selected = kept;
    scene.selectionVersion += 1;
  }
  if (touched) changed(scene);
  return touched;
}

/** Copy boxes. A copy gets a new editor id but carries the record id and the baseline, as metadata does in a real editor. */
export function editCopy(scene, ids) {
  const made = [];
  for (const id of ids) {
    const b = find(scene, id);
    if (!b) continue;
    if (scene.boxes.length >= LIMITS.boxes) break;
    const copy = { ...b, id: newId(scene), x: Math.min(LIMITS.x, b.x + 20), y: Math.min(LIMITS.y, b.y + 20), base: b.base ? { ...b.base } : null };
    scene.boxes.push(copy);
    made.push(copy.id);
  }
  if (made.length > 0) changed(scene);
  return made;
}
