// 첨삭을 그린 노트 위에 칠하고 오른쪽 여백에 카드로 보인다. 화면과 저장(HTML, PNG)이 같은 것을 쓴다. 위치를 잃은 첨삭(note.js 의
// noteAnchorState)은 본문에 칠하지 않고 카드에만 그 까닭을 적는다. 닫힌 첨삭(받아들임, 버림)은 칠하지 않는다.
import { noteInline } from '../src/inline.js';
import { cellEl, columnEls, inlineHtml, mathHtml, rowEl, valueEls, wrapRange } from './render.js';
import { el, esc } from './dom.js';
import { t } from './lang.js';

/** 첨삭 종류의 이름(화면 글). */
export const KIND_LABEL = {
  replace: () => t('Replace'),
  insert: () => t('Insert'),
  delete: () => t('Delete'),
  comment: () => t('Comment'),
  underline: () => t('Underline'),
  ink: () => t('Drawing'),
};

/** 열린 첨삭에 1부터 번호를 준다. 본문의 작은 번호와 카드의 번호가 같다. */
export function numberMarks(marks, blocks = []) {
  // 읽는 차례대로 번호를 준다: 블록의 차례, 블록 안에서는 글자 위치나 행, 같으면 단 차례
  const at = new Map(blocks.map((b, i) => [b.id, i]));
  const key = (m) => m.anchor?.from ?? m.anchor?.row ?? -1;
  const open = marks.map((m, i) => ({ m, i })).filter((x) => x.m.state === 'open');
  open.sort((x, y) => (at.get(x.m.block) ?? 1e9) - (at.get(y.m.block) ?? 1e9) || key(x.m) - key(y.m) || x.i - y.i);
  const n = new Map();
  open.forEach((x, k) => n.set(x.m.id, k + 1));
  return n;
}

/** 수식 블록마다 칠할 부분. render.js 의 blockHtml 이 \htmlClass 로 감싼다. */
export function mathParts(marks) {
  const out = new Map();
  for (const m of marks) {
    if (m.state !== 'open' || m.lost || m.anchor?.at !== 'math') continue;
    if (!out.has(m.block)) out.set(m.block, []);
    out.get(m.block).push({ id: m.id, from: m.anchor.from, to: m.anchor.to });
  }
  return out;
}

const badge = (m, n) => el('sup', { class: 'mk-n', 'data-mark': m.id, title: `${KIND_LABEL[m.kind]?.() ?? m.kind} ${n}` }, String(n));
const newText = (text) => {
  const ins = document.createElement('ins');
  ins.className = 'mk-new';
  ins.innerHTML = inlineHtml(noteInline(text), false);
  return ins;
};

/**
 * 첨삭을 본문에 칠한다. noteEl 은 그린 노트, marks 는 화면의 첨삭 목록(lost 칸이 있다), n 은 번호다.
 * 돌려주는 것: 첨삭 id 에서 그 자리의 요소들로(카드와 손글씨의 자리를 잴 때 쓴다).
 */
export function paintMarks(noteEl, marks, n) {
  const at = new Map();
  for (const m of marks) {
    if (m.state !== 'open' || m.lost) continue;
    const blockEl = noteEl.querySelector(`[data-block="${CSS.escape(m.block)}"]`);
    if (!blockEl) continue;
    const a = m.anchor ?? {};
    const cls = `mk mk-${m.kind}`;
    let els = [];
    if (a.at === 'text') {
      if (m.kind === 'insert') {
        const quote = wrapRange(blockEl, a.from, a.to, () => el('span', { class: 'mk mk-at', 'data-mark': m.id }));
        if (quote.length) {
          const ins = newText(m.text ?? '');
          ins.dataset.mark = m.id;
          if (m.where === 'before') quote[0].before(ins);
          else quote[quote.length - 1].after(ins);
          ins.after(badge(m, n.get(m.id)));
          els = [...quote, ins];
        }
      } else {
        els = wrapRange(blockEl, a.from, a.to, () => el('span', { class: cls, 'data-mark': m.id }));
        const last = els[els.length - 1];
        if (m.kind === 'replace' && last) {
          const ins = newText(m.text ?? '');
          ins.dataset.mark = m.id;
          last.after(ins);
          ins.after(badge(m, n.get(m.id)));
          els.push(ins);
        } else last?.after(badge(m, n.get(m.id)));
      }
    } else if (a.at === 'math') {
      els = [...blockEl.querySelectorAll(`.nmk-${CSS.escape(m.id)}`)];
      if (!els.length && blockEl.classList.contains('nmk-whole')) els = [blockEl.querySelector('.mb') ?? blockEl];
      for (const e of els) e.classList.add('mk', `mk-${m.kind}`);
      // 가운데 놓인 수식 아래로 줄이 늘지 않게 번호들은 수식 줄의 오른쪽 끝에 모은다
      const mb = blockEl.querySelector('.mb') ?? blockEl;
      let ns = mb.querySelector(':scope > .mk-ns');
      if (!ns) { ns = el('span', { class: 'mk-ns' }); mb.append(ns); }
      ns.append(badge(m, n.get(m.id)));
    } else if (a.at === 'cell') {
      const c = cellEl(blockEl, a.row, a.column);
      if (c) {
        c.classList.add('mk', `mk-${m.kind}`);
        c.dataset.mark = m.id;
        if (m.kind === 'replace') c.append(newText(m.text ?? ''));
        c.append(badge(m, n.get(m.id)));
        els = [c];
      }
    } else if (a.at === 'row') {
      const r = rowEl(blockEl, a.row);
      if (r) {
        r.classList.add('mk', `mk-${m.kind}`);
        r.querySelector('th.rn')?.append(badge(m, n.get(m.id)));
        els = [r];
      }
    } else if (a.at === 'value') {
      els = valueEls(blockEl, a.row, a.column);
      for (const e of els) e.classList.add('mk', `mk-${m.kind}`);
    } else {
      // 블록 전체
      blockEl.classList.add('mk-block', `mk-${m.kind}`);
      if (m.kind === 'replace' || m.kind === 'insert') {
        const preview = document.createElement('div');
        preview.className = `mk-preview mk-${m.kind}`;
        preview.dataset.mark = m.id;
        const b = blockEl;
        if (b.classList.contains('nb-math') && m.kind === 'replace') {
          const r = mathHtml(m.text ?? '', true);
          preview.innerHTML = r.html ?? esc(m.text ?? '');
        } else preview.append(newText(m.text ?? ''));
        blockEl.after(preview);
        els = [blockEl, preview];
      } else els = [blockEl];
      blockEl.prepend(badge(m, n.get(m.id)));
    }
    if (els.length) at.set(m.id, els);
  }
  return at;
}

/**
 * 요소들을 모두 둘러싼 네모(base 요소 기준 px). 화면이 쪽을 줄여 보여도(좁은 화면에 맞추기) base 안의 px 로 돌려준다.
 * 줄인 비율은 base 의 화면 너비와 레이아웃 너비를 견주어 얻는다.
 */
export function boxOf(els, base) {
  const b = base.getBoundingClientRect();
  const k = base.offsetWidth ? b.width / base.offsetWidth || 1 : 1;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const e of els) {
    const rects = e.getClientRects?.().length ? [...e.getClientRects()] : [e.getBoundingClientRect()];
    for (const r of rects) {
      if (!r.width && !r.height) continue;
      x0 = Math.min(x0, r.left);
      y0 = Math.min(y0, r.top);
      x1 = Math.max(x1, r.right);
      y1 = Math.max(y1, r.bottom);
    }
  }
  return x0 === Infinity ? null : { x: (x0 - b.left) / k, y: (y0 - b.top) / k, w: (x1 - x0) / k, h: (y1 - y0) / k };
}

/** 손글씨 첨삭을 그린다. 획의 점은 붙은 곳의 네모에 맞춘 단위(0,0 왼쪽 위, 1,1 오른쪽 아래)다. 레이아웃이 끝난 뒤 부른다. */
export function drawInk(noteEl, marks, at) {
  for (const old of noteEl.querySelectorAll('svg.mk-ink')) old.remove();
  const ns = 'http://www.w3.org/2000/svg';
  for (const m of marks) {
    if (m.kind !== 'ink' || m.state !== 'open' || m.lost || !Array.isArray(m.strokes)) continue;
    const els = at.get(m.id);
    const box = els ? boxOf(els, noteEl) : null;
    if (!box) continue;
    const pad = 24;
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'mk-ink');
    svg.setAttribute('data-mark', m.id);
    const w = Math.max(1, box.w);
    const h = Math.max(1, box.h);
    svg.setAttribute('width', String(Math.ceil(w + 2 * pad)));
    svg.setAttribute('height', String(Math.ceil(h + 2 * pad)));
    svg.setAttribute('style', `left:${(box.x - pad).toFixed(1)}px;top:${(box.y - pad).toFixed(1)}px`);
    for (const st of m.strokes) {
      const p = document.createElementNS(ns, 'polyline');
      p.setAttribute('points', st.map(([x, y]) => `${(pad + x * w).toFixed(1)},${(pad + y * h).toFixed(1)}`).join(' '));
      svg.append(p);
    }
    noteEl.append(svg);
  }
}

/** 카드 하나의 글들. */
function cardBody(m, n, blockOf) {
  const a = m.anchor ?? {};
  const kids = [];
  const head = el('div', { class: 'cd-head' }, n ? el('span', { class: 'cd-n' }, String(n)) : null, el('span', { class: 'cd-kind' }, KIND_LABEL[m.kind]?.() ?? m.kind));
  if (m.state !== 'open') head.append(el('span', { class: `cd-state ${m.state}` }, m.state === 'accepted' ? t('Accepted') : t('Dismissed')));
  kids.push(head);
  const where = a.at === 'cell' ? t('Row {row}, {column}', { row: a.row, column: a.column }) : a.at === 'row' ? t('Row {row}', { row: a.row }) : a.at === 'value' ? t('Chart value: row {row}, {column}', { row: a.row, column: a.column }) : '';
  if (where) kids.push(el('div', { class: 'cd-where' }, where));
  // 글의 자리는 원문(Markdown)을 그린 모양으로 보이고, 수식의 자리는 LaTeX 원문 그대로 보인다
  const shown = (cls, text) => {
    const d = el('div', { class: cls });
    if (a.at === 'text' || (a.at === 'block' && blockOf(m.block)?.kind === 'text')) d.innerHTML = inlineHtml(noteInline(text), false);
    else d.textContent = text;
    return d;
  };
  if (a.quote && a.at !== 'row') kids.push(shown(`cd-quote${m.kind === 'delete' || m.kind === 'replace' ? ' old' : ''}`, a.quote));
  if (a.at === 'block' && !a.quote) {
    const b = blockOf(m.block);
    if (b && (m.kind === 'delete' || m.kind === 'replace')) kids.push(el('div', { class: 'cd-quote old' }, (b.text ?? b.tex ?? b.caption ?? b.kind).slice(0, 200)));
  }
  if (m.kind === 'replace' || m.kind === 'insert') kids.push(shown('cd-new', m.text ?? ''));
  if (m.comment) kids.push(el('div', { class: 'cd-comment' }, m.comment));
  if (m.lost) kids.push(el('div', { class: 'cd-lost' }, t('Lost its place: the note changed there.')));
  return kids;
}

/**
 * 오른쪽 여백의 카드들. tops 는 첨삭 id 에서 그 자리의 위쪽(px)으로, 위치를 잃은 것은 그 블록의 위쪽이다. 카드는 서로 겹치지 않게 아래로 민다.
 * actions 가 있으면(화면) 받아들이기와 버리기 버튼을 단다. 저장 파일은 actions 없이 부른다.
 */
export function buildCards(margin, marks, n, tops, blockOf, actions = null) {
  margin.replaceChildren();
  const open = marks.filter((m) => m.state === 'open');
  const cards = [];
  for (const m of open) {
    const card = el('div', { class: `card k-${m.kind}${m.lost ? ' lost' : ''}`, 'data-mark': m.id }, ...cardBody(m, n.get(m.id), blockOf));
    if (actions) {
      const row = el('div', { class: 'cd-acts' });
      if (!m.lost) row.append(el('button', { type: 'button', class: 'ok', 'data-act': 'accept', title: t('Accept this correction') }, t('Accept')));
      row.append(el('button', { type: 'button', 'data-act': 'dismiss', title: t('Dismiss this correction') }, t('Dismiss')));
      if (!actions.readOnly) card.append(row);
    }
    cards.push({ card, top: tops.get(m.id) ?? 0, n: n.get(m.id) ?? 0 });
  }
  // 카드는 번호(읽는 차례) 순서로 둔다. 자리를 잃은 첨삭은 블록의 위쪽을 쓰므로 위치로 늘어놓으면 차례가 어긋난다
  cards.sort((x, y) => x.n - y.n || x.top - y.top);
  for (const c of cards) margin.append(c.card);
  let bottom = 0;
  for (const c of cards) {
    const top = Math.max(c.top, bottom);
    c.card.style.top = `${Math.round(top)}px`;
    bottom = top + c.card.offsetHeight + 8;
  }
  return bottom;
}
