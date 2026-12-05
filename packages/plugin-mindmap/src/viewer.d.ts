// viewer.js 의 타입. 그리기와 HTML 파일의 글은 viewer.js 에 있다.
import type { HtmlPart } from '@aic/plugin-sdk/html-page';
import type { LayoutInputLink, LayoutInputNode, MapLayout } from './layout.js';

export interface MapSvgOptions {
  /** 독립 SVG 파일의 이름공간. HTML 안에 넣는 SVG 는 뺀다. */
  xmlns?: string;
  /** 흰 배경 네모를 뺀다. */
  transparent?: boolean;
  /** HTML 파일의 보기. 아래 노드가 있는 노드를 누를 수 있는 g 로 묶는다. */
  interactive?: boolean;
}
/** HTML 파일의 마인드맵 부분 하나를 만드는 데 쓰는 것. script 는 고정 스크립트, hash 는 그 sha256(base64)이다. */
export interface MindmapPartInput {
  title: string;
  map: MapLayout;
  data: { nodes: LayoutInputNode[]; links: LayoutInputLink[] };
  script: string;
  hash: string;
}
/** HTML 파일의 부분이 쓰는 플러그인 id("aic.mindmap"). */
export const MM_PART: string;
/** 배치 결과를 SVG 글로. SVG 파일과 HTML 파일이 같이 쓴다. */
export function mmMapSvg(m: MapLayout, opts?: MapSvgOptions): string;
/** 독립 SVG 파일의 글. 여는 태그 다음 줄에 meta 를 주석으로 적는다. */
export function mmSvgFile(m: MapLayout, meta: string, transparent?: boolean): string;
/** HTML 쪽에 넣는 마인드맵 부분 하나(SDK 의 htmlPart). */
export function mmViewerPart(parts: MindmapPartInput): HtmlPart;
/** 혼자 열리는 HTML 파일 하나의 글. 마인드맵 부분 하나가 창 전체를 쓴다. */
export function mmViewerHtml(parts: MindmapPartInput & { meta: string }): string;
/** HTML 파일의 마인드맵 부분 하나를 켠다. 브라우저에서는 고정 스크립트의 htmlViewParts 가 부른다. */
export function mmViewerStart(part: unknown, win: unknown): void;
