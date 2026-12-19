// The screen: the rules of the page file and the pick calculations. check/screen.check.mts clicks through it in a real browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { load, LOOKS, withCellLooks, withPageBreaks } from './hwpx/fixture.ts';
import type { ParaItem } from './hwpx/model.ts';
import { pluginDir } from './load.ts';

type Any = any; // eslint-disable-line
const screen = async (name: string): Promise<Any> => import(String(new URL(`../screen/${name}`, import.meta.url)));
const page: string = await (await screen('page.mjs')).buildPage(pluginDir);
const { choose, emptyPick, keepPick, payloadOf, pickText } = await screen('pick.js');

test('page: nothing from outside, the credits are there, one script that parses, no logic code', () => {
  const urls = [...new Set(page.match(/\b(https?|wss?):\/\/[^\s"'`)]+/g))].sort();
  assert.deepEqual(urls, ['http://www.w3.org/2000/svg']);
  assert.ok(!/\beval\s*\(|\bfetch\s*\(|localStorage|XMLHttpRequest|WebSocket|innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(page));
  const head = page.slice(0, 800);
  for (const want of ['fflate 0.8.4', 'Arjun Barrett', 'Hancom Inc.', 'trademarks']) assert.ok(head.includes(want), want);
  const scripts = page.split('<script>').slice(1).map((s) => s.slice(0, s.indexOf('</script>')));
  assert.equal(scripts.length, 1);
  assert.doesNotThrow(() => new Function(scripts[0]));
  // the logic stays out of the screen: its operation names and the reading text are not in the page
  assert.doesNotMatch(page, /para\.insert|Changed the text of|No HWPX file is loaded yet/);
  assert.ok(page.length < 300_000, String(page.length));
  for (const f of fs.readdirSync(path.join(pluginDir, 'screen'))) assert.doesNotMatch(fs.readFileSync(path.join(pluginDir, 'screen', f), 'utf8'), /[가-힣—·]/, f);
  const built = path.join(pluginDir, 'ui/index.html');
  if (fs.existsSync(built)) assert.equal(fs.readFileSync(built, 'utf8'), page, 'ui/index.html is old: run node build.mjs');
});

/** The model as the screen gets it from read_concept, with the reader's ids. */
const { model } = load();

test('the screen and the logic have the same size limit for opening a file', async () => {
  const file = fs.readFileSync(path.join(pluginDir, 'screen/file.js'), 'utf8');
  const { LIMIT } = await import('./values.ts');
  assert.equal(Number(/export const MODEL_BYTES = ([\d_]+);/.exec(file)?.[1].replaceAll('_', '')), LIMIT.modelBytes);
});

test('picks: one, Ctrl to add and take away, Shift for a run of paragraphs or a block of cells', () => {
  let p = choose(model, emptyPick(), { kind: 'para', id: 'p1' }, 'one');
  p = choose(model, p, { kind: 'para', id: 'p3' }, 'span');
  assert.deepEqual(p.items.map((x: Any) => x.id), ['p1', 'p2', 'p3']);
  p = choose(model, p, { kind: 'para', id: 'p2' }, 'add');
  assert.deepEqual(p.items.map((x: Any) => x.id), ['p1', 'p3']);
  p = choose(model, p, { kind: 'pic', id: 'i0' }, 'add');
  assert.deepEqual(pickText(model, p), { name: '3 places', more: '' });
  // cells: from row 1, column 1 to row 2, column 2 gives the block, merged cells included
  let c = choose(model, emptyPick(), { kind: 'cell', id: 'c0' }, 'one');
  c = choose(model, c, { kind: 'cell', id: 'c3' }, 'span');
  assert.deepEqual(c.items.map((x: Any) => x.id), ['c0', 'c2', 'c3']);
  assert.deepEqual(pickText(model, choose(model, emptyPick(), { kind: 'cell', id: 'c4' }, 'one')), { name: 'Cell, row 2, column 3', more: '"칸 1-2 칸 2-2"' });
  assert.deepEqual(choose(model, c, null, 'one'), emptyPick());
  assert.equal(choose(model, c, null, 'add'), c);
});

test('picks: what goes to the AI, and what is left after a change', () => {
  const p = { items: [{ kind: 'text', id: 'p1', from: 9, to: 14, text: '굵은 글자' }, { kind: 'cell', id: 'c0' }, { kind: 'table', id: 't0' }], anchor: null };
  assert.deepEqual(payloadOf(model, p), { payload: { v: 1, items: [{ kind: 'text', id: 'p1', from: 9, to: 14, text: '굵은 글자' }, { kind: 'cell', id: 'c0', text: '칸 0-0\n칸 0-1' }, { kind: 'table', id: 't0' }] }, records: ['p1', 'c0', 't0'] });
  assert.equal(keepPick(model, p), p);
  const changed = JSON.parse(JSON.stringify(model));
  changed.items.p1.runs[1].t = '굵게';
  delete changed.items.t0;
  assert.deepEqual(keepPick(changed, p).items, [{ kind: 'cell', id: 'c0' }]);
});

/** Enough of a page for renderDoc in Node: elements with a class, attributes, a style and children. */
class FakeNode {
  className = '';
  readonly attrs: Record<string, string> = {};
  readonly kids: Array<FakeNode | string> = [];
  readonly styles: Record<string, string> = {};
  readonly style = { setProperty: (k: string, v: string) => { this.styles[k] = v; } };
  constructor(readonly tag: string) {}
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  addEventListener() { /* no events in the test */ }
  append(...c: Array<FakeNode | string>) { this.kids.push(...c); }
  get textContent(): string { return this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join(''); }
}

test('pages: a thin line with the page number at each section and each page break, and nowhere else', async () => {
  const g = globalThis as Any;
  const saved = { document: g.document, Node: g.Node };
  g.Node = FakeNode;
  g.document = { createElement: (tag: string) => new FakeNode(tag) };
  try {
    const { renderDoc } = await screen('render.js');
    /** The document in order: page lines, section names and paragraph ids. */
    const flat = (n: FakeNode, out: string[] = []): string[] => {
      if (/\bpage\b/.test(n.className)) out.push(`${n.className}: ${n.textContent}`);
      else if (n.className === 'secname') out.push(n.textContent);
      else if (n.attrs['data-kind'] === 'para') out.push(n.attrs['data-id']);
      for (const k of n.kids) if (typeof k !== 'string') flat(k, out);
      return out;
    };
    const page = (m: Any) => flat(renderDoc(m, () => null)).filter((x) => !/^p\d+$/.test(x) || ['p0', 'p3', 'p17', 'p18', 'p19'].includes(x));
    // two sections, no page break: page 2 starts at the second section
    assert.deepEqual(page(model), ['page first: Page 1', 'Section 1', 'p0', 'p3', 'p17', 'page: Page 2', 'Section 2', 'p18', 'p19']);
    // a page break in the body is a page; one in a cell is not
    const broken = load(withPageBreaks(['마지막', '칸 1-1'])).model;
    assert.equal((broken.items.p17 as ParaItem).pageBreak, true);
    assert.deepEqual(page(broken), ['page first: Page 1', 'Section 1', 'p0', 'p3', 'page: Page 2', 'p17', 'page: Page 3', 'Section 2', 'p18', 'p19']);
    // one page: no line and no number
    const one = JSON.parse(JSON.stringify(model));
    one.items.d0.sections = ['s0'];
    assert.deepEqual(flat(renderDoc(one, () => null)).filter((x) => !/^p\d+$/.test(x)), []);
  } finally {
    g.document = saved.document;
    g.Node = saved.Node;
  }
});

test('tables: the fill, the lines and the widths of the file, vertical text, and old works as before', async () => {
  const g = globalThis as Any;
  const saved = { document: g.document, Node: g.Node };
  g.Node = FakeNode;
  g.document = { createElement: (tag: string) => new FakeNode(tag) };
  try {
    const { renderDoc } = await screen('render.js');
    const all = (n: FakeNode, out: FakeNode[] = []): FakeNode[] => { out.push(n); for (const k of n.kids) if (typeof k !== 'string') all(k, out); return out; };
    const nodes = all(renderDoc(load(withCellLooks(LOOKS)).model, () => null));
    const td = (id: string) => nodes.find((n) => n.tag === 'td' && n.attrs['data-id'] === id)!;
    // the dark cell: its fill, no left line, a dotted, a dashed and a double line, at least 1 pixel
    assert.deepEqual(td('c0').styles, { 'border-left': 'none', 'border-right': '1px dotted #FF0000', 'border-top': '2px dashed #2D629C', 'border-bottom': '3px double #000000', '--fill': '#1F3864', padding: '2px 7px 2px 7px', height: '4px', 'vertical-align': 'middle' });
    // the vertical cell: a gradation as one color, an unknown line kind drawn solid, its own margins, text from top to bottom
    const v = td('c4');
    assert.deepEqual(v.styles, { 'border-left': '2px solid #000000', 'border-right': 'none', 'border-top': 'none', 'border-bottom': 'none', '--fill': '#808080', padding: '4px 3px 5px 1px', 'vertical-align': 'bottom' });
    assert.equal(v.className, 'vert');
    assert.equal((v.kids[0] as FakeNode).className, 'vtext');
    assert.equal(v.textContent, '칸 1-2칸 2-2');
    // the table keeps the width of the file (567 pixels, no wider than the page) and each column its share
    const tbl = nodes.find((n) => n.tag === 'table')!;
    assert.deepEqual(tbl.styles, { width: 'min(567px, 100%)', 'table-layout': 'fixed' });
    assert.deepEqual(nodes.filter((n) => n.tag === 'col').map((n) => n.styles.width), ['33.335%', '33.333%', '33.333%']);
    // cells and the table stay pickable
    assert.equal(nodes.filter((n) => n.attrs['data-kind'] === 'cell').length, 7);
    assert.equal(nodes.filter((n) => n.attrs['data-kind'] === 'table').length, 1);
    // a work loaded before: no border fills and no sizes, so the gray lines of style.css and widths by the browser
    const old = JSON.parse(JSON.stringify(model));
    delete old.items.d0.borderFills;
    for (const it of Object.values(old.items) as Any[]) for (const k of ['bf', 'w', 'h', 'pad', 'va', 'vert']) delete it[k];
    const before = all(renderDoc(old, () => null));
    assert.ok(before.filter((n) => n.tag === 'td').every((n) => !Object.keys(n.styles).length && !n.className));
    assert.deepEqual(before.find((n) => n.tag === 'table')!.styles, {});
    assert.equal(before.filter((n) => n.tag === 'col').length, 0);
  } finally {
    g.document = saved.document;
    g.Node = saved.Node;
  }
});

test('column widths: from cells that span columns, and the rest of the table for columns no cell gives', async () => {
  const { columnWidths } = await screen('render.js');
  const items: Any = { a: { col: 0, colSpan: 2, w: 3000 }, b: { col: 0, colSpan: 1, w: 1000 }, c: { col: 2, colSpan: 1 } };
  assert.deepEqual(columnWidths({ cols: 3, w: 9000, cells: ['a', 'b', 'c'] }, items), [1000, 2000, 6000]);
  assert.deepEqual(columnWidths({ cols: 3, cells: ['c'] }, items), null);
});
