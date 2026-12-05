// 표와 차트의 그리는 계산(docs/ko/plugins/table.md 6절). 표 하나의 열과 행, 차트 하나의 설정에서 SVG 그림을 만들고, 표를 CSV 글로 옮긴다.
// 이 파일은 타입 없는 보통 JavaScript 다. 논리(AI 가 보는 그림, SVG 와 PNG 저장, read_content 의 CSV 글)와 화면(ui/index.html 의 차트,
// CSV 저장)이 같은 글을 쓴다. build.mjs 가 아래 "chart:begin" 과 "chart:end" 사이를 화면 파일의 같은 표시 사이에 넣고, logic.test.ts 가
// 둘이 같은지 본다. 그림은 먼저 요소 나무(tcChartScene)로 만들고, 논리는 그것을 SVG 글(tcSvgText)로, 화면은 DOM 요소로 옮긴다. 그래서
// 화면에서 본 차트와 저장한 SVG 가 같은 계산에서 나온다. 시각(Date), Math.random, 전역 상태를 쓰지 않는다.

// chart:begin
const TC_KINDS = ['bar', 'hbar', 'line', 'area', 'pie', 'donut', 'scatter', 'bubble'];
const TC_TYPES = ['number', 'text', 'date', 'bool'];
// 색약에도 구분되는 여덟 색(Okabe-Ito 의 노랑을 뺀 여섯에 갈색과 남색을 더했다). 계열 차례로 쓰고 넘치면 돌려 쓴다
const TC_COLORS = ['#0072B2', '#E69F00', '#009E73', '#D55E00', '#CC79A7', '#56B4E9', '#8C6D1F', '#332288'];
// 그림의 기본 크기. 저장하는 SVG 와 PNG, AI 가 보는 그림은 이 크기다. 화면은 차트 칸의 크기(opts.width, opts.height)로 그려
// 글자가 늘거나 줄지 않는다. 이 크기에서는 눈금의 수와 배치가 크기를 받기 전과 같아 저장한 그림이 그대로다
const TC_SIZE = { width: 800, height: 480 };
// 받는 크기의 한도. 너무 작으면 그림 칸이 없어지고, 너무 크면 그릴 것이 쓸데없이 커진다
const TC_SIZE_MIN = { width: 240, height: 160 };
const TC_SIZE_MAX = { width: 4000, height: 3000 };
// 한도. 논리의 검사와 화면이 같은 값을 쓴다. 그림 하나가 1MB(코어의 출력 한도) 안에 들고 QuickJS 에서 2초 안에 그려지도록 정했다(13절)
const TC_LIMITS = {
  y: 8, // 차트 하나의 y 열
  series: 24, // 차트 하나의 계열(묶음 열의 값마다 나뉜 것까지). 넘는 계열은 그리지 않고 그림 아래에 적는다
  marks: 6000, // 차트 하나에 그리는 막대, 점, 조각. 넘으면 앞의 것만 그리고 적는다
  legend: 16, // 범례에 적는 항목
  dots: 1000, // 선과 영역 차트에서 점을 함께 그리는 점의 수. 넘으면 선만 그린다
  titles: 1500, // 막대와 점에 마우스를 올리면 뜨는 글(title)을 다는 수
};

const tcNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const tcRound = (v) => Math.round(v * 10) / 10;

// ---- 날짜 ----

const TC_DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?)?)?$/;

/** 그레고리력의 날짜를 1970-01-01 에서 잰 날 수로(Howard Hinnant 의 days_from_civil). */
function tcDays(y, m, d) {
  const yy = y - (m <= 2 ? 1 : 0);
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
/** tcDays 의 거꾸로. [연, 월, 일]. */
function tcCivil(days) {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}
const tcMonthDays = (y, m) => (m === 2 ? ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31);

/**
 * ISO 8601 날짜 글(2026, 2026-03, 2026-03-05, 2026-03-05T14:30, 초와 시간대까지)을 1970-01-01 00:00 UTC 에서 잰 밀리초로. 아니면 null.
 * 시간대가 없으면 UTC 로 본다.
 */
function tcDateValue(v) {
  if (typeof v !== 'string') return null;
  const m = TC_DATE.exec(v.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = m[2] ? Number(m[2]) : 1;
  const d = m[3] ? Number(m[3]) : 1;
  const h = m[4] ? Number(m[4]) : 0;
  const mi = m[5] ? Number(m[5]) : 0;
  const s = m[6] ? Number(m[6]) : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > tcMonthDays(y, mo) || h > 23 || mi > 59 || s > 59) return null;
  const frac = m[7] ? Number(`0.${m[7]}`) * 1000 : 0;
  let off = 0;
  if (m[8] && m[8] !== 'Z') {
    const z = /^([+-])(\d{2}):?(\d{2})$/.exec(m[8]);
    off = (z[1] === '-' ? -1 : 1) * (Number(z[2]) * 60 + Number(z[3])) * 60000;
  }
  return tcDays(y, mo, d) * 86400000 + h * 3600000 + mi * 60000 + s * 1000 + frac - off;
}
const tcPad = (n) => String(n).padStart(2, '0');
/** 밀리초를 날짜 글로. unit 은 year, month, day, hour, minute 이다. */
function tcDateText(ms, unit) {
  const days = Math.floor(ms / 86400000);
  const [y, m, d] = tcCivil(days);
  const rest = ms - days * 86400000;
  const h = Math.floor(rest / 3600000);
  const mi = Math.floor((rest % 3600000) / 60000);
  if (unit === 'year') return String(y);
  if (unit === 'month') return `${y}-${tcPad(m)}`;
  if (unit === 'day') return `${y}-${tcPad(m)}-${tcPad(d)}`;
  return `${tcPad(m)}-${tcPad(d)} ${tcPad(h)}:${tcPad(mi)}`;
}

// ---- 값 ----

/** 셀 값이 그 열의 종류에 맞는지. 빈 칸(null)은 맞는 것으로 본다. 글 열은 무엇이든 받는다. */
function tcValueOk(v, type) {
  if (v === null || v === undefined) return true;
  if (type === 'number') return tcNum(v) !== null;
  if (type === 'date') return tcDateValue(v) !== null;
  if (type === 'bool') return typeof v === 'boolean';
  return true;
}

/** 셀 값을 글로(표, CSV, 축의 이름). 빈 칸은 빈 글이다. */
function tcCellText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return String(v);
}

/** 정수 부분에 천 단위 쉼표를 넣는다. */
function tcGroup(text) {
  const neg = text.startsWith('-');
  const body = neg ? text.slice(1) : text;
  const dot = body.indexOf('.');
  const int = dot < 0 ? body : body.slice(0, dot);
  const frac = dot < 0 ? '' : body.slice(dot);
  let out = '';
  for (let i = 0; i < int.length; i += 1) {
    if (i > 0 && (int.length - i) % 3 === 0) out += ',';
    out += int[i];
  }
  return (neg ? '-' : '') + out + frac;
}

/**
 * 숫자를 사람이 읽는 글로. opts.step 이 있으면 그 간격에 맞는 자릿수로(축의 눈금), 없으면 넷째 자리까지. opts.compact 면 백만 이상을
 * 1.2M 처럼 줄인다. 아주 크거나 작은 수는 1.2e-7 처럼 적는다.
 */
function tcFormat(v, opts) {
  if (tcNum(v) === null) return '';
  const o = opts || {};
  if (v === 0) return '0';
  const abs = Math.abs(v);
  if (abs >= 1e21 || abs < 1e-6) return String(Number(v.toPrecision(4)));
  if (o.compact) {
    const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M']];
    for (const [k, word] of units) {
      if (abs >= k) {
        const step = o.step ? o.step / k : 0;
        const dec = step ? Math.max(0, Math.min(6, -Math.floor(Math.log10(step) + 1e-9))) : 2;
        return `${tcGroup(Number((v / k).toFixed(dec)).toString())}${word}`;
      }
    }
  }
  const dec = o.step ? Math.max(0, Math.min(10, -Math.floor(Math.log10(o.step) + 1e-9))) : Math.max(0, Math.min(10, 3 - Math.floor(Math.log10(abs))));
  const fixed = v.toFixed(dec);
  return tcGroup(String(Number(fixed)) === fixed ? fixed : String(Number(fixed)));
}

/** 보기 좋은 눈금(1, 2, 2.5, 5 의 10 거듭제곱 배). 범위가 0 이면 넓힌다. count 는 바라는 칸 수다. */
function tcNiceTicks(min, max, count) {
  const n = count || 5;
  let lo = tcNum(min) === null ? 0 : min;
  let hi = tcNum(max) === null ? 1 : max;
  if (lo > hi) [lo, hi] = [hi, lo];
  if (lo === hi) {
    const pad = lo === 0 ? 1 : Math.abs(lo) * 0.1;
    lo -= pad;
    hi += pad;
  }
  const raw = (hi - lo) / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  const a = Math.floor(lo / step + 1e-9);
  const b = Math.ceil(hi / step - 1e-9);
  const ticks = [];
  for (let i = a; i <= b && ticks.length < 60; i += 1) ticks.push(Number((i * step).toPrecision(12)));
  return { min: ticks[0], max: ticks[ticks.length - 1], step, ticks };
}

const TC_UNIT_RANK = { minute: 0, hour: 1, day: 2, month: 3, year: 4 };

/** 날짜 글의 정밀도: 2026 은 year, 2026-03 은 month, 2026-03-05 는 day, 시각까지 있으면 minute. 날짜가 아니면 null. */
function tcDatePrecision(v) {
  const m = typeof v === 'string' ? TC_DATE.exec(v.trim()) : null;
  return !m ? null : !m[2] ? 'year' : !m[3] ? 'month' : !m[4] ? 'day' : 'minute';
}

/**
 * 날짜 축의 눈금. 범위에 맞는 단위(해, 달, 날, 시, 분)를 고른다. floor 는 데이터의 정밀도로, 그보다 잘게 나누지 않는다(달마다의 값에
 * 날짜 눈금을 긋지 않는다). most 는 바라는 눈금의 많은 쪽 수다(기본 8, 그림이 넓으면 늘린다).
 */
function tcDateTicks(lo, hi, floor, most) {
  const n = most || 8;
  if (lo === hi) {
    lo -= 86400000;
    hi += 86400000;
  }
  const span = hi - lo;
  const day = 86400000;
  const ticks = [];
  let unit = span >= 365 * 3 * day ? 'year' : span >= 60 * day ? 'month' : span >= 3 * day ? 'day' : span >= day / 4 ? 'hour' : 'minute';
  if (floor && TC_UNIT_RANK[floor] > TC_UNIT_RANK[unit]) unit = floor;
  if (unit === 'year') {
    const [y0] = tcCivil(Math.floor(lo / day));
    const [y1] = tcCivil(Math.floor(hi / day));
    const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((s) => (y1 - y0) / s <= n) || 1000;
    for (let y = Math.ceil(y0 / step) * step; y <= y1 && ticks.length < 60; y += step) {
      const ms = tcDays(y, 1, 1) * day;
      if (ms >= lo && ms <= hi) ticks.push(ms);
    }
  } else if (unit === 'month') {
    const months = span / (30.44 * day);
    const step = [1, 2, 3, 6, 12].find((s) => months / s <= n) || 12;
    const [y0, m0] = tcCivil(Math.floor(lo / day));
    let k = y0 * 12 + (m0 - 1);
    k = Math.ceil(k / step) * step;
    for (; ticks.length < 60; k += step) {
      const ms = tcDays(Math.floor(k / 12), (k % 12) + 1, 1) * day;
      if (ms > hi) break;
      if (ms >= lo) ticks.push(ms);
    }
  } else if (unit === 'day') {
    const days = span / day;
    const step = [1, 2, 7, 14, 28].find((s) => days / s <= n) || Math.ceil(days / n / 28) * 28;
    const d0 = Math.ceil(lo / day);
    // 한 주 이상의 간격은 월요일에서 시작한다(1970-01-01 은 목요일이다)
    for (let d = step >= 7 ? d0 + ((4 - (d0 % 7) + 7) % 7) : d0; d * day <= hi && ticks.length < 60; d += step) ticks.push(d * day);
  } else {
    const hours = span / 3600000;
    const stepMs = unit === 'hour' ? ([1, 2, 3, 6, 12, 24].find((s) => hours / s <= n) || 24) * 3600000 : ([1, 5, 10, 15, 30, 60].find((s) => span / 60000 / s <= n) || 60) * 60000;
    for (let t = Math.ceil(lo / stepMs) * stepMs; t <= hi && ticks.length < 60; t += stepMs) ticks.push(t);
  }
  return { min: lo, max: hi, ticks, unit };
}

// ---- CSV ----

/**
 * 표를 CSV 글로. 머리 줄은 열 이름이다. 쉼표, 따옴표, 줄바꿈이 든 칸만 따옴표로 감싼다. opts.bom 이 거짓이 아니면 앞에 BOM 을 붙이고,
 * 줄 끝은 opts.eol(기본 CRLF)이다. 화면의 CSV 저장은 기본값으로, read_content 의 글은 BOM 없이 LF 로 쓴다.
 */
function tcCsv(columns, rows, opts) {
  const o = opts || {};
  const eol = o.eol === undefined ? '\r\n' : o.eol;
  const cell = (v) => {
    const s = tcCellText(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => cell(c.name)).join(',')];
  for (const r of rows) lines.push(columns.map((_, i) => cell(r[i] === undefined ? null : r[i])).join(','));
  return (o.bom === false ? '' : '\ufeff') + lines.join(eol) + eol;
}

// ---- 계열 ----

/** 글의 대강의 폭(px). 라틴 글자는 글자 크기의 0.58배, 넓은 글자(한글, 한자 등)는 1배로 본다. */
function tcTextWidth(s, size) {
  let w = 0;
  for (const ch of String(s)) w += ch.charCodeAt(0) > 0x2e7f ? 1 : 0.58;
  return w * size;
}
/** 폭 안에 들게 줄인 글. 줄이면 끝에 … 를 붙인다. */
function tcClip(s, width, size) {
  const text = String(s);
  if (tcTextWidth(text, size) <= width) return text;
  let out = '';
  for (const ch of text) {
    if (tcTextWidth(`${out}${ch}…`, size) > width) break;
    out += ch;
  }
  return `${out}…`;
}

/**
 * 차트가 그릴 계열. 표의 행(배열의 배열, 열의 차례)과 차트 설정에서 계열마다 점(row, cat 또는 x, y, size)을 만든다.
 * - mode: category(막대, 글 x 의 선과 영역, 쌓은 영역), continuous(숫자나 날짜 x 의 선과 영역, 산점도, 거품), slices(원, 도넛).
 * - 묶음 열(group)이 없으면 행마다 축의 칸 하나다. 있으면 x 값마다 칸 하나이고, 같은 칸과 계열에 행이 또 있으면 그리지 않고 repeats 에 센다.
 * - 빈 칸이나 숫자가 아닌 값은 그리지 않고 skipped 에 센다. 그리는 값은 바꾸지 않는다(합치거나 고르는 일은 AI 가 한다).
 */
function tcSeries(chart, table, rows) {
  const cols = (table && table.columns) || [];
  const at = new Map(cols.map((c, i) => [c.key, i]));
  const col = (k) => (typeof k === 'string' && at.has(k) ? { i: at.get(k), c: cols[at.get(k)] } : null);
  const kind = TC_KINDS.includes(chart.kind) ? chart.kind : 'bar';
  const xc = col(chart.x);
  const ys = (Array.isArray(chart.y) ? chart.y : []).map(col).filter(Boolean).slice(0, TC_LIMITS.y);
  const gc = kind === 'pie' || kind === 'donut' ? null : col(chart.group);
  const sc = kind === 'bubble' ? col(chart.size) : null;
  const out = { kind, mode: 'category', xType: xc ? xc.c.type : 'text', xPrecision: null, categories: [], series: [], skipped: 0, repeats: 0, droppedSeries: 0, droppedPoints: 0, problem: null };
  const list = Array.isArray(rows) ? rows : [];
  if (!xc) out.problem = `x column ${JSON.stringify(chart.x)} is not in the table`;
  else if (!ys.length) out.problem = 'the chart has no y column in the table';
  else if (kind === 'bubble' && !sc) out.problem = `size column ${JSON.stringify(chart.size)} is not in the table`;
  if (out.problem) return out;
  const xNum = (v) => (xc.c.type === 'date' ? tcDateValue(v) : tcNum(v));
  const continuous = kind === 'scatter' || kind === 'bubble' || ((kind === 'line' || kind === 'area') && !chart.stacked && (xc.c.type === 'number' || xc.c.type === 'date'));
  out.mode = kind === 'pie' || kind === 'donut' ? 'slices' : continuous ? 'continuous' : 'category';
  if (out.mode === 'slices') {
    const y = ys[0];
    const s = { id: y.c.key, label: y.c.name, column: y.c.key, group: null, points: [] };
    list.forEach((r, i) => {
      const v = tcNum(r[y.i]);
      if (v === null || v <= 0) out.skipped += 1;
      else s.points.push({ row: i, label: tcCellText(r[xc.i]), y: v });
    });
    out.series.push(s);
    return out;
  }
  // 표가 크면 차트마다 행을 다 훑으므로(논리는 2초 안에 차트 여럿을 센다) 행마다 새 객체를 덜 만들게 썼다
  const byId = new Map();
  const catOf = new Map();
  const make = (id, label, y, g) => {
    if (out.series.length >= TC_LIMITS.series) {
      out.droppedSeries += 1;
      return null;
    }
    const s = { id, label, column: y.c.key, group: g, points: [], at: gc ? new Map() : null };
    out.series.push(s);
    return s;
  };
  // 묶음 열이 없으면 계열은 y 열마다 하나로 정해져 있다
  const fixed = gc ? null : ys.map((y) => make(y.c.key, y.c.name, y, null));
  const slot = new Array(ys.length);
  const date = xc.c.type === 'date';
  for (let i = 0; i < list.length; i += 1) {
    const r = list[i];
    let cat = null;
    let x = null;
    if (out.mode === 'category') {
      if (gc) {
        const key = tcCellText(r[xc.i]);
        cat = catOf.get(key);
        if (cat === undefined) {
          cat = out.categories.length;
          catOf.set(key, cat);
          out.categories.push({ label: key, row: i });
        }
      } else {
        cat = out.categories.length;
        out.categories.push({ label: tcCellText(r[xc.i]), row: i });
      }
    } else {
      x = xNum(r[xc.i]);
      // 날짜 축은 데이터의 가장 잘게 적힌 정밀도보다 잘게 나누지 않는다. 날짜로 읽힌 글이라 길이로 정밀도를 안다(4 해, 7 달, 10 날)
      if (x !== null && date && out.xPrecision !== 'minute') {
        const n = r[xc.i].trim().length;
        const p = n === 4 ? 'year' : n === 7 ? 'month' : n === 10 ? 'day' : 'minute';
        if (out.xPrecision === null || TC_UNIT_RANK[p] < TC_UNIT_RANK[out.xPrecision]) out.xPrecision = p;
      }
    }
    if (gc) {
      const g = tcCellText(r[gc.i]) || '(empty)';
      for (let k = 0; k < ys.length; k += 1) {
        const y = ys[k];
        const id = ys.length === 1 ? g : `${y.c.key}:${g}`;
        let s = byId.get(id);
        if (s === undefined) {
          s = make(id, ys.length === 1 ? g : `${y.c.name} (${g})`, y, g);
          byId.set(id, s);
        }
        slot[k] = s;
      }
    }
    const targets = gc ? slot : fixed;
    for (let k = 0; k < ys.length; k += 1) {
      const s = targets[k];
      const v = tcNum(r[ys[k].i]);
      if (s === null) {
        if (v !== null) out.droppedPoints += 1;
        continue;
      }
      if (v === null || (out.mode === 'continuous' && x === null)) {
        out.skipped += 1;
        continue;
      }
      const p = { row: i, y: v };
      if (out.mode === 'category') {
        // 묶음 열이 없으면 행마다 칸이 따로라 겹치지 않는다
        if (s.at) {
          if (s.at.has(cat)) {
            out.repeats += 1;
            continue;
          }
          s.at.set(cat, p);
        }
        p.cat = cat;
      } else p.x = x;
      if (sc) {
        const size = tcNum(r[sc.i]);
        if (size === null || size < 0) {
          out.skipped += 1;
          continue;
        }
        p.size = size;
      }
      s.points.push(p);
    }
  }
  for (const s of out.series) {
    delete s.at;
    if (out.mode === 'continuous' && kind !== 'scatter' && kind !== 'bubble') {
      // 이미 x 차례면(흔하다) 정렬하지 않는다
      let sorted = true;
      for (let k = 1; k < s.points.length && sorted; k += 1) if (s.points[k].x < s.points[k - 1].x) sorted = false;
      if (!sorted) s.points.sort((a, b) => a.x - b.x || a.row - b.row);
    }
  }
  return out;
}

// ---- 그림 ----

/**
 * 선의 점 [x, y] 목록을 줄인다. 한 픽셀 칸(x 를 반올림한 값이 같은 이웃 점들)에서 처음, 가장 위, 가장 아래, 마지막 점만 남긴다.
 * 그림 크기에서는 보이는 선이 같고 SVG 글이 짧아진다(점이 수천 개인 선과 영역이 1MB 를 넘지 않게).
 */
function tcThin(pts) {
  if (pts.length <= 4) return pts;
  const out = [];
  let i = 0;
  while (i < pts.length) {
    const col = Math.round(pts[i][0]);
    let j = i;
    let lo = i;
    let hi = i;
    while (j + 1 < pts.length && Math.round(pts[j + 1][0]) === col) {
      j += 1;
      if (pts[j][1] < pts[lo][1]) lo = j;
      if (pts[j][1] > pts[hi][1]) hi = j;
    }
    let last = -1;
    for (const k of [i, Math.min(lo, hi), Math.max(lo, hi), j]) {
      if (k === last) continue;
      out.push(pts[k]);
      last = k;
    }
    i = j + 1;
  }
  return out;
}

const tcNode = (n, a, c) => ({ n, a: a || {}, c: c || [] });
const tcText = (x, y, text, a) => tcNode('text', { x: tcRound(x), y: tcRound(y), ...(a || {}) }, [String(text)]);
const tcColor = (chart, i) => {
  const given = Array.isArray(chart.colors) ? chart.colors[i] : null;
  return typeof given === 'string' && /^#[0-9a-fA-F]{6}$/.test(given) ? given : TC_COLORS[i % TC_COLORS.length];
};

/**
 * 차트 하나의 요소 나무. 요소는 { n: 이름, a: 속성, c: 자식(요소나 글) } 이다. 계열마다 묶음(g, class "tc-series", data-series 는 계열의
 * 차례)을 두고 그 안의 막대, 점, 조각에 data-row(표의 행 번호)를 단다. 범례 항목은 class "tc-legend" 와 data-series(원과 도넛은 data-row)다.
 * 화면은 이것으로 고른 것을 알아낸다. 계열의 차례에서 계열 id 로는 돌려주는 series 로 바꾼다(속성에 긴 글을 되풀이하지 않으려는 것이다).
 * opts: note(그림 아래에 적는 줄, 예: 큰 데이터의 보이는 부분), background("white" 가 기본, "none" 은 투명), width 와 height(그림의
 * 크기 px. 없으면 TC_SIZE 다. 화면은 차트 칸의 크기를 주어 글자가 늘거나 줄지 않게 한다). 눈금의 수는 크기에 맞춰 늘고 준다.
 * info 는 그린 것의 수와 그리지 않은 까닭이다(논리의 글과 화면이 쓴다).
 */
function tcChartScene(chart, table, rows, opts) {
  const o = opts || {};
  const size = (v, d, lo, hi) => (tcNum(v) === null ? d : Math.max(lo, Math.min(hi, Math.round(v))));
  const W = size(o.width, TC_SIZE.width, TC_SIZE_MIN.width, TC_SIZE_MAX.width);
  const H = size(o.height, TC_SIZE.height, TC_SIZE_MIN.height, TC_SIZE_MAX.height);
  // 눈금의 수. 기본 크기에서는 예전의 수(값 축 5, 숫자 x 축 6, 날짜 축 8)와 같다
  const ticksFor = (base, length, full, most) => Math.max(2, Math.min(most, Math.round((base * length) / full)));
  const data = tcSeries(chart, table, rows);
  const kids = [];
  const info = { marks: 0, capped: 0, skipped: data.skipped, repeats: data.repeats, droppedSeries: data.droppedSeries, droppedPoints: data.droppedPoints, problem: data.problem };
  const series = data.series.map((s) => ({ id: s.id, label: s.label }));
  if (o.background !== 'none') kids.push(tcNode('rect', { x: 0, y: 0, width: W, height: H, fill: '#ffffff' }));
  const title = typeof chart.title === 'string' && chart.title ? chart.title : chart.name || '';
  let top = 14;
  if (title) {
    kids.push(tcText(W / 2, 28, tcClip(title, W - 40, 17), { 'text-anchor': 'middle', 'font-size': 17, 'font-weight': 600, fill: '#1f2328' }));
    top = 46;
  }
  // 그림 아래의 줄: 주어진 줄, 그리지 않은 것
  const notes = [];
  if (typeof o.note === 'string' && o.note) notes.push(o.note);
  const points = data.series.reduce((a, s) => a + s.points.length, 0);
  // 선과 영역은 점이 많아도 선을 모두 그린다(tcThin 이 줄인다). 점 표시는 TC_LIMITS.dots 아래에서만 그린다
  const lines = data.kind === 'line' || data.kind === 'area';
  const limitMarks = lines ? Infinity : TC_LIMITS.marks;
  if (points > limitMarks) {
    info.capped = points - limitMarks;
    notes.push(`Drew the first ${tcGroup(String(limitMarks))} of ${tcGroup(String(points))} points`);
  }
  const left = [];
  if (data.skipped) left.push(`${tcGroup(String(data.skipped))} empty or not a number`);
  if (data.repeats) left.push(`${tcGroup(String(data.repeats))} repeat an x value in the same series`);
  if (data.droppedSeries) left.push(`${data.droppedSeries} series over ${TC_LIMITS.series}`);
  if (left.length) notes.push(`Not drawn: ${left.join(', ')}`);
  const bottomNotes = notes.length * 15;
  notes.forEach((t, i) => kids.push(tcText(12, H - 8 - (notes.length - 1 - i) * 15, tcClip(t, W - 24, 11), { 'font-size': 11, fill: '#5f6771' })));

  const finish = () => {
    const svg = tcNode('svg', { xmlns: 'http://www.w3.org/2000/svg', viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'font-family': 'system-ui, -apple-system, "Segoe UI", "Malgun Gothic", sans-serif', class: 'tc-chart' }, kids);
    return { svg, info, series };
  };
  const empty = (why) => {
    kids.push(tcText(W / 2, H / 2, tcClip(why, W - 40, 14), { 'text-anchor': 'middle', 'font-size': 14, fill: '#5f6771' }));
    return finish();
  };
  if (data.problem) return empty(`Cannot draw: ${data.problem}`);
  if (!points) return empty('No values to draw');

  // 범례: 계열이 둘 이상이거나 원과 도넛
  const slices = data.mode === 'slices';
  const legendItems = slices ? data.series[0].points.map((p, i) => ({ label: p.label || '(empty)', color: tcColor(chart, i), row: p.row })) : data.series.map((s, i) => ({ label: s.label, color: tcColor(chart, i), series: i }));
  const showLegend = slices || data.series.length > 1;
  let legendW = 0;
  if (showLegend) {
    // 낮은 그림에서는 아래로 넘치지 않을 만큼만 적는다(기본 크기에서는 TC_LIMITS.legend 그대로다)
    const room = Math.max(1, Math.floor((H - top - bottomNotes - 30) / 20));
    const shown = legendItems.slice(0, Math.min(TC_LIMITS.legend, room));
    legendW = Math.min(190, Math.max(80, ...shown.map((it) => tcTextWidth(it.label, 12) + 30)));
    const g = [];
    shown.forEach((it, i) => {
      const y = top + 4 + i * 20;
      g.push(tcNode('g', { class: 'tc-legend', ...(it.series !== undefined ? { 'data-series': it.series } : { 'data-row': it.row }) }, [
        tcNode('rect', { x: W - legendW - 8, y, width: 12, height: 12, rx: 2, fill: it.color }),
        tcText(W - legendW + 10, y + 10.5, tcClip(it.label, legendW - 22, 12), { 'font-size': 12, fill: '#1f2328' }),
      ]));
    });
    if (legendItems.length > shown.length) g.push(tcText(W - legendW - 8, top + 4 + shown.length * 20 + 10, `+${legendItems.length - shown.length} more`, { 'font-size': 11, fill: '#5f6771' }));
    kids.push(tcNode('g', {}, g));
  }
  const right = showLegend ? legendW + 20 : 20;
  const titles = points <= TC_LIMITS.titles;
  const short = (s) => (s.length > 60 ? `${s.slice(0, 60)}…` : s);
  let drawn = 0;
  const more = () => {
    if (drawn >= limitMarks) return false;
    drawn += 1;
    return true;
  };

  if (slices) {
    const s = data.series[0];
    const total = s.points.reduce((a, p) => a + p.y, 0);
    const cx = (W - right) / 2 + 10;
    const cy = top + (H - top - bottomNotes - 10) / 2;
    const r = Math.max(20, Math.min((W - right) / 2 - 30, (H - top - bottomNotes - 20) / 2));
    const inner = data.kind === 'donut' ? r * 0.56 : 0;
    const g = [];
    const labels = [];
    let a = -Math.PI / 2;
    const pt = (ang, rad) => `${tcRound(cx + rad * Math.cos(ang))} ${tcRound(cy + rad * Math.sin(ang))}`;
    const arc = (rad, big, sweep, ang) => `A${tcRound(rad)} ${tcRound(rad)} 0 ${big} ${sweep} ${pt(ang, rad)}`;
    s.points.forEach((p, i) => {
      if (!more()) return;
      const share = p.y / total;
      const b = a + share * Math.PI * 2;
      const big = share > 0.5 ? 1 : 0;
      let d;
      if (share >= 1 - 1e-9) {
        // 조각 하나가 전체다. 반원 둘로 그린다
        d = `M${pt(a, r)}${arc(r, 1, 1, a + Math.PI)}${arc(r, 1, 1, a)}Z`;
        if (inner) d += `M${pt(a, inner)}${arc(inner, 1, 0, a + Math.PI)}${arc(inner, 1, 0, a)}Z`;
      } else if (inner) d = `M${pt(a, r)}${arc(r, big, 1, b)}L${pt(b, inner)}${arc(inner, big, 0, a)}Z`;
      else d = `M${tcRound(cx)} ${tcRound(cy)}L${pt(a, r)}${arc(r, big, 1, b)}Z`;
      g.push(tcNode('path', { d, fill: tcColor(chart, i), 'data-row': p.row }, titles ? [tcNode('title', {}, [`${short(p.label || '(empty)')}: ${tcFormat(p.y)} (${tcFormat(share * 100, { step: 0.1 })}%)`])] : []));
      if (share >= 0.04) {
        const mid = (a + b) / 2;
        const lr = inner ? (r + inner) / 2 : r * 0.62;
        labels.push(tcText(cx + lr * Math.cos(mid), cy + lr * Math.sin(mid) + 4, `${tcFormat(share * 100, { step: share >= 0.1 ? 1 : 0.1 })}%`, { 'text-anchor': 'middle', 'font-size': 12, fill: '#ffffff', 'font-weight': 600, 'pointer-events': 'none' }));
      }
      a = b;
    });
    kids.push(tcNode('g', { class: 'tc-series', 'data-series': 0, stroke: '#ffffff', 'stroke-width': 1, 'fill-rule': 'evenodd' }, g), tcNode('g', {}, labels));
    info.marks = drawn;
    return finish();
  }

  // 축이 있는 차트. 값 축의 범위
  const horizontal = data.kind === 'hbar';
  const stacked = Boolean(chart.stacked) && (data.kind === 'bar' || data.kind === 'hbar' || data.kind === 'area') && data.mode === 'category';
  let vMin = Infinity;
  let vMax = -Infinity;
  if (stacked) {
    const stackTop = new Map();
    for (const s of data.series) {
      for (const p of s.points) {
        const cur = stackTop.get(p.cat) || { pos: 0, neg: 0 };
        if (p.y >= 0) {
          p.base = cur.pos;
          cur.pos += p.y;
          p.top = cur.pos;
        } else {
          p.base = cur.neg;
          cur.neg += p.y;
          p.top = cur.neg;
        }
        stackTop.set(p.cat, cur);
        vMin = Math.min(vMin, p.top, p.base);
        vMax = Math.max(vMax, p.top, p.base);
      }
    }
  } else {
    for (const s of data.series) {
      for (const p of s.points) {
        vMin = Math.min(vMin, p.y);
        vMax = Math.max(vMax, p.y);
      }
    }
  }
  const zero = data.kind === 'bar' || data.kind === 'hbar' || data.kind === 'area';
  if (zero) {
    vMin = Math.min(vMin, 0);
    vMax = Math.max(vMax, 0);
  }
  const vt = tcNiceTicks(vMin, vMax, horizontal ? ticksFor(5, W, TC_SIZE.width, 12) : ticksFor(5, H, TC_SIZE.height, 12));
  const compact = Math.max(Math.abs(vt.min), Math.abs(vt.max)) >= 1e6;
  const vLabel = (v) => tcFormat(v, { step: vt.step, compact });
  // 값 축의 범위. 0 에서 시작하지 않는 차트는 위아래를 조금 띄워 점이 가장자리에 붙지 않게 한다
  const vPad = zero ? 0 : (vt.max - vt.min) * 0.03;
  const vLo = vt.min - vPad;
  const vHi = vt.max + vPad;
  // x 값 축(산점도, 거품, 숫자나 날짜 x 의 선과 영역). 양끝을 조금 띄운다
  let xt = null;
  if (data.mode === 'continuous') {
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of data.series) {
      for (const p of s.points) {
        lo = Math.min(lo, p.x);
        hi = Math.max(hi, p.x);
      }
    }
    if (data.xType === 'date') {
      const pad = hi > lo ? (hi - lo) * 0.04 : 86400000;
      const d = tcDateTicks(lo - pad, hi + pad, data.xPrecision, ticksFor(8, W, TC_SIZE.width, 16));
      xt = { min: d.min, max: d.max, ticks: d.ticks, label: (v) => tcDateText(v, d.unit) };
    } else {
      const n = tcNiceTicks(lo, hi, ticksFor(6, W, TC_SIZE.width, 14));
      const cx = Math.max(Math.abs(n.min), Math.abs(n.max)) >= 1e6;
      const pad = (n.max - n.min) * 0.03;
      xt = { min: n.min - pad, max: n.max + pad, ticks: n.ticks, label: (v) => tcFormat(v, { step: n.step, compact: cx }) };
    }
  }
  const cats = data.categories;
  const catLabelW = horizontal ? Math.min(150, Math.max(30, ...cats.slice(0, 400).map((c) => tcTextWidth(c.label, 11)))) : 0;
  const valueLabelW = Math.max(...vt.ticks.map((v) => tcTextWidth(vLabel(v), 11)));
  const yLabel = typeof chart.yLabel === 'string' && chart.yLabel ? chart.yLabel : '';
  const xLabel = typeof chart.xLabel === 'string' && chart.xLabel ? chart.xLabel : '';
  const plot = {};
  plot.x = 12 + (yLabel ? 20 : 0) + (horizontal ? catLabelW + 8 : valueLabelW + 8);
  plot.y = top + 4;
  plot.w = W - plot.x - right;
  plot.h = H - plot.y - 26 - (xLabel ? 18 : 0) - bottomNotes;
  const axis = [];
  const ink = '#5f6771';
  // 값 축의 자리. 가로 막대는 가로가 값이다
  const vPos = (v) => (horizontal ? plot.x + ((v - vLo) / (vHi - vLo)) * plot.w : plot.y + plot.h - ((v - vLo) / (vHi - vLo)) * plot.h);
  for (const v of vt.ticks) {
    const p = tcRound(vPos(v));
    const line = v === 0 ? '#9aa1a9' : '#e6e8eb';
    if (horizontal) {
      axis.push(tcNode('line', { x1: p, y1: plot.y, x2: p, y2: plot.y + plot.h, stroke: line, 'stroke-width': 1 }));
      axis.push(tcText(p, plot.y + plot.h + 16, vLabel(v), { 'text-anchor': 'middle', 'font-size': 11, fill: ink }));
    } else {
      axis.push(tcNode('line', { x1: plot.x, y1: p, x2: plot.x + plot.w, y2: p, stroke: line, 'stroke-width': 1 }));
      axis.push(tcText(plot.x - 6, p + 4, vLabel(v), { 'text-anchor': 'end', 'font-size': 11, fill: ink }));
    }
  }
  // 칸 축이나 x 값 축
  const band = cats.length ? (horizontal ? plot.h : plot.w) / cats.length : 0;
  const catPos = (k) => (horizontal ? plot.y : plot.x) + band * (k + 0.5);
  const xPos = xt ? (v) => plot.x + (xt.max === xt.min ? 0.5 : (v - xt.min) / (xt.max - xt.min)) * plot.w : null;
  if (xt) {
    for (const v of xt.ticks) {
      const p = tcRound(xPos(v));
      axis.push(tcNode('line', { x1: p, y1: plot.y, x2: p, y2: plot.y + plot.h, stroke: '#f0f1f3', 'stroke-width': 1 }));
      axis.push(tcText(p, plot.y + plot.h + 16, xt.label(v), { 'text-anchor': 'middle', 'font-size': 11, fill: ink }));
    }
  } else if (cats.length) {
    const room = horizontal ? 14 : 56;
    const every = Math.max(1, Math.ceil(cats.length / Math.max(1, Math.floor((horizontal ? plot.h : plot.w) / room))));
    for (let k = 0; k < cats.length; k += every) {
      const p = catPos(k);
      if (horizontal) axis.push(tcText(plot.x - 6, p + 4, tcClip(cats[k].label, catLabelW, 11), { 'text-anchor': 'end', 'font-size': 11, fill: ink }));
      else axis.push(tcText(p, plot.y + plot.h + 16, tcClip(cats[k].label, Math.max(20, band * every - 4), 11), { 'text-anchor': 'middle', 'font-size': 11, fill: ink }));
    }
  }
  axis.push(tcNode('line', { x1: plot.x, y1: plot.y + plot.h, x2: plot.x + plot.w, y2: plot.y + plot.h, stroke: '#9aa1a9', 'stroke-width': 1 }));
  axis.push(tcNode('line', { x1: plot.x, y1: plot.y, x2: plot.x, y2: plot.y + plot.h, stroke: '#9aa1a9', 'stroke-width': 1 }));
  if (xLabel) axis.push(tcText(plot.x + plot.w / 2, plot.y + plot.h + 34, tcClip(xLabel, plot.w, 12), { 'text-anchor': 'middle', 'font-size': 12, fill: '#1f2328' }));
  if (yLabel) axis.push(tcText(16, plot.y + plot.h / 2, tcClip(yLabel, plot.h, 12), { 'text-anchor': 'middle', 'font-size': 12, fill: '#1f2328', transform: `rotate(-90 16 ${tcRound(plot.y + plot.h / 2)})` }));
  kids.push(tcNode('g', { class: 'tc-axis' }, axis));

  const xAt = ((table && table.columns) || []).findIndex((c) => c.key === chart.x);
  const xName = (p) => short(data.mode === 'category' ? cats[p.cat].label : tcCellText(rows[p.row][xAt]));
  const tip = (s, p) => (titles ? [tcNode('title', {}, [`${short(s.label)}: ${xName(p)}, ${tcFormat(p.y)}${p.size !== undefined ? `, size ${tcFormat(p.size)}` : ''}`])] : []);
  const groups = [];
  const zeroAt = vPos(Math.max(vt.min, Math.min(vt.max, 0)));
  if (data.kind === 'bar' || data.kind === 'hbar') {
    const gap = band > 4 ? band * 0.2 : 0;
    const n = stacked ? 1 : data.series.length;
    const sub = (band - gap) / n;
    data.series.forEach((s, si) => {
      const g = [];
      for (const p of s.points) {
        if (!more()) break;
        const from = stacked ? vPos(p.base) : zeroAt;
        const to = stacked ? vPos(p.top) : vPos(p.y);
        const start = (horizontal ? plot.y : plot.x) + band * p.cat + gap / 2 + (stacked ? 0 : sub * si);
        const len = Math.max(0.5, Math.abs(to - from));
        const a = horizontal
          ? { x: tcRound(Math.min(from, to)), y: tcRound(start), width: tcRound(len), height: tcRound(Math.max(0.5, sub)) }
          : { x: tcRound(start), y: tcRound(Math.min(from, to)), width: tcRound(Math.max(0.5, sub)), height: tcRound(len) };
        g.push(tcNode('rect', { ...a, 'data-row': p.row }, tip(s, p)));
      }
      groups.push(tcNode('g', { class: 'tc-series', 'data-series': si, fill: tcColor(chart, si) }, g));
    });
  } else if (data.kind === 'line' || data.kind === 'area') {
    const dots = points <= TC_LIMITS.dots;
    const fills = [];
    const paths = [];
    const px = (p) => (xt ? xPos(p.x) : catPos(p.cat));
    const line = (pts) => pts.map((q, i) => `${i ? 'L' : 'M'}${tcRound(q[0])} ${tcRound(q[1])}`).join('');
    data.series.forEach((s, si) => {
      const color = tcColor(chart, si);
      // 칸 축에서 빈 칸이 있으면 선을 끊는다
      const segs = [];
      let seg = [];
      for (const p of s.points) {
        if (!xt && seg.length && p.cat !== seg[seg.length - 1].cat + 1) {
          segs.push(seg);
          seg = [];
        }
        seg.push(p);
      }
      if (seg.length) segs.push(seg);
      let d = '';
      for (const sg of segs) d += line(tcThin(sg.map((p) => [px(p), vPos(stacked ? p.top : p.y)])));
      if (data.kind === 'area') {
        let f = '';
        for (const sg of segs) {
          const upper = line(tcThin(sg.map((p) => [px(p), vPos(stacked ? p.top : p.y)])));
          // 쌓지 않은 영역의 밑은 0 의 곧은 선이라 두 끝만 적는다
          const lower = stacked ? tcThin(sg.map((p) => [px(p), vPos(p.base)]).reverse()) : [[px(sg[sg.length - 1]), zeroAt], [px(sg[0]), zeroAt]];
          f += `${upper}${lower.map((q) => `L${tcRound(q[0])} ${tcRound(q[1])}`).join('')}Z`;
        }
        fills.push(tcNode('path', { class: 'tc-area', d: f, fill: color, 'fill-opacity': 0.22, 'data-series': si }));
      }
      paths.push(tcNode('path', { class: 'tc-line', d, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'data-series': si }));
    });
    groups.push(...fills, ...paths);
    if (dots) {
      data.series.forEach((s, si) => {
        const g = [];
        for (const p of s.points) {
          if (!more()) break;
          g.push(tcNode('circle', { cx: tcRound(xt ? xPos(p.x) : catPos(p.cat)), cy: tcRound(vPos(stacked ? p.top : p.y)), r: 3.5, 'data-row': p.row }, tip(s, p)));
        }
        groups.push(tcNode('g', { class: 'tc-series', 'data-series': si, fill: tcColor(chart, si), stroke: '#ffffff', 'stroke-width': 1 }, g));
      });
    }
  } else {
    // 산점도와 거품
    let sMax = 0;
    if (data.kind === 'bubble') for (const s of data.series) for (const p of s.points) sMax = Math.max(sMax, p.size);
    const r0 = points > 2000 ? 2.5 : 3.5;
    const bubble = data.kind === 'bubble';
    data.series.forEach((s, si) => {
      const g = [];
      for (const p of s.points) {
        if (!more()) break;
        const r = bubble ? (sMax > 0 ? 3 + Math.sqrt(p.size / sMax) * 25 : 3) : r0;
        g.push(tcNode('circle', { cx: tcRound(xPos(p.x)), cy: tcRound(vPos(p.y)), r: tcRound(r), 'data-row': p.row }, tip(s, p)));
      }
      const color = tcColor(chart, si);
      groups.push(tcNode('g', { class: 'tc-series', 'data-series': si, fill: color, 'fill-opacity': bubble ? 0.55 : 0.8, ...(bubble ? { stroke: color } : {}) }, g));
    });
  }
  kids.push(tcNode('g', { class: 'tc-marks' }, groups));
  info.marks = drawn;
  return finish();
}

/** 요소 나무를 SVG 글로. XML 에 쓰지 못하는 제어 글자는 뺀다. */
function tcEsc(s) {
  return String(s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function tcSvgText(node) {
  if (typeof node === 'string') return tcEsc(node);
  let attrs = '';
  for (const k of Object.keys(node.a)) if (node.a[k] !== null && node.a[k] !== undefined) attrs += ` ${k}="${tcEsc(node.a[k])}"`;
  if (!node.c.length) return `<${node.n}${attrs}/>`;
  let inner = '';
  for (const c of node.c) inner += tcSvgText(c);
  return `<${node.n}${attrs}>${inner}</${node.n}>`;
}

/** 차트 하나의 SVG 글(table.md 6절). */
function tcChartSvg(chart, table, rows, opts) {
  return tcSvgText(tcChartScene(chart, table, rows, opts).svg);
}
// chart:end

export {
  TC_KINDS,
  TC_TYPES,
  TC_COLORS,
  TC_SIZE,
  TC_LIMITS,
  tcNum,
  tcDays,
  tcCivil,
  tcDateValue,
  tcDateText,
  tcValueOk,
  tcCellText,
  tcGroup,
  tcFormat,
  tcNiceTicks,
  tcDatePrecision,
  tcDateTicks,
  tcCsv,
  tcTextWidth,
  tcClip,
  tcSeries,
  tcThin,
  tcChartScene,
  tcSvgText,
  tcChartSvg,
};
