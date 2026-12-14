// 컷의 띠: 번호, 이름, 길이, 첫 순간의 작은 그림. 작은 그림은 장면과 같은 renderer 로 하나씩 만들고, 보이는 컷부터 한다. 바뀐 컷만 다시 만든다.
import { el, toast } from './dom.js';
import { firstMoment, isTextOnly } from './thumb.js';

const W = 286;
const H = 160;
/** 그림 한 장 사이에 쓰는 시간(ms). 컷이 많아도 화면이 멈추지 않게 이만큼 하고 쉰다. */
const BUDGET = 8;

export function makeStrip(app, root) {
  const cards = new Map(); // 컷 id -> { node, go, pic, text, num, name, long, key, dirty }
  let timer = null;
  let told = false;

  const cardOf = (shot) => {
    const c = { key: null, dirty: true };
    c.pic = el('canvas', { width: W, height: H, 'aria-hidden': 'true' });
    c.text = el('div', { class: 'words' });
    c.num = el('b');
    c.name = el('span');
    c.long = el('i');
    c.go = el('button', { type: 'button', class: 'go', on: { click: (e) => app.openShot(shot.id, e.ctrlKey || e.metaKey || e.shiftKey) } }, c.pic, c.text, el('div', { class: 'cap' }, c.num, c.name, c.long));
    c.node = el('div', { class: 'cut', 'data-shot': shot.id }, c.go);
    return c;
  };

  const draw = (shot, c) => {
    const { key, world, camera } = firstMoment(app.ix, shot.id);
    c.dirty = false;
    if (key === c.key) return false;
    c.pic.getContext('2d').putImageData(app.stage.picture(world, camera, W, H), 0, 0);
    c.key = key;
    c.node.setAttribute('data-drawn', String(Number(c.node.getAttribute('data-drawn') ?? 0) + 1));
    return true;
  };

  /** 다음에 그릴 컷: 띠에 보이는 것이 먼저다. */
  const next = () => {
    const wait = [...app.ix.shots.values()].filter((s) => !isTextOnly(s) && cards.get(s.id)?.dirty);
    if (!wait.length) return null;
    const a = root.scrollLeft - 160;
    const b = root.scrollLeft + root.clientWidth + 10;
    return wait.find((s) => { const x = cards.get(s.id).node.offsetLeft - root.offsetLeft; return x >= a && x <= b; }) ?? wait[0];
  };
  const work = () => {
    timer = null;
    if (!app.ix || !app.stage || app.lost) return;
    // 재생하거나 끄는 동안에는 장면을 먼저 그린다
    if (app.playing || app.dragging) { timer = setTimeout(work, 250); return; }
    const end = performance.now() + BUDGET;
    let drew = false;
    try {
      for (let s = next(); s && performance.now() < end; s = next()) drew = draw(s, cards.get(s.id)) || drew;
    } catch (err) {
      // 작은 그림을 만들지 못해도 컷의 글과 장면은 그대로 쓴다
      if (!told) { told = true; toast(`Could not draw the small pictures of the cuts: ${err.message}`, true); }
      return;
    }
    if (drew) app.redraw();
    if (next()) timer = setTimeout(work, 16);
    else root.setAttribute('data-ready', '');
  };
  const schedule = () => { root.removeAttribute('data-ready'); timer ??= setTimeout(work, 0); };

  /** 읽은 뒤: 카드를 컷의 차례로 맞추고 작은 그림을 다시 볼 것으로 표시한다. all 이면 모두 새로 그린다(WebGL 을 잃었다가 돌아온 때). */
  const update = (all = false) => {
    const shots = [...app.ix.shots.values()];
    for (const [id, c] of cards) if (!app.ix.shots.has(id)) { c.node.remove(); cards.delete(id); }
    root.querySelector('.none')?.remove();
    if (!shots.length) root.append(el('p', { class: 'none' }, 'No cuts yet. Tell the AI what happens and it writes the list of cuts.'));
    shots.forEach((s, i) => {
      let c = cards.get(s.id);
      if (!c) { c = cardOf(s); cards.set(s.id, c); }
      if (root.children[i] !== c.node) root.insertBefore(c.node, root.children[i] ?? null);
      const words = isTextOnly(s) || !app.stage;
      c.pic.hidden = words;
      c.text.hidden = !words;
      c.text.textContent = s.action || 'No description yet';
      c.num.textContent = String(i + 1);
      c.name.textContent = s.name || s.id;
      c.long.textContent = `${s.length.toFixed(1)} s`;
      c.go.title = s.action ? `${s.name || s.id}: ${s.action}` : s.name || s.id;
      c.go.setAttribute('aria-label', `Cut ${i + 1}, ${s.name || s.id}, ${s.length.toFixed(1)} s`);
      c.dirty = true;
      if (all) c.key = null;
    });
    links();
    mark();
    schedule();
  };

  /** 링크 표시만 다시 단다. */
  const links = () => { for (const [id, c] of cards) { c.node.querySelector('.lk')?.remove(); const b = app.links.mark(id, 'strip'); if (b) c.node.append(b); } };

  /** 보고 있는 컷과 AI 가 보인 컷의 표시. */
  const mark = () => {
    for (const [id, c] of cards) {
      const on = app.watch?.shot === id;
      c.node.classList.toggle('on', on);
      c.go.setAttribute('aria-current', on ? 'true' : 'false');
      c.node.classList.toggle('ai', Boolean(app.shown?.targets.includes(id)));
    }
  };
  const reveal = (id) => { const c = cards.get(id); if (!c) return; const x = c.node.offsetLeft - root.offsetLeft; if (x < root.scrollLeft || x + c.node.offsetWidth > root.scrollLeft + root.clientWidth) root.scrollLeft = x - (root.clientWidth - c.node.offsetWidth) / 2; };

  root.addEventListener('scroll', () => { if (next()) schedule(); app.keep(); }, { passive: true });
  // 세로 휠로도 옆으로 넘긴다
  root.addEventListener('wheel', (e) => { if (e.deltaX || !e.deltaY) return; e.preventDefault(); root.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY; }, { passive: false });
  return { update, links, mark, reveal, schedule, cards };
}
