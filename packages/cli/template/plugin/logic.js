// Logic of the list plugin. It puts named lines in order.
// The AIC core loads this one file as a script in the QuickJS isolated runner and calls the functions put in globalThis.__aicPlugin at the very end.
// There is no build step. After a change, check with aic plugin pack <folder> and install with aic plugin install <folder>.
//
// Rules to keep (details are in aic plugin guide)
// - The same input always gives the same result. The isolated runner has no Date, and calling Math.random fails. There is no network and no file access.
// - Every call runs in a new context. A value left in a global variable does not carry over to the next call.
// - One call must finish within 10 seconds, 256MB of memory and 8MB of returned JSON. plan, validate and extractRefs of one request share 10 seconds.
//   While a call runs, the core answers no other request, so keep calls short.
// - Operation names do not start with core. (the core reserved it). Do not use memo or intent as the prefix of new record ids.
//
// The type names in the JSDoc below (PluginLogic, StateSnapshot, Change and so on) are in packages/plugin-sdk and packages/protocol of AIC.
'use strict';

/** Plugin id and title. aic plugin new changes them together with manifest.json. */
const PLUGIN_ID = 'my.list';
const TITLE = 'List';
/** Keep this equal to the version in manifest.json. Raise both together. */
const VERSION = '0.1.0';

/**
 * The type of a line record and the prefix of new ids. The core adds a number after the prefix to make ids such as item1, item2.
 * Use only English letters in the prefix. A prefix that ends with a digit can collide with ids of another prefix.
 * The content of a line is { title, order }. If you change the shape of the records, raise dataVersion in manifest.json.
 */
const ITEM = 'item';
const MAX_TITLE = 200;

/** Thrown when an operation is not accepted. plan and project turn it into { error, summary }. */
class Reject extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** @param {() => any} work */
function run(work) {
  try {
    return work();
  } catch (e) {
    if (e instanceof Reject) return { error: e.code, summary: e.message };
    throw e;
  }
}

// ---- Order ----
// Each line has an order string, and lines are sorted by that string. Moving a line changes only the order of that one line, so the AI and
// the person can edit different lines at the same time without a conflict. order uses 0-9a-z and does not end with '0'. Lines with the same order are sorted by id.

const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
const ORDER = /^[0-9a-z]*[1-9a-z]$/;

/** An order between a and b. a === '' means from the very front, b === null means to the end. Call it only when a < b. */
function orderBetween(a, b) {
  if (b !== null) {
    let n = 0;
    while ((a[n] || '0') === b[n]) n += 1;
    if (n > 0) return b.slice(0, n) + orderBetween(a.slice(n), b.slice(n));
  }
  const da = a ? DIGITS.indexOf(a[0]) : 0;
  const db = b !== null ? DIGITS.indexOf(b[0]) : DIGITS.length;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)];
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[da] + orderBetween(a.slice(1), null);
}

/** @param {{ id: string, content: { order: string } }} a @param {{ id: string, content: { order: string } }} b */
function byOrder(a, b) {
  const x = a.content.order;
  const y = b.content.order;
  if (x !== y) return x < y ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The lines of the list in order. @param {import('@aic/plugin-sdk').StateSnapshot} state */
function itemsOf(state) {
  return Object.values(state.records).filter((r) => r.type === ITEM).sort(byOrder);
}

/**
 * The order for a line placed after `after` in list (the lines in order, without the line being moved). after === undefined means the very end, null means the very front.
 * When two participants insert at the same place at the same time, lines with the same order can appear. Then the new line goes after the lines that share that order.
 */
function orderAfter(list, after) {
  let i;
  if (after === undefined) i = list.length - 1;
  else if (after === null) i = -1;
  else {
    i = list.findIndex((r) => r.id === after);
    if (i < 0) throw new Reject('TARGET_NOT_FOUND', `${after} in after is not a line of this list`);
  }
  const left = i >= 0 ? list[i].content.order : '';
  const right = list.slice(i + 1).find((r) => r.content.order > left);
  return orderBetween(left, right ? right.content.order : null);
}

// ---- Input ----

function needItem(state, id) {
  if (typeof id !== 'string' || id === '') throw new Reject('INVALID_INPUT', 'Give a line id in item (for example item3)');
  const r = state.records[id];
  if (!r || r.type !== ITEM) throw new Reject('TARGET_NOT_FOUND', `Line ${id} was not found`);
  return r;
}

function titleInput(input, ctx) {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (title === '') throw new Reject('INVALID_INPUT', 'Give the name of the line in title');
  if ([...title].length > MAX_TITLE) throw new Reject('INVALID_INPUT', `The name of a line can be up to ${MAX_TITLE} characters`);
  // Inside record content, the core replaces text that is exactly a temporary name of this request (such as $milk) with the real id. Such a name is not accepted.
  if (ctx.tempNames.includes(title)) throw new Reject('INVALID_INPUT', `"${title}" is the same as a temporary name of this request, so it cannot be the name of a line`);
  return title;
}

/** The id of the line in front. Leaving it out gives undefined (the very end), null means the very front. */
function afterInput(input) {
  const v = input.after;
  if (v === undefined || v === null) return v;
  if (typeof v !== 'string' || v === '') throw new Reject('INVALID_INPUT', 'after is the id of the line in front, or a $name of the same request. Give null for the very front');
  return v;
}

/**
 * Position reference. It tells the core which line this one was placed after. If another participant moved or deleted that line and the changes are merged, the core adds a notice.
 * Unlike a content reference (extractRefs), it is not kept in the record content.
 */
const positionRefs = (after) => (typeof after === 'string' ? { after } : undefined);

// ---- Operations ----
// Every operation returns { changes, summary }. A Change is { id, type, after, prefix?, refs?, moved? }, and after === null deletes the record.
// The id of a new record is a temporary name (it starts with $) with a prefix. The core replaces it with the real id when it saves.

const OPERATIONS = {
  'item.add'(state, input, ctx, newId) {
    const title = titleInput(input, ctx);
    const after = afterInput(input);
    const id = newId();
    return {
      changes: [{ id, type: ITEM, prefix: ITEM, after: { title, order: orderAfter(itemsOf(state), after) }, refs: positionRefs(after) }],
      // The core also replaces a temporary name inside the summary with the real id
      summary: `Added line (${id}): ${title}`,
    };
  },
  'item.update'(state, input, ctx) {
    const r = needItem(state, input.item);
    const title = titleInput(input, ctx);
    return {
      changes: [{ id: r.id, type: ITEM, after: { ...r.content, title } }],
      summary: title === r.content.title ? `Line ${r.id}: nothing changed` : `Renamed line ${r.id} from "${r.content.title}" to "${title}"`,
    };
  },
  'item.move'(state, input) {
    const r = needItem(state, input.item);
    const after = afterInput(input);
    if (after === r.id) throw new Reject('INVALID_INPUT', 'A line cannot be moved after itself');
    const list = itemsOf(state).filter((x) => x.id !== r.id);
    const where = after === undefined ? 'to the end' : after === null ? 'to the front' : `after ${after}`;
    return {
      changes: [{ id: r.id, type: ITEM, after: { ...r.content, order: orderAfter(list, after) }, refs: positionRefs(after), moved: true }],
      summary: `Moved line (${r.id} ${r.content.title}) ${where}`,
    };
  },
  'item.remove'(state, input) {
    const r = needItem(state, input.item);
    return { changes: [{ id: r.id, type: ITEM, after: null }], summary: `Deleted line (${r.id}): ${r.content.title}` };
  },
};

// ---- Description ----
// The AI reads describe() through describe_document. aiGuide goes to the AI only in works that have an instance of this plugin, in the guides of
// describe_document and in the answer of add_instance. Write every feature of the screen and the detailed usage in docs/manual.md (the manual).
// input of an operation describes each field, and example is a list of operations that can go into the steps of apply_operation as it is.

const AI_GUIDE = [
  `The ${TITLE} screen (${PLUGIN_ID}) is a list that puts named lines in order.`,
  'Write what the person says with item.add, one thing per line. To add several lines, send several item.add operations in one request.',
  'Rename a line with item.update and change the order with item.move. The id stays the same.',
  'Ask the person before you delete a line or change the order a lot. The person edits lines on the screen with the same operations.',
  'For a scoped read, put line ids in scope.',
].join(' ');

const DESCRIPTION = {
  id: PLUGIN_ID,
  version: VERSION,
  title: TITLE,
  aiGuide: AI_GUIDE,
  markGuide: 'The name of a line is plain text. Marks inside text are not used. Give a line made in the same request a $name with "as", and point to it by that $name in after or item of a later operation.',
  operations: [
    {
      op: 'item.add',
      input: { title: 'Name of the line', after: 'Id of the line in front, or a $name of the same request. null for the very front, leave out for the very end' },
      summary: 'Adds a line',
      example: [
        { op: 'item.add', as: '$milk', input: { title: 'Buy milk' } },
        { op: 'item.add', input: { title: 'Buy bread', after: '$milk' } },
      ],
    },
    {
      op: 'item.update',
      input: { item: 'Line id', title: 'New name' },
      summary: 'Renames a line. The id stays the same',
      example: [{ op: 'item.update', input: { item: 'item1', title: 'Buy two cartons of milk' } }],
    },
    {
      op: 'item.move',
      input: { item: 'Line id', after: 'Id of the line to put in front of it. null for the very front, leave out for the very end' },
      summary: 'Changes the order of a line. The id stays the same',
      example: [{ op: 'item.move', input: { item: 'item2', after: null } }],
    },
    {
      op: 'item.remove',
      input: { item: 'Line id' },
      summary: 'Deletes a line. Ask the person before deleting',
      example: [{ op: 'item.remove', input: { item: 'item1' } }],
    },
  ],
};

// ---- Reading ----

/** The line ids of a scoped read. null (everything) when there is no scope. */
function scopeIds(state, scope) {
  const ids = scope && (scope.targets || (scope.target !== undefined ? [scope.target] : null));
  if (!ids) return null;
  for (const id of ids) needItem(state, id);
  return ids;
}

/**
 * The text the AI reads with read_concept (text) and the JSON the screen draws (json). mine holds my changes that are not in the shared history yet,
 * and those lines get a *.
 */
function project(state, scope, mine) {
  const all = itemsOf(state);
  const ids = scopeIds(state, scope);
  const starred = new Set();
  for (const p of mine) for (const c of p.changes) if (c.after !== null) starred.add(c.record);
  const lines = [];
  if (all.length === 0) lines.push(`${TITLE} is empty. Write what the person says with item.add, one thing per line.`);
  else lines.push(`${TITLE} (${all.length} ${all.length === 1 ? 'line' : 'lines'})`);
  all.forEach((r, i) => {
    if (ids && !ids.includes(r.id)) return;
    lines.push(`${i + 1}. (${r.id})${starred.has(r.id) ? ' *' : ''} ${r.content.title}`);
  });
  return {
    text: lines.join('\n'),
    scopeLabel: ids ? `Lines read: ${ids.join(', ')}` : 'Everything read',
    // The screen receives everything at once and draws it. The JSON is whole even for a scoped read
    json: { items: all.map((r) => ({ id: r.id, title: r.content.title, order: r.content.order })) },
    // With a scope, the records that the scope showed. The core uses them to pick the memos that fit the scope
    ...(ids ? { records: ids } : {}),
  };
}

const labelOf = (r) => `Line ${r.id}: ${r.content.title}`;

// ---- Plugin ----

/** @type {import('@aic/plugin-sdk').PluginLogic} */
const logic = {
  describe: () => DESCRIPTION,

  // The first records of a new work. It starts as an empty list. To start with lines, return Changes with a temporary name and a prefix.
  initialize: () => [],

  // Turns one operation into what to change (a list of Changes). The operations of one request are computed in order on one state, and a line made by
  // an earlier operation is visible to a later one under its temporary name. Either all are saved or all are rejected.
  plan(state, op, ctx) {
    if (!Object.hasOwn(OPERATIONS, op.op)) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. See the list of operations in describe_document` };
    // The temporary name of a new line that was given no "as". Names that start with $~ belong to the plugin, so they do not collide with an "as" of the AI
    const newId = () => op.as || `$~${ctx.stepIndex}`;
    return run(() => {
      const out = OPERATIONS[op.op](state, op.input || {}, ctx, newId);
      // The core joins the summaries of one request. End each operation with a full sentence
      return { changes: out.changes, summary: `${out.summary}.` };
    });
  },

  // Checks that the state after the change (candidate) keeps the rules. If even one result has level error, the whole request is rejected.
  // It is also called when changes of another participant are merged. changed holds the ids of the records changed this time.
  validate(candidate, changed) {
    const out = [];
    const error = (record, code, message) => out.push({ level: 'error', code, record, message });
    for (const id of changed) {
      const r = candidate.records[id];
      if (!r) continue; // a deleted line
      if (r.type !== ITEM) {
        error(id, 'unknown_type', `${id} has the unknown type ${r.type}`);
        continue;
      }
      const c = r.content || {};
      if (typeof c.title !== 'string' || c.title.trim() === '') error(id, 'empty_title', `The name of line ${id} is empty`);
      else if ([...c.title].length > MAX_TITLE) error(id, 'long_title', `The name of line ${id} is longer than ${MAX_TITLE} characters`);
      if (typeof c.order !== 'string' || !ORDER.test(c.order)) error(id, 'bad_order', `The order of line ${id} is not valid`);
    }
    return out;
  },

  project: (state, scope, mine) => run(() => project(state, scope, mine)),

  // Other records that the record content points to (content references). The core uses them to see whether something deleted is pointed to and adds a notice.
  // The lines of this list point to nothing. If you add a field that points to another line or a memo (memo3), report it as { from, to, kind }.
  extractRefs: () => [],

  // Turns one id into a name a person can read. The core uses it to show what a mark in a memo or a selection points to.
  resolveTarget(state, target) {
    const r = state.records[target.id];
    return r && r.type === ITEM ? { found: true, label: labelOf(r) } : { found: false };
  },

  // The material for making an output (text). One section is one line. content is used later to compare whether the line changed after the output was made.
  prepareGeneration(state, scope, medium) {
    if (medium !== 'text') return { error: 'UNSUPPORTED_CAPABILITY', summary: `${TITLE} makes text only` };
    return run(() => {
      const ids = scope.targets === null ? null : scope.targets.map((id) => needItem(state, id).id);
      const picked = itemsOf(state).filter((r) => ids === null || ids.includes(r.id));
      return {
        material: [`Write out the lines of ${TITLE} as prose, one by one and in order.`, ...picked.map((r, i) => `${i + 1}. (${r.id}) ${r.content.title}`)].join('\n'),
        sections: picked.map((r) => ({ key: r.id, label: r.content.title, content: r.content.title })),
        records: picked.map((r) => r.id),
      };
    });
  },

  // Gives candidates for which line the text selected by the person is about. A line is a candidate when the selected text and its name overlap.
  interpretSelection(state, selection) {
    const text = selection.text.trim();
    if (text === '') return { candidates: [] };
    return {
      candidates: itemsOf(state)
        .filter((r) => text.includes(r.content.title) || r.content.title.includes(text))
        .map((r) => ({ id: r.id, label: labelOf(r), why: 'The selected text and the name of the line overlap' })),
    };
  },
};

globalThis.__aicPlugin = logic;
