// show.js 의 타입. 계산은 show.js 에 있다.

/** 화면의 보는 곳. 화면 좌표 = 배치 좌표 * k + (tx, ty). */
export interface ShowViewBox {
  k: number;
  tx: number;
  ty: number;
}

/** 배치 좌표의 네모. 왼쪽 위가 (x, y) 다. */
export interface ShowBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 읽은 show 메시지. */
export interface ShowRead {
  id: string;
  targets: string[];
  zoom: boolean;
}

export const SHOW_ZOOM_MAX: number;
export const SHOW_PADDING: number;
export const SHOW_SEEN_KEPT: number;
export const SHOW_LIMITS: { targets: number; idLength: number };

/** 호스트가 넘긴 show 메시지를 읽는다. 모양이 틀렸거나 이미 받은 id 면 null 이다. 받은 id 를 seen 에 적는다. */
export function showRead(d: unknown, seen: string[]): ShowRead | null;
/** show-clear 메시지가 지금 보이는 것을 지우는가. */
export function showClears(d: unknown, current: ShowRead | null): boolean;
/** 네모들을 모두 둘러싼 네모. 없으면 null 이다. */
export function showBox(boxes: Array<ShowBox | null | undefined>): ShowBox | null;
/** 보인 곳을 보이게 하는 보는 곳. zoom 이면 맞추고, 아니면 보이게 옮기기만 한다. */
export function showView(view: ShowViewBox, box: ShowBox, size: { w: number; h: number }, opts?: { zoom?: boolean; max?: number; min?: number; padding?: number }): ShowViewBox;
