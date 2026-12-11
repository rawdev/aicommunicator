// 플러그인 화면이 자기 record 안에 보이는 링크(rawdev 2026-12-11). 링크(코어 record link, lnk1, lnk2, ...)는 AI 가 core.link.add 로 만들고, 한 record 에서
// 다른 화면의 record 들을 가리킨다. 화면은 호스트의 readLinks 로 읽는다. capabilities() 가 links: true 를 밝힌 호스트만 답한다.
//   readLinks({})          이 화면의 record 에서 나가는 링크 모두. 링크마다 { id, label?, from, screens: [{ instance, title, plugin, targets }], deleted }
//                          이고 글은 없다. 어느 record 에 표시를 달지 아는 데 쓴다(linksByRecord).
//   readLinks({ record })  그 record 의 링크와 대상의 글. 화면마다 scopeLabel 과 text(AI 가 read_concept 의 link 로 받는 것과 같은 좁혀 읽은 글)가 붙는다.
//                          글의 합이 한도를 넘는 링크는 large 이고 text 가 없다. 화면이 대상을 읽지 못했으면 error 다.
// 답에는 base(기준 revision)가 있다. 링크와 대상이 바뀌면 revision 이 생기므로 화면은 change 알림을 받아 개념을 다시 읽을 때 링크도 다시 읽는다.
// 아래 linksBlock 은 링크 하나를 접힌 칸(이름과 "화면 이름: N records")으로 그리고, 펴면 화면마다 글을 보인다. 펴고 접은 것은 화면이 지닌다.
// 이 파일은 타입 없는 보통 JavaScript 다. 화면(ui/index.html)은 플러그인의 build.mjs 가 "links:begin" 과 "links:end" 사이를 화면 파일의 같은 표시 사이에
// 넣어 쓴다(show.js 와 같다). 표시 사이의 글은 import 없이 혼자 돌고, document 대신 받은 doc 으로 요소를 만든다. 글은 글 노드로만 넣는다(HTML 로 읽지 않는다).

// links:begin
/** 칸의 영어 글. 화면은 같은 열쇠의 번역을 opts.words 로 준다. {n} 같은 자리는 linksFill 이 채운다. */
const LINKS_WORDS = {
  link: 'Link {id}',
  record: '{n} record',
  records: '{n} records',
  deleted: 'Deleted: {list}',
  large: 'Too long to show here ({chars} characters). Ask the AI to read this link',
  failed: 'This screen could not read them: {error}',
  removed: '(removed screen)',
  reading: 'Reading...',
  show: 'Show the linked records',
  hide: 'Hide the linked records',
};
/** 칸의 모양. 화면의 색 변수(--line, --muted, --soft, --accent)가 있으면 그것을 쓴다. linksStyle 이 한 번 넣는다. */
const LINKS_CSS = [
  '.aic-links { margin: 2px 0; border: 1px solid var(--line, #dcdfe3); border-radius: 4px; background: var(--panel, transparent); font-size: 13px; }',
  '.aic-links-head { display: flex; gap: 8px; align-items: baseline; width: 100%; padding: 3px 8px; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }',
  '.aic-links-head:hover { color: var(--accent, #1f6a8c); }',
  '.aic-links-name { font-weight: 600; }',
  '.aic-links-count { color: var(--muted, #5f6771); }',
  '.aic-links-body { padding: 2px 8px 6px; border-top: 1px solid var(--line, #dcdfe3); }',
  '.aic-links-screen { margin-top: 4px; color: var(--muted, #5f6771); font-size: 12px; }',
  '.aic-links-text { margin: 2px 0 0; padding: 4px 6px; max-height: 320px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; background: var(--soft, rgba(127, 127, 127, .08)); border-radius: 3px; font: 12px/1.5 ui-monospace, Consolas, monospace; }',
  '.aic-links-note { margin: 4px 0 0; color: var(--muted, #5f6771); font-size: 12px; }',
].join('\n');

/** {name} 자리를 채운다. 없는 이름은 그대로 둔다. */
function linksFill(text, vars) {
  return String(text).replace(/\{(\w+)\}/g, (all, k) => (vars && k in vars ? String(vars[k]) : all));
}

/** 화면이 준 말(opts.words)과 영어 글을 합친다. 글자가 아닌 것은 영어로 둔다. */
function linksWords(words) {
  const out = { ...LINKS_WORDS };
  for (const k of Object.keys(LINKS_WORDS)) if (words && typeof words[k] === 'string' && words[k] !== '') out[k] = words[k];
  return out;
}

/** readLinks({}) 의 답에서 출발 record id 마다의 링크 목록. 모양이 틀린 링크는 뺀다. */
function linksByRecord(read) {
  const out = new Map();
  const list = read && Array.isArray(read.links) ? read.links : [];
  for (const l of list) {
    if (!l || typeof l.id !== 'string' || typeof l.from !== 'string' || !Array.isArray(l.screens)) continue;
    if (!out.has(l.from)) out.set(l.from, []);
    out.get(l.from).push(l);
  }
  return out;
}

/** 링크의 대상 수(지워진 것 빼고). */
function linksTargetCount(link) {
  return (link && Array.isArray(link.screens) ? link.screens : []).reduce((n, x) => n + (Array.isArray(x.targets) ? x.targets.length : 0), 0);
}

/** "Story: 2 records, Plan: 1 record" 처럼 화면마다 대상 수를 잇는 한 줄. */
function linksCountLine(link, words) {
  const w = linksWords(words);
  return (link && Array.isArray(link.screens) ? link.screens : [])
    .map((x) => {
      const n = Array.isArray(x.targets) ? x.targets.length : 0;
      return `${x.title}: ${linksFill(n === 1 ? w.record : w.records, { n })}`;
    })
    .join(', ');
}

/** 칸의 모양을 문서에 한 번 넣는다. head 가 없는 문서(시험)에서는 하지 않는다. */
function linksStyle(doc) {
  if (!doc || !doc.head || (doc.querySelector && doc.querySelector('style[data-aic-links]'))) return;
  const s = doc.createElement('style');
  s.setAttribute('data-aic-links', '');
  s.textContent = LINKS_CSS;
  doc.head.append(s);
}

/**
 * 링크 하나의 칸. 머리는 이름(없으면 "Link lnk1")과 화면마다의 대상 수이고 누르면 opts.onToggle() 을 부른다. opts.open 이면 아래에 화면마다
 * "화면 이름 (플러그인)" 과 글을 보인다. 글이 아직 없으면(readLinks({ record }) 를 기다리는 중) "Reading..." 이다. opts.detail 은 그 record 로 읽은
 * 같은 링크(글이 있는 것)이고, 없으면 link 의 것을 쓴다. 글은 글 노드로만 넣는다.
 */
function linksBlock(doc, link, opts) {
  const o = opts || {};
  const w = linksWords(o.words);
  const make = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    // 글은 글 노드로 넣는다(textContent 와 같이 HTML 로 읽히지 않는다)
    if (text !== undefined) n.append(String(text));
    return n;
  };
  linksStyle(doc);
  const box = make('div', 'aic-links');
  box.setAttribute('data-link', link.id);
  const head = make('button', 'aic-links-head');
  head.setAttribute('type', 'button');
  head.setAttribute('aria-expanded', o.open ? 'true' : 'false');
  head.setAttribute('title', o.open ? w.hide : w.show);
  head.append(make('span', 'aic-links-name', `${o.open ? '▾' : '▸'} ${link.label || linksFill(w.link, { id: link.id })}`), make('span', 'aic-links-count', linksCountLine(link, w)));
  if (typeof o.onToggle === 'function') head.addEventListener('click', (e) => { if (e && e.stopPropagation) e.stopPropagation(); o.onToggle(); });
  box.append(head);
  if (!o.open) return box;
  const d = o.detail && o.detail.id === link.id ? o.detail : link;
  const body = make('div', 'aic-links-body');
  for (const x of Array.isArray(d.screens) ? d.screens : []) {
    const n = Array.isArray(x.targets) ? x.targets.length : 0;
    const title = `${x.title}${x.plugin ? ` (${x.plugin})` : ''}${x.removed ? ` ${w.removed}` : ''}: ${linksFill(n === 1 ? w.record : w.records, { n })}`;
    body.append(make('div', 'aic-links-screen', title));
    if (typeof x.error === 'string') body.append(make('p', 'aic-links-note', linksFill(w.failed, { error: x.error })));
    else if (typeof x.text === 'string') body.append(make('pre', 'aic-links-text', x.text));
    else if (!d.large) body.append(make('p', 'aic-links-note', w.reading));
  }
  if (d.large) {
    const chars = (Array.isArray(d.screens) ? d.screens : []).reduce((s, x) => s + (Number.isFinite(x.chars) ? x.chars : 0), 0);
    body.append(make('p', 'aic-links-note', linksFill(w.large, { chars: chars.toLocaleString('en-US') })));
  }
  if (Array.isArray(d.deleted) && d.deleted.length) body.append(make('p', 'aic-links-note', linksFill(w.deleted, { list: d.deleted.map((x) => (typeof x === 'string' ? x : x.id)).join(', ') })));
  box.append(body);
  return box;
}
// links:end

export { LINKS_WORDS, LINKS_CSS, linksFill, linksWords, linksByRecord, linksTargetCount, linksCountLine, linksStyle, linksBlock };
