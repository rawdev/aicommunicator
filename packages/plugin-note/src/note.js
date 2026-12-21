// 노트의 모양과 한도, 논리와 화면이 함께 쓰는 작은 계산(note-plugin-design 2절, 3절, 7절). 첨삭이 붙은 곳이 지금도 그 글인지(위치를 잃었는지),
// 차트가 그리는 표, 칸의 글. 타입 없는 보통 JavaScript 이고 시각, 난수, 전역 상태를 쓰지 않는다.

const NOTE_KINDS = ['text', 'heading', 'math', 'table', 'chart', 'image', 'divider'];
const NOTE_MARK_KINDS = ['replace', 'insert', 'delete', 'comment', 'underline', 'ink'];
const NOTE_MARK_STATES = ['open', 'accepted', 'dismissed'];
const NOTE_COLUMN_TYPES = ['number', 'text', 'date', 'bool'];
const NOTE_FILE_ID = /^file-[1-9][0-9]*$/;
/** 노트의 너비(px). 길이만 늘어난다. */
const NOTE_WIDTH = 800;

/** 한도(rawdev 2026-12-21). bytes 는 블록과 첨삭의 내용을 JSON 으로 적은 UTF-8 바이트의 합이다. 그림은 작업 파일이라 들지 않는다. */
const NOTE_LIMITS = {
  blocks: 300,
  marks: 500,
  bytes: 1024 * 1024,
  columns: 100,
  rows: 2000,
  charts: 20,
  title: 200,
  text: 20000,
  tex: 5000,
  cell: 2000,
  caption: 300,
  alt: 500,
  columnName: 100,
  markText: 5000,
  comment: 2000,
  strokes: 20,
  strokePoints: 200,
};

/** 칸 값의 글. 빈 값은 빈 글이다. */
function noteCellText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  return String(v);
}

/** 표의 행 하나를 한 줄로. 첨삭이 붙은 행이 지금도 그 행인지 견줄 때 쓴다. */
const noteRowText = (row) => (Array.isArray(row) ? row.map(noteCellText).join(' | ') : '');

/** 열 이름의 차례. 없으면 -1 이다. */
const noteColumnIndex = (columns, name) => (Array.isArray(columns) ? columns.findIndex((c) => c && c.name === name) : -1);

/**
 * 차트가 그리는 데이터. 노트의 표를 가리키면(table) 그 표의, 아니면 차트 자신의 columns 와 rows 다. 가리킨 표가 없으면 null.
 * byId 는 블록 id 에서 블록 내용으로.
 */
function noteChartData(chart, byId) {
  if (!chart) return null;
  if (typeof chart.table === 'string') {
    const t = byId(chart.table);
    return t && t.kind === 'table' ? { columns: t.columns || [], rows: t.rows || [], from: chart.table } : null;
  }
  return { columns: chart.columns || [], rows: chart.rows || [], from: null };
}

/** aic.table 의 차트 계산(chart.js)이 받는 표. 열의 열쇠는 이름이다(노트에서 열 이름은 겹치지 않는다). */
function noteTcTable(columns) {
  return { columns: (columns || []).map((c) => ({ key: c.name, name: c.name, type: NOTE_COLUMN_TYPES.includes(c.type) ? c.type : 'text', ...(c.unit ? { unit: c.unit } : {}) })) };
}

/**
 * 첨삭이 붙은 곳의 지금 상태. { lost: false } 거나 { lost: true, now, why } 다. now 는 그 자리의 지금 글(있으면)이다.
 * 글이 바뀌어 붙은 글(quote)과 다르면 짐작하지 않고 위치를 잃었다고 한다.
 */
function noteAnchorState(block, anchor, byId) {
  if (!block) return { lost: true, why: 'the block is gone' };
  if (!anchor || typeof anchor !== 'object') return { lost: true, why: 'the place is not known' };
  if (anchor.gone) return { lost: true, why: 'its place was removed' };
  const at = anchor.at;
  if (at === 'block') return { lost: false };
  if (at === 'text' || at === 'math') {
    const src = at === 'math' ? block.tex : block.text;
    if (typeof src !== 'string') return { lost: true, why: 'the block has no text' };
    const now = src.slice(anchor.from, anchor.to);
    return now === anchor.quote ? { lost: false } : { lost: true, now, why: 'the text there changed' };
  }
  let data = null;
  if (at === 'cell' || at === 'row') data = block.kind === 'table' ? { columns: block.columns || [], rows: block.rows || [] } : null;
  else if (at === 'value') data = block.kind === 'chart' ? noteChartData(block, byId) : null;
  if (!data) return { lost: true, why: 'the data is gone' };
  const row = data.rows[anchor.row - 1];
  if (!row) return { lost: true, why: `row ${anchor.row} is gone` };
  if (at === 'row') {
    const now = noteRowText(row);
    return now === anchor.quote ? { lost: false } : { lost: true, now, why: 'the row changed' };
  }
  const c = noteColumnIndex(data.columns, anchor.column);
  if (c < 0) return { lost: true, why: `column ${JSON.stringify(anchor.column)} is gone` };
  const now = noteCellText(row[c]);
  return now === anchor.quote ? { lost: false } : { lost: true, now, why: 'the value changed' };
}

/** UTF-8 바이트 수. */
function noteUtf8Bytes(s) {
  let n = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i += 1; }
    else n += 3;
  }
  return n;
}

export {
  NOTE_KINDS,
  NOTE_MARK_KINDS,
  NOTE_MARK_STATES,
  NOTE_COLUMN_TYPES,
  NOTE_FILE_ID,
  NOTE_WIDTH,
  NOTE_LIMITS,
  noteCellText,
  noteRowText,
  noteColumnIndex,
  noteChartData,
  noteTcTable,
  noteAnchorState,
  noteUtf8Bytes,
};
