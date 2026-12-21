// The reader, the writer and the checker of HWPX files, without the core.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync } from 'fflate';
import { entries, fixtureBytes, load, LOOKS, paraWith, textOf, withCellLooks, withPageBreaks, withParaLooks } from './fixture.ts';
import { type CellItem, fontKind, type Model, numberText, pageStarts, paraNumbers, type ParaItem, type TableItem } from './model.ts';
import { charFmtOf, HwpxError, openPackage, readModel } from './read.ts';
import { newProblems, validateHwpx } from './validate.ts';
import { DROP_LINESEGS, textXml, writeHwpx } from './write.ts';
import { atPath, parseXml, splice, withAttr, XmlError } from './xml.ts';
import { crc32, readZip, writeZip } from './zip.ts';
import { formatRange, setText } from '../text.ts';

const codes = (bytes: Uint8Array, original?: Uint8Array) => validateHwpx(bytes, { original }).problems.map((p) => p.code);
const reread = (bytes: Uint8Array) => readModel(openPackage(bytes), { file: 'file-1', name: 'x.hwpx' });
const clone = (m: Model): Model => JSON.parse(JSON.stringify(m));

test('XML: places of elements, entities, paths, and errors with a place', () => {
  const x = parseXml('<?xml version="1.0"?>\n<a:r xmlns:a="u" k=\'v&amp;w\'><a:p id="1">x &lt; y<a:b/></a:p><a:p id="2"/></a:r>');
  const p2 = atPath(x.root, 'p[1]')!;
  assert.equal(p2.attrs.id, '2');
  assert.equal(x.root.attrs.k, 'v&w');
  assert.equal(x.text.slice(p2.start, p2.end), '<a:p id="2"/>');
  const p1 = atPath(x.root, 'p[0]')!;
  assert.equal((p1.nodes[0] as { text: string }).text, 'x < y');
  assert.equal(x.text.slice(p1.openEnd, p1.closeStart), 'x &lt; y<a:b/>');
  for (const bad of ['<a><b></a></b>', '<a x=1/>', '<a x="1" x="2"/>', '<a>&nope;</a>', '<a/><b/>', 'text<a/>', '<!DOCTYPE a><a/>', '<a>']) {
    assert.throws(() => parseXml(bad), XmlError, bad);
  }
  assert.equal(withAttr('<hp:run charPrIDRef="0">', 'charPrIDRef', '12'), '<hp:run charPrIDRef="12">');
  assert.equal(withAttr('<hh:x a="1"/>', 'b', '"2"'), '<hh:x a="1" b="&quot;2&quot;"/>');
  assert.equal(splice('abcdef', 1, 5, [{ start: 3, end: 4, text: 'X' }, { start: 1, end: 2, text: '' }]), 'cXe');
  assert.equal(textXml('a\tb\nc & <d>\u00a0', 'hp'), 'a<hp:tab/>b<hp:lineBreak/>c &amp; &lt;d&gt;<hp:nbSpace/>');
});

test('ZIP: CRC and a copy with nothing changed is the same file', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const bytes = fixtureBytes();
  assert.deepEqual(writeZip(readZip(bytes), new Map()), bytes);
});

test('reading: sections, paragraphs with their formats, a table with merged cells, a picture, a footnote', () => {
  const { model } = load();
  const doc = model.items[model.doc!];
  assert.equal(doc.type, 'doc');
  if (doc.type !== 'doc') return;
  assert.equal(doc.sections.length, 2);
  assert.deepEqual(doc.bins, { BIN0001: { href: 'BinData/BIN0001.png', type: 'image/png' } });
  const [, mixed] = paraWith(model, '첫 문단');
  assert.deepEqual(mixed.runs.map((x) => [x.cp, x.t]), [['0', '첫 문단입니다. '], ['9', '굵은 글자'], ['10', ' 그리고 기울임'], ['11', ' 빨간색']]);
  assert.equal(doc.charPrs['9'].bold, true);
  assert.equal(doc.charPrs['10'].italic, true);
  assert.equal(doc.charPrs['11'].color, '#FF0000');
  assert.equal(textOf(paraWith(model, '탭')[1]), '탭\t다음과 줄\n바꿈이 있는 문단');
  const table = Object.values(model.items).find((x): x is TableItem => x.type === 'table')!;
  assert.deepEqual([table.rows, table.cols, table.cells.length], [3, 3, 7]);
  const spans = table.cells.map((c) => { const x = model.items[c] as CellItem; return `${x.row},${x.col} ${x.rowSpan}x${x.colSpan}`; });
  assert.deepEqual(spans, ['0,0 1x2', '0,2 1x1', '1,0 1x1', '1,1 1x1', '1,2 2x1', '2,0 1x1', '2,1 1x1']);
  const pic = Object.values(model.items).find((x) => x.type === 'pic');
  assert.deepEqual(pic && pic.type === 'pic' ? [pic.bin, pic.width, pic.height] : null, ['BIN0001', 5669, 4252]);
  const note = Object.values(model.items).find((x) => x.type === 'box');
  assert.equal(note?.type === 'box' && note.kind, 'footNote');
  assert.deepEqual(doc.kept, { autoNum: 1 });
});

test('reading how tables look: the border fills they use, widths, heights, margins, alignment and vertical text', () => {
  const { model } = load();
  const doc = model.items[model.doc!];
  assert.equal(doc.type, 'doc');
  if (doc.type !== 'doc') return;
  const solid = ['SOLID', 0.12, '#000000'];
  assert.deepEqual(doc.borderFills, { 3: { l: solid, r: solid, t: solid, b: solid } });
  const look = (id: string) => { const { type: _t, in: _i, src: _s, paras: _p, cells: _c, boxes: _b, ...rest } = model.items[id] as unknown as Record<string, unknown>; return rest; };
  assert.deepEqual(look('t0'), { rows: 3, cols: 3, bf: '3', w: 42520, pad: [510, 510, 141, 141] });
  assert.deepEqual(look('c0'), { row: 0, col: 0, rowSpan: 1, colSpan: 2, bf: '3', w: 28347, h: 282, va: 'center' });
  // a fill color, the kinds of lines, a gradation as one color, a line kind the screen does not know, and NONE left out
  const { bytes, model: m } = load(withCellLooks(LOOKS));
  const d = m.items[m.doc!];
  assert.deepEqual(d.type === 'doc' && d.borderFills, {
    3: { l: solid, r: solid, t: solid, b: solid },
    4: { fill: '#1F3864', r: ['DOT', 0.12, '#FF0000'], t: ['LONG_DASH', 0.4, '#2D629C'], b: ['DOUBLE_SLIM', 0.7, '#000000'] },
    5: { fill: '#808080', l: ['ZIGZAG', 0.5, '#000000'] },
  });
  assert.equal((m.items.c0 as CellItem).bf, '4');
  const { type: _t, in: _i, src: _s, paras: _p, ...vert } = m.items.c4 as CellItem;
  assert.deepEqual(vert, { row: 1, col: 2, rowSpan: 2, colSpan: 1, bf: '5', w: 14173, pad: [100, 200, 300, 400], h: 564, va: 'bottom', vert: true });
  // what the screen reads is not written: no change still gives the same file
  assert.deepEqual(writeHwpx(openPackage(bytes), m).bytes, bytes);
});

test('reading how paragraphs and characters look: only what the paragraphs use, numbers, bullets and fonts', () => {
  // the test file as it is: the two paragraph formats and the character formats its paragraphs use, nothing numbered
  const { model } = load();
  const plain = model.items[model.doc!];
  assert.equal(plain.type, 'doc');
  if (plain.type !== 'doc') return;
  assert.deepEqual(plain.paraLooks, { 0: { ls: ['PERCENT', 160] }, 10: { m: [0, 0, -1310], ls: ['PERCENT', 130] } });
  assert.deepEqual(Object.keys(plain.charLooks!), ['0', '3', '8', '9', '10', '11']);
  assert.deepEqual([plain.numberings, plain.bullets, plain.fonts], [{}, {}, ['함초롬바탕']]);
  // no paragraph is in the outline, so the sections do not carry its numbering
  assert.ok(Object.values(model.items).every((x) => x.type !== 'sec' || x.outline === undefined));
  const { bytes, model: m } = load(withParaLooks());
  const d = m.items[m.doc!];
  if (d.type !== 'doc') throw new Error('no doc');
  // the HwpUnitChar case as it is; a margin outside a switch halved; a percent of line spacing as it is
  assert.deepEqual(d.paraLooks, {
    0: { ls: ['PERCENT', 160] },
    10: { m: [0, 0, -1310], ls: ['PERCENT', 130] },
    20: { m: [1000, 500, -700], sp: [400, 200], ls: ['PERCENT', 200] },
    21: { ls: ['FIXED', 2000], hd: ['n', '2', 0] },
    22: { m: [0, 0, 300], ls: ['AT_LEAST', 1500], hd: ['n', '2', 1] },
    23: { m: [1000, 0, 0], ls: ['PERCENT', 130], hd: ['b', '1', 0] },
    24: { ls: ['BETWEEN_LINES', 600], hd: ['o', '0', 1] },
  });
  assert.equal(d.paraPrs['21'].align, 'DISTRIBUTE');
  // numbering 2 for the numbered paragraphs, and 1 for the outline of the sections; levels from 1, empty ones too
  assert.deepEqual(Object.keys(d.numberings!), ['1', '2']);
  assert.deepEqual(d.numberings!['2'], [['DIGIT', '^1.', 1], ['HANGUL_SYLLABLE', '^1-^2)', 3]]);
  assert.deepEqual(d.numberings!['1'].slice(7), [['CIRCLED_HANGUL_SYLLABLE', '^8', 1], ['HANGUL_JAMO', '', 1], ['ROMAN_SMALL', '', 1]]);
  assert.deepEqual(d.bullets, { 1: '●' });
  assert.deepEqual(Object.values(m.items).filter((x) => x.type === 'sec').map((x) => x.type === 'sec' && x.outline), ['1', '1']);
  // fonts once each, Hangul then Latin then substitutes; spacing, width, highlight, superscript and subscript
  assert.deepEqual(d.fonts, ['함초롬바탕', '휴먼명조', 'Times New Roman', '한컴바탕', '함초롬돋움']);
  assert.deepEqual(d.charLooks!['0'], { fn: [0] });
  assert.deepEqual(d.charLooks!['12'], { fn: [1, 2, 3], sp: -5, ra: 90, sh: '#FFFF00', va: 'sup' });
  assert.deepEqual(d.charLooks!['13'], { fn: [4], va: 'sub' });
  // the numbers in front, counted in document order: level 2 starts at 다 and starts again after each level 1
  assert.deepEqual(Object.fromEntries([...paraNumbers(m)].map(([id, n]) => [textOf(m.items[id] as ParaItem).slice(0, 6), n])), {
    '첫 문단입니': '1.', '특수 문자 ': '1-다)', '탭\t다음과 ': '1-라)', '칸 0-1': '●', '각주가 달린': '2.', '마지막 문단': '2-다)', '둘째 구역의': '가.',
  });
  // what the screen reads is not written: no change still gives the same file
  assert.deepEqual(writeHwpx(openPackage(bytes), m).bytes, bytes);
  assert.deepEqual(validateHwpx(bytes).problems, []);
});

test('number formats of Hangul, and digits for what is past a list', () => {
  const cases: Array<[string, number, string]> = [
    ['DIGIT', 12, '12'], ['CIRCLED_DIGIT', 3, '③'], ['CIRCLED_DIGIT', 21, '㉑'], ['ROMAN_CAPITAL', 14, 'XIV'], ['ROMAN_SMALL', 4, 'iv'],
    ['LATIN_CAPITAL', 28, 'AB'], ['LATIN_SMALL', 2, 'b'], ['HANGUL_SYLLABLE', 14, '하'], ['HANGUL_SYLLABLE', 15, '15'], ['CIRCLED_HANGUL_SYLLABLE', 1, '㉮'],
    ['HANGUL_JAMO', 3, 'ㄷ'], ['CIRCLED_HANGUL_JAMO', 2, '㉡'], ['HANGUL_PHONETIC', 10, '십'], ['IDEOGRAPH', 3, '三'], ['CIRCLED_IDEOGRAPH', 1, '㊀'], ['SOMETHING_NEW', 5, '5'],
  ];
  for (const [format, n, want] of cases) assert.equal(numberText(format, n), want, `${format} ${n}`);
  assert.deepEqual(['휴먼명조', '함초롬바탕', 'Batang', 'Times New Roman', '맑은 고딕', 'HY헤드라인M', 'Noto Sans KR', 'Arial'].map(fontKind), ['serif', 'serif', 'serif', 'serif', 'sans-serif', 'sans-serif', 'sans-serif', 'sans-serif']);
});

test('reading refuses HWP, other ZIP files and broken files with a reason', () => {
  const hwp = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
  assert.throws(() => openPackage(hwp), (e: unknown) => e instanceof HwpxError && e.reason === 'hwp' && /Convert it to HWPX first/.test(e.message));
  assert.throws(() => openPackage(new TextEncoder().encode('hello')), (e: unknown) => e instanceof HwpxError && e.reason === 'not_hwpx');
  const docx = zipSync({ mimetype: [new TextEncoder().encode('application/vnd.oasis.opendocument.text'), { level: 0 }] });
  assert.throws(() => openPackage(docx), (e: unknown) => e instanceof HwpxError && e.reason === 'not_hwpx');
  const zip = readZip(fixtureBytes());
  const broken = writeZip(zip, new Map([['Contents/section0.xml', new TextEncoder().encode('<hs:sec><hp:p></hs:sec>')]]));
  assert.throws(() => readModel(openPackage(broken), { file: 'f', name: 'n' }), (e: unknown) => e instanceof HwpxError && e.reason === 'bad_xml');
});

test('round trip: nothing changed gives the same file, byte for byte, and the checker finds nothing', () => {
  const { bytes, pkg, model } = load();
  const out = writeHwpx(pkg, model);
  assert.deepEqual(out.report, { changed: [], paragraphs: 0, charPrs: 0 });
  assert.deepEqual(out.bytes, bytes);
  const before = entries(bytes);
  const after = entries(out.bytes);
  assert.deepEqual([...after.keys()], [...before.keys()]);
  for (const [k, v] of before) assert.deepEqual(after.get(k), v, k);
  assert.deepEqual(validateHwpx(bytes).problems, []);
});

test('the checker finds a misplaced or compressed mimetype, broken XML, missing formats, broken tables and item counts', () => {
  const bytes = fixtureBytes();
  const all = entries(bytes);
  const enc = (s: string) => new TextEncoder().encode(s);
  const files = Object.fromEntries([...all].filter(([k]) => k !== 'mimetype'));
  assert.ok(codes(zipSync({ ...files, mimetype: [all.get('mimetype')!, { level: 0 }] })).includes('mimetype_first'));
  assert.ok(codes(zipSync({ mimetype: [all.get('mimetype')!, { level: 9 }], ...files })).includes('mimetype_compressed'));
  const zip = readZip(bytes);
  const sec = new TextDecoder().decode(all.get('Contents/section0.xml'));
  const head = new TextDecoder().decode(all.get('Contents/header.xml'));
  const swap = (part: string, text: string) => writeZip(zip, new Map([[part, enc(text)]]));
  assert.ok(codes(swap('Contents/section0.xml', sec.replace('</hs:sec>', ''))).includes('bad_xml'));
  assert.ok(codes(swap('Contents/section0.xml', sec.replace('charPrIDRef="9"', 'charPrIDRef="99"'))).includes('bad_ref'));
  assert.ok(codes(swap('Contents/section0.xml', sec.replace('binaryItemIDRef="BIN0001"', 'binaryItemIDRef="BIN0009"'))).includes('bad_ref'));
  assert.ok(codes(swap('Contents/section0.xml', sec.replace('colSpan="2"', 'colSpan="3"'))).includes('table_overlap'));
  assert.ok(codes(swap('Contents/section0.xml', sec.replace('colSpan="2"', 'colSpan="1"'))).includes('table_gap'));
  assert.ok(codes(swap('Contents/section0.xml', sec.replace('rowCnt="3"', 'rowCnt="4"'))).includes('table_rows'));
  assert.ok(codes(swap('Contents/section0.xml', sec.replace('<hp:t>마지막', '<hp:t>\u0001마지막'))).includes('bad_char'));
  assert.ok(codes(swap('Contents/section0.xml', sec.replace('<hp:t>마지막', '<zz:t>마지막').replace('마지막 문단입니다.</hp:t>', '마지막 문단입니다.</zz:t>'))).includes('undeclared_prefix'));
  assert.ok(codes(swap('Contents/header.xml', head.replace(/<hh:charProperties itemCnt="\d+"/, '<hh:charProperties itemCnt="3"'))).includes('item_count'));
});

/** Changes the model directly, writes, checks, and reads the result again. */
function edit(change: (m: Model) => void, opts = {}) {
  const { bytes, pkg, model } = load();
  const m = clone(model);
  change(m);
  const out = writeHwpx(pkg, m, opts);
  const v = validateHwpx(out.bytes, { original: bytes });
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  return { out, after: reread(out.bytes), before: entries(bytes), now: entries(out.bytes), problems: v.problems, original: bytes };
}

test('a changed paragraph is written again without its line layout; every other part stays byte for byte', () => {
  assert.equal(DROP_LINESEGS, true);
  const r = edit((m) => { const [id, p] = paraWith(m, '첫 문단'); m.items[id] = { ...p, runs: setText(p.runs, '첫 문단을 고쳤습니다. 굵은 글자 그리고 기울임 빨간색') }; });
  assert.deepEqual(r.out.report.changed, ['Contents/section0.xml', 'Preview/PrvText.txt']);
  for (const [k, v] of r.before) if (!r.out.report.changed.includes(k)) assert.deepEqual(r.now.get(k), v, k);
  const [, p] = paraWith(r.after, '첫 문단을');
  assert.deepEqual(p.runs.map((x) => [x.cp, x.t]), [['0', '첫 문단을 고쳤습니다. '], ['9', '굵은 글자'], ['10', ' 그리고 기울임'], ['11', ' 빨간색']]);
  const sec = new TextDecoder().decode(r.now.get('Contents/section0.xml'));
  const start = sec.indexOf('첫 문단을');
  const para = sec.slice(sec.lastIndexOf('<hp:p ', start), sec.indexOf('</hp:p>', start));
  assert.doesNotMatch(para, /linesegarray/);
  // the untouched paragraphs keep their layout, and the text outside the changed paragraph is the same text
  const old = new TextDecoder().decode(r.before.get('Contents/section0.xml'));
  assert.equal(sec.split('linesegarray').length, old.split('linesegarray').length - 2);
  assert.equal(sec.slice(0, sec.lastIndexOf('<hp:p ', start)), old.slice(0, sec.lastIndexOf('<hp:p ', start)));
  assert.ok(!r.problems.some((x) => x.code === 'lineseg_kept'));
  assert.match(new TextDecoder().decode(r.now.get('Preview/PrvText.txt')), /^HWPX 시험 문서\r\n첫 문단을 고쳤습니다/);
});

test('with dropLineSegs false the changed paragraph keeps its old line layout, and the checker says so', () => {
  const r = edit((m) => { const [id, p] = paraWith(m, '마지막'); m.items[id] = { ...p, runs: setText(p.runs, '마지막 문단을 바꿨습니다.') }; }, { dropLineSegs: false });
  const sec = new TextDecoder().decode(r.now.get('Contents/section0.xml'));
  const at = sec.indexOf('마지막 문단을 바꿨습니다.');
  assert.match(sec.slice(at, sec.indexOf('</hp:p>', at)), /<hp:linesegarray>/);
  assert.ok(r.problems.some((x) => x.code === 'lineseg_kept'));
});

test('a cell, a footnote and the second section change in place; tables and pictures around them stay', () => {
  const r = edit((m) => {
    for (const [start, text] of [['칸 1-1', '바뀐 칸'], ['각주의 글', '바뀐 각주'], ['Second section', 'Changed & <escaped>']] as const) {
      const [id, p] = paraWith(m, start);
      m.items[id] = { ...p, runs: setText(p.runs, text) };
    }
  });
  assert.equal(textOf(paraWith(r.after, '바뀐 칸')[1]), '바뀐 칸');
  assert.equal(textOf(paraWith(r.after, '바뀐 각주')[1]), '바뀐 각주');
  assert.equal(textOf(paraWith(r.after, 'Changed')[1]), 'Changed & <escaped>');
  assert.deepEqual([...r.out.report.changed].sort(), ['Contents/section0.xml', 'Contents/section1.xml', 'Preview/PrvText.txt']);
  const [, note] = paraWith(r.after, '바뀐 각주');
  assert.deepEqual(note.runs.map((x) => x.o ?? x.t), ['autoNum', '바뀐 각주']);
  const sec = new TextDecoder().decode(r.now.get('Contents/section0.xml'));
  const old = new TextDecoder().decode(r.before.get('Contents/section0.xml'));
  const pic = (s: string) => s.slice(s.indexOf('<hp:pic '), s.indexOf('</hp:pic>'));
  assert.equal(pic(sec), pic(old));
});

test('inserting and removing paragraphs, in a section and in a cell', () => {
  const r = edit((m) => {
    const [id, p] = paraWith(m, '특수 문자');
    const sec = m.items[p.in] as { paras: string[] };
    const fresh: ParaItem = { type: 'para', in: p.in, src: null, paraPr: p.paraPr, style: p.style, runs: [{ r: -1, at: -1, cp: '9', t: '새 문단\t탭' }] };
    m.items.n1 = fresh;
    sec.paras.splice(sec.paras.indexOf(id) + 1, 0, 'n1');
    const [gone] = paraWith(m, '마지막');
    sec.paras = sec.paras.filter((x) => x !== gone);
    delete m.items[gone];
    const [cellPara, cp] = paraWith(m, '칸 0-1');
    const cell = m.items[cp.in] as CellItem;
    cell.paras = cell.paras.filter((x) => x !== cellPara);
    delete m.items[cellPara];
  });
  const texts = Object.values(r.after.items).filter((x): x is ParaItem => x.type === 'para').map(textOf);
  assert.ok(texts.includes('새 문단\t탭'));
  assert.ok(!texts.includes('마지막 문단입니다.'));
  assert.ok(!texts.includes('칸 0-1'));
  const [, fresh] = paraWith(r.after, '새 문단');
  assert.equal(fresh.runs[0].cp, '9');
  const sec = new TextDecoder().decode(r.now.get('Contents/section0.xml'));
  assert.match(sec, /<hp:p id="1000000" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="9"><hp:t>새 문단<hp:tab\/>탭<\/hp:t><\/hp:run><\/hp:p>/);
});

test('a format change adds a new charPr to header.xml, copied from the one it starts from', () => {
  const r = edit((m) => {
    const d = m.items[m.doc!];
    const charPrs = d.type === 'doc' ? d.charPrs : {};
    const [id, p] = paraWith(m, '첫 문단');
    let runs = formatRange(p.runs, 0, 2, { bold: true, size: 14, color: '#0000FF', underline: true }, charPrs);
    runs = formatRange(runs, 9, 14, { bold: false, italic: true }, charPrs);
    m.items[id] = { ...p, runs };
  });
  assert.equal(r.out.report.charPrs, 2);
  const d = r.after.items[r.after.doc!];
  assert.equal(d.type, 'doc');
  if (d.type !== 'doc') return;
  const [, p] = paraWith(r.after, '첫 문단');
  const fmt = (cp: string) => { const c = d.charPrs[cp]; return [c.size, c.bold, c.italic, c.underline, c.color]; };
  assert.deepEqual(p.runs.map((x) => [x.t, ...fmt(x.cp)]), [
    ['첫 ', 14, true, false, true, '#0000FF'],
    ['문단입니다. ', 10, false, false, false, '#000000'],
    ['굵은 글자', 10, false, true, false, '#000000'],
    [' 그리고 기울임', 10, false, true, false, '#000000'],
    [' 빨간색', 10, false, false, false, '#FF0000'],
  ]);
  const head = new TextDecoder().decode(r.now.get('Contents/header.xml'));
  const n = Object.keys(d.charPrs).length;
  assert.match(head, new RegExp(`<hh:charProperties itemCnt="${n}">`));
  // the new formats keep the other values of the base (fonts, spacing) and the order of the schema
  const added = head.slice(head.indexOf(`<hh:charPr id="${n - 2}"`), head.indexOf('</hh:charProperties>'));
  assert.match(added, /<hh:offset [^>]*\/><hh:bold\/><hh:underline type="BOTTOM"/);
  assert.match(added, /<hh:offset [^>]*\/><hh:italic\/><hh:underline type="NONE"/);
  assert.match(added, /height="1400" textColor="#0000FF"/);
});

test('a misplaced or compressed mimetype is written again first and stored; nothing else changes', () => {
  const all = entries(fixtureBytes());
  const files = Object.fromEntries([...all].filter(([k]) => k !== 'mimetype'));
  for (const bad of [zipSync({ ...files, mimetype: [all.get('mimetype')!, { level: 0 }] }), zipSync({ mimetype: [all.get('mimetype')!, { level: 9 }], ...files })]) {
    const pkg = openPackage(bad);
    const out = writeHwpx(pkg, readModel(pkg, { file: 'f', name: 'n' }));
    assert.deepEqual(out.report.changed, ['mimetype']);
    assert.deepEqual(validateHwpx(out.bytes).problems, []);
    const a = entries(bad);
    const b = entries(out.bytes);
    for (const [k, v] of a) assert.deepEqual(b.get(k), v, k);
  }
});

test('a document that the checker finds fault with keeps those faults, and newProblems tells new faults from old ones', () => {
  const { bytes } = load();
  const zip = readZip(bytes);
  const sec = new TextDecoder().decode(entries(bytes).get('Contents/section0.xml'));
  const bad = writeZip(zip, new Map([['Contents/section0.xml', new TextEncoder().encode(sec.replace('charPrIDRef="11"', 'charPrIDRef="77"'))]]));
  const pkg = openPackage(bad);
  const m = readModel(pkg, { file: 'f', name: 'n' });
  const [id, p] = paraWith(m, '마지막');
  m.items[id] = { ...p, runs: setText(p.runs, 'X') };
  const out = writeHwpx(pkg, m).bytes;
  const before = validateHwpx(bad);
  const after = validateHwpx(out);
  assert.equal(before.ok, false);
  assert.deepEqual(newProblems(before, after), []);
});

test('a raw "<" in an attribute value, as Hangul writes in style names, is read', () => {
  const text = '<hh:styles xmlns:hh="h"><hh:style id="3" name="<표> 제목" engName="a>b"/></hh:styles>';
  const doc = parseXml(text);
  const style = doc.root.nodes[0] as { attrs: Record<string, string> };
  assert.equal(style.attrs.name, '<표> 제목');
  assert.equal(style.attrs.engName, 'a>b');
  assert.throws(() => parseXml('<a b="x"<c/>'), XmlError);
});

test('page breaks: read on the paragraphs of a section only; pages start there and at each section', () => {
  const bytes = withPageBreaks(['HWPX 시험 문서', '특수 문자', '칸 1-1', '각주의 글', 'Second section']);
  const { model } = load(bytes);
  const on = Object.entries(model.items).filter(([, x]) => x.type === 'para' && x.pageBreak).map(([, x]) => textOf(x as ParaItem).slice(0, 5));
  // a cell and a footnote can have the attribute too, but there it is not a page of the document
  assert.deepEqual(on, ['HWPX ', '특수 문자', 'Secon']);
  assert.equal(paraWith(model, '칸 1-1')[1].pageBreak, undefined);
  assert.equal(paraWith(model, '첫 문단')[1].pageBreak, undefined);
  const starts = [...pageStarts(model)].map(([id, n]) => [textOf(model.items[id] as ParaItem).slice(0, 5), n]);
  // the first paragraph of a section starts a page once, with or without the attribute
  assert.deepEqual(starts, [['HWPX ', 1], ['특수 문자', 2], ['', 3], ['Secon', 4]]);
  // nothing changed: the same file, byte for byte
  assert.deepEqual(writeHwpx(openPackage(bytes), model).bytes, bytes);
});

test('a page break alone changes only the pageBreak attribute of that paragraph and keeps its line layout', () => {
  const on = edit((m) => { const [id, p] = paraWith(m, '마지막'); m.items[id] = { ...p, pageBreak: true }; });
  assert.deepEqual(on.out.report, { changed: ['Contents/section0.xml', 'Preview/PrvText.txt'], paragraphs: 0, charPrs: 0 });
  for (const [k, v] of on.before) if (!on.out.report.changed.includes(k)) assert.deepEqual(on.now.get(k), v, k);
  const old = new TextDecoder().decode(on.before.get('Contents/section0.xml'));
  const sec = new TextDecoder().decode(on.now.get('Contents/section0.xml'));
  const at = old.lastIndexOf('<hp:p ', old.indexOf('>마지막'));
  const tag = old.slice(at, old.indexOf('>', at) + 1);
  assert.match(tag, /pageBreak="0"/);
  assert.equal(sec, old.slice(0, at) + tag.replace('pageBreak="0"', 'pageBreak="1"') + old.slice(at + tag.length));
  assert.equal(sec.split('linesegarray').length, old.split('linesegarray').length);
  assert.equal(paraWith(on.after, '마지막')[1].pageBreak, true);
  // and taken away again from a file that has it
  const bytes = withPageBreaks(['마지막']);
  const { pkg, model } = load(bytes);
  const m = clone(model);
  const [id, p] = paraWith(m, '마지막');
  m.items[id] = { ...p, pageBreak: false };
  const out = writeHwpx(pkg, m);
  assert.deepEqual(validateHwpx(out.bytes, { original: bytes }).problems, []);
  const back = new TextDecoder().decode(entries(out.bytes).get('Contents/section0.xml'));
  assert.equal(back, old);
  assert.equal(paraWith(reread(out.bytes), '마지막')[1].pageBreak, undefined);
});

test('a page break with a text change, and on a new paragraph, is written in the start tag', () => {
  const r = edit((m) => {
    const [id, p] = paraWith(m, '마지막');
    m.items[id] = { ...p, runs: setText(p.runs, '마지막 문단을 바꿨습니다.'), pageBreak: true };
    const [after, q] = paraWith(m, '특수 문자');
    const sec = m.items[q.in] as { paras: string[] };
    m.items.n1 = { type: 'para', in: q.in, src: null, paraPr: q.paraPr, style: q.style, runs: [{ r: -1, at: -1, cp: '0', t: '새 쪽' }], pageBreak: true };
    sec.paras.splice(sec.paras.indexOf(after) + 1, 0, 'n1');
  });
  const sec = new TextDecoder().decode(r.now.get('Contents/section0.xml'));
  const at = sec.lastIndexOf('<hp:p ', sec.indexOf('>마지막 문단을'));
  assert.match(sec.slice(at, sec.indexOf('>', at)), /pageBreak="1"/);
  assert.match(sec, /<hp:p id="1000000" paraPrIDRef="0" styleIDRef="0" pageBreak="1" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>새 쪽<\/hp:t>/);
  assert.equal(paraWith(r.after, '마지막')[1].pageBreak, true);
  assert.equal(paraWith(r.after, '새 쪽')[1].pageBreak, true);
});

test('strikeout: shape 3D and NONE show no line, a line shape does', () => {
  const fmt = (shape: string) => charFmtOf(parseXml(`<hh:charPr height="1000"><hh:strikeout shape="${shape}" color="#000000"/></hh:charPr>`).root, {}).strike;
  assert.equal(fmt('3D'), false);
  assert.equal(fmt('NONE'), false);
  assert.equal(fmt('SOLID'), true);
});
