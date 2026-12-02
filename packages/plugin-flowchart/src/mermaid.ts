// Mermaid flowchart 글 읽기와 쓰기(docs/ko/plugins/flowchart.md 5절). 시각, 난수를 쓰지 않는 순수 함수들이다.
// 읽기는 글을 노드(key, 종류, 글)와 화살표의 목록으로만 바꾸고, record 와 맞추는 일은 logic.ts 의 flow.mermaid 가 한다.
// 틀린 줄이 하나라도 있으면 줄 번호와 이유를 돌려주고, 읽지 않는 줄(classDef, style, subgraph ...)은 지나치며 종류별 수를 센다.
import { fcKindName } from './layout.js';
import { MAX_EDGE_LABEL, MAX_LABEL, MAX_TITLE, directionName, keyProblem, nodeLabel, oneLine, type Direction, type Line } from './rules.ts';

export interface ParsedNode {
  key: string;
  /** 저장할 종류 이름. 모양 없이 이름만 쓴 노드는 null 이다. */
  kind: string | null;
  /** 상자의 글. 글을 주지 않았으면 null 이다. */
  label: string | null;
}
export interface ParsedEdge {
  from: string;
  to: string;
  label: string;
  line: Line;
}
export interface ParsedFlow {
  /** 첫 줄에 방향을 적었으면 그 방향, 아니면 null. */
  direction: Direction | null;
  /** 앞머리(--- title: ... ---)에 제목을 적었으면 그 제목, 아니면 null. */
  title: string | null;
  /** 처음 나온 차례의 key. */
  order: string[];
  nodes: Map<string, ParsedNode>;
  edges: ParsedEdge[];
  /** 읽지 않고 지나친 것과 그 수. 처음 나온 차례다. */
  skipped: Array<[string, number]>;
  /** 화살촉이 없거나 다른 끝(o, x, <)을 화살표로 그린 수. */
  plainEnds: number;
}
export type ParseResult = { ok: true; flow: ParsedFlow } | { ok: false; line: number; reason: string };

/** 읽지 않고 지나치는 줄의 첫 낱말. */
const SKIP_WORDS = ['classDef', 'class', 'style', 'click', 'linkStyle', 'subgraph', 'direction', 'accTitle', 'accDescr'];
const OTHER_DIAGRAMS = /^(sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|journey|gitGraph|mindmap|timeline|quadrantChart|requirementDiagram|C4\w*|sankey(?:-beta)?|xychart(?:-beta)?|block(?:-beta)?|packet(?:-beta)?|kanban|architecture(?:-beta)?)\b/;
/** 들어오는 화살표가 없으면 start, 있으면 end 가 되는 둥근 막대 모양. */
const TERMINAL = new Set(['stadium', 'pill', 'terminal']);

const ENTITY: Record<string, string> = { quot: '"', amp: '&', lt: '<', gt: '>', nbsp: ' ' };
/** Mermaid 의 #quot; 와 #35; 같은 글자 적기를 푼다. */
function decode(text: string): string {
  return text.replace(/#(\d+|[a-z]+);/g, (all, name: string) => {
    if (/^\d+$/.test(name)) {
      const code = Number(name);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    }
    return Object.prototype.hasOwnProperty.call(ENTITY, name) ? ENTITY[name] : all;
  });
}

class Bad extends Error {}

/** 노드 모양의 여는 글과 닫는 글. 긴 것부터 맞춰 본다. */
const SHAPES: Array<{ open: string; close: string[]; kind: string[] }> = [
  { open: '([', close: ['])'], kind: ['terminal'] },
  { open: '[[', close: [']]'], kind: ['subprocess'] },
  { open: '[(', close: [')]'], kind: ['database'] },
  { open: '[/', close: ['/]', '\\]'], kind: ['io', 'manual'] },
  { open: '[\\', close: ['\\]', '/]'], kind: ['io', 'manual'] },
  { open: '(((', close: [')))'], kind: ['connector'] },
  { open: '((', close: ['))'], kind: ['connector'] },
  { open: '(', close: [')'], kind: ['process'] },
  { open: '{{', close: ['}}'], kind: ['prepare'] },
  { open: '{', close: ['}'], kind: ['decision'] },
  { open: '[', close: [']'], kind: ['process'] },
  { open: '>', close: [']'], kind: ['note'] },
];

/** 화살표. 앞에서부터 맞춰 보고, 이름을 가운데에 쓴 꼴(-- 글 -->)은 그 뒤에 본다. */
const LINKS: Array<{ re: RegExp; line: Line; named: boolean }> = [
  { re: /^([<ox]?)(?:-{2,}([>ox])|-{3,}())/, line: 'solid', named: false },
  { re: /^([<ox]?)-\.+-([>ox]?)/, line: 'dotted', named: false },
  { re: /^([<ox]?)(?:={2,}([>ox])|={3,}())/, line: 'thick', named: false },
  { re: /^([<ox]?)--(?![->.])\s*(.+?)\s*(?:-{2,}([>ox])|-{3,}())/, line: 'solid', named: true },
  { re: /^([<ox]?)-\.(?![-.])\s*(.+?)\s*\.-+([>ox]?)/, line: 'dotted', named: true },
  { re: /^([<ox]?)==(?![=>])\s*(.+?)\s*(?:={2,}([>ox])|={3,}())/, line: 'thick', named: true },
];

export function parseMermaid(text: string): ParseResult {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const flow: ParsedFlow = { direction: null, title: null, order: [], nodes: new Map(), edges: [], skipped: [], plainEnds: 0 };
  const skip = (what: string) => {
    const hit = flow.skipped.find((s) => s[0] === what);
    if (hit) hit[1] += 1;
    else flow.skipped.push([what, 1]);
  };
  let i = 0;
  const blank = (l: string) => l.trim() === '' || l.trim().startsWith('%%');
  try {
    while (i < lines.length && blank(lines[i])) i += 1;
    // 앞머리: --- 와 --- 사이의 title 만 읽는다
    if (i < lines.length && lines[i].trim() === '---') {
      const start = i;
      i += 1;
      while (i < lines.length && lines[i].trim() !== '---') {
        const m = /^\s*title\s*:\s*(.*)$/.exec(lines[i]);
        if (m) {
          let t = m[1].trim();
          if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1).replace(/\\(["\\])/g, '$1');
          else if (t.length >= 2 && t.startsWith("'") && t.endsWith("'")) t = t.slice(1, -1).replace(/''/g, "'");
          const title = oneLine(t);
          if ([...title].length > MAX_TITLE) throw Object.assign(new Bad(`the title can be up to ${MAX_TITLE} characters`), { at: i + 1 });
          flow.title = title;
        }
        i += 1;
      }
      if (i >= lines.length) throw Object.assign(new Bad('the front matter that starts with --- has no closing ---'), { at: start + 1 });
      i += 1;
      while (i < lines.length && blank(lines[i])) i += 1;
    }
    if (i >= lines.length) throw Object.assign(new Bad('the text is empty. Start with "flowchart TB"'), { at: 1 });
    const head = /^\s*(?:flowchart|graph|flowchart-elk)(?:\s+([A-Za-z]{2}))?\s*(?:;(.*))?$/.exec(lines[i]);
    if (!head) {
      const other = OTHER_DIAGRAMS.exec(lines[i].trim());
      throw Object.assign(new Bad(other ? `this is a ${other[1]}, not a flowchart. Write a Mermaid flowchart that starts with "flowchart TB"` : 'start with "flowchart TB" (or graph TD, flowchart LR, RL, BT)'), { at: i + 1 });
    }
    if (head[1] !== undefined) {
      const d = directionName(head[1]);
      if (!d) throw Object.assign(new Bad(`the direction "${head[1]}" is unknown. Use TB, TD, BT, LR or RL`), { at: i + 1 });
      flow.direction = d;
    }
    if (head[2] !== undefined) statements(head[2], i + 1, flow, skip);
    i += 1;
    for (; i < lines.length; i += 1) {
      const raw = lines[i];
      const t = raw.trim();
      if (t === '' || t.startsWith('%%')) continue;
      if (/^accDescr\s*\{/.test(t)) {
        skip('accDescr');
        while (i < lines.length && !lines[i].includes('}')) i += 1;
        continue;
      }
      if (/^end\s*;?\s*$/.test(t)) {
        skip('end');
        continue;
      }
      const word = /^([A-Za-z]+)(?=\s|$|:|\{)/.exec(t);
      if (word && SKIP_WORDS.includes(word[1])) {
        skip(word[1]);
        continue;
      }
      statements(raw, i + 1, flow, skip);
    }
  } catch (e) {
    if (e instanceof Bad) return { ok: false, line: (e as Bad & { at: number }).at, reason: e.message };
    throw e;
  }
  // 둥근 막대는 글 안에서 들어오는 화살표가 없으면 start, 있으면 end 다
  const incoming = new Set(flow.edges.map((e) => e.to));
  for (const n of flow.nodes.values()) if (n.kind === 'terminal') n.kind = incoming.has(n.key) ? 'end' : 'start';
  return { ok: true, flow };
}

/** 한 줄의 문장들. A --> B --> C, A & B --> C, A[글]; B{글} 처럼 쓴다. */
function statements(src: string, at: number, flow: ParsedFlow, skip: (what: string) => void): void {
  let p = 0;
  const fail = (reason: string): never => {
    throw Object.assign(new Bad(reason), { at });
  };
  const ws = () => {
    while (p < src.length && (src[p] === ' ' || src[p] === '\t')) p += 1;
  };
  const see = (key: string, kind: string | null, label: string | null) => {
    const problem = keyProblem(key);
    if (problem) fail(problem);
    let n = flow.nodes.get(key);
    if (!n) {
      n = { key, kind: null, label: null };
      flow.nodes.set(key, n);
      flow.order.push(key);
    }
    if (kind !== null) n.kind = kind;
    if (label !== null) n.label = label;
  };
  /** 따옴표 글이나 닫는 글 앞까지의 글. 돌려주는 것은 [글, 맞은 닫는 글의 차례]. */
  const body = (close: string[]): [string, number] => {
    ws();
    let text: string;
    if (src[p] === '"') {
      const end = src.indexOf('"', p + 1);
      if (end < 0) fail('a quoted text has no closing "');
      text = src.slice(p + 1, end);
      if (text.startsWith('`') && text.endsWith('`') && text.length >= 2) text = text.slice(1, -1);
      p = end + 1;
      ws();
      const which = close.findIndex((c) => src.startsWith(c, p));
      if (which < 0) fail(`expected ${close.join(' or ')} after the quoted text`);
      p += close[which].length;
      return [text, which];
    }
    let best = -1;
    let which = -1;
    close.forEach((c, j) => {
      const q = src.indexOf(c, p);
      if (q >= 0 && (best < 0 || q < best)) {
        best = q;
        which = j;
      }
    });
    if (best < 0) fail(`a node text is not closed with ${close.join(' or ')}. Put text with brackets in quotes, like A["text (note)"]`);
    text = src.slice(p, best);
    p = best + close[which].length;
    return [text, which];
  };
  const label = (raw: string): string => {
    const t = nodeLabel(decode(raw));
    if ([...t].length > MAX_LABEL) fail(`a node text can be up to ${MAX_LABEL} characters`);
    return t;
  };
  /** @{ shape: ..., label: "..." } 의 칸들. */
  const props = (): Record<string, string> => {
    const out: Record<string, string> = {};
    p += 2;
    for (;;) {
      ws();
      if (src[p] === '}') {
        p += 1;
        return out;
      }
      const m = /^([A-Za-z][\w-]*)\s*:\s*/.exec(src.slice(p));
      if (!m) fail('expected key: value inside @{ }, like A@{ shape: diamond, label: "Text" }');
      p += m![0].length;
      let v: string;
      if (src[p] === '"' || src[p] === "'") {
        const qch = src[p];
        const end = src.indexOf(qch, p + 1);
        if (end < 0) fail('a quoted value inside @{ } has no closing quote');
        v = src.slice(p + 1, end);
        p = end + 1;
      } else {
        const m2 = /^[^,}]*/.exec(src.slice(p))!;
        v = m2[0].trim();
        p += m2[0].length;
      }
      out[m![1]] = v;
      ws();
      if (src[p] === ',') p += 1;
      else if (src[p] !== '}') fail('expected , or } inside @{ }');
    }
  };
  const node = (): string => {
    ws();
    const m = /^[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*/.exec(src.slice(p));
    if (!m) {
      if (/^\p{L}/u.test(src.slice(p))) fail('node names (keys) must use English letters, digits, _ and -. Put text in any language in the brackets, like step1["your text"]');
      fail(p >= src.length ? 'a node name is missing at the end of the line' : `expected a node name at "${src.slice(p, p + 16)}"`);
    }
    const key = m![0];
    p += key.length;
    let kind: string | null = null;
    let text: string | null = null;
    const after = p;
    ws();
    if (src.startsWith('@{', p)) {
      const pr = props();
      if (pr.shape !== undefined) {
        const s = pr.shape.trim().toLowerCase();
        if (TERMINAL.has(s)) kind = 'terminal';
        else {
          kind = fcKindName(s);
          if (!kind) fail(`the shape "${pr.shape}" is not a short name (lowercase letters, digits and -, up to 30 characters)`);
        }
      }
      if (pr.label !== undefined) text = label(pr.label);
    } else {
      const shape = SHAPES.find((sh) => src.startsWith(sh.open, p));
      if (shape) {
        p += shape.open.length;
        const [raw, which] = body(shape.close);
        kind = shape.kind[which];
        text = label(raw);
      } else p = after;
    }
    if (src.startsWith(':::', p)) {
      const c = /^:::[\w-]+/.exec(src.slice(p));
      if (!c) fail('expected a class name after :::');
      p += c![0].length;
      skip(':::class');
    }
    see(key, kind, text);
    return key;
  };
  const group = (): string[] => {
    const keys = [node()];
    for (;;) {
      ws();
      if (src[p] !== '&') return keys;
      p += 1;
      keys.push(node());
    }
  };
  const link = (): { line: Line; label: string } | null => {
    ws();
    const rest = src.slice(p);
    if (/^~{3,}/.test(rest)) fail('invisible links (~~~) are not drawn. Leave them out');
    for (const l of LINKS) {
      const m = l.re.exec(rest);
      if (!m) continue;
      p += m[0].length;
      const head = l.named ? m[3] : m[2];
      if (m[1] !== '' || head !== '>') flow.plainEnds += 1;
      let text = l.named ? m[2] : '';
      ws();
      if (src[p] === '|') {
        const end = src.indexOf('|', p + 1);
        if (end < 0) fail('an edge text that starts with | has no closing |');
        text = src.slice(p + 1, end).trim();
        if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1);
        p = end + 1;
      }
      const name = oneLine(decode(text));
      if ([...name].length > MAX_EDGE_LABEL) fail(`an edge text can be up to ${MAX_EDGE_LABEL} characters`);
      return { line: l.line, label: name };
    }
    return null;
  };
  for (;;) {
    ws();
    if (p >= src.length || src.startsWith('%%', p)) return;
    if (src[p] === ';') {
      p += 1;
      continue;
    }
    let left = group();
    for (;;) {
      const l = link();
      if (!l) break;
      const right = group();
      for (const a of left) for (const b of right) flow.edges.push({ from: a, to: b, label: l.label, line: l.line });
      left = right;
    }
    ws();
    if (p < src.length && src[p] !== ';' && !src.startsWith('%%', p)) fail(`expected an arrow such as --> at "${src.slice(p, p + 16)}"`);
  }
}

// --- 쓰기 ---

/** 따옴표 없이 쓸 수 있는 글. 그 밖의 글자가 있으면 따옴표로 싼다. */
const PLAIN = /^[\p{L}\p{N} _.,!?'+*=$~^%-]+$/u;
// # 는 Mermaid 의 글자 적기(#quot;)를 시작하므로 먼저 #35; 로 적는다
const quoted = (t: string) => `"${t.replace(/#/g, '#35;').replace(/"/g, '#quot;').replace(/\n/g, '<br>')}"`;
const text = (t: string) => (t !== '' && PLAIN.test(t) && t.trim() === t ? t : quoted(t));

const BRACKETS: Record<string, [string, string]> = {
  start: ['([', '])'], end: ['([', '])'], process: ['[', ']'], decision: ['{', '}'], io: ['[/', '/]'],
  subprocess: ['[[', ']]'], database: ['[(', ')]'], connector: ['((', '))'], note: ['>', ']'],
};
/** 괄호 모양이 없는 종류는 @{ shape } 로 적는다. 모르는 종류는 그 이름 그대로다. */
const SHAPE_NAME: Record<string, string> = { document: 'doc', manual: 'sl-rect' };

export interface FlowNode { id: string; key: string; kind: string; label: string }
export interface FlowEdge { id: string; from: string; to: string; label: string; line: Line }

/** 지금 순서도를 Mermaid flowchart 글로. 노드 이름은 key 다. 다시 넣으면 같은 작업이 된다. */
export function formatMermaid(chart: { title: string; direction: Direction }, nodes: FlowNode[], edges: FlowEdge[]): string {
  const out: string[] = [];
  if (chart.title) out.push('---', `title: "${chart.title.replace(/["\\]/g, (c) => `\\${c}`)}"`, '---');
  out.push(`flowchart ${chart.direction}`);
  const keyOf = new Map(nodes.map((n) => [n.id, n.key]));
  for (const n of nodes) {
    const b = BRACKETS[n.kind];
    out.push(b ? `    ${n.key}${b[0]}${text(n.label)}${b[1]}` : `    ${n.key}@{ shape: ${SHAPE_NAME[n.kind] ?? n.kind}, label: ${quoted(n.label)} }`);
  }
  const ARROW: Record<Line, string> = { solid: '-->', dotted: '-.->', thick: '==>' };
  for (const e of edges) {
    const a = keyOf.get(e.from);
    const b = keyOf.get(e.to);
    if (a === undefined || b === undefined) continue;
    out.push(`    ${a} ${ARROW[e.line] ?? '-->'}${e.label ? `|${text(e.label).replace(/\|/g, '#124;')}|` : ''} ${b}`);
  }
  return `${out.join('\n')}\n`;
}
