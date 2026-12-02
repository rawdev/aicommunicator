// AI 가 쓴 HTML 을 글자로 읽는다(html-design.md 10절). QuickJS 안에서 돌므로 DOM 이 없다.
// 요소마다 가리킬 번호(data-aic-key)를 붙이고, 번호로 요소의 범위와 글을 찾고, 본문을 덩어리로 나눈다.
// 브라우저만큼 정확할 필요는 없고, 따옴표 안의 >, 주석, script 와 style 의 내용을 태그로 잘못 읽지 않으면 된다.

export const KEY = /^[a-z0-9-]+$/;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noscript', 'iframe', 'noembed', 'noframes', 'plaintext']);
/** 번호를 붙이지 않는 요소. svg 는 붙이고 그 안쪽은 붙이지 않는다. */
const SKIP = new Set(['script', 'style', 'noscript', 'br', 'wbr', 'template', 'meta', 'link', 'base', 'title', 'head', 'html', 'body']);

export interface Tag {
  kind: 'open' | 'close';
  tag: string;
  start: number;
  /** '>' 다음 글자의 위치 */
  end: number;
  /** 속성이 끝나는 곳. '/>' 나 '>' 의 앞이다. 번호를 넣는 곳이다. */
  attrEnd: number;
  selfClosing: boolean;
  /** 여는 태그의 글(속성 포함) */
  text: string;
}

/** 여는 태그와 닫는 태그를 나온 차례대로. 주석과 raw 요소의 내용은 건너뛴다. */
export function tags(html: string): Tag[] {
  const out: Tag[] = [];
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) {
      const e = html.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    const c = html[lt + 1] ?? '';
    if (c === '!' || c === '?') {
      const e = html.indexOf('>', lt + 2);
      i = e < 0 ? n : e + 1;
      continue;
    }
    const close = c === '/';
    const nameStart = close ? lt + 2 : lt + 1;
    const m = /^[a-zA-Z][a-zA-Z0-9:-]*/.exec(html.slice(nameStart, nameStart + 64));
    if (!m) {
      i = lt + 1;
      continue;
    }
    const tag = m[0].toLowerCase();
    // 속성을 따옴표를 지키며 읽어 태그의 끝을 찾는다
    let j = nameStart + m[0].length;
    let quote = '';
    for (; j < n; j += 1) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
    }
    if (j >= n) break;
    const selfClosing = !close && html[j - 1] === '/';
    const t: Tag = { kind: close ? 'close' : 'open', tag, start: lt, end: j + 1, attrEnd: selfClosing ? j - 1 : j, selfClosing, text: html.slice(lt, j + 1) };
    out.push(t);
    i = j + 1;
    if (!close && RAW.has(tag) && !selfClosing) {
      const re = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = re.exec(html.slice(i));
      if (!rest) break;
      const at = i + rest.index;
      out.push({ kind: 'close', tag, start: at, end: at + rest[0].length, attrEnd: at, selfClosing: false, text: rest[0] });
      i = at + rest[0].length;
    }
  }
  return out;
}

export const keyOf = (t: Tag): string | null => /\sdata-aic-key\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>/]+))/i.exec(t.text)?.slice(2).find((x) => x !== undefined) ?? null;

const hasChildren = (t: Tag) => t.kind === 'open' && !VOID.has(t.tag) && !t.selfClosing;

export interface Node {
  key: string;
  tag: string;
  parent: string | null;
  depth: number;
  /** 여는 태그의 시작부터 닫는 태그의 끝까지 */
  start: number;
  end: number;
  /** 내용의 시작과 끝. 빈 요소면 end 와 같다 */
  inner: [number, number];
  /** 안에 다른 요소가 없는지 */
  leaf: boolean;
}

/** 번호가 붙은 요소들. 나온 차례대로. */
export function nodes(html: string): Node[] {
  const out: Node[] = [];
  const stack: Array<{ tag: string; node: Node | null; children: number }> = [];
  for (const t of tags(html)) {
    if (t.kind === 'close') {
      const at = stack.map((x) => x.tag).lastIndexOf(t.tag);
      if (at < 0) continue;
      for (let k = stack.length - 1; k >= at; k -= 1) {
        const f = stack[k];
        if (f.node) {
          f.node.end = k === at ? t.end : t.start;
          f.node.inner = [f.node.inner[0], k === at ? t.start : t.start];
          f.node.leaf = f.children === 0;
        }
      }
      stack.length = at;
      continue;
    }
    if (stack.length) stack[stack.length - 1].children += 1;
    const key = keyOf(t);
    const parentFrame = [...stack].reverse().find((x) => x.node);
    const node: Node | null = key && KEY.test(key)
      ? { key, tag: t.tag, parent: parentFrame?.node?.key ?? null, depth: stack.filter((x) => x.node).length, start: t.start, end: t.end, inner: [t.end, t.end], leaf: true }
      : null;
    if (node) out.push(node);
    if (hasChildren(t)) stack.push({ tag: t.tag, node, children: 0 });
  }
  // 닫히지 않은 요소는 글 끝까지다
  for (const f of stack) if (f.node) { f.node.end = html.length; f.node.inner = [f.node.inner[0], html.length]; f.node.leaf = f.children === 0; }
  return out;
}

/**
 * 번호가 없는 요소에 새 번호를 붙이고, 형식이 틀리거나 이미 쓴 번호는 새 번호로 바꾼다.
 * taken 은 다른 덩어리가 쓰는 번호, next 는 새 번호(e 와 숫자)의 다음 숫자다. 바꾼 글과 다음 숫자를 낸다.
 * first 를 주면, 맨 처음 요소에 번호가 없을 때 그 번호를 준다(element.write 가 같은 요소로 잇게).
 */
export function assignKeys(html: string, taken: Set<string>, next: number, first?: string): { html: string; next: number; keys: string[] } {
  const edits: Array<{ at: number; end: number; text: string }> = [];
  const seen = new Set<string>();
  const keys: string[] = [];
  let n = next;
  const fresh = () => {
    let k = `e${n}`;
    while (taken.has(k) || seen.has(k)) k = `e${(n += 1)}`;
    n += 1;
    return k;
  };
  const stack: string[] = [];
  let firstDone = false;
  for (const t of tags(html)) {
    if (t.kind === 'close') {
      const at = stack.lastIndexOf(t.tag);
      if (at >= 0) stack.length = at;
      continue;
    }
    const inSvg = stack.includes('svg') || stack.includes('math');
    if (hasChildren(t)) stack.push(t.tag);
    if (SKIP.has(t.tag) || inSvg) continue;
    const had = keyOf(t);
    let key = had;
    if (!firstDone && first && had === null) key = first;
    firstDone = true;
    if (key === null || !KEY.test(key) || seen.has(key) || (taken.has(key) && key !== first)) key = fresh();
    seen.add(key);
    keys.push(key);
    if (had === key) continue;
    if (had === null) edits.push({ at: t.attrEnd, end: t.attrEnd, text: ` data-aic-key="${key}"` });
    else {
      const m = /\sdata-aic-key\s*=\s*("[^"]*"|'[^']*'|[^\s"'>/]+)/i.exec(t.text)!;
      edits.push({ at: t.start + m.index, end: t.start + m.index + m[0].length, text: ` data-aic-key="${key}"` });
    }
  }
  let out = html;
  for (const e of edits.sort((a, b) => b.at - a.at)) out = out.slice(0, e.at) + e.text + out.slice(e.end);
  return { html: out, next: n, keys };
}

/** 본문을 덩어리로 나눈다. 맨 바깥 요소 하나가 덩어리 하나이고, 그 앞의 글과 주석은 그 덩어리에 붙는다. */
export function splitBlocks(html: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  const stack: string[] = [];
  for (const t of tags(html)) {
    if (t.kind === 'close') {
      const at = stack.lastIndexOf(t.tag);
      if (at < 0) continue;
      stack.length = at;
      depth = stack.length;
      if (depth === 0) {
        out.push(html.slice(from, t.end).replace(/^\s*\n/, ''));
        from = t.end;
      }
      continue;
    }
    if (hasChildren(t)) {
      stack.push(t.tag);
      depth = stack.length;
    } else if (depth === 0) {
      out.push(html.slice(from, t.end).replace(/^\s*\n/, ''));
      from = t.end;
    }
  }
  const rest = html.slice(from);
  if (rest.trim()) out.push(rest.replace(/^\s*\n/, ''));
  return out.filter((b) => b.trim() !== '');
}

/** 문서 전체를 받았으면 body 안, head 의 style 과 title 을 꺼낸다. 본문 조각이면 그대로다. */
export function fromDocument(html: string): { body: string; css: string | null; title: string | null; lang: string | null } {
  const ts = tags(html);
  const body = ts.find((t) => t.kind === 'open' && t.tag === 'body');
  if (!body && !ts.some((t) => t.kind === 'open' && (t.tag === 'html' || t.tag === 'head'))) return { body: html, css: null, title: null, lang: null };
  const bodyClose = [...ts].reverse().find((t) => t.kind === 'close' && t.tag === 'body');
  const inner = body ? html.slice(body.end, bodyClose && bodyClose.start > body.end ? bodyClose.start : html.length) : '';
  const headEnd = body ? body.start : html.length;
  const styles: string[] = [];
  let title: string | null = null;
  for (let k = 0; k < ts.length; k += 1) {
    const t = ts[k];
    if (t.start >= headEnd) break;
    if (t.kind === 'open' && t.tag === 'style') {
      const c = ts.slice(k + 1).find((x) => x.kind === 'close' && x.tag === 'style');
      if (c) styles.push(html.slice(t.end, c.start).trim());
    }
    if (t.kind === 'open' && t.tag === 'title') {
      const c = ts.slice(k + 1).find((x) => x.kind === 'close' && x.tag === 'title');
      if (c) title = unescape(html.slice(t.end, c.start)).trim();
    }
  }
  const htmlTag = ts.find((t) => t.kind === 'open' && t.tag === 'html');
  const lang = htmlTag ? /\slang\s*=\s*["']?([A-Za-z-]+)/.exec(htmlTag.text)?.[1] ?? null : null;
  return { body: inner, css: styles.length ? styles.join('\n') : null, title, lang };
}

export const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

/** 요소 안의 글. 태그와 script, style 의 내용을 뺀다. */
export function textOf(html: string): string {
  let out = '';
  let from = 0;
  let skip: string | null = null;
  for (const t of tags(html)) {
    if (!skip) out += html.slice(from, t.start);
    if (t.kind === 'open' && (t.tag === 'script' || t.tag === 'style') && !t.selfClosing) skip = t.tag;
    else if (t.kind === 'close' && t.tag === skip) skip = null;
    // 블록 요소의 앞과 뒤에 빈칸을 둔다. 뒤에 두지 않으면 "<p>1주</p><a>시작</a>" 이 "1주시작" 처럼 붙는다
    if (/^(br|p|div|li|ul|ol|h[1-6]|section|article|header|footer|nav|main|aside|figure|figcaption|table|tr|td|th|blockquote|dd|dt)$/.test(t.tag)) out += ' ';
    from = t.end;
  }
  if (!skip) out += html.slice(from);
  return unescape(out).replace(/\s+/g, ' ').trim();
}
