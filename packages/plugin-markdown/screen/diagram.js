// Mermaid 그림. 화면 파일 안의 @mermaid-js/tiny(globalThis.mermaid)로 그린다. securityLevel 은 strict 다(draft_plugin_markdown.md 5절).
// 그림 안의 상자와 화살표(flowchart), 참가자와 메시지와 메모(sequence)를 누르면 그것을 고른다. 고른 것은 그림이 지닌 id 와 글로 원문의 줄을 찾는다.
// 그리기는 한 번에 하나씩 한다(Mermaid 는 설정을 전역에 둔다). 같은 원문과 색이면 그린 것을 다시 쓴다.
import { esc } from './dom.js';

const cache = new Map(); // theme + 원문 → { svg } | { error }
let queue = Promise.resolve();
let theme = null;
let counter = 0;

export const mermaidLoaded = () => typeof globalThis.mermaid?.render === 'function';

function use(t) {
  if (theme === t) return;
  theme = t;
  globalThis.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: t, suppressErrorRendering: true, fontFamily: '-apple-system, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif' });
}

/** 오류 글을 한 덩어리로. Mermaid 의 오류는 여러 줄이고 원문 일부를 담는다. */
function errorText(e) {
  const s = String(e?.message ?? e ?? 'unknown error').replace(/\s+$/, '');
  return s.length > 1500 ? `${s.slice(0, 1500)}…` : s;
}

/** 원문 하나를 SVG 글로. 그리지 못하면 { error } 다. */
export function renderMermaid(source, t) {
  const key = `${t}\u0000${source}`;
  const had = cache.get(key);
  if (had) return Promise.resolve(had);
  const job = queue.then(async () => {
    const again = cache.get(key);
    if (again) return again;
    if (!mermaidLoaded()) return { error: 'The diagram library did not load' };
    use(t);
    counter += 1;
    const id = `mmd${counter}`;
    let out;
    try {
      const r = await globalThis.mermaid.render(id, source);
      out = { svg: r.svg };
    } catch (e) {
      out = { error: errorText(e) };
    }
    // 그리다 멈추면 Mermaid 가 body 에 남기는 임시 요소를 지운다
    document.getElementById(`d${id}`)?.remove();
    if (cache.size > 300) cache.clear();
    cache.set(key, out);
    return out;
  });
  queue = job.catch(() => {});
  return job;
}

/** 그린 결과로 그림 자리를 채운다. hits 면 화살표와 메시지 선에 누르기 쉬운 넓은 투명 선을 덧댄다(저장하는 HTML 에는 넣지 않는다). */
export function fillDiagram(box, source, result, hits = true) {
  if (result.error) {
    box.innerHTML = `<div class="mmd-err"><div class="err-msg">This diagram cannot be drawn: ${esc(result.error)}</div><pre>${esc(source)}</pre></div>`;
    return;
  }
  box.innerHTML = result.svg;
  const svg = box.querySelector('svg');
  if (!svg || !hits) return;
  for (const p of svg.querySelectorAll('path.flowchart-link[data-id], line[data-et="message"]')) {
    // 모양만 옮긴다. id 와 data-* 를 두면 그림의 화살표나 메시지로 함께 잡힌다
    const hit = p.cloneNode(false);
    for (const name of hit.getAttributeNames()) if (!['d', 'x1', 'y1', 'x2', 'y2', 'transform'].includes(name)) hit.removeAttribute(name);
    hit.setAttribute('class', 'hit');
    hit.setAttribute('data-hit', p.getAttribute('data-id'));
    p.after(hit);
  }
}

// ---- 그림 안의 것과 원문의 줄 ----

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (id) => new RegExp(`(^|[^\\w-])${escRe(id)}(?![\\w-])`);
const SKIP = /^\s*(%%|classDef\s|class\s|style\s|linkStyle\s|click\s|accTitle|accDescr)/;
const MESSAGE = /^\s*([^\s:;]+?)\s*(<<-->>|<<->>|-->>|->>|-->|->|--x|-x|--\)|-\))\s*[+-]?\s*([^\s:;]+?)\s*:(.*)$/;

/** flowchart 의 상자 id. g.node 의 id 는 "<그림 id>-flowchart-<상자 id>-<번호>" 다. */
function nodeIdOf(g, svgId) {
  const raw = g.getAttribute('id') ?? '';
  const m = new RegExp(`^${escRe(svgId)}-flowchart-(.+)-\\d+$`).exec(raw);
  return m ? m[1] : null;
}

/** 화살표 id(L_A_B_0)를 처음과 끝 상자로 나눈다. 상자 id 에 _ 가 있을 수 있어 그림의 상자 id 로 맞춘다. */
function edgeEnds(dataId, nodes) {
  const m = /^L_(.+)_(\d+)$/.exec(dataId);
  if (!m) return null;
  const body = m[1];
  for (let i = body.indexOf('_'); i > 0; i = body.indexOf('_', i + 1)) {
    const from = body.slice(0, i);
    const to = body.slice(i + 1);
    if (nodes.has(from) && nodes.has(to)) return { from, to, n: Number(m[2]) };
  }
  return null;
}

/** flowchart 에서 상자가 처음 나오는 줄(그림 원문 안의 1부터). */
function nodeLine(lines, id) {
  const re = word(id);
  for (let i = 1; i < lines.length; i += 1) if (!SKIP.test(lines[i]) && re.test(lines[i])) return i + 1;
  return null;
}

/** flowchart 에서 from 에서 to 로 가는 n 번째(0부터) 화살표가 있는 줄. */
function edgeLine(lines, from, to, n) {
  let seen = 0;
  const a = word(from);
  const b = word(to);
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (SKIP.test(line)) continue;
    const ma = a.exec(line);
    if (!ma) continue;
    // to 가 from 뒤에 있고 그 사이에 화살표(--, ==, -.)가 있다
    const rest = line.slice(ma.index + ma[0].length);
    const mb = b.exec(rest);
    if (!mb || !/--|==|-\./.test(rest.slice(0, mb.index + 1))) continue;
    if (seen === n) return i + 1;
    seen += 1;
  }
  return null;
}

function participantLine(lines, id) {
  const decl = new RegExp(`^\\s*(participant|actor|create\\s+participant|create\\s+actor)\\s+${escRe(id)}(\\s|$)`);
  for (let i = 1; i < lines.length; i += 1) if (decl.test(lines[i])) return i + 1;
  return nodeLine(lines, id);
}

/** sequence 의 k 번째(0부터) 메시지가 있는 줄. */
function messageLine(lines, k) {
  let seen = 0;
  for (let i = 1; i < lines.length; i += 1) {
    if (SKIP.test(lines[i]) || !MESSAGE.test(lines[i])) continue;
    if (seen === k) return i + 1;
    seen += 1;
  }
  return null;
}

function noteLine(lines, k) {
  let seen = 0;
  for (let i = 1; i < lines.length; i += 1) {
    if (!/^\s*note\s/i.test(lines[i])) continue;
    if (seen === k) return i + 1;
    seen += 1;
  }
  return null;
}

const textOf = (n) => (n?.textContent ?? '').replace(/\s+/g, ' ').trim();

/**
 * 누른 곳이 그림 안의 무엇인지. { type, id?, label?, from?, to?, rel? } 이고 rel 은 그림 원문 안의 줄 번호(첫 줄 1)다. 그림의 빈 곳이면 null.
 * source 는 그림의 원문(```mermaid 안의 글)이다.
 */
export function itemAt(target, svg, source) {
  const lines = source.split('\n');
  const svgId = svg.getAttribute('id') ?? '';
  const kind = svg.getAttribute('aria-roledescription') ?? '';
  if (/flowchart/.test(kind)) {
    const nodes = new Set([...svg.querySelectorAll('g.node')].map((g) => nodeIdOf(g, svgId)).filter(Boolean));
    const node = target.closest('g.node');
    if (node) {
      const id = nodeIdOf(node, svgId);
      if (id) return { type: 'node', id, label: textOf(node), rel: nodeLine(lines, id) };
    }
    const edgeEl = target.closest('[data-hit], path.flowchart-link[data-id], g.edgeLabel');
    const dataId = edgeEl?.getAttribute('data-hit') ?? edgeEl?.getAttribute('data-id') ?? edgeEl?.querySelector('[data-id]')?.getAttribute('data-id');
    if (dataId) {
      const ends = edgeEnds(dataId, nodes);
      const label = textOf(svg.querySelector(`g.edgeLabel g.label[data-id="${CSS.escape(dataId)}"]`));
      return { type: 'edge', id: dataId, ...(label ? { label } : {}), ...(ends ? { from: ends.from, to: ends.to, rel: edgeLine(lines, ends.from, ends.to, ends.n) } : {}) };
    }
    return null;
  }
  if (kind === 'sequence') {
    const part = target.closest('[data-et="participant"], [data-et="life-line"]') ?? (target.closest('rect.actor, text.actor') && target.closest('g'));
    const partId = part?.getAttribute('data-id') ?? part?.querySelector('[name]')?.getAttribute('name');
    if (partId) return { type: 'participant', id: partId, label: textOf(svg.querySelector(`[data-et="participant"][data-id="${CSS.escape(partId)}"]`) ?? part), rel: participantLine(lines, partId) };
    const note = target.closest('[data-et="note"]');
    if (note) {
      const k = [...svg.querySelectorAll('[data-et="note"]')].indexOf(note);
      return { type: 'note', label: textOf(note), rel: noteLine(lines, k) };
    }
    let msg = target.closest('[data-et="message"]');
    const hit = target.closest('[data-hit]');
    if (!msg && hit) msg = svg.querySelector(`[data-et="message"][data-id="${CSS.escape(hit.getAttribute('data-hit'))}"]`);
    if (!msg && target.closest('text.messageText')) {
      // 메시지 글은 그 선 바로 앞에 있다
      let n = target.closest('text.messageText').nextElementSibling;
      while (n && n.getAttribute('data-et') !== 'message' && !n.matches('text.messageText')) n = n.nextElementSibling;
      if (n?.getAttribute('data-et') === 'message') msg = n;
    }
    if (msg) {
      const all = [...svg.querySelectorAll('[data-et="message"]')];
      const k = all.indexOf(msg);
      let label = '';
      for (let p = msg.previousElementSibling; p; p = p.previousElementSibling) {
        if (p.matches('text.messageText')) { label = textOf(p); break; }
        if (p.getAttribute('data-et') === 'message') break;
      }
      return { type: 'message', id: msg.getAttribute('data-id') ?? '', label, from: msg.getAttribute('data-from') ?? '', to: msg.getAttribute('data-to') ?? '', rel: messageLine(lines, k) };
    }
    return null;
  }
  return null;
}

/** 고른 것의 요소. 다시 그린 뒤 표시를 다시 단다. */
export function itemElement(svg, item) {
  const svgId = svg.getAttribute('id') ?? '';
  if (item.type === 'node') return [...svg.querySelectorAll('g.node')].find((g) => nodeIdOf(g, svgId) === item.id) ?? null;
  if (item.type === 'edge') return svg.querySelector(`path.flowchart-link[data-id="${CSS.escape(item.id)}"]`);
  if (item.type === 'participant') return svg.querySelector(`[data-et="participant"][data-id="${CSS.escape(item.id)}"]`);
  if (item.type === 'message') return svg.querySelector(`[data-et="message"][data-id="${CSS.escape(item.id)}"]`);
  if (item.type === 'note') return [...svg.querySelectorAll('[data-et="note"]')].find((n) => textOf(n) === item.label) ?? null;
  return null;
}

/** 그림의 원문(```mermaid 안의 글)을 그 자리의 pre 에서. */
export const sourceOfBox = (box) => box.dataset.source ?? box.querySelector('.mmd-src')?.textContent ?? '';
