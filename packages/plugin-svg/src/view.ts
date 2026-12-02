// 보기 조건(view): AI 가 read_image 로 그림의 한 부분만 크게 본다(image-editing.md 12.11절, 코어 032 30절 13번).
// 7.3절에 후속으로 적어 둔 "조각 하나는 정해진 크기의 그림 한 장" 이다. 조각 하나를 같은 크기의 그림으로 받으므로 그림이 커도
// AI 가 한 번에 받는 양이 같고 단계만 깊어진다. 글로 읽는 조각(read_concept 의 scope)과 id 가 같다.
// 코어는 describe().views 에 밝힌 칸 이름만 넘긴다. 값이 맞는지는 여기서 보고, 틀리면 무엇이 틀렸고 어떤 값이면 되는지를 적어 거절한다.
// 모르는 값을 지나쳐 전체 그림을 내지 않는다. AI 가 부분을 본 줄 알게 되기 때문이다.
import { pieceProblem, pieceRect, type Rect } from '../../image-quad/src/index.ts';
import { fmt, MAX_SIDE, MIN_PIECE_SIDE, r4, Reject } from './geometry.ts';
import type { Model, PartNode } from './model.ts';
import type { SvgPart } from './svg.ts';

const MARGIN_HELP = `Extra length to show around it (in picture units, 0 to ${MAX_SIDE})`;

/** describe().views 에 밝히는 보기. 칸 이름은 코어의 권고를 따른다(piece 는 넷씩 나눈 조각 id, region 은 사각형, node 는 record id). */
export const VIEWS = [
  {
    summary: 'Shows one piece enlarged. Pieces split the picture into four, again and again, and the ids are the same ones read_concept gives. See the overall shape in an upper piece, then go down to lower pieces for details',
    input: { piece: 'Piece id. q is the whole picture. q.1 is the top left, q.2 the top right, q.3 the bottom left and q.4 the bottom right. Write deeper ones like q.2.3', margin: `${MARGIN_HELP}. 0 if left out` },
    example: { piece: 'q.2' },
  },
  {
    summary: 'Shows one rectangular area enlarged',
    input: { region: '{ "x": , "y": , "w": , "h": }. In picture units, and it must overlap the picture', margin: `${MARGIN_HELP}. 0 if left out` },
    example: { region: { x: 16, y: 16, w: 32, h: 32 } },
  },
  {
    summary: 'Shows the place of one part or group enlarged',
    input: {
      part: 'Part id (pt and a number). For a group, the area that holds all the parts inside',
      alone: 'If true, draws only that part (without the parts that cover it or the parts around it). If left out, the picture as it looks there',
      margin: `${MARGIN_HELP}. 10% of the long side of the part if left out`,
    },
    example: { part: 'pt3', alone: true },
  },
  {
    summary: 'Shows the place a node (a label or a target shape) points to, enlarged. The node itself is not drawn in the picture; the picture at that place is shown',
    input: { node: 'Node id (nd and a number)', margin: `${MARGIN_HELP}. 10% of the long side of the place it points to if left out` },
    example: { node: 'nd1' },
  },
];

const TARGET_KEYS = ['piece', 'region', 'part', 'node'] as const;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const show = (v: unknown) => JSON.stringify(v) ?? 'nothing';
const boxText = (r: Rect) => `x ${fmt(r.x)}~${fmt(r.x + r.w)} y ${fmt(r.y)}~${fmt(r.y + r.h)} (${fmt(r.w)}×${fmt(r.h)})`;

function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** 가운데를 그대로 두고 각 변을 적어도 side 로 넓힌다. */
function atLeast(r: Rect, side: number): Rect {
  const w = Math.max(r.w, side);
  const h = Math.max(r.h, side);
  return { x: r.x - (w - r.w) / 2, y: r.y - (h - r.h) / 2, w, h };
}

export interface ViewTarget extends SvgPart {
  area: Rect;
  /** 무엇을 보였는지 한 줄. 파일의 설명 줄과 basis 에 적는다. */
  label: string;
}

/** 보기 조건이 가리키는 곳. 틀린 조건이면 Reject 를 던진다. 그림이 있을 때만 부른다. */
export function viewTarget(m: Model, view: unknown): ViewTarget {
  if (!isObject(view)) throw new Reject('INVALID_INPUT', 'view must be an object. Example: { "piece": "q.2" }');
  const canvas: Rect = { x: 0, y: 0, w: m.canvas!.c.width, h: m.canvas!.c.height };
  const given = TARGET_KEYS.filter((k) => view[k] !== undefined && view[k] !== null);
  if (given.length !== 1) {
    throw new Reject('INVALID_INPUT', `Give only one of piece (piece id), region (rectangle), part (part id) and node (node id) in view${given.length ? ` (got: ${given.join(', ')})` : ''}. Read the whole picture without view`);
  }
  const key = given[0];
  if (view.alone !== undefined && view.alone !== null) {
    if (typeof view.alone !== 'boolean') throw new Reject('INVALID_INPUT', `alone must be true or false. Got: ${show(view.alone)}`);
    if (key !== 'part') throw new Reject('INVALID_INPUT', 'alone is used only when part has a part id');
  }
  let margin: number | null = null;
  if (view.margin !== undefined && view.margin !== null) {
    if (typeof view.margin !== 'number' || !Number.isFinite(view.margin) || view.margin < 0 || view.margin > MAX_SIDE) {
      throw new Reject('INVALID_INPUT', `margin must be a number from 0 to ${MAX_SIDE}. Got: ${show(view.margin)}`);
    }
    margin = view.margin;
  }

  let box: Rect;
  let label: string;
  let only: Set<string> | undefined;
  // 부품과 node 는 둘레가 함께 보여야 어디인지 알 수 있어, margin 을 빼면 긴 변의 10% 를 더한다. 조각과 사각형은 적은 그대로다
  let auto = false;
  let minSide = 0;

  if (key === 'piece') {
    const id = view.piece;
    if (typeof id !== 'string') throw new Reject('INVALID_INPUT', `piece must be a piece id as text (q, q.2.3). Got: ${show(id)}`);
    if (!/^q(\.|$)/.test(id)) {
      const hint = m.byId.has(id) ? ` ${id} is a part. See it with { "part": "${id}" }` : m.nodes.some((x) => x.id === id) ? ` ${id} is a node. See it with { "node": "${id}" }` : '';
      throw new Reject('INVALID_INPUT', `piece must be a piece id that starts with q (q, q.2.3). Got: ${show(id)}.${hint}`);
    }
    const problem = pieceProblem(m.grid, id);
    if (problem) throw new Reject('TARGET_NOT_FOUND', problem);
    box = pieceRect(m.grid, id)!;
    label = `piece ${id}`;
  } else if (key === 'region') {
    const r = view.region;
    if (!isObject(r)) throw new Reject('INVALID_INPUT', `region must look like { "x": , "y": , "w": , "h": }. Got: ${show(r)}`);
    for (const k of ['x', 'y', 'w', 'h']) {
      if (typeof r[k] !== 'number' || !Number.isFinite(r[k] as number)) throw new Reject('INVALID_INPUT', `${k} of region must be a number. region must look like { "x": , "y": , "w": , "h": }. Got: ${show(r)}`);
    }
    if (!((r.w as number) > 0 && (r.h as number) > 0)) throw new Reject('INVALID_INPUT', `w and h of region must be greater than 0. Got: ${show(r)}`);
    box = { x: r.x as number, y: r.y as number, w: r.w as number, h: r.h as number };
    label = `rectangle ${boxText(box)}`;
  } else if (key === 'part') {
    const id = view.part;
    if (typeof id !== 'string') throw new Reject('INVALID_INPUT', `part must be a part id as text (pt and a number). Got: ${show(id)}`);
    const node = m.byId.get(id);
    if (!node) {
      const hint = /^q(\.|$)/.test(id) ? ` ${id} is a piece. See it with { "piece": "${id}" }` : m.nodes.some((x) => x.id === id) ? ` ${id} is a node. See it with { "node": "${id}" }` : ' Read part ids with read_concept';
      throw new Reject('TARGET_NOT_FOUND', `Part ${id} does not exist.${hint}`);
    }
    if (!node.box) throw new Reject('INVALID_STATE', `Group ${id} is empty, so there is nothing to see`);
    box = node.box;
    label = `part ${id}${view.alone ? ' (that part only)' : ''}`;
    auto = true;
    minSide = MIN_PIECE_SIDE;
    if (view.alone) {
      only = new Set<string>();
      for (let p: PartNode | null = node; p; p = p.parent) only.add(p.id);
      const down = (n: PartNode) => {
        only!.add(n.id);
        n.children.forEach(down);
      };
      down(node);
    }
  } else {
    const id = view.node;
    if (typeof id !== 'string') throw new Reject('INVALID_INPUT', `node must be a node id as text (nd and a number). Got: ${show(id)}`);
    const found = m.nodes.find((x) => x.id === id);
    if (!found) {
      const hint = m.byId.has(id) ? ` ${id} is a part. See it with { "part": "${id}" }` : /^q(\.|$)/.test(id) ? ` ${id} is a piece. See it with { "piece": "${id}" }` : ` Existing nodes: ${m.nodes.map((x) => x.id).join(', ') || 'none'}`;
      throw new Reject('TARGET_NOT_FOUND', `Node ${id} does not exist.${hint}`);
    }
    const at = found.c.at;
    auto = true;
    minSide = MIN_PIECE_SIDE;
    if (at.kind === 'region') box = { x: at.x, y: at.y, w: at.w, h: at.h };
    else if (at.kind === 'piece') box = pieceRect(m.grid, at.piece) ?? canvas;
    else {
      // 점 하나는 넓이가 없다. 그 둘레를 그림 긴 변의 8분의 1(적어도 가장 작은 조각 둘) 만큼 본다
      box = { x: at.x, y: at.y, w: 0, h: 0 };
      minSide = Math.max(MIN_PIECE_SIDE * 2, Math.max(canvas.w, canvas.h) / 8);
    }
    label = `node ${id}`;
  }

  let grown: Rect;
  if (margin !== null || !auto) {
    const g = margin ?? 0;
    grown = { x: box.x - g, y: box.y - g, w: box.w + g * 2, h: box.h + g * 2 };
    if (!(grown.w > 0 && grown.h > 0)) throw new Reject('INVALID_INPUT', `The ${label} has no area (${boxText(box)}). Give a margin greater than 0, or leave margin out to see the space around it too`);
  } else {
    const g = Math.max(Math.max(box.w, box.h) * 0.1, 1);
    grown = { x: box.x - g, y: box.y - g, w: box.w + g * 2, h: box.h + g * 2 };
    // 가는 선 하나도 알아볼 수 있게, 짧은 변을 긴 변의 8분의 1 과 가장 작은 조각 한 변보다 작지 않게 넓힌다
    grown = atLeast(grown, Math.max(minSide, Math.max(grown.w, grown.h) / 8));
  }
  const inside = intersect(grown, canvas);
  if (!inside) throw new Reject('INVALID_INPUT', `The ${label} is outside the picture (${fmt(canvas.w)}×${fmt(canvas.h)}), so there is nothing to see (${boxText(box)})`);
  const area = { x: r4(inside.x), y: r4(inside.y), w: r4(inside.w), h: r4(inside.h) };
  if (!(area.w > 0 && area.h > 0)) throw new Reject('INVALID_INPUT', `The ${label} has no area that overlaps the picture, so there is nothing to see (${boxText(box)})`);
  return { area, only, label: `${label}, picture area ${boxText(area)}` };
}
