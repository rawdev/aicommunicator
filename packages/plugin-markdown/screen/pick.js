// 고른 것과 AI 에게 보내는 모양(draft_plugin_markdown.md 4.2절, 4.3절). 고른 것은 화면의 메모리에만 있고 다음 모양 중 하나다.
//   { type: 'block', b }                     블록 하나(문단, 표의 칸, 코드 블록, 글 안의 수식이나 그림 등)
//   { type: 'section', b }                   제목 b 와 그 아래 절 전체
//   { type: 'code-lines', b, a, z }          코드 블록 b 의 a 번째부터 z 번째 줄(블록 안의 줄 번호)
//   { type: 'source-lines', from, to }       원문의 줄
//   { type: 'text', b1, b2, text, before, after }   끌어 고른 글자(b1 에서 b2 블록까지)
//   { type: 'mermaid-item', b, item }        Mermaid 그림 b 안의 상자, 화살표, 참가자, 메시지, 메모
// AI 가 받는 곳 하나(PickItem)는 논리의 describeSelection 이 읽는다(src/logic.ts).
import { mdSectionTo } from '../src/md.js';

export const SELECTION_FORMAT = 'aic.markdown/selection-1';
/** 선택 내용은 64KB 를 넘지 못한다. 이 안에서 싣고 나머지는 수만 보낸다. */
export const PICK_BYTES = 48 * 1024;
export const PICK_ITEMS = 200;
export const SOURCE_CHARS = 4000;
const TEXT_CHARS = 2000;

export const pickKey = (p) => {
  switch (p.type) {
    case 'block': return `b${p.b}`;
    case 'section': return `s${p.b}`;
    case 'code-lines': return `c${p.b}:${p.a}-${p.z}`;
    case 'source-lines': return `l${p.from}-${p.to}`;
    case 'text': return `t${p.b1}-${p.b2}:${p.text}`;
    case 'mermaid-item': return `m${p.b}:${p.item.type}:${p.item.id ?? p.item.label}`;
    default: return JSON.stringify(p);
  }
};

/** 줄이 속한 제목들(문서 바로 아래 제목의 줄기). */
export function pathAt(model, line) {
  let best = null;
  for (const h of model.headings) if (h.from <= line && h.end >= line && (!best || h.from > best.from)) best = h;
  return best ? [...best.path, best.text] : [];
}

/** 코드 블록의 첫 내용 줄의 원문 줄 번호. 울타리(```)가 있으면 그 다음 줄이다. */
export const codeFirstLine = (block) => block.from + (block.fenced ? 1 : 0);

/** 고른 것의 원문 줄 범위. 그 블록이 없어졌으면 null. */
export function pickLines(model, p) {
  if (p.type === 'source-lines') return p.to <= model.lines.length ? [p.from, p.to] : null;
  const block = model.blocks[p.b ?? p.b1];
  if (!block) return null;
  if (p.type === 'section') {
    const h = model.headings.find((x) => x.b === p.b);
    return h ? [h.from, mdSectionTo(model, h)] : null;
  }
  if (p.type === 'code-lines') return [codeFirstLine(block) + p.a - 1, codeFirstLine(block) + p.z - 1];
  if (p.type === 'text') {
    const last = model.blocks[p.b2] ?? block;
    return [Math.min(block.from, last.from), Math.max(block.to, last.to)];
  }
  return [block.from, block.to];
}

const linesText = (model, [from, to]) => model.lines.slice(from - 1, to).join('\n');

/**
 * 고른 것 하나를 AI 가 받는 곳 하나로. errors 는 그리지 못한 Mermaid 그림과 수식의 오류(블록 번호 → 글)다.
 * 블록이 없어졌으면 null.
 */
export function pickItem(model, p, errors) {
  const lines = pickLines(model, p);
  if (!lines) return null;
  const block = p.b !== undefined ? model.blocks[p.b] : p.b1 !== undefined ? model.blocks[p.b1] : null;
  let source = linesText(model, lines);
  const cut = source.length > SOURCE_CHARS;
  if (cut) source = source.slice(0, SOURCE_CHARS);
  const item = { kind: 'block', lines, source, path: block ? block.path.slice() : pathAt(model, lines[0]), ...(cut ? { cut: true } : {}) };
  if (p.type === 'section') {
    const h = model.headings.find((x) => x.b === p.b);
    return { ...item, kind: 'section', path: h.path.slice(), heading: { level: h.level, text: h.text } };
  }
  if (p.type === 'source-lines') return { ...item, kind: 'source-lines', path: pathAt(model, lines[0]) };
  if (p.type === 'text') {
    return { ...item, kind: 'text', text: p.text.slice(0, TEXT_CHARS), ...(p.before ? { before: p.before } : {}), ...(p.after ? { after: p.after } : {}) };
  }
  if (p.type === 'code-lines') return { ...item, kind: 'code-lines', code: { language: block.language ?? '', codeLines: [p.a, p.z] } };
  if (p.type === 'mermaid-item') {
    const it = p.item;
    const at = it.rel ? codeFirstLine(block) + it.rel - 1 : undefined;
    return {
      ...item,
      kind: 'mermaid-item',
      mermaid: {
        diagram: block.diagram ?? '',
        item: { type: it.type, ...(it.id ? { id: it.id } : {}), ...(it.label ? { label: it.label } : {}), ...(it.from ? { from: it.from } : {}), ...(it.to ? { to: it.to } : {}), ...(at ? { line: at } : {}) },
        ...(errors.get(p.b) ? { error: errors.get(p.b) } : {}),
      },
    };
  }
  // 블록 하나
  const out = { ...item, kind: block.kind };
  switch (block.kind) {
    case 'heading':
      out.heading = { level: block.level, text: block.text };
      break;
    case 'code':
      out.code = { language: block.language ?? '' };
      break;
    case 'table':
      out.table = { columns: block.columns, rows: block.rows };
      break;
    case 'table-row': {
      const table = model.blocks[block.parent];
      out.table = { row: block.row, columns: table?.columns };
      break;
    }
    case 'table-cell':
      out.table = { row: block.row, column: block.column, header: block.header, cell: block.cell };
      break;
    case 'list':
      out.list = { ordered: Boolean(block.ordered) };
      break;
    case 'list-item':
      out.list = { ordered: Boolean(block.ordered), ...(block.task ? { task: true, checked: Boolean(block.checked) } : {}) };
      break;
    case 'image':
      out.image = { alt: block.alt ?? '', src: block.src ?? '' };
      break;
    case 'math': {
      const tex = block.tex ?? '';
      const err = errors.get(p.b);
      out.math = { tex: tex.slice(0, SOURCE_CHARS), display: Boolean(block.display), ...(err ? { error: err } : {}) };
      break;
    }
    case 'mermaid':
      out.mermaid = { diagram: block.diagram ?? '', ...(errors.get(p.b) ? { error: errors.get(p.b) } : {}) };
      break;
    default:
      break;
  }
  return out;
}

/** UTF-8 로 보낼 때의 바이트(대략이 아니라 정확히). */
export function utf8Bytes(s) {
  let n = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i += 1; } else n += 3;
  }
  return n;
}

/** 보낼 선택 내용. 원문의 차례로 두고, 크기 한도를 넘는 곳은 수(more)만 보낸다. */
export function selectionPayload(model, picks, rev, doc, errors) {
  const items = [];
  let more = 0;
  let size = 300;
  const all = picks.map((p) => pickItem(model, p, errors)).filter(Boolean).sort((x, y) => x.lines[0] - y.lines[0] || x.lines[1] - y.lines[1]);
  for (const it of all) {
    const add = utf8Bytes(JSON.stringify(it)) + 1;
    if (items.length >= PICK_ITEMS || size + add > PICK_BYTES) {
      more += 1;
      continue;
    }
    size += add;
    items.push(it);
  }
  return { format: SELECTION_FORMAT, rev, doc, items, ...(more ? { more } : {}) };
}

const KIND_WORDS = {
  heading: 'Heading', paragraph: 'Paragraph', list: 'List', 'list-item': 'List item', table: 'Table', 'table-row': 'Table row', 'table-cell': 'Table cell',
  code: 'Code block', blockquote: 'Quote', image: 'Picture', math: 'Math', mermaid: 'Diagram',
};

/** 고른 것 하나를 막대에 보일 짧은 글로. */
export function pickLabel(model, p) {
  const lines = pickLines(model, p);
  const at = lines ? (lines[0] === lines[1] ? `L${lines[0]}` : `L${lines[0]}-${lines[1]}`) : '';
  const short = (s, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  switch (p.type) {
    case 'section': {
      const h = model.headings.find((x) => x.b === p.b);
      return `Section "${short(h?.text ?? '')}" ${at}`;
    }
    case 'code-lines': return p.a === p.z ? `Code line ${p.a} ${at}` : `Code lines ${p.a}-${p.z} ${at}`;
    case 'source-lines': return `Source ${at}`;
    case 'text': return `Text "${short(p.text.replace(/\s+/g, ' '), 30)}" ${at}`;
    case 'mermaid-item': {
      const it = p.item;
      const what = { node: 'Box', edge: 'Arrow', participant: 'Participant', message: 'Message', note: 'Note' }[it.type] ?? 'Item';
      // 그림 안의 것은 그것을 쓴 줄을 보인다. 찾지 못했으면 그림의 줄이다
      const block = model.blocks[p.b];
      const line = it.rel && block ? `L${codeFirstLine(block) + it.rel - 1}` : at;
      return `${what} ${it.type === 'edge' && it.from ? `${it.from} → ${it.to}` : it.label ? `"${short(it.label, 30)}"` : it.id ?? ''} ${line}`;
    }
    default: {
      const block = model.blocks[p.b];
      if (!block) return 'Gone';
      if (block.kind === 'table-cell') return `Table cell ${block.header ? `"${short(block.header, 20)}" ` : ''}${at}`;
      if (block.kind === 'heading') return `Heading "${short(block.text ?? '')}" ${at}`;
      return `${(block.inline && block.kind === 'math' ? 'Math in text' : KIND_WORDS[block.kind]) ?? block.kind} ${at}`;
    }
  }
}
