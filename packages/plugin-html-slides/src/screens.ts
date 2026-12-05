// 발표 자료에 넣는 같은 작업의 다른 화면(html-slides.md 22절, 코어 032 30절 15번, rawdev 2026-12-05 "슬라이드에도 붙여").
// html 디자인의 표시(html-design.md 17절)와 같다. AI 는 페이지 안의 화면이 갈 곳에 <div data-aic-screen="p3"></div> 처럼 표시를 두고, 코어가
// 저장할 때 그 화면을 같은 기준으로 그려 표시 안에 넣는다. 표시를 찾고, 페이지 글을 자리로 나누고, 스크립트를 빼는 함수는 html 디자인의
// screens.ts 를 그대로 쓴다. 여기서 더하는 것은 셋이다.
// - 페이지마다 따로 나눈다. 한 페이지에서 닫지 않은 표시가 다음 페이지들을 삼키지 않는다.
// - 같은 화면은 발표 자료 전체에서 처음 자리에만 넣는다. 뒤의 표시는 빈 요소로 남는다.
// - 넣은 부분이 1920×1080 페이지 안에서 맞는 크기를 갖게 하는 CSS(SCREEN_CSS)를 더한다.
// - 무대에 data-aic-grow 를 달아 넣은 화면이 표시 요소를 채우게 한다(SDK 의 htmlViewZoom 이 맞출 때 그림을 키운다. rawdev 2026-12-05 "채우도록 바꿔").
// 화면을 넣은 발표 자료에서 이동 줄과 키는 빌드 때 만든 고정 스크립트(deck-source.js)가 하고, 코어가 쪽의 script 로 받아 CSP 에 적는다.
import { composeBody, composeCss, screenMarks } from '../../plugin-html-design/src/screens.ts';
import { BASE_CSS, deckFrames, STAGE_CLOSE, STAGE_OPEN, type DeckV3, type SlidePart } from './deck.ts';

/**
 * 화면을 넣은 발표 자료의 CSS. 발표 자료 CSS 앞에 들어가 AI 의 CSS 가 이긴다.
 * 표시 요소는 세로 flex 이고 부분이 그 안을 채운다. AI 가 표시에 높이를 주면 그 높이를, 주지 않으면 표시의 너비에 맞춘 그림의 높이를 쓴다(무대의 data-aic-grow).
 * SDK 의 부분 높이는 창 높이의 80% 를 넘지 않는데(80vh), 페이지는 창에 맞춰 줄어드는 1920×1080 이므로 창 높이가 아니라 페이지 높이로 막는다.
 * 보기(htmlViewZoom)가 없는 부분(애니메이션)이 키워 채울 때 무대의 svg 도 페이지 높이를 넘지 않게 막는다.
 */
export const SCREEN_CSS = `/* aic.html-slides: screens */
:where(.aic-slide [data-aic-screen]){display:flex;flex-direction:column}
:where(.aic-slide [data-aic-screen])>[data-aic-part]{flex:1 1 auto;min-height:0}
:where(.aic-slide) [data-aic-part].aic-live{height:clamp(200px,var(--aic-h,480px),1080px)}
:where(.aic-slide [data-aic-screen]) [data-aic-stage]>svg{max-height:1080px}`;

/** 화면을 넣은 발표 자료의 무대. STAGE_OPEN 에 data-aic-grow 만 더했다. 그 안의 부분은 작은 그림도 키워 표시 요소를 채운다. */
export const GROW_STAGE_OPEN = STAGE_OPEN.replace('<div class="aic-stage">', '<div class="aic-stage" data-aic-grow>');

export interface ComposedDeck {
  /** 차례대로 놓을 글과 화면 자리({ screen: key }). 글은 composeSafe 로 거른 것이다. */
  body: Array<string | { screen: string }>;
  screens: Array<{ key: string; instance: string }>;
  /** 쪽의 CSS. </style 과 <!-- 는 CSS 이스케이프로 적었다. */
  css: string;
}

/**
 * 화면을 넣은 발표 자료의 본문과 CSS(renderOutput 의 page). 표시가 하나도 없으면 null 이다. 본문은 deckBody 와 같은 무대(data-aic-grow 를 더한다)와 페이지 틀이고,
 * 페이지 글마다 html 디자인의 composeBody 로 표시 안을 자리로 바꾸고 스크립트, on 속성, meta http-equiv 를 뺀다. 자리 이름은 s1, s2, ... 이다.
 */
export function composeDeck(d: DeckV3, slides: SlidePart[]): ComposedDeck | null {
  const { frames, css } = deckFrames(d, slides);
  if (!frames.some((f) => screenMarks(f.html).marks.length > 0)) return null;
  const screens: ComposedDeck['screens'] = [];
  const body: ComposedDeck['body'] = [GROW_STAGE_OPEN];
  frames.forEach((f, i) => {
    body.push(`${i > 0 ? '\n' : ''}${f.open}`);
    const one = composeBody(f.html);
    for (const x of one.body) {
      if (typeof x === 'string') {
        body.push(x);
        continue;
      }
      const instance = one.screens.find((s) => s.key === x.screen)!.instance;
      // 앞 페이지에 이미 넣은 화면이다. 표시 요소는 빈 채로 남는다
      if (screens.some((s) => s.instance === instance)) continue;
      const key = `s${screens.length + 1}`;
      screens.push({ key, instance });
      body.push({ screen: key });
    }
    body.push(f.close);
  });
  body.push(STAGE_CLOSE);
  // 이웃한 글을 하나로 잇는다
  const joined: ComposedDeck['body'] = [];
  for (const x of body) {
    const last = joined[joined.length - 1];
    if (typeof x === 'string' && typeof last === 'string') joined[joined.length - 1] = last + x;
    else joined.push(x);
  }
  return { body: joined, screens, css: composeCss(`${BASE_CSS}\n${SCREEN_CSS}\n${css}`) };
}

/**
 * 페이지에 둔 다른 화면의 표시(AI 가 읽는 글). 페이지 차례대로 어디에 무엇을 두었는지 적고, 값이 화면 id 의 모양이 아닌 표시도 적는다.
 * 없으면 빈 목록이다.
 */
export function screenLines(slides: SlidePart[], short: (t: string, n?: number) => string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  slides.forEach((x, i) => {
    const { marks, bad } = screenMarks(x.html);
    for (const m of marks) {
      const key = /\sdata-aic-key\s*=\s*["']?([a-z0-9-]+)/i.exec(x.html.slice(m.open[0], m.open[1]))?.[1];
      out.push(`- ${m.instance} on page ${i + 1} (${x.id})${key ? `, element ${key}` : ''}${seen.has(m.instance) ? '. This screen is placed earlier too; only the first place gets it' : ''}`);
      seen.add(m.instance);
    }
    for (const b of bad) out.push(`- data-aic-screen="${short(b, 40)}" on page ${i + 1} (${x.id}) is not a screen id. Write the instance id of a screen of this work, such as p3`);
  });
  if (!out.length) return [];
  return [
    '',
    'Other screens placed on pages (data-aic-screen). The editing screen shows a box in each place. When the deck is saved as an html file, AIC puts that screen there at the same revision, and it stays interactive:',
    ...out,
  ];
}
