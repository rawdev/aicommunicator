// 순서도의 글과 이름 규칙(docs/ko/plugins/flowchart.md 3절). 논리(logic.ts)와 Mermaid 읽기(mermaid.ts)가 함께 쓴다.

export const MAX_LABEL = 500;
export const MAX_EDGE_LABEL = 100;
export const MAX_TITLE = 200;
export const MAX_KEY = 40;
export const MAX_NODES = 300;
export const MAX_EDGES = 600;
export const MAX_MERMAID = 100000;

export type Direction = 'TB' | 'BT' | 'LR' | 'RL';
export type Line = 'solid' | 'dotted' | 'thick';
export const LINES: Line[] = ['solid', 'dotted', 'thick'];
export const DIRECTION_WORD: Record<Direction, string> = { TB: 'top to bottom', BT: 'bottom to top', LR: 'left to right', RL: 'right to left' };

const KEY_NAME = /^[A-Za-z0-9_-]+$/;
/** 노드 id 의 꼴. 이 꼴의 key 는 언제나 그 노드 자기의 id 다. */
export const NODE_ID = /^n\d+$/;
/** 다른 record 의 id 꼴. key 로 쓰면 id 와 헷갈리므로 받지 않는다. */
const OTHER_ID = /^(?:e|chart)\d+$/;
/** Mermaid 글에서 줄 머리에 오면 다른 뜻이 되는 낱말. key 로 쓰면 내보낸 글을 다시 읽지 못한다. */
export const RESERVED_KEYS = ['end', 'graph', 'flowchart', 'flowchart-elk', 'subgraph', 'style', 'classDef', 'class', 'click', 'linkStyle', 'direction', 'accTitle', 'accDescr'];

/** key 가 틀렸으면 고치는 방법을 적은 문장, 맞으면 null. */
export function keyProblem(key: string): string | null {
  if (key === '' || [...key].length > MAX_KEY || !KEY_NAME.test(key)) return `The key "${key}" must be 1 to ${MAX_KEY} English letters, digits, _ or -`;
  if (RESERVED_KEYS.includes(key)) return `"${key}" is a Mermaid word, so it cannot be a key. Use another name, for example ${key === 'end' ? 'End or finish' : `${key}1`}`;
  if (OTHER_ID.test(key)) return `The key "${key}" looks like an edge or chart id. Use another name`;
  return null;
}

const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/g;
const BREAK = /<br\s*\/?>/gi;

/** 상자의 글. 줄 바꿈(<br> 도)을 지키고, 줄마다 겹친 빈칸을 하나로 줄이고 앞뒤 빈칸과 앞뒤의 빈 줄을 뺀다. */
export function nodeLabel(v: string): string {
  const lines = v.replace(BREAK, '\n').replace(/\r\n?/g, '\n').replace(CONTROL, ' ').split('\n').map((l) => l.replace(/\s+/g, ' ').trim());
  while (lines.length && lines[0] === '') lines.shift();
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n');
}

/** 한 줄 글(화살표 이름, 제목). 줄 바꿈과 겹친 빈칸은 빈칸 하나가 된다. */
export function oneLine(v: string): string {
  return v.replace(BREAK, ' ').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
}

/** 방향 이름. TD 는 TB 와 같다. 틀리면 null. */
export function directionName(v: unknown): Direction | null {
  if (typeof v !== 'string') return null;
  const d = v.trim().toUpperCase();
  if (d === 'TD') return 'TB';
  return d === 'TB' || d === 'BT' || d === 'LR' || d === 'RL' ? d : null;
}
