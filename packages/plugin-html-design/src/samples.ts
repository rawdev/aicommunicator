// 내장 샘플(docs/ko/plugins/html-design.md 1절, 2절). 실제 HTML 과 CSS 를 원본으로 둔다.
// 같은 작품 사진과 제목을 담은 두 시안이다. 하나는 사진이 먼저 눈에 들어오고, 하나는 제목이 먼저 들어온다.
//
// 지킬 것(samples.test 가 본다):
// - 편집할 요소에만 data-aic-key 를 붙인다. 키는 샘플 안에서 하나다. elements 에 같은 키가 모두 있다.
// - kind 가 text 나 button 인 요소는 안에 태그가 없는 글 하나다(문구를 바꿀 때 그 글만 바꾼다).
// - 스크립트, 인라인 이벤트 처리기(on...=), 바깥 주소를 쓰지 않는다. 그림은 asset:키 로만 가리킨다.
// - 원본이나 자산을 바꾸면 version 을 올리고 digest 를 새로 적는다. 작업은 시작할 때의 원본을 통째로 복사해 두므로
//   옛 작업은 옛 원본으로 계속 열린다.

export type ElementKind = 'box' | 'text' | 'button' | 'image';

export interface SampleElement {
  key: string;
  label: string;
  kind: ElementKind;
}

export interface Sample {
  id: string;
  version: string;
  title: string;
  about: string;
  /** 이 폭(CSS px) 이하를 모바일로 본다. style.set 의 media: mobile 이 이 값을 쓴다. */
  mobileMax: number;
  html: string;
  css: string;
  /** 키마다 data: 주소. 샘플 문서의 화면 정책이 data: 그림만 열기 때문이다(6절 확인 결과). */
  assets: Record<string, string>;
  elements: SampleElement[];
  /**
   * 위에서 아래로 놓인 구역의 키(0.2.0). 구역은 옮기고 지울 수 있는 덩어리이고, 원본 안에서 서로 붙어 있어야 한다.
   * digest 에 들지 않는다. 옛 작업도 샘플 id 로 이 목록을 찾아 쓴다.
   */
  sections: string[];
  /** 더할 수 있는 구역의 종류. 샘플의 CSS 를 그대로 쓰므로 글꼴과 여백이 샘플과 같다. digest 에 들지 않는다. */
  kinds: SectionKind[];
  /** sha256(canonical(html, css, assets)) 의 16진수. samples.test 가 맞는지 본다. */
  digest: string;
}

/**
 * 더하는 구역의 종류(0.2.0). html 과 키의 `{k}` 를 구역 키(x 와 숫자)로 바꿔 쓴다. 뿌리 요소의 키가 `{k}` 다.
 * 더할 때 html, css, assets 를 구역 record 에 복사하므로, 나중에 플러그인이 종류를 바꿔도 이미 더한 구역은 그대로 열린다.
 */
export interface SectionKind {
  key: string;
  title: string;
  about: string;
  html: string;
  css: string;
  assets: Record<string, string>;
  /** 키의 `{k}` 뒤에 붙는 부분과 이름. 이름 앞에는 "{종류 이름} {번호}" 가 붙는다. */
  elements: Array<{ suffix: string; label: string; kind: ElementKind }>;
}

// 작품 사진 대신 쓰는 그림. 두 샘플이 같은 그림을 쓴다.
const ARTWORK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3d9b1"/><stop offset="1" stop-color="#c98f6b"/></linearGradient><linearGradient id="w" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2f5d73"/><stop offset="1" stop-color="#1b3442"/></linearGradient></defs><rect width="1200" height="800" fill="url(#s)"/><circle cx="880" cy="250" r="120" fill="#fff4dc" opacity=".85"/><path d="M0 520 C200 470 360 560 600 520 S1000 470 1200 520 V800 H0Z" fill="url(#w)"/><path d="M0 600 C220 560 380 640 620 600 S1020 560 1200 600" stroke="#9cc3cf" stroke-width="6" fill="none" opacity=".6"/><g fill="#355e3b"><ellipse cx="260" cy="500" rx="90" ry="40"/><ellipse cx="420" cy="490" rx="60" ry="28"/><ellipse cx="760" cy="505" rx="110" ry="36"/></g><g fill="#e07a8b"><circle cx="240" cy="485" r="12"/><circle cx="290" cy="492" r="10"/><circle cx="430" cy="482" r="9"/><circle cx="730" cy="492" r="12"/><circle cx="800" cy="496" r="10"/></g></svg>`;
const ARTWORK_URI = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(ARTWORK)}`;

const SHARED_ELEMENTS: SampleElement[] = [
  { key: 'header', label: 'Header', kind: 'box' },
  { key: 'logo', label: 'Logo', kind: 'text' },
  { key: 'menu', label: 'Menu', kind: 'box' },
  { key: 'menu-toggle', label: 'Menu button', kind: 'button' },
  { key: 'nav-works', label: 'Menu: Works', kind: 'button' },
  { key: 'nav-about', label: 'Menu: About', kind: 'button' },
  { key: 'nav-contact', label: 'Menu: Contact', kind: 'button' },
  { key: 'hero', label: 'First section', kind: 'box' },
  { key: 'title', label: 'Title', kind: 'text' },
  { key: 'subtitle', label: 'Subtitle', kind: 'text' },
  { key: 'photo', label: 'Artwork photo', kind: 'image' },
  { key: 'caption', label: 'Photo caption', kind: 'text' },
  { key: 'cta', label: 'See more button in the first section', kind: 'button' },
  { key: 'about', label: 'About section', kind: 'box' },
  { key: 'about-title', label: 'About title', kind: 'text' },
  { key: 'about-body', label: 'About text', kind: 'text' },
  { key: 'about-cta', label: 'See more button in the about section', kind: 'button' },
  { key: 'footer', label: 'Footer', kind: 'box' },
  { key: 'footer-text', label: 'Footer text', kind: 'text' },
];

// 머리말과 메뉴, 소개, 바닥글은 두 시안이 같은 마크업을 쓴다. 메뉴는 스크립트 없이 details 로 펼친다.
const HEADER = `<header class="top" data-aic-key="header">
  <a class="logo" href="#top" data-aic-key="logo">Ripple Gallery</a>
  <details class="menu" data-aic-key="menu">
    <summary data-aic-key="menu-toggle">Menu</summary>
    <nav>
      <a href="#works" data-aic-key="nav-works">Works</a>
      <a href="#about" data-aic-key="nav-about">About</a>
      <a href="#contact" data-aic-key="nav-contact">Contact</a>
    </nav>
  </details>
</header>`;

const ABOUT = `<section class="about" id="about" data-aic-key="about">
  <h2 data-aic-key="about-title">Artist note</h2>
  <p data-aic-key="about-body">I painted the moment when ripples break the light into pieces, layered with flowers from a garden. Up close you see brush strokes. From far away you see one sheet of water.</p>
  <a class="btn ghost" href="#works" data-aic-key="about-cta">See more</a>
</section>
<footer class="foot" id="contact" data-aic-key="footer">
  <p data-aic-key="footer-text">Ripple Gallery, open Tuesday to Sunday, 11 am to 7 pm</p>
</footer>`;

const BASE_CSS = `*{box-sizing:border-box}
html,body{margin:0}
body{font:16px/1.6 system-ui,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#1f2328;background:#fbfaf7}
a{color:inherit}
.top{position:fixed;top:0;left:0;right:0;z-index:10;display:flex;align-items:center;justify-content:space-between;height:60px;padding:0 24px;background:rgba(251,250,247,.92);border-bottom:1px solid #e6e1d8}
.logo{font-weight:700;text-decoration:none;letter-spacing:.02em}
.menu summary{list-style:none;cursor:pointer;padding:6px 12px;border:1px solid #cfc8bb;border-radius:999px;font-size:14px}
.menu summary::-webkit-details-marker{display:none}
.menu nav{position:absolute;right:24px;top:56px;display:flex;flex-direction:column;gap:4px;padding:10px 14px;background:#fff;border:1px solid #e6e1d8;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.08)}
.menu nav a{text-decoration:none;padding:4px 2px}
.btn{display:inline-block;padding:12px 22px;border-radius:999px;background:#1f2328;color:#fff;text-decoration:none;font-weight:600;transition:background .2s,transform .2s}
.btn:hover{background:#2f5d73;transform:translateY(-1px)}
.btn.ghost{background:transparent;color:#1f2328;border:1px solid #1f2328}
.btn.ghost:hover{background:#1f2328;color:#fff}
.about{max-width:760px;margin:0 auto;padding:72px 24px}
.about h2{font-size:26px;margin:0 0 12px}
.about p{margin:0 0 24px}
.foot{padding:28px 24px;border-top:1px solid #e6e1d8;color:#5f6771;font-size:14px;text-align:center}
.foot p{margin:0}
@media (min-width:601px){
  .menu summary{display:none}
  .menu nav{position:static;flex-direction:row;gap:20px;padding:0;background:none;border:0;box-shadow:none}
  .menu:not([open]) nav{display:flex}
}`;

// 그림을 아직 고르지 않은 그림 구역에 보이는 그림. 그림 넣기는 코어가 그림을 보관하게 된 뒤에 더한다(rawdev 2026-11-25)
const PLACEHOLDER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 675"><rect width="1200" height="675" fill="#efebe3"/><rect x="24" y="24" width="1152" height="627" fill="none" stroke="#cfc8bb" stroke-width="4" stroke-dasharray="18 14"/><circle cx="470" cy="270" r="48" fill="#cfc8bb"/><path d="M380 450 L520 330 L610 410 L700 300 L820 450Z" fill="#cfc8bb"/></svg>`;
const PLACEHOLDER_URI = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(PLACEHOLDER)}`;

// 두 샘플이 함께 쓰는 구역 종류. 글 구역은 소개 구역의 모양(.about)을 그대로 쓴다
const KINDS: SectionKind[] = [
  {
    key: 'text',
    title: 'Text',
    about: 'A heading and a paragraph, in the same look as the about section.',
    html: `<section class="about" data-aic-key="{k}">
  <h2 data-aic-key="{k}-title">New title</h2>
  <p data-aic-key="{k}-body">Write your text here.</p>
</section>`,
    css: '',
    assets: {},
    elements: [
      { suffix: '', label: 'Section', kind: 'box' },
      { suffix: '-title', label: 'Title', kind: 'text' },
      { suffix: '-body', label: 'Text', kind: 'text' },
    ],
  },
  {
    key: 'figure',
    title: 'Picture and caption',
    about: 'A heading, a picture at full width and a caption below it.',
    html: `<section class="about plate" data-aic-key="{k}">
  <h2 data-aic-key="{k}-title">New title</h2>
  <figure>
    <img src="asset:{k}-image" alt="Picture" data-aic-key="{k}-image">
    <figcaption data-aic-key="{k}-caption">Caption</figcaption>
  </figure>
</section>`,
    css: `.plate figure{margin:0}
.plate img{display:block;width:100%;height:auto;border:1px solid #e6e1d8;border-radius:6px;background:#fff}
.plate figcaption{padding-top:8px;font-size:13px;color:#5f6771}`,
    assets: { '{k}-image': PLACEHOLDER_URI },
    elements: [
      { suffix: '', label: 'Section', kind: 'box' },
      { suffix: '-title', label: 'Title', kind: 'text' },
      { suffix: '-image', label: 'Picture', kind: 'image' },
      { suffix: '-caption', label: 'Caption', kind: 'text' },
    ],
  },
];

const PHOTO_FIRST: Omit<Sample, 'digest'> = {
  id: 'photo-first',
  version: '2',
  title: 'Photo first',
  about: 'The artwork photo fills the screen, with the title and the button below it.',
  mobileMax: 600,
  html: `${HEADER}
<main id="top">
  <section class="hero" id="works" data-aic-key="hero">
    <figure class="shot">
      <img src="asset:artwork" alt="Garden on the Water" data-aic-key="photo">
      <figcaption data-aic-key="caption">Garden on the Water, 2026, oil on canvas</figcaption>
    </figure>
    <div class="intro">
      <h1 data-aic-key="title">Garden on the Water</h1>
      <p class="sub" data-aic-key="subtitle">A series of twelve paintings of light meeting the water</p>
      <a class="btn" href="#about" data-aic-key="cta">See more</a>
    </div>
  </section>
${ABOUT}
</main>`,
  css: `${BASE_CSS}
.hero{min-height:100vh;padding-top:60px;display:flex;flex-direction:column}
.shot{margin:0;flex:1;display:flex;flex-direction:column}
.shot img{display:block;width:100%;height:62vh;object-fit:cover}
.shot figcaption{padding:8px 24px;font-size:13px;color:#5f6771}
.intro{padding:16px 24px 48px;max-width:960px}
.intro h1{font-size:48px;line-height:1.15;margin:0 0 12px;letter-spacing:-.01em}
.intro .sub{font-size:18px;color:#3d434a;margin:0 0 28px}
@media (max-width:600px){
  .top{padding:0 16px}
  .shot img{height:48vh}
  .intro{padding:12px 16px 40px}
  .intro h1{font-size:32px}
  .intro .sub{font-size:16px}
}`,
  assets: { artwork: ARTWORK_URI },
  elements: SHARED_ELEMENTS,
  sections: ['hero', 'about', 'footer'],
  kinds: KINDS,
};

const TITLE_FIRST: Omit<Sample, 'digest'> = {
  id: 'title-first',
  version: '2',
  title: 'Title first',
  about: 'A large title and introduction come first, with the artwork photo framed beside them.',
  mobileMax: 600,
  html: `${HEADER}
<main id="top">
  <section class="hero" id="works" data-aic-key="hero">
    <div class="intro">
      <h1 data-aic-key="title">Garden on the Water</h1>
      <p class="sub" data-aic-key="subtitle">A series of twelve paintings of light meeting the water</p>
      <a class="btn" href="#about" data-aic-key="cta">See more</a>
    </div>
    <figure class="shot">
      <img src="asset:artwork" alt="Garden on the Water" data-aic-key="photo">
      <figcaption data-aic-key="caption">Garden on the Water, 2026, oil on canvas</figcaption>
    </figure>
  </section>
${ABOUT}
</main>`,
  css: `${BASE_CSS}
.hero{min-height:100vh;padding:120px 24px 48px;max-width:1100px;margin:0 auto;display:grid;grid-template-columns:5fr 7fr;gap:48px;align-items:center}
.intro h1{font-size:64px;line-height:1.05;margin:0 0 20px;letter-spacing:-.02em}
.intro .sub{font-size:18px;color:#3d434a;margin:0 0 32px}
.shot{margin:0;padding:14px;background:#fff;border:1px solid #e6e1d8;box-shadow:0 12px 32px rgba(0,0,0,.08)}
.shot img{display:block;width:100%;aspect-ratio:3/2;object-fit:cover}
.shot figcaption{padding-top:10px;font-size:13px;color:#5f6771}
@media (max-width:600px){
  .top{padding:0 16px}
  .hero{grid-template-columns:1fr;padding:96px 16px 40px;gap:40px}
  .intro h1{font-size:40px}
  .intro .sub{font-size:16px}
}`,
  assets: { artwork: ARTWORK_URI },
  elements: SHARED_ELEMENTS,
  sections: ['hero', 'about', 'footer'],
  kinds: KINDS,
};

/** digest 를 낼 때 쓰는 모양. 키 순서를 고정한다. */
export function canonicalSample(s: Pick<Sample, 'html' | 'css' | 'assets'>): string {
  const assets = Object.keys(s.assets).sort().map((k) => [k, s.assets[k]]);
  return JSON.stringify({ html: s.html, css: s.css, assets });
}

export const SAMPLES: Sample[] = [
  { ...PHOTO_FIRST, digest: '' },
  { ...TITLE_FIRST, digest: '' },
];

// digest 는 QuickJS 에 해시가 없어 미리 계산해 적는다. samples.test 가 node:crypto 로 같은지 본다.
const DIGESTS: Record<string, string> = {
  'photo-first@2': 'b107ee2c231c8556e5556566aa8905ebda5bba19b65864daad70ea5696675814',
  'title-first@2': 'b0a2e21bcfe86f5bbc547aeec8ab5142ef1726de8460e3eb22f58701d2d669f9',
};
for (const s of SAMPLES) s.digest = DIGESTS[`${s.id}@${s.version}`] ?? '';

export const sampleById = (id: string): Sample | undefined => SAMPLES.find((s) => s.id === id);
