// SDK 의 그림 부분(src/html-picture.js)이 HTML 쪽에 넣는 고정 스크립트와 그 sha256 을 src/html-picture-source.js 에 적는다.
// 논리는 QuickJS 에서 돌아 sha256 을 잴 수 없으므로 빌드 때 만든다. 시각을 넣지 않고, 이미 같으면 쓰지 않는다.
// npm run build:plugin(packages/plugin-*/build.mjs 를 모두 돌린다)이 함께 돌린다. html-page.test.ts 가 같은 목록으로 다시 만들어 같은지 본다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeHtmlScript } from './src/html-script.js';

const here = path.dirname(fileURLToPath(import.meta.url));
writeHtmlScript(path.join(here, 'src/html-picture-source.js'), {
  parts: [
    { file: path.join(here, 'src/html-page.js'), region: 'htmlview' },
    { file: path.join(here, 'src/html-picture.js'), region: 'picture' },
  ],
  start: "htmlViewParts(document, window, 'aic.picture', htmlPictureStart);",
});
