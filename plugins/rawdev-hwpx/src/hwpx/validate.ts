// Checks an HWPX file: the ZIP and its first entry, well-formed XML, references to formats and pictures,
// table cells against the table size, and (given the original) changed paragraphs that kept their old line layout.
// The tests run it on every file the writer makes, and the screen runs it before it hands a file to the person.
import { MIMETYPE, paraPieces } from './read.ts';
import { descendants, kids, kidsNamed, parseXml, type XElem, XmlError } from './xml.ts';
import { entryData, readZip, type Zip, ZipError } from './zip.ts';

export interface Problem {
  level: 'error' | 'warning';
  code: string;
  part?: string;
  message: string;
}

export interface Validation {
  ok: boolean;
  problems: Problem[];
}

/** Attributes that point to a list in header.xml or to an item of the package list. */
const REFS: Record<string, string> = {
  charPrIDRef: 'charPr',
  paraPrIDRef: 'paraPr',
  styleIDRef: 'style',
  borderFillIDRef: 'borderFill',
  binaryItemIDRef: 'item',
};

const BAD_CHAR = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;

function checkNamespaces(root: XElem, part: string, out: Problem[]) {
  const walk = (el: XElem, scope: Set<string>) => {
    let inner = scope;
    for (const a of Object.keys(el.attrs)) if (a.startsWith('xmlns:')) { if (inner === scope) inner = new Set(scope); inner.add(a.slice(6)); }
    if (el.prefix && !inner.has(el.prefix)) { out.push({ level: 'error', code: 'undeclared_prefix', part, message: `${part}: the prefix of <${el.name}> is not declared` }); return; }
    for (const a of Object.keys(el.attrs)) {
      const c = a.indexOf(':');
      if (c > 0 && !a.startsWith('xmlns:') && a.slice(0, c) !== 'xml' && !inner.has(a.slice(0, c))) { out.push({ level: 'error', code: 'undeclared_prefix', part, message: `${part}: the prefix of the attribute ${a} in <${el.name}> is not declared` }); return; }
    }
    for (const k of kids(el)) walk(k, inner);
  };
  walk(root, new Set(['xml']));
}

/** What a paragraph holds of its own, to tell changed paragraphs from the original ones. */
const signature = (p: XElem) => paraPieces(p).map((x) => (x.o !== undefined ? `[${x.o}]` : `${x.cp}:${x.t}`)).join('|') + `#${p.attrs.paraPrIDRef ?? ''}#${p.attrs.styleIDRef ?? ''}`;

function readXmlParts(zip: Zip, out: Problem[]): Map<string, XElem> {
  const roots = new Map<string, XElem>();
  for (const e of zip.entries) {
    let data: Uint8Array;
    try { data = entryData(zip, e); } catch (err) { out.push({ level: 'error', code: 'bad_entry', part: e.name, message: `${e.name}: ${(err as Error).message}` }); continue; }
    if (!/\.(xml|hpf|rdf)$/i.test(e.name)) continue;
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { out.push({ level: 'error', code: 'not_utf8', part: e.name, message: `${e.name} is not UTF-8` }); continue; }
    const bad = BAD_CHAR.exec(text);
    if (bad) out.push({ level: 'error', code: 'bad_char', part: e.name, message: `${e.name} holds the character U+${bad[0].charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}, which XML does not allow` });
    try {
      const root = parseXml(text).root;
      checkNamespaces(root, e.name, out);
      roots.set(e.name, root);
    } catch (err) {
      out.push({ level: 'error', code: 'bad_xml', part: e.name, message: `${e.name} is not well-formed XML: ${err instanceof XmlError ? err.message : String(err)}` });
    }
  }
  return roots;
}

function checkTable(tbl: XElem, part: string, out: Problem[]) {
  const where = `${part}: the table ${tbl.attrs.id ? `id ${tbl.attrs.id}` : ''}`.trim();
  const rows = Number(tbl.attrs.rowCnt);
  const cols = Number(tbl.attrs.colCnt);
  const trs = kidsNamed(tbl, 'tr');
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 1 || cols < 1) { out.push({ level: 'error', code: 'table_size', part, message: `${where} has no proper rowCnt and colCnt` }); return; }
  if (trs.length !== rows) out.push({ level: 'error', code: 'table_rows', part, message: `${where} says ${rows} rows but has ${trs.length}` });
  const grid: number[] = new Array(rows * cols).fill(0);
  trs.forEach((tr, ri) => {
    for (const tc of kidsNamed(tr, 'tc')) {
      const addr = kidsNamed(tc, 'cellAddr')[0]?.attrs ?? {};
      const span = kidsNamed(tc, 'cellSpan')[0]?.attrs ?? {};
      const r = Number(addr.rowAddr);
      const c = Number(addr.colAddr);
      const rs = Number(span.rowSpan ?? 1);
      const cs = Number(span.colSpan ?? 1);
      if (![r, c, rs, cs].every(Number.isInteger) || r < 0 || c < 0 || rs < 1 || cs < 1) { out.push({ level: 'error', code: 'cell_address', part, message: `${where} has a cell without a proper address or span` }); continue; }
      if (r + rs > rows || c + cs > cols) { out.push({ level: 'error', code: 'cell_outside', part, message: `${where} has a cell at row ${r}, column ${c} spanning ${rs} by ${cs}, outside ${rows} by ${cols}` }); continue; }
      if (r !== ri) out.push({ level: 'warning', code: 'cell_row', part, message: `${where} has a cell with row ${r} in row ${ri}` });
      if (!kidsNamed(tc, 'subList').length) out.push({ level: 'error', code: 'cell_text', part, message: `${where} has a cell at row ${r}, column ${c} without a text list` });
      for (let y = r; y < r + rs; y += 1) for (let x = c; x < c + cs; x += 1) grid[y * cols + x] += 1;
    }
  });
  const over = grid.findIndex((n) => n > 1);
  if (over >= 0) out.push({ level: 'error', code: 'table_overlap', part, message: `${where} has cells that overlap at row ${Math.floor(over / cols)}, column ${over % cols}` });
  const gap = grid.findIndex((n) => n === 0);
  if (gap >= 0) out.push({ level: 'error', code: 'table_gap', part, message: `${where} has no cell at row ${Math.floor(gap / cols)}, column ${gap % cols}` });
}

/**
 * Checks the file. With original, it also finds paragraphs that changed (their own text, formats or objects
 * are not in the original) and still have a line layout (hp:linesegarray), as a warning: lineseg_kept.
 */
export function validateHwpx(bytes: Uint8Array, opts: { original?: Uint8Array } = {}): Validation {
  const out: Problem[] = [];
  let zip: Zip;
  try { zip = readZip(bytes); } catch (err) { return { ok: false, problems: [{ level: 'error', code: 'bad_zip', message: `The ZIP package cannot be read: ${err instanceof ZipError ? err.message : String(err)}` }] }; }
  const first = [...zip.entries].sort((a, b) => a.localStart - b.localStart)[0];
  if (first?.name !== 'mimetype') out.push({ level: 'error', code: 'mimetype_first', message: `The first entry must be mimetype, not ${first?.name ?? 'nothing'}` });
  const mime = zip.entries.find((e) => e.name === 'mimetype');
  if (!mime) out.push({ level: 'error', code: 'mimetype_missing', message: 'There is no mimetype entry' });
  else {
    if (mime.method !== 0) out.push({ level: 'error', code: 'mimetype_compressed', part: 'mimetype', message: 'The mimetype entry must be stored without compression' });
    if (zip.bytes[mime.localStart + 28] || zip.bytes[mime.localStart + 29]) out.push({ level: 'warning', code: 'mimetype_extra', part: 'mimetype', message: 'The mimetype entry has an extra field' });
    try { if (new TextDecoder().decode(entryData(zip, mime)) !== MIMETYPE) out.push({ level: 'error', code: 'mimetype_value', part: 'mimetype', message: `mimetype must say ${MIMETYPE}` }); } catch { /* reported with the entries */ }
  }
  const names = new Set(zip.entries.map((e) => e.name));
  if (names.size !== zip.entries.length) out.push({ level: 'error', code: 'duplicate_entry', message: 'Two entries of the ZIP package have the same name' });
  const roots = readXmlParts(zip, out);

  // The package list.
  let hpf = 'Contents/content.hpf';
  const container = roots.get('META-INF/container.xml');
  const rootfile = container ? descendants(container, 'rootfile').find((r) => r.attrs['media-type'] === 'application/hwpml-package+xml') : undefined;
  if (rootfile?.attrs['full-path']) hpf = rootfile.attrs['full-path'];
  const hpfRoot = roots.get(hpf);
  const items = new Set<string>();
  if (!hpfRoot) out.push({ level: 'error', code: 'package_list', message: `There is no readable package list (${hpf})` });
  else {
    const dir = hpf.includes('/') ? hpf.slice(0, hpf.lastIndexOf('/') + 1) : '';
    for (const it of descendants(hpfRoot, 'item')) {
      items.add(it.attrs.id ?? '');
      const href = it.attrs.href ?? '';
      if (!names.has(href) && !names.has(dir + href)) out.push({ level: 'error', code: 'missing_item', part: hpf, message: `The package list names ${href}, which is not in the file` });
    }
    for (const r of descendants(hpfRoot, 'itemref')) if (!items.has(r.attrs.idref ?? '')) out.push({ level: 'error', code: 'missing_item', part: hpf, message: `The reading order names ${r.attrs.idref}, which is not in the package list` });
  }

  // Formats and references.
  const header = [...roots.entries()].find(([k]) => /(^|\/)header\.xml$/i.test(k));
  const ids: Record<string, Set<string>> = { charPr: new Set(), paraPr: new Set(), style: new Set(), borderFill: new Set(), item: items };
  if (!header) out.push({ level: 'error', code: 'no_header', message: 'There is no header.xml' });
  else {
    for (const kind of ['charPr', 'paraPr', 'style', 'borderFill']) {
      for (const el of descendants(header[1], kind)) {
        const id = el.attrs.id ?? '';
        if (ids[kind].has(id)) out.push({ level: 'error', code: 'duplicate_id', part: header[0], message: `header.xml has two ${kind} with id ${id}` });
        ids[kind].add(id);
      }
    }
    for (const list of descendants(header[1], 'refList').flatMap(kids)) {
      if (list.attrs.itemCnt === undefined) continue;
      const n = kids(list).length;
      if (Number(list.attrs.itemCnt) !== n) out.push({ level: 'error', code: 'item_count', part: header[0], message: `header.xml: ${list.local} says itemCnt ${list.attrs.itemCnt} but has ${n}` });
    }
  }
  const sections = [...roots.keys()].filter((k) => /(^|\/)section\d+\.xml$/i.test(k));
  const refParts = [...(header ? [header[0]] : []), ...sections, ...[...roots.keys()].filter((k) => /masterpage\d*\.xml$/i.test(k))];
  if (header) {
    for (const part of refParts) {
      const seen = new Set<string>();
      const walk = (el: XElem) => {
        for (const [a, v] of Object.entries(el.attrs)) {
          const kind = REFS[a];
          // an empty value and 4294967295 (all bits set) mean "none"
          if (!kind || v === '' || v === '4294967295' || ids[kind].has(v)) continue;
          const key = `${a}=${v}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ level: 'error', code: 'bad_ref', part, message: `${part}: <${el.name}> has ${a}="${v}", but there is no ${kind === 'item' ? 'package list item' : kind} with that id` });
        }
        for (const k of kids(el)) walk(k);
      };
      const root = roots.get(part);
      if (root) walk(root);
    }
  }

  // Tables and paragraphs.
  let before: Map<string, number> | null = null;
  if (opts.original) {
    before = new Map();
    try {
      const o = readZip(opts.original);
      for (const e of o.entries) {
        if (!/(^|\/)section\d+\.xml$/i.test(e.name)) continue;
        for (const p of descendants(parseXml(new TextDecoder().decode(entryData(o, e))).root, 'p')) {
          const s = `${e.name}\u0000${signature(p)}`;
          before.set(s, (before.get(s) ?? 0) + 1);
        }
      }
    } catch { before = null; }
  }
  for (const part of sections) {
    const root = roots.get(part)!;
    for (const tbl of descendants(root, 'tbl')) checkTable(tbl, part, out);
    let kept = 0;
    let empty = 0;
    for (const p of descendants(root, 'p')) {
      if (!kidsNamed(p, 'run').length) empty += 1;
      // only paragraphs with a line layout are matched: a copy without one (src.set) must not take the place of the original
      if (!before || !kidsNamed(p, 'linesegarray').length) continue;
      const s = `${part}\u0000${signature(p)}`;
      const n = before.get(s) ?? 0;
      if (n > 0) { before.set(s, n - 1); continue; }
      kept += 1;
    }
    if (empty) out.push({ level: 'warning', code: 'paragraph_no_run', part, message: `${part} has ${empty} paragraph${empty === 1 ? '' : 's'} without a run` });
    if (kept) out.push({ level: 'warning', code: 'lineseg_kept', part, message: `${part} has ${kept} changed paragraph${kept === 1 ? '' : 's'} that still ${kept === 1 ? 'has its' : 'have their'} old line layout (linesegarray)` });
  }
  return { ok: !out.some((p) => p.level === 'error'), problems: out };
}

/** Problems of after that before does not have (by code and message), for telling what a change broke. */
export function newProblems(before: Validation, after: Validation): Problem[] {
  const had = new Set(before.problems.map((p) => `${p.code}|${p.message}`));
  return after.problems.filter((p) => !had.has(`${p.code}|${p.message}`));
}
