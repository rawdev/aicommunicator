// gltf.js 의 타입. 뜻은 gltf.js 의 주석에 있다.
import type { Index } from './draw.js';
export interface GlbOptions {
  /** 넣을 캐릭터와 소품의 id. 그 아래의 것(묶음 안의 것, 손에 쥔 것)도 함께 들어간다. 주지 않으면 모두다. */
  only?: string[];
  /** 카메라와 Storyboard 움직임에 넣을 컷의 id. 주지 않으면 모두이고, 빈 목록이면 넣지 않는다. 차례는 스토리보드의 차례다. */
  shots?: string[];
}
/** ix 는 모양의 점까지 넣어 만든 TD.index(body, meshes) 다. 넣을 것이 없거나, 모르는 id 이거나, 모양의 점을 아직 받지 않았으면 던진다. notes 는 사람에게 보일 영어 글이다. */
export function toGlb(ix: Index, options?: GlbOptions): { bytes: Uint8Array<ArrayBuffer>; notes: string[] };
