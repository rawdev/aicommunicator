// html-picture.js 의 타입. 글은 html-picture.js 에 있다.
import type { HtmlPart } from './html-page.js';

export interface HtmlPictureInput {
  /** 그림의 data: 주소(base64). svg, png, jpeg, gif, webp. svg 는 퍼센트로 적은 것(data:image/svg+xml;charset=utf-8,...)도 받는다. */
  src: string;
  /** 그림의 크기(CSS 픽셀). */
  width: number;
  height: number;
  /** 그림의 이름. 부분의 이름과 img 의 alt 가 된다. */
  title: string;
  /** 도구 줄의 이름. 빼면 "Picture view". */
  barLabel?: string;
}

/** 그림 부분의 부분 이름("aic.picture"). */
export const HTML_PICTURE_PART: string;
/** 그림 부분의 고정 스크립트와 그 sha256(base64). htmlPicturePart 의 결과에도 들어 있다. */
export const HTML_PICTURE_SCRIPT: string;
export const HTML_PICTURE_SCRIPT_SHA256: string;
/** 그림 부분 하나. */
export function htmlPicturePart(input: HtmlPictureInput): HtmlPart;
/** 그림 부분 하나를 켠다. 브라우저에서는 고정 스크립트의 htmlViewParts 가 부른다. */
export function htmlPictureStart(root: unknown, win: unknown): void;
