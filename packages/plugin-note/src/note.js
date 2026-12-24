// 노트의 모양과 한도, 논리와 화면이 함께 쓰는 작은 계산(note-plugin-design 2절, 3절, 7절). 첨삭이 붙은 곳이 지금도 그 글인지(위치를 잃었는지),
// 차트가 그리는 표, 칸의 글. 타입 없는 보통 JavaScript 이고 시각, 난수, 전역 상태를 쓰지 않는다.

const NOTE_KINDS = ['text', 'heading', 'math', 'table', 'chart', 'image', 'divider'];
const NOTE_MARK_KINDS = ['replace', 'insert', 'delete', 'comment', 'underline', 'ink'];
const NOTE_MARK_STATES = ['open', 'accepted', 'dismissed'];
const NOTE_COLUMN_TYPES = ['number', 'text', 'date', 'bool'];
const NOTE_FILE_ID = /^file-[1-9][0-9]*$/;
/** 노트의 너비(px). 길이만 늘어난다. 적혀 있지 않은 노트(0.2.0 까지)는 800 이다. 400 은 휴대폰에서 볼 노트다(0.3.0, rawdev 2026-12-25). */
const NOTE_WIDTH = 800;
const NOTE_WIDTHS = [400, 800];
/** 노트 하나의 너비. 모르는 값은 800 으로 읽는다. */
const noteWidthOf = (note) => (note && note.width === 400 ? 400 : NOTE_WIDTH);
/** 본문이 시작하는 곳(px)과 블록의 너비(px). 블록의 왼쪽 위 x 0 은 쪽의 왼쪽 끝에서 pad 만큼 안쪽이다(screen/note.css 의 .note 여백). */
const noteFrame = (width) => { const pad = width === 400 ? 16 : 48; return { pad, block: width - 2 * pad }; };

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
  // 그림 층의 선(stroke record, 0.2.0). 노트 하나의 선, 선 하나의 점, 모든 선의 점, 조작 하나가 더하는 선
  drawStrokes: 1000,
  drawPoints: 500,
  drawPointsAll: 50000,
  drawPerStep: 100,
};

/** 그림 층. ai 는 AI 가, me 는 사람이 그린다(0.2.0, rawdev 2026-12-21). */
const NOTE_LAYERS = ['ai', 'me'];
/** 선을 그린 방식. free 는 끌어서 그린 선, lines 는 점을 하나씩 찍은 꺾은선이다. */
const NOTE_STROKE_MODES = ['free', 'lines'];
/** 선의 굵기(px)와 점의 범위(블록의 왼쪽 위에서 잰 px). 선은 블록 밖으로 나가도 된다. */
const NOTE_STROKE_WIDTH = { min: 0.5, max: 40 };
const NOTE_STROKE_RANGE = { x: [-800, 1600], y: [-20000, 20000] };

/** id 의 숫자로 견준다(sk2 가 sk10 앞). */
const noteIdNumber = (id) => Number(String(id).replace(/\D/g, '')) || 0;

/** 사람의 층(me)의 선에 1부터 번호를 준다. id 의 차례이고, 블록을 잃은 선도 번호를 지닌다. 화면의 작은 번호와 AI 가 읽는 글이 같다. */
function noteStrokeNumbers(strokes) {
  const mine = (strokes || []).filter((s) => s && s.layer === 'me').sort((a, b) => noteIdNumber(a.id) - noteIdNumber(b.id) || (a.id < b.id ? -1 : 1));
  return new Map(mine.map((s, i) => [s.id, i + 1]));
}

/** 점들을 둘러싼 [x, y, 너비, 높이]. 소수 한 자리로 맞춘다. */
function noteStrokeBox(points) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of points || []) {
    if (p[0] < x0) x0 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[0] > x1) x1 = p[0];
    if (p[1] > y1) y1 = p[1];
  }
  if (!(x1 >= x0)) return [0, 0, 0, 0];
  const r = (v) => Math.round(v * 10) / 10 || 0;
  return [r(x0), r(y0), r(x1 - x0), r(y1 - y0)];
}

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
  NOTE_WIDTHS,
  noteWidthOf,
  noteFrame,
  NOTE_LIMITS,
  NOTE_LAYERS,
  NOTE_STROKE_MODES,
  NOTE_STROKE_WIDTH,
  NOTE_STROKE_RANGE,
  noteIdNumber,
  noteStrokeNumbers,
  noteStrokeBox,
  noteCellText,
  noteRowText,
  noteColumnIndex,
  noteChartData,
  noteTcTable,
  noteAnchorState,
  noteUtf8Bytes,
};
