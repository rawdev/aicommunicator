// SDK 의 그림 부분(rawdev 2026-12-05). 자기 보기가 없는 플러그인(트리, 순서도, 계획, SVG, PNG, 표, 영상처럼 그림 하나를 내는 것)의
// 그림을 HTML 쪽에 <img src="data:..."> 로 넣고, 마인드맵과 같은 도구 줄(+, -, 맞춤), 휠, 두 손가락 규칙으로 확대하고 옮긴다.
// 코어가 여러 화면을 한 쪽으로 엮을 때 svg 만 내는 플러그인의 그림을 이것으로 넣는다. 플러그인의 논리도 쓸 수 있다(QuickJS).
// 고정 스크립트는 html-page.js 의 htmlview 와 이 파일의 picture 표시 사이 글이고, SDK 의 build.mjs 가 html-picture-source.js 에 적는다.
// 그림의 바이트는 img 의 data: 주소로만 들어간다. img 안의 SVG 는 스크립트를 돌리지 않고 바깥 파일을 불러오지 않는다.
import { htmlPart, htmlText, htmlViewZoom } from './html-page.js';
import { HTML_SCRIPT, HTML_SCRIPT_SHA256 } from './html-picture-source.js';

// picture:begin
/**
 * 그림 부분 하나(root)를 켠다. 고정 스크립트의 htmlViewParts 가 쪽의 그림 부분마다 부른다. 그림의 크기는 img 의 width 와 height 에서 읽는다.
 * 크기가 없거나 틀리면 아무것도 하지 않아 처음의 멈춘 그림이 그대로 남는다.
 */
function htmlPictureStart(root, win) {
  const stage = root.querySelector('[data-aic-stage]');
  const img = stage ? stage.querySelector('img') : null;
  if (!img) return;
  const width = Number(img.getAttribute('width'));
  const height = Number(img.getAttribute('height'));
  if (!(width > 0 && height > 0)) return;
  const zoom = htmlViewZoom(root, win, { content: () => ({ width, height }) });
  if (zoom) zoom.fit();
}
// picture:end

/** 그림 부분의 부분 이름(data-aic-part). 플러그인 id 가 아니라 SDK 가 정한 이름이다. */
const HTML_PICTURE_PART = 'aic.picture';
/**
 * 받는 그림의 data: 주소. base64 로 적은 svg, png, jpeg, gif, webp 와, 퍼센트로 바꿔 적은 svg(data:image/svg+xml;charset=utf-8,...)다.
 * 퍼센트로 적은 svg 에는 따옴표, <, >, &, #, 빈칸이 그대로 들지 않는다(속성 값과 주소를 끝내지 않는다). 코어가 파일을 가리키는 그림을 넣을 때
 * 이것을 쓴다. 글 속의 asset:<키> 가 그대로 남아 내려받을 때 그 자리에 파일의 data: 주소가 들어가기 때문이다(base64 안에서는 찾지 못한다).
 */
const HV_PICTURE_SRC = /^data:image\/(?:(?:svg\+xml|png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}|svg\+xml;charset=utf-8,(?:[A-Za-z0-9\-._~!$'()*+,;=:@/?]|%[0-9A-Fa-f]{2})+)$/;

/**
 * 그림 부분 하나(htmlPart 의 결과). p.src: 그림의 data: 주소(base64, svg 는 퍼센트로 적은 것도), p.width 와 p.height: 그림의 크기(CSS 픽셀, 0 보다 큰 수),
 * p.title: 그림의 이름(부분의 이름과 img 의 alt, 바꿔 적는다). p.barLabel: 도구 줄의 이름(빼면 "Picture view").
 * 한 쪽에 그림 부분이 여럿이어도 고정 스크립트는 한 번만 든다.
 */
function htmlPicturePart(p) {
  if (!p || typeof p !== 'object') throw new Error('html-picture: htmlPicturePart needs an object');
  if (typeof p.src !== 'string' || !HV_PICTURE_SRC.test(p.src)) throw new Error('html-picture: src must be a base64 data: address of an svg, png, jpeg, gif or webp picture, or a percent-encoded svg data: address');
  for (const [name, v] of [['width', p.width], ['height', p.height]]) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`html-picture: ${name} must be a number above 0`);
  }
  if (typeof p.title !== 'string') throw new Error('html-picture: title must be a string');
  return htmlPart({
    plugin: HTML_PICTURE_PART,
    label: p.title,
    barLabel: p.barLabel === undefined ? 'Picture view' : p.barLabel,
    content: `<img src="${p.src}" width="${p.width}" height="${p.height}" alt="${htmlText(p.title)}" draggable="false">`,
    script: HTML_SCRIPT,
    hash: HTML_SCRIPT_SHA256,
  });
}

export { HTML_PICTURE_PART, HTML_SCRIPT as HTML_PICTURE_SCRIPT, HTML_SCRIPT_SHA256 as HTML_PICTURE_SCRIPT_SHA256, htmlPicturePart, htmlPictureStart };
