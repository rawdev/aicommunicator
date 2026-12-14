// 악보를 그리고, 그린 것에서 누를 곳을 찾는다. abcjs 가 그린 요소와 우리의 마디와 성부와 음표를 잇는다.
// 요소의 네모는 악보 종이(#paper)를 기준으로 한 화면의 크기다. 마디 칸의 네모는 논리의 그림과 같은 계산(score.js 의 cellBoxes)에 확대만 곱한다.
import { cellBoxes, compose, notesOf } from '../src/score.js';
import { byId } from './dom.js';
import { cellKey } from './pick.js';

const LEAST = 640;
/** 한 줄의 폭. 창이 넓어도 음표가 너무 벌어지지 않게 한다. */
const MOST = 1400;

/**
 * 자료를 그려 sheet 를 준다: 고르기(pick.js)가 쓰는 bars, voices, cells 와, 누를 곳인 notes(음표)와 boxes(마디 칸).
 * notes: [{ bar, voice, i, el(요소들), heads: [{ name, box }], lyrics: [box], chords: [box], box }]
 */
export function drawSheet(doc, zoom, room) {
  const paper = byId('paper');
  const host = byId('sheet');
  const composed = compose(doc);
  const width = Math.max(LEAST, Math.min(MOST, Math.floor(room / zoom)));
  const [tune] = ABCJS.renderAbc(host, composed.abc, { add_classes: true, staffwidth: width - 40, paddingleft: 20, paddingright: 20, paddingtop: 12, paddingbottom: 30 });
  const svg = host.querySelector('svg');
  const [w, h] = [Number(svg.getAttribute('width')), Number(svg.getAttribute('height'))];
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('width', w * zoom);
  svg.setAttribute('height', h * zoom);
  // abcjs 는 그림을 담은 요소의 높이를 정해 둔다. 확대한 크기로 바꾼다
  Object.assign(host.style, { width: `${w * zoom}px`, height: `${h * zoom}px`, overflow: 'visible' });
  Object.assign(paper.style, { width: `${w * zoom}px`, height: `${h * zoom}px` });
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Music: ${doc.score.title || 'without a title'}, ${doc.bars.length} bars`);

  const cells = new Map();
  for (const b of doc.bars) for (const v of doc.voices) cells.set(cellKey(b.id, v.id), { text: b.parts.find((p) => p.voice === v.id)?.text ?? '', lyrics: b.parts.find((p) => p.voice === v.id)?.lyrics ?? '', notes: [] });
  const base = paper.getBoundingClientRect();
  const boxOf = (e) => { const r = e.getBoundingClientRect(); return { x0: r.left - base.left, y0: r.top - base.top, x1: r.right - base.left, y1: r.bottom - base.top }; };
  const join = (l) => l.reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }));
  const notes = [];
  const clock = new Map();
  for (const n of notesOf(tune, composed)) {
    const key = cellKey(n.cell.bar, n.cell.voice);
    const cell = cells.get(key);
    const line = `${key} ${n.staff} ${n.layer}`;
    const at = clock.get(line) ?? 0;
    clock.set(line, at + n.length);
    const els = (n.el.abselem?.elemset ?? []).filter(Boolean);
    if (!els.length) continue;
    const inside = els.flatMap((e) => [...e.querySelectorAll('*')]);
    const of = (name) => inside.filter((e) => e.classList.contains(name));
    const [heads, lyrics, chords] = [of('abcjs-notehead'), of('abcjs-lyric'), of('abcjs-chord')];
    const body = inside.filter((e) => e.tagName !== 'g' && e.tagName !== 'tspan' && !e.closest('.abcjs-lyric, .abcjs-chord'));
    // 글이 없는 마디를 채운 쉼표에는 고를 음표가 없다. 누르면 마디가 골라진다
    if (n.cell.rest) continue;
    const i = cell.notes.length;
    cell.notes.push({ i, from: n.from, to: n.to, at });
    notes.push({
      bar: n.cell.bar, voice: n.cell.voice, i, from: n.from, els,
      heads: (n.el.pitches ?? []).length > 1 ? heads.map((e) => ({ name: e.getAttribute('data-name') ?? '', el: e, box: boxOf(e) })) : [],
      lyrics: lyrics.map((e) => ({ el: e, box: boxOf(e) })), chords: chords.map((e) => ({ el: e, box: boxOf(e) })),
      box: join((body.length ? body : els).map(boxOf)),
    });
  }
  const boxes = cellBoxes(tune, composed).map((b) => ({ ...b, x0: b.x0 * zoom, x1: b.x1 * zoom, y0: b.y0 * zoom, y1: b.y1 * zoom }));
  return { bars: doc.bars.map((b) => b.id), voices: composed.voices, cells, notes, boxes, abc: composed.abc, width: w * zoom };
}

const within = (b, x, y, more = 0) => x >= b.x0 - more && x <= b.x1 + more && y >= b.y0 - more && y <= b.y1 + more;
const far = (b, x, y) => Math.hypot(Math.max(b.x0 - x, 0, x - b.x1), Math.max(b.y0 - y, 0, y - b.y1));
/** 누른 점에 있는 것: 가사, 코드 기호, 화음 안의 음, 음표, 마디 칸의 차례다. 없으면 null. */
export function hitAt(sheet, x, y) {
  const near = sheet.notes.filter((n) => Math.abs((n.box.x0 + n.box.x1) / 2 - x) < 200);
  for (const [part, list] of [['lyric', 'lyrics'], ['chord', 'chords']]) for (const n of near) if (n[list].some((l) => within(l.box, x, y, 2))) return { bar: n.bar, voice: n.voice, i: n.i, part };
  const hits = near.filter((n) => within(n.box, x, y, 4)).sort((a, b) => far(a.box, x, y) - far(b.box, x, y) || Math.abs((a.box.x0 + a.box.x1) / 2 - x) - Math.abs((b.box.x0 + b.box.x1) / 2 - x));
  if (hits.length) {
    const [n] = hits;
    const head = n.heads.filter((h) => within(h.box, x, y, 1)).sort((a, b) => Math.abs((a.box.y0 + a.box.y1) / 2 - y) - Math.abs((b.box.y0 + b.box.y1) / 2 - y))[0];
    return { bar: n.bar, voice: n.voice, i: n.i, ...(head?.name ? { tone: head.name } : {}) };
  }
  const box = sheet.boxes.filter((b) => x >= b.x0 && x <= b.x1 && y >= b.y0 - 16 && y <= b.y1 + 16).sort((a, b) => far(a, x, y) - far(b, x, y))[0];
  return box ? { bar: box.bar, voice: box.voice, i: null } : null;
}
/** 끌어서 만든 네모 안에 가운데가 드는 음표. */
export const notesIn = (sheet, a) => sheet.notes.filter(({ box: b }) => { const [x, y] = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]; return x >= a.x0 && x <= a.x1 && y >= a.y0 && y <= a.y1; }).map(({ bar, voice, i }) => ({ bar, voice, i }));
/** 고른 것 하나의 요소들. */
export function elementsOf(note, item) {
  if (item.part) return (item.part === 'lyric' ? note.lyrics : note.chords).map((x) => x.el);
  if (item.tone) return note.heads.filter((h) => h.name === item.tone).map((h) => h.el);
  return note.els;
}
