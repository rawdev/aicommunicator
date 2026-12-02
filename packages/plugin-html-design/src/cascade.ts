// 보통 상태의 스타일 변경이 원본의 상태 규칙(:hover 등)을 덮지 않게 우선순위를 정한다(sol 리뷰 F2, 2026-11-15).
//
// 처음에는 모든 변경을 (2,0,0) 으로 붙였다. 그러면 보통 상태에서 배경색을 바꾸면 원본 .btn:hover 의 배경색까지 사라졌다.
// 그래서 원본 CSS 와 HTML 을 글자로 읽어, 대상 요소에 맞을 수 있는 원본 규칙 가운데 그 속성을 정하는 것을
//   - 상태 없는 규칙(보통 모양)의 가장 높은 우선순위 base 와
//   - 상태 규칙(:hover, :focus, :focus-visible, :focus-within, :active, [open])의 가장 높은 우선순위 state
// 로 나눈다. 보통 상태 변경은 base 와 같은 우선순위로 원본 뒤에 붙인다. 같은 우선순위면 뒤에 온 것이 이기므로 보통 모양은
// 바뀌고, state 가 base 보다 높으면 원본의 상태 모양은 그대로 남는다. 상태 규칙이 없거나 원본에서도 상태 규칙이 보통 규칙을
// 이기지 못하면 지금처럼 (2,0,0) 으로 붙인다.
//
// 원본은 내장 샘플뿐이라 쓰는 문법만 읽는다: 규칙, @media 안의 규칙, 태그, #id, .class, [속성], [속성="값"], 가상 클래스,
// :not(겹 선택자), 자손과 자식 결합자. 읽지 못하는 선택자는 "맞을 수 있다" 로 보고 base 에 넣는다(보통 모양을 확실히 이기는 쪽).
// 미디어 조건은 변경의 폭 조건과 함께 맞을 수 없는 것만 뺀다.

export type Spec = [number, number, number];
const cmp = (a: Spec, b: Spec) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const maxSpec = (a: Spec | null, b: Spec) => (a === null || cmp(b, a) > 0 ? b : a);

interface El {
  tag: string;
  id: string | null;
  classes: string[];
  attrs: Record<string, string>;
  parent: El | null;
}

const VOID = new Set(['area', 'br', 'col', 'hr', 'img', 'input', 'wbr', 'source', 'track']);

/** data-aic-key 마다 요소와 조상. */
export function elementTree(html: string): Map<string, El> {
  const out = new Map<string, El>();
  const stack: El[] = [];
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)\b([^>]*)>/g)) {
    const tag = m[2].toLowerCase();
    if (m[1] === '/') {
      const at = stack.map((s) => s.tag).lastIndexOf(tag);
      if (at >= 0) stack.length = at;
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of m[3].matchAll(/([\w:-]+)(?:\s*=\s*"([^"]*)")?/g)) attrs[a[1].toLowerCase()] = a[2] ?? '';
    const el: El = { tag, id: attrs.id ?? null, classes: (attrs.class ?? '').split(/\s+/).filter(Boolean), attrs, parent: stack[stack.length - 1] ?? null };
    if (attrs['data-aic-key']) out.set(attrs['data-aic-key'], el);
    if (!VOID.has(tag) && !m[3].trim().endsWith('/')) stack.push(el);
  }
  return out;
}

export interface CssRule {
  selector: string;
  props: string[];
  media: string | null;
}

/** 규칙과 @media 안의 규칙. 다른 @규칙은 건너뛴다. */
export function cssRules(css: string): CssRule[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: CssRule[] = [];
  const walk = (text: string, media: string | null) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) break;
      const prelude = text.slice(i, open).trim();
      // 짝이 맞는 닫는 괄호
      let depth = 1;
      let j = open + 1;
      for (; j < text.length && depth > 0; j += 1) {
        if (text[j] === '{') depth += 1;
        else if (text[j] === '}') depth -= 1;
      }
      const inner = text.slice(open + 1, j - 1);
      if (prelude.startsWith('@media')) walk(inner, prelude.slice(6).trim());
      else if (!prelude.startsWith('@')) {
        const props = inner.split(';').map((d) => d.split(':')[0].trim().toLowerCase()).filter(Boolean);
        out.push({ selector: prelude, props, media });
      }
      i = j;
    }
  };
  walk(src, null);
  return out;
}

const splitTop = (s: string, sep: string) => {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
};

const STATE_PSEUDO = new Set(['hover', 'focus', 'focus-visible', 'focus-within', 'active']);
const LEGACY_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter']);

interface Compound {
  spec: Spec;
  state: boolean;
  pseudoElement: boolean;
  /** 이 겹 선택자가 요소에 맞을 수 있는가. 상태에 달린 조건은 맞는다고 본다. 모르는 것은 null(판단하지 않음). */
  test: (el: El) => boolean;
}

function compound(src: string): Compound | null {
  const spec: Spec = [0, 0, 0];
  let state = false;
  let pseudoElement = false;
  const tests: Array<(el: El) => boolean> = [];
  let rest = src;
  const re = /^(?:(\*|[a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([^\]=\s]+)(?:\s*=\s*["']?([^"'\]]*)["']?)?\]|::([\w-]+)|:([\w-]+)(?:\(([^)]*)\))?)/;
  while (rest.length) {
    const m = re.exec(rest);
    if (!m) return null;
    rest = rest.slice(m[0].length);
    if (m[1]) {
      if (m[1] !== '*') {
        spec[2] += 1;
        const t = m[1].toLowerCase();
        tests.push((el) => el.tag === t);
      }
    } else if (m[2]) {
      spec[0] += 1;
      const id = m[2];
      tests.push((el) => el.id === id);
    } else if (m[3]) {
      spec[1] += 1;
      const c = m[3];
      tests.push((el) => el.classes.includes(c));
    } else if (m[4]) {
      spec[1] += 1;
      const name = m[4].toLowerCase();
      if (name === 'open') state = true;
      else {
        const v = m[5];
        tests.push((el) => name in el.attrs && (v === undefined || el.attrs[name] === v));
      }
    } else if (m[6]) {
      spec[2] += 1;
      pseudoElement = true;
    } else if (m[7]) {
      const name = m[7].toLowerCase();
      if (LEGACY_ELEMENTS.has(name)) {
        spec[2] += 1;
        pseudoElement = true;
      } else if (name === 'not' && m[8] !== undefined) {
        const arg = compound(m[8].trim());
        if (!arg) return null;
        spec[0] += arg.spec[0];
        spec[1] += arg.spec[1];
        spec[2] += arg.spec[2];
        // :not([open]) 처럼 상태에 달린 것은 상태 규칙이고 맞는다고 본다
        if (arg.state) state = true;
        else tests.push((el) => !arg.test(el));
      } else {
        spec[1] += 1;
        if (STATE_PSEUDO.has(name)) state = true;
        // 그 밖의 가상 클래스(:first-child 등)는 맞을 수 있다고 본다
      }
    }
  }
  return { spec, state, pseudoElement, test: (el) => tests.every((t) => t(el)) };
}

interface Complex {
  spec: Spec;
  state: boolean;
  pseudoElement: boolean;
  matches: (el: El) => boolean;
}

function complex(src: string): Complex | null {
  const parts: Array<{ comb: ' ' | '>'; c: Compound }> = [];
  const tokens = src.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean);
  let comb: ' ' | '>' = ' ';
  for (const t of tokens) {
    if (t === '>') {
      comb = '>';
      continue;
    }
    const c = compound(t);
    if (!c) return null;
    parts.push({ comb, c });
    comb = ' ';
  }
  if (!parts.length) return null;
  const spec: Spec = [0, 0, 0];
  for (const p of parts) for (let k = 0; k < 3; k += 1) spec[k] += p.c.spec[k];
  const match = (el: El | null, i: number): boolean => {
    if (!el || !parts[i].c.test(el)) return false;
    if (i === 0) return true;
    if (parts[i].comb === '>') return match(el.parent, i - 1);
    for (let a = el.parent; a; a = a.parent) if (match(a, i - 1)) return true;
    return false;
  };
  return {
    spec,
    state: parts.some((p) => p.c.state),
    pseudoElement: parts[parts.length - 1].c.pseudoElement,
    matches: (el) => match(el, parts.length - 1),
  };
}

/** 두 속성이 같은 값을 정하는가(줄임 속성 포함). margin 은 margin-top 을, gap 은 row-gap 을 정한다. */
export function overlaps(a: string, b: string): boolean {
  if (a === b || b.startsWith(`${a}-`) || a.startsWith(`${b}-`)) return true;
  const gap = (x: string, y: string) => x === 'gap' && (y === 'row-gap' || y === 'column-gap');
  return gap(a, b) || gap(b, a);
}

/** 원본의 미디어 조건과 변경의 폭 조건이 함께 맞을 수 있는가. 모르는 조건은 맞을 수 있다고 본다. */
function mediaCompatible(ruleMedia: string | null, media: 'all' | 'mobile' | 'desktop', mobileMax: number): boolean {
  if (ruleMedia === null || media === 'all') return true;
  const q = ruleMedia.replace(/\s+/g, '');
  const min = /^\(min-width:(\d+)px\)$/.exec(q);
  const max = /^\(max-width:(\d+)px\)$/.exec(q);
  if (media === 'mobile' && min) return Number(min[1]) <= mobileMax;
  if (media === 'desktop' && max) return Number(max[1]) > mobileMax;
  return true;
}

export interface CascadeInfo {
  rules: Array<{ c: Complex; props: string[]; media: string | null }>;
  tree: Map<string, El>;
}

export function analyze(html: string, css: string): CascadeInfo {
  const rules: CascadeInfo['rules'] = [];
  for (const r of cssRules(css)) {
    for (const sel of splitTop(r.selector, ',')) {
      const c = complex(sel);
      // 읽지 못한 선택자는 모든 요소에 맞을 수 있는 상태 없는 규칙으로 본다
      rules.push({ c: c ?? { spec: [0, 1, 0], state: false, pseudoElement: false, matches: () => true }, props: r.props, media: r.media });
    }
  }
  return { rules, tree: elementTree(html) };
}

/**
 * 보통 상태 변경의 우선순위와, 원본에서 그 속성을 정하는 상태 규칙이 남는지. preserved 가 참이면 원본의 상태 모양을 덮지 않는다.
 */
export function normalSpec(info: CascadeInfo, key: string, property: string, media: 'all' | 'mobile' | 'desktop', mobileMax: number): { spec: Spec; preserved: boolean } {
  const HIGH: Spec = [2, 0, 0];
  const el = info.tree.get(key);
  if (!el) return { spec: HIGH, preserved: false };
  let base: Spec | null = null;
  let state: Spec | null = null;
  for (const r of info.rules) {
    if (r.c.pseudoElement || !r.props.some((p) => overlaps(p, property)) || !mediaCompatible(r.media, media, mobileMax) || !r.c.matches(el)) continue;
    if (r.c.state) state = maxSpec(state, r.c.spec);
    else base = maxSpec(base, r.c.spec);
  }
  // [data-aic-key] 자체가 (0,1,0) 이라 그보다 낮게는 못 붙인다
  const want = maxSpec(base, [0, 1, 0]);
  if (state && cmp(state, want) > 0) return { spec: want, preserved: true };
  return { spec: HIGH, preserved: false };
}

/** 요소에만 맞고 우선순위가 spec 인 선택자. :is() 안에 맞지 않는 선택자를 두어 우선순위만 맞춘다. */
export function selectorWithSpec(key: string, spec: Spec): string {
  const own = `[data-aic-key="${key}"]`;
  if (cmp(spec, [0, 1, 0]) <= 0) return `:is(${own})`;
  const [a, b, c] = spec;
  const head = `${c > 0 ? 'aic-none' : ''}${'#aic-none'.repeat(a)}${'.aic-none'.repeat(b)}`;
  const tail = c > 1 ? ' aic-none'.repeat(c - 1) : '';
  return `:is(${own},${head}${tail})`;
}
