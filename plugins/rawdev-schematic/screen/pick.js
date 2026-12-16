// 고른 것의 계산과 화면의 맞춤. DOM 을 쓰지 않아 시험(src/screen.test.ts)이 그대로 부른다.
// 고를 수 있는 것은 부품, 핀, 넷(선, 전원 기호, 넷 이름표, 점을 누르면 그 넷 전체)이다. 알림을 누르면 알림이 가리키는 것을 고른다.
import { MOST_PICKED, SELECTION } from '../src/say.ts';

/** items 는 { type: 'part' | 'pin' | 'net', id, pin? }, note 는 누른 알림 { text } */
export const emptyPick = () => ({ items: [], note: null });
export const keyOf = (t) => (t.type === 'pin' ? `${t.id}.${t.pin}` : t.id);
const has = (pick, t) => pick.items.some((x) => x.type === t.type && keyOf(x) === keyOf(t));
/** 하나를 고른다. add 면 더하거나 뺀다. 빈 곳(null)을 그냥 누르면 모두 푼다. */
export function choose(pick, t, add) {
  if (!t) return add ? pick : emptyPick();
  if (!add) return { items: [t], note: null };
  return { items: has(pick, t) ? pick.items.filter((x) => !(x.type === t.type && keyOf(x) === keyOf(t))) : [...pick.items, t].slice(0, MOST_PICKED), note: null };
}
/** 끌어서 여럿을 고른다. */
export const chooseMany = (pick, list, add) => ({ items: (add ? [...pick.items, ...list.filter((t) => !has(pick, t))] : list).slice(0, MOST_PICKED), note: null });

/** 다시 읽은 회로에 없는 것을 뺀다. 그대로면 같은 값을 돌려준다. */
export function keepPick(pick, circuit, notes) {
  const there = (t) => (t.type === 'net' ? Boolean(circuit?.nets[t.id]) : Boolean(circuit?.parts[t.id]));
  const items = pick.items.filter(there);
  const note = pick.note && notes.some((n) => n.text === pick.note.text) ? pick.note : null;
  return items.length === pick.items.length && note === pick.note ? pick : { items, note };
}
/** 알림 하나를 고른 것. 가리키는 부품과 넷을 함께 고른다 */
export const noticePick = (n) => ({ items: [...n.parts.map((id) => ({ type: 'part', id })), ...n.nets.map((id) => ({ type: 'net', id }))].slice(0, MOST_PICKED), note: { text: n.text } });

/** 호스트에 보내는 모양. 논리의 readPick 이 이것을 읽는다. */
export function payloadOf(pick) {
  return {
    payload: {
      kind: SELECTION,
      items: pick.items.map((t) => (t.type === 'pin' ? { type: 'pin', id: t.id, pin: t.pin } : { type: t.type, id: t.id })),
      ...(pick.note ? { note: { text: pick.note.text.slice(0, 500) } } : {}),
    },
    records: [...new Set(pick.items.map((t) => t.id))],
  };
}

/** 말하는 칸의 짧은 이름. "R3 (resistor 10k)", "R3 pin 2", "net VOUT" */
export function nameOf(circuit, t) {
  if (t.type === 'net') { const n = circuit.nets[t.id]; return n ? `net ${n.name}` : t.id; }
  const p = circuit.parts[t.id];
  if (!p) return t.id;
  if (t.type === 'pin') { const d = (p.pins ?? []).find((x) => x.n === t.pin); return `${p.ref} pin ${t.pin}${d?.name && d.name !== t.pin ? ` (${d.name})` : ''}`; }
  return `${p.ref} (${p.kind}${p.value ? ` ${p.value}` : ''})`;
}
/** 하나를 골랐을 때 이름 옆에 적는 것. 핀과 넷은 이어진 핀들이다 */
export function moreOf(circuit, t) {
  const p = t.type === 'net' ? null : circuit.parts[t.id];
  const net = t.type === 'net' ? circuit.nets[t.id] : p && t.type === 'pin' ? Object.values(circuit.nets).find((n) => n.pins.includes(`${p.ref}.${t.pin}`)) : null;
  if (t.type === 'pin') return net ? `on ${net.name}` : 'not connected';
  if (t.type === 'net' && net) return `${net.pins.length === 1 ? 'one pin' : `${net.pins.length} pins`}${net.power ? `, ${net.power === '0V' ? 'ground' : net.power}` : ''}`;
  return p?.footprint ?? '';
}

/** 알림의 표시를 놓을 곳(격자). 부품이면 주황 점선(글까지 두른 네모)의 오른쪽 위, 넷이면 그 첫 핀, 둘 다 없으면 그림의 왼쪽 위다. 같은 곳의 알림은 하나로 묶는다 */
export function noticeSpots(L, list, netIndex) {
  const byPart = new Map(L.parts.map((p) => [p.id, p]));
  const out = [];
  for (const n of list) {
    let at = null;
    const part = n.parts.map((id) => byPart.get(id)).find(Boolean);
    if (part) at = [part.foot.x1 + 0.8, part.foot.y0 - 0.8];
    else if (n.nets.length) {
      const k = netIndex.get(n.nets[0]);
      const pin = L.parts.flatMap((p) => p.pins).find((q) => q.net === k);
      if (pin) at = [pin.x, pin.y - 1];
    }
    if (!at) at = [L.bounds.x0, L.bounds.y0];
    const same = out.find((x) => x.at[0] === at[0] && x.at[1] === at[1]);
    if (same) { same.list.push(n); continue; }
    out.push({ at, list: [n] });
  }
  return out;
}

/** 끈 네모(격자) 안에 가운데가 들어온 부품들 */
export function partsIn(L, band) {
  return L.parts.filter((p) => {
    const [x, y] = [(p.body.x0 + p.body.x1) / 2, (p.body.y0 + p.body.y1) / 2];
    return x >= band.x0 && x <= band.x1 && y >= band.y0 && y <= band.y1;
  }).map((p) => ({ type: 'part', id: p.id }));
}

/**
 * 그림이 모두 들어오는 보기. b 는 그림의 네모(px), w 와 h 는 칸의 크기(px), top 은 위에서 덮는 높이(px)다.
 * cx 와 cy 는 칸의 한가운데에 오는 그림의 점, k 는 화면 1px 에 드는 그림의 px 다. 작은 회로를 너무 크게 키우지 않는다.
 */
export function fitView(b, w, h, top = 0) {
  const pad = 24;
  const [bw, bh] = [b.x1 - b.x0, b.y1 - b.y0];
  const k = Math.max(bw / Math.max(40, w - pad * 2), bh / Math.max(40, h - pad * 2 - top), 1 / 2.5);
  return { cx: b.x0 + bw / 2, cy: b.y0 + bh / 2 - (top / 2) * k, k };
}
