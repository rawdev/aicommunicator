// 점이 없는 모양 대신 그리는 상자. 화면은 점을 아직 읽지 못한 모양에(main.js), HTML 파일은 크기 때문에 점을 넣지 못한 모양에(viewer.js) 쓴다.
import { TD } from '../src/draw.js';

/** 부분마다 상자 하나. 크기와 자리는 models[].parts[].box 로 안다. 돌려주는 것은 모양의 점과 같은 묶인 글이다. */
export const boxesOf = (m) => m.parts.map(({ box: b }) => {
  const { pos, idx } = TD.shapeMesh({ shape: 'box', size: [0, 1, 2].map((i) => Math.max(1e-3, b[i + 3] - b[i])) });
  const low = TD.pointsBox(pos);
  // packPart 는 1mm 단위의 정수를 받는다
  return TD.packPart(pos.map((v, i) => Math.round((v - low[i % 3] + b[i % 3]) * 1000)), idx, null);
});
