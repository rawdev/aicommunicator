// Markdown 문서를 블록으로 읽는 계산. 논리(QuickJS)와 화면이 같은 파일을 esbuild 로 묶어 쓴다(draft_plugin_markdown.md 2절).
// 그래서 사람이 고른 블록의 줄 번호와 AI 가 lines.set 에 주는 줄 번호가 같은 계산에서 나온다. 시각, 난수, DOM 을 쓰지 않는다.
// markdown-it(MIT)에 표와 취소선은 들어 있다. 할 일 목록과 수식($...$, $$...$$)은 아래의 작은 규칙으로 더한다. 원문 HTML 은 끈다.
import MarkdownIt from 'markdown-it';

/** 문서의 한도(UTF-8 바이트). AI 가 한 번에 넘기는 글의 한도와 같다(2절). */
export const MD_MAX_BYTES = 1024 * 1024;
/** 블록의 종류. 사람이 고르는 것과 AI 가 받는 kind 가 같다(4.3절). list 는 목록 항목을 넓힐 때 쓴다. */
export const MD_BLOCK_KINDS = ['heading', 'paragraph', 'list', 'list-item', 'table', 'table-row', 'table-cell', 'code', 'blockquote', 'image', 'math', 'mermaid'];
/** 작업 파일 id. 그림의 주소가 이 모양이면 화면이 readFile 로 보인다(6절). */
export const MD_FILE_ID = /^file-[1-9][0-9]*$/;

/** 글의 UTF-8 바이트 수. QuickJS 에는 TextEncoder 가 없다. */
export function mdUtf8Bytes(text) {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i += 1;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

/** 저장하는 모양: 줄 끝은 \n, 앞의 BOM 은 빼고, 끝의 빈 줄들을 지운 뒤 글이 있으면 \n 하나로 끝낸다. */
export function mdNormalize(text) {
  const t = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  return t === '' ? '' : `${t}\n`;
}

/** 원문의 줄들. 1번 줄이 [0] 이다. 끝의 \n 은 빈 줄을 만들지 않는다. */
export function mdLines(text) {
  if (text === '') return [];
  const parts = text.split('\n');
  if (parts[parts.length - 1] === '') parts.pop();
  return parts;
}

// ---- 더한 문법 ----

const isSpace = (c) => c === 0x20 || c === 0x09 || c === 0x0a;

/** $...$ 수식. 여는 $ 뒤와 닫는 $ 앞에 빈칸이 없고, 닫는 $ 뒤에 숫자가 없어야 한다(값 $5 와 $10 은 수식이 아니다). */
function mathInline(state, silent) {
  const src = state.src;
  if (src.charCodeAt(state.pos) !== 0x24) return false;
  const start = state.pos + 1;
  if (start >= state.posMax || src.charCodeAt(start) === 0x24 || isSpace(src.charCodeAt(start))) return false;
  let end = start;
  for (;;) {
    end = src.indexOf('$', end);
    if (end < 0 || end >= state.posMax) return false;
    let back = 0;
    for (let p = end - 1; p >= start && src.charCodeAt(p) === 0x5c; p -= 1) back += 1;
    const after = src.charCodeAt(end + 1);
    if (back % 2 === 0 && !isSpace(src.charCodeAt(end - 1)) && !(after >= 0x30 && after <= 0x39)) break;
    end += 1;
  }
  if (!silent) {
    const token = state.push('math_inline', 'math', 0);
    token.markup = '$';
    token.content = src.slice(start, end);
  }
  state.pos = end + 1;
  return true;
}

/** $$ 로 여는 수식 블록. 같은 줄이나 뒤의 줄이 $$ 로 끝나면 닫힌다. 닫히지 않으면 수식으로 읽지 않고 env.problems 에 적는다. */
function mathBlock(state, startLine, endLine, silent) {
  let pos = state.bMarks[startLine] + state.tShift[startLine];
  let max = state.eMarks[startLine];
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  if (pos + 2 > max || state.src.slice(pos, pos + 2) !== '$$') return false;
  const first = state.src.slice(pos + 2, max);
  const parts = [];
  let next = startLine;
  let closed = false;
  if (first.trim().length >= 2 && first.trim().endsWith('$$')) {
    parts.push(first.trim().slice(0, -2));
    closed = true;
  } else {
    if (first.trim() !== '') parts.push(first);
    for (;;) {
      next += 1;
      if (next >= endLine) break;
      pos = state.bMarks[next] + state.tShift[next];
      max = state.eMarks[next];
      if (pos < max && state.sCount[next] < state.blkIndent) break;
      const line = state.src.slice(pos, max);
      if (line.trim().endsWith('$$')) {
        const body = line.trim().slice(0, -2);
        if (body.trim() !== '') parts.push(body);
        closed = true;
        break;
      }
      parts.push(line);
    }
  }
  if (!closed) {
    if (!silent && state.env && Array.isArray(state.env.problems)) state.env.problems.push({ kind: 'math-open', line: startLine + 1 });
    return false;
  }
  if (silent) return true;
  state.line = next + 1;
  const token = state.push('math_block', 'math', 0);
  token.block = true;
  token.content = parts.join('\n').trim();
  token.markup = '$$';
  token.map = [startLine, state.line];
  return true;
}

/** - [ ] 와 - [x] 로 시작하는 목록 항목을 할 일로 읽는다. 앞의 표시는 글에서 빼고 항목의 meta.task 에 적는다. */
function taskLists(state) {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue;
    const m = /^\[([ xX])\][ \t]/.exec(t.content);
    const first = t.children && t.children[0];
    if (!m || !first || first.type !== 'text' || !first.content.startsWith(m[0].slice(0, 3))) continue;
    tokens[i - 2].meta = { ...(tokens[i - 2].meta || {}), task: { checked: m[1] !== ' ' } };
    first.content = first.content.slice(3).replace(/^[ \t]/, '');
  }
}

/**
 * 논리와 화면이 함께 쓰는 markdown-it. html 은 끈다(원문 HTML 은 글로 보인다). linkify 는 글 안의 주소를 링크로 만들 뿐 블록과 줄 번호를 바꾸지
 * 않으므로, 링크를 그리지 않는 논리는 끄고 읽는다(QuickJS 에서 4분의 1쯤 빠르다).
 */
export function mdParser({ linkify = true } = {}) {
  const md = new MarkdownIt({ html: false, linkify, typographer: false });
  md.block.ruler.after('blockquote', 'math_block', mathBlock, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.inline.ruler.after('escape', 'math_inline', mathInline);
  md.core.ruler.after('inline', 'task_lists', taskLists);
  return md;
}

// ---- 블록 ----

/** 줄 안의 | 로 칸을 나눈다. \| 는 나누지 않는다(markdown-it 의 표와 같은 규칙). */
export function mdSplitCells(line) {
  const out = [];
  let cur = '';
  let escaped = false;
  for (const ch of line) {
    if (ch === '|' && !escaped) {
      out.push(cur);
      cur = '';
    } else cur += ch;
    escaped = ch === '\\' && !escaped;
  }
  out.push(cur);
  if (out.length && out[0].trim() === '') out.shift();
  if (out.length && out[out.length - 1].trim() === '') out.pop();
  return out;
}

/** 글 토큰들의 평문. 제목과 칸의 이름, 경로에 쓴다. */
export function mdPlain(children) {
  let s = '';
  for (const c of children || []) {
    if (c.type === 'text' || c.type === 'code_inline' || c.type === 'html_inline') s += c.content;
    else if (c.type === 'math_inline') s += `$${c.content}$`;
    else if (c.type === 'softbreak' || c.type === 'hardbreak') s += ' ';
    else if (c.type === 'image') s += mdPlain(c.children);
  }
  return s.replace(/\s+/g, ' ').trim();
}

const CONTAINER = {
  bullet_list_open: 'list',
  ordered_list_open: 'list',
  list_item_open: 'list-item',
  blockquote_open: 'blockquote',
  table_open: 'table',
  tr_open: 'table-row',
};
/** 글 안의 HTML 태그처럼 보이는 것. 비교 기호(a < b)는 잡지 않게 태그 이름 바로 앞에 < 가 붙어야 한다. */
const HTML_TAG = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>/;
const CLOSE = new Set(['bullet_list_close', 'ordered_list_close', 'list_item_close', 'blockquote_close', 'table_close', 'tr_close']);

/** Mermaid 의 첫 낱말 가운데 읽기 쉬운 이름이 따로 있는 것. 나머지(gantt, pie, journey 등)는 첫 낱말 그대로다. */
const MERMAID_NAMES = { graph: 'flowchart', sequenceDiagram: 'sequence', classDiagram: 'class', stateDiagram: 'state', erDiagram: 'ER', requirementDiagram: 'requirement' };

/** Mermaid 원문의 그림 종류. 첫 낱말이고, 주석(%%)과 앞머리(---)는 건너뛴다. */
export function mdMermaidKind(source) {
  let front = false;
  for (const raw of source.split('\n')) {
    const line = raw.trim();
    if (line === '---') {
      front = !front;
      continue;
    }
    if (front || line === '' || line.startsWith('%%')) continue;
    const w = /^([A-Za-z][\w-]*)/.exec(line);
    const word = w ? w[1].replace(/-(beta|v2)$/, '') : '';
    return Object.hasOwn(MERMAID_NAMES, word) ? MERMAID_NAMES[word] : word;
  }
  return '';
}

/**
 * 문서 하나를 읽는다. 돌려주는 것:
 * - lines: 원문의 줄(1번 줄이 [0])
 * - tokens: markdown-it 의 토큰. 블록을 여는 토큰에 attrs 의 data-b(블록 번호)와 meta.b 를 단다. 화면은 이것으로 그린다
 * - blocks: { kind, from, to (1부터, 끝 포함), parent (블록 번호나 -1), path (속한 제목들), ... } 의 목록. 문서 차례다
 * - headings: 문서 바로 아래의 제목(목차와 절). { b, level, text, from, end (절의 끝 줄), path }
 * - images: { b, src, alt, line }
 * - problems: 확인할 것. { kind, line, ... }
 */
export function mdModel(text, md = mdParser()) {
  const lines = mdLines(text);
  const env = { problems: [] };
  const tokens = md.parse(text, env);
  const blocks = [];
  const headings = [];
  const images = [];
  const problems = env.problems;
  const stack = []; // 열린 그릇 블록(목록, 항목, 인용, 표, 행)의 번호
  const heads = []; // 문서 바로 아래 제목의 줄기 { level, text }
  let table = null; // 지금 표 { b, header: 칸 이름들, row }
  let cellCol = 0;

  const top = () => (stack.length ? stack[stack.length - 1] : -1);
  const inBlockquote = () => stack.some((b) => blocks[b].kind === 'blockquote');
  // 끝 줄은 뒤의 빈 줄을 뺀다. markdown-it 의 map 끝은 열린 범위이고 목록 항목은 빈 줄까지 잡는다
  const last = (from0, end0) => {
    let to = end0;
    while (to > from0 + 1 && lines[to - 1] !== undefined && lines[to - 1].trim() === '') to -= 1;
    return to;
  };
  const add = (token, kind, extra) => {
    const b = blocks.length;
    const map = token && token.map;
    const block = { kind, from: map ? map[0] + 1 : 0, to: map ? last(map[0], map[1]) : 0, parent: top(), path: heads.map((h) => h.text), ...extra };
    blocks.push(block);
    if (token) {
      token.meta = { ...(token.meta || {}), b };
      if (token.nesting === 1) token.attrSet('data-b', String(b));
    }
    return b;
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (CONTAINER[t.type]) {
      const kind = CONTAINER[t.type];
      let extra = {};
      if (kind === 'list') extra = { ordered: t.type === 'ordered_list_open' };
      if (kind === 'list-item') {
        const list = blocks[top()];
        extra = { ordered: Boolean(list && list.ordered), ...(t.info ? { number: t.info } : {}), ...(t.meta && t.meta.task ? { task: true, checked: t.meta.task.checked } : {}) };
      }
      if (kind === 'table') {
        table = { b: -1, header: [], row: -1, cols: 0 };
        for (let j = i + 1; j < tokens.length && tokens[j].type !== 'tr_close'; j += 1) if (tokens[j].type === 'inline') table.header.push(mdPlain(tokens[j].children));
        table.cols = table.header.length;
      }
      if (kind === 'table-row') {
        table.row += 1;
        cellCol = 0;
        extra = { row: table.row };
        // 머리줄과 칸 수가 다른 행. markdown-it 은 빈 칸을 채우거나 넘는 칸을 버린다
        const raw = lines[t.map[0]] ?? '';
        const cells = mdSplitCells(inBlockquote() ? raw.replace(/^\s*(?:>\s?)+/, '').trim() : raw.trim());
        if (table.row > 0 && cells.length !== table.cols) problems.push({ kind: 'table-cells', line: t.map[0] + 1, cells: cells.length, columns: table.cols });
      }
      const b = add(t, kind, extra);
      if (kind === 'table') {
        table.b = b;
        blocks[b].columns = table.cols;
      }
      stack.push(b);
      continue;
    }
    if (CLOSE.has(t.type)) {
      const b = stack.pop();
      if (t.type === 'table_close' && table) {
        blocks[b].rows = table.row;
        table = null;
      }
      continue;
    }
    switch (t.type) {
      case 'heading_open': {
        const level = Number(t.tag.slice(1));
        const inline = tokens[i + 1];
        const text = mdPlain(inline && inline.children);
        const root = stack.length === 0;
        if (root) while (heads.length && heads[heads.length - 1].level >= level) heads.pop();
        const b = add(t, 'heading', { level, text });
        if (root) {
          headings.push({ b, level, text, from: blocks[b].from, end: 0, path: blocks[b].path });
          heads.push({ level, text });
        }
        break;
      }
      case 'paragraph_open': {
        // 목록 항목 안의 문단은 따로 고르지 않는다. 항목이 가장 안쪽이다
        const parent = top();
        if (parent >= 0 && blocks[parent].kind === 'list-item') break;
        const inline = tokens[i + 1];
        const kids = ((inline && inline.children) || []).filter((c) => !(c.type === 'softbreak' || (c.type === 'text' && c.content.trim() === '')));
        const only = kids.length === 1 && kids[0].type === 'image' ? kids[0] : kids.length === 3 && kids[0].type === 'link_open' && kids[1].type === 'image' && kids[2].type === 'link_close' ? kids[1] : null;
        const b = add(t, only ? 'image' : 'paragraph', {});
        if (only) {
          only.meta = { ...(only.meta || {}), b, whole: true };
          Object.assign(blocks[b], { src: only.attrGet('src') || '', alt: mdPlain(only.children) });
          images.push({ b, src: blocks[b].src, alt: blocks[b].alt, line: blocks[b].from });
        } else {
          // 표처럼 보이지만 표로 읽히지 않은 문단(구분 줄 |---| 이 없거나 칸 수가 다르다)
          const own = lines.slice(blocks[b].from - 1, blocks[b].to);
          const k = own.findIndex((x) => /^\s*(?:>\s*)*\|.*\|/.test(x));
          if (k >= 0) problems.push({ kind: 'table-like', line: blocks[b].from + k });
        }
        break;
      }
      case 'th_open':
      case 'td_open': {
        const inline = tokens[i + 1];
        cellCol += 1;
        const row = blocks[top()];
        add(t, 'table-cell', { from: row.from, to: row.to, row: row.row, column: cellCol, header: table ? table.header[cellCol - 1] ?? '' : '', cell: inline ? inline.content : '' });
        break;
      }
      case 'fence':
      case 'code_block': {
        const info = t.type === 'fence' ? t.info.trim() : '';
        const lang = info.split(/\s+/)[0].toLowerCase();
        const kind = lang === 'mermaid' ? 'mermaid' : lang === 'math' ? 'math' : 'code';
        const extra = kind === 'code' ? { language: lang } : kind === 'mermaid' ? { diagram: mdMermaidKind(t.content) } : { display: true, tex: t.content.trim() };
        const b = add(t, kind, { ...extra, fenced: t.type === 'fence' });
        if (t.type === 'fence') {
          // 닫는 줄이 있으면 map 이 여는 줄, 내용 줄들, 닫는 줄이다. 없으면 문서나 그릇의 끝까지 코드다
          // 내용의 줄 수. 문서가 \n 없이 끝나면 마지막 내용 줄에도 \n 이 없다
          const content = t.content === '' ? 0 : t.content.split('\n').length - (t.content.endsWith('\n') ? 1 : 0);
          const closed = t.map[1] - t.map[0] === content + 2;
          blocks[b].closed = closed;
          if (!closed) problems.push({ kind: 'fence-open', line: t.map[0] + 1, marker: t.markup });
        }
        break;
      }
      case 'math_block':
        add(t, 'math', { display: true, tex: t.content });
        break;
      case 'inline': {
        // 글 안의 그림과 수식은 그 블록 안의 작은 블록이다. 다시 누르면 바깥 블록으로 넓어진다. 글을 여는 토큰(문단, 제목, 칸)이 블록이 아니면
        // (목록 항목 안의 문단) 지금 그릇이 주인이다
        const opener = tokens[i - 1] && tokens[i - 1].meta;
        const owner = opener && typeof opener.b === 'number' ? opener.b : top();
        // 원문 HTML 은 그리지 않고 글로 보인다(html: false). AI 가 <br> 이나 <details> 를 썼으면 알린다. 블록마다 한 번이다
        const tag = (t.children || []).find((c) => c.type === 'text' && HTML_TAG.test(c.content));
        if (tag && t.map) problems.push({ kind: 'html', line: t.map[0] + 1, text: HTML_TAG.exec(tag.content)[0] });
        for (const c of t.children || []) {
          if (c.type === 'image' && !(c.meta && c.meta.whole)) {
            const src = c.attrGet('src') || '';
            const ob = owner >= 0 ? blocks[owner] : null;
            const b = blocks.length;
            blocks.push({ kind: 'image', from: ob ? ob.from : 0, to: ob ? ob.to : 0, parent: owner, path: heads.map((h) => h.text), src, alt: mdPlain(c.children), inline: true });
            c.meta = { ...(c.meta || {}), b };
            images.push({ b, src, alt: blocks[b].alt, line: blocks[b].from });
          } else if (c.type === 'math_inline') {
            const ob = owner >= 0 ? blocks[owner] : null;
            const b = blocks.length;
            blocks.push({ kind: 'math', from: ob ? ob.from : 0, to: ob ? ob.to : 0, parent: owner, path: heads.map((h) => h.text), display: false, inline: true, tex: c.content });
            c.meta = { ...(c.meta || {}), b };
          }
        }
        break;
      }
      default:
        break;
    }
  }

  // 절의 끝: 같거나 높은 수준의 다음 제목 앞 줄, 없으면 문서 끝
  for (let k = 0; k < headings.length; k += 1) {
    const h = headings[k];
    let end = lines.length;
    for (let j = k + 1; j < headings.length; j += 1) {
      if (headings[j].level <= h.level) {
        end = headings[j].from - 1;
        break;
      }
    }
    h.end = end;
  }
  // 같은 글의 제목. section.set 에 글만 주면 어느 것인지 모른다
  const seen = new Map();
  for (const h of headings) {
    if (!seen.has(h.text)) seen.set(h.text, []);
    seen.get(h.text).push(h.from);
  }
  for (const [text, at] of seen) if (at.length > 1 && text !== '') problems.push({ kind: 'same-heading', line: at[0], text, lines: at });
  problems.sort((a, b) => a.line - b.line);
  return { lines, tokens, blocks, headings, images, problems };
}

/** 블록의 원문(그 줄들). */
export function mdSource(model, block) {
  return model.lines.slice(block.from - 1, block.to).join('\n');
}

/** 절의 끝 줄에서 뒤의 빈 줄을 뺀 줄(고른 것에 보이는 범위). */
export function mdSectionTo(model, h) {
  let to = h.end;
  while (to > h.from && (model.lines[to - 1] ?? '').trim() === '') to -= 1;
  return to;
}

/** 제목 찾기. query 는 제목의 글이나 "위 > 아래" 경로다. 앞의 # 과 빈칸은 무시한다. 맞는 제목들을 돌려준다. */
export function mdFindHeadings(model, query) {
  const parts = String(query)
    .split('>')
    .map((p) => p.replace(/^\s*#{1,6}\s*/, '').replace(/\s+/g, ' ').trim());
  if (parts.some((p) => p === '')) return [];
  return model.headings.filter((h) => {
    const chain = [...h.path, h.text];
    if (chain.length < parts.length) return false;
    const tail = chain.slice(chain.length - parts.length);
    return tail.every((x, k) => x === parts[k]);
  });
}

/** 그림이 쓰는 작업 파일 id(차례대로, 한 번씩). 논리가 record 의 files 에 적어 코어가 파일의 사실을 건네게 한다. */
export function mdFileIds(model) {
  const ids = [];
  for (const im of model.images) if (MD_FILE_ID.test(im.src) && !ids.includes(im.src)) ids.push(im.src);
  return ids.sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)));
}
