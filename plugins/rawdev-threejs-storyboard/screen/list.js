// 옆에서 열리는 목록: 캐릭터와 관절 나무, 소품, 자세, 클립, 코드로 만든 모양. 관절과 소품은 장면과 같은 규칙으로 고르고(7.3절 7번), 자세와 클립은 누르면 그것을 본다.
import { el, icon, keepFocus } from './dom.js';
import { TD } from '../src/draw.js';
import { keyOf, words } from './pick.js';

const many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** 소품을 부모 아래에 놓은 차례 [{ prop, depth }]. Shift 로 고를 때도 이 차례를 쓴다. */
export function propOrder(ix) {
  const out = [];
  const all = [...ix.props.values()];
  const put = (parent, depth) => { for (const p of all) if ((p.parent !== null && ix.props.has(p.parent) ? p.parent : null) === parent) { out.push({ prop: p, depth }); if (depth < 60) put(p.id, depth + 1); } };
  put(null, 0);
  return out;
}

export function makeList(app, root) {
  /** 편 캐릭터. 처음에는 모두 접혀 있다. */
  const open = new Set();
  const how = (e) => (e.ctrlKey || e.metaKey ? 'toggle' : e.shiftKey ? 'span' : 'one');

  const line = (id, depth, label, opts) => {
    const { item, on, small, fold, click, title } = opts;
    const pickable = Boolean(click);
    const row = el('div', {
      class: `row${on ? ' on' : ''}${app.shown?.targets.includes(id) ? ' ai' : ''}`, 'data-row': item ? keyOf(item) : id, style: { 'padding-left': `${depth * 12}px` },
      on: item ? { pointerenter: () => app.setHover(item), pointerleave: () => app.setHover(null) } : {},
    },
    fold ?? el('span', { class: 'gap' }),
    pickable ? el('button', { type: 'button', class: 'name', 'data-keep': `row:${item ? keyOf(item) : id}`, 'aria-pressed': on ? 'true' : 'false', title: title ?? label, on: { click } }, label) : el('span', { class: 'name', title: title ?? label }, label),
    small ? el('small', {}, small) : null,
    item && item.joint ? null : app.links.mark(id, 'list'));
    return [row, item && item.joint ? null : app.links.blocks(id, 'list')];
  };

  const people = (ix, picked) => [...ix.characters.values()].flatMap((c) => {
    const tree = TD.jointTree(ix, c.id);
    const on = open.has(c.id);
    const toggle = () => { if (on) open.delete(c.id); else open.add(c.id); update(); };
    const fold = el('button', { type: 'button', class: 'fold', 'aria-expanded': on ? 'true' : 'false', 'aria-label': `${on ? 'Fold' : 'Unfold'} the joints of ${c.name || c.id}`, 'data-keep': `fold:${c.id}`, on: { click: toggle } }, icon('fold'));
    const inside = app.pick.items.filter((x) => x.character === c.id).length;
    const head = line(c.id, 0, c.name || c.id, { fold, click: toggle, title: `${c.name || c.id}: show its joints`, small: inside ? `${inside} picked` : many(tree.length, 'joint') });
    if (!on) return head;
    const depth = [];
    return [...head, ...tree.flatMap((j, i) => {
      depth[i] = j.parent < 0 ? 1 : depth[j.parent] + 1;
      const item = { character: c.id, joint: j.key, part: null };
      return line(c.id, Math.min(depth[i], 9), words(j.key), { item, on: picked.has(keyOf(item)), click: (e) => app.clickItem(item, how(e), TD.jointPos(ix, app.world, c.id, j.key)) });
    })];
  });

  const things = (ix, picked) => propOrder(ix).flatMap(({ prop, depth }) => {
    const item = { prop: prop.id, part: null };
    const shape = prop.shape === 'model' ? ix.models.get(prop.model)?.name ?? 'shape' : prop.shape;
    const m = app.world.props.get(prop.id);
    return line(prop.id, Math.min(depth, 9), prop.name || prop.id, { item, on: picked.has(prop.id), small: prop.hidden ? 'hidden' : shape, click: (e) => app.clickItem(item, how(e), m ? TD.mPos(m) : null) });
  });

  const update = () => {
    if (!app.side || !app.ix || !app.world) return;
    const { ix } = app;
    const picked = new Set(app.pick.items.map(keyOf));
    const part = (title, rows) => (rows.length ? [el('h2', {}, title), ...rows] : []);
    const watchRow = (id, name, small, watch) => line(id, 0, name || id, { on: app.watch?.pose === id || app.watch?.clip === id, small, click: () => app.openWatch(watch), title: `Show ${name || id}` });
    const top = root.scrollTop;
    keepFocus(root, () => root.replaceChildren(...[
      part('Characters', people(ix, picked)),
      part('Props', things(ix, picked)),
      part('Poses', [...ix.poses.values()].flatMap((p) => watchRow(p.id, p.name, ix.characters.get(p.character)?.name, { pose: p.id }))),
      part('Clips', [...ix.clips.values()].flatMap((k) => watchRow(k.id, k.name, `${k.length.toFixed(1)} s`, { clip: k.id }))),
      part('Shapes', app.body.models.flatMap((m) => line(m.id, 0, m.name || m.id, { small: `${m.lines ? many(m.lines, 'line') : 'Imported GLB'}, ${many(m.parts.length, 'part')}` }))),
    ].flat(2).filter(Boolean)));
    if (!root.children.length) root.append(el('h2', {}, 'Nothing is here yet'));
    root.scrollTop = top;
  };
  /** 고른 것이나 AI 가 보인 것이 목록에 보이게 편다. */
  const reveal = (id, joint = null) => {
    if (joint !== null && !open.has(id)) { open.add(id); update(); }
    const row = [...root.querySelectorAll('[data-row]')].find((r) => r.dataset.row === (joint === null ? id : `${id}/${joint}`));
    row?.scrollIntoView({ block: 'nearest' });
  };
  return { update, reveal, open };
}
