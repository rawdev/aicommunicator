// Records of the plugin and the model of hwpx/model.ts: one record for each item, with the item's fields as its
// content. The record type is the item type. This file also holds the change list one operation builds.
import type { CallContext, StateSnapshot } from '@aic/plugin-sdk';
import type { Change } from '@aic/protocol';
import type { CharFmt, Holder, Item, ItemType, Model, ParaItem } from './hwpx/model.ts';
import { Reject } from './values.ts';

export const PREFIX: Record<ItemType, string> = { doc: 'doc', sec: 'sec', para: 'pa', table: 'tb', cell: 'ce', box: 'bx', pic: 'im', output: 'ex', defs: 'df' };
export const TYPES = Object.keys(PREFIX) as ItemType[];

/** The model of the state. doc is the first doc record. */
export function modelOf(state: StateSnapshot): Model {
  const items: Record<string, Item> = {};
  let doc: string | null = null;
  for (const r of Object.values(state.records)) {
    if (!TYPES.includes(r.type as ItemType)) continue;
    items[r.id] = { ...(r.content as object), type: r.type } as Item;
    if (r.type === 'doc' && doc === null) doc = r.id;
  }
  return { doc, items };
}

export const contentOf = (it: Item): Record<string, unknown> => { const { type: _t, ...rest } = it as Item & Record<string, unknown>; return rest; };

export function charPrsOf(m: Model): Record<string, CharFmt> {
  const d = m.doc ? m.items[m.doc] : undefined;
  return d?.type === 'doc' ? d.charPrs : {};
}

/** The changes of one operation: it reads the model as the operation left it and writes each changed record once. */
export class Tx {
  private readonly now = new Map<string, Item | null>();
  private readonly types = new Map<string, ItemType>();
  private readonly fresh = new Set<string>();
  private made = 0;
  constructor(readonly m: Model, readonly ctx: CallContext, private readonly as?: string) {}

  get(id: string): Item | undefined {
    if (this.now.has(id)) return this.now.get(id) ?? undefined;
    return this.m.items[id];
  }
  put(id: string, it: Item) {
    if (!this.types.has(id)) this.types.set(id, it.type);
    this.now.set(id, it);
  }
  remove(id: string) {
    const it = this.get(id);
    if (!it) return;
    if (!this.types.has(id)) this.types.set(id, it.type);
    if (this.fresh.has(id)) { this.now.delete(id); this.fresh.delete(id); this.types.delete(id); return; }
    this.now.set(id, null);
  }
  /** A new record. The first one takes the as of the operation when there is one. */
  create(it: Item): string {
    const id = this.made === 0 && this.as ? this.as : `$~${this.ctx.stepIndex}.${this.made}`;
    this.made += 1;
    this.fresh.add(id);
    this.put(id, it);
    return id;
  }
  /** The ids this operation changed, created or removed so far. */
  touched(): string[] { return [...this.now.keys()]; }
  changes(): Change[] {
    return [...this.now].map(([id, it]) => ({
      id,
      type: this.types.get(id)!,
      after: it ? contentOf(it) : null,
      ...(this.fresh.has(id) ? { prefix: PREFIX[this.types.get(id)!] } : {}),
    }));
  }

  doc() {
    const d = this.m.doc ? this.get(this.m.doc) : undefined;
    if (!d || d.type !== 'doc') throw new Reject('INVALID_STATE', 'No HWPX file is loaded yet. Ask the person to pick an HWPX file with Open on the screen');
    return d;
  }
  para(id: unknown, what = 'para'): ParaItem {
    const it = typeof id === 'string' ? this.get(id) : undefined;
    if (it?.type === 'para') return it;
    if (it) throw new Reject('INVALID_INPUT', `${what} must be a paragraph id such as "pa3"; ${id} is a ${it.type === 'sec' ? 'section' : it.type}${it.type === 'cell' ? '. Use cell.set for the text of a cell' : ''}`);
    throw new Reject('TARGET_NOT_FOUND', `There is no paragraph ${JSON.stringify(id)}. Read the document with read_concept to see the paragraph ids`);
  }
  holder(id: string): Holder {
    const it = this.get(id);
    if (it?.type === 'sec' || it?.type === 'cell' || it?.type === 'box') return it;
    throw new Reject('INVALID_STATE', `The paragraph list ${id} is missing`);
  }
  /** Removes a record and everything under it. */
  removeDeep(id: string) {
    const it = this.get(id);
    if (!it) return;
    const under: string[] = it.type === 'para' ? it.runs.flatMap((p) => p.ids ?? []) : it.type === 'table' ? [...it.cells, ...it.boxes] : it.type === 'pic' ? it.boxes : it.type === 'sec' || it.type === 'cell' || it.type === 'box' ? it.paras : [];
    for (const u of under) this.removeDeep(u);
    this.remove(id);
  }
}
