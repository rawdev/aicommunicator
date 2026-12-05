// html-page.js 의 타입. 글과 계산은 html-page.js 에 있다.

/** 도구 줄의 버튼 하나. act 는 htmlViewButton 으로 찾는 이름(소문자, 숫자, -), icon 은 24 x 24 의 path d 다. */
export interface HtmlButton {
  act: string;
  label: string;
  icon: string;
}

/** CSP 에 더할 지시. 파일 안의 것만 가리킨다. */
export interface HtmlCspExtra {
  'img-src'?: Array<'data:' | 'blob:'>;
  'media-src'?: Array<'data:' | 'blob:'>;
  'font-src'?: Array<'data:' | 'blob:'>;
}

/** htmlPart 가 만든 부분. markup 은 쪽에 놓을 글이고, css, script, hash 는 쪽에 플러그인마다 한 번 들어간다. */
export interface HtmlPart {
  plugin: string;
  markup: string;
  css: string;
  script: string;
  hash: string;
  csp: HtmlCspExtra;
}

export interface HtmlPartInput {
  /** 플러그인 id. 고정 스크립트의 htmlViewParts 가 이 id 로 부분을 찾는다. */
  plugin: string;
  /** 부분의 이름. 스크린 리더가 읽는다. */
  label: string;
  /** 도구 줄의 이름. 빼면 label. */
  barLabel?: string;
  /** 플러그인의 버튼. 확대 버튼 셋(zoom-in, zoom-out, fit) 뒤에 놓인다. */
  buttons?: HtmlButton[];
  /** false 면 확대 버튼 셋을 넣지 않는다. */
  zoom?: boolean;
  /** 무대의 처음 마크업(스크립트가 없어도 보이는 멈춘 그림). 작업의 글은 htmlText 로 바꿔 적어 둔다. */
  content: string;
  /** 부분의 JSON 데이터. 빼면 데이터 칸이 없다. */
  data?: unknown;
  /** 플러그인의 CSS. [data-aic-part="플러그인 id"] 아래로 좁혀 쓴다. */
  css?: string;
  /** 빌드 때 만든 고정 스크립트와 그 sha256(base64). */
  script: string;
  hash: string;
  csp?: HtmlCspExtra;
}

export interface HtmlPageInput {
  title: string;
  /** 머리의 주석. 빼거나 빈 글이면 주석이 없다. */
  meta?: string;
  /** 빼면 "en". */
  lang?: string;
  /** 차례대로 놓을 글(안전한 마크업, 스크립트 없음)과 부분. */
  body: Array<string | HtmlPart>;
  /** 부분 하나가 창 전체를 쓴다. 부분은 하나여야 한다. */
  fill?: boolean;
  /** 쪽의 CSS(고정 글). */
  css?: string;
  csp?: HtmlCspExtra;
  /** 쪽 자신의 고정 스크립트(빌드 때 만든 것, 예: 슬라이드의 이동)와 그 sha256(base64). 둘은 함께 준다. 부분의 스크립트 뒤에 든다. */
  script?: string;
  hash?: string;
}

/** 모든 쪽이 쓰는 CSS. htmlPage 가 부분이 있으면 넣는다. */
export const HTML_VIEW_CSS: string;
export const HV_CSP_EXTRA: string[];
export const HV_CSP_SOURCES: string[];
/** XML 과 HTML 의 글과 속성 값으로 바꿔 적는다. 브라우저의 고정 스크립트에도 들어 있다. */
export function htmlText(value: unknown): string;
/** <script type="application/json"> 안에 넣는 JSON. */
export function htmlJson(value: unknown): string;
/** HTML 주석에 넣는 글. */
export function htmlComment(value: unknown): string;
/** 쪽의 CSP. hashes 는 고정 스크립트의 sha256(base64)들이다. */
export function htmlCsp(hashes: string[], extras?: Array<HtmlCspExtra | undefined>): string;
/** 부분 하나. */
export function htmlPart(input: HtmlPartInput): HtmlPart;
/** 혼자 열리는 HTML 쪽 하나. */
export function htmlPage(input: HtmlPageInput): string;

// ---- 브라우저(고정 스크립트) 쪽. doc, win, root 는 document, window, 부분의 요소다 ----

export interface HtmlZoomView {
  k: number;
  tx: number;
  ty: number;
}
export interface HtmlZoomOptions {
  /** 그림의 네모(그림 단위). x 와 y 는 빼면 0. */
  content?: () => { x?: number; y?: number; width: number; height: number } | null;
  /** 끌지 않은 누르기. */
  onClick?: (ev: any) => void;
  zoomMin?: number;
  zoomMax?: number;
  /** 맞출 때 이 배보다 키우지 않는다(기본 1). data-aic-grow 안의 부분은 이것 대신 zoomMax 까지 키워 무대를 채운다. */
  fitMax?: number;
}
export interface HtmlZoom {
  stage: any;
  fit(): void;
  show(): void;
  zoomAt(factor: number, px: number, py: number): void;
  zoomBy(factor: number): void;
  size(): { w: number; h: number };
  get(): HtmlZoomView;
  set(view: HtmlZoomView): void;
}
/** 부분 안의 JSON 데이터 칸. 없거나 틀리면 null. */
export function htmlViewData(root: unknown): any;
/** 부분의 도구 줄 버튼. */
export function htmlViewButton(root: any, act: string): any;
/** 쪽에서 이 플러그인의 부분을 모두 켠다. */
export function htmlViewParts(doc: any, win: any, plugin: string, start: (root: any, win: any) => void): void;
/**
 * 부분 하나의 확대와 옮기기. 무대의 svg 는 viewBox 로, svg 가 없고 img 가 있으면 그 CSS transform 으로 움직인다. 무대가 없으면 null.
 * CSS transform 으로 줄거나 커진 곳에서도 무대의 픽셀로 잰다. 숨긴 곳에서 켜면 처음 보일 때(IntersectionObserver, 또는 문서의
 * aic-view-shown 이벤트) 높이를 정하고 맞춘다. data-aic-grow 를 가진 요소 안의 부분은 키워 채운다(맞출 때 zoomMax 배까지, 처음 높이는
 * 무대의 너비에 맞춘 그림의 높이).
 */
export function htmlViewZoom(root: any, win: any, opts?: HtmlZoomOptions): HtmlZoom | null;
