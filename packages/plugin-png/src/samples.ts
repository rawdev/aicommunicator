// 내장 샘플 하나(docs/ko/plugins/png-editing.md 1절 3번). 투명한 바탕에 사과 하나를 그린 64×64 PNG 다. 몸통, 빛, 꼭지, 잎이 면마다
// 한 가지 색이라 화면의 비슷한 색 고르기로 면 하나를 깔끔하게 고를 수 있다.
//
// 지킬 것(logic.test 가 본다):
// - 그림은 check/make-sample.mjs 가 만들어 아래 APPLE_PNG 줄에 넣는다. 손으로 고치지 않는다.
// - canvas.start 가 사람이 넣은 그림 파일과 같은 검사(PNG 머리, 한도)를 거쳐 record 를 만든다.
// - 그림을 바꾸면 version 을 올린다. 작업은 시작할 때 그림을 record 로 복사하므로 옛 작업은 그대로 열린다.

export interface Sample {
  id: string;
  version: string;
  title: string;
  about: string;
  /** PNG 파일의 base64. */
  data: string;
}

// prettier-ignore
const APPLE_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABC0lEQVR42u2awQ3CMAxFuwscOgNLMBKT0LFYJ5wqRYiSOKSK8/2e5GPU/pdDXKfLAgAAAABzcHte0l5TB3ncr2kvS+hvJSugFFxWQG1wSQEhwh8JsIaXEhAqfA8B05/nuYBw4VsFSHV0FgGSLW3pFJDv6S2t8HS81jX9qiMBNeumDf1ZuQDrWncyWgL8K8CFhNYX712hww+RUHqZtG26EkrB85KUUBteUoBl90cJOFWCJbycAOvujxRwigQERBZQc+57Ct9dAgKMAuTa45qHeQo+RIDHQgACELCElSA/AUKAty/CEPPB8AJmkBBuHO5uMszdALdDQcJ7EDH9DbFM+JYfJHquAwAAAGjhDZxbgdKPQ5rTAAAAAElFTkSuQmCC';

export const SAMPLES: Sample[] = [
  {
    id: 'apple',
    version: '1',
    title: 'Apple',
    about: 'A 64×64 picture of an apple. On a transparent background, the red body, pink highlight, brown stem and green leaf each have one flat color. Use it for a quick try of lifting, moving and color adjustment',
    data: APPLE_PNG,
  },
];

export const sampleById = (id: string): Sample | undefined => SAMPLES.find((s) => s.id === id);
