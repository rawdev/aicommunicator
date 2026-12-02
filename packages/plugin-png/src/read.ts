// AI 가 read_concept 로 읽는 글(docs/ko/plugins/png-editing.md 8절). 범위 없이 읽으면 그림판, 그림 파일, 조각, 영역의 목록이고,
// 조각 id 나 영역 id 를 주면 그것의 모양까지 자세히, 구역 id 를 주면 그 구역에 걸친 조각과 영역만 읽는다.
// 논리는 픽셀을 모르므로 글자 지도는 두지 않는다. 조각의 사각형만으로 그린 지도는 그림과 맞지 않는다.
import { childPieces, overlaps, parentPiece, pieceDepth, pieceRect, quadrantOf, type Rect } from '../../image-quad/src/index.ts';
import { fmt, fmt1, isIdentity, isIdentityTurn, isImageMime, mapRect, MIME_WORD, mimeOf, placedBox, Reject, QUAD_MIN_SIDE, type Adjust, type Place, type PlacedShape, type Shape } from './shapes.ts';
import { isFileImage, quadOfBox, sectionProblem, SIDE_WORD, type ImageContent, type Model, type PieceNode, type RegionNode } from './model.ts';

/** 한 번에 읽는 범위의 수. */
export const MAX_TARGETS = 20;
/** 그림 데이터를 화면에 주는 범위의 머리. */
export const DATA_SCOPE = 'data:';

export interface Read {
  text: string;
  records: string[];
}

const q = (t: string) => JSON.stringify(t);
const pt = (x: number, y: number) => `(${fmt(x)}, ${fmt(y)})`;
export const boxText = (r: Rect) => `x ${fmt1(r.x)}~${fmt1(r.x + r.w)} y ${fmt1(r.y)}~${fmt1(r.y + r.h)}(${fmt1(r.w)}×${fmt1(r.h)})`;
/** 수와 낱말. 하나가 아니면 낱말 끝에 s 를 붙인다("1 piece", "2 pieces"). */
export const many = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const SHAPE_WORD: Record<Shape['kind'], string> = { rect: 'rectangle', ellipse: 'ellipse', polygon: 'polygon', mask: 'selection shape' };

/** 모양 하나를 글로. 위치는 그 모양이 놓인 곳의 위치다. */
export function shapeText(s: Shape, full = false): string {
  if (s.kind === 'rect') return `rectangle ${boxText(s)}`;
  if (s.kind === 'ellipse') return `ellipse center ${pt(s.cx, s.cy)} horizontal radius ${fmt(s.rx)} vertical radius ${fmt(s.ry)}`;
  if (s.kind === 'polygon') {
    const box = { x: Math.min(...s.points.map((p) => p[0])), y: Math.min(...s.points.map((p) => p[1])), w: 0, h: 0 };
    box.w = Math.max(...s.points.map((p) => p[0])) - box.x;
    box.h = Math.max(...s.points.map((p) => p[1])) - box.y;
    return full ? `polygon with ${many(s.points.length, 'point')} ${s.points.map((p) => pt(p[0], p[1])).join(' ')}` : `polygon with ${many(s.points.length, 'point')}, bounding rectangle ${boxText(box)}`;
  }
  return `selection shape (selected by pixels on the screen, name ${s.key}) ${boxText(s)}`;
}

export function placeText(p: Place): string {
  if (isIdentity(p)) return 'none';
  const out: string[] = [];
  if (p.move[0] !== 0 || p.move[1] !== 0) out.push(`move ${pt(p.move[0], p.move[1])}`);
  if (p.rotate !== 0) out.push(`rotate ${fmt(p.rotate)}°`);
  if (p.scale[0] !== 1 || p.scale[1] !== 1) out.push(p.scale[0] === p.scale[1] ? `scale ${fmt(p.scale[0])}` : `scale horizontal ${fmt(p.scale[0])} vertical ${fmt(p.scale[1])}`);
  if (!isIdentityTurn(p) && p.pivot) out.push(`pivot ${pt(p.pivot[0], p.pivot[1])}`);
  return out.join(', ');
}

export function adjustText(a: Adjust): string {
  const out: string[] = [];
  if (a.hue !== 0) out.push(`hue ${fmt(a.hue)}°`);
  if (a.saturate !== 1) out.push(`saturation ${fmt(a.saturate)}`);
  if (a.brightness !== 1) out.push(`brightness ${fmt(a.brightness)}`);
  if (a.tint) out.push(`tint ${a.tint.color} ${fmt(a.tint.amount)}`);
  if (a.opacity !== 1) out.push(`opacity ${fmt(a.opacity)}`);
  return out.length ? out.join(', ') : 'none';
}

const nameText = (name: string) => (name ? q(name) : '(no name)');
export const pieceLabel = (n: PieceNode) => `(${n.id}) ${nameText(n.c.name)}`;
export const regionLabel = (r: RegionNode) => `(${r.id}) ${r.c.name ? q(r.c.name) : r.c.auto ? '(unnamed automatic region)' : '(no name)'}`;

/** 조각 한 줄(8절의 조각 목록). */
export function pieceLine(n: PieceNode, star = ''): string {
  const c = n.c;
  const parts = [
    `(${n.id})${star} ${nameText(c.name)}`,
    `image file ${c.image}`,
    n.box ? `covered area (estimate) ${boxText(n.box)}` : 'no covered area (its visible areas do not overlap the image file)',
    `placement ${placeText(c.place)}`,
    `color adjustment ${adjustText(c.adjust)}`,
    `${many(c.clip.length, 'visible area')}, ${many(c.holes.length, 'erased area')}`,
  ];
  if (c.hidden) parts.push('hidden');
  if (c.from) parts.push(`lifted from ${c.from}`);
  return parts.join(', ');
}

export function regionLine(r: RegionNode, star = ''): string {
  const head = `(${r.id})${star} ${r.c.name ? q(r.c.name) : '(no name)'}`;
  const auto = r.c.auto ? ', automatic region (saved by the screen to send to the AI)' : '';
  return `${head} ${shapeText(r.c.shape)}${auto}${r.c.note ? `. Note: ${r.c.note}` : ''}`;
}

/**
 * 그림 파일 한 줄(13.5절). 형식과, 작업의 파일이면 그 id 를 적는다. 코어가 건넨 사실이 그림이 아니거나 코어가 그리지 못하는 형식이거나
 * 크기나 형식이 record 와 다르면 그 줄에 적는다. 사실을 건네지 않는 코어면(m.files 가 null) 사실은 적지 않는다.
 */
export function imageLine(m: Model, x: { id: string; c: ImageContent }, star = ''): string {
  const c = x.c;
  const head = `(${x.id})${star} ${q(c.name)} ${MIME_WORD[c.mime] ?? c.mime} ${c.width}×${c.height}`;
  if (!isFileImage(c)) return `${head}, ${c.bytes} bytes`;
  const f = m.files ? m.files[c.file] : undefined;
  const bytes = f ? f.bytes : c.bytes;
  const line = `${head}${bytes ? `, ${bytes} bytes` : ''}, work file ${c.file}`;
  if (!m.files) return line;
  if (!f) return `${line}. This work file is missing from this work, so the image file is not drawn`;
  const type = mimeOf(f.mediaType);
  if (f.kind !== 'image') return `${line}. The work file is not a picture (${f.mediaType}), so the image file is not drawn`;
  if (!isImageMime(type)) return `${line}. The work file is ${MIME_WORD[type] ?? type}, which the core cannot draw, so the image file is not drawn. Ask the person to drop the picture onto the screen, which turns it into PNG`;
  const differs: string[] = [];
  if (f.width && f.height && (f.width !== c.width || f.height !== c.height)) differs.push(`${f.width}×${f.height}`);
  if (type !== c.mime) differs.push(MIME_WORD[type] ?? type);
  const notes: string[] = [];
  if (differs.length) notes.push(`The actual file is ${differs.join(' ')}. It is drawn at the size in this record (${c.width}×${c.height})`);
  if (f.originalRemoved) notes.push('The original file was removed, so the reduced picture is drawn');
  return notes.length ? `${line}. ${notes.join('. ')}` : line;
}

/** 조각에 놓인 모양이 지금 그림판에서 차지하는 사각형(어림). */
const placedNow = (n: PieceNode, s: PlacedShape) => mapRect(n.matrix, placedBox(s));
const placedLine = (n: PieceNode, s: PlacedShape) => `- ${SHAPE_WORD[s.kind]}${s.kind === 'mask' ? ` (name ${s.key})` : ''}, now on the canvas at ${boxText(placedNow(n, s))}`;

/** 보이는 조각 가운데 사각형이 겹치는 것. 위에서 아래로다. */
export const visibleOver = (m: Model, box: Rect) => m.pieces.filter((n) => !n.c.hidden && n.box && overlaps(n.box, box)).reverse();

function quadWords(m: Model, box: Rect | null): string {
  const quad = quadOfBox(m, box);
  return quad ? `Smallest section that holds all of it: ${quad}` : 'It goes outside the canvas, so no section holds all of it';
}

export function overviewRead(m: Model, star: (id: string) => string): Read {
  const cv = m.canvas!;
  const src = cv.c.source ? ` Started from sample ${cv.c.source.sample} (${cv.c.source.title}).` : '';
  const lines = [
    `Canvas (${cv.id})${star(cv.id)}: ${fmt(cv.c.width)}×${fmt(cv.c.height)} pixels.${src}${cv.c.reason ? ` Reason for starting: ${cv.c.reason}` : ''}`,
    'Positions are canvas pixels. x grows to the right and y grows downward, and (0, 0) is the top left. Rotation is in degrees clockwise.',
    'The logic cannot see pixels. A covered area is an estimate that includes transparent pixels. See the picture with read_image.',
    '',
    m.images.length ? `${many(m.images.length, 'image file')}:` : 'Image files: none. Add a picture file as a piece with piece.add.',
    ...m.images.map((x) => `- ${imageLine(m, x, star(x.id))}`),
    '',
    m.pieces.length ? `${many(m.pieces.length, 'piece')} (stacking order, bottom to top):` : 'Pieces: none. Add a picture file as a piece with piece.add.',
    ...m.pieces.map((n) => `- ${pieceLine(n, star(n.id))}`),
    '',
    m.regions.length ? `${many(m.regions.length, 'region')}:` : 'Regions: none',
    ...m.regions.map((r) => `- ${regionLine(r, star(r.id))}`),
    '',
    `Sections: rectangles made by splitting the canvas into four, again and again. They go from the root q down to the deepest level ${m.grid.depth} (each side at least ${QUAD_MIN_SIDE} pixels). q.1 is the top left, q.2 the top right, q.3 the bottom left and q.4 the bottom right. Give a section id as the scope to read only the pieces and regions that overlap that section. Give a piece id or region id as the scope to read it in detail, including its shape.`,
  ];
  return { text: lines.join('\n'), records: [cv.id, ...m.images.map((x) => x.id), ...m.pieces.map((n) => n.id), ...m.regions.map((r) => r.id)] };
}

export function pieceRead(m: Model, id: string, star: (id: string) => string): Read {
  const n = m.byId.get(id)!;
  const c = n.c;
  const img = n.image;
  const lifted = m.pieces.filter((k) => k.c.from === id);
  const lines = [
    `Piece (${id})${star(id)} ${nameText(c.name)}: image file ${c.image}${img ? ` (${q(img.c.name)}, ${img.c.width}×${img.c.height})` : ' (missing)'}. It is number ${n.z + 1} from the bottom in the stacking order of ${many(m.pieces.length, 'piece')}.${c.hidden ? ' It is a hidden piece, so it does not show in the picture.' : ''}`,
    c.from ? `Lifted from ${c.from}${m.byId.has(c.from) ? '' : ' (now removed)'}.` : 'A piece that has shown one image file from the start.',
    `Placement: ${placeText(c.place)}`,
    `Color adjustment: ${adjustText(c.adjust)}`,
    n.inner ? `Area covered inside the piece (pixel positions in the image file): ${boxText(n.inner)}` : 'Area covered inside the piece: none',
    n.box ? `Area covered on the canvas (estimate): ${boxText(n.box)}. ${quadWords(m, n.box)}` : 'Area covered on the canvas: none',
    c.clip.length ? `${many(c.clip.length, 'visible area')} (only the part inside all of them shows):` : 'Visible area: the whole image file',
    ...c.clip.map((s) => placedLine(n, s)),
    c.holes.length ? `${many(c.holes.length, 'erased area')} (piece.unerase restores all of them):` : 'Erased areas: none',
    ...c.holes.map((s) => placedLine(n, s)),
  ];
  if (lifted.length) lines.push(`Pieces lifted from this piece: ${lifted.map(pieceLabel).join(', ')}`);
  const regions = n.box ? m.regions.filter((r) => overlaps(r.box, n.box!)) : [];
  if (regions.length) lines.push(`Overlapping regions: ${regions.map(regionLabel).join(', ')}`);
  return { text: lines.join('\n'), records: [id, c.image, ...lifted.map((k) => k.id)] };
}

export function regionRead(m: Model, id: string, star: (id: string) => string): Read {
  const r = m.regions.find((x) => x.id === id)!;
  const over = visibleOver(m, r.box);
  const lines = [
    `Region ${regionLine(r, star(id))}`,
    r.c.shape.kind === 'polygon' ? shapeText(r.c.shape, true) : '',
    `Bounding rectangle: ${boxText(r.box)}. ${quadWords(m, r.box)}`,
    `Give "${id}" as where to lift or erase exactly this shape.`,
    over.length ? `Visible pieces overlapping it (by estimated covered area, top to bottom): ${over.map(pieceLabel).join(', ')}` : 'Visible pieces overlapping it: none',
  ].filter(Boolean);
  return { text: lines.join('\n'), records: [id, ...over.map((n) => n.id)] };
}

export function quadRead(m: Model, quad: string, star: (id: string) => string): Read {
  const area = pieceRect(m.grid, quad)!;
  const d = pieceDepth(quad);
  const head =
    d === 0
      ? `Section q (the root, the whole canvas). Level 0, deepest level ${m.grid.depth}. ${boxText(area)}.`
      : `Section ${quad} (level ${d}, deepest level ${m.grid.depth}). ${boxText(area)}. It is the ${SIDE_WORD[quadrantOf(quad)!]} of the parent section ${parentPiece(quad)}.`;
  const pieces = m.pieces.filter((n) => n.box && overlaps(n.box, area));
  const regions = m.regions.filter((r) => overlaps(r.box, area));
  const lines = [
    head,
    '',
    pieces.length ? `Pieces overlapping here (${pieces.length}, by estimated covered area, bottom to top):` : 'Pieces overlapping here: none',
    ...pieces.map((n) => `- ${pieceLine(n, star(n.id))}`),
    '',
    regions.length ? `Regions overlapping here (${regions.length}):` : 'Regions overlapping here: none',
    ...regions.map((r) => `- ${regionLine(r, star(r.id))}`),
  ];
  const kids = childPieces(m.grid, quad);
  lines.push('', kids.length ? `Lower sections: ${kids.map((k) => `${k} (${SIDE_WORD[quadrantOf(k)!]}, ${boxText(pieceRect(m.grid, k)!)})`).join(', ')}` : 'This is the deepest level, so there are no lower sections.');
  return { text: lines.join('\n'), records: [...pieces.map((n) => n.id), ...regions.map((r) => r.id)] };
}

/** 범위를 읽는다. 범위 없음은 개요다. data: 범위는 logic.ts 가 따로 읽는다. */
export function readScope(m: Model, ids: string[] | null, star: (id: string) => string): Read & { scopeLabel: string } {
  if (!m.canvas) {
    if (ids && ids.length) throw new Reject('TARGET_NOT_FOUND', `There is no canvas yet, so ${ids.join(', ')} cannot be read`);
    return { text: '', records: [], scopeLabel: 'Read everything' };
  }
  if (ids === null || ids.length === 0) return { ...overviewRead(m, star), scopeLabel: 'Read everything' };
  if (ids.length > MAX_TARGETS) throw new Reject('INVALID_INPUT', `Up to ${MAX_TARGETS} scopes can be read at once (got ${ids.length})`);
  const parts: string[] = [];
  const records = new Set<string>();
  for (const id of ids) {
    let r: Read;
    if (typeof id === 'string' && /^q(\.|$)/.test(id)) {
      const problem = sectionProblem(m.grid, id);
      if (problem) throw new Reject('TARGET_NOT_FOUND', problem.message);
      r = quadRead(m, id, star);
    } else if (m.byId.has(id)) r = pieceRead(m, id, star);
    else if (m.regions.some((x) => x.id === id)) r = regionRead(m, id, star);
    else if (id === m.canvas.id) r = overviewRead(m, star);
    else throw new Reject('TARGET_NOT_FOUND', `Cannot find scope ${id}. Use a piece id (pc3), region id (rg2) or section id (q, q.2.3) as the scope`);
    parts.push(r.text);
    for (const x of r.records) records.add(x);
  }
  return { text: parts.join('\n\n---\n\n'), records: [...records], scopeLabel: `Read ${ids.join(', ')}` };
}
