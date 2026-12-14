// 고른 것의 계산과 화면의 맞춤. DOM 을 쓰지 않아 시험(src/screen.test.ts)이 그대로 부른다.
import { kindIn } from '../src/plan.ts';
import { MOST_PICKED, SELECTION } from '../src/say.ts';

/** items 는 { type, id, at? }, note 는 누른 느낌표 { text, ids } */
export const emptyPick = () => ({ items: [], note: null });
const has = (pick, t) => pick.items.some((x) => x.id === t.id);
/** 하나를 고른다. add 면 더하거나 뺀다. 빈 곳(null)을 그냥 누르면 모두 푼다. */
export function choose(pick, t, add) {
  if (!t) return add ? pick : emptyPick();
  if (!add) return { items: [t], note: null };
  return { items: has(pick, t) ? pick.items.filter((x) => x.id !== t.id) : [...pick.items, t].slice(0, MOST_PICKED), note: null };
}
/** 끌어서 여럿을 고른다. */
export const chooseMany = (pick, list, add) => ({ items: (add ? [...pick.items, ...list.filter((t) => !has(pick, t))] : list).slice(0, MOST_PICKED), note: null });
/** 같은 곳을 다시 눌렀을 때 그 아래의 것. all 은 그 점에 겹쳐 있는 것들이다. */
export function below(all, pick) {
  if (pick.items.length !== 1) return all[0] ?? null;
  return all[(all.findIndex((t) => t.id === pick.items[0].id) + 1) % all.length] ?? null;
}
/** 다시 읽은 층에 없는 것을 뺀다. 그대로면 같은 값을 돌려준다. */
export function keepPick(pick, m, notes) {
  const items = m ? pick.items.filter((t) => kindIn(m, t.id) === t.type) : [];
  const note = pick.note && notes.some((n) => n.text === pick.note.text) ? pick.note : null;
  return items.length === pick.items.length && note === pick.note ? pick : { items, note };
}
/** 호스트에 보내는 모양. 논리의 readPick 이 이것을 읽는다. */
export function payloadOf(floor, pick, mode) {
  return {
    payload: {
      kind: SELECTION, floor,
      items: pick.items.map((t) => ({ type: t.type, id: t.id, ...(t.type === 'room' && t.at ? { at: t.at.map(Math.round) } : {}) })),
      ...(pick.note ? { note: { text: pick.note.text.slice(0, 500), ids: pick.note.ids } } : {}),
      view: mode,
    },
    records: pick.items.map((t) => t.id),
  };
}

/** 가까이 있는 알림은 느낌표 하나로 묶는다. */
export function gather(notes, near = 26) {
  const out = [];
  for (const n of notes) {
    const same = out.find((x) => Math.hypot(x.at[0] - n.at[0], x.at[1] - n.at[1]) < near);
    if (!same) { out.push({ at: n.at, ids: [...n.ids], text: n.text, count: 1 }); continue; }
    same.ids = [...new Set([...same.ids, ...n.ids])];
    same.text = `${same.text}. ${n.text}`;
    same.count += 1;
  }
  return out;
}

/** 표시가 먼저 놓은 것들(put)과 겹치면 그 오른쪽으로 비킨 점(px). 작게 보거나 3D 에서 앞뒤로 겹칠 때도 하나씩 누를 수 있다 */
export function clearOf(at, put, size = 25) {
  let q = at;
  for (let i = 0; i < put.length; i += 1) {
    const over = put.find((p) => Math.abs(p[0] - q[0]) < size && Math.abs(p[1] - q[1]) < size);
    if (!over) break;
    q = [over[0] + size, q[1]];
  }
  return q;
}

/**
 * 그림이 모두 들어오는 보기. b 는 벽의 네모, room 은 그 바깥에 두는 여백(cm, 치수가 왼쪽과 위에 있다), w 와 h 는 칸의 크기(px),
 * foot 은 아래 버튼이 덮는 높이(px)다. cx 와 cy 는 칸의 한가운데에 오는 평면의 점, k 는 1px 의 cm 다.
 */
export function fitView(b, room, w, h, foot) {
  const pad = 10;
  const [bw, bh] = [b.x1 - b.x0 + room.before + room.after, b.y1 - b.y0 + room.before + room.after];
  const k = Math.max(bw / Math.max(40, w - pad * 2), bh / Math.max(40, h - pad * 2 - foot), 0.2);
  return { cx: b.x0 - room.before + bw / 2, cy: b.y0 - room.before + bh / 2 + (foot / 2) * k, k };
}
