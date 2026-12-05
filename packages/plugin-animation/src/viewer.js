// 움직이는 그림 HTML 부분(renderOutput 의 html 과 renderPart, docs/ko/plugins/animation.md 9절)의 고정 스크립트. 타입 없는 보통 JavaScript 다.
// build.mjs 가 SDK 의 html-page.js 의 "htmlview" 표시 사이와 이 파일의 "pause:begin" 과 "pause:end" 사이를 이어 붙여 고정 스크립트를 만들고
// (@aic/plugin-sdk/html-script), 그 글과 sha256 을 src/html-source.js 에 적는다. html.test.ts 가 같은 목록으로 다시 만들어 같은지 본다.
// 움직임은 그림 안의 CSS 애니메이션이 하고, 이 스크립트는 그림을 누르면 멈추고 다시 누르면 잇게 paused 를 붙였다 뗄 뿐이다. 작업의 글은 읽지 않는다.
// 한 쪽에 움직이는 그림 부분이 여럿 들 수 있다(코어가 html 디자인의 쪽에 화면을 넣을 때, 032 30절 15번). 부분마다 켠다.

// pause:begin
/** 움직이는 그림 부분 하나(root)를 켠다. 고정 스크립트의 htmlViewParts 가 쪽의 움직이는 그림 부분마다 부른다. 무대에 그림이 없으면 아무것도 하지 않는다. */
function moPartStart(root) {
  const svg = root.querySelector('[data-aic-stage] svg');
  if (!svg) return;
  svg.addEventListener('click', () => svg.classList.toggle('paused'));
}
// pause:end

/** 고정 스크립트의 마지막 문장. 쪽의 움직이는 그림 부분을 모두 켠다. build.mjs 와 html.test.ts 가 같이 쓴다. */
const MO_SCRIPT_START = "htmlViewParts(document, window, 'aic.animation', moPartStart);";

export { MO_SCRIPT_START, moPartStart };
