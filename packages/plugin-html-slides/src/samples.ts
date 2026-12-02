// 내장 발표 샘플(docs/ko/plugins/html-slides.md 2절). 실제 HTML 과 CSS 를 원본으로 둔다.
// 두 샘플은 같은 페이지 구성(표지, 제목과 목록, 그림과 설명, 마무리)과 같은 문구를 쓰고, 테마 CSS 만 다르다.
//
// 지킬 것(logic.test 가 본다):
// - 구성마다 편집할 요소에만 data-aic-key 를 붙인다. 키는 구성 안에서 하나다. elements 에 같은 키가 모두 있다.
// - kind 가 text 나 link 인 요소는 안에 태그가 없는 글 하나다(문구를 바꿀 때 그 글만 바꾼다).
// - 링크는 href="#next", "#prev", "#first", "#last" 만 쓴다. 플러그인이 그때의 페이지 id 로 푼다.
// - 스크립트, 인라인 이벤트 처리기, 바깥 주소를 쓰지 않는다. 그림은 asset:키 로만 가리킨다.
// - 테마 CSS 는 페이지 안(.aic-slide 와 그 안)과 이동 줄(.aic-nav)만 꾸민다. 무대의 크기와 위치는 플러그인이 정한다.
// - 원본이나 자산을 바꾸면 version 을 올리고 digest 를 새로 적는다.

export type ElementKind = 'block' | 'text' | 'link' | 'image';
export const LINK_WORDS = ['next', 'prev', 'first', 'last'] as const;
export type LinkWord = (typeof LINK_WORDS)[number];

export interface LayoutElement {
  key: string;
  label: string;
  kind: ElementKind;
}

export interface Layout {
  key: string;
  title: string;
  html: string;
  elements: LayoutElement[];
}

export interface Sample {
  id: string;
  version: string;
  title: string;
  about: string;
  /** 테마 CSS. 모든 페이지가 함께 쓴다. */
  css: string;
  assets: Record<string, string>;
  layouts: Layout[];
  /** 시작할 때 만드는 페이지들의 구성 키. */
  start: string[];
  digest: string;
}

const ARTWORK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3d9b1"/><stop offset="1" stop-color="#c98f6b"/></linearGradient><linearGradient id="w" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2f5d73"/><stop offset="1" stop-color="#1b3442"/></linearGradient></defs><rect width="1200" height="800" fill="url(#s)"/><circle cx="880" cy="250" r="120" fill="#fff4dc" opacity=".85"/><path d="M0 520 C200 470 360 560 600 520 S1000 470 1200 520 V800 H0Z" fill="url(#w)"/><g fill="#355e3b"><ellipse cx="260" cy="500" rx="90" ry="40"/><ellipse cx="420" cy="490" rx="60" ry="28"/><ellipse cx="760" cy="505" rx="110" ry="36"/></g><g fill="#9fb8c9" opacity=".7"><ellipse cx="1000" cy="470" rx="160" ry="30"/></g></svg>`;
const ARTWORK_URI = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(ARTWORK)}`;

const LAYOUTS: Layout[] = [
  {
    key: 'cover',
    title: '표지',
    html: `<div class="page cover" data-aic-key="page">
  <p class="kicker" data-aic-key="kicker">2026 가을 강의</p>
  <h1 class="title" data-aic-key="title">빛으로 그리는 풍경</h1>
  <p class="subtitle" data-aic-key="subtitle">색과 거리의 기초</p>
  <a class="go" href="#next" data-aic-key="start">시작하기</a>
</div>`,
    elements: [
      { key: 'page', label: '페이지 바탕', kind: 'block' },
      { key: 'kicker', label: '머리 글', kind: 'text' },
      { key: 'title', label: '제목', kind: 'text' },
      { key: 'subtitle', label: '부제', kind: 'text' },
      { key: 'start', label: '시작하기 링크', kind: 'link' },
    ],
  },
  {
    key: 'list',
    title: '제목과 목록',
    html: `<div class="page list" data-aic-key="page">
  <h2 class="heading" data-aic-key="heading">오늘 다룰 것</h2>
  <ul class="points" data-aic-key="points">
    <li data-aic-key="point-1">빛의 방향과 그림자</li>
    <li data-aic-key="point-2">가까운 색과 먼 색</li>
    <li data-aic-key="point-3">한 장면에 한 가지 중심</li>
  </ul>
</div>`,
    elements: [
      { key: 'page', label: '페이지 바탕', kind: 'block' },
      { key: 'heading', label: '제목', kind: 'text' },
      { key: 'points', label: '목록', kind: 'block' },
      { key: 'point-1', label: '목록 1', kind: 'text' },
      { key: 'point-2', label: '목록 2', kind: 'text' },
      { key: 'point-3', label: '목록 3', kind: 'text' },
    ],
  },
  {
    key: 'picture',
    title: '그림과 설명',
    html: `<div class="page picture" data-aic-key="page">
  <img class="art" src="asset:artwork" alt="강과 언덕 그림" data-aic-key="art">
  <div class="words" data-aic-key="words">
    <h2 class="heading" data-aic-key="heading">먼 곳은 옅게</h2>
    <p class="caption" data-aic-key="caption">멀리 있는 언덕일수록 하늘색에 가까워진다.</p>
  </div>
</div>`,
    elements: [
      { key: 'page', label: '페이지 바탕', kind: 'block' },
      { key: 'art', label: '그림', kind: 'image' },
      { key: 'words', label: '설명 묶음', kind: 'block' },
      { key: 'heading', label: '제목', kind: 'text' },
      { key: 'caption', label: '설명', kind: 'text' },
    ],
  },
  {
    key: 'closing',
    title: '마무리',
    html: `<div class="page closing" data-aic-key="page">
  <h2 class="title" data-aic-key="title">고맙습니다</h2>
  <p class="contact" data-aic-key="contact">질문은 강의 게시판에 남겨 주세요</p>
  <a class="go" href="#first" data-aic-key="again">처음으로</a>
</div>`,
    elements: [
      { key: 'page', label: '페이지 바탕', kind: 'block' },
      { key: 'title', label: '제목', kind: 'text' },
      { key: 'contact', label: '안내 글', kind: 'text' },
      { key: 'again', label: '처음으로 링크', kind: 'link' },
    ],
  },
];

const LIGHT_CSS = `.aic-slide{background:#fbfaf7;color:#22262b;font-family:"Pretendard","Malgun Gothic",system-ui,sans-serif}
.page{position:absolute;inset:0;padding:120px 160px;box-sizing:border-box;display:flex;flex-direction:column}
.cover{justify-content:center;gap:28px}
.kicker{margin:0;font-size:32px;letter-spacing:.08em;color:#8a6d4b}
.cover .title{margin:0;font-size:120px;line-height:1.1;font-weight:700}
.subtitle{margin:0;font-size:44px;color:#5b636c}
.go{align-self:flex-start;margin-top:40px;font-size:32px;color:#1f6a8c;text-decoration:none;border-bottom:3px solid currentColor;padding-bottom:4px}
.go:hover{color:#0f3d52}
.heading{margin:0 0 56px;font-size:72px;line-height:1.15;font-weight:700}
.points{margin:0;padding:0 0 0 48px;font-size:44px;line-height:1.5;display:flex;flex-direction:column;gap:24px}
.points li::marker{color:#c98f6b}
.picture{flex-direction:row;align-items:center;gap:80px}
.art{width:960px;height:640px;object-fit:cover;border-radius:12px}
.words{flex:1}
.picture .heading{margin-bottom:32px}
.caption{margin:0;font-size:40px;line-height:1.5;color:#4a525b}
.closing{justify-content:center;align-items:center;text-align:center;gap:32px}
.closing .title{margin:0;font-size:132px;font-weight:700}
.contact{margin:0;font-size:40px;color:#5b636c}
.closing .go{align-self:center}
.aic-nav{font:28px/1 "Malgun Gothic",system-ui,sans-serif;color:#7a828b}
.aic-nav a,.aic-nav button{color:#1f6a8c;text-decoration:none;background:none;border:0;font:inherit;cursor:pointer;padding:8px 12px}
.aic-nav a:hover,.aic-nav button:hover{color:#0f3d52}`;

const DARK_CSS = `.aic-slide{background:#111316;color:#f2efe8;font-family:"Pretendard","Malgun Gothic",system-ui,sans-serif}
.page{position:absolute;inset:0;padding:140px 180px;box-sizing:border-box;display:flex;flex-direction:column}
.cover{justify-content:flex-end;gap:20px;background:linear-gradient(160deg,#111316 55%,#2b2219)}
.kicker{margin:0;font-size:30px;letter-spacing:.2em;text-transform:uppercase;color:#e0a96d}
.cover .title{margin:0;font-size:156px;line-height:1.02;font-weight:800;letter-spacing:-.02em}
.subtitle{margin:0;font-size:48px;color:#b9b3a8}
.go{align-self:flex-start;margin-top:56px;font-size:34px;color:#111316;background:#e0a96d;text-decoration:none;border-radius:999px;padding:14px 40px}
.go:hover{background:#f3c48d}
.heading{margin:0 0 64px;font-size:84px;line-height:1.1;font-weight:800}
.points{margin:0;padding:0;list-style:none;font-size:48px;line-height:1.4;display:flex;flex-direction:column;gap:36px;counter-reset:p}
.points li{counter-increment:p;padding-left:96px;position:relative}
.points li::before{content:counter(p,decimal-leading-zero);position:absolute;left:0;color:#e0a96d;font-weight:700}
.picture{flex-direction:row-reverse;align-items:stretch;gap:0;padding:0}
.art{width:1100px;height:1080px;object-fit:cover}
.words{flex:1;padding:140px 96px;display:flex;flex-direction:column;justify-content:center}
.picture .heading{margin-bottom:40px;font-size:72px}
.caption{margin:0;font-size:40px;line-height:1.55;color:#b9b3a8}
.closing{justify-content:center;gap:28px}
.closing .title{margin:0;font-size:168px;font-weight:800;letter-spacing:-.02em}
.contact{margin:0;font-size:44px;color:#b9b3a8}
.aic-nav{font:28px/1 "Malgun Gothic",system-ui,sans-serif;color:#8d877c}
.aic-nav a,.aic-nav button{color:#e0a96d;text-decoration:none;background:none;border:0;font:inherit;cursor:pointer;padding:8px 12px}
.aic-nav a:hover,.aic-nav button:hover{color:#f3c48d}`;

/** digest 를 낼 때 쓰는 모양. 키 순서를 고정한다. */
export function canonicalSample(s: Pick<Sample, 'css' | 'assets' | 'layouts' | 'start'>): string {
  const assets = Object.keys(s.assets).sort().map((k) => [k, s.assets[k]]);
  return JSON.stringify({ css: s.css, assets, layouts: s.layouts.map((l) => [l.key, l.title, l.html, l.elements]), start: s.start });
}

export const SAMPLES: Sample[] = [
  {
    id: 'light-lecture',
    version: '1',
    title: '밝은 강의',
    about: '밝은 바탕에 왼쪽 정렬, 제목은 크게 두고 내용은 조용히 따라온다. 강의나 설명이 긴 발표에 맞는다.',
    css: LIGHT_CSS,
    assets: { artwork: ARTWORK_URI },
    layouts: LAYOUTS,
    start: ['cover', 'list', 'picture', 'closing'],
    digest: '',
  },
  {
    id: 'dark-keynote',
    version: '1',
    title: '어두운 발표',
    about: '어두운 바탕에 아주 큰 제목과 한 가지 강조색. 그림은 페이지 절반을 채운다. 무대 발표나 짧은 소개에 맞는다.',
    css: DARK_CSS,
    assets: { artwork: ARTWORK_URI },
    layouts: LAYOUTS,
    start: ['cover', 'list', 'picture', 'closing'],
    digest: '',
  },
];

// digest 는 QuickJS 에 해시가 없어 미리 계산해 적는다. logic.test 가 node:crypto 로 같은지 본다.
const DIGESTS: Record<string, string> = {
  'light-lecture@1': '75b2a9540b2233ec7ee16193b057a800483ff0866aee8be90bb5eb891dc51a4b',
  'dark-keynote@1': '0d83158031b98f67fd8d7a112b56fed9b6eab44a6c242dc2bc760ba70bec5507',
};
for (const s of SAMPLES) s.digest = DIGESTS[`${s.id}@${s.version}`] ?? '';

export const sampleById = (id: string): Sample | undefined => SAMPLES.find((s) => s.id === id);
export const layoutOf = (s: Sample, key: string): Layout | undefined => s.layouts.find((l) => l.key === key);
