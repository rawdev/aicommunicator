// 문서를 HTML 로 그린다. markdown-it 의 그리기 규칙을 바꾸어 블록마다 data-b(블록 번호, src/md.js 의 mdModel)를 단다.
// 코드에는 코드 보기와 같은 색과 줄 번호를, 수식에는 KaTeX 를 쓴다. 그림은 작업 파일(file-3)만 나중에 readFile 로 채우고 바깥 주소는 불러오지 않는다.
// 링크는 열지 않는다(href 를 넣지 않고 주소는 title 에 둔다). Mermaid 는 원문 자리만 두고 diagram.js 가 그림으로 바꾼다.
import { grammars, languageId, tokenClass } from 'code-colors';
import { MD_FILE_ID, mdPlain } from '../src/md.js';
import { esc } from './dom.js';

/** 코드를 줄마다의 HTML 로. 모르는 언어는 색 없이 보인다. */
export function colorLines(source, language) {
  const g = grammars[languageId(language)];
  const lines = [''];
  const push = (text, cls) => {
    const parts = text.split('\n');
    for (let i = 0; i < parts.length; i += 1) {
      if (i) lines.push('');
      if (parts[i]) lines[lines.length - 1] += cls ? `<span class="${cls}">${esc(parts[i])}</span>` : esc(parts[i]);
    }
  };
  let end = 0;
  if (g) {
    g.re.lastIndex = 0;
    for (const m of source.matchAll(g.re)) {
      if (!m[0]) continue;
      const rule = g.classes.findIndex((_, i) => m.groups[`t${i}`] !== undefined);
      push(source.slice(end, m.index));
      push(m[0], tokenClass(m[0], g.classes[rule], g));
      end = m.index + m[0].length;
    }
  }
  push(source.slice(end));
  return lines;
}

/** 코드 블록 머리의 언어 이름. */
export function languageName(lang) {
  const id = languageId(lang);
  return grammars[id]?.label ?? lang;
}

const mathCache = new Map();
/** KaTeX 로 그린 수식. 그리지 못하면 { error } 다. 같은 수식은 다시 그리지 않는다. */
export function mathHtml(tex, display) {
  const key = `${display ? 'D' : 'I'}${tex}`;
  const had = mathCache.get(key);
  if (had) return had;
  let out;
  const katex = globalThis.katex;
  if (!katex) out = { error: 'The math library did not load' };
  else {
    try {
      out = { html: katex.renderToString(tex, { displayMode: display, throwOnError: true, trust: false, strict: 'ignore', maxSize: 50, maxExpand: 1000 }) };
    } catch (e) {
      out = { error: String(e?.message ?? e).replace(/^KaTeX parse error: /, '') };
    }
  }
  if (mathCache.size > 3000) mathCache.clear();
  mathCache.set(key, out);
  return out;
}

function mathBlock(tex, b) {
  const r = mathHtml(tex, true);
  if (r.error) return `<div class="math display err" data-b="${b}"><div class="err-msg">This math cannot be drawn: ${esc(r.error)}</div><pre>${esc(tex)}</pre></div>\n`;
  return `<div class="math display" data-b="${b}">${r.html}</div>\n`;
}

/** 코드 블록. 줄마다 줄 번호(.ln, 눌러 그 줄을 고른다)와 색칠한 글(.lt)이 있다. */
function codeBlock(token, block, b) {
  const content = token.content.endsWith('\n') ? token.content.slice(0, -1) : token.content;
  const lang = block?.language ?? '';
  const rows = colorLines(content, lang).map((h, i) => `<span class="cl" data-cl="${i + 1}"><span class="ln">${i + 1}</span><span class="lt">${h}</span></span>`).join('');
  const head = lang ? `<div class="code-head">${esc(languageName(lang))}</div>` : '';
  const warn = block?.fenced && block.closed === false ? '<div class="code-warn">This code block is not closed, so the rest of the document is code.</div>' : '';
  return `<div class="code" data-b="${b}">${head}<pre><code>${rows}</code></pre>${warn}</div>\n`;
}

/** 이 화면의 그리기 규칙을 md 에 단다. env 에는 { model, rootHeadings } 가 있다. */
export function useRules(md) {
  const rules = md.renderer.rules;
  const fenceLike = (tokens, idx, options, env) => {
    const t = tokens[idx];
    const b = t.meta?.b;
    const block = env.model.blocks[b];
    if (block?.kind === 'mermaid') return `<div class="mmd" data-b="${b}"><pre class="mmd-src">${esc(t.content)}</pre></div>\n`;
    if (block?.kind === 'math') return mathBlock(block.tex ?? t.content, b);
    return codeBlock(t, block, b);
  };
  rules.fence = fenceLike;
  rules.code_block = fenceLike;
  rules.math_block = (tokens, idx) => mathBlock(tokens[idx].content, tokens[idx].meta?.b);
  rules.math_inline = (tokens, idx) => {
    const t = tokens[idx];
    const r = mathHtml(t.content, false);
    const b = t.meta?.b;
    if (r.error) return `<span class="math err" data-b="${b}" title="${esc(`This math cannot be drawn: ${r.error}`)}">${esc(`$${t.content}$`)}</span>`;
    return `<span class="math" data-b="${b}">${r.html}</span>`;
  };
  rules.image = (tokens, idx) => {
    const t = tokens[idx];
    const src = t.attrGet('src') || '';
    const alt = mdPlain(t.children) || t.content || '';
    // 문단에 그림 하나뿐이면 문단이 그 블록이다(data-b 가 문단에 있다)
    const own = t.meta?.whole || typeof t.meta?.b !== 'number' ? '' : ` data-b="${t.meta.b}"`;
    if (MD_FILE_ID.test(src)) return `<span class="pic" data-file="${src}" data-alt="${esc(alt)}"${own}><span class="pic-note">${esc(alt || src)}</span></span>`;
    return `<span class="pic out"${own} title="${esc(`This picture is not loaded: ${src}`)}"><span class="pic-alt">${esc(alt || 'Picture')}</span><span class="pic-src">${esc(src)}</span></span>`;
  };
  // 링크는 열지 않는다. 주소는 title 에 두고, 누르면 화면이 주소를 알린다
  rules.link_open = (tokens, idx) => {
    const href = tokens[idx].attrGet('href') || '';
    return `<a class="link" data-href="${esc(href)}" title="${esc(href)}">`;
  };
  rules.link_close = () => '</a>';
  rules.list_item_open = (tokens, idx, options, env, self) => {
    const t = tokens[idx];
    const task = t.meta?.task;
    if (task) t.attrJoin('class', 'task');
    return self.renderToken(tokens, idx, options) + (task ? `<span class="box${task.checked ? ' done' : ''}" aria-hidden="true"></span>` : '');
  };
  // 문서 바로 아래 제목 옆의 작은 표시를 누르면 그 절 전체를 고른다
  rules.heading_close = (tokens, idx, options, env, self) => {
    const b = tokens[idx - 2]?.meta?.b;
    const mark = env.rootHeadings?.has(b) ? `<button type="button" class="sec" data-sec="${b}" title="Select this heading and its section" aria-label="Select this section">§</button>` : '';
    return mark + self.renderToken(tokens, idx, options);
  };
  rules.table_open = (tokens, idx, options, env, self) => `<div class="table-wrap">${self.renderToken(tokens, idx, options)}`;
  rules.table_close = (tokens, idx, options, env, self) => `${self.renderToken(tokens, idx, options)}</div>\n`;
}

/** 읽은 문서(mdModel 의 결과)를 HTML 로. */
export function renderHtml(md, model) {
  const env = { model, rootHeadings: new Set(model.headings.map((h) => h.b)) };
  return md.renderer.render(model.tokens, md.options, env);
}
