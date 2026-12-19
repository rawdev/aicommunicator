// Marks the person drew with the mark pen (packages/mark-pen) and sent with a selection (payload.marks). A mark is the
// person's explanation of what they mean, not part of the picture: no operation makes one, no record holds one, and no
// output draws one. The screen sends them; here the logic checks their shape and writes them out for the AI.
import { overlaps, type Rect } from '../../image-quad/src/index.ts';
import { fmt } from './geometry.ts';
import type { Model } from './model.ts';
import { atText, boxText, count, partLabel } from './read.ts';

/** The mark pen's own limits (MP_LIMITS in packages/mark-pen). */
export const MAX_MARKS = 20;
export const MAX_MARK_POINTS = 200;
/** Points written in the text for one mark. A longer mark is shown by evenly spaced points. */
const TEXT_POINTS = 60;
const MAX_OVER = 200;

/** One mark as the screen sends it. Positions are picture units (viewBox). over is what the screen saw under it. */
export interface Mark {
  n: number;
  color: string;
  colorName?: string;
  width: number;
  kind: 'pen' | 'polyline';
  closed: boolean;
  points: Array<[number, number]>;
  bbox: [number, number, number, number];
  over?: { parts?: string[]; nodes?: string[] };
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const ids = (v: unknown) => v === undefined || (Array.isArray(v) && v.length <= MAX_OVER && v.every((x) => typeof x === 'string' && x !== ''));

/** What is wrong with marks of a selection, or null. */
export function marksProblem(v: unknown): string | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_MARKS) return `marks of a selection must be a list of 1 to ${MAX_MARKS} marks`;
  for (const [i, x] of v.entries()) {
    const at = `Mark ${i + 1} of the selection`;
    if (typeof x !== 'object' || x === null || Array.isArray(x)) return `${at} must be an object`;
    const m = x as Record<string, unknown>;
    if (!Number.isInteger(m.n) || (m.n as number) < 1) return `${at} needs n, a whole number from 1`;
    if (typeof m.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(m.color)) return `${at} needs color as #rrggbb`;
    if (m.colorName !== undefined && (typeof m.colorName !== 'string' || m.colorName.length > 40)) return `${at}: colorName must be short text`;
    if (!finite(m.width) || m.width <= 0) return `${at} needs width, a number above 0`;
    if (m.kind !== 'pen' && m.kind !== 'polyline') return `${at}: kind is pen or polyline`;
    if (typeof m.closed !== 'boolean') return `${at}: closed is true or false`;
    const pts = m.points;
    if (!Array.isArray(pts) || pts.length === 0 || pts.length > MAX_MARK_POINTS || !pts.every((p) => Array.isArray(p) && p.length === 2 && finite(p[0]) && finite(p[1]))) return `${at} needs points, a list of 1 to ${MAX_MARK_POINTS} [x, y]`;
    const b = m.bbox;
    if (!Array.isArray(b) || b.length !== 4 || !b.every(finite) || (b[2] as number) < 0 || (b[3] as number) < 0) return `${at} needs bbox [x, y, w, h]`;
    if (m.over !== undefined) {
      const o = m.over as Record<string, unknown>;
      if (typeof o !== 'object' || o === null || Array.isArray(o) || !ids(o.parts) || !ids(o.nodes)) return `${at}: over is { parts, nodes } with lists of ids`;
    }
  }
  return null;
}

/** Evenly spaced points of a long list, first and last kept. */
function spaced(points: Array<[number, number]>, max: number): Array<[number, number]> {
  if (points.length <= max) return points;
  const out: Array<[number, number]> = [];
  for (let i = 0; i < max; i += 1) out.push(points[Math.round((i * (points.length - 1)) / (max - 1))]);
  return out;
}
const pointsText = (points: Array<[number, number]>) => JSON.stringify(points.map(([x, y]) => [Number(fmt(x)), Number(fmt(y))]));

/**
 * The text the AI reads about the marks, and the ids they touch. Parts and nodes under a mark come from what the screen
 * saw (the shapes drawn on top there); without that, from the shapes whose area overlaps the mark (an estimate).
 */
export function markLines(m: Model, marks: Mark[]): { lines: string[]; targets: string[]; gone: string[] } {
  const targets: string[] = [];
  const gone: string[] = [];
  const lines = [
    `The person drew ${count(marks.length, 'mark')} on the screen to show what they mean, numbered as on the screen. A mark is the person's explanation, not part of the picture: it is not in the work, not in read_image and not in the saved SVG or PNG, and no operation makes or removes it. Mark positions are picture units. When the person says "mark 1" or "the red line", they mean these:`,
  ];
  for (const k of marks) {
    const r: Rect = { x: k.bbox[0], y: k.bbox[1], w: k.bbox[2], h: k.bbox[3] };
    const name = k.colorName ? `${k.colorName} (${k.color})` : k.color;
    const shape = k.points.length === 1 ? 'a dot' : `${k.kind === 'pen' ? 'a freehand line' : 'straight lines'}${k.closed ? ' closed into a shape' : ''}`;
    const shown = spaced(k.points, TEXT_POINTS);
    const pts = shown.length < k.points.length ? `${shown.length} of its ${k.points.length} points, evenly spaced: ${pointsText(shown)}` : `points ${pointsText(shown)}`;
    lines.push(`- Mark ${k.n}: ${name}, ${shape}, width ${fmt(k.width)}, bounding rectangle ${boxText(r)} (${fmt(r.w)}×${fmt(r.h)}), ${pts}`);
    const words: string[] = [];
    const track = (id: string, known: boolean) => {
      if (known) { if (!targets.includes(id)) targets.push(id); } else if (!gone.includes(id)) gone.push(id);
    };
    if (k.over) {
      const parts = (k.over.parts ?? []).map((id) => {
        const n = m.byId.get(id);
        track(id, Boolean(n));
        return n ? `${partLabel(n)}${n.parent ? ` (in group ${n.parent.id})` : ''}` : `(${id}) (now removed)`;
      });
      const nodes = (k.over.nodes ?? []).map((id) => {
        const nd = m.nodes.find((x) => x.id === id);
        track(id, Boolean(nd));
        return nd ? `(${nd.id}) "${nd.c.name}" ${atText(nd.c)}` : `(${id}) (now removed)`;
      });
      if (parts.length) words.push(`shapes drawn on top under it on the screen: ${parts.join(', ')}`);
      if (nodes.length) words.push(`nodes it touches: ${nodes.join(', ')}`);
      if (!words.length) words.push('nothing drawn under it (empty space)');
    } else {
      const over = m.order.filter((n) => n.c.kind === 'shape' && n.box && overlaps(n.box, r)).reverse();
      for (const n of over) track(n.id, true);
      words.push(over.length ? `shapes whose area overlaps it (estimate, top first): ${over.slice(0, 20).map(partLabel).join(', ')}${over.length > 20 ? ` and ${over.length - 20} more` : ''}` : 'no shape overlaps it');
    }
    lines.push(`  Under mark ${k.n}: ${words.join('; ')}.`);
  }
  lines.push('To act on what a mark shows, use the existing operations on the parts under it (or the group around them), and positions from its points or bounding rectangle. Do not try to draw the marks into the picture. If it is unclear what a mark means, ask the person.');
  return { lines, targets, gone };
}
