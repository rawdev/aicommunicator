// 다른 화면의 record 로 나가는 링크의 표시(draft_plugin_floorplan.md 5절). 방은 이름 옆에, 벽과 문과 가구는 그 위에, 층은 왼쪽 위에 둔다. 누르면 대상의 글을 화면 안에서 펼친다.
// 링크는 AI 가 만든다. 화면에는 만드는 버튼이 없고, 대상 화면을 여는 것은 호스트의 링크 칸이 한다.
import { linksBlock, linksByRecord, linksCountLine } from '@aic/plugin-sdk/links';
import { call } from './host.js';
import { el, icon, toast } from './dom.js';

export function makeLinks(app, panel) {
  let map = new Map();      // record id -> 나가는 링크
  let open = null;          // 편 record id
  let detail = null;        // 편 record 의 글까지 읽은 답
  const folded = new Set(); // 사람이 접은 링크 id

  const draw = () => {
    panel.hidden = !open;
    if (!open) { panel.replaceChildren(); return; }
    panel.replaceChildren(el('h2', {}, `Linked from ${app.recordName(open)}`), ...(map.get(open) ?? []).map((l) => linksBlock(document, l, {
      open: !folded.has(l.id),
      detail: detail?.links?.find((x) => x.id === l.id) ?? null,
      onToggle: () => { if (folded.has(l.id)) folded.delete(l.id); else folded.add(l.id); draw(); },
    })));
  };
  const load = async () => { const id = open; try { const got = await call('readLinks', { record: id }); if (open === id) { detail = got; draw(); } } catch (err) { toast(err.message, true); } };
  const toggle = (id) => { open = open === id ? null : id; detail = null; app.drawMarks(); draw(); if (open) void load(); };

  /** 표시 하나. 이 record 에서 나가는 링크가 없으면 null. */
  const mark = (id) => {
    const links = map.get(id);
    if (!links?.length) return null;
    const label = `${open === id ? 'Hide' : 'Show'} what ${app.recordName(id)} is linked to: ${links.map((l) => `${l.label || l.id}: ${linksCountLine(l)}`).join('; ')}`;
    return el('button', { type: 'button', class: 'lk', 'data-link-mark': id, 'data-keep': `link:${id}`, 'aria-expanded': open === id ? 'true' : 'false', 'aria-label': label, title: label, on: { click: () => toggle(id) } }, icon('link'), links.length > 1 ? String(links.length) : null);
  };
  /** 다시 읽는다. 호스트가 links 를 밝히지 않았으면 읽지 않는다(옛 호스트는 모르는 부름에 답하지 않는다). 읽지 못하면 링크가 없는 것으로 본다. */
  const read = async () => {
    if (app.caps.links !== true) return;
    try { map = linksByRecord(await call('readLinks', {})); } catch { map = new Map(); }
    if (open && !map.has(open)) open = null;
    app.drawMarks();
    draw();
    if (open) await load();
  };
  return { mark, read, ids: () => [...map.keys()], close: () => { if (!open) return false; toggle(open); return true; } };
}
