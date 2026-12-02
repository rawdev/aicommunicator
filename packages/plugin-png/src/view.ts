// 보기 조건(view): AI 가 read_image 로 그림의 한 부분만 크게 본다(png-editing.md 8절, 코어 032 30절 13번).
// 코어는 describe().views 에 밝힌 칸 이름만 넘긴다. 값이 맞는지는 여기서 보고, 틀리면 무엇이 틀렸고 어떤 값이면 되는지를 적어 거절한다.
// 모르는 값을 지나쳐 전체 그림을 내지 않는다. AI 가 부분을 본 줄 알게 되기 때문이다.
// 구역(q, q.2.3)은 그림판을 넷씩 나눈 사각형이다. 구역 하나를 정해진 크기의 그림 한 장으로 받으므로, 그림이 커도 AI 가 한 번에 받는
// 양이 같고 단계만 깊어진다(image-editing.md 4절의 quad tree 읽기).
import { pieceRect, type Rect } from '../../image-quad/src/index.ts';
import { pdHref, pdName, pdNum, pdParts, pdShape, type DataOf, type Scene } from './draw.js';
import { sectionProblem, type Model } from './model.ts';
import { intersect, Reject } from './shapes.ts';

/** describe().views 에 밝히는 보기. 칸 이름은 코어의 권고를 따른다(piece 는 넷씩 나눈 구역 id, region 은 사각형). */
/** 보기 하나의 설명. plugin-sdk 의 ViewDescription 과 같은 모양이다(SDK 에 그 타입이 없는 버전에서도 돌게 여기에 적는다). */
export interface ViewItem {
  summary: string;
  input: Record<string, string>;
  example?: Record<string, unknown>;
}

export const VIEWS: ViewItem[] = [
  {
    summary: 'See one section larger. Sections are rectangles made by splitting the canvas into four, again and again. See the overall shape in an upper section, and go down to lower sections for detail',
    input: {
      piece: 'Section id. q is the whole picture, and q.1 is the top left, q.2 the top right, q.3 the bottom left, q.4 the bottom right. Chain them like q.2.3',
      margin: 'Extra pixels to show around it (0 to 512). If left out, 0',
    },
    example: { piece: 'q.2' },
  },
  {
    summary: 'See the area one piece covers, larger',
    input: {
      piece: 'Piece id (pc and a number)',
      alone: 'If true, draws only that piece (other pieces are left out, and it shows even if hidden). If left out, shows the picture as it is seen there',
      margin: 'Extra pixels to show around it (0 to 512). If left out, 0',
    },
    example: { piece: 'pc2', alone: true },
  },
  {
    summary: 'See a rectangle or a saved region larger',
    input: {
      region: 'A rectangle { "x": , "y": , "w": , "h": } (canvas positions) or a region id (rg and a number)',
      mark: 'If true, paints the shape of the region given by id in pink on top. Use it to see where the person selected',
      margin: 'Extra pixels to show around it (0 to 512). If left out, 0',
    },
    example: { region: 'rg1', mark: true, margin: 24 },
  },
];

const MARK_COLOR = '#ff2bd6';
const MAX_MARGIN = 512;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface ViewResult {
  svg: string;
  /** 무엇을 보였는지 한 줄. */
  label: string;
  rect: Rect;
}

/** 보기 조건대로 그림의 한 부분을 SVG 로 만든다. 틀린 조건이면 Reject 를 던진다. */
export function viewSvg(m: Model, scene: Scene, dataOf: DataOf, view: unknown): ViewResult {
  if (!isObject(view)) throw new Reject('INVALID_INPUT', 'view must be an object. For example: { "piece": "q.2" }');
  const canvas = m.canvas!.c;
  const hasPiece = view.piece !== undefined;
  const hasRegion = view.region !== undefined;
  if (hasPiece === hasRegion) {
    throw new Reject('INVALID_INPUT', 'Give view only one of piece (a section id or piece id) and region (a rectangle or region id). Read the whole picture without view');
  }
  let margin = 0;
  if (view.margin !== undefined) {
    if (typeof view.margin !== 'number' || !Number.isFinite(view.margin) || view.margin < 0 || view.margin > MAX_MARGIN) {
      throw new Reject('INVALID_INPUT', `margin must be a number from 0 to ${MAX_MARGIN}. Received: ${JSON.stringify(view.margin)}`);
    }
    margin = view.margin;
  }
  for (const k of ['alone', 'mark'] as const) {
    if (view[k] !== undefined && typeof view[k] !== 'boolean') throw new Reject('INVALID_INPUT', `${k} must be true or false. Received: ${JSON.stringify(view[k])}`);
  }

  let rect: Rect;
  let label: string;
  let shown = scene;
  let mark = '';
  let extraDefs = '';

  if (hasPiece) {
    if (typeof view.piece !== 'string') throw new Reject('INVALID_INPUT', `piece must be text: a section id (q, q.2.3) or a piece id (pc and a number). Received: ${JSON.stringify(view.piece)}`);
    if (view.mark !== undefined) throw new Reject('INVALID_INPUT', 'mark is used only when region is a region id');
    const id = view.piece;
    if (id === 'q' || id.startsWith('q.')) {
      if (view.alone !== undefined) throw new Reject('INVALID_INPUT', 'alone is used only when piece is a piece id (pc and a number)');
      // 모양이 틀린 id 는 입력의 잘못이고, 모양은 맞는데 이 그림에 없는 깊은 단계는 찾을 수 없는 것이다
      const problem = sectionProblem(m.grid, id);
      if (problem) throw new Reject(problem.depth ? 'TARGET_NOT_FOUND' : 'INVALID_INPUT', problem.message);
      rect = pieceRect(m.grid, id)!;
      label = `section ${id}`;
    } else {
      const node = m.byId.get(id);
      if (!node) {
        throw new Reject('TARGET_NOT_FOUND', `There is no piece ${id}. Existing pieces: ${m.pieces.map((p) => p.id).join(', ') || 'none'}. Write sections like q, q.2.3`);
      }
      if (!node.box) throw new Reject('INVALID_STATE', `Piece ${id} covers no area, so there is nothing to see`);
      rect = node.box;
      label = `piece ${id}${view.alone ? ' (that piece only)' : ''}`;
      if (view.alone) shown = { ...scene, pieces: scene.pieces.filter((p) => p.id === id).map((p) => ({ ...p, hidden: false })) };
    }
  } else {
    if (view.alone !== undefined) throw new Reject('INVALID_INPUT', 'alone is used only when piece is a piece id (pc and a number)');
    if (typeof view.region === 'string') {
      const id = view.region;
      const region = m.regions.find((r) => r.id === id);
      if (!region) throw new Reject('TARGET_NOT_FOUND', `There is no region ${id}. Existing regions: ${m.regions.map((r) => r.id).join(', ') || 'none'}`);
      rect = region.box;
      label = `region ${id}${view.mark ? ' (shape painted over in pink)' : ''}`;
      if (view.mark) {
        const shape = region.c.shape;
        if (shape.kind === 'mask') extraDefs = `<image id="m-${pdName(shape.key)}" width="${pdNum(shape.w)}" height="${pdNum(shape.h)}" href="${pdHref(dataOf(shape.key))}"/>`;
        const area = ` maskUnits="userSpaceOnUse" x="0" y="0" width="${pdNum(canvas.width)}" height="${pdNum(canvas.height)}"`;
        extraDefs += `<mask id="v-mark"${area} mask-type="alpha" style="mask-type:alpha">${pdShape({ ...shape, m: null })}</mask>`;
        mark = `<rect x="0" y="0" width="${pdNum(canvas.width)}" height="${pdNum(canvas.height)}" fill="${MARK_COLOR}" opacity="0.5" mask="url(#v-mark)"/>`;
      }
    } else if (isObject(view.region)) {
      const r = view.region;
      for (const k of ['x', 'y', 'w', 'h']) {
        if (typeof r[k] !== 'number' || !Number.isFinite(r[k] as number)) throw new Reject('INVALID_INPUT', `${k} of region must be a number. region has the form { "x": , "y": , "w": , "h": }. Received: ${JSON.stringify(view.region)}`);
      }
      if (!((r.w as number) > 0 && (r.h as number) > 0)) throw new Reject('INVALID_INPUT', `w and h of region must be greater than 0. Received: ${JSON.stringify(view.region)}`);
      if (view.mark !== undefined) throw new Reject('INVALID_INPUT', 'mark is used only when region is a region id');
      rect = { x: r.x as number, y: r.y as number, w: r.w as number, h: r.h as number };
      label = `rectangle x ${pdNum(rect.x)} y ${pdNum(rect.y)} ${pdNum(rect.w)}×${pdNum(rect.h)}`;
    } else {
      throw new Reject('INVALID_INPUT', `region is a rectangle { "x": , "y": , "w": , "h": } or region id text (rg and a number). Received: ${JSON.stringify(view.region)}`);
    }
  }

  // 둘레를 더하고, 그림판 안으로 좁히고, 픽셀 경계에 맞춘다
  const grown = { x: rect.x - margin, y: rect.y - margin, w: rect.w + margin * 2, h: rect.h + margin * 2 };
  const inside = intersect(grown, { x: 0, y: 0, w: canvas.width, h: canvas.height });
  if (!inside || !(inside.w > 0 && inside.h > 0)) {
    throw new Reject('INVALID_INPUT', `Nothing to see: ${label} is outside the canvas (${canvas.width}×${canvas.height})`);
  }
  const x0 = Math.floor(inside.x);
  const y0 = Math.floor(inside.y);
  const x1 = Math.min(canvas.width, Math.ceil(inside.x + inside.w));
  const y1 = Math.min(canvas.height, Math.ceil(inside.y + inside.h));
  const out: Rect = { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };

  // 그리는 곳과 겹치지 않는 조각은 넣지 않는다. 그리는 곳 밖의 조각에 색 바꾸기가 있으면 resvg 가 멈춘 일이 있었고, 넣어도 보이지 않는다
  const seen = shown.pieces.filter((p) => {
    const box = m.byId.get(p.id)?.box;
    return !!box && !!intersect(box, out);
  });
  const parts = pdParts({ ...shown, pieces: seen, area: out }, dataOf, true);
  // 덧칠할 모양의 그림 정의가 조각의 정의에 이미 있으면 다시 넣지 않는다(같은 id 가 둘이 되지 않게)
  if (extraDefs.startsWith('<image') && parts.maskDefs.includes(extraDefs.slice(0, extraDefs.indexOf(' width=')))) extraDefs = extraDefs.slice(extraDefs.indexOf('/>') + 2);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pdNum(out.w)}" height="${pdNum(out.h)}" viewBox="${pdNum(out.x)} ${pdNum(out.y)} ${pdNum(out.w)} ${pdNum(out.h)}">` +
    `<defs>${parts.imageDefs}${parts.maskDefs}${parts.pieceDefs}${extraDefs}</defs>${parts.body}${mark}</svg>`;
  return { svg, label: `${label}, canvas x ${out.x}~${out.x + out.w} y ${out.y}~${out.y + out.h}(${out.w}×${out.h})`, rect: out };
}
