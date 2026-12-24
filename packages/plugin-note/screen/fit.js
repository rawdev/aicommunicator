// 너비 400 노트에서 안쪽 너비(368px)를 넘는 표와 수식을 줄여 맞춘다. 화면과 저장(HTML, PNG)이 같은 것을 쓰므로 저장 파일에서도 잘리지 않는다.
// 너비 800 노트는 0.2.0 과 같게 두고 이것을 쓰지 않는다. 그림은 CSS(max-width)가, 차트는 render.js 가 좁은 크기로 맞춘다.
// - 표: 칸 안에서 낱말마다 줄을 나누고, 그래도 넘으면 표 전체를 줄인다. 아주 긴 낱말 하나 때문에 표가 너무 작아지면 그 낱말도 나눈다.
// - 수식: 글자의 크기를 줄인다. 첨삭의 번호가 붙은 수식은 번호의 자리를 비운다.
// 줄이는 비율은 기기와 상관없는 크기로 그린 본(lines.js 의 onMeasureCopy)에서 정한다. 화면에서 재면 기기 배율마다 표의 너비가 조금 달라 비율과 줄이
// 달라진다.
import { noteFrame } from '../src/note.js';
import { onMeasureCopy, tableFit } from './lines.js';

const ROOM = noteFrame(400).block;
/** 표를 이보다 작게 줄여야 하면 긴 낱말을 나눈다. */
const TABLE_MIN = 0.6;
const upTo = (v, step) => Math.ceil(v / step) * step;

const SLACK = 0.1; // 본의 안쪽 너비는 ROOM 보다 아주 조금 넓다

/** 너비 w 의 것을 room 안에 넣는 비율. 들어가면 1 이다. */
export const fitRatio = (w, room = ROOM, step = 8) => (w <= room + SLACK ? 1 : room / upTo(w, step));

function fitTable(tw, zoom) {
  const t = tw.querySelector('table');
  const width = () => t.getBoundingClientRect().width / zoom;
  if (!t || width() <= ROOM + SLACK) return;
  if (fitRatio(width()) < TABLE_MIN) {
    tw.classList.add('tw-tight');
    t.style.width = `${Math.floor(ROOM / TABLE_MIN)}px`;
  }
  const w = upTo(width() - SLACK, 8);
  const k = ROOM / w;
  tw.classList.add('tw-fit');
  t.style.width = `${w}px`;
  t.style.transform = `scale(${k.toFixed(4)})`;
}

/** 수식이 차지하는 가로 너비(px). 화면이 줄거나 커 보이는 비율 zoom 으로 나눈다. */
function mathWidth(root, zoom) {
  let x0 = Infinity;
  let x1 = -Infinity;
  for (const b of root.querySelectorAll('.katex-html .katex-base, .katex-html .katex-tag')) {
    const r = b.getBoundingClientRect();
    if (!r.width) continue;
    x0 = Math.min(x0, r.left);
    x1 = Math.max(x1, r.right);
  }
  return x1 > x0 ? (x1 - x0) / zoom : 0;
}

const FITTED = '.tw, .tw > table, .mb, .katex-display, .t.m'; // 아래의 fitOn 이 모양을 바꾸는 요소

/** note 는 문서 안에 그려 둔 .note 다. 첨삭을 칠한 뒤, 줄을 맞추기(lines.js) 전에 부른다. */
export function fitWide(note) {
  const mine = [...note.querySelectorAll(FITTED)];
  if (!mine.length || !note.offsetWidth) return;
  onMeasureCopy(note, (copy, zoom) => {
    fitOn(copy, zoom);
    copy.querySelectorAll(FITTED).forEach((e, i) => {
      for (const c of ['tw-fit', 'tw-tight']) mine[i].classList.toggle(c, e.classList.contains(c));
      if (e.style.cssText !== mine[i].style.cssText) mine[i].style.cssText = e.style.cssText;
    });
  });
}

function fitOn(note, zoom) {
  for (const tw of note.querySelectorAll('.tw')) fitTable(tw, zoom);
  for (const m of note.querySelectorAll('.katex-display')) {
    const mb = m.closest('.mb');
    const badges = mb?.querySelector(':scope > .mk-ns');
    const side = badges ? Math.ceil(badges.offsetWidth) + 6 : 0;
    const p = getComputedStyle(m.parentElement);
    const room = Math.floor((m.parentElement.clientWidth || ROOM) - parseFloat(p.paddingLeft) - parseFloat(p.paddingRight));
    const w = mathWidth(m, zoom);
    if (w <= room - 2 * side) continue;
    if (side) mb.style.paddingRight = `${side}px`;
    const k = fitRatio(w, room - side, 4);
    if (k < 1) m.style.fontSize = `${k.toFixed(3)}em`;
  }
  // 문장 안의 수식은 관계 기호에서 줄이 나뉜다. 나뉘지 않는 조각 하나가 넘을 때만 줄인다
  for (const m of note.querySelectorAll('.t.m')) {
    const w = Math.max(0, ...[...m.querySelectorAll('.katex-html .katex-base')].map((b) => b.getBoundingClientRect().width / zoom));
    const k = fitRatio(w, ROOM, 4);
    if (k < 1) m.style.fontSize = `${k.toFixed(3)}em`;
  }
}

/** 줄인 표가 차지하는 높이. transform 은 레이아웃의 높이를 바꾸지 않으므로 줄을 다 맞춘 뒤 바깥 상자의 높이를 정한다. */
export function fitHeights(note) {
  for (const t of note.querySelectorAll('.tw-fit > table')) t.parentElement.style.height = `${(t.offsetHeight * tableFit(t)).toFixed(1)}px`;
}
