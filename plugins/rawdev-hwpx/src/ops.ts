// The operations. Each one reads the input, refuses with a sentence that says how to fix it, and changes only the
// records it must. The screen sends doc.load when the person picks a file, output.add when the person saves and
// page.push when the person presses Next page; the AI sends the others, and page.push too.
import type { CallContext, PlanOk, StateSnapshot } from '@aic/plugin-sdk';
import { BORDER_SIDES, type CharFmt, DEF_KINDS, FMT_KEYS, type Fmt, type Holder, type Item, type Model, type ParaItem, type Piece, piecesText } from './hwpx/model.ts';
import { bodyParaOf, layOk, pageMarks, pushPlan } from './hwpx/pages.ts';
import { charPrsOf, modelOf, Tx, TYPES } from './records.ts';
import { addPicture } from './picture.ts';
import { patchSource, setSource } from './source.ts';
import { findAll, formatRange, replaceRange, setText } from './text.ts';
import { bad, cut, got, idsInput, isObject, LIMIT, many, onlyKeys, q, Reject, some, textInput } from './values.ts';

type Input = Record<string, unknown>;
type Handler = (tx: Tx, input: Input, state: StateSnapshot) => string;

const COLORS: Record<string, string> = { black: '#000000', white: '#FFFFFF', red: '#FF0000', green: '#008000', blue: '#0000FF', yellow: '#FFFF00', gray: '#808080', grey: '#808080', orange: '#FFA500', purple: '#800080' };

function fmtInput(input: Input): Fmt {
  const f: Fmt = {};
  for (const k of ['bold', 'italic', 'underline'] as const) {
    if (input[k] === undefined) continue;
    if (typeof input[k] !== 'boolean') throw bad(`${k} is true or false. Got: ${got(input[k])}`);
    f[k] = input[k] as boolean;
  }
  if (input.size !== undefined) {
    const n = Number(input.size);
    if (typeof input.size !== 'number' || !Number.isFinite(n) || n < 1 || n > 4096) throw bad(`size is the letter size in points, from 1 to 4096, such as 12 or 10.5. Got: ${got(input.size)}`);
    f.size = Math.round(n * 10) / 10;
  }
  if (input.color !== undefined) {
    const c = typeof input.color === 'string' ? input.color.trim() : '';
    const hex = COLORS[c.toLowerCase()] ?? (/^#[0-9a-fA-F]{6}$/.test(c) ? c.toUpperCase() : /^#[0-9a-fA-F]{3}$/.test(c) ? `#${[...c.slice(1)].map((x) => x + x).join('')}`.toUpperCase() : '');
    if (!hex) throw bad(`color is a color such as "#C00000" or one of ${Object.keys(COLORS).join(', ')}. Got: ${got(input.color)}`);
    f.color = hex;
  }
  if (!FMT_KEYS.some((k) => f[k] !== undefined)) throw bad('text.format needs at least one of bold, italic, underline, size, color');
  return f;
}

const textOf = (p: ParaItem) => piecesText(p.runs);
const hasObjects = (p: ParaItem) => p.runs.some((x) => x.ids?.length);

/** Paragraphs under an item, in document order: in its paragraph lists, tables and boxes. */
function parasUnder(tx: Tx, id: string, out: string[] = []): string[] {
  const it = tx.get(id);
  if (!it) return out;
  if (it.type === 'doc') for (const s of it.sections) parasUnder(tx, s, out);
  else if (it.type === 'sec' || it.type === 'cell' || it.type === 'box') for (const p of it.paras) parasUnder(tx, p, out);
  else if (it.type === 'para') { out.push(id); for (const x of it.runs) for (const k of x.ids ?? []) parasUnder(tx, k, out); }
  else if (it.type === 'table') for (const c of [...it.cells, ...it.boxes]) parasUnder(tx, c, out);
  else if (it.type === 'pic') for (const b of it.boxes) parasUnder(tx, b, out);
  return out;
}

/** Where to find a paragraph, for summaries: "pa3" or "pa3 in cell ce2". */
function placeOf(tx: Tx, id: string): string {
  const p = tx.get(id);
  if (p?.type !== 'para') return id;
  const h = tx.get(p.in);
  return h?.type === 'cell' ? `${id} in cell ${p.in}` : h?.type === 'box' ? `${id} in the ${h.kind} ${p.in}` : id;
}

/**
 * The format a new paragraph takes from another: its paragraph format and the format of its first or last text, or
 * of its empty run when it has no text.
 */
function newPara(tx: Tx, like: ParaItem, holder: string, text: string, last: boolean): string {
  const texts = like.runs.filter((x) => x.t !== undefined);
  const from = (last ? texts[texts.length - 1] : texts[0]) ?? like.runs[last ? like.runs.length - 1 : 0];
  const piece: Piece = { r: -1, at: -1, cp: from?.cp ?? like.cp ?? '0', t: text };
  if (from?.f) piece.f = { ...from.f };
  return tx.create({ type: 'para', in: holder, src: null, paraPr: like.paraPr, style: like.style, runs: [piece] });
}

function textsInput(v: unknown, what: string, ctx: CallContext): string[] {
  const list = Array.isArray(v) ? v : [v];
  if (!list.length) throw bad(`${what} is text, or a list of texts (one paragraph each)`);
  if (list.length > LIMIT.lines) throw bad(`${what} takes at most ${LIMIT.lines} paragraphs at once (got ${list.length})`);
  return list.map((t, i) => textInput(t, list.length > 1 ? `${what}[${i}]` : what, ctx));
}

// --- the operations ---

const setPara: Handler = (tx, input) => {
  onlyKeys(input, ['para', 'text'], 'para.set');
  const p = tx.para(input.para);
  const text = textInput(input.text, 'text', tx.ctx);
  const old = textOf(p);
  if (old === text) return `The text of ${placeOf(tx, input.para as string)} was already ${cut(text)}`;
  tx.put(input.para as string, { ...p, runs: setText(p.runs, text) });
  return `Changed the text of ${placeOf(tx, input.para as string)} from ${cut(old)} to ${cut(text)}`;
};

const insertPara: Handler = (tx, input) => {
  onlyKeys(input, ['after', 'before', 'text', 'like'], 'para.insert');
  if ((input.after === undefined) === (input.before === undefined)) throw bad('para.insert takes after or before: the id of the paragraph the new ones go next to');
  const refId = (input.after ?? input.before) as string;
  const ref = tx.para(refId, input.after !== undefined ? 'after' : 'before');
  const like = input.like === undefined ? ref : tx.para(input.like, 'like');
  const texts = textsInput(input.text, 'text', tx.ctx);
  const h = tx.holder(ref.in);
  const at = h.paras.indexOf(refId);
  if (input.before !== undefined && h.type === 'sec' && at === 0) throw new Reject('INVALID_STATE', `${refId} is the first paragraph of its section and holds the page settings. Insert after it, or set its text with para.set`);
  const made = texts.map((t) => newPara(tx, like, ref.in, t, input.after !== undefined));
  const paras = h.paras.slice();
  paras.splice(input.after !== undefined ? at + 1 : at, 0, ...made);
  tx.put(ref.in, { ...h, paras });
  return `Added ${made.length === 1 ? `the paragraph ${made[0]}` : `${many(made.length, 'paragraph')} ${made[0]} to ${made[made.length - 1]}`} ${input.after !== undefined ? 'after' : 'before'} ${placeOf(tx, refId)}`;
};

const removePara: Handler = (tx, input) => {
  onlyKeys(input, ['para'], 'para.remove');
  const ids = idsInput(input.para, 'para');
  const byHolder = new Map<string, string[]>();
  for (const id of ids) {
    const p = tx.para(id);
    if (p.runs.some((x) => x.o === 'secPr')) throw new Reject('INVALID_STATE', `${id} holds the page settings of its section and cannot be removed. Set its text to "" with para.set instead`);
    byHolder.set(p.in, [...(byHolder.get(p.in) ?? []), id]);
  }
  for (const [hid, gone] of byHolder) {
    const h = tx.holder(hid);
    const left = h.paras.filter((x) => !gone.includes(x));
    if (!left.length) throw new Reject('INVALID_STATE', `${h.type === 'cell' ? `Cell ${hid}` : h.type === 'box' ? `The ${h.kind} ${hid}` : `Section ${hid}`} must keep one paragraph. Set the text of ${gone[0]} to "" with para.set instead`);
    tx.put(hid, { ...h, paras: left });
  }
  const objects = ids.flatMap((id) => (tx.get(id) as ParaItem).runs.filter((x) => x.ids?.length).map((x) => x.o!));
  for (const id of ids) tx.removeDeep(id);
  return `Removed ${ids.length === 1 ? `the paragraph ${ids[0]}` : `${many(ids.length, 'paragraph')}: ${some(ids)}`}${objects.length ? ` with what they held (${some(objects)})` : ''}`;
};

const setCell: Handler = (tx, input) => {
  onlyKeys(input, ['cell', 'text'], 'cell.set');
  const cid = input.cell;
  const cell = typeof cid === 'string' ? tx.get(cid) : undefined;
  if (cell?.type !== 'cell') throw new Reject(cell ? 'INVALID_INPUT' : 'TARGET_NOT_FOUND', cell ? `${cid} is not a table cell. Cell ids look like "ce4"` : `There is no cell ${JSON.stringify(cid)}. Read the table with read_concept to see the cell ids`);
  const texts = textsInput(input.text, 'text', tx.ctx);
  const paras = cell.paras.slice();
  const extra = paras.slice(texts.length);
  const blocked = extra.find((id) => hasObjects(tx.para(id)));
  if (blocked) throw new Reject('INVALID_STATE', `Cell ${cid} has a table or picture in its paragraph ${blocked}, which this text would remove. Give one text for each paragraph up to ${blocked}, or change the paragraphs with para.set`);
  const out: string[] = [];
  texts.forEach((t, i) => {
    if (i < paras.length) { const p = tx.para(paras[i]); tx.put(paras[i], { ...p, runs: setText(p.runs, t) }); out.push(paras[i]); } else out.push(newPara(tx, tx.para(out[out.length - 1]), cid as string, t, true));
  });
  for (const id of extra) tx.removeDeep(id);
  tx.put(cid as string, { ...cell, paras: out });
  return `Set the text of cell ${cid} to ${cut(texts.join(' / '))}${extra.length ? `, removing ${many(extra.length, 'paragraph')}` : ''}`;
};

function targetParas(tx: Tx, input: Input): string[] {
  const given = ['para', 'cell', 'table'].filter((k) => input[k] !== undefined);
  if (given.length !== 1) throw bad('Give one of para (paragraph ids), cell (cell ids) or table (a table id)');
  const ids = idsInput(input[given[0]], given[0]);
  const out: string[] = [];
  for (const id of ids) {
    const it = tx.get(id);
    const want = given[0] === 'para' ? 'para' : given[0];
    if (!it) throw new Reject('TARGET_NOT_FOUND', `There is no ${given[0]} ${JSON.stringify(id)}. Read the document with read_concept to see the ids`);
    if (it.type !== want) throw bad(`${id} is a ${it.type}, not a ${given[0]}`);
    if (it.type === 'para') out.push(id);
    else parasUnder(tx, id, out);
  }
  return [...new Set(out)];
}

const format: Handler = (tx, input) => {
  onlyKeys(input, ['para', 'cell', 'table', 'match', 'occurrence', 'from', 'to', ...FMT_KEYS], 'text.format');
  const fmt = fmtInput(input);
  const paras = targetParas(tx, input);
  const charPrs = charPrsOf(tx.m);
  const ranges = new Map<string, Array<[number, number]>>();
  if (input.match !== undefined) {
    const find = textInput(input.match, 'match', null);
    if (!find) throw bad('match is the text to format, and cannot be empty');
    if (input.from !== undefined || input.to !== undefined) throw bad('Give match or from and to, not both');
    const all = paras.flatMap((id) => findAll(textOf(tx.para(id)), find).map((i) => [id, i] as const));
    if (!all.length) throw new Reject('TARGET_NOT_FOUND', `${q(find)} is not in ${paras.length === 1 ? `${paras[0]}, which says ${cut(textOf(tx.para(paras[0])), 120)}` : many(paras.length, 'paragraph')}. Copy the text exactly as read_concept shows it, without the ⟦ ⟧ marks`);
    let chosen: Array<readonly [string, number]> = all;
    if (input.occurrence !== undefined) {
      const n = input.occurrence;
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > all.length) throw bad(`occurrence is which place to format, from 1 to ${all.length}. Got: ${got(n)}`);
      chosen = [all[n - 1]];
    }
    for (const [id, i] of chosen) ranges.set(id, [...(ranges.get(id) ?? []), [i, i + find.length]]);
  } else if (input.from !== undefined || input.to !== undefined) {
    if (paras.length !== 1) throw bad('from and to work on one paragraph. Give one para');
    const len = textOf(tx.para(paras[0])).length;
    const from = input.from ?? 0;
    const to = input.to ?? len;
    if (typeof from !== 'number' || typeof to !== 'number' || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > len || from >= to) throw bad(`from and to are character offsets in the text of ${paras[0]}, with 0 <= from < to <= ${len}. Got: from ${got(input.from)}, to ${got(input.to)}`);
    ranges.set(paras[0], [[from, to]]);
  } else for (const id of paras) ranges.set(id, [[0, textOf(tx.para(id)).length]]);
  let places = 0;
  for (const [id, list] of ranges) {
    let runs = tx.para(id).runs;
    for (const [a, b] of list) runs = formatRange(runs, a, b, fmt, charPrs);
    tx.put(id, { ...tx.para(id), runs });
    places += list.length;
  }
  const what = FMT_KEYS.filter((k) => fmt[k] !== undefined).map((k) => (k === 'size' ? `${fmt.size} pt` : k === 'color' ? fmt.color! : fmt[k] ? k : `not ${k}`)).join(', ');
  return `Made ${input.match !== undefined ? `${many(places, 'place')} of ${q(input.match as string)}` : input.from !== undefined || input.to !== undefined ? 'the chosen text' : 'the text'} in ${ranges.size === 1 ? placeOf(tx, [...ranges.keys()][0]) : many(ranges.size, 'paragraph')} ${what}`;
};

const replace: Handler = (tx, input) => {
  onlyKeys(input, ['find', 'with', 'in'], 'text.replace');
  const find = textInput(input.find, 'find', null);
  if (!find) throw bad('find is the text to look for, and cannot be empty');
  const by = textInput(input.with, 'with', tx.ctx);
  const scope = input.in === undefined ? [tx.m.doc!] : idsInput(input.in, 'in');
  const paras: string[] = [];
  for (const id of scope) {
    if (!tx.get(id)) throw new Reject('TARGET_NOT_FOUND', `There is no ${JSON.stringify(id)} to look in. in takes section, table, cell or paragraph ids`);
    parasUnder(tx, id, paras);
  }
  let count = 0;
  const touched: string[] = [];
  for (const id of [...new Set(paras)]) {
    const p = tx.para(id);
    const at = findAll(textOf(p), find);
    if (!at.length) continue;
    count += at.length;
    if (count > LIMIT.replaced) throw new Reject('RESOURCE_LIMIT', `${q(find)} is in more than ${LIMIT.replaced} places. Narrow it with in`);
    let runs = p.runs;
    for (const i of [...at].reverse()) runs = replaceRange(runs, i, i + find.length, by);
    tx.put(id, { ...p, runs });
    touched.push(id);
  }
  if (!count) throw new Reject('TARGET_NOT_FOUND', `${q(find)} is not in ${input.in === undefined ? 'the document' : some(scope)}. Copy the text exactly as read_concept shows it, without the ⟦ ⟧ marks`);
  return `Replaced ${many(count, 'place')} of ${q(find)} with ${q(by)} in ${touched.length === 1 ? placeOf(tx, touched[0]) : `${many(touched.length, 'paragraph')}: ${some(touched, 12)}`}`;
};

const pageBreak: Handler = (tx, input) => {
  onlyKeys(input, ['para', 'on'], 'page.break');
  const ids = idsInput(input.para, 'para');
  if (input.on !== undefined && typeof input.on !== 'boolean') throw bad(`on is true to start a new page at the paragraph, or false to take its page break away. Got: ${got(input.on)}`);
  const on = input.on !== false;
  const changed: string[] = [];
  for (const id of ids) {
    const p = tx.para(id);
    const h = tx.holder(p.in);
    if (h.type !== 'sec') throw new Reject('INVALID_STATE', `${placeOf(tx, id)} is not in the body of a section. A page break goes only on a paragraph of the body, not in a table cell, a note or a text box`);
    if (h.paras[0] === id) throw new Reject('INVALID_STATE', `${id} is the first paragraph of its section, and a section already starts a new page. Give a paragraph after it`);
    if (Boolean(p.pageBreak) === on) continue;
    setBreak(tx, id, on);
    changed.push(id);
  }
  const same = ids.filter((id) => !changed.includes(id));
  if (!changed.length) return `${some(ids)} already ${on ? 'started a new page' : 'had no page break'}`;
  return `${changed.length === 1 ? `${changed[0]} now ${on ? 'starts a new page' : 'has no page break'}` : `${many(changed.length, 'paragraph')} now ${on ? 'start a new page' : 'have no page break'}: ${some(changed)}`}${same.length ? `. ${some(same)} already ${on ? 'started a new page' : 'had no page break'}` : ''}`;
};

/**
 * Sets or takes away the page break of a paragraph of a section. One that now starts a page sits at its top (unless
 * Hangul cut it, which may change); one that does not any more sits where Hangul puts it, which is not known. Either
 * way what follows it moved.
 */
function setBreak(tx: Tx, id: string, on: boolean) {
  const p = tx.para(id);
  const s = tx.holder(p.in);
  const lay = !p.lay ? undefined : on && !p.lay[4] ? [0, p.lay[1], p.lay[2]] : [-1, p.lay[1], p.lay[2]];
  tx.put(id, { ...p, pageBreak: on, ...(lay ? { lay: lay as ParaItem['lay'] } : {}) });
  unplace(tx, s.paras[s.paras.indexOf(id) + 1]);
}

/** A paragraph of a section whose place on its page is not known any more: its lay keeps the line, not the top. */
function unplace(tx: Tx, id: string | undefined) {
  const p = id === undefined ? undefined : tx.get(id);
  if (p?.type !== 'para' || !p.lay || p.lay[0] < 0) return;
  tx.put(id!, { ...p, lay: [-1, ...p.lay.slice(1)] as ParaItem['lay'] });
}

/**
 * After an operation: a paragraph of a section that changed, or whose table, picture or note changed, is not where
 * Hangul laid it out any more, nor is the paragraph after one that was removed. The screen then shows the page ends
 * after it as not sure, up to the next page a person started.
 */
function unplaceChanged(tx: Tx) {
  const was = tx.m.items;
  const now = (id: string) => tx.get(id) ?? was[id];
  for (const id of tx.touched()) {
    const it = now(id);
    if (!it || it.type === 'sec' || it.type === 'doc' || it.type === 'output' || it.type === 'defs') continue;
    if (!tx.get(id)) {
      // removed from a section: the paragraph that now follows the place it had
      const old = it.type === 'para' ? was[it.in] : undefined;
      if (old?.type === 'sec') unplace(tx, old.paras.slice(old.paras.indexOf(id) + 1).find((x) => tx.get(x)));
      continue;
    }
    let at = id;
    for (let k = 0; k < 64; k += 1) {
      const x = now(at);
      if (!x || x.type === 'sec' || x.type === 'doc' || x.type === 'output' || x.type === 'defs') break;
      if (x.type === 'para' && now(x.in)?.type === 'sec') { unplace(tx, at); break; }
      at = x.in;
    }
  }
}

/** The name of what page.push moves, for its summary: the table when it was given by its cell or table. */
function pushName(tx: Tx, id: string, pid: string): string {
  const it = tx.get(id);
  if (it?.type === 'table') return `table ${id}`;
  for (let at = id, k = 0; k < 64 && at !== pid; k += 1) {
    const x = tx.get(at);
    if (!x || x.type === 'doc' || x.type === 'sec' || x.type === 'output' || x.type === 'defs') break;
    if (x.type === 'table') return `table ${at}`;
    at = x.in;
  }
  return `paragraph ${pid}`;
}

const push: Handler = (tx, input) => {
  onlyKeys(input, ['at'], 'page.push');
  const id = input.at;
  const it = typeof id === 'string' ? tx.get(id) : undefined;
  if (!it || it.type === 'doc' || it.type === 'sec' || it.type === 'output') throw new Reject(it ? 'INVALID_INPUT' : 'TARGET_NOT_FOUND', it ? `at is the id of a paragraph, table, cell or picture; ${id} is a ${it.type === 'sec' ? 'section' : it.type === 'doc' ? 'document' : 'saved file'}` : `There is no ${JSON.stringify(id)}. Read the document with read_concept to see the ids`);
  const pid = bodyParaOf(tx.m, id as string);
  if (!pid) throw new Reject('INVALID_STATE', `${id} is in a header, footer, note or text box, not in the body of a section, so it has no page of its own to move from`);
  const name = pushName(tx, id as string, pid);
  const plan = pushPlan(tx.m, pid, pageMarks(tx.m), LIMIT.lines);
  const p = tx.para(pid);
  const s = tx.holder(p.in);
  const at = s.paras.indexOf(pid);
  if (plan.kind === 'none') return `${name} already starts a page: ${plan.why}`;
  if (plan.kind === 'break') {
    // a paragraph already at the top of a page stays where it is, so its place and what follows stay known
    if (plan.top) tx.put(pid, { ...p, pageBreak: true });
    else setBreak(tx, pid, true);
    return `${name} now starts a new page with a page break (${pid}), because ${plan.why}`;
  }
  const like = tx.para(plan.like);
  const made = plan.lays.map((lay) => { const nid = newPara(tx, like, p.in, '', false); tx.put(nid, { ...tx.para(nid), lay }); return nid; });
  const paras = s.paras.slice();
  paras.splice(at, 0, ...made);
  tx.put(p.in, { ...s, paras });
  tx.put(pid, { ...p, lay: plan.at });
  // what came after it moved, by an amount Hangul works out when it lays the pages out again
  unplace(tx, s.paras[at + 1]);
  return `Put ${made.length === 1 ? `an empty line (${made[0]})` : `${many(made.length, 'empty line')} (${made[0]} to ${made[made.length - 1]})`} before ${name}, like ${plan.like}, so it starts the next page${plan.down ? ', one line below the top: the last empty line went to that page too' : ''}`;
};

const addOutput: Handler = (tx, input, state) => {
  onlyKeys(input, ['file', 'name'], 'output.add');
  tx.doc();
  const file = input.file;
  if (typeof file !== 'string' || !/^file-\d+$/.test(file)) throw bad(`file is the id of a file of this work, such as "file-7". Got: ${got(file)}`);
  if (!state.files?.[file]) throw new Reject('TARGET_NOT_FOUND', `${file} is not a file of this work`);
  const name = textInput(input.name ?? state.files[file].fileName, 'name', tx.ctx, LIMIT.name).trim();
  if (!name || /[\n\t]/.test(name)) throw bad('name is one line of text');
  if (Object.values(tx.m.items).filter((x) => x.type === 'output').length >= LIMIT.outputs) throw new Reject('RESOURCE_LIMIT', `The list of saved files has ${LIMIT.outputs} files. Remove some with output.remove`);
  const id = tx.create({ type: 'output', file, name });
  return `Saved ${q(name)} as ${id} (${file})`;
};

const removeOutput: Handler = (tx, input) => {
  onlyKeys(input, ['output'], 'output.remove');
  const ids = idsInput(input.output, 'output');
  for (const id of ids) if (tx.get(id)?.type !== 'output') throw new Reject('TARGET_NOT_FOUND', `There is no saved file ${JSON.stringify(id)}. Saved files have ids such as "ex1"`);
  for (const id of ids) tx.remove(id);
  return `Took ${some(ids)} off the list of saved files. The files stay in the work`;
};

// --- loading a file (the screen) ---

const ID = /^[A-Za-z0-9$~._-]{1,40}$/;
const str = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length <= max;
const int = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= 1e9;
const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string' && ID.test(x));
// a file the screen read has no items made from XML (src.at)
const src = (v: unknown) => isObject(v) && str(v.part, 300) && str(v.path, 2000) && v.at === undefined;

function pieceOk(p: unknown): boolean {
  if (!isObject(p) || !int(p.r, -1) || !int(p.at, -1) || !str(p.cp, 20)) return false;
  if ((p.t === undefined) === (p.o === undefined)) return false;
  if (p.t !== undefined && typeof p.t !== 'string') return false;
  if (p.o !== undefined && !str(p.o, 60)) return false;
  if (p.ids !== undefined && !ids(p.ids)) return false;
  if (p.f !== undefined) return false;
  return Object.keys(p).every((k) => ['r', 'at', 'cp', 't', 'o', 'ids'].includes(k));
}

// what a table or a cell looks like (TableLook, CellLook, BorderFill in hwpx/model.ts); all of it is optional
const HEX = /^#[0-9A-F]{6}$/;
const pad = (v: unknown) => v === undefined || (Array.isArray(v) && v.length === 4 && v.every((x) => int(x)));
const look = (it: Record<string, unknown>) => (it.bf === undefined || str(it.bf, 20)) && (it.w === undefined || int(it.w, 1)) && pad(it.pad);
const cellLook = (it: Record<string, unknown>) => look(it) && (it.h === undefined || int(it.h, 1)) && (it.va === undefined || it.va === 'center' || it.va === 'bottom') && (it.vert === undefined || it.vert === true);
const lineOk = (v: unknown) => Array.isArray(v) && v.length === 3 && str(v[0], 40) && /^[A-Z0-9_]+$/.test(v[0]) && typeof v[1] === 'number' && v[1] >= 0 && v[1] <= 20 && typeof v[2] === 'string' && HEX.test(v[2]);
const fillOk = (v: unknown) => isObject(v) && Object.entries(v).every(([k, x]) => (k === 'fill' ? typeof x === 'string' && HEX.test(x) : BORDER_SIDES.includes(k as never) && lineOk(x)));
const fills = (v: unknown) => v === undefined || (isObject(v) && Object.keys(v).length <= LIMIT.borderFills && Object.entries(v).every(([k, x]) => str(k, 20) && fillOk(x)));
// how paragraphs and characters look (ParaLook, CharLook, NumberLevel in hwpx/model.ts); all of it is optional
const CODE = /^[A-Z_]{1,40}$/;
const hwp = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= 1e7;
const tuple = (v: unknown, n: number): v is unknown[] => Array.isArray(v) && v.length === n;
const paraLookOk = (v: unknown) => isObject(v) && Object.entries(v).every(([k, x]) => (
  k === 'm' ? tuple(x, 3) && x.every(hwp)
    : k === 'sp' ? tuple(x, 2) && x.every(hwp)
      : k === 'ls' ? tuple(x, 2) && typeof x[0] === 'string' && CODE.test(x[0]) && int(x[1]) && x[1] <= 1e7
        : k === 'hd' ? tuple(x, 3) && (x[0] === 'n' || x[0] === 'o' || x[0] === 'b') && str(x[1], 20) && int(x[2]) && x[2] <= 9
          : false));
const charLookOk = (v: unknown, fonts: number) => isObject(v) && Object.entries(v).every(([k, x]) => (
  k === 'fn' ? Array.isArray(x) && x.length <= 4 && x.every((n) => int(n) && n < fonts)
    : k === 'sp' ? typeof x === 'number' && Number.isInteger(x) && x >= -50 && x <= 50
      : k === 'ra' ? int(x, 50) && x <= 200
        : k === 'sh' ? typeof x === 'string' && HEX.test(x)
          : k === 'va' ? x === 'sup' || x === 'sub'
            : false));
const levelOk = (v: unknown) => tuple(v, 3) && typeof v[0] === 'string' && CODE.test(v[0]) && str(v[1], 200) && int(v[2]) && v[2] <= 1e6;
const byId = (v: unknown, ok: (x: unknown) => boolean) => v === undefined || (isObject(v) && Object.keys(v).length <= LIMIT.looks && Object.entries(v).every(([k, x]) => str(k, 20) && ok(x)));
// the definitions of header.xml as written (DefsItem in hwpx/model.ts)
const strings = (v: unknown, max: number, len = LIMIT.srcChars) => isObject(v) && Object.keys(v).length <= max && Object.entries(v).every(([k, x]) => str(k, 40) && str(x, len));
const defsOk = (it: Record<string, unknown>) => str(it.header, 300) && DEF_KINDS.every((k) => strings(it[k], LIMIT.looks))
  && isObject(it.faces) && Object.entries(it.faces).every(([lang, list]) => str(lang, 40) && isObject(list) && Object.entries(list).every(([id, f]) => str(id, 20) && tuple(f, 2) && str(f[0]) && str(f[1])))
  && isObject(it.ns) && Object.values(it.ns).every((x) => strings(x, 100, 300)) && Object.keys(it).every((k) => ['type', 'header', 'faces', 'ns', ...DEF_KINDS].includes(k));
function looksOk(it: Record<string, unknown>): boolean {
  const fonts = it.fonts;
  if (fonts !== undefined && !(Array.isArray(fonts) && fonts.length <= LIMIT.fonts && fonts.every((f) => str(f, 200) && f !== ''))) return false;
  const nf = Array.isArray(fonts) ? fonts.length : 0;
  return byId(it.paraLooks, paraLookOk) && byId(it.charLooks, (x) => charLookOk(x, nf))
    && byId(it.numberings, (x) => Array.isArray(x) && x.length <= 10 && x.every(levelOk))
    && byId(it.bullets, (x) => typeof x === 'string' && x.length >= 1 && x.length <= 8);
}

// where a floating picture sits (PicFloat in hwpx/model.ts), and the pictures of the file: a file the screen read has
// no picture that pic.add put in (BinInfo file)
const place = (v: unknown) => tuple(v, 3) && str(v[0], 30) && CODE.test(v[0]) && str(v[1], 30) && CODE.test(v[1]) && hwp(v[2]);
const floatOk = (v: unknown) => isObject(v) && str(v.wrap, 30) && CODE.test(v.wrap) && place(v.v) && place(v.h) && (v.m === undefined || (tuple(v.m, 4) && v.m.every((x) => int(x) && x <= 1e7)))
  && (v.side === undefined || (str(v.side, 30) && CODE.test(v.side))) && (v.flow === undefined || v.flow === false) && Object.keys(v).every((k) => ['wrap', 'v', 'h', 'm', 'side', 'flow'].includes(k));
const binsOk = (v: unknown) => isObject(v) && Object.entries(v).every(([k, b]) => str(k, 200) && isObject(b) && str(b.href, 300) && str(b.type, 100) && Object.keys(b).every((x) => x === 'href' || x === 'type'));

/** Checks the model the screen read from the file, item by item, and that every item hangs from the document once. */
function checkModel(v: unknown): Model {
  const no = (why: string) => bad(`The document from the screen cannot be loaded: ${why}. Pick the file again on the screen`);
  if (!isObject(v) || !isObject(v.items) || typeof v.doc !== 'string') throw no('it has no items');
  const items = v.items as Record<string, unknown>;
  const keys = Object.keys(items);
  const size = JSON.stringify(v).length;
  if (size > LIMIT.modelBytes) throw new Reject('RESOURCE_LIMIT', `This document is too large for one screen: what the screen read from it has ${many(size, 'character')}, and a screen takes ${many(LIMIT.modelBytes, 'character')}. Split the document in Hangul and load a part`);
  if (keys.length > LIMIT.records) throw new Reject('RESOURCE_LIMIT', `This document has ${many(keys.length, 'part')} (paragraphs, tables, cells and more); a work takes at most ${LIMIT.records}. Split the document in Hangul and load a part`);
  for (const id of keys) {
    const it = items[id];
    if (!ID.test(id) || !isObject(it) || !TYPES.includes(it.type as Item['type']) || it.type === 'output') throw no(`the item ${id.slice(0, 40)} is not valid`);
    const ok = it.type === 'doc' ? str(it.file, 40) && str(it.name, 500) && ids(it.sections) && isObject(it.charPrs) && isObject(it.paraPrs) && isObject(it.styles) && binsOk(it.bins) && str(it.app, 300) && isObject(it.kept) && fills(it.borderFills) && looksOk(it)
      && (it.defs === undefined || (str(it.defs, 40) && ID.test(it.defs))) && it.added === undefined
      : it.type === 'defs' ? defsOk(it)
      : it.type === 'sec' ? src(it.src) && ids(it.paras) && (it.outline === undefined || str(it.outline, 20)) && (it.body === undefined || int(it.body, 1))
        : it.type === 'para' ? str(it.in, 40) && src(it.src) && str(it.paraPr, 20) && str(it.style, 20) && Array.isArray(it.runs) && it.runs.every(pieceOk) && (it.pageBreak === undefined || typeof it.pageBreak === 'boolean')
          && (it.lay === undefined || layOk(it.lay)) && (it.cp === undefined || str(it.cp, 20)) && (it.x === undefined || str(it.x, LIMIT.srcChars))
          : it.type === 'table' ? str(it.in, 40) && src(it.src) && int(it.rows, 1) && int(it.cols, 1) && ids(it.cells) && ids(it.boxes) && look(it)
            : it.type === 'cell' ? str(it.in, 40) && src(it.src) && int(it.row) && int(it.col) && int(it.rowSpan, 1) && int(it.colSpan, 1) && ids(it.paras) && cellLook(it)
              : it.type === 'box' ? str(it.in, 40) && str(it.kind, 40) && src(it.src) && ids(it.paras)
                : str(it.in, 40) && src(it.src) && str(it.bin, 200) && int(it.width) && int(it.height) && ids(it.boxes) && (it.float === undefined || floatOk(it.float));
    if (!ok) throw no(`the ${it.type} ${id} is not valid`);
  }
  const doc = items[v.doc];
  if (!isObject(doc) || doc.type !== 'doc') throw no('it has no document item');
  // every item once, from the document down, with in pointing back
  const seen = new Set<string>([v.doc]);
  const visit = (id: string, type: string[], parent: string) => {
    const it = items[id] as Record<string, unknown> | undefined;
    if (!it || !type.includes(it.type as string)) throw no(`${id} is missing or of the wrong kind`);
    if (seen.has(id)) throw no(`${id} is used twice`);
    if (it.type !== 'sec' && it.type !== 'defs' && it.in !== parent) throw no(`${id} does not point back to ${parent}`);
    // only a paragraph of a section has a place on a page
    if (it.type === 'para' && it.lay !== undefined && (items[parent] as Record<string, unknown>).type !== 'sec') throw no(`${id} is not in a section but has a place on a page`);
    seen.add(id);
    const list = (k: string) => it[k] as string[];
    if (it.type === 'sec' || it.type === 'cell' || it.type === 'box') {
      if (!list('paras').length) throw no(`${id} has no paragraph`);
      for (const p of list('paras')) visit(p, ['para'], id);
    } else if (it.type === 'para') for (const x of it.runs as Piece[]) for (const k of x.ids ?? []) visit(k, x.o === 'table' ? ['table'] : x.o === 'picture' ? ['pic'] : ['box'], id);
    else if (it.type === 'table') { for (const c of list('cells')) visit(c, ['cell'], id); for (const b of list('boxes')) visit(b, ['box'], id); }
    else if (it.type === 'pic') for (const b of list('boxes')) visit(b, ['box'], id);
  };
  for (const s of doc.sections as string[]) visit(s, ['sec'], v.doc);
  if (doc.defs !== undefined) visit(doc.defs as string, ['defs'], v.doc);
  if (!(doc.sections as string[]).length) throw no('it has no section');
  const loose = keys.find((k) => !seen.has(k));
  if (loose) throw no(`${loose} is not part of the document`);
  const paras = keys.filter((k) => (items[k] as Item).type === 'para');
  if (paras.length > LIMIT.paragraphs) throw new Reject('RESOURCE_LIMIT', `This document has ${many(paras.length, 'paragraph')}; a work takes at most ${many(LIMIT.paragraphs, 'paragraph')}. Split the document in Hangul and load a part`);
  const chars = paras.reduce((n, k) => n + piecesText((items[k] as ParaItem).runs).length, 0);
  if (chars > LIMIT.text) throw new Reject('RESOURCE_LIMIT', `This document has ${many(chars, 'character')} of text; a work takes at most ${many(LIMIT.text, 'character')}. Split the document in Hangul and load a part`);
  return v as unknown as Model;
}

const load: Handler = (tx, input, state) => {
  onlyKeys(input, ['model', 'replace'], 'doc.load');
  const m = checkModel(input.model);
  const d = m.items[m.doc!];
  if (d.type !== 'doc') throw bad('The document item is missing');
  if (!/^file-\d+$/.test(d.file) || !state.files?.[d.file]) throw new Reject('TARGET_NOT_FOUND', `The file ${d.file} is not a file of this work. Pick the file again on the screen`);
  const old = Object.keys(tx.m.items);
  if (tx.m.doc && input.replace !== true) throw new Reject('INVALID_STATE', 'A document is already loaded. The screen sends replace: true to load another one');
  for (const id of old) tx.remove(id);
  // new ids in document order
  const order: string[] = [];
  const walk = (id: string) => {
    order.push(id);
    const it = m.items[id];
    if (it.type === 'doc') { it.sections.forEach(walk); if (it.defs) walk(it.defs); } else if (it.type === 'sec' || it.type === 'cell' || it.type === 'box') it.paras.forEach(walk);
    else if (it.type === 'para') it.runs.forEach((x) => (x.ids ?? []).forEach(walk));
    else if (it.type === 'table') { it.cells.forEach(walk); it.boxes.forEach(walk); } else if (it.type === 'pic') it.boxes.forEach(walk);
  };
  walk(m.doc!);
  const names = new Map<string, string>();
  order.forEach((id, k) => names.set(id, `$~${tx.ctx.stepIndex}.${k}`));
  const n = (id: string) => names.get(id)!;
  for (const id of order) {
    const it = structuredCopy(m.items[id]);
    if (it.type === 'doc') { it.sections = it.sections.map(n); if (it.defs) it.defs = n(it.defs); }
    if (it.type === 'sec' || it.type === 'cell' || it.type === 'box') it.paras = it.paras.map(n);
    if (it.type === 'table') { it.cells = it.cells.map(n); it.boxes = it.boxes.map(n); }
    if (it.type === 'pic') it.boxes = it.boxes.map(n);
    if (it.type === 'para') it.runs = it.runs.map((x) => (x.ids ? { ...x, ids: x.ids.map(n) } : x));
    if ('in' in it) it.in = n(it.in);
    if (tx.create(it) !== n(id)) throw new Error('load: unexpected temporary name');
  }
  const count = (t: string) => order.filter((id) => m.items[id].type === t).length;
  return `Loaded ${q(d.name)} (${d.file}): ${many(count('sec'), 'section')}, ${many(count('para'), 'paragraph')}, ${many(count('table'), 'table')}, ${many(count('pic'), 'picture')}. The document is ${n(m.doc!)}`;
};

const structuredCopy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export const OPERATIONS: Record<string, Handler> = {
  'para.set': setPara,
  'para.insert': insertPara,
  'para.remove': removePara,
  'cell.set': setCell,
  'text.format': format,
  'text.replace': replace,
  'page.break': pageBreak,
  'page.push': push,
  'output.add': addOutput,
  'output.remove': removeOutput,
  'src.set': setSource,
  'src.patch': patchSource,
  'pic.add': addPicture,
  'doc.load': load,
};

const NEEDS_DOC = new Set(['para.set', 'para.insert', 'para.remove', 'cell.set', 'text.format', 'text.replace', 'page.break', 'page.push', 'src.set', 'src.patch', 'pic.add']);
/** Operations that do not move the body (loading a file, the list of saved files), and page.break and page.push, which place what they move. */
const KEEPS_PLACES = new Set(['doc.load', 'output.add', 'output.remove', 'page.break', 'page.push']);

export function operate(state: StateSnapshot, op: { op: string; as?: string; input?: Record<string, unknown> }, ctx: CallContext): PlanOk {
  const handler = OPERATIONS[op.op];
  if (!handler) throw bad(`Unknown operation ${op.op}. The operations are ${Object.keys(OPERATIONS).filter((k) => k !== 'doc.load').join(', ')}`);
  if (op.op === 'doc.load' && op.as) throw bad('doc.load does not take as');
  if ((op.op.startsWith('src.') || op.op === 'pic.add') && op.as) throw bad(`${op.op} does not take as. Its summary gives the ids of the new paragraphs`);
  const input = op.input ?? {};
  if (!isObject(input)) throw bad(`The input of ${op.op} is an object. Got: ${got(input)}`);
  const tx = new Tx(modelOf(state), ctx, op.op === 'doc.load' ? undefined : op.as);
  if (NEEDS_DOC.has(op.op)) tx.doc();
  const summary = handler(tx, input, state);
  if (!KEEPS_PLACES.has(op.op)) unplaceChanged(tx);
  return { changes: tx.changes(), summary: /[.?!]$/.test(summary) ? summary : `${summary}.` };
}

export type { CharFmt, Holder };
