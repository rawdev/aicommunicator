// The screen: the rules of the page file and the pick calculations. check/screen.check.mts clicks through it in a real browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { load, LOOKS, withCellLooks, withLayout, withPageBreaks, withParaLooks } from './hwpx/fixture.ts';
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

/** A work loaded before the plugin read where Hangul ended the pages: no lay on its paragraphs, no body on its sections. */
const unlaid = (m: Any) => {
  const out = JSON.parse(JSON.stringify(m));
  for (const it of Object.values(out.items) as Any[]) { delete it.lay; delete it.body; delete it.cp; }
  return out;
};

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
    // a work loaded before: two sections, no page break: page 2 starts at the second section
    assert.deepEqual(page(unlaid(model)), ['page first: Page 1', 'Section 1', 'p0', 'p3', 'p17', 'page: Page 2', 'Section 2', 'p18', 'p19']);
    // a page break in the body is a page; one in a cell is not
    const broken = load(withPageBreaks(['마지막', '칸 1-1'])).model;
    assert.equal((broken.items.p17 as ParaItem).pageBreak, true);
    assert.deepEqual(page(unlaid(broken)), ['page first: Page 1', 'Section 1', 'p0', 'p3', 'page: Page 2', 'p17', 'page: Page 3', 'Section 2', 'p18', 'p19']);
    // one page: no line and no number
    const one = JSON.parse(JSON.stringify(model));
    one.items.d0.sections = ['s0'];
    assert.deepEqual(flat(renderDoc(one, () => null)).filter((x) => !/^p\d+$/.test(x)), []);
    assert.deepEqual(flat(renderDoc(unlaid(one), () => null)).filter((x) => !/^p\d+$/.test(x)), []);
  } finally {
    g.document = saved.document;
    g.Node = saved.Node;
  }
});

test('pages Hangul ended: a faint line, a label on what it cut, and not sure after a change', async () => {
  const g = globalThis as Any;
  const saved = { document: g.document, Node: g.Node };
  g.Node = FakeNode;
  g.document = { createElement: (tag: string) => new FakeNode(tag) };
  try {
    const { renderDoc } = await screen('render.js');
    /** Page lines, cut labels and the paragraphs with the cut class, in order, with their title when not sure. */
    const flat = (n: FakeNode, out: string[] = []): string[] => {
      if (/\b(page|cutmark)\b/.test(n.className)) out.push(`${n.className}: ${n.textContent}${n.attrs.title?.startsWith('Not sure') ? ' (title not sure)' : ''}`);
      else if (n.attrs['data-kind'] === 'para' && /\bcut\b/.test(n.className)) out.push(`cut ${n.attrs['data-id']}`);
      for (const k of n.kids) if (typeof k !== 'string') flat(k, out);
      return out;
    };
    // 34 empty lines before the paragraph with a tab: Hangul moved the table to page 2
    const two = load(withLayout(34, '탭')).model;
    assert.deepEqual(flat(renderDoc(two, () => null)), ['page first: Page 1', 'page soft: Hangul page 1 ends', 'page: Page 3']);
    // 36: the paragraph with a tab runs over the page end, and is cut
    const cut = load(withLayout(36, '탭')).model;
    assert.deepEqual(flat(renderDoc(cut, () => null)), ['page first: Page 1', 'cutmark: Cut by the page end', 'cut p39', 'page: Page 3']);
    // a floating table cut at a row
    const tbl = load(withLayout(20, '칸 0-0', undefined, 20000)).model;
    assert.deepEqual(flat(renderDoc(tbl, () => null)), ['page first: Page 1', 'cutmark: Cut by the page end', 'cut p24', 'page: Page 3']);
    // after a change before it, the place of the page end is not sure, and the numbers after it carry "?"
    const changed = JSON.parse(JSON.stringify(two));
    changed.items.p3.lay[0] = -1;
    assert.deepEqual(flat(renderDoc(changed, () => null)), ['page first: Page 1', 'page soft unsure: Hangul page 1? ends (title not sure)', 'page: Page 3?']);
    // a page a person started is sure again
    const later = JSON.parse(JSON.stringify(cut));
    later.items.p20.lay[0] = -1;
    assert.deepEqual(flat(renderDoc(later, () => null)), ['page first: Page 1', 'cutmark unsure: Cut by the page end (title not sure)', 'cut p39', 'page: Page 3?']);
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

test('paragraphs: alignment, margins, indents, spacing, line spacing, numbers and bullets; letters: fonts, spacing, highlight and scripts', async () => {
  const g = globalThis as Any;
  const saved = { document: g.document, Node: g.Node };
  g.Node = FakeNode;
  g.document = { createElement: (tag: string) => new FakeNode(tag) };
  try {
    const { renderDoc } = await screen('render.js');
    const all = (n: FakeNode, out: FakeNode[] = []): FakeNode[] => { out.push(n); for (const k of n.kids) if (typeof k !== 'string') all(k, out); return out; };
    const m = load(withParaLooks()).model;
    const nodes = all(renderDoc(m, () => null));
    const para = (id: string) => nodes.find((n) => n.attrs['data-kind'] === 'para' && n.attrs['data-id'] === id)!;
    const spans = (id: string) => para(id).kids.filter((k): k is FakeNode => typeof k !== 'string' && k.tag === 'span');
    const num = (id: string) => spans(id).filter((s) => s.className === 'num').map((s) => s.textContent);
    // distributed: spread between letters, the last line too; a fixed line of 2,000 HWP units; no space before and after
    assert.deepEqual(para('p1').styles, { 'text-align': 'justify', 'text-align-last': 'justify', 'text-justify': 'inter-character', 'margin-top': '0px', 'margin-bottom': '0px', 'line-height': '27px' });
    // spread between words; a first-line indent; a line of at least 1,500 HWP units, larger than the letters
    assert.deepEqual(para('p2').styles, { 'text-align': 'justify', 'text-align-last': 'justify', 'text-justify': 'inter-word', 'margin-left': '0px', 'margin-right': '0px', 'text-indent': '4px', 'margin-top': '0px', 'margin-bottom': '0px', 'line-height': '20px' });
    // centered, margins and a hanging indent: the lines after the first start 700 units further in; 200 percent
    assert.deepEqual(para('p20').styles, { 'text-align': 'center', 'margin-left': '23px', 'margin-right': '7px', 'text-indent': '-9px', 'margin-top': '5px', 'margin-bottom': '3px', 'line-height': '2' });
    // the outline: space between the lines added to the size of the letters (10 pt)
    assert.equal(para('p19').styles['line-height'], '21px');
    assert.equal(para('p6').styles['text-align'], 'right');
    // numbers counted in document order, level 2 from 다 and again after each level 1; a bullet; the outline of the section
    assert.deepEqual(['p1', 'p2', 'p3', 'p6', 'p15', 'p17', 'p19', 'p0', 'p5'].map((id) => num(id).join('')), ['1.', '1-다)', '1-라)', '●', '2.', '2-다)', '가.', '', '']);
    // the number is not text of the paragraph: the text spans still start at offset 0, and only they are span.t
    assert.equal(spans('p1')[0].className, 'num');
    assert.deepEqual(spans('p1').filter((s) => s.className === 't').map((s) => s.attrs['data-off']), ['0', '9', '14', '22']);
    assert.equal(spans('p1')[0].styles['font-size'], '10pt');
    // letters: the fonts of the file with a generic family, spacing and width as letter spacing, highlight, superscript
    assert.deepEqual(spans('p20')[0].styles, { 'font-size': '7pt', 'font-family': '"휴먼명조", "Times New Roman", "한컴바탕", serif', 'letter-spacing': '-0.1em', 'background-color': '#FFFF00', 'vertical-align': 'super' });
    assert.deepEqual(spans('p8')[0].styles, { 'font-size': '7pt', 'font-family': '"함초롬돋움", sans-serif', 'vertical-align': 'sub' });
    assert.deepEqual(spans('p0').find((s) => s.className === 't')!.styles, { 'font-size': '16pt', 'font-weight': '700', 'font-family': '"함초롬바탕", serif' });
    // a work loaded before: the alignment of the file and nothing else, as before
    const old = JSON.parse(JSON.stringify(m));
    for (const k of ['paraLooks', 'charLooks', 'numberings', 'bullets', 'fonts']) delete old.items.d0[k];
    const before = all(renderDoc(old, () => null));
    assert.equal(before.filter((n) => n.className === 'num').length, 0);
    assert.ok(before.filter((n) => n.attrs['data-kind'] === 'para').every((n) => Object.keys(n.styles).every((k) => k.startsWith('text-'))));
    assert.ok(before.filter((n) => n.className === 't').every((n) => !n.styles['font-family'] && !n.styles['letter-spacing']));
  } finally {
    g.document = saved.document;
    g.Node = saved.Node;
  }
});

test('letter spacing: spacing in percent, the width at half, and no tighter than -0.2em', async () => {
  const { fontCss, letterSpacing } = await screen('render.js');
  assert.equal(letterSpacing({}), null);
  assert.equal(letterSpacing({ sp: 10 }), '0.1em');
  assert.equal(letterSpacing({ ra: 80 }), '-0.1em');
  assert.equal(letterSpacing({ sp: -50, ra: 50 }), '-0.2em');
  assert.equal(fontCss(['a "b"', 'c\\d']), '"a \\"b\\"", "c\\\\d", sans-serif');
});

test('a table the AI changed in the XML: a new row, a merged cell and a new table are drawn from their records', async () => {
  const { world, ok, runner } = await import('../../../tests/conformance/helpers.ts');
  const { WorkFiles } = await import('../../../packages/core/src/files/files.ts');
  const { pluginSnapshot } = await import('../../../packages/core/src/index.ts');
  const { FIXTURE } = await import('./hwpx/fixture.ts');
  const { hwpx } = await import('./load.ts');
  // the core and the logic, as the AI uses them, make the records the screen draws
  const w = await world('sqlite::memory:', [hwpx]);
  const f = (await new WorkFiles(w.engine, w.reads).add(w.ai, FIXTURE, 'sample.hwpx')).file;
  const send = async (op: string, input: Any) => ok(await w.apply(w.ai, await w.latest(), [{ op, input }]));
  const read = async (scope: Any | null = null): Promise<Any> => runner.call(hwpx, 'project' as 'describe', [pluginSnapshot(await w.tx((t) => w.engine.history.view(t, w.ai.participant)), 'p1'), scope, []] as unknown[] as []);
  const { readModel } = await import('./hwpx/read.ts');
  await send('doc.load', { model: readModel(load().pkg, { file: f.id, name: 'sample.hwpx' }) });
  const xml: string = (await read({ target: 'src:pa5' })).json.src[0].xml;
  // a fourth row copied from the third, and the two first cells of the third row merged
  const at = xml.lastIndexOf('<hp:tr>');
  const row = xml.slice(at, xml.indexOf('</hp:tr>', at) + 8);
  const copy = row.replaceAll('rowAddr="2"', 'rowAddr="3"').replace('칸 2-0', '새 칸 3-0').replace('칸 2-1', '새 칸 3-1');
  const [a, b] = [...row.matchAll(/<hp:tc [\s\S]*?<\/hp:tc>/g)].map((m) => m[0]);
  const merged = a.replace('<hp:cellSpan colSpan="1" rowSpan="1"/>', '<hp:cellSpan colSpan="2" rowSpan="1"/>').replace('<hp:cellSz width="14174"', '<hp:cellSz width="28347"');
  await send('src.patch', { para: 'pa5', edits: [{ old: 'rowCnt="3"', new: 'rowCnt="4"' }, { old: '<hp:cellSpan colSpan="1" rowSpan="2"/>', new: '<hp:cellSpan colSpan="1" rowSpan="3"/>' }, { old: row, new: row.replace(a + b, merged) + copy }] });
  // and a copy of the table, without its id, after the first paragraph
  await send('src.set', { para: 'pa2', xml: [(await read({ target: 'src:pa2' })).json.src[0].xml, xml.replace(' id="103694312"', '')] });
  const json = (await read()).json;
  const g = globalThis as Any;
  const saved = { document: g.document, Node: g.Node };
  g.Node = FakeNode;
  g.document = { createElement: (tag: string) => new FakeNode(tag) };
  try {
    const { renderDoc } = await screen('render.js');
    const all = (n: FakeNode, out: FakeNode[] = []): FakeNode[] => { out.push(n); for (const k of n.kids) if (typeof k !== 'string') all(k, out); return out; };
    const nodes = all(renderDoc(json, () => null));
    const tables = nodes.filter((n) => n.tag === 'table');
    assert.equal(tables.length, 2);
    /** The rows of a table as the text of their cells, with the spans. */
    const rows = (t: FakeNode) => all(t).filter((n) => n.tag === 'tr').map((tr) => tr.kids.filter((k): k is FakeNode => typeof k !== 'string' && k.tag === 'td').map((td) => `${td.textContent}${td.attrs.colspan ? ` colspan ${td.attrs.colspan}` : ''}${td.attrs.rowspan ? ` rowspan ${td.attrs.rowspan}` : ''}`));
    // the copy keeps the table as it was, and the changed one has four rows, a merged cell and a longer span
    assert.deepEqual(rows(tables[0]), [['칸 0-0칸 0-1 colspan 2', '칸 0-2'], ['칸 1-0', '칸 1-1', '칸 1-2칸 2-2 rowspan 2'], ['칸 2-0', '칸 2-1']]);
    assert.deepEqual(rows(tables[1]), [['칸 0-0칸 0-1 colspan 2', '칸 0-2'], ['칸 1-0', '칸 1-1', '칸 1-2칸 2-2 rowspan 3'], ['칸 2-0 colspan 2'], ['새 칸 3-0', '새 칸 3-1']]);
    // both keep the widths and lines of the file, and their cells can be picked
    for (const t of tables) assert.deepEqual(t.styles, { width: 'min(567px, 100%)', 'table-layout': 'fixed' });
    assert.equal(nodes.filter((n) => n.attrs['data-kind'] === 'cell').length, 7 + 8);
    assert.ok(nodes.filter((n) => n.tag === 'td').every((n) => n.styles['border-left']));
  } finally {
    g.document = saved.document;
    g.Node = saved.Node;
    await w.storage.close();
  }
});

test('pictures: in the line as before; floating ones on a line of their own, beside the text, or behind and in front of it', async () => {
  const g = globalThis as Any;
  const saved = { document: g.document, Node: g.Node };
  g.Node = FakeNode;
  g.document = { createElement: (tag: string) => new FakeNode(tag) };
  try {
    const { renderDoc } = await screen('render.js');
    const all = (n: FakeNode, out: FakeNode[] = []): FakeNode[] => { out.push(n); for (const k of n.kids) if (typeof k !== 'string') all(k, out); return out; };
    /** The picture of the test file with this placement: the node around the picture and the paragraph that holds it. */
    const drawn = (float: Any) => {
      const m = JSON.parse(JSON.stringify(model));
      if (float) m.items.i0.float = float;
      const nodes = all(renderDoc(m, () => 'data:image/png;base64,AA=='));
      const para = nodes.find((n) => n.attrs['data-kind'] === 'para' && all(n).some((k) => k.attrs['data-kind'] === 'pic'))!;
      const around = all(para).find((n) => n.kids.some((k) => typeof k !== 'string' && k.attrs['data-kind'] === 'pic'))!;
      const pic = all(para).find((n) => n.attrs['data-kind'] === 'pic')!;
      return { para, around, pic };
    };
    const inline = drawn(null);
    assert.equal(inline.around, inline.para);
    assert.deepEqual([inline.pic.tag, inline.pic.className, inline.pic.attrs['data-id']], ['img', 'pic', 'i0']);
    // above and below the text: a line of its own, centered, moved down by its offset from the paragraph
    const block = drawn({ wrap: 'TOP_AND_BOTTOM', v: ['PARA', 'TOP', 750], h: ['COLUMN', 'CENTER', 0], m: [0, 0, 150, 300] });
    assert.equal(block.around.className, 'picfloat block');
    assert.deepEqual(block.around.styles, { 'text-align': 'center', 'margin-top': '12px', 'margin-bottom': '4px' });
    assert.equal(block.para.className, 'para');
    // square: floated right with its outer margins, the offset from the right edge; an offset from the page is left out
    const side = drawn({ wrap: 'SQUARE', v: ['PAGE', 'TOP', 30000], h: ['PARA', 'RIGHT', -1500], m: [283, 283, 0, 0] });
    assert.equal(side.around.className, 'picfloat side');
    assert.deepEqual(side.around.styles, { float: 'right', margin: '0px 24px 0px 4px' });
    // behind the text: placed from its paragraph without taking room, under the text
    const behind = drawn({ wrap: 'BEHIND_TEXT', v: ['PARA', 'TOP', 1500], h: ['PARA', 'LEFT', 3000] });
    assert.equal(behind.around.className, 'picfloat over behind');
    assert.deepEqual(behind.around.styles, { top: '20px', left: '40px' });
    assert.equal(behind.para.className, 'para anchor');
    const front = drawn({ wrap: 'IN_FRONT_OF_TEXT', v: ['PARA', 'TOP', 0], h: ['COLUMN', 'CENTER', 750] });
    assert.equal(front.around.className, 'picfloat over front');
    assert.deepEqual(front.around.styles, { top: '0px', left: '50%', transform: 'translateX(calc(-50% + 10px))' });
    // the picture itself is the same in every mode, so a click on it picks it
    for (const d of [block, side, behind, front]) assert.deepEqual([d.pic.tag, d.pic.className, d.pic.attrs['data-id']], ['img', 'pic', 'i0']);
  } finally {
    g.document = saved.document;
    g.Node = saved.Node;
  }
});
