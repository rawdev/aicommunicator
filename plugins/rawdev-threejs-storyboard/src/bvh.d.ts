// bvh.js 의 타입. 뜻은 bvh.js 의 주석에 있다.
import type { Index } from './draw.js';
/** ix 는 TD.index(body, meshes) 다. 없는 id, 관절이 없는 캐릭터, 그 캐릭터가 움직이지 않는 클립이면 던진다. notes 는 사람에게 보일 영어 글이다. */
export function toBvh(ix: Index, options: { character: string; clip: string }): { text: string; notes: string[] };
