// 순간과 카메라가 정해진 칸들을 SVG 한 장으로 그린다. AI 의 그림(render.ts)과 HTML 파일의 멈춘 그림(html.ts)이 쓴다. HTML 은 화면도 만들므로 여기서는
// draw.js 만 부른다.
import { TD, type Camera, type Highlight, type Index, type Preset, type When, type World } from './draw.js';

export const WIDTH = 1280;
export const HEIGHT = 720;
/** 논리가 돌려주는 값은 8MB 까지이고 글 속의 따옴표는 JSON 에서 두 글자가 된다. 그 절반으로 잡는다. 칸 12개에 괴수 14마리를 그린 그림도 80만 자쯤이다. */
const MAX_SVG = 4000000;
/** 칸이 많아도 칸 하나가 쓸 수 있는 삼각형. 이보다 적으면 괴수 하나도 상자가 되어 무엇인지 알아볼 수 없다. */
const LEAST = 2000;
/** 그림 한 장의 삼각형이 이보다 많아지면 칸마다 작게 보이는 물체부터 그리지 않는다. 칸이 12개이고 물체가 수백 개여도 2초 안에 그린다. */
const MOST = 36000;
/** 칸 하나에서는 이만큼까지다. */
const MOST_ONE = 24000;

/** 칸 하나: 어느 순간을 어느 카메라로. camera 가 null 이면 그 순간의 카메라(컷이면 컷의 것, 아니면 장면의 기본 시점)다. */
export interface Cell { when: When; camera: Camera | null; preset: Preset | null; title: string }
export interface Look { ix: Index; cells: Cell[]; columns: number; ids: boolean; skeleton: boolean; labels: boolean; highlight: Highlight | null; name: string }

/** 정해진 시점이 맞출 장면. 자세를 볼 때는 그 캐릭터와 든 것에만 맞춘다. 길과 집이 있는 장면 전체에 맞추면 자세가 점이 되어 보이지 않는다. */
function framed(ix: Index, world: World, when: When): World {
  if (!when || !('pose' in when)) return world;
  const who = ix.poses.get(when.pose)!.character;
  const held = (id: string | null): boolean => { const p = id === null ? undefined : ix.props.get(id); return p !== undefined && (p.attach ? p.attach.character === who : held(p.parent)); };
  return { ...world, hidden: new Set([...world.hidden, ...[...ix.characters.keys()].filter((id) => id !== who), ...[...ix.props.keys()].filter((id) => !held(id))]) };
}

const n1 = (v: number) => String(TD.rnd(v, 1));
/** 칸의 왼쪽에 적는 글(y 는 위쪽 끝). 넓이를 모르므로 글자 수로 어림해 칸을 넘지 않게 자른다. */
function titleText(title: string, w: number, y = 0): string {
  const size = Math.max(11, w / 32);
  let used = 0;
  let out = '';
  for (const c of title) { used += (c.charCodeAt(0) > 0x2e80 ? 1 : 0.58) * size; if (used > w - size * 2.5) { out += '...'; break; } out += c; }
  const wide = Math.min(w, [...out].reduce((s, c) => s + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.58) * size, 0) + size);
  return `<rect x="0" y="${n1(y)}" width="${n1(wide)}" height="${n1(size * 1.6)}" fill="#20242a" fill-opacity="0.72"/><text x="${n1(size * 0.5)}" y="${n1(y + size * 1.15)}" font-family="Arial, sans-serif" font-size="${n1(size)}" fill="#ffffff" xml:space="preserve">${TD.xml(out)}</text>`;
}

/**
 * 그림 한 장. 칸이 여럿이면 삼각형의 한도를 나누어 쓰고, 그래도 글이 max 보다 길면 한도를 줄여 tries 번까지 다시 그린다. share 는 처음에 쓸 한도의 몫이다.
 */
export function draw(look: Look, { max = MAX_SVG, share = 1, tries = 3 } = {}): { svg: string; triangles: number; faces: number } {
  const rows = Math.ceil(look.cells.length / look.columns);
  const cols = look.columns;
  const gap = look.cells.length > 1 ? 4 : 0;
  // 칸은 언제나 16:9 이고 그림 전체도 16:9 다(줄 사이의 틈도 그 비율로 좁힌다). 줄이 모자라면 아래를 비운다
  const gapY = gap / TD.ASPECT;
  const w = (WIDTH - gap * (cols - 1)) / cols;
  const h = w / TD.ASPECT;
  const total = { w: WIDTH, h: Math.max(HEIGHT, Math.round(rows * h + gapY * (rows - 1))) };
  const bg = look.ix.scene.background;
  const render = (k: number) => {
    let triangles = 0;
    let faces = 0;
    const cells = look.cells.map((c, i) => {
      const world = TD.worldAt(look.ix, c.when);
      const camera = c.preset ? TD.presetCamera(look.ix, framed(look.ix, world, c.when), c.preset) : c.camera ?? world.camera;
      const p = TD.paint(look.ix, world, camera, w, h, { ids: look.ids, skeleton: look.skeleton, labels: look.labels, highlight: look.highlight, budget: Math.max(TD.MAX_TRIANGLES / look.cells.length, LEAST) * k, most: Math.min(MOST_ONE, MOST / look.cells.length) * k });
      triangles += p.triangles;
      faces += p.faces;
      // 모양을 상자로 바꾸어 그렸거나 작은 것을 뺐으면 칸의 아래에 적는다. 출력의 계약에는 글을 함께 보내는 칸이 없다. 작은 칸에서도 잘리지 않게 짧게 쓴다
      const note = [p.boxes ? `${p.boxes} ${p.boxes > 1 ? 'shapes' : 'shape'} as plain boxes` : '', p.left ? `${p.left} small ${p.left > 1 ? 'objects' : 'object'} left out` : ''].filter(Boolean).join(', ');
      const words = `${look.cells.length > 1 ? titleText(c.title, w) : ''}${note ? titleText(note, w, h - Math.max(11, w / 32) * 1.6) : ''}`;
      const x = (i % cols) * (w + gap);
      const y = Math.floor(i / cols) * (h + gapY);
      // 칸마다 안쪽 svg 로 두어 넘친 면이 이웃 칸을 덮지 않게 한다
      return `<svg x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" viewBox="0 0 ${n1(w)} ${n1(h)}"><rect width="100%" height="100%" fill="${bg}"/>${p.body}${words}</svg>`;
    });
    const back = look.cells.length > 1 ? '#ffffff' : bg;
    return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${total.w}" height="${total.h}" viewBox="0 0 ${total.w} ${total.h}"><rect width="100%" height="100%" fill="${back}"/>${cells.join('')}</svg>`, triangles, faces };
  };
  let out = render(share);
  // 넘친 만큼 줄여 다시 그린다. 글의 길이는 삼각형의 수만큼 줄지는 않으므로 조금 더 줄인다
  for (let k = share, n = 0; out.svg.length > max && n < tries; n += 1) { k *= Math.min(0.6, max / out.svg.length * 0.8); out = render(k); }
  return out;
}
