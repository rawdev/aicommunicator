// 다른 화면의 record 로 나가는 링크의 표시(7.1절 7번). 컷의 표시는 컷의 띠에, 캐릭터와 소품과 그 밖의 표시는 목록에 둔다. 누르면 대상의 글을 화면 안에서 펼친다.
// 링크는 AI 가 만든다. 화면에는 만드는 버튼이 없고, 대상 화면을 여는 것은 호스트의 링크 칸이 한다.
import { linksBlock, linksByRecord, linksCountLine } from '@aic/plugin-sdk/links';
import { call } from './host.js';
import { el, icon, toast } from './dom.js';

export function makeLinks(app, panel) {
  let map = new Map();          // record id -> 나가는 링크
  const detail = new Map();     // 편 record id -> 글까지 읽은 답
  const folded = new Set();     // 사람이 접은 링크 id
  let strip = null;             // 컷의 띠에서 편 컷 하나
  const inList = new Set();     // 목록에서 편 record

  const changed = (where) => { if (where === 'strip') { app.strip.links(); drawPanel(); } else app.list.update(); };
  const load = async (id, where) => {
    try { const got = await call('readLinks', { record: id }); if (strip === id || inList.has(id)) { detail.set(id, got); changed(where); } } catch (err) { toast(err.message, true); }
  };
  const toggle = (id, where) => {
    if (where === 'strip') strip = strip === id ? null : id;
    else if (inList.has(id)) inList.delete(id); else inList.add(id);
    changed(where);
    if (strip === id || inList.has(id)) void load(id, where);
  };

  /** 표시 하나. 이 record 에서 나가는 링크가 없으면 null. */
  const mark = (id, where) => {
    const links = map.get(id);
    if (!links?.length) return null;
    const on = where === 'strip' ? strip === id : inList.has(id);
    const label = `${on ? 'Hide' : 'Show'} the linked records: ${links.map((l) => `${l.label || l.id}: ${linksCountLine(l)}`).join('; ')}`;
    return el('button', { type: 'button', class: 'lk', 'data-link-mark': id, 'data-keep': `link:${id}`, 'aria-expanded': on ? 'true' : 'false', 'aria-label': label, title: label, on: { click: (e) => { e.stopPropagation(); toggle(id, where); } } }, icon('link'), links.length > 1 ? String(links.length) : null);
  };
  const draw = (id, where) => (map.get(id) ?? []).map((l) => linksBlock(document, l, {
    open: !folded.has(l.id),
    detail: detail.get(id)?.links?.find((x) => x.id === l.id) ?? null,
    onToggle: () => { if (folded.has(l.id)) folded.delete(l.id); else folded.add(l.id); changed(where); },
  }));
  /** 목록의 줄 아래에 펴는 칸들. 펴지 않았으면 null. */
  const blocks = (id, where) => (inList.has(id) && map.has(id) ? el('div', {}, draw(id, where)) : null);
  const drawPanel = () => {
    const shot = strip ? app.ix?.shots.get(strip) : null;
    panel.hidden = !shot;
    if (!shot) { panel.replaceChildren(); return; }
    panel.replaceChildren(el('h2', {}, `Linked from cut ${app.numberOf(shot.id)}, ${shot.name || shot.id}`), ...draw(shot.id, 'strip'));
  };

  /** 다시 읽는다. 호스트가 links 를 밝히지 않았으면 읽지 않는다(옛 호스트는 모르는 부름에 답하지 않는다). 읽지 못하면 링크가 없는 것으로 본다. */
  const read = async () => {
    if (app.caps.links !== true) return;
    let next;
    try { next = linksByRecord(await call('readLinks', {})); } catch { next = new Map(); }
    map = next;
    if (strip && !map.has(strip)) strip = null;
    for (const id of [...inList]) if (!map.has(id)) inList.delete(id);
    await Promise.all([...new Set([...inList, ...(strip ? [strip] : [])])].map(async (id) => { try { detail.set(id, await call('readLinks', { record: id })); } catch { detail.delete(id); } }));
    changed('strip');
    changed('list');
  };
  return { mark, blocks, read, close: () => { if (!strip) return false; strip = null; changed('strip'); return true; } };
}
