// 노트를 DOM 으로 그린다. 화면과 저장(HTML, PNG)이 같은 그리기를 쓴다. 글 블록은 src/inline.js 로 읽어 잎 조각마다 원문 자리(data-s, data-e)를
// 달아서, 사람이 끌어 고른 글자를 원문의 범위로 옮기고(sourceAt) 첨삭의 범위를 그린 글 위에 칠한다(wrapRange). 수식은 KaTeX, 차트는
// aic.table 의 차트 계산(packages/plugin-table/src/chart.js)을 그대로 쓴다. 그림은 작업 파일만 readFile 로 받은 data: 주소로 넣는다.
import { noteInline } from '../src/inline.js';
import { noteChartData, noteColumnIndex, noteCellText, noteTcTable } from '../src/note.js';
import { tcChartScene, tcSeries, tcSvgText } from '../../plugin-table/src/chart.js';
import { esc } from './dom.js';

/** 차트 그림의 크기(px). 노트의 안쪽 너비에 맞춘다. */
export const CHART_SIZE = { width: 720, height: 360 };
/** 너비 400 노트의 차트. 안쪽 너비(368px)로 그려야 글자가 작아지지 않는다. 범례가 있으면 그림이 좁아지지 않게 조금 크게 그려 줄인다. */
const CHART_400 = { width: 368, height: 250 };
const CHART_400_LEGEND = { width: 460, height: 300 };

const mathCache = new Map();
/** KaTeX 로 그린 수식. 그리지 못하면 { error } 다. trust 는 첨삭 칠하기(\htmlClass)에만 준다. */
export function mathHtml(tex, display, classes = false) {
  const key = `${display ? 'D' : 'I'}${classes ? 'C' : ''}${tex}`;
  const had = mathCache.get(key);
  if (had) return had;
  let out;
  const katex = globalThis.katex;
  if (!katex) out = { error: 'The math library did not load' };
  else {
    try {
      const trust = classes ? (c) => c.command === '\\htmlClass' : false;
      out = { html: katex.renderToString(tex, { displayMode: display, throwOnError: true, trust, strict: 'ignore', maxSize: 50, maxExpand: 1000 }) };
    } catch (e) {
      out = { error: String(e?.message ?? e).replace(/^KaTeX parse error: /, '') };
    }
  }
  if (mathCache.size > 3000) mathCache.clear();
  mathCache.set(key, out);
  return out;
}

/** 조각들을 HTML 로. withPos 면 잎 조각에 원문 자리를 단다(화면). 아니면 자리 없이 그린다(첨삭의 새 글). */
export function inlineHtml(tokens, withPos = true) {
  const at = (k) => (withPos ? ` data-s="${k.s}" data-e="${k.e}"` : '');
  let out = '';
  for (const k of tokens) {
    if (k.t === 'text') out += `<span class="t${k.e - k.s !== k.v.length ? ' x' : ''}"${at(k)}>${esc(k.v)}</span>`;
    else if (k.t === 'br') out += `<br${at(k)}>`;
    else if (k.t === 'code') out += `<code class="t c"${at(k)} data-n="${(k.e - k.s - k.v.length) / 2}">${esc(k.v)}</code>`;
    else if (k.t === 'math') {
      const m = mathHtml(k.tex, false);
      out += m.html ? `<span class="t m"${at(k)}>${m.html}</span>` : `<span class="t m err"${at(k)} title="${esc(m.error)}">${esc(`$${k.tex}$`)}</span>`;
    } else if (k.t === 'strong') out += `<strong>${inlineHtml(k.inner, withPos)}</strong>`;
    else if (k.t === 'em') out += `<em>${inlineHtml(k.inner, withPos)}</em>`;
    else if (k.t === 'link') out += `<span class="link" title="${esc(k.href)}">${inlineHtml(k.inner, withPos)}</span>`;
  }
  return out;
}

/** 표의 HTML. 행 번호는 1부터(머리 아래 첫 행이 1)다. */
function tableHtml(b) {
  const cols = b.columns ?? [];
  const head = `<tr><th class="rn"></th>${cols.map((c) => `<th data-col="${esc(c.name)}" class="${c.type === 'number' ? 'num' : ''}">${esc(c.name)}${c.unit ? `<span class="unit"> (${esc(c.unit)})</span>` : ''}</th>`).join('')}</tr>`;
  const body = (b.rows ?? []).map((r, i) => `<tr data-row="${i + 1}"><th class="rn" data-row="${i + 1}">${i + 1}</th>${cols.map((c, k) => `<td data-row="${i + 1}" data-col="${esc(c.name)}" class="${c.type === 'number' ? 'num' : ''}">${esc(noteCellText(r[k]))}</td>`).join('')}</tr>`).join('');
  return `<div class="tw"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
}

/** 차트의 SVG 와 계열마다의 열 이름. 계열의 차례는 그림의 data-series 와 같다. */
export function chartParts(b, byId, noteWidth = 800) {
  const data = noteChartData(b, byId);
  if (!data || !b.chart) return { svg: '', columns: [], problem: 'The chart has no data' };
  const table = noteTcTable(data.columns);
  const series = tcSeries(b.chart, table, data.rows).series;
  const columns = series.map((s) => s.column);
  // 좁은 차트의 제목은 그림 안에서 잘리므로 그림 위에 글로 둔다
  const narrow = noteWidth === 400;
  const size = !narrow ? CHART_SIZE : series.length > 1 || ['pie', 'donut'].includes(b.chart.kind) ? CHART_400_LEGEND : CHART_400;
  const scene = tcChartScene(narrow ? { ...b.chart, title: '' } : b.chart, table, data.rows, { width: size.width, height: size.height });
  return { svg: tcSvgText(scene.svg), columns, title: narrow ? b.chart.title ?? '' : '', problem: scene.info.problem };
}

const caption = (b) => (b.caption ? `<div class="cap">${esc(b.caption)}</div>` : '');

/**
 * 블록 하나의 HTML. width 는 노트의 너비(400 이면 차트를 좁게 그린다), pics 는 파일 id 에서 data: 주소로(없으면 자리만), byId 는 블록 id 에서 내용으로, files 는 파일의 사실이다.
 * 수식 블록에 첨삭이 있으면 mathParts 의 [{ id, from, to }] 로 그 부분을 \htmlClass 로 감싼다(못 그리면 수식 전체를 칠한다).
 */
export function blockHtml(b, ctx) {
  const at = `data-block="${esc(b.id)}"`;
  switch (b.kind) {
    case 'heading': {
      const lv = [1, 2, 3].includes(b.level) ? b.level : 1;
      return `<h${lv} class="nb nb-heading" ${at}>${inlineHtml(noteInline(b.text ?? ''))}</h${lv}>`;
    }
    case 'text':
      return `<p class="nb nb-text" ${at}>${inlineHtml(noteInline(b.text ?? ''))}</p>`;
    case 'math': {
      const parts = (ctx.mathParts?.get(b.id) ?? []).slice().sort((x, y) => y.from - x.from);
      let tex = b.tex ?? '';
      let marked = false;
      if (parts.length) {
        // 뒤에서부터 감싸야 앞의 자리가 바뀌지 않는다. 겹치는 부분은 건너뛴다
        let last = Infinity;
        for (const p of parts) {
          if (p.to > last || p.from >= p.to) continue;
          tex = `${tex.slice(0, p.from)}\\htmlClass{nmk nmk-${p.id}}{${tex.slice(p.from, p.to)}}${tex.slice(p.to)}`;
          last = p.from;
        }
        marked = true;
      }
      let m = marked ? mathHtml(tex, true, true) : mathHtml(b.tex ?? '', true);
      let whole = false;
      if (marked && m.error) {
        m = mathHtml(b.tex ?? '', true);
        whole = !m.error;
      }
      const body = m.html ?? `<div class="err-msg">${esc(m.error)}</div><pre>${esc(b.tex ?? '')}</pre>`;
      return `<div class="nb nb-math${m.error ? ' err' : ''}${whole ? ' nmk-whole' : ''}" ${at}${m.error ? ` data-error="${esc(m.error)}"` : ''}><div class="mb">${body}</div>${caption(b)}</div>`;
    }
    case 'table':
      return `<div class="nb nb-table" ${at}>${tableHtml(b)}${caption(b)}</div>`;
    case 'chart': {
      const c = chartParts(b, ctx.byId, ctx.width);
      return `<div class="nb nb-chart" ${at} data-columns="${esc(JSON.stringify(c.columns))}">${c.title ? `<div class="ct">${esc(c.title)}</div>` : ''}<div class="cw">${c.svg}</div>${c.problem ? `<div class="err-msg">${esc(c.problem)}</div>` : ''}${caption(b)}</div>`;
    }
    case 'image': {
      const url = ctx.pics?.get(b.file);
      const f = ctx.files?.[b.file];
      const w = b.width ? ` style="width:${Math.round(b.width)}px"` : '';
      const pic = url ? `<img src="${esc(url)}" alt="${esc(b.alt ?? '')}"${w}>` : `<span class="pic-note">${esc(b.alt || b.file)}${f?.missing ? ` (${esc(b.file)} is not a file of this work)` : ''}</span>`;
      return `<figure class="nb nb-image" ${at} data-file="${esc(b.file)}">${pic}${b.caption ? `<figcaption class="cap">${esc(b.caption)}</figcaption>` : ''}</figure>`;
    }
    case 'divider':
      return `<div class="nb nb-divider" ${at}><hr></div>`;
    default:
      return '';
  }
}

/** 노트 전체의 HTML(제목과 블록). */
export function noteHtml(model, ctx) {
  const title = model.title ? `<h1 class="nt-title">${esc(model.title)}</h1>` : '';
  return `${title}${model.blocks.map((b) => blockHtml(b, ctx)).join('')}`;
}

// ---- 원문 자리와 DOM 자리 ----

const leafOf = (n, root) => {
  const e = n instanceof Element ? n : n?.parentElement;
  const leaf = e?.closest('[data-s]');
  return leaf && root.contains(leaf) ? leaf : null;
};
const S = (leaf) => Number(leaf.dataset.s);
const E = (leaf) => Number(leaf.dataset.e);
/** 잎이 원문 글자와 하나씩 맞는가(이스케이프, 수식, 줄 바꿈이 아님). 코드는 앞뒤 ` 만큼 밀린다. */
const plainLeaf = (leaf) => leaf.classList.contains('t') && !leaf.classList.contains('x') && !leaf.classList.contains('m') && leaf.tagName !== 'BR';

/** 잎 안의 원문 글자(첨삭이 넣은 새 글과 번호는 뺀다). */
function ownTexts(leaf) {
  const out = [];
  const walk = document.createTreeWalker(leaf, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (!n.parentElement?.closest('.mk-new, .mk-n')) out.push(n);
  return out;
}

/** 잎 안의 자리(node, offset) 앞에 있는 원문 글자의 수. */
function countBefore(leaf, node, offset) {
  const point = document.createRange();
  point.setStart(node, offset);
  let n = 0;
  for (const tn of ownTexts(leaf)) {
    if (tn === node) return n + offset;
    // 글 조각의 끝이 그 자리 앞(같은 자리 포함)이면 모두 센다
    const end = document.createRange();
    end.setStart(tn, tn.length);
    if (end.compareBoundaryPoints(Range.START_TO_START, point) <= 0) n += tn.length;
    else break;
  }
  return n;
}

/**
 * DOM 의 자리(node, offset)를 블록 원문의 자리로. side 는 'start' 나 'end' 다. 잎 밖이면 가장 가까운 잎의 앞이나 뒤로 붙인다.
 * root 는 블록 요소(또는 수식의 원문 띠)다.
 */
export function sourceAt(root, node, offset, side) {
  const leaf = leafOf(node, root);
  if (leaf) {
    if (!plainLeaf(leaf)) {
      if (leaf.tagName === 'CODE') {
        const n = Number(leaf.dataset.n) || 0;
        return S(leaf) + n + Math.min(countBefore(leaf, node, offset), E(leaf) - S(leaf) - 2 * n);
      }
      return side === 'start' ? S(leaf) : E(leaf);
    }
    return S(leaf) + Math.min(countBefore(leaf, node, offset), E(leaf) - S(leaf));
  }
  // 잎 밖: 그 자리 뒤의 첫 잎(start) 또는 앞의 마지막 잎(end)
  const leaves = [...root.querySelectorAll('[data-s]')];
  if (side === 'start') {
    for (const l of leaves) {
      const r = document.createRange();
      r.selectNode(l);
      if (r.comparePoint(node, offset) <= 0) return S(l);
    }
    return leaves.length ? E(leaves[leaves.length - 1]) : 0;
  }
  for (let i = leaves.length - 1; i >= 0; i -= 1) {
    const r = document.createRange();
    r.selectNode(leaves[i]);
    if (r.comparePoint(node, offset) >= 0) return E(leaves[i]);
  }
  return leaves.length ? S(leaves[0]) : 0;
}

/** 원문의 자리를 DOM 의 자리로(고른 글자의 네모를 그릴 때). */
export function domAt(root, x, side) {
  const leaves = [...root.querySelectorAll('[data-s]')];
  for (const leaf of leaves) {
    const s = S(leaf);
    const e = E(leaf);
    if (x < s || x > e || (x === e && side === 'start' && leaf !== leaves[leaves.length - 1])) continue;
    if (plainLeaf(leaf) || leaf.tagName === 'CODE') {
      let k = x - s - (leaf.tagName === 'CODE' ? Number(leaf.dataset.n) || 0 : 0);
      for (const tn of ownTexts(leaf)) {
        if (k <= tn.length) return [tn, Math.max(0, k)];
        k -= tn.length;
      }
    }
    const r = document.createRange();
    r.selectNode(leaf);
    return x <= s || side === 'start' ? [r.startContainer, r.startOffset] : [r.endContainer, r.endOffset];
  }
  const last = leaves[leaves.length - 1];
  if (!last) return [root, 0];
  const r = document.createRange();
  r.selectNode(last);
  return [r.endContainer, r.endOffset];
}

/**
 * 원문 범위 [from, to) 의 보이는 글자를 make() 가 만든 요소로 감싼다. 감싼 요소들을 돌려준다. 수식과 이스케이프 같은 쪼갤 수 없는 잎은
 * 통째로 감싼다. 앞의 첨삭이 이미 글을 나누었어도 원문 글자만 센다.
 */
export function wrapRange(root, from, to, make) {
  const out = [];
  for (const leaf of [...root.querySelectorAll('[data-s]')]) {
    const s = S(leaf);
    const e = E(leaf);
    if (e <= from || s >= to) continue;
    if (!plainLeaf(leaf) && leaf.tagName !== 'CODE') {
      const m = make();
      leaf.before(m);
      m.append(leaf);
      out.push(m);
      continue;
    }
    let pos = s + (leaf.tagName === 'CODE' ? Number(leaf.dataset.n) || 0 : 0);
    for (const tn of ownTexts(leaf)) {
      const a = Math.max(0, from - pos);
      const b = Math.min(tn.length, to - pos);
      pos += tn.length;
      if (b <= a) continue;
      const mid = a > 0 ? tn.splitText(a) : tn;
      if (b - a < mid.length) mid.splitText(b - a);
      const m = make();
      mid.before(m);
      m.append(mid);
      out.push(m);
    }
  }
  return out;
}

/** 표 칸, 행, 차트 값의 요소. */
export const cellEl = (blockEl, row, column) => [...blockEl.querySelectorAll(`td[data-row="${row}"]`)].find((x) => x.dataset.col === column) ?? null;
export const rowEl = (blockEl, row) => blockEl.querySelector(`tr[data-row="${row}"]`);
export const columnEls = (blockEl, column) => [...blockEl.querySelectorAll('td[data-col], th[data-col]')].filter((x) => x.dataset.col === column);
/** 차트에서 행(1부터)과 열의 그림 요소(막대, 점, 조각). */
export function valueEls(blockEl, row, column) {
  let cols = [];
  try { cols = JSON.parse(blockEl.dataset.columns || '[]'); } catch { cols = []; }
  const out = [];
  for (const g of blockEl.querySelectorAll('.tc-series[data-series]')) {
    if (cols[Number(g.getAttribute('data-series'))] !== column) continue;
    for (const n of g.querySelectorAll(`[data-row="${row - 1}"]`)) out.push(n);
  }
  return out;
}
/** 차트에서 누른 요소의 { row, column }(row 는 1부터). */
export function valueAt(blockEl, target) {
  const mark = target.closest('[data-row]');
  const g = target.closest('.tc-series[data-series]');
  if (!mark || !g || !blockEl.contains(g)) return null;
  let cols = [];
  try { cols = JSON.parse(blockEl.dataset.columns || '[]'); } catch { cols = []; }
  const column = cols[Number(g.getAttribute('data-series'))];
  const row = Number(mark.getAttribute('data-row')) + 1;
  return typeof column === 'string' && Number.isInteger(row) && row >= 1 ? { row, column } : null;
}

export { noteColumnIndex };
