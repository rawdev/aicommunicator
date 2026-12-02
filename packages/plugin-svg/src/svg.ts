// 그림을 SVG 글로 적는다(image-editing.md 11.8절). 화면에 넣는 SVG 와 저장하는 파일이 이 함수 하나에서 나온다.
// 부품의 id 는 id 속성, 이름은 data-name, 묶음은 <g> 다. node, 조각 격자, 선택 표시는 넣지 않는다.
// 글은 검사를 거친 record 의 숫자와 색과 다시 적은 d 로만 만든다. 바깥 SVG 를 들여오지 않으므로 스크립트나 바깥 주소가 들어갈 곳이 없다.
import { fmt, isIdentity, isIdentityTurn, type Geo, type ShapeContent, type Vec } from './geometry.ts';
import type { Model, PartNode } from './model.ts';

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const n = (v: unknown) => fmt(v as number);

/** 배치를 SVG 의 transform 글로. 행렬(placeMatrix)과 같은 순서다. */
export function transformText(node: PartNode): string | null {
  const p = node.c.place;
  if (isIdentity(p)) return null;
  const out: string[] = [];
  if (p.move[0] !== 0 || p.move[1] !== 0) out.push(`translate(${fmt(p.move[0])} ${fmt(p.move[1])})`);
  if (!isIdentityTurn(p)) {
    // 기준점이 없는 돌림은 validate 가 막는다. 읽기가 실패하지 않게 행렬에서 기준점을 되찾는다
    const pivot: Vec = p.pivot ?? pivotOf(node);
    out.push(`translate(${fmt(pivot[0])} ${fmt(pivot[1])})`);
    if (p.rotate !== 0) out.push(`rotate(${fmt(p.rotate)})`);
    if (p.scale[0] !== 1 || p.scale[1] !== 1) out.push(p.scale[0] === p.scale[1] ? `scale(${fmt(p.scale[0])})` : `scale(${fmt(p.scale[0])} ${fmt(p.scale[1])})`);
    out.push(`translate(${fmt(-pivot[0])} ${fmt(-pivot[1])})`);
  }
  return out.join(' ');
}

/** 행렬 own = T(move + pivot - A pivot) 에서 move 를 빼고 기준점을 푼다. 기준점이 저장되지 않은 옛 상태를 위한 것이다. */
function pivotOf(node: PartNode): Vec {
  const [a, b, c, d, e, f] = node.own;
  const tx = e - node.c.place.move[0];
  const ty = f - node.c.place.move[1];
  // (I - A) p = t 를 푼다
  const m00 = 1 - a;
  const m01 = -c;
  const m10 = -b;
  const m11 = 1 - d;
  const det = m00 * m11 - m01 * m10;
  if (Math.abs(det) < 1e-12) return [0, 0];
  return [(m11 * tx - m01 * ty) / det, (m00 * ty - m10 * tx) / det];
}

function geoAttrs(shape: ShapeContent['shape'], g: Geo): string {
  if (shape === 'rect') return `x="${n(g.x)}" y="${n(g.y)}" width="${n(g.w)}" height="${n(g.h)}"${(g.rx as number) > 0 ? ` rx="${n(g.rx)}"` : ''}`;
  if (shape === 'circle') return `cx="${n(g.cx)}" cy="${n(g.cy)}" r="${n(g.r)}"`;
  if (shape === 'ellipse') return `cx="${n(g.cx)}" cy="${n(g.cy)}" rx="${n(g.rx)}" ry="${n(g.ry)}"`;
  if (shape === 'line') return `x1="${n(g.x1)}" y1="${n(g.y1)}" x2="${n(g.x2)}" y2="${n(g.y2)}"`;
  if (shape === 'polygon') return `points="${(g.points as Vec[]).map((p) => `${fmt(p[0])},${fmt(p[1])}`).join(' ')}"`;
  return `d="${esc(String(g.d))}"`;
}

function element(node: PartNode, pad: string, out: string[], only?: ReadonlySet<string>): void {
  if (only && !only.has(node.id)) return;
  const c = node.c;
  const head = `id="${node.id}"${c.name ? ` data-name="${esc(c.name)}"` : ''}`;
  const t = transformText(node);
  const tail = `${c.opacity !== 1 ? ` opacity="${fmt(c.opacity)}"` : ''}${t ? ` transform="${t}"` : ''}`;
  if (c.kind === 'group') {
    if (node.children.length === 0) {
      out.push(`${pad}<g ${head}${tail}/>`);
      return;
    }
    out.push(`${pad}<g ${head}${tail}>`);
    for (const k of node.children) element(k, `${pad}  `, out, only);
    out.push(`${pad}</g>`);
    return;
  }
  const tag = c.shape;
  const fill = c.shape === 'line' ? '' : ` fill="${c.fill ?? 'none'}"`;
  const stroke = c.stroke ? ` stroke="${c.stroke}" stroke-width="${fmt(c.strokeWidth)}"` : '';
  out.push(`${pad}<${tag} ${head} ${geoAttrs(c.shape, c.geo)}${fill}${stroke}${tail}/>`);
}

/** 그림의 한 부분만 낼 때의 조건. area 는 보이는 사각형이고, only 는 그릴 부품의 id 다(그 부품을 담은 묶음도 들어 있어야 한다). */
export interface SvgPart {
  area?: { x: number; y: number; w: number; h: number };
  only?: ReadonlySet<string>;
}

/** 그림의 SVG 글. 그림이 없으면 null 이다. comment 는 파일에만 넣는 출처 한 줄이다. part 를 주면 그 부분만 낸다(view.ts). */
export function svgText(m: Model, comment?: string, part?: SvgPart): string | null {
  if (!m.canvas) return null;
  const a = part?.area ?? { x: 0, y: 0, w: m.canvas.c.width, h: m.canvas.c.height };
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(a.w)}" height="${fmt(a.h)}" viewBox="${fmt(a.x)} ${fmt(a.y)} ${fmt(a.w)} ${fmt(a.h)}">`];
  if (comment) out.push(`  <!-- ${comment.replace(/--/g, '- -')} -->`);
  for (const r of m.roots) element(r, '  ', out, part?.only);
  out.push('</svg>');
  return `${out.join('\n')}\n`;
}
