// 그려 둔 노트에서 줄이 나뉜 곳을 재고, 그곳에 줄 바꿈을 넣어 고정한다. 선은 블록의 왼쪽 위에서 잰 px 라 줄이 달라지면 글에서 벗어난다.
// - PNG: 노트를 SVG 안에서 한 번 더 배치하는데, 그때 글자의 너비가 화면과 조금 달라 줄이 다른 곳에서 나뉠 수 있다. 그래서 화면의 줄을 고정해 넣는다
//   (freezeLines).
// - 너비 400 노트: 글꼴이 같아도 브라우저는 글의 너비를 기기의 1/64 픽셀로 맺으므로, 줄이 거의 꽉 차면 기기 배율마다 다르게 나뉜다(Edge 의 배율
//   1 과 1.5 에서 줄 1000개에 3개). 그래서 기기와 상관없는 크기로 그린 본에서 줄을 재고, 화면의 줄이 그것과 다를 때 그 문단만 고친다(settleLines).
// 줄마다 첫 글자 앞에 .ln 을 넣고 그 문단은 스스로 줄을 나누지 않게 한다. .ln 은 note.css 의 ::before 로 줄을 바꾸므로 복사하고 찾는 글에는 들지
// 않는다. 표는 줄을 고정하면 칸의 너비가 달라지므로 너비도 고정한다.

const NL = 2; // 다음 줄로 보는 세로 차이(px)

/**
 * 줄의 재료(글자, 수식의 조각, 첨삭의 번호 같은 상자)를 차례로 보며 새 줄의 첫 재료를 찾는다. 줄을 나누는 상자마다
 * { box, starts: [{ node, offset, n, fixed }], count } 를 준다. node 가 글이면 그 글의 offset 앞, 아니면 그 요소 앞에서 줄이 나뉘었다. n 은 그
 * 앞에 있는 재료의 수(빈칸은 빼고)라서 두 그림의 줄을 견줄 때 쓴다. fixed 는 이미 고정한 줄이다. zoom 은 root 가 커져 보이는 비율이다.
 */
export function measureLines(root, zoom = 1) {
  const boxes = new Map();
  const displays = new Map();
  const displayOf = (e) => { let d = displays.get(e); if (!d) { d = getComputedStyle(e).display; displays.set(e, d); } return d; };
  const boxOf = (e) => {
    let b = e;
    while (b !== root && displayOf(b) === 'inline') b = b.parentElement;
    if (!boxes.has(b)) boxes.set(b, { box: b, starts: [], count: 0, right: null, top: 0, fixed: false });
    return boxes.get(b);
  };
  /** 재료 하나. 앞의 재료보다 왼쪽에서, 더 아래에서 시작하면 새 줄이다. */
  const put = (line, r, node, offset) => {
    if (line.fixed || (line.right !== null && r.left < line.right - zoom && r.top > line.top + NL * zoom)) line.starts.push({ node, offset, n: line.count, fixed: line.fixed });
    line.fixed = false;
    line.count += 1;
    line.right = r.right;
    line.top = r.top;
  };
  const range = document.createRange();
  /** 글 하나. 글자마다 재면 느리므로 처음과 끝 글자를 재고, 줄이 다르면 반씩 나누어 새 줄의 첫 글자를 찾는다. */
  const text = (node) => {
    const at = [...node.data.matchAll(/\S/gu)].map((m) => m.index); // 빈칸이 아닌 글자의 자리
    if (!at.length) return;
    const rect = (i) => {
      range.setStart(node, at[i]);
      range.setEnd(node, i + 1 < at.length ? at[i + 1] : node.length);
      return range.getClientRects()[0] ?? null;
    };
    const line = boxOf(node.parentElement);
    const a = rect(0);
    const z = rect(at.length - 1);
    if (!a || !z) return;
    const base = line.count;
    put(line, a, node, at[0]);
    const split = (lo, loTop, hi, hiTop) => {
      if (hiTop - loTop <= NL * zoom) return;
      if (hi - lo === 1) { line.starts.push({ node, offset: at[hi], n: base + hi, fixed: false }); return; }
      const mid = (lo + hi) >> 1;
      const top = rect(mid)?.top ?? loTop;
      split(lo, loTop, mid, top);
      split(mid, top, hi, hiTop);
    };
    split(0, a.top, at.length - 1, z.top);
    line.count = base + at.length;
    line.right = z.right;
    line.top = z.top;
  };
  const visit = (e) => {
    for (const c of e.childNodes) {
      if (c.nodeType === 3) { text(c); continue; }
      if (c.nodeType !== 1) continue;
      const cls = c.classList;
      if (c.tagName === 'BR' || cls.contains('katex-newline')) { boxOf(e).right = null; continue; }
      if (cls.contains('ln')) { boxOf(e).fixed = true; continue; }
      // 화면 읽는 기계를 위한 수식, 가운데에 따로 놓는 수식, 차트의 그림은 줄을 나누지 않는다
      if (c.namespaceURI !== 'http://www.w3.org/1999/xhtml' || cls.contains('katex-mathml') || cls.contains('katex-display') || displayOf(c) === 'none') continue;
      if (c.tagName === 'IMG') continue;
      if (displayOf(c).startsWith('inline-')) {
        const r = c.getBoundingClientRect();
        if (r.width > 0) put(boxOf(e), r, c, 0);
        if (cls.contains('katex-base')) continue;
      }
      visit(c);
      // 줄을 스스로 차지하는 상자(표의 칸에 바꿔 넣을 글) 다음은 저절로 새 줄이라, 여기에 줄 바꿈을 넣으면 빈 줄이 생긴다
      if (!displayOf(c).startsWith('inline') && !['absolute', 'fixed'].includes(getComputedStyle(c).position)) boxOf(e).right = null;
    }
  };
  visit(root);
  return [...boxes.values()].filter((b) => b.count > 0).map(({ box, starts, count }) => ({ box, starts, count }));
}

/** node 앞에서 줄을 바꾼다. node 가 감싼 요소(굵게, 코드, 수식)의 처음이면 그 요소 앞에 넣어 요소가 앞줄에 걸치지 않게 한다. */
function breakBefore(node, box) {
  const first = (n) => { const p = n.previousSibling; return !p || (p.nodeType === 1 && p.classList.contains('katex-mathml')); };
  let at = node;
  while (at.parentNode !== box && first(at)) at = at.parentNode;
  const ln = document.createElement('span');
  ln.className = 'ln';
  at.before(ln);
}

/** 상자 하나의 줄을 고정한다. 뒤에서부터 넣어야 같은 글의 앞의 자리가 바뀌지 않는다. */
function fixBox(box, starts) {
  const space = getComputedStyle(box).whiteSpace;
  for (const { node, offset, fixed } of [...starts].reverse()) if (!fixed) breakBefore(node.nodeType === 3 && offset > 0 ? node.splitText(offset) : node, box);
  box.style.whiteSpace = space.startsWith('pre') ? 'pre' : 'nowrap';
}

/** 너비 400 노트에서 넓은 표를 줄인 비율(fit.js). 줄이지 않았으면 1 이다. 저장 파일의 줄을 고정할 때도 알아야 하므로 표의 모양에서 읽는다. */
export const tableFit = (t) => Number(/^scale\(([\d.]+)\)$/.exec(t.style.transform)?.[1]) || 1;
/** 표와 첫 행의 칸의 너비. zoom 과 표를 줄인 비율로 나눈 CSS px 다. */
const tableSize = (t, zoom) => sizeOf(t, zoom * tableFit(t));
const sizeOf = (t, zoom) => ({ width: t.getBoundingClientRect().width / zoom, cells: [...(t.rows[0]?.cells ?? [])].map((c) => c.getBoundingClientRect().width / zoom) });
function fixTable(t, { width, cells }) {
  t.style.tableLayout = 'fixed';
  t.style.width = `${width}px`;
  cells.forEach((w, i) => { const c = t.rows[0].cells[i]; c.style.boxSizing = 'border-box'; c.style.width = `${w}px`; });
}

/**
 * 노트(.note)의 블록마다 높이를 지금 값으로 둔다. 표의 테두리와 줄 높이의 반올림이 기기 배율마다 달라 블록의 높이도 1px 쯤 다르고, 그것이 쌓이면
 * 저장 파일에서 선이 아래쪽 블록의 글에서 벗어난다. 선은 저장할 때의 자리에 그려 넣기 때문이다. 나눔 줄은 어디서나 1px 이고, 높이를 적으면 줄의
 * 아래 여백이 다음 블록까지 이어지지 못해 8px 이 줄므로 그대로 둔다.
 */
export function pinHeights(note) {
  const blocks = [...note.children].filter((e) => e instanceof HTMLElement && !e.classList.contains('nb-divider'));
  const heights = blocks.map((e) => e.getBoundingClientRect().height);
  blocks.forEach((e, i) => { e.style.boxSizing = 'border-box'; e.style.height = `${heights[i]}px`; });
}

/** 지금 나뉜 줄을 그대로 고정한다. 문서 안에 그려 둔 root 를 고친다. */
export function freezeLines(root) {
  const lines = measureLines(root);
  const tables = [...root.querySelectorAll('table')].map((t) => [t, tableSize(t, 1)]);
  for (const { box, starts } of lines) fixBox(box, starts);
  for (const [t, size] of tables) fixTable(t, size);
}

// 줄을 재는 본은 기기 배율과 상관없이 CSS 1px 를 4픽셀로 그린다. Pretendard 의 글자 너비는 1/2048em 의 배수라 16px 의 글은 이 크기에서 1/32픽셀의
// 배수로 딱 떨어지고, 안쪽 너비를 그 배수가 아닌 값(368px 보다 1/64픽셀 넓게)으로 두면 "딱 맞게 들어가는" 줄이 없어 어느 기기에서나 같은 답이 나온다.
const MEASURE_ZOOM = 4;
const MEASURE_WIDTH = 368.006;

/**
 * 너비 400 노트를 재는 본. note 를 복사해 기기와 상관없는 크기로 보이지 않는 곳에 그린다. fn(copy, zoom) 의 답을 돌려주고 본은 지운다. zoom 은 본에서
 * 잰 px 를 CSS px 로 나누는 값이고, 본의 요소는 note 의 요소와 차례가 같다.
 */
export function onMeasureCopy(note, fn) {
  const host = document.createElement('div');
  host.className = 'export-host';
  host.setAttribute('aria-hidden', 'true');
  const sheet = document.createElement('div');
  sheet.className = 'sheet w400';
  sheet.style.zoom = String(MEASURE_ZOOM / (window.devicePixelRatio || 1));
  const copy = note.cloneNode(true);
  copy.removeAttribute('id');
  for (const img of copy.querySelectorAll('img')) img.removeAttribute('src');
  copy.style.boxSizing = 'content-box';
  copy.style.width = `${MEASURE_WIDTH}px`;
  sheet.append(copy);
  host.append(sheet);
  document.body.append(host);
  try {
    return fn(copy, copy.getBoundingClientRect().width / copy.clientWidth || 1);
  } finally {
    host.remove();
  }
}

/**
 * 너비 400 노트의 줄을 어느 기기에서나 같게 한다. note 는 글꼴을 읽은 뒤(loadNoteFont) 문서 안에 그려 둔 .note 다. all 이면 모든 문단의 줄을
 * 고정하고(저장 파일), 아니면 본과 다르게 나뉜 문단만 고친다(화면. 대개 하나도 없다). 고친 상자의 수를 돌려준다.
 */
export function settleLines(note, all = false) {
  return onMeasureCopy(note, (copy, zoom) => {
    let fixed = 0;
    // 본에서 잰 것을 같은 차례의 요소와 글로 옮긴다. 본은 note 를 그대로 복사한 것이라 차례가 같다
    const from = [...copy.querySelectorAll('*')];
    const to = [...note.querySelectorAll('*')];
    const twin = new Map(from.map((e, i) => [e, to[i]]));
    twin.set(copy, note);
    const twinOf = (n) => (n.nodeType === 1 ? twin.get(n) : twin.get(n.parentElement).childNodes[[...n.parentElement.childNodes].indexOf(n)]);
    const want = measureLines(copy, zoom);
    const now = new Map(all ? [] : measureLines(note, note.getBoundingClientRect().width / note.offsetWidth || 1).map((l) => [l.box, l]));
    const key = (l) => (l ? l.starts.map((s) => s.n).join() : null);
    const wrong = want.map((l) => ({ box: twin.get(l.box), starts: l.starts.map((s) => ({ ...s, node: twinOf(s.node) })), same: !all && key(l) === key(now.get(twin.get(l.box))) }));
    // 칸 하나의 줄이 다르면 그 표는 모두 본대로 둔다
    const tables = new Set(wrong.filter((l) => !l.same).map((l) => l.box.closest('table')).filter(Boolean));
    const sizes = from.filter((e) => tables.has(twin.get(e))).map((t) => [twin.get(t), tableSize(t, zoom)]);
    for (const l of wrong) if (!l.same || tables.has(l.box.closest('table'))) { fixBox(l.box, l.starts); fixed += 1; }
    for (const [t, size] of sizes) fixTable(t, size);
    return fixed;
  });
}
